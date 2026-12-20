import {useEffect, useMemo, useState, type ComponentType} from 'react';
import {Image, StyleSheet, View, type ViewProps} from 'react-native';
import {File} from 'expo-file-system';
import {Film} from 'lucide-react-native';
import {readFotosOriginal} from '@refinio/fotos.core/filesystem';
import {requireMediaExpoImage, type MediaExpoImageProps} from '@refinio/media.expo';
import {normalizeFilename} from '@refinio/one.core-expo/system/storage-base';
import {getInstanceIdHash} from '@refinio/one.core/lib/instance.js';
import {onChumImportBatch} from '@refinio/one.core/lib/chum-sync.js';
import {getObjectWithType} from '@refinio/one.core/lib/storage-unversioned-objects.js';
import {evictGalleryPreviewUri, getCachedGalleryPreviewUri, resolveGalleryPreview} from '../services/FotosGalleryPreview';
import type {FotosGalleryItem} from '../services/FotosMobileGallery';

type PhotoKitImageProps = ViewProps & MediaExpoImageProps;
let PhotoKitImage: ComponentType<PhotoKitImageProps> | undefined;

const MAX_INLINE_PREVIEW_BYTES = 16 * 1024 * 1024;
const isHash = (value: string) => /^[a-f0-9]{64}$/.test(value);

let galleryScrubbing = false;
const scrubEndListeners = new Set<() => void>();

export function isGalleryScrubbing(): boolean {
    return galleryScrubbing;
}

export function setGalleryScrubbing(active: boolean): void {
    if (galleryScrubbing === active) return;
    galleryScrubbing = active;
    if (!active && scrubEndListeners.size > 0) {
        const pending = [...scrubEndListeners];
        scrubEndListeners.clear();
        for (const listener of pending) listener();
    }
}

// A published reference is enough to start the native file load. Only a
// failed load needs to check storage or subscribe to an incoming BLOB.
function useStoredThumbnail(hash: string | undefined, instanceId: string | undefined) {
    const source = useMemo(() => hash && instanceId && isHash(hash)
        ? {uri: normalizeFilename(hash), rechecked: false}
        : undefined, [hash, instanceId]);
    const [failed, setFailed] = useState<typeof source>();
    useEffect(() => {
        if (!source || failed !== source) return;
        const stop = onChumImportBatch.addListener(({batch}) => {
            if (batch.imported.some(item => item.kind === 'blob' && String(item.hash) === hash)) {
                setFailed(undefined);
            }
        });
        // The file may have arrived after the decoder opened it and before
        // subscription. Retry an existing file once, including a corrupt file.
        if (!source.rechecked) {
            source.rechecked = true;
            if (new File(source.uri).exists) setFailed(undefined);
        }
        return stop;
    }, [hash, source, failed]);
    return {uri: source !== failed ? source?.uri : undefined, onError: () => setFailed(source)};
}

export function FotosGalleryImage({
    item, resizeMode = 'cover', allowNetworkAccess,
}: {
    item: {asset?: Pick<NonNullable<FotosGalleryItem['asset']>, 'id' | 'modificationTime' | 'hasAdjustments'>; localAssetId?: string; entry?: FotosGalleryItem['entry']};
    resizeMode?: 'cover' | 'contain';
    allowNetworkAccess?: boolean;
}) {
    const entry = item.entry;
    const thumb = entry?.thumb;
    const assetId = item.asset?.id ?? item.localAssetId;
    const isVideo = Boolean(entry?.mime?.toLowerCase().startsWith('video/'));
    const effectiveNetworkAccess = allowNetworkAccess ?? (resizeMode === 'cover');
    const modified = item.asset?.modificationTime;
    // Indexed thumbnails describe the original. PhotoKit renders edits applied
    // in Photos, including when indexing has already caught up to that revision.
    const preferLocal = Boolean(assetId) && (resizeMode === 'contain' || item.asset?.hasAdjustments ||
        modified === undefined || Math.trunc(modified) !== Date.parse(entry?.updatedAt ?? ''));
    const instanceId = entry ? getInstanceIdHash() : undefined;
    const stored = useStoredThumbnail(preferLocal ? undefined : thumb, instanceId);
    const previewKey = instanceId && entry && !stored.uri && !assetId ? `${instanceId}:${entry.contentHash}:${resizeMode}` : undefined;
    const isPreviewable = Boolean(entry && instanceId && previewKey && isHash(entry.contentHash) && !isVideo &&
        entry.mime.toLowerCase().startsWith('image/') && entry.size <= MAX_INLINE_PREVIEW_BYTES);
    const [thumbnail, setThumbnail] = useState<{key: string; uri: string}>();
    const [evictedPreviewKey, setEvictedPreviewKey] = useState<string>();
    const cachedPreviewUri = useMemo(() => {
        if (!isPreviewable || !instanceId || !entry || evictedPreviewKey === previewKey) return undefined;
        return getCachedGalleryPreviewUri(instanceId, entry, resizeMode);
    }, [entry, evictedPreviewKey, instanceId, isPreviewable, previewKey, resizeMode]);

    useEffect(() => {
        if (!entry || !instanceId || !previewKey || !isPreviewable || cachedPreviewUri) return;
        let disposed = false;
        let running = false;
        let pending = false;
        let ready = false;
        let stop: (() => void) | undefined;
        const dependencies = new Set([...entry.variants ?? []].map(String));
        const unresolvedVariants = new Set(entry.variants ?? []);

        const readOriginal = async () => {
            try {
                return await readFotosOriginal(entry);
            } catch (error) {
                if (!(error instanceof Error) || error.name !== 'FileNotFoundError') throw error;
                let discovered = false;
                // Healthy originals use the shared reader once. Only a failed
                // read needs to discover which exact BLOB arrival can unblock it.
                for (const hash of unresolvedVariants) {
                    try {
                        const variant = await getObjectWithType(hash, 'FotosMediaVariant');
                        unresolvedVariants.delete(hash);
                        if (variant.role === 'original' && variant.contentHash === entry.contentHash && variant.blob) {
                            const blob = String(variant.blob);
                            if (!dependencies.has(blob)) { dependencies.add(blob); discovered = true; }
                        }
                    } catch (missing) {
                        if (!(missing instanceof Error) || missing.name !== 'FileNotFoundError') throw missing;
                    }
                }
                // A BLOB may have arrived before its dependency was discovered.
                // One recheck closes that race; later work is arrival-driven.
                if (discovered && !disposed) return readFotosOriginal(entry);
                throw error;
            }
        };

        const load = async () => {
            if (disposed || ready) return;
            if (running) { pending = true; return; }
            running = true;
            try {
                const uri = await resolveGalleryPreview(instanceId, entry, resizeMode, readOriginal);
                if (!disposed) setThumbnail({key: previewKey, uri});
                ready = true;
                stop?.();
                stop = undefined;
            } catch {
                // Keep the placeholder until an exact referenced media arrival.
            } finally {
                running = false;
                if (pending) { pending = false; void load(); }
            }
        };
        let onScrubEnd: (() => void) | undefined;
        const start = () => {
            if (disposed || ready) return;
            stop = onChumImportBatch.addListener(({batch}) => {
                if (disposed || ready) return;
                if (batch.imported.some(item =>
                    (item.kind === 'blob' || item.type === 'FotosMediaVariant') && dependencies.has(String(item.hash)))) {
                    void load();
                }
            });
            void load();
        };
        if (galleryScrubbing && resizeMode === 'cover') {
            onScrubEnd = () => {
                onScrubEnd = undefined;
                start();
            };
            scrubEndListeners.add(onScrubEnd);
        } else {
            start();
        }

        return () => {
            disposed = true;
            if (onScrubEnd) scrubEndListeners.delete(onScrubEnd);
            stop?.();
            stop = undefined;
        };
    }, [cachedPreviewUri, entry, instanceId, isPreviewable, previewKey, resizeMode]);

    if (stored.uri) {
        return <Image accessible={false} style={StyleSheet.absoluteFill} source={{uri: stored.uri}}
            resizeMode={resizeMode} onError={stored.onError} />;
    }

    if (assetId) {
        PhotoKitImage ??= requireMediaExpoImage<PhotoKitImageProps>();
        return <PhotoKitImage style={StyleSheet.absoluteFill} assetId={assetId} resizeMode={resizeMode} allowNetworkAccess={effectiveNetworkAccess} />;
    }

    const previewUri = cachedPreviewUri ?? (thumbnail && thumbnail.key === previewKey ? thumbnail.uri : undefined);
    if (previewUri && instanceId && entry && previewKey) {
        return <Image accessible={false} style={StyleSheet.absoluteFill} source={{uri: previewUri}} resizeMode={resizeMode}
            onError={() => {
                evictGalleryPreviewUri(instanceId, entry, resizeMode);
                setEvictedPreviewKey(previewKey);
                setThumbnail(undefined);
            }} />;
    }

    if (isVideo) {
        return (
            <View style={[StyleSheet.absoluteFill, styles.videoPlaceholder]}>
                <Film size={28} color="#d4d4d8" />
            </View>
        );
    }

    return null;
}

const styles = StyleSheet.create({
    videoPlaceholder: {
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#1f2937',
    },
});
