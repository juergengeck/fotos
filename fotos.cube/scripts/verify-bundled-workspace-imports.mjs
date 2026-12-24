import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const packageRoot = resolve(import.meta.dirname, '..');
const outputRoots = [
  join(packageRoot, 'out', 'main'),
  join(packageRoot, 'out', 'preload'),
];

const workspaceImportPattern =
  /(?:^|\n)\s*(?:import|export)\s+(?:[^'"\n]*?\s+from\s+)?['"](@(?:refinio|glueone|vger|one)\/[^'"\n]+)['"]|import\(\s*['"](@(?:refinio|glueone|vger|one)\/[^'"\n]+)['"]\s*\)|require\(\s*['"](@(?:refinio|glueone|vger|one)\/[^'"\n]+)['"]\s*\)/g;

const externalRuntimeImportPattern =
  /(?:^|\n)\s*(?:import|export)\s+(?:[^'"\n]*?\s+from\s+)?['"]([^'"\n]+)['"]|import\(\s*['"]([^'"\n]+)['"]\s*\)|require\(\s*['"]([^'"\n]+)['"]\s*\)/g;

const allowedBareSpecifiers = new Set([
  'electron',
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'crypto',
  'dgram',
  'dns',
  'events',
  'fs',
  'fs/promises',
  'http',
  'https',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'querystring',
  'readline',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
  // Optional ws native addons — dynamically caught by ws when missing.
  'bufferutil',
  'utf-8-validate',
]);

function walkFiles(root) {
  const results = [];
  for (const entry of readdirSync(root)) {
    const fullPath = join(root, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (/\.(js|cjs|mjs)$/.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
}

const workspaceFindings = [];
const unexpectedExternalFindings = [];

for (const root of outputRoots) {
  for (const filePath of walkFiles(root)) {
    const source = readFileSync(filePath, 'utf8');

    for (const match of source.matchAll(workspaceImportPattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier) workspaceFindings.push(`${filePath}: ${specifier}`);
    }

    for (const match of source.matchAll(externalRuntimeImportPattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier) continue;
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:')) {
        continue;
      }
      if (allowedBareSpecifiers.has(specifier)) continue;
      unexpectedExternalFindings.push(`${filePath}: ${specifier}`);
    }
  }
}

if (workspaceFindings.length > 0) {
  throw new Error(
    `Bundled Electron output still contains bare workspace imports (node_modules is excluded from packaged apps):\n` +
      workspaceFindings.map((line) => `- ${line}`).join('\n'),
  );
}

if (unexpectedExternalFindings.length > 0) {
  throw new Error(
    `Bundled Electron output contains unbundled runtime package imports (node_modules is excluded from packaged apps):\n` +
      unexpectedExternalFindings.map((line) => `- ${line}`).join('\n'),
  );
}

console.log('Verified bundled Electron output: zero unbundled workspace or third-party imports.');
