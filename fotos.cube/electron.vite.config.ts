import { resolve, join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const reactPackageDir = dirname(require.resolve('react/package.json'));
const reactDomPackageDir = dirname(require.resolve('react-dom/package.json'));

// All non-Electron runtime dependencies imported by main/preload must be
// bundled because electron-builder excludes node_modules from packaged apps.
const bundledMainPackages = [
  '@glueone/auth.core',
  '@glueone/glue.core',
  '@refinio/api',
  '@refinio/assembly.core',
  '@refinio/connection.core',
  '@refinio/cube.core',
  '@refinio/device.core',
  '@refinio/fotos.core',
  '@refinio/matching.core',
  '@refinio/media.core',
  '@refinio/one.core',
  '@refinio/one.models',
  '@refinio/provenance.core',
  '@refinio/settings.core',
  '@refinio/settings.devices',
  '@refinio/source.core',
  '@refinio/sync.core',
  '@refinio/trie.core',
  '@refinio/trust.core',
  '@refinio/trust.me',
  'exifreader',
  'tweetnacl',
  'ws',
  'base64-js',
  'scrypt-js',
  '@noble/curves',
  '@noble/hashes',
  'debug',
  'ms',
];

// ONE packages that lack an "exports" field need explicit aliases for deep imports.
const legacyPackageAliases = [
  {
    find: /^@refinio\/one\.core(\/.*)?$/,
    replacement: resolve(__dirname, '../../one/packages/one.core') + '$1',
  },
  {
    find: /^@refinio\/one\.models(\/.*)?$/,
    replacement: resolve(__dirname, '../../one/packages/one.models') + '$1',
  },
];

const ELECTRON_NODE20_CJS_SHIM = `
// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`;

function injectMainCjsShim(): Plugin {
  return {
    name: 'inject-main-cjs-shim',
    apply: 'build',
    renderChunk(code, _chunk, outputOptions) {
      if (outputOptions.format !== 'es') return null;
      if (code.includes(ELECTRON_NODE20_CJS_SHIM)) return null;
      const needsShim =
        code.includes('__dirname') ||
        code.includes('__filename') ||
        code.includes('require(') ||
        code.includes('require.resolve(');
      if (!needsShim) return null;
      return {
        code: `${ELECTRON_NODE20_CJS_SHIM}${code}`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  main: {
    plugins: [
      injectMainCjsShim(),
      externalizeDepsPlugin({ exclude: bundledMainPackages }),
    ],
    resolve: {
      preserveSymlinks: false,
      alias: [...legacyPackageAliases],
    },
    build: {
      target: 'node20',
      rollupOptions: {
        input: {
          index: join(__dirname, 'src/main/index.ts'),
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
        },
        external: ['electron', 'bufferutil', 'utf-8-validate'],
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: join(__dirname, 'src/preload/index.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        { find: /^react$/, replacement: join(reactPackageDir, 'index.js') },
        { find: 'react/jsx-runtime', replacement: join(reactPackageDir, 'jsx-runtime.js') },
        { find: 'react/jsx-dev-runtime', replacement: join(reactPackageDir, 'jsx-dev-runtime.js') },
        { find: /^react-dom$/, replacement: join(reactDomPackageDir, 'index.js') },
        { find: 'react-dom/client', replacement: join(reactDomPackageDir, 'client.js') },
        { find: '@', replacement: resolve(__dirname, 'src/renderer') },
        { find: '@renderer', replacement: resolve(__dirname, 'src/renderer') },
        { find: '@shared', replacement: resolve(__dirname, 'src/shared') },
      ],
    },
    plugins: [react()],
    server: {
      port: 5189,
      strictPort: true,
      fs: {
        allow: [
          resolve(__dirname),
          resolve(__dirname, '..'),
          resolve(__dirname, '../../one'),
        ],
      },
    },
  },
});
