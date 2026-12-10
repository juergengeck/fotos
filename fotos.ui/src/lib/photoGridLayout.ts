/** Fit up to eight results, including their date headers, into the gallery viewport. */
export function fitSparsePhotoSize(counts: number[], width: number, height: number, preferred: number): number {
    const usableWidth = Math.max(0, width - 8);
    const usableHeight = Math.max(0, height - counts.length * 32);
    if (!usableWidth || !usableHeight) return Math.min(preferred, usableWidth || preferred);
    const total = counts.reduce((sum, count) => sum + count, 0);
    let best = 0;
    for (let columns = 1; columns <= total; columns++) {
        const rows = counts.reduce((sum, count) => sum + Math.ceil(count / columns), 0);
        const size = Math.min(
            (usableWidth - (columns - 1) * 4) / columns,
            (usableHeight - (rows - 1) * 4) / rows,
        );
        best = Math.max(best, size);
    }
    // Manual size remains the baseline; small viewports must never overflow horizontally.
    return Math.max(1, Math.min(usableWidth, Math.max(preferred, Math.floor(best))));
}

export const PHOTO_GRID_HEADER_HEIGHT = 28;

/** Match the grid's 4px gap and horizontal padding, retaining complete rows. */
export function photoGridGeometry(width: number, preferred: number): {columns: number; rowHeight: number} {
    const usable = Math.max(1, width - 8);
    const columns = Math.max(1, Math.floor((usable + 4) / (Math.min(usable, preferred) + 4)));
    return {columns, rowHeight: (usable - (columns - 1) * 4) / columns + 4};
}

export function photoGridWindow(count: number, columns: number, rowHeight: number, top: number, height: number) {
    const rows = Math.ceil(count / columns);
    const first = Math.max(0, Math.min(rows, Math.floor((top - 400) / rowHeight)));
    const last = Math.max(first, Math.min(rows, Math.ceil((top + height + 400) / rowHeight)));
    return {start: first * columns, end: Math.min(count, last * columns), before: first * rowHeight,
        after: (rows - last) * rowHeight, height: rows * rowHeight};
}
