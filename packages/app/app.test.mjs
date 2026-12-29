// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClientCards,
  canAccessWizardStep,
  COMMAND_NAMES,
  computeSha256Hex,
  CORE_WIZARD_STEPS,
  createCharacterKitIpc,
  createQuestEngine,
  createRecallQueue,
  createRosterState,
  createStatePersistence,
  createWizardState,
  DEFAULT_APP_CONFIG,
  disconnectAll,
  evaluateWizardProgress,
  getActiveWizardSteps,
  isGithubStepEnabled,
  isStepComplete,
  levelFromXp,
  PLUGIN_PREFIX,
  reconcileHydratedQueue,
  ROSTER_STATUSES,
  sanitizePlainData,
  verifyApprovalEnvelope,
  WIZARD_STEPS,
} from './index.mjs';

test('createCharacterKitIpc maps all 44 plugin commands with exact camelCase arguments', async () => {
  const calls = [];
  const ipc = createCharacterKitIpc({
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      return cmd.endsWith('secret_has') ? true : { ok: true };
    },
  });

  assert.equal(COMMAND_NAMES.length, 44);
  assert.equal(PLUGIN_PREFIX, 'plugin:character-kit|');

  await ipc.secretHas('cf_token');
  await ipc.secretSet('demo_key', 'demo_val');
  await ipc.secretDelete('demo_key');
  await ipc.secretClearAll();
  await ipc.secretGet('demo_key');
  await ipc.approveReady();
  await ipc.approveAnswer(true, 'a'.repeat(64));
  await ipc.cfConnect();
  await ipc.cfDisconnect();
  await ipc.cfAccounts();
  await ipc.cfDeploy({ scriptName: 'demo' });
  await ipc.cfDeployRoom({
    web: { scriptName: 'room-web', bundleKey: 'web' },
    mcp: { scriptName: 'room-mcp', bundleKey: 'mcp' },
  });
  await ipc.cfSetSecrets({ accountId: 'acct1', scriptName: 'demo', secretKeys: ['K1'] });
  await ipc.cfRemove({ accountId: 'acct1', scriptName: 'demo' });
  await ipc.ghDeviceStart();
  await ipc.ghDevicePoll();
  await ipc.ghDisconnect();
  await ipc.ghOrgs();
  await ipc.ghCreateRepo({ name: 'demo', description: 'Demo' });
  await ipc.hfConnect();
  await ipc.hfDisconnect();
  await ipc.hfWhoami();
  await ipc.hfCheckGatedModels(['org/model']);
  await ipc.hfCreateSpace({ name: 'demo-space', private: true });
  await ipc.hfUploadSpace({
    repoId: 'alice/demo-space',
    commitMessage: 'Initial commit',
    files: [{ path: 'app.py', content: 'print(1)' }],
    dryRun: true,
  });
  await ipc.oauthLoopbackStart('custom');
  await ipc.oauthLoopbackWait('custom');
  await ipc.httpRequest({ method: 'GET', url: 'https://api.example.com', headers: { accept: 'application/json' } });
  await ipc.httpRequest({ method: 'POST', url: 'https://api.example.com', headers: [['content-type', 'application/json']] });
  await ipc.fetchPublicHttps('https://example.com', 1024);
  await ipc.saveDownload('pack.zip', new Uint8Array([80, 75, 5, 6]));
  await ipc.stateLoad();
  await ipc.stateSave('{"ok":true}');
  await ipc.iapCatalog();
  await ipc.iapEntitlements();
  await ipc.iapPurchase('org.example.sample.legallas');
  await ipc.iapRestore();
  await ipc.characterDeskChat({
    provider: 'ollama_local',
    model: 'llama3.2',
    messages: [{ role: 'user', content: 'Hello' }],
  });
  await ipc.pqAuthStartLogin();
  await ipc.pqAuthSessionStatus();
  await ipc.pqAuthLogout();
  await ipc.pqAuthFetchAuthenticated({ url: 'https://api.example.org/me', method: 'GET' });
  await ipc.pqPasskeyAvailable();
  await ipc.pqPasskeyRegister({
    challenge: 'Y2hhbGxlbmdl',
    rp: { id: 'auth.example.org', name: 'Example App' },
    user: { id: 'dXNlcg', name: 'member@example.org', displayName: 'Member' },
    pubKeyCredParams: [{ type: 'public-key', alg: -49 }, { type: 'public-key', alg: -7 }],
    timeout: 60000,
    attestation: 'none',
    authenticatorSelection: { residentKey: 'preferred', requireResidentKey: false, userVerification: 'preferred' },
  });
  await ipc.pqPasskeyAuthenticate({
    challenge: 'Y2hhbGxlbmdl',
    rpId: 'auth.example.org',
    timeout: 60000,
    userVerification: 'preferred',
  });

  assert.equal(calls.length, 45);
  assert.equal(calls[6].cmd, 'plugin:character-kit|approve_answer');
  assert.deepEqual(calls[6].args, { approved: true, digest: 'a'.repeat(64) });
  assert.equal(calls[11].cmd, 'plugin:character-kit|cf_deploy_room');
  assert.deepEqual(calls[11].args, {
    req: {
      web: { scriptName: 'room-web', bundleKey: 'web' },
      mcp: { scriptName: 'room-mcp', bundleKey: 'mcp' },
    },
  });
  assert.deepEqual(calls[12].args, { accountId: 'acct1', scriptName: 'demo', secretKeys: ['K1'] });
  assert.equal(calls[19].cmd, 'plugin:character-kit|hf_connect');
  assert.equal(calls[20].cmd, 'plugin:character-kit|hf_disconnect');
  assert.equal(calls[21].cmd, 'plugin:character-kit|hf_whoami');
  assert.deepEqual(calls[22].args, { modelIds: ['org/model'] });
  assert.deepEqual(calls[23].args, { req: { name: 'demo-space', private: true } });
  assert.equal(calls[24].cmd, 'plugin:character-kit|hf_upload_space');
  assert.deepEqual(calls[27].args, { req: { method: 'GET', url: 'https://api.example.com', headers: [['accept', 'application/json']] } });
  assert.deepEqual(calls[28].args, { req: { method: 'POST', url: 'https://api.example.com', headers: [['content-type', 'application/json']] } });
  assert.deepEqual(calls[30].args, { name: 'pack.zip', bytes: [80, 75, 5, 6] });
  assert.equal(calls[37].cmd, 'plugin:character-kit|character_desk_chat');
  assert.equal(calls[38].cmd, 'plugin:character-kit|pq_auth_start_login');
  assert.equal(calls[39].cmd, 'plugin:character-kit|pq_auth_session_status');
  assert.equal(calls[40].cmd, 'plugin:character-kit|pq_auth_logout');
  assert.deepEqual(calls[41].args, { request: { url: 'https://api.example.org/me', method: 'GET' } });
  assert.equal(calls[42].cmd, 'plugin:character-kit|pq_passkey_available');
  assert.equal(calls[43].cmd, 'plugin:character-kit|pq_passkey_register');
  assert.equal(calls[44].cmd, 'plugin:character-kit|pq_passkey_authenticate');
  await assert.rejects(() => ipc.call('not_a_command'), TypeError);
});

test('wizard defaults to 1-login Cloudflare flow (requiresGithub: false) and supports optional GitHub', () => {
  assert.deepEqual(WIZARD_STEPS, ['connect-ai', 'github', 'cloudflare', 'pairing', 'play']);
  assert.deepEqual(CORE_WIZARD_STEPS, ['connect-ai', 'cloudflare', 'pairing', 'play']);
  assert.equal(DEFAULT_APP_CONFIG.requiresGithub, false);

  // Default 4-step Cloudflare-only flow: no GitHub prompt required.
  const cfOnly = createWizardState({ selectedClients: ['claude'], demoMode: true });
  assert.equal(cfOnly.requiresGithub, false);
  assert.equal(cfOnly.githubOptIn, false);
  assert.equal(isGithubStepEnabled(cfOnly), false);
  assert.deepEqual(getActiveWizardSteps(cfOnly), CORE_WIZARD_STEPS);

  const cfOnlyProgress = evaluateWizardProgress(cfOnly);
  assert.equal(cfOnlyProgress.totalSteps, 4);
  assert.equal(cfOnlyProgress.githubEnabled, false);
  assert.equal(cfOnlyProgress.currentStep, 'cloudflare');
  assert.deepEqual(cfOnlyProgress.steps.map((s) => s.stepNumber), [1, 2, 3, 4]);
  assert.equal(canAccessWizardStep(cfOnly, 'github'), false);
  assert.equal(canAccessWizardStep(cfOnly, 'cloudflare'), true);
  assert.equal(canAccessWizardStep(cfOnly, 'pairing'), false);
  assert.equal(canAccessWizardStep(cfOnly, 'play'), true);

  const cfOnlyHttp = createWizardState({
    selectedClients: ['claude'],
    cloudflare: { accountId: 'acc', workerUrl: 'http://insecure.workers.dev', healthCheckedAt: '2026-12-14T00:00:00Z' },
  });
  assert.equal(evaluateWizardProgress(cfOnlyHttp).currentStep, 'cloudflare');

  const cfOnlyComplete = createWizardState({
    selectedClients: ['claude'],
    cloudflare: { accountId: 'acc', workerUrl: 'https://demo.workers.dev', healthCheckedAt: '2026-12-14T00:00:00Z' },
    pairing: { verifiedClients: ['claude'], verifiedAt: '2026-12-14T00:05:00Z' },
    play: { completedQuestIds: ['q1'], lastResultAt: '2026-12-14T00:06:00Z' },
  });
  const cfDone = evaluateWizardProgress(cfOnlyComplete);
  assert.equal(cfDone.complete, true);
  assert.equal(cfDone.completedCount, 4);
  assert.equal(cfDone.totalSteps, 4);
  assert.equal(isStepComplete(cfOnlyComplete, 'github'), false);

  // Buyer opt-in enables Step 2 GitHub even when app requiresGithub is false.
  const optedIn = createWizardState({ selectedClients: ['claude'], githubOptIn: true, demoMode: true });
  assert.equal(isGithubStepEnabled(optedIn), true);
  assert.deepEqual(getActiveWizardSteps(optedIn), WIZARD_STEPS);
  assert.equal(evaluateWizardProgress(optedIn).currentStep, 'github');
  assert.equal(evaluateWizardProgress(optedIn).totalSteps, 5);
  assert.equal(canAccessWizardStep(optedIn, 'github'), true);
  assert.equal(canAccessWizardStep(optedIn, 'cloudflare'), false);
  assert.equal(canAccessWizardStep(optedIn, 'play'), true);

  // App-level requiresGithub: true activates 5-step flow and requires seeded repo before Cloudflare.
  const ghRequired = createWizardState({ selectedClients: ['claude'], demoMode: true }, { requiresGithub: true });
  assert.equal(ghRequired.requiresGithub, true);
  assert.equal(evaluateWizardProgress(ghRequired).currentStep, 'github');
  assert.equal(canAccessWizardStep(ghRequired, 'cloudflare'), false);
  assert.equal(canAccessWizardStep(ghRequired, 'play'), true);

  // appConfig override takes precedence over persisted state.requiresGithub.
  assert.equal(evaluateWizardProgress(cfOnly, { requiresGithub: true }).currentStep, 'github');
  assert.equal(canAccessWizardStep(cfOnly, 'cloudflare', { requiresGithub: true }), false);
  assert.equal(evaluateWizardProgress(ghRequired, { requiresGithub: false }).currentStep, 'cloudflare');
  assert.equal(canAccessWizardStep(ghRequired, 'cloudflare', { requiresGithub: false }), true);

  const complete5 = createWizardState(
    {
      selectedClients: ['claude'],
      github: { repoFullName: 'owner/repo', seededAt: '2026-12-14T00:00:00Z' },
      cloudflare: { accountId: 'acc', workerUrl: 'https://demo.workers.dev', healthCheckedAt: '2026-12-14T00:00:00Z' },
      pairing: { verifiedClients: ['claude'], verifiedAt: '2026-12-14T00:05:00Z' },
      play: { completedQuestIds: ['q1'], lastResultAt: '2026-12-14T00:06:00Z' },
    },
    { requiresGithub: true },
  );
  const progress5 = evaluateWizardProgress(complete5);
  assert.equal(progress5.complete, true);
  assert.equal(progress5.completedCount, 5);
  assert.equal(progress5.totalSteps, 5);
  assert.equal(progress5.githubEnabled, true);
});

test('approve envelope SHA-256 verification and concurrent recall queue operate safely', async () => {
  const payload = 'Deploy Worker: demo';
  const digest = await computeSha256Hex(payload);
  assert.equal(digest.length, 64);
  assert.equal((await verifyApprovalEnvelope({ payload, digest })).verified, true);
  assert.equal((await verifyApprovalEnvelope({ payload, digest_sha256: digest })).verified, true);
  assert.equal((await verifyApprovalEnvelope({ payload: `${payload}!`, digest })).verified, false);

  const commits = [];
  const undos = [];
  const queue = createRecallQueue({ intervalMs: 5000, countdownSeconds: 10 });
  queue.arm({ id: 'op-1', label: 'First', onCommit: () => commits.push('op-1'), onUndo: () => undos.push('op-1') });
  queue.arm({ id: 'op-2', label: 'Second', onCommit: () => commits.push('op-2'), onUndo: () => undos.push('op-2') });
  queue.arm({ id: 'op-1', label: 'First replaced', onCommit: () => commits.push('op-1b'), onUndo: () => undos.push('op-1b') });
  assert.equal(queue.count(), 2);
  assert.equal(queue.current()?.id, 'op-1');
  assert.equal(queue.undoLatest(), true);
  assert.deepEqual(undos, ['op-1b']);
  queue.flushAll();
  assert.deepEqual(commits, ['op-2']);
  assert.deepEqual(reconcileHydratedQueue([{ id: 'op-2' }, { id: 'stale' }], [{ id: 'fresh' }], ['op-2']), [
    { id: 'op-2' },
    { id: 'fresh' },
  ]);
  queue.cancelAll();
});

test('quests, persistence, AI client cards, and disconnectAll behave deterministically', async () => {
  const engine = createQuestEngine([{ id: 'q1', xp: 150 }, { id: 'q2', xp: 50 }]);
  assert.throws(() => engine.completeQuest('q1', ''), TypeError);
  const res = engine.completeQuest('q1', 'verified:200', '2026-12-14T00:00:00Z');
  assert.equal(res.xp, 150);
  assert.equal(res.level, levelFromXp(150));
  engine.setDemoMode(true);
  engine.setMuted(true);
  assert.equal(engine.snapshot().muted, true);

  let savedJson = JSON.stringify({
    schemaVersion: 1,
    __proto__: { polluted: true },
    count: 2,
  });
  const persist = createStatePersistence(
    {
      stateLoad: async () => savedJson,
      stateSave: async (json) => {
        savedJson = json;
      },
    },
    { schemaVersion: 2, defaults: { count: 0 }, migrate: (old) => ({ count: Number(old.count || 0) + 1 }) },
  );
  const loaded = await persist.load();
  assert.equal(loaded.schemaVersion, 2);
  assert.equal(loaded.count, 3);
  assert.equal(Object.hasOwn(sanitizePlainData(JSON.parse('{"__proto__":{"x":1}}')), '__proto__'), false);
  const scrubbed = sanitizePlainData({
    githubWebhookConfigured: true,
    device_code: 'secret_dc',
    nested: { apiToken: 'tok_123', access_token: 'tok_456', label: 'ok' },
  });
  assert.equal(scrubbed.githubWebhookConfigured, true);
  assert.equal('device_code' in scrubbed, false);
  assert.equal('apiToken' in scrubbed.nested, false);
  assert.equal('access_token' in scrubbed.nested, false);
  assert.equal(scrubbed.nested.label, 'ok');

  const appConfig = { slug: 'guildalf', name: 'Guildalf', mcpUrl: 'https://guildalf.workers.dev/mcp' };
  const storeCards = buildClientCards({ clientIds: ['claude', 'zed'], appConfig, distribution: 'store' });
  assert.equal(storeCards.every((c) => c.canWriteConfigFile === false && c.canSavePanel === true), true);
  const linuxCards = buildClientCards({ clientIds: ['claude', 'm365-copilot'], appConfig, distribution: 'linux' });
  assert.equal(linuxCards[0].canWriteConfigFile, true);
  assert.equal(linuxCards[1].canWriteConfigFile, false);

  const removed = [];
  const dc = await disconnectAll(
    {
      cfRemove: async (p) => removed.push(p),
      cfDisconnect: async () => removed.push('cf'),
      ghDisconnect: async () => removed.push('gh'),
      hfDisconnect: async () => removed.push('hf'),
      secretClearAll: async () => removed.push('secrets'),
    },
    { removeWorker: true, accountId: 'acc', scriptName: 'guildalf-mcp' },
  );
  assert.equal(dc.ok, true);
  assert.equal(removed.length, 5);
  await assert.rejects(() => disconnectAll({ cfRemove: async () => {} }, { removeWorker: true }), TypeError);
});

test('createRosterState validates workerUrls, preserves lastNote on undefined, and handles handoffs', () => {
  assert.deepEqual(ROSTER_STATUSES, ['sample', 'idle', 'drafting', 'needs_approval', 'live']);
  assert.throws(() => createRosterState(
    [{ slug: 'legallas', name: 'Legallas' }],
    { workerUrls: { legallas: 'https://deepseek.com/mcp' } },
  ), TypeError);

  const roster = createRosterState(
    [
      { slug: 'legallas', name: 'Legallas', role: 'Legal', handoffTargets: ['assistwen'] },
      { slug: 'assistwen', name: 'Assistwen', role: 'Executive', handoffTargets: ['linken'] },
    ],
    { unlockedSlugs: ['legallas'] },
  );
  assert.equal(roster.snapshot().unlockedCount, 1);
  assert.throws(() => roster.setStatus('assistwen', 'live'), /Sample Mode/);
  assert.throws(() => roster.setWorkerUrl('legallas', 'https://user:pass@example.workers.dev/mcp'), TypeError);
  assert.throws(() => roster.setWorkerUrl('legallas', 'https://deepseek.com/mcp'), TypeError);
  for (const unsafeUrl of [
    'https://localhost/mcp',
    'https://127.0.0.1/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/mcp',
    'https://internal.service.local/mcp',
    'https://example.workers.dev/mcp?q="bad"',
  ]) {
    assert.throws(() => roster.setWorkerUrl('legallas', unsafeUrl), TypeError);
  }

  roster.setWorkerUrl('legallas', 'https://legallas.example.workers.dev/mcp');
  roster.setStatus('legallas', 'needs_approval', 'NDA review waiting');
  roster.setStatus('legallas', 'drafting', undefined);
  assert.equal(roster.select('legallas').lastNote, 'NDA review waiting');

  const handoff = roster.enqueueHandoff({
    from: 'legallas',
    to: 'assistwen',
    summary: 'Send signed summary email',
    createdAt: '2026-12-17T00:00:00Z',
  });
  assert.equal(handoff.status, 'pending');
  roster.setUnlocked(['legallas', 'assistwen']);
  assert.equal(roster.snapshot().unlockedCount, 2);
  assert.equal(roster.completeHandoff(handoff.id).status, 'completed');
  assert.throws(() => roster.enqueueHandoff({ from: 'legallas', to: 'legallas', summary: 'self' }), TypeError);
});
