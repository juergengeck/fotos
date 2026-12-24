#!/usr/bin/env node

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { renderOneCenteredIcon } from '@refinio/ui.theme/icons/one-centered-icon.mjs';

const execFileAsync = util.promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const iconsDir = path.join(__dirname, 'icons');
const svgSource = path.join(__dirname, '..', '..', 'fotos.browser', 'browser-ui', 'public', 'cam.svg');
const localSvgPath = path.join(iconsDir, 'fotos.svg');
const background = '#faf8f5';

const rasterSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const icoSizes = [16, 32, 48, 64, 128, 256];

/**
 * Pack PNG buffers into a standard multi-size Windows .ico container (Vista+ PNG-in-ICO).
 * Avoids requiring ImageMagick while supporting crisp 256x256 icons.
 */
function buildIcoBuffer(entries) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataOffsetStart = headerSize + entries.length * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(entries.length, 4);

  const dirBuffers = [];
  const dataBuffers = [];
  let offset = dataOffsetStart;

  for (const { size, buffer } of entries) {
    const dir = Buffer.alloc(dirEntrySize);
    dir.writeUInt8(size >= 256 ? 0 : size, 0);
    dir.writeUInt8(size >= 256 ? 0 : size, 1);
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(buffer.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirBuffers.push(dir);
    dataBuffers.push(buffer);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

async function generateIcons() {
  await fs.mkdir(iconsDir, { recursive: true });
  const svg = await fs.readFile(svgSource);
  await fs.writeFile(localSvgPath, svg);

  const renderedBySize = new Map();
  for (const size of rasterSizes) {
    const png = await renderOneCenteredIcon(sharp, svg, { size, background });
    renderedBySize.set(size, png);
    await fs.writeFile(path.join(iconsDir, `icon-${size}.png`), png);
    // electron-builder linux icon directory matches <size>x<size>.png
    await fs.writeFile(path.join(iconsDir, `${size}x${size}.png`), png);
    console.log(`Generated icon-${size}.png & ${size}x${size}.png`);
  }

  await fs.writeFile(path.join(iconsDir, 'icon.png'), renderedBySize.get(1024));
  console.log('Generated icon.png');

  const icoBuffer = buildIcoBuffer(
    icoSizes.map((size) => ({ size, buffer: renderedBySize.get(size) })),
  );
  await fs.writeFile(path.join(iconsDir, 'icon.ico'), icoBuffer);
  console.log('Generated icon.ico');

  const iconsetPath = path.join(iconsDir, 'icon.iconset');
  await fs.mkdir(iconsetPath, { recursive: true });
  const macEntries = [
    { size: 16, name: 'icon_16x16.png' },
    { size: 32, name: 'icon_16x16@2x.png' },
    { size: 32, name: 'icon_32x32.png' },
    { size: 64, name: 'icon_32x32@2x.png' },
    { size: 128, name: 'icon_128x128.png' },
    { size: 256, name: 'icon_128x128@2x.png' },
    { size: 256, name: 'icon_256x256.png' },
    { size: 512, name: 'icon_256x256@2x.png' },
    { size: 512, name: 'icon_512x512.png' },
    { size: 1024, name: 'icon_512x512@2x.png' },
  ];

  for (const { size, name } of macEntries) {
    await fs.writeFile(path.join(iconsetPath, name), renderedBySize.get(size));
  }

  try {
    await execFileAsync('iconutil', ['-c', 'icns', iconsetPath, '-o', path.join(iconsDir, 'icon.icns')]);
    console.log('Generated icon.icns');
  } catch {
    console.warn('Skipping icon.icns generation (iconutil not available on this platform)');
  } finally {
    await fs.rm(iconsetPath, { recursive: true, force: true });
  }
}

generateIcons().catch((error) => {
  console.error(error);
  process.exit(1);
});
