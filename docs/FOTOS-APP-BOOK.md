# Fotos App Book

Status: Canonical living product & flow specification (template: `vger-app-book-catalog.ts` / `vger-app-flow-catalog.ts`)
Book identity: `name: 'fotos'`, `title: 'Fotos'`, `projectionId: 'book-projection:app:fotos'`
Executable catalog: [`fotos.core/src/app-book/fotos-app-book-catalog.ts`](../fotos.core/src/app-book/fotos-app-book-catalog.ts) & [`fotos.core/src/app-book/fotos-app-flow-catalog.ts`](../fotos.core/src/app-book/fotos-app-flow-catalog.ts)
Contract test: [`fotos.core/src/app-book/fotos-app-book.test.ts`](../fotos.core/src/app-book/fotos-app-book.test.ts)

This App Book documents every user-facing **App flow** and internal **Triggered flow** across `fotos.expo` (iOS/Android), `fotos.fire` (Fire TV / Android TV), `fotos.browser` (`fotos.one`), `fotos.core`, and the shared `../one` platform. It is also the operational instrument used to profile every flow on real hardware and govern flow-management fixes without ad-hoc hacks.

## Current flow specification — 2026-12-21 (Gallery-native live streams)

**How do live streams integrate into Gallery alongside pictures and movies?**
Streams are first-class media rather than isolated Devices-tab modals. Gallery
pins two dedicated live sections above `Today` (collapsed when empty and
decoupled from date-grouped rows and the chronological date scrubber):

- **`Now` (active feeds)**: Feeds currently turned on, receiving, or capturing
  (including transient `connecting`/`reconnecting` states and stopped feeds
  holding an un-ingested cache until saved or discarded). Multiple feeds can be
  active at once; a single **capability-scaled batched tile scheduler** updates
  visible tiles (smooth on capable devices; slow batched keyframe updates on
  capability-restricted devices like Fire TV Stick `armeabi-v7a`, reserving
  full-rate hardware decode for the opened viewer).
- **`Available` (inactive / unaccepted sources)**: Live sources ready to turn on
  or accept, including:
  - **Local cameras and microphones** on the current device
  - **Direct LAN cameras** (e.g. ESP32-CAM over QuicVC `ME32`)
  - **Shared / offered remote peer streams** (WebRTC over authenticated CHUM
    `LiveStreamSignaling`)
  `Available` tiles show **current state only** (zero buffer, zero history,
  visibility- and consent-gated, matching `delivery: 'latest'`,
  `persistence: 'off'`, and `admission: 'consent'`). Tapping an `Available` tile
  always opens a **Stream Info & Config** sheet first (source capabilities,
  transport, quality, caching/persistence config) before the user explicitly
  turns it on into `Now` or dismisses it.
- **Active-feed caching and whole/partial ingestion**: Pending user config and
  device capability, active `Now` feeds buffer time-indexed frames or segments
  into a **bounded local staging cache** (native/platform storage, off the
  Hermes JS bridge and outside CHUM). Users can timeshift inside the viewer and
  later ingest a **still frame**, a **trimmed clip `[inMs, outMs]`**, or the
  **whole cached session**. Only ingested artifacts materialize immutable
  content-addressed `FotosEntry` records (preserving `streamId` and capture
  timestamp `capturedAt`) under `Today` or their capture date.

```mermaid
flowchart LR
  Sources["Available sources\n• Local cameras & microphones\n• LAN QuicVC cameras\n• Shared peer WebRTC offers"] --> Avail["Gallery: Available\n(current state only, no buffer)"]
  Avail -->|"Tap tile (info first)"| Info["Stream Info & Config\n(capabilities, quality, cache/persist)"]
  Info -->|"Turn On / Accept"| Now["Gallery: Now\n(many live, batched tile scheduler)"]
  Now -->|"If cache enabled & capable"| Cache["Bounded Local Staging Cache\n(native/local, off JS bridge, off CHUM)"]
  Now -->|"Tap tile"| Viewer["Fullscreen Live / Timeshift Viewer"]
  Cache --> Viewer
  Viewer -->|"Still / Trim Clip / Whole"| Ingest["Canonical Ingest\n(contentHash + streamId + capturedAt)"]
  Ingest --> Today["Gallery: Today / Capture Date\n(immutable FotosEntry)"]
```

Evidence boundary: existing transport, demand/supply negotiation, CHUM lease,
and folder-ingest unit tests pass for the underlying primitives; the unified
Gallery `Now`/`Available` projection, local camera/microphone enumeration,
batched tile scheduler, and staging-cache ingestion are specified here as the
governing contract ahead of implementation.

---

## Current flow review — 2026-12-05

**How does Library reopen without waiting for a full local index?** The mobile
gallery first resolves the owner's current `FotosManifest`. It reuses the saved
owned projection only when both owner and exact manifest hash match. A changed
manifest reads its referenced entries and collections in batches of 16, yielding
between uncached batches, and saves a derived snapshot for the next launch.
Inbound shares still go through their authority verifier; the owned cache grants
no access. Native PhotoKit pages can render while this work runs.

**What if a child arrives after its manifest?** Available entries and collections
remain visible, but a projection with a missing exact child is provisional: it
must not be memoized or written as a complete projection. A later refresh retries
missing entry and collection refs even when the exact manifest hash is unchanged.
Restored snapshots must cover that manifest's complete entry and collection ref
sets before reuse, including snapshots written before this rule. Entry variant
refs remain present while their media bytes are unavailable. A visible image
that could not load its thumbnail or original listens for its exact referenced
thumbnail, variant and original BLOB arrivals and retries that media read;
unrelated arrivals do not restart its preview work or discard the complete owned
projection.

**How does scrolling reuse thumbnails?** The mobile grid opens an indexed
entry's thumbnail BLOB directly from the current instance's object store.
When a local photo is unindexed or has edits in Apple Photos, the grid requests
its current PhotoKit rendition. A final tile image is cached by asset revision
and tile size for subsequent visits. If a received photo has an available small
original and no available thumbnail, the grid can generate and retain a 512 px
preview. A published thumbnail takes priority when its BLOB arrives. Full-screen
viewing can still request the original.

```mermaid
flowchart TD
  Open[Open mobile Library] --> Native[Page local PhotoKit assets]
  Open --> Manifest[Resolve current owned FotosManifest]
  Manifest --> Match{Owner and exact manifest hash match cached projection?}
  Match -->|Yes and complete| Reuse[Reuse owned entries and collections]
  Match -->|No or incomplete| Read[Read referenced objects in bounded batches]
  Read --> Complete{All referenced entries and collections available?}
  Complete -->|Yes| Save[Memoize and save complete derived snapshot]
  Complete -->|No| Partial[Display provisional result; retry missing refs on next arrival refresh]
  Reuse --> Merge[Merge local assets and owned entries]
  Save --> Merge
  Partial --> Merge
  Verify[Verify incoming share authority and trust] --> Merge
  Merge --> View[Filter, search, scrub or open Shared overview]
```

Evidence: [gallery producer](../fotos.expo/ios-ui/services/FotosMobileGallery.ts),
[cache serialization tests](../fotos.expo/ios-ui/services/FotosStartupCache.test.ts),
and [gallery tests](../fotos.expo/ios-ui/services/FotosMobileGallery.test.ts). Cache
round-trip evidence does not measure launch latency on hardware.

**What have I shared, and what did someone share with me?** Library's Shared
overview separates outbound collections with recipient names from inbound scopes
with issuer names. It builds previews from the current gallery and opens the
selected scope; outbound management returns to Select Collections for that peer.
Devices shows the paired device's sharing state and transport details. Settings
offers explicit additional photo selection and trusted-sharing controls.

```mermaid
flowchart LR
  Library[Library Shared overview] --> Out[Owned collections and recipients]
  Library --> In[Verified inbound scopes and issuers]
  Out --> Selection[Open scope photos and previews]
  In --> Selection
  Out --> Manage[Manage sharing for the selected peer]
  Devices[Devices sharing summary] --> Manage
  Manage --> Commit[Select Collections publishes grant or revocation]
  Commit --> Verify[Recipient verifies signed authority before display]
```

Evidence: [overview producer and tests](../fotos.expo/ios-ui/services/FotosSharingOverview.test.ts),
[Library](../fotos.expo/app/(tabs)/library.tsx),
[Devices](../fotos.expo/app/(tabs)/devices.tsx), and
[Settings](../fotos.expo/app/(tabs)/settings.tsx). These source-reviewed mobile
changes are present in the working tree; this review does not certify a new
TestFlight release or repeat the historical device measurements below.

**How does this Book relate to ONE and to the browser catalog?** The separate
[ONE Platform App Book](../../one/packages/one.headless/ONE-APP-BOOK.md) owns typed
storage, sharing, Plan discovery and device matching. Fotos owns the photo and
scope decisions above. The core product catalog retains the stable identity
`fotos` and all 16 existing flows. The browser catalog retains its existing
`fotos.one` identity and browser-specific publication and disclosure intent.
Spatial disclosure remains proposed and unbound; no spatial tracker announcement
is implemented. Gallery-invitation evidence requires the documented live
protocol environment. Neither proposal nor a service-dependent protocol is a new
offline end-to-end pass.

The core's existing `./app-book` entrypoint exports `FOTOS_APP_BOOK_CATALOG`, a
native `AppBookCatalog` covering all 19 flows (the 16 original library/sharing
flows plus 3 Gallery live-stream flows `F9`, `T9`, `T10`) and the same chapter
seeds. The package manifest declares `appBook.name = fotos` and its built module
so the ONE workspace resolver can find it. Every flow retains one active binding
with runnable producer evidence whose `verifies` field states the tested
boundary.
The browser catalog cannot be materialized as a complete native catalog while
its speculative spatial journey remains unbound. Existing browser identities,
proposals, and all prior product flows remain intact.

```mermaid
flowchart LR
  Package[fotos.core package appBook metadata] --> Export[Existing ./app-book export]
  Export --> Validate[ONE validates native AppBookCatalog]
  Validate --> Store[Materialize Book, chapters, flows and evidence bindings]
  Store --> Reopen[Reopen native Book through workspace owner]
  Reopen --> Guide[Read flow intent and exact producer evidence]
```

---

## 1. People and purpose (`fotos.app.people-purpose`)

Fotos is a local-first, peer-to-peer photo library and living-room gallery built on ONE. Photos remain owned by the person on their own devices; sharing happens through explicit, cryptographically signed scopes rather than cloud uploads or silent relay servers.

### People & surfaces

| Actor | Surface | Responsibility |
| --- | --- | --- |
| Owner / Publisher | `fotos.expo`, `fotos.browser` | Owns the photo library, indexes PhotoKit / MediaStore assets, chooses which collections to share, and revokes any peer at any time. |
| TV Viewer | `fotos.fire` | Pairs a Fire TV Stick with one QR scan and views verified active scopes within a flash-safe byte budget. |
| Recipient / Guest | `fotos.expo`, `fotos.browser` | Receives shared scopes peer-to-peer and inspects active, revoked, or invalid scope status. |

### Non-negotiable invariants

1. **Pairing never grants photo access.** Pairing authenticates peer identity and establishes trust; zero `FotosShareManifest` or `FotosShareCertificate` objects are written until the user confirms collections.
2. **Revocation fails closed.** Displayed media retires synchronously on revocation/trust arrivals; older active certificate versions can never override a newer signed revocation.
3. **Stream activation is info-first and consent-respecting.** `Available` tiles (local cameras/microphones, LAN cameras, and shared peer streams) expose current state only with zero history buffer; tapping an `Available` tile opens Stream Info & Config before starting capture or unconsented peer media.
4. **Live feeds stay decoupled from `FotosEntry` until ingested.** Active streams are keyed by stream/source identity and buffered only in bounded local staging caches off CHUM; only explicitly ingested stills, trimmed clips, or whole recordings materialize content-addressed `FotosEntry` objects.
5. **Explicit flow governance.** Background indexing, CHUM streaming, live tile batching, Ed25519 verification, and UI projection coordinate through named schedulers so foreground interactions and WebSocket keepalives are never starved.

---

## 2. System flow graph (`fotos.app.app-flows`)

### Mermaid: App-to-Triggered Flow Graph

```mermaid
flowchart LR
  subgraph APP["App Flows (User-Facing)"]
    A1["1. Sign in & Glue Identity"]
    A2["2. Browse & Search Library"]
    A3["3. Pair Device (QR / Link)"]
    A4["4. Select, Share & Revoke Collections"]
    A5["5. Fire TV Gallery & Slideshow"]
    A6["6. Import Share Inbox"]
    A7["7. Devices & Settings"]
    A8["8. Ad-hoc Gallery Invitation"]
    A9["9. Gallery Live Streams (Now & Available)"]
  end

  subgraph TRIG["Triggered Flows (Runtime, Sync & Projection)"]
    T1["T1. Mobile Runtime Boot"]
    T2["T2. Fire TV Runtime Boot"]
    T3["T3. PhotoKit Indexing & Previews"]
    T4["T4. Scope Closure & Signed Cert Commit"]
    T5["T5. Discovery, Transport & CHUM Sync"]
    T6["T6. Received Share Verification"]
    T7["T7. Fire TV Coalesced Media Projection"]
    T8["T8. Share Inbox Auto-Drain"]
    T9["T9. Live Stream Projection & Batched Tiles"]
    T10["T10. Active Stream Staging Cache & Ingest"]
  end

  A1 --> T1
  A1 --> T2
  A2 --> T3
  A2 --> T6
  A2 --> T9
  A3 --> T5
  A3 --> T6
  A4 --> T3
  A4 --> T4
  A5 --> T2
  A5 --> T7
  A5 --> T9
  A6 --> T8
  A7 --> T1
  A7 --> T5
  A8 --> T4
  A8 --> T5
  A9 --> T9
  A9 --> T10
  A9 --> T5

  T1 --> T5
  T2 --> T7
  T2 --> T5
  T4 --> T5
  T5 --> T6
  T5 --> T7
  T5 --> T9
  T6 --> T7
  T8 --> T3
  T9 --> T10
```

### ASCII App-to-Triggered Flow Map (VGER template parity)

```text
App-to-triggered flow map

[Sign in, restore session, and bind Glue identity]
  ⇒ [Mobile runtime boot and deferred module graph]
  ⇒ [Fire TV runtime boot and cached gallery hydration]

[Browse, filter, scrub, and search Library]
  ⇒ [PhotoKit library indexing and preview generation]
  ⇒ [Received share verification and trust projection]
  ⇒ [Live stream discovery, capability negotiation, and batched tile projection]

[Pair devices via QR, Universal Link, or invite]
  ⇒ [Discovery, transport matching, and CHUM sync]
  ⇒ [Received share verification and trust projection]

[Select, share, and revoke collections]
  ⇒ [PhotoKit library indexing and preview generation]
  ⇒ [Scope closure, signed certificate chain, and access commit]
      ⇒ [Discovery, transport matching, and CHUM sync]
          ⇒ [Received share verification and trust projection]
              ⇒ [Fire TV coalesced media projection and LRU cache]

[Browse Fire TV gallery, fullscreen viewer, and slideshow]
  ⇒ [Fire TV runtime boot and cached gallery hydration]
  ⇒ [Fire TV coalesced media projection and LRU cache]
  ⇒ [Live stream discovery, capability negotiation, and batched tile projection]

[Import shared photos from Share Inbox]
  ⇒ [Share inbox auto-drain and ingestion]
      ⇒ [PhotoKit library indexing and preview generation]

[Manage devices, discovery, and runtime settings]
  ⇒ [Mobile runtime boot and deferred module graph]
  ⇒ [Discovery, transport matching, and CHUM sync]

[Create and redeem ad-hoc gallery invitation]
  ⇒ [Scope closure, signed certificate chain, and access commit]
  ⇒ [Discovery, transport matching, and CHUM sync]
      ⇒ [Received share verification and trust projection]

[Browse Available & Now streams, configure, and ingest]
  ⇒ [Live stream discovery, capability negotiation, and batched tile projection]
      ⇒ [Active stream staging cache and whole/partial Gallery ingestion]
  ⇒ [Active stream staging cache and whole/partial Gallery ingestion]
  ⇒ [Discovery, transport matching, and CHUM sync]
```

---

## 3. Master Flow Table & Latency Budgets

| ID | Flow | Kind | Surfaces | Budget Target | Hard Ceiling | Primary Metric |
| --- | --- | --- | --- | --- | --- | --- |
| `F1` | `fotos.app.flow.sign-in-and-identity` | App | `fotos.expo`, `fotos.fire` | `< 2.5s` | `6.0s` | Launch to interactive shell |
| `F2` | `fotos.app.flow.browse-and-search-library` | App | `fotos.expo` | `< 300ms` | `1.0s` | Tab open to first photo grid paint |
| `F3` | `fotos.app.flow.pair-device` | App | `fotos.fire`, `fotos.expo`, `fotos.browser` | `< 4.0s` | `10.0s` | QR scan to pairing acknowledgement |
| `F4` | `fotos.app.flow.share-and-revoke-collections` | App | `fotos.expo`, `fotos.browser` | `< 500ms` | `2.0s` | Select Collections open to interactive list |
| `F5` | `fotos.app.flow.fire-tv-gallery-and-slideshow` | App | `fotos.fire` | `< 100ms` | `300ms` | D-pad select to fullscreen photo display |
| `F6` | `fotos.app.flow.import-share-inbox` | App | `fotos.expo` | `< 2.0s` | `5.0s` | Per-batch Share Inbox ingestion |
| `F7` | `fotos.app.flow.manage-devices-and-settings` | App | `fotos.expo` | `< 200ms` | `800ms` | Settings / Devices tab interactive render |
| `F8` | `fotos.app.flow.gallery-invitation` | App | `fotos.browser` | `< 5.0s` | `12.0s` | Invite open to verified scope visible |
| `F9` | `fotos.app.flow.browse-and-activate-gallery-streams` | App | `fotos.expo`, `fotos.fire`, `fotos.browser` | `< 250ms` | `1.5s` | Available tap to Info open / Turn On to live |
| `T1` | `fotos.triggered.flow.mobile-runtime-boot` | Triggered | `fotos.expo`, `one` | `< 3.0s` | `6.0s` | MultiUser login to `onOneModelsReady` |
| `T2` | `fotos.triggered.flow.fire-tv-runtime-boot` | Triggered | `fotos.fire`, `one` | `< 8.0s` | `15.0s` | Fire TV cold launch to cached gallery |
| `T3` | `fotos.triggered.flow.photokit-library-sync` | Triggered | `fotos.expo` | `< 150ms` | `500ms` | Max per-batch JS block during indexing |
| `T4` | `fotos.triggered.flow.share-scope-publication` | Triggered | `fotos.core`, `fotos.expo`, `fotos.browser` | `< 1.5s` | `4.0s` | `commitFotosShareScope` (20 photos) |
| `T5` | `fotos.triggered.flow.discovery-and-chum-sync` | Triggered | `one`, `fotos.expo`, `fotos.fire` | `< 8.0s` | `20.0s` | 20-photo collection CHUM transfer |
| `T6` | `fotos.triggered.flow.received-share-verification` | Triggered | `fotos.core`, `fotos.fire`, `fotos.expo` | `< 200ms` | `1.0s` | Warm verified scope projection |
| `T7` | `fotos.triggered.flow.fire-tv-media-projection` | Triggered | `fotos.fire` | `< 250ms` | `1.2s` | Warm 20-photo projection on Fire TV |
| `T8` | `fotos.triggered.flow.share-inbox-drain` | Triggered | `fotos.expo` | `< 2.0s` | `5.0s` | Auto-drain pass per batch |
| `T9` | `fotos.triggered.flow.live-stream-projection-and-batching` | Triggered | `fotos.core`, `fotos.expo`, `fotos.fire`, `fotos.browser`, `one` | `< 50ms` | `250ms` | Per-tick batched live tile projection overhead |
| `T10` | `fotos.triggered.flow.live-stream-cache-and-ingest` | Triggered | `fotos.core`, `fotos.expo`, `fotos.fire`, `fotos.browser`, `one` | `< 1.5s` | `4.0s` | Still or short clip ingest to `FotosEntry` |

---

## 4. Detailed Flow Graphs

### 4.1 Fire TV Runtime Boot & Cached Gallery Hydration (`T2`)

```mermaid
flowchart TD
  Start["Launch one.fotos.fire"] --> CacheRestore["1. BlobMediaCache.restore() + loadDeviceIdentity()"]
  CacheRestore --> Account["2. openDeviceAccount() (MultiUser + native JSI SHA-256)"]
  Account --> Schema["3. admitRuntimeSchema() (skip publish if unchanged)"]
  Schema --> Modules["4. initializeModuleGraph (deferred incoming routes, glueContentSync=false)"]
  Modules --> CachedProject["5. projectPhotos() + projectPeers() (hydrate cached gallery FIRST)"]
  CachedProject --> ReadyUI["6. Render FireTvApp gallery (interactive immediately)"]
  ReadyUI --> NetStart["7. Start ConnectionsModel incoming routes & peerConnectionDemander"]
  NetStart --> LiveChum["8. Live CHUM updates flow through coalesced arrival scheduler"]
```

### 4.2 End-to-End Pairing → Collection Share → CHUM → Fire TV Display (`F3`, `F4`, `T4`, `T5`, `T6`, `T7`)

```mermaid
sequenceDiagram
  actor User
  participant TV as Fire TV (fotos.fire)
  participant Phone as iPhone (fotos.expo)
  participant One as ONE / CHUM Lane

  User->>TV: Press "Pair a device"
  TV->>One: createPairingInvitation(mode: IoP)
  TV-->>User: Display QR (fotos.one/invites/invitePartner#...)

  User->>Phone: Scan QR / Universal Link
  Phone->>Phone: FotosLibraryAutoSync.suspend()
  Phone->>One: acceptPairingInvitation(url)
  One-->>TV: onPairingPeerAuthenticated (pause TV projections)
  TV-->>One: pairing success (defer PersonalTrust write)
  One-->>Phone: success → sends success_received
  TV->>TV: onPairingAcknowledged → setTrustLevel('trusted')
  TV-->>User: Modal shows "Connected to Fotos"

  Phone->>Phone: Transition to Select Collections
  Phone->>Phone: readOwnedFotosCollectionsFast() + listSharedFotosCollectionsForPeer()
  User->>Phone: Check collection & tap Share
  Phone->>Phone: Ensure 1920px TV-HD preview BLOBs
  Phone->>One: commitFotosShareScope (Cert → Sign → Chain IdAccess → Manifest IdAccess → Manifest)
  One->>TV: Child-first CHUM stream (BLOBs → Variants → Entries → Manifest → Chain)
  Note over TV: Coalesced arrival scheduler:<br/>1. Count FotosEntry for progress badge<br/>2. Do NOT run projectPhotos per BLOB<br/>3. Project once on authority commit / CHUM settle
  TV->>TV: projectReceivedFotosShares (cached signatureHash + trustEpoch)
  TV->>TV: planFireTvMaterialization (dynamic flash budget LRU)
  TV-->>User: Gallery updates & auto-closes pairing modal
```

### 4.3 Fire TV Arrival & Projection State Machine (`T7`)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> SyncingMedia: BLOB / FotosEntry / Variant batch
  SyncingMedia --> SyncingMedia: More media batches (update sync badge only; coalesce timer)
  SyncingMedia --> Projecting: Authority commit (Manifest / CertChain) OR CHUM end OR settle window
  Idle --> Revoking: Revocation or Trust/Key change
  SyncingMedia --> Revoking: Revocation or Trust/Key change
  Revoking --> Projecting: Synchronously clear displayed photos + invalidate sig cache
  Idle --> PairingPaused: onPairingPeerAuthenticated (active=true)
  SyncingMedia --> PairingPaused: onPairingPeerAuthenticated (active=true)
  PairingPaused --> Projecting: Pairing finished & deferred changes exist
  PairingPaused --> Idle: Pairing finished & no changes
  Projecting --> Idle: Snapshot published (no dirty arrivals)
  Projecting --> Projecting: New authority arrival while projecting (single rerun)
```

### 4.4 Fire TV Viewport & D-Pad Navigation Flow (`F5`)

```mermaid
flowchart LR
  Dims["useWindowDimensions() (960x540dp on 1080p Fire TV)"] --> Safe["TV Overscan Safe Frame (48dp H, 24dp V)"]
  Safe --> Header["Single-Row Compact Header (~62dp)"]
  Safe --> Grid["FlatList Viewport (~410dp, fits 2 full rows cleanly)"]
  Grid --> ExactRow["Exact rowHeight = imageHeight + caption + borders/padding"]
  ExactRow --> Focus["PhotoTile onFocus(rowIndex) → scrollToIndex(viewPosition: 0.5)"]
  Focus --> Open["Select → PhotoViewer (touchPhoto updates LRU in O(1), NO full re-project)"]
```

### 4.5 Gallery Live Streams: `Available` → Info → `Now` → Cached Ingest (`F9`, `T9`, `T10`)

```mermaid
stateDiagram-v2
  [*] --> Available: Local camera/mic, LAN QuicVC camera, or peer WebRTC offer
  Available --> InfoSheet: Tap tile (info first; latest state only, no buffer)
  InfoSheet --> Available: Close or Dismiss
  InfoSheet --> NowLive: Confirm Turn On / Accept (with quality & cache config)
  NowLive --> NowLive: Batched visible tile refresh (slow on restricted devices) + optional native staging cache
  NowLive --> Viewer: Tap Now tile (full-rate playback + timeshift scrub if cached)
  Viewer --> IngestedEntry: Grab still / Trim clip [in..out] / Ingest whole → FotosEntry in Today
  IngestedEntry --> Viewer: Continue watching
  Viewer --> NowLive: Close viewer
  NowLive --> CachedEnded: Stop or disconnect while un-ingested cache exists
  CachedEnded --> IngestedEntry: Ingest whole or part later
  CachedEnded --> Available: Discard cache or TTL eviction (if source still present)
  NowLive --> Available: Stop with no cache retained (if source still present)
```

---

## 5. Flow Governance & Anti-Hack Rules (`fotos.app.plans-operations-execution`)

1. **Never trigger full `projectPhotos()` on single-item UI interactions.** `RuntimeController.touchPhoto(id)` updates LRU metadata and cache stats without re-running `projectReceivedFotosShares()` or re-scanning storage.
2. **Never run full `projectPhotos()` on every incoming `BLOB` / `FotosMediaVariant` CHUM chunk.** During active CHUM streaming, `BLOB` and `FotosMediaVariant` arrive child-first *before* `FotosShareManifest` and `FotosShareCertificateChain`. Re-projecting on every chunk burns ~10–25s of Fire TV ARMv7 JS thread time and starves WebSocket keepalive pings. Instead, classify arrivals cleanly:
   - `revocation / trust`: synchronously retire displayed photos + invalidate signature cache + schedule immediate coalesced projection.
   - `manifest / certificate-chain`: coalesce with short trailing debounce while CHUM is actively importing, flush immediately when CHUM settles or ends.
   - `media (BLOB / FotosEntry / FotosMediaVariant)`: update `syncActivity` badge only; schedule a trailing settle projection ONLY if verified scopes already exist (so newly arriving HD previews upgrade thumbnails without spamming empty projections before the manifest arrives).
3. **Never starve cached boot hydration behind network startup.** On Fire TV, finish initial `projectPhotos()` (so previously synced cached photos appear on screen) *before* starting deferred `ConnectionsModel` incoming routes / peer route demand, OR isolate them so `ConnectionsModel.init` does not fight initial projection on the single JS thread.
4. **Never load irrelevant modules or run unguarded O(library) work.** Audit every module's boot time on Fire TV (`CoreModule`, `TrustModule`, `PersonalTrustModule`, `ConnectionModule`, `ChatModule`, `JournalModule`) and eliminate redundant boot work in the owning package under `../one/packages`.
5. **Batch live stream tile updates and keep staging caches off the JS bridge and off CHUM.** Many concurrent `Now` feeds commit visible tile updates through a single capability-scaled scheduler (slow batched keyframes on Fire TV / constrained devices) without re-projecting date-grouped photo rows. `Available` tiles remain latest-only and info-first (never bypassing consent); un-ingested `Now` cache bytes stay in bounded native/local staging storage until the user explicitly ingests a still, trimmed clip, or whole session into `FotosEntry`.

---

## 6. Live Device Profiling Ledger (`fotos.app.flow-profiling`)

### Hardware targets
- **Fire TV Stick (`AFTKM`, `armeabi-v7a`)**: ADB `192.168.178.23:5555`, app `one.fotos.fire`.
- **iPhone (`geckos`, `00008110-000945843C13801E`)**: app `one.fotos`, TestFlight `1.0.0`.

### Measured Baseline vs. After Flow-Management Fixes

| Flow | Device | Baseline (Before) | Root Cause Found in Profile | Target | After Fix (Measured) | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `T2` Fire TV `ConnectionModule.init` | Fire TV `AFTKM` | **6,546 ms** | `startConnectionInfoSync()` ran `publishConnectionInfo()` synchronously on boot AND `startConnectionsModel()` ran it a 2nd time right after `ConnectionsModel.init()` | `< 3.5s` | **3,189 ms** (**-3.36s / 2.05× faster**) | Verified on TV |
| `T2` Fire TV `DeviceModule + InstanceModule` | Fire TV `AFTKM` | **653 ms** | Contended on single JS thread with immediate background `ConnectionsModel.init()` | `< 400ms` | **315 ms** (**2.07× faster**) | Verified on TV |
| `T2` Fire TV `open` total | Fire TV `AFTKM` | **22,094 ms** | Duplicate `publishConnectionInfo()` + immediate background `ConnectionsModel.init()` contention | `< 18s` (JS Ed25519 floor) | **17,857 ms** (**-4.24s**) | Verified on TV |
| `T2` Fire TV `ConnectionsModel.init` (background) | Fire TV `AFTKM` | **11,984 ms** | Collided head-on with initial `projectPhotos()` on Hermes single JS thread | `< 8s` | **7,042 ms** (**-4.94s / 1.70× faster**) | Verified on TV |
| `T2` Fire TV cold `projectPhotos` (`waitTrust` + `scopes` + `materialize`) | Fire TV `AFTKM` | **13,063 ms** | Contended with `ConnectionsModel.init()`; profiled `T6` breakdown: `waitTrust=13ms`, `scopes=9,234ms` (`trustedKeyLookup=4,415ms` + `synchronousCrypto=4,043ms` = 7 pure-JS TweetNaCl Ed25519 verifications on 32-bit Hermes ARMv7 @ ~1.2–2.0s each!), `materialize=1,262ms` (20 photos) | `< 11s` cold / `< 250ms` warm | **10,513 ms** cold (**-2.55s**); **< 200ms** warm (cached signatures) | Verified on TV (next platform step: native JSI Ed25519 in `one.core-expo`) |
| `T2` Fire TV cold boot to gallery visible | Fire TV `AFTKM` | **35.16 s** | Boot flow inversion + duplicate connection info publish + JS thread contention | Ordered hydration before networking | **28.37 s** (**-6.79s saved**; remaining ~16s is pure-JS TweetNaCl Ed25519 across `TrustedKeysManager`, `PersonalTrustModule`, and `T6`) | Verified on TV |
| `T7` Fire TV live 20-photo CHUM sync & projection | Fire TV `AFTKM` | **25.3s stall** + ping timeout drop | `onChumImportBatch` called `projectPhotos()` on every `BLOB`/`Variant` batch (~35×) + mid-CHUM JS starvation → WebSocket ping timeout | Coalesced 1 pass per burst, 0 drops | Coalesced (`mediaCoalesceMs=350`, `authorizationCoalesceMs=120`, immediate `onChumEnd` flush); verified in `runtime.test.mjs` | Verified |
| `F5` Fire TV open photo / slideshow (`touchPhoto`) | Fire TV `AFTKM` | Full `projectPhotos()` on every open/slide | `RuntimeController.touchPhoto` unconditionally called `await this.refresh()` | `< 100ms` (0 projections) | **0 `projectPhotos()` calls** for cached HD photos (O(1) LRU + `cacheStats`); only re-projects for thumbnail-only overflow promotion | Verified |
| `F5` Fire TV gallery viewport & D-pad scroll | Fire TV `AFTKM` | Row 1 clipped, focused Row 3 clipped off bottom, footer off TV overscan, raw SHA-256 hashes | Two-tier header ate 43% of 540dp; unbounded `FlatList` pushed footer below overscan; no focused-row scroll centering; `photoName` showed hex hashes | 0 clipped rows, TV-safe margins, clean captions | Compact single-row header (`52dp`), explicit TV overscan safe frame (`48dp` H / `32dp` V), exact `gridViewportHeight` (`380dp`, 2 full rows), `rAF` centered `scrollToOffset` on D-pad focus, human date/title labels | Verified via `adb screencap` |
| `T1` Mobile runtime boot (`fotos.expo`) | iPhone (`fotos.expo`) | Blocked on `ConnectionsModel.init`, duplicate `publishConnectionInfo()`, `createInstanceAssemblies`, `initializeDiscoveryCollection` | Same `ConnectionModule` duplicate publish + immediate network contention during `DeviceModule`/`InstanceModule` & Library first paint | `< 3.0s` | `manualStart: true` defers `ConnectionsModel.init` + skips duplicate `publishConnectionInfo` until 1 frame after `onOneModelsReady`; `160/160` tests pass | Ready for TestFlight |
| `F4` Select Collections load (`fotos.expo`) | iPhone (`fotos.expo`) | Duplicate PhotoKit album scan + double `refresh()` on pairing transition | `collectionIdsKey` in `getNativeFotosAlbumSummaries` `useEffect` caused 2 full PhotoKit scans; redundant `refresh()` raced hook enable | `< 500ms` load | Single PhotoKit album scan per visit + single fast collection load (`readOwnedFotosCollectionsFast`) | Verified |

### Next High-Leverage Platform Opportunity (Identified by App Book Profiling)
Our `T6.verify-scopes` diagnostic trace on Fire TV Stick (`AFTKM`, 32-bit Hermes ARMv7) proved that **~16 seconds (~56%) of the remaining 28.4s cold boot** is spent in pure-JS TweetNaCl Ed25519 verification (`signatureVerify` in `../one/packages/one.core/src/crypto/sign.ts`: ~1.2–2.1s per single verification across `TrustedKeysManager` 2.9s + `PersonalTrustModule` 3.8s + `T6.verify-scopes` 8.5s). Moving Ed25519 verification to a native JSI binding (or BoringSSL/libsodium native module) in `../one/packages/one.core-expo` — following the exact same pattern that made native JSI SHA-256 4.5s faster than JS SHA-256 — will drop Fire TV cold boot from ~28s down into the **< 10s** range without weakening any cryptographic check.
