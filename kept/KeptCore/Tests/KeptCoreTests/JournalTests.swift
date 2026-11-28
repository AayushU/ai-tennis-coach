import XCTest
@testable import KeptCore

final class DayAnalyzerTests: XCTestCase {
    let home = GeoPoint(latitude: 37.77, longitude: -122.42)     // San Francisco
    let lisbon = GeoPoint(latitude: 38.72, longitude: -9.14)
    let oakland = GeoPoint(latitude: 37.80, longitude: -122.27)  // ~13 km from home

    func homeDays(_ count: Int, startDay: Int = 1, photos: Int = 5) -> [DaySummary] {
        (0..<count).map { offset in
            DaySummary(dayKey: String(format: "2025-01-%02d", startDay + offset), photoCount: photos, points: [home, home])
        }
    }

    func testInfersHomeFromMostFrequentPlace() {
        let days = homeDays(10) + [DaySummary(dayKey: "2025-02-01", photoCount: 40, points: Array(repeating: lisbon, count: 40))]
        let inferred = DayAnalyzer().inferHome(from: days)
        XCTAssertNotNil(inferred)
        XCTAssertLessThan(inferred!.distanceKm(to: home), 1)
    }

    func testFirstVisitIsNewPlaceAndReturnVisitIsTrip() {
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-03-01", photoCount: 8, points: [lisbon, lisbon, lisbon])]
            + [DaySummary(dayKey: "2025-06-01", photoCount: 8, points: [lisbon, lisbon])]
        let suggestions = DayAnalyzer().suggestions(days: days)
        XCTAssertEqual(suggestions.map(\.dayKey), ["2025-06-01", "2025-03-01"])
        XCTAssertEqual(suggestions[1].reason, .newPlace)
        XCTAssertEqual(suggestions[0].reason, .trip)
        XCTAssertGreaterThan(suggestions[0].distanceFromHomeKm ?? 0, 8000)
    }

    func testNearbyAndQuietDaysAreNotSuggested() {
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-03-01", photoCount: 8, points: [oakland, oakland])]
            + [DaySummary(dayKey: "2025-03-02", photoCount: 2, points: [lisbon])]
        XCTAssertTrue(DayAnalyzer().suggestions(days: days).isEmpty)
    }

    func testFewPhotosStillCountAsAVisit() {
        // Two photos in Lisbon is not page-worthy, but the next trip is no longer a first visit.
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-03-01", photoCount: 2, points: [lisbon])]
            + [DaySummary(dayKey: "2025-04-01", photoCount: 9, points: [lisbon, lisbon])]
        let suggestions = DayAnalyzer().suggestions(days: days)
        XCTAssertEqual(suggestions.map(\.reason), [.trip])
    }

    func testBirthdayOutranksEverything() {
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-05-20", photoCount: 6, points: [lisbon, lisbon])]
        let suggestions = DayAnalyzer().suggestions(days: days, birthdays: [MonthDay(month: 5, day: 20)])
        XCTAssertEqual(suggestions.first?.reason, .birthday)
    }

    func testBirthdayFromLabels() {
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-05-20", photoCount: 6, points: [home], labels: ["cake", "candle", "people"])]
        XCTAssertEqual(DayAnalyzer().suggestions(days: days).first?.reason, .birthday)
    }

    func testBigDayAtHome() {
        let days = homeDays(10) + [DaySummary(dayKey: "2025-02-14", photoCount: 60, points: [home])]
        let suggestions = DayAnalyzer().suggestions(days: days)
        XCTAssertEqual(suggestions.map(\.reason), [.bigDay])
    }

    func testExistingAndSkippedDaysAreLeftOut() {
        let days = homeDays(10)
            + [DaySummary(dayKey: "2025-03-01", photoCount: 8, points: [lisbon])]
            + [DaySummary(dayKey: "2025-03-02", photoCount: 8, points: [lisbon])]
            + [DaySummary(dayKey: "2025-03-03", photoCount: 8, points: [lisbon])]
        let suggestions = DayAnalyzer().suggestions(days: days, existingPages: ["2025-03-01"], skipped: ["2025-03-02"])
        XCTAssertEqual(suggestions.map(\.dayKey), ["2025-03-03"])
    }

    func testDaysWithoutLocationDoNotCrash() {
        let days = [DaySummary(dayKey: "2025-01-01", photoCount: 50), DaySummary(dayKey: "2025-01-02", photoCount: 3)]
        XCTAssertNil(DayAnalyzer().inferHome(from: days))
        XCTAssertEqual(DayAnalyzer().suggestions(days: days).map(\.reason), [.bigDay])
    }
}

final class GeoTests: XCTestCase {
    func testHaversine() {
        let sf = GeoPoint(latitude: 37.7749, longitude: -122.4194)
        let nyc = GeoPoint(latitude: 40.7128, longitude: -74.0060)
        XCTAssertEqual(sf.distanceKm(to: nyc), 4130, accuracy: 15)
        XCTAssertEqual(sf.distanceKm(to: sf), 0, accuracy: 0.001)
    }

    func testClusteringConservesPointsAndCentresOnMembers() {
        let points: [(id: String, point: GeoPoint)] = [
            ("a", GeoPoint(latitude: 10.1, longitude: 20.1)),
            ("b", GeoPoint(latitude: 10.3, longitude: 20.3)),
            ("c", GeoPoint(latitude: -33.9, longitude: 151.2)),
        ]
        let clusters = GeoClusterer.cluster(points, cellDegrees: 1)
        XCTAssertEqual(clusters.count, 2)
        XCTAssertEqual(clusters.map(\.count).reduce(0, +), 3)
        XCTAssertEqual(clusters[0].memberIDs.sorted(), ["a", "b"])
        XCTAssertEqual(clusters[0].center.latitude, 10.2, accuracy: 0.0001)

        // Zoomed in, the pair separates.
        XCTAssertEqual(GeoClusterer.cluster(points, cellDegrees: 0.1).count, 3)
    }

    func testNegativeCoordinatesDoNotShareACellAcrossZero() {
        let clusters = GeoClusterer.cluster([
            ("west", GeoPoint(latitude: 0.2, longitude: -0.2)),
            ("east", GeoPoint(latitude: 0.2, longitude: 0.2)),
        ], cellDegrees: 1)
        XCTAssertEqual(clusters.count, 2)
    }

    func testCellSizeGrowsWithSpan() {
        XCTAssertLessThan(GeoClusterer.cellDegrees(forLongitudeSpan: 0.05), GeoClusterer.cellDegrees(forLongitudeSpan: 5))
        XCTAssertLessThan(GeoClusterer.cellDegrees(forLongitudeSpan: 5), GeoClusterer.cellDegrees(forLongitudeSpan: 300))
    }

    func testFootprintStats() {
        let home = GeoPoint(latitude: 37.77, longitude: -122.42)
        let stats = FootprintStats.compute(points: [home, home, GeoPoint(latitude: 38.72, longitude: -9.14)], home: home)
        XCTAssertEqual(stats.locatedPhotos, 3)
        XCTAssertEqual(stats.places, 2)
        XCTAssertGreaterThan(stats.farthestKm, 8000)
    }
}

final class JournalPageTests: XCTestCase {
    func date(_ seconds: Double) -> Date { Date(timeIntervalSince1970: seconds) }

    func rotated(_ item: PageItem) -> [(Double, Double)] {
        let radians = item.rotation * .pi / 180
        let corners = [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]
        return corners.map { cx, cy in
            let dx = cx * item.width
            let dy = cy * item.height
            return (item.x + dx * cos(radians) - dy * sin(radians), item.y + dx * sin(radians) + dy * cos(radians))
        }
    }

    func testComposedPagesStayOnThePaper() {
        let aspectSets: [[Double]] = [
            [1.5], [0.66], [1.5, 0.75], [1.33, 1.33, 0.75], [1, 1.5, 0.66, 1.78],
            [1.5, 1.5, 1.5, 1.5, 1.5], [0.56, 0.56, 0.56, 0.56, 0.56, 0.56], Array(repeating: 2.4, count: 9),
        ]
        for (index, aspects) in aspectSets.enumerated() {
            let refs = aspects.enumerated().map { PhotoRef(localID: "p\($0.offset)", aspect: $0.element) }
            let page = PageComposer.compose(dayKey: "2025-07-\(10 + index)", title: "Lisbon", subtitle: "Saturday", photos: refs, sticker: "plane")
            let photos = page.items.filter { $0.kind == .photo }
            XCTAssertEqual(photos.count, min(aspects.count, PageComposer.maximumPhotos))
            XCTAssertEqual(page.items.filter { $0.kind == .tape }.count, photos.count)
            for item in photos {
                XCTAssertEqual(item.width / item.height, item.photo!.aspect, accuracy: 0.01, "shape preserved")
                for (x, y) in rotated(item) {
                    XCTAssertTrue((0...PageCanvas.width).contains(x), "set \(index): x \(x) off the page")
                    XCTAssertTrue((0...PageCanvas.height).contains(y), "set \(index): y \(y) off the page")
                }
            }
            XCTAssertEqual(Set(page.items.map(\.id)).count, page.items.count)
            XCTAssertEqual(Set(page.items.map(\.z)).count, page.items.count)
        }
    }

    func testPhotosInAPageDoNotOverlapBeforeRotation() {
        let refs = (0..<6).map { PhotoRef(localID: "p\($0)", aspect: $0.isMultiple(of: 2) ? 1.5 : 0.75) }
        let slots = PageComposer.slots(for: refs.map(\.aspect), in: .init(x: 60, y: 260, width: 880, height: 780))
        for i in 0..<slots.count {
            for j in (i + 1)..<slots.count {
                let a = slots[i]
                let b = slots[j]
                let separate = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
                XCTAssertTrue(separate, "slots \(i) and \(j) overlap")
            }
        }
    }

    func testTitleLeavesRoomForTheCornerSticker() {
        let page = PageComposer.compose(dayKey: "2025-07-12", title: "First time in Lisbon", subtitle: "Saturday", photos: [PhotoRef(localID: "a", aspect: 1.5)], sticker: "plane")
        let title = page.items.first { $0.text?.placeholder == "Title" }!
        let sticker = page.items.first { $0.kind == .sticker }!
        // Even tilted, the sticker's bounding circle stays right of the title box.
        let stickerReach = sticker.width * 0.5 * 2.0.squareRoot()
        XCTAssertLessThanOrEqual(title.x + title.width / 2, sticker.x - stickerReach + 40)
        XCTAssertLessThanOrEqual(sticker.x + sticker.width / 2, PageCanvas.width - PageCanvas.margin + 0.001)

        let plain = PageComposer.compose(dayKey: "2025-07-12", title: "T", subtitle: "S", photos: [])
        XCTAssertEqual(plain.items.first { $0.text?.placeholder == "Title" }!.width, PageCanvas.width - 2 * PageCanvas.margin)
    }

    func testLayoutIsDeterministicPerDay() {
        let refs = [PhotoRef(localID: "a", aspect: 1.5), PhotoRef(localID: "b", aspect: 0.75)]
        let now = date(1000)
        func geometry(_ day: String) -> [[Double]] {
            PageComposer.compose(dayKey: day, title: "T", subtitle: "S", photos: refs, now: now)
                .items.map { [$0.x, $0.y, $0.width, $0.rotation] }
        }
        XCTAssertEqual(geometry("2025-01-01"), geometry("2025-01-01"))
        XCTAssertNotEqual(geometry("2025-01-01"), geometry("2025-01-02"))
    }

    func testEncodingRoundTrips() throws {
        var page = PageComposer.compose(dayKey: "2025-07-12", title: "Day", subtitle: "Sat", photos: [PhotoRef(cloudID: "c1", localID: "l1", aspect: 1.5)], sticker: "cake", now: date(1_700_000_000))
        page.remove(page.items[0].id, at: date(1_700_000_100))
        let copy = try JournalPage.decoded(from: page.encoded())
        XCTAssertEqual(copy, page)
    }

    func testMergeKeepsEditsFromBothDevices() {
        var base = JournalPage(dayKey: "2025-07-12", title: "Lisbon", metaModifiedAt: date(0))
        base.items = [
            .photo(PhotoRef(cloudID: "c1", aspect: 1.5), x: 300, y: 500, width: 300, at: date(0)),
            .text(TextContent(string: ""), x: 500, y: 1200, width: 800, height: 200, at: date(0)),
        ]
        let photoID = base.items[0].id
        let textID = base.items[1].id

        var phone = base
        phone.update(textID, at: date(10)) { $0.text?.string = "Pastel de nata by the river" }

        var mac = base
        mac.update(photoID, at: date(20)) { $0.x = 620 }
        mac.add(.sticker("plane", x: 800, y: 200, at: date(21)))
        mac.setTitle("Lisbon, day one", at: date(22))

        let merged = JournalPage.merged(phone, mac)
        XCTAssertEqual(merged.items.first { $0.id == textID }?.text?.string, "Pastel de nata by the river")
        XCTAssertEqual(merged.items.first { $0.id == photoID }?.x, 620)
        XCTAssertEqual(merged.items.count, 3)
        XCTAssertEqual(merged.title, "Lisbon, day one")
        XCTAssertEqual(merged, JournalPage.merged(mac, phone), "merge must not depend on order")
        XCTAssertEqual(JournalPage.merged(merged, merged), merged, "merging twice changes nothing")
    }

    func testDeletionSurvivesMergeUnlessEditedLater() {
        var base = JournalPage(dayKey: "2025-07-12", metaModifiedAt: date(0))
        base.items = [
            .sticker("star", x: 100, y: 100, at: date(0)),
            .sticker("heart", x: 300, y: 100, at: date(0)),
        ]
        let star = base.items[0].id
        let heart = base.items[1].id

        var phone = base
        phone.remove(star, at: date(10))
        phone.remove(heart, at: date(10))

        var mac = base
        mac.update(heart, at: date(30)) { $0.x = 400 }   // edited after the phone deleted it

        let merged = JournalPage.merged(phone, mac)
        XCTAssertNil(merged.items.first { $0.id == star }, "deleted item stays deleted")
        XCTAssertEqual(merged.items.first { $0.id == heart }?.x, 400, "later edit wins over deletion")
        XCTAssertEqual(merged, JournalPage.merged(mac, phone))
    }

    func testLayerOrdering() {
        var page = JournalPage(dayKey: "2025-07-12")
        page.add(.sticker("star", x: 1, y: 1))
        page.add(.sticker("heart", x: 2, y: 2))
        page.add(.sticker("sun", x: 3, y: 3))
        let first = page.items[0].id
        page.bringToFront(first)
        XCTAssertEqual(page.sortedItems.last?.id, first)
        page.sendToBack(first)
        XCTAssertEqual(page.sortedItems.first?.id, first)
    }

    func testEveryStickerUsedBySuggestionsExists() {
        for reason in [SuggestionReason.birthday, .newPlace, .trip, .bigDay] {
            XCTAssertNotNil(StickerCatalog.definition(named: reason.stickerName))
        }
        XCTAssertEqual(Set(StickerCatalog.all.map(\.name)).count, StickerCatalog.all.count)
    }

    func testDayKeyRoundTrip() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        let key = "2025-03-09"
        let parsed = DayKey.date(from: key, calendar: calendar)!
        XCTAssertEqual(DayKey.make(from: parsed, calendar: calendar), key)
        XCTAssertEqual(DayKey.monthDay(of: key), MonthDay(month: 3, day: 9))
        XCTAssertEqual(DayKey.monthKey(of: key), "2025-03")
        XCTAssertNil(DayKey.date(from: "nonsense"))
    }
}

final class DayPhotoPickerTests: XCTestCase {
    func photo(_ index: Int, favorite: Bool = false, screenshot: Bool = false, video: Bool = false) -> DayPhoto {
        DayPhoto(id: String(format: "p%03d", index), takenAt: Date(timeIntervalSince1970: Double(index) * 60), isFavorite: favorite, isScreenshot: screenshot, isVideo: video)
    }

    func testSmallDaysKeepEverythingExceptScreenshotsAndVideos() {
        let picked = DayPhotoPicker.pick([photo(3), photo(1), photo(2, screenshot: true), photo(4, video: true)])
        XCTAssertEqual(picked, ["p001", "p003"])
    }

    func testSpreadsAcrossTheDay() {
        let picked = DayPhotoPicker.pick((0..<60).map { photo($0) }, limit: 6)
        XCTAssertEqual(picked.count, 6)
        XCTAssertEqual(picked, picked.sorted())
        let indices = picked.map { Int($0.dropFirst())! }
        XCTAssertLessThan(indices.first!, 10)
        XCTAssertGreaterThan(indices.last!, 49)
        for (a, b) in zip(indices, indices.dropFirst()) {
            XCTAssertGreaterThanOrEqual(b - a, 5, "picks should not bunch up")
        }
    }

    func testFavouritesAlwaysMakeTheCut() {
        var photos = (0..<40).map { photo($0) }
        photos[17].isFavorite = true
        photos[18].isFavorite = true
        let picked = DayPhotoPicker.pick(photos, limit: 4)
        XCTAssertEqual(picked.count, 4)
        XCTAssertTrue(picked.contains("p017") && picked.contains("p018"))
    }

    func testMoreFavouritesThanRoom() {
        let picked = DayPhotoPicker.pick((0..<20).map { photo($0, favorite: true) }, limit: 6)
        XCTAssertEqual(picked.count, 6)
    }
}
