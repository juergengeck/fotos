/**
 * Single batched tile-update scheduler for Gallery live feeds (`Now` & `Available`).
 *
 * Replaces per-feed React render storms with one capability-scaled tick:
 * - Coalesces latest payload per `feedId` between ticks (no unbounded queues).
 * - Skips off-screen tiles completely (background feeds keep caching natively
 *   with zero UI render cost).
 * - On capability-restricted devices (e.g. Fire TV Stick `armeabi-v7a`), commits
 *   at most `maxTilesPerBatchTick` visible dirty tiles per tick in fair
 *   round-robin order so many active feeds degrade smoothly to slow batched
 *   updates without starving CHUM keepalives or fullscreen playback.
 */

import type {LiveStagingCacheIndex} from '@refinio/media.core';
import type {FotosLiveDeviceCapabilities, FotosLiveFeedPhase} from './live-streams.js';

export interface FotosLiveTileFrameUpdate {
    previewUri?: string;
    audioLevel?: number;
    resolutionLabel?: string;
    fps?: number;
    cache?: LiveStagingCacheIndex;
    phase?: FotosLiveFeedPhase;
    error?: string;
}

export interface LiveTileBatchUpdate<TPayload = FotosLiveTileFrameUpdate> {
    feedId: string;
    payload: TPayload;
    updatedAt: number;
}

export interface LiveTileBatchSchedulerStats {
    batchCommits: number;
    tilesCommitted: number;
    coalescedUpdates: number;
}

export interface LiveTileBatchSchedulerOptions<TPayload = FotosLiveTileFrameUpdate> {
    capabilities: Pick<FotosLiveDeviceCapabilities, 'tileBatchIntervalMs' | 'maxTilesPerBatchTick'>;
    onCommitBatch: (updates: readonly LiveTileBatchUpdate<TPayload>[]) => void;
    /** Optional fast-path callback for the single feed currently opened in fullscreen viewer. */
    onFocusedViewerUpdate?: (update: LiveTileBatchUpdate<TPayload>) => void;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export class LiveTileBatchScheduler<TPayload = FotosLiveTileFrameUpdate> {
    private tileBatchIntervalMs: number;
    private maxTilesPerBatchTick: number;
    private readonly onCommitBatch: (updates: readonly LiveTileBatchUpdate<TPayload>[]) => void;
    private readonly onFocusedViewerUpdate?: (update: LiveTileBatchUpdate<TPayload>) => void;
    private readonly now: () => number;
    private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void;

    private readonly dirty = new Map<string, LiveTileBatchUpdate<TPayload>>();
    private visibleFeeds = new Set<string>();
    private focusedViewerFeedId: string | null = null;
    private roundRobinCursor = 0;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    private stats: LiveTileBatchSchedulerStats = {
        batchCommits: 0,
        tilesCommitted: 0,
        coalescedUpdates: 0,
    };

    constructor(options: LiveTileBatchSchedulerOptions<TPayload>) {
        this.tileBatchIntervalMs = Math.max(16, Math.floor(options.capabilities.tileBatchIntervalMs));
        this.maxTilesPerBatchTick = Math.max(1, Math.floor(options.capabilities.maxTilesPerBatchTick));
        this.onCommitBatch = options.onCommitBatch;
        this.onFocusedViewerUpdate = options.onFocusedViewerUpdate;
        this.now = options.now ?? (() => Date.now());
        this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.clearTimer = options.clearTimer ?? (handle => clearTimeout(handle));
    }

    setCapabilities(
        capabilities: Pick<FotosLiveDeviceCapabilities, 'tileBatchIntervalMs' | 'maxTilesPerBatchTick'>,
    ): void {
        this.tileBatchIntervalMs = Math.max(16, Math.floor(capabilities.tileBatchIntervalMs));
        this.maxTilesPerBatchTick = Math.max(1, Math.floor(capabilities.maxTilesPerBatchTick));
    }

    setVisibleFeeds(feedIds: Iterable<string>): void {
        if (this.disposed) return;
        this.visibleFeeds = new Set(feedIds);
        if (this.hasVisibleDirtyFeed()) {
            this.ensureTimerScheduled();
        } else if (this.timer !== null) {
            this.clearTimer(this.timer);
            this.timer = null;
        }
    }

    setFocusedViewerFeed(feedId: string | null): void {
        this.focusedViewerFeedId = feedId;
    }

    markDirty(feedId: string, payload: TPayload): void {
        if (this.disposed) return;
        const update: LiveTileBatchUpdate<TPayload> = {
            feedId,
            payload,
            updatedAt: this.now(),
        };

        if (this.focusedViewerFeedId === feedId && this.onFocusedViewerUpdate) {
            this.onFocusedViewerUpdate(update);
        }

        if (this.dirty.has(feedId)) {
            this.stats.coalescedUpdates += 1;
        }
        this.dirty.set(feedId, update);

        if (this.visibleFeeds.has(feedId)) {
            this.ensureTimerScheduled();
        }
    }

    removeFeed(feedId: string): void {
        this.dirty.delete(feedId);
        this.visibleFeeds.delete(feedId);
        if (this.focusedViewerFeedId === feedId) {
            this.focusedViewerFeedId = null;
        }
        if (!this.hasVisibleDirtyFeed() && this.timer !== null) {
            this.clearTimer(this.timer);
            this.timer = null;
        }
    }

    flushNow(): readonly LiveTileBatchUpdate<TPayload>[] {
        if (this.timer !== null) {
            this.clearTimer(this.timer);
            this.timer = null;
        }
        if (this.disposed) return [];

        const visibleDirtyIds: string[] = [];
        for (const feedId of this.visibleFeeds) {
            if (this.dirty.has(feedId)) {
                visibleDirtyIds.push(feedId);
            }
        }
        if (visibleDirtyIds.length === 0) {
            return [];
        }

        visibleDirtyIds.sort();
        const limit = Math.min(this.maxTilesPerBatchTick, visibleDirtyIds.length);
        const start = this.roundRobinCursor % visibleDirtyIds.length;
        const batch: LiveTileBatchUpdate<TPayload>[] = [];

        for (let i = 0; i < limit; i++) {
            const feedId = visibleDirtyIds[(start + i) % visibleDirtyIds.length];
            const entry = this.dirty.get(feedId);
            if (entry) {
                batch.push(entry);
                this.dirty.delete(feedId);
            }
        }

        this.roundRobinCursor = (start + limit) % Math.max(1, visibleDirtyIds.length);

        if (batch.length > 0) {
            this.stats.batchCommits += 1;
            this.stats.tilesCommitted += batch.length;
            this.onCommitBatch(batch);
        }

        if (this.hasVisibleDirtyFeed()) {
            this.ensureTimerScheduled();
        }

        return batch;
    }

    getStats(): LiveTileBatchSchedulerStats {
        return {...this.stats};
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer !== null) {
            this.clearTimer(this.timer);
            this.timer = null;
        }
        this.dirty.clear();
        this.visibleFeeds.clear();
        this.focusedViewerFeedId = null;
    }

    private hasVisibleDirtyFeed(): boolean {
        for (const feedId of this.visibleFeeds) {
            if (this.dirty.has(feedId)) return true;
        }
        return false;
    }

    private ensureTimerScheduled(): void {
        if (this.disposed || this.timer !== null) return;
        this.timer = this.setTimer(() => {
            this.timer = null;
            this.flushNow();
        }, this.tileBatchIntervalMs);
    }
}
