# Consolidation Roadmap

Work proceeds in six phases so each shared layer proves itself on a canary app before rolling out across all 18 product repositories.

```mermaid
flowchart LR
  P0["Phase 0: Foundations"] --> P1["Phase 1: Native Shell (Linken Canary)"]
  P1 --> P2["Phase 2: Setup UI (Guildalf Canary)"]
  P0 --> P3["Phase 3: Worker Base (/mcp)"]
  P1 --> P4["Phase 4: 7-App Rollout"]
  P2 --> P4
  P3 --> P4
  P4 --> P5["Phase 5: One Shell & Pins"]
```

## Phase Plan

| Phase | Scope | Canary | Key Exit Criteria |
|---|---|---|---|
| **0. Foundations** | Repo, standard, `family-report.mjs`, Project Board #43, Wiki, Spikes | `character-kit` | Board & Wiki active, Issue `#8` closed, Spikes `#4` and `#5` measured |
| **1. Native Shell** | `character-kit-core`, `tauri-plugin-character-kit`, `store-build.yml`, `linux-build.yml`, `sample-app` | Linken App | All Linken tests green, `.pkg` and MSIX built, kit tagged `v1.0.0` |
| **2. Setup UI** | `@colorado-startups/character-kit`, single `registry/ai-clients.json`, Step 4 pairing check | Guildalf App | Guildalf parity green, zero `worker_js` overrides, zero classic scopes |
| **3. Worker Base** | Shared `/mcp` handler, gates, security headers, auth modes, conformance CI | Linken + Guildalf Workers | Official MCP conformance passes in CI within free-plan CPU budget |
| **4. 7-App Rollout** | Wave 1 (`webseidon`, `assistwen`, `leaderbeard`, `legallas`), Wave 2 (`calendriel`, `perkules`, `resourzeus`) | All 9 pairs | 9 of 9 pass skeleton conformance, ACLs, and <= 5 cron triggers total |
| **5. One Shell & Pins** | Thin store wrappers, free Linux builds for all 9, unified `product.lock` + checker | All 18 repos + hubs | 18 of 18 on `character-kit`, 9 of 9 Linux OSS builds, 1 shared CI pin |

## Best-of-Breed Harvest Summary

| Shared Layer | Primary Donor Apps |
|---|---|
| Native Shell (Rust) | Linken (OAuth, Cloudflare, bundle), Guildalf (approval gate, ACLs, secrets), Assistwen (testable OAuth, DNS-pinned bridge, file cap), Perkules (D1 migrations), Webseidon (static assets, org paging, saved state), Leaderbeard & Resourzeus (keychain guards) |
| Setup UI (TypeScript) | Guildalf (client bundles, ZIP, PNG, quests, TOML config writer), Linken (wizard, arm delay, text-only DOM, type-strip build), Legallas (typed IPC, real-result quest rule), Assistwen (a11y, sample mode), Webseidon (resume) |
| Worker Base (`/mcp`) | Legallas (gates, headers, OAuth 2.1, audit), Perkules (version negotiation, structured errors), Linken (official SDK handler, fake runtime), Calendriel (server card, HMAC links), Resourzeus (resources), Assistwen (tool scope gate) |
| Build & Store CI | Linken (`store-build.yml`), Legallas (signed gate, SBOM), Webseidon (`linux-build.yml`, npm provenance), Guildalf (store policy tests & docs), Leaderbeard (release preflight) |

## Phase 0 Empirical Spikes

| Issue | Question | Outcome Criterion |
|---|---|---|
| `#5` | Does the official MCP SDK fit inside the 10 ms Cloudflare Workers free CPU budget? | Measure cold and warm `initialize`, `tools/list`, `tools/call` CPU time |
| `#4` | Can a `runFullTrust` Windows MSIX bind and answer `127.0.0.1` loopback requests? | Verify on `windows-latest` public runner with signed test MSIX |
| `#3` | Does Dependabot `multi-ecosystem-groups` group Cargo + npm git-tag updates? | Tested cleanly against Phase 1 prerelease alpha tags (`release tags` ruleset preserved) |
