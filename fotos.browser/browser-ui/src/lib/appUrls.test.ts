import { describe, expect, it } from 'vitest';
import {
    buildMobileAppInvitationUrl,
    isDeviceInvitationPath,
    isPartnerInvitationPath,
} from './appUrls';
import { faceClusterUrl } from './qrcode';

describe('app URLs', () => {
    it('recognizes device and partner invitations inside the app mount', () => {
        expect(isDeviceInvitationPath('/app/invites/inviteDevice')).toBe(true);
        expect(isDeviceInvitationPath('/app/invites/inviteDevice/')).toBe(true);
        expect(isDeviceInvitationPath('/invites/inviteDevice')).toBe(false);
        expect(isPartnerInvitationPath('/app/invites/invitePartner')).toBe(true);
        expect(isPartnerInvitationPath('/app/invites/invitePartner/')).toBe(true);
        expect(isPartnerInvitationPath('/invites/invitePartner')).toBe(false);
    });
    it('builds a native fotosone:// handoff URL preserving query and fragment', () => {
        expect(buildMobileAppInvitationUrl({
            pathname: '/app/invites/invitePartner',
            search: '?invited=true',
            hash: '#%7B%22token%22%3A%22abc%22%7D',
        })).toBe('fotosone://invites/invitePartner?invited=true#%7B%22token%22%3A%22abc%22%7D');
        expect(buildMobileAppInvitationUrl({
            pathname: '/app/invites/invitePartner',
            search: '?invited=true',
            hash: '',
        })).toBeNull();
    });
    it('places face QR destinations inside the app', () => {
        expect(faceClusterUrl('face/1')).toBe('https://fotos.one/app/faces/face%2F1');
    });
});
