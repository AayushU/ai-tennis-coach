import Foundation

/// What Discover knows about one photo. Built on-device from image classification
/// and text recognition; nothing here ever leaves the Mac.
public struct IndexedAsset: Codable, Equatable, Sendable {
    public var id: String
    /// Classifier label to confidence, 0...1. Labels look like `cat` or `living_room`.
    public var labels: [String: Float]
    /// Text found in the image, lowercased.
    public var text: String
    public var place: String?
    public var dayKey: String?

    public init(id: String, labels: [String: Float], text: String = "", place: String? = nil, dayKey: String? = nil) {
        self.id = id
        self.labels = labels
        self.text = text
        self.place = place
        self.dayKey = dayKey
    }
}

public struct SearchHit: Equatable, Identifiable, Sendable {
    public var id: String
    public var score: Double
    /// Query terms this photo matched, for the "why" line in the UI.
    public var matched: [String]
}

public enum QueryParser {
    static let stopwords: Set<String> = [
        "a", "an", "the", "of", "on", "in", "at", "to", "with", "and", "or", "by", "for", "from",
        "my", "our", "me", "is", "are", "was", "were", "that", "this", "these", "those", "its",
        "photo", "photos", "picture", "pictures", "pic", "pics", "image", "images", "shot", "shots",
        "some", "any", "near", "next", "under", "over", "inside", "outside",
    ]

    /// Content words of a query: "A cat on the sofa!" becomes ["cat", "sofa"].
    public static func terms(_ query: String) -> [String] {
        let cleaned = query.lowercased().map { character -> Character in
            character.isLetter || character.isNumber ? character : " "
        }
        var seen = Set<String>()
        var out: [String] = []
        for word in String(cleaned).split(separator: " ").map(String.init) {
            guard !stopwords.contains(word) else { continue }
            let term = singular(word)
            if seen.insert(term).inserted { out.append(term) }
        }
        return out
    }

    /// Deliberately small. It only has to make "cats" meet "cat".
    static func singular(_ word: String) -> String {
        guard word.count > 3 else { return word }
        if word.hasSuffix("ies") { return String(word.dropLast(3)) + "y" }
        if word.hasSuffix("sses") || word.hasSuffix("ches") || word.hasSuffix("shes") || word.hasSuffix("xes") {
            return String(word.dropLast(2))
        }
        if word.hasSuffix("ss") || word.hasSuffix("us") || word.hasSuffix("is") { return word }
        if word.hasSuffix("s") { return String(word.dropLast()) }
        return word
    }
}

public enum Synonyms {
    /// Everyday words mapped to the labels a classifier tends to use.
    static let groups: [[String]] = [
        ["sofa", "couch", "settee", "loveseat"],
        ["dog", "puppy", "canine", "hound"],
        ["cat", "kitten", "kitty", "feline"],
        ["car", "automobile", "vehicle", "sedan"],
        ["bike", "bicycle", "cycling"],
        ["kid", "child", "toddler", "baby", "infant"],
        ["person", "people", "adult", "crowd", "portrait"],
        ["sea", "ocean", "beach", "shore", "coast", "seaside"],
        ["sunset", "sunrise", "dusk", "dawn", "sunset_sunrise"],
        ["mountain", "hill", "peak", "summit"],
        ["food", "meal", "dish", "dinner", "lunch", "breakfast", "plate"],
        ["drink", "beverage", "cocktail", "coffee", "tea", "cup"],
        ["flower", "blossom", "bloom", "bouquet"],
        ["tree", "forest", "wood", "foliage"],
        ["snow", "winter", "ice"],
        ["plane", "airplane", "aircraft", "jet"],
        ["boat", "ship", "sailboat", "yacht"],
        ["tv", "television", "screen", "monitor"],
        ["laptop", "computer", "notebook_computer"],
        ["phone", "smartphone", "cellphone"],
        ["document", "receipt", "paper", "text", "screenshot"],
        ["bed", "bedroom"],
        ["kitchen", "cooking"],
        ["city", "cityscape", "skyline", "street", "building"],
        ["party", "celebration", "birthday"],
        ["cake", "birthday_cake", "dessert"],
        ["water", "lake", "river", "pond"],
        ["sky", "cloud", "cloudy"],
        ["night", "night_sky", "evening"],
    ]

    static let lookup: [String: Set<String>] = {
        var map: [String: Set<String>] = [:]
        for group in groups {
            for word in group {
                map[word, default: []].formUnion(group)
            }
        }
        return map
    }()

    public static func related(to word: String) -> Set<String> {
        lookup[word] ?? []
    }
}

public struct SearchEngine: Sendable {
    /// Optional word-to-word similarity in 0...1, supplied by the app from the
    /// system's on-device word embeddings. Lets "sofa" find `couch` without the
    /// table above having to list every pairing.
    public var similarity: (@Sendable (String, String) -> Double)?
    public var similarityFloor = 0.62

    public init(similarity: (@Sendable (String, String) -> Double)? = nil) {
        self.similarity = similarity
    }

    /// Photos matching every term rank above photos matching only some.
    public func search(_ query: String, in assets: [IndexedAsset], limit: Int = 200) -> [SearchHit] {
        let terms = QueryParser.terms(query)
        guard !terms.isEmpty else { return [] }

        // Work out once how well each term fits each label in the vocabulary, so
        // scoring a photo is only dictionary lookups.
        var vocabulary = Set<String>()
        for asset in assets { vocabulary.formUnion(asset.labels.keys) }
        let weights = terms.map { term in labelWeights(for: term, vocabulary: vocabulary) }

        var hits: [SearchHit] = []
        for asset in assets {
            var total = 0.0
            var matched: [String] = []
            for (index, term) in terms.enumerated() {
                var best = 0.0
                for (label, confidence) in asset.labels {
                    if let weight = weights[index][label] {
                        best = max(best, weight * Double(confidence))
                    }
                }
                if let place = asset.place?.lowercased(), place.contains(term) {
                    best = max(best, 0.85)
                }
                if !asset.text.isEmpty, containsWord(term, in: asset.text) {
                    best = max(best, 0.6)
                }
                if let day = asset.dayKey, day.hasPrefix(term) {
                    best = max(best, 0.7)
                }
                if best > 0 {
                    total += best
                    matched.append(term)
                }
            }
            guard !matched.isEmpty else { continue }
            let coverage = Double(matched.count) / Double(terms.count)
            // Squaring coverage keeps partial matches well below full ones.
            let score = (total / Double(terms.count)) * coverage * coverage
            hits.append(SearchHit(id: asset.id, score: score, matched: matched))
        }

        hits.sort { $0.score != $1.score ? $0.score > $1.score : $0.id < $1.id }
        return Array(hits.prefix(limit))
    }

    func labelWeights(for term: String, vocabulary: Set<String>) -> [String: Double] {
        let related = Synonyms.related(to: term)
        var out: [String: Double] = [:]
        for label in vocabulary {
            let lowered = label.lowercased()
            let tokens = lowered.split(separator: "_").map { QueryParser.singular(String($0)) }
            var weight = 0.0
            if lowered == term || tokens.contains(term) {
                weight = 1.0
            } else if related.contains(lowered) || tokens.contains(where: { related.contains($0) }) {
                weight = 0.85
            } else if let similarity {
                let best = tokens.map { similarity(term, $0) }.max() ?? 0
                if best >= similarityFloor { weight = 0.75 * best }
            }
            if weight > 0 { out[label] = weight }
        }
        return out
    }

    private func containsWord(_ term: String, in text: String) -> Bool {
        guard term.count >= 3 else { return false }
        return text.contains(term)
    }
}
