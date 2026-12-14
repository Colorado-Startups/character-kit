// SPDX-License-Identifier: Apache-2.0
// Canonical 5-step first-run skeleton backed strictly by verified result evidence.

export const WIZARD_STEPS = Object.freeze([
  'connect-ai',
  'github',
  'cloudflare',
  'pairing',
  'play',
]);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasValidRepoSlug(value) {
  if (!isNonEmptyString(value)) return false;
  const parts = value.trim().split('/');
  return parts.length === 2 && Boolean(parts[0]) && Boolean(parts[1]) && !/\s/.test(value);
}

function hasValidHttpsUrl(value) {
  if (!isNonEmptyString(value)) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function createWizardState(initial = {}) {
  const src = initial && typeof initial === 'object' ? initial : {};
  return {
    selectedClients: Array.isArray(src.selectedClients) ? [...src.selectedClients] : [],
    demoMode: Boolean(src.demoMode),
    github: {
      repoFullName: isNonEmptyString(src.github?.repoFullName) ? src.github.repoFullName.trim() : null,
      seededAt: isNonEmptyString(src.github?.seededAt) ? src.github.seededAt.trim() : null,
    },
    cloudflare: {
      accountId: isNonEmptyString(src.cloudflare?.accountId) ? src.cloudflare.accountId.trim() : null,
      workerUrl: isNonEmptyString(src.cloudflare?.workerUrl) ? src.cloudflare.workerUrl.trim() : null,
      healthCheckedAt: isNonEmptyString(src.cloudflare?.healthCheckedAt) ? src.cloudflare.healthCheckedAt.trim() : null,
    },
    pairing: {
      verifiedClients: Array.isArray(src.pairing?.verifiedClients) ? [...src.pairing.verifiedClients] : [],
      verifiedAt: isNonEmptyString(src.pairing?.verifiedAt) ? src.pairing.verifiedAt.trim() : null,
    },
    play: {
      completedQuestIds: Array.isArray(src.play?.completedQuestIds) ? [...src.play.completedQuestIds] : [],
      lastResultAt: isNonEmptyString(src.play?.lastResultAt) ? src.play.lastResultAt.trim() : null,
    },
  };
}

export function isStepComplete(state, stepId) {
  if (!state || typeof state !== 'object') return false;
  switch (stepId) {
    case 'connect-ai':
      return Array.isArray(state.selectedClients)
        && state.selectedClients.some((id) => isNonEmptyString(id));
    case 'github':
      return hasValidRepoSlug(state.github?.repoFullName) && isNonEmptyString(state.github?.seededAt);
    case 'cloudflare':
      return isNonEmptyString(state.cloudflare?.accountId)
        && hasValidHttpsUrl(state.cloudflare?.workerUrl)
        && isNonEmptyString(state.cloudflare?.healthCheckedAt);
    case 'pairing':
      return Array.isArray(state.pairing?.verifiedClients)
        && state.pairing.verifiedClients.some((id) => isNonEmptyString(id))
        && isNonEmptyString(state.pairing?.verifiedAt);
    case 'play':
      return Array.isArray(state.play?.completedQuestIds)
        && state.play.completedQuestIds.some((id) => isNonEmptyString(id))
        && isNonEmptyString(state.play?.lastResultAt);
    default:
      return false;
  }
}

export function evaluateWizardProgress(state) {
  const steps = WIZARD_STEPS.map((id, index) => ({
    id,
    stepNumber: index + 1,
    completed: isStepComplete(state, id),
  }));
  const firstIncomplete = steps.find((s) => !s.completed);
  const completedCount = steps.filter((s) => s.completed).length;
  return {
    steps,
    currentStep: firstIncomplete ? firstIncomplete.id : 'play',
    completedCount,
    totalSteps: WIZARD_STEPS.length,
    complete: completedCount === WIZARD_STEPS.length,
  };
}

export function canAccessWizardStep(state, stepId) {
  const idx = WIZARD_STEPS.indexOf(stepId);
  if (idx === -1) return false;
  if (idx === 0) return true;
  if (stepId === 'play' && state?.demoMode === true) {
    return true;
  }
  for (let i = 0; i < idx; i += 1) {
    if (!isStepComplete(state, WIZARD_STEPS[i])) {
      return false;
    }
  }
  return true;
}
