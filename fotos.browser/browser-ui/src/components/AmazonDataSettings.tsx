import { ExternalLink } from 'lucide-react';
import {
    AMAZON_PHOTOS_LINKS,
    AMAZON_PHOTOS_NOTICE,
    AMAZON_PHOTOS_PLATFORM_GUIDES,
} from '@refinio/fotos.ui';

export function AmazonDataSettings() {
    return (
        <div className="space-y-3">
            <p className="text-xs leading-relaxed text-ink-muted">
                {AMAZON_PHOTOS_NOTICE}
            </p>

            <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                    Amazon links
                </div>
                <div className="space-y-1.5">
                    {AMAZON_PHOTOS_LINKS.map(link => (
                        <a
                            key={link.id}
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-start justify-between gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2 text-left transition-colors hover:bg-hover"
                        >
                            <div className="min-w-0 space-y-0.5">
                                <div className="text-xs font-medium text-ink">
                                    {link.label}
                                </div>
                                <p className="text-xs leading-relaxed text-ink-muted">
                                    {link.description}
                                </p>
                            </div>
                            <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted" />
                        </a>
                    ))}
                </div>
            </div>

            <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                    Instructions by platform
                </div>
                <div className="space-y-2">
                    {AMAZON_PHOTOS_PLATFORM_GUIDES.map(guide => (
                        <div
                            key={guide.id}
                            className="rounded-md border border-line-subtle bg-subtle px-2.5 py-2 space-y-1"
                        >
                            <div className="text-xs font-medium text-ink">
                                {guide.label}
                            </div>
                            <p className="text-xs leading-relaxed text-ink-muted">
                                {guide.summary}
                            </p>
                            <ol className="list-decimal list-inside space-y-0.5 text-xs leading-relaxed text-ink-secondary">
                                {guide.steps.map((step, index) => (
                                    <li key={index}>{step}</li>
                                ))}
                            </ol>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
