import {requireOptionalNativeModule} from 'expo-modules-core';

export type DirectEsp32SensorKind = 'OV5640' | 'OV3660' | 'OV2640' | 'unknown';
export type DirectEsp32FrameSizeId = 'QQVGA' | 'QVGA' | 'VGA' | 'SVGA' | 'HD' | 'FHD';

export interface DirectEsp32CameraEndpoint {
    deviceId: string;
    name?: string;
    address: string;
    port?: number;
    deviceType?: string;
    capabilities?: string;
    roomId?: string;
    sensor?: DirectEsp32SensorKind;
    psramBytes?: number;
    maxPayloadBytes?: number;
    rssiDbm?: number;
    online?: boolean;
}

export interface DirectEsp32Capabilities {
    deviceId?: string;
    sensor?: string;
    psramBytes?: number;
    maxPayloadBytes?: number;
    maxChunkBytes?: number;
    rssiDbm?: number;
    activeFrameSize?: string;
    activeFps?: number;
    activeJpegQuality?: number;
    camera?: {
        currentFrameSize?: string;
        currentFps?: number;
        currentQuality?: number;
    };
}

export interface DirectEsp32CameraConfig {
    frameSize: DirectEsp32FrameSizeId;
    fps: number;
    jpegQuality: number;
}

export interface DirectEsp32CameraDemand {
    preferredDeviceId?: string;
    preferredRoomId?: string;
    targetWidth?: number;
    targetHeight?: number;
    preferredFps?: number;
    minFps?: number;
}

export interface NativeEsp32CameraDiscovered {
    deviceId: string;
    name: string;
    address: string;
    port: number;
    deviceType?: string;
    capabilities?: string;
}

export interface NativeEsp32CameraCapabilitiesEvent {
    json: string;
}

export interface NativeEsp32CameraFrameEvent {
    uri: string;
    sequence: number;
    timestampTicks: number;
    bytes: number;
}

export interface NativeEsp32CameraStateEvent {
    state: 'connecting' | 'connected' | 'stopped' | 'error' | string;
    address?: string;
    port?: number;
    reason?: string;
    error?: string;
}

export interface NativeEsp32CameraStatsEvent {
    completedFrames: number;
    incompleteFrames: number;
    frameLossRatio: number;
}

export interface NativeEsp32StagingCacheIndexEvent {
    feedId: string;
    streamId: string;
    mode: 'off' | 'ring' | 'session';
    active: boolean;
    cacheStartMs?: number;
    cacheEndMs?: number;
    totalBytes: number;
    budgetBytes: number;
    segments: Array<{
        segmentId: string;
        startMs: number;
        endMs: number;
        byteSize: number;
        mediaKind: 'mjpeg' | 'video' | 'audio' | 'av';
        keyframeCount?: number;
    }>;
}

export interface NativeEsp32ExportedAsset {
    filePath: string;
    fileUri?: string;
    contentHash: string;
    mime: string;
    byteSize: number;
    capturedAtMs: number;
    durationMs?: number;
    width?: number;
    height?: number;
    thumbnailPath?: string;
    thumbnailUri?: string;
    thumbnailHash?: string;
    thumbnailByteSize?: number;
}

export interface FotosEsp32CameraNativeModule {
    discoverEsp32Cameras?(timeoutMs?: number): Promise<NativeEsp32CameraDiscovered[]>;
    startEsp32CameraStream?(
        address: string,
        port: number,
        localDeviceId: string,
        localPubkeyHex: string,
    ): Promise<boolean>;
    configureEsp32Camera?(configJson: string): Promise<boolean>;
    stopEsp32CameraStream?(): Promise<boolean>;
    configureStagingCache?(
        feedId: string,
        streamId: string,
        mode: string,
        maxBytes: number,
        maxDurationMs?: number | null,
    ): Promise<NativeEsp32StagingCacheIndexEvent>;
    getStagingCacheIndex?(): Promise<NativeEsp32StagingCacheIndexEvent | null>;
    discardStagingCache?(): Promise<boolean>;
    exportStagedStill?(timestampMs: number): Promise<NativeEsp32ExportedAsset>;
    exportStagedClip?(startMs?: number | null, endMs?: number | null): Promise<NativeEsp32ExportedAsset>;
    addListener(
        eventName: 'onEsp32CameraCapabilities',
        listener: (event: NativeEsp32CameraCapabilitiesEvent) => void,
    ): {remove(): void};
    addListener(
        eventName: 'onEsp32CameraFrame',
        listener: (event: NativeEsp32CameraFrameEvent) => void,
    ): {remove(): void};
    addListener(
        eventName: 'onEsp32CameraState',
        listener: (event: NativeEsp32CameraStateEvent) => void,
    ): {remove(): void};
    addListener(
        eventName: 'onEsp32CameraStats',
        listener: (event: NativeEsp32CameraStatsEvent) => void,
    ): {remove(): void};
    addListener(
        eventName: 'onEsp32StagingCacheIndex',
        listener: (event: NativeEsp32StagingCacheIndexEvent) => void,
    ): {remove(): void};
}

export interface FotosEsp32CameraSnapshot {
    state: 'idle' | 'scanning' | 'connecting' | 'live' | 'error';
    sessionId?: string;
    deviceId?: string;
    name?: string;
    address?: string;
    port?: number;
    sensor?: DirectEsp32SensorKind;
    activeConfig?: DirectEsp32CameraConfig;
    manualConfigOverride: boolean;
    lastFrameBytes?: number;
    lastFrameSequence?: number;
    completedFrames?: number;
    incompleteFrames?: number;
    frameLossRatio?: number;
    error?: string;
}

export const IDLE_ESP32_CAMERA_SNAPSHOT: FotosEsp32CameraSnapshot = {
    state: 'idle',
    manualConfigOverride: false,
};

export const ESP32_QUALITY_PRESETS: readonly {
    id: 'auto' | 'hd' | 'vga' | 'qvga';
    label: string;
    config: DirectEsp32CameraConfig | null;
}[] = [
    {id: 'auto', label: 'Auto', config: null},
    {id: 'hd', label: 'HD', config: {frameSize: 'HD', fps: 12, jpegQuality: 14}},
    {id: 'vga', label: 'VGA', config: {frameSize: 'VGA', fps: 12, jpegQuality: 16}},
    {id: 'qvga', label: 'QVGA', config: {frameSize: 'QVGA', fps: 15, jpegQuality: 16}},
];

interface ModeProfile {
    frameSize: DirectEsp32FrameSizeId;
    width: number;
    height: number;
    maxFps: number;
    typicalKbAtQ14: number;
    requiresPsram: boolean;
}

const MODE_PROFILES: readonly ModeProfile[] = [
    {frameSize: 'QQVGA', width: 160, height: 120, maxFps: 25, typicalKbAtQ14: 3, requiresPsram: false},
    {frameSize: 'QVGA', width: 320, height: 240, maxFps: 25, typicalKbAtQ14: 6, requiresPsram: false},
    {frameSize: 'VGA', width: 640, height: 480, maxFps: 18, typicalKbAtQ14: 12, requiresPsram: true},
    {frameSize: 'SVGA', width: 800, height: 600, maxFps: 15, typicalKbAtQ14: 18, requiresPsram: true},
    {frameSize: 'HD', width: 1280, height: 720, maxFps: 14, typicalKbAtQ14: 28, requiresPsram: true},
    {frameSize: 'FHD', width: 1920, height: 1080, maxFps: 8, typicalKbAtQ14: 60, requiresPsram: true},
];

let cachedNativeModule: FotosEsp32CameraNativeModule | null | undefined;

export function getFotosEsp32CameraNativeModule(): FotosEsp32CameraNativeModule | null {
    if (cachedNativeModule !== undefined) return cachedNativeModule;
    try {
        cachedNativeModule =
            (requireOptionalNativeModule('FotosEsp32Camera') as unknown as FotosEsp32CameraNativeModule | null) ?? null;
    } catch {
        cachedNativeModule = null;
    }
    return cachedNativeModule;
}

function normalizeSensor(sensor?: string): DirectEsp32SensorKind {
    const upper = (sensor ?? '').toUpperCase();
    if (upper === 'OV5640') return 'OV5640';
    if (upper === 'OV3660') return 'OV3660';
    if (upper === 'OV2640') return 'OV2640';
    return 'unknown';
}

function allowedModesForSensor(
    sensor: DirectEsp32SensorKind,
    psramBytes: number,
    maxPayloadBytes: number,
): ModeProfile[] {
    const hasPsram = psramBytes >= 2 * 1024 * 1024;
    const maxAllowed: readonly DirectEsp32FrameSizeId[] =
        sensor === 'OV5640' || sensor === 'OV3660'
            ? ['QQVGA', 'QVGA', 'VGA', 'SVGA', 'HD', 'FHD']
            : sensor === 'OV2640'
                ? ['QQVGA', 'QVGA', 'VGA', 'SVGA', 'HD']
                : ['QQVGA', 'QVGA', 'VGA'];
    return MODE_PROFILES.filter(mode => {
        if (!maxAllowed.includes(mode.frameSize)) return false;
        if (mode.requiresPsram && !hasPsram) return false;
        return mode.typicalKbAtQ14 * 1024 * 1.5 <= maxPayloadBytes;
    });
}

function estimateUplinkKbps(rssiDbm?: number): number {
    if (typeof rssiDbm !== 'number' || !Number.isFinite(rssiDbm)) return 4500;
    if (rssiDbm >= -55) return 6500;
    if (rssiDbm >= -65) return 4500;
    if (rssiDbm >= -75) return 2600;
    if (rssiDbm >= -82) return 1100;
    return 450;
}

/**
 * Demand/Supply negotiation for Path B (Direct LAN QuicVC ME32 MJPEG).
 * Selects the highest-scoring resolution, FPS, and JPEG quality fitting the
 * ESP32 sensor, PSRAM scratch buffer, and live Wi-Fi RSSI budget.
 */
export function negotiateDirectCameraSettings(
    caps: DirectEsp32Capabilities,
    demand: DirectEsp32CameraDemand = {},
    measuredFrameLossRatio = 0,
): DirectEsp32CameraConfig {
    const sensor = normalizeSensor(caps.sensor);
    const psramBytes = caps.psramBytes ?? 0;
    const maxPayloadBytes =
        caps.maxPayloadBytes ?? caps.maxChunkBytes ?? (psramBytes >= 2 * 1024 * 1024 ? 256 * 1024 : 48 * 1024);
    const lossScale = Math.max(0.18, 1 - Math.max(0, Math.min(0.95, measuredFrameLossRatio)) * 0.85);
    const uplinkKbps = Math.round(estimateUplinkKbps(caps.rssiDbm) * lossScale);
    const targetWidth = demand.targetWidth ?? 1920;
    const targetHeight = demand.targetHeight ?? 1080;
    const targetAspect = targetWidth / Math.max(1, targetHeight);
    const preferredFps = demand.preferredFps ?? 12;
    const minFps = demand.minFps ?? 5;

    const modes = allowedModesForSensor(sensor, psramBytes, maxPayloadBytes);
    let best: {config: DirectEsp32CameraConfig; score: number} | undefined;

    for (const mode of modes) {
        for (const jpegQuality of [12, 14, 18, 22]) {
            const qualityFactor = 14 / jpegQuality;
            const kbPerFrame = mode.typicalKbAtQ14 * qualityFactor;
            const maxNetworkFps = Math.floor(uplinkKbps / Math.max(8, kbPerFrame * 8));
            const fps = Math.min(mode.maxFps, preferredFps, maxNetworkFps);
            if (fps < minFps) continue;

            const fpsScore = Math.min(1, fps / preferredFps);
            const pixelRatio = Math.min(1, (mode.width * mode.height) / (1280 * 720));
            const aspectDiff = Math.abs(mode.width / mode.height - targetAspect) / targetAspect;
            const aspectScore = Math.max(0, 1 - aspectDiff * 2);
            const sharpnessScore = Math.max(0, 1 - (jpegQuality - 10) / 18);
            const score = fpsScore * 32 + pixelRatio * 28 + aspectScore * 20 + sharpnessScore * 20;

            if (!best || score > best.score) {
                best = {
                    config: {frameSize: mode.frameSize, fps, jpegQuality},
                    score,
                };
            }
        }
    }

    return best?.config ?? {frameSize: 'QVGA', fps: Math.max(1, minFps), jpegQuality: 18};
}

/**
 * Automatically selects the best direct-LAN ESP32 camera for client Demand.
 * Rejects offline or addressless endpoints fail-closed.
 */
export function selectBestDirectEsp32Camera(
    endpoints: readonly DirectEsp32CameraEndpoint[],
    demand: DirectEsp32CameraDemand = {},
): {endpoint: DirectEsp32CameraEndpoint; settings: DirectEsp32CameraConfig; score: number} | undefined {
    let best: {endpoint: DirectEsp32CameraEndpoint; settings: DirectEsp32CameraConfig; score: number} | undefined;
    for (const ep of endpoints) {
        if (ep.online === false || !ep.address) continue;
        const settings = negotiateDirectCameraSettings(
            {
                deviceId: ep.deviceId,
                sensor: ep.sensor,
                psramBytes: ep.psramBytes,
                maxPayloadBytes: ep.maxPayloadBytes,
                rssiDbm: ep.rssiDbm,
            },
            demand,
        );
        const mode = MODE_PROFILES.find(m => m.frameSize === settings.frameSize) ?? MODE_PROFILES[1];
        let score = 0;
        if (demand.preferredDeviceId && ep.deviceId === demand.preferredDeviceId) score += 120;
        if (demand.preferredRoomId && ep.roomId === demand.preferredRoomId) score += 80;
        score += Math.min(40, ((mode.width * mode.height) / (1280 * 720)) * 30);
        score += Math.min(20, (settings.fps / (demand.preferredFps ?? 12)) * 20);
        const sensor = normalizeSensor(ep.sensor);
        if (sensor === 'OV5640') score += 10;
        else if (sensor === 'OV3660') score += 6;
        if (typeof ep.rssiDbm === 'number') {
            score += Math.max(-15, Math.min(10, (ep.rssiDbm + 70) / 2));
        }
        if (!best || score > best.score) {
            best = {endpoint: ep, settings, score};
        }
    }
    return best;
}

export interface FotosEsp32CameraServiceDeps {
    localDeviceId: string;
    localPubkeyHex: string;
    getNativeModule?: () => FotosEsp32CameraNativeModule | null;
}

/**
 * Direct LAN QuicVC ME32 ESP32 camera receiver service for `fotos.expo`.
 *
 * Mirrors `fotos.fire`'s `DirectEsp32CameraReceiver`: discovers ESP32-CAM
 * devices via Bonjour (`_one-refinio._udp`), connects natively over UDP QuicVC,
 * auto-negotiates `CAMERA_CONFIG` from live `CAPABILITIES`, steps down cleanly
 * under packet loss, and drives the zero-disk GPU `FotosEsp32CameraView`.
 */
export class FotosEsp32CameraService {
    private readonly listeners = new Set<(snapshot: FotosEsp32CameraSnapshot) => void>();
    private nativeCleanups: Array<() => void> = [];
    private snapshot: FotosEsp32CameraSnapshot = {...IDLE_ESP32_CAMERA_SNAPSHOT};
    private activeSessionId?: string;
    private activeEndpoint?: DirectEsp32CameraEndpoint;
    private activeDemand: DirectEsp32CameraDemand = {};
    private lastCapabilities?: DirectEsp32Capabilities;
    private lastAppliedConfig?: DirectEsp32CameraConfig;
    private manualConfigOverride = false;
    private adaptationStep = 0;

    constructor(private readonly deps: FotosEsp32CameraServiceDeps) {}

    private nativeModule(): FotosEsp32CameraNativeModule | null {
        return (this.deps.getNativeModule ?? getFotosEsp32CameraNativeModule)();
    }

    getSnapshot(): FotosEsp32CameraSnapshot {
        return this.snapshot;
    }

    subscribe(listener: (snapshot: FotosEsp32CameraSnapshot) => void): () => void {
        this.listeners.add(listener);
        listener(this.snapshot);
        return () => {
            this.listeners.delete(listener);
        };
    }

    async discover(timeoutMs = 2500): Promise<DirectEsp32CameraEndpoint[]> {
        const mod = this.nativeModule();
        if (!mod?.discoverEsp32Cameras) {
            return [];
        }
        const discovered = await mod.discoverEsp32Cameras(timeoutMs);
        if (!Array.isArray(discovered)) {
            return [];
        }
        return discovered
            .filter(cam => Boolean(cam?.address))
            .map(cam => ({
                deviceId: cam.deviceId,
                name: cam.name,
                address: cam.address,
                port: cam.port,
                deviceType: cam.deviceType,
                capabilities: cam.capabilities,
                online: true,
            }));
    }

    async openBestCamera(demand: DirectEsp32CameraDemand = {}): Promise<void> {
        await this.stop();
        const mod = this.nativeModule();
        if (!mod?.discoverEsp32Cameras || !mod.startEsp32CameraStream) {
            this.publish({
                ...IDLE_ESP32_CAMERA_SNAPSHOT,
                state: 'error',
                name: 'ESP32 Camera',
                error: 'Native LAN camera streaming is unavailable on this build.',
            });
            return;
        }

        const scanSessionId = `esp32-quicvc:scan:${Date.now()}`;
        this.activeSessionId = scanSessionId;
        this.publish({
            ...IDLE_ESP32_CAMERA_SNAPSHOT,
            sessionId: scanSessionId,
            state: 'scanning',
            name: 'Scanning LAN cameras…',
        });

        try {
            const discovered = await this.discover(2500);
            if (this.activeSessionId !== scanSessionId) {
                return;
            }
            if (discovered.length === 0) {
                this.activeSessionId = undefined;
                this.publish({
                    ...IDLE_ESP32_CAMERA_SNAPSHOT,
                    state: 'error',
                    name: 'ESP32 Camera',
                    error: 'No ESP32-CAM advertising _one-refinio._udp was found on this LAN.',
                });
                return;
            }
            await this.connectBest(discovered, demand);
        } catch (error) {
            if (this.activeSessionId !== scanSessionId) {
                return;
            }
            this.activeSessionId = undefined;
            this.publish({
                ...IDLE_ESP32_CAMERA_SNAPSHOT,
                state: 'error',
                name: 'ESP32 Camera',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    async connect(
        endpoint: DirectEsp32CameraEndpoint,
        demand: DirectEsp32CameraDemand = {},
    ): Promise<void> {
        if (!endpoint.address) {
            throw new Error('Direct ESP32 camera connection requires a LAN address');
        }
        const mod = this.nativeModule();
        if (!mod?.startEsp32CameraStream || !mod.stopEsp32CameraStream) {
            this.publish({
                ...IDLE_ESP32_CAMERA_SNAPSHOT,
                state: 'error',
                deviceId: endpoint.deviceId,
                name: endpoint.name || endpoint.deviceId,
                address: endpoint.address,
                port: endpoint.port ?? 49497,
                error: 'Native QuicVC camera receiver is unavailable on this build.',
            });
            throw new Error('FotosEsp32Camera native QuicVC camera receiver is unavailable');
        }

        await this.stop();

        const port = endpoint.port ?? 49497;
        const sessionId = `esp32-quicvc:${endpoint.deviceId}:${Date.now()}`;
        this.activeSessionId = sessionId;
        this.activeEndpoint = endpoint;
        this.activeDemand = demand;
        this.lastCapabilities = undefined;
        this.lastAppliedConfig = undefined;
        this.manualConfigOverride = false;
        this.adaptationStep = 0;

        this.nativeCleanups.push(
            mod.addListener('onEsp32CameraCapabilities', evt => this.handleCapabilities(mod, evt)).remove,
            mod.addListener('onEsp32CameraFrame', evt => this.handleFrame(evt)).remove,
            mod.addListener('onEsp32CameraState', evt => this.handleState(evt)).remove,
            mod.addListener('onEsp32CameraStats', evt => this.handleStats(mod, evt)).remove,
        );

        this.publish({
            state: 'connecting',
            sessionId,
            deviceId: endpoint.deviceId,
            name: endpoint.name || endpoint.deviceId,
            address: endpoint.address,
            port,
            sensor: endpoint.sensor,
            manualConfigOverride: false,
        });

        const ok = await mod.startEsp32CameraStream(
            endpoint.address,
            port,
            this.deps.localDeviceId,
            this.deps.localPubkeyHex,
        );
        if (!ok && this.activeSessionId === sessionId) {
            this.detachNative();
            this.publish({
                state: 'error',
                sessionId,
                deviceId: endpoint.deviceId,
                name: endpoint.name || endpoint.deviceId,
                address: endpoint.address,
                port,
                manualConfigOverride: false,
                error: `Could not connect to ESP32 camera at ${endpoint.address}:${port}`,
            });
        }
    }

    async connectBest(
        endpoints: readonly DirectEsp32CameraEndpoint[],
        demand: DirectEsp32CameraDemand = {},
    ): Promise<{endpoint: DirectEsp32CameraEndpoint; settings: DirectEsp32CameraConfig}> {
        const selected = selectBestDirectEsp32Camera(endpoints, demand);
        if (!selected) {
            throw new Error('No online ESP32 camera endpoint available for direct QuicVC connection');
        }
        await this.connect(selected.endpoint, demand);
        return {endpoint: selected.endpoint, settings: selected.settings};
    }

    async applyManualConfig(config: DirectEsp32CameraConfig | null): Promise<boolean> {
        const mod = this.nativeModule();
        if (!this.activeSessionId || !mod?.configureEsp32Camera) {
            return false;
        }
        if (config === null) {
            this.manualConfigOverride = false;
            this.adaptationStep = 0;
            const target = this.lastCapabilities
                ? negotiateDirectCameraSettings(this.lastCapabilities, this.activeDemand)
                : {frameSize: 'HD' as DirectEsp32FrameSizeId, fps: 12, jpegQuality: 14};
            this.lastAppliedConfig = target;
            this.publish({
                ...this.snapshot,
                activeConfig: target,
                manualConfigOverride: false,
            });
            return await mod.configureEsp32Camera(JSON.stringify(target));
        }
        this.manualConfigOverride = true;
        this.lastAppliedConfig = config;
        this.publish({
            ...this.snapshot,
            activeConfig: config,
            manualConfigOverride: true,
        });
        return await mod.configureEsp32Camera(JSON.stringify(config));
    }

    async stop(): Promise<void> {
        this.detachNative();
        this.activeSessionId = undefined;
        this.activeEndpoint = undefined;
        this.lastCapabilities = undefined;
        this.lastAppliedConfig = undefined;
        this.manualConfigOverride = false;
        this.adaptationStep = 0;
        const mod = this.nativeModule();
        if (mod?.stopEsp32CameraStream) {
            try {
                await mod.stopEsp32CameraStream();
            } catch {
                // Best-effort native socket teardown.
            }
        }
        this.publish({...IDLE_ESP32_CAMERA_SNAPSHOT});
    }

    async dispose(): Promise<void> {
        await this.stop();
        this.listeners.clear();
    }

    private handleCapabilities(
        mod: FotosEsp32CameraNativeModule,
        event: NativeEsp32CameraCapabilitiesEvent,
    ): void {
        if (!this.activeSessionId || !this.activeEndpoint) return;
        let caps: DirectEsp32Capabilities;
        try {
            caps = JSON.parse(event.json) as DirectEsp32Capabilities;
        } catch {
            return;
        }
        this.lastCapabilities = caps;
        const sensor = normalizeSensor(caps.sensor);
        const activeFrameSize = (caps.activeFrameSize ?? caps.camera?.currentFrameSize)?.toUpperCase() as
            | DirectEsp32FrameSizeId
            | undefined;
        const activeFps = caps.activeFps ?? caps.camera?.currentFps;
        const activeQuality = caps.activeJpegQuality ?? caps.camera?.currentQuality;

        if (this.manualConfigOverride || this.adaptationStep > 0) {
            this.publish({
                ...this.snapshot,
                sensor,
            });
            return;
        }

        const negotiated = negotiateDirectCameraSettings(caps, this.activeDemand);
        const matchesActive =
            activeFrameSize === negotiated.frameSize &&
            activeFps === negotiated.fps &&
            activeQuality === negotiated.jpegQuality;
        const matchesApplied =
            this.lastAppliedConfig?.frameSize === negotiated.frameSize &&
            this.lastAppliedConfig?.fps === negotiated.fps &&
            this.lastAppliedConfig?.jpegQuality === negotiated.jpegQuality;

        if (!matchesActive && !matchesApplied && mod.configureEsp32Camera) {
            this.lastAppliedConfig = negotiated;
            this.publish({
                ...this.snapshot,
                sensor,
                activeConfig: negotiated,
            });
            void mod.configureEsp32Camera(JSON.stringify(negotiated)).catch(() => {});
        } else {
            this.publish({
                ...this.snapshot,
                sensor,
                activeConfig: this.lastAppliedConfig ?? (
                    activeFrameSize && activeFps && activeQuality
                        ? {frameSize: activeFrameSize, fps: activeFps, jpegQuality: activeQuality}
                        : negotiated
                ),
            });
        }
    }

    private handleStats(
        mod: FotosEsp32CameraNativeModule,
        event: NativeEsp32CameraStatsEvent,
    ): void {
        if (!this.activeSessionId) return;
        this.publish({
            ...this.snapshot,
            completedFrames: event.completedFrames,
            incompleteFrames: event.incompleteFrames,
            frameLossRatio: event.frameLossRatio,
        });
        if (this.manualConfigOverride || !mod.configureEsp32Camera) return;
        if (event.incompleteFrames < 3 || event.frameLossRatio < 0.5) return;
        // Step down resolution (and fragment count per frame) over lossy multi-hop Wi-Fi
        // until frames complete cleanly. Always change frameSize on OV5640 so the sensor
        // resets its JPEG DMA pipeline cleanly.
        const ladder: readonly DirectEsp32CameraConfig[] = [
            {frameSize: 'VGA', fps: 10, jpegQuality: 18},
            {frameSize: 'QVGA', fps: 12, jpegQuality: 16},
            {frameSize: 'QQVGA', fps: 12, jpegQuality: 16},
        ];
        if (this.adaptationStep >= ladder.length) return;
        const next = ladder[this.adaptationStep++];
        this.lastAppliedConfig = next;
        this.publish({
            ...this.snapshot,
            activeConfig: next,
        });
        void mod.configureEsp32Camera(JSON.stringify(next)).catch(() => {});
    }

    private handleFrame(event: NativeEsp32CameraFrameEvent): void {
        if (!this.activeSessionId || !this.activeEndpoint || !event.uri) return;
        this.publish({
            ...this.snapshot,
            state: 'live',
            lastFrameBytes: event.bytes,
            lastFrameSequence: event.sequence,
            error: undefined,
        });
    }

    private handleState(event: NativeEsp32CameraStateEvent): void {
        if (!this.activeSessionId || !this.activeEndpoint) return;
        if (event.state === 'stopped') {
            this.detachNative();
            this.activeSessionId = undefined;
            this.activeEndpoint = undefined;
            this.publish({...IDLE_ESP32_CAMERA_SNAPSHOT});
            return;
        }
        if (event.state === 'error') {
            this.publish({
                ...this.snapshot,
                state: 'error',
                error: event.error || 'Direct ESP32 QuicVC camera stream failed',
            });
        }
    }

    private detachNative(): void {
        for (const remove of this.nativeCleanups) {
            try {
                remove();
            } catch {
                // Ignore cleanup errors.
            }
        }
        this.nativeCleanups = [];
    }

    private publish(next: FotosEsp32CameraSnapshot): void {
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener(next);
        }
    }
}
