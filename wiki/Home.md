# Character Kit Wiki

Shared base of the Colorado Startups character apps (`Apache-2.0`). Each app delivers one business function as a game while sharing setup plumbing, native security, Worker `/mcp`, shared game mechanics, app scaffolding, and release automation.

```mermaid
flowchart TB
  K["character-kit (Apache-2.0 · v1.2.0)"]
  K --> N["Native Shell (Rust core + Tauri plugin)"]
  K --> U["Setup UI (TS modules + 1 AI-client list)"]
  K --> G["Game & Scaffold (/game + /scaffold + 10/10 Avatars)"]
  K --> W["Worker Base (/mcp + gates + auth modes)"]
  K --> B["Build & Store (store-build, linux-build, pins)"]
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
| `#0` | Phase 0: Foundations, Spikes `#4` & `#5`, Bug `#8`, Decisions `Q1`-`Q5` | ✅ Done | PRs `#6`, `#7`, `#9`, `#10`, `#14`; MSIX `200`; MCP `1.29-2.14 ms` |
| `#1` | Phase 1a: `character-kit-core` (`10` modules incl. `oauth::Loopback` & `registry`) | ✅ Done | PRs `#13`, `#16`, `#17`, `#18`, `#26`, `#43` (`74` core Rust tests, `56` Node tests green) |
| `#2` | Wiki mirror & visual docs sync | ✅ Done | `.github/workflows/wiki.yml` synced automatically from `wiki/` |
| `#3` | Phase 1b: `tauri-plugin-character-kit` (`25` cmds) & 3-OS `sample-app` | ✅ Done | PRs `#20` (`a715770`), `#21` (`502ff24`); `3` plugin Rust (`68` workspace total in 1b) + `3-OS` CI green |
| `#4` | Phase 1c: Shared build workflows, Spike `#3` & Linken canary | ✅ Done | PRs `#23`, `#24`, `#25`, `#37` (`store-build.yml`); `v1.1.4` (`4ba5c35`) |
| `#5` | Phase 3 (Parallel): Worker `/mcp`, Pack, Registry & Conformance | ✅ Done | PRs `#27`, `#28`, `#29`, `#30`; `/mcp` + SEP-2127 cards, `--openai-zip`, `registry/ai-clients.json`, MCP `<= 10 ms` CPU |
| `#6` | Phase 2: Setup UI (`packages/app/`, `packages/connect/`) & Guildalf canary | ✅ Done | PR `#31` + `v1.1.4`; npm `@colorado-startups/character-kit@1.1.4` via GitHub Actions Trusted Publisher (`NPM_OIDC_ENABLED=true`, `Q5`) |
| `#7` | Phase 4: `9/9` Store Apps on `character-kit` & `store-build.yml` | ✅ Done | All `9` Store apps migrated, `9/9` Cloudflare OAuth PKCE clients `Public` + `Verified`, and `4/4` fine-grained GitHub Apps set (`Q4`); `1` store repo waits upstream Bastion tag |
| `#8` | Phase 5: `9/9` Free Linux OSS Shells, Pin Schema & Family Alignment | ✅ Done | [`legallas#235`](https://github.com/Colorado-Startups/legallas/pull/235), [`assistwen#59`](https://github.com/Colorado-Startups/assistwen/pull/59), and [`linken#282`](https://github.com/Colorado-Startups/linken/pull/282) merged (`9/9` Linux OSS engines). [PR #39](https://github.com/Colorado-Startups/character-kit/pull/39) `pin/` passes `11/11` `product.lock` consumers. `0/9` bare metadata; `1` Bastion CI pin covers `36` workflow callers at `0719662`. |
| `#9` | **Track 6A-6C**: npm Kit Rollout (`18/18`), Registry Consolidation & `0/9` Custom Listeners | ✅ Done | `v1.1.4` released (`4ba5c35`); all `6` remaining JS engines migrated (`18/18` on kit); `51 -> 16` client-list hits (`0` hand-maintained duplicates); `7/9 -> 0/9` custom sign-in listeners (`11074 -> 10765` native Rust lines) |
| `#10` | **Track 6F + Wave D**: `9/9` Character Avatars, `v1.1.5` OIDC, & Legacy OAuth App Retirement | ✅ Done | `v1.1.5` OIDC (`49484350527`), [`avatars/`](https://github.com/Colorado-Startups/character-kit/tree/main/avatars) + [`@colorado-startups/character-kit/avatars`](https://www.npmjs.com/package/@colorado-startups/character-kit), [`webseidon#47`](https://github.com/Colorado-Startups/webseidon/pull/47), `0` legacy classic character OAuth Apps left |
| `#11` | **Wave E**: `.gitignore` / `49 GiB` Hygiene, Dual-Spec MCP, `v1.1.6` Sandbox Fix & Canary | ✅ Done | [`perkules#25`](https://github.com/Colorado-Startups/perkules/pull/25), [`guildalf#47`](https://github.com/Colorado-Startups/guildalf/pull/47), [PR #47](https://github.com/Colorado-Startups/character-kit/pull/47) (`v1.1.6` `write_user_selected` via OIDC `49494813747`), `1` Store canary PR (`17 -> 2` commands, `10545` Rust LOC) |
| `#12` | **Wave F**: `9/9` Store Apps on `tauri-plugin-character-kit v1.1.6` | ✅ Done | All `8` remaining Store apps migrated (`9/9` total on `v1.1.6`, `0/9` direct `keyring`; `104 -> 64` native command defs, `10545 -> 9374` Rust LOC; [#49](https://github.com/Colorado-Startups/character-kit/issues/49) closed) |
| `#13` | **Wave G + `v1.1.8`**: Shared `/app` Across `9/9` Store Apps + `gh_store_lock` Fix | ✅ Done | [`character-kit#54`](https://github.com/Colorado-Startups/character-kit/pull/54) (`v1.1.8`, `gh_device_start` serialized, `9/9` Store Cargo pins on `v1.1.8`, issue `#53` closed, `83` Rust + `60` Node tests green), `9/9` Store `/app` (`app_ui`), `18/18` repos on kit |
| `#14` | **Wave H**: Unified `/worker` & `/pack` Across `9/9` Engines (`1` MCP Version Set, `5` Crons) | ✅ Done | [`character-kit#52`](https://github.com/Colorado-Startups/character-kit/pull/52) (`v1.1.7`), `9/9` `/worker` (`worker_pkg`), `9/9` `/pack` (`pack_pkg`), [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64) (`4 -> 1` MCP version set), `6 -> 5` engine crons, `0` open kit issues |
| `#15` | **Release `v1.2.0`**: Shared `/game`, `/scaffold`, & `10/10` Gameia (`ga-MAY-uh`) Avatar | ✅ Done | [`character-kit#59`](https://github.com/Colorado-Startups/character-kit/pull/59) (`/game`), [`character-kit#60`](https://github.com/Colorado-Startups/character-kit/pull/60) (`/scaffold` non-PRC OSS defaults + Store wrapper emitter), `10/10` avatars in `avatars/manifest.json` |

## Remaining Work (Ordered by Priority)

```mermaid
flowchart LR
  D6["✅ Track 6A-6F + Waves E-H + #15 v1.2.0 Done<br/>9/9 Store Apps · 9/9 Engines · 10/10 Avatars"] --> T6D["#16 Track 6D: Wait Bastion >= feedd40<br/>2 remaining CI callers (16/18 -> 18/18)"]
  D6 --> T6E["#17 Track 6E (Q6): Owner Portal Queue<br/>On Hold (2026-12-14): Apple + MS Portals"]
  D6 --> T7["#18 Track 7 (Future): Win ARM64 MSIX<br/>& Generated Client-List Slimming"]
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef slate fill:#475569,color:#fff,stroke:#334155;
  class D6 emerald;
  class T6D cobalt;
  class T6E amber;
  class T7 slate;
```

| Order | Track | Current State | Remaining Gate |
|---:|---|---|---|
| `#16` | **6D. Remaining CI Standard** | `16/18` on shared `ci-standard.yml` (`1` engine + `1` store app wait upstream) | Bump once `SoulCraft-Org/bastion` tags `>= feedd40` (latest tag is pre-`feedd40`; `0719662` is untagged `main`) |
| `#17` | **6E. Store Portals (`Q6` Owner Gate)** | `9/9` Windows listings reserved, `9/9` Cloudflare OAuth & `4/4` GH App logos done (`2026-12-14`) | **On Hold (`2026-12-14`):** Apple Developer org verification + Microsoft Partner Center Tax/Payout & submit clicks paused per Owner |
| `#18` | **7. Future Polish** | Non-blocking | Windows ARM64 MSIX bundles & slimming `client_lists` (`17` files in `10` repos, mostly `dist`/generated) |

## Character Profile Pictures (`10/10` Canonical Avatars)

Every character portrait lives in [`avatars/`](https://github.com/Colorado-Startups/character-kit/tree/main/avatars) (`512x512` Web + `1024x1024` Master PNGs) and `@colorado-startups/character-kit/avatars`.

| Portrait | Character | 512px Web / OAuth URL | 1024px Master PNG |
|---|---|---|---|
| <img src="https://coloradostartups.org/art/avatars/assistwen.png" alt="Assistwen" width="44"> | **Assistwen** | [`coloradostartups.org/art/avatars/assistwen.png`](https://coloradostartups.org/art/avatars/assistwen.png) | [`assistwen-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/assistwen-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/calendriel.png" alt="Calendriel" width="44"> | **Calendriel** | [`coloradostartups.org/art/avatars/calendriel.png`](https://coloradostartups.org/art/avatars/calendriel.png) | [`calendriel-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/calendriel-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/gameia.png" alt="Gameia (`ga-MAY-uh`)" width="44"> | **Gameia** (`ga-MAY-uh`) | [`coloradostartups.org/art/avatars/gameia.png`](https://coloradostartups.org/art/avatars/gameia.png) | [`gameia-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/gameia-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/guildalf.png" alt="Guildalf" width="44"> | **Guildalf** | [`coloradostartups.org/art/avatars/guildalf.png`](https://coloradostartups.org/art/avatars/guildalf.png) | [`guildalf-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/guildalf-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/leaderbeard.png" alt="Leaderbeard" width="44"> | **Leaderbeard** | [`coloradostartups.org/art/avatars/leaderbeard.png`](https://coloradostartups.org/art/avatars/leaderbeard.png) | [`leaderbeard-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/leaderbeard-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/legallas.png" alt="Legallas" width="44"> | **Legallas** | [`coloradostartups.org/art/avatars/legallas.png`](https://coloradostartups.org/art/avatars/legallas.png) | [`legallas-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/legallas-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/linken.png" alt="Linken" width="44"> | **Linken** | [`coloradostartups.org/art/avatars/linken.png`](https://coloradostartups.org/art/avatars/linken.png) | [`linken-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/linken-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/perkules.png" alt="Perkules" width="44"> | **Perkules** | [`coloradostartups.org/art/avatars/perkules.png`](https://coloradostartups.org/art/avatars/perkules.png) | [`perkules-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/perkules-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/resourzeus.png" alt="Resourzeus" width="44"> | **Resourzeus** | [`coloradostartups.org/art/avatars/resourzeus.png`](https://coloradostartups.org/art/avatars/resourzeus.png) | [`resourzeus-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/resourzeus-1024.png) |
| <img src="https://coloradostartups.org/art/avatars/webseidon.png" alt="Webseidon" width="44"> | **Webseidon** | [`coloradostartups.org/art/avatars/webseidon.png`](https://coloradostartups.org/art/avatars/webseidon.png) | [`webseidon-1024.png`](https://github.com/Colorado-Startups/character-kit/blob/main/avatars/webseidon-1024.png) |

## Governance Baseline (`19/19` Boards & Wikis Live)

All `19` repositories (`character-kit`, `9` OSS engines, `9` Store apps) carry initialized GitHub Wikis and dedicated Project V2 boards synced to these tracks.

## Wiki Map

| Page | Covers |
|---|---|
| [[Architecture]] | Target layout, 3-layer boundary, and the Seven-Sites platform seam |
| [[Standard]] | 5-step first-run skeleton, token custody, digest approval gate, native commands |
| [[Roadmap]] | Priority queue, Phase 1 to Track 6 slices, spikes, and locked decisions (`Q1`-`Q5`) |

## Measured Family Progress (`tools/family-report.mjs`)

Read across `41` clones at `origin/main` (baseline `2026-12-13`, Track 6C `v1.1.4`, Post-Wave F `v1.1.6`, vs final Post-Waves G & H `v1.1.8` `2026-12-15`).

| Measure | Baseline (2026-12-13) | Track 6C (`v1.1.4`) | Post-Wave F (`v1.1.6`) | Post-Waves G & H (`v1.1.8`) | Target |
|---|---:|---:|---:|---:|---:|
| Store apps and paired engines | `9, 9` | `9, 9` | `9, 9` | `9, 9` | `9, 9` |
| Store apps on `tauri-plugin-character-kit` | `0 of 9` | `0 of 9` | `9 of 9` | `9 of 9` (`0` direct `keyring`) | `9 of 9` |
| Store apps importing `/app` | not measured | `0 of 9` | `0 of 9` | `9 of 9` | `9 of 9` |
| Engines importing `/worker` | not measured | not measured | not measured | `9 of 9` | `9 of 9` |
| Engines importing `/pack` | not measured | not measured | not measured | `9 of 9` | `9 of 9` |
| Store apps with per-command permission list | `5 of 9` | `9 of 9` | `9 of 9` | `9 of 9` | `9 of 9` |
| Store apps taking Worker source from web layer | `3 of 9` | `0 of 9` | `0 of 9` | `0 of 9` | `0` |
| Store apps asking GitHub for classic scopes | not measured | `0 of 9` | `0 of 9` | `0 of 9` | `0` |
| Engines with free Linux shell | `6 of 9` | `9 of 9` | `9 of 9` | `9 of 9` | `9 of 9` |
| Native command definitions and distinct names | `111, 67` | `114, 62` | `64, 54` | `64, 54` | one shared set |
| Non-blank native Rust lines in store apps | not measured | `10765` | `9374` | `9374` | lower |
| Store apps with own sign-in listener | `8 of 9` | `0 of 9` | `0 of 9` | `0 of 9` | `0` |
| Source files with own AI-client list | `51` in `15` repos | `16` in `10` repos | `16` in `10` repos | `17` in `10` repos (mostly `dist`/generated) | single catalog |
| Distinct MCP protocol version sets across engines | not measured | `6` | `4` | `1` | `1` |
| Engines publishing bare sign-in metadata | `3 of 9` | `0 of 9` | `0 of 9` | `0 of 9` | `0` |
| Product repos calling shared CI standard | not measured | `16 of 18` | `16 of 18` | `16 of 18` | `18 of 18` |
| Shared CI pins across every repo | `2` | `36 at 0719662` | `36 at 0719662` | `36 at 0719662` | `1 pin` |
| Cron triggers declared across engines | not measured | `5` | `6` | `5` | `5` or fewer |
| Product repos on `character-kit` | `0 of 18` | `18 of 18` | `18 of 18` | `18 of 18` | `18 of 18` |

## Tracking

- **Features & Priority Board**: [Project Board #43](https://github.com/orgs/Colorado-Startups/projects/43)
- **Wave G, Wave H & `v1.1.8` Complete**: [PR #54](https://github.com/Colorado-Startups/character-kit/pull/54) (`v1.1.8`, `gh_store_lock`, issue `#53` closed), [PR #52](https://github.com/Colorado-Startups/character-kit/pull/52) (`v1.1.7`), [`assistwen#64`](https://github.com/Colorado-Startups/assistwen/pull/64) (`version_sets: 1`), `9/9` `/app`, `9/9` `/worker`, `9/9` `/pack`, `5` crons
- **Wave F Complete**: `9/9` Store apps adopted `tauri-plugin-character-kit` (`0` direct `keyring`, `64` commands, `9374` Rust LOC; [#49](https://github.com/Colorado-Startups/character-kit/issues/49) closed)
- **Wave E Complete**: [PR #47](https://github.com/Colorado-Startups/character-kit/pull/47) (`v1.1.6`), `1` Store canary PR, [`guildalf#47`](https://github.com/Colorado-Startups/guildalf/pull/47), [`perkules#25`](https://github.com/Colorado-Startups/perkules/pull/25)
- **Track 6C Complete**: [PR #43](https://github.com/Colorado-Startups/character-kit/pull/43) (`v1.1.4`, `4ba5c35`), [`perkules#24`](https://github.com/Colorado-Startups/perkules/pull/24), and `3` Store app PRs (`0/9` listeners)
- **Phase 5 Complete**: [PR #39](https://github.com/Colorado-Startups/character-kit/pull/39) (`pin/` schema)
- **Phase 1a-1c Complete**: PRs `#13`, `#16`, `#17`, `#18`, `#20`, `#21`, `#23`, `#24`, `#25`
- **Bugs, Fixes & Spikes**: [Repository Issues](https://github.com/Colorado-Startups/character-kit/issues) (`0` open)
- **Repository Standard**: [README.md](https://github.com/Colorado-Startups/character-kit/blob/main/README.md)
