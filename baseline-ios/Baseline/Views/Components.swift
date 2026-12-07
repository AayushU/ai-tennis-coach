import SwiftUI
import BaselineKit

/// Circular gauge that starts at twelve o'clock.
struct Ring: View {
    var progress: Double
    var color: Color
    var lineWidth: CGFloat = 10

    var body: some View {
        ZStack {
            Circle().stroke(Theme.track, lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: max(0.004, min(progress, 1)))
                .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .padding(lineWidth / 2)
        .animation(.easeOut(duration: 0.6), value: progress)
    }
}

/// One of the three headline gauges on the home screen.
struct ScoreRing: View {
    var title: String
    var value: String
    var unit: String = ""
    var progress: Double
    var color: Color

    var body: some View {
        VStack(spacing: 10) {
            ZStack {
                Ring(progress: progress, color: color, lineWidth: 9)
                HStack(alignment: .firstTextBaseline, spacing: 1) {
                    Text(value).font(Theme.number(26))
                    if !unit.isEmpty { Text(unit).font(Theme.number(13, weight: .semibold)) }
                }
                .foregroundStyle(Theme.textPrimary)
                .minimumScaleFactor(0.6)
                .lineLimit(1)
                .padding(.horizontal, 14)
            }
            .aspectRatio(1, contentMode: .fit)
            Text(title).eyebrow(Theme.textPrimary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title) \(value)\(unit)")
    }
}

/// A score reduced to a small gauge and its name, for the bar that replaces the large rings on scroll.
struct CompactRing: View {
    var title: String
    var progress: Double
    var color: Color

    var body: some View {
        HStack(spacing: 8) {
            Ring(progress: progress, color: color, lineWidth: 3).frame(width: 26, height: 26)
            Text(title).font(Theme.label(12)).tracking(1.4).textCase(.uppercase).foregroundStyle(Theme.textPrimary)
        }
        .frame(minHeight: 32)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
    }
}

/// The large gauge at the top of a detail screen.
struct HeroRing: View {
    var value: String
    var unit: String
    var caption: String
    var progress: Double
    var color: Color

    var body: some View {
        ZStack {
            Ring(progress: progress, color: color, lineWidth: 16)
            VStack(spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Text(value).font(Theme.number(68))
                    Text(unit).font(Theme.number(26))
                }
                .foregroundStyle(Theme.textPrimary)
                Text(caption).eyebrow(Theme.textPrimary)
            }
        }
        .frame(width: 250, height: 250)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(caption) \(value)\(unit)")
    }
}

struct TrendArrow: View {
    var trend: Trend
    var sentiment: Sentiment

    var body: some View {
        Group {
            switch trend {
            case .up: Image(systemName: "arrowtriangle.up.fill")
            case .down: Image(systemName: "arrowtriangle.down.fill")
            case .flat: Image(systemName: "circle.fill").scaleEffect(0.7)
            }
        }
        .font(.system(size: 9))
        .foregroundStyle(Theme.sentiment(sentiment))
        .frame(width: 12)
        .accessibilityHidden(true)
    }
}

extension MetricKind {
    var symbol: String {
        switch self {
        case .hrv: return "waveform.path.ecg"
        case .restingHR: return "heart"
        case .respiratoryRate: return "lungs"
        case .steps: return "shoeprints.fill"
        case .zones13Weekly: return "heart.circle"
        case .zones45Weekly: return "bolt.heart"
        case .strengthWeekly: return "dumbbell"
        case .vo2Max: return "lungs.fill"
        case .calories: return "flame"
        case .sleepPerformance: return "moon"
        case .hoursOfSleep: return "bed.double"
        case .sleepDebt: return "moon.zzz"
        case .sleepEfficiency: return "chart.bar"
        case .sleepConsistency: return "calendar"
        case .spo2: return "drop"
        }
    }
}

/// A dashboard row: icon, name, today's value over what is typical, and a trend arrow.
struct MetricRow: View {
    var reading: MetricReading
    var inCard = true

    var body: some View {
        let row = HStack(spacing: 14) {
            Image(systemName: reading.kind.symbol)
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(Theme.textSecondary)
                .frame(width: 26)
            Text(reading.kind.title)
                .font(Theme.label(13))
                .tracking(1.2)
                .textCase(.uppercase)
                .foregroundStyle(Theme.textPrimary)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 1) {
                Text(reading.valueText)
                    .font(Theme.number(26))
                    .foregroundStyle(Theme.textPrimary)
                Text(reading.typicalText)
                    .font(Theme.number(13, weight: .semibold))
                    .foregroundStyle(Theme.textTertiary)
            }
            TrendArrow(trend: reading.trend, sentiment: reading.sentiment)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(reading.kind.title): \(reading.valueText), typically \(reading.typicalText)")

        if inCard {
            row.card(padding: 16)
        } else {
            row.padding(.vertical, 14)
        }
    }
}

/// Explains what the small figure and arrow on each row mean.
struct ComparisonLegend: View {
    var text = "vs. your last 30 days"

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrowtriangle.up.fill").foregroundStyle(Theme.green)
            Image(systemName: "arrowtriangle.down.fill").foregroundStyle(Theme.orange)
            Text("Today").foregroundStyle(Theme.textPrimary)
            Text(text).foregroundStyle(Theme.textSecondary)
        }
        .font(.system(size: 12, weight: .medium))
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

struct SectionHeader: View {
    var title: String

    var body: some View {
        Text(title)
            .font(.system(size: 22, weight: .semibold))
            .foregroundStyle(Theme.textPrimary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 8)
    }
}

/// A short note that appears when a number needs a caveat.
struct Notice: View {
    var symbol: String
    var text: String
    var color: Color = Theme.textSecondary

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(color)
            Text(text).foregroundStyle(Theme.textSecondary)
        }
        .font(.system(size: 13))
        .card(padding: 14)
    }
}

extension Date {
    /// "11:16 PM" in the user's locale.
    var clockText: String { formatted(date: .omitted, time: .shortened) }
}

extension View {
    /// Paints the strip behind the status bar, so scrolled content does not show through the clock.
    func opaqueStatusBar() -> some View {
        overlay(alignment: .top) {
            Theme.background.ignoresSafeArea(edges: .top).frame(height: 0)
        }
    }
}

extension View {
    /// Scrolls to the card named by the `--anchor=` launch argument once there is data on screen.
    func scrollsToLaunchAnchor(_ proxy: ScrollViewProxy, model: AppModel, at point: UnitPoint = .top) -> some View {
        task(id: model.days.count) {
            guard let anchor = model.initialAnchor, !model.days.isEmpty else { return }
            try? await Task.sleep(nanoseconds: 700_000_000)
            proxy.scrollTo(anchor, anchor: point)
        }
    }
}
