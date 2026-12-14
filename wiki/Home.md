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
| `#2` | Wiki mirror & visual docs sync | ✅ Done | `.github/workflows/wiki.yml` live (`run 49209139306`), synced with `wiki/` |
| `#3` | Phase 1b: `tauri-plugin-character-kit` (`25` cmds) & 3-OS `sample-app` | ✅ Done | PRs `#20` (`a715770`), `#21` (`502ff24`); `68` crate Rust + `3-OS` CI green |
| `#4` | Phase 1c: Shared build workflows, Spike `#3` & Linken canary | ✅ Done | PRs `#23`, `#24`, `#25`; `v0.1.0-alpha.1` + Linken canary merged |
| `#5` | Phase 3 (Parallel): Worker `/mcp`, Pack, Registry & Conformance | ✅ Done | PRs `#27`, `#28`, `#29`, `#30`; `/mcp` + SEP-2127 cards, `--openai-zip`, `registry/ai-clients.json`, MCP `<= 10 ms` CPU |
| `#6` | Phase 2: Setup UI (`packages/app/`, `packages/connect/`) & Guildalf canary | 🔄 Active | PR `#31` merged (`packages/app/` + `packages/connect/`); next `v1.1.0` OIDC (`Q5`) & Guildalf canary |
| `#7` | Phase 4: 5-step conformance & 7-app rollout (Wave 1 + Wave 2) | ⏳ Planned | `9/9` on skeleton & `<= 5` crons |
| `#8` | Phase 5: 9 free Linux OSS shells, thin wrappers & `product.lock` | ⏳ Planned | `9/9` Linux apps + unified CI pin |

## Wiki Map

| Page | Covers |
|---|---|
| [[Architecture]] | Target layout, 3-layer boundary, and the Seven-Sites platform seam |
| [[Standard]] | 5-step first-run skeleton, token custody, digest approval gate, native commands |
| [[Roadmap]] | Priority queue, Phase 1 slices, donor harvest, spikes, and locked decisions `Q1`-`Q5` |

## Measured Family Baseline (`tools/family-report.mjs`)

Read across 40 clones at `origin/main` on 2026-12-13.

| Measure | Baseline | Target |
|---|---:|---:|
| Store apps and paired engines | 9, 9 | 9, 9 |
| Store apps with own sign-in listener | 8 of 9 | 0 |
| Source files with own AI-client list | 51 in 15 repos | 1 source |
| Native command definitions and distinct names | 111, 67 | one shared set |
| Store apps with per-command permission list | 5 of 9 | 9 of 9 |
| Store apps taking Worker source from web layer | 3 of 9 | 0 |
| Engines with free Linux shell | 6 of 9 | 9 of 9 |
| Product repos on `character-kit` | 0 of 18 | 18 of 18 |

## Tracking

- **Features & Priority Board**: [Project Board #43](https://github.com/orgs/Colorado-Startups/projects/43)
- **Phase 1a Complete**: [PR #13](https://github.com/Colorado-Startups/character-kit/pull/13), [PR #16](https://github.com/Colorado-Startups/character-kit/pull/16), [PR #17](https://github.com/Colorado-Startups/character-kit/pull/17), [PR #18](https://github.com/Colorado-Startups/character-kit/pull/18)
- **Phase 1b Complete**: [PR #20](https://github.com/Colorado-Startups/character-kit/pull/20) (`tauri-plugin-character-kit`), [PR #21](https://github.com/Colorado-Startups/character-kit/pull/21) (`sample-app` 3-OS CI)
- **Phase 1c Complete**: [PR #23](https://github.com/Colorado-Startups/character-kit/pull/23) (`store-build`, `linux-build`, `release`), [PR #24](https://github.com/Colorado-Startups/character-kit/pull/24) (`store/templates`, `policy-check.mjs`), [PR #25](https://github.com/Colorado-Startups/character-kit/pull/25) (`bump-plan.mjs`, `bump.yml`), Linken canary merged
- **Bugs, Fixes & Spikes**: [Repository Issues](https://github.com/Colorado-Startups/character-kit/issues)
- **Repository Standard**: [README.md](https://github.com/Colorado-Startups/character-kit/blob/main/README.md)
