import {describe, expect, it} from 'vitest';
import {
    LiveTileBatchScheduler,
    type FotosLiveTileFrameUpdate,
    type LiveTileBatchUpdate,
} from './live-tile-scheduler.js';

function createFakeTimers() {
    let nextId = 1;
    let nowMs = 0;
    const pending = new Map<number, {at: number; fn: () => void}>();

    return {
        now: () => nowMs,
        setTimer: (fn: () => void, ms: number) => {
            const id = nextId++;
            pending.set(id, {at: nowMs + ms, fn});
            return id as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: (handle: ReturnType<typeof setTimeout>) => {
            pending.delete(handle as unknown as number);
        },
        advanceBy: (ms: number) => {
            nowMs += ms;
            while (true) {
                let earliestId: number | undefined;
                let earliestAt = Infinity;
                for (const [id, entry] of pending.entries()) {
                    if (entry.at <= nowMs && entry.at < earliestAt) {
                        earliestAt = entry.at;
                        earliestId = id;
                    }
                }
                if (earliestId === undefined) break;
                const entry = pending.get(earliestId)!;
                pending.delete(earliestId);
                entry.fn();
            }
        },
        pendingCount: () => pending.size,
    };
}

describe('LiveTileBatchScheduler', () => {
    it('coalesces rapid per-feed frame bursts into one batched commit for visible tiles only', () => {
        const timers = createFakeTimers();
        const commits: Array<readonly LiveTileBatchUpdate<FotosLiveTileFrameUpdate>[]> = [];

        const scheduler = new LiveTileBatchScheduler({
            capabilities: {tileBatchIntervalMs: 250, maxTilesPerBatchTick: 4},
            onCommitBatch: batch => commits.push(batch),
            now: timers.now,
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });

        scheduler.setVisibleFeeds(['cam-a', 'cam-b']);
        scheduler.markDirty('cam-a', {previewUri: 'frame://a-1'});
        scheduler.markDirty('cam-a', {previewUri: 'frame://a-2'});
        scheduler.markDirty('cam-b', {previewUri: 'frame://b-1'});
        scheduler.markDirty('cam-hidden', {previewUri: 'frame://hidden-1'});

        expect(commits).toHaveLength(0);
        timers.advanceBy(250);

        expect(commits).toHaveLength(1);
        expect(commits[0].map(u => [u.feedId, u.payload.previewUri])).toEqual([
            ['cam-a', 'frame://a-2'],
            ['cam-b', 'frame://b-1'],
        ]);
        expect(scheduler.getStats()).toEqual({
            batchCommits: 1,
            tilesCommitted: 2,
            coalescedUpdates: 1,
        });
        expect(timers.pendingCount()).toBe(0);

        // When hidden feed scrolls into view, its latest pending update commits on next tick.
        scheduler.setVisibleFeeds(['cam-hidden']);
        timers.advanceBy(250);
        expect(commits).toHaveLength(2);
        expect(commits[1].map(u => [u.feedId, u.payload.previewUri])).toEqual([
            ['cam-hidden', 'frame://hidden-1'],
        ]);
    });

    it('throttles restricted devices via fair round-robin across many active feeds', () => {
        const timers = createFakeTimers();
        const commits: Array<string[]> = [];

        const scheduler = new LiveTileBatchScheduler({
            capabilities: {tileBatchIntervalMs: 1000, maxTilesPerBatchTick: 2},
            onCommitBatch: batch => commits.push(batch.map(u => u.feedId)),
            now: timers.now,
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });

        scheduler.setVisibleFeeds(['cam-1', 'cam-2', 'cam-3', 'cam-4']);
        scheduler.markDirty('cam-1', {previewUri: 'f1'});
        scheduler.markDirty('cam-2', {previewUri: 'f2'});
        scheduler.markDirty('cam-3', {previewUri: 'f3'});
        scheduler.markDirty('cam-4', {previewUri: 'f4'});

        // Tick 1 commits first 2 visible feeds and schedules next tick for the remaining 2.
        timers.advanceBy(1000);
        expect(commits).toEqual([['cam-1', 'cam-2']]);
        expect(timers.pendingCount()).toBe(1);

        // Tick 2 commits the remaining 2 visible feeds; no starvation.
        timers.advanceBy(1000);
        expect(commits).toEqual([['cam-1', 'cam-2'], ['cam-3', 'cam-4']]);
        expect(timers.pendingCount()).toBe(0);
    });

    it('delivers immediate updates to the focused fullscreen viewer without disturbing grid batching', () => {
        const timers = createFakeTimers();
        const viewerUpdates: string[] = [];
        const gridCommits: number[] = [];

        const scheduler = new LiveTileBatchScheduler({
            capabilities: {tileBatchIntervalMs: 1000, maxTilesPerBatchTick: 2},
            onCommitBatch: batch => gridCommits.push(batch.length),
            onFocusedViewerUpdate: update => viewerUpdates.push(update.payload.previewUri ?? ''),
            now: timers.now,
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });

        scheduler.setFocusedViewerFeed('cam-1');
        scheduler.markDirty('cam-1', {previewUri: 'live-1'});
        scheduler.markDirty('cam-1', {previewUri: 'live-2'});

        expect(viewerUpdates).toEqual(['live-1', 'live-2']);
        expect(gridCommits).toEqual([]);
        expect(timers.pendingCount()).toBe(0);
    });
});
