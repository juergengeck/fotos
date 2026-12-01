import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const requireNativePackages = createRequire(new URL('../../package.json', import.meta.url));
const compiled = await build({
  stdin: {
    contents: `${readFileSync(new URL('./recipes.ts', import.meta.url), 'utf8')}\nexport {fotosContentRules as domainRules} from '@refinio/fotos.core/sync-rules';`,
    resolveDir: packageRoot, loader: 'ts',
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  plugins: [{name: 'native-package-graph', setup(builder) {
    // Metro uses the same Fotos domain source aliases and the app's installed
    // archives. Resolve the recipe composition against that exact package set.
    builder.onResolve({filter: /^@refinio\/fotos.core\/(one-core-config|sync-rules)$/}, args => ({
      path: fileURLToPath(new URL(`../../../fotos.core/src/${args.path.split('/').pop()}.ts`, import.meta.url)),
    }));
    builder.onResolve({filter: /^[^./]/}, args => args.pluginData?.nativePackages ? undefined
      : builder.resolve(args.path, {kind: args.kind, resolveDir: packageRoot, pluginData: {nativePackages: true}}));
  }}],
});
const evaluated = {exports: {}};
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(
  evaluated, evaluated.exports, requireNativePackages);
const {fireOneCoreConfig: config, domainRules} = evaluated.exports;

test('the installed native graph provides each retained owner schema without duplicate recipes', () => {
  const names = config.recipes.map(recipe => recipe.name);
  assert.equal(names.length, new Set(names).size);
  for (const name of ['Profile', 'Signature', 'AppSettings', 'Plan', 'Story', 'Assembly', 'Device',
    'Certificate', 'IssuerKeyLifecycleState', 'EffectiveIssuerKeyHead', 'PersonalTrustState',
    'OwnerCredentialTrustProjection', 'OwnerCredentialTrustState',
    'FotosEntry', 'FotosMediaVariant', 'FotosShareCertificate', 'FotosShareCertificateChain', 'FotosShareManifest']) {
    assert.equal(names.includes(name), true, `Missing current runtime schema: ${name}`);
  }
});

test('received-share authority indexes and Fotos-owned rules come from the public domain configuration', () => {
  for (const type of ['FotosShareCertificate', 'FotosShareCertificateChain']) {
    assert.deepEqual(config.reverseMaps.get(type), new Set(['subject', 'issuer']));
  }
  assert.deepEqual(config.reverseMaps.get('FotosSharePinProof'), new Set(['sender', 'prover']));
  for (const type of ['FotosShareCertificate', 'FotosShareCertificateChain', 'FotosShareManifest', 'FotosEntry']) {
    assert.equal(domainRules.has(type), true, `Missing Fotos-owned sync rule: ${type}`);
    assert.equal(config.syncRules.get(type), domainRules.get(type));
  }
  assert.equal(config.reverseMaps.has('OwnerCredentialTrustProjection'), true);
});

function readPngBounds(buffer) {
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, 'expected 8-bit PNG');
      colorType = data[9];
      assert.ok(colorType === 2 || colorType === 6, `expected RGB or RGBA PNG, got colorType ${colorType}`);
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let cornerAlpha = 255;
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i];
      const a = i >= bpp ? curr[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        val = (x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      curr[i] = val;
    }
    if (y === 0 && colorType === 6) cornerAlpha = curr[3];
    for (let px = 0; px < width; px++) {
      const r = curr[px * bpp];
      const g = curr[px * bpp + 1];
      const b = curr[px * bpp + 2];
      const a = colorType === 6 ? curr[px * bpp + 3] : 255;
      const isForeground = colorType === 6 ? a > 10 : (r < 245 || g < 245 || b < 245);
      if (isForeground) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    prev.set(curr);
  }
  return {width, height, colorType, cornerAlpha, minX, maxX, minY, maxY};
}

test('Fire TV launcher icon and banner use the uncropped wider camera artwork', () => {
  const appJson = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
  assert.equal(appJson.expo.icon, './assets/icon.png');
  assert.equal(appJson.expo.android.adaptiveIcon, undefined);

  const icon = readPngBounds(readFileSync(new URL('../../assets/icon.png', import.meta.url)));
  assert.equal(icon.width, 1024);
  assert.equal(icon.height, 1024);
  assert.equal(icon.colorType, 6, 'launcher icon must be transparent RGBA');
  assert.equal(icon.cornerAlpha, 0, 'launcher icon background must be transparent');
  assert.ok(icon.minX > 30 && icon.maxX < icon.width - 30, 'launcher icon must keep left/right margins so the wider camera is not cut off');
  assert.ok(icon.minY > 100 && icon.maxY < icon.height - 100, 'launcher icon must center the wider camera vertically');
  const iconCameraWidth = icon.maxX - icon.minX + 1;
  const iconCameraHeight = icon.maxY - icon.minY + 1;
  assert.ok(iconCameraWidth / iconCameraHeight > 1.3, 'launcher icon must preserve the wider camera proportions');

  const banner = readPngBounds(readFileSync(new URL('../../assets/tv-banner.png', import.meta.url)));
  assert.equal(banner.width, 320);
  assert.equal(banner.height, 180);
  assert.ok(banner.minX > 20 && banner.maxX < banner.width - 20, 'TV banner must keep left/right margins around the full camera');
});
