import {afterEach, describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
    os: 'ios' as 'ios' | 'android' | 'web',
    requireNativeView: vi.fn(() => 'NativeFotosTimeline'),
}));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return state.os;
        },
    },
    StyleSheet: {
        absoluteFill: {position: 'absolute', left: 0, right: 0, top: 0, bottom: 0},
        create: <T,>(styles: T) => styles,
    },
}));

vi.mock('expo', () => ({
    requireNativeView: state.requireNativeView,
}));

import {isNativeFotosTimelineAvailable, styles} from './FotosNativeTimelineScrubber';

describe('isNativeFotosTimelineAvailable', () => {
    const originalExpo = (globalThis as {expo?: unknown}).expo;

    afterEach(() => {
        state.os = 'ios';
        (globalThis as {expo?: unknown}).expo = originalExpo;
    });

    it('returns false on iOS when the native FotosTimeline view config is absent', () => {
        (globalThis as {expo?: unknown}).expo = {
            getViewConfig: () => null,
        };
        expect(isNativeFotosTimelineAvailable()).toBe(false);
    });

    it('returns true on iOS when FotosTimeline is registered', () => {
        (globalThis as {expo?: unknown}).expo = {
            getViewConfig: (name: string) => (name === 'FotosTimeline' ? {validAttributes: {}} : null),
        };
        expect(isNativeFotosTimelineAvailable()).toBe(true);
    });

    it('returns false on non-iOS platforms even if getViewConfig exists', () => {
        state.os = 'android';
        (globalThis as {expo?: unknown}).expo = {
            getViewConfig: () => ({validAttributes: {}}),
        };
        expect(isNativeFotosTimelineAvailable()).toBe(false);
    });

    it('lays out the native timeline overlay as an absolute full-container overlay', () => {
        expect(styles.overlay).toMatchObject({
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            zIndex: 20,
        });
    });
});
