import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type ListToolsResult,
} from '@modelcontextprotocol/sdk/types.js';
import { UniLinkError, type UniLinkSocial } from '@unilink/social';

export const SERVER_NAME = 'unilink-social';
export const SERVER_VERSION = '0.1.0';

/** The part of the SDK client the proxy needs: one raw JSON-RPC request to the hosted endpoint. */
export type UpstreamClient = Pick<UniLinkSocial, 'request'>;

/**
 * A stdio MCP server that forwards tools/list and tools/call to UniLink's hosted MCP endpoint, so the tool list,
 * schemas and descriptions always match the server. Tool errors (isError results) pass through untouched.
 */
export function createProxyServer(upstream: UpstreamClient): Server {
  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'UniLink Social Planner: publish, schedule and draft posts on 13 social networks. ' +
        'Call smm_list_connected_accounts first to see where posts can go.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    try {
      return await upstream.request<ListToolsResult>('tools/list', request.params?.cursor ? { cursor: request.params.cursor } : {});
    } catch (error) {
      throw toMcpError(error);
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const { name, arguments: args = {} } = request.params;
    try {
      return await upstream.request<CallToolResult>('tools/call', { name, arguments: args });
    } catch (error) {
      // The server's own refusals (unknown tool, missing scope) stay JSON-RPC errors, as they are upstream.
      if (error instanceof UniLinkError && error.rpcCode !== undefined) throw toMcpError(error);
      // Auth and network failures become a tool error the model can read and explain, in the server's error shape.
      return failure(error);
    }
  });

  return server;
}

function toMcpError(error: unknown): Error {
  if (error instanceof UniLinkError) {
    // -32603 (internal error) for failures without a JSON-RPC code: HTTP auth, network.
    return new McpError(error.rpcCode ?? -32603, `${error.code}: ${error.message}`);
  }
  return error instanceof Error ? error : new Error(String(error));
}

function failure(error: unknown): CallToolResult {
  const known = error instanceof UniLinkError;
  const body = {
    success: false,
    errorCode: known ? error.code : 'INTERNAL',
    message: (error as Error)?.message ?? String(error),
    retryable: known ? error.code === 'NETWORK_ERROR' : false,
  };
  return { content: [{ type: 'text', text: JSON.stringify(body) }], isError: true };
}
