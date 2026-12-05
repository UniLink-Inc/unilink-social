import { vi } from 'vitest';

export interface Call {
  url: string;
  init: RequestInit;
  /** The JSON-RPC body, for POST /mcp calls. */
  rpc?: { jsonrpc: string; id: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
}

type Reply = Response | ((call: Call) => Response);

/** A fetch that answers from a queue and records every call. */
export function mockFetch(...replies: Reply[]) {
  const calls: Call[] = [];
  const queue = [...replies];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const call: Call = { url, init };
    if (typeof init.body === 'string') call.rpc = JSON.parse(init.body);
    calls.push(call);
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch #${calls.length}: ${url}`);
    return typeof next === 'function' ? next(call) : next;
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** A tools/call result with one text block and no structuredContent (a UniLink API older than this SDK needs). */
export const toolText = (text: string, id = 1) => json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });

/** A tools/call result as POST /mcp sends it (MCP 2025-06-18): the text block plus structuredContent. */
export const toolStructured = (text: string, structuredContent: Record<string, unknown>, id = 1) =>
  json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], structuredContent } });

/** A tool error as the server shapes it (McpToolException.ToJson inside an isError result). */
export const toolError = (body: Record<string, unknown>, id = 1) =>
  json({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: JSON.stringify({ success: false, ...body }) }], isError: true },
  });

/** Server text uses CRLF line ends. */
export const crlf = (...lines: string[]) => lines.join('\r\n') + '\r\n';

/** get_account_info's structuredContent: an account with two profiles. */
export const ACCOUNT = {
  email: 'owner@example.org',
  planId: 1,
  planName: 'Free',
  profiles: [
    { id: 42, username: 'maria', name: 'Maria Studio' },
    { id: 43, username: 'second', name: 'Untitled' },
  ],
};

export const headerOf = (call: Call, name: string): string | null => new Headers(call.init.headers).get(name);
