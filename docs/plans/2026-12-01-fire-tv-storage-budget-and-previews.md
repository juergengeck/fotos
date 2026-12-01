# Fire TV Storage Budget, Previews, Favorites & LRU Plan

**Date:** 2026-12-01
**Status:** Proposed
**Related:** [Flow 04 — Fire TV QR pairing and collection selection](../flows/04-fire-tv-qr-collection-sharing.md), [Fotos media model](../fotos-media-model.md), [D-03 sharing revocation](../product/ui/decisions/D-03-sharing-revocation.md)

## Goal

Make Fire TV (`fotos.fire`) stay fast, crisp, and flash-safe on low-storage TV sticks (e.g., Fire TV Stick 4K 2nd Gen, `armeabi-v7a`, ~4 GB usable flash, 2 GB RAM) by storing:

1. **Thumbnails (`512px`)** for all shared photos (always available for instant D-pad browsing),
2. **Favorites (`entry.favorite === true`)** pinned in TV-HD (`1920px` `preview` variant) so favorite slideshows always work offline,
3. **Explicitly shared collections** filled in TV-HD (`1920px` `preview`) **up to the TV's storage capacity**, and
4. **LRU eviction** for any non-favorite HD previews once shared collections exceed TV capacity — without ever pushing multi-MB raw originals to the TV by default.

## Findings this plan acts on

Verified in the tree on 2026-12-01:

1. **`fotos.expo` currently has no `preview` variant for Apple Photos / MediaStore entries.**
   - `FotosMediaLibrarySync.ts` indexes mobile library assets with a `512px` `thumbnail` blob and an `original` variant carrying only a device-local locator (`phasset` / `media-store`), no `blob`.
   - `../one/packages/media.expo` clamps `thumbnailFile(id, maxEdge, allowNetworkAccess)` to `512px` on both iOS (`FotosPhotoKitLibrary.swift:309`) and Android (`MediaStoreLibrary.kt:269`).
   - Meanwhile, `fotos.fire/src/runtime/media.ts:87` only populates `mediaUri` from `role === 'preview'` or `role === 'original'`, and `fotos.fire/src/ui/navigation.ts:4` (`canShowPhoto`) refuses to open fullscreen/slideshow without `mediaUri`.
2. **`fotos.fire` `BlobMediaCache` grows without bound and never deletes evicted or revoked files.**
   - `fotos.fire/src/runtime/media.ts:27-47` writes every resolved blob to `Paths.cache/fotos.fire.media` and never tracks byte totals, access times, pins, or revocations.
   - `projectVerifiedPhotos` eagerly materializes both `thumbnailUri` and `mediaUri` for every shared photo on every projection pass.
3. **Share manifests currently pull every reachable blob in the entry closure.**
   - `fotos.core/src/share-publication.ts:279-292` calls `determineChildrenFromHash(entryHash)`, adding every `variant.blob` (including multi-MB `original` blobs from desktop or share-inbox imports) into `FotosShareManifest.snapshotBlobs`.
   - CHUM then imports every blob in `snapshotBlobs` into `fotos.fire.storage`. Evicting only `Paths.cache/fotos.fire.media` frees the decrypted duplicate, not the encrypted copy in ONE storage.
4. **Fire TV UI does not yet expose favorites or progressive thumbnails in fullscreen.**
   - `FirePhoto` (`fotos.fire/src/ui/types.ts`) omits `favorite` and `scopeId`.
   - `PhotoViewer` (`fotos.fire/src/ui/FireTvApp.tsx`) shows *"Photo unavailable"* instead of rendering `thumbnailUri` progressively when an HD preview is absent or over budget.

## Decisions

- **D1 — TV-HD means `1920px` JPEG `preview` (`role: 'preview'`), not raw originals.**
  - Add `FOTOS_PREVIEW_MAX_EDGE = 1920` (and bounded byte limit, e.g. `FOTOS_PREVIEW_MAX_BYTES = 2 * 1024 * 1024`) to `fotos.core`.
  - A `1920px` JPEG at ~0.85 quality is ~250–400 KB: 10–20× smaller than a 12–48 MP HEIC/JPEG original, safe to decode on 32-bit `armeabi-v7a`, and indistinguishable from originals on a 1080p/4K living-room TV.
  - Raw `original` blobs are only used as fallback if no `preview` variant exists and the original fits within the TV byte cap.
- **D2 — Four-tier storage priority ladder on Fire TV.**
  - Floors and caps are **dynamic**: they derive from device resources instead of fixed 512 MB constants, so a 4 GB stick stays flash-safe while a larger box with more headroom caches more HD previews. Implemented as `computeEffectiveBudget(freeDiskBytes, totalDiskBytes?)` in `fotos.fire/src/runtime/budget.ts`:
    - `reserve = max(512 MiB, 10% of totalDiskBytes when known)` — Fire OS headroom grows proportionally on roomy devices.
    - `max = min(2 GiB cap, max(512 MiB, 25% of freeDiskBytes, 10% of totalDiskBytes when known))` — the usable cap scales up with resources but never exceeds 2 GiB.
    - `budget = clamp(freeBytes - reserve, 64 MiB, max)` — the 64 MiB floor keeps thumbnail browsing alive when flash is nearly full; without a known total disk size the rules degrade to their fixed bases (reserve 512 MiB, max at least 512 MiB). Budget defaults (`maxTotalBytes`, `minFreeSystemBytes`, `thumbnailReserveBytes`) remain overridable for settings/debug caps later.
  - Priority order within the budget:
    1. **Tier 1 (`thumbnail`, pinned):** `512px` thumbnails for all active verified shares (up to a generous thumbnail reserve, e.g., 256 MB ≈ 5,000–8,000 photos; pruned only on revocation).
    2. **Tier 2 (`favorite`, pinned):** `preview` blobs for `entry.favorite === true` entries across active shares, newest first, up to the HD budget.
    3. **Tier 3 (`collection`, fill-to-capacity):** `preview` blobs for explicitly shared collections (`scope.kind === 'collection'`), newest first, filling remaining HD capacity automatically.
    4. **Tier 4 (`lru`, overflow):** Any remaining non-favorite `preview`s (when explicitly shared collections exceed capacity, or from broader gallery shares). Opening a photo fullscreen or advancing a slideshow touches its cache entry (promoting to MRU) and evicts the least-recently-used Tier 3/4 non-favorite preview if over budget.
- **D3 — Generate `1920px` `preview` variants lazily when sharing from `fotos.expo`, not during initial full-library indexing.**
  - Full-library auto-sync stays fast and lightweight (`512px` thumbnails only).
  - When the user shares a collection (or favorites) from `fotos.expo` (e.g., via `/pair-device` or `FotosCollectionShare`), `fotos.expo` generates and stores the missing `1920px` `preview` variants for that collection before publishing the `FotosShareManifest`.
  - Cached on the `FotosEntry.variants` set so re-sharing the same photo to another device or collection reuses the existing `preview` variant immediately.
- **D4 — Progressive fullscreen fallback on Fire TV.**
  - `PhotoViewer` renders `mediaUri` when cached; if `mediaUri` is absent (over budget or still syncing) and `thumbnailUri` exists, it renders `thumbnailUri` immediately with a subtle status pill (`PREVIEW · WAITING FOR HD` or `PREVIEW · TV STORAGE FULL`) instead of an error screen.
  - Slideshow includes `favorite` + cached HD items first; if only thumbnails are available, it falls back gracefully rather than showing an empty dead end.
- **D5 — Shared platform changes live in `../one/packages` per `AGENTS.md`.**
  - `previewFile(...)` belongs in `../one/packages/media.expo` (then re-packed into `fotos.expo/vendor`).
  - Selective CHUM BLOB admission / pruning for ONE storage belongs in `../one/packages/one.core` (Phase 5 below) — cleanly decoupled so Phases 1–4 ship full value immediately while Phase 5 closes the encrypted-store flash bound for massive shares.

---

## Architecture Overview

```
Phone (fotos.expo)                                Fire TV (fotos.fire)
──────────────────                                ────────────────────
1. User selects collections in /pair-device
   (shows est. TV size: ~350 KB / photo)
2. Ensure 1920px `preview` FotosMediaVariant
   via @refinio/media.expo `previewFile()`
   (reused across shares; originals stay local)
3. Publish FotosShareManifest (entry + thumb
   + preview; omit raw original when preview
   exists for TV-budgeted shares)
                       ─── CHUM sync ───▶         4. Project verified active scopes
                                                     with `favorite` + `scopeKind`
                                                  5. Priority Budget Planner:
                                                     T1: all thumbnails (512px)
                                                     T2: pinned favorites (1920px)
                                                     T3: explicit collections to cap
                                                     T4: overflow -> LRU on view
                                                  6. Prune evicted + revoked files
                                                     from BlobMediaCache (& ONE store)
                                                  7. FireTvApp: All / Favorites tabs,
                                                     touch(id) on open, progressive
                                                     thumbnail->HD fullscreen viewer
```

---

## File Structure

| Package / File | Action | Responsibility |
|---|---|---|
| `../one/packages/media.expo/src/index.ts` | modify | Export `previewFile(id, maxEdge, allowNetworkAccess)` |
| `../one/packages/media.expo/ios/MediaExpoModule.swift` & `FotosPhotoKitLibrary.swift` | modify | Native iOS PhotoKit JPEG preview export bounded up to `2048px` (quality 0.85), preserving `thumbnailFile` `512px` cap |
| `../one/packages/media.expo/android/.../MediaExpoModule.kt` & `MediaStoreLibrary.kt` | modify | Native Android MediaStore JPEG preview export bounded up to `2048px` (quality 0.85) |
| `fotos.core/src/fotos-file-system.ts` | modify | Export `FOTOS_PREVIEW_MAX_EDGE = 1920` and `FOTOS_PREVIEW_MAX_BYTES` |
| `fotos.core/src/share-publication.ts` | modify | Optional `variantPolicy` (`'all' \| 'display'`) so TV/display shares omit raw `original` blobs when a `preview` blob is present |
| `fotos.expo/ios-ui/services/FotosMediaLibrarySync.ts` | modify | `ensureCollectionPreviews(collectionId, onProgress?)` generating & storing `role: 'preview'` `FotosMediaVariant` for mobile library & share-inbox photos |
| `fotos.expo/ios-ui/services/FotosCollectionSelection.ts` | modify | Estimate TV storage per collection (~350 KB/photo) and total selected bytes |
| `fotos.expo/app/pair-device.tsx` | modify | Show estimated TV size per collection & selection summary; show preview-preparation progress during share |
| `fotos.fire/src/runtime/budget.ts` | create | Pure priority budget planner & LRU eviction algorithm (`planFireTvMediaBudget`, `FireTvCacheIndex`) |
| `fotos.fire/src/runtime/budget.test.mjs` | create | Exhaustive unit tests for capacity clamping, favorite pinning, explicit-collection fill-to-capacity, LRU eviction, MRU touch, and revocation pruning |
| `fotos.fire/src/runtime/media.ts` | modify | Upgrade `BlobMediaCache` to persisted byte-budgeted priority LRU with `touch()`, `reconcileAuthorized()`, and `getStats()`; update `projectVerifiedPhotos` to pass `favorite`, `scopeKind`, and respect budget tiers |
| `fotos.fire/src/runtime/RuntimeController.ts` & `FireTvRuntime.ts` | modify | Expose `touchPhoto(id)` and `cacheStats` in snapshot; prune revoked/unreferenced cache files on authorization arrival |
| `fotos.fire/src/ui/types.ts`, `navigation.ts`, `FireTvApp.tsx` | modify | Add `favorite` + `hasHdMedia` on `FirePhoto`, All / Favorites filter, progressive thumbnail→HD `PhotoViewer`, `onOpenPhoto` MRU touch, and compact cache budget readout |
| `docs/flows/04-fire-tv-qr-collection-sharing.md` | modify | Update flow doc once implemented (closing the preview gap) |

---

## Implementation Phases

### Phase 1 — Native `previewFile` in `../one/packages/media.expo` & constants in `fotos.core`

- [ ] **1.1 Add `FOTOS_PREVIEW_MAX_EDGE` to `fotos.core`**
  - Export `FOTOS_PREVIEW_MAX_EDGE = 1920` and `FOTOS_PREVIEW_MAX_BYTES = 2 * 1024 * 1024` from `fotos.core/src/fotos-file-system.ts` and `fotos.core/src/index.ts`.
  - Add unit test covering preview dimension validation (mirroring `readFotosThumbnailDimensions`).
- [ ] **1.2 Add `previewFile` to `../one/packages/media.expo`**
  - iOS (`FotosPhotoKitLibrary.swift` + `MediaExpoModule.swift`): add `previewFile(id: String, maxEdge: Int, allowNetworkAccess: Bool)` capping `maxEdge` at `2048`, requesting `PHImageManager` at `(edge, edge)` with `.highQualityFormat` / `.opportunistic` disabled (`deliveryMode = .highQualityFormat`), encoding JPEG at `0.85` quality into temp cache, returning file URI. Keep `thumbnailFile` unchanged at `512px`.
  - Android (`MediaStoreLibrary.kt` + `MediaExpoModule.kt`): add `previewFile(id: String, maxEdge: Int, allowNetworkAccess: Boolean)` capping `maxEdge` at `2048`, using `MediaStoreThumbnails.loadLocalFile` / subsampled `BitmapFactory` decode + `bounded(bitmap, edge)` + JPEG `85` compression (respecting EXIF orientation).
  - TypeScript (`../one/packages/media.expo/src/index.ts`): declare `previewFile(id: string, maxEdge: number, allowNetworkAccess: boolean): Promise<string | null>`.
  - Build `media.expo` and `fotos.core`, then refresh `fotos.expo` vendor tarballs (`pnpm vendor:pack --packages=@refinio/media.expo,@refinio/fotos.core`, install, `verify:vendor-install`).

### Phase 2 — Sender-side TV preview generation & size estimates in `fotos.expo`

- [ ] **2.1 Preview variant materialization (`FotosMediaLibrarySync.ts`)**
  - Add `ensureCollectionPreviewVariants(collectionId, onProgress?)`:
    - For each photo in the collection whose `FotosEntry` is an image (`mime.startsWith('image/')`):
      - Check `entry.variants` for an existing `FotosMediaVariant` with `role === 'preview'` and a present `blob`. If already present, skip.
      - Otherwise, resolve local asset ID from `localHashes` (or fall back to `original` variant if it's a small share-inbox JPEG ≤ `FOTOS_PREVIEW_MAX_BYTES`).
      - Call `native.previewFile(assetId, FOTOS_PREVIEW_MAX_EDGE, false)` (or `true` if user opted into iCloud download), verify JPEG dimensions/size, store blob via `storeArrayBufferAsBlob`, store `FotosMediaVariant` (`role: 'preview'`, `derivedFrom: originalVariantIdHash`), attach to `FotosEntry.variants`, and update the owned `FotosManifest` entry ref.
    - Clean up temporary preview files in `finally`.
  - Call `ensureCollectionPreviewVariants` inside `shareCollectionWithPeer` (before `shareFotosMobileCollection`) so sharing any collection automatically guarantees crisp TV-HD previews exist for its photos.
  - Add unit tests in `FotosMediaLibrarySync.test.ts`: generates preview once, skips on re-share, handles videos gracefully, and cleans up temp files on error.
- [ ] **2.2 Estimated TV storage in `/pair-device` (`FotosCollectionSelection.ts` & `pair-device.tsx`)**
  - Add `ESTIMATED_TV_PREVIEW_BYTES = 350 * 1024` (and `ESTIMATED_THUMBNAIL_BYTES = 45 * 1024`) to `FotosCollectionSelection.ts`.
  - Compute `estimatedBytes` per collection and total deduplicated `selectedEstimatedBytes` across selected collections.
  - Display formatted size next to photo count (e.g., `142 photos · ~50 MB`) and in the footer summary (`2 collections · 210 photos · ~74 MB on TV`), with a subtle note when selection exceeds 512 MB (*"Favorites and recent photos stay in HD; older photos browse via thumbnails"*).
  - Show live progress while preparing previews + sharing (`"Preparing HD previews (12/80)…"`).

### Phase 3 — Fire TV priority budget planner & bounded LRU cache (`fotos.fire`)

- [ ] **3.1 Pure budget & LRU planner (`fotos.fire/src/runtime/budget.ts`)**
  - Define `FireTvStorageBudget`:
    - `maxTotalBytes` (default `512 * 1024 * 1024`), `minFreeSystemBytes` (default `512 * 1024 * 1024`), `thumbnailReserveBytes` (default `192 * 1024 * 1024`).
    - `computeEffectiveBudget(freeDiskBytes, totalDiskBytes?)`: returns safe usable media cap via the dynamic D2 formula (`clamp(freeDiskBytes - dynamicReserve, 64 MiB, dynamicMax)`).
  - Define `FireTvCacheEntry`: `{ hash: string; name: string; bytes: number; tier: 'thumbnail' | 'favorite' | 'collection' | 'lru'; lastAccessedAt: number }`.
  - Implement `planFireTvMaterialization(candidates, existingIndex, budget)`:
    - Inputs: verified entries with `{ entryId, contentHash, favorite, scopeKind, takenAt, thumbBlob, previewBlob, originalBlob }`.
    - Ordering:
      1. Admit all `thumbBlob`s up to `thumbnailReserveBytes` (Tier 1).
      2. Admit HD blobs (`previewBlob`, or `originalBlob` if `byteSize <= 4 MiB` and no preview) for `favorite === true`, newest/most-recently-touched first (Tier 2).
      3. Admit HD blobs for `scopeKind === 'collection'` non-favorites, most-recently-touched then newest `takenAt` first, **until remaining budget is full** (Tier 3).
      4. Admit any other scope HD blobs by `lastAccessedAt` / `takenAt` if room remains (Tier 4).
    - Compute exact `toKeep`, `toMaterialize`, and `toEvict` sets:
      - Revoked / unreferenced hashes are always in `toEvict` immediately.
      - Eviction never drops Tier 1 thumbnails or Tier 2 favorites to make room for Tier 3/4.
      - When `touch(hash)` promotes a photo over budget, evicts lowest-priority oldest-`lastAccessedAt` entries until `usedBytes <= budget`.
  - Add thorough unit tests in `fotos.fire/src/runtime/budget.test.mjs`.
- [ ] **3.2 Upgrade `BlobMediaCache` & `projectVerifiedPhotos` (`fotos.fire/src/runtime/media.ts`)**
  - Persist `cache-index.json` inside `Paths.cache/fotos.fire.media` and reconcile against directory contents on startup (deleting stale/orphan files).
  - Update `BlobMediaCache` storage adapter with `delete(name)`, `list()`, `size(name)`, and `freeSpaceBytes()`.
  - Apply `planFireTvMaterialization` during `projectVerifiedPhotos`:
    - Materialize thumbnails and budgeted HD previews.
    - Delete evicted and revoked cache files immediately.
    - Expose `touch(photoId)` on `FireTvBackend` / `RuntimeController` so opening a photo fullscreen promotes it to MRU, triggers immediate on-demand materialization if its blob is in ONE storage, and updates the UI snapshot.
  - Keep existing `runtime.test.mjs` passing and add tests for LRU eviction, favorite pinning, MRU touch, and revoked file deletion.

### Phase 4 — Fire TV UI: Favorites filter, progressive viewer & storage readout (`fotos.fire`)

- [ ] **4.1 Extend `FirePhoto` & `navigation.ts`**
  - Add `favorite?: boolean` and `hdCached?: boolean` to `FirePhoto`.
  - Allow `PhotoViewer` to open any image photo with `mediaUri || thumbnailUri` while keeping `hasHdMedia(photo)` (`Boolean(photo.mediaUri)`) distinct so the viewer knows whether it is displaying HD or a progressive thumbnail fallback.
  - Keep slideshow preferring HD photos when available, with graceful fallback to thumbnails if no HD previews have arrived yet.
- [ ] **4.2 Update `FireTvApp.tsx`**
  - Add D-pad focusable filter buttons (`All` / `Favorites` when `favorites.length > 0`) next to `Play slideshow`.
  - Show a subtle star badge on favorite tiles in the grid.
  - On `openPhoto(id)` and slideshow step, call `onTouchPhoto(id)` so the LRU promotes the viewed photo immediately.
  - In `PhotoViewer`: render `mediaUri` when present, or `thumbnailUri` immediately behind a subtle `LOADING HD…` / `PREVIEW` pill so browsing never hits a dead *"Photo unavailable"* screen while previews stream or when over budget.
  - Show compact cache status in the TV footer (e.g., `Fotos Fire TV · 184 MB / 512 MB`).

### Phase 5 — Bound ONE encrypted store (`fotos.fire.storage`) for multi-thousand-photo shares

> **Why separate Phase 5:** Phases 1–4 immediately fix Apple Photos → Fire TV fullscreen playback, shrink per-photo transfer size 10–20× (~300 KB previews instead of multi-MB originals), cap `BlobMediaCache`, and delete revoked cache files. However, if a user explicitly shares a 5,000-photo collection (~1.5 GB of previews) to a 4 GB stick, CHUM will still attempt to import all `snapshotBlobs` into `fotos.fire.storage` unless ONE storage itself enforces the TV budget.

- [ ] **5.1 Display-only share closure option (`fotos.core/src/share-publication.ts`)**
  - When building `FotosShareManifest` for a scope, support omitting raw `original` blobs from `snapshotBlobs` when a `preview` variant exists for the same entry (keeping `original` variant metadata + locator intact, and retaining `original` blobs for desktop/Filer full-fidelity shares).
  - Verify `fotos.core/src/sync-rules.ts` `hasValidFotosShareSnapshotClosure` remains strictly satisfied.
- [ ] **5.2 Receiver-side CHUM BLOB budget & pruning (`../one/packages/one.core` + `fotos.fire`)**
  - Add a Fire TV blob admission / pruning policy wired to the same `FireTvStorageBudget`:
    - Always admit `FotosEntry`, `FotosShareManifest`, `FotosShareCertificate*`, `FotosMediaVariant`, and `thumbnail` blobs (`entry.thumb` / `role === 'thumbnail'`).
    - Admit `preview` blobs up to the TV flash budget (prioritizing favorites and explicitly shared collections), deferring overflow blobs until requested by `touchPhoto(id)`.
    - Reclaim revoked and LRU-evicted `preview` blobs from `fotos.fire.storage` once unreferenced by any active pinned tier.
  - Coordinate this change in `../one/packages` following `../one/AGENTS.md` and refresh the `fotos.expo` / `fotos.fire` vendor generation together.

---

## Verification Plan

1. **Unit tests:**
   - `fotos.core`: preview constants, validation, and display-closure tests (`vitest`).
   - `fotos.expo`: `FotosMediaLibrarySync.test.ts` (preview generation, dedupe, cleanup) and `FotosCollectionSelection.test.ts` (TV size estimates).
   - `fotos.fire`: `budget.test.mjs` (budget clamping, favorite pinning, explicit-collection fill-to-capacity, LRU eviction, MRU touch, revocation cleanup), `runtime.test.mjs`, and `navigation.test.mjs`.
2. **Typechecks:**
   - `pnpm typecheck` in `fotos.core`, `fotos.expo`, and `fotos.fire`.
3. **Device verification (iOS/Android + Fire TV Stick 4K):**
   - Scan Fire TV QR code → select a 50-photo Apple Photos collection containing favorites → verify previews generate on phone, sync over CHUM, and open crisp fullscreen & slideshow on Fire TV.
   - Select a large collection exceeding a lowered test budget (e.g., 16 MB debug cap) → verify all thumbnails browse smoothly, favorites stay pinned in HD offline, overflow opens progressively and rotates through LRU without exceeding the cap, and unchecking a collection deletes its cached files from the TV.
