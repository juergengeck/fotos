import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, X } from 'lucide-react-native';
import { parseFotosPairingInvitationUrl } from '../services/FotosPairingInvitation';
import { palette } from '../../src/theme';

interface FotosQrScannerModalProps {
  visible: boolean;
  onClose: () => void;
  onScanned: (invitationUrl: string) => void;
}

export function FotosQrScannerModal({ visible, onClose, onScanned }: FotosQrScannerModalProps) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [hint, setHint] = useState<string | null>(null);
  const handledRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      handledRef.current = false;
      setHint(null);
      return;
    }
    if (permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [visible, permission, requestPermission]);

  const handleBarcodeScanned = (result: BarcodeScanningResult) => {
    if (handledRef.current) return;
    const raw = typeof result.data === 'string' ? result.data.trim() : '';
    if (!raw) return;

    const parsed = parseFotosPairingInvitationUrl(raw);
    if (!parsed) {
      setHint('That QR code is not a Fotos pairing code. Point at the QR code shown on your Fire TV.');
      return;
    }

    handledRef.current = true;
    setHint(null);
    onScanned(parsed.invitationUrl);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        {permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
        ) : null}

        <View style={[styles.topBar, { paddingTop: insets.top + 12 }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close QR scanner"
            onPress={onClose}
            style={styles.closeButton}
          >
            <X size={22} color="#ffffff" />
          </Pressable>
          <Text style={styles.title}>Scan Fire TV QR Code</Text>
          <View style={styles.closeSpacer} />
        </View>

        {permission?.granted ? (
          <View style={styles.overlay} pointerEvents="none">
            <View style={styles.frame} />
            <Text style={styles.instructions}>
              Point your camera at the QR code shown in Fotos on your Fire TV.
            </Text>
            {hint ? (
              <View style={styles.hintBox}>
                <Text style={styles.hintText}>{hint}</Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={styles.permissionContainer}>
            {!permission ? (
              <ActivityIndicator size="large" color={palette.accent} />
            ) : (
              <>
                <View style={styles.permissionIcon}>
                  <Camera size={32} color={palette.accent} />
                </View>
                <Text style={styles.permissionTitle}>Camera access needed</Text>
                <Text style={styles.permissionCopy}>
                  Allow fotos.one to use your camera to scan the pairing QR code on your Fire TV.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (permission.canAskAgain) {
                      void requestPermission();
                    } else {
                      void Linking.openSettings();
                    }
                  }}
                  style={styles.primaryButton}
                >
                  <Text style={styles.primaryButtonText}>
                    {permission.canAskAgain ? 'Allow Camera' : 'Open Settings'}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        )}

        <View style={{ height: insets.bottom + 16 }} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0b0e11',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    zIndex: 2,
  },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeSpacer: {
    width: 40,
    height: 40,
  },
  title: {
    color: '#ffffff',
    fontSize: 17,
    fontWeight: '700',
  },
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 24,
  },
  frame: {
    width: 248,
    height: 248,
    borderRadius: 24,
    borderWidth: 3,
    borderColor: '#ffffff',
    backgroundColor: 'transparent',
  },
  instructions: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
    overflow: 'hidden',
  },
  hintBox: {
    backgroundColor: 'rgba(181, 56, 36, 0.9)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
    maxWidth: 320,
  },
  hintText: {
    color: '#ffffff',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  permissionContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 14,
  },
  permissionIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(209, 69, 43, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  permissionTitle: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '700',
  },
  permissionCopy: {
    color: '#c0c8ce',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  primaryButton: {
    marginTop: 8,
    borderRadius: 14,
    backgroundColor: palette.accent,
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  primaryButtonText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
});
