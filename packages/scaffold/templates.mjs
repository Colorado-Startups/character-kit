// SPDX-License-Identifier: Apache-2.0
// Pure deterministic template emitters for character-kit OSS engines and optional Store companions.

import { WORKERS_AI_REGISTRY } from '../../registry/workers-ai.mjs';
import { formatProductLock } from '../../pin/index.mjs';
import { escapeHtml } from '@colorado-startups/cloudflare-free-tier-guard/edge';
import {
  hasExplicitArtifactsBlueprint,
  hasExplicitWorkersAiBlueprint,
  WORKERS_AI_TOOL_NAME,
} from './schema.mjs';

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

function toSnake(slug) {
  return slug.replace(/-/g, '_');
}

function truncateCodePoints(text, maxLen) {
  return Array.from(String(text).toWellFormed()).slice(0, maxLen).join('');
}

function formatKitWorkflowRef(bp) {
  return bp.kitCommitSha
    ? `${bp.kitCommitSha} # v${bp.kitVersion}`
    : `v${bp.kitVersion}`;
}

/**
 * Generates a declarative `blueprints/<id>.yaml` configuration file.
 */
export function generateBlueprintYaml(bp) {
  const lines = [
    `# ${bp.name} (${bp.pronunciation}) Hero Agent Blueprint`,
    `id: ${yamlQuote(bp.id)}`,
    `name: ${yamlQuote(bp.name)}`,
    `pronunciation: ${yamlQuote(bp.pronunciation)}`,
    `tagline: ${yamlQuote(bp.tagline)}`,
    `archetype: ${yamlQuote(bp.archetype)}`,
    `repo_owner: ${yamlQuote(bp.repoOwner)}`,
    `kit_version: ${yamlQuote(bp.kitVersion)}`,
    `disclosure: ${yamlQuote(bp.disclosure)}`,
    'distribution:',
    `  linux_free: ${bp.distribution.linuxFree}`,
    `  store_app: ${bp.distribution.storeApp ?? bp.distribution.storePro}`,
    `  store_price_usd: ${bp.distribution.storePriceUsd}`,
    'asset_pipelines:',
    `  oss_first: ${bp.assetPipelines.ossFirst}`,
    '  models:',
    ...bp.assetPipelines.models.map((m) => `    - ${yamlQuote(m)}`),
    '  optional_paid_adapters:',
    `    meshy3d: ${bp.assetPipelines.optionalPaidAdapters.meshy3d}`,
    `    rive_editor: ${bp.assetPipelines.optionalPaidAdapters.riveEditor}`,
    `    elevenlabs: ${bp.assetPipelines.optionalPaidAdapters.elevenLabs}`,
    `    suno: ${bp.assetPipelines.optionalPaidAdapters.suno}`,
    `    bria_fibo2: ${Boolean(bp.assetPipelines.optionalPaidAdapters.briaFibo2)}`,
    'ai_clients:',
    ...bp.aiClients.map((c) => `  - ${yamlQuote(c)}`),
    'quests:',
    ...bp.quests.map((q) => `  - { id: ${yamlQuote(q.id)}, title: ${yamlQuote(q.title)}, xp: ${q.xp} }`),
    'boss_audits:',
    ...bp.bossAudits.map((b) => `  - { id: ${yamlQuote(b.id)}, title: ${yamlQuote(b.title)}, shield: ${yamlQuote(b.shield)}, category: ${yamlQuote(b.category)}, xp: ${b.xp} }`),
    'domain_tools:',
    ...bp.domainTools.map((t) => `  - ${yamlQuote(t)}`),
  ];
  const defaults = WORKERS_AI_REGISTRY.defaultModelIds;
  const workersAi = bp.workersAi;
  const emitWorkersAi = Boolean(workersAi) && (
    hasExplicitWorkersAiBlueprint(bp)
    || workersAi.enabled
    || workersAi.binding !== 'AI'
    || workersAi.textModel !== defaults.text
    || workersAi.embeddingModel !== defaults.embedding
    || workersAi.imageModel !== defaults.image
    || workersAi.asrModel !== defaults.speech
  );
  if (emitWorkersAi) {
    lines.push(
      'workers_ai:',
      `  enabled: ${Boolean(workersAi.enabled)}`,
      `  binding: ${yamlQuote(workersAi.binding)}`,
      `  text_model: ${yamlQuote(workersAi.textModel)}`,
      `  embedding_model: ${yamlQuote(workersAi.embeddingModel)}`,
      `  image_model: ${yamlQuote(workersAi.imageModel)}`,
      `  asr_model: ${yamlQuote(workersAi.asrModel)}`,
    );
  }
  const artifacts = bp.artifacts;
  const emitArtifacts = Boolean(artifacts) && (
    hasExplicitArtifactsBlueprint(bp)
    || artifacts.enabled
    || artifacts.binding !== 'ARTIFACTS'
    || artifacts.namespace !== 'default'
  );
  if (emitArtifacts) {
    lines.push(
      'artifacts:',
      `  enabled: ${Boolean(artifacts.enabled)}`,
      `  binding: ${yamlQuote(artifacts.binding)}`,
      `  namespace: ${yamlQuote(artifacts.namespace)}`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

function buildEnginePackageJson(bp) {
  return JSON.stringify(
    {
      name: `@${bp.repoOwner.toLowerCase()}/${bp.id}`,
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'module',
      scripts: {
        test: 'node --test "tests/*.test.mjs"',
        pack: 'node scripts/package-packs.mjs',
      },
      dependencies: {
        '@colorado-startups/character-kit': `^${bp.kitVersion}`,
      },
      engines: {
        node: '>=24',
      },
    },
    null,
    2,
  ) + '\n';
}

function buildEngineReadme(bp) {
  return [
    `# ${bp.name} (\`${bp.pronunciation}\`)`,
    '',
    bp.tagline,
    '',
    `> **Disclosure:** ${bp.disclosure}`,
    '',
    '```mermaid',
    'flowchart LR',
    '  AI["1. Connect AI Desktop"] --> GH["2. GitHub Repo"] --> CF["3. Cloudflare Free Edge"] --> MCP["4. Live /mcp"] --> PLAY["5. Play & Boss Audits"]',
    '```',
    '',
    '| Surface | Details |',
    '|---|---|',
    `| Archetype | \`${bp.archetype}\` |`,
    `| Kit Base | \`@colorado-startups/character-kit\` (\`${bp.kitVersion}\`) |`,
    `| Free Linux App | Included (\`desktop-linux/\`, Apache-2.0) |`,
    `| AI Clients | ${bp.aiClients.length} supported connectors |`,
    `| Default Asset Stack | ${bp.assetPipelines.models.join(', ')} ($0 OSS first) |`,
    '',
    '## Run checks',
    '',
    '```bash',
    'npm test',
    '```',
    '',
  ].join('\n');
}

function buildWorkerModule(bp) {
  const workersAiEnabled = Boolean(bp.workersAi?.enabled);
  const customToolBlock = bp.domainTools
    .map((toolName) => `  {
    name: ${JSON.stringify(toolName)},
    description: ${JSON.stringify(`${bp.name} domain tool: ${toolName}`)},
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: {
      title: ${JSON.stringify(`${bp.name}: ${toolName}`)},
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async () => ({
      character: ${JSON.stringify(bp.id)},
      archetype: ${JSON.stringify(bp.archetype)},
      tool: ${JSON.stringify(toolName)},
      mode: 'sample',
    }),
  }`)
    .join(',\n');

  const workerImports = workersAiEnabled
    ? `import {
  checkOriginAndCsrf,
  createAuthGate,
  createMcpWorkerHandler,
  createServerCardHandler,
  createWorkersAiClient,
  jsonResponse,
  readBoundedBody,
} from '@colorado-startups/character-kit/worker';`
    : `import {
  createMcpWorkerHandler,
  createServerCardHandler,
  jsonResponse,
} from '@colorado-startups/character-kit/worker';`;

  const workersAiConst = workersAiEnabled
    ? `\nexport const WORKERS_AI_CONFIG = ${JSON.stringify(bp.workersAi, null, 2)};\n`
    : '';
  const artifactsConst = bp.artifacts?.enabled
    ? `\nexport const ARTIFACTS_CONFIG = ${JSON.stringify(bp.artifacts, null, 2)};\n`
    : '';

  const aiGateSetup = workersAiEnabled
    ? `  const authConfig = opts.auth ?? { mode: 'none' };
  const aiAuthGate = createAuthGate(authConfig);

  function createAiForRequest(runtimeCtx) {
    return createWorkersAiClient(runtimeCtx?.env?.[WORKERS_AI_CONFIG.binding], {
      defaultModels: {
        text: WORKERS_AI_CONFIG.textModel,
        embedding: WORKERS_AI_CONFIG.embeddingModel,
        image: WORKERS_AI_CONFIG.imageModel,
        speech: WORKERS_AI_CONFIG.asrModel,
      },
    });
  }
`
    : '';

  const aiMcpToolBlock = workersAiEnabled
    ? `,
    {
      name: ${JSON.stringify(WORKERS_AI_TOOL_NAME)},
      description: ${JSON.stringify(`${bp.name} guarded Cloudflare Workers AI text helper (requires configured auth).`)},
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1, maxLength: 16000 },
          system: { type: 'string', maxLength: 16000 },
          maxTokens: { type: 'integer', minimum: 1, maximum: 4096 },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      annotations: {
        title: ${JSON.stringify(`${bp.name}: Workers AI Assist`)},
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args, ctx) => {
        if (!ctx?.auth?.ok || ctx.auth.via === 'none' || ctx.auth.via === 'public_discovery') {
          const denied = {
            ok: false,
            fallback: true,
            rateLimited: false,
            reason: 'auth_required',
            error: 'Workers AI requires configured auth; unauthenticated sample mode never invokes env.AI.',
          };
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify(denied) }],
            structuredContent: denied,
          };
        }
        const ai = createAiForRequest(ctx);
        const outcome = await ai.runText({
          prompt: args.prompt,
          ...(args.system !== undefined ? { system: args.system } : {}),
          ...(args.maxTokens !== undefined ? { maxTokens: args.maxTokens } : {}),
        });
        if (!outcome.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify(outcome) }],
            structuredContent: outcome,
          };
        }
        return outcome;
      },
    }`
    : '';

  const aiFallbackBlock = workersAiEnabled
    ? `      if (request.method === 'POST' && url.pathname === '/api/ai') {
        const auth = await aiAuthGate.authenticate(request, url);
        if (!auth.ok) {
          return jsonResponse({ error: auth.error }, auth.status, auth.headers || {});
        }
        if (auth.via === 'none' || auth.via === 'public_discovery') {
          return jsonResponse({
            ok: false,
            fallback: true,
            rateLimited: false,
            reason: 'auth_required',
            error: 'Workers AI requires configured auth; unauthenticated sample mode never invokes env.AI.',
          }, 403);
        }
        if (auth.via === 'session') {
          const csrfCheck = await checkOriginAndCsrf(request, url.origin, opts.csrf || {});
          if (!csrfCheck.ok) {
            return jsonResponse({ error: csrfCheck.error }, csrfCheck.status);
          }
        }
        const bodyRead = await readBoundedBody(request, 32 * 1024);
        if (!bodyRead.ok) {
          return jsonResponse({ error: bodyRead.error }, bodyRead.status);
        }
        let payload;
        try {
          payload = JSON.parse(bodyRead.text);
        } catch {
          return jsonResponse({ error: 'invalid_json' }, 400);
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.prompt !== 'string') {
          return jsonResponse({ error: 'prompt_required' }, 400);
        }
        const ai = createAiForRequest(runtimeCtx);
        try {
          const outcome = await ai.runText({
            prompt: payload.prompt,
            ...(typeof payload.system === 'string' ? { system: payload.system } : {}),
            ...(Number.isInteger(payload.maxTokens) ? { maxTokens: payload.maxTokens } : {}),
          });
          const status = outcome.ok ? 200 : (outcome.rateLimited ? 429 : 503);
          return jsonResponse(outcome, status);
        } catch (err) {
          return jsonResponse({
            ok: false,
            fallback: true,
            rateLimited: false,
            reason: 'invalid_input',
            error: err instanceof Error ? err.message : String(err),
          }, 400);
        }
      }
`
    : '';

  return `// SPDX-License-Identifier: Apache-2.0
${workerImports}
import {
  createGameMcpTools,
  createGameSession,
} from '@colorado-startups/character-kit/game';

export const QUEST_DEFINITIONS = ${JSON.stringify(bp.quests, null, 2)};
export const BOSS_DEFINITIONS = ${JSON.stringify(bp.bossAudits, null, 2)};${workersAiConst}${artifactsConst}

export function createAppState() {
  return createGameSession({
    quests: QUEST_DEFINITIONS,
    bosses: BOSS_DEFINITIONS,
    stage: { mode: 'sample' },
  });
}

export function createWorkerHandler(opts = {}) {
  const state = createAppState();
${aiGateSetup}  const gameTools = createGameMcpTools({
    getState: () => state.snapshot(),
    previewAction: (args) => ({
      ok: true,
      dryRun: true,
      action: args.action,
      targetId: args.targetId ?? null,
    }),
    performAction: (args, ctx) => {
      if (ctx?.auth?.via === 'none') {
        return {
          ok: false,
          error: 'Live mutations require configured auth; use dryRun: true in public sample mode.',
        };
      }
      if (args.action === 'complete_quest' && args.targetId && args.evidence) {
        return { ok: true, result: state.completeQuest(String(args.targetId), String(args.evidence)) };
      }
      if (args.action === 'record_boss_audit' && args.targetId && args.evidence) {
        return {
          ok: true,
          result: state.recordBossAudit(String(args.targetId), {
            passed: typeof args.passed === 'boolean' ? args.passed : true,
            evidence: String(args.evidence),
          }),
        };
      }
      if (args.action === 'toggle_sample_mode') {
        const mode = state.toggleSampleMode();
        return { ok: true, mode };
      }
      return { ok: false, error: 'unsupported action' };
    },
  });

  const domainTools = [
${customToolBlock}${aiMcpToolBlock}
  ];

  const cardHandlers = new Map();
  const maxCardHandlers = 32;
  const defaultRemoteUrl = ${JSON.stringify(`https://${bp.id}-mcp.workers.dev/mcp`)};

  function resolveRemoteUrl(url, runtimeCtx) {
    if (opts.remoteUrl) return opts.remoteUrl;
    let envUrl = typeof runtimeCtx?.env?.MCP_REMOTE_URL === 'string'
      ? runtimeCtx.env.MCP_REMOTE_URL.trim()
      : '';
    while (envUrl.endsWith('/')) {
      envUrl = envUrl.slice(0, -1);
    }
    if (envUrl) return envUrl;
    if (url.protocol === 'https:') return \`\${url.origin}/mcp\`;
    return defaultRemoteUrl;
  }

  function getServerCardHandler(remoteUrl) {
    let handler = cardHandlers.get(remoteUrl);
    if (handler) {
      cardHandlers.delete(remoteUrl);
      cardHandlers.set(remoteUrl, handler);
      return handler;
    }
    if (cardHandlers.size >= maxCardHandlers) {
      const oldestKey = cardHandlers.keys().next().value;
      cardHandlers.delete(oldestKey);
    }
    handler = createServerCardHandler({
      default: {
        name: ${JSON.stringify(`io.github.${bp.repoOwner}/${bp.id}`)},
        title: ${JSON.stringify(truncateCodePoints(bp.name, 100))},
        description: ${JSON.stringify(truncateCodePoints(bp.tagline, 100))},
        version: '0.1.0',
        remoteUrl,
      },
    });
    cardHandlers.set(remoteUrl, handler);
    return handler;
  }

  return createMcpWorkerHandler({
    server: {
      name: ${JSON.stringify(`${bp.repoOwner}/${bp.id}`)},
      version: '0.1.0',
    },
    tools: [...gameTools, ...domainTools],
    auth: opts.auth ?? { mode: 'none' },
    fallback: async (request, runtimeCtx) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && (url.pathname === '/api/health' || url.pathname === '/health')) {
        return jsonResponse({ ok: true, character: ${JSON.stringify(bp.id)}, version: '0.1.0' });
      }
${aiFallbackBlock}      if (url.pathname === '/mcp/server-card' || url.pathname.startsWith('/mcp/')) {
        const cardRes = await getServerCardHandler(resolveRemoteUrl(url, runtimeCtx))(request, runtimeCtx);
        if (cardRes) return cardRes;
      }
      return null;
    },
  });
}

const defaultHandler = createWorkerHandler();

export default {
  fetch(request, env, ctx) {
    return defaultHandler(request, { env, ctx });
  },
};
`;
}

function buildStageHtml(bp) {
  const safeName = escapeHtml(bp.name);
  const safePron = escapeHtml(bp.pronunciation);
  const safeTagline = escapeHtml(bp.tagline);
  const safeDisclosure = escapeHtml(bp.disclosure);
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} (${safePron})</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body data-theme="light">
  <main class="shell">
    <header class="hero">
      <p class="eyebrow">Colorado Startups Hero Agent</p>
      <h1>${safeName}</h1>
      <p class="tagline">${safeTagline}</p>
      <p class="disclosure">${safeDisclosure}</p>
    </header>
    <section class="controls" aria-label="Stage and Audio Controls">
      <button id="sampleToggle" type="button">Sample Mode: On</button>
      <button id="themeToggle" type="button" aria-pressed="false">Theme: Light</button>
      <button id="motionToggle" type="button">Pause motion</button>
      <button id="muteToggle" type="button">Mute audio</button>
      <label class="cue-picker" for="audioCueSelect">Audio Bus
        <select id="audioCueSelect" aria-label="Audio Bus Cue">
          <option value="chime" selected>Chime</option>
          <option value="click">Click</option>
          <option value="questComplete">Quest Complete</option>
          <option value="bossCleared">Boss Cleared</option>
          <option value="shieldBlocked">Shield Blocked</option>
          <option value="levelUp">Level Up</option>
        </select>
      </label>
      <button id="audioCueBtn" type="button">Play audio cue</button>
      <span id="audioBusStatus" class="meta">Audio Bus: ready</span>
    </section>
    <section id="stage" class="panel" aria-label="3D Character Stage">
      <h2>3D Character Stage</h2>
      <div class="controls">
        <button id="loadStageBtn" type="button" aria-pressed="false">Load 3D Stage</button>
        <span id="stageLoadStatus" class="meta">3D stage idle (click to load; Canvas 2D fallback ready)</span>
      </div>
      <div class="stage-viewport">
        <canvas id="stageCanvas" width="480" height="240" hidden aria-label="3D Character Beacon"></canvas>
        <canvas id="stageFallbackCanvas" width="480" height="240" hidden aria-label="2D Character Fallback"></canvas>
      </div>
      <div class="camera-presets" role="group" aria-label="3D Camera Presets">
        <button id="presetHero" type="button" data-camera-preset="hero" aria-pressed="true">Hero</button>
        <button id="presetOrbit" type="button" data-camera-preset="orbit" aria-pressed="false">Orbit</button>
        <button id="presetInspect" type="button" data-camera-preset="inspect" aria-pressed="false">Inspect</button>
      </div>
      <div class="camera-sliders">
        <label for="cameraZoom">Zoom
          <input id="cameraZoom" type="range" min="0.5" max="3" step="0.05" value="1" />
          <output id="cameraZoomValue" for="cameraZoom">1.00x</output>
        </label>
        <label for="cameraPitch">Pitch
          <input id="cameraPitch" type="range" min="-45" max="60" step="1" value="12" />
          <output id="cameraPitchValue" for="cameraPitch">12 deg</output>
        </label>
      </div>
      <p id="cameraStatus" class="meta">Preset: hero | Angle: 0 deg | Zoom: 1.00x | Pitch: 12 deg</p>
    </section>
    <section id="wizard" class="panel" aria-label="5-Step Setup"></section>
    <section id="bosses" class="panel" aria-label="Boss Audits"></section>
    <section id="waxSeal" class="panel" aria-label="Wax Seal Approval">
      <h2>Wax Seal Approval Preview</h2>
      <pre id="waxSealPayload" class="seal-payload">Pending sign-off preview...</pre>
      <div class="controls">
        <button id="waxSealPreviewBtn" type="button">Preview Wax Seal</button>
        <button id="waxSealRecallBtn" type="button" disabled>Recall Seal</button>
      </div>
      <p id="waxSealStatus" class="meta">Seal status: preview (SHA-256 local verification)</p>
    </section>
    <section id="ossStack" class="panel" aria-label="OSS Creative Stack"></section>
  </main>
  <script type="module" src="./app.mjs"></script>
</body>
</html>
`;
}

function buildStageCss() {
  return `:root {
  color-scheme: light;
  --navy: #001970;
  --cobalt: #005de0;
  --gold: #d97706;
  --paper: #f8fafc;
  --surface: #ffffff;
  --ink: #0f172a;
  --muted: #475569;
  --line: #cbd5e1;
  --badge-bg: #eff6ff;
  --badge-border: #bfdbfe;
  --badge-ink: #001970;
}
:root[data-theme="dark"],
body[data-theme="dark"] {
  color-scheme: dark;
  --navy: #1d4ed8;
  --cobalt: #60a5fa;
  --gold: #fbbf24;
  --paper: #0b1120;
  --surface: #111827;
  --ink: #f1f5f9;
  --muted: #94a3b8;
  --line: #334155;
  --badge-bg: #1e293b;
  --badge-border: #334155;
  --badge-ink: #93c5fd;
}
body {
  margin: 0;
  font-family: system-ui, -apple-system, sans-serif;
  background: var(--paper);
  color: var(--ink);
}
.shell {
  max-width: 960px;
  margin: 0 auto;
  padding: 2rem 1.25rem;
}
.hero {
  border-bottom: 2px solid var(--navy);
  padding-bottom: 1rem;
}
.controls,
.camera-presets,
.camera-sliders {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin: 1rem 0;
  align-items: center;
}
button,
select {
  font: inherit;
  padding: 0.45rem 0.85rem;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
}
button[disabled] {
  opacity: 0.55;
  cursor: not-allowed;
}
button[aria-pressed="true"] {
  background: var(--navy);
  border-color: var(--navy);
  color: #ffffff;
}
.cue-picker {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.9rem;
}
.stage-viewport {
  display: flex;
  justify-content: center;
  background: linear-gradient(160deg, #0b163b 0%, #001970 100%);
  border-radius: 8px;
  padding: 0.75rem;
}
#stageCanvas,
#stageFallbackCanvas {
  width: 100%;
  max-width: 480px;
  height: auto;
  display: block;
}
#stageCanvas[hidden],
#stageFallbackCanvas[hidden] {
  display: none;
}
.camera-sliders label {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.95rem;
}
.meta {
  color: var(--muted);
  font-size: 0.9rem;
  margin: 0.25rem 0 0;
}
.panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 1rem;
  margin-bottom: 1rem;
}
.seal-payload {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 0.75rem;
  margin: 0.5rem 0;
  font-size: 0.85rem;
  white-space: pre-wrap;
  word-break: break-word;
}
.oss-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0;
}
.oss-badges li {
  background: var(--badge-bg);
  border: 1px solid var(--badge-border);
  color: var(--badge-ink);
  border-radius: 999px;
  padding: 0.25rem 0.7rem;
  font-size: 0.85rem;
}
`;
}

function buildStageGlJs() {
  return `// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards lazy GLB 2.0 scene-graph parser and WebGL renderer (zero bare imports).

const IDENTITY_MAT4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mulMat4(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[row] * b[col * 4]
        + a[4 + row] * b[col * 4 + 1]
        + a[8 + row] * b[col * 4 + 2]
        + a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function nodeMatrix(node) {
  if (Array.isArray(node?.matrix) && node.matrix.length === 16) {
    return new Float32Array(node.matrix);
  }
  const t = Array.isArray(node?.translation) && node.translation.length === 3 ? node.translation : [0, 0, 0];
  const rq = Array.isArray(node?.rotation) && node.rotation.length === 4 ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node?.scale) && node.scale.length === 3 ? node.scale : [1, 1, 1];
  const qLen = Math.hypot(rq[0], rq[1], rq[2], rq[3]) || 1;
  const [x, y, z, w] = [rq[0] / qLen, rq[1] / qLen, rq[2] / qLen, rq[3] / qLen];
  const [x2, y2, z2] = [x + x, y + y, z + z];
  const [xx, xy, xz] = [x * x2, x * y2, x * z2];
  const [yy, yz, zz] = [y * y2, y * z2, z * z2];
  const [wx, wy, wz] = [w * x2, w * y2, w * z2];
  return new Float32Array([
    (1 - yy - zz) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - xx - zz) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - xx - yy) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

export function parseGlb(raw) {
  const bytes = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : null;
  if (!bytes || bytes.byteLength < 20 || bytes.byteLength > 8 * 1024 * 1024) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2 || dv.getUint32(8, true) !== bytes.byteLength) {
    return null;
  }
  let offset = 12;
  let doc = null;
  let bin = null;
  while (offset + 8 <= bytes.byteLength) {
    const len = dv.getUint32(offset, true);
    const typ = dv.getUint32(offset + 4, true);
    const end = offset + 8 + len;
    if (len % 4 !== 0 || end > bytes.byteLength) return null;
    if (typ === 0x4e4f534a && !doc) {
      try {
        doc = JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 8, end)));
      } catch {
        return null;
      }
    } else if (typ === 0x004e4942 && !bin) {
      bin = bytes.subarray(offset + 8, end);
    }
    offset = end;
  }
  if (!doc || String(doc.asset?.version) !== '2.0') return null;

  const sliceAccessor = (acc, bv, elemBytes) => {
    if (!bin || !acc || !bv || acc.count <= 0) return null;
    const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const total = acc.count * elemBytes;
    if (start < 0 || start + total > bin.byteLength) return null;
    return bin.slice(start, start + total);
  };

  const prims = [];
  let has32Bit = false;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const pushMesh = (meshIdx, worldMat) => {
    const mesh = doc.meshes?.[meshIdx];
    for (const pm of mesh?.primitives || []) {
      const pAcc = doc.accessors?.[pm?.attributes?.POSITION];
      const pBv = pAcc && doc.bufferViews?.[pAcc.bufferView];
      const pBytes = sliceAccessor(pAcc, pBv, 12);
      if (!pBytes) continue;
      const pos = new Float32Array(pBytes.buffer, pBytes.byteOffset, pAcc.count * 3);
      const iAcc = doc.accessors?.[pm?.indices];
      const iBv = iAcc && doc.bufferViews?.[iAcc.bufferView];
      const idxSize = iAcc?.componentType === 5125 ? 4 : iAcc?.componentType === 5123 ? 2 : 0;
      const iBytes = idxSize ? sliceAccessor(iAcc, iBv, idxSize) : null;
      const idx = iBytes
        ? (idxSize === 4
          ? new Uint32Array(iBytes.buffer, iBytes.byteOffset, iAcc.count)
          : new Uint16Array(iBytes.buffer, iBytes.byteOffset, iAcc.count))
        : null;
      if (idx instanceof Uint32Array) has32Bit = true;
      const accumVertex = (vIdx) => {
        const off = vIdx * 3;
        if (off < 0 || off + 2 >= pos.length) return;
        const x = pos[off], y = pos[off + 1], z = pos[off + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
        const wx = worldMat[0] * x + worldMat[4] * y + worldMat[8] * z + worldMat[12];
        const wy = worldMat[1] * x + worldMat[5] * y + worldMat[9] * z + worldMat[13];
        const wz = worldMat[2] * x + worldMat[6] * y + worldMat[10] * z + worldMat[14];
        if (wx < min[0]) min[0] = wx;
        if (wy < min[1]) min[1] = wy;
        if (wz < min[2]) min[2] = wz;
        if (wx > max[0]) max[0] = wx;
        if (wy > max[1]) max[1] = wy;
        if (wz > max[2]) max[2] = wz;
      };
      if (idx) {
        for (let i = 0; i < idx.length; i += 1) accumVertex(idx[i]);
      } else {
        const vCount = Math.floor(pos.length / 3);
        for (let v = 0; v < vCount; v += 1) accumVertex(v);
      }
      prims.push({ pos, idx, mat: worldMat });
    }
  };

  const activeScene = doc.scenes?.[doc.scene ?? 0];
  if (Array.isArray(activeScene?.nodes) && Array.isArray(doc.nodes)) {
    const walk = (nodeIdx, parentMat, depth = 0) => {
      if (depth > 64) return;
      const node = doc.nodes[nodeIdx];
      if (!node) return;
      const worldMat = mulMat4(parentMat, nodeMatrix(node));
      if (node.mesh !== undefined) pushMesh(node.mesh, worldMat);
      for (const childIdx of node.children || []) {
        walk(childIdx, worldMat, depth + 1);
      }
    };
    for (const rootIdx of activeScene.nodes) {
      walk(rootIdx, IDENTITY_MAT4);
    }
  } else {
    for (let i = 0; i < (doc.meshes?.length || 0); i += 1) {
      pushMesh(i, IDENTITY_MAT4);
    }
  }

  const hasBounds = Number.isFinite(min[0]) && Number.isFinite(max[0]);
  const center = hasBounds
    ? [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
    : [0, 0, 0];
  const extent = hasBounds
    ? Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 1e-4)
    : 1;
  return {
    bytes: bytes.byteLength,
    prims,
    has32Bit,
    bounds: { center, extent, fitScale: 1.35 / extent },
  };
}

export function clearStageGl(gl, theme = 'light') {
  if (!gl) return;
  const dark = theme === 'dark';
  gl.clearColor?.(0.04, dark ? 0.09 : 0.1, dark ? 0.23 : 0.44, 1);
  if (typeof gl.clear === 'function' && Number.isFinite(gl.COLOR_BUFFER_BIT)) {
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
}

export function setupStageGl(gl, mesh) {
  if (!gl?.createShader || !mesh.prims.length) return { gl, prims: [] };
  const compile = (type, src) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    return shader;
  };
  const vsSrc = 'attribute vec3 p;uniform mat4 m;uniform vec3 c;uniform float s,y,x,z;void main(){vec3 w=(m*vec4(p,1.)).xyz-c;float cy=cos(y),sy=sin(y),cx=cos(x),sx=sin(x);vec3 r=vec3(w.x*cy-w.z*sy,w.y,w.x*sy+w.z*cy)*s;gl_Position=vec4(r.x*z,(r.y*cx-r.z*sx)*z,0.,1.);}';
  const fsSrc = 'precision mediump float;void main(){gl_FragColor=vec4(.98,.75,.14,1.);}';
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(program);
  gl.useProgram(program);
  const loc = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(loc);

  const prims = mesh.prims.map((pm) => {
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, pm.pos, gl.STATIC_DRAW);
    let ib = null;
    if (pm.idx) {
      ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, pm.idx, gl.STATIC_DRAW);
    }
    return { vb, ib, pm };
  });

  return {
    gl,
    program,
    loc,
    prims,
    bounds: mesh.bounds || { center: [0, 0, 0], extent: 1, fitScale: 1 },
    uM: gl.getUniformLocation(program, 'm'),
    uC: gl.getUniformLocation(program, 'c'),
    uS: gl.getUniformLocation(program, 's'),
    uY: gl.getUniformLocation(program, 'y'),
    uX: gl.getUniformLocation(program, 'x'),
    uZ: gl.getUniformLocation(program, 'z'),
  };
}

export function drawStageGl(sg, state) {
  const gl = sg?.gl;
  if (!gl) return;
  clearStageGl(gl, state.theme);
  if (!sg.program || !sg.prims?.length) return;
  gl.useProgram(sg.program);
  const c = sg.bounds?.center || [0, 0, 0];
  gl.uniform3f?.(sg.uC, c[0], c[1], c[2]);
  gl.uniform1f?.(sg.uS, sg.bounds?.fitScale ?? 1);
  gl.uniform1f(sg.uY, (state.cameraAngleDeg * Math.PI) / 180);
  gl.uniform1f(sg.uX, (state.cameraPitchDeg * Math.PI) / 180);
  gl.uniform1f(sg.uZ, state.cameraZoom);
  for (const { vb, ib, pm } of sg.prims) {
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.vertexAttribPointer(sg.loc, 3, gl.FLOAT, false, 0, 0);
    gl.uniformMatrix4fv(sg.uM, false, pm.mat);
    if (ib) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.drawElements(
        gl.TRIANGLES,
        pm.idx.length,
        pm.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        0,
      );
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, pm.pos.length / 3);
    }
  }
}
`;
}

function buildStageAppJs(bp) {
  return `// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards browser stage, click-to-load 3D fallback, theme toggle, Audio Bus, and Wax Seal preview.
const APP_ID = ${JSON.stringify(bp.id)};
const GLB_URL = ${JSON.stringify(`./${bp.id}.glb`)};
const DEFAULT_STEPS = ['1 Connect AI', '2 GitHub', '3 Cloudflare', '4 Pairing Check', '5 Play'];
const CAMERA_PRESETS={hero:{cameraAngleDeg:0,cameraZoom:1,cameraPitchDeg:12},orbit:{cameraAngleDeg:45,cameraZoom:1.2,cameraPitchDeg:20},inspect:{cameraAngleDeg:15,cameraZoom:2,cameraPitchDeg:6}};
const CUE_PRESETS={click:[['triangle',880,440,0,.04,.06]],chime:[['triangle',523.25,0,0,.08,.08],['sine',783.99,0,.07,.14,.09]],questComplete:[['triangle',523.25,0,0,.09,.08],['triangle',659.25,0,.08,.14,.09]],bossCleared:[['triangle',523.25,0,0,.09,.09],['triangle',783.99,0,.08,.11,.1],['sine',1046.5,0,.17,.2,.11]],shieldBlocked:[['sawtooth',210,130,0,.12,.07]],levelUp:[['sine',523.25,0,0,.08,.08],['sine',783.99,0,.08,.09,.09],['triangle',1046.5,0,.17,.2,.1]]};
const QUEST_DEFS = ${JSON.stringify(bp.quests)};
const BOSS_DEFS = ${JSON.stringify(bp.bossAudits)};
const OSS_MODELS = ${JSON.stringify(bp.assetPipelines.models)};
const OSS_FIRST = ${Boolean(bp.assetPipelines.ossFirst)};
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

async function sha256Hex(text) {
  if (!globalThis.crypto?.subtle?.digest) return null;
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function createWebAudioPlayer(isMuted) {
  let ctx = null;
  return (cue = 'click') => {
    if (isMuted()) return false;
    const steps = Object.hasOwn(CUE_PRESETS, cue) ? CUE_PRESETS[cue] : CUE_PRESETS.click;
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor !== 'function') return false;
    try {
      ctx ||= new Ctor();
      if (!ctx?.createOscillator || !ctx?.createGain) return false;
      if (ctx.state === 'suspended') Promise.resolve(ctx.resume?.()).catch(() => {});
      const base = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
      for (const [type, f0, f1, d, dur, gVal] of steps) {
        const osc = ctx.createOscillator(), g = ctx.createGain(), t0 = base + d, t1 = t0 + dur;
        osc.type = type; osc.frequency?.setValueAtTime?.(f0, t0);
        if (f1 > 0) osc.frequency?.exponentialRampToValueAtTime?.(f1, t1);
        g.gain?.setValueAtTime?.(1e-4, t0); g.gain?.exponentialRampToValueAtTime?.(gVal, t0 + Math.min(0.015, dur * 0.25));
        g.gain?.exponentialRampToValueAtTime?.(1e-4, t1); osc.connect(g);
        if (ctx.destination) g.connect(ctx.destination);
        osc.start(t0); osc.stop(t1 + 0.01);
      }
      return true;
    } catch { return false; }
  };
}

function drawStage2d(c,s){
  const x=c?.getContext?.('2d');if(!x)return;
  const{width:w,height:h}=c;x.clearRect(0,0,w,h);
  if(!s.stageLoaded||s.renderMode!=='canvas2d')return;
  const V=[[0,1,0],[1,0,0],[0,0,1],[-1,0,0],[0,0,-1],[0,-1,0]],E=[[0,1],[0,2],[0,3],[0,4],[5,1],[5,2],[5,3],[5,4],[1,2],[2,3],[3,4],[4,1]];
  const y=(s.cameraAngleDeg*Math.PI)/180,p=(s.cameraPitchDeg*Math.PI)/180,[cY,sY,cP,sP]=[Math.cos(y),Math.sin(y),Math.cos(p),Math.sin(p)],sc=64*s.cameraZoom;
  const P=V.map(([vx,vy,vz])=>{const rx=vx*cY-vz*sY,rz=vx*sY+vz*cY,ry=vy*cP-rz*sP,f=sc/Math.max(1.2,(vy*sP+rz*cP+4)*.35);return[w/2+rx*f,h/2-ry*f];});
  x.strokeStyle='#fbbf24';x.lineWidth=2;x.beginPath();
  for(const[a,b]of E){x.moveTo(P[a][0],P[a][1]);x.lineTo(P[b][0],P[b][1]);}
  x.stroke();x.fillStyle='#93c5fd';
  for(const[px,py]of P){x.beginPath();x.arc(px,py,3,0,Math.PI*2);x.fill();}
}

export function bootCharacterApp(doc = globalThis.document) {
  const s = {
    mode: 'sample', theme: 'light', motionPaused: false, muted: false, activeCue: 'chime',
    stageLoaded: false, stageStatus: 'idle', renderMode: 'none', glbUrl: GLB_URL, glbBytes: 0,
    meshCount: 0, fallbackReason: null, stepIndex: 0, cameraPreset: 'hero', ...CAMERA_PRESETS.hero,
    steps: DEFAULT_STEPS, quests: QUEST_DEFS, bosses: BOSS_DEFS, ossModels: OSS_MODELS, ossFirst: OSS_FIRST,
    waxSeal: { status: 'preview', digest: '', payload: '' },
  };
  s.playCue = createWebAudioPlayer(() => s.muted);
  s.setTheme = (next) => {
    s.theme = next === 'dark' ? 'dark' : 'light';
    doc?.documentElement?.setAttribute?.('data-theme', s.theme);
    doc?.body?.setAttribute?.('data-theme', s.theme);
    return s.theme;
  };
  const $ = (id) => (doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null);
  const canvas = $('stageCanvas');
  const fbCanvas = $('stageFallbackCanvas');
  let glMod = null;
  let glState = null;
  let sync = () => {};

  const enterFallback = (reason) => {
    s.stageLoaded = true; s.stageStatus = 'fallback'; s.renderMode = 'canvas2d';
    s.fallbackReason = String(reason || '2D fallback'); sync(); return s.stageStatus;
  };

  s.unloadStage = () => {
    const prev = s.renderMode;
    s.stageLoaded = false; s.stageStatus = 'idle'; s.renderMode = 'none';
    s.glbBytes = 0; s.meshCount = 0; s.fallbackReason = null;
    if (prev === 'webgl' && glState?.gl && glMod) glMod.clearStageGl(glState.gl, s.theme);
    else if (prev === 'canvas2d') drawStage2d(fbCanvas || canvas, s);
    glState = null; sync(); return s.stageStatus;
  };

  s.loadStage = async (opts = {}) => {
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return enterFallback('reduced-motion');
    let raw = opts.glbBytes ?? null;
    if (!raw) {
      const fetchFn = opts.fetchGlb ?? globalThis.fetch;
      if (typeof fetchFn !== 'function') return enterFallback('fetch unavailable');
      try {
        const res = await fetchFn(s.glbUrl);
        if (res instanceof Uint8Array || res instanceof ArrayBuffer) raw = res;
        else if (res && res.ok !== false && typeof res.arrayBuffer === 'function') raw = await res.arrayBuffer();
        else return enterFallback(\`GLB unavailable (\${res?.status ?? 'error'})\`);
      } catch { return enterFallback('GLB fetch failed'); }
    }
    try {
      glMod ||= await (opts.importGl ?? (() => import('./stage-gl.mjs')))();
    } catch { return enterFallback('3D module unavailable'); }
    const mesh = glMod.parseGlb(raw);
    if (!mesh || !mesh.prims.length) return enterFallback('invalid GLB');
    let gl = canvas?.getContext?.('webgl2');
    const isGl2 = Boolean(gl);
    if (!gl) gl = canvas?.getContext?.('webgl');
    if (!gl) return enterFallback('WebGL unavailable');
    if (mesh.has32Bit && !isGl2 && !gl.getExtension?.('OES_element_index_uint')) {
      return enterFallback('32-bit indices unsupported');
    }
    glState = glMod.setupStageGl(gl, mesh);
    s.stageLoaded = true; s.stageStatus = 'active'; s.renderMode = 'webgl';
    s.glbBytes = mesh.bytes; s.meshCount = mesh.prims.length; s.fallbackReason = null;
    sync(); return s.stageStatus;
  };

  if (!doc || typeof doc.getElementById !== 'function') return s;

  const fill = (id, title, tag, items, note, cls) => {
    const el = $(id); if (!el) return; el.textContent = '';
    const h = doc.createElement('h2'); h.textContent = title; el.appendChild(h);
    if (note) { const p = doc.createElement('p'); p.className = 'meta'; p.textContent = note; el.appendChild(p); }
    const ul = doc.createElement(tag); if (cls) ul.className = cls;
    for (const item of items) { const li = doc.createElement('li'); li.textContent = item; ul.appendChild(li); }
    el.appendChild(ul);
  };
  fill('wizard', '5-Step Guided Setup', 'ol', s.steps.map((v, i) => (i === 0 ? \`\${v} (Active)\` : v)));
  fill('bosses', 'Boss Audits & Quests', 'ul', s.bosses.map((b) => \`[\${b.shield}] \${b.title} (+\${b.xp} XP)\`));
  fill('ossStack', s.ossFirst ? 'OSS Creative Stack ($0 First)' : 'Creative Stack', 'ul', s.ossModels,
    \`\${s.ossModels.length} non-PRC permissive tools active; optional paid adapters off by default.\`, 'oss-badges');

  const loadBtn = $('loadStageBtn'), loadStatus = $('stageLoadStatus');
  const zIn = $('cameraZoom'), zOut = $('cameraZoomValue'), pIn = $('cameraPitch'), pOut = $('cameraPitchValue'), camStatus = $('cameraStatus');
  const presetBtns = typeof doc.querySelectorAll === 'function' ? [...doc.querySelectorAll('[data-camera-preset]')] : [];
  const txt = (el, val) => { if (el) el.textContent = val; };

  sync = () => {
    if (zIn) zIn.value = String(s.cameraZoom); txt(zOut, \`\${s.cameraZoom.toFixed(2)}x\`);
    if (pIn) pIn.value = String(s.cameraPitchDeg); txt(pOut, \`\${Math.round(s.cameraPitchDeg)} deg\`);
    txt(camStatus, \`Preset: \${s.cameraPreset} | Angle: \${Math.round(s.cameraAngleDeg)} deg | Zoom: \${s.cameraZoom.toFixed(2)}x | Pitch: \${Math.round(s.cameraPitchDeg)} deg\`);
    for (const b of presetBtns) b.setAttribute('aria-pressed', String(b.dataset?.cameraPreset === s.cameraPreset));
    if (loadBtn) { loadBtn.setAttribute('aria-pressed', String(s.stageLoaded)); loadBtn.textContent = s.stageLoaded ? 'Unload Stage' : 'Load 3D Stage'; }
    txt(loadStatus, !s.stageLoaded ? '3D stage idle (click to load; Canvas 2D fallback ready)'
      : s.renderMode === 'webgl' ? \`3D stage active (webgl, \${s.glbBytes} B GLB)\` : \`3D stage fallback (canvas2d: \${s.fallbackReason})\`);
    if (canvas) canvas.hidden = s.renderMode !== 'webgl' && Boolean(fbCanvas || !s.stageLoaded);
    if (fbCanvas) fbCanvas.hidden = s.renderMode !== 'canvas2d';
    if (s.renderMode === 'webgl' && glMod) glMod.drawStageGl(glState, s);
    else if (s.renderMode === 'canvas2d') drawStage2d(fbCanvas || canvas, s);
  };

  loadBtn?.addEventListener('click', () => {
    s.playCue('click');
    if (s.stageLoaded) s.unloadStage();
    else void s.loadStage();
  });
  for (const b of presetBtns) {
    b.addEventListener('click', () => {
      const k = b.dataset?.cameraPreset;
      const preset = k && Object.hasOwn(CAMERA_PRESETS, k) ? CAMERA_PRESETS[k] : null;
      if (!preset) return;
      s.cameraPreset = k;
      Object.assign(s, preset);
      sync();
      s.playCue('click');
    });
  }
  zIn?.addEventListener('input', () => {
    const v = Number(zIn.value);
    if (Number.isFinite(v)) { s.cameraZoom = clamp(v, 0.5, 3); s.cameraPreset = 'custom'; sync(); }
  });
  pIn?.addEventListener('input', () => {
    const v = Number(pIn.value);
    if (Number.isFinite(v)) { s.cameraPitchDeg = clamp(v, -45, 60); s.cameraPreset = 'custom'; sync(); }
  });

  const sampleBtn = $('sampleToggle');
  const themeBtn = $('themeToggle');
  const motionBtn = $('motionToggle');
  const muteBtn = $('muteToggle');
  const busStatus = $('audioBusStatus');
  const cueSel = $('audioCueSelect');

  sampleBtn?.addEventListener('click', () => {
    s.mode = s.mode === 'sample' ? 'live' : 'sample';
    txt(sampleBtn, s.mode === 'sample' ? 'Sample Mode: On' : 'Sample Mode: Live');
    s.playCue('click');
  });
  themeBtn?.addEventListener('click', () => {
    const next = s.setTheme(s.theme === 'light' ? 'dark' : 'light');
    txt(themeBtn, next === 'dark' ? 'Theme: Dark' : 'Theme: Light');
    themeBtn.setAttribute('aria-pressed', String(next === 'dark'));
    s.playCue('click');
  });
  motionBtn?.addEventListener('click', () => {
    s.motionPaused = !s.motionPaused;
    txt(motionBtn, s.motionPaused ? 'Resume motion' : 'Pause motion');
    s.playCue('click');
  });
  muteBtn?.addEventListener('click', () => {
    s.muted = !s.muted;
    txt(muteBtn, s.muted ? 'Unmute audio' : 'Mute audio');
    txt(busStatus, s.muted ? 'Audio Bus: muted' : \`Audio Bus: \${s.activeCue}\`);
    if (!s.muted) s.playCue('click');
  });
  cueSel?.addEventListener('change', () => {
    if (cueSel.value && Object.hasOwn(CUE_PRESETS, cueSel.value)) s.activeCue = cueSel.value;
  });
  $('audioCueBtn')?.addEventListener('click', () => {
    const cue = cueSel?.value && Object.hasOwn(CUE_PRESETS, cueSel.value) ? cueSel.value : s.activeCue;
    s.activeCue = cue;
    const ok = s.playCue(cue);
    txt(busStatus, s.muted ? 'Audio Bus: muted' : \`Audio Bus: \${cue} (\${ok ? 'played' : 'headless'})\`);
  });

  const sealOut = $('waxSealPayload');
  const sealStatus = $('waxSealStatus');
  const recallBtn = $('waxSealRecallBtn');
  s.previewWaxSeal = async () => {
    const payload = JSON.stringify({ character: APP_ID, mode: s.mode, action: 'stage-signoff' });
    const digest = await sha256Hex(payload);
    if (!digest) {
      s.waxSeal = { status: 'unavailable', digest: '', payload };
      txt(sealOut, payload);
      txt(sealStatus, 'Seal status: unavailable (requires HTTPS or localhost SHA-256)');
      if (recallBtn) recallBtn.disabled = true;
      return s.waxSeal;
    }
    s.waxSeal = { status: 'pending', digest, payload };
    txt(sealOut, \`\${payload}\\nSHA-256: \${digest}\`);
    txt(sealStatus, \`Seal status: pending (\${digest.slice(0, 12)}...)\`);
    if (recallBtn) recallBtn.disabled = false;
    s.playCue('questComplete');
    return s.waxSeal;
  };
  s.recallWaxSeal = () => {
    s.waxSeal = { ...s.waxSeal, status: 'recalled' };
    txt(sealStatus, 'Seal status: recalled (zero changes shipped)');
    if (recallBtn) recallBtn.disabled = true;
    s.playCue('click');
    return s.waxSeal;
  };
  $('waxSealPreviewBtn')?.addEventListener('click', () => void s.previewWaxSeal());
  recallBtn?.addEventListener('click', () => s.recallWaxSeal());

  s.setTheme(s.theme);
  sync();
  if ((canvas || fbCanvas) && typeof globalThis.requestAnimationFrame === 'function') {
    const tick = () => {
      if (s.stageLoaded && !s.motionPaused) {
        s.cameraAngleDeg = (s.cameraAngleDeg + 0.5) % 360;
        if (s.renderMode === 'webgl' && glMod) glMod.drawStageGl(glState, s);
        else if (s.renderMode === 'canvas2d') drawStage2d(fbCanvas || canvas, s);
      }
      globalThis.requestAnimationFrame(tick);
    };
    globalThis.requestAnimationFrame(tick);
  }
  return s;
}

if (typeof globalThis.document !== 'undefined') bootCharacterApp(globalThis.document);
`;
}

function buildMainCapabilityJson() {
  return JSON.stringify(
    {
      identifier: 'main',
      description: 'Main setup window capabilities (zero approval commands)',
      windows: ['main'],
      permissions: ['core:default', 'character-kit:default'],
    },
    null,
    2,
  ) + '\n';
}

function buildApproveCapabilityJson() {
  return JSON.stringify(
    {
      identifier: 'approve',
      description: 'Isolated native approval window capability',
      windows: ['approve-*'],
      permissions: [
        'core:event:allow-listen',
        'core:event:allow-unlisten',
        'character-kit:approve',
      ],
    },
    null,
    2,
  ) + '\n';
}

function buildApproveHtml(bp) {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <meta http-equiv="Content-Security-Policy" content="default-src 'self' ipc: http://ipc.localhost; connect-src ipc: http://ipc.localhost; img-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">`,
    `  <title>${escapeHtml(bp.name)} Approval</title>`,
    '  <link rel="stylesheet" href="styles.css">',
    '</head>',
    '<body>',
    '  <main class="shell">',
    `    <h1>${escapeHtml(bp.name)} Native Approval</h1>`,
    '    <p id="seal-status">Verifying approval digest...</p>',
    '    <pre id="seal-payload">Waiting for approval payload...</pre>',
    '    <div class="controls">',
    '      <button id="btn-approve" type="button" disabled>Approve</button>',
    '      <button id="btn-cancel" type="button">Cancel</button>',
    '    </div>',
    '  </main>',
    '  <script type="module" src="approve.js"></script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function buildApproveJs() {
  return [
    '// SPDX-License-Identifier: Apache-2.0',
    "const statusEl = document.getElementById('seal-status');",
    "const payloadEl = document.getElementById('seal-payload');",
    "const approveBtn = document.getElementById('btn-approve');",
    "const cancelBtn = document.getElementById('btn-cancel');",
    'let currentDigest = "";',
    '',
    'async function computeSha256Hex(payload) {',
    "  const bytes = new TextEncoder().encode(String(payload ?? ''));",
    "  const buffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);",
    "  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');",
    '}',
    '',
    'function getCoreInvoke() {',
    '  const core = globalThis.__TAURI__?.core;',
    "  return core && typeof core.invoke === 'function' ? core.invoke.bind(core) : null;",
    '}',
    '',
    'const invoke = getCoreInvoke();',
    'if (invoke) {',
    "  invoke('plugin:character-kit|approve_ready').then(async (view) => {",
    "    const payload = typeof view?.payload === 'string' ? view.payload : '';",
    "    const expected = typeof view?.digest === 'string' ? view.digest.trim().toLowerCase() : '';",
    '    const computed = await computeSha256Hex(payload);',
    '    if (payloadEl) payloadEl.textContent = payload;',
    '    if (/^[0-9a-f]{64}$/.test(expected) && computed === expected) {',
    '      currentDigest = computed;',
    '      if (approveBtn) approveBtn.disabled = false;',
    '      if (statusEl) statusEl.textContent = "Mirror Seal digest verified.";',
    '    } else if (statusEl) {',
    '      statusEl.textContent = "Mirror Seal digest verification failed.";',
    '    }',
    '  }).catch((err) => {',
    '    if (payloadEl) payloadEl.textContent = "Unable to load Mirror Seal payload.";',
    '    if (statusEl) statusEl.textContent = "Mirror Seal unavailable: " + String(err);',
    '  });',
    '} else if (statusEl) {',
    '  statusEl.textContent = "Mirror Seal unavailable: tauri_unavailable";',
    '}',
    '',
    'approveBtn?.addEventListener("click", () => {',
    '  if (!invoke || !currentDigest) return;',
    '  approveBtn.disabled = true;',
    "  invoke('plugin:character-kit|approve_answer', { approved: true, digest: currentDigest }).catch((err) => {",
    '    approveBtn.disabled = false;',
    '    if (statusEl) statusEl.textContent = "Approval failed: " + String(err);',
    '  });',
    '});',
    '',
    'cancelBtn?.addEventListener("click", () => {',
    '  if (!invoke) { window.close(); return; }',
    "  invoke('plugin:character-kit|approve_answer', { approved: false, digest: currentDigest }).catch(() => window.close());",
    '});',
    '',
  ].join('\n');
}

function buildEngineConformanceTest(bp) {
  return `// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  runGameConformance,
  runMcpConformance,
  runSkeletonConformance,
} from '@colorado-startups/character-kit/conformance';
import { assertStrictCspHtml, buildMinimalGlb, validateGlbBuffer } from '@colorado-startups/character-kit/game';
import { createWorkerHandler } from '../worker/src/index.mjs';

test('${bp.id} passes MCP, game, 5-step skeleton, CSP, and GLB budgets', async () => {
  const handler = createWorkerHandler();
  const mcpReport = await runMcpConformance(handler, { mcpPath: '/mcp', authMode: 'none' });
  assert.ok(mcpReport.checks.length > 0);

  const skeletonReport = await runSkeletonConformance({ appId: ${JSON.stringify(bp.id)} });
  assert.ok(skeletonReport.checks.length > 0);

  const html = readFileSync(new URL('../game/public/index.html', import.meta.url), 'utf8');
  const csp = assertStrictCspHtml(html);
  assert.equal(csp.ok, true, csp.errors.join('; '));

  const glb = buildMinimalGlb({ name: ${JSON.stringify(bp.name)} });
  const glbReport = validateGlbBuffer(glb);
  assert.equal(glbReport.ok, true, glbReport.errors.join('; '));

  const gameReport = await runGameConformance({
    handler,
    mcpPath: '/mcp',
    serverCardPath: '/mcp/server-card',
    expectServerCard: true,
    authMode: 'none',
    html,
    glbBytes: glb,
  });
  assert.equal(gameReport.passed, true);
  assert.ok(gameReport.checks.length > 0);
});
`;
}

function buildBlenderExportScript(bp) {
  return [
    '# SPDX-License-Identifier: Apache-2.0',
    '# Headless Blender glTF 2.0 (.glb) exporter for Character Kit projects.',
    `# Usage: blender --background scene.blend --python scripts/blender-export-glb.py -- --output game/public/${bp.id}.glb`,
    '',
    'import argparse',
    'import os',
    'import sys',
    '',
    '',
    'def parse_args(argv):',
    '    if "--" in argv:',
    '        argv = argv[argv.index("--") + 1:]',
    '    else:',
    '        argv = []',
    '    parser = argparse.ArgumentParser(',
    '        description="Export a Blender scene to glTF 2.0 Binary (.glb) without Draco compression."',
    '    )',
    '    parser.add_argument(',
    '        "--output",',
    `        default=${JSON.stringify(`game/public/${bp.id}.glb`)},`,
    '        help="Destination .glb file path",',
    '    )',
    '    parser.add_argument(',
    '        "--selected-only",',
    '        action="store_true",',
    '        help="Export only currently selected objects",',
    '    )',
    '    return parser.parse_args(argv)',
    '',
    '',
    'def export_glb(output_path, selected_only=False):',
    '    import bpy',
    '',
    '    abs_output = os.path.abspath(output_path)',
    '    os.makedirs(os.path.dirname(abs_output), exist_ok=True)',
    '    bpy.ops.export_scene.gltf(',
    '        filepath=abs_output,',
    '        export_format="GLB",',
    '        export_draco_mesh_compression_enable=False,',
    '        export_yup=True,',
    '        export_apply=True,',
    '        use_selection=selected_only,',
    '        export_animations=True,',
    '    )',
    '    return abs_output',
    '',
    '',
    'def main():',
    '    args = parse_args(sys.argv)',
    '    out = export_glb(args.output, selected_only=args.selected_only)',
    '    print(f"Exported GLB: {out}")',
    '',
    '',
    'if __name__ == "__main__":',
    '    main()',
    '',
  ].join('\n');
}

/**
 * Generates deterministic file contents for a public Apache-2.0 Character App engine repository.
 */
export function generateEngineFiles(bp) {
  const snake = toSnake(bp.id);
  const kitRef = formatKitWorkflowRef(bp);
  const wranglerConfig = {
    name: `${bp.id}-mcp`,
    main: 'src/index.mjs',
    compatibility_date: '2026-12-01',
    assets: {
      directory: '../game/public',
      run_worker_first: ['/mcp', '/mcp/server-card', '/api/*', '/health'],
    },
    ...(bp.workersAi?.enabled ? { ai: { binding: bp.workersAi.binding } } : {}),
    ...(bp.artifacts?.enabled
      ? { artifacts: [{ binding: bp.artifacts.binding, namespace: bp.artifacts.namespace }] }
      : {}),
  };
  const files = {
    'package.json': buildEnginePackageJson(bp),
    'README.md': buildEngineReadme(bp),
    [`blueprints/${bp.id}.yaml`]: generateBlueprintYaml(bp),
    'worker/src/index.mjs': buildWorkerModule(bp),
    'worker/wrangler.jsonc': JSON.stringify(wranglerConfig, null, 2) + '\n',
    'game/public/index.html': buildStageHtml(bp),
    'game/public/styles.css': buildStageCss(),
    'game/public/stage-gl.mjs': buildStageGlJs(),
    'game/public/app.mjs': buildStageAppJs(bp),
    'game/public/approve.html': buildApproveHtml(bp),
    'game/public/approve.js': buildApproveJs(),
    'pack/pack.config.json': JSON.stringify(
      {
        slug: bp.id,
        clientIds: [...bp.aiClients],
        serverJson: {
          name: `io.github.${bp.repoOwner}/${bp.id}`,
          title: truncateCodePoints(bp.name, 100),
          description: truncateCodePoints(bp.tagline, 100),
          version: '0.1.0',
          websiteUrl: `https://github.com/${bp.repoOwner}/${bp.id}`,
          repository: {
            url: `https://github.com/${bp.repoOwner}/${bp.id}`,
            source: 'github',
          },
          remotes: [
            {
              type: 'streamable-http',
              url: `https://${bp.id}-mcp.{subdomain}.workers.dev/mcp`,
              variables: {
                subdomain: {
                  description: 'Your Cloudflare Workers subdomain',
                  isRequired: true,
                },
              },
            },
          ],
        },
      },
      null,
      2,
    ) + '\n',
    'scripts/blender-export-glb.py': buildBlenderExportScript(bp),
    'scripts/package-packs.mjs': [
      '// SPDX-License-Identifier: Apache-2.0',
      "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { buildServerJson } from '@colorado-startups/character-kit/pack';",
      '',
      "const cfg = JSON.parse(readFileSync(new URL('../pack/pack.config.json', import.meta.url), 'utf8'));",
      "mkdirSync(new URL('../dist', import.meta.url), { recursive: true });",
      "const serverJson = buildServerJson(cfg.serverJson);",
      "writeFileSync(new URL('../dist/server.json', import.meta.url), `${JSON.stringify(serverJson, null, 2)}\\n`, 'utf8');",
      '',
    ].join('\n'),
    'desktop-linux/src-tauri/src/main.rs': [
      '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]',
      '',
      'fn main() {',
      `    ${snake}_lib::run();`,
      '}',
      '',
    ].join('\n'),
    'desktop-linux/src-tauri/src/lib.rs': [
      'use tauri_plugin_character_kit::PluginConfig;',
      '',
      '#[cfg_attr(mobile, tauri::mobile_entry_point)]',
      'pub fn run() {',
      `    let config = PluginConfig::new(${JSON.stringify(bp.name)}, ${JSON.stringify(`${bp.bundleIdPrefix}.${bp.id}`)});`,
      '    let plugin = tauri_plugin_character_kit::init(config)',
      '        .expect("valid character-kit plugin configuration");',
      '    tauri::Builder::default()',
      '        .plugin(tauri_plugin_opener::init())',
      '        .plugin(tauri_plugin_dialog::init())',
      '        .plugin(plugin)',
      '        .run(tauri::generate_context!())',
      '        .expect("error while running tauri application");',
      '}',
      '',
    ].join('\n'),
    'desktop-linux/src-tauri/Cargo.toml': [
      '[package]',
      `name = "${bp.id}"`,
      'version = "0.1.0"',
      `description = ${JSON.stringify(bp.tagline)}`,
      'edition = "2024"',
      'rust-version = "1.94"',
      'license = "Apache-2.0"',
      '',
      '[lib]',
      `name = "${snake}_lib"`,
      'crate-type = ["staticlib", "cdylib", "rlib"]',
      '',
      '[build-dependencies]',
      'tauri-build = { version = "2.8.0", features = [] }',
      '',
      '[dependencies]',
      `character-kit-core = { git = "https://github.com/Colorado-Startups/character-kit", tag = "v${bp.kitVersion}" }`,
      `tauri-plugin-character-kit = { git = "https://github.com/Colorado-Startups/character-kit", tag = "v${bp.kitVersion}" }`,
      'tauri = { version = "2.13.0", features = [] }',
      'tauri-plugin-dialog = "2"',
      'tauri-plugin-opener = "2.7.3"',
      '',
    ].join('\n'),
    'desktop-linux/src-tauri/build.rs': [
      'fn main() {',
      '    tauri_build::try_build(',
      '        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new()),',
      '    )',
      '    .expect("failed to run tauri-build");',
      '}',
      '',
    ].join('\n'),
    'desktop-linux/src-tauri/tauri.conf.json': JSON.stringify(
      {
        $schema: 'https://schema.tauri.app/config/2',
        productName: bp.name,
        version: '0.1.0',
        identifier: `${bp.bundleIdPrefix}.${bp.id}`,
        build: {
          frontendDist: '../../game/public',
        },
        app: {
          withGlobalTauri: true,
          windows: [
            {
              label: 'main',
              title: bp.name,
              width: 1080,
              height: 760,
              resizable: true,
            },
          ],
          security: {
            csp: "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
          },
        },
        bundle: {
          active: true,
          targets: ['deb', 'appimage'],
          shortDescription: bp.tagline,
          icon: ['icons/icon.png'],
        },
      },
      null,
      2,
    ) + '\n',
    'desktop-linux/src-tauri/capabilities/main.json': buildMainCapabilityJson(),
    'desktop-linux/src-tauri/capabilities/approve.json': buildApproveCapabilityJson(),
    'tests/conformance.test.mjs': buildEngineConformanceTest(bp),
    '.github/workflows/ci.yml': [
      'name: ci',
      'on:',
      '  pull_request:',
      '  push:',
      '    branches: [main]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
      '        with:',
      '          node-version: "26"',
      '      - run: if [ -f package-lock.json ]; then npm ci; else npm install --no-audit --no-fund; fi',
      '      - run: npm test',
      '',
    ].join('\n'),
    '.github/workflows/linux-build.yml': [
      'name: linux-build',
      'on:',
      '  workflow_dispatch:',
      '  push:',
      '    tags: ["v*"]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  linux:',
      `    uses: Colorado-Startups/character-kit/.github/workflows/linux-build.yml@${kitRef}`,
      '    with:',
      '      app-dir: desktop-linux',
      '',
    ].join('\n'),
  };
  return files;
}

/**
 * Generates deterministic file contents for an optional private `-app` Store companion repository.
 */
export function generateStoreAppFiles(bp) {
  const snake = toSnake(bp.id);
  const kitRef = formatKitWorkflowRef(bp);
  const safeDisplayName = escapeHtml(`${bp.name} App`);
  const safeDescription = escapeHtml(bp.tagline);
  const safeExe = escapeHtml(`${bp.id}-app.exe`);
  const lockJson = formatProductLock({
    repo: `${bp.repoOwner}/${bp.id}`,
    ref: 'main',
    commit: bp.engineCommitSha,
    updatedAt: '2026-12-15T00:00:00Z',
  });

  return {
    'package.json': JSON.stringify(
      {
        name: `${bp.id}-app`,
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          test: 'node --test "app/test/*.test.mjs"',
        },
        dependencies: {
          '@colorado-startups/character-kit': `^${bp.kitVersion}`,
        },
        engines: {
          node: '>=24',
        },
      },
      null,
      2,
    ) + '\n',
    'product.lock': lockJson,
    'README.md': [
      `# ${bp.name} App`,
      '',
      `Mac App Store and Microsoft Store setup companion ($${bp.distribution.storePriceUsd}) for [${bp.repoOwner}/${bp.id}](https://github.com/${bp.repoOwner}/${bp.id}).`,
      '',
    ].join('\n'),
    'app/src-tauri/Cargo.toml': [
      '[package]',
      `name = "${bp.id}-app"`,
      'version = "1.0.0"',
      `description = ${JSON.stringify(`${bp.name} App: Mac App Store and Microsoft Store setup companion`)}`,
      'edition = "2024"',
      'rust-version = "1.94"',
      'license = "LicenseRef-Proprietary"',
      'publish = false',
      '',
      '[lib]',
      `name = "${snake}_app_lib"`,
      'crate-type = ["staticlib", "cdylib", "rlib"]',
      '',
      '[build-dependencies]',
      'tauri-build = { version = "2.8.0", features = [] }',
      '',
      '[dependencies]',
      `character-kit-core = { git = "https://github.com/Colorado-Startups/character-kit", tag = "v${bp.kitVersion}" }`,
      `tauri-plugin-character-kit = { git = "https://github.com/Colorado-Startups/character-kit", tag = "v${bp.kitVersion}" }`,
      'tauri = { version = "2.13.0", features = ["tray-icon"] }',
      'tauri-plugin-dialog = "2"',
      'tauri-plugin-opener = "2.7.3"',
      '',
    ].join('\n'),
    'app/src-tauri/build.rs': [
      'fn main() {',
      '    tauri_build::try_build(',
      '        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new()),',
      '    )',
      '    .expect("failed to run tauri-build");',
      '}',
      '',
    ].join('\n'),
    'app/src-tauri/tauri.conf.json': JSON.stringify(
      {
        $schema: 'https://schema.tauri.app/config/2',
        productName: `${bp.name} App`,
        version: '1.0.0',
        identifier: `${bp.bundleIdPrefix}.${bp.id}app`,
        build: {
          frontendDist: '../src',
        },
        app: {
          withGlobalTauri: true,
          windows: [
            {
              label: 'main',
              title: `${bp.name} App`,
              url: 'index.html',
              width: 1160,
              height: 800,
            },
          ],
          security: {
            csp: "default-src 'self' ipc: http://ipc.localhost; connect-src 'self' ipc: http://ipc.localhost; img-src 'self' data: blob:; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
          },
        },
        bundle: {
          active: true,
          targets: ['app'],
          category: 'Productivity',
          shortDescription: bp.tagline,
          icon: [
            'icons/32x32.png',
            'icons/128x128.png',
            'icons/256x256.png',
            'icons/icon.icns',
            'icons/icon.ico',
          ],
          macOS: {
            entitlements: './Entitlements.plist',
          },
        },
      },
      null,
      2,
    ) + '\n',
    'app/src-tauri/capabilities/main.json': buildMainCapabilityJson(),
    'app/src-tauri/capabilities/approve.json': buildApproveCapabilityJson(),
    'app/src-tauri/Entitlements.plist': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>com.apple.security.app-sandbox</key>',
      '  <true/>',
      '  <key>com.apple.security.network.client</key>',
      '  <true/>',
      '  <key>com.apple.security.network.server</key>',
      '  <true/>',
      '  <key>com.apple.security.files.user-selected.read-write</key>',
      '  <true/>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
    'app/src-tauri/Info.plist': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>ITSAppUsesNonExemptEncryption</key>',
      '  <false/>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n'),
    'app/src-tauri/src/main.rs': [
      '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]',
      '',
      'fn main() {',
      `    ${snake}_app_lib::run();`,
      '}',
      '',
    ].join('\n'),
    'app/src-tauri/src/lib.rs': [
      'use tauri_plugin_character_kit::PluginConfig;',
      '',
      '#[cfg_attr(mobile, tauri::mobile_entry_point)]',
      'pub fn run() {',
      `    let config = PluginConfig::new(${JSON.stringify(`${bp.name} App`)}, ${JSON.stringify(`${bp.bundleIdPrefix}.${bp.id}app`)});`,
      '    let plugin = tauri_plugin_character_kit::init(config)',
      '        .expect("valid character-kit plugin configuration");',
      '    tauri::Builder::default()',
      '        .plugin(tauri_plugin_opener::init())',
      '        .plugin(tauri_plugin_dialog::init())',
      '        .plugin(plugin)',
      '        .run(tauri::generate_context!())',
      '        .expect("error while running tauri application");',
      '}',
      '',
    ].join('\n'),
    'app/src-tauri/windows/AppxManifest.xml': [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<Package',
      '  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"',
      '  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"',
      '  xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10"',
      '  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"',
      '  IgnorableNamespaces="uap uap10 rescap">',
      '  <Identity Name="{{IDENTITY_NAME}}" Version="{{VERSION}}" Publisher="{{PUBLISHER}}" ProcessorArchitecture="x64" />',
      '  <Properties>',
      `    <DisplayName>${safeDisplayName}</DisplayName>`,
      '    <PublisherDisplayName>{{PUBLISHER_DISPLAY_NAME}}</PublisherDisplayName>',
      `    <Description>${safeDescription}</Description>`,
      '    <Logo>Assets\\StoreLogo.png</Logo>',
      '  </Properties>',
      '  <Resources><Resource Language="en-us" /></Resources>',
      '  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" /></Dependencies>',
      '  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>',
      '  <Applications>',
      `    <Application Id="App" Executable="${safeExe}" uap10:RuntimeBehavior="packagedClassicApp" uap10:TrustLevel="mediumIL">`,
      `      <uap:VisualElements DisplayName="${safeDisplayName}" Description="${safeDescription}" BackgroundColor="transparent" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" />`,
      '    </Application>',
      '  </Applications>',
      '</Package>',
      '',
    ].join('\n'),
    'app/src/index.html': buildStageHtml(bp),
    'app/src/styles.css': buildStageCss(),
    'app/src/stage-gl.mjs': buildStageGlJs(),
    'app/src/app.mjs': buildStageAppJs(bp),
    'app/src/approve.html': buildApproveHtml(bp),
    'app/src/approve.js': buildApproveJs(),
    'scripts/prepare-bundle.mjs': [
      '// SPDX-License-Identifier: Apache-2.0',
      "import { createHash } from 'node:crypto';",
      "import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { dirname, resolve } from 'node:path';",
      '',
      'const root = process.cwd();',
      'const argIdx = process.argv.indexOf("--source");',
      'const rawSource = (argIdx >= 0 ? process.argv[argIdx + 1] : "") || process.env.CHARACTER_KIT_WORKER_BUNDLE || "";',
      'const defaultVendor = resolve(root, "app", "vendor", "worker.mjs");',
      'const srcWorker = rawSource ? resolve(root, rawSource) : (existsSync(defaultVendor) ? defaultVendor : "");',
      'if (!srcWorker || !existsSync(srcWorker)) {',
      '  console.error("Usage: node scripts/prepare-bundle.mjs --source <path-to-worker.mjs> (or provide app/vendor/worker.mjs)");',
      '  process.exit(1);',
      '}',
      "const outWorker = resolve(root, 'app', 'src-tauri', 'resources', 'worker.mjs');",
      'mkdirSync(dirname(outWorker), { recursive: true });',
      'copyFileSync(srcWorker, outWorker);',
      "const digest = createHash('sha256').update(readFileSync(outWorker)).digest('hex');",
      "const lockPath = resolve(root, 'product.lock');",
      "const lock = JSON.parse(readFileSync(lockPath, 'utf8'));",
      'lock.worker_sha256 = digest;',
      "writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\\n`, 'utf8');",
      'console.log(`Staged worker bundle sha256=${digest}`);',
      '',
    ].join('\n'),
    'app/test/store.test.mjs': [
      '// SPDX-License-Identifier: Apache-2.0',
      "import assert from 'node:assert/strict';",
      "import { existsSync, readFileSync } from 'node:fs';",
      "import test from 'node:test';",
      "import { fileURLToPath } from 'node:url';",
      "import { validateProductLock } from '@colorado-startups/character-kit/pin';",
      '',
      `test('${bp.id}-app product.lock is valid', () => {`,
      "  const raw = JSON.parse(readFileSync(new URL('../../product.lock', import.meta.url), 'utf8'));",
      `  const res = validateProductLock(raw, { expectedRepo: ${JSON.stringify(`${bp.repoOwner}/${bp.id}`)} });`,
      '  assert.equal(res.ok, true, res.errors.join("; "));',
      '});',
      '',
      `test('${bp.id}-app Store app passes character-kit policy check', async () => {`,
      "  const policyUrl = new URL('../../node_modules/@colorado-startups/character-kit/store/policy-check.mjs', import.meta.url);",
      "  if (!existsSync(policyUrl)) return;",
      '  const { validateStoreApp } = await import(policyUrl.href);',
      "  const appDir = fileURLToPath(new URL('..', import.meta.url));",
      "  const hasStoreAssets = existsSync(new URL('../src-tauri/icons/icon.icns', import.meta.url));",
      '  const res = validateStoreApp(appDir, {',
      '    requireStoreTargets: hasStoreAssets,',
      '    requireEntitlements: true,',
      '    requireMsix: hasStoreAssets,',
      '  });',
      '  const relevantErrors = hasStoreAssets',
      '    ? res.errors',
      "    : res.errors.filter((err) => !err.startsWith('Missing or empty icon referenced by tauri.conf.json: icons/'));",
      '  assert.equal(relevantErrors.length, 0, relevantErrors.join("; "));',
      '});',
      '',
    ].join('\n'),
    '.github/workflows/store-build.yml': [
      'name: store-build',
      'on:',
      '  workflow_dispatch:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  store:',
      `    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@${kitRef}`,
      '    with:',
      '      app-dir: app',
      '      bundle-script: ""',
      '',
    ].join('\n'),
  };
}

/** @deprecated Backwards-compatible alias for `generateStoreAppFiles`. */
export const generateStoreProFiles = generateStoreAppFiles;
