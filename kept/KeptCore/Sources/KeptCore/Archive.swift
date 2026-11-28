import Foundation

public struct ArchiveCandidate: Equatable, Sendable {
    public var id: String
    public var creationDate: Date?
    public var originalFilename: String
    public var fileSize: Int64
    public var isFavorite: Bool
    public var isVideo: Bool

    public init(id: String, creationDate: Date?, originalFilename: String, fileSize: Int64, isFavorite: Bool = false, isVideo: Bool = false) {
        self.id = id
        self.creationDate = creationDate
        self.originalFilename = originalFilename
        self.fileSize = fileSize
        self.isFavorite = isFavorite
        self.isVideo = isVideo
    }
}

public struct ArchiveRule: Equatable, Sendable {
    /// Only items taken before this date are archived.
    public var before: Date
    public var includeFavorites: Bool
    public var includeVideos: Bool

    public init(before: Date, includeFavorites: Bool = false, includeVideos: Bool = true) {
        self.before = before
        self.includeFavorites = includeFavorites
        self.includeVideos = includeVideos
    }
}

public struct ArchivePlanItem: Equatable, Identifiable, Sendable {
    public var id: String
    /// Path under the archive folder, e.g. `2019/07/IMG_1234.HEIC`.
    public var relativePath: String
    public var fileSize: Int64

    public init(id: String, relativePath: String, fileSize: Int64) {
        self.id = id
        self.relativePath = relativePath
        self.fileSize = fileSize
    }
}

public struct ArchivePlan: Equatable, Sendable {
    public var items: [ArchivePlanItem]

    public init(items: [ArchivePlanItem] = []) {
        self.items = items
    }

    public var totalBytes: Int64 { items.map(\.fileSize).reduce(0, +) }

    /// Leave headroom: a drive filled to the last byte fails in unpleasant ways.
    public func fits(freeBytes: Int64) -> Bool {
        totalBytes + 50_000_000 <= freeBytes
    }
}

public enum ArchivePlanner {
    /// Chooses what to move and where each original will land. `alreadyArchived`
    /// holds asset ids from earlier runs; `takenPaths` holds paths already used on
    /// the drive, so nothing is ever overwritten.
    public static func plan(
        candidates: [ArchiveCandidate],
        rule: ArchiveRule,
        alreadyArchived: Set<String> = [],
        takenPaths: Set<String> = [],
        calendar: Calendar = .current
    ) -> ArchivePlan {
        var taken = Set(takenPaths.map { $0.lowercased() })
        var items: [ArchivePlanItem] = []

        let eligible = candidates
            .filter { candidate in
                guard let date = candidate.creationDate, date < rule.before else { return false }
                if candidate.isFavorite && !rule.includeFavorites { return false }
                if candidate.isVideo && !rule.includeVideos { return false }
                return !alreadyArchived.contains(candidate.id)
            }
            .sorted { ($0.creationDate!, $0.id) < ($1.creationDate!, $1.id) }

        for candidate in eligible {
            let parts = calendar.dateComponents([.year, .month], from: candidate.creationDate!)
            let folder = String(format: "%04d/%02d", parts.year ?? 0, parts.month ?? 0)
            let name = sanitize(candidate.originalFilename)
            var path = "\(folder)/\(name)"
            var attempt = 2
            // Drives are often case-insensitive, so compare lowercased.
            while taken.contains(path.lowercased()) {
                path = "\(folder)/\(numbered(name, attempt))"
                attempt += 1
            }
            taken.insert(path.lowercased())
            items.append(ArchivePlanItem(id: candidate.id, relativePath: path, fileSize: candidate.fileSize))
        }
        return ArchivePlan(items: items)
    }

    static func sanitize(_ filename: String) -> String {
        let illegal = Set<Character>(["/", "\\", ":", "*", "?", "\"", "<", ">", "|", "\0"])
        var name = String(filename.map { illegal.contains($0) || $0.isNewline ? "_" : $0 })
        name = name.trimmingCharacters(in: .whitespaces)
        while name.hasPrefix(".") { name.removeFirst() }
        return name.isEmpty ? "Untitled" : name
    }

    public static func numbered(_ name: String, _ number: Int) -> String {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else {
            return "\(name) (\(number))"
        }
        return "\(name[..<dot]) (\(number))\(name[dot...])"
    }
}

/// Written to the archive folder as `Kept Archive.json`. It records what was
/// copied, so a later run can skip it, and so the copy can be audited before the
/// originals are removed from the library.
public struct ArchiveManifest: Codable, Equatable, Sendable {
    public static let filename = "Kept Archive.json"

    public struct Entry: Codable, Equatable, Sendable {
        public var id: String
        public var relativePath: String
        public var bytes: Int64
        public var archivedAt: Date
        /// True once the app confirmed the file on the drive has the expected size.
        public var verified: Bool
        /// Files written alongside the main one: a RAW partner, the moving half
        /// of a Live Photo.
        public var companionPaths: [String]?

        public init(id: String, relativePath: String, bytes: Int64, archivedAt: Date, verified: Bool, companionPaths: [String]? = nil) {
            self.id = id
            self.relativePath = relativePath
            self.bytes = bytes
            self.archivedAt = archivedAt
            self.verified = verified
            self.companionPaths = companionPaths
        }
    }

    public var version = 1
    public var entries: [Entry] = []

    public init() {}

    public var archivedIDs: Set<String> { Set(entries.map(\.id)) }
    public var takenPaths: Set<String> {
        Set(entries.flatMap { [$0.relativePath] + ($0.companionPaths ?? []) })
    }
    /// Only these are safe to remove from the library.
    public var verifiedIDs: Set<String> { Set(entries.filter(\.verified).map(\.id)) }

    public mutating func record(_ entry: Entry) {
        entries.removeAll { $0.id == entry.id }
        entries.append(entry)
    }

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(self)
    }

    public static func decoded(from data: Data) throws -> ArchiveManifest {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(ArchiveManifest.self, from: data)
    }
}
