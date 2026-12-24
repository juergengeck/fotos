# Building Fotos Desktop (`fotos.cube`)

`fotos.cube` is the cross-platform Electron desktop application for `fotos.one`, following the `../vger/packages/vger.cube` architecture:

- **Main process (`src/main/`)**: Node.js `ONE.core` (`MultiUser` + `SettingsPlan` + `DevicesPlan` + `FotosRecipes`), native filesystem folder ingest (`@refinio/fotos.core`), Electron `nativeImage` thumbnail generation (zero native addons), ephemeral HTTP/1.1 byte-range media server (`@refinio/fotos.core/range-server`), and UDP LAN discovery.
- **Preload (`src/preload/`)**: Context-isolated IPC bridge (`window.fotosAPI`) with zero `ONE.core` imports.
- **Renderer (`src/renderer/`)**: Thin React UI reusing `@refinio/fotos.ui`, `@refinio/gallery.ui`, and `@refinio/ui.theme` skins over IPC.

## Install Dependencies

`fotos.cube` is a workspace member of `../one`:

```bash
cd ../../one
ONNXRUNTIME_NODE_INSTALL=skip corepack pnpm install
```

## Development

```bash
cd ../fotos/fotos.cube
pnpm run dev
```

## Typecheck, Test, and Bundle Verification

```bash
pnpm run typecheck
pnpm test
pnpm run build
```

## Desktop Installers

Build installers into `release/`:

```bash
# macOS (.dmg + .zip)
pnpm run dist:mac

# Windows (NSIS setup .exe + portable .exe)
pnpm run dist:win

# Linux (.deb)
pnpm run dist:linux

# All three platforms
pnpm run dist:all
```

Outputs in `release/`:

- `Fotos-<version>.dmg` and `Fotos-<version>-arm64-mac.zip` (macOS)
- `Fotos-<version>-setup.exe` and `Fotos-<version>-portable.exe` (Windows x64)
- `fotos_<version>_amd64.deb` (Linux x64)

## Regenerate Icons

```bash
pnpm run generate-icons
```
