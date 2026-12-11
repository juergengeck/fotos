import {useCallback} from 'react';
import type {PhotoGridProps as SharedPhotoGridProps} from '@refinio/fotos.ui';
import {PhotoGrid as SharedPhotoGrid} from '@refinio/fotos.ui';
import {getMediaPlaybackKind} from '@refinio/media.core/media-types';
import {InlineMediaPlayer} from './InlineMediaPlayer.js';
import type {PhotoEntry} from '@/types/fotos';

const canPlayPhotoInline = (photo: PhotoEntry) => getMediaPlaybackKind(photo.name, photo.mimeType) !== 'image';

export function PhotoGrid({getFileUrl, ...props}: SharedPhotoGridProps<PhotoEntry> & {
    getFileUrl?: (path: string) => Promise<string>;
}) {
    const renderInlinePlayer = useCallback(
        (photo: PhotoEntry) => <InlineMediaPlayer photo={photo} getFileUrl={getFileUrl!} />,
        [getFileUrl],
    );
    return (
        <SharedPhotoGrid
            {...props}
            canPlayInline={canPlayPhotoInline}
            renderInlinePlayer={getFileUrl ? renderInlinePlayer : undefined}
            loadingLabel="Scanning one/ folders..."
        />
    );
}
