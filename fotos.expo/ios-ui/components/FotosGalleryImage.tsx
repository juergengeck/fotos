import {useEffect, useState, type ComponentType} from 'react';
import {Image, StyleSheet, View, type ViewProps} from 'react-native';
import {File, Paths} from 'expo-file-system';
import {Film} from 'lucide-react-native';
import {readFotosOriginal} from '@refinio/fotos.core/filesystem';
import {requireMediaExpoImage, type MediaExpoImageProps} from '@refinio/media.expo';
import {readBlobAsBase64} from '@refinio/one.core/lib/storage-blob.js';
import type {FotosGalleryItem} from '../services/FotosMobileGallery';

type PhotoKitImageProps = ViewProps & MediaExpoImageProps;
let PhotoKitImage: ComponentType<PhotoKitImageProps> | undefined;

const MAX_INLINE_PREVIEW_BYTES = 16 * 1024 * 1024;
const IMAGE_PREVIEW_EXTENSIONS: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/tiff': 'tiff',
    'image/avif': 'avif',
};

export function FotosGalleryImage({
    item, resizeMode = 'cover', allowNetworkAccess,
}: {
    item: {asset?: Pick<NonNullable<FotosGalleryItem['asset']>, 'id'>; entry?: FotosGalleryItem['entry']};
    resizeMode?: 'cover' | 'contain';
    allowNetworkAccess?: boolean;
}) {
    const entry = item.entry;
    const thumb = entry?.thumb;
    const assetId = item.asset?.id;
    const isVideo = Boolean(entry?.mime?.toLowerCase().startsWith('video/'));
    const effectiveNetworkAccess = allowNetworkAccess ?? (resizeMode === 'cover');
    const [thumbnail, setThumbnail] = useState<{key: string; uri: string}>();

    useEffect(() => {
        if (assetId || !entry) return;
        let disposed = false;

        if (thumb) {
            void readBlobAsBase64(thumb).then(bytes => {
                const mime = bytes.startsWith('iVBORw') ? 'png' : bytes.startsWith('UklGR') ? 'webp' : 'jpeg';
                if (!disposed) setThumbnail({key: `thumb:${thumb}`, uri: `data:image/${mime};base64,${bytes}`});
            }).catch(() => {});
            return () => { disposed = true; };
        }

        if (!isVideo && entry.mime.toLowerCase().startsWith('image/') && entry.size <= MAX_INLINE_PREVIEW_BYTES) {
            const ext = IMAGE_PREVIEW_EXTENSIONS[entry.mime.toLowerCase()] ?? 'jpg';
            const previewKey = `original:${entry.contentHash}`;
            void (async () => {
                try {
                    const cacheFile = new File(Paths.cache, `fotos-preview-${entry.contentHash}.${ext}`);
                    if (!cacheFile.exists) {
                        const {content} = await readFotosOriginal(entry);
                        if (disposed) return;
                        cacheFile.create({intermediates: true, overwrite: true});
                        cacheFile.write(new Uint8Array(content));
                    }
                    if (!disposed) {
                        setThumbnail({key: previewKey, uri: cacheFile.uri});
                    }
                } catch {
                    // Leave empty placeholder if original blob is unavailable locally.
                }
            })();
        }

        return () => { disposed = true; };
    }, [assetId, entry, isVideo, thumb]);

    if (assetId) {
        PhotoKitImage ??= requireMediaExpoImage<PhotoKitImageProps>();
        return <PhotoKitImage style={StyleSheet.absoluteFill} assetId={assetId} resizeMode={resizeMode} allowNetworkAccess={effectiveNetworkAccess} />;
    }

    const expectedKey = thumb ? `thumb:${thumb}` : entry ? `original:${entry.contentHash}` : undefined;
    if (thumbnail && expectedKey && thumbnail.key === expectedKey) {
        return <Image accessible={false} style={StyleSheet.absoluteFill} source={{uri: thumbnail.uri}} resizeMode={resizeMode} />;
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
