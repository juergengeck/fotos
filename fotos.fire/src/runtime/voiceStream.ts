/**
 * Fire TV CHUM voice-streaming client (`FOTOS_VOICE_STREAM_SERVICE_ID`).
 *
 * Streams live 16 kHz mono PCM16 push-to-talk chunks from the Fire TV remote
 * (or USB mic) over an already-authenticated ONE CHUM lane to the connected
 * peer. The peer decides whether to live-transcribe, encode, or persist the
 * utterance — and can stream text or PCM16 audio replies back on the same
 * service ID.
 */
import type {StreamLane, StreamLeaseConnection} from './streamClient';

export const FOTOS_VOICE_STREAM_SERVICE_ID = 0x465653; // 'FVS'
export const VOICE_STREAM_REQUEST_TIMEOUT_MS = 5000;

export interface VoiceStartMessage {
  type: 'voice-start';
  streamId: string;
  codec: 'pcm16';
  sampleRate: number;
  channels: number;
  contextPhotoId?: string;
  contextCollectionId?: string;
}

export interface VoiceChunkMessage {
  type: 'voice-chunk';
  streamId: string;
  seq: number;
  pcmBase64: string;
  rms: number;
  peak: number;
}

export interface VoiceEndMessage {
  type: 'voice-end';
  streamId: string;
  totalChunks: number;
  durationMs: number;
  reason: string;
}

export type VoiceOutboundMessage = VoiceStartMessage | VoiceChunkMessage | VoiceEndMessage;

export interface VoiceReplyTextMessage {
  type: 'voice-reply-text';
  streamId: string;
  text: string;
  final?: boolean;
}

export interface VoiceReplyChunkMessage {
  type: 'voice-reply-chunk';
  streamId: string;
  seq: number;
  pcmBase64: string;
  sampleRate?: number;
}

export interface VoiceReplyEndMessage {
  type: 'voice-reply-end';
  streamId: string;
}

export interface VoiceStreamContext {
  photoId?: string;
  collectionId?: string;
}

export interface VoiceStreamClientDeps {
  listLanes: () => readonly StreamLane[];
  resolvePeerName?: (peerPersonId: string) => string | undefined;
  onReplyText?: (event: {peerPersonId: string; streamId: string; text: string; final: boolean}) => void;
  onReplyAudio?: (event: {peerPersonId: string; streamId: string; seq: number; pcmBase64: string; sampleRate: number}) => void;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export class VoiceStreamClient {
  private readonly boundLanes = new Map<number, StreamLeaseConnection>();
  private readonly activeStreams = new Map<string, {lane: StreamLane; peerLabel: string; queue: Promise<void>; chunksSent: number}>();
  private readonly timeoutMs: number;

  constructor(private readonly deps: VoiceStreamClientDeps) {
    this.timeoutMs = deps.timeoutMs ?? VOICE_STREAM_REQUEST_TIMEOUT_MS;
  }

  bindLane(lane: StreamLane): void {
    if (this.boundLanes.has(lane.connectionId)) return;
    lane.connection.addService(FOTOS_VOICE_STREAM_SERVICE_ID, async message => {
      if (!isRecord(message) || typeof message.type !== 'string') {
        return {ok: false, code: 'invalid-message'};
      }
      if (message.type === 'voice-reply-text' && typeof message.text === 'string') {
        this.deps.onReplyText?.({
          peerPersonId: lane.peerPersonId,
          streamId: typeof message.streamId === 'string' ? message.streamId : '',
          text: message.text,
          final: message.final !== false,
        });
        return {ok: true};
      }
      if (message.type === 'voice-reply-chunk' && typeof message.pcmBase64 === 'string') {
        this.deps.onReplyAudio?.({
          peerPersonId: lane.peerPersonId,
          streamId: typeof message.streamId === 'string' ? message.streamId : '',
          seq: typeof message.seq === 'number' ? message.seq : 0,
          pcmBase64: message.pcmBase64,
          sampleRate: typeof message.sampleRate === 'number' && message.sampleRate > 0 ? message.sampleRate : 16000,
        });
        return {ok: true};
      }
      if (message.type === 'voice-reply-end') {
        return {ok: true};
      }
      return {ok: false, code: 'unsupported'};
    });
    this.boundLanes.set(lane.connectionId, lane.connection);
  }

  unbindLane(connectionId: number): void {
    const conn = this.boundLanes.get(connectionId);
    if (!conn) return;
    this.boundLanes.delete(connectionId);
    conn.removeService(FOTOS_VOICE_STREAM_SERVICE_ID);
  }

  pickLane(): StreamLane | undefined {
    const lanes = [...this.deps.listLanes()]
      .filter(lane => Boolean(lane.connection.sendWithOptions))
      .sort((a, b) => (b.routePriority ?? 0) - (a.routePriority ?? 0) || a.connectionId - b.connectionId);
    return lanes[0];
  }

  private sendOnLane(lane: StreamLane, msg: VoiceOutboundMessage): Promise<void> {
    const send = lane.connection.sendWithOptions;
    if (!send) return Promise.resolve();
    return send.call(
      lane.connection,
      {responseMode: 'json', timeoutMs: this.timeoutMs},
      FOTOS_VOICE_STREAM_SERVICE_ID,
      msg,
    ).then(() => undefined).catch(() => undefined);
  }

  /**
   * Stream one PCM16 chunk for `streamId`. Automatically sends `voice-start`
   * on the first chunk for that utterance so ordering is preserved per stream.
   * Returns the target peer display name if a lane was available.
   */
  sendChunk(input: {
    streamId: string;
    seq: number;
    pcmBase64: string;
    sampleRate: number;
    channels: number;
    rms: number;
    peak: number;
    context?: VoiceStreamContext;
  }): {streamingToPeer?: string; sent: boolean} {
    let active = this.activeStreams.get(input.streamId);
    if (!active) {
      const lane = this.pickLane();
      if (!lane) return {sent: false};
      const peerLabel = this.deps.resolvePeerName?.(lane.peerPersonId) || lane.peerPersonId.slice(0, 8);
      const startMsg: VoiceStartMessage = {
        type: 'voice-start',
        streamId: input.streamId,
        codec: 'pcm16',
        sampleRate: input.sampleRate,
        channels: input.channels,
        ...(input.context?.photoId ? {contextPhotoId: input.context.photoId} : {}),
        ...(input.context?.collectionId ? {contextCollectionId: input.context.collectionId} : {}),
      };
      active = {
        lane,
        peerLabel,
        queue: this.sendOnLane(lane, startMsg),
        chunksSent: 0,
      };
      this.activeStreams.set(input.streamId, active);
    }

    const chunkMsg: VoiceChunkMessage = {
      type: 'voice-chunk',
      streamId: input.streamId,
      seq: input.seq,
      pcmBase64: input.pcmBase64,
      rms: input.rms,
      peak: input.peak,
    };
    active.chunksSent += 1;
    const lane = active.lane;
    active.queue = active.queue.then(() => this.sendOnLane(lane, chunkMsg));
    return {streamingToPeer: active.peerLabel, sent: true};
  }

  /** Flush pending chunks for `streamId` and send `voice-end`. */
  async endStream(input: {
    streamId: string;
    totalChunks: number;
    durationMs: number;
    reason: string;
  }): Promise<boolean> {
    const active = this.activeStreams.get(input.streamId);
    if (!active) return false;
    this.activeStreams.delete(input.streamId);
    const endMsg: VoiceEndMessage = {
      type: 'voice-end',
      streamId: input.streamId,
      totalChunks: input.totalChunks,
      durationMs: input.durationMs,
      reason: input.reason,
    };
    active.queue = active.queue.then(() => this.sendOnLane(active.lane, endMsg));
    await active.queue;
    return true;
  }

  dispose(): void {
    this.activeStreams.clear();
    for (const id of [...this.boundLanes.keys()]) {
      this.unbindLane(id);
    }
  }
}
