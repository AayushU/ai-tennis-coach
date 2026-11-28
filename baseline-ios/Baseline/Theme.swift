import SwiftUI
import BaselineKit

/// Colours, type and spacing shared by every screen. The app is dark-only.
enum Theme {
    static let background = Color(red: 0.043, green: 0.055, blue: 0.075)
    static let card = Color(red: 0.094, green: 0.114, blue: 0.145)
    static let cardRaised = Color(red: 0.13, green: 0.155, blue: 0.195)
    static let track = Color.white.opacity(0.09)
    static let textPrimary = Color.white
    static let textSecondary = Color(red: 0.62, green: 0.66, blue: 0.72)
    static let textTertiary = Color(red: 0.42, green: 0.46, blue: 0.52)

    static let green = Color(red: 0.30, green: 0.86, blue: 0.47)
    static let yellow = Color(red: 0.98, green: 0.80, blue: 0.27)
    static let red = Color(red: 0.96, green: 0.36, blue: 0.34)
    static let orange = Color(red: 0.98, green: 0.62, blue: 0.24)
    static let strain = Color(red: 0.25, green: 0.62, blue: 1.0)
    static let sleep = Color(red: 0.60, green: 0.68, blue: 1.0)
    static let teal = Color(red: 0.36, green: 0.84, blue: 0.80)

    static let cardRadius: CGFloat = 18
    static let gutter: CGFloat = 16

    static func recovery(_ value: Double?) -> Color {
        guard let value else { return textTertiary }
        switch RecoveryZone(value) {
        case .green: return green
        case .yellow: return yellow
        case .red: return red
        }
    }

    static func stress(_ level: Double) -> Color {
        switch StressBand(level) {
        case .low: return teal
        case .medium: return yellow
        case .high: return orange
        }
    }

    static func sentiment(_ sentiment: Sentiment) -> Color {
        switch sentiment {
        case .good: return green
        case .bad: return orange
        case .neutral: return textTertiary
        }
    }

    static func stage(_ stage: SleepStage) -> Color {
        switch stage {
        case .awake: return Color(red: 0.85, green: 0.87, blue: 0.92)
        case .rem: return Color(red: 0.72, green: 0.56, blue: 1.0)
        case .light, .asleep: return sleep
        case .deep: return Color(red: 0.33, green: 0.42, blue: 0.95)
        }
    }

    /// Big rounded numerals for scores and readings.
    static func number(_ size: CGFloat, weight: Font.Weight = .bold) -> Font {
        .system(size: size, weight: weight, design: .rounded)
    }

    /// Small, spaced, upper-case labels.
    static func label(_ size: CGFloat = 12) -> Font {
        .system(size: size, weight: .semibold)
    }
}

extension View {
    /// Standard card surface.
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }

    /// Upper-case section label with wide tracking.
    func eyebrow(_ color: Color = Theme.textSecondary) -> some View {
        self.font(Theme.label())
            .tracking(1.4)
            .textCase(.uppercase)
            .foregroundStyle(color)
    }
}
