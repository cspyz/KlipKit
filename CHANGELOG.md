# Changelog

## 1.0.0 (2026-12-20)

Inaugural independent release of **KlipKit** (licensed under Apache-2.0; full attribution and modification details are preserved in [NOTICE](./NOTICE)).

### ✨ Features & Redesigned UI

- **Independent Brand & Redesigned Desktop Workspace**: Introduce the `KlipKit` identity (`com.cspyz.klipkit`) with a fresh desktop/tray/in-app icon suite. Unified the `410×600` clipboard panel on Lucide icons with a redesigned left rail (Pin / Recycle Bin / Preferences consolidated at the bottom), semantic type pills on list cards, an inline collapsible filter drawer, a card-style Quick Control Center, a footer plain-text pill, and a compact 2-column shortcuts reference.
- **Streamlined 2-Step Quick Setup**: Simplified first-run onboarding into two focused steps (Quick Personalization & Permissions/Ready) with live light/dark theme preview, 4 accent colors (`Indigo`, `Teal`, `Vermilion`, `Graphite`), global hotkey & Windows `Win+V` toggle, startup, and secret redaction.
- **Top-Nav + Bento Preferences Center**: Replaced the legacy sidebar with a 5-pill horizontal top bar (`Overview`, `Capture & History`, `Appearance`, `Shortcuts`, `Storage & About`), a 3-column Bento overview dashboard (quick toggles matrix, live 3-segment storage health bar, auto-backup status), a brand card with on-demand legacy data migration modal, polished Update window, and unified window titles.
- **Multi-Select & Batch Workflows**: Support checkboxes, `CmdOrCtrl+Click`, `Shift+Click` range selection, and Select All for batch group moves, favorites, deletion, merged copy/paste, and Paste Stack enqueuing.
- **Local Export & Group Tools**: Save groups or selections to a local directory (remembering the last path), export non-sensitive texts to Markdown (`.md`) or plain text (`.txt`), compare two text records with a line-level diff modal, and stitch 2+ images vertically/horizontally.
- **Smart Auto-Group, Views & Drag-and-Drop**: Add priority-ordered Smart Auto-Group rules with retroactive history backfill, list/grid views with per-group counts, in-window drag-to-group archiving, and batch drag-out to external apps.
- **Standalone Image Viewer**: Pointer-centered wheel zoom, panning, rotation (`R` / `Shift+R`), lossless flip (`H` / `V`), crop (`C`), lightweight annotations & irreversible pixel mosaic (`M`), PNG/JPG/WebP quality export, borderless Pin Mode (`T` with `Shift+Wheel` opacity), Windows offline OCR, and offline QR code scanning/generation.
- **Text Processing, Recycle Bin & Privacy**: Add 17 text transforms via submenu and Edit Text modal with undo stack, `.*` regex search with match highlighting, 7-day soft-delete Recycle Bin with 5-second Undo toast, expandable FIFO/LIFO Paste Stack preview, custom sensitive-content patterns with 5-second temporary reveal, scheduled encrypted `.klipkitbak` auto-backups, and storage maintenance tools.

### 🐛 Bug Fixes

- **Image Viewer & Preview Reliability**: Serialized window creation (`IMAGE_VIEWER_BUILD_LOCK`), reset hidden pin-mode state on reopen, added `read_clipboard_image_data_url` fallback, and fixed Windows foreground focus and preview measurement guards.
- **Pinned Enter Auto-Paste & Loop Prevention**: Synchronized the Windows `WH_KEYBOARD_LL` navigation hook across pinned, editing, and secondary-window states, and suppressed internal copy/paste re-recording with a `Record Internal Copy` toggle (default OFF).
- **Window State & Portable Single-File Startup**: Guarded `window-state.json` against `0×0`/minimized/transient geometries; released held modifier keys before simulated `Ctrl+V`; embedded tray icons with `include_bytes!` and fixed updater config so standalone portable `KlipKit.exe` launches cleanly; hardened Windows admin autostart scheduled tasks via XML import and validation.

### ⚡️ Performance

- Added route-level `React.lazy` code splitting and Vite `manualChunks`, reducing the main entry bundle from ~`1.96 MB` down to `436 kB` for faster cold starts and lower memory usage.
- Replaced `VirtuosoGrid` with paired 2-column rows in `<Virtuoso>`, pre-generated thumbnails with locked card dimensions, and disabled `WS_EX_LAYERED` at `100%` opacity on Windows to reduce DirectComposition flicker.

### ⚙️ Compatibility & Architecture

- Uses independent app identifiers, data directories, and encrypted backup containers (`com.cspyz.klipkit`, `KlipKitData`, `.klipkitbak`) while preserving backend read-only compatibility for legacy backups and on-demand legacy migration under `Preferences → Storage & About`.
- Includes SQLite migration `0002_soft_delete.sql` (nullable `clipboard_items.deleted_at` column and index) for in-place upgrades.
