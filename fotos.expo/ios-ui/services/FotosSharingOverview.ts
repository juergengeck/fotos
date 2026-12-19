import type {FotosEntry} from '@refinio/fotos.core';
import type {ReceivedFotosShareScope} from '@refinio/fotos.core/received-shares';
import type {FotosGalleryLibrary} from './FotosMobileGallery';
import type {FotosNativeAlbumSummary} from './FotosMediaLibrarySync';
import {formatPairedPeerDisplayName} from './FotosPairingInvitation';

export interface FotosSharingPeerSummary {
    id: string;
    name: string;
    sharedCollectionCount: number;
}

export interface FotosSharedPreviewItem {
    id: string;
    entry: FotosEntry;
    assetId?: string;
    name: string;
}

export interface OutboundSharedCollectionItem {
    kind: 'outbound';
    id: string;
    name: string;
    photoCount: number;
    photoHashes: ReadonlySet<string>;
    recipients: Array<{id: string; name: string}>;
    coverEntry?: FotosEntry;
    coverAssetId?: string;
    previewItems: FotosSharedPreviewItem[];
    subtitle: string;
}

export interface InboundSharedScopeItem {
    kind: 'inbound';
    id: string;
    title: string;
    issuerId: string;
    issuerName: string;
    photoCount: number;
    photoHashes: ReadonlySet<string>;
    entries: FotosEntry[];
    coverEntry?: FotosEntry;
    previewItems: FotosSharedPreviewItem[];
    subtitle: string;
}

export type ActiveSharedSelection =
    | {
        kind: 'outbound';
        id: string;
        title: string;
        subtitle: string;
        photoHashes: ReadonlySet<string>;
        primaryPeer?: {id: string; name: string};
    }
    | {
        kind: 'inbound';
        id: string;
        title: string;
        subtitle: string;
        photoHashes: ReadonlySet<string>;
    };

export interface FotosSharingOverviewModel {
    outbound: OutboundSharedCollectionItem[];
    inbound: InboundSharedScopeItem[];
    peers: FotosSharingPeerSummary[];
}

const OPAQUE_SCOPE_ID_RE = /^(?:fotos-[a-z0-9-]+:|(?:[0-9a-f]{64})|(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))/i;
const GENERIC_FOLDER_NAMES = new Set(['photo library', 'shared files', 'photos', '']);

function formatPhotoCount(count: number): string {
    return `${count} ${count === 1 ? 'photo' : 'photos'}`;
}

function formatRecipientList(recipients: ReadonlyArray<{name: string}>): string {
    if (recipients.length === 0) return '';
    if (recipients.length === 1) return `Shared with ${recipients[0].name}`;
    return `${recipients[0].name} + ${recipients.length - 1} more`;
}

function deriveInboundScopeTitle(scope: ReceivedFotosShareScope, entries: readonly FotosEntry[]): string {
    const manifestName = scope.scopeName?.trim();
    if (manifestName) return manifestName;
    if (scope.scope.kind === 'gallery') return 'Shared Library';
    if (scope.scope.kind === 'person') return 'Shared People';
    const rawId = scope.scope.id.trim();
    if (rawId && !OPAQUE_SCOPE_ID_RE.test(rawId) && rawId.length <= 80) {
        return rawId;
    }
    const folders = new Set<string>();
    for (const entry of entries) {
        const folder = entry.folderPath?.trim();
        if (folder && !GENERIC_FOLDER_NAMES.has(folder.toLocaleLowerCase())) {
            folders.add(folder.split('/').pop() ?? folder);
        }
    }
    if (folders.size === 1) {
        return [...folders][0];
    }
    return 'Shared Collection';
}

const PREVIEW_THUMBNAIL_LIMIT = 8;

function entryDateKey(entry: FotosEntry): string {
    return [entry.capturedAt, entry.exifDate, entry.updatedAt].find(
        date => date && Number.isFinite(Date.parse(date)),
    ) ?? '';
}

function buildPreviewItems(
    entries: readonly FotosEntry[],
    assetByHash?: ReadonlyMap<string, string>,
): FotosSharedPreviewItem[] {
    return [...entries]
        .sort((left, right) => entryDateKey(right).localeCompare(entryDateKey(left))
            || left.contentHash.localeCompare(right.contentHash))
        .slice(0, PREVIEW_THUMBNAIL_LIMIT)
        .map(entry => {
            const assetId = assetByHash?.get(entry.contentHash);
            return {
                id: entry.contentHash,
                entry,
                ...(assetId ? {assetId} : {}),
                name: entry.originalFilename ?? entry.sourcePath?.split('/').pop() ?? 'Photo',
            };
        });
}

function entryMatchesQuery(entry: FotosEntry | undefined, query: string): boolean {
    if (!entry) return false;
    return [
        entry.originalFilename,
        entry.sourcePath,
        entry.folderPath,
        entry.exifCamera,
        entry.exifLens,
        ...(entry.tags ?? []),
    ].some(value => value?.toLocaleLowerCase().includes(query));
}

export function buildFotosSharingOverview(params: {
    library: FotosGalleryLibrary;
    trustedPeers: ReadonlyArray<{id: string; name: string}>;
    sharedCollectionIdsByPeer: ReadonlyMap<string, ReadonlySet<string>>;
    nativeAlbums?: ReadonlyMap<string, Pick<FotosNativeAlbumSummary, 'assetCount' | 'coverAssetId'>>;
    search?: string;
}): FotosSharingOverviewModel {
    const {library, trustedPeers, sharedCollectionIdsByPeer, nativeAlbums, search} = params;
    const query = search?.trim().toLocaleLowerCase() ?? '';

    const peerNameById = new Map<string, string>();
    const peers: FotosSharingPeerSummary[] = trustedPeers.map(peer => {
        const displayName = formatPairedPeerDisplayName(peer.name, peer.id);
        peerNameById.set(peer.id, displayName);
        return {
            id: peer.id,
            name: displayName,
            sharedCollectionCount: sharedCollectionIdsByPeer.get(peer.id)?.size ?? 0,
        };
    });

    const ownedByHash = new Map<string, FotosEntry>();
    for (const entry of library.owned) {
        ownedByHash.set(entry.contentHash, entry);
    }

    const assetByHash = new Map<string, string>();
    for (const [assetId, contentHash] of library.localHashes.entries()) {
        if (!assetByHash.has(contentHash)) {
            assetByHash.set(contentHash, assetId);
        }
    }

    const recipientsByCollectionId = new Map<string, Array<{id: string; name: string}>>();
    for (const peer of peers) {
        const sharedIds = sharedCollectionIdsByPeer.get(peer.id);
        if (!sharedIds) continue;
        for (const collectionId of sharedIds) {
            const list = recipientsByCollectionId.get(collectionId) ?? [];
            list.push({id: peer.id, name: peer.name});
            recipientsByCollectionId.set(collectionId, list);
        }
    }

    const outbound: OutboundSharedCollectionItem[] = [];
    for (const collection of library.collections) {
        const recipients = recipientsByCollectionId.get(collection.id);
        if (!recipients || recipients.length === 0) continue;

        const collectionEntries: FotosEntry[] = [];
        let fallbackAssetId: string | undefined;
        let matchesPhoto = false;
        for (const hash of collection.photoHashes) {
            const entry = ownedByHash.get(hash);
            if (entry) {
                collectionEntries.push(entry);
            }
            if (!fallbackAssetId) {
                fallbackAssetId = assetByHash.get(hash);
            }
            if (query && !matchesPhoto && entryMatchesQuery(entry, query)) {
                matchesPhoto = true;
            }
        }
        const previewItems = buildPreviewItems(collectionEntries, assetByHash);
        const coverEntry = previewItems[0]?.entry;
        let coverAssetId = previewItems[0]?.assetId ?? fallbackAssetId;
        const nativeSummary = nativeAlbums?.get(collection.id);
        if (!coverAssetId && nativeSummary?.coverAssetId) {
            coverAssetId = nativeSummary.coverAssetId;
        }
        const photoCount = Math.max(collection.photoHashes.size, nativeSummary?.assetCount ?? 0);

        if (query) {
            const matchesHeader = collection.name.toLocaleLowerCase().includes(query)
                || recipients.some(peer => peer.name.toLocaleLowerCase().includes(query));
            if (!matchesHeader && !matchesPhoto) continue;
        }

        outbound.push({
            kind: 'outbound',
            id: collection.id,
            name: collection.name,
            photoCount,
            photoHashes: collection.photoHashes,
            recipients,
            ...(coverEntry ? {coverEntry} : {}),
            ...(coverAssetId ? {coverAssetId} : {}),
            previewItems,
            subtitle: `${formatPhotoCount(photoCount)} · ${formatRecipientList(recipients)}`,
        });
    }
    outbound.sort((left, right) => right.photoCount - left.photoCount || left.name.localeCompare(right.name));

    const inbound: InboundSharedScopeItem[] = [];
    const activeScopes = (library.sharedScopes ?? []).filter(
        scope => scope.status === 'active' && scope.verified,
    );

    for (const scope of activeScopes) {
        const uniqueEntries = new Map<string, FotosEntry>();
        for (const entry of scope.entries) {
            if (!uniqueEntries.has(entry.contentHash)) {
                uniqueEntries.set(entry.contentHash, entry);
            }
        }
        const entries = [...uniqueEntries.values()];
        const photoCount = scope.photoCount ?? entries.length;
        const issuerName = peerNameById.get(scope.issuer)
            ?? formatPairedPeerDisplayName(undefined, scope.issuer);
        const title = deriveInboundScopeTitle(scope, entries);

        if (query) {
            const matchesHeader = title.toLocaleLowerCase().includes(query)
                || issuerName.toLocaleLowerCase().includes(query);
            const matchesEntry = entries.some(entry => entryMatchesQuery(entry, query));
            if (!matchesHeader && !matchesEntry) continue;
        }

        const previewItems = buildPreviewItems(entries, assetByHash);
        const coverEntry = previewItems.find(item => Boolean(item.entry.thumb))?.entry ?? previewItems[0]?.entry;
        inbound.push({
            kind: 'inbound',
            id: scope.certificateIdHash,
            title,
            issuerId: scope.issuer,
            issuerName,
            photoCount,
            photoHashes: new Set(entries.map(entry => entry.contentHash)),
            entries,
            ...(coverEntry ? {coverEntry} : {}),
            previewItems,
            subtitle: `${formatPhotoCount(photoCount)} · From ${issuerName}`,
        });
    }

    if (activeScopes.length === 0 && library.shared.length > 0) {
        const uniqueEntries = new Map<string, FotosEntry>();
        for (const entry of library.shared) {
            if (!uniqueEntries.has(entry.contentHash)) {
                uniqueEntries.set(entry.contentHash, entry);
            }
        }
        const entries = [...uniqueEntries.values()];
        if (!query || entries.some(entry => entryMatchesQuery(entry, query)) || 'shared with you'.includes(query)) {
            const previewItems = buildPreviewItems(entries, assetByHash);
            const coverEntry = previewItems.find(item => Boolean(item.entry.thumb))?.entry ?? previewItems[0]?.entry;
            inbound.push({
                kind: 'inbound',
                id: 'inbound:shared',
                title: 'Shared Photos',
                issuerId: '',
                issuerName: 'Trusted peer',
                photoCount: entries.length,
                photoHashes: new Set(entries.map(entry => entry.contentHash)),
                entries,
                ...(coverEntry ? {coverEntry} : {}),
                previewItems,
                subtitle: `${formatPhotoCount(entries.length)} · Shared with you`,
            });
        }
    }

    return {outbound, inbound, peers};
}
