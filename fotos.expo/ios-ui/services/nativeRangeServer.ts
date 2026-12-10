/**
 * JS adapter: Expo `FotosRangeServer` native module <-> shared range core.
 *
 * The native module owns TCP only (accept loopback / private-LAN remotes,
 * read one bounded head, stream either a small response or a native file
 * range directly from FileHandle/RandomAccessFile in 64 KiB chunks, close).
 * Every protocol decision stays in TypeScript: `handleRequestHead` from
 * `@refinio/fotos.core/range-server` against the sender's lease store.
 *
 * Zero-copy path: when `resolveFileUri(token)` returns a local file URI and
 * `native.respondFile` is available, media bytes never cross the JS bridge.
 *
 * Fail-closed: unknown/revoked/expired tokens answer 404/410 with no body;
 * a slice that cannot be read answers 410; any unexpected failure answers
 * 400. The native side drops unanswered connections after its own timeout.
 */
import {
    buildResponseHead,
    extractLeaseToken,
    handleRequestHead,
    parseRequestHead,
    type RangeServerNativeContract,
    type RangeServerStore,
    type ReadBytes,
} from '@refinio/fotos.core/range-server';

export interface FotosRangeServerHeadEvent {
    port: number;
    connectionId: number;
    /** Base64-encoded request head bytes. */
    head: string;
}

export interface FotosRangeServerNativeModule {
    serve(): Promise<{port: number; url: string}>;
    respond(port: number, connectionId: number, head: string, body?: string): Promise<void>;
    respondFile?(
        port: number,
        connectionId: number,
        head: string,
        fileUri: string,
        start: number,
        end: number,
    ): Promise<void>;
    revoke(port: number): Promise<void>;
    addListener(
        event: 'onConnectionHead',
        listener: (event: FotosRangeServerHeadEvent) => void,
    ): {remove(): void};
}

const READ_WINDOW_BYTES = 64 * 1024;

/** Request heads are ASCII HTTP: one byte per char. */
function base64ToString(base64: string): string {
    if (typeof atob !== 'function') throw new Error('Range server requires globalThis.atob');
    return atob(base64);
}

function headToBase64(head: string): string {
    return bytesToBase64(new TextEncoder().encode(head));
}

function bytesToBase64(bytes: Uint8Array): string {
    if (typeof btoa !== 'function') throw new Error('Range server requires globalThis.btoa');
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

export function createNativeRangeServer(
    native: FotosRangeServerNativeModule,
    store: RangeServerStore,
    readBytes: ReadBytes,
    resolveFileUri?: (token: string) => string | undefined,
): RangeServerNativeContract & {dispose(): void} {
    const ports = new Set<number>();
    const subscription = native.addListener('onConnectionHead', event => {
        void answer(native, store, readBytes, resolveFileUri, event).catch(() => {
            // Fail-closed: the native side drops unanswered connections.
        });
    });
    return {
        async serve(leaseToken: string) {
            const {port, url} = await native.serve();
            ports.add(port);
            const separator = url.includes('?') ? '&' : '?';
            return {port, url: `${url}${separator}lease=${encodeURIComponent(leaseToken)}`};
        },
        async revoke(port: number) {
            ports.delete(port);
            await native.revoke(port);
        },
        dispose() {
            subscription.remove();
        },
    };
}

async function answer(
    native: FotosRangeServerNativeModule,
    store: RangeServerStore,
    readBytes: ReadBytes,
    resolveFileUri: ((token: string) => string | undefined) | undefined,
    event: FotosRangeServerHeadEvent,
): Promise<void> {
    const fail = async (status: 400 | 404 | 410 | 416, headers: Record<string, string>): Promise<void> => {
        await native.respond(event.port, event.connectionId, headToBase64(buildResponseHead(status, headers)));
    };
    let rawHead: string;
    try {
        rawHead = base64ToString(event.head);
    } catch {
        await fail(400, {'Content-Length': '0'});
        return;
    }
    const {response, head} = handleRequestHead(rawHead, store);
    if (!response.read) {
        await native.respond(event.port, event.connectionId, headToBase64(head));
        return;
    }
    const parsed = parseRequestHead(rawHead);
    const token = parsed ? extractLeaseToken(parsed) : undefined;
    if (!token) {
        await fail(404, {'Content-Length': '0'});
        return;
    }
    const {start, end} = response.read;
    const fileUri = resolveFileUri?.(token);
    if (fileUri && typeof native.respondFile === 'function') {
        try {
            await native.respondFile(event.port, event.connectionId, headToBase64(head), fileUri, start, end);
            return;
        } catch {
            await fail(410, {'Content-Length': '0'});
            return;
        }
    }
    const chunks: Uint8Array[] = [];
    try {
        for (let offset = start; offset <= end; offset += READ_WINDOW_BYTES) {
            chunks.push(await readBytes(token, offset, Math.min(offset + READ_WINDOW_BYTES - 1, end)));
        }
    } catch {
        await fail(410, {'Content-Length': '0'});
        return;
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const body = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
        body.set(chunk, at);
        at += chunk.length;
    }
    await native.respond(event.port, event.connectionId, headToBase64(head), bytesToBase64(body));
}
