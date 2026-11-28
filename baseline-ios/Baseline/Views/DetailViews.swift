import SwiftUI
import Charts
import BaselineKit

/// Shared frame for the three score screens: dark background, back button, day in the title.
private struct DetailScaffold<Content: View>: View {
    @Environment(AppModel.self) private var model
    @ViewBuilder var content: (DayScores) -> Content

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 12) {
                    if let day = model.selected {
                        content(day)
                    } else {
                        EmptyState()
                    }
                }
                .padding(.horizontal, Theme.gutter)
                .padding(.bottom, 24)
            }
            .scrollsToLaunchAnchor(proxy, model: model)
        }
        .background(Theme.background)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.background, for: .navigationBar)
    }

    private var title: String {
        guard let day = model.selected, !model.isViewingToday else { return "Today" }
        return day.date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }
}

/// A group of metric rows inside one card, separated by hairlines.
private struct MetricGroup: View {
    var readings: [MetricReading]

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(readings.enumerated()), id: \.element.id) { index, reading in
                if index > 0 { Divider().overlay(Color.white.opacity(0.08)) }
                MetricRow(reading: reading, inCard: false)
            }
            ComparisonLegend().padding(.top, 8)
        }
        .card(padding: 16)
    }
}

// MARK: - Recovery

struct RecoveryDetailView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        DetailScaffold { day in
            HeroRing(value: day.recovery.map { Format.integer($0) } ?? "–", unit: day.recovery == nil ? "" : "%",
                     caption: "Recovery", progress: (day.recovery ?? 0) / 100, color: Theme.recovery(day.recovery))

            if day.recovery == nil {
                Notice(symbol: "moon.zzz", text: "Recovery needs last night's resting heart rate or HRV. Wear the band to sleep and sync it in the morning.")
            } else if day.recoveryIsEstimate {
                Notice(symbol: "exclamationmark.circle", text: "No HRV reading for this night, so this is an estimate from resting heart rate, breathing and sleep. Connect Google Health in Settings to bring in your Fitbit's HRV.", color: Theme.yellow)
            } else if day.isCalibrating {
                Notice(symbol: "gauge.with.dots.needle.33percent", text: "Still learning your baseline. Scores settle after about a week of nights.", color: Theme.sleep)
            }

            MetricGroup(readings: Dashboard.readings([.hrv, .restingHR, .respiratoryRate, .sleepPerformance],
                                                     days: model.days, index: model.selectedIndex))

            if let recovery = day.recovery {
                let target = ScoreEngine.strainTarget(recovery: recovery)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Today's strain target").eyebrow()
                    Text("\(Format.strain(target.lowerBound)) – \(Format.strain(target.upperBound))")
                        .font(Theme.number(28))
                        .foregroundStyle(Theme.strain)
                    Text(advice(RecoveryZone(recovery)))
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.textSecondary)
                }
                .card()
            }
            if let spo2 = day.raw.spo2 {
                extras(spo2: spo2, temperature: day.raw.skinTemperatureDeviation)
            }
        }
    }

    private func advice(_ zone: RecoveryZone) -> String {
        switch zone {
        case .green: return "Your body is primed. A hard session will land well today."
        case .yellow: return "You are holding steady. Moderate training is a good fit."
        case .red: return "Your body is asking for rest. Keep it light and get to bed on time."
        }
    }

    private func extras(spo2: Double, temperature: Double?) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Blood oxygen").eyebrow()
                Text(Format.integer(spo2 * 100) + "%").font(Theme.number(24)).foregroundStyle(Theme.textPrimary)
            }
            .card()
            if let temperature {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Skin temp").eyebrow()
                    Text((temperature >= 0 ? "+" : "−") + Format.decimal(abs(temperature), places: 1) + "°C")
                        .font(Theme.number(24)).foregroundStyle(Theme.textPrimary)
                }
                .card()
            }
        }
    }
}

// MARK: - Sleep

/// Poor / sufficient / optimal, drawn as three short bars with one lit.
private struct RatingBar: View {
    var level: Int   // 0 poor, 1 sufficient, 2 optimal

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3, id: \.self) { i in
                Capsule()
                    .fill(i == level ? color : Theme.track)
                    .frame(width: 22, height: 4)
            }
        }
        .accessibilityHidden(true)
    }

    private var color: Color {
        level == 2 ? Theme.green : (level == 1 ? Theme.textSecondary : Theme.orange)
    }
}

struct SleepDetailView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        DetailScaffold { day in
            HeroRing(value: day.sleepPerformance.map { Format.integer($0) } ?? "–", unit: day.sleepPerformance == nil ? "" : "%",
                     caption: "Sleep Performance", progress: (day.sleepPerformance ?? 0) / 100, color: Theme.sleep)

            if let sleep = day.raw.sleep {
                components(day)
                SectionHeader(title: model.isViewingToday ? "Last Night's Sleep" : "That Night's Sleep")
                MetricGroup(readings: Dashboard.readings([.hoursOfSleep, .sleepDebt], days: model.days, index: model.selectedIndex))
                hypnogram(sleep).id("stages")
                needCard(title: "Sleep needed for this night", need: day.sleepNeed)
            } else {
                Notice(symbol: "bed.double", text: "No sleep recorded for this night. Wear the band to bed, then open the Google Health app in the morning so it syncs.")
            }
            if model.isViewingToday, let tonight = model.tonightNeed {
                needCard(title: "Sleep needed tonight", need: tonight)
            }
        }
    }

    private func components(_ day: DayScores) -> some View {
        VStack(spacing: 0) {
            component("Hours vs. Needed", "clock", day.hoursVsNeeded, poorBelow: 0.7, optimalFrom: 0.85)
            Divider().overlay(Color.white.opacity(0.08))
            component("Sleep Consistency", "calendar", day.sleepConsistency, poorBelow: 0.6, optimalFrom: 0.8)
            Divider().overlay(Color.white.opacity(0.08))
            component("Sleep Efficiency", "chart.bar", day.sleepEfficiency, poorBelow: 0.7, optimalFrom: 0.85)
            Divider().overlay(Color.white.opacity(0.08))
            // For stress, less is better: under 10 % of the night is optimal, over 25 % is poor.
            component("High Sleep Stress", "waveform.path", day.sleepStress, poorBelow: 0.75, optimalFrom: 0.9, inverted: true)
            HStack(spacing: 14) {
                key("Poor", Theme.orange); key("Sufficient", Theme.textSecondary); key("Optimal", Theme.green)
                Spacer()
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(Color.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .padding(.top, 8)
        }
        .card()
    }

    private func component(_ title: String, _ symbol: String, _ value: Double?, poorBelow: Double, optimalFrom: Double, inverted: Bool = false) -> some View {
        let quality = value.map { inverted ? 1 - $0 : $0 }
        let level = quality.map { $0 >= optimalFrom ? 2 : ($0 >= poorBelow ? 1 : 0) }
        return HStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 16)).foregroundStyle(Theme.textSecondary).frame(width: 24)
            Text(title).font(Theme.label(13)).tracking(1.2).textCase(.uppercase).foregroundStyle(Theme.textPrimary)
                .lineLimit(1).minimumScaleFactor(0.75)
            Spacer(minLength: 6)
            if let level { RatingBar(level: level) }
            Text(Format.percent(value.map { $0 * 100 }))
                .font(Theme.number(22))
                .foregroundStyle(Theme.textPrimary)
                .frame(minWidth: 62, alignment: .trailing)
        }
        .padding(.vertical, 14)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title) \(Format.percent(value.map { $0 * 100 }))")
    }

    private func key(_ title: String, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Capsule().fill(color).frame(width: 14, height: 4)
            Text(title).font(.system(size: 12)).foregroundStyle(Theme.textSecondary)
        }
    }

    /// Sleep stages across the night, deepest at the bottom.
    private func hypnogram(_ sleep: SleepSession) -> some View {
        let rows: [SleepStage] = sleep.hasStages ? [.awake, .rem, .light, .deep] : [.awake, .asleep]
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("\(sleep.start.clockText) – \(sleep.end.clockText)").font(.system(size: 14)).foregroundStyle(Theme.textSecondary)
                Spacer()
                Text("In bed \(Format.hoursMinutes(sleep.inBed))").font(.system(size: 14)).foregroundStyle(Theme.textSecondary)
            }
            Chart(Array(sleep.segments.enumerated()), id: \.offset) { item in
                BarMark(xStart: .value("Start", item.element.start), xEnd: .value("End", item.element.end),
                        y: .value("Stage", item.element.stage.title), height: .ratio(0.7))
                    .foregroundStyle(Theme.stage(item.element.stage))
                    .cornerRadius(2)
            }
            .chartYScale(domain: rows.map(\.title))
            .chartYAxis {
                AxisMarks(position: .leading) { _ in
                    AxisValueLabel().foregroundStyle(Theme.textSecondary)
                }
            }
            .chartXAxis {
                AxisMarks(preset: .aligned, values: .automatic(desiredCount: 4)) { _ in
                    AxisGridLine().foregroundStyle(Color.white.opacity(0.08))
                    AxisValueLabel(format: .dateTime.hour()).foregroundStyle(Theme.textTertiary)
                }
            }
            .frame(height: 150)
            .accessibilityLabel("Sleep stages through the night")

            VStack(spacing: 8) {
                ForEach(rows, id: \.self) { stage in
                    let seconds = sleep.duration(of: stage)
                    HStack {
                        Circle().fill(Theme.stage(stage)).frame(width: 8, height: 8)
                        Text(stage.title).font(.system(size: 14)).foregroundStyle(Theme.textPrimary)
                        Spacer()
                        Text(Format.percent(sleep.inBed > 0 ? seconds / sleep.inBed * 100 : nil))
                            .font(.system(size: 13)).foregroundStyle(Theme.textTertiary)
                        Text(Format.hoursMinutes(seconds)).font(Theme.number(15)).foregroundStyle(Theme.textPrimary)
                            .frame(minWidth: 44, alignment: .trailing)
                    }
                }
            }
        }
        .card()
    }

    private func needCard(title: String, need: SleepNeed) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).eyebrow()
                Spacer()
                Text(Format.hoursMinutes(need.total)).font(Theme.number(24)).foregroundStyle(Theme.sleep)
            }
            line("Baseline", Format.hoursMinutes(need.baseline))
            line("Recent strain", "+" + Format.hoursMinutes(need.strain))
            line("Sleep debt", "+" + Format.hoursMinutes(need.debt))
            if need.napCredit > 0 { line("Naps", "−" + Format.hoursMinutes(need.napCredit)) }
        }
        .card()
    }

    private func line(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.system(size: 14)).foregroundStyle(Theme.textSecondary)
            Spacer()
            Text(value).font(Theme.number(15, weight: .semibold)).foregroundStyle(Theme.textPrimary)
        }
    }
}

// MARK: - Strain

struct StrainDetailView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        DetailScaffold { day in
            let display = model.strainDisplay(day.strain)
            HeroRing(value: display.value, unit: display.unit, caption: "Strain", progress: day.strain / 21, color: Theme.strain)

            if !day.hasHeartRate {
                Notice(symbol: "heart.slash", text: "Strain is built from heart rate, and none has arrived for this day yet.")
            } else {
                summary(day)
                heartRate(day)
                zones(day).id("zones")
            }
            if !day.raw.workouts.isEmpty {
                SectionHeader(title: "Activities")
                ForEach(day.raw.workouts) { workout in
                    activity(workout, strain: day.workoutStrain[workout.id])
                }
            }
            MetricGroup(readings: Dashboard.readings([.steps, .calories], days: model.days, index: model.selectedIndex))
        }
    }

    private func summary(_ day: DayScores) -> some View {
        let target = ScoreEngine.strainTarget(recovery: day.recovery)
        return HStack(spacing: 12) {
            stat("Target", "\(Format.integer(target.lowerBound))–\(Format.integer(target.upperBound))")
            stat("Avg HR", day.averageHeartRate.map { Format.integer($0) } ?? "–")
            stat("Max HR", day.maxHeartRateSeen.map { Format.integer($0) } ?? "–")
        }
    }

    private func stat(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).eyebrow()
            Text(value).font(Theme.number(22)).foregroundStyle(Theme.textPrimary).lineLimit(1).minimumScaleFactor(0.7)
        }
        .card(padding: 14)
    }

    private func heartRate(_ day: DayScores) -> some View {
        let points = Self.fiveMinuteMeans(day.raw.heartRate)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Heart Rate").eyebrow(Theme.textPrimary)
            Chart(points, id: \.date) { point in
                LineMark(x: .value("Time", point.date), y: .value("BPM", point.bpm))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 1.5))
                    .foregroundStyle(Theme.strain)
            }
            .chartYScale(domain: .automatic(includesZero: false))
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { _ in
                    AxisGridLine().foregroundStyle(Color.white.opacity(0.08))
                    AxisValueLabel().foregroundStyle(Theme.textTertiary)
                }
            }
            .chartXAxis {
                AxisMarks(preset: .aligned, values: .automatic(desiredCount: 4)) { _ in
                    AxisValueLabel(format: .dateTime.hour()).foregroundStyle(Theme.textTertiary)
                }
            }
            .frame(height: 170)
            .accessibilityLabel("Heart rate through the day")
        }
        .card()
    }

    /// Five-minute means keep the line readable and the chart light.
    private static func fiveMinuteMeans(_ samples: [HeartRatePoint]) -> [HeartRatePoint] {
        var sums: [Int: Double] = [:]
        var counts: [Int: Double] = [:]
        for sample in samples {
            let bucket = Int(sample.date.timeIntervalSinceReferenceDate / 300)
            sums[bucket, default: 0] += sample.bpm
            counts[bucket, default: 0] += 1
        }
        var points: [HeartRatePoint] = []
        for bucket in sums.keys.sorted() {
            let mean: Double = (sums[bucket] ?? 0) / max(counts[bucket] ?? 1, 1)
            points.append(HeartRatePoint(date: Date(timeIntervalSinceReferenceDate: Double(bucket) * 300), bpm: mean))
        }
        return points
    }

    private func zones(_ day: DayScores) -> some View {
        let resting = day.raw.restingHR ?? day.rhrBaseline?.mean ?? 60
        let bounds = ScoreEngine.zoneBounds(restingHR: resting, maxHR: max(model.effectiveMaxHeartRate, resting + 20))
        let longest = max(day.zoneSeconds[1...5].max() ?? 0, 1)
        let colors = [Theme.textTertiary, Theme.teal, Theme.green, Theme.yellow, Theme.orange, Theme.red]
        return VStack(alignment: .leading, spacing: 12) {
            Text("Heart Rate Zones").eyebrow(Theme.textPrimary)
            ForEach((1...5).reversed(), id: \.self) { zone in
                HStack(spacing: 10) {
                    Text("Z\(zone)").font(Theme.number(14)).foregroundStyle(colors[zone]).frame(width: 26, alignment: .leading)
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Theme.track)
                            Capsule().fill(colors[zone])
                                .frame(width: max(day.zoneSeconds[zone] > 0 ? 4 : 0, geo.size.width * day.zoneSeconds[zone] / longest))
                        }
                    }
                    .frame(height: 8)
                    Text(zone < 5 ? "\(Format.integer(bounds[zone - 1]))–\(Format.integer(bounds[zone] - 1))" : "\(Format.integer(bounds[4]))+")
                        .font(.system(size: 12)).foregroundStyle(Theme.textTertiary).frame(width: 62, alignment: .trailing)
                    Text(Format.hoursMinutes(day.zoneSeconds[zone])).font(Theme.number(14)).foregroundStyle(Theme.textPrimary)
                        .frame(width: 40, alignment: .trailing)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Zone \(zone): \(Format.hoursMinutesLong(day.zoneSeconds[zone]))")
            }
            Text("Zones are 50–100 % of your heart-rate reserve, in bpm.")
                .font(.system(size: 12)).foregroundStyle(Theme.textTertiary)
        }
        .card()
    }

    private func activity(_ workout: Workout, strain: Double?) -> some View {
        HStack(spacing: 14) {
            Image(systemName: workout.kind == .strength ? "dumbbell.fill" : (workout.kind == .cardio ? "figure.run" : "figure.mind.and.body"))
                .font(.system(size: 18)).foregroundStyle(Theme.strain).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(workout.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.textPrimary)
                Text("\(workout.start.clockText) · \(Format.hoursMinutesLong(workout.duration))" + (workout.energyKcal.map { " · \(Format.integer($0)) kcal" } ?? ""))
                    .font(.system(size: 13)).foregroundStyle(Theme.textSecondary)
            }
            Spacer()
            Text(Format.strain(strain ?? 0)).font(Theme.number(22)).foregroundStyle(Theme.strain)
        }
        .card()
    }
}
