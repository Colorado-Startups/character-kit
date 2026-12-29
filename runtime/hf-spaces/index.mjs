// SPDX-License-Identifier: Apache-2.0
// Shared Hugging Face Spaces ZeroGPU (Blackwell 48 GB / 96 GB) runtime constants and bundle builder.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideLicence, isModelWeightFile, loadLicenceClasses } from '../../policy/index.mjs';
import { CREATIVE_HERO_AGENTS } from '../crusoe/index.mjs';

export { CREATIVE_HERO_AGENTS };

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(MODULE_DIR, 'template');
const CANONICAL_LICENCE_GATE_PATH = join(MODULE_DIR, '..', 'crusoe', 'licence_gate.py');

const HF_TOKEN_RE = /(?:^|[^A-Za-z0-9])hf_[A-Za-z0-9]{10,}/;
const PACKAGE_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const GRADIO_5_VERSION_RE = /^5\.(\d+)\.(\d+)$/;

/**
 * Verified Hugging Face Spaces ZeroGPU specification (2026 official docs, verified 2026-12-29).
 */
export const HF_ZEROGPU_SPEC = Object.freeze({
  gpuModel: 'NVIDIA RTX Pro 6000 Blackwell',
  largeVramGb: 48,
  largeQuotaMultiplier: 1,
  xlargeVramGb: 96,
  xlargeQuotaMultiplier: 2,
  idleHourlyUsd: 0,
  sdk: 'gradio',
  sdkVersion: '5.31.0',
  hardware: 'zero-a10g',
  defaultPrivate: true,
  minFreeAccountAgeDays: 30,
  freeMaxSpaces: 2,
  freeApproxGpuMinPerDay: 5,
  proMonthlyUsd: 9,
  proMaxSpaces: 10,
  proQuotaMultiplier: 8,
  proIncludedCreditUsd: 2,
  verifiedDate: '2026-12-29',
});

/**
 * Selects the smallest ZeroGPU Blackwell slice covering vramGoalGb.
 */
export function selectZeroGpuSlice(vramGoalGb) {
  if (!Number.isFinite(vramGoalGb) || vramGoalGb <= 0) {
    throw new TypeError(`vramGoalGb must be a positive finite number, got: ${String(vramGoalGb)}`);
  }
  if (vramGoalGb <= HF_ZEROGPU_SPEC.largeVramGb) {
    return {
      slice: 'large',
      vramGb: HF_ZEROGPU_SPEC.largeVramGb,
      quotaMultiplier: HF_ZEROGPU_SPEC.largeQuotaMultiplier,
    };
  }
  if (vramGoalGb <= HF_ZEROGPU_SPEC.xlargeVramGb) {
    return {
      slice: 'xlarge',
      vramGb: HF_ZEROGPU_SPEC.xlargeVramGb,
      quotaMultiplier: HF_ZEROGPU_SPEC.xlargeQuotaMultiplier,
    };
  }
  throw new RangeError(
    `Model VRAM requirement (${vramGoalGb} GB) exceeds ZeroGPU xlarge (${HF_ZEROGPU_SPEC.xlargeVramGb} GB)`,
  );
}

function sanitizeYamlValue(value, fallback) {
  const clean = String(value ?? fallback).replace(/[\r\n]+/g, ' ').trim();
  return clean || fallback;
}

function validateSdkVersion(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return HF_ZEROGPU_SPEC.sdkVersion;
  }
  const clean = String(raw).trim();
  const match = GRADIO_5_VERSION_RE.exec(clean);
  if (!match || Number(match[1]) < 31) {
    throw new TypeError(
      `sdkVersion must be Gradio 5.31.0 or higher within 5.x for mcp_server support, got: ${clean}`,
    );
  }
  return clean;
}

/**
 * Renders the Hugging Face Space README.md with Gradio 5 ZeroGPU frontmatter.
 */
export function buildSpaceReadme(opts = {}) {
  const title = sanitizeYamlValue(opts.title, 'Character Kit ZeroGPU Space');
  const packageId = sanitizeYamlValue(opts.packageId, 'character-kit-hf-base');
  const modelId = sanitizeYamlValue(opts.modelId, '');
  const sdkVersion = validateSdkVersion(opts.sdkVersion);
  const hardware = opts.hardware === 'cpu-basic' ? 'cpu-basic' : HF_ZEROGPU_SPEC.hardware;
  const isPrivate = opts.private !== false;
  const mcpServer = opts.mcpServer === true;
  const gpuDurationSeconds = Number.isInteger(opts.gpuDurationSeconds) && opts.gpuDurationSeconds > 0
    ? opts.gpuDurationSeconds
    : 60;

  return `---
title: ${JSON.stringify(title)}
emoji: "✨"
colorFrom: blue
colorTo: indigo
sdk: gradio
sdk_version: ${sdkVersion}
app_file: app.py
suggested_hardware: ${hardware}
pinned: false
---

# ${title}

| Setting | Value |
| --- | --- |
| Package | \`${packageId}\` |
| Model | \`${modelId || 'unset'}\` |
| Visibility | \`private: ${isPrivate}\` |
| SDK | \`gradio\` (\`${sdkVersion}\`) |
| Hardware | \`${hardware}\` (\`$0\` idle compute) |
| GPU duration | \`${gpuDurationSeconds}s\` |
| MCP server | \`${mcpServer}\` |
| Licence gate | \`licence_gate.py --check\` (fail-closed) |
`;
}

function buildManifestFromAgent(packageId, agent) {
  const lic = agent.licence;
  const entry = {
    id: lic.id,
    name: `${agent.name} (${agent.modelId})`,
    class: lic.class,
    url: `https://huggingface.co/${agent.modelId}`,
    source_read: HF_ZEROGPU_SPEC.verifiedDate,
    commercial_model_use: lic.commercial_model_use,
    commercial_outputs: lic.commercial_outputs,
    files: [agent.modelId],
  };
  if (lic.version !== undefined) entry.version = lic.version;
  if (lic.revenue_cap_usd !== undefined) entry.revenue_cap_usd = lic.revenue_cap_usd;
  if (lic.ai_label_required !== undefined) entry.ai_label_required = lic.ai_label_required;
  if (lic.attribution_required !== undefined) entry.attribution_required = lic.attribution_required;
  if (lic.territory_excluded !== undefined) entry.territory_excluded = lic.territory_excluded;
  return {
    schema: 'licences/1',
    package: packageId,
    licences: [entry],
  };
}

/**
 * Validates a list of Space bundle files for required entries, Gradio SDK frontmatter,
 * valid licences/1 JSON, zero model-weight extensions, and zero leaked hf_ tokens.
 */
export function validateSpaceBundle(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new TypeError('Space bundle must be a non-empty array of { path, content }');
  }
  const byPath = new Map();
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') {
      throw new TypeError('Each Space bundle entry must have string path and content');
    }
    const cleanPath = file.path.trim();
    if (
      !cleanPath
      || cleanPath.length > 256
      || cleanPath.startsWith('/')
      || cleanPath.endsWith('/')
      || cleanPath.includes('\\')
      || /[\x00-\x1f\x7f]/.test(cleanPath)
      || cleanPath.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg === '.git')
    ) {
      throw new Error(`Invalid Space bundle path: ${cleanPath}`);
    }
    if (isModelWeightFile(cleanPath)) {
      throw new Error(`Blocked model-weight file in Space bundle: ${cleanPath}`);
    }
    if (HF_TOKEN_RE.test(file.content)) {
      throw new Error(`Potential Hugging Face token detected in ${cleanPath}`);
    }
    if (byPath.has(cleanPath)) {
      throw new Error(`Duplicate Space bundle path: ${cleanPath}`);
    }
    byPath.set(cleanPath, file.content);
  }

  for (const required of ['README.md', 'app.py', 'requirements.txt', 'licences.json', 'licence_gate.py']) {
    if (!byPath.has(required)) {
      throw new Error(`Space bundle missing required file: ${required}`);
    }
  }

  const readme = byPath.get('README.md');
  if (!/^sdk:\s*gradio\s*$/m.test(readme)) {
    throw new Error('Space README.md must declare sdk: gradio for ZeroGPU compatibility');
  }

  const manifest = JSON.parse(byPath.get('licences.json'));
  if (manifest.schema !== 'licences/1' || !Array.isArray(manifest.licences) || manifest.licences.length === 0) {
    throw new Error('Space licences.json must be a valid licences/1 document');
  }

  return {
    ok: true,
    fileCount: files.length,
    filePaths: Array.from(byPath.keys()).sort(),
    packageId: manifest.package,
  };
}

/**
 * Renders a private-by-default Gradio 5 ZeroGPU Space bundle with canonical licence_gate.py.
 */
export function renderSpaceTemplate(opts = {}) {
  const classes = loadLicenceClasses();
  const isPrivate = opts.private !== false;
  const hardware = opts.hardware === 'cpu-basic' ? 'cpu-basic' : HF_ZEROGPU_SPEC.hardware;
  const sdkVersion = validateSdkVersion(opts.sdkVersion);
  const mcpServer = opts.mcpServer === true;
  const gpuDurationSeconds = Number.isInteger(opts.gpuDurationSeconds) && opts.gpuDurationSeconds > 0
    ? opts.gpuDurationSeconds
    : 60;

  let packageId = opts.packageId ?? 'character-kit-hf-base';
  let title = opts.title ?? 'Character Kit ZeroGPU Base';
  let modelId = opts.modelId ?? '';
  let licencesJson;

  if (opts.agent) {
    const decision = decideLicence(opts.agent.licence, classes);
    if (decision === 'refuse') {
      throw new Error(`Refusing to render Space for ${opts.agent.slug ?? 'agent'}: licence decision is refuse`);
    }
    packageId = opts.packageId ?? `character-kit-${opts.agent.slug}`;
    if (!PACKAGE_ID_RE.test(packageId)) {
      throw new TypeError(`Invalid packageId: ${packageId}`);
    }
    title = opts.title ?? `${opts.agent.name} ZeroGPU`;
    if (opts.modelId !== undefined && opts.modelId !== null && String(opts.modelId).trim() !== '' && String(opts.modelId).trim() !== opts.agent.modelId) {
      throw new Error(
        `Refusing modelId override (${opts.modelId}) without matching licence metadata for ${opts.agent.slug}`,
      );
    }
    modelId = opts.agent.modelId;
    licencesJson = `${JSON.stringify(buildManifestFromAgent(packageId, opts.agent), null, 2)}\n`;
  } else {
    if (!PACKAGE_ID_RE.test(packageId)) {
      throw new TypeError(`Invalid packageId: ${packageId}`);
    }
    if (String(modelId).trim() !== '') {
      throw new Error(
        `Custom modelId (${modelId}) requires an agent or explicit licence manifest`,
      );
    }
    modelId = '';
    const baseManifest = JSON.parse(readFileSync(join(TEMPLATE_DIR, 'licences.json'), 'utf8'));
    baseManifest.package = packageId;
    licencesJson = `${JSON.stringify(baseManifest, null, 2)}\n`;
  }

  const readme = buildSpaceReadme({
    title,
    packageId,
    modelId,
    sdkVersion,
    hardware,
    private: isPrivate,
    mcpServer,
    gpuDurationSeconds,
  });
  let allowPatterns = [];
  if (opts.allowPatterns !== undefined) {
    if (!Array.isArray(opts.allowPatterns) || !opts.allowPatterns.every((p) => typeof p === 'string' && p.trim() && !/[\x00-\x1f\x7f]/.test(p))) {
      throw new TypeError('allowPatterns must be an array of non-empty glob strings');
    }
    allowPatterns = opts.allowPatterns.map((p) => p.trim());
  }
  const pyAllowPatterns = allowPatterns.length === 0
    ? '()'
    : `(${allowPatterns.map((p) => JSON.stringify(p)).join(', ')},)`;

  const appPy = readFileSync(join(TEMPLATE_DIR, 'app.py'), 'utf8')
    .replace(/^DEFAULT_PACKAGE_ID = .*$/m, () => `DEFAULT_PACKAGE_ID = ${JSON.stringify(packageId)}`)
    .replace(/^DEFAULT_MODEL_ID = .*$/m, () => `DEFAULT_MODEL_ID = ${JSON.stringify(modelId)}`)
    .replace(/^DEFAULT_GPU_DURATION_SECONDS = .*$/m, () => `DEFAULT_GPU_DURATION_SECONDS = ${gpuDurationSeconds}`)
    .replace(/^DEFAULT_MCP_SERVER_ENABLED = .*$/m, () => `DEFAULT_MCP_SERVER_ENABLED = ${mcpServer ? 'True' : 'False'}`)
    .replace(/^DEFAULT_ALLOW_PATTERNS: tuple\[str, \.\.\.\] = .*$/m, () => `DEFAULT_ALLOW_PATTERNS: tuple[str, ...] = ${pyAllowPatterns}`);
  const requirementsTxt = readFileSync(join(TEMPLATE_DIR, 'requirements.txt'), 'utf8');
  const licenceGatePy = readFileSync(CANONICAL_LICENCE_GATE_PATH, 'utf8');

  const files = [
    { path: 'README.md', content: readme },
    { path: 'app.py', content: appPy },
    { path: 'requirements.txt', content: requirementsTxt },
    { path: 'licences.json', content: licencesJson },
    { path: 'licence_gate.py', content: licenceGatePy },
    ...(opts.extraFiles ?? []),
  ];

  validateSpaceBundle(files);

  return {
    packageId,
    title,
    modelId,
    sdk: HF_ZEROGPU_SPEC.sdk,
    sdkVersion,
    hardware,
    private: isPrivate,
    mcpServer,
    gpuDurationSeconds,
    files,
  };
}
