import {beforeEach, describe, expect, it, vi} from 'vitest';
import {issueLease, type RangeLease} from '@refinio/fotos.core/range-server';
import {createNativeRangeServer, type FotosRangeServerNativeModule} from './nativeRangeServer';

const bytes = Uint8Array.from({length: 256}, (_, index) => index & 0xff);

function utf8ToBase64(text: string): string {
    return Buffer.from(text, 'utf8').toString('base64');
}

function base64ToBytes(base64: string): Uint8Array {
    return new Uint8Array(Buffer.from(base64, 'base64'));
}

function utf8Head(target: string, range?: string): string {
    return utf8ToBase64(`GET ${target} HTTP/1.1\r\n${range ? `Range: ${range}\r\n` : ''}\r\n`);
}

function makeNative() {
    const listeners: Array<(event: {port: number; connectionId: number; head: string}) => void> = [];
    const responded: Array<{port: number; connectionId: number; head: string; body?: string}> = [];
    const respondedFiles: Array<{port: number; connectionId: number; head: string; fileUri: string; start: number; end: number}> = [];
    const revoked: number[] = [];
    let nextPort = 9000;
    const native: FotosRangeServerNativeModule = {
        serve: async () => {
            const port = nextPort++;
            return {port, url: `http://192.168.178.42:${port}/`};
        },
        respond: async (port, connectionId, head, body) => {
            responded.push({port, connectionId, head, body});
        },
        respondFile: async (port, connectionId, head, fileUri, start, end) => {
            respondedFiles.push({port, connectionId, head, fileUri, start, end});
        },
        revoke: async (port: number) => {
            revoked.push(port);
        },
        addListener: (_event, listener) => {
            listeners.push(listener);
            return {remove: () => {}};
        },
    };
    return {native, listeners, responded, respondedFiles, revoked};
}

function makeAdapter(resolveFileUri?: (token: string) => string | undefined) {
    const {native, listeners, responded, respondedFiles, revoked} = makeNative();
    const lease: RangeLease = issueLease(bytes.byteLength, 'video/mp4', {now: Date.now()});
    const store = {findLease: (candidate: string) => candidate === lease.token ? lease : undefined};
    const readBytes = vi.fn(async (_token: string, start: number, end: number) => bytes.slice(start, end + 1));
    const adapter = createNativeRangeServer(native, store, readBytes, resolveFileUri);
    return {adapter, native, listeners, responded, respondedFiles, revoked, lease, readBytes};
}

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('native range server adapter', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('serves a 206 slice with exact bytes and scoped port', async () => {
        const {adapter, listeners, responded, lease} = makeAdapter();
        const {port, url} = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        expect(url).toBe(`http://192.168.178.42:${port}/?lease=${lease.token}`);
        listeners.forEach(listener => listener({port, connectionId: 1, head: utf8Head(`/?lease=${lease.token}`, 'bytes=10-19')}));
        await flush();
        expect(responded).toHaveLength(1);
        const [response] = responded;
        expect(response.port).toBe(port);
        expect(response.connectionId).toBe(1);
        const head = Buffer.from(response.head, 'base64').toString('utf8');
        expect(head).toContain('206 Partial Content');
        expect(head).toContain('bytes 10-19/256');
        expect(base64ToBytes(response.body!)).toEqual(bytes.slice(10, 20));
        await adapter.revoke(port);
        adapter.dispose();
    });

    it('streams file-backed leases natively via respondFile without calling readBytes', async () => {
        const {adapter, listeners, responded, respondedFiles, lease, readBytes} = makeAdapter(
            token => token === lease.token ? 'file:///tmp/movie.mp4' : undefined,
        );
        const {port} = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        listeners.forEach(listener => listener({port, connectionId: 7, head: utf8Head(`/?lease=${lease.token}`, 'bytes=0-')}));
        await flush();
        expect(readBytes).not.toHaveBeenCalled();
        expect(responded).toHaveLength(0);
        expect(respondedFiles).toHaveLength(1);
        expect(respondedFiles[0]).toMatchObject({
            port,
            connectionId: 7,
            fileUri: 'file:///tmp/movie.mp4',
            start: 0,
            end: 255,
        });
        const head = Buffer.from(respondedFiles[0].head, 'base64').toString('utf8');
        expect(head).toContain('206 Partial Content');
        expect(head).toContain('bytes 0-255/256');
        adapter.dispose();
    });

    it('answers 404 for unknown tokens with no body', async () => {
        const {adapter, listeners, responded, lease} = makeAdapter();
        const {port} = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        listeners.forEach(listener => listener({port, connectionId: 2, head: utf8Head('/?lease=' + 'f'.repeat(64))}));
        await flush();
        expect(responded).toHaveLength(1);
        expect(responded[0].port).toBe(port);
        const head = Buffer.from(responded[0].head, 'base64').toString('utf8');
        expect(head).toContain('404');
        expect(responded[0].body).toBeUndefined();
        adapter.dispose();
    });

    it('answers 410 once the lease is revoked', async () => {
        const {adapter, listeners, responded, lease} = makeAdapter();
        const {port} = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        lease.revoked = true;
        listeners.forEach(listener => listener({port, connectionId: 3, head: utf8Head(`/?lease=${lease.token}`)}));
        await flush();
        const head = Buffer.from(responded[0].head, 'base64').toString('utf8');
        expect(head).toContain('410');
        expect(responded[0].body).toBeUndefined();
        adapter.dispose();
    });

    it('answers 400 for malformed heads', async () => {
        const {adapter, listeners, responded, lease} = makeAdapter();
        const {port} = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        listeners.forEach(listener => listener({port, connectionId: 4, head: utf8ToBase64('NOT HTTP AT ALL')}));
        await flush();
        const head = Buffer.from(responded[0].head, 'base64').toString('utf8');
        expect(head).toContain('400');
        adapter.dispose();
    });

    it('revokes the native listener', async () => {
        const {adapter, native, revoked, lease} = makeAdapter();
        const served = await adapter.serve(lease.token, 'video/mp4', bytes.byteLength);
        await adapter.revoke(served.port);
        expect(revoked).toEqual([served.port]);
        expect(native).toBeDefined();
        adapter.dispose();
    });
});
