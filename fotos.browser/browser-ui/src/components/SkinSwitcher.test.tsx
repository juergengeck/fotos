// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkinSwitcher } from './SkinSwitcher.js';

describe('SkinSwitcher', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    });

    it('renders ONE, Darkroom, and Cinema skins and emits changes in panel variant', () => {
        const onSkinChange = vi.fn();
        const onColorModeChange = vi.fn();

        act(() => root.render(
            <SkinSwitcher
                skin="one-app"
                colorMode="system"
                onSkinChange={onSkinChange}
                onColorModeChange={onColorModeChange}
            />,
        ));

        const buttons = Array.from(container.querySelectorAll('button'));
        const oneBtn = buttons.find(btn => btn.textContent?.trim() === 'ONE');
        const darkroomBtn = buttons.find(btn => btn.textContent?.trim() === 'Darkroom');
        const cinemaBtn = buttons.find(btn => btn.textContent?.trim() === 'Cinema');
        const darkBtn = buttons.find(btn => btn.textContent?.trim() === 'Dark');

        expect(oneBtn?.getAttribute('aria-pressed')).toBe('true');
        expect(darkroomBtn?.getAttribute('aria-pressed')).toBe('false');
        expect(cinemaBtn?.getAttribute('aria-pressed')).toBe('false');

        act(() => darkroomBtn?.click());
        expect(onSkinChange).toHaveBeenCalledWith('fotos-darkroom');

        act(() => darkBtn?.click());
        expect(onColorModeChange).toHaveBeenCalledWith('dark');
    });

    it('cycles color mode in compact variant', () => {
        const onSkinChange = vi.fn();
        const onColorModeChange = vi.fn();

        act(() => root.render(
            <SkinSwitcher
                variant="compact"
                skin="one-app"
                colorMode="system"
                onSkinChange={onSkinChange}
                onColorModeChange={onColorModeChange}
            />,
        ));

        const modeBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Color mode: Auto"]');
        act(() => modeBtn?.click());
        expect(onColorModeChange).toHaveBeenCalledWith('light');
    });
});
