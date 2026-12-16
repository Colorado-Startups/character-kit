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
 * combo multiplier, undo/skip history, prototype-key rejection, and deferred GameSession XP finalization.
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
  let finalized = false;
  const decisions = [];
  const skipped = [];
  const history = [];
  const committedQuests = [];
  const questErrors = [];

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
    finalized,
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

    if (finalized) {
      return {
        ok: false,
        finalized: true,
        done: pending.length === 0,
        itemId: null,
        actionId: cleanActionId,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        points: 0,
        score,
        remaining: pending.length,
        questResult: null,
      };
    }

    const item = pending.shift();
    if (!item) {
      return {
        ok: false,
        finalized: false,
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

    const questId = item.questId && action.completeQuest ? item.questId : null;
    const questEvidence = questId ? `triage:${item.id}:${cleanActionId}` : null;

    decisions.push({
      itemId: item.id,
      actionId: cleanActionId,
      clarityStreak,
      comboMultiplier,
      points,
      questId,
      questEvidence,
      details: details ? { ...details } : {},
    });
    history.push({ kind: 'act', item, prevStreak, prevScore });

    return {
      ok: true,
      finalized: false,
      done: pending.length === 0,
      itemId: item.id,
      actionId: cleanActionId,
      clarityStreak,
      comboMultiplier,
      points,
      score,
      remaining: pending.length,
      questResult: null,
    };
  };

  const skip = () => {
    if (finalized) {
      return {
        ok: false,
        finalized: true,
        done: pending.length === 0,
        itemId: null,
        skipped: false,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        score,
        remaining: pending.length,
      };
    }

    const item = pending.shift();
    if (!item) {
      return {
        ok: false,
        finalized: false,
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
      finalized: false,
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
    if (finalized) {
      return {
        ok: false,
        finalized: true,
        restoredItemId: null,
        clarityStreak,
        comboMultiplier: comboFromStreak(clarityStreak),
        score,
        current: current(),
      };
    }

    const frame = history.pop();
    if (!frame) {
      return {
        ok: false,
        finalized: false,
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
      finalized: false,
      restoredItemId: frame.item.id,
      clarityStreak,
      comboMultiplier: comboFromStreak(clarityStreak),
      score,
      current: current(),
    };
  };

  const finalize = () => {
    if (finalized) {
      return {
        ok: questErrors.length === 0,
        alreadyFinalized: true,
        finalized: true,
        reviewedCount: decisions.length,
        skippedCount: skipped.length,
        score,
        committedQuests: committedQuests.map((q) => ({ ...q })),
        questErrors: questErrors.map((e) => ({ ...e })),
      };
    }

    finalized = true;
    history.length = 0;

    if (session && typeof session.completeQuest === 'function') {
      for (const decision of decisions) {
        if (decision.questId && decision.questEvidence) {
          try {
            const res = session.completeQuest(decision.questId, decision.questEvidence);
            committedQuests.push({ ...res });
          } catch (err) {
            questErrors.push({
              itemId: decision.itemId,
              questId: decision.questId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }

    return {
      ok: questErrors.length === 0,
      alreadyFinalized: false,
      finalized: true,
      reviewedCount: decisions.length,
      skippedCount: skipped.length,
      score,
      committedQuests: committedQuests.map((q) => ({ ...q })),
      questErrors: questErrors.map((e) => ({ ...e })),
    };
  };

  const handleKey = (rawKey) => {
    if (typeof rawKey !== 'string' || rawKey.length === 0) {
      throw new TypeError('handleKey expects a non-empty key string');
    }
    const normalized = rawKey === ' ' ? 'space' : rawKey.trim().toLowerCase();
    if (!normalized) {
      throw new TypeError('handleKey expects a non-empty key string');
    }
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
    finalize,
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

function queueOptsForDuration(deferMs) {
  if (deferMs >= 1000 && deferMs % 1000 === 0) {
    return { intervalMs: 1000, countdownSeconds: deferMs / 1000 };
  }
  return { intervalMs: deferMs, countdownSeconds: 1 };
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

  const hasCustomTiming = options.intervalMs !== undefined || options.countdownSeconds !== undefined;
  let customIntervalMs = null;
  let customCountdownSeconds = null;

  if (hasCustomTiming) {
    customIntervalMs = options.intervalMs === undefined ? 1000 : Number(options.intervalMs);
    customCountdownSeconds = options.countdownSeconds === undefined ? 10 : Number(options.countdownSeconds);
    if (!Number.isFinite(customIntervalMs) || customIntervalMs <= 0) {
      throw new TypeError('intervalMs must be a positive number');
    }
    if (!Number.isInteger(customCountdownSeconds) || customCountdownSeconds < 1) {
      throw new TypeError('countdownSeconds must be a positive integer');
    }
  }

  const defaultDeferMs = options.deferMs === undefined
    ? (hasCustomTiming ? customIntervalMs * customCountdownSeconds : 10_000)
    : (options.deferMs === false ? 0 : Number(options.deferMs));
  if (!Number.isFinite(defaultDeferMs) || defaultDeferMs < 0) {
    throw new TypeError('deferMs must be a non-negative finite number or false');
  }

  const usedIds = new Set();
  const preparedById = new Map();
  const preparedIdsByDigest = new Map();
  const pendingById = new Map();
  const pendingOrder = [];
  const committed = [];
  const recalled = [];
  let seq = 0;
  let disposed = false;

  const nextGeneratedId = () => {
    let candidate;
    do {
      seq += 1;
      candidate = `seal-${seq}`;
    } while (usedIds.has(candidate));
    return candidate;
  };

  const cloneRecord = (record) => {
    const out = { ...record };
    delete out.recallQueue;
    return out;
  };

  const removeFromPendingOrder = (id) => {
    const idx = pendingOrder.indexOf(id);
    if (idx !== -1) pendingOrder.splice(idx, 1);
  };

  const popPreparedIdForDigest = (digest) => {
    const list = preparedIdsByDigest.get(digest);
    if (!list || list.length === 0) return null;
    while (list.length > 0) {
      const candidateId = list.shift();
      if (preparedById.has(candidateId) && !pendingById.has(candidateId)) {
        return candidateId;
      }
    }
    return null;
  };

  const removePreparedDigestRef = (digest, id) => {
    const list = preparedIdsByDigest.get(digest);
    if (!list) return;
    const idx = list.indexOf(id);
    if (idx !== -1) list.splice(idx, 1);
    if (list.length === 0) preparedIdsByDigest.delete(digest);
  };

  const snapshot = () => ({
    deferMs: defaultDeferMs,
    preparedCount: preparedById.size,
    pendingCount: pendingById.size,
    committedCount: committed.length,
    recalledCount: recalled.length,
    activeIds: [...pendingOrder],
    pending: pendingOrder.map((id) => cloneRecord(pendingById.get(id))),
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
    removeFromPendingOrder(record.id);
    const committedRecord = {
      ...cloneRecord(record),
      status: 'committed',
      committedAt: new Date().toISOString(),
    };
    committed.push(committedRecord);
    if (typeof options.onCommit === 'function') {
      try {
        Promise.resolve(options.onCommit(cloneRecord(committedRecord))).catch(() => {});
      } catch {
        // Keep commit/flush resilient to synchronous listener throws.
      }
    }
    return committedRecord;
  };

  const finalizeRecall = (record) => {
    pendingById.delete(record.id);
    removeFromPendingOrder(record.id);
    const recalledRecord = {
      ...cloneRecord(record),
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
      if (explicitId && (preparedById.has(explicitId) || pendingById.has(explicitId) || usedIds.has(explicitId))) {
        throw new TypeError(`Approval Seal id "${explicitId}" is already in use`);
      }
      const digest = await computeSha256Hex(payload);
      if (providedDigest !== null) {
        const verification = await verifyApprovalEnvelope({ payload, digest: providedDigest });
        if (!verification.verified) {
          throw new TypeError('Approval Seal envelope digest does not match payload');
        }
      }
      if (disposed) {
        throw new TypeError('Approval Seal gate has been disposed');
      }
      if (explicitId && (preparedById.has(explicitId) || pendingById.has(explicitId) || usedIds.has(explicitId))) {
        throw new TypeError(`Approval Seal id "${explicitId}" is already in use`);
      }

      const id = explicitId || nextGeneratedId();
      usedIds.add(id);

      const cleanSummary = typeof summary === 'string' ? summary.trim() : String(summary ?? '');
      const record = {
        id,
        digest,
        payload,
        summary: cleanSummary || id,
        preparedAt: new Date().toISOString(),
        status: 'prepared',
      };
      preparedById.set(id, record);
      const list = preparedIdsByDigest.get(digest);
      if (list) {
        list.push(id);
      } else {
        preparedIdsByDigest.set(digest, [id]);
      }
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

      const explicitId = input.id !== undefined && input.id !== null
        ? assertSafeId(input.id, 'confirm.id')
        : null;
      if (explicitId && pendingById.has(explicitId)) {
        throw new TypeError(`Approval Seal id "${explicitId}" is already pending`);
      }

      const effectiveDeferMs = input.deferMs === undefined
        ? defaultDeferMs
        : (input.deferMs === false ? 0 : Number(input.deferMs));
      if (!Number.isFinite(effectiveDeferMs) || effectiveDeferMs < 0) {
        throw new TypeError('deferMs must be a non-negative finite number or false');
      }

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
      if (disposed) {
        throw new TypeError('Approval Seal gate has been disposed');
      }
      if (explicitId && pendingById.has(explicitId)) {
        throw new TypeError(`Approval Seal id "${explicitId}" is already pending`);
      }

      let id = explicitId;
      let preparedEntry = null;
      if (id) {
        const candidatePrepared = preparedById.get(id);
        if (candidatePrepared && candidatePrepared.digest === verification.computedHex) {
          preparedEntry = candidatePrepared;
          removePreparedDigestRef(verification.computedHex, id);
        }
      } else {
        const preparedId = popPreparedIdForDigest(verification.computedHex);
        if (preparedId) {
          id = preparedId;
          preparedEntry = preparedById.get(preparedId) ?? null;
        } else {
          const existingPending = [...pendingById.values()].find(
            (entry) => entry.digest === verification.computedHex,
          );
          if (existingPending) {
            throw new TypeError(
              `Approval Seal digest is already pending under id "${existingPending.id}"`,
            );
          }
          id = nextGeneratedId();
        }
      }

      if (pendingById.has(id)) {
        throw new TypeError(`Approval Seal id "${id}" is already pending`);
      }
      usedIds.add(id);

      const summary = typeof input.summary === 'string' && input.summary.trim()
        ? input.summary.trim()
        : (preparedEntry?.summary ?? id);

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

      const useCustomGateTiming = input.deferMs === undefined && hasCustomTiming;
      const queueOpts = useCustomGateTiming
        ? { intervalMs: customIntervalMs, countdownSeconds: customCountdownSeconds }
        : queueOptsForDuration(effectiveDeferMs);
      const entryQueue = createRecallQueue(queueOpts);

      const pendingRecord = {
        ...baseRecord,
        status: 'pending',
        deferMs: effectiveDeferMs,
        recallQueue: entryQueue,
      };
      pendingById.set(id, pendingRecord);
      pendingOrder.unshift(id);

      entryQueue.arm({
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
      const targetId = id === undefined ? pendingOrder[0] : assertSafeId(id, 'recall id');
      if (!targetId) {
        return { ok: false, id: null, status: 'not_found' };
      }
      const record = pendingById.get(targetId);
      if (!record) {
        return { ok: false, id: targetId, status: 'not_found' };
      }
      record.recallQueue.undoLatest();
      return { ok: true, id: targetId, status: 'recalled' };
    },

    flush() {
      if (disposed) {
        return { ok: false, committedIds: [] };
      }
      const pendingEntries = pendingOrder.map((id) => pendingById.get(id)).filter(Boolean);
      const committedIds = pendingEntries.map((entry) => entry.id);
      for (const entry of pendingEntries) {
        entry.recallQueue.flushAll();
      }
      return { ok: true, committedIds };
    },

    snapshot,

    dispose() {
      if (disposed) return snapshot();
      disposed = true;
      for (const entry of pendingById.values()) {
        entry.recallQueue.cancelAll();
      }
      pendingById.clear();
      pendingOrder.length = 0;
      preparedById.clear();
      preparedIdsByDigest.clear();
      emitChange();
      return snapshot();
    },
  };
}
