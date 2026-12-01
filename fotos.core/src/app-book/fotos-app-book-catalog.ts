import {
  FOTOS_APP_FLOW_DOCUMENT,
  FOTOS_APP_FLOWS,
  type FotosAppFlowSeed,
} from './fotos-app-flow-catalog.js';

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
    name: 'fotos.app.people-purpose',
    title: 'People and purpose',
    body: `# People and purpose

Fotos is a local-first, peer-to-peer photo library and living-room gallery built
on ONE. Photos stay owned by the person on their own devices; sharing happens
through explicit, cryptographically signed scopes rather than cloud uploads or
silent relay servers.

## People and surfaces

- **Owner / Publisher (\`fotos.expo\`, \`fotos.browser\`)**: Owns the photo library,
  indexes local PhotoKit / MediaStore assets, chooses exactly which collections or
  galleries to share, and can revoke any peer at any time.
- **TV Viewer (\`fotos.fire\`)**: Pairs a Fire TV Stick or Android TV with one QR
  scan and displays only cryptographically verified active scopes within a
  flash-safe byte budget.
- **Recipient / Guest (\`fotos.expo\`, \`fotos.browser\`)**: Receives shared scopes
  peer-to-peer and can inspect why any scope is active, revoked, or invalid.

## Product vocabulary

- **Owner Library (\`FotosManifest\`)**: The owner's durable photo entries,
  albums/collections, and local locators.
- **Share Scope (\`FotosShareManifest\`)**: A producer-owned, access-controlled
  subset of entries (gallery, collection, or person) with deterministic child
  closure.
- **Share Authority (\`FotosShareCertificate\` + \`FotosShareCertificateChain\`)**:
  Signed active or revoked lifecycle proof per \`(issuer, subject, scope)\`.
- **Media Variant (\`FotosMediaVariant\`)**: Role-typed image derivative
  (\`thumbnail\` 512px, \`preview\` 1920px TV-HD, or \`original\`).

## Promises

- Pairing authenticates devices and **never** grants photo access by itself.
- Revocation fails closed: displayed photos clear synchronously on arrival and
  older active versions can never cross a newer signed revocation.
- Flow management is explicit: background indexing, CHUM streaming, signature
  verification, and UI projection coordinate through named flow controllers so
  foreground user actions never stall.`,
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
People.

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
the dynamic flash budget before publishing a UI snapshot.`,
  },
  {
    name: 'fotos.app.plans-operations-execution',
    title: 'Plans, operations, and flow governance',
    body: `# Plans, operations, and flow governance

## Runtime module graphs

- **\`fotos.expo\`**: \`CoreModule\`, \`TrustModule\`, \`IssuerKeyLifecycleModule\`,
  \`InstanceAuthorityModule\`, \`PersonalTrustModule\`, \`JournalModule\`,
  \`ChatModule\`, \`ConnectionModule\` (deferred incoming routes), \`DeviceModule\`,
  \`InstanceModule\`. Non-critical journal assemblies and mDNS discovery run in
  \`runDeferredPostInit\` after \`onOneModelsReady\`.
- **\`fotos.fire\`**: Same shared ONE trust/pairing graph with
  \`glueContentSyncEnabled = false\`, \`managedOutgoingConnections = true\`,
  \`deferredIncomingRouteStart = true\`, and deferred post-acknowledgement
  \`PersonalTrust\` write so pairing never times out on ARMv7.

## Flow governance rules (anti-hack invariants)

1. **Coalesce at flow boundaries, never poll in loops.** Every arrival stream
   (\`onChumImportBatch\`, \`onVersionedObj\`, trust events, peer updates) feeds a
   single stateful scheduler with explicit precedence:
   \`revocation > authority commit > settled media batch\`.
2. **Never contend with active network handshakes or BLOB streams.** Pairing
   pauses projection scans; active CHUM media bursts update lightweight sync
   progress counters and defer heavy projection until an authority root commits
   or the batch settles.
3. **Never pay O(library) on O(collection) or O(1) user actions.**
   - Opening Select Collections reads only \`FotosCollection\` + 1 cover each.
   - Opening a photo on Fire TV updates LRU timestamps in memory/index without
     running \`projectPhotos()\`.
   - Warm signature verification hits \`(signatureHash, trustVerificationEpoch)\`.
4. **Measure every flow on real hardware.** No performance change is accepted
   without before/after \`[FotosFlow][perf]\` traces on Fire TV Stick (\`AFTKM\`)
   and iPhone.`,
  },
  FOTOS_APP_FLOW_DOCUMENT,
  {
    name: 'fotos.app.flow-profiling',
    title: 'Flow profiling protocol and ledger',
    body: `# Flow profiling protocol and ledger

Every flow in \`FOTOS_APP_FLOWS\` carries a latency budget and maps to structured
\`[FotosFlow][perf]\` instrumentation logs recorded on real hardware:

- **Fire TV Stick (\`AFTKM\`, \`armeabi-v7a\`)**: Cold launch, module graph breakdown,
  initial cached gallery render, live 20-photo CHUM sync & projection, D-pad
  navigation & fullscreen open.
- **iPhone (\`fotos.expo\`)**: Cold launch to Library, Select Collections load,
  collection preview preparation + share commit, live CHUM export.

Live measured baselines and post-fix results are maintained in
\`docs/FOTOS-APP-BOOK.md\`.`,
  },
];

export const FOTOS_APP_BOOK_JOURNEYS: readonly FotosAppBookJourneySeed[] = FOTOS_APP_FLOWS;

export {
  FOTOS_APP_FLOW_DOCUMENT,
  FOTOS_APP_FLOWS,
  type FotosAppFlowKind,
  type FotosAppFlowSeed,
  type FotosAppSurface,
  type FotosFlowStepSeed,
} from './fotos-app-flow-catalog.js';
