import type { ReactNode } from 'react';
import { ArrowUpRight, FolderOpen, HardDrive, Images } from 'lucide-react';
import type { FotosColorMode, FotosSkin } from '@refinio/fotos.ui';
import { Impressum } from './Impressum';
import { SkinSwitcher } from './SkinSwitcher';

interface LibraryStartProps {
    onOpenFolder: () => void;
    selectPhotos: boolean;
    actionLabel: string;
    summary: string;
    pendingImportCount: number;
    skin?: FotosSkin;
    colorMode?: FotosColorMode;
    onSkinChange?: (skin: FotosSkin) => void;
    onColorModeChange?: (mode: FotosColorMode) => void;
    children?: ReactNode;
}

/** The empty library is an app workspace; product information lives at /. */
export function LibraryStart({
    onOpenFolder,
    selectPhotos,
    actionLabel,
    summary,
    pendingImportCount,
    skin = 'one-app',
    colorMode = 'system',
    onSkinChange,
    onColorModeChange,
    children,
}: LibraryStartProps) {
    const showSkinSwitcher = Boolean(onSkinChange && onColorModeChange);

    return <div
        className="flex min-h-dvh flex-col bg-canvas text-ink view-enter"
        style={{paddingTop: 'env(safe-area-inset-top, 0px)'}}
    >
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-line-subtle bg-panel/60 px-4 sm:px-7">
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
                <img src="/app/cam.svg" alt="" className="h-7 w-7 shrink-0" />
                <span className="font-display text-lg font-semibold tracking-tight text-ink">
                    fotos<span className="text-accent">.</span>one
                </span>
                <span className="ml-1 hidden border-l border-line pl-3 text-sm text-ink-muted sm:inline">Library</span>
            </div>
            <div className="flex items-center gap-2 sm:gap-3">
                {showSkinSwitcher && (
                    <div className="hidden md:flex">
                        <SkinSwitcher
                            variant="compact"
                            skin={skin}
                            colorMode={colorMode}
                            onSkinChange={onSkinChange!}
                            onColorModeChange={onColorModeChange!}
                        />
                    </div>
                )}
                <a
                    href="/"
                    className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-ink-muted transition-colors hover:bg-hover hover:text-ink"
                >
                    About Fotos <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
            </div>
        </header>
        <div className="flex flex-1">
            <aside aria-label="Library overview" className="hidden w-60 shrink-0 flex-col border-r border-line-subtle bg-panel px-4 py-6 md:flex">
                <div className="flex items-center gap-3 rounded-lg bg-active px-3 py-3 text-sm font-medium text-ink">
                    <Images className="h-4 w-4 text-accent" />Photo library
                </div>
                <p className="px-3 pt-4 text-xs leading-relaxed text-ink-muted">No library open</p>
                <div className="mt-auto px-3 pt-12 text-xs leading-relaxed text-ink-muted">
                    <HardDrive className="mb-3 h-4 w-4 text-ink-secondary" />
                    Your library stays on this device. Open a folder to browse its photos.
                </div>
            </aside>
            <main className="flex min-w-0 flex-1 flex-col px-5 py-7 sm:px-10 sm:py-8">
                <div className="mb-8 border-b border-line-subtle pb-5">
                    <h1 className="font-display text-2xl font-semibold tracking-tight text-ink">Photo library</h1>
                    <p className="mt-1 text-sm text-ink-muted">{selectPhotos ? 'Choose photos to get started.' : 'Open a folder to get started.'}</p>
                </div>
                <section aria-labelledby="open-library-title" className="my-auto w-full max-w-2xl self-center rounded-2xl border border-line bg-card p-6 shadow-card sm:p-10">
                    <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent"><FolderOpen className="h-6 w-6" /></div>
                    <h2 id="open-library-title" className="font-display text-2xl font-semibold tracking-tight text-ink">{selectPhotos ? 'Choose photos for your library' : 'Open your photo library'}</h2>
                    <p className="mt-3 max-w-lg text-sm leading-relaxed text-ink-secondary">{selectPhotos ? 'Select photos from this device to add to your library.' : 'Choose a photo folder on this device.'} Fotos will show your photos here so you can browse, organize, and find people.</p>
                    {pendingImportCount > 0 && <p role="status" className="mt-5 rounded-lg border border-accent-border bg-accent-soft px-4 py-3 text-sm text-ink">{pendingImportCount} shared photo{pendingImportCount === 1 ? ' is' : 's are'} ready to be stored locally.</p>}
                    <button onClick={onOpenFolder} className="mt-7 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-5 py-3 text-sm font-semibold text-ink-on-accent transition-colors hover:bg-accent-hover"><FolderOpen className="h-4 w-4" />{actionLabel}</button>
                    <p className="mt-4 max-w-lg text-xs leading-relaxed text-ink-muted">{summary}</p>
                    {children && <div className="mt-5 border-t border-line-subtle pt-3">{children}</div>}
                </section>
                {showSkinSwitcher && (
                    <div className="mt-6 flex justify-center md:hidden">
                        <SkinSwitcher
                            variant="compact"
                            skin={skin}
                            colorMode={colorMode}
                            onSkinChange={onSkinChange!}
                            onColorModeChange={onColorModeChange!}
                        />
                    </div>
                )}
                <p className="mt-6 text-center text-xs text-ink-muted">Your originals stay in place. No cloud upload.</p>
            </main>
        </div>
        <Impressum />
    </div>;
}
