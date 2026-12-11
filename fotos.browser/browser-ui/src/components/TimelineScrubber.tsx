import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    FeedScrollControl,
    GalleryTimelineScale,
    type GalleryTimelineTick,
} from '@refinio/gallery.ui';
import type { PhotoEntry } from '@/types/fotos';

interface DayGroup { date: string; photos: PhotoEntry[] }
interface TimelineScrubberProps {
    scrollRef: React.RefObject<HTMLElement | null>;
    dayGroups: DayGroup[];
    topInset?: number;
    onActiveScrubChange?: (active: boolean) => void;
}

function formatDate(date: string): string {
    const parsed = new Date(`${date}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(undefined, {
        day: 'numeric', month: 'short', year: 'numeric',
    });
}

/** Shared Glue/Fotos floating scroll dock and gallery scale, measured from the rendered days. */
export function TimelineScrubber({ scrollRef, dayGroups, topInset = 0, onActiveScrubChange }: TimelineScrubberProps) {
    const [progress, setProgress] = useState(0);
    const [scrubbing, setScrubbing] = useState(false);
    const [activeDate, setActiveDate] = useState<string | null>(null);
    const [ticks, setTicks] = useState<GalleryTimelineTick[]>([]);
    const dragStateRef = useRef({ dock: false, slider: false });
    const activeScrubRef = useRef(false);
    const onActiveScrubChangeRef = useRef(onActiveScrubChange);
    onActiveScrubChangeRef.current = onActiveScrubChange;

    const syncActiveScrub = useCallback(() => {
        const next = dragStateRef.current.dock || dragStateRef.current.slider;
        if (next === activeScrubRef.current) return;
        activeScrubRef.current = next;
        onActiveScrubChangeRef.current?.(next);
    }, []);

    const handleDockDragChange = useCallback((dragging: boolean) => {
        dragStateRef.current.dock = dragging;
        syncActiveScrub();
    }, [syncActiveScrub]);

    const handleSliderDragChange = useCallback((dragging: boolean) => {
        dragStateRef.current.slider = dragging;
        syncActiveScrub();
    }, [syncActiveScrub]);

    useEffect(() => () => {
        if (activeScrubRef.current) {
            activeScrubRef.current = false;
            onActiveScrubChangeRef.current?.(false);
        }
    }, []);

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        let frame = 0;
        let needsMeasure = true;
        let maximum = 0;
        let lastProgress = Number.NaN;
        let lastDate: string | null | undefined = undefined;
        let positions: Array<{date: string; top: number}> = [];
        const observedSections = new WeakSet<HTMLElement>();
        const update = () => {
            frame = 0;
            const offset = scroller.scrollTop;
            if (needsMeasure) {
                needsMeasure = false;
                maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
                const origin = scroller.getBoundingClientRect().top + scroller.clientTop - offset;
                const sections = scroller.querySelectorAll<HTMLElement>('section[data-date], section[data-gallery-day]');
                positions = Array.from(sections, section => {
                    if (!observedSections.has(section)) {
                        observer.observe(section);
                        observedSections.add(section);
                    }
                    return {
                        date: section.dataset.date ?? section.dataset.galleryDay!,
                        top: section.getBoundingClientRect().top - origin,
                    };
                });
                setTicks(positions.map(section => ({
                    date: section.date,
                    ratio: maximum > 0 ? Math.max(0, Math.min(1, section.top / maximum)) : 0,
                })));
            }
            const nextProgress = maximum > 0 ? offset / maximum : 0;
            if (
                Number.isNaN(lastProgress)
                || nextProgress === 0
                || nextProgress === 1
                || Math.abs(nextProgress - lastProgress) >= 0.0005
            ) {
                lastProgress = nextProgress;
                setProgress(nextProgress);
            }
            let low = 0;
            let high = positions.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (positions[mid].top <= offset + 28) low = mid + 1;
                else high = mid;
            }
            const nextDate = positions[Math.max(0, low - 1)]?.date ?? dayGroups[0]?.date ?? null;
            if (nextDate !== lastDate) {
                lastDate = nextDate;
                setActiveDate(nextDate);
            }
        };
        const requestUpdate = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        const observer = new ResizeObserver(() => {
            needsMeasure = true;
            requestUpdate();
        });
        observer.observe(scroller);
        for (const child of scroller.children) observer.observe(child);
        scroller.addEventListener('scroll', requestUpdate, { passive: true });
        update();
        return () => {
            observer.disconnect();
            scroller.removeEventListener('scroll', requestUpdate);
            cancelAnimationFrame(frame);
        };
    }, [scrollRef, dayGroups]);

    const scrollToTop = useCallback(() => {
        scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }, [scrollRef]);

    const first = dayGroups[0]?.date;
    const last = dayGroups[dayGroups.length - 1]?.date;
    const firstLabel = useMemo(() => first ? formatDate(first) : null, [first]);
    const lastLabel = useMemo(() => last && last !== first ? formatDate(last) : null, [first, last]);
    const label = useMemo(() => activeDate ? formatDate(activeDate) : undefined, [activeDate]);
    if (!dayGroups.some(group => group.photos.length > 0)) return null;

    return (
        <FeedScrollControl
            scrollRef={scrollRef}
            progress={progress}
            topInset={topInset}
            scrubbing={scrubbing}
            onScrubbingChange={setScrubbing}
            onActiveDragChange={handleDockDragChange}
            onScrollToTop={scrollToTop}
            scrubLabel="Scrub gallery"
            scrollToTopLabel="Scroll to top"
        >
            <GalleryTimelineScale
                scrollRef={scrollRef}
                progress={progress}
                label={label}
                ticks={ticks}
                newestLabel={firstLabel}
                oldestLabel={lastLabel}
                textTransform="none"
                onDraggingChange={handleSliderDragChange}
            />
        </FeedScrollControl>
    );
}
