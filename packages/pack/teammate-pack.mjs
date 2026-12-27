// SPDX-License-Identifier: Apache-2.0
// Portable Teammate Pack ZIP builder (SKILL.md + A2A v1.0 agent-card.json + non-PRC MCP recipes).

import { filterClientsForApp, renderClientRecipe } from '../../registry/index.mjs';
import { buildAgentCard, hasControlOrLoneSurrogate } from '@colorado-startups/cloudflare-free-tier-guard/edge';
import { assertSafePublicUrl, buildZip } from '@colorado-startups/ai-application-connectors/pack';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DEFAULT_CLIENTS = ['hermes', 'goose', 'openclaw', 'openhands', 'opencode', 'jan', 'anythingllm', 'claude'];

function requireSingleLineText(value, label) {
  if (typeof value !== 'string' || !value.trim() || hasControlOrLoneSurrogate(value)) {
    throw new TypeError(`${label} must be a non-empty string without control characters, newlines, or unpaired surrogates`);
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
    `description: ${JSON.stringify(description)}`,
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
 * Builds a deterministic portable Teammate Pack ZIP (`SKILL.md`, `agent-card.json`, `mcp-recipes.json`, `README.md`).
 */
export function buildTeammatePack(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new TypeError('buildTeammatePack expects a config object');
  }
  const slug = requireSingleLineText(config.slug, 'teammatePack.slug').toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid teammatePack.slug: ${slug}`);
  }
  const name = requireSingleLineText(config.name, 'teammatePack.name');
  const role = requireSingleLineText(config.role, 'teammatePack.role');
  const description = requireSingleLineText(config.description, 'teammatePack.description');
  const mcpUrl = assertSafePublicUrl(config.mcpUrl, 'teammatePack.mcpUrl').toString();
  const clientIds = Array.isArray(config.clientIds) && config.clientIds.length > 0
    ? config.clientIds
    : DEFAULT_CLIENTS;
  const handoffTargets = Array.isArray(config.handoffTargets)
    ? config.handoffTargets.map((t, idx) => {
        const clean = requireSingleLineText(t, `teammatePack.handoffTargets[${idx}]`).toLowerCase();
        if (!SLUG_RE.test(clean)) {
          throw new TypeError(`Invalid teammatePack.handoffTargets[${idx}]: ${clean}`);
        }
        return clean;
      })
    : [];

  const clients = filterClientsForApp(clientIds);
  const recipes = clients.map((client) => renderClientRecipe(client, {
    slug,
    name,
    mcpUrl,
    stdioPackage: config.stdioPackage ?? null,
  }));

  const agentJson = buildAgentCard({
    slug,
    name,
    role,
    description,
    version: config.version,
    a2aUrl: config.a2aUrl,
    mcpUrl,
    avatarUrl: config.avatarUrl,
    mcpApps: config.mcpApps,
    authSchemes: config.authSchemes,
    skills: config.skills,
    handoffTargets,
  });

  const skillMd = renderSkillMarkdown({ slug, name, role, description, mcpUrl, handoffTargets });
  const readmeMd = [
    `# ${name} Teammate Pack`,
    '',
    `Role: ${role}`,
    '',
    '## Included Files',
    '',
    '- `SKILL.md`: Portable persona and tool instructions for Hermes, OpenClaw, OpenCode, and Claude.',
    '- `agent-card.json`: A2A v1.0 compliant capability card.',
    '- `mcp-recipes.json`: Connection snippets for supported non-PRC desktop hosts.',
    '',
  ].join('\n');

  const entries = [
    { path: 'README.md', content: readmeMd },
    { path: 'SKILL.md', content: skillMd },
    { path: 'agent-card.json', content: `${JSON.stringify(agentJson, null, 2)}\n` },
    { path: 'mcp-recipes.json', content: `${JSON.stringify({ slug, name, mcpUrl, recipes }, null, 2)}\n` },
  ];

  return {
    agentJson,
    recipes,
    entries,
    zip: buildZip(entries),
  };
}
