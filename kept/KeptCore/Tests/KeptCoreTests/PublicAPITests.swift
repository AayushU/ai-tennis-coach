import XCTest
import KeptCore   // deliberately not @testable: this file sees what the app sees

/// The app lives in another module, so it can only use what is `public`. A
/// missing public initialiser compiles fine inside the package and breaks the
/// app. Constructing each type here catches that.
final class PublicAPITests: XCTestCase {
    func testTypesTheAppConstructsArePublic() throws {
        XCTAssertEqual(DuplicateGroup(ids: ["a", "b"]).extraIDs, ["b"])
        XCTAssertTrue(ArchivePlan(items: []).items.isEmpty)
        XCTAssertEqual(ArchivePlan(items: [ArchivePlanItem(id: "a", relativePath: "x", fileSize: 5)]).totalBytes, 5)
        XCTAssertEqual(ArchivePlanner.numbered("IMG_1.MOV", 2), "IMG_1 (2).MOV")

        _ = DuplicateCandidate(id: "a", hash: 1, pixelWidth: 1, pixelHeight: 1)
        _ = GrayImage(width: 1, height: 1, pixels: [0])
        _ = BlurAssessment(variance: 1, contrast: 1)
        _ = LargeVideoRule(minimumBytes: 1)
        _ = DeletionQueue()
        _ = SortSession()
        _ = DailyQuota()
        _ = Entitlements(owned: [])
        _ = GeoPoint(latitude: 0, longitude: 0)
        _ = MonthDay(month: 1, day: 1)
        _ = DaySummary(dayKey: "2025-01-01", photoCount: 1)
        _ = DayAnalyzer()
        _ = DayPhoto(id: "a", takenAt: Date())
        _ = PhotoRef(aspect: 1)
        _ = TextContent(string: "")
        _ = JournalPage(dayKey: "2025-01-01")
        _ = PageItem.sticker("star", x: 0, y: 0)
        _ = IndexedAsset(id: "a", labels: [:])
        _ = SearchEngine()
        _ = AssetAnalysis(id: "a")
        _ = ArchiveCandidate(id: "a", creationDate: nil, originalFilename: "a", fileSize: 0)
        _ = ArchiveRule(before: Date())
        _ = ArchiveManifest()
        _ = ArchiveManifest.Entry(id: "a", relativePath: "x", bytes: 1, archivedAt: Date(), verified: true, companionPaths: ["y"])
        _ = SeededRandom(seed: 1)
    }
}
