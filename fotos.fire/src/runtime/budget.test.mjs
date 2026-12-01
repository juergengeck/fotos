import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const compiled = await build({
  stdin: {contents: "export * from './budget';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
});
const budget = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`);
const {computeEffectiveBudget, computeDynamicReserveBytes, computeDynamicMaxBytes,
  planFireTvMaterialization, planFireTvMediaBudget, FireTvCacheIndex, fireTvBlobCacheName,
  DEFAULT_FIRE_TV_STORAGE_BUDGET, FIRE_TV_MIN_BUDGET_BYTES,
  FIRE_TV_BASE_RESERVE_BYTES, FIRE_TV_BASE_MAX_BYTES, FIRE_TV_MAX_BUDGET_CAP_BYTES,
  FIRE_TV_THUMBNAIL_RESERVE_BYTES, FIRE_TV_ORIGINAL_FALLBACK_MAX_BYTES} = budget;

const MiB = 1024 * 1024;
const hash = letter => letter.repeat(64);
const thumb = (letter, bytes = 45 * 1024) => ({hash: hash(letter), mime: 'image/jpeg', bytes});
const preview = (letter, bytes = 350 * 1024) => ({hash: hash(letter), mime: 'image/jpeg', bytes});
const candidate = (id, overrides = {}) => ({entryId: id, contentHash: hash('c'),
  favorite: false, scopeKind: 'gallery', takenAt: '2026-01-01T00:00:00Z', ...overrides});

test('fixed-device budget clamps free minus reserve into the 64MiB..512MiB band', () => {
  assert.equal(computeEffectiveBudget(1024 * MiB), 512 * MiB);
  assert.equal(computeEffectiveBudget(600 * MiB), 88 * MiB);
  assert.equal(computeEffectiveBudget(512 * MiB), FIRE_TV_MIN_BUDGET_BYTES);
  assert.equal(computeEffectiveBudget(100 * MiB), FIRE_TV_MIN_BUDGET_BYTES);
  assert.equal(computeEffectiveBudget(0), FIRE_TV_MIN_BUDGET_BYTES);
});

test('dynamic reserve is the larger of the 512MiB base and 10% of total flash', () => {
  assert.equal(computeDynamicReserveBytes(undefined), FIRE_TV_BASE_RESERVE_BYTES);
  assert.equal(computeDynamicReserveBytes(4 * 1024 * MiB), FIRE_TV_BASE_RESERVE_BYTES);
  assert.equal(computeDynamicReserveBytes(8 * 1024 * MiB), Math.floor(8 * 1024 * MiB * 0.1));
  assert.equal(computeDynamicReserveBytes(32 * 1024 * MiB), Math.floor(32 * 1024 * MiB * 0.1));
});

test('dynamic max scales with resources but never exceeds the 2GiB cap', () => {
  assert.equal(computeDynamicMaxBytes(1024 * MiB), FIRE_TV_BASE_MAX_BYTES);
  assert.equal(computeDynamicMaxBytes(4 * 1024 * MiB), 1024 * MiB);
  assert.equal(computeDynamicMaxBytes(100 * 1024 * MiB), FIRE_TV_MAX_BUDGET_CAP_BYTES);
  const withTotal = computeDynamicMaxBytes(100 * MiB, 32 * 1024 * MiB);
  assert.equal(withTotal, FIRE_TV_MAX_BUDGET_CAP_BYTES);
  assert.equal(computeDynamicMaxBytes(100 * MiB, 8 * 1024 * MiB), Math.floor(8 * 1024 * MiB * 0.1));
});

test('effective budget grows on resource-rich devices and keeps the floor', () => {
  // free 3GiB, total 4GiB: reserve 512MiB, max(512MiB, 768MiB, 410MiB) = 768MiB,
  // free - reserve = 2560MiB clamps down to the 768MiB dynamic max.
  const roomy = computeEffectiveBudget(3 * 1024 * MiB, 4 * 1024 * MiB);
  assert.equal(roomy, 768 * MiB);
  assert.ok(roomy > 512 * MiB);
  assert.ok(roomy <= FIRE_TV_MAX_BUDGET_CAP_BYTES);
  assert.equal(computeEffectiveBudget(NaN), FIRE_TV_MIN_BUDGET_BYTES);
  assert.equal(computeEffectiveBudget(-50), FIRE_TV_MIN_BUDGET_BYTES);
});

test('thumbnails admit first up to the reserve and never lose to HD overflow', () => {
  const many = Array.from({length: 10}, (_, index) => candidate(`t${index}`,
    {thumb: {hash: `${index.toString(16).padStart(64, '0')}`, mime: 'image/jpeg', bytes: 45 * 1024},
      preview: preview('f'), scopeKind: 'gallery'}));
  const hdHog = candidate('hog', {preview: {hash: hash('e'), mime: 'image/jpeg', bytes: 512 * MiB}});
  const plan = planFireTvMaterialization([...many, hdHog], [], 512 * MiB, {now: 1});
  const keptThumbs = plan.toKeep.filter(entry => entry.tier === 'thumbnail');
  assert.equal(keptThumbs.length, 10);
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('e')), false);
  assert.equal(plan.usedBytes <= 512 * MiB, true);
});

test('favorites pin newest-first and survive collection pressure', () => {
  const oldFav = candidate('old', {favorite: true, takenAt: '2025-01-01T00:00:00Z', preview: preview('1', 200 * MiB)});
  const newFav = candidate('new', {favorite: true, takenAt: '2026-06-01T00:00:00Z', preview: preview('2', 200 * MiB)});
  const collection = candidate('coll', {scopeKind: 'collection', takenAt: '2026-12-01T00:00:00Z', preview: preview('3', 200 * MiB)});
  const plan = planFireTvMaterialization([oldFav, newFav, collection], [], 250 * MiB, {now: 1});
  assert.deepEqual(plan.toKeep.filter(entry => entry.tier !== 'thumbnail').map(entry => entry.hash),
    [hash('2')]);
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('3')), false);
  assert.equal(plan.usedBytes, 200 * MiB);
  assert.equal(plan.overBudget, true);
});

test('explicit collections fill remaining capacity after favorites, oldest loses', () => {
  const fav = candidate('fav', {favorite: true, takenAt: '2026-01-01T00:00:00Z', preview: preview('1', 100 * MiB)});
  const first = candidate('first', {scopeKind: 'collection', takenAt: '2026-01-01T00:00:00Z', preview: preview('2', 100 * MiB)});
  const latest = candidate('latest', {scopeKind: 'collection', takenAt: '2026-12-01T00:00:00Z', preview: preview('3', 100 * MiB)});
  const other = candidate('other', {scopeKind: 'collection', takenAt: '2026-06-01T00:00:00Z', preview: preview('4', 100 * MiB)});
  const plan = planFireTvMaterialization([first, other, latest, fav], [], 250 * MiB, {now: 1});
  const keptHd = plan.toKeep.filter(entry => entry.tier !== 'thumbnail').map(entry => entry.hash);
  assert.deepEqual(keptHd, [hash('1'), hash('3')]);
});

test('touch promotion admits an overflow photo and evicts the stalest LRU entry', () => {
  const seen = candidate('seen', {scopeKind: 'gallery', takenAt: '2026-01-01T00:00:00Z',
    lastAccessedAt: 100, preview: preview('1', 100 * MiB)});
  const stale = candidate('stale', {scopeKind: 'gallery', takenAt: '2026-12-01T00:00:00Z',
    lastAccessedAt: 50, preview: preview('2', 100 * MiB)});
  const fresh = candidate('fresh', {scopeKind: 'gallery', takenAt: '2026-01-01T00:00:00Z',
    preview: preview('3', 100 * MiB)});
  const before = planFireTvMaterialization([seen, stale, fresh], [], 200 * MiB, {now: 200});
  assert.deepEqual(before.toKeep.map(entry => entry.hash), [hash('1'), hash('2')]);
  const touched = candidate('fresh', {scopeKind: 'gallery', takenAt: '2026-01-01T00:00:00Z',
    lastAccessedAt: 300, preview: preview('3', 100 * MiB)});
  const index = new FireTvCacheIndex(before.toKeep);
  const after = planFireTvMaterialization([seen, stale, touched], index, 200 * MiB, {now: 300});
  assert.deepEqual(after.toKeep.map(entry => entry.hash).sort(), [hash('1'), hash('3')]);
  assert.deepEqual(after.toEvict.map(entry => entry.hash), [hash('2')]);
  assert.deepEqual(after.toMaterialize.map(entry => entry.hash), [hash('3')]);
});

test('revoked and unreferenced hashes always evict, even pinned tiers report materialization', () => {
  const existing = new FireTvCacheIndex([
    {hash: hash('9'), name: fireTvBlobCacheName(hash('9'), 'image/jpeg'), mime: 'image/jpeg',
      bytes: 100 * MiB, tier: 'favorite', lastAccessedAt: 1},
    {hash: hash('8'), name: fireTvBlobCacheName(hash('8'), 'image/jpeg'), mime: 'image/jpeg',
      bytes: 50 * MiB, tier: 'thumbnail', lastAccessedAt: 1},
  ]);
  const plan = planFireTvMaterialization([], existing, 512 * MiB, {now: 1});
  assert.equal(plan.toKeep.length, 0);
  assert.equal(plan.toEvict.length, 2);
  assert.equal(plan.usedBytes, 0);
});

test('small originals backstop missing previews; large originals never ship to TV', () => {
  const small = candidate('small', {original: {hash: hash('1'), mime: 'image/jpeg', bytes: 3 * MiB}});
  const large = candidate('large', {original: {hash: hash('2'), mime: 'image/jpeg', bytes: 12 * MiB}});
  const exact = candidate('exact', {
    original: {hash: hash('3'), mime: 'image/jpeg', bytes: FIRE_TV_ORIGINAL_FALLBACK_MAX_BYTES}});
  const plan = planFireTvMaterialization([small, large, exact], [], 512 * MiB, {now: 1});
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('1')), true);
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('2')), false);
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('3')), true);
  assert.equal(plan.toKeep.find(entry => entry.hash === hash('1'))?.tier, 'lru');
});

test('preview wins over original and shared blobs dedupe to the highest tier', () => {
  const shared = {hash: hash('1'), mime: 'image/jpeg', bytes: 100 * MiB};
  const plain = candidate('plain', {scopeKind: 'gallery', preview: shared});
  const fav = candidate('fav', {favorite: true, preview: shared, original: {hash: hash('2'), mime: 'image/jpeg', bytes: MiB}});
  const plan = planFireTvMaterialization([plain, fav], [], 512 * MiB, {now: 1});
  const kept = plan.toKeep.filter(entry => entry.hash === hash('1'));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].tier, 'favorite');
  assert.equal(plan.toKeep.some(entry => entry.hash === hash('2')), false);
});

test('cache index touch, serialization round-trip, and invalid payloads', () => {
  const index = new FireTvCacheIndex();
  assert.equal(index.touch(fireTvBlobCacheName(hash('a'), 'image/jpeg'), 5), false);
  index.set({hash: hash('a'), name: fireTvBlobCacheName(hash('a'), 'image/jpeg'), mime: 'image/jpeg',
    bytes: 10, tier: 'lru', lastAccessedAt: 1});
  assert.equal(index.touchHash(hash('a'), 9), 1);
  assert.equal(index.get(index.names()[0])?.lastAccessedAt, 9);
  assert.equal(index.usedBytes(), 10);
  const restored = FireTvCacheIndex.deserialize(index.serialize());
  assert.deepEqual(restored.values(), index.values());
  assert.throws(() => FireTvCacheIndex.deserialize('{}'), /Invalid Fire TV cache index/);
  assert.throws(() => FireTvCacheIndex.deserialize(JSON.stringify([{hash: 'x'}])), /Invalid Fire TV cache index entry/);
  assert.throws(() => fireTvBlobCacheName('../outside', 'image/jpeg'), /Invalid/);
});

test('media-budget entry derives the dynamic cap from device resources', () => {
  const items = [candidate('one', {favorite: true, preview: preview('1', 100 * MiB)})];
  const cramped = planFireTvMediaBudget(items, [], {freeDiskBytes: 600 * MiB});
  assert.equal(cramped.budgetBytes, 88 * MiB);
  assert.equal(cramped.overBudget, true);
  assert.equal(cramped.toKeep.length, 0);
  const roomy = planFireTvMediaBudget(items, [], {freeDiskBytes: 6 * 1024 * MiB, totalDiskBytes: 32 * 1024 * MiB});
  assert.ok(roomy.budgetBytes > 512 * MiB);
  assert.equal(roomy.overBudget, false);
  assert.equal(roomy.toKeep.length, 1);
  assert.equal(roomy.toMaterialize.length, 1);
});

test('budget honors caller overrides for reserve, max, and thumbnail share', () => {
  assert.equal(computeEffectiveBudget(1024 * MiB, undefined,
    {...DEFAULT_FIRE_TV_STORAGE_BUDGET, minFreeSystemBytes: 256 * MiB}), 512 * MiB);
  // free 530MiB minus the 512MiB reserve is 18MiB, which clamps up to the
  // 64MiB floor; the 5MiB thumbnail-reserve override still caps first-pass
  // admission, so only six of seven 10MiB thumbnails fit the spare room.
  const thumbs = Array.from({length: 7}, (_, index) => candidate(`t${index}`,
    {thumb: {hash: `${index.toString(16).padStart(64, '0')}`, mime: 'image/jpeg', bytes: 10 * MiB}}));
  const tight = planFireTvMediaBudget(thumbs, [],
    {freeDiskBytes: 530 * MiB, budget: {thumbnailReserveBytes: 5 * MiB}});
  assert.equal(tight.budgetBytes, 64 * MiB);
  assert.equal(tight.toKeep.length, 6);
  assert.ok(tight.toKeep.every(entry => entry.tier === 'thumbnail'));
  assert.equal(tight.overBudget, true);
});
