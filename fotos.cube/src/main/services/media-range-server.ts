import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import {
  handleRequestHead,
  isLeaseLive,
  issueLease,
  RANGE_SERVER_MAX_HEAD_BYTES,
  type RangeLease,
} from '@refinio/fotos.core/range-server';

interface LeasedFileEntry {
  lease: RangeLease;
  filePath: string;
}

const STREAM_CHUNK_BYTES = 64 * 1024;
const HEADER_TERMINATOR = Buffer.from('\r\n\r\n');

function detectLanIPv4(): string | null {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return entry.address;
      }
    }
  }
  return null;
}

/**
 * Ephemeral HTTP/1.1 byte-range media server built on @refinio/fotos.core/range-server.
 * Streams requested byte slices straight from disk with zero full-file copies in memory.
 */
export class FotosMediaRangeServer {
  private server: net.Server | null = null;
  private port: number | null = null;
  private readonly host: string;
  private readonly leasesByToken = new Map<string, LeasedFileEntry>();
  private readonly tokenByPathKey = new Map<string, string>();
  private readonly activeSockets = new Set<net.Socket>();

  constructor(options?: { host?: string }) {
    this.host = options?.host ?? '127.0.0.1';
  }

  getPort(): number | null {
    return this.port;
  }

  getBaseUrl(): string | null {
    if (this.port === null) return null;
    const host = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    return `http://${host}:${this.port}`;
  }

  getLanUrl(): string | null {
    if (this.port === null) return null;
    const lanIp = detectLanIPv4();
    if (!lanIp) return null;
    return `http://${lanIp}:${this.port}`;
  }

  async start(): Promise<number> {
    if (this.server && this.port !== null) {
      return this.port;
    }

    const server = net.createServer((socket) => {
      this.handleConnection(socket);
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, this.host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to bind ephemeral range-server port'));
          return;
        }
        this.port = addr.port;
        resolve();
      });
    });

    return this.port!;
  }

  /**
   * Issue or reuse a live capability-leased byte-range URL for a local file.
   */
  leaseFile(filePath: string, mime: string, options?: { ttlMs?: number }): string {
    if (this.port === null) {
      throw new Error('Range server is not started');
    }

    const stats = fs.statSync(filePath);
    const cacheKey = `${filePath}|${stats.size}|${stats.mtimeMs}|${mime}`;
    const existingToken = this.tokenByPathKey.get(cacheKey);
    if (existingToken) {
      const existing = this.leasesByToken.get(existingToken);
      if (existing && isLeaseLive(existing.lease)) {
        return `${this.getBaseUrl()}/media?lease=${existing.lease.token}`;
      }
      this.tokenByPathKey.delete(cacheKey);
      this.leasesByToken.delete(existingToken);
    }

    const lease = issueLease(stats.size, mime, options);
    this.leasesByToken.set(lease.token, { lease, filePath });
    this.tokenByPathKey.set(cacheKey, lease.token);
    this.pruneExpiredLeases();

    return `${this.getBaseUrl()}/media?lease=${lease.token}`;
  }

  revokeAll(): void {
    for (const entry of this.leasesByToken.values()) {
      entry.lease.revoked = true;
    }
    this.leasesByToken.clear();
    this.tokenByPathKey.clear();
  }

  async stop(): Promise<void> {
    this.revokeAll();
    for (const socket of this.activeSockets) {
      socket.destroy();
    }
    this.activeSockets.clear();

    const server = this.server;
    this.server = null;
    this.port = null;
    if (!server) return;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private pruneExpiredLeases(): void {
    const now = Date.now();
    for (const [token, entry] of this.leasesByToken.entries()) {
      if (!isLeaseLive(entry.lease, now)) {
        this.leasesByToken.delete(token);
      }
    }
  }

  private handleConnection(socket: net.Socket): void {
    this.activeSockets.add(socket);
    socket.setTimeout(10_000);
    socket.on('timeout', () => socket.destroy());
    socket.on('close', () => this.activeSockets.delete(socket));
    socket.on('error', () => {
      // Ignore client abort / EPIPE
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let handled = false;

    const onData = (chunk: Buffer) => {
      if (handled) return;
      totalBytes += chunk.length;
      if (totalBytes > RANGE_SERVER_MAX_HEAD_BYTES) {
        handled = true;
        socket.removeListener('data', onData);
        const { head } = handleRequestHead('x'.repeat(RANGE_SERVER_MAX_HEAD_BYTES + 1), {
          findLease: () => undefined,
        });
        socket.end(head);
        return;
      }

      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const terminatorIdx = combined.indexOf(HEADER_TERMINATOR);
      if (terminatorIdx < 0) return;

      handled = true;
      socket.removeListener('data', onData);

      const rawHead = combined.subarray(0, terminatorIdx + HEADER_TERMINATOR.length).toString('latin1');
      let matchedEntry: LeasedFileEntry | undefined;

      const { response, head } = handleRequestHead(rawHead, {
        findLease: (token) => {
          const found = this.leasesByToken.get(token);
          matchedEntry = found;
          return found?.lease;
        },
      });

      socket.write(head);

      if (!response.read || !matchedEntry) {
        socket.end();
        return;
      }

      const stream = fs.createReadStream(matchedEntry.filePath, {
        start: response.read.start,
        end: response.read.end,
        highWaterMark: STREAM_CHUNK_BYTES,
      });

      stream.on('error', () => {
        socket.destroy();
      });

      socket.on('close', () => {
        stream.destroy();
      });

      stream.pipe(socket);
    };

    socket.on('data', onData);
  }
}
