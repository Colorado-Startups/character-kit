// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideLicence, loadLicenceClasses } from '../../policy/index.mjs';
import {
  buildSpaceReadme,
  CREATIVE_HERO_AGENTS,
  HF_ZEROGPU_SPEC,
  renderSpaceTemplate,
  selectZeroGpuSlice,
  validateSpaceBundle,
} from './index.mjs';

const HF_DIR = dirname(fileURLToPath(import.meta.url));
const APP_PY = join(HF_DIR, 'template', 'app.py');

test('HF ZeroGPU spec and Blackwell slice selection cover all 5 Creative Hero Agents', () => {
  assert.equal(HF_ZEROGPU_SPEC.sdk, 'gradio');
  assert.equal(HF_ZEROGPU_SPEC.hardware, 'zero-a10g');
  assert.equal(HF_ZEROGPU_SPEC.defaultPrivate, true);
  assert.equal(HF_ZEROGPU_SPEC.idleHourlyUsd, 0);
  assert.equal(HF_ZEROGPU_SPEC.minFreeAccountAgeDays, 30);
  assert.equal(HF_ZEROGPU_SPEC.freeMaxSpaces, 2);
  assert.equal(HF_ZEROGPU_SPEC.proMonthlyUsd, 9);
  assert.equal(HF_ZEROGPU_SPEC.proMaxSpaces, 10);
  assert.equal(HF_ZEROGPU_SPEC.proQuotaMultiplier, 8);

  const classes = loadLicenceClasses();
  assert.equal(CREATIVE_HERO_AGENTS.length, 5);
  for (const agent of CREATIVE_HERO_AGENTS) {
    const slice = selectZeroGpuSlice(agent.vramGoalGb);
    assert.equal(slice.slice, 'large', `${agent.slug} should fit 48 GB large slice`);
    assert.equal(slice.vramGb, 48);
    assert.equal(slice.quotaMultiplier, 1);
    assert.equal(decideLicence(agent.licence, classes), 'default');
  }

  assert.deepEqual(selectZeroGpuSlice(64), { slice: 'xlarge', vramGb: 96, quotaMultiplier: 2 });
  assert.throws(() => selectZeroGpuSlice(128), RangeError);
  assert.throws(() => selectZeroGpuSlice(0), TypeError);
});

test('renderSpaceTemplate defaults to private Gradio 5 ZeroGPU and bundles canonical licence_gate.py', () => {
  const base = renderSpaceTemplate();
  assert.equal(base.private, true);
  assert.equal(base.sdk, 'gradio');
  assert.equal(base.hardware, 'zero-a10g');
  assert.equal(base.mcpServer, false);
  const paths = base.files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['README.md', 'app.py', 'licence_gate.py', 'licences.json', 'requirements.txt']);

  const magelin = CREATIVE_HERO_AGENTS[0];
  const rendered = renderSpaceTemplate({ agent: magelin, mcpServer: true, gpuDurationSeconds: 90 });
  assert.equal(rendered.private, true);
  assert.equal(rendered.mcpServer, true);
  assert.equal(rendered.gpuDurationSeconds, 90);
  const readme = rendered.files.find((f) => f.path === 'README.md').content;
  assert.match(readme, /^sdk: gradio$/m);
  assert.match(readme, /private: true/);
  assert.match(readme, /MCP server \| `true`/);

  // Refused licence must fail closed.
  assert.throws(
    () =>
      renderSpaceTemplate({
        agent: {
          ...magelin,
          slug: 'blocked',
          licence: {
            id: 'nc-test',
            class: 'noncommercial',
            commercial_model_use: false,
            commercial_outputs: false,
          },
        },
      }),
    /refuse/i,
  );

  // Blocked model-weight extension and leaked HF token must fail closed.
  assert.throws(
    () =>
      renderSpaceTemplate({
        extraFiles: [{ path: 'model.safetensors', content: 'binary' }],
      }),
    /model-weight/i,
  );
  assert.throws(
    () =>
      renderSpaceTemplate({
        extraFiles: [{ path: 'config.py', content: 'KEY = "hf_SecretLeakValue1234567890"' }],
      }),
    /token/i,
  );

  // validateSpaceBundle rejects missing sdk: gradio and unsafe path segments.
  const badReadme = buildSpaceReadme().replace('sdk: gradio', 'sdk: docker');
  assert.throws(
    () => validateSpaceBundle(base.files.map((f) => (f.path === 'README.md' ? { ...f, content: badReadme } : f))),
    /sdk: gradio/,
  );
  for (const badPath of ['./licence_gate.py', '.git/config', 'sub\\file.py', 'dir/', 'a//b.py']) {
    assert.throws(
      () => validateSpaceBundle([...base.files, { path: badPath, content: 'x' }]),
      /Invalid Space bundle path/,
    );
  }
});

test('template app.py compiles and --dry-run passes licence gate with zero leaked tokens', () => {
  execFileSync('python3', ['-m', 'py_compile', APP_PY], { stdio: 'pipe' });

  const dummyToken = 'hf' + '_' + 'dryrunSecretValue1234567890';
  const probeToken = 'hf' + '_' + 'DryRunProbeToken1234567890';
  const stdout = execFileSync('python3', [APP_PY, '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, HF_TOKEN: dummyToken },
  });
  assert.equal(stdout.includes(dummyToken), false, 'HF_TOKEN leaked to dry-run stdout');
  assert.equal(stdout.includes(probeToken), false, 'probe token leaked');

  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.sdk, 'gradio');
  assert.equal(report.hardware, 'zero-a10g');
  assert.equal(report.licenceGatePassed, true);
  assert.equal(report.secretRedactionOk, true);
  assert.deepEqual(report.blockedWeightFiles, []);
});

test('app.py licence gate fails closed on unaccepted, refused, and malformed model IDs', () => {
  const gatePath = join(HF_DIR, '..', 'crusoe', 'licence_gate.py');
  const py = [
    'import importlib.util, json, pathlib, shutil, tempfile',
    `spec = importlib.util.spec_from_file_location("hf_app", ${JSON.stringify(APP_PY)})`,
    'mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)',
    'with tempfile.TemporaryDirectory() as td:',
    '    p = pathlib.Path(td)',
    `    shutil.copy(${JSON.stringify(gatePath)}, p / "licence_gate.py")`,
    '    # 1) Unaccepted licence fails closed in install mode',
    '    m = {"schema":"licences/1","package":"pkg-a","licences":[{"id":"apache-2.0","name":"A","class":"unrestricted","url":"https://www.apache.org/licenses/LICENSE-2.0","source_read":"2026-12-29","commercial_model_use":True,"commercial_outputs":True,"files":["org/demo"]}]}',
    '    (p / "licences.json").write_text(json.dumps(m))',
    '    try:',
    '        mod.enforce_licence_gate(pkg_dir=p, pkg_id="pkg-a", mode="install", model_id="org/demo")',
    '        raise AssertionError("expected unaccepted licence to fail")',
    '    except RuntimeError as e:',
    '        assert "exit 6" in str(e)',
    '    # 2) Noncommercial licence fails closed even with --check',
    '    m["licences"][0]["class"] = "noncommercial"',
    '    (p / "licences.json").write_text(json.dumps(m))',
    '    try:',
    '        mod.enforce_licence_gate(pkg_dir=p, pkg_id="pkg-a", mode="--check", model_id="org/demo")',
    '        raise AssertionError("expected noncommercial licence to fail")',
    '    except RuntimeError as e:',
    '        assert "refused class" in str(e)',
    '    # 3) Pipe delimiter in model_id is rejected',
    '    try:',
    '        mod.build_model_rows(model_id="org/evil|extra|field", pkg_dir=p)',
    '        raise AssertionError("expected pipe delimiter to fail")',
    '    except ValueError:',
    '        pass',
    'print("OK")',
  ].join('\n');
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(out.trim(), 'OK');
});

test('rendered agent bundle passes --dry-run with no extra env vars and enforces override safety', () => {
  const magelin = CREATIVE_HERO_AGENTS[0];
  const rendered = renderSpaceTemplate({
    agent: magelin,
    title: 'Demo: Magelin Space',
    sdkVersion: '5.35.0',
    mcpServer: true,
    gpuDurationSeconds: 90,
    allowPatterns: ['*.json', 'model.safetensors'],
  });
  const readme = rendered.files.find((f) => f.path === 'README.md').content;
  assert.match(readme, /^title: "Demo: Magelin Space"$/m);
  assert.match(readme, /^sdk_version: 5\.35\.0$/m);

  const dir = mkdtempSync(join(tmpdir(), 'ck-hf-bundle-'));
  try {
    for (const file of rendered.files) {
      writeFileSync(join(dir, file.path), file.content, 'utf8');
    }
    const cleanEnv = { PATH: process.env.PATH };
    const out = execFileSync('python3', [join(dir, 'app.py'), '--dry-run'], {
      encoding: 'utf8',
      env: cleanEnv,
    });
    const report = JSON.parse(out);
    assert.equal(report.ok, true);
    assert.equal(report.packageId, 'character-kit-magelin');
    assert.equal(report.modelConfigured, true);
    assert.equal(report.allowPatternsConfigured, true);
    assert.equal(report.mcpServer, true);
    assert.equal(report.gpuDurationSeconds, 90);
    assert.equal(report.licenceGatePassed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Configured model without allowPatterns must fail --dry-run (parity with startup).
  const missingPatterns = renderSpaceTemplate({ agent: magelin });
  const missDir = mkdtempSync(join(tmpdir(), 'ck-hf-nopat-'));
  try {
    for (const file of missingPatterns.files) {
      writeFileSync(join(missDir, file.path), file.content, 'utf8');
    }
    assert.throws(
      () => execFileSync('python3', [join(missDir, 'app.py'), '--dry-run'], { encoding: 'utf8', env: { PATH: process.env.PATH }, stdio: 'pipe' }),
      /allow_patterns/,
    );
  } finally {
    rmSync(missDir, { recursive: true, force: true });
  }

  // Custom base packageId stays synchronized across app.py and licences.json.
  const customBase = renderSpaceTemplate({ packageId: 'custom-base-app' });
  const baseDir = mkdtempSync(join(tmpdir(), 'ck-hf-base-'));
  try {
    for (const file of customBase.files) {
      writeFileSync(join(baseDir, file.path), file.content, 'utf8');
    }
    const out = execFileSync('python3', [join(baseDir, 'app.py'), '--dry-run'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    assert.equal(JSON.parse(out).packageId, 'custom-base-app');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }

  // Unmatched modelId overrides and unsupported Gradio versions fail closed.
  assert.throws(() => renderSpaceTemplate({ agent: magelin, modelId: 'other/model' }), /modelId/i);
  assert.throws(() => renderSpaceTemplate({ modelId: 'other/model' }), /modelId/i);
  assert.throws(() => renderSpaceTemplate({ sdkVersion: '4.44.0' }), /sdkVersion/i);
  assert.throws(() => renderSpaceTemplate({ sdkVersion: '5.10.0' }), /sdkVersion/i);
});

test('requirements enable gradio[mcp], licence acceptance persists, and unbounded downloads fail closed', () => {
  const gatePath = join(HF_DIR, '..', 'crusoe', 'licence_gate.py');
  const rendered = renderSpaceTemplate({
    agent: CREATIVE_HERO_AGENTS[3],
    allowPatterns: ['*.json', 'model-fp16.safetensors'],
  });
  const reqTxt = rendered.files.find((f) => f.path === 'requirements.txt').content;
  assert.match(reqTxt, /^gradio\[mcp\]>=5\.31\.0,<6\.0\.0$/m);
  const appSrc = rendered.files.find((f) => f.path === 'app.py').content;
  assert.match(appSrc, /DEFAULT_ALLOW_PATTERNS: tuple\[str, \.\.\.\] = \("\*\.json", "model-fp16\.safetensors",\)/);

  const py = [
    'import importlib.util, json, os, pathlib, shutil, tempfile',
    `spec = importlib.util.spec_from_file_location("hf_app", ${JSON.stringify(APP_PY)})`,
    'mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)',
    'with tempfile.TemporaryDirectory() as td:',
    '    p = pathlib.Path(td) / "pkg"; p.mkdir()',
    '    s = pathlib.Path(td) / "state"',
    `    shutil.copy(${JSON.stringify(gatePath)}, p / "licence_gate.py")`,
    '    m = {"schema":"licences/1","package":"pkg-persist","licences":[{"id":"mit","name":"MIT","class":"unrestricted","url":"https://opensource.org/license/mit","source_read":"2026-12-29","commercial_model_use":True,"commercial_outputs":True,"files":["org/demo"]}]}',
    '    (p / "licences.json").write_text(json.dumps(m))',
    '    os.environ["CHARACTER_KIT_STATE_DIR"] = str(s)',
    '    os.environ["ACCEPT_LICENCES"] = "mit"',
    '    mod.enforce_licence_gate(pkg_dir=p, pkg_id="pkg-persist", mode="install", model_id="org/demo")',
    '    assert (s / "licences.accepted").is_file()',
    '    del os.environ["ACCEPT_LICENCES"]',
    '    # Second startup without ACCEPT_LICENCES reuses persisted acceptance record.',
    '    mod.enforce_licence_gate(pkg_dir=p, pkg_id="pkg-persist", mode="install", model_id="org/demo")',
    '    # Unbounded snapshot_download is refused when allow_patterns is empty.',
    '    try:',
    '        mod.ensure_model_cached("org/demo", allow_patterns=())',
    '        raise AssertionError("expected unbounded download refusal")',
    '    except RuntimeError as e:',
    '        assert "allow_patterns" in str(e)',
    'print("OK")',
  ].join('\n');
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(out.trim(), 'OK');
});

test('runtime/crusoe remains intact as secondary dedicated-VM option', () => {
  assert.equal(existsSync(join(HF_DIR, '..', 'crusoe', 'index.mjs')), true);
  assert.equal(existsSync(join(HF_DIR, '..', 'crusoe', 'licence_gate.py')), true);
  assert.equal(existsSync(join(HF_DIR, '..', 'crusoe', 'launch.sh')), true);
});
