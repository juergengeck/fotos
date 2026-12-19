export const TV_COLUMNS = 4;
export const TV_GALLERY_COLUMNS = 3;

export interface FireTvViewportMetrics {
  readonly scale: number;
  readonly safeX: number;
  readonly safeTop: number;
  readonly safeBottom: number;
  readonly headerHeight: number;
  readonly headerMarginBottom: number;
  readonly footerHeight: number;
  readonly footerMarginTop: number;
  readonly gap: number;
  readonly gridPadY: number;
  readonly tileWidth: number;
  readonly frameInset: number;
  readonly imageHeight: number;
  readonly captionHeight: number;
  readonly tileHeight: number;
  readonly rowStep: number;
  readonly gridViewportHeight: number;
  readonly visibleFullRows: number;
}

/**
 * Compute exact TV-safe viewport geometry for 16:9 Fire TV screens (960x540dp
 * logical at 1080p @ 320dpi). Guarantees:
 * - >= 5% overscan safe area on all 4 edges (Amazon Fire TV guideline)
 * - Exact rendered tileHeight === frameInset + imageHeight + captionHeight
 * - At least 2 complete, unclipped rows fit inside the gallery FlatList viewport
 */
export function computeFireTvViewportMetrics(width: number, height: number): FireTvViewportMetrics {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 960;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 540;
  const scale = Math.min(safeWidth / 960, safeHeight / 540);

  const safeX = Math.round(48 * scale);
  const safeTop = Math.round(32 * scale);
  const safeBottom = Math.round(32 * scale);

  const headerHeight = Math.round(52 * scale);
  const headerMarginBottom = Math.round(14 * scale);
  const footerHeight = Math.round(20 * scale);
  const footerMarginTop = Math.round(10 * scale);
  const gap = Math.round(14 * scale);
  const gridPadY = Math.round(6 * scale);

  const usableWidth = Math.max(320 * scale, safeWidth - 2 * safeX);
  const usableHeight = Math.max(240 * scale, safeHeight - safeTop - safeBottom);
  const gridViewportHeight = Math.max(
    180 * scale,
    usableHeight - headerHeight - headerMarginBottom - footerHeight - footerMarginTop,
  );

  const tileWidth = Math.floor((usableWidth - gap * (TV_COLUMNS - 1)) / TV_COLUMNS);
  const frameInset = Math.round(10 * scale); // 3px padding*2 + 2px border*2
  const captionHeight = Math.round(28 * scale);

  // Target a 3:2-ish image ratio (~0.68) while guaranteeing 2 full rows + 1 gap + grid padding
  // fit comfortably inside gridViewportHeight without top or bottom clipping.
  const maxTileHeightForTwoRows = Math.floor((gridViewportHeight - 2 * gridPadY - gap) / 2);
  const desiredImageHeight = Math.floor((tileWidth - frameInset) * 0.68);
  const maxImageHeight = Math.max(60 * scale, maxTileHeightForTwoRows - frameInset - captionHeight);
  const imageHeight = Math.floor(Math.min(desiredImageHeight, maxImageHeight));

  const tileHeight = frameInset + imageHeight + captionHeight;
  const rowStep = tileHeight + gap;
  const visibleFullRows = Math.floor((gridViewportHeight - 2 * gridPadY + gap) / rowStep);

  return {
    scale,
    safeX,
    safeTop,
    safeBottom,
    headerHeight,
    headerMarginBottom,
    footerHeight,
    footerMarginTop,
    gap,
    gridPadY,
    tileWidth,
    frameInset,
    imageHeight,
    captionHeight,
    tileHeight,
    rowStep,
    gridViewportHeight,
    visibleFullRows,
  };
}

export interface FireTvGalleryCardMetrics {
  readonly columns: number;
  readonly gap: number;
  readonly gridPadY: number;
  readonly cardWidth: number;
  readonly frameInset: number;
  readonly coverHeight: number;
  readonly footerHeight: number;
  readonly cardHeight: number;
  readonly rowStep: number;
  readonly visibleFullRows: number;
}

/**
 * Compute TV-safe 3-column gallery card geometry for the Fire TV Galleries
 * home screen. Guarantees >= 2 complete, unclipped rows fit inside the
 * viewport on both 1080p (960x540dp) and 720p (640x360dp).
 */
export function computeFireTvGalleryCardMetrics(
  width: number,
  height: number,
): FireTvGalleryCardMetrics {
  const base = computeFireTvViewportMetrics(width, height);
  const {scale, safeX, gridViewportHeight} = base;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 960;
  const usableWidth = Math.max(320 * scale, safeWidth - 2 * safeX);
  const gap = Math.round(16 * scale);
  const gridPadY = Math.round(6 * scale);
  const cardWidth = Math.floor((usableWidth - gap * (TV_GALLERY_COLUMNS - 1)) / TV_GALLERY_COLUMNS);
  const frameInset = Math.round(10 * scale);
  const footerHeight = Math.round(46 * scale);

  const maxCardHeightForTwoRows = Math.floor((gridViewportHeight - 2 * gridPadY - gap) / 2);
  const desiredCoverHeight = Math.floor((cardWidth - frameInset) * 0.56);
  const maxCoverHeight = Math.max(60 * scale, maxCardHeightForTwoRows - frameInset - footerHeight);
  const coverHeight = Math.floor(Math.min(desiredCoverHeight, maxCoverHeight));

  const cardHeight = frameInset + coverHeight + footerHeight;
  const rowStep = cardHeight + gap;
  const visibleFullRows = Math.floor((gridViewportHeight - 2 * gridPadY + gap) / rowStep);

  return {
    columns: TV_GALLERY_COLUMNS,
    gap,
    gridPadY,
    cardWidth,
    frameInset,
    coverHeight,
    footerHeight,
    cardHeight,
    rowStep,
    visibleFullRows,
  };
}

const RAW_HASH_NAME_RE = /^(?:[0-9a-f]{24,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]{1,8})?$/i;
const GENERATED_HASH_FALLBACK_RE = /^Photo\s+[0-9a-f]{6,}$/i;

export function formatShortPhotoDate(value?: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
}

/**
 * Format a TV-friendly label for a photo tile or viewer header.
 * Never exposes raw 64-character SHA-256 hashes or UUIDs on the TV screen.
 */
export function formatFireTvPhotoLabel(name?: string, takenAt?: string): string {
  const trimmed = (name ?? '').trim();
  const shortDate = formatShortPhotoDate(takenAt);
  if (!trimmed || RAW_HASH_NAME_RE.test(trimmed) || GENERATED_HASH_FALLBACK_RE.test(trimmed)) {
    return shortDate ?? 'Photo';
  }
  const withoutExt = trimmed.replace(/\.(?:jpe?g|png|heic|heif|webp|gif|bmp|tiff?)$/i, '');
  const cleaned = withoutExt.replace(/[_]+/g, ' ').trim();
  if (!cleaned || RAW_HASH_NAME_RE.test(cleaned)) {
    return shortDate ?? 'Photo';
  }
  return cleaned;
}
