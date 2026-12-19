import {Platform} from 'react-native';
import {
    FOTOS_COLLECTION_SYNC_DOMAIN,
    buildFotosCollectionDemandId,
    buildFotosCollectionRuntimeSupply,
    extractFotosCollectionDemand,
    type FotosCollection,
    type FotosCollectionDemandPayload,
    type FotosSuppliedCollectionItem,
} from '@refinio/fotos.core';
import {createAccess} from '@refinio/one.core/lib/access.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {getObjectByIdHash, storeVersionedObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';

export interface CollectionSyncStorageDeps {
    storeVersionedObject: typeof storeVersionedObject;
    getObjectByIdHash: typeof getObjectByIdHash;
    calculateIdHashOfObj: typeof calculateIdHashOfObj;
    createAccess: typeof createAccess;
}

const defaultDeps: CollectionSyncStorageDeps = {
    storeVersionedObject,
    getObjectByIdHash,
    calculateIdHashOfObj,
    createAccess,
};

/**
 * Publish this owner's available Fotos collections as a canonical ONE `RuntimeSupply`
 * addressed to `recipientPersonId`, granting `IdAccess` so CHUM delivers it directly
 * to the trusted peer (e.g. Fire TV).
 *
 * Publishing Supply never grants photo access — it only advertises collection metadata
 * (id, name, photo count, approved hint). Access still requires explicit owner confirmation
 * via signed `FotosShareCertificate` + `FotosShareManifest`.
 */
export async function publishFotosCollectionSupplyForPeer(params: {
    ownerPersonId: string;
    recipientPersonId: string;
    collections: readonly Pick<FotosCollection, 'id' | 'name' | 'photoHashes'>[];
    approvedCollectionIds: ReadonlySet<string>;
    nativeCounts?: ReadonlyMap<string, number>;
    runtimeKind?: string;
    platform?: string;
    now?: number;
}, deps: CollectionSyncStorageDeps = defaultDeps): Promise<void> {
    const owner = params.ownerPersonId.trim();
    const recipient = params.recipientPersonId.trim();
    if (!owner || !recipient || owner === recipient) return;

    const items: FotosSuppliedCollectionItem[] = [];
    for (const collection of params.collections) {
        const photoCount = Math.max(
            collection.photoHashes.size,
            params.nativeCounts?.get(collection.id) ?? 0,
        );
        if (photoCount <= 0) continue;
        items.push({
            scopeKind: 'collection',
            scopeId: collection.id,
            name: collection.name,
            photoCount,
            approved: params.approvedCollectionIds.has(collection.id),
        });
    }

    const supply = buildFotosCollectionRuntimeSupply({
        supplierPersonId: owner,
        recipientPersonId: recipient,
        runtimeKind: params.runtimeKind ?? 'fotos.expo',
        platform: params.platform ?? Platform.OS,
        collections: items,
        now: params.now,
    });

    const idHash = await deps.calculateIdHashOfObj({
        $type$: 'RuntimeSupply',
        domain: supply.domain,
        supplierPersonId: supply.supplierPersonId,
        runtimeInstanceId: supply.runtimeInstanceId,
    } as any);

    await deps.createAccess([{
        id: idHash as any,
        person: [recipient as SHA256IdHash<Person>],
        hashGroup: [],
        mode: SET_ACCESS_MODE.ADD,
    }]);
    await deps.storeVersionedObject(supply as any);
}

/**
 * Read a trusted peer's `RuntimeDemand` (e.g. from Fire TV) specifying which
 * collections from `ownerPersonId` the peer is syncing, pausing, or requesting.
 */
export async function readPeerFotosCollectionDemand(params: {
    ownerPersonId: string;
    peerPersonId: string;
}, deps: CollectionSyncStorageDeps = defaultDeps): Promise<FotosCollectionDemandPayload | null> {
    const owner = params.ownerPersonId.trim();
    const peer = params.peerPersonId.trim();
    if (!owner || !peer || owner === peer) return null;

    try {
        const idHash = await deps.calculateIdHashOfObj({
            $type$: 'RuntimeDemand',
            domain: FOTOS_COLLECTION_SYNC_DOMAIN,
            demanderPersonId: peer,
            demandId: buildFotosCollectionDemandId(owner),
        } as any);
        const stored = await deps.getObjectByIdHash(idHash as any);
        return extractFotosCollectionDemand(stored?.obj);
    } catch {
        return null;
    }
}
