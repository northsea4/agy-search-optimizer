# Changelog

All notable changes to `agy-search-optimizer` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-12

### Fixed
- Antigravity 2.40+ compatibility: the Hub is now served over `http://127.0.0.1` instead of `https://127.0.0.1`, which caused the CDP host to skip every window and the tab bar to never appear. Loopback Hub pages are now matched on both `http:` and `https:` (still restricted to loopback hosts).

## [0.1.0] - 2026-12-07

### Added
- Standalone TypeScript + esbuild Antigravity plugin (`agy-search-optimizer`) with zero runtime dependencies.
- Top search type tab bar injected into Antigravity's FastPick modal with automatic `zh-CN` / `zh-TW` / `en` localization, dynamic `Code Search` detection, and safe fallback when the React Fiber controller cannot be located.
- Three independently configurable shortcut groups (`Option/Alt + ←/→`, `Option/Alt + 1~5` using physical `event.code`, and `Tab / Shift+Tab`) with IME composition, visibility, and focus guards.
- Native Sidecar auxiliary settings pane (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) with `timingSafeEqual` token authentication, `/preload.js` theme synchronization, security headers, and live CDP settings broadcast.
- Atomic async settings persistence with unknown-field merging, serialized writes, and corrupted-file overwrite protection.
- Cross-platform installation & diagnostics tooling (`scripts/install.mjs`, `install.sh`, `install.ps1`) and GitHub Actions CI/Release workflows.
