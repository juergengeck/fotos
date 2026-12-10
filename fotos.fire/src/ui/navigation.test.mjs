import assert from 'node:assert/strict';
import test from 'node:test';
import {adjacentPhotoId, canPlayVideo, canShowPhoto, canStreamVideo, hasHdMedia, isImage, isVideo, needsStreamLease, resolveStillPhotoDirection, resolveTvRemoteAction, shouldUseVideoViewer} from './navigation.ts';

const photos = [
  {id: 'a', name: 'First', mediaUri: 'file:///first.jpg', mimeType: 'image/jpeg'},
  {id: 'v', name: 'Movie', mediaUri: 'file:///movie.mp4', mimeType: 'video/mp4'},
  {id: 'p', name: 'Preview only', thumbnailUri: 'file:///preview.jpg', mimeType: 'image/jpeg'},
  {id: 'u', name: 'Unsynced clip', thumbnailUri: 'file:///clip.jpg', mimeType: 'video/mp4'},
  {id: 'b', name: 'Last', mediaUri: 'file:///last.png', mimeType: 'image/png'},
  {id: 'x', name: 'Empty', mimeType: 'image/jpeg'},
];

test('manual navigation wraps across every tile, including videos', () => {
  assert.equal(adjacentPhotoId(photos, 'a', -1), 'x');
  assert.equal(adjacentPhotoId(photos, 'b', 1), 'x');
  assert.equal(adjacentPhotoId(photos, 'a', 1), 'v');
});

test('openable-only navigation opens progressive thumbnails and playable videos but skips empty tiles', () => {
  assert.equal(adjacentPhotoId(photos, 'a', 1, true), 'v');
  assert.equal(adjacentPhotoId(photos, 'v', 1, true), 'p');
  assert.equal(adjacentPhotoId(photos, 'p', 1, true), 'u');
  assert.equal(adjacentPhotoId(photos, 'u', 1, true), 'b');
  assert.equal(adjacentPhotoId(photos, 'b', -1, true), 'u');
  assert.equal(adjacentPhotoId(photos, 'b', 1, true), 'a');
});

test('removed selection restarts predictably without indexing outside gallery', () => {
  assert.equal(adjacentPhotoId(photos, 'removed', 1, true), 'a');
  assert.equal(adjacentPhotoId(photos, 'removed', -1, true), 'b');
});

test('thumbnail-only galleries advance progressively instead of dead-ending', () => {
  assert.equal(adjacentPhotoId([photos[2]], 'p', 1, true), 'p');
  assert.equal(adjacentPhotoId([photos[1], photos[2]], 'v', 1, true), 'p');
  assert.equal(adjacentPhotoId([{...photos[1], mediaUri: undefined, thumbnailUri: undefined}], 'v', 1, true), null);
});

test('empty galleries cannot advance a slideshow', () => {
  assert.equal(adjacentPhotoId([], 'a', 1), null);
});

test('viewer opens on HD or thumbnail, while hasHdMedia stays HD-only', () => {
  assert.equal(canShowPhoto({id: 'x', name: 'Unknown', mediaUri: 'file:///asset'}), true);
  assert.equal(canShowPhoto({id: 'x', name: 'Document', mediaUri: 'file:///asset', mimeType: 'application/pdf'}), false);
  assert.equal(canShowPhoto(photos[0]), true);
  assert.equal(canShowPhoto(photos[1]), true);
  assert.equal(canShowPhoto(photos[2]), true);
  assert.equal(canShowPhoto(photos[3]), true);
  assert.equal(canShowPhoto(photos[5]), false);
  assert.equal(hasHdMedia(photos[0]), true);
  assert.equal(hasHdMedia(photos[2]), false);
  assert.equal(hasHdMedia({id: 'x', name: 'Unknown', mediaUri: 'file:///asset'}), true);
  assert.equal(hasHdMedia({id: 'x', name: 'Thumbnail only', thumbnailUri: 'file:///preview.jpg', mimeType: 'image/jpeg'}), false);
});

test('videos play only once their bytes are cached; images stay out of the video path', () => {
  assert.equal(isVideo(photos[1]), true);
  assert.equal(isVideo(photos[0]), false);
  assert.equal(isImage(photos[0]), true);
  assert.equal(isImage(photos[1]), false);
  assert.equal(canPlayVideo(photos[1]), true);
  assert.equal(canPlayVideo(photos[3]), false);
  assert.equal(canPlayVideo(photos[0]), false);
  assert.equal(canPlayVideo({id: 'x', name: 'Unknown', mediaUri: 'file:///asset'}), false);
});

test('resolveTvRemoteAction handles Android TV ACTION_UP (1), tvOS (-1/undefined), and ignores duplicate ACTION_DOWN (0)', () => {
  // Default Android TV / Fire TV dispatches normal presses with eventKeyAction = 1 (ACTION_UP).
  assert.equal(resolveTvRemoteAction({eventType: 'left', eventKeyAction: 1}), 'previous');
  assert.equal(resolveTvRemoteAction({eventType: 'right', eventKeyAction: 1}), 'next');
  assert.equal(resolveTvRemoteAction({eventType: 'rewind', eventKeyAction: 1}), 'seekBackward');
  assert.equal(resolveTvRemoteAction({eventType: 'fastForward', eventKeyAction: 1}), 'seekForward');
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

test('streamed videos play from lease URLs while cached bytes keep working', () => {
  const cached = {id: 'v', mimeType: 'video/mp4', mediaUri: 'file:///movie.mp4'};
  const leased = {id: 's', mimeType: 'video/mp4', thumbnailUri: 'file:///poster.jpg', streamUrl: 'http://127.0.0.1:9/?lease=a', streamLeaseId: 'l1'};
  const posterOnly = {id: 'u', mimeType: 'video/mp4', thumbnailUri: 'file:///clip.jpg', contentHash: 'c'.repeat(64)};
  const failed = {id: 'f', mimeType: 'video/mp4', thumbnailUri: 'file:///clip.jpg', contentHash: 'c'.repeat(64), streamFailed: true};
  const photo = {id: 'p', mimeType: 'image/jpeg', mediaUri: 'file:///photo.jpg'};
  assert.equal(canStreamVideo(cached), true);
  assert.equal(canStreamVideo(leased), true);
  assert.equal(canStreamVideo(posterOnly), false);
  assert.equal(canStreamVideo(photo), false);
  assert.equal(needsStreamLease(posterOnly), true);
  assert.equal(needsStreamLease(leased), false);
  assert.equal(needsStreamLease(failed), false);
  assert.equal(needsStreamLease(cached), false);
  assert.equal(needsStreamLease(photo), false);
  assert.equal(needsStreamLease({id: 'n', mimeType: 'video/mp4'}), false);

  // Uncached streamable videos mount VideoViewer so the lease effect actually requests playback.
  assert.equal(shouldUseVideoViewer(posterOnly), true);
  assert.equal(shouldUseVideoViewer(cached), true);
  assert.equal(shouldUseVideoViewer(leased), true);
  assert.equal(shouldUseVideoViewer(failed), false);
  assert.equal(shouldUseVideoViewer(photo), false);
});

test('rewind and fast-forward navigate still photos while preserving previous/next', () => {
  assert.equal(resolveStillPhotoDirection('previous'), -1);
  assert.equal(resolveStillPhotoDirection('seekBackward'), -1);
  assert.equal(resolveStillPhotoDirection('next'), 1);
  assert.equal(resolveStillPhotoDirection('seekForward'), 1);
  assert.equal(resolveStillPhotoDirection('showHud'), null);
  assert.equal(resolveStillPhotoDirection(null), null);
});
