import type {Person} from '@refinio/one.core/lib/recipes.js';
import {getAllEntries} from '@refinio/one.core/lib/reverse-map-query.js';
import {getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {
    getObjectByIdHash,
    isMissingVersionHeadError,
} from '@refinio/one.core/lib/storage-versioned-objects.js';
import {calculateIdHashOfObj} from '@refinio/one.core/lib/util/object.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    buildFotosShareCertificateId,
    buildFotosShareCertificateChainId,
    buildFotosShareIndexId,
    buildFotosShareManifestId,
    type FotosShareCertificate,
    type FotosShareCertificateChain,
    type FotosShareIndex,
    type FotosShareManifest,
    type FotosShareScope,
    type FotosEntry,
} from './index.js';

export interface ReceivedFotosShareScope {
    certificateIdHash: string;
    certificateHash: string;
    issuer: string;
    scope: FotosShareScope;
    /** Optional human-readable gallery/collection title carried on the verified manifest. */
    scopeName?: string;
    status: 'active' | 'revoked' | 'invalid';
    verified: boolean;
    photoCount: number | null;
    /** Exact entries reached through the verified, producer-owned share manifest. */
    entries: FotosEntry[];
    observedAt: number;
    issuedAt: string | null;
    revokedAt: string | null;
    revocationReason: string | null;
    invalidReason?: string;
}

interface LatestCertificateReference {
    hash: string;
    idHash: string;
    timestamp: number;
}

export interface ReceivedFotosShareProjectionDeps {
    listLatestCertificateChains(subject: string): Promise<LatestCertificateReference[]>;
    getCertificateChain(hash: string): Promise<FotosShareCertificateChain>;
    getCertificate(hash: string): Promise<FotosShareCertificate>;
    getManifest(issuer: string, scope: FotosShareScope): Promise<FotosShareManifest>;
    getEntry(hash: SHA256Hash<FotosEntry>): Promise<FotosEntry>;
    certificateIdHash(certificate: FotosShareCertificate): Promise<string>;
    getCertificateSignature(hash: string): Promise<unknown>;
}

export interface ShareIndexWalkDeps {
    listKnownIssuers(subject: string): Promise<readonly string[]>;
    getShareIndex(issuer: string, subject: string): Promise<FotosShareIndex | null>;
    /**
     * Fallback lookup for pre-upgrade signed FotosShareCertificateChain objects
     * already stored on disk before FotosShareIndex existed.
     */
    listLegacyCertificateChains?(subject: string): Promise<readonly string[]>;
}

function isMissingStorageObject(error: unknown): boolean {
    if (isMissingVersionHeadError(error)) return true;
    const candidate = error as {name?: string; code?: string} | null;
    return candidate?.name === 'FileNotFoundError' || candidate?.code === 'SB-READ2';
}

async function readKnownIssuersFromLeute(subject: string): Promise<string[]> {
    const issuers = new Set<string>();
    const normalizedSubject = subject.trim();
    if (normalizedSubject) issuers.add(normalizedSubject);

    const leuteIdHash = await calculateIdHashOfObj({
        $type$: 'Leute',
        appId: 'one.leute',
    } as any);
    let leute: {me?: unknown; other?: unknown[]} | undefined;
    try {
        leute = (await getObjectByIdHash(leuteIdHash as any)).obj as {
            me?: unknown;
            other?: unknown[];
        };
    } catch (error) {
        if (isMissingStorageObject(error)) return Array.from(issuers);
        throw error;
    }

    const someoneIds = new Set<string>();
    if (typeof leute?.me === 'string' && leute.me) someoneIds.add(leute.me);
    for (const otherId of Array.isArray(leute?.other) ? leute.other : []) {
        if (typeof otherId === 'string' && otherId) someoneIds.add(otherId);
    }

    await Promise.all(Array.from(someoneIds, async someoneId => {
        try {
            const someone = (await getObjectByIdHash(someoneId as any)).obj as {
                identities?: Map<unknown, unknown>;
            };
            if (someone?.identities instanceof Map) {
                for (const personId of someone.identities.keys()) {
                    if (typeof personId === 'string' && personId.trim()) {
                        issuers.add(personId.trim());
                    }
                }
            }
        } catch (error) {
            if (!isMissingStorageObject(error)) throw error;
        }
    }));

    return Array.from(issuers);
}

async function readShareIndex(
    issuer: string,
    subject: string,
): Promise<FotosShareIndex | null> {
    const id = buildFotosShareIndexId(issuer, subject);
    const idHash = await calculateIdHashOfObj({$type$: 'FotosShareIndex', id});
    try {
        return (await getObjectByIdHash(idHash as SHA256IdHash<FotosShareIndex>)).obj;
    } catch (error) {
        if (isMissingStorageObject(error)) return null;
        throw error;
    }
}

async function readLegacyCertificateChains(subject: string): Promise<string[]> {
    if (!/^[a-f0-9]{64}$/i.test(subject)) return [];
    try {
        const entries = await getAllEntries(
            subject as SHA256IdHash<Person>,
            'FotosShareCertificateChain',
        ) as Array<SHA256Hash<FotosShareCertificateChain>>;
        return entries.map(String);
    } catch (error) {
        if (isMissingStorageObject(error)) return [];
        throw error;
    }
}

const defaultShareIndexWalkDeps: ShareIndexWalkDeps = {
    listKnownIssuers: readKnownIssuersFromLeute,
    getShareIndex: readShareIndex,
    listLegacyCertificateChains: readLegacyCertificateChains,
};

/**
 * Discover received FotosShareCertificateChain references by walking the local
 * Leute -> Someone -> Person DAG and resolving each peer's deterministic
 * FotosShareIndex(issuer, subject) root, supplemented by any pre-upgrade signed
 * chains still indexed on disk so upgrading a receiver never hides existing shares.
 */
export async function listCertificateChainsFromShareIndexes(
    subject: string,
    deps: ShareIndexWalkDeps = defaultShareIndexWalkDeps,
): Promise<LatestCertificateReference[]> {
    const normalizedSubject = subject.trim();
    if (!normalizedSubject) return [];

    const issuers = new Set<string>(
        (await deps.listKnownIssuers(normalizedSubject))
            .map(issuer => issuer.trim())
            .filter(Boolean),
    );
    issuers.add(normalizedSubject);

    const seenChainHashes = new Set<string>();
    const [, legacyChainHashes] = await Promise.all([
        Promise.all(Array.from(issuers, async issuer => {
            const index = await deps.getShareIndex(issuer, normalizedSubject);
            if (!index) return;
            if (
                index.$type$ !== 'FotosShareIndex'
                || index.$version$ !== 'v1'
                || String(index.issuer) !== issuer
                || String(index.subject) !== normalizedSubject
                || index.id !== buildFotosShareIndexId(issuer, normalizedSubject)
                || !(index.chains instanceof Set)
            ) return;
            for (const chainHash of index.chains) {
                const normalizedHash = String(chainHash).trim();
                if (normalizedHash) seenChainHashes.add(normalizedHash);
            }
        })),
        deps.listLegacyCertificateChains
            ? deps.listLegacyCertificateChains(normalizedSubject)
            : Promise.resolve([] as readonly string[]),
    ]);
    for (const chainHash of legacyChainHashes) {
        const normalizedHash = String(chainHash).trim();
        if (normalizedHash) seenChainHashes.add(normalizedHash);
    }

    return Array.from(seenChainHashes, hash => ({
        hash,
        idHash: hash,
        timestamp: 0,
    }));
}

const defaultDeps: ReceivedFotosShareProjectionDeps = {
    getEntry: hash => getObjectWithType(hash, 'FotosEntry') as Promise<FotosEntry>,
    listLatestCertificateChains: subject => listCertificateChainsFromShareIndexes(subject),
    getCertificateChain: async hash => (
        await getObjectWithType(hash as SHA256Hash<FotosShareCertificateChain>)
    ) as FotosShareCertificateChain,
    getCertificate: async hash => (
        await getObjectWithType(hash as SHA256Hash<FotosShareCertificate>)
    ) as FotosShareCertificate,
    getManifest: async (issuer, scope) => {
        const id = buildFotosShareManifestId(issuer, scope);
        const idHash = await calculateIdHashOfObj({$type$: 'FotosShareManifest', id});
        return (await getObjectByIdHash(idHash as SHA256IdHash<FotosShareManifest>)).obj;
    },
    certificateIdHash: async certificate => String(await calculateIdHashOfObj({
        $type$: 'FotosShareCertificate',
        id: certificate.id,
    })),
    getCertificateSignature: hash => getObjectWithType(hash as SHA256Hash<any>),
};

function invalidScope(
    reference: LatestCertificateReference,
    reason: string,
    certificate?: Partial<FotosShareCertificate>,
    resolved?: {certificateIdHash?: string; observedAt?: number},
): ReceivedFotosShareScope {
    return {
        certificateIdHash: resolved?.certificateIdHash ?? reference.idHash,
        certificateHash: reference.hash,
        issuer: String(certificate?.issuer ?? ''),
        scope: {
            kind: certificate?.scopeKind ?? 'gallery',
            id: String(certificate?.scopeId ?? 'unknown'),
        },
        status: 'invalid',
        verified: false,
        photoCount: null,
        entries: [],
        observedAt: resolved?.observedAt ?? reference.timestamp,
        issuedAt: typeof certificate?.issuedAt === 'string' ? certificate.issuedAt : null,
        revokedAt: typeof certificate?.revokedAt === 'string' ? certificate.revokedAt : null,
        revocationReason: typeof certificate?.revocationReason === 'string'
            ? certificate.revocationReason
            : null,
        invalidReason: reason,
    };
}

/**
 * Project the current certificate version for every fotos scope addressed to one
 * recipient by walking each known issuer's deterministic FotosShareIndex root.
 * Grouping by stable certificate ID and verifying newest candidates first
 * ensures a late older active version cannot cross a newer revocation.
 */
export async function projectReceivedFotosShares(
    subject: string,
    verifySignature: (signature: unknown, signatureHash?: string) => Promise<boolean>,
    deps: ReceivedFotosShareProjectionDeps = defaultDeps,
): Promise<ReceivedFotosShareScope[]> {
    const normalizedSubject = subject.trim();
    if (!normalizedSubject) return [];

    const references = await deps.listLatestCertificateChains(normalizedSubject);
    type VerifiedCandidate = {
        reference: LatestCertificateReference;
        chain: FotosShareCertificateChain;
        certificate: FotosShareCertificate;
        scope: FotosShareScope;
        certificateIdHash: string;
        observedAt: number;
        rank: number;
    };
    const groupedCandidates = new Map<string, VerifiedCandidate[]>();
    const ungroupedInvalid: ReceivedFotosShareScope[] = [];

    await Promise.all(references.map(async reference => {
        let chain: FotosShareCertificateChain;
        try {
            chain = await deps.getCertificateChain(reference.hash);
        } catch {
            ungroupedInvalid.push(invalidScope(reference, 'Certificate chain is unavailable'));
            return;
        }

        // The reverse map indexes both participants so issuers retain their
        // evidence. Outbound chains are not received shares for this subject.
        if (String(chain.subject) !== normalizedSubject) return;

        const scope: FotosShareScope = {kind: chain.scopeKind, id: chain.scopeId};
        if (
            chain.$type$ !== 'FotosShareCertificateChain'
            || chain.$version$ !== 'v1'
            || chain.id !== buildFotosShareCertificateChainId(
                String(chain.issuer),
                normalizedSubject,
                scope,
            )
        ) {
            ungroupedInvalid.push(invalidScope(reference, 'Certificate chain identity binding is invalid'));
            return;
        }

        let certificate: FotosShareCertificate;
        try {
            certificate = await deps.getCertificate(String(chain.certificate));
        } catch {
            ungroupedInvalid.push(invalidScope(reference, 'Certificate object is unavailable'));
            return;
        }
        if (
            certificate.$type$ !== 'FotosShareCertificate'
            || certificate.$version$ !== 'v1'
            || String(certificate.issuer) !== String(chain.issuer)
            || String(certificate.subject) !== normalizedSubject
            || certificate.scopeKind !== scope.kind
            || certificate.scopeId !== scope.id
            || certificate.id !== buildFotosShareCertificateId(
                String(certificate.issuer),
                normalizedSubject,
                scope,
            )
        ) {
            ungroupedInvalid.push(invalidScope(reference, 'Certificate identity binding is invalid', certificate));
            return;
        }

        const certificateIdHash = await deps.certificateIdHash(certificate);
        const lifecycleTimestamp = Date.parse(certificate.issuedAt);
        const observedAt = Number.isFinite(lifecycleTimestamp)
            ? lifecycleTimestamp
            : reference.timestamp;
        const rank = certificate.status === 'revoked' ? 2 : certificate.status === 'active' ? 1 : 0;
        const list = groupedCandidates.get(certificateIdHash) ?? [];
        list.push({reference, chain, certificate, scope, certificateIdHash, observedAt, rank});
        groupedCandidates.set(certificateIdHash, list);
    }));

    const currentByCertificateId = new Map<string, ReceivedFotosShareScope>();
    for (const invalid of ungroupedInvalid) {
        if (!currentByCertificateId.has(invalid.certificateIdHash)) {
            currentByCertificateId.set(invalid.certificateIdHash, invalid);
        }
    }

    await Promise.all(Array.from(groupedCandidates.entries()).map(async ([certificateIdHash, candidates]) => {
        // Verify newest candidates first; once the newest version for a certificateIdHash
        // verifies cryptographically, older historical versions are superseded and need no crypto.
        candidates.sort((left, right) => right.observedAt - left.observedAt || right.rank - left.rank);
        let fallbackInvalid: ReceivedFotosShareScope | undefined;
        for (const candidate of candidates) {
            const {reference, chain, certificate, scope, observedAt} = candidate;
            let signature: unknown;
            try {
                signature = await deps.getCertificateSignature(String(chain.signature));
            } catch {
                fallbackInvalid ??= invalidScope(reference, 'Certificate signature is unavailable', certificate, {certificateIdHash, observedAt});
                continue;
            }
            const signatureObject = signature as {$type$?: unknown; data?: unknown; issuer?: unknown};
            if (
                signatureObject.$type$ !== 'Signature'
                || String(signatureObject.data) !== String(chain.certificate)
                || String(signatureObject.issuer) !== String(chain.issuer)
                || !await verifySignature(signature, String(chain.signature))
            ) {
                fallbackInvalid ??= invalidScope(reference, 'Certificate signature is missing or untrusted', certificate, {certificateIdHash, observedAt});
                continue;
            }

            if (certificate.status === 'revoked') {
                if (!certificate.revokedAt || !certificate.revocationReason) {
                    currentByCertificateId.set(
                        certificateIdHash,
                        invalidScope(reference, 'Revocation lifecycle fields are incomplete', certificate, {certificateIdHash, observedAt}),
                    );
                    return;
                }
                currentByCertificateId.set(certificateIdHash, {
                    certificateIdHash,
                    certificateHash: String(chain.certificate),
                    issuer: String(certificate.issuer),
                    scope,
                    status: 'revoked' as const,
                    verified: true,
                    photoCount: null,
                    entries: [],
                    observedAt,
                    issuedAt: certificate.issuedAt,
                    revokedAt: certificate.revokedAt,
                    revocationReason: certificate.revocationReason,
                });
                return;
            }

            if (certificate.status !== 'active' || certificate.revokedAt || certificate.revocationReason) {
                currentByCertificateId.set(
                    certificateIdHash,
                    invalidScope(reference, 'Certificate lifecycle is invalid', certificate, {certificateIdHash, observedAt}),
                );
                return;
            }

            try {
                const manifest = await deps.getManifest(String(certificate.issuer), scope);
                if (
                    manifest.$type$ !== 'FotosShareManifest'
                    || String(manifest.issuer) !== String(certificate.issuer)
                    || manifest.scopeKind !== scope.kind
                    || manifest.scopeId !== scope.id
                    || manifest.id !== buildFotosShareManifestId(String(certificate.issuer), scope)
                ) {
                    currentByCertificateId.set(
                        certificateIdHash,
                        invalidScope(reference, 'Share manifest binding is invalid', certificate, {certificateIdHash, observedAt}),
                    );
                    return;
                }
                const entries = await Promise.all(Array.from(manifest.entries, hash => deps.getEntry(hash)));
                const scopeName = typeof manifest.scopeName === 'string' && manifest.scopeName.trim()
                    ? manifest.scopeName.trim()
                    : undefined;
                currentByCertificateId.set(certificateIdHash, {
                    certificateIdHash,
                    certificateHash: String(chain.certificate),
                    issuer: String(certificate.issuer),
                    scope,
                    ...(scopeName ? {scopeName} : {}),
                    status: 'active' as const,
                    verified: true,
                    photoCount: new Set(entries.map(entry => entry.contentHash)).size,
                    entries,
                    observedAt,
                    issuedAt: certificate.issuedAt,
                    revokedAt: null,
                    revocationReason: null,
                });
                return;
            } catch {
                currentByCertificateId.set(
                    certificateIdHash,
                    invalidScope(reference, 'Active share manifest is unavailable', certificate, {certificateIdHash, observedAt}),
                );
                return;
            }
        }
        if (fallbackInvalid) {
            currentByCertificateId.set(certificateIdHash, fallbackInvalid);
        }
    }));

    return Array.from(currentByCertificateId.values())
        .sort((left, right) => right.observedAt - left.observedAt
        || left.issuer.localeCompare(right.issuer)
        || left.scope.kind.localeCompare(right.scope.kind)
        || left.scope.id.localeCompare(right.scope.id));
}
