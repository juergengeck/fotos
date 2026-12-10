import {describe, expect, it} from 'vitest';
import {
    createMemoryByteSliceSource,
    handleRequestHead,
    issueLease,
    type RangeServerNativeContract,
    type RangeServerStore,
} from './range-server.js';

const token64 = 'c'.repeat(64);

describe('range-server native contract', () => {
    it('serves a 206 slice through the memory source end to end', async () => {
        const bytes = Uint8Array.from({length: 256}, (_, index) => index & 0xff);
        const source = createMemoryByteSliceSource(bytes);
        const lease = issueLease(bytes.byteLength, 'video/mp4', {now: 1000});
        const store: RangeServerStore = {findLease: candidate => candidate === lease.token ? lease : undefined};
        const {response} = handleRequestHead(
            `GET /?lease=${lease.token} HTTP/1.1\r\nRange: bytes=10-19\r\n\r\n`, store, 1000);
        expect(response.status).toBe(206);
        expect(response.read).toEqual({start: 10, end: 19});
        const slice = await source.readBytes(response.read!.start, response.read!.end);
        expect(slice).toEqual(bytes.slice(10, 20));
    });

    it('rejects out-of-bounds slices without reading', async () => {
        const source = createMemoryByteSliceSource(new Uint8Array(16));
        await expect(source.readBytes(0, 16)).rejects.toThrow(RangeError);
        await expect(source.readBytes(10, 5)).rejects.toThrow(RangeError);
    });

    it('a loopback contract fake honors serve/revoke idempotency', async () => {
        const live = new Map<number, string>();
        let nextPort = 8000;
        const contract: RangeServerNativeContract = {
            async serve(leaseToken: string, _mime: string, _byteSize: number) {
                const port = nextPort++;
                live.set(port, leaseToken);
                return {port, url: `http://127.0.0.1:${port}/?lease=${leaseToken}`};
            },
            async revoke(port: number) {
                live.delete(port);
            },
        };
        const served = await contract.serve(token64, 'video/mp4', 1024);
        expect(served.url).toContain(`?lease=${token64}`);
        expect(live.has(served.port)).toBe(true);
        await contract.revoke(served.port);
        await contract.revoke(served.port);
        expect(live.has(served.port)).toBe(false);
    });
});
