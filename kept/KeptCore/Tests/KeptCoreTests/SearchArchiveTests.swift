import XCTest
@testable import KeptCore

final class SearchTests: XCTestCase {
    let library: [IndexedAsset] = [
        IndexedAsset(id: "cat-couch", labels: ["cat": 0.95, "couch": 0.8, "living_room": 0.6]),
        IndexedAsset(id: "cat-garden", labels: ["cat": 0.9, "grass": 0.7, "outdoor": 0.8]),
        IndexedAsset(id: "couch-only", labels: ["couch": 0.9, "living_room": 0.7]),
        IndexedAsset(id: "beach", labels: ["beach": 0.9, "sunset_sunrise": 0.8, "people": 0.5], place: "Cascais, Portugal", dayKey: "2024-08-03"),
        IndexedAsset(id: "receipt", labels: ["document": 0.9], text: "blue bottle coffee total 12.50"),
        IndexedAsset(id: "dog", labels: ["dog": 0.99, "park": 0.6]),
    ]

    func testQueryParsing() {
        XCTAssertEqual(QueryParser.terms("A cat on the sofa!"), ["cat", "sofa"])
        XCTAssertEqual(QueryParser.terms("photos of my Dogs & puppies"), ["dog", "puppy"])
        XCTAssertEqual(QueryParser.terms("  the   of "), [])
        XCTAssertEqual(QueryParser.terms("glass glasses bus"), ["glass", "bus"])
    }

    func testCatOnTheSofaRanksTheRightPhotoFirst() {
        let hits = SearchEngine().search("cat on the sofa", in: library)
        XCTAssertEqual(hits.first?.id, "cat-couch")
        XCTAssertEqual(hits.first?.matched, ["cat", "sofa"])
        // Partial matches follow, well behind.
        XCTAssertEqual(Set(hits.dropFirst().map(\.id)), ["cat-garden", "couch-only"])
        XCTAssertGreaterThan(hits[0].score, hits[1].score * 2)
    }

    func testPluralsAndCompoundLabels() {
        XCTAssertEqual(SearchEngine().search("dogs", in: library).map(\.id), ["dog"])
        XCTAssertEqual(SearchEngine().search("sunset", in: library).first?.id, "beach")
        XCTAssertEqual(SearchEngine().search("living room", in: library).count, 2)
    }

    func testPlaceTextAndDateMatch() {
        XCTAssertEqual(SearchEngine().search("portugal", in: library).map(\.id), ["beach"])
        XCTAssertEqual(SearchEngine().search("coffee receipt", in: library).first?.id, "receipt")
        XCTAssertEqual(SearchEngine().search("2024", in: library).map(\.id), ["beach"])
    }

    func testSemanticSimilarityHookExtendsMatches() {
        let plain = SearchEngine().search("canine", in: [IndexedAsset(id: "wolf", labels: ["wolf": 0.9])])
        XCTAssertTrue(plain.isEmpty)

        let engine = SearchEngine { a, b in (a == "canine" && b == "wolf") ? 0.8 : 0.1 }
        let hits = engine.search("canine", in: [IndexedAsset(id: "wolf", labels: ["wolf": 0.9]), IndexedAsset(id: "tree", labels: ["tree": 0.9])])
        XCTAssertEqual(hits.map(\.id), ["wolf"])
    }

    func testNoMatchesAndLimit() {
        XCTAssertTrue(SearchEngine().search("submarine", in: library).isEmpty)
        XCTAssertTrue(SearchEngine().search("", in: library).isEmpty)
        XCTAssertEqual(SearchEngine().search("cat", in: library, limit: 1).count, 1)
    }

    func testHigherConfidenceRanksHigher() {
        let hits = SearchEngine().search("cat", in: library)
        XCTAssertEqual(hits.map(\.id), ["cat-couch", "cat-garden"])
    }
}

final class AnalysisCacheTests: XCTestCase {
    func testPersistsAndInvalidatesOnEdit() async throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("kept-tests-\(UUID().uuidString)")
            .appendingPathComponent("analysis.plist")
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

        let taken = Date(timeIntervalSince1970: 1_000)
        let cache = AnalysisCache(url: url)
        await cache.load()
        await cache.update(id: "a", modifiedAt: taken) { $0.hash = 42 }
        await cache.update(id: "a", modifiedAt: taken) { $0.labels = ["cat": 0.9] }
        await cache.update(id: "b", modifiedAt: nil) { $0.fileSize = 7 }
        try await cache.save()

        let reopened = AnalysisCache(url: url)
        await reopened.load()
        let a = await reopened.record(for: "a")
        XCTAssertEqual(a?.hash, 42, "fields from separate passes accumulate")
        XCTAssertEqual(a?.labels, ["cat": 0.9])
        let count = await reopened.count
        XCTAssertEqual(count, 2)

        // Editing the photo makes the old analysis stale.
        await reopened.update(id: "a", modifiedAt: Date(timeIntervalSince1970: 2_000)) { $0.fileSize = 1 }
        let edited = await reopened.record(for: "a")
        XCTAssertNil(edited?.hash)
        XCTAssertEqual(edited?.fileSize, 1)

        await reopened.prune(keeping: ["a"])
        let remaining = await reopened.count
        XCTAssertEqual(remaining, 1)
    }

    /// Screens read the cache without having run the indexer first. They must
    /// see what an earlier launch saved, and saving must not wipe it.
    func testReadsAndSavesWithoutAnExplicitLoad() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("kept-lazy-\(UUID().uuidString).plist")
        defer { try? FileManager.default.removeItem(at: url) }

        let first = AnalysisCache(url: url)
        await first.update(id: "a", modifiedAt: nil) { $0.labels = ["cat": 0.9] }
        try await first.save()

        let relaunched = AnalysisCache(url: url)
        let all = await relaunched.all()
        XCTAssertEqual(all.map(\.id), ["a"])

        let another = AnalysisCache(url: url)
        try await another.save()
        let afterBlindSave = AnalysisCache(url: url)
        let count = await afterBlindSave.count
        XCTAssertEqual(count, 1, "saving before reading must keep what was on disk")
    }

    func testCorruptFileIsIgnored() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("kept-corrupt-\(UUID().uuidString).plist")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("not a plist".utf8).write(to: url)
        let cache = AnalysisCache(url: url)
        await cache.load()
        let count = await cache.count
        XCTAssertEqual(count, 0)
    }
}

final class ArchiveTests: XCTestCase {
    var calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    func day(_ year: Int, _ month: Int, _ day: Int) -> Date {
        calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 12))!
    }

    func testPlansOnlyOldNonFavouriteItems() {
        let plan = ArchivePlanner.plan(
            candidates: [
                ArchiveCandidate(id: "old", creationDate: day(2019, 7, 4), originalFilename: "IMG_0001.HEIC", fileSize: 3_000_000),
                ArchiveCandidate(id: "fav", creationDate: day(2019, 7, 5), originalFilename: "IMG_0002.HEIC", fileSize: 3_000_000, isFavorite: true),
                ArchiveCandidate(id: "new", creationDate: day(2025, 1, 1), originalFilename: "IMG_0003.HEIC", fileSize: 3_000_000),
                ArchiveCandidate(id: "video", creationDate: day(2018, 12, 31), originalFilename: "IMG_0004.MOV", fileSize: 900_000_000, isVideo: true),
                ArchiveCandidate(id: "undated", creationDate: nil, originalFilename: "IMG_0005.JPG", fileSize: 1),
            ],
            rule: ArchiveRule(before: day(2022, 1, 1)),
            calendar: calendar
        )
        XCTAssertEqual(plan.items.map(\.id), ["video", "old"])
        XCTAssertEqual(plan.items.map(\.relativePath), ["2018/12/IMG_0004.MOV", "2019/07/IMG_0001.HEIC"])
        XCTAssertEqual(plan.totalBytes, 903_000_000)

        let noVideos = ArchivePlanner.plan(
            candidates: [ArchiveCandidate(id: "video", creationDate: day(2018, 12, 31), originalFilename: "a.MOV", fileSize: 1, isVideo: true)],
            rule: ArchiveRule(before: day(2022, 1, 1), includeVideos: false),
            calendar: calendar
        )
        XCTAssertTrue(noVideos.items.isEmpty)
    }

    func testNeverReusesAPath() {
        let candidates = (1...3).map {
            ArchiveCandidate(id: "id\($0)", creationDate: day(2019, 7, $0), originalFilename: "IMG_0001.JPG", fileSize: 10)
        }
        let plan = ArchivePlanner.plan(
            candidates: candidates,
            rule: ArchiveRule(before: day(2022, 1, 1)),
            takenPaths: ["2019/07/img_0001.jpg"],   // already on the drive, different case
            calendar: calendar
        )
        XCTAssertEqual(plan.items.map(\.relativePath), [
            "2019/07/IMG_0001 (2).JPG",
            "2019/07/IMG_0001 (3).JPG",
            "2019/07/IMG_0001 (4).JPG",
        ])
    }

    func testSkipsWhatWasArchivedBefore() {
        let plan = ArchivePlanner.plan(
            candidates: [
                ArchiveCandidate(id: "done", creationDate: day(2019, 1, 1), originalFilename: "a.jpg", fileSize: 1),
                ArchiveCandidate(id: "todo", creationDate: day(2019, 1, 2), originalFilename: "b.jpg", fileSize: 1),
            ],
            rule: ArchiveRule(before: day(2022, 1, 1)),
            alreadyArchived: ["done"],
            calendar: calendar
        )
        XCTAssertEqual(plan.items.map(\.id), ["todo"])
    }

    func testFilenameSanitising() {
        XCTAssertEqual(ArchivePlanner.sanitize("a/b:c.jpg"), "a_b_c.jpg")
        XCTAssertEqual(ArchivePlanner.sanitize("..hidden"), "hidden")
        XCTAssertEqual(ArchivePlanner.sanitize("   "), "Untitled")
        XCTAssertEqual(ArchivePlanner.numbered("noextension", 2), "noextension (2)")
    }

    func testFreeSpaceCheckKeepsHeadroom() {
        let plan = ArchivePlan(items: [ArchivePlanItem(id: "a", relativePath: "x", fileSize: 1_000_000_000)])
        XCTAssertFalse(plan.fits(freeBytes: 1_000_000_000))
        XCTAssertTrue(plan.fits(freeBytes: 1_100_000_000))
    }

    func testManifestTracksVerification() throws {
        var manifest = ArchiveManifest()
        manifest.record(.init(id: "a", relativePath: "2019/07/a.jpg", bytes: 10, archivedAt: day(2025, 1, 1), verified: false))
        manifest.record(.init(id: "b", relativePath: "2019/07/b.jpg", bytes: 20, archivedAt: day(2025, 1, 1), verified: true))
        manifest.record(.init(id: "a", relativePath: "2019/07/a.jpg", bytes: 10, archivedAt: day(2025, 1, 2), verified: true))

        manifest.record(.init(id: "live", relativePath: "2019/07/c.HEIC", bytes: 30, archivedAt: day(2025, 1, 2), verified: true, companionPaths: ["2019/07/c.MOV"]))
        XCTAssertTrue(manifest.takenPaths.contains("2019/07/c.MOV"), "companion files reserve their names too")
        manifest.entries.removeAll { $0.id == "live" }

        XCTAssertEqual(manifest.entries.count, 2)
        XCTAssertEqual(manifest.verifiedIDs, ["a", "b"])
        XCTAssertEqual(try ArchiveManifest.decoded(from: manifest.encoded()), manifest)
    }
}
