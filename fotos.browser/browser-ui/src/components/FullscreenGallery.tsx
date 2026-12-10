import {useCallback, useEffect, useRef, useState, type RefObject} from 'react';
import {Image, Maximize2, Minimize2} from 'lucide-react';
import {getMediaPlaybackKind} from '@refinio/media.core/media-types';
import {InlineMediaPlayer} from './InlineMediaPlayer.js';
import type {PhotoEntry} from '@/types/fotos';

interface FullscreenGalleryProps {
    dayGroups: Array<{date: string; photos: PhotoEntry[]}>;
    scrollRef: RefObject<HTMLElement | null>;
    getThumbUrl: (photo: PhotoEntry) => Promise<string | null>;
    getFileUrl: (path: string) => Promise<string>;
    onPhotoClick: (index: number) => void;
}

/** Glue's immersive stream: full-width, uncropped media without grid gutters. */
export function FullscreenGallery({dayGroups, scrollRef, getThumbUrl, getFileUrl, onPhotoClick}: FullscreenGalleryProps) {
    const [playingHash, setPlayingHash] = useState<string | null>(null);
    const stopPlayback = useCallback(() => setPlayingHash(null), []);
    useEffect(() => {
        if (!dayGroups.some(group => group.photos.some(photo => photo.hash === playingHash))) stopPlayback();
    }, [dayGroups, playingHash, stopPlayback]);
    let flatIndex = 0;
    return (
        <main data-fullscreen-gallery="true" aria-label="Fullscreen images">
            {dayGroups.map(group => {
                const startIndex = flatIndex;
                flatIndex += group.photos.length;
                return (
                    <section key={group.date} data-gallery-day={group.date} data-date={group.date}>
                        {group.photos.map((photo, index) => (
                            <FullscreenPhoto
                                key={photo.hash}
                                photo={photo}
                                index={startIndex + index}
                                scrollRef={scrollRef}
                                getThumbUrl={getThumbUrl}
                                getFileUrl={getFileUrl}
                                onOpen={() => { stopPlayback(); onPhotoClick(startIndex + index); }}
                                playing={playingHash === photo.hash}
                                onPlay={() => setPlayingHash(photo.hash)}
                                onStop={stopPlayback}
                            />
                        ))}
                    </section>
                );
            })}
        </main>
    );
}

function FullscreenPhoto({photo, index, scrollRef, getThumbUrl, getFileUrl, onOpen, playing, onPlay, onStop}: {
    photo: PhotoEntry;
    index: number;
    scrollRef: RefObject<HTMLElement | null>;
    getThumbUrl: FullscreenGalleryProps['getThumbUrl'];
    getFileUrl: FullscreenGalleryProps['getFileUrl'];
    onOpen: () => void;
    playing: boolean;
    onPlay: () => void;
    onStop: () => void;
}) {
    const cardRef = useRef<HTMLDivElement>(null);
    const [src, setSrc] = useState<string | null>(null);
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
    const [failedSrc, setFailedSrc] = useState<string | null>(null);
    const loaded = src !== null && loadedSrc === src;
    const failed = src !== null && failedSrc === src;
    const mediaKind = getMediaPlaybackKind(photo.name, photo.mimeType);

    useEffect(() => {
        let generation = 0;
        let nearby = false;
        setSrc(null);
        const load = () => {
            if (nearby) return;
            nearby = true;
            const current = ++generation;
            let originalResolved = false;
            void getThumbUrl(photo).then(url => {
                if (current === generation && !originalResolved && url) setSrc(url);
            }).catch(() => {});
            if (mediaKind === 'image' && photo.sourcePath) {
                void getFileUrl(photo.sourcePath).then(url => {
                    if (current !== generation) return;
                    originalResolved = true;
                    setSrc(url);
                }).catch(() => {});
            }
        };
        const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
            if (entries[entries.length - 1]?.isIntersecting) load();
            else if (nearby) {
                nearby = false;
                generation++;
                setSrc(null);
            }
        }, {root: scrollRef.current, rootMargin: '100% 0px'});
        if (observer && cardRef.current) observer.observe(cardRef.current);
        else load();
        return () => {
            generation++;
            observer?.disconnect();
        };
    }, [getFileUrl, getThumbUrl, mediaKind, photo, scrollRef]);

    useEffect(() => {
        if (!playing || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => !entry.isIntersecting)) onStop();
        }, {root: scrollRef.current});
        if (cardRef.current) observer.observe(cardRef.current);
        return () => observer.disconnect();
    }, [playing, onStop, scrollRef]);

    const width = photo.exif?.width;
    const height = photo.exif?.height;
    return (
        <div
            ref={cardRef}
            title={photo.name}
            className="relative block w-full cursor-zoom-in overflow-hidden border-0 bg-media-stage p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
            style={{aspectRatio: !loaded || failed ? width && height ? `${width} / ${height}` : '1 / 1' : undefined}}
        >
            <button type="button" data-photo-index={index} onClick={onOpen}
                aria-label={`Open ${photo.name}`}
                className="absolute inset-0 z-10 w-full border-0 bg-transparent p-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" />
            {src && !failed && (
                <img
                    key={src}
                    src={src}
                    alt={photo.name}
                    loading="lazy"
                    onLoad={() => setLoadedSrc(src)}
                    onError={() => setFailedSrc(src)}
                    className={`block h-auto w-full object-contain transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
                />
            )}
            {(!src || !loaded || failed) && (
                <span className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white/55">
                    {photo.name}
                </span>
            )}
            {playing && (
                <div className="absolute inset-0 z-20" data-inline-playback>
                    <InlineMediaPlayer photo={photo} getFileUrl={getFileUrl} />
                </div>
            )}
            {mediaKind !== 'image' && (
                <div className="absolute right-2 top-2 z-30 flex gap-2" data-media-controls onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
                    <button type="button" aria-label={`${playing ? 'Stop' : 'Play'} ${photo.name}`}
                        onClick={playing ? onStop : onPlay}
                        className="min-h-11 min-w-11 rounded bg-black/80 px-3 py-2 text-sm text-white focus-visible:ring-2 focus-visible:ring-white">
                        {playing ? 'Stop' : 'Play'}
                    </button>
                    <button type="button" aria-label={`Open viewer: ${photo.name}`} onClick={onOpen}
                        className="min-h-11 min-w-11 rounded bg-black/80 px-3 py-2 text-sm text-white focus-visible:ring-2 focus-visible:ring-white">
                        Open viewer
                    </button>
                </div>
            )}
        </div>
    );
}

export function GallerySurfaceSwitcher({fullscreen, onChange}: {fullscreen: boolean; onChange: (fullscreen: boolean) => void}) {
    return (
        <div role="group" aria-label="Gallery view" className="inline-flex items-center gap-0.5 rounded-full border border-line bg-elevated/90 p-0.5 shadow-card backdrop-blur-sm">
            <button type="button" aria-label="Show images" aria-pressed={!fullscreen} title="Show images" onClick={() => onChange(false)} className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${!fullscreen ? 'bg-accent-soft text-accent' : 'text-ink-muted hover:text-ink'}`}>
                <Image aria-hidden="true" size={17} />
            </button>
            <button type="button" aria-label="Show images fullscreen" aria-pressed={fullscreen} title="Show images fullscreen" onClick={() => onChange(true)} className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${fullscreen ? 'bg-accent-soft text-accent' : 'text-ink-muted hover:text-ink'}`}>
                <Maximize2 aria-hidden="true" size={17} />
            </button>
        </div>
    );
}

export function FullscreenGalleryExit({onExit}: {onExit: () => void}) {
    return (
        <button type="button" autoFocus onClick={onExit} aria-label="Exit fullscreen images" title="Exit fullscreen images (Escape)" className="absolute right-3 top-3 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/60 text-white shadow-lg backdrop-blur-sm" style={{top: 'calc(12px + env(safe-area-inset-top, 0px))', right: 'calc(12px + env(safe-area-inset-right, 0px))'}}>
            <Minimize2 aria-hidden="true" size={19} />
        </button>
    );
}
