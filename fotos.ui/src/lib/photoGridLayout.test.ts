import {describe, expect, it} from 'vitest';
import {fitSparsePhotoSize, photoGridGeometry, photoGridWindow} from './photoGridLayout.js';

describe('sparse gallery sizing', () => {
    it('enlarges a single result while leaving room for its date header', () => {
        expect(fitSparsePhotoSize([1], 1300, 700, 160)).toBe(668);
    });
    it('fits a few photos across rows', () => {
        const size = fitSparsePhotoSize([4], 1000, 700, 160);
        expect(size).toBe(332);
        expect(size * 2 + 4 + 32).toBeLessThanOrEqual(700);
    });
    it('accounts for separate date groups', () => {
        expect(fitSparsePhotoSize([1, 1], 1000, 700, 160)).toBe(316);
    });
    it('respects manual size and clamps to narrow screens', () => {
        expect(fitSparsePhotoSize([8], 300, 300, 400)).toBe(292);
        expect(fitSparsePhotoSize([8], 1000, 300, 160)).toBe(160);
    });
});

describe('gallery row window', () => {
    it('keeps bounded complete rows near the viewport and preserves full scroll height', () => {
        const {columns, rowHeight} = photoGridGeometry(1000, 160);
        expect(columns).toBe(6);
        const window = photoGridWindow(10000, columns, rowHeight, 100000, 700);
        expect(window.start % columns).toBe(0);
        expect(window.end - window.start).toBeLessThan(72);
        expect(window.before + window.after + Math.ceil((window.end - window.start) / columns) * rowHeight).toBeCloseTo(window.height);
    });
    it('handles a viewport before/after a group and narrow or oversized thumbnails', () => {
        const geometry = photoGridGeometry(100, 400);
        expect(geometry).toEqual({columns: 1, rowHeight: 96});
        expect(photoGridWindow(100, 1, 96, -2000, 700).end).toBe(0);
        const window = photoGridWindow(100, 1, 96, 12000, 700);
        expect(window.start).toBe(100);
        expect(window.after).toBe(0);
    });
});
