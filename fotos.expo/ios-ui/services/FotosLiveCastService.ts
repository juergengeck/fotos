import type {LiveMediaDescriptor, LiveStreamTable} from '@vger/vger.core/plans/LiveStreamContract.js';
import {
    LiveStreamPlan,
    type LiveConnection,
    type LiveConnectionOptions,
    type LiveSignaling,
} from '@vger/vger.core/plans/LiveStreamPlan.js';
import {
    NativeLiveConnection,
    type NativeMediaStream,
    type NativeWebRtcRuntime,
} from '@vger/vger.core/services/NativeLiveConnection.js';

export type FotosLiveCastFacingMode = 'environment' | 'user';

export interface FotosLiveCastSnapshot {
    state: 'idle' | 'offering' | 'connecting' | 'live' | 'error';
    sessionId?: string;
    peerPersonId?: string;
    peerInstanceId?: string;
    peerName?: string;
    localStreamUrl?: string;
    audioEnabled: boolean;
    muted: boolean;
    facingMode: FotosLiveCastFacingMode;
    error?: string;
}

export interface StartLiveCastRequest {
    peerPersonId: string;
    peerInstanceId?: string;
    peerName: string;
    audio?: boolean;
    facingMode?: FotosLiveCastFacingMode;
}

export interface FotosLiveCastDeps {
    localInstanceId: string;
    /** Resolve an active CHUM remoteInstanceId for a paired peer personId. */
    resolvePeerInstanceId: (peerPersonId: string, preferredInstanceId?: string) => string | undefined;
    /** Lazy-load native WebRTC runtime (e.g. react-native-webrtc). */
    loadWebRtcRuntime: () => Promise<NativeWebRtcRuntime>;
    /** Acquire local camera/microphone MediaStream. */
    acquireLocalStream: (options: {audio: boolean; facingMode: FotosLiveCastFacingMode}) => Promise<NativeMediaStream>;
    newId?: () => string;
    iceGatherTimeoutMs?: number;
}

const IDLE_SNAPSHOT: FotosLiveCastSnapshot = {
    state: 'idle',
    audioEnabled: true,
    muted: false,
    facingMode: 'environment',
};

function defaultUuid(): string {
    const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

/**
 * Sender-side live WebRTC casting service for `fotos.expo`.
 *
 * Offers a `media/av` or `video/camera` stream over an existing authenticated
 * CHUM lane (`LiveStreamSignaling`) to a paired Fire TV and manages local
 * camera preview, mute, camera flip, and clean teardown.
 */
export class FotosLiveCastService {
    private readonly listeners = new Set<(snapshot: FotosLiveCastSnapshot) => void>();
    private readonly connections = new Map<string, NativeLiveConnection>();
    private snapshot: FotosLiveCastSnapshot = {...IDLE_SNAPSHOT};
    private cachedRuntime?: NativeWebRtcRuntime;
    private runtimePromise?: Promise<NativeWebRtcRuntime>;
    private pendingCaptureOptions: {audio: boolean; facingMode: FotosLiveCastFacingMode} = {
        audio: true,
        facingMode: 'environment',
    };
    readonly plan: LiveStreamPlan;

    constructor(
        signaling: LiveSignaling,
        private readonly deps: FotosLiveCastDeps,
    ) {
        this.plan = new LiveStreamPlan(
            deps.localInstanceId,
            signaling,
            options => this.createConnection(options),
            deps.newId ?? defaultUuid,
            () => this.syncFromPlan(),
            undefined,
            {
                ready: session => {
                    if (this.snapshot.sessionId === session.id) {
                        this.publish({...this.snapshot, state: 'live', error: undefined});
                    }
                },
                closed: (session, error) => {
                    this.connections.delete(session.id);
                    if (this.snapshot.sessionId === session.id) {
                        if (error) {
                            this.publish({
                                ...IDLE_SNAPSHOT,
                                state: 'error',
                                peerPersonId: this.snapshot.peerPersonId,
                                peerName: this.snapshot.peerName,
                                error,
                            });
                        } else {
                            this.publish({...IDLE_SNAPSHOT});
                        }
                    }
                },
            },
        );
    }

    getSnapshot(): FotosLiveCastSnapshot {
        return this.snapshot;
    }

    subscribe(listener: (snapshot: FotosLiveCastSnapshot) => void): () => void {
        this.listeners.add(listener);
        listener(this.snapshot);
        return () => {
            this.listeners.delete(listener);
        };
    }

    async startCast(request: StartLiveCastRequest): Promise<string> {
        await this.stopCast();
        const audio = request.audio ?? true;
        const facingMode = request.facingMode ?? 'environment';
        const peerInstanceId = this.deps.resolvePeerInstanceId(request.peerPersonId, request.peerInstanceId);
        if (!peerInstanceId) {
            const error = `${request.peerName} is not currently connected. Open Fotos on your Fire TV and try again.`;
            this.publish({
                ...IDLE_SNAPSHOT,
                state: 'error',
                peerPersonId: request.peerPersonId,
                peerName: request.peerName,
                audioEnabled: audio,
                facingMode,
                error,
            });
            throw new Error(error);
        }

        this.pendingCaptureOptions = {audio, facingMode};
        this.publish({
            state: 'offering',
            peerPersonId: request.peerPersonId,
            peerInstanceId,
            peerName: request.peerName,
            audioEnabled: audio,
            muted: false,
            facingMode,
        });

        try {
            await this.ensureRuntime();
            const streamTable: LiveStreamTable = {
                version: 1,
                streams: [{
                    streamId: 'live-cast',
                    kind: 'media',
                    schema: audio ? 'media/av' : 'video/camera',
                    direction: 'send',
                    delivery: 'ordered',
                    admission: 'consent',
                    video: {
                        maxWidth: 1920,
                        maxHeight: 1080,
                        maxFrameRate: 30,
                        maxBitrateKbps: 6000,
                    },
                }],
            };
            const {id} = await this.plan.start({peerInstanceId, streamTable});
            this.publish({
                ...this.snapshot,
                sessionId: id,
                state: this.snapshot.state === 'live' ? 'live' : 'offering',
                error: undefined,
            });
            return id;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.publish({
                ...IDLE_SNAPSHOT,
                state: 'error',
                peerPersonId: request.peerPersonId,
                peerInstanceId,
                peerName: request.peerName,
                audioEnabled: audio,
                facingMode,
                error: message,
            });
            throw error;
        }
    }

    async toggleMute(): Promise<boolean> {
        const sessionId = this.snapshot.sessionId;
        if (!sessionId || !this.snapshot.audioEnabled) return this.snapshot.muted;
        const nextMuted = !this.snapshot.muted;
        const conn = this.connections.get(sessionId);
        if (this.snapshot.state === 'live' || this.snapshot.state === 'connecting') {
            try {
                await this.plan.setMicrophone({id: sessionId, active: !nextMuted});
            } catch {
                await conn?.setMicrophone(!nextMuted);
            }
        } else {
            await conn?.setMicrophone(!nextMuted);
        }
        this.publish({...this.snapshot, muted: nextMuted});
        return nextMuted;
    }

    switchCamera(): FotosLiveCastFacingMode {
        const sessionId = this.snapshot.sessionId;
        const conn = sessionId ? this.connections.get(sessionId) : undefined;
        if (conn?.switchCamera()) {
            const nextFacing: FotosLiveCastFacingMode = this.snapshot.facingMode === 'environment' ? 'user' : 'environment';
            this.publish({...this.snapshot, facingMode: nextFacing});
            return nextFacing;
        }
        return this.snapshot.facingMode;
    }

    async stopCast(): Promise<void> {
        const active = this.plan.list().filter(
            session => session.phase === 'offered' || session.phase === 'preparing' || session.phase === 'accepted',
        );
        for (const session of active) {
            try {
                await this.plan.close({id: session.id});
            } catch {
                // Best effort teardown.
            }
        }
        this.connections.clear();
        this.publish({...IDLE_SNAPSHOT});
    }

    async dispose(): Promise<void> {
        await this.stopCast();
        await this.plan.stop();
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
            throw new Error('Native WebRTC runtime must be loaded before starting a live cast');
        }
        const captureOpts = {...this.pendingCaptureOptions};
        const connection = new NativeLiveConnection({
            options,
            localInstanceId: this.deps.localInstanceId,
            runtime: this.cachedRuntime,
            iceGatherTimeoutMs: this.deps.iceGatherTimeoutMs,
            acquireLocalStream: async (_descriptor: LiveMediaDescriptor) =>
                await this.deps.acquireLocalStream(captureOpts),
            events: {
                onLocalStream: (_stream, localStreamUrl) => {
                    this.publish({
                        ...this.snapshot,
                        sessionId: this.snapshot.sessionId ?? options.id,
                        localStreamUrl,
                    });
                },
                onStateChange: (connState, error) => {
                    if (connState === 'live') {
                        this.publish({...this.snapshot, sessionId: options.id, state: 'live', error: undefined});
                    } else if (connState === 'failed') {
                        this.publish({
                            ...IDLE_SNAPSHOT,
                            state: 'error',
                            peerPersonId: this.snapshot.peerPersonId,
                            peerName: this.snapshot.peerName,
                            error: error || 'Live stream connection failed',
                        });
                    }
                },
            },
        });
        this.connections.set(options.id, connection);
        return connection;
    }

    private syncFromPlan(): void {
        const sessionId = this.snapshot.sessionId;
        if (!sessionId) return;
        const current = this.plan.list().find(session => session.id === sessionId);
        if (!current) return;
        if (current.phase === 'accepted' && this.snapshot.state === 'offering') {
            this.publish({...this.snapshot, state: 'connecting'});
        }
    }

    private publish(next: FotosLiveCastSnapshot): void {
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener(next);
        }
    }
}
