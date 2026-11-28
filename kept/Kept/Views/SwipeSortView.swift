#if os(iOS)
import KeptCore
import Photos
import SwiftUI

enum SortOrder: String, CaseIterable, Identifiable {
    case newest, oldest, shuffled, onThisDay

    var id: String { rawValue }

    var title: String {
        switch self {
        case .newest: return "Newest first"
        case .oldest: return "Oldest first"
        case .shuffled: return "Shuffled"
        case .onThisDay: return "On this day"
        }
    }
}

/// Remembers which photos have already been swiped, so tomorrow's session picks
/// up where today's stopped.
struct ReviewedLedger {
    private static var url: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Kept", isDirectory: true)
            .appendingPathComponent("reviewed.plist")
    }

    private(set) var ids: Set<String> = []

    static func load() -> ReviewedLedger {
        var ledger = ReviewedLedger()
        if let data = try? Data(contentsOf: url), let decoded = try? PropertyListDecoder().decode(Set<String>.self, from: data) {
            ledger.ids = decoded
        }
        return ledger
    }

    mutating func insert(_ id: String) { ids.insert(id) }
    mutating func remove(_ id: String) { ids.remove(id) }
    mutating func reset() { ids.removeAll() }

    func save() {
        guard let data = try? PropertyListEncoder().encode(ids) else { return }
        try? FileManager.default.createDirectory(at: Self.url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: Self.url, options: .atomic)
    }
}

struct SwipeSortView: View {
    @Environment(AppModel.self) private var model

    @State private var order: SortOrder = .newest
    @State private var deck: [PHAsset] = []
    @State private var position = 0
    @State private var session = SortSession()
    @State private var ledger = ReviewedLedger.load()
    @State private var sizes: [String: Int64] = [:]
    @State private var drag: CGSize = .zero
    @State private var isLoading = true
    /// True while a decided card is leaving the screen. Further taps wait.
    @State private var isAdvancing = false
    @State private var isReviewing = false
    @State private var errorMessage: String?

    private var current: PHAsset? {
        position < deck.count ? deck[position] : nil
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                header
                if isLoading {
                    Spacer()
                    ProgressView("Loading your camera roll…")
                    Spacer()
                } else if let asset = current {
                    cardStack(top: asset)
                    controls(for: asset)
                } else {
                    finished
                }
            }
            .padding()
            .navigationTitle("Sort")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Picker("Order", selection: $order) {
                            ForEach(SortOrder.allCases) { Text($0.title).tag($0) }
                        }
                        Button("Start over from the beginning", role: .destructive) {
                            ledger.reset()
                            ledger.save()
                            Task { await reload() }
                        }
                    } label: {
                        Label("Order", systemImage: "arrow.up.arrow.down")
                    }
                }
            }
            .sheet(isPresented: $isReviewing) {
                ReviewTray(session: $session, onDelete: deleteQueued)
                    .environment(model)
            }
            .alert("Could not delete", isPresented: Binding(get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(errorMessage ?? "")
            }
            .task(id: order) { await reload() }
        }
    }

    private var header: some View {
        HStack {
            QuotaBadge()
            Spacer()
            if !deck.isEmpty {
                Text("\(max(deck.count - position, 0)) to go")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            Spacer()
            Button {
                isReviewing = true
            } label: {
                Label("\(session.queue.count)", systemImage: "trash")
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(session.queue.isEmpty ? Color.secondary.opacity(0.15) : Palette.discard.opacity(0.2), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(session.queue.isEmpty)
            .accessibilityLabel("Review \(session.queue.count) photos marked for deletion")
        }
    }

    private func cardStack(top asset: PHAsset) -> some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            ZStack {
                // The next card waits underneath so a swipe reveals it instantly.
                if position + 1 < deck.count {
                    PhotoCard(asset: deck[position + 1], side: side)
                        .scaleEffect(0.95)
                        .opacity(0.6)
                }
                PhotoCard(asset: asset, side: side)
                    .overlay(alignment: .topLeading) { stamp("KEEP", color: Palette.keep, visible: drag.width > 30) }
                    .overlay(alignment: .topTrailing) { stamp("DELETE", color: Palette.discard, visible: drag.width < -30) }
                    .offset(drag)
                    .rotationEffect(.degrees(Double(drag.width) / 22))
                    .gesture(
                        DragGesture()
                            .onChanged { drag = $0.translation }
                            .onEnded { value in
                                if value.translation.width > 110 {
                                    decide(.keep, asset: asset)
                                } else if value.translation.width < -110 {
                                    decide(.delete, asset: asset)
                                } else {
                                    withAnimation(.spring(duration: 0.3)) { drag = .zero }
                                }
                            }
                    )
                    .id(asset.localIdentifier)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func stamp(_ text: String, color: Color, visible: Bool) -> some View {
        Text(text)
            .font(.title2.weight(.heavy))
            .foregroundStyle(color)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(color, lineWidth: 3))
            .padding(18)
            .opacity(visible ? 1 : 0)
    }

    private func controls(for asset: PHAsset) -> some View {
        VStack(spacing: 10) {
            Text(caption(for: asset))
                .font(.footnote)
                .foregroundStyle(.secondary)
            HStack(spacing: 28) {
                roundButton("trash", color: Palette.discard, label: "Delete") { decide(.delete, asset: asset) }
                roundButton("arrow.uturn.backward", color: .secondary, label: "Undo", small: true) { undo() }
                    .disabled(session.history.isEmpty)
                roundButton("heart", color: Palette.keep, label: "Keep") { decide(.keep, asset: asset) }
            }
            .disabled(isAdvancing)
        }
    }

    private func roundButton(_ symbol: String, color: Color, label: String, small: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(small ? .title3 : .title)
                .frame(width: small ? 52 : 68, height: small ? 52 : 68)
                .foregroundStyle(color)
                .background(color.opacity(0.14), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var finished: some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: "checkmark.seal")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(Palette.keep)
            Text(deck.isEmpty ? "Nothing left to sort" : "That's the whole stack")
                .font(.title2.weight(.semibold))
            Text("Kept \(session.keptCount). Marked \(session.queue.count) for deletion.")
                .foregroundStyle(.secondary)
            if !session.queue.isEmpty {
                Button("Review and delete") { isReviewing = true }
                    .buttonStyle(PrimaryButtonStyle(tint: Palette.discard))
            }
            Spacer()
        }
    }

    private func caption(for asset: PHAsset) -> String {
        var parts: [String] = []
        if let date = asset.creationDate {
            parts.append(date.formatted(date: .abbreviated, time: .shortened))
        }
        if let bytes = sizes[asset.localIdentifier], bytes > 0 {
            parts.append(ByteFormat.string(bytes))
        }
        if asset.isVideo { parts.append("Video") }
        return parts.joined(separator: "  ·  ")
    }

    // MARK: Actions

    private func decide(_ decision: SortDecision, asset: PHAsset) {
        guard !isAdvancing else { return }
        guard model.spendQuota() else {
            withAnimation(.spring(duration: 0.3)) { drag = .zero }
            return
        }
        let id = asset.localIdentifier
        let bytes = sizes[id] ?? 0
        withAnimation(.easeOut(duration: 0.2)) {
            drag = CGSize(width: decision == .keep ? 600 : -600, height: 0)
        }
        session.record(decision, id: id, bytes: bytes)
        ledger.insert(id)
        ledger.save()
        // Let the card leave the screen before the next one takes its place.
        isAdvancing = true
        Task {
            try? await Task.sleep(for: .milliseconds(180))
            position += 1
            drag = .zero
            isAdvancing = false
            await loadSize(at: position)
        }
    }

    private func undo() {
        guard !isAdvancing, let step = session.undo() else { return }
        ledger.remove(step.id)
        ledger.save()
        model.refundQuota()
        if position > 0 { position -= 1 }
        drag = .zero
    }

    private func deleteQueued() async {
        let ids = session.queue.ids
        do {
            try await model.library.delete(ids: ids)
            session.finishDeleting()
            isReviewing = false
        } catch {
            // Declining the system prompt is not an error worth an alert.
            if (error as? PHPhotosError)?.code != .userCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func reload() async {
        isLoading = true
        let reviewed = ledger.ids
        let pending = session.queue
        let order = order
        let assets = await Task.detached(priority: .userInitiated) { () -> [PHAsset] in
            var all = PhotoLibrary.fetchAssets(includeVideos: true, newestFirst: order != .oldest)
                .filter { !reviewed.contains($0.localIdentifier) && !pending.contains($0.localIdentifier) }
            switch order {
            case .shuffled:
                all.shuffle()
            case .onThisDay:
                let today = Calendar.current.dateComponents([.month, .day], from: Date())
                all = all.filter { asset in
                    guard let date = asset.creationDate else { return false }
                    let parts = Calendar.current.dateComponents([.month, .day], from: date)
                    return parts.month == today.month && parts.day == today.day
                }
            case .newest, .oldest:
                break
            }
            return all
        }.value
        deck = assets
        position = 0
        drag = .zero
        isLoading = false
        await loadSize(at: 0)
    }

    private func loadSize(at index: Int) async {
        guard index < deck.count else { return }
        let asset = deck[index]
        guard sizes[asset.localIdentifier] == nil else { return }
        let bytes = await Task.detached { asset.totalFileSize }.value
        sizes[asset.localIdentifier] = bytes
    }
}

private struct PhotoCard: View {
    let asset: PHAsset
    let side: CGFloat

    var body: some View {
        AssetThumbnail(assetID: asset.localIdentifier, side: side, fill: false)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black.opacity(0.9))
            .clipShape(RoundedRectangle(cornerRadius: 22))
            .overlay(alignment: .bottomTrailing) {
                if asset.isVideo {
                    Label(Duration.seconds(asset.duration).formatted(.time(pattern: .minuteSecond)), systemImage: "video.fill")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(.ultraThinMaterial, in: Capsule())
                        .padding(12)
                }
            }
            .shadow(color: .black.opacity(0.18), radius: 14, y: 6)
    }
}

/// Everything swiped left, shown once more before it is actually deleted.
private struct ReviewTray: View {
    @Binding var session: SortSession
    var onDelete: () async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var isConfirming = false
    @State private var isDeleting = false

    private let columns = [GridItem(.adaptive(minimum: 104), spacing: 8)]

    var body: some View {
        NavigationStack {
            ScrollView {
                Text("Tap a photo to keep it after all.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal)
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(session.queue.ids, id: \.self) { id in
                        SelectableThumbnail(assetID: id, side: 104, isMarked: true) {
                            session.restore(id)
                        }
                    }
                }
                .padding(.horizontal)
            }
            .navigationTitle("Marked for deletion")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    isConfirming = true
                } label: {
                    if isDeleting {
                        ProgressView()
                    } else {
                        Text("Delete \(session.queue.count) · \(ByteFormat.string(session.queue.totalBytes))")
                    }
                }
                .buttonStyle(PrimaryButtonStyle(tint: Palette.discard))
                .disabled(session.queue.isEmpty || isDeleting)
                .padding()
            }
            .confirmationDialog("Delete \(session.queue.count) items?", isPresented: $isConfirming, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    Task {
                        isDeleting = true
                        await onDelete()
                        isDeleting = false
                    }
                }
            } message: {
                Text("They move to Recently Deleted in Photos, where they stay for 30 days.")
            }
        }
    }
}
#endif
