import CoreGraphics
import Foundation
import ImageIO
import KeptCore
import Observation
import Photos
import UniformTypeIdentifiers

#if canImport(UIKit)
import UIKit
typealias PlatformImage = UIImage
#else
import AppKit
typealias PlatformImage = NSImage
#endif

extension PlatformImage {
    /// Upright pixels, whatever orientation flag the image carried.
    var uprightCGImage: CGImage? {
        #if canImport(UIKit)
        if imageOrientation == .up { return cgImage }
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            draw(in: CGRect(origin: .zero, size: size))
        }.cgImage
        #else
        return cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
    }
}

func assetArray(_ result: PHFetchResult<PHAsset>) -> [PHAsset] {
    var out: [PHAsset] = []
    out.reserveCapacity(result.count)
    result.enumerateObjects { asset, _, _ in out.append(asset) }
    return out
}

extension PHAsset {
    var isScreenshot: Bool { mediaSubtypes.contains(.photoScreenshot) }
    var isVideo: Bool { mediaType == .video }

    var geoPoint: GeoPoint? {
        guard let coordinate = location?.coordinate else { return nil }
        guard coordinate.latitude != 0 || coordinate.longitude != 0 else { return nil }
        return GeoPoint(latitude: coordinate.latitude, longitude: coordinate.longitude)
    }

    var aspectRatio: Double {
        pixelHeight > 0 ? Double(pixelWidth) / Double(pixelHeight) : 1
    }

    /// Bytes the asset occupies, counting every resource (the original, an edited
    /// rendering, the video half of a Live Photo). Photos has no public size
    /// property, so this reads the one the resource object carries.
    var totalFileSize: Int64 {
        let selector = NSSelectorFromString("fileSize")
        var total: Int64 = 0
        for resource in PHAssetResource.assetResources(for: self) where resource.responds(to: selector) {
            total += (resource.value(forKey: "fileSize") as? NSNumber)?.int64Value ?? 0
        }
        return total
    }
}

/// Guards a continuation against a callback that fires more than once.
final class ResumeOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// Thread-safe image loading, usable from the analysis pipeline as well as views.
final class ImageLoader: @unchecked Sendable {
    private let manager = PHCachingImageManager()

    func image(for asset: PHAsset, longEdge: CGFloat, fill: Bool = false, allowNetwork: Bool = true) async -> CGImage? {
        let options = PHImageRequestOptions()
        // A single callback with the final image; no low-quality preview first.
        options.deliveryMode = .highQualityFormat
        options.resizeMode = .fast
        options.isNetworkAccessAllowed = allowNetwork
        options.isSynchronous = false
        let size = CGSize(width: longEdge, height: longEdge)
        return await withCheckedContinuation { continuation in
            let once = ResumeOnce()
            manager.requestImage(for: asset, targetSize: size, contentMode: fill ? .aspectFill : .aspectFit, options: options) { image, _ in
                if once.claim() {
                    continuation.resume(returning: image?.uprightCGImage)
                }
            }
        }
    }
}

enum ImageCoding {
    static func jpegData(from image: CGImage, quality: Double = 0.72) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    static func image(from data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }
}

@MainActor
@Observable
final class PhotoLibrary: NSObject, PHPhotoLibraryChangeObserver {
    private(set) var authorization: PHAuthorizationStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    /// Bumped whenever the library changes underneath us.
    private(set) var changeCount = 0

    let loader = ImageLoader()
    @ObservationIgnored private var resolved: [String: String] = [:]
    @ObservationIgnored private var isObserving = false

    var hasAccess: Bool {
        authorization == .authorized || authorization == .limited
    }

    func requestAccess() async {
        authorization = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        startObserving()
    }

    func startObserving() {
        guard hasAccess, !isObserving else { return }
        isObserving = true
        PHPhotoLibrary.shared().register(self)
    }

    nonisolated func photoLibraryDidChange(_ changeInstance: PHChange) {
        Task { @MainActor in self.changeCount += 1 }
    }

    // MARK: Fetching

    nonisolated static func fetchAssets(includeVideos: Bool = true, newestFirst: Bool = true) -> [PHAsset] {
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: !newestFirst)]
        if !includeVideos {
            options.predicate = NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue)
        } else {
            options.predicate = NSPredicate(
                format: "mediaType == %d OR mediaType == %d",
                PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue
            )
        }
        return assetArray(PHAsset.fetchAssets(with: options))
    }

    nonisolated static func fetchAssets(onDay dayKey: String) -> [PHAsset] {
        let calendar = Calendar.current
        guard let noon = DayKey.date(from: dayKey, calendar: calendar) else { return [] }
        let start = calendar.startOfDay(for: noon)
        guard let end = calendar.date(byAdding: .day, value: 1, to: start) else { return [] }
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "creationDate >= %@ AND creationDate < %@", start as NSDate, end as NSDate)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: true)]
        return assetArray(PHAsset.fetchAssets(with: options))
    }

    nonisolated static func asset(id: String) -> PHAsset? {
        PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject
    }

    func thumbnail(id: String, longEdge: CGFloat, fill: Bool = true) async -> CGImage? {
        guard let asset = Self.asset(id: id) else { return nil }
        return await loader.image(for: asset, longEdge: longEdge, fill: fill)
    }

    // MARK: Deleting

    /// Moves assets to Recently Deleted. Photos shows its own confirmation on top
    /// of ours and throws if the user declines it.
    func delete(ids: [String]) async throws {
        guard !ids.isEmpty else { return }
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: ids, options: nil)
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.deleteAssets(assets)
        }
    }

    // MARK: Cross-device identity

    /// A reference another device can resolve, when the library is in iCloud Photos.
    nonisolated static func makeRefs(for assets: [PHAsset]) async -> [PhotoRef] {
        await Task.detached(priority: .userInitiated) {
            let ids = assets.map(\.localIdentifier)
            let mappings = PHPhotoLibrary.shared().cloudIdentifierMappings(forLocalIdentifiers: ids)
            return assets.map { asset in
                let cloud = (try? mappings[asset.localIdentifier]?.get())?.stringValue
                return PhotoRef(cloudID: cloud, localID: asset.localIdentifier, aspect: asset.aspectRatio)
            }
        }.value
    }

    /// The local asset id for a page photo, or nil when this device does not have it.
    func localID(for ref: PhotoRef) async -> String? {
        let key = ref.thumbnailKey
        if let known = resolved[key] { return known }

        if let local = ref.localID, Self.asset(id: local) != nil {
            resolved[key] = local
            return local
        }
        guard let cloud = ref.cloudID else { return nil }
        let found = await Task.detached(priority: .userInitiated) { () -> String? in
            let identifier = PHCloudIdentifier(stringValue: cloud)
            let mappings = PHPhotoLibrary.shared().localIdentifierMappings(for: [identifier])
            return try? mappings[identifier]?.get()
        }.value
        if let found { resolved[key] = found }
        return found
    }
}
