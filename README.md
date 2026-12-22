<div align="center">
  <img src="./public/logo.png" alt="KlipKit" width="96" height="96" />

  # KlipKit

  **A fast, private, local-first clipboard workspace for Windows and macOS.**

  English | [简体中文](./README.zh-CN.md)

  <br />

  <img alt="Version 1.0.0" src="https://img.shields.io/badge/Version-1.0.0-4F46E5?style=flat-square" />
  <img alt="Tauri v2" src="https://img.shields.io/badge/Tauri-v2-24c8db?style=flat-square" />
  <img alt="Rust first" src="https://img.shields.io/badge/Rust-first-b7410e?style=flat-square" />
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61dafb?style=flat-square" />
  <img alt="Windows" src="https://img.shields.io/badge/Windows-supported-0078d4?style=flat-square&logo=windows&logoColor=white" />
  <img alt="macOS" src="https://img.shields.io/badge/macOS-supported-000000?style=flat-square&logo=apple&logoColor=white" />
  <img alt="License Apache-2.0" src="https://img.shields.io/badge/License-Apache--2.0-green?style=flat-square" />
</div>

---

## Screenshots

| Compact Clipboard Panel (`410×600`) | Top-Nav + Bento Preferences |
| :---: | :---: |
| <img src="./docs/screenshots/clipboard-panel.png" alt="KlipKit Clipboard Panel" width="420" /> | <img src="./docs/screenshots/preferences-bento.png" alt="KlipKit Preferences Bento Overview" width="460" /> |

| 2-Step Quick Setup Wizard | macOS Desktop Preview |
| :---: | :---: |
| <img src="./docs/screenshots/onboarding.png" alt="KlipKit 2-Step Quick Setup" width="440" /> | <img src="./docs/screenshots/macos-desktop.png" alt="KlipKit macOS Desktop" width="460" /> |

---

## Highlights

KlipKit is built on a **Rust-first Tauri v2 + React 19** architecture: clipboard monitoring, SQLite FTS5 indexing, deduplication, secret redaction, image processing, and global shortcuts run natively in Rust, while secondary windows load lazily on demand and all data stays strictly on your machine.

### 1. Purpose-Built Desktop Workspace
- **Compact Clipboard Panel (`410×600`)**: Unified Lucide icon rail with drag-to-group support and consolidated bottom utilities (Pin, Recycle Bin, Preferences), plus list cards featuring semantic type pills, pin/favorite indicators, timestamps, and hover quick actions.
- **Inline Filter Drawer & Card-Style Quick Control Center**: Regex (`.*`) search with history and an inline collapsible filter drawer (source app, time range, notes-only, sort override); top-right Control Center with live capture status (pause 5m / 15m / indefinite or resume), Paste Stack toggle, missing-file cleanup, window reset, and clear history.
- **Streamlined 2-Step Quick Setup**: Configure theme, 4 accent colors (`Indigo`, `Teal`, `Vermilion`, `Graphite`), global hotkey (including Windows `Win+V` replacement), startup, and secret redaction in seconds.
- **Top-Nav + Bento Preferences Center**: Clean 5-pill top navigation (`Overview`, `Capture & History`, `Appearance`, `Shortcuts`, `Storage & About`) with a 3-column Bento dashboard (quick toggles matrix, live 3-segment local storage health bar, and auto-backup snapshot).

### 2. Multi-Select, Organization & Local Export
- **Full Multi-Select Workflow**: Checkboxes, `CmdOrCtrl+Click`, `Shift+Click` range selection, and Select All for batch group moves, favorites, deletion, merged copy/paste, and Paste Stack enqueuing.
- **Local Export & Text Bundling**: Export groups or selections to a local folder (remembering your last directory), or bundle non-sensitive texts into a single Markdown (`.md`) or plain-text (`.txt`) file.
- **Text Diff Viewer & Lossless Image Stitching**: Compare any two text records line-by-line, or stitch 2+ images vertically/horizontally (copy, save as new item, or export PNG).
- **Smart Auto-Group Rules**: Automatically route new items by kind, source app, or keyword/regex with rule priority ordering and retroactive history backfill.

### 3. Standalone Image Viewer & Offline Utilities
- **Fast Viewing & Editing**: Pointer-centered wheel zoom, panning, `1:1` vs. fit-to-window, rotation (`R` / `Shift+R`), lossless flip (`H` / `V`), and drag-to-crop (`C`).
- **Lightweight Annotations & Irreversible Mosaic (`M`)**: Rectangles, arrows, highlighter, and true pixel block mosaic (5 colors, 3 stroke sizes, undo/redo) with PNG / JPG / WebP quality export.
- **Borderless Pin Mode (`T`)**: Always-on-top floating reference image with drag-to-move, wheel zoom, `Shift+Wheel` opacity (`20%–100%`), and double-click or `Esc` to restore.
- **Offline OCR & QR Tools**: Local Windows OCR text extraction, QR code generation from text, and offline QR decoding from images.

### 4. Search, Cleaning, Privacy & Stability
- **17 Text Transforms**: Trim, collapse blank lines, dedupe, sort A–Z / Z–A, case change, JSON pretty/minify, URL/Base64 encode/decode, extract URLs/emails/IPs, and strip HTML/Markdown, available via context submenu or previewable Edit Text modal with undo stack.
- **7-Day Soft-Delete Recycle Bin & Paste Stack**: Deleted items move to a 7-day bin with a 5-second inline Undo toast; expandable FIFO/LIFO Paste Stack queue preview with per-item removal.
- **Secret Redaction & Encrypted Backups**: Built-in and custom (`/regex/` or keyword) secret masking with 5-second temporary reveal; scheduled encrypted `.klipkitbak` backups, storage maintenance tools, and on-demand legacy data migration under `Preferences → Storage & About`.
- **Windows Reliability Fixes**: Pinned-window `Enter` hook sync, anti-loop internal copy suppression, `0×0` window-state auto-healing, smooth virtualized list/grid scrolling, and hardened admin autostart tasks.

---

## Shortcuts Quick Reference

### Clipboard Window
| Shortcut | Action |
| --- | --- |
| `Enter` / `CmdOrCtrl+Enter` | Paste selected / Paste as plain text |
| `CmdOrCtrl+1..0` | Quick paste first 10 items |
| `Space` | Hold to preview selected item |
| `CmdOrCtrl+C` | Copy selected item |
| `CmdOrCtrl+O` | Open link / Send email / Reveal file |
| `CmdOrCtrl+M` | Add or edit note |
| `CmdOrCtrl+D` / `CmdOrCtrl+T` | Favorite / Pin item |
| `CmdOrCtrl+Backspace` | Delete selected / batch items |
| `CmdOrCtrl+Click` / `Shift+Click` | Toggle multi-select / select range |
| `CmdOrCtrl+F` | Focus search box |
| `CmdOrCtrl+P` | Pin / unpin window |
| `CmdOrCtrl+K` / `CmdOrCtrl+,` | Shortcuts reference / Preferences |
| `Escape` | Step back: preview → selection → filters → hide window |

### Image Viewer
| Shortcut | Action |
| --- | --- |
| `Wheel` / `+` / `-` / `0` / `1` | Zoom, fit window, 1:1 actual size |
| `Shift + Wheel` | Adjust window opacity (`20%–100%`) |
| `R` / `Shift+R` | Rotate 90° clockwise / counter-clockwise |
| `H` / `V` | Flip horizontal / vertical |
| `C` / `M` | Crop / Annotate & mosaic mode |
| `CmdOrCtrl+Z` / `CmdOrCtrl+Shift+Z` | Undo / redo annotation |
| `T` | Borderless pin mode (double-click or `Esc` to exit) |

---

## Installation & Building from Source

### Option 1: Prebuilt Downloads
- **Windows Portable Single-File `.exe`**: Download `KlipKit.exe` (from GitHub Actions `klipkit-windows-portable` or Releases) and run directly with zero installation.
- **Installers**: Windows NSIS setup (`KlipKit_1.0.0_x64-setup.exe`) and macOS `.dmg` are available for full installation.
  > macOS builds are unsigned; right-click → Open or run `xattr -cr /Applications/KlipKit.app` on first launch.

### Option 2: Build from Source
Prerequisites: Node.js `>= 20`, pnpm `>= 10`, Rust stable (`1.96.0` with `clippy` & `rustfmt`), plus MSVC/WebView2 (Windows) or Xcode Command Line Tools (macOS).

```bash
pnpm install
pnpm dev                        # Run frontend + desktop dev mode
pnpm build                      # Build frontend bundle only
pnpm lint && pnpm tsc           # Biome & TypeScript checks
pnpm tauri build --no-bundle    # Build Windows portable single-file exe
pnpm tauri build --bundles nsis # Build Windows NSIS installer
```

---

## Links

- Changelog: [English](./CHANGELOG.md) | [简体中文](./CHANGELOG.zh-CN.md)
- Contributing: [Contributing Guide](./CONTRIBUTING.md) | [贡献指南](./CONTRIBUTING.zh-CN.md)
- Attribution & Modifications: [NOTICE](./NOTICE)

## License & Attribution

KlipKit is independently maintained by `cspyz` and licensed under the [Apache License 2.0](./LICENSE). It evolved from the open-source [EcoPaste](https://github.com/ayangweb/EcoPaste) project and is not affiliated with or endorsed by the upstream project; full upstream copyright and modification notices are preserved in [NOTICE](./NOTICE).
