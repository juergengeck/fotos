import {
  FOTOS_APP_FLOW_DOCUMENT,
  FOTOS_APP_FLOWS,
  type FotosAppFlowSeed,
} from './fotos-app-flow-catalog.js';
import type {AppBookCatalog} from '@refinio/source.core/app-book';
import {FOTOS_APP_FLOW_EVIDENCE} from './fotos-app-book-evidence.js';

export const FOTOS_APP_BOOK_NAME = 'fotos';
export const FOTOS_APP_BOOK_TITLE = 'Fotos';
export const FOTOS_APP_BOOK_PROJECTION_ID = 'book-projection:app:fotos';

export interface FotosAppBookDocumentSeed {
  /** Stable TxtDocument identity. Changing it creates a different document. */
  readonly name: string;
  /** Presentation title. */
  readonly title: string;
  /** Canonical chapter markdown body. */
  readonly body: string;
}

export type FotosAppBookJourneySeed = FotosAppFlowSeed;

export const FOTOS_APP_BOOK_DOCUMENTS: readonly FotosAppBookDocumentSeed[] = [
  {
    name: 'fotos.app.current-flow-review',
    title: 'Reopen Library, inspect sharing, and integrate Gallery live streams',
    body: `# Reopen Library, inspect sharing, and integrate Gallery live streams

## 2026-12-21 — Gallery-native live streams (\`Now\` and \`Available\`)

Streams are first-class media alongside pictures and movies rather than isolated
Devices-tab modals. Gallery pins two sections above \`Today\` (collapsed when empty
and decoupled from chronological date-scrubber buckets):

- **\`Now\`**: active live feeds (plus stopped feeds retaining an un-ingested cache
  until saved or discarded). Many feeds may run simultaneously; a single
  capability-scaled batched scheduler drives visible tile refreshes (smooth on
  capable devices, slow batched keyframe updates on capability-restricted devices
  like Fire TV Stick).
- **\`Available\`**: live sources not yet turned on or accepted — including **local
  cameras and microphones**, direct LAN cameras (ESP32-CAM over QuicVC), and
  shared/offered remote peer streams (WebRTC over CHUM signaling). \`Available\`
  shows current state only (zero history/buffer, visibility- and consent-gated).
  Tapping an \`Available\` tile always opens a **Stream Info & Config** sheet first
  before activating capture or remote media.
- **Caching & selective ingestion**: pending config and device capability, active
  \`Now\` feeds write time-indexed chunks to a bounded local staging cache (off the
  JS bridge and outside CHUM) for later ingestion in **whole or parts** (still
  frame, trimmed clip \`[inMs, outMs]\`, or full session). Only ingested artifacts
  materialize immutable content-addressed \`FotosEntry\` records (with \`streamId\`
  and capture timestamp \`capturedAt\`) in \`Today\` or their capture date.

Existing transport, negotiation, lease, and ingest unit tests cover the underlying
primitives; the unified Gallery \`Now\`/\`Available\` projection, local camera/mic
enumeration, batched tile scheduler, and staging-cache ingestion are specified
here ahead of implementation.

---

Source review: 2026-12-05. Mobile and Fire TV changes in the working tree are not
new hardware measurements or release evidence.

## How does Library reopen without waiting for a full local index?

\`FotosMobileGallery\` resolves the current owned manifest, hydrates its derived
snapshot, and reuses the projection only when owner and exact manifest hash match.
Changed roots read referenced entries and collections in batches of 16 and yield
between uncached batches. Native PhotoKit pages render alongside this work.
The owned cache never authorizes incoming shares: those still pass verification.
Missing children leave a provisional visible projection that is neither memoized
nor saved as complete. Arrival-driven refresh retries missing refs under the same
exact manifest hash. Restored snapshots must cover every manifest entry and
collection ref before reuse, so previously saved partial snapshots also heal.
Entry variant refs remain present while variant objects or BLOB bytes arrive.
An unavailable visible preview retries on its exact thumbnail, variant or
original BLOB arrival; unrelated arrivals do not restart preview reads or discard
a complete owned projection.

\`\`\`mermaid
flowchart TD
  Open[Open Library] --> Manifest[Resolve current owned manifest]
  Open --> Native[Page native photos]
  Manifest --> Match{Owner and exact hash match?}
  Match -->|Yes and complete| Reuse[Reuse owned projection]
  Match -->|No or incomplete| Read[Read referenced objects]
  Read --> Complete{All child refs available?}
  Complete -->|Yes| Save[Memoize and save snapshot]
  Complete -->|No| Partial[Display provisional result; retry missing refs on refresh]
  Reuse --> Merge[Merge gallery]
  Save --> Merge
  Partial --> Merge
  Native --> Merge
  Verify[Verify inbound scope authority] --> Merge
\`\`\`

## What have I shared, and what was shared with me?

Library's Shared overview separates outbound collections and recipient names
from inbound scopes and issuer names. Selecting one opens its photos and previews;
outbound management returns to Select Collections for the chosen peer. Devices
shows sharing state and transport details. Settings exposes additional photo
selection and trusted-sharing controls.

\`\`\`mermaid
flowchart LR
  Shared[Shared overview] --> Out[Outbound collections and recipients]
  Shared --> In[Verified inbound scopes and issuers]
  Out --> Photos[Open scope photos]
  In --> Photos
  Out --> Manage[Manage selected peer's collections]
  Manage --> Commit[Publish grant or revocation]
\`\`\`

The cache and overview unit tests verify their producers. They do not prove
device launch latency or a complete phone-to-TV delivery. The separate ONE
Platform App Book owns storage, sharing, Plan discovery and device matching;
Fotos owns photo selection and scope authority. The product Book keeps identity
\`fotos\`; the browser's \`fotos.one\` catalog keeps its existing identity and its
unbound spatial-disclosure proposal. Gallery-invitation protocol evidence still
requires its live services.`,
  },
  {
    name: 'fotos.app.people-purpose',
    title: 'People and purpose',
    body: `# People and purpose

Fotos is a local-first, peer-to-peer photo library and living-room gallery built
on ONE. Photos stay owned by the person on their own devices; sharing happens
through explicit, cryptographically signed scopes rather than cloud uploads or
silent relay servers.

## People and surfaces

- **Owner / Publisher (\`fotos.expo\`, \`fotos.browser\`)**: Owns the photo library, indexes local PhotoKit / MediaStore assets, chooses exactly which collections or galleries to share, and can revoke any peer at any time.
- **TV Viewer (\`fotos.fire\`)**: Pairs a Fire TV Stick or Android TV with one QR scan and displays only cryptographically verified active scopes within a flash-safe byte budget.
- **Recipient / Guest (\`fotos.expo\`, \`fotos.browser\`)**: Receives shared scopes peer-to-peer and can inspect why any scope is active, revoked, or invalid.

## Product vocabulary

- **Owner Library (\`FotosManifest\`)**: The owner's durable photo entries, albums/collections, and local locators.
- **Share Scope (\`FotosShareManifest\`)**: A producer-owned, access-controlled subset of entries (gallery, collection, or person) with deterministic child closure.
- **Share Authority (\`FotosShareCertificate\` + \`FotosShareCertificateChain\`)**: Signed active or revoked lifecycle proof per \`(issuer, subject, scope)\`.
- **Media Variant (\`FotosMediaVariant\`)**: Role-typed image derivative (\`thumbnail\` 512px, \`preview\` 1920px TV-HD, or \`original\`).
- **Live Feed (\`Now\` / \`Available\`)**: A live media source (local camera/microphone, direct LAN camera, or shared peer stream) keyed by stream/source identity rather than \`contentHash\`. \`Available\` exposes current state only with info-first activation; \`Now\` holds active feeds with optional bounded local caching for later whole or partial ingestion into \`FotosEntry\`.

## Promises

- Pairing authenticates devices and **never** grants photo access by itself.
- Revocation fails closed: displayed photos clear synchronously on arrival and older active versions can never cross a newer signed revocation.
- Stream activation is info-first and consent-respecting: \`Available\` tiles show current state only with no history buffer, and never start capture or unconsented peer media until confirmed in Stream Info & Config.
- Flow management is explicit: background indexing, CHUM streaming, live tile batching, signature verification, and UI projection coordinate through named flow controllers so foreground user actions never stall.`,
  },
  {
    name: 'fotos.app.user-journeys',
    title: 'User journeys',
    body: `# User journeys

## Sign in and keep one identity

The owner signs in with a Glue identity (or local ONE identity) on mobile and
reopens straight into their Library on every restart with live startup progress.
Settings always reflects the bound Glue identity name and sync posture.

## Browse and search the photo timeline

The owner opens Library and sees local PhotoKit photos immediately while ONE
owned entries and verified inbound shares merge into a day-grouped FlashList with
timeline scrubbing and instant filtering across All, Local, Shared, Albums, and
People. When live sources exist, \`Now\` (active feeds) and \`Available\` (local
cameras and microphones, LAN cameras, and unaccepted shared streams) appear above
\`Today\` without disturbing date-grouped rows.

## Inspect, activate, cache, and ingest live streams in Gallery

Streams appear alongside pictures and movies in Gallery. Tapping an \`Available\`
tile opens its **Stream Info & Config** sheet first, showing current-state preview
(latest state only, zero buffer), source capabilities, and device-appropriate
caching/persistence options before turning it on into \`Now\`. Multiple \`Now\`
feeds can run at once—updated via a batched scheduler that slows tile refresh
gracefully on capability-restricted devices like Fire TV. When caching is enabled,
the viewer offers timeshift scrubbing and lets the user ingest a still frame, a
trimmed clip, or the whole cached session into canonical \`FotosEntry\` media
placed under its capture date.

## Pair a Fire TV and share collections

The viewer selects **Pair a device** on Fire TV and scans the QR code with their
phone camera (Universal Link or in-app scanner). Pairing authenticates both
devices and transitions straight to **Select Collections**. The owner checks one
or more collections; Fotos prepares TV-HD previews, publishes signed certificates
and scope access, and streams encrypted photos directly to the TV.

## View photos on the big screen

The Fire TV displays verified photos in a clean 16:9 TV-safe grid where focused
rows always center cleanly in the viewport, thumbnails carry readable captions
rather than raw hashes, fullscreen opens immediately (HD or progressive
thumbnail), and slideshow cycles smoothly every 8 seconds.

## Revoke access cleanly

Unchecking a collection for one TV signs and publishes a revoked certificate
before replacing manifest access, leaving other recipients untouched. The Fire TV
clears revoked photos synchronously and purges unauthorized files from its local
media cache.`,
  },
  {
    name: 'fotos.app.data-flows',
    title: 'Expected data flows',
    body: `# Expected data flows

## Owner library & PhotoKit sync

\`FotosMediaLibrarySync\` indexes PhotoKit / MediaStore assets into \`FotosEntry\`
and \`FotosCollection\` records under the owner's \`FotosManifest\`. Background
indexing is serialized by \`FotosLibraryAutoSyncController\` and explicitly
suspended whenever pairing, collection loading, or collection sharing is active.

## Scope publication & revocation

\`commitFotosShareScope\` / \`grantFotosShareScopeToPerson\` in \`fotos.core\`
computes deterministic child closure via \`determineChildrenFromHash\`, stores and
signs \`FotosShareCertificate\`, grants retained \`IdAccess\` on
\`FotosShareCertificateChain\`, stores the chain as the CHUM feed-forward
checkpoint, updates \`FotosShareManifest\` \`IdAccess\`, and only then stores a
changed manifest version.

## Peer transport & child-first CHUM sync

\`ConnectionModule\` establishes authenticated encrypted lanes over LAN direct
transports (mDNS + QUIC-VC/UDP) or CommServer relay. ONE.core CHUM exports
referenced \`BLOB\`s and \`FotosMediaVariant\`s child-first before parent
\`FotosEntry\` and \`FotosShareManifest\` roots, honoring normalized
\`WebSocket.bufferedAmount\` backpressure.

## Received share verification & Fire TV media projection

\`projectReceivedFotosShares\` groups \`FotosShareCertificateChain\` versions per
stable certificate ID, verifies the newest version first against
\`TrustedKeysManager\` (cached by \`signatureHash\` and \`trustVerificationEpoch\`),
and exposes only \`active\` verified entries. On Fire TV, \`RuntimeController\`
coalesces incoming CHUM batches and trust updates so media bursts never starve
WebSocket keepalive pings, then runs \`planFireTvMaterialization\` to stay inside
the dynamic flash budget before publishing a UI snapshot.

## Gallery live streams, staging cache, and selective ingestion

Local cameras and microphones, LAN QuicVC cameras (\`ME32\`), and authenticated
CHUM/WebRTC live offers project into one \`Now\`/\`Available\` stream model keyed by
stream/source identity. \`Available\` tiles stay latest-only (\`delivery: 'latest'\`,
\`persistence: 'off'\`) and respect \`admission: 'consent'\`. Active \`Now\` feeds are
scheduled through one batched viewport-aware tile refresher scaled to device
capability (slow batched keyframes on Fire TV / constrained devices; full-rate
decode reserved for the opened viewer). Pending config and capability, active
feeds buffer time-indexed segments in native/local staging storage off the JS
bridge and outside CHUM; user-selected stills, trimmed clips, or whole sessions
ingest through the standard pipeline into immutable \`FotosEntry\` records carrying
\`contentHash\`, \`streamId\`, and \`capturedAt\`.`,
  },
  {
    name: 'fotos.app.plans-operations-execution',
    title: 'Plans, operations, and flow governance',
    body: `# Plans, operations, and flow governance

## Runtime module graphs

- **\`fotos.expo\`**: \`CoreModule\`, \`TrustModule\`, \`IssuerKeyLifecycleModule\`, \`InstanceAuthorityModule\`, \`PersonalTrustModule\`, \`JournalModule\`, \`ChatModule\`, \`ConnectionModule\` (deferred incoming routes), \`DeviceModule\`, \`InstanceModule\`. Non-critical journal assemblies and mDNS discovery run in \`runDeferredPostInit\` after \`onOneModelsReady\`.
- **\`fotos.fire\`**: Same shared ONE trust/pairing graph with \`glueContentSyncEnabled = false\`, \`managedOutgoingConnections = true\`, \`deferredIncomingRouteStart = true\`, and deferred post-acknowledgement \`PersonalTrust\` write so pairing never times out on ARMv7.

## Flow governance rules (anti-hack invariants)

1. **Coalesce at flow boundaries, never poll in loops.** Every arrival stream (\`onChumImportBatch\`, \`onVersionedObj\`, trust events, peer updates) feeds a single stateful scheduler with explicit precedence: \`revocation > authority commit > settled media batch\`.
2. **Never contend with active network handshakes or BLOB streams.** Pairing pauses projection scans; active CHUM media bursts update lightweight sync progress counters and defer heavy projection until an authority root commits or the batch settles.
3. **Never pay O(library) on O(collection) or O(1) user actions.** Opening Select Collections reads only \`FotosCollection\` + 1 cover each. Opening a photo on Fire TV updates LRU timestamps in memory/index without running \`projectPhotos()\`. Warm signature verification hits \`(signatureHash, trustVerificationEpoch)\`.
4. **Batch live stream tile updates and keep staging caches off the JS bridge and off CHUM.** Many concurrent \`Now\` feeds commit visible tile updates through one capability-scaled scheduler (slow batched keyframes on restricted devices) without re-projecting date-grouped photo rows; un-ingested stream cache bytes stay in bounded native/local storage until the user explicitly ingests a still, clip, or whole session into \`FotosEntry\`.
5. **Measure every flow on real hardware.** No performance change is accepted without before/after \`[FotosFlow][perf]\` traces on Fire TV Stick (\`AFTKM\`) and iPhone.`,
  },
  FOTOS_APP_FLOW_DOCUMENT,
  {
    name: 'fotos.app.flow-profiling',
    title: 'Flow profiling protocol and ledger',
    body: `# Flow profiling protocol and ledger

Every flow in \`FOTOS_APP_FLOWS\` carries a latency budget and maps to structured
\`[FotosFlow][perf]\` instrumentation logs recorded on real hardware:

- **Fire TV Stick (\`AFTKM\`, \`armeabi-v7a\`)**: Cold launch, module graph breakdown, initial cached gallery render, live 20-photo CHUM sync & projection, D-pad navigation & fullscreen open.
- **iPhone (\`fotos.expo\`)**: Cold launch to Library, Select Collections load, collection preview preparation + share commit, live CHUM export.

Live measured baselines and post-fix results are maintained in
\`docs/FOTOS-APP-BOOK.md\`.`,
  },
];

export const FOTOS_APP_BOOK_JOURNEYS: readonly FotosAppBookJourneySeed[] = FOTOS_APP_FLOWS;

/** Native platform catalog. The older chapter/flow exports remain available to
 * product readers; this is the same intent with materializable evidence refs. */
export const FOTOS_APP_BOOK_CATALOG: AppBookCatalog = {
  book: {
    name: FOTOS_APP_BOOK_NAME,
    title: FOTOS_APP_BOOK_TITLE,
    kind: 'workspace',
    description: 'Own a photo library, choose peer share scopes, and view verified photos on mobile, browser and TV.',
    lifecycleStage: 'source',
    status: 'available',
    availabilityPayload: 'local',
    availabilitySourceRef: 'workspace://fotos/app',
    uses: ['@refinio/one.core', '@refinio/fotos.core', '@refinio/source.core'],
    sourceRefs: [
      'repo://fotos/docs/FOTOS-APP-BOOK.md',
      'repo://fotos/fotos.core/src/app-book/fotos-app-book-catalog.ts',
      'repo://one/packages/one.headless/ONE-APP-BOOK.md',
    ],
    entryIds: [
      ...FOTOS_APP_BOOK_DOCUMENTS.map(document => document.name),
      ...FOTOS_APP_BOOK_JOURNEYS.map(journey => journey.id),
    ],
  },
  documents: FOTOS_APP_BOOK_DOCUMENTS.map(document => ({
    ...document,
    sourceRefs: [
      'repo://fotos/docs/FOTOS-APP-BOOK.md',
      'repo://fotos/fotos.core/src/app-book/fotos-app-book-catalog.ts',
      'repo://fotos/fotos.core/src/app-book/fotos-app-flow-catalog.ts',
    ],
  })),
  journeys: FOTOS_APP_BOOK_JOURNEYS,
  flowBindings: FOTOS_APP_BOOK_JOURNEYS.map(journey => {
    const evidence = FOTOS_APP_FLOW_EVIDENCE[journey.id];
    if (!evidence?.length) throw new Error(`[fotos] Missing App Book evidence for ${journey.id}`);
    return {
      id: `${journey.id}.binding`,
      flowId: journey.id,
      workspaceId: 'fotos',
      scope: 'product',
      status: 'active',
      allowedStarterRefs: journey.actorRoles.map(role => `role:${role}`),
      toolRequirementRefs: [],
      outputDestinationRefs: ['evidence:flow-run'],
      evidence,
    };
  }),
};

export {
  FOTOS_APP_FLOW_DOCUMENT,
  FOTOS_APP_FLOWS,
  type FotosAppFlowKind,
  type FotosAppFlowSeed,
  type FotosAppSurface,
  type FotosFlowStepSeed,
} from './fotos-app-flow-catalog.js';
