import Foundation

struct FotosTimelineSection: Equatable {
    let ratio: Double
    let label: String
    let shortLabel: String
}

enum FotosTimelineMath {
    static func clamp(_ value: Double) -> Double { value.isFinite ? min(1, max(0, value)) : 0 }

    static func sections(_ values: [FotosTimelineSection]) -> [FotosTimelineSection] {
        values.enumerated().filter { $0.element.ratio.isFinite }.sorted {
            $0.element.ratio == $1.element.ratio ? $0.offset < $1.offset : $0.element.ratio < $1.element.ratio
        }.map { FotosTimelineSection(ratio: clamp($0.element.ratio), label: $0.element.label, shortLabel: $0.element.shortLabel) }
    }

    static func section(at ratio: Double, in sections: [FotosTimelineSection]) -> FotosTimelineSection? {
        guard !sections.isEmpty else { return nil }
        let ratio = clamp(ratio)
        var low = 0, high = sections.count
        while low < high {
            let middle = low + (high - low) / 2
            if sections[middle].ratio <= ratio { low = middle + 1 } else { high = middle }
        }
        return sections[max(0, low - 1)]
    }
}

struct FotosTimelineRange: Equatable {
    let minimum: Double
    let maximum: Double
    var length: Double { maximum - minimum }

    init(contentHeight: Double, viewportHeight: Double, topInset: Double = 0, bottomInset: Double = 0) {
        guard [contentHeight, viewportHeight, topInset, bottomInset].allSatisfy(\.isFinite) else {
            minimum = 0; maximum = 0; return
        }
        minimum = -topInset
        maximum = max(minimum, contentHeight - viewportHeight + bottomInset)
    }
    func ratio(for offset: Double) -> Double { length > 0 ? FotosTimelineMath.clamp((offset - minimum) / length) : 0 }
    func offset(for ratio: Double) -> Double { minimum + FotosTimelineMath.clamp(ratio) * length }
    func bounded(_ offset: Double) -> Double { min(maximum, max(minimum, offset)) }
}

struct FotosTimelineDrag {
    let range: FotosTimelineRange
    let startRatio: Double
    let fingerY: Double
    let travel: Double
    func ratio(at y: Double) -> Double {
        FotosTimelineMath.clamp(startRatio + (y - fingerY) / max(1, travel))
    }
}
