# fotos-range-server

App-owned native loopback HTTP/1.1 transport for Fotos on-demand media
streaming (Fire TV video / uncached HD photos served from the paired sender).

## Split of responsibilities

- **TypeScript stays the single implementation** of protocol logic
  (`@refinio/fotos.core/range-server`: token leases, `handleRequestHead`,
  206/416/410 mapping). The JS adapter
  (`fotos.expo/ios-ui/services/nativeRangeServer.ts`) drives everything.
- **Native code owns TCP only**: bind 127.0.0.1 on an ephemeral port, read
  one bounded request head (64 KiB cap), relay it to JS, write one response
  head plus the exact requested bytes, close. No bytes touch disk; no
  loopback-external socket is ever accepted.

## Layout

- `ios/FotosRangeServerCore.swift` — pure-Swift core (no Expo import).
- `ios/FotosRangeServerModule.swift` — Expo bridge (`serve` / `respond` /
  `revoke`, `onConnectionHead` event).
- `android/src/main/java/expo/modules/fotosrangeserver/LoopbackRangeServer.kt` —
  pure-JVM core (no Android/Expo imports).
- `android/src/main/java/.../FotosRangeServerModule.kt` — Expo bridge.
- `Tests/LoopbackRangeServerTests.swift` — XCTest over real 127.0.0.1 TCP.
- `android/src/test/.../LoopbackRangeServerHarness.kt` — same checks on JVM.

## Verification (all observed)

- iOS core: `swift test` in this directory — 6/6 over real loopback TCP.
- Android core: `./android/verify-jvm.sh` (cached kotlinc + warm Gradle
  cache) — 6/6 over real loopback TCP.
- Expo bridges: syntax-checked (Swift `swiftc -parse`; Kotlin compiles
  against the exact `expo-modules-core` signatures from `node_modules`).
  Full compile happens on the next `pod install` / Gradle sync, which links
  this module automatically via `expo-module.config.json` — no Podfile or
  `settings.gradle` edit needed.
