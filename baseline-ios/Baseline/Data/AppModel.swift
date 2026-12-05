import Foundation
import Observation
import BaselineKit

/// Preferences that survive relaunches.
struct AppSettings: Codable, Equatable {
    var profile = UserProfile()
    /// Explore the app with generated data instead of a real source.
    var useDemoData = false
    /// The user has been through the Apple Health permission sheet.
    var healthKitEnabled = false
    var googleClientID = ""
    var hasOnboarded = false
    /// Show strain as 0–100 % of the 21-point scale.
    var strainAsPercent = false
    /// Age and sex were typed in by hand, so Health must not overwrite them.
    var profileEditedByHand = false
    /// When each source was last read in full; nil means its history still has to be fetched.
    var lastHealthSync: Date?
    var lastGoogleSync: Date?

    private static let key = "baseline.settings.v1"

    static func load() -> AppSettings {
        guard let data = UserDefaults.standard.data(forKey: key),
              let settings = try? JSONDecoder().decode(AppSettings.self, from: data) else { return AppSettings() }
        return settings
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) { UserDefaults.standard.set(data, forKey: Self.key) }
    }
}

enum Screen: String, Hashable {
    case recovery, sleep, strain
}

@MainActor
@Observable
final class AppModel {
    private(set) var days: [DayScores] = []
    var selectedIndex = 0
    private(set) var isSyncing = false
    /// True until the first set of scores is on screen.
    private(set) var isLoading = true
    private(set) var lastSync: Date?
    /// The most recent problem worth telling the user about; cleared by the next clean sync.
    private(set) var syncError: String?
    private(set) var sourceNotes: [String] = []
    private(set) var googleConnected = false
    /// The max heart rate the scores are using: the user's own figure, else the higher of the age estimate and the highest reading on record.
    private(set) var effectiveMaxHeartRate: Double = 0
    private(set) var maxHeartRateIsObserved = false

    var settings: AppSettings {
        didSet {
            guard settings != oldValue else { return }
            settings.save()
            if settings.profile != oldValue.profile { Task { await rescore() } }
            if settings.useDemoData != oldValue.useDemoData { Task { await reload() } }
        }
    }

    /// Set by launch arguments so a screenshot run can open straight onto a screen.
    var initialScreen: Screen?
    var initialTab = 0
    /// Card to scroll to once the first screen is up (also from launch arguments).
    var initialAnchor: String?

    private var raw: [RawDay] = []
    private var scoringGeneration = 0
    private let calendar = Calendar.current
    private let health = HealthKitSource()
    private let google = GoogleAuth()
    private let store: DayStore
    /// Days fetched on first launch: the 30-day baseline plus two weeks of weekly comparisons.
    private let historyDays = 45

    init() {
        var settings = AppSettings.load()
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--demo") {
            settings.useDemoData = true
            settings.hasOnboarded = true
        }
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        self.store = DayStore(url: folder.appendingPathComponent("days.json"))
        self.settings = settings

        if let screen = arguments.first(where: { $0.hasPrefix("--screen=") })?.dropFirst("--screen=".count) {
            initialScreen = Screen(rawValue: String(screen))
            if screen == "trends" { initialTab = 1 }
            if screen == "settings" { initialTab = 2 }
        }
        initialAnchor = arguments.first(where: { $0.hasPrefix("--anchor=") }).map { String($0.dropFirst("--anchor=".count)) }
        googleConnected = google.isConnected
    }

    // MARK: Derived state

    var today: DayScores? { days.last }
    var selected: DayScores? { days.indices.contains(selectedIndex) ? days[selectedIndex] : nil }
    var isViewingToday: Bool { selectedIndex == days.count - 1 }
    var hasRealSource: Bool { settings.healthKitEnabled || googleConnected }
    var healthAvailable: Bool { HealthKitSource.isAvailable }

    func reading(_ kind: MetricKind) -> MetricReading {
        Dashboard.reading(kind, days: days, index: selectedIndex)
    }

    func step(_ delta: Int) {
        selectedIndex = min(max(0, selectedIndex + delta), max(0, days.count - 1))
    }

    /// The need for the coming night, given how today has gone so far.
    var tonightNeed: SleepNeed? {
        today.map { ScoreEngine.sleepNeed(profile: settings.profile, previous: $0) }
    }

    // MARK: Loading

    /// Shows what is on disk straight away, then syncs.
    func start() async {
        if settings.useDemoData {
            await reload()
            return
        }
        raw = store.load()
        await rescore()
        await refresh()
    }

    /// Rebuilds everything after the data mode changed.
    func reload() async {
        // Nothing on screen yet: say "reading" rather than "no data" until the first scores arrive.
        if days.isEmpty { isLoading = true }
        if settings.useDemoData {
            raw = await demoDays()
            syncError = nil
            sourceNotes = []
            await rescore()
        } else {
            raw = store.load()
            await rescore()
            await refresh()
        }
    }

    func refresh() async {
        guard !isSyncing else { return }
        if settings.useDemoData {
            raw = await demoDays()
            await rescore()
            return
        }
        guard hasRealSource else { return }
        isSyncing = true
        defer { isSyncing = false }

        let now = Date()
        let todayStart = calendar.startOfDay(for: now)
        var problems: [String] = []
        var notes: [String] = []
        var fromHealth: [RawDay] = []
        var fromGoogle: [RawDay] = []
        var aSourceFailed = false

        if settings.healthKitEnabled, HealthKitSource.isAvailable {
            do {
                let from = syncStart(lastSuccess: settings.lastHealthSync, todayStart: todayStart)
                fromHealth = try await health.fetchDays(from: from, through: now, calendar: calendar)
                adoptHealthProfile(now: now)
                settings.lastHealthSync = now
            } catch {
                aSourceFailed = true
                problems.append("Apple Health: \(error.localizedDescription)")
            }
        }
        if googleConnected {
            do {
                let from = syncStart(lastSuccess: settings.lastGoogleSync, todayStart: todayStart)
                let result = try await googleClient().fetchDays(from: from, through: now)
                fromGoogle = result.days
                notes = result.warnings
                settings.lastGoogleSync = now
            } catch GoogleHealthError.unauthorized {
                // The stored tokens no longer work; the user has to connect again.
                aSourceFailed = true
                disconnectGoogle()
                problems.append(GoogleHealthError.unauthorized.localizedDescription)
            } catch {
                aSourceFailed = true
                problems.append("Google Health: \(error.localizedDescription)")
            }
        }

        // Google is the Fitbit's own record (and the only place its HRV lives); Health fills whatever is missing.
        let merged = DayMerge.merge(primary: fromGoogle, secondary: fromHealth)
        if !merged.isEmpty {
            do {
                // If a source could not be read, what it saved on an earlier sync must survive this one.
                raw = try store.upsert(merged, keepingStoredValues: aSourceFailed)
            } catch {
                problems.append("Could not save to disk: \(error.localizedDescription)")
                raw = DayMerge.merge(primary: merged, secondary: raw)
            }
        }
        if problems.isEmpty { lastSync = now }
        syncError = problems.isEmpty ? nil : problems.joined(separator: "\n")
        sourceNotes = notes
        await rescore()
    }

    /// The first day a source should be asked for. A source that has never been read in full gets the whole
    /// history. Otherwise: back to its last good sync, and further if recent days are still empty, because a
    /// band that had not synced for a while fills those in late.
    private func syncStart(lastSuccess: Date?, todayStart: Date) -> Date {
        let full = calendar.date(byAdding: .day, value: -(historyDays - 1), to: todayStart) ?? todayStart
        guard let lastSuccess else { return full }
        var start = calendar.date(byAdding: .day, value: -2, to: min(todayStart, calendar.startOfDay(for: lastSuccess))) ?? full
        if let hollow = raw.suffix(14).first(where: { $0.sleep == nil && $0.heartRate.isEmpty }) {
            start = min(start, hollow.date)
        }
        return max(full, start)
    }

    private func demoDays() async -> [RawDay] {
        let count = historyDays
        let calendar = calendar
        return await Task.detached(priority: .userInitiated) {
            DemoData.days(count: count, endingAt: Date(), calendar: calendar)
        }.value
    }

    private func rescore() async {
        let raw = trimmed(self.raw)
        var profile = settings.profile
        // An age formula is only a guess; a harder effort on record is better evidence of the real ceiling.
        maxHeartRateIsObserved = false
        if profile.maxHeartRateOverride == nil,
           let seen = raw.compactMap({ ScoreEngine.perMinute($0.heartRate).map(\.bpm).max() }).max(),
           seen > profile.maxHeartRate, seen <= 215 {
            profile.maxHeartRateOverride = seen.rounded()
            maxHeartRateIsObserved = true
        }
        effectiveMaxHeartRate = profile.maxHeartRate
        let calendar = calendar
        let wasOnToday = days.isEmpty || isViewingToday
        let selectedID = selected?.id
        scoringGeneration += 1
        let generation = scoringGeneration
        let scored = await Task.detached(priority: .userInitiated) {
            ScoreEngine.score(raw, profile: profile, calendar: calendar)
        }.value
        // A newer scoring pass started while this one ran; its result is the one to show.
        guard generation == scoringGeneration else { return }
        days = scored
        isLoading = false
        if wasOnToday {
            selectedIndex = max(0, scored.count - 1)
        } else if let selectedID, let index = scored.firstIndex(where: { $0.id == selectedID }) {
            selectedIndex = index
        } else {
            selectedIndex = max(0, scored.count - 1)
        }
    }

    /// Drops empty days at the start of the history and makes sure today is present.
    private func trimmed(_ days: [RawDay]) -> [RawDay] {
        var days = Array(days.drop { $0.isEmpty })
        let todayStart = calendar.startOfDay(for: Date())
        let todayID = DayID.string(for: todayStart, calendar: calendar)
        if let last = days.last, last.id < todayID {
            days.append(RawDay(id: todayID, date: todayStart))
        }
        return days
    }

    // MARK: Sources

    func connectHealth() async {
        do {
            try await health.requestAuthorization()
            settings.lastHealthSync = nil
            settings.healthKitEnabled = true
            settings.useDemoData = false
            settings.hasOnboarded = true
            await reload()
        } catch {
            syncError = "Apple Health: \(error.localizedDescription)"
        }
    }

    func connectGoogle() async {
        do {
            try await google.signIn(clientID: settings.googleClientID)
            settings.lastGoogleSync = nil
            googleConnected = true
            settings.useDemoData = false
            settings.hasOnboarded = true
            if !settings.profileEditedByHand, let age = try? await googleClient().fetchAge(), age > 0 {
                settings.profile.age = age
            }
            await reload()
        } catch GoogleAuth.AuthError.cancelled {
            // Backing out of the sign-in sheet is not an error.
        } catch {
            syncError = "Google Health: \(error.localizedDescription)"
        }
    }

    func disconnectGoogle() {
        google.signOut()
        googleConnected = false
        settings.lastGoogleSync = nil
    }

    func useDemo() {
        settings.hasOnboarded = true
        settings.useDemoData = true
    }

    func clearCache() async {
        store.clear()
        raw = []
        lastSync = nil
        settings.lastHealthSync = nil
        settings.lastGoogleSync = nil
        await reload()
    }

    private func googleClient() -> GoogleHealthClient {
        let google = google
        let clientID = settings.googleClientID
        return GoogleHealthClient(
            transport: { request in
                let (data, response) = try await URLSession.shared.data(for: request)
                guard let http = response as? HTTPURLResponse else { throw GoogleHealthError.invalidResponse }
                return (data, http)
            },
            accessToken: { force in try await google.accessToken(clientID: clientID, forceRefresh: force) },
            calendar: calendar)
    }

    private func adoptHealthProfile(now: Date) {
        guard !settings.profileEditedByHand else { return }
        let (age, sex) = health.characteristics(calendar: calendar, now: now)
        if let age, age > 0 { settings.profile.age = age }
        if let sex { settings.profile.sex = sex }
    }
}
