import XCTest
@testable import FotosTimelineCore

final class GeometryTests: XCTestCase {
    func testNativeRangeIncludesInsetsAndClampsRatios() {
        let range = FotosTimelineRange(contentHeight: 2500, viewportHeight: 500, topInset: 20, bottomInset: 30)
        XCTAssertEqual(range.minimum, -20)
        XCTAssertEqual(range.maximum, 2030)
        XCTAssertEqual(range.offset(for: 0.5), 1005)
        XCTAssertEqual(range.ratio(for: -20), 0)
        XCTAssertEqual(range.ratio(for: 2030), 1)
        XCTAssertEqual(range.offset(for: 2), 2030)
        XCTAssertEqual(range.bounded(-100), -20)
    }
    func testShortAndInvalidNativeContentHaveNoTravel() {
        XCTAssertEqual(FotosTimelineRange(contentHeight: 100, viewportHeight: 500).length, 0)
        XCTAssertEqual(FotosTimelineRange(contentHeight: .infinity, viewportHeight: 500).length, 0)
        XCTAssertEqual(FotosTimelineMath.clamp(.nan), 0)
    }
    func testBinarySearchSelectsLatestSectionAtAndBetweenBoundaries() {
        let sections = FotosTimelineMath.sections([
            .init(ratio: 0.5, label: "middle", shortLabel: "M"),
            .init(ratio: 0, label: "newest", shortLabel: "N"),
            .init(ratio: 1, label: "oldest", shortLabel: "O")
        ])
        for (ratio, label) in [(0.0, "newest"), (0.499, "newest"), (0.5, "middle"), (0.99, "middle"), (1.0, "oldest")] {
            XCTAssertEqual(FotosTimelineMath.section(at: ratio, in: sections)?.label, label)
        }
        XCTAssertNil(FotosTimelineMath.section(at: 0.5, in: []))
    }
    func testInvalidSectionsAreRemovedAndDuplicateBoundaryUsesLastEntry() {
        let sections = FotosTimelineMath.sections([
            .init(ratio: .nan, label: "invalid", shortLabel: ""),
            .init(ratio: 0, label: "first", shortLabel: ""),
            .init(ratio: 0, label: "last", shortLabel: "")
        ])
        XCTAssertEqual(sections.count, 2)
        XCTAssertEqual(FotosTimelineMath.section(at: 0, in: sections)?.label, "last")
    }
    func testFrozenDragReversesImmediatelyWithoutUsingChangedRange() {
        let original = FotosTimelineRange(contentHeight: 2500, viewportHeight: 500)
        let drag = FotosTimelineDrag(range: original, startRatio: 0.5, fingerY: 100, travel: 100)
        XCTAssertEqual(drag.range.offset(for: drag.ratio(at: 140)), 1800)
        XCTAssertEqual(drag.range.offset(for: drag.ratio(at: 70)), 400)
        XCTAssertEqual(drag.range.offset(for: drag.ratio(at: -100)), 0)
        XCTAssertEqual(drag.range.offset(for: drag.ratio(at: 1000)), 2000)
    }
}
