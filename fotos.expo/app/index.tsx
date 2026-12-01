import { useEffect } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import {
  useNavigationContainerRef,
  useRootNavigationState,
  useRouter,
} from 'expo-router';
import { palette } from '../src/theme';

export default function Index() {
  const router = useRouter();
  const rootNavigationState = useRootNavigationState();
  const navigationRef = useNavigationContainerRef();

  useEffect(() => {
    let cancelled = false;
    let frameId: number | null = null;

    const tryRedirect = () => {
      if (cancelled) return;
      if (!rootNavigationState?.key || !navigationRef?.isReady()) {
        frameId = requestAnimationFrame(tryRedirect);
        return;
      }
      try {
        router.replace('/(tabs)/library');
      } catch {
        frameId = requestAnimationFrame(tryRedirect);
      }
    };

    tryRedirect();

    return () => {
      cancelled = true;
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [navigationRef, rootNavigationState?.key, router]);

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: palette.surface,
        gap: 16,
      }}
    >
      <ActivityIndicator size="large" color={palette.accent} />
      <Text style={{ color: palette.textMuted, fontSize: 15 }}>
        Opening library...
      </Text>
    </View>
  );
}
