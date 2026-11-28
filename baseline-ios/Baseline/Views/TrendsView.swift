import SwiftUI
import Charts
import BaselineKit

/// One day's value for a trend chart; nil when nothing was recorded.
private struct TrendPoint: Identifiable {
    var day: DayScores
    var value: Double?
    var id: String { day.id }
}

/// The three scores and the two vitals behind recovery, over the last one or four weeks.
struct TrendsView: View {
    @Environment(AppModel.self) private var model
    @State private var span = 14

    private var days: [DayScores] { Array(model.days.suffix(span)) }

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                Text("Trends")
                    .font(.system(size: 28, weight: .bold))
                    .foregroundStyle(Theme.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 12)
                Picker("Range", selection: $span) {
                    Text("7 days").tag(7)
                    Text("14 days").tag(14)
                    Text("30 days").tag(30)
                }
                .pickerStyle(.segmented)

                if model.days.isEmpty {
                    EmptyState()
                } else {
                    bars("Recovery", unit: "%", top: 100, values: days.map { TrendPoint(day: $0, value: $0.recovery) }) { Theme.recovery($0) }
                    bars("Strain", unit: "", top: 21, values: days.map { TrendPoint(day: $0, value: $0.hasHeartRate ? $0.strain : nil) }) { _ in Theme.strain }
                    bars("Sleep Performance", unit: "%", top: 100, values: days.map { TrendPoint(day: $0, value: $0.sleepPerformance) }) { _ in Theme.sleep }
                    line("Heart Rate Variability", unit: "ms", color: Theme.green, values: days.map { TrendPoint(day: $0, value: $0.raw.hrv) },
                         baseline: days.last?.hrvBaseline.map { exp($0.mean) })
                    line("Resting Heart Rate", unit: "bpm", color: Theme.red, values: days.map { TrendPoint(day: $0, value: $0.raw.restingHR) },
                         baseline: days.last?.rhrBaseline?.mean)
                }
            }
            .padding(.horizontal, Theme.gutter)
            .padding(.bottom, 24)
        }
        .background(Theme.background)
        .opaqueStatusBar()
    }

    private func average(_ values: [TrendPoint]) -> Double? {
        let present = values.compactMap(\.value)
        return present.isEmpty ? nil : present.reduce(0, +) / Double(present.count)
    }

    private func header(_ title: String, _ average: Double?, unit: String, decimals: Int) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).eyebrow(Theme.textPrimary)
            Spacer()
            if let average {
                Text("avg").font(.system(size: 12)).foregroundStyle(Theme.textTertiary)
                Text(Format.decimal(average, places: decimals) + (unit == "%" ? "%" : (unit.isEmpty ? "" : " \(unit)")))
                    .font(Theme.number(17)).foregroundStyle(Theme.textPrimary)
            }
        }
    }

    private func bars(_ title: String, unit: String, top: Double, values: [TrendPoint], color: @escaping (Double) -> Color) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header(title, average(values), unit: unit, decimals: top == 21 ? 1 : 0)
            Chart(values) { point in
                if let value = point.value {
                    BarMark(x: .value("Day", point.day.date, unit: .day), y: .value(title, value), width: .ratio(0.62))
                        .foregroundStyle(color(value))
                        .cornerRadius(3)
                }
            }
            .chartYScale(domain: 0...top)
            .trendAxes()
            .frame(height: 140)
            .accessibilityLabel("\(title) by day")
        }
        .card()
    }

    private func line(_ title: String, unit: String, color: Color, values: [TrendPoint], baseline: Double?) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            header(title, average(values), unit: unit, decimals: 0)
            Chart {
                if let baseline {
                    RuleMark(y: .value("Baseline", baseline))
                        .foregroundStyle(Theme.textTertiary)
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                        .annotation(position: .top, alignment: .trailing) {
                            Text("baseline").font(.system(size: 10)).foregroundStyle(Theme.textTertiary)
                        }
                }
                ForEach(values) { point in
                    if let value = point.value {
                        LineMark(x: .value("Day", point.day.date, unit: .day), y: .value(title, value))
                            .interpolationMethod(.monotone)
                            .foregroundStyle(color)
                        PointMark(x: .value("Day", point.day.date, unit: .day), y: .value(title, value))
                            .symbolSize(span > 14 ? 14 : 30)
                            .foregroundStyle(color)
                    }
                }
            }
            .chartYScale(domain: .automatic(includesZero: false))
            .trendAxes()
            .frame(height: 140)
            .accessibilityLabel("\(title) by day")
        }
        .card()
    }
}

private extension View {
    func trendAxes() -> some View {
        self.chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { _ in
                AxisGridLine().foregroundStyle(Color.white.opacity(0.08))
                AxisValueLabel().foregroundStyle(Theme.textTertiary)
            }
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 5)) { _ in
                AxisValueLabel(format: .dateTime.month(.abbreviated).day()).foregroundStyle(Theme.textTertiary)
            }
        }
    }
}
