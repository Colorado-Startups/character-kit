// SPDX-License-Identifier: Apache-2.0
// Portable Teammate Pack ZIP builder (SKILL.md + A2A agent.json + non-PRC MCP recipes).

import { filterClientsForApp, renderClientRecipe } from '../../registry/index.mjs';
import { assertSafePublicUrl } from './manifests.mjs';
import { buildZip } from './zip.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DEFAULT_CLIENTS = ['hermes', 'goose', 'openclaw', 'openhands', 'opencode', 'jan', 'anythingllm', 'claude'];

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value.trim();
}

function renderSkillMarkdown({ slug, name, role, description, mcpUrl, handoffTargets }) {
  const handoffLine = handoffTargets.length > 0
    ? handoffTargets.map((target) => `- \`${target}\``).join('\n')
    : '- None configured';
  return [
    '---',
    `name: ${slug}`,
    `description: ${description}`,
    '---',
    '',
    `# ${name} (${role})`,
    '',
    `${description}`,
    '',
    '## Connection',
    '',
    `- Remote MCP endpoint: \`${mcpUrl}\``,
    '- Transport: `streamable-http` with OAuth 2.1 PKCE',
    '- Write safety: External actions wait for explicit human approval in the desktop app.',
    '',
    '## Recommended Teammate Handoffs',
    '',
    handoffLine,
    '',
  ].join('\n');
}

/**
 * Builds a deterministic portable Teammate Pack ZIP (`SKILL.md`, `agent.json`, `mcp-recipes.json`, `README.md`).
 */
export function buildTeammatePack(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('buildTeammatePack expects a config object');
  }
  const slug = requireText(config.slug, 'teammatePack.slug').toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid teammatePack.slug: ${slug}`);
  }
  const name = requireText(config.name, 'teammatePack.name');
  const role = requireText(config.role, 'teammatePack.role');
  const description = requireText(config.description, 'teammatePack.description');
  const mcpUrl = assertSafePublicUrl(config.mcpUrl, 'teammatePack.mcpUrl').toString();
  const clientIds = Array.isArray(config.clientIds) && config.clientIds.length > 0
    ? config.clientIds
    : DEFAULT_CLIENTS;
  const handoffTargets = Array.isArray(config.handoffTargets)
    ? config.handoffTargets.map((t) => requireText(t, 'teammatePack.handoffTarget').toLowerCase())
    : [];

  const clients = filterClientsForApp(clientIds);
  const recipes = clients.map((client) => renderClientRecipe(client, {
    slug,
    name,
    mcpUrl,
    stdioPackage: config.stdioPackage ?? null,
  }));

  const agentJson = {
    schemaVersion: 'a2a/1.0',
    slug,
    name,
    role,
    description,
    url: mcpUrl,
    authentication: { schemes: ['oauth2'] },
    handoffTargets,
  };

  const skillMd = renderSkillMarkdown({ slug, name, role, description, mcpUrl, handoffTargets });
  const readmeMd = [
    `# ${name} Teammate Pack`,
    '',
    `Role: ${role}`,
    '',
    '## Included Files',
    '',
    '- `SKILL.md`: Portable persona and tool instructions for Hermes, OpenClaw, OpenCode, and Claude.',
    '- `agent.json`: A2A-compatible capability card.',
    '- `mcp-recipes.json`: Connection snippets for supported non-PRC desktop hosts.',
    '',
  ].join('\n');

  const entries = [
    { path: 'README.md', content: readmeMd },
    { path: 'SKILL.md', content: skillMd },
    { path: 'agent.json', content: `${JSON.stringify(agentJson, null, 2)}\n` },
    { path: 'mcp-recipes.json', content: `${JSON.stringify({ slug, name, mcpUrl, recipes }, null, 2)}\n` },
  ];

  return {
    agentJson,
    recipes,
    entries,
    zip: buildZip(entries),
  };
}
