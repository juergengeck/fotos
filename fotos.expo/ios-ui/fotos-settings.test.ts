import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOTOS_SECTION_VALUES,
  DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT,
  MAX_SHARE_RECENT_CAMERA_ROLL_COUNT,
  normalizeFotosSettingsSection,
  normalizeShareRecentCameraRollCount,
  readFotosAutoSharePolicy,
} from './fotos-settings';

describe('fotos-settings sharing policy', () => {
  it('defaults to sharing the last 100 Camera Roll photos and Favorites', () => {
    expect(DEFAULT_FOTOS_SECTION_VALUES.shareRecentCameraRollCount).toBe(100);
    expect(DEFAULT_FOTOS_SECTION_VALUES.shareFavoritesByDefault).toBe(true);
    expect(readFotosAutoSharePolicy(undefined)).toEqual({
      recentCameraRollCount: DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT,
      includeFavorites: true,
    });
  });

  it('normalizes and clamps configured Camera Roll counts safely', () => {
    expect(normalizeShareRecentCameraRollCount(0)).toBe(0);
    expect(normalizeShareRecentCameraRollCount(250.9)).toBe(250);
    expect(normalizeShareRecentCameraRollCount(-10)).toBe(0);
    expect(normalizeShareRecentCameraRollCount(MAX_SHARE_RECENT_CAMERA_ROLL_COUNT + 500)).toBe(
      MAX_SHARE_RECENT_CAMERA_ROLL_COUNT,
    );
    expect(normalizeShareRecentCameraRollCount(Number.NaN)).toBe(DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT);
    expect(normalizeShareRecentCameraRollCount('100')).toBe(DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT);
  });

  it('preserves explicit user sharing overrides', () => {
    const normalized = normalizeFotosSettingsSection({
      shareRecentCameraRollCount: 50,
      shareFavoritesByDefault: false,
      acceptSharing: true,
    });
    expect(normalized).toMatchObject({
      shareRecentCameraRollCount: 50,
      shareFavoritesByDefault: false,
      acceptSharing: true,
    });
    expect(readFotosAutoSharePolicy(normalized)).toEqual({
      recentCameraRollCount: 50,
      includeFavorites: false,
    });
  });
});
