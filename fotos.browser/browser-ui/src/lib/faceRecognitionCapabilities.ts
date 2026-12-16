import type { Person } from '@refinio/one.core/lib/recipes.js';
import type { SHA256IdHash } from '@refinio/one.core/lib/util/type-checks.js';
import type {
  RuntimeExecutionBudget,
  RuntimePlacementConstraints,
  RuntimeSupplyRecord,
} from '@refinio/matching.core';
import {
  buildFaceRecognitionRuntimeDemand,
  buildFaceRecognitionSupplyPatch,
  explainFaceRecognitionMismatch,
  matchFaceRecognitionSuppliers,
  type FotosAnalysisSupplierMatch,
  type FotosFaceRecognitionModel,
} from '@refinio/fotos.core';
import {
  detectBrowserDeviceContext,
  type DeviceContextSupplyService,
  type LocalDeviceContextFacts,
} from '@vger/vger.core/services/device-context-supply.js';

export interface FaceRecognitionCapabilityMatcherOptions {
  deviceSupplyService: Pick<
    DeviceContextSupplyService,
    'publishLocalSupply' | 'updateLocalSupply' | 'getIndexedSupplies' | 'subscribe'
  >;
  demanderPersonId: string;
  localInstanceId: string;
  localDeviceContext?: LocalDeviceContextFacts;
  transports?: readonly string[];
  provider?: string;
}

export interface FaceRecognitionDemandQuery {
  models?: readonly string[];
  requireContext?: boolean;
  requirePlan?: boolean;
  placementConstraints?: RuntimePlacementConstraints;
  budget?: RuntimeExecutionBudget;
}

export interface PublishLocalFaceRecognitionSupplyOptions {
  enabled: boolean;
  loaded?: boolean;
  loadable?: boolean;
  models?: readonly FotosFaceRecognitionModel[];
  trustedPeerPersonIds?: readonly SHA256IdHash<Person>[];
}

export interface FaceRecognitionCapabilityMatcher {
  publishLocalPotentialSupply(
    options: PublishLocalFaceRecognitionSupplyOptions,
  ): Promise<{ idHash: string; supply: RuntimeSupplyRecord; stored: boolean }>;
  getMatchedSuppliers(query?: FaceRecognitionDemandQuery): FotosAnalysisSupplierMatch[];
  getPreferredSupplier(query?: FaceRecognitionDemandQuery): FotosAnalysisSupplierMatch | null;
  explainMismatch(supply: RuntimeSupplyRecord, query?: FaceRecognitionDemandQuery): ReturnType<typeof explainFaceRecognitionMismatch>;
  subscribe(listener: (matches: FotosAnalysisSupplierMatch[]) => void, query?: FaceRecognitionDemandQuery): () => void;
}

function defaultBrowserDeviceContext(): LocalDeviceContextFacts {
  if (typeof navigator === 'undefined') {
    return {
      deviceName: 'Fotos Browser',
      os: 'unknown',
      app: 'Fotos',
      runtimeKind: 'fotos.browser',
    };
  }
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string; brands?: Array<{ brand?: string }> };
    deviceMemory?: number;
    hardwareConcurrency?: number;
  };
  const detected = detectBrowserDeviceContext(nav.userAgent ?? '', nav.userAgentData, 'Fotos');
  return {
    ...detected,
    runtimeKind: 'fotos.browser',
    ...(typeof nav.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
      ? { cpuCores: nav.hardwareConcurrency }
      : {}),
    ...(typeof nav.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? { ramGb: nav.deviceMemory }
      : {}),
  };
}

/**
 * Feed-forward face-recognition capability matcher for fotos.browser.
 *
 * Publishes this browser as a potential face-recognition supply when enabled
 * and reactively matches arriving CHUM `RuntimeSupply` objects (e.g. shared
 * VGER GPU hosts or sibling Fotos instances) against a canonical face-recognition
 * `RuntimeDemand`.
 */
export function createFaceRecognitionCapabilityMatcher(
  options: FaceRecognitionCapabilityMatcherOptions,
): FaceRecognitionCapabilityMatcher {
  const { deviceSupplyService, demanderPersonId, localInstanceId } = options;
  const localContext = options.localDeviceContext ?? defaultBrowserDeviceContext();
  const transports = options.transports ?? ['webrtc', 'commserver-relay'];
  const provider = options.provider ?? 'onnx-web';
  let publishedBaseline = false;

  const buildDemand = (query: FaceRecognitionDemandQuery = {}) =>
    buildFaceRecognitionRuntimeDemand({
      demanderPersonId,
      models: query.models,
      requireContext: query.requireContext,
      requirePlan: query.requirePlan,
      placementConstraints: query.placementConstraints,
      budget: query.budget,
    });

  const getMatchedSuppliers = (query: FaceRecognitionDemandQuery = {}): FotosAnalysisSupplierMatch[] => {
    const demand = buildDemand(query);
    return matchFaceRecognitionSuppliers(demand, deviceSupplyService.getIndexedSupplies(), {
      localInstanceId,
    });
  };

  return {
    async publishLocalPotentialSupply(
      publishOptions: PublishLocalFaceRecognitionSupplyOptions,
    ): Promise<{ idHash: string; supply: RuntimeSupplyRecord; stored: boolean }> {
      const currentLocal = deviceSupplyService
        .getIndexedSupplies()
        .find(
          supply =>
            supply.supplierPersonId === demanderPersonId
            && supply.runtimeInstanceId === localInstanceId,
        );
      const patch = buildFaceRecognitionSupplyPatch({
        enabled: publishOptions.enabled,
        provider,
        runtimeTarget: localInstanceId,
        models: publishOptions.models,
        loaded: publishOptions.loaded,
        loadable: publishOptions.loadable ?? true,
        existingCapabilityKeywords: currentLocal?.capabilityKeywords,
        existingContexts: currentLocal?.contexts,
        existingSupportedPlans: currentLocal?.supportedPlans,
        existingServingAiModelLanes: currentLocal?.servingAiModelLanes,
        existingMetadata: currentLocal?.metadata,
      });

      if (publishedBaseline) {
        const updated = await deviceSupplyService.updateLocalSupply(
          {
            capabilityKeywords: patch.capabilityKeywords,
            contexts: patch.contexts,
            supportedPlans: patch.supportedPlans,
            servingAiModelLanes: patch.servingAiModelLanes,
            metadata: patch.metadata,
          },
          publishOptions.trustedPeerPersonIds,
        );
        if (updated) {
          return updated;
        }
      }

      const published = await deviceSupplyService.publishLocalSupply(
        {
          supplierPersonId: demanderPersonId,
          runtimeInstanceId: localInstanceId,
          runtimeKind: localContext.runtimeKind ?? 'fotos.browser',
          platform: 'browser',
          deviceName: localContext.deviceName,
          os: localContext.os,
          osVersion: localContext.osVersion,
          osLabel: localContext.osLabel,
          arch: localContext.arch,
          deviceModel: localContext.deviceModel,
          cpuModel: localContext.cpuModel,
          cpuCores: localContext.cpuCores,
          ramGb: localContext.ramGb,
          gpus: localContext.gpus,
          app: localContext.app ?? 'Fotos',
          hostname: localContext.hostname,
          transports,
          capabilityKeywords: patch.capabilityKeywords,
          contexts: patch.contexts,
          supportedPlans: patch.supportedPlans,
          servingAiModelLanes: patch.servingAiModelLanes,
          metadata: patch.metadata,
        },
        publishOptions.trustedPeerPersonIds,
      );
      publishedBaseline = true;
      return published;
    },

    getMatchedSuppliers,

    getPreferredSupplier(query?: FaceRecognitionDemandQuery): FotosAnalysisSupplierMatch | null {
      return getMatchedSuppliers(query)[0] ?? null;
    },

    explainMismatch(supply: RuntimeSupplyRecord, query?: FaceRecognitionDemandQuery) {
      return explainFaceRecognitionMismatch(buildDemand(query), supply);
    },

    subscribe(
      listener: (matches: FotosAnalysisSupplierMatch[]) => void,
      query?: FaceRecognitionDemandQuery,
    ): () => void {
      return deviceSupplyService.subscribe(() => {
        listener(getMatchedSuppliers(query));
      });
    },
  };
}
