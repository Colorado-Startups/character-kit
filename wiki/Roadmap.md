# Consolidation Roadmap

Work proceeds in priority order so each shared layer proves itself on a canary app before rolling out across all 18 product repositories. Phase 3 runs in parallel to feed the active `website` Phase 3 seam.

```mermaid
flowchart LR
  P0["#0 Phase 0: Foundations (Done)"] --> P1["#1 Phase 1a: Rust Core (Done)"]
  P1 --> P1B["#3 Phase 1b: Tauri Plugin (Done)"]
  P1B --> P1C["#4 Phase 1c: Store CI & Canary (Done)"]
  P1C --> P2["#6 Phase 2: Setup UI (Active)"]
  P0 --> P3["#5 Phase 3 Parallel: Worker /mcp & Pack (Done)"]
  P3 --> SS["Seven-Sites Seam (website)"]
  P1C --> P4["#7 Phase 4: 7-App Rollout"]
  P2 --> P4
  P3 --> P4
  P4 --> P5["#8 Phase 5: 9 Linux OSS & Pins"]
```

## Ordered Execution Queue

| Priority | Phase | Canary / Scope | Key Exit Criteria |
|---:|---|---|---|
| `#0` | **0. Foundations** | `character-kit` | Board `#43` live, Issue `#8` closed, Spikes `#4` & `#5` passed, `Q1`-`Q5` locked, Wiki live |
| `#1` | **1a. Rust Core** | `character-kit-core` (`1a.1`-`1a.4`) | ✅ PRs `#13`, `#16`, `#17`, `#18`, `#26` merged (`9/9` modules, `65` core Rust tests, `0` CVEs) |
| `#2` | **Wiki & Visual Docs** | `character-kit` | ✅ `.github/workflows/wiki.yml` live and synced with `wiki/` |
| `#3` | **1b. Tauri Plugin** | `tauri-plugin-character-kit` + `sample-app` | ✅ PRs `#20`, `#21` merged (`25` commands, OS `keyring`, `build.rs` ACLs, `clippy -D warnings` & `sample-app` green on 3 OSes) |
| `#4` | **1c. Store CI & Canary** | `Linken App` + Spike `#3` | ✅ PRs `#23`, `#24`, `#25` merged, `v0.1.0-alpha.1` live, Linken canary merged |
| `#5` | **3. Worker Base (Parallel)** | `Linken` + `Guildalf` + `website` seam | ✅ PRs `#27`-`#30` merged: `/mcp` + SEP-2127 server cards, `packages/pack/`, `registry/ai-clients.json`, `conformance/` MCP suite `<= 10 ms` CPU |
| `#6` | **2. Setup UI** | `Guildalf App` | 🔄 PR `#31` merged (`packages/app/`, `packages/connect/`); next npm OIDC + auto-merge (`Q5`), `v1.1.0`, Guildalf canary |
| `#7` | **4. 7-App Rollout** | Wave 1 then Wave 2 | `9/9` pass 5-step skeleton conformance and ACLs; crons drop to `<= 5` |
| `#8` | **5. One Shell & Pins** | All 18 product repos + hubs | `9/9` free Linux OSS builds (`Q3`), thin store wrappers, unified `product.lock`, `1` CI pin |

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
| **Q4. CF OAuth PKCE** | Keep 1 public Cloudflare OAuth PKCE client per app (`5` wired today; `4` toggled Public when reached) | Clean per-app buyer consent and revocation |
| **Q5. Package Rollout** | Publish `@colorado-startups/character-kit` via npm OIDC provenance in Phase 2 (after owner creates initial npmjs.com package record and binds `release.yml` as Trusted Publisher before enabling `NPM_OIDC_ENABLED`) and enable GitHub auto-merge on green CI | Fast 18-repo automated kit updates |

## Phase 0 Empirical Spikes

| Issue | Question | Verified Outcome |
|---|---|---|
| `#5` | Does the official MCP SDK fit inside the `10 ms` Cloudflare Workers free CPU limit (Cloudflare limits page, 2026-12-12)? | ✅ **PASS**: `@modelcontextprotocol/server@2.4.0` measured `1.29` to `2.14 ms` warm mean CPU; test Worker deleted |
| `#4` | Can a `runFullTrust` Windows MSIX bind and answer `127.0.0.1` loopback requests? | ✅ **PASS**: Signed MSIX returned `HTTP 200` on `127.0.0.1:49993` (`windows-latest` run `49064853700`) |
| `#3` | Does Dependabot `multi-ecosystem-groups` group Cargo and npm git-tag updates? | ✅ **PASS**: Dependabot `multi-ecosystem-groups` configured on Linken canary (deterministic fallback `tools/bump-plan.mjs` + `.github/workflows/bump.yml` in PR `#25`, Issue `#3` closed) |
