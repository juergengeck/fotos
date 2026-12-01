# Fotos Expo runtime

Fotos uses Expo SDK 57, React Native 0.86, React 19.2, and TypeScript 6.

Use `corepack pnpm@9.15.0` for this standalone Expo install. pnpm 10 resolves
unpublished internal peers differently from the ONE workspace's pinned version.

`corepack pnpm@9.15.0 run vendor:setup` packs the source packages listed in
`.vendorrc.json` into this application's own `vendor/`, then installs the complete graph. Tarball filenames include their content digest
so pnpm cannot silently reuse metadata from a different local build at the same
version.
Build the listed owning packages in `../../one` before packing; `vendor:pack`
does not build shared packages. `transitivePackages` contains internal package
metadata dependencies that are packed without adding new app roots.
To refresh a package at a time, use `pnpm vendor:pack --packages=@refinio/media.expo`,
then install and run `pnpm verify:vendor-install`. The `start`, `ios`, and
`android` scripts verify the local archives and installed files before launch.

The native device UI still uses the ONE workspace source. `fotos.core`,
provenance, and the other ONE runtime packages use one coordinated set of
owner-built archives. Keep the archive cache local to this app and build the
runtime packages from the same platform generation.

Fotos initializes identity, settings/secrets/devices, signed Assembly publication,
personal trust, connections/discovery and instances. Chat protocol plans remain
required by connection pairing and group sync. The app does not initialize AI,
LLM, memory, IMAP or BLE features.

Checks:

```sh
corepack pnpm@9.15.0 typecheck
corepack pnpm@9.15.0 test
corepack pnpm@9.15.0 test:auth
corepack pnpm@9.15.0 exec expo export --platform ios --output-dir /tmp/fotos-expo-export
```

Native dependency changes (including `expo-camera` and the `applinks:fotos.one`
associated-domain / App Links config) require a fresh Expo prebuild and CocoaPods
install before an Xcode or Android native build. An existing Pods directory can still
contain removed inference packages.

## Pairing and TV collection selection

Fotos accepts Fire TV and peer pairing invitations (`https://fotos.one/invites/...`,
`https://fotos.one/app/invites/...`, and `fotosone://invites/...`) through:

- Phone system camera via iOS Universal Links (`applinks:fotos.one`), Android App Links,
  or the `fotos.one` web handoff button (`fotosone://...`).
- The in-app QR scanner (`Devices → Scan QR code`, powered by `expo-camera`).
- Manual paste (`Devices → Paste invite`).

`app/+native-intent.tsx` preserves the invitation `#fragment` and routes cold and
warm links through Expo Router to `app/pair-device.tsx`. The root layout leaves
pairing-link navigation to the router so one scan starts one pairing screen. After IoP pairing completes, `/pair-device` immediately opens
multi-select collection sharing for the paired TV, showing active shares and supporting
both sharing and per-peer revocation. Paired TVs remain accessible under
`Devices → Paired TVs & Sharing Peers` to adjust collections later. See
[Flow 04](../docs/flows/04-fire-tv-qr-collection-sharing.md).

The shared `@refinio/media.expo` package provides intake from Apple Photos and
Android MediaStore. Native code reads and hashes originals and supplies bounded
JPEG previews. Gallery sync ingests metadata and bounded previews into ONE and keeps a
device-local locator for original access. The library screen offers a separate
download action for iCloud-only assets on iOS.

Fotos registers authenticated QUICVC, outgoing WebSocket, and WebRTC data
channels on iOS and Android. Local discovery advertises the Fotos UDP listener
on port 49498 when discovery is enabled. WebRTC uses the commserver for
signaling, and the existing relay remains available for peer sync.

Imported user albums store content hashes of synced members. Full Photos access
allows membership reconciliation. Limited access preserves members and albums
outside the visible selection.
