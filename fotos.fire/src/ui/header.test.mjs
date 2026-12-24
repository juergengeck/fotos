import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFireTvHeaderItems,
  computeFireTvHeaderScrollOffset,
  computeFireTvHeaderTitleMaxWidth,
} from './header.ts';

const baseState = {
  status: 'ready',
  booting: false,
  syncActive: false,
  photosCount: 21,
  playableCount: 21,
  peersCount: 1,
  showGalleriesHome: true,
  galleryFavoritesCount: 0,
  isFavoritesGallery: false,
  hasVoice: true,
  showRescanUsb: false,
};

test('with photos during init, primary actions stay left and Pair device moves furthest right', () => {
  const items = buildFireTvHeaderItems({
    ...baseState,
    status: 'starting',
    booting: true,
  });

  assert.deepEqual(
    items.map(item => item.id),
    ['slideshow', 'talk', 'peer-status', 'activity-status', 'pair'],
  );
  // Slideshow works immediately on cached boot photos while network actions wait for ready.
  assert.equal(items[0].focusable, true);
  assert.equal(items.find(item => item.id === 'activity-status')?.focusable, false);
  assert.equal(items.find(item => item.id === 'pair')?.focusable, false);
});

test('inside a gallery with favorites and USB, filters stay next to Slideshow and utility/setup stay right', () => {
  const items = buildFireTvHeaderItems({
    ...baseState,
    showGalleriesHome: false,
    galleryFavoritesCount: 4,
    syncActive: true,
    showRescanUsb: true,
  });

  assert.deepEqual(
    items.map(item => item.id),
    [
      'slideshow',
      'filter-all',
      'filter-favorites',
      'talk',
      'peer-status',
      'activity-status',
      'rescan-usb',
      'pair',
    ],
  );
  assert.equal(items.at(-1)?.id, 'pair');
  assert.equal(items.find(item => item.id === 'pair')?.focusable, true);
});

test('error state with photos elevates Reconnect to leftmost slot', () => {
  const items = buildFireTvHeaderItems({
    ...baseState,
    status: 'error',
  });

  assert.equal(items[0].id, 'reconnect');
  assert.equal(items[0].focusable, true);
  assert.equal(items.some(item => item.id === 'slideshow'), false);
  assert.equal(items.at(-1)?.id, 'pair');
});

test('paired empty state puts peer sync pill first and keeps Pair device furthest right', () => {
  const items = buildFireTvHeaderItems({
    ...baseState,
    photosCount: 0,
    playableCount: 0,
    syncActive: true,
  });

  assert.deepEqual(
    items.map(item => item.id),
    ['peer-status', 'activity-status', 'talk', 'pair'],
  );
});

test('unpaired empty state elevates Pair a device to leftmost onboarding slot', () => {
  const items = buildFireTvHeaderItems({
    ...baseState,
    photosCount: 0,
    playableCount: 0,
    peersCount: 0,
  });

  assert.deepEqual(
    items.map(item => item.id),
    ['pair', 'talk'],
  );
});

test('title maxWidth protects title legibility while reserving room for the scrollable action bar', () => {
  const home1080 = computeFireTvHeaderTitleMaxWidth({
    usableWidth: 864,
    hasBackButton: false,
    hasPhotos: true,
    scale: 1,
  });
  const gallery1080 = computeFireTvHeaderTitleMaxWidth({
    usableWidth: 864,
    hasBackButton: true,
    hasPhotos: true,
    scale: 1,
  });
  const home720 = computeFireTvHeaderTitleMaxWidth({
    usableWidth: 576,
    hasBackButton: false,
    hasPhotos: true,
    scale: 640 / 960,
  });

  assert.ok(home1080 >= 220 && home1080 <= 260, `unexpected 1080p home title maxWidth: ${home1080}`);
  assert.ok(864 - home1080 >= 580, 'action strip should retain generous horizontal width');
  assert.ok(gallery1080 >= 200 && gallery1080 <= 240, `unexpected 1080p gallery title maxWidth: ${gallery1080}`);
  assert.ok(home720 >= 140 && home720 < 200, `unexpected 720p home title maxWidth: ${home720}`);
});

test('computeFireTvHeaderScrollOffset keeps overflowing buttons navigable in both directions', () => {
  // No overflow: always stays at 0.
  assert.equal(
    computeFireTvHeaderScrollOffset({
      itemX: 400,
      itemWidth: 100,
      currentOffset: 0,
      viewportWidth: 600,
      contentWidth: 550,
      edgePadding: 20,
    }),
    0,
  );

  // Focusing Pair device scrolled off to the right reveals it cleanly at maxOffset.
  assert.equal(
    computeFireTvHeaderScrollOffset({
      itemX: 740,
      itemWidth: 110,
      currentOffset: 0,
      viewportWidth: 600,
      contentWidth: 860,
      edgePadding: 20,
      isLast: true,
    }),
    260,
  );

  // Focusing a mid-strip button off to the right scrolls it in with right edge padding.
  assert.equal(
    computeFireTvHeaderScrollOffset({
      itemX: 540,
      itemWidth: 120,
      currentOffset: 0,
      viewportWidth: 600,
      contentWidth: 860,
      edgePadding: 20,
    }),
    80,
  );

  // Focusing an earlier button off to the left scrolls back left with left edge padding.
  assert.equal(
    computeFireTvHeaderScrollOffset({
      itemX: 120,
      itemWidth: 90,
      currentOffset: 240,
      viewportWidth: 600,
      contentWidth: 860,
      edgePadding: 20,
    }),
    100,
  );

  // Focusing the first button snaps cleanly back to 0.
  assert.equal(
    computeFireTvHeaderScrollOffset({
      itemX: 6,
      itemWidth: 104,
      currentOffset: 200,
      viewportWidth: 600,
      contentWidth: 860,
      edgePadding: 20,
      isFirst: true,
    }),
    0,
  );
});
