import type {FirePhoto} from './types';

function isImage(photo: FirePhoto): boolean {
  return !photo.mimeType || photo.mimeType.startsWith('image/');
}

/**
 * Any image photo the viewer can open: full HD when cached, otherwise an
 * immediate progressive thumbnail fallback instead of a dead-end screen.
 */
export function canShowPhoto(photo: FirePhoto): boolean {
  return Boolean(photo.mediaUri || photo.thumbnailUri) && isImage(photo);
}

/** True when the full HD image is cached on this TV (not a thumbnail fallback). */
export function hasHdMedia(photo: FirePhoto): boolean {
  return Boolean(photo.mediaUri);
}

export function adjacentPhotoId(
  photos: readonly FirePhoto[],
  currentId: string,
  direction: -1 | 1,
  imagesOnly = false,
): string | null {
  if (photos.length === 0) return null;
  const index = photos.findIndex(photo => photo.id === currentId);
  // A removed selection should restart from the first remaining image.
  const start = index === -1 ? (direction === 1 ? -1 : 0) : index;
  for (let offset = 1; offset <= photos.length; offset += 1) {
    const candidate = photos[(start + direction * offset + photos.length) % photos.length];
    if (!imagesOnly || canShowPhoto(candidate)) return candidate.id;
  }
  return null;
}
