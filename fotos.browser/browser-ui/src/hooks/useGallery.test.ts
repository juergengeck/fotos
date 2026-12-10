import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockUseState = vi.hoisted(() => vi.fn());
const mockUseEffect = vi.hoisted(() => vi.fn());
const mockUseMemo = vi.hoisted(() => vi.fn());
const mockUseRef = vi.hoisted(() => vi.fn());
const mockUseCallback = vi.hoisted(() => vi.fn());

const mockReplaceEntries = vi.hoisted(() => vi.fn());
const mockCaptureDayGroups = vi.hoisted(() => vi.fn(async () => []));
const mockUseFolderAccess = vi.hoisted(() => vi.fn());
const mockUseFotosGalleryState = vi.hoisted(() => vi.fn());
const mockGroupPhotosByDay = vi.hoisted(() => vi.fn(() => []));
const mockBuildFaceClusterSummaries = vi.hoisted(() => vi.fn(() => []));
const mockBuildSimilarFaceMatches = vi.hoisted(() => vi.fn(() => []));
const mockCollectionMatchesPhoto = vi.hoisted(() => vi.fn(() => false));

vi.mock('react', async () => {
    const actual = await vi.importActual<typeof import('react')>('react');
    return {
        ...actual,
        useState: mockUseState,
        useEffect: mockUseEffect,
        useMemo: mockUseMemo,
        useRef: mockUseRef,
        useCallback: mockUseCallback,
    };
});

vi.mock('@refinio/fotos.core', () => ({
    GalleryTrieManager: class GalleryTrieManager {
        replaceEntries = mockReplaceEntries;
        getCaptureDayGroups = mockCaptureDayGroups;
    },
}));

vi.mock('@refinio/fotos.ui', () => ({
    groupPhotosByDay: mockGroupPhotosByDay,
    useFotosGalleryState: mockUseFotosGalleryState,
}));

vi.mock('@/lib/cluster-gallery', () => ({
    buildFaceClusterSummaries: mockBuildFaceClusterSummaries,
    buildSimilarFaceMatches: mockBuildSimilarFaceMatches,
}));

vi.mock('@/lib/fotosCollections', () => ({
    collectionMatchesPhoto: mockCollectionMatchesPhoto,
}));

vi.mock('@/lib/semanticWorkerClient', () => ({
    createSemanticWorker: vi.fn(),
}));

vi.mock('./useFolderAccess', () => ({
    useFolderAccess: mockUseFolderAccess,
}));

vi.mock('@/workers/semantic.worker.ts?worker&url', () => ({
    default: '/workers/semantic.worker.js',
}));

import { useGallery } from './useGallery';

describe('useGallery', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        mockUseState.mockImplementation((initialValue: unknown) => [
            typeof initialValue === 'function'
                ? (initialValue as () => unknown)()
                : initialValue,
            vi.fn(),
        ]);
        mockUseEffect.mockImplementation(() => {});
        mockUseMemo.mockImplementation((factory: () => unknown) => factory());
        mockUseRef.mockImplementation((initialValue: unknown) => ({ current: initialValue }));
        mockUseCallback.mockImplementation((callback: unknown) => callback);
    });

    it('passes an initialized resolveDayGroups callback into useFotosGalleryState', () => {
        const folder = {
            entries: [],
            isOpen: true,
            ingestProgress: null,
            deletePhoto: vi.fn().mockResolvedValue(undefined),
            ensureSemanticEmbeddings: vi.fn().mockResolvedValue(undefined),
        };
        const galleryState = {
            photos: [],
            searchQuery: '',
            searchFace: null,
            setSearchEmbedding: vi.fn(),
        };

        mockUseFolderAccess.mockReturnValue(folder);
        mockUseFotosGalleryState.mockReturnValue(galleryState);

        const result = useGallery();

        expect(mockUseFotosGalleryState).toHaveBeenCalledTimes(1);
        expect(mockUseFotosGalleryState).toHaveBeenCalledWith(
            expect.objectContaining({
                source: folder,
                resolveDayGroups: expect.any(Function),
                deletePhoto: folder.deletePhoto,
            }),
        );
        expect(result.folder).toBe(folder);
    });
    it('skips superseded queued projections and retains the latest snapshot', async () => {
        mockUseFolderAccess.mockReturnValue({entries: [], isOpen: true, ingestProgress: null});
        mockUseFotosGalleryState.mockReturnValue({photos: [], searchQuery: '', searchFace: null});
        useGallery();
        const resolve = mockUseFotosGalleryState.mock.calls[0][0].resolveDayGroups;
        const first = {hash: 'first', addedAt: '2026-01-01'};
        const latest = {hash: 'latest', addedAt: '2026-01-02'};
        await Promise.all([resolve([first]), resolve([latest])]);
        expect(mockReplaceEntries).toHaveBeenCalledOnce();
        expect(mockReplaceEntries).toHaveBeenCalledWith([expect.objectContaining({hash: 'latest'})]);
        expect(mockCaptureDayGroups).toHaveBeenCalledOnce();
    });

});
