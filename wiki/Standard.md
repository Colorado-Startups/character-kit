# The Written Standard

Every Hero Agent app follows the same first-run flow, token custody boundary, digest-bound approval gate, native command interface, and AI-client registry rules.

## First-Run Skeleton Order

Apps default to a 4-step single-login Cloudflare onboarding flow (`requiresGithub: false`). GitHub remains an optional Step 2 when enabled by `requiresGithub: true` or buyer opt-in (`githubOptIn: true`).

```mermaid
stateDiagram-v2
  direction LR
  state "Themed App Entry" as Open
  state "Sample Mode (No Accounts)" as Demo
  state "1 Connect AI" as AI
  state "Optional: GitHub" as GH
  state "2 Cloudflare" as CF
  state "3 Pairing Check" as Pair
  state "4 Play" as Play
  [*] --> Open
  Open --> AI: start setup
  Open --> Demo: try first
  Demo --> AI
  AI --> CF: AI clients saved (default)
  AI --> GH: requiresGithub or opt-in
  GH --> CF: private repo seeded
  CF --> Pair: Worker deployed
  Pair --> Play: first real AI call received
  Play --> [*]
```

- Every step completes only on a verified real result, never on a button click alone.
- When GitHub is skipped, `'github'` is omitted from active steps rather than fabricating completion.
- Sample mode lets store reviewers and evaluators test the app with zero external accounts.

### Cloudflare OAuth Scopes

Verified against live `GET /client/v4/oauth/scopes` on `2026-12-29` (`414` total scopes). Public PKCE clients register optional scopes in `optional_scopes` (GA `2026-08-20`), allowing buyers to decline them under **Edit Permissions**.

| Scope ID | Category | Default | Purpose |
|---|---|---|---|
| `account-settings.read` | `account_and_billing` | Required | Read account IDs and settings for deploy target selection |
| `workers-scripts.admin` | `developer_platform` | Required | Create, deploy, inspect, and remove Workers scripts and secrets |
| `d1.read` | `developer_platform` | Optional | List D1 databases and query schema or metadata |
| `d1.write` | `developer_platform` | Optional | Create D1 databases and apply bundled migrations |
| `artifacts.read` | `other` | Optional | Read Cloudflare Artifacts repositories |
| `artifacts.write` | `other` | Optional | Create and write Cloudflare Artifacts repositories |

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
| Cloudflare | `cf_connect`, `cf_disconnect`, `cf_accounts`, `cf_deploy`, `cf_deploy_room`, `cf_set_secrets`, `cf_remove` |
| GitHub | `gh_device_start`, `gh_device_poll`, `gh_disconnect`, `gh_orgs`, `gh_create_repo` |
| Hugging Face | `hf_connect`, `hf_disconnect`, `hf_whoami`, `hf_check_gated_models`, `hf_create_space`, `hf_upload_space` (PKCE S256, `__character_kit_hf_token` keychain custody, redirects disabled, Wax Seal approval + TOCTOU visibility re-check) |
| Other OAuth | `oauth_loopback_start`, `oauth_loopback_wait` |
| Web & Files | `http_request`, `fetch_public_https`, `save_download` |
| Progress | `state_load`, `state_save` |
| Entitlements | `iap_catalog`, `iap_entitlements`, `iap_purchase`, `iap_restore` |
| Direct Desk | `character_desk_chat` (requires explicit `5.1.2(i)` consent for cloud BYOK; loopback Ollama at `127.0.0.1`) |
| Post-Quantum Auth & Passkeys | `pq_auth_start_login`, `pq_auth_session_status`, `pq_auth_logout`, `pq_auth_fetch_authenticated`, `pq_passkey_available`, `pq_passkey_register`, `pq_passkey_authenticate` (`pq-auth-native` / `pq-auth-tauri` `v0.2.0` behind optional `pq-auth` Cargo feature, `default = ["pq-auth"]`, stubbed under `--no-default-features`; `cf_deploy_room` `pqAuthSeam` native-only wiring; desktop `127.0.0.1` loopback PKCE; iOS `ASWebAuthenticationSession` + `ASAuthorizationController` + Protected Data Store; allowlisted HTTPS proxy only) |

## Shared Game Base & 8-Domain Non-PRC OSS Creative Stack

Every game app shares `packages/game/`, `registry/oss-stack.json`, and `conformance/game.mjs` (`$0` permissive OSS defaults; optional third-party BYO and community-capped adapters ship with `enabledByDefault: false`).

| Domain / Layer | `$0` OSS Defaults & Shared Modules | Optional Paid / Capped (`enabledByDefault: false`) | Gates & Conformance |
|---|---|---|---|
| **Game Runtime & Arena** (`packages/game/`) | `createGameSession`, `createQuestEngine`, `createBossAuditEngine`, `createStageViewerAdapter` (click-to-load Three.js/WebGL `.glb` + Canvas 2D fallback), `createGameAudioBus` (procedural SFX + same-origin clips), `createTriageDeck`, `createApprovalSeal` (Wax Seal SHA-256 + 10s recall), Light/Dark toggle, `createGameMcpTools` | None | `runGameConformance` (`conformance/game.mjs`) checks `/health`, SEP-2127 server card, XP/level, `dryRun`/auth isolation, `stageViewer` fallback, and arena gates |
| **Stage CSP & GLB** (`packages/game/`, `packages/scaffold/`) | `DEFAULT_STAGE_CSP` (`img-src 'self' data: blob:; media-src 'self';`), `assertStrictCspHtml`, `validateGlbBuffer`, `inspectGlbSummary`, `character-npc.schema.json` `CK-9` 3-movement modes (`NPC_MOVEMENT_MODES`: `greeting`, `dance`, `battle`, `defaultMovement`, `movements`), headless `scripts/blender-export-glb.py` (`export_draco_mesh_compression_enable=False`) | None | Zero inline scripts, HTML5/SVG parser checks, single-buffer GLB budget (`no` external URIs or images) |
| `1. game-design` | `godot-mcp` (MIT), `bevy` (MIT/Apache-2.0), `rapier-physics` (Apache-2.0) | None | Non-PRC `excludedModelTokens` + `23` `PRC_BLOCKED_DOMAINS` |
| `2. character-3d` | `blender-3d` (GPL-3.0+), `blender-mcp` (GPL-3.0+), `gltf-transform` (MIT), `meshoptimizer` (MIT), `ktx2-basis` (Apache-2.0), `shap-e-mit` (MIT, deprecated) | `meshy3d` (BYO key, disabled) | `validateOssStackRegistry`, HTTPS-only `docUrl` |
| `3. rigging-animation` | `blender-rigify` (GPL-3.0+) | None | `validateOssModelList` |
| `4. images-pbr` | `comfyui-flux2-klein-4b` (Apache-2.0), `material-maker` (MIT), `comfyui-flux-schnell` (Apache-2.0, deprecated) | `briaFibo2` (`<$2M` cap, `2,000` free calls/mo with card, `$0.04`/call overage, disabled) | Excludes non-commercial `flux-1-dev` |
| `5. videos-cutscenes` | `comfyui-mochi-1` (Apache-2.0), `ffmpeg-webcodecs` (LGPL-2.1+) | `ltx-video`, `ltx-2.5` (`<$10M` cap, disabled; `ltx-2` deprecated) | Opt-in `allowCommunityCapped` required |
| `6. web-3d-interactivity` | `threejs-webgl` (MIT), `babylonjs-webgpu` (Apache-2.0), `playcanvas-engine` (MIT) | None | Strict CSP + WebGL/Canvas 2D fallback |
| `7. vector-2d-ui` | `pixijs-2d` (MIT), `rive-oss-runtime` (MIT), `thorvg-lottie` (MIT) | `riveEditor` (BYO, disabled) | Pure ESM frozen catalog exports; WebKit `< 15.4` safe (`Issue #78`) |
| `8. audio-voice-sfx` | `kokoro-webaudio` (Apache-2.0), `chatterbox-tts` (MIT), Web Audio SFX | `fish-audio-drama-3` (`<$500K`), `stable-audio-open` (`<$1M`), `elevenLabs`, `suno` (all disabled) | Excludes `piper1-gpl` and PRC hosts |

## Cardless `$0` Workers AI (`env.AI`) & PRC Policy

| Policy / Control | Enforcement | Source |
|---|---|---|
| Daily free quota | `10,000` free Neurons/day (`00:00` UTC reset), cardless `$0` Workers AI `env.AI` | `registry/workers-ai.json` |
| Zero-retry client | `createWorkersAiClient` enforces allowlist, bounds, and `0` retries on HTTP `429` quota exhaustion | `packages/worker/ai.mjs` (facade over `@colorado-startups/cloudflare-free-tier-guard/workers-ai`) |
| Opt-in Worker scaffold | `workersAi.enabled` emits auth-gated `POST /api/ai` route + `ai_assist` MCP tool and strict comment-free JSON `wrangler.jsonc` | `packages/scaffold/` (`PR #83`) |
| Native binding digest | `cf_deploy` validates `env.AI` binding names and surfaces billing warning in the SHA-256 approval payload | `bundle.rs`, `commands.rs` (`PR #79`) |
| PRC API/cloud block | `23` PRC API/cloud domains permanently blocked (`PRC_BLOCKED_DOMAINS`, zero data egress) | `registry/index.mjs`, Rust `registry` |
| PRC open-weight policy | PRC open-weight models (`@cf/qwen/`, `@cf/deepseek-ai/`, `@cf/baai/`, `excludedModelTokens`) held off and deferred by owner policy | `registry/workers-ai.json`, `registry/oss-stack.json` |

## Zero-Cron Standard (SQLite Durable Object `alarm()`)

Cloudflare Workers Free caps Cron Triggers at `5` per account (`5/5` consumed across Hero Agent engines per `tools/family-report.mjs`). Recurring jobs standardize on SQLite Durable Object `alarm()` schedules via `createDoAlarmScheduler` (`@colorado-startups/character-kit/worker/alarm-scheduler`), aligned with `@colorado-startups/cloudflare-free-tier-guard/durable-objects` (`CFG-7`).

| Guardrail | Standard Rule | Source |
|---|---|---|
| Cron budget | `0` `triggers.crons` entries per migrated Worker; use `migrations[].new_sqlite_classes` + `alarm()` | `conformance/alarm-scheduler.mjs` |
| Multiplexing | Multiple recurring and one-shot intervals share one active DO alarm pinned to `MIN(next_run_at_ms)` | `packages/worker/alarm-scheduler.mjs` |
| Delivery & retries | Idempotency keys (`do_alarm_idempotency`), in-flight lease dedup (`alarmInfo.isRetry` reclaim), reschedule-on-complete, exponential backoff (`dead_letter` or `reschedule`), and `deleteAlarm()` when empty | `packages/worker/alarm-scheduler.mjs` |
| CFG-7 limits | `100,000` req/day, `13,000` GB-s/day, `5` GB storage (`45 MB` default per-DO cap), `100` classes/account, `60s` min interval, `15`-min wall-time ceiling (verified 2026-12-26) | `cloudflare-free-tier-guard@1.0.0` |
