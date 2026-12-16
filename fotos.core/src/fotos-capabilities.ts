import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256Hash, SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {
    DEVICE_SUPPLY_DOMAIN,
    buildDeviceContextRuntimeSupply,
    explainRuntimeDemandSupplyMismatch,
    extractDeviceContextFromRuntimeSupply,
    matchRuntimeDemandToSupplies,
    type BuildDeviceContextRuntimeSupplyParams,
    type RuntimeAiModelLaneKind,
    type RuntimeAiModelSupply,
    type RuntimeDemandRecord,
    type RuntimeDemandSupplyMatchOptions,
    type RuntimeExecutionBudget,
    type RuntimeMatchingExplanation,
    type RuntimePlacementConstraints,
    type RuntimeSupplyRecord,
} from '@refinio/matching.core';
import type {FotosMediaVariant} from './recipes/FotosMediaRecipes.js';
import {FACE_DETECTION_MODEL_ID, FACE_EMBEDDING_MODEL_ID, SEMANTIC_EMBEDDING_MODEL_ID} from './similarity.js';

export const FOTOS_CAPABILITY_VERSION = 1;
export const FOTOS_LIBRARY = 'fotos.library';
export const FOTOS_ENRICHMENT = 'fotos.enrichment';
export const FOTOS_FACE_RECOGNITION = 'fotos.face-recognition';
export const FOTOS_SHARING = 'fotos.sharing';

export const FOTOS_FACE_RECOGNITION_CONTEXT = 'service:fotos.face-recognition';
export const FOTOS_FACE_RECOGNITION_CAPABILITY_KEYWORD = 'cap:fotos.face-recognition';
export const FOTOS_FACE_RECOGNITION_LANE_CAPABILITIES = [
    'face-detection',
    'face-embedding',
] as const;

export const FOTOS_CAPABILITY_METHODS = {
    [FOTOS_LIBRARY]: ['browse', 'resolveOriginal'],
    [FOTOS_ENRICHMENT]: ['enrich'],
    [FOTOS_FACE_RECOGNITION]: ['enrich'],
    [FOTOS_SHARING]: ['shareCollection'],
} as const;

export const FOTOS_FACE_RECOGNITION_MODELS = [
    FACE_DETECTION_MODEL_ID, FACE_EMBEDDING_MODEL_ID,
] as const;

export const FOTOS_ENRICHMENT_MODELS = [
    FACE_DETECTION_MODEL_ID, FACE_EMBEDDING_MODEL_ID, SEMANTIC_EMBEDDING_MODEL_ID,
] as const;

export type FotosCapability = keyof typeof FOTOS_CAPABILITY_METHODS;
export type FotosEnrichmentModel = typeof FOTOS_ENRICHMENT_MODELS[number];
export type FotosFaceRecognitionModel = typeof FOTOS_FACE_RECOGNITION_MODELS[number];

export function fotosModelCapabilityTag(modelId: string): string {
    return `model:${modelId.trim()}`;
}

export interface FotosAnalysisCapabilitySpec<Id extends string = string> {
    readonly id: Id;
    readonly capability: FotosCapability;
    readonly keyword: string;
    readonly context: string;
    readonly laneKind: RuntimeAiModelLaneKind;
    readonly defaultModelId: FotosEnrichmentModel;
    readonly requiredModels: readonly FotosEnrichmentModel[];
    readonly laneCapabilities: readonly string[];
    readonly inputShapes: readonly string[];
    readonly outputShapes: readonly string[];
}

/**
 * Extensible registry of Fotos media-analysis capabilities.
 * Starts with face recognition; future capabilities (semantic embeddings,
 * captioning, OCR, etc.) add entries here and reuse the same matcher.
 */
export const FOTOS_ANALYSIS_CAPABILITIES = {
    'face-recognition': {
        id: 'face-recognition',
        capability: FOTOS_FACE_RECOGNITION,
        keyword: FOTOS_FACE_RECOGNITION_CAPABILITY_KEYWORD,
        context: FOTOS_FACE_RECOGNITION_CONTEXT,
        laneKind: 'face-recognition',
        defaultModelId: FACE_EMBEDDING_MODEL_ID,
        requiredModels: FOTOS_FACE_RECOGNITION_MODELS,
        laneCapabilities: FOTOS_FACE_RECOGNITION_LANE_CAPABILITIES,
        inputShapes: ['image/*'],
        outputShapes: ['face-detections', 'face-embeddings'],
    },
} as const satisfies Record<string, FotosAnalysisCapabilitySpec>;

export type FotosAnalysisCapabilityId = keyof typeof FOTOS_ANALYSIS_CAPABILITIES;

export interface FotosCapabilityAdvertisement {
    version: typeof FOTOS_CAPABILITY_VERSION;
    methods: Partial<{[Role in FotosCapability]: readonly typeof FOTOS_CAPABILITY_METHODS[Role][number][]}>;
    enrichmentModels?: readonly FotosEnrichmentModel[];
}

export interface FotosSupplierBinding {
    capability: FotosCapability;
    personId: SHA256IdHash<Person>;
    deviceId: string;
}

export interface FotosEnrichmentRequest {
    contentHash: string;
    original: SHA256Hash<FotosMediaVariant>;
    models: readonly FotosEnrichmentModel[];
}

export interface FotosEnrichmentResult {
    contentHash: string;
    variants: readonly SHA256Hash<FotosMediaVariant>[];
}

/** Runtime discovery offers only capabilities with a complete, supported method contract. */
export function fotosSupplierRoles(advertisement: unknown): FotosCapability[] {
    if (advertisement === null || typeof advertisement !== 'object') return [];
    const candidate = advertisement as Partial<FotosCapabilityAdvertisement>;
    if (candidate.version !== FOTOS_CAPABILITY_VERSION || !candidate.methods || typeof candidate.methods !== 'object') return [];
    const advertisedModels = Array.isArray(candidate.enrichmentModels)
        ? new Set(candidate.enrichmentModels)
        : new Set<FotosEnrichmentModel>();
    return (Object.keys(FOTOS_CAPABILITY_METHODS) as FotosCapability[]).filter(role => {
        const methods: readonly string[] | undefined = candidate.methods?.[role];
        if (!Array.isArray(methods) || !FOTOS_CAPABILITY_METHODS[role].every(method => methods.includes(method))) return false;
        if (role === FOTOS_ENRICHMENT) {
            return FOTOS_ENRICHMENT_MODELS.some(model => advertisedModels.has(model));
        }
        if (role === FOTOS_FACE_RECOGNITION) {
            return FOTOS_FACE_RECOGNITION_MODELS.every(model => advertisedModels.has(model));
        }
        return true;
    });
}

export interface BuildFaceRecognitionLaneParams {
    provider: string;
    server?: string;
    serverId?: string;
    runtimeTarget?: string;
    modelId?: string;
    models?: readonly string[];
    loaded?: boolean;
    loadable?: boolean;
    observedAt?: number;
    extraCapabilities?: readonly string[];
}

export function buildFaceRecognitionLane(params: BuildFaceRecognitionLaneParams): RuntimeAiModelSupply {
    const spec = FOTOS_ANALYSIS_CAPABILITIES['face-recognition'];
    const models = params.models?.length ? [...new Set(params.models)] : [...spec.requiredModels];
    const capabilities = [
        ...new Set([
            ...spec.laneCapabilities,
            ...models.map(fotosModelCapabilityTag),
            ...(params.extraCapabilities ?? []),
        ]),
    ].sort();
    return {
        provider: params.provider.trim(),
        server: params.server?.trim() || 'local',
        ...(params.serverId?.trim() ? {serverId: params.serverId.trim()} : {}),
        ...(params.runtimeTarget?.trim() ? {runtimeTarget: params.runtimeTarget.trim()} : {}),
        modelId: params.modelId?.trim() || spec.defaultModelId,
        kind: spec.laneKind,
        capabilities,
        ...(params.loaded !== undefined ? {loaded: params.loaded} : {}),
        loadable: params.loadable ?? true,
        observedAt: params.observedAt ?? Date.now(),
    };
}

export interface FaceRecognitionSupplyPatchParams {
    enabled: boolean;
    provider?: string;
    server?: string;
    serverId?: string;
    runtimeTarget?: string;
    models?: readonly FotosFaceRecognitionModel[];
    loaded?: boolean;
    loadable?: boolean;
    observedAt?: number;
    existingCapabilityKeywords?: readonly string[];
    existingContexts?: readonly string[];
    existingSupportedPlans?: readonly string[];
    existingServingAiModelLanes?: readonly RuntimeAiModelSupply[];
    existingMetadata?: Record<string, unknown>;
}

export interface FaceRecognitionSupplyPatch {
    capabilityKeywords: string[];
    contexts: string[];
    supportedPlans: string[];
    servingAiModelLanes: RuntimeAiModelSupply[];
    metadata: Record<string, unknown>;
}

/**
 * Compute an idempotent patch to publish or withdraw face recognition as a
 * potential supply on a device's canonical `RuntimeSupply`.
 */
export function buildFaceRecognitionSupplyPatch(
    params: FaceRecognitionSupplyPatchParams,
): FaceRecognitionSupplyPatch {
    const spec = FOTOS_ANALYSIS_CAPABILITIES['face-recognition'];
    const models = params.models?.length ? [...new Set(params.models)] : [...spec.requiredModels];
    const modelTags = new Set(spec.requiredModels.map(fotosModelCapabilityTag));
    const managedKeywords = new Set<string>([spec.keyword, ...modelTags]);

    const baseKeywords = (params.existingCapabilityKeywords ?? []).filter(k => !managedKeywords.has(k));
    const baseContexts = (params.existingContexts ?? []).filter(c => c !== spec.context);
    const basePlans = (params.existingSupportedPlans ?? []).filter(p => p !== spec.capability);
    const baseLanes = (params.existingServingAiModelLanes ?? []).filter(lane => lane.kind !== spec.laneKind);
    const baseMetadata = {...(params.existingMetadata ?? {})};

    if (!params.enabled) {
        if (baseMetadata.fotosCapabilities && typeof baseMetadata.fotosCapabilities === 'object') {
            const current = baseMetadata.fotosCapabilities as Partial<FotosCapabilityAdvertisement>;
            const nextMethods = {...(current.methods ?? {})};
            delete nextMethods[FOTOS_FACE_RECOGNITION];
            const nextModels = (current.enrichmentModels ?? []).filter(
                model => !(FOTOS_FACE_RECOGNITION_MODELS as readonly string[]).includes(model),
            );
            baseMetadata.fotosCapabilities = {
                version: FOTOS_CAPABILITY_VERSION,
                methods: nextMethods,
                ...(nextModels.length > 0 ? {enrichmentModels: nextModels} : {}),
            };
        }
        return {
            capabilityKeywords: [...new Set(baseKeywords)].sort(),
            contexts: [...new Set(baseContexts)].sort(),
            supportedPlans: [...new Set(basePlans)].sort(),
            servingAiModelLanes: baseLanes,
            metadata: baseMetadata,
        };
    }

    const lane = buildFaceRecognitionLane({
        provider: params.provider ?? 'onnx',
        server: params.server,
        serverId: params.serverId,
        runtimeTarget: params.runtimeTarget,
        models,
        loaded: params.loaded,
        loadable: params.loadable,
        observedAt: params.observedAt,
    });
    const currentAd = (baseMetadata.fotosCapabilities && typeof baseMetadata.fotosCapabilities === 'object'
        ? baseMetadata.fotosCapabilities
        : {}) as Partial<FotosCapabilityAdvertisement>;
    const mergedModels = [
        ...new Set([...(currentAd.enrichmentModels ?? []), ...models]),
    ];
    const fotosCapabilities: FotosCapabilityAdvertisement = {
        version: FOTOS_CAPABILITY_VERSION,
        methods: {
            ...(currentAd.methods ?? {}),
            [FOTOS_ENRICHMENT]: [...FOTOS_CAPABILITY_METHODS[FOTOS_ENRICHMENT]],
            [FOTOS_FACE_RECOGNITION]: [...FOTOS_CAPABILITY_METHODS[FOTOS_FACE_RECOGNITION]],
        },
        enrichmentModels: mergedModels,
    };

    return {
        capabilityKeywords: [
            ...new Set([...baseKeywords, spec.keyword, ...models.map(fotosModelCapabilityTag)]),
        ].sort(),
        contexts: [...new Set([...baseContexts, spec.context])].sort(),
        supportedPlans: [...new Set([...basePlans, spec.capability])].sort(),
        servingAiModelLanes: [...baseLanes, lane],
        metadata: {
            ...baseMetadata,
            fotosCapabilities,
        },
    };
}

export interface BuildFaceRecognitionRuntimeSupplyParams extends Omit<
    BuildDeviceContextRuntimeSupplyParams,
    'servingAiModelLanes'
> {
    enabled?: boolean;
    provider?: string;
    server?: string;
    serverId?: string;
    models?: readonly FotosFaceRecognitionModel[];
    loaded?: boolean;
    loadable?: boolean;
    servingAiModelLanes?: readonly RuntimeAiModelSupply[];
}

export function buildFaceRecognitionRuntimeSupply(
    params: BuildFaceRecognitionRuntimeSupplyParams,
): RuntimeSupplyRecord {
    const patch = buildFaceRecognitionSupplyPatch({
        enabled: params.enabled !== false,
        provider: params.provider,
        server: params.server,
        serverId: params.serverId,
        runtimeTarget: params.runtimeInstanceId,
        models: params.models,
        loaded: params.loaded,
        loadable: params.loadable,
        observedAt: params.updatedAt,
        existingCapabilityKeywords: params.capabilityKeywords,
        existingContexts: params.contexts,
        existingSupportedPlans: params.supportedPlans,
        existingServingAiModelLanes: params.servingAiModelLanes,
        existingMetadata: params.metadata,
    });
    return buildDeviceContextRuntimeSupply({
        ...params,
        capabilityKeywords: patch.capabilityKeywords,
        contexts: patch.contexts,
        supportedPlans: patch.supportedPlans,
        servingAiModelLanes: patch.servingAiModelLanes,
        metadata: patch.metadata,
    });
}

export interface BuildAnalysisRuntimeDemandParams {
    domain?: string;
    demanderPersonId: string;
    demandId?: string;
    objective?: string;
    models?: readonly string[];
    requireContext?: boolean;
    requirePlan?: boolean;
    requireLoadedOrLoadable?: boolean;
    requiredTagIds?: readonly string[];
    preferredCapabilityKeywords?: readonly string[];
    placementConstraints?: RuntimePlacementConstraints;
    budget?: RuntimeExecutionBudget;
    now?: number;
}

export function buildAnalysisRuntimeDemand(
    capabilityId: FotosAnalysisCapabilityId,
    params: BuildAnalysisRuntimeDemandParams,
): RuntimeDemandRecord {
    const spec = FOTOS_ANALYSIS_CAPABILITIES[capabilityId];
    const demanderPersonId = String(params.demanderPersonId ?? '').trim();
    if (!demanderPersonId) {
        throw new Error(`[fotos.capabilities] ${capabilityId} demand requires demanderPersonId`);
    }
    const models = params.models?.length ? [...new Set(params.models)] : [...spec.requiredModels];
    const now = params.now ?? Date.now();
    const modelTags = models.map(fotosModelCapabilityTag);
    return {
        $type$: 'RuntimeDemand',
        domain: params.domain?.trim() || DEVICE_SUPPLY_DOMAIN,
        demanderPersonId,
        demandId: params.demandId?.trim() || `fotos:${capabilityId}:${demanderPersonId}`,
        objective: params.objective?.trim() || `Resolve ${capabilityId} supplier for Fotos media analysis`,
        status: 'active',
        requiredCapabilityKeywords: [spec.keyword, ...modelTags],
        ...(params.preferredCapabilityKeywords?.length
            ? {preferredCapabilityKeywords: [...params.preferredCapabilityKeywords]}
            : {}),
        ...(params.requirePlan !== false ? {requiredPlans: [spec.capability]} : {}),
        ...(params.requireContext ? {requiredContexts: [spec.context]} : {}),
        ...(params.requiredTagIds?.length ? {requiredTagIds: [...params.requiredTagIds]} : {}),
        ...(params.placementConstraints ? {placementConstraints: {...params.placementConstraints}} : {}),
        ...(params.budget ? {budget: {...params.budget}} : {}),
        aiModelLane: {
            kind: spec.laneKind,
            requiredCapabilities: [...spec.laneCapabilities, ...modelTags],
            requireLoadedOrLoadable: params.requireLoadedOrLoadable ?? true,
        },
        createdAt: now,
        updatedAt: now,
    };
}

export function buildFaceRecognitionRuntimeDemand(
    params: BuildAnalysisRuntimeDemandParams,
): RuntimeDemandRecord {
    return buildAnalysisRuntimeDemand('face-recognition', params);
}

export interface FotosAnalysisSupplierMatch {
    capabilityId: FotosAnalysisCapabilityId;
    binding: FotosSupplierBinding;
    runtimeKind: string;
    platform: string;
    deviceName?: string;
    score: number;
    reasons: string[];
    lane?: RuntimeAiModelSupply;
    laneKey?: string;
    loaded: boolean;
    models: string[];
    isLocal: boolean;
    supply: RuntimeSupplyRecord;
}

export interface MatchFotosAnalysisSuppliersOptions extends RuntimeDemandSupplyMatchOptions {
    localInstanceId?: string;
}

function extractLaneModels(lane: RuntimeAiModelSupply | undefined, supply: RuntimeSupplyRecord): string[] {
    const models = new Set<string>();
    for (const cap of lane?.capabilities ?? []) {
        if (cap.startsWith('model:')) models.add(cap.slice('model:'.length));
    }
    for (const kw of supply.capabilityKeywords ?? []) {
        if (kw.startsWith('model:')) models.add(kw.slice('model:'.length));
    }
    if (lane?.modelId) {
        models.add(lane.modelId);
    }
    return [...models].sort();
}

export function matchAnalysisSuppliers(
    capabilityId: FotosAnalysisCapabilityId,
    demand: RuntimeDemandRecord,
    supplies: readonly RuntimeSupplyRecord[],
    options: MatchFotosAnalysisSuppliersOptions = {},
): FotosAnalysisSupplierMatch[] {
    const spec = FOTOS_ANALYSIS_CAPABILITIES[capabilityId];
    const matches = matchRuntimeDemandToSupplies(demand, supplies, options);
    return matches.map(match => {
        const context = extractDeviceContextFromRuntimeSupply(match.supply);
        const lane = match.aiModelLane?.lane;
        return {
            capabilityId,
            binding: {
                capability: spec.capability,
                personId: match.supply.supplierPersonId as SHA256IdHash<Person>,
                deviceId: match.supply.runtimeInstanceId,
            },
            runtimeKind: match.supply.runtimeKind,
            platform: match.supply.platform,
            ...(context.deviceName ? {deviceName: context.deviceName} : {}),
            score: match.score,
            reasons: match.reasons,
            ...(lane ? {lane} : {}),
            ...(match.aiModelLane?.laneKey ? {laneKey: match.aiModelLane.laneKey} : {}),
            loaded: lane?.loaded === true,
            models: extractLaneModels(lane, match.supply),
            isLocal: Boolean(options.localInstanceId && match.supply.runtimeInstanceId === options.localInstanceId),
            supply: match.supply,
        };
    });
}

export function matchFaceRecognitionSuppliers(
    demand: RuntimeDemandRecord,
    supplies: readonly RuntimeSupplyRecord[],
    options: MatchFotosAnalysisSuppliersOptions = {},
): FotosAnalysisSupplierMatch[] {
    return matchAnalysisSuppliers('face-recognition', demand, supplies, options);
}

export function explainFaceRecognitionMismatch(
    demand: RuntimeDemandRecord,
    supply: RuntimeSupplyRecord,
    options: RuntimeDemandSupplyMatchOptions = {},
): RuntimeMatchingExplanation {
    return explainRuntimeDemandSupplyMismatch(demand, supply, options);
}
