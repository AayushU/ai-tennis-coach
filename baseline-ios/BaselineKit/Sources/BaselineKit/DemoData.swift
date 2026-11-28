import Foundation

/// Deterministic, plausible wearable data so the app can be explored — and tested —
/// before any real source is connected. The same seed always yields the same history.
public enum DemoData {
    struct RNG {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E3779B97F4A7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
            z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
            return z ^ (z >> 31)
        }
        /// Uniform in 0..<1.
        mutating func unit() -> Double { Double(next() >> 11) / Double(1 << 53) }
        mutating func uniform(_ lo: Double, _ hi: Double) -> Double { lo + (hi - lo) * unit() }
        /// Roughly normal, mean 0 and SD 1.
        mutating func normal() -> Double { (0..<6).map { _ in unit() }.reduce(0, +) * 1.4142 - 4.2426 }
        mutating func chance(_ p: Double) -> Bool { unit() < p }
    }

    public static let profile = UserProfile(age: 31, sex: .male, sleepGoalHours: 7.75)

    public static func days(count: Int = 45, endingAt now: Date, calendar: Calendar = .current, seed: UInt64 = 7) -> [RawDay] {
        let today = calendar.startOfDay(for: now)
        var previousLoad = 0.5   // 0…1, how hard yesterday was; drives tonight's HRV and resting HR
        var out: [RawDay] = []

        for offset in stride(from: count - 1, through: 0, by: -1) {
            guard let dayStart = calendar.date(byAdding: .day, value: -offset, to: today) else { continue }
            // Seeded per calendar day, so a given date looks the same whenever it is generated.
            var rng = RNG(state: seed &+ UInt64(bitPattern: Int64(dayStart.timeIntervalSinceReferenceDate / 86400)) &* 0x2545F4914F6CDD1D)
            _ = rng.next()
            let dayEnd = offset == 0 ? now : dayStart.addingTimeInterval(86400)
            let weekday = calendar.component(.weekday, from: dayStart)
            let weekend = weekday == 1 || weekday == 7

            var day = RawDay(id: DayID.string(for: dayStart, calendar: calendar), date: dayStart)

            // Vitals react to yesterday's load.
            let rhr = (56 + 5 * (previousLoad - 0.45) + rng.normal() * 1.0).rounded()
            day.restingHR = rhr
            day.hrv = max(18, 42 - 18 * (previousLoad - 0.45) + rng.normal() * 3.5).rounded()
            day.hrvKind = .rmssd
            day.respiratoryRate = ((16.7 + rng.normal() * 0.35) * 10).rounded() / 10
            day.spo2 = (0.962 + rng.normal() * 0.006).clamped(0.92, 0.99)
            day.skinTemperatureDeviation = rng.normal() * 0.25
            day.vo2Max = 48

            // Last night's sleep.
            let bedtime = dayStart.addingTimeInterval((-45 + (weekend ? 30 : 0) + rng.normal() * 20) * 60)
            let inBed = ((weekend ? 8.5 : 7.9) + rng.normal() * 0.5).clamped(5.4, 9.6) * 3600
            let sleep = makeSleep(start: bedtime, inBed: inBed, rng: &rng)
            day.sleep = sleep
            let wake = sleep.end

            // Activity plan.
            var workouts: [Workout] = []
            let roll = rng.unit()
            if roll < 0.38 {
                let start = dayStart.addingTimeInterval(rng.uniform(17.2, 18.6) * 3600)
                workouts.append(Workout(id: "\(day.id)-run", name: rng.chance(0.5) ? "Running" : "Cycling", kind: .cardio,
                                        start: start, end: start.addingTimeInterval(rng.uniform(38, 62) * 60)))
            } else if roll < 0.66 {
                let start = max(wake.addingTimeInterval(1800), dayStart.addingTimeInterval(rng.uniform(7.2, 8.4) * 3600))
                workouts.append(Workout(id: "\(day.id)-lift", name: "Strength Training", kind: .strength,
                                        start: start, end: start.addingTimeInterval(rng.uniform(42, 58) * 60)))
            } else if roll < 0.74 {
                let start = max(wake.addingTimeInterval(1800), dayStart.addingTimeInterval(rng.uniform(9.5, 10.5) * 3600))
                workouts.append(Workout(id: "\(day.id)-tennis", name: "Tennis", kind: .cardio,
                                        start: start, end: start.addingTimeInterval(rng.uniform(70, 95) * 60)))
            }
            workouts = workouts.compactMap { w in
                guard w.start < dayEnd else { return nil }
                var w = w
                w.end = min(w.end, dayEnd)
                return w
            }

            let intensity = rng.uniform(0, 24)   // how hard today's cardio goes
            var walks: [(Date, Date)] = []
            // The walk that starts most days, then a few more scattered through it.
            let firstWalk = wake.addingTimeInterval(rng.uniform(30, 55) * 60)
            walks.append((firstWalk, firstWalk.addingTimeInterval(rng.uniform(12, 20) * 60)))
            for _ in 0..<Int(rng.uniform(1, 4)) {
                let start = wake.addingTimeInterval(rng.uniform(0.4, 13.5) * 3600)
                walks.append((start, start.addingTimeInterval(rng.uniform(7, 22) * 60)))
            }

            // Minute-by-minute heart rate and five-minute step counts.
            var hr = rhr - 1
            var drift = 0.0
            var bucketSteps = 0.0
            var bucketStart = dayStart
            var activeKcal = 0.0
            var t = dayStart
            var minuteIndex = 0
            while t < dayEnd {
                let workout = workouts.first { $0.contains(t) }
                let walking = walks.contains { $0.0 <= t && t <= $0.1 }
                let asleep = sleep.contains(t) || t < wake
                let hour = t.timeIntervalSince(dayStart) / 3600
                var target: Double
                var steps = 0.0
                if asleep {
                    let progress = (t.timeIntervalSince(sleep.start) / max(sleep.inBed, 1)).clamped(0, 1)
                    target = rhr + 3 - 8 * sin(progress * .pi * 0.85)
                    if sleep.segments.contains(where: { $0.stage == .awake && $0.start <= t && t <= $0.end }) { target += 13 }
                } else if let workout {
                    let into = t.timeIntervalSince(workout.start) / 60
                    if workout.kind == .strength {
                        target = 104 + 16 * sin(into / 2.6) + min(into, 8)
                        steps = rng.uniform(0, 12)
                    } else {
                        target = 118 + min(into * 6, 26 + intensity) + 9 * sin(into / 4.5)
                        steps = workout.name == "Cycling" ? 0 : rng.uniform(120, 165)
                    }
                    activeKcal += workout.kind == .strength ? 5.5 : 10.5
                } else if walking {
                    target = rhr + 42 + rng.normal() * 3
                    steps = rng.uniform(95, 118)
                    activeKcal += 3.6
                } else {
                    drift = (drift * 0.985 + rng.normal() * 0.9).clamped(-9, 12)
                    let settled = hour > 21.5 ? -5.0 : 0
                    let waking = (1 - t.timeIntervalSince(wake) / 5400).clamped(0, 1) * 16   // the first busy hour of the day
                    target = rhr + 13 + 4 * sin((hour - 9) / 12 * .pi) + drift + settled + waking
                    steps = rng.chance(0.1) ? rng.uniform(4, 40) : 0
                    activeKcal += 0.2
                }
                hr += 0.32 * (target - hr) + rng.normal() * 1.1
                day.heartRate.append(HeartRatePoint(date: t, bpm: hr.rounded()))

                bucketSteps += steps.rounded()
                minuteIndex += 1
                t = t.addingTimeInterval(60)
                if minuteIndex % 5 == 0 || t >= dayEnd {
                    if bucketSteps > 0 { day.stepBuckets.append(StepBucket(start: bucketStart, end: t, count: bucketSteps)) }
                    bucketSteps = 0
                    bucketStart = t
                }
            }

            day.steps = day.stepBuckets.map(\.count).reduce(0, +)
            let elapsed = dayEnd.timeIntervalSince(dayStart) / 86400
            day.basalKcal = (1690 * elapsed).rounded()
            day.activeKcal = activeKcal.rounded()
            day.workouts = workouts.map { w in
                var w = w
                w.energyKcal = (w.duration / 60 * (w.kind == .strength ? 6.5 : 11.5)).rounded()
                return w
            }

            // An occasional weekend nap.
            if weekend, rng.chance(0.3), dayStart.addingTimeInterval(15 * 3600) < dayEnd {
                let start = dayStart.addingTimeInterval(14.2 * 3600)
                day.naps = [SleepSession(segments: [SleepSegment(stage: .asleep, start: start, end: start.addingTimeInterval(rng.uniform(22, 45) * 60))])]
            }

            let hard = workouts.map { $0.kind == .strength ? 0.25 : 0.45 }.reduce(0, +)
            previousLoad = (0.12 + hard + (day.steps ?? 0) / 40000 + (inBed < 6.8 * 3600 ? 0.2 : 0)).clamped(0, 1)
            out.append(day)
        }
        return out
    }

    /// Ninety-minute cycles: light, deep early in the night, REM late, with a few short awakenings.
    static func makeSleep(start: Date, inBed: TimeInterval, rng: inout RNG) -> SleepSession {
        var segments: [SleepSegment] = []
        var t = start
        let end = start.addingTimeInterval(inBed)
        var cycle = 0
        func add(_ stage: SleepStage, _ minutes: Double) {
            guard t < end, minutes > 0.5 else { return }
            let stop = min(end, t.addingTimeInterval(minutes * 60))
            segments.append(SleepSegment(stage: stage, start: t, end: stop))
            t = stop
        }
        add(.awake, rng.uniform(4, 11))   // falling asleep
        while t < end {
            let late = Double(cycle) / 4
            add(.light, rng.uniform(22, 34))
            add(.deep, max(0, rng.uniform(26, 38) * (1 - late * 0.75)))
            add(.light, rng.uniform(12, 22))
            add(.rem, rng.uniform(10, 16) + late * 22)
            if rng.chance(0.55) { add(.awake, rng.uniform(1.5, 6)) }
            cycle += 1
        }
        // Wake up out of light sleep rather than mid-stage.
        if let last = segments.last, last.stage == .awake, segments.count > 1 { segments.removeLast(); _ = last }
        return SleepSession(segments: segments)
    }
}
