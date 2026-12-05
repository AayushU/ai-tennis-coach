import Foundation

/// All scoring lives here, as plain functions over `RawDay` values.
///
/// The recovery, strain and baseline maths started from Pulsr's MIT-licensed `ScoreEngine`
/// (https://github.com/0xCodez/pulsr) and were adapted for a Fitbit tracker: RMSSD instead of SDNN,
/// heart-rate-reserve zones, a four-part sleep score, running sleep debt and a motion-aware stress level.
/// Every formula is written up in docs/ALGORITHMS.md — keep the two in sync.
public enum ScoreEngine {
    public static let baselineWindow = 30
    public static let calibrationNights = 7

    // MARK: Pipeline

    /// `days` must be sorted oldest → newest. Each day is scored against the days before it.
    public static func score(_ days: [RawDay], profile: UserProfile, calendar: Calendar = .current) -> [DayScores] {
        var result: [DayScores] = []
        result.reserveCapacity(days.count)

        for (i, raw) in days.enumerated() {
            let history = Array(days[max(0, i - baselineWindow)..<i])
            let previous = result.last

            let need = sleepNeed(profile: profile, previous: previous)
            var s = DayScores(raw: raw, sleepNeed: need)

            // Baselines. HRV only ever compares like with like (RMSSD vs RMSSD).
            let kind = raw.hrvKind ?? history.last(where: { $0.hrv != nil })?.hrvKind ?? .rmssd
            // A zero or negative reading is a sensor dropout, and its logarithm would poison the baseline.
            let hrvHistory = history.filter { ($0.hrv ?? 0) > 0 && ($0.hrvKind ?? .rmssd) == kind }.compactMap(\.hrv)
            s.hrvBaseline = baseline(hrvHistory.map { log($0) }, prior: hrvPrior(kind))
            s.rhrBaseline = baseline(history.compactMap(\.restingHR), prior: Baseline(mean: 60, sd: 5, samples: 0))
            s.respBaseline = baseline(history.compactMap(\.respiratoryRate), prior: Baseline(mean: 15, sd: 1, samples: 0))
            s.isCalibrating = hrvHistory.count < calibrationNights

            let minutes = perMinute(raw.heartRate)
            let resting = raw.restingHR ?? fallbackRestingHR(history: history, minutes: minutes)

            // Strain
            let load = strain(minutes: minutes, restingHR: resting, profile: profile, workouts: raw.workouts)
            s.strain = load.strain
            s.trimp = load.trimp
            s.zoneSeconds = load.zoneSeconds
            s.workoutStrain = load.perWorkout
            s.strengthSeconds = raw.workouts.filter { $0.kind == .strength }.map(\.duration).reduce(0, +)
            if !minutes.isEmpty {
                s.maxHeartRateSeen = minutes.map(\.bpm).max()
                s.averageHeartRate = minutes.map(\.bpm).reduce(0, +) / Double(minutes.count)
            }

            // Stress
            // Tonight's sleep usually starts before midnight, so the evening tail of this day belongs to it.
            let nextSleep = i + 1 < days.count ? days[i + 1].sleep : nil
            s.stress = stress(minutes: minutes, restingHR: resting, maxHR: profile.maxHeartRate,
                              sleeps: [raw.sleep, nextSleep].compactMap { $0 } + raw.napsApartFromNight,
                              workouts: raw.workouts, steps: raw.stepBuckets)

            // Sleep
            if let sleep = raw.sleep {
                let priorSleeps = history.suffix(4).compactMap(\.sleep)
                let asleep = sleep.asleep
                s.hoursVsNeeded = min(1, asleep / need.total)
                s.sleepEfficiency = sleep.inBed > 0 ? min(1, asleep / sleep.inBed) : nil
                s.sleepConsistency = consistency(sleep, previous: priorSleeps, calendar: calendar)
                s.sleepStress = sleepStress((previous?.stress ?? []) + s.stress, sleep: sleep)
                s.sleepPerformance = sleepPerformance(hoursVsNeeded: s.hoursVsNeeded ?? 0,
                                                      consistency: s.sleepConsistency,
                                                      efficiency: s.sleepEfficiency,
                                                      highStressShare: s.sleepStress)
            }
            s.sleepDebt = sleepDebt(previous: previous?.sleepDebt ?? 0, need: need, asleep: raw.sleep?.asleep)

            // Recovery
            let rec = recovery(raw: raw, hrvBase: s.hrvBaseline, rhrBase: s.rhrBaseline, respBase: s.respBaseline,
                               sleepPerformance: s.sleepPerformance)
            s.recovery = rec?.score
            s.recoveryIsEstimate = rec?.isEstimate ?? false

            result.append(s)
        }
        return result
    }

    // MARK: Baselines

    static func hrvPrior(_ kind: HRVKind) -> Baseline {
        // Typical adult overnight values; replaced by the personal baseline within about a week.
        Baseline(mean: log(kind == .rmssd ? 40 : 45), sd: 0.30, samples: 0)
    }

    /// Mean / SD of recent values, shrunk toward a population prior while there are few samples.
    public static func baseline(_ values: [Double], prior: Baseline?) -> Baseline? {
        let n = Double(values.count)
        guard n > 0 || prior != nil else { return nil }
        let k = 4.0  // prior weight, in "nights"
        let sampleMean = n > 0 ? values.reduce(0, +) / n : 0
        let sampleVar = n > 1 ? values.map { pow($0 - sampleMean, 2) }.reduce(0, +) / (n - 1) : 0
        guard let prior else {
            guard n >= 3 else { return nil }
            return Baseline(mean: sampleMean, sd: max(sqrt(sampleVar), 0.1), samples: values.count)
        }
        let mean = (n * sampleMean + k * prior.mean) / (n + k)
        let variance = (max(n - 1, 0) * sampleVar + k * prior.sd * prior.sd) / (max(n - 1, 0) + k)
        return Baseline(mean: mean, sd: max(sqrt(variance), prior.sd * 0.35), samples: values.count)
    }

    /// Stand-in resting heart rate for strain and stress on a day the source did not report one:
    /// the recent personal average, else the calmest stretch of the day itself. A population figure
    /// is the last resort, because guessing too low turns an ordinary day into a hard one.
    static func fallbackRestingHR(history: [RawDay], minutes: [HeartRatePoint]) -> Double {
        let recent = history.suffix(14).compactMap(\.restingHR)
        if !recent.isEmpty { return recent.reduce(0, +) / Double(recent.count) }
        if minutes.count >= 60 {
            let sorted = minutes.map(\.bpm).sorted()
            return sorted[sorted.count / 20]   // 5th percentile
        }
        return 60
    }

    // MARK: Recovery (0–100)

    /// HRV-led composite of z-scores against the personal baseline, squashed onto 0–100.
    /// Without HRV the remaining signals still give a number, flagged as an estimate.
    ///
    /// The weights, slope and offset are fitted to 254 days of one person's WHOOP export (HRV, resting
    /// heart rate, respiratory rate and sleep performance in, WHOOP's recovery out). With HRV the fit is
    /// within 6 points on an average day; without it, within 10. docs/ALGORITHMS.md has the details.
    public static func recovery(raw: RawDay, hrvBase: Baseline?, rhrBase: Baseline?, respBase: Baseline?,
                                sleepPerformance: Double?) -> (score: Double, isEstimate: Bool)? {
        let zHRV: Double? = {
            guard let hrv = raw.hrv, hrv > 0, let hrvBase else { return nil }
            return hrvBase.z(log(hrv)).clamped(-3, 3)
        }()
        let zRHR: Double? = {
            guard let rhr = raw.restingHR, let rhrBase else { return nil }
            return (-rhrBase.z(rhr)).clamped(-3, 3)
        }()
        let zResp: Double? = {
            guard let resp = raw.respiratoryRate, let respBase else { return nil }
            return -abs(respBase.z(resp)).clamped(0, 3)
        }()
        let zSleep = sleepPerformance.map { (($0 / 100 - 0.75) / 0.12).clamped(-3, 2) }
        // Sleep alone says too little about the body to call it recovery.
        guard zHRV != nil || raw.restingHR != nil else { return nil }

        // HRV carries most of the signal when it is there. Without it resting heart rate has to stand in,
        // and the curve is flatter because the estimate deserves less confidence.
        let w: RecoveryWeights = zHRV != nil ? .withHRV : .withoutHRV
        var composite = 0.0
        var weight = 0.0
        for (z, share) in [(zHRV, w.hrv), (zRHR, w.rhr), (zResp, w.resp), (zSleep, w.sleep)] {
            if let z, share > 0 { composite += share * z; weight += share }
        }
        guard weight > 0 else { return nil }
        composite /= weight
        let score = (100 / (1 + exp(-(w.slope * composite + w.offset)))).clamped(1, 99)
        return (score, zHRV == nil)
    }

    struct RecoveryWeights {
        var hrv, rhr, resp, sleep, slope, offset: Double
        static let withHRV = RecoveryWeights(hrv: 0.60, rhr: 0.10, resp: 0.05, sleep: 0.25, slope: 1.2, offset: 0.65)
        static let withoutHRV = RecoveryWeights(hrv: 0, rhr: 0.55, resp: 0.05, sleep: 0.40, slope: 0.95, offset: 0.62)
    }

    // MARK: Strain (0–21)

    public struct StrainResult: Sendable {
        public var strain: Double
        public var trimp: Double
        public var zoneSeconds: [Double]
        public var perWorkout: [String: Double]
    }

    /// Banister TRIMP accumulated per minute, mapped onto a 0–21 saturating scale.
    public static func strain(heartRate: [HeartRatePoint], restingHR: Double, profile: UserProfile, workouts: [Workout]) -> StrainResult {
        strain(minutes: perMinute(heartRate), restingHR: restingHR, profile: profile, workouts: workouts)
    }

    static func strain(minutes: [HeartRatePoint], restingHR: Double, profile: UserProfile, workouts: [Workout]) -> StrainResult {
        let filled = fillGaps(minutes)
        let maxHR = max(profile.maxHeartRate, restingHR + 20)
        let (a, b) = trimpConstants(profile.sex)
        var trimp = 0.0
        var zones = Array(repeating: 0.0, count: 6)
        var perWorkoutTrimp: [String: Double] = [:]

        for p in filled {
            let hrr = ((p.bpm - restingHR) / (maxHR - restingHR)).clamped(0, 1)
            zones[zoneIndex(reserve: hrr)] += 60
            guard hrr >= 0.25 else { continue }   // sitting and light movement count as rest
            let load = hrr * a * exp(b * hrr)
            trimp += load
            if let w = workouts.first(where: { $0.contains(p.date) }) {
                perWorkoutTrimp[w.id, default: 0] += load
            }
        }
        return StrainResult(strain: strainScale(trimp), trimp: trimp, zoneSeconds: zones,
                            perWorkout: perWorkoutTrimp.mapValues(strainScale))
    }

    /// Banister's sex-specific weighting; the midpoint when sex is not given.
    static func trimpConstants(_ sex: Sex) -> (Double, Double) {
        switch sex {
        case .male: return (0.64, 1.92)
        case .female: return (0.86, 1.67)
        case .unspecified: return (0.75, 1.795)
        }
    }

    public static func strainScale(_ trimp: Double) -> Double { 21 * (1 - exp(-trimp / 125)) }

    /// 0 = below zone 1, 1…5 = zones at 50/60/70/80/90 % of heart-rate reserve (Karvonen).
    public static func zoneIndex(reserve: Double) -> Int {
        switch reserve {
        case ..<0.5: return 0
        case ..<0.6: return 1
        case ..<0.7: return 2
        case ..<0.8: return 3
        case ..<0.9: return 4
        default: return 5
        }
    }

    /// Lower heart-rate bound of each zone 1…5, in bpm.
    public static func zoneBounds(restingHR: Double, maxHR: Double) -> [Double] {
        [0.5, 0.6, 0.7, 0.8, 0.9].map { restingHR + $0 * (maxHR - restingHR) }
    }

    /// Collapses any sampling rate to one mean value per minute, oldest first.
    public static func perMinute(_ points: [HeartRatePoint]) -> [HeartRatePoint] {
        guard !points.isEmpty else { return [] }
        var sums: [Int: (Double, Double)] = [:]
        for p in points where p.bpm > 20 && p.bpm < 250 {
            let minute = Int(floor(p.date.timeIntervalSinceReferenceDate / 60))
            let cur = sums[minute] ?? (0, 0)
            sums[minute] = (cur.0 + p.bpm, cur.1 + 1)
        }
        return sums.keys.sorted().map { m in
            let (sum, n) = sums[m]!
            return HeartRatePoint(date: Date(timeIntervalSinceReferenceDate: Double(m) * 60), bpm: sum / n)
        }
    }

    /// Bridges short gaps (band briefly off the skin, sparse background sampling) by linear interpolation.
    static func fillGaps(_ points: [HeartRatePoint]) -> [HeartRatePoint] {
        guard points.count > 1 else { return points }
        var out: [HeartRatePoint] = []
        out.reserveCapacity(points.count)
        for (p, next) in zip(points, points.dropFirst()) {
            out.append(p)
            let gap = Int((next.date.timeIntervalSince(p.date) / 60).rounded())
            guard gap > 1, gap <= 10 else { continue }
            for m in 1..<gap {
                let t = Double(m) / Double(gap)
                out.append(HeartRatePoint(date: p.date.addingTimeInterval(Double(m) * 60), bpm: p.bpm + (next.bpm - p.bpm) * t))
            }
        }
        out.append(points[points.count - 1])
        return out
    }

    /// Strain range that best matches today's recovery.
    public static func strainTarget(recovery: Double?) -> ClosedRange<Double> {
        guard let recovery else { return 10...14 }
        switch RecoveryZone(recovery) {
        case .green: return 14...18
        case .yellow: return 10...14
        case .red: return 4...10
        }
    }

    // MARK: Sleep

    static let maxSleepDebt: TimeInterval = 1.5 * 3600

    /// The need for the night that ends on the morning after `previous`.
    public static func sleepNeed(profile: UserProfile, previous: DayScores?) -> SleepNeed {
        var need = SleepNeed(baseline: profile.sleepGoalHours * 3600)
        guard let previous else { return need }
        if previous.strain > 10 { need.strain = (previous.strain - 10) * 0.06 * 3600 }
        need.debt = previous.sleepDebt
        need.napCredit = previous.raw.napsApartFromNight.map(\.asleep).reduce(0, +)
        return need
    }

    /// Debt is the extra sleep owed tonight. Half of each night's shortfall is carried over, extra sleep
    /// pays it down, and whatever is left fades by half per night so one bad week cannot haunt the next.
    public static func sleepDebt(previous: TimeInterval, need: SleepNeed, asleep: TimeInterval?) -> TimeInterval {
        guard let asleep else { return previous * 0.5 }
        let needBeforeDebt = max(need.baseline * 0.75, need.baseline + need.strain - need.napCredit)
        return (0.5 * previous + 0.5 * (needBeforeDebt - asleep)).clamped(0, maxSleepDebt)
    }

    /// Hours against need carry most of the score, and most of that credit is earned by the time 70 % of
    /// the need is met; the rest comes from consistency, efficiency and a calm night.
    /// The shape and weights are fitted to 260 nights of one person's WHOOP export, where they land within
    /// 3.5 points of WHOOP's figure on an average night. A perfect night scores 93, because WHOOP itself
    /// gave nothing above 90 in that history.
    public static func sleepPerformance(hoursVsNeeded: Double, consistency: Double?, efficiency: Double?, highStressShare: Double?) -> Double {
        let h = hoursVsNeeded.clamped(0, 1)
        let c = (consistency ?? 0.7).clamped(0, 1)
        let e = (efficiency ?? 0.9).clamped(0, 1)
        let calm = 1 - (highStressShare ?? 0).clamped(0, 1)
        let core = min(h, sufficiencyKnee) / sufficiencyKnee
        let extra = max(0, h - sufficiencyKnee) / (1 - sufficiencyKnee)
        return 100 * (0.56 * core + 0.08 * extra + 0.22 * c + 0.04 * e + 0.03 * calm)
    }

    /// Share of the sleep need by which most of the hours credit has been earned.
    static let sufficiencyKnee = 0.7
    /// Average shift in bedtime and wake time, in minutes, at which consistency reaches zero.
    static let consistencySpanMinutes = 240.0

    /// 1 = went to bed and woke up at exactly the same times as the previous nights.
    public static func consistency(_ sleep: SleepSession, previous: [SleepSession], calendar: Calendar) -> Double? {
        guard !previous.isEmpty else { return nil }
        func minuteOfDay(_ d: Date) -> Double {
            let c = calendar.dateComponents([.hour, .minute], from: d)
            return Double((c.hour ?? 0) * 60 + (c.minute ?? 0))
        }
        /// Shortest way round the clock, so 23:50 and 00:10 are 20 minutes apart.
        func gap(_ a: Double, _ b: Double) -> Double {
            let d = abs(a - b).truncatingRemainder(dividingBy: 1440)
            return min(d, 1440 - d)
        }
        let n = Double(previous.count)
        let bedDev = previous.map { gap(minuteOfDay($0.start), minuteOfDay(sleep.start)) }.reduce(0, +) / n
        let wakeDev = previous.map { gap(minuteOfDay($0.end), minuteOfDay(sleep.end)) }.reduce(0, +) / n
        return (1 - (bedDev + wakeDev) / 2 / consistencySpanMinutes).clamped(0, 1)
    }

    /// Share of the night spent at a high stress level.
    static func sleepStress(_ stress: [StressPoint], sleep: SleepSession) -> Double? {
        let night = stress.filter { $0.context == .sleep && sleep.contains($0.date) }
        guard !night.isEmpty else { return nil }
        return Double(night.filter { StressBand($0.level) == .high }.count) / Double(night.count)
    }

    /// Suggested bedtime so that `need` is met before the usual wake-up time.
    public static func recommendedBedtime(days: [DayScores], need: TimeInterval, calendar: Calendar, now: Date) -> Date? {
        let wakes = days.suffix(7).compactMap { $0.raw.sleep?.end }
        guard !wakes.isEmpty else { return nil }
        let avgMinute = wakes.map { Double(calendar.component(.hour, from: $0) * 60 + calendar.component(.minute, from: $0)) }
            .reduce(0, +) / Double(wakes.count)
        guard let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) else { return nil }
        let wake = tomorrow.addingTimeInterval(avgMinute * 60)
        return wake.addingTimeInterval(-need / 0.92)   // allow for ~8 % time awake in bed
    }

    // MARK: Stress (0–3)

    public static let stressBucket: TimeInterval = 300

    /// Heart rate above the resting level reads as stress unless the body is plainly moving.
    /// Workouts and brisk walking are labelled as activity; lighter movement discounts the level.
    static func stress(minutes: [HeartRatePoint], restingHR: Double, maxHR: Double, sleeps: [SleepSession],
                       workouts: [Workout], steps: [StepBucket]) -> [StressPoint] {
        guard !minutes.isEmpty else { return [] }
        let span = 0.35 * (max(maxHR, restingHR + 20) - restingHR)

        // Steps per minute, keyed by minute index.
        var cadence: [Int: Double] = [:]
        for bucket in steps where bucket.count > 0 {
            let first = Int(floor(bucket.start.timeIntervalSinceReferenceDate / 60))
            let last = max(first, Int(ceil(bucket.end.timeIntervalSinceReferenceDate / 60)) - 1)
            let perMinute = bucket.count / Double(last - first + 1)
            for m in first...last { cadence[m, default: 0] += perMinute }
        }

        struct Acc { var sum = 0.0; var n = 0.0; var sleep = 0.0; var activity = 0.0 }
        var buckets: [Int: Acc] = [:]
        for p in minutes {
            let t = p.date.timeIntervalSinceReferenceDate
            let motion = ((cadence[Int(floor(t / 60))] ?? 0) / 80).clamped(0, 1)
            let asleep = sleeps.contains { $0.contains(p.date) }
            let active = !asleep && (motion >= 0.75 || workouts.contains { $0.contains(p.date) })

            let level: Double
            if asleep {
                // Sleeping heart rate normally sits a little under the resting figure, so the floor is lower.
                level = 3 * ((p.bpm - (restingHR - 10)) / span).clamped(0, 1)
            } else {
                level = 3 * ((p.bpm - (restingHR - 2)) / span * (1 - 0.5 * motion)).clamped(0, 1)
            }
            let key = Int(floor(t / stressBucket))
            var acc = buckets[key] ?? Acc()
            acc.sum += level; acc.n += 1
            if asleep { acc.sleep += 1 }
            if active { acc.activity += 1 }
            buckets[key] = acc
        }
        return buckets.keys.sorted().map { key in
            let acc = buckets[key]!
            let context: StressContext = acc.sleep * 2 > acc.n ? .sleep : (acc.activity * 2 >= acc.n ? .activity : .awake)
            return StressPoint(date: Date(timeIntervalSinceReferenceDate: Double(key) * stressBucket),
                               level: acc.sum / acc.n, context: context)
        }
    }
}
