# Consolidation Roadmap

Work proceeds in priority order so each shared layer proves itself on a canary app before rolling out across all product repositories (`23/23` Product Boards & Wikis live with `character-kit`). Phase 3 runs in parallel to feed the active `website` Phase 3 seam.

```mermaid
flowchart LR
  P0["#0-#2 Phase 0-1a & Wiki (Done)"] --> P1B["#3-#6 Phases 1b-3: Plugin · CI · UI · /mcp (Done)"]
  P0 --> SS["Seven-Sites Seam (website)"]
  P1B --> P4["#7-#8 Phases 4-5: 9 Store · 9 Linux · pin/ (Done)"]
  P4 --> T6["#9-#10 Track 6A-6C, 6F & Wave D: 18/18 Kit · 9/9 Avatars (Done)"]
  T6 --> WE["#11-#14 Waves E-H (v1.1.6-v1.1.8): 9/9 Plugin · /app · /worker · /pack (Done)"]
  WE --> V12["#15 v1.2.0: /game · /scaffold · 10/10 Gameia Avatar (Done)"]
  V12 --> V13["#16 v1.3.0: OSS Stack · Game Conformance · Win ARM64 · E2E (Done)"]
  V13 --> V14["#17 v1.4.0: WebKit Fix · Blender + SoulCraft · Workers AI · Stage & Arena (Done)"]
  V14 --> V15["#18 v1.5.0: Hermes #1 · 19 Hosts · A2A v1.0 · Entitlements · Direct Desk (Done)"]
  V15 --> V16["#19 v1.6.0: Native StoreKit 2 & WinRT Backends (Done)"]
  V16 --> V17["#20 v1.7.0: Localized Store Prices, Transaction.updates & Opt-In network.server (Done)"]
  V17 --> T6D["#21 Track 6D: Upstream Bastion >= feedd40"]
  V17 --> Q6["#22 Track 6E (Q6): Store Portals (On Hold 2026-12-14)"]
```

## Ordered Execution Queue

| Priority | Phase | Scope | Exit Status & Evidence |
|---:|---|---|---|
| `#0`-`#2` | **0-1a. Foundations, Rust Core & Wiki** | `character-kit-core` (`10` modules) + `wiki/` | ✅ Board `#43` live, Issue `#8` closed, Spikes `#4`-`#5` passed, `Q1`-`Q5` locked; PRs `#13`, `#16`-`#18`, `#26`, `#43` (`oauth::Loopback`, `registry`, `75` core tests, `0` CVEs); `.github/workflows/wiki.yml` synced |
| `#3`-`#6` | **1b-3. Plugin, CI, Setup UI & Worker Base** | `tauri-plugin-character-kit`, `sample-app`, `/mcp`, `pack/`, `app/`, `connect/` | ✅ PRs `#20`-`#21`, `#23`-`#25`, `#27`-`#31`, `#37`, `#54` (`25` commands, OS `keyring`, `build.rs` ACLs, `gh_store_lock`, `clippy -D warnings`, 3-OS `sample-app`, SEP-2127 cards, `registry/ai-clients.json`, MCP `<= 10 ms` CPU, npm OIDC `Q5` + `NPM_OIDC_ENABLED=true`, `v1.1.4` `4ba5c35`) |
| `#7`-`#8` | **4-5. `9/9` Store Apps, `9/9` Linux Shells & Pins** | `9` Store apps + `9` Linux engines + `pin/` | ✅ `9/9` Store apps migrated, `9/9` CF PKCE `Public` + `Verified`, `4/4` GH Apps (`Q4`); `9/9` Linux engines (`legallas#235`, `assistwen#59`, `linken#282`); `PR #39` `pin/` + `11/11` `product.lock` pass; `36` CI callers at `0719662` |
| `#9`-`#10` | **6A-6C, 6F & Wave D. Rollout, Avatars & OAuth Cleanup** | `character-kit` (`v1.1.4`-`v1.1.5`) + `avatars/` | ✅ `18/18` repos on kit, `51 -> 16` client-list hits, `0/9` custom listeners (`10765` Rust LOC), `9/9` avatars (`@colorado-startups/character-kit/avatars`), `v1.1.5` OIDC (`49484350527`), `webseidon#47`, `0` legacy character OAuth Apps |
| `#11`-`#14` | **Waves E-H (`v1.1.6`-`v1.1.8`). Full Family Consolidation** | `9/9` Store apps + `9/9` engines | ✅ `49 GiB` freed (`guildalf#47`, `perkules#25`); `v1.1.6` `write_user_selected` (`PR #47`, `49494813747`); `9/9` Store plugin (`0/9` direct `keyring`, `104 -> 64` commands, `10545 -> 9374` Rust LOC, issue `#49` closed); [PR #52](https://github.com/Colorado-Startups/character-kit/pull/52) (`v1.1.7`); [PR #54](https://github.com/Colorado-Startups/character-kit/pull/54) (`v1.1.8`, `gh_device_start` lock, issue `#53` closed); `9/9` `/app`, `/worker`, `/pack`, [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64) (`6 -> 5` crons, `6 -> 4 -> 1` MCP version set) |
| `#15` | **Release `v1.2.0`. Game, Scaffold & Gameia Avatar** | `packages/game/`, `packages/scaffold/`, `10/10` avatars | ✅ [`PR #59`](https://github.com/Colorado-Startups/character-kit/pull/59) (`/game`), [`PR #60`](https://github.com/Colorado-Startups/character-kit/pull/60) (`/scaffold`), [`PR #61`](https://github.com/Colorado-Startups/character-kit/pull/61) (`avatars/gameia-{512,1024}.png`) |
| `#16` | **Release `v1.3.0`. `-app` Naming, `8`-Domain OSS Stack, Game Conformance & Win ARM64** | `registry/oss-stack.json`, `conformance/game.mjs`, `store-build.yml`, `packages/{game,scaffold}/`, Rust core | ✅ PRs `#63`, `#69`-`#76`, Issues `#65`-`#68` closed; `23` PRC domains unified, `healthPath` validated, `85/85` Node + `87` Rust tests + 3-OS `sample-app` green, Win `arm64` MSIX packaging, offline symlink scaffold E2E |
| `#17` | **Release `v1.4.0`. WebKit Fix `#78`, Blender + SoulCraft Pipeline, Cardless `$0` Workers AI & 3-Layer Stage/Arena** | `registry/{index,oss-stack,workers-ai}`, `packages/{worker,game,scaffold}/`, `conformance/game.mjs`, Rust `bundle.rs`/`commands.rs` | ✅ PRs `#79`-`#83`, Issue `#78` closed; `99/99` Node tests + `91` Rust tests (`81` core + `10` plugin) green; `scripts/blender-export-glb.py`, `briaFibo2` opt-in, `10,000` Neurons/day `env.AI` + zero-retry client, `createStageViewerAdapter`, `createGameAudioBus`, `createTriageDeck`, `createApprovalSeal`, strict CSP |
| `#18` | **Release `v1.5.0`. Hermes-First `19`-Host Registry, A2A v1.0, SEP-1865 MCP Apps, Entitlements & Direct Desk IPC** | `registry/ai-clients.json`, `packages/{connect,app,pack,worker,scaffold}/`, `crates/{character-kit-core,tauri-plugin-character-kit}/` | ✅ PRs `#86`-`#88`, `release.yml` OIDC `1.5.0` passed; `103/103` Node tests + `98` Rust tests (`85` core + `13` plugin) green; `30` native commands (`iap_*`, `character_desk_chat` + `desk_http` no-redirect client, Apple `5.1.2(i)` consent) |
| `#19` | **Release `v1.6.0`. Native macOS StoreKit 2 & Windows WinRT `StoreContext` `EntitlementBackend`** | `crates/tauri-plugin-character-kit/{build.rs,swift/,src/store_backend.rs}`, `sample-app/` | ✅ PRs `#92`-`#93`, `Issue #91` closed, `release.yml` OIDC `1.6.0` ([run `50383807314`](https://github.com/Colorado-Startups/character-kit/actions/runs/50383807314)) passed; `103/103` Node tests + `100` Rust tests (`85` core + `15` plugin) green; `storekit2` Swift bridge, `winrt-store` `WinRtStoreBackend`, `init_with_backend`, async `spawn_blocking` IAP |
| `#20` | **Release `v1.7.0`. Localized Store Prices, `Transaction.updates` & Opt-In `network.server`** | `crates/character-kit-core/src/entitlements.rs`, `crates/tauri-plugin-character-kit/{swift/StoreKitBridge.swift,src/{store_backend,commands,lib}.rs}`, `store/policy-check.mjs`, `.github/workflows/store-build.yml` | ✅ [`PR #100`](https://github.com/Colorado-Startups/character-kit/pull/100) (`9e62ff1`), `Issue #96` closed, Board `#43` card `PVTI_lADOE8y6T84BvpRVzhTExCU` Done, `release.yml` OIDC `1.7.0` ([run `50542208711`](https://github.com/Colorado-Startups/character-kit/actions/runs/50542208711)) passed (`104/104` Node + `102` Rust tests); post-`v1.7.0` maintenance merged (`PRs #97, #102, #103, #104` wiki sync, `#106` canonical Linken portrait, `#107` `4ff8fdf` Flatpak + AppStream in `linux-build.yml`, `#108` `383ae25` Brand Decision 147 Hero Agents rename with Board `#43` card `PVTI_lADOE8y6T84BvpRVzhUxTQg` Done, `#111` `2b8db63` `DUAL_SPEC_PROTOCOL_VERSIONS` family-report expansion, `#112` `13d99e5` `linux-build.yml` `ubuntu-24.04` pin + GStreamer base/good plugins + `extra-release-artifact-pattern` for `linken#336`/`#337`; `#98` superseded, `0` open issues / `0` open PRs) |
| `#21` | **6D. Upstream CI Standard** | `1` engine, `1` Store app (+ `gameia` alignment) | ⏳ Waits upstream `SoulCraft-Org/bastion` tag `>= feedd40` (`16/18 -> 18/18` baseline callers) |
| `#22` | **6E. Store Portals (`Q6` Owner Gate)** | Apple + MS Store Portals | ⏸️ **On Hold (`2026-12-14`):** Apple Developer org verification & Microsoft Partner Center Tax/Payout & submissions paused per Owner |
| `#23` | **Decisions 36 & 37: Shared Policy & Crusoe Runtime** | `policy/` + `runtime/crusoe/` | ✅ Merged ([PR #114](https://github.com/Colorado-Startups/character-kit/pull/114), `0ac09f3`): migrated shared licence policy (`licence_classes.json`, `licence_policy.py`, `licence_gate.py`, Crusoe `l40s-48gb.1x` scripts, Decision 30 consent templates, 5 Creative Hero Agent specs); exported on next `v1.8.0` npm release |
| `#24` | **`AAC-4` / `CK-1`: Re-Export `@colorado-startups/ai-application-connectors` Facade** | `package.json`, `.npmrc`, `registry/`, `packages/{connect,pack}/`, `crates/character-kit-core/src/registry_data.rs` | ✅ Merged ([PR #116](https://github.com/Colorado-Startups/character-kit/pull/116), `3344bf2`), Board `#56` `PVTI_lADOE8y6T84BxD8czhU6hnI` & Board `#43` `CK-1` Done; re-exports `20` AI clients and `15` OAuth/OIDC providers (`da88bb5`), deletes 5 duplicated source files, adds parity-tested Rust `registry_data.rs` snapshot; `117/117` Node tests & `15/15` CI checks green. Temporary `.npmrc` `allow-remote=root` + HTTPS archive pin stays until `0.1.0` publishes to npmjs.org before cutting `v1.8.0` |
| `#25` | **`CK-2`: Declarative Site Quest Schema & `ML-DSA-65` Evidence Engine** | `packages/game/site-quests.{schema.json,mjs,d.ts,test.mjs}`, `packages/game/index.{mjs,d.ts}`, `package.json` | ✅ Merged ([PR #118](https://github.com/Colorado-Startups/character-kit/pull/118), `c980dfe`), Board `#43` `CK-2` `PVTI_lADOE8y6T84BvpRVzhU54D8` Done; adds `colorado-startups.site-quests/v1` JSON Schema Draft `2020-12`, pure Web Standards ESM catalog validator, SHA-256 email-bound guest `localStorage` sync helper, and `ML-DSA-65` `v2` signed cross-character evidence verifier with subpath exports (`./game/site-quests`, `./game/site-quests.schema.json`); `19/19` game tests green |
| `#26` | **Issue `#115`: Free-Tier `5/5` Cron Saturation Guard & SQLite DO `alarm()` Tracking** | `crates/character-kit-core/src/cloudflare.rs`, `tools/family-report.{mjs,test.mjs}`, `README.md` | ✅ Merged ([PR #120](https://github.com/Colorado-Startups/character-kit/pull/120), `beeb77e`), `Issue #115` closed; warns at `5/5` and returns `DeployError::PlanLimit` above `5` recommending SQLite Durable Object `alarm()` migration, extends `family-report.mjs` to track SQLite DO `alarm()` adoption with `crons` goal `0`, and adds unit tests; `127/127` Node tests and `103` Rust tests (`87` core + `16` plugin) green |
| `#27` | **`CK-5` / `BR-1`: `@colorado-startups/cloudflare-free-tier-guard` Facade & 19 MB Avatar Handoff** | `package.json`, `package-lock.json`, `.npmrc`, `packages/worker/`, `registry/workers-ai.*`, `avatars/` | ✅ Done (`Board #43` `CK-5`, `Board #5` `BR-1`, `brand` `v5.13.0` Decision 150): re-exports edge and Workers AI helpers from `cloudflare-free-tier-guard@v0.1.1`, deletes 5 duplicated `packages/worker/` modules and 20 PNG binaries (`avatars/` `19M -> 24K`), keeps Hero Agent `auth.mjs` and `mcp-apps.mjs` adapter, and preserves every `@colorado-startups/character-kit/*` subpath API |

## Phase 1 Execution Slices (`1a.1` to `1c`)

| Slice | Modules & Harvested Cross-Session Fixes | Status |
|---|---|---|
| `1a.1` | `oauth` (`PKCE S256`, loopback, `refresh`, `revoke`, `SignInSlot`), Rust CI, `Cargo.lock` | ✅ Merged ([PR #13](https://github.com/Colorado-Startups/character-kit/pull/13), `4b46060`, Issue `#12` closed) |
| `1a.2` | `cloudflare` (accounts, subdomain, Worker, secrets, D1 ledger batch, R2, assets, 429 retry, free limits) | ✅ Merged ([PR #16](https://github.com/Colorado-Startups/character-kit/pull/16), `c737c00`) |
| `1a.3` | `github` (RFC 8628 device flow, paged orgs, 63-char repo cap, single-commit tree, branch filter) + `bundle` | ✅ Merged ([PR #17](https://github.com/Colorado-Startups/character-kit/pull/17), `8a42e0e`) |
| `1a.4` | `secrets` (`AllowlistStore`), `approval` (`ApprovalGate`), `net` (SSRF + DNS pin), `files` (atomic write), `state` | ✅ Merged ([PR #18](https://github.com/Colorado-Startups/character-kit/pull/18), `e4bc2a9`) |
| `1b` | `tauri-plugin-character-kit` (`25` Tauri commands, OS `keyring`, `build.rs` ACLs, approval capability) + 3-OS `sample-app` | ✅ Merged ([PR #20](https://github.com/Colorado-Startups/character-kit/pull/20) `a715770`, [PR #21](https://github.com/Colorado-Startups/character-kit/pull/21) `502ff24`) |
| `1c` | `store-build.yml`, `linux-build.yml`, `release.yml`, `store/templates/*`, `store/policy-check.mjs`, `bump-plan.mjs`/`bump.yml`, Linken canary | ✅ Merged ([PR #23](https://github.com/Colorado-Startups/character-kit/pull/23), [PR #24](https://github.com/Colorado-Startups/character-kit/pull/24), [PR #25](https://github.com/Colorado-Startups/character-kit/pull/25), Linken canary) |

## Locked Product & Release Decisions (`Q1` to `Q5`)

| Decision | Choice | Impact |
|---|---|---|
| **Q1. Game Mechanics** | Share headless quest/XP state, completion rules, sample mode, and audio mute; keep arenas, art, and themes bespoke | Minimizes Apple Guideline 4.3(a) look-alike risk |
| **Q2. AI Desktop Tiers** | Assume buyers use top-tier AI Desktop plans (Max, Ultra, Team); ship 1 dedicated `/mcp` Worker per app | No shared family proxy needed in Phase 3 |
| **Q3. Linux OSS Shells** | Open-source the 3 remaining private desktop shells (`Linken`, `Assistwen`, `Legallas`) in Phase 5 | `9/9` free Linux apps build on public runners. Store repos become thin wrappers |
| **Q4. CF OAuth & GH Apps** | `9/9` Public Cloudflare PKCE clients + `4/4` fine-grained Device Flow GitHub Apps (`Q4` Done) | Per-app buyer consent and secret-free Store builds |
| **Q5. Package Rollout** | `@colorado-startups/character-kit` published with GitHub Actions Trusted Publisher (`release.yml`) and `NPM_OIDC_ENABLED=true` (`Q5` Done) | Unlocks automated 6-JS-engine npm adoption toward `18/18` |

## Phase 0 Empirical Spikes

| Issue | Question | Verified Outcome |
|---|---|---|
| `#5` | Does the official MCP SDK fit inside the `10 ms` Cloudflare Workers free CPU limit (Cloudflare limits page, 2026-12-12)? | ✅ **PASS**: `@modelcontextprotocol/server@2.4.0` measured `1.29` to `2.14 ms` warm mean CPU; test Worker deleted |
| `#4` | Can a `runFullTrust` Windows MSIX bind and answer `127.0.0.1` loopback requests? | ✅ **PASS**: Signed MSIX returned `HTTP 200` on `127.0.0.1:49993` (`windows-latest` run `49064853700`) |
| `#3` | Does Dependabot `multi-ecosystem-groups` group Cargo and npm git-tag updates? | ✅ **PASS**: Dependabot `multi-ecosystem-groups` configured on Linken canary (deterministic fallback `tools/bump-plan.mjs` + `.github/workflows/bump.yml` in PR `#25`, Issue `#3` closed) |
