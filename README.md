<div align="center">
  <img src="public/flint-logo.png" alt="Flint logo" width="96" />

  <h1>Flint</h1>

  <p>
    <strong>The local-first AI Knowledge OS.</strong><br />
    Markdown notes, an infinite visual canvas, an interactive knowledge graph, and a native Rust AI agent-unified in one fast desktop app.
  </p>

  <p>
    <img src="https://img.shields.io/badge/version-2.1.2-amber?style=flat-square" alt="Version 2.1.2" />
    <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License MIT" />
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=flat-square" alt="Platforms" />
    <img src="https://img.shields.io/badge/built%20with-Tauri%20v2%20%2B%20Rust-orange?style=flat-square" alt="Tauri v2 + Rust" />
    <img src="https://img.shields.io/badge/PRs-welcome-blueviolet?style=flat-square" alt="PRs Welcome" />
  </p>

  <p>
    <a href="#why-flint">Why Flint</a> ·
    <a href="#ai-agent--system-capabilities">AI &amp; Features</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#install">Install</a> ·
    <a href="#development">Development</a> ·
    <a href="#roadmap">Roadmap</a>
  </p>
</div>

---

<p align="center">
  <img width="1000"  alt="flint" src="https://github.com/user-attachments/assets/be3a4a70-11ad-4cb9-85ce-ff13b725fdb9" />
</p>
<!--
https://github.com/user-attachments/assets/8f570dfe-9b1c-4076-8c05-b6f0e0d29be1
-->

## Why Flint?

Most knowledge tools force a tradeoff between **privacy**, **speed**, and **AI intelligence**. Flint is engineered from the ground up to deliver all three in a single native desktop system:

- **100% Local-First Ownership** - Your notes, links, and vaults live as plain files on your device. No cloud lock-in, no account required.
- **Native Rust AI Engine** - Built on **Tauri v2 + Rust** (`src-tauri/src/ai.rs`), Flint runs AI context ranking, provider routing, and note actions natively with zero Python or Electron runtime overhead.
- **Multi-Model Freedom** - Connect local models via **Ollama** or frontier cloud models via **OpenAI**, **Google Gemini**, and **OpenAI-compatible** endpoints (with native Anthropic Claude & expanded agentic tool-use on the active roadmap).
- **One Connected Workspace** - Switch seamlessly between structured Markdown writing, freeform spatial thinking on an infinite canvas, and force-directed graph exploration.

---

<p align="center">
  <img src="assets/flint-demo.webp" alt="Flint Demo" width="48%" />
  <img src="assets/flint-canvas.webp?v=2" alt="Flint Canvas Demo" width="48%" />
</p>

## AI Agent & System Capabilities

### Native AI Agent
Flint embeds AI directly into your vault workflow rather than bolting it on as a separate chat window:
- **Vault-Grounded Context**: Automatically ranks and injects relevant vault notes, your active note, and open tabs into model prompts.
- **Structured Note Actions**: Supports direct agentic note operations (`create_note`, `update_note`, `rename_note`, `delete_note`) from natural-language requests.
- **Multi-Provider Support**: Works with **Ollama** (local), **OpenAI**, **Google Gemini**, and any **OpenAI-compatible** API endpoint.
- **Zero External Runtime**: Powered by a native Rust HTTP/agent layer—no Python environment or sidecar setup required.

### Markdown Notes
- Rich Markdown editor powered by TipTap with live preview and split view
- Bidirectional `[[Wiki Links]]`, backlinks panel, and `#tag` organization
- Daily notes, formatting toolbar, and automatic local saving

### Infinite Canvas
- Unlimited spatial board for visual thinking and system design
- Text cards, linked note cards, image cards, and frame groups
- Drag-to-connect edges with color controls and auto-rendered note links
- Smooth zoom, pan, undo/redo, and card context menus

### Knowledge Graph
- Interactive force-directed graph of your entire vault
- Node sizing weighted by connection count
- Live search, depth filtering, drag, zoom, pan, and curved connection edges

---

## Architecture

Flint separates a responsive React/TypeScript workspace from a fast native Rust core via Tauri v2 IPC:

```mermaid
flowchart LR
  UI["React 19 + TypeScript UI<br/>(TipTap Editor · Infinite Canvas · Graph · AI Chat)"]
  IPC["Tauri v2 IPC Bridge"]
  FS["Native FS Core<br/>(fs_commands.rs)"]
  AI["Native Rust AI Engine<br/>(ai.rs)"]
  Vault[("Local Vault<br/>Markdown & Assets")]
  Providers["AI Providers<br/>(Ollama · OpenAI · Gemini · Compatible APIs)"]

  UI <--> IPC
  IPC <--> FS
  IPC <--> AI
  FS <--> Vault
  AI <--> Vault
  AI <--> Providers
```

| Layer | Technology |
| :--- | :--- |
| **Desktop Runtime** | Tauri v2 (Rust) |
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4 |
| **Editor** | TipTap 3, `tiptap-markdown`, `react-markdown`, `remark-gfm` |
| **AI & Vault Core** | Native Rust (`src-tauri/src/ai.rs`, `src-tauri/src/fs_commands.rs`) |

---

## Install

### Linux & macOS
```bash
curl -fsSL https://raw.githubusercontent.com/flint-md/flint/main/install.sh | bash
```

### Windows (PowerShell)
```powershell
irm https://raw.githubusercontent.com/flint-md/flint/main/install.ps1 | iex
```

The installer checks for official prebuilt desktop binaries (`.AppImage` / `.exe`) for fast installation, or builds an optimized desktop runtime with native launcher integration if a binary isn't available for your target.

**Optional for local AI:** Install [Ollama](https://ollama.com) and pull a model (for example, `ollama pull llama3.2`), or configure an OpenAI / Gemini / OpenAI-compatible key in **Settings**.

<details>
<summary><strong>Installer, Update &amp; Uninstall Scripts</strong></summary>

| Script | Purpose |
| :--- | :--- |
| `install.sh` / `install.ps1` / `install.bat` | Installs Flint using prebuilt binaries or local source build |
| `update.sh` / `update.ps1` / `update.bat` | Updates Flint to the latest release while preserving local vaults |
| `uninstall.sh` / `uninstall.ps1` / `uninstall.bat` | Cleanly removes Flint (`flint-uninstall` from terminal) |

**Uninstall one-liners:**

- Linux & macOS:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/flint-md/flint/main/uninstall.sh | bash
  ```
- Windows PowerShell:
  ```powershell
  irm https://raw.githubusercontent.com/flint-md/flint/main/uninstall.ps1 | iex
  ```

</details>

---

## Development

### Prerequisites
- **Node.js** 18+
- **Rust** toolchain (`cargo` / `rustc` via [rustup.rs](https://rustup.rs))
- **Linux only:** `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`

### Run & Build from Source
```bash
git clone https://github.com/flint-md/flint.git
cd flint
npm install

# Run in native Tauri desktop dev mode
npm run tauri:dev

# Or build production desktop installers (AppImage, deb, NSIS exe)
npm run tauri:build
```

For full build details, see [Install.md](Install.md).

---

## Roadmap

### Shipped
- [x] Native Tauri v2 + Rust desktop architecture (zero Python/Electron runtime)
- [x] Markdown editor with live preview, `[[Wiki Links]]`, backlinks, `#tags`, and daily notes
- [x] Infinite canvas with cards, frames, and auto-rendered note links
- [x] Force-directed interactive knowledge graph with depth filtering
- [x] Native Rust AI client with vault context ranking & note-editing actions (`create`, `update`, `rename`, `delete`)
- [x] Multi-provider support for Ollama, OpenAI, Google Gemini, and OpenAI-compatible endpoints

### In Progress & Planned
- [ ] Native Anthropic Claude API integration and multi-step agentic workflows
- [ ] Graph-hop context retrieval and semantic embeddings for large vaults
- [ ] Optional web search grounding for hybrid local + internet research
- [ ] Streaming tool-call previews with diff/approval UX before applying note edits
- [ ] Task and workflow automation across vault folders

---

## Contributing

Flint is under active development and open to contributors. Issues and pull requests are especially welcome for AI agent tools, desktop packaging, canvas workflows, vault reliability, and accessibility.

- Read [CONTRIBUTING.md](CONTRIBUTING.md) to get started
- Licensed under the [MIT License](LICENSE)

---

## Star History

<a href="https://www.star-history.com/?repos=flint-md%2Fflint&type=date&logscale=&releases=&legend=bottom-right">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=flint-md/flint&type=date&theme=dark&logscale&legend=bottom-right" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=flint-md/flint&type=date&logscale&legend=bottom-right" />
    <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=flint-md/flint&type=date&logscale&legend=bottom-right" />
  </picture>
</a>
