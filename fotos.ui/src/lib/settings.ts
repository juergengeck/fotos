import {DEFAULT_SETTINGS, type FotosSettings} from '../types/fotos.js';
import {
    normalizeFotosColorMode,
    normalizeFotosSkin,
    readStoredSkinPreferences,
    writeStoredSkinPreferences,
} from './skin.js';

export interface SettingsStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export const DEFAULT_SETTINGS_STORAGE_KEY = 'fotos_settings';

export function mergeFotosSettings(saved: Partial<FotosSettings> | null | undefined): FotosSettings {
    const mergedDisplay = {
        ...DEFAULT_SETTINGS.display,
        ...(saved?.display ?? {}),
    };
    return {
        storage: {
            ...DEFAULT_SETTINGS.storage,
            ...(saved?.storage ?? {}),
        },
        device: {
            ...DEFAULT_SETTINGS.device,
            ...(saved?.device ?? {}),
        },
        display: {
            ...mergedDisplay,
            skin: normalizeFotosSkin(mergedDisplay.skin),
            colorMode: normalizeFotosColorMode(mergedDisplay.colorMode),
        },
        analysis: {
            ...DEFAULT_SETTINGS.analysis,
            ...(saved?.analysis ?? {}),
        },
    };
}

export function loadFotosSettings(
    storage: SettingsStorage | null | undefined = globalThis.localStorage,
    storageKey = DEFAULT_SETTINGS_STORAGE_KEY
): FotosSettings {
    const sharedSkin = readStoredSkinPreferences(storage);
    try {
        const raw = storage?.getItem(storageKey);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<FotosSettings>;
            return mergeFotosSettings({
                ...parsed,
                display: {
                    ...(parsed.display ?? {}),
                    ...(sharedSkin.skin ? {skin: sharedSkin.skin} : {}),
                    ...(sharedSkin.colorMode ? {colorMode: sharedSkin.colorMode} : {}),
                } as FotosSettings['display'],
            });
        }
    } catch {
        // Ignore malformed or unavailable local storage.
    }

    return mergeFotosSettings(
        sharedSkin.skin || sharedSkin.colorMode
            ? {
                display: {
                    ...DEFAULT_SETTINGS.display,
                    ...(sharedSkin.skin ? {skin: sharedSkin.skin} : {}),
                    ...(sharedSkin.colorMode ? {colorMode: sharedSkin.colorMode} : {}),
                },
            }
            : null,
    );
}

export function saveFotosSettings(
    settings: FotosSettings,
    storage: SettingsStorage | null | undefined = globalThis.localStorage,
    storageKey = DEFAULT_SETTINGS_STORAGE_KEY
): void {
    storage?.setItem(storageKey, JSON.stringify(settings));
    writeStoredSkinPreferences(settings.display.skin, settings.display.colorMode, storage);
}
