import Foundation

/// Per-photo results of on-device analysis. Analysing 30,000 photos takes a
/// while, so results are kept and only new or changed photos are redone.
public struct AssetAnalysis: Codable, Equatable, Sendable {
    public var id: String
    /// The asset's modification date when analysed. A later edit invalidates it.
    public var modifiedAt: Date?
    public var hash: UInt64?
    public var blur: BlurAssessment?
    public var fileSize: Int64?
    public var labels: [String: Float]?
    public var text: String?

    public init(id: String, modifiedAt: Date? = nil) {
        self.id = id
        self.modifiedAt = modifiedAt
    }

    public func isCurrent(for modificationDate: Date?) -> Bool {
        modifiedAt == modificationDate
    }
}

/// A file-backed dictionary of analyses. Lives in Application Support on the
/// device and is never synced.
public actor AnalysisCache {
    private let url: URL
    private var records: [String: AssetAnalysis] = [:]
    private var isLoaded = false
    private var unsavedChanges = 0

    public init(url: URL) {
        self.url = url
    }

    public func load() {
        guard !isLoaded else { return }
        isLoaded = true
        guard let data = try? Data(contentsOf: url) else { return }
        // A corrupt or outdated cache is just rebuilt.
        records = (try? PropertyListDecoder().decode([String: AssetAnalysis].self, from: data)) ?? [:]
    }

    public var count: Int {
        load()
        return records.count
    }

    public func record(for id: String) -> AssetAnalysis? {
        load()
        return records[id]
    }

    public func all() -> [AssetAnalysis] {
        load()
        return Array(records.values)
    }

    public func store(_ analysis: AssetAnalysis) {
        load()
        records[analysis.id] = analysis
        unsavedChanges += 1
    }

    /// Merge new fields into whatever is already known about the asset.
    public func update(id: String, modifiedAt: Date?, _ change: @Sendable (inout AssetAnalysis) -> Void) {
        load()
        var record = records[id] ?? AssetAnalysis(id: id, modifiedAt: modifiedAt)
        if !record.isCurrent(for: modifiedAt) {
            record = AssetAnalysis(id: id, modifiedAt: modifiedAt)
        }
        change(&record)
        records[id] = record
        unsavedChanges += 1
    }

    /// Forget assets that are no longer in the library.
    public func prune(keeping ids: Set<String>) {
        load()
        let before = records.count
        records = records.filter { ids.contains($0.key) }
        unsavedChanges += before - records.count
    }

    public func saveIfNeeded(threshold: Int = 1) throws {
        guard unsavedChanges >= threshold else { return }
        try save()
    }

    public func save() throws {
        // Saving an unloaded cache would replace the file with an empty one.
        load()
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        let data = try encoder.encode(records)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        unsavedChanges = 0
    }
}
