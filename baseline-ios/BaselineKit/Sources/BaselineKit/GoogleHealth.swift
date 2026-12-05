import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Client for the Google Health API v4 — where a Fitbit Air's data lives once the Google Health app has synced it.
/// Field names and limits follow the API's discovery document (https://health.googleapis.com/$discovery/rest?version=v4).
public enum GoogleHealth {
    public static let baseURL = URL(string: "https://health.googleapis.com/v4")!
    public static let authorizationEndpoint = URL(string: "https://accounts.google.com/o/oauth2/v2/auth")!
    public static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!

    /// Read-only access to exactly what the scores need.
    public static let scopes = [
        "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
        "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
        "https://www.googleapis.com/auth/googlehealth.sleep.readonly",
        "https://www.googleapis.com/auth/googlehealth.profile.readonly",
    ]
}

public enum GoogleHealthError: Error, Equatable, LocalizedError {
    /// The token was rejected even after a refresh; the user has to sign in again.
    case unauthorized
    case api(status: Int, message: String)
    case invalidResponse

    public var errorDescription: String? {
        switch self {
        case .unauthorized: return "Google Health sign-in has expired. Connect again in Settings."
        case .api(let status, let message): return "Google Health error \(status): \(message)"
        case .invalidResponse: return "Google Health sent a response that could not be read."
        }
    }
}

public typealias HTTPTransport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

public struct GoogleHealthResult: Sendable {
    public var days: [RawDay]
    /// Data types that could not be read (not supported by the device, scope not granted, …).
    public var warnings: [String]
}

public struct GoogleHealthClient: Sendable {
    public var transport: HTTPTransport
    /// Returns a bearer token; called with `true` after a 401 to force a refresh.
    public var accessToken: @Sendable (_ forceRefresh: Bool) async throws -> String
    public var calendar: Calendar
    public var baseURL: URL
    /// Seconds to wait before retrying a throttled or failed request; tests set this to zero.
    public var retryDelay: TimeInterval = 1

    public init(transport: @escaping HTTPTransport,
                accessToken: @escaping @Sendable (_ forceRefresh: Bool) async throws -> String,
                calendar: Calendar = .current,
                baseURL: URL = GoogleHealth.baseURL) {
        self.transport = transport
        self.accessToken = accessToken
        self.calendar = calendar
        self.baseURL = baseURL
    }

    // MARK: High level

    /// Everything for the local days `first … last` (both inclusive), one `RawDay` per day.
    public func fetchDays(from first: Date, through last: Date) async throws -> GoogleHealthResult {
        let start = calendar.startOfDay(for: first)
        let lastStart = calendar.startOfDay(for: last)
        guard start <= lastStart, let end = calendar.date(byAdding: .day, value: 1, to: lastStart) else {
            return GoogleHealthResult(days: [], warnings: [])
        }

        var days: [String: RawDay] = [:]
        var cursor = start
        while cursor < end {
            let id = DayID.string(for: cursor, calendar: calendar)
            days[id] = RawDay(id: id, date: cursor)
            cursor = calendar.date(byAdding: .day, value: 1, to: cursor) ?? end
        }
        var warnings: [String] = []

        /// Runs one data type; a type the account cannot serve is noted and skipped, not fatal.
        func attempt(_ label: String, _ work: () async throws -> Void) async throws {
            do {
                try await work()
            } catch GoogleHealthError.api(let status, let message) where status != 429 && status < 500 {
                warnings.append("\(label): \(message)")
            } catch GoogleHealthError.invalidResponse {
                // One data type in an unexpected shape should not cost the rest of the sync.
                warnings.append("\(label): the response could not be read")
            }
        }
        func update(_ date: CivilDate?, _ change: (inout RawDay) -> Void) {
            guard let date else { return }
            let id = DayID.string(year: date.year, month: date.month, day: date.day)
            guard var day = days[id] else { return }
            change(&day)
            days[id] = day
        }
        func update(at instant: Date, _ change: (inout RawDay) -> Void) {
            let id = DayID.string(for: instant, calendar: calendar)
            guard var day = days[id] else { return }
            change(&day)
            days[id] = day
        }

        // Daily vitals.
        try await attempt("Heart rate variability") {
            for p in try await listDaily("daily-heart-rate-variability", from: start, to: end) {
                guard let v = p.dailyHeartRateVariability else { continue }
                let readings = [v.averageHeartRateVariabilityMilliseconds?.value, v.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds?.value]
                guard let ms = readings.compactMap({ $0 }).first(where: { $0 > 0 }) else { continue }
                update(v.date) { $0.hrv = ms; $0.hrvKind = .rmssd }
            }
        }
        try await attempt("Resting heart rate") {
            for p in try await listDaily("daily-resting-heart-rate", from: start, to: end) {
                guard let v = p.dailyRestingHeartRate, let bpm = v.beatsPerMinute?.value, bpm > 0 else { continue }
                update(v.date) { $0.restingHR = bpm }
            }
        }
        try await attempt("Respiratory rate") {
            for p in try await listDaily("daily-respiratory-rate", from: start, to: end) {
                guard let v = p.dailyRespiratoryRate else { continue }
                update(v.date) { $0.respiratoryRate = v.breathsPerMinute?.value }
            }
        }
        try await attempt("Blood oxygen") {
            for p in try await listDaily("daily-oxygen-saturation", from: start, to: end) {
                guard let v = p.dailyOxygenSaturation else { continue }
                update(v.date) { $0.spo2 = v.averagePercentage.map { $0.value / 100 } }
            }
        }
        try await attempt("Skin temperature") {
            for p in try await listDaily("daily-sleep-temperature-derivations", from: start, to: end) {
                guard let v = p.dailySleepTemperatureDerivations,
                      let night = v.nightlyTemperatureCelsius?.value, let base = v.baselineTemperatureCelsius?.value else { continue }
                update(v.date) { $0.skinTemperatureDeviation = night - base }
            }
        }
        try await attempt("VO2 max") {
            for p in try await listDaily("daily-vo2-max", from: start, to: end) {
                guard let v = p.dailyVo2Max else { continue }
                update(v.date) { $0.vo2Max = v.vo2Max?.value }
            }
        }

        // Sleep: the session belongs to the day it ended on.
        try await attempt("Sleep") {
            let filter = "sleep.interval.civil_end_time >= \"\(civilString(start))\" AND sleep.interval.civil_end_time < \"\(civilString(end))\""
            let points = try await list("sleep", filter: filter, pageSize: 25)
            var perDay: [String: [(session: SleepSession, nap: Bool, main: Bool)]] = [:]
            for p in points {
                guard let s = p.sleep, let session = GoogleHealthParser.session(from: s) else { continue }
                let id = DayID.string(for: session.end, calendar: calendar)
                perDay[id, default: []].append((session, s.metadata?.nap ?? false, s.metadata?.mainSleep ?? false))
            }
            for (id, sessions) in perDay {
                guard var day = days[id] else { continue }
                // The night is the session Google marks as main; failing that, the longest one of three hours or more.
                let candidates = sessions.filter { !$0.nap }
                let main = candidates.first(where: \.main)
                    ?? candidates.filter { $0.session.asleep >= SleepAssembler.minimumNight }.max { $0.session.asleep < $1.session.asleep }
                day.sleep = main?.session
                day.naps = sessions.filter { $0.session != main?.session }.map(\.session).sorted { $0.start < $1.start }
                // A second record of the same night (another device syncing into the account) is not a nap.
                day.naps = day.napsApartFromNight
                days[id] = day
            }
        }

        // Workouts.
        try await attempt("Exercise") {
            let filter = "exercise.interval.civil_start_time >= \"\(civilString(start))\" AND exercise.interval.civil_start_time < \"\(civilString(end))\""
            for p in try await list("exercise", filter: filter, pageSize: 25) {
                guard let e = p.exercise, let workout = GoogleHealthParser.workout(from: e, name: p.name) else { continue }
                update(at: workout.start) { $0.workouts.append(workout) }
            }
        }

        // Heart rate, one value per minute. The API caps this type at 14 days per request.
        try await attempt("Heart rate") {
            for (from, to) in chunks(from: start, to: end, days: 7) {
                for point in try await rollUp("heart-rate", from: from, to: to, window: 60) {
                    guard let t = point.startTime.flatMap(GoogleHealthParser.timestamp),
                          let bpm = point.heartRate?.beatsPerMinuteAvg?.value else { continue }
                    update(at: t) { $0.heartRate.append(HeartRatePoint(date: t, bpm: bpm)) }
                }
            }
        }

        // Steps in five-minute buckets (also gives the daily total).
        try await attempt("Steps") {
            for (from, to) in chunks(from: start, to: end, days: 30) {
                for point in try await rollUp("steps", from: from, to: to, window: 300) {
                    guard let t0 = point.startTime.flatMap(GoogleHealthParser.timestamp),
                          let count = point.steps?.countSum?.value else { continue }
                    let t1 = point.endTime.flatMap(GoogleHealthParser.timestamp) ?? t0.addingTimeInterval(300)
                    update(at: t0) {
                        $0.steps = ($0.steps ?? 0) + count
                        if count > 0 { $0.stepBuckets.append(StepBucket(start: t0, end: t1, count: count)) }
                    }
                }
            }
        }

        // Energy.
        try await attempt("Active energy") {
            for (from, to) in chunks(from: start, to: end, days: 90) {
                for point in try await dailyRollUp("active-energy-burned", from: from, to: to) {
                    update(point.civilStartTime?.date) { $0.activeKcal = point.activeEnergyBurned?.kcalSum?.value }
                }
            }
        }
        try await attempt("Total calories") {
            for (from, to) in chunks(from: start, to: end, days: 14) {
                for point in try await dailyRollUp("total-calories", from: from, to: to) {
                    update(point.civilStartTime?.date) { day in
                        guard let total = point.totalCalories?.kcalSum?.value else { return }
                        day.totalKcalReported = total
                        if let active = day.activeKcal { day.basalKcal = max(0, total - active) }
                    }
                }
            }
        }

        let sorted = days.values.sorted { $0.id < $1.id }.map { day -> RawDay in
            var day = day
            day.heartRate.sort { $0.date < $1.date }
            day.stepBuckets.sort { $0.start < $1.start }
            day.workouts.sort { $0.start < $1.start }
            return day
        }
        return GoogleHealthResult(days: sorted, warnings: warnings)
    }

    /// The account holder's age, if the profile scope was granted.
    public func fetchAge() async throws -> Int? {
        let data = try await send(method: "GET", path: "users/me/profile", query: [], body: nil)
        return (try? JSONDecoder().decode(ProfileResponse.self, from: data))?.age
    }

    // MARK: Endpoints

    func listDaily(_ type: String, from start: Date, to end: Date) async throws -> [DataPoint] {
        let field = type.replacingOccurrences(of: "-", with: "_") + ".date"
        let filter = "\(field) >= \"\(DayID.string(for: start, calendar: calendar))\" AND \(field) < \"\(DayID.string(for: end, calendar: calendar))\""
        return try await list(type, filter: filter, pageSize: 1000)
    }

    func list(_ type: String, filter: String, pageSize: Int) async throws -> [DataPoint] {
        var out: [DataPoint] = []
        var token: String?
        repeat {
            var query = [URLQueryItem(name: "filter", value: filter), URLQueryItem(name: "pageSize", value: String(pageSize))]
            if let token { query.append(URLQueryItem(name: "pageToken", value: token)) }
            let data = try await send(method: "GET", path: "users/me/dataTypes/\(type)/dataPoints", query: query, body: nil)
            let page = try decode(ListResponse.self, data)
            out += page.dataPoints ?? []
            token = page.nextPageToken.flatMap { $0.isEmpty ? nil : $0 }
        } while token != nil && out.count < 200_000
        return out
    }

    /// Fixed-size windows over physical time; `from`/`to` is a closed-open range.
    func rollUp(_ type: String, from: Date, to: Date, window: Int) async throws -> [RollupPoint] {
        let body: [String: Any] = [
            "range": ["startTime": GoogleHealthParser.rfc3339(from), "endTime": GoogleHealthParser.rfc3339(to)],
            "windowSize": "\(window)s",
            "pageSize": 10000,
        ]
        return try await rollupPages(path: "users/me/dataTypes/\(type)/dataPoints:rollUp", body: body)
    }

    /// One bucket per local calendar day; `from`/`to` are day starts, `to` exclusive.
    func dailyRollUp(_ type: String, from: Date, to: Date) async throws -> [RollupPoint] {
        func civil(_ d: Date) -> [String: Any] {
            let c = calendar.dateComponents([.year, .month, .day], from: d)
            return ["date": ["year": c.year ?? 0, "month": c.month ?? 0, "day": c.day ?? 0]]
        }
        // The API documents windowSizeDays as optional but rejects requests that leave it out.
        let body: [String: Any] = ["range": ["start": civil(from), "end": civil(to)], "windowSizeDays": 1]
        return try await rollupPages(path: "users/me/dataTypes/\(type)/dataPoints:dailyRollUp", body: body)
    }

    private func rollupPages(path: String, body: [String: Any]) async throws -> [RollupPoint] {
        var out: [RollupPoint] = []
        var token: String?
        repeat {
            var body = body
            if let token { body["pageToken"] = token }
            let payload = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
            let data = try await send(method: "POST", path: path, query: [], body: payload)
            let page = try decode(RollupResponse.self, data)
            out += page.rollupDataPoints ?? []
            token = page.nextPageToken.flatMap { $0.isEmpty ? nil : $0 }
        } while token != nil && out.count < 500_000
        return out
    }

    // MARK: Transport

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) } catch { throw GoogleHealthError.invalidResponse }
    }

    func send(method: String, path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            components.queryItems = query
            // URLComponents leaves "+" alone, which servers read as a space.
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var refreshed = false
        var attempt = 0
        while true {
            var request = URLRequest(url: components.url!)
            request.httpMethod = method
            request.timeoutInterval = 30
            request.setValue("Bearer \(try await accessToken(refreshed))", forHTTPHeaderField: "Authorization")
            if let body {
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (data, response) = try await transport(request)
            switch response.statusCode {
            case 200..<300:
                return data
            case 401 where !refreshed:
                refreshed = true
            case 401:
                throw GoogleHealthError.unauthorized
            case 429, 500...599:
                attempt += 1
                guard attempt <= 2 else { throw GoogleHealthError.api(status: response.statusCode, message: Self.message(in: data)) }
                let header = response.value(forHTTPHeaderField: "Retry-After").flatMap(Double.init)
                let wait = retryDelay == 0 ? 0 : min(header ?? retryDelay * Double(attempt), 10)
                if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            default:
                throw GoogleHealthError.api(status: response.statusCode, message: Self.message(in: data))
            }
        }
    }

    static func message(in data: Data) -> String {
        if let envelope = try? JSONDecoder().decode(ErrorEnvelope.self, from: data), let message = envelope.error?.message {
            return message
        }
        return String(data: data.prefix(200), encoding: .utf8) ?? "unknown error"
    }

    // MARK: Helpers

    /// Local wall-clock time without an offset, as civil-time filters require.
    func civilString(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        func pad(_ n: Int?) -> String { let n = n ?? 0; return n < 10 ? "0\(n)" : "\(n)" }
        return "\(DayID.string(year: c.year ?? 0, month: c.month ?? 0, day: c.day ?? 0))T\(pad(c.hour)):\(pad(c.minute)):\(pad(c.second))"
    }

    /// Splits `from ..< to` into pieces of at most `days` calendar days.
    func chunks(from: Date, to: Date, days: Int) -> [(Date, Date)] {
        var out: [(Date, Date)] = []
        var cursor = from
        while cursor < to {
            let next = min(to, calendar.date(byAdding: .day, value: days, to: cursor) ?? to)
            out.append((cursor, next))
            cursor = next
        }
        return out
    }
}

// MARK: - Wire format

/// A JSON number that may arrive as a string: protobuf encodes 64-bit integers that way.
struct Num: Decodable, Sendable {
    var value: Double

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let d = try? c.decode(Double.self) {
            value = d
        } else if let s = try? c.decode(String.self), let d = Double(s) {
            value = d
        } else {
            throw DecodingError.dataCorruptedError(in: c, debugDescription: "not a number")
        }
    }
}

struct CivilDate: Decodable, Sendable {
    var year: Int
    var month: Int
    var day: Int
}

struct CivilDateTime: Decodable, Sendable {
    var date: CivilDate?
}

struct ListResponse: Decodable {
    var dataPoints: [DataPoint]?
    var nextPageToken: String?
}

struct RollupResponse: Decodable {
    var rollupDataPoints: [RollupPoint]?
    var nextPageToken: String?
}

struct ErrorEnvelope: Decodable {
    struct Body: Decodable { var message: String? }
    var error: Body?
}

struct ProfileResponse: Decodable {
    var age: Int?
}

struct DataPoint: Decodable {
    struct DailyHRV: Decodable {
        var date: CivilDate?
        var averageHeartRateVariabilityMilliseconds: Num?
        var deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: Num?
    }
    struct DailyRHR: Decodable {
        var date: CivilDate?
        var beatsPerMinute: Num?
    }
    struct DailyResp: Decodable {
        var date: CivilDate?
        var breathsPerMinute: Num?
    }
    struct DailySpO2: Decodable {
        var date: CivilDate?
        var averagePercentage: Num?
    }
    struct DailyVO2: Decodable {
        var date: CivilDate?
        var vo2Max: Num?
    }
    struct DailyTemp: Decodable {
        var date: CivilDate?
        var nightlyTemperatureCelsius: Num?
        var baselineTemperatureCelsius: Num?
    }
    struct Interval: Decodable {
        var startTime: String?
        var endTime: String?
    }
    struct Sleep: Decodable {
        struct Stage: Decodable {
            var type: String?
            var startTime: String?
            var endTime: String?
        }
        struct Metadata: Decodable {
            var nap: Bool?
            var mainSleep: Bool?
        }
        var interval: Interval?
        var stages: [Stage]?
        var metadata: Metadata?
    }
    struct Exercise: Decodable {
        struct Metrics: Decodable {
            var caloriesKcal: Num?
        }
        var interval: Interval?
        var displayName: String?
        var exerciseType: String?
        var metricsSummary: Metrics?
    }

    var name: String?
    var dailyHeartRateVariability: DailyHRV?
    var dailyRestingHeartRate: DailyRHR?
    var dailyRespiratoryRate: DailyResp?
    var dailyOxygenSaturation: DailySpO2?
    var dailyVo2Max: DailyVO2?
    var dailySleepTemperatureDerivations: DailyTemp?
    var sleep: Sleep?
    var exercise: Exercise?
}

struct RollupPoint: Decodable {
    struct HeartRate: Decodable { var beatsPerMinuteAvg: Num? }
    struct Steps: Decodable { var countSum: Num? }
    struct Energy: Decodable { var kcalSum: Num? }

    var startTime: String?
    var endTime: String?
    var civilStartTime: CivilDateTime?
    var heartRate: HeartRate?
    var steps: Steps?
    var totalCalories: Energy?
    var activeEnergyBurned: Energy?
}

// MARK: - Parsing

enum GoogleHealthParser {
    /// Exercise types that count as strength work rather than cardio.
    static let strengthTypes: Set<String> = [
        "STRENGTH_TRAINING", "WEIGHTLIFTING", "WEIGHTS", "FREE_WEIGHTS", "WEIGHT_MACHINES", "POWERLIFTING",
        "FUNCTIONAL_STRENGTH_TRAINING", "RESISTANCE_BANDS", "BODY_WEIGHT", "CALISTHENICS", "CORE_TRAINING", "TRX",
        "WALK_WITH_WEIGHTS",
    ]
    static let restfulTypes: Set<String> = ["MEDITATE", "STRETCHING", "TAI_CHI", "FISHING", "BILLIARDS", "MUSICAL_PERFORMANCE"]

    static func session(from sleep: DataPoint.Sleep) -> SleepSession? {
        var segments: [SleepSegment] = (sleep.stages ?? []).compactMap { stage in
            guard let start = stage.startTime.flatMap(timestamp), let end = stage.endTime.flatMap(timestamp), end > start else { return nil }
            let mapped: SleepStage
            switch stage.type {
            case "AWAKE", "RESTLESS": mapped = .awake
            case "LIGHT": mapped = .light
            case "DEEP": mapped = .deep
            case "REM": mapped = .rem
            case "ASLEEP", "SLEEP_STAGE_TYPE_UNSPECIFIED", nil: mapped = .asleep
            // A stage name this version does not know is not counted as sleep.
            default: mapped = .awake
            }
            return SleepSegment(stage: mapped, start: start, end: end)
        }
        if segments.isEmpty {
            guard let start = sleep.interval?.startTime.flatMap(timestamp),
                  let end = sleep.interval?.endTime.flatMap(timestamp), end > start else { return nil }
            segments = [SleepSegment(stage: .asleep, start: start, end: end)]
        }
        let session = SleepSession(segments: segments).trimmingAwakeEnds()
        return session.segments.isEmpty ? nil : session
    }

    static func workout(from exercise: DataPoint.Exercise, name: String?) -> Workout? {
        guard let start = exercise.interval?.startTime.flatMap(timestamp),
              let end = exercise.interval?.endTime.flatMap(timestamp), end > start else { return nil }
        let type = exercise.exerciseType ?? "WORKOUT"
        let kind: WorkoutKind = strengthTypes.contains(type) ? .strength : (restfulTypes.contains(type) ? .other : .cardio)
        let title = exercise.displayName.flatMap { $0.isEmpty ? nil : $0 }
            ?? type.split(separator: "_").map { $0.prefix(1) + $0.dropFirst().lowercased() }.joined(separator: " ")
        let id = name?.split(separator: "/").last.map(String.init) ?? "\(type)-\(Int(start.timeIntervalSince1970))"
        return Workout(id: id, name: title, kind: kind, start: start, end: end, energyKcal: exercise.metricsSummary?.caloriesKcal?.value)
    }

    /// RFC 3339, with or without fractional seconds, "Z" or a numeric offset.
    static func timestamp(_ text: String) -> Date? {
        let s = Array(text.utf8)
        guard s.count >= 20, s[4] == 45, s[7] == 45, s[10] == 84 || s[10] == 116 || s[10] == 32, s[13] == 58, s[16] == 58 else { return nil }
        func int(_ from: Int, _ length: Int) -> Int? {
            var v = 0
            for i in from..<(from + length) {
                guard i < s.count, s[i] >= 48, s[i] <= 57 else { return nil }
                v = v * 10 + Int(s[i] - 48)
            }
            return v
        }
        guard let year = int(0, 4), let month = int(5, 2), let day = int(8, 2),
              let hour = int(11, 2), let minute = int(14, 2), let second = int(17, 2) else { return nil }
        var i = 19
        var fraction = 0.0
        if i < s.count, s[i] == 46 {
            i += 1
            var scale = 0.1
            while i < s.count, s[i] >= 48, s[i] <= 57 {
                fraction += Double(s[i] - 48) * scale
                scale /= 10
                i += 1
            }
        }
        var offset = 0
        guard i < s.count else { return nil }
        if s[i] == 43 || s[i] == 45 {
            guard let h = int(i + 1, 2), let m = int(i + 4, 2) else { return nil }
            offset = (h * 3600 + m * 60) * (s[i] == 45 ? -1 : 1)
        } else if s[i] != 90 && s[i] != 122 {
            return nil
        }
        // Days since 1970-01-01 (Howard Hinnant's civil-days algorithm).
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        let days = era * 146097 + doe - 719468
        let seconds = days * 86400 + hour * 3600 + minute * 60 + second - offset
        return Date(timeIntervalSince1970: Double(seconds) + fraction)
    }

    /// UTC, whole seconds: "2026-03-29T13:18:32Z".
    static func rfc3339(_ date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        func pad(_ n: Int?) -> String { let n = n ?? 0; return n < 10 ? "0\(n)" : "\(n)" }
        return "\(DayID.string(year: c.year ?? 0, month: c.month ?? 0, day: c.day ?? 0))T\(pad(c.hour)):\(pad(c.minute)):\(pad(c.second))Z"
    }
}
