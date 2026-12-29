#!/usr/bin/env node
/**
 * family-report.mjs: the counts the kit is meant to move, read from a folder of clones.
 *
 *   node tools/family-report.mjs --root DIR [--ref origin/main] [--suffix -app] [--json]
 *
 * Without --suffix, apps ending in -app pair first, falling back to legacy -pro.
 *
 * It reads each clone at one ref with git, never the working tree, so an uncommitted change does not count.
 * A store app is a repo that holds app/src-tauri/tauri.conf.json. Its engine is the repo whose name is the
 * store app's name minus the suffix. README.md, "Family report", says how each measure is counted.
 *
 * Exit 0 the report printed, 1 no store app was found under the root, 2 usage error,
 * 3 a git call failed or a clone lacks the ref, so the counts are not the whole family. 3 wins over 1.
 * 4 unexpected error while measuring, so counts could not be produced.
 * Standard library only. Node 20 or newer.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// Keep standalone family-report runnable without node_modules on fresh clones; parity-tested in tools/family-report.test.mjs.
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);
export const LATEST_PROTOCOL_VERSION = "2026-07-28";
export const DUAL_SPEC_PROTOCOL_VERSIONS = Object.freeze([
  LATEST_PROTOCOL_VERSION,
  ...SUPPORTED_PROTOCOL_VERSIONS,
]);

/** AI clients a list would name. Each value is a case-insensitive extended regex. */
export const CLIENTS = {
  claude: "claude",
  chatgpt: "chatgpt",
  codex: "codex",
  copilot: "copilot",
  gemini: "gemini",
  antigravity: "antigravity",
  grok: "grok",
  windsurf: "windsurf",
  devin: "devin",
  goose: "goose",
  opencode: "opencode",
  "lm-studio": "lm[ _-]?studio",
  anythingllm: "anythingllm",
  ollama: "ollama",
};
/** A file that names this many of CLIENTS carries its own client list. */
export const CLIENT_LIST_THRESHOLD = 8;
/** MCP protocol revisions an engine can name. */
export const MCP_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
const KIT_SUPPORTED_VERSIONS = [...SUPPORTED_PROTOCOL_VERSIONS].sort();
const KIT_DUAL_SPEC_VERSIONS = [...DUAL_SPEC_PROTOCOL_VERSIONS].sort();
const DUAL_SPEC_EXPORTS = new Set(["DUAL_SPEC_PROTOCOL_VERSIONS", "LATEST_PROTOCOL_VERSION"]);

const NATIVE = [":(glob)app/src-tauri/src/**/*.rs"];
const SOURCE = [
  "*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.rs", "*.json", "*.jsonc",
  ":(exclude)*test*", ":(exclude)*node_modules*", ":(exclude)*package-lock.json", ":(exclude)docs/*",
];
const VERSION_SOURCE = [...SOURCE, ":(exclude)quality/*", ":(exclude)quality-speed/*"];
const CLIENT_LIST_SOURCE = [...SOURCE, ":(exclude)quality/*", ":(exclude)quality-speed/*"];
const JS_TS_SOURCE = [
  "*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.jsx",
  ":(exclude)*test*", ":(exclude)*node_modules*", ":(exclude)dist/*", ":(exclude)target/*", ":(exclude)docs/*",
];
const VERSION_JS_TS_SOURCE = [...JS_TS_SOURCE, ":(exclude)quality/*", ":(exclude)quality-speed/*"];
const DO_ALARM_JS_TS_SOURCE = [...VERSION_JS_TS_SOURCE, ":(exclude)*.d.ts"];
/** A path literal for the engine's own authorize route. Another service's full URL does not match. */
const AUTHORIZE_ROUTE = "[\"'`}]/(oauth/)?authorize";
/** A live call of the shared CI workflow. A commented-out line does not match. */
const CI_CALL = "^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/\\.github/workflows/ci-standard\\.yml@[0-9a-f]{40}";
/** A dependency on the kit: a package.json key, or a Cargo.toml key or dependency table header. A mention in a description does not match. */
const KIT_DEPENDENCY = [
  "\"(@[A-Za-z0-9_.-]+/)?character-kit\"[[:space:]]*:",
  "^[[:space:]]*[\"']?(character-kit-core|tauri-plugin-character-kit)[\"']?[[:space:]]*(\\.[[:space:]]*[\"']?[A-Za-z0-9_-]+[\"']?[[:space:]]*)?=",
  "^[[:space:]]*\\[[[:space:]]*(workspace[[:space:]]*\\.[[:space:]]*|target[[:space:]]*\\.[[:space:]]*[^]]+[[:space:]]*\\.[[:space:]]*)?((dev|build)-)?dependencies[[:space:]]*\\.[[:space:]]*[\"']?(character-kit-core|tauri-plugin-character-kit)[\"']?[[:space:]]*\\]([[:space:]]*(#.*)?)?$",
].join("|");

// ---------- pure helpers ----------

/** Non-empty lines of a git output. */
export function lines(text) {
  return text ? text.split("\n").filter(Boolean) : [];
}

/** "REF:path" to "path", as git grep -l prints it for a ref. */
export function stripRef(line, ref) {
  return line.startsWith(`${ref}:`) ? line.slice(ref.length + 1) : line;
}

/** The sum of the counts git grep -c prints, one "REF:path:count" per line. */
export function sumCounts(text) {
  let total = 0;
  for (const line of lines(text)) {
    const m = /:(\d+)$/.exec(line);
    if (m) total += Number(m[1]);
  }
  return total;
}

/** The repo name at the end of a remote URL, https or ssh. */
export function repoNameFromRemote(url) {
  const m = /[/:]([^/:]+?)(?:\.git)?\/?$/.exec((url ?? "").trim());
  return m ? m[1] : "";
}

/** Default store repo suffixes ordered newest-first so mixed families pair completely. */
export const DEFAULT_SUFFIXES = ["-app", "-pro"];

/** Each store app with its engine: the repo named like the app minus the suffix, or null. */
export function pairEngines(repos, suffix) {
  const byName = new Map(repos.map((r) => [r.name, r]));
  const suffixes = Array.isArray(suffix) ? suffix : [suffix].filter(Boolean);
  return repos
    .filter((r) => r.isApp)
    .map((app) => {
      let engine = null;
      for (const sfx of suffixes) {
        if (!app.name.endsWith(sfx)) continue;
        const candidate = byName.get(app.name.slice(0, -sfx.length)) ?? null;
        if (candidate && !candidate.isApp) {
          engine = candidate;
          break;
        }
      }
      return { app, engine };
    });
}

/** Function names under a #[tauri::command] attribute, from git grep -h -A output. */
export function commandNames(text) {
  const names = [];
  const FN = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/;
  let pending = false;
  for (const line of (text ?? "").split("\n")) {
    const at = line.indexOf("#[tauri::command");
    // The fn can sit on the attribute's own line, so only the text after the attribute is read there.
    const m = FN.exec(at >= 0 ? line.slice(at) : pending ? line : "");
    if (m) names.push(m[1]);
    pending = m ? false : at >= 0 || pending;
  }
  return names;
}

/** Paths that at least `threshold` clients' hit lists name. */
export function clientListFiles(hitsByClient, threshold) {
  const seen = new Map();
  for (const paths of Object.values(hitsByClient)) {
    for (const p of new Set(paths)) seen.set(p, (seen.get(p) ?? 0) + 1);
  }
  return [...seen].filter(([, n]) => n >= threshold).map(([p]) => p).sort();
}

/**
 * Returns `true` when `content` is a generated bundle or manifest inlining the kit's registry
 * (not a hand-written duplicate AI-client list).
 */
export function isGeneratedKitRegistryBundle(filePath, content) {
  const header = content.slice(0, 4096);
  const body = header.replace(/^(?:#![^\n]*\n\s*)?(?:\/\/\s*SPDX-License-Identifier:[^\n]*\n\s*)?/, "");
  if (/(^|\/)(?:character-kit-registry\.m?js|aac-registry\.m?js)$/.test(filePath)) {
    return (
      header.includes("Pure portable ESM interface over registry/ai-clients.json") ||
      header.includes("@colorado-startups/character-kit/registry")
    );
  }
  if (/^\/\/\s*GENERATED FROM\b[^\n]*DO NOT EDIT BY HAND/i.test(body)) {
    return true;
  }
  if (
    /^\/\/\s*(?:Auto-)?Generated\b[^\n]*(?:scripts\/|@colorado-startups\/character-kit)/i.test(body) &&
    (content.includes("@colorado-startups/character-kit") ||
      content.includes("__mod_kit_") ||
      content.includes("registry/ai-clients.json"))
  ) {
    return true;
  }
  if (/^\/\/ node_modules\/@colorado-startups\/(?:character-kit|ai-application-connectors)\//m.test(content)) {
    return true;
  }
  if (filePath.endsWith(".json") && /^\s*\{\s*"generator"\s*:\s*"@colorado-startups\//.test(header)) {
    return true;
  }
  return false;
}

/** The sorted, de-duplicated version strings in a git grep -o output. */
export function versionSet(text) {
  return [...new Set(lines(text))].sort();
}

/** How many different sets a list of sets holds. An empty set counts as one. */
export function distinctSets(sets) {
  return new Set(sets.map((s) => s.join(","))).size;
}

/**
 * A Worker config with its comments blanked. Strings are skipped whole, so a route such as
 * "example.com/*" opens no comment and a "#" or "//" inside a string ends nothing.
 */
export function stripComments(text, isToml = false) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || (isToml && c === "'")) {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += c === '"' && text[j] === "\\" ? 2 : 1;
      j = Math.min(j + 1, text.length);
      out += text.slice(i, j);
      i = j;
    } else if (isToml ? c === "#" : text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (!isToml && text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function stripJsonTrailingCommas(cleaned) {
  let out = "";
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < cleaned.length && cleaned[j] !== '"') {
        j += cleaned[j] === "\\" ? 2 : 1;
      }
      j = Math.min(j + 1, cleaned.length);
      out += cleaned.slice(i, j);
      i = j;
      continue;
    }
    if (ch === ",") {
      let k = i + 1;
      while (k < cleaned.length && /\s/.test(cleaned[k])) k++;
      if (cleaned[k] === "}" || cleaned[k] === "]") {
        i++;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function regexCronFallback(cleaned) {
  let max = 0;
  for (const m of cleaned.matchAll(/(?:"crons"|\bcrons)\s*[:=]\s*\[([\s\S]*?)\]/g)) {
    const count = (m[1].match(/"[^"]*"|'[^']*'/g) ?? []).length;
    if (count > max) max = count;
  }
  return max;
}

function resolveWorkerName(rootName, envKey, explicit) {
  return explicit || `${rootName}-${envKey}`;
}

function extractTomlCrons(body) {
  let max = 0;
  for (const m of body.matchAll(/(?:^|\n)\s*(?:triggers\s*\.\s*)?crons\s*=\s*\[([\s\S]*?)\]/g)) {
    const count = (m[1].match(/"[^"]*"|'[^']*'/g) ?? []).length;
    if (count > max) max = count;
  }
  for (const tm of body.matchAll(/(?:^|\n)\s*triggers\s*=\s*\{([^}]*)\}/g)) {
    for (const cm of tm[1].matchAll(/\bcrons\s*=\s*\[([\s\S]*?)\]/g)) {
      const count = (cm[1].match(/"[^"]*"|'[^']*'/g) ?? []).length;
      if (count > max) max = count;
    }
  }
  return max;
}

function parseTomlWorkers(cleaned) {
  const workers = new Map();
  const rootNameMatch = /(?:^|\n)\s*name\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/.exec(cleaned.split(/\n\s*\[/)[0] ?? "");
  const rootName = (rootNameMatch?.[1] ?? rootNameMatch?.[2] ?? "").trim() || "__root__";
  const recordCron = (workerName, cronsLen) => {
    const prev = workers.get(workerName) ?? 0;
    if (cronsLen > prev) workers.set(workerName, cronsLen);
  };

  let section = "";
  const sectionBody = [];
  const sections = [];
  for (const line of cleaned.split("\n")) {
    const secMatch = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (secMatch) {
      sections.push({ name: section, body: sectionBody.join("\n") });
      section = secMatch[1].trim();
      sectionBody.length = 0;
    } else {
      sectionBody.push(line);
    }
  }
  sections.push({ name: section, body: sectionBody.join("\n") });

  const envWorkerNames = new Map();
  for (const sec of sections) {
    const m = /^env\.([^.]+)$/.exec(sec.name);
    if (!m) continue;
    const nm = /(?:^|\n)\s*name\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)')/.exec(sec.body);
    if (nm) envWorkerNames.set(m[1], (nm[1] ?? nm[2] ?? "").trim());
  }

  for (const sec of sections) {
    const count = extractTomlCrons(sec.body);
    if (count === 0) continue;
    if (!sec.name || sec.name === "triggers") {
      recordCron(rootName, count);
    } else {
      const em = /^env\.([^.]+)(?:\.triggers)?$/.exec(sec.name);
      if (em) {
        const envKey = em[1];
        const workerName = resolveWorkerName(rootName, envKey, envWorkerNames.get(envKey) ?? "");
        recordCron(workerName, count);
      }
    }
  }
  if (workers.size === 0) return regexCronFallback(cleaned);
  let total = 0;
  for (const count of workers.values()) total += count;
  return total;
}

/**
 * Cron strings in a Worker config, grouped by Worker name so root and `env.production` for the
 * same Worker do not double-count while distinct Workers (or unnamed envs) sum accurately.
 */
export function cronCount(text, isToml = false) {
  const cleaned = stripComments(text, isToml);
  if (isToml) return parseTomlWorkers(cleaned);

  try {
    const parsed = JSON.parse(stripJsonTrailingCommas(cleaned));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rootName = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "__root__";
      const workers = new Map();
      const record = (workerName, crons) => {
        if (!Array.isArray(crons)) return;
        const prev = workers.get(workerName) ?? 0;
        if (crons.length > prev) workers.set(workerName, crons.length);
      };
      record(rootName, parsed.triggers?.crons);
      if (parsed.env && typeof parsed.env === "object" && !Array.isArray(parsed.env)) {
        for (const [envKey, envCfg] of Object.entries(parsed.env)) {
          if (!envCfg || typeof envCfg !== "object") continue;
          const explicit = typeof envCfg.name === "string" && envCfg.name.trim() ? envCfg.name.trim() : "";
          const workerName = resolveWorkerName(rootName, envKey, explicit);
          record(workerName, envCfg.triggers?.crons);
        }
      }
      if (workers.size > 0) {
        let total = 0;
        for (const count of workers.values()) total += count;
        return total;
      }
      return 0;
    }
  } catch {
    // Malformed partial JSONC falls back to block regex max.
  }
  return regexCronFallback(cleaned);
}

function hasNonEmptyStringList(rawList) {
  for (const m of rawList.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    if ((m[1] ?? m[2] ?? "").trim().length > 0) return true;
  }
  return false;
}

/**
 * Returns `true` when a Wrangler config declares at least one SQLite-backed Durable Object class
 * via `migrations[].new_sqlite_classes` (root or under `env.*`), ignoring comments.
 */
export function hasSqliteDoMigration(text, isToml = false) {
  const cleaned = stripComments(text, isToml);
  if (isToml) {
    for (const m of cleaned.matchAll(/(?:^|[\n{,])\s*new_sqlite_classes\s*=\s*\[([\s\S]*?)\]/g)) {
      if (hasNonEmptyStringList(m[1])) return true;
    }
    return false;
  }
  try {
    const parsed = JSON.parse(stripJsonTrailingCommas(cleaned));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const checkMigrations = (list) =>
        Array.isArray(list) &&
        list.some(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            Array.isArray(entry.new_sqlite_classes) &&
            entry.new_sqlite_classes.some((c) => typeof c === "string" && c.trim().length > 0),
        );
      if (checkMigrations(parsed.migrations)) return true;
      if (parsed.env && typeof parsed.env === "object" && !Array.isArray(parsed.env)) {
        for (const envCfg of Object.values(parsed.env)) {
          if (envCfg && typeof envCfg === "object" && checkMigrations(envCfg.migrations)) return true;
        }
      }
      return false;
    }
  } catch {
    // Malformed partial JSONC falls back to key regex scan.
  }
  for (const m of cleaned.matchAll(/"new_sqlite_classes"\s*:\s*\[([\s\S]*?)\]/g)) {
    if (hasNonEmptyStringList(m[1])) return true;
  }
  return false;
}

const ALARM_METHOD_MODIFIERS = new Set(["async", "public", "protected", "private", "override"]);

/**
 * Returns `true` when JS/TS source calls `.setAlarm(` or defines a Durable Object `alarm(...)`
 * method, ignoring comments, strings, templates, regexes, and JSX text.
 */
export function usesDoAlarm(source, { jsx = false } = {}) {
  const tokens = tokenizeJs(source, { jsx });
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.type !== "id") continue;
    const prev = k > 0 ? tokens[k - 1] : null;
    const next = tokens[k + 1] ?? null;
    if (tok.value === "setAlarm" && prev?.type === "p" && prev.value === "." && next?.type === "p" && next.value === "(") {
      return true;
    }
    if (tok.value !== "alarm" || next?.type !== "p" || next.value !== "(") continue;
    const isMethodPrev =
      (prev?.type === "p" && (prev.value === "{" || prev.value === "}" || prev.value === ";")) ||
      (prev?.type === "id" &&
        ALARM_METHOD_MODIFIERS.has(prev.value) &&
        !(k >= 2 && tokens[k - 2]?.type === "p" && tokens[k - 2].value === "."));
    if (!isMethodPrev) continue;
    let parenDepth = 1;
    let j = k + 2;
    while (j < tokens.length && parenDepth > 0) {
      if (tokens[j].type === "p" && tokens[j].value === "(") parenDepth++;
      else if (tokens[j].type === "p" && tokens[j].value === ")") parenDepth--;
      j++;
    }
    if (parenDepth !== 0) continue;
    const afterClose = tokens[j];
    if (afterClose?.type === "p" && afterClose.value === "{") return true;
    if (afterClose?.type === "p" && afterClose.value === ":") {
      let pDepth = 0;
      let bDepth = 0;
      let cDepth = 0;
      let aDepth = 0;
      for (let m = j + 1; m < tokens.length; m++) {
        const cur = tokens[m];
        if (cur.type !== "p") continue;
        if (cur.value === "=" && tokens[m + 1]?.type === "p" && tokens[m + 1].value === ">") {
          m++;
          continue;
        }
        if (cur.value === "(") pDepth++;
        else if (cur.value === ")") pDepth = Math.max(0, pDepth - 1);
        else if (cur.value === "[") bDepth++;
        else if (cur.value === "]") bDepth = Math.max(0, bDepth - 1);
        else if (cur.value === "<") aDepth++;
        else if (cur.value === ">") aDepth = Math.max(0, aDepth - 1);
        else if (cur.value === "{") {
          if (pDepth === 0 && bDepth === 0 && cDepth === 0 && aDepth === 0) return true;
          cDepth++;
        } else if (cur.value === "}") {
          if (cDepth === 0) break;
          cDepth--;
        } else if (cur.value === ";" && pDepth === 0 && bDepth === 0 && cDepth === 0 && aDepth === 0) {
          break;
        }
      }
    }
  }
  return false;
}

const EXPR_KEYWORDS = new Set([
  "return", "throw", "case", "else", "yield", "await", "typeof", "void", "delete", "in", "of", "instanceof", "new", "default",
]);
const CONTROL_HEADER_KEYWORDS = new Set(["if", "while", "for", "with"]);

function canStartExpr(tokens) {
  if (tokens.length === 0) return true;
  const prev = tokens[tokens.length - 1];
  const prevPrev = tokens.length >= 2 ? tokens[tokens.length - 2] : null;
  if (prev.type === "id") {
    if (prevPrev?.type === "p" && prevPrev.value === ".") return false;
    return EXPR_KEYWORDS.has(prev.value);
  }
  if (prev.type !== "p") return false;
  if (prev.value === ")") return Boolean(prev.afterControlHeader);
  if (prev.value === "!") return Boolean(prev.afterNewline) || canStartExpr(tokens.slice(0, -1));
  return !["}", "]", "++", "--"].includes(prev.value);
}

function skipWsAndComments(source, idx) {
  const n = source.length;
  while (idx < n) {
    if (/\s/.test(source[idx])) {
      idx++;
    } else if (source[idx] === "/" && source[idx + 1] === "/") {
      const nl = source.indexOf("\n", idx + 2);
      idx = nl < 0 ? n : nl + 1;
    } else if (source[idx] === "/" && source[idx + 1] === "*") {
      const end = source.indexOf("*/", idx + 2);
      idx = end < 0 ? n : end + 2;
    } else {
      break;
    }
  }
  return idx;
}

function skipJsStringOrTemplate(source, idx) {
  const n = source.length;
  const quote = source[idx++];
  while (idx < n && source[idx] !== quote) {
    if (source[idx] === "\\") idx += 2;
    else if (quote === "`" && source[idx] === "$" && source[idx + 1] === "{") {
      idx += 2;
      let depth = 1;
      while (idx < n && depth > 0) {
        const c = source[idx];
        if (c === "/" && source[idx + 1] === "/") {
          const nl = source.indexOf("\n", idx + 2);
          idx = nl < 0 ? n : nl + 1;
        } else if (c === "/" && source[idx + 1] === "*") {
          const end = source.indexOf("*/", idx + 2);
          idx = end < 0 ? n : end + 2;
        } else if (c === "'" || c === '"' || c === "`") {
          idx = skipJsStringOrTemplate(source, idx);
        } else if (c === "{") {
          depth++;
          idx++;
        } else if (c === "}") {
          depth--;
          idx++;
        } else {
          idx++;
        }
      }
    } else {
      idx++;
    }
  }
  return idx < n && source[idx] === quote ? idx + 1 : idx;
}

function isTsxGenericArrow(source, ltIdx) {
  const n = source.length;
  let j = skipWsAndComments(source, ltIdx + 1);
  // TS allows optional const/in/out modifiers before a type parameter name.
  while (j < n) {
    const modMatch = /^(const|in|out)(?=\s+[A-Za-z_$])/.exec(source.slice(j));
    if (!modMatch) break;
    j = skipWsAndComments(source, j + modMatch[1].length);
  }
  const idMatch = /^[A-Za-z_$][\w$]*/.exec(source.slice(j));
  if (!idMatch) return false;
  j = skipWsAndComments(source, j + idMatch[0].length);
  if (j >= n || !/^(?:,|extends\b|=|>)/.test(source.slice(j))) return false;

  let angleDepth = 1;
  let typeBraceDepth = 0;
  let typeParenDepth = 0;
  let typeBracketDepth = 0;
  j = ltIdx + 1;
  while (j < n && angleDepth > 0) {
    const c = source[j];
    if (c === "/" && source[j + 1] === "/") {
      const nl = source.indexOf("\n", j + 2);
      j = nl < 0 ? n : nl + 1;
    } else if (c === "/" && source[j + 1] === "*") {
      const end = source.indexOf("*/", j + 2);
      j = end < 0 ? n : end + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      j = skipJsStringOrTemplate(source, j);
    } else if (c === "=" && source[j + 1] === ">") {
      j += 2;
    } else if (c === "{") {
      typeBraceDepth++;
      j++;
    } else if (c === "}") {
      typeBraceDepth = Math.max(0, typeBraceDepth - 1);
      j++;
    } else if (c === "(") {
      typeParenDepth++;
      j++;
    } else if (c === ")") {
      typeParenDepth = Math.max(0, typeParenDepth - 1);
      j++;
    } else if (c === "[") {
      typeBracketDepth++;
      j++;
    } else if (c === "]") {
      typeBracketDepth = Math.max(0, typeBracketDepth - 1);
      j++;
    } else if (c === "<") {
      angleDepth++;
      j++;
    } else if (c === ">") {
      angleDepth--;
      j++;
    } else if (c === ";" && typeBraceDepth === 0 && typeParenDepth === 0 && typeBracketDepth === 0) {
      return false;
    } else {
      j++;
    }
  }
  if (angleDepth !== 0) return false;

  j = skipWsAndComments(source, j);
  if (source[j] !== "(") return false;
  j++;
  let parenDepth = 1;
  while (j < n && parenDepth > 0) {
    const c = source[j];
    if (c === "/" && source[j + 1] === "/") {
      const nl = source.indexOf("\n", j + 2);
      j = nl < 0 ? n : nl + 1;
    } else if (c === "/" && source[j + 1] === "*") {
      const end = source.indexOf("*/", j + 2);
      j = end < 0 ? n : end + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      j = skipJsStringOrTemplate(source, j);
    } else if (c === "(") {
      parenDepth++;
      j++;
    } else if (c === ")") {
      parenDepth--;
      j++;
    } else {
      j++;
    }
  }
  if (parenDepth !== 0) return false;

  j = skipWsAndComments(source, j);
  if (source.startsWith("=>", j)) return true;
  if (source[j] !== ":") return false;

  j++;
  let braceDepth = 0;
  let bracketDepth = 0;
  parenDepth = 0;
  angleDepth = 0;
  while (j < n) {
    const c = source[j];
    if (c === "/" && source[j + 1] === "/") {
      const nl = source.indexOf("\n", j + 2);
      j = nl < 0 ? n : nl + 1;
    } else if (c === "/" && source[j + 1] === "*") {
      const end = source.indexOf("*/", j + 2);
      j = end < 0 ? n : end + 2;
    } else if (c === "'" || c === '"' || c === "`") {
      j = skipJsStringOrTemplate(source, j);
    } else if (c === "=" && source[j + 1] === ">") {
      if (braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && angleDepth === 0) return true;
      j += 2;
    } else if (c === "{") {
      braceDepth++;
      j++;
    } else if (c === "}") {
      if (braceDepth === 0) return false;
      braceDepth--;
      j++;
    } else if (c === "(") {
      parenDepth++;
      j++;
    } else if (c === ")") {
      if (parenDepth === 0) return false;
      parenDepth--;
      j++;
    } else if (c === "[") {
      bracketDepth++;
      j++;
    } else if (c === "]") {
      if (bracketDepth === 0) return false;
      bracketDepth--;
      j++;
    } else if (c === "<" && source[j + 1] === "/" && braceDepth === 0 && parenDepth === 0) {
      return false;
    } else if (c === "<") {
      angleDepth++;
      j++;
    } else if (c === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      j++;
    } else if (c === ";" && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0 && angleDepth === 0) {
      return false;
    } else {
      j++;
    }
  }
  return false;
}

function tokenizeJs(source, { jsx = false } = {}) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  let sawNewline = false;
  const emit = (tok) => {
    tokens.push(tok);
    sawNewline = false;
  };
  // Modes on stack: { kind: "tmpl", braceDepth } | { kind: "jsxOpen", typeArgDepth } | { kind: "jsxText" } | { kind: "jsxExpr", braceDepth }
  const modeStack = [];
  const parenStack = [];
  const topMode = () => modeStack[modeStack.length - 1] ?? null;

  const scanTemplateChunk = () => {
    while (i < n) {
      if (source[i] === "\\") {
        i += 2;
      } else if (source[i] === "`") {
        i++;
        emit({ type: "tmpl", value: "" });
        return;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        i += 2;
        emit({ type: "p", value: "${" });
        modeStack.push({ kind: "tmpl", braceDepth: 1 });
        return;
      } else {
        i++;
      }
    }
    emit({ type: "tmpl", value: "" });
  };

  while (i < n) {
    const mode = topMode();
    if (mode?.kind === "jsxText") {
      const ch = source[i];
      if (ch === "{") {
        i++;
        emit({ type: "p", value: "{" });
        modeStack.push({ kind: "jsxExpr", braceDepth: 1 });
        continue;
      }
      if (ch === "<") {
        if (source[i + 1] === "/") {
          const closeGt = source.indexOf(">", i + 2);
          i = closeGt < 0 ? n : closeGt + 1;
          modeStack.pop();
          emit({ type: "jsx", value: "" });
          continue;
        }
        if (source[i + 1] === ">" || /[A-Za-z_$]/.test(source[i + 1] ?? "")) {
          i++;
          modeStack.push({ kind: "jsxOpen", typeArgDepth: 0 });
          continue;
        }
      }
      i++;
      continue;
    }

    if (mode?.kind === "jsxOpen") {
      const ch = source[i];
      if (mode.typeArgDepth > 0) {
        if (ch === "/" && source[i + 1] === "/") {
          const nl = source.indexOf("\n", i + 2);
          i = nl < 0 ? n : nl + 1;
          continue;
        }
        if (ch === "/" && source[i + 1] === "*") {
          const end = source.indexOf("*/", i + 2);
          i = end < 0 ? n : end + 2;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
          i = skipJsStringOrTemplate(source, i);
          continue;
        }
        if (ch === "=" && source[i + 1] === ">") {
          i += 2;
          continue;
        }
        if (ch === "<") {
          mode.typeArgDepth++;
          i++;
          continue;
        }
        if (ch === ">") {
          mode.typeArgDepth--;
          i++;
          continue;
        }
        i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === "/") {
        const nl = source.indexOf("\n", i + 2);
        i = nl < 0 ? n : nl + 1;
        continue;
      }
      if (ch === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
        continue;
      }
      if (ch === "<") {
        mode.typeArgDepth = 1;
        i++;
        continue;
      }
      if (ch === "/" && source[i + 1] === ">") {
        i += 2;
        modeStack.pop();
        emit({ type: "jsx", value: "" });
        continue;
      }
      if (ch === ">") {
        i++;
        modeStack.pop();
        modeStack.push({ kind: "jsxText" });
        continue;
      }
      if (ch === "{") {
        i++;
        emit({ type: "p", value: "{" });
        modeStack.push({ kind: "jsxExpr", braceDepth: 1 });
        continue;
      }
      if (ch === "'" || ch === '"') {
        // Quoted JSX attributes span lines and do not treat backslashes as escapes.
        i++;
        while (i < n && source[i] !== ch) i++;
        if (i < n && source[i] === ch) i++;
        continue;
      }
      i++;
      continue;
    }

    const ch = source[i];
    if (/\s/.test(ch)) {
      if (ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029") sawNewline = true;
      i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      sawNewline = true;
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const commentBody = source.slice(i + 2, end < 0 ? n : end);
      if (/[\n\r\u2028\u2029]/.test(commentBody)) sawNewline = true;
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (ch === "/" && canStartExpr(tokens)) {
      // Regex literal: respect escapes and [...] character classes, and backtrack if unclosed on this line.
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < n && source[j] !== "\n") {
        if (source[j] === "\\") {
          j += 2;
          continue;
        }
        if (source[j] === "[" && !inClass) inClass = true;
        else if (source[j] === "]" && inClass) inClass = false;
        else if (source[j] === "/" && !inClass) {
          j++;
          while (j < n && /[a-z]/i.test(source[j])) j++;
          closed = true;
          break;
        }
        j++;
      }
      if (closed) {
        emit({ type: "re", value: source.slice(i, j) });
        i = j;
        continue;
      }
    }
    if (jsx && ch === "<" && canStartExpr(tokens) && (source[i + 1] === ">" || /[A-Za-z_$]/.test(source[i + 1] ?? ""))) {
      if (source[i + 1] === ">" || !isTsxGenericArrow(source, i)) {
        i++;
        modeStack.push({ kind: "jsxOpen", typeArgDepth: 0 });
        continue;
      }
    }
    if (ch === "'" || ch === '"') {
      let val = "";
      i++;
      while (i < n && source[i] !== ch && source[i] !== "\n") {
        if (source[i] === "\\" && i + 1 < n) {
          val += source[i + 1];
          i += 2;
        } else {
          val += source[i++];
        }
      }
      if (i < n && source[i] === ch) i++;
      emit({ type: "str", value: val });
      continue;
    }
    if (ch === "`") {
      i++;
      scanTemplateChunk();
      continue;
    }
    if (source.startsWith("...", i)) {
      emit({ type: "p", value: "..." });
      i += 3;
      continue;
    }
    if ((ch === "+" && source[i + 1] === "+") || (ch === "-" && source[i + 1] === "-")) {
      emit({ type: "p", value: source.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (mode && (mode.kind === "tmpl" || mode.kind === "jsxExpr")) {
      if (ch === "{") mode.braceDepth++;
      else if (ch === "}") {
        mode.braceDepth--;
        if (mode.braceDepth === 0) {
          modeStack.pop();
          i++;
          if (mode.kind === "tmpl") scanTemplateChunk();
          else emit({ type: "p", value: "}" });
          continue;
        }
      }
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9A-Za-z_.]/.test(source[j])) j++;
      emit({ type: "num", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(source[j])) j++;
      emit({ type: "id", value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "(") {
      const prev = tokens[tokens.length - 1];
      const prev2 = tokens.length >= 2 ? tokens[tokens.length - 2] : null;
      const prev3 = tokens.length >= 3 ? tokens[tokens.length - 3] : null;
      const isDirectHeader =
        prev?.type === "id" &&
        CONTROL_HEADER_KEYWORDS.has(prev.value) &&
        !(prev2?.type === "p" && prev2.value === ".");
      const isForAwait =
        prev?.type === "id" &&
        prev.value === "await" &&
        prev2?.type === "id" &&
        prev2.value === "for" &&
        !(prev3?.type === "p" && prev3.value === ".");
      parenStack.push({ isControlHeader: isDirectHeader || isForAwait });
      emit({ type: "p", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      const meta = parenStack.pop();
      emit({ type: "p", value: ")", afterControlHeader: Boolean(meta?.isControlHeader) });
      i++;
      continue;
    }
    if (ch === "!") {
      emit({ type: "p", value: "!", afterNewline: sawNewline });
      i++;
      continue;
    }
    emit({ type: "p", value: ch });
    i++;
  }
  return tokens;
}

function destructuringDualSpecFlags(tokens, closeBraceIdx) {
  const flags = { dualSpec: false, dualSpecList: false };
  if (closeBraceIdx < 0 || tokens[closeBraceIdx]?.type !== "p" || tokens[closeBraceIdx].value !== "}") return flags;
  let depth = 1;
  let start = closeBraceIdx - 1;
  while (start >= 0 && depth > 0) {
    const t = tokens[start];
    if (t.type === "p" && t.value === "}") depth++;
    else if (t.type === "p" && t.value === "{") depth--;
    if (depth === 0) break;
    start--;
  }
  if (depth !== 0) return flags;
  let inner = 0;
  let atKey = true;
  for (let p = start + 1; p < closeBraceIdx; p++) {
    const t = tokens[p];
    if (t.type === "p") {
      if (t.value === "{" || t.value === "[" || t.value === "(") inner++;
      else if (t.value === "}" || t.value === "]" || t.value === ")") inner = Math.max(0, inner - 1);
      else if (inner === 0 && t.value === ",") atKey = true;
      else if (inner === 0 && t.value === ":") atKey = false;
      continue;
    }
    if (inner === 0 && atKey && (t.type === "id" || t.type === "str")) {
      if (DUAL_SPEC_EXPORTS.has(t.value)) {
        flags.dualSpec = true;
        if (t.value === "DUAL_SPEC_PROTOCOL_VERSIONS") flags.dualSpecList = true;
      }
      atKey = false;
    }
  }
  return flags;
}

const GROUPING_PREFIX_KEYWORDS = new Set([
  "await",
  "return",
  "yield",
  "throw",
  "typeof",
  "void",
  "delete",
  "default",
  "case",
  "do",
  "else",
  "in",
  "of",
  "instanceof",
]);

function memberDualSpecExport(tokens, startIdx) {
  const t0 = tokens[startIdx];
  const t1 = tokens[startIdx + 1];
  const isOptDot = t0?.type === "p" && t0.value === "?" && t1?.type === "p" && t1.value === ".";
  const t2 = tokens[startIdx + 2];
  if (isOptDot) {
    if (t2?.type === "id" && DUAL_SPEC_EXPORTS.has(t2.value)) return t2.value;
    const t3 = tokens[startIdx + 3];
    const t4 = tokens[startIdx + 4];
    if (t2?.type === "p" && t2.value === "[" && t3?.type === "str" && DUAL_SPEC_EXPORTS.has(t3.value) && t4?.type === "p" && t4.value === "]") {
      return t3.value;
    }
    return null;
  }
  if (t0?.type === "p" && t0.value === "." && t1?.type === "id" && DUAL_SPEC_EXPORTS.has(t1.value)) {
    return t1.value;
  }
  if (t0?.type === "p" && t0.value === "[" && t1?.type === "str" && DUAL_SPEC_EXPORTS.has(t1.value) && t2?.type === "p" && t2.value === "]") {
    return t1.value;
  }
  return null;
}

function scanKitSubpathImports(source, subpath, { jsx = false } = {}) {
  const fullSpec = `@colorado-startups/character-kit/${subpath}`;
  const tokens = tokenizeJs(source, { jsx });
  let braceDepth = 0;
  let parenDepth = 0;
  let imported = false;
  let dualSpec = false;
  let dualSpecList = false;

  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.type === "p") {
      if (tok.value === "{") braceDepth++;
      else if (tok.value === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (tok.value === "(") parenDepth++;
      else if (tok.value === ")") parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (tok.type !== "id") continue;
    const prevDot = k > 0 && tokens[k - 1].type === "p" && tokens[k - 1].value === ".";
    const isBareModuleRequire =
      tok.value === "require" &&
      prevDot &&
      tokens[k - 2]?.type === "id" &&
      tokens[k - 2].value === "module" &&
      !(k > 2 && tokens[k - 3]?.type === "p" && tokens[k - 3].value === ".");

    if (!prevDot || isBareModuleRequire) {
      if ((tok.value === "import" || tok.value === "require") && tokens[k + 1]?.type === "p" && tokens[k + 1].value === "(") {
        const arg = tokens[k + 2];
        const next = tokens[k + 3];
        if (arg?.type === "str" && arg.value === fullSpec && next?.type === "p" && (next.value === ")" || next.value === ",")) {
          imported = true;
          let closeIdx = k + 1;
          let pDepth = 0;
          for (; closeIdx < tokens.length; closeIdx++) {
            if (tokens[closeIdx].type === "p" && tokens[closeIdx].value === "(") pDepth++;
            else if (tokens[closeIdx].type === "p" && tokens[closeIdx].value === ")") {
              pDepth--;
              if (pDepth === 0) break;
            }
          }
          let lhs = isBareModuleRequire ? k - 3 : k - 1;
          let exprEnd = closeIdx;
          let sawAwait = false;
          let wrappedAwait = false;
          while (true) {
            if (tokens[lhs]?.type === "id" && tokens[lhs].value === "await") {
              sawAwait = true;
              lhs--;
              continue;
            }
            if (
              tokens[lhs]?.type === "p" &&
              tokens[lhs].value === "(" &&
              tokens[exprEnd + 1]?.type === "p" &&
              tokens[exprEnd + 1].value === ")"
            ) {
              const beforeParen = tokens[lhs - 1];
              const isCallArgList =
                (beforeParen?.type === "id" && !GROUPING_PREFIX_KEYWORDS.has(beforeParen.value)) ||
                (beforeParen?.type === "p" &&
                  ((beforeParen.value === ")" && !beforeParen.afterControlHeader) || beforeParen.value === "]"));
              if (isCallArgList) break;
              if (sawAwait) wrappedAwait = true;
              lhs--;
              exprEnd++;
              continue;
            }
            break;
          }
          const destructureResolved = tok.value !== "import" || sawAwait;
          const memberResolved = tok.value !== "import" || wrappedAwait;
          const afterTok = tokens[exprEnd + 1];
          const continuesChain = afterTok?.type === "p" && [".", "[", "(", "?"].includes(afterTok.value);
          if (
            destructureResolved &&
            !continuesChain &&
            tokens[lhs]?.type === "p" &&
            tokens[lhs].value === "="
          ) {
            const flags = destructuringDualSpecFlags(tokens, lhs - 1);
            if (flags.dualSpec) dualSpec = true;
            if (flags.dualSpecList) dualSpecList = true;
          }
          if (memberResolved) {
            const exportName = memberDualSpecExport(tokens, exprEnd + 1);
            if (exportName) {
              dualSpec = true;
              if (exportName === "DUAL_SPEC_PROTOCOL_VERSIONS") dualSpecList = true;
            }
          }
        }
        continue;
      }
    }
    if (prevDot) continue;

    // Static ES imports/re-exports occur only at module top level (braceDepth 0, parenDepth 0).
    if (braceDepth !== 0 || parenDepth !== 0) continue;

    if (tok.value === "import" && tokens[k + 1]?.type === "str" && tokens[k + 1].value === fullSpec) {
      imported = true;
    }

    if (tok.value === "import" || tok.value === "export") {
      let localBraces = 0;
      for (let m = k + 1; m < tokens.length; m++) {
        const cur = tokens[m];
        if (cur.type === "p" && cur.value === "{") {
          localBraces++;
          continue;
        }
        if (cur.type === "p" && cur.value === "}") {
          localBraces = Math.max(0, localBraces - 1);
          continue;
        }
        if (localBraces === 0) {
          if (cur.type === "p" && (cur.value === ";" || cur.value === "(" || cur.value === "=")) break;
          if (cur.type === "id" && (cur.value === "import" || cur.value === "export")) break;
          if (cur.type === "id" && cur.value === "from" && tokens[m + 1]?.type === "str") {
            if (tokens[m + 1].value === fullSpec) {
              imported = true;
              let specBraces = 0;
              let expectSpecName = false;
              for (let c = k + 1; c < m; c++) {
                const clauseTok = tokens[c];
                if (clauseTok.type === "p") {
                  if (clauseTok.value === "{") {
                    specBraces++;
                    if (specBraces === 1) expectSpecName = true;
                  } else if (clauseTok.value === "}") {
                    specBraces = Math.max(0, specBraces - 1);
                    if (specBraces === 0) expectSpecName = false;
                  } else if (specBraces === 1 && clauseTok.value === ",") {
                    expectSpecName = true;
                  }
                  continue;
                }
                if (specBraces === 1 && expectSpecName) {
                  if ((clauseTok.type === "id" || clauseTok.type === "str") && DUAL_SPEC_EXPORTS.has(clauseTok.value)) {
                    dualSpec = true;
                    if (clauseTok.value === "DUAL_SPEC_PROTOCOL_VERSIONS") dualSpecList = true;
                  }
                  expectSpecName = false;
                }
              }
            }
            break;
          }
        }
      }
    }
  }
  return { imported, dualSpec, dualSpecList };
}

/** Returns `true` when `source` imports or requires `@colorado-startups/character-kit/<subpath>`, ignoring comments, regexes, JSX text, and string literals. */
export function importsKitSubpath(source, subpath, { jsx = false } = {}) {
  return scanKitSubpathImports(source, subpath, { jsx }).imported;
}

/** Returns `true` when `source` imports dual-spec constants (`DUAL_SPEC_PROTOCOL_VERSIONS` or `LATEST_PROTOCOL_VERSION`) from `@colorado-startups/character-kit/worker`. */
export function importsDualSpecWorker(source, { jsx = false } = {}) {
  const res = scanKitSubpathImports(source, "worker", { jsx });
  return res.imported && res.dualSpec;
}

function skipRustNonCode(source, i) {
  const n = source.length;
  if (source.startsWith("//", i)) {
    const end = source.indexOf("\n", i + 2);
    return { next: end < 0 ? n : end + 1, skipped: true };
  }
  if (source.startsWith("/*", i)) {
    let depth = 1;
    let j = i + 2;
    while (j < n && depth > 0) {
      if (source.startsWith("/*", j)) { depth++; j += 2; }
      else if (source.startsWith("*/", j)) { depth--; j += 2; }
      else j++;
    }
    return { next: j, skipped: true };
  }
  // Raw strings: r"...", r#"..."#, br#"..."#, cr#"..."#
  const rawMatch = /^(?:[bc])?r(#*)"/.exec(source.slice(i, i + 16));
  if (rawMatch) {
    const closing = `"${rawMatch[1]}`;
    const closeIdx = source.indexOf(closing, i + rawMatch[0].length);
    return { next: closeIdx < 0 ? n : closeIdx + closing.length, skipped: true };
  }
  // Normal or byte/C string literal: "...", b"...", c"..."
  const strOffset = (source[i] === "b" || source[i] === "c") && source[i + 1] === '"' ? 1 : source[i] === '"' ? 0 : -1;
  if (strOffset >= 0) {
    let j = i + strOffset + 1;
    while (j < n) {
      if (source[j] === "\\") j += 2;
      else if (source[j] === '"') { j++; break; }
      else j++;
    }
    return { next: j, skipped: true };
  }
  // Character / byte literal vs lifetime ('a)
  const charOffset = source[i] === "b" && source[i + 1] === "'" ? 1 : source[i] === "'" ? 0 : -1;
  if (charOffset >= 0) {
    const start = i + charOffset;
    if (source[start + 1] === "\\") {
      const close = source.indexOf("'", start + 3);
      if (close > 0 && close - start <= 12) return { next: close + 1, skipped: true };
    } else if (start + 2 < n && source[start + 1] !== "'" && source[start + 2] === "'") {
      return { next: start + 3, skipped: true };
    }
  }
  return { next: i, skipped: false };
}

function skipRustAttribute(source, i) {
  let depth = 0;
  while (i < source.length) {
    const s = skipRustNonCode(source, i);
    if (s.skipped) { i = s.next; continue; }
    const c = source[i++];
    if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) break; }
  }
  return i;
}

/**
 * Strips `#[cfg(test)]` items (modules, functions, or declarations) from Rust source while ignoring
 * comments and string/char literals, so unit-test listeners do not count as production listeners.
 */
export function stripRustCfgTest(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const s = skipRustNonCode(source, i);
    if (s.skipped) {
      out += source.slice(i, s.next);
      i = s.next;
      continue;
    }
    const cfgMatch = /^#\[\s*cfg\s*\(\s*test\s*\)\s*\]/.exec(source.slice(i, i + 32));
    if (cfgMatch) {
      let j = i + cfgMatch[0].length;
      let parenDepth = 0;
      let bracketDepth = 0;
      while (j < n) {
        while (j < n && /\s/.test(source[j])) j++;
        const commentOrStr = skipRustNonCode(source, j);
        if (commentOrStr.skipped) { j = commentOrStr.next; continue; }
        if (parenDepth === 0 && bracketDepth === 0 && source.startsWith("#[", j)) {
          j = skipRustAttribute(source, j);
          continue;
        }
        const ch = source[j];
        if (ch === "(") { parenDepth++; j++; continue; }
        if (ch === ")") { parenDepth = Math.max(0, parenDepth - 1); j++; continue; }
        if (ch === "[") { bracketDepth++; j++; continue; }
        if (ch === "]") { bracketDepth = Math.max(0, bracketDepth - 1); j++; continue; }
        if (parenDepth === 0 && bracketDepth === 0 && ch === ";") { j++; break; }
        if (parenDepth === 0 && bracketDepth === 0 && ch === "{") {
          let depth = 1;
          j++;
          while (j < n && depth > 0) {
            const inner = skipRustNonCode(source, j);
            if (inner.skipped) { j = inner.next; continue; }
            if (source[j] === "{") depth++;
            else if (source[j] === "}") depth--;
            j++;
          }
          break;
        }
        j++;
      }
      i = j;
      continue;
    }
    out += source[i++];
  }
  return out;
}

/** A Markdown table of the report rows. */
export function renderTable(rows) {
  const out = ["| Measure | Today | Goal |", "|---|---:|---:|"];
  for (const r of rows) out.push(`| ${r.measure} | ${r.today} | ${r.goal} |`);
  return out.join("\n");
}

// ---------- git layer ----------

/** A git call that could not answer. The report stops on one: a count from a failed read is not a count. */
export class GitError extends Error {}

/**
 * git's stdout. Exit 1 with no output is git's "nothing matched" for grep and "not set" for config, and reads as "".
 * Any other failure throws.
 */
function git(dir, args) {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (err) {
    if (err && err.status === 1 && typeof err.stdout === "string") return err.stdout;
    throw new GitError(`git ${args[0]} failed in ${dir} (${err?.code ?? `exit ${err?.status}`})`);
  }
}

/**
 * Every clone under root that has the ref, with its tracked file list. A folder with no .git is not a clone and
 * is passed over. A clone without the ref goes to `skipped`. A clone git cannot read throws.
 */
export function discover(root, ref, skipped = []) {
  const repos = [];
  for (const entry of readdirSync(root).sort()) {
    const dir = join(root, entry);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (!existsSync(join(dir, ".git"))) continue;
    if (git(dir, ["rev-parse", "--show-prefix"]) !== "\n") throw new GitError(`git does not read ${dir} as the top of a clone`);
    if (git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) === "") {
      skipped.push(entry);
      continue;
    }
    const files = lines(git(dir, ["ls-tree", "-r", "--name-only", ref]));
    const name = repoNameFromRemote(git(dir, ["config", "--get", "remote.origin.url"])) || entry;
    repos.push({ dir, folder: entry, name, files, isApp: files.includes("app/src-tauri/tauri.conf.json") });
  }
  return repos;
}

function grepFiles(repo, ref, pattern, paths, flags = []) {
  const out = git(repo.dir, ["grep", "-I", "-l", "-z", ...flags, "-E", pattern, ref, "--", ...paths]);
  return out ? out.split("\0").filter(Boolean).map((l) => stripRef(l, ref)) : [];
}

function grepText(repo, ref, pattern, paths, flags = []) {
  return git(repo.dir, ["grep", "-I", "-h", ...flags, "-E", pattern, ref, "--", ...paths]);
}

/** The numbers, and the per-repo detail behind them. */
export function measure(repos, { ref, suffix }) {
  const pairs = pairEngines(repos, suffix);
  const apps = pairs.map((p) => p.app);
  const engines = [...new Set(pairs.map((p) => p.engine).filter(Boolean))];
  const products = [...apps, ...engines];
  const names = (list) => list.map((r) => r.name).sort();

  const listener = apps.filter((a) =>
    grepFiles(a, ref, "TcpListener::bind", NATIVE).some((path) =>
      stripRustCfgTest(git(a.dir, ["show", `${ref}:${path}`])).includes("TcpListener::bind"),
    ),
  );
  const acl = apps.filter((a) => grepFiles(a, ref, "AppManifest|\\.commands\\(", ["app/src-tauri/build.rs"]).length > 0);
  const workerJs = apps.filter((a) => grepFiles(a, ref, "worker_js(_override)?[[:space:]]*:[[:space:]]*Option<String>", NATIVE).length > 0);
  const classic = apps.filter((a) => grepFiles(a, ref, "public_repo", NATIVE).length > 0);

  let nativeLines = 0;
  const commands = [];
  for (const a of apps) {
    nativeLines += sumCounts(git(a.dir, ["grep", "-I", "-c", "-E", "[^[:space:]]", ref, "--", ...NATIVE]));
    commands.push(...commandNames(grepText(a, ref, "#\\[tauri::command", NATIVE, ["-A8"])));
  }

  const onKit = products.filter(
    (r) => grepFiles(r, ref, KIT_DEPENDENCY, [":(glob)**/Cargo.toml", ":(glob)**/package.json"]).length > 0,
  );
  const onKitSet = new Set(onKit.map((r) => r.name));

  const listFiles = {};
  for (const r of products) {
    const hits = {};
    for (const [id, pattern] of Object.entries(CLIENTS)) hits[id] = grepFiles(r, ref, pattern, CLIENT_LIST_SOURCE, ["-i"]);
    const candidates = clientListFiles(hits, CLIENT_LIST_THRESHOLD);
    const files = onKitSet.has(r.name)
      ? candidates.filter((p) => !isGeneratedKitRegistryBundle(p, git(r.dir, ["show", `${ref}:${p}`])))
      : candidates;
    if (files.length) listFiles[r.name] = files;
  }
  const listFileCount = Object.values(listFiles).reduce((n, f) => n + f.length, 0);

  const kitImportFlags = (repo, subpath, pathSpecs = JS_TS_SOURCE) => {
    let imported = false;
    let dualSpec = false;
    let dualSpecList = false;
    for (const filePath of grepFiles(repo, ref, `@colorado-startups/character-kit/${subpath}`, pathSpecs)) {
      const res = scanKitSubpathImports(git(repo.dir, ["show", `${ref}:${filePath}`]), subpath, {
        jsx: /\.[jt]sx$/i.test(filePath),
      });
      if (res.imported) imported = true;
      if (subpath === "worker" && res.imported && res.dualSpec) dualSpec = true;
      if (subpath === "worker" && res.imported && res.dualSpecList) dualSpecList = true;
    }
    return { imported, dualSpec, dualSpecList };
  };
  const appUi = apps.filter((a) => kitImportFlags(a, "app").imported);
  const workerPkg = engines.filter((e) => kitImportFlags(e, "worker").imported);
  const workerDualSpecSet = new Set();
  const workerDualSpecListSet = new Set();
  for (const e of engines) {
    const flags = kitImportFlags(e, "worker", VERSION_JS_TS_SOURCE);
    if (flags.dualSpec) workerDualSpecSet.add(e.name);
    if (flags.dualSpecList) workerDualSpecListSet.add(e.name);
  }
  const packPkg = engines.filter((e) => kitImportFlags(e, "pack").imported);

  const versionRe = MCP_VERSIONS.join("|");
  const workerPkgSet = new Set(workerPkg.map((e) => e.name));
  const versions = {};
  for (const e of engines) {
    const found = versionSet(grepText(e, ref, versionRe, VERSION_SOURCE, ["-o"]));
    if (found.length > 0) {
      const combined = new Set(found);
      if (workerDualSpecListSet.has(e.name)) {
        for (const v of KIT_DUAL_SPEC_VERSIONS) combined.add(v);
      } else if (workerDualSpecSet.has(e.name)) {
        combined.add(LATEST_PROTOCOL_VERSION);
      }
      versions[e.name] = [...combined].sort();
    } else if (workerPkgSet.has(e.name)) {
      versions[e.name] = workerDualSpecSet.has(e.name) ? [...KIT_DUAL_SPEC_VERSIONS] : [...KIT_SUPPORTED_VERSIONS];
    } else {
      versions[e.name] = [];
    }
  }

  const bareMetadata = engines.filter(
    (e) => grepFiles(e, ref, "oauth-protected-resource", SOURCE).length > 0 && grepFiles(e, ref, AUTHORIZE_ROUTE, SOURCE).length === 0,
  );
  const linux = engines.filter((e) => e.files.some((f) => /(^|\/)tauri\.conf\.json$/.test(f)));

  const pins = {};
  const sharedCi = [];
  for (const r of repos) {
    const calls = new Set(lines(grepText(r, ref, CI_CALL, [".github/workflows"], ["-o"])).map((c) => c.split("@")[1].slice(0, 7)));
    for (const sha of calls) pins[sha] = (pins[sha] ?? 0) + 1;
    if (calls.size && products.includes(r)) sharedCi.push(r);
  }

  const crons = {};
  const doAlarms = [];
  for (const e of engines) {
    const wranglerFiles = e.files.filter((p) => /(^|\/)wrangler[^/]*\.(jsonc?|toml)$/.test(p));
    let n = 0;
    let hasSqliteDo = false;
    for (const f of wranglerFiles) {
      const content = git(e.dir, ["show", `${ref}:${f}`]);
      const isToml = f.endsWith(".toml");
      n += cronCount(content, isToml);
      if (!hasSqliteDo && hasSqliteDoMigration(content, isToml)) hasSqliteDo = true;
    }
    if (n) crons[e.name] = n;
    if (hasSqliteDo) {
      const candidateFiles = grepFiles(e, ref, "(^|[^A-Za-z0-9_])(setAlarm|alarm)([^A-Za-z0-9_]|$)", DO_ALARM_JS_TS_SOURCE);
      const hasAlarm = candidateFiles.some((filePath) =>
        usesDoAlarm(git(e.dir, ["show", `${ref}:${filePath}`]), { jsx: /\.[jt]sx$/i.test(filePath) }),
      );
      if (hasAlarm) doAlarms.push(e);
    }
  }
  const cronTotal = Object.values(crons).reduce((a, b) => a + b, 0);

  const of = (n, total) => `${n} of ${total}`;
  const pinText = Object.entries(pins).sort((a, b) => b[1] - a[1]).map(([sha, n]) => `${n} at ${sha}`).join(", ");
  const rows = [
    { id: "apps", measure: "Store apps found, and engines paired", today: `${apps.length}, ${engines.length}`, goal: "" },
    { id: "listener", measure: "Store apps with their own sign-in listener", today: of(listener.length, apps.length), goal: "0" },
    { id: "client_lists", measure: "Source files with their own AI-client list", today: `${listFileCount} in ${Object.keys(listFiles).length} repos`, goal: "1 source" },
    { id: "commands", measure: "Native command definitions, and distinct names", today: `${commands.length}, ${new Set(commands).size}`, goal: "one shared set" },
    { id: "native_lines", measure: "Non-blank native Rust lines in the store apps", today: String(nativeLines), goal: "lower" },
    { id: "acl", measure: "Store apps with a per-command permission list", today: of(acl.length, apps.length), goal: of(apps.length, apps.length) },
    { id: "worker_js", measure: "Store apps that take Worker source from the web layer", today: of(workerJs.length, apps.length), goal: "0" },
    { id: "classic_scopes", measure: "Store apps that ask GitHub for classic scopes", today: of(classic.length, apps.length), goal: "0" },
    { id: "version_sets", measure: "Distinct sets of MCP protocol versions across engines", today: String(distinctSets(Object.values(versions))), goal: "1" },
    { id: "bare_metadata", measure: "Engines that publish sign-in metadata with no sign-in route", today: of(bareMetadata.length, engines.length), goal: "0" },
    { id: "linux", measure: "Engines with a free Linux shell", today: of(linux.length, engines.length), goal: of(engines.length, engines.length) },
    { id: "shared_ci", measure: "Product repos that call the shared CI standard", today: of(sharedCi.length, products.length), goal: of(products.length, products.length) },
    { id: "ci_pins", measure: "Shared CI pins across every repo under the root", today: pinText || "none", goal: "1 pin" },
    { id: "crons", measure: "Cron triggers declared across engines", today: String(cronTotal), goal: "0" },
    { id: "do_alarms", measure: "Engines using SQLite DO alarm() scheduling", today: of(doAlarms.length, engines.length), goal: "replaces crons" },
    { id: "on_kit", measure: "Product repos on the kit", today: of(onKit.length, products.length), goal: of(products.length, products.length) },
    { id: "app_ui", measure: "Store apps importing @colorado-startups/character-kit/app", today: of(appUi.length, apps.length), goal: of(apps.length, apps.length) },
    { id: "worker_pkg", measure: "Engines importing @colorado-startups/character-kit/worker", today: of(workerPkg.length, engines.length), goal: of(engines.length, engines.length) },
    { id: "pack_pkg", measure: "Engines importing @colorado-startups/character-kit/pack", today: of(packPkg.length, engines.length), goal: of(engines.length, engines.length) },
  ];
  const detail = {
    apps: names(apps),
    engines: names(engines),
    unpaired_apps: pairs.filter((p) => !p.engine).map((p) => p.app.name).sort(),
    listener: names(listener),
    acl: names(acl),
    worker_js: names(workerJs),
    classic_scopes: names(classic),
    client_lists: listFiles,
    version_sets: versions,
    bare_metadata: names(bareMetadata),
    linux: names(linux),
    shared_ci: names(sharedCi),
    ci_pins: pins,
    crons,
    do_alarms: names(doAlarms),
    on_kit: names(onKit),
    app_ui: names(appUi),
    worker_pkg: names(workerPkg),
    pack_pkg: names(packPkg),
  };
  return { rows, detail };
}

// ---------- command line ----------

export function parseArgs(argv) {
  const opts = { root: "", ref: "origin/main", suffix: DEFAULT_SUFFIXES, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--root" || a === "--ref" || a === "--suffix") {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
    } else return null;
  }
  return opts.root ? opts : null;
}

export function main(argv, { discoverFn = discover, measureFn = measure } = {}) {
  const opts = parseArgs(argv);
  if (!opts) {
    console.error("usage: node tools/family-report.mjs --root DIR [--ref origin/main] [--suffix -app] [--json]");
    return 2;
  }
  const skipped = [];
  let repos;
  let result;
  try {
    repos = discoverFn(opts.root, opts.ref, skipped);
    result = measureFn(repos, opts);
  } catch (err) {
    if (err instanceof GitError) {
      console.error(`family-report: ${err.message}, so no report was printed`);
      return 3;
    }
    if (repos !== undefined) {
      console.error(`family-report: unexpected error: ${err instanceof Error ? err.message : String(err)}`);
      return 4;
    }
    console.error(`family-report: cannot read the folder ${opts.root}`);
    return 2;
  }
  const { rows, detail } = result;
  if (opts.json) console.log(JSON.stringify({ ref: opts.ref, repos: repos.length, skipped, rows, detail }, null, 2));
  else console.log(`${renderTable(rows)}\n\nRead ${repos.length} clones at ${opts.ref}.`);
  for (const folder of skipped) console.error(`family-report: skipped "${folder}": it has no ${opts.ref}`);
  if (detail.apps.length === 0) console.error("family-report: no store app found under the root, so nothing was measured");
  if (skipped.length) return 3;
  return detail.apps.length === 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
