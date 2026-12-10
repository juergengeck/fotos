import {describe, expect, it} from 'vitest';
import type {ChumSyncOptions} from '@refinio/one.core/lib/chum-sync.js';
import type {Person} from '@refinio/one.core/lib/recipes.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {createExpoChumLaneSource} from './chumLanes';

function connection(connId: number) {
    return {
        promise: Promise.resolve({} as never),
        connId,
        added: [] as number[],
        removed: [] as number[],
        addService(id: number) {
            this.added.push(id);
        },
        removeService(id: number) {
            this.removed.push(id);
        },
        clearServices() {},
        send: async () => true,
        close() {},
        stats: {} as never,
    };
}

function laneOptions(connId: number, remotePersonId: string): ChumSyncOptions {
    return {
        connection: connection(connId),
        localPersonId: 'l'.repeat(64) as SHA256IdHash<Person>,
        remotePersonId: remotePersonId as SHA256IdHash<Person>,
        chumName: 'test',
        localInstanceName: 'local',
        remoteInstanceName: 'remote',
    };
}

describe('expo chum lane source', () => {
    it('shapes authenticated lanes into the flat protocol lane', () => {
        const source = createExpoChumLaneSource({
            active: () => [laneOptions(11, 'p'.repeat(64))],
            onStart: () => () => {},
            onEnd: () => () => {},
        });
        const lanes = source.active();
        expect(lanes).toHaveLength(1);
        expect(lanes[0].connectionId).toBe(11);
        expect(lanes[0].remotePersonId).toBe('p'.repeat(64));
        lanes[0].addService(0x465354, async () => true);
    });

    it('skips anonymous lanes and forwards start/end', () => {
        const starts: Array<(lane: ChumSyncOptions) => void> = [];
        const ends: Array<(lane: ChumSyncOptions) => void> = [];
        const source = createExpoChumLaneSource({
            active: () => [laneOptions(1, '')],
            onStart: listener => {
                starts.push(listener);
                return () => {};
            },
            onEnd: listener => {
                ends.push(listener);
                return () => {};
            },
        });
        expect(source.active()).toHaveLength(0);
        const seen: number[] = [];
        const gone: number[] = [];
        source.onStart(lane => {
            seen.push(lane.connectionId);
        });
        source.onEnd(lane => {
            gone.push(lane.connectionId);
        });
        starts[0](laneOptions(9, ''));
        starts[0](laneOptions(10, 'r'.repeat(64)));
        ends[0](laneOptions(10, 'r'.repeat(64)));
        expect(seen).toEqual([10]);
        expect(gone).toEqual([10]);
    });
});
