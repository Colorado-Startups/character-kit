# Character Kit

The shared base of the Colorado Startups Hero Agent apps. Each Hero Agent app is a business function delivered as a game (powered by AI). The kit holds the parts every app needs, so a fix lands once and reaches every app.

```mermaid
flowchart TB
  K["🧰 character-kit<br/>public · Apache-2.0 · one version number"]
  K --> N["🦀 Native shell<br/>sign-in · keychain · Cloudflare<br/>GitHub · approval · deploy"]
  K --> U["🎮 Setup UI<br/>wizard · quests · connect AI<br/>approval window"]
  K --> W["☁️ Worker base<br/>/mcp endpoint · gates · headers"]
  K --> B["📦 Build and store<br/>store build · Linux build<br/>release · pins"]
  N --> S["🛒 Store apps<br/>Mac and Windows"]
  U --> S
  B --> S
  N --> L["🐧 Free Linux apps"]
  U --> L
  B --> L
  W --> E["⚙️ Open-source engines<br/>Workers on the buyer's own Cloudflare"]
  B --> E
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef violet fill:#7C3AED,color:#fff,stroke:#6D28D9;
  class K violet;
  class N,U,W,B cobalt;
  class S amber;
  class L,E emerald;
```

| Portrait | The apps | Engine repo | Profile Picture |
|---|---|---|---|
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/assistwen-512.png" alt="Assistwen portrait" width="48"> | Assistwen | [assistwen](https://github.com/Colorado-Startups/assistwen) | [512px Web](https://coloradostartups.org/art/avatars/assistwen.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/assistwen-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/calendriel-512.png" alt="Calendriel portrait" width="48"> | Calendriel | [calendriel](https://github.com/Colorado-Startups/calendriel) | [512px Web](https://coloradostartups.org/art/avatars/calendriel.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/calendriel-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/gameia-512.png" alt="Gameia (`ga-MAY-uh`) portrait" width="48"> | Gameia (`ga-MAY-uh`) | [gameia](https://github.com/Colorado-Startups/gameia) | [512px Web](https://coloradostartups.org/art/avatars/gameia.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/gameia-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/guildalf-512.png" alt="Guildalf portrait" width="48"> | Guildalf | [guildalf](https://github.com/Colorado-Startups/guildalf) | [512px Web](https://coloradostartups.org/art/avatars/guildalf.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/guildalf-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/knowstor-512.png" alt="Knowstor portrait" width="48"> | Knowstor | [knowstor](https://github.com/Colorado-Startups/knowstor) | [512px Web](https://coloradostartups.org/art/avatars/knowstor.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/knowstor-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/leaderbeard-512.png" alt="Leaderbeard portrait" width="48"> | Leaderbeard | [leaderbeard](https://github.com/Colorado-Startups/leaderbeard) | [512px Web](https://coloradostartups.org/art/avatars/leaderbeard.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/leaderbeard-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/legallas-512.png" alt="Legallas portrait" width="48"> | Legallas | [legallas](https://github.com/Colorado-Startups/legallas) | [512px Web](https://coloradostartups.org/art/avatars/legallas.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/legallas-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/linken-512.png" alt="Linken portrait" width="48"> | Linken | [linken](https://github.com/Colorado-Startups/linken) | [512px Web](https://coloradostartups.org/art/avatars/linken.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/linken-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/perkules-512.png" alt="Perkules portrait" width="48"> | Perkules | [perkules](https://github.com/Colorado-Startups/perkules) | [512px Web](https://coloradostartups.org/art/avatars/perkules.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/perkules-1024.png) |
| <img src="https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/webseidon-512.png" alt="Webseidon portrait" width="48"> | Webseidon | [webseidon](https://github.com/Colorado-Startups/webseidon) | [512px Web](https://coloradostartups.org/art/avatars/webseidon.png) · [1024px Master](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/webseidon-1024.png) |

> **Canonical character art pipeline (Brand Decisions 141 and 150, BR-1, `v5.13.0`):** `Colorado-Startups/brand` now holds canonical custody of wide social cards, keeper stills, Rive scenes, and all `10/10` `512x512` and `1024x1024` gold-octagon avatar PNGs (`dist/avatars/`). `character-kit` (`CK-5`) keeps only the lightweight SHA-256 `avatars/manifest.json` and `@colorado-startups/character-kit/avatars` lookup helper (dropping ~19 MB of PNG binaries).

## Status

| Part | Holds | Status |
|---|---|---|
| The standard | The rules on this page | ✅ here |
| Family report | [`tools/family-report.mjs`](tools/family-report.mjs): the counts the kit is meant to move | ✅ here |
| Native shell | `crates/character-kit-core` (`106` Rust tests plus Hugging Face OAuth/ZeroGPU tests) + `crates/tauri-plugin-character-kit` (`44` commands, `22` tests plus HF token custody test) + 3-OS & iOS `sample-app` | ✅ `v1.7.0+` -> `CK-4` -> `CK-8` -> HF ZeroGPU |
| Setup UI & Registry | `packages/app/` (`ipc`, `wizard`, `approve`, `quests`, `persist`, `ai-clients`, `roster`, `disconnect`), `packages/connect/` facade (atomic `0600` JSONC/TOML/YAML writer, `AAC-9` `resolveClientConfigPath`/`detectInstalledClients`, and `AAC-10` `stdio`/`dryRun`/`parseConnectCli`/`runConnectCli` from `@colorado-startups/ai-application-connectors/connect`), `registry/` facade (`33` AI clients with schema `1.3.0` per-OS `configPaths`, locked Top `7` open / Top `7` closed featured metadata, and `15` OAuth/OIDC providers from `@colorado-startups/ai-application-connectors@^0.4.1`, `23` PRC domains, `8`-domain `oss-stack.json`, `workers-ai.{json,mjs}` re-exporting `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`) | ✅ `v1.10.2` -> `AAC-4` -> `CK-5` -> npmjs.org semver (`cloudflare-free-tier-guard@^1.0.0`, `post-quantum-encrypted-logins@^0.2.0`, `ai-application-connectors@^0.4.1`) |
| Worker & Conformance | `packages/worker/` facade over `@colorado-startups/cloudflare-free-tier-guard` (`/mcp`, `agent-card.mjs`, `server-card.mjs`, gates, headers, zero-retry `createWorkersAiClient`, `artifacts.mjs`, `alarm-scheduler.mjs` `./worker/alarm-scheduler`) and `@colorado-startups/post-quantum-encrypted-logins/federation` (`federation.mjs` PQ-6 verifier `./worker/federation`), alongside Hero Agent `auth.mjs`, `mcp-apps.mjs` adapter, and pure Web Standards `stdio-server.mjs` (`./worker/stdio`), `packages/pack/` (`teammate-pack.mjs`, shared `-app` `prepare-bundle.mjs` CLI `./pack/prepare-bundle`), `conformance/` (`mcp.mjs`, `game.mjs`, `skeleton.mjs`, `federation.mjs`, `alarm-scheduler.mjs`) | ✅ `v1.5.0` -> `CK-5` -> `CK-6` -> `CK-3` -> Zero-Cron (A2A v1.0, SEP-2127 embed/quest-hook metadata, PQ-6 `ML-DSA-65`, SEP-1865 `_meta`, strict `415` JSON gate, stdio JSON-RPC framing, SQLite DO `alarm()` scheduler) |
| Build and store | Reusable `store-build.yml` (Mac `.pkg` + Windows `x64`/`arm64` MSIX), `linux-build.yml`, `release.yml`, `bump.yml`, `sample-app.yml`, `store/templates/*`, `store/policy-check.mjs`, `tools/bump-plan.mjs` | ✅ `v1.7.0` (opt-in `network.server` policy + `LSApplicationCategoryType` check) |
| Product lock | `pin/` (`product.lock.schema.json`, `validateProductLock`, `formatProductLock`, `check.mjs`, `@colorado-startups/character-kit/pin`) | ✅ live (`11/11` consumers pass) |
| Character avatars | `avatars/` (SHA-256 `manifest.json` pointing to `Colorado-Startups/brand` `v5.13.0` + `@colorado-startups/character-kit/avatars`; `19 MB` PNGs dropped in `CK-5`/`BR-1`) | ✅ `10/10` canonical in `brand` |
| Game & Scaffold | `packages/game/` (`createGameSession`, `createStageViewerAdapter`, `createGameAudioBus`, `createTriageDeck`, `createApprovalSeal`, `createProceduralSfx`, `createBossAuditEngine`, GLB/CSP/SVG gates, `createGameMcpTools`, `character-npc.schema.json` / `validateCharacterNpc` with `CK-9` `NPC_MOVEMENT_MODES`: `greeting`, `dance`, `battle`) + `packages/scaffold/` (5 archetypes, `$0` OSS defaults, `scripts/blender-export-glb.py`, opt-in `workersAi`, `-app` Store emitter) | ✅ `v1.7.0+` -> `CK-9` (`PRs #79-#83, #100, #103, #166`; `Issue #78` closed) |
| Policy & GPU Runtimes | `policy/` (Pragmatic Open-Source `licence_classes.json`, `licence_policy.py`, `index.mjs`, Decision 30 consent templates, 15 blocked model-weight extensions) + `runtime/hf-spaces/` (primary default Gradio 5 ZeroGPU Blackwell `48 GB`/`96 GB` template, `$0` idle, private Space default, `licence_gate.py` fail-closed check, optional `mcp_server=True`) + `runtime/crusoe/` (secondary advanced `l40s-48gb.1x` dedicated-VM scripts, canonical `licence_gate.py`, disk/cost helpers, 5 locked Creative Hero Agent specs) | ✅ `v1.9.0` live on npm (HF ZeroGPU default `./hf-spaces` + hardened Crusoe secondary, `PR #153`) |

### Cloudflare Artifacts (Git-free versioned storage)

| Surface | Details | Where |
|---|---|---|
| Native control-plane client | Namespace/repo lookup, creation, `ALREADY_EXISTS` recovery, short-lived repo-scoped tokens (`60..=3600s`, `Zeroizing<String>`, never `Serialize`, redacted `Debug`), Wax Seal `ApprovalGate` helpers, and Workers Free guardrails (`1,000` ops/day with `900` safe cap, `100 MB` account / `32 MB` repo, `64 MiB` push, `32 MiB` file, `1,000` repos with `900` safe cap) | [`crates/character-kit-core/src/artifacts.rs`](crates/character-kit-core/src/artifacts.rs) |
| Bundle & deploy bindings | `ArtifactsBinding` normalization (`metadata.artifacts` and `metadata.bindings` -> upload API `{ type: "artifacts", name, namespace }`), collision checks, and `cf_deploy` Wax Seal summary support | [`crates/character-kit-core/src/bundle.rs`](crates/character-kit-core/src/bundle.rs), [`crates/tauri-plugin-character-kit/src/commands.rs`](crates/tauri-plugin-character-kit/src/commands.rs) |
| Worker binding helpers | `@colorado-startups/character-kit/worker/artifacts` facade over `@colorado-startups/cloudflare-free-tier-guard/artifacts` (atomic D1 ops reservation, numeric error codes, `Symbol.dispose` cleanup, dropped `create()` initial token, zero module-scope caching) | [`packages/worker/artifacts.mjs`](packages/worker/artifacts.mjs) |
| Scaffold opt-in | `artifacts: { enabled, binding, namespace }` blueprint field emitting Wrangler `artifacts` config and `ARTIFACTS_CONFIG` only when enabled | [`packages/scaffold/schema.mjs`](packages/scaffold/schema.mjs), [`packages/scaffold/templates.mjs`](packages/scaffold/templates.mjs) |

### Multi-Worker Room Deploy & PQ Secret Minting (`CK-8`)

| Surface | Details | Where |
|---|---|---|
| KV, zone, domain & route primitives | `ensure_kv_namespace()` (`400`/`409` + `10014` race recovery), `find_zone_for_hostname()`, `attach_custom_domain()`, `ensure_worker_route()`, `script_secret_names()`, and `check_free_plan_limits_multi()` | [`crates/character-kit-core/src/cloudflare.rs`](crates/character-kit-core/src/cloudflare.rs) |
| KV binding normalization | `KvBinding`, `UploadBindings`, and `Bundle::form_with()` placeholder filling with conflict and collision checks | [`crates/character-kit-core/src/bundle.rs`](crates/character-kit-core/src/bundle.rs) |
| Room orchestration & native PQ minting | `RoomDeployPlan`, `preflight_room_deploy()`, `execute_room_deploy_approved()`, `deploy_room_with_approval()`, and native `Zeroizing` `RoomSecretBundle` (`PQ_SIGNING_SEED_V2`, `PQ_KEM_PRIVATE_SEED_V1`, `PASSWORD_PEPPER`, `PQ_VERIFY_KEYS_V2` never logged or returned to WebView) with stale-approval pre-mutation revalidation | [`crates/character-kit-core/src/room_deploy.rs`](crates/character-kit-core/src/room_deploy.rs) |
| Tauri command & optional `pq-auth` seam | `cf_deploy_room` (`38` commands total), `PluginState.room_deploy_lock`, optional `pq-auth` Cargo feature (`default = ["pq-auth"]`, stubbed under `--no-default-features`), and `pqAuthSeam` native runtime wiring | [`crates/tauri-plugin-character-kit/src/commands.rs`](crates/tauri-plugin-character-kit/src/commands.rs), [`crates/tauri-plugin-character-kit/src/state.rs`](crates/tauri-plugin-character-kit/src/state.rs), [`packages/app/ipc.mjs`](packages/app/ipc.mjs), [`packages/app/index.d.ts`](packages/app/index.d.ts) |

### Shared SQLite Durable Object Alarm Scheduler (Zero-Cron Standard)

Eliminates the Cloudflare Workers Free `5` Cron Triggers/account ceiling (`5/5` used across the Hero Agent fleet per `tools/family-report.mjs`) by multiplexing recurring and one-shot jobs inside a single SQLite-backed Durable Object using `alarm()` (`0` Cron Triggers consumed).

```mermaid
flowchart LR
  S["scheduleJob()"] --> G["CFG-7 canScheduleAlarm()<br/>60s min · 15-min ceiling"]
  G -->|"429 rejected"| R["Zero SQL writes"]
  G -->|"allowed"| DB["SQLite do_alarm_jobs"]
  DB --> A["Single setAlarm(MIN next_run_at_ms)"]
  A --> H["alarm() -> handleAlarm()"]
  H --> B["CFG-7 budget gate<br/>SQL or D1 spend_counters"]
  B -->|"429 deferred"| D["setAlarm(retryAfter)"]
  B -->|"allowed"| I["Claim + do_alarm_idempotency"]
  I -->|"ok"| N["Reschedule on complete<br/>(completedAt + interval)"]
  I -->|"error"| E["Exponential backoff or dead_letter"]
  N --> Z["Empty schedule -> deleteAlarm()"]
  E --> Z
```

| Surface | Details | Where |
|---|---|---|
| Scheduler primitive | `createDoAlarmScheduler` (facade over `@colorado-startups/cloudflare-free-tier-guard/durable-objects`, pure Web Standards: zero `node:*`, zero `structuredClone`): SQLite `do_alarm_jobs` + `do_alarm_idempotency` tables, single-alarm `MIN(next_run_at_ms)` multiplexing, idempotency keys, in-flight lease dedup (`alarmInfo.isRetry` reclaim), exponential backoff (`dead_letter` or `reschedule`), and reschedule-on-complete semantics | [`packages/worker/alarm-scheduler.mjs`](packages/worker/alarm-scheduler.mjs) (`@colorado-startups/character-kit/worker/alarm-scheduler`) |
| Free-tier guardrails | Cloudflare Workers Free SQLite Durable Objects (`100,000` req/day, `13,000` GB-s/day, `5` GB storage, `100` DO classes/account, `60s` min alarm interval, `15`-min max wall time; verified 2026-12-26 in CFG-7 `v1.0.0`). Default `perObjectStorageBytesCap: 45_000_000` (`45 MB x 100 = 4.5 GB` safe cap) | `@colorado-startups/cloudflare-free-tier-guard/durable-objects` |
| Conformance suite | `runAlarmSchedulerConformance` + `node:sqlite` `createSqliteDoStorageHarness` (nested `SAVEPOINT` `transactionSync`, zero-cron JSONC/TOML Wrangler config check) | [`conformance/alarm-scheduler.mjs`](conformance/alarm-scheduler.mjs) (`@colorado-startups/character-kit/conformance`) |

#### Migrating from `triggers.crons` to `new_sqlite_classes` + `alarm()`

| Step | Action | Verification |
|---|---|---|
| 1 | Remove cron expressions from `triggers.crons` (set `[]` or omit `triggers`) in `wrangler.jsonc` / `wrangler.toml` | `0` cron entries remain |
| 2 | Add `durable_objects.bindings` and `migrations[].new_sqlite_classes` for your scheduler class | `runAlarmSchedulerConformance({ wranglerConfig })` passes |
| 3 | Construct `createDoAlarmScheduler(ctx.storage, { budget: { mode: 'sql' } })` in the DO `constructor` (inside `ctx.blockConcurrencyWhile(() => scheduler.init())`) | Tables `do_alarm_jobs`, `do_alarm_idempotency`, and `spend_counters` initialized |
| 4 | Register recurring intervals with `scheduler.scheduleJob({ jobId, intervalMs })` (`>= 60_000` ms) and delegate `async alarm(alarmInfo)` to `scheduler.handleAlarm(handlers, alarmInfo)` | `node tools/family-report.mjs --root <dir>` reports `SQLite DO alarm()` active and `0` crons |

```jsonc
{
  "compatibility_date": "2026-12-29",
  "durable_objects": {
    "bindings": [{ "name": "SCHEDULER", "class_name": "HeroAlarmScheduler" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["HeroAlarmScheduler"] }],
  "triggers": { "crons": [] }
}
```

```js
import { DurableObject } from 'cloudflare:workers';
import { createDoAlarmScheduler } from '@colorado-startups/character-kit/worker/alarm-scheduler';

export class HeroAlarmScheduler extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.scheduler = createDoAlarmScheduler(ctx.storage, {
      budget: { mode: 'sql', perObjectStorageBytesCap: 45_000_000 },
    });
    ctx.blockConcurrencyWhile(async () => {
      this.scheduler.init();
    });
  }

  async ensureSchedules() {
    await this.scheduler.scheduleJob({ jobId: 'sync-hourly', intervalMs: 3_600_000 });
    await this.scheduler.scheduleJob({ jobId: 'digest-daily', intervalMs: 86_400_000 });
  }

  async alarm(alarmInfo) {
    await this.scheduler.handleAlarm({
      'sync-hourly': async () => { /* idempotent work */ },
      'digest-daily': async () => { /* idempotent work */ },
    }, alarmInfo);
  }
}
```

### Tier 0 Local-First MCP & Portable SQLite Seam (`v1.8.1`)

Enables zero-cloud-account desktop MCP sessions across Hermes and local AI hosts using the same SQL migrations as Cloudflare Durable Objects (`@colorado-startups/character-kit@1.8.1`, `PR #141` / `3d09c94`, `PR #145` / `456b632`).

| Surface | Details | Where |
|---|---|---|
| Portable SQLite seam | Pure Web Standards `nodeSql`, `durableSql`, `createPortableSql`, and multi-statement `runSqlMigrations` (zero `node:*`, zero `structuredClone`) | [`packages/worker/sqlite.mjs`](packages/worker/sqlite.mjs) (`@colorado-startups/character-kit/worker/sqlite`) |
| Local MCP runner | Node `>=26` strict `127.0.0.1` loopback/stdio MCP runner with `0600` DB, `0700` dir, `O_NOFOLLOW`, `-wal`/`-shm` symlink checks, DNS-rebinding `Host`/`Origin` blocks, bounded bodies, idempotent shutdown, `SIGTERM` stdin pause, and restart persistence | [`packages/worker/local-mcp.mjs`](packages/worker/local-mcp.mjs) (`@colorado-startups/character-kit/worker/local-mcp`) |
| Local config writer | Atomic `0600` writers across JSON/JSONC, TOML, and YAML omitting `auth: oauth` (supports `geminiHttpUrl`, `clineStreamableHttp`, Goose `args: []`, Vibe `mcp_servers = []`, Codex inline/dotted `[mcp_servers]`, quoted YAML keys, and `...` doc-end marker) | [`packages/connect/local.mjs`](packages/connect/local.mjs) (`@colorado-startups/character-kit/connect/local`) |
| Setup tier catalog | Ordered Tier 0 (`Local, 0 accounts`) -> Tier 1 (`Cloudflare, 1 login`) -> Tier 2 (`HF ZeroGPU, Creative only`) metadata and upgrade guidance | [`packages/app/tiers.mjs`](packages/app/tiers.mjs) |

### What `v1.7.0` adds

| Area | Highlight | Where |
|---|---|---|
| Localized Store price hydration | `hydrate_catalog_prices` and async `iap_catalog` hydrate StoreKit 2 `Product.displayPrice` and WinRT `Price.FormattedPrice` without leaking hardcoded USD fallbacks | [`crates/character-kit-core/src/entitlements.rs`](crates/character-kit-core/src/entitlements.rs), [`crates/tauri-plugin-character-kit/src/store_backend.rs`](crates/tauri-plugin-character-kit/src/store_backend.rs) |
| StoreKit 2 `Transaction.updates` | Swift `static let` singleton observer starts at plugin setup and finishes verified Ask-to-Buy and interrupted transactions on macOS 12.0+ | [`crates/tauri-plugin-character-kit/swift/StoreKitBridge.swift`](crates/tauri-plugin-character-kit/swift/StoreKitBridge.swift) |
| Opt-in `network.server` & `Info.plist` gate | `store/policy-check.mjs` requires `com.apple.security.network.server` only when loopback OAuth permissions or `--require-network-server` are present; `store-build.yml` verifies `LSApplicationCategoryType` in built `.app/Contents/Info.plist` | [`store/policy-check.mjs`](store/policy-check.mjs), [`.github/workflows/store-build.yml`](.github/workflows/store-build.yml) |

### What `v1.6.0` adds

| Area | Highlight | Where |
|---|---|---|
| Native StoreKit 2 & WinRT `StoreContext` | Added optional `storekit2` (macOS Swift bridge) and `winrt-store` (Windows `StoreContext` with UI-thread `run_on_main_thread` + `op.when` checkout and SKU Store ID normalization) backends, `init_with_backend`, and async `spawn_blocking` IAP commands | [`crates/tauri-plugin-character-kit/`](crates/tauri-plugin-character-kit/) |

### What `v1.5.0` adds

| Area | Highlight | Where |
|---|---|---|
| OSS Host Registry & Writers | Re-exported from `@colorado-startups/ai-application-connectors@^0.4.1` (`33` non-PRC hosts led by **Hermes (MIT)** with schema `1.3.0` per-OS `configPaths`, locked Top `7` open / Top `7` closed metadata with `codex` at closed slot `7`, `continueYaml` and `librechat` `mcpServersHttp` recipes, `15` OAuth/OIDC providers, `AAC-9`/`AAC-10` path resolution, symlink-safe detection, `stdio`/`dryRun` writers, and CLI helpers re-exported in `PR #156`, `type: "http"` for remote `claude-code`/`jan` and `kilo.jsonc` default with `kilo.json` fallback in `v0.3.2`, nested `openclaw` `mcp.servers`, `anythingllm` `type: streamable`, indent-aware YAML writers, and `23` PRC domains) | [`registry/index.mjs`](registry/index.mjs), [`packages/connect/index.mjs`](packages/connect/index.mjs) |
| A2A v1.0, MCP Apps & Teammate Pack | Added A2A v1.0 `/.well-known/agent-card.json`, SEP-1865 `_meta.ui.resourceUri` + `ui://` resource serving, and portable `teammate-pack.mjs` ZIPs | [`packages/worker/`](packages/worker/), [`packages/pack/teammate-pack.mjs`](packages/pack/teammate-pack.mjs) |
| Roster, IAP & Keychain Inference | Added `roster.mjs`, `entitlements.rs` (`AlwaysUnlocked`, `StoreKit2`, `WinRtStore`, `SampleOnly`), `bundle_key` routing, and 30th command `character_desk_chat` (`desk_http` no-redirect client, Apple `5.1.2(i)` consent) | [`crates/character-kit-core/`](crates/character-kit-core/), [`packages/app/`](packages/app/) |

### What `v1.4.0` adds

| Area | Highlight | Where |
|---|---|---|
| macOS WebKit fix | Removed top-level `structuredClone` crash on macOS WebKit `< 15.4` (`Issue #78`) | [`registry/index.mjs`](registry/index.mjs) |
| SoulCraft + Blender 3D pipeline | Extended `v1.3.0` Blender/glTF base (`blender-3d`, `blender-rigify`, `gltf-transform`, `meshoptimizer`, `ktx2-basis`) with `blender-mcp`, `comfyui-flux2-klein-4b`, capped `ltx-2.5` / `fish-audio-drama-3` / `stable-audio-open`, opt-in `briaFibo2` (`<$2M` cap, `2,000` free calls/mo with card, `$0.04`/call overage, `enabledByDefault: false`), and headless `scripts/blender-export-glb.py` (`export_draco_mesh_compression_enable=False`) | [`registry/oss-stack.json`](registry/oss-stack.json), [`packages/scaffold/`](packages/scaffold/) |
| Cardless `$0` Workers AI | `10,000` free Neurons/day (`00:00` UTC reset) with `9` free-tier models, Rust `bundle.rs`/`commands.rs` binding digest (`PR #79`), zero-retry `createWorkersAiClient` (`PR #82`), and opt-in auth-gated `workersAi` scaffold with strict comment-free JSON `wrangler.jsonc` (`PR #83`) | [`registry/workers-ai.json`](registry/workers-ai.json), [`packages/worker/ai.mjs`](packages/worker/ai.mjs) |
| 3-Layer Game Stage & Arena | Added `createStageViewerAdapter` (click-to-load Three.js/WebGL `.glb` + Canvas 2D fallback + `theme` option in `PR #81`), `createGameAudioBus` (Web Audio SFX + same-origin clips), `createTriageDeck`, `createApprovalSeal` (Wax Seal Approval Gate), `#themeToggle` Light/Dark stage UI control (`PR #83`), and strict CSP (`img-src 'self' data: blob:; media-src 'self';`, `DEFAULT_STAGE_CSP`) (`PR #81`, `PR #83`) | [`packages/game/`](packages/game/), [`packages/scaffold/`](packages/scaffold/), [`conformance/game.mjs`](conformance/game.mjs) |
| PRC policy | `23` PRC API/cloud domains permanently blocked (`PRC_BLOCKED_DOMAINS`, zero data egress); PRC open-weight models held off and deferred by owner policy | [`registry/index.mjs`](registry/index.mjs), [`registry/workers-ai.json`](registry/workers-ai.json) |

## What enters the kit

| Rule | Detail |
|---|---|
| Two or more apps need it | A part only one app has stays in that app |
| Plumbing, never the look | The kit ships logic and unstyled parts. Each app keeps its game, art, wording and store identity |
| No app's own values | Client IDs, bundle IDs and account ids live in each app's config, never here |

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ THE GAME            stays in the app                                    │
│ quest text · art · scenes · sound · product flows · store listing       │
├─────────────────────────────────────────────────────────────────────────┤
│ APP CONFIG          stays in the app, one small file                    │
│ name · bundle ID · sign-in client IDs · allowed AI clients · bindings   │
├─────────────────────────────────────────────────────────────────────────┤
│ CHARACTER-KIT       shared, pinned to one version tag                   │
│ setup UI · native shell · Worker base · build and store                 │
└─────────────────────────────────────────────────────────────────────────┘
```

## The standard

### First run

Apps default to a single-login Cloudflare onboarding flow (`requiresGithub: false`, 4 core steps). GitHub remains available as an optional Step 2 when an app sets `requiresGithub: true` or the buyer opts in (`githubOptIn: true`).

```mermaid
stateDiagram-v2
  direction LR
  state "App opens on its own themed screen" as Open
  state "Sample mode, no accounts" as Demo
  state "1 Connect AI" as AI
  state "Optional: GitHub" as GH
  state "2 Cloudflare" as CF
  state "3 Pairing check" as Pair
  state "4 Play" as Play
  [*] --> Open
  Open --> AI: start setup
  Open --> Demo: try it first
  Demo --> AI
  AI --> CF: AI clients chosen (default)
  AI --> GH: requiresGithub or opt-in
  GH --> CF: repo created and seeded
  CF --> Pair: Worker deployed
  Pair --> Play: first real call from the AI arrives
  Play --> [*]
```

| Step | The person does | The step completes when |
|---|---|---|
| 1 Connect AI | Picks the AI apps they use | The choice is saved |
| Optional: GitHub | Signs in with a short code (only when `requiresGithub: true` or buyer opts in) | Their private repo exists and is seeded |
| 2 Cloudflare | Signs in with PKCE and approves the deploy | The Worker answers its health route |
| 3 Pairing check | Adds the link to each AI app | The Worker sees the first call from that AI app |
| 4 Play | Plays | Each quest completes on a real result |

A step never completes on a click alone. Sample mode shows the app working with no accounts.

### Where the sign-in tokens go

```mermaid
sequenceDiagram
  autonumber
  participant U as 👤 Person
  participant W as 🎮 Web layer (the game)
  participant R as 🦀 Kit native shell
  participant K as 🔑 OS keychain
  participant B as 🌐 Browser
  participant CF as ☁️ Cloudflare
  U->>W: Clicks Sign in to Cloudflare
  W->>R: cf_connect
  R->>B: Opens the sign-in page with PKCE S256
  B->>CF: Person signs in and consents
  CF-->>R: Code returns to 127.0.0.1
  R->>CF: Exchanges the code for a token
  R->>K: Stores the token
  R-->>W: Connected, with account names only
  Note over W,R: The token never crosses this line
  W->>R: cf_deploy
  R->>R: Checks the bundle hash and the account limits
  R->>U: Approval window shows what will run
  U->>R: Approves
  R->>CF: Uploads the Worker
  R-->>W: Worker address
```

| Rule | Detail |
|---|---|
| Cloudflare and GitHub tokens | Stay in the native shell and the OS keychain. The web layer never reads them |
| Sign-in return | A listener on `127.0.0.1`, any port, with PKCE S256. GitHub uses the device code (optional) |
| Worker code | Only the bundle shipped inside the app is deployed, after its hash matches its manifest |
| Other providers | Go through one hardened web bridge with a host list fixed at build time |

#### Cloudflare OAuth scopes

Verified against Cloudflare's live `GET /client/v4/oauth/scopes` endpoint on `2026-12-29` (`414` scopes). Self-managed public PKCE clients mark optional scopes in `optional_scopes` at client registration (GA `2026-08-20`); buyers can decline optional scopes under **Edit Permissions** on the consent screen, and `oauth::Token::granted_scopes()` records the granted subset returned by the token endpoint.

| Scope ID | Category | Default | What it allows |
|---|---|---|---|
| `account-settings.read` | `account_and_billing` | Required | Read account IDs and settings for deploy target selection |
| `workers-scripts.admin` | `developer_platform` | Required | Create, deploy, inspect, and remove Workers scripts and secrets |
| `d1.read` | `developer_platform` | Optional | List D1 databases and query schema or metadata |
| `d1.write` | `developer_platform` | Optional | Create D1 databases and apply bundled migrations |
| `artifacts.read` | `other` | Optional | Read Cloudflare Artifacts repositories |
| `artifacts.write` | `other` | Optional | Create and write Cloudflare Artifacts repositories |

`workers-scripts.read` and `workers-scripts.write` are also exported in `character_kit_core::oauth::cloudflare_scopes` for callers that need narrower Worker permissions. Use `Provider::cloudflare_minimal(client_id, include_d1, include_artifacts)` to omit unused optional scopes.

### The approval gate

```mermaid
flowchart LR
  A["🎮 Web layer asks to<br/>deploy · delete · set secrets<br/>create a repo"] --> B["🦀 Native shell builds the payload<br/>bundle hash · account · script name<br/>bindings · secret names"]
  B --> C["🔏 SHA-256 digest<br/>of the payload"]
  C --> D["🪟 Approval window<br/>own label and permissions<br/>arm delay · Cancel focused"]
  D -->|"Approve, same digest"| E["🔁 Re-check token<br/>and payload"]
  D -->|"Cancel · Escape · timeout"| X["⛔ Nothing runs"]
  E --> F["✅ Action runs"]
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef violet fill:#7C3AED,color:#fff,stroke:#6D28D9;
  class A amber;
  class B,C,E cobalt;
  class D violet;
  class F emerald;
```

### One command set

Every app calls the same native commands.

| Group | Commands |
|---|---|
| Secrets | `secret_has` · `secret_set` · `secret_delete` · `secret_clear_all` · `secret_get` (a small readable subset only) |
| Approval | `approve_ready` returns the payload and its digest · `approve_answer` takes the answer and the digest |
| Cloudflare | `cf_connect` · `cf_disconnect` · `cf_accounts` · `cf_deploy` · `cf_deploy_room` · `cf_set_secrets` · `cf_remove` |
| GitHub | `gh_device_start` · `gh_device_poll` · `gh_disconnect` · `gh_orgs` · `gh_create_repo` |
| Hugging Face | `hf_connect` · `hf_disconnect` · `hf_whoami` · `hf_check_gated_models` · `hf_create_space` · `hf_upload_space` (PKCE S256, 30-day & PRO eligibility, redirects disabled, Wax Seal approval) |
| Other sign-ins | `oauth_loopback_start` · `oauth_loopback_wait` |
| Web and files | `http_request` (fixed host list) · `fetch_public_https` · `save_download` |
| Progress | `state_load` · `state_save` |
| Entitlements | `iap_catalog` · `iap_entitlements` · `iap_purchase` · `iap_restore` |
| Direct Desk | `character_desk_chat` (requires explicit `5.1.2(i)` consent for cloud BYOK; loopback Ollama at `127.0.0.1`) |
| Post-Quantum Auth & Passkeys | `pq_auth_start_login` · `pq_auth_session_status` · `pq_auth_logout` · `pq_auth_fetch_authenticated` · `pq_passkey_available` · `pq_passkey_register` · `pq_passkey_authenticate` (`pq-auth-native` / `pq-auth-tauri` `v0.2.0` behind optional `pq-auth` Cargo feature, `default = ["pq-auth"]`, stubbed under `--no-default-features`; `cf_deploy_room` `pqAuthSeam` native wiring; desktop loopback PKCE; iOS `ASWebAuthenticationSession` & `ASAuthorizationController` + Protected Data Store) |

### One AI-client list

| Rule | Detail |
|---|---|
| One data file | It feeds the picker, the paste link, the one-click link, the CLI line, the config-file writer and the app package |
| One id per client | Old ids stay as aliases |
| Each entry is dated | It carries the vendor doc address and the date it was checked |
| Each app picks its subset | The kit emits a filtered copy per app at build time |
| Store builds | Connect by paste, link, CLI line or save panel. They never write another app's files |
| Linux builds and helpers | May also write a config file, with a backup and an uninstall |

## How one update reaches every app

```mermaid
flowchart LR
  F["🔧 Fix merged<br/>in the kit"] --> T["🧪 Kit tests"]
  T --> R["🏷️ New version tag"]
  R --> C["🐤 Canary app gets<br/>one update PR"]
  C -->|"tests pass"| O["📬 The other repos get<br/>the same PR"]
  O --> M["✅ Merged when<br/>tests pass"]
  M --> S["🛒 People get it with<br/>the next release"]
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef violet fill:#7C3AED,color:#fff,stroke:#6D28D9;
  class F,R violet;
  class T,C cobalt;
  class O,M emerald;
  class S amber;
```

## Family report

The report reads a folder of clones at `origin/main` and prints the counts the kit is meant to move. It reads committed state only, so an uncommitted change does not count.

```bash
node tools/family-report.mjs --root <folder that holds the clones>
```

| Flag | Meaning | Default |
|---|---|---|
| `--root DIR` | The folder that holds one clone per repo | required |
| `--ref REF` | The ref to read in each clone | `origin/main` |
| `--suffix TEXT` | A store app's repo name is its engine's name plus this | `["-app", "-pro"]` (`-app` first, legacy `-pro` fallback) |
| `--json` | Print the numbers and their detail as JSON | off |

| Measure | How it is counted |
|---|---|
| Store app | A repo that holds `app/src-tauri/tauri.conf.json` |
| Engine | The repo a store app's name points at, minus the suffix |
| Own sign-in listener | A store app whose non-test native code binds a `TcpListener` |
| Own AI-client list | A source file (excluding `quality/*`, `quality-speed/*`, and generated bundles inlining `@colorado-startups/character-kit` registry data) that names 8 or more of 14 known AI clients |
| Native commands | Functions under a `#[tauri::command]` attribute |
| Permission list | A `build.rs` that sets an app manifest's commands |
| Worker source from the web layer | A native command parameter named `worker_js` or `worker_js_override` |
| Classic GitHub scopes | Native code that asks for `public_repo` |
| MCP version sets | The set of known protocol version strings in each engine's source (excluding `quality/` and `quality-speed/`), unioned with `DUAL_SPEC_PROTOCOL_VERSIONS` (5 versions) or `LATEST_PROTOCOL_VERSION` when explicitly imported from `/worker`, and falling back when importing `/worker` with no literal versions to `DUAL_SPEC_PROTOCOL_VERSIONS` (5 versions) or `SUPPORTED_PROTOCOL_VERSIONS` (4 versions) |
| Metadata with no sign-in | An engine that names `oauth-protected-resource` and holds no path literal for its own `/authorize` route |
| Free Linux shell | An engine that holds a `tauri.conf.json` |
| Shared CI | A workflow that calls `ci-standard.yml` at a full commit |
| Cron triggers | Strings in `crons` lists per unique Worker across root and `env` blocks, ignoring comments |
| SQLite DO `alarm()` | Engines declaring `new_sqlite_classes` in a Wrangler config and calling `.setAlarm(` or defining a Durable Object `alarm()` method in non-test, non-`.d.ts` source |
| On the kit | A `Cargo.toml` or `package.json` that names `character-kit` |
| Store apps on `/app` | Store apps importing `@colorado-startups/character-kit/app` |
| Engines on `/worker` | Engines importing `@colorado-startups/character-kit/worker` |
| Engines on `/pack` | Engines importing `@colorado-startups/character-kit/pack` |

## Contributing

| Need | Where |
|---|---|
| Change something | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Rules for coding agents | [AGENTS.md](AGENTS.md) |
| Report a security problem | [SECURITY.md](SECURITY.md) |
| Ask or propose | [SUPPORT.md](SUPPORT.md) |

Licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE).
