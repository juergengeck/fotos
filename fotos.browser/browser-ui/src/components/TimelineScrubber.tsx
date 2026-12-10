import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PhotoEntry } from '@/types/fotos';
import { FeedScrollControl } from './FeedScrollControl';
import { GalleryTimelineSlider } from './GalleryTimelineSlider';

interface DayGroup { date: string; photos: PhotoEntry[] }
interface TimelineScrubberProps {
    scrollRef: React.RefObject<HTMLElement | null>;
    dayGroups: DayGroup[];
    topInset?: number;
}
interface DayTick { date: string; ratio: number }

function formatDate(date: string): string {
    const parsed = new Date(`${date}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(undefined, {
        day: 'numeric', month: 'short', year: 'numeric',
    });
}

/** Glue's floating scroll dock and gallery scale, measured from the rendered days. */
export function TimelineScrubber({ scrollRef, dayGroups, topInset = 0 }: TimelineScrubberProps) {
    const [progress, setProgress] = useState(0);
    const [scrubbing, setScrubbing] = useState(false);
    const [activeDate, setActiveDate] = useState<string | null>(null);
    const [ticks, setTicks] = useState<DayTick[]>([]);

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        let frame = 0;
        let needsMeasure = true;
        let maximum = 0;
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
            setProgress(maximum > 0 ? offset / maximum : 0);
            let low = 0;
            let high = positions.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (positions[mid].top <= offset + 28) low = mid + 1;
                else high = mid;
            }
            setActiveDate(positions[Math.max(0, low - 1)]?.date ?? dayGroups[0]?.date ?? null);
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
    const firstLabel = useMemo(() => first && formatDate(first), [first]);
    const lastLabel = useMemo(() => last && last !== first && formatDate(last), [first, last]);
    const tickMarks = useMemo(() => ticks.map((tick, index) => (
        <div key={`${tick.date}-${index}`} className="absolute left-1/2 w-2.5 h-px bg-ink-muted/60 rounded-full"
            style={{ top: `${tick.ratio * 100}%`, transform: 'translate(-50%, -50%)' }} />
    )), [ticks]);
    const label = useMemo(() => activeDate ? formatDate(activeDate) : undefined, [activeDate]);
    if (!dayGroups.some(group => group.photos.length > 0)) return null;

    return (
        <FeedScrollControl scrollRef={scrollRef} progress={progress} topInset={topInset}
            scrubbing={scrubbing} onScrubbingChange={setScrubbing} onScrollToTop={scrollToTop}>
            <div className="flex flex-col items-center gap-1.5 min-w-11 text-ink-muted select-none pointer-events-none">
                {label && <div className="max-w-28 text-[11px] leading-tight text-center font-medium text-ink">{label}</div>}
                {firstLabel && <span className="text-[10px] opacity-80">{firstLabel}</span>}
                <GalleryTimelineSlider scrollRef={scrollRef} progress={progress} label={label}>
                    <div className="absolute inset-y-0 w-px bg-line" />
                    {tickMarks}
                </GalleryTimelineSlider>
                {lastLabel && <span className="text-[10px] opacity-80">{lastLabel}</span>}
            </div>
        </FeedScrollControl>
    );
}
