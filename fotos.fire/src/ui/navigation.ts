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

export type TvRemoteAction =
  | 'previous'
  | 'next'
  | 'toggleSlideshow'
  | 'playSlideshow'
  | 'pauseSlideshow'
  | 'showHud'
  | null;

export interface TvRemoteEventLike {
  eventType?: string;
  eventKeyAction?: number;
}

/**
 * Map a react-native-tvos hardware remote event to a single viewer/gallery action.
 *
 * On Android TV / Fire TV (`ReactFeatureFlags.enableKeyDownEvents = false`),
 * `ReactAndroidHWInputDeviceHelper` dispatches normal key presses ONLY on
 * `KeyEvent.ACTION_UP` (`eventKeyAction === 1`), while long-press repeats fire
 * on `ACTION_DOWN` (`0`) followed by a final `ACTION_UP` (`1`). Ignoring `0` for
 * normal presses and `1` for long-presses guarantees every tap or hold triggers
 * cleanly once on Fire TV, Android TV, and tvOS (`eventKeyAction === -1 | undefined`).
 */
export function resolveTvRemoteAction(event: TvRemoteEventLike): TvRemoteAction {
  const {eventType, eventKeyAction} = event;
  if (!eventType) return null;

  if (eventType === 'longLeft') {
    return eventKeyAction === 0 ? 'previous' : null;
  }
  if (eventType === 'longRight') {
    return eventKeyAction === 0 ? 'next' : null;
  }

  // Normal presses fire on ACTION_UP (1) on Android TV and -1/undefined on tvOS.
  if (eventKeyAction === 0) return null;

  switch (eventType) {
    case 'left':
    case 'previous':
    case 'rewind':
      return 'previous';
    case 'right':
    case 'next':
    case 'fastForward':
      return 'next';
    case 'playPause':
      return 'toggleSlideshow';
    case 'play':
      return 'playSlideshow';
    case 'pause':
      return 'pauseSlideshow';
    case 'up':
    case 'down':
    case 'info':
      return 'showHud';
    default:
      return null;
  }
}
