import type {OneVersionedObjectTypes, Person} from '@refinio/one.core/lib/recipes.js';
import {createAccess} from '@refinio/one.core/lib/access.js';
import {SET_ACCESS_MODE} from '@refinio/one.core/lib/storage-base-common.js';
import {
    getObjectByIdHash,
    isMissingVersionHeadError,
    materializeVersionedObject,
    storeVersionedObject,
    storeVersionedObjectIfCurrentHash,
} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import {
    determineChildrenFromHash,
    type ChildObject,
} from '@refinio/one.core/lib/util/determine-children.js';
import {getObject} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    createActiveFotosShareCertificate,
    createFotosShareCertificateChain,
    createFotosShareIndex,
    createFotosShareManifest,
    createRevokedFotosShareCertificate,
    buildFotosShareCertificateId,
    buildFotosShareCertificateChainId,
    buildFotosShareIndexId,
    type FotosShareSnapshotChild,
    type FotosShareScope,
} from './share-model.js';
import type {
    FotosEntry,
    FotosShareCertificate,
    FotosShareCertificateChain,
    FotosShareIndex,
    FotosShareManifest,
} from './recipes/FotosRecipes.js';
import type {FotosMediaVariant} from './recipes/FotosMediaRecipes.js';

interface StoredVersion<T extends OneVersionedObjectTypes> {
    obj: T;
    hash: SHA256Hash<T>;
    idHash: SHA256IdHash<T>;
}

export interface FotosShareCertificateDeps {
    calculateIdHash(object: unknown): Promise<SHA256IdHash<any>>;
    getByIdHash(idHash: SHA256IdHash<any>): Promise<StoredVersion<any>>;
    storeVersioned<T extends OneVersionedObjectTypes>(object: T): Promise<StoredVersion<T>>;
    /**
     * Conditionally commit a versioned object only when the current version head
     * still matches `expectedCurrentHash` (`null` means no version exists yet).
     */
    storeVersionedIfCurrentHash?<T extends OneVersionedObjectTypes>(
        object: T,
        expectedCurrentHash: SHA256Hash<T> | null,
    ): Promise<StoredVersion<T>>;
    /**
     * Store an exact immutable versioned object without advancing its version
     * head (used to publish thin video entries/variants without mutating the
     * sender's local original-backed heads).
     */
    materializeVersioned?<T extends OneVersionedObjectTypes>(
        object: T,
    ): Promise<StoredVersion<T>>;
    signVersion(hash: SHA256Hash<any>, issuer: SHA256IdHash<Person>): Promise<SHA256Hash<any>>;
    setAccess(entries: Array<Record<string, unknown>>): Promise<void>;
    resolveEntryChildren(hash: SHA256Hash<FotosEntry>): Promise<ChildObject[]>;
    /**
     * Load one versioned payload by content hash for snapshot filtering.
     * Required only when a snapshot blob policy needs entry/variant metadata.
     */
    loadSnapshotObject?(hash: SHA256Hash<any>): Promise<unknown>;
}

/** Use ONE storage and access defaults with the platform's signing implementation. */
export function createFotosSharePublicationDeps(
    signVersion: FotosShareCertificateDeps['signVersion'],
): FotosShareCertificateDeps {
    return {
        calculateIdHash: object => calculateIdHashOfObj(object as any),
        getByIdHash: idHash => getObjectByIdHash(idHash as any) as Promise<StoredVersion<any>>,
        storeVersioned: object => storeVersionedObject(object as any) as Promise<StoredVersion<any>>,
        storeVersionedIfCurrentHash: (object, expectedCurrentHash) =>
            storeVersionedObjectIfCurrentHash(
                object as any,
                expectedCurrentHash as any,
            ) as Promise<StoredVersion<any>>,
        materializeVersioned: object =>
            materializeVersionedObject(object as any) as Promise<StoredVersion<any>>,
        signVersion,
        setAccess: async entries => {
            await createAccess(entries as any);
        },
        resolveEntryChildren: hash => determineChildrenFromHash(hash),
        loadSnapshotObject: hash => getObject(hash),
    };
}

/**
 * Which blobs enter `FotosShareManifest` closures.
 *
 * - `'all'`: every blob reachable from the shared entries (today's behavior,
 *   used for full-fidelity desktop/Filer shares).
 * - `'exclude-video-originals'`: video entries keep their metadata (`contentHash`,
 *   `mime`, poster `thumb` / `thumbnail`-role blobs, and blob-free `original`
 *   variant metadata), but thin snapshots are materialized without any direct
 *   or transitive reference to raw `original`-role video blobs so ONE's
 *   recursive traversal and CHUM never transfer multi-GB originals onto thin
 *   receivers (e.g. Fire TV). The sender's local version heads remain untouched.
 */
export type FotosShareSnapshotBlobPolicy = 'all' | 'exclude-video-originals';

export type FotosSharePublicationPhase =
    | 'scope-closure'
    | 'scope-root-load-or-create'
    | 'certificate-status-check'
    | 'certificate-store'
    | 'certificate-sign'
    | 'certificate-chain-store'
    | 'share-index-access'
    | 'share-index-store'
    | 'manifest-access-replace'
    | 'manifest-store';

export type FotosSharePublicationTrace = <T>(
    scope: FotosShareScope,
    phase: FotosSharePublicationPhase,
    operation: () => Promise<T>,
) => Promise<T>;

const runPublicationPhase: FotosSharePublicationTrace = (_scope, _phase, operation) => operation();

export interface CommitFotosShareScopeParams {
    issuer: SHA256IdHash<Person>;
    scope: FotosShareScope;
    /** Optional human-readable title for the shared gallery or collection. */
    scopeName?: string;
    previousPersonIds: readonly string[];
    nextPersonIds: readonly string[];
    entryHashes: readonly SHA256Hash<FotosEntry>[];
    revocationReason?: string;
    /**
     * Which blobs enter `snapshotBlobs`. Defaults to `'all'`.
     * Thin display receivers (e.g. Fire TV video shares) use
     * `'exclude-video-originals'`.
     */
    snapshotBlobPolicy?: FotosShareSnapshotBlobPolicy;
}

export interface FotosShareCertificateTransition {
    personId: string;
    status: 'active' | 'revoked';
    certificateIdHash: string;
    certificateHash: string;
    signatureHash: string;
    chainIdHash: string;
    chainHash: string;
    indexIdHash: string;
    indexHash: string;
}

export interface CommitFotosShareScopeResult {
    manifestIdHash: string;
    manifestHash: string;
    transitions: FotosShareCertificateTransition[];
}

function uniquePersonIds(values: readonly string[]): string[] {
    return Array.from(new Set(values.map(value => value.trim()).filter(Boolean))).sort();
}

function sameHashSet(left: Iterable<unknown>, right: Iterable<unknown>): boolean {
    const leftValues = new Set(Array.from(left, String));
    const rightValues = new Set(Array.from(right, String));
    return leftValues.size === rightValues.size
        && Array.from(leftValues).every(value => rightValues.has(value));
}

function sameStringArray(left: readonly unknown[] | undefined, right: readonly unknown[]): boolean {
    return Array.isArray(left)
        && left.length === right.length
        && left.every((value, index) => String(value) === String(right[index]));
}

function sameFotosShareManifest(
    current: Partial<FotosShareManifest>,
    next: FotosShareManifest,
): boolean {
    return (current.scopeName ?? undefined) === (next.scopeName ?? undefined)
        && sameHashSet(current.entries ?? [], next.entries)
        && sameHashSet(current.snapshotObjects ?? [], next.snapshotObjects)
        && sameHashSet(current.snapshotIds ?? [], next.snapshotIds)
        && sameHashSet(current.snapshotBlobs ?? [], next.snapshotBlobs ?? [])
        && sameHashSet(current.snapshotClobs ?? [], next.snapshotClobs ?? [])
        && sameStringArray(current.snapshotOrder, next.snapshotOrder);
}

async function hasCurrentCertificateStatus(
    issuer: SHA256IdHash<Person>,
    subject: SHA256IdHash<Person>,
    scope: FotosShareScope,
    status: FotosShareCertificate['status'],
    deps: FotosShareCertificateDeps,
): Promise<boolean> {
    const id = buildFotosShareCertificateId(String(issuer), String(subject), scope);
    const idHash = await deps.calculateIdHash({$type$: 'FotosShareCertificate', id});
    try {
        const current = await deps.getByIdHash(idHash);
        if (
            current.obj?.$type$ !== 'FotosShareCertificate'
            || current.obj.status !== status
        ) return false;

        // Certificates created before the transfer-chain model existed are not
        // discoverable by recipients. Treat them as incomplete so the normal
        // transition path mints and publishes a signed chain-backed version.
        const chainId = buildFotosShareCertificateChainId(
            String(issuer),
            String(subject),
            scope,
        );
        const chainIdHash = await deps.calculateIdHash({
            $type$: 'FotosShareCertificateChain',
            id: chainId,
        });
        const currentChain = await deps.getByIdHash(chainIdHash);
        if (
            currentChain.obj?.$type$ !== 'FotosShareCertificateChain'
            || String(currentChain.obj.issuer) !== String(issuer)
            || String(currentChain.obj.subject) !== String(subject)
            || currentChain.obj.scopeKind !== scope.kind
            || currentChain.obj.scopeId !== scope.id
            || String(currentChain.obj.certificate) !== String(current.hash)
        ) return false;

        // Shares created before FotosShareIndex existed are not reachable by
        // walking the per-(issuer, subject) DAG root. Treat them as incomplete
        // so the normal transition path publishes them into FotosShareIndex.
        const indexId = buildFotosShareIndexId(String(issuer), String(subject));
        const indexIdHash = await deps.calculateIdHash({
            $type$: 'FotosShareIndex',
            id: indexId,
        });
        const currentIndex = await deps.getByIdHash(indexIdHash);
        return currentIndex.obj?.$type$ === 'FotosShareIndex'
            && String(currentIndex.obj.issuer) === String(issuer)
            && String(currentIndex.obj.subject) === String(subject)
            && currentIndex.obj.chains instanceof Set
            && currentIndex.obj.chains.has(currentChain.hash);
    } catch {
        return false;
    }
}

const MAX_SHARE_INDEX_COMMIT_ATTEMPTS = 32;
const fallbackShareIndexLocks = new Map<string, Promise<unknown>>();

function isMissingStorageObject(error: unknown): boolean {
    if (isMissingVersionHeadError(error)) return true;
    const candidate = error as {name?: unknown; code?: unknown; message?: unknown} | null;
    if (
        candidate?.name === 'FileNotFoundError'
        || candidate?.code === 'SB-READ2'
        || candidate?.code === 'ENOENT'
    ) {
        return true;
    }
    return typeof candidate?.message === 'string' && /file not found/i.test(candidate.message);
}

function isVersionedCurrentHashConflict(error: unknown): boolean {
    const candidate = error as {name?: unknown} | null;
    return candidate?.name === 'VersionedObjectCurrentHashConflictError';
}

async function serializeFallbackIndexUpdate<T>(
    key: string,
    operation: () => Promise<T>,
): Promise<T> {
    const previous = fallbackShareIndexLocks.get(key) ?? Promise.resolve();
    const run = previous.then(operation);
    const tracked = run.then(
        () => undefined,
        () => undefined,
    ).finally(() => {
        if (fallbackShareIndexLocks.get(key) === tracked) {
            fallbackShareIndexLocks.delete(key);
        }
    });
    fallbackShareIndexLocks.set(key, tracked);
    return run;
}

async function buildNextShareIndex(
    certificate: FotosShareCertificate,
    chain: FotosShareCertificateChain,
    storedChainHash: SHA256Hash<FotosShareCertificateChain>,
    indexIdHash: SHA256IdHash<FotosShareIndex>,
    deps: FotosShareCertificateDeps,
): Promise<{index: FotosShareIndex; expectedCurrentHash: SHA256Hash<FotosShareIndex> | null}> {
    const nextChains = new Set<SHA256Hash<FotosShareCertificateChain>>();
    let expectedCurrentHash: SHA256Hash<FotosShareIndex> | null = null;
    try {
        const existing = await deps.getByIdHash(indexIdHash) as StoredVersion<FotosShareIndex>;
        if (existing.obj?.$type$ === 'FotosShareIndex' && existing.obj.chains instanceof Set) {
            expectedCurrentHash = existing.hash;
            for (const existingHash of existing.obj.chains) {
                if (String(existingHash) === String(storedChainHash)) continue;
                if (deps.loadSnapshotObject) {
                    try {
                        const existingChain = await deps.loadSnapshotObject(existingHash) as
                            | Partial<FotosShareCertificateChain>
                            | undefined;
                        if (
                            existingChain?.$type$ === 'FotosShareCertificateChain'
                            && existingChain.id === chain.id
                        ) continue;
                    } catch {
                        // Retain an unreadable sibling chain rather than silently dropping it.
                    }
                }
                nextChains.add(existingHash);
            }
        }
    } catch (error) {
        if (!isMissingStorageObject(error)) throw error;
        // First share published for this (issuer, subject) pair.
    }
    nextChains.add(storedChainHash);
    const index = createFotosShareIndex({
        issuer: certificate.issuer,
        subject: certificate.subject,
        chains: nextChains,
    });
    return {index, expectedCurrentHash};
}

async function storeAndPublishCertificate(
    certificate: FotosShareCertificate,
    deps: FotosShareCertificateDeps,
    trace: FotosSharePublicationTrace,
): Promise<FotosShareCertificateTransition> {
    const scope: FotosShareScope = {
        kind: certificate.scopeKind,
        id: certificate.scopeId,
    };
    const stored = await trace(
        scope,
        'certificate-store',
        () => deps.storeVersioned(certificate),
    );
    const signatureHash = await trace(
        scope,
        'certificate-sign',
        () => deps.signVersion(stored.hash, certificate.issuer),
    );
    const chain = createFotosShareCertificateChain({
        issuer: certificate.issuer,
        subject: certificate.subject,
        scope,
        certificate: stored.hash,
        signature: signatureHash,
    });
    const storedChain = await trace(
        scope,
        'certificate-chain-store',
        () => deps.storeVersioned(chain),
    );
    const indexId = buildFotosShareIndexId(
        String(certificate.issuer),
        String(certificate.subject),
    );
    const indexIdHash = await deps.calculateIdHash({
        $type$: 'FotosShareIndex',
        id: indexId,
    }) as SHA256IdHash<FotosShareIndex>;

    const commitShareIndex = async (): Promise<StoredVersion<FotosShareIndex>> => {
        let prepared = await trace(
            scope,
            'share-index-access',
            async () => {
                const candidate = await buildNextShareIndex(
                    certificate,
                    chain,
                    storedChain.hash,
                    indexIdHash,
                    deps,
                );
                // Retain this IdAccess after revocation and establish it before storing the
                // index version. The store event is the feed-forward checkpoint that makes
                // an already-running CHUM session observe the complete index+chain+cert+signature DAG.
                await deps.setAccess([
                    {
                        id: indexIdHash,
                        person: [certificate.subject],
                        hashGroup: [],
                        mode: SET_ACCESS_MODE.ADD,
                    },
                ]);
                return candidate;
            },
        );

        return await trace(
            scope,
            'share-index-store',
            async () => {
                if (!deps.storeVersionedIfCurrentHash) {
                    return await deps.storeVersioned(prepared.index);
                }
                for (let attempt = 0; attempt < MAX_SHARE_INDEX_COMMIT_ATTEMPTS; attempt += 1) {
                    try {
                        return await deps.storeVersionedIfCurrentHash(
                            prepared.index,
                            prepared.expectedCurrentHash,
                        );
                    } catch (error) {
                        if (
                            !isVersionedCurrentHashConflict(error)
                            || attempt + 1 >= MAX_SHARE_INDEX_COMMIT_ATTEMPTS
                        ) {
                            throw error;
                        }
                        prepared = await buildNextShareIndex(
                            certificate,
                            chain,
                            storedChain.hash,
                            indexIdHash,
                            deps,
                        );
                    }
                }
                throw new Error('Failed to commit FotosShareIndex after concurrent updates');
            },
        );
    };

    const storedIndex = deps.storeVersionedIfCurrentHash
        ? await commitShareIndex()
        : await serializeFallbackIndexUpdate(String(indexIdHash), commitShareIndex);

    return {
        personId: String(certificate.subject),
        status: certificate.status,
        certificateIdHash: String(stored.idHash),
        certificateHash: String(stored.hash),
        signatureHash: String(signatureHash),
        chainIdHash: String(storedChain.idHash),
        chainHash: String(storedChain.hash),
        indexIdHash: String(indexIdHash),
        indexHash: String(storedIndex.hash),
    };
}

/**
 * Commit one complete recipient assignment for a fotos scope.
 *
 * Certificate transitions are stored, signed, and published first. Scope-root
 * access is then replaced atomically from the caller's committed recipient set.
 * Only after access replacement is a changed scope-manifest version stored, so a
 * removed peer cannot observe newly added photo roots in the transition window.
 */
export async function commitFotosShareScope(
    params: CommitFotosShareScopeParams,
    deps: FotosShareCertificateDeps,
    trace: FotosSharePublicationTrace = runPublicationPhase,
): Promise<CommitFotosShareScopeResult> {
    return publishFotosShareScope(params, deps, trace, SET_ACCESS_MODE.REPLACE);
}

/** Grant one peer without replacing the existing direct recipients or groups. */
export async function grantFotosShareScopeToPerson(
    params: Pick<CommitFotosShareScopeParams, 'issuer' | 'scope' | 'scopeName' | 'entryHashes' | 'snapshotBlobPolicy'> & {recipient: SHA256IdHash<Person>},
    deps: FotosShareCertificateDeps,
): Promise<CommitFotosShareScopeResult> {
    return publishFotosShareScope({
        issuer: params.issuer, scope: params.scope, scopeName: params.scopeName, entryHashes: params.entryHashes,
        previousPersonIds: [], nextPersonIds: [params.recipient],
        snapshotBlobPolicy: params.snapshotBlobPolicy,
    }, deps, runPublicationPhase, SET_ACCESS_MODE.ADD);
}

interface ThinVideoPreparation {
    manifestEntryHashes: SHA256Hash<FotosEntry>[];
    excludedBlobHashes: Set<string>;
}

/**
 * Materialize thin snapshots for video entries whose `original`-role variants
 * reference raw video BLOBs.
 *
 * Dropping the blob only from `FotosShareManifest.snapshotBlobs` is not enough
 * because ONE's recursive object traversal follows `FotosShareManifest ->
 * FotosEntry -> FotosMediaVariant -> BLOB` (and `ProvenanceObservation ->
 * FotosAcquisitionClaim -> FotosMediaVariant -> BLOB`). Instead, thin shares
 * materialize blob-free `FotosMediaVariant` and `FotosEntry` snapshots without
 * advancing the sender's local version heads, so the stream stays identified by
 * `contentHash` and poster metadata while raw video bytes are unreachable.
 */
async function prepareThinVideoShareEntries(
    entryHashes: readonly SHA256Hash<FotosEntry>[],
    deps: FotosShareCertificateDeps,
): Promise<ThinVideoPreparation> {
    if (!deps.loadSnapshotObject) {
        throw new Error(
            'snapshotBlobPolicy exclude-video-originals requires deps.loadSnapshotObject',
        );
    }
    const manifestEntryHashes: SHA256Hash<FotosEntry>[] = [];
    const excludedBlobHashes = new Set<string>();

    for (const entryHash of entryHashes) {
        const entry = await deps.loadSnapshotObject(entryHash) as FotosEntry | undefined;
        if (!entry || typeof entry.mime !== 'string' || !entry.mime.startsWith('video/')) {
            manifestEntryHashes.push(entryHash);
            continue;
        }

        const excludedVariantHashes = new Set<string>();
        const nextVariants = new Set<SHA256Hash<FotosMediaVariant>>();
        let rewroteOriginalVariant = false;

        for (const variantHash of entry.variants ?? []) {
            const variant = await deps.loadSnapshotObject(
                variantHash as SHA256Hash<FotosMediaVariant>,
            ) as FotosMediaVariant | undefined;
            if (variant?.role === 'original' && typeof variant.blob === 'string') {
                if (!deps.materializeVersioned) {
                    throw new Error(
                        'snapshotBlobPolicy exclude-video-originals requires deps.materializeVersioned',
                    );
                }
                excludedVariantHashes.add(String(variantHash));
                excludedBlobHashes.add(String(variant.blob));
                const {
                    blob: _omittedBlob,
                    $versionHash$: _omittedVariantVersionHash,
                    ...thinVariant
                } = variant;
                const storedThinVariant = await deps.materializeVersioned(
                    thinVariant as FotosMediaVariant,
                );
                nextVariants.add(storedThinVariant.hash);
                rewroteOriginalVariant = true;
            } else {
                nextVariants.add(variantHash);
            }
        }

        if (!rewroteOriginalVariant) {
            manifestEntryHashes.push(entryHash);
            continue;
        }

        let nextObservations: FotosEntry['acquisitionObservations'] | undefined;
        if (entry.acquisitionObservations && entry.acquisitionObservations.size > 0) {
            const retainedObservations = new Set<NonNullable<FotosEntry['acquisitionObservations']> extends Set<infer T> ? T : never>();
            for (const observationHash of entry.acquisitionObservations) {
                try {
                    const observation = await deps.loadSnapshotObject(observationHash) as
                        | {claim?: unknown}
                        | undefined;
                    const claim = typeof observation?.claim === 'string'
                        ? await deps.loadSnapshotObject(observation.claim as SHA256Hash<any>) as
                            | {variant?: unknown}
                            | undefined
                        : undefined;
                    if (
                        claim
                        && typeof claim.variant === 'string'
                        && !excludedVariantHashes.has(claim.variant)
                    ) {
                        retainedObservations.add(observationHash);
                    }
                } catch {
                    // Fail closed: drop unreadable provenance so it cannot retain a path to excluded bytes.
                }
            }
            if (retainedObservations.size > 0) {
                nextObservations = retainedObservations;
            }
        }

        const {
            $versionHash$: _omittedEntryVersionHash,
            acquisitionObservations: _omittedObservations,
            ...entryBase
        } = entry;
        const thinEntry: FotosEntry = {
            ...entryBase,
            variants: nextVariants,
            ...(nextObservations ? {acquisitionObservations: nextObservations} : {}),
        };
        const storedThinEntry = await deps.materializeVersioned!(thinEntry);
        manifestEntryHashes.push(storedThinEntry.hash);
    }

    return {manifestEntryHashes, excludedBlobHashes};
}

async function publishFotosShareScope(
    params: CommitFotosShareScopeParams,
    deps: FotosShareCertificateDeps,
    trace: FotosSharePublicationTrace,
    mode: typeof SET_ACCESS_MODE[keyof typeof SET_ACCESS_MODE],
): Promise<CommitFotosShareScopeResult> {
    const previousPersonIds = uniquePersonIds(params.previousPersonIds);
    const nextPersonIds = uniquePersonIds(params.nextPersonIds);
    const previousSet = new Set(previousPersonIds);
    const nextSet = new Set(nextPersonIds);
    const removed = previousPersonIds.filter(personId => !nextSet.has(personId));
    const added = nextPersonIds.filter(personId => !previousSet.has(personId));
    const {manifest, manifestIdHash} = await trace(
        params.scope,
        'scope-closure',
        async () => {
            const snapshotChildren: FotosShareSnapshotChild[] = [];
            const prepared = params.snapshotBlobPolicy === 'exclude-video-originals'
                ? await prepareThinVideoShareEntries(params.entryHashes, deps)
                : {
                    manifestEntryHashes: [...params.entryHashes],
                    excludedBlobHashes: new Set<string>(),
                };
            for (const entryHash of prepared.manifestEntryHashes) {
                const children = await deps.resolveEntryChildren(entryHash);
                for (const child of children) {
                    if (child.type === 'blob' && prepared.excludedBlobHashes.has(String(child.hash))) continue;
                    snapshotChildren.push({type: child.type, hash: String(child.hash)});
                }
            }
            const nextManifest = createFotosShareManifest({
                issuer: params.issuer,
                scope: params.scope,
                scopeName: params.scopeName,
                entries: prepared.manifestEntryHashes,
                snapshotChildren,
            });
            const nextManifestIdHash = await deps.calculateIdHash({
                $type$: nextManifest.$type$,
                id: nextManifest.id,
            });
            return {manifest: nextManifest, manifestIdHash: nextManifestIdHash};
        },
    );

    let currentManifest = await trace(
        params.scope,
        'scope-root-load-or-create',
        async (): Promise<StoredVersion<FotosShareManifest>> => {
            try {
                return await deps.getByIdHash(manifestIdHash) as StoredVersion<FotosShareManifest>;
            } catch {
                // A first share needs a stored root before IdAccess can be created.
                return await deps.storeVersioned(manifest);
            }
        },
    );

    const transitions: FotosShareCertificateTransition[] = [];
    const transitionAt = new Date().toISOString();
    for (const personId of removed) {
        if (await trace(
            params.scope,
            'certificate-status-check',
            () => hasCurrentCertificateStatus(
                params.issuer,
                personId as SHA256IdHash<Person>,
                params.scope,
                'revoked',
                deps,
            ),
        )) continue;
        transitions.push(await storeAndPublishCertificate(
            createRevokedFotosShareCertificate({
                issuer: params.issuer,
                subject: personId as SHA256IdHash<Person>,
                scope: params.scope,
                reason: params.revocationReason ?? 'Recipient removed from fotos share',
                revokedAt: transitionAt,
            }),
            deps,
            trace,
        ));
    }
    for (const personId of added) {
        if (await trace(
            params.scope,
            'certificate-status-check',
            () => hasCurrentCertificateStatus(
                params.issuer,
                personId as SHA256IdHash<Person>,
                params.scope,
                'active',
                deps,
            ),
        )) continue;
        transitions.push(await storeAndPublishCertificate(
            createActiveFotosShareCertificate({
                issuer: params.issuer,
                subject: personId as SHA256IdHash<Person>,
                scope: params.scope,
                issuedAt: transitionAt,
            }),
            deps,
            trace,
        ));
    }

    const committedRecipients = nextPersonIds as unknown as SHA256IdHash<Person>[];
    await trace(params.scope, 'manifest-access-replace', () => deps.setAccess([
        {
            id: manifestIdHash,
            person: committedRecipients,
            hashGroup: [],
            mode,
        },
        {
            object: currentManifest.hash,
            // IdAccess publishes the scope's causal head. Retire the redundant
            // exact snapshot grant retained by earlier publishers.
            person: [],
            hashGroup: [],
            mode: SET_ACCESS_MODE.REPLACE,
        },
    ]));

    currentManifest = await trace(
        params.scope,
        'manifest-store',
        async () => sameFotosShareManifest(currentManifest.obj, manifest)
            ? currentManifest
            : deps.storeVersioned(manifest),
    );

    return {
        manifestIdHash: String(manifestIdHash),
        manifestHash: String(currentManifest.hash),
        transitions,
    };
}
