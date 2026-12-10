import ExpoModulesCore

public final class FotosTimelineModule: Module {
    public func definition() -> ModuleDefinition {
        Name("FotosTimeline")
        View(FotosTimelineView.self) {
            Events("onScrubStart", "onScrubEnd")
            Prop("scrollViewTag") { (view: FotosTimelineView, tag: Int?) in
                view.setScrollViewTag(tag ?? 0)
            }
            Prop("sections") { (view: FotosTimelineView, values: [[String: Any]]) in
                view.setSections(values.compactMap { entry in
                    guard let label = entry["label"] as? String,
                          let shortLabel = entry["shortLabel"] as? String else { return nil }
                    let ratio = (entry["ratio"] as? NSNumber)?.doubleValue
                        ?? (entry["ratio"] as? Double)
                        ?? 0
                    return FotosTimelineSection(ratio: ratio, label: label, shortLabel: shortLabel)
                })
            }
            Prop("ticks") { (view: FotosTimelineView, values: [Double]) in view.setTicks(values) }
            Prop("dark") { (view: FotosTimelineView, dark: Bool) in view.setDark(dark) }
            OnViewDidUpdateProps { (view: FotosTimelineView) in view.resolveScrollView() }
        }
    }
}
