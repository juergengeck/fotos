# Flow 04 — Fire TV QR Pairing and Collection Selection

Status: Implemented (`fotos.fire`, `fotos.expo`, `fotos.browser` Universal Links & handoff)
Last updated: 2026-12-01
Decision: [D-03 sharing revocation](../product/ui/decisions/D-03-sharing-revocation.md)

**Actors:** Fire TV recipient (`fotos.fire`), Fotos mobile sender (`fotos.expo`), and
the `fotos.one` web host (`fotos.browser`) for Universal Links and browser-to-app handoff.
**Preconditions:** The Fire TV runtime is ready and the phone has `fotos.expo` installed
(with an active account or ready to sign in).

This flow connects a Fire TV to a user's mobile Fotos app in one pass — from scanning
the TV's QR code to selecting which collections appear on the TV — while keeping pairing
and photo access strictly separate. Pairing authenticates the TV as a trusted peer and
grants zero library access until the user confirms collections in Fotos.

## Entry points on the phone

| Entry | Path into Fotos |
|---|---|
| Phone system camera scans TV QR code (iOS Universal Links / Android App Links) | `https://fotos.one/invites/invitePartner?invited=true#<json>` → `app/+native-intent.tsx` → `/pair-device` |
| Phone system camera opens web fallback (`fotos.browser`) | `/invites/invitePartner` → 308 `/app/invites/invitePartner` → **Open in fotos.one app** (`fotosone://invites/invitePartner?invited=true#<json>`) → `/pair-device` |
| In-app QR scanner (`Devices → Scan QR code`) | `FotosQrScannerModal` (`expo-camera`) → `/pair-device` |
| Manual link paste (`Devices → Paste invite`) | `parseFotosPairingInvitationUrl` → `/pair-device` |
| Re-opening an already-paired TV (`Devices → Paired TVs & Sharing Peers → Collections`) | `/pair-device?peerId=<id>&peerName=<name>` (skips pairing) |

## Steps

1. **Prepare TV identity and QR invitation (`fotos.fire`).**
   - `FireTvRuntime` initializes `CoreModule` with `initialProfileName: 'Fotos Fire TV'`
     (and upgrades legacy auto-generated `Fire-<32-hex>` profile names) so the phone
     receives a human-readable peer name during identity exchange.
   - Selecting **Pair a device** calls `connectionPlan.createPairingInvitation({mode: 'IoP'})`
     with `webUrl: 'https://fotos.one'`, producing
     `https://fotos.one/invites/invitePartner?invited=true#<encoded-json>`, and renders
     it via `PairingCode`.
2. **Scan and route to `/pair-device` (`fotos.browser` + `fotos.expo`).**
   - `https://fotos.one/.well-known/apple-app-site-association` advertises `applinks:fotos.one`
     for `26W8AC52QS.one.fotos` on `/invites/invitePartner*`, `/invites/inviteDevice*`, and
     `/app/invites/*`. `fotos.expo/app.json` configures the matching iOS associated domain
     and Android App Links intent filter.
   - If the link opens in a mobile browser instead of directly in the app, `fotos.browser`'s
     worker redirects `/invites/invitePartner` to `/app/invites/invitePartner` (preserving
     the `#fragment`), and `App.tsx` presents a one-tap **Open in fotos.one app** button
     targeting `fotosone://invites/invitePartner?invited=true#<fragment>`.
   - Inside `fotos.expo`, `app/+native-intent.tsx` intercepts incoming Universal Links,
     App Links, and `fotosone://` pairing URLs before Expo Router strips `#fragments` and
     rewrites them to `/pair-device?invitationUrl=<encoded>`.
   - `usePendingPairingInvitation` in `app/_layout.tsx` also captures initial and warm
     linking events so invitations opened before or during sign-in are retained until the
     runtime is authenticated, deduped by invitation token.
3. **Authenticate and identify the TV (`acceptFotosPairingInvitation`).**
   - `FotosPairingInvitation.ts` normalizes the scanned URL to canonical
     `https://fotos.one/invites/invitePartner?...#<json>` (or `inviteDevice` for IoM).
   - Before calling `connectionPlan.acceptPairingInvitation`, it subscribes to
     `connections.pairing.onPairingSuccess` for the invitation's token to capture the
     authenticated `remotePersonId` and profile `PersonName`.
   - After `acceptPairingInvitation` succeeds, it waits briefly for the newly paired TV
     to appear in `model.listTrustedFotosPeers()` so collection sharing is immediately
     authorized.
   - If ONE reports `isKeyMismatch`, pairing stops and `/pair-device` requires explicit
     user confirmation (**Trust New Key & Pair**, setting `skipLocalKeyCompare: true`)
     before retrying.
4. **Update the Fire TV pairing dialog (`RuntimeController`).**
   - `FireTvRuntime.subscribePairingSuccess` listens to incoming `onPairingSuccess`
     events. When the active invitation token completes, `RuntimeController` clears the
     QR code and sets `pairingConnected: true`.
   - `FireTvApp` replaces the QR code with *"Connected to Fotos — Select collections on
     your phone"* and auto-closes the modal as soon as shared photos arrive.
5. **Select collections on the phone (`app/pair-device.tsx`).**
   - For IoP pairings, `/pair-device` transitions immediately from pairing to
     **Select Collections** for the paired TV.
   - `model.listSharedFotosCollectionsForPeer` reads existing active
     `FotosShareCertificate` objects for `(owner, peerId, collectionId)` so already-shared
     collections start checked.
   - `buildSelectableFotosCollections` lists owned collections with cover thumbnails,
     deduplicated photo counts, and share readiness; empty or partially synced collections
     are shown disabled.
6. **Publish additions and revocations (`FotosMobileCollectionShare.ts`).**
   - Confirming computes the minimal diff (`computeCollectionShareDiff`):
     - Newly checked collections call `model.shareFotosCollection(collectionId, peerId)`
       → `grantFotosShareScopeToPerson` (active certificate, detached signature,
       retained `FotosShareCertificateChain` `IdAccess`, additive manifest `IdAccess`).
     - Unchecked previously shared collections call
       `model.revokeFotosCollectionForPeer(collectionId, peerId)` → reads current
       manifest `IdAccess.person`, removes only this peer, and commits via
       `commitFotosShareScope` (revoked certificate version + signed chain published
       before access replacement, preserving other direct recipients).
7. **Project on Fire TV (`fotos.fire`).**
   - CHUM delivers the certificate chains, signatures, manifests, entries, and media
     blobs; `FireTvRuntime.projectPhotos` verifies signatures and projects only active,
     verified scopes as in [Flow 02](02-receive-shared-scope.md).

## Security properties

- **Pairing never grants photo access.** Scanning the QR code authenticates the TV
  and creates a trusted contact, but no `FotosShareManifest` or `FotosShareCertificate`
  is written until the user confirms collections in `/pair-device`.
- **Key mismatch fails closed.** A changed TV key pauses pairing and requires an
  explicit user override while viewing the TV screen.
- **Scoped revocation preserves other peers.** Unchecking a collection for one TV reads
  the scope's current `IdAccess.person` set and revokes only that TV's certificate and
  access entry.
- **TV projection fails closed.** `FireTvRuntime` clears displayed photos synchronously
  on authorization arrivals and renders only verified `active` scopes.

## Runner coverage

- `fotos.fire/src/runtime/runtime.test.mjs`: active-token pairing completion clears the
  QR code, marks `pairingConnected`, ignores unrelated tokens, and resets on close;
  verified-scope projection and synchronous revocation clearing.
- `fotos.browser/browser-ui/src/lib/appUrls.test.ts` and `siteRouting.test.ts`:
  `/app/invites/invitePartner` routing, `fotosone://` handoff URL preservation of query
  and `#fragment`, and `/.well-known/apple-app-site-association` JSON serving.
- `fotos.expo/ios-ui/services/FotosPairingInvitation.test.ts`: parsing and normalizing
  `https://fotos.one/invites/...`, `/app/invites/...`, `fotosone://...`, and nested
  `invitationUrl` links; peer capture via `onPairingSuccess`; trusted-peer readiness
  wait; and `isKeyMismatch` propagation.
- `fotos.expo/ios-ui/services/FotosCollectionSelection.test.ts`: collection ordering,
  cover media resolution, share/revoke diffing, and deduplicated photo counts.
- `fotos.expo/ios-ui/services/FotosMobileCollectionShare.test.ts`: active certificate
  listing per peer, scoped grant publication, and single-peer revocation retaining
  other recipients.

## Gaps

- Android App Links verification (`/.well-known/assetlinks.json`) requires the Android
  release signing certificate SHA-256 fingerprint before `autoVerify` activates on
  Android without passing through the browser handoff modal.
- No automated cross-device E2E test yet drives a real `fotos.fire` APK + `fotos.expo`
  mobile build through camera scan → pairing → collection display.
- On Fire TV, fullscreen viewing and slideshow require a `preview` or `original` media
  variant blob (`canShowPhoto` in `fotos.fire/src/ui/navigation.ts`); mobile-indexed
  Apple Photos / MediaStore entries currently store a `thumbnail` blob and a local
  original locator, whereas share-inbox imports store an `original` blob. See the
  [Fire TV storage budget & previews plan](../plans/2026-12-01-fire-tv-storage-budget-and-previews.md).
