import {describe, expect, it} from 'vitest';
import {
    FOTOS_CAPABILITY_METHODS,
    FOTOS_CAPABILITY_VERSION,
    FOTOS_ENRICHMENT,
    FOTOS_ENRICHMENT_MODELS,
    FOTOS_FACE_RECOGNITION,
    FOTOS_FACE_RECOGNITION_CONTEXT,
    FOTOS_FACE_RECOGNITION_MODELS,
    FOTOS_LIBRARY,
    FOTOS_SHARING,
    buildFaceRecognitionRuntimeDemand,
    buildFaceRecognitionRuntimeSupply,
    buildFaceRecognitionSupplyPatch,
    explainFaceRecognitionMismatch,
    fotosSupplierRoles,
    matchFaceRecognitionSuppliers,
} from './fotos-capabilities.js';
import {
    FACE_DETECTION_MODEL_ID,
    FACE_EMBEDDING_MODEL_ID,
    SEMANTIC_EMBEDDING_MODEL_ID,
} from './similarity.js';

describe('Fotos supplier advertisement', () => {
    it('validates roles, methods, the contract version and granular face-recognition models', () => {
        const capable = {
            version: FOTOS_CAPABILITY_VERSION,
            methods: FOTOS_CAPABILITY_METHODS,
            enrichmentModels: FOTOS_ENRICHMENT_MODELS,
        };
        expect(fotosSupplierRoles(capable)).toEqual([
            FOTOS_LIBRARY,
            FOTOS_ENRICHMENT,
            FOTOS_FACE_RECOGNITION,
            FOTOS_SHARING,
        ]);
        expect(fotosSupplierRoles({...capable, version: 2})).toEqual([]);
        expect(fotosSupplierRoles({...capable, enrichmentModels: ['unknown']})).toEqual([
            FOTOS_LIBRARY,
            FOTOS_SHARING,
        ]);
        expect(fotosSupplierRoles({...capable, methods: {[FOTOS_LIBRARY]: ['browse']}})).toEqual([]);

        // Semantic-only or detection-only suppliers satisfy generic enrichment, NOT face recognition
        expect(fotosSupplierRoles({...capable, enrichmentModels: [SEMANTIC_EMBEDDING_MODEL_ID]})).toEqual([
            FOTOS_LIBRARY,
            FOTOS_ENRICHMENT,
            FOTOS_SHARING,
        ]);
        expect(fotosSupplierRoles({...capable, enrichmentModels: [FACE_DETECTION_MODEL_ID]})).toEqual([
            FOTOS_LIBRARY,
            FOTOS_ENRICHMENT,
            FOTOS_SHARING,
        ]);
        expect(fotosSupplierRoles({...capable, enrichmentModels: [FACE_DETECTION_MODEL_ID, FACE_EMBEDDING_MODEL_ID]})).toEqual([
            FOTOS_LIBRARY,
            FOTOS_ENRICHMENT,
            FOTOS_FACE_RECOGNITION,
            FOTOS_SHARING,
        ]);
    });
});

describe('Face recognition demand and potential supply matching', () => {
    it('ranks stronger remote VGER GPU supply above local browser supply and falls back cleanly', () => {
        const sparkSupply = buildFaceRecognitionRuntimeSupply({
            supplierPersonId: 'person:me',
            runtimeInstanceId: 'inst:spark',
            runtimeKind: 'vger.headless',
            platform: 'headless',
            deviceName: 'DGX Spark',
            os: 'linux',
            arch: 'arm64',
            ramGb: 128,
            gpus: [{name: 'NVIDIA GB10', vramGb: 128}],
            benchmark: {score: 0.92},
            resources: {queueDepth: 0},
            provider: 'onnx',
            loaded: true,
            transports: ['webrtc', 'commserver-relay'],
        });
        const localBrowserSupply = buildFaceRecognitionRuntimeSupply({
            supplierPersonId: 'person:me',
            runtimeInstanceId: 'inst:browser',
            runtimeKind: 'fotos.browser',
            platform: 'browser',
            deviceName: 'Chrome on macOS',
            os: 'darwin',
            ramGb: 16,
            provider: 'onnx-web',
            loadable: true,
            transports: ['webrtc', 'commserver-relay'],
        });
        const semanticOnlyPeer = buildFaceRecognitionRuntimeSupply({
            supplierPersonId: 'person:friend',
            runtimeInstanceId: 'inst:friend-semantic',
            runtimeKind: 'vger.headless',
            platform: 'headless',
            enabled: false,
        });

        const demand = buildFaceRecognitionRuntimeDemand({
            demanderPersonId: 'person:me',
            requireContext: true,
        });

        const matches = matchFaceRecognitionSuppliers(
            demand,
            [localBrowserSupply, semanticOnlyPeer, sparkSupply],
            {localInstanceId: 'inst:browser'},
        );

        expect(matches).toHaveLength(2);
        expect(matches[0]).toMatchObject({
            capabilityId: 'face-recognition',
            binding: {
                capability: FOTOS_FACE_RECOGNITION,
                personId: 'person:me',
                deviceId: 'inst:spark',
            },
            runtimeKind: 'vger.headless',
            deviceName: 'DGX Spark',
            loaded: true,
            isLocal: false,
            models: [...FOTOS_FACE_RECOGNITION_MODELS].sort(),
        });
        expect(matches[1]).toMatchObject({
            binding: {
                capability: FOTOS_FACE_RECOGNITION,
                personId: 'person:me',
                deviceId: 'inst:browser',
            },
            isLocal: true,
        });
        expect(matches[0].score).toBeGreaterThan(matches[1].score);

        // Withdrawing face recognition explains the exact mismatch dimensions
        const mismatch = explainFaceRecognitionMismatch(demand, semanticOnlyPeer);
        expect(mismatch.rejectedDimensions.map(r => r.dimension)).toEqual([
            'ai-model-lane',
            'capability-keyword',
            'plan',
            'context',
        ]);
    });

    it('cleanly enables and withdraws face recognition via buildFaceRecognitionSupplyPatch', () => {
        const enabled = buildFaceRecognitionSupplyPatch({
            enabled: true,
            provider: 'onnx-web',
            existingCapabilityKeywords: ['custom:keep'],
            existingContexts: ['other:context'],
            existingSupportedPlans: ['ChatPlan'],
        });
        expect(enabled.capabilityKeywords).toContain('custom:keep');
        expect(enabled.contexts).toEqual([FOTOS_FACE_RECOGNITION_CONTEXT, 'other:context'].sort());
        expect(enabled.supportedPlans).toEqual(['ChatPlan', FOTOS_FACE_RECOGNITION].sort());
        expect(enabled.servingAiModelLanes).toHaveLength(1);
        expect(fotosSupplierRoles(enabled.metadata.fotosCapabilities)).toEqual([
            FOTOS_ENRICHMENT,
            FOTOS_FACE_RECOGNITION,
        ]);

        const withdrawn = buildFaceRecognitionSupplyPatch({
            enabled: false,
            existingCapabilityKeywords: enabled.capabilityKeywords,
            existingContexts: enabled.contexts,
            existingSupportedPlans: enabled.supportedPlans,
            existingServingAiModelLanes: enabled.servingAiModelLanes,
            existingMetadata: enabled.metadata,
        });
        expect(withdrawn.capabilityKeywords).toEqual(['custom:keep']);
        expect(withdrawn.contexts).toEqual(['other:context']);
        expect(withdrawn.supportedPlans).toEqual(['ChatPlan']);
        expect(withdrawn.servingAiModelLanes).toEqual([]);
        expect(fotosSupplierRoles(withdrawn.metadata.fotosCapabilities)).toEqual([]);
    });
});
