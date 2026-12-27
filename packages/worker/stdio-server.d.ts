// SPDX-License-Identifier: Apache-2.0

import type { McpWorkerHandlerConfig } from './index.d.ts';

export {
  createMcpWorkerHandler,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@colorado-startups/cloudflare-free-tier-guard/edge';

export const STDIO_DEFAULT_ORIGIN: 'https://stdio.local';
export const STDIO_DEFAULT_MCP_PATH: '/mcp';
export const DEFAULT_MAX_LINE_BYTES: number;

export interface StdioLineFramerOptions {
  maxLineBytes?: number;
  onLine: (line: string) => void;
  onError?: (err: Error) => void;
}

export interface StdioLineFramer {
  push: (chunk: string | Uint8Array) => void;
  end: () => void;
}

export interface StdioReadableStreamLike {
  on: (event: string, listener: (...args: any[]) => void) => unknown;
  off?: (event: string, listener: (...args: any[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: any[]) => void) => unknown;
}

export interface StdioWritableStreamLike {
  write: (chunk: string) => unknown;
}

export interface StdioAttachOptions {
  stdin?: StdioReadableStreamLike;
  stdout?: StdioWritableStreamLike;
  onError?: (err: unknown) => void;
}

export interface StdioAttachedHandle {
  close: () => void;
  done: Promise<void>;
}

export interface StdioCommonOptions {
  origin?: string;
  mcpPath?: string;
  maxLineBytes?: number;
  protocolVersions?: readonly string[];
  headers?: Record<string, string>;
  runtimeCtx?: Record<string, unknown>;
}

export type StdioMcpServerOptions =
  | (StdioCommonOptions & McpWorkerHandlerConfig & { handler?: undefined; handleMessage?: undefined })
  | (StdioCommonOptions & {
      handler: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>;
      server?: undefined;
      handleMessage?: undefined;
    })
  | (StdioCommonOptions & {
      handleMessage: (message: unknown, runtimeCtx: Record<string, unknown>) => Promise<unknown> | unknown;
      server?: undefined;
      handler?: undefined;
    });

export interface StdioMcpServer {
  handleLine: (rawLine: string, runtimeCtx?: Record<string, unknown>) => Promise<string | null>;
  attach: (streamOptions?: StdioAttachOptions) => StdioAttachedHandle;
}

export function encodeStdioMessage(payload: unknown): string;
export function createStdioLineFramer(options: StdioLineFramerOptions): StdioLineFramer;
export function createStdioMcpServer(options: StdioMcpServerOptions): StdioMcpServer;
export function startStdioMcpServer(
  options: StdioMcpServerOptions & StdioAttachOptions,
): { server: StdioMcpServer; close: () => void; done: Promise<void> };
