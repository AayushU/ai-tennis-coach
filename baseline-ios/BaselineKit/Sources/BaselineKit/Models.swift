import Foundation

// MARK: - Profile

public enum Sex: String, Codable, Sendable, CaseIterable {
    case male, female, unspecified
}

public struct UserProfile: Codable, Sendable, Equatable {
    public var age: Int
    public var sex: Sex
    /// Set when the user knows their true max heart rate; otherwise Tanaka (208 − 0.7 · age).
    public var maxHeartRateOverride: Double?
    /// Baseline sleep need, before strain and debt are added.
    public var sleepGoalHours: Double

    public init(age: Int = 30, sex: Sex = .unspecified, maxHeartRateOverride: Double? = nil, sleepGoalHours: Double = 7.75) {
        self.age = age
        self.sex = sex
        self.maxHeartRateOverride = maxHeartRateOverride
        self.sleepGoalHours = sleepGoalHours
    }

    public var maxHeartRate: Double {
        maxHeartRateOverride ?? (208 - 0.7 * Double(age))
    }
}

// MARK: - Raw data (what a data source delivers)

public enum SleepStage: String, Codable, Sendable, CaseIterable {
    case awake, rem, light, deep
    /// Asleep, but the source did not say which stage.
    case asleep

    public var title: String {
        switch self {
        case .awake: return "Awake"
        case .rem: return "REM"
        case .light: return "Light"
        case .deep: return "Deep"
        case .asleep: return "Asleep"
        }
    }

    /// Row in a hypnogram, top to bottom.
    public var depth: Int {
        switch self {
        case .awake: return 0
        case .rem: return 1
        case .light, .asleep: return 2
        case .deep: return 3
        }
    }
}

public struct SleepSegment: Codable, Sendable, Hashable {
    public var stage: SleepStage
    public var start: Date
    public var end: Date

    public init(stage: SleepStage, start: Date, end: Date) {
        self.stage = stage
        self.start = start
        self.end = end
    }

    public var duration: TimeInterval { max(0, end.timeIntervalSince(start)) }
}

public struct SleepSession: Codable, Sendable, Hashable {
    public var segments: [SleepSegment]

    public init(segments: [SleepSegment]) {
        self.segments = segments.sorted { $0.start < $1.start }
    }

    public var start: Date { segments.map(\.start).min() ?? .distantPast }
    public var end: Date { segments.map(\.end).max() ?? .distantPast }
    /// First fall-asleep to final wake-up, awake time included.
    public var inBed: TimeInterval { max(0, end.timeIntervalSince(start)) }
    public var asleep: TimeInterval { segments.filter { $0.stage != .awake }.map(\.duration).reduce(0, +) }
    public var awake: TimeInterval { duration(of: .awake) }
    public var hasStages: Bool { segments.contains { $0.stage == .rem || $0.stage == .light || $0.stage == .deep } }

    public func duration(of stage: SleepStage) -> TimeInterval {
        segments.filter { $0.stage == stage }.map(\.duration).reduce(0, +)
    }

    /// Deep + REM share of total sleep.
    public var restorativeShare: Double? {
        guard hasStages, asleep > 0 else { return nil }
        return (duration(of: .deep) + duration(of: .rem)) / asleep
    }

    public func contains(_ date: Date) -> Bool { start <= date && date <= end }
    public func overlaps(_ other: SleepSession) -> Bool { start < other.end && other.start < end }

    /// The night from first falling asleep to the final wake-up: lying awake at either end is dropped.
    public func trimmingAwakeEnds() -> SleepSession {
        var trimmed = segments
        while let first = trimmed.first, first.stage == .awake { trimmed.removeFirst() }
        while let last = trimmed.last, last.stage == .awake { trimmed.removeLast() }
        return SleepSession(segments: trimmed)
    }
}

public struct HeartRatePoint: Codable, Sendable, Hashable {
    public var date: Date
    public var bpm: Double

    public init(date: Date, bpm: Double) {
        self.date = date
        self.bpm = bpm
    }
}

/// Steps counted in a short interval; used to tell movement from stress.
public struct StepBucket: Codable, Sendable, Hashable {
    public var start: Date
    public var end: Date
    public var count: Double

    public init(start: Date, end: Date, count: Double) {
        self.start = start
        self.end = end
        self.count = count
    }
}

public enum WorkoutKind: String, Codable, Sendable {
    case strength, cardio, other
}

public struct Workout: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var kind: WorkoutKind
    public var start: Date
    public var end: Date
    public var energyKcal: Double?

    public init(id: String, name: String, kind: WorkoutKind, start: Date, end: Date, energyKcal: Double? = nil) {
        self.id = id
        self.name = name
        self.kind = kind
        self.start = start
        self.end = end
        self.energyKcal = energyKcal
    }

    public var duration: TimeInterval { max(0, end.timeIntervalSince(start)) }
    public func contains(_ date: Date) -> Bool { start <= date && date <= end }
}

/// Which variability statistic an HRV value is. Fitbit and WHOOP report RMSSD; Apple Watch reports SDNN.
/// The two are not interchangeable, so a baseline only ever mixes values of one kind.
public enum HRVKind: String, Codable, Sendable {
    case rmssd, sdnn
}

/// Everything known about one calendar day, before any scoring.
public struct RawDay: Codable, Sendable, Hashable, Identifiable {
    /// Local calendar day, "yyyy-MM-dd".
    public var id: String
    /// Start of that day in the user's time zone.
    public var date: Date

    /// The main sleep that ended on this day's morning.
    public var sleep: SleepSession?
    /// Shorter sleeps that ended on this day.
    public var naps: [SleepSession]

    /// Overnight heart-rate variability, in milliseconds.
    public var hrv: Double?
    public var hrvKind: HRVKind?
    public var restingHR: Double?
    /// Breaths per minute during sleep.
    public var respiratoryRate: Double?
    /// Blood oxygen, 0…1.
    public var spo2: Double?
    /// Skin temperature deviation from the personal baseline, °C.
    public var skinTemperatureDeviation: Double?
    public var vo2Max: Double?

    public var heartRate: [HeartRatePoint]
    public var stepBuckets: [StepBucket]
    public var steps: Double?
    public var activeKcal: Double?
    public var basalKcal: Double?
    /// Used when a source reports only the day's total burn.
    public var totalKcalReported: Double?
    public var workouts: [Workout]

    public init(id: String, date: Date) {
        self.id = id
        self.date = date
        self.naps = []
        self.heartRate = []
        self.stepBuckets = []
        self.workouts = []
    }

    /// Naps that are not a second record of the night itself. Two devices (or one device through two
    /// services) can both report the same night, and the copy must not be credited as a nap.
    public var napsApartFromNight: [SleepSession] {
        guard let sleep else { return naps }
        return naps.filter { !$0.overlaps(sleep) }
    }

    public var totalKcal: Double? {
        if let activeKcal, let basalKcal { return activeKcal + basalKcal }
        return totalKcalReported ?? activeKcal
    }

    /// True when the day carries nothing a score could be built from.
    public var isEmpty: Bool {
        sleep == nil && hrv == nil && restingHR == nil && heartRate.isEmpty && steps == nil && workouts.isEmpty
    }
}

// MARK: - Scores

public struct Baseline: Codable, Sendable, Hashable {
    public var mean: Double
    public var sd: Double
    public var samples: Int

    public init(mean: Double, sd: Double, samples: Int) {
        self.mean = mean
        self.sd = sd
        self.samples = samples
    }

    public func z(_ value: Double) -> Double { (value - mean) / sd }
}

public enum RecoveryZone: String, Codable, Sendable {
    case green, yellow, red

    public init(_ recovery: Double) {
        switch recovery.rounded() {
        case 67...: self = .green
        case 34...: self = .yellow
        default: self = .red
        }
    }
}

public enum StressContext: String, Codable, Sendable {
    case sleep, awake, activity
}

public struct StressPoint: Codable, Sendable, Hashable {
    public var date: Date
    /// 0 (calm) … 3 (high).
    public var level: Double
    public var context: StressContext

    public init(date: Date, level: Double, context: StressContext) {
        self.date = date
        self.level = level
        self.context = context
    }
}

public enum StressBand: String, Sendable {
    case low, medium, high

    public init(_ level: Double) {
        switch level {
        case 2...: self = .high
        case 1...: self = .medium
        default: self = .low
        }
    }

    public var title: String { rawValue.uppercased() }
}

/// How tonight's (or last night's) sleep need is put together, in seconds.
public struct SleepNeed: Codable, Sendable, Hashable {
    public var baseline: TimeInterval
    public var strain: TimeInterval
    public var debt: TimeInterval
    public var napCredit: TimeInterval

    public init(baseline: TimeInterval, strain: TimeInterval = 0, debt: TimeInterval = 0, napCredit: TimeInterval = 0) {
        self.baseline = baseline
        self.strain = strain
        self.debt = debt
        self.napCredit = napCredit
    }

    public var total: TimeInterval {
        max(baseline * 0.75, baseline + strain + debt - napCredit)
    }
}

/// One day with every score derived from it.
public struct DayScores: Sendable, Identifiable {
    public var raw: RawDay
    public var id: String { raw.id }
    public var date: Date { raw.date }

    // Recovery
    public var recovery: Double?
    /// Fewer than a week of HRV nights: the baseline is still mostly a population prior.
    public var isCalibrating = false
    /// No HRV for this night; recovery rests on resting heart rate, breathing and sleep alone.
    public var recoveryIsEstimate = false
    public var hrvBaseline: Baseline?
    public var rhrBaseline: Baseline?
    public var respBaseline: Baseline?

    // Strain
    public var strain: Double = 0
    public var trimp: Double = 0
    /// Seconds below zone 1, then in zones 1…5.
    public var zoneSeconds: [Double] = Array(repeating: 0, count: 6)
    public var workoutStrain: [String: Double] = [:]
    public var strengthSeconds: TimeInterval = 0
    public var maxHeartRateSeen: Double?
    public var averageHeartRate: Double?

    // Sleep
    /// The need that last night's sleep is measured against.
    public var sleepNeed: SleepNeed
    public var sleepPerformance: Double?
    public var hoursVsNeeded: Double?
    public var sleepConsistency: Double?
    public var sleepEfficiency: Double?
    /// Share of the night spent at a high stress level, 0…1.
    public var sleepStress: Double?
    /// Sleep still owed after last night.
    public var sleepDebt: TimeInterval = 0

    // Stress
    public var stress: [StressPoint] = []

    public init(raw: RawDay, sleepNeed: SleepNeed) {
        self.raw = raw
        self.sleepNeed = sleepNeed
    }

    public var recoveryZone: RecoveryZone? { recovery.map(RecoveryZone.init) }
    public var hasHeartRate: Bool { !raw.heartRate.isEmpty }

    /// Seconds in zones `range` (1…5).
    public func zoneTime(_ range: ClosedRange<Int>) -> TimeInterval {
        range.map { zoneSeconds[$0] }.reduce(0, +)
    }

    public var latestStress: StressPoint? { stress.last }

    /// Mean level while awake and not exercising.
    public var averageAwakeStress: Double? {
        let values = stress.filter { $0.context == .awake }.map(\.level)
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }
}

extension Comparable {
    func clamped(_ lo: Self, _ hi: Self) -> Self { min(max(self, lo), hi) }
}
