// SPDX-License-Identifier: Apache-2.0
// Ordered local & cloud disconnect teardown helper.

export async function disconnectAll(ipc, opts = {}) {
  if (!ipc || typeof ipc !== 'object') {
    throw new TypeError('disconnectAll requires an IPC client');
  }
  const steps = [];
  const errors = [];

  const runStep = async (name, fn) => {
    try {
      await fn();
      steps.push({ step: name, ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      steps.push({ step: name, ok: false, error: message });
      errors.push({ step: name, error: message });
    }
  };

  if (opts.removeWorker) {
    if (!opts.accountId || !opts.scriptName) {
      throw new TypeError('disconnectAll requires accountId and scriptName when removeWorker is true');
    }
    if (typeof ipc.cfRemove === 'function') {
      await runStep('cf_remove', () => ipc.cfRemove({ accountId: opts.accountId, scriptName: opts.scriptName }));
    }
  }
  if (typeof ipc.cfDisconnect === 'function') {
    await runStep('cf_disconnect', () => ipc.cfDisconnect());
  }
  if (typeof ipc.ghDisconnect === 'function') {
    await runStep('gh_disconnect', () => ipc.ghDisconnect());
  }
  if (typeof ipc.hfDisconnect === 'function') {
    await runStep('hf_disconnect', () => ipc.hfDisconnect());
  }
  if (opts.clearSecrets !== false && typeof ipc.secretClearAll === 'function') {
    await runStep('secret_clear_all', () => ipc.secretClearAll());
  }

  return {
    ok: errors.length === 0,
    steps,
    errors,
  };
}
