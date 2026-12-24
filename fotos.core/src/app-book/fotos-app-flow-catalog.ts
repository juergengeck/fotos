export type FotosAppFlowKind = 'app' | 'triggered';

export type FotosAppSurface = 'fotos.expo' | 'fotos.fire' | 'fotos.browser' | 'fotos.core' | 'one';

export interface FotosFlowStepSeed {
  readonly id: string;
  readonly title: string;
  readonly actorRole: string;
  readonly intent: string;
  readonly expectedOutputs: readonly string[];
}

export interface FotosAppFlowSeed {
  readonly id: string;
  readonly kind: FotosAppFlowKind;
  readonly title: string;
  readonly description: string;
  readonly purpose: string;
  readonly surfaces: readonly FotosAppSurface[];
  readonly actorRoles: readonly string[];
  readonly triggerHints: readonly string[];
  readonly triggers: readonly string[];
  readonly triggeredBy: readonly string[];
  readonly inputRequirements: readonly string[];
  readonly steps: readonly FotosFlowStepSeed[];
  readonly outputContracts: readonly string[];
  readonly verificationChecks: readonly string[];
  readonly latencyBudgetMs: {
    readonly target: number;
    readonly hardCeiling: number;
    readonly metric: string;
  };
  readonly sourceRefs: readonly string[];
}

export const FOTOS_APP_FLOW_DOCUMENT = {
  name: 'fotos.app.app-flows',
  title: 'Fotos app flows',
  body: `# Fotos app flows

Fotos separates user-facing app flows from the durable runtime, indexing,
publication, synchronization, verification, and media-projection flows they
trigger. A person starts work from a visible surface (\`fotos.expo\`, \`fotos.fire\`,
or \`fotos.browser\`); owning services and ONE.core modules persist exact roots,
enforce cryptographic trust boundaries, and drive downstream flows through
explicit coalesced schedulers rather than ad-hoc polling or unthrottled bursts.

\`\`\`text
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
\`\`\`

| Flow | Kind | Surface & ownership | Triggers / triggered by | Durable outcome | Budget |
| --- | --- | --- | --- | --- | --- |
| Sign in, restore session, and bind Glue identity | App flow | \`fotos.expo\` (\`app/_layout.tsx\`, \`app/index.tsx\`, \`glue-login.ts\`) and \`fotos.fire\` (\`identity.ts\`) | Triggers: Mobile runtime boot; Fire TV runtime boot | Bound \`Person\`, \`Instance\`, Glue enrollment receipt, ready navigation shell | < 2.5s warm shell |
| Browse, filter, scrub, and search Library | App flow | \`fotos.expo\` (\`app/(tabs)/library.tsx\`, \`useFotosMobileGallery.ts\`, \`FotosMobileGallery.ts\`) | Triggers: PhotoKit library sync; Received share verification; Live stream projection and batching | Merged local PhotoKit + ONE owned/shared timeline grid with pinned \`Now\` and \`Available\` stream sections above \`Today\` | < 300ms first paint |
| Pair devices via QR, Universal Link, or invite | App flow | \`fotos.fire\` (\`FireTvApp.tsx\`, \`RuntimeController.ts\`), \`fotos.expo\` (\`app/pair-device.tsx\`, \`FotosPairingInvitation.ts\`), \`fotos.browser\` | Triggers: Discovery and CHUM sync; Received share verification | Mutual \`Person\`/\`Profile\` exchange, \`trusted\` trust level, zero photo access yet | < 6s handshake |
| Select, share, and revoke collections | App flow | \`fotos.expo\` (\`app/pair-device.tsx\`, \`FotosMobileCollectionShare.ts\`), \`fotos.browser\` | Triggers: PhotoKit library sync; Scope closure publication | Active/revoked \`FotosShareCertificate\`, signed chain, replaced \`FotosShareManifest\` \`IdAccess\` | < 500ms load / < 3s commit |
| Browse Fire TV gallery, fullscreen viewer, and slideshow | App flow | \`fotos.fire\` (\`FireTvApp.tsx\`, \`navigation.ts\`) | Triggers: Fire TV runtime boot; Fire TV media projection; Live stream projection and batching | Safe-area 16:9 TV grid with \`Now\` and \`Available\` stream sections, D-pad row focus centering, progressive HD viewer & slideshow | < 16ms D-pad / < 100ms open |
| Import shared photos from Share Inbox | App flow | \`fotos.expo\` (\`app/share-selection.tsx\`, \`FotosShareInbox.ts\`) | Triggers: Share inbox auto-drain | Imported \`FotosEntry\` + original \`BLOB\` in owner \`FotosManifest\` | < 2s per batch |
| Manage devices, discovery, and runtime settings | App flow | \`fotos.expo\` (\`app/(tabs)/devices.tsx\`, \`settings.tsx\`, \`runtime.tsx\`) | Triggers: Mobile runtime boot; Discovery and CHUM sync | Updated settings, mDNS/UDP state, visible bound Glue identity & peer status | < 200ms render |
| Create and redeem ad-hoc gallery invitation | App flow | \`fotos.browser\` (\`docs/flows/03-gallery-invitation.md\`) | Triggers: Scope closure publication; Discovery and CHUM sync | Guest invitation paired and authorized for selected scope only | < 6s redeem |
| Browse Available & Now streams, configure, and ingest | App flow | \`fotos.expo\`, \`fotos.fire\`, \`fotos.browser\`, \`fotos.ui\` | Triggers: Live stream projection and batching; Active stream staging cache and ingest; Discovery and CHUM sync | Info-first activation of local cameras/mics, LAN cameras, and shared streams into \`Now\`; timeshift playback and whole/partial ingestion into \`FotosEntry\` | < 250ms info open / < 1.5s activate |
| Mobile runtime boot and deferred module graph | Triggered flow | \`fotos.expo\` (\`Model.ts\`, \`fotos-runtime-modules.ts\`) | Triggered by: Sign in; Manage settings | Initialized \`ModuleRegistry\`, deferred \`ConnectionsModel.init\`, background discovery/journal | < 3s to Library |
| Fire TV runtime boot and cached gallery hydration | Triggered flow | \`fotos.fire\` (\`FireTvRuntime.ts\`, \`RuntimeController.ts\`, \`schema.ts\`) | Triggered by: Sign in; Fire TV gallery | Admitted ONE schema, restored \`BlobMediaCache\`, verified gallery rendered before network | < 5s to cached photos |
| PhotoKit library indexing and preview generation | Triggered flow | \`fotos.expo\` (\`FotosLibraryAutoSync.ts\`, \`FotosMediaLibrarySync.ts\`) | Triggered by: Browse Library; Select collections; Share inbox drain | Durable \`FotosEntry\`, \`FotosCollection\`, 512px thumbs & 1920px TV-HD previews, suspendable on demand | Yielding; 0 UI stalls |
| Scope closure, signed certificate chain, and access commit | Triggered flow | \`fotos.core\` (\`share-publication.ts\`, \`share-model.ts\`) | Triggered by: Select/share/revoke collections; Gallery invitation. Triggers: Discovery and CHUM sync | Ordered cert store → Ed25519 sign → retained chain \`IdAccess\` → atomic manifest \`IdAccess\` → manifest store | < 1.5s per scope |
| Discovery, transport matching, and CHUM sync | Triggered flow | \`one\` (\`ConnectionModule.ts\`, \`chum-sync.ts\`, \`one.core-expo/websocket.ts\`) | Triggered by: Pair devices; Scope publication; Manage settings; Gallery streams. Triggers: Received share verification; Fire TV media projection; Live stream projection and batching | Live encrypted lane, child-first BLOB & versioned object import with backpressure | Keepalive intact; 0 drops |
| Received share verification and trust projection | Triggered flow | \`fotos.core\` (\`received-shares.ts\`), \`fotos.fire\`, \`fotos.expo\` | Triggered by: Browse Library; Pair devices; Discovery and CHUM sync. Triggers: Fire TV media projection | Latest verified \`ReceivedFotosShareScope[]\` per stable certificate ID; fails closed on revocation | < 200ms cached verify |
| Fire TV coalesced media projection and LRU cache | Triggered flow | \`fotos.fire\` (\`RuntimeController.ts\`, \`FireTvRuntime.ts\`, \`media.ts\`, \`budget.ts\`) | Triggered by: Fire TV runtime boot; Fire TV gallery; Discovery and CHUM sync; Received share verification | Coalesced projection only on root/trust/idle commits, byte-budgeted LRU files, instant UI snapshot | < 250ms warm project |
| Share inbox auto-drain and ingestion | Triggered flow | \`fotos.expo\` (\`FotosShareInboxAutoDrain.ts\`, \`FotosMediaLibrarySync.ts\`) | Triggered by: Import shared photos. Triggers: PhotoKit library sync | Drained App Group queue, deduplicated \`FotosEntry\` records, cleared staging files | < 2s per queued file |
| Live stream discovery, capability negotiation, and batched tile projection | Triggered flow | \`fotos.core\`, \`fotos.expo\`, \`fotos.fire\`, \`fotos.browser\`, \`one\` | Triggered by: Browse Library; Fire TV gallery; Gallery streams; Discovery and CHUM sync. Triggers: Active stream staging cache and ingest | Unified \`Now\` and \`Available\` feed projection covering local cameras/mics, LAN QuicVC cameras, and peer WebRTC streams with capability-scaled batched tile updates | < 50ms batch tick; 0 photo-grid relayouts |
| Active stream staging cache and whole/partial Gallery ingestion | Triggered flow | \`fotos.core\`, \`fotos.expo\`, \`fotos.fire\`, \`fotos.browser\`, \`one\` | Triggered by: Gallery streams; Live stream projection and batching | Bounded native/local time-indexed cache for active \`Now\` feeds (off JS bridge, off CHUM) with whole, trimmed-clip, or still-frame ingestion into canonical \`FotosEntry\` records | < 1.5s still / < 4s clip ingest |

## Sign in, restore session, and bind Glue identity

\`\`\`text
[Launch fotos.expo | fotos.fire]
  ├─ fotos.expo:
  │   → [Read SecureStore / Glue enrollment credentials]
  │   ├─ Credentials present → [Auto-login MultiUser]
  │   │   ⇒ [Triggered: Mobile runtime boot and deferred module graph]
  │   │   → [Show live startup stage + progress bar]
  │   │   → [navigationRef.isReady() && rootNavigationState?.key]
  │   │   → [Replace route to /(tabs)/library (never null white screen)]
  │   └─ No credentials → [Show Glue sign-in / Local identity screen]
  │       → [loginWithGlueEnrollment | register local]
  │       → [Install Glue binding profile in settings]
  │       ⇒ [Triggered: Mobile runtime boot and deferred module graph]
  └─ fotos.fire:
      → [Load or mint stable SecureStore Fire TV device identity]
      ⇒ [Triggered: Fire TV runtime boot and cached gallery hydration]
\`\`\`

## Browse, filter, scrub, and search Library

\`\`\`text
[Open /(tabs)/library]
  ├─ Local PhotoKit paging (90 assets/page) → [Immediate grid paint]
  ├─ Owned + Shared ONE gallery read (useFotosGalleryEntries)
  │   ⇒ [Triggered: Received share verification and trust projection]
  │   → [Merge local PhotoKit assets + owned/shared FotosEntry by contentHash]
  ├─ Background indexing (if not suspended by pairing/sharing)
  │   ⇒ [Triggered: PhotoKit library indexing and preview generation]
  └─ User filters (All | Local | Shared | Albums | People) / Search / Timeline Scrub
      → [Memoized makeRows + FlashList scrollToOffset]
\`\`\`

## Pair devices via QR, Universal Link, or invite

\`\`\`text
[Fire TV: Press "Pair a device"]
  → [ConnectionModule.connectionPlan.createPairingInvitation({mode: 'IoP'})]
  → [Render QR for https://fotos.one/invites/invitePartner?invited=true#<json>]
[Phone: Camera scan | Universal Link | In-app QR | Paste invite]
  → [Suspend FotosLibraryAutoSync]
  → [app/+native-intent.tsx preserves #fragment → /pair-device]
  → [acceptFotosPairingInvitation(model, url)]
  ├─ Key mismatch → [Fail closed on both phone & TV → require explicit Trust New Key]
  └─ Authenticated handshake
      → [Fire TV: onPairingPeerAuthenticated pauses projection scans]
      → [Fire TV: onPairingSuccess returns immediately (defers PersonalTrust write)]
      → [Phone: receives success → sends success_received]
      → [Fire TV: onPairingAcknowledged writes 'trusted' + clears QR modal]
      ⇒ [Triggered: Discovery, transport matching, and CHUM sync]
      → [Phone transitions to Select Collections (zero photo access granted yet)]
\`\`\`

## Select, share, and revoke collections

\`\`\`text
[Open /pair-device?peerId=<tv> (freshly paired or from Devices tab)]
  → [Suspend FotosLibraryAutoSync so UI & export own JS thread]
  → [Parallel: readOwnedFotosCollectionsFast + listSharedFotosCollectionsForPeer + native albums]
  → [User checks / unchecks collections → computeCollectionShareDiff]
  → [For each newly checked collection]:
      ├─ Ensure native album indexed & TV-HD 1920px preview variants generated
      │   ⇒ [Triggered: PhotoKit library indexing and preview generation]
      └─ Commit grant
          ⇒ [Triggered: Scope closure, signed certificate chain, and access commit]
  → [For each unchecked collection]:
      └─ Commit single-peer revocation (retaining other recipients)
          ⇒ [Triggered: Scope closure, signed certificate chain, and access commit]
  ⇒ [Triggered: Discovery, transport matching, and CHUM sync]
\`\`\`

## Browse Fire TV gallery, fullscreen viewer, and slideshow

\`\`\`text
[Fire TV ready with verified photos]
  → [Render compact TV top bar + 4-column safe-area grid (exact row height)]
  ├─ D-pad Up/Down/Left/Right → [Focus tile → smooth scrollToIndex centered in viewport]
  ├─ Select photo → [Open PhotoViewer (contain framing, HD or progressive thumbnail)]
  │   → [touchPhoto updates LRU timestamp in BlobMediaCache without full re-project]
  ├─ Play/Pause → [8-second slideshow cycling playable HD/thumbnail photos]
  ├─ Back → [Close viewer and restore focus to lastSelectedId row]
  └─ Revocation arrival → [Synchronous clear of viewer + gallery before re-projection]
\`\`\`

## Fire TV coalesced media projection and LRU cache

\`\`\`text
[Incoming CHUM import batch | Trust/Certificate event | Boot]
  ├─ Authorization / Trust change (FotosShareManifest | FotosShareCertificateChain | Trust):
  │   ├─ If revocation/trust change & photos shown → [Synchronously clear displayed photos]
  │   ├─ Invalidate signature verification cache on trust/key change
  │   └─ Schedule coalesced projection (trailing debounce during active CHUM burst)
  ├─ Media arrival (BLOB | FotosEntry | FotosMediaVariant):
  │   ├─ Update syncActivity badge (count FotosEntry arrivals, never raw BLOBs)
  │   ├─ Do NOT re-run full projectPhotos() per BLOB while manifest is missing or CHUM streams
  │   └─ Schedule trailing projection once batch settles / CHUM ends (only if verified scopes exist)
  └─ Projection pass (single serialized loop):
      → [Verify newest certificate chain per scope (cached by signatureHash + trustEpoch)]
      → [Compute dynamic disk budget: clamp(free - reserve, 64 MiB, max)]
      → [planFireTvMaterialization: Thumbnail → Favorite → Collection → LRU]
      → [Materialize admitted BLOBs into Paths.cache/fotos.fire.media; evict unauthorized]
      → [Publish FireTvSnapshot to React UI only when photo list or cache actually changed]
\`\`\`

## Browse Available & Now streams, configure, and ingest

\`\`\`text
[Open Gallery (fotos.expo | fotos.fire | fotos.browser)]
  ├─ Pinned above Today (collapsed when empty; decoupled from date scrubber):
  │   ├─ [Now]: Active live feeds (and stopped feeds holding un-ingested cache)
  │   │   ├─ Many live feeds updated via single capability-scaled batched scheduler
  │   │   │   (smooth on capable devices; slow batched keyframes on Fire TV / restricted)
  │   │   └─ Tap tile → [Open Media Viewer (live playback + timeshift scrub if cached)]
  │   │       ├─ Grab still / Trim clip [in..out] / Ingest whole session
  │   │       │   ⇒ [Triggered: Active stream staging cache and whole/partial Gallery ingestion]
  │   │       │   → [Materialize canonical FotosEntry (contentHash, streamId, capturedAt)]
  │   │       │   → [Lands in Today / capture-date timeline]
  │   │       └─ Stop / Turn off → [Keep cached-ended tile until ingested/discarded, or return to Available]
  │   └─ [Available]: Unaccepted / inactive live sources (current state only; zero history/buffer)
  │       ├─ Local device cameras and microphones
  │       ├─ Direct LAN cameras (ESP32-CAM over QuicVC ME32)
  │       ├─ Shared / offered peer streams (WebRTC over CHUM LiveStreamSignaling)
  │       └─ Tap tile → [Open Stream Info & Config sheet FIRST (never auto-activates)]
  │           ├─ Inspect live current-state preview (visibility- & consent-gated), capabilities, transport
  │           ├─ Choose quality, local staging cache (off / ring / session), and persistence options
  │           └─ [Turn On / Accept] → [Promote feed from Available → Now]
  │               ⇒ [Triggered: Live stream discovery, capability negotiation, and batched tile projection]
  │               ⇒ [Triggered: Active stream staging cache and whole/partial Gallery ingestion]
\`\`\``,
} as const;

export const FOTOS_APP_FLOWS: readonly FotosAppFlowSeed[] = [
  // =========================================================================
  // APP FLOWS (User-facing entry points)
  // =========================================================================
  {
    id: 'fotos.app.flow.sign-in-and-identity',
    kind: 'app',
    title: 'Sign in, restore session, and bind Glue identity',
    description: 'Authenticate or auto-restore the local ONE identity on mobile or Fire TV, optionally bind a Glue identity, and enter the main navigation shell without dead-end screens.',
    purpose: 'Bring the user from cold launch to an authenticated, identity-consistent workspace with visible startup progress.',
    surfaces: ['fotos.expo', 'fotos.fire'],
    actorRoles: ['owner', 'tv-viewer'],
    triggerHints: ['User launches Fotos on iOS/Android or Fire TV, or signs in with Glue ID.'],
    triggers: [
      'fotos.triggered.flow.mobile-runtime-boot',
      'fotos.triggered.flow.fire-tv-runtime-boot',
    ],
    triggeredBy: [],
    inputRequirements: [
      'SecureStore credentials or user-provided Glue enrollment receipt / local registration',
      'Configured CommServer URL and Glue authority root public keys',
    ],
    steps: [
      {
        id: 'load-credentials',
        title: 'Load persisted credentials or prompt sign-in',
        actorRole: 'app-shell',
        intent: 'Read device or user credentials from SecureStore without blocking the UI thread; render sign-in if none exist.',
        expectedOutputs: ['Resolved identity credentials or sign-in screen'],
      },
      {
        id: 'open-one-account',
        title: 'Open ONE MultiUser instance and boot runtime',
        actorRole: 'runtime',
        intent: 'Authenticate MultiUser, install any pending Glue enrollment receipt, and emit live startup progress stages.',
        expectedOutputs: ['Active ONE ownerId and instanceId', 'Initialized runtime'],
      },
      {
        id: 'enter-shell',
        title: 'Enter primary navigation shell safely',
        actorRole: 'app-shell',
        intent: 'Wait for router readiness before replacing the root route on mobile, or render gallery/pairing shell on Fire TV.',
        expectedOutputs: ['Visible Library tab or Fire TV gallery; never a blank white screen'],
      },
    ],
    outputContracts: [
      'Authenticated ONE Person and Instance with preserved Glue binding metadata',
      'Settings reflects bound Glue display name rather than local fallback',
      'Navigation reaches /(tabs)/library deterministically after startup',
    ],
    verificationChecks: [
      'Warm restart on iOS enters /(tabs)/library without white screen.',
      'Glue-bound identity shows display name and label in Settings.',
      'Fire TV reopens the same device identity across app restarts.',
    ],
    latencyBudgetMs: {
      target: 2500,
      hardCeiling: 6000,
      metric: 'Launch to interactive authenticated shell',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/app/_layout.tsx',
      'repo://fotos/fotos.expo/app/index.tsx',
      'repo://fotos/fotos.expo/src/settings-identity.ts',
      'repo://fotos/fotos.expo/ios-ui/services/glue-login.ts',
      'repo://fotos/fotos.fire/src/runtime/identity.ts',
    ],
  },
  {
    id: 'fotos.app.flow.browse-and-search-library',
    kind: 'app',
    title: 'Browse, filter, scrub, and search Library',
    description: 'Display merged local PhotoKit photos, owned ONE entries, and verified inbound shared scopes in a day-grouped FlashList with timeline scrubbing, search, and pinned Now/Available live stream sections above Today.',
    purpose: 'Give the owner immediate, fluid access to their entire photo, movie, and live-stream timeline regardless of background indexing or network state.',
    surfaces: ['fotos.expo'],
    actorRoles: ['owner'],
    triggerHints: ['User opens Library tab, filters by Local/Shared/Albums/People, types a search query, or drags the timeline scrubber.'],
    triggers: [
      'fotos.triggered.flow.photokit-library-sync',
      'fotos.triggered.flow.received-share-verification',
      'fotos.triggered.flow.live-stream-projection-and-batching',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Initialized mobile Model with ownerId',
      'PhotoKit permission (optional for shared-only browsing)',
    ],
    steps: [
      {
        id: 'page-local-assets',
        title: 'Page local PhotoKit assets immediately',
        actorRole: 'fotos.expo',
        intent: 'Fetch 90-asset pages from native PhotoKit so thumbnails appear before full ONE manifest scans complete.',
        expectedOutputs: ['First page of local PhotoKit assets rendered'],
      },
      {
        id: 'merge-one-gallery',
        title: 'Merge ONE owned entries and verified shared scopes',
        actorRole: 'fotos.expo',
        intent: 'Resolve the current owned manifest; reuse the persisted owned projection only for the same owner, exact manifest hash, and complete entry/collection ref coverage. Display incomplete results provisionally without memoizing or saving them; retry missing refs on arrival-driven refresh even if the manifest hash is unchanged. Verify inbound scopes independently and coalesce gallery refreshes across sync bursts.',
        expectedOutputs: ['Merged FotosGalleryItem[] grouped by calendar day'],
      },
      {
        id: 'inspect-sharing-overview',
        title: 'Inspect outbound collections and inbound shared scopes',
        actorRole: 'owner',
        intent: 'Use the Shared overview to identify recipients and issuers, open scoped photo previews, and return to Select Collections to manage an outbound peer grant.',
        expectedOutputs: ['Separate outbound and inbound scope summaries with human names and bounded previews'],
      },
      {
        id: 'filter-and-scrub',
        title: 'Filter, search, and scrub timeline smoothly',
        actorRole: 'fotos.expo',
        intent: 'Compute rows via memoized makeRows and jump FlashList rows via FotosTimelineScrubber without re-reading storage.',
        expectedOutputs: ['Responsive filtered grid and exact day jump'],
      },
    ],
    outputContracts: [
      'Local photos render within first frame after Library mount',
      'Shared photos are cleared synchronously on trust or revocation events',
    ],
    verificationChecks: [
      'Filtering and timeline scrubbing run without storage I/O.',
      'Revocation removes shared items from Library immediately.',
      'A missing entry or collection arriving under the same exact manifest completes a provisional projection, including after restoring an older partial snapshot; complete snapshots still hit the warm/cold cache.',
    ],
    latencyBudgetMs: {
      target: 300,
      hardCeiling: 1000,
      metric: 'Tab open to first photo grid paint',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/app/(tabs)/library.tsx',
      'repo://fotos/fotos.expo/ios-ui/hooks/useFotosMobileGallery.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosMobileGallery.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosStartupCache.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosSharingOverview.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosTimelineScrubberModel.ts',
    ],
  },
  {
    id: 'fotos.app.flow.pair-device',
    kind: 'app',
    title: 'Pair devices via QR, Universal Link, or invite',
    description: 'Authenticate a Fire TV or peer device via IoP/IoM QR invitation, Universal Link handoff, or pasted invite while keeping pairing strictly separate from photo sharing.',
    purpose: 'Establish mutual cryptographic trust and a live CHUM route between two devices in a single guided pass.',
    surfaces: ['fotos.fire', 'fotos.expo', 'fotos.browser'],
    actorRoles: ['owner', 'tv-viewer'],
    triggerHints: ['User selects "Pair a device" on Fire TV and scans the QR code on their phone.'],
    triggers: [
      'fotos.triggered.flow.discovery-and-chum-sync',
      'fotos.triggered.flow.received-share-verification',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Fire TV ConnectionModule ready to mint an IoP invitation',
      'Authenticated fotos.expo runtime on mobile',
    ],
    steps: [
      {
        id: 'create-qr',
        title: 'Mint IoP invitation and display QR on Fire TV',
        actorRole: 'fotos.fire',
        intent: 'Create a single-use IoP invitation URL targeting https://fotos.one and render it cleanly in the TV modal.',
        expectedOutputs: ['Active pairing token and scannable QR code on TV'],
      },
      {
        id: 'route-invitation',
        title: 'Route scanned QR or Universal Link to /pair-device',
        actorRole: 'fotos.expo',
        intent: 'Preserve URL #fragment across Universal Link / browser handoff / camera scan and suspend background library auto-sync.',
        expectedOutputs: ['Canonical invitation URL delivered to PairDeviceScreen'],
      },
      {
        id: 'handshake-and-trust',
        title: 'Complete authenticated handshake and defer heavy trust writes',
        actorRole: 'runtime',
        intent: 'Complete protocol acknowledgement before committing heavy PersonalTrust writes on ARMv7, pausing TV projection scans during handshake, and failing closed on key mismatch.',
        expectedOutputs: ['Trusted peer on both devices', 'QR modal transitions to Connected', 'Zero photo access granted yet'],
      },
    ],
    outputContracts: [
      'Both devices record mutual trusted peer identity with human-readable display names',
      'Key mismatch stops pairing until explicit user confirmation',
      'Phone advances straight to Select Collections for IoP peers',
    ],
    verificationChecks: [
      'Pairing never writes FotosShareManifest or FotosShareCertificate.',
      'Fire TV never times out the phone during pairing acknowledgement.',
      'Active-token pairing completion clears QR and ignores unrelated tokens.',
    ],
    latencyBudgetMs: {
      target: 4000,
      hardCeiling: 10000,
      metric: 'QR scan to authenticated pairing acknowledgement',
    },
    sourceRefs: [
      'repo://fotos/fotos.fire/src/runtime/FireTvRuntime.ts',
      'repo://fotos/fotos.fire/src/runtime/RuntimeController.ts',
      'repo://fotos/fotos.expo/app/+native-intent.tsx',
      'repo://fotos/fotos.expo/app/pair-device.tsx',
      'repo://fotos/fotos.expo/ios-ui/services/FotosPairingInvitation.ts',
      'repo://fotos/docs/flows/04-fire-tv-qr-collection-sharing.md',
    ],
  },
  {
    id: 'fotos.app.flow.share-and-revoke-collections',
    kind: 'app',
    title: 'Select, share, and revoke collections',
    description: 'Load owned collections rapidly, prepare missing TV-HD preview variants on demand, and commit grants or single-peer revocations for a paired peer.',
    purpose: 'Give the owner explicit, reversible per-collection control over what appears on a TV or peer device.',
    surfaces: ['fotos.expo', 'fotos.browser'],
    actorRoles: ['publisher', 'owner'],
    triggerHints: ['User arrives at Select Collections after pairing or taps Collections on a paired peer in Devices.'],
    triggers: [
      'fotos.triggered.flow.photokit-library-sync',
      'fotos.triggered.flow.share-scope-publication',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Trusted recipient Person ID',
      'Owned FotosManifest and PhotoKit album access',
    ],
    steps: [
      {
        id: 'load-collections-fast',
        title: 'Load owned collections and active peer share state fast',
        actorRole: 'fotos.expo',
        intent: 'Suspend background full-library sync and read only FotosCollection objects + one cover per collection + existing peer certificates.',
        expectedOutputs: ['Selectable collection list with existing shares pre-checked'],
      },
      {
        id: 'ensure-previews',
        title: 'Index unindexed albums and materialize TV-HD preview variants',
        actorRole: 'fotos.expo',
        intent: 'For newly selected collections, ensure entries exist and generate bounded 1920px preview BLOBs with live progress.',
        expectedOutputs: ['Complete FotosEntry hashes with thumbnail and preview variants'],
      },
      {
        id: 'commit-diff',
        title: 'Commit minimal grant and revocation diff',
        actorRole: 'fotos.core',
        intent: 'Grant newly checked collections and revoke unchecked collections without affecting other recipients.',
        expectedOutputs: ['Durable signed certificates and updated manifest IdAccess'],
      },
    ],
    outputContracts: [
      'Select Collections opens in O(|collections|), not O(|entire library|)',
      'Revocation removes only the target peer and preserves other direct recipients',
    ],
    verificationChecks: [
      'readOwnedFotosCollectionsFast avoids scanning all FotosEntry objects or trust.refreshCaches().',
      'computeCollectionShareDiff produces exact add/remove sets.',
      'Revoking a collection signs and publishes the revoked certificate before replacing manifest IdAccess.',
    ],
    latencyBudgetMs: {
      target: 500,
      hardCeiling: 2000,
      metric: 'Select Collections screen open to interactive collection list',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/app/pair-device.tsx',
      'repo://fotos/fotos.expo/ios-ui/services/FotosCollectionSelection.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosMobileCollectionShare.ts',
      'repo://fotos/fotos.expo/ios-ui/hooks/useFotosMobileGallery.ts',
      'repo://fotos/docs/flows/01-publish-scope-access.md',
    ],
  },
  {
    id: 'fotos.app.flow.fire-tv-gallery-and-slideshow',
    kind: 'app',
    title: 'Browse Fire TV gallery, fullscreen viewer, and slideshow',
    description: 'Present verified shared photos, streamable videos, and Now/Available live stream sections in a safe-area 16:9 TV grid with accurate D-pad row focus scrolling, progressive HD fullscreen viewer, and 8-second slideshow.',
    purpose: 'Deliver a crisp, living-room-grade TV media experience where rows are never clipped, live feeds stay within Fire TV decode budgets, and D-pad focus moves smoothly.',
    surfaces: ['fotos.fire'],
    actorRoles: ['tv-viewer'],
    triggerHints: ['User navigates the Fire TV gallery with the remote, opens a photo fullscreen, or starts slideshow.'],
    triggers: [
      'fotos.triggered.flow.fire-tv-runtime-boot',
      'fotos.triggered.flow.fire-tv-media-projection',
      'fotos.triggered.flow.live-stream-projection-and-batching',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Verified active FirePhoto[] projected by FireTvRuntime',
      'TV window dimensions and D-pad / Play-Pause / Back remote events',
    ],
    steps: [
      {
        id: 'render-safe-viewport',
        title: 'Render compact TV chrome and exact-height 4-column grid',
        actorRole: 'fotos.fire',
        intent: 'Keep header compact so two full rows fit comfortably inside TV overscan safe margins, with exact getItemLayout height matching rendered PhotoTile height.',
        expectedOutputs: ['Unclipped 4-column gallery grid with readable labels (no raw SHA-256 hashes)'],
      },
      {
        id: 'track-dpad-focus',
        title: 'Center focused row smoothly on D-pad navigation',
        actorRole: 'fotos.fire',
        intent: 'Scroll the FlatList to keep the focused row fully inside the viewport on tile focus, using memoized tiles to avoid frame drops.',
        expectedOutputs: ['Zero clipped focused rows; < 16ms focus transitions'],
      },
      {
        id: 'open-and-play',
        title: 'Open progressive HD fullscreen viewer and slideshow',
        actorRole: 'fotos.fire',
        intent: 'Display HD preview when cached or thumbnail immediately with PREVIEW pill, update LRU touch without triggering a full re-projection, and advance slideshow every 8 seconds.',
        expectedOutputs: ['Instant fullscreen photo open and smooth slideshow playback'],
      },
    ],
    outputContracts: [
      'No row clipped at top or bottom when focused via D-pad',
      'Opening a photo never triggers a multi-second storage re-projection',
      'Revocation synchronously closes the viewer and clears displayed photos',
    ],
    verificationChecks: [
      'Exact tile height equals rendered PhotoTile height including borders, padding, and caption.',
      'Raw 64-character hex content hashes are never displayed as tile titles.',
      'Opening a photo updates LRU access metadata in O(1) without calling projectPhotos().',
    ],
    latencyBudgetMs: {
      target: 100,
      hardCeiling: 300,
      metric: 'D-pad select to fullscreen photo display',
    },
    sourceRefs: [
      'repo://fotos/fotos.fire/src/runtime/liveFeeds.ts',
      'repo://fotos/fotos.fire/src/ui/FireTvLiveSections.tsx',
      'repo://fotos/fotos.fire/src/ui/LiveStreamInfoModal.tsx',
      'repo://fotos/fotos.fire/src/ui/FireTvApp.tsx',
      'repo://fotos/fotos.fire/src/ui/navigation.ts',
      'repo://fotos/fotos.fire/src/ui/types.ts',
      'repo://fotos/fotos.fire/src/runtime/RuntimeController.ts',
    ],
  },
  {
    id: 'fotos.app.flow.import-share-inbox',
    kind: 'app',
    title: 'Import shared photos from Share Inbox',
    description: 'Receive photos shared from iOS Photos or other apps via the Share Extension App Group queue and import them into the owner ONE library.',
    purpose: 'Allow users to bring specific photos into Fotos without granting full library sync or losing original quality.',
    surfaces: ['fotos.expo'],
    actorRoles: ['owner'],
    triggerHints: ['User shares photos to Fotos from the OS Share Sheet or opens /share-selection.'],
    triggers: ['fotos.triggered.flow.share-inbox-drain'],
    triggeredBy: [],
    inputRequirements: [
      'Pending media files staged in the App Group Share Inbox',
      'Authenticated mobile Model',
    ],
    steps: [
      {
        id: 'inspect-inbox',
        title: 'List staged Share Inbox files',
        actorRole: 'fotos.expo',
        intent: 'Read staged items from the native App Group container and present selection or auto-drain status.',
        expectedOutputs: ['List of staged photos ready for import'],
      },
      {
        id: 'ingest-selected',
        title: 'Ingest selected files into ONE storage',
        actorRole: 'fotos.expo',
        intent: 'Trigger Share Inbox drain to hash, deduplicate, and store FotosEntry + original BLOBs in the owner manifest.',
        expectedOutputs: ['Durable FotosEntry objects and cleaned staging queue'],
      },
    ],
    outputContracts: [
      'Imported photos appear in Library and are shareable with full original BLOBs',
      'Staged files are deleted only after durable ONE storage succeeds',
    ],
    verificationChecks: [
      'Duplicate files deduplicate by contentHash without creating duplicate entries.',
      'Failed imports keep staged files for retry.',
    ],
    latencyBudgetMs: {
      target: 2000,
      hardCeiling: 5000,
      metric: 'Per-batch Share Inbox ingestion',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/app/share-selection.tsx',
      'repo://fotos/fotos.expo/ios-ui/services/FotosShareInbox.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosShareSelection.ts',
    ],
  },
  {
    id: 'fotos.app.flow.manage-devices-and-settings',
    kind: 'app',
    title: 'Manage devices, discovery, and runtime settings',
    description: 'Inspect bound Glue identity, paired IoM/IoP devices, active connections, local network discovery toggles, and runtime diagnostics.',
    purpose: 'Make identity, trust, sync state, and paired TVs transparent and manageable from one place.',
    surfaces: ['fotos.expo'],
    actorRoles: ['owner'],
    triggerHints: ['User opens Devices, Runtime, or Settings tabs.'],
    triggers: [
      'fotos.triggered.flow.mobile-runtime-boot',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Initialized mobile Model with SettingsPlan and DevicesPlan',
    ],
    steps: [
      {
        id: 'render-identity-and-peers',
        title: 'Render bound Glue identity and paired device status',
        actorRole: 'fotos.expo',
        intent: 'Read bound Glue profile, IoM devices, and trusted IoP peers (including Fire TV) with live connection indicators.',
        expectedOutputs: ['Accurate identity card and paired devices list'],
      },
      {
        id: 'apply-settings',
        title: 'Persist setting toggles and apply transport changes',
        actorRole: 'fotos.expo',
        intent: 'Update SettingsPlan sections (discovery, sharing, analytics) and reconcile mDNS/UDP providers without blocking UI.',
        expectedOutputs: ['Persisted settings and updated runtime transport posture'],
      },
    ],
    outputContracts: [
      'Glue-signed-in users see their Glue identity name and label',
      'Paired Fire TVs offer one-tap access to Select Collections',
    ],
    verificationChecks: [
      'resolveSettingsIdentitySummary resolves Glue displayName from getGlueBoundIdentityProfile.',
      'Toggling discovery persists across restart.',
    ],
    latencyBudgetMs: {
      target: 200,
      hardCeiling: 800,
      metric: 'Settings or Devices tab open to interactive render',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/app/(tabs)/devices.tsx',
      'repo://fotos/fotos.expo/app/(tabs)/settings.tsx',
      'repo://fotos/fotos.expo/app/(tabs)/runtime.tsx',
      'repo://fotos/fotos.expo/src/settings-identity.ts',
      'repo://fotos/fotos.expo/ios-ui/fotos-settings.ts',
    ],
  },
  {
    id: 'fotos.app.flow.gallery-invitation',
    kind: 'app',
    title: 'Create and redeem ad-hoc gallery invitation',
    description: 'Mint a guest gallery invitation on fotos.one, redeem it in a guest browser, and deliver only the invited scope through signed certificates.',
    purpose: 'Enable frictionless browser-to-browser photo sharing without exposing unshared scopes.',
    surfaces: ['fotos.browser'],
    actorRoles: ['publisher', 'guest'],
    triggerHints: ['Publisher creates a gallery invitation link and guest opens it in a browser.'],
    triggers: [
      'fotos.triggered.flow.share-scope-publication',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Publisher ONE identity and chosen gallery/collection scope',
      'Guest browser session',
    ],
    steps: [
      {
        id: 'issue-gallery-invite',
        title: 'Create scoped invitation URL',
        actorRole: 'fotos.browser',
        intent: 'Generate invitation metadata bound to the selected scope without granting global library access.',
        expectedOutputs: ['Shareable invitation link'],
      },
      {
        id: 'redeem-and-deliver',
        title: 'Redeem invitation, commit scope grant, and sync',
        actorRole: 'fotos.browser',
        intent: 'Complete peer pairing, commit the scope certificate/manifest grant, and project verified photos.',
        expectedOutputs: ['Guest views only the invited scope'],
      },
    ],
    outputContracts: [
      'Guest receives only entries authorized by the invited scope certificate',
    ],
    verificationChecks: [
      'Ad-hoc gallery invitation protocol verifies scoped delivery and revocation.',
    ],
    latencyBudgetMs: {
      target: 5000,
      hardCeiling: 12000,
      metric: 'Invite link open to verified scope visible',
    },
    sourceRefs: [
      'repo://fotos/docs/flows/03-gallery-invitation.md',
      'repo://fotos/fotos.browser/app-book.mjs',
    ],
  },
  {
    id: 'fotos.app.flow.browse-and-activate-gallery-streams',
    kind: 'app',
    title: 'Browse Available & Now streams, configure, and ingest',
    description: 'Surface live streams as first-class media in Gallery through two pinned sections above Today: Now (active feeds) and Available (local cameras, local microphones, LAN cameras, and shared remote streams not yet accepted or turned on), with info-first inspection, capability-scaled batched updates, and optional active-feed caching for later whole or partial ingestion.',
    purpose: 'Unify local capture devices, LAN cameras, and shared peer live streams with pictures and movies inside Gallery while preserving explicit consent, device resource budgets, and content-addressed media identity.',
    surfaces: ['fotos.expo', 'fotos.fire', 'fotos.browser'],
    actorRoles: ['owner', 'tv-viewer', 'recipient'],
    triggerHints: ['User opens Gallery with local cameras/microphones, LAN cameras, or shared streams present, taps an Available tile to inspect info and turn it on, or opens a Now tile to view, scrub, or ingest.'],
    triggers: [
      'fotos.triggered.flow.live-stream-projection-and-batching',
      'fotos.triggered.flow.live-stream-cache-and-ingest',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    triggeredBy: [],
    inputRequirements: [
      'Enumerated local camera/microphone devices, LAN QuicVC camera endpoints, or authenticated peer live stream offers',
      'Local runtime capability profile (decode concurrency, batched refresh tier, local cache budget, persistence support)',
    ],
    steps: [
      {
        id: 'surface-now-and-available',
        title: 'Render Now and Available sections above Today',
        actorRole: 'gallery-ui',
        intent: 'Pin Now (active feeds and stopped feeds retaining un-ingested cache) and Available (local cameras/mics, LAN cameras, and unaccepted shared streams) above the Today date group, hidden when empty and decoupled from the chronological date scrubber.',
        expectedOutputs: ['Gallery displays live streams alongside photos and movies without invalidating date-grouped rows'],
      },
      {
        id: 'inspect-available-info-first',
        title: 'Inspect Available stream info and configure before turning on',
        actorRole: 'owner',
        intent: 'Show current-state preview only (zero buffer or history, consent-gated for peer offers) on Available tiles; tapping opens a Stream Info & Config sheet first showing source capabilities, transport, quality, and local cache/persistence options before Turn On / Accept or Dismiss.',
        expectedOutputs: ['Explicit user confirmation with chosen quality, cache, and persistence config'],
      },
      {
        id: 'view-many-live-in-now',
        title: 'Monitor multiple Now feeds and open fullscreen live/timeshift viewer',
        actorRole: 'tv-viewer',
        intent: 'Allow many active Now feeds simultaneously using a single batched tile refresh scheduler (slow batched keyframe updates on capability-restricted devices like Fire TV); tapping a Now tile opens the media viewer with full-rate live playback and timeshift scrubbing when cached.',
        expectedOutputs: ['Responsive multi-feed Gallery wall and full-rate viewer within device CPU/RAM limits'],
      },
      {
        id: 'ingest-whole-or-parts',
        title: 'Ingest cached active or ended stream in whole or parts',
        actorRole: 'owner',
        intent: 'Capture a still frame, select a trimmed clip range [inMs, outMs], or ingest the whole cached session into canonical content-addressed FotosEntry media placed under its capture date.',
        expectedOutputs: ['Immutable FotosEntry photo/video items linked via streamId and placed in Today / capture date'],
      },
    ],
    outputContracts: [
      'Available tiles never retain history, allocate recording buffers, or bypass WebRTC admission consent',
      'Tapping an Available tile always opens Stream Info & Config before activating capture or remote media',
      'Live feeds stay keyed by stream/source identity; only ingested stills, clips, or recordings create FotosEntry records',
      'Multiple active Now feeds degrade gracefully to batched slow tile updates on capability-restricted devices',
    ],
    verificationChecks: [
      'Local cameras and microphones, LAN QuicVC cameras, and unaccepted shared peer streams appear in Available when present and collapse cleanly when empty.',
      'Tapping an Available tile opens info/config first without starting unconsented media transport.',
      'Many active Now feeds coalesce visual updates through one batched scheduler without re-projecting date-grouped photo rows.',
      'Ingesting a still, trimmed clip, or whole cached session creates a content-addressed FotosEntry with streamId and capture timestamp.',
    ],
    latencyBudgetMs: {
      target: 250,
      hardCeiling: 1500,
      metric: 'Available tile tap to Stream Info sheet open (target) / Turn On to live frame (ceiling)',
    },
    sourceRefs: [
      'repo://fotos/fotos.core/src/live-streams.ts',
      'repo://fotos/fotos.core/src/live-tile-scheduler.ts',
      'repo://fotos/fotos.core/src/live-stream-ingest.ts',
      'repo://fotos/fotos.expo/app/(tabs)/library.tsx',
      'repo://fotos/fotos.expo/ios-ui/services/FotosLocalMediaSources.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosLiveFeedManager.ts',
      'repo://fotos/fotos.expo/ios-ui/components/FotosGalleryLiveSections.tsx',
      'repo://fotos/fotos.expo/ios-ui/components/FotosLiveStreamInfoSheet.tsx',
      'repo://fotos/fotos.expo/ios-ui/components/FotosLiveStreamViewer.tsx',
      'repo://fotos/fotos.expo/ios-ui/services/FotosLiveCastService.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosEsp32CameraService.ts',
      'repo://fotos/fotos.fire/src/runtime/liveFeeds.ts',
      'repo://fotos/fotos.fire/src/ui/FireTvLiveSections.tsx',
      'repo://fotos/fotos.fire/src/ui/LiveStreamInfoModal.tsx',
      'repo://fotos/fotos.fire/src/ui/FireTvApp.tsx',
      'repo://fotos/fotos.fire/src/ui/LiveCastView.tsx',
      'repo://fotos/fotos.ui/src/components/PhotoGrid.tsx',
      'repo://fotos/docs/fotos-media-model.md',
    ],
  },

  // =========================================================================
  // TRIGGERED FLOWS (Durable runtime, indexing, sync, and projection engines)
  // =========================================================================
  {
    id: 'fotos.triggered.flow.mobile-runtime-boot',
    kind: 'triggered',
    title: 'Mobile runtime boot and deferred module graph',
    description: 'Initialize ONE.core MultiUser, Settings/Secrets/Devices plans, and the module graph on iOS/Android while deferring incoming network routes, journal assemblies, and mDNS discovery until after the UI opens.',
    purpose: 'Get the user into their photo Library fast while bringing up P2P networking and discovery cleanly in the background.',
    surfaces: ['fotos.expo', 'one'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on MultiUser login during app launch or sign-in.'],
    triggers: ['fotos.triggered.flow.discovery-and-chum-sync'],
    triggeredBy: [
      'fotos.app.flow.sign-in-and-identity',
      'fotos.app.flow.manage-devices-and-settings',
    ],
    inputRequirements: [
      'Authenticated MultiUser ownerId and instanceId',
      'Fotos runtime recipe and sync-rule config',
    ],
    steps: [
      {
        id: 'prepare-plans',
        title: 'Register settings, secrets, and devices plans',
        actorRole: 'fotos.expo',
        intent: 'Initialize InstanceSettingsStorage, install pending Glue enrollment, and register core plans.',
        expectedOutputs: ['Ready SettingsPlan, SecretsPlan, DevicesPlan'],
      },
      {
        id: 'init-module-graph',
        title: 'Initialize ModuleRegistry with deferred incoming routes',
        actorRole: 'runtime',
        intent: 'Enable connection.setDeferredIncomingRouteStart(true) so ConnectionsModel.init runs in background after local models are ready.',
        expectedOutputs: ['Initialized Core, Trust, PersonalTrust, Chat, Connection, Device, Instance modules'],
      },
      {
        id: 'deferred-post-init',
        title: 'Run journal assemblies, discovery, and trusted peer routes in background',
        actorRole: 'fotos.expo',
        intent: 'Emit onOneModelsReady immediately, then run createInstanceAssemblies, initializeDiscoveryCollection, and scheduleTrustedFotosPeerConnections asynchronously.',
        expectedOutputs: ['Live CHUM routes for paired peers and mDNS discovery active'],
      },
    ],
    outputContracts: [
      'onOneModelsReady fires without blocking on CommServer or WebSocket handshakes',
      'Paired Fire TV peers automatically reconnect once ConnectionsModel enters Initialised',
    ],
    verificationChecks: [
      'createFotosRuntimeModules sets deferred incoming route start.',
      'Model.init logs stage timings and emits onStartupProgress monotonically.',
    ],
    latencyBudgetMs: {
      target: 3000,
      hardCeiling: 6000,
      metric: 'MultiUser login to onOneModelsReady',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/ios-ui/Model.ts',
      'repo://fotos/fotos.expo/ios-ui/fotos-runtime-modules.ts',
      'repo://fotos/fotos.expo/ios-ui/fotos-runtime-recipes.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.fire-tv-runtime-boot',
    kind: 'triggered',
    title: 'Fire TV runtime boot and cached gallery hydration',
    description: 'Open the Fire TV ONE device account, admit runtime schema, initialize the minimal required module graph, and project cached verified photos without contending with network startup.',
    purpose: 'Make the Fire TV app feel instantaneous on ARMv7 hardware by ordering local gallery hydration ahead of background network route bring-up.',
    surfaces: ['fotos.fire', 'one'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on Fire TV app launch or retry.'],
    triggers: [
      'fotos.triggered.flow.fire-tv-media-projection',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    triggeredBy: [
      'fotos.app.flow.sign-in-and-identity',
      'fotos.app.flow.fire-tv-gallery-and-slideshow',
    ],
    inputRequirements: [
      'Persisted or freshly minted SecureStore device identity',
      'Local ONE storage directory and Paths.cache/fotos.fire.media',
    ],
    steps: [
      {
        id: 'restore-cache-and-open-account',
        title: 'Restore media cache index and open ONE device account',
        actorRole: 'fotos.fire',
        intent: 'Reconcile BlobMediaCache index and login via MultiUser using native JSI SHA-256 and sync file reads.',
        expectedOutputs: ['Active ONE instance and reconciled media cache index'],
      },
      {
        id: 'admit-schema-and-modules',
        title: 'Admit runtime schema and initialize Fire TV module graph',
        actorRole: 'runtime',
        intent: 'Publish missing recipes/reverse maps if needed and initialize modules with deferred CommServer/incoming routes and zero redundant background work.',
        expectedOutputs: ['Ready ModuleRegistry with deferred network startup'],
      },
      {
        id: 'project-cached-before-network',
        title: 'Project verified cached gallery before enabling heavy peer network routes',
        actorRole: 'fotos.fire',
        intent: 'Hydrate verified photos onto screen first so cached photos never wait behind ConnectionsModel.init on Fire TV single JS thread, then start incoming routes and peer demand.',
        expectedOutputs: ['Cached gallery visible on screen; live CHUM routes starting afterward'],
      },
    ],
    outputContracts: [
      'Cached verified photos appear on TV without waiting for CommServer round-trips',
      'Initial boot skips unnecessary trust cache rebuilds unless legacy profile name changed',
    ],
    verificationChecks: [
      'openDeviceAccount uses native JSI expo-crypto SHA-256 (never pure-JS hasher).',
      'Initial projectPhotos completes before ConnectionsModel background work starves JS thread.',
    ],
    latencyBudgetMs: {
      target: 8000,
      hardCeiling: 15000,
      metric: 'Fire TV cold launch to cached gallery rendered',
    },
    sourceRefs: [
      'repo://fotos/fotos.fire/src/runtime/FireTvRuntime.ts',
      'repo://fotos/fotos.fire/src/runtime/RuntimeController.ts',
      'repo://fotos/fotos.fire/src/runtime/schema.ts',
      'repo://fotos/fotos.fire/src/runtime/identity.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.photokit-library-sync',
    kind: 'triggered',
    title: 'PhotoKit library indexing and preview generation',
    description: 'Incrementally index local PhotoKit/MediaStore assets into FotosEntry and FotosCollection records, and generate 1920px TV-HD preview variants on demand while yielding to foreground flows.',
    purpose: 'Keep the owner ONE library synchronized with device photos without ever stalling UI navigation, pairing handshakes, or collection sharing.',
    surfaces: ['fotos.expo'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on authenticated app activation, foreground resume, permission grant, or collection share preparation.'],
    triggers: [],
    triggeredBy: [
      'fotos.app.flow.browse-and-search-library',
      'fotos.app.flow.share-and-revoke-collections',
      'fotos.triggered.flow.share-inbox-drain',
    ],
    inputRequirements: [
      'Granted PhotoKit / MediaStore permission',
      'Authenticated mobile Model',
    ],
    steps: [
      {
        id: 'coordinate-suspension',
        title: 'Honor explicit foreground flow suspensions',
        actorRole: 'fotos.expo',
        intent: 'Pause or defer background indexing whenever pairing, collection loading, or collection sharing holds a suspension token.',
        expectedOutputs: ['Uncontended JS thread and storage queue for foreground user flows'],
      },
      {
        id: 'index-deltas',
        title: 'Index changed assets and albums incrementally',
        actorRole: 'fotos.expo',
        intent: 'Persist FotosEntry, thumbnails, local locators, and FotosCollection bindings in bounded batches.',
        expectedOutputs: ['Updated owner FotosManifest and persisted sync status'],
      },
      {
        id: 'materialize-previews',
        title: 'Generate 1920px preview BLOBs for shared collections',
        actorRole: 'fotos.expo',
        intent: 'Create bounded TV-HD FotosMediaVariant blobs only for collections chosen for sharing, reporting progress per photo.',
        expectedOutputs: ['FotosMediaVariant(role=preview) linked to each shared FotosEntry'],
      },
    ],
    outputContracts: [
      'Only one background sync pass runs per Model at any time',
      'Suspension guarantees pairing and sharing do not fight background indexing',
    ],
    verificationChecks: [
      'FotosLibraryAutoSyncController.suspend() pauses active sync and resumes cleanly on release.',
      'Re-renders of root hooks never restart or duplicate indexing.',
    ],
    latencyBudgetMs: {
      target: 150,
      hardCeiling: 500,
      metric: 'Max per-batch JS block during background indexing',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/ios-ui/services/FotosLibraryAutoSync.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosMediaLibrarySync.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosPhotoKitAlbums.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.share-scope-publication',
    kind: 'triggered',
    title: 'Scope closure, signed certificate chain, and access commit',
    description: 'Compute deterministic child closure for a scope, store and Ed25519-sign per-recipient FotosShareCertificate + FotosShareCertificateChain, and atomically update FotosShareManifest IdAccess.',
    purpose: 'Enforce cryptographic share authority where certificates are always delivered before access changes and removed recipients never observe later scope versions.',
    surfaces: ['fotos.core', 'fotos.expo', 'fotos.browser'],
    actorRoles: ['publisher', 'runtime'],
    triggerHints: ['Triggered when confirming collection shares/revocations or gallery invitations.'],
    triggers: ['fotos.triggered.flow.discovery-and-chum-sync'],
    triggeredBy: [
      'fotos.app.flow.share-and-revoke-collections',
      'fotos.app.flow.gallery-invitation',
    ],
    inputRequirements: [
      'Issuer Person ID with signing key',
      'Target FotosShareScope, recipient transitions, and exact FotosEntry hashes',
    ],
    steps: [
      {
        id: 'compute-closure',
        title: 'Resolve deterministic entry child closure',
        actorRole: 'fotos.core',
        intent: 'Walk determineChildrenFromHash for each FotosEntry to populate snapshotObjects, snapshotIds, snapshotBlobs, and snapshotOrder.',
        expectedOutputs: ['Complete scope snapshot closure'],
      },
      {
        id: 'publish-certificate-chains',
        title: 'Store, sign, and grant retained IdAccess on certificate chains first',
        actorRole: 'fotos.core',
        intent: 'Store active/revoked FotosShareCertificate, sign it, grant ADD IdAccess on FotosShareCertificateChain, and store the chain version as the CHUM feed-forward checkpoint.',
        expectedOutputs: ['Signed FotosShareCertificateChain versions reachable by recipients'],
      },
      {
        id: 'replace-access-and-store-manifest',
        title: 'Update manifest IdAccess, then store changed FotosShareManifest',
        actorRole: 'fotos.core',
        intent: 'Apply REPLACE/ADD IdAccess on FotosShareManifest before storing the new manifest version so removed peers cannot receive newer entries.',
        expectedOutputs: ['Committed FotosShareManifest and exact IdAccess set'],
      },
    ],
    outputContracts: [
      'Revocation certificates are signed and published before manifest access replacement',
      'Unchanged manifests skip redundant version writes',
      'Every step is instrumented via FotosSharePublicationTrace phases',
    ],
    verificationChecks: [
      'Signing failure aborts before any IdAccess mutation.',
      'Retained FotosShareCertificateChain IdAccess delivers revocations to removed peers.',
    ],
    latencyBudgetMs: {
      target: 1500,
      hardCeiling: 4000,
      metric: 'commitFotosShareScope for a 20-photo collection',
    },
    sourceRefs: [
      'repo://fotos/fotos.core/src/share-publication.ts',
      'repo://fotos/fotos.core/src/share-model.ts',
      'repo://fotos/fotos.core/src/sync-rules.ts',
      'repo://fotos/docs/flows/01-publish-scope-access.md',
    ],
  },
  {
    id: 'fotos.triggered.flow.discovery-and-chum-sync',
    kind: 'triggered',
    title: 'Discovery, transport matching, and CHUM sync',
    description: 'Discover paired peers over mDNS/UDP or CommServer, maintain authenticated encrypted connections, and stream authorized ONE object graphs and BLOBs child-first via CHUM.',
    purpose: 'Synchronize encrypted share certificates, manifests, entries, and media BLOBs reliably across LAN and relay transports without dropping connections under load.',
    surfaces: ['one', 'fotos.expo', 'fotos.fire'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered by pairing acknowledgement, peer discovery, ConnectionsModel init, or committed IdAccess grants.'],
    triggers: [
      'fotos.triggered.flow.received-share-verification',
      'fotos.triggered.flow.fire-tv-media-projection',
      'fotos.triggered.flow.live-stream-projection-and-batching',
    ],
    triggeredBy: [
      'fotos.app.flow.pair-device',
      'fotos.app.flow.manage-devices-and-settings',
      'fotos.app.flow.gallery-invitation',
      'fotos.app.flow.browse-and-activate-gallery-streams',
      'fotos.triggered.flow.mobile-runtime-boot',
      'fotos.triggered.flow.fire-tv-runtime-boot',
      'fotos.triggered.flow.share-scope-publication',
    ],
    inputRequirements: [
      'Authenticated peer Person IDs with trusted level',
      'Active WebSocket (normalized bufferedAmount) or direct QUIC-VC lane',
    ],
    steps: [
      {
        id: 'demand-peer-routes',
        title: 'Demand outgoing CHUM routes for trusted paired peers',
        actorRole: 'runtime',
        intent: 'Use peerConnectionDemander / scheduleTrustedFotosPeerConnections to enable CHUM routes for paired peers once ConnectionsModel is Initialised.',
        expectedOutputs: ['Active encrypted connection to each online paired peer'],
      },
      {
        id: 'export-child-first',
        title: 'Export authorized DAG and BLOBs child-first with backpressure',
        actorRole: 'one',
        intent: 'Stream referenced BLOBs and unversioned variants before parent FotosEntry and FotosShareManifest roots, respecting WebSocket bufferedAmount backpressure.',
        expectedOutputs: ['Complete BLOB + object batches delivered over live connection'],
      },
      {
        id: 'emit-import-batches',
        title: 'Emit atomic onChumImportBatch and onChumEnd signals',
        actorRole: 'one',
        intent: 'Store imported objects and notify domain controllers in batches so downstream projections can coalesce cleanly.',
        expectedOutputs: ['Durable imported objects and typed batch arrival events'],
      },
    ],
    outputContracts: [
      'React Native WebSocket bufferedAmount is always a finite number (never undefined)',
      'JS event loop stays responsive to WebSocket keepalive pings throughout BLOB bursts',
    ],
    verificationChecks: [
      'one.core-expo/test/websocket.test.mjs verifies bufferedAmount normalization.',
      '20-photo collection syncs end-to-end without ping timeout or connection drop.',
    ],
    latencyBudgetMs: {
      target: 8000,
      hardCeiling: 20000,
      metric: '20-photo collection (thumbs + HD previews) end-to-end CHUM transfer',
    },
    sourceRefs: [
      'repo://one/packages/one.core-expo/src/system/websocket.ts',
      'repo://one/packages/vger.core/src/modules/ConnectionModule.ts',
      'repo://fotos/fotos.fire/src/runtime/peerConnections.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosDirectTransports.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.received-share-verification',
    kind: 'triggered',
    title: 'Received share verification and trust projection',
    description: 'Enumerate FotosShareCertificateChain objects addressed to the recipient, verify identity bindings and Ed25519 signatures against trusted keys, and project only active verified scopes.',
    purpose: 'Ensure recipients never display revoked, forged, or untrusted media while avoiding redundant cryptographic verification of unchanged signatures.',
    surfaces: ['fotos.core', 'fotos.fire', 'fotos.expo'],
    actorRoles: ['recipient', 'runtime'],
    triggerHints: ['Triggered on gallery load, certificate/manifest arrival, or trust/key state changes.'],
    triggers: ['fotos.triggered.flow.fire-tv-media-projection'],
    triggeredBy: [
      'fotos.app.flow.browse-and-search-library',
      'fotos.app.flow.pair-device',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    inputRequirements: [
      'Recipient Person ID',
      'TrustedKeysManager signature verification callback',
    ],
    steps: [
      {
        id: 'group-chains-by-cert-id',
        title: 'Group recipient certificate chains by stable certificate ID',
        actorRole: 'fotos.core',
        intent: 'Ignore outbound chains, verify chain/certificate field bindings, and sort candidates newest-first.',
        expectedOutputs: ['Grouped candidate versions per stable certificate ID'],
      },
      {
        id: 'verify-newest-first',
        title: 'Verify newest candidate signature first with trust-epoch cache',
        actorRole: 'runtime',
        intent: 'Stop checking superseded historical versions once the newest version verifies; cache verified signatureHash per trustVerificationEpoch and yield before pure-JS Ed25519 on ARMv7.',
        expectedOutputs: ['Verified active or revoked status per scope without redundant Ed25519 work'],
      },
      {
        id: 'load-verified-manifest',
        title: 'Resolve exact FotosShareManifest entries for active scopes',
        actorRole: 'fotos.core',
        intent: 'Load only entries listed in the issuer-owned FotosShareManifest; return empty entries for revoked or invalid scopes.',
        expectedOutputs: ['ReceivedFotosShareScope[] ready for UI or media cache projection'],
      },
    ],
    outputContracts: [
      'Older active certificate versions can never override a newer verified revocation',
      'Trust changes invalidate the signature verification cache immediately',
    ],
    verificationChecks: [
      'fotos.core/src/received-shares.test.ts proves newest-first verification and revocation precedence.',
      'Cached signature hits complete in < 5ms without calling Ed25519.',
    ],
    latencyBudgetMs: {
      target: 200,
      hardCeiling: 1000,
      metric: 'Warm verified scope projection for 1–5 active scopes',
    },
    sourceRefs: [
      'repo://fotos/fotos.core/src/received-shares.ts',
      'repo://fotos/fotos.fire/src/runtime/FireTvRuntime.ts',
      'repo://fotos/docs/flows/02-receive-shared-scope.md',
    ],
  },
  {
    id: 'fotos.triggered.flow.fire-tv-media-projection',
    kind: 'triggered',
    title: 'Fire TV coalesced media projection and LRU cache',
    description: 'Coalesce incoming CHUM and trust events into bounded projection passes, plan disk usage under the dynamic flash budget, materialize admitted BLOBs into Paths.cache/fotos.fire.media, and publish snapshots to FireTvApp.',
    purpose: 'Eliminate per-BLOB projection storms and mid-CHUM JS thread starvation while keeping revocation clearing instantaneous.',
    surfaces: ['fotos.fire'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on Fire TV boot, certificate/manifest/trust arrivals, CHUM session completion, or settled media batches.'],
    triggers: [],
    triggeredBy: [
      'fotos.app.flow.fire-tv-gallery-and-slideshow',
      'fotos.triggered.flow.fire-tv-runtime-boot',
      'fotos.triggered.flow.discovery-and-chum-sync',
      'fotos.triggered.flow.received-share-verification',
    ],
    inputRequirements: [
      'Verified ReceivedFotosShareScope[]',
      'Dynamic free/total disk bytes and BlobMediaCache',
    ],
    steps: [
      {
        id: 'gate-and-coalesce-arrivals',
        title: 'Gate arrivals by authority vs media and coalesce bursts',
        actorRole: 'fotos.fire',
        intent: 'Synchronously retire displayed photos on revocation/trust changes, pause projections during pairing handshakes, and debounce media/BLOB batches instead of re-projecting on every single incoming BLOB.',
        expectedOutputs: ['At most one coalesced projection per sync burst or authority commit'],
      },
      {
        id: 'plan-byte-budget',
        title: 'Plan priority tiers within dynamic flash budget',
        actorRole: 'fotos.fire',
        intent: 'Run planFireTvMaterialization across thumbnail, favorite, collection, and LRU tiers within clamp(free - reserve, 64 MiB, max).',
        expectedOutputs: ['Deterministic toKeep and toEvict blob sets'],
      },
      {
        id: 'materialize-and-publish',
        title: 'Materialize admitted BLOBs, evict unauthorized files, and publish UI snapshot',
        actorRole: 'fotos.fire',
        intent: 'Write only missing admitted BLOBs one at a time, reconcile unauthorized cache files, and emit FireTvSnapshot with clean human display labels.',
        expectedOutputs: ['Updated FirePhoto[] and BlobMediaCacheStats rendered in FireTvApp'],
      },
    ],
    outputContracts: [
      'Per-BLOB CHUM bursts do not starve WebSocket pings or stall the UI',
      'Unauthorized files are purged from cache on revocation',
      'Touching a photo for LRU never forces a full gallery re-projection',
    ],
    verificationChecks: [
      'fotos.fire/src/runtime/runtime.test.mjs verifies coalescing, revocation clearing, and touchPhoto efficiency.',
      'fotos.fire/src/runtime/budget.test.mjs verifies priority tier admission and flash reserve caps.',
    ],
    latencyBudgetMs: {
      target: 250,
      hardCeiling: 1200,
      metric: 'Warm projection of 20 cached photos on Fire TV Stick ARMv7',
    },
    sourceRefs: [
      'repo://fotos/fotos.fire/src/runtime/RuntimeController.ts',
      'repo://fotos/fotos.fire/src/runtime/FireTvRuntime.ts',
      'repo://fotos/fotos.fire/src/runtime/changes.ts',
      'repo://fotos/fotos.fire/src/runtime/media.ts',
      'repo://fotos/fotos.fire/src/runtime/budget.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.share-inbox-drain',
    kind: 'triggered',
    title: 'Share inbox auto-drain and ingestion',
    description: 'Observe AppState foreground transitions and App Group staging updates to serialize Share Inbox imports into the owner ONE library.',
    purpose: 'Ensure photos shared into Fotos from external apps are ingested reliably without overlapping background library sync.',
    surfaces: ['fotos.expo'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on authenticated foreground entry or explicit Share Inbox confirmation.'],
    triggers: ['fotos.triggered.flow.photokit-library-sync'],
    triggeredBy: ['fotos.app.flow.import-share-inbox'],
    inputRequirements: [
      'Authenticated mobile Model',
      'Native App Group Share Inbox queue',
    ],
    steps: [
      {
        id: 'serialize-drain',
        title: 'Serialize drain runs per Model session',
        actorRole: 'fotos.expo',
        intent: 'Prevent concurrent drains across remounts or rapid foreground transitions.',
        expectedOutputs: ['Single active drain promise per owner session'],
      },
      {
        id: 'import-and-clean',
        title: 'Import staged media and clear consumed queue items',
        actorRole: 'fotos.expo',
        intent: 'Store FotosEntry + original BLOBs in ONE storage, update owner manifest, and remove completed staging files.',
        expectedOutputs: ['Persisted FotosSharedFileImportSummary'],
      },
    ],
    outputContracts: [
      'Queue items survive crashes and are drained once on next active session',
    ],
    verificationChecks: [
      'FotosShareInboxAutoDrain.test.ts verifies serialization, owner switch reset, and foreground resume.',
    ],
    latencyBudgetMs: {
      target: 2000,
      hardCeiling: 5000,
      metric: 'Auto-drain pass per batch',
    },
    sourceRefs: [
      'repo://fotos/fotos.expo/ios-ui/services/FotosShareInboxAutoDrain.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosShareInbox.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.live-stream-projection-and-batching',
    kind: 'triggered',
    title: 'Live stream discovery, capability negotiation, and batched tile projection',
    description: 'Aggregate local cameras and microphones, LAN QuicVC cameras, and authenticated peer live stream offers into one Gallery feed projection split into Now and Available, negotiate transport demand from device capabilities and view state, and drive visible tile refreshes from a single batched scheduler.',
    purpose: 'Support many concurrent live streams across mobile, browser, and constrained Fire TV devices without per-frame React render storms, hardware decoder exhaustion, or photo-timeline re-projection.',
    surfaces: ['fotos.core', 'fotos.expo', 'fotos.fire', 'fotos.browser', 'one'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered on Gallery mount, local device enumeration, mDNS/LAN camera discovery, incoming CHUM LiveStreamSignaling offers, or stream activation/deactivation.'],
    triggers: ['fotos.triggered.flow.live-stream-cache-and-ingest'],
    triggeredBy: [
      'fotos.app.flow.browse-and-search-library',
      'fotos.app.flow.fire-tv-gallery-and-slideshow',
      'fotos.app.flow.browse-and-activate-gallery-streams',
      'fotos.triggered.flow.discovery-and-chum-sync',
    ],
    inputRequirements: [
      'Local camera and microphone device descriptors',
      'Discovered LAN QuicVC camera endpoints and active CHUM LiveStreamSignaling sessions',
      'Runtime capability tier (decode budget, viewport visibility, thermal/battery/platform limits)',
    ],
    steps: [
      {
        id: 'discover-and-classify-sources',
        title: 'Enumerate local, LAN, and shared peer stream sources into Available vs Now',
        actorRole: 'fotos.core',
        intent: 'Project local cameras and microphones, LAN ESP32 QuicVC cameras, and incoming/shared WebRTC offers under one FotosLiveFeed model keyed by streamId/source identity, placing unaccepted/inactive sources in Available and active or cached-ended feeds in Now.',
        expectedOutputs: ['Unified Available and Now feed lists with source capability metadata'],
      },
      {
        id: 'negotiate-demand-by-capability',
        title: 'Negotiate preview, grid, fullscreen, and cache quality demand',
        actorRole: 'runtime',
        intent: 'Apply latest-only visibility-gated state/preview in Available without violating consent; for Now feeds, run at configured ingest quality when caching is enabled or down-negotiate grid demand when caching is off, reserving full-rate hardware decode for the fullscreen viewer.',
        expectedOutputs: ['Capability-bounded capture/transport parameters per active feed'],
      },
      {
        id: 'schedule-batched-tile-updates',
        title: 'Commit visible live tile updates on one capability-scaled batch cadence',
        actorRole: 'runtime',
        intent: 'Coalesce incoming frames and telemetry into a single periodic batch tick for visible tiles only (smooth multi-tile cadence on capable devices; slow batched keyframe refresh on Fire TV / restricted hardware) without invalidating date-grouped photo rows.',
        expectedOutputs: ['Smooth bounded UI updates with zero photo-grid relayouts and intact keepalives'],
      },
    ],
    outputContracts: [
      'Available previews run latest-only, pause off-screen, and respect admission: consent',
      'Live tile refreshes never trigger full photo-gallery projection or per-frame JS render storms',
      'Revocation or peer disconnect tears down remote streams fail-closed while preserving any already-authorized local cache policy',
    ],
    verificationChecks: [
      'Direct ESP32 demand/supply negotiation adapts resolution and fps to sensor, PSRAM, and RSSI.',
      'Fire TV live receiver defers WebRTC runtime load until explicit acceptance and enforces recvonly video/AV offers.',
      'Batched scheduler throttles grid updates on restricted devices without starving fullscreen playback or CHUM keepalives.',
    ],
    latencyBudgetMs: {
      target: 50,
      hardCeiling: 250,
      metric: 'Per-tick batched live tile projection overhead on restricted hardware',
    },
    sourceRefs: [
      'repo://fotos/fotos.core/src/live-streams.ts',
      'repo://fotos/fotos.core/src/live-tile-scheduler.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosLiveCastService.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosEsp32CameraService.ts',
      'repo://fotos/fotos.fire/src/runtime/liveReceiver.ts',
      'repo://fotos/fotos.fire/src/runtime/directEsp32Camera.ts',
      'repo://one/packages/vger.core/src/plans/LiveStreamContract.ts',
    ],
  },
  {
    id: 'fotos.triggered.flow.live-stream-cache-and-ingest',
    kind: 'triggered',
    title: 'Active stream staging cache and whole/partial Gallery ingestion',
    description: 'Buffer active Now feeds into a capability- and budget-bounded local time-indexed staging cache off the JS bridge and outside CHUM, retain un-ingested sessions until explicitly saved or discarded, and ingest stills, trimmed clips, or whole sessions as canonical FotosEntry items.',
    purpose: 'Allow users to timeshift active streams and decide afterward whether to keep nothing, a still frame, a clip, or the full feed without bloating ONE storage or CHUM with unwanted raw streams.',
    surfaces: ['fotos.core', 'fotos.expo', 'fotos.fire', 'fotos.browser', 'one'],
    actorRoles: ['runtime'],
    triggerHints: ['Triggered when a Now feed is activated with caching/persistence enabled or when the user grabs a still, trims a clip, or ingests a cached session.'],
    triggers: [],
    triggeredBy: [
      'fotos.app.flow.browse-and-activate-gallery-streams',
      'fotos.triggered.flow.live-stream-projection-and-batching',
    ],
    inputRequirements: [
      'Active Now feed with caching or persistence policy enabled within device capability budget',
      'Optional user ingestion selection: still timestamp, clip [inMs, outMs], or whole cached session',
    ],
    steps: [
      {
        id: 'write-bounded-staging-cache',
        title: 'Append time-indexed chunks to local bounded staging cache',
        actorRole: 'runtime',
        intent: 'Write incoming active-feed frames or GOP-aligned segments into local native/platform staging storage (never crossing the Hermes JS bridge on Fire TV and never syncing over CHUM), evicting FIFO when ring-buffer duration or byte limits are reached.',
        expectedOutputs: ['Lightweight JS timeline index (cacheStartMs, cacheEndMs, byteSize, segments) backed by native cache files'],
      },
      {
        id: 'retain-or-evict-on-stop',
        title: 'Preserve un-ingested cache across stream stop or disconnect',
        actorRole: 'runtime',
        intent: 'Keep a stopped or disconnected cached feed accessible in Now (Cached · Ended) until the user ingests or discards it, or until cache TTL/storage pressure reclaims space.',
        expectedOutputs: ['Recoverable staging session ready for later whole or partial ingestion'],
      },
      {
        id: 'materialize-fotos-entry',
        title: 'Slice/mux selected media and ingest into canonical FotosEntry',
        actorRole: 'fotos.core',
        intent: 'Extract the chosen still frame, trimmed [inMs, outMs] clip, or full cached recording, hash payload bytes into contentHash, preserve streamId and real capturedAt timestamp, generate thumbnail/preview variants, and commit to the owner FotosManifest.',
        expectedOutputs: ['Canonical content-addressed FotosEntry + FotosMediaVariant items visible under Today / capture date'],
      },
    ],
    outputContracts: [
      'Un-ingested live stream bytes never enter ONE.core BLOB storage or CHUM sync',
      'Video/MJPEG cache writes stay in native/platform storage off the Hermes JS bridge on Fire TV',
      'Ingested stills, clips, and whole sessions are standard immutable FotosEntry items with streamId provenance and accurate capturedAt',
    ],
    verificationChecks: [
      'Media stream lease protocol fails closed on unauthorized or revoked peers.',
      'Canonical ingest hashes media deterministically and preserves provenance metadata.',
      'Storage-constrained devices cap or disable local caching according to available budget headroom.',
    ],
    latencyBudgetMs: {
      target: 1500,
      hardCeiling: 4000,
      metric: 'Still frame or short clip ingestion from local staging cache to FotosEntry',
    },
    sourceRefs: [
      'repo://fotos/fotos.core/src/live-stream-ingest.ts',
      'repo://fotos/fotos.core/src/media-stream-protocol.ts',
      'repo://fotos/fotos.core/src/recipes/FotosRecipes.ts',
      'repo://fotos/fotos.core/src/recipes/FotosMediaRecipes.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosMediaStreamService.ts',
      'repo://fotos/fotos.expo/ios-ui/services/FotosLiveStreamIngestService.ts',
      'repo://fotos/fotos.expo/modules/fotos-esp32-camera/ios/FotosEsp32StagingCache.swift',
      'repo://fotos/docs/fotos-media-model.md',
      'repo://one/packages/media.core/src/services/LiveStagingCacheContract.ts',
      'repo://one/packages/media.core/src/recipes/StreamRecipe.ts',
      'repo://one/packages/media.core/src/recipes/LiveCaptureRecipes.ts',
      'repo://one/packages/media.core/src/services/MediaChunkCache.ts',
    ],
  },
];
