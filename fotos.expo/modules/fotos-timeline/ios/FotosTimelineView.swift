import ExpoModulesCore
import UIKit

final class FotosTimelineView: ExpoView {
    let onScrubStart = EventDispatcher()
    let onScrubEnd = EventDispatcher()
    private let control = FotosTimelineControl()
    private var scrollViewTag = 0
    private weak var host: UIView?
    private var retryWork: DispatchWorkItem?
    private var retryAttempts = 0
    private static let maxRetryAttempts = 12

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .clear
        clipsToBounds = false
        addSubview(control)
        control.onScrubStart = { [weak self] ratio in self?.onScrubStart(["ratio": ratio, "cancelled": false]) }
        control.onScrubEnd = { [weak self] ratio, cancelled in self?.onScrubEnd(["ratio": ratio, "cancelled": cancelled]) }
    }

    func setScrollViewTag(_ tag: Int) {
        guard tag != scrollViewTag else { return }
        cancelRetry()
        retryAttempts = 0
        control.bind(nil); host = nil; scrollViewTag = tag
        resolveScrollView()
    }
    func setSections(_ sections: [FotosTimelineSection]) {
        control.setSections(sections)
        if control.scrollView == nil { resolveScrollView() }
    }
    func setTicks(_ ticks: [Double]) { control.setTicks(ticks) }
    func setDark(_ dark: Bool) { control.setDark(dark) }

    func resolveScrollView() {
        guard window != nil else {
            cancelRetry()
            control.bind(nil); host = nil; return
        }
        if let targetHost = scrollViewTag > 0 ? appContext?.findView(withTag: scrollViewTag, ofType: UIView.self) : nil {
            if host === targetHost, let target = control.scrollView,
               target === targetHost || target.isDescendant(of: targetHost) {
                cancelRetry()
                control.refresh()
                return
            }
            if let scrollView = Self.scrollView(in: targetHost) {
                cancelRetry()
                retryAttempts = 0
                host = targetHost
                control.bind(scrollView)
                return
            }
        }
        // Fallback strictly within our own container (`superview`, i.e. the gallery
        // list wrapper), never scanning the window or another screen.
        if let container = superview {
            if host === container, let target = control.scrollView,
               target.isDescendant(of: container), !target.isDescendant(of: self) {
                cancelRetry()
                control.refresh()
                return
            }
            if let scrollView = Self.scrollView(in: container, excluding: self) {
                cancelRetry()
                retryAttempts = 0
                host = container
                control.bind(scrollView)
                return
            }
        }
        control.bind(nil); host = nil
        scheduleResolveRetry()
    }

    private func scheduleResolveRetry() {
        guard retryWork == nil, window != nil, retryAttempts < Self.maxRetryAttempts else { return }
        retryAttempts += 1
        let delay = retryAttempts <= 4 ? 0.05 : 0.2
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.retryWork = nil
            self.resolveScrollView()
        }
        retryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func cancelRetry() {
        retryWork?.cancel()
        retryWork = nil
    }

    static func scrollView(in target: UIView, excluding excluded: UIView? = nil) -> UIScrollView? {
        if target === excluded { return nil }
        if let scrollView = target as? UIScrollView { return scrollView }
        var level = target.subviews.filter { $0 !== excluded }
        while !level.isEmpty {
            for view in level { if let scrollView = view as? UIScrollView { return scrollView } }
            level = level.flatMap(\.subviews).filter { $0 !== excluded }
        }
        return nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        control.frame = bounds
        resolveScrollView()
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            cancelRetry()
            control.bind(nil); host = nil
        } else {
            retryAttempts = 0
            resolveScrollView()
        }
    }
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.01 else { return nil }
        return control.hitTest(convert(point, to: control), with: event)
    }

    deinit { cancelRetry() }
}
