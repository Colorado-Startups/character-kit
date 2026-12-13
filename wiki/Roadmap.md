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
| **0. Foundations** | Repo, standard, `family-report.mjs`, Project Board #43, Wiki, Spikes | `character-kit` | Board and Wiki active. Issue `#8` closed. Spikes `#4` and `#5` measured (`#3` runs in Phase 1). |
| **1. Native Shell** | `character-kit-core`, `tauri-plugin-character-kit`, `store-build.yml`, `linux-build.yml`, `sample-app` | Linken App | All Linken tests green, `.pkg` and MSIX built, kit tagged `v1.0.0` |
| **2. Setup UI** | `@colorado-startups/character-kit`, single `registry/ai-clients.json`, Step 4 pairing check | Guildalf App | Guildalf parity green, zero `worker_js` overrides, zero classic scopes |
| **3. Worker Base** | Shared `/mcp` handler, gates, security headers, auth modes, conformance CI | Linken + Guildalf Workers | Official MCP conformance passes in CI within free-plan CPU budget |
| **4. 7-App Rollout** | Wave 1 (`webseidon`, `assistwen`, `leaderbeard`, `legallas`). Wave 2 (`calendriel`, `perkules`, `resourzeus`). | All 9 pairs | All 9 pass skeleton conformance and ACLs. Total crons drop to 5 or fewer. |
| **5. One Shell & Pins** | Thin store wrappers. Free Linux builds for all 9. Unified `product.lock` and checker. | All 18 repos and hubs | 18 of 18 repos on `character-kit`. 9 of 9 Linux builds. One shared CI pin. |

## Best-of-Breed Harvest Summary

| Shared Layer | Primary Donor Apps |
|---|---|
| Native Shell (Rust) | Linken (OAuth, Cloudflare, bundle). Guildalf (approval, ACLs, secrets). Assistwen (testable OAuth, DNS bridge). Perkules (D1). Webseidon (assets, orgs, state). Leaderbeard and Resourzeus (keychain guards). |
| Setup UI (TypeScript) | Guildalf (client bundles, ZIP, PNG, quests, TOML). Linken (wizard, arm delay, DOM, build). Legallas (IPC, real-result rule). Assistwen (a11y, sample mode). Webseidon (resume). |
| Worker Base (`/mcp`) | Legallas (gates, headers, OAuth 2.1, audit). Perkules (versions, errors). Linken (SDK handler, fake runtime). Calendriel (server card, HMAC). Resourzeus (resources). Assistwen (scope gate). |
| Build & Store CI | Linken (`store-build.yml`). Legallas (signed gate, SBOM). Webseidon (`linux-build.yml`, npm provenance). Guildalf (policy tests, docs). Leaderbeard (release preflight). |

## Phase 0 Empirical Spikes

| Issue | Question | Outcome Criterion |
|---|---|---|
| `#5` | Does the official MCP SDK fit inside the 10 ms Cloudflare Workers free CPU limit (Cloudflare limits page, read 2026-12-12)? | Measure cold and warm `initialize`, `tools/list`, and `tools/call` CPU time. |
| `#4` | Can a `runFullTrust` Windows MSIX bind and answer `127.0.0.1` loopback requests? | Verify on `windows-latest` public runner with a signed test MSIX. |
| `#3` | Does Dependabot `multi-ecosystem-groups` group Cargo and npm git-tag updates? | Verify on Phase 1 prerelease tags while keeping the `release tags` ruleset intact. |
