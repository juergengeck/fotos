import type {FireTvLiveCastState} from '../ui/types';
import type {
  FotosFireHardwareNativeModule,
  NativeEsp32CameraCapabilitiesEvent,
  NativeEsp32CameraFrameEvent,
  NativeEsp32CameraStateEvent,
  NativeEsp32CameraStatsEvent,
} from './hardware';

export type DirectEsp32SensorKind = 'OV5640' | 'OV3660' | 'OV2640' | 'unknown';
export type DirectEsp32FrameSizeId = 'QQVGA' | 'QVGA' | 'VGA' | 'SVGA' | 'HD' | 'FHD';

export interface DirectEsp32CameraEndpoint {
  deviceId: string;
  name?: string;
  address: string;
  port?: number;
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
 * Demand/Supply negotiation for Path B (Direct LAN QuicVC ME32 MJPEG to Fire TV).
 * Selects the highest-scoring 16:9-friendly resolution, FPS, and JPEG quality that
 * fits the ESP32 sensor, PSRAM scratch buffer, and live Wi-Fi RSSI budget.
 */
export function negotiateFireTvDirectCameraSettings(
  caps: DirectEsp32Capabilities,
  demand: DirectEsp32CameraDemand = {},
  measuredFrameLossRatio = 0,
): DirectEsp32CameraConfig {
  const sensor = normalizeSensor(caps.sensor);
  const psramBytes = caps.psramBytes ?? 0;
  const maxPayloadBytes = caps.maxPayloadBytes ?? caps.maxChunkBytes ?? (psramBytes >= 2 * 1024 * 1024 ? 256 * 1024 : 48 * 1024);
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
 * Automatically selects the best direct-LAN ESP32 camera for Fire TV Demand.
 * Rejects offline or addressless endpoints fail-closed.
 */
export function selectBestDirectEsp32Camera(
  endpoints: readonly DirectEsp32CameraEndpoint[],
  demand: DirectEsp32CameraDemand = {},
): {endpoint: DirectEsp32CameraEndpoint; settings: DirectEsp32CameraConfig; score: number} | undefined {
  let best: {endpoint: DirectEsp32CameraEndpoint; settings: DirectEsp32CameraConfig; score: number} | undefined;
  for (const ep of endpoints) {
    if (ep.online === false || !ep.address) continue;
    const settings = negotiateFireTvDirectCameraSettings(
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

export interface DirectEsp32CameraReceiverDeps {
  localDeviceId: string;
  localPubkeyHex: string;
  getHardware: () => FotosFireHardwareNativeModule | null;
}

interface DirectFeedSession {
  feedId: string;
  sessionId: string;
  endpoint: DirectEsp32CameraEndpoint;
  demand: DirectEsp32CameraDemand;
  lastCapabilities?: DirectEsp32Capabilities;
  lastAppliedConfig?: DirectEsp32CameraConfig;
  adaptationStep: number;
  state: FireTvLiveCastState;
}

/**
 * Path B receiver controller inside `fotos.fire`: connects directly to one or more
 * ESP32-CAM devices over LAN QuicVC `ME32` via `FotosFireHardware`, auto-negotiates
 * `CAMERA_CONFIG` from live `CAPABILITIES`, and publishes multi-feed
 * `FireTvLiveCastState[]` entries to `LiveCastView`.
 */
export class DirectEsp32CameraReceiver {
  private readonly listeners = new Set<(state: FireTvLiveCastState | undefined) => void>();
  private readonly feedListeners = new Set<(feeds: FireTvLiveCastState[]) => void>();
  private readonly sessions = new Map<string, DirectFeedSession>();
  private hwCleanups: Array<() => void> = [];
  private feeds: FireTvLiveCastState[] = [];

  constructor(private readonly deps: DirectEsp32CameraReceiverDeps) {}

  getState(): FireTvLiveCastState | undefined {
    return this.feeds[0];
  }

  getFeeds(): FireTvLiveCastState[] {
    return this.feeds;
  }

  subscribe(listener: (state: FireTvLiveCastState | undefined) => void): () => void {
    this.listeners.add(listener);
    listener(this.feeds[0]);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeFeeds(listener: (feeds: FireTvLiveCastState[]) => void): () => void {
    this.feedListeners.add(listener);
    listener(this.feeds);
    return () => {
      this.feedListeners.delete(listener);
    };
  }

  /**
   * Connect to a single direct camera (replacing any previous direct feeds).
   */
  async connect(
    endpoint: DirectEsp32CameraEndpoint,
    demand: DirectEsp32CameraDemand = {},
  ): Promise<void> {
    await this.stop();
    await this.connectFeed(endpoint, demand);
  }

  /**
   * Add or reconnect one direct camera feed keyed by `endpoint.deviceId` without
   * interrupting other active feeds in the multi-feed wall.
   */
  async connectFeed(
    endpoint: DirectEsp32CameraEndpoint,
    demand: DirectEsp32CameraDemand = {},
  ): Promise<void> {
    if (!endpoint.address) {
      throw new Error('Direct ESP32 camera connection requires a LAN address');
    }
    const hw = this.deps.getHardware();
    if (!hw || (!hw.startEsp32CameraFeed && !hw.startEsp32CameraStream)) {
      throw new Error('FotosFireHardware native QuicVC camera receiver is unavailable');
    }

    const feedId = endpoint.deviceId || 'default';
    if (this.sessions.has(feedId)) {
      await this.stopFeed(feedId);
    }

    this.ensureHardwareListeners(hw);

    const port = endpoint.port ?? 49497;
    const sessionId = `esp32-quicvc:${feedId}:${Date.now()}`;
    const initialState: FireTvLiveCastState = {
      sessionId,
      feedId,
      peerInstanceId: endpoint.deviceId,
      peerName: endpoint.name || endpoint.deviceId,
      phase: 'connecting',
      schema: 'video/camera',
      transportKind: 'direct-quicvc',
    };
    const session: DirectFeedSession = {
      feedId,
      sessionId,
      endpoint,
      demand,
      adaptationStep: 0,
      state: initialState,
    };
    this.sessions.set(feedId, session);
    this.emitFeeds();

    const ok = hw.startEsp32CameraFeed
      ? await hw.startEsp32CameraFeed(
          feedId,
          endpoint.address,
          port,
          this.deps.localDeviceId,
          this.deps.localPubkeyHex,
        )
      : await hw.startEsp32CameraStream!(
          endpoint.address,
          port,
          this.deps.localDeviceId,
          this.deps.localPubkeyHex,
        );

    if (!ok) {
      session.state = {
        ...session.state,
        phase: 'error',
        error: `Could not connect to ESP32 camera at ${endpoint.address}:${port}`,
      };
      this.emitFeeds();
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
    await this.connectFeed(selected.endpoint, demand);
    return {endpoint: selected.endpoint, settings: selected.settings};
  }

  /**
   * Connect all online discovered LAN cameras concurrently into the multi-feed wall.
   */
  async connectAll(
    endpoints: readonly DirectEsp32CameraEndpoint[],
    demand: DirectEsp32CameraDemand = {},
  ): Promise<DirectEsp32CameraEndpoint[]> {
    const online = endpoints.filter(ep => ep.online !== false && Boolean(ep.address));
    const gridDemand: DirectEsp32CameraDemand =
      online.length > 1
        ? {targetWidth: 640, targetHeight: 480, preferredFps: 12, ...demand}
        : demand;
    for (const ep of online) {
      await this.connectFeed(ep, gridDemand);
    }
    return online;
  }

  async stopFeed(feedIdOrSessionId: string): Promise<boolean> {
    let targetKey: string | undefined;
    if (this.sessions.has(feedIdOrSessionId)) {
      targetKey = feedIdOrSessionId;
    } else {
      for (const [k, s] of this.sessions) {
        if (s.sessionId === feedIdOrSessionId) {
          targetKey = k;
          break;
        }
      }
    }
    if (!targetKey) return false;
    this.sessions.delete(targetKey);
    const hw = this.deps.getHardware();
    if (hw?.stopEsp32CameraFeed) {
      try {
        await hw.stopEsp32CameraFeed(targetKey);
      } catch {
        // Best-effort native socket teardown.
      }
    } else if (this.sessions.size === 0 && hw?.stopEsp32CameraStream) {
      try {
        await hw.stopEsp32CameraStream();
      } catch {
        // Best-effort native socket teardown.
      }
    }
    if (this.sessions.size === 0) {
      this.detachHardware();
    }
    this.emitFeeds();
    return true;
  }

  async stop(): Promise<void> {
    this.detachHardware();
    this.sessions.clear();
    const hw = this.deps.getHardware();
    if (hw?.stopEsp32CameraStream) {
      try {
        await hw.stopEsp32CameraStream();
      } catch {
        // Best-effort native socket teardown.
      }
    }
    this.emitFeeds();
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.listeners.clear();
    this.feedListeners.clear();
  }

  private ensureHardwareListeners(hw: FotosFireHardwareNativeModule): void {
    if (this.hwCleanups.length > 0) return;
    this.hwCleanups.push(
      hw.addListener('onEsp32CameraCapabilities', evt => this.handleCapabilities(hw, evt)).remove,
      hw.addListener('onEsp32CameraFrame', evt => this.handleFrame(evt)).remove,
      hw.addListener('onEsp32CameraState', evt => this.handleState(evt)).remove,
      hw.addListener('onEsp32CameraStats', evt => this.handleStats(hw, evt)).remove,
    );
  }

  private resolveSession(feedId?: string): DirectFeedSession | undefined {
    if (feedId && this.sessions.has(feedId)) {
      return this.sessions.get(feedId);
    }
    // Single-feed / legacy fallback when native event omits feedId
    if (this.sessions.size === 1) {
      return this.sessions.values().next().value;
    }
    return undefined;
  }

  private sendConfig(hw: FotosFireHardwareNativeModule, feedId: string, cfg: DirectEsp32CameraConfig): void {
    const json = JSON.stringify(cfg);
    if (hw.configureEsp32CameraFeed) {
      void hw.configureEsp32CameraFeed(feedId, json).catch(() => {});
    } else if (hw.configureEsp32Camera) {
      void hw.configureEsp32Camera(json).catch(() => {});
    }
  }

  private handleCapabilities(
    hw: FotosFireHardwareNativeModule,
    event: NativeEsp32CameraCapabilitiesEvent,
  ): void {
    const session = this.resolveSession(event.feedId);
    if (!session) return;
    let caps: DirectEsp32Capabilities;
    try {
      caps = JSON.parse(event.json) as DirectEsp32Capabilities;
    } catch {
      return;
    }
    session.lastCapabilities = caps;
    const activeFrameSize = caps.activeFrameSize ?? caps.camera?.currentFrameSize;
    const activeFps = caps.activeFps ?? caps.camera?.currentFps;
    const activeQuality = caps.activeJpegQuality ?? caps.camera?.currentQuality;
    const activeMode = MODE_PROFILES.find(m => m.frameSize === activeFrameSize?.toUpperCase());
    if (activeMode || activeFps) {
      session.state = {
        ...session.state,
        ...(activeMode ? {resolution: `${activeMode.width}×${activeMode.height}`} : {}),
        ...(typeof activeFps === 'number' ? {fps: activeFps} : {}),
      };
      this.emitFeeds();
    }
    if (session.adaptationStep > 0) return;
    const negotiated = negotiateFireTvDirectCameraSettings(caps, session.demand);
    const matchesActive =
      activeFrameSize?.toUpperCase() === negotiated.frameSize &&
      activeFps === negotiated.fps &&
      activeQuality === negotiated.jpegQuality;
    const matchesApplied =
      session.lastAppliedConfig?.frameSize === negotiated.frameSize &&
      session.lastAppliedConfig?.fps === negotiated.fps &&
      session.lastAppliedConfig?.jpegQuality === negotiated.jpegQuality;
    if (!matchesActive && !matchesApplied && (hw.configureEsp32CameraFeed || hw.configureEsp32Camera)) {
      session.lastAppliedConfig = negotiated;
      this.sendConfig(hw, session.feedId, negotiated);
    }
  }

  private handleStats(
    hw: FotosFireHardwareNativeModule,
    event: NativeEsp32CameraStatsEvent,
  ): void {
    const session = this.resolveSession(event.feedId);
    if (!session || (!hw.configureEsp32CameraFeed && !hw.configureEsp32Camera)) return;
    if (event.incompleteFrames < 3 || event.frameLossRatio < 0.5) return;
    const ladder: readonly DirectEsp32CameraConfig[] = [
      {frameSize: 'VGA', fps: 10, jpegQuality: 18},
      {frameSize: 'QVGA', fps: 12, jpegQuality: 16},
      {frameSize: 'QQVGA', fps: 12, jpegQuality: 16},
    ];
    if (session.adaptationStep >= ladder.length) return;
    const next = ladder[session.adaptationStep++];
    session.lastAppliedConfig = next;
    this.sendConfig(hw, session.feedId, next);
  }

  private handleFrame(event: NativeEsp32CameraFrameEvent): void {
    const session = this.resolveSession(event.feedId);
    if (!session || !event.uri) return;
    session.state = {
      ...session.state,
      phase: 'live',
      frameUri: event.uri,
    };
    this.emitFeeds();
  }

  private handleState(event: NativeEsp32CameraStateEvent): void {
    const session = this.resolveSession(event.feedId);
    if (!session) return;
    if (event.state === 'stopped') {
      this.sessions.delete(session.feedId);
      if (this.sessions.size === 0) {
        this.detachHardware();
      }
      this.emitFeeds();
      return;
    }
    if (event.state === 'error') {
      session.state = {
        ...session.state,
        phase: 'error',
        error: event.error || 'Direct ESP32 QuicVC camera stream failed',
      };
      this.emitFeeds();
    }
  }

  private detachHardware(): void {
    for (const remove of this.hwCleanups) {
      try {
        remove();
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.hwCleanups = [];
  }

  private emitFeeds(): void {
    const nextFeeds = [...this.sessions.values()].map(s => s.state);
    const same =
      nextFeeds.length === this.feeds.length &&
      nextFeeds.every((item, idx) => {
        const prev = this.feeds[idx];
        return (
          prev?.sessionId === item.sessionId &&
          prev?.feedId === item.feedId &&
          prev?.phase === item.phase &&
          prev?.frameUri === item.frameUri &&
          prev?.peerName === item.peerName &&
          prev?.resolution === item.resolution &&
          prev?.fps === item.fps &&
          prev?.error === item.error
        );
      });
    if (same) return;
    this.feeds = nextFeeds;
    for (const listener of this.feedListeners) {
      listener(this.feeds);
    }
    for (const listener of this.listeners) {
      listener(this.feeds[0]);
    }
  }
}
