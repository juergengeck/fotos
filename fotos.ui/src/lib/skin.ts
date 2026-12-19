import type {FotosColorMode, FotosSkin} from '../types/fotos.js';
import type {SettingsStorage} from './settings.js';

export const FOTOS_SKIN_STORAGE_KEY = 'fotos-skin';
export const FOTOS_MODE_STORAGE_KEY = 'fotos-mode';
export const LEGACY_FOTOS_THEME_STORAGE_KEY = 'fotos-theme';

export const DEFAULT_FOTOS_SKIN: FotosSkin = 'one-app';
export const DEFAULT_FOTOS_COLOR_MODE: FotosColorMode = 'system';

export interface FotosSkinDefinition {
    id: FotosSkin;
    label: string;
    description: string;
    themeColorLight: string;
    themeColorDark: string;
}

export const FOTOS_SKINS: readonly FotosSkinDefinition[] = [
    {
        id: 'one-app',
        label: 'ONE',
        description: 'Warm paper & logo red CI shared with the native apps',
        themeColorLight: '#faf8f5',
        themeColorDark: '#181410',
    },
    {
        id: 'fotos-darkroom',
        label: 'Darkroom',
        description: 'Neutral charcoal & gallery white with coral accent',
        themeColorLight: '#fafafa',
        themeColorDark: '#111111',
    },
    {
        id: 'fotos-tv',
        label: 'Cinema',
        description: 'Slate navy & logo red focus for cinema viewing',
        themeColorLight: '#f2f6f8',
        themeColorDark: '#0b141d',
    },
] as const;

export const FOTOS_COLOR_MODES: readonly {id: FotosColorMode; label: string}[] = [
    {id: 'system', label: 'Auto'},
    {id: 'light', label: 'Light'},
    {id: 'dark', label: 'Dark'},
] as const;

export function normalizeFotosSkin(value: unknown): FotosSkin {
    if (value === 'one-app' || value === 'fotos-darkroom' || value === 'fotos-tv') {
        return value;
    }
    return DEFAULT_FOTOS_SKIN;
}

export function normalizeFotosColorMode(value: unknown): FotosColorMode {
    if (value === 'system' || value === 'light' || value === 'dark') {
        return value;
    }
    return DEFAULT_FOTOS_COLOR_MODE;
}

export function getFotosSkinDefinition(skin: FotosSkin): FotosSkinDefinition {
    return FOTOS_SKINS.find(item => item.id === skin) ?? FOTOS_SKINS[0];
}

export function resolveEffectiveColorMode(
    colorMode: FotosColorMode,
    prefersDark: boolean,
): 'light' | 'dark' {
    if (colorMode === 'light' || colorMode === 'dark') {
        return colorMode;
    }
    return prefersDark ? 'dark' : 'light';
}

export function readStoredSkinPreferences(
    storage: SettingsStorage | null | undefined = globalThis.localStorage,
): {skin?: FotosSkin; colorMode?: FotosColorMode} {
    if (!storage) {
        return {};
    }
    try {
        const rawSkin = storage.getItem(FOTOS_SKIN_STORAGE_KEY);
        const rawMode = storage.getItem(FOTOS_MODE_STORAGE_KEY)
            ?? storage.getItem(LEGACY_FOTOS_THEME_STORAGE_KEY);
        const result: {skin?: FotosSkin; colorMode?: FotosColorMode} = {};
        if (rawSkin === 'one-app' || rawSkin === 'fotos-darkroom' || rawSkin === 'fotos-tv') {
            result.skin = rawSkin;
        }
        if (rawMode === 'system' || rawMode === 'light' || rawMode === 'dark') {
            result.colorMode = rawMode;
        }
        return result;
    } catch {
        return {};
    }
}

export function writeStoredSkinPreferences(
    skin: FotosSkin,
    colorMode: FotosColorMode,
    storage: SettingsStorage | null | undefined = globalThis.localStorage,
): void {
    if (!storage) {
        return;
    }
    try {
        storage.setItem(FOTOS_SKIN_STORAGE_KEY, normalizeFotosSkin(skin));
        storage.setItem(FOTOS_MODE_STORAGE_KEY, normalizeFotosColorMode(colorMode));
    } catch {
        // Ignore unavailable storage (e.g. private browsing restrictions).
    }
}

export function applyFotosSkinToDocument(
    skin: FotosSkin,
    colorMode: FotosColorMode,
    doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): 'light' | 'dark' {
    const normalizedSkin = normalizeFotosSkin(skin);
    const normalizedMode = normalizeFotosColorMode(colorMode);
    const prefersDark = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const effectiveMode = resolveEffectiveColorMode(normalizedMode, prefersDark);

    if (doc?.documentElement) {
        const root = doc.documentElement;
        root.setAttribute('data-skin', normalizedSkin);
        root.setAttribute('data-mode', normalizedMode);
        root.classList.toggle('dark', effectiveMode === 'dark');

        const def = getFotosSkinDefinition(normalizedSkin);
        const themeColor = effectiveMode === 'dark' ? def.themeColorDark : def.themeColorLight;
        let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])')
            ?? doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
        if (!meta && doc.head) {
            meta = doc.createElement('meta');
            meta.name = 'theme-color';
            doc.head.appendChild(meta);
        }
        if (meta) {
            meta.removeAttribute('media');
            meta.content = themeColor;
        }
    }

    return effectiveMode;
}
