import {useCallback, useEffect, useMemo, useState} from 'react';
import {
    Pressable,
    StyleSheet,
    Switch,
    Text,
    TextInput,
    View,
} from 'react-native';
import {Download, Pencil, Plus, RotateCcw, Star, X} from 'lucide-react-native';
import {
    MAX_FOTOS_TAG_LENGTH,
    createFotosMetadataDraftFromEntry,
    describeFotosVersionChanges,
    formatAperture,
    formatByteSize,
    formatFocalLength,
    formatMetadataTimestamp,
    formatShutterSpeed,
    formatVariantRole,
    normalizePhotoTag,
    validateFotosMetadataDraft,
    type FotosCollection,
    type FotosContentVersions,
    type FotosEntry,
    type FotosMetadataDraft,
    type FotosMetadataPatch,
    type traceFotosAcquisitions,
} from '@refinio/fotos.core';
import {
    borderColor,
    cardBackground,
    mutedCardBackground,
    mutedTextColor,
    palette,
    textColor,
} from '../../src/theme';
import {FotosCollectionShare} from './FotosCollectionShare';

export interface FotosMetadataSectionProps {
    dark: boolean;
    name: string;
    hash?: string;
    photoDetails?: FotosEntry;
    ownedEntry?: FotosEntry;
    activeAssetId?: string;
    fallbackLocation?: {latitude: number; longitude: number};
    collections: FotosCollection[];
    editableCollections: FotosCollection[];
    faceCount?: number;
    peopleNames: string[];
    traces?: Awaited<ReturnType<typeof traceFotosAcquisitions>>;
    versions?: FotosContentVersions | null;
    versionsLoading?: boolean;
    keepVersionHistory?: boolean;
    onKeepVersionHistoryChange?: (enabled: boolean) => void;
    onUpdateMetadata?: (patch: FotosMetadataPatch) => Promise<void>;
    onRestoreVersion?: (targetEntryHash: string) => Promise<void>;
    onCompactVersions?: () => Promise<void>;
    onAddToCollection?: (target: {id: string} | {name: string}) => Promise<void>;
    onAddToLibrary?: () => Promise<void>;
    onSaveToApplePhotos?: () => Promise<void>;
    showAddToLibrary?: boolean;
    showSaveToApplePhotos?: boolean;
    busy?: boolean;
    message?: string;
}

export function FotosMetadataSection({
    dark,
    name,
    hash,
    photoDetails,
    ownedEntry,
    activeAssetId,
    fallbackLocation,
    collections,
    editableCollections,
    faceCount,
    peopleNames,
    traces,
    versions,
    versionsLoading = false,
    keepVersionHistory = false,
    onKeepVersionHistoryChange,
    onUpdateMetadata,
    onRestoreVersion,
    onCompactVersions,
    onAddToCollection,
    onAddToLibrary,
    onSaveToApplePhotos,
    showAddToLibrary = false,
    showSaveToApplePhotos = false,
    busy = false,
    message,
}: FotosMetadataSectionProps) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<FotosMetadataDraft>(() => createFotosMetadataDraftFromEntry(photoDetails, name));
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [newTag, setNewTag] = useState('');
    const [tagBusy, setTagBusy] = useState(false);
    const [tagError, setTagError] = useState<string | null>(null);
    const [showCollections, setShowCollections] = useState(false);
    const [collectionName, setCollectionName] = useState('');
    const [versionBusyHash, setVersionBusyHash] = useState<string | null>(null);
    const [compacting, setCompacting] = useState(false);

    useEffect(() => {
        setDraft(createFotosMetadataDraftFromEntry(photoDetails, name));
        setEditing(false);
        setSaveError(null);
        setTagError(null);
        setNewTag('');
        setShowCollections(false);
        setCollectionName('');
    }, [hash, activeAssetId, photoDetails, name]);

    const currentTags = useMemo(
        () => (photoDetails?.tags?.size ? [...photoDetails.tags].sort((a, b) => a.localeCompare(b)) : []),
        [photoDetails?.tags],
    );

    const canEdit = Boolean(ownedEntry && onUpdateMetadata);
    const muted = mutedTextColor(dark);
    const primary = textColor(dark);
    const border = borderColor(dark);
    const surface = cardBackground(dark);
    const surfaceMuted = mutedCardBackground(dark);

    const handleSaveMetadata = useCallback(async () => {
        if (!onUpdateMetadata || saving) return;
        setSaveError(null);
        const validation = validateFotosMetadataDraft(draft);
        if (!validation.ok) {
            setSaveError(validation.error);
            return;
        }
        setSaving(true);
        try {
            await onUpdateMetadata(validation.patch);
            setEditing(false);
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setSaving(false);
        }
    }, [draft, onUpdateMetadata, saving]);

    const handleAddTag = useCallback(async () => {
        if (!onUpdateMetadata || tagBusy) return;
        setTagError(null);
        let normalized: string;
        try {
            normalized = normalizePhotoTag(newTag);
        } catch (error) {
            setTagError(error instanceof Error ? error.message : String(error));
            return;
        }
        if (!normalized) return;
        if (currentTags.some(existing => existing.toLowerCase() === normalized.toLowerCase())) {
            setNewTag('');
            return;
        }
        setTagBusy(true);
        try {
            await onUpdateMetadata({tags: [...currentTags, normalized]});
            setNewTag('');
        } catch (error) {
            setTagError(error instanceof Error ? error.message : String(error));
        } finally {
            setTagBusy(false);
        }
    }, [currentTags, newTag, onUpdateMetadata, tagBusy]);

    const handleRemoveTag = useCallback(async (tagToRemove: string) => {
        if (!onUpdateMetadata || tagBusy) return;
        setTagError(null);
        setTagBusy(true);
        try {
            await onUpdateMetadata({tags: currentTags.filter(tag => tag !== tagToRemove)});
        } catch (error) {
            setTagError(error instanceof Error ? error.message : String(error));
        } finally {
            setTagBusy(false);
        }
    }, [currentTags, onUpdateMetadata, tagBusy]);

    const handleRestore = useCallback(async (entryHash: string) => {
        if (!onRestoreVersion || versionBusyHash) return;
        setVersionBusyHash(entryHash);
        setSaveError(null);
        try {
            await onRestoreVersion(entryHash);
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setVersionBusyHash(null);
        }
    }, [onRestoreVersion, versionBusyHash]);

    const handleCompact = useCallback(async () => {
        if (!onCompactVersions || compacting) return;
        setCompacting(true);
        setSaveError(null);
        try {
            await onCompactVersions();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setCompacting(false);
        }
    }, [compacting, onCompactVersions]);

    const capturedRaw = photoDetails?.exifDate ?? photoDetails?.capturedAt;
    const capturedDisplay = capturedRaw ? (formatMetadataTimestamp(capturedRaw) ?? capturedRaw) : undefined;
    const updatedDisplay = formatMetadataTimestamp(photoDetails?.updatedAt) ?? undefined;
    const focalDisplay = formatFocalLength(photoDetails?.exifFocalLength) ?? undefined;
    const apertureDisplay = formatAperture(photoDetails?.exifAperture) ?? undefined;
    const shutterDisplay = formatShutterSpeed(photoDetails?.exifShutter) ?? undefined;
    const dimensions = photoDetails?.exifWidth && photoDetails?.exifHeight
        ? `${photoDetails.exifWidth}\u00d7${photoDetails.exifHeight}`
        : undefined;
    const fileSize = photoDetails?.size && photoDetails.size > 0 ? formatByteSize(photoDetails.size) : undefined;
    const lat = photoDetails?.exifGpsLat ?? fallbackLocation?.latitude;
    const lon = photoDetails?.exifGpsLon ?? fallbackLocation?.longitude;
    const gpsDisplay = typeof lat === 'number' && typeof lon === 'number'
        ? `${lat.toFixed(5)}, ${lon.toFixed(5)}`
        : undefined;

    const metadataRows: Array<[string, string | number | undefined]> = [
        ['Favorite', photoDetails?.favorite ? 'Yes' : undefined],
        ['Captured', capturedDisplay],
        ['Camera', photoDetails?.exifCamera],
        ['Lens', photoDetails?.exifLens],
        ['Focal length', focalDisplay],
        ['Aperture', apertureDisplay],
        ['Shutter', shutterDisplay],
        ['ISO', photoDetails?.exifIso],
        ['GPS', gpsDisplay],
        ['Dimensions', dimensions],
        ['File size', fileSize],
        ['Format', photoDetails?.mime],
        ['Albums', collections.map(collection => collection.name).join(', ') || undefined],
        ['Faces detected', faceCount],
        ['People', peopleNames.join(', ') || undefined],
        ['Updated', updatedDisplay],
        ['Local gallery locator', activeAssetId],
        ['Content hash', hash],
    ];

    const visualVariants = useMemo(
        () => (versions?.variants ?? []).filter(variant => variant.isVisual),
        [versions?.variants],
    );
    const entryVersions = versions?.entryVersions ?? [];

    return (
        <View style={styles.root}>
            {/* Metadata Display / Editor */}
            <View style={styles.section}>
                <View style={styles.sectionHeader}>
                    <Text style={[styles.sectionTitle, {color: muted}]}>METADATA</Text>
                    {canEdit ? (
                        editing ? (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Cancel metadata edit"
                                onPress={() => {
                                    setDraft(createFotosMetadataDraftFromEntry(photoDetails, name));
                                    setSaveError(null);
                                    setEditing(false);
                                }}
                                style={styles.inlineBtn}
                            >
                                <X size={14} color={muted} />
                                <Text style={[styles.inlineBtnText, {color: muted}]}>Cancel</Text>
                            </Pressable>
                        ) : (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Edit metadata"
                                onPress={() => {
                                    setDraft(createFotosMetadataDraftFromEntry(photoDetails, name));
                                    setSaveError(null);
                                    setEditing(true);
                                }}
                                style={styles.inlineBtn}
                            >
                                <Pencil size={14} color={palette.accent} />
                                <Text style={[styles.inlineBtnText, {color: palette.accent}]}>Edit</Text>
                            </Pressable>
                        )
                    ) : null}
                </View>

                {editing ? (
                    <View style={styles.form}>
                        <Field
                            label="Name"
                            value={draft.name}
                            onChangeText={value => setDraft(prev => ({...prev, name: value}))}
                            editable={!saving}
                            primary={primary}
                            muted={muted}
                            border={border}
                            surface={surface}
                        />
                        <View style={styles.switchRow}>
                            <View style={styles.switchLabel}>
                                <Star
                                    size={16}
                                    color={draft.favorite ? '#f59e0b' : muted}
                                    fill={draft.favorite ? '#f59e0b' : 'none'}
                                />
                                <Text style={{color: primary, fontSize: 14}}>Favorite</Text>
                            </View>
                            <Switch
                                value={draft.favorite}
                                onValueChange={value => setDraft(prev => ({...prev, favorite: value}))}
                                disabled={saving}
                                trackColor={{false: border, true: palette.accent}}
                            />
                        </View>
                        <Field
                            label="Captured"
                            value={draft.capturedAt}
                            placeholder="YYYY-MM-DD HH:MM:SS"
                            onChangeText={value => setDraft(prev => ({...prev, capturedAt: value}))}
                            editable={!saving}
                            primary={primary}
                            muted={muted}
                            border={border}
                            surface={surface}
                        />
                        <Field
                            label="Camera"
                            value={draft.camera}
                            placeholder="e.g. NIKON Zf"
                            onChangeText={value => setDraft(prev => ({...prev, camera: value}))}
                            editable={!saving}
                            primary={primary}
                            muted={muted}
                            border={border}
                            surface={surface}
                        />
                        <Field
                            label="Lens"
                            value={draft.lens}
                            placeholder="e.g. 35mm f/1.4"
                            onChangeText={value => setDraft(prev => ({...prev, lens: value}))}
                            editable={!saving}
                            primary={primary}
                            muted={muted}
                            border={border}
                            surface={surface}
                        />
                        <View style={styles.gridRow}>
                            <View style={styles.gridCol}>
                                <Field
                                    label="Focal length"
                                    value={draft.focalLength}
                                    placeholder="35 mm"
                                    onChangeText={value => setDraft(prev => ({...prev, focalLength: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                            <View style={styles.gridCol}>
                                <Field
                                    label="Aperture"
                                    value={draft.aperture}
                                    placeholder="f/2.8"
                                    onChangeText={value => setDraft(prev => ({...prev, aperture: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                        </View>
                        <View style={styles.gridRow}>
                            <View style={styles.gridCol}>
                                <Field
                                    label="Shutter"
                                    value={draft.shutter}
                                    placeholder="1/250s"
                                    onChangeText={value => setDraft(prev => ({...prev, shutter: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                            <View style={styles.gridCol}>
                                <Field
                                    label="ISO"
                                    value={draft.iso}
                                    placeholder="400"
                                    keyboardType="number-pad"
                                    onChangeText={value => setDraft(prev => ({...prev, iso: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                        </View>
                        <View style={styles.gridRow}>
                            <View style={styles.gridCol}>
                                <Field
                                    label="GPS Lat"
                                    value={draft.gpsLat}
                                    placeholder="52.5200"
                                    keyboardType="numbers-and-punctuation"
                                    onChangeText={value => setDraft(prev => ({...prev, gpsLat: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                            <View style={styles.gridCol}>
                                <Field
                                    label="GPS Lon"
                                    value={draft.gpsLon}
                                    placeholder="13.4050"
                                    keyboardType="numbers-and-punctuation"
                                    onChangeText={value => setDraft(prev => ({...prev, gpsLon: value}))}
                                    editable={!saving}
                                    primary={primary}
                                    muted={muted}
                                    border={border}
                                    surface={surface}
                                />
                            </View>
                        </View>
                        {saveError ? <Text style={styles.errorText}>{saveError}</Text> : null}
                        <View style={styles.formActions}>
                            <Pressable
                                accessibilityRole="button"
                                disabled={saving}
                                onPress={() => void handleSaveMetadata()}
                                style={[styles.primaryBtn, saving && styles.disabled]}
                            >
                                <Text style={styles.primaryBtnText}>{saving ? 'Saving…' : 'Save metadata'}</Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                disabled={saving}
                                onPress={() => {
                                    setDraft(createFotosMetadataDraftFromEntry(photoDetails, name));
                                    setSaveError(null);
                                    setEditing(false);
                                }}
                                style={[styles.secondaryBtn, {borderColor: border, backgroundColor: surfaceMuted}]}
                            >
                                <Text style={{color: primary, fontWeight: '600', fontSize: 13}}>Cancel</Text>
                            </Pressable>
                        </View>
                    </View>
                ) : (
                    <View style={styles.metaList}>
                        {metadataRows.filter(([, value]) => value !== undefined).map(([label, value]) => (
                            <View key={label} style={[styles.metaRow, {borderBottomColor: border}]}>
                                <Text style={[styles.metaLabel, {color: muted}]}>{label}</Text>
                                <Text selectable style={[styles.metaValue, {color: primary}]}>{String(value)}</Text>
                            </View>
                        ))}
                        {saveError ? <Text style={styles.errorText}>{saveError}</Text> : null}
                    </View>
                )}
            </View>

            {/* Tags */}
            {currentTags.length > 0 || canEdit ? (
                <View style={styles.section}>
                    <Text style={[styles.sectionTitle, {color: muted}]}>TAGS</Text>
                    {currentTags.length > 0 ? (
                        <View style={styles.tagWrap}>
                            {currentTags.map(tag => (
                                <View
                                    key={tag}
                                    style={[styles.tagChip, {backgroundColor: surfaceMuted, borderColor: border}]}
                                >
                                    <Text style={{color: primary, fontSize: 13}}>{tag}</Text>
                                    {canEdit ? (
                                        <Pressable
                                            accessibilityRole="button"
                                            accessibilityLabel={`Remove tag ${tag}`}
                                            hitSlop={6}
                                            disabled={tagBusy}
                                            onPress={() => void handleRemoveTag(tag)}
                                        >
                                            <X size={13} color={muted} />
                                        </Pressable>
                                    ) : null}
                                </View>
                            ))}
                        </View>
                    ) : (
                        <Text style={{color: muted, fontSize: 13}}>No tags yet</Text>
                    )}
                    {canEdit ? (
                        <View style={styles.tagInputRow}>
                            <TextInput
                                accessibilityLabel="New photo tag"
                                value={newTag}
                                onChangeText={setNewTag}
                                onSubmitEditing={() => void handleAddTag()}
                                maxLength={MAX_FOTOS_TAG_LENGTH}
                                placeholder="Add tag…"
                                placeholderTextColor={muted}
                                editable={!tagBusy && !busy}
                                style={[styles.input, styles.tagInput, {color: primary, borderColor: border, backgroundColor: surface}]}
                            />
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Add tag"
                                disabled={tagBusy || busy || !newTag.trim()}
                                onPress={() => void handleAddTag()}
                                style={[
                                    styles.addTagBtn,
                                    {borderColor: border, backgroundColor: surfaceMuted},
                                    (tagBusy || busy || !newTag.trim()) && styles.disabled,
                                ]}
                            >
                                <Plus size={16} color={palette.accent} />
                                <Text style={styles.action}>Add</Text>
                            </Pressable>
                        </View>
                    ) : null}
                    {tagError ? <Text style={styles.errorText}>{tagError}</Text> : null}
                </View>
            ) : null}

            {/* Collections */}
            {ownedEntry && onAddToCollection ? (
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={[styles.sectionTitle, {color: muted}]}>COLLECTIONS</Text>
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => setShowCollections(current => !current)}
                        >
                            <Text style={styles.action}>{showCollections ? 'Hide' : 'Add to collection'}</Text>
                        </Pressable>
                    </View>
                    {showCollections ? (
                        <View style={styles.collectionBox}>
                            {editableCollections.map(collection => {
                                const inCollection = collection.photoHashes.has(ownedEntry.contentHash);
                                return (
                                    <Pressable
                                        key={collection.id}
                                        accessibilityRole="button"
                                        disabled={busy || inCollection}
                                        onPress={() => void onAddToCollection({id: collection.id}).then(() => setShowCollections(false))}
                                        style={[styles.collectionOption, {borderColor: border, backgroundColor: surface}]}
                                    >
                                        <Text style={{color: primary, fontSize: 14}}>
                                            {collection.name}{inCollection ? ' ✓' : ''}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                            <TextInput
                                accessibilityLabel="New collection name"
                                value={collectionName}
                                onChangeText={setCollectionName}
                                placeholder="New collection name"
                                placeholderTextColor={muted}
                                style={[styles.input, {color: primary, borderColor: border, backgroundColor: surface}]}
                            />
                            <Pressable
                                accessibilityRole="button"
                                disabled={busy || !collectionName.trim()}
                                onPress={() => {
                                    const nextName = collectionName;
                                    void onAddToCollection({name: nextName}).then(() => {
                                        setCollectionName('');
                                        setShowCollections(false);
                                    });
                                }}
                                style={[styles.primaryBtn, (busy || !collectionName.trim()) && styles.disabled]}
                            >
                                <Text style={styles.primaryBtnText}>Create collection</Text>
                            </Pressable>
                        </View>
                    ) : null}
                    <FotosCollectionShare collections={collections} dark={dark} />
                </View>
            ) : null}

            {/* Content Versions */}
            {ownedEntry && (versionsLoading || entryVersions.length > 0 || visualVariants.length > 0 || onKeepVersionHistoryChange) ? (
                <View style={styles.section}>
                    <View style={styles.sectionHeader}>
                        <Text style={[styles.sectionTitle, {color: muted}]}>CONTENT VERSIONS</Text>
                        {versionsLoading ? <Text style={{color: muted, fontSize: 12}}>Loading…</Text> : null}
                    </View>

                    {onKeepVersionHistoryChange ? (
                        <View style={[styles.card, {backgroundColor: surfaceMuted, borderColor: border}]}>
                            <View style={styles.switchRow}>
                                <Text style={{color: primary, fontSize: 13, flex: 1}}>
                                    {keepVersionHistory ? 'Keeping version history' : 'Only latest version kept'}
                                </Text>
                                <Switch
                                    accessibilityLabel="Keep version history"
                                    value={keepVersionHistory}
                                    onValueChange={onKeepVersionHistoryChange}
                                    trackColor={{false: border, true: palette.accent}}
                                />
                            </View>
                            {entryVersions.length > 1 && onCompactVersions ? (
                                <Pressable
                                    accessibilityRole="button"
                                    disabled={compacting}
                                    onPress={() => void handleCompact()}
                                    style={{marginTop: 6}}
                                >
                                    <Text style={styles.action}>
                                        {compacting ? 'Compacting…' : `Keep latest only (prune ${entryVersions.length - 1} older)`}
                                    </Text>
                                </Pressable>
                            ) : null}
                        </View>
                    ) : null}

                    {visualVariants.length > 0 ? (
                        <View style={styles.subList}>
                            <Text style={{color: muted, fontSize: 12, fontWeight: '600'}}>
                                Media variants ({visualVariants.length})
                            </Text>
                            {visualVariants.map(variant => {
                                const dims = variant.width && variant.height ? `${variant.width}\u00d7${variant.height}` : null;
                                const sizeLabel = formatByteSize(variant.byteSize);
                                const detail = [dims, sizeLabel, variant.mime].filter(Boolean).join(' · ');
                                return (
                                    <View
                                        key={variant.variantHash}
                                        style={[styles.card, {backgroundColor: surface, borderColor: border}]}
                                    >
                                        <View style={styles.versionHeader}>
                                            <Text style={{color: primary, fontWeight: '600', fontSize: 13}}>
                                                {formatVariantRole(variant.role)}
                                            </Text>
                                            <Text style={{color: muted, fontSize: 12}}>
                                                {variant.hasLocalBlob ? 'Available' : 'Metadata only'}
                                            </Text>
                                        </View>
                                        {detail ? <Text style={{color: muted, fontSize: 12, marginTop: 2}}>{detail}</Text> : null}
                                    </View>
                                );
                            })}
                        </View>
                    ) : null}

                    {entryVersions.length > 0 ? (
                        <View style={styles.subList}>
                            <Text style={{color: muted, fontSize: 12, fontWeight: '600'}}>
                                Metadata versions ({entryVersions.length})
                            </Text>
                            {entryVersions.map((version, idx) => {
                                const older = entryVersions[idx + 1];
                                const changes = describeFotosVersionChanges(version, older);
                                const versionNumber = entryVersions.length - idx;
                                const timestamp = formatMetadataTimestamp(version.createdAt ?? version.updatedAt);
                                return (
                                    <View
                                        key={`${version.entryHash}:${version.versionNodeHash ?? idx}`}
                                        style={[
                                            styles.card,
                                            {
                                                backgroundColor: surface,
                                                borderColor: version.isCurrent ? palette.accent : border,
                                            },
                                        ]}
                                    >
                                        <View style={styles.versionHeader}>
                                            <Text style={{color: version.isCurrent ? palette.accent : primary, fontWeight: '600', fontSize: 13}}>
                                                {version.isCurrent ? 'Latest' : `v${versionNumber}`} · {version.entryHash.slice(0, 8)}
                                            </Text>
                                            {!version.isCurrent && onRestoreVersion && version.entry ? (
                                                <Pressable
                                                    accessibilityRole="button"
                                                    disabled={versionBusyHash !== null}
                                                    onPress={() => void handleRestore(version.entryHash)}
                                                    style={styles.inlineBtn}
                                                >
                                                    <RotateCcw size={12} color={palette.accent} />
                                                    <Text style={[styles.inlineBtnText, {color: palette.accent}]}>
                                                        {versionBusyHash === version.entryHash ? 'Restoring…' : 'Restore'}
                                                    </Text>
                                                </Pressable>
                                            ) : null}
                                        </View>
                                        <Text style={{color: muted, fontSize: 12, marginTop: 2}}>
                                            {changes.join(', ')}{timestamp ? ` · ${timestamp}` : ''}
                                        </Text>
                                    </View>
                                );
                            })}
                        </View>
                    ) : null}
                </View>
            ) : null}

            {/* Acquisition Provenance */}
            {traces?.length ? (
                <View style={styles.section}>
                    <Text style={[styles.sectionTitle, {color: muted}]}>ACQUISITION PROVENANCE</Text>
                    {traces.map(trace => (
                        <Text key={trace.observation} selectable style={{color: primary, fontSize: 13}}>
                            {trace.complete ? 'Complete' : 'Partial'} · {trace.observations.length} observation(s){'\n'}
                            {trace.observation}
                        </Text>
                    ))}
                </View>
            ) : null}

            {/* Actions */}
            {showAddToLibrary && onAddToLibrary ? (
                <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void onAddToLibrary()}
                    style={[styles.primaryBtn, busy && styles.disabled]}
                >
                    <Text style={styles.primaryBtnText}>{busy ? 'Adding to Fotos…' : 'Add to Fotos'}</Text>
                </Pressable>
            ) : null}

            {showSaveToApplePhotos && onSaveToApplePhotos ? (
                <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => void onSaveToApplePhotos()}
                    style={styles.saveRow}
                >
                    <Download size={18} color={palette.accent} />
                    <Text style={styles.action}>{busy ? 'Loading original…' : 'Save to Apple Photos'}</Text>
                </Pressable>
            ) : null}

            {message ? <Text style={{color: primary, fontSize: 13}}>{message}</Text> : null}
        </View>
    );
}

function Field({
    label,
    value,
    placeholder,
    keyboardType,
    editable,
    onChangeText,
    primary,
    muted,
    border,
    surface,
}: {
    label: string;
    value: string;
    placeholder?: string;
    keyboardType?: 'default' | 'number-pad' | 'numbers-and-punctuation';
    editable: boolean;
    onChangeText: (value: string) => void;
    primary: string;
    muted: string;
    border: string;
    surface: string;
}) {
    return (
        <View style={styles.field}>
            <Text style={{color: muted, fontSize: 12}}>{label}</Text>
            <TextInput
                accessibilityLabel={label}
                value={value}
                placeholder={placeholder}
                placeholderTextColor={muted}
                keyboardType={keyboardType}
                editable={editable}
                onChangeText={onChangeText}
                style={[styles.input, {color: primary, borderColor: border, backgroundColor: surface}]}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    root: {gap: 20},
    section: {gap: 8},
    sectionHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
    sectionTitle: {fontSize: 11, fontWeight: '700', letterSpacing: 0.8},
    inlineBtn: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2},
    inlineBtnText: {fontSize: 13, fontWeight: '600'},
    metaList: {gap: 2},
    metaRow: {
        paddingVertical: 6,
        borderBottomWidth: StyleSheet.hairlineWidth,
        gap: 2,
    },
    metaLabel: {fontSize: 12},
    metaValue: {fontSize: 14},
    form: {gap: 10},
    field: {gap: 4},
    gridRow: {flexDirection: 'row', gap: 10},
    gridCol: {flex: 1},
    switchRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
    switchLabel: {flexDirection: 'row', alignItems: 'center', gap: 8},
    input: {
        minHeight: 40,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        fontSize: 14,
    },
    formActions: {flexDirection: 'row', gap: 10, paddingTop: 4},
    primaryBtn: {
        flex: 1,
        minHeight: 40,
        borderRadius: 8,
        backgroundColor: palette.accent,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 14,
    },
    primaryBtnText: {color: '#ffffff', fontWeight: '700', fontSize: 13},
    secondaryBtn: {
        minHeight: 40,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 14,
    },
    tagWrap: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
    tagChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
    },
    tagInputRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
    tagInput: {flex: 1},
    addTagBtn: {
        minHeight: 40,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
    },
    collectionBox: {gap: 8},
    collectionOption: {
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
    },
    card: {
        borderRadius: 8,
        borderWidth: 1,
        padding: 10,
    },
    subList: {gap: 6},
    versionHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
    saveRow: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4},
    action: {color: palette.accent, fontWeight: '700', fontSize: 13},
    errorText: {color: palette.danger, fontSize: 12},
    disabled: {opacity: 0.45},
});
