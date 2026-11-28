import CoreGraphics
import Foundation
import KeptCore
import Photos
import SwiftData

/// One journal page, as stored and synced. The page itself is a `JournalPage`
/// document inside `pageData`; the other fields exist so lists can sort and
/// label pages without decoding every document.
///
/// CloudKit requires every attribute to be optional or defaulted, and forbids
/// unique constraints, which is why `dayKey` is not marked unique and duplicates
/// are merged in `JournalStore.mergeDuplicates`.
@Model
final class JournalEntry {
    var dayKey: String = ""
    var title: String = ""
    var pageData: Data = Data()
    var modifiedAt: Date = Date.distantPast
    var createdAt: Date = Date.distantPast
    /// Small JPEGs keyed by `PhotoRef.thumbnailKey`, so a page still shows its
    /// photos on a device whose library does not contain them.
    @Attribute(.externalStorage) var thumbnailData: Data?

    init(dayKey: String, title: String, pageData: Data, modifiedAt: Date, createdAt: Date = Date()) {
        self.dayKey = dayKey
        self.title = title
        self.pageData = pageData
        self.modifiedAt = modifiedAt
        self.createdAt = createdAt
    }

    var page: JournalPage? {
        try? JournalPage.decoded(from: pageData)
    }

    var thumbnails: [String: Data] {
        get {
            guard let thumbnailData else { return [:] }
            return (try? PropertyListDecoder().decode([String: Data].self, from: thumbnailData)) ?? [:]
        }
        set {
            thumbnailData = try? PropertyListEncoder().encode(newValue)
        }
    }
}

@MainActor
enum JournalStore {
    /// iCloud-synced when the app is signed with an iCloud container, otherwise
    /// a local store. The journal keeps working either way.
    static func makeContainer() -> ModelContainer {
        let schema = Schema([JournalEntry.self])
        if let synced = try? ModelContainer(for: schema, configurations: [ModelConfiguration("Journal", schema: schema, cloudKitDatabase: .automatic)]) {
            return synced
        }
        if let local = try? ModelContainer(for: schema, configurations: [ModelConfiguration("Journal", schema: schema, cloudKitDatabase: .none)]) {
            return local
        }
        // Last resort so the app still launches; pages will not persist.
        return try! ModelContainer(for: schema, configurations: [ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)])
    }

    static func entry(for dayKey: String, in context: ModelContext) -> JournalEntry? {
        var descriptor = FetchDescriptor<JournalEntry>(predicate: #Predicate { $0.dayKey == dayKey })
        descriptor.fetchLimit = 4
        let matches = (try? context.fetch(descriptor)) ?? []
        return matches.max { $0.modifiedAt < $1.modifiedAt }
    }

    /// Writes a page. If the stored copy changed since this one was loaded (the
    /// other device synced in an edit), the two are merged item by item rather
    /// than one overwriting the other.
    @discardableResult
    static func save(_ page: JournalPage, thumbnails: [String: Data] = [:], in context: ModelContext) -> JournalPage {
        var result = page
        if let existing = entry(for: page.dayKey, in: context) {
            if let stored = existing.page, stored != page {
                result = JournalPage.merged(stored, page)
            }
            if let data = try? result.encoded(), data != existing.pageData {
                existing.pageData = data
                existing.title = result.title
                existing.modifiedAt = result.modifiedAt
            }
            if !thumbnails.isEmpty {
                var all = existing.thumbnails
                var changed = false
                for (key, data) in thumbnails where all[key] == nil {
                    all[key] = data
                    changed = true
                }
                if changed { existing.thumbnails = all }
            }
        } else if let data = try? result.encoded() {
            let entry = JournalEntry(dayKey: result.dayKey, title: result.title, pageData: data, modifiedAt: result.modifiedAt)
            if !thumbnails.isEmpty { entry.thumbnails = thumbnails }
            context.insert(entry)
        }
        try? context.save()
        return result
    }

    static func delete(dayKey: String, in context: ModelContext) {
        var descriptor = FetchDescriptor<JournalEntry>(predicate: #Predicate { $0.dayKey == dayKey })
        descriptor.fetchLimit = 16
        for entry in (try? context.fetch(descriptor)) ?? [] {
            context.delete(entry)
        }
        try? context.save()
    }

    /// Two devices can each create a page for the same day while offline. Once
    /// both have synced there are two records; fold them into one.
    static func mergeDuplicates(in context: ModelContext) {
        guard let all = try? context.fetch(FetchDescriptor<JournalEntry>()) else { return }
        let grouped = Dictionary(grouping: all, by: \.dayKey)
        var changed = false
        for (_, entries) in grouped where entries.count > 1 {
            let ordered = entries.sorted { $0.createdAt < $1.createdAt }
            let keeper = ordered[0]
            guard var page = keeper.page else { continue }
            var thumbnails = keeper.thumbnails
            for extra in ordered.dropFirst() {
                if let other = extra.page { page = JournalPage.merged(page, other) }
                thumbnails.merge(extra.thumbnails) { mine, _ in mine }
                context.delete(extra)
            }
            if let data = try? page.encoded() {
                keeper.pageData = data
                keeper.title = page.title
                keeper.modifiedAt = page.modifiedAt
                keeper.thumbnails = thumbnails
            }
            changed = true
        }
        if changed { try? context.save() }
    }
}

// MARK: - Building pages from the library

struct ComposedPage {
    var page: JournalPage
    var thumbnails: [String: Data]
}

enum PageBuilder {
    static func subtitle(for dayKey: String) -> String {
        guard let date = DayKey.date(from: dayKey) else { return dayKey }
        return date.formatted(.dateTime.weekday(.wide).day().month(.wide).year())
    }

    /// Small embedded copies of a page's photos.
    static func thumbnails(for refs: [PhotoRef], loader: ImageLoader) async -> [String: Data] {
        var out: [String: Data] = [:]
        for ref in refs {
            guard let local = ref.localID, let asset = PhotoLibrary.asset(id: local) else { continue }
            if let image = await loader.image(for: asset, longEdge: 480), let data = ImageCoding.jpegData(from: image) {
                out[ref.thumbnailKey] = data
            }
        }
        return out
    }

    /// Lays out a page for a day from its best photos.
    static func compose(dayKey: String, title: String, sticker: String?, loader: ImageLoader) async -> ComposedPage {
        let assets = await Task.detached { PhotoLibrary.fetchAssets(onDay: dayKey) }.value
        let candidates = assets.map {
            DayPhoto(id: $0.localIdentifier, takenAt: $0.creationDate ?? .distantPast, isFavorite: $0.isFavorite, isScreenshot: $0.isScreenshot, isVideo: $0.isVideo)
        }
        let pickedIDs = DayPhotoPicker.pick(candidates)
        let byID = Dictionary(uniqueKeysWithValues: assets.map { ($0.localIdentifier, $0) })
        let picked = pickedIDs.compactMap { byID[$0] }
        let refs = await PhotoLibrary.makeRefs(for: picked)
        let page = PageComposer.compose(dayKey: dayKey, title: title, subtitle: subtitle(for: dayKey), photos: refs, sticker: sticker)
        return ComposedPage(page: page, thumbnails: await thumbnails(for: refs, loader: loader))
    }
}

// MARK: - Days worth keeping

struct SuggestedDay: Identifiable, Equatable {
    var suggestion: DaySuggestion
    var placeName: String?
    var previewIDs: [String]

    var id: String { suggestion.dayKey }

    var title: String {
        switch suggestion.reason {
        case .newPlace: return placeName.map { "First time in \($0)" } ?? "Somewhere new"
        case .trip: return placeName ?? "Away from home"
        case .birthday: return "Birthday"
        case .bigDay: return placeName ?? "A day to remember"
        }
    }
}

enum Suggester {
    struct Scan: Sendable {
        var days: [DaySummary]
        var previews: [String: [String]]
        var located: [(id: String, point: GeoPoint)]
    }

    /// One pass over the library's metadata. No image data is read.
    nonisolated static func scan(labels: [String: [String: Float]] = [:]) -> Scan {
        let calendar = Calendar.current
        var days: [String: DaySummary] = [:]
        var previews: [String: [String]] = [:]
        var located: [(id: String, point: GeoPoint)] = []

        for asset in PhotoLibrary.fetchAssets(includeVideos: true, newestFirst: false) {
            let point = asset.geoPoint
            if let point { located.append((asset.localIdentifier, point)) }
            guard let date = asset.creationDate, !asset.isScreenshot else { continue }
            let key = DayKey.make(from: date, calendar: calendar)
            var day = days[key] ?? DaySummary(dayKey: key, photoCount: 0)
            day.photoCount += 1
            if asset.isFavorite { day.favoriteCount += 1 }
            if let point { day.points.append(point) }
            if let found = labels[asset.localIdentifier] {
                day.labels.formUnion(found.filter { $0.value >= 0.3 }.keys)
            }
            days[key] = day
            if !asset.isVideo, (previews[key]?.count ?? 0) < 3 {
                previews[key, default: []].append(asset.localIdentifier)
            }
        }
        return Scan(days: Array(days.values), previews: previews, located: located)
    }
}
