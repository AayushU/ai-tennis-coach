import Foundation

public struct GeoPoint: Codable, Hashable, Sendable {
    public var latitude: Double
    public var longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }

    public func distanceKm(to other: GeoPoint) -> Double {
        let radius = 6371.0088
        let lat1 = latitude * .pi / 180
        let lat2 = other.latitude * .pi / 180
        let dLat = lat2 - lat1
        let dLon = (other.longitude - longitude) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * radius * asin(min(1, a.squareRoot()))
    }
}

public struct GeoCell: Hashable, Sendable {
    public var x: Int
    public var y: Int

    public init(_ point: GeoPoint, cellDegrees: Double) {
        x = Int((point.longitude / cellDegrees).rounded(.down))
        y = Int((point.latitude / cellDegrees).rounded(.down))
    }
}

public struct GeoCluster: Identifiable, Equatable, Sendable {
    public var id: String
    public var center: GeoPoint
    public var memberIDs: [String]

    public var count: Int { memberIDs.count }
}

public enum GeoClusterer {
    /// Buckets points on a grid and reports each bucket at the mean of its members,
    /// so a pin sits where the photos actually are rather than at a grid corner.
    public static func cluster(_ points: [(id: String, point: GeoPoint)], cellDegrees: Double) -> [GeoCluster] {
        guard cellDegrees > 0 else { return [] }
        var buckets: [GeoCell: (lat: Double, lon: Double, ids: [String])] = [:]
        for entry in points {
            let cell = GeoCell(entry.point, cellDegrees: cellDegrees)
            var bucket = buckets[cell] ?? (0, 0, [])
            bucket.lat += entry.point.latitude
            bucket.lon += entry.point.longitude
            bucket.ids.append(entry.id)
            buckets[cell] = bucket
        }
        return buckets
            .map { cell, bucket in
                let n = Double(bucket.ids.count)
                return GeoCluster(
                    id: "\(cell.x):\(cell.y):\(cellDegrees)",
                    center: GeoPoint(latitude: bucket.lat / n, longitude: bucket.lon / n),
                    memberIDs: bucket.ids
                )
            }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.id < $1.id }
    }

    /// Cell size that keeps roughly `targetColumns` pins across the visible map.
    public static func cellDegrees(forLongitudeSpan span: Double, targetColumns: Double = 9) -> Double {
        let raw = max(span, 0.0005) / targetColumns
        // Snap to a ladder so small pans do not reshuffle every cluster.
        let ladder: [Double] = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40]
        return ladder.first { $0 >= raw } ?? 40
    }
}

/// Totals shown above the map.
public struct FootprintStats: Equatable, Sendable {
    public var locatedPhotos: Int
    /// Distinct places at roughly city scale.
    public var places: Int
    public var farthestKm: Double

    public static func compute(points: [GeoPoint], home: GeoPoint?) -> FootprintStats {
        let cells = Set(points.map { GeoCell($0, cellDegrees: 0.25) })
        let farthest = home.map { h in points.map { h.distanceKm(to: $0) }.max() ?? 0 } ?? 0
        return FootprintStats(locatedPhotos: points.count, places: cells.count, farthestKm: farthest)
    }
}
