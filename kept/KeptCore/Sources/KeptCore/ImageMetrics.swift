import Foundation

/// An 8-bit grayscale bitmap. The app renders a photo thumbnail into one of these
/// and everything below is plain arithmetic on it.
public struct GrayImage: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let pixels: [UInt8]

    public init(width: Int, height: Int, pixels: [UInt8]) {
        precondition(width > 0 && height > 0, "GrayImage needs a positive size")
        precondition(pixels.count == width * height, "GrayImage pixel count must be width * height")
        self.width = width
        self.height = height
        self.pixels = pixels
    }

    public subscript(x: Int, y: Int) -> UInt8 {
        pixels[y * width + x]
    }

    /// Area-averaged resize. Good enough for hashing, where we only shrink.
    public func resized(width newWidth: Int, height newHeight: Int) -> GrayImage {
        var out = [UInt8](repeating: 0, count: newWidth * newHeight)
        for ny in 0..<newHeight {
            let y0 = ny * height / newHeight
            let y1 = max(y0 + 1, (ny + 1) * height / newHeight)
            for nx in 0..<newWidth {
                let x0 = nx * width / newWidth
                let x1 = max(x0 + 1, (nx + 1) * width / newWidth)
                var sum = 0
                var count = 0
                for y in y0..<min(y1, height) {
                    for x in x0..<min(x1, width) {
                        sum += Int(pixels[y * width + x])
                        count += 1
                    }
                }
                out[ny * newWidth + nx] = UInt8(count > 0 ? sum / count : 0)
            }
        }
        return GrayImage(width: newWidth, height: newHeight, pixels: out)
    }
}

// MARK: - Perceptual hash

public enum PerceptualHash {
    /// Difference hash: shrink to 9x8 and record, for each row, whether each pixel
    /// is brighter than its right-hand neighbour. Survives resizing, recompression
    /// and small exposure changes, which is what a re-saved or re-shared copy is.
    public static func dHash(_ image: GrayImage) -> UInt64 {
        let small = image.resized(width: 9, height: 8)
        var hash: UInt64 = 0
        var bit: UInt64 = 0
        for y in 0..<8 {
            for x in 0..<8 {
                if small[x, y] > small[x + 1, y] {
                    hash |= (1 << bit)
                }
                bit += 1
            }
        }
        return hash
    }

    public static func distance(_ a: UInt64, _ b: UInt64) -> Int {
        (a ^ b).nonzeroBitCount
    }

    /// Nearly flat images (a black frame, a white wall) hash to almost all zeros or
    /// all ones, so unrelated flat photos collide. Callers need stricter evidence
    /// before calling those duplicates.
    public static func isLowEntropy(_ hash: UInt64) -> Bool {
        let ones = hash.nonzeroBitCount
        return ones < 6 || ones > 58
    }
}

// MARK: - Blur

public struct BlurAssessment: Codable, Equatable, Sendable {
    /// Variance of the Laplacian. Sharp edges give a wide spread; blur flattens it.
    public var variance: Double
    /// Standard deviation of brightness. Low contrast scenes (fog, a clear sky)
    /// have little edge energy even when perfectly focused.
    public var contrast: Double

    public init(variance: Double, contrast: Double) {
        self.variance = variance
        self.contrast = contrast
    }
}

public enum BlurSensitivity: String, Codable, CaseIterable, Sendable {
    case relaxed, balanced, strict

    /// Thresholds are for a thumbnail whose long edge is about 256 px.
    public var varianceThreshold: Double {
        switch self {
        case .relaxed: return 25
        case .balanced: return 55
        case .strict: return 110
        }
    }
}

public enum BlurDetector {
    public static let analysisLongEdge = 256
    static let minimumContrast = 14.0

    public static func assess(_ image: GrayImage) -> BlurAssessment {
        let w = image.width
        let h = image.height
        let p = image.pixels

        var sum = 0.0
        var sumSquares = 0.0
        for value in p {
            let v = Double(value)
            sum += v
            sumSquares += v * v
        }
        let n = Double(p.count)
        let mean = sum / n
        let contrast = (max(sumSquares / n - mean * mean, 0)).squareRoot()

        guard w >= 3, h >= 3 else {
            return BlurAssessment(variance: 0, contrast: contrast)
        }

        var lapSum = 0.0
        var lapSquares = 0.0
        var count = 0.0
        for y in 1..<(h - 1) {
            let row = y * w
            for x in 1..<(w - 1) {
                let i = row + x
                let lap = Double(Int(p[i - w]) + Int(p[i + w]) + Int(p[i - 1]) + Int(p[i + 1]) - 4 * Int(p[i]))
                lapSum += lap
                lapSquares += lap * lap
                count += 1
            }
        }
        let lapMean = lapSum / count
        let variance = max(lapSquares / count - lapMean * lapMean, 0)
        return BlurAssessment(variance: variance, contrast: contrast)
    }

    public static func isBlurry(_ assessment: BlurAssessment, sensitivity: BlurSensitivity = .balanced) -> Bool {
        // A flat scene tells us nothing about focus, so never flag it.
        guard assessment.contrast >= minimumContrast else { return false }
        return assessment.variance < sensitivity.varianceThreshold
    }
}
