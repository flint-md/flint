# How to Build and Install Flint

Flint is packaged as a native desktop application using **Rust (Tauri v2)** and **React + Vite**. Users can run Flint locally without needing Python or Electron.

## Requirements
To build the desktop installer from source, you need:
- **Node.js** (v18+)
- **Rust** (`cargo` and `rustc` via [rustup.rs](https://rustup.rs))
- **Linux system libraries** (on Linux): `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`

## 1. Initial Setup
Install Node dependencies:

```bash
npm install
```

## 2. Generate the Desktop Installer
To package the app into a standalone native desktop executable, run:

```bash
npm run tauri:build
```

### What this command does:
1. **Builds the React Frontend:** Runs Vite (`npm run build`) to create `dist/index.html`.
2. **Compiles the Rust Backend:** Builds `src-tauri/` with Tauri v2, bundling native file-system vault access and the Rust AI client.
3. **Packages the App:** Produces native installers/bundles under `src-tauri/target/release/bundle/`.

## 3. Locate the Generated App
- **Windows:** `src-tauri/target/release/bundle/nsis/` (`.exe` installer) and `src-tauri/target/release/flint.exe`.
- **Linux:** `src-tauri/target/release/bundle/appimage/` (`.AppImage`) and `src-tauri/target/release/bundle/deb/` (`.deb`).

## Development Mode
- Web dev server: `npm run dev`
- Native Tauri desktop dev mode: `npm run tauri:dev`
