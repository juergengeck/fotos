import type {
    FotosLiveFeedConfig,
    FotosLiveSourceCapabilities,
    FotosLiveSourceKind,
} from '@refinio/fotos.core/live-streams';

export interface LocalCaptureStream {
    toURL?: () => string;
    getTracks?: () => Array<{stop?: () => void; enabled?: boolean; kind?: string}>;
    getAudioTracks?: () => Array<{stop?: () => void; enabled?: boolean}>;
    getVideoTracks?: () => Array<{stop?: () => void; enabled?: boolean; _switchCamera?: () => void}>;
}

export interface LocalMediaDeviceDescriptor {
    feedId: string;
    streamId: string;
    sourceKind: Extract<FotosLiveSourceKind, 'local-camera' | 'local-microphone'>;
    title: string;
    subtitle: string;
    facingMode?: 'environment' | 'user';
    deviceId?: string;
    capabilities: FotosLiveSourceCapabilities;
}

export interface ActiveLocalMediaSession {
    feedId: string;
    descriptor: LocalMediaDeviceDescriptor;
    stream: LocalCaptureStream;
    streamUrl?: string;
    facingMode?: 'environment' | 'user';
    audioEnabled: boolean;
    muted: boolean;
    startedAt: number;
}

export interface FotosLocalMediaSourcesDeps {
    /** Optional lazy enumerator; defaults to standard mobile Back/Front Camera + Microphone descriptors without triggering OS permission prompts. */
    enumerateDescriptors?: () => Promise<LocalMediaDeviceDescriptor[]> | LocalMediaDeviceDescriptor[];
    /** Acquire a real local MediaStream ONLY after user explicitly turns on the source. */
    acquireLocalStream?: (options: {
        sourceKind: 'local-camera' | 'local-microphone';
        facingMode?: 'environment' | 'user';
        audio: boolean;
        maxWidth?: number;
        maxHeight?: number;
        maxFps?: number;
    }) => Promise<LocalCaptureStream>;
    now?: () => number;
}

export const DEFAULT_MOBILE_LOCAL_DESCRIPTORS: readonly LocalMediaDeviceDescriptor[] = [
    {
        feedId: 'local:cam:back',
        streamId: 'stream:local:cam:back',
        sourceKind: 'local-camera',
        title: 'Back Camera',
        subtitle: 'This device · Rear camera',
        facingMode: 'environment',
        capabilities: {
            mediaKinds: 'av',
            maxWidth: 1920,
            maxHeight: 1080,
            maxFps: 30,
            supportsSnapshotPreview: false,
            supportsQualityOverride: true,
            supportsAudioMute: true,
            supportsCameraFlip: true,
        },
    },
    {
        feedId: 'local:cam:front',
        streamId: 'stream:local:cam:front',
        sourceKind: 'local-camera',
        title: 'Front Camera',
        subtitle: 'This device · Front camera',
        facingMode: 'user',
        capabilities: {
            mediaKinds: 'av',
            maxWidth: 1920,
            maxHeight: 1080,
            maxFps: 30,
            supportsSnapshotPreview: false,
            supportsQualityOverride: true,
            supportsAudioMute: true,
            supportsCameraFlip: true,
        },
    },
    {
        feedId: 'local:mic:default',
        streamId: 'stream:local:mic:default',
        sourceKind: 'local-microphone',
        title: 'Microphone',
        subtitle: 'This device · Audio input',
        capabilities: {
            mediaKinds: 'audio',
            supportsSnapshotPreview: false,
            supportsQualityOverride: false,
            supportsAudioMute: true,
        },
    },
];

async function defaultAcquireLocalStream(options: {
    sourceKind: 'local-camera' | 'local-microphone';
    facingMode?: 'environment' | 'user';
    audio: boolean;
    maxWidth?: number;
    maxHeight?: number;
    maxFps?: number;
}): Promise<LocalCaptureStream> {
    const webrtc = (await import('react-native-webrtc')) as unknown as {
        mediaDevices?: {
            getUserMedia?: (constraints: Record<string, unknown>) => Promise<LocalCaptureStream>;
        };
    };
    const getUserMedia = webrtc?.mediaDevices?.getUserMedia;
    if (!getUserMedia) {
        throw new Error('Local camera and microphone capture is unavailable on this device.');
    }
    if (options.sourceKind === 'local-microphone') {
        return await getUserMedia({audio: true, video: false});
    }
    const width = options.maxWidth ?? 1280;
    const height = options.maxHeight ?? 720;
    const fps = options.maxFps ?? 30;
    return await getUserMedia({
        audio: options.audio,
        video: {
            facingMode: options.facingMode ?? 'environment',
            width: {ideal: width, max: Math.max(width, 1920)},
            height: {ideal: height, max: Math.max(height, 1080)},
            frameRate: {ideal: fps, max: Math.max(fps, 30)},
        },
    });
}

function qualityPresetBounds(preset: FotosLiveFeedConfig['qualityPreset']): {
    maxWidth: number;
    maxHeight: number;
    maxFps: number;
} {
    switch (preset) {
        case 'fhd':
            return {maxWidth: 1920, maxHeight: 1080, maxFps: 30};
        case 'hd':
            return {maxWidth: 1280, maxHeight: 720, maxFps: 30};
        case 'vga':
            return {maxWidth: 640, maxHeight: 480, maxFps: 24};
        case 'qvga':
            return {maxWidth: 320, maxHeight: 240, maxFps: 15};
        case 'auto':
        default:
            return {maxWidth: 1280, maxHeight: 720, maxFps: 30};
    }
}

/**
 * Local device camera & microphone registry and capture lifecycle controller.
 *
 * Listing descriptors is completely passive (zero OS camera/microphone capture
 * or permission prompt). Real media tracks are acquired only when `start()` is
 * called after explicit user confirmation in the Stream Info sheet.
 */
export class FotosLocalMediaSources {
    private descriptors: LocalMediaDeviceDescriptor[] = [...DEFAULT_MOBILE_LOCAL_DESCRIPTORS];
    private readonly activeSessions = new Map<string, ActiveLocalMediaSession>();
    private readonly listeners = new Set<() => void>();
    private readonly now: () => number;

    constructor(private readonly deps: FotosLocalMediaSourcesDeps = {}) {
        this.now = deps.now ?? (() => Date.now());
    }

    getDescriptors(): readonly LocalMediaDeviceDescriptor[] {
        return this.descriptors;
    }

    getActiveSession(feedId: string): ActiveLocalMediaSession | undefined {
        return this.activeSessions.get(feedId);
    }

    getActiveSessions(): ActiveLocalMediaSession[] {
        return [...this.activeSessions.values()];
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    async refreshDescriptors(): Promise<readonly LocalMediaDeviceDescriptor[]> {
        if (this.deps.enumerateDescriptors) {
            const next = await this.deps.enumerateDescriptors();
            if (next.length > 0) {
                this.descriptors = [...next];
                this.emit();
            }
        }
        return this.descriptors;
    }

    async start(feedId: string, config: FotosLiveFeedConfig): Promise<ActiveLocalMediaSession> {
        const descriptor = this.descriptors.find(d => d.feedId === feedId);
        if (!descriptor) {
            throw new Error(`Unknown local media source: ${feedId}`);
        }
        const existing = this.activeSessions.get(feedId);
        if (existing) {
            return existing;
        }

        const bounds = qualityPresetBounds(config.qualityPreset);
        const acquire = this.deps.acquireLocalStream ?? defaultAcquireLocalStream;
        const audioEnabled = descriptor.sourceKind === 'local-microphone' ? true : config.audioEnabled;
        const stream = await acquire({
            sourceKind: descriptor.sourceKind,
            facingMode: descriptor.facingMode,
            audio: audioEnabled,
            maxWidth: bounds.maxWidth,
            maxHeight: bounds.maxHeight,
            maxFps: bounds.maxFps,
        });

        const session: ActiveLocalMediaSession = {
            feedId,
            descriptor,
            stream,
            streamUrl: typeof stream.toURL === 'function' ? stream.toURL() : undefined,
            facingMode: descriptor.facingMode,
            audioEnabled,
            muted: false,
            startedAt: this.now(),
        };
        this.activeSessions.set(feedId, session);
        this.emit();
        return session;
    }

    toggleMute(feedId: string): boolean {
        const session = this.activeSessions.get(feedId);
        if (!session || !session.audioEnabled) return false;
        const nextMuted = !session.muted;
        const tracks = session.stream.getAudioTracks?.()
            ?? session.stream.getTracks?.().filter(track => track.kind === 'audio')
            ?? [];
        for (const track of tracks) {
            track.enabled = !nextMuted;
        }
        session.muted = nextMuted;
        this.emit();
        return nextMuted;
    }

    switchCamera(feedId: string): 'environment' | 'user' | undefined {
        const session = this.activeSessions.get(feedId);
        if (!session || session.descriptor.sourceKind !== 'local-camera') return undefined;
        const videoTrack = session.stream.getVideoTracks?.()[0];
        if (videoTrack && typeof videoTrack._switchCamera === 'function') {
            videoTrack._switchCamera();
            session.facingMode = session.facingMode === 'user' ? 'environment' : 'user';
            this.emit();
        }
        return session.facingMode;
    }

    /**
     * Hand off an active local MediaStream (e.g. to WebRTC `NativeLiveConnection`)
     * without stopping its capture tracks or tearing down `AVCaptureSession`.
     */
    detach(feedId: string): ActiveLocalMediaSession | undefined {
        const session = this.activeSessions.get(feedId);
        if (!session) return undefined;
        this.activeSessions.delete(feedId);
        this.emit();
        return session;
    }

    stop(feedId: string): void {
        const session = this.activeSessions.get(feedId);
        if (!session) return;
        this.activeSessions.delete(feedId);
        const tracks = session.stream.getTracks?.() ?? [];
        for (const track of tracks) {
            try {
                track.stop?.();
            } catch {
                // Best effort track cleanup.
            }
        }
        this.emit();
    }

    stopAll(): void {
        for (const feedId of [...this.activeSessions.keys()]) {
            this.stop(feedId);
        }
    }

    dispose(): void {
        this.stopAll();
        this.listeners.clear();
    }

    private emit(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}
