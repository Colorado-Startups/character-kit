// SPDX-License-Identifier: Apache-2.0
// Conformance suite for Colorado Startups 3D character game Workers, MCP tools, CSP HTML, and GLB assets.

import assert from 'node:assert/strict';

import { assertStrictCspHtml, levelFromXp, validateGlbBuffer } from '../packages/game/index.mjs';

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function normalizePath(rawPath, fallback) {
  const clean = String(rawPath || fallback).trim() || fallback;
  return clean.startsWith('/') ? clean : `/${clean}`;
}

function buildRpcRequest(endpoint, method, params, id, headers = {}) {
  return new Request(endpoint, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params },
    ),
  });
}

async function callJsonRpc(handler, endpoint, method, params, id, headers = {}) {
  const res = await handler(buildRpcRequest(endpoint, method, params, id, headers));
  assert.equal(res.status, 200, `expected 200 for ${method}, got ${res.status}`);
  const payload = await res.json();
  assert.equal(payload.jsonrpc, '2.0');
  assert.equal(payload.id, id);
  assert.ok(payload.result && !payload.error, `unexpected JSON-RPC error on ${method}: ${JSON.stringify(payload.error)}`);
  return payload.result;
}

function extractToolData(result) {
  assert.ok(Array.isArray(result.content), 'tools/call result must contain content array');
  if (result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent)) {
    return result.structuredContent;
  }
  const textEntry = result.content.find((entry) => entry?.type === 'text' && typeof entry.text === 'string');
  assert.ok(textEntry, 'tools/call result missing structuredContent or text JSON content');
  return JSON.parse(textEntry.text);
}

function summarizeQuestItems(items) {
  return items.map((item) => ({
    id: item?.id ?? null,
    completed: Boolean(item?.completed),
    evidence: item?.evidence ?? null,
  }));
}

/**
 * Verifies a character game Worker and asset bundle against health, SEP-2127 server card,
 * MCP game tools (`game_state`, `game_quests`, `game_guide`, `game_act`), combined XP/level
 * consistency, dry-run / unauthorized mutation isolation, strict CSP HTML, and GLB budgets.
 */
export async function runGameConformance(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('runGameConformance expects an options object');
  }
  const { handler } = options;
  if (typeof handler !== 'function') {
    throw new TypeError('runGameConformance requires a Web Standards fetch handler function');
  }

  const baseUrl = stripTrailingSlashes(String(options.baseUrl || 'https://example.workers.dev').trim() || 'https://example.workers.dev');
  const mcpPath = normalizePath(options.mcpPath, '/mcp');
  const baseCardPath = mcpPath.length > 1 ? stripTrailingSlashes(mcpPath) : '';
  const serverCardPath = normalizePath(options.serverCardPath, `${baseCardPath}/server-card`);
  const expectServerCard = Boolean(options.expectServerCard);
  const authMode = options.authMode || 'none';
  if (authMode !== 'none' && authMode !== 'bearer' && authMode !== 'oauth') {
    throw new TypeError(`Invalid authMode: ${authMode}`);
  }
  const authHeaders = options.bearerToken ? { authorization: `Bearer ${options.bearerToken}` } : {};
  const endpoint = `${baseUrl}${mcpPath}`;
  const checks = [];

  // 1. Health endpoints (/api/health and /health).
  for (const healthPath of ['/api/health', '/health']) {
    const res = await handler(new Request(`${baseUrl}${healthPath}`));
    assert.equal(res.status, 200, `${healthPath} must return HTTP 200`);
    const body = await res.json();
    assert.equal(body?.ok, true, `${healthPath} must return JSON with ok: true`);
  }
  checks.push('game:health');

  // 2. Optional SEP-2127 server card endpoint.
  if (expectServerCard) {
    const cardRes = await handler(new Request(`${baseUrl}${serverCardPath}`));
    assert.equal(cardRes.status, 200, `${serverCardPath} must return HTTP 200 when expectServerCard is true`);
    const cardJson = await cardRes.json();
    assert.ok(typeof cardJson?.name === 'string' && cardJson.name.length > 0, 'server card missing name');
    assert.ok(Array.isArray(cardJson?.remotes) && cardJson.remotes.length > 0, 'server card missing remotes');
    const etag = cardRes.headers.get('etag');
    assert.ok(etag, 'server card must emit ETag header');
    const condRes = await handler(new Request(`${baseUrl}${serverCardPath}`, {
      headers: { 'if-none-match': etag },
    }));
    assert.equal(condRes.status, 304, 'server card must return 304 when If-None-Match matches ETag');
    checks.push('game:server-card');
  }

  // 3. Required MCP game tools.
  const listed = await callJsonRpc(handler, endpoint, 'tools/list', undefined, 'game-tools-list', authHeaders);
  assert.ok(Array.isArray(listed.tools), 'tools/list must return tools array');
  const toolNames = new Set(listed.tools.map((t) => t.name));
  for (const requiredTool of ['game_state', 'game_quests', 'game_guide', 'game_act']) {
    assert.ok(toolNames.has(requiredTool), `missing required MCP game tool: ${requiredTool}`);
  }
  for (const tool of listed.tools) {
    assert.ok(
      typeof tool.annotations?.title === 'string' && tool.annotations.title.trim().length > 0,
      `tool ${tool.name} missing required non-empty annotations.title`,
    );
  }
  checks.push('game:mcp-tools-list');

  // 4. game_state combined XP/level consistency, game_quests, and game_guide.
  const stateResult = await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_state', arguments: {} },
    'game-state-1',
    authHeaders,
  );
  assert.notEqual(stateResult.isError, true, 'game_state must not return isError: true');
  const state = extractToolData(stateResult);
  assert.ok(state.mode === 'sample' || state.mode === 'live', `game_state mode must be sample or live, got ${String(state.mode)}`);
  assert.ok(typeof state.xp === 'number' && Number.isFinite(state.xp) && state.xp >= 0, 'game_state xp must be a non-negative finite number');
  assert.ok(Number.isInteger(state.level) && state.level >= 1, 'game_state level must be a positive integer');
  if (state.quests && typeof state.quests.xp === 'number' && state.bosses && typeof state.bosses.xp === 'number') {
    assert.equal(state.xp, state.quests.xp + state.bosses.xp, 'game_state xp must equal quests.xp + bosses.xp');
  }
  const xpPerLevel = options.xpPerLevel ?? state.xpPerLevel ?? 100;
  assert.equal(state.level, levelFromXp(state.xp, xpPerLevel), 'game_state level must match levelFromXp(xp, xpPerLevel)');
  checks.push('game:state-xp-level');

  const questsResult = await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_quests', arguments: {} },
    'game-quests-1',
    authHeaders,
  );
  assert.notEqual(questsResult.isError, true, 'game_quests must not return isError: true');
  const questsData = extractToolData(questsResult);
  assert.ok(Array.isArray(questsData.items), 'game_quests must return items array');
  const questStatusesBefore = summarizeQuestItems(questsData.items);
  checks.push('game:quests-tool');

  const guideResult = await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_guide', arguments: {} },
    'game-guide-1',
    authHeaders,
  );
  assert.notEqual(guideResult.isError, true, 'game_guide must not return isError: true');
  const guideData = extractToolData(guideResult);
  assert.ok(guideData.guide && typeof guideData.guide === 'object', 'game_guide must return guide object');
  checks.push('game:guide-tool');

  // 5. game_act dryRun non-mutation and unauthorized live mutation rejection.
  const pendingQuest = questsData.items.find((item) => !item.completed);
  const targetId = typeof pendingQuest?.id === 'string' && pendingQuest.id
    ? pendingQuest.id
    : (typeof questsData.items[0]?.id === 'string' && questsData.items[0].id ? questsData.items[0].id : 'q1');

  const dryResult = await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    {
      name: 'game_act',
      arguments: {
        action: 'complete_quest',
        targetId,
        evidence: 'conformance-dry-run',
        dryRun: true,
      },
    },
    'game-act-dry',
    authHeaders,
  );
  assert.ok(Array.isArray(dryResult.content), 'game_act dryRun must return content array');
  const afterDryState = extractToolData(await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_state', arguments: {} },
    'game-state-after-dry',
    authHeaders,
  ));
  assert.equal(afterDryState.xp, state.xp, 'game_act dryRun must not mutate XP');
  assert.equal(afterDryState.level, state.level, 'game_act dryRun must not mutate level');
  assert.equal(afterDryState.mode, state.mode, 'game_act dryRun must not mutate mode');
  const afterDryQuests = extractToolData(await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_quests', arguments: {} },
    'game-quests-after-dry',
    authHeaders,
  ));
  assert.deepEqual(
    summarizeQuestItems(afterDryQuests.items),
    questStatusesBefore,
    'game_act dryRun must not mutate quest completion records',
  );
  checks.push('game:act-dry-run');

  const liveRes = await handler(buildRpcRequest(
    endpoint,
    'tools/call',
    {
      name: 'game_act',
      arguments: {
        action: 'complete_quest',
        targetId,
        evidence: 'conformance-unauthorized-live',
        dryRun: false,
      },
    },
    'game-act-live-unauth',
    {},
  ));
  if (authMode === 'bearer' || authMode === 'oauth') {
    if (liveRes.status === 401) {
      assert.ok(liveRes.headers.get('www-authenticate'), '401 response must include WWW-Authenticate');
    } else {
      assert.equal(liveRes.status, 200, 'protected MCP endpoint must return 401 or JSON-RPC isError: true');
      const livePayload = await liveRes.json();
      assert.equal(livePayload.result?.isError, true, 'unauthorized live game_act mutation must return isError: true');
    }
  } else {
    assert.equal(liveRes.status, 200, 'expected 200 JSON-RPC response for open MCP game_act probe');
    const livePayload = await liveRes.json();
    assert.equal(livePayload.result?.isError, true, 'unauthorized live game_act mutation must return isError: true');
  }
  const afterLiveState = extractToolData(await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_state', arguments: {} },
    'game-state-after-live',
    authHeaders,
  ));
  assert.equal(afterLiveState.xp, state.xp, 'rejected live game_act must not mutate XP');
  assert.equal(afterLiveState.level, state.level, 'rejected live game_act must not mutate level');
  const afterLiveQuests = extractToolData(await callJsonRpc(
    handler,
    endpoint,
    'tools/call',
    { name: 'game_quests', arguments: {} },
    'game-quests-after-live',
    authHeaders,
  ));
  assert.deepEqual(
    summarizeQuestItems(afterLiveQuests.items),
    questStatusesBefore,
    'rejected live game_act must not mutate quest completion records',
  );
  checks.push('game:act-unauthorized-rejected');

  // 6. Optional strict CSP HTML verification.
  if (options.html !== undefined) {
    const cspReport = assertStrictCspHtml(options.html);
    assert.equal(cspReport.ok, true, `Strict CSP HTML check failed: ${cspReport.errors.join('; ')}`);
    checks.push('game:strict-csp-html');
  }

  // 7. Optional GLB binary budget and structure verification.
  if (options.glbBytes !== undefined) {
    const glbReport = validateGlbBuffer(options.glbBytes);
    assert.equal(glbReport.ok, true, `GLB validation failed: ${glbReport.errors.join('; ')}`);
    checks.push('game:glb-buffer');
  }

  return {
    passed: true,
    checks,
  };
}
