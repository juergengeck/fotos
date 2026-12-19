// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { File as NodeFile, Blob as NodeBlob } from 'node:buffer';
import type { IngestDirectoryOptions, IngestProgress, IngestedEntry } from '@/lib/browserIngest';
import type { PhotoEntry } from '@/types/fotos';

const File = NodeFile as unknown as typeof globalThis.File;
const Blob = NodeBlob as unknown as typeof globalThis.Blob;

const harness = vi.hoisted(() => ({
    states: [] as unknown[],
    refs: [] as Array<{ current: unknown }>,
    ingestImpl: null as null | ((
        handle: FileSystemDirectoryHandle,
        onProgress?: (progress: IngestProgress) => void,
        faceWorker?: unknown,
        options?: IngestDirectoryOptions,
    ) => Promise<number>),
    ingestCalls: [] as Array<{ handle: FileSystemDirectoryHandle; faceWorker: unknown; options?: IngestDirectoryOptions }>,
    faceAnalyze: vi.fn(),
    createFaceWorkerCalls: 0,
}));

vi.mock('react', () => ({
    useState: (initial: unknown) => {
        const index = harness.states.length;
        harness.states.push(typeof initial === 'function' ? (initial as () => unknown)() : initial);
        const setState = (next: unknown) => {
            harness.states[index] = typeof next === 'function'
                ? (next as (prev: unknown) => unknown)(harness.states[index])
                : next;
        };
        return [harness.states[index], setState];
    },
    useRef: (initial: unknown) => {
        const ref = { current: initial };
        harness.refs.push(ref);
        return ref;
    },
    useCallback: (value: unknown) => value,
    useMemo: (factory: () => unknown) => factory(),
    useEffect: () => {},
}));

vi.mock('@/lib/browserIngest', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/browserIngest')>();
    return {
        ...actual,
        ingestDirectory: vi.fn(async (
            handle: FileSystemDirectoryHandle,
            onProgress?: (progress: IngestProgress) => void,
            faceWorker?: unknown,
            options?: IngestDirectoryOptions,
        ) => {
            harness.ingestCalls.push({ handle, faceWorker, options });
            if (harness.ingestImpl) {
                return harness.ingestImpl(handle, onProgress, faceWorker, options);
            }
            return 0;
        }),
    };
});

vi.mock('@/lib/faceWorkerClient', () => ({
    createFaceWorker: vi.fn(() => {
        harness.createFaceWorkerCalls += 1;
        return {
            ready: Promise.resolve(),
            handle: { analyze: harness.faceAnalyze },
            terminate: vi.fn(),
        };
    }),
}));

vi.mock('@/lib/fotos-sync', () => ({
    syncPhotosToOneCore: vi.fn(async () => {}),
    listenForFotosUpdates: vi.fn(() => () => {}),
    extractThumbUrlFromEntry: vi.fn(),
}));
vi.mock('@/lib/analysis-variants', () => ({ extractRemoteAnalysis: vi.fn(async () => ({})) }));
vi.mock('@/lib/platform', () => ({ isMobile: () => false }));
vi.mock('@/lib/hangTrace', () => ({ traceHang: vi.fn() }));
vi.mock('@/workers/face.worker.ts?worker&url', () => ({ default: 'face-worker' }));
vi.mock('@/workers/semantic.worker.ts?worker&url', () => ({ default: 'semantic-worker' }));

import { useFolderAccess, type ManagedFolder } from './useFolderAccess';

class MemoryFileHandle {
    readonly kind = 'file';
    content: Blob | string | null = null;
    constructor(readonly name: string) {}
    async getFile(): Promise<File> {
        return this.content instanceof File ? this.content : new File([this.content ?? ''], this.name);
    }
    async createWritable() {
        return {
            write: async (data: Blob | string) => { this.content = data; },
            close: async () => {},
        };
    }
}

class MemoryDirectoryHandle {
    readonly kind = 'directory';
    readonly directories = new Map<string, MemoryDirectoryHandle>();
    readonly files = new Map<string, MemoryFileHandle>();
    constructor(readonly name: string) {}
    async isSameEntry(other: unknown): Promise<boolean> {
        return other === this;
    }
    async *entries() {
        yield* this.files.entries();
        yield* this.directories.entries();
    }
    async getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<MemoryDirectoryHandle> {
        const existing = this.directories.get(name);
        if (existing) return existing;
        if (!options.create) throw new DOMException(`Directory not found: ${name}`, 'NotFoundError');
        const next = new MemoryDirectoryHandle(name);
        this.directories.set(name, next);
        return next;
    }
    async getFileHandle(name: string, options: { create?: boolean } = {}): Promise<MemoryFileHandle> {
        const existing = this.files.get(name);
        if (existing) return existing;
        if (!options.create) throw new DOMException(`File not found: ${name}`, 'NotFoundError');
        const next = new MemoryFileHandle(name);
        this.files.set(name, next);
        return next;
    }
}

function makeIndexHtml(names: string[]): string {
    const rows = names.map((name, index) => (
        `<tr class="fs-entry" data-size-bytes="123" data-mime="image/jpeg" data-content-hash="${String(index + 1).repeat(64).slice(0, 64)}" data-stream-id="stream-${name}" data-thumb="thumbs/${name}.jpg"><td class="fs-name"><a href="../${name}">${name}</a></td></tr>`
    )).join('\n');
    return `<!DOCTYPE html><html><body><article class="fs-node" data-scanned="2026-12-19T00:00:00.000Z"><table><tbody>${rows}</tbody></table></article></body></html>`;
}

function createDeferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function flushMicrotasks(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

function createHarness() {
    harness.states = [];
    harness.refs = [];
    const access = useFolderAccess({ faceAnalyticsEnabled: true });
    return {
        access,
        getFolders: () => harness.states[3] as Array<{ id: string; label: string; entries: PhotoEntry[]; isCurrent: boolean; selected?: boolean; ingesting?: boolean }>,
        getEntries: () => harness.states[4] as PhotoEntry[],
        getIsOpen: () => harness.states[1] as boolean,
        getManagedFolders: (): ManagedFolder[] => (
            (harness.states[3] as Array<{ id: string; label: string; entries: PhotoEntry[]; isCurrent: boolean; selected?: boolean; ingesting?: boolean }>)
                .map(folder => ({
                    id: folder.id,
                    name: folder.label,
                    entryCount: folder.entries.length,
                    isCurrent: folder.isCurrent,
                    selected: folder.selected !== false,
                    ...(folder.ingesting ? { ingesting: true } : {}),
                }))
        ),
    };
}

describe('useFolderAccess non-blocking import and folder selection', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        harness.ingestImpl = null;
        harness.ingestCalls = [];
        harness.createFaceWorkerCalls = 0;
        vi.stubGlobal('File', File);
        vi.stubGlobal('Blob', Blob);
        vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:mock'), revokeObjectURL: vi.fn() });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    });

    it('registers a newly imported folder immediately, streams photos without waiting for face scans, and lets users toggle folders mid-import', async () => {
        const bilder = new MemoryDirectoryHandle('bilder');
        const bilderOne = await bilder.getDirectoryHandle('one', { create: true });
        const bilderIndex = await bilderOne.getFileHandle('index.html', { create: true });
        bilderIndex.content = makeIndexHtml(['cat.jpg']);

        const screenshots = new MemoryDirectoryHandle('screenshots');
        const shotFile = new MemoryFileHandle('shot-1.jpg');
        shotFile.content = new File(['shot-1-bytes'], 'shot-1.jpg', { type: 'image/jpeg' });
        screenshots.files.set('shot-1.jpg', shotFile);

        const finishIngest = createDeferred<void>();
        const faceScanStarted = createDeferred<void>();
        const finishFaceScan = createDeferred<void>();

        harness.faceAnalyze.mockImplementation(async () => {
            faceScanStarted.resolve();
            await finishFaceScan.promise;
            return { dataAttrs: { 'face-count': '0' }, cropBlobs: [] };
        });

        harness.ingestImpl = async (handle, _onProgress, _faceWorker, options) => {
            const batch: IngestedEntry[] = [{
                name: 'shot-1.jpg',
                size: 12,
                mtime: 1,
                mime: 'image/jpeg',
                contentHash: 'a'.repeat(64),
                relPath: '',
                sourcePath: 'shot-1.jpg',
                data: { 'stream-id': 'stream-shot-1.jpg', thumb: 'thumbs/shot-1.jpg' },
                scannedAt: '2026-12-19T00:00:00.000Z',
            }];
            options?.onEntries?.(batch);
            await finishIngest.promise;
            const oneDir = await handle.getDirectoryHandle('one', { create: true });
            const index = await oneDir.getFileHandle('index.html', { create: true });
            const writable = await index.createWritable();
            await writable.write(makeIndexHtml(['shot-1.jpg']));
            await writable.close();
            return 1;
        };

        const pickedHandles = [bilder, screenshots];
        (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn(async () => pickedHandles.shift());

        const test = createHarness();

        // 1. Open existing folder "bilder"
        test.access.openFolder();
        await flushMicrotasks();
        expect(test.getFolders().map(f => f.label)).toEqual(['bilder']);
        expect(test.getEntries().map(e => e.name)).toEqual(['cat.jpg']);

        // 2. Import new folder "screenshots" (ingest stays paused)
        test.access.openFolder();
        await flushMicrotasks();

        // Folder appears immediately in FOLDERS even before ingest completes
        expect(test.getManagedFolders().map(f => ({ name: f.name, ingesting: f.ingesting, selected: f.selected }))).toEqual([
            { name: 'bilder', ingesting: undefined, selected: true },
            { name: 'screenshots', ingesting: true, selected: true },
        ]);
        // Inline face worker is NOT passed to ingestDirectory
        expect(harness.ingestCalls).toHaveLength(1);
        expect(harness.ingestCalls[0].faceWorker).toBeUndefined();
        // Streamed photo is already visible while ingest is still running
        expect(test.getEntries().map(e => e.name)).toEqual(['cat.jpg', 'shot-1.jpg']);

        // 3. Deselect "bilder" while "screenshots" is still ingesting
        const bilderId = test.getFolders().find(f => f.label === 'bilder')!.id;
        test.access.toggleFolderSelected(bilderId);
        expect(test.getEntries().map(e => e.name)).toEqual(['shot-1.jpg']);
        expect(test.getIsOpen()).toBe(true);

        // 4. Finish ingest — photos are visible immediately while face scan is still paused
        finishIngest.resolve();
        await flushMicrotasks();

        expect(test.getManagedFolders().find(f => f.name === 'screenshots')?.ingesting).toBeUndefined();
        expect(test.getEntries().map(e => e.name)).toEqual(['shot-1.jpg']);
        // User's deselection of "bilder" was preserved when ingest finished
        expect(test.getManagedFolders().find(f => f.name === 'bilder')?.selected).toBe(false);

        // 5. Re-select "bilder" while background face scan is still pending
        test.access.toggleFolderSelected(bilderId);
        expect(test.getEntries().map(e => e.name)).toEqual(['cat.jpg', 'shot-1.jpg']);

        // Deselecting all folders keeps gallery open so user stays on the sidebar
        const screenshotsId = test.getFolders().find(f => f.label === 'screenshots')!.id;
        test.access.toggleFolderSelected(bilderId);
        test.access.toggleFolderSelected(screenshotsId);
        expect(test.getEntries()).toEqual([]);
        expect(test.getIsOpen()).toBe(true);

        finishFaceScan.resolve();
        await flushMicrotasks();
    });

    it('aborts an in-flight folder ingest if the user removes the folder before it finishes', async () => {
        const screenshots = new MemoryDirectoryHandle('screenshots');
        const finishIngest = createDeferred<void>();
        let capturedSignal: AbortSignal | undefined;

        harness.ingestImpl = async (_handle, _onProgress, _faceWorker, options) => {
            capturedSignal = options?.signal;
            await finishIngest.promise;
            return 0;
        };

        (window as { showDirectoryPicker?: unknown }).showDirectoryPicker = vi.fn(async () => screenshots);
        const test = createHarness();

        test.access.openFolder();
        await flushMicrotasks();

        expect(test.getFolders().map(f => f.label)).toEqual(['screenshots']);
        expect(capturedSignal?.aborted).toBe(false);

        const folderId = test.getFolders()[0].id;
        test.access.removeFolder(folderId);
        expect(capturedSignal?.aborted).toBe(true);
        expect(test.getFolders()).toEqual([]);

        finishIngest.resolve();
        await flushMicrotasks();

        // Removed folder must not be resurrected after the aborted ingest resolves
        expect(test.getFolders()).toEqual([]);
    });
});
