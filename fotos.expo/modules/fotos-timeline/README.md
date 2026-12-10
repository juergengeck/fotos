# Fotos native timeline

App-owned local Expo module `FotosTimeline`. The view accepts `scrollViewTag`,
`sections: [{ratio, label, shortLabel}]`, `ticks: number[]` and `dark: boolean`.
Both `onScrubStart` and `onScrubEnd` contain `{ratio, cancelled}`. There are no
movement events to JavaScript. Bind the actual Fabric scroll-view host tag;
lookup is restricted to that host's subtree.

UIKit controls handle rail taps/drags and grip hold/drag/tap-to-top. The native
scroll range and input geometry freeze at touch-down. Movement changes the
scroll offset, marker, dock and binary-searched date in the same callback.
Cancellation restores the initial offset, clamped to the remaining range.
KVO observes external scrolling/content-size changes without replacing the
React Native delegate. Unmounting and rebinding cancel tracking and detach KVO.
The viewport overlay only hits its rail and grip; gallery touches pass through.

Stable view identifiers are `FotosTimeline.rail`, `FotosTimeline.grip` and
`FotosTimeline.marker`. The marker is a 22×3.5 point UIView, so instrumentation
can distinguish its model geometry from Core Animation presentation geometry.

Run platform-independent geometry tests with `swift test` (5 tests). Run the
geometry and UIKit control regression suite on an isolated simulator with:

```sh
./test-ios.sh <simulator-UDID>
```

This entry point needs Xcode and XcodeGen. It generates an ordinary XCTest
framework/test host project in a temporary directory, tests the production
geometry/control sources, and prints its `.xcresult` location. No private
compilation flags, changes to the Fotos app target, or checked-in build outputs
are required. The UIKit tests cover synchronous seek/marker updates, immediate
reversal, duplicate-command suppression, frozen ranges/dates, cancellation,
transparent hit testing, delegate preservation, hold/tap behavior and native
accessibility adjustment.
