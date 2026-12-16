// SPDX-License-Identifier: Apache-2.0
// Headless business-arena primitives: keyboard-first Triage Deck and Wax Seal Approval Gate.

import {
  computeSha256Hex,
  createRecallQueue,
  verifyApprovalEnvelope,
} from '../app/approve.mjs';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertNoUnsafeKeys(obj, label) {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (UNSAFE_KEYS.has(key)) {
      throw new TypeError(`${label} contains forbidden property "${key}"`);
    }
  }
}

function assertSafeId(id, label) {
  if (typeof id !== 'string' || !id.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const clean = id.trim();
  if (UNSAFE_KEYS.has(clean)) {
    throw new TypeError(`${label} "${clean}" is reserved`);
  }
  return clean;
}

const DEFAULT_TRIAGE_ACTIONS = Object.freeze([
  Object.freeze({ id: 'approve', label: 'Approve', key: 'a', clarity: true, xp: 10, completeQuest: true }),
  Object.freeze({ id: 'reject', label: 'Reject', key: 'r', clarity: true, xp: 10, completeQuest: true }),
  Object.freeze({ id: 'defer', label: 'Defer', key: 'd', clarity: false, xp: 0, completeQuest: false }),
]);

/**
 * Creates a headless keyboard-first Triage Deck review queue with clarity streak,
 * combo multiplier, undo/skip history, prototype-key rejection, and optional GameSession XP hook.
 */
export function createTriageDeck(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createTriageDeck expects an options object');
  }
  assertNoUnsafeKeys(options, 'createTriageDeck options');

  const rawItems = options.items ?? [];
  if (!Array.isArray(rawItems)) {
    throw new TypeError('createTriageDeck items must be an array');
  }

  const seenItemIds = new Set();
  const pending = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    if (!isPlainObject(raw)) {
      throw new TypeError(`Triage item at index ${i} must be a plain object`);
    }
    assertNoUnsafeKeys(raw, `items[${i}]`);
    const id = assertSafeId(raw.id, 'Triage item id');
    if (seenItemIds.has(id)) {
      throw new TypeError(`Duplicate triage item id: ${id}`);
    }
    seenItemIds.add(id);

    let questId = null;
    if (raw.questId !== undefined && raw.questId !== null) {
      questId = assertSafeId(raw.questId, `Triage item "${id}" questId`);
    }
    const xp = raw.xp === undefined ? 10 : Number(raw.xp);
    if (!Number.isFinite(xp) || xp < 0) {
      throw new TypeError(`Triage item "${id}" xp must be a non-negative finite number`);
    }
    if (raw.meta !== undefined) {
      if (!isPlainObject(raw.meta)) {
        throw new TypeError(`Triage item "${id}" meta must be a plain object`);
      }
      assertNoUnsafeKeys(raw.meta, `items[${i}].meta`);
    }

    pending.push({
      id,
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id,
      summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
      category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'general',
      priority: Number.isFinite(raw.priority) ? Number(raw.priority) : 0,
      questId,
      xp,
      meta: raw.meta ? { ...raw.meta } : {},
    });
  }

  const rawActions = options.actions ?? DEFAULT_TRIAGE_ACTIONS;
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    throw new TypeError('createTriageDeck actions must be a non-empty array');
  }

  const actionsById = new Map();
  const actionsByKey = new Map();
  const normalizedActions = [];
  for (let i = 0; i < rawActions.length; i += 1) {
    const raw = rawActions[i];
    if (!isPlainObject(raw)) {
      throw new TypeError(`Triage action at index ${i} must be a plain object`);
    }
    assertNoUnsafeKeys(raw, `actions[${i}]`);
    const id = assertSafeId(raw.id, 'Triage action id');
    if (actionsById.has(id)) {
      throw new TypeError(`Duplicate triage action id: ${id}`);
    }
    const key = typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim().toLowerCase() : null;
    const xp = raw.xp === undefined ? undefined : Number(raw.xp);
    if (xp !== undefined && (!Number.isFinite(xp) || xp < 0)) {
      throw new TypeError(`Triage action "${id}" xp must be a non-negative finite number`);
    }
    const action = Object.freeze({
      id,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
      key,
      clarity: raw.clarity !== false,
      xp,
      completeQuest: raw.completeQuest !== false,
    });
    actionsById.set(id, action);
    if (key && !actionsByKey.has(key)) {
      actionsByKey.set(key, action);
    }
    normalizedActions.push(action);
  }

  const comboStep = options.comboStep === undefined ? 0.25 : Number(options.comboStep);
  if (!Number.isFinite(comboStep) || comboStep < 0) {
    throw new TypeError('comboStep must be a non-negative finite number');
  }
  const maxComboMultiplier = options.maxComboMultiplier === undefined ? 4 : Number(options.maxComboMultiplier);
  if (!Number.isFinite(maxComboMultiplier) || maxComboMultiplier < 1) {
    throw new TypeError('maxComboMultiplier must be >= 1');
  }

  const session = options.session ?? null;
  const requeueOnSkip = Boolean(options.requeueOnSkip);
  const total = pending.length;

  let clarityStreak = 0;
  let score = 0;
  const decisions = [];
  const skipped = [];
  const history = [];

  const comboFromStreak = (streak) => {
    if (streak <= 1) return 1;
    const raw = 1 + (streak - 1) * comboStep;
    return Math.round(Math.min(maxComboMultiplier, raw) * 100) / 100;
  };

  const cloneItem = (item) => (item ? { ...item, meta: { ...item.meta } } : null);

  const current = () => cloneItem(pending[0] ?? null);

  const snapshot = () => ({
    total,
    remaining: pending.length,
    reviewedCount: decisions.length,
    skippedCount: skipped.length,
    clarityStreak,
    comboMultiplier: comboFromStreak(clarityStreak),
    score,
    done: pending.length === 0,
    current: current(),
    decisions: decisions.map((d) => ({ ...d, details: { ...d.details } })),
    actions: normalizedActions.map((a) => ({ ...a })),
  });

  const act = (actionId, details = {}) => {
    const cleanActionId = assertSafeId(actionId, 'actionId');
    const action = actionsById.get(cleanActionId);
    if (!action) {
      throw new TypeError(`Unknown triage action id: ${cleanActionId}`);
    }
    if (details !== undefined) {
      if (!isPlainObject(details)) {
        throw new TypeError('act details must be a plain object');
      }
      assertNoUnsafeKeys(details, 'act details');
    }

    const item = pending.shift();
    if (!item) {
      return {
        ok: false,
        done: true,
        itemId: null,
        actionId: cleanActionId,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        points: 0,
        score,
        remaining: 0,
        questResult: null,
      };
    }

    const prevStreak = clarityStreak;
    const prevScore = score;
    clarityStreak = action.clarity ? clarityStreak + 1 : 0;
    const comboMultiplier = comboFromStreak(clarityStreak);
    const baseXp = action.xp !== undefined ? action.xp : item.xp;
    const points = Math.round(baseXp * comboMultiplier);
    score += points;

    let questResult = null;
    if (
      session
      && typeof session.completeQuest === 'function'
      && item.questId
      && action.completeQuest
    ) {
      questResult = session.completeQuest(item.questId, `triage:${item.id}:${cleanActionId}`);
    }

    decisions.push({
      itemId: item.id,
      actionId: cleanActionId,
      clarityStreak,
      comboMultiplier,
      points,
      details: details ? { ...details } : {},
    });
    history.push({ kind: 'act', item, prevStreak, prevScore });

    return {
      ok: true,
      done: pending.length === 0,
      itemId: item.id,
      actionId: cleanActionId,
      clarityStreak,
      comboMultiplier,
      points,
      score,
      remaining: pending.length,
      questResult,
    };
  };

  const skip = () => {
    const item = pending.shift();
    if (!item) {
      return {
        ok: false,
        done: true,
        itemId: null,
        skipped: false,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        score,
        remaining: 0,
      };
    }

    const prevStreak = clarityStreak;
    const prevScore = score;
    clarityStreak = 0;

    if (requeueOnSkip) {
      pending.push(item);
    } else {
      skipped.push(item);
    }
    history.push({ kind: 'skip', item, prevStreak, prevScore, requeued: requeueOnSkip });

    return {
      ok: true,
      done: pending.length === 0,
      itemId: item.id,
      skipped: true,
      clarityStreak,
      comboMultiplier: 1,
      score,
      remaining: pending.length,
    };
  };

  const undo = () => {
    const frame = history.pop();
    if (!frame) {
      return {
        ok: false,
        restoredItemId: null,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        score,
        current: current(),
      };
    }

    clarityStreak = frame.prevStreak;
    score = frame.prevScore;

    if (frame.kind === 'act') {
      decisions.pop();
      pending.unshift(frame.item);
    } else if (frame.kind === 'skip') {
      if (frame.requeued) {
        const tailIdx = pending.lastIndexOf(frame.item);
        if (tailIdx !== -1) pending.splice(tailIdx, 1);
      } else {
        skipped.pop();
      }
      pending.unshift(frame.item);
    }

    return {
      ok: true,
      restoredItemId: frame.item.id,
      clarityStreak,
      comboMultiplier: comboFromStreak(clarityStreak),
      score,
      current: current(),
    };
  };

  const handleKey = (rawKey) => {
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      throw new TypeError('handleKey expects a non-empty key string');
    }
    const normalized = rawKey.trim().toLowerCase();
    const action = actionsByKey.get(normalized);
    if (action) {
      return act(action.id);
    }
    if (normalized === 's' || normalized === 'arrowright' || normalized === 'space') {
      return skip();
    }
    if (normalized === 'z' || normalized === 'backspace') {
      return undo();
    }
    return {
      ok: false,
      unhandled: true,
      key: rawKey,
      clarityStreak,
      comboMultiplier: comboFromStreak(clarityStreak),
      score,
      remaining: pending.length,
    };
  };

  return {
    current,
    act,
    skip,
    undo,
    handleKey,
    snapshot,
  };
}

function serializeEnvelopePayload(envelope) {
  if (typeof envelope === 'string') {
    return { payload: envelope, explicitId: null, providedDigest: null };
  }
  if (!isPlainObject(envelope)) {
    throw new TypeError('Approval Seal envelope must be a plain object or string');
  }
  assertNoUnsafeKeys(envelope, 'envelope');
  const explicitId = envelope.id !== undefined && envelope.id !== null
    ? assertSafeId(envelope.id, 'envelope.id')
    : null;
  const providedDigest = envelope.digest ?? envelope.digest_sha256 ?? null;
  let payload;
  if (typeof envelope.payload === 'string') {
    payload = envelope.payload;
  } else if (envelope.payload !== undefined) {
    payload = JSON.stringify(envelope.payload);
  } else {
    const rest = {};
    for (const key of Object.keys(envelope)) {
      if (key !== 'digest' && key !== 'digest_sha256') {
        rest[key] = envelope[key];
      }
    }
    payload = JSON.stringify(rest);
  }
  return { payload, explicitId, providedDigest };
}

/**
 * Creates a Wax Seal Approval Gate (Sign-Off Gate) backed by ../app/approve.mjs
 * SHA-256 envelope verification and a configurable 10s recall window.
 */
export function createApprovalSeal(options = {}) {
  if (options !== undefined && !isPlainObject(options)) {
    throw new TypeError('createApprovalSeal expects an options object');
  }
  assertNoUnsafeKeys(options, 'createApprovalSeal options');

  const defaultDeferMs = options.deferMs === undefined
    ? 10_000
    : (options.deferMs === false ? 0 : Number(options.deferMs));
  if (!Number.isFinite(defaultDeferMs) || defaultDeferMs < 0) {
    throw new TypeError('deferMs must be a non-negative finite number or false');
  }

  let recallOpts;
  if (options.intervalMs !== undefined || options.countdownSeconds !== undefined) {
    recallOpts = {
      intervalMs: options.intervalMs,
      countdownSeconds: options.countdownSeconds,
    };
  } else if (defaultDeferMs > 0) {
    if (defaultDeferMs >= 1000 && defaultDeferMs % 1000 === 0) {
      recallOpts = { intervalMs: 1000, countdownSeconds: defaultDeferMs / 1000 };
    } else {
      recallOpts = { intervalMs: defaultDeferMs, countdownSeconds: 1 };
    }
  } else {
    recallOpts = { intervalMs: 1000, countdownSeconds: 10 };
  }

  const recallQueue = createRecallQueue(recallOpts);
  const preparedByDigest = new Map();
  const pendingById = new Map();
  const committed = [];
  const recalled = [];
  let seq = 0;
  let disposed = false;

  const cloneRecord = (record) => ({ ...record });

  const snapshot = () => ({
    deferMs: defaultDeferMs,
    preparedCount: preparedByDigest.size,
    pendingCount: recallQueue.count(),
    committedCount: committed.length,
    recalledCount: recalled.length,
    activeIds: recallQueue.activeIds(),
    pending: [...pendingById.values()].map(cloneRecord),
    committed: committed.map(cloneRecord),
    recalled: recalled.map(cloneRecord),
    disposed,
  });

  const emitChange = () => {
    if (typeof options.onChange === 'function') {
      try {
        options.onChange(snapshot());
      } catch {
        // Keep gate state deterministic even if UI listeners throw.
      }
    }
  };

  const finalizeCommit = (record) => {
    pendingById.delete(record.id);
    const committedRecord = {
      ...record,
      status: 'committed',
      committedAt: new Date().toISOString(),
    };
    committed.push(committedRecord);
    if (typeof options.onCommit === 'function') {
      Promise.resolve(options.onCommit(cloneRecord(committedRecord))).catch(() => {});
    }
    return committedRecord;
  };

  const finalizeRecall = (record) => {
    pendingById.delete(record.id);
    const recalledRecord = {
      ...record,
      status: 'recalled',
      recalledAt: new Date().toISOString(),
    };
    recalled.push(recalledRecord);
    if (typeof options.onRecall === 'function') {
      try {
        options.onRecall(cloneRecord(recalledRecord));
      } catch {
        // Keep recall resilient to listener errors.
      }
    }
    return recalledRecord;
  };

  return {
    async prepare(envelope, summary = '') {
      if (disposed) {
        throw new TypeError('Approval Seal gate has been disposed');
      }
      const { payload, explicitId, providedDigest } = serializeEnvelopePayload(envelope);
      const digest = await computeSha256Hex(payload);
      if (providedDigest !== null) {
        const verification = await verifyApprovalEnvelope({ payload, digest: providedDigest });
        if (!verification.verified) {
          throw new TypeError('Approval Seal envelope digest does not match payload');
        }
      }
      const id = explicitId || `seal-${++seq}`;
      const cleanSummary = typeof summary === 'string' ? summary.trim() : String(summary ?? '');
      const record = {
        id,
        digest,
        payload,
        summary: cleanSummary || id,
        preparedAt: new Date().toISOString(),
        status: 'prepared',
      };
      preparedByDigest.set(digest, record);
      emitChange();
      return cloneRecord(record);
    },

    async confirm(input = {}) {
      if (disposed) {
        throw new TypeError('Approval Seal gate has been disposed');
      }
      if (!isPlainObject(input)) {
        throw new TypeError('confirm expects an options object with digest and payload');
      }
      assertNoUnsafeKeys(input, 'confirm input');

      const payload = typeof input.payload === 'string'
        ? input.payload
        : (input.payload !== undefined ? JSON.stringify(input.payload) : '');
      const verification = await verifyApprovalEnvelope({
        payload,
        digest: input.digest ?? input.digest_sha256 ?? '',
      });
      if (!verification.verified) {
        throw new TypeError('Approval Seal digest verification failed');
      }

      const preparedEntry = preparedByDigest.get(verification.computedHex) ?? null;
      const id = input.id !== undefined && input.id !== null
        ? assertSafeId(input.id, 'confirm.id')
        : (preparedEntry?.id ?? `seal-${++seq}`);
      const summary = typeof input.summary === 'string' && input.summary.trim()
        ? input.summary.trim()
        : (preparedEntry?.summary ?? id);

      const effectiveDeferMs = input.deferMs === undefined
        ? defaultDeferMs
        : (input.deferMs === false ? 0 : Number(input.deferMs));
      if (!Number.isFinite(effectiveDeferMs) || effectiveDeferMs < 0) {
        throw new TypeError('deferMs must be a non-negative finite number or false');
      }

      const baseRecord = {
        id,
        digest: verification.computedHex,
        payload,
        summary,
        confirmedAt: new Date().toISOString(),
      };

      if (effectiveDeferMs === 0) {
        const committedRecord = finalizeCommit(baseRecord);
        emitChange();
        return {
          ok: true,
          id,
          digest: verification.computedHex,
          status: 'committed',
          deferMs: 0,
          record: cloneRecord(committedRecord),
        };
      }

      const pendingRecord = {
        ...baseRecord,
        status: 'pending',
        deferMs: effectiveDeferMs,
      };
      pendingById.set(id, pendingRecord);

      recallQueue.arm({
        id,
        label: summary,
        originMode: options.originMode === 'live' ? 'live' : 'sample',
        originWorkerUrl: String(options.originWorkerUrl || ''),
        onCommit: () => {
          if (pendingById.has(id)) {
            finalizeCommit(pendingRecord);
          }
        },
        onUndo: () => {
          if (pendingById.has(id)) {
            finalizeRecall(pendingRecord);
          }
        },
        onChange: () => {
          emitChange();
        },
      });

      return {
        ok: true,
        id,
        digest: verification.computedHex,
        status: 'pending',
        deferMs: effectiveDeferMs,
        recallId: id,
      };
    },

    recall(id) {
      if (disposed) {
        return { ok: false, id: id ?? null, status: 'not_found' };
      }
      if (id === undefined) {
        const top = recallQueue.current();
        if (!top) {
          return { ok: false, id: null, status: 'not_found' };
        }
        recallQueue.undoLatest();
        return { ok: true, id: top.id, status: 'recalled' };
      }
      const cleanId = assertSafeId(id, 'recall id');
      const record = pendingById.get(cleanId);
      if (!record) {
        return { ok: false, id: cleanId, status: 'not_found' };
      }
      const cancelled = recallQueue.cancelWhere((entry) => entry.id === cleanId);
      if (cancelled.length === 0) {
        return { ok: false, id: cleanId, status: 'not_found' };
      }
      finalizeRecall(record);
      emitChange();
      return { ok: true, id: cleanId, status: 'recalled' };
    },

    flush() {
      if (disposed) {
        return { ok: false, committedIds: [] };
      }
      const pendingIds = recallQueue.activeIds();
      recallQueue.flushAll();
      return { ok: true, committedIds: pendingIds };
    },

    snapshot,

    dispose() {
      if (disposed) return snapshot();
      disposed = true;
      recallQueue.cancelAll();
      pendingById.clear();
      preparedByDigest.clear();
      emitChange();
      return snapshot();
    },
  };
}
