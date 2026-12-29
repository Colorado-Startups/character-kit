// Tests for family-report.mjs: the pure helpers on seeded text, then the whole report on scratch clones.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DUAL_SPEC_PROTOCOL_VERSIONS as CFG_DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION as CFG_LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS as CFG_SUPPORTED_PROTOCOL_VERSIONS,
} from "@colorado-startups/cloudflare-free-tier-guard/edge";
import {
  CLIENT_LIST_THRESHOLD,
  clientListFiles,
  commandNames,
  cronCount,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  GitError,
  discover,
  distinctSets,
  hasSqliteDoMigration,
  importsKitSubpath,
  isGeneratedKitRegistryBundle,
  LATEST_PROTOCOL_VERSION,
  main,
  measure,
  pairEngines,
  parseArgs,
  renderTable,
  repoNameFromRemote,
  stripRef,
  stripRustCfgTest,
  sumCounts,
  SUPPORTED_PROTOCOL_VERSIONS,
  usesDoAlarm,
  versionSet,
} from "./family-report.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "family-report.mjs");

test("repoNameFromRemote reads https and ssh remotes", () => {
  assert.equal(repoNameFromRemote("https://github.com/example/widget-pro.git\n"), "widget-pro");
  assert.equal(repoNameFromRemote("git@github.com:example/widget.git"), "widget");
  assert.equal(repoNameFromRemote("https://github.com/example/widget/"), "widget");
  assert.equal(repoNameFromRemote(""), "");
});

test("pairEngines pairs a store app with the repo named without the suffix", () => {
  const repos = [
    { name: "widget", isApp: false },
    { name: "widget-pro", isApp: true },
    { name: "lonely-pro", isApp: true },
    { name: "other", isApp: false },
  ];
  const pairs = pairEngines(repos, "-pro");
  assert.deepEqual(pairs.map((p) => [p.app.name, p.engine?.name ?? null]), [["widget-pro", "widget"], ["lonely-pro", null]]);
  const mixed = pairEngines([
    { name: "alpha-app", isApp: true },
    { name: "alpha", isApp: false },
    { name: "beta-pro", isApp: true },
    { name: "beta", isApp: false },
  ], ["-app", "-pro"]);
  assert.deepEqual(mixed.map((p) => [p.app.name, p.engine?.name ?? null]), [["alpha-app", "alpha"], ["beta-pro", "beta"]]);
});

test("stripRef and sumCounts parse git grep output", () => {
  assert.equal(stripRef("origin/main:app/src/a.rs", "origin/main"), "app/src/a.rs");
  assert.equal(stripRef("app/src/a.rs", "origin/main"), "app/src/a.rs");
  assert.equal(sumCounts("origin/main:a.rs:10\norigin/main:dir/b.rs:5\n"), 15);
  assert.equal(sumCounts(""), 0);
});

test("commandNames takes the first fn after each attribute", () => {
  const text = [
    "#[tauri::command]",
    "async fn cf_connect(app: AppHandle) -> Result<(), String> {",
    "    helper();",
    "--",
    "#[tauri::command(rename_all = \"snake_case\")]",
    "#[allow(dead_code)]",
    "pub fn secret_set(key: String) {}",
    "fn not_a_command() {}",
    "--",
    "#[tauri::command] pub fn one_line(path: String) -> Result<String, String> {",
    "pub fn helper_right_after() {}",
  ].join("\n");
  assert.deepEqual(commandNames(text), ["cf_connect", "secret_set", "one_line"]);
  assert.deepEqual(commandNames(""), []);
});

test("clientListFiles keeps a file that names enough clients", () => {
  const hits = { a: ["x.ts", "y.ts"], b: ["x.ts"], c: ["x.ts", "x.ts"], d: ["y.ts"] };
  assert.deepEqual(clientListFiles(hits, 3), ["x.ts"]);
  assert.deepEqual(clientListFiles(hits, 2), ["x.ts", "y.ts"]);
});

test("versionSet and distinctSets count different sets once", () => {
  const a = versionSet("2025-06-18\n2024-11-05\n2025-06-18\n");
  assert.deepEqual(a, ["2024-11-05", "2025-06-18"]);
  assert.equal(distinctSets([a, ["2024-11-05", "2025-06-18"], ["2025-06-18"]]), 2);
});

test("cronCount reads jsonc and toml, and ignores comments", () => {
  const jsonc = `{
    // "triggers": { "crons": ["0 0 * * *"] },
    /* a note */
    "routes": [{ "pattern": "example.com/*" }],
    "triggers": { "crons": ["*/5 * * * *",
      "0 6 * * 1"] }
  }`;
  assert.equal(cronCount(jsonc), 2);
  assert.equal(cronCount('# crons = ["0 0 * * *"]\n[triggers]\ncrons = ["0 3 * * *"]\n', true), 1);
  assert.equal(cronCount("{}"), 0);
});

test("cronCount groups by Worker name across JSONC and TOML blocks, skipping comments", () => {
  assert.equal(cronCount('{ "triggers": { "crons": ["0 0 * * *" // "0 1 * * *"\n] } }'), 1);
  assert.equal(cronCount('{ /* "triggers": { "crons": ["0 1 * * *"] }, */ "name": "x" }'), 0);
  assert.equal(cronCount('{ "note": "a // b /* c", "triggers": { "crons": ["*/5 * * * *"] } }'), 1);
  assert.equal(cronCount("crons = ['0 3 * * *'] # crons = ['0 4 * * *']\nname = \"a # b\"\n", true), 1);
  // Single Worker duplicating root and env.production crons counts once.
  assert.equal(
    cronCount(
      '{ "name": "resourzeus-demo", "triggers": { "crons": ["0 7 * * SUN"] }, "env": { "production": { "name": "resourzeus-demo", "triggers": { "crons": ["0 7 * * SUN"] } } } }',
    ),
    1,
  );
  // Distinct named Workers defined via env.<name> sum across Workers.
  assert.equal(
    cronCount(
      '{ "name": "example-api", "triggers": { "crons": ["0 1 * * *", "0 2 * * *"] }, "env": { "jobs": { "name": "example-jobs", "triggers": { "crons": ["0 3 * * *"] } } } }',
    ),
    3,
  );
  // Distinct named Workers in TOML (inline and dotted triggers) sum; same-Worker production dedupes.
  assert.equal(
    cronCount(
      'name = "alpha"\ntriggers.crons = ["0 1 * * *"]\n[env.production]\nname = "alpha"\ntriggers = { crons = ["0 1 * * *"] }\n[env.jobs]\nname = "alpha-jobs"\ntriggers = { crons = ["0 2 * * *", "0 3 * * *"] }\n',
      true,
    ),
    3,
  );
  // Unnamed env.production uses <rootName>-production (counts separately from root).
  assert.equal(
    cronCount(
      '{ "name": "api", "triggers": { "crons": ["0 1 * * *"] }, "env": { "production": { "triggers": { "crons": ["0 2 * * *"] } } } }',
    ),
    2,
  );
});

test("importsKitSubpath matches real imports/requires and ignores comments, regexes, JSX text, templates, and strings", () => {
  assert.equal(importsKitSubpath('import { createMcpWorkerHandler } from "@colorado-startups/character-kit/worker";', "worker"), true);
  assert.equal(importsKitSubpath("const re = '/*';\nimport {\n  createCharacterKitIpc,\n} from '@colorado-startups/character-kit/app';", "app"), true);
  assert.equal(importsKitSubpath('export { buildServerJson } from "@colorado-startups/character-kit/pack";', "pack"), true);
  assert.equal(importsKitSubpath('const mod = await import("@colorado-startups/character-kit/app");', "app"), true);
  assert.equal(importsKitSubpath('const mod = require("@colorado-startups/character-kit/pack");', "pack"), true);
  assert.equal(importsKitSubpath('const merged = { ...require("@colorado-startups/character-kit/pack") };', "pack"), true);
  assert.equal(importsKitSubpath('const mod = module.require("@colorado-startups/character-kit/pack");', "pack"), true);
  assert.equal(importsKitSubpath('const codeSpan = /`[^`]*`/; const x = await import("@colorado-startups/character-kit/pack");', "pack"), true);
  assert.equal(importsKitSubpath('const el = <code>{await import("@colorado-startups/character-kit/app")}</code>;', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const ratio = a / b / c;\nimport "@colorado-startups/character-kit/worker";', "worker"), true);
  assert.equal(importsKitSubpath('const numOk = 1 < a && a > 0;\nconst d = 4 / 2;\nimport "@colorado-startups/character-kit/worker";', "worker"), true);
  assert.equal(importsKitSubpath('const id = <T extends string>(x: T) => x;\nimport { createMcpWorkerHandler } from "@colorado-startups/character-kit/worker";', "worker"), true);
  assert.equal(importsKitSubpath('const id = <T,>(x: T) => x;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const id = <T extends string>(x: T) => x;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const fn = <T extends Record<string, () => void>>(x: T): ((a: T) => void) => () => {};\nimport "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('export const picker = <Select<Map<string, Foo>> items={items} />;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const el = <img alt="left\n> right" />;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const el = <img alt="trail\\" />;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('if (input) /[{]/.test(input);\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('const rates = rows.map(row => row.total! / row.count);\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('const ratio = rows.map(row => row.in / row.count);\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('log(input)\n!/[{]/.test(input) && warn(input)\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('const id = <T extends { a: string; b: number }>(x: T) => x;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const docs = <code>/* example */ (value): require("@colorado-startups/character-kit/app")</code>\nconst normalize = x => x', "app", { jsx: true }), false);
  assert.equal(importsKitSubpath('const t = tag`${/[{]/}`;\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('const t = `${a} ${/[{]/}`;\nexport { setup } from "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('export default <div>(</div>;\nimport "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('export default /[{]/;\nimport "@colorado-startups/character-kit/app";', "app"), true);
  assert.equal(importsKitSubpath('const s = `hi` / 2;\nimport { createMcpWorkerHandler } from "@colorado-startups/character-kit/worker";', "worker"), true);
  assert.equal(importsKitSubpath('// TODO: migrate to @colorado-startups/character-kit/worker', "worker"), false);
  assert.equal(importsKitSubpath('/* import { x } from "@colorado-startups/character-kit/pack"; */', "pack"), false);
  assert.equal(importsKitSubpath('const note = "See @colorado-startups/character-kit/app for docs";', "app"), false);
  assert.equal(importsKitSubpath("const ex = 'require(\"@colorado-startups/character-kit/pack\")';", "pack"), false);
  assert.equal(importsKitSubpath("const tpl = `import x from '@colorado-startups/character-kit/app'`;", "app"), false);
  assert.equal(importsKitSubpath('const other = obj.require("@colorado-startups/character-kit/pack");', "pack"), false);
  assert.equal(importsKitSubpath('const deep = a.module.require("@colorado-startups/character-kit/pack");', "pack"), false);
  assert.equal(importsKitSubpath('function Demo() { return <code>import kit from "@colorado-startups/character-kit/app"</code>; }', "app", { jsx: true }), false);
  assert.equal(importsKitSubpath('const jsx = <span>(</span>;\nexport { setup } from "@colorado-startups/character-kit/app";', "app", { jsx: true }), true);
  assert.equal(importsKitSubpath('const jsx = <span>(export { x } from "@colorado-startups/character-kit/app";</span>;', "app", { jsx: true }), false);
});

test("parseArgs needs a root and refuses unknown flags", () => {
  assert.deepEqual(parseArgs(["--root", "x"]), { root: "x", ref: "origin/main", suffix: ["-app", "-pro"], json: false });
  assert.deepEqual(parseArgs(["--root", "x", "--suffix", "-pro"]), { root: "x", ref: "origin/main", suffix: "-pro", json: false });
  assert.deepEqual(parseArgs(["--root", "x", "--suffix", "-app"]), { root: "x", ref: "origin/main", suffix: "-app", json: false });
  assert.equal(parseArgs(["--ref", "main"]), null);
  assert.equal(parseArgs(["--root"]), null);
  assert.equal(parseArgs(["--root", "x", "--nope"]), null);
});

test("renderTable prints one row per measure", () => {
  const table = renderTable([{ measure: "M", today: "1", goal: "0" }]);
  assert.equal(table.split("\n").length, 3);
  assert.match(table, /\| M \| 1 \| 0 \|/);
});

// ---------- the whole report, on scratch clones ----------

function sh(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(root, folder, remote, files) {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  sh(dir, "add", "-A");
  sh(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "seed");
  sh(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  sh(dir, "remote", "add", "origin", remote);
  return dir;
}

const CLIENT_FILE = "export const hosts = ['claude','chatgpt','codex','copilot','gemini','grok','goose','opencode','lm-studio'];\n";
const PIN_A = "a".repeat(40);
const PIN_B = "b".repeat(40);

function seed(root) {
  makeRepo(root, "Widget App", "https://github.com/example/widget-app.git", {
    "app/src-tauri/tauri.conf.json": "{}\n",
    "app/src-tauri/Cargo.toml": "[package]\nname = \"widget-app\"\n\n[dependencies.character-kit-core]\ngit = \"https://github.com/example/character-kit\"\n",
    "app/src-tauri/build.rs": "fn main() { tauri_build::try_build(Attributes::new().app_manifest(AppManifest::new().commands(&[\"a\"]))); }\n",
    "app/src-tauri/src/lib.rs": [
      "use std::net::TcpListener;",
      "",
      "#[tauri::command]",
      "fn cf_deploy(worker_js: Option<String>) {}",
      "#[tauri::command]",
      "async fn gh_device_start() { let _ = \"public_repo repo\"; }",
      "fn listen() { let _ = TcpListener::bind(\"127.0.0.1:0\"); }",
      "",
    ].join("\n"),
    "app/src/hosts.ts": CLIENT_FILE,
    "app/test/hosts.test.ts": CLIENT_FILE,
    ".github/workflows/ci.yml": `jobs:\n  ci:\n    uses: example/standard/.github/workflows/ci-standard.yml@${PIN_A} # v1\n`,
  });
  makeRepo(root, "Widget", "git@github.com:example/widget.git", {
    "worker/src/mcp.ts": "const V = ['2025-06-18', '2024-11-05'];\nconst meta = '/.well-known/oauth-protected-resource';\nconst other = new URL('https://signin.example/login/oauth/authorize');\n",
    "worker/wrangler.jsonc": '{ "triggers": { "crons": ["0 0 * * *", "0 12 * * *"] } }\n',
    "desktop/src-tauri/tauri.conf.json": "{}\n",
    "src/hosts.ts": CLIENT_FILE,
    "package.json": '{ "dependencies": { "@example/character-kit": "1.0.0" } }\n',
  });
  makeRepo(root, "Gadget App", "https://github.com/example/gadget-app", {
    "app/src-tauri/tauri.conf.json": "{}\n",
    "app/src-tauri/Cargo.toml": "[package]\nname = \"gadget-app\"\n\n[dependencies.character-kit-core-extra]\nversion = \"0.1.0\"\n\n[package.metadata.dependencies.character-kit-core]\nignore = true\n\n[w].dependencies.character-kit-core]\nignore = true\n",
    "app/src-tauri/build.rs": "fn main() { tauri_build::build() }\n",
    "app/src-tauri/src/lib.rs": "#[tauri::command]\nfn cf_deploy() {}\n",
  });
  makeRepo(root, "Gadget", "https://github.com/example/gadget", {
    "worker/src/mcp.ts": "const V = ['2025-06-18'];\nconst a = '/authorize';\nconst meta = 'oauth-protected-resource';\n",
    "package.json": '{ "name": "gadget", "description": "Not yet on character-kit" }\n',
    ".github/workflows/ci.yml": `jobs:\n  ci:\n    # uses: example/standard/.github/workflows/ci-standard.yml@${PIN_B} # v1\n    runs-on: ubuntu-latest\n`,
  });
  makeRepo(root, "Site", "https://github.com/example/site", {
    ".github/workflows/ci.yml": `jobs:\n  ci:\n    uses: example/standard/.github/workflows/ci-standard.yml@${PIN_A} # v1\n`,
  });
  mkdirSync(join(root, "Not A Clone"));
  writeFileSync(join(root, "README.md"), "hub\n");
}

test("the report counts a seeded family", () => {
  const root = mkdtempSync(join(tmpdir(), "family-report-"));
  try {
    seed(root);
    const repos = discover(root, "origin/main");
    assert.deepEqual(repos.map((r) => r.name).sort(), ["gadget", "gadget-app", "site", "widget", "widget-app"]);

    const { rows, detail } = measure(repos, { ref: "origin/main", suffix: "-app" });
    const today = Object.fromEntries(rows.map((r) => [r.id, r.today]));

    assert.equal(today.apps, "2, 2");
    assert.equal(today.listener, "1 of 2");
    assert.equal(today.commands, "3, 2");
    assert.equal(today.native_lines, "8");
    assert.equal(today.acl, "1 of 2");
    assert.equal(today.worker_js, "1 of 2");
    assert.equal(today.classic_scopes, "1 of 2");
    assert.equal(today.version_sets, "2");
    assert.equal(today.bare_metadata, "1 of 2");
    assert.equal(today.linux, "1 of 2");
    assert.equal(today.shared_ci, "1 of 4");
    assert.equal(today.ci_pins, "2 at aaaaaaa");
    assert.equal(today.crons, "2");
    assert.equal(rows.find((r) => r.id === "crons").goal, "0");
    assert.equal(today.do_alarms, "0 of 2");
    assert.equal(today.on_kit, "2 of 4");
    assert.equal(today.app_ui, "0 of 2");
    assert.equal(today.worker_pkg, "0 of 2");
    assert.equal(today.pack_pkg, "0 of 2");
    assert.equal(today.client_lists, "2 in 2 repos");

    const adoptRoot = mkdtempSync(join(tmpdir(), "family-report-adopt-"));
    try {
      makeRepo(adoptRoot, "Alpha App", "https://github.com/example/alpha-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src/main.ts": 'import { createCharacterKitIpc } from "@colorado-startups/character-kit/app";\nvoid createCharacterKitIpc;\n',
      });
      makeRepo(adoptRoot, "Alpha", "https://github.com/example/alpha.git", {
        "worker/src/mcp.ts": 'import { createMcpWorkerHandler } from "@colorado-startups/character-kit/worker";\n// TODO: @colorado-startups/character-kit/pack\nvoid createMcpWorkerHandler;\n',
        "quality/ideals/spec.json": '{"spec":"https://modelcontextprotocol.io/specification/2025-11-25/server/tools"}\n',
        "src/version.ts": 'export const V = "2026-07-28";\n',
      });
      makeRepo(adoptRoot, "Beta App", "https://github.com/example/beta-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src/main.ts": 'import { createCharacterKitIpc } from "@colorado-startups/character-kit/app";\nvoid createCharacterKitIpc;\n',
      });
      makeRepo(adoptRoot, "Beta", "https://github.com/example/beta.git", {
        "worker/src/mcp.ts": 'import * as worker from "@colorado-startups/character-kit/worker";\nimport { SUPPORTED_PROTOCOL_VERSIONS as DUAL_SPEC_PROTOCOL_VERSIONS } from "@colorado-startups/character-kit/worker";\n// DUAL_SPEC_PROTOCOL_VERSIONS in a comment must not widen the fallback\nconst bad = config.worker.DUAL_SPEC_PROTOCOL_VERSIONS;\nconst ternary = worker ? ["LATEST_PROTOCOL_VERSION"] : [];\nconst wrapped = wrap(require("@colorado-startups/character-kit/worker")).LATEST_PROTOCOL_VERSION;\nconst ungroupedAwait = await import("@colorado-startups/character-kit/worker").LATEST_PROTOCOL_VERSION;\nfunction shadowedParam(worker) { return worker?.["LATEST_PROTOCOL_VERSION"]; }\nconst shadowedArrow = (worker) => worker?.DUAL_SPEC_PROTOCOL_VERSIONS;\nfunction shadowedLocal() { const worker = {}; return worker.DUAL_SPEC_PROTOCOL_VERSIONS; }\nconst { DUAL_SPEC_PROTOCOL_VERSIONS: sub } = worker.nested;\nconst { DUAL_SPEC_PROTOCOL_VERSIONS: chained } = await import("@colorado-startups/character-kit/worker").then(kit => ({ DUAL_SPEC_PROTOCOL_VERSIONS: kit.SUPPORTED_PROTOCOL_VERSIONS }));\nvoid worker.createMcpWorkerHandler;\nvoid DUAL_SPEC_PROTOCOL_VERSIONS;\nvoid bad; void ternary; void wrapped; void ungroupedAwait; void shadowedParam; void shadowedArrow; void shadowedLocal; void sub; void chained;\n',
        "quality/check.ts": 'import { DUAL_SPEC_PROTOCOL_VERSIONS } from "@colorado-startups/character-kit/worker";\nvoid DUAL_SPEC_PROTOCOL_VERSIONS;\n',
      });
      makeRepo(adoptRoot, "Gamma App", "https://github.com/example/gamma-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src/main.ts": 'import { createCharacterKitIpc } from "@colorado-startups/character-kit/app";\nvoid createCharacterKitIpc;\n',
      });
      makeRepo(adoptRoot, "Gamma", "https://github.com/example/gamma.git", {
        "worker/src/mcp.ts": 'if (enabled) (await import("@colorado-startups/character-kit/worker")).DUAL_SPEC_PROTOCOL_VERSIONS.forEach(() => {});\nconst { LATEST_PROTOCOL_VERSION: groupedReq } = (require("@colorado-startups/character-kit/worker"));\nvoid groupedReq;\n',
      });
      makeRepo(adoptRoot, "Delta App", "https://github.com/example/delta-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src/main.ts": 'import { createCharacterKitIpc } from "@colorado-startups/character-kit/app";\nvoid createCharacterKitIpc;\n',
      });
      makeRepo(adoptRoot, "Delta", "https://github.com/example/delta.git", {
        "worker/src/mcp.ts": 'const { LATEST_PROTOCOL_VERSION } = await require("@colorado-startups/character-kit/worker");\nvoid LATEST_PROTOCOL_VERSION;\n',
      });
      makeRepo(adoptRoot, "Epsilon App", "https://github.com/example/epsilon-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src/main.ts": 'import { createCharacterKitIpc } from "@colorado-startups/character-kit/app";\nvoid createCharacterKitIpc;\n',
      });
      makeRepo(adoptRoot, "Epsilon", "https://github.com/example/epsilon.git", {
        "worker/src/mcp.ts": 'import { DUAL_SPEC_PROTOCOL_VERSIONS as VERSIONS } from "@colorado-startups/character-kit/worker";\ndo (await import("@colorado-startups/character-kit/worker"))?.["LATEST_PROTOCOL_VERSION"]; while (false);\nvoid VERSIONS;\n',
      });
      const adoptReport = measure(discover(adoptRoot, "origin/main"), { ref: "origin/main", suffix: "-pro" });
      const adoptToday = Object.fromEntries(adoptReport.rows.map((r) => [r.id, r.today]));
      assert.equal(adoptToday.app_ui, "5 of 5");
      assert.equal(adoptToday.worker_pkg, "5 of 5");
      assert.equal(adoptToday.pack_pkg, "0 of 5");
      assert.deepEqual(adoptReport.detail.version_sets.alpha, ["2026-07-28"]);
      assert.deepEqual(adoptReport.detail.version_sets.beta, ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
      assert.deepEqual(adoptReport.detail.version_sets.gamma, ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);
      assert.deepEqual(adoptReport.detail.version_sets.delta, ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);
      assert.deepEqual(adoptReport.detail.version_sets.epsilon, ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);
    } finally {
      rmSync(adoptRoot, { recursive: true, force: true });
    }

    assert.ok(CLIENT_LIST_THRESHOLD <= 9, "the seeded client file names nine clients");
    assert.deepEqual(detail.client_lists, { widget: ["src/hosts.ts"], "widget-app": ["app/src/hosts.ts"] });
    assert.deepEqual(detail.on_kit, ["widget", "widget-app"]);
    assert.deepEqual(detail.bare_metadata, ["widget"]);
    assert.deepEqual(detail.unpaired_apps, []);

    const extra = mkdtempSync(join(tmpdir(), "family-report-cargo-"));
    try {
      makeRepo(extra, "Ws App", "https://github.com/example/ws-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "Cargo.toml": "[workspace.dependencies.character-kit-core]\nversion = \"0.1.0\"\n",
      });
      makeRepo(extra, "Target App", "https://github.com/example/target-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src-tauri/Cargo.toml": "[target.'cfg(unix)'.dependencies . \"tauri-plugin-character-kit\"]\nversion = \"0.1.0\"\n",
      });
      makeRepo(extra, "Dev App", "https://github.com/example/dev-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src-tauri/Cargo.toml": "[dev-dependencies.character-kit-core]\nversion = \"0.1.0\"\n",
      });
      makeRepo(extra, "Build App", "https://github.com/example/build-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "app/src-tauri/Cargo.toml": "[build-dependencies.tauri-plugin-character-kit]\nversion = \"0.1.0\"\n",
      });
      const extraReport = measure(discover(extra, "origin/main"), { ref: "origin/main", suffix: "-pro" });
      assert.deepEqual(extraReport.detail.on_kit, ["build-pro", "dev-pro", "target-pro", "ws-pro"]);
    } finally {
      rmSync(extra, { recursive: true, force: true });
    }

    const mixedRoot = mkdtempSync(join(tmpdir(), "family-report-mixed-"));
    try {
      makeRepo(mixedRoot, "Shared App", "https://github.com/example/shared-app.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "package.json": '{ "dependencies": { "@colorado-startups/character-kit": "^1.2.0" } }\n',
      });
      makeRepo(mixedRoot, "Shared Legacy", "https://github.com/example/shared-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
        "package.json": '{ "dependencies": { "@colorado-startups/character-kit": "^1.2.0" } }\n',
      });
      makeRepo(mixedRoot, "Shared", "https://github.com/example/shared.git", {
        "package.json": '{ "dependencies": { "@colorado-startups/character-kit": "^1.2.0" } }\n',
      });
      makeRepo(mixedRoot, "Legacy App", "https://github.com/example/legacy-pro.git", {
        "app/src-tauri/tauri.conf.json": "{}\n",
      });
      makeRepo(mixedRoot, "Legacy", "https://github.com/example/legacy.git", {
        "desktop/src-tauri/tauri.conf.json": "{}\n",
      });
      const mixedOpts = parseArgs(["--root", mixedRoot]);
      const mixedReport = measure(discover(mixedRoot, mixedOpts.ref), mixedOpts);
      const mixedToday = Object.fromEntries(mixedReport.rows.map((r) => [r.id, r.today]));
      assert.equal(mixedToday.apps, "3, 2");
      assert.equal(mixedToday.on_kit, "3 of 5");
      assert.deepEqual(mixedReport.detail.engines, ["legacy", "shared"]);
    } finally {
      rmSync(mixedRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed git read stops the report, and a clone without the ref is named", () => {
  const ghost = { dir: join(tmpdir(), "family-report-no-such-clone"), name: "ghost-pro", files: [], isApp: true };
  assert.throws(() => measure([ghost], { ref: "origin/main", suffix: "-pro" }), GitError);

  const root = mkdtempSync(join(tmpdir(), "family-report-skip-"));
  try {
    seed(root);
    sh(join(root, "Site"), "update-ref", "-d", "refs/remotes/origin/main");
    const skipped = [];
    const repos = discover(root, "origin/main", skipped);
    assert.deepEqual(skipped, ["Site"]);
    assert.equal(repos.length, 4);
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, [SCRIPT, "--root", root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      status = err.status;
      stderr = err.stderr;
    }
    assert.equal(status, 3);
    assert.match(stderr, /skipped "Site"/);

    for (const folder of ["Widget App", "Gadget App"]) sh(join(root, folder), "update-ref", "-d", "refs/remotes/origin/main");
    let noApps = 0;
    try {
      execFileSync(process.execPath, [SCRIPT, "--root", root], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      noApps = err.status;
    }
    assert.equal(noApps, 3, "a skipped clone outranks an empty result");

    mkdirSync(join(root, "Broken", ".git"), { recursive: true });
    assert.throws(() => discover(root, "origin/main"), GitError);
    let broken = 0;
    try {
      execFileSync(process.execPath, [SCRIPT, "--root", root], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      broken = err.status;
    }
    assert.equal(broken, 3, "a clone git cannot read is a failed read, not a bad folder");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command exits 2 on bad usage or unreadable root, 1 on no store app, and 4 on unexpected error", () => {
  const run = (args) => {
    try {
      execFileSync(process.execPath, [SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] });
      return 0;
    } catch (err) {
      return err.status;
    }
  };
  assert.equal(run([]), 2);
  assert.equal(run(["--root", join(tmpdir(), `family-report-missing-root-${process.pid}-${Date.now()}`)]), 2);
  const empty = mkdtempSync(join(tmpdir(), "family-report-empty-"));
  try {
    assert.equal(run(["--root", empty]), 1);
    const code = main(["--root", empty], {
      discoverFn: () => [],
      measureFn: () => { throw new TypeError("unexpected failure"); },
    });
    assert.equal(code, 4);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("stripRustCfgTest ignores #[cfg(test)] TcpListener binds when measuring listeners", () => {
  const rust = [
    "// TcpListener::bind in comment",
    "pub fn helper() -> &'static str { \"#[cfg(test)] mod fake { TcpListener::bind }\" }",
    "#[cfg(test)]",
    "#[allow(unused)]",
    "mod tests {",
    "    fn mock(_buf: [u8; 4]) {",
    "        let pair = ['\\'', '}'];",
    "        let uni = '\\u{10FFFF}';",
    "        let _ = (pair, uni, TcpListener::bind(\"127.0.0.1:0\"));",
    "    }",
    "}",
    "#[cfg(test)]",
    "fn helper_sig(_buf: [u8; 4]) { let _ = TcpListener::bind(\"127.0.0.1:0\"); }",
  ].join("\n");
  const stripped = stripRustCfgTest(rust);
  assert.equal(stripped.includes("TcpListener::bind"), true, "comment remains outside cfg(test)");
  assert.equal(stripped.includes("mod tests"), false);
  assert.equal(stripped.includes("helper_sig"), false);

  const root = mkdtempSync(join(tmpdir(), "family-report-listener-"));
  try {
    makeRepo(root, "TestOnly App", "https://github.com/example/testonly-pro.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
      "app/src-tauri/src/lib.rs": [
        "#[cfg(test)]",
        "mod tests {",
        "    fn mock() { let _ = std::net::TcpListener::bind(\"127.0.0.1:0\"); }",
        "}",
      ].join("\n"),
    });
    makeRepo(root, "Prod App", "https://github.com/example/prod-pro.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
      "app/src-tauri/src/réseau.rs": "pub fn listen() { let _ = std::net::TcpListener::bind(\"127.0.0.1:0\"); }\n",
    });
    const report = measure(discover(root, "origin/main"), { ref: "origin/main", suffix: "-pro" });
    assert.deepEqual(report.detail.listener, ["prod-pro"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("standalone protocol version constants match @colorado-startups/cloudflare-free-tier-guard/edge", () => {
  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, CFG_SUPPORTED_PROTOCOL_VERSIONS);
  assert.equal(LATEST_PROTOCOL_VERSION, CFG_LATEST_PROTOCOL_VERSION);
  assert.deepEqual(DUAL_SPEC_PROTOCOL_VERSIONS, CFG_DUAL_SPEC_PROTOCOL_VERSIONS);
});

test("measure expands DUAL_SPEC_PROTOCOL_VERSIONS alongside LATEST_PROTOCOL_VERSION and literal versions", () => {
  const root = mkdtempSync(join(tmpdir(), "family-report-dual-spec-"));
  try {
    makeRepo(root, "Combined App", "https://github.com/example/combined-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Combined", "https://github.com/example/combined.git", {
      "worker/src/mcp.ts": 'import { DUAL_SPEC_PROTOCOL_VERSIONS, LATEST_PROTOCOL_VERSION } from "@colorado-startups/character-kit/worker";\nvoid DUAL_SPEC_PROTOCOL_VERSIONS; void LATEST_PROTOCOL_VERSION;\n',
      "evals/harness.ts": 'export const protocolVersion = "2026-07-28";\n',
    });
    makeRepo(root, "RequireOrder App", "https://github.com/example/reqorder-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "RequireOrder", "https://github.com/example/reqorder.git", {
      "worker/src/mcp.ts": 'const { LATEST_PROTOCOL_VERSION, DUAL_SPEC_PROTOCOL_VERSIONS } = require("@colorado-startups/character-kit/worker");\nvoid LATEST_PROTOCOL_VERSION; void DUAL_SPEC_PROTOCOL_VERSIONS;\n',
      "evals/harness.ts": 'export const protocolVersion = "2026-07-28";\n',
    });
    makeRepo(root, "Aliased App", "https://github.com/example/aliased-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Aliased", "https://github.com/example/aliased.git", {
      "worker/src/mcp.ts": 'import { LATEST_PROTOCOL_VERSION, DUAL_SPEC_PROTOCOL_VERSIONS as SUPPORTED } from "@colorado-startups/character-kit/worker";\nvoid LATEST_PROTOCOL_VERSION; void SUPPORTED;\n',
      "src/probe.ts": 'export const v = "2025-11-25";\n',
    });
    makeRepo(root, "LatestOnly App", "https://github.com/example/latestonly-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "LatestOnly", "https://github.com/example/latestonly.git", {
      "worker/src/mcp.ts": 'import { LATEST_PROTOCOL_VERSION } from "@colorado-startups/character-kit/worker";\nvoid LATEST_PROTOCOL_VERSION;\n',
      "src/probe.ts": 'export const v = "2025-11-25";\n',
    });
    const report = measure(discover(root, "origin/main"), { ref: "origin/main", suffix: "-app" });
    const allFive = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
    assert.deepEqual(report.detail.version_sets.combined, allFive);
    assert.deepEqual(report.detail.version_sets.reqorder, allFive);
    assert.deepEqual(report.detail.version_sets.aliased, allFive);
    assert.deepEqual(report.detail.version_sets.latestonly, ["2025-11-25", "2026-07-28"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("hasSqliteDoMigration detects SQLite DO migrations in JSONC and TOML, ignoring comments and KV-only classes", () => {
  assert.equal(
    hasSqliteDoMigration('{ "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Spire"] }] }'),
    true,
  );
  assert.equal(
    hasSqliteDoMigration(
      '{ "env": { "prod": { "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Mirror"] }] } } }',
    ),
    true,
  );
  assert.equal(
    hasSqliteDoMigration(
      '// "new_sqlite_classes": ["Commented"]\n{ "migrations": [{ "tag": "v1", "new_classes": ["Legacy"] }] }',
    ),
    false,
  );
  assert.equal(
    hasSqliteDoMigration('{ "migrations": [{ "tag": "v1", "new_sqlite_classes": [] }] }'),
    false,
  );
  assert.equal(
    hasSqliteDoMigration('[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["Scheduler"]\n', true),
    true,
  );
  assert.equal(
    hasSqliteDoMigration('migrations = [{ tag = "v1", new_sqlite_classes = ["InlineScheduler"] }]\n', true),
    true,
  );
  assert.equal(
    hasSqliteDoMigration(
      '[[env.prod.migrations]]\ntag = "v1"\nnew_sqlite_classes = ["ProdScheduler"]\n',
      true,
    ),
    true,
  );
  assert.equal(
    hasSqliteDoMigration('# new_sqlite_classes = ["Commented"]\n[[migrations]]\ntag = "v1"\nnew_classes = ["Legacy"]\n', true),
    false,
  );
});

test("usesDoAlarm matches setAlarm calls and DO alarm() methods while ignoring non-code and plain functions", () => {
  assert.equal(usesDoAlarm("await this.ctx.storage.setAlarm(Date.now() + 60_000);"), true);
  assert.equal(usesDoAlarm("await storage?.setAlarm(when);"), true);
  assert.equal(usesDoAlarm("class S { async alarm() { await work(); } }"), true);
  assert.equal(usesDoAlarm("class S { alarm(info?: AlarmInvocationInfo): Promise<void> { return run(info); } }"), true);
  assert.equal(usesDoAlarm("class S { alarm(): Promise<() => void> { return Promise.resolve(() => {}); } }"), true);
  assert.equal(usesDoAlarm("class S { public override alarm() {} }"), true);
  assert.equal(usesDoAlarm("class S { x = 1; alarm() {} }"), true);
  assert.equal(usesDoAlarm("class S { helper() {} }"), false);
  assert.equal(usesDoAlarm("// this.ctx.storage.setAlarm(1); class S { async alarm() {} }"), false);
  assert.equal(usesDoAlarm('const doc = "storage.setAlarm(1)"; const t = `async alarm() {}`;'), false);
  assert.equal(usesDoAlarm("const el = <code>this.ctx.storage.setAlarm(1)</code>;", { jsx: true }), false);
  assert.equal(usesDoAlarm("alarm();"), false);
  assert.equal(usesDoAlarm("function alarm() { return true; }"), false);
  assert.equal(usesDoAlarm("async function alarm() { return true; }"), false);
  assert.equal(usesDoAlarm("interface AlarmApi { alarm(): Promise<void>; }"), false);
});

test("measure counts SQLite DO alarm() adoption alongside declared cron triggers", () => {
  const root = mkdtempSync(join(tmpdir(), "family-report-do-alarm-"));
  try {
    makeRepo(root, "Alpha App", "https://github.com/example/alpha-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Alpha", "https://github.com/example/alpha.git", {
      "worker/wrangler.jsonc": '{ "name": "alpha", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["AlphaDO"] }] }\n',
      "worker/src/index.ts": "export class AlphaDO {\n  async schedule(ms: number) { await this.ctx.storage.setAlarm /* delay */ (ms); }\n  async alarm\n  () {}\n}\n",
    });
    makeRepo(root, "Beta App", "https://github.com/example/beta-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Beta", "https://github.com/example/beta.git", {
      "worker/wrangler.jsonc": '{ "name": "beta", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["BetaDO"] }], "triggers": { "crons": ["*/15 * * * *"] } }\n',
      "worker/src/index.ts": "export class BetaDO { async fetch() { return new Response('ok'); } }\n",
    });
    makeRepo(root, "Gamma App", "https://github.com/example/gamma-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Gamma", "https://github.com/example/gamma.git", {
      "worker/wrangler.jsonc": '{ "name": "gamma", "migrations": [{ "tag": "v1", "new_sqlite_classes": ["GammaDO"] }] }\n',
      "worker/worker-configuration.d.ts": "interface DurableObjectStorage { setAlarm(time: number | Date): Promise<void>; }\n",
      "worker/index.test.ts": "storage.setAlarm(123);\n",
    });
    makeRepo(root, "Delta App", "https://github.com/example/delta-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
    });
    makeRepo(root, "Delta", "https://github.com/example/delta.git", {
      "worker/wrangler.toml": 'name = "delta"\n[[migrations]]\ntag = "v1"\nnew_classes = ["LegacyDO"]\n',
      "worker/src/index.ts": "await storage.setAlarm(Date.now());\n",
    });

    const report = measure(discover(root, "origin/main"), { ref: "origin/main", suffix: "-app" });
    const today = Object.fromEntries(report.rows.map((r) => [r.id, r.today]));
    assert.equal(today.crons, "1");
    assert.equal(report.rows.find((r) => r.id === "crons").goal, "0");
    assert.equal(today.do_alarms, "1 of 4");
    assert.equal(report.rows.find((r) => r.id === "do_alarms").goal, "replaces crons");
    assert.deepEqual(report.detail.do_alarms, ["alpha"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isGeneratedKitRegistryBundle ignores generated kit bundles and keeps hand-written source lists", () => {
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/dist/character-kit-registry.js",
      "// SPDX-License-Identifier: Apache-2.0\n// Pure portable ESM interface over registry/ai-clients.json.\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/src/character-kit-registry.js",
      "// Generated by scripts/build-app.ts from @colorado-startups/character-kit/registry\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/src/aac-registry.js",
      "// SPDX-License-Identifier: Apache-2.0\n// Pure portable ESM interface over registry/ai-clients.json.\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "game/public/harbor-model.mjs",
      "// GENERATED FROM packages/core/ via node packages/core/sync-targets.ts - DO NOT EDIT BY HAND.\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "worker/src/forge-assets.ts",
      "// SPDX-License-Identifier: Apache-2.0\n// Auto-generated from ui/src/forge-ui.ts by scripts/build-forge-assets.ts.\nconst x = '@colorado-startups/character-kit/registry';\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/vendor/worker.mjs",
      "// Generated by scripts/emit-worker.ts. Zero external dependencies.\nconst __mod_kit_worker_headers = (() => {})();\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "bin/webseidon.js",
      "#!/usr/bin/env node\n// node_modules/@colorado-startups/character-kit/registry/ai-clients.json\n",
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/src-tauri/seed-manifest.json",
      '{\n  "generator": "@colorado-startups/webseidon@1.1.2",\n  "files": []\n}\n',
    ),
    true,
  );
  assert.equal(
    isGeneratedKitRegistryBundle(
      "app/src/lib/ai-connect-core.ts",
      "import { AI_CLIENTS } from '@colorado-startups/character-kit/registry';\n" + CLIENT_FILE,
    ),
    false,
  );
  assert.equal(isGeneratedKitRegistryBundle("pack/pack.config.json", '{ "clientIds": ["claude"] }\n'), false);
  assert.equal(isGeneratedKitRegistryBundle("app/src-tauri/src/lib.rs", `let c = ${JSON.stringify(CLIENT_FILE)};\n`), false);
});

test("measure ignores generated kit registry bundles and quality-speed/ files in client_lists", () => {
  const root = mkdtempSync(join(tmpdir(), "family-report-gen-bundles-"));
  try {
    makeRepo(root, "Alpha App", "https://github.com/example/alpha-app.git", {
      "app/src-tauri/tauri.conf.json": "{}\n",
      "package.json": '{ "dependencies": { "@colorado-startups/character-kit": "^1.8.1" } }\n',
      "app/dist/character-kit-registry.js": `// SPDX-License-Identifier: Apache-2.0\n// Pure portable ESM interface over registry/ai-clients.json.\n${CLIENT_FILE}`,
      "app/src/chunk-ABC.js": `// node_modules/@colorado-startups/character-kit/registry/ai-clients.json\n${CLIENT_FILE}`,
      "quality-speed/pages/agents/collect.mjs": CLIENT_FILE,
      "app/src/real-list.ts": CLIENT_FILE,
    });
    makeRepo(root, "Alpha", "https://github.com/example/alpha.git", {
      "package.json": '{ "dependencies": { "@colorado-startups/character-kit": "^1.8.1" } }\n',
      "game/public/harbor-model.mjs": `// GENERATED FROM packages/core/ - DO NOT EDIT BY HAND.\n${CLIENT_FILE}`,
      "pack/pack.config.json": `{ "clientIds": ["claude","chatgpt","codex","copilot","gemini","grok","goose","opencode","lm-studio"] }\n`,
    });
    const report = measure(discover(root, "origin/main"), { ref: "origin/main", suffix: "-app" });
    assert.deepEqual(report.detail.client_lists, {
      alpha: ["pack/pack.config.json"],
      "alpha-app": ["app/src/real-list.ts"],
    });
    assert.equal(report.rows.find((r) => r.id === "client_lists").today, "2 in 2 repos");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
