import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  useColorScheme,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { ChevronDown, ChevronRight, ChevronUp, ExternalLink, Images } from 'lucide-react-native';
import {
  AMAZON_PHOTOS_LINKS,
  AMAZON_PHOTOS_NOTICE,
  AMAZON_PHOTOS_PLATFORM_GUIDES,
} from '../../ios-ui/amazon-photos';
import { useModel } from '../../ios-ui';
import { FotosDeviceSettingsSection } from '../../ios-ui/components/FotosDeviceSettingsSection';
import { SHARE_RECENT_CAMERA_ROLL_PRESETS } from '../../ios-ui/fotos-settings';
import { useAuth } from '../../ios-ui/hooks/useAuth';
import { getFotosLibraryAutoSync } from '../../ios-ui/services/FotosLibraryAutoSync';
import { useFotosRuntime } from '../../src/hooks/use-fotos-runtime';
import { resolveSettingsIdentitySummary } from '../../src/settings-identity';
import {
  borderColor,
  cardBackground,
  mutedCardBackground,
  mutedTextColor,
  palette,
  screenBackground,
  textColor,
} from '../../src/theme';

function truncateId(value: string | null | undefined, edge = 10): string {
  if (!value) return 'Not configured';
  if (value.length <= edge * 2 + 3) return value;
  return `${value.slice(0, edge)}…${value.slice(-edge)}`;
}

function DetailRow({
  label,
  value,
  isDark,
}: {
  label: string;
  value: string;
  isDark: boolean;
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={{ color: mutedTextColor(isDark), fontSize: 13, fontWeight: '600' }}>
        {label}
      </Text>
      <Text
        selectable
        style={{
          color: textColor(isDark),
          fontSize: 13,
          flexShrink: 1,
          textAlign: 'right',
        }}
      >
        {value}
      </Text>
    </View>
  );
}

export default function SettingsScreen() {
  const isDark = useColorScheme() === 'dark';
  const router = useRouter();
  const model = useModel();
  const { logout, isLoading: authLoading } = useAuth();
  const { snapshot, updateFotosSettings } = useFotosRuntime();
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);
  const [showAmazonData, setShowAmazonData] = useState(false);
  const [sharingMore, setSharingMore] = useState(false);
  const [shareMoreFeedback, setShareMoreFeedback] = useState<string | null>(null);

  const identitySummary = resolveSettingsIdentitySummary(
    snapshot.glueSection,
    snapshot.publicationIdentity,
  );
  const glueSyncEnabled = identitySummary.glueSyncEnabled;
  const glueEntries = Object.entries(snapshot.glueSection);

  const updateSharePolicy = async (
    patch: { shareRecentCameraRollCount?: number; shareFavoritesByDefault?: boolean },
  ) => {
    await updateFotosSettings(patch);
    if (snapshot.platformCapabilities.supportsPhotoLibrarySync) {
      void getFotosLibraryAutoSync(model).trigger();
    }
  };

  const handleShareMorePhotos = async () => {
    if (sharingMore) return;
    setShareMoreFeedback(null);
    setSharingMore(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: 'images',
        allowsMultipleSelection: true,
        selectionLimit: 0,
        orderedSelection: true,
        quality: 1,
      });
      if (result.canceled) return;
      const assetIds = [
        ...new Set(
          result.assets
            .map((asset) => asset.assetId ?? null)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      ];
      if (assetIds.length === 0) {
        setShareMoreFeedback('Selected photos did not expose stable library IDs.');
        return;
      }
      const summary = await model.sharePhotoLibraryAssetsById(assetIds);
      await getFotosLibraryAutoSync(model).refreshPersistedStatus();
      setShareMoreFeedback(
        summary.syncedCount > 0
          ? `Shared ${summary.syncedCount} ${summary.syncedCount === 1 ? 'photo' : 'photos'} (originals stay in Apple Photos).`
          : summary.deferredAssets.length > 0
            ? `${summary.deferredAssets.length} selected ${summary.deferredAssets.length === 1 ? 'photo is' : 'photos are'} in iCloud and queued.`
            : 'Selected photos are already shared.',
      );
    } catch (error) {
      setShareMoreFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setSharingMore(false);
    }
  };

  const handleLogout = () => {
    Alert.alert('Log out', 'Shut down the local ONE runtime and return to the sign-in screen?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log out',
        style: 'destructive',
        onPress: () => void logout(),
      },
    ]);
  };

  const dividerStyle = { backgroundColor: borderColor(isDark) };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: screenBackground(isDark) }}
      contentContainerStyle={styles.content}
    >
      {/* Account & Identity */}
      <View
        style={[
          styles.card,
          { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.sectionTitle, { color: textColor(isDark) }]}>
              {identitySummary.title}
            </Text>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
              {identitySummary.subtitle}
            </Text>
          </View>
          <View
            style={[
              styles.pill,
              { backgroundColor: glueSyncEnabled ? palette.accentSoft : mutedCardBackground(isDark) },
            ]}
          >
            <Text
              style={{
                color: glueSyncEnabled ? palette.accentStrong : mutedTextColor(isDark),
                fontSize: 12,
                fontWeight: '700',
              }}
            >
              {glueSyncEnabled ? 'Sync on' : 'Local only'}
            </Text>
          </View>
        </View>

        <View style={[styles.detailBox, { backgroundColor: mutedCardBackground(isDark) }]}>
          <DetailRow label="Owner ID" value={truncateId(snapshot.ownerId)} isDark={isDark} />
          <DetailRow label="Publication" value={truncateId(snapshot.publicationIdentity)} isDark={isDark} />
        </View>

        {glueEntries.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowTechnicalDetails((open) => !open)}
              style={styles.disclosureRow}
            >
              <Text style={{ color: mutedTextColor(isDark), fontSize: 13, fontWeight: '600' }}>
                Glue sync details ({glueEntries.length})
              </Text>
              {showTechnicalDetails ? (
                <ChevronUp size={16} color={mutedTextColor(isDark)} />
              ) : (
                <ChevronDown size={16} color={mutedTextColor(isDark)} />
              )}
            </Pressable>

            {showTechnicalDetails ? (
              <View style={[styles.detailBox, { backgroundColor: mutedCardBackground(isDark) }]}>
                {glueEntries.map(([key, value]) => (
                  <DetailRow
                    key={key}
                    label={key}
                    value={
                      typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
                        ? String(value)
                        : JSON.stringify(value)
                    }
                    isDark={isDark}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Library & Sharing */}
      <View
        style={[
          styles.card,
          { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
        ]}
      >
        <View style={{ gap: 3 }}>
          <Text style={[styles.sectionTitle, { color: textColor(isDark) }]}>
            Library &amp; Sharing
          </Text>
          <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
            Originals stay in Apple Photos — full images are shared directly across your devices without copying them into the app.
          </Text>
        </View>

        <View style={{ gap: 10 }}>
          <View style={{ gap: 3 }}>
            <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>
              Recent Camera Roll to share
            </Text>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
              Automatically share your most recent Camera Roll pictures by default.
            </Text>
          </View>
          <View style={styles.presetRow}>
            {SHARE_RECENT_CAMERA_ROLL_PRESETS.map((count) => {
              const selected = snapshot.fotosSettings.shareRecentCameraRollCount === count;
              const label = count === 0 ? 'Off' : `Last ${count}`;
              return (
                <Pressable
                  key={count}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => void updateSharePolicy({ shareRecentCameraRollCount: count })}
                  style={[
                    styles.presetChip,
                    {
                      backgroundColor: selected ? palette.accent : mutedCardBackground(isDark),
                      borderColor: selected ? palette.accent : borderColor(isDark),
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: selected ? '#ffffff' : textColor(isDark),
                      fontSize: 13,
                      fontWeight: '700',
                    }}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={[styles.divider, dividerStyle]} />

        <View style={styles.toggleRow}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>
              Share Favorites by default
            </Text>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
              Always include pictures marked as Favorites in Apple Photos.
            </Text>
          </View>
          <Switch
            accessibilityLabel="Share Favorites by default"
            value={snapshot.fotosSettings.shareFavoritesByDefault}
            onValueChange={(enabled) => void updateSharePolicy({ shareFavoritesByDefault: enabled })}
            trackColor={{ false: isDark ? '#444444' : '#d4d4d4', true: palette.accent }}
            thumbColor="#ffffff"
          />
        </View>

        {snapshot.platformCapabilities.supportsPhotoLibrarySync ? (
          <>
            <View style={[styles.divider, dividerStyle]} />
            <Pressable
              accessibilityRole="button"
              disabled={sharingMore}
              onPress={() => void handleShareMorePhotos()}
              style={[
                styles.linkRow,
                {
                  backgroundColor: mutedCardBackground(isDark),
                  borderColor: borderColor(isDark),
                  opacity: sharingMore ? 0.65 : 1,
                },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>
                  {sharingMore ? 'Sharing selected photos…' : 'Share more photos…'}
                </Text>
                <Text style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
                  Manually share older Camera Roll pictures without copying originals into the app
                </Text>
              </View>
              {sharingMore ? (
                <ActivityIndicator size="small" color={palette.accent} />
              ) : (
                <Images size={18} color={palette.accent} />
              )}
            </Pressable>
            {shareMoreFeedback ? (
              <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
                {shareMoreFeedback}
              </Text>
            ) : null}
          </>
        ) : null}

        <View style={[styles.divider, dividerStyle]} />

        {[
          {
            key: 'acceptSharing' as const,
            label: 'Accept trusted sharing',
            description: 'Allow trusted peers to share photo collections with this device.',
            value: snapshot.fotosSettings.acceptSharing,
          },
          {
            key: 'faceAnalyticsEnabled' as const,
            label: 'Face analytics',
            description: 'Group photos by people when on-device analysis is available.',
            value: snapshot.fotosSettings.faceAnalyticsEnabled,
          },
          {
            key: 'semanticSearchEnabled' as const,
            label: 'Semantic search',
            description: 'Index photos for meaning-based search on this device.',
            value: snapshot.fotosSettings.semanticSearchEnabled,
          },
        ].map((item, index) => (
          <View key={item.key} style={{ gap: 14 }}>
            {index > 0 ? <View style={[styles.divider, dividerStyle]} /> : null}
            <View style={styles.toggleRow}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>{item.label}</Text>
                <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
                  {item.description}
                </Text>
              </View>
              <Switch
                accessibilityLabel={item.label}
                value={item.value}
                onValueChange={(enabled) => void updateFotosSettings({ [item.key]: enabled })}
                trackColor={{ false: isDark ? '#444444' : '#d4d4d4', true: palette.accent }}
                thumbColor="#ffffff"
              />
            </View>
          </View>
        ))}

        <View style={[styles.divider, dividerStyle]} />

        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/runtime')}
          style={[
            styles.linkRow,
            { backgroundColor: mutedCardBackground(isDark), borderColor: borderColor(isDark) },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>
              Photo library &amp; sync status
            </Text>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
              Import photos, check iCloud queue, and inspect runtime
            </Text>
          </View>
          <ChevronRight size={18} color={mutedTextColor(isDark)} />
        </Pressable>
      </View>

      {/* Device & Sync settings */}
      <FotosDeviceSettingsSection />

      {/* Data */}
      <View
        style={[
          styles.card,
          { backgroundColor: cardBackground(isDark), borderColor: borderColor(isDark) },
        ]}
      >
        <View style={{ gap: 3 }}>
          <Text style={[styles.sectionTitle, { color: textColor(isDark) }]}>
            Data
          </Text>
          <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
            Import guides and external download links for services without a public API.
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showAmazonData }}
          onPress={() => setShowAmazonData((open) => !open)}
          style={[
            styles.linkRow,
            { backgroundColor: mutedCardBackground(isDark), borderColor: borderColor(isDark) },
          ]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.toggleTitle, { color: textColor(isDark) }]}>
              Amazon Photos
            </Text>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13 }}>
              Download links and import instructions for every Fotos platform
            </Text>
          </View>
          {showAmazonData ? (
            <ChevronUp size={18} color={mutedTextColor(isDark)} />
          ) : (
            <ChevronDown size={18} color={mutedTextColor(isDark)} />
          )}
        </Pressable>

        {showAmazonData ? (
          <View style={{ gap: 12 }}>
            <Text style={{ color: mutedTextColor(isDark), fontSize: 13, lineHeight: 18 }}>
              {AMAZON_PHOTOS_NOTICE}
            </Text>

            <View style={{ gap: 8 }}>
              <Text style={{ color: mutedTextColor(isDark), fontSize: 12, fontWeight: '700', letterSpacing: 0.4 }}>
                AMAZON LINKS
              </Text>
              {AMAZON_PHOTOS_LINKS.map((link) => (
                <Pressable
                  key={link.id}
                  accessibilityRole="link"
                  onPress={() => void Linking.openURL(link.url)}
                  style={[
                    styles.linkRow,
                    { backgroundColor: mutedCardBackground(isDark), borderColor: borderColor(isDark) },
                  ]}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[styles.toggleTitle, { color: textColor(isDark), fontSize: 14 }]}>
                      {link.label}
                    </Text>
                    <Text style={{ color: mutedTextColor(isDark), fontSize: 12, lineHeight: 17 }}>
                      {link.description}
                    </Text>
                  </View>
                  <ExternalLink size={16} color={palette.accent} />
                </Pressable>
              ))}
            </View>

            <View style={{ gap: 8 }}>
              <Text style={{ color: mutedTextColor(isDark), fontSize: 12, fontWeight: '700', letterSpacing: 0.4 }}>
                INSTRUCTIONS BY PLATFORM
              </Text>
              {AMAZON_PHOTOS_PLATFORM_GUIDES.map((guide) => (
                <View
                  key={guide.id}
                  style={[
                    styles.detailBox,
                    {
                      backgroundColor: mutedCardBackground(isDark),
                      paddingVertical: 10,
                      gap: 4,
                    },
                  ]}
                >
                  <Text style={[styles.toggleTitle, { color: textColor(isDark), fontSize: 14 }]}>
                    {guide.label}
                  </Text>
                  <Text style={{ color: mutedTextColor(isDark), fontSize: 12, lineHeight: 17 }}>
                    {guide.summary}
                  </Text>
                  {guide.steps.map((step, index) => (
                    <Text
                      key={index}
                      style={{ color: textColor(isDark), fontSize: 12, lineHeight: 17 }}
                    >
                      {index + 1}. {step}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </View>

      {/* Sign Out */}
      <Pressable
        accessibilityRole="button"
        onPress={handleLogout}
        disabled={authLoading}
        style={[styles.logoutButton, { backgroundColor: palette.danger, opacity: authLoading ? 0.65 : 1 }]}
      >
        <Text style={{ color: '#ffffff', fontSize: 16, fontWeight: '700' }}>
          {authLoading ? 'Signing out…' : 'Log Out'}
        </Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 16,
    gap: 16,
    paddingBottom: 28,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  pill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  detailBox: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 2,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 5,
  },
  disclosureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  toggleTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  logoutButton: {
    borderRadius: 18,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
