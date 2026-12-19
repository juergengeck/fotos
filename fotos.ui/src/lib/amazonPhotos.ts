export interface AmazonPhotosLink {
    id: 'web' | 'desktop' | 'privacy-export';
    label: string;
    description: string;
    url: string;
}

export interface AmazonPhotosPlatformGuide {
    id: 'desktop' | 'linux' | 'mobile' | 'fire-tv';
    label: string;
    summary: string;
    steps: readonly string[];
}

export const AMAZON_PHOTOS_NOTICE =
    'Amazon does not offer a public API for Amazon Photos. Download or export your photos from Amazon first, then add them to Fotos.';

export const AMAZON_PHOTOS_LINKS: readonly AmazonPhotosLink[] = [
    {
        id: 'web',
        label: 'Open Amazon Photos (web)',
        description: 'Browse albums and download selected photos as .zip files (up to 1,000 items or 5 GB per download).',
        url: 'https://www.amazon.com/photos',
    },
    {
        id: 'desktop',
        label: 'Amazon Photos desktop app (Windows & macOS)',
        description: 'Sign in on Amazon Photos, open Settings → Manage Storage, and select Download the Desktop App.',
        url: 'https://www.amazon.com/photos',
    },
    {
        id: 'privacy-export',
        label: 'Request Your Data (full archive export)',
        description: 'Submit an archive request in Amazon Privacy Central to download a copy of your stored data.',
        url: 'https://www.amazon.com/hz/privacy-central/data-requests/preview.html',
    },
] as const;

export const AMAZON_PHOTOS_PLATFORM_GUIDES: readonly AmazonPhotosPlatformGuide[] = [
    {
        id: 'desktop',
        label: 'Browser / Windows & macOS',
        summary: 'Download locally, then open the folder in Fotos.',
        steps: [
            'Download your albums via the Amazon Photos desktop app or in the browser (up to 1,000 photos or 5 GB per .zip).',
            'Extract any downloaded .zip archives into a local folder.',
            'In Fotos, click Open folder and select that folder to index your photos locally.',
        ],
    },
    {
        id: 'linux',
        label: 'Linux',
        summary: 'No official Amazon Photos desktop app — use the browser or data export.',
        steps: [
            'Open Amazon Photos in your browser to download batches, or request a full archive from Amazon Privacy Central.',
            'Extract the downloaded .zip archives into a local folder.',
            'Open that folder in Fotos (browser/PWA) to index and view your photos.',
        ],
    },
    {
        id: 'mobile',
        label: 'iOS & Android',
        summary: 'Save photos to your device library so Fotos can share them.',
        steps: [
            'Open the Amazon Photos app on your phone and save the photos or albums you want to your device Photos / Gallery.',
            'In Fotos, allow photo library access or use Share more photos in Settings to add them.',
            'Your originals stay in your device library and can be shared with other Fotos devices.',
        ],
    },
    {
        id: 'fire-tv',
        label: 'Fire TV',
        summary: 'Fire TV cannot read Amazon Photos from third-party apps.',
        steps: [
            'Import your Amazon Photos into Fotos on your phone, browser, or desktop first.',
            'Pair your Fire TV via the QR code shown in Fotos for Fire TV, then choose which collections to share with the TV (or load exported photos from USB).',
        ],
    },
] as const;
