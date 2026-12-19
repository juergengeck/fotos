import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TV_COLUMNS,
  TV_GALLERY_COLUMNS,
  computeFireTvGalleryCardMetrics,
  computeFireTvViewportMetrics,
  formatFireTvPhotoLabel,
} from './layout.ts';

test('1080p Fire TV (960x540dp) fits at least 2 complete unclipped rows within overscan safe margins', () => {
  const m = computeFireTvViewportMetrics(960, 540);
  assert.equal(m.scale, 1);
  assert.ok(m.safeX >= 48, `horizontal overscan margin must be >= 48dp, got ${m.safeX}`);
  assert.ok(m.safeTop >= 27, `top overscan margin must be >= 27dp, got ${m.safeTop}`);
  assert.ok(m.safeBottom >= 27, `bottom overscan margin must be >= 27dp, got ${m.safeBottom}`);
  assert.equal(m.tileHeight, m.frameInset + m.imageHeight + m.captionHeight);
  assert.equal(m.rowStep, m.tileHeight + m.gap);

  const twoRowsTotal = m.gridPadY * 2 + m.tileHeight * 2 + m.gap;
  assert.ok(
    twoRowsTotal <= m.gridViewportHeight,
    `2 full rows (${twoRowsTotal}dp) must fit inside grid viewport (${m.gridViewportHeight}dp)`,
  );
  assert.ok(m.visibleFullRows >= 2, `expected >= 2 full visible rows, got ${m.visibleFullRows}`);

  const totalRowWidth = m.tileWidth * TV_COLUMNS + m.gap * (TV_COLUMNS - 1) + m.safeX * 2;
  assert.ok(totalRowWidth <= 960, `4 columns (${totalRowWidth}dp) must fit inside 960dp width`);
});

test('720p Fire TV (640x360dp) scales proportionally and still fits 2 complete rows', () => {
  const m = computeFireTvViewportMetrics(640, 360);
  assert.ok(m.visibleFullRows >= 2);
  const twoRowsTotal = m.gridPadY * 2 + m.tileHeight * 2 + m.gap;
  assert.ok(twoRowsTotal <= m.gridViewportHeight);
});

test('formatFireTvPhotoLabel hides raw SHA-256 hashes and UUIDs and cleans readable filenames', () => {
  const hashLabel = formatFireTvPhotoLabel(
    '875d506d38062355a9d447b8a1c92f0e875d506d38062355a9d447b8a1c92f0e.jpg',
    '2025-07-14T10:30:00Z',
  );
  assert.ok(!hashLabel.includes('875d506d'), `must not show raw hash, got ${hashLabel}`);
  assert.ok(hashLabel.includes('2025'), `should fall back to capture date, got ${hashLabel}`);

  assert.equal(formatFireTvPhotoLabel('Photo 875d506d'), 'Photo');
  assert.equal(formatFireTvPhotoLabel('Summer_Trip_01.JPG'), 'Summer Trip 01');
  assert.equal(formatFireTvPhotoLabel('550e8400-e29b-41d4-a716-446655440000.heic'), 'Photo');
});

test('gallery card grid fits at least 2 complete unclipped rows on 1080p and 720p Fire TV screens', () => {
  for (const [w, h] of [[960, 540], [640, 360]]) {
    const vp = computeFireTvViewportMetrics(w, h);
    const gm = computeFireTvGalleryCardMetrics(w, h);
    assert.equal(gm.columns, TV_GALLERY_COLUMNS);
    assert.equal(gm.cardHeight, gm.frameInset + gm.coverHeight + gm.footerHeight);
    assert.equal(gm.rowStep, gm.cardHeight + gm.gap);
    assert.ok(gm.visibleFullRows >= 2, `expected >= 2 gallery rows at ${w}x${h}, got ${gm.visibleFullRows}`);
    const totalRowWidth = gm.cardWidth * TV_GALLERY_COLUMNS + gm.gap * (TV_GALLERY_COLUMNS - 1) + vp.safeX * 2;
    assert.ok(totalRowWidth <= w, `3 gallery columns (${totalRowWidth}dp) must fit inside ${w}dp`);
    const twoRowsTotal = gm.gridPadY * 2 + gm.cardHeight * 2 + gm.gap;
    assert.ok(twoRowsTotal <= vp.gridViewportHeight, `2 gallery rows (${twoRowsTotal}dp) must fit inside ${vp.gridViewportHeight}dp`);
  }
});
