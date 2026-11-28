#if os(macOS)
import KeptCore
import Observation
import Photos
import SwiftUI

/// Results of a whole-library scan. Marking things here changes nothing in
/// Photos; only `confirmDelete` does, and only after the user says so.
@MainActor
@Observable
final class CleanUpModel {
    var duplicateGroups: [DuplicateGroup] = []
    var screenshots: [String] = []
    var blurry: [String] = []
    var largeVideos: [String] = []
    var sizes: [String: Int64] = [:]
    var queue = DeletionQueue()
    var hasScanned = false
    var errorMessage: String?

    func count(in category: CleanupCategory) -> Int {
        switch category {
        case .duplicates: return duplicateGroups.reduce(0) { $0 + $1.extraIDs.count }
        case .screenshots: return screenshots.count
        case .blurry: return blurry.count
        case .largeVideos: return largeVideos.count
        }
    }

    func ids(in category: CleanupCategory) -> [String] {
        switch category {
        case .duplicates: return duplicateGroups.flatMap(\.extraIDs)
        case .screenshots: return screenshots
        case .blurry: return blurry
        case .largeVideos: return largeVideos
        }
    }

    func bytes(in category: CleanupCategory) -> Int64 {
        ids(in: category).reduce(0) { $0 + (sizes[$1] ?? 0) }
    }

    func scan(using model: AppModel) async {
        let assets = await Task.detached(priority: .userInitiated) {
            PhotoLibrary.fetchAssets(includeVideos: true, newestFirst: true)
        }.value
        await model.indexer.run(assets, wants: .metrics)

        let records = await model.indexer.cache.all()
        let settings = model.settings.data
        let result = await Task.detached(priority: .userInitiated) {
            Self.categorize(assets: assets, records: records, settings: settings)
        }.value

        duplicateGroups = result.groups
        screenshots = result.screenshots
        blurry = result.blurry
        largeVideos = result.largeVideos
        sizes = result.sizes
        queue.prune(keeping: Set(assets.map(\.localIdentifier)))
        hasScanned = true
    }

    struct Categorized: Sendable {
        var groups: [DuplicateGroup] = []
        var screenshots: [String] = []
        var blurry: [String] = []
        var largeVideos: [String] = []
        var sizes: [String: Int64] = [:]
    }

    nonisolated static func categorize(assets: [PHAsset], records: [AssetAnalysis], settings: SettingsData) -> Categorized {
        let byID = Dictionary(records.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let videoRule = LargeVideoRule(minimumBytes: Int64(settings.largeVideoMegabytes) * 1_000_000)
        var out = Categorized()
        var candidates: [DuplicateCandidate] = []
        var videos: [(id: String, bytes: Int64)] = []

        for asset in assets {
            let id = asset.localIdentifier
            let record = byID[id]
            let bytes = record?.fileSize ?? 0
            out.sizes[id] = bytes

            if asset.isVideo {
                if videoRule.matches(fileSize: bytes) { videos.append((id: id, bytes: bytes)) }
                continue
            }
            if asset.isScreenshot { out.screenshots.append(id) }
            if let hash = record?.hash {
                candidates.append(DuplicateCandidate(
                    id: id,
                    hash: hash,
                    creationDate: asset.creationDate,
                    pixelWidth: asset.pixelWidth,
                    pixelHeight: asset.pixelHeight,
                    fileSize: bytes,
                    isFavorite: asset.isFavorite,
                    isEdited: asset.hasAdjustments
                ))
            }
            // Screenshots are sharp by nature and favourites were chosen on purpose.
            if let blur = record?.blur, !asset.isScreenshot, !asset.isFavorite,
               BlurDetector.isBlurry(blur, sensitivity: settings.blurSensitivity) {
                out.blurry.append(id)
            }
        }
        out.groups = DuplicateGrouper.group(candidates, maxDistance: settings.duplicateTolerance)
        out.largeVideos = videos.sorted { $0.bytes > $1.bytes }.map(\.id)
        return out
    }

    /// Pre-select every extra copy in every duplicate group.
    func markAllDuplicateExtras() {
        for group in duplicateGroups {
            for id in group.extraIDs { queue.mark(id, bytes: sizes[id] ?? 0) }
        }
    }

    func setAll(in category: CleanupCategory, marked: Bool) {
        let ids = ids(in: category)
        if marked {
            queue.markAll(ids.map { (id: $0, bytes: sizes[$0] ?? 0) })
        } else {
            queue.unmarkAll(ids)
        }
    }

    func confirmDelete(using model: AppModel) async {
        let ids = queue.ids
        guard !ids.isEmpty, model.spendQuota(ids.count) else { return }
        do {
            try await model.library.delete(ids: ids)
            let gone = Set(ids)
            screenshots.removeAll { gone.contains($0) }
            blurry.removeAll { gone.contains($0) }
            largeVideos.removeAll { gone.contains($0) }
            duplicateGroups = duplicateGroups.compactMap { group in
                let left = group.ids.filter { !gone.contains($0) }
                return left.count > 1 ? DuplicateGroup(ids: left) : nil
            }
            queue.clear()
        } catch {
            model.refundQuota(ids.count)
            if (error as? PHPhotosError)?.code != .userCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }
}

struct CleanUpView: View {
    @Environment(AppModel.self) private var model
    @State private var cleanup = CleanUpModel()
    @State private var category: CleanupCategory = .duplicates
    @State private var isConfirming = false
    @State private var isDeleting = false

    private let columns = [GridItem(.adaptive(minimum: 132), spacing: 10)]

    var body: some View {
        VStack(spacing: 0) {
            if model.indexer.isRunning {
                scanning
            } else if !cleanup.hasScanned {
                intro
            } else {
                categoryBar
                Divider()
                results
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("Clean Up")
        .toolbar {
            ToolbarItem(placement: .automatic) { QuotaBadge() }
            ToolbarItem(placement: .primaryAction) {
                Button {
                    Task { await cleanup.scan(using: model) }
                } label: {
                    Label(cleanup.hasScanned ? "Scan again" : "Scan", systemImage: "arrow.clockwise")
                }
                .disabled(model.indexer.isRunning)
            }
        }
        .safeAreaInset(edge: .bottom) { reviewBar }
        .confirmationDialog("Delete \(cleanup.queue.count) items from your library?", isPresented: $isConfirming, titleVisibility: .visible) {
            Button("Delete \(cleanup.queue.count) items", role: .destructive) {
                Task {
                    isDeleting = true
                    await cleanup.confirmDelete(using: model)
                    isDeleting = false
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This frees \(ByteFormat.string(cleanup.queue.totalBytes)). The items move to Recently Deleted in Photos and can be recovered for 30 days.")
        }
        .alert("Could not delete", isPresented: Binding(get: { cleanup.errorMessage != nil }, set: { if !$0 { cleanup.errorMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(cleanup.errorMessage ?? "")
        }
    }

    private var intro: some View {
        ContentUnavailableView {
            Label("Go through the whole library", systemImage: "sparkles")
        } description: {
            Text("Finds duplicates, screenshots, blurry shots and big videos. You choose what goes, and nothing is deleted until you confirm.")
        } actions: {
            Button("Scan library") {
                Task { await cleanup.scan(using: model) }
            }
            .buttonStyle(PrimaryButtonStyle())
        }
    }

    private var scanning: some View {
        VStack(spacing: 14) {
            ProgressView(value: model.indexer.fraction)
                .frame(maxWidth: 360)
            Text("Looked at \(model.indexer.done) of \(model.indexer.total)")
                .monospacedDigit()
                .foregroundStyle(.secondary)
            Text("Photos stay on this Mac while they are analysed.")
                .font(.footnote)
                .foregroundStyle(.tertiary)
            Button("Stop") { model.indexer.cancel() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var categoryBar: some View {
        HStack(spacing: 10) {
            ForEach(CleanupCategory.allCases) { item in
                Button {
                    category = item
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Label(item.title, systemImage: item.symbolName)
                            .font(.headline)
                        Text("\(cleanup.count(in: item)) items · \(ByteFormat.string(cleanup.bytes(in: item)))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(category == item ? Palette.accent.opacity(0.14) : Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                    .overlay {
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(category == item ? Palette.accent : .clear, lineWidth: 1.5)
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .padding()
    }

    @ViewBuilder private var results: some View {
        if cleanup.count(in: category) == 0 {
            ContentUnavailableView("Nothing here", systemImage: "checkmark.circle", description: Text("No \(category.title.lowercased()) found."))
        } else {
            ScrollView {
                HStack {
                    Text(hint).font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    Button("Select all") {
                        if category == .duplicates { cleanup.markAllDuplicateExtras() } else { cleanup.setAll(in: category, marked: true) }
                    }
                    Button("Select none") { cleanup.setAll(in: category, marked: false) }
                }
                .padding(.horizontal)
                .padding(.top, 12)

                if category == .duplicates {
                    LazyVStack(alignment: .leading, spacing: 18) {
                        ForEach(cleanup.duplicateGroups) { group in
                            duplicateRow(group)
                        }
                    }
                    .padding()
                } else {
                    LazyVGrid(columns: columns, spacing: 10) {
                        ForEach(cleanup.ids(in: category), id: \.self) { id in
                            cell(id)
                        }
                    }
                    .padding()
                }
            }
        }
    }

    private var hint: String {
        switch category {
        case .duplicates: return "The first copy in each set is the one to keep. Click any photo to change your mind."
        case .screenshots: return "Click the screenshots you no longer need."
        case .blurry: return "These look out of focus. Click the ones to remove."
        case .largeVideos: return "Largest first. Click the videos to remove."
        }
    }

    private func duplicateRow(_ group: DuplicateGroup) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(group.ids, id: \.self) { id in
                    VStack(spacing: 4) {
                        cell(id)
                        Text(id == group.keepID && !cleanup.queue.contains(id) ? "Keep" : " ")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(Palette.keep)
                    }
                }
            }
        }
    }

    private func cell(_ id: String) -> some View {
        SelectableThumbnail(
            assetID: id,
            side: 132,
            isMarked: cleanup.queue.contains(id),
            caption: (cleanup.sizes[id] ?? 0) > 0 ? ByteFormat.string(cleanup.sizes[id] ?? 0) : nil
        ) {
            cleanup.queue.toggle(id, bytes: cleanup.sizes[id] ?? 0)
        }
    }

    @ViewBuilder private var reviewBar: some View {
        if !cleanup.queue.isEmpty {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(cleanup.queue.count) marked · \(ByteFormat.string(cleanup.queue.totalBytes))")
                        .font(.headline)
                        .monospacedDigit()
                    Text("Nothing has been deleted yet.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Clear") { cleanup.queue.clear() }
                Button {
                    isConfirming = true
                } label: {
                    if isDeleting { ProgressView().controlSize(.small) } else { Text("Review and delete…") }
                }
                .buttonStyle(PrimaryButtonStyle(tint: Palette.discard))
                .disabled(isDeleting)
            }
            .padding()
            .background(.bar)
        }
    }
}
#endif
