# Architecture

One public repository (`Colorado-Startups/character-kit`) supplies shared plumbing across the Colorado Startups character products (`v1.2.0`: `10` avatars including Gameia). Every app keeps its own game, art, store listing, and identifiers in its own repository.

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
| `crates/character-kit-core/` | Pure Rust OAuth (`Flow` + `Loopback`), Cloudflare, GitHub, secrets, approval, `registry`, sandbox-safe `write_user_selected`, and bundle logic (`75` core tests; `83` workspace Rust tests + `60` Node tests at `v1.1.8`) | Phase 1 + Wave E (`v1.1.8`) |
| `crates/tauri-plugin-character-kit/` | Shared Tauri commands (`25` commands; `save_download` uses `write_user_selected`, `gh_device_start` serialized under `gh_store_lock`), generated `build.rs` permissions, and approval-window capability (`9/9` Store apps pinned on `v1.1.8`; `64` commands, `9374` Rust LOC) | Phase 1 + Waves E-G (`v1.1.8`) |
| `packages/app/` | Pure Web Standards Setup UI modules (`ipc`, `wizard`, `persist`, `approve`, `ai-clients`, `quests`, `disconnect`) (`9/9` Store apps) | Phase 2 + Wave G |
| `packages/game/` | Shared base gaming engine (`createBossAuditEngine`, `createQuestEngine`, GLB budget + strict-CSP validators, `createGameMcpTools`) (`4` Node tests) | `v1.2.0` (`PR #59`) |
| `packages/scaffold/` | Deterministic blueprint validator and dual-repo generator (`generateEngineFiles`, `generateStoreProFiles`, 5 archetypes, non-PRC OSS stack) | `v1.2.0` (`PR #60`) |
| `avatars/` | `10/10` canonical `512px` + `1024px` PNGs, SHA-256 manifest, and `@colorado-startups/character-kit/avatars` (includes `Gameia`, `ga-MAY-uh`) | `v1.1.5` -> `v1.2.0` |
| `packages/worker/` | Unified `/mcp` endpoint handler, SEP-2127 server cards, gates, security headers, and three auth modes (`9/9` engines, `1` protocol version set) | Phase 3 + Wave H |
| `packages/connect/` | Atomic mode `0600` local config-file writer supporting JSONC comment preservation, TOML, YAML, backups, and symlink checks (Linux builds & CLI helpers) | Phase 2 (Done) |
| `packages/pack/` | Generators for `server.json`, `.mcpb`, OpenAI Agent Plugins ZIP (`--openai-zip`), `annotations.title`, plugin manifests, and Microsoft 365 packages (`9/9` engines) | Phase 3 + Wave H |
| `registry/` | `ai-clients.json` and pure ESM recipe helper: single dated non-PRC source of truth for 14 AI desktop and CLI connectors | Phase 3 (Done) |
| `store/` | Store packaging templates, policy tests, and doc templates | Phase 1c (Done) |
| `pin/` | Unified `product.lock` JSON schema and CI checker | Phase 5 (Done) |
| `conformance/` | Automated MCP protocol/CPU budget suite (`runMcpConformance`) and 5-step skeleton conformance checks | Phases 3 & 4 (Done) |
| `sample-app/` | Minimal reference app built on Linux, macOS, and Windows in kit CI | Phase 1 (Done) |
| `tools/` | `family-report.mjs` family baseline measurement script and tests (`v1.1.8`) | Phase 0 + Wave H (Done) |
| `.github/workflows/` | `ci.yml`, `wiki.yml`, and reusable `store-build.yml`, `linux-build.yml`, `release.yml`, `mcp-registry.yml`, `bump.yml` | Phases 0 to 3 |

## Seven-Sites Platform Seam

```mermaid
flowchart LR
  CK["character-kit"] --> MCP["/mcp Runtime (packages/worker)"]
  CK --> AI["registry/ai-clients.json"]
  CK --> PIN["pin/ product.lock Schema"]
  MCP --> WS["website + 6 Regional Sites"]
  AI --> WS
  PIN --> WS
  CK --> HUB["guild · startup-credits · private room hubs"]
```

- **Two-app rule**: A module enters the kit only when at least two apps need it.
- **No app identifiers**: OAuth client IDs, Apple or Microsoft bundle IDs, and Cloudflare account IDs stay in per-app config and secrets.
- **Seam ownership**: `character-kit` owns `/mcp` runtime, `registry/ai-clients.json`, `pin/`, and hub migration for `guild`, `startup-credits`, and private room hubs. The `seven-sites` plan owns `website`, the six region sites, and the `events`, `resources`, and three leaderboard hubs.
