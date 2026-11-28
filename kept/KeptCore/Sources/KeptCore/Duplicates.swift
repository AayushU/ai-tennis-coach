import Foundation

public struct DuplicateCandidate: Equatable, Sendable {
    public var id: String
    public var hash: UInt64
    public var creationDate: Date?
    public var pixelWidth: Int
    public var pixelHeight: Int
    public var fileSize: Int64
    public var isFavorite: Bool
    public var isEdited: Bool

    public init(
        id: String,
        hash: UInt64,
        creationDate: Date? = nil,
        pixelWidth: Int,
        pixelHeight: Int,
        fileSize: Int64 = 0,
        isFavorite: Bool = false,
        isEdited: Bool = false
    ) {
        self.id = id
        self.hash = hash
        self.creationDate = creationDate
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.fileSize = fileSize
        self.isFavorite = isFavorite
        self.isEdited = isEdited
    }

    var pixelCount: Int { pixelWidth * pixelHeight }

    var aspectRatio: Double {
        guard pixelHeight > 0 else { return 1 }
        return Double(pixelWidth) / Double(pixelHeight)
    }
}

public struct DuplicateGroup: Equatable, Identifiable, Sendable {
    /// Best copy first.
    public var ids: [String]

    public init(ids: [String]) {
        self.ids = ids
    }

    public var id: String { ids[0] }
    /// The copy we suggest keeping. The rest are pre-selected for removal, and
    /// the user can change that before anything is deleted.
    public var keepID: String { ids[0] }
    public var extraIDs: [String] { Array(ids.dropFirst()) }
}

public enum DuplicateGrouper {
    /// Finds exact and near duplicates across the whole library.
    ///
    /// Comparing every pair is quadratic, which is hopeless at 30,000 photos. If two
    /// 64-bit hashes differ in at most `maxDistance` bits and the hash is cut into
    /// `maxDistance + 1` bands, at least one band is identical in both. So we only
    /// compare hashes that share a band, and still miss nothing.
    public static func group(_ items: [DuplicateCandidate], maxDistance: Int = 3) -> [DuplicateGroup] {
        precondition((0...15).contains(maxDistance), "maxDistance must be 0...15")
        guard items.count > 1 else { return [] }

        var forest = UnionFind(count: items.count)

        // Items sharing a hash exactly.
        var byHash: [UInt64: [Int]] = [:]
        for (index, item) in items.enumerated() {
            byHash[item.hash, default: []].append(index)
        }
        for indices in byHash.values where indices.count > 1 {
            for other in indices.dropFirst() where compatible(items[indices[0]], items[other], distance: 0) {
                forest.union(indices[0], other)
            }
            // The first item may be the odd one out; link the rest among themselves.
            if indices.count > 2 {
                for i in 1..<(indices.count - 1) where compatible(items[indices[i]], items[indices[i + 1]], distance: 0) {
                    forest.union(indices[i], indices[i + 1])
                }
            }
        }

        if maxDistance > 0 {
            let uniqueHashes = Array(byHash.keys)
            let bands = bandRanges(count: maxDistance + 1)
            for (bandIndex, band) in bands.enumerated() {
                var buckets: [UInt64: [UInt64]] = [:]
                for hash in uniqueHashes {
                    let key = (hash >> UInt64(band.shift)) & band.mask
                    buckets[key, default: []].append(hash)
                }
                for bucket in buckets.values where bucket.count > 1 {
                    for i in 0..<(bucket.count - 1) {
                        for j in (i + 1)..<bucket.count {
                            let distance = PerceptualHash.distance(bucket[i], bucket[j])
                            guard distance > 0, distance <= maxDistance else { continue }
                            // Each pair is examined once: in the first band where they agree.
                            guard firstSharedBand(bucket[i], bucket[j], bands: bands) == bandIndex else { continue }
                            linkAcross(byHash[bucket[i]]!, byHash[bucket[j]]!, items: items, distance: distance, forest: &forest)
                        }
                    }
                }
            }
        }

        var members: [Int: [Int]] = [:]
        for index in items.indices {
            members[forest.find(index), default: []].append(index)
        }

        let groups = members.values
            .filter { $0.count > 1 }
            .map { indices in
                DuplicateGroup(ids: indices.map { items[$0] }.sorted(by: isBetter).map(\.id))
            }
        // Stable order for the UI: newest group first is not knowable here, so sort by id.
        return groups.sorted { $0.id < $1.id }
    }

    /// Ordering used to choose which copy to keep.
    static func isBetter(_ a: DuplicateCandidate, _ b: DuplicateCandidate) -> Bool {
        if a.isFavorite != b.isFavorite { return a.isFavorite }
        if a.isEdited != b.isEdited { return a.isEdited }
        if a.pixelCount != b.pixelCount { return a.pixelCount > b.pixelCount }
        if a.fileSize != b.fileSize { return a.fileSize > b.fileSize }
        switch (a.creationDate, b.creationDate) {
        case let (x?, y?) where x != y: return x < y
        default: return a.id < b.id
        }
    }

    private static func compatible(_ a: DuplicateCandidate, _ b: DuplicateCandidate, distance: Int) -> Bool {
        // A crop or a different shot has a different shape.
        let ratio = a.aspectRatio / b.aspectRatio
        guard ratio > 0.97, ratio < 1.03 else { return false }
        if PerceptualHash.isLowEntropy(a.hash) || PerceptualHash.isLowEntropy(b.hash) {
            // Flat images all look alike to the hash. Only trust byte-identical evidence.
            return distance == 0
                && a.pixelWidth == b.pixelWidth
                && a.pixelHeight == b.pixelHeight
                && a.fileSize == b.fileSize
                && a.fileSize > 0
        }
        return true
    }

    private static func linkAcross(
        _ left: [Int],
        _ right: [Int],
        items: [DuplicateCandidate],
        distance: Int,
        forest: inout UnionFind
    ) {
        for l in left {
            for r in right where compatible(items[l], items[r], distance: distance) {
                forest.union(l, r)
            }
        }
    }

    struct Band {
        var shift: Int
        var mask: UInt64
    }

    static func bandRanges(count: Int) -> [Band] {
        var bands: [Band] = []
        var start = 0
        for index in 0..<count {
            let end = (index + 1) * 64 / count
            let width = end - start
            let mask: UInt64 = width >= 64 ? .max : ((1 << UInt64(width)) - 1)
            bands.append(Band(shift: start, mask: mask))
            start = end
        }
        return bands
    }

    private static func firstSharedBand(_ a: UInt64, _ b: UInt64, bands: [Band]) -> Int? {
        let diff = a ^ b
        return bands.firstIndex { (diff >> UInt64($0.shift)) & $0.mask == 0 }
    }
}

struct UnionFind {
    private var parent: [Int]
    private var rank: [Int]

    init(count: Int) {
        parent = Array(0..<count)
        rank = Array(repeating: 0, count: count)
    }

    mutating func find(_ x: Int) -> Int {
        var root = x
        while parent[root] != root { root = parent[root] }
        var node = x
        while parent[node] != root {
            let next = parent[node]
            parent[node] = root
            node = next
        }
        return root
    }

    mutating func union(_ a: Int, _ b: Int) {
        let ra = find(a)
        let rb = find(b)
        guard ra != rb else { return }
        if rank[ra] < rank[rb] {
            parent[ra] = rb
        } else if rank[ra] > rank[rb] {
            parent[rb] = ra
        } else {
            parent[rb] = ra
            rank[ra] += 1
        }
    }
}
