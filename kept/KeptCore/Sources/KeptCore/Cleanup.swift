import Foundation

public enum CleanupCategory: String, Codable, CaseIterable, Identifiable, Sendable {
    case duplicates, screenshots, blurry, largeVideos

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .duplicates: return "Duplicates"
        case .screenshots: return "Screenshots"
        case .blurry: return "Blurry shots"
        case .largeVideos: return "Big videos"
        }
    }

    public var symbolName: String {
        switch self {
        case .duplicates: return "square.on.square"
        case .screenshots: return "camera.viewfinder"
        case .blurry: return "drop"
        case .largeVideos: return "film"
        }
    }
}

public struct LargeVideoRule: Codable, Equatable, Sendable {
    public var minimumBytes: Int64

    public init(minimumBytes: Int64 = 100_000_000) {
        self.minimumBytes = minimumBytes
    }

    public func matches(fileSize: Int64) -> Bool {
        fileSize >= minimumBytes
    }
}

/// Everything the user has marked for removal. Marking is free and reversible;
/// the library is only touched when the app takes `confirmedIDs()` after an
/// explicit confirmation.
public struct DeletionQueue: Equatable, Sendable {
    public private(set) var sizes: [String: Int64] = [:]
    private var order: [String] = []

    public init() {}

    public var count: Int { sizes.count }
    public var isEmpty: Bool { sizes.isEmpty }
    public var totalBytes: Int64 { sizes.values.reduce(0, +) }
    /// In the order they were marked.
    public var ids: [String] { order }

    public func contains(_ id: String) -> Bool {
        sizes[id] != nil
    }

    public mutating func mark(_ id: String, bytes: Int64 = 0) {
        if sizes[id] == nil { order.append(id) }
        sizes[id] = bytes
    }

    public mutating func unmark(_ id: String) {
        guard sizes.removeValue(forKey: id) != nil else { return }
        order.removeAll { $0 == id }
    }

    public mutating func toggle(_ id: String, bytes: Int64 = 0) {
        if contains(id) { unmark(id) } else { mark(id, bytes: bytes) }
    }

    public mutating func markAll(_ items: [(id: String, bytes: Int64)]) {
        for item in items { mark(item.id, bytes: item.bytes) }
    }

    public mutating func unmarkAll(_ ids: [String]) {
        let drop = Set(ids)
        for id in drop { sizes.removeValue(forKey: id) }
        order.removeAll { drop.contains($0) }
    }

    public mutating func clear() {
        sizes.removeAll()
        order.removeAll()
    }

    /// Drop entries for assets that no longer exist (deleted elsewhere meanwhile).
    public mutating func prune(keeping existing: Set<String>) {
        unmarkAll(order.filter { !existing.contains($0) })
    }
}

// MARK: - Swipe sorting

public enum SortDecision: String, Codable, Sendable {
    case keep, delete
}

/// One pass through the camera roll. Swipes are recorded here; deletions wait in
/// `queue` until the user confirms at the end.
public struct SortSession: Equatable, Sendable {
    public struct Step: Equatable, Sendable {
        public var id: String
        public var decision: SortDecision
        public var bytes: Int64
    }

    public private(set) var history: [Step] = []
    public private(set) var queue = DeletionQueue()

    public init() {}

    public var keptCount: Int { history.filter { $0.decision == .keep }.count }
    public var decidedIDs: Set<String> { Set(history.map(\.id)) }

    public mutating func record(_ decision: SortDecision, id: String, bytes: Int64 = 0) {
        history.append(Step(id: id, decision: decision, bytes: bytes))
        if decision == .delete {
            queue.mark(id, bytes: bytes)
        }
    }

    /// Undo the most recent swipe and hand the photo back to the deck.
    @discardableResult
    public mutating func undo() -> Step? {
        guard let last = history.popLast() else { return nil }
        if last.decision == .delete {
            queue.unmark(last.id)
        }
        return last
    }

    /// Rescue a photo from the review tray without rewriting history order.
    public mutating func restore(_ id: String) {
        queue.unmark(id)
        if let index = history.lastIndex(where: { $0.id == id }) {
            history[index].decision = .keep
        }
    }

    public mutating func finishDeleting() {
        queue.clear()
    }
}

// MARK: - Free tier quota

public struct DailyQuota: Codable, Equatable, Sendable {
    public static let freeDailyLimit = 30

    public var dayKey: String
    public var used: Int
    public var limit: Int

    public init(dayKey: String = "", used: Int = 0, limit: Int = DailyQuota.freeDailyLimit) {
        self.dayKey = dayKey
        self.used = used
        self.limit = limit
    }

    public func remaining(on today: String) -> Int {
        today == dayKey ? max(limit - used, 0) : limit
    }

    /// Spend `amount` from today's allowance. Returns false, changing nothing,
    /// when there is not enough left.
    public mutating func consume(_ amount: Int = 1, on today: String) -> Bool {
        if today != dayKey {
            dayKey = today
            used = 0
        }
        guard used + amount <= limit else { return false }
        used += amount
        return true
    }

    /// Give back an allowance unit when a swipe is undone.
    public mutating func refund(_ amount: Int = 1, on today: String) {
        guard today == dayKey else { return }
        used = max(used - amount, 0)
    }
}

// MARK: - Purchases

public enum ProductID {
    /// One-time unlock on iPhone and iPad.
    public static let mobilePro = "app.kept.pro"
    /// One-time unlock on Mac at full price.
    public static let macPro = "app.kept.pro.mac"
    /// Same Mac unlock, discounted for people who already own `mobilePro`.
    public static let macProUpgrade = "app.kept.pro.mac.upgrade"

    public static let all = [mobilePro, macPro, macProUpgrade]
}

public enum AppPlatform: Sendable {
    case mobile, mac
}

public struct Entitlements: Equatable, Sendable {
    public var owned: Set<String>

    public init(owned: Set<String> = []) {
        self.owned = owned
    }

    public func isPro(on platform: AppPlatform) -> Bool {
        switch platform {
        case .mobile:
            return owned.contains(ProductID.mobilePro)
        case .mac:
            return owned.contains(ProductID.macPro) || owned.contains(ProductID.macProUpgrade)
        }
    }

    /// The single product to offer on this platform, or nil when already unlocked.
    public func offer(on platform: AppPlatform) -> String? {
        guard !isPro(on: platform) else { return nil }
        switch platform {
        case .mobile:
            return ProductID.mobilePro
        case .mac:
            return owned.contains(ProductID.mobilePro) ? ProductID.macProUpgrade : ProductID.macPro
        }
    }
}
