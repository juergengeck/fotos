import type Model from '../Model';

export type FotosPairingMode = 'IoP' | 'IoM' | 'unknown';

export interface ParsedFotosPairingInvitation {
  invitationUrl: string;
  mode: FotosPairingMode;
  token: string;
  relayUrl: string;
  publicKey?: string;
}

export interface FotosPairingAcceptResult {
  success: boolean;
  mode?: FotosPairingMode;
  peerId?: string;
  peerName?: string;
  trustedReady?: boolean;
  isKeyMismatch?: boolean;
  error?: string;
}

const PERSON_ID_PATTERN = /^[a-f0-9]{64}$/i;
const FIRE_AUTO_NAME_PATTERN = /^fire-[a-f0-9]{32}(?:@device\.fotos\.one)?$/i;
const TRUST_WAIT_ATTEMPTS = 8;
const TRUST_WAIT_INTERVAL_MS = 100;

function detectModeFromPath(pathname: string): FotosPairingMode {
  const normalized = pathname.toLowerCase().replace(/\/+$/, '');
  if (normalized.endsWith('/invitedevice') || normalized === 'invitedevice') return 'IoM';
  if (normalized.endsWith('/invitepartner') || normalized === 'invitepartner') return 'IoP';
  return 'unknown';
}

function unwrapNestedInvitationUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const nested = parsed.searchParams.get('invitationUrl') ?? parsed.searchParams.get('url');
    if (nested && nested.includes('#')) {
      return nested.trim();
    }
  } catch {
    // Non-URL or relative Expo Router path — check query param manually.
    const queryIndex = trimmed.indexOf('?');
    if (queryIndex !== -1) {
      const hashIndex = trimmed.indexOf('#', queryIndex);
      const queryPart = hashIndex === -1 ? trimmed.slice(queryIndex + 1) : trimmed.slice(queryIndex + 1, hashIndex);
      const params = new URLSearchParams(queryPart);
      const nested = params.get('invitationUrl') ?? params.get('url');
      if (nested && nested.includes('#')) {
        return nested.trim();
      }
    }
  }
  return trimmed;
}

/**
 * Parse a ONE pairing invitation URL from any supported entry point:
 * - https://fotos.one/invites/invitePartner?invited=true#<json>
 * - https://fotos.one/app/invites/invitePartner?invited=true#<json>
 * - fotosone://invites/invitePartner?invited=true#<json>
 * - fotosone://pair-device?invitationUrl=<encoded>
 * - exp+fotos-one://...
 *
 * Returns a canonical https://fotos.one/invites/...#<json> URL suitable for
 * ConnectionPlan.acceptPairingInvitation() while preserving mode and fragment.
 */
export function parseFotosPairingInvitationUrl(rawInput: string): ParsedFotosPairingInvitation | null {
  const candidate = unwrapNestedInvitationUrl(rawInput);
  if (!candidate) return null;

  const hashIndex = candidate.indexOf('#');
  if (hashIndex === -1) return null;

  const beforeHash = candidate.slice(0, hashIndex);
  const rawFragment = candidate.slice(hashIndex + 1);
  if (!rawFragment) return null;

  let decodedPayload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(decodeURIComponent(rawFragment)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    decodedPayload = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const token = typeof decodedPayload.token === 'string' ? decodedPayload.token.trim() : '';
  const relayUrl = typeof decodedPayload.url === 'string' ? decodedPayload.url.trim() : '';
  if (!token || !relayUrl) return null;
  const publicKey = typeof decodedPayload.publicKey === 'string' && decodedPayload.publicKey.trim()
    ? decodedPayload.publicKey.trim()
    : undefined;

  let pathForMode = '';
  let search = '';
  try {
    const parsedUrl = new URL(beforeHash);
    // For custom schemes like fotosone://invites/invitePartner, "invites" is parsed as host
    // and "/invitePartner" as pathname. Combine them when scheme is not http/https.
    if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
      pathForMode = parsedUrl.pathname;
    } else {
      pathForMode = `/${parsedUrl.host}${parsedUrl.pathname}`;
    }
    search = parsedUrl.search;
  } catch {
    const queryIndex = beforeHash.indexOf('?');
    pathForMode = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
    search = queryIndex === -1 ? '' : beforeHash.slice(queryIndex);
  }

  const pathMode = detectModeFromPath(pathForMode);
  const payloadMode: FotosPairingMode =
    decodedPayload.mode === 'IoM' || decodedPayload.mode === 'IoP'
      ? decodedPayload.mode
      : 'unknown';
  const mode: FotosPairingMode = pathMode !== 'unknown' ? pathMode : payloadMode;

  const route = mode === 'IoM' ? '/invites/inviteDevice' : '/invites/invitePartner';
  const canonicalUrl = `https://fotos.one${route}${search || '?invited=true'}#${rawFragment}`;

  return {
    invitationUrl: canonicalUrl,
    mode,
    token,
    relayUrl,
    ...(publicKey ? { publicKey } : {}),
  };
}

export function extractPairingSuccessPeerName(remoteProfile: unknown): string | undefined {
  if (!remoteProfile || typeof remoteProfile !== 'object') return undefined;
  const descriptions = (remoteProfile as { personDescriptions?: unknown }).personDescriptions;
  if (!Array.isArray(descriptions)) return undefined;
  for (const item of descriptions) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { $type$?: unknown; name?: unknown };
    if (record.$type$ === 'PersonName' && typeof record.name === 'string') {
      const normalized = record.name.trim();
      if (normalized && !FIRE_AUTO_NAME_PATTERN.test(normalized)) {
        return normalized;
      }
    }
  }
  return undefined;
}

export function formatPairedPeerDisplayName(
  candidate: string | undefined,
  peerId?: string,
  fallback = 'Fotos Fire TV',
): string {
  const trimmed = candidate?.trim();
  if (!trimmed) return fallback;
  if (peerId && trimmed.toLowerCase() === peerId.toLowerCase()) return fallback;
  if (PERSON_ID_PATTERN.test(trimmed) || FIRE_AUTO_NAME_PATTERN.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export interface PairingAcceptanceModel {
  ownerId?: string;
  connectionPlan?: {
    acceptPairingInvitation?: (request: {
      invitationUrl: string;
      skipLocalKeyCompare?: boolean;
    }) => Promise<{
      success: boolean;
      error?: string;
      isKeyMismatch?: boolean;
    }>;
  };
  connections?: {
    pairing?: {
      onPairingSuccess?: (
        listener: (
          initiatedLocally: boolean,
          localPersonId: string,
          localInstanceId: string,
          remotePersonId: string,
          remoteInstanceId: string,
          token: string,
          remoteProfile?: unknown,
        ) => void,
      ) => () => void;
    };
  };
  listTrustedFotosPeers: () => Promise<Array<{ id: string; name: string }>>;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const inFlightPairings = new WeakMap<object, Map<string, Promise<FotosPairingAcceptResult>>>();
const completedPairings = new WeakMap<object, Map<string, FotosPairingAcceptResult>>();
const MAX_COMPLETED_PAIRINGS_PER_MODEL = 32;

function getTokenMap<T>(store: WeakMap<object, Map<string, T>>, model: object): Map<string, T> {
  let map = store.get(model);
  if (!map) {
    map = new Map();
    store.set(model, map);
  }
  return map;
}

function rememberCompletedPairing(
  model: object,
  token: string,
  result: FotosPairingAcceptResult,
): void {
  const completed = getTokenMap(completedPairings, model);
  if (completed.size >= MAX_COMPLETED_PAIRINGS_PER_MODEL) {
    const oldest = completed.keys().next().value;
    if (oldest !== undefined) completed.delete(oldest);
  }
  completed.set(token, result);
}

export function acceptFotosPairingInvitation(
  model: Pick<Model, 'ownerId' | 'connectionPlan' | 'connections' | 'listTrustedFotosPeers'> | PairingAcceptanceModel,
  rawInvitationUrl: string,
  options?: {
    skipLocalKeyCompare?: boolean;
    trustWaitAttempts?: number;
    trustWaitIntervalMs?: number;
  },
): Promise<FotosPairingAcceptResult> {
  const parsed = parseFotosPairingInvitationUrl(rawInvitationUrl);
  if (!parsed) {
    return Promise.resolve({
      success: false,
      error: 'This QR code is not a valid Fotos pairing invitation.',
    });
  }

  const completed = getTokenMap(completedPairings, model).get(parsed.token);
  if (completed) {
    return Promise.resolve(completed);
  }

  const inFlight = getTokenMap(inFlightPairings, model);
  const existing = inFlight.get(parsed.token);
  if (existing) {
    return existing;
  }

  const attempt = acceptFotosPairingInvitationOnce(model, parsed, options)
    .then(result => {
      if (result.success) {
        rememberCompletedPairing(model, parsed.token, result);
      }
      return result;
    })
    .finally(() => {
      if (inFlight.get(parsed.token) === attempt) {
        inFlight.delete(parsed.token);
      }
    });

  inFlight.set(parsed.token, attempt);
  return attempt;
}

async function acceptFotosPairingInvitationOnce(
  model: Pick<Model, 'ownerId' | 'connectionPlan' | 'connections' | 'listTrustedFotosPeers'> | PairingAcceptanceModel,
  parsed: ParsedFotosPairingInvitation,
  options?: {
    skipLocalKeyCompare?: boolean;
    trustWaitAttempts?: number;
    trustWaitIntervalMs?: number;
  },
): Promise<FotosPairingAcceptResult> {
  const accept = model.connectionPlan?.acceptPairingInvitation;
  if (!accept) {
    return { success: false, error: 'Device pairing is unavailable right now.' };
  }

  let beforePeerIds = new Set<string>();
  const canCaptureFromPairingEvent = typeof model.connections?.pairing?.onPairingSuccess === 'function';
  if (!canCaptureFromPairingEvent) {
    try {
      const existingPeers = await model.listTrustedFotosPeers();
      beforePeerIds = new Set(existingPeers.map(peer => peer.id));
    } catch {
      // Non-fatal fallback only when onPairingSuccess is unavailable.
    }
  }

  let captured: { peerId: string; peerName?: string } | undefined;
  const unsubscribe = model.connections?.pairing?.onPairingSuccess?.(
    (
      initiatedLocally: boolean,
      _localPerson: string,
      _localInstance: string,
      remotePersonId: string,
      _remoteInstance: string,
      token: string,
      remoteProfile?: unknown,
    ) => {
      if (!initiatedLocally) return;
      if (token && String(token) !== parsed.token) return;
      if (typeof remotePersonId === 'string' && PERSON_ID_PATTERN.test(remotePersonId)) {
        captured = {
          peerId: remotePersonId,
          peerName: extractPairingSuccessPeerName(remoteProfile),
        };
      }
    },
  );

  let response: { success: boolean; error?: string; isKeyMismatch?: boolean };
  try {
    response = await accept.call(model.connectionPlan, {
      invitationUrl: parsed.invitationUrl,
      ...(options?.skipLocalKeyCompare ? { skipLocalKeyCompare: true } : {}),
    });
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    unsubscribe?.();
  }

  if (!response.success) {
    return {
      success: false,
      error: response.error || 'Device pairing failed.',
      ...(response.isKeyMismatch ? { isKeyMismatch: true } : {}),
    };
  }

  const isOwnDevice = parsed.mode === 'IoM' || (captured?.peerId !== undefined && captured.peerId === model.ownerId);
  if (isOwnDevice) {
    return {
      success: true,
      mode: 'IoM',
      peerId: captured?.peerId,
      peerName: captured?.peerName,
      trustedReady: true,
    };
  }

  const maxAttempts = options?.trustWaitAttempts ?? TRUST_WAIT_ATTEMPTS;
  const intervalMs = options?.trustWaitIntervalMs ?? TRUST_WAIT_INTERVAL_MS;
  let peerId = captured?.peerId;
  let trustedPeer: { id: string; name: string } | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const trustedPeers = await model.listTrustedFotosPeers();
      if (peerId) {
        trustedPeer = trustedPeers.find(peer => peer.id === peerId);
      } else {
        const newlyAdded = trustedPeers.filter(peer => !beforePeerIds.has(peer.id));
        if (newlyAdded.length === 1) {
          trustedPeer = newlyAdded[0];
          peerId = trustedPeer.id;
        }
      }
      if (trustedPeer) break;
    } catch {
      // Retry while trust caches finish refreshing after pairing.
    }
    if (attempt + 1 < maxAttempts) {
      await delay(intervalMs);
    }
  }

  const peerName = formatPairedPeerDisplayName(
    trustedPeer?.name ?? captured?.peerName,
    peerId,
    'Fotos Fire TV',
  );

  return {
    success: true,
    mode: parsed.mode === 'unknown' ? 'IoP' : parsed.mode,
    peerId,
    peerName,
    trustedReady: Boolean(trustedPeer),
  };
}
