import type {RuntimeDemandRecord, RuntimeSupplyRecord} from '@refinio/matching.core';
import type {FotosShareScopeKind} from './recipes/FotosRecipes.js';
import type {ReceivedFotosShareScope} from './received-shares.js';
import type {FotosShareScope} from './share-model.js';

export const FOTOS_COLLECTION_SYNC_DOMAIN = 'fotos-collections';
export const FOTOS_COLLECTION_SUPPLY_KEYWORD = 'cap:fotos.collection-supply';
export const FOTOS_COLLECTION_SYNC_CONTEXT = 'service:fotos.collections';
export const FOTOS_COLLECTION_SYNC_VERSION = 1;

export interface FotosSuppliedCollectionItem {
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    name: string;
    photoCount: number;
    /** Advisory hint from the supplier; receivers MUST still verify FotosShareCertificate. */
    approved: boolean;
    updatedAt?: number;
}

export interface FotosCollectionSupplyPayload {
    version: typeof FOTOS_COLLECTION_SYNC_VERSION;
    collections: FotosSuppliedCollectionItem[];
}

export type FotosCollectionDemandMode = 'sync' | 'request' | 'pause';
export type FotosCollectionDemandPolicy = 'all-approved' | 'selected';

export interface FotosCollectionDemandEntry {
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    name?: string;
    mode: FotosCollectionDemandMode;
}

export interface FotosCollectionDemandPayload {
    version: typeof FOTOS_COLLECTION_SYNC_VERSION;
    supplierPersonId: string;
    defaultPolicy: FotosCollectionDemandPolicy;
    entries: FotosCollectionDemandEntry[];
}

export interface FotosPeerCollectionSyncItem {
    scopeKey: string;
    scopeKind: FotosShareScopeKind;
    scopeId: string;
    name: string;
    photoCount: number;
    /** Authoritative local cryptographic status from verified FotosShareCertificate objects. */
    authorization: 'approved' | 'revoked' | 'unapproved';
    /** Current demand/sync status on this receiving device. */
    demandState: 'syncing' | 'paused' | 'requested' | 'available';
    /** Receiver gallery ID when active and authorized. */
    galleryId?: string;
}

const VALID_SCOPE_KINDS = new Set<string>(['gallery', 'collection', 'person']);
const VALID_DEMAND_MODES = new Set<string>(['sync', 'request', 'pause']);

function requireNonEmpty(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`[fotos.collection-sync] ${label} must not be empty`);
    return trimmed;
}

export function buildFotosCollectionScopeKey(scope: Pick<FotosShareScope, 'kind' | 'id'>): string {
    return `${scope.kind}:${scope.id.trim()}`;
}

export function buildFotosCollectionSupplyRuntimeId(recipientPersonId: string): string {
    return `for:${requireNonEmpty(recipientPersonId, 'recipientPersonId')}`;
}

export function buildFotosCollectionDemandId(supplierPersonId: string): string {
    return `from:${requireNonEmpty(supplierPersonId, 'supplierPersonId')}`;
}

export function buildFotosCollectionRuntimeSupply(params: {
    supplierPersonId: string;
    recipientPersonId: string;
    runtimeKind: string;
    platform: string;
    collections: readonly FotosSuppliedCollectionItem[];
    now?: number;
}): RuntimeSupplyRecord {
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const recipientPersonId = requireNonEmpty(params.recipientPersonId, 'recipientPersonId');
    const now = Math.floor(params.now ?? Date.now());
    const normalized = new Map<string, FotosSuppliedCollectionItem>();
    for (const item of params.collections) {
        if (!VALID_SCOPE_KINDS.has(item.scopeKind)) continue;
        const scopeId = item.scopeId?.trim();
        const name = item.name?.trim();
        if (!scopeId || !name) continue;
        const key = buildFotosCollectionScopeKey({kind: item.scopeKind, id: scopeId});
        normalized.set(key, {
            scopeKind: item.scopeKind,
            scopeId,
            name: name.slice(0, 255),
            photoCount: Math.max(0, Math.floor(Number.isFinite(item.photoCount) ? item.photoCount : 0)),
            approved: Boolean(item.approved),
            ...(typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
                ? {updatedAt: Math.floor(item.updatedAt)}
                : {}),
        });
    }
    const collections = [...normalized.values()].sort((left, right) =>
        left.name.localeCompare(right.name) || left.scopeId.localeCompare(right.scopeId),
    );
    const scopeKeywords = collections.map(item => `scope:${item.scopeKind}:${item.scopeId}`);
    return {
        $type$: 'RuntimeSupply',
        domain: FOTOS_COLLECTION_SYNC_DOMAIN,
        supplierPersonId,
        runtimeInstanceId: buildFotosCollectionSupplyRuntimeId(recipientPersonId),
        status: 'active',
        runtimeKind: params.runtimeKind.trim() || 'fotos',
        platform: params.platform.trim() || 'unknown',
        capabilityKeywords: [FOTOS_COLLECTION_SUPPLY_KEYWORD, ...scopeKeywords],
        contexts: [FOTOS_COLLECTION_SYNC_CONTEXT],
        supportedPlans: ['fotos.sharing'],
        metadata: {
            version: FOTOS_COLLECTION_SYNC_VERSION,
            collections,
        } satisfies FotosCollectionSupplyPayload,
        createdAt: now,
        updatedAt: now,
    };
}

export function extractFotosCollectionSupply(record: unknown): FotosCollectionSupplyPayload | null {
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<RuntimeSupplyRecord>;
    if (candidate.$type$ !== 'RuntimeSupply' || candidate.domain !== FOTOS_COLLECTION_SYNC_DOMAIN) {
        return null;
    }
    const rawMeta = typeof candidate.metadata === 'string'
        ? safeParseJson(candidate.metadata)
        : candidate.metadata;
    if (!rawMeta || typeof rawMeta !== 'object') return null;
    const payload = rawMeta as Partial<FotosCollectionSupplyPayload>;
    if (!Array.isArray(payload.collections)) return null;

    const collections: FotosSuppliedCollectionItem[] = [];
    const seen = new Set<string>();
    for (const raw of payload.collections) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Partial<FotosSuppliedCollectionItem>;
        if (typeof item.scopeKind !== 'string' || !VALID_SCOPE_KINDS.has(item.scopeKind)) continue;
        if (typeof item.scopeId !== 'string' || !item.scopeId.trim()) continue;
        if (typeof item.name !== 'string' || !item.name.trim()) continue;
        const scopeKind = item.scopeKind as FotosShareScopeKind;
        const scopeId = item.scopeId.trim();
        const key = buildFotosCollectionScopeKey({kind: scopeKind, id: scopeId});
        if (seen.has(key)) continue;
        seen.add(key);
        collections.push({
            scopeKind,
            scopeId,
            name: item.name.trim().slice(0, 255),
            photoCount: typeof item.photoCount === 'number' && Number.isFinite(item.photoCount) && item.photoCount >= 0
                ? Math.floor(item.photoCount)
                : 0,
            approved: item.approved === true,
            ...(typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
                ? {updatedAt: Math.floor(item.updatedAt)}
                : {}),
        });
    }
    return {
        version: FOTOS_COLLECTION_SYNC_VERSION,
        collections,
    };
}

export function buildFotosCollectionRuntimeDemand(params: {
    demanderPersonId: string;
    supplierPersonId: string;
    defaultPolicy?: FotosCollectionDemandPolicy;
    entries: readonly FotosCollectionDemandEntry[];
    now?: number;
}): RuntimeDemandRecord {
    const demanderPersonId = requireNonEmpty(params.demanderPersonId, 'demanderPersonId');
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const now = Math.floor(params.now ?? Date.now());
    const defaultPolicy: FotosCollectionDemandPolicy = params.defaultPolicy === 'selected'
        ? 'selected'
        : 'all-approved';
    const byKey = new Map<string, FotosCollectionDemandEntry>();
    for (const entry of params.entries) {
        if (!VALID_SCOPE_KINDS.has(entry.scopeKind) || !VALID_DEMAND_MODES.has(entry.mode)) continue;
        const scopeId = entry.scopeId?.trim();
        if (!scopeId) continue;
        const key = buildFotosCollectionScopeKey({kind: entry.scopeKind, id: scopeId});
        const name = entry.name?.trim();
        byKey.set(key, {
            scopeKind: entry.scopeKind,
            scopeId,
            ...(name ? {name: name.slice(0, 255)} : {}),
            mode: entry.mode,
        });
    }
    const entries = [...byKey.values()].sort((left, right) =>
        left.scopeKind.localeCompare(right.scopeKind) || left.scopeId.localeCompare(right.scopeId),
    );
    const activeKeywords = entries
        .filter(entry => entry.mode === 'sync' || entry.mode === 'request')
        .map(entry => `scope:${entry.scopeKind}:${entry.scopeId}`);
    const hasDemand = defaultPolicy === 'all-approved' || activeKeywords.length > 0;
    return {
        $type$: 'RuntimeDemand',
        domain: FOTOS_COLLECTION_SYNC_DOMAIN,
        demanderPersonId,
        demandId: buildFotosCollectionDemandId(supplierPersonId),
        objective: 'Sync selected Fotos collections from supplier',
        status: hasDemand ? 'active' : 'withdrawn',
        requiredCapabilityKeywords: [FOTOS_COLLECTION_SUPPLY_KEYWORD],
        ...(activeKeywords.length > 0 ? {preferredCapabilityKeywords: activeKeywords} : {}),
        requiredContexts: [FOTOS_COLLECTION_SYNC_CONTEXT],
        metadata: {
            version: FOTOS_COLLECTION_SYNC_VERSION,
            supplierPersonId,
            defaultPolicy,
            entries,
        } satisfies FotosCollectionDemandPayload,
        createdAt: now,
        updatedAt: now,
    };
}

export function extractFotosCollectionDemand(record: unknown): FotosCollectionDemandPayload | null {
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<RuntimeDemandRecord>;
    if (candidate.$type$ !== 'RuntimeDemand' || candidate.domain !== FOTOS_COLLECTION_SYNC_DOMAIN) {
        return null;
    }
    const rawMeta = typeof candidate.metadata === 'string'
        ? safeParseJson(candidate.metadata)
        : candidate.metadata;
    if (!rawMeta || typeof rawMeta !== 'object') return null;
    const payload = rawMeta as Partial<FotosCollectionDemandPayload>;
    const supplierPersonId = typeof payload.supplierPersonId === 'string' && payload.supplierPersonId.trim()
        ? payload.supplierPersonId.trim()
        : (typeof candidate.demandId === 'string' && candidate.demandId.startsWith('from:')
            ? candidate.demandId.slice('from:'.length).trim()
            : '');
    if (!supplierPersonId) return null;

    const defaultPolicy: FotosCollectionDemandPolicy = payload.defaultPolicy === 'selected'
        ? 'selected'
        : 'all-approved';
    const entries: FotosCollectionDemandEntry[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(payload.entries) ? payload.entries : []) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Partial<FotosCollectionDemandEntry>;
        if (typeof entry.scopeKind !== 'string' || !VALID_SCOPE_KINDS.has(entry.scopeKind)) continue;
        if (typeof entry.scopeId !== 'string' || !entry.scopeId.trim()) continue;
        if (typeof entry.mode !== 'string' || !VALID_DEMAND_MODES.has(entry.mode)) continue;
        const scopeKind = entry.scopeKind as FotosShareScopeKind;
        const scopeId = entry.scopeId.trim();
        const key = buildFotosCollectionScopeKey({kind: scopeKind, id: scopeId});
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
            scopeKind,
            scopeId,
            ...(typeof entry.name === 'string' && entry.name.trim()
                ? {name: entry.name.trim().slice(0, 255)}
                : {}),
            mode: entry.mode as FotosCollectionDemandMode,
        });
    }
    return {
        version: FOTOS_COLLECTION_SYNC_VERSION,
        supplierPersonId,
        defaultPolicy,
        entries,
    };
}

/**
 * Determine whether an authorized scope is currently demanded by the receiver.
 * Absent demand defaults to `true` so existing setups continue syncing seamlessly.
 */
export function isFotosScopeDemanded(
    demand: FotosCollectionDemandPayload | null | undefined,
    scope: Pick<FotosShareScope, 'kind' | 'id'>,
): boolean {
    if (!demand) return true;
    const key = buildFotosCollectionScopeKey(scope);
    const explicit = demand.entries.find(
        entry => buildFotosCollectionScopeKey({kind: entry.scopeKind, id: entry.scopeId}) === key,
    );
    if (explicit) {
        return explicit.mode === 'sync';
    }
    return demand.defaultPolicy !== 'selected';
}

function demandStateRank(state: FotosPeerCollectionSyncItem['demandState']): number {
    switch (state) {
        case 'syncing': return 0;
        case 'paused': return 1;
        case 'requested': return 2;
        case 'available': return 3;
    }
}

export function reconcilePeerCollectionSyncState(params: {
    peerId: string;
    scopes: readonly Pick<ReceivedFotosShareScope, 'certificateIdHash' | 'issuer' | 'scope' | 'scopeName' | 'status' | 'verified' | 'photoCount' | 'entries'>[];
    supply?: FotosCollectionSupplyPayload | null;
    demand?: FotosCollectionDemandPayload | null;
    resolveScopeTitle?: (scope: Pick<ReceivedFotosShareScope, 'scope' | 'scopeName' | 'entries'>) => string;
    resolveGalleryId?: (scope: Pick<ReceivedFotosShareScope, 'certificateIdHash' | 'issuer' | 'scope'>) => string;
}): FotosPeerCollectionSyncItem[] {
    const peerId = params.peerId.trim();
    const peerScopes = params.scopes.filter(scope => scope.issuer === peerId && scope.verified);
    const activeByKey = new Map<string, (typeof peerScopes)[number]>();
    const revokedByKey = new Map<string, (typeof peerScopes)[number]>();
    for (const scope of peerScopes) {
        const key = buildFotosCollectionScopeKey(scope.scope);
        if (scope.status === 'active') activeByKey.set(key, scope);
        else if (scope.status === 'revoked') revokedByKey.set(key, scope);
    }

    const supplyByKey = new Map<string, FotosSuppliedCollectionItem>();
    for (const item of params.supply?.collections ?? []) {
        supplyByKey.set(buildFotosCollectionScopeKey({kind: item.scopeKind, id: item.scopeId}), item);
    }

    const demandByKey = new Map<string, FotosCollectionDemandEntry>();
    for (const entry of params.demand?.entries ?? []) {
        demandByKey.set(buildFotosCollectionScopeKey({kind: entry.scopeKind, id: entry.scopeId}), entry);
    }

    const allKeys = new Set<string>([
        ...activeByKey.keys(),
        ...supplyByKey.keys(),
        ...Array.from(demandByKey.entries())
            .filter(([, entry]) => entry.mode === 'request')
            .map(([key]) => key),
    ]);

    const items: FotosPeerCollectionSyncItem[] = [];
    for (const scopeKey of allKeys) {
        const active = activeByKey.get(scopeKey);
        const revoked = revokedByKey.get(scopeKey);
        const supplied = supplyByKey.get(scopeKey);
        const demanded = demandByKey.get(scopeKey);

        const scopeKind: FotosShareScopeKind = active?.scope.kind
            ?? supplied?.scopeKind
            ?? demanded?.scopeKind
            ?? revoked?.scope.kind
            ?? 'collection';
        const scopeId = active?.scope.id
            ?? supplied?.scopeId
            ?? demanded?.scopeId
            ?? revoked?.scope.id
            ?? scopeKey;

        // Fail-closed: only a verified active FotosShareCertificate grants 'approved'.
        const authorization: FotosPeerCollectionSyncItem['authorization'] = active
            ? 'approved'
            : revoked
                ? 'revoked'
                : 'unapproved';

        let demandState: FotosPeerCollectionSyncItem['demandState'];
        if (authorization === 'approved') {
            demandState = isFotosScopeDemanded(params.demand, {kind: scopeKind, id: scopeId})
                ? 'syncing'
                : 'paused';
        } else {
            demandState = demanded?.mode === 'request' ? 'requested' : 'available';
        }

        const name = supplied?.name
            ?? active?.scopeName?.trim()
            ?? (active && params.resolveScopeTitle ? params.resolveScopeTitle(active) : undefined)
            ?? demanded?.name
            ?? (scopeKind === 'gallery' ? 'Shared Library' : scopeKind === 'person' ? 'Shared People' : 'Shared Collection');

        const photoCount = active
            ? (active.photoCount ?? active.entries.length)
            : (supplied?.photoCount ?? 0);

        const galleryId = active && params.resolveGalleryId
            ? params.resolveGalleryId(active)
            : undefined;

        items.push({
            scopeKey,
            scopeKind,
            scopeId,
            name,
            photoCount,
            authorization,
            demandState,
            ...(galleryId ? {galleryId} : {}),
        });
    }

    return items.sort((left, right) =>
        demandStateRank(left.demandState) - demandStateRank(right.demandState)
        || left.name.localeCompare(right.name)
        || left.scopeKey.localeCompare(right.scopeKey),
    );
}

/**
 * Pure toggle transition for one collection row in a receiver's Demand & Supply menu.
 * - Approved collections toggle between `sync` and `pause`.
 * - Unapproved/revoked supplied collections toggle between `request` and cleared (`available`).
 */
export function applyCollectionDemandToggle(
    current: FotosCollectionDemandPayload | null | undefined,
    params: {
        supplierPersonId: string;
        item: Pick<FotosPeerCollectionSyncItem, 'scopeKind' | 'scopeId' | 'name' | 'authorization' | 'demandState'>;
    },
): FotosCollectionDemandPayload {
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const defaultPolicy: FotosCollectionDemandPolicy = current?.defaultPolicy ?? 'all-approved';
    const targetKey = buildFotosCollectionScopeKey({kind: params.item.scopeKind, id: params.item.scopeId});
    const nextEntries = (current?.entries ?? []).filter(
        entry => buildFotosCollectionScopeKey({kind: entry.scopeKind, id: entry.scopeId}) !== targetKey,
    );

    if (params.item.authorization === 'approved') {
        const nextMode: FotosCollectionDemandMode = params.item.demandState === 'syncing' ? 'pause' : 'sync';
        // Only store explicit overrides that differ from defaultPolicy, or always record explicit choice.
        if (
            (defaultPolicy === 'all-approved' && nextMode === 'pause')
            || (defaultPolicy === 'selected' && nextMode === 'sync')
        ) {
            nextEntries.push({
                scopeKind: params.item.scopeKind,
                scopeId: params.item.scopeId,
                name: params.item.name,
                mode: nextMode,
            });
        }
    } else if (params.item.demandState !== 'requested') {
        nextEntries.push({
            scopeKind: params.item.scopeKind,
            scopeId: params.item.scopeId,
            name: params.item.name,
            mode: 'request',
        });
    }

    return {
        version: FOTOS_COLLECTION_SYNC_VERSION,
        supplierPersonId,
        defaultPolicy,
        entries: nextEntries,
    };
}

/** Bulk policy switch: demand all approved collections or pause all approved collections. */
export function applyBulkCollectionDemandPolicy(
    current: FotosCollectionDemandPayload | null | undefined,
    params: {
        supplierPersonId: string;
        action: 'sync-all' | 'pause-all';
    },
): FotosCollectionDemandPayload {
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    // Retain any pending requests for unapproved collections.
    const preservedRequests = (current?.entries ?? []).filter(entry => entry.mode === 'request');
    return {
        version: FOTOS_COLLECTION_SYNC_VERSION,
        supplierPersonId,
        defaultPolicy: params.action === 'sync-all' ? 'all-approved' : 'selected',
        entries: preservedRequests,
    };
}

function safeParseJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}
