import XCTest
@testable import BaselineKit

final class SleepAssemblerTests: XCTestCase {
    private let midnight = day(0).date

    private func seg(_ stage: SleepStage, _ fromHour: Double, _ toHour: Double) -> SleepSegment {
        SleepSegment(stage: stage, start: midnight.addingTimeInterval(fromHour * 3600), end: midnight.addingTimeInterval(toHour * 3600))
    }

    func testNightIsFiledUnderTheDayItEndedOnAndAwakeEndsAreTrimmed() throws {
        let segments = [seg(.awake, -1.5, -1), seg(.light, -1, 2), seg(.deep, 2, 3.5), seg(.awake, 3.5, 3.6),
                        seg(.rem, 3.6, 5), seg(.light, 5, 7), seg(.awake, 7, 7.4)]
        let nights = SleepAssembler.nights(segmentsBySource: ["band": segments.shuffled()], calendar: utcCalendar())
        XCTAssertEqual(Array(nights.keys), ["2026-11-28"])
        let main = try XCTUnwrap(nights["2026-11-28"]?.main)
        XCTAssertEqual(main.start, midnight.addingTimeInterval(-3600), "lying awake before sleep is not part of the night")
        XCTAssertEqual(main.end, midnight.addingTimeInterval(7 * 3600))
        XCTAssertEqual(main.asleep, 7.9 * 3600, accuracy: 0.5)
        XCTAssertEqual(main.awake, 0.1 * 3600, accuracy: 0.5, "waking in the middle of the night still counts")
        XCTAssertEqual(nights["2026-11-28"]?.naps, [])
    }

    func testTwoAppsRecordingTheSameNightAreNotAdded() throws {
        let band = [seg(.light, -1, 3), seg(.deep, 3, 4), seg(.rem, 4, 6.5)]
        let phone = [seg(.asleep, -2, 7)]   // longer, but no stages
        let nights = SleepAssembler.nights(segmentsBySource: ["com.google.health": band, "com.apple.health": phone], calendar: utcCalendar())
        let main = try XCTUnwrap(nights["2026-11-28"]?.main)
        XCTAssertTrue(main.hasStages)
        XCTAssertEqual(main.asleep, 7.5 * 3600, accuracy: 0.5)
        XCTAssertEqual(nights["2026-11-28"]?.naps, [], "the other app's copy of the night is not a nap")
    }

    func testShortSleepsAreNapsAndASeparateSession() throws {
        let segments = [seg(.light, -1, 6.5), seg(.asleep, 14, 14.6), seg(.asleep, 20, 20.1)]
        let nights = try XCTUnwrap(SleepAssembler.nights(segmentsBySource: ["band": segments], calendar: utcCalendar())["2026-11-28"])
        XCTAssertEqual(nights.main?.asleep ?? 0, 7.5 * 3600, accuracy: 0.5)
        XCTAssertEqual(nights.naps.count, 1, "36 minutes is a nap; 6 minutes is noise")
        XCTAssertEqual(nights.naps.first?.asleep ?? 0, 0.6 * 3600, accuracy: 0.5)

        let onlyANap = SleepAssembler.nights(segmentsBySource: ["band": [seg(.asleep, 1, 3)]], calendar: utcCalendar())["2026-11-28"]
        XCTAssertNil(onlyANap?.main, "two hours is never treated as the night's sleep")
        XCTAssertEqual(onlyANap?.naps.count, 1)
    }

    func testAnEnvelopeAroundStagedSleepIsNotCountedTwice() throws {
        // One app writes both an "asleep" span for the whole night and the stages inside it.
        let segments = [seg(.asleep, -1, 7), seg(.light, -1, 3), seg(.deep, 3, 4.5), seg(.rem, 4.5, 7), seg(.asleep, 14, 14.5)]
        let nights = try XCTUnwrap(SleepAssembler.nights(segmentsBySource: ["band": segments], calendar: utcCalendar())["2026-11-28"])
        XCTAssertEqual(nights.main?.asleep ?? 0, 8 * 3600, accuracy: 0.5)
        XCTAssertEqual(nights.naps.count, 1, "the separate afternoon nap is kept")

        // Plain overlaps are clipped.
        let overlapping = SleepAssembler.withoutOverlaps([seg(.light, 0, 4), seg(.light, 3, 6), seg(.deep, 1, 2)])
        XCTAssertEqual(overlapping.map(\.duration).reduce(0, +), 6 * 3600, accuracy: 0.5)
    }

    func testBriefWakeUpsDoNotSplitTheNight() {
        let segments = [seg(.light, -1, 2), seg(.light, 2.75, 7)]   // 45 minutes unrecorded in the middle
        XCTAssertEqual(SleepAssembler.sessions(from: segments).count, 1)
        XCTAssertEqual(SleepAssembler.sessions(from: [seg(.light, -1, 2), seg(.light, 3.5, 7)]).count, 2)
        XCTAssertTrue(SleepAssembler.sessions(from: [seg(.awake, 0, 5)]).isEmpty)
    }
}
