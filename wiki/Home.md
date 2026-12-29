# Character Kit Wiki

Shared base of the Colorado Startups Hero Agent apps (`Apache-2.0`). Each app delivers one business function as a game while sharing setup plumbing, native security, Worker `/mcp`, shared game mechanics, app scaffolding, and release automation.

```mermaid
flowchart TB
  K["character-kit (Apache-2.0 · v1.7.0)"]
  K --> N["Native Shell (Rust core + Tauri plugin + desk + env.AI)"]
  K --> U["Setup UI (TS modules + 23 AI clients Hermes #1 + 15 OAuth/OIDC + 23 PRC domains)"]
  K --> G["Game, Stage, Scaffold & OSS Stack (/game + /scaffold + /conformance + 10/10 Avatars)"]
  K --> W["Worker Base (/mcp + A2A v1.0 + SEP-1865 + Workers AI env.AI)"]
  K --> B["Build & Store (Mac + Win x64/arm64 MSIX, linux-build, pins)"]
  N --> S["Private Store Apps (Mac & Windows)"]
  U --> S
  G --> S
  B --> S
  N --> L["Free Linux OSS Apps"]
  U --> L
  G --> L
  B --> L
  W --> E["Public Engines + Gameia Forge"]
  G --> E
  B --> E
  classDef violet fill:#7C3AED,color:#fff,stroke:#6D28D9;
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  class K violet;
  class N,U,G,W,B cobalt;
  class S amber;
  class L,E emerald;
```

## Execution Priority & Live Progress

| Order | Item | Status | Evidence |
|---:|---|---|---|
| `#0`-`#2` | Phases 0-1a & Wiki Sync: `character-kit-core` (`10` modules), Spikes `#4`-`#5`, Decisions `Q1`-`Q5`, Bug `#8` | ✅ Done | PRs `#6`, `#7`, `#9`, `#10`, `#13`, `#14`, `#16`-`#18`, `#26`, `#43`; MSIX `200`; MCP `1.29-2.14 ms`; `.github/workflows/wiki.yml` synced |
| `#3`-`#6` | Phases 1b-3: `tauri-plugin-character-kit` (`25` cmds), 3-OS `sample-app`, Store/Linux CI, Spike `#3`, Setup UI, Worker `/mcp` & Pack | ✅ Done | PRs `#20`-`#21`, `#23`-`#25`, `#27`-`#31`, `#37`; `/mcp` + SEP-2127 cards, `--openai-zip`, `registry/ai-clients.json`, MCP `<= 10 ms` CPU, npm OIDC (`NPM_OIDC_ENABLED=true`, `Q5`) |
| `#7`-`#8` | Phases 4-5: `9/9` Store Apps, `9/9` Free Linux OSS Shells & `pin/` Schema | ✅ Done | `9/9` CF PKCE `Public` + `Verified`, `4/4` GH Apps (`Q4`); [`legallas#235`](https://github.com/Colorado-Startups/legallas/pull/235), [`assistwen#59`](https://github.com/Colorado-Startups/assistwen/pull/59), [`linken#282`](https://github.com/Colorado-Startups/linken/pull/282); [PR #39](https://github.com/Colorado-Startups/character-kit/pull/39) `11/11` `product.lock` pass; `0/9` bare metadata; `36` CI callers at `0719662` |
| `#9`-`#10` | **Tracks 6A-6C, 6F & Wave D**: `18/18` on Kit, `0/9` Custom Listeners, `9/9` Avatars, `v1.1.5` OIDC | ✅ Done | `v1.1.4` (`4ba5c35`), `v1.1.5` OIDC (`49484350527`), `51 -> 16` client-list hits, `7/9 -> 0/9` listeners (`11074 -> 10765` Rust LOC), [`webseidon#47`](https://github.com/Colorado-Startups/webseidon/pull/47), `0` legacy OAuth Apps |
| `#11`-`#14` | **Waves E-H (`v1.1.6`-`v1.1.8`)**: `9/9` Plugin, `/app`, `/worker` & `/pack`, `gh_store_lock`, `1` MCP Version Set | ✅ Done | `49 GiB` freed ([`perkules#25`](https://github.com/Colorado-Startups/perkules/pull/25), [`guildalf#47`](https://github.com/Colorado-Startups/guildalf/pull/47)); `v1.1.6` [PR #47](https://github.com/Colorado-Startups/character-kit/pull/47) (`49494813747`); [PR #52](https://github.com/Colorado-Startups/character-kit/pull/52) (`v1.1.7`); [PR #54](https://github.com/Colorado-Startups/character-kit/pull/54) (`v1.1.8`, issues `#49`, `#53` closed); `0/9` direct `keyring`, `104 -> 64` commands, `10545 -> 9374` Rust LOC, `9/9` `/app`/`/worker`/`/pack`, [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64) (`6 -> 5` crons, `4 -> 1` MCP version set) |
| `#15` | **Release `v1.2.0`**: Shared `/game`, `/scaffold`, & `10/10` Gameia (`ga-MAY-uh`) Avatar | ✅ Done | [`character-kit#59`](https://github.com/Colorado-Startups/character-kit/pull/59) (`/game`), [`character-kit#60`](https://github.com/Colorado-Startups/character-kit/pull/60) (`/scaffold` 5 archetypes), [`PR #61`](https://github.com/Colorado-Startups/character-kit/pull/61) (`10/10` avatars in `avatars/manifest.json`) |
| `#16` | **Release `v1.3.0`**: `-app` Naming, `8`-Domain OSS Stack, `23` PRC Domains, Game Session/SFX/Conformance, Win ARM64 MSIX & Offline E2E | ✅ Done | `PRs #63, #69-#76`, `Issues #65-#68` closed; `85/85` Node + `87` Rust tests + 3-OS `sample-app` green; `registry/oss-stack.json`, `conformance/game.mjs`, `store-build.yml` `arm64` MSIX |
| `#17` | **Release `v1.4.0`**: WebKit Fix `#78`, Blender + SoulCraft Pipeline, Cardless `$0` Workers AI (`env.AI`), 3-Layer Stage & Arena Engine | ✅ Done | `PRs #79-#83`, `Issue #78` closed; `99/99` Node tests + `91` Rust tests (`81` core + `10` plugin) green; `registry/workers-ai.{json,mjs}`, `packages/worker/ai.mjs`, `packages/game/` (`createStageViewerAdapter`, `createGameAudioBus`, `createTriageDeck`, `createApprovalSeal`), `scripts/blender-export-glb.py`, `briaFibo2` opt-in |
| `#18` | **Release `v1.5.0`**: Hermes-First `19`-Host Registry, A2A v1.0, SEP-1865 MCP Apps, Entitlements & Direct Desk IPC | ✅ Done | `PRs #86-#88`, `release.yml` OIDC npm `1.5.0` passed; `103/103` Node tests + `98` Rust tests (`85` core + `13` plugin) green; `30` commands (`character_desk_chat`, `desk_http`, `iap_*`), `packages/app/roster.mjs`, `packages/pack/teammate-pack.mjs`, `packages/worker/{agent-card,mcp-apps}.mjs` |
| `#19` | **Release `v1.6.0`**: Native macOS StoreKit 2 (`storekit2`) & Windows WinRT `StoreContext` (`winrt-store`) `EntitlementBackend` | ✅ Done | `PRs #92-#93`, `Issue #91` closed, `release.yml` OIDC npm `1.6.0` ([run `50383807314`](https://github.com/Colorado-Startups/character-kit/actions/runs/50383807314)) passed; `103/103` Node tests + `100` Rust tests (`85` core + `15` plugin) green; `swift/StoreKitBridge.swift`, `WinRtStoreBackend`, `init_with_backend`, async `spawn_blocking` IAP commands |
| `#20` | **Release `v1.7.0`**: Localized Store Prices, `Transaction.updates` Observer, Opt-In `network.server` & `LSApplicationCategoryType` Gate | ✅ Done | [`PR #100`](https://github.com/Colorado-Startups/character-kit/pull/100) (`9e62ff1`), `Issue #96` closed, Board `#43` `PVTI_lADOE8y6T84BvpRVzhTExCU` Done, `release.yml` OIDC `1.7.0` ([run `50542208711`](https://github.com/Colorado-Startups/character-kit/actions/runs/50542208711)) passed; `104/104` Node tests + `102` Rust tests (`86` core + `16` plugin) green; post-`v1.7.0` maintenance on `main`: `PR #97` (`actions/setup-node v7.2.0`), [`PR #102`](https://github.com/Colorado-Startups/character-kit/pull/102) (`windows`/`windows-collections 0.101.0` + `HSTRING::to_string_lossy()`, superseding `#98`), [`PR #103`](https://github.com/Colorado-Startups/character-kit/pull/103) (scaffold `setup-node v7.2.0`) |
| `#23` | **Decisions 36 & 37**: Shared Licence Policy & Crusoe Runtime | ✅ Done | [`PR #114`](https://github.com/Colorado-Startups/character-kit/pull/114) (`0ac09f3`): migrated `policy/` (`licence_classes.json`, `licence_policy.py`, `index.mjs`, Decision 30 consent templates, 15 blocked model-weight extensions) and `runtime/crusoe/` (`l40s-48gb.1x` scripts, `licence_gate.py`, 5 Creative Hero Agent specs) |
| `#24` | **`AAC-4` / `CK-1`**: `@colorado-startups/ai-application-connectors` Facade | ✅ Done | [`PR #116`](https://github.com/Colorado-Startups/character-kit/pull/116) (`3344bf2`), Board `#56` `PVTI_lADOE8y6T84BxD8czhU6hnI` & Board `#43` `CK-1` Done; re-exports `./registry` (`20` AI clients, `15` OAuth/OIDC providers), `./connect`, and `./pack`; deletes 5 duplicate files; adds parity-tested Rust `registry_data.rs`; `117/117` Node tests green |
| `#25` | **`CK-2`**: Declarative Site Quest Schema & `ML-DSA-65` Evidence Engine | ✅ Done | [`PR #118`](https://github.com/Colorado-Startups/character-kit/pull/118) (`c980dfe`), Board `#43` `PVTI_lADOE8y6T84BvpRVzhU54D8` Done; adds `packages/game/site-quests.schema.json` (`colorado-startups.site-quests/v1`), pure Web Standards `site-quests.mjs` (catalog validator, SHA-256 email-bound guest `localStorage` sync store, `ML-DSA-65` `v2` cross-character evidence verifier), `site-quests.d.ts`, subpath exports (`./game/site-quests`, `./game/site-quests.schema.json`), and `site-quests.test.mjs` (`19/19` game tests green) |
| `#26` | **Issue `#115`**: Free-Tier `5/5` Cron Saturation Guard & SQLite DO `alarm()` Tracking | ✅ Done | [`PR #120`](https://github.com/Colorado-Startups/character-kit/pull/120) (`beeb77e`), `Issue #115` closed; `Api::check_free_plan_limits` warns at `5/5` and blocks `> 5` recommending SQLite Durable Object `alarm()` migration, `tools/family-report.mjs` tracks SQLite DO `alarm()` adoption (`0 of 16` at `2026-12-27`, `crons` goal `0`); `127/127` Node tests and `103` Rust tests (`87` core + `16` plugin) green |
| `#27` | **`CK-5` / `BR-1`**: `@colorado-startups/cloudflare-free-tier-guard` Facade & 19 MB Avatar Handoff | ✅ Done | Board `#43` `CK-5` & Board `#5` `BR-1` (`brand` `v5.13.0`, Decision 150) Done; re-exports `./edge` and `./workers-ai` from `cloudflare-free-tier-guard@v0.1.1`, deletes 5 duplicated `packages/worker/` modules and 20 PNG binaries (`avatars/` `19M -> 24K`), preserves every `@colorado-startups/character-kit/*` subpath API, and adopts strict HTTP `415` JSON content-type checking |
| `#28` | **`CK-6`**: Shared `-app` `prepare-bundle.mjs` Helper & Shared `stdio-server.mjs` Wrapper | ✅ Done | Board `#43` `CK-6` Done; adds configurable `./pack/prepare-bundle` CLI (`product.lock` & migration checks, `kitAppStage`, TS stripping, CSP/dash guards, deterministic manifests) and pure Web Standards `./worker/stdio` wrapper re-exporting `@colorado-startups/cloudflare-free-tier-guard/edge` with zero hardcoded repo or client IDs; `142/142` Node tests green |
| `#29` | **`CK-3`**: Cross-Character Federation Contract & A2A/SEP-2127 Discovery Facades | ✅ Done | Board `#43` `CK-3` (`PVTI_lADOE8y6T84BvpRVzhU54Gs`) Done; wires `@colorado-startups/post-quantum-encrypted-logins@v0.1.0` PQ-6 verifier into `./worker/federation`, adds thin `agent-card.mjs`/`server-card.mjs` facades over `cloudflare-free-tier-guard/edge` with standardized `embed`, `questHooks`, and `federation` metadata, and adds `conformance/federation.mjs`; `151/151` Node tests green |
| `#31` | **Shared 3D NPC Metadata & Quest Contract Schema** | ✅ Done | [`PR #126`](https://github.com/Colorado-Startups/character-kit/pull/126), Board `#43` (`PVTI_lADOE8y6T84BvpRVzhUIlI4`) Done; adds `packages/game/character-npc.schema.json` (`colorado-startups.character-npc/v1`), pure Web Standards `character-npc.mjs` validator and catalog helper, `character-npc.d.ts`, subpath exports (`./game/character-npc`, `./game/character-npc.schema.json`), and `character-npc.test.mjs` covering all 10 character fixtures (0 Meshy credits, Three.js stays in consumers). `@colorado-startups/character-kit@1.8.1` is live on npm (release run `52600275482`); [`colympus#72`](https://github.com/Colorado-Startups/colympus/pull/72) (`9c08ee8`) retired its local `roster/character-npc/` mirror. |
| `#32` | **Verified Cloudflare OAuth Scopes & Optional GitHub Step** | ✅ Done | [`PR #129`](https://github.com/Colorado-Startups/character-kit/pull/129) (`c9ba258`), Board `#43` (`PVTI_lADOE8y6T84BvpRVzhVNJG8`) Done; verifies live `GET /client/v4/oauth/scopes` (`2026-12-29`: `account-settings.read`, `workers-scripts.admin`, optional `d1.read`/`d1.write`/`artifacts.read`/`artifacts.write`), adds `cloudflare_scopes` + `Token::granted_scopes()`/`has_scope()`, `PluginConfig.requires_github` (default `false`), 4-step `CORE_WIZARD_STEPS` default onboarding (`requiresGithub: false`), and optional `requiresGithub` support in `conformance/skeleton.mjs` |
| `#33` | **Published npmjs.org Semver Package Upgrade & `23`-Client Sync** | ✅ Done | Replaced the `3` legacy GitHub tarball URLs and removed temporary `.npmrc` (`allow-remote=root`); resolved `@colorado-startups/cloudflare-free-tier-guard@^1.0.0` (`1.0.0`), `@colorado-startups/post-quantum-encrypted-logins@^0.2.0` (`0.2.0`), and `@colorado-startups/ai-application-connectors@^0.1.0` (`0.1.0`) from `registry.npmjs.org` (`0` vulnerabilities); synced Rust `registry_data.rs` to schema `1.1.0` (`23` clients, Top `7` open / Top `7` closed featured metadata) while preserving legacy desktop paths in `OS_DESKTOP_HOME_VARIANTS` |
| `#34` | **Cloudflare Artifacts Client, Binding Helpers & Opt-In Scaffold** | ✅ Done | [`PR #132`](https://github.com/Colorado-Startups/character-kit/pull/132) (`1626c33`), Board `#43` (`PVTI_lADOE8y6T84BvpRVzhVNJHA`) Done; adds `crates/character-kit-core/src/artifacts.rs` (namespace/repo lookup/create, `ALREADY_EXISTS` recovery, short-lived `60..=3600s` `Zeroizing` tokens, Wax Seal `ApprovalGate`, CFG-6 free-tier guards), `env.ARTIFACTS` binding normalization and collision checks in `bundle.rs` + `commands.rs`, `@colorado-startups/character-kit/worker/artifacts` facade over `@colorado-startups/cloudflare-free-tier-guard@^1.0.0`, and opt-in `artifacts` config in `packages/scaffold/`; `16/16` CI/CodeQL/DCO checks green |
| `#35` | **Shared SQLite DO Alarm Scheduler (Zero-Cron Standard)** | ✅ Done | [`PR #136`](https://github.com/Colorado-Startups/character-kit/pull/136) (`6a7f1b8`), Board `#43` (`PVTI_lADOE8y6T84BvpRVzhVNJHE`) Done; adds `packages/worker/alarm-scheduler.{mjs,d.ts}` (`@colorado-startups/character-kit/worker/alarm-scheduler`) layered on `@colorado-startups/cloudflare-free-tier-guard/durable-objects` (`CFG-7`), `conformance/alarm-scheduler.{mjs,test.mjs}` (`createSqliteDoStorageHarness` + `runAlarmSchedulerConformance`), unit tests in `packages/worker/worker.test.mjs`, and zero-cron migration docs; `22/22` worker, `4/4` alarm-scheduler conformance, `ci / ci-ok`, `ci / standard`, `DCO`, and `CodeQL` JS/TS/Python/Actions/Rust green |
| `#37` | **Hugging Face PKCE OAuth (`huggingface.rs`) & Gradio 5 ZeroGPU Runtime (`runtime/hf-spaces/`)** | ✅ Done | [`PR #146`](https://github.com/Colorado-Startups/character-kit/pull/146) (`be239fe`) dedicated OAuth/keychain/token PR + [`PR #148`](https://github.com/Colorado-Startups/character-kit/pull/148) (`4118b3f`) ZeroGPU runtime PR; Board `#43` (`PVTI_lADOE8y6T84BvpRVzhVNJHM`) Done; adds `Provider::huggingface` PKCE S256, `huggingface.rs` (`whoami` 30-day & PRO eligibility, `check_gated_models` same-origin redirects, `space_info`, `create_space`, `upload_space` NDJSON + Wax Seal `ApprovalGate`), `44` Tauri commands (`hf_*`, `__character_kit_hf_token`, redirect-disabled `hf_http`), `packages/app/` IPC, and `runtime/hf-spaces/` (`gradio[mcp]>=5.31.0,<6.0.0`, private default, canonical `licence_gate.py`, persistent state dir, bounded `allow_patterns`); `runtime/crusoe/` retained as secondary dedicated-VM option |

## Remaining Work (Ordered by Priority)

```mermaid
flowchart LR
  D7["✅ v1.7.0 Complete<br/>10/10 Character Pairs · Localized Prices · Opt-In network.server · 104 Node / 102 Rust Tests"] --> T6D["#21 Track 6D: Wait Bastion >= feedd40<br/>CI callers alignment (16/18 -> 18/18)"]
  D7 --> T6E["#22 Track 6E (Q6): Owner Portal Queue<br/>On Hold (2026-12-14): Apple + MS Portals"]
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  class D7 emerald;
  class T6D cobalt;
  class T6E amber;
```

| Order | Track | Current State | Remaining Gate |
|---:|---|---|---|
| `#21` | **6D. Remaining CI Standard** | `16/18` baseline repos on shared `ci-standard.yml` (`1` engine + `1` store app wait upstream) | Bump once `SoulCraft-Org/bastion` tags `>= feedd40` (latest tag is pre-`feedd40`; `0719662` is untagged `main`) |
| `#22` | **6E. Store Portals (`Q6` Owner Gate)** | `9/9` Windows listings reserved, `9/9` Cloudflare OAuth & `4/4` GH App logos done (`2026-12-14`) | **On Hold (`2026-12-14`):** Apple Developer org verification + Microsoft Partner Center Tax/Payout & submit clicks paused per Owner |

## Character Profile Pictures (`10/10` Canonical Avatars in `brand`)

Every character portrait now lives canonically in [`Colorado-Startups/brand/dist/avatars/`](https://github.com/Colorado-Startups/brand/tree/main/dist/avatars) (`v5.13.0`, Decision 150, `BR-1`). This repo keeps only the lightweight SHA-256 `avatars/manifest.json` and `@colorado-startups/character-kit/avatars` lookup helper (dropping ~19 MB of PNG binaries in `CK-5`).

**Canonical Art Pipeline (Brand Decisions 141 and 150):** `Colorado-Startups/brand` owns wide social cards (`dist/social/*.jpg`), keeper stills (`dist/website/*.png`), Rive scenes (`dist/rive/*`), and all `10/10` `512x512` and `1024x1024` gold-octagon avatars (`dist/avatars/*`). Downstream consumers (`website`, `colympus`, `colympus-app`, and all 10 character OSS + Store repos) sync strictly from `brand` and verify SHA-256 checksums against `dist/brand.json` / `avatars/manifest.json`.

| Portrait | Character | 512px Web / OAuth URL | 1024px Master PNG (`brand`) |
|---|---|---|---|
| <img src="https://coloradostartups.org/art/avatars/assistwen.png" alt="Assistwen" width="44"> | **Assistwen** | [`coloradostartups.org/art/avatars/assistwen.png`](https://coloradostartups.org/art/avatars/assistwen.png) | [`assistwen-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/assistwen-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/calendriel.png" alt="Calendriel" width="44"> | **Calendriel** | [`coloradostartups.org/art/avatars/calendriel.png`](https://coloradostartups.org/art/avatars/calendriel.png) | [`calendriel-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/calendriel-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/gameia.png" alt="Gameia (`ga-MAY-uh`)" width="44"> | **Gameia** (`ga-MAY-uh`) | [`coloradostartups.org/art/avatars/gameia.png`](https://coloradostartups.org/art/avatars/gameia.png) | [`gameia-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/gameia-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/guildalf.png" alt="Guildalf" width="44"> | **Guildalf** | [`coloradostartups.org/art/avatars/guildalf.png`](https://coloradostartups.org/art/avatars/guildalf.png) | [`guildalf-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/guildalf-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/knowstor.png" alt="Knowstor" width="44"> | **Knowstor** | [`coloradostartups.org/art/avatars/knowstor.png`](https://coloradostartups.org/art/avatars/knowstor.png) | [`knowstor-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/knowstor-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/leaderbeard.png" alt="Leaderbeard" width="44"> | **Leaderbeard** | [`coloradostartups.org/art/avatars/leaderbeard.png`](https://coloradostartups.org/art/avatars/leaderbeard.png) | [`leaderbeard-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/leaderbeard-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/legallas.png" alt="Legallas" width="44"> | **Legallas** | [`coloradostartups.org/art/avatars/legallas.png`](https://coloradostartups.org/art/avatars/legallas.png) | [`legallas-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/legallas-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/linken.png" alt="Linken" width="44"> | **Linken** | [`coloradostartups.org/art/avatars/linken.png`](https://coloradostartups.org/art/avatars/linken.png) | [`linken-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/linken-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/perkules.png" alt="Perkules" width="44"> | **Perkules** | [`coloradostartups.org/art/avatars/perkules.png`](https://coloradostartups.org/art/avatars/perkules.png) | [`perkules-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/perkules-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/webseidon.png" alt="Webseidon" width="44"> | **Webseidon** | [`coloradostartups.org/art/avatars/webseidon.png`](https://coloradostartups.org/art/avatars/webseidon.png) | [`webseidon-1024.png`](https://raw.githubusercontent.com/Colorado-Startups/brand/main/dist/avatars/webseidon-1024.png) |

## Governance Baseline (`23/23` Product Boards & Wikis Live)

All product repositories (`character-kit`, all public OSS engines & Linux shells, and all private `-app` Store companions) carry initialized GitHub Wikis and dedicated Project V2 boards.

## Wiki Map

| Page | Covers |
|---|---|
| [[Architecture]] | Target layout, 3-layer boundary, `registry/oss-stack.json`, `registry/workers-ai.json`, `conformance/game.mjs`, `v1.7.0` native Store backends, and the Seven-Sites platform seam |
| [[Standard]] | 4-step 1-login Cloudflare (optional GitHub) first-run skeleton, token custody, digest approval gate, `37` native commands (`iap_*`, `character_desk_chat`, `pq_auth_*`, `pq_passkey_*`), Workers AI `$0` budget, & 8-Domain OSS Stack |
| [[Roadmap]] | Priority queue (`#0`-`#22`), Phase 1 to `v1.7.0` slices, spikes (`#3`-`#5`), and locked decisions (`Q1`-`Q5`) |

## Measured Family Progress (`tools/family-report.mjs`)

Clone sweep read across `41` clones at `origin/main` (baseline `2026-12-13`, Track 6C `v1.1.4`, Post-Wave F `v1.1.6`, and Post-Waves G & H `v1.1.8` `2026-12-15`). At `v1.7.0`, the kit passes `104/104` Node tests and `102` Rust tests (`86` core + `16` plugin) across `30` shared native commands.

| Measure | Baseline (2026-12-13) | `v1.1.4` / `v1.1.6` | Waves G & H (`v1.1.8`) | Target (`10/10`) |
|---|---:|---:|---:|---:|
| Store apps and paired engines | `9, 9` | `9, 9` / `9, 9` | `9, 9` | `10, 10` |
| Store apps on `tauri-plugin-character-kit` | `0 of 9` | `0 of 9` / `9 of 9` | `9 of 9` (`0` direct `keyring`) | `10 of 10` |
| Store apps importing `/app` | not measured | `0 of 9` / `0 of 9` | `9 of 9` | `10 of 10` |
| Engines importing `/worker` | not measured | not measured | `9 of 9` | `10 of 10` |
| Engines importing `/pack` | not measured | not measured | `9 of 9` | `10 of 10` |
| Store apps with per-command permission list | `5 of 9` | `9 of 9` / `9 of 9` | `9 of 9` | `10 of 10` |
| Store apps taking Worker source from web layer | `3 of 9` | `0 of 9` / `0 of 9` | `0 of 9` | `0` |
| Store apps asking GitHub for classic scopes | not measured | `0 of 9` / `0 of 9` | `0 of 9` | `0` |
| Engines with free Linux shell | `6 of 9` | `9 of 9` / `9 of 9` | `9 of 9` | `10 of 10` |
| Native command definitions and distinct names | `111, 67` | `114, 62` / `64, 54` | `64, 54` | one shared set |
| Non-blank native Rust lines in store apps | not measured | `10765` / `9374` | `9374` | lower |
| Store apps with own sign-in listener | `8 of 9` | `0 of 9` / `0 of 9` | `0 of 9` | `0` |
| Source files with own AI-client list | `51` in `15` repos | `16` / `16` in `10` repos | `0 in 0 repos` (`2026-12-29`, `PR #147`) | single catalog |
| Distinct MCP protocol version sets across engines | not measured | `6` / `4` | `1` | `1` |
| Engines publishing bare sign-in metadata | `3 of 9` | `0 of 9` / `0 of 9` | `0 of 9` | `0` |
| Product repos calling shared CI standard | not measured | `16 of 18` / `16 of 18` | `16 of 18` | `20 of 20` |
| Shared CI pins across every repo | `2` | `36` / `36 at 0719662` | `36 at 0719662` | `1 pin` |
| Cron triggers declared across engines | not measured | `5` / `6` | `5` | `0` |
| Engines using SQLite DO `alarm()` scheduling | not measured | not measured | `0 of 16` (`2026-12-27`) | replaces crons |
| Product repos on `character-kit` | `0 of 18` | `18 of 18` / `18 of 18` | `32 of 32` (`2026-12-29`) | `32 of 32` |

## Tracking

- **Features & Priority Board**: [Project Board #43](https://github.com/orgs/Colorado-Startups/projects/43)
- **`v1.8.1` Published & `AAC-7` Fleet Cleanup Complete (`2026-12-29`)**: `@colorado-startups/character-kit@1.8.1` is live on npm (release run [`52600275482`](https://github.com/Colorado-Startups/character-kit/actions/runs/52600275482), `zbus` `5.19.2` clearing `RUSTSEC-2026-0724`). [`PR #147`](https://github.com/Colorado-Startups/character-kit/pull/147) (`a8fc0f7`) updated `tools/family-report.mjs` to ignore generated kit registry bundles (including staged `aac-registry.m?js`) and `quality/*` / `quality-speed/*` metrics files (`22/22` tests). Combined with `AAC-7` fleet PRs (incl. [`colympus#72`](https://github.com/Colorado-Startups/colympus/pull/72), `foloki#3`, `magelin#3`, `songstrider#3`, `vidionys#3`, `vocalrie#3`, `legallas#278`, `webseidon#105`, and 2 private store-app PRs), `client_lists` dropped from `27 in 15 repos` to **`0 in 0 repos`** (`on_kit`: `32 of 32`).
- **`CK-8` Done (Multi-Worker Room Deploy, PQ Seed Minting & Optional `pq-auth-tauri` Seam)**: [PR #139](https://github.com/Colorado-Startups/character-kit/pull/139) (`5ed09bc`), Board `#43` `CK-8` (`PVTI_lADOE8y6T84BvpRVzhWOTpk`) adds `ensure_kv_namespace()`, zone lookup, custom-domain/route attachment, `script_secret_names()`, `check_free_plan_limits_multi()`, `room_deploy.rs` multi-worker orchestration gated by SHA-256 `ApprovalGate`, native `Zeroizing` PQ secret minting (`PQ_SIGNING_SEED_V2`, `PQ_KEM_PRIVATE_SEED_V1`, `PASSWORD_PEPPER`, `PQ_VERIFY_KEYS_V2` never logged or returned to WebView) with stale-approval pre-mutation revalidation, `cf_deploy_room` (`38` commands) with `PluginState.room_deploy_lock`, and optional `pq-auth` Cargo feature (`default = ["pq-auth"]`, stubbed under `--no-default-features`) with native `pqAuthSeam` wiring (`106` core + `22` plugin + `20` `--no-default-features` Rust tests; `5/5` app IPC tests green).
- **`CK-4` Done (Tauri 2 iOS Mobile Target & `pq-auth-native` / `pq-auth-tauri`)**: [PR #125](https://github.com/Colorado-Startups/character-kit/pull/125), Board `#43` `CK-4` (`PVTI_lADOE8y6T84BvpRVzhU54JA`) integrates `pq-auth-native` and `pq-auth-tauri` (`37` commands: `pq_auth_*`, `pq_passkey_*`), iOS `ASWebAuthenticationSession` & `ASAuthorizationController`, `apple-native-keyring-store` Protected Data Store, macOS+iOS StoreKit 2 Swift bridge, `store/policy-check.mjs --ios-only`, iOS templates, and reusable unsigned `.github/workflows/ios-build.yml` while keeping desktop `127.0.0.1` loopback PKCE intact.
- **`CK-3` Done (Cross-Character PQ-6 Federation & A2A/SEP-2127 Discovery Facades)**: Board `#43` `CK-3` (`PVTI_lADOE8y6T84BvpRVzhU54Gs`) wires `@colorado-startups/post-quantum-encrypted-logins@v0.1.0` PQ-6 verifier into `./worker/federation`, keeps `agent-card.mjs` and `server-card.mjs` as thin facades over `@colorado-startups/cloudflare-free-tier-guard/edge` with standardized `embed`, `questHooks`, and `federation` metadata, and adds `conformance/federation.mjs` verifying HTTPS-only, PRC-blocked, non-duplicating Worker boundaries, and `ML-DSA-65` token verification (`151/151` Node tests green).
- **`CK-6` Complete (Shared `prepare-bundle.mjs` & `stdio-server.mjs`)**: Board `#43` `CK-6` (`PVTI_lADOE8y6T84BvpRVzhU6LyA`) adds `./pack/prepare-bundle` (deterministic bundle staging, `product.lock` & migration verification, `kitAppStage`, TS stripping, CSP/dash guards) and pure Web Standards `./worker/stdio` (line-delimited JSON-RPC 2.0 wrapper re-exporting `@colorado-startups/cloudflare-free-tier-guard/edge`), with zero hardcoded repo or client IDs; `142/142` Node tests green.
- **Issue `#115` Complete (Free-Tier `5/5` Cron Guard & DO `alarm()` Tracking)**: [PR #120](https://github.com/Colorado-Startups/character-kit/pull/120) (`beeb77e`), `Issue #115` closed; `cloudflare.rs` warns at `5/5` and returns `PlanLimit` above `5` recommending SQLite DO `alarm()` migration, `tools/family-report.mjs` tracks SQLite DO `alarm()` adoption alongside declared crons (`0` target; `0 of 16` at `2026-12-27`); `127/127` Node tests and `103` Rust tests (`87` core + `16` plugin) green.
- **`AAC-4` / `CK-1` Facade Complete**: [PR #116](https://github.com/Colorado-Startups/character-kit/pull/116) (`3344bf2`), Board `#56` `PVTI_lADOE8y6T84BxD8czhU6hnI` & Board `#43` `CK-1` Done (`117/117` Node tests, `15/15` CI checks green; temporary `.npmrc` `allow-remote=root` removed after upgrading to published npmjs.org semver packages in `#33`).
- **Decisions 36 & 37 Migrated**: [PR #114](https://github.com/Colorado-Startups/character-kit/pull/114) (`0ac09f3`) migrated `policy/` and `runtime/crusoe/`.
- **`v1.7.0` Complete**: [PR #100](https://github.com/Colorado-Startups/character-kit/pull/100) (`9e62ff1`), `Issue #96` closed, Board `#43` `PVTI_lADOE8y6T84BvpRVzhTExCU` Done, `release.yml` OIDC `1.7.0` (`50542208711`; `104/104` Node tests, `102` Rust tests: `86` core + `16` plugin, localized StoreKit 2 `displayPrice` / WinRT `FormattedPrice` hydration, Swift `static let` `Transaction.updates` observer, opt-in `com.apple.security.network.server` policy with grouped capability & platform scoping, `store-build.yml` `LSApplicationCategoryType` gate). Post-`v1.7.0` maintenance on `main`: `PRs #97, #102, #103` (`#98` closed/superseded).
- **`v1.6.0` Complete**: PRs `#92`-`#93`, `Issue #91` closed, `release.yml` OIDC `1.6.0` (`50383807314`; `103/103` Node tests, `100` Rust tests: `85` core + `15` plugin, macOS `storekit2` Swift bridge, Windows `winrt-store` `WinRtStoreBackend`, `init_with_backend`, async `spawn_blocking` IAP commands)
- **`v1.5.0` Complete**: PRs `#86`-`#88`, `release.yml` OIDC `1.5.0` (`103/103` Node tests, `98` Rust tests: `85` core + `13` plugin, `19` non-PRC hosts Hermes-first, A2A v1.0, SEP-1865 `_meta.ui` + `ui://`, `teammate-pack.mjs`, `roster.mjs`, `entitlements.rs`, `desk.rs` + `character_desk_chat`)
- **`v1.4.0` Complete**: PRs `#79`-`#83`, Issue `#78` closed (`99/99` Node tests, `91` Rust tests: `81` core + `10` plugin, WebKit `< 15.4` `structuredClone` fix, Blender + SoulCraft OSS pipeline, `briaFibo2` opt-in, cardless `$0` Workers AI `10,000` Neurons/day + zero-retry client, 3-Layer Stage Viewer + Audio Bus + Triage Deck + Wax Seal Approval Gate, strict CSP)
- **`v1.3.0` Complete**: PRs `#63`, `#69`-`#76`, Issues `#65`-`#68` closed (`23` PRC domains, `8`-domain `registry/oss-stack.json`, `conformance/game.mjs`, Win ARM64 MSIX in `store-build.yml`, offline symlink E2E, `10/10` engines + `10/10` Store companions, `21/21` Boards & Wikis)
- **`v1.2.0` Complete**: [PR #59](https://github.com/Colorado-Startups/character-kit/pull/59) (`/game`), [PR #60](https://github.com/Colorado-Startups/character-kit/pull/60) (`/scaffold`), [PR #61](https://github.com/Colorado-Startups/character-kit/pull/61) (`10/10` Gameia avatar)
- **Waves E-H (`v1.1.6`-`v1.1.8`) Complete**: [PR #47](https://github.com/Colorado-Startups/character-kit/pull/47), [PR #52](https://github.com/Colorado-Startups/character-kit/pull/52), [PR #54](https://github.com/Colorado-Startups/character-kit/pull/54) (issues `#49`, `#53` closed), [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64), [`guildalf#47`](https://github.com/Colorado-Startups/guildalf/pull/47), [`perkules#25`](https://github.com/Colorado-Startups/perkules/pull/25)
- **Phases 0-5 & Tracks 6A-6C/6F Complete**: PRs `#13`, `#16`-`#18`, `#20`-`#21`, `#23`-`#25`, `#39` (`pin/`), `#43` (`v1.1.4`), [`perkules#24`](https://github.com/Colorado-Startups/perkules/pull/24), [`webseidon#47`](https://github.com/Colorado-Startups/webseidon/pull/47)
- **Bugs, Fixes & Spikes**: [Repository Issues](https://github.com/Colorado-Startups/character-kit/issues) (`0` open issues; `#64`, `#65`-`#68`, `#91`, `#96`, and `#115` closed; `Track 7B` Done on Board `#43`)
- **Repository Standard**: [README.md](https://github.com/Colorado-Startups/character-kit/blob/main/README.md)
