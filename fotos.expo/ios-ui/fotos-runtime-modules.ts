import { CoreModule } from '@vger/vger.core/modules/CoreModule.js';
import { ChatModule } from '@vger/vger.core/modules/ChatModule.js';
import { TrustModule } from '@vger/vger.core/modules/TrustModule.js';
import { ConnectionModule } from '@vger/vger.core/modules/ConnectionModule.js';
import { DeviceModule } from '@vger/vger.core/modules/DeviceModule.js';
import { InstanceModule } from '@vger/vger.core/modules/InstanceModule.js';
import { JournalModule } from '@vger/vger.core/modules/JournalModule.js';
import { IssuerKeyLifecycleModule } from '@refinio/trust.core/modules/IssuerKeyLifecycleModule.js';
import { InstanceAuthorityModule } from '@refinio/trust.core/modules/InstanceAuthorityModule.js';
import { PersonalTrustModule } from '@refinio/trust.me/modules/PersonalTrustModule.js';
import { GlueModule } from '@vger/vger.glue';

export const DEFAULT_GLUE_API_BASE = 'https://api.glue.one';

export function createFotosRuntimeModules(
    commServerUrl: string,
    webUrl: string,
    glueApiBase: string = DEFAULT_GLUE_API_BASE,
) {
    const connection = new ConnectionModule(commServerUrl, webUrl, undefined, glueApiBase);
    // Hold ConnectionsModel.init() until after onOneModelsReady opens the Library
    // shell so local boot and first photo grid paint never contend with networking.
    connection.setDeferredIncomingRouteStart(true, { manualStart: true });
    connection.enableCredentialAutoConnect = false;
    connection.addChumSyncRuntimeObjectTypes({
        traceObjectTypes: [
            'FotosShareIndex',
            'FotosShareCertificateChain',
            'FotosShareCertificate',
            'FotosShareManifest',
        ],
    });

    const glue = new GlueModule(glueApiBase, commServerUrl);
    glue.enableMailboxPairing = false;
    // Defer Glue activation until runDeferredPostInit() runs after the Library UI opens.
    glue.deferConfiguredActivation = true;
    // Publish private self-presence for same-owner IoM discovery (OneFiler, fotos.one)
    // while keeping Fotos off public feed scraping.
    glue.publishOwnPresence = true;
    glue.publicFeedSyncEnabled = false;
    glue.followPublicFeedSetting = false;
    glue.enableContentProjection = false;
    glue.getLocalTransportCapabilities = async () => ['commserver-relay'];
    glue.preparePeerSyncAccess = (ownId, remotePersonId, remotePublicKeyHex) =>
        connection.preparePeerSyncAccess(ownId as any, remotePersonId as any, remotePublicKeyHex as any);
    glue.connectToPeerByKey = (key, ownId, capabilities, remoteId, relayUrl) =>
        connection.connectToPeerByKey(key, ownId as any, capabilities, remoteId as any, undefined, relayUrl);
    glue.connectToPeerRelayByKey = (key, ownId, remoteId, relayUrl) =>
        connection.connectToPeerRelayByKey(key, ownId as any, remoteId as any, undefined, relayUrl);
    glue.disconnectPeerRelayByKey = (key, ownId) =>
        connection.disconnectPeerRelayByKey(key, ownId as any);
    glue.getBestConnectionLaneHint = async (personId) => {
        const selection = await connection.getBestConnectionLane({ remotePersonId: personId });
        return selection.selected?.routeKey ? {
            source: selection.selected.source,
            routeKey: selection.selected.routeKey,
            transport: selection.selected.transport,
            routeId: selection.selected.routeId,
            relayUrl: selection.selected.relayUrl,
        } : undefined;
    };
    connection.setPeerConnectionDemandProvider({
        requestPeerConnection: personId => glue.requestPeerConnectionWithBestKnownLane(personId),
        getPeerConnectionState: personId => glue.getPeerConnectionState(personId),
        addPeerConnectionStateListener: listener => glue.addPeerConnectionStateListener(listener),
        getWantedPeerIds: () => glue.getWantedPeerIds(),
        setWantedPeerIds: personIds => glue.setWantedPeerIds(personIds),
        getConnectablePeerIds: () => glue.getConnectablePeerIds(),
        getPeerConnectionDebugState: () => glue.getPeerConnectionCoordinatorDebug() as any,
        getPassiveDirectConnectionDemands: () => glue.getPassiveDirectConnectionDemands() as any,
        getPeerPresenceDebugInfo: personId => glue.getPeerPresenceDebugInfo(personId),
        getPresenceDebugSnapshot: limit => glue.getPresenceDebugSnapshot(limit),
        getPresenceStoredSnapshot: limit => glue.getPresenceStoredSnapshot(limit),
        getPresenceTrace: limit => glue.getPresenceTrace(limit),
    });
    connection.setKnownPersonKeysAuthority(glue.authorizeKnownPersonKeys);
    connection.setPeerIdentityEvidenceExchange(glue.peerIdentityEvidenceExchange);
    glue.attachUnifiedDiscovery(connection.unifiedPeerDiscovery);

    // Pairing and group sync require chat protocol plans and signed Assemblies.
    // Fotos does not use the VGER LLM/app-data channel.
    const modules = [new CoreModule(commServerUrl, undefined, { createAppDataChannel: false }), new TrustModule(),
        new IssuerKeyLifecycleModule(), new InstanceAuthorityModule(), new PersonalTrustModule(),
        new JournalModule(), new ChatModule(), connection, glue, new DeviceModule(), new InstanceModule()];
    return {modules, connection, glue};
}
