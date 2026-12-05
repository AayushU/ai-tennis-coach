import XCTest
@testable import BaselineKit

func utcCalendar() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(secondsFromGMT: 0)!
    return c
}

/// 2026-11-28 11:15 UTC, a Saturday.
let fixedNow = Date(timeIntervalSince1970: 1_795_864_500)

func day(_ offset: Int, _ build: (inout RawDay, Date) -> Void = { _, _ in }) -> RawDay {
    let cal = utcCalendar()
    let start = cal.date(byAdding: .day, value: offset, to: cal.startOfDay(for: fixedNow))!
    var d = RawDay(id: DayID.string(for: start, calendar: cal), date: start)
    build(&d, start)
    return d
}

func night(endingOn dayStart: Date, bedtime: Double = -1, hours: Double = 8, awakeMinutes: Double = 0) -> SleepSession {
    let start = dayStart.addingTimeInterval(bedtime * 3600)
    var segments = [SleepSegment(stage: .light, start: start, end: start.addingTimeInterval(hours * 3600))]
    if awakeMinutes > 0 {
        let end = segments[0].end
        segments.append(SleepSegment(stage: .awake, start: end, end: end.addingTimeInterval(awakeMinutes * 60)))
    }
    return SleepSession(segments: segments)
}

final class ScoreEngineTests: XCTestCase {
    let profile = UserProfile(age: 30, sex: .male, sleepGoalHours: 8)   // max HR 187

    // MARK: Baselines and recovery

    func testBaselineShrinksTowardPriorWithFewSamples() {
        let prior = Baseline(mean: 60, sd: 5, samples: 0)
        let one = ScoreEngine.baseline([50], prior: prior)!
        XCTAssertEqual(one.mean, (50 + 4 * 60) / 5, accuracy: 0.001)
        let many = ScoreEngine.baseline(Array(repeating: 50, count: 30), prior: prior)!
        XCTAssertEqual(many.mean, 50, accuracy: 1.3)
        XCTAssertGreaterThanOrEqual(many.sd, 5 * 0.35)
        XCTAssertNil(ScoreEngine.baseline([], prior: nil))
    }

    private func steadyHistory(lastHRV: Double, lastRHR: Double = 56, hrvKind: HRVKind = .rmssd) -> [RawDay] {
        (-20...0).map { offset in
            day(offset) { d, start in
                // A little night-to-night wobble so the baseline has a realistic spread.
                d.hrv = offset == 0 ? lastHRV : 42 + Double((offset * 7) % 5 - 2)
                d.hrvKind = hrvKind
                d.restingHR = offset == 0 ? lastRHR : 56 + Double((offset * 3) % 3 - 1)
                d.respiratoryRate = 16.5
                d.sleep = night(endingOn: start.addingTimeInterval(7 * 3600))
            }
        }
    }

    func testAverageNightLandsInTheMiddleAndHigherHRVRaisesRecovery() throws {
        let typical = try XCTUnwrap(ScoreEngine.score(steadyHistory(lastHRV: 42), profile: profile, calendar: utcCalendar()).last?.recovery)
        let good = try XCTUnwrap(ScoreEngine.score(steadyHistory(lastHRV: 55), profile: profile, calendar: utcCalendar()).last?.recovery)
        let bad = try XCTUnwrap(ScoreEngine.score(steadyHistory(lastHRV: 27, lastRHR: 64), profile: profile, calendar: utcCalendar()).last?.recovery)
        // Steady, sufficient, perfectly regular sleep lifts an otherwise average night into the green.
        XCTAssertTrue((60...88).contains(typical), "typical night scored \(typical)")
        XCTAssertGreaterThan(good, typical + 8)
        XCTAssertLessThan(bad, 34, "suppressed HRV with raised resting HR should be red, got \(bad)")
        XCTAssertEqual(RecoveryZone(bad), .red)
        XCTAssertEqual(RecoveryZone(good), .green)
    }

    func testRecoveryZoneBoundaries() {
        XCTAssertEqual(RecoveryZone(67), .green)
        XCTAssertEqual(RecoveryZone(66.4), .yellow)
        XCTAssertEqual(RecoveryZone(34), .yellow)
        XCTAssertEqual(RecoveryZone(33.4), .red)
    }

    func testRecoveryWithoutHRVIsFlaggedAsEstimate() throws {
        var days = steadyHistory(lastHRV: 42)
        for i in days.indices { days[i].hrv = nil; days[i].hrvKind = nil }
        let last = try XCTUnwrap(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last)
        XCTAssertNotNil(last.recovery)
        XCTAssertTrue(last.recoveryIsEstimate)
    }

    func testNoVitalsMeansNoRecovery() throws {
        let days = [day(0) { d, start in d.sleep = night(endingOn: start.addingTimeInterval(7 * 3600)) }]
        XCTAssertNil(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last?.recovery)
    }

    func testCalibratingUntilAWeekOfHRV() {
        let scored = ScoreEngine.score(steadyHistory(lastHRV: 42), profile: profile, calendar: utcCalendar())
        XCTAssertTrue(scored[3].isCalibrating)
        XCTAssertFalse(scored[10].isCalibrating)
    }

    func testBaselineIgnoresHRVOfADifferentKind() throws {
        // Twenty SDNN nights around 80 ms must not make a 42 ms RMSSD night look terrible.
        var days = steadyHistory(lastHRV: 42)
        for i in days.indices.dropLast() { days[i].hrv = 80; days[i].hrvKind = .sdnn }
        let last = try XCTUnwrap(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last)
        XCTAssertEqual(last.hrvBaseline?.samples, 0)
        XCTAssertGreaterThan(try XCTUnwrap(last.recovery), 40)
    }

    func testZeroHRVInHistoryCannotPoisonTheBaseline() throws {
        var days = steadyHistory(lastHRV: 42)
        days[5].hrv = 0
        days[9].hrv = -3
        let last = try XCTUnwrap(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last)
        let recovery = try XCTUnwrap(last.recovery)
        XCTAssertTrue(recovery.isFinite && (40...88).contains(recovery), "got \(recovery)")
        XCTAssertEqual(last.hrvBaseline?.samples, 18)
    }

    func testMissingRestingHeartRateFallsBackToThePersonNotThePopulation() throws {
        // True resting HR about 72 and a desk day around 92 bpm, with no resting figure from the source.
        // Against a population 60 this would read as hours of exercise.
        let days = [day(0) { d, start in
            for minute in 0..<1320 {
                let bpm: Double = minute < 480 ? 71 + Double(minute % 3) : 90 + Double(minute % 5)
                d.heartRate.append(HeartRatePoint(date: start.addingTimeInterval(Double(minute) * 60), bpm: bpm))
            }
        }]
        let s = try XCTUnwrap(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last)
        XCTAssertLessThan(s.strain, 4, "a desk day must not look like training, got \(s.strain)")

        XCTAssertEqual(ScoreEngine.fallbackRestingHR(history: [day(-1) { d, _ in d.restingHR = 66 }, day(-2) { d, _ in d.restingHR = 70 }], minutes: []), 68)
        XCTAssertEqual(ScoreEngine.fallbackRestingHR(history: [], minutes: []), 60)
    }

    // MARK: Strain

    private func heartRate(from start: Date, minutes: Int, bpm: Double) -> [HeartRatePoint] {
        (0..<minutes).map { HeartRatePoint(date: start.addingTimeInterval(Double($0) * 60), bpm: bpm) }
    }

    func testStrainScaleIsBoundedAndMonotonic() {
        XCTAssertEqual(ScoreEngine.strainScale(0), 0)
        XCTAssertLessThan(ScoreEngine.strainScale(100_000), 21.0001)
        XCTAssertGreaterThan(ScoreEngine.strainScale(200), ScoreEngine.strainScale(100))
    }

    func testRestingAllDayIsNearZeroAndAHardHourIsHigh() {
        let start = day(0).date
        let rest = ScoreEngine.strain(heartRate: heartRate(from: start, minutes: 600, bpm: 62), restingHR: 55, profile: profile, workouts: [])
        XCTAssertEqual(rest.strain, 0, accuracy: 0.001)

        // 60 minutes at 160 bpm: about 80 % of reserve for RHR 55 / max 187.
        let workout = Workout(id: "w", name: "Run", kind: .cardio, start: start, end: start.addingTimeInterval(3600))
        let hard = ScoreEngine.strain(heartRate: heartRate(from: start, minutes: 60, bpm: 160), restingHR: 55, profile: profile, workouts: [workout])
        XCTAssertTrue((12...17).contains(hard.strain), "hard hour scored \(hard.strain)")
        XCTAssertEqual(hard.perWorkout["w"] ?? 0, hard.strain, accuracy: 0.01)
        XCTAssertEqual(hard.zoneSeconds[3] + hard.zoneSeconds[4], 3600, accuracy: 1, "160 bpm sits at the zone 3/4 boundary")
    }

    func testZonesFollowHeartRateReserve() {
        let bounds = ScoreEngine.zoneBounds(restingHR: 54, maxHR: 186)
        for (bound, expected) in zip(bounds, [120, 133.2, 146.4, 159.6, 172.8]) {
            XCTAssertEqual(bound, expected, accuracy: 0.0001, "50/60/70/80/90 % of a 132-beat reserve")
        }
        XCTAssertEqual(ScoreEngine.zoneIndex(reserve: 0.49), 0)
        XCTAssertEqual(ScoreEngine.zoneIndex(reserve: 0.5), 1)
        XCTAssertEqual(ScoreEngine.zoneIndex(reserve: 0.95), 5)
    }

    func testPerMinuteAveragesDenseSamplesAndFillsShortGaps() {
        let start = day(0).date
        // Two-second samples for one minute, as a Fitbit records them.
        let dense = (0..<30).map { HeartRatePoint(date: start.addingTimeInterval(Double($0) * 2), bpm: $0 < 15 ? 100 : 120) }
        let minutes = ScoreEngine.perMinute(dense)
        XCTAssertEqual(minutes.count, 1)
        XCTAssertEqual(minutes[0].bpm, 110, accuracy: 0.001)

        let gappy = [HeartRatePoint(date: start, bpm: 100), HeartRatePoint(date: start.addingTimeInterval(300), bpm: 150)]
        XCTAssertEqual(ScoreEngine.fillGaps(gappy).count, 6)
        let wide = [HeartRatePoint(date: start, bpm: 100), HeartRatePoint(date: start.addingTimeInterval(3600), bpm: 150)]
        XCTAssertEqual(ScoreEngine.fillGaps(wide).count, 2, "an hour off the wrist is not interpolated")
    }

    // MARK: Sleep

    func testSleepPerformanceMatchesTheReferenceNight() {
        // A WHOOP night from the history the formula is fitted to: 100 % / 72 % / 95 % / 0 % → 87 %.
        let score = ScoreEngine.sleepPerformance(hoursVsNeeded: 1, consistency: 0.72, efficiency: 0.95, highStressShare: 0)
        XCTAssertEqual(score.rounded(), 87)
        // WHOOP never scored a night above 90 in that history, so a perfect one tops out at 93.
        XCTAssertEqual(ScoreEngine.sleepPerformance(hoursVsNeeded: 1, consistency: 1, efficiency: 1, highStressShare: 0), 93, accuracy: 0.001)
        XCTAssertLessThan(ScoreEngine.sleepPerformance(hoursVsNeeded: 0.5, consistency: 1, efficiency: 1, highStressShare: 0), 70)
        // Most of the hours credit is earned by 70 % of the need; the last 30 % adds only 8 points.
        let atKnee = ScoreEngine.sleepPerformance(hoursVsNeeded: 0.7, consistency: 0.7, efficiency: 0.9, highStressShare: 0)
        let full = ScoreEngine.sleepPerformance(hoursVsNeeded: 1, consistency: 0.7, efficiency: 0.9, highStressShare: 0)
        let half = ScoreEngine.sleepPerformance(hoursVsNeeded: 0.35, consistency: 0.7, efficiency: 0.9, highStressShare: 0)
        XCTAssertEqual(full - atKnee, 8, accuracy: 0.001)
        XCTAssertEqual(atKnee - half, 28, accuracy: 0.001)
    }

    func testSleepNeedGrowsWithStrainAndDebtAndShrinksWithNaps() {
        var previous = DayScores(raw: day(-1), sleepNeed: SleepNeed(baseline: 8 * 3600))
        previous.strain = 15
        previous.sleepDebt = 1800
        let need = ScoreEngine.sleepNeed(profile: profile, previous: previous)
        XCTAssertEqual(need.strain, 5 * 0.06 * 3600, accuracy: 0.01)
        XCTAssertEqual(need.total, 8 * 3600 + 1080 + 1800, accuracy: 0.01)

        let napStart = previous.raw.date.addingTimeInterval(14 * 3600)
        previous.raw.naps = [SleepSession(segments: [SleepSegment(stage: .asleep, start: napStart, end: napStart.addingTimeInterval(1800))])]
        XCTAssertEqual(ScoreEngine.sleepNeed(profile: profile, previous: previous).total, 8 * 3600 + 1080, accuracy: 0.01)
    }

    func testASecondRecordOfTheNightIsNotCreditedAsANap() {
        var previous = DayScores(raw: day(-1), sleepNeed: SleepNeed(baseline: 8 * 3600))
        let bedtime = previous.raw.date.addingTimeInterval(1 * 3600)
        previous.raw.sleep = SleepSession(segments: [SleepSegment(stage: .light, start: bedtime, end: bedtime.addingTimeInterval(6 * 3600))])
        // The same night as another device saw it, a few minutes off at each end.
        let copy = SleepSession(segments: [SleepSegment(stage: .asleep, start: bedtime.addingTimeInterval(120), end: bedtime.addingTimeInterval(6 * 3600 + 300))])
        let realNap = SleepSession(segments: [SleepSegment(stage: .asleep, start: bedtime.addingTimeInterval(13 * 3600), end: bedtime.addingTimeInterval(13.5 * 3600))])
        previous.raw.naps = [copy, realNap]
        XCTAssertEqual(previous.raw.napsApartFromNight, [realNap])
        XCTAssertEqual(ScoreEngine.sleepNeed(profile: profile, previous: previous).napCredit, 1800, accuracy: 0.01)

        var other = day(-1)
        other.naps = [copy]
        XCTAssertTrue(DayMerge.merge(primary: previous.raw, secondary: other).naps == [realNap])
        var primary = previous.raw
        primary.naps = []
        XCTAssertTrue(DayMerge.merge(primary: primary, secondary: other).naps.isEmpty)
    }

    func testSleepDebtBuildsFadesAndIsPaidOffByExtraSleep() {
        let need = SleepNeed(baseline: 8 * 3600)
        let afterShortNight = ScoreEngine.sleepDebt(previous: 0, need: need, asleep: 6.5 * 3600)
        XCTAssertEqual(afterShortNight, 0.75 * 3600, accuracy: 0.01, "half of a 90-minute shortfall carries over")
        let afterNormalNight = ScoreEngine.sleepDebt(previous: afterShortNight, need: need, asleep: 8 * 3600)
        XCTAssertEqual(afterNormalNight, 0.375 * 3600, accuracy: 0.01)
        XCTAssertEqual(ScoreEngine.sleepDebt(previous: afterShortNight, need: need, asleep: 9.1 * 3600), 0)
        XCTAssertEqual(ScoreEngine.sleepDebt(previous: 0, need: need, asleep: 2 * 3600), ScoreEngine.maxSleepDebt)
        XCTAssertEqual(ScoreEngine.sleepDebt(previous: 3600, need: need, asleep: nil), 1800, "a night with no data just lets debt fade")
    }

    func testConsistencyTreatsMidnightAsContinuous() throws {
        let cal = utcCalendar()
        let base = day(0).date
        // Bed 23:50 → wake 07:50, against bed 00:10 → wake 08:10 the next night: 20 minutes apart, not 23 h 40.
        let a = SleepSession(segments: [SleepSegment(stage: .light, start: base.addingTimeInterval(-600), end: base.addingTimeInterval(7 * 3600 + 3000))])
        let b = SleepSession(segments: [SleepSegment(stage: .light, start: base.addingTimeInterval(86400 + 600), end: base.addingTimeInterval(86400 + 8 * 3600 + 600))])
        let score = try XCTUnwrap(ScoreEngine.consistency(b, previous: [a], calendar: cal))
        XCTAssertEqual(score, 1 - 20.0 / 240, accuracy: 0.001)
        XCTAssertNil(ScoreEngine.consistency(a, previous: [], calendar: cal))
    }

    func testEfficiencyAndHoursVsNeededFromASession() throws {
        let days = [day(0) { d, start in
            d.restingHR = 55
            d.sleep = night(endingOn: start.addingTimeInterval(7 * 3600), bedtime: -8, hours: 7.2, awakeMinutes: 48)
        }]
        let s = try XCTUnwrap(ScoreEngine.score(days, profile: profile, calendar: utcCalendar()).last)
        XCTAssertEqual(try XCTUnwrap(s.sleepEfficiency), 0.9, accuracy: 0.001)
        XCTAssertEqual(try XCTUnwrap(s.hoursVsNeeded), 0.9, accuracy: 0.001)
        XCTAssertEqual(s.sleepDebt, 0.4 * 3600, accuracy: 0.01)
    }

    // MARK: Stress

    func testStressSeparatesCalmStressedAndActive() {
        let start = day(0).date
        let sleep = SleepSession(segments: [SleepSegment(stage: .light, start: start, end: start.addingTimeInterval(3600))])
        var points = heartRate(from: start, minutes: 60, bpm: 52)                                     // asleep, calm
        points += heartRate(from: start.addingTimeInterval(2 * 3600), minutes: 30, bpm: 58)           // awake, calm
        points += heartRate(from: start.addingTimeInterval(3 * 3600), minutes: 30, bpm: 100)          // awake, still, racing
        points += heartRate(from: start.addingTimeInterval(4 * 3600), minutes: 30, bpm: 100)          // walking briskly
        let walking = (0..<6).map { StepBucket(start: start.addingTimeInterval(4 * 3600 + Double($0) * 300),
                                               end: start.addingTimeInterval(4 * 3600 + Double($0 + 1) * 300), count: 520) }
        let stress = ScoreEngine.stress(minutes: points, restingHR: 55, maxHR: 187, sleeps: [sleep], workouts: [], steps: walking)

        func mean(_ hour: Double) -> (Double, Set<StressContext>) {
            let slice = stress.filter { $0.date >= start.addingTimeInterval(hour * 3600) && $0.date < start.addingTimeInterval(hour * 3600 + 1800) }
            return (slice.map(\.level).reduce(0, +) / Double(slice.count), Set(slice.map(\.context)))
        }
        XCTAssertEqual(mean(0).1, [.sleep])
        XCTAssertLessThan(mean(0).0, 0.5)
        XCTAssertLessThan(mean(2).0, 0.5)
        XCTAssertEqual(mean(3).1, [.awake])
        XCTAssertGreaterThanOrEqual(mean(3).0, 2, "a racing heart at rest is high stress")
        XCTAssertEqual(mean(4).1, [.activity])
        XCTAssertLessThan(mean(4).0, mean(3).0, "the same heart rate while walking reads lower")
        XCTAssertTrue(stress.allSatisfy { (0...3).contains($0.level) })
    }

    // MARK: Whole pipeline on demo data

    func testDemoHistoryProducesPlausibleScores() throws {
        let cal = utcCalendar()
        let raw = DemoData.days(count: 45, endingAt: fixedNow, calendar: cal)
        XCTAssertEqual(raw.count, 45)
        XCTAssertEqual(raw, DemoData.days(count: 45, endingAt: fixedNow, calendar: cal), "same seed, same data")
        let scored = ScoreEngine.score(raw, profile: DemoData.profile, calendar: cal)
        let settled = scored.suffix(30)

        let recoveries = settled.compactMap(\.recovery)
        XCTAssertEqual(recoveries.count, 30)
        XCTAssertTrue(recoveries.allSatisfy { (1...99).contains($0) })
        let meanRecovery = recoveries.reduce(0, +) / 30
        XCTAssertTrue((45...75).contains(meanRecovery), "mean recovery \(meanRecovery)")
        XCTAssertGreaterThan(recoveries.max()! - recoveries.min()!, 25, "recovery should move with the data")

        let strains = settled.dropLast().map(\.strain)
        XCTAssertTrue(strains.allSatisfy { (0...21).contains($0) })
        XCTAssertTrue((6...14).contains(strains.reduce(0, +) / Double(strains.count)), "mean strain \(strains.reduce(0, +) / Double(strains.count))")
        XCTAssertGreaterThan(strains.max()!, 12)
        XCTAssertLessThan(strains.min()!, 8)

        let sleeps = settled.compactMap(\.sleepPerformance)
        XCTAssertEqual(sleeps.count, 30)
        XCTAssertTrue((65...97).contains(sleeps.reduce(0, +) / 30), "mean sleep performance \(sleeps.reduce(0, +) / 30)")

        let today = try XCTUnwrap(scored.last)
        XCTAssertFalse(today.stress.isEmpty)
        XCTAssertEqual(today.raw.heartRate.count, 11 * 60 + 15, "today stops at 11:15")
    }
}
