import CoreLocation
import Foundation
import KeptCore
import Observation

enum AppSection: String, CaseIterable, Identifiable {
    case sort, cleanUp, journal, footprints, discover, archive, settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .sort: return "Sort"
        case .cleanUp: return "Clean Up"
        case .journal: return "Journal"
        case .footprints: return "Footprints"
        case .discover: return "Discover"
        case .archive: return "Archive"
        case .settings: return "Settings"
        }
    }

    var symbol: String {
        switch self {
        case .sort: return "rectangle.stack"
        case .cleanUp: return "sparkles"
        case .journal: return "book.pages"
        case .footprints: return "map"
        case .discover: return "magnifyingglass"
        case .archive: return "externaldrive"
        case .settings: return "gearshape"
        }
    }

    /// The Mac gets the whole-library tools; iPhone and iPad get the swipe deck.
    static var available: [AppSection] {
        #if os(macOS)
        return [.cleanUp, .journal, .footprints, .discover, .archive]
        #else
        return [.sort, .journal, .footprints, .settings]
        #endif
    }
}

struct Birthday: Codable, Identifiable, Equatable {
    var id = UUID()
    var name: String
    var month: Int
    var day: Int
}

struct SettingsData: Codable, Equatable {
    var blurSensitivity: BlurSensitivity = .balanced
    /// Hash bits two photos may differ by and still count as duplicates.
    var duplicateTolerance = 3
    var largeVideoMegabytes = 100
    var birthdays: [Birthday] = []
    var skippedDays: [String] = []
    var quota = DailyQuota()
    var archiveBookmark: Data?
    var placeNames: [String: String] = [:]
}

@MainActor
@Observable
final class AppSettings {
    private static let key = "settings.v1"
    private(set) var data: SettingsData

    init() {
        if let stored = UserDefaults.standard.data(forKey: Self.key),
           let decoded = try? JSONDecoder().decode(SettingsData.self, from: stored) {
            data = decoded
        } else {
            data = SettingsData()
        }
    }

    func update(_ change: (inout SettingsData) -> Void) {
        var copy = data
        change(&copy)
        guard copy != data else { return }
        data = copy
        if let encoded = try? JSONEncoder().encode(copy) {
            UserDefaults.standard.set(encoded, forKey: Self.key)
        }
    }
}

enum Handoff {
    /// Must match `NSUserActivityTypes` in Info.plist.
    static let pageActivity = "app.kept.page"
    static let dayKeyField = "dayKey"
}

@MainActor
@Observable
final class AppModel {
    let library = PhotoLibrary()
    let store = Store()
    let settings = AppSettings()
    let indexer: LibraryIndexer

    var section: AppSection = AppSection.available[0]
    /// Day keys of open pages; the journal's navigation path.
    var journalPath: [String] = []
    var isPaywallShown = false

    @ObservationIgnored private let geocoder = CLGeocoder()

    init() {
        indexer = LibraryIndexer(loader: library.loader)
    }

    var today: String {
        DayKey.make(from: Date())
    }

    func openPage(_ dayKey: String) {
        section = .journal
        journalPath = [dayKey]
    }

    // MARK: Free tier

    var isPro: Bool { store.isPro }

    var quotaRemaining: Int {
        settings.data.quota.remaining(on: today)
    }

    /// Spend from today's free allowance. Pro is unlimited. Shows the paywall and
    /// returns false when the allowance cannot cover `amount`.
    func spendQuota(_ amount: Int = 1) -> Bool {
        if isPro { return true }
        var quota = settings.data.quota
        let allowed = quota.consume(amount, on: today)
        if allowed {
            settings.update { $0.quota = quota }
        } else {
            isPaywallShown = true
        }
        return allowed
    }

    func refundQuota(_ amount: Int = 1) {
        guard !isPro else { return }
        var quota = settings.data.quota
        quota.refund(amount, on: today)
        settings.update { $0.quota = quota }
    }

    // MARK: Place names

    /// A town or city name for a coordinate. Only the coordinate is sent to the
    /// system geocoder, never a photo, and answers are remembered.
    func placeName(for point: GeoPoint) async -> String? {
        let key = String(format: "%.2f,%.2f", point.latitude, point.longitude)
        if let known = settings.data.placeNames[key] { return known.isEmpty ? nil : known }
        let location = CLLocation(latitude: point.latitude, longitude: point.longitude)
        guard let placemark = try? await geocoder.reverseGeocodeLocation(location).first else { return nil }
        let name = placemark.locality ?? placemark.administrativeArea ?? placemark.country ?? ""
        settings.update { $0.placeNames[key] = name }
        return name.isEmpty ? nil : name
    }
}
