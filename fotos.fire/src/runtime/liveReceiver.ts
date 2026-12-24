import {
  liveMediaHasVideo,
  type LiveMediaDescriptor,
  type LiveStreamTable,
} from '@vger/vger.core/plans/LiveStreamContract.js';
import {
  LiveStreamPlan,
  type LiveConnection,
  type LiveConnectionOptions,
  type LiveSignaling,
} from '@vger/vger.core/plans/LiveStreamPlan.js';
import {
  NativeLiveConnection,
  type NativeWebRtcRuntime,
} from '@vger/vger.core/services/NativeLiveConnection.js';
import type {FireTvLiveCastState} from '../ui/types';

export type FireTvLiveCastSchema = 'video/camera' | 'video/screen' | 'media/av';

export interface FireTvLiveReceiverDeps {
  localInstanceId: string;
  /** Lazily resolves the native WebRTC runtime only when an offer is accepted. */
  loadWebRtcRuntime: () => Promise<NativeWebRtcRuntime>;
  resolvePeerName?: (peerInstanceId: string) => string;
  resolvePeerPersonId?: (peerInstanceId: string) => string | undefined;
  newId?: () => string;
  iceGatherTimeoutMs?: number;
}

/**
 * Validates that an incoming live cast offer is strictly `recvonly` for Fire TV
 * (remote sends video or audio+video; TV never captures camera or microphone).
 */
export function validateFireTvCastTable(table: LiveStreamTable): void {
  const media = table.streams.filter((stream): stream is LiveMediaDescriptor => stream.kind === 'media');
  if (media.length === 0 || !media.some(stream => liveMediaHasVideo(stream.schema))) {
    throw new Error('Fire TV live receiver only accepts video or audio+video cast streams');
  }
  if (media.some(stream => stream.direction !== 'send')) {
    throw new Error('Fire TV live receiver is strictly receive-only');
  }
}

function primaryVideoSchema(table?: LiveStreamTable): FireTvLiveCastSchema {
  const video = table?.streams.find(
    (stream): stream is LiveMediaDescriptor => stream.kind === 'media' && liveMediaHasVideo(stream.schema),
  );
  if (video && (video.schema === 'video/camera' || video.schema === 'video/screen' || video.schema === 'media/av')) {
    return video.schema;
  }
  return 'video/camera';
}

function defaultUuid(): string {
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

/**
 * Receiver-side live WebRTC controller for Fire TV.
 *
 * Wraps `LiveStreamPlan` and defers native `react-native-webrtc` initialization
 * until the user accepts an incoming cast offer, keeping Fire TV cold-start fast.
 */
export class FireTvLiveReceiver {
  private readonly listeners = new Set<(state: FireTvLiveCastState | undefined) => void>();
  private readonly feedListeners = new Set<(feeds: FireTvLiveCastState[]) => void>();
  private readonly streamUrls = new Map<string, string>();
  private readonly readySessions = new Set<string>();
  private runtimePromise?: Promise<NativeWebRtcRuntime>;
  private cachedRuntime?: NativeWebRtcRuntime;
  private state: FireTvLiveCastState | undefined;
  private feeds: FireTvLiveCastState[] = [];
  readonly plan: LiveStreamPlan;

  constructor(
    signaling: LiveSignaling,
    private readonly deps: FireTvLiveReceiverDeps,
  ) {
    this.plan = new LiveStreamPlan(
      deps.localInstanceId,
      signaling,
      options => this.createConnection(options),
      deps.newId ?? defaultUuid,
      () => this.recomputeState(),
      validateFireTvCastTable,
      {
        ready: session => {
          this.readySessions.add(session.id);
          this.recomputeState();
        },
        closed: session => {
          this.streamUrls.delete(session.id);
          this.readySessions.delete(session.id);
          this.recomputeState();
        },
      },
    );
  }

  getState(): FireTvLiveCastState | undefined {
    return this.state;
  }

  getFeeds(): FireTvLiveCastState[] {
    return this.feeds;
  }

  subscribe(listener: (state: FireTvLiveCastState | undefined) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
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

  async stopSession(sessionId: string): Promise<void> {
    this.streamUrls.delete(sessionId);
    this.readySessions.delete(sessionId);
    try {
      await this.plan.close({id: sessionId});
    } catch {
      // Best effort teardown.
    }
    this.recomputeState();
  }

  /** Pre-warm native react-native-webrtc before a peer's offer arrives (e.g. on Watch Live). */
  prewarmRuntime(): void {
    void this.ensureRuntime().catch(() => {});
  }

  async accept(sessionId: string): Promise<void> {
    const t0 = Date.now();
    await this.ensureRuntime();
    const tRuntime = Date.now();
    await this.plan.accept({id: sessionId});
    console.log(`[FireTvLiveReceiver][perf] accept ${sessionId.slice(0, 8)}: runtime=${tRuntime - t0}ms total=${Date.now() - t0}ms`);
    this.recomputeState();
  }

  async reject(sessionId: string): Promise<void> {
    this.streamUrls.delete(sessionId);
    this.readySessions.delete(sessionId);
    await this.plan.close({id: sessionId});
    this.recomputeState();
  }

  async stopActive(): Promise<void> {
    const active = this.plan.list().filter(
      session => session.phase === 'offered' || session.phase === 'preparing' || session.phase === 'accepted',
    );
    for (const session of active) {
      this.streamUrls.delete(session.id);
      this.readySessions.delete(session.id);
      try {
        await this.plan.close({id: session.id});
      } catch {
        // Best effort teardown.
      }
    }
    this.recomputeState();
  }

  async dispose(): Promise<void> {
    this.streamUrls.clear();
    this.readySessions.clear();
    await this.plan.stop();
    this.publishFeeds([]);
    this.listeners.clear();
    this.feedListeners.clear();
  }

  private async ensureRuntime(): Promise<NativeWebRtcRuntime> {
    if (this.cachedRuntime) return this.cachedRuntime;
    this.runtimePromise ??= this.deps.loadWebRtcRuntime().then(runtime => {
      this.cachedRuntime = runtime;
      return runtime;
    }).catch(error => {
      this.runtimePromise = undefined;
      throw error;
    });
    return await this.runtimePromise;
  }

  private createConnection(options: LiveConnectionOptions): LiveConnection {
    if (!this.cachedRuntime) {
      throw new Error('Native WebRTC runtime must be loaded before answering a live cast');
    }
    const createdAt = Date.now();
    let loggedStreamUrl = false;
    return new NativeLiveConnection({
      options,
      localInstanceId: this.deps.localInstanceId,
      runtime: this.cachedRuntime,
      iceGatherTimeoutMs: this.deps.iceGatherTimeoutMs,
      events: {
        onRemoteStream: (_stream, streamUrl) => {
          if (streamUrl) {
            if (!loggedStreamUrl) {
              loggedStreamUrl = true;
              console.log(`[FireTvLiveReceiver][perf] streamUrl ready ${options.id.slice(0, 8)} in ${Date.now() - createdAt}ms`);
            }
            this.streamUrls.set(options.id, streamUrl);
            this.recomputeState();
          }
        },
        onStateChange: (connState, error) => {
          if (connState === 'live') {
            this.readySessions.add(options.id);
          } else if (connState === 'closed' || connState === 'failed') {
            this.streamUrls.delete(options.id);
            this.readySessions.delete(options.id);
          }
          if (error) {
            console.warn('[FireTvLiveReceiver] WebRTC state error:', error);
          }
          this.recomputeState();
        },
      },
    });
  }

  private recomputeState(): void {
    const sessions = this.plan.list().filter(
      session => session.phase === 'accepted' || session.phase === 'preparing' || session.phase === 'offered',
    );
    const ordered = [
      ...sessions.filter(s => s.phase === 'accepted'),
      ...sessions.filter(s => s.phase === 'preparing'),
      ...sessions.filter(s => s.phase === 'offered'),
    ];
    const nextFeeds: FireTvLiveCastState[] = ordered.map(active => {
      const streamUrl = this.streamUrls.get(active.id);
      const isLive = active.phase === 'accepted' && (Boolean(streamUrl) || this.readySessions.has(active.id));
      const phase: FireTvLiveCastState['phase'] = active.phase === 'offered'
        ? 'offered'
        : isLive
          ? 'live'
          : 'connecting';
      const videoDesc = active.streamTable?.streams.find(
        (s): s is LiveMediaDescriptor => s.kind === 'media' && liveMediaHasVideo(s.schema),
      );
      const resolution =
        videoDesc?.video?.maxWidth && videoDesc?.video?.maxHeight
          ? `${videoDesc.video.maxWidth}×${videoDesc.video.maxHeight}`
          : undefined;
      const peerPersonId = this.deps.resolvePeerPersonId?.(active.peerInstanceId);
      const streamId = videoDesc?.streamId && videoDesc.streamId !== 'cast' ? videoDesc.streamId : undefined;
      return {
        sessionId: active.id,
        ...(streamId ? {streamId} : {}),
        ...(peerPersonId ? {peerPersonId} : {}),
        peerInstanceId: active.peerInstanceId,
        peerName: this.deps.resolvePeerName?.(active.peerInstanceId) || 'Fotos device',
        phase,
        schema: primaryVideoSchema(active.streamTable),
        transportKind: 'webrtc-live-cast',
        ...(resolution ? {resolution} : {}),
        ...(videoDesc?.video?.maxFrameRate ? {fps: videoDesc.video.maxFrameRate} : {}),
        ...(streamUrl ? {streamUrl} : {}),
      };
    });
    this.publishFeeds(nextFeeds);
  }

  private publishFeeds(nextFeeds: FireTvLiveCastState[]): void {
    const same =
      nextFeeds.length === this.feeds.length &&
      nextFeeds.every((item, idx) => {
        const prev = this.feeds[idx];
        return (
          prev?.sessionId === item.sessionId &&
          prev?.phase === item.phase &&
          prev?.streamUrl === item.streamUrl &&
          prev?.peerName === item.peerName &&
          prev?.resolution === item.resolution &&
          prev?.fps === item.fps &&
          prev?.error === item.error
        );
      });
    if (same) return;
    this.feeds = nextFeeds;
    this.state = nextFeeds[0];
    for (const listener of this.feedListeners) {
      listener(this.feeds);
    }
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
