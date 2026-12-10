import {useMemo} from 'react';
import {Platform, StyleSheet, type NativeSyntheticEvent, type ViewProps} from 'react-native';
import {requireNativeView} from 'expo';
import type {FotosTimelineLayout} from '../services/FotosTimelineScrubberModel';

type ScrubEvent = NativeSyntheticEvent<{ratio: number; cancelled: boolean}>;
interface NativeProps extends ViewProps {
    scrollViewTag: number;
    sections: Array<{ratio: number; label: string; shortLabel: string}>;
    ticks: number[];
    dark: boolean;
    onScrubStart: () => void;
    onScrubEnd: (event: ScrubEvent) => void;
}

type ExpoGlobalWithViewConfig = {
    expo?: {
        getViewConfig?: (moduleName: string, viewName?: string) => unknown;
    };
};

let cachedTimelineView: ReturnType<typeof requireNativeView<NativeProps>> | undefined;

export function isNativeFotosTimelineAvailable(): boolean {
    if (Platform.OS !== 'ios') return false;
    try {
        return Boolean((globalThis as ExpoGlobalWithViewConfig).expo?.getViewConfig?.('FotosTimeline'));
    } catch {
        return false;
    }
}

function getTimelineView() {
    if (!isNativeFotosTimelineAvailable()) return undefined;
    if (!cachedTimelineView) {
        try {
            cachedTimelineView = requireNativeView<NativeProps>('FotosTimeline');
        } catch {
            return undefined;
        }
    }
    return cachedTimelineView;
}

export function FotosNativeTimelineScrubber({layout, scrollViewTag, dark, onScrubStart, onScrubEnd}: {
    layout: FotosTimelineLayout;
    scrollViewTag: number | undefined;
    dark: boolean;
    onScrubStart: () => void;
    onScrubEnd: (event: ScrubEvent) => void;
}) {
    const sections = useMemo(() => layout.sections.map(({ratio, label, shortLabel}) => (
        {ratio, label, shortLabel}
    )), [layout.sections]);
    const ticks = useMemo(() => layout.ticks.map(tick => tick.ratio), [layout.ticks]);
    const Timeline = getTimelineView();
    if (!Timeline || !sections.length) return null;
    return <Timeline pointerEvents="box-none" style={styles.overlay} scrollViewTag={scrollViewTag ?? 0} sections={sections} ticks={ticks}
        dark={dark} onScrubStart={onScrubStart} onScrubEnd={onScrubEnd} />;
}

export const styles = StyleSheet.create({
    overlay: {
        ...StyleSheet.absoluteFill,
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 20,
    },
});
