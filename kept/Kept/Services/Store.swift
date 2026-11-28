import Foundation
import KeptCore
import Observation
import StoreKit

/// One-time Pro purchases. No subscriptions, no account: the App Store keeps the
/// record and the same Apple ID unlocks every device.
@MainActor
@Observable
final class Store {
    private(set) var entitlements = Entitlements()
    private(set) var products: [String: Product] = [:]
    private(set) var isWorking = false
    var message: String?

    @ObservationIgnored private var updates: Task<Void, Never>?

    static var platform: AppPlatform {
        #if os(macOS)
        return .mac
        #else
        return .mobile
        #endif
    }

    init() {
        updates = Task { [weak self] in
            for await update in Transaction.updates {
                if case .verified(let transaction) = update {
                    await transaction.finish()
                }
                await self?.refresh()
            }
        }
        Task {
            await refresh()
            await loadProducts()
        }
    }

    var isPro: Bool {
        entitlements.isPro(on: Self.platform)
    }

    /// The product to show on the paywall. On Mac this is the discounted upgrade
    /// when the iPhone/iPad unlock is already owned.
    var offer: Product? {
        entitlements.offer(on: Self.platform).flatMap { products[$0] }
    }

    var offerIsUpgrade: Bool {
        entitlements.offer(on: Self.platform) == ProductID.macProUpgrade
    }

    func refresh() async {
        var owned = Set<String>()
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result, transaction.revocationDate == nil {
                owned.insert(transaction.productID)
            }
        }
        entitlements = Entitlements(owned: owned)
    }

    func loadProducts() async {
        guard let loaded = try? await Product.products(for: ProductID.all) else { return }
        products = Dictionary(uniqueKeysWithValues: loaded.map { ($0.id, $0) })
    }

    func purchaseOffer() async {
        // The lookup at launch may have failed, for instance while offline.
        if offer == nil { await loadProducts() }
        guard let product = offer else {
            message = "The store is not reachable right now. Please try again in a moment."
            return
        }
        isWorking = true
        defer { isWorking = false }
        do {
            switch try await product.purchase() {
            case .success(let verification):
                if case .verified(let transaction) = verification {
                    await transaction.finish()
                    await refresh()
                } else {
                    message = "The purchase could not be verified."
                }
            case .pending:
                message = "The purchase is waiting for approval."
            case .userCancelled:
                break
            @unknown default:
                break
            }
        } catch {
            message = error.localizedDescription
        }
    }

    func restore() async {
        isWorking = true
        defer { isWorking = false }
        do {
            try await AppStore.sync()
            await refresh()
            if !isPro { message = "No earlier purchase was found for this Apple ID." }
        } catch {
            message = error.localizedDescription
        }
    }
}
