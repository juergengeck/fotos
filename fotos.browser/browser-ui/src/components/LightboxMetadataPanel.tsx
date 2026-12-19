import {useCallback, useEffect, useMemo, useState} from 'react';
import {
    Check,
    Copy,
    Eye,
    History,
    Layers,
    Pencil,
    Plus,
    RotateCcw,
    Sparkles,
    Star,
    X,
} from 'lucide-react';
import type {PhotoEntry} from '@/types/fotos';
import {MAX_FOTOS_TAG_LENGTH, type FotosMediaVariantRole} from '@refinio/fotos.core';
import {
    describeVersionChanges,
    formatByteSize,
    normalizePhotoTag,
    type PhotoContentVersions,
    type PhotoMediaVariantInfo,
    type PhotoMetadataPatch,
} from '@/lib/photoMetadata';

interface MetadataDraft {
    name: string;
    favorite: boolean;
    capturedAt: string;
    camera: string;
    lens: string;
    focalLength: string;
    aperture: string;
    shutter: string;
    iso: string;
    gpsLat: string;
    gpsLon: string;
}

function createDraftFromPhoto(photo: PhotoEntry): MetadataDraft {
    return {
        name: photo.name ?? '',
        favorite: photo.favorite === true,
        capturedAt: photo.exif?.date ?? photo.capturedAt ?? '',
        camera: photo.exif?.camera ?? '',
        lens: photo.exif?.lens ?? '',
        focalLength: photo.exif?.focalLength ?? '',
        aperture: photo.exif?.aperture ?? '',
        shutter: photo.exif?.shutter ?? '',
        iso: photo.exif?.iso !== undefined ? String(photo.exif.iso) : '',
        gpsLat: photo.exif?.gps ? String(photo.exif.gps.lat) : '',
        gpsLon: photo.exif?.gps ? String(photo.exif.gps.lon) : '',
    };
}

function formatTimestamp(value: string | number | null | undefined): string | null {
    if (value === null || value === undefined || value === '') return null;
    const date = typeof value === 'number' ? new Date(value) : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return typeof value === 'string' ? value : null;
    }
    return date.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function formatVariantRole(role: FotosMediaVariantRole): string {
    switch (role) {
        case 'original': return 'Original';
        case 'preview': return 'Preview';
        case 'thumbnail': return 'Thumbnail';
        case 'edit': return 'Edit';
        case 'transcode': return 'Transcode';
        case 'face-crop': return 'Face crop';
        case 'analysis-input': return 'Analysis input';
        case 'analysis-output': return 'Analysis output';
    }
}

export interface LightboxMetadataPanelProps {
    photo: PhotoEntry;
    mediaSize: {width: number; height: number} | null;
    versions: PhotoContentVersions | null;
    versionsLoading: boolean;
    versionsError: string | null;
    activeVariantHash: string | null;
    onSelectVariant: (variant: PhotoMediaVariantInfo | null) => void;
    onUpdateMetadata?: (hash: string, patch: PhotoMetadataPatch) => Promise<PhotoEntry | void> | void;
    onRestoreVersion?: (hash: string, targetEntryHash: string) => Promise<PhotoEntry | void> | void;
    onCompactVersions?: (hash: string) => Promise<boolean | void> | void;
    keepVersionHistory?: boolean;
    onKeepVersionHistoryChange?: (enabled: boolean) => void;
    editing: boolean;
    onEditingChange: (editing: boolean) => void;
    onRefreshVersions: () => void;
}

export function LightboxMetadataPanel({
    photo,
    mediaSize,
    versions,
    versionsLoading,
    versionsError,
    activeVariantHash,
    onSelectVariant,
    onUpdateMetadata,
    onRestoreVersion,
    onCompactVersions,
    keepVersionHistory = false,
    onKeepVersionHistoryChange,
    editing,
    onEditingChange,
    onRefreshVersions,
}: LightboxMetadataPanelProps) {
    const [draft, setDraft] = useState<MetadataDraft>(() => createDraftFromPhoto(photo));
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [newTag, setNewTag] = useState('');
    const [tagBusy, setTagBusy] = useState(false);
    const [tagError, setTagError] = useState<string | null>(null);
    const [versionBusyHash, setVersionBusyHash] = useState<string | null>(null);
    const [compacting, setCompacting] = useState(false);
    const [copiedHash, setCopiedHash] = useState(false);

    useEffect(() => {
        setDraft(createDraftFromPhoto(photo));
        setSaveError(null);
        setTagError(null);
        setNewTag('');
    }, [photo]);

    const contentHash = photo.contentHash ?? photo.hash;
    const width = photo.exif?.width ?? mediaSize?.width;
    const height = photo.exif?.height ?? mediaSize?.height;
    const dimensions = width && height ? `${width}\u00d7${height}` : null;
    const fileSize = photo.size > 0 ? formatByteSize(photo.size) : null;
    const capturedDisplay = photo.exif?.date ?? photo.capturedAt ?? null;
    const updatedDisplay = formatTimestamp(photo.updatedAt);

    const handleCopyHash = useCallback(() => {
        if (!contentHash) return;
        void navigator.clipboard?.writeText(contentHash).then(() => {
            setCopiedHash(true);
            setTimeout(() => setCopiedHash(false), 1500);
        }).catch(() => {});
    }, [contentHash]);

    const handleSaveMetadata = useCallback(async (event: React.FormEvent) => {
        event.preventDefault();
        if (!onUpdateMetadata || saving) return;

        setSaveError(null);
        let isoValue: number | null = null;
        if (draft.iso.trim()) {
            const parsedIso = Number(draft.iso.trim());
            if (!Number.isFinite(parsedIso) || parsedIso <= 0 || !Number.isInteger(parsedIso)) {
                setSaveError('ISO must be a positive whole number.');
                return;
            }
            isoValue = parsedIso;
        }

        let gpsValue: {lat: number; lon: number} | null = null;
        const latStr = draft.gpsLat.trim();
        const lonStr = draft.gpsLon.trim();
        if (latStr || lonStr) {
            if (!latStr || !lonStr) {
                setSaveError('Enter both latitude and longitude for GPS coordinates.');
                return;
            }
            const lat = Number(latStr);
            const lon = Number(lonStr);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
                setSaveError('GPS latitude must be -90..90 and longitude -180..180.');
                return;
            }
            gpsValue = {lat, lon};
        }

        const trimmedName = draft.name.trim();
        if (!trimmedName) {
            setSaveError('Name cannot be empty.');
            return;
        }

        const patch: PhotoMetadataPatch = {
            name: trimmedName,
            favorite: draft.favorite,
            capturedAt: draft.capturedAt.trim() || null,
            exif: {
                date: draft.capturedAt.trim() || null,
                camera: draft.camera.trim() || null,
                lens: draft.lens.trim() || null,
                focalLength: draft.focalLength.trim() || null,
                aperture: draft.aperture.trim() || null,
                shutter: draft.shutter.trim() || null,
                iso: isoValue,
                gps: gpsValue,
            },
        };

        setSaving(true);
        try {
            await onUpdateMetadata(photo.hash, patch);
            onEditingChange(false);
            onRefreshVersions();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setSaving(false);
        }
    }, [draft, onEditingChange, onRefreshVersions, onUpdateMetadata, photo.hash, saving]);

    const handleAddTag = useCallback(async (event: React.FormEvent) => {
        event.preventDefault();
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

        if (photo.tags.some(existing => existing.toLowerCase() === normalized.toLowerCase())) {
            setNewTag('');
            return;
        }

        setTagBusy(true);
        try {
            await onUpdateMetadata(photo.hash, {tags: [...photo.tags, normalized]});
            setNewTag('');
            onRefreshVersions();
        } catch (error) {
            setTagError(error instanceof Error ? error.message : String(error));
        } finally {
            setTagBusy(false);
        }
    }, [newTag, onRefreshVersions, onUpdateMetadata, photo.hash, photo.tags, tagBusy]);

    const handleRemoveTag = useCallback(async (tagToRemove: string) => {
        if (!onUpdateMetadata || tagBusy) return;
        setTagError(null);
        setTagBusy(true);
        try {
            const nextTags = photo.tags.filter(tag => tag !== tagToRemove);
            await onUpdateMetadata(photo.hash, {tags: nextTags});
            onRefreshVersions();
        } catch (error) {
            setTagError(error instanceof Error ? error.message : String(error));
        } finally {
            setTagBusy(false);
        }
    }, [onRefreshVersions, onUpdateMetadata, photo.hash, photo.tags, tagBusy]);

    const handleRestore = useCallback(async (entryHash: string) => {
        if (!onRestoreVersion || versionBusyHash) return;
        setVersionBusyHash(entryHash);
        setSaveError(null);
        try {
            await onRestoreVersion(photo.hash, entryHash);
            onRefreshVersions();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setVersionBusyHash(null);
        }
    }, [onRefreshVersions, onRestoreVersion, photo.hash, versionBusyHash]);

    const handleCompact = useCallback(async () => {
        if (!onCompactVersions || compacting) return;
        setCompacting(true);
        setSaveError(null);
        try {
            await onCompactVersions(photo.hash);
            onRefreshVersions();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setCompacting(false);
        }
    }, [compacting, onCompactVersions, onRefreshVersions, photo.hash]);

    const {visualVariants, analysisVariants} = useMemo(() => {
        const all = versions?.variants ?? [];
        return {
            visualVariants: all.filter(variant => variant.isVisual),
            analysisVariants: all.filter(variant => !variant.isVisual),
        };
    }, [versions?.variants]);

    const entryVersions = versions?.entryVersions ?? [];

    return (
        <div className="space-y-5">
            {/* Metadata Display & Editor */}
            <div>
                <div className="flex items-center justify-between mb-1.5">
                    <div className="text-xs text-ink-muted uppercase tracking-wider font-medium">Metadata</div>
                    {onUpdateMetadata && (
                        editing ? (
                            <button
                                type="button"
                                onClick={() => {
                                    setDraft(createDraftFromPhoto(photo));
                                    setSaveError(null);
                                    onEditingChange(false);
                                }}
                                className="flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors"
                            >
                                <X className="w-3 h-3" />
                                Cancel
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => {
                                    setDraft(createDraftFromPhoto(photo));
                                    setSaveError(null);
                                    onEditingChange(true);
                                }}
                                aria-label="Edit metadata"
                                className="flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors"
                            >
                                <Pencil className="w-3 h-3" />
                                Edit
                            </button>
                        )
                    )}
                </div>

                {editing ? (
                    <form onSubmit={handleSaveMetadata} className="space-y-2.5" aria-label="Edit photo metadata">
                        <FieldInput
                            id="meta-name"
                            label="Name"
                            value={draft.name}
                            onChange={value => setDraft(prev => ({...prev, name: value}))}
                            disabled={saving}
                        />
                        <label className="flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={draft.favorite}
                                onChange={event => setDraft(prev => ({...prev, favorite: event.target.checked}))}
                                disabled={saving}
                                className="h-3.5 w-3.5 accent-accent"
                            />
                            <Star className={`w-3.5 h-3.5 ${draft.favorite ? 'fill-amber-400 text-amber-400' : 'text-ink-muted'}`} />
                            Favorite
                        </label>
                        <FieldInput
                            id="meta-date"
                            label="Captured"
                            value={draft.capturedAt}
                            placeholder="YYYY-MM-DD HH:MM:SS"
                            onChange={value => setDraft(prev => ({...prev, capturedAt: value}))}
                            disabled={saving}
                        />
                        <FieldInput
                            id="meta-camera"
                            label="Camera"
                            value={draft.camera}
                            placeholder="e.g. Fujifilm X-T5"
                            onChange={value => setDraft(prev => ({...prev, camera: value}))}
                            disabled={saving}
                        />
                        <FieldInput
                            id="meta-lens"
                            label="Lens"
                            value={draft.lens}
                            placeholder="e.g. 35mm f/1.4"
                            onChange={value => setDraft(prev => ({...prev, lens: value}))}
                            disabled={saving}
                        />
                        <div className="grid grid-cols-2 gap-2">
                            <FieldInput
                                id="meta-focal"
                                label="Focal length"
                                value={draft.focalLength}
                                placeholder="35 mm"
                                onChange={value => setDraft(prev => ({...prev, focalLength: value}))}
                                disabled={saving}
                            />
                            <FieldInput
                                id="meta-aperture"
                                label="Aperture"
                                value={draft.aperture}
                                placeholder="f/2.8"
                                onChange={value => setDraft(prev => ({...prev, aperture: value}))}
                                disabled={saving}
                            />
                            <FieldInput
                                id="meta-shutter"
                                label="Shutter"
                                value={draft.shutter}
                                placeholder="1/250s"
                                onChange={value => setDraft(prev => ({...prev, shutter: value}))}
                                disabled={saving}
                            />
                            <FieldInput
                                id="meta-iso"
                                label="ISO"
                                value={draft.iso}
                                placeholder="400"
                                inputMode="numeric"
                                onChange={value => setDraft(prev => ({...prev, iso: value}))}
                                disabled={saving}
                            />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <FieldInput
                                id="meta-gps-lat"
                                label="GPS Lat"
                                value={draft.gpsLat}
                                placeholder="52.5200"
                                inputMode="decimal"
                                onChange={value => setDraft(prev => ({...prev, gpsLat: value}))}
                                disabled={saving}
                            />
                            <FieldInput
                                id="meta-gps-lon"
                                label="GPS Lon"
                                value={draft.gpsLon}
                                placeholder="13.4050"
                                inputMode="decimal"
                                onChange={value => setDraft(prev => ({...prev, gpsLon: value}))}
                                disabled={saving}
                            />
                        </div>

                        {saveError && (
                            <p role="alert" className="text-xs text-danger">{saveError}</p>
                        )}

                        <div className="flex items-center gap-2 pt-1">
                            <button
                                type="submit"
                                disabled={saving}
                                className="flex-1 rounded-md bg-accent px-2.5 py-1.5 text-xs font-medium text-ink-on-accent hover:bg-accent-hover transition-colors disabled:opacity-50"
                            >
                                {saving ? 'Saving…' : 'Save metadata'}
                            </button>
                            <button
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                    setDraft(createDraftFromPhoto(photo));
                                    setSaveError(null);
                                    onEditingChange(false);
                                }}
                                className="rounded-md border border-line-subtle bg-subtle px-2.5 py-1.5 text-xs text-ink-muted hover:text-ink transition-colors"
                            >
                                Cancel
                            </button>
                        </div>
                    </form>
                ) : (
                    <div className="space-y-1">
                        {photo.favorite && <MetaRow label="Favorite" value="Yes" />}
                        {capturedDisplay && <MetaRow label="Captured" value={formatTimestamp(capturedDisplay) ?? capturedDisplay} />}
                        {photo.exif?.camera && <MetaRow label="Camera" value={photo.exif.camera} />}
                        {photo.exif?.lens && <MetaRow label="Lens" value={photo.exif.lens} />}
                        {photo.exif?.focalLength && <MetaRow label="Focal" value={photo.exif.focalLength} />}
                        {photo.exif?.aperture && <MetaRow label="Aperture" value={photo.exif.aperture} />}
                        {photo.exif?.shutter && <MetaRow label="Shutter" value={photo.exif.shutter} />}
                        {photo.exif?.iso !== undefined && <MetaRow label="ISO" value={String(photo.exif.iso)} />}
                        {photo.exif?.gps && (
                            <MetaRow
                                label="GPS"
                                value={`${photo.exif.gps.lat.toFixed(5)}, ${photo.exif.gps.lon.toFixed(5)}`}
                            />
                        )}
                        {dimensions && <MetaRow label="Dimensions" value={dimensions} />}
                        {fileSize && <MetaRow label="File size" value={fileSize} />}
                        {photo.mimeType && <MetaRow label="Format" value={photo.mimeType} />}
                        {photo.folderPath && <MetaRow label="Folder" value={photo.folderPath} />}
                        {updatedDisplay && <MetaRow label="Updated" value={updatedDisplay} />}
                        {contentHash && (
                            <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="text-ink-muted shrink-0">Content ID</span>
                                <button
                                    type="button"
                                    onClick={handleCopyHash}
                                    title={contentHash}
                                    aria-label="Copy content hash"
                                    className="flex items-center gap-1 font-mono text-ink-secondary hover:text-ink transition-colors truncate"
                                >
                                    <span>{contentHash.slice(0, 12)}…</span>
                                    {copiedHash ? <Check className="w-3 h-3 text-success shrink-0" /> : <Copy className="w-3 h-3 shrink-0 opacity-60" />}
                                </button>
                            </div>
                        )}
                        {saveError && (
                            <p role="alert" className="text-xs text-danger pt-1">{saveError}</p>
                        )}
                    </div>
                )}
            </div>

            {/* Tags */}
            {(photo.tags.length > 0 || onUpdateMetadata) && (
                <div>
                    <div className="text-xs text-ink-muted uppercase tracking-wider font-medium mb-1.5">Tags</div>
                    {photo.tags.length > 0 ? (
                        <div className="flex flex-wrap gap-1 mb-2">
                            {photo.tags.map(tag => (
                                <span
                                    key={tag}
                                    className="inline-flex items-center gap-1 bg-subtle text-xs text-ink-secondary px-2 py-0.5 rounded-full border border-line-subtle"
                                >
                                    <span>{tag}</span>
                                    {onUpdateMetadata && (
                                        <button
                                            type="button"
                                            disabled={tagBusy}
                                            onClick={() => { void handleRemoveTag(tag); }}
                                            aria-label={`Remove tag ${tag}`}
                                            className="text-ink-muted hover:text-danger transition-colors"
                                        >
                                            <X className="w-2.5 h-2.5" />
                                        </button>
                                    )}
                                </span>
                            ))}
                        </div>
                    ) : (
                        <p className="text-xs text-ink-muted mb-2">No tags yet</p>
                    )}

                    {onUpdateMetadata && (
                        <form onSubmit={handleAddTag} className="flex items-center gap-1.5">
                            <input
                                type="text"
                                value={newTag}
                                maxLength={MAX_FOTOS_TAG_LENGTH}
                                placeholder="Add tag…"
                                aria-label="Add tag"
                                disabled={tagBusy}
                                onChange={event => setNewTag(event.target.value)}
                                className="min-w-0 flex-1 rounded-md border border-line-subtle bg-field px-2 py-1 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                            />
                            <button
                                type="submit"
                                disabled={tagBusy || !newTag.trim()}
                                aria-label="Add tag"
                                className="flex items-center justify-center rounded-md border border-line-subtle bg-subtle px-2 py-1 text-xs text-ink-secondary hover:text-ink hover:bg-hover transition-colors disabled:opacity-40"
                            >
                                <Plus className="w-3.5 h-3.5" />
                            </button>
                        </form>
                    )}
                    {tagError && <p role="alert" className="text-xs text-danger mt-1">{tagError}</p>}
                </div>
            )}

            {/* Content Versions: Media Variants + Metadata Versions */}
            <div>
                <div className="flex items-center justify-between mb-1.5">
                    <div className="text-xs text-ink-muted uppercase tracking-wider font-medium">Content Versions</div>
                    {versionsLoading && <span className="text-[11px] text-ink-muted">Loading…</span>}
                </div>

                {/* Retention setting */}
                <div className="rounded-md border border-line-subtle bg-subtle px-2.5 py-2 mb-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-ink-secondary">
                            {keepVersionHistory ? 'Keeping version history' : 'Only latest version kept'}
                        </span>
                        {onKeepVersionHistoryChange && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    aria-label="Keep version history"
                                    checked={keepVersionHistory}
                                    onChange={event => onKeepVersionHistoryChange(event.target.checked)}
                                    className="h-3.5 w-3.5 accent-accent"
                                />
                                Keep history
                            </label>
                        )}
                    </div>
                    {entryVersions.length > 1 && onCompactVersions && (
                        <button
                            type="button"
                            disabled={compacting}
                            onClick={() => { void handleCompact(); }}
                            className="text-[11px] text-accent hover:underline disabled:opacity-50"
                        >
                            {compacting ? 'Compacting…' : `Keep latest only (prune ${entryVersions.length - 1} older)`}
                        </button>
                    )}
                </div>

                {versionsError && (
                    <p role="alert" className="text-xs text-danger mb-2">{versionsError}</p>
                )}

                {/* Media Renditions / Variants */}
                {visualVariants.length > 0 && (
                    <div className="space-y-1.5 mb-3">
                        <div className="flex items-center gap-1 text-[11px] text-ink-muted font-medium">
                            <Layers className="w-3 h-3" />
                            <span>Media variants ({visualVariants.length})</span>
                        </div>
                        <div className="space-y-1">
                            {visualVariants.map(variant => {
                                const isSelected = activeVariantHash === variant.variantHash
                                    || (activeVariantHash === null && variant.role === 'original');
                                const canPreview = variant.role === 'original' || (variant.hasLocalBlob && Boolean(variant.blobHash));
                                const dims = variant.width && variant.height ? `${variant.width}\u00d7${variant.height}` : null;
                                const sizeLabel = formatByteSize(variant.byteSize);
                                const detailParts = [dims, sizeLabel, variant.mime].filter(Boolean).join(' · ');

                                return (
                                    <button
                                        key={variant.variantHash}
                                        type="button"
                                        disabled={!canPreview}
                                        onClick={() => onSelectVariant(variant.role === 'original' ? null : variant)}
                                        className={`w-full text-left rounded-md border px-2 py-1.5 transition-colors ${
                                            isSelected
                                                ? 'border-accent-border bg-active text-ink'
                                                : canPreview
                                                    ? 'border-line-subtle bg-subtle text-ink-secondary hover:bg-hover hover:text-ink'
                                                    : 'border-line-subtle bg-subtle/60 text-ink-muted opacity-70 cursor-default'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2 text-xs">
                                            <span className="font-medium flex items-center gap-1">
                                                {formatVariantRole(variant.role)}
                                                {isSelected && <Eye className="w-3 h-3 text-accent" />}
                                            </span>
                                            <span className="text-[11px] text-ink-muted">
                                                {variant.hasLocalBlob ? 'Available' : 'Metadata only'}
                                            </span>
                                        </div>
                                        {detailParts && (
                                            <div className="text-[11px] font-mono text-ink-muted truncate mt-0.5">
                                                {detailParts}
                                            </div>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                        {analysisVariants.length > 0 && (
                            <div className="flex items-center gap-1 text-[11px] text-ink-muted px-1">
                                <Sparkles className="w-3 h-3" />
                                <span>
                                    {analysisVariants.length} analysis {analysisVariants.length === 1 ? 'output' : 'outputs'}
                                </span>
                            </div>
                        )}
                    </div>
                )}

                {/* Metadata Versions (FotosEntry) */}
                {entryVersions.length > 0 && (
                    <div className="space-y-1.5">
                        <div className="flex items-center gap-1 text-[11px] text-ink-muted font-medium">
                            <History className="w-3 h-3" />
                            <span>Metadata versions ({entryVersions.length})</span>
                        </div>
                        <div className="space-y-1">
                            {entryVersions.map((version, idx) => {
                                const older = entryVersions[idx + 1];
                                const changes = describeVersionChanges(version, older);
                                const versionNumber = entryVersions.length - idx;
                                const timestamp = formatTimestamp(version.createdAt ?? version.updatedAt);

                                return (
                                    <div
                                        key={`${version.entryHash}:${version.versionNodeHash ?? idx}`}
                                        className={`rounded-md border px-2 py-1.5 text-xs ${
                                            version.isCurrent
                                                ? 'border-accent-border bg-active/60'
                                                : 'border-line-subtle bg-subtle'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                                <span className={`font-medium ${version.isCurrent ? 'text-accent' : 'text-ink-secondary'}`}>
                                                    {version.isCurrent ? 'Latest' : `v${versionNumber}`}
                                                </span>
                                                <span className="font-mono text-[11px] text-ink-muted truncate" title={version.entryHash}>
                                                    {version.entryHash.slice(0, 8)}
                                                </span>
                                            </div>
                                            {!version.isCurrent && onRestoreVersion && version.entry && (
                                                <button
                                                    type="button"
                                                    disabled={versionBusyHash !== null}
                                                    onClick={() => { void handleRestore(version.entryHash); }}
                                                    className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-50 shrink-0"
                                                >
                                                    <RotateCcw className="w-2.5 h-2.5" />
                                                    {versionBusyHash === version.entryHash ? 'Restoring…' : 'Restore'}
                                                </button>
                                            )}
                                        </div>
                                        <div className="text-[11px] text-ink-muted mt-0.5 truncate">
                                            {changes.join(', ')}
                                            {timestamp ? ` · ${timestamp}` : ''}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

function MetaRow({label, value}: {label: string; value: string}) {
    return (
        <div className="flex justify-between gap-2 text-xs">
            <span className="text-ink-muted shrink-0">{label}</span>
            <span className="font-mono text-ink-secondary text-right truncate" title={value}>{value}</span>
        </div>
    );
}

function FieldInput({
    id,
    label,
    value,
    placeholder,
    inputMode,
    disabled,
    onChange,
}: {
    id: string;
    label: string;
    value: string;
    placeholder?: string;
    inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
    disabled?: boolean;
    onChange: (value: string) => void;
}) {
    return (
        <div className="space-y-0.5">
            <label htmlFor={id} className="block text-[11px] text-ink-muted">
                {label}
            </label>
            <input
                id={id}
                type="text"
                inputMode={inputMode}
                value={value}
                placeholder={placeholder}
                disabled={disabled}
                onChange={event => onChange(event.target.value)}
                className="w-full rounded-md border border-line-subtle bg-field px-2 py-1 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none disabled:opacity-50"
            />
        </div>
    );
}
