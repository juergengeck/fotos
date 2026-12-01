import {useCallback, useEffect, useMemo, useState} from 'react';
import {
    ActivityIndicator,
    KeyboardAvoidingView,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
    useColorScheme,
} from 'react-native';
import {useLocalSearchParams, useRouter} from 'expo-router';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Check, Film, FolderPlus, Layers, X} from 'lucide-react-native';
import type {FotosCollection} from '@refinio/fotos.core';
import {useModel} from '../ios-ui';
import {FotosCollectionShare} from '../ios-ui/components/FotosCollectionShare';
import {FotosGalleryImage} from '../ios-ui/components/FotosGalleryImage';
import {useFotosGalleryEntries} from '../ios-ui/hooks/useFotosMobileGallery';
import {
    isEditableFotosCollection,
    type FotosSharedFileImportBatchSummary,
} from '../ios-ui/services/FotosMediaLibrarySync';
import {waitForFotosShareInboxBatch} from '../ios-ui/services/FotosShareInbox';
import {getFotosShareInboxAutoDrain} from '../ios-ui/services/FotosShareInboxAutoDrain';
import {
    buildSharedSelectionItems,
    formatSharedSelectionSubtitle,
    summarizeSharedSelection,
} from '../ios-ui/services/FotosShareSelection';
import {
    borderColor,
    cardBackground,
    mutedCardBackground,
    mutedTextColor,
    palette,
    screenBackground,
    textColor,
} from '../src/theme';

export default function ShareSelectionScreen() {
    const {batchId} = useLocalSearchParams<{batchId?: string}>();
    const normalizedBatchId = typeof batchId === 'string' && batchId.trim().length > 0 ? batchId.trim() : undefined;
    const router = useRouter();
    const model = useModel();
    const dark = useColorScheme() === 'dark';
    const insets = useSafeAreaInsets();
    const {library, refresh} = useFotosGalleryEntries(model);

    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [batch, setBatch] = useState<FotosSharedFileImportBatchSummary | null>(null);
    const [selectedHashes, setSelectedHashes] = useState<Set<string>>(() => new Set());
    const [collectionName, setCollectionName] = useState('');
    const [busyAction, setBusyAction] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [actionNotice, setActionNotice] = useState<string | null>(null);
    const [savedCollection, setSavedCollection] = useState<FotosCollection | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setLoadError(null);
        setActionError(null);
        setActionNotice(null);
        setSavedCollection(null);

        const controller = getFotosShareInboxAutoDrain(model);
        if (normalizedBatchId) {
            controller.markBatchPresented(normalizedBatchId);
        }

        void (async () => {
            try {
                const resolved = await controller.ensureBatchImported(normalizedBatchId, {
                    waitForBatch: id => waitForFotosShareInboxBatch(id),
                });
                if (cancelled) return;
                if (resolved) {
                    controller.markBatchPresented(resolved.batchId);
                    setBatch(resolved);
                    setSelectedHashes(new Set(resolved.syncedEntries.map(entry => entry.contentHash)));
                    refresh();
                } else {
                    setBatch(null);
                    setSelectedHashes(new Set());
                }
            } catch (error) {
                if (!cancelled) {
                    setLoadError(error instanceof Error ? error.message : String(error));
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [model, normalizedBatchId, refresh]);

    const items = useMemo(
        () => buildSharedSelectionItems(batch, library),
        [batch, library],
    );

    const summary = useMemo(
        () => summarizeSharedSelection(items, selectedHashes),
        [items, selectedHashes],
    );

    const editableCollections = useMemo(
        () => library.collections
            .filter(collection => isEditableFotosCollection(model.ownerId, collection.id))
            .sort((a, b) => a.name.localeCompare(b.name)),
        [library.collections, model.ownerId],
    );

    const allSelected = items.length > 0 && summary.selectedCount === items.length;

    const closeScreen = useCallback(() => {
        if (router.canGoBack()) {
            router.back();
        } else {
            router.replace('/(tabs)/library');
        }
    }, [router]);

    const toggleItem = useCallback((contentHash: string) => {
        setSelectedHashes(current => {
            const next = new Set(current);
            if (next.has(contentHash)) {
                next.delete(contentHash);
            } else {
                next.add(contentHash);
            }
            return next;
        });
    }, []);

    const toggleAll = useCallback(() => {
        if (allSelected) {
            setSelectedHashes(new Set());
        } else {
            setSelectedHashes(new Set(items.map(item => item.contentHash)));
        }
    }, [allSelected, items]);

    const applyToCollection = useCallback(async (target: {id: string} | {name: string}) => {
        const chosen = items
            .filter(item => selectedHashes.has(item.contentHash))
            .map(item => item.contentHash);
        if (chosen.length === 0 || busyAction) return;

        setBusyAction(true);
        setActionError(null);
        setActionNotice(null);
        try {
            const result = await model.addPhotosToCollection(chosen, target);
            setSavedCollection(result.collection);
            if ('name' in target) {
                setCollectionName('');
                const noun = chosen.length === 1 ? 'item' : 'items';
                setActionNotice(`Created "${result.collection.name}" with ${chosen.length} ${noun}.`);
            } else if (result.addedCount === 0) {
                setActionNotice(`All selected items are already in "${result.collection.name}".`);
            } else {
                const noun = result.addedCount === 1 ? 'item' : 'items';
                const extra = result.alreadyPresentCount > 0
                    ? ` (${result.alreadyPresentCount} already included)`
                    : '';
                setActionNotice(`Added ${result.addedCount} ${noun} to "${result.collection.name}"${extra}.`);
            }
            refresh();
        } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error));
        } finally {
            setBusyAction(false);
        }
    }, [busyAction, items, model, refresh, selectedHashes]);

    return (
        <KeyboardAvoidingView
            style={[styles.screen, {backgroundColor: screenBackground(dark), paddingTop: insets.top, paddingBottom: insets.bottom}]}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
            <View style={[styles.header, {borderBottomColor: borderColor(dark)}]}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close shared selection"
                    onPress={closeScreen}
                    style={styles.iconButton}
                >
                    <X size={22} color={textColor(dark)} />
                </Pressable>
                <View style={styles.headerCenter}>
                    <Text style={[styles.headerTitle, {color: textColor(dark)}]}>
                        Shared Selection
                    </Text>
                    {!loading && items.length > 0 ? (
                        <Text numberOfLines={1} style={[styles.headerSubtitle, {color: mutedTextColor(dark)}]}>
                            {formatSharedSelectionSubtitle(summary)}
                        </Text>
                    ) : null}
                </View>
                {!loading && items.length > 0 ? (
                    <Pressable
                        accessibilityRole="button"
                        onPress={toggleAll}
                        style={styles.headerAction}
                    >
                        <Text style={styles.accentActionText}>
                            {allSelected ? 'None' : 'All'}
                        </Text>
                    </Pressable>
                ) : (
                    <View style={styles.iconButton} />
                )}
            </View>

            {loading ? (
                <View style={styles.centered}>
                    <ActivityIndicator size="large" color={palette.accent} />
                    <Text style={[styles.statusText, {color: mutedTextColor(dark)}]}>
                        Preparing shared media…
                    </Text>
                </View>
            ) : loadError ? (
                <View style={styles.centered}>
                    <Text style={[styles.errorText, {textAlign: 'center'}]}>{loadError}</Text>
                    <Pressable
                        accessibilityRole="button"
                        onPress={closeScreen}
                        style={[styles.primaryButton, {paddingHorizontal: 22}]}
                    >
                        <Text style={styles.primaryButtonText}>Back to Library</Text>
                    </Pressable>
                </View>
            ) : items.length === 0 ? (
                <View style={styles.centered}>
                    <Layers size={34} color={mutedTextColor(dark)} />
                    <Text style={[styles.emptyTitle, {color: textColor(dark)}]}>
                        No shared media waiting
                    </Text>
                    <Text style={[styles.statusText, {color: mutedTextColor(dark), textAlign: 'center'}]}>
                        {batch?.issues.length
                            ? batch.issues[0].reason
                            : 'Select photos or videos in your native gallery and choose Share to fotos.one.'}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        onPress={closeScreen}
                        style={[styles.primaryButton, {paddingHorizontal: 22}]}
                    >
                        <Text style={styles.primaryButtonText}>Open Library</Text>
                    </Pressable>
                </View>
            ) : (
                <ScrollView
                    contentContainerStyle={styles.content}
                    keyboardShouldPersistTaps="handled"
                >
                    <View style={styles.grid}>
                        {items.map(item => {
                            const selected = selectedHashes.has(item.contentHash);
                            return (
                                <Pressable
                                    key={item.contentHash}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{checked: selected}}
                                    accessibilityLabel={`${item.name}${item.isVideo ? ', video' : ''}`}
                                    onPress={() => toggleItem(item.contentHash)}
                                    style={[
                                        styles.tile,
                                        {
                                            backgroundColor: mutedCardBackground(dark),
                                            borderColor: selected ? palette.accent : borderColor(dark),
                                            borderWidth: selected ? 2 : 1,
                                            opacity: selected ? 1 : 0.55,
                                        },
                                    ]}
                                >
                                    <FotosGalleryImage
                                        item={{
                                            asset: item.assetId ? {id: item.assetId} : undefined,
                                            entry: item.entry,
                                        }}
                                    />
                                    <View style={styles.tileTopRow} pointerEvents="none">
                                        {item.isVideo ? (
                                            <View style={styles.mediaBadge}>
                                                <Film size={12} color="#ffffff" />
                                            </View>
                                        ) : <View />}
                                        <View
                                            style={[
                                                styles.checkBadge,
                                                selected
                                                    ? {backgroundColor: palette.accent, borderColor: palette.accent}
                                                    : {backgroundColor: 'rgba(0,0,0,0.45)', borderColor: '#ffffff'},
                                            ]}
                                        >
                                            {selected ? <Check size={12} color="#ffffff" /> : null}
                                        </View>
                                    </View>
                                    {item.matchedExisting ? (
                                        <View style={styles.tileBottomBadge} pointerEvents="none">
                                            <Text numberOfLines={1} style={styles.tileBottomText}>In library</Text>
                                        </View>
                                    ) : null}
                                </Pressable>
                            );
                        })}
                    </View>

                    {batch?.issues.length ? (
                        <View style={[styles.card, {backgroundColor: mutedCardBackground(dark), borderColor: borderColor(dark)}]}>
                            <Text style={[styles.sectionTitle, {color: palette.danger}]}>
                                {batch.issues.length} item{batch.issues.length === 1 ? '' : 's'} could not be imported
                            </Text>
                            {batch.issues.slice(0, 3).map(issue => (
                                <Text
                                    key={`${issue.locator}:${issue.reason}`}
                                    style={{color: mutedTextColor(dark), fontSize: 13}}
                                >
                                    {issue.filename}: {issue.reason}
                                </Text>
                            ))}
                        </View>
                    ) : null}

                    <View style={[styles.card, {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)}]}>
                        <View style={styles.cardHeaderRow}>
                            <FolderPlus size={18} color={palette.accent} />
                            <Text style={[styles.sectionTitle, {color: textColor(dark)}]}>
                                Create a collection
                            </Text>
                        </View>
                        <TextInput
                            accessibilityLabel="New collection name"
                            value={collectionName}
                            onChangeText={setCollectionName}
                            editable={!busyAction}
                            placeholder="e.g. Weekend Trip"
                            placeholderTextColor={mutedTextColor(dark)}
                            returnKeyType="done"
                            onSubmitEditing={() => {
                                if (collectionName.trim() && summary.selectedCount > 0) {
                                    void applyToCollection({name: collectionName});
                                }
                            }}
                            style={[
                                styles.input,
                                {
                                    color: textColor(dark),
                                    backgroundColor: mutedCardBackground(dark),
                                    borderColor: borderColor(dark),
                                },
                            ]}
                        />
                        <Pressable
                            accessibilityRole="button"
                            disabled={busyAction || summary.selectedCount === 0 || !collectionName.trim()}
                            onPress={() => void applyToCollection({name: collectionName})}
                            style={[
                                styles.primaryButton,
                                (busyAction || summary.selectedCount === 0 || !collectionName.trim()) && styles.disabledButton,
                            ]}
                        >
                            {busyAction ? (
                                <ActivityIndicator color="#ffffff" />
                            ) : (
                                <Text style={styles.primaryButtonText}>
                                    Create Collection ({summary.selectedCount})
                                </Text>
                            )}
                        </Pressable>
                    </View>

                    {editableCollections.length > 0 ? (
                        <View style={[styles.card, {backgroundColor: cardBackground(dark), borderColor: borderColor(dark)}]}>
                            <Text style={[styles.sectionTitle, {color: textColor(dark)}]}>
                                Add to existing collection
                            </Text>
                            <View style={styles.collectionList}>
                                {editableCollections.map(collection => (
                                    <Pressable
                                        key={collection.id}
                                        accessibilityRole="button"
                                        disabled={busyAction || summary.selectedCount === 0}
                                        onPress={() => void applyToCollection({id: collection.id})}
                                        style={[
                                            styles.collectionRow,
                                            {
                                                backgroundColor: mutedCardBackground(dark),
                                                borderColor: borderColor(dark),
                                                opacity: busyAction || summary.selectedCount === 0 ? 0.55 : 1,
                                            },
                                        ]}
                                    >
                                        <View style={styles.collectionInfo}>
                                            <Text numberOfLines={1} style={[styles.collectionName, {color: textColor(dark)}]}>
                                                {collection.name}
                                            </Text>
                                            <Text style={{color: mutedTextColor(dark), fontSize: 12}}>
                                                {collection.photoHashes.size} {collection.photoHashes.size === 1 ? 'item' : 'items'}
                                            </Text>
                                        </View>
                                        <Text style={styles.accentActionText}>Add</Text>
                                    </Pressable>
                                ))}
                            </View>
                        </View>
                    ) : null}

                    {actionNotice ? (
                        <View style={[styles.card, {backgroundColor: cardBackground(dark), borderColor: palette.accent}]}>
                            <Text accessibilityLiveRegion="polite" style={[styles.noticeText, {color: textColor(dark)}]}>
                                {actionNotice}
                            </Text>
                            {savedCollection ? (
                                <FotosCollectionShare key={savedCollection.id} collections={[savedCollection]} dark={dark} />
                            ) : null}
                        </View>
                    ) : null}

                    {actionError ? (
                        <Text style={styles.errorText}>{actionError}</Text>
                    ) : null}

                    <Pressable
                        accessibilityRole="button"
                        onPress={closeScreen}
                        style={[
                            styles.secondaryButton,
                            {backgroundColor: mutedCardBackground(dark), borderColor: borderColor(dark)},
                        ]}
                    >
                        <Text style={[styles.secondaryButtonText, {color: textColor(dark)}]}>
                            Done — View in Library
                        </Text>
                    </Pressable>
                </ScrollView>
            )}
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create({
    screen: {flex: 1},
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderBottomWidth: StyleSheet.hairlineWidth,
        gap: 10,
    },
    iconButton: {
        width: 36,
        height: 36,
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerCenter: {
        flex: 1,
        alignItems: 'center',
        gap: 2,
    },
    headerTitle: {
        fontSize: 17,
        fontWeight: '700',
    },
    headerSubtitle: {
        fontSize: 12,
    },
    headerAction: {
        minWidth: 44,
        alignItems: 'flex-end',
        justifyContent: 'center',
        paddingVertical: 6,
    },
    accentActionText: {
        color: palette.accent,
        fontSize: 14,
        fontWeight: '700',
    },
    centered: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 28,
        gap: 14,
    },
    emptyTitle: {
        fontSize: 18,
        fontWeight: '700',
    },
    statusText: {
        fontSize: 14,
        lineHeight: 20,
    },
    content: {
        padding: 14,
        gap: 14,
        paddingBottom: 28,
    },
    grid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
    },
    tile: {
        width: '31.8%',
        aspectRatio: 1,
        borderRadius: 10,
        overflow: 'hidden',
        justifyContent: 'space-between',
        padding: 6,
    },
    tileTopRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    mediaBadge: {
        backgroundColor: 'rgba(0,0,0,0.55)',
        borderRadius: 6,
        paddingHorizontal: 5,
        paddingVertical: 3,
    },
    checkBadge: {
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
    },
    tileBottomBadge: {
        alignSelf: 'flex-start',
        backgroundColor: 'rgba(0,0,0,0.55)',
        borderRadius: 6,
        paddingHorizontal: 6,
        paddingVertical: 2,
    },
    tileBottomText: {
        color: '#ffffff',
        fontSize: 10,
        fontWeight: '600',
    },
    card: {
        borderRadius: 18,
        borderWidth: 1,
        padding: 16,
        gap: 12,
    },
    cardHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    sectionTitle: {
        fontSize: 15,
        fontWeight: '700',
    },
    input: {
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 11,
        fontSize: 15,
    },
    primaryButton: {
        borderRadius: 14,
        backgroundColor: palette.accent,
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 46,
        paddingVertical: 12,
    },
    disabledButton: {
        opacity: 0.5,
    },
    primaryButtonText: {
        color: '#ffffff',
        fontSize: 15,
        fontWeight: '700',
    },
    secondaryButton: {
        borderRadius: 14,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 46,
        paddingVertical: 12,
    },
    secondaryButtonText: {
        fontSize: 15,
        fontWeight: '600',
    },
    collectionList: {
        gap: 8,
    },
    collectionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 12,
    },
    collectionInfo: {
        flex: 1,
        gap: 2,
    },
    collectionName: {
        fontSize: 15,
        fontWeight: '600',
    },
    noticeText: {
        fontSize: 14,
        fontWeight: '600',
        lineHeight: 20,
    },
    errorText: {
        color: palette.danger,
        fontSize: 13,
        lineHeight: 18,
    },
});
