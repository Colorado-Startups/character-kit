# The Written Standard

Every character app follows the same first-run flow, token custody boundary, digest-bound approval gate, native command interface, and AI-client registry rules.

## First-Run Skeleton Order

```mermaid
stateDiagram-v2
  direction LR
  state "Themed App Entry" as Open
  state "Sample Mode (No Accounts)" as Demo
  state "1 Connect AI" as AI
  state "2 GitHub" as GH
  state "3 Cloudflare" as CF
  state "4 Pairing Check" as Pair
  state "5 Play" as Play
  [*] --> Open
  Open --> AI: start setup
  Open --> Demo: try first
  Demo --> AI
  AI --> GH: AI clients saved
  GH --> CF: private repo seeded
  CF --> Pair: Worker deployed
  Pair --> Play: first real AI call received
  Play --> [*]
```

- Every step completes only on a verified real result, never on a button click alone.
- Sample mode lets store reviewers and evaluators test the app with zero external accounts.

## Token Custody & Digest-Bound Approval Gate

```mermaid
sequenceDiagram
  autonumber
  participant User as Buyer
  participant Web as Game Web Layer
  participant Rust as Kit Native Shell
  participant Key as OS Keychain
  participant CF as Cloudflare
  User->>Web: Start Cloudflare connect
  Web->>Rust: cf_connect
  Rust->>CF: Browser PKCE S256 -> 127.0.0.1 loopback
  CF-->>Rust: Authorization code
  Rust->>Key: Store token (never returned to Web)
  Rust-->>Web: Account names only
  Web->>Rust: cf_deploy (no worker_js accepted)
  Rust->>Rust: Verify embedded bundle hash + account limits
  Rust->>User: Approval window with SHA-256 payload digest
  User->>Rust: Confirm digest
  Rust->>CF: Deploy verified Worker bundle
```

| Security Rule | Enforcement |
|---|---|
| No Worker source from web layer | Deploy only the embedded bundle shipped inside the app after verifying its manifest hash |
| Digest covers execution payload | SHA-256 digest covers bundle hash, target account, script name, bindings, and secret names |
| Gated operations | Deploy, delete, secret updates, and repo creation all require native approval |
| Fixed host allowlist | `http_request` bridge accepts only build-time allowlisted hosts |
| Per-command permissions | Every app defines a `build.rs` command manifest and dedicated approval-window capability |

## Unified Native Command Set

| Group | Shared Commands |
|---|---|
| Secrets | `secret_has`, `secret_set`, `secret_delete`, `secret_clear_all`, `secret_get` (readable subset only) |
| Approval | `approve_ready`, `approve_answer` |
| Cloudflare | `cf_connect`, `cf_disconnect`, `cf_accounts`, `cf_deploy`, `cf_set_secrets`, `cf_remove` |
| GitHub | `gh_device_start`, `gh_device_poll`, `gh_disconnect`, `gh_orgs`, `gh_create_repo` |
| Other OAuth | `oauth_loopback_start`, `oauth_loopback_wait` |
| Web & Files | `http_request`, `fetch_public_https`, `save_download` |
| Progress | `state_load`, `state_save` |

## Shared Game Base & 8-Domain Non-PRC OSS Creative Stack

Every game app shares `packages/game/`, `registry/oss-stack.json`, and `conformance/game.mjs` (`$0` permissive OSS defaults; optional third-party BYO and `<$10M` community-capped adapters ship with `enabledByDefault: false`).

| Domain / Layer | `$0` OSS Defaults & Shared Modules | Optional Paid / Capped (`enabledByDefault: false`) | Gates & Conformance |
|---|---|---|---|
| **Game Runtime** (`packages/game/`) | `createGameSession`, `createQuestEngine`, `createBossAuditEngine`, `createProceduralSfx`, `createStageController` (`hero`, `orbit`, `inspect`), `createGameMcpTools` | None | `runGameConformance` (`conformance/game.mjs`) checks `/health`, SEP-2127 server card, XP/level, `dryRun`/auth isolation |
| **Stage CSP & GLB** (`packages/game/`) | `DEFAULT_STAGE_CSP`, `assertStrictCspHtml`, `validateGlbBuffer`, `inspectGlbSummary` | None | Zero inline scripts, HTML5/SVG parser checks, single-buffer GLB budget (`no` external URIs or images) |
| `1. game-design` | `godot-mcp` (MIT), `bevy` (MIT/Apache-2.0), `rapier-physics` (Apache-2.0) | None | Non-PRC `excludedModelTokens` + `23` `PRC_BLOCKED_DOMAINS` |
| `2. character-3d` | `blender-3d` (GPL-3.0+), `shap-e-mit` (MIT), `gltf-transform` (MIT), `meshoptimizer` (MIT), `ktx2-basis` (Apache-2.0) | `meshy3d` (BYO key, disabled) | `validateOssStackRegistry`, HTTPS-only `docUrl` |
| `3. rigging-animation` | `blender-rigify` (GPL-3.0+) | None | `validateOssModelList` |
| `4. images-pbr` | `comfyui-flux-schnell` (Apache-2.0), `material-maker` (MIT) | None | Excludes non-commercial `flux-1-dev` |
| `5. videos-cutscenes` | `comfyui-mochi-1` (Apache-2.0), `ffmpeg-webcodecs` (LGPL-2.1+) | `ltx-video`, `ltx-2` (`<$10M` cap, disabled) | Opt-in `allowCommunityCapped` required |
| `6. web-3d-interactivity` | `threejs-webgl` (MIT), `babylonjs-webgpu` (Apache-2.0), `playcanvas-engine` (MIT) | None | Strict CSP + WebGL/WebGPU fallback |
| `7. vector-2d-ui` | `pixijs-2d` (MIT), `rive-oss-runtime` (MIT), `thorvg-lottie` (MIT) | `riveEditor` (BYO, disabled) | Pure ESM frozen catalog exports |
| `8. audio-voice-sfx` | `kokoro-webaudio` (Apache-2.0), `chatterbox-tts` (MIT), Web Audio SFX | `elevenLabs`, `suno` (BYO, disabled) | Excludes `piper1-gpl` and PRC hosts |
