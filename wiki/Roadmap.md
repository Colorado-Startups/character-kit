# Consolidation Roadmap

Work proceeds in priority order so each shared layer proves itself on a canary app before rolling out across all 18 product repositories. Phase 3 runs in parallel to feed the active `website` Phase 3 seam.

```mermaid
flowchart LR
  P0["#0 Phase 0: Foundations (Done)"] --> P1["#1 Phase 1a: Rust Core (Done)"]
  P1 --> P1B["#3 Phase 1b: Tauri Plugin (Done)"]
  P1B --> P1C["#4 Phase 1c: Store CI & Canary (Done)"]
  P1C --> P2["#6 Phase 2: Setup UI (Done)"]
  P0 --> P3["#5 Phase 3 Parallel: Worker /mcp & Pack (Done)"]
  P3 --> SS["Seven-Sites Seam (website)"]
  P1C --> P4["#7 Phase 4: 9 Store Apps (Done)"]
  P2 --> P4
  P3 --> P4
  P4 --> P5["#8 Phase 5: 9 Linux Shells & Pins (Done)"]
  P5 --> T6["#9 Track 6A-6C & #10 6F/Wave D: 18/18 Kit · 9/9 Avatars · v1.1.5 (Done)"]
  T6 --> WE["#11 Wave E: Dual-Spec MCP · v1.1.6 · 1/9 Canary (Done)"]
  WE --> WF["#12 Wave F: 9/9 Store Apps on Plugin v1.1.6 (Done)"]
  WF --> WG["#13 Wave G + v1.1.8: 9/9 Store /app · gh_store_lock (Done)"]
  WG --> WH["#14 Wave H: 9/9 Engine /worker & /pack · 1 Version Set (Done)"]
  WH --> V12["#15 v1.2.0: /game · /scaffold · 10/10 Gameia Avatar"]
  V12 --> T6D["#16 Track 6D: Upstream Bastion >= feedd40"]
  V12 --> Q6["#17 Track 6E (Q6): Store Portals (On Hold 2026-12-14)"]
```

## Ordered Execution Queue

| Priority | Phase | Scope | Exit Status & Evidence |
|---:|---|---|---|
| `#0` | **0. Foundations** | `character-kit` | ✅ Board `#43` live, Issue `#8` closed, Spikes `#4` & `#5` passed, `Q1`-`Q5` locked |
| `#1` | **1a. Rust Core** | `character-kit-core` (`10` modules) | ✅ PRs `#13`, `#16`, `#17`, `#18`, `#26`, `#43` merged (`oauth::Loopback`, `registry`, `75` core Rust tests, `0` CVEs) |
| `#2` | **Wiki & Visual Docs** | `character-kit` | ✅ `.github/workflows/wiki.yml` synced from `wiki/` |
| `#3` | **1b. Tauri Plugin** | `tauri-plugin-character-kit` + `sample-app` | ✅ PRs `#20`, `#21`, `#54` merged (`25` commands, OS `keyring`, `build.rs` ACLs, `gh_store_lock`, `clippy -D warnings` & 3-OS `sample-app` green) |
| `#4` | **1c. Store CI & Canary** | `store-build.yml`, `linux-build.yml`, Spike `#3` | ✅ PRs `#23`, `#24`, `#25`, `#37` (`store-build.yml`), `v1.1.4` (`4ba5c35`) |
| `#5` | **3. Worker Base (Parallel)** | `/mcp`, Pack, Registry & Conformance | ✅ PRs `#27`-`#30` merged: SEP-2127 server cards, `packages/pack/`, `registry/ai-clients.json`, MCP `<= 10 ms` CPU |
| `#6` | **2. Setup UI** | `packages/app/`, `packages/connect/` | ✅ PR `#31` merged; `@colorado-startups/character-kit` (`v1.1.8`, `Q5` npm OIDC + `NPM_OIDC_ENABLED=true`) live |
| `#7` | **4. 9 Store App Rollout** | All `9` Store apps on `character-kit` | ✅ `9/9` Store apps migrated, `9/9` Cloudflare PKCE `Public` + `Verified`, and `4/4` fine-grained GitHub Apps set (`Q4`) |
| `#8` | **5. 9 Linux OSS Shells & Pins** | `legallas`, `assistwen`, `linken` + pins | ✅ `9/9` Linux engines (`legallas#235`, `assistwen#59`, `linken#282`). `PR #39` `pin/` + `11/11` `product.lock` pass; `36` CI callers at `0719662` |
| `#9` | **6A-6C. Post-Q4/Q5 Consolidation** | `character-kit` (`v1.1.4`) + `18` repos | ✅ `18/18` repos on kit, `51 -> 16` client-list hits, `0/9` custom listeners (`10765` Rust LOC) |
| `#10` | **6F + Wave D. Avatars, `v1.1.5` & OAuth Cleanup** | `avatars/`, `v1.1.5` OIDC, `7/7` GH Apps | ✅ `9/9` Avatars (`@colorado-startups/character-kit/avatars`), `v1.1.5` OIDC (`49484350527`), `webseidon#47`, `0` legacy character OAuth Apps |
| `#11` | **Wave E. Hygiene, Dual-Spec MCP & Plugin Canary** | `guildalf#47`, `perkules#25`, `v1.1.6`, `1` Store canary PR | ✅ `49 GiB` freed + `.gitignore`, `6 -> 4` MCP sets, `v1.1.6` sandbox-safe `write_user_selected` (`49494813747`), `1` Store canary (`17 -> 2` commands, `10545` Rust LOC) |
| `#12` | **Wave F. Full Store Plugin Rollout** | `9/9` Store apps (`tauri-plugin-character-kit v1.1.6`) | ✅ All `8` remaining Store apps migrated after canary (`9/9` on `v1.1.6`, `0/9` direct `keyring`; `104 -> 64` native commands, `10545 -> 9374` Rust LOC; [#49](https://github.com/Colorado-Startups/character-kit/issues/49) closed) |
| `#13` | **Wave G + `v1.1.8`. Shared Setup UI & `gh_store_lock`** | `9/9` Store apps + [`PR #54`](https://github.com/Colorado-Startups/character-kit/pull/54) | ✅ `9/9` Store `/app` (`app_ui`), `v1.1.8` `gh_device_start` lock fix (`9/9` Store Cargo pins on `v1.1.8`, issue `#53` closed), `83` Rust + `60` Node tests green |
| `#14` | **Wave H. Unified Worker & Packager Rollout** | `9/9` engines + [`PR #52`](https://github.com/Colorado-Startups/character-kit/pull/52) (`v1.1.7`) | ✅ `9/9` `/worker`, `9/9` `/pack`, [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64) (`1` MCP version set), `5` engine crons, `0` open kit issues |
| `#15` | **Release `v1.2.0`. Game, Scaffold & Gameia Avatar** | `packages/game/`, `packages/scaffold/`, `10/10` avatars | ✅ [`PR #59`](https://github.com/Colorado-Startups/character-kit/pull/59) (`/game`), [`PR #60`](https://github.com/Colorado-Startups/character-kit/pull/60) (`/scaffold`), `avatars/gameia-{512,1024}.png` |
| `#16` | **6D. Upstream CI Standard** | `1` engine, `1` Store app | ⏳ Waits upstream `SoulCraft-Org/bastion` tag `>= feedd40` (`16/18 -> 18/18`) |
| `#17` | **6E. Store Portals (`Q6` Owner Gate)** | Apple + MS Store Portals | ⏸️ **On Hold (`2026-12-14`):** Apple Developer org verification & Microsoft Partner Center submissions paused per Owner |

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
