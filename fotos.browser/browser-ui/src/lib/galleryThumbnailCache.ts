/** App-owned derived bytes. Source folders are never modified by gallery browsing. */
const CACHE_NAME = 'fotos-gallery-thumbnails-v1';
const MAX_THUMBNAILS = 1024;

function requestKey(identity: string): string {
    return new URL(`/__fotos_gallery_thumbnails__/v1/${encodeURIComponent(identity)}`, location.origin).href;
}

export async function readGalleryThumbnail(identity: string): Promise<Blob | null> {
    try {
        if (typeof caches === 'undefined') return null;
        return await (await (await caches.open(CACHE_NAME)).match(requestKey(identity)))?.blob() ?? null;
    } catch {return null;}
}

// Serialize writes so concurrent viewport requests cannot race cache eviction.
let writeQueue: Promise<void> = Promise.resolve();
let knownKeys: Map<string, true> | null = null;
let writesSinceSweep = 0;
export function storeGalleryThumbnail(identity: string, thumbnail: Blob): Promise<void> {
    const write = writeQueue.then(async () => {
        if (typeof caches === 'undefined') return;
        const cache = await caches.open(CACHE_NAME);
        const key = requestKey(identity);
        if (!knownKeys || writesSinceSweep >= 64) {
            // Reconcile occasionally for browser eviction or another app tab;
            // ordinary writes maintain a bounded insertion order without a full key scan.
            knownKeys = new Map((await cache.keys()).map(request => [request.url, true]));
            writesSinceSweep = 0;
        }
        await cache.delete(key);
        await cache.put(key, new Response(thumbnail, {headers: {'Content-Type': thumbnail.type || 'image/jpeg'}}));
        knownKeys.delete(key);
        knownKeys.set(key, true);
        writesSinceSweep++;
        while (knownKeys.size > MAX_THUMBNAILS) {
            const expired = knownKeys.keys().next().value!;
            knownKeys.delete(expired);
            await cache.delete(expired);
        }
    }).catch(() => {knownKeys = null;});
    writeQueue = write;
    return write;
}
