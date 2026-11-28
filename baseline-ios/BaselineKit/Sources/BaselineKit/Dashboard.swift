import Foundation

public enum Trend: String, Sendable {
    case up, down, flat
}

public enum Sentiment: String, Sendable {
    case good, bad, neutral
}

/// The rows a dashboard can show. Each knows how to read itself from scored days and how to print itself.
public enum MetricKind: String, CaseIterable, Sendable, Identifiable {
    case hrv, restingHR, respiratoryRate, steps, zones13Weekly, zones45Weekly, strengthWeekly, vo2Max, calories
    case sleepPerformance, hoursOfSleep, sleepDebt, sleepEfficiency, sleepConsistency, spo2

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .hrv: return "Heart Rate Variability"
        case .restingHR: return "Resting Heart Rate"
        case .respiratoryRate: return "Respiratory Rate"
        case .steps: return "Steps"
        case .zones13Weekly: return "HR Zones 1-3 (Weekly)"
        case .zones45Weekly: return "HR Zones 4-5 (Weekly)"
        case .strengthWeekly: return "Strength Activity Time"
        case .vo2Max: return "VO\u{2082} Max"
        case .calories: return "Calories"
        case .sleepPerformance: return "Sleep Performance"
        case .hoursOfSleep: return "Hours of Sleep"
        case .sleepDebt: return "Sleep Debt"
        case .sleepEfficiency: return "Sleep Efficiency"
        case .sleepConsistency: return "Sleep Consistency"
        case .spo2: return "Blood Oxygen"
        }
    }

    /// Summed over the trailing seven days rather than read off one day.
    public var isWeekly: Bool {
        self == .zones13Weekly || self == .zones45Weekly || self == .strengthWeekly
    }

    /// nil when neither direction is better (calories burned, say).
    var higherIsBetter: Bool? {
        switch self {
        case .hrv, .steps, .zones13Weekly, .zones45Weekly, .strengthWeekly, .vo2Max,
             .sleepPerformance, .hoursOfSleep, .sleepEfficiency, .sleepConsistency, .spo2:
            return true
        case .restingHR, .sleepDebt, .respiratoryRate:
            return false
        case .calories:
            return nil
        }
    }

    func value(_ d: DayScores) -> Double? {
        switch self {
        case .hrv: return d.raw.hrv
        case .restingHR: return d.raw.restingHR
        case .respiratoryRate: return d.raw.respiratoryRate
        case .steps: return d.raw.steps
        case .zones13Weekly: return d.hasHeartRate ? d.zoneTime(1...3) : nil
        case .zones45Weekly: return d.hasHeartRate ? d.zoneTime(4...5) : nil
        case .strengthWeekly: return d.strengthSeconds
        case .vo2Max: return d.raw.vo2Max
        case .calories: return d.raw.totalKcal
        case .sleepPerformance: return d.sleepPerformance
        case .hoursOfSleep: return d.raw.sleep?.asleep
        case .sleepDebt: return d.raw.sleep == nil ? nil : d.sleepDebt
        case .sleepEfficiency: return d.sleepEfficiency.map { $0 * 100 }
        case .sleepConsistency: return d.sleepConsistency.map { $0 * 100 }
        case .spo2: return d.raw.spo2.map { $0 * 100 }
        }
    }

    public func format(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        switch self {
        case .hrv, .restingHR, .vo2Max:
            return Format.integer(value)
        case .respiratoryRate:
            return Format.decimal(value, places: 1)
        case .steps, .calories:
            return Format.integer(value)
        case .zones13Weekly, .zones45Weekly, .strengthWeekly, .hoursOfSleep, .sleepDebt:
            return Format.hoursMinutes(value)
        case .sleepPerformance, .sleepEfficiency, .sleepConsistency, .spo2:
            return Format.integer(value) + "%"
        }
    }
}

public struct MetricReading: Sendable, Identifiable {
    public var kind: MetricKind
    public var value: Double?
    /// What is normal for this person: the 30-day mean, or the mean of the three prior weeks.
    public var typical: Double?

    public var id: String { kind.rawValue }
    public var valueText: String { kind.format(value) }
    public var typicalText: String { kind.format(typical) }

    public var trend: Trend {
        guard let value, let typical, valueText != typicalText else { return .flat }
        return value > typical ? .up : .down
    }

    public var sentiment: Sentiment {
        guard let better = kind.higherIsBetter, trend != .flat else { return .neutral }
        return (trend == .up) == better ? .good : .bad
    }
}

public enum Dashboard {
    public static let typicalWindow = 30

    /// `days` oldest → newest; `index` is the day being viewed.
    public static func reading(_ kind: MetricKind, days: [DayScores], index: Int) -> MetricReading {
        guard days.indices.contains(index) else { return MetricReading(kind: kind, value: nil, typical: nil) }
        if kind.isWeekly {
            let value = weekSum(kind, days: days, endingAt: index)
            let prior = (1...3).compactMap { weekSum(kind, days: days, endingAt: index - 7 * $0, requireFullWeek: true) }
            return MetricReading(kind: kind, value: value, typical: mean(prior))
        }
        var value = kind.value(days[index])
        if kind == .vo2Max, value == nil {
            // Fitness estimates arrive only every few days; show the latest one.
            value = days[...index].reversed().lazy.compactMap { kind.value($0) }.first
        }
        let history = days[max(0, index - typicalWindow)..<index].compactMap { kind.value($0) }
        return MetricReading(kind: kind, value: value, typical: mean(history))
    }

    public static func readings(_ kinds: [MetricKind], days: [DayScores], index: Int) -> [MetricReading] {
        kinds.map { reading($0, days: days, index: index) }
    }

    static func weekSum(_ kind: MetricKind, days: [DayScores], endingAt index: Int, requireFullWeek: Bool = false) -> Double? {
        guard index >= 0, index < days.count else { return nil }
        let start = index - 6
        if requireFullWeek && start < 0 { return nil }
        let values = days[max(0, start)...index].compactMap { kind.value($0) }
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +)
    }

    static func mean(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }
}

/// Small, locale-independent number formatting so the same strings come out on every platform.
public enum Format {
    public static func integer(_ value: Double) -> String {
        guard value.isFinite, abs(value) < 1e15 else { return "–" }
        let n = Int(value.rounded())
        let digits = String(abs(n))
        var out = ""
        for (i, ch) in digits.enumerated() {
            if i > 0 && (digits.count - i) % 3 == 0 { out.append(",") }
            out.append(ch)
        }
        return (n < 0 ? "-" : "") + out
    }

    public static func decimal(_ value: Double, places: Int) -> String {
        guard value.isFinite, abs(value) < 1e12 else { return "–" }
        let factor = pow(10, Double(places))
        let scaled = Int((abs(value) * factor).rounded())
        let whole = scaled / Int(factor)
        let frac = scaled % Int(factor)
        let fracText = String(frac)
        let padded = String(repeating: "0", count: max(0, places - fracText.count)) + fracText
        return (value < 0 && scaled != 0 ? "-" : "") + "\(whole)" + (places > 0 ? "." + padded : "")
    }

    /// Seconds as "h:mm".
    public static func hoursMinutes(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite else { return "–" }
        let total = Int((max(0, seconds) / 60).rounded())
        let m = total % 60
        return "\(total / 60):" + (m < 10 ? "0\(m)" : "\(m)")
    }

    /// Seconds as "7h 45m".
    public static func hoursMinutesLong(_ seconds: TimeInterval) -> String {
        guard seconds.isFinite else { return "–" }
        let total = Int((max(0, seconds) / 60).rounded())
        if total < 60 { return "\(total)m" }
        return "\(total / 60)h \(total % 60)m"
    }

    public static func strain(_ value: Double) -> String { decimal(value, places: 1) }
    public static func percent(_ value: Double?) -> String { value.map { integer($0) + "%" } ?? "–" }
}

public enum DayID {
    /// "yyyy-MM-dd" for the calendar day containing `date`.
    public static func string(for date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return string(year: c.year ?? 0, month: c.month ?? 0, day: c.day ?? 0)
    }

    public static func string(year: Int, month: Int, day: Int) -> String {
        func pad(_ n: Int, _ width: Int) -> String {
            let s = String(n)
            return String(repeating: "0", count: max(0, width - s.count)) + s
        }
        return "\(pad(year, 4))-\(pad(month, 2))-\(pad(day, 2))"
    }

    public static func date(for id: String, calendar: Calendar) -> Date? {
        let parts = id.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
}
