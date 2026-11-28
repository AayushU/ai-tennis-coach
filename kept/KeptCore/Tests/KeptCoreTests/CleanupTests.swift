import XCTest
@testable import KeptCore

final class ImageMetricsTests: XCTestCase {
    /// A smooth-ish scene with real structure: stripes plus a gradient.
    func scene(width: Int = 128, height: Int = 96, phase: Double = 0) -> GrayImage {
        var pixels = [UInt8](repeating: 0, count: width * height)
        for y in 0..<height {
            for x in 0..<width {
                let stripes = sin(Double(x) / 5 + phase) * 60
                let blocks = ((x / 16 + y / 12) % 2 == 0) ? 50.0 : -50.0
                let gradient = Double(y) / Double(height) * 40
                pixels[y * width + x] = UInt8(max(0, min(255, 120 + stripes + blocks + gradient)))
            }
        }
        return GrayImage(width: width, height: height, pixels: pixels)
    }

    func boxBlur(_ image: GrayImage, radius: Int) -> GrayImage {
        var out = [UInt8](repeating: 0, count: image.pixels.count)
        for y in 0..<image.height {
            for x in 0..<image.width {
                var sum = 0
                var count = 0
                for dy in -radius...radius {
                    for dx in -radius...radius {
                        let nx = x + dx
                        let ny = y + dy
                        guard nx >= 0, ny >= 0, nx < image.width, ny < image.height else { continue }
                        sum += Int(image[nx, ny])
                        count += 1
                    }
                }
                out[y * image.width + x] = UInt8(sum / count)
            }
        }
        return GrayImage(width: image.width, height: image.height, pixels: out)
    }

    func testHashIsStableUnderResizeAndBrightness() {
        let original = scene()
        let smaller = original.resized(width: 64, height: 48)
        let brighter = GrayImage(width: original.width, height: original.height, pixels: original.pixels.map { UInt8(min(255, Int($0) + 12)) })

        let hash = PerceptualHash.dHash(original)
        XCTAssertLessThanOrEqual(PerceptualHash.distance(hash, PerceptualHash.dHash(smaller)), 3)
        XCTAssertLessThanOrEqual(PerceptualHash.distance(hash, PerceptualHash.dHash(brighter)), 3)
    }

    func testHashSeparatesDifferentScenes() {
        var rng = SeededRandom(seed: 7)
        let noise = GrayImage(width: 128, height: 96, pixels: (0..<(128 * 96)).map { _ in UInt8(rng.int(in: 0...255)) })
        let distance = PerceptualHash.distance(PerceptualHash.dHash(scene()), PerceptualHash.dHash(noise))
        XCTAssertGreaterThan(distance, 10)
    }

    func testFlatImageIsLowEntropy() {
        let black = GrayImage(width: 32, height: 32, pixels: [UInt8](repeating: 0, count: 1024))
        XCTAssertTrue(PerceptualHash.isLowEntropy(PerceptualHash.dHash(black)))
        XCTAssertFalse(PerceptualHash.isLowEntropy(PerceptualHash.dHash(scene())))
    }

    func testBlurLowersLaplacianVariance() {
        let sharp = BlurDetector.assess(scene())
        let blurred = BlurDetector.assess(boxBlur(scene(), radius: 4))
        XCTAssertGreaterThan(sharp.variance, blurred.variance * 5)
        XCTAssertFalse(BlurDetector.isBlurry(sharp))
        XCTAssertTrue(BlurDetector.isBlurry(blurred))
    }

    func testFlatSceneIsNeverCalledBlurry() {
        let sky = GrayImage(width: 64, height: 64, pixels: [UInt8](repeating: 200, count: 4096))
        XCTAssertFalse(BlurDetector.isBlurry(BlurDetector.assess(sky), sensitivity: .strict))
    }

    func testSensitivityOrdering() {
        let borderline = BlurAssessment(variance: 40, contrast: 50)
        XCTAssertFalse(BlurDetector.isBlurry(borderline, sensitivity: .relaxed))
        XCTAssertTrue(BlurDetector.isBlurry(borderline, sensitivity: .balanced))
        XCTAssertTrue(BlurDetector.isBlurry(borderline, sensitivity: .strict))
    }
}

final class DuplicateGrouperTests: XCTestCase {
    let base: UInt64 = 0xA5C3_19F0_6B2D_E478

    func candidate(_ id: String, _ hash: UInt64, w: Int = 4000, h: Int = 3000, size: Int64 = 1000, favorite: Bool = false, edited: Bool = false, date: Double? = nil) -> DuplicateCandidate {
        DuplicateCandidate(id: id, hash: hash, creationDate: date.map(Date.init(timeIntervalSince1970:)), pixelWidth: w, pixelHeight: h, fileSize: size, isFavorite: favorite, isEdited: edited)
    }

    func testGroupsExactAndNearDuplicates() {
        let groups = DuplicateGrouper.group([
            candidate("a", base),
            candidate("b", base),
            candidate("c", base ^ 0b101),                // 2 bits away
            candidate("d", base ^ 0xFFFF_0000_0000_0000), // 16 bits away
            candidate("e", ~base),
        ])
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(Set(groups[0].ids), ["a", "b", "c"])
    }

    func testDistanceThresholdIsRespected() {
        let fourBits = base ^ 0b1111
        XCTAssertTrue(DuplicateGrouper.group([candidate("a", base), candidate("b", fourBits)], maxDistance: 3).isEmpty)
        XCTAssertEqual(DuplicateGrouper.group([candidate("a", base), candidate("b", fourBits)], maxDistance: 4).count, 1)
        XCTAssertTrue(DuplicateGrouper.group([candidate("a", base), candidate("b", base ^ 1)], maxDistance: 0).isEmpty)
    }

    /// The banding shortcut must find exactly what comparing every pair finds.
    func testBandingMatchesBruteForce() {
        var rng = SeededRandom(seed: 42)
        var items: [DuplicateCandidate] = []
        for cluster in 0..<60 {
            let seed = rng.next()
            for copy in 0..<rng.int(in: 1...4) {
                var hash = seed
                for _ in 0..<rng.int(in: 0...3) {
                    hash ^= 1 << UInt64(rng.int(in: 0...63))
                }
                items.append(candidate("\(cluster)-\(copy)", hash))
            }
        }

        for maxDistance in [1, 3, 5, 7] {
            var forest = UnionFind(count: items.count)
            for i in 0..<items.count {
                for j in (i + 1)..<items.count where PerceptualHash.distance(items[i].hash, items[j].hash) <= maxDistance {
                    forest.union(i, j)
                }
            }
            var expected: [Int: Set<String>] = [:]
            for i in items.indices { expected[forest.find(i), default: []].insert(items[i].id) }
            let expectedGroups = Set(expected.values.filter { $0.count > 1 })

            let actual = Set(DuplicateGrouper.group(items, maxDistance: maxDistance).map { Set($0.ids) })
            XCTAssertEqual(actual, expectedGroups, "maxDistance \(maxDistance)")
        }
    }

    func testDifferentShapesAreNotDuplicates() {
        let groups = DuplicateGrouper.group([
            candidate("landscape", base, w: 4000, h: 3000),
            candidate("square", base, w: 3000, h: 3000),
        ])
        XCTAssertTrue(groups.isEmpty)
    }

    func testFlatImagesNeedIdenticalFiles() {
        let dark: UInt64 = 0
        XCTAssertTrue(DuplicateGrouper.group([
            candidate("night1", dark, size: 900),
            candidate("night2", dark, size: 1200),
        ]).isEmpty)
        XCTAssertEqual(DuplicateGrouper.group([
            candidate("copy1", dark, size: 900),
            candidate("copy2", dark, size: 900),
        ]).count, 1)
    }

    func testKeepsTheBestCopy() {
        let favorite = DuplicateGrouper.group([
            candidate("big", base, w: 8000, h: 6000),
            candidate("fav", base, favorite: true),
        ])
        XCTAssertEqual(favorite[0].keepID, "fav")

        let edited = DuplicateGrouper.group([
            candidate("plain", base, size: 5000),
            candidate("edited", base, edited: true),
        ])
        XCTAssertEqual(edited[0].keepID, "edited")

        let resolution = DuplicateGrouper.group([
            candidate("small", base, w: 1200, h: 900),
            candidate("large", base, w: 4000, h: 3000),
        ])
        XCTAssertEqual(resolution[0].keepID, "large")
        XCTAssertEqual(resolution[0].extraIDs, ["small"])

        let oldest = DuplicateGrouper.group([
            candidate("later", base, date: 200),
            candidate("first", base, date: 100),
        ])
        XCTAssertEqual(oldest[0].keepID, "first")
    }

    func testBandsCoverAllBitsOnce() {
        for count in 1...16 {
            var covered: UInt64 = 0
            for band in DuplicateGrouper.bandRanges(count: count) {
                let bits = band.mask << UInt64(band.shift)
                XCTAssertEqual(covered & bits, 0)
                covered |= bits
            }
            XCTAssertEqual(covered, .max)
        }
    }
}

final class DeletionQueueTests: XCTestCase {
    func testMarkingIsReversibleAndCounted() {
        var queue = DeletionQueue()
        queue.mark("a", bytes: 100)
        queue.mark("b", bytes: 250)
        queue.mark("a", bytes: 100)
        XCTAssertEqual(queue.count, 2)
        XCTAssertEqual(queue.totalBytes, 350)
        XCTAssertEqual(queue.ids, ["a", "b"])

        queue.toggle("a")
        XCTAssertFalse(queue.contains("a"))
        XCTAssertEqual(queue.totalBytes, 250)

        queue.prune(keeping: ["z"])
        XCTAssertTrue(queue.isEmpty)
    }

    func testSortSessionUndoAndRestore() {
        var session = SortSession()
        session.record(.keep, id: "1")
        session.record(.delete, id: "2", bytes: 10)
        session.record(.delete, id: "3", bytes: 20)
        XCTAssertEqual(session.queue.ids, ["2", "3"])
        XCTAssertEqual(session.keptCount, 1)

        XCTAssertEqual(session.undo()?.id, "3")
        XCTAssertEqual(session.queue.ids, ["2"])

        session.restore("2")
        XCTAssertTrue(session.queue.isEmpty)
        XCTAssertEqual(session.keptCount, 2)
        XCTAssertEqual(session.decidedIDs, ["1", "2"])
    }

    func testQuotaResetsEachDay() {
        var quota = DailyQuota(limit: 3)
        XCTAssertTrue(quota.consume(on: "2026-01-01"))
        XCTAssertTrue(quota.consume(2, on: "2026-01-01"))
        XCTAssertFalse(quota.consume(on: "2026-01-01"))
        XCTAssertEqual(quota.remaining(on: "2026-01-01"), 0)
        XCTAssertEqual(quota.remaining(on: "2026-01-02"), 3)

        quota.refund(on: "2026-01-01")
        XCTAssertEqual(quota.remaining(on: "2026-01-01"), 1)

        XCTAssertTrue(quota.consume(on: "2026-01-02"))
        XCTAssertEqual(quota.used, 1)
    }

    func testQuotaRefusesOversizedRequestWithoutSpending() {
        var quota = DailyQuota(limit: 5)
        XCTAssertFalse(quota.consume(6, on: "2026-01-01"))
        XCTAssertEqual(quota.remaining(on: "2026-01-01"), 5)
    }

    func testEntitlementsAndMacUpgradePricing() {
        let none = Entitlements()
        XCTAssertFalse(none.isPro(on: .mobile))
        XCTAssertEqual(none.offer(on: .mobile), ProductID.mobilePro)
        XCTAssertEqual(none.offer(on: .mac), ProductID.macPro)

        let phoneOwner = Entitlements(owned: [ProductID.mobilePro])
        XCTAssertTrue(phoneOwner.isPro(on: .mobile))
        XCTAssertFalse(phoneOwner.isPro(on: .mac))
        XCTAssertEqual(phoneOwner.offer(on: .mac), ProductID.macProUpgrade)
        XCTAssertNil(phoneOwner.offer(on: .mobile))

        let both = Entitlements(owned: [ProductID.mobilePro, ProductID.macProUpgrade])
        XCTAssertTrue(both.isPro(on: .mac))
        XCTAssertNil(both.offer(on: .mac))
    }

    func testByteFormat() {
        XCTAssertEqual(ByteFormat.string(512), "512 bytes")
        XCTAssertEqual(ByteFormat.string(1_500), "1.5 KB")
        XCTAssertEqual(ByteFormat.string(240_000_000), "240 MB")
        XCTAssertEqual(ByteFormat.string(3_210_000_000), "3.2 GB")
    }
}
