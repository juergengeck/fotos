import dgram from 'node:dgram';
import os from 'node:os';
import type { LanPeerInfo } from '../../shared/ipc-types.js';

const DISCOVERY_PORT = 49497;
const BEACON_INTERVAL_MS = 5000;
const PEER_TTL_MS = 18_000;

interface BeaconPacket {
  type: 'fotos-cube-beacon';
  id: string;
  deviceName: string;
  platform: string;
  rangePort: number | null;
  ownerPrefix: string | null;
}

export class LanDiscoveryService {
  private socket: dgram.Socket | null = null;
  private beaconTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private readonly peers = new Map<string, LanPeerInfo>();
  private readonly listeners = new Set<(peers: LanPeerInfo[]) => void>();
  private readonly getBeaconInfo: () => Omit<BeaconPacket, 'type'>;

  constructor(getBeaconInfo: () => Omit<BeaconPacket, 'type'>) {
    this.getBeaconInfo = getBeaconInfo;
  }

  onPeersChange(listener: (peers: LanPeerInfo[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getPeers(): LanPeerInfo[] {
    return Array.from(this.peers.values()).sort((a, b) => a.deviceName.localeCompare(b.deviceName));
  }

  async start(): Promise<void> {
    if (this.socket) return;

    try {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = socket;

      socket.on('error', (error) => {
        console.warn('[LanDiscovery] UDP socket warning:', error.message);
      });

      socket.on('message', (msg, rinfo) => {
        this.handleMessage(msg, rinfo.address);
      });

      await new Promise<void>((resolve) => {
        socket.bind(DISCOVERY_PORT, () => {
          try {
            socket.setBroadcast(true);
          } catch {
            // Broadcast optional in restricted sandboxes
          }
          resolve();
        });
      });

      this.broadcastOnce();
      this.beaconTimer = setInterval(() => this.broadcastOnce(), BEACON_INTERVAL_MS);
      this.pruneTimer = setInterval(() => this.pruneExpired(), BEACON_INTERVAL_MS);
    } catch (error) {
      console.warn('[LanDiscovery] Disabled:', error instanceof Error ? error.message : String(error));
      this.stop();
    }
  }

  stop(): void {
    if (this.beaconTimer) {
      clearInterval(this.beaconTimer);
      this.beaconTimer = null;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors
      }
      this.socket = null;
    }
    this.peers.clear();
  }

  private broadcastOnce(): void {
    if (!this.socket) return;
    const info = this.getBeaconInfo();
    const payload = Buffer.from(JSON.stringify({ type: 'fotos-cube-beacon', ...info }), 'utf8');
    const targets = new Set<string>(['255.255.255.255']);
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.family === 'IPv4' && !entry.internal && entry.netmask) {
          const bcast = computeBroadcastAddress(entry.address, entry.netmask);
          if (bcast) targets.add(bcast);
        }
      }
    }

    for (const address of targets) {
      this.socket.send(payload, DISCOVERY_PORT, address, () => {
        // Best-effort LAN beacon
      });
    }
  }

  private handleMessage(msg: Buffer, address: string): void {
    try {
      const parsed = JSON.parse(msg.toString('utf8')) as Partial<BeaconPacket>;
      if (parsed.type !== 'fotos-cube-beacon' || !parsed.id || !parsed.deviceName) {
        return;
      }
      const self = this.getBeaconInfo();
      if (parsed.id === self.id) {
        return;
      }

      const previous = this.peers.get(parsed.id);
      const next: LanPeerInfo = {
        id: parsed.id,
        deviceName: parsed.deviceName,
        platform: parsed.platform ?? 'unknown',
        address,
        rangePort: typeof parsed.rangePort === 'number' ? parsed.rangePort : null,
        ownerPrefix: parsed.ownerPrefix ?? null,
        lastSeenAt: Date.now(),
      };
      this.peers.set(parsed.id, next);

      if (
        !previous ||
        previous.deviceName !== next.deviceName ||
        previous.address !== next.address ||
        previous.rangePort !== next.rangePort
      ) {
        this.emitPeers();
      }
    } catch {
      // Ignore unrelated UDP datagrams
    }
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - PEER_TTL_MS;
    let changed = false;
    for (const [id, peer] of this.peers.entries()) {
      if (peer.lastSeenAt < cutoff) {
        this.peers.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emitPeers();
    }
  }

  private emitPeers(): void {
    const snapshot = this.getPeers();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

function computeBroadcastAddress(ip: string, netmask: string): string | null {
  const ipParts = ip.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (ipParts.length !== 4 || maskParts.length !== 4) return null;
  if (ipParts.some(Number.isNaN) || maskParts.some(Number.isNaN)) return null;
  return ipParts.map((octet, index) => (octet | (~maskParts[index] & 0xff)) & 0xff).join('.');
}
