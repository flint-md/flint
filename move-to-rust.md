# Flint → Rust (Tauri v2) Migration Plan

> **Purpose:** This document is an end-to-end, agent-executable plan to migrate Flint's existing desktop runtime (`electron/main.cjs`) and Python AI backend (`agent/agent.py`) to **Rust (Tauri v2)** — keeping **100% of the current React + TypeScript UI (`src/`)** and **1:1 current functionality** with no extra features or scope additions.

---

## 1. Agent Execution Protocol (Read Before Starting)

If you are an AI coding agent instructed to *"understand `move-to-rust.md` and do the work"*, follow these rules strictly:

1. **One PR per Phase:**
   - Branch from the latest `upstream/main` (or `origin/main`) using the exact branch name listed for each phase.
   - Keep each PR strictly scoped to its phase. Do not mix multiple phases into one PR.
   - Open a Pull Request for each completed phase with `gh pr create --base main --head <branch>` before moving to the next phase.
2. **Strict 1:1 Feature Parity (No Scope Creep):**
   - Preserve the existing React + TypeScript + Tiptap + Canvas + Graph + Theme UI (`src/`) unchanged in appearance and behavior.
   - Do **not** add unrequested features (no real-time collaboration, no new AI/RAG systems, no UI redesigns).
   - Keep `npm run build` producing `dist/index.html` cleanly at every phase.
3. **Browser Compatibility Fallback:**
   - Detect Tauri runtime cleanly (`'__TAURI_INTERNALS__' in window`). When running in a regular browser (`npm run dev`), keep existing Web fallbacks working.
4. **Verification Gate Before Every PR:**
   - Frontend: `npm run build` (must exit 0).
   - Rust (once `src-tauri/` exists): `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` inside `src-tauri/`.
   - CI: Confirm GitHub Actions passes on both `ubuntu-latest` and `windows-latest`.

---

## 2. Current Stack → Target Rust Stack (1:1 Mapping)

| Layer | Current Implementation | Target Rust Implementation |
|---|---|---|
| **Frontend UI** | `src/` (React 19, Vite, Tailwind v4, Tiptap, CanvasView, GraphView) | **Unchanged** (plus thin `src/services/platform.ts` Tauri bridge) |
| **Desktop Shell** | `electron/main.cjs` (`BrowserWindow` loading `dist/index.html`, icon resolution, spawning agent) | **`src-tauri/` (Tauri v2)** native WebView shell |
| **Folder Vault I/O** | `src/services/filesystem.ts` (Web File System Access API `showDirectoryPicker`) | **Rust Tauri commands** (`tauri-plugin-dialog` + `std::fs`) with Web fallback |
| **Local AI Agent** | `agent/agent.py` (Python Flask server on `127.0.0.1` with `/status`, `/models`, `/chat`) + `src/services/ollama.ts` | **Rust `reqwest` + `tokio` Tauri commands** matching `/status`, `/models`, `/chat` |
| **Packaging & Installers** | `scripts/build-app.js`, `electron-builder`, PyInstaller, `install.sh`, `install.ps1` | **Tauri v2 bundler** (`.AppImage`, `.deb`, `.exe`, `.zip`) + updated `install.sh` / `install.ps1` |

---

## 3. Multi-PR Implementation Roadmap

### PR 1: Tauri v2 Scaffold & Dual-Target Build
- **Branch:** `feat/rust-pr1-tauri-scaffold`
- **Goal:** Add `src-tauri/` alongside `electron/` without breaking existing Electron builds or `npm run build`.
- **Tasks:**
  1. Add `@tauri-apps/api` and `@tauri-apps/cli` to `package.json`.
  2. Create `src-tauri/`:
     - `src-tauri/Cargo.toml` (Tauri v2, `serde`, `serde_json`, `tokio`).
     - `src-tauri/tauri.conf.json` (`frontendDist: "../dist"`, `devUrl: "http://localhost:5173"`, `identifier: "com.flint.app"`, `productName: "Flint"`, icons from `public/flint-logo.png` / `public/flint-logo.ico`).
     - `src-tauri/build.rs`, `src-tauri/src/main.rs`, and `src-tauri/src/lib.rs`.
  3. Add npm scripts in `package.json`: `"tauri:dev": "tauri dev"`, `"tauri:build": "tauri build"`.
  4. Add `src/services/platform.ts` (`isTauri()`, `isWeb()`).
- **Acceptance Criteria:**
  - `npm run build` passes.
  - `cd src-tauri && cargo check` passes.
  - PR opened and CI green.

---

### PR 2: Native Rust File System & Folder Vault Commands
- **Branch:** `feat/rust-pr2-native-fs`
- **Goal:** Provide native Rust folder-vault file I/O for `src/services/filesystem.ts` while keeping Web File System Access API fallback for browser mode.
- **Tasks:**
  1. Add `tauri-plugin-dialog` to `src-tauri/Cargo.toml`.
  2. Implement Rust commands in `src-tauri/src/fs_commands.rs`:
     - `pick_vault_folder() -> Option<String>`
     - `read_vault_tree(root: String) -> Result<VaultTree, String>` (reads `.md` notes and folder structure, skipping `.git`/`node_modules`)
     - `read_text_file(path: String) -> Result<String, String>`
     - `write_text_file(path: String, content: String) -> Result<(), String>`
     - `create_dir(path: String) -> Result<(), String>`
     - `delete_path(path: String) -> Result<(), String>`
     - `rename_path(from: String, to: String) -> Result<(), String>`
  3. Update `src/services/filesystem.ts` to call the Tauri commands when `isTauri()` is true, preserving existing browser behavior when `isTauri()` is false.
- **Acceptance Criteria:**
  - Folder vaults can be opened, read, created, edited, renamed, and deleted inside Tauri.
  - `cargo test` covers `fs_commands` read/write/rename/delete on temporary directories.
  - `npm run build` passes.

---

### PR 3: Port Python AI Agent (`agent/agent.py`) to Rust
- **Branch:** `feat/rust-pr3-rust-ai-agent`
- **Goal:** Replace `agent/agent.py` (Python/Flask `/status`, `/models`, `/chat`) with native Rust commands inside `src-tauri`, removing the Python/PyInstaller runtime requirement.
- **Tasks:**
  1. Add `reqwest` (with `json` + `rustls-tls`) and `tokio` to `src-tauri/Cargo.toml`.
  2. Implement `src-tauri/src/ai.rs` replicating the exact behavior of `agent/agent.py` and `src/services/ollama.ts` (`ollama`, `openai`, `gemini`, `openai-compatible`):
     - `ai_status() -> AgentStatus`
     - `ai_models(provider, ollama_url, api_key, api_base_url) -> Result<Vec<String>, String>`
     - `ai_chat(request) -> Result<ChatResponse, String>`
  3. Update `src/services/ollama.ts` to invoke the Tauri AI commands when `isTauri()` is true, keeping direct HTTP fallback for Web mode.
- **Acceptance Criteria:**
  - AI status, model listing, and chat work in Tauri with no Python process running.
  - `cargo test` verifies provider request/response serialization.
  - `npm run build` passes.

---

### PR 4: CI/CD Release Pipeline & Cross-Platform Installers
- **Branch:** `feat/rust-pr4-ci-and-installers`
- **Goal:** Build Tauri v2 desktop releases in GitHub Actions and update `install.sh`, `install.ps1`, `update.sh`, `update.ps1`, `uninstall.sh`, and `uninstall.ps1`.
- **Tasks:**
  1. Update `.github/workflows/release.yml` to build Tauri v2 bundles on `ubuntu-latest` and `windows-latest` (`tauri-apps/tauri-action` or `npm run tauri:build`) and publish `.AppImage`, `.deb`, `.exe`, and `.zip` release assets.
  2. Update `install.sh` and `install.ps1` so both **Latest Release** (binary download) and **`main` branch** (Rust/Node source build) install the Tauri binary cleanly without needing Python or Electron, while keeping `flint`, `flint update`, `flint-update`, and `flint-uninstall` working identically.
- **Acceptance Criteria:**
  - `bash -n install.sh update.sh uninstall.sh` passes.
  - GitHub Actions release workflow succeeds on both `ubuntu-latest` and `windows-latest`.

---

### PR 5: Remove Legacy Electron & Python Files
- **Branch:** `chore/rust-pr5-remove-electron-python`
- **Goal:** Cleanly remove the superseded Electron and Python files once Tauri v2 parity is verified on `main`.
- **Tasks:**
  1. Remove `electron/`, `agent/`, `scripts/build-app.js`, and `electron` / `electron-builder` from `package.json`.
  2. Update `README.md` and `Install.md` to reflect the Rust/Tauri v2 build and runtime.
  3. Run final verification (`npm run build`, `cargo test`, `npm run tauri:build`).
- **Acceptance Criteria:**
  - Zero Electron or Python runtime files remain in the repository.
  - `npm run build` and `cargo test` pass cleanly.

---

## 4. Suggested Prompt to Hand Off to an Agent

> *"Understand `move-to-rust.md` and do the work. Execute one phase per PR in order (`PR 1` through `PR 5`), branching each phase from `main`, running all verification checks, and creating a PR for each phase."*
