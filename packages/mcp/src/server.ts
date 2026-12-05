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

/**
 * The Social Planner tools this server exposes. The hosted endpoint has many more (blocks, store, CRM...); a model that
 * only needs to post should not see or call them.
 */
export const ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'get_account_info',
  'smm_list_connected_accounts',
  'publish_to_social',
  'schedule_social_post',
  'create_social_draft',
  'list_smm_campaigns',
  'get_campaign_details',
  'cancel_scheduled_post',
  'reschedule_social_post',
  'get_social_analytics',
  'get_brand_brief',
]);

/** Tools that create a post or a draft: repeating one after a lost answer can create it twice unless it has an idempotencyKey. */
const POST_TOOLS = new Set(['publish_to_social', 'schedule_social_post', 'create_social_draft']);

/** The part of the SDK client the proxy needs: one raw JSON-RPC request to the hosted endpoint. */
export type UpstreamClient = Pick<UniLinkSocial, 'request'>;

/**
 * A stdio MCP server that forwards tools/list and tools/call to UniLink's hosted MCP endpoint for the Social Planner
 * tools (ALLOWED_TOOLS), so their schemas and descriptions always match the server. Tool errors (isError results) pass
 * through untouched.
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
      const listed = await upstream.request<ListToolsResult>('tools/list', request.params?.cursor ? { cursor: request.params.cursor } : {});
      return { ...listed, tools: (listed.tools ?? []).filter((tool) => ALLOWED_TOOLS.has(tool.name)) };
    } catch (error) {
      throw toMcpError(error);
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const { name, arguments: args = {} } = request.params;
    // The same code the hosted endpoint uses for a tool it does not have.
    if (!ALLOWED_TOOLS.has(name)) throw new McpError(-32602, `Unknown tool: ${name}. This server exposes the Social Planner tools only.`);
    try {
      return await upstream.request<CallToolResult>('tools/call', { name, arguments: args });
    } catch (error) {
      // The server's own refusals (unknown tool, missing scope) stay JSON-RPC errors, as they are upstream.
      if (error instanceof UniLinkError && error.rpcCode !== undefined) throw toMcpError(error);
      // Auth and network failures become a tool error the model can read and explain, in the server's error shape.
      return failure(error, name, args);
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

function failure(error: unknown, tool: string, args: Record<string, unknown>): CallToolResult {
  const known = error instanceof UniLinkError;
  let message: string = (error as Error)?.message ?? String(error);
  let retryable = false;
  // No answer, or a gateway error: the call may or may not have run on the server.
  const ambiguous = known && (error.code === 'NETWORK_ERROR' || (error.code === 'HTTP_ERROR' && (error.status ?? 0) >= 500));
  if (ambiguous) {
    const key = typeof args.idempotencyKey === 'string' && args.idempotencyKey ? args.idempotencyKey : undefined;
    if (!POST_TOOLS.has(tool)) retryable = true;
    else if (key) {
      retryable = true;
      message += ` Repeat the call with the same idempotencyKey (${key}): it cannot post twice.`;
    } else {
      message += ' The post may have gone out. Call list_smm_campaigns and check before posting again.';
    }
  }
  // HTTP 429 / 503 that outlasted the SDK's retries: nothing ran, so the model may repeat after retryAfterSeconds.
  const refused = known && (error.code === 'RATE_LIMITED' || error.code === 'UNAVAILABLE');
  if (refused) retryable = error.retryable;
  const body = {
    success: false,
    errorCode: known ? error.code : 'INTERNAL',
    message,
    retryable,
    ...(refused && error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
  };
  return { content: [{ type: 'text', text: JSON.stringify(body) }], isError: true };
}
