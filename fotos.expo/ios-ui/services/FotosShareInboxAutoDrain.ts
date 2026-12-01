import type {
    FotosSharedFileImportBatchSummary,
    FotosSharedFileImportSummary,
} from './FotosMediaLibrarySync';

const MAX_RETAINED_BATCHES = 10;

export interface FotosShareInboxAutoDrainRuntime {
    readonly initialized: boolean;
    readonly ownerId: string | undefined;
    readonly platformCapabilities: {supportsShareInbox: boolean};
    importPendingSharedInbox(): Promise<FotosSharedFileImportSummary>;
}

export interface FotosShareInboxAutoDrainSnapshot {
    enabled: boolean;
    running: boolean;
    pending: boolean;
    lastStartedAt: number | null;
    lastFinishedAt: number | null;
    lastSummary: FotosSharedFileImportSummary | null;
    lastError: string | null;
    latestBatchId: string | null;
    unviewedBatchId: string | null;
}

/** One controller per runtime keeps foreground imports serialized across React remounts. */
export class FotosShareInboxAutoDrainController {
    private authenticated = false;
    private foreground = false;
    private requested = false;
    private forceDrain = false;
    private generation = 0;
    private ownerId?: string;
    private inFlight?: Promise<void>;
    private readonly listeners = new Set<() => void>();
    private readonly importedBatches = new Map<string, FotosSharedFileImportBatchSummary>();
    private readonly presentedBatchIds = new Set<string>();
    private snapshot: FotosShareInboxAutoDrainSnapshot = {
        enabled: false, running: false, pending: false,
        lastStartedAt: null, lastFinishedAt: null, lastSummary: null, lastError: null,
        latestBatchId: null, unviewedBatchId: null,
    };

    constructor(private readonly runtime: FotosShareInboxAutoDrainRuntime) {}

    getSnapshot = (): FotosShareInboxAutoDrainSnapshot => this.snapshot;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    getImportedBatch(batchId: string): FotosSharedFileImportBatchSummary | undefined {
        return this.importedBatches.get(batchId);
    }

    getLatestImportedBatch(): FotosSharedFileImportBatchSummary | undefined {
        const latestId = this.snapshot.latestBatchId;
        return latestId ? this.importedBatches.get(latestId) : undefined;
    }

    markBatchPresented(batchId: string): void {
        this.presentedBatchIds.add(batchId);
        if (this.snapshot.unviewedBatchId === batchId) {
            this.update({unviewedBatchId: null});
        }
    }

    async ensureBatchImported(
        batchId?: string,
        options?: {waitForBatch?: (id: string) => Promise<'ready' | 'missing' | 'timeout'>},
    ): Promise<FotosSharedFileImportBatchSummary | null> {
        if (batchId) {
            const existing = this.importedBatches.get(batchId);
            if (existing) {
                return existing;
            }
            if (options?.waitForBatch) {
                await options.waitForBatch(batchId);
            }
            const afterWait = this.importedBatches.get(batchId);
            if (afterWait) {
                return afterWait;
            }
        }

        if (!this.canRunImport()) {
            return batchId ? this.importedBatches.get(batchId) ?? null : this.getLatestImportedBatch() ?? null;
        }

        await this.requestDrain(true);
        if (batchId) {
            return this.importedBatches.get(batchId) ?? null;
        }
        return this.getLatestImportedBatch() ?? null;
    }

    /** Called only once the root has authenticated and finished runtime startup. */
    activate(appState: string | null): Promise<void> {
        const wasEnabled = this.snapshot.enabled;
        const wasForeground = this.foreground;
        const ownerChanged = this.ownerId !== this.runtime.ownerId;
        if (ownerChanged) {
            this.generation++;
            this.ownerId = this.runtime.ownerId;
            this.importedBatches.clear();
            this.presentedBatchIds.clear();
            this.update({
                lastSummary: null, lastError: null, lastStartedAt: null, lastFinishedAt: null,
                latestBatchId: null, unviewedBatchId: null,
            });
        }
        this.authenticated = true;
        this.foreground = appState === 'active';
        this.update({enabled: this.isEnabled()});
        if ((ownerChanged || !wasEnabled || !wasForeground) && this.foreground) return this.requestDrain();
        return this.inFlight ?? Promise.resolve();
    }

    deactivate(): void {
        this.authenticated = false;
        this.requested = false;
        this.forceDrain = false;
        this.generation++;
        this.importedBatches.clear();
        this.presentedBatchIds.clear();
        this.update({
            enabled: false, pending: false, lastSummary: null, lastError: null,
            lastStartedAt: null, lastFinishedAt: null, latestBatchId: null, unviewedBatchId: null,
        });
    }

    handleAppState(appState: string | null): Promise<void> {
        const wasForeground = this.foreground;
        this.foreground = appState === 'active';
        if (!this.foreground) {
            this.requested = false;
            this.forceDrain = false;
            this.update({pending: false});
        } else if (!wasForeground) {
            return this.requestDrain();
        }
        return this.inFlight ?? Promise.resolve();
    }

    private canRunImport(): boolean {
        return this.runtime.initialized && Boolean(this.runtime.ownerId)
            && this.runtime.platformCapabilities.supportsShareInbox;
    }

    private isEnabled(): boolean {
        return this.authenticated && this.canRunImport();
    }

    private update(patch: Partial<FotosShareInboxAutoDrainSnapshot>): void {
        if (Object.entries(patch).every(([key, value]) => this.snapshot[key as keyof FotosShareInboxAutoDrainSnapshot] === value)) return;
        this.snapshot = {...this.snapshot, ...patch};
        for (const listener of this.listeners) listener();
    }

    private requestDrain(force = false): Promise<void> {
        if (force) {
            if (!this.canRunImport()) return this.inFlight ?? Promise.resolve();
            this.forceDrain = true;
        } else if (!this.isEnabled() || !this.foreground) {
            return this.inFlight ?? Promise.resolve();
        }
        this.requested = true;
        this.update({pending: Boolean(this.inFlight)});
        if (!this.inFlight) {
            // Schedule after assigning inFlight so synchronous foreground events and
            // React subscriptions cannot start a second importer reentrantly.
            this.inFlight = Promise.resolve().then(() => this.drain()).finally(() => {
                this.inFlight = undefined;
                this.forceDrain = false;
                this.update({running: false, pending: false});
            });
        }
        return this.inFlight;
    }

    private recordImportedBatches(summary: FotosSharedFileImportSummary): {
        latestBatchId: string | null;
        unviewedBatchId: string | null;
    } {
        let latestBatchId = this.snapshot.latestBatchId;
        let unviewedBatchId = this.snapshot.unviewedBatchId;

        const batches = summary.batches ?? [];
        for (const batch of batches) {
            if (batch.requestedCount === 0 && batch.syncedEntries.length === 0 && batch.issues.length === 0) {
                continue;
            }
            this.importedBatches.set(batch.batchId, batch);
            latestBatchId = batch.batchId;
            if (batch.syncedCount > 0 && !this.presentedBatchIds.has(batch.batchId)) {
                unviewedBatchId = batch.batchId;
            }
        }

        while (this.importedBatches.size > MAX_RETAINED_BATCHES) {
            const oldestKey = this.importedBatches.keys().next().value;
            if (oldestKey === undefined) break;
            this.importedBatches.delete(oldestKey);
        }

        return {latestBatchId, unviewedBatchId};
    }

    private async drain(): Promise<void> {
        while (this.requested && (this.forceDrain ? this.canRunImport() : (this.isEnabled() && this.foreground))) {
            this.requested = false;
            const forced = this.forceDrain;
            this.forceDrain = false;
            const generation = this.generation;
            this.update({running: true, pending: false, lastStartedAt: Date.now(), lastError: null});
            try {
                const summary = await this.runtime.importPendingSharedInbox();
                if (generation === this.generation && (forced ? this.canRunImport() : this.isEnabled())) {
                    const lastError = summary.issues[0]?.reason
                        ?? (summary.skippedCount > 0 ? `${summary.skippedCount} shared items remain queued` : null);
                    const {latestBatchId, unviewedBatchId} = this.recordImportedBatches(summary);
                    this.update({
                        lastSummary: summary,
                        lastError,
                        lastFinishedAt: Date.now(),
                        latestBatchId,
                        unviewedBatchId,
                    });
                }
            } catch (error) {
                if (generation === this.generation && (forced ? this.canRunImport() : this.isEnabled())) {
                    this.update({
                        lastSummary: null,
                        lastError: error instanceof Error ? error.message : String(error),
                        lastFinishedAt: Date.now(),
                    });
                }
            }
        }
        this.requested = false;
        this.forceDrain = false;
    }
}

const controllers = new WeakMap<FotosShareInboxAutoDrainRuntime, FotosShareInboxAutoDrainController>();

export function getFotosShareInboxAutoDrain(runtime: FotosShareInboxAutoDrainRuntime): FotosShareInboxAutoDrainController {
    let controller = controllers.get(runtime);
    if (!controller) {
        controller = new FotosShareInboxAutoDrainController(runtime);
        controllers.set(runtime, controller);
    }
    return controller;
}
