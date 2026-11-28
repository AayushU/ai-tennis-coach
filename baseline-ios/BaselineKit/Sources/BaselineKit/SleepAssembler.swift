import Foundation

/// Turns loose sleep segments, possibly recorded by several apps at once, into one night and its naps per day.
public enum SleepAssembler {
    public struct Nights: Sendable, Equatable {
        public var main: SleepSession?
        public var naps: [SleepSession]
    }

    /// Segments further apart than this belong to different sleeps.
    static let sessionGap: TimeInterval = 3600
    /// The shortest stretch worth recording at all.
    static let minimumSleep: TimeInterval = 15 * 60
    /// Anything shorter than this is a nap, even if it is the only sleep on record.
    static let minimumNight: TimeInterval = 3 * 3600

    /// - Parameter segmentsBySource: every segment each source recorded, in any order.
    /// - Returns: for each local day ("yyyy-MM-dd"), the sleeps that ended on it. When several sources cover the
    ///   same day, the one with stages (then the most sleep) is used on its own, so nothing is counted twice.
    public static func nights(segmentsBySource: [String: [SleepSegment]], calendar: Calendar) -> [String: Nights] {
        var perDay: [String: [String: [SleepSession]]] = [:]   // day → source → sessions
        for (source, segments) in segmentsBySource {
            for session in sessions(from: segments) {
                perDay[DayID.string(for: session.end, calendar: calendar), default: [:]][source, default: []].append(session)
            }
        }

        var out: [String: Nights] = [:]
        for (day, sources) in perDay {
            func quality(_ sessions: [SleepSession]) -> (Int, TimeInterval) {
                (sessions.contains(where: \.hasStages) ? 1 : 0, sessions.map(\.asleep).reduce(0, +))
            }
            // Ties break on the source name so the choice is stable from one sync to the next.
            let ranked = sources.sorted { a, b in
                let (qa, qb) = (quality(a.value), quality(b.value))
                return qa != qb ? qa > qb : a.key < b.key
            }
            guard let best = ranked.first?.value else { continue }
            let longest = best.max { $0.asleep < $1.asleep }
            let main = longest.flatMap { $0.asleep >= minimumNight ? $0 : nil }
            out[day] = Nights(main: main, naps: best.filter { $0 != main }.sorted { $0.start < $1.start })
        }
        return out
    }

    /// Splits one source's segments into separate sleeps and trims awake time off both ends.
    static func sessions(from segments: [SleepSegment]) -> [SleepSession] {
        var out: [SleepSession] = []
        var current: [SleepSegment] = []
        var lastEnd: Date?

        func flush() {
            var trimmed = current
            while let first = trimmed.first, first.stage == .awake { trimmed.removeFirst() }
            while let last = trimmed.last, last.stage == .awake { trimmed.removeLast() }
            current = []
            guard !trimmed.isEmpty else { return }
            let session = SleepSession(segments: trimmed)
            if session.asleep >= minimumSleep { out.append(session) }
        }

        for segment in segments.sorted(by: { $0.start < $1.start }) where segment.end > segment.start {
            if let lastEnd, segment.start.timeIntervalSince(lastEnd) > sessionGap { flush() }
            current.append(segment)
            lastEnd = max(lastEnd ?? segment.end, segment.end)
        }
        flush()
        return out
    }
}
