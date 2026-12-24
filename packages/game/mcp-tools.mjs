// SPDX-License-Identifier: Apache-2.0
// Reusable MCP game-state tools compatible with @colorado-startups/character-kit/worker.

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Builds standard MCP game tools (`game_state`, `game_quests`, `game_guide`, `game_act`)
 * compatible with `createMcpWorkerHandler` tool validation.
 */
export function createGameMcpTools(options = {}) {
  if (!isPlainObject(options) || typeof options.getState !== 'function') {
    throw new TypeError('createGameMcpTools requires a getState() function');
  }

  const guide = isPlainObject(options.guide)
    ? options.guide
    : {
        summary: 'Complete the 5-step setup, earn XP from verified quests, and clear Boss Audit shields.',
        steps: ['connect-ai', 'github', 'cloudflare', 'pairing', 'play'],
      };

  return [
    {
      name: 'game_state',
      description: 'Returns current game progress, XP, level, setup mode, and Boss Audit shield status.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        title: 'Game State',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (_args, ctx) => {
        const state = await options.getState(ctx);
        return {
          mode: state?.mode || 'sample',
          xp: Number(state?.xp ?? 0),
          level: Number(state?.level ?? 1),
          quests: state?.quests ?? null,
          bosses: state?.bosses ?? null,
          stage: state?.stage ?? null,
        };
      },
    },
    {
      name: 'game_quests',
      description: 'Lists available quests, completion status, and verified evidence records.',
      inputSchema: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['all', 'completed', 'pending'],
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: 'Game Quests',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args, ctx) => {
        const state = await options.getState(ctx);
        const filter = args?.status || 'all';
        const definitions = Array.isArray(state?.questDefinitions) ? state.questDefinitions : [];
        const completed = isPlainObject(state?.quests?.completed) ? state.quests.completed : {};
        const items = definitions
          .map((def) => {
            const rec = completed[def.id] || null;
            return {
              id: def.id,
              title: def.title || def.id,
              xp: Number(def.xp ?? 0),
              completed: Boolean(rec),
              evidence: rec?.evidence || null,
            };
          })
          .filter((item) => {
            if (filter === 'completed') return item.completed;
            if (filter === 'pending') return !item.completed;
            return true;
          });
        return { filter, total: items.length, items };
      },
    },
    {
      name: 'game_guide',
      description: 'Returns setup instructions, game rules, and Boss Audit criteria for this Hero Agent app.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            minLength: 1,
            maxLength: 64,
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: 'Game Guide',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      handler: async (args) => {
        const topic = typeof args?.topic === 'string' ? args.topic.trim() : null;
        return {
          topic,
          guide,
        };
      },
    },
    {
      name: 'game_act',
      description: 'Executes a verified game action (for example toggling sample mode or recording a verified quest/audit).',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            minLength: 1,
            maxLength: 64,
          },
          targetId: {
            type: 'string',
            minLength: 1,
            maxLength: 64,
          },
          evidence: {
            type: 'string',
            minLength: 1,
            maxLength: 512,
          },
          passed: {
            type: 'boolean',
          },
          dryRun: {
            type: 'boolean',
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: 'Game Action',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      handler: async (args, ctx) => {
        const formatResult = (res) => {
          if (isPlainObject(res) && res.ok === false && !Array.isArray(res.content)) {
            return {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
              structuredContent: res,
              isError: true,
            };
          }
          return res;
        };

        if (args?.dryRun === true) {
          if (typeof options.previewAction === 'function') {
            return formatResult(await options.previewAction(args, ctx));
          }
          return formatResult({
            ok: false,
            dryRun: true,
            previewUnavailable: true,
            error: 'previewAction is not configured for dryRun',
            action: args.action,
            targetId: args.targetId ?? null,
          });
        }
        if (typeof options.performAction !== 'function') {
          return formatResult({
            ok: false,
            error: 'game_act handler is not configured in read-only mode',
            action: args.action,
          });
        }
        return formatResult(await options.performAction(args, ctx));
      },
    },
  ];
}
