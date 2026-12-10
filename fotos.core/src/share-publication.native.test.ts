import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import '@refinio/one.core/lib/system/load-nodejs.js';
import {closeInstance, getInstanceOwnerIdHash, initInstance} from '@refinio/one.core/lib/instance.js';
import {resetBaseDirOrName} from '@refinio/one.core/lib/system/storage-base.js';
import {storeArrayBufferAsBlob} from '@refinio/one.core/lib/storage-blob.js';
import {getObject, storeUnversionedObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getObjectByIdHash, storeVersionedObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {determineChildrenFromHash} from '@refinio/one.core/lib/util/determine-children.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {createFotosOneCoreConfig} from './one-core-config.js';
import {FotosRecipes, type FotosEntry, type FotosShareIndex} from './recipes/FotosRecipes.js';
import {createFotosMediaVariant} from './media-model.js';
import {recordFotosAcquisition} from './media-acquisition.js';
import {
    buildFotosShareIndexId,
    createActiveFotosShareCertificate,
    createFotosShareCertificateChain,
    createFotosShareManifest,
} from './share-model.js';
import {
    createFotosSharePublicationDeps,
    grantFotosShareScopeToPerson,
} from './share-publication.js';
import {projectReceivedFotosShares} from './received-shares.js';

const SignatureRecipe = {
    $type$: 'Recipe' as const,
    name: 'Signature',
    rule: [
        {itemprop: 'issuer', itemtype: {type: 'referenceToId' as const, allowedTypes: new Set(['Person'])}},
        {itemprop: 'data', itemtype: {type: 'referenceToObj' as const, allowedTypes: new Set(['*'])}},
        {itemprop: 'signature', itemtype: {type: 'string' as const}},
    ],
};

const LeuteRecipe = {
    $type$: 'Recipe' as const,
    name: 'Leute',
    rule: [
        {itemprop: 'appId', isId: true, itemtype: {type: 'string' as const}},
        {itemprop: 'me', itemtype: {type: 'referenceToId' as const, allowedTypes: new Set(['Someone'])}},
        {itemprop: 'other', itemtype: {type: 'array' as const, item: {type: 'referenceToId' as const, allowedTypes: new Set(['Someone'])}}},
    ],
};

describe('Fotos share publication against real ONE storage', () => {
    let directory: string;
    const options = () => ({
        directory,
        name: 'fotos-share-pub-native',
        email: 'fotos-share-pub@test.invalid',
        secret: 'fotos-share-pub-secret',
        encryptStorage: false,
        initialRecipes: [...FotosRecipes, SignatureRecipe as any, LeuteRecipe as any],
    });

    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'fotos-share-pub-'));
        await initInstance({...options(), wipeStorage: true});
    }, 30_000);

    afterAll(async () => {
        closeInstance();
        resetBaseDirOrName();
        await rm(directory, {recursive: true, force: true});
    });

    async function storeFakeSignature(dataHash: SHA256Hash<any>, issuer: SHA256IdHash<Person>): Promise<SHA256Hash<any>> {
        const stored = await storeUnversionedObject({
            $type$: 'Signature',
            issuer,
            data: dataHash,
            signature: '0'.repeat(128),
        } as any);
        return stored.hash;
    }

    it('keeps raw video original blobs completely unreachable under exclude-video-originals without mutating local heads', async () => {
        const issuer = getInstanceOwnerIdHash()!;
        const peer = (await storeVersionedObject({$type$: 'Person', email: 'tv@test.invalid'})).idHash;

        const videoBlob = await storeArrayBufferAsBlob(new Uint8Array([9, 8, 7, 6, 5]).buffer);
        const posterBlob = await storeArrayBufferAsBlob(new Uint8Array([1, 2, 3]).buffer);
        const photoBlob = await storeArrayBufferAsBlob(new Uint8Array([4, 5, 6]).buffer);

        const videoContentHash = '1'.repeat(64);
        const videoEntryId = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash: videoContentHash});
        const videoOriginalVariant = await storeVersionedObject(createFotosMediaVariant({
            contentHash: videoContentHash,
            family: videoEntryId as SHA256IdHash<FotosEntry>,
            role: 'original',
            mime: 'video/mp4',
            byteSize: 5,
            blob: videoBlob.hash,
        }));
        const videoPosterVariant = await storeVersionedObject(createFotosMediaVariant({
            contentHash: '2'.repeat(64),
            family: videoEntryId as SHA256IdHash<FotosEntry>,
            role: 'thumbnail',
            mime: 'image/jpeg',
            byteSize: 3,
            blob: posterBlob.hash,
        }));
        const acquisitionObservationHash = await recordFotosAcquisition({
            observer: issuer,
            originalVariant: videoOriginalVariant.hash,
            context: {
                surface: 'mobile-library',
                source: 'phasset:clip.mov',
                acquiredAt: 1700000000000,
            },
        });
        const videoEntry = await storeVersionedObject<FotosEntry>({
            $type$: 'FotosEntry',
            contentHash: videoContentHash,
            streamId: 'clip-1',
            mime: 'video/mp4',
            size: 5,
            thumb: posterBlob.hash,
            variants: new Set([videoOriginalVariant.hash, videoPosterVariant.hash]),
            acquisitionObservations: new Set([acquisitionObservationHash]),
        });

        const photoContentHash = '3'.repeat(64);
        const photoEntryId = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash: photoContentHash});
        const photoOriginalVariant = await storeVersionedObject(createFotosMediaVariant({
            contentHash: photoContentHash,
            family: photoEntryId as SHA256IdHash<FotosEntry>,
            role: 'original',
            mime: 'image/jpeg',
            byteSize: 3,
            blob: photoBlob.hash,
        }));
        const photoEntry = await storeVersionedObject<FotosEntry>({
            $type$: 'FotosEntry',
            contentHash: photoContentHash,
            streamId: 'img-1',
            mime: 'image/jpeg',
            size: 3,
            variants: new Set([photoOriginalVariant.hash]),
        });

        const deps = createFotosSharePublicationDeps(storeFakeSignature);
        const published = await grantFotosShareScopeToPerson({
            issuer,
            scope: {kind: 'collection', id: 'thin-videos'},
            recipient: peer,
            entryHashes: [videoEntry.hash, photoEntry.hash],
            snapshotBlobPolicy: 'exclude-video-originals',
        }, deps);

        const recursiveChildren = await determineChildrenFromHash(published.manifestHash as any);
        const reachableBlobs = new Set(
            recursiveChildren.filter(child => child.type === 'blob').map(child => String(child.hash)),
        );
        const reachableObjects = new Set(
            recursiveChildren.filter(child => child.type === 'object').map(child => String(child.hash)),
        );

        // Raw video original bytes and the original-with-blob variant are completely unreachable.
        expect(reachableBlobs.has(String(videoBlob.hash))).toBe(false);
        expect(reachableObjects.has(String(videoOriginalVariant.hash))).toBe(false);
        // Poster and still photo originals stay reachable.
        expect(reachableBlobs.has(String(posterBlob.hash))).toBe(true);
        expect(reachableBlobs.has(String(photoBlob.hash))).toBe(true);

        // Manifest carries a thin video entry identifying the stream by contentHash.
        const manifest = await getObject(published.manifestHash as any) as any;
        const manifestEntries = await Promise.all(
            Array.from(manifest.entries as Set<SHA256Hash<FotosEntry>>, hash => getObject(hash)),
        );
        const thinVideo = manifestEntries.find((e: any) => e.contentHash === videoContentHash) as FotosEntry | undefined;
        expect(thinVideo).toBeDefined();
        expect(thinVideo?.mime).toBe('video/mp4');
        expect(thinVideo?.thumb).toBe(posterBlob.hash);

        // Sender's local version heads still retain the full original blob.
        const localVideoHead = await getObjectByIdHash(videoEntry.idHash);
        expect(localVideoHead.hash).toBe(videoEntry.hash);
        const localVariantHead = await getObjectByIdHash(videoOriginalVariant.idHash);
        expect(localVariantHead.obj.blob).toBe(videoBlob.hash);
    });

    it('preserves every collection when multiple grants to the same recipient run concurrently', async () => {
        const issuer = getInstanceOwnerIdHash()!;
        const peer = (await storeVersionedObject({$type$: 'Person', email: 'concurrent-tv@test.invalid'})).idHash;
        const entry = await storeVersionedObject<FotosEntry>({
            $type$: 'FotosEntry',
            contentHash: '4'.repeat(64),
            streamId: 'shared-1',
            mime: 'image/jpeg',
            size: 10,
        });
        const deps = createFotosSharePublicationDeps(storeFakeSignature);

        // Start with one collection already shared.
        const first = await grantFotosShareScopeToPerson({
            issuer,
            scope: {kind: 'collection', id: 'coll-one'},
            recipient: peer,
            entryHashes: [entry.hash],
        }, deps);

        // Grant two more collections concurrently.
        const [second, third] = await Promise.all([
            grantFotosShareScopeToPerson({
                issuer,
                scope: {kind: 'collection', id: 'coll-two'},
                recipient: peer,
                entryHashes: [entry.hash],
            }, deps),
            grantFotosShareScopeToPerson({
                issuer,
                scope: {kind: 'collection', id: 'coll-three'},
                recipient: peer,
                entryHashes: [entry.hash],
            }, deps),
        ]);

        const indexId = buildFotosShareIndexId(String(issuer), String(peer));
        const indexIdHash = await calculateIdHashOfObj({$type$: 'FotosShareIndex', id: indexId});
        const finalIndex = await getObjectByIdHash(indexIdHash as SHA256IdHash<FotosShareIndex>);

        expect(finalIndex.obj.chains.size).toBe(3);
        expect(finalIndex.obj.chains.has(first.transitions[0]!.chainHash as any)).toBe(true);
        expect(finalIndex.obj.chains.has(second.transitions[0]!.chainHash as any)).toBe(true);
        expect(finalIndex.obj.chains.has(third.transitions[0]!.chainHash as any)).toBe(true);
    });

    it('discovers previously received signed chains on disk after upgrading a receiver without FotosShareIndex', async () => {
        const upgradeDir = await mkdtemp(join(tmpdir(), 'fotos-receiver-upgrade-'));
        const issuerEmail = 'legacy-sender@test.invalid';
        const baseOpts = {
            directory: upgradeDir,
            name: 'fotos-upgrade-receiver',
            email: 'receiver@test.invalid',
            secret: 'fotos-upgrade-secret',
            encryptStorage: false,
        };
        try {
            // Switch to isolated storage for the upgrade test.
            closeInstance();
            resetBaseDirOrName();

            // Phase 1: pre-upgrade receiver with legacy FotosShareCertificateChain reverse map.
            await initInstance({
                ...baseOpts,
                wipeStorage: true,
                initialRecipes: [...FotosRecipes, SignatureRecipe as any, LeuteRecipe as any],
                initiallyEnabledReverseMapTypes: new Map([
                    ['FotosShareCertificateChain', new Set(['subject', 'issuer'])],
                ]),
            });
            const subject = getInstanceOwnerIdHash()!;
            const issuer = (await storeVersionedObject({$type$: 'Person', email: issuerEmail})).idHash;
            const entry = await storeVersionedObject<FotosEntry>({
                $type$: 'FotosEntry',
                contentHash: '5'.repeat(64),
                streamId: 'legacy-photo',
                mime: 'image/jpeg',
                size: 123,
            });
            const scope = {kind: 'collection' as const, id: 'legacy-album'};
            await storeVersionedObject(createFotosShareManifest({
                issuer,
                scope,
                entries: [entry.hash],
            }));
            const cert = await storeVersionedObject(createActiveFotosShareCertificate({
                issuer,
                subject,
                scope,
            }));
            const sigHash = await storeFakeSignature(cert.hash, issuer);
            await storeVersionedObject(createFotosShareCertificateChain({
                issuer,
                subject,
                scope,
                certificate: cert.hash,
                signature: sigHash,
            }));

            // Phase 2: restart with upgraded Fotos config (empty fotosReverseMaps, no FotosShareIndex on disk).
            closeInstance();
            resetBaseDirOrName();
            const upgradedConfig = createFotosOneCoreConfig({
                recipes: [SignatureRecipe as any, LeuteRecipe as any],
            });
            await initInstance({
                ...baseOpts,
                wipeStorage: false,
                initialRecipes: upgradedConfig.recipes,
                initiallyEnabledReverseMapTypes: upgradedConfig.reverseMaps as any,
            });

            const projected = await projectReceivedFotosShares(String(subject), async () => true);
            expect(projected).toHaveLength(1);
            expect(projected[0]).toMatchObject({
                issuer: String(issuer),
                scope,
                status: 'active',
                verified: true,
                photoCount: 1,
            });
        } finally {
            closeInstance();
            resetBaseDirOrName();
            await rm(upgradeDir, {recursive: true, force: true});
            await initInstance({...options(), wipeStorage: false});
        }
    }, 30_000);
});
