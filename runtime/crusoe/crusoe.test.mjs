// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile as execFileCb, execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { decideLicence, loadLicenceClasses } from '../../policy/index.mjs';
import {
  buildSshTunnelCommand,
  computeWorkspaceDiskGib,
  CREATIVE_HERO_AGENTS,
  CRUSOE_L40S_SPEC,
  estimateCrusoeCosts,
} from './index.mjs';

const execFile = promisify(execFileCb);
const CRUSOE_DIR = dirname(fileURLToPath(import.meta.url));
const LAUNCH_SH = join(CRUSOE_DIR, 'launch.sh');
const STARTUP_SH = join(CRUSOE_DIR, 'startup.sh');
const CREATE_VM_SH = join(CRUSOE_DIR, 'create-vm.sh');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ck-crusoe-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ck-crusoe-test-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeZip(zipPath, entries) {
  const py = [
    'import json, sys, zipfile',
    'zip_path = sys.argv[1]',
    'entries = json.loads(sys.argv[2])',
    'with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:',
    '    for name, content in entries:',
    '        z.writestr(name, content)',
  ].join('\n');
  execFileSync('python3', ['-c', py, zipPath, JSON.stringify(entries)], { stdio: 'pipe' });
}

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
    'ssh -N -L 127.0.0.1:8188:127.0.0.1:8188 -o UserKnownHostsFile=launcher/.known_hosts-fp-magelin ubuntu@203.0.113.10',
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

test('loopback SSH tunnel bind is enforced in launch.sh, startup.sh, and index.mjs', () => {
  for (const name of ['launch.sh', 'startup.sh', 'index.mjs', 'runbook.md']) {
    const src = readFileSync(join(CRUSOE_DIR, name), 'utf8');
    assert.equal(
      src.includes('-L 8188:127.0.0.1:8188'),
      false,
      `${name} must not emit bare -L 8188:127.0.0.1:8188`,
    );
  }
  const out = execFileSync(
    'bash',
    [
      '-c',
      'FP_LAUNCH_LIB=1; source "$1"; NAME=fp-magelin; KNOWN=launcher/.known_hosts-fp-magelin; SSH_USER=ubuntu; print_finish 203.0.113.10',
      '--',
      LAUNCH_SH,
    ],
    { encoding: 'utf8' },
  );
  assert.match(out, /ssh -N -L 127\.0\.0\.1:8188:127\.0\.0\.1:8188 /);
  assert.equal(out.includes('-L 8188:127.0.0.1:8188'), false);
});

test('launch.sh disk_size matches computeWorkspaceDiskGib across fractional boundaries', () => {
  const cases = [0, 1, 58, 59, 80, 100, 101, 141, 142, 225, 350];
  const script = [
    'FP_LAUNCH_LIB=1',
    'source "$1"',
    'shift',
    'for m in "$@"; do echo "$m=$(disk_size "$m")"; done',
  ].join('\n');
  const out = execFileSync('bash', ['-c', script, '--', LAUNCH_SH, ...cases.map(String)], {
    encoding: 'utf8',
  });
  const got = Object.fromEntries(out.trim().split('\n').map((line) => line.split('=')));
  for (const m of cases) {
    assert.equal(got[String(m)], `${computeWorkspaceDiskGib(m)}GiB`, `mismatch at ${m} GiB`);
  }
  assert.equal(got['142'], '300GiB');

  withTempDir((dir) => {
    const pkgDir = join(dir, 'packages', 'demo');
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, 'manifest.json'), JSON.stringify({ crusoe_type: 'l40s-48gb.1x', min_vram_gb: 24 }));
    const bytes142 = 142 * 1073741824;
    writeFileSync(
      join(pkgDir, 'demo-script.sh'),
      `MODELS=(\n  "a|b|c|d|https://example.invalid/m.bin|${bytes142}"\n)\n`,
    );
    const modelOut = execFileSync(
      'bash',
      ['-c', 'FP_LAUNCH_LIB=1; source "$1"; PKG_ROOT="$2"; discover_packages "$PKG_ROOT"; echo "$(model_gib):$(disk_size)"', '--', LAUNCH_SH, dir],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(modelOut, '142:300GiB');
  });
});

test('launch.sh inspect_zip preflights selected archive metadata and rejects unsafe zips', () => {
  withTempDir((dir) => {
    const staleRoot = join(dir, 'stale');
    const stalePkg = join(staleRoot, 'packages', 'demo');
    mkdirSync(stalePkg, { recursive: true });
    writeFileSync(join(stalePkg, 'manifest.json'), JSON.stringify({ crusoe_type: 'l40s-48gb.1x', min_vram_gb: 24 }));
    writeFileSync(
      join(stalePkg, 'demo-script.sh'),
      `MODELS=(\n  "a|b|c|d|https://example.invalid/small.bin|${1073741824}"\n)\n`,
    );

    const bytes142 = 142 * 1073741824;
    const validZip = join(dir, 'demo-crusoe.zip');
    makeZip(validZip, [
      ['__MACOSX/demo-crusoe/._manifest.json', 'finder'],
      ['demo-crusoe/packages/.DS_Store', 'finder'],
      ['demo-crusoe/base/base.sh', '# base\n'],
      ['demo-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['demo-crusoe/packages/demo/manifest.json', JSON.stringify({ crusoe_type: 'a100-80gb.1x', min_vram_gb: 80 })],
      [
        'demo-crusoe/packages/demo/demo-script.sh',
        `MODELS=(\n  "a|b|c|d|https://huggingface.co/org/gated-model/resolve/main/model.bin|${bytes142}"\n)\n`,
      ],
    ]);
    const stageDir = join(dir, 'stage');
    mkdirSync(stageDir, { recursive: true });
    const out = execFileSync(
      'bash',
      [
        '-c',
        [
          'set -euo pipefail',
          'FP_LAUNCH_LIB=1',
          'source "$1"',
          'PKG_ROOT="$2"',
          'top="$(inspect_zip "$3" "$4")"',
          'PKG_ROOT="$4/$top"',
          'discover_packages "$PKG_ROOT"',
          '[ "$top" = "$STEM" ]',
          'printf "top=%s\\ntype=%s\\ndisk=%s\\nhf=%s\\n" "$top" "$(pick_type)" "$(disk_size)" "$(hf_rows)"',
        ].join('\n'),
        '--',
        LAUNCH_SH,
        staleRoot,
        validZip,
        stageDir,
      ],
      { encoding: 'utf8' },
    );
    assert.match(out, /^top=demo-crusoe$/m);
    assert.match(out, /^type=a100-80gb\.1x$/m);
    assert.match(out, /^disk=300GiB$/m);
    assert.match(out, /^hf=org\/gated-model https:\/\/huggingface\.co\/org\/gated-model\/resolve\/main\/model\.bin$/m);

    // Same Finder ZIP with __MACOSX must also extract cleanly via startup.sh extract_zip.
    const extractWs = join(dir, 'extract-ws');
    const extractState = join(dir, 'extract-state');
    mkdirSync(extractWs, { recursive: true });
    mkdirSync(extractState, { recursive: true });
    const extracted = execFileSync(
      'bash',
      [
        '-c',
        'set -euo pipefail; FP_STARTUP_LIB=1; source "$1"; WORKSPACE="$2"; STATE_DIR="$3"; LOG="$4"; extract_zip "$5"',
        '--',
        STARTUP_SH,
        extractWs,
        extractState,
        join(dir, 'extract.log'),
        validZip,
      ],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(extracted, join(extractWs, 'packages', 'demo-crusoe'));

    // Also exercise the Info-ZIP unzip fallback (hiding python3).
    const fallbackStage = join(dir, 'stage-unzip');
    mkdirSync(fallbackStage, { recursive: true });
    const hidePy = [
      'set -euo pipefail',
      'command(){ if [ "${1:-}" = "-v" ] && [ "${2:-}" = "python3" ]; then return 1; fi; builtin command "$@"; }',
      'FP_LAUNCH_LIB=1',
      'source "$1"',
      'top="$(inspect_zip "$2" "$3")"',
      'printf "%s\\n" "$top"',
    ].join('\n');
    const fallbackOut = execFileSync('bash', ['-c', hidePy, '--', LAUNCH_SH, validZip, fallbackStage], {
      encoding: 'utf8',
    }).trim();
    assert.equal(fallbackOut, 'demo-crusoe');

    const corruptZip = join(dir, 'corrupt.zip');
    writeFileSync(corruptZip, 'not a zip file');
    const slipZip = join(dir, 'slip.zip');
    makeZip(slipZip, [
      ['demo-crusoe/base/base.sh', '# base\n'],
      ['demo-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['demo-crusoe/../evil.txt', 'x'],
      ['demo-crusoe/packages/demo/manifest.json', '{}'],
      ['demo-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);
    const noBaseZip = join(dir, 'nobase.zip');
    makeZip(noBaseZip, [
      ['demo-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['demo-crusoe/packages/demo/manifest.json', '{}'],
      ['demo-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);
    const noBaseInstallerZip = join(dir, 'nobase-installer.zip');
    makeZip(noBaseInstallerZip, [
      ['demo-crusoe/base/base.sh', '# base\n'],
      ['demo-crusoe/packages/demo/manifest.json', '{}'],
      ['demo-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);
    const partialPkgZip = join(dir, 'partial-pkg.zip');
    makeZip(partialPkgZip, [
      ['demo-crusoe/base/base.sh', '# base\n'],
      ['demo-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['demo-crusoe/packages/demo/manifest.json', '{}'],
      ['demo-crusoe/packages/demo/demo-script.sh', '# s\n'],
      ['demo-crusoe/packages/partial/manifest.json', '{}'],
    ]);
    const dirBaseZip = join(dir, 'dir-base.zip');
    makeZip(dirBaseZip, [
      ['demo-crusoe/base/base.sh/', ''],
      ['demo-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['demo-crusoe/packages/demo/manifest.json', '{}'],
      ['demo-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);
    const dashTopZip = join(dir, 'dash-top.zip');
    makeZip(dashTopZip, [
      ['-bad-crusoe/base/base.sh', '# base\n'],
      ['-bad-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['-bad-crusoe/packages/demo/manifest.json', '{}'],
      ['-bad-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);
    const symlinkBaseZip = join(dir, 'symlink-base.zip');
    execFileSync('python3', [
      '-c',
      [
        'import sys, zipfile',
        'with zipfile.ZipFile(sys.argv[1], "w") as z:',
        '    zi = zipfile.ZipInfo("demo-crusoe/base/base.sh")',
        '    zi.external_attr = 0o120777 << 16',
        '    z.writestr(zi, "/etc/passwd")',
        '    z.writestr("demo-crusoe/base/comfyui-base-script.sh", "# installer\\n")',
        '    z.writestr("demo-crusoe/packages/demo/manifest.json", "{}")',
        '    z.writestr("demo-crusoe/packages/demo/demo-script.sh", "# s\\n")',
      ].join('\n'),
      symlinkBaseZip,
    ]);
    const mismatchZip = join(dir, 'mismatch.zip');
    makeZip(mismatchZip, [
      ['other-crusoe/base/base.sh', '# base\n'],
      ['other-crusoe/base/comfyui-base-script.sh', '# installer\n'],
      ['other-crusoe/packages/demo/manifest.json', '{}'],
      ['other-crusoe/packages/demo/demo-script.sh', '# s\n'],
    ]);

    for (const [label, badPath, checkStem] of [
      ['corrupt', corruptZip, false],
      ['zip-slip', slipZip, false],
      ['missing-base', noBaseZip, false],
      ['missing-base-installer', noBaseInstallerZip, false],
      ['partial-pkg', partialPkgZip, false],
      ['dir-base', dirBaseZip, false],
      ['dash-top', dashTopZip, false],
      ['symlink-base', symlinkBaseZip, false],
      ['stem-mismatch', mismatchZip, true],
    ]) {
      const badStage = join(dir, `stage-${label}`);
      mkdirSync(badStage, { recursive: true });
      const checkCmd = checkStem
        ? 'top="$(inspect_zip "$2" "$3")" && PKG_ROOT="$3/$top" && discover_packages "$PKG_ROOT" && [ "$top" = "$STEM" ]'
        : 'inspect_zip "$2" "$3"';
      assert.throws(
        () => execFileSync('bash', ['-c', `set -euo pipefail; FP_LAUNCH_LIB=1; source "$1"; ${checkCmd}`, '--', LAUNCH_SH, badPath, badStage], { stdio: 'pipe' }),
        `expected ${label} zip to be rejected (python)`,
      );
      if (!checkStem) {
        const fbStage = join(dir, `stage-fb-${label}`);
        mkdirSync(fbStage, { recursive: true });
        assert.throws(
          () => execFileSync('bash', ['-c', `set -euo pipefail; command(){ if [ "\${1:-}" = "-v" ] && [ "\${2:-}" = "python3" ]; then return 1; fi; builtin command "$@"; }; FP_LAUNCH_LIB=1; source "$1"; ${checkCmd}`, '--', LAUNCH_SH, badPath, fbStage], { stdio: 'pipe' }),
          `expected ${label} zip to be rejected (unzip fallback)`,
        );
      }
    }
  });
});

test('startup.sh meets Crusoe limits and boot probes ComfyUI before reporting READY', async () => {
  const buf = readFileSync(STARTUP_SH);
  assert.ok(buf.length < 65536, `startup.sh must be < 65536 bytes, got ${buf.length}`);
  assert.ok(buf.every((b) => b <= 0x7f), 'startup.sh must contain plain ASCII only');

  await withTempDirAsync(async (dir) => {
    const ws = join(dir, 'workspace');
    const state = join(dir, 'state');
    const bootDir = join(ws, 'comfy-base');
    mkdirSync(bootDir, { recursive: true });
    writeFileSync(join(bootDir, 'boot.sh'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bootDir, 'boot.sh'), 0o755);

    const unusedServer = createServer((_req, res) => { res.end('ok'); });
    await new Promise((resolve) => unusedServer.listen(0, '127.0.0.1', resolve));
    const deadPort = unusedServer.address().port;
    await new Promise((resolve) => unusedServer.close(resolve));

    const runBoot = (url) => execFile(
      'bash',
      [
        '-c',
        'FP_STARTUP_LIB=1; source "$1"; WORKSPACE="$2"; STATE_DIR="$3"; LOG="$4"; COMFY_URL="$5"; COMFY_READY_TIMEOUT=1; COMFY_READY_POLL=1; boot',
        '--',
        STARTUP_SH,
        ws,
        state,
        join(dir, 'startup.log'),
        url,
      ],
    );

    await assert.rejects(() => runBoot(`http://127.0.0.1:${deadPort}/`));
    const stoppedStatus = readFileSync(join(state, 'status'), 'utf8');
    assert.match(stoppedStatus, / STOPPED .*boot\.log/);
    assert.equal(stoppedStatus.includes(' READY '), false);

    const liveServer = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    await new Promise((resolve) => liveServer.listen(0, '127.0.0.1', resolve));
    try {
      const livePort = liveServer.address().port;
      await runBoot(`http://127.0.0.1:${livePort}/`);
      const readyStatus = readFileSync(join(state, 'status'), 'utf8');
      assert.match(readyStatus, / READY .*ssh -N -L 127\.0\.0\.1:8188:127\.0\.0\.1:8188 /);
    } finally {
      await new Promise((resolve) => liveServer.close(resolve));
    }
  });
});

test('create-vm.sh includes custom DISK name in printed delete command', () => {
  withTempDir((dir) => {
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const stub = join(binDir, 'crusoe');
    writeFileSync(
      stub,
      [
        '#!/bin/sh',
        'case "$1 $2 $3" in',
        '  "whoami  ") exit 0 ;;',
        '  "compute vms list") echo "[]" ;;',
        '  "storage disks list") echo "[]" ;;',
        '  "storage disks create") exit 0 ;;',
        '  "compute vms create") exit 0 ;;',
        '  "compute vms start") exit 0 ;;',
        '  "compute vms get") echo \'{"state":"STATE_RUNNING"}\' ;;',
        '  *) exit 0 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(stub, 0o755);
    const keyfile = join(dir, 'id_ed25519.pub');
    writeFileSync(keyfile, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest test@example\n');
    const out = execFileSync('bash', [CREATE_VM_SH], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        NAME: 'fp-test',
        TYPE: 'l40s-48gb.1x',
        DISK: 'custom-workspace',
        KEYFILE: keyfile,
      },
    });
    assert.match(out, /delete:\s+bash crusoe\/delete-vm\.sh fp-test custom-workspace/);
  });
});

test('launch.sh validates status paths and prefers newest UTC status across fallbacks', () => {
  const pathCheck = execFileSync(
    'bash',
    [
      '-c',
      [
        'FP_LAUNCH_LIB=1',
        'source "$1"',
        'fp_valid_abs_path /var/lib/character-kit/status && echo ok1',
        'fp_valid_abs_path relative/status || echo bad1',
        'fp_valid_abs_path /var/lib/../etc/passwd || echo bad2',
        'fp_valid_abs_path "/var/lib/status;id" || echo bad3',
        'pick_latest_status "" "2026-12-29T10:00:00Z READY leg"',
        'pick_latest_status "2026-12-29T11:00:00Z READY cur" "2026-12-29T10:00:00Z BOOTING leg"',
        'pick_latest_status "2026-12-29T10:00:00Z BOOTING cur" "2026-12-29T12:00:00Z READY leg"',
        'pick_latest_status "2026-12-29T12:00:00Z READY tie-cur" "2026-12-29T12:00:00Z BOOTING tie-leg"',
        'pick_latest_status "not-a-ts BOOTING bad" "2026-12-29T12:00:00Z READY good"',
      ].join('\n'),
      '--',
      LAUNCH_SH,
    ],
    { encoding: 'utf8' },
  ).trim().split('\n');
  assert.deepEqual(pathCheck, [
    'ok1',
    'bad1',
    'bad2',
    'bad3',
    '2026-12-29T10:00:00Z READY leg',
    '2026-12-29T11:00:00Z READY cur',
    '2026-12-29T12:00:00Z READY leg',
    '2026-12-29T12:00:00Z READY tie-cur',
    '2026-12-29T12:00:00Z READY good',
  ]);

  withTempDir((dir) => {
    const statusFile = join(dir, 'status');
    const legacyFile = join(dir, 'legacy-status');
    const logFile = join(dir, 'fp-startup.log');
    const runRemote = () => execFileSync(
      'bash',
      [
        '-c',
        'FP_LAUNCH_LIB=1; source "$1"; STATUS_FILE="$2"; LEGACY_STATUS_FILE="$3"; LOG_FILE="$4"; vm(){ bash -c "$1"; }; remote_status',
        '--',
        LAUNCH_SH,
        statusFile,
        legacyFile,
        logFile,
      ],
      { encoding: 'utf8' },
    ).trim();

    writeFileSync(logFile, '2026-12-29T09:00:00Z startup: READY from-log\n');
    assert.equal(runRemote(), '2026-12-29T09:00:00Z READY from-log');

    writeFileSync(statusFile, '2026-12-29T08:00:00Z BOOTING stale-cur\n');
    assert.equal(runRemote(), '2026-12-29T09:00:00Z READY from-log');

    writeFileSync(legacyFile, '2026-12-29T10:00:00Z READY fresh-legacy\n');
    assert.equal(runRemote(), '2026-12-29T10:00:00Z READY fresh-legacy');

    writeFileSync(statusFile, '2026-12-29T11:00:00Z STOPPED newest-cur\n');
    assert.equal(runRemote(), '2026-12-29T11:00:00Z STOPPED newest-cur');
  });
});
