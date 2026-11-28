import KeptCore
import SwiftUI

enum Palette {
    static let paper = Color(red: 0.965, green: 0.945, blue: 0.906)
    static let paperShade = Color(red: 0.925, green: 0.898, blue: 0.847)
    static let kraft = Color(red: 0.776, green: 0.659, blue: 0.518)
    static let ink = Color(red: 0.169, green: 0.165, blue: 0.157)
    static let sepia = Color(red: 0.478, green: 0.361, blue: 0.263)
    static let navy = Color(red: 0.184, green: 0.271, blue: 0.388)
    static let forest = Color(red: 0.247, green: 0.420, blue: 0.322)
    static let berry = Color(red: 0.651, green: 0.251, blue: 0.357)
    static let sand = Color(red: 0.890, green: 0.788, blue: 0.561)
    static let blush = Color(red: 0.910, green: 0.706, blue: 0.690)
    static let sage = Color(red: 0.561, green: 0.651, blue: 0.557)
    static let sky = Color(red: 0.553, green: 0.706, blue: 0.839)
    static let accent = Color(red: 0.784, green: 0.333, blue: 0.239)
    static let keep = Color(red: 0.247, green: 0.540, blue: 0.380)
    static let discard = Color(red: 0.800, green: 0.290, blue: 0.250)

    static func named(_ name: String) -> Color {
        switch name {
        case "ink": return ink
        case "sepia": return sepia
        case "navy": return navy
        case "forest": return forest
        case "berry": return berry
        case "sand": return sand
        case "blush": return blush
        case "sage": return sage
        case "sky": return sky
        case "white": return .white
        default: return ink
        }
    }
}

extension InkColor {
    var color: Color { Palette.named(rawValue) }
}

/// A square-ish thumbnail of a library asset, loaded on demand.
struct AssetThumbnail: View {
    let assetID: String
    var side: CGFloat = 160
    var fill = true

    @Environment(AppModel.self) private var model
    @State private var image: CGImage?

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary)
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .aspectRatio(contentMode: fill ? .fill : .fit)
            }
        }
        .task(id: assetID) {
            image = await model.library.thumbnail(id: assetID, longEdge: side * 2, fill: fill)
        }
    }
}

/// A grid cell with a selection badge, used wherever photos are picked or marked.
struct SelectableThumbnail: View {
    let assetID: String
    var side: CGFloat = 140
    var isMarked: Bool
    var markSymbol = "trash.circle.fill"
    var markColor = Palette.discard
    var caption: String?
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            AssetThumbnail(assetID: assetID, side: side)
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay {
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(isMarked ? markColor : .clear, lineWidth: 3)
                }
                .overlay(alignment: .topTrailing) {
                    if isMarked {
                        Image(systemName: markSymbol)
                            .font(.title2)
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, markColor)
                            .padding(6)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if let caption {
                        Text(caption)
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(.ultraThinMaterial, in: Capsule())
                            .padding(6)
                    }
                }
                .opacity(isMarked ? 0.78 : 1)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isMarked ? "Marked photo" : "Photo")
    }
}

struct StatTile: View {
    var value: String
    var label: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value).font(.title2.weight(.semibold)).monospacedDigit()
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
    }
}

/// Shown above anything the free tier limits.
struct QuotaBadge: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if !model.isPro {
            Button {
                model.isPaywallShown = true
            } label: {
                Label("\(model.quotaRemaining) left today", systemImage: "hourglass")
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Palette.sand.opacity(0.5), in: Capsule())
            }
            .buttonStyle(.plain)
            .help("Free sorting allowance for today. Pro removes the limit.")
        }
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    var tint = Palette.accent

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            .background(tint.opacity(configuration.isPressed ? 0.75 : 1), in: Capsule())
    }
}

extension View {
    /// Titles are inline on iPhone and iPad; the Mac has no such concept.
    func inlineTitle() -> some View {
        #if os(iOS)
        return navigationBarTitleDisplayMode(.inline)
        #else
        return self
        #endif
    }
}
