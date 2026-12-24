# Gallery-Native Live Streams Plan (`Now` & `Available`, Local Devices, Batched Multi-Feed, Staging Cache & Selective Ingest)

**Date:** 2026-12-21
**Status:** Proposed
**Related:**
- [Fotos App Book (`F9`, `T9`, `T10`)](../FOTOS-APP-BOOK.md)
- [Fotos Media Model](../fotos-media-model.md)
- [Fire TV Media Streaming Plan (Phase 1 & Phase 2)](./2026-12-07-fire-tv-media-streaming.md)
- [Fire TV Storage Budget & Previews Plan](./2026-12-01-fire-tv-storage-budget-and-previews.md)
- [D-03 Sharing Revocation](../product/ui/decisions/D-03-sharing-revocation.md)

---

## Goal

Integrate live streaming into Fotos so **streams are first-class media alongside pictures and movies** across `fotos.expo`, `fotos.fire`, and `fotos.browser`:

1. **Two Gallery sections pinned above `Today`**:
   - **`Now`**: active live feeds (plus stopped/disconnected feeds holding an un-ingested staging cache until saved or discarded).
   - **`Available`**: live sources not yet turned on or accepted — including **local cameras and microphones**, direct LAN cameras (ESP32-CAM over QuicVC `ME32`), and shared/offered remote peer streams (WebRTC over CHUM `LiveStreamSignaling`).
2. **Current-state-only `Available` + info-first activation**:
   - `Available` tiles show only current state (latest-only, zero history/buffer, visibility- and consent-gated).
   - Tapping an `Available` tile always opens a **Stream Info & Config** sheet/drawer first (capabilities, transport, preview, quality, and caching/persistence options) before the user turns it on into `Now` or dismisses it.
3. **Many live feeds with capability-scaled batched updates**:
   - Support many active `Now` feeds simultaneously via a single viewport-aware **batched tile scheduler** — smooth multi-tile updates on capable devices and **slow batched keyframe updates** on capability-restricted devices (e.g. Fire TV Stick `armeabi-v7a`), reserving full-rate hardware decode for the opened fullscreen viewer.
4. **Active-feed staging cache for later ingestion in whole or parts**:
   - Pending user config and device capability, active `Now` feeds buffer time-indexed frames/segments in a **bounded local staging cache** (native/platform storage off the JS bridge and outside CHUM).
   - From the live/timeshift viewer (or a cached-ended tile), the user can ingest a **still frame**, a **trimmed clip `[inMs, outMs]`**, or the **whole cached session** into canonical content-addressed `FotosEntry` items placed under their real `capturedAt` date.

---

## Architectural Decisions & Ownership Boundaries

Per [AGENTS.md](../../AGENTS.md) and [FOTOS-APP-BOOK.md](../FOTOS-APP-BOOK.md):

- **D1 — Shared platform ownership (`../one/packages`).**
  - Generic stream staging-cache index contracts, retention budget helpers, and `Stream` / `LiveCapture` metadata alignment belong in `../one/packages/media.core`.
  - Reusable native ring/session staging cache writers and clip/still export primitives belong in `../one/packages/media.expo` (or platform native modules where tightly coupled to Fire TV hardware).
  - Live WebRTC media descriptors, `LiveVideoConstraints`, and `LivePersistenceMode` remain owned by `../one/packages/vger.core/src/plans/LiveStreamContract.ts`.
  - Fotos-specific `FotosLiveFeed` projection, `Now`/`Available` classification, batched tile scheduling, and cached-stream-to-`FotosEntry` ingestion live in `fotos.core`.
- **D2 — Media identity stays clean (`streamId` vs `contentHash`).**
  - Open live feeds never fabricate mutable `FotosEntry` records. They are keyed by stable source/stream identity (`feedId` / `streamId`).
  - Gallery views project a presentation union (`photo | video | live-stream`), while `Now` and `Available` stay pinned above date-bucketed rows (`FotosMobileGalleryRowsIndex`, `PhotoGrid`) so live updates never invalidate date rows or chronological scrubber math.
  - Only ingested stills, trimmed clips, or finalized recordings materialize canonical immutable `FotosEntry` objects (keyed by `contentHash`, preserving `streamId` and `capturedAt`).
- **D3 — Section ordering & collapse rules.**
  - Vertical order above the chronological timeline: **`Now` → `Available` → `Today` → older dates**.
  - Both sections collapse completely when empty.
  - Transient incoming remote cast offers surface prominently (badge/highlight in `Available` or non-intrusive toast linking to the Stream Info sheet) without pushing active `Now` feeds down permanently.
- **D4 — Consent & permission boundaries for `Available`.**
  - **Local cameras & microphones**: enumerate available hardware lazily; never open camera/microphone capture streams until the user confirms **Turn On** in Stream Info (or explicitly requests a live preview after granting OS permission).
  - **Direct LAN cameras (ESP32 QuicVC)**: optional visibility-gated low-rate single-frame state preview (`QQVGA`/`QVGA`, latest-only, zero buffer) while the tile is on screen, paused immediately when scrolled off-screen or backgrounded.
  - **Shared peer WebRTC offers**: honor `admission: 'consent'` in `LiveStreamContract.ts`; show live capability/offer metadata (plus optional sender-provided poster frame if present) without instantiating `RTCPeerConnection` until accepted.
- **D5 — Cache quality vs. display cadence.**
  - When a `Now` feed has caching **off**, transport/capture demand can down-negotiate while displayed only as a grid tile and step up when opened fullscreen.
  - When caching is **on**, capture/transport runs at the user's configured **ingest quality** (within device capability) while grid display still uses the batched slow tile cadence — ensuring ingested stills/clips retain full configured quality.
- **D6 — Zero JS-bridge media bytes & zero premature CHUM bloat.**
  - Staging cache writes stay in native/platform storage (Swift/Kotlin files on mobile/Fire TV; OPFS/IndexedDB on browser). JS holds only lightweight index metadata (`cacheStartMs`, `cacheEndMs`, `byteSize`, segment descriptors).
  - Un-ingested stream bytes never enter ONE.core BLOB storage or CHUM sync.
  - Revocation of a shared peer stream tears down remote transport synchronously fail-closed.

---

## Core Data Model & Contracts

### 1. Shared staging cache index contract (`../one/packages/media.core/src/services/LiveStagingCacheContract.ts`)

```ts
export type LiveCacheMode = 'off' | 'ring' | 'session';

export interface LiveStagingCacheBudget {
  maxBytes: number;
  maxDurationMs?: number;
  /** Minimum free disk headroom that must remain untouched (e.g. Fire TV reserve). */
  reserveFreeBytes: number;
}

export interface LiveStagingSegmentMeta {
  segmentId: string;
  startMs: number;
  endMs: number;
  byteSize: number;
  mediaKind: 'video' | 'audio' | 'av' | 'mjpeg';
  keyframeCount?: number;
}

export interface LiveStagingCacheIndex {
  feedId: string;
  streamId: string;
  mode: LiveCacheMode;
  active: boolean;
  cacheStartMs?: number;
  cacheEndMs?: number;
  totalBytes: number;
  budgetBytes: number;
  segments: readonly LiveStagingSegmentMeta[];
}

export type LiveIngestSelection =
  | {kind: 'still'; timestampMs: number}
  | {kind: 'clip'; startMs: number; endMs: number}
  | {kind: 'whole'};
```

### 2. Unified Fotos live feed model (`fotos.core/src/live-streams.ts`)

```ts
export type FotosLiveSection = 'now' | 'available';

export type FotosLiveSourceKind =
  | 'local-camera'
  | 'local-microphone'
  | 'lan-esp32-quicvc'
  | 'peer-webrtc'
  | 'remote-relay';

export type FotosLiveFeedPhase =
  | 'available'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'cached-ended'
  | 'error';

export type FotosLiveMediaKinds = 'video' | 'audio' | 'av';

export interface FotosLiveSourceCapabilities {
  mediaKinds: FotosLiveMediaKinds;
  maxWidth?: number;
  maxHeight?: number;
  maxFps?: number;
  supportsSnapshotPreview: boolean;
  supportsQualityOverride: boolean;
  supportsAudioMute: boolean;
  supportsCameraFlip?: boolean;
  sensor?: string;
  rssiDbm?: number;
}

export type FotosLiveDeviceTier = 'capable' | 'balanced' | 'restricted';

export interface FotosLiveDeviceCapabilities {
  tier: FotosLiveDeviceTier;
  /** Target batched tile refresh interval in ms for grid tiles (e.g. 66ms capable, 250ms balanced, 1000ms restricted). */
  tileBatchIntervalMs: number;
  /** Max live tiles refreshed per batch tick (round-robin when active tiles exceed this). */
  maxTilesPerBatchTick: number;
  /** Max concurrent hardware decoders allowed outside the opened viewer. */
  maxBackgroundDecoders: number;
  /** Whether local staging cache is permitted given current free-space budget. */
  allowsLocalCache: boolean;
  maxCacheBytes: number;
  allowsLocalPersistence: boolean;
  /** Optional paired always-on peer (e.g. fotos.headless) that can host caching/persistence. */
  remoteRecorderPeerId?: string;
}

export interface FotosLiveFeedConfig {
  qualityPreset: 'auto' | 'fhd' | 'hd' | 'vga' | 'qvga';
  audioEnabled: boolean;
  cacheMode: LiveCacheMode;
  cacheMaxDurationMs?: number;
  cacheMaxBytes?: number;
  persistMode: 'manual' | 'sampled' | 'record';
  sampleEveryMs?: number;
  /** Whether to also offer/cast this local stream to a paired peer. */
  shareToPeerPersonId?: string;
}

export interface FotosLiveFeed {
  /** Stable key across Available ↔ Now transitions (e.g. `local:cam:back`, `local:mic:default`, `esp32:<deviceId>`, `webrtc:<peerInstanceId>:<streamId>`). */
  feedId: string;
  /** Origin stream identifier propagated to ingested FotosEntry.streamId. */
  streamId: string;
  section: FotosLiveSection;
  sourceKind: FotosLiveSourceKind;
  phase: FotosLiveFeedPhase;
  title: string;
  subtitle?: string;
  ownerPeerId?: string;
  ownerPeerName?: string;
  capabilities: FotosLiveSourceCapabilities;
  config: FotosLiveFeedConfig;
  /** Latest-only preview/tile frame URI or native surface binding. */
  previewUri?: string;
  nativeSurfaceId?: string;
  rtcStreamUrl?: string;
  /** Current audio level (0..1) for local/remote audio-only feeds. */
  audioLevel?: number;
  resolutionLabel?: string;
  fps?: number;
  cache?: LiveStagingCacheIndex;
  dismissed?: boolean;
  error?: string;
  updatedAt: number;
}
```

### 3. Single Batched Tile Scheduler (`fotos.core/src/live-tile-scheduler.ts`)

Instead of N feeds firing independent React state updates per frame:
- Adapters push latest frame/telemetry handles into the scheduler's in-memory staging map (`markDirty(feedId, payload)`).
- UI reports the currently visible `feedId` set (`setVisibleFeeds(Set<string>)`) and whether a feed is currently open fullscreen (`setFocusedViewerFeed(feedId | null)`).
- One timer runs at `deviceCapabilities.tileBatchIntervalMs`:
  - Skips any feed that is not visible (background feeds keep caching natively with zero UI work).
  - On `restricted` devices (Fire TV Stick), picks up to `maxTilesPerBatchTick` dirty visible tiles round-robin per tick so CPU/decode stays flat regardless of how many feeds are in `Now`.
  - Emits one batched snapshot commit (`onCommitBatch(updates)`) so React updates live tiles in a single pass without touching date-grouped photo rows.

---

## Phased Implementation Plan

### Phase 1 — Shared Contracts, Unified Feed Projection & Batched Scheduler (`../one/packages/media.core` + `fotos.core`)

**Scope:** Platform-neutral model, state machine, capability policy, and batched scheduler with full unit coverage before touching UI or native code.

| Package / File | Action | Responsibility |
|---|---|---|
| `../one/packages/media.core/src/services/LiveStagingCacheContract.ts` | create | `LiveCacheMode`, `LiveStagingCacheBudget`, `LiveStagingSegmentMeta`, `LiveStagingCacheIndex`, `LiveIngestSelection`, and pure FIFO eviction/range-slicing helpers |
| `../one/packages/media.core/src/index.ts` | modify | Export staging cache contract & helpers |
| `fotos.core/src/live-streams.ts` | create | `FotosLiveFeed`, `FotosLiveSourceCapabilities`, `FotosLiveDeviceCapabilities`, `FotosLiveFeedConfig`, `partitionGalleryLiveFeeds()` (`Now` vs `Available`, filtering dismissed), default config clamping by device capability, and state transitions (`available → connecting → live → reconnecting → cached-ended → available`) |
| `fotos.core/src/live-tile-scheduler.ts` | create | `LiveTileBatchScheduler` with viewport visibility gating, round-robin throttling on `restricted` devices, and fullscreen bypass |
| `fotos.core/src/live-stream-ingest.ts` | create | Pure `buildFotosEntryFromLiveIngest(...)` helper mapping still/clip/whole export metadata to `FotosEntry` + `FotosMediaVariant` with `streamId`, `capturedAt`, and source provenance |
| `fotos.core/src/live-streams.test.ts` | create | Unit tests for `Now`/`Available` partitioning, local camera/mic + LAN + WebRTC normalization, capability clamping, info-first invariants, and `cached-ended` retention |
| `fotos.core/src/live-tile-scheduler.test.ts` | create | Unit tests for batched commits, off-screen suppression, round-robin restricted throttling, and zero emissions when idle |
| `fotos.core/src/live-stream-ingest.test.ts` | create | Unit tests for still/clip/whole `FotosEntry` projection, `streamId` linkage, and `capturedAt` placement |
| `fotos.core/package.json` | modify | Export `./live-streams` (and refresh vendor tarballs for `fotos.expo` / `fotos.fire` when ready) |

**Exit criteria:**
- `fotos.core` tests pass (`pnpm test`), `media.core` builds cleanly, and all capability/state transitions are verified without native dependencies.

---

### Phase 2 — Mobile Gallery Integration: `Now`, `Available`, Local Cameras/Mics & Info-First Sheet (`fotos.expo`)

**Scope:** Move live streams into `fotos.expo`'s Gallery tab (`/(tabs)/library`), add local cameras & microphones to `Available`, enforce info-first activation, and unify the viewer.

| Package / File | Action | Responsibility |
|---|---|---|
| `fotos.expo/ios-ui/services/FotosLocalMediaSources.ts` | create | Enumerate local cameras (back wide/ultra-wide, front) and microphones (built-in, wired/BT) without activating capture until Turn On; manage local capture sessions (preview, audio level, optional WebRTC cast to paired peer) |
| `fotos.expo/ios-ui/services/FotosLiveFeedManager.ts` | create | Aggregate `FotosLocalMediaSources`, `FotosEsp32CameraService` (multi-feed aware), and `FotosLiveCastService` (outbound + inbound WebRTC) into `FotosLiveFeed[]` + `LiveTileBatchScheduler` |
| `fotos.expo/ios-ui/Model.ts` | modify | Own `fotosLiveFeedManager`, start passive LAN/local source discovery on deferred post-init, expose snapshot subscription and actions (`activateFeed`, `deactivateFeed`, `dismissFeed`, `updateFeedConfig`) |
| `fotos.expo/ios-ui/components/FotosGalleryLiveSections.tsx` | create | Render pinned **`Now`** and **`Available`** horizontal/grid sections above `Today` (collapsed when empty), tile badges (`LIVE`, `MIC`, `LAN`, `CACHED`, audio meter), and visibility reporting into `LiveTileBatchScheduler` |
| `fotos.expo/ios-ui/components/FotosLiveStreamInfoSheet.tsx` | create | Info-first bottom sheet opened on tapping an `Available` tile (or info button in viewer): current-state preview, source capabilities, transport, quality preset, cache mode/budget selector, optional peer share target, **Turn On / Accept**, and **Dismiss** |
| `fotos.expo/ios-ui/components/FotosLiveStreamViewer.tsx` | create | Unified fullscreen media viewer for `Now` feeds (local camera/mic, ESP32 QuicVC native surface, WebRTC `RTCView`) with LIVE pill, audio/camera controls, quality switcher, info drawer, and Turn Off |
| `fotos.expo/app/(tabs)/library.tsx` | modify | Mount `FotosGalleryLiveSections` inside FlashList `ListHeaderComponent` (completely outside `FotosMobileGalleryRowsIndex` and `FotosTimelineScrubberModel` date math); wire tap on `Available` → `FotosLiveStreamInfoSheet` and tap on `Now` → `FotosLiveStreamViewer` |
| `fotos.expo/app/(tabs)/devices.tsx` | modify | Keep peer & hardware diagnostics in Devices; replace standalone camera/cast modals with links/actions that delegate to `FotosLiveFeedManager` so Gallery is the single media surface |
| `fotos.expo/ios-ui/services/FotosLiveFeedManager.test.ts` | create | Unit tests for local camera/mic enumeration, `Available` → info → `Now` lifecycle, batched updates, and revocation teardown |

**Exit criteria:**
- Opening Library shows `Now` and `Available` (with iPhone cameras, microphone, discovered ESP32 cameras, and incoming WebRTC offers) above `Today`.
- Tapping any `Available` tile opens `FotosLiveStreamInfoSheet` without starting capture/transport first.
- Date-row projection and timeline scrubbing remain untouched during live tile ticks.

---

### Phase 3 — Fire TV Gallery Integration & Batched Slow Updates (`fotos.fire`)

**Scope:** Integrate `Now` and `Available` directly into `FireTvApp.tsx` above the TV photo grid, include USB/remote microphones in `Available`, enforce info-first D-pad drawer, and implement slow batched tile refresh in native Android code.

| Package / File | Action | Responsibility |
|---|---|---|
| `fotos.fire/src/runtime/liveFeeds.ts` | create | Merge `FireTvLiveReceiver` (WebRTC offers/active), `DirectEsp32CameraReceiver` (LAN QuicVC cameras), and local audio inputs (`hardware.listAudioInputDevices()`) into `FotosLiveFeed[]` with Fire TV `restricted` device capability profile (`tileBatchIntervalMs: 1000`, `maxTilesPerBatchTick: 2`, `maxBackgroundDecoders: 1`) |
| `fotos.fire/modules/fotos-fire-hardware/android/.../FotosFireHardwareModule.kt` | modify | Add low-overhead **grid preview snapshot sampling** per ESP32 feed (`getFeedPreviewFrame` / throttled preview file or downscaled bitmap surface on a configurable cadence) and explicit `preview` vs `fullscreen` decode modes so N active feeds never exhaust Fire TV RAM/CPU |
| `fotos.fire/src/runtime/FireTvRuntime.ts` & `RuntimeController.ts` | modify | Expose `liveFeeds` (`Now` & `Available`), feed actions (`activateLiveFeed`, `deactivateLiveFeed`, `dismissLiveFeed`), and ensure live feed ticks never trigger `projectPhotos()` |
| `fotos.fire/src/ui/LiveStreamInfoModal.tsx` | create | TV D-pad focusable info-first drawer/modal for `Available` tiles (current-state poster/metadata, sensor/resolution/RSSI, cache capability note, **Turn On / Accept**, **Dismiss**) |
| `fotos.fire/src/ui/FireTvApp.tsx` & `LiveCastView.tsx` | modify | Render `Now` and `Available` rows above the gallery grid with TV overscan safe-area framing and D-pad focus centering; reuse `LiveCastView` as the fullscreen multi/single-feed viewer opened from `Now` tiles (keeping multi-feed wall option accessible from `Now`) |
| `fotos.fire/src/runtime/liveFeeds.test.mjs` | create | Unit tests for Fire TV `restricted` capability clamping, USB mic + ESP32 + WebRTC merging, batched slow cadence, and fail-closed revocation |

**Exit criteria:**
- Fire TV Stick (`AFTKM`) displays `Now` and `Available` cleanly inside TV overscan safe margins.
- 3+ concurrent active ESP32/WebRTC feeds update via batched slow grid ticks with zero CHUM keepalive drops and `< 50ms` JS per tick; opening one feed fullscreen switches immediately to full-rate native decode.

---

### Phase 4 — Bounded Local Staging Cache (Off JS Bridge, Off CHUM)

**Scope:** Buffer active `Now` feeds locally according to user config and device capability, retaining un-ingested cache across stops until saved, discarded, or evicted.

| Package / File | Action | Responsibility |
|---|---|---|
| `../one/packages/media.expo/ios/FotosLiveStagingCache.swift` | create | Native iOS bounded ring/session writer for MJPEG frame sequences (frame file + binary timestamp index), local AVFoundation / WebRTC video segments (fMP4 / `.mov` chunks), and PCM/AAC audio segments; enforces `maxBytes` + `maxDurationMs` + `reserveFreeBytes` FIFO eviction in background queue |
| `../one/packages/media.expo/android/.../FotosLiveStagingCache.kt` | create | Native Android/Fire TV bounded ring/session writer (MJPEG + MediaMuxer fMP4/MP4 segments + audio) obeying `budget.ts` flash reserve; never crosses Hermes JS bridge |
| `fotos.expo/modules/fotos-esp32-camera/ios/FotosEsp32CameraCore.swift` | modify | Optional tap from native QuicVC `ME32` frame assembler directly into `FotosLiveStagingCache` when caching is enabled for that `feedId` |
| `fotos.fire/modules/fotos-fire-hardware/android/.../FotosFireHardwareModule.kt` | modify | Optional native tap from `ME32` receiver into bounded `FotosLiveStagingCache` (strictly gated by Fire TV flash headroom; auto-disabled when free space approaches reserve) |
| `fotos.expo/ios-ui/services/FotosLiveFeedManager.ts` & `fotos.fire/src/runtime/liveFeeds.ts` | modify | Subscribe to lightweight native `LiveStagingCacheIndex` updates; transition stopped/disconnected cached feeds to `phase: 'cached-ended'` in `Now` with **Ingest** / **Discard** actions and TTL cleanup |
| `fotos.expo/modules/fotos-esp32-camera/Tests/FotosEsp32CameraCoreTests.swift` | modify | Native unit tests for ring-buffer FIFO eviction, timestamp indexing, and budget caps |

**Exit criteria:**
- Active cached feeds grow up to `maxBytes`/`maxDurationMs` and evict FIFO cleanly without touching ONE.core storage or CHUM.
- Stopping or disconnecting a cached feed leaves it in `Now` (`Cached · Ended`) with its timeline intact until ingested or discarded.

---

### Phase 5 — Timeshift Scrubbing & Whole/Partial Ingestion into `FotosEntry`

**Scope:** Let users scrub cached `Now` / `Cached · Ended` feeds and ingest a still frame, a trimmed clip `[inMs, outMs]`, or the whole session into Gallery (`Today` / real capture date).

| Package / File | Action | Responsibility |
|---|---|---|
| `../one/packages/media.expo/ios/FotosLiveStagingExporter.swift` | create | Export from staging cache: `extractStill(feedId, timestampMs)` (JPEG), `exportClip(feedId, startMs, endMs)` (MP4/H.264 or M4A for audio-only), `exportWhole(feedId)` (MP4/M4A); computes SHA-256 / contentHash off main thread |
| `../one/packages/media.expo/android/.../FotosLiveStagingExporter.kt` | create | Android MediaCodec/MediaMuxer still, trimmed clip, and whole-session exporter matching iOS contract |
| `fotos.expo/ios-ui/services/FotosLiveStreamIngestService.ts` | create | Call native exporter → `buildFotosEntryFromLiveIngest` (`fotos.core`) → generate 512px thumbnail & preview variants → store `FotosEntry`, `FotosMediaVariant`, and `FotosMediaLocator` into owner `FotosManifest` (deduplicating via `contentHash`, setting `streamId` and `capturedAt`) |
| `fotos.expo/ios-ui/components/FotosLiveStreamViewer.tsx` | modify | Add live/timeshift timeline scrubber (`[cacheStartMs .. liveNow]`), **Grab Still** button, **Trim Clip `[in..out]`** range selector, **Ingest Whole** action, and **Discard Cache** control |
| `fotos.fire/src/ui/LiveCastView.tsx` | modify | Add Fire TV remote actions when cache is present (Grab Still / Save Clip / Save Whole / Discard), or route ingest to paired capable peer if local persistence is disabled |
| `fotos.expo/ios-ui/services/FotosLiveStreamIngestService.test.ts` | create | Unit tests verifying still, partial clip, and whole ingestion produce canonical `FotosEntry` records with `streamId` and `capturedAt`, and land in `Today` |

**Exit criteria:**
- Grabbing a still, trimming a 10-second clip, or ingesting a whole cached stream produces a normal `FotosEntry` visible under `Today` (or its true `capturedAt` date), playable/viewable and shareable identically to photos and movies.

---

### Phase 6 — Browser Gallery, Headless Recorder Delegation & App Book Evidence Closure

**Scope:** Bring parity to `fotos.ui` / `fotos.browser`, enable optional headless recording delegation for constrained viewers, and close App Book evidence & hardware profiling.

| Package / File | Action | Responsibility |
|---|---|---|
| `fotos.ui/src/components/LiveStreamSections.tsx` & `PhotoGrid.tsx` | create / modify | Add optional `liveHeader` / `Now` & `Available` slot pinned above `dayGroups` in `PhotoGrid` without shifting virtualized photo row math |
| `fotos.browser/browser-ui/src/lib/browserLiveStreams.ts` | create | Enumerate local cameras & microphones via `navigator.mediaDevices.enumerateDevices()`, receive peer WebRTC offers, manage OPFS/IndexedDB bounded staging cache (`MediaRecorder` / WebCodecs chunks), and ingest stills/clips/whole recordings through `browserIngest.ts` |
| `fotos.headless` (optional follow-on) | modify | Advertise `remote-recorder` capability over CHUM so Fire TV / mobile can delegate long-running `Now` caching/persistence to an always-on headless node |
| `fotos.core/src/app-book/fotos-app-book-evidence.ts` & `docs/FOTOS-APP-BOOK.md` | modify | Bind the new unit/integration tests for `F9`, `T9`, `T10` in `FOTOS_APP_FLOW_EVIDENCE` and record real-hardware `[FotosFlow][perf]` measurements on Fire TV (`AFTKM`) and iPhone in the Section 6 profiling ledger |

---

## Verification & Profiling Checklist

| Flow | Verification | Target (App Book) |
|---|---|---|
| `F9` Info-first `Available` → `Now` | Unit tests + manual on iPhone & Fire TV: tapping `Available` opens Stream Info without starting capture/WebRTC; confirming **Turn On** promotes tile to `Now` | `< 250ms` info open / `< 1.5s` activate |
| `F9` Local cameras & microphones | Verify front/back cameras and microphones appear in `Available` on iPhone, browser, and USB/remote mic on Fire TV; zero OS camera/mic indicator active until Turn On | 0 unconsented capture activations |
| `T9` Batched slow updates on Fire TV | Profile 3 concurrent `Now` feeds on Fire TV Stick (`AFTKM`) via `[FotosFlow][perf]`: verify single batched tick, 0 `projectPhotos()` calls, intact WebSocket keepalives, smooth fullscreen promotion | `< 50ms` JS per batch tick (`< 250ms` ceiling) |
| `T10` Staging cache isolation | Verify active cached feeds stay within `maxBytes` + flash reserve, write 0 objects to ONE.core/CHUM while un-ingested, and survive stop as `Cached · Ended` | 0 CHUM writes while un-ingested |
| `T10` Whole & partial ingestion | Verify Grab Still, Trim `[inMs, outMs]` Clip, and Ingest Whole create canonical `FotosEntry` with `contentHash`, `streamId`, and `capturedAt` landing in `Today` | `< 1.5s` still / `< 4.0s` clip ingest |
| App Book contract | `cd fotos.core && pnpm exec vitest run src/app-book/fotos-app-book.test.ts && pnpm run build` and `cd fotos.browser && node --test test/app-book.contract.test.mjs` | 100% pass |
