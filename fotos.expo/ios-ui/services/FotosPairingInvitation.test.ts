import { describe, expect, it, vi } from 'vitest';
import {
  acceptFotosPairingInvitation,
  formatPairedPeerDisplayName,
  parseFotosPairingInvitationUrl,
} from './FotosPairingInvitation';

const OWNER_ID = 'a'.repeat(64);
const TV_PEER_ID = 'b'.repeat(64);
const SAMPLE_PAYLOAD = {
  token: 'fire-tv-token-42',
  publicKey: 'c'.repeat(64),
  url: 'wss://api.glue.one/comm',
};
const ENCODED_FRAGMENT = encodeURIComponent(JSON.stringify(SAMPLE_PAYLOAD));

describe('parseFotosPairingInvitationUrl', () => {
  it('parses https partner invitations from Fire TV', () => {
    const url = `https://fotos.one/invites/invitePartner?invited=true&connectionMode=primed#${ENCODED_FRAGMENT}`;
    const parsed = parseFotosPairingInvitationUrl(url);
    expect(parsed).toEqual({
      invitationUrl: url,
      mode: 'IoP',
      token: SAMPLE_PAYLOAD.token,
      relayUrl: SAMPLE_PAYLOAD.url,
      publicKey: SAMPLE_PAYLOAD.publicKey,
    });
  });

  it('normalizes /app/invites and fotosone:// deep links while preserving fragment and mode', () => {
    const appPathUrl = `https://fotos.one/app/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`;
    const schemeUrl = `fotosone://invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`;
    const nestedUrl = `fotosone://pair-device?invitationUrl=${encodeURIComponent(schemeUrl)}`;

    for (const candidate of [appPathUrl, schemeUrl, nestedUrl]) {
      const parsed = parseFotosPairingInvitationUrl(candidate);
      expect(parsed?.mode).toBe('IoP');
      expect(parsed?.token).toBe(SAMPLE_PAYLOAD.token);
      expect(parsed?.invitationUrl).toBe(
        `https://fotos.one/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`,
      );
    }
  });

  it('detects IoM device invitations across schemes', () => {
    const parsed = parseFotosPairingInvitationUrl(
      `fotosone://invites/inviteDevice?invited=true#${ENCODED_FRAGMENT}`,
    );
    expect(parsed?.mode).toBe('IoM');
    expect(parsed?.invitationUrl).toBe(
      `https://fotos.one/invites/inviteDevice?invited=true#${ENCODED_FRAGMENT}`,
    );
  });

  it('rejects non-invitation URLs and malformed fragments', () => {
    expect(parseFotosPairingInvitationUrl('https://fotos.one/')).toBeNull();
    expect(parseFotosPairingInvitationUrl('fotosone://share-selection?batchId=123')).toBeNull();
    expect(parseFotosPairingInvitationUrl('https://fotos.one/invites/invitePartner#not-json')).toBeNull();
    expect(parseFotosPairingInvitationUrl('https://fotos.one/invites/invitePartner#%7B%22token%22%3A%22only%22%7D')).toBeNull();
  });
});

describe('formatPairedPeerDisplayName', () => {
  it('replaces raw hashes and auto-generated fire device emails with a friendly TV label', () => {
    expect(formatPairedPeerDisplayName('Fotos Fire TV', TV_PEER_ID)).toBe('Fotos Fire TV');
    expect(formatPairedPeerDisplayName(TV_PEER_ID, TV_PEER_ID)).toBe('Fotos Fire TV');
    expect(formatPairedPeerDisplayName(`Fire-${'1'.repeat(32)}`, TV_PEER_ID)).toBe('Fotos Fire TV');
    expect(formatPairedPeerDisplayName(`fire-${'1'.repeat(32)}@device.fotos.one`, TV_PEER_ID)).toBe('Fotos Fire TV');
    expect(formatPairedPeerDisplayName(undefined, TV_PEER_ID)).toBe('Fotos Fire TV');
  });
});

describe('acceptFotosPairingInvitation', () => {
  it('captures the paired Fire TV peerId and waits for trusted peer visibility', async () => {
    let pairingListener: ((...args: any[]) => void) | undefined;
    let trustCalls = 0;

    const model = {
      ownerId: OWNER_ID,
      connections: {
        pairing: {
          onPairingSuccess: (listener: (...args: any[]) => void) => {
            pairingListener = listener;
            return () => {
              pairingListener = undefined;
            };
          },
        },
      },
      connectionPlan: {
        acceptPairingInvitation: vi.fn(async () => {
          pairingListener?.(
            true,
            OWNER_ID,
            'local-inst',
            TV_PEER_ID,
            'tv-inst',
            SAMPLE_PAYLOAD.token,
            { personDescriptions: [{ $type$: 'PersonName', name: 'Fotos Fire TV' }] },
          );
          return { success: true };
        }),
      },
      listTrustedFotosPeers: vi.fn(async () => {
        trustCalls += 1;
        return trustCalls >= 3 ? [{ id: TV_PEER_ID, name: 'Fotos Fire TV' }] : [];
      }),
    };

    const result = await acceptFotosPairingInvitation(
      model,
      `fotosone://invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`,
      { trustWaitAttempts: 5, trustWaitIntervalMs: 1 },
    );

    expect(model.connectionPlan.acceptPairingInvitation).toHaveBeenCalledWith({
      invitationUrl: `https://fotos.one/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`,
    });
    expect(result).toEqual({
      success: true,
      mode: 'IoP',
      peerId: TV_PEER_ID,
      peerName: 'Fotos Fire TV',
      trustedReady: true,
    });
    expect(pairingListener).toBeUndefined();
  });

  it('propagates key mismatch errors so the user can explicitly confirm retry', async () => {
    const model = {
      ownerId: OWNER_ID,
      connectionPlan: {
        acceptPairingInvitation: vi.fn(async () => ({
          success: false,
          error: 'Key does not match your previous visit',
          isKeyMismatch: true,
        })),
      },
      listTrustedFotosPeers: vi.fn(async () => []),
    };

    const result = await acceptFotosPairingInvitation(
      model,
      `https://fotos.one/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`,
      { trustWaitAttempts: 1, trustWaitIntervalMs: 1 },
    );

    expect(result).toEqual({
      success: false,
      error: 'Key does not match your previous visit',
      isKeyMismatch: true,
    });
  });

  it('coalesces concurrent attempts for the same token so only one live pairing connection opens', async () => {
    let pairingListener: ((...args: any[]) => void) | undefined;
    let resolveAccept!: (value: { success: boolean }) => void;
    const acceptPromise = new Promise<{ success: boolean }>(resolve => {
      resolveAccept = resolve;
    });

    const model = {
      ownerId: OWNER_ID,
      connections: {
        pairing: {
          onPairingSuccess: (listener: (...args: any[]) => void) => {
            pairingListener = listener;
            return () => {
              pairingListener = undefined;
            };
          },
        },
      },
      connectionPlan: {
        acceptPairingInvitation: vi.fn(async () => {
          const result = await acceptPromise;
          pairingListener?.(
            true,
            OWNER_ID,
            'local-inst',
            TV_PEER_ID,
            'tv-inst',
            SAMPLE_PAYLOAD.token,
            { personDescriptions: [{ $type$: 'PersonName', name: 'Fotos Fire TV' }] },
          );
          return result;
        }),
      },
      listTrustedFotosPeers: vi.fn(async () => [{ id: TV_PEER_ID, name: 'Fotos Fire TV' }]),
    };

    const url = `https://fotos.one/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`;
    const first = acceptFotosPairingInvitation(model, url, { trustWaitAttempts: 1, trustWaitIntervalMs: 1 });
    const second = acceptFotosPairingInvitation(model, url, { trustWaitAttempts: 1, trustWaitIntervalMs: 1 });

    resolveAccept({ success: true });
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(model.connectionPlan.acceptPairingInvitation).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult.success).toBe(true);
    expect(firstResult.peerId).toBe(TV_PEER_ID);

    // Re-invoking with the already-paired token reuses the completed result without re-connecting.
    const thirdResult = await acceptFotosPairingInvitation(model, url, { trustWaitAttempts: 1, trustWaitIntervalMs: 1 });
    expect(model.connectionPlan.acceptPairingInvitation).toHaveBeenCalledTimes(1);
    expect(thirdResult).toEqual(firstResult);
  });

  it('does not cache failed pairing attempts so explicit retry can run again', async () => {
    const model = {
      ownerId: OWNER_ID,
      connectionPlan: {
        acceptPairingInvitation: vi
          .fn()
          .mockResolvedValueOnce({ success: false, error: 'Temporary timeout' })
          .mockResolvedValueOnce({ success: true }),
      },
      listTrustedFotosPeers: vi.fn(async () => [{ id: TV_PEER_ID, name: 'Fotos Fire TV' }]),
    };

    const url = `https://fotos.one/invites/invitePartner?invited=true#${ENCODED_FRAGMENT}`;
    const failed = await acceptFotosPairingInvitation(model, url, { trustWaitAttempts: 1, trustWaitIntervalMs: 1 });
    expect(failed).toEqual({ success: false, error: 'Temporary timeout' });

    const retried = await acceptFotosPairingInvitation(model, url, { trustWaitAttempts: 1, trustWaitIntervalMs: 1 });
    expect(model.connectionPlan.acceptPairingInvitation).toHaveBeenCalledTimes(2);
    expect(retried.success).toBe(true);
  });
});
