/** Canonical browser app URLs. Identity and API origins remain independent. */
export const APP_BASE_PATH = '/app/';
export const MOBILE_APP_SCHEME = 'fotosone';

export function isDeviceInvitationPath(pathname: string): boolean {
    return pathname.replace(/\/$/, '') === `${APP_BASE_PATH}invites/inviteDevice`;
}

export function isPartnerInvitationPath(pathname: string): boolean {
    return pathname.replace(/\/$/, '') === `${APP_BASE_PATH}invites/invitePartner`;
}

export function buildMobileAppInvitationUrl(location: {
    pathname: string;
    search: string;
    hash: string;
}): string | null {
    const normalized = location.pathname.replace(/\/$/, '');
    let route: 'invites/invitePartner' | 'invites/inviteDevice' | null = null;
    if (normalized === `${APP_BASE_PATH}invites/invitePartner` || normalized === '/invites/invitePartner') {
        route = 'invites/invitePartner';
    } else if (normalized === `${APP_BASE_PATH}invites/inviteDevice` || normalized === '/invites/inviteDevice') {
        route = 'invites/inviteDevice';
    }
    if (!route || !location.hash || location.hash === '#') {
        return null;
    }
    return `${MOBILE_APP_SCHEME}://${route}${location.search}${location.hash}`;
}
