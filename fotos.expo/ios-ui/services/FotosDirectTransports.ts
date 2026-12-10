import {createCommserverSignalingAuthResponder} from '@refinio/connection.core';
import {QuicVCConnectionManager} from '@refinio/connection.core/services/QuicVCConnectionManager.js';
import {createCryptoApiFromDefaultKeys} from '@refinio/one.core/lib/keychain/keychain.js';
import type {Instance, Person} from '@refinio/one.core/lib/recipes.js';
import {uint8arrayToHexString} from '@refinio/one.core/lib/util/arraybuffer-to-and-from-hex-string.js';
import type {SHA256IdHash} from '@refinio/one.core/lib/util/type-checks.js';
import {WebRTCTransport} from '@refinio/transport.browser';
import type {ConnectionModule} from '@vger/vger.core/modules/ConnectionModule.js';
import {createPublicKeyTrustVerifier} from '@vger/vger.core/services/public-key-trust-provider.js';
import {
    createDirectWebSocketConnectFn, createDiscoveryTransportMatcher, createQuicVCConnectFn, createQuicVCDialFn,
} from '@vger/vger.core/services/quicvc-transport-setup.js';
import {
    createWebRTCConnectFn, ManagedWebRTCDirectTransport,
} from '@vger/vger.core/services/webrtc-direct-transport.js';
import {createExpoQuicVCTransport} from './createExpoQuicVCTransport';

// Fotos, Akte and VGER can run side by side on a device.
export const FOTOS_QUICVC_PORT = 49498;

export async function createFotosDirectTransports(params: {
    connection: ConnectionModule;
    ownerId: SHA256IdHash<Person>;
    instanceId: SHA256IdHash<Instance>;
    commServerUrl: string;
    assertCurrent: () => void;
    /** Defer importing react-native-webrtc and initializing its native audio/voice engine until prepareWebRTC() runs. */
    deferWebRTCRegistration?: boolean;
    /** Defer keychain reads, UDP socket bind, and transport matcher wiring until prepareTransport() runs. */
    deferTransportInit?: boolean;
}) {
    const {
        connection,
        ownerId,
        instanceId,
        commServerUrl,
        assertCurrent,
        deferWebRTCRegistration = false,
        deferTransportInit = false,
    } = params;
    let webRTCRegistered = false;
    let webRTCRegistrationPromise: Promise<void> | undefined;
    const prepareWebRTC = async (): Promise<void> => {
        if (webRTCRegistered) return;
        webRTCRegistrationPromise ??= (async () => {
            const {registerGlobals} = await import('react-native-webrtc');
            assertCurrent();
            registerGlobals();
            webRTCRegistered = true;
        })().catch(error => {
            webRTCRegistrationPromise = undefined;
            throw error;
        });
        await webRTCRegistrationPromise;
    };

    const manager = QuicVCConnectionManager.createIsolated(ownerId);
    let udp: Awaited<ReturnType<typeof createExpoQuicVCTransport>> | undefined;
    let boundPort = FOTOS_QUICVC_PORT;
    let localPublicKeyHex = '';
    let matcher: ReturnType<typeof createDiscoveryTransportMatcher> | undefined;
    let webRTCConnect: ReturnType<typeof createWebRTCConnectFn> | undefined;
    let webRTCListener: ManagedWebRTCDirectTransport | undefined;
    let transportPrepared = false;
    let transportPreparePromise: Promise<void> | undefined;
    let stopping: Promise<void> | undefined;
    const assertActive = () => {
        if (stopping) throw new Error('Fotos direct transports are closed');
        assertCurrent();
    };
    const stop = () => stopping ??= (async () => {
        if (transportPreparePromise) {
            await transportPreparePromise.catch(() => {});
        }
        const results = await Promise.allSettled([
            Promise.resolve().then(() => webRTCConnect?.stop()),
            Promise.resolve().then(() => webRTCListener?.stop()),
            ...manager.getConnections().map(peer => Promise.resolve().then(() => manager.disconnect(peer.deviceId))),
        ]);
        manager.clearTransport();
        const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        const activeUdp = udp;
        udp = undefined;
        if (activeUdp) {
            try { await activeUdp.close(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new AggregateError(errors, 'Fotos direct transport shutdown failed');
    })();

    const prepareTransport = async (): Promise<void> => {
        if (transportPrepared) return;
        assertActive();
        transportPreparePromise ??= (async () => {
            const cryptoApi = await createCryptoApiFromDefaultKeys(instanceId);
            assertActive();
            if (!deferWebRTCRegistration) {
                await prepareWebRTC();
                assertActive();
            }
            const nextPublicKeyHex = uint8arrayToHexString(cryptoApi.publicEncryptionKey);
            const nextUdp = await createExpoQuicVCTransport(FOTOS_QUICVC_PORT);
            udp = nextUdp;
            boundPort = nextUdp.port;
            localPublicKeyHex = nextPublicKeyHex;
            try {
                assertActive();
                manager.setSignCallback(async bytes => {
                    assertActive();
                    return cryptoApi.sign(bytes);
                });
                await manager.initialize(nextUdp.transport, {id: instanceId, credentialSubject: {
                    id: instanceId, personId: ownerId, publicKeyHex: nextPublicKeyHex,
                    publicSignKey: uint8arrayToHexString(cryptoApi.publicSignKey), signAlgorithm: 'ed25519',
                }});
                const webRTCOptions = {commServerUrl, localPublicKeyHex: nextPublicKeyHex,
                    respondToAuthRequest: createCommserverSignalingAuthResponder(cryptoApi)};
                const createWebRTCTransport = (channel: ConstructorParameters<typeof WebRTCTransport>[0], signal?: AbortSignal) =>
                    new WebRTCTransport(channel, signal);
                const rawWebRTCConnect = createWebRTCConnectFn(webRTCOptions, createWebRTCTransport);
                const wrappedWebRTCConnect = Object.assign(
                    async (...args: Parameters<typeof rawWebRTCConnect>) => {
                        await prepareWebRTC();
                        return rawWebRTCConnect(...args);
                    },
                    { stop: () => rawWebRTCConnect.stop() },
                );
                webRTCConnect = deferWebRTCRegistration ? wrappedWebRTCConnect : rawWebRTCConnect;
                const listener = new ManagedWebRTCDirectTransport({
                    ...webRTCOptions, ownerId, instanceId, assertCurrent: assertActive, connectionModule: connection,
                }, createWebRTCTransport);
                webRTCListener = listener;

                const quicConnectFn = createQuicVCConnectFn(manager);
                const nextMatcher = createDiscoveryTransportMatcher({
                    connectionModule: connection, ownerId, quicManager: manager, localPublicKeyHex: nextPublicKeyHex,
                    quicConnectFn: createQuicVCDialFn(manager),
                    webSocketConnectFn: createDirectWebSocketConnectFn(), webRTCConnectFn: webRTCConnect,
                });
                matcher = nextMatcher;
                connection.setQuicVCConnectFn(quicConnectFn);
                connection.setTransportMatcher(nextMatcher);
                transportPrepared = true;
            } catch (error) {
                transportPreparePromise = undefined;
                if (!stopping) {
                    try { await stop(); } catch (cleanupError) {
                        throw new AggregateError([error, cleanupError], 'Fotos direct transport startup and cleanup failed', {cause: error});
                    }
                }
                throw error;
            }
        })();
        await transportPreparePromise;
    };

    if (!deferTransportInit) {
        await prepareTransport();
    } else {
        assertActive();
    }

    return {
        manager,
        get matcher() { return matcher; },
        get port() { return boundPort; },
        get localPublicKeyHex() { return localPublicKeyHex; },
        prepareTransport,
        prepareWebRTC,
        start(trustModel: unknown) {
            assertActive();
            if (!transportPrepared || !webRTCListener) {
                throw new Error('Fotos direct transports must be prepared before start()');
            }
            manager.setTrustVerifier(createPublicKeyTrustVerifier(trustModel));
            webRTCListener.start();
        },
        stop,
    };
}
