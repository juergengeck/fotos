import {describe, expect, it} from 'vitest';
import {redirectSystemPath} from '../../app/+native-intent';

const fragment = encodeURIComponent(JSON.stringify({
    token: 'native-intent-test', publicKey: 'a'.repeat(64),
    url: 'wss://api.glue.one/comm', pairingProtocolVersion: 1,
}));

describe('Expo Router pairing entry', () => {
    it.each([true, false])('preserves the full invitation for initial=%s', initial => {
        for (const prefix of ['https://fotos.one/invites/', 'https://fotos.one/app/invites/', 'fotosone://invites/']) {
            const route = redirectSystemPath({path: `${prefix}invitePartner?invited=true#${fragment}`, initial});
            const parsed = new URL(route, 'https://router.invalid');
            expect(parsed.pathname).toBe('/pair-device');
            expect(parsed.searchParams.get('invitationUrl')).toBe(
                `https://fotos.one/invites/invitePartner?invited=true#${fragment}`);
            // Router normalization must not wrap or replace the invitation again.
            expect(redirectSystemPath({path: route, initial})).toBe(route);
        }
    });

    it('preserves device-invitation mode in the router path', () => {
        const route = redirectSystemPath({path: `fotosone://invites/inviteDevice#${fragment}`, initial: true});
        expect(new URL(route, 'https://router.invalid').searchParams.get('invitationUrl')).toBe(
            `https://fotos.one/invites/inviteDevice?invited=true#${fragment}`);
    });

    it('leaves other app entry points and incomplete invitations unchanged', () => {
        for (const path of ['fotosone://share-selection?batchId=123', '/(tabs)/devices', 'https://fotos.one/invites/invitePartner']) {
            expect(redirectSystemPath({path, initial: true})).toBe(path);
        }
    });
});
