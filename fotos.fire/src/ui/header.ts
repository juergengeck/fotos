export type FireTvHeaderItemId =
  | 'reconnect'
  | 'slideshow'
  | 'filter-all'
  | 'filter-favorites'
  | 'talk'
  | 'peer-status'
  | 'activity-status'
  | 'rescan-usb'
  | 'pair';

export interface FireTvHeaderItem {
  readonly id: FireTvHeaderItemId;
  readonly kind: 'button' | 'pill';
  readonly focusable: boolean;
}

export interface FireTvHeaderState {
  readonly status: 'starting' | 'ready' | 'error';
  readonly booting: boolean;
  readonly syncActive: boolean;
  readonly photosCount: number;
  readonly playableCount: number;
  readonly peersCount: number;
  readonly showGalleriesHome: boolean;
  readonly galleryFavoritesCount: number;
  readonly isFavoritesGallery: boolean;
  readonly hasVoice: boolean;
  readonly showRescanUsb: boolean;
}

/**
 * Build the ordered list of Fire TV title-bar buttons and status pills sorted
 * by relevance from left (most important) to right (least important, scrolling
 * off to the right when space is limited such as during startup/init).
 */
export function buildFireTvHeaderItems(state: FireTvHeaderState): FireTvHeaderItem[] {
  const ready = state.status === 'ready';
  const hasPhotos = state.photosCount > 0;
  const hasPeers = state.peersCount > 0;
  const showGalleryFilters = !state.showGalleriesHome
    && hasPhotos
    && state.galleryFavoritesCount > 0
    && !state.isFavoritesGallery;
  const showActivityPill = state.syncActive || state.booting;

  const items: FireTvHeaderItem[] = [];

  if (hasPhotos) {
    // 1. Primary viewing / recovery action
    if (state.status === 'error') {
      items.push({id: 'reconnect', kind: 'button', focusable: true});
    } else {
      items.push({id: 'slideshow', kind: 'button', focusable: state.playableCount > 0});
    }

    // 2. Immediate in-gallery filters
    if (showGalleryFilters) {
      items.push({id: 'filter-all', kind: 'button', focusable: true});
      items.push({id: 'filter-favorites', kind: 'button', focusable: true});
    }

    // 3. Interactive TV features
    if (state.hasVoice) {
      items.push({id: 'talk', kind: 'button', focusable: ready});
    }

    // 4. Sync & status pills
    if (hasPeers) {
      items.push({id: 'peer-status', kind: 'pill', focusable: ready});
    }
    if (showActivityPill) {
      items.push({id: 'activity-status', kind: 'pill', focusable: false});
    }

    // 5. Lower-frequency maintenance & setup (scrolls out to the right first)
    if (state.showRescanUsb) {
      items.push({id: 'rescan-usb', kind: 'button', focusable: true});
    }
    items.push({id: 'pair', kind: 'button', focusable: ready});
    return items;
  }

  if (hasPeers) {
    // Paired with no photos yet: sync management & status come first.
    items.push({id: 'peer-status', kind: 'pill', focusable: ready});
    if (showActivityPill) {
      items.push({id: 'activity-status', kind: 'pill', focusable: false});
    }
    if (state.hasVoice) {
      items.push({id: 'talk', kind: 'button', focusable: ready});
    }
    if (state.showRescanUsb) {
      items.push({id: 'rescan-usb', kind: 'button', focusable: true});
    }
    items.push({id: 'pair', kind: 'button', focusable: ready});
    return items;
  }

  // Fresh unpaired TV with no photos: pairing is the primary onboarding action.
  items.push({id: 'pair', kind: 'button', focusable: ready});
  if (showActivityPill) {
    items.push({id: 'activity-status', kind: 'pill', focusable: false});
  }
  if (state.hasVoice) {
    items.push({id: 'talk', kind: 'button', focusable: ready});
  }
  if (state.showRescanUsb) {
    items.push({id: 'rescan-usb', kind: 'button', focusable: true});
  }
  return items;
}

/**
 * Compute a safe maximum width for the fixed left title block so the title is
 * never crushed by startup/sync pills while still reserving generous space for
 * the horizontally scrollable action bar.
 */
export function computeFireTvHeaderTitleMaxWidth(params: {
  readonly usableWidth: number;
  readonly hasBackButton: boolean;
  readonly hasPhotos: boolean;
  readonly scale: number;
}): number {
  const {usableWidth, hasBackButton, hasPhotos, scale} = params;
  const safeUsable = Number.isFinite(usableWidth) && usableWidth > 0 ? usableWidth : 864 * scale;
  if (!hasPhotos) {
    return Math.round(Math.min(340 * scale, safeUsable * 0.44));
  }
  if (hasBackButton) {
    return Math.round(Math.min(240 * scale, safeUsable * 0.3));
  }
  return Math.round(Math.min(260 * scale, safeUsable * 0.34));
}

/**
 * Compute the horizontal scroll offset needed to keep a focused header button
 * cleanly inside the action-bar viewport with breathing room on both edges.
 */
export function computeFireTvHeaderScrollOffset(params: {
  readonly itemX: number;
  readonly itemWidth: number;
  readonly currentOffset: number;
  readonly viewportWidth: number;
  readonly contentWidth: number;
  readonly edgePadding: number;
  readonly isFirst?: boolean;
  readonly isLast?: boolean;
}): number {
  const {
    itemX,
    itemWidth,
    currentOffset,
    viewportWidth,
    contentWidth,
    edgePadding,
    isFirst = false,
    isLast = false,
  } = params;

  if (viewportWidth <= 0 || contentWidth <= viewportWidth) {
    return 0;
  }

  const maxOffset = Math.max(0, contentWidth - viewportWidth);
  const clampedCurrent = Math.max(0, Math.min(maxOffset, currentOffset));

  if (isFirst && itemX <= edgePadding * 2) {
    return 0;
  }
  if (isLast && itemX + itemWidth >= contentWidth - edgePadding * 2) {
    return maxOffset;
  }

  const visibleLeft = clampedCurrent + edgePadding;
  const visibleRight = clampedCurrent + viewportWidth - edgePadding;

  if (itemX < visibleLeft) {
    return Math.max(0, Math.round(itemX - edgePadding));
  }
  if (itemX + itemWidth > visibleRight) {
    return Math.min(maxOffset, Math.round(itemX + itemWidth + edgePadding - viewportWidth));
  }

  return clampedCurrent;
}
