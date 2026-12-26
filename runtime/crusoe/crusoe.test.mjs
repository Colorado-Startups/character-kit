// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideLicence, loadLicenceClasses } from '../../policy/index.mjs';
import {
  buildSshTunnelCommand,
  computeWorkspaceDiskGib,
  CREATIVE_HERO_AGENTS,
  CRUSOE_L40S_SPEC,
  estimateCrusoeCosts,
} from './index.mjs';

const CRUSOE_DIR = dirname(fileURLToPath(import.meta.url));

test('Crusoe l40s-48gb.1x disk sizing, cost estimation, and SSH tunnel command', () => {
  assert.equal(CRUSOE_L40S_SPEC.vmType, 'l40s-48gb.1x');
  assert.equal(CRUSOE_L40S_SPEC.vramGb, 48);
  assert.equal(CRUSOE_L40S_SPEC.hourlyUsd, 1.5);
  assert.equal(computeWorkspaceDiskGib(0), 150);
  assert.equal(computeWorkspaceDiskGib(80), 200);

  const running = estimateCrusoeCosts(80, 'running');
  assert.deepEqual(running, {
    workspaceGib: 200,
    osDiskGb: 128,
    hourlyGpuUsd: 1.5,
    monthlyDiskUsd: 26.24,
  });
  assert.deepEqual(estimateCrusoeCosts(80, 'stopped'), {
    workspaceGib: 200,
    osDiskGb: 128,
    hourlyGpuUsd: 0,
    monthlyDiskUsd: 26.24,
  });
  assert.deepEqual(estimateCrusoeCosts(80, 'deleted'), {
    workspaceGib: 0,
    osDiskGb: 0,
    hourlyGpuUsd: 0,
    monthlyDiskUsd: 0,
  });

  assert.equal(
    buildSshTunnelCommand('fp-magelin', '203.0.113.10'),
    'ssh -N -L 8188:127.0.0.1:8188 -o UserKnownHostsFile=launcher/.known_hosts-fp-magelin ubuntu@203.0.113.10',
  );
  assert.throws(() => buildSshTunnelCommand('bad vm; rm -rf /', '203.0.113.10'));
  assert.throws(() => buildSshTunnelCommand('fp-magelin', '999.0.0.1'));
  assert.throws(() => buildSshTunnelCommand('fp-magelin', '203.0.113.10', '/tmp/bad dir;id'));
  assert.throws(() => buildSshTunnelCommand('fp-magelin', '203.0.113.10', '../escape'));
});

test('all 5 Creative Hero Agents fit 48 GB VRAM and pass decideLicence() === default', () => {
  const classes = loadLicenceClasses();
  assert.equal(CREATIVE_HERO_AGENTS.length, 5);
  assert.deepEqual(
    CREATIVE_HERO_AGENTS.map((a) => a.slug),
    ['magelin', 'vidionys', 'foloki', 'songstrider', 'vocalrie'],
  );
  for (const agent of CREATIVE_HERO_AGENTS) {
    assert.ok(agent.vramGoalGb <= CRUSOE_L40S_SPEC.vramGb, `${agent.slug} exceeds 48 GB VRAM`);
    assert.equal(decideLicence(agent.licence, classes), 'default', `${agent.slug} licence must decide default`);
  }
});

test('licence_gate.py CLASSES match policy/licence_classes.json and --self-test passes', () => {
  const gateSrc = readFileSync(join(CRUSOE_DIR, 'licence_gate.py'), 'utf8');
  const match = gateSrc.match(/^CLASSES\s*=\s*\(([^)]+)\)/m);
  assert.ok(match, 'CLASSES tuple not found in licence_gate.py');
  const gateClasses = match[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean).sort();
  const policyClasses = Object.keys(loadLicenceClasses()).sort();
  assert.deepEqual(gateClasses, policyClasses);

  const out = execFileSync('python3', [join(CRUSOE_DIR, 'licence_gate.py'), '--self-test'], {
    encoding: 'utf8',
  });
  assert.match(out, /0 failure\(s\)/);
});

test('all migrated Crusoe shell scripts pass bash -n syntax check', () => {
  const scripts = readdirSync(CRUSOE_DIR).filter((f) => f.endsWith('.sh')).sort();
  assert.ok(scripts.length >= 6);
  for (const script of scripts) {
    execFileSync('bash', ['-n', join(CRUSOE_DIR, script)], { stdio: 'pipe' });
  }
});
