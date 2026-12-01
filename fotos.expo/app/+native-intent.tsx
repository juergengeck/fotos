import { parseFotosPairingInvitationUrl } from '../ios-ui/services/FotosPairingInvitation';

/**
 * Intercept Universal Links / App Links / custom-scheme pairing URLs before
 * Expo Router strips URL #fragments or reports an unmatched route.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const parsed = parseFotosPairingInvitationUrl(path);
  if (parsed) {
    return `/pair-device?invitationUrl=${encodeURIComponent(parsed.invitationUrl)}`;
  }
  return path;
}
