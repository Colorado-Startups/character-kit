# Character Kit Wiki

Shared base of the nine Colorado Startups character apps (`Apache-2.0`). Each app delivers one business function as a game while sharing the setup plumbing, native security shell, Worker `/mcp` endpoint, and release automation.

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

## Wiki Map

| Page | Covers |
|---|---|
| [[Architecture]] | Planned directory layout, 3-layer app boundary, and seven-sites platform seam |
| [[Standard]] | 5-step first-run skeleton, token custody, digest-bound approval gate, native commands, and AI-client registry |
| [[Roadmap]] | Phases 0 through 5 execution order, donor harvest ledger, and empirical verification spikes |

## Measured Family Baseline (`tools/family-report.mjs`)

Read across 40 clones at `origin/main` on 2026-12-12.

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

- **Features & Phase Cards**: [Project Board #43](https://github.com/orgs/Colorado-Startups/projects/43)
- **Bugs, Fixes & Empirical Spikes**: [Repository Issues](https://github.com/Colorado-Startups/character-kit/issues)
- **Repository Standard**: [README.md](https://github.com/Colorado-Startups/character-kit/blob/main/README.md)
