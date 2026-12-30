// SPDX-License-Identifier: Apache-2.0
// Shared Crusoe Cloud l40s-48gb.1x runtime constants, disk/cost helpers, and locked Decision 36 roster.

export const CRUSOE_L40S_SPEC = Object.freeze({
  vmType: 'l40s-48gb.1x',
  vramGb: 48,
  hourlyUsd: 1.5,
  diskMonthlyUsdPerGib: 0.08,
  osDiskGb: 128,
  locations: Object.freeze(['us-east1-a', 'us-southcentral1-a']),
  comfyBind: '127.0.0.1:8188',
  verifiedDate: '2026-12-25',
});

const VM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
const KNOWN_HOSTS_DIR_RE = /^[A-Za-z0-9._/~-]+$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Computes /workspace persistent disk size in GiB using the launcher/launch.sh formula.
 */
export function computeWorkspaceDiskGib(modelGib) {
  const safeGib = Number.isFinite(modelGib) && modelGib > 0 ? modelGib : 0;
  return Math.max(150, Math.ceil((safeGib * 1.2 + 80) / 50) * 50);
}

/**
 * Estimates GPU hourly and persistent disk monthly billing for a Crusoe l40s-48gb.1x VM.
 */
export function estimateCrusoeCosts(modelGib, state = 'running') {
  if (state !== 'running' && state !== 'stopped' && state !== 'deleted') {
    throw new TypeError(`Invalid Crusoe VM state: ${String(state)}`);
  }
  const workspaceGib = computeWorkspaceDiskGib(modelGib);
  const osDiskGb = CRUSOE_L40S_SPEC.osDiskGb;
  if (state === 'deleted') {
    return { workspaceGib: 0, osDiskGb: 0, hourlyGpuUsd: 0, monthlyDiskUsd: 0 };
  }
  const monthlyDiskUsd = Number(
    ((workspaceGib + osDiskGb) * CRUSOE_L40S_SPEC.diskMonthlyUsdPerGib).toFixed(2),
  );
  return {
    workspaceGib,
    osDiskGb,
    hourlyGpuUsd: state === 'running' ? CRUSOE_L40S_SPEC.hourlyUsd : 0,
    monthlyDiskUsd,
  };
}

/**
 * Builds the loopback-only SSH tunnel command using a per-VM known_hosts file.
 */
export function buildSshTunnelCommand(vmName, publicIp, knownHostsDir = 'launcher') {
  const cleanVm = String(vmName || '').trim();
  if (!VM_NAME_RE.test(cleanVm)) {
    throw new TypeError(`Invalid VM name: ${cleanVm}`);
  }
  const cleanIp = String(publicIp || '').trim();
  const match = IPV4_RE.exec(cleanIp);
  if (!match || match.slice(1).some((octet) => Number(octet) > 255)) {
    throw new TypeError(`Invalid IPv4 address: ${cleanIp}`);
  }
  let cleanDir = String(knownHostsDir || 'launcher').trim();
  while (cleanDir.endsWith('/')) {
    cleanDir = cleanDir.slice(0, -1);
  }
  if (!KNOWN_HOSTS_DIR_RE.test(cleanDir) || cleanDir.includes('..')) {
    throw new TypeError(`Invalid knownHostsDir: ${cleanDir}`);
  }
  return `ssh -N -L 127.0.0.1:8188:127.0.0.1:8188 -o UserKnownHostsFile=${cleanDir}/.known_hosts-${cleanVm} ubuntu@${cleanIp}`;
}

/**
 * The 5 locked Decision 36 Creative Hero Agents (verified 2026-12-25).
 */
export const CREATIVE_HERO_AGENTS = Object.freeze([
  Object.freeze({
    slug: 'magelin',
    name: 'Magelin',
    pronunciation: 'MAJ-uh-lin',
    title: 'Image Weaver',
    role: 'Open-Weight Image Generation',
    modelId: 'black-forest-labs/flux-3-image-klein-comfy',
    vramGoalGb: 24,
    estModelGib: 16,
    prop: 'prism_lens',
    miniGameId: 'prism-alchemy',
    miniGameName: 'Prism Alchemy',
    licence: Object.freeze({
      id: 'flux-kommunity-1.0',
      class: 'revenue-capped',
      version: '1.0',
      revenue_cap_usd: 5_000_000,
      commercial_model_use: true,
      commercial_outputs: true,
    }),
  }),
  Object.freeze({
    slug: 'vidionys',
    name: 'Vidionys',
    pronunciation: 'vid-ee-OH-nis',
    title: 'Motion Reveler',
    role: 'Open-Weight Launch Video',
    modelId: 'Lightricks/LTX-2.5',
    vramGoalGb: 39,
    estModelGib: 32,
    prop: 'zoetrope',
    miniGameId: 'reel-tempo',
    miniGameName: 'Reel Tempo',
    licence: Object.freeze({
      id: 'ltx-2-community',
      class: 'revenue-capped',
      version: '2.x',
      revenue_cap_usd: 10_000_000,
      ai_label_required: true,
      commercial_model_use: true,
      commercial_outputs: true,
    }),
  }),
  Object.freeze({
    slug: 'foloki',
    name: 'Foloki',
    pronunciation: 'FOH-loh-kee',
    title: 'Sound Trickster',
    role: 'Open-Weight Foley & SFX',
    modelId: 'stabilityai/stable-audio-3-medium',
    vramGoalGb: 12,
    estModelGib: 8,
    prop: 'tuning_fork',
    miniGameId: 'foley-forge',
    miniGameName: 'Foley Forge',
    licence: Object.freeze({
      id: 'stability-community',
      class: 'revenue-capped',
      version: 'Stability AI Community License',
      revenue_cap_usd: 1_000_000,
      attribution_required: true,
      commercial_model_use: true,
      commercial_outputs: true,
    }),
  }),
  Object.freeze({
    slug: 'songstrider',
    name: 'Songstrider',
    pronunciation: 'SONG-stry-der',
    title: 'Trailhead Composer',
    role: 'Open-Weight Music Composition',
    modelId: 'ACE-Step/Ace-Step1.5',
    vramGoalGb: 20,
    estModelGib: 16,
    prop: 'cittern',
    miniGameId: 'chord-trail',
    miniGameName: 'Chord Trail',
    licensePinRequired: true,
    licence: Object.freeze({
      id: 'mit',
      class: 'unrestricted',
      commercial_model_use: true,
      commercial_outputs: true,
    }),
  }),
  Object.freeze({
    slug: 'vocalrie',
    name: 'Vocalrie',
    pronunciation: 'VOH-kul-ree',
    title: 'Voice Herald',
    role: 'Open-Weight Multilingual Narration',
    modelId: 'Zyphra/ZONOS3-Mini',
    vramGoalGb: 8,
    estModelGib: 8,
    prop: 'speaking_horn',
    miniGameId: 'cadence-flight',
    miniGameName: 'Cadence Flight',
    voiceCloningOptIn: true,
    licence: Object.freeze({
      id: 'apache-2.0',
      class: 'unrestricted',
      commercial_model_use: true,
      commercial_outputs: true,
    }),
  }),
]);
