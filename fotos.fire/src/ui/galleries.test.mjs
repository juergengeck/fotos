import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_GALLERY_ID,
  FAVORITES_GALLERY_ID,
  buildGalleryCards,
  filterPhotosForGallery,
  formatActiveGalleryMeta,
  formatGalleryDateRange,
  photoBelongsToGallery,
} from './galleries.ts';

test('photoBelongsToGallery supports multi-collection membership, legacy single collectionId, all, and favorites', () => {
  const multi = {id: 'p1', name: 'Beach', favorite: true, collectionId: 'shared:c1', collectionIds: ['shared:c1', 'shared:c2']};
  const legacy = {id: 'p2', name: 'Mountain', collectionId: 'usb:v1:Alps'};
  assert.equal(photoBelongsToGallery(multi, ALL_GALLERY_ID), true);
  assert.equal(photoBelongsToGallery(multi, FAVORITES_GALLERY_ID), true);
  assert.equal(photoBelongsToGallery(legacy, FAVORITES_GALLERY_ID), false);
  assert.equal(photoBelongsToGallery(multi, 'shared:c1'), true);
  assert.equal(photoBelongsToGallery(multi, 'shared:c2'), true);
  assert.equal(photoBelongsToGallery(multi, 'shared:c3'), false);
  assert.equal(photoBelongsToGallery(legacy, 'usb:v1:Alps'), true);
  assert.deepEqual(filterPhotosForGallery([multi, legacy], 'shared:c2').map(p => p.id), ['p1']);
});

test('buildGalleryCards puts All Photos and Favorites first, labels senders when multiple peers share, and distinguishes USB volumes', () => {
  const photos = [
    {id: 'p1', name: 'Sunset', thumbnailUri: 'file:///p1.jpg', favorite: true, takenAt: '2026-08-10T10:00:00Z', collectionId: 'shared:a1', collectionIds: ['shared:a1']},
    {id: 'p2', name: 'Dinner', thumbnailUri: 'file:///p2.jpg', takenAt: '2026-07-05T10:00:00Z', collectionId: 'shared:b1', collectionIds: ['shared:b1']},
    {id: 'u1', name: 'Peak', thumbnailUri: 'file:///u1.jpg', takenAt: '2025-12-20T10:00:00Z', collectionId: 'usb:v1:Alps', collectionIds: ['usb:v1:Alps'], source: 'usb'},
  ];
  const collections = [
    {id: 'shared:a1', name: 'Summer 2026', source: 'shared', count: 1, coverUri: 'file:///p1.jpg', scopeKind: 'collection', issuerId: 'alice', issuerName: 'Alice', dateRangeStart: '2026-08-10T10:00:00Z', dateRangeEnd: '2026-08-10T10:00:00Z'},
    {id: 'shared:b1', name: 'Family', source: 'shared', count: 1, coverUri: 'file:///p2.jpg', scopeKind: 'gallery', issuerId: 'bob', issuerName: 'Bob', dateRangeStart: '2026-07-05T10:00:00Z', dateRangeEnd: '2026-07-05T10:00:00Z'},
    {id: 'usb:v1:Alps', name: 'Alps', source: 'usb', count: 1, coverUri: 'file:///u1.jpg', volumeLabel: 'SanDisk', dateRangeStart: '2025-12-20T10:00:00Z', dateRangeEnd: '2025-12-20T10:00:00Z'},
  ];

  const cards = buildGalleryCards(photos, collections);
  assert.deepEqual(cards.map(c => c.id), [ALL_GALLERY_ID, FAVORITES_GALLERY_ID, 'shared:a1', 'shared:b1', 'usb:v1:Alps']);
  assert.equal(cards[0].title, 'All Photos');
  assert.equal(cards[0].count, 3);
  assert.equal(cards[1].title, 'Favorites');
  assert.equal(cards[1].count, 1);
  // Multiple issuers -> sender name appears on badge cleanly without duplication in subtitle.
  assert.equal(cards[2].badge, 'Alice');
  assert.equal(cards[2].subtitle, 'Aug 2026');
  assert.equal(cards[3].badge, 'Bob');
  assert.equal(cards[3].subtitle, 'Jul 2026');
  assert.equal(cards[4].badge, 'USB');
  assert.equal(cards[4].subtitle, 'SanDisk · Dec 2025');
});

test('buildGalleryCards omits Favorites card when none exist and keeps single sender in subtitle', () => {
  const photos = [
    {id: 'p1', name: 'One', thumbnailUri: 'file:///p1.jpg', takenAt: '2026-06-01T00:00:00Z', collectionId: 'shared:a1', collectionIds: ['shared:a1']},
    {id: 'p2', name: 'Two', thumbnailUri: 'file:///p2.jpg', takenAt: '2026-07-01T00:00:00Z', collectionId: 'shared:a2', collectionIds: ['shared:a2']},
  ];
  const collections = [
    {id: 'shared:a1', name: 'June', source: 'shared', count: 1, scopeKind: 'collection', issuerId: 'alice', issuerName: 'Alice', dateRangeStart: '2026-06-01T00:00:00Z', dateRangeEnd: '2026-06-01T00:00:00Z'},
    {id: 'shared:a2', name: 'July', source: 'shared', count: 1, scopeKind: 'collection', issuerId: 'alice', issuerName: 'Alice', dateRangeStart: '2026-07-01T00:00:00Z', dateRangeEnd: '2026-07-01T00:00:00Z'},
  ];
  const cards = buildGalleryCards(photos, collections);
  assert.equal(cards.some(c => c.id === FAVORITES_GALLERY_ID), false);
  assert.equal(cards[1].badge, 'SHARED');
  assert.equal(cards[1].subtitle, 'From Alice · Jun 2026');
});

test('formatGalleryDateRange and formatActiveGalleryMeta format compact ranges', () => {
  assert.equal(formatGalleryDateRange('2026-07-01T00:00:00Z', '2026-07-28T00:00:00Z'), 'Jul 2026');
  assert.equal(formatGalleryDateRange('2026-06-01T00:00:00Z', '2026-08-15T00:00:00Z'), 'Jun – Aug 2026');
  assert.equal(formatGalleryDateRange('2024-12-01T00:00:00Z', '2026-01-15T00:00:00Z'), '2024 – 2026');
  assert.equal(
    formatActiveGalleryMeta(
      {id: 'usb:1:Trips', name: 'Trips', source: 'usb', count: 4, volumeLabel: 'Archive', dateRangeStart: '2026-05-01T00:00:00Z', dateRangeEnd: '2026-05-09T00:00:00Z'},
      [],
    ),
    'USB · Archive · May 2026',
  );
});
