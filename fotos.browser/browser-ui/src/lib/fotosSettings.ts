import {
  SettingsRegistry,
  defineField,
  defineSection,
  type SectionValues,
} from '@refinio/settings.core';
import {
  DEFAULT_SETTINGS,
  FOTOS_COLOR_MODES,
  FOTOS_SKINS,
  normalizeFotosColorMode,
  normalizeFotosSkin,
  type FotosColorMode,
  type FotosSettings,
  type FotosSkin,
  type StorageMode,
} from '@refinio/fotos.ui';
import { FOTOS_LIBRARY_STATE_FIELD } from './fotosCollections.js';

export const FOTOS_SETTINGS_MODULE_ID = 'fotos';
export const FOTOS_ACCEPT_SHARING_FIELD = 'acceptSharing';

export interface FotosSettingsSectionValues extends SectionValues {
  acceptSharing: boolean;
  libraryStateJson?: string;
  faceAnalyticsEnabled: boolean;
  semanticSearchEnabled: boolean;
  defaultMode: StorageMode;
  blobDir: string;
  thumbDir: string;
  thumbSize: number;
  quotaMb: number;
  minCopies: number;
  keepVersionHistory: boolean;
  deviceName: string;
  gridSize: 'small' | 'large';
  thumbScale: number;
  sortBy: 'date' | 'name' | 'added';
  sortOrder: 'asc' | 'desc';
  skin: FotosSkin;
  colorMode: FotosColorMode;
  clusterSensitivity: number;
}

export const DEFAULT_FOTOS_SECTION_VALUES: FotosSettingsSectionValues = {
  acceptSharing: false,
  faceAnalyticsEnabled: DEFAULT_SETTINGS.analysis.faceAnalyticsEnabled,
  semanticSearchEnabled: DEFAULT_SETTINGS.analysis.semanticSearchEnabled,
  defaultMode: DEFAULT_SETTINGS.storage.defaultMode,
  blobDir: DEFAULT_SETTINGS.storage.blobDir,
  thumbDir: DEFAULT_SETTINGS.storage.thumbDir,
  thumbSize: DEFAULT_SETTINGS.storage.thumbSize,
  quotaMb: DEFAULT_SETTINGS.storage.quotaMb,
  minCopies: DEFAULT_SETTINGS.storage.minCopies,
  keepVersionHistory: DEFAULT_SETTINGS.storage.keepVersionHistory,
  deviceName: DEFAULT_SETTINGS.device.name,
  gridSize: DEFAULT_SETTINGS.display.gridSize,
  thumbScale: DEFAULT_SETTINGS.display.thumbScale,
  sortBy: DEFAULT_SETTINGS.display.sortBy,
  sortOrder: DEFAULT_SETTINGS.display.sortOrder,
  skin: DEFAULT_SETTINGS.display.skin,
  colorMode: DEFAULT_SETTINGS.display.colorMode,
  clusterSensitivity: DEFAULT_SETTINGS.analysis.clusterSensitivity,
};

const storageModeOptions: Array<{ value: StorageMode; label: string }> = [
  { value: 'reference', label: 'Reference' },
  { value: 'metadata', label: 'Metadata' },
  { value: 'ingest', label: 'Ingest' },
];

export const FotosSettingsSection = defineSection({
  id: FOTOS_SETTINGS_MODULE_ID,
  name: 'Fotos',
  module: 'fotos.browser',
  order: 40,
  fields: [
    defineField({
      key: FOTOS_ACCEPT_SHARING_FIELD,
      type: 'boolean',
      label: 'Accept Sharing',
      description: 'Advertise this fotos identity to trusted glue contacts so shared content can connect automatically.',
      default: DEFAULT_FOTOS_SECTION_VALUES.acceptSharing,
    }),
    defineField({
      key: FOTOS_LIBRARY_STATE_FIELD,
      type: 'string',
      label: 'Library state',
      description: 'Serialized fotos collections and certificate-backed sharing assignments.',
      default: '{"version":1,"collections":[],"sharing":{"galleryPersonIds":[],"collectionPersonIds":{},"clusterPersonIds":{},"certificatePersonIds":[]}}',
    }),
    defineField({
      key: 'faceAnalyticsEnabled',
      type: 'boolean',
      label: 'Enable Face Analytics',
      description: 'Allow on-device face detection and recognition downloads when needed.',
      default: DEFAULT_FOTOS_SECTION_VALUES.faceAnalyticsEnabled,
    }),
    defineField({
      key: 'semanticSearchEnabled',
      type: 'boolean',
      label: 'Enable Semantic Search',
      description: 'Allow multimodal search model downloads when needed.',
      default: DEFAULT_FOTOS_SECTION_VALUES.semanticSearchEnabled,
    }),
    defineField({
      key: 'defaultMode',
      type: 'select',
      label: 'Default Mode',
      description: 'How new photos should be attached by default.',
      default: DEFAULT_FOTOS_SECTION_VALUES.defaultMode,
      options: storageModeOptions,
    }),
    defineField({
      key: 'blobDir',
      type: 'string',
      label: 'Blob Directory',
      default: DEFAULT_FOTOS_SECTION_VALUES.blobDir,
    }),
    defineField({
      key: 'thumbDir',
      type: 'string',
      label: 'Thumbnail Directory',
      default: DEFAULT_FOTOS_SECTION_VALUES.thumbDir,
    }),
    defineField({
      key: 'thumbSize',
      type: 'number',
      label: 'Thumbnail Size',
      default: DEFAULT_FOTOS_SECTION_VALUES.thumbSize,
      min: 100,
      max: 1200,
      step: 100,
    }),
    defineField({
      key: 'quotaMb',
      type: 'number',
      label: 'Quota (MB)',
      default: DEFAULT_FOTOS_SECTION_VALUES.quotaMb,
      min: 0,
      step: 100,
    }),
    defineField({
      key: 'minCopies',
      type: 'number',
      label: 'Minimum Copies',
      default: DEFAULT_FOTOS_SECTION_VALUES.minCopies,
      min: 1,
      max: 10,
      step: 1,
    }),
    defineField({
      key: 'keepVersionHistory',
      type: 'boolean',
      label: 'Keep Version History',
      description: 'Retain previous metadata versions of photos in ONE storage instead of keeping only the latest version.',
      default: DEFAULT_FOTOS_SECTION_VALUES.keepVersionHistory,
    }),
    defineField({
      key: 'deviceName',
      type: 'string',
      label: 'Device Name',
      default: DEFAULT_FOTOS_SECTION_VALUES.deviceName,
    }),
    defineField({
      key: 'gridSize',
      type: 'select',
      label: 'Grid Size',
      default: DEFAULT_FOTOS_SECTION_VALUES.gridSize,
      options: [
        { value: 'small', label: 'Small' },
        { value: 'large', label: 'Large' },
      ],
    }),
    defineField({
      key: 'thumbScale',
      type: 'range',
      label: 'Thumbnail Scale',
      default: DEFAULT_FOTOS_SECTION_VALUES.thumbScale,
      min: 60,
      max: 400,
      step: 10,
    }),
    defineField({
      key: 'sortBy',
      type: 'select',
      label: 'Sort By',
      default: DEFAULT_FOTOS_SECTION_VALUES.sortBy,
      options: [
        { value: 'date', label: 'Date' },
        { value: 'name', label: 'Name' },
        { value: 'added', label: 'Added' },
      ],
    }),
    defineField({
      key: 'sortOrder',
      type: 'select',
      label: 'Sort Order',
      default: DEFAULT_FOTOS_SECTION_VALUES.sortOrder,
      options: [
        { value: 'asc', label: 'Ascending' },
        { value: 'desc', label: 'Descending' },
      ],
    }),
    defineField({
      key: 'skin',
      type: 'select',
      label: 'Skin',
      description: 'Visual identity for fotos.one.',
      default: DEFAULT_FOTOS_SECTION_VALUES.skin,
      options: FOTOS_SKINS.map(skin => ({ value: skin.id, label: skin.label })),
    }),
    defineField({
      key: 'colorMode',
      type: 'select',
      label: 'Appearance Mode',
      description: 'Follow system appearance or force light or dark mode.',
      default: DEFAULT_FOTOS_SECTION_VALUES.colorMode,
      options: FOTOS_COLOR_MODES.map(mode => ({ value: mode.id, label: mode.label })),
    }),
    defineField({
      key: 'clusterSensitivity',
      type: 'range',
      label: 'Cluster Sensitivity',
      description: 'Lower values merge more aggressively, higher values split more aggressively.',
      default: DEFAULT_FOTOS_SECTION_VALUES.clusterSensitivity,
      min: 0,
      max: 100,
      step: 1,
    }),
  ],
});

export function registerFotosSettings(): void {
  if (!SettingsRegistry.hasSection(FOTOS_SETTINGS_MODULE_ID)) {
    SettingsRegistry.registerSection(FotosSettingsSection);
  }
}

export function resolveAcceptSharingPreference(
  values: Partial<FotosSettingsSectionValues> | null | undefined,
): boolean {
  return values?.acceptSharing === true;
}

export function serializeFotosSettings(
  settings: FotosSettings,
  options: { acceptSharing?: boolean } = {},
): FotosSettingsSectionValues {
  return {
    acceptSharing: options.acceptSharing ?? DEFAULT_FOTOS_SECTION_VALUES.acceptSharing,
    faceAnalyticsEnabled: settings.analysis.faceAnalyticsEnabled,
    semanticSearchEnabled: settings.analysis.semanticSearchEnabled,
    defaultMode: settings.storage.defaultMode,
    blobDir: settings.storage.blobDir,
    thumbDir: settings.storage.thumbDir,
    thumbSize: settings.storage.thumbSize,
    quotaMb: settings.storage.quotaMb,
    minCopies: settings.storage.minCopies,
    keepVersionHistory: settings.storage.keepVersionHistory,
    deviceName: settings.device.name,
    gridSize: settings.display.gridSize,
    thumbScale: settings.display.thumbScale,
    sortBy: settings.display.sortBy,
    sortOrder: settings.display.sortOrder,
    skin: normalizeFotosSkin(settings.display.skin),
    colorMode: normalizeFotosColorMode(settings.display.colorMode),
    clusterSensitivity: settings.analysis.clusterSensitivity,
  };
}

export function deserializeFotosSettings(
  values: Partial<FotosSettingsSectionValues> | null | undefined,
): FotosSettings {
  return {
    storage: {
      ...DEFAULT_SETTINGS.storage,
      ...(values?.defaultMode !== undefined ? { defaultMode: values.defaultMode } : {}),
      ...(values?.blobDir !== undefined ? { blobDir: values.blobDir } : {}),
      ...(values?.thumbDir !== undefined ? { thumbDir: values.thumbDir } : {}),
      ...(values?.thumbSize !== undefined ? { thumbSize: values.thumbSize } : {}),
      ...(values?.quotaMb !== undefined ? { quotaMb: values.quotaMb } : {}),
      ...(values?.minCopies !== undefined ? { minCopies: values.minCopies } : {}),
      ...(values?.keepVersionHistory !== undefined
        ? { keepVersionHistory: values.keepVersionHistory === true }
        : {}),
    },
    device: {
      ...DEFAULT_SETTINGS.device,
      ...(values?.deviceName !== undefined ? { name: values.deviceName } : {}),
    },
    display: {
      ...DEFAULT_SETTINGS.display,
      ...(values?.gridSize !== undefined ? { gridSize: values.gridSize } : {}),
      ...(values?.thumbScale !== undefined ? { thumbScale: values.thumbScale } : {}),
      ...(values?.sortBy !== undefined ? { sortBy: values.sortBy } : {}),
      ...(values?.sortOrder !== undefined ? { sortOrder: values.sortOrder } : {}),
      ...(values?.skin !== undefined ? { skin: normalizeFotosSkin(values.skin) } : {}),
      ...(values?.colorMode !== undefined ? { colorMode: normalizeFotosColorMode(values.colorMode) } : {}),
    },
    analysis: {
      ...DEFAULT_SETTINGS.analysis,
      ...(values?.faceAnalyticsEnabled !== undefined
        ? { faceAnalyticsEnabled: values.faceAnalyticsEnabled }
        : {}),
      ...(values?.semanticSearchEnabled !== undefined
        ? { semanticSearchEnabled: values.semanticSearchEnabled }
        : {}),
      ...(values?.clusterSensitivity !== undefined
        ? { clusterSensitivity: values.clusterSensitivity }
        : {}),
    },
  };
}

export function isFotosSectionAtDefaults(
  values: Partial<FotosSettingsSectionValues> | null | undefined,
): boolean {
  const normalized = serializeFotosSettings(
    deserializeFotosSettings(values),
    { acceptSharing: resolveAcceptSharingPreference(values) },
  );
  return Object.entries(DEFAULT_FOTOS_SECTION_VALUES)
    .every(([key, value]) => normalized[key as keyof FotosSettingsSectionValues] === value);
}
