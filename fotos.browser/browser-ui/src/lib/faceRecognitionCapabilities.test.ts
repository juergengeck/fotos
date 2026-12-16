import { describe, expect, it, vi } from 'vitest';
import { DeviceContextSupplyService } from '@vger/vger.core/services/device-context-supply.js';
import {
  FOTOS_FACE_RECOGNITION,
  buildFaceRecognitionRuntimeSupply,
} from '@refinio/fotos.core';
import { createFaceRecognitionCapabilityMatcher } from './faceRecognitionCapabilities';

describe('createFaceRecognitionCapabilityMatcher', () => {
  it('publishes local potential supply, reacts to arriving VGER GPU supply, and handles withdrawal', async () => {
    const storeMap = new Map<string, any>();
    let versionListener: ((result: { obj?: any }) => void) | undefined;

    const deviceSupplyService = new DeviceContextSupplyService({
      calculateIdHashOfObj: vi.fn(async (obj: any) =>
        `id:${obj.domain}:${obj.supplierPersonId}:${obj.runtimeInstanceId}` as any,
      ),
      storeVersionedObject: vi.fn(async (obj: any) => {
        const idHash = `id:${obj.domain}:${obj.supplierPersonId}:${obj.runtimeInstanceId}`;
        storeMap.set(idHash, obj);
        return { idHash, hash: `h:${Date.now()}`, obj } as any;
      }),
      getObjectByIdHash: vi.fn(async (id: any) => {
        const obj = storeMap.get(String(id));
        if (!obj) throw new Error('Not found');
        return { idHash: id, hash: 'h1', obj } as any;
      }),
      createAccess: vi.fn(async () => [] as any),
      subscribeVersionedObjects: listener => {
        versionListener = listener;
        return () => {
          versionListener = undefined;
        };
      },
    });

    const matcher = createFaceRecognitionCapabilityMatcher({
      deviceSupplyService,
      demanderPersonId: 'person:me',
      localInstanceId: 'inst:browser',
      localDeviceContext: {
        deviceName: 'Chrome on macOS',
        os: 'darwin',
        ramGb: 16,
        app: 'Fotos',
        runtimeKind: 'fotos.browser',
      },
    });

    const updates: Array<string[]> = [];
    const unsubscribe = matcher.subscribe(matches => {
      updates.push(matches.map(match => match.binding.deviceId));
    });

    // Initially no suppliers exist
    expect(matcher.getMatchedSuppliers()).toEqual([]);

    // Publish browser as a potential local face-recognition supply
    await matcher.publishLocalPotentialSupply({ enabled: true, loadable: true });
    expect(matcher.getPreferredSupplier()).toMatchObject({
      binding: {
        capability: FOTOS_FACE_RECOGNITION,
        personId: 'person:me',
        deviceId: 'inst:browser',
      },
      isLocal: true,
    });

    // A shared VGER Spark GPU runtime supply arrives over CHUM (with JSON-stringified fields)
    const sparkSupply = buildFaceRecognitionRuntimeSupply({
      supplierPersonId: 'person:friend',
      runtimeInstanceId: 'inst:spark',
      runtimeKind: 'vger.headless',
      platform: 'headless',
      deviceName: 'DGX Spark',
      os: 'linux',
      arch: 'arm64',
      ramGb: 128,
      gpus: [{ name: 'NVIDIA GB10', vramGb: 128 }],
      benchmark: { score: 0.95 },
      resources: { queueDepth: 0 },
      provider: 'onnx',
      loaded: true,
      transports: ['webrtc', 'commserver-relay'],
    });
    versionListener?.({
      obj: {
        ...sparkSupply,
        hardware: JSON.stringify(sparkSupply.hardware),
        resources: JSON.stringify(sparkSupply.resources),
        benchmark: JSON.stringify(sparkSupply.benchmark),
        routeHints: JSON.stringify(sparkSupply.routeHints),
        metadata: JSON.stringify(sparkSupply.metadata),
      },
    });

    // Spark automatically becomes the preferred supplier, with local browser as fallback
    const ranked = matcher.getMatchedSuppliers();
    expect(ranked.map(match => match.binding.deviceId)).toEqual(['inst:spark', 'inst:browser']);
    expect(matcher.getPreferredSupplier()?.isLocal).toBe(false);
    expect(matcher.getPreferredSupplier()?.loaded).toBe(true);

    // Withdrawing local browser supply leaves Spark as the sole matched supplier
    await matcher.publishLocalPotentialSupply({ enabled: false });
    expect(matcher.getMatchedSuppliers().map(match => match.binding.deviceId)).toEqual(['inst:spark']);
    expect(updates).toEqual([
      ['inst:browser'],
      ['inst:spark', 'inst:browser'],
      ['inst:spark'],
    ]);

    unsubscribe();
    deviceSupplyService.shutdown();
  });
});
