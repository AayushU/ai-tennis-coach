import Foundation

// MARK: - Deterministic randomness

/// SplitMix64. Layouts must be reproducible from a seed so a page looks the same
/// on every device before the user edits it.
public struct SeededRandom: RandomNumberGenerator {
    private var state: UInt64

    public init(seed: UInt64) {
        state = seed
    }

    public init(seed string: String) {
        self.init(seed: StableHash.fnv1a(string))
    }

    public mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Uniform in `range`.
    public mutating func double(in range: ClosedRange<Double>) -> Double {
        let unit = Double(next() >> 11) / Double(1 << 53)
        return range.lowerBound + unit * (range.upperBound - range.lowerBound)
    }

    public mutating func int(in range: ClosedRange<Int>) -> Int {
        let span = UInt64(range.upperBound - range.lowerBound + 1)
        return range.lowerBound + Int(next() % span)
    }

    public mutating func pick<T>(_ items: [T]) -> T {
        items[int(in: 0...(items.count - 1))]
    }
}

public enum StableHash {
    /// `String.hashValue` is randomised per process, so it cannot seed anything
    /// that has to agree across devices.
    public static func fnv1a(_ string: String) -> UInt64 {
        var hash: UInt64 = 0xCBF2_9CE4_8422_2325
        for byte in string.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x0000_0100_0000_01B3
        }
        return hash
    }
}

// MARK: - Day keys

/// A calendar day in the user's own time zone, written `yyyy-MM-dd`.
/// Journal pages, quotas and suggestions are all keyed by it.
public enum DayKey {
    public static func make(from date: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    public static func date(from key: String, calendar: Calendar = .current) -> Date? {
        let pieces = key.split(separator: "-").compactMap { Int($0) }
        guard pieces.count == 3 else { return nil }
        var parts = DateComponents()
        parts.year = pieces[0]
        parts.month = pieces[1]
        parts.day = pieces[2]
        parts.hour = 12
        return calendar.date(from: parts)
    }

    public static func monthDay(of key: String) -> MonthDay? {
        let pieces = key.split(separator: "-").compactMap { Int($0) }
        guard pieces.count == 3 else { return nil }
        return MonthDay(month: pieces[1], day: pieces[2])
    }

    /// `yyyy-MM`, used to group pages into months.
    public static func monthKey(of key: String) -> String {
        String(key.prefix(7))
    }
}

public struct MonthDay: Codable, Hashable, Sendable {
    public var month: Int
    public var day: Int

    public init(month: Int, day: Int) {
        self.month = month
        self.day = day
    }
}

// MARK: - Byte counts

public enum ByteFormat {
    /// Decimal units, matching how Finder and Photos report sizes.
    public static func string(_ bytes: Int64) -> String {
        let units = ["bytes", "KB", "MB", "GB", "TB"]
        var value = Double(max(bytes, 0))
        var unit = 0
        while value >= 1000, unit < units.count - 1 {
            value /= 1000
            unit += 1
        }
        if unit == 0 {
            return "\(Int(value)) bytes"
        }
        let digits = value >= 100 ? 0 : 1
        return String(format: "%.\(digits)f %@", value, units[unit])
    }
}
