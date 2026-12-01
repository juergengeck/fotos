import {beforeEach, describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
    platform: 'ios' as 'ios' | 'android' | 'web',
    files: new Map<string, string>(),
    dirs: new Set<string>(),
}));

function joinUri(parent: string, child: string): string {
    return `${parent.replace(/\/+$/, '')}/${child.replace(/^\/+/, '')}`;
}

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return state.platform;
        },
    },
}));

vi.mock('expo-file-system', () => {
    class MockDirectory {
        readonly uri: string;
        constructor(parent: MockDirectory | string, name?: string) {
            const base = typeof parent === 'string' ? parent : parent.uri;
            this.uri = name ? joinUri(base, name) : base;
        }
        get exists() {
            return state.dirs.has(this.uri);
        }
        create() {
            state.dirs.add(this.uri);
        }
        list() {
            const prefix = `${this.uri}/`;
            const children = new Set<string>();
            for (const dir of state.dirs) {
                if (!dir.startsWith(prefix)) continue;
                const rest = dir.slice(prefix.length);
                if (!rest || rest.includes('/')) continue;
                children.add(dir);
            }
            return [...children].map(uri => new MockDirectory(uri));
        }
        delete() {
            for (const dir of [...state.dirs]) {
                if (dir === this.uri || dir.startsWith(`${this.uri}/`)) state.dirs.delete(dir);
            }
            for (const file of [...state.files.keys()]) {
                if (file.startsWith(`${this.uri}/`)) state.files.delete(file);
            }
        }
    }

    class MockFile {
        readonly uri: string;
        constructor(parent: MockDirectory | string, name?: string) {
            const base = typeof parent === 'string' ? parent : parent.uri;
            this.uri = name ? joinUri(base, name) : base;
        }
        get exists() {
            return state.files.has(this.uri);
        }
        async text() {
            const content = state.files.get(this.uri);
            if (content === undefined) throw new Error('File not found');
            return content;
        }
    }

    return {
        Directory: MockDirectory,
        File: MockFile,
        Paths: {
            get appleSharedContainers() {
                return {'group.fotos.ios': new MockDirectory('file:///ios-group')};
            },
            get document() {
                return new MockDirectory('file:///android-files');
            },
        },
    };
});

import {
    FOTOS_ANDROID_SHARE_INBOX_ID,
    FOTOS_SHARE_APP_GROUP_ID,
    getFotosShareInboxStatus,
    isFotosShareInboxBatchStaging,
    readFotosShareInboxBatches,
    waitForFotosShareInboxBatch,
} from './FotosShareInbox';

beforeEach(() => {
    state.platform = 'ios';
    state.files.clear();
    state.dirs.clear();
});

describe('FotosShareInbox', () => {
    it('reads staged batches from App Group on iOS and document filesDir on Android', async () => {
        state.platform = 'ios';
        const iosBatchDir = 'file:///ios-group/fotos-share-inbox/queue/ios-batch';
        state.dirs.add(iosBatchDir);
        state.files.set(
            `${iosBatchDir}/manifest.json`,
            JSON.stringify({
                batchId: 'ios-batch',
                createdAt: '2026-11-30T10:00:00Z',
                items: [{id: '1', relativePath: 'files/photo.heic', originalName: 'photo.heic', mimeType: 'image/heic'}],
            }),
        );

        expect(await getFotosShareInboxStatus()).toEqual({
            available: true,
            batchCount: 1,
            itemCount: 1,
            appGroupId: FOTOS_SHARE_APP_GROUP_ID,
        });

        state.platform = 'android';
        const androidBatchDir = 'file:///android-files/fotos-share-inbox/queue/android-batch';
        state.dirs.add(androidBatchDir);
        state.files.set(
            `${androidBatchDir}/manifest.json`,
            JSON.stringify({
                batchId: 'android-batch',
                createdAt: '2026-11-30T10:05:00Z',
                items: [{id: '2', relativePath: 'files/clip.mp4', originalName: 'clip.mp4', mimeType: 'video/mp4'}],
            }),
        );

        const androidStatus = await getFotosShareInboxStatus();
        expect(androidStatus).toEqual({
            available: true,
            batchCount: 1,
            itemCount: 1,
            appGroupId: FOTOS_ANDROID_SHARE_INBOX_ID,
        });
        const batches = await readFotosShareInboxBatches();
        expect(batches).toHaveLength(1);
        expect(batches[0].items[0].fileUri).toBe(`${androidBatchDir}/files/clip.mp4`);
    });

    it('skips batches that are still staging and waits until staging completes', async () => {
        state.platform = 'android';
        const batchDir = 'file:///android-files/fotos-share-inbox/queue/staging-batch';
        state.dirs.add(batchDir);
        state.files.set(`${batchDir}/.staging`, 'staging-batch');

        expect(isFotosShareInboxBatchStaging('staging-batch')).toBe(true);
        expect(await readFotosShareInboxBatches()).toEqual([]);

        setTimeout(() => {
            state.files.set(
                `${batchDir}/manifest.json`,
                JSON.stringify({
                    batchId: 'staging-batch',
                    createdAt: '2026-11-30T10:10:00Z',
                    items: [{id: '3', relativePath: 'files/pic.jpg', originalName: 'pic.jpg', mimeType: 'image/jpeg'}],
                }),
            );
            state.files.delete(`${batchDir}/.staging`);
        }, 25);

        const outcome = await waitForFotosShareInboxBatch('staging-batch', {
            timeoutMs: 1000,
            pollIntervalMs: 10,
        });
        expect(outcome).toBe('ready');
        expect(await readFotosShareInboxBatches()).toHaveLength(1);
    });
});
