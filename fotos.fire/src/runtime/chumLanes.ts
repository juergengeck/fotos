/**
 * CHUM lane source for the Fire TV stream-lease client.
 *
 * The canonical ONE pattern (`LiveStreamSignaling` in `vger.core`) attaches
 * services to `onChumStart` lanes and detaches on `onChumEnd`, seeding from
 * `getActiveChumSyncOptions()`. This adapter shapes those options into the
 * structural `MediaStreamLane` the shared lease protocol expects, so the TV
 * never trusts a peer id carried in a message body — only the lane's
 * authenticated `remotePersonId`.
 */
import type {StreamLane} from './streamClient';

interface LaneSource<TLane> {
  active(): readonly TLane[];
  onStart(listener: (lane: TLane) => void): () => void;
  onEnd(listener: (lane: TLane) => void): () => void;
}

export interface ChumLaneConnection {
    readonly connId: number;
    addService(id: number, handler: (message: unknown) => Promise<unknown>): void;
    removeService(id: number): void;
    sendWithOptions?: (
        options: {responseMode?: string; timeoutMs?: number; signal?: AbortSignal},
        type: number,
        ...args: readonly unknown[]
    ) => Promise<unknown>;
}

export interface ChumLaneOptions {
    readonly connection: ChumLaneConnection;
    readonly remotePersonId: string;
    readonly remoteInstanceId?: string;
    readonly routePriority?: number;
}

export interface ChumLaneEvents {
    active(): readonly ChumLaneOptions[];
    onStart(listener: (lane: ChumLaneOptions) => void): () => void;
    onEnd(listener: (lane: ChumLaneOptions) => void): () => void;
}

function toLane(options: ChumLaneOptions): StreamLane | undefined {
    if (!options || typeof options.remotePersonId !== 'string' || options.remotePersonId.length === 0) return undefined;
    if (!options.connection || typeof options.connection.connId !== 'number') return undefined;
    return {
        connectionId: options.connection.connId,
        instanceId: options.remoteInstanceId ?? String(options.connection.connId),
        peerPersonId: options.remotePersonId,
        ...(options.routePriority !== undefined ? {routePriority: options.routePriority} : {}),
        connection: {
            connectionId: options.connection.connId,
            sendWithOptions: options.connection.sendWithOptions,
            addService: options.connection.addService.bind(options.connection),
            removeService: options.connection.removeService.bind(options.connection),
        },
    };
}

/** Shape `onChumStart`/`onChumEnd`/`getActiveChumSyncOptions` into a lane source. */
export function createChumLaneSource(events: ChumLaneEvents): LaneSource<StreamLane> {
    const wrap = (options: ChumLaneOptions): StreamLane | undefined => toLane(options);
    return {
        active(): readonly StreamLane[] {
            const lanes: StreamLane[] = [];
            for (const options of events.active()) {
                const lane = wrap(options);
                if (lane) lanes.push(lane);
            }
            return lanes;
        },
        onStart(listener: (lane: StreamLane) => void): () => void {
            return events.onStart(options => {
                const lane = wrap(options);
                if (lane) listener(lane);
            });
        },
        onEnd(listener: (lane: StreamLane) => void): () => void {
            return events.onEnd(options => {
                const lane = wrap(options);
                if (lane) listener(lane);
            });
        },
    };
}
