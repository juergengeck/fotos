import {describe, expect, it, vi} from 'vitest';
import {
    commitFotosShareScope,
    grantFotosShareScopeToPerson,
    type FotosShareCertificateDeps,
} from './share-publication.js';

const videoEntry = {
    $type$: 'FotosEntry',
    contentHash: 'video-content',
    streamId: 'vid1',
    mime: 'video/mp4',
    size: 500_000_000,
    thumb: 'poster-blob',
    variants: new Set(['variant-video-original', 'variant-video-thumb']),
};
const videoOriginalVariant = {
    $type$: 'FotosMediaVariant',
    contentHash: 'video-content',
    role: 'original',
    mime: 'video/mp4',
    byteSize: 500_000_000,
    blob: 'video-blob',
};
const videoThumbVariant = {
    $type$: 'FotosMediaVariant',
    contentHash: 'poster-content',
    role: 'thumbnail',
    mime: 'image/jpeg',
    byteSize: 45_000,
    blob: 'poster-blob',
};
const photoEntry = {
    $type$: 'FotosEntry',
    contentHash: 'photo-content',
    streamId: 'img1',
    mime: 'image/jpeg',
    size: 4_000_000,
    thumb: 'photo-thumb-blob',
    variants: new Set(['variant-photo-original']),
};
const photoOriginalVariant = {
    $type$: 'FotosMediaVariant',
    contentHash: 'photo-content',
    role: 'original',
    mime: 'image/jpeg',
    byteSize: 4_000_000,
    blob: 'photo-blob',
};

const objectsByHash: Record<string, unknown> = {
    'entry-video': videoEntry,
    'entry-photo': photoEntry,
    'variant-video-original': videoOriginalVariant,
    'variant-video-thumb': videoThumbVariant,
    'variant-photo-original': photoOriginalVariant,
};

const childrenByEntry: Record<string, Array<{type: 'object' | 'id' | 'blob' | 'clob'; hash: any}>> = {
    'entry-video': [
        {type: 'object', hash: 'variant-video-original'},
        {type: 'object', hash: 'variant-video-thumb'},
        {type: 'blob', hash: 'video-blob'},
        {type: 'blob', hash: 'poster-blob'},
    ],
    'entry-photo': [
        {type: 'object', hash: 'variant-photo-original'},
        {type: 'blob', hash: 'photo-blob'},
        {type: 'blob', hash: 'photo-thumb-blob'},
    ],
};

function makeDeps(withLoader = true) {
    const stored: any[] = [];
    const materialized: any[] = [];
    const objects = new Map<string, any>(Object.entries(objectsByHash));
    const children = new Map<string, Array<{type: 'object' | 'id' | 'blob' | 'clob'; hash: any}>>(
        Object.entries(childrenByEntry),
    );
    const deps: FotosShareCertificateDeps = {
        calculateIdHash: vi.fn(async () => 'manifest-id' as any),
        getByIdHash: vi.fn(async () => {
            throw Object.assign(new Error('not found'), {code: 'ENOENT'});
        }),
        storeVersioned: vi.fn(async (object: any) => {
            stored.push(object);
            return {obj: object, hash: `hash:${stored.length}`, idHash: 'manifest-id'} as any;
        }),
        materializeVersioned: vi.fn(async (object: any) => {
            materialized.push(object);
            const hash = `mat:${object.$type$}:${materialized.length}`;
            objects.set(hash, object);
            if (object.$type$ === 'FotosEntry') {
                const entryChildren: Array<{type: 'object' | 'id' | 'blob' | 'clob'; hash: any}> = [];
                if (typeof object.thumb === 'string') {
                    entryChildren.push({type: 'blob', hash: object.thumb});
                }
                for (const variantHash of object.variants ?? []) {
                    entryChildren.push({type: 'object', hash: String(variantHash)});
                    const variant = objects.get(String(variantHash));
                    if (variant && typeof variant.blob === 'string') {
                        entryChildren.push({type: 'blob', hash: variant.blob});
                    }
                }
                children.set(hash, entryChildren);
            }
            return {obj: object, hash, idHash: `id:${object.$type$}`} as any;
        }),
        signVersion: vi.fn(async () => 'signature-hash' as any),
        setAccess: vi.fn(async () => {}),
        resolveEntryChildren: vi.fn(async (hash: any) => children.get(String(hash)) ?? []),
        ...(withLoader
            ? {loadSnapshotObject: vi.fn(async (hash: any) => objects.get(String(hash)))}
            : {}),
    };
    return {deps, stored, materialized, objects};
}

/** Mirror hasValidFotosShareSnapshotClosure: order covers exactly the member sets. */
function expectClosedManifest(manifest: any) {
    expect(manifest.entries instanceof Set).toBe(true);
    for (const entry of manifest.entries) {
        expect(manifest.snapshotObjects.has(String(entry))).toBe(true);
    }
    expect(manifest.snapshotIds.has(String(manifest.issuer))).toBe(true);
    const expected = new Set([
        ...Array.from(manifest.snapshotObjects, (hash: any) => `object:${hash}`),
        ...Array.from(manifest.snapshotIds, (hash: any) => `id:${hash}`),
        ...Array.from(manifest.snapshotBlobs ?? [], (hash: any) => `blob:${hash}`),
    ]);
    expect(manifest.snapshotOrder).toHaveLength(expected.size);
    expect(new Set(manifest.snapshotOrder)).toEqual(expected);
}

const scopeParams = {
    issuer: 'issuer' as any,
    scope: {kind: 'collection' as const, id: 'clips'},
    previousPersonIds: ['peer'],
    nextPersonIds: ['peer'],
    entryHashes: ['entry-video' as any, 'entry-photo' as any],
};

describe('share publication video snapshot policy', () => {
    it('keeps video metadata and the 512px poster while excluding raw video originals', async () => {
        const {deps, stored, materialized, objects} = makeDeps();
        await commitFotosShareScope({...scopeParams, snapshotBlobPolicy: 'exclude-video-originals'}, deps);
        const manifest = stored.find(object => object.$type$ === 'FotosShareManifest');
        expect(manifest).toBeDefined();
        expectClosedManifest(manifest);
        // The thin share materializes a blob-free video entry + original variant instead of referencing the full video entry.
        expect(manifest.entries.has('entry-video')).toBe(false);
        expect(manifest.entries.has('entry-photo')).toBe(true);
        const thinEntryHash = Array.from(manifest.entries as Set<string>).find(h => h !== 'entry-photo');
        expect(thinEntryHash).toBeDefined();
        const thinEntry = objects.get(thinEntryHash!);
        expect(thinEntry).toMatchObject({
            $type$: 'FotosEntry',
            contentHash: 'video-content',
            mime: 'video/mp4',
            thumb: 'poster-blob',
        });
        expect(manifest.snapshotObjects.has('variant-video-original')).toBe(false);
        expect(manifest.snapshotObjects.has('variant-video-thumb')).toBe(true);
        const thinOriginalVariant = materialized.find(obj => obj.$type$ === 'FotosMediaVariant');
        expect(thinOriginalVariant).toMatchObject({
            $type$: 'FotosMediaVariant',
            contentHash: 'video-content',
            role: 'original',
            mime: 'video/mp4',
            byteSize: 500_000_000,
        });
        expect(thinOriginalVariant.blob).toBeUndefined();
        // Poster survives, raw video original does not.
        expect(manifest.snapshotBlobs.has('poster-blob')).toBe(true);
        expect(manifest.snapshotBlobs.has('video-blob')).toBe(false);
        expect(manifest.snapshotOrder).not.toContain('blob:video-blob');
        // Non-video originals are untouched by the video-only policy.
        expect(manifest.snapshotBlobs.has('photo-blob')).toBe(true);
        expect(manifest.snapshotBlobs.has('photo-thumb-blob')).toBe(true);
    });

    it('keeps every blob under the default all policy', async () => {
        const {deps, stored} = makeDeps();
        await commitFotosShareScope({...scopeParams}, deps);
        const manifest = stored.find(object => object.$type$ === 'FotosShareManifest');
        expect(manifest).toBeDefined();
        expectClosedManifest(manifest);
        expect(manifest.snapshotBlobs.has('video-blob')).toBe(true);
        expect(manifest.snapshotBlobs.has('poster-blob')).toBe(true);
        expect(manifest.snapshotBlobs.has('photo-blob')).toBe(true);
    });

    it('applies the policy on the grant path as well', async () => {
        const {deps, stored, materialized} = makeDeps();
        await grantFotosShareScopeToPerson({
            issuer: 'issuer' as any,
            scope: {kind: 'collection', id: 'clips'},
            recipient: 'peer' as any,
            entryHashes: ['entry-video' as any],
            snapshotBlobPolicy: 'exclude-video-originals',
        }, deps);
        const manifest = stored.find(object => object.$type$ === 'FotosShareManifest');
        expect(manifest).toBeDefined();
        expectClosedManifest(manifest);
        expect(manifest.snapshotBlobs.has('video-blob')).toBe(false);
        expect(manifest.snapshotBlobs.has('poster-blob')).toBe(true);
        expect(manifest.snapshotObjects.has('variant-video-original')).toBe(false);
        const thinOriginalVariant = materialized.find(obj => obj.$type$ === 'FotosMediaVariant');
        expect(thinOriginalVariant?.role).toBe('original');
        expect(thinOriginalVariant?.blob).toBeUndefined();
    });

    it('fails fast when the policy needs entry metadata the deps cannot load', async () => {
        const {deps} = makeDeps(false);
        await expect(commitFotosShareScope(
            {...scopeParams, snapshotBlobPolicy: 'exclude-video-originals'},
            deps,
        )).rejects.toThrow('loadSnapshotObject');
    });

    it('replaces the same scope chain in FotosShareIndex while preserving sibling scopes', async () => {
        const existingIndex = {
            $type$: 'FotosShareIndex',
            $version$: 'v1',
            id: 'fotos-share-index:v1:issuer:peer',
            issuer: 'issuer',
            subject: 'peer',
            chains: new Set(['old-clips-chain', 'sibling-other-chain']),
        };
        const stored: any[] = [];
        const deps: FotosShareCertificateDeps = {
            calculateIdHash: vi.fn(async (object: any) => `${object.$type$}:${object.id}` as any),
            getByIdHash: vi.fn(async (idHash: any) => {
                if (String(idHash) === 'FotosShareIndex:fotos-share-index:v1:issuer:peer') {
                    return {obj: existingIndex, hash: 'old-index-hash', idHash} as any;
                }
                throw Object.assign(new Error('not found'), {code: 'ENOENT'});
            }),
            storeVersioned: vi.fn(async (object: any) => {
                stored.push(object);
                return {
                    obj: object,
                    hash: `hash:${object.$type$}:${stored.length}`,
                    idHash: `${object.$type$}:${object.id}`,
                } as any;
            }),
            signVersion: vi.fn(async () => 'signature-hash' as any),
            setAccess: vi.fn(async () => {}),
            resolveEntryChildren: vi.fn(async () => []),
            loadSnapshotObject: vi.fn(async (hash: any) => {
                if (String(hash) === 'old-clips-chain') {
                    return {
                        $type$: 'FotosShareCertificateChain',
                        id: 'fotos-share-certificate-chain:v1:issuer:peer:collection:clips',
                    };
                }
                if (String(hash) === 'sibling-other-chain') {
                    return {
                        $type$: 'FotosShareCertificateChain',
                        id: 'fotos-share-certificate-chain:v1:issuer:peer:collection:other',
                    };
                }
                return undefined;
            }),
        };

        const result = await grantFotosShareScopeToPerson({
            issuer: 'issuer' as any,
            scope: {kind: 'collection', id: 'clips'},
            recipient: 'peer' as any,
            entryHashes: ['entry-photo' as any],
        }, deps);

        const nextIndex = stored.find(object => object.$type$ === 'FotosShareIndex');
        expect(nextIndex).toBeDefined();
        expect(nextIndex.chains.has('sibling-other-chain')).toBe(true);
        expect(nextIndex.chains.has('old-clips-chain')).toBe(false);
        expect(nextIndex.chains.has(result.transitions[0]?.chainHash)).toBe(true);
        expect(deps.setAccess).toHaveBeenCalledWith([
            expect.objectContaining({
                id: 'FotosShareIndex:fotos-share-index:v1:issuer:peer',
                person: ['peer'],
            }),
        ]);
    });

    it('retries FotosShareIndex conditional updates when concurrent grants race', async () => {
        let currentIndex: {obj: any; hash: string; idHash: string} = {
            obj: {
                $type$: 'FotosShareIndex',
                $version$: 'v1',
                id: 'fotos-share-index:v1:issuer:peer',
                issuer: 'issuer',
                subject: 'peer',
                chains: new Set(['chain-initial']),
            },
            hash: 'index-v1',
            idHash: 'FotosShareIndex:fotos-share-index:v1:issuer:peer',
        };
        const chainsByHash = new Map<string, any>([
            ['chain-initial', {$type$: 'FotosShareCertificateChain', id: 'fotos-share-certificate-chain:v1:issuer:peer:collection:initial'}],
        ]);
        let seq = 0;
        let conflicts = 0;
        const deps: FotosShareCertificateDeps = {
            calculateIdHash: vi.fn(async (object: any) => `${object.$type$}:${object.id}` as any),
            getByIdHash: vi.fn(async (idHash: any) => {
                if (String(idHash) === currentIndex.idHash) {
                    return {
                        obj: {...currentIndex.obj, chains: new Set(currentIndex.obj.chains)},
                        hash: currentIndex.hash,
                        idHash: currentIndex.idHash,
                    } as any;
                }
                throw Object.assign(new Error('not found'), {code: 'ENOENT'});
            }),
            storeVersioned: vi.fn(async (object: any) => {
                seq += 1;
                const hash = `hash:${object.$type$}:${seq}`;
                if (object.$type$ === 'FotosShareCertificateChain') {
                    chainsByHash.set(hash, object);
                }
                return {obj: object, hash, idHash: `${object.$type$}:${object.id}`} as any;
            }),
            storeVersionedIfCurrentHash: vi.fn(async (object: any, expected: any) => {
                await Promise.resolve();
                if (expected !== currentIndex.hash) {
                    conflicts += 1;
                    const err = new Error('conflict');
                    err.name = 'VersionedObjectCurrentHashConflictError';
                    throw err;
                }
                seq += 1;
                currentIndex = {
                    obj: {...object, chains: new Set(object.chains)},
                    hash: `index-v${seq}`,
                    idHash: currentIndex.idHash,
                };
                return currentIndex as any;
            }),
            signVersion: vi.fn(async () => 'signature-hash' as any),
            setAccess: vi.fn(async () => {}),
            resolveEntryChildren: vi.fn(async () => []),
            loadSnapshotObject: vi.fn(async (hash: any) => chainsByHash.get(String(hash))),
        };

        const [resA, resB] = await Promise.all([
            grantFotosShareScopeToPerson({
                issuer: 'issuer' as any,
                scope: {kind: 'collection', id: 'alpha'},
                recipient: 'peer' as any,
                entryHashes: ['entry-photo' as any],
            }, deps),
            grantFotosShareScopeToPerson({
                issuer: 'issuer' as any,
                scope: {kind: 'collection', id: 'beta'},
                recipient: 'peer' as any,
                entryHashes: ['entry-photo' as any],
            }, deps),
        ]);

        expect(conflicts).toBeGreaterThanOrEqual(1);
        expect(currentIndex.obj.chains.size).toBe(3);
        expect(currentIndex.obj.chains.has('chain-initial')).toBe(true);
        expect(currentIndex.obj.chains.has(resA.transitions[0]?.chainHash)).toBe(true);
        expect(currentIndex.obj.chains.has(resB.transitions[0]?.chainHash)).toBe(true);
    });
});
