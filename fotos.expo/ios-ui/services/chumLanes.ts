/**
 * CHUM lane source for the expo sender (`FotosMediaStreamService`).
 *
 * Same canonical pattern as the Fire TV side: `onChumStart` lanes attach the
 * lease service, `onChumEnd` lanes detach (revoking their leases), seeded
 * from `getActiveChumSyncOptions()`. Shapes the options into the flat
 * structural `MediaStreamLane` the shared protocol expects — the lane's
 * authenticated `remotePersonId` is the only principal the sender trusts.
 */
import type {ChumSyncOptions} from '@refinio/one.core/lib/chum-sync.js';
import type {MediaStreamLane, MediaStreamLaneSource} from '@refinio/fotos.core/media-stream-protocol';

export interface ExpoChumLaneEvents {
    active(): readonly ChumSyncOptions[];
    onStart(listener: (lane: ChumSyncOptions) => void): () => void;
    onEnd(listener: (lane: ChumSyncOptions) => void): () => void;
}

function toLane(options: ChumSyncOptions): MediaStreamLane | undefined {
    if (!options || typeof options.remotePersonId !== 'string' || options.remotePersonId.length === 0) return undefined;
    if (!options.connection || typeof options.connection.connId !== 'number') return undefined;
    return {
        connectionId: options.connection.connId,
        remotePersonId: options.remotePersonId,
        ...(options.remoteInstanceId !== undefined ? {remoteInstanceId: options.remoteInstanceId} : {}),
        ...(options.routePriority !== undefined ? {routePriority: options.routePriority} : {}),
        addService: options.connection.addService.bind(options.connection),
        removeService: options.connection.removeService.bind(options.connection),
        ...(options.connection.sendWithOptions !== undefined
            ? {sendWithOptions: options.connection.sendWithOptions}
            : {}),
    };
}

/** Shape `onChumStart`/`onChumEnd`/`getActiveChumSyncOptions` into a lane source. */
export function createExpoChumLaneSource(events: ExpoChumLaneEvents): MediaStreamLaneSource<MediaStreamLane> {
    const wrap = (options: ChumSyncOptions): MediaStreamLane | undefined => toLane(options);
    return {
        active(): readonly MediaStreamLane[] {
            const lanes: MediaStreamLane[] = [];
            for (const options of events.active()) {
                const lane = wrap(options);
                if (lane) lanes.push(lane);
            }
            return lanes;
        },
        onStart(listener: (lane: MediaStreamLane) => void): () => void {
            return events.onStart(options => {
                const lane = wrap(options);
                if (lane) listener(lane);
            });
        },
        onEnd(listener: (lane: MediaStreamLane) => void): () => void {
            return events.onEnd(options => {
                const lane = wrap(options);
                if (lane) listener(lane);
            });
        },
    };
}
