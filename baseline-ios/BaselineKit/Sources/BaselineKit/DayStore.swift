import Foundation

/// Combines what several sources know about the same days, and keeps the result on disk
/// so baselines survive between launches and the app opens without waiting on the network.
public enum DayMerge {
    /// Field by field: `primary` wins where it has something, `secondary` fills the gaps.
    public static func merge(primary: RawDay, secondary: RawDay) -> RawDay {
        var out = primary

        // RMSSD is what the scoring is tuned for, so it beats SDNN whichever source it came from.
        let primaryHasRMSSD = primary.hrv != nil && (primary.hrvKind ?? .rmssd) == .rmssd
        let secondaryHasRMSSD = secondary.hrv != nil && (secondary.hrvKind ?? .rmssd) == .rmssd
        if primary.hrv == nil || (!primaryHasRMSSD && secondaryHasRMSSD) {
            out.hrv = secondary.hrv
            out.hrvKind = secondary.hrvKind
        }

        out.sleep = betterSleep(primary.sleep, secondary.sleep)
        if out.naps.isEmpty { out.naps = secondary.naps }
        // The other source's record of the same night is not a nap.
        out.naps = out.napsApartFromNight
        out.restingHR = primary.restingHR ?? secondary.restingHR
        out.respiratoryRate = primary.respiratoryRate ?? secondary.respiratoryRate
        out.spo2 = primary.spo2 ?? secondary.spo2
        out.skinTemperatureDeviation = primary.skinTemperatureDeviation ?? secondary.skinTemperatureDeviation
        out.vo2Max = primary.vo2Max ?? secondary.vo2Max
        if secondary.heartRate.count > primary.heartRate.count { out.heartRate = secondary.heartRate }
        if secondary.stepBuckets.count > primary.stepBuckets.count { out.stepBuckets = secondary.stepBuckets }
        // The phone counts steps the band misses when it is off the wrist, so take the larger total.
        out.steps = [primary.steps, secondary.steps].compactMap { $0 }.max()
        out.activeKcal = primary.activeKcal ?? secondary.activeKcal
        out.basalKcal = primary.basalKcal ?? secondary.basalKcal
        out.totalKcalReported = primary.totalKcalReported ?? secondary.totalKcalReported
        if out.workouts.isEmpty { out.workouts = secondary.workouts }
        return out
    }

    /// Staged sleep beats unstaged; otherwise the longer record wins.
    static func betterSleep(_ a: SleepSession?, _ b: SleepSession?) -> SleepSession? {
        guard let a else { return b }
        guard let b else { return a }
        if a.hasStages != b.hasStages { return a.hasStages ? a : b }
        return a.asleep >= b.asleep ? a : b
    }

    /// Merges two day lists by id; the result is sorted oldest → newest.
    public static func merge(primary: [RawDay], secondary: [RawDay]) -> [RawDay] {
        var byID = Dictionary(secondary.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        for day in primary {
            if let other = byID[day.id] {
                byID[day.id] = merge(primary: day, secondary: other)
            } else {
                byID[day.id] = day
            }
        }
        return byID.values.sorted { $0.id < $1.id }
    }
}

public struct DayStore: Sendable {
    public var url: URL
    /// Days kept on disk: the 30-day baseline window plus room for four weekly comparisons.
    public var retention = 75

    public init(url: URL) {
        self.url = url
    }

    public func load() -> [RawDay] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        // Dates use the default encoding (seconds since the reference date) because it round-trips exactly.
        return ((try? JSONDecoder().decode([RawDay].self, from: data)) ?? []).sorted { $0.id < $1.id }
    }

    /// Writes freshly fetched days over the stored ones of the same id.
    /// - Parameter keepingStoredValues: pass true when a source could not be read this time. Fresh values
    ///   then only fill in or update fields, so a failed sync never erases what an earlier one saved.
    @discardableResult
    public func upsert(_ fresh: [RawDay], keepingStoredValues: Bool = false) throws -> [RawDay] {
        var byID = Dictionary(load().map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        for day in fresh where !day.isEmpty || byID[day.id] == nil {
            if keepingStoredValues, let stored = byID[day.id] {
                byID[day.id] = DayMerge.merge(primary: day, secondary: stored)
            } else {
                byID[day.id] = day
            }
        }
        let all = Array(byID.values.sorted { $0.id < $1.id }.suffix(retention))
        try save(all)
        return all
    }

    public func save(_ days: [RawDay]) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(days).write(to: url, options: .atomic)
    }

    public func clear() {
        try? FileManager.default.removeItem(at: url)
    }
}
