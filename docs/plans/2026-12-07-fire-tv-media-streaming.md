# Fire TV Media Streaming Plan (Phase 1: On-Demand Library + Phase 2: Live WebRTC)

**Date:** 2026-12-07
**Status:** Proposed
**Related:**
- [Flow 04 — Fire TV QR pairing and collection selection](../flows/04-fire-tv-qr-collection-sharing.md)
- [Fire TV storage budget, previews, favorites & LRU plan](./2026-12-01-fire-tv-storage-budget-and-previews.md)
- [Fotos media model](../fotos-media-model.md)
- [D-03 sharing revocation](../product/ui/decisions/D-03-sharing-revocation.md)

---

## Goal

Enable real media streaming to `fotos.fire` without violating Fire TV Stick flash, RAM, or JS-thread budgets, across two complementary phases:

1. **Phase 1 — On-Demand Library Streaming (Videos & Uncached HD Photos):**
   Play shared videos (`.mp4`, `.mov`, `.m4v`, `.webm`) and stream over-budget HD photos directly from a paired online Fotos device (`fotos.expo`, `fotos.headless`, or `fotos.browser`) to Fire TV with zero video storage on the stick, native hardware decoding, byte-range seeking, and fail-closed revocation.
2. **Phase 2 — Live WebRTC Media Streaming (Casting Camera / Audio / Live Video):**
   Reuse and extend ONE's bidirectional WebRTC live-stream stack (`LiveStreamPlan` + `LiveStreamSignaling`) so a paired phone or browser can stream live video + audio directly to Fire TV over WebRTC (`RTCView`), signaled over the existing authenticated CHUM lane.

---

## Verified Baseline & Hardware Constraints

Verified in the tree on 2026-12-07:

1. **Target hardware (`fotos.fire/scripts/build-apk.mjs`):**
   - Primary target is Fire TV Stick 4K (2nd Gen): `armeabi-v7a` (32-bit), ~4 GB usable flash, 2 GB RAM, slow single JS thread (pure-JS crypto and large `ArrayBuffer` copies starve WebSocket keepalives).
   - Implication: **video bytes must never cross the Hermes JS bridge** and **video originals must never sync into `fotos.fire.storage` via CHUM**.
2. **Current `fotos.fire` media path:**
   - `fotos.fire/src/runtime/media.ts` filters strictly on `entry.mime.startsWith('image/')`.
   - `fotos.fire/src/ui/FireTvApp.tsx` renders video tiles with a `VIDEO` badge and an explicit *"Video playback unavailable"* viewer screen.
   - `fotos.fire/package.json` has no native video player (`expo-video`) and no direct P2P dependencies (`react-native-webrtc`, `react-native-udp`).
   - `fotos.fire/src/runtime/FireTvRuntime.ts` registers `transports: ['commserver-relay']` only (`wss://api.glue.one/comm`). Relaying high-bitrate video over CommServer WebSocket is not viable.
3. **Reusable platform capabilities already in `../one` and `fotos.expo`:**
   - `../one/packages/media.expo` already exposes `thumbnailFile`, `previewFile`, and `originalFile(id, allowNetworkAccess)` on both iOS (PhotoKit) and Android (MediaStore).
   - `fotos.expo` already bundles `react-native-webrtc@155.0.1`, `react-native-udp`, and `FotosDirectTransports.ts` (`quicvc`, `webrtc`, `commserver-relay`).
   - `../one/packages/one.core` supports multiplexed authenticated RPC services on active CHUM lanes via `connection.addService(serviceId, handler)` and `connection.sendWithOptions(...)`.
   - `../one/packages/vger.core` already implements WebRTC live session negotiation and CHUM signaling (`LiveStreamPlan.ts`, `LiveStreamSignaling.ts` on `SERVICE_ID = 0x4c4956`, `LiveStreamBridge.ts`), currently scoped to `audio/microphone` and `LiveStateSchema` in `LiveStreamContract.ts`.

---

## Architectural Decisions

- **D1 — Shared platform ownership (`AGENTS.md`).**
  - Native HTTP range streaming & asset byte-slice access belong in `../one/packages/media.expo`.
  - Video/AV live stream schemas & negotiation belong in `../one/packages/vger.core` (`LiveStreamContract.ts`, `LiveStreamPlan.ts`, `LiveStreamBridge.ts`).
  - Fotos stream-lease protocol and share-closure rules belong in `fotos.core`.
  - No dependencies or changes in `../one-experimental`. Refresh the `fotos.expo` vendor tarballs and sync `fotos.fire` pins together (`vendor:pack` → `vendor:sync`).
- **D2 — Keep video originals out of CHUM `snapshotBlobs`.**
  - `fotos.core/src/share-publication.ts` omits `original` blobs for `video/*` entries from `FotosShareManifest.snapshotBlobs`. CHUM delivers only `FotosEntry` (with `mime`, `duration`, `width`, `height`), `FotosMediaVariant` metadata (no original blob hash in `snapshotBlobs`), and the `512px` poster `thumbnail` blob.
  - Video entries stay lightweight (~40 KB poster on TV) and browse identically to photos in the grid.
- **D3 — Keep video payloads in native code on Fire TV.**
  - **Phase 1:** `expo-video` (Android Media3 / ExoPlayer) reads directly from a native socket (LAN HTTPS/HTTP range endpoint in 1A, or a native Media3 `DataSource` / loopback proxy over P2P in 1B).
  - **Phase 2:** `react-native-webrtc` renders incoming RTP video directly to an Android Surface via `RTCView` with hardware MediaCodec decode.
- **D4 — Fail-closed authorization & instant revocation.**
  - Every stream lease (Phase 1) and live session offer (Phase 2) is signaled over an existing authenticated ONE CHUM connection.
  - For Phase 1, the sender checks that the requesting `remotePersonId` currently holds a valid, active `FotosShareCertificate` for a scope containing `contentHash` before minting a lease.
  - Revoking a collection immediately invalidates all active leases for entries no longer authorized to that peer (returning `403` / closing active sockets) and Fire TV tears down the player synchronously on `authorization` arrivals (matching `RuntimeController.ts`).
- **D5 — LAN-first for Phase 1A, P2P fallback for Phase 1B.**
  - 95% of living-room TV usage happens with the phone/Mac/headless box and Fire TV on the same Wi-Fi/LAN.
  - Phase 1A ships a lightweight ephemeral LAN range responder in `media.expo` (iOS `NWListener` / Android `ServerSocket`) so ExoPlayer streams full 1080p/4K video immediately with zero JS-bridge overhead.
  - Phase 1B adds off-LAN streaming by porting `FotosDirectTransports` (QuicVC + WebRTC) to `fotos.fire` and adding a native range-fetch `DataSource` when LAN endpoints aren't reachable.
- **D6 — Explicit consent & codec bounds for Phase 2 live casting.**
  - Live video/AV streams keep `admission: 'consent'` in `LiveStreamContract.ts` (with a TV setting/policy option to auto-accept incoming cast offers from paired trusted peers when the user initiates *"Cast to Fire TV"* on their phone).
  - Default live video encoding targets H.264 High/Main ≤ 1080p @ 30 fps (≤ 6 Mbps) so Fire TV Stick `armeabi-v7a` uses hardware decode without thermal throttling.

---

# Phase 1 — On-Demand Library Media Streaming (Videos & Uncached HD Photos)

## Architecture Overview

```
Fire TV (fotos.fire)                                  Sender (fotos.expo / fotos.headless)
────────────────────                                  ────────────────────────────────────
1. Gallery displays shared videos (512px poster
   + duration badge synced via CHUM; no video blob)
2. User presses Select on a video tile
3. Runtime requests stream lease over CHUM
   SERVICE_ID = 0x465354 ('FST')
   { type: 'stream-open', contentHash, variant: 'original' }
                       ── CHUM (authenticated) ──▶    4. Verify active FotosShareCertificate
                                                         for remotePersonId + contentHash
                                                      5. Resolve local asset (PHAsset /
                                                         MediaStore / file / ONE BLOB)
                                                      6. Ensure ephemeral LAN range server
                                                         is listening; mint 256-bit token
                                                         (5 min TTL, renewable)
                       ◀── { url, token, mime,        7. Return candidate LAN URL(s) +
                             byteSize, durationMs,       certSha256 (when TLS enabled) +
                             expiresAt, leaseId } ──     range metadata
8. Hand URL + Authorization header directly to
   expo-video (Media3 / ExoPlayer)
                       ═══ Native HTTP 206 Range ═══▶ 9. Native NWListener / ServerSocket
                           (bypasses Hermes JS)          streams requested byte slice
                                                         directly from OS asset/file
10. Heartbeat renew every 2 min while playing;
    stream-close on Back / unmount / revocation.      11. Auto-stop LAN listener when
                                                          active leases drop to 0.
```

## Wire Protocol (`fotos.core/src/media-stream-protocol.ts`)

Multiplexed on active CHUM connections using `connection.addService(FOTOS_MEDIA_STREAM_SERVICE_ID, ...)` (`0x465354`, mirroring `LiveStreamSignaling.ts`):

| Message | Direction | Payload | Response |
|---|---|---|---|
| `stream-open` | TV → Sender | `{ type: 'stream-open', contentHash: string, role: 'original' \| 'preview', preferTranscode?: 'h264' }` | `{ ok: true, leaseId, endpoints: StreamEndpoint[], token, mime, byteSize, durationMs?, expiresAt }` or `{ ok: false, code: 'unauthorized' \| 'not-found' \| 'icloud-only' \| 'busy' \| 'unsupported', message }` |
| `stream-renew` | TV → Sender | `{ type: 'stream-renew', leaseId: string }` | `{ ok: true, expiresAt }` or `{ ok: false, code: 'revoked' \| 'expired' }` |
| `stream-close` | TV → Sender | `{ type: 'stream-close', leaseId: string }` | `{ ok: true }` |
| `stream-revoke` | Sender → TV | `{ type: 'stream-revoke', leaseIds: string[], reason: 'revoked' \| 'backgrounded' }` | `true` |

`StreamEndpoint`:
```ts
export type StreamEndpoint =
  | { kind: 'lan-http'; url: string; tlsPinSha256?: string }
  | { kind: 'p2p-range'; peerInstanceId: string; chunkSize: number }; // Phase 1B
```

**Security rules on the LAN HTTP range server:**
- Accepts only `GET` and `HEAD` on `/stream/<leaseId>` with header `Authorization: Bearer <256-bit-random-token>` (constant-time compare).
- Never lists directories, never accepts file paths from the client, never binds to public/cellular interfaces (private RFC1918 / link-local Wi-Fi/Ethernet interfaces only).
- Enforces `Range: bytes=start-end` strictly within `[0, byteSize - 1]`, returning `206 Partial Content` with `Accept-Ranges: bytes`, `Content-Range`, `Content-Length`, and `Content-Type`.
- Shuts down the listener automatically after idle timeout (e.g. 60 s with zero active leases).
- **Android Fire OS cleartext / TLS note:** Android 9+ blocks cleartext HTTP unless configured. For Phase 1A initial validation, configure a tightly scoped `network_security_config.xml` allowing cleartext only for RFC1918 private LAN IPs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) OR ship ephemeral self-signed TLS from day one with a custom ExoPlayer `OkHttpDataSource` pinned to `tlsPinSha256` from the CHUM lease (recommended hardening in Step 1.6).

## File Structure (Phase 1)

| Package / File | Action | Responsibility |
|---|---|---|
| `fotos.core/src/share-publication.ts` | modify | Exclude `original` BLOBs for `video/*` entries from `FotosShareManifest.snapshotBlobs` while keeping entry, variant metadata, and poster thumbnail in closure |
| `fotos.core/src/sync-rules.ts` | modify / verify | Verify `hasValidFotosShareSnapshotClosure` accepts video entries with poster thumbnail + metadata-only `original` variant |
| `fotos.core/src/media-stream-protocol.ts` | create | Shared constants (`FOTOS_MEDIA_STREAM_SERVICE_ID`), request/response types, validators, and lease manager (`FotosMediaLeaseRegistry`) |
| `fotos.core/src/media-stream-protocol.test.ts` | create | Unit tests for lease validation, expiry, renewal, scope revocation invalidation |
| `../one/packages/media.expo/src/index.ts` | modify | Declare `startRangeStreamServer()`, `stopRangeStreamServer()`, `registerStreamAsset(leaseId, token, source)`, `unregisterStreamAsset(leaseId)` |
| `../one/packages/media.expo/ios/FotosRangeStreamServer.swift` | create | Lightweight `Network.framework` (`NWListener`) HTTP/1.1 range server streaming from `AVURLAsset` / exported file / `FileHandle` with zero full-file memory load |
| `../one/packages/media.expo/android/.../FotosRangeStreamServer.kt` | create | Lightweight Kotlin coroutine `ServerSocket` HTTP/1.1 range server streaming via `ContentResolver.openAssetFileDescriptor` / `FileChannel` |
| `fotos.expo/ios-ui/services/FotosMediaStreamService.ts` | create | Attaches `FOTOS_MEDIA_STREAM_SERVICE_ID` to active CHUM lanes, verifies active share authorization, resolves local asset/file/BLOB, registers leases with `media.expo`, revokes on scope change or app backgrounding |
| `fotos.expo/ios-ui/services/FotosMediaStreamService.test.ts` | create | Unit tests for authorization checks, revocation teardown, iCloud-deferred handling, multi-peer isolation |
| `fotos.headless/src/...` (optional) | create | Node `http.createServer` range adapter backed by the same `FotosMediaLeaseRegistry` so `spark` / `schweiz` can also stream library videos to Fire TV even when the phone is asleep |
| `fotos.fire/package.json` & `app.json` | modify | Add `expo-video` (`~57.x` matching Expo 57) and network security config plugin for private LAN / pinned TLS |
| `fotos.fire/src/runtime/media.ts` | modify | Project `video/*` entries (with `poster`/`thumbnailUri`, `durationMs`, `streamable: true`) alongside images instead of skipping them |
| `fotos.fire/src/runtime/streamClient.ts` | create | CHUM stream-lease client (`openStream`, `renewStream`, `closeStream`, `onRevoke`), picking the highest-priority connected peer holding the scope |
| `fotos.fire/src/runtime/FireTvRuntime.ts` & `RuntimeController.ts` | modify | Expose `openMediaStream(photoId)` / `closeMediaStream(leaseId)` and immediately abort active streams on `authorization` changes or peer disconnect |
| `fotos.fire/src/ui/types.ts`, `navigation.ts`, `FireTvApp.tsx` | modify | Allow opening `video/*` items, render `VideoPlayer` (`expo-video` `VideoView`) with TV D-pad controls (Select = play/pause, Left/Right = seek ±10s, Up/Down = show HUD, Back = close & release lease), and show clear offline message if owning peer is disconnected |
| `fotos.fire/src/ui/VideoPlayer.tsx` | create | Dedicated TV video player component wrapping `useVideoPlayer` + `VideoView`, buffering spinner, progress bar, error/offline recovery, and lease heartbeat |

## Phase 1 Implementation Checklist

### 1.1 Share closure & video projection (`fotos.core` + `fotos.fire`)
- [ ] Update `fotos.core/src/share-publication.ts` so `video/*` entries include their `FotosEntry`, `FotosMediaVariant` metadata, and poster `thumbnail` BLOB in `FotosShareManifest`, while excluding multi-MB `original` video BLOBs from `snapshotBlobs`.
- [ ] Verify `fotos.core/src/sync-rules.ts` accepts these video manifests cleanly and add unit tests in `share-publication.test.ts` and `sync-rules.test.ts`.
- [ ] Update `fotos.fire/src/runtime/media.ts` (`projectVerifiedPhotos`) to project `video/*` entries with `thumbnailUri`, `mimeType`, `durationMs`, `contentHash`, and `ownerPersonId` (the issuer of the verified active scope so Fire TV knows which paired peer to ask).
- [ ] Keep `adjacentPhotoId(..., imagesOnly = true)` skipping videos during photo slideshows (or add an optional "include videos" toggle later).

### 1.2 Authenticated stream lease protocol (`fotos.core`)
- [ ] Create `fotos.core/src/media-stream-protocol.ts` with `FOTOS_MEDIA_STREAM_SERVICE_ID = 0x465354`, typed wire messages, schema validators, and `FotosMediaLeaseRegistry` (minting cryptographically random `leaseId` + `token`, tracking `(peerPersonId, scopeKey, contentHash, expiresAt)`, and exposing `revokeForPeer(peerPersonId, scopeKey?)`).
- [ ] Add unit tests covering expiry, renewal, unknown lease rejection, and selective peer/scope revocation.

### 1.3 Native LAN byte-range server (`../one/packages/media.expo`)
- [ ] Implement `FotosRangeStreamServer.swift` (iOS) using `Network.framework` (`NWListener` on port `0`, LAN IPv4/IPv6 discovery via `getifaddrs`):
  - Resolve iOS `PHAsset` video via `PHImageManager.requestAVAsset` (exporting to a temp file only if needed for slow-mo/edited compositions; reading directly from `AVURLAsset.url` for standard videos).
  - Stream requested `Range` chunks in 64 KB buffers via `FileHandle` without loading full files into RAM.
  - Handle `HDR / Dolby Vision` or incompatible iOS `.mov` edge cases gracefully (optional `AVAssetExportSession` H.264/MP4 transcode path when `preferTranscode: 'h264'` is requested).
- [ ] Implement `FotosRangeStreamServer.kt` (Android) using `ServerSocket(0)` + bounded coroutine dispatcher, reading `content://` MediaStore URIs via `ContentResolver.openAssetFileDescriptor` / `FileInputStream` with `skip` + 64 KB chunked writes.
- [ ] Expose `startRangeStreamServer`, `registerStreamAsset`, `unregisterStreamAsset`, `stopRangeStreamServer` in `../one/packages/media.expo/src/index.ts`.
- [ ] Repack `@refinio/media.expo` and `@refinio/fotos.core` into `fotos.expo/vendor` and sync `fotos.fire` pins.

### 1.4 Sender streaming service (`fotos.expo` + optional `fotos.headless`)
- [ ] Create `fotos.expo/ios-ui/services/FotosMediaStreamService.ts`:
  - Listen to `onChumStart` / `onChumEnd` and register `FOTOS_MEDIA_STREAM_SERVICE_ID` on each authenticated lane.
  - On `stream-open`: verify `peerPersonId` has an active `FotosShareCertificate` for a scope containing `contentHash`, resolve the local `FotosMediaLocator` (or local ONE BLOB via `one.core-expo`), register the lease on `media.expo`'s range server, and return the LAN endpoint + token.
  - Hook into `FotosMobileCollectionShare` revocation and React Native `AppState` (`background` / `inactive` — note iOS suspends listening sockets shortly after backgrounding, so notify Fire TV via `stream-revoke` with `reason: 'backgrounded'` or keep alive during active casting via audio/background session if desired).
- [ ] Support `role: 'preview'` on the same endpoint so over-budget HD photos on Fire TV can also stream on demand without bloating `fotos.fire.storage`.
- [ ] *(Optional, high value for always-on living-room playback)* Add the same `FOTOS_MEDIA_STREAM_SERVICE_ID` handler to `fotos.headless` (`spark` / `schweiz`) using Node `http`/`https` range streaming — allowing Fire TV to stream videos even when the user's phone is locked or away.

### 1.5 Fire TV native video player & UX (`fotos.fire`)
- [ ] Install `expo-video` in `fotos.fire`, verify `expo prebuild --platform android` and `armeabi-v7a` release APK build via `pnpm build:apk`.
- [ ] Create `fotos.fire/src/runtime/streamClient.ts` to negotiate leases over the peer's active CHUM connection, run the renewal timer, and handle `stream-revoke`.
- [ ] Create `fotos.fire/src/ui/VideoPlayer.tsx` using `expo-video`:
  - Pass `{ uri: endpoint.url, headers: { Authorization: 'Bearer ' + token } }`.
  - Map Fire TV remote events (`select` / `playPause` → play/pause, `left`/`right` / `rewind`/`fastForward` → seek ±10 s, `up`/`down`/`info` → show progress HUD, `back` → close viewer + send `stream-close`).
  - Show poster thumbnail behind a clean loading indicator while negotiating the lease and buffering first frame.
  - Show explicit actionable states for: *"Owner device offline — open Fotos on \<PeerName\> to stream this video"*, *"Video stored in iCloud only"*, and *"Stream interrupted"*.
- [ ] Wire `RuntimeController` so any `authorization` arrival immediately closes an active video stream (preventing revoked video playback).

### 1.6 Phase 1B — Security hardening & Off-LAN P2P fallback
- [ ] **LAN TLS pinning:** Generate an ephemeral per-launch ECDSA P-256 self-signed cert in `FotosRangeStreamServer`, return `tlsPinSha256` inside the authenticated CHUM `stream-open` response, and pin it in ExoPlayer's HTTP stack on Fire TV so LAN video traffic is encrypted end-to-end without requiring cleartext HTTP exceptions.
- [ ] **Off-LAN fallback:** Port `FotosDirectTransports` (QuicVC + WebRTC) to `fotos.fire`, add a `p2p-range` chunk service on the direct peer transport, and bridge it to ExoPlayer via a tiny native Android `androidx.media3.datasource.DataSource` (or local `127.0.0.1` native socket proxy) that prefetches 256 KB–1 MB ranges sequentially — enabling playback when Fire TV and sender are on different networks.

---

# Phase 2 — Live WebRTC Media Streaming / Casting to Fire TV

## Architecture Overview

```
Sender (fotos.expo / fotos.browser)                     Fire TV (fotos.fire)
───────────────────────────────────                     ────────────────────
1. User taps "Cast Live to Fotos Fire TV"
   (camera, screen, or live audio+video)
2. LiveStreamPlan.start({
     peerInstanceId: fireTvInstanceId,
     streamTable: {
       version: 1,
       streams: [
         { streamId: 'av-main', kind: 'media',
           schema: 'video/camera' | 'media/av',
           direction: 'send', delivery: 'ordered',
           admission: 'consent' }
       ]
     }
   })
3. WebRTC offer (SDP + DTLS fingerprint)
   sent via LiveStreamSignaling (SERVICE_ID 0x4c4956)
                       ── CHUM (authenticated) ──▶      4. FireTvRuntime receives live offer
                                                           from trusted paired peer
                                                        5. Consent gate (prompt on TV OR
                                                           auto-accept if peer is trusted
                                                           and TV setting allows casting)
                       ◀── WebRTC answer (SDP) ──       6. NativeLiveConnection (react-native-webrtc)
                                                           answers with recvonly video+audio
7. Direct ICE (LAN host candidates preferred;
   STUN/TURN fallback if off-LAN)
                       ═══ SRTP Video + Audio ═══▶      8. Native MediaCodec H.264 decode
                           (1080p30 max, ≤6 Mbps)          rendered directly in <RTCView />
                                                           (zero Hermes JS media copies,
                                                            zero flash writes)
9. Stop cast / Back on TV remote sends
   LiveSignal { type: 'close' } + tears down PC.
```

## Extending `../one` Live Stream Contracts

Today `../one/packages/vger.core/src/plans/LiveStreamContract.ts` restricts media descriptors to:
```ts
export type LiveMediaDescriptor = Descriptor & {
  kind: 'media';
  schema: 'audio/microphone';
  delivery: 'ordered';
  admission: 'consent';
};
```
And `WebLiveConnection.ts` rejects incoming tracks where `track.kind !== 'audio'`.

In Phase 2, extend this cleanly in `../one/packages/vger.core` (preserving backwards compatibility with existing `audio/microphone` sessions):

- Broaden `LiveMediaSchema`:
  ```ts
  export type LiveMediaSchema = 'audio/microphone' | 'video/camera' | 'video/screen' | 'media/av';
  ```
- Allow up to one audio-bearing and one video-bearing media descriptor (or one combined `media/av` descriptor) per `LiveStreamTable`.
- Add optional video constraints hint on `LiveMediaDescriptor` (e.g., `maxWidth?: number`, `maxHeight?: number`, `maxFrameRate?: number`, `maxBitrateKbps?: number`) so Fire TV can negotiate `1920×1080 @ 30fps, ≤ 6000 kbps, H.264` cleanly in SDP/RTP parameters.
- Extend `WebLiveEvents` (and the RN equivalent) with `video(stream: MediaStream): void` alongside `audio(stream: MediaStream): void`.

## File Structure (Phase 2)

| Package / File | Action | Responsibility |
|---|---|---|
| `../one/packages/vger.core/src/plans/LiveStreamContract.ts` | modify | Support `video/camera`, `video/screen`, and `media/av` schemas + optional video bitrate/resolution bounds in `validateLiveStreamTable` |
| `../one/packages/vger.core/src/plans/LiveStreamPlan.ts` & `.test.ts` | modify | Allow video/AV tracks through offer/answer/manifest lifecycle and test mixed audio+video tables |
| `../one/packages/vger.ui/src/services/WebLiveConnection.ts` | modify | Handle `track.kind === 'video'` in `ontrack`, attach local camera/display tracks when offering, and emit `events.video(stream)` |
| `../one/packages/transport.core` (or `../one/packages/media.expo` / `vger.core` RN adapter) | create | `NativeLiveConnection.ts`: React Native `LiveConnection` implementation using `react-native-webrtc` (`RTCPeerConnection`, `mediaDevices.getUserMedia`, H.264 codec preference, DTLS fingerprint verification matching `LiveStreamPlan`) |
| `fotos.fire/package.json` & `app.json` | modify | Add `react-native-webrtc@155.0.1` (matching `fotos.expo`), disable microphone/camera capture permissions (keep `RECORD_AUDIO` blocked — Fire TV is `recvonly`) |
| `fotos.fire/src/runtime/liveReceiver.ts` | create | Wires `startLiveStreamRuntime` to `NativeLiveConnection` (`recvonly`), enforces trusted-peer check, surfaces incoming cast offers and active `MediaStream.toURL()` to `RuntimeController` |
| `fotos.fire/src/runtime/FireTvRuntime.ts` & `RuntimeController.ts` | modify | Expose `liveOffer`, `liveSession` (`streamUrl`, `peerName`, `state`), `acceptLiveStream`, `rejectLiveStream`, `stopLiveStream` in `FireTvSnapshot` |
| `fotos.fire/src/ui/LiveCastView.tsx` | create | Fullscreen `RTCView` (`objectFit="contain"`), auto-hiding `LIVE · <PeerName>` HUD pill, consent modal for incoming offers, Back button teardown, `expo-keep-awake` active while streaming |
| `fotos.fire/src/ui/FireTvApp.tsx` | modify | Mount `LiveCastView` overlay when a live session or incoming offer is active |
| `fotos.expo/ios-ui/services/FotosLiveCastService.ts` | create | Starts/stops `LiveStreamPlan` sessions toward paired Fire TV instances using `NativeLiveConnection` + `mediaDevices.getUserMedia` (camera flip, mute, bitrate cap) |
| `fotos.expo/app/...` (Devices / TV detail UI) | modify | Add **"Cast live to TV"** button next to **"Collections"** on paired Fire TV entries, with live preview, camera switch, mute, and stop controls |

## Phase 2 Implementation Checklist

### 2.1 Video schemas in `../one/packages/vger.core`
- [ ] Extend `LiveStreamContract.ts` with `video/camera`, `video/screen`, and `media/av` schemas (requiring `admission: 'consent'`, `delivery: 'ordered'`).
- [ ] Update `LiveStreamPlan.ts` and `LiveStreamPlan.test.ts` to validate video/AV stream tables, manifest negotiation, and clean teardown on peer disconnect.
- [ ] Update `WebLiveConnection.ts` so `fotos.browser` / `vger.ui` can also offer live video/screen streams to Fire TV over the exact same protocol.

### 2.2 React Native `NativeLiveConnection` (`react-native-webrtc`)
- [ ] Implement `NativeLiveConnection` conforming to `LiveConnection` from `LiveStreamPlan.ts`:
  - Verify remote DTLS SHA-256 fingerprint from SDP matches the signed/authenticated CHUM offer/answer.
  - Prefer `video/H264` via transceiver `setCodecPreferences` when available so Fire TV Stick 4K uses hardware MediaCodec instead of software VP8/VP9.
  - Apply `RTCRtpSender` encoding limits on sender (`maxBitrate: 6_000_000`, `maxFramerate: 30`).
  - Handle `recvonly` mode cleanly on Fire TV without initializing native audio capture / microphone permissions (avoids Fire OS audio focus issues and respects `blockedPermissions: ["android.permission.RECORD_AUDIO"]`).
  - Configure ICE servers: local host candidates first (LAN direct), plus STUN for NAT traversal.
- [ ] Add unit tests using a mocked `RTCPeerConnection` covering offer/answer, fingerprint validation, codec preference, disconnect cleanup, and timeout handling.

### 2.3 Fire TV WebRTC receiver (`fotos.fire`)
- [ ] Add `react-native-webrtc@155.0.1` to `fotos.fire/package.json` and verify `pnpm build:apk` succeeds for `armeabi-v7a` and record APK size delta.
- [ ] Defer `react-native-webrtc` native initialization until after cached gallery boot (same pattern as `fotos.expo`'s `deferWebRTCRegistration: true` so Fire TV cold-start latency stays unaffected).
- [ ] Wire `startLiveStreamRuntime` inside `FireTvRuntime.startNetworking()` on the active CHUM lanes.
- [ ] Build `LiveCastView.tsx`:
  - Incoming offer prompt (*"\<PeerName\> wants to stream live video to this TV"* → **Accept** / **Decline** via D-pad).
  - Active fullscreen `<RTCView streamURL={streamUrl} objectFit="contain" />` with auto-hiding `LIVE` HUD pill.
  - Press `Back` on remote → sends `close`, releases `RTCView` surface and peer connection immediately, returns to gallery.

### 2.4 Sender live casting (`fotos.expo` + optional `fotos.browser`)
- [ ] Build `FotosLiveCastService.ts` wired to `Model.ts` and `FotosDirectTransports.prepareWebRTC()`.
- [ ] Add **"Cast live"** trigger on paired Fire TV rows in `fotos.expo` Devices UI (only enabled when Fire TV is connected, or auto-triggers CHUM reconnect).
- [ ] Provide sender controls: front/back camera switch, mic mute, connection quality/LAN-vs-WAN indicator, and **Stop casting**.
- [ ] Cleanly end the live session when the app backgrounds or the user navigates away.

---

## Risks & Mitigations

| Risk | Affected Phase | Mitigation |
|---|---|---|
| **iOS suspends LAN HTTP server when phone locks / backgrounds** | Phase 1A | Notify TV with `stream-revoke (backgrounded)` so UI shows a clear prompt instead of hanging; keep `fotos.expo` screen awake while actively serving a stream; support `fotos.headless` (`spark`/`schweiz`) as an always-on streaming source. |
| **Fire OS Android 9+ blocks cleartext HTTP** | Phase 1A | Scope cleartext exception strictly to RFC1918 LAN ranges during bring-up, then upgrade to ephemeral self-signed TLS pinned via `tlsPinSha256` carried over the authenticated CHUM lease (Step 1.6). |
| **iOS HEVC 10-bit / Dolby Vision `.mov` playback issues on Fire TV** | Phase 1 | Fire TV Stick 4K 2nd Gen supports H.264 & HEVC Main10 in hardware; for unsupported profiles/containers, expose `preferTranscode: 'h264'` fallback via `AVAssetExportSession` on iOS. |
| **`react-native-webrtc` APK size & cold-start cost on Fire TV** | Phase 2 | Build `armeabi-v7a` only (already done in `build-apk.mjs`); lazy-load `react-native-webrtc` (`deferWebRTCRegistration`) after gallery hydration so boot time does not regress. |
| **NAT / different Wi-Fi subnets / guest Wi-Fi client isolation** | Phase 1A & 2 | Phase 1B adds P2P range fallback over WebRTC/QuicVC; Phase 2 WebRTC automatically falls back to STUN/TURN when LAN host candidates cannot connect. |
| **Revoked share keeps playing** | Phase 1 & 2 | Sender revokes all active leases & drops sockets on `commitFotosShareScope` / `revokeFotosCollectionForPeer`; Fire TV tears down `VideoPlayer` synchronously on any `authorization` change. |

---

## Verification Plan

### Automated checks
1. **`fotos.core` (`vitest`):**
   - Video manifest closure omits raw video originals from `snapshotBlobs` while passing `hasValidFotosShareSnapshotClosure`.
   - `media-stream-protocol.test.ts`: lease minting, expiry, renewal, token verification, and revocation invalidation.
2. **`../one/packages/vger.core` (`vitest`):**
   - `LiveStreamPlan.test.ts`: `video/camera` and `media/av` table validation, offer/answer, consent enforcement, and disconnect teardown.
3. **`fotos.expo` (`vitest` + `tsc --noEmit`):**
   - `FotosMediaStreamService.test.ts`: authorized stream lease succeeds, unauthorized/revoked peer fails closed, iCloud-only returns `icloud-only`.
4. **`fotos.fire` (`node --test` + `pnpm typecheck` + `pnpm build:apk`):**
   - `media.ts` projects video entries with poster thumbnails and without requiring local video blobs.
   - `RuntimeController` tears down active video/live sessions synchronously on revocation.
   - Clean `armeabi-v7a` release APK build with both `expo-video` and `react-native-webrtc`.

### Real-device verification (iPhone/Android `fotos.expo` + Fire TV Stick 4K)
1. **Phase 1 — Library video streaming:**
   - Share a collection containing 1080p & 4K `.mov`/`.mp4` videos from `fotos.expo` to Fire TV.
   - Verify Fire TV receives poster thumbnails in seconds and `cacheStats.bytes` does not grow by video size.
   - Open a 2-minute video on Fire TV → verify playback starts within ~1–2 s, smooth 30/60 fps hardware decode, D-pad seek ±10 s works via HTTP `206` ranges, and Back releases the lease.
   - Uncheck the collection on the phone mid-playback → verify Fire TV stops playback immediately and removes the video tile.
   - Turn off Wi-Fi / close phone app → verify Fire TV displays the explicit offline message rather than spinning forever.
2. **Phase 2 — Live WebRTC casting:**
   - Tap **"Cast live"** to Fire TV from `fotos.expo` → verify incoming consent prompt on Fire TV → accept → verify low-latency audio + video playback in fullscreen `RTCView`.
   - Switch front/back camera and toggle mute on phone → verify TV updates seamlessly without dropping the session.
   - Press Back on Fire TV remote → verify phone exits casting state and Fire TV returns cleanly to the gallery with zero leaked memory or flash usage.
