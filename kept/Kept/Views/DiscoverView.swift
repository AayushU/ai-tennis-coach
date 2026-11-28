#if os(macOS)
import KeptCore
import Photos
import SwiftUI

/// Search the library by what is in the photos. The index is built and queried
/// on this Mac; no photo or query leaves it.
struct DiscoverView: View {
    @Environment(AppModel.self) private var model

    @State private var query = ""
    @State private var index: [IndexedAsset] = []
    @State private var hits: [SearchHit] = []
    @State private var libraryCount = 0
    /// Assets the indexer has looked at, including ones it found nothing in.
    @State private var analyzedCount = 0
    @State private var hasSearched = false
    @State private var preview: SearchHit?

    private let columns = [GridItem(.adaptive(minimum: 150), spacing: 10)]

    var body: some View {
        VStack(spacing: 0) {
            statusBar
            Divider()
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("Discover")
        .searchable(text: $query, placement: .toolbar, prompt: "cat on the sofa")
        .onSubmit(of: .search) { Task { await search() } }
        .task(id: query) {
            // Search as the user pauses typing.
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            await search()
        }
        .task { await loadIndex() }
        .sheet(item: $preview) { hit in
            HitPreview(hit: hit, dayKey: index.first { $0.id == hit.id }?.dayKey)
                .environment(model)
        }
    }

    private var statusBar: some View {
        HStack(spacing: 12) {
            if model.indexer.isRunning {
                ProgressView(value: model.indexer.fraction).frame(width: 180)
                Text("Learning what is in your photos: \(model.indexer.done) of \(model.indexer.total)")
                    .font(.callout)
                    .monospacedDigit()
                Button("Pause") { model.indexer.cancel() }
            } else {
                Image(systemName: "lock.fill").foregroundStyle(.secondary)
                Text(analyzedCount == 0 ? "Nothing indexed yet." : "\(analyzedCount) of \(libraryCount) items indexed, all on this Mac.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                Spacer()
                if analyzedCount < libraryCount {
                    Button(analyzedCount == 0 ? "Index library" : "Index the rest") {
                        Task { await buildIndex() }
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
    }

    @ViewBuilder private var content: some View {
        if index.isEmpty && !model.indexer.isRunning {
            ContentUnavailableView {
                Label("Search by what is in a photo", systemImage: "magnifyingglass")
            } description: {
                Text("Index your library once, then look for things like “cat on the sofa”, “beach sunset” or “receipt”. Indexing runs on this Mac and can be paused at any time.")
            } actions: {
                Button("Index library") { Task { await buildIndex() } }
                    .buttonStyle(PrimaryButtonStyle())
            }
        } else if hits.isEmpty {
            ContentUnavailableView(
                hasSearched ? "No matches" : "Type what you are looking for",
                systemImage: hasSearched ? "questionmark.circle" : "text.magnifyingglass",
                description: Text(hasSearched ? "Try fewer or simpler words." : "Describe a subject, a scene, or words that appear in the picture.")
            )
        } else {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 10) {
                    ForEach(hits) { hit in
                        Button {
                            preview = hit
                        } label: {
                            AssetThumbnail(assetID: hit.id, side: 150)
                                .frame(minWidth: 150, minHeight: 150)
                                .aspectRatio(1, contentMode: .fill)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                        .help(hit.matched.joined(separator: ", "))
                    }
                }
                .padding()
            }
        }
    }

    private func loadIndex() async {
        // Count the same photos and videos the indexer walks.
        let ids = await Task.detached {
            Set(PhotoLibrary.fetchAssets(includeVideos: true, newestFirst: true).map(\.localIdentifier))
        }.value
        libraryCount = ids.count
        let records = await model.indexer.cache.all()
        analyzedCount = records.filter { $0.labels != nil && ids.contains($0.id) }.count
        index = await Task.detached(priority: .userInitiated) {
            records.compactMap { record -> IndexedAsset? in
                guard let labels = record.labels, !labels.isEmpty || !(record.text ?? "").isEmpty else { return nil }
                let day = PhotoLibrary.asset(id: record.id)?.creationDate.map { DayKey.make(from: $0) }
                return IndexedAsset(id: record.id, labels: labels, text: record.text ?? "", dayKey: day)
            }
        }.value
    }

    private func buildIndex() async {
        let assets = await Task.detached(priority: .userInitiated) {
            PhotoLibrary.fetchAssets(includeVideos: true, newestFirst: true)
        }.value
        await model.indexer.run(assets, wants: .labels)
        await loadIndex()
        await search()
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            hits = []
            hasSearched = false
            return
        }
        let assets = index
        let found = await Task.detached(priority: .userInitiated) {
            SearchEngine(similarity: WordNeighbors.similarity(forQuery: text)).search(text, in: assets, limit: 300)
        }.value
        guard text == query.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
        hits = found
        hasSearched = true
    }
}

private struct HitPreview: View {
    let hit: SearchHit
    let dayKey: String?

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 14) {
            AssetThumbnail(assetID: hit.id, side: 720, fill: false)
                .frame(minWidth: 520, minHeight: 400)
                .clipShape(RoundedRectangle(cornerRadius: 10))
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    if let dayKey {
                        Text(PageBuilder.subtitle(for: dayKey)).font(.headline)
                    }
                    Text("Matched: \(hit.matched.joined(separator: ", "))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if let dayKey {
                    Button("Open that day's page") {
                        dismiss()
                        model.openPage(dayKey)
                    }
                }
                Button("Done") { dismiss() }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding()
    }
}
#endif
