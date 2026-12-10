import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chromium, webkit} from 'playwright';
import {createServer} from 'vite';

for (const [name, browserType] of [['chromium', chromium], ['webkit', webkit]]) test(`${name}: large gallery mounts nearby rows and preserves scroll geometry`, {timeout: 60000}, async () => {
    const server = await createServer({
        configFile: false, root: process.cwd(), logLevel: 'error', cacheDir: 'node_modules/.vite-gallery-window-test',
        esbuild: {jsx: 'automatic'}, server: {port: 0}, resolve: {dedupe: ['react', 'react-dom']},
        optimizeDeps: {noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime']},
        plugins: [{name: 'gallery-window-fixture', configureServer(server) {
            server.middlewares.use('/window-fixture', (_request, response) => {
                response.setHeader('Content-Type', 'text/html');
                response.end('<html><body style="margin:0"><div id="root"></div><script type="module" src="/fixture.jsx"></script></body></html>');
            });
        }, resolveId(id) {if (id === '/fixture.jsx') return `${process.cwd()}/fixture.jsx`;},
        load(id) {if (id === `${process.cwd()}/fixture.jsx`) return `
            import '/src/index.css';
            import React from 'react';
            import {createRoot} from 'react-dom/client';
            import {PhotoGrid} from '/@fs/${process.cwd()}/../../fotos.ui/src/components/PhotoGrid.tsx';
            const photos = Array.from({length: 10000}, (_, i) => ({hash: String(i), name: i+'.jpg', addedAt:'2026-01-01', tags:[], managed:'reference',size:1}));
            const groups = [{date:'2026-01-02',photos:photos.slice(0,5000)}, {date:'2026-01-01',photos:photos.slice(5000)}];
            window.lookups = [];
            const getThumbUrl = async photo => {window.lookups.push(photo.hash); return null;};
            createRoot(document.getElementById('root')).render(<div id="scroller" style={{height:'100vh',overflowY:'auto'}}>
                <PhotoGrid dayGroups={groups} photos={photos} thumbScale={160} getThumbUrl={getThumbUrl} onPhotoClick={index => {window.opened=index;}}/>
            </div>);
        `;}}],
    });
    let browser;
    try {
        await server.listen();
        browser = await browserType.launch({headless: true});
        const page = await browser.newPage({viewport: {width: 1000, height: 700}});
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on('pageerror', error => {errors.push(error.message); console.error(error.message);});
        page.on('console', message => {if (message.type() === 'error') console.error(message.text().slice(0, 1000));});
        await page.goto(`${server.resolvedUrls.local[0]}window-fixture`);
        await page.locator('[data-photo-index="0"]').waitFor();
        await page.waitForFunction(() => document.querySelectorAll('[data-photo-index]').length < 100);
        const height = await page.locator('#scroller').evaluate(element => element.scrollHeight);
        assert.ok(height > 200000);
        assert.ok(await page.evaluate(() => window.lookups.length) < 100);
        await page.locator('#scroller').evaluate(element => {element.scrollTop = 100000;});
        await page.waitForFunction(() => Number(document.querySelector('[data-photo-index]')?.getAttribute('data-photo-index')) > 1000);
        assert.equal(await page.locator('#scroller').evaluate(element => element.scrollHeight), height);
        assert.ok(await page.locator('[data-photo-index]').count() < 100);
        await page.evaluate(() => {
            const button = [...document.querySelectorAll('[data-photo-index]')].find(element => {
                const rect=element.getBoundingClientRect();return rect.top >= 28 && rect.bottom < innerHeight;
            });
            window.expectedOpen = Number(button.getAttribute('data-photo-index'));
            button.click();
        });
        assert.equal(await page.evaluate(() => window.opened), await page.evaluate(() => window.expectedOpen));
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-photo-index') === '0');
        await page.setViewportSize({width: 390, height: 700});
        await page.waitForFunction(() => document.querySelectorAll('[data-photo-index]').length < 30);
        await page.locator('#scroller').evaluate(element => {element.scrollTop = element.scrollHeight;});
        await page.locator('[data-photo-index="9999"]').waitFor();
        const bottom = await page.locator('[data-photo-index="9999"]').boundingBox();
        assert.ok(bottom.y < 700 && bottom.y + bottom.height <= 701);
        assert.deepEqual(errors, []);
    } finally {await browser?.close(); await server.close();}
});
