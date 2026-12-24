import UIKit

/// Every input step updates UIKit geometry, date and the bound native scroll
/// offset synchronously. There is no JS, animation-frame or display-link driver.
final class FotosTimelineControl: UIView {
    enum Part { case rail, grip }
    private struct Tracking {
        let part: Part
        let drag: FotosTimelineDrag
        let originalOffset: CGPoint
        let originalMode: Bool
        let track: CGRect
        let dockY: CGFloat
        let sections: [FotosTimelineSection]
        var entered: Bool
        var moved: Bool
    }

    var onScrubStart: ((Double) -> Void)?
    var onScrubEnd: ((Double, Bool) -> Void)?
    var scrubDismissDelay: TimeInterval = 1.5
    var longTapDismissDelay: TimeInterval = 3.0
    private(set) weak var scrollView: UIScrollView?
    private var observations: [NSKeyValueObservation] = []
    private var sections: [FotosTimelineSection] = []
    private var ticks: [Double] = []
    private var tracking: Tracking?
    private var hold: DispatchWorkItem?
    private var dismissScrub: DispatchWorkItem?
    private var scrubMode = false
    private var ratio = 0.0
    private var dark = false
    private var paintedStyle = -1
    private var displayedIcon = -1
    private var previousBounds = CGRect.zero
    private var lastScrollBoundsSize = CGSize.zero
    private var cachedCalloutText: String?
    private var cachedCalloutIntrinsicWidth: CGFloat = 80
    private var cachedAccessibilityLabel: String?
    private var cachedAccessibilityPercent: Int = -1
    private let railHeight: CGFloat = 86
    private let cardHeight: CGFloat = 148
    private var dockHeight: CGFloat { 44 + 8 + cardHeight }
    let card = UIView()
    private let activeDate = UILabel()
    private let firstDate = UILabel()
    private let lastDate = UILabel()
    private let callout = UILabel()
    private let gripImage = UIImageView()
    private let centerLine = UIView()
    private let ticksLayer = CAShapeLayer()
    let marker = UIView()
    private(set) lazy var rail = FotosTimelinePart(owner: self, part: .rail)
    private(set) lazy var grip = FotosTimelinePart(owner: self, part: .grip)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        clipsToBounds = false
        addSubview(card)
        addSubview(grip)
        card.addSubview(activeDate); card.addSubview(firstDate); card.addSubview(lastDate); card.addSubview(rail)
        rail.addSubview(centerLine); rail.layer.addSublayer(ticksLayer); rail.addSubview(marker)
        addSubview(callout); grip.addSubview(gripImage)
        for view in [activeDate, firstDate, lastDate, callout, gripImage, centerLine, marker] { view.isUserInteractionEnabled = false }
        // Explicit accessibility elements preserve the two native controls while
        // the surrounding full-viewport overlay remains transparent to input.
        accessibilityElements = [grip, rail]
        rail.accessibilityIdentifier = "FotosTimeline.rail"
        rail.accessibilityLabel = "Gallery timeline"
        rail.accessibilityTraits = .adjustable
        grip.accessibilityIdentifier = "FotosTimeline.grip"
        grip.accessibilityTraits = .button
        grip.accessibilityHint = "Tap to scroll to top, or hold and drag to scrub timeline"
        marker.accessibilityIdentifier = "FotosTimeline.marker"
        marker.isAccessibilityElement = false
        gripImage.frame = CGRect(x: 12, y: 12, width: 20, height: 20)
        activeDate.frame = CGRect(x: 4, y: 8, width: 48, height: 12)
        firstDate.frame = CGRect(x: 4, y: 24, width: 48, height: 11)
        rail.frame = CGRect(x: 6, y: 39, width: 44, height: railHeight)
        lastDate.frame = CGRect(x: 4, y: 129, width: 48, height: 11)
        centerLine.frame = CGRect(x: 21.25, y: 0, width: 1.5, height: railHeight)
        ticksLayer.frame = CGRect(x: 0, y: 0, width: 44, height: railHeight)
        activeDate.font = .systemFont(ofSize: 10, weight: .bold)
        firstDate.font = .systemFont(ofSize: 9, weight: .semibold)
        lastDate.font = firstDate.font
        for label in [activeDate, firstDate, lastDate] {
            label.textAlignment = .center; label.adjustsFontSizeToFitWidth = true; label.minimumScaleFactor = 0.75
        }
        callout.font = .systemFont(ofSize: 13, weight: .bold)
        callout.textColor = .white; callout.textAlignment = .center
        callout.layer.cornerRadius = 16; callout.clipsToBounds = true; callout.isHidden = true
        card.layer.cornerRadius = 16; card.layer.borderWidth = 1
        grip.layer.cornerRadius = 22; grip.layer.borderWidth = 1
        grip.layer.shadowOpacity = 0.16; grip.layer.shadowRadius = 6; grip.layer.shadowOffset = CGSize(width: 0, height: 3)
        marker.layer.cornerRadius = 1.75; marker.layer.shadowOpacity = 0.55; marker.layer.shadowRadius = 6
        centerLine.layer.cornerRadius = 0.75
        ticksLayer.lineWidth = 1.5; ticksLayer.lineCap = .round; ticksLayer.fillColor = nil
        card.isHidden = true
        grip.isHidden = true
        applyColors()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func setSections(_ values: [FotosTimelineSection]) { sections = FotosTimelineMath.sections(values); synchronize() }
    func setTicks(_ values: [Double]) {
        ticks = values.filter(\.isFinite).map(FotosTimelineMath.clamp)
        let path = UIBezierPath()
        for tick in ticks {
            let y = CGFloat(tick) * railHeight
            path.move(to: CGPoint(x: 17, y: y)); path.addLine(to: CGPoint(x: 27, y: y))
        }
        ticksLayer.path = path.cgPath
    }
    func setDark(_ value: Bool) { dark = value; applyColors(); render() }

    func bind(_ target: UIScrollView?) {
        guard scrollView !== target else { return }
        cancelInput()
        observations.forEach { $0.invalidate() }; observations.removeAll()
        scrollView = target
        lastScrollBoundsSize = target?.bounds.size ?? .zero
        if let target {
            observations = [
                target.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in self?.observedScrollChange() },
                target.observe(\.contentSize, options: [.new]) { [weak self] _, _ in self?.observedScrollChange() },
                target.observe(\.bounds, options: [.new]) { [weak self] scroll, _ in
                    guard let self else { return }
                    let nextSize = scroll.bounds.size
                    guard nextSize != self.lastScrollBoundsSize else { return }
                    self.lastScrollBoundsSize = nextSize
                    self.observedScrollChange()
                },
                target.observe(\.contentInset, options: [.new]) { [weak self] _, _ in self?.observedScrollChange() }
            ]
        }
        synchronize()
    }

    func refresh() {
        if tracking == nil { synchronize() } else { render() }
    }

    private func observedScrollChange() {
        if !Thread.isMainThread { DispatchQueue.main.async { [weak self] in self?.observedScrollChange() }; return }
        // Includes synchronous KVO generated by our own setContentOffset call.
        guard tracking == nil else { return }
        synchronize()
    }

    private func range() -> FotosTimelineRange {
        guard let scrollView else { return FotosTimelineRange(contentHeight: 0, viewportHeight: 0) }
        return FotosTimelineRange(contentHeight: Double(scrollView.contentSize.height), viewportHeight: Double(scrollView.bounds.height),
            topInset: Double(scrollView.adjustedContentInset.top), bottomInset: Double(scrollView.adjustedContentInset.bottom))
    }

    private func synchronize() {
        guard tracking == nil else { return }
        if scrubMode, let scrollView, scrollView.isDragging || scrollView.isTracking {
            scrubMode = false
            cancelDismissScrub()
        }
        ratio = range().ratio(for: Double(scrollView?.contentOffset.y ?? 0))
        let available = scrollView != nil && range().length > 40 && !sections.isEmpty
        if !available {
            scrubMode = false
            cancelDismissScrub()
        }
        grip.isHidden = !available
        card.isHidden = !available || !scrubMode
        rail.isAccessibilityElement = !card.isHidden
        if !available || !scrubMode { callout.isHidden = true }
        render()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds != previousBounds {
            previousBounds = bounds
            cancelInput() // A viewport rotation cannot keep old touch geometry.
        }
        if tracking == nil { synchronize() } else { render() }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { bind(nil) }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.01 else { return nil }
        if !grip.isHidden, grip.frame.contains(point) { return grip }
        let local = convert(point, to: rail)
        if !card.isHidden, rail.bounds.contains(local) { return rail }
        return nil
    }

    private var liveTrack: CGRect { bounds.inset(by: UIEdgeInsets(top: 8, left: 8, bottom: 12, right: 8)) }
    private var activeSections: [FotosTimelineSection] { tracking?.sections ?? sections }
    private func render() {
        let track = tracking?.track ?? liveTrack
        let travel = max(0, track.height - dockHeight)
        let dockY: CGFloat
        if scrubMode {
            dockY = tracking?.part == .rail ? tracking!.dockY : track.minY + CGFloat(ratio) * travel
        } else {
            dockY = max(track.minY, track.maxY - 44)
        }
        let x = track.maxX - 56
        UIView.performWithoutAnimation {
            let gripFrame = CGRect(x: x + 6, y: dockY, width: 44, height: 44)
            if grip.frame != gripFrame { grip.frame = gripFrame }
            let cardFrame = CGRect(x: x, y: dockY + 52, width: 56, height: cardHeight)
            if card.frame != cardFrame { card.frame = cardFrame }
            let markerFrame = CGRect(x: 11, y: CGFloat(ratio) * railHeight - 1.75, width: 22, height: 3.5)
            if marker.frame != markerFrame { marker.frame = markerFrame }
            let selected = FotosTimelineMath.section(at: ratio, in: activeSections)
            if activeDate.text != selected?.shortLabel { activeDate.text = selected?.shortLabel }
            if firstDate.text != activeSections.first?.shortLabel { firstDate.text = activeSections.first?.shortLabel }
            if lastDate.text != activeSections.last?.shortLabel { lastDate.text = activeSections.last?.shortLabel }
            if selected?.label != cachedCalloutText {
                cachedCalloutText = selected?.label
                callout.text = selected?.label
                cachedCalloutIntrinsicWidth = selected == nil ? 80 : max(80, callout.intrinsicContentSize.width + 24)
            }
            let width = min(max(0, x - track.minX - 8), cachedCalloutIntrinsicWidth)
            let calloutFrame = CGRect(x: x - width - 8, y: dockY + (dockHeight - 32) / 2, width: width, height: 32)
            if callout.frame != calloutFrame { callout.frame = calloutFrame }
            let percent = Int((ratio * 100).rounded())
            if selected?.label != cachedAccessibilityLabel || percent != cachedAccessibilityPercent {
                cachedAccessibilityLabel = selected?.label
                cachedAccessibilityPercent = percent
                rail.accessibilityValue = selected.map { "\($0.label), \(percent) percent" }
            }
            let iconKind = scrubMode ? 2 : (ratio <= 0.005 ? 1 : 0)
            if displayedIcon != iconKind {
                displayedIcon = iconKind
                grip.accessibilityLabel = scrubMode ? "Scrub gallery" : "Scroll to top"
                gripImage.image = UIImage(systemName: iconKind == 0 ? "arrow.up" : "chevron.up.chevron.down")
            }
        }
        applyColors()
    }

    private func applyColors() {
        let style = (dark ? 1 : 0) + (scrubMode ? 2 : 0) + (tracking != nil ? 4 : 0)
        guard style != paintedStyle else { return }
        paintedStyle = style
        let accent = UIColor(red: 220 / 255, green: 38 / 255, blue: 38 / 255, alpha: 1)
        let primary: UIColor = dark ? .init(white: 0.96, alpha: 1) : .init(white: 0.09, alpha: 1)
        let border: UIColor = dark ? .init(white: 1, alpha: 0.15) : .init(white: 0.1, alpha: 0.14)
        let surface: UIColor = dark ? .init(white: 0.10, alpha: 0.94) : .init(white: 1, alpha: 0.94)
        card.backgroundColor = surface; card.layer.borderColor = tracking != nil ? accent.cgColor : border.cgColor
        grip.backgroundColor = scrubMode ? accent : surface
        grip.layer.borderColor = scrubMode ? accent.cgColor : border.cgColor
        gripImage.tintColor = scrubMode ? .white : primary
        activeDate.textColor = primary; firstDate.textColor = primary.withAlphaComponent(0.65); lastDate.textColor = firstDate.textColor
        marker.backgroundColor = accent; marker.layer.shadowColor = accent.cgColor
        centerLine.backgroundColor = primary.withAlphaComponent(0.2)
        ticksLayer.strokeColor = primary.withAlphaComponent(0.4).cgColor
        callout.backgroundColor = UIColor(white: dark ? 0.08 : 0.09, alpha: 0.94)
    }

    @discardableResult
    func begin(_ part: Part, at point: CGPoint) -> Bool {
        guard tracking == nil, let scrollView, !grip.isHidden, (part == .grip || !card.isHidden), range().length > 40 else { return false }
        cancelDismissScrub()
        let nativeRange = range(), current = nativeRange.ratio(for: Double(scrollView.contentOffset.y))
        let railFrame = rail.convert(rail.bounds, to: self)
        let start = part == .rail ? FotosTimelineMath.clamp(Double((point.y - railFrame.minY) / railHeight)) : current
        let travel = part == .rail ? railHeight : max(1, liveTrack.height - dockHeight)
        tracking = Tracking(part: part, drag: FotosTimelineDrag(range: nativeRange, startRatio: start, fingerY: Double(point.y), travel: Double(travel)),
            originalOffset: scrollView.contentOffset, originalMode: scrubMode, track: liveTrack, dockY: grip.frame.minY,
            sections: sections, entered: part == .rail || scrubMode, moved: false)
        onScrubStart?(current)
        if part == .rail {
            callout.isHidden = false
            seek(start, in: nativeRange)
        } else if scrubMode {
            callout.isHidden = false
        } else {
            let work = DispatchWorkItem { [weak self] in
                guard let self, var state = self.tracking, state.part == .grip else { return }
                state.entered = true; self.tracking = state; self.scrubMode = true
                self.card.isHidden = false
                self.rail.isAccessibilityElement = true
                self.callout.isHidden = false
                self.render()
            }
            hold = work; DispatchQueue.main.asyncAfter(deadline: .now() + 0.260, execute: work)
        }
        render()
        return true
    }

    func move(to point: CGPoint) {
        guard var state = tracking else { return }
        let distance = Double(point.y) - state.drag.fingerY
        if abs(distance) > 6 {
            state.moved = true
            if !state.entered {
                hold?.cancel(); hold = nil
                state.entered = true
                scrubMode = true
                card.isHidden = false
                rail.isAccessibilityElement = true
                callout.isHidden = false
            }
        }
        tracking = state
        if state.entered { seek(state.drag.ratio(at: Double(point.y)), in: state.drag.range) }
    }

    func end(at point: CGPoint) {
        guard tracking != nil else { return }
        move(to: point)
        guard let state = tracking else { return }
        hold?.cancel(); hold = nil
        if state.part == .grip {
            if !state.entered { seek(0, in: state.drag.range); scrubMode = false }
            else if state.originalMode && !state.moved { scrubMode = false }
        }
        tracking = nil
        synchronize()
        if scrubMode {
            let delay = (state.part == .grip && !state.moved) ? longTapDismissDelay : scrubDismissDelay
            scheduleDismissScrub(after: delay)
        } else {
            cancelDismissScrub()
            callout.isHidden = true
        }
        onScrubEnd?(ratio, false)
    }

    func cancelInput() {
        guard let state = tracking else { return }
        hold?.cancel(); hold = nil
        if let scrollView {
            let restore = CGPoint(x: state.originalOffset.x, y: CGFloat(range().bounded(Double(state.originalOffset.y))))
            if scrollView.contentOffset != restore { scrollView.setContentOffset(restore, animated: false) }
        }
        scrubMode = state.originalMode; tracking = nil
        synchronize()
        if scrubMode { scheduleDismissScrub(after: scrubDismissDelay) }
        else { cancelDismissScrub(); callout.isHidden = true }
        onScrubEnd?(ratio, true)
    }

    private func seek(_ value: Double, in nativeRange: FotosTimelineRange) {
        ratio = FotosTimelineMath.clamp(value)
        if let scrollView {
            let y = CGFloat(nativeRange.offset(for: ratio))
            if abs(scrollView.contentOffset.y - y) > 0.01 {
                scrollView.setContentOffset(CGPoint(x: scrollView.contentOffset.x, y: y), animated: false)
            }
        }
        render()
    }

    private func cancelDismissScrub() {
        dismissScrub?.cancel()
        dismissScrub = nil
    }

    private func scheduleDismissScrub(after delay: TimeInterval) {
        callout.isHidden = false
        cancelDismissScrub()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.tracking == nil, self.scrubMode else { return }
            self.dismissScrub = nil
            self.scrubMode = false
            self.synchronize()
        }
        dismissScrub = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, delay), execute: work)
    }

    func accessibleStep(_ amount: Double) {
        guard let scrollView, range().length > 40 else { return }
        cancelInput()
        let nativeRange = range(), current = nativeRange.ratio(for: Double(scrollView.contentOffset.y))
        onScrubStart?(current)
        seek(current + amount, in: nativeRange)
        synchronize()
        if scrubMode { scheduleDismissScrub(after: scrubDismissDelay) }
        onScrubEnd?(ratio, false)
    }
    func accessibleActivateGrip() {
        guard let scrollView else { return }
        if scrubMode {
            cancelDismissScrub()
            scrubMode = false
            synchronize()
            return
        }
        let nativeRange = range()
        onScrubStart?(nativeRange.ratio(for: Double(scrollView.contentOffset.y)))
        seek(0, in: nativeRange); synchronize(); onScrubEnd?(ratio, false)
    }

    deinit { hold?.cancel(); dismissScrub?.cancel(); observations.forEach { $0.invalidate() } }
}

final class FotosTimelinePart: UIControl {
    private weak var owner: FotosTimelineControl?
    private let part: FotosTimelineControl.Part
    init(owner: FotosTimelineControl, part: FotosTimelineControl.Part) {
        self.owner = owner; self.part = part
        super.init(frame: .zero)
        isAccessibilityElement = true; isExclusiveTouch = true
        backgroundColor = .clear
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func beginTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        guard let owner else { return false }
        return owner.begin(part, at: touch.location(in: owner))
    }
    override func continueTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        guard let owner else { return false }
        owner.move(to: touch.location(in: owner)); return true
    }
    override func endTracking(_ touch: UITouch?, with event: UIEvent?) {
        if let owner, let touch { owner.end(at: touch.location(in: owner)) }
        else { owner?.cancelInput() }
    }
    override func cancelTracking(with event: UIEvent?) { owner?.cancelInput(); super.cancelTracking(with: event) }
    override func accessibilityIncrement() { owner?.accessibleStep(0.05) }
    override func accessibilityDecrement() { owner?.accessibleStep(-0.05) }
    override func accessibilityActivate() -> Bool {
        if part == .grip { owner?.accessibleActivateGrip() } else { owner?.accessibleStep(0) }
        return owner != nil
    }
}
