<div align="center">
  <img src="assets/logo.svg" alt="Search Optimizer Logo" width="76" height="76" />
  <h1>agy-search-optimizer</h1>
  <p><strong>Replace Antigravity's search type dropdown with a top tab bar and configurable keyboard shortcuts.</strong></p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.1-blue?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square" alt="Node.js >= 22" />
    <img src="https://img.shields.io/badge/runtime_deps-0-success?style=flat-square" alt="Zero runtime dependencies" />
    <img src="https://img.shields.io/badge/license-MIT-lightgrey?style=flat-square" alt="MIT License" />
  </p>
</div>

---

## Features

- **Top Search Type Tab Bar**: Replaces the compact prefix dropdown (`[data-testid="fastpick-prefix-trigger"]`) inside Antigravity's search modal (`[data-testid="fastpick"]`) with a clean horizontal tab bar across the top.
- **Preserves Query & Focus**: Switching search types by clicking a tab or pressing a shortcut keeps your typed query and input focus intact.
- **Automatic Locale & Dynamic Mode Detection**: Automatically adapts to Simplified Chinese (`zh-CN`), Traditional Chinese (`zh-TW`), and English (`en`), and dynamically picks up enabled search modes including `Code Search`.
- **Safe Automatic Fallback**: Only hides the native dropdown when the underlying React Fiber controller is located cleanly—if a future client update changes DOM internals, the native dropdown remains visible and usable.
- **Three Independently Configurable Shortcut Groups**:
  - `Option / Alt + ← / →`: Cycle previous/next search type.
  - `Option / Alt + 1~5`: Jump directly to a search type by index (uses physical `event.code` `Digit1..Digit9`, avoiding macOS `Option+Number` dead-key symbols like `¡™£¢∞`).
  - `Tab / Shift + Tab`: Cycle forward/backward while respecting IME composition (`isComposing`) and FastPick focus/visibility.
- **Native Sidecar Settings Panel (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`)**: Live toggle panel synced with Antigravity's light/dark theme via `/preload.js`; changes broadcast over CDP to all attached windows immediately without restart.
- **Zero Runtime Dependencies**: Pure TypeScript compiled with esbuild into self-contained `dist/` artifacts.

---

## Prerequisites

1. **Node.js `>= 22.0.0`** (uses built-in global `WebSocket` and zero third-party runtime packages).
2. **Antigravity Desktop** with local DevTools CDP port active (`DevToolsActivePort` in Antigravity's user data directory—this is used by Antigravity's own browser/extension tooling).

---

## Installation

### Method 1: Antigravity CLI (Recommended)

Pre-built `dist/` bundles are committed in this repository so no local build step is required:

```sh
agy plugin install https://github.com/northsea4/agy-search-optimizer
agy plugin enable agy-search-optimizer
```

### Method 2: Cross-Platform Installer Scripts

**macOS / Linux:**

```sh
curl -fsSL https://raw.githubusercontent.com/northsea4/agy-search-optimizer/main/install.sh | sh
```

**Windows (PowerShell):**

```powershell
irm https://raw.githubusercontent.com/northsea4/agy-search-optimizer/main/install.ps1 | iex
```

### Method 3: From Local Clone

```sh
git clone https://github.com/northsea4/agy-search-optimizer.git
cd agy-search-optimizer
node scripts/install.mjs install
```

> [!TIP]
> **Migrating from `agy-search-tabs`**: If you previously installed the `agy-search-tabs` prototype, disable or remove it first (`agy plugin disable agy-search-tabs && agy plugin uninstall agy-search-tabs`) to avoid dual-plugin conflicts on the same FastPick modal.

---

## Enabling the Sidecar & Opening Settings

1. Open Antigravity Desktop and navigate to **Customizations → Installed → Search Optimizer** (or ensure the plugin is enabled via `agy plugin enable agy-search-optimizer`).
2. Open the **Search Optimizer** auxiliary sidecar pane to view live CDP attachment status and toggle:
   - Master enable switch (top tab bar)
   - Shortcut badges & hint visibility
   - Shortcuts master switch
   - `Option / Alt + ← / →`
   - `Option / Alt + 1~5`
   - `Tab / Shift + Tab`
3. Settings are persisted atomically to:
   - `~/.gemini/antigravity/plugin_data/agy-search-optimizer/settings.json`
   - Unknown fields are merged and preserved; if the JSON file is ever corrupted, the plugin refuses to overwrite it and reports the error in the settings panel.

---

## Maintenance & Uninstall

| Action | Command |
| :--- | :--- |
| Diagnose setup & validate plugin | `node scripts/install.mjs doctor` |
| Update installation from checkout | `node scripts/install.mjs update` |
| Install to project workspace | `node scripts/install.mjs install --project .` |
| Uninstall plugin | `node scripts/install.mjs uninstall` (or `agy plugin uninstall agy-search-optimizer`) |

Uninstalling removes plugin files from `~/.gemini/config/plugins/agy-search-optimizer` and leaves your `settings.json` intact in `~/.gemini/antigravity/plugin_data/agy-search-optimizer/`.

---

## Troubleshooting

- **Sidecar status stays on "Waiting to attach"**:
  - Verify Antigravity Desktop is running and `DevToolsActivePort` exists in Antigravity's user data directory (or set `ANTIGRAVITY_CDP_PORT_FILE` / `ANTIGRAVITY_USER_DATA_DIR`).
  - Run `node scripts/install.mjs doctor` to inspect Node version, bundle presence, settings file health, and strict manifest validation.
- **Settings file error banner**:
  - The sidecar intentionally refuses to overwrite a corrupted `settings.json`. Fix the JSON syntax or remove the file, then restart the sidecar.

---

## Development

```sh
pnpm install
pnpm run check      # lint + format:check + typecheck + build + verify:dist + test
pnpm run validate   # agy plugin validate --strict .
```

All source code lives in `src/` (TypeScript) and compiles via `scripts/build.mjs` (esbuild) to `dist/main.mjs` (ESM) and `dist/client-ui.js` (IIFE).

---

## License

[MIT](LICENSE)
