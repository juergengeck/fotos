import {
  SettingsRegistry,
  defineField,
  defineSection,
  type SectionValues,
} from '@refinio/settings.core';

export const FOTOS_SETTINGS_MODULE_ID = 'fotos';
export const DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT = 100;
export const MAX_SHARE_RECENT_CAMERA_ROLL_COUNT = 5000;
export const SHARE_RECENT_CAMERA_ROLL_PRESETS = [0, 50, 100, 250, 500] as const;

export interface FotosAutoSharePolicy {
  recentCameraRollCount: number;
  includeFavorites: boolean;
}

export interface FotosSettingsSectionValues extends SectionValues {
  acceptSharing: boolean;
  shareRecentCameraRollCount: number;
  shareFavoritesByDefault: boolean;
  keepVersionHistory: boolean;
  faceAnalyticsEnabled: boolean;
  semanticSearchEnabled: boolean;
  preferredSource: 'photo-library' | 'shared-files' | 'remote-manifest';
  runMode: 'foreground' | 'background';
}

export const DEFAULT_FOTOS_SECTION_VALUES: FotosSettingsSectionValues = {
  acceptSharing: false,
  shareRecentCameraRollCount: DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT,
  shareFavoritesByDefault: true,
  keepVersionHistory: false,
  faceAnalyticsEnabled: false,
  semanticSearchEnabled: false,
  preferredSource: 'photo-library',
  runMode: 'foreground',
};

export function normalizeShareRecentCameraRollCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SHARE_RECENT_CAMERA_ROLL_COUNT;
  }
  return Math.min(MAX_SHARE_RECENT_CAMERA_ROLL_COUNT, Math.max(0, Math.floor(value)));
}

export const FotosSettingsSection = defineSection({
  id: FOTOS_SETTINGS_MODULE_ID,
  name: 'Fotos',
  module: 'fotos.expo',
  order: 50,
  fields: [
    defineField({
      key: 'acceptSharing',
      type: 'boolean',
      label: 'Accept Sharing',
      description: 'Allow trusted peers to offer fotos content to this device.',
      default: DEFAULT_FOTOS_SECTION_VALUES.acceptSharing,
    }),
    defineField({
      key: 'shareRecentCameraRollCount',
      type: 'number',
      label: 'Share Recent Camera Roll',
      description: 'Number of most recent Camera Roll pictures whose full images are shared automatically across your devices over CHUM without copying originals into the app. Set to 0 to share manually only.',
      default: DEFAULT_FOTOS_SECTION_VALUES.shareRecentCameraRollCount,
      min: 0,
      max: MAX_SHARE_RECENT_CAMERA_ROLL_COUNT,
    }),
    defineField({
      key: 'shareFavoritesByDefault',
      type: 'boolean',
      label: 'Share Favorites',
      description: 'Automatically share full images for pictures marked as Favorites in Apple Photos across your devices over CHUM without copying originals into the app.',
      default: DEFAULT_FOTOS_SECTION_VALUES.shareFavoritesByDefault,
    }),
    defineField({
      key: 'keepVersionHistory',
      type: 'boolean',
      label: 'Keep Version History',
      description: 'Keep previous metadata versions when editing photo metadata. When off, only the latest version is kept.',
      default: DEFAULT_FOTOS_SECTION_VALUES.keepVersionHistory,
    }),
    defineField({
      key: 'faceAnalyticsEnabled',
      type: 'boolean',
      label: 'Face Analytics',
      description: 'Enable local face-analysis flows when the native pipeline is available.',
      default: DEFAULT_FOTOS_SECTION_VALUES.faceAnalyticsEnabled,
    }),
    defineField({
      key: 'semanticSearchEnabled',
      type: 'boolean',
      label: 'Semantic Search',
      description: 'Enable semantic indexing for local library search when the native pipeline is available.',
      default: DEFAULT_FOTOS_SECTION_VALUES.semanticSearchEnabled,
    }),
    defineField({
      key: 'preferredSource',
      type: 'select',
      label: 'Preferred Source',
      default: DEFAULT_FOTOS_SECTION_VALUES.preferredSource,
      options: [
        { value: 'photo-library', label: 'Photo library' },
        { value: 'shared-files', label: 'Shared files' },
        { value: 'remote-manifest', label: 'Remote manifest' },
      ],
    }),
    defineField({
      key: 'runMode',
      type: 'select',
      label: 'Run Mode',
      default: DEFAULT_FOTOS_SECTION_VALUES.runMode,
      options: [
        { value: 'foreground', label: 'Foreground' },
        { value: 'background', label: 'Background' },
      ],
    }),
  ],
});

export function registerFotosSettings(): void {
  if (!SettingsRegistry.hasSection(FOTOS_SETTINGS_MODULE_ID)) {
    SettingsRegistry.registerSection(FotosSettingsSection);
  }
}

export function normalizeFotosSettingsSection(
  value: Partial<FotosSettingsSectionValues> | null | undefined,
): FotosSettingsSectionValues {
  return {
    acceptSharing: value?.acceptSharing ?? DEFAULT_FOTOS_SECTION_VALUES.acceptSharing,
    shareRecentCameraRollCount: normalizeShareRecentCameraRollCount(value?.shareRecentCameraRollCount),
    shareFavoritesByDefault: value?.shareFavoritesByDefault ?? DEFAULT_FOTOS_SECTION_VALUES.shareFavoritesByDefault,
    keepVersionHistory: value?.keepVersionHistory ?? DEFAULT_FOTOS_SECTION_VALUES.keepVersionHistory,
    faceAnalyticsEnabled: value?.faceAnalyticsEnabled ?? DEFAULT_FOTOS_SECTION_VALUES.faceAnalyticsEnabled,
    semanticSearchEnabled: value?.semanticSearchEnabled ?? DEFAULT_FOTOS_SECTION_VALUES.semanticSearchEnabled,
    preferredSource: value?.preferredSource ?? DEFAULT_FOTOS_SECTION_VALUES.preferredSource,
    runMode: value?.runMode ?? DEFAULT_FOTOS_SECTION_VALUES.runMode,
  };
}

export function readFotosAutoSharePolicy(
  value: Partial<FotosSettingsSectionValues> | null | undefined,
): FotosAutoSharePolicy {
  const normalized = normalizeFotosSettingsSection(value);
  return {
    recentCameraRollCount: normalized.shareRecentCameraRollCount,
    includeFavorites: normalized.shareFavoritesByDefault,
  };
}
