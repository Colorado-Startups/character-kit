// SPDX-License-Identifier: Apache-2.0
// Canonical setup wizard skeleton backed strictly by verified result evidence.
// Defaults to the 4-step 1-login Cloudflare flow (requiresGithub: false), with
// optional GitHub Step 2 and optional Tier 0 local-first flow (deploymentTier: 'tier0_local').

import { isStrictLoopbackMcpUrl, TIER0_WIZARD_STEPS } from './tiers.mjs';

export { TIER0_WIZARD_STEPS };

export const DEPLOYMENT_TIERS = Object.freeze([
  'tier0_local',
  'tier1_cloudflare',
]);

export const WIZARD_STEPS = Object.freeze([
  'connect-ai',
  'github',
  'cloudflare',
  'pairing',
  'play',
]);

export const CORE_WIZARD_STEPS = Object.freeze([
  'connect-ai',
  'cloudflare',
  'pairing',
  'play',
]);

export const DEFAULT_APP_CONFIG = Object.freeze({
  requiresGithub: false,
});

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

export function isGithubStepEnabled(state, appConfig = {}) {
  const cfg = appConfig && typeof appConfig === 'object' ? appConfig : {};
  const required = (cfg.requiresGithub ?? state?.requiresGithub) === true;
  return required || state?.githubOptIn === true;
}

export function getActiveWizardSteps(state, appConfig = {}) {
  const cfg = appConfig && typeof appConfig === 'object' ? appConfig : {};
  const tier = cfg.deploymentTier ?? state?.deploymentTier ?? 'tier1_cloudflare';
  if (tier === 'tier0_local') {
    return TIER0_WIZARD_STEPS;
  }
  return isGithubStepEnabled(state, cfg) ? WIZARD_STEPS : CORE_WIZARD_STEPS;
}

export function createWizardState(initial = {}, appConfig = {}) {
  const src = initial && typeof initial === 'object' ? initial : {};
  const cfg = appConfig && typeof appConfig === 'object' ? appConfig : {};
  const rawTier = cfg.deploymentTier ?? src.deploymentTier ?? 'tier1_cloudflare';
  const deploymentTier = DEPLOYMENT_TIERS.includes(rawTier) ? rawTier : 'tier1_cloudflare';
  return {
    deploymentTier,
    selectedClients: Array.isArray(src.selectedClients) ? [...src.selectedClients] : [],
    demoMode: Boolean(src.demoMode),
    requiresGithub: Boolean(cfg.requiresGithub ?? src.requiresGithub ?? DEFAULT_APP_CONFIG.requiresGithub),
    githubOptIn: Boolean(src.githubOptIn ?? src.github?.optedIn ?? false),
    localMcp: {
      transport: src.localMcp?.transport === 'stdio' || src.localMcp?.transport === 'loopback'
        ? src.localMcp.transport
        : null,
      url: isNonEmptyString(src.localMcp?.url) ? src.localMcp.url.trim() : null,
      command: isNonEmptyString(src.localMcp?.command) ? src.localMcp.command.trim() : null,
      dbPath: isNonEmptyString(src.localMcp?.dbPath) ? src.localMcp.dbPath.trim() : null,
      readyAt: isNonEmptyString(src.localMcp?.readyAt) ? src.localMcp.readyAt.trim() : null,
    },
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
    case 'local-mcp':
      if (!isNonEmptyString(state.localMcp?.readyAt)) return false;
      if (state.localMcp?.transport === 'stdio') {
        return isNonEmptyString(state.localMcp?.command);
      }
      if (state.localMcp?.transport === 'loopback') {
        return isStrictLoopbackMcpUrl(state.localMcp?.url);
      }
      return false;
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

export function evaluateWizardProgress(state, appConfig = {}) {
  const activeSteps = getActiveWizardSteps(state, appConfig);
  const githubEnabled = activeSteps === WIZARD_STEPS;
  const steps = activeSteps.map((id, index) => ({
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
    totalSteps: activeSteps.length,
    complete: completedCount === activeSteps.length,
    githubEnabled,
  };
}

export function canAccessWizardStep(state, stepId, appConfig = {}) {
  const activeSteps = getActiveWizardSteps(state, appConfig);
  const idx = activeSteps.indexOf(stepId);
  if (idx === -1) return false;
  if (idx === 0) return true;
  if (stepId === 'play' && state?.demoMode === true) {
    return true;
  }
  for (let i = 0; i < idx; i += 1) {
    if (!isStepComplete(state, activeSteps[i])) {
      return false;
    }
  }
  return true;
}
