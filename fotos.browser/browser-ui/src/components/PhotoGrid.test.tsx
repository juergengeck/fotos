// @vitest-environment jsdom
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {PhotoGrid} from './PhotoGrid.js';
import type {PhotoEntry} from '@/types/fotos';

const photo: PhotoEntry = {
    hash: 'one', name: 'group.jpg', managed: 'reference', tags: [], addedAt: '2026-10-01', size: 1,
    exif: {width: 1200, height: 800},
    faces: {count: 2, bboxes: [[100, 200, 200, 350], [600, 100, 700, 250]], scores: [1, 1], embeddings: null, crops: []},
};

describe('PhotoGrid sparse results and face highlights', () => {
    let container: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
        (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        Object.defineProperty(container, 'clientHeight', {value: 700});
        document.body.append(container);
        root = createRoot(container);
        vi.stubGlobal('ResizeObserver', class {observe() {} disconnect() {}});
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1300);
    });
    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });
    it('enlarges a lone photo and outlines only the selected face in original coordinates', async () => {
        const onPhotoClick = vi.fn();
        await act(async () => root.render(<PhotoGrid
            dayGroups={[{date: '2026-10-01', photos: [photo]}]} photos={[photo]} thumbScale={160}
            getThumbUrl={async () => 'thumb.jpg'} onPhotoClick={onPhotoClick}
            getHighlightedFaceIndices={() => [1]}
        />));
        expect((container.querySelector('[data-photo-grid]') as HTMLElement).style.gridTemplateColumns).toContain('668px');
        const image = container.querySelector('img')!;
        expect(image.className).toContain('object-contain');
        act(() => image.dispatchEvent(new Event('load')));
        const overlay = container.querySelector('svg')!;
        expect(overlay.getAttribute('viewBox')).toBe('0 0 1200 800');
        const boxes = overlay.querySelectorAll('rect');
        expect(boxes).toHaveLength(1);
        expect(boxes[0].getAttribute('data-face-index')).toBe('1');
        expect(boxes[0].getAttribute('x')).toBe('600');
        expect(boxes[0].getAttribute('width')).toBe('100');
        expect(boxes[0].getAttribute('height')).toBe('150');
        act(() => container.querySelector<HTMLButtonElement>('[data-photo-index]')!.click());
        expect(onPhotoClick).toHaveBeenCalledWith(0);
    });
    it('keeps normal thumbnail sizing for larger result sets without face selection', async () => {
        const photos = Array.from({length: 9}, (_, i) => ({...photo, hash: String(i)}));
        await act(async () => root.render(<PhotoGrid
            dayGroups={[{date: '2026-10-01', photos}]} photos={photos} thumbScale={160}
            getThumbUrl={async () => 'thumb.jpg'} onPhotoClick={vi.fn()}
        />));
        expect((container.querySelector('[data-photo-grid]') as HTMLElement).style.gridTemplateColumns).toContain('160px');
        expect(container.querySelector('img')!.className).toContain('object-cover');
        expect(container.querySelector('svg')).toBeNull();
    });
    it('mounts and resolves only nearby rows in a large gallery, then resolves the new scroll window', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
        vi.stubGlobal('cancelAnimationFrame', clearTimeout);
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return {top: this === container ? 0 : -container.scrollTop, left: 0, right: 1300, bottom: 700,
                width: 1300, height: 700, x: 0, y: 0, toJSON() {}};
        });
        const photos = Array.from({length: 10000}, (_, i) => ({...photo, hash: String(i)}));
        const getThumbUrl = vi.fn(async (entry: PhotoEntry) => `thumb-${entry.hash}.jpg`);
        await act(async () => root.render(<PhotoGrid dayGroups={[{date: '2026-10-01', photos}]}
            photos={photos} thumbScale={160} getThumbUrl={getThumbUrl} onPhotoClick={vi.fn()} />));
        expect(container.querySelectorAll('[data-photo-index]').length).toBeLessThan(100);
        expect(getThumbUrl.mock.calls.length).toBeLessThan(100);
        const firstWindowCalls = getThumbUrl.mock.calls.length;
        await act(async () => {
            container.scrollTop = 50000;
            container.dispatchEvent(new Event('scroll'));
            await new Promise(resolve => setTimeout(resolve, 10));
        });
        expect(container.querySelector('[data-photo-index="0"]')).toBeNull();
        expect(Number(container.querySelector('[data-photo-index]')?.getAttribute('data-photo-index'))).toBeGreaterThan(1000);
        expect(container.querySelectorAll('[data-photo-index]').length).toBeLessThan(100);
        expect(getThumbUrl.mock.calls.length - firstWindowCalls).toBeLessThan(100);
    });
    it('catches a failed thumbnail request and retries when the entry changes', async () => {
        const getThumbUrl = vi.fn().mockRejectedValueOnce(new Error('Permission denied')).mockResolvedValue('retry.jpg');
        const render = (entry: PhotoEntry) => root.render(<PhotoGrid dayGroups={[{date: '2026-10-01', photos: [entry]}]}
            photos={[entry]} thumbScale={160} getThumbUrl={getThumbUrl} onPhotoClick={vi.fn()} />);
        await act(async () => render(photo));
        expect(container.querySelector('img')).toBeNull();
        await act(async () => render({...photo, thumb: 'ready.jpg'}));
        expect(container.querySelector('img')?.getAttribute('src')).toBe('retry.jpg');
    });

    it('renders cached Map hits synchronously and defers cold thumbnail loads while scrubbing', async () => {
        const cachedPhoto = {...photo, hash: 'cached'};
        const coldPhoto = {...photo, hash: 'cold'};
        const photos = [cachedPhoto, coldPhoto];
        const thumbMap = new Map<string, string>([['cached', 'blob:cached']]);
        const getCachedThumbUrl = (entry: PhotoEntry) => thumbMap.get(entry.hash) ?? null;
        const getThumbUrl = vi.fn(async (entry: PhotoEntry) => `blob:${entry.hash}`);

        await act(async () => root.render(<PhotoGrid
            dayGroups={[{date: '2026-10-01', photos}]}
            photos={photos}
            thumbScale={160}
            getCachedThumbUrl={getCachedThumbUrl}
            getThumbUrl={getThumbUrl}
            scrubbing={true}
            onPhotoClick={vi.fn()}
        />));

        // Cached tile paints synchronously without calling async getThumbUrl; cold tile defers while scrubbing.
        expect(container.querySelectorAll('img')).toHaveLength(1);
        expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:cached');
        expect(getThumbUrl).not.toHaveBeenCalled();

        await act(async () => root.render(<PhotoGrid
            dayGroups={[{date: '2026-10-01', photos}]}
            photos={photos}
            thumbScale={160}
            getCachedThumbUrl={getCachedThumbUrl}
            getThumbUrl={getThumbUrl}
            scrubbing={false}
            onPhotoClick={vi.fn()}
        />));

        expect(getThumbUrl).toHaveBeenCalledTimes(1);
        expect(getThumbUrl.mock.calls[0][0].hash).toBe('cold');
        expect(container.querySelectorAll('img')).toHaveLength(2);
    });

});
