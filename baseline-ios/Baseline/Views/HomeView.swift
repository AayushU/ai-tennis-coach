import SwiftUI
import Charts
import BaselineKit

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var path: [Screen] = []
    /// True once the large rings have scrolled out of view; the compact bar then takes their place.
    @State private var ringsScrolledAway = false

    private let dashboard: [MetricKind] = [.hrv, .restingHR, .steps, .zones13Weekly, .zones45Weekly, .strengthWeekly, .vo2Max, .calories]

    var body: some View {
        NavigationStack(path: $path) {
            ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 12) {
                    DayPicker()
                    if model.settings.useDemoData {
                        Notice(symbol: "sparkles", text: "Demo data. Connect Apple Health or Google Health in Settings to see your own.", color: Theme.sleep)
                    }
                    if let error = model.syncError {
                        Notice(symbol: "exclamationmark.triangle.fill", text: error, color: Theme.orange)
                    }
                    if let day = model.selected {
                        rings(day)
                            .background(GeometryReader { geo in
                                Color.clear.preference(key: RingsBottomKey.self, value: geo.frame(in: .named("home")).maxY)
                            })
                        SectionHeader(title: "My Dashboard")
                            .id("dashboard")
                        ForEach(dashboard) { kind in
                            MetricRow(reading: model.reading(kind))
                        }
                        StressCard(day: day, previous: model.selectedIndex > 0 ? model.days[model.selectedIndex - 1] : nil,
                                   isToday: model.isViewingToday)
                            .id("stress")
                        StrainRecoveryCard(days: Array(model.days[max(0, model.selectedIndex - 6)...model.selectedIndex]), selectedID: day.id)
                        MetricRow(reading: model.reading(.sleepDebt))
                        MetricRow(reading: model.reading(.sleepEfficiency))
                    } else {
                        EmptyState()
                    }
                }
                .padding(.horizontal, Theme.gutter)
                .padding(.bottom, 24)
            }
            .coordinateSpace(name: "home")
            .onPreferenceChange(RingsBottomKey.self) { bottom in
                // Switch as soon as what is left of the large rings fits behind the bar.
                let away = bottom < 66
                if away != ringsScrolledAway { ringsScrolledAway = away }
            }
            .background(Theme.background)
            .refreshable { await model.refresh() }
            // Leave room for the compact bar, so the card scrolled to is not hidden beneath it.
            .scrollsToLaunchAnchor(proxy, model: model, at: UnitPoint(x: 0.5, y: 0.095))
            }
            .overlay(alignment: .top) {
                if ringsScrolledAway, let day = model.selected {
                    compactRings(day).transition(.opacity)
                }
            }
            .animation(.easeOut(duration: 0.18), value: ringsScrolledAway)
            .opaqueStatusBar()
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Screen.self) { screen in
                switch screen {
                case .recovery: RecoveryDetailView()
                case .sleep: SleepDetailView()
                case .strain: StrainDetailView()
                }
            }
        }
        .onAppear {
            if let screen = model.initialScreen {
                path = [screen]
                model.initialScreen = nil
            }
        }
    }

    /// The three scores as a slim bar that stays at the top while the dashboard scrolls underneath.
    private func compactRings(_ day: DayScores) -> some View {
        HStack(spacing: 0) {
            NavigationLink(value: Screen.sleep) {
                CompactRing(title: "Sleep", progress: (day.sleepPerformance ?? 0) / 100, color: Theme.sleep)
            }
            Spacer(minLength: 8)
            NavigationLink(value: Screen.recovery) {
                CompactRing(title: "Recovery", progress: (day.recovery ?? 0) / 100, color: Theme.recovery(day.recovery))
            }
            Spacer(minLength: 8)
            NavigationLink(value: Screen.strain) {
                CompactRing(title: "Strain", progress: day.strain / 21, color: Theme.strain)
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, Theme.gutter + 8)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .background(Theme.background)
    }

    private func rings(_ day: DayScores) -> some View {
        let strain = model.strainDisplay(day.strain)
        return HStack(alignment: .top, spacing: 14) {
            NavigationLink(value: Screen.sleep) {
                ScoreRing(title: "Sleep", value: day.sleepPerformance.map { Format.integer($0) } ?? "–",
                          unit: day.sleepPerformance == nil ? "" : "%",
                          progress: (day.sleepPerformance ?? 0) / 100, color: Theme.sleep)
            }
            NavigationLink(value: Screen.recovery) {
                ScoreRing(title: "Recovery", value: day.recovery.map { Format.integer($0) } ?? "–",
                          unit: day.recovery == nil ? "" : "%",
                          progress: (day.recovery ?? 0) / 100, color: Theme.recovery(day.recovery))
            }
            NavigationLink(value: Screen.strain) {
                ScoreRing(title: "Strain", value: strain.value, unit: strain.unit,
                          progress: day.strain / 21, color: Theme.strain)
            }
        }
        .buttonStyle(.plain)
        .padding(.vertical, 8)
    }
}

/// Where the bottom edge of the large rings sits inside the scroll view.
private struct RingsBottomKey: PreferenceKey {
    static let defaultValue: CGFloat = .infinity
    // Views that report nothing contribute the default, so keep the smallest value rather than the last one.
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = min(value, nextValue()) }
}

extension AppModel {
    /// Strain as the user chose to see it: 0–21, or a percentage of that scale.
    func strainDisplay(_ strain: Double) -> (value: String, unit: String) {
        settings.strainAsPercent ? (Format.integer(strain / 21 * 100), "%") : (Format.strain(strain), "")
    }
}

/// Steps back and forth through the days on record.
struct DayPicker: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack {
            Button { model.step(-1) } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
            }
            .disabled(model.selectedIndex <= 0)
            .accessibilityLabel("Previous day")
            Spacer()
            VStack(spacing: 2) {
                Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.textPrimary)
                if model.isSyncing {
                    Text("Syncing…").font(.system(size: 12)).foregroundStyle(Theme.textSecondary)
                } else if let lastSync = model.lastSync, model.isViewingToday {
                    Text("Updated \(lastSync.clockText)").font(.system(size: 12)).foregroundStyle(Theme.textTertiary)
                }
            }
            Spacer()
            Button { model.step(1) } label: {
                Image(systemName: "chevron.right").frame(width: 44, height: 44)
            }
            .disabled(model.isViewingToday || model.days.isEmpty)
            .accessibilityLabel("Next day")
        }
        .font(.system(size: 17, weight: .semibold))
        .tint(Theme.textPrimary)
    }

    private var title: String {
        guard let day = model.selected else { return "Today" }
        if model.isViewingToday { return "Today" }
        if model.selectedIndex == model.days.count - 2 { return "Yesterday" }
        return day.date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }
}

struct EmptyState: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(model.isSyncing || model.isLoading ? "Reading your data…" : "No data yet")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.textPrimary)
            if !model.isLoading {
                Text(model.hasRealSource
                     ? "Nothing has come through for the last few weeks. Open the Google Health app so your band syncs, check that it shares with Apple Health, then pull down to refresh."
                     : "Connect Apple Health or Google Health in Settings, or switch on demo data to look around.")
                    .font(.system(size: 15))
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .card(padding: 20)
        .padding(.top, 40)
    }
}

// MARK: - Stress

/// The stress level from last night's bedtime to now, on a 0–3 scale.
struct StressCard: View {
    var day: DayScores
    var previous: DayScores?
    var isToday: Bool

    /// Last night's pre-midnight stretch plus everything recorded today.
    private var points: [StressPoint] {
        guard let sleep = day.raw.sleep else { return day.stress }
        let evening = (previous?.stress ?? []).filter { $0.date >= sleep.start }
        return evening + day.stress
    }

    var body: some View {
        let points = self.points
        VStack(alignment: .leading, spacing: 14) {
            Text("Stress Monitor").eyebrow(Theme.textPrimary)
            if let latest = points.last {
                HStack(alignment: .firstTextBaseline) {
                    Text(isToday ? "Last updated \(latest.date.clockText)" : "Whole day")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.textSecondary)
                    Spacer()
                    let shown = isToday ? latest.level : (day.averageAwakeStress ?? latest.level)
                    Text(StressBand(shown).title)
                        .font(Theme.label(13)).tracking(1.4)
                        .foregroundStyle(Theme.stress(shown))
                    Text(Format.decimal(shown, places: 1))
                        .font(Theme.number(20))
                        .foregroundStyle(Theme.textPrimary)
                }
                chart(points)
            } else {
                Text("Stress needs heart-rate data, and none has arrived for this day.")
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.textSecondary)
            }
        }
        .card()
    }

    private func chart(_ points: [StressPoint]) -> some View {
        Chart {
            if let sleep = day.raw.sleep, let first = points.first {
                RectangleMark(xStart: .value("Asleep", max(sleep.start, first.date)), xEnd: .value("Awake", sleep.end),
                              yStart: .value("Low", 0.0), yEnd: .value("High", 3.0))
                    .foregroundStyle(Color.white.opacity(0.06))
                    .annotation(position: .top, alignment: .center, spacing: 2) {
                        Image(systemName: "moon.fill").font(.system(size: 11)).foregroundStyle(Theme.textSecondary)
                    }
            }
            ForEach(points, id: \.date) { point in
                LineMark(x: .value("Time", point.date), y: .value("Stress", point.level))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            }
            .foregroundStyle(LinearGradient(colors: [Theme.teal, Theme.teal, Theme.yellow, Theme.orange],
                                            startPoint: .bottom, endPoint: .top))
            .alignsMarkStylesWithPlotArea()
        }
        .chartYScale(domain: 0...3)
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, 1, 2, 3]) { value in
                AxisGridLine().foregroundStyle(Color.white.opacity(0.08))
                AxisValueLabel {
                    if let level = value.as(Double.self) {
                        Text(Format.decimal(level, places: 1)).foregroundStyle(Theme.textTertiary)
                    }
                }
            }
        }
        .chartXAxis {
            AxisMarks(preset: .aligned, values: .automatic(desiredCount: 4)) { _ in
                AxisValueLabel(format: .dateTime.hour().minute())
                    .foregroundStyle(Theme.textTertiary)
            }
        }
        .frame(height: 180)
        .padding(.top, 10)
        .accessibilityLabel("Stress level over time")
    }
}

// MARK: - Strain and recovery over the week

struct StrainRecoveryCard: View {
    var days: [DayScores]
    var selectedID: String

    private let ticks: [Double] = [0, 1.0 / 3, 2.0 / 3, 1]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Strain & Recovery").eyebrow(Theme.textPrimary)
                Spacer()
                legend("Strain", Theme.strain)
                legend("Recovery", Theme.green)
            }
            chart
        }
        .card()
    }

    private func legend(_ title: String, _ color: Color) -> some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(title).font(.system(size: 12)).foregroundStyle(Theme.textSecondary)
        }
    }

    /// Both series share one plot, each scaled to its own 0…1: strain against 21, recovery against 100 %.
    private var chart: some View {
        let labels = Dictionary(uniqueKeysWithValues: days.map { ($0.id, $0.date) })
        return Chart {
            ForEach(days) { day in
                // Each label goes on the outer side of its point, so the two never sit on top of each other.
                let recoveryOnTop = (day.recovery ?? 0) / 100 >= day.strain / 21 || !day.hasHeartRate
                if let recovery = day.recovery {
                    LineMark(x: .value("Day", day.id), y: .value("Recovery", recovery / 100), series: .value("Series", "Recovery"))
                        .foregroundStyle(Color.white.opacity(0.3))
                        .lineStyle(StrokeStyle(lineWidth: 2))
                    PointMark(x: .value("Day", day.id), y: .value("Recovery", recovery / 100))
                        .foregroundStyle(Theme.recovery(recovery))
                        .symbolSize(70)
                        .annotation(position: recoveryOnTop ? .top : .bottom, spacing: 4) {
                            Text(Format.percent(recovery))
                                .font(Theme.number(12))
                                .foregroundStyle(Theme.recovery(recovery))
                        }
                }
                if day.hasHeartRate {
                    LineMark(x: .value("Day", day.id), y: .value("Strain", day.strain / 21), series: .value("Series", "Strain"))
                        .foregroundStyle(Theme.strain.opacity(0.7))
                        .lineStyle(StrokeStyle(lineWidth: 2))
                    PointMark(x: .value("Day", day.id), y: .value("Strain", day.strain / 21))
                        .foregroundStyle(Theme.strain)
                        .symbolSize(70)
                        .annotation(position: recoveryOnTop ? .bottom : .top, spacing: 4) {
                            Text(Format.strain(day.strain))
                                .font(Theme.number(12))
                                .foregroundStyle(Theme.strain)
                        }
                }
            }
        }
        .chartXScale(domain: days.map(\.id))
        .chartYScale(domain: -0.12...1.15)
        .chartYAxis {
            AxisMarks(position: .leading, values: ticks) { value in
                AxisGridLine().foregroundStyle(Color.white.opacity(0.08))
                AxisValueLabel {
                    if let v = value.as(Double.self) {
                        Text(Format.integer(v * 21)).foregroundStyle(Theme.strain)
                    }
                }
            }
            AxisMarks(position: .trailing, values: ticks) { value in
                AxisValueLabel {
                    if let v = value.as(Double.self) {
                        Text(Format.percent(v * 100)).foregroundStyle(v > 0.6 ? Theme.green : (v > 0.3 ? Theme.yellow : Theme.red))
                    }
                }
            }
        }
        .chartXAxis {
            AxisMarks { value in
                AxisValueLabel {
                    if let id = value.as(String.self), let date = labels[id] {
                        VStack(spacing: 1) {
                            Text(date.formatted(.dateTime.weekday(.abbreviated)))
                            Text(date.formatted(.dateTime.day()))
                        }
                        .font(.system(size: 11, weight: id == selectedID ? .bold : .regular))
                        .foregroundStyle(id == selectedID ? Theme.textPrimary : Theme.textTertiary)
                    }
                }
            }
        }
        .frame(height: 250)
        .accessibilityLabel("Strain and recovery for the last seven days")
    }
}
