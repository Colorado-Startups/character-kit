// SPDX-License-Identifier: Apache-2.0
// Multi-character coworking roster, status badges, and cross-character handoff queue.

import { isBlockedPrcHost } from '../../registry/index.mjs';

export const ROSTER_STATUSES = Object.freeze([
  'sample',
  'idle',
  'drafting',
  'needs_approval',
  'live',
]);

const STATUS_SET = new Set(ROSTER_STATUSES);

function requireSlug(value, label = 'slug') {
  const clean = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(clean)) {
    throw new TypeError(`Invalid ${label}: ${value}`);
  }
  return clean;
}

const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

function isPrivateOrLoopbackHost(hostname) {
  const norm = hostname.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!norm) return true;
  if (
    norm === 'localhost'
    || norm.endsWith('.localhost')
    || norm.endsWith('.local')
    || norm.endsWith('.internal')
    || norm.endsWith('.home.arpa')
  ) {
    return true;
  }
  const v4 = norm.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [, a, b] = v4.map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
  }
  if (norm.includes(':')) {
    if (
      norm === '::'
      || norm === '::1'
      || norm.startsWith('fc')
      || norm.startsWith('fd')
      || norm.startsWith('fe80')
      || norm.startsWith('::ffff:')
    ) {
      return true;
    }
  }
  return false;
}

function validateSafeWorkerUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError('workerUrl must be a non-empty https:// URL');
  }
  const clean = rawUrl.trim();
  for (let i = 0; i < clean.length; i += 1) {
    const c = clean.charCodeAt(i);
    if (c <= 32 || (c >= 0x7f && c <= 0x9f) || UNSAFE_URL_CHARS.has(clean[i])) {
      throw new TypeError('workerUrl contains unsafe or control characters');
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new TypeError(`Invalid workerUrl: ${clean}`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    throw new TypeError('workerUrl must use https:// without embedded credentials');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new TypeError(`workerUrl cannot target local or private host: ${parsed.hostname}`);
  }
  if (isBlockedPrcHost(parsed.hostname)) {
    throw new TypeError(`workerUrl cannot target blocked PRC host: ${parsed.hostname}`);
  }
  return parsed.toString();
}

/**
 * Creates an in-memory coworking roster and handoff manager across N character teammates.
 */
export function createRosterState(characters, initial = {}) {
  if (!Array.isArray(characters) || characters.length === 0) {
    throw new TypeError('createRosterState requires a non-empty array of characters');
  }

  const bySlug = new Map();
  const order = [];
  const unlocked = new Set(Array.isArray(initial.unlockedSlugs) ? initial.unlockedSlugs.map((s) => requireSlug(s)) : []);
  const statuses = initial.statuses && typeof initial.statuses === 'object' ? initial.statuses : {};
  const workerUrls = initial.workerUrls && typeof initial.workerUrls === 'object' ? initial.workerUrls : {};
  const handoffs = [];

  for (const item of characters) {
    if (!item || typeof item !== 'object') {
      throw new TypeError('Each character entry must be an object');
    }
    const slug = requireSlug(item.slug, 'character.slug');
    if (bySlug.has(slug)) {
      throw new TypeError(`Duplicate character slug in roster: ${slug}`);
    }
    const isUnlocked = Boolean(initial.allUnlocked) || unlocked.has(slug);
    const rawStatus = statuses[slug];
    const status = isUnlocked
      ? (STATUS_SET.has(rawStatus) && rawStatus !== 'sample' ? rawStatus : 'idle')
      : 'sample';
    const rawWorkerUrl = workerUrls[slug];
    const workerUrl = rawWorkerUrl !== undefined && rawWorkerUrl !== null && String(rawWorkerUrl).trim() !== ''
      ? validateSafeWorkerUrl(rawWorkerUrl)
      : null;

    bySlug.set(slug, {
      slug,
      name: String(item.name || slug),
      role: String(item.role || 'AI Teammate'),
      unlocked: isUnlocked,
      status,
      workerUrl,
      handoffTargets: Array.isArray(item.handoffTargets) ? item.handoffTargets.map((t) => requireSlug(t, 'handoffTarget')) : [],
      lastNote: null,
    });
    order.push(slug);
  }

  let selectedSlug = order[0];
  if (typeof initial.selectedSlug === 'string') {
    const candidate = requireSlug(initial.selectedSlug, 'selectedSlug');
    if (bySlug.has(candidate)) {
      selectedSlug = candidate;
    }
  }

  return {
    select(slug) {
      const clean = requireSlug(slug);
      if (!bySlug.has(clean)) {
        throw new TypeError(`Unknown character slug: ${clean}`);
      }
      selectedSlug = clean;
      return { ...bySlug.get(clean) };
    },
    setUnlocked(unlockedSlugs, allUnlocked = false) {
      const next = new Set(Array.isArray(unlockedSlugs) ? unlockedSlugs.map((s) => requireSlug(s)) : []);
      for (const slug of order) {
        const entry = bySlug.get(slug);
        entry.unlocked = Boolean(allUnlocked) || next.has(slug);
        if (!entry.unlocked) {
          entry.status = 'sample';
        } else if (entry.status === 'sample') {
          entry.status = entry.workerUrl ? 'live' : 'idle';
        }
      }
    },
    setStatus(slug, status, note = null) {
      const clean = requireSlug(slug);
      const entry = bySlug.get(clean);
      if (!entry) {
        throw new TypeError(`Unknown character slug: ${clean}`);
      }
      if (!STATUS_SET.has(status)) {
        throw new TypeError(`Invalid roster status: ${status}`);
      }
      if (!entry.unlocked && status !== 'sample') {
        throw new Error(`Character ${clean} is locked in Sample Mode`);
      }
      entry.status = status;
      if (note !== undefined && note !== null) {
        entry.lastNote = String(note);
      }
      return { ...entry };
    },
    setWorkerUrl(slug, workerUrl) {
      const clean = requireSlug(slug);
      const entry = bySlug.get(clean);
      if (!entry) {
        throw new TypeError(`Unknown character slug: ${clean}`);
      }
      const cleanUrl = validateSafeWorkerUrl(workerUrl);
      entry.workerUrl = cleanUrl;
      if (entry.unlocked && entry.status === 'idle') {
        entry.status = 'live';
      }
      return { ...entry };
    },
    enqueueHandoff({ from, to, summary, payload = null, createdAt = new Date().toISOString() }) {
      const fromSlug = requireSlug(from, 'handoff.from');
      const toSlug = requireSlug(to, 'handoff.to');
      if (!bySlug.has(fromSlug) || !bySlug.has(toSlug)) {
        throw new TypeError('Handoff endpoints must exist in the roster');
      }
      if (fromSlug === toSlug) {
        throw new TypeError('Handoff source and target must be different characters');
      }
      const cleanSummary = String(summary || '').trim();
      if (!cleanSummary) {
        throw new TypeError('Handoff summary must be non-empty');
      }
      const item = {
        id: `handoff-${handoffs.length + 1}`,
        from: fromSlug,
        to: toSlug,
        summary: cleanSummary,
        payload,
        status: 'pending',
        createdAt: String(createdAt),
      };
      handoffs.push(item);
      return { ...item };
    },
    completeHandoff(id) {
      const target = handoffs.find((h) => h.id === id);
      if (!target) {
        throw new TypeError(`Unknown handoff id: ${id}`);
      }
      target.status = 'completed';
      return { ...target };
    },
    snapshot() {
      const list = order.map((slug) => ({ ...bySlug.get(slug) }));
      return {
        selectedSlug,
        selected: { ...bySlug.get(selectedSlug) },
        unlockedCount: list.filter((c) => c.unlocked).length,
        totalCount: list.length,
        characters: list,
        handoffs: handoffs.map((h) => ({ ...h })),
      };
    },
  };
}
