// @vitest-environment jsdom

import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {PhotoEntry} from '@/types/fotos';
import type {PhotoContentVersions} from '@/lib/photoMetadata';
import {Lightbox} from './Lightbox.js';

function makePhoto(overrides: Partial<PhotoEntry> = {}): PhotoEntry {
    return {
        hash: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
        contentHash: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
        name: 'Bildschirmfoto 2025-10-29 um 16.02.png',
        managed: 'metadata',
        sourcePath: 'screenshots/Bildschirmfoto 2025-10-29 um 16.02.png',
        folderPath: 'screenshots',
        mimeType: 'image/png',
        tags: ['comics'],
        capturedAt: '2025-10-29T16:02:00.000Z',
        updatedAt: '2025-10-29T16:05:00.000Z',
        addedAt: '2025-10-29T16:02:00.000Z',
        size: 524_288,
        exif: {
            width: 2406,
            height: 888,
            camera: 'Mac Screenshot',
            aperture: 'f/2.8',
            iso: 100,
            gps: {lat: 52.52, lon: 13.405},
        },
        ...overrides,
    };
}

function makeVersions(overrides: Partial<PhotoContentVersions> = {}): PhotoContentVersions {
    return {
        entryIdHash: 'entry-id-hash',
        hasOneCoreEntry: true,
        entryVersions: [
            {
                entryHash: '2222222222222222',
                versionNodeHash: 'node-2',
                createdAt: Date.parse('2025-10-30T10:00:00.000Z'),
                isCurrent: true,
                name: 'Bildschirmfoto 2025-10-29 um 16.02.png',
                favorite: true,
                tags: ['comics'],
                variantCount: 2,
                entry: {
                    $type$: 'FotosEntry',
                    contentHash: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
                    streamId: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
                    mime: 'image/png',
                    size: 524_288,
                    favorite: true,
                    tags: new Set(['comics']),
                },
            },
            {
                entryHash: '1111111111111111',
                versionNodeHash: 'node-1',
                createdAt: Date.parse('2025-10-29T16:05:00.000Z'),
                isCurrent: false,
                name: 'Bildschirmfoto 2025-10-29 um 16.02.png',
                favorite: false,
                tags: [],
                variantCount: 1,
                entry: {
                    $type$: 'FotosEntry',
                    contentHash: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
                    streamId: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
                    mime: 'image/png',
                    size: 524_288,
                },
            },
        ],
        variants: [
            {
                variantHash: 'var-orig',
                contentHash: 'bc4bedc4c9761357b93033534a557af79a9e720c9e6c02ae8b86dd198a9209df',
                role: 'original',
                mime: 'image/png',
                byteSize: 524_288,
                width: 2406,
                height: 888,
                blobHash: 'blob-orig',
                hasLocalBlob: true,
                isVisual: true,
            },
            {
                variantHash: 'var-preview',
                contentHash: 'preview-hash',
                role: 'preview',
                mime: 'image/jpeg',
                byteSize: 120_000,
                width: 1920,
                height: 708,
                blobHash: 'blob-preview',
                hasLocalBlob: true,
                isVisual: true,
            },
        ],
        ...overrides,
    };
}

function setInputValue(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
}

describe('Lightbox metadata display, editing, and content versions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = false;
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('displays full photo metadata and available content versions with latest-only default', async () => {
        const photo = makePhoto();
        const versions = makeVersions();

        await act(async () => {
            root.render(
                <Lightbox
                    photos={[photo]}
                    index={0}
                    onIndexChange={vi.fn()}
                    onClose={vi.fn()}
                    onUpdateMetadata={vi.fn()}
                    onRestoreVersion={vi.fn()}
                    onCompactVersions={vi.fn()}
                    keepVersionHistory={false}
                    onKeepVersionHistoryChange={vi.fn()}
                    loadContentVersions={async () => versions}
                    getFileUrl={async path => `blob:${path}`}
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(container.textContent).toContain('2406×888');
        expect(container.textContent).toContain('512 KB');
        expect(container.textContent).toContain('image/png');
        expect(container.textContent).toContain('Mac Screenshot');
        expect(container.textContent).toContain('52.52000, 13.40500');
        expect(container.textContent).toContain('Only latest version kept');
        expect(container.textContent).toContain('Media variants (2)');
        expect(container.textContent).toContain('Original');
        expect(container.textContent).toContain('Preview');
        expect(container.textContent).toContain('Metadata versions (2)');
        expect(container.textContent).toContain('Latest');
    });

    it('edits metadata, manages tags, switches variants, toggles history, restores and compacts versions', async () => {
        const photo = makePhoto();
        const versions = makeVersions();
        const onUpdateMetadata = vi.fn(async () => undefined);
        const onRestoreVersion = vi.fn(async () => undefined);
        const onCompactVersions = vi.fn(async () => true);
        const onKeepVersionHistoryChange = vi.fn();
        const resolveVariantUrl = vi.fn(async () => 'data:image/jpeg;base64,abc');

        await act(async () => {
            root.render(
                <Lightbox
                    photos={[photo]}
                    index={0}
                    onIndexChange={vi.fn()}
                    onClose={vi.fn()}
                    onUpdateMetadata={onUpdateMetadata}
                    onRestoreVersion={onRestoreVersion}
                    onCompactVersions={onCompactVersions}
                    keepVersionHistory={false}
                    onKeepVersionHistoryChange={onKeepVersionHistoryChange}
                    loadContentVersions={async () => versions}
                    resolveVariantUrl={resolveVariantUrl}
                    getFileUrl={async path => `blob:${path}`}
                />,
            );
            await Promise.resolve();
            await Promise.resolve();
        });

        // Toggle keep version history
        const historyToggle = container.querySelector<HTMLInputElement>('input[aria-label="Keep version history"]');
        expect(historyToggle?.checked).toBe(false);
        await act(async () => {
            historyToggle?.click();
        });
        expect(onKeepVersionHistoryChange).toHaveBeenCalledWith(true);

        // Add a tag
        const tagInput = container.querySelector<HTMLInputElement>('input[aria-label="Add tag"]');
        expect(tagInput).not.toBeNull();
        await act(async () => {
            setInputValue(tagInput!, 'peanuts');
        });
        await act(async () => {
            tagInput!.form?.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
            await Promise.resolve();
        });
        expect(onUpdateMetadata).toHaveBeenCalledWith(photo.hash, {tags: ['comics', 'peanuts']});

        // Open metadata editor and save edited camera & name
        const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Edit metadata"]');
        expect(editBtn).not.toBeNull();
        await act(async () => {
            editBtn?.click();
        });
        const nameInput = container.querySelector<HTMLInputElement>('#meta-name');
        const cameraInput = container.querySelector<HTMLInputElement>('#meta-camera');
        expect(nameInput).not.toBeNull();
        expect(cameraInput).not.toBeNull();
        await act(async () => {
            setInputValue(nameInput!, 'Peanuts Comic.png');
            setInputValue(cameraInput!, 'Leica Q3');
        });
        await act(async () => {
            nameInput!.form?.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
            await Promise.resolve();
        });
        expect(onUpdateMetadata).toHaveBeenLastCalledWith(photo.hash, expect.objectContaining({
            name: 'Peanuts Comic.png',
            exif: expect.objectContaining({
                camera: 'Leica Q3',
                iso: 100,
                gps: {lat: 52.52, lon: 13.405},
            }),
        }));

        // Select preview media variant
        const previewBtn = Array.from(container.querySelectorAll('button')).find(
            button => button.textContent?.includes('Preview'),
        );
        expect(previewBtn).toBeDefined();
        await act(async () => {
            previewBtn?.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(resolveVariantUrl).toHaveBeenCalledWith(expect.objectContaining({role: 'preview'}));
        expect(container.textContent).toContain('Viewing preview variant');

        // Restore older metadata version
        const restoreBtn = Array.from(container.querySelectorAll('button')).find(
            button => button.textContent?.trim() === 'Restore',
        );
        expect(restoreBtn).toBeDefined();
        await act(async () => {
            restoreBtn?.click();
            await Promise.resolve();
        });
        expect(onRestoreVersion).toHaveBeenCalledWith(photo.hash, '1111111111111111');

        // Compact older versions to latest only
        const compactBtn = Array.from(container.querySelectorAll('button')).find(
            button => button.textContent?.includes('Keep latest only'),
        );
        expect(compactBtn).toBeDefined();
        await act(async () => {
            compactBtn?.click();
            await Promise.resolve();
        });
        expect(onCompactVersions).toHaveBeenCalledWith(photo.hash);
    });

    it('renders mobile details as a non-overlay scrollable section underneath the image', async () => {
        const photo = makePhoto();
        const versions = makeVersions();

        await act(async () => {
            root.render(
                <Lightbox
                    photos={[photo]}
                    index={0}
                    mobile
                    onIndexChange={vi.fn()}
                    onClose={vi.fn()}
                    onUpdateMetadata={vi.fn()}
                    loadContentVersions={async () => versions}
                    getFileUrl={async path => `blob:${path}`}
                />,
            );
            await Promise.resolve();
        });

        const toggleBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle details sidebar"]');
        expect(toggleBtn).not.toBeNull();
        await act(async () => {
            toggleBtn?.click();
            await Promise.resolve();
        });

        const dialog = container.querySelector('[role="dialog"]');
        const aside = container.querySelector('aside');
        expect(dialog?.className).toContain('flex-col');
        expect(aside?.getAttribute('data-details-placement')).toBe('below');
        expect(aside?.className).not.toContain('absolute');
        expect(container.textContent).toContain('Mac Screenshot');
    });

    it('collapses and expands sidebar sections including Metadata, Tags, Content Versions, Faces, View, and Actions', async () => {
        const photoWithFaces = makePhoto({
            faces: {
                count: 2,
                bboxes: [[0.1, 0.1, 0.2, 0.2], [0.5, 0.1, 0.2, 0.2]],
                scores: [0.91, 0.84],
                embeddings: null,
                crops: ['crops/face-1.jpg', 'crops/face-2.jpg'],
                names: ['Alice', 'Bob'],
                clusterIds: ['cluster-1', 'cluster-2'],
            },
        });
        const photoWithoutFaces = makePhoto({
            hash: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff66667777888899990000',
            contentHash: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff66667777888899990000',
            name: 'NoFaces.png',
            faces: undefined,
        });
        const versions = makeVersions();

        const findSectionButton = (label: string) =>
            Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')).find(
                button => button.textContent?.trim() === label,
            );

        const renderAt = async (index: number) => {
            await act(async () => {
                root.render(
                    <Lightbox
                        photos={[photoWithFaces, photoWithoutFaces]}
                        index={index}
                        onIndexChange={vi.fn()}
                        onClose={vi.fn()}
                        onDelete={vi.fn()}
                        onUpdateMetadata={vi.fn()}
                        onRestoreVersion={vi.fn()}
                        onCompactVersions={vi.fn()}
                        keepVersionHistory={false}
                        onKeepVersionHistoryChange={vi.fn()}
                        loadContentVersions={async () => versions}
                        getFileUrl={async path => `blob:${path}`}
                    />,
                );
                await Promise.resolve();
                await Promise.resolve();
            });
        };

        await renderAt(0);

        // Verify all sections start expanded
        for (const label of ['Metadata', 'Tags', 'Content Versions', 'Faces', 'View', 'Actions']) {
            const btn = findSectionButton(label);
            expect(btn, `Expected section toggle for ${label}`).toBeDefined();
            expect(btn?.getAttribute('aria-expanded')).toBe('true');
        }

        // Collapse Faces, View, Actions, Tags, Content Versions, Metadata
        await act(async () => {
            findSectionButton('Faces')?.click();
        });
        expect(findSectionButton('Faces')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).not.toContain('91% confidence');

        await act(async () => {
            findSectionButton('View')?.click();
        });
        expect(findSectionButton('View')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.querySelector('button[title="Fit (F)"]')).toBeNull();

        await act(async () => {
            findSectionButton('Actions')?.click();
        });
        expect(findSectionButton('Actions')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).not.toContain('Delete photo');

        await act(async () => {
            findSectionButton('Tags')?.click();
            findSectionButton('Content Versions')?.click();
            findSectionButton('Metadata')?.click();
        });
        expect(findSectionButton('Tags')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.querySelector('input[aria-label="Add tag"]')).toBeNull();
        expect(findSectionButton('Content Versions')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).not.toContain('Media variants (2)');
        expect(findSectionButton('Metadata')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).not.toContain('Mac Screenshot');

        // Clicking Edit metadata automatically re-expands Metadata
        await act(async () => {
            container.querySelector<HTMLButtonElement>('button[aria-label="Edit metadata"]')?.click();
        });
        expect(findSectionButton('Metadata')?.getAttribute('aria-expanded')).toBe('true');
        expect(container.querySelector('#meta-camera')).not.toBeNull();

        // Collapsed Faces state persists across navigating to a photo without faces and back
        await renderAt(1);
        expect(findSectionButton('Faces')).toBeUndefined();
        await renderAt(0);
        expect(findSectionButton('Faces')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).not.toContain('91% confidence');

        // Re-expand Faces, View, and Actions
        await act(async () => {
            findSectionButton('Faces')?.click();
            findSectionButton('View')?.click();
            findSectionButton('Actions')?.click();
        });
        expect(findSectionButton('Faces')?.getAttribute('aria-expanded')).toBe('true');
        expect(container.textContent).toContain('91% confidence');
        expect(findSectionButton('View')?.getAttribute('aria-expanded')).toBe('true');
        expect(container.querySelector('button[title="Fit (F)"]')).not.toBeNull();
        expect(findSectionButton('Actions')?.getAttribute('aria-expanded')).toBe('true');
        expect(container.textContent).toContain('Delete photo');
    });
});
