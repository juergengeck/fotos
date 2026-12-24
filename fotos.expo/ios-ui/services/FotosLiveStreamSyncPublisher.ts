import {Platform} from 'react-native';
import {
    FOTOS_LIVE_STREAM_SYNC_DOMAIN,
    buildFotosLiveStreamDemandId,
    buildFotosLiveStreamRuntimeDemand,
    buildFotosLiveStreamRuntimeSupply,
    buildFotosLiveStreamSupplyRuntimeId,
    extractFotosLiveStreamDemand,
    extractFotosLiveStreamSupply,
    type FotosLiveAudienceFilter,
    type FotosLiveStreamDemandPayload,
    type FotosLiveStreamSupplyPayload,
    type FotosLiveStreamWatchRequest,
    type FotosSuppliedLiveStreamItem,
} from '@refinio/fotos.core/live-stream-sync';
import {createAccess} from '@refinio/one.core/lib/access.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {getObjectByIdHash, storeVersionedObject} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';

export interface LiveStreamSyncStorageDeps {
    storeVersionedObject: typeof storeVersionedObject;
    getObjectByIdHash: typeof getObjectByIdHash;
    calculateIdHashOfObj: typeof calculateIdHashOfObj;
    createAccess: typeof createAccess;
}

const defaultDeps: LiveStreamSyncStorageDeps = {
    storeVersionedObject,
    getObjectByIdHash,
    calculateIdHashOfObj,
    createAccess,
};
const grantedLiveSyncAccessKeys = new Set<string>();

/**
 * Publish this device's visible live camera/microphone feeds as a canonical ONE
 * `RuntimeSupply` (`domain: 'fotos-live-streams'`) addressed to `recipientPersonId`,
 * granting `IdAccess` so CHUM delivers it to that trusted peer.
 */
export async function publishFotosLiveStreamSupplyForPeer(params: {
    ownerPersonId: string;
    recipientPersonId: string;
    supplierInstanceId?: string;
    deviceName: string;
    feeds: readonly FotosSuppliedLiveStreamItem[];
    runtimeKind?: string;
    platform?: string;
    now?: number;
}, deps: LiveStreamSyncStorageDeps = defaultDeps): Promise<void> {
    const owner = params.ownerPersonId.trim();
    const recipient = params.recipientPersonId.trim();
    if (!owner || !recipient || owner === recipient) return;

    const supply = buildFotosLiveStreamRuntimeSupply({
        supplierPersonId: owner,
        recipientPersonId: recipient,
        supplierInstanceId: params.supplierInstanceId,
        deviceName: params.deviceName,
        runtimeKind: params.runtimeKind ?? 'fotos.expo',
        platform: params.platform ?? Platform.OS,
        feeds: params.feeds,
        now: params.now,
    });

    const idHash = await deps.calculateIdHashOfObj({
        $type$: 'RuntimeSupply',
        domain: supply.domain,
        supplierPersonId: supply.supplierPersonId,
        runtimeInstanceId: supply.runtimeInstanceId,
    } as any);

    const accessKey = `${String(idHash)}:${recipient}`;
    if (deps !== defaultDeps || !grantedLiveSyncAccessKeys.has(accessKey)) {
        await deps.createAccess([{
            id: idHash as any,
            person: [recipient as SHA256IdHash<Person>],
            hashGroup: [],
            mode: SET_ACCESS_MODE.ADD,
        }]);
        if (deps === defaultDeps) grantedLiveSyncAccessKeys.add(accessKey);
    }
    await deps.storeVersionedObject(supply as any);
}

/**
 * Read a trusted peer's `RuntimeSupply` advertising their live feeds to `ownerPersonId`.
 */
export async function readPeerFotosLiveStreamSupply(params: {
    ownerPersonId: string;
    peerPersonId: string;
}, deps: LiveStreamSyncStorageDeps = defaultDeps): Promise<FotosLiveStreamSupplyPayload | null> {
    const owner = params.ownerPersonId.trim();
    const peer = params.peerPersonId.trim();
    if (!owner || !peer || owner === peer) return null;

    try {
        const idHash = await deps.calculateIdHashOfObj({
            $type$: 'RuntimeSupply',
            domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
            supplierPersonId: peer,
            runtimeInstanceId: buildFotosLiveStreamSupplyRuntimeId(owner),
        } as any);
        const stored = await deps.getObjectByIdHash(idHash as any);
        return extractFotosLiveStreamSupply(stored?.obj);
    } catch {
        return null;
    }
}

/**
 * Publish this device's live-stream demand (audience filter + active watch requests)
 * as a canonical ONE `RuntimeDemand` addressed to `supplierPersonId`.
 */
export async function publishFotosLiveStreamDemandForPeer(params: {
    ownerPersonId: string;
    supplierPersonId: string;
    audience: FotosLiveAudienceFilter;
    watches: readonly FotosLiveStreamWatchRequest[];
    now?: number;
}, deps: LiveStreamSyncStorageDeps = defaultDeps): Promise<void> {
    const owner = params.ownerPersonId.trim();
    const supplier = params.supplierPersonId.trim();
    if (!owner || !supplier || owner === supplier) return;

    const demand = buildFotosLiveStreamRuntimeDemand({
        demanderPersonId: owner,
        supplierPersonId: supplier,
        audience: params.audience,
        watches: params.watches,
        now: params.now,
    });

    const idHash = await deps.calculateIdHashOfObj({
        $type$: 'RuntimeDemand',
        domain: demand.domain,
        demanderPersonId: demand.demanderPersonId,
        demandId: demand.demandId,
    } as any);

    const accessKey = `${String(idHash)}:${supplier}`;
    if (deps !== defaultDeps || !grantedLiveSyncAccessKeys.has(accessKey)) {
        await deps.createAccess([{
            id: idHash as any,
            person: [supplier as SHA256IdHash<Person>],
            hashGroup: [],
            mode: SET_ACCESS_MODE.ADD,
        }]);
        if (deps === defaultDeps) grantedLiveSyncAccessKeys.add(accessKey);
    }
    await deps.storeVersionedObject(demand as any);
}

/**
 * Read a trusted peer's `RuntimeDemand` requesting live feeds from `ownerPersonId`.
 */
export async function readPeerFotosLiveStreamDemand(params: {
    ownerPersonId: string;
    peerPersonId: string;
}, deps: LiveStreamSyncStorageDeps = defaultDeps): Promise<FotosLiveStreamDemandPayload | null> {
    const owner = params.ownerPersonId.trim();
    const peer = params.peerPersonId.trim();
    if (!owner || !peer || owner === peer) return null;

    try {
        const idHash = await deps.calculateIdHashOfObj({
            $type$: 'RuntimeDemand',
            domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
            demanderPersonId: peer,
            demandId: buildFotosLiveStreamDemandId(owner),
        } as any);
        const stored = await deps.getObjectByIdHash(idHash as any);
        return extractFotosLiveStreamDemand(stored?.obj);
    } catch {
        return null;
    }
}
