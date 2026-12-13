# Architecture

One public repository (`Colorado-Startups/character-kit`) supplies shared plumbing across all nine character products while leaving every app's game, art, store listing, and identifiers in its own repository.

## 3-Layer App Boundary

```text
+-------------------------------------------------------------------------+
| THE GAME            stays in each app repo                              |
| quest text · art · scenes · sound · product flows · store listing       |
+-------------------------------------------------------------------------+
| APP CONFIG          stays in each app repo, one small config file       |
| name · bundle ID · sign-in client IDs · allowed AI clients · bindings   |
+-------------------------------------------------------------------------+
| CHARACTER-KIT       shared public base pinned to one version tag        |
| setup UI · native shell · Worker /mcp base · build and store workflows  |
+-------------------------------------------------------------------------+
```

## Target Repository Layout

| Path | Role | Phase |
|---|---|---|
| `crates/character-kit-core/` | Pure Rust OAuth, Cloudflare, GitHub, secrets, approval, and bundle logic tested against a mock server | Phase 1 |
| `crates/tauri-plugin-character-kit/` | Shared Tauri commands, generated `build.rs` permissions, and approval-window capability | Phase 1 |
| `packages/app/` | Type-stripped Setup UI modules (`ipc`, `wizard`, `persist`, `approve`, `ai-clients`, `zip`, `png`, `quests`, `demo`, `disconnect`, `test-kit`) | Phase 2 |
| `packages/worker/` | Unified `/mcp` endpoint handler, gates, security headers, and three auth modes | Phase 3 |
| `packages/connect/` | Config-file writer with atomic mode `0600`, TOML support, backups, and symlink checks for Linux and helpers | Phase 2 |
| `packages/pack/` | Generators for `server.json`, `.mcpb`, plugin manifests, and Microsoft 365 packages | Phase 3 |
| `registry/ai-clients.json` | Single dated source of truth for supported AI desktop and CLI connectors | Phase 2 |
| `store/` | Store packaging templates, policy tests, and doc templates | Phase 1 |
| `pin/` | Unified `product.lock` JSON schema and CI checker | Phase 5 |
| `conformance/` | Automated 5-step skeleton conformance suite | Phase 4 |
| `sample-app/` | Minimal reference app built on Linux, macOS, and Windows in kit CI | Phase 1 |
| `tools/` | `family-report.mjs` family baseline measurement script and tests | Phase 0 |
| `.github/workflows/` | `ci.yml`, `wiki.yml`, and reusable `store-build.yml`, `linux-build.yml`, `release.yml`, `mcp-registry.yml`, `bump.yml` | Phases 0 to 3 |

## What Stays Out of Character Kit

- **Two-app rule**: A module enters the kit only when at least two apps need it. Single-app pieces remain in their own repository.
- **No app identifiers**: OAuth client IDs, Apple or Microsoft bundle IDs, and Cloudflare account IDs stay in per-app config and secrets.
- **Seven-sites platform seam**: `character-kit` owns `/mcp` runtime, `registry/ai-clients.json`, `pin/` (`product.lock`), and hub migration for `guild`, `startup-credits`, and private room hubs. The web platform owns site frames, regional slicing, and data feeds.
