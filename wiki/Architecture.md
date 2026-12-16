# Architecture

One public repository (`Colorado-Startups/character-kit`) supplies shared plumbing across the Colorado Startups character products (`v1.4.0`: `10` avatars including Gameia, `10` engines, `10` Store companions, `21/21` repo Boards & Wikis). Every app keeps its own game, art, store listing, and identifiers in its own repository.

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
| `crates/character-kit-core/` | Pure Rust OAuth (`Flow` + `Loopback`), Cloudflare (`CfDeployRequest` `healthPath` validation, `env.AI` binding validation), GitHub, secrets, approval, `registry` (`23` PRC domains), sandbox-safe `write_user_selected`, and bundle logic (`81` core tests; `91` workspace Rust tests + `99` Node tests at `v1.4.0`) | Phase 1 -> `v1.4.0` (`PR #79`) |
| `crates/tauri-plugin-character-kit/` | Shared Tauri commands (`25` commands, `10` plugin tests; `save_download` uses `write_user_selected`, `gh_device_start` serialized under `gh_store_lock`, `cf_deploy` Workers AI binding + billing warning digest), generated `build.rs` permissions, and approval-window capability | Phase 1 -> `v1.4.0` (`PR #79`) |
| `packages/app/` | Pure Web Standards Setup UI modules (`ipc`, `wizard`, `persist`, `approve`, `ai-clients`, `quests`, `disconnect`) | Phase 2 + Wave G |
| `packages/game/` | Shared base gaming engine (`createGameSession`, `createStageViewerAdapter`, `createGameAudioBus`, `createTriageDeck`, `createApprovalSeal`, `createProceduralSfx`, `createBossAuditEngine`, GLB/HTML/SVG/strict-CSP validators, 3D stage presets, `createGameMcpTools`) | `v1.2.0` -> `v1.4.0` (`PRs #59, #73, #75, #81`) |
| `packages/scaffold/` | Deterministic blueprint validator and dual-repo generator (`generateEngineFiles`, `generateStoreAppFiles` `-app` emitter, 5 archetypes, 8-domain `$0` OSS stack, `scripts/blender-export-glb.py`, opt-in `workersAi` + strict JSON `wrangler.jsonc`, Light/Dark stage UI, offline symlink E2E) | `v1.2.0` -> `v1.4.0` (`PRs #60, #63, #72, #76, #83`) |
| `avatars/` | `10/10` canonical `512px` + `1024px` PNGs, SHA-256 manifest, and `@colorado-startups/character-kit/avatars` (includes `Gameia`, `ga-MAY-uh`) | `v1.1.5` -> `v1.2.0` |
| `packages/worker/` | Unified `/mcp` endpoint handler, zero-retry Workers AI client (`ai.mjs`), SEP-2127 server cards, gates, security headers, and three auth modes (`1` frozen protocol version set) | Phase 3 -> `v1.4.0` (`PRs #69, #82`) |
| `packages/connect/` | Atomic mode `0600` local config-file writer supporting JSONC comment preservation, TOML, YAML, backups, and symlink checks (Linux builds & CLI helpers) | Phase 2 (Done) |
| `packages/pack/` | Generators for `server.json` (safe lone-surrogate truncation), `.mcpb`, OpenAI Agent Plugins ZIP (`--openai-zip`), `annotations.title`, plugin manifests, and Microsoft 365 packages | Phase 3 -> `v1.3.0` (`PR #69`) |
| `registry/` | `ai-clients.json` (`14` dated non-PRC AI connectors), `oss-stack.json` (`8` non-PRC `$0` creative domains + Blender/SoulCraft pipeline, optional paid BYO including `briaFibo2` disabled by default), `workers-ai.{json,mjs}` (`9` `$0` models, `10,000` Neurons/day), unified `23` PRC domains, and WebKit `< 15.4` safe `index.mjs` (`Issue #78`) | Phase 3 -> `v1.4.0` (`PRs #69, #74, #80`) |
| `store/` | Store packaging templates, `store/policy-check.mjs` (Mac + Windows `x64`/`arm64` MSIX checks), and doc templates | Phase 1c -> `v1.3.0` (`PR #71`) |
| `pin/` | Unified `product.lock` JSON schema and CI checker | Phase 5 (Done) |
| `conformance/` | Automated conformance suites: `mcp.mjs` (`runMcpConformance`), `skeleton.mjs` (`runSkeletonConformance`), and `game.mjs` (`runGameConformance` for game Worker, strict CSP HTML, GLB budget, `stageViewer` fallback, arena gates, and `game_act` parity) | Phases 3-4 -> `v1.4.0` (`PRs #75, #81`) |
| `sample-app/` | Minimal reference app built on Linux, macOS, and Windows in kit CI | Phase 1 (Done) |
| `tools/` | `family-report.mjs` (`-app` first, legacy `-pro` fallback) and `bump-plan.mjs` (block-aware YAML pin rewriter) | Phase 0 -> `v1.3.0` (`PRs #63, #69`) |
| `.github/workflows/` | `ci.yml`, `wiki.yml`, `sample-app.yml`, and reusable `store-build.yml` (Mac + Windows `x64`/`arm64` MSIX), `linux-build.yml`, `release.yml`, `bump.yml` | Phases 0-3 -> `v1.3.0` (`PR #71`) |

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
