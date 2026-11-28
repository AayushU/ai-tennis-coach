import KeptCore
import SwiftUI

// MARK: - Paper

struct PaperBackground: View {
    let style: PaperStyle

    var body: some View {
        Canvas { context, size in
            let unit = size.width / PageCanvas.width
            let whole = Path(CGRect(origin: .zero, size: size))
            context.fill(whole, with: .color(style == .kraft ? Palette.kraft : Palette.paper))

            switch style {
            case .cream:
                break
            case .lined:
                var lines = Path()
                var y = 300.0
                while y < PageCanvas.height - 40 {
                    lines.move(to: CGPoint(x: 0, y: y * unit))
                    lines.addLine(to: CGPoint(x: size.width, y: y * unit))
                    y += 58
                }
                context.stroke(lines, with: .color(Palette.sky.opacity(0.45)), lineWidth: max(1, 1.5 * unit))
                var margin = Path()
                margin.move(to: CGPoint(x: 96 * unit, y: 0))
                margin.addLine(to: CGPoint(x: 96 * unit, y: size.height))
                context.stroke(margin, with: .color(Palette.blush.opacity(0.7)), lineWidth: max(1, 1.5 * unit))
            case .dotted:
                var dots = Path()
                let radius = max(0.8, 2.6 * unit)
                var y = 50.0
                while y < PageCanvas.height {
                    var x = 50.0
                    while x < PageCanvas.width {
                        dots.addEllipse(in: CGRect(x: x * unit - radius, y: y * unit - radius, width: radius * 2, height: radius * 2))
                        x += 50
                    }
                    y += 50
                }
                context.fill(dots, with: .color(Palette.sepia.opacity(0.28)))
            case .grid:
                var grid = Path()
                var x = 50.0
                while x < PageCanvas.width {
                    grid.move(to: CGPoint(x: x * unit, y: 0))
                    grid.addLine(to: CGPoint(x: x * unit, y: size.height))
                    x += 50
                }
                var y = 50.0
                while y < PageCanvas.height {
                    grid.move(to: CGPoint(x: 0, y: y * unit))
                    grid.addLine(to: CGPoint(x: size.width, y: y * unit))
                    y += 50
                }
                context.stroke(grid, with: .color(Palette.sage.opacity(0.35)), lineWidth: max(0.5, unit))
            case .kraft:
                // Fibres, placed the same way every time.
                var rng = SeededRandom(seed: 11)
                var flecks = Path()
                for _ in 0..<260 {
                    let x = rng.double(in: 0...PageCanvas.width) * unit
                    let y = rng.double(in: 0...PageCanvas.height) * unit
                    let length = rng.double(in: 4...16) * unit
                    flecks.move(to: CGPoint(x: x, y: y))
                    flecks.addLine(to: CGPoint(x: x + length, y: y + rng.double(in: -2...2) * unit))
                }
                context.stroke(flecks, with: .color(Palette.sepia.opacity(0.22)), lineWidth: max(0.5, unit))
            }
        }
    }
}

// MARK: - Tape

struct TapeShape: Shape {
    func path(in rect: CGRect) -> Path {
        let teeth = 5
        let depth = min(rect.width * 0.03, rect.height * 0.22)
        let step = rect.height / CGFloat(teeth)
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + depth, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - depth, y: rect.minY))
        for tooth in 0..<teeth {
            let y = rect.minY + CGFloat(tooth) * step
            path.addLine(to: CGPoint(x: rect.maxX, y: y + step / 2))
            path.addLine(to: CGPoint(x: rect.maxX - depth, y: y + step))
        }
        path.addLine(to: CGPoint(x: rect.minX + depth, y: rect.maxY))
        for tooth in (0..<teeth).reversed() {
            let y = rect.minY + CGFloat(tooth) * step
            path.addLine(to: CGPoint(x: rect.minX, y: y + step / 2))
            path.addLine(to: CGPoint(x: rect.minX + depth, y: y))
        }
        path.closeSubpath()
        return path
    }
}

struct TapeView: View {
    let style: TapeStyle

    private var base: Color {
        switch style {
        case .sand, .stripes: return Palette.sand
        case .blush, .dots: return Palette.blush
        case .sage, .checks: return Palette.sage
        case .sky: return Palette.sky
        }
    }

    var body: some View {
        Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(base))
            let mark = Color.white.opacity(0.55)
            switch style {
            case .sand, .blush, .sage, .sky:
                break
            case .stripes:
                var stripes = Path()
                let gap = size.height * 0.45
                var x = -size.height
                while x < size.width {
                    stripes.move(to: CGPoint(x: x, y: size.height))
                    stripes.addLine(to: CGPoint(x: x + size.height, y: 0))
                    x += gap
                }
                context.stroke(stripes, with: .color(mark), lineWidth: gap * 0.38)
            case .dots:
                var dots = Path()
                let radius = size.height * 0.11
                let gap = size.height * 0.42
                var row = 0
                var y = gap / 2
                while y < size.height {
                    var x = row.isMultiple(of: 2) ? gap / 2 : gap
                    while x < size.width {
                        dots.addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
                        x += gap
                    }
                    y += gap
                    row += 1
                }
                context.fill(dots, with: .color(mark))
            case .checks:
                var lines = Path()
                let gap = size.height / 3
                var x = gap
                while x < size.width {
                    lines.move(to: CGPoint(x: x, y: 0))
                    lines.addLine(to: CGPoint(x: x, y: size.height))
                    x += gap
                }
                var y = gap
                while y < size.height {
                    lines.move(to: CGPoint(x: 0, y: y))
                    lines.addLine(to: CGPoint(x: size.width, y: y))
                    y += gap
                }
                context.stroke(lines, with: .color(mark), lineWidth: max(1, size.height * 0.05))
            }
        }
        .clipShape(TapeShape())
        .opacity(0.84)
    }
}

// MARK: - Stickers

struct ScallopShape: Shape {
    var bumps = 12

    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        let outer = min(rect.width, rect.height) / 2
        var path = Path()
        let steps = bumps * 16
        for step in 0...steps {
            let angle = Double(step) / Double(steps) * 2 * .pi
            let radius = outer * (0.93 + 0.07 * cos(angle * Double(bumps)))
            let point = CGPoint(x: center.x + radius * cos(angle), y: center.y + radius * sin(angle))
            if step == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }
}

struct TicketShape: Shape {
    func path(in rect: CGRect) -> Path {
        let body = rect.insetBy(dx: 0, dy: rect.height * 0.16)
        let notch = body.height * 0.16
        var path = Path()
        path.move(to: CGPoint(x: body.minX, y: body.minY))
        path.addLine(to: CGPoint(x: body.maxX, y: body.minY))
        path.addLine(to: CGPoint(x: body.maxX, y: body.midY - notch))
        path.addArc(center: CGPoint(x: body.maxX, y: body.midY), radius: notch, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: true)
        path.addLine(to: CGPoint(x: body.maxX, y: body.maxY))
        path.addLine(to: CGPoint(x: body.minX, y: body.maxY))
        path.addLine(to: CGPoint(x: body.minX, y: body.midY + notch))
        path.addArc(center: CGPoint(x: body.minX, y: body.midY), radius: notch, startAngle: .degrees(90), endAngle: .degrees(-90), clockwise: true)
        path.closeSubpath()
        return path
    }
}

struct StickerBadge: Shape {
    let shape: StickerDefinition.Shape

    func path(in rect: CGRect) -> Path {
        switch shape {
        case .circle: return Circle().path(in: rect)
        case .scallop: return ScallopShape().path(in: rect)
        case .tag: return RoundedRectangle(cornerRadius: rect.width * 0.24).path(in: rect.insetBy(dx: rect.width * 0.04, dy: rect.height * 0.04))
        case .ticket: return TicketShape().path(in: rect)
        }
    }
}

struct StickerView: View {
    let name: String

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            let definition = StickerCatalog.definition(named: name) ?? StickerCatalog.all[0]
            let tint = Palette.named(definition.tint)
            let isPale = ["sand", "blush", "sky", "sage"].contains(definition.tint)
            ZStack {
                // The white rim is what makes it read as a sticker.
                StickerBadge(shape: definition.shape).fill(.white)
                StickerBadge(shape: definition.shape).fill(tint).padding(side * 0.055)
                Image(systemName: definition.symbol)
                    .font(.system(size: side * 0.4, weight: .semibold))
                    .foregroundStyle(isPale ? Palette.ink.opacity(0.82) : .white)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .shadow(color: .black.opacity(0.18), radius: side * 0.03, y: side * 0.02)
        }
    }
}

// MARK: - Text

extension TextFace {
    func font(size: CGFloat) -> Font {
        switch self {
        case .hand: return .custom("Noteworthy-Light", fixedSize: size)
        case .serif: return .system(size: size, design: .serif)
        case .typewriter: return .custom("American Typewriter", fixedSize: size)
        case .rounded: return .system(size: size, weight: .medium, design: .rounded)
        }
    }
}

struct PageTextView: View {
    let content: TextContent
    let unit: CGFloat
    var showsPlaceholder = true

    var body: some View {
        let isEmpty = content.string.isEmpty
        Text(isEmpty ? (showsPlaceholder ? content.placeholder ?? "" : "") : content.string)
            .font(content.face.font(size: max(4, content.size * unit)))
            .foregroundStyle(content.color.color.opacity(isEmpty ? 0.35 : 1))
            .multilineTextAlignment(content.isCentered ? .center : .leading)
            .lineSpacing(content.size * unit * 0.12)
            .minimumScaleFactor(0.4)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: content.isCentered ? .center : .topLeading)
    }
}

// MARK: - Photos

struct PagePhotoView: View {
    let ref: PhotoRef
    let frame: PhotoFrame
    let unit: CGFloat
    let size: CGSize
    let thumbnails: [String: Data]

    @Environment(AppModel.self) private var model
    @State private var image: CGImage?

    private var border: CGFloat {
        switch frame {
        case .instant: return 16 * unit
        case .thinBorder: return 5 * unit
        case .none: return 0
        }
    }

    var body: some View {
        ZStack {
            Rectangle().fill(Palette.paperShade)
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            } else {
                Image(systemName: "photo")
                    .font(.system(size: max(8, size.width * 0.18)))
                    .foregroundStyle(Palette.sepia.opacity(0.4))
            }
        }
        .frame(width: size.width, height: size.height)
        .clipped()
        .padding(border)
        .background(frame == .none ? Color.clear : Color.white)
        .shadow(color: .black.opacity(0.2), radius: 5 * unit, y: 3 * unit)
        .task(id: ref.thumbnailKey) {
            // The embedded copy appears at once; the library's version replaces it
            // when this device has the photo.
            if image == nil, let data = thumbnails[ref.thumbnailKey] {
                image = ImageCoding.image(from: data)
            }
            if let local = await model.library.localID(for: ref),
               let loaded = await model.library.thumbnail(id: local, longEdge: max(size.width, size.height) * 2, fill: false) {
                image = loaded
            }
        }
    }
}

// MARK: - Items and whole pages

struct PageItemView: View {
    let item: PageItem
    let unit: CGFloat
    let thumbnails: [String: Data]
    var showsPlaceholders = true

    var body: some View {
        let size = CGSize(width: item.width * unit, height: item.height * unit)
        switch item.kind {
        case .photo:
            if let ref = item.photo {
                PagePhotoView(ref: ref, frame: item.frame ?? .instant, unit: unit, size: size, thumbnails: thumbnails)
            }
        case .text:
            if let content = item.text {
                PageTextView(content: content, unit: unit, showsPlaceholder: showsPlaceholders)
                    .frame(width: size.width, height: size.height)
            }
        case .sticker:
            StickerView(name: item.sticker ?? "star")
                .frame(width: size.width, height: size.height)
        case .tape:
            TapeView(style: item.tape ?? .sand)
                .frame(width: size.width, height: size.height)
        }
    }
}

/// A finished page, not editable. Used for tiles in the journal and anywhere a
/// page is shown at a glance.
struct PagePreview: View {
    let page: JournalPage
    var thumbnails: [String: Data] = [:]

    var body: some View {
        GeometryReader { proxy in
            let unit = proxy.size.width / PageCanvas.width
            ZStack(alignment: .topLeading) {
                PaperBackground(style: page.paper)
                ForEach(page.sortedItems) { item in
                    PageItemView(item: item, unit: unit, thumbnails: thumbnails, showsPlaceholders: false)
                        .rotationEffect(.degrees(item.rotation))
                        .position(x: item.x * unit, y: item.y * unit)
                }
            }
            .clipped()
        }
        .aspectRatio(PageCanvas.width / PageCanvas.height, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .shadow(color: .black.opacity(0.16), radius: 8, y: 4)
    }
}
