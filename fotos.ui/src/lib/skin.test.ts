import {describe, expect, it} from 'vitest';
import {
    DEFAULT_FOTOS_COLOR_MODE,
    DEFAULT_FOTOS_SKIN,
    FOTOS_MODE_STORAGE_KEY,
    FOTOS_SKIN_STORAGE_KEY,
    LEGACY_FOTOS_THEME_STORAGE_KEY,
    normalizeFotosColorMode,
    normalizeFotosSkin,
    readStoredSkinPreferences,
    resolveEffectiveColorMode,
    writeStoredSkinPreferences,
} from './skin.js';
import type {SettingsStorage} from './settings.js';

class MemoryStorage implements SettingsStorage {
    private readonly values = new Map<string, string>();

    getItem(key: string): string | null {
        return this.values.get(key) ?? null;
    }

    setItem(key: string, value: string): void {
        this.values.set(key, value);
    }
}

describe('skin helpers', () => {
    it('normalizes unknown skin and color mode values to warm ONE defaults', () => {
        expect(normalizeFotosSkin('unknown')).toBe(DEFAULT_FOTOS_SKIN);
        expect(normalizeFotosSkin('fotos-darkroom')).toBe('fotos-darkroom');
        expect(normalizeFotosSkin('fotos-tv')).toBe('fotos-tv');
        expect(normalizeFotosColorMode('auto')).toBe(DEFAULT_FOTOS_COLOR_MODE);
        expect(normalizeFotosColorMode('dark')).toBe('dark');
        expect(normalizeFotosColorMode('light')).toBe('light');
    });

    it('resolves system color mode from media preference', () => {
        expect(resolveEffectiveColorMode('system', false)).toBe('light');
        expect(resolveEffectiveColorMode('system', true)).toBe('dark');
        expect(resolveEffectiveColorMode('light', true)).toBe('light');
        expect(resolveEffectiveColorMode('dark', false)).toBe('dark');
    });

    it('round-trips skin preferences and honors legacy fotos-theme key', () => {
        const storage = new MemoryStorage();
        storage.setItem(LEGACY_FOTOS_THEME_STORAGE_KEY, 'dark');
        expect(readStoredSkinPreferences(storage)).toEqual({colorMode: 'dark'});

        writeStoredSkinPreferences('fotos-darkroom', 'light', storage);
        expect(storage.getItem(FOTOS_SKIN_STORAGE_KEY)).toBe('fotos-darkroom');
        expect(storage.getItem(FOTOS_MODE_STORAGE_KEY)).toBe('light');
        expect(readStoredSkinPreferences(storage)).toEqual({
            skin: 'fotos-darkroom',
            colorMode: 'light',
        });
    });
});
