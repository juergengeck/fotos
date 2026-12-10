import {describe, expect, it} from 'vitest';
import {RVEngagedIndicesTrackerImpl} from '@shopify/flash-list/dist/recyclerview/helpers/EngagedIndicesTracker';
import {ConsecutiveNumbers} from '@shopify/flash-list/dist/recyclerview/helpers/ConsecutiveNumbers';

function createLayoutManager(rowCount: number, rowHeight: number, viewportHeight: number) {
    const totalHeight = rowCount * rowHeight;
    return {
        getWindowsSize: () => ({width: 390, height: viewportHeight}),
        isHorizontal: () => false,
        getLayoutSize: () => ({width: 390, height: totalHeight}),
        getVisibleLayouts: (start: number, end: number) => {
            const first = Math.max(0, Math.floor(start / rowHeight));
            const last = Math.min(rowCount - 1, Math.floor(Math.max(0, end - 1) / rowHeight));
            if (first > last) return ConsecutiveNumbers.EMPTY;
            return new ConsecutiveNumbers(first, last);
        },
    };
}

describe('FlashList EngagedIndicesTracker scrubbing offset projection', () => {
    it('keeps the entire visible viewport engaged during fast scrub down, reversal, and scrub back up', () => {
        const rowHeight = 125;
        const viewportHeight = 800;
        const rowCount = 400; // 50,000 px gallery
        const layout = createLayoutManager(rowCount, rowHeight, viewportHeight);
        const tracker = new RVEngagedIndicesTrackerImpl();
        tracker.drawDistance = 600;

        // Simulate high-velocity scrubbing down (250 px/ms -> 4000 px per 16ms frame)
        const downOffsets = [0, 4000, 8000, 12000, 16000, 20000, 24000];
        for (let i = 0; i < downOffsets.length; i++) {
            const offset = downOffsets[i];
            const velocity = i === 0 ? {x: 0, y: 0} : {x: 0, y: 250};
            tracker.updateScrollOffset(offset, velocity, layout as any);
            const engaged = tracker.getEngagedIndices();
            const visible = tracker.computeVisibleIndices(layout as any);
            expect(engaged.length).toBeGreaterThan(0);
            expect(engaged.startIndex).toBeLessThanOrEqual(visible.startIndex);
            expect(engaged.endIndex).toBeGreaterThanOrEqual(visible.endIndex);
        }

        // Immediately reverse direction and scrub rapidly back up to the top
        const upOffsets = [20000, 16000, 12000, 8000, 4000, 1200, 0];
        for (const offset of upOffsets) {
            tracker.updateScrollOffset(offset, {x: 0, y: -250}, layout as any);
            const engaged = tracker.getEngagedIndices();
            const visible = tracker.computeVisibleIndices(layout as any);
            expect(engaged.length).toBeGreaterThan(0);
            expect(engaged.startIndex).toBeLessThanOrEqual(visible.startIndex);
            expect(engaged.endIndex).toBeGreaterThanOrEqual(visible.endIndex);
        }
    });
});
