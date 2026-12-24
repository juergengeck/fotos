import '../global.css';
import React, {useEffect, useState} from 'react';
import {registerRootComponent} from 'expo';
import {useKeepAwake} from 'expo-keep-awake';
import {FireTvApp} from './ui';
import {FireTvRuntime} from './runtime/FireTvRuntime';

const runtime = new FireTvRuntime();

function App() {
  useKeepAwake();
  const [snapshot, setSnapshot] = useState(() => runtime.getSnapshot());
  useEffect(() => {
    const unsubscribe = runtime.subscribe(setSnapshot);
    void runtime.start();
    return unsubscribe;
  }, []);
  return <FireTvApp
    {...snapshot}
    onPair={() => {void runtime.createPairingInvitation();}}
    onClosePairing={() => runtime.closePairing()}
    onRespondKeyMismatch={trust => runtime.respondToKeyMismatch(trust)}
    onRetry={() => {void runtime.retry();}}
    onTouchPhoto={id => {void runtime.touchPhoto(id);}}
    onOpenVideoStream={id => {void runtime.openVideoStream(id);}}
    onCloseVideoStream={id => runtime.closeVideoStream(id)}
    onAcceptLiveCast={sessionId => {void runtime.acceptLiveCast(sessionId);}}
    onRejectLiveCast={sessionId => {void runtime.rejectLiveCast(sessionId);}}
    onStopLiveFeed={sessionId => {void runtime.stopLiveFeed(sessionId);}}
    onStopLiveCast={() => {void runtime.stopLiveCast();}}
    onActivateLiveFeed={(feedId, config) => {void runtime.activateLiveFeed(feedId, config);}}
    onDeactivateLiveFeed={feedId => {void runtime.deactivateLiveFeed(feedId);}}
    onDismissLiveFeed={feedId => {void runtime.dismissLiveFeed(feedId);}}
    onUpdateLiveFeedConfig={(feedId, config) => runtime.updateLiveFeedConfig(feedId, config)}
    onSetVisibleLiveFeeds={feedIds => runtime.setVisibleLiveFeeds(feedIds)}
    onRefreshLiveSources={() => {void runtime.refreshLiveSources();}}
    onSetLiveAudience={filter => {void runtime.setLiveAudience(filter);}}
    onOpenVoice={ctx => {void runtime.openVoice(ctx);}}
    onCloseVoice={() => {void runtime.closeVoice();}}
    onGrantVoiceConsent={() => {void runtime.grantVoiceConsent();}}
    onOpenVoiceSettings={() => {void runtime.openVoiceSettings();}}
    onRescanUsb={() => {void runtime.rescanUsb();}}
    onToggleCollectionDemand={(peerId, item) => {void runtime.toggleCollectionDemand(peerId, item);}}
    onSetPeerDemandPolicy={(peerId, action) => {void runtime.setPeerDemandPolicy(peerId, action);}}
  />;
}

registerRootComponent(App);
