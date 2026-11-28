import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import BaselineKit

/// Records every request and answers from a table keyed by "<METHOD> <last path component>".
final class MockAPI: @unchecked Sendable {
    struct Call { var method: String; var url: URL; var body: [String: Any]?; var auth: String? }
    private let lock = NSLock()
    private var _calls: [Call] = []
    var responder: (Call, Int) -> (Int, String) = { _, _ in (200, "{}") }

    var calls: [Call] { lock.lock(); defer { lock.unlock() }; return _calls }

    private func record(_ call: Call) -> Int {
        lock.lock(); defer { lock.unlock() }
        _calls.append(call)
        return _calls.count
    }

    func transport() -> HTTPTransport {
        return { request in
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let call = Call(method: request.httpMethod ?? "GET", url: request.url!, body: body,
                            auth: request.value(forHTTPHeaderField: "Authorization"))
            let (status, text) = self.responder(call, self.record(call))
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (Data(text.utf8), response)
        }
    }

    func client(token: @escaping @Sendable (Bool) async throws -> String = { _ in "tok" }) -> GoogleHealthClient {
        var client = GoogleHealthClient(transport: transport(), accessToken: token, calendar: utcCalendar())
        client.retryDelay = 0
        return client
    }
}

extension MockAPI.Call {
    /// "heart-rate/dataPoints:rollUp" style key: data type plus operation.
    var key: String {
        let parts = url.path.split(separator: "/").map(String.init)
        guard let i = parts.firstIndex(of: "dataTypes"), parts.count > i + 2 else { return parts.suffix(2).joined(separator: "/") }
        return parts[i + 1] + "/" + parts[i + 2]
    }
    var filter: String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "filter" }?.value
    }
}

final class GoogleHealthTests: XCTestCase {
    func testTimestampParsing() {
        XCTAssertEqual(GoogleHealthParser.timestamp("2026-03-29T13:18:32Z")?.timeIntervalSince1970, 1_774_790_312)
        XCTAssertEqual(GoogleHealthParser.timestamp("2026-03-29T13:18:32.500Z")?.timeIntervalSince1970, 1_774_790_312.5)
        XCTAssertEqual(GoogleHealthParser.timestamp("2026-03-29T15:18:32+02:00")?.timeIntervalSince1970, 1_774_790_312)
        XCTAssertEqual(GoogleHealthParser.timestamp("2024-02-29T23:59:59-08:00")?.timeIntervalSince1970, 1_709_279_999)
        XCTAssertEqual(GoogleHealthParser.timestamp("1970-01-01T00:00:00Z")?.timeIntervalSince1970, 0)
        XCTAssertNil(GoogleHealthParser.timestamp("2026-03-29"))
        XCTAssertNil(GoogleHealthParser.timestamp("not a timestamp at all"))
        XCTAssertEqual(GoogleHealthParser.rfc3339(Date(timeIntervalSince1970: 1_774_790_312)), "2026-03-29T13:18:32Z")
    }

    func testFetchDaysBuildsRawDaysFromEveryDataType() async throws {
        let api = MockAPI()
        api.responder = { call, _ in
            switch call.key {
            case "daily-heart-rate-variability/dataPoints":
                return (200, #"{"dataPoints":[{"dailyHeartRateVariability":{"date":{"year":2026,"month":11,"day":28},"averageHeartRateVariabilityMilliseconds":41.4,"deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds":38.0}},{"dailyHeartRateVariability":{"date":{"year":2026,"month":11,"day":27},"deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds":36.5}}]}"#)
            case "daily-resting-heart-rate/dataPoints":
                // int64 values arrive as strings.
                return (200, #"{"dataPoints":[{"dailyRestingHeartRate":{"date":{"year":2026,"month":11,"day":28},"beatsPerMinute":"54"}}]}"#)
            case "daily-respiratory-rate/dataPoints":
                return (200, #"{"dataPoints":[{"dailyRespiratoryRate":{"date":{"year":2026,"month":11,"day":28},"breathsPerMinute":17.2}}]}"#)
            case "daily-oxygen-saturation/dataPoints":
                return (200, #"{"dataPoints":[{"dailyOxygenSaturation":{"date":{"year":2026,"month":11,"day":28},"averagePercentage":96.5,"lowerBoundPercentage":94,"upperBoundPercentage":98}}]}"#)
            case "daily-sleep-temperature-derivations/dataPoints":
                return (200, #"{"dataPoints":[{"dailySleepTemperatureDerivations":{"date":{"year":2026,"month":11,"day":28},"nightlyTemperatureCelsius":33.9,"baselineTemperatureCelsius":33.6}}]}"#)
            case "daily-vo2-max/dataPoints":
                return (403, #"{"error":{"code":403,"message":"Not available for this device.","status":"PERMISSION_DENIED"}}"#)
            case "sleep/dataPoints":
                return (200, #"""
                {"dataPoints":[
                  {"name":"users/1/dataTypes/sleep/dataPoints/s1","sleep":{"type":"STAGES","interval":{"startTime":"2026-11-27T23:16:00Z","startUtcOffset":"0s","endTime":"2026-11-28T08:40:00Z","endUtcOffset":"0s"},
                    "metadata":{"mainSleep":true,"nap":false},
                    "stages":[{"type":"AWAKE","startTime":"2026-11-27T23:16:00Z","endTime":"2026-11-27T23:26:00Z"},
                              {"type":"LIGHT","startTime":"2026-11-27T23:26:00Z","endTime":"2026-11-28T03:00:00Z"},
                              {"type":"DEEP","startTime":"2026-11-28T03:00:00Z","endTime":"2026-11-28T04:30:00Z"},
                              {"type":"REM","startTime":"2026-11-28T04:30:00Z","endTime":"2026-11-28T06:00:00Z"},
                              {"type":"LIGHT","startTime":"2026-11-28T06:00:00Z","endTime":"2026-11-28T08:40:00Z"}],
                    "summary":{"minutesAsleep":"554","minutesAwake":"10"}}},
                  {"name":"users/1/dataTypes/sleep/dataPoints/s2","sleep":{"type":"CLASSIC","interval":{"startTime":"2026-11-27T14:00:00Z","endTime":"2026-11-27T14:35:00Z"},"metadata":{"nap":true}}}
                ]}
                """#)
            case "exercise/dataPoints":
                return (200, #"{"dataPoints":[{"name":"users/1/dataTypes/exercise/dataPoints/7649","exercise":{"exerciseType":"WEIGHTLIFTING","displayName":"Weights","interval":{"startTime":"2026-11-28T09:00:00Z","endTime":"2026-11-28T09:52:00Z"},"metricsSummary":{"caloriesKcal":310.5,"averageHeartRateBeatsPerMinute":"112"}}},{"exercise":{"exerciseType":"TRAIL_RUN","interval":{"startTime":"2026-11-27T17:00:00Z","endTime":"2026-11-27T17:45:00Z"}}}]}"#)
            case "heart-rate/dataPoints:rollUp":
                // A window with no samples carries no value object and must be skipped.
                return (200, #"{"rollupDataPoints":[{"startTime":"2026-11-28T09:00:00Z","endTime":"2026-11-28T09:01:00Z","heartRate":{"beatsPerMinuteAvg":110.5,"beatsPerMinuteMin":104,"beatsPerMinuteMax":118}},{"startTime":"2026-11-28T09:01:00Z","endTime":"2026-11-28T09:02:00Z"},{"startTime":"2026-11-27T23:59:00Z","endTime":"2026-11-28T00:00:00Z","heartRate":{"beatsPerMinuteAvg":58}}]}"#)
            case "steps/dataPoints:rollUp":
                return (200, #"{"rollupDataPoints":[{"startTime":"2026-11-28T08:00:00Z","endTime":"2026-11-28T08:05:00Z","steps":{"countSum":"420"}},{"startTime":"2026-11-28T08:05:00Z","endTime":"2026-11-28T08:10:00Z","steps":{"countSum":"0"}},{"startTime":"2026-11-27T12:00:00Z","endTime":"2026-11-27T12:05:00Z","steps":{"countSum":"88"}}]}"#)
            case "active-energy-burned/dataPoints:dailyRollUp":
                return (200, #"{"rollupDataPoints":[{"civilStartTime":{"date":{"year":2026,"month":11,"day":28}},"civilEndTime":{"date":{"year":2026,"month":11,"day":29}},"activeEnergyBurned":{"kcalSum":402.5}}]}"#)
            case "total-calories/dataPoints:dailyRollUp":
                return (200, #"{"rollupDataPoints":[{"civilStartTime":{"date":{"year":2026,"month":11,"day":28}},"totalCalories":{"kcalSum":1269}},{"civilStartTime":{"date":{"year":2026,"month":11,"day":27}},"totalCalories":{"kcalSum":2063}}]}"#)
            default:
                return (404, #"{"error":{"message":"unexpected \#(call.key)"}}"#)
            }
        }

        let cal = utcCalendar()
        let today = cal.startOfDay(for: fixedNow)
        let result = try await api.client().fetchDays(from: today.addingTimeInterval(-86400), through: fixedNow)

        XCTAssertEqual(result.days.map(\.id), ["2026-11-27", "2026-11-28"])
        XCTAssertEqual(result.warnings, ["VO2 max: Not available for this device."])
        let d = result.days[1]
        XCTAssertEqual(d.hrv, 41.4)
        XCTAssertEqual(d.hrvKind, .rmssd)
        XCTAssertEqual(result.days[0].hrv, 36.5, "falls back to the deep-sleep RMSSD")
        XCTAssertEqual(d.restingHR, 54)
        XCTAssertEqual(d.respiratoryRate, 17.2)
        XCTAssertEqual(try XCTUnwrap(d.spo2), 0.965, accuracy: 0.0001)
        XCTAssertEqual(try XCTUnwrap(d.skinTemperatureDeviation), 0.3, accuracy: 0.0001)
        XCTAssertNil(d.vo2Max)

        let sleep = try XCTUnwrap(d.sleep)
        XCTAssertEqual(sleep.asleep, 554 * 60, "matches the API's own minutesAsleep")
        XCTAssertEqual(sleep.duration(of: .deep), 90 * 60)
        XCTAssertEqual(sleep.awake, 0, "lying awake before falling asleep is trimmed off")
        XCTAssertEqual(sleep.start, today.addingTimeInterval(-34 * 60))
        XCTAssertTrue(sleep.hasStages)
        XCTAssertNil(result.days[0].sleep, "a nap is not the night's sleep")
        XCTAssertEqual(result.days[0].naps.first?.asleep, 35 * 60)

        XCTAssertEqual(d.workouts.map(\.id), ["7649"])
        XCTAssertEqual(d.workouts.first?.kind, .strength)
        XCTAssertEqual(d.workouts.first?.energyKcal, 310.5)
        XCTAssertEqual(result.days[0].workouts.first?.name, "Trail Run")
        XCTAssertEqual(result.days[0].workouts.first?.kind, .cardio)

        XCTAssertEqual(d.heartRate, [HeartRatePoint(date: today.addingTimeInterval(9 * 3600), bpm: 110.5)])
        XCTAssertEqual(result.days[0].heartRate.first?.bpm, 58)
        XCTAssertEqual(d.steps, 420)
        XCTAssertEqual(d.stepBuckets.count, 1)
        XCTAssertEqual(result.days[0].steps, 88)
        XCTAssertEqual(d.activeKcal, 402.5)
        XCTAssertEqual(d.basalKcal, 866.5)
        XCTAssertEqual(d.totalKcal, 1269)
        XCTAssertEqual(result.days[0].totalKcal, 2063)

        // Requests: filters and bodies in exactly the shape the API accepts.
        let calls = api.calls
        XCTAssertTrue(calls.allSatisfy { $0.auth == "Bearer tok" })
        XCTAssertTrue(calls.allSatisfy { $0.url.absoluteString.hasPrefix("https://health.googleapis.com/v4/users/me/dataTypes/") })
        let hrv = try XCTUnwrap(calls.first { $0.key == "daily-heart-rate-variability/dataPoints" })
        XCTAssertEqual(hrv.method, "GET")
        XCTAssertEqual(hrv.filter, #"daily_heart_rate_variability.date >= "2026-11-27" AND daily_heart_rate_variability.date < "2026-11-29""#)
        let sleepCall = try XCTUnwrap(calls.first { $0.key == "sleep/dataPoints" })
        XCTAssertEqual(sleepCall.filter, #"sleep.interval.civil_end_time >= "2026-11-27T00:00:00" AND sleep.interval.civil_end_time < "2026-11-29T00:00:00""#)
        XCTAssertTrue(sleepCall.url.query?.contains("pageSize=25") ?? false)
        let exercise = try XCTUnwrap(calls.first { $0.key == "exercise/dataPoints" })
        XCTAssertEqual(exercise.filter, #"exercise.interval.civil_start_time >= "2026-11-27T00:00:00" AND exercise.interval.civil_start_time < "2026-11-29T00:00:00""#)

        let hr = try XCTUnwrap(calls.first { $0.key == "heart-rate/dataPoints:rollUp" })
        XCTAssertEqual(hr.method, "POST")
        XCTAssertEqual(hr.body?["windowSize"] as? String, "60s")
        XCTAssertEqual(hr.body?["range"] as? [String: String], ["startTime": "2026-11-27T00:00:00Z", "endTime": "2026-11-29T00:00:00Z"])
        let kcal = try XCTUnwrap(calls.first { $0.key == "total-calories/dataPoints:dailyRollUp" })
        XCTAssertEqual(kcal.body?["windowSizeDays"] as? Int, 1)
        let range = try XCTUnwrap(kcal.body?["range"] as? [String: [String: [String: Int]]])
        XCTAssertEqual(range["start"]?["date"], ["year": 2026, "month": 11, "day": 27])
        XCTAssertEqual(range["end"]?["date"], ["year": 2026, "month": 11, "day": 29], "the end of the range is exclusive")
    }

    func testDozeIsNotTheNightAndBadReadingsAreDropped() async throws {
        let api = MockAPI()
        api.responder = { call, _ in
            switch call.key {
            case "sleep/dataPoints":
                // Band off overnight: only a 50-minute doze, which Google did not flag as a nap.
                return (200, #"{"dataPoints":[{"sleep":{"interval":{"startTime":"2026-11-28T06:00:00Z","endTime":"2026-11-28T06:50:00Z"},"stages":[{"type":"ASLEEP","startTime":"2026-11-28T06:00:00Z","endTime":"2026-11-28T06:50:00Z"},{"type":"OUT_OF_BED","startTime":"2026-11-28T06:50:00Z","endTime":"2026-11-28T07:30:00Z"}]}}]}"#)
            case "daily-heart-rate-variability/dataPoints":
                return (200, #"{"dataPoints":[{"dailyHeartRateVariability":{"date":{"year":2026,"month":11,"day":28},"averageHeartRateVariabilityMilliseconds":0}}]}"#)
            case "daily-resting-heart-rate/dataPoints":
                return (200, #"{"dataPoints":[{"dailyRestingHeartRate":{"date":{"year":2026,"month":11,"day":28},"beatsPerMinute":{"unexpected":"shape"}}}]}"#)
            default:
                return (200, "{}")
            }
        }
        let result = try await api.client().fetchDays(from: fixedNow, through: fixedNow)
        let d = try XCTUnwrap(result.days.first)
        XCTAssertNil(d.sleep, "50 minutes is never the night's sleep")
        XCTAssertEqual(d.naps.first?.asleep, 50 * 60, "an unknown stage name is not counted as sleep")
        XCTAssertNil(d.hrv, "a zero HRV reading is a dropout, not a measurement")
        XCTAssertNil(d.restingHR)
        XCTAssertEqual(result.warnings, ["Resting heart rate: the response could not be read"], "one unreadable type does not abort the sync")
    }

    func testListFollowsPageTokens() async throws {
        let api = MockAPI()
        api.responder = { call, _ in
            let token = URLComponents(url: call.url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "pageToken" }?.value
            if token == nil {
                return (200, #"{"dataPoints":[{"dailyRestingHeartRate":{"date":{"year":2026,"month":11,"day":27},"beatsPerMinute":"56"}}],"nextPageToken":"A+B/c="}"#)
            }
            return (200, #"{"dataPoints":[{"dailyRestingHeartRate":{"date":{"year":2026,"month":11,"day":28},"beatsPerMinute":"54"}}]}"#)
        }
        let points = try await api.client().listDaily("daily-resting-heart-rate", from: fixedNow.addingTimeInterval(-86400), to: fixedNow)
        XCTAssertEqual(points.compactMap { $0.dailyRestingHeartRate?.beatsPerMinute?.value }, [56, 54])
        XCTAssertEqual(api.calls.count, 2)
        XCTAssertTrue(api.calls[1].url.absoluteString.contains("pageToken=A%2BB/c%3D") || api.calls[1].url.absoluteString.contains("pageToken=A%2BB%2Fc%3D"),
                      "the token's + must be percent-encoded: \(api.calls[1].url.absoluteString)")
    }

    func testRollupRepostsBodyWithPageToken() async throws {
        let api = MockAPI()
        api.responder = { call, _ in
            if call.body?["pageToken"] == nil {
                return (200, #"{"rollupDataPoints":[{"startTime":"2026-11-28T09:00:00Z","heartRate":{"beatsPerMinuteAvg":60}}],"nextPageToken":"next"}"#)
            }
            return (200, #"{"rollupDataPoints":[{"startTime":"2026-11-28T09:01:00Z","heartRate":{"beatsPerMinuteAvg":61}}]}"#)
        }
        let points = try await api.client().rollUp("heart-rate", from: fixedNow, to: fixedNow.addingTimeInterval(120), window: 60)
        XCTAssertEqual(points.count, 2)
        XCTAssertEqual(api.calls[1].body?["pageToken"] as? String, "next")
        XCTAssertEqual(api.calls[1].body?["windowSize"] as? String, "60s")
    }

    func testHeartRateIsRequestedInChunksWithinTheFourteenDayCap() async throws {
        let api = MockAPI()
        let cal = utcCalendar()
        let today = cal.startOfDay(for: fixedNow)
        _ = try await api.client().fetchDays(from: today.addingTimeInterval(-44 * 86400), through: today)
        let hrCalls = api.calls.filter { $0.key == "heart-rate/dataPoints:rollUp" }
        XCTAssertEqual(hrCalls.count, 7, "45 days in 7-day pieces")
        for call in hrCalls {
            let range = try XCTUnwrap(call.body?["range"] as? [String: String])
            let start = try XCTUnwrap(GoogleHealthParser.timestamp(range["startTime"] ?? ""))
            let end = try XCTUnwrap(GoogleHealthParser.timestamp(range["endTime"] ?? ""))
            XCTAssertLessThanOrEqual(end.timeIntervalSince(start), 14 * 86400)
        }
        XCTAssertEqual(api.calls.filter { $0.key == "total-calories/dataPoints:dailyRollUp" }.count, 4, "45 days in 14-day pieces")
    }

    func testExpiredTokenIsRefreshedOnce() async throws {
        let api = MockAPI()
        api.responder = { call, _ in call.auth == "Bearer fresh" ? (200, #"{"age":31}"#) : (401, "{}") }
        let age = try await api.client(token: { force in force ? "fresh" : "stale" }).fetchAge()
        XCTAssertEqual(age, 31)
        XCTAssertEqual(api.calls.map(\.auth), ["Bearer stale", "Bearer fresh"])
    }

    func testPersistentUnauthorizedSurfacesAsSignInNeeded() async {
        let api = MockAPI()
        api.responder = { _, _ in (401, "{}") }
        do {
            _ = try await api.client().fetchDays(from: fixedNow, through: fixedNow)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? GoogleHealthError, .unauthorized)
        }
    }

    func testServerErrorsAreRetriedThenReported() async throws {
        let api = MockAPI()
        api.responder = { _, index in index < 3 ? (503, "busy") : (200, #"{"age":40}"#) }
        let age = try await api.client().fetchAge()
        XCTAssertEqual(age, 40)
        XCTAssertEqual(api.calls.count, 3)

        let down = MockAPI()
        down.responder = { _, _ in (500, #"{"error":{"message":"backend unavailable"}}"#) }
        do {
            _ = try await down.client().fetchDays(from: fixedNow, through: fixedNow)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? GoogleHealthError, .api(status: 500, message: "backend unavailable"), "an outage must not look like an empty day")
        }
    }
}
