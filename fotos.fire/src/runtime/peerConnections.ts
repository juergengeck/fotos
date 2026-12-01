export interface PeerConnectionDemandDeps {
  isReady: () => boolean;
  getOwnerId: () => string | undefined;
  listOtherPersonIds: () => Promise<readonly string[]>;
  getTrustLevel?: (personId: string) => Promise<string | undefined>;
  isConnectionEnabled?: (personId: string) => boolean;
  enableConnectionsToPerson: (personId: string) => Promise<void>;
  onError?: (personId: string, error: unknown) => void;
}

export async function enablePairedPeerConnections(deps: PeerConnectionDemandDeps): Promise<string[]> {
  if (!deps.isReady()) return [];
  const ownerId = deps.getOwnerId();
  const seen = new Set<string>();
  const enabled: string[] = [];
  for (const rawId of await deps.listOtherPersonIds()) {
    const personId = String(rawId ?? '').trim();
    if (!personId || personId === ownerId || seen.has(personId)) continue;
    seen.add(personId);
    if (!deps.isReady()) break;
    try {
      if (deps.getTrustLevel) {
        const trustLevel = await deps.getTrustLevel(personId);
        if (trustLevel === 'ignore') continue;
      }
      if (!deps.isReady()) break;
      if (deps.isConnectionEnabled && !deps.isConnectionEnabled(personId)) continue;
      await deps.enableConnectionsToPerson(personId);
      enabled.push(personId);
    } catch (error) {
      deps.onError?.(personId, error);
    }
  }
  return enabled;
}

export function createPeerConnectionDemander(deps: PeerConnectionDemandDeps) {
  let running: Promise<void> | undefined;
  let rerunRequested = false;

  const schedule = (): Promise<void> => {
    if (!deps.isReady()) return Promise.resolve();
    if (running) {
      rerunRequested = true;
      return running;
    }
    running = (async () => {
      do {
        rerunRequested = false;
        if (!deps.isReady()) break;
        await enablePairedPeerConnections(deps);
      } while (rerunRequested && deps.isReady());
    })().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {schedule};
}
