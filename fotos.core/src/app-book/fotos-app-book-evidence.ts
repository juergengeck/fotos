import type {AppBookEvidenceSeed} from '@refinio/source.core/app-book';

function unitEvidence(
  id: string,
  cwd: string,
  files: readonly string[],
  verifies: readonly string[],
): AppBookEvidenceSeed {
  return {
    id: `fotos.test.${id}`,
    kind: 'test',
    cwd,
    command: `pnpm exec vitest run ${files.join(' ')}`,
    sourceRefs: files.map(file => `repo://fotos/${cwd}/${file}`),
    verifies,
  };
}

const identity = unitEvidence('identity-session', 'fotos.expo', [
  'ios-ui/services/glue-login.test.ts', 'ios-ui/hooks/useAuth.glue-session.test.ts',
], ['Glue enrollment and session restoration preserve the selected subject; explicit logout clears that session before local logout.']);
const gallery = unitEvidence('mobile-gallery-and-sharing-overview', 'fotos.expo', [
  'ios-ui/services/FotosMobileGallery.test.ts', 'ios-ui/services/FotosStartupCache.test.ts',
  'ios-ui/services/FotosMobileGallery.cache.test.ts',
  'ios-ui/components/FotosGalleryImage.test.ts',
  'ios-ui/services/FotosSharingOverview.test.ts', 'ios-ui/services/FotosTimelineScrubberModel.test.ts',
], ['Verified content hashes merge copies; incomplete exact-manifest projections stay provisional until missing children arrive, including after restoration of older partial snapshots; complete snapshots retain warm/cold cache hits. Unavailable visible thumbnails/originals retry only their exact variant/BLOB arrivals while cached entry refs remain unchanged. Startup snapshots round-trip typed Set fields, Shared overview separates inbound/outbound scopes, and timeline rows resolve day jumps. These unit tests do not measure launch latency.']);
const pairing = unitEvidence('pairing-invitation', 'fotos.expo', [
  'ios-ui/services/FotosPairingInvitation.test.ts', 'ios-ui/services/FotosNativeIntent.test.ts',
], ['QR and native deep links preserve the invitation fragment and distinguish IoM from IoP; key mismatch rejects acceptance.']);
const collections = unitEvidence('mobile-collection-share', 'fotos.expo', [
  'ios-ui/services/FotosMobileCollectionShare.test.ts', 'ios-ui/services/FotosCollectionSelection.test.ts',
], ['Collection selection computes per-peer grants and revocations and prepares the selected collection before publishing.']);
const inbox = unitEvidence('mobile-share-inbox', 'fotos.expo', [
  'ios-ui/services/FotosShareInbox.test.ts', 'ios-ui/services/FotosShareInboxAutoDrain.test.ts',
], ['Share Inbox ingestion and serialized auto-drain preserve pending work and report ingestion failure.']);
const settings = unitEvidence('mobile-settings-and-devices', 'fotos.expo', [
  'ios-ui/fotos-settings.test.ts', 'ios-ui/services/FotosIomDevicesModel.test.ts',
], ['Sharing policy preserves explicit overrides, clamps counts, and the IoM model projects the owning device identity.']);
const invitation = unitEvidence('browser-gallery-invitation', 'fotos.browser/browser-ui', [
  'src/lib/fotosShareInvite.test.ts', 'src/lib/fotosSharePinProof.test.ts',
  'src/lib/fotosShareCommitCoordinator.test.ts',
], ['Invitation links omit the PIN and reject expired pairings; proof acceptance and concurrent scope commits retain intended grants. Complete two-browser delivery still requires the live gallery-invitation protocol.']);
const mobileBoot = unitEvidence('mobile-runtime-graph', 'fotos.expo', [
  'ios-ui/fotos-runtime-modules.test.ts', 'ios-ui/fotos-runtime-recipes.test.ts',
], ['The retained mobile module graph supplies required contracts and composes runtime recipes and sync rules. Cold-launch navigation and timing require device verification.']);
const photoKit = unitEvidence('mobile-library-sync', 'fotos.expo', [
  'ios-ui/services/FotosMediaLibrarySync.test.ts', 'ios-ui/services/FotosLibraryAutoSync.test.ts',
], ['PhotoKit sync handles album scope and deferred assets through the serialized producer; suspension keeps automatic indexing out of foreground pairing/sharing.']);
const publication = unitEvidence('scope-publication', 'fotos.core', [
  'src/share-model.test.ts',
], ['Active and revoked certificates keep the same stable identity, while independent scopes keep independent identities.']);
const publicationCommit = unitEvidence('browser-scope-publication', 'fotos.browser/browser-ui', [
  'src/lib/fotosShareCertificates.test.ts', 'src/lib/fotosShareCommitCoordinator.test.ts',
], ['A revocation is signed and published before scope access is replaced; signing failure leaves access unchanged, and concurrent commits retain recipients.']);
const transport = unitEvidence('mobile-direct-transports', 'fotos.expo', [
  'ios-ui/services/FotosDirectTransports.test.ts',
], ['Direct transport wiring uses instance keys, installs the trust verifier before WebRTC starts, and removes transport state on stop. Live CHUM delivery is outside this unit fixture.']);
const received = unitEvidence('received-scope-verification', 'fotos.core', [
  'src/received-shares.test.ts',
], ['A newer signed revocation dominates an older active scope even when that older scope manifest has not materialized.']);
const browserReceived = unitEvidence('browser-received-scope-verification', 'fotos.browser/browser-ui', [
  'src/lib/fotosReceivedShareProjection.test.ts',
], ['Untrusted signatures and mismatched scope bindings withhold entries, and a late older active certificate cannot replace a newer revocation.']);
const fireRuntime: AppBookEvidenceSeed = {
  id: 'fotos.test.fire-runtime', kind: 'test', cwd: 'fotos.fire',
  command: 'node --test src/runtime/runtime.test.mjs src/runtime/budget.test.mjs src/ui/navigation.test.mjs src/ui/layout.test.mjs',
  sourceRefs: ['src/runtime/runtime.test.mjs', 'src/runtime/budget.test.mjs', 'src/ui/navigation.test.mjs', 'src/ui/layout.test.mjs']
    .map(file => `repo://fotos/fotos.fire/${file}`),
  verifies: ['Secure identity survives restart; arrivals coalesce, revocation retires photos synchronously, native cache respects authorization and budget, and focus/viewport calculations remain TV safe. Hardware D-pad behavior and cold-boot latency require device verification.'],
};
const liveStreamsMobile = unitEvidence('mobile-live-streams', 'fotos.expo', [
  'ios-ui/services/FotosLiveFeedManager.test.ts',
  'ios-ui/services/FotosLiveStreamIngestService.test.ts',
  'ios-ui/services/FotosLiveCastService.test.ts',
  'ios-ui/services/FotosEsp32CameraService.test.ts',
  'ios-ui/services/FotosMediaStreamService.test.ts',
], ['Mobile Gallery live-feed manager (passive local camera/mic enumeration, LAN ESP32 & peer WebRTC unification, info-first activation, and peer cast routing), still/clip/whole staging-cache ingestion into canonical FotosEntry/FotosManifest, WebRTC cast, direct ESP32 QuicVC negotiation, and CHUM media-stream lease authorization pass unit checks. Native iOS staging cache + H.264 MP4 export passes Swift XCTest; Fire TV Android native staging cache and hardware profiling remain scheduled.']);
const liveStreamsFire: AppBookEvidenceSeed = {
  id: 'fotos.test.fire-live-streams', kind: 'test', cwd: 'fotos.fire',
  command: 'node --test src/runtime/liveFeeds.test.mjs src/runtime/liveReceiver.test.mjs src/runtime/directEsp32Camera.test.mjs src/runtime/streamClient.test.mjs',
  sourceRefs: ['src/runtime/liveFeeds.test.mjs', 'src/runtime/liveReceiver.test.mjs', 'src/runtime/directEsp32Camera.test.mjs', 'src/runtime/streamClient.test.mjs']
    .map(file => `repo://fotos/fotos.fire/${file}`),
  verifies: ['Fire TV unified Now/Available live-feeds manager (USB/remote mics, ESP32 QuicVC cameras, WebRTC offers, restricted capability clamping, info-first activation, and slow batched frame coalescing), WebRTC recvonly admission, multi-feed ESP32 negotiation, and stream-lease revocation pass unit checks. Native staging cache writers and device D-pad profiling are scheduled in Phases 4–6.'],
};
const liveStreamsCore = unitEvidence('core-live-streams', 'fotos.core', [
  'src/live-streams.test.ts',
  'src/live-tile-scheduler.test.ts',
  'src/live-stream-ingest.test.ts',
], ['Unified Now/Available feed partitioning (local cameras/mics, LAN QuicVC, WebRTC offers), consent-gated Available previews, capability-clamped config, round-robin batched tile scheduling, cached-ended retention, and still/clip/whole FotosEntry materialization pass unit tests. Platform UI surfaces and native staging cache writers are scheduled in Phases 2–6.']);
const streamProtocolAndIngest = unitEvidence('stream-protocol-and-ingest', 'fotos.core', [
  'src/media-stream-protocol.test.ts',
  'src/ingest/pipeline.test.ts',
  'src/live-stream-ingest.test.ts',
], ['Fail-closed media stream leases, canonical FotosEntry folder ingestion, and live-stream still/clip/whole FotosEntry materialization pass unit tests. Native Swift/Kotlin staging cache writers and exporters are scheduled in Phases 4–5.']);

/** Evidence names the tested producer boundary, never a claim that unit tests
 * completed the entire device or browser journey. */
export const FOTOS_APP_FLOW_EVIDENCE: Readonly<Record<string, readonly AppBookEvidenceSeed[]>> = {
  'fotos.app.flow.sign-in-and-identity': [identity, fireRuntime],
  'fotos.app.flow.browse-and-search-library': [gallery],
  'fotos.app.flow.pair-device': [pairing, fireRuntime],
  'fotos.app.flow.share-and-revoke-collections': [collections, publication, publicationCommit],
  'fotos.app.flow.fire-tv-gallery-and-slideshow': [fireRuntime],
  'fotos.app.flow.import-share-inbox': [inbox],
  'fotos.app.flow.manage-devices-and-settings': [settings],
  'fotos.app.flow.gallery-invitation': [invitation],
  'fotos.app.flow.browse-and-activate-gallery-streams': [liveStreamsCore, liveStreamsMobile, liveStreamsFire],
  'fotos.triggered.flow.mobile-runtime-boot': [mobileBoot],
  'fotos.triggered.flow.fire-tv-runtime-boot': [fireRuntime],
  'fotos.triggered.flow.photokit-library-sync': [photoKit],
  'fotos.triggered.flow.share-scope-publication': [publication, publicationCommit],
  'fotos.triggered.flow.discovery-and-chum-sync': [transport],
  'fotos.triggered.flow.received-share-verification': [received, browserReceived],
  'fotos.triggered.flow.fire-tv-media-projection': [fireRuntime],
  'fotos.triggered.flow.share-inbox-drain': [inbox],
  'fotos.triggered.flow.live-stream-projection-and-batching': [liveStreamsCore, liveStreamsMobile, liveStreamsFire],
  'fotos.triggered.flow.live-stream-cache-and-ingest': [streamProtocolAndIngest, liveStreamsMobile],
};
