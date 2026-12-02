import assert from 'node:assert/strict';
import test from 'node:test';
import {adjacentPhotoId, canShowPhoto, hasHdMedia, resolveTvRemoteAction} from './navigation.ts';

const photos = [
  {id: 'a', name: 'First', mediaUri: 'file:///first.jpg', mimeType: 'image/jpeg'},
  {id: 'v', name: 'Movie', mediaUri: 'file:///movie.mp4', mimeType: 'video/mp4'},
  {id: 'p', name: 'Preview only', thumbnailUri: 'file:///preview.jpg', mimeType: 'image/jpeg'},
  {id: 'b', name: 'Last', mediaUri: 'file:///last.png', mimeType: 'image/png'},
];

test('manual navigation wraps across every tile, including videos', () => {
  assert.equal(adjacentPhotoId(photos, 'a', -1), 'b');
  assert.equal(adjacentPhotoId(photos, 'b', 1), 'a');
  assert.equal(adjacentPhotoId(photos, 'a', 1), 'v');
});

test('image-only navigation opens progressive thumbnails and still skips videos', () => {
  assert.equal(adjacentPhotoId(photos, 'a', 1, true), 'p');
  assert.equal(adjacentPhotoId(photos, 'p', 1, true), 'b');
  assert.equal(adjacentPhotoId(photos, 'b', -1, true), 'p');
  assert.equal(adjacentPhotoId(photos, 'b', 1, true), 'a');
});

test('removed selection restarts predictably without indexing outside gallery', () => {
  assert.equal(adjacentPhotoId(photos, 'removed', 1, true), 'a');
  assert.equal(adjacentPhotoId(photos, 'removed', -1, true), 'b');
});

test('thumbnail-only galleries advance progressively instead of dead-ending', () => {
  assert.equal(adjacentPhotoId([photos[2]], 'p', 1, true), 'p');
  assert.equal(adjacentPhotoId(photos.slice(1, 3), 'v', 1, true), 'p');
  assert.equal(adjacentPhotoId([photos[1]], 'v', 1, true), null);
});

test('empty galleries cannot advance a slideshow', () => {
  assert.equal(adjacentPhotoId([], 'a', 1), null);
});

test('viewer opens on HD or thumbnail, while hasHdMedia stays HD-only', () => {
  assert.equal(canShowPhoto({id: 'x', name: 'Unknown', mediaUri: 'file:///asset'}), true);
  assert.equal(canShowPhoto({id: 'x', name: 'Document', mediaUri: 'file:///asset', mimeType: 'application/pdf'}), false);
  assert.equal(canShowPhoto(photos[0]), true);
  assert.equal(canShowPhoto(photos[1]), false);
  assert.equal(canShowPhoto(photos[2]), true);
  assert.equal(hasHdMedia(photos[0]), true);
  assert.equal(hasHdMedia(photos[2]), false);
  assert.equal(hasHdMedia({id: 'x', name: 'Unknown', mediaUri: 'file:///asset'}), true);
  assert.equal(hasHdMedia({id: 'x', name: 'Thumbnail only', thumbnailUri: 'file:///preview.jpg', mimeType: 'image/jpeg'}), false);
});

test('resolveTvRemoteAction handles Android TV ACTION_UP (1), tvOS (-1/undefined), and ignores duplicate ACTION_DOWN (0)', () => {
  // Default Android TV / Fire TV dispatches normal presses with eventKeyAction = 1 (ACTION_UP).
  assert.equal(resolveTvRemoteAction({eventType: 'left', eventKeyAction: 1}), 'previous');
  assert.equal(resolveTvRemoteAction({eventType: 'right', eventKeyAction: 1}), 'next');
  assert.equal(resolveTvRemoteAction({eventType: 'rewind', eventKeyAction: 1}), 'previous');
  assert.equal(resolveTvRemoteAction({eventType: 'fastForward', eventKeyAction: 1}), 'next');
  assert.equal(resolveTvRemoteAction({eventType: 'playPause', eventKeyAction: 1}), 'toggleSlideshow');
  assert.equal(resolveTvRemoteAction({eventType: 'up', eventKeyAction: 1}), 'showHud');
  assert.equal(resolveTvRemoteAction({eventType: 'down', eventKeyAction: 1}), 'showHud');

  // If enableKeyDownEvents is ever enabled, ACTION_DOWN (0) is ignored so each tap fires once.
  assert.equal(resolveTvRemoteAction({eventType: 'left', eventKeyAction: 0}), null);
  assert.equal(resolveTvRemoteAction({eventType: 'right', eventKeyAction: 0}), null);
  assert.equal(resolveTvRemoteAction({eventType: 'playPause', eventKeyAction: 0}), null);

  // Long-press repeats step on ACTION_DOWN (0) and ignore release (1).
  assert.equal(resolveTvRemoteAction({eventType: 'longLeft', eventKeyAction: 0}), 'previous');
  assert.equal(resolveTvRemoteAction({eventType: 'longRight', eventKeyAction: 0}), 'next');
  assert.equal(resolveTvRemoteAction({eventType: 'longLeft', eventKeyAction: 1}), null);
  assert.equal(resolveTvRemoteAction({eventType: 'longRight', eventKeyAction: 1}), null);

  // tvOS emits -1 or undefined.
  assert.equal(resolveTvRemoteAction({eventType: 'left', eventKeyAction: -1}), 'previous');
  assert.equal(resolveTvRemoteAction({eventType: 'right'}), 'next');
});
