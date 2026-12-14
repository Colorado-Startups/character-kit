// SPDX-License-Identifier: Apache-2.0
// Approval SHA-256 digest verification and concurrent recall undo queue (Web Standards).

const HEX_64_RE = /^[0-9a-f]{64}$/;

export async function computeSha256Hex(payload) {
  const bytes = new TextEncoder().encode(String(payload ?? ''));
  const buffer = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function verifyApprovalEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new TypeError('verifyApprovalEnvelope requires an envelope object');
  }
  const expectedHex = String(envelope.digest ?? envelope.digest_sha256 ?? '').trim().toLowerCase();
  const computedHex = await computeSha256Hex(String(envelope.payload ?? ''));
  const formatOk = HEX_64_RE.test(expectedHex) && HEX_64_RE.test(computedHex);
  let diff = formatOk ? 0 : 1;
  const minLen = Math.min(expectedHex.length, computedHex.length);
  for (let i = 0; i < minLen; i += 1) {
    diff |= expectedHex.charCodeAt(i) ^ computedHex.charCodeAt(i);
  }
  return {
    computedHex,
    expectedHex,
    verified: diff === 0,
  };
}

export function createRecallQueue(opts = {}) {
  const intervalMs = opts.intervalMs ?? 1000;
  const countdownSeconds = opts.countdownSeconds ?? 10;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError('intervalMs must be a positive number');
  }
  if (!Number.isInteger(countdownSeconds) || countdownSeconds < 1) {
    throw new TypeError('countdownSeconds must be a positive integer');
  }

  let entries = [];

  const stopTimer = (entry) => {
    if (entry.timer !== null) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
  };

  return {
    arm(item) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) {
        throw new TypeError('arm requires an object with non-empty string id');
      }
      // Replace any active entry sharing the same ID so timers never leak.
      entries = entries.filter((existing) => {
        if (existing.id === item.id) {
          stopTimer(existing);
          return false;
        }
        return true;
      });
      const entry = {
        id: item.id,
        label: String(item.label || item.id),
        left: countdownSeconds,
        originMode: item.originMode === 'live' ? 'live' : 'sample',
        originWorkerUrl: String(item.originWorkerUrl || ''),
        onUndo: typeof item.onUndo === 'function' ? item.onUndo : () => {},
        onCommit: typeof item.onCommit === 'function' ? item.onCommit : () => {},
        onChange: typeof item.onChange === 'function' ? item.onChange : () => {},
        timer: null,
      };
      entries.unshift(entry);
      entry.timer = setInterval(() => {
        entry.left -= 1;
        if (entry.left <= 0) {
          stopTimer(entry);
          entries = entries.filter((e) => e.id !== entry.id);
          entry.onCommit();
        }
        entry.onChange();
      }, intervalMs);
      entry.onChange();
    },
    undoLatest() {
      const target = entries.shift();
      if (!target) return false;
      stopTimer(target);
      target.onUndo();
      target.onChange();
      return true;
    },
    cancelAll() {
      for (const entry of entries) {
        stopTimer(entry);
      }
      entries = [];
    },
    cancelWhere(predicate) {
      const kept = [];
      const cancelledIds = [];
      for (const entry of entries) {
        if (predicate(entry)) {
          stopTimer(entry);
          cancelledIds.push(entry.id);
        } else {
          kept.push(entry);
        }
      }
      entries = kept;
      return cancelledIds;
    },
    flushAll() {
      const pending = [...entries];
      entries = [];
      for (const entry of pending) {
        stopTimer(entry);
      }
      for (const entry of pending) {
        entry.onCommit();
        entry.onChange();
      }
    },
    current() {
      const top = entries[0];
      if (!top) return null;
      return {
        id: top.id,
        label: top.label,
        left: top.left,
        undo: () => {
          const idx = entries.indexOf(top);
          if (idx === -1) return false;
          entries.splice(idx, 1);
          stopTimer(top);
          top.onUndo();
          top.onChange();
          return true;
        },
      };
    },
    activeIds() {
      return entries.map((e) => e.id);
    },
    count() {
      return entries.length;
    },
  };
}

export function reconcileHydratedQueue(existing, incoming, activeRecallIds) {
  const activeSet = activeRecallIds instanceof Set ? activeRecallIds : new Set(activeRecallIds || []);
  const kept = Array.isArray(existing) ? existing.filter((item) => item && activeSet.has(item.id)) : [];
  const seen = new Set(kept.map((item) => item.id));
  const merged = [...kept];
  if (Array.isArray(incoming)) {
    for (const item of incoming) {
      if (item && typeof item.id === 'string' && !seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
  }
  return merged;
}
