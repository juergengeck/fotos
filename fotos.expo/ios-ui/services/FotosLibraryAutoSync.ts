import type {
    FotosPhotoLibraryPersistedStatus,
    FotosPhotoLibrarySyncOptions,
    FotosPhotoLibrarySyncProgress,
    FotosPhotoLibrarySyncSummary,
} from './FotosMediaLibrarySync';

export interface FotosLibraryAutoSyncRuntime {
    readonly initialized: boolean;
    readonly ownerId: string | undefined;
    readonly platformCapabilities: {supportsPhotoLibrarySync: boolean};
    getPersistedPhotoLibrarySyncStatus?(): Promise<FotosPhotoLibraryPersistedStatus | null>;
    syncPhotoLibrary(options?: FotosPhotoLibrarySyncOptions): Promise<FotosPhotoLibrarySyncSummary>;
}

export interface FotosLibraryAutoSyncSnapshot {
    enabled: boolean;
    running: boolean;
    pending: boolean;
    permissionGranted: boolean | null;
    discoveredCount: number;
    processedCount: number;
    syncedCount: number;
    deferredCount: number;
    skippedCount: number;
    lastStartedAt: number | null;
    lastFinishedAt: number | null;
    lastSummary: FotosPhotoLibrarySyncSummary | null;
    lastError: string | null;
}

const INITIAL_SNAPSHOT: FotosLibraryAutoSyncSnapshot = {
    enabled: false,
    running: false,
    pending: false,
    permissionGranted: null,
    discoveredCount: 0,
    processedCount: 0,
    syncedCount: 0,
    deferredCount: 0,
    skippedCount: 0,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastSummary: null,
    lastError: null,
};

/** One controller per runtime keeps gallery reference indexing serialized across remounts. */
export class FotosLibraryAutoSyncController {
    private authenticated = false;
    private backgrounded = false;
    private requested = false;
    private activatedForOwner = false;
    private needsResume = false;
    private generation = 0;
    private ownerId?: string;
    private inFlight?: Promise<void>;
    private readonly suspensions = new Set<symbol>();
    private readonly listeners = new Set<() => void>();
    private snapshot: FotosLibraryAutoSyncSnapshot = {...INITIAL_SNAPSHOT};

    constructor(private readonly runtime: FotosLibraryAutoSyncRuntime) {}

    getSnapshot = (): FotosLibraryAutoSyncSnapshot => this.snapshot;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    /**
     * Temporarily pause background library indexing (e.g. during active device pairing
     * or user-triggered collection sharing) so time-sensitive flows own the JS thread
     * and ONE.core storage queue. Returns an idempotent disposer that resumes indexing.
     */
    suspend(): () => void {
        const token = Symbol('fotos-library-autosync-suspend');
        this.suspensions.add(token);
        if (this.inFlight || this.requested) {
            this.needsResume = true;
            this.requested = false;
            this.update({pending: false});
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.suspensions.delete(token);
            if (this.suspensions.size === 0 && !this.backgrounded && this.isEnabled()) {
                if (this.needsResume || !this.activatedForOwner) {
                    this.activatedForOwner = true;
                    this.needsResume = false;
                    void this.requestSync();
                }
            }
        };
    }

    private isSuspended(): boolean {
        return this.suspensions.size > 0;
    }

    /** Called once the root has authenticated and finished runtime startup. Idempotent across re-renders. */
    activate(appState: string | null): Promise<void> {
        const ownerChanged = this.ownerId !== this.runtime.ownerId;
        if (ownerChanged) {
            this.generation++;
            this.ownerId = this.runtime.ownerId;
            this.activatedForOwner = false;
            this.needsResume = false;
            this.update({
                permissionGranted: null,
                discoveredCount: 0,
                processedCount: 0,
                syncedCount: 0,
                deferredCount: 0,
                skippedCount: 0,
                lastSummary: null,
                lastError: null,
                lastStartedAt: null,
                lastFinishedAt: null,
            });
        }
        this.authenticated = true;
        this.backgrounded = appState === 'background';
        const enabled = this.isEnabled();
        this.update({enabled});
        if (!enabled) {
            return this.inFlight ?? Promise.resolve();
        }
        void this.hydratePersistedStatus(this.generation);
        if (this.backgrounded) {
            return this.inFlight ?? Promise.resolve();
        }
        // Only start once per owner session (or when resuming an interrupted pass).
        // Re-renders or remounts of the root hook must never restart or duplicate indexing.
        if (!this.activatedForOwner || this.needsResume) {
            this.activatedForOwner = true;
            this.needsResume = false;
            return this.requestSync();
        }
        return this.inFlight ?? Promise.resolve();
    }

    deactivate(): void {
        this.authenticated = false;
        this.requested = false;
        this.activatedForOwner = false;
        this.needsResume = false;
        this.generation++;
        this.update({...INITIAL_SNAPSHOT});
    }

    handleAppState(appState: string | null): Promise<void> {
        // iOS fires 'inactive' for transient overlays (Control Center, Face ID, screenshots, share sheets).
        // Only pause when the app genuinely enters 'background'.
        const wasBackgrounded = this.backgrounded;
        if (appState === 'background') {
            this.backgrounded = true;
            this.requested = false;
            if (this.inFlight) {
                this.needsResume = true;
            }
            this.update({pending: false});
            return this.inFlight ?? Promise.resolve();
        }
        if (appState === 'active') {
            this.backgrounded = false;
            if (wasBackgrounded && this.needsResume) {
                this.needsResume = false;
                return this.requestSync();
            }
            if (wasBackgrounded && !this.activatedForOwner && this.isEnabled()) {
                this.activatedForOwner = true;
                return this.requestSync();
            }
        }
        return this.inFlight ?? Promise.resolve();
    }

    /** Trigger an incremental sync pass (e.g. immediately after granting photo access). */
    trigger(): Promise<void> {
        this.activatedForOwner = true;
        this.needsResume = false;
        return this.requestSync();
    }

    /** Refresh snapshot counts directly from persisted ONE state (e.g. after a manual sync). */
    refreshPersistedStatus(): Promise<void> {
        return this.hydratePersistedStatus(this.generation);
    }

    private async hydratePersistedStatus(generation: number): Promise<void> {
        if (!this.runtime.getPersistedPhotoLibrarySyncStatus || !this.isEnabled()) return;
        try {
            const persisted = await this.runtime.getPersistedPhotoLibrarySyncStatus();
            if (!persisted || generation !== this.generation || !this.isEnabled()) return;
            if (persisted.discoveredCount === 0 && persisted.processedCount === 0 && persisted.completedAt === undefined) {
                return;
            }
            if (this.snapshot.running) {
                this.update({
                    discoveredCount: Math.max(this.snapshot.discoveredCount, persisted.discoveredCount),
                    processedCount: Math.max(this.snapshot.processedCount, persisted.processedCount),
                    syncedCount: Math.max(this.snapshot.syncedCount, persisted.syncedCount),
                    deferredCount: Math.max(this.snapshot.deferredCount, persisted.deferredCount),
                    skippedCount: Math.max(this.snapshot.skippedCount, persisted.skippedCount),
                });
            } else {
                this.update({
                    discoveredCount: persisted.discoveredCount,
                    processedCount: persisted.processedCount,
                    syncedCount: persisted.syncedCount,
                    deferredCount: persisted.deferredCount,
                    skippedCount: persisted.skippedCount,
                });
            }
        } catch (error) {
            console.warn('[FotosLibraryAutoSync] Failed to hydrate persisted sync status from ONE', error);
        }
    }

    private isEnabled(): boolean {
        return this.authenticated && this.runtime.initialized && Boolean(this.runtime.ownerId)
            && this.runtime.platformCapabilities.supportsPhotoLibrarySync;
    }

    private update(patch: Partial<FotosLibraryAutoSyncSnapshot>): void {
        if (Object.entries(patch).every(([key, value]) => this.snapshot[key as keyof FotosLibraryAutoSyncSnapshot] === value)) return;
        this.snapshot = {...this.snapshot, ...patch};
        for (const listener of this.listeners) listener();
    }

    private requestSync(): Promise<void> {
        if (!this.isEnabled() || this.backgrounded) return this.inFlight ?? Promise.resolve();
        if (this.isSuspended()) {
            this.needsResume = true;
            return this.inFlight ?? Promise.resolve();
        }
        this.requested = true;
        this.update({pending: Boolean(this.inFlight)});
        if (!this.inFlight) {
            this.inFlight = Promise.resolve().then(() => this.run()).finally(() => {
                this.inFlight = undefined;
                this.update({running: false, pending: false});
            });
        }
        return this.inFlight;
    }

    private async run(): Promise<void> {
        while (this.requested && this.isEnabled() && !this.backgrounded && !this.isSuspended()) {
            this.requested = false;
            const generation = this.generation;
            this.update({
                pending: false,
                lastStartedAt: Date.now(),
                lastError: null,
            });
            const isStale = () => generation !== this.generation || !this.isEnabled() || this.backgrounded || this.isSuspended();
            const onProgress = (progress: FotosPhotoLibrarySyncProgress) => {
                if (isStale()) return;
                this.update({
                    running: true,
                    permissionGranted: true,
                    discoveredCount: progress.discoveredCount,
                    processedCount: progress.processedCount,
                    syncedCount: progress.syncedCount,
                    deferredCount: progress.deferredCount,
                    skippedCount: progress.skippedCount,
                });
            };
            try {
                if (this.runtime.getPersistedPhotoLibrarySyncStatus) {
                    await this.hydratePersistedStatus(generation);
                    if (isStale()) continue;
                }
                const summary = await this.runtime.syncPhotoLibrary({
                    mode: 'auto',
                    requestPermission: false,
                    isCancelled: isStale,
                    onProgress,
                });
                if (generation === this.generation && this.isEnabled()) {
                    if (summary.cancelled) {
                        this.needsResume = true;
                    }
                    const persisted = this.runtime.getPersistedPhotoLibrarySyncStatus
                        ? await this.runtime.getPersistedPhotoLibrarySyncStatus().catch(() => null)
                        : null;
                    const hasPersisted = Boolean(
                        persisted && (persisted.discoveredCount > 0 || persisted.processedCount > 0 || persisted.completedAt !== undefined),
                    );
                    const lastError = summary.albumSyncError
                        ?? summary.issues[0]?.reason
                        ?? (summary.skippedCount > 0 ? `${summary.skippedCount} gallery items could not be indexed` : null);
                    const totalProcessed = summary.syncedCount + summary.deferredAssets.length + summary.skippedCount;
                    this.update({
                        running: false,
                        permissionGranted: summary.permissionGranted,
                        ...(hasPersisted && persisted ? {
                            discoveredCount: persisted.discoveredCount,
                            processedCount: persisted.processedCount,
                            syncedCount: persisted.syncedCount,
                            deferredCount: persisted.deferredCount,
                            skippedCount: persisted.skippedCount,
                        } : {
                            ...(summary.requestedCount > 0 || !this.snapshot.discoveredCount ? {
                                discoveredCount: Math.max(this.snapshot.discoveredCount, summary.requestedCount),
                                processedCount: Math.max(this.snapshot.processedCount, totalProcessed),
                            } : {}),
                            syncedCount: summary.syncedCount,
                            deferredCount: summary.deferredAssets.length,
                            skippedCount: summary.skippedCount,
                        }),
                        lastSummary: summary,
                        lastError: summary.permissionGranted ? lastError : null,
                        lastFinishedAt: Date.now(),
                    });
                }
            } catch (error) {
                if (generation === this.generation && this.isEnabled()) {
                    this.needsResume = true;
                    this.update({
                        running: false,
                        lastSummary: null,
                        lastError: error instanceof Error ? error.message : String(error),
                        lastFinishedAt: Date.now(),
                    });
                }
            }
        }
        this.requested = false;
    }
}

const controllers = new WeakMap<FotosLibraryAutoSyncRuntime, FotosLibraryAutoSyncController>();

export function getFotosLibraryAutoSync(runtime: FotosLibraryAutoSyncRuntime): FotosLibraryAutoSyncController {
    let controller = controllers.get(runtime);
    if (!controller) {
        controller = new FotosLibraryAutoSyncController(runtime);
        controllers.set(runtime, controller);
    }
    return controller;
}
