import CoreGraphics
import Foundation
import KeptCore
import NaturalLanguage
import Observation
import Photos
import Vision

enum ImageAnalysis {
    /// Draws the image into an 8-bit grayscale buffer no larger than `longEdge`.
    static func grayImage(from image: CGImage, longEdge: Int) -> GrayImage? {
        let scale = min(1, Double(longEdge) / Double(max(image.width, image.height, 1)))
        let width = max(1, Int(Double(image.width) * scale))
        let height = max(1, Int(Double(image.height) * scale))
        var pixels = [UInt8](repeating: 0, count: width * height)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.interpolationQuality = .medium
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        return drawn ? GrayImage(width: width, height: height, pixels: pixels) : nil
    }

    /// What is in the picture, from the system's on-device classifier.
    static func labels(for image: CGImage) -> [String: Float] {
        let request = VNClassifyImageRequest()
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        guard (try? handler.perform([request])) != nil else { return [:] }
        var out: [String: Float] = [:]
        for observation in (request.results ?? []).filter({ $0.confidence >= 0.12 }).prefix(24) {
            out[observation.identifier.lowercased()] = observation.confidence
        }
        return out
    }

    static func recognizedText(in image: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        guard (try? handler.perform([request])) != nil else { return "" }
        let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        return String(lines.joined(separator: " ").lowercased().prefix(600))
    }

    static let textHeavyLabels: Set<String> = ["document", "text", "receipt", "screenshot", "handwriting", "sign", "book", "menu", "poster"]
}

/// Lets a search for "sofa" reach the classifier's `couch`, using the word
/// embedding that ships with the OS.
enum WordNeighbors {
    static func similarity(forQuery query: String) -> (@Sendable (String, String) -> Double)? {
        guard let embedding = NLEmbedding.wordEmbedding(for: .english) else { return nil }
        var table: [String: [String: Double]] = [:]
        for term in QueryParser.terms(query) {
            var scores: [String: Double] = [:]
            for (rank, neighbor) in embedding.neighbors(for: term, maximumCount: 12).enumerated() {
                scores[neighbor.0.lowercased()] = 0.9 - 0.02 * Double(rank)
            }
            table[term] = scores
        }
        let frozen = table
        return { term, label in frozen[term]?[label] ?? 0 }
    }
}

/// Walks the library computing whatever is missing from the cache: hashes and
/// sharpness for Clean Up, content labels for Discover. Everything runs on-device.
@MainActor
@Observable
final class LibraryIndexer {
    struct Wants: OptionSet, Sendable {
        let rawValue: Int
        /// Perceptual hash, blur score and file size.
        static let metrics = Wants(rawValue: 1)
        /// Classifier labels and, for text-heavy images, recognised text.
        static let labels = Wants(rawValue: 2)
    }

    private(set) var isRunning = false
    private(set) var done = 0
    private(set) var total = 0

    let cache: AnalysisCache
    @ObservationIgnored private let loader: ImageLoader
    @ObservationIgnored private var task: Task<Void, Never>?

    init(loader: ImageLoader) {
        self.loader = loader
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Kept", isDirectory: true)
        cache = AnalysisCache(url: folder.appendingPathComponent("analysis.plist"))
    }

    var fraction: Double {
        total > 0 ? Double(done) / Double(total) : 0
    }

    func cancel() {
        task?.cancel()
    }

    /// Analyse `assets`, skipping anything already cached and unchanged.
    func run(_ assets: [PHAsset], wants: Wants) async {
        guard !isRunning else { return }
        isRunning = true
        done = 0
        total = assets.count
        let cache = cache
        let loader = loader

        let work = Task {
            await cache.load()
            await cache.prune(keeping: Set(assets.map(\.localIdentifier)))
            let width = max(2, ProcessInfo.processInfo.activeProcessorCount - 2)
            await withTaskGroup(of: Void.self) { group in
                var next = 0
                var active = 0
                while next < assets.count || active > 0 {
                    while active < width, next < assets.count, !Task.isCancelled {
                        let asset = assets[next]
                        next += 1
                        active += 1
                        group.addTask { await Self.analyze(asset, wants: wants, cache: cache, loader: loader) }
                    }
                    if active == 0 { break }
                    await group.next()
                    active -= 1
                    self.done += 1
                    if self.done % 250 == 0 {
                        try? await cache.saveIfNeeded()
                    }
                    if Task.isCancelled, next < assets.count {
                        next = assets.count
                    }
                }
            }
            try? await cache.saveIfNeeded()
        }
        task = work
        await work.value
        task = nil
        isRunning = false
    }

    nonisolated private static func analyze(_ asset: PHAsset, wants: Wants, cache: AnalysisCache, loader: ImageLoader) async {
        let id = asset.localIdentifier
        let modified = asset.modificationDate
        let existing = await cache.record(for: id)
        let current = existing.flatMap { $0.isCurrent(for: modified) ? $0 : nil }

        let needsSize = wants.contains(.metrics) && current?.fileSize == nil
        let needsMetrics = wants.contains(.metrics) && !asset.isVideo && (current?.hash == nil || current?.blur == nil)
        let needsLabels = wants.contains(.labels) && current?.labels == nil
        guard needsSize || needsMetrics || needsLabels else { return }

        var fileSize: Int64?
        if needsSize { fileSize = asset.totalFileSize }

        var hash: UInt64?
        var blur: BlurAssessment?
        var labels: [String: Float]?
        var text: String?

        if needsMetrics || needsLabels {
            // Labels need more pixels than the hash does.
            let edge: CGFloat = needsLabels ? 640 : CGFloat(BlurDetector.analysisLongEdge)
            if let image = await loader.image(for: asset, longEdge: edge) {
                if needsMetrics, let gray = ImageAnalysis.grayImage(from: image, longEdge: BlurDetector.analysisLongEdge) {
                    hash = PerceptualHash.dHash(gray)
                    blur = BlurDetector.assess(gray)
                }
                if needsLabels {
                    let found = ImageAnalysis.labels(for: image)
                    labels = found
                    if asset.isScreenshot || !ImageAnalysis.textHeavyLabels.isDisjoint(with: found.keys) {
                        text = ImageAnalysis.recognizedText(in: image)
                    }
                }
            } else if needsLabels {
                // Record the miss so an unreadable asset is not retried on every run.
                labels = [:]
            }
        }

        let (newSize, newHash, newBlur, newLabels, newText) = (fileSize, hash, blur, labels, text)
        await cache.update(id: id, modifiedAt: modified) { record in
            if let newSize { record.fileSize = newSize }
            if let newHash { record.hash = newHash }
            if let newBlur { record.blur = newBlur }
            if let newLabels { record.labels = newLabels }
            if let newText { record.text = newText }
        }
    }
}
