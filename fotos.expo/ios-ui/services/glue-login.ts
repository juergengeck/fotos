import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import {
  createMobileCanonicalGlueAuth,
  type MobileGlueAuthOutcome,
} from '@glueone/auth.core/mobile';
import appConfig from '../../app.json';

const CLIENT_ID = 'https://fotos.one' as const;
const trustedAuthorityRootPublicKeys: readonly string[] =
  appConfig.expo.extra.glueAuthorityRootPublicKeys;

const glueAuth = createMobileCanonicalGlueAuth({
  clientId: CLIENT_ID,
  trustedAuthorityRootPublicKeys,
  randomHex: () =>
    Array.from(Crypto.getRandomBytes(32), byte => byte.toString(16).padStart(2, '0')).join(''),
  store: {
    getItem: (key: string) => SecureStore.getItemAsync(key),
    setItem: (key: string, value: string) =>
      SecureStore.setItemAsync(key, value, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }),
    removeItem: (key: string) => SecureStore.deleteItemAsync(key),
  },
  openAuthSession: (url, returnUrl) => WebBrowser.openAuthSessionAsync(url, returnUrl),
  dismissAuthSession: () => {
    WebBrowser.dismissAuthSession();
  },
});

export const loginWithGlue = glueAuth.loginWithGlue;
export const enrollWithGlue = glueAuth.enrollWithGlue;
export const prepareGlueSession = glueAuth.prepareSession;
export const rememberGlueSession = glueAuth.rememberSession;
export const clearGlueSession = glueAuth.clearSession;
export const forgetGlueSubject = glueAuth.forgetSubject;
export const readGlueSession = glueAuth.readSession;
export const findEnrolledGlueAccount = glueAuth.findEnrolledAccount;
export const signInWithGlueCanonical = glueAuth.signInCanonical;
export const restoreGlueSession = glueAuth.restoreSession;
export type { MobileGlueAuthOutcome };
