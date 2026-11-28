import Foundation

/// What the app knows about one calendar day of photos.
public struct DaySummary: Equatable, Sendable {
    public var dayKey: String
    public var photoCount: Int
    public var favoriteCount: Int
    public var points: [GeoPoint]
    /// Content labels, when the library has been indexed. Optional signal only.
    public var labels: Set<String>

    public init(dayKey: String, photoCount: Int, favoriteCount: Int = 0, points: [GeoPoint] = [], labels: Set<String> = []) {
        self.dayKey = dayKey
        self.photoCount = photoCount
        self.favoriteCount = favoriteCount
        self.points = points
        self.labels = labels
    }

    /// Where most of the day was spent: centre of the busiest ~10 km cell.
    public var anchor: GeoPoint? {
        guard !points.isEmpty else { return nil }
        var cells: [GeoCell: [GeoPoint]] = [:]
        for point in points {
            cells[GeoCell(point, cellDegrees: 0.1), default: []].append(point)
        }
        guard let busiest = cells.max(by: { a, b in
            a.value.count != b.value.count ? a.value.count < b.value.count : (a.key.x, a.key.y) > (b.key.x, b.key.y)
        })?.value else { return nil }
        let n = Double(busiest.count)
        return GeoPoint(
            latitude: busiest.map(\.latitude).reduce(0, +) / n,
            longitude: busiest.map(\.longitude).reduce(0, +) / n
        )
    }
}

public enum SuggestionReason: String, Codable, Sendable {
    case birthday, newPlace, trip, bigDay

    /// Higher wins when a day qualifies for several reasons.
    var priority: Int {
        switch self {
        case .birthday: return 4
        case .newPlace: return 3
        case .trip: return 2
        case .bigDay: return 1
        }
    }

    public var headline: String {
        switch self {
        case .birthday: return "A birthday"
        case .newPlace: return "Somewhere new"
        case .trip: return "Away from home"
        case .bigDay: return "A big day"
        }
    }

    public var stickerName: String {
        switch self {
        case .birthday: return "cake"
        case .newPlace: return "pin"
        case .trip: return "plane"
        case .bigDay: return "star"
        }
    }
}

public struct DaySuggestion: Equatable, Identifiable, Sendable {
    public var dayKey: String
    public var reason: SuggestionReason
    public var photoCount: Int
    public var anchor: GeoPoint?
    public var distanceFromHomeKm: Double?

    public var id: String { dayKey }
}

public struct DayAnalyzer: Sendable {
    public var minimumPhotos = 4
    /// Beyond this from home, a day counts as travel.
    public var tripRadiusKm = 80.0
    /// A "new place" must be at least this far from home, so a new cafe down the
    /// road does not qualify.
    public var newPlaceMinimumKm = 25.0
    public var newPlaceCellDegrees = 0.25
    public var bigDayMultiplier = 3.0
    public var bigDayFloor = 15

    static let birthdayLabels: Set<String> = ["birthday_cake", "birthday", "candle", "cake", "balloon", "party"]

    public init() {}

    /// Home is the ~10 km cell that shows up on the most separate days.
    public func inferHome(from days: [DaySummary]) -> GeoPoint? {
        var tally: [GeoCell: (days: Int, lat: Double, lon: Double)] = [:]
        for day in days {
            guard let anchor = day.anchor else { continue }
            let cell = GeoCell(anchor, cellDegrees: 0.1)
            var entry = tally[cell] ?? (0, 0, 0)
            entry.days += 1
            entry.lat += anchor.latitude
            entry.lon += anchor.longitude
            tally[cell] = entry
        }
        guard let best = tally.max(by: { a, b in
            a.value.days != b.value.days ? a.value.days < b.value.days : (a.key.x, a.key.y) > (b.key.x, b.key.y)
        })?.value else { return nil }
        return GeoPoint(latitude: best.lat / Double(best.days), longitude: best.lon / Double(best.days))
    }

    /// Days worth turning into a page, newest first. Days that already have a page
    /// or that the user skipped are left out.
    public func suggestions(
        days: [DaySummary],
        birthdays: Set<MonthDay> = [],
        existingPages: Set<String> = [],
        skipped: Set<String> = [],
        home explicitHome: GeoPoint? = nil
    ) -> [DaySuggestion] {
        let ordered = days.sorted { $0.dayKey < $1.dayKey }
        let home = explicitHome ?? inferHome(from: ordered)
        let counts = ordered.map(\.photoCount).filter { $0 > 0 }.sorted()
        // Lower median, so one huge day in a small library does not set its own bar.
        let median = counts.isEmpty ? 0 : counts[(counts.count - 1) / 2]
        let bigDayThreshold = max(bigDayFloor, Int((Double(median) * bigDayMultiplier).rounded(.up)))

        var seenCells = Set<GeoCell>()
        if let home {
            seenCells.insert(GeoCell(home, cellDegrees: newPlaceCellDegrees))
        }

        var out: [DaySuggestion] = []
        for day in ordered {
            let anchor = day.anchor
            let cell = anchor.map { GeoCell($0, cellDegrees: newPlaceCellDegrees) }
            let distance = anchor.flatMap { a in home.map { $0.distanceKm(to: a) } }
            let isFirstVisit = cell.map { !seenCells.contains($0) } ?? false
            // Record every located day, qualifying or not, so "first visit" stays honest.
            if let cell { seenCells.insert(cell) }

            guard day.photoCount >= minimumPhotos else { continue }
            guard !existingPages.contains(day.dayKey), !skipped.contains(day.dayKey) else { continue }

            var reasons: [SuggestionReason] = []
            if let monthDay = DayKey.monthDay(of: day.dayKey), birthdays.contains(monthDay) {
                reasons.append(.birthday)
            } else if day.labels.intersection(Self.birthdayLabels).count >= 2 {
                reasons.append(.birthday)
            }
            if let distance {
                if isFirstVisit, distance >= newPlaceMinimumKm { reasons.append(.newPlace) }
                if distance >= tripRadiusKm { reasons.append(.trip) }
            }
            if day.photoCount >= bigDayThreshold { reasons.append(.bigDay) }

            guard let reason = reasons.max(by: { $0.priority < $1.priority }) else { continue }
            out.append(DaySuggestion(
                dayKey: day.dayKey,
                reason: reason,
                photoCount: day.photoCount,
                anchor: anchor,
                distanceFromHomeKm: distance
            ))
        }
        return out.reversed()
    }
}
