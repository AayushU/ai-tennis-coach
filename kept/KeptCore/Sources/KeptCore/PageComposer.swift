import Foundation

/// Lays out a first draft of a page from a day's photos. The user can keep it,
/// rearrange it, or skip the day.
public enum PageComposer {
    public static let maximumPhotos = 6

    public static func compose(
        dayKey: String,
        title: String,
        subtitle: String,
        photos: [PhotoRef],
        sticker: String? = nil,
        paper: PaperStyle = .cream,
        now: Date = Date()
    ) -> JournalPage {
        var rng = SeededRandom(seed: dayKey)
        var page = JournalPage(dayKey: dayKey, title: title, paper: paper, metaModifiedAt: now)
        var z = 0
        func nextZ() -> Int {
            z += 1
            return z
        }

        let w = PageCanvas.width
        let h = PageCanvas.height
        let m = PageCanvas.margin

        // Header. A corner sticker sits at the top right, so the title gives up
        // that much room on both sides to stay centred and clear of it.
        let stickerSize = 130.0
        let titleInset = sticker == nil ? 0 : stickerSize + 30
        page.items.append(.text(
            TextContent(string: title, face: .hand, color: .ink, size: 76, isCentered: true, placeholder: "Title"),
            x: w / 2, y: m + 70, width: w - 2 * m - 2 * titleInset, height: 110,
            rotation: rng.double(in: -1.5...1.5), z: nextZ(), at: now
        ))
        page.items.append(.text(
            TextContent(string: subtitle, face: .typewriter, color: .sepia, size: 30, isCentered: true),
            x: w / 2, y: m + 150, width: w - 2 * m, height: 46, z: nextZ(), at: now
        ))

        // Photos fill the band between the header and the caption.
        let band = Rect(x: m, y: m + 200, width: w - 2 * m, height: h - (m + 200) - 300)
        let chosen = Array(photos.prefix(maximumPhotos))
        let tapes = TapeStyle.allCases
        for (index, slot) in slots(for: chosen.map(\.aspect), in: band).enumerated() {
            let ref = chosen[index]
            let rotation = chosen.count == 1 ? rng.double(in: -2...2) : rng.double(in: -5...5)
            let item = PageItem.photo(ref, x: slot.midX, y: slot.midY, width: slot.width, rotation: rotation, z: nextZ(), at: now)
            page.items.append(item)
            page.items.append(.tape(
                rng.pick(tapes),
                x: item.x + rng.double(in: -20...20),
                y: item.y - item.height / 2 - 6,
                width: min(190, item.width * 0.55),
                rotation: rotation + rng.double(in: -8...8),
                z: nextZ(), at: now
            ))
        }

        // A place to write.
        page.items.append(.text(
            TextContent(string: "", face: .hand, color: .ink, size: 42, placeholder: "Write about this day…"),
            x: w / 2, y: h - m - 130, width: w - 2 * m - 40, height: 220, z: nextZ(), at: now
        ))

        if let sticker {
            page.items.append(.sticker(
                sticker,
                x: w - m - stickerSize / 2, y: m + 70,
                size: stickerSize,
                rotation: rng.double(in: -14...14),
                z: nextZ(), at: now
            ))
        }
        return page
    }

    struct Rect {
        var x: Double
        var y: Double
        var width: Double
        var height: Double
        var midX: Double { x + width / 2 }
        var midY: Double { y + height / 2 }
    }

    /// One rectangle per photo, each with the photo's own aspect ratio, packed
    /// into `band` without leaving it.
    static func slots(for aspects: [Double], in band: Rect) -> [Rect] {
        guard !aspects.isEmpty else { return [] }
        let rowSizes: [Int]
        switch aspects.count {
        case 1: rowSizes = [1]
        case 2: rowSizes = [1, 1]
        case 3: rowSizes = [1, 2]
        case 4: rowSizes = [2, 2]
        case 5: rowSizes = [2, 3]
        default: rowSizes = [3, 3]
        }

        let gap = 34.0
        // The instant-photo frame and a few degrees of tilt need breathing room.
        let inset = 0.86
        let rowHeight = (band.height - gap * Double(rowSizes.count - 1)) / Double(rowSizes.count)

        var out: [Rect] = []
        var cursor = 0
        for (row, size) in rowSizes.enumerated() {
            let rowAspects = Array(aspects[cursor..<min(cursor + size, aspects.count)])
            cursor += size
            guard !rowAspects.isEmpty else { continue }
            let cellWidth = (band.width - gap * Double(rowAspects.count - 1)) / Double(rowAspects.count)
            let top = band.y + Double(row) * (rowHeight + gap)
            for (column, aspect) in rowAspects.enumerated() {
                let safeAspect = min(max(aspect, 0.4), 2.5)
                // Fit the photo's shape inside its cell.
                var width = cellWidth * inset
                var height = width / safeAspect
                if height > rowHeight * inset {
                    height = rowHeight * inset
                    width = height * safeAspect
                }
                let cellX = band.x + Double(column) * (cellWidth + gap)
                out.append(Rect(
                    x: cellX + (cellWidth - width) / 2,
                    y: top + (rowHeight - height) / 2,
                    width: width,
                    height: height
                ))
            }
        }
        return out
    }
}

// MARK: - Choosing photos for a page

public struct DayPhoto: Equatable, Sendable {
    public var id: String
    public var takenAt: Date
    public var isFavorite: Bool
    public var isScreenshot: Bool
    public var isVideo: Bool

    public init(id: String, takenAt: Date, isFavorite: Bool = false, isScreenshot: Bool = false, isVideo: Bool = false) {
        self.id = id
        self.takenAt = takenAt
        self.isFavorite = isFavorite
        self.isScreenshot = isScreenshot
        self.isVideo = isVideo
    }
}

public enum DayPhotoPicker {
    /// Picks photos that tell the whole day: favourites first, then shots spread
    /// evenly from morning to night rather than six frames of the same moment.
    /// Returned in the order they were taken.
    public static func pick(_ photos: [DayPhoto], limit: Int = PageComposer.maximumPhotos) -> [String] {
        let usable = photos.filter { !$0.isScreenshot && !$0.isVideo }.sorted { ($0.takenAt, $0.id) < ($1.takenAt, $1.id) }
        guard usable.count > limit else { return usable.map(\.id) }

        var chosen = Set(usable.filter(\.isFavorite).prefix(limit).map(\.id))
        let rest = usable.filter { !chosen.contains($0.id) }
        let needed = limit - chosen.count
        if needed > 0, !rest.isEmpty {
            for slot in 0..<needed {
                // Midpoint of each of `needed` equal stretches of the remaining shots.
                let index = (2 * slot + 1) * rest.count / (2 * needed)
                chosen.insert(rest[min(index, rest.count - 1)].id)
            }
        }
        return usable.filter { chosen.contains($0.id) }.map(\.id)
    }
}
