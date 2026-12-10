import { Monitor, Moon, Sun } from 'lucide-react';
import {
    FOTOS_COLOR_MODES,
    FOTOS_SKINS,
    type FotosColorMode,
    type FotosSkin,
} from '@refinio/fotos.ui';

interface SkinSwitcherProps {
    skin: FotosSkin;
    colorMode: FotosColorMode;
    onSkinChange: (skin: FotosSkin) => void;
    onColorModeChange: (mode: FotosColorMode) => void;
    variant?: 'compact' | 'panel';
}

function ModeIcon({ mode }: { mode: FotosColorMode }) {
    if (mode === 'light') return <Sun className="h-3.5 w-3.5 shrink-0" />;
    if (mode === 'dark') return <Moon className="h-3.5 w-3.5 shrink-0" />;
    return <Monitor className="h-3.5 w-3.5 shrink-0" />;
}

export function SkinSwitcher({
    skin,
    colorMode,
    onSkinChange,
    onColorModeChange,
    variant = 'panel',
}: SkinSwitcherProps) {
    if (variant === 'compact') {
        const nextMode = FOTOS_COLOR_MODES[
            (FOTOS_COLOR_MODES.findIndex(item => item.id === colorMode) + 1) % FOTOS_COLOR_MODES.length
        ];
        const currentModeMeta = FOTOS_COLOR_MODES.find(item => item.id === colorMode) ?? FOTOS_COLOR_MODES[0];
        return (
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Appearance">
                <div
                    role="group"
                    aria-label="Skin"
                    className="inline-flex items-center rounded-lg border border-line bg-panel p-0.5"
                >
                    {FOTOS_SKINS.map(item => {
                        const active = item.id === skin;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={active}
                                title={item.description}
                                onClick={() => onSkinChange(item.id)}
                                className={`min-h-9 min-w-0 rounded-md px-2.5 text-xs font-medium transition-colors ${
                                    active
                                        ? 'bg-card text-ink shadow-sm'
                                        : 'text-ink-muted hover:bg-hover hover:text-ink'
                                }`}
                            >
                                {item.label}
                            </button>
                        );
                    })}
                </div>
                <button
                    type="button"
                    onClick={() => onColorModeChange(nextMode.id)}
                    aria-label={`Color mode: ${currentModeMeta.label}. Switch to ${nextMode.label}`}
                    title={`Mode: ${currentModeMeta.label}`}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 text-xs font-medium text-ink-muted transition-colors hover:border-line-strong hover:bg-hover hover:text-ink"
                >
                    <ModeIcon mode={colorMode} />
                    <span>{currentModeMeta.label}</span>
                </button>
            </div>
        );
    }

    return (
        <div className="space-y-3">
            <div>
                <div className="mb-1.5 text-xs font-medium text-ink-secondary">Skin</div>
                <div role="group" aria-label="Skin" className="grid grid-cols-3 gap-1 rounded-lg border border-line-subtle bg-subtle p-1">
                    {FOTOS_SKINS.map(item => {
                        const active = item.id === skin;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onSkinChange(item.id)}
                                className={`min-h-10 min-w-0 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                                    active
                                        ? 'bg-accent text-ink-on-accent'
                                        : 'text-ink-muted hover:bg-hover hover:text-ink'
                                }`}
                            >
                                {item.label}
                            </button>
                        );
                    })}
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-ink-muted">
                    {(FOTOS_SKINS.find(item => item.id === skin) ?? FOTOS_SKINS[0]).description}
                </p>
            </div>

            <div>
                <div className="mb-1.5 text-xs font-medium text-ink-secondary">Color mode</div>
                <div role="group" aria-label="Color mode" className="grid grid-cols-3 gap-1 rounded-lg border border-line-subtle bg-subtle p-1">
                    {FOTOS_COLOR_MODES.map(item => {
                        const active = item.id === colorMode;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onColorModeChange(item.id)}
                                className={`inline-flex min-h-10 min-w-0 items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                                    active
                                        ? 'bg-card text-ink shadow-sm'
                                        : 'text-ink-muted hover:bg-hover hover:text-ink'
                                }`}
                            >
                                <ModeIcon mode={item.id} />
                                <span>{item.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
