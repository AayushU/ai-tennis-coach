import Foundation
import HealthKit
import BaselineKit

/// Reads everything Apple Health holds for a range of days. With a Fitbit Air this is whatever the
/// Google Health app has synced across (heart rate, sleep stages, steps, workouts, …) plus the iPhone's own steps.
struct HealthKitSource: Sendable {
    private let store = HKHealthStore()

    static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    private static let quantityIDs: [HKQuantityTypeIdentifier] = [
        .heartRate, .heartRateVariabilitySDNN, .restingHeartRate, .respiratoryRate, .oxygenSaturation,
        .vo2Max, .stepCount, .activeEnergyBurned, .basalEnergyBurned,
    ]

    private static var readTypes: Set<HKObjectType> {
        var types = Set<HKObjectType>(quantityIDs.map { HKQuantityType($0) })
        types.insert(HKCategoryType(.sleepAnalysis))
        types.insert(HKObjectType.workoutType())
        types.insert(HKCharacteristicType(.dateOfBirth))
        types.insert(HKCharacteristicType(.biologicalSex))
        return types
    }

    /// Shows the system permission sheet the first time; afterwards it returns immediately.
    func requestAuthorization() async throws {
        guard Self.isAvailable else { return }
        try await store.requestAuthorization(toShare: [], read: Self.readTypes)
    }

    /// Age and sex from the Health profile, where the user has filled them in and allowed access.
    func characteristics(calendar: Calendar, now: Date) -> (age: Int?, sex: Sex?) {
        var age: Int?
        if let birth = try? store.dateOfBirthComponents(), let date = calendar.date(from: birth) {
            age = calendar.dateComponents([.year], from: date, to: now).year
        }
        var sex: Sex?
        switch (try? store.biologicalSex())?.biologicalSex {
        case .male: sex = .male
        case .female: sex = .female
        default: sex = nil
        }
        return (age, sex)
    }

    // MARK: Days

    /// One `RawDay` for each local day from `first` through `last`.
    func fetchDays(from first: Date, through last: Date, calendar: Calendar) async throws -> [RawDay] {
        let start = calendar.startOfDay(for: first)
        guard let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: last)), start < end else { return [] }

        var days: [String: RawDay] = [:]
        var cursor = start
        while cursor < end {
            let id = DayID.string(for: cursor, calendar: calendar)
            days[id] = RawDay(id: id, date: cursor)
            cursor = calendar.date(byAdding: .day, value: 1, to: cursor) ?? end
        }
        func update(_ date: Date, _ change: (inout RawDay) -> Void) {
            let id = DayID.string(for: date, calendar: calendar)
            guard var day = days[id] else { return }
            change(&day)
            days[id] = day
        }

        // Sleep. A night that ends on day D started the evening before, so look back half a day.
        let sleepSamples = try await categorySamples(.sleepAnalysis, from: start.addingTimeInterval(-12 * 3600), to: end)
        for (id, nights) in Self.sessions(from: sleepSamples, calendar: calendar) {
            guard var day = days[id] else { continue }
            day.sleep = nights.main
            day.naps = nights.naps
            days[id] = day
        }

        // Overnight vitals are averaged over the sleep window (midnight to 8 am when there is no sleep record).
        let hrv = try await quantitySamples(.heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), from: start.addingTimeInterval(-12 * 3600), to: end)
        let resp = try await quantitySamples(.respiratoryRate, unit: .count().unitDivided(by: .minute()), from: start.addingTimeInterval(-12 * 3600), to: end)
        let spo2 = try await quantitySamples(.oxygenSaturation, unit: .percent(), from: start.addingTimeInterval(-12 * 3600), to: end)
        for id in days.keys {
            guard var day = days[id] else { continue }
            let window: ClosedRange<Date> = day.sleep.map { $0.start...$0.end } ?? day.date...day.date.addingTimeInterval(8 * 3600)
            func mean(_ samples: [(Date, Double)]) -> Double? {
                let values = samples.filter { window.contains($0.0) }.map(\.1)
                return values.isEmpty ? nil : values.reduce(0, +) / Double(values.count)
            }
            if let value = mean(hrv) {
                // Apple Health stores HRV as SDNN, whichever device measured it.
                day.hrv = value
                day.hrvKind = .sdnn
            }
            day.respiratoryRate = mean(resp)
            day.spo2 = mean(spo2)
            days[id] = day
        }

        // Daily figures: the most recent sample of the day.
        for (date, value) in try await quantitySamples(.restingHeartRate, unit: .count().unitDivided(by: .minute()), from: start, to: end) {
            update(date) { $0.restingHR = value }
        }
        let vo2Unit = HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute()))
        for (date, value) in try await quantitySamples(.vo2Max, unit: vo2Unit, from: start, to: end) {
            update(date) { $0.vo2Max = value }
        }

        // Heart rate as one average per minute.
        for (date, _, value) in try await statistics(.heartRate, unit: .count().unitDivided(by: .minute()), options: .discreteAverage,
                                                     from: start, to: end, interval: DateComponents(minute: 1), calendar: calendar) {
            update(date) { $0.heartRate.append(HeartRatePoint(date: date, bpm: value)) }
        }

        // Steps in five-minute buckets; Health de-duplicates the phone and the band.
        for (from, to, value) in try await statistics(.stepCount, unit: .count(), options: .cumulativeSum,
                                                      from: start, to: end, interval: DateComponents(minute: 5), calendar: calendar) {
            update(from) {
                $0.steps = ($0.steps ?? 0) + value
                if value > 0 { $0.stepBuckets.append(StepBucket(start: from, end: to, count: value)) }
            }
        }

        for (date, _, value) in try await statistics(.activeEnergyBurned, unit: .kilocalorie(), options: .cumulativeSum,
                                                     from: start, to: end, interval: DateComponents(day: 1), calendar: calendar) {
            update(date) { $0.activeKcal = value }
        }
        for (date, _, value) in try await statistics(.basalEnergyBurned, unit: .kilocalorie(), options: .cumulativeSum,
                                                     from: start, to: end, interval: DateComponents(day: 1), calendar: calendar) {
            update(date) { $0.basalKcal = value }
        }

        for workout in try await workouts(from: start, to: end) {
            update(workout.start) { $0.workouts.append(workout) }
        }

        return days.values.sorted { $0.id < $1.id }
    }

    // MARK: Sleep sessions

    /// Groups sleep samples into nights. When several apps recorded the same night,
    /// the one with stages (then the most sleep) is used, so nothing is counted twice.
    static func sessions(from samples: [HKCategorySample], calendar: Calendar) -> [String: (main: SleepSession?, naps: [SleepSession])] {
        var bySource: [String: [SleepSegment]] = [:]
        for sample in samples {
            guard let value = HKCategoryValueSleepAnalysis(rawValue: sample.value), sample.endDate > sample.startDate else { continue }
            let stage: SleepStage
            switch value {
            case .inBed: continue
            case .awake: stage = .awake
            case .asleepCore: stage = .light
            case .asleepDeep: stage = .deep
            case .asleepREM: stage = .rem
            default: stage = .asleep
            }
            bySource[sample.sourceRevision.source.bundleIdentifier, default: []]
                .append(SleepSegment(stage: stage, start: sample.startDate, end: sample.endDate))
        }

        // Per source: split into sessions wherever there is more than an hour between segments.
        var perDay: [String: [String: [SleepSession]]] = [:]   // day → source → sessions
        for (source, segments) in bySource {
            var current: [SleepSegment] = []
            func flush() {
                guard !current.isEmpty else { return }
                var session = SleepSession(segments: current)
                // Awake time before falling asleep or after the final wake-up is not part of the night.
                while let first = session.segments.first, first.stage == .awake { session.segments.removeFirst() }
                while let last = session.segments.last, last.stage == .awake { session.segments.removeLast() }
                if session.asleep >= 15 * 60 {
                    perDay[DayID.string(for: session.end, calendar: calendar), default: [:]][source, default: []].append(session)
                }
                current = []
            }
            var lastEnd: Date?
            for segment in segments.sorted(by: { $0.start < $1.start }) {
                if let lastEnd, segment.start.timeIntervalSince(lastEnd) > 3600 { flush() }
                current.append(segment)
                lastEnd = max(lastEnd ?? segment.end, segment.end)
            }
            flush()
        }

        var out: [String: (main: SleepSession?, naps: [SleepSession])] = [:]
        for (day, sources) in perDay {
            func quality(_ sessions: [SleepSession]) -> (Int, TimeInterval) {
                (sessions.contains(where: \.hasStages) ? 1 : 0, sessions.map(\.asleep).reduce(0, +))
            }
            guard let best = sources.values.max(by: { quality($0) < quality($1) }) else { continue }
            let longest = best.max { $0.asleep < $1.asleep }
            // Anything under three hours is a nap, even if it is the only sleep on record.
            let main = longest.flatMap { $0.asleep >= 3 * 3600 ? $0 : nil }
            out[day] = (main, best.filter { $0 != main }.sorted { $0.start < $1.start })
        }
        return out
    }

    // MARK: Queries

    private func quantitySamples(_ id: HKQuantityTypeIdentifier, unit: HKUnit, from: Date, to: Date) async throws -> [(Date, Double)] {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(id), predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)])
        return try await descriptor.result(for: store).map { ($0.startDate, $0.quantity.doubleValue(for: unit)) }
    }

    private func categorySamples(_ id: HKCategoryTypeIdentifier, from: Date, to: Date) async throws -> [HKCategorySample] {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(id), predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)])
        return try await descriptor.result(for: store)
    }

    /// Fixed-interval statistics; intervals with no data are left out.
    private func statistics(_ id: HKQuantityTypeIdentifier, unit: HKUnit, options: HKStatisticsOptions, from: Date, to: Date,
                            interval: DateComponents, calendar: Calendar) async throws -> [(Date, Date, Double)] {
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(id), predicate: HKQuery.predicateForSamples(withStart: from, end: to)),
            options: options,
            anchorDate: calendar.startOfDay(for: from),
            intervalComponents: interval)
        let collection = try await descriptor.result(for: store)
        var out: [(Date, Date, Double)] = []
        collection.enumerateStatistics(from: from, to: to) { stats, _ in
            let quantity = options.contains(.cumulativeSum) ? stats.sumQuantity() : stats.averageQuantity()
            if let quantity { out.append((stats.startDate, stats.endDate, quantity.doubleValue(for: unit))) }
        }
        return out
    }

    private func workouts(from: Date, to: Date) async throws -> [Workout] {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)])
        return try await descriptor.result(for: store).map { workout in
            let (name, kind) = Self.describe(workout.workoutActivityType)
            let energy = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie())
            return Workout(id: workout.uuid.uuidString, name: name, kind: kind, start: workout.startDate, end: workout.endDate, energyKcal: energy)
        }
    }

    static func describe(_ type: HKWorkoutActivityType) -> (String, WorkoutKind) {
        switch type {
        case .traditionalStrengthTraining: return ("Strength Training", .strength)
        case .functionalStrengthTraining: return ("Functional Strength", .strength)
        case .coreTraining: return ("Core Training", .strength)
        case .running: return ("Running", .cardio)
        case .walking: return ("Walking", .cardio)
        case .hiking: return ("Hiking", .cardio)
        case .cycling: return ("Cycling", .cardio)
        case .swimming: return ("Swimming", .cardio)
        case .tennis: return ("Tennis", .cardio)
        case .pickleball: return ("Pickleball", .cardio)
        case .rowing: return ("Rowing", .cardio)
        case .elliptical: return ("Elliptical", .cardio)
        case .stairClimbing: return ("Stair Climbing", .cardio)
        case .highIntensityIntervalTraining: return ("HIIT", .cardio)
        case .crossTraining: return ("Cross Training", .cardio)
        case .soccer: return ("Soccer", .cardio)
        case .basketball: return ("Basketball", .cardio)
        case .dance, .cardioDance, .socialDance: return ("Dance", .cardio)
        case .yoga: return ("Yoga", .other)
        case .pilates: return ("Pilates", .other)
        case .mindAndBody: return ("Mind & Body", .other)
        case .flexibility: return ("Stretching", .other)
        case .cooldown: return ("Cooldown", .other)
        default: return ("Workout", .cardio)
        }
    }
}
