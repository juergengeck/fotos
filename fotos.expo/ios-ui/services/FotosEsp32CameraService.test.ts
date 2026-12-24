import {describe, expect, it, vi} from 'vitest';

vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: vi.fn(() => null),
}));

import {
    FotosEsp32CameraService,
    negotiateDirectCameraSettings,
    selectBestDirectEsp32Camera,
    type FotosEsp32CameraNativeModule,
    type FotosEsp32CameraSnapshot,
} from './FotosEsp32CameraService';

function createMockNativeModule() {
    const listeners = new Map<string, Set<(event: any) => void>>();
    const configured: Array<Record<string, unknown>> = [];
    let stopCount = 0;

    const nativeModule: FotosEsp32CameraNativeModule = {
        discoverEsp32Cameras: vi.fn(async () => [
            {
                deviceId: 'esp32cam-3c8a1fd45834',
                name: 'Living Room ESP32-CAM',
                address: '192.168.178.113',
                port: 49497,
                deviceType: 'esp32-cam',
                capabilities: 'quicvc,media.esp32',
            },
        ]),
        startEsp32CameraStream: vi.fn(async () => true),
        configureEsp32Camera: vi.fn(async (json: string) => {
            configured.push(JSON.parse(json));
            return true;
        }),
        stopEsp32CameraStream: vi.fn(async () => {
            stopCount += 1;
            return true;
        }),
        addListener: ((eventName: string, cb: (event: any) => void) => {
            if (!listeners.has(eventName)) listeners.set(eventName, new Set());
            listeners.get(eventName)!.add(cb);
            return {remove: () => listeners.get(eventName)?.delete(cb)};
        }) as FotosEsp32CameraNativeModule['addListener'],
    };

    return {
        nativeModule,
        configured,
        getStopCount: () => stopCount,
        emit: (eventName: string, payload: unknown) => {
            for (const cb of listeners.get(eventName) ?? []) cb(payload);
        },
    };
}

describe('FotosEsp32CameraService', () => {
    it('negotiates 720p HD for OV5640 on strong Wi-Fi and adapts down under weak RSSI or no PSRAM', () => {
        const strong = negotiateDirectCameraSettings({
            sensor: 'OV5640',
            psramBytes: 4 * 1024 * 1024,
            maxPayloadBytes: 256 * 1024,
            rssiDbm: -48,
        });
        expect(strong.frameSize).toBe('HD');
        expect(strong.fps).toBeGreaterThanOrEqual(10);
        expect(strong.fps).toBeLessThanOrEqual(14);

        const weakWifi = negotiateDirectCameraSettings({
            sensor: 'OV5640',
            psramBytes: 4 * 1024 * 1024,
            maxPayloadBytes: 256 * 1024,
            rssiDbm: -84,
        });
        expect(weakWifi.frameSize).not.toBe('HD');
        expect(weakWifi.frameSize).not.toBe('FHD');

        const noPsram = negotiateDirectCameraSettings({
            sensor: 'OV2640',
            psramBytes: 0,
            maxPayloadBytes: 48 * 1024,
            rssiDbm: -45,
        });
        expect(noPsram.frameSize).toBe('QVGA');
    });

    it('selects the best online ESP32 camera and rejects offline endpoints', () => {
        const cameras = [
            {
                deviceId: 'cam-offline',
                address: '192.168.178.101',
                sensor: 'OV5640' as const,
                psramBytes: 4 * 1024 * 1024,
                rssiDbm: -40,
                online: false,
            },
            {
                deviceId: 'cam-kitchen',
                roomId: 'kitchen',
                address: '192.168.178.102',
                sensor: 'OV2640' as const,
                psramBytes: 4 * 1024 * 1024,
                rssiDbm: -55,
                online: true,
            },
            {
                deviceId: 'cam-living',
                roomId: 'living',
                address: '192.168.178.113',
                sensor: 'OV5640' as const,
                psramBytes: 4 * 1024 * 1024,
                rssiDbm: -48,
                online: true,
            },
        ];

        const auto = selectBestDirectEsp32Camera(cameras);
        expect(auto?.endpoint.deviceId).toBe('cam-living');
        expect(auto?.settings.frameSize).toBe('HD');

        const kitchen = selectBestDirectEsp32Camera(cameras, {preferredRoomId: 'kitchen'});
        expect(kitchen?.endpoint.deviceId).toBe('cam-kitchen');
    });

    it('discovers, connects, auto-configures from CAPABILITIES, steps down on frame loss, and supports manual override', async () => {
        const {nativeModule, configured, getStopCount, emit} = createMockNativeModule();
        const service = new FotosEsp32CameraService({
            localDeviceId: 'fotos-expo-test',
            localPubkeyHex: '00'.repeat(32),
            getNativeModule: () => nativeModule,
        });

        const snapshots: FotosEsp32CameraSnapshot[] = [];
        service.subscribe(next => snapshots.push(next));

        await service.openBestCamera();
        expect(snapshots.at(-1)?.state).toBe('connecting');
        expect(snapshots.at(-1)?.deviceId).toBe('esp32cam-3c8a1fd45834');

        emit('onEsp32CameraCapabilities', {
            json: JSON.stringify({
                deviceId: 'esp32cam-3c8a1fd45834',
                sensor: 'OV5640',
                psramBytes: 4 * 1024 * 1024,
                maxPayloadBytes: 256 * 1024,
                rssiDbm: -48,
                activeFrameSize: 'QVGA',
                activeFps: 1,
                activeJpegQuality: 14,
            }),
        });

        expect(configured).toHaveLength(1);
        expect(configured[0].frameSize).toBe('HD');
        expect(snapshots.at(-1)?.sensor).toBe('OV5640');

        emit('onEsp32CameraFrame', {
            uri: 'native://esp32-surface',
            sequence: 1,
            timestampTicks: 1000,
            bytes: 34200,
        });
        expect(snapshots.at(-1)?.state).toBe('live');
        expect(snapshots.at(-1)?.lastFrameBytes).toBe(34200);

        // Severe packet loss steps down from HD -> VGA
        emit('onEsp32CameraStats', {
            completedFrames: 1,
            incompleteFrames: 4,
            frameLossRatio: 0.8,
        });
        expect(configured).toHaveLength(2);
        expect(configured[1].frameSize).toBe('VGA');

        // Manual override pins config and blocks further automatic step-downs
        await service.applyManualConfig({frameSize: 'HD', fps: 12, jpegQuality: 14});
        expect(configured).toHaveLength(3);
        expect(snapshots.at(-1)?.manualConfigOverride).toBe(true);

        emit('onEsp32CameraStats', {
            completedFrames: 0,
            incompleteFrames: 5,
            frameLossRatio: 1.0,
        });
        expect(configured).toHaveLength(3);

        await service.stop();
        expect(snapshots.at(-1)?.state).toBe('idle');
        expect(getStopCount()).toBeGreaterThanOrEqual(1);
    });
});
