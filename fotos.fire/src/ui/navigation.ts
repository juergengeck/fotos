import type {FirePhoto} from './types';

export function isImage(photo: FirePhoto): boolean {
  return !photo.mimeType || photo.mimeType.startsWith('image/');
}

export function isVideo(photo: FirePhoto): boolean {
  return Boolean(photo.mimeType?.startsWith('video/'));
}

/**
 * Anything the viewer can open: full HD / playable video when cached,
 * otherwise an immediate progressive thumbnail/poster fallback instead of a
 * dead-end screen.
 */
export function canShowPhoto(photo: FirePhoto): boolean {
  if (isVideo(photo)) return Boolean(photo.mediaUri || photo.thumbnailUri);
  return Boolean(photo.mediaUri || photo.thumbnailUri) && isImage(photo);
}

/** True when a video's playable bytes are cached on this TV. */
export function canPlayVideo(photo: FirePhoto): boolean {
  return isVideo(photo) && Boolean(photo.mediaUri);
}

/** True when a video plays from any source: cached bytes or a stream lease. */
export function canStreamVideo(photo: FirePhoto): boolean {
  return isVideo(photo) && Boolean(photo.mediaUri || photo.streamUrl);
}

/** True when a video has no playable bytes yet but carries a streamable identity. */
export function needsStreamLease(photo: FirePhoto): boolean {
  return isVideo(photo) && !photo.mediaUri && !photo.streamUrl && !photo.streamFailed
    && typeof photo.contentHash === 'string' && photo.contentHash.length > 0;
}

/** True when selecting `photo` should mount `VideoViewer` (playable now or waiting for a stream lease). */
export function shouldUseVideoViewer(photo: FirePhoto): boolean {
  return canStreamVideo(photo) || needsStreamLease(photo);
}

/** Map still-photo remote actions (including rewind/fast-forward) to navigation step direction. */
export function resolveStillPhotoDirection(action: TvRemoteAction): -1 | 1 | null {
  if (action === 'previous' || action === 'seekBackward') return -1;
  if (action === 'next' || action === 'seekForward') return 1;
  return null;
}

/** True when the full HD image is cached on this TV (not a thumbnail fallback). */
export function hasHdMedia(photo: FirePhoto): boolean {
  return Boolean(photo.mediaUri);
}

export function adjacentPhotoId(
  photos: readonly FirePhoto[],
  currentId: string,
  direction: -1 | 1,
  openableOnly = false,
): string | null {
  if (photos.length === 0) return null;
  const index = photos.findIndex(photo => photo.id === currentId);
  // A removed selection should restart from the first remaining openable photo.
  const start = index === -1 ? (direction === 1 ? -1 : 0) : index;
  for (let offset = 1; offset <= photos.length; offset += 1) {
    const candidate = photos[(start + direction * offset + photos.length) % photos.length];
    if (!openableOnly || canShowPhoto(candidate)) return candidate.id;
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
  | 'seekBackward'
  | 'seekForward'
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
      return 'previous';
    case 'right':
    case 'next':
      return 'next';
    case 'rewind':
      return 'seekBackward';
    case 'fastForward':
      return 'seekForward';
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
