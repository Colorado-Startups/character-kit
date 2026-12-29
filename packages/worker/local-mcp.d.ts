// SPDX-License-Identifier: Apache-2.0

import type { McpWorkerHandlerConfig } from './index.d.ts';
import type { NodeDatabaseLike, Sql } from './sqlite.d.ts';
import type { StdioAttachOptions, StdioMcpServer } from './stdio-server.d.ts';

export const LOCAL_MCP_HOST: '127.0.0.1';
export const LOCAL_MCP_DEFAULT_PATH: '/mcp';
export const LOCAL_MCP_DEFAULT_SHUTDOWN_TIMEOUT_MS: number;
export const LOCAL_MCP_TRANSPORTS: readonly ['loopback', 'stdio'];

export type LocalMcpTransport = 'loopback' | 'stdio';

export interface OpenLocalSqliteOptions {
  dbPath?: string;
  migrations?: readonly string[];
  wal?: boolean;
}

export interface LocalSqliteHandle {
  db: NodeDatabaseLike & { close(): void };
  sql: Sql;
  dbPath: string;
  close: () => void;
}

export interface LocalMcpFactoryContext {
  sql: Sql | null;
  dbPath: string | null;
}

export type LocalMcpHandler = (
  request: Request,
  runtimeCtx?: Record<string, unknown>,
) => Promise<Response> | Response;

export interface StartLocalMcpBaseOptions extends OpenLocalSqliteOptions, StdioAttachOptions {
  transport?: LocalMcpTransport;
  host?: string;
  port?: number;
  mcpPath?: string;
  maxBodyBytes?: number;
  maxLineBytes?: number;
  protocolVersions?: readonly string[];
  shutdownTimeoutMs?: number;
  sql?: Sql;
  runtimeCtx?: Record<string, unknown>;
  registerSignalHandlers?: boolean;
}

export type StartLocalMcpServerOptions =
  | (StartLocalMcpBaseOptions & McpWorkerHandlerConfig & { createHandler?: undefined; handler?: undefined })
  | (StartLocalMcpBaseOptions & {
      createHandler: (ctx: LocalMcpFactoryContext) => LocalMcpHandler | McpWorkerHandlerConfig;
      server?: undefined;
      handler?: undefined;
    })
  | (StartLocalMcpBaseOptions & {
      handler: LocalMcpHandler;
      server?: undefined;
      createHandler?: undefined;
    });

export interface LocalMcpServerHandle {
  transport: LocalMcpTransport;
  host: '127.0.0.1' | null;
  port: number | null;
  url: string | null;
  mcpPath: string;
  sql: Sql | null;
  dbPath: string | null;
  server?: StdioMcpServer;
  done?: Promise<void>;
  close: () => Promise<void>;
  isClosed: () => boolean;
}

export function assertStrictLoopbackHost(host: string): '127.0.0.1';
export function assertStrictLoopbackUrl(rawUrl: string): string;
export function openLocalSqlite(options?: OpenLocalSqliteOptions): LocalSqliteHandle;
export function startLocalMcpServer(options: StartLocalMcpServerOptions): Promise<LocalMcpServerHandle>;
