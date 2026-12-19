import type {FireCollection, FirePhoto} from './types';

export const ALL_GALLERY_ID = 'all';
export const FAVORITES_GALLERY_ID = 'favorites';

export interface FireGalleryCard {
  id: string;
  title: string;
  count: number;
  coverUri?: string;
  badge?: string;
  subtitle?: string;
  source: 'all' | 'favorites' | 'shared' | 'usb';
}

export function photoBelongsToGallery(photo: FirePhoto, galleryId: string): boolean {
  if (galleryId === ALL_GALLERY_ID) return true;
  if (galleryId === FAVORITES_GALLERY_ID) return photo.favorite === true;
  if (Array.isArray(photo.collectionIds) && photo.collectionIds.length > 0) {
    return photo.collectionIds.includes(galleryId);
  }
  return photo.collectionId === galleryId;
}

export function filterPhotosForGallery(
  photos: readonly FirePhoto[],
  galleryId: string,
): FirePhoto[] {
  if (galleryId === ALL_GALLERY_ID) return [...photos];
  if (galleryId === FAVORITES_GALLERY_ID) return photos.filter(photo => photo.favorite === true);
  return photos.filter(photo => photoBelongsToGallery(photo, galleryId));
}

function parseValidDate(iso?: string): Date | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Compact TV-friendly date span for a gallery card subtitle. */
export function formatGalleryDateRange(startIso?: string, endIso?: string): string | undefined {
  const start = parseValidDate(startIso);
  const end = parseValidDate(endIso);
  const first = start ?? end;
  const last = end ?? start;
  if (!first || !last) return undefined;
  const startYear = first.getUTCFullYear();
  const endYear = last.getUTCFullYear();
  const startMonth = first.getUTCMonth();
  const endMonth = last.getUTCMonth();
  const fmtMonthYear = (d: Date) =>
    d.toLocaleDateString('en-US', {month: 'short', year: 'numeric', timeZone: 'UTC'});
  const fmtMonth = (d: Date) =>
    d.toLocaleDateString('en-US', {month: 'short', timeZone: 'UTC'});
  if (startYear === endYear && startMonth === endMonth) {
    return fmtMonthYear(last);
  }
  if (startYear === endYear) {
    return `${fmtMonth(first)} – ${fmtMonthYear(last)}`;
  }
  return `${startYear} – ${endYear}`;
}

function pickCoverUri(photos: readonly FirePhoto[]): string | undefined {
  for (const photo of photos) {
    if (photo.thumbnailUri) return photo.thumbnailUri;
  }
  for (const photo of photos) {
    if ((!photo.mimeType || photo.mimeType.startsWith('image/')) && photo.mediaUri) {
      return photo.mediaUri;
    }
  }
  return undefined;
}

export function formatPhotoCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

/**
 * Build the ordered list of gallery cards for the Fire TV Galleries home screen:
 * 1. "All Photos" overview card
 * 2. "Favorites" card (when any favorites exist)
 * 3. One card per shared collection/scope and attached USB folder
 */
export function buildGalleryCards(
  photos: readonly FirePhoto[],
  collections: readonly FireCollection[],
): FireGalleryCard[] {
  if (photos.length === 0 && collections.length === 0) return [];

  const distinctIssuers = new Set(
    collections
      .filter(col => col.source === 'shared' && col.issuerId)
      .map(col => col.issuerId!),
  );
  const distinctUsbVolumes = new Set(
    collections
      .filter(col => col.source === 'usb' && col.volumeLabel)
      .map(col => col.volumeLabel!),
  );
  const multipleSenders = distinctIssuers.size > 1;
  const multipleUsbVolumes = distinctUsbVolumes.size > 1;

  const cards: FireGalleryCard[] = [];
  const allDates = photos
    .map(photo => photo.takenAt)
    .filter((value): value is string => Boolean(value))
    .sort();
  const allDateRange = formatGalleryDateRange(allDates[0], allDates[allDates.length - 1]);
  const galleryCountLabel = `${collections.length} ${collections.length === 1 ? 'gallery' : 'galleries'}`;

  cards.push({
    id: ALL_GALLERY_ID,
    title: 'All Photos',
    count: photos.length,
    coverUri: pickCoverUri(photos),
    badge: 'ALL',
    subtitle: [collections.length > 0 ? galleryCountLabel : undefined, allDateRange].filter(Boolean).join(' · ') || undefined,
    source: 'all',
  });

  const favorites = photos.filter(photo => photo.favorite === true);
  if (favorites.length > 0) {
    const favDates = favorites
      .map(photo => photo.takenAt)
      .filter((value): value is string => Boolean(value))
      .sort();
    cards.push({
      id: FAVORITES_GALLERY_ID,
      title: 'Favorites',
      count: favorites.length,
      coverUri: pickCoverUri(favorites),
      badge: '★',
      subtitle: formatGalleryDateRange(favDates[0], favDates[favDates.length - 1]),
      source: 'favorites',
    });
  }

  for (const col of collections) {
    const dateRange = formatGalleryDateRange(col.dateRangeStart, col.dateRangeEnd);
    const coverUri = col.coverUri ?? pickCoverUri(filterPhotosForGallery(photos, col.id));
    if (col.source === 'usb') {
      const badge = multipleUsbVolumes && col.volumeLabel ? `USB · ${col.volumeLabel}` : 'USB';
      const subtitle = [!multipleUsbVolumes ? col.volumeLabel : undefined, dateRange]
        .filter(Boolean)
        .join(' · ') || undefined;
      cards.push({
        id: col.id,
        title: col.name,
        count: col.count,
        coverUri,
        badge,
        subtitle,
        source: 'usb',
      });
    } else {
      const senderBadge = multipleSenders && col.issuerName ? col.issuerName : undefined;
      const badge = senderBadge ?? (col.scopeKind === 'gallery' ? 'LIBRARY' : 'SHARED');
      const senderSubtitle = !senderBadge && col.issuerName ? `From ${col.issuerName}` : undefined;
      const subtitle = [senderSubtitle, dateRange].filter(Boolean).join(' · ') || undefined;
      cards.push({
        id: col.id,
        title: col.name,
        count: col.count,
        coverUri,
        badge,
        subtitle,
        source: 'shared',
      });
    }
  }

  return cards;
}

/**
 * Format the optional secondary metadata line shown inside an open gallery header.
 */
export function formatActiveGalleryMeta(
  collection: FireCollection | undefined,
  collections: readonly FireCollection[],
): string | undefined {
  if (!collection) return undefined;
  const dateRange = formatGalleryDateRange(collection.dateRangeStart, collection.dateRangeEnd);
  if (collection.source === 'usb') {
    return [collection.volumeLabel ? `USB · ${collection.volumeLabel}` : 'USB', dateRange]
      .filter(Boolean)
      .join(' · ');
  }
  const hasMultipleSenders = new Set(
    collections.filter(c => c.source === 'shared' && c.issuerId).map(c => c.issuerId!),
  ).size > 1;
  const senderLabel = collection.issuerName
    ? (hasMultipleSenders ? `From ${collection.issuerName}` : collection.issuerName)
    : undefined;
  return [senderLabel, dateRange].filter(Boolean).join(' · ') || undefined;
}
