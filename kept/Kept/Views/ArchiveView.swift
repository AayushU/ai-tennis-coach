#if os(macOS)
import KeptCore
import Observation
import Photos
import SwiftUI
import UniformTypeIdentifiers

/// Copies old originals to a drive the user owns, checks each copy, and only
/// then offers to remove them from the library.
@MainActor
@Observable
final class Archiver {
    enum Phase: Equatable {
        case idle, planning, ready, copying, finished
    }

    private(set) var phase: Phase = .idle
    private(set) var destination: URL?
    private(set) var plan = ArchivePlan(items: [])
    private(set) var freeBytes: Int64 = 0
    private(set) var copied = 0
    private(set) var failures: [String] = []
    /// Assets copied and verified in this run, safe to remove from the library.
    private(set) var verifiedIDs: [String] = []
    var errorMessage: String?

    @ObservationIgnored private var manifest = ArchiveManifest()
    @ObservationIgnored private var isAccessing = false
    @ObservationIgnored private var copyTask: Task<Void, Never>?

    var fraction: Double {
        plan.items.isEmpty ? 0 : Double(copied + failures.count) / Double(plan.items.count)
    }

    var hasRoom: Bool { plan.fits(freeBytes: freeBytes) }

    // MARK: Destination

    func restoreDestination(from settings: AppSettings) {
        guard destination == nil, let bookmark = settings.data.archiveBookmark else { return }
        var isStale = false
        guard let url = try? URL(resolvingBookmarkData: bookmark, options: .withSecurityScope, relativeTo: nil, bookmarkDataIsStale: &isStale) else { return }
        adopt(url, settings: isStale ? settings : nil)
    }

    func choose(_ url: URL, settings: AppSettings) {
        adopt(url, settings: settings)
        phase = .idle
    }

    private func adopt(_ url: URL, settings: AppSettings?) {
        if isAccessing { destination?.stopAccessingSecurityScopedResource() }
        isAccessing = url.startAccessingSecurityScopedResource()
        destination = url
        if let settings, let bookmark = try? url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil) {
            settings.update { $0.archiveBookmark = bookmark }
        }
        let manifestURL = url.appendingPathComponent(ArchiveManifest.filename)
        if let data = try? Data(contentsOf: manifestURL), let stored = try? ArchiveManifest.decoded(from: data) {
            manifest = stored
        } else {
            manifest = ArchiveManifest()
        }
        refreshFreeSpace()
    }

    private func refreshFreeSpace() {
        guard let destination else { return }
        let values = try? destination.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
        // Some volume formats report nothing for the first figure.
        let important = values?.volumeAvailableCapacityForImportantUsage ?? 0
        freeBytes = important > 0 ? important : Int64(values?.volumeAvailableCapacity ?? 0)
    }

    var previouslyArchivedCount: Int { manifest.entries.count }

    // MARK: Planning

    func makePlan(rule: ArchiveRule) async {
        guard destination != nil else { return }
        phase = .planning
        let done = manifest.archivedIDs
        let taken = manifest.takenPaths
        plan = await Task.detached(priority: .userInitiated) {
            let options = PHFetchOptions()
            options.predicate = NSPredicate(format: "creationDate < %@", rule.before as NSDate)
            let candidates = assetArray(PHAsset.fetchAssets(with: options)).map { asset -> ArchiveCandidate in
                let resources = PHAssetResource.assetResources(for: asset)
                let primary = Self.primaryResource(in: resources, isVideo: asset.isVideo)
                return ArchiveCandidate(
                    id: asset.localIdentifier,
                    creationDate: asset.creationDate,
                    originalFilename: primary?.originalFilename ?? "\(asset.localIdentifier.prefix(8)).jpg",
                    fileSize: asset.totalFileSize,
                    isFavorite: asset.isFavorite,
                    isVideo: asset.isVideo
                )
            }
            return ArchivePlanner.plan(candidates: candidates, rule: rule, alreadyArchived: done, takenPaths: taken)
        }.value
        refreshFreeSpace()
        copied = 0
        failures = []
        verifiedIDs = []
        phase = .ready
    }

    nonisolated static func primaryResource(in resources: [PHAssetResource], isVideo: Bool) -> PHAssetResource? {
        let wanted: PHAssetResourceType = isVideo ? .video : .photo
        return resources.first { $0.type == wanted } ?? resources.first
    }

    /// The untouched originals: the photo or video itself plus, where present,
    /// the RAW partner and the moving half of a Live Photo.
    nonisolated static func originalResources(in resources: [PHAssetResource]) -> [PHAssetResource] {
        let originals: Set<PHAssetResourceType> = [.photo, .video, .audio, .alternatePhoto, .pairedVideo]
        return resources.filter { originals.contains($0.type) }
    }

    // MARK: Copying

    func start() {
        guard phase == .ready, let destination, !plan.items.isEmpty else { return }
        phase = .copying
        let items = plan.items
        copyTask = Task {
            for item in items {
                if Task.isCancelled { break }
                do {
                    let written = try await Self.export(item, to: destination)
                    manifest.record(.init(
                        id: item.id,
                        relativePath: written.primaryPath,
                        bytes: written.bytes,
                        archivedAt: Date(),
                        verified: true,
                        companionPaths: written.companionPaths.isEmpty ? nil : written.companionPaths
                    ))
                    verifiedIDs.append(item.id)
                    copied += 1
                } catch {
                    failures.append(item.relativePath)
                }
                if (copied + failures.count) % 25 == 0 { saveManifest() }
            }
            saveManifest()
            refreshFreeSpace()
            phase = .finished
        }
    }

    func stop() {
        copyTask?.cancel()
    }

    private func saveManifest() {
        guard let destination, let data = try? manifest.encoded() else { return }
        try? data.write(to: destination.appendingPathComponent(ArchiveManifest.filename), options: .atomic)
    }

    struct Written: Sendable {
        var bytes: Int64 = 0
        var primaryPath = ""
        var companionPaths: [String] = []
    }

    /// A name in `folder` that no existing file has. The archive never replaces
    /// a file, whether it put it there or not.
    nonisolated private static func freeURL(named name: String, in folder: URL) -> URL {
        var url = folder.appendingPathComponent(name)
        var attempt = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = folder.appendingPathComponent(ArchivePlanner.numbered(name, attempt))
            attempt += 1
        }
        return url
    }

    /// Writes one asset's originals and reports what reached the drive.
    /// Throws unless every file exists afterwards with a plausible size.
    nonisolated private static func export(_ item: ArchivePlanItem, to root: URL) async throws -> Written {
        guard let asset = PhotoLibrary.asset(id: item.id) else { throw CocoaError(.fileNoSuchFile) }
        let resources = PHAssetResource.assetResources(for: asset)
        let wanted = originalResources(in: resources)
        guard let primary = primaryResource(in: wanted, isVideo: asset.isVideo) else { throw CocoaError(.fileNoSuchFile) }

        let target = root.appendingPathComponent(item.relativePath)
        let folder = target.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

        let options = PHAssetResourceRequestOptions()
        // Originals kept only in iCloud are downloaded straight to the drive.
        options.isNetworkAccessAllowed = true

        let folderPath = (item.relativePath as NSString).deletingLastPathComponent
        var result = Written()
        var created: [URL] = []
        for resource in wanted {
            let isPrimary = resource == primary
            var name = target.lastPathComponent
            if !isPrimary {
                // Companion files sit beside the main one, sharing its base name.
                let ext = (resource.originalFilename as NSString).pathExtension
                name = target.deletingPathExtension().appendingPathExtension(ext.isEmpty ? "dat" : ext).lastPathComponent
            }
            let url = freeURL(named: name, in: folder)
            created.append(url)
            try await PHAssetResourceManager.default().writeData(for: resource, toFile: url, options: options)

            let written = (try url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map(Int64.init) ?? 0
            var isComplete = written > 0
            if resource.responds(to: NSSelectorFromString("fileSize")),
               let expected = (resource.value(forKey: "fileSize") as? NSNumber)?.int64Value, expected > 0, expected != written {
                isComplete = false
            }
            guard isComplete else {
                // Clear away only what this call wrote; the names were all new.
                for file in created { try? FileManager.default.removeItem(at: file) }
                throw CocoaError(.fileWriteUnknown)
            }
            let relative = folderPath.isEmpty ? url.lastPathComponent : "\(folderPath)/\(url.lastPathComponent)"
            if isPrimary { result.primaryPath = relative } else { result.companionPaths.append(relative) }
            result.bytes += written
        }
        return result
    }

    // MARK: Removing originals

    func removeArchivedOriginals(using library: PhotoLibrary) async {
        let ids = verifiedIDs
        guard !ids.isEmpty else { return }
        do {
            try await library.delete(ids: ids)
            verifiedIDs = []
        } catch {
            if (error as? PHPhotosError)?.code != .userCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }
}

struct ArchiveView: View {
    @Environment(AppModel.self) private var model
    @State private var archiver = Archiver()
    @State private var years = 3
    @State private var includeFavorites = false
    @State private var includeVideos = true
    @State private var isChoosingFolder = false
    @State private var isConfirmingRemoval = false

    private var rule: ArchiveRule {
        let cutoff = Calendar.current.date(byAdding: .year, value: -years, to: Date()) ?? Date()
        return ArchiveRule(before: cutoff, includeFavorites: includeFavorites, includeVideos: includeVideos)
    }

    var body: some View {
        Form {
            Section("Where to") {
                HStack {
                    Image(systemName: "externaldrive")
                    if let destination = archiver.destination {
                        VStack(alignment: .leading) {
                            Text(destination.lastPathComponent).font(.headline)
                            Text("\(destination.path) · \(ByteFormat.string(archiver.freeBytes)) free")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    } else {
                        Text("Choose a folder on a drive you own.")
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(archiver.destination == nil ? "Choose folder…" : "Change…") { isChoosingFolder = true }
                        .disabled(archiver.phase == .copying)
                }
                if archiver.previouslyArchivedCount > 0 {
                    Text("\(archiver.previouslyArchivedCount) items were archived here before and will be skipped.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Section("What to move") {
                Picker("Taken more than", selection: $years) {
                    ForEach([1, 2, 3, 5, 8, 10], id: \.self) { Text("\($0) year\($0 == 1 ? "" : "s") ago").tag($0) }
                }
                Toggle("Include videos", isOn: $includeVideos)
                Toggle("Include favourites", isOn: $includeFavorites)
            }
            .disabled(archiver.phase == .copying)

            Section("Archive") { status }
        }
        .formStyle(.grouped)
        .navigationTitle("Archive")
        .fileImporter(isPresented: $isChoosingFolder, allowedContentTypes: [.folder]) { result in
            if case .success(let url) = result {
                archiver.choose(url, settings: model.settings)
            }
        }
        .confirmationDialog("Remove \(archiver.verifiedIDs.count) originals from Photos?", isPresented: $isConfirmingRemoval, titleVisibility: .visible) {
            Button("Remove from library", role: .destructive) {
                Task { await archiver.removeArchivedOriginals(using: model.library) }
            }
        } message: {
            Text("Each one was copied to your drive and checked. They move to Recently Deleted and stay there for 30 days. With iCloud Photos on, they are removed from your other devices too.")
        }
        .alert("Could not remove", isPresented: Binding(get: { archiver.errorMessage != nil }, set: { if !$0 { archiver.errorMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(archiver.errorMessage ?? "")
        }
        .task { archiver.restoreDestination(from: model.settings) }
    }

    @ViewBuilder private var status: some View {
        switch archiver.phase {
        case .idle:
            Button("Find originals to archive") {
                if model.isPro {
                    Task { await archiver.makePlan(rule: rule) }
                } else {
                    model.isPaywallShown = true
                }
            }
            .disabled(archiver.destination == nil)
        case .planning:
            HStack {
                ProgressView().controlSize(.small)
                Text("Measuring your library…")
            }
        case .ready:
            if archiver.plan.items.isEmpty {
                Text("Nothing that old is left to archive.")
                Button("Look again") { Task { await archiver.makePlan(rule: rule) } }
            } else {
                Text("\(archiver.plan.items.count) originals, \(ByteFormat.string(archiver.plan.totalBytes))")
                    .font(.headline)
                    .monospacedDigit()
                if archiver.hasRoom {
                    Text("They are copied into folders by year and month. Your library is not changed until you choose to remove them afterwards.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    HStack {
                        Button("Copy to drive") { archiver.start() }
                            .buttonStyle(PrimaryButtonStyle())
                        Button("Recalculate") { Task { await archiver.makePlan(rule: rule) } }
                    }
                } else {
                    Label("The drive has \(ByteFormat.string(archiver.freeBytes)) free, which is not enough.", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Palette.discard)
                    Button("Recalculate") { Task { await archiver.makePlan(rule: rule) } }
                }
            }
        case .copying:
            ProgressView(value: archiver.fraction)
            Text("Copied \(archiver.copied) of \(archiver.plan.items.count)")
                .monospacedDigit()
            Button("Stop") { archiver.stop() }
        case .finished:
            Label("\(archiver.copied) originals copied and checked", systemImage: "checkmark.seal")
                .font(.headline)
            if !archiver.failures.isEmpty {
                Text("\(archiver.failures.count) could not be copied and were left alone in your library.")
                    .foregroundStyle(Palette.discard)
            }
            if !archiver.verifiedIDs.isEmpty {
                Text("The copies are on your drive. Remove the originals from Photos to free the space, or keep both.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button("Remove \(archiver.verifiedIDs.count) originals from Photos…") { isConfirmingRemoval = true }
                    .buttonStyle(PrimaryButtonStyle(tint: Palette.discard))
            }
            Button("Archive more") { Task { await archiver.makePlan(rule: rule) } }
        }
    }
}
#endif
