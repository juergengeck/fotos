import {
    isFotosManualCollectionForOwner,
    type FotosCollection,
} from '@refinio/fotos.core';
import type {FotosShareSnapshotBlobPolicy} from '@refinio/fotos.core/share-publication';
import {formatPairedPeerDisplayName} from './FotosPairingInvitation';

export interface FotosSharePeerInstance {
    platform?: string;
    status?: string;
    deviceModel?: string;
    app?: string;
}

export interface FotosSharePeer {
    id: string;
    name: string;
    isFireTv: boolean;
    online: boolean;
}

export interface FotosLightboxShareCollection {
    id: string;
    name: string;
    photoCount: number;
    containsCurrentPhoto: boolean;
    editable: boolean;
    recipients: FotosSharePeer[];
    sharedWithFireTv: boolean;
}

export interface FotosLightboxShareModel {
    /** Editable collections already shared with at least one Fire TV peer. */
    fireTvSharedCollections: FotosLightboxShareCollection[];
    /** Editable collections shared with non-Fire-TV trusted peers. */
    otherSharedCollections: FotosLightboxShareCollection[];
    /** Editable manual collections that are not currently shared with any peer. */
    unsharedEditableCollections: FotosLightboxShareCollection[];
    /** Non-editable (native gallery) collections currently shared with any peer. */
    readOnlySharedCollections: FotosLightboxShareCollection[];
    /** Paired Fire TV peers (online first, then alphabetical). */
    fireTvPeers: FotosSharePeer[];
    /** Other trusted peers (online first, then alphabetical). */
    otherPeers: FotosSharePeer[];
    /** All trusted peers with Fire TV peers first. */
    allPeers: FotosSharePeer[];
}

const FIRE_TV_NAME_PATTERN = /fire\s*tv|fire\s*stick|^fire-[a-f0-9]{32}(?:@device\.fotos\.one)?$|\bfire\b|\btv\b/i;
const FIRE_TV_MODEL_PATTERN = /^aft|fire/i;

export function isFireTvPeer(
    peer: {id: string; name?: string},
    instances?: readonly FotosSharePeerInstance[],
): boolean {
    if (instances?.some(inst => {
        const platform = inst.platform?.toLowerCase() ?? '';
        const app = inst.app?.toLowerCase() ?? '';
        const model = inst.deviceModel ?? '';
        return platform === 'fire'
            || platform.includes('tv')
            || app.includes('fire')
            || FIRE_TV_MODEL_PATTERN.test(model);
    })) {
        return true;
    }
    const rawName = peer.name?.trim() ?? '';
    const displayName = formatPairedPeerDisplayName(peer.name, peer.id);
    return FIRE_TV_NAME_PATTERN.test(rawName) || FIRE_TV_NAME_PATTERN.test(displayName);
}

function comparePeers(left: FotosSharePeer, right: FotosSharePeer): number {
    if (left.isFireTv !== right.isFireTv) return left.isFireTv ? -1 : 1;
    if (left.online !== right.online) return left.online ? -1 : 1;
    return left.name.localeCompare(right.name);
}

function compareCollections(left: FotosLightboxShareCollection, right: FotosLightboxShareCollection): number {
    if (right.photoCount !== left.photoCount) return right.photoCount - left.photoCount;
    return left.name.localeCompare(right.name);
}

export function buildFotosLightboxShareModel(params: {
    ownerId: string | undefined;
    collections: readonly FotosCollection[];
    currentContentHash: string | undefined;
    trustedPeers: ReadonlyArray<{id: string; name: string}>;
    sharedCollectionIdsByPeer: ReadonlyMap<string, ReadonlySet<string>>;
    contactInstances?: ReadonlyMap<string, readonly FotosSharePeerInstance[]>;
}): FotosLightboxShareModel {
    const {
        ownerId,
        collections,
        currentContentHash,
        trustedPeers,
        sharedCollectionIdsByPeer,
        contactInstances,
    } = params;

    const peerById = new Map<string, FotosSharePeer>();
    for (const rawPeer of trustedPeers) {
        const instances = contactInstances?.get(rawPeer.id);
        const online = Boolean(instances?.some(inst => inst.status === 'online' || inst.status === 'syncing'));
        const peer: FotosSharePeer = {
            id: rawPeer.id,
            name: formatPairedPeerDisplayName(rawPeer.name, rawPeer.id),
            isFireTv: isFireTvPeer(rawPeer, instances),
            online,
        };
        peerById.set(peer.id, peer);
    }

    const allPeers = [...peerById.values()].sort(comparePeers);
    const fireTvPeers = allPeers.filter(peer => peer.isFireTv);
    const otherPeers = allPeers.filter(peer => !peer.isFireTv);

    const recipientsByCollectionId = new Map<string, FotosSharePeer[]>();
    for (const peer of allPeers) {
        const sharedIds = sharedCollectionIdsByPeer.get(peer.id);
        if (!sharedIds) continue;
        for (const collectionId of sharedIds) {
            const list = recipientsByCollectionId.get(collectionId) ?? [];
            list.push(peer);
            recipientsByCollectionId.set(collectionId, list);
        }
    }

    const fireTvSharedCollections: FotosLightboxShareCollection[] = [];
    const otherSharedCollections: FotosLightboxShareCollection[] = [];
    const unsharedEditableCollections: FotosLightboxShareCollection[] = [];
    const readOnlySharedCollections: FotosLightboxShareCollection[] = [];

    for (const collection of collections) {
        const editable = ownerId !== undefined && isFotosManualCollectionForOwner(collection.id, ownerId);
        const recipients = recipientsByCollectionId.get(collection.id) ?? [];
        const sharedWithFireTv = recipients.some(peer => peer.isFireTv);
        const item: FotosLightboxShareCollection = {
            id: collection.id,
            name: collection.name,
            photoCount: collection.photoHashes.size,
            containsCurrentPhoto: Boolean(currentContentHash && collection.photoHashes.has(currentContentHash)),
            editable,
            recipients,
            sharedWithFireTv,
        };

        if (editable) {
            if (sharedWithFireTv) {
                fireTvSharedCollections.push(item);
            } else if (recipients.length > 0) {
                otherSharedCollections.push(item);
            } else {
                unsharedEditableCollections.push(item);
            }
        } else if (recipients.length > 0) {
            readOnlySharedCollections.push(item);
        }
    }

    fireTvSharedCollections.sort(compareCollections);
    otherSharedCollections.sort(compareCollections);
    unsharedEditableCollections.sort(compareCollections);
    readOnlySharedCollections.sort(compareCollections);

    return {
        fireTvSharedCollections,
        otherSharedCollections,
        unsharedEditableCollections,
        readOnlySharedCollections,
        fireTvPeers,
        otherPeers,
        allPeers,
    };
}

export function formatShareRecipientsLabel(recipients: readonly FotosSharePeer[]): string {
    if (recipients.length === 0) return 'Not shared yet';
    if (recipients.length === 1) return recipients[0].name;
    return `${recipients[0].name} + ${recipients.length - 1} more`;
}

export interface AddPhotoToSharedCollectionDeps {
    syncAssetById: (assetId: string) => Promise<{
        syncedEntries: ReadonlyArray<{assetId: string; contentHash: string}>;
        deferredAssets: ReadonlyArray<unknown>;
        issues: ReadonlyArray<{reason: string}>;
    }>;
    addPhotosToCollection: (
        contentHashes: readonly string[],
        target: {id: string} | {name: string},
    ) => Promise<{collection: FotosCollection; addedCount: number; alreadyPresentCount: number}>;
    shareCollection: (
        collectionId: string,
        peerId: string,
        options: {
            snapshotBlobPolicy?: FotosShareSnapshotBlobPolicy;
            assetIdHints?: Readonly<Record<string, string>>;
        },
    ) => Promise<void>;
}

export interface AddPhotoToSharedCollectionParams {
    ownedContentHash?: string;
    activeAssetId?: string;
    target: {id: string} | {name: string};
    recipients: readonly FotosSharePeer[];
    onStatus?: (status: string) => void;
}

export interface AddPhotoToSharedCollectionResult {
    collection: FotosCollection;
    contentHash: string;
    added: boolean;
    alreadyPresent: boolean;
    publishedPeers: FotosSharePeer[];
    failedPeers: Array<{peer: FotosSharePeer; error: string}>;
}

/**
 * Ensure the current photo is indexed in Fotos, add it to the target collection,
 * and (re)publish the collection to every target peer (using thin-video policy
 * whenever a Fire TV is among the recipients).
 */
export async function addCurrentPhotoToSharedCollection(
    deps: AddPhotoToSharedCollectionDeps,
    params: AddPhotoToSharedCollectionParams,
): Promise<AddPhotoToSharedCollectionResult> {
    let contentHash = params.ownedContentHash;
    if (!contentHash) {
        if (!params.activeAssetId) {
            throw new Error('This photo cannot be added to a collection.');
        }
        params.onStatus?.('Downloading & indexing photo…');
        const summary = await deps.syncAssetById(params.activeAssetId);
        const synced = summary.syncedEntries.find(item => item.assetId === params.activeAssetId);
        if (!synced) {
            const fallback = summary.deferredAssets.length > 0
                ? 'This photo is stored in iCloud and could not be downloaded yet.'
                : 'This photo could not be added to Fotos.';
            throw new Error(summary.issues[0]?.reason ?? fallback);
        }
        contentHash = synced.contentHash;
    }

    params.onStatus?.('name' in params.target ? 'Creating collection…' : 'Adding to collection…');
    const result = await deps.addPhotosToCollection([contentHash], params.target);

    const uniquePeers: FotosSharePeer[] = [];
    const seen = new Set<string>();
    for (const peer of params.recipients) {
        if (!peer.id || seen.has(peer.id)) continue;
        seen.add(peer.id);
        uniquePeers.push(peer);
    }

    const snapshotBlobPolicy: FotosShareSnapshotBlobPolicy | undefined = uniquePeers.some(peer => peer.isFireTv)
        ? 'exclude-video-originals'
        : undefined;

    const assetIdHints = params.activeAssetId ? {[contentHash]: params.activeAssetId} : undefined;
    const shareOptions = {
        ...(snapshotBlobPolicy ? {snapshotBlobPolicy} : {}),
        ...(assetIdHints ? {assetIdHints} : {}),
    };

    const publishedPeers: FotosSharePeer[] = [];
    const failedPeers: Array<{peer: FotosSharePeer; error: string}> = [];

    for (const peer of uniquePeers) {
        params.onStatus?.(`Syncing to ${peer.name}…`);
        try {
            await deps.shareCollection(
                result.collection.id,
                peer.id,
                shareOptions,
            );
            publishedPeers.push(peer);
        } catch (error) {
            failedPeers.push({
                peer,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    return {
        collection: result.collection,
        contentHash,
        added: result.addedCount > 0,
        alreadyPresent: result.addedCount === 0 && result.alreadyPresentCount > 0,
        publishedPeers,
        failedPeers,
    };
}

export function formatAddPhotoToSharedCollectionNotice(result: AddPhotoToSharedCollectionResult): string {
    const base = result.added
        ? `Added to "${result.collection.name}"`
        : `Already in "${result.collection.name}"`;
    if (result.publishedPeers.length > 0 && result.failedPeers.length === 0) {
        const target = result.publishedPeers.length === 1
            ? result.publishedPeers[0].name
            : `${result.publishedPeers.length} devices`;
        return `${base} · Synced to ${target}.`;
    }
    if (result.publishedPeers.length > 0 && result.failedPeers.length > 0) {
        return `${base} · Synced to ${result.publishedPeers[0].name} (${result.failedPeers.length} failed).`;
    }
    if (result.failedPeers.length > 0) {
        return `${base}, but sync failed: ${result.failedPeers[0].error}`;
    }
    return `${base}.`;
}
