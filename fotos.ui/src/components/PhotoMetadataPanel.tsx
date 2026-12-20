import {useCallback, useEffect, useMemo, useState, type FormEvent, type HTMLAttributes} from 'react';
import {
    MAX_FOTOS_TAG_LENGTH,
    createFotosMetadataDraft,
    describeFotosVersionChanges,
    formatAperture,
    formatByteSize,
    formatFocalLength,
    formatMetadataTimestamp,
    formatShutterSpeed,
    formatVariantRole,
    normalizePhotoTag,
    validateFotosMetadataDraft,
    type FotosContentVersions,
    type FotosMediaVariantInfo,
    type FotosMetadataDraft,
    type FotosMetadataPatch,
} from '@refinio/fotos.core';
import type {PhotoEntry} from '../types/fotos.js';
import {CollapsibleSection} from './CollapsibleSection.js';

export interface PhotoMetadataPanelProps {
    photo: PhotoEntry;
    mediaSize?: {width: number; height: number} | null;
    versions?: FotosContentVersions | null;
    versionsLoading?: boolean;
    versionsError?: string | null;
    activeVariantHash?: string | null;
    onSelectVariant?: (variant: FotosMediaVariantInfo | null) => void;
    onUpdateMetadata?: (hash: string, patch: FotosMetadataPatch) => Promise<PhotoEntry | void> | void;
    onRestoreVersion?: (hash: string, targetEntryHash: string) => Promise<PhotoEntry | void> | void;
    onCompactVersions?: (hash: string) => Promise<boolean | void> | void;
    keepVersionHistory?: boolean;
    onKeepVersionHistoryChange?: (enabled: boolean) => void;
    editing?: boolean;
    onEditingChange?: (editing: boolean) => void;
    onRefreshVersions?: () => void;
}

export function PhotoMetadataPanel({
    photo,
    mediaSize = null,
    versions,
    versionsLoading = false,
    versionsError = null,
    activeVariantHash = null,
    onSelectVariant,
    onUpdateMetadata,
    onRestoreVersion,
    onCompactVersions,
    keepVersionHistory = false,
    onKeepVersionHistoryChange,
    editing: controlledEditing,
    onEditingChange,
    onRefreshVersions,
}: PhotoMetadataPanelProps) {
    const [uncontrolledEditing, setUncontrolledEditing] = useState(false);
    const editing = controlledEditing ?? uncontrolledEditing;
    const setEditing = useCallback((next: boolean) => {
        if (onEditingChange) {
            onEditingChange(next);
        } else {
            setUncontrolledEditing(next);
        }
    }, [onEditingChange]);

    const [draft, setDraft] = useState<FotosMetadataDraft>(() => createFotosMetadataDraft(photo));
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [newTag, setNewTag] = useState('');
    const [tagBusy, setTagBusy] = useState(false);
    const [tagError, setTagError] = useState<string | null>(null);
    const [versionBusyHash, setVersionBusyHash] = useState<string | null>(null);
    const [compacting, setCompacting] = useState(false);
    const [copiedHash, setCopiedHash] = useState(false);
    const [metadataOpen, setMetadataOpen] = useState(true);
    const [tagsOpen, setTagsOpen] = useState(true);
    const [versionsOpen, setVersionsOpen] = useState(true);

    useEffect(() => {
        if (editing) {
            setMetadataOpen(true);
        }
    }, [editing]);

    useEffect(() => {
        setDraft(createFotosMetadataDraft(photo));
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
    const updatedDisplay = formatMetadataTimestamp(photo.updatedAt);
    const focalDisplay = formatFocalLength(photo.exif?.focalLength);
    const apertureDisplay = formatAperture(photo.exif?.aperture);
    const shutterDisplay = formatShutterSpeed(photo.exif?.shutter);

    const handleCopyHash = useCallback(() => {
        if (!contentHash) return;
        void navigator.clipboard?.writeText(contentHash).then(() => {
            setCopiedHash(true);
            setTimeout(() => setCopiedHash(false), 1500);
        }).catch(() => {});
    }, [contentHash]);

    const handleSaveMetadata = useCallback(async (event: FormEvent) => {
        event.preventDefault();
        if (!onUpdateMetadata || saving) return;

        setSaveError(null);
        const validation = validateFotosMetadataDraft(draft);
        if (!validation.ok) {
            setSaveError(validation.error);
            return;
        }

        setSaving(true);
        try {
            await onUpdateMetadata(photo.hash, validation.patch);
            setEditing(false);
            onRefreshVersions?.();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
        } finally {
            setSaving(false);
        }
    }, [draft, onRefreshVersions, onUpdateMetadata, photo.hash, saving, setEditing]);

    const handleAddTag = useCallback(async (event: FormEvent) => {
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
            onRefreshVersions?.();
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
            onRefreshVersions?.();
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
            onRefreshVersions?.();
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
            onRefreshVersions?.();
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
    const showVersionsSection = versions !== undefined
        || versionsLoading
        || Boolean(versionsError)
        || Boolean(onKeepVersionHistoryChange)
        || Boolean(onRestoreVersion)
        || Boolean(onCompactVersions);

    return (
        <div className="space-y-5">
            {/* Metadata Display & Editor */}
            <CollapsibleSection
                label="Metadata"
                open={metadataOpen}
                onOpenChange={setMetadataOpen}
                actions={onUpdateMetadata ? (
                    editing ? (
                        <button
                            type="button"
                            onClick={() => {
                                setDraft(createFotosMetadataDraft(photo));
                                setSaveError(null);
                                setEditing(false);
                            }}
                            className="flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors"
                        >
                            <IconX className="w-3 h-3" />
                            Cancel
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => {
                                setDraft(createFotosMetadataDraft(photo));
                                setSaveError(null);
                                setMetadataOpen(true);
                                setEditing(true);
                            }}
                            aria-label="Edit metadata"
                            className="flex items-center gap-1 text-xs text-ink-muted hover:text-ink transition-colors"
                        >
                            <IconPencil className="w-3 h-3" />
                            Edit
                        </button>
                    )
                ) : undefined}
            >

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
                            <IconStar
                                className={`w-3.5 h-3.5 ${draft.favorite ? 'fill-amber-400 text-amber-400' : 'text-ink-muted'}`}
                                filled={draft.favorite}
                            />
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
                                    setDraft(createFotosMetadataDraft(photo));
                                    setSaveError(null);
                                    setEditing(false);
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
                        {capturedDisplay && <MetaRow label="Captured" value={formatMetadataTimestamp(capturedDisplay) ?? capturedDisplay} />}
                        {photo.exif?.camera && <MetaRow label="Camera" value={photo.exif.camera} />}
                        {photo.exif?.lens && <MetaRow label="Lens" value={photo.exif.lens} />}
                        {focalDisplay && <MetaRow label="Focal" value={focalDisplay} />}
                        {apertureDisplay && <MetaRow label="Aperture" value={apertureDisplay} />}
                        {shutterDisplay && <MetaRow label="Shutter" value={shutterDisplay} />}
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
                                    {copiedHash ? <IconCheck className="w-3 h-3 text-success shrink-0" /> : <IconCopy className="w-3 h-3 shrink-0 opacity-60" />}
                                </button>
                            </div>
                        )}
                        {saveError && (
                            <p role="alert" className="text-xs text-danger pt-1">{saveError}</p>
                        )}
                    </div>
                )}
            </CollapsibleSection>

            {/* Tags */}
            {(photo.tags.length > 0 || onUpdateMetadata) && (
                <CollapsibleSection
                    label="Tags"
                    open={tagsOpen}
                    onOpenChange={setTagsOpen}
                    actions={photo.tags.length > 0 ? (
                        <span className="text-[11px] text-ink-muted tabular-nums">{photo.tags.length}</span>
                    ) : undefined}
                >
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
                                            <IconX className="w-2.5 h-2.5" />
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
                                <IconPlus className="w-3.5 h-3.5" />
                            </button>
                        </form>
                    )}
                    {tagError && <p role="alert" className="text-xs text-danger mt-1">{tagError}</p>}
                </CollapsibleSection>
            )}

            {/* Content Versions: Media Variants + Metadata Versions */}
            {showVersionsSection && (
                <CollapsibleSection
                    label="Content Versions"
                    open={versionsOpen}
                    onOpenChange={setVersionsOpen}
                    actions={versionsLoading ? <span className="text-[11px] text-ink-muted">Loading…</span> : undefined}
                >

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
                                <IconLayers className="w-3 h-3" />
                                <span>Media variants ({visualVariants.length})</span>
                            </div>
                            <div className="space-y-1">
                                {visualVariants.map(variant => {
                                    const isSelected = activeVariantHash === variant.variantHash
                                        || (activeVariantHash === null && variant.role === 'original');
                                    const canPreview = Boolean(onSelectVariant)
                                        && (variant.role === 'original' || (variant.hasLocalBlob && Boolean(variant.blobHash)));
                                    const dims = variant.width && variant.height ? `${variant.width}\u00d7${variant.height}` : null;
                                    const sizeLabel = formatByteSize(variant.byteSize);
                                    const detailParts = [dims, sizeLabel, variant.mime].filter(Boolean).join(' · ');

                                    return (
                                        <button
                                            key={variant.variantHash}
                                            type="button"
                                            disabled={!canPreview}
                                            onClick={() => onSelectVariant?.(variant.role === 'original' ? null : variant)}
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
                                                    {isSelected && <IconEye className="w-3 h-3 text-accent" />}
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
                                    <IconSparkles className="w-3 h-3" />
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
                                <IconHistory className="w-3 h-3" />
                                <span>Metadata versions ({entryVersions.length})</span>
                            </div>
                            <div className="space-y-1">
                                {entryVersions.map((version, idx) => {
                                    const older = entryVersions[idx + 1];
                                    const changes = describeFotosVersionChanges(version, older);
                                    const versionNumber = entryVersions.length - idx;
                                    const timestamp = formatMetadataTimestamp(version.createdAt ?? version.updatedAt);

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
                                                        <IconRotateCcw className="w-2.5 h-2.5" />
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
                </CollapsibleSection>
            )}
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
    inputMode?: HTMLAttributes<HTMLInputElement>['inputMode'];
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

function IconX({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M18 6 6 18" /><path d="m6 6 12 12" />
        </svg>
    );
}

function IconPencil({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
        </svg>
    );
}

function IconPlus({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M5 12h14" /><path d="M12 5v14" />
        </svg>
    );
}

function IconCheck({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M20 6 9 17l-5-5" />
        </svg>
    );
}

function IconCopy({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </svg>
    );
}

function IconStar({className, filled}: {className?: string; filled?: boolean}) {
    return (
        <svg viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />
        </svg>
    );
}

function IconLayers({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
            <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
            <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
        </svg>
    );
}

function IconEye({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
            <circle cx="12" cy="12" r="3" />
        </svg>
    );
}

function IconSparkles({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
        </svg>
    );
}

function IconHistory({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" /><path d="M12 7v5l4 2" />
        </svg>
    );
}

function IconRotateCcw({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
        </svg>
    );
}
