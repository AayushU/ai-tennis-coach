import XCTest
@testable import BaselineKit

final class DashboardTests: XCTestCase {
    func testFormatting() {
        XCTAssertEqual(Format.integer(3868), "3,868")
        XCTAssertEqual(Format.integer(1_234_567.4), "1,234,567")
        XCTAssertEqual(Format.integer(54), "54")
        XCTAssertEqual(Format.decimal(17.24, places: 1), "17.2")
        XCTAssertEqual(Format.decimal(11.96, places: 1), "12.0")
        XCTAssertEqual(Format.decimal(0.04, places: 1), "0.0")
        XCTAssertEqual(Format.hoursMinutes(2 * 3600 + 24 * 60), "2:24")
        XCTAssertEqual(Format.hoursMinutes(5 * 60), "0:05")
        XCTAssertEqual(Format.hoursMinutesLong(7.75 * 3600), "7h 45m")
        XCTAssertEqual(MetricKind.steps.format(nil), "–")
        XCTAssertEqual(Format.integer(.nan), "–", "a broken number must print, not crash")
        XCTAssertEqual(Format.decimal(.infinity, places: 1), "–")
        XCTAssertEqual(Format.hoursMinutes(.nan), "–")
        XCTAssertEqual(MetricKind.sleepEfficiency.format(95.2), "95%")
    }

    func testDayIDRoundTrip() {
        let cal = utcCalendar()
        XCTAssertEqual(DayID.string(for: fixedNow, calendar: cal), "2026-11-28")
        XCTAssertEqual(DayID.date(for: "2026-11-28", calendar: cal), cal.startOfDay(for: fixedNow))
        XCTAssertEqual(DayID.string(year: 2026, month: 3, day: 7), "2026-03-07")
    }

    private func scored(_ build: (Int, inout RawDay) -> Void) -> [DayScores] {
        let days = (-34...0).map { offset in day(offset) { d, _ in build(offset, &d) } }
        return ScoreEngine.score(days, profile: UserProfile(), calendar: utcCalendar())
    }

    func testDailyReadingComparesAgainstThirtyDayMean() {
        let days = scored { offset, d in
            d.hrv = offset == 0 ? 41 : 42
            d.restingHR = offset == 0 ? 54 : 56
            d.steps = offset == 0 ? 3868 : 7616
        }
        let hrv = Dashboard.reading(.hrv, days: days, index: days.count - 1)
        XCTAssertEqual(hrv.valueText, "41")
        XCTAssertEqual(hrv.typicalText, "42")
        XCTAssertEqual(hrv.trend, .down)
        XCTAssertEqual(hrv.sentiment, .bad)

        let rhr = Dashboard.reading(.restingHR, days: days, index: days.count - 1)
        XCTAssertEqual(rhr.trend, .down)
        XCTAssertEqual(rhr.sentiment, .good, "a lower resting heart rate is the good direction")

        let steps = Dashboard.reading(.steps, days: days, index: days.count - 1)
        XCTAssertEqual(steps.valueText, "3,868")
        XCTAssertEqual(steps.typicalText, "7,616")
    }

    func testEqualDisplayValuesAreFlat() {
        let days = scored { _, d in d.vo2Max = 48 }
        let vo2 = Dashboard.reading(.vo2Max, days: days, index: days.count - 1)
        XCTAssertEqual(vo2.trend, .flat)
        XCTAssertEqual(vo2.sentiment, .neutral)
    }

    func testWeeklyReadingSumsSevenDaysAndComparesPriorWeeks() {
        // A 50-minute strength session on every day whose offset is even.
        let days = scored { offset, d in
            guard offset % 2 == 0 else { return }
            let start = d.date.addingTimeInterval(8 * 3600)
            d.workouts = [Workout(id: d.id, name: "Strength", kind: .strength, start: start, end: start.addingTimeInterval(3000))]
        }
        let reading = Dashboard.reading(.strengthWeekly, days: days, index: days.count - 1)
        XCTAssertEqual(reading.value, 4 * 3000, "offsets 0, -2, -4 and -6")
        XCTAssertEqual(reading.valueText, "3:20")
        // Prior windows end at offsets -7, -14, -21 and hold 3, 4 and 3 sessions.
        XCTAssertEqual(try XCTUnwrap(reading.typical), (3 + 4 + 3) * 3000 / 3.0, accuracy: 0.01)
    }

    func testMissingDataReadsAsDash() {
        let days = scored { _, _ in }
        let reading = Dashboard.reading(.hrv, days: days, index: days.count - 1)
        XCTAssertNil(reading.value)
        XCTAssertEqual(reading.valueText, "–")
        XCTAssertEqual(reading.trend, .flat)
        XCTAssertNil(Dashboard.reading(.zones13Weekly, days: days, index: days.count - 1).value, "no heart rate is not zero minutes")
    }

    func testVO2MaxFallsBackToLatestEstimate() {
        let days = scored { offset, d in if offset == -5 { d.vo2Max = 48 } }
        XCTAssertEqual(Dashboard.reading(.vo2Max, days: days, index: days.count - 1).value, 48)
    }
}

final class DayStoreTests: XCTestCase {
    func testMergePrefersRMSSDAndFillsGaps() {
        var health = day(0) { d, start in
            d.hrv = 60; d.hrvKind = .sdnn
            d.steps = 9000
            d.restingHR = 57
            d.heartRate = [HeartRatePoint(date: start, bpm: 60)]
        }
        health.respiratoryRate = nil
        let google = day(0) { d, start in
            d.hrv = 41; d.hrvKind = .rmssd
            d.steps = 8200
            d.restingHR = 54
            d.respiratoryRate = 17.2
            d.heartRate = [HeartRatePoint(date: start, bpm: 61), HeartRatePoint(date: start.addingTimeInterval(60), bpm: 62)]
        }
        let merged = DayMerge.merge(primary: health, secondary: google)
        XCTAssertEqual(merged.hrv, 41)
        XCTAssertEqual(merged.hrvKind, .rmssd)
        XCTAssertEqual(merged.restingHR, 57, "primary wins where it has a value")
        XCTAssertEqual(merged.respiratoryRate, 17.2)
        XCTAssertEqual(merged.steps, 9000)
        XCTAssertEqual(merged.heartRate.count, 2, "the denser heart-rate series wins")

        let list = DayMerge.merge(primary: [health], secondary: [google, day(-1) { d, _ in d.steps = 5 }])
        XCTAssertEqual(list.map(\.id), ["2026-11-27", "2026-11-28"])
    }

    func testStoreRoundTripAndUpsert() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("baseline-test-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let store = DayStore(url: url)
        XCTAssertTrue(store.load().isEmpty)

        let raw = DemoData.days(count: 5, endingAt: fixedNow, calendar: utcCalendar())
        try store.upsert(Array(raw.prefix(4)))
        XCTAssertEqual(store.load(), Array(raw.prefix(4)))

        var changed = raw[3]
        changed.steps = 12345
        let all = try store.upsert([changed, raw[4], day(-30)])   // the empty day must not be stored over nothing useful
        XCTAssertEqual(all.count, 6)
        XCTAssertEqual(store.load().first { $0.id == changed.id }?.steps, 12345)

        // After a failed source, fresh values fill in but nothing stored is lost.
        var partial = RawDay(id: raw[1].id, date: raw[1].date)
        partial.steps = 99_999
        try store.upsert([partial], keepingStoredValues: true)
        let kept = try XCTUnwrap(store.load().first { $0.id == raw[1].id })
        XCTAssertEqual(kept.steps, 99_999)
        XCTAssertEqual(kept.hrv, raw[1].hrv)
        XCTAssertEqual(kept.sleep, raw[1].sleep)
        XCTAssertEqual(kept.heartRate.count, raw[1].heartRate.count)

        // An empty refetch never wipes a day that already has data.
        try store.upsert([RawDay(id: raw[0].id, date: raw[0].date)])
        XCTAssertEqual(store.load().first { $0.id == raw[0].id }, raw[0])
    }
}
