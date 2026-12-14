// SPDX-License-Identifier: Apache-2.0
// CLI entrypoint for generating server.json, .mcpb, --openai-zip, and M365 Copilot packages.

import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertSafePublicUrl,
  buildM365Bundle,
  buildMcpbBundle,
  buildOpenAiPluginBundle,
  buildServerJson,
} from './manifests.mjs';

const FLAGS_WITH_VALUE = new Set(['--config', '--out', '--terms-url']);
const BOOLEAN_FLAGS = new Set(['--server-json', '--mcpb', '--openai-zip', '--m365', '--quiet']);

export function parsePackCli(argv) {
  if (!Array.isArray(argv)) {
    throw new TypeError('argv must be an array');
  }
  const opts = {
    configPath: '',
    outDir: '',
    termsUrl: '',
    serverJson: false,
    mcpb: false,
    openaiZip: false,
    m365: false,
    quiet: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (BOOLEAN_FLAGS.has(arg)) {
      if (arg === '--server-json') opts.serverJson = true;
      else if (arg === '--mcpb') opts.mcpb = true;
      else if (arg === '--openai-zip') opts.openaiZip = true;
      else if (arg === '--m365') opts.m365 = true;
      else if (arg === '--quiet') opts.quiet = true;
      continue;
    }
    if (FLAGS_WITH_VALUE.has(arg)) {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error(`Missing value after ${arg}`);
      }
      i += 1;
      if (arg === '--config') opts.configPath = next;
      else if (arg === '--out') opts.outDir = next;
      else if (arg === '--terms-url') opts.termsUrl = next;
      continue;
    }
    throw new Error(`Unknown flag: ${arg}`);
  }

  if (!opts.configPath) {
    throw new Error('Missing required --config <file.json> argument');
  }
  if (!opts.serverJson && !opts.mcpb && !opts.openaiZip && !opts.m365) {
    throw new Error('Select at least one output target: --server-json, --mcpb, --openai-zip, or --m365');
  }
  if (opts.termsUrl) {
    assertSafePublicUrl(opts.termsUrl, '--terms-url');
  }
  return opts;
}

function readAssetEntries(baseDir, items) {
  if (!Array.isArray(items)) return [];
  const realBase = realpathSync(baseDir);
  return items.map((item) => {
    if (typeof item?.content === 'string' || item?.content instanceof Uint8Array) {
      return { path: item.path, content: item.content };
    }
    if (typeof item?.source === 'string') {
      const absSource = resolve(baseDir, item.source);
      const realSource = realpathSync(absSource);
      const rel = relative(realBase, realSource);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new Error(`Asset source escapes config directory: ${item.source}`);
      }
      if (!statSync(realSource).isFile()) {
        throw new Error(`Asset source is not a regular file: ${item.source}`);
      }
      return { path: item.path, content: readFileSync(realSource) };
    }
    throw new TypeError(`Asset entry "${item?.path}" needs content or source`);
  });
}

export function runPackCli(argv, cwd = process.cwd()) {
  const opts = parsePackCli(argv);
  const absConfig = resolve(cwd, opts.configPath);
  const configDir = dirname(absConfig);
  const raw = JSON.parse(readFileSync(absConfig, 'utf8'));
  const slug = String(raw.slug || raw.id || 'app').replace(/[^a-zA-Z0-9._-]/g, '-');
  const outDir = resolve(cwd, opts.outDir || join(configDir, 'dist'));
  mkdirSync(outDir, { recursive: true });

  const written = [];

  if (opts.serverJson) {
    const serverConfig = raw.serverJson || raw;
    const outPath = join(outDir, 'server.json');
    writeFileSync(outPath, `${JSON.stringify(buildServerJson(serverConfig), null, 2)}\n`, 'utf8');
    written.push(outPath);
  }

  if (opts.mcpb) {
    const mcpbRaw = raw.mcpb || raw;
    const bundle = buildMcpbBundle({
      ...mcpbRaw,
      files: readAssetEntries(configDir, mcpbRaw.files),
    });
    const outPath = join(outDir, `${slug}.mcpb`);
    writeFileSync(outPath, bundle.zip);
    written.push(outPath);
  }

  if (opts.openaiZip) {
    const oaRaw = raw.openai || raw;
    const bundle = buildOpenAiPluginBundle({
      ...oaRaw,
      ...(opts.termsUrl ? { termsOfServiceURL: opts.termsUrl } : {}),
      assets: readAssetEntries(configDir, oaRaw.assets),
    });
    const outPath = join(outDir, `${slug}-openai-plugin.zip`);
    writeFileSync(outPath, bundle.zip);
    written.push(outPath);
  }

  if (opts.m365) {
    const m365Raw = raw.m365 || raw;
    const bundle = buildM365Bundle({
      ...m365Raw,
      ...(opts.termsUrl ? { termsOfUseUrl: opts.termsUrl } : {}),
      assets: readAssetEntries(configDir, m365Raw.assets),
    });
    const outPath = join(outDir, `${slug}-m365.zip`);
    writeFileSync(outPath, bundle.zip);
    written.push(outPath);
  }

  return { outDir, written };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = runPackCli(process.argv.slice(2));
    if (!process.argv.includes('--quiet')) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}
