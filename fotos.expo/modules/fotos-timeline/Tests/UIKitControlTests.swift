#if canImport(UIKit)
import UIKit
import XCTest
@testable import FotosTimelineCore

@MainActor
final class UIKitControlTests: XCTestCase {
    private final class Scroll: UIScrollView {
        var commands = 0
        override func setContentOffset(_ contentOffset: CGPoint, animated: Bool) {
            commands += 1
            super.setContentOffset(contentOffset, animated: animated)
        }
    }
    private final class Delegate: NSObject, UIScrollViewDelegate {}
    private func fixture() -> (FotosTimelineControl, Scroll) {
        let scroll = Scroll(frame: CGRect(x: 0, y: 0, width: 300, height: 500))
        scroll.contentSize = CGSize(width: 300, height: 2500)
        scroll.contentOffset.y = 400
        let control = FotosTimelineControl(frame: scroll.bounds)
        control.setSections([.init(ratio: 0, label: "newest", shortLabel: "N"), .init(ratio: 0.5, label: "middle", shortLabel: "M")])
        control.bind(scroll)
        control.layoutIfNeeded()
        scroll.commands = 0
        return (control, scroll)
    }
    private func railPoint(_ control: FotosTimelineControl, ratio: CGFloat) -> CGPoint {
        control.rail.convert(CGPoint(x: 22, y: 86 * ratio), to: control)
    }
    private func gripPoint(_ control: FotosTimelineControl) -> CGPoint {
        CGPoint(x: control.grip.frame.midX, y: control.grip.frame.midY)
    }
    private func enterScrubMode(_ control: FotosTimelineControl) {
        let point = gripPoint(control)
        XCTAssertTrue(control.begin(.grip, at: point))
        let held = expectation(description: "native hold deadline")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { held.fulfill() }
        wait(for: [held], timeout: 3)
        XCTAssertFalse(control.card.isHidden)
        control.end(at: point)
    }
    func testIdleParksGripAtBottomAndHidesScaleCardEvenAtTop() {
        let (control, scroll) = fixture()
        scroll.contentOffset.y = 0
        control.refresh()
        XCTAssertFalse(control.grip.isHidden)
        XCTAssertTrue(control.card.isHidden)
        XCTAssertEqual(control.grip.frame.maxY, 488, accuracy: 0.01)
        XCTAssertTrue(control.hitTest(gripPoint(control), with: nil) === control.grip)
        XCTAssertNil(control.hitTest(railPoint(control, ratio: 0.5), with: nil))
        XCTAssertFalse(control.begin(.rail, at: railPoint(control, ratio: 0.5)))
    }
    func testRailAndReversalUpdateNativeOffsetAndModelMarkerBeforeReturning() {
        let (control, scroll) = fixture()
        enterScrubMode(control)
        scroll.commands = 0
        let start = railPoint(control, ratio: 0.5)
        XCTAssertTrue(control.begin(.rail, at: start))
        XCTAssertEqual(scroll.contentOffset.y, 1000, accuracy: 0.01)
        control.move(to: CGPoint(x: start.x, y: start.y + 17.2))
        XCTAssertEqual(scroll.contentOffset.y, 1400, accuracy: 0.01)
        XCTAssertEqual(control.marker.frame.midY, 60.2, accuracy: 0.01)
        control.move(to: CGPoint(x: start.x, y: start.y - 17.2))
        XCTAssertEqual(scroll.contentOffset.y, 600, accuracy: 0.01)
        XCTAssertEqual(control.marker.frame.midY, 25.8, accuracy: 0.01)
        control.end(at: CGPoint(x: start.x, y: start.y - 17.2))
    }
    func testIdenticalMovesDoNotIssueAnotherOffsetCommand() {
        let (control, scroll) = fixture()
        enterScrubMode(control)
        let point = railPoint(control, ratio: 0.5)
        control.begin(.rail, at: point)
        let commands = scroll.commands
        control.move(to: point); control.move(to: point)
        XCTAssertEqual(scroll.commands, commands)
        control.end(at: point)
    }
    func testFrozenRangeAndDateSnapshotSurviveContentAndPropUpdates() {
        let (control, scroll) = fixture()
        enterScrubMode(control)
        let point = railPoint(control, ratio: 0.5)
        control.begin(.rail, at: point)
        scroll.contentSize.height = 4500
        control.setSections([.init(ratio: 0, label: "changed", shortLabel: "C")])
        control.move(to: CGPoint(x: point.x, y: point.y + 34.4))
        XCTAssertEqual(scroll.contentOffset.y, 1800, accuracy: 0.01)
        XCTAssertTrue(control.rail.accessibilityValue?.contains("middle") == true)
        control.end(at: CGPoint(x: point.x, y: point.y + 34.4))
        XCTAssertTrue(control.rail.accessibilityValue?.contains("changed") == true)
    }
    func testCancelAndUnbindingRestoreOriginalOffsetAndEmitExactlyOneEnd() {
        let (control, scroll) = fixture()
        enterScrubMode(control)
        var ends: [Bool] = []
        control.onScrubEnd = { _, cancelled in ends.append(cancelled) }
        control.begin(.rail, at: railPoint(control, ratio: 0.9))
        XCTAssertGreaterThan(scroll.contentOffset.y, 1000)
        control.bind(nil)
        XCTAssertEqual(scroll.contentOffset.y, 400)
        XCTAssertEqual(ends, [true])
        control.cancelInput()
        XCTAssertEqual(ends, [true])
    }
    func testOnlyControlsHitTestAndRNDelegateIsPreserved() {
        let (control, scroll) = fixture()
        let delegate = Delegate(); scroll.delegate = delegate
        XCTAssertNil(control.hitTest(CGPoint(x: 10, y: 250), with: nil))
        XCTAssertTrue(control.hitTest(gripPoint(control), with: nil) === control.grip)
        XCTAssertNil(control.hitTest(railPoint(control, ratio: 0.5), with: nil))
        enterScrubMode(control)
        let point = railPoint(control, ratio: 0.5)
        XCTAssertTrue(control.hitTest(point, with: nil) === control.rail)
        control.begin(.rail, at: point); control.end(at: point)
        XCTAssertTrue(scroll.delegate === delegate)
    }
    func testGripDragReversesAndEmitsNoMovementEventsToJS() {
        let (control, scroll) = fixture()
        var starts = 0, ends = 0
        control.onScrubStart = { _ in starts += 1 }; control.onScrubEnd = { _, _ in ends += 1 }
        let point = gripPoint(control)
        control.begin(.grip, at: point)
        // 500pt viewport - 20pt margins - 200pt dock = 280pt travel.
        control.move(to: CGPoint(x: point.x, y: point.y + 112))
        XCTAssertFalse(control.card.isHidden)
        XCTAssertEqual(scroll.contentOffset.y, 1200, accuracy: 0.01)
        control.move(to: CGPoint(x: point.x, y: point.y - 28))
        XCTAssertEqual(scroll.contentOffset.y, 200, accuracy: 0.01)
        XCTAssertEqual(starts, 1); XCTAssertEqual(ends, 0)
        control.end(at: CGPoint(x: point.x, y: point.y - 28))
        XCTAssertEqual(ends, 1)
    }
    func testShortGripTapGoesToTopAndAccessibilityStepsSeekNatively() {
        let (control, scroll) = fixture()
        control.rail.accessibilityIncrement()
        XCTAssertEqual(scroll.contentOffset.y, 500, accuracy: 0.01)
        let point = gripPoint(control)
        control.begin(.grip, at: point); control.end(at: point)
        XCTAssertEqual(scroll.contentOffset.y, 0)
        XCTAssertTrue(control.card.isHidden)
        XCTAssertEqual(control.grip.accessibilityLabel, "Scroll to top")
    }
    func testNativeHoldEntersScrubModeAndFollowingTapExits() {
        let (control, scroll) = fixture()
        let point = gripPoint(control)
        control.begin(.grip, at: point)
        let held = expectation(description: "native hold deadline")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { held.fulfill() }
        wait(for: [held], timeout: 3)
        XCTAssertEqual(control.grip.accessibilityLabel, "Scrub gallery")
        XCTAssertFalse(control.card.isHidden)
        control.end(at: point)
        XCTAssertEqual(scroll.contentOffset.y, 400)
        let second = gripPoint(control)
        control.begin(.grip, at: second); control.end(at: second)
        XCTAssertEqual(control.grip.accessibilityLabel, "Scroll to top")
        XCTAssertTrue(control.card.isHidden)
        XCTAssertEqual(control.grip.frame.maxY, 488, accuracy: 0.01)
    }
    func testScrubModeAutoDismissesAfterReleaseAndReturnsGripToBottom() {
        let (control, scroll) = fixture()
        control.scrubDismissDelay = 0.05
        let point = gripPoint(control)
        XCTAssertTrue(control.begin(.grip, at: point))
        control.move(to: CGPoint(x: point.x, y: point.y - 28))
        XCTAssertFalse(control.card.isHidden)
        XCTAssertEqual(scroll.contentOffset.y, 200, accuracy: 0.01)
        control.end(at: CGPoint(x: point.x, y: point.y - 28))
        XCTAssertFalse(control.card.isHidden)
        let dismissed = expectation(description: "auto dismiss scrub")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { dismissed.fulfill() }
        wait(for: [dismissed], timeout: 2)
        XCTAssertEqual(scroll.contentOffset.y, 200, accuracy: 0.01)
        XCTAssertTrue(control.card.isHidden)
        XCTAssertEqual(control.grip.accessibilityLabel, "Scroll to top")
        XCTAssertEqual(control.grip.frame.maxY, 488, accuracy: 0.01)
    }
    func testViewportBoundsShrinkRevealsPreviouslyHiddenScrubber() {
        let scroll = Scroll(frame: CGRect(x: 0, y: 0, width: 300, height: 600))
        scroll.contentSize = CGSize(width: 300, height: 620)
        let control = FotosTimelineControl(frame: scroll.bounds)
        control.setSections([.init(ratio: 0, label: "newest", shortLabel: "N"), .init(ratio: 1, label: "oldest", shortLabel: "O")])
        control.bind(scroll)
        XCTAssertNil(control.hitTest(gripPoint(control), with: nil))
        scroll.bounds = CGRect(x: 0, y: 0, width: 300, height: 400)
        XCTAssertTrue(control.hitTest(gripPoint(control), with: nil) === control.grip)
        XCTAssertTrue(control.card.isHidden)
    }
}
#endif
