// SPDX-License-Identifier: Apache-2.0
// Tier 0 local-first SQLite + strict 127.0.0.1 loopback HTTP / stdio MCP runner.
// Node >=26 runtime helper (not re-exported from packages/worker/index.mjs so workerd stays pure).

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createMcpWorkerHandler,
  DEFAULT_MAX_BODY_BYTES,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';
import { isPortableSql, nodeSql, runSqlMigrations } from './sqlite.mjs';
import { createStdioMcpServer } from './stdio-server.mjs';

export const LOCAL_MCP_HOST = '127.0.0.1';
export const LOCAL_MCP_DEFAULT_PATH = '/mcp';
export const LOCAL_MCP_DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;
export const LOCAL_MCP_TRANSPORTS = Object.freeze(['loopback', 'stdio']);

const DARWIN_SYSTEM_SYMLINKS = new Set(['/var', '/tmp', '/etc']);
const UNSAFE_URL_CHARS = new Set(['`', '$', '\\', ';', '|', '<', '>', '{', '}', '"', "'", ' ']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkSymlinkIfExists(candidate) {
  let st;
  try {
    st = fs.lstatSync(candidate);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
  if (st.isSymbolicLink()) {
    if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(candidate)) {
      return true;
    }
    throw new Error(`Refusing symbolic link in SQLite path: ${candidate}`);
  }
  return true;
}

function assertSafeDbPath(dbPath) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new TypeError('dbPath must be a non-empty string or ":memory:"');
  }
  if (dbPath.includes('\0')) {
    throw new TypeError('dbPath contains null byte');
  }
  if (dbPath === ':memory:') {
    return ':memory:';
  }
  const resolved = path.resolve(dbPath);
  const parsed = path.parse(resolved);
  const rel = path.relative(parsed.root, resolved);
  const parts = rel ? rel.split(path.sep) : [];
  let cursor = parsed.root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!checkSymlinkIfExists(cursor)) {
      break;
    }
  }
  return resolved;
}

function chmod0600BestEffort(filePath) {
  let fd;
  try {
    const noFollowFlag = fs.constants.O_NOFOLLOW || 0;
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollowFlag);
    const st = fs.fstatSync(fd);
    if (st.isFile() && (st.mode & 0o777) !== 0o600) {
      fs.fchmodSync(fd, 0o600);
    }
  } catch {
    // Best effort on platforms that ignore POSIX mode bits or missing WAL sidecars.
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function normalizeMcpPath(rawPath) {
  const candidate = rawPath === undefined ? LOCAL_MCP_DEFAULT_PATH : rawPath;
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new TypeError('mcpPath must be a non-empty string');
  }
  return candidate.startsWith('/') ? candidate : `/${candidate}`;
}

/**
 * Enforces strict IPv4 loopback binding ('127.0.0.1' only, no LAN or wildcard exposure).
 */
export function assertStrictLoopbackHost(host) {
  if (host !== LOCAL_MCP_HOST) {
    throw new TypeError(
      `Local MCP server must bind strictly to ${LOCAL_MCP_HOST}; got ${String(host)}`,
    );
  }
  return LOCAL_MCP_HOST;
}

/**
 * Validates that a URL targets strictly http://127.0.0.1:<port>/... with no credentials or unsafe characters.
 */
export function assertStrictLoopbackUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError('localUrl must be a non-empty http://127.0.0.1:<port>/... URL');
  }
  const clean = rawUrl.trim();
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (code <= 32 || (code >= 0x7f && code <= 0x9f) || UNSAFE_URL_CHARS.has(clean[i])) {
      throw new TypeError('localUrl contains unsafe or control characters');
    }
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new TypeError(`Invalid localUrl: ${clean}`);
  }
  if (parsed.protocol !== 'http:') {
    throw new TypeError(`localUrl must use http:// on ${LOCAL_MCP_HOST}`);
  }
  if (parsed.username || parsed.password) {
    throw new TypeError('localUrl must not include embedded credentials');
  }
  if (parsed.hostname !== LOCAL_MCP_HOST) {
    throw new TypeError(`localUrl host must be strictly ${LOCAL_MCP_HOST}; got ${parsed.hostname}`);
  }
  if (!parsed.port) {
    throw new TypeError(`localUrl must include an explicit port on ${LOCAL_MCP_HOST}`);
  }
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new TypeError(`localUrl port must be between 1 and 65535; got ${parsed.port}`);
  }
  return parsed.toString();
}

/**
 * Opens a local `node:sqlite` DatabaseSync wrapped in the portable `Sql` adapter with mode 0600 on disk.
 */
export function openLocalSqlite(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('openLocalSqlite expects an options object');
  }
  const rawDbPath = options.dbPath === undefined ? ':memory:' : options.dbPath;
  const resolvedPath = assertSafeDbPath(rawDbPath);
  const migrations = options.migrations === undefined ? [] : options.migrations;
  if (!Array.isArray(migrations)) {
    throw new TypeError('migrations must be an array of SQL strings');
  }
  const wal = options.wal !== false;

  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    assertSafeDbPath(resolvedPath);
    if (!fs.existsSync(resolvedPath)) {
      const fd = fs.openSync(resolvedPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR, 0o600);
      fs.closeSync(fd);
    } else {
      const st = fs.lstatSync(resolvedPath);
      if (!st.isFile()) {
        throw new Error(`Refusing non-regular file at SQLite path: ${resolvedPath}`);
      }
      chmod0600BestEffort(resolvedPath);
    }
  }

  const db = new DatabaseSync(resolvedPath);
  let closed = false;
  try {
    db.exec('PRAGMA foreign_keys = ON');
    if (wal && resolvedPath !== ':memory:') {
      assertSafeDbPath(`${resolvedPath}-wal`);
      assertSafeDbPath(`${resolvedPath}-shm`);
      db.exec('PRAGMA journal_mode = WAL');
      chmod0600BestEffort(`${resolvedPath}-wal`);
      chmod0600BestEffort(`${resolvedPath}-shm`);
    }
    if (resolvedPath !== ':memory:') {
      chmod0600BestEffort(resolvedPath);
    }
    const sql = nodeSql(db);
    if (migrations.length > 0) {
      runSqlMigrations(sql, migrations);
    }
    return {
      db,
      sql,
      dbPath: resolvedPath,
      close() {
        if (closed) {
          return;
        }
        closed = true;
        if (resolvedPath !== ':memory:' && wal) {
          try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
          } catch {
            // Best-effort WAL checkpoint before closing.
          }
        }
        try {
          db.close();
        } finally {
          if (resolvedPath !== ':memory:') {
            try {
              assertSafeDbPath(resolvedPath);
              chmod0600BestEffort(resolvedPath);
            } catch {
              // Do not mask close completion if path changed externally.
            }
          }
        }
      },
    };
  } catch (err) {
    closed = true;
    try {
      db.close();
    } catch {
      // Ignore close failure after init error.
    }
    throw err;
  }
}

function sendJsonError(res, status, message) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify({ error: message });
  const extraHeaders = status === 413 ? { connection: 'close' } : {};
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function isLoopbackRemoteAddress(remoteAddress) {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1';
}

function isAllowedHostHeader(hostHeader, boundPort) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) {
    return false;
  }
  const clean = hostHeader.trim().toLowerCase();
  return clean === LOCAL_MCP_HOST || clean === `${LOCAL_MCP_HOST}:${boundPort}`;
}

function readNodeRequestBody(req, maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
      if (!/^\d+$/.test(contentLengthHeader.trim())) {
        resolve({ ok: false, status: 400, error: 'invalid_content_length' });
        return;
      }
      if (Number(contentLengthHeader.trim()) > maxBodyBytes) {
        req.resume();
        resolve({ ok: false, status: 413, error: 'payload_too_large' });
        return;
      }
    }
    const chunks = [];
    let total = 0;
    let settled = false;

    function finish(result) {
      if (settled) return;
      settled = true;
      resolve(result);
    }

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBodyBytes) {
        chunks.length = 0;
        req.resume();
        finish({ ok: false, status: 413, error: 'payload_too_large' });
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      finish({ ok: true, body: chunks.length > 0 ? Buffer.concat(chunks, total) : null });
    });
    req.on('aborted', () => {
      if (settled) return;
      chunks.length = 0;
      finish({ ok: false, status: 400, error: 'request_aborted' });
    });
    req.on('close', () => {
      if (settled) return;
      chunks.length = 0;
      finish({ ok: false, status: 400, error: 'connection_closed' });
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function resolveHandlerConfig(options, sql, dbPath, mcpPath, maxBodyBytes) {
  const hasCreateHandler = options.createHandler !== undefined;
  const hasHandler = options.handler !== undefined;
  const hasServer = options.server !== undefined;
  const modeCount = Number(hasCreateHandler) + Number(hasHandler) + Number(hasServer);
  if (modeCount !== 1) {
    throw new TypeError(
      'startLocalMcpServer requires exactly one of: createHandler, handler, or server',
    );
  }

  if (hasCreateHandler) {
    if (typeof options.createHandler !== 'function') {
      throw new TypeError('options.createHandler must be a function');
    }
    const produced = options.createHandler({ sql, dbPath });
    if (typeof produced === 'function') {
      return { kind: 'handler', handler: produced };
    }
    if (isPlainObject(produced) && produced.server !== undefined) {
      return {
        kind: 'config',
        config: {
          ...produced,
          mcpPath,
          auth: produced.auth ?? { mode: 'none' },
          rateLimit: produced.rateLimit ?? false,
          maxBodyBytes: produced.maxBodyBytes ?? maxBodyBytes,
        },
      };
    }
    throw new TypeError('options.createHandler must return a Request handler function or an MCP server config object');
  }

  if (hasHandler) {
    if (typeof options.handler !== 'function') {
      throw new TypeError('options.handler must be a function');
    }
    return { kind: 'handler', handler: options.handler };
  }

  return {
    kind: 'config',
    config: {
      ...options,
      mcpPath,
      auth: options.auth ?? { mode: 'none' },
      rateLimit: options.rateLimit ?? false,
      maxBodyBytes: options.maxBodyBytes ?? maxBodyBytes,
    },
  };
}

/**
 * Starts a local-first Tier 0 MCP server backed by portable SQLite over strict 127.0.0.1 HTTP or stdio.
 * Note: `transport: 'stdio'` provides OS-pipe process isolation. When running `transport: 'loopback'`
 * on shared multi-user machines, pass `auth: { mode: 'bearer', bearerSecret }` to isolate OS users.
 */
export async function startLocalMcpServer(options) {
  if (!isPlainObject(options)) {
    throw new TypeError('startLocalMcpServer expects an options object');
  }
  const transport = options.transport === undefined ? 'loopback' : options.transport;
  if (!LOCAL_MCP_TRANSPORTS.includes(transport)) {
    throw new TypeError(`Invalid transport "${transport}"; expected "loopback" or "stdio"`);
  }
  if (transport === 'loopback' || options.host !== undefined) {
    assertStrictLoopbackHost(options.host === undefined ? LOCAL_MCP_HOST : options.host);
  }
  const port = options.port === undefined ? 0 : options.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError('port must be an integer between 0 and 65535');
  }
  const mcpPath = normalizeMcpPath(options.mcpPath);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new RangeError('maxBodyBytes must be a positive integer');
  }
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? LOCAL_MCP_DEFAULT_SHUTDOWN_TIMEOUT_MS;
  if (!Number.isInteger(shutdownTimeoutMs) || shutdownTimeoutMs <= 0) {
    throw new RangeError('shutdownTimeoutMs must be a positive integer');
  }
  if (options.sql !== undefined && !isPortableSql(options.sql)) {
    throw new TypeError('options.sql must implement the portable Sql interface');
  }
  const baseRuntimeCtx = isPlainObject(options.runtimeCtx) ? options.runtimeCtx : {};
  const registerSignalHandlers = options.registerSignalHandlers === true;

  let ownedSqlite = null;
  let sql = options.sql ?? null;
  let dbPath = options.dbPath ?? null;

  if (!sql && (options.dbPath !== undefined || Array.isArray(options.migrations))) {
    ownedSqlite = openLocalSqlite({
      dbPath: options.dbPath ?? ':memory:',
      migrations: options.migrations ?? [],
      wal: options.wal !== false,
    });
    sql = ownedSqlite.sql;
    dbPath = ownedSqlite.dbPath;
  }

  let signalCleanup = () => {};

  function attachSignalHandlers(closeFn) {
    if (!registerSignalHandlers || !globalThis.process?.on) {
      return;
    }
    const onSig = () => {
      void closeFn();
    };
    globalThis.process.on('SIGINT', onSig);
    globalThis.process.on('SIGTERM', onSig);
    signalCleanup = () => {
      globalThis.process.off?.('SIGINT', onSig);
      globalThis.process.off?.('SIGTERM', onSig);
    };
  }

  let resolved;
  try {
    resolved = resolveHandlerConfig(options, sql, dbPath, mcpPath, maxBodyBytes);
  } catch (err) {
    ownedSqlite?.close();
    throw err;
  }

  if (transport === 'stdio') {
    const usesDefaultStdin = options.stdin === undefined;
    let stdioServer;
    let attached;
    try {
      const stdioOpts = resolved.kind === 'handler'
        ? {
            handler: resolved.handler,
            mcpPath,
            maxLineBytes: options.maxLineBytes ?? maxBodyBytes,
            protocolVersions: options.protocolVersions,
            runtimeCtx: { ...baseRuntimeCtx, sql, dbPath, transport: 'stdio' },
          }
        : {
            ...resolved.config,
            maxLineBytes: options.maxLineBytes ?? maxBodyBytes,
            runtimeCtx: { ...baseRuntimeCtx, sql, dbPath, transport: 'stdio' },
          };
      stdioServer = createStdioMcpServer(stdioOpts);
      attached = stdioServer.attach({
        stdin: options.stdin,
        stdout: options.stdout,
        onError: options.onError,
      });
    } catch (err) {
      ownedSqlite?.close();
      throw err;
    }

    let closed = false;
    let closePromise = null;
    const close = () => {
      if (closePromise) return closePromise;
      closed = true;
      signalCleanup();
      closePromise = (async () => {
        try {
          attached.close();
          if (usesDefaultStdin) {
            globalThis.process?.stdin?.pause?.();
          }
          await attached.done;
        } finally {
          ownedSqlite?.close();
        }
      })();
      return closePromise;
    };

    attachSignalHandlers(close);

    return {
      transport: 'stdio',
      host: null,
      port: null,
      url: null,
      mcpPath,
      sql,
      dbPath,
      server: stdioServer,
      close,
      done: attached.done,
      isClosed: () => closed,
    };
  }

  let mcpHandler;
  try {
    mcpHandler = resolved.kind === 'handler'
      ? resolved.handler
      : createMcpWorkerHandler(resolved.config);
  } catch (err) {
    ownedSqlite?.close();
    throw err;
  }

  const sockets = new Set();
  let boundPort = 0;

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      try {
        if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
          sendJsonError(res, 403, 'loopback_only');
          return;
        }
        if (!isAllowedHostHeader(req.headers.host, boundPort)) {
          sendJsonError(res, 403, 'invalid_host');
          return;
        }
        if (req.headers.origin !== undefined) {
          sendJsonError(res, 403, 'origin_not_allowed');
          return;
        }
        const method = (req.method || 'GET').toUpperCase();
        const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
        let body = null;
        if (hasBody) {
          const read = await readNodeRequestBody(req, maxBodyBytes);
          if (!read.ok) {
            sendJsonError(res, read.status, read.error);
            return;
          }
          body = read.body;
        }

        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else {
            headers.set(k, v);
          }
        }
        if (typeof req.url !== 'string' || !req.url.startsWith('/')) {
          sendJsonError(res, 400, 'invalid_request_target');
          return;
        }
        const requestUrl = `http://${LOCAL_MCP_HOST}:${boundPort}${req.url}`;
        const request = new Request(requestUrl, {
          method,
          headers,
          body: hasBody ? body : undefined,
        });
        const response = await mcpHandler(request, {
          ...baseRuntimeCtx,
          sql,
          dbPath,
          transport: 'loopback',
        });

        const outHeaders = {};
        response.headers.forEach((value, key) => {
          if (key.toLowerCase() === 'set-cookie') return;
          outHeaders[key] = value;
        });
        const setCookies = typeof response.headers.getSetCookie === 'function'
          ? response.headers.getSetCookie()
          : [];
        if (setCookies.length > 0) {
          outHeaders['set-cookie'] = setCookies;
        }
        const respBuf = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, outHeaders);
        res.end(method === 'HEAD' ? undefined : respBuf);
      } catch (err) {
        if (typeof options.onError === 'function') {
          options.onError(err);
        }
        sendJsonError(res, 500, 'internal_error');
      }
    })();
  });

  httpServer.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
  });

  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, LOCAL_MCP_HOST);
    });
  } catch (err) {
    ownedSqlite?.close();
    throw err;
  }

  const addr = httpServer.address();
  if (!addr || typeof addr !== 'object' || addr.address !== LOCAL_MCP_HOST) {
    await new Promise((resolve) => httpServer.close(() => resolve()));
    ownedSqlite?.close();
    throw new Error(`Refusing non-loopback bind address: ${JSON.stringify(addr)}`);
  }
  boundPort = addr.port;
  const url = `http://${LOCAL_MCP_HOST}:${boundPort}${mcpPath}`;

  let closed = false;
  let closePromise = null;
  const close = () => {
    if (closePromise) return closePromise;
    closed = true;
    signalCleanup();
    closePromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        for (const sock of sockets) {
          sock.destroy();
        }
      }, shutdownTimeoutMs);
      timer.unref?.();

      httpServer.close(() => {
        clearTimeout(timer);
        ownedSqlite?.close();
        resolve();
      });
      httpServer.closeIdleConnections?.();
    });
    return closePromise;
  };

  attachSignalHandlers(close);

  return {
    transport: 'loopback',
    host: LOCAL_MCP_HOST,
    port: boundPort,
    url,
    mcpPath,
    sql,
    dbPath,
    close,
    isClosed: () => closed,
  };
}
