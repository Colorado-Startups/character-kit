// SPDX-License-Identifier: Apache-2.0
// Tier 0 (Local-First) vs Tier 1 (Cloudflare Remote /mcp) vs Tier 2 (HF ZeroGPU) setup guidance.
// Pure Web Standards module: zero node:* imports, zero product names, zero pricing strings.

export const SETUP_TIER_IDS = Object.freeze([
  'tier0_local',
  'tier1_cloudflare',
  'tier2_zerogpu',
]);

export const TIER0_WIZARD_STEPS = Object.freeze([
  'connect-ai',
  'local-mcp',
  'pairing',
  'play',
]);

export const SETUP_TIER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'tier0_local',
    order: 0,
    accountsRequired: 0,
    label: 'Tier 0: Local-First (0 Cloud Accounts)',
    shortLabel: 'Local (0 accounts)',
    summary: 'Run Hero Agents immediately with local SQLite and strict 127.0.0.1 loopback or stdio MCP.',
    transports: Object.freeze(['stdio', 'loopback']),
    bindHost: '127.0.0.1',
    storage: 'Local SQLite (node:sqlite, mode 0600)',
    creativeOnly: false,
    optional: false,
  }),
  Object.freeze({
    id: 'tier1_cloudflare',
    order: 1,
    accountsRequired: 1,
    label: 'Tier 1: Cloudflare Remote /mcp (1 Login)',
    shortLabel: 'Cloudflare (1 login)',
    summary: 'Upgrade in one click to a remote Worker /mcp endpoint for mobile, web, and team access using the same SQLite schema.',
    transports: Object.freeze(['streamable-http']),
    bindHost: null,
    storage: 'Cloudflare Durable Object SQLite (same schema)',
    creativeOnly: false,
    optional: false,
  }),
  Object.freeze({
    id: 'tier2_zerogpu',
    order: 2,
    accountsRequired: 1,
    label: 'Tier 2: HF ZeroGPU (Creative Only)',
    shortLabel: 'HF ZeroGPU (Creative only)',
    summary: 'Optional GPU runtime strictly for Creative Studio Terrace agents.',
    transports: Object.freeze(['streamable-http']),
    bindHost: null,
    storage: 'Ephemeral GPU inference (Creative Studio Terrace only)',
    creativeOnly: true,
    optional: true,
  }),
]);

const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

/**
 * Pure Web Standards validator accepting only http://127.0.0.1:<port>/... URLs.
 */
export function isStrictLoopbackMcpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  const clean = rawUrl.trim();
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (code <= 32 || (code >= 0x7f && code <= 0x9f) || UNSAFE_URL_CHARS.has(clean[i])) {
      return false;
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.hostname !== '127.0.0.1') return false;
  if (!parsed.port) return false;
  const portNum = Number(parsed.port);
  return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
}

function parseValidRemoteHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return null;
  }
  const clean = rawUrl.trim();
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (code <= 32 || (code >= 0x7f && code <= 0x9f) || UNSAFE_URL_CHARS.has(clean[i])) {
      return null;
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
    return null;
  }
  return parsed.toString();
}

/**
 * Builds ordered Tier 0 -> Tier 1 -> optional Tier 2 setup and upgrade guidance for setup UIs.
 */
export function buildTierSetupGuidance(options = {}) {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const hasLocalMcp = Boolean(opts.hasLocalMcp);
  const hasCloudflareWorker = Boolean(opts.hasCloudflareWorker);
  const isCreativeAgent = Boolean(opts.isCreativeAgent);
  const includeTier2 = Boolean(opts.includeTier2) || isCreativeAgent;
  const localUrl = typeof opts.localUrl === 'string' && isStrictLoopbackMcpUrl(opts.localUrl)
    ? opts.localUrl.trim()
    : null;
  const remoteUrl = parseValidRemoteHttpsUrl(opts.remoteUrl);

  const tiers = SETUP_TIER_CATALOG
    .filter((entry) => entry.id !== 'tier2_zerogpu' || includeTier2)
    .map((entry) => ({
      ...entry,
      active: (entry.id === 'tier0_local' && hasLocalMcp && !hasCloudflareWorker)
        || (entry.id === 'tier1_cloudflare' && hasCloudflareWorker),
      configured: (entry.id === 'tier0_local' && hasLocalMcp)
        || (entry.id === 'tier1_cloudflare' && hasCloudflareWorker),
      endpointUrl: entry.id === 'tier0_local'
        ? localUrl
        : entry.id === 'tier1_cloudflare'
          ? remoteUrl
          : null,
    }));

  const activeTier = hasCloudflareWorker
    ? 'tier1_cloudflare'
    : hasLocalMcp
      ? 'tier0_local'
      : 'sample';

  const recommendedNextTier = hasCloudflareWorker
    ? (isCreativeAgent ? 'tier2_zerogpu' : null)
    : hasLocalMcp
      ? 'tier1_cloudflare'
      : 'tier0_local';

  const canUpgradeToTier1 = !hasCloudflareWorker;
  const upgradeHeadline = hasCloudflareWorker
    ? 'Connected to Tier 1 Cloudflare Remote /mcp.'
    : 'Start local in Tier 0 (0 accounts). Upgrade to Tier 1 Cloudflare /mcp anytime with the same SQLite schema.';

  return {
    tiers,
    activeTier,
    recommendedNextTier,
    canUpgradeToTier1,
    sameSchemaGuarantee: true,
    upgradeHeadline,
    upgradeReasons: Object.freeze([
      'Remote access from outside your laptop without opening LAN ports',
      'Mobile and web AI clients that require an HTTPS /mcp endpoint',
      'Shared team handoffs synced through Cloudflare Durable Object SQLite',
    ]),
  };
}
