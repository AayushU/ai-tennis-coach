import Foundation

/// Page geometry is stored in fixed canvas units so a page looks the same on a
/// phone and on a 27" display. Views scale by `actualWidth / PageCanvas.width`.
public enum PageCanvas {
    public static let width = 1000.0
    public static let height = 1400.0
    public static let margin = 60.0
}

public enum PaperStyle: String, Codable, CaseIterable, Sendable {
    case cream, lined, dotted, grid, kraft

    public var title: String { rawValue.capitalized }
}

public enum TapeStyle: String, Codable, CaseIterable, Sendable {
    case sand, blush, sage, sky, stripes, dots, checks
}

public enum TextFace: String, Codable, CaseIterable, Sendable {
    case hand, serif, typewriter, rounded

    public var title: String {
        switch self {
        case .hand: return "Handwritten"
        case .serif: return "Serif"
        case .typewriter: return "Typewriter"
        case .rounded: return "Rounded"
        }
    }
}

public enum InkColor: String, Codable, CaseIterable, Sendable {
    case ink, sepia, navy, forest, berry, white
}

public enum PhotoFrame: String, Codable, CaseIterable, Sendable {
    /// White border with a deeper bottom edge.
    case instant
    case thinBorder
    case none
}

/// A photo on a page. `localID` only means something on the device that added it,
/// so `cloudID` is what lets another device find the same photo in its library.
public struct PhotoRef: Codable, Equatable, Sendable {
    public var cloudID: String?
    public var localID: String?
    /// Width divided by height.
    public var aspect: Double

    public init(cloudID: String? = nil, localID: String? = nil, aspect: Double) {
        self.cloudID = cloudID
        self.localID = localID
        self.aspect = aspect
    }

    /// Key for the embedded fallback thumbnail.
    public var thumbnailKey: String { cloudID ?? localID ?? "" }
}

public struct TextContent: Codable, Equatable, Sendable {
    public var string: String
    public var face: TextFace
    public var color: InkColor
    /// Font size in canvas units.
    public var size: Double
    public var isCentered: Bool
    /// Shown, dimmed, while `string` is empty.
    public var placeholder: String?

    public init(
        string: String,
        face: TextFace = .hand,
        color: InkColor = .ink,
        size: Double = 44,
        isCentered: Bool = false,
        placeholder: String? = nil
    ) {
        self.string = string
        self.face = face
        self.color = color
        self.size = size
        self.isCentered = isCentered
        self.placeholder = placeholder
    }
}

public enum PageItemKind: String, Codable, Sendable {
    case photo, text, sticker, tape
}

public struct PageItem: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var kind: PageItemKind
    /// Centre, in canvas units.
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    /// Degrees, clockwise.
    public var rotation: Double
    public var z: Int
    /// Drives conflict resolution when two devices edit the same page.
    public var modifiedAt: Date

    public var photo: PhotoRef?
    public var frame: PhotoFrame?
    public var text: TextContent?
    public var sticker: String?
    public var tape: TapeStyle?

    public init(
        id: String = UUID().uuidString,
        kind: PageItemKind,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        rotation: Double = 0,
        z: Int = 0,
        modifiedAt: Date = Date(),
        photo: PhotoRef? = nil,
        frame: PhotoFrame? = nil,
        text: TextContent? = nil,
        sticker: String? = nil,
        tape: TapeStyle? = nil
    ) {
        self.id = id
        self.kind = kind
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.rotation = rotation
        self.z = z
        self.modifiedAt = modifiedAt
        self.photo = photo
        self.frame = frame
        self.text = text
        self.sticker = sticker
        self.tape = tape
    }

    public static func photo(_ ref: PhotoRef, x: Double, y: Double, width: Double, rotation: Double = 0, z: Int = 0, frame: PhotoFrame = .instant, at date: Date = Date()) -> PageItem {
        PageItem(kind: .photo, x: x, y: y, width: width, height: width / max(ref.aspect, 0.1), rotation: rotation, z: z, modifiedAt: date, photo: ref, frame: frame)
    }

    public static func text(_ content: TextContent, x: Double, y: Double, width: Double, height: Double, rotation: Double = 0, z: Int = 0, at date: Date = Date()) -> PageItem {
        PageItem(kind: .text, x: x, y: y, width: width, height: height, rotation: rotation, z: z, modifiedAt: date, text: content)
    }

    public static func sticker(_ name: String, x: Double, y: Double, size: Double = 130, rotation: Double = 0, z: Int = 0, at date: Date = Date()) -> PageItem {
        PageItem(kind: .sticker, x: x, y: y, width: size, height: size, rotation: rotation, z: z, modifiedAt: date, sticker: name)
    }

    public static func tape(_ style: TapeStyle, x: Double, y: Double, width: Double = 190, rotation: Double = 0, z: Int = 0, at date: Date = Date()) -> PageItem {
        PageItem(kind: .tape, x: x, y: y, width: width, height: 52, rotation: rotation, z: z, modifiedAt: date, tape: style)
    }
}

public struct JournalPage: Codable, Equatable, Sendable {
    public static let currentVersion = 1

    public var version: Int
    public var dayKey: String
    public var title: String
    public var paper: PaperStyle
    /// When title or paper last changed.
    public var metaModifiedAt: Date
    public var items: [PageItem]
    /// Deleted item ids and when. Without these a deletion on one device would be
    /// undone by the other device's copy of the item during a merge.
    public var tombstones: [String: Date]

    public init(
        dayKey: String,
        title: String = "",
        paper: PaperStyle = .cream,
        metaModifiedAt: Date = Date(),
        items: [PageItem] = [],
        tombstones: [String: Date] = [:]
    ) {
        self.version = Self.currentVersion
        self.dayKey = dayKey
        self.title = title
        self.paper = paper
        self.metaModifiedAt = metaModifiedAt
        self.items = items
        self.tombstones = tombstones
    }

    public var modifiedAt: Date {
        ([metaModifiedAt] + items.map(\.modifiedAt) + Array(tombstones.values)).max() ?? metaModifiedAt
    }

    public var photoRefs: [PhotoRef] {
        items.compactMap(\.photo)
    }

    public var sortedItems: [PageItem] {
        items.sorted { $0.z != $1.z ? $0.z < $1.z : $0.id < $1.id }
    }

    public var topZ: Int {
        items.map(\.z).max() ?? 0
    }

    // MARK: Editing

    public mutating func add(_ item: PageItem) {
        var item = item
        item.z = topZ + 1
        items.append(item)
    }

    public mutating func update(_ id: String, at date: Date = Date(), _ change: (inout PageItem) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[index])
        items[index].modifiedAt = date
    }

    public mutating func remove(_ id: String, at date: Date = Date()) {
        guard items.contains(where: { $0.id == id }) else { return }
        items.removeAll { $0.id == id }
        tombstones[id] = date
    }

    public mutating func bringToFront(_ id: String, at date: Date = Date()) {
        let top = topZ
        update(id, at: date) { $0.z = top + 1 }
    }

    public mutating func sendToBack(_ id: String, at date: Date = Date()) {
        let bottom = items.map(\.z).min() ?? 0
        update(id, at: date) { $0.z = bottom - 1 }
    }

    public mutating func setTitle(_ newTitle: String, at date: Date = Date()) {
        title = newTitle
        metaModifiedAt = date
    }

    public mutating func setPaper(_ newPaper: PaperStyle, at date: Date = Date()) {
        paper = newPaper
        metaModifiedAt = date
    }

    // MARK: Sync

    /// Combines two copies of the same page edited on different devices. Each item
    /// is taken from whichever side touched it last, so moving a photo on the Mac
    /// and writing a caption on the phone both survive. The result does not depend
    /// on argument order.
    public static func merged(_ a: JournalPage, _ b: JournalPage) -> JournalPage {
        var tombstones = a.tombstones
        for (id, date) in b.tombstones {
            tombstones[id] = max(tombstones[id] ?? date, date)
        }

        var byID: [String: PageItem] = [:]
        for item in a.items + b.items {
            if let existing = byID[item.id] {
                if isNewer(item, than: existing) { byID[item.id] = item }
            } else {
                byID[item.id] = item
            }
        }
        // An edit made after the deletion brings the item back.
        for (id, deletedAt) in tombstones {
            if let item = byID[id] {
                if item.modifiedAt > deletedAt {
                    tombstones.removeValue(forKey: id)
                } else {
                    byID.removeValue(forKey: id)
                }
            }
        }

        let metaFromA: Bool
        if a.metaModifiedAt != b.metaModifiedAt {
            metaFromA = a.metaModifiedAt > b.metaModifiedAt
        } else {
            metaFromA = (a.title, a.paper.rawValue) >= (b.title, b.paper.rawValue)
        }
        let meta = metaFromA ? a : b

        var page = JournalPage(
            dayKey: a.dayKey,
            title: meta.title,
            paper: meta.paper,
            metaModifiedAt: meta.metaModifiedAt,
            items: byID.values.sorted { $0.id < $1.id },
            tombstones: tombstones
        )
        page.version = max(a.version, b.version)
        return page
    }

    private static func isNewer(_ candidate: PageItem, than existing: PageItem) -> Bool {
        if candidate.modifiedAt != existing.modifiedAt {
            return candidate.modifiedAt > existing.modifiedAt
        }
        // Same timestamp on both devices: break the tie the same way everywhere.
        return tieBreak(candidate) > tieBreak(existing)
    }

    private static func tieBreak(_ item: PageItem) -> String {
        "\(item.x)|\(item.y)|\(item.width)|\(item.rotation)|\(item.z)|\(item.text?.string ?? "")"
    }

    // MARK: Coding

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    public static func decoded(from data: Data) throws -> JournalPage {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(JournalPage.self, from: data)
    }
}

// MARK: - Stickers

public struct StickerDefinition: Equatable, Identifiable, Sendable {
    public var name: String
    /// SF Symbol drawn inside the badge.
    public var symbol: String
    public var tint: String
    public var shape: Shape

    public enum Shape: String, Sendable {
        case circle, scallop, tag, ticket
    }

    public var id: String { name }
}

public enum StickerCatalog {
    public static let all: [StickerDefinition] = [
        .init(name: "plane", symbol: "airplane", tint: "sky", shape: .circle),
        .init(name: "pin", symbol: "mappin.and.ellipse", tint: "berry", shape: .tag),
        .init(name: "cake", symbol: "birthday.cake.fill", tint: "blush", shape: .scallop),
        .init(name: "star", symbol: "star.fill", tint: "sand", shape: .scallop),
        .init(name: "heart", symbol: "heart.fill", tint: "berry", shape: .circle),
        .init(name: "sun", symbol: "sun.max.fill", tint: "sand", shape: .circle),
        .init(name: "moon", symbol: "moon.stars.fill", tint: "navy", shape: .circle),
        .init(name: "leaf", symbol: "leaf.fill", tint: "sage", shape: .tag),
        .init(name: "camera", symbol: "camera.fill", tint: "ink", shape: .ticket),
        .init(name: "cup", symbol: "cup.and.saucer.fill", tint: "sepia", shape: .circle),
        .init(name: "fork", symbol: "fork.knife", tint: "sage", shape: .ticket),
        .init(name: "wave", symbol: "water.waves", tint: "sky", shape: .scallop),
        .init(name: "mountain", symbol: "mountain.2.fill", tint: "forest", shape: .tag),
        .init(name: "paw", symbol: "pawprint.fill", tint: "sepia", shape: .circle),
        .init(name: "music", symbol: "music.note", tint: "navy", shape: .ticket),
        .init(name: "gift", symbol: "gift.fill", tint: "blush", shape: .tag),
        .init(name: "train", symbol: "tram.fill", tint: "forest", shape: .ticket),
        .init(name: "sparkle", symbol: "sparkles", tint: "sand", shape: .scallop),
        .init(name: "flower", symbol: "camera.macro", tint: "blush", shape: .circle),
        .init(name: "book", symbol: "book.fill", tint: "sepia", shape: .tag),
    ]

    public static func definition(named name: String) -> StickerDefinition? {
        all.first { $0.name == name }
    }
}
