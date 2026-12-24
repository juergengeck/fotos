import type {RuntimeDemandRecord, RuntimeSupplyRecord} from '@refinio/matching.core';
import type {FotosLiveMediaKinds} from './live-streams.js';

export const FOTOS_LIVE_STREAM_SYNC_DOMAIN = 'fotos-live-streams';
export const FOTOS_LIVE_STREAM_SUPPLY_KEYWORD = 'cap:fotos.live-stream-supply';
export const FOTOS_LIVE_STREAM_SYNC_CONTEXT = 'service:fotos.live-streams';
export const FOTOS_LIVE_STREAM_SYNC_VERSION = 1;

/**
 * Demand audience selector on a viewing device:
 * - `iom`: Internet of Me (all own / IoM-trusted devices)
 * - `selected`: explicit list of peer person IDs, group IDs, and/or display names
 */
export type FotosLiveAudienceMode = 'iom' | 'selected';

export interface FotosLiveAudienceFilter {
    mode: FotosLiveAudienceMode;
    personIds?: string[];
    groupIds?: string[];
    names?: string[];
}

/**
 * Supply disclosure visibility on a producing device:
 * - `local-only`: never advertised to remote peers
 * - `iom`: advertised to own IoM devices
 * - `selected`: advertised to explicitly listed peers and/or groups
 */
export type FotosLiveVisibilityMode = 'local-only' | 'iom' | 'selected';

export interface FotosLiveFeedVisibility {
    mode: FotosLiveVisibilityMode;
    personIds?: string[];
    groupIds?: string[];
}

/**
 * Privacy / wake policy for fulfilling an incoming remote watch demand:
 * - `live-only`: fulfill automatically only when the stream is already live in supplier's `Now`
 * - `prompt`: prompt the supplier when a remote peer demands an idle camera
 * - `auto`: fulfill immediately even from idle (e.g. dedicated security / ESP32 / IoM camera)
 */
export type FotosLiveRemoteWakePolicy = 'live-only' | 'prompt' | 'auto';

export type FotosLiveTransportKind = 'webrtc-live-cast' | 'direct-quicvc';

export type FotosSuppliedLiveSourceKind =
    | 'local-camera'
    | 'local-microphone'
    | 'lan-esp32-quicvc';

export interface FotosSuppliedLiveStreamItem {
    /** Stable origin stream ID (e.g. `local:cam:back`, `local:cam:front`, `esp32:<id>`). */
    streamId: string;
    title: string;
    sourceKind: FotosSuppliedLiveSourceKind;
    mediaKinds: FotosLiveMediaKinds;
    /** Whether the stream is already active on the supplier (`live`) or idle/ready (`idle`). */
    state: 'live' | 'idle';
    remoteWakePolicy: FotosLiveRemoteWakePolicy;
    transports: FotosLiveTransportKind[];
    maxWidth?: number;
    maxHeight?: number;
    maxFps?: number;
    sensor?: string;
    lanAddress?: string;
    lanPort?: number;
    updatedAt?: number;
}

export interface FotosLiveStreamSupplyPayload {
    version: typeof FOTOS_LIVE_STREAM_SYNC_VERSION;
    supplierPersonId: string;
    supplierInstanceId?: string;
    deviceName: string;
    feeds: FotosSuppliedLiveStreamItem[];
}

export type FotosLiveWatchMode = 'watch' | 'dismiss';

export interface FotosLiveStreamWatchRequest {
    streamId: string;
    mode: FotosLiveWatchMode;
    targetWidth?: number;
    targetHeight?: number;
    preferredFps?: number;
    audioEnabled?: boolean;
    requestedAt?: number;
}

export interface FotosLiveStreamDemandPayload {
    version: typeof FOTOS_LIVE_STREAM_SYNC_VERSION;
    supplierPersonId: string;
    audience: FotosLiveAudienceFilter;
    watches: FotosLiveStreamWatchRequest[];
}

export interface FotosLivePeerIdentity {
    personId: string;
    name?: string;
    groupIds?: readonly string[];
    isIom?: boolean;
}

export interface FotosMatchedLiveSupply {
    /** Stable viewer feed ID (`supply:<supplierPersonId>:<streamId>`). */
    feedId: string;
    supplierPersonId: string;
    supplierName: string;
    deviceName: string;
    item: FotosSuppliedLiveStreamItem;
    demandState: 'watching' | 'available' | 'dismissed';
    watchRequest?: FotosLiveStreamWatchRequest;
}

export interface FotosLiveFulfillmentAction {
    demanderPersonId: string;
    streamId: string;
    request: FotosLiveStreamWatchRequest;
}

export interface FotosLiveFulfillmentPlan {
    /** Streams that should immediately start/maintain transport to the demander. */
    start: FotosLiveFulfillmentAction[];
    /** Idle streams with `remoteWakePolicy === 'prompt'` awaiting supplier confirmation. */
    prompt: FotosLiveFulfillmentAction[];
    /** Stream IDs currently active for this demander that are no longer demanded/authorized. */
    stop: string[];
}

const VALID_SOURCE_KINDS = new Set<string>(['local-camera', 'local-microphone', 'lan-esp32-quicvc']);
const VALID_MEDIA_KINDS = new Set<string>(['video', 'audio', 'av']);
const VALID_STREAM_STATES = new Set<string>(['live', 'idle']);
const VALID_WAKE_POLICIES = new Set<string>(['live-only', 'prompt', 'auto']);
const VALID_TRANSPORTS = new Set<string>(['webrtc-live-cast', 'direct-quicvc']);
const VALID_AUDIENCE_MODES = new Set<string>(['iom', 'selected']);
const VALID_WATCH_MODES = new Set<string>(['watch', 'dismiss']);

function requireNonEmpty(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`[fotos.live-stream-sync] ${label} must not be empty`);
    return trimmed;
}

function normalizeStringList(values?: readonly string[]): string[] {
    if (!Array.isArray(values)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of values) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out.sort();
}

export function normalizeLiveAudienceFilter(filter?: Partial<FotosLiveAudienceFilter> | null): FotosLiveAudienceFilter {
    const mode: FotosLiveAudienceMode = filter?.mode === 'selected' ? 'selected' : 'iom';
    const personIds = normalizeStringList(filter?.personIds);
    const groupIds = normalizeStringList(filter?.groupIds);
    const names = normalizeStringList(filter?.names);
    return {
        mode,
        ...(personIds.length > 0 ? {personIds} : {}),
        ...(groupIds.length > 0 ? {groupIds} : {}),
        ...(names.length > 0 ? {names} : {}),
    };
}

export function normalizeLiveFeedVisibility(visibility?: Partial<FotosLiveFeedVisibility> | null): FotosLiveFeedVisibility {
    const mode: FotosLiveVisibilityMode =
        visibility?.mode === 'local-only' || visibility?.mode === 'selected'
            ? visibility.mode
            : 'iom';
    const personIds = normalizeStringList(visibility?.personIds);
    const groupIds = normalizeStringList(visibility?.groupIds);
    return {
        mode,
        ...(personIds.length > 0 ? {personIds} : {}),
        ...(groupIds.length > 0 ? {groupIds} : {}),
    };
}

export function buildFotosLiveStreamSupplyRuntimeId(recipientPersonId: string): string {
    return `for:${requireNonEmpty(recipientPersonId, 'recipientPersonId')}`;
}

export function buildFotosLiveStreamDemandId(supplierPersonId: string): string {
    return `from:${requireNonEmpty(supplierPersonId, 'supplierPersonId')}`;
}

export function buildFotosLiveSupplyFeedId(supplierPersonId: string, streamId: string): string {
    return `supply:${requireNonEmpty(supplierPersonId, 'supplierPersonId')}:${requireNonEmpty(streamId, 'streamId')}`;
}

export function parseFotosLiveSupplyFeedId(feedId: string): {supplierPersonId: string; streamId: string} | null {
    if (!feedId.startsWith('supply:')) return null;
    const rest = feedId.slice('supply:'.length);
    const sep = rest.indexOf(':');
    if (sep <= 0 || sep >= rest.length - 1) return null;
    return {
        supplierPersonId: rest.slice(0, sep),
        streamId: rest.slice(sep + 1),
    };
}

/**
 * Evaluate whether a supplier peer matches a viewer's demand audience filter
 * (`iom` or an explicit list of names / person IDs / group IDs).
 */
export function matchesLiveStreamAudience(
    candidate: FotosLivePeerIdentity,
    filter: FotosLiveAudienceFilter,
): boolean {
    const personId = candidate.personId.trim();
    if (!personId) return false;
    if (filter.mode === 'iom') {
        return candidate.isIom === true;
    }
    if (filter.personIds?.includes(personId)) {
        return true;
    }
    if (filter.groupIds && filter.groupIds.length > 0 && candidate.groupIds && candidate.groupIds.length > 0) {
        const groupSet = new Set(filter.groupIds);
        if (candidate.groupIds.some(gid => groupSet.has(gid))) {
            return true;
        }
    }
    if (filter.names && filter.names.length > 0 && candidate.name) {
        const normalizedName = candidate.name.trim().toLowerCase();
        if (filter.names.some(n => n.trim().toLowerCase() === normalizedName)) {
            return true;
        }
    }
    return false;
}

/**
 * Evaluate whether a recipient peer is allowed to see a feed with `visibility`.
 */
export function matchesLiveStreamVisibility(
    recipient: FotosLivePeerIdentity,
    visibility?: FotosLiveFeedVisibility | null,
): boolean {
    const normalized = normalizeLiveFeedVisibility(visibility);
    if (normalized.mode === 'local-only') return false;
    if (normalized.mode === 'iom') return recipient.isIom === true;
    if (normalized.personIds?.includes(recipient.personId.trim())) return true;
    if (normalized.groupIds && normalized.groupIds.length > 0 && recipient.groupIds && recipient.groupIds.length > 0) {
        const allowed = new Set(normalized.groupIds);
        if (recipient.groupIds.some(gid => allowed.has(gid))) return true;
    }
    return false;
}

export function buildFotosLiveStreamRuntimeSupply(params: {
    supplierPersonId: string;
    recipientPersonId: string;
    supplierInstanceId?: string;
    deviceName: string;
    runtimeKind: string;
    platform: string;
    feeds: readonly FotosSuppliedLiveStreamItem[];
    now?: number;
}): RuntimeSupplyRecord {
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const recipientPersonId = requireNonEmpty(params.recipientPersonId, 'recipientPersonId');
    const deviceName = params.deviceName.trim() || 'Fotos device';
    const now = Math.floor(params.now ?? Date.now());

    const byStreamId = new Map<string, FotosSuppliedLiveStreamItem>();
    for (const feed of params.feeds) {
        const streamId = feed.streamId.trim();
        if (!streamId) continue;
        if (!VALID_SOURCE_KINDS.has(feed.sourceKind) || !VALID_MEDIA_KINDS.has(feed.mediaKinds)) continue;
        const transports = [...new Set(feed.transports.filter(t => VALID_TRANSPORTS.has(t)))].sort() as FotosLiveTransportKind[];
        if (transports.length === 0) continue;
        byStreamId.set(streamId, {
            streamId,
            title: feed.title.trim() || streamId,
            sourceKind: feed.sourceKind,
            mediaKinds: feed.mediaKinds,
            state: VALID_STREAM_STATES.has(feed.state) ? feed.state : 'idle',
            remoteWakePolicy: VALID_WAKE_POLICIES.has(feed.remoteWakePolicy) ? feed.remoteWakePolicy : 'live-only',
            transports,
            ...(typeof feed.maxWidth === 'number' && feed.maxWidth > 0 ? {maxWidth: Math.floor(feed.maxWidth)} : {}),
            ...(typeof feed.maxHeight === 'number' && feed.maxHeight > 0 ? {maxHeight: Math.floor(feed.maxHeight)} : {}),
            ...(typeof feed.maxFps === 'number' && feed.maxFps > 0 ? {maxFps: Math.floor(feed.maxFps)} : {}),
            ...(feed.sensor ? {sensor: feed.sensor.trim()} : {}),
            ...(feed.lanAddress ? {lanAddress: feed.lanAddress.trim()} : {}),
            ...(typeof feed.lanPort === 'number' && feed.lanPort > 0 ? {lanPort: Math.floor(feed.lanPort)} : {}),
            updatedAt: Math.floor(feed.updatedAt ?? now),
        });
    }

    const feeds = [...byStreamId.values()].sort((a, b) => a.streamId.localeCompare(b.streamId));
    const payload: FotosLiveStreamSupplyPayload = {
        version: FOTOS_LIVE_STREAM_SYNC_VERSION,
        supplierPersonId,
        ...(params.supplierInstanceId ? {supplierInstanceId: params.supplierInstanceId.trim()} : {}),
        deviceName,
        feeds,
    };

    const transportKeywords = new Set<string>();
    for (const feed of feeds) {
        for (const t of feed.transports) transportKeywords.add(`transport:${t}`);
    }

    return {
        $type$: 'RuntimeSupply',
        domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
        supplierPersonId,
        runtimeInstanceId: buildFotosLiveStreamSupplyRuntimeId(recipientPersonId),
        status: 'active',
        runtimeKind: params.runtimeKind.trim() || 'fotos',
        platform: params.platform.trim() || 'unknown',
        capabilityKeywords: [
            FOTOS_LIVE_STREAM_SUPPLY_KEYWORD,
            ...[...transportKeywords].sort(),
            ...feeds.map(f => `stream:${f.streamId}`),
        ],
        contexts: [FOTOS_LIVE_STREAM_SYNC_CONTEXT],
        supportedPlans: ['fotos.live-streams'],
        metadata: {...payload},
        createdAt: now,
        updatedAt: now,
    };
}

function safeParseJson(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return null;
    }
}

export function extractFotosLiveStreamSupply(record: unknown): FotosLiveStreamSupplyPayload | null {
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<RuntimeSupplyRecord>;
    if (candidate.$type$ !== 'RuntimeSupply' || candidate.domain !== FOTOS_LIVE_STREAM_SYNC_DOMAIN) {
        return null;
    }
    const rawMeta = typeof candidate.metadata === 'string'
        ? safeParseJson(candidate.metadata)
        : candidate.metadata;
    if (!rawMeta || typeof rawMeta !== 'object') {
        return null;
    }
    try {
        const parsed = rawMeta as Partial<FotosLiveStreamSupplyPayload>;
        if (parsed?.version !== FOTOS_LIVE_STREAM_SYNC_VERSION || !Array.isArray(parsed.feeds)) {
            return null;
        }
        const supplierPersonId = typeof parsed.supplierPersonId === 'string' && parsed.supplierPersonId.trim()
            ? parsed.supplierPersonId.trim()
            : typeof candidate.supplierPersonId === 'string'
                ? candidate.supplierPersonId.trim()
                : '';
        if (!supplierPersonId) return null;

        const feeds: FotosSuppliedLiveStreamItem[] = [];
        for (const raw of parsed.feeds) {
            if (!raw || typeof raw !== 'object') continue;
            const streamId = typeof raw.streamId === 'string' ? raw.streamId.trim() : '';
            if (!streamId) continue;
            if (!VALID_SOURCE_KINDS.has(raw.sourceKind) || !VALID_MEDIA_KINDS.has(raw.mediaKinds)) continue;
            const transports = Array.isArray(raw.transports)
                ? ([...new Set(raw.transports.filter(t => typeof t === 'string' && VALID_TRANSPORTS.has(t)))].sort() as FotosLiveTransportKind[])
                : [];
            if (transports.length === 0) continue;
            feeds.push({
                streamId,
                title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : streamId,
                sourceKind: raw.sourceKind,
                mediaKinds: raw.mediaKinds,
                state: VALID_STREAM_STATES.has(raw.state) ? raw.state : 'idle',
                remoteWakePolicy: VALID_WAKE_POLICIES.has(raw.remoteWakePolicy) ? raw.remoteWakePolicy : 'live-only',
                transports,
                ...(typeof raw.maxWidth === 'number' && raw.maxWidth > 0 ? {maxWidth: Math.floor(raw.maxWidth)} : {}),
                ...(typeof raw.maxHeight === 'number' && raw.maxHeight > 0 ? {maxHeight: Math.floor(raw.maxHeight)} : {}),
                ...(typeof raw.maxFps === 'number' && raw.maxFps > 0 ? {maxFps: Math.floor(raw.maxFps)} : {}),
                ...(typeof raw.sensor === 'string' && raw.sensor.trim() ? {sensor: raw.sensor.trim()} : {}),
                ...(typeof raw.lanAddress === 'string' && raw.lanAddress.trim() ? {lanAddress: raw.lanAddress.trim()} : {}),
                ...(typeof raw.lanPort === 'number' && raw.lanPort > 0 ? {lanPort: Math.floor(raw.lanPort)} : {}),
                ...(typeof raw.updatedAt === 'number' ? {updatedAt: Math.floor(raw.updatedAt)} : {}),
            });
        }
        return {
            version: FOTOS_LIVE_STREAM_SYNC_VERSION,
            supplierPersonId,
            ...(typeof parsed.supplierInstanceId === 'string' && parsed.supplierInstanceId.trim()
                ? {supplierInstanceId: parsed.supplierInstanceId.trim()}
                : {}),
            deviceName: typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
                ? parsed.deviceName.trim()
                : 'Fotos device',
            feeds,
        };
    } catch {
        return null;
    }
}

export function buildFotosLiveStreamRuntimeDemand(params: {
    demanderPersonId: string;
    supplierPersonId: string;
    audience?: FotosLiveAudienceFilter;
    watches: readonly FotosLiveStreamWatchRequest[];
    now?: number;
}): RuntimeDemandRecord {
    const demanderPersonId = requireNonEmpty(params.demanderPersonId, 'demanderPersonId');
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const now = Math.floor(params.now ?? Date.now());
    const audience = normalizeLiveAudienceFilter(params.audience);

    const byStreamId = new Map<string, FotosLiveStreamWatchRequest>();
    for (const watch of params.watches) {
        const streamId = watch.streamId.trim();
        if (!streamId || !VALID_WATCH_MODES.has(watch.mode)) continue;
        byStreamId.set(streamId, {
            streamId,
            mode: watch.mode,
            ...(typeof watch.targetWidth === 'number' && watch.targetWidth > 0 ? {targetWidth: Math.floor(watch.targetWidth)} : {}),
            ...(typeof watch.targetHeight === 'number' && watch.targetHeight > 0 ? {targetHeight: Math.floor(watch.targetHeight)} : {}),
            ...(typeof watch.preferredFps === 'number' && watch.preferredFps > 0 ? {preferredFps: Math.floor(watch.preferredFps)} : {}),
            ...(typeof watch.audioEnabled === 'boolean' ? {audioEnabled: watch.audioEnabled} : {}),
            requestedAt: Math.floor(watch.requestedAt ?? now),
        });
    }

    const watches = [...byStreamId.values()].sort((a, b) => a.streamId.localeCompare(b.streamId));
    const payload: FotosLiveStreamDemandPayload = {
        version: FOTOS_LIVE_STREAM_SYNC_VERSION,
        supplierPersonId,
        audience,
        watches,
    };

    const activeStreamKeywords = watches
        .filter(w => w.mode === 'watch')
        .map(w => `stream:${w.streamId}`);

    return {
        $type$: 'RuntimeDemand',
        domain: FOTOS_LIVE_STREAM_SYNC_DOMAIN,
        demanderPersonId,
        demandId: buildFotosLiveStreamDemandId(supplierPersonId),
        objective: 'Discover and watch matching Fotos live streams from supplier',
        status: 'active',
        requiredCapabilityKeywords: [FOTOS_LIVE_STREAM_SUPPLY_KEYWORD],
        ...(activeStreamKeywords.length > 0 ? {preferredCapabilityKeywords: activeStreamKeywords} : {}),
        requiredContexts: [FOTOS_LIVE_STREAM_SYNC_CONTEXT],
        metadata: {...payload},
        createdAt: now,
        updatedAt: now,
    };
}

export function extractFotosLiveStreamDemand(record: unknown): FotosLiveStreamDemandPayload | null {
    if (!record || typeof record !== 'object') return null;
    const candidate = record as Partial<RuntimeDemandRecord>;
    if (candidate.$type$ !== 'RuntimeDemand' || candidate.domain !== FOTOS_LIVE_STREAM_SYNC_DOMAIN) {
        return null;
    }
    const rawMeta = typeof candidate.metadata === 'string'
        ? safeParseJson(candidate.metadata)
        : candidate.metadata;
    if (!rawMeta || typeof rawMeta !== 'object') {
        return null;
    }
    try {
        const parsed = rawMeta as Partial<FotosLiveStreamDemandPayload>;
        if (parsed?.version !== FOTOS_LIVE_STREAM_SYNC_VERSION || typeof parsed.supplierPersonId !== 'string') {
            return null;
        }
        const supplierPersonId = parsed.supplierPersonId.trim();
        if (!supplierPersonId) return null;
        const audience = VALID_AUDIENCE_MODES.has(parsed.audience?.mode ?? '')
            ? normalizeLiveAudienceFilter(parsed.audience)
            : normalizeLiveAudienceFilter({mode: 'iom'});

        const watches: FotosLiveStreamWatchRequest[] = [];
        if (Array.isArray(parsed.watches)) {
            for (const raw of parsed.watches) {
                if (!raw || typeof raw !== 'object') continue;
                const streamId = typeof raw.streamId === 'string' ? raw.streamId.trim() : '';
                if (!streamId || !VALID_WATCH_MODES.has(raw.mode)) continue;
                watches.push({
                    streamId,
                    mode: raw.mode,
                    ...(typeof raw.targetWidth === 'number' && raw.targetWidth > 0 ? {targetWidth: Math.floor(raw.targetWidth)} : {}),
                    ...(typeof raw.targetHeight === 'number' && raw.targetHeight > 0 ? {targetHeight: Math.floor(raw.targetHeight)} : {}),
                    ...(typeof raw.preferredFps === 'number' && raw.preferredFps > 0 ? {preferredFps: Math.floor(raw.preferredFps)} : {}),
                    ...(typeof raw.audioEnabled === 'boolean' ? {audioEnabled: raw.audioEnabled} : {}),
                    ...(typeof raw.requestedAt === 'number' ? {requestedAt: Math.floor(raw.requestedAt)} : {}),
                });
            }
        }
        return {
            version: FOTOS_LIVE_STREAM_SYNC_VERSION,
            supplierPersonId,
            audience,
            watches,
        };
    } catch {
        return null;
    }
}

export function applyLiveStreamWatchToggle(
    current: FotosLiveStreamDemandPayload | null,
    params: {
        supplierPersonId: string;
        streamId: string;
        mode: FotosLiveWatchMode | 'clear';
        audience?: FotosLiveAudienceFilter;
        targetWidth?: number;
        targetHeight?: number;
        preferredFps?: number;
        audioEnabled?: boolean;
        now?: number;
    },
): FotosLiveStreamDemandPayload {
    const supplierPersonId = requireNonEmpty(params.supplierPersonId, 'supplierPersonId');
    const streamId = requireNonEmpty(params.streamId, 'streamId');
    const watches = new Map<string, FotosLiveStreamWatchRequest>();
    for (const existing of current?.watches ?? []) {
        watches.set(existing.streamId, existing);
    }
    if (params.mode === 'clear') {
        watches.delete(streamId);
    } else {
        watches.set(streamId, {
            streamId,
            mode: params.mode,
            ...(typeof params.targetWidth === 'number' && params.targetWidth > 0 ? {targetWidth: Math.floor(params.targetWidth)} : {}),
            ...(typeof params.targetHeight === 'number' && params.targetHeight > 0 ? {targetHeight: Math.floor(params.targetHeight)} : {}),
            ...(typeof params.preferredFps === 'number' && params.preferredFps > 0 ? {preferredFps: Math.floor(params.preferredFps)} : {}),
            ...(typeof params.audioEnabled === 'boolean' ? {audioEnabled: params.audioEnabled} : {}),
            requestedAt: Math.floor(params.now ?? Date.now()),
        });
    }
    return {
        version: FOTOS_LIVE_STREAM_SYNC_VERSION,
        supplierPersonId,
        audience: normalizeLiveAudienceFilter(params.audience ?? current?.audience),
        watches: [...watches.values()].sort((a, b) => a.streamId.localeCompare(b.streamId)),
    };
}

/**
 * Viewer-side reconciliation: filter peer supplies through the viewer's demand
 * audience (`iom` or selected names/people/groups) and join with per-peer watch
 * demands to produce the unified `Available` / `Now` supply list.
 */
export function reconcileLiveStreamSupplyForViewer(params: {
    audience: FotosLiveAudienceFilter;
    peers: readonly FotosLivePeerIdentity[];
    suppliesByPeer: ReadonlyMap<string, FotosLiveStreamSupplyPayload | null>;
    demandsByPeer: ReadonlyMap<string, FotosLiveStreamDemandPayload | null>;
}): FotosMatchedLiveSupply[] {
    const matched: FotosMatchedLiveSupply[] = [];
    for (const peer of params.peers) {
        if (!matchesLiveStreamAudience(peer, params.audience)) continue;
        const supply = params.suppliesByPeer.get(peer.personId);
        if (!supply || supply.feeds.length === 0) continue;
        const demand = params.demandsByPeer.get(peer.personId);
        const watchByStreamId = new Map<string, FotosLiveStreamWatchRequest>();
        for (const watch of demand?.watches ?? []) {
            watchByStreamId.set(watch.streamId, watch);
        }
        for (const item of supply.feeds) {
            const watch = watchByStreamId.get(item.streamId);
            const demandState: FotosMatchedLiveSupply['demandState'] =
                watch?.mode === 'watch'
                    ? 'watching'
                    : watch?.mode === 'dismiss'
                        ? 'dismissed'
                        : 'available';
            matched.push({
                feedId: buildFotosLiveSupplyFeedId(peer.personId, item.streamId),
                supplierPersonId: peer.personId,
                supplierName: peer.name?.trim() || supply.deviceName,
                deviceName: supply.deviceName,
                item,
                demandState,
                ...(watch ? {watchRequest: watch} : {}),
            });
        }
    }
    // Live feeds sort ahead of idle supplies, then alphabetically by title.
    matched.sort((a, b) => {
        if (a.item.state !== b.item.state) return a.item.state === 'live' ? -1 : 1;
        return a.item.title.localeCompare(b.item.title) || a.feedId.localeCompare(b.feedId);
    });
    return matched;
}

/**
 * Supplier-side fulfillment planner: given a peer's incoming `RuntimeDemand` and
 * the supplier's local feeds + visibility configs, decide which streams to start
 * fulfilling immediately, which idle streams need supplier confirmation, and
 * which active fulfillments should stop.
 */
export function evaluateLiveStreamFulfillment(params: {
    demander: FotosLivePeerIdentity;
    demand: FotosLiveStreamDemandPayload | null;
    localFeeds: readonly {
        streamId: string;
        state: 'live' | 'idle';
        visibility?: FotosLiveFeedVisibility | null;
        remoteWakePolicy?: FotosLiveRemoteWakePolicy;
    }[];
    activeFulfilledStreamIds: ReadonlySet<string>;
}): FotosLiveFulfillmentPlan {
    const start: FotosLiveFulfillmentAction[] = [];
    const prompt: FotosLiveFulfillmentAction[] = [];
    const desiredActive = new Set<string>();

    const localByStreamId = new Map(params.localFeeds.map(feed => [feed.streamId, feed]));

    for (const watch of params.demand?.watches ?? []) {
        if (watch.mode !== 'watch') continue;
        const local = localByStreamId.get(watch.streamId);
        if (!local) continue;
        if (!matchesLiveStreamVisibility(params.demander, local.visibility)) continue;

        const wakePolicy: FotosLiveRemoteWakePolicy = local.remoteWakePolicy ?? 'live-only';
        if (local.state === 'live' || wakePolicy === 'auto') {
            desiredActive.add(watch.streamId);
            if (!params.activeFulfilledStreamIds.has(watch.streamId)) {
                start.push({
                    demanderPersonId: params.demander.personId,
                    streamId: watch.streamId,
                    request: watch,
                });
            }
        } else if (wakePolicy === 'prompt') {
            prompt.push({
                demanderPersonId: params.demander.personId,
                streamId: watch.streamId,
                request: watch,
            });
        }
    }

    const stop: string[] = [];
    for (const activeStreamId of params.activeFulfilledStreamIds) {
        if (!desiredActive.has(activeStreamId)) {
            stop.push(activeStreamId);
        }
    }
    stop.sort();

    return {start, prompt, stop};
}
