import {compareFotosGalleryItems, type FotosGalleryItem, type FotosMobileGalleryProjection} from './FotosMobileGallery';
import type {FotosTimelineRowDescriptor} from './FotosTimelineScrubberModel';

export type FotosMobileGalleryFilter = 'All' | 'Local' | 'Shared' | 'Albums' | 'People';
export type FotosMobileGalleryRow =
    | {kind: 'day'; id: string; label: string; shortLabel: string}
    | {kind: 'photos'; id: string; items: FotosGalleryItem[]};

export interface FotosMobileGalleryRowOptions {
    filter: FotosMobileGalleryFilter;
    search: string;
    people?: ReadonlyMap<string, string[]>;
    sharedPhotoHashes?: ReadonlySet<string>;
}

const dateLabel = new Intl.DateTimeFormat(undefined, {dateStyle: 'long'});
const shortDayMonth = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short'});
const shortMonthYear = new Intl.DateTimeFormat(undefined, {month: 'short', year: '2-digit'});
const COLUMNS = 3;

let cachedDayLabelsYear = -1;
const dayLabelCache = new Map<number, {day: string; shortLabel: string}>();

function formatCalendarDay(timestamp: number, currentYear: number): {day: string; shortLabel: string} {
    if (cachedDayLabelsYear !== currentYear) {
        dayLabelCache.clear();
        cachedDayLabelsYear = currentYear;
    }
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const key = year * 10000 + date.getMonth() * 100 + date.getDate();
    const cached = dayLabelCache.get(key);
    if (cached) return cached;
    const formatted = {
        day: dateLabel.format(timestamp),
        shortLabel: (year === currentYear ? shortDayMonth : shortMonthYear).format(timestamp),
    };
    if (dayLabelCache.size >= 4000) {
        const oldest = dayLabelCache.keys().next().value;
        if (oldest !== undefined) dayLabelCache.delete(oldest);
    }
    dayLabelCache.set(key, formatted);
    return formatted;
}

interface DayGroup {
    header: Extract<FotosMobileGalleryRow, {kind: 'day'}>;
    photos: FotosGalleryItem[];
    rows: FotosMobileGalleryRow[];
}

/** Group only the page delta, rebuilding photo rows only in days it touches. */
export class FotosMobileGalleryRowsIndex {
    private projection?: FotosMobileGalleryProjection;
    private options?: FotosMobileGalleryRowOptions;
    private groups = new Map<string, DayGroup>();
    private orderedGroups: DayGroup[] = [];
    private daysById = new Map<string, string>();
    private result = {rows: [] as FotosMobileGalleryRow[], timelineRows: [] as FotosTimelineRowDescriptor[]};

    project(projection: FotosMobileGalleryProjection, options: FotosMobileGalleryRowOptions) {
        if (projection === this.projection && options === this.options) return this.result;
        const incremental = options === this.options && projection.previousVersion === this.projection?.version;
        if (!incremental) {
            this.groups.clear();
            this.daysById.clear();
        }
        const changed = incremental ? projection.changed : projection.items;
        const affected = new Set<string>();
        const incomingByDay = new Map<string, FotosGalleryItem[]>();
        const changedIds = new Set(changed.map(item => item.id));
        for (const item of changed) {
            const oldDay = this.daysById.get(item.id);
            if (oldDay !== undefined) {
                affected.add(oldDay);
                this.daysById.delete(item.id);
            }
        }
        for (const day of affected) {
            const group = this.groups.get(day)!;
            group.photos = group.photos.filter(item => !changedIds.has(item.id));
        }
        const query = options.search.trim().toLocaleLowerCase();
        const currentYear = new Date().getFullYear();
        for (const item of changed) {
            if (!matches(item, options, query)) continue;
            const timestamp = item.date ? Date.parse(item.date) : NaN;
            const dated = Number.isFinite(timestamp);
            const formatted = dated ? formatCalendarDay(timestamp, currentYear) : undefined;
            const day = formatted ? formatted.day : 'Undated';
            let group = this.groups.get(day);
            if (!group) {
                const shortLabel = formatted ? formatted.shortLabel : 'Undated';
                group = {header: {kind: 'day', id: `day:${dated ? day : undefined}`, label: day, shortLabel}, photos: [], rows: []};
                this.groups.set(day, group);
            }
            if (incremental) {
                const incoming = incomingByDay.get(day) ?? [];
                incoming.push(item);
                incomingByDay.set(day, incoming);
            } else {
                group.photos.push(item);
            }
            this.daysById.set(item.id, day);
            affected.add(day);
        }
        for (const day of affected) {
            const group = this.groups.get(day)!;
            if (incremental) {
                // projection.changed is already sorted: merge the new page's
                // subsequence with the retained day instead of sorting the day.
                const incoming = incomingByDay.get(day) ?? [];
                const photos: FotosGalleryItem[] = [];
                let index = 0;
                for (const photo of group.photos) {
                    while (index < incoming.length && compareFotosGalleryItems(incoming[index], photo) < 0) {
                        photos.push(incoming[index++]);
                    }
                    photos.push(photo);
                }
                photos.push(...incoming.slice(index));
                group.photos = photos;
            }
            if (!group.photos.length) {
                this.groups.delete(day);
                continue;
            }
            const rows: FotosMobileGalleryRow[] = [group.header];
            for (let offset = 0; offset < group.photos.length; offset += COLUMNS) {
                const items = group.photos.slice(offset, offset + COLUMNS);
                const previous = group.rows[rows.length];
                rows.push(previous?.kind === 'photos' && previous.items.length === items.length
                    && previous.items.every((item, index) => item === items[index])
                    ? previous : {kind: 'photos', id: `row:${items[0].id}`, items});
            }
            group.rows = rows;
        }
        if (incremental) {
            this.orderedGroups = this.orderedGroups.filter(group => !affected.has(group.header.label));
            for (const day of affected) {
                const group = this.groups.get(day);
                if (!group) continue;
                let low = 0;
                let high = this.orderedGroups.length;
                while (low < high) {
                    const middle = (low + high) >>> 1;
                    if (compareFotosGalleryItems(this.orderedGroups[middle].photos[0], group.photos[0]) < 0) low = middle + 1;
                    else high = middle;
                }
                this.orderedGroups.splice(low, 0, group);
            }
        } else {
            this.orderedGroups = [...this.groups.values()];
        }
        this.result = {
            rows: this.orderedGroups.flatMap(group => group.rows),
            // A run describes all photo rows in a day without visiting every row.
            timelineRows: this.orderedGroups.flatMap(group => [group.header, {kind: 'photos' as const, count: group.rows.length - 1}]),
        };
        this.options = options;
        this.projection = projection;
        return this.result;
    }
}

function matches(item: FotosGalleryItem, options: FotosMobileGalleryRowOptions, query: string): boolean {
    const {filter, sharedPhotoHashes, people} = options;
    if (filter === 'Shared') {
        if (!sharedPhotoHashes?.has(item.entry?.contentHash ?? item.id)) return false;
    } else if ((filter === 'Local' && !item.asset && !item.localAssetId) || (filter === 'Albums' && !item.albums.length)
        || (filter === 'People' && !item.entry?.faceCount)) return false;
    return !query || [
        item.name, item.entry?.folderPath, item.entry?.exifCamera, item.entry?.exifLens,
        item.date, ...(item.entry?.mediaSubtypes ?? []), ...(item.entry?.tags ?? []), ...item.albums,
        ...(people?.get(item.id) ?? []),
    ].some(value => value?.toLocaleLowerCase().includes(query));
}
