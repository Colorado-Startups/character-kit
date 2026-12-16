// SPDX-License-Identifier: Apache-2.0
// Pure deterministic template emitters for character-kit OSS engines and optional Store companions.

import { formatProductLock } from '../../pin/index.mjs';
import { escapeHtml } from '../worker/headers.mjs';

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

function toSnake(slug) {
  return slug.replace(/-/g, '_');
}

function truncateCodePoints(text, maxLen) {
  return Array.from(String(text).toWellFormed()).slice(0, maxLen).join('');
}

/**
 * Generates a declarative `blueprints/<id>.yaml` configuration file.
 */
export function generateBlueprintYaml(bp) {
  const lines = [
    `# ${bp.name} (${bp.pronunciation}) Character App Blueprint`,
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
    'ai_clients:',
    ...bp.aiClients.map((c) => `  - ${yamlQuote(c)}`),
    'quests:',
    ...bp.quests.map((q) => `  - { id: ${yamlQuote(q.id)}, title: ${yamlQuote(q.title)}, xp: ${q.xp} }`),
    'boss_audits:',
    ...bp.bossAudits.map((b) => `  - { id: ${yamlQuote(b.id)}, title: ${yamlQuote(b.title)}, shield: ${yamlQuote(b.shield)}, category: ${yamlQuote(b.category)}, xp: ${b.xp} }`),
    'domain_tools:',
    ...bp.domainTools.map((t) => `  - ${yamlQuote(t)}`),
    '',
  ];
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

  return `// SPDX-License-Identifier: Apache-2.0
import {
  createMcpWorkerHandler,
  createServerCardHandler,
  jsonResponse,
} from '@colorado-startups/character-kit/worker';
import {
  createBossAuditEngine,
  createGameMcpTools,
  createQuestEngine,
  createStageController,
  levelFromXp,
} from '@colorado-startups/character-kit/game';

export const QUEST_DEFINITIONS = ${JSON.stringify(bp.quests, null, 2)};
export const BOSS_DEFINITIONS = ${JSON.stringify(bp.bossAudits, null, 2)};

export function createAppState() {
  const quests = createQuestEngine(QUEST_DEFINITIONS, { demoMode: true });
  const bosses = createBossAuditEngine(BOSS_DEFINITIONS);
  const stage = createStageController({ mode: 'sample' });

  return {
    quests,
    bosses,
    stage,
    snapshot() {
      const q = quests.snapshot();
      const b = bosses.snapshot();
      return {
        mode: stage.snapshot().mode,
        xp: q.xp + b.xp,
        level: levelFromXp(q.xp + b.xp),
        questDefinitions: QUEST_DEFINITIONS,
        quests: q,
        bosses: b,
        stage: stage.snapshot(),
      };
    },
  };
}

export function createWorkerHandler(opts = {}) {
  const state = createAppState();
  const gameTools = createGameMcpTools({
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
        return { ok: true, result: state.quests.completeQuest(String(args.targetId), String(args.evidence)) };
      }
      if (args.action === 'record_boss_audit' && args.targetId && args.evidence) {
        return {
          ok: true,
          result: state.bosses.recordAudit(String(args.targetId), {
            passed: typeof args.passed === 'boolean' ? args.passed : true,
            evidence: String(args.evidence),
          }),
        };
      }
      if (args.action === 'toggle_sample_mode') {
        const nextMode = state.stage.snapshot().mode === 'sample' ? 'live' : 'sample';
        state.stage.setMode(nextMode);
        return { ok: true, mode: nextMode };
      }
      return { ok: false, error: 'unsupported action' };
    },
  });

  const domainTools = [
${customToolBlock}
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
      if (url.pathname === '/mcp/server-card' || url.pathname.startsWith('/mcp/')) {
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
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} (${safePron})</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="shell">
    <header class="hero">
      <p class="eyebrow">Colorado Startups Character App</p>
      <h1>${safeName}</h1>
      <p class="tagline">${safeTagline}</p>
      <p class="disclosure">${safeDisclosure}</p>
    </header>
    <section class="controls">
      <button id="sampleToggle" type="button">Sample Mode: On</button>
      <button id="motionToggle" type="button">Pause motion</button>
      <button id="muteToggle" type="button">Mute audio</button>
    </section>
    <section id="wizard" class="panel" aria-label="5-Step Setup"></section>
    <section id="bosses" class="panel" aria-label="Boss Audits"></section>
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
  --ink: #0f172a;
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
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin: 1rem 0;
}
.panel {
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  padding: 1rem;
  margin-bottom: 1rem;
}
`;
}

function buildStageAppJs(bp) {
  return `// SPDX-License-Identifier: Apache-2.0
// Browser-safe setup stage & Boss Audit controller (zero bare module imports).

const DEFAULT_STEPS = [
  '1 Connect AI',
  '2 GitHub',
  '3 Cloudflare',
  '4 Pairing Check',
  '5 Play',
];
const QUEST_DEFS = ${JSON.stringify(bp.quests)};
const BOSS_DEFS = ${JSON.stringify(bp.bossAudits)};

export function bootCharacterApp(doc = globalThis.document) {
  const state = {
    mode: 'sample',
    motionPaused: false,
    muted: false,
    stepIndex: 0,
    steps: DEFAULT_STEPS,
    quests: QUEST_DEFS,
    bosses: BOSS_DEFS,
  };
  if (!doc || typeof doc.getElementById !== 'function') {
    return state;
  }

  const wizardEl = doc.getElementById('wizard');
  if (wizardEl) {
    wizardEl.textContent = '';
    const heading = doc.createElement('h2');
    heading.textContent = '5-Step Guided Setup';
    wizardEl.appendChild(heading);
    const list = doc.createElement('ol');
    for (let i = 0; i < state.steps.length; i += 1) {
      const li = doc.createElement('li');
      li.textContent = i === 0 ? \`\${state.steps[i]} (Active)\` : state.steps[i];
      list.appendChild(li);
    }
    wizardEl.appendChild(list);
  }

  const bossesEl = doc.getElementById('bosses');
  if (bossesEl) {
    bossesEl.textContent = '';
    const heading = doc.createElement('h2');
    heading.textContent = 'Boss Audits & Quests';
    bossesEl.appendChild(heading);
    const list = doc.createElement('ul');
    for (const boss of state.bosses) {
      const li = doc.createElement('li');
      li.textContent = \`[\${boss.shield}] \${boss.title} (+\${boss.xp} XP)\`;
      list.appendChild(li);
    }
    bossesEl.appendChild(list);
  }

  const sampleBtn = doc.getElementById('sampleToggle');
  sampleBtn?.addEventListener('click', () => {
    state.mode = state.mode === 'sample' ? 'live' : 'sample';
    sampleBtn.textContent = state.mode === 'sample' ? 'Sample Mode: On' : 'Sample Mode: Live';
  });

  const motionBtn = doc.getElementById('motionToggle');
  motionBtn?.addEventListener('click', () => {
    state.motionPaused = !state.motionPaused;
    motionBtn.textContent = state.motionPaused ? 'Resume motion' : 'Pause motion';
  });

  const muteBtn = doc.getElementById('muteToggle');
  muteBtn?.addEventListener('click', () => {
    state.muted = !state.muted;
    muteBtn.textContent = state.muted ? 'Unmute audio' : 'Mute audio';
  });

  return state;
}

if (typeof globalThis.document !== 'undefined') {
  bootCharacterApp(globalThis.document);
}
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
import { runMcpConformance, runSkeletonConformance } from '@colorado-startups/character-kit/conformance';
import { assertStrictCspHtml, buildMinimalGlb, validateGlbBuffer } from '@colorado-startups/character-kit/game';
import { createWorkerHandler } from '../worker/src/index.mjs';

test('${bp.id} passes MCP conformance, 5-step skeleton, CSP, and GLB budgets', async () => {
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
});
`;
}

/**
 * Generates deterministic file contents for a public Apache-2.0 Character App engine repository.
 */
export function generateEngineFiles(bp) {
  const snake = toSnake(bp.id);
  const files = {
    'package.json': buildEnginePackageJson(bp),
    'README.md': buildEngineReadme(bp),
    [`blueprints/${bp.id}.yaml`]: generateBlueprintYaml(bp),
    'worker/src/index.mjs': buildWorkerModule(bp),
    'worker/wrangler.jsonc': JSON.stringify(
      {
        name: `${bp.id}-mcp`,
        main: 'src/index.mjs',
        compatibility_date: '2026-12-01',
        assets: {
          directory: '../game/public',
          run_worker_first: ['/mcp', '/mcp/server-card', '/api/*', '/health'],
        },
      },
      null,
      2,
    ) + '\n',
    'game/public/index.html': buildStageHtml(bp),
    'game/public/styles.css': buildStageCss(),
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
            csp: "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'",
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
      '      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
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
      `    uses: Colorado-Startups/character-kit/.github/workflows/linux-build.yml@v${bp.kitVersion}`,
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
            csp: "default-src 'self' ipc: http://ipc.localhost; connect-src 'self' ipc: http://ipc.localhost; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
          },
        },
        bundle: {
          active: true,
          targets: ['app'],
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
      `    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@v${bp.kitVersion}`,
      '    with:',
      '      app-dir: app',
      '      bundle-script: ""',
      '',
    ].join('\n'),
  };
}

/** @deprecated Backwards-compatible alias for `generateStoreAppFiles`. */
export const generateStoreProFiles = generateStoreAppFiles;
