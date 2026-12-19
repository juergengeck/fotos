import {
    buildFotosShareCertificateId,
    buildFotosShareManifestId,
    getOwnedFotosManifestId,
    isActiveFotosShareCertificate,
    projectFotosEntryReferences,
    type FotosEntry,
    type FotosManifest,
    type FotosShareCertificate,
} from '@refinio/fotos.core';
import {
    commitFotosShareScope,
    grantFotosShareScopeToPerson,
    createFotosSharePublicationDeps,
    type FotosShareSnapshotBlobPolicy,
} from '@refinio/fotos.core/share-publication';
import type {IdAccess, Person} from '@refinio/one.core/lib/recipes.js';
import {getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {getObjectByIdHash} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {sign} from '@refinio/one.models/lib/misc/Signature.js';

const publicationDeps = createFotosSharePublicationDeps(async (hash, issuer) => (await sign(hash, issuer)).hash);

async function resolveCollectionEntries(
    owner: SHA256IdHash<Person>,
    owned: FotosManifest,
    collectionId: string,
    allowEmpty = false,
): Promise<{entryHashes: SHA256Hash<FotosEntry>[]; name?: string}> {
    if (owned.id !== getOwnedFotosManifestId(owner)) throw new Error('Your Fotos library changed.');
    let members: Set<string> | undefined;
    let collectionName: string | undefined;
    if (owned.collections?.size) {
        try {
            const collectionIdHash = await calculateIdHashOfObj({$type$: 'FotosCollection', id: collectionId});
            const storedCollection = await getObjectByIdHash(collectionIdHash as any);
            if (
                storedCollection?.obj?.$type$ === 'FotosCollection'
                && storedCollection.obj.id === collectionId
                && storedCollection.hash
                && owned.collections.has(storedCollection.hash as any)
            ) {
                members = storedCollection.obj.photoHashes;
                if (typeof storedCollection.obj.name === 'string' && storedCollection.obj.name.trim()) {
                    collectionName = storedCollection.obj.name.trim();
                }
            }
        } catch {
            // Fall back to manifest collection scan when the referenced version is not head.
        }
    }
    if (!members) {
        for (const ref of owned.collections ?? []) {
            const collection = await getObjectWithType(ref, 'FotosCollection');
            if (collection.id === collectionId) {
                members = collection.photoHashes;
                if (typeof collection.name === 'string' && collection.name.trim()) {
                    collectionName = collection.name.trim();
                }
                break;
            }
        }
    }
    if (!members?.size) {
        if (allowEmpty) return {entryHashes: [], ...(collectionName ? {name: collectionName} : {})};
        throw new Error('Choose a collection with photos from your library.');
    }

    const references: Array<{hash: SHA256Hash<FotosEntry>; entry: FotosEntry}> = [];
    const unresolved = new Set<string>(members);
    const memberList = [...members];

    // Fast path: resolve only this collection's members in O(|collection|) via id-hash
    // lookup and confirm membership in owned.entries (O(1)) instead of scanning the entire library.
    for (let offset = 0; offset < memberList.length; offset += 16) {
        const chunk = memberList.slice(offset, offset + 16);
        await Promise.all(chunk.map(async contentHash => {
            try {
                const entryIdHash = await calculateIdHashOfObj({$type$: 'FotosEntry', contentHash});
                const stored = await getObjectByIdHash(entryIdHash as SHA256IdHash<FotosEntry>);
                if (
                    stored?.obj?.$type$ === 'FotosEntry'
                    && stored.hash
                    && owned.entries.has(stored.hash as SHA256Hash<FotosEntry>)
                ) {
                    references.push({hash: stored.hash as SHA256Hash<FotosEntry>, entry: stored.obj});
                    unresolved.delete(contentHash);
                }
            } catch {
                // Fall back to manifest entry scan for any entry whose owned hash isn't head.
            }
        }));
    }

    if (unresolved.size > 0 && owned.entries.size > 0) {
        const entryRefs = [...owned.entries];
        for (let offset = 0; offset < entryRefs.length && unresolved.size > 0; offset += 32) {
            const chunk = entryRefs.slice(offset, offset + 32);
            const loaded = await Promise.all(chunk.map(async hash => {
                try {
                    const entry = await getObjectWithType(hash, 'FotosEntry');
                    return {hash, entry};
                } catch {
                    return undefined;
                }
            }));
            for (const item of loaded) {
                if (item && unresolved.has(item.entry.contentHash)) {
                    references.push(item);
                    unresolved.delete(item.entry.contentHash);
                }
            }
        }
    }

    const selected = projectFotosEntryReferences(references);
    if (!allowEmpty && selected.length !== members.size) {
        throw new Error('Some collection photos are unavailable in your library.');
    }
    return {
        entryHashes: selected.map(({hash}) => hash as SHA256Hash<FotosEntry>),
        ...(collectionName ? {name: collectionName} : {}),
    };
}

/**
 * Resolve all collection members within the exact owner root before granting any access.
 *
 * Thin display receivers (e.g. Fire TV) pass
 * `snapshotBlobPolicy: 'exclude-video-originals'` so CHUM never imports raw
 * video originals onto the stick; playback streams them on demand instead.
 */
export async function shareFotosMobileCollection(
    owner: SHA256IdHash<Person>,
    owned: FotosManifest,
    collectionId: string,
    recipient: SHA256IdHash<Person>,
    options: {snapshotBlobPolicy?: FotosShareSnapshotBlobPolicy} = {},
): Promise<void> {
    const {entryHashes, name} = await resolveCollectionEntries(owner, owned, collectionId, false);
    await grantFotosShareScopeToPerson({
        issuer: owner, scope: {kind: 'collection', id: collectionId},
        ...(name ? {scopeName: name} : {}),
        recipient,
        entryHashes, snapshotBlobPolicy: options.snapshotBlobPolicy,
    }, publicationDeps);
}

/**
 * Authorize one content hash for stream-lease minting: the stable scope key
 * of the first shared collection containing it, or null when no active
 * certificate covers it. Sorted for determinism: renewals compare this key,
 * so withdrawing the covering share flips it and revokes the lease
 * (fail-closed; a still-authorized duplicate share re-opens on demand).
 */
export async function findAuthorizingCollectionScopeForContent(
    owner: SHA256IdHash<Person>,
    owned: FotosManifest,
    contentHash: string,
    recipient: SHA256IdHash<Person>,
): Promise<string | null> {
    if (owned.id !== getOwnedFotosManifestId(owner)) throw new Error('Your Fotos library changed.');
    const candidateIds: string[] = [];
    for (const ref of owned.collections ?? []) {
        let collection;
        try {
            collection = await getObjectWithType(ref, 'FotosCollection');
        } catch {
            continue;
        }
        if (typeof collection?.id === 'string' && collection.photoHashes instanceof Set
            && collection.photoHashes.has(contentHash)) {
            candidateIds.push(collection.id);
        }
    }
    if (candidateIds.length === 0) return null;
    const shared = await listFotosCollectionIdsSharedWithPeer(owner, candidateIds, recipient);
    const [first] = [...shared].sort();
    return first === undefined ? null : `collection:${first}`;
}

/** Return the subset of collection IDs currently actively shared by `owner` with `recipient`. */
export async function listFotosCollectionIdsSharedWithPeer(
    owner: SHA256IdHash<Person>,
    collectionIds: readonly string[],
    recipient: SHA256IdHash<Person>,
): Promise<Set<string>> {
    const shared = new Set<string>();
    await Promise.all(collectionIds.map(async collectionId => {
        const id = buildFotosShareCertificateId(String(owner), String(recipient), {
            kind: 'collection',
            id: collectionId,
        });
        try {
            const idHash = await calculateIdHashOfObj({$type$: 'FotosShareCertificate', id});
            const stored = await getObjectByIdHash(idHash as SHA256IdHash<FotosShareCertificate>);
            if (
                stored?.obj?.$type$ === 'FotosShareCertificate'
                && isActiveFotosShareCertificate(stored.obj)
            ) {
                shared.add(collectionId);
            }
        } catch {
            // No certificate yet for this collection/recipient pair.
        }
    }));
    return shared;
}

/** Revoke one peer's access to a collection while preserving other direct recipients. */
export async function revokeFotosMobileCollectionForPeer(
    owner: SHA256IdHash<Person>,
    owned: FotosManifest,
    collectionId: string,
    recipient: SHA256IdHash<Person>,
    reason = 'Collection removed from shared device',
): Promise<void> {
    const {entryHashes, name} = await resolveCollectionEntries(owner, owned, collectionId, true);
    const scope = {kind: 'collection' as const, id: collectionId};
    const manifestId = buildFotosShareManifestId(String(owner), scope);
    let existingPersons: string[] = [];
    try {
        const manifestIdHash = await calculateIdHashOfObj({$type$: 'FotosShareManifest', id: manifestId});
        const idAccessIdHash = await calculateIdHashOfObj({$type$: 'IdAccess', id: manifestIdHash});
        const idAccess = await getObjectByIdHash(idAccessIdHash as SHA256IdHash<IdAccess>);
        if (idAccess?.obj?.$type$ === 'IdAccess' && Array.isArray(idAccess.obj.person)) {
            existingPersons = idAccess.obj.person.map(String);
        }
    } catch {
        // No IdAccess found; revoking solely this recipient is safe.
    }

    const previousPersonIds = Array.from(new Set([...existingPersons, String(recipient)]));
    const nextPersonIds = previousPersonIds.filter(personId => personId !== String(recipient));

    await commitFotosShareScope({
        issuer: owner,
        scope,
        ...(name ? {scopeName: name} : {}),
        previousPersonIds,
        nextPersonIds,
        entryHashes,
        revocationReason: reason,
    }, publicationDeps);
}
