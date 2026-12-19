import {describe, expect, it, vi} from 'vitest';
import {
    FOTOS_COLLECTION_SYNC_DOMAIN,
    buildFotosCollectionRuntimeDemand,
    extractFotosCollectionSupply,
} from '@refinio/fotos.core';
import {
    publishFotosCollectionSupplyForPeer,
    readPeerFotosCollectionDemand,
} from './FotosCollectionSyncPublisher';

vi.mock('react-native', () => ({Platform: {OS: 'ios'}}));

const OWNER = 'a'.repeat(64);
const FIRE_TV = 'b'.repeat(64);

describe('FotosCollectionSyncPublisher', () => {
    it('stores RuntimeSupply for a peer and grants IdAccess before storing', async () => {
        const events: string[] = [];
        let storedObj: unknown;
        let grantedAccess: unknown;

        await publishFotosCollectionSupplyForPeer({
            ownerPersonId: OWNER,
            recipientPersonId: FIRE_TV,
            collections: [
                {id: 'col-1', name: 'Summer 2026', photoHashes: new Set(['1'.repeat(64), '2'.repeat(64)])},
                {id: 'col-2', name: 'Alps', photoHashes: new Set(['3'.repeat(64)])},
                {id: 'col-empty', name: 'Empty', photoHashes: new Set()},
            ],
            approvedCollectionIds: new Set(['col-1']),
            now: 1700000000000,
        }, {
            calculateIdHashOfObj: vi.fn(async () => 'supply-id-hash' as any),
            createAccess: vi.fn(async entries => {
                events.push('access');
                grantedAccess = entries;
            }) as any,
            storeVersionedObject: vi.fn(async obj => {
                events.push('store');
                storedObj = obj;
                return {hash: 'h', idHash: 'supply-id-hash', obj} as any;
            }) as any,
            getObjectByIdHash: vi.fn() as any,
        });

        expect(events).toEqual(['access', 'store']);
        expect(grantedAccess).toEqual([expect.objectContaining({
            id: 'supply-id-hash',
            person: [FIRE_TV],
        })]);
        const parsed = extractFotosCollectionSupply(storedObj);
        expect(parsed?.collections.map(c => ({id: c.scopeId, name: c.name, count: c.photoCount, approved: c.approved}))).toEqual([
            {id: 'col-2', name: 'Alps', count: 1, approved: false},
            {id: 'col-1', name: 'Summer 2026', count: 2, approved: true},
        ]);
    });

    it('reads a peer RuntimeDemand deterministically and returns null when absent', async () => {
        const demand = buildFotosCollectionRuntimeDemand({
            demanderPersonId: FIRE_TV,
            supplierPersonId: OWNER,
            defaultPolicy: 'all-approved',
            entries: [
                {scopeKind: 'collection', scopeId: 'col-2', name: 'Alps', mode: 'request'},
                {scopeKind: 'collection', scopeId: 'col-1', name: 'Summer 2026', mode: 'pause'},
            ],
        });

        const read = await readPeerFotosCollectionDemand({
            ownerPersonId: OWNER,
            peerPersonId: FIRE_TV,
        }, {
            calculateIdHashOfObj: vi.fn(async (idObj: any) => {
                expect(idObj).toEqual({
                    $type$: 'RuntimeDemand',
                    domain: FOTOS_COLLECTION_SYNC_DOMAIN,
                    demanderPersonId: FIRE_TV,
                    demandId: `from:${OWNER}`,
                });
                return 'demand-id-hash' as any;
            }),
            getObjectByIdHash: vi.fn(async () => ({obj: demand}) as any),
            storeVersionedObject: vi.fn() as any,
            createAccess: vi.fn() as any,
        });

        expect(read?.entries.map(e => ({id: e.scopeId, mode: e.mode}))).toEqual([
            {id: 'col-1', mode: 'pause'},
            {id: 'col-2', mode: 'request'},
        ]);

        const missing = await readPeerFotosCollectionDemand({
            ownerPersonId: OWNER,
            peerPersonId: FIRE_TV,
        }, {
            calculateIdHashOfObj: vi.fn(async () => 'missing-id' as any),
            getObjectByIdHash: vi.fn(async () => { throw new Error('FileNotFoundError'); }) as any,
            storeVersionedObject: vi.fn() as any,
            createAccess: vi.fn() as any,
        });
        expect(missing).toBeNull();
    });
});
