# Architecture

One public repository (`Colorado-Startups/character-kit`) supplies shared plumbing across the Colorado Startups character products (`v1.7.0`: `10` canonical avatars, native StoreKit 2 & WinRT `StoreContext` backends with localized price hydration and `Transaction.updates` observer, opt-in `network.server` policy, unified & individual public OSS shells, `-app` Store companions, dedicated Boards & Wikis). Every app keeps its own game, art, store listing, and identifiers in its own repository.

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
| `crates/character-kit-core/` | Pure Rust OAuth (`Flow` + `Loopback`, `Provider::cloudflare`, `Provider::huggingface` PKCE S256), Hugging Face Hub client (`huggingface.rs`: `whoami` 30-day & PRO eligibility, `check_gated_models` same-origin redirects, `space_info`, `create_space`, `upload_space` NDJSON, 15 blocked weight extensions, `scrub_hf_text`, Wax Seal `ApprovalGate`), Cloudflare Artifacts (`artifacts.rs`: namespace/repo lookup/create, `ALREADY_EXISTS` recovery, short-lived `60..=3600s` `Zeroizing` tokens, Wax Seal `ApprovalGate`, CFG-6 guards), multi-worker room deploy (`room_deploy.rs`: `web` + `mcp` + optional `backup` orchestration, native `Zeroizing` PQ secret minting for `PQ_SIGNING_SEED_V2`/`PQ_KEM_PRIVATE_SEED_V1`/`PASSWORD_PEPPER`/`PQ_VERIFY_KEYS_V2` with stale-approval revalidation), post-quantum auth adapter (`pq_auth.rs` over `pq-auth-native` `v0.2.0` with `ReqwestAuthHttpTransport`, `MobileAuthCallback`, `ML-DSA-65` keyring, and optional `os-keychain`), Cloudflare (`CfDeployRequest` `healthPath` validation, `env.AI` binding validation, `ensure_kv_namespace`, `find_zone_for_hostname`, `attach_custom_domain`, `ensure_worker_route`, `script_secret_names`, `check_free_plan_limits_multi`, `5/5` Cron saturation warning and SQLite DO `alarm()` guidance), GitHub, secrets, approval, `registry` (`23` PRC domains), `entitlements` (`AlwaysUnlocked`/`StoreKit2` macOS+iOS/`WinRtStore`/`SampleOnly`, `hydrate_catalog_prices`), `desk` (`character_desk_chat` + `5.1.2(i)` consent + loopback Ollama), sandbox-safe `write_user_selected`, and bundle logic (`ArtifactsBinding` and `KvBinding` normalization and collision checks) | Phase 1 -> `v1.7.0+` -> `CK-4` -> PR `#132` -> `CK-8` (PR `#139`) -> HF OAuth (PR `#146`) |
| `crates/tauri-plugin-character-kit/` | Shared Tauri commands (`44` commands; adds `hf_connect`, `hf_disconnect`, `hf_whoami`, `hf_check_gated_models`, `hf_create_space`, `hf_upload_space` with `__character_kit_hf_token` keychain custody, redirect-disabled `hf_http`, and post-approval TOCTOU visibility re-check; `cf_deploy` surfaces `artifactsBindings` and optional `kvNamespaces`/`attachment` in the Wax Seal summary; `cf_deploy_room` with `PluginState.room_deploy_lock` and native-only `pqAuthSeam` wiring; optional `pq-auth` Cargo feature with `default = ["pq-auth"]` and `--no-default-features` stubs; `pq_auth.rs` over `pq-auth-tauri` `v0.2.0` keeping desktop `127.0.0.1` loopback PKCE intact while adding iOS `ASWebAuthenticationSession`, `ASAuthorizationController`, `apple-native-keyring-store` Protected Data Store, and mobile `save_download`; macOS+iOS `storekit2` Swift bridge `swift/StoreKitBridge.swift` & `winrt-store` Windows `WinRtStoreBackend`), generated `build.rs` permissions, and approval-window capability | Phase 1 -> `v1.7.0+` -> `CK-4` -> PR `#132` -> `CK-8` (PR `#139`) -> HF OAuth (PR `#146`) |
| `packages/app/` | Pure Web Standards Setup UI & coworking modules (`ipc`, `wizard`, `persist`, `approve`, `ai-clients`, `quests`, `roster`, `disconnect`, `tiers` catalog for Tier 0 Local -> Tier 1 Cloudflare -> Tier 2 HF ZeroGPU) | Phase 2 -> `v1.5.0` -> `v1.8.1` (`PRs #86, #141`) |
| `packages/game/` | Shared base gaming engine (`createGameSession`, `createStageViewerAdapter`, `createGameAudioBus`, `createTriageDeck`, `createApprovalSeal`, `createProceduralSfx`, `createBossAuditEngine`, GLB/HTML/SVG/strict-CSP validators, 3D stage presets, `createGameMcpTools`, `site-quests.schema.json`, `character-npc.schema.json` / `validateCharacterNpc` with runtime Three.js kept in consumers) | `v1.2.0` -> `v1.4.0+` (`PRs #59, #73, #75, #81, #118, #126`) |
| `packages/scaffold/` | Deterministic blueprint validator and dual-repo generator (`generateEngineFiles`, `generateStoreAppFiles` `-app` emitter, 5 archetypes, 8-domain `$0` OSS stack, `scripts/blender-export-glb.py`, opt-in `workersAi` and `artifacts` bindings + strict JSON `wrangler.jsonc`, Light/Dark stage UI, offline symlink E2E) | `v1.2.0` -> `v1.7.0+` -> PR `#132` (`PRs #60, #63, #72, #76, #83, #88, #100, #103, #132`) |
| `avatars/` | Lightweight SHA-256 `manifest.json` (`canonicalRepo: Colorado-Startups/brand`, `brandTag: v5.13.0`) and `@colorado-startups/character-kit/avatars`; `10/10` canonical `512px` + `1024px` PNGs (`19 MB`) moved to `Colorado-Startups/brand/dist/avatars/` (`BR-1`, `CK-5`) | `v1.1.5` -> `v1.2.0` -> `CK-5` |
| `packages/worker/` | Facade re-exporting hardened `/mcp`, gates, security headers, zero-retry Workers AI client (`ai.mjs`), Cloudflare Artifacts binding helper (`artifacts.mjs`, `./worker/artifacts`), and Zero-Cron SQLite Durable Object alarm scheduler (`alarm-scheduler.mjs`, `./worker/alarm-scheduler`) from `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, thin A2A v1.0 `agent-card.mjs` and SEP-2127 `server-card.mjs` facades adding standardized `embed`/`questHooks`/`federation` metadata, `federation.mjs` (`./worker/federation`) wrapping `@colorado-startups/post-quantum-encrypted-logins/federation` (PQ-6 `ML-DSA-65` verifier, JWKS rotation, embed/quest-hook normalizers), pure Web Standards portable SQLite seam (`sqlite.mjs`, `./worker/sqlite`), Node `>=26` strict `127.0.0.1` loopback/stdio local MCP runner (`local-mcp.mjs`, `./worker/local-mcp`, `0600` DB), alongside Hero Agent `auth.mjs`, SEP-1865 `mcp-apps.mjs` adapter, and pure Web Standards `stdio-server.mjs` (`./worker/stdio`) JSON-RPC 2.0 line framer & wrapper (`1` frozen protocol version set) | Phase 3 -> `v1.5.0` -> `CK-5` -> `CK-6` -> `CK-3` -> PR `#132` -> Zero-Cron (PR `#136`) -> Tier 0 `v1.8.1` (PR `#141`) |
| `packages/connect/` | Facade re-exporting atomic mode `0600` local config-file writers (`JSONC`, `openclaw` `mcp.servers`, `anythingllm` `streamable`, TOML, indent-aware YAML, backups, symlink checks) from `@colorado-startups/ai-application-connectors/connect`, plus Tier 0 local-first writers (`local.mjs`, `./connect/local`) omitting `auth: oauth` for loopback/stdio configs | Phase 2 -> `v1.5.0` -> `AAC-4` -> Tier 0 `v1.8.1` (PR `#141`) |
| `packages/pack/` | Facade re-exporting deterministic ZIP, `server.json`, `.mcpb`, OpenAI Agent Plugins ZIP, M365 (`1.24`/`v1.4` default, `1.19`/`v1.3` option), and multi-directory packagers from `@colorado-startups/ai-application-connectors/pack`, alongside Hero Agent `teammate-pack.mjs` and configurable `-app` `prepare-bundle.mjs` CLI (`./pack/prepare-bundle`) for `product.lock` verification, migration checks, `kitAppStage`, TS stripping, CSP/dash checks, and deterministic bundle manifests | Phase 3 -> `v1.5.0` -> `AAC-4` -> `CK-6` |
| `registry/` | Facade re-exporting `23` dated non-PRC AI connectors (with locked Top `7` open / Top `7` closed featured metadata) and `15` OAuth/OIDC providers from `@colorado-startups/ai-application-connectors@^0.1.0` (with parity-tested Rust snapshot `crates/character-kit-core/src/registry_data.rs`) and `workers-ai.mjs` from `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, alongside Hero Agent `oss-stack.json` (`8` non-PRC `$0` creative domains + Blender/SoulCraft pipeline, optional paid BYO including `briaFibo2` disabled by default) | Phase 3 -> `v1.5.0` -> `AAC-4` -> `CK-5` -> npmjs.org semver |
| `store/` | Store packaging templates (`Entitlements.plist`, `Info.plist`, `Entitlements.ios.plist`, `Info.ios.plist`, `AppxManifest.xml`), `store/policy-check.mjs` (Mac + Windows `x64`/`arm64` MSIX + opt-in `--require-ios` checks), and doc templates | Phase 1c -> `v1.7.0` -> `CK-4` |
| `pin/` | Unified `product.lock` JSON schema and CI checker | Phase 5 (Done) |
| `policy/` | Pragmatic Open-Source model licence policy (`licence_classes.json`, `licence_policy.py`, `index.mjs`, 15 blocked weight extensions, Decision 30 consent docs) | Decisions 36 & 37 |
| `runtime/hf-spaces/` | Primary default Gradio 5 (`gradio[mcp]>=5.31.0,<6.0.0`) `@spaces.GPU` ZeroGPU Blackwell (`48 GB` `large` / `96 GB` `xlarge`, `$0` idle) template, private Space default, canonical `licence_gate.py` (`install` mode, persistent state dir), bounded `allow_patterns` downloads, and dedicated read-only `HF_TOKEN` Space Secret docs | PR `#148` (`4118b3f`) |
| `runtime/crusoe/` | Secondary advanced dedicated-VM option: Crusoe Cloud `l40s-48gb.1x` provisioning scripts, canonical fail-closed `licence_gate.py`, disk/cost helpers, and 5 Creative Hero Agent specs | Decisions 36 & 37 |
| `conformance/` | Automated conformance suites: `mcp.mjs` (`runMcpConformance`), `skeleton.mjs` (`runSkeletonConformance`), `game.mjs` (`runGameConformance` for game Worker, strict CSP HTML, GLB budget, `stageViewer` fallback, arena gates, and `game_act` parity), `federation.mjs` (`runFederationConformance` and `assertNonDuplicatingWorkerBoundaries` for A2A/SEP-2127 parity, HTTPS-only, PRC-blocked, non-duplicating Worker boundaries, and PQ-6 `ML-DSA-65` token verification), and `alarm-scheduler.mjs` (`runAlarmSchedulerConformance` and `createSqliteDoStorageHarness` for Zero-Cron SQLite DO `alarm()` multiplexing, retries, idempotency, empty-schedule cancellation, and Wrangler config verification) | Phases 3-4 -> `v1.4.0` -> `CK-3` -> Zero-Cron (`PRs #75, #81, #136`) |
| `sample-app/` | Minimal reference app built on Linux, macOS, and Windows in kit CI | Phase 1 (Done) |
| `tools/` | `family-report.mjs` (`-app` first, legacy `-pro` fallback, SQLite DO `alarm()` adoption tracking, `0`-cron goal, and generated kit registry bundle + `quality-speed/*` exclusion) and `bump-plan.mjs` (block-aware YAML pin rewriter) | Phase 0 -> `v1.8.1+` (`PRs #63, #69, #120, #147`) |
| `.github/workflows/` | `ci.yml`, `wiki.yml`, `sample-app.yml` (Linux, macOS, Windows, and iOS), and reusable `store-build.yml` (Mac + Windows `x64`/`arm64` MSIX), `ios-build.yml` (unsigned `aarch64-apple-ios-sim` / `aarch64-apple-ios` check), `linux-build.yml`, `release.yml`, `bump.yml` | Phases 0-3 -> `v1.7.0+` -> `CK-4` |

## Seven-Sites Platform Seam

```mermaid
flowchart LR
  CK["character-kit"] --> MCP["/mcp Runtime (packages/worker)"]
  CK --> CFG["@colorado-startups/cloudflare-free-tier-guard"]
  CK --> PQ["@colorado-startups/post-quantum-encrypted-logins"]
  CK --> AI["@colorado-startups/ai-application-connectors"]
  CK --> PIN["pin/ product.lock Schema"]
  MCP --> WS["website + 6 Regional Sites"]
  CFG --> MCP
  PQ --> MCP
  AI --> WS
  PIN --> WS
  CK --> HUB["guild · startup-credits · private room hubs"]
```

- **Two-app rule**: A module enters the kit only when at least two apps need it.
- **No app identifiers**: OAuth client IDs, Apple or Microsoft bundle IDs, and Cloudflare account IDs stay in per-app config and secrets.
- **Seam ownership**: `character-kit` owns `/mcp` runtime facade over `@colorado-startups/cloudflare-free-tier-guard`, the PQ-6 federation verification facade over `@colorado-startups/post-quantum-encrypted-logins`, the facade over `@colorado-startups/ai-application-connectors`, `pin/`, and hub migration for `guild`, `startup-credits`, and private room hubs. The `seven-sites` plan owns `website`, the six region sites, and the `events`, `resources`, and three leaderboard hubs.
