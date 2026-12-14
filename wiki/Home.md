# Character Kit Wiki

Shared base of the nine Colorado Startups character apps (`Apache-2.0`). Each app delivers one business function as a game while sharing setup plumbing, native security, Worker `/mcp`, and release automation.

```mermaid
flowchart TB
  K["character-kit (Apache-2.0)"]
  K --> N["Native Shell (Rust core + Tauri plugin)"]
  K --> U["Setup UI (TS modules + 1 AI-client list)"]
  K --> W["Worker Base (/mcp + gates + auth modes)"]
  K --> B["Build & Store (store-build, linux-build, pins)"]
  N --> S["9 Private Store Apps (Mac & Windows)"]
  U --> S
  B --> S
  N --> L["9 Free Linux OSS Apps"]
  U --> L
  B --> L
  W --> E["9 Public Engines + In-House Hubs"]
  B --> E
  classDef violet fill:#7C3AED,color:#fff,stroke:#6D28D9;
  classDef cobalt fill:#2563EB,color:#fff,stroke:#1e40af;
  classDef amber fill:#D97706,color:#fff,stroke:#B45309;
  classDef emerald fill:#059669,color:#fff,stroke:#047857;
  class K violet;
  class N,U,W,B cobalt;
  class S amber;
  class L,E emerald;
```

## Execution Priority & Live Progress

| Order | Item | Status | Evidence |
|---:|---|---|---|
| `#0` | Phase 0: Foundations, Spikes `#4` & `#5`, Bug `#8`, Decisions `Q1`-`Q5` | ✅ Done | PRs `#6`, `#7`, `#9`, `#10`, `#14`; MSIX `200`; MCP `1.29-2.14 ms` |
| `#1` | Phase 1a: `character-kit-core` (`9/9` modules: `1a.1`-`1a.4`) | ✅ Done | PRs `#13`, `#16`, `#17`, `#18`, `#26` (`65` core Rust tests green) |
| `#2` | Wiki mirror & visual docs sync | ✅ Done | `.github/workflows/wiki.yml` synced automatically from `wiki/` |
| `#3` | Phase 1b: `tauri-plugin-character-kit` (`25` cmds) & 3-OS `sample-app` | ✅ Done | PRs `#20` (`a715770`), `#21` (`502ff24`); `68` crate Rust + `3-OS` CI green |
| `#4` | Phase 1c: Shared build workflows, Spike `#3` & Linken canary | ✅ Done | PRs `#23`, `#24`, `#25`, `#37` (`store-build.yml`); `v1.1.1` (`49aae77`) |
| `#5` | Phase 3 (Parallel): Worker `/mcp`, Pack, Registry & Conformance | ✅ Done | PRs `#27`, `#28`, `#29`, `#30`; `/mcp` + SEP-2127 cards, `--openai-zip`, `registry/ai-clients.json`, MCP `<= 10 ms` CPU |
| `#6` | Phase 2: Setup UI (`packages/app/`, `packages/connect/`) & Guildalf canary | ✅ Done | PR `#31` + `v1.1.1`; npm `@colorado-startups/character-kit` & Trusted Publisher (`release.yml` + `NPM_OIDC_ENABLED=true`) live (`Q5`) |
| `#7` | Phase 4: `9/9` Store Apps on `character-kit` & `store-build.yml` | ✅ Done | All `9` Store apps migrated; all `9/9` Cloudflare OAuth PKCE clients `Public` + `Verified` (`9/9` DNS TXT live) & `4/4` `Iv23li` GitHub Apps set (`Q4`); `1` store repo defers `ci-standard.yml` |
| `#8` | Phase 5: `9/9` Free Linux OSS Shells, Pin Schema & Family Alignment | ✅ Done | [`legallas#235`](https://github.com/Colorado-Startups/legallas/pull/235), [`assistwen#59`](https://github.com/Colorado-Startups/assistwen/pull/59), and [`linken#282`](https://github.com/Colorado-Startups/linken/pull/282) merged (`9/9` Linux OSS engines). [PR #39](https://github.com/Colorado-Startups/character-kit/pull/39) extended `pin/`, and `11/11` canonical `product.lock` consumers pass `pin/check.mjs`. `0/9` engines publish bare OAuth protected-resource metadata ([`guildalf#43`](https://github.com/Colorado-Startups/guildalf/pull/43), [`leaderbeard#27`](https://github.com/Colorado-Startups/leaderbeard/pull/27), [`perkules#22`](https://github.com/Colorado-Startups/perkules/pull/22)). `1` shared Bastion CI pin covers `36` workflow callers at `0719662`. |

## Track 6 Remaining Work (Unblocked Post-Q4/Q5)

```mermaid
flowchart LR
  T6A["6A: Assistwen CF Fallback,<br/>Perkules/Webseidon Win Verify<br/>& v1.1.2 OIDC Validation"] --> T6B["6B: Adopt @colorado-startups/character-kit<br/>6 JS Engines (12->18), 51->1 Client Lists,<br/>7->1 MCP Version Sets"]
  T6B --> T6C["6C: Thin Store Wrappers<br/>7/9 Listeners -> 0/9 Plugin"]
  T6C --> T6E["6E (Q6): Apple U9VQ794NK3<br/>+ 3 MS Partner Center Reservations"]
```

| Order | Track | Current (`family-report.mjs`) | Goal |
|---:|---|---|---|
| `1` | **6A. Post-Q4/Q5 Verify & OIDC (`v1.1.2`)** | `assistwen-pro#41` fallback + `perkules-pro`/`webseidon-pro` MSIX + `v1.1.2` tag | Validate npm Trusted Publisher before Dec 16, 2026 |
| `2` | **6B. npm Kit, Registry & MCP Unification** | `12/18` on kit, `51` client lists (`15` repos), `7` MCP version sets | `18/18` on kit, `1` registry, `1` MCP version set |
| `3` | **6C. Thin Store Wrappers** | `7/9` Store apps have custom sign-in listeners (`11,071` Rust lines) | `0/9` custom listeners via `tauri-plugin-character-kit` |
| `4` | **6D. Remaining CI Standard** | `16/18` on Bastion `ci-standard.yml` (`legallas-pro#362` deferred) | `18/18` once upstream Bastion tags `>= feedd40` |
| `5` | **6E. Store Portals (`Q6` Owner Gate)** | Apple `U9VQ794NK3` Pending; MS Partner Center `6/9` apps | Signed Mac `.pkg` + `9/9` Store submissions |

## Governance Baseline (`19/19` Boards & Wikis Live)

All `19` repositories (`character-kit`, `9` OSS engines, `9` `-pro` Store apps) carry initialized GitHub Wikis and dedicated Project V2 boards synced to these tracks.

## Wiki Map

| Page | Covers |
|---|---|
| [[Architecture]] | Target layout, 3-layer boundary, and the Seven-Sites platform seam |
| [[Standard]] | 5-step first-run skeleton, token custody, digest approval gate, native commands |
| [[Roadmap]] | Priority queue, Phase 1 slices, spikes, and locked decisions (`Q1`-`Q5`) |

## Measured Family Progress (`tools/family-report.mjs`)

Read across `41` clones at `origin/main` on 2026-12-14 after Phases 1 to 5 rollout PRs merged.

| Measure | Baseline (2026-12-13) | Today (2026-12-14) | Target |
|---|---:|---:|---:|
| Store apps and paired engines | `9, 9` | `9, 9` | `9, 9` |
| Store apps with per-command permission list | `5 of 9` | `9 of 9` | `9 of 9` |
| Store apps taking Worker source from web layer | `3 of 9` | `0 of 9` | `0` |
| Store apps asking GitHub for classic scopes | not measured | `0 of 9` | `0` |
| Engines with free Linux shell | `6 of 9` | `9 of 9` | `9 of 9` |
| Native command definitions and distinct names | `111, 67` | `114, 62` | one shared set |
| Non-blank native Rust lines in store apps | not measured | `11071` | lower |
| Store apps with own sign-in listener | `8 of 9` | `7 of 9` | `0` |
| Source files with own AI-client list | `51` in `15` repos | `51` in `15` repos | `1` source (Track 6B via `@colorado-startups/character-kit`) |
| Distinct MCP protocol version sets across engines | not measured | `7` | `1` |
| Engines publishing bare sign-in metadata | `3 of 9` | `0 of 9` | `0` |
| Product repos calling shared CI standard | not measured | `16 of 18` | `18 of 18` |
| Shared CI pins across every repo | `2` (`feedd40` / `0719662`) | `36 at 0719662` (`1 pin`) | `1 pin` |
| Cron triggers declared across engines | not measured | `5` | `5` or fewer |
| Product repos on `character-kit` | `0 of 18` | `12 of 18` | `18 of 18` |

## Tracking

- **Features & Priority Board**: [Project Board #43](https://github.com/orgs/Colorado-Startups/projects/43)
- **Phase 1a Complete**: [PR #13](https://github.com/Colorado-Startups/character-kit/pull/13), [PR #16](https://github.com/Colorado-Startups/character-kit/pull/16), [PR #17](https://github.com/Colorado-Startups/character-kit/pull/17), [PR #18](https://github.com/Colorado-Startups/character-kit/pull/18)
- **Phase 1b Complete**: [PR #20](https://github.com/Colorado-Startups/character-kit/pull/20) (`tauri-plugin-character-kit`), [PR #21](https://github.com/Colorado-Startups/character-kit/pull/21) (`sample-app` 3-OS CI)
- **Phase 1c Complete**: [PR #23](https://github.com/Colorado-Startups/character-kit/pull/23) (`store-build`, `linux-build`, `release`), [PR #24](https://github.com/Colorado-Startups/character-kit/pull/24) (`store/templates`, `policy-check.mjs`), [PR #25](https://github.com/Colorado-Startups/character-kit/pull/25) (`bump-plan.mjs`, `bump.yml`), Linken canary merged
- **Phase 5 Complete**: [PR #39](https://github.com/Colorado-Startups/character-kit/pull/39) (`pin/` schema)
- **Bugs, Fixes & Spikes**: [Repository Issues](https://github.com/Colorado-Startups/character-kit/issues)
- **Repository Standard**: [README.md](https://github.com/Colorado-Startups/character-kit/blob/main/README.md)
