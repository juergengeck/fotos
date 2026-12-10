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
  private readonly streamUrls = new Map<string, string>();
  private readonly readySessions = new Set<string>();
  private runtimePromise?: Promise<NativeWebRtcRuntime>;
  private cachedRuntime?: NativeWebRtcRuntime;
  private state: FireTvLiveCastState | undefined;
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

  subscribe(listener: (state: FireTvLiveCastState | undefined) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async accept(sessionId: string): Promise<void> {
    await this.ensureRuntime();
    await this.plan.accept({id: sessionId});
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
    this.publish(undefined);
    this.listeners.clear();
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
    return new NativeLiveConnection({
      options,
      localInstanceId: this.deps.localInstanceId,
      runtime: this.cachedRuntime,
      iceGatherTimeoutMs: this.deps.iceGatherTimeoutMs,
      events: {
        onRemoteStream: (_stream, streamUrl) => {
          if (streamUrl) {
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
    const sessions = this.plan.list();
    const active = sessions.find(session => session.phase === 'accepted')
      ?? sessions.find(session => session.phase === 'preparing')
      ?? sessions.find(session => session.phase === 'offered');
    if (!active) {
      this.publish(undefined);
      return;
    }
    const streamUrl = this.streamUrls.get(active.id);
    const isLive = active.phase === 'accepted' && (Boolean(streamUrl) || this.readySessions.has(active.id));
    const phase: FireTvLiveCastState['phase'] = active.phase === 'offered'
      ? 'offered'
      : isLive
        ? 'live'
        : 'connecting';
    this.publish({
      sessionId: active.id,
      peerInstanceId: active.peerInstanceId,
      peerName: this.deps.resolvePeerName?.(active.peerInstanceId) || 'Fotos device',
      phase,
      schema: primaryVideoSchema(active.streamTable),
      ...(streamUrl ? {streamUrl} : {}),
    });
  }

  private publish(next: FireTvLiveCastState | undefined): void {
    const prev = this.state;
    if (
      prev?.sessionId === next?.sessionId
      && prev?.phase === next?.phase
      && prev?.streamUrl === next?.streamUrl
      && prev?.peerName === next?.peerName
      && prev?.error === next?.error
    ) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
