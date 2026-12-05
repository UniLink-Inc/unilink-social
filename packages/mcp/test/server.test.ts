import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { UniLinkSocial } from '@unilink/social';
import { ALLOWED_TOOLS, createProxyServer } from '../src/server.js';
import { headerOf, json, mockFetch, toolError, toolStructured, toolText } from '../../sdk/test/helpers.js';

async function connect(fetch: typeof globalThis.fetch) {
  const upstream = new UniLinkSocial({ apiKey: 'ulk_test', fetch, maxRetries: 0 });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createProxyServer(upstream).connect(serverSide);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

const TOOLS = {
  tools: [
    {
      name: 'publish_to_social',
      description: 'Publish a post now',
      inputSchema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    },
  ],
};

describe('MCP proxy', () => {
  it('forwards tools/list to POST /mcp and returns the server list unchanged', async () => {
    const { fetch, calls } = mockFetch(json({ jsonrpc: '2.0', id: 1, result: TOOLS }));
    const client = await connect(fetch);

    const listed = await client.listTools();

    expect(listed.tools).toEqual(TOOLS.tools);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://unilink.us/mcp');
    expect(calls[0]?.rpc?.method).toBe('tools/list');
    expect(headerOf(calls[0]!, 'x-api-key')).toBe('ulk_test');
    expect(headerOf(calls[0]!, 'authorization')).toBeNull();
  });

  it('forwards tools/call with the name and arguments and returns the result', async () => {
    const { fetch, calls } = mockFetch(toolText('campaignId=1 status=published idempotentReplay=false'));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: { profileId: 42, content: 'Hi', platforms: ['bluesky'] } });

    expect(calls[0]?.rpc?.method).toBe('tools/call');
    expect(calls[0]?.rpc?.params).toEqual({ name: 'publish_to_social', arguments: { profileId: 42, content: 'Hi', platforms: ['bluesky'] } });
    expect(result.content).toEqual([{ type: 'text', text: 'campaignId=1 status=published idempotentReplay=false' }]);
    expect(result.isError).toBeFalsy();
  });

  it('passes outputSchema and structuredContent through untouched, so the client validates them', async () => {
    const outputSchema = {
      type: 'object',
      properties: { campaignId: { type: 'integer' }, status: { type: 'string', enum: ['published', 'scheduled', 'partial', 'failed'] } },
      required: ['campaignId', 'status'],
    };
    const structuredContent = { campaignId: 1, status: 'published', nextFreeSlot: false, futureField: { kept: true } };
    const { fetch } = mockFetch(
      json({ jsonrpc: '2.0', id: 1, result: { tools: [{ ...TOOLS.tools[0]!, outputSchema }] } }),
      toolStructured('campaignId=1 status=published idempotentReplay=false', structuredContent),
    );
    const client = await connect(fetch);

    const listed = await client.listTools();
    const result = await client.callTool({ name: 'publish_to_social', arguments: { content: 'Hi' } });

    expect(listed.tools[0]?.outputSchema).toEqual(outputSchema);
    expect(result.structuredContent).toEqual(structuredContent);
    expect(result.content).toEqual([{ type: 'text', text: 'campaignId=1 status=published idempotentReplay=false' }]);
  });

  it('passes a tool error through untouched', async () => {
    const { fetch } = mockFetch(toolError({ errorCode: 'BUSY', message: 'Another publish is running.', retryable: true }));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: {} });

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]!.text)).toEqual({
      success: false,
      errorCode: 'BUSY',
      message: 'Another publish is running.',
      retryable: true,
    });
  });

  it('keeps a JSON-RPC refusal (unknown tool, missing scope) a JSON-RPC error with the same code', async () => {
    const { fetch } = mockFetch(
      json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: "This API key is missing the scope 'social:write' that tool needs." } }),
    );
    const client = await connect(fetch);

    const call = client.callTool({ name: 'publish_to_social', arguments: {} });

    await expect(call).rejects.toBeInstanceOf(McpError);
    await expect(call).rejects.toMatchObject({ code: -32602 });
    await expect(call).rejects.toThrow(/social:write/);
  });

  it('turns a refused key into a readable tool error', async () => {
    const { fetch } = mockFetch(json({ error: 'invalid_api_key', error_description: 'The API key is invalid or revoked.' }, 401));
    const client = await connect(fetch);

    const result = await client.callTool({ name: 'publish_to_social', arguments: {} });

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content as Array<{ text: string }>)[0]!.text)).toEqual({
      success: false,
      errorCode: 'UNAUTHORIZED',
      message: 'The API key is invalid or revoked.',
      retryable: false,
    });
  });
});

describe('MCP proxy scope and failures', () => {
  const textOf = (result: unknown) => JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text);
  const offline = () => {
    throw new TypeError('fetch failed');
  };

  it('lists only the Social Planner tools', async () => {
    const all = {
      tools: [
        { name: 'publish_to_social', inputSchema: { type: 'object' } },
        { name: 'delete_block', inputSchema: { type: 'object' } },
        { name: 'list_smm_campaigns', inputSchema: { type: 'object' } },
        { name: 'create_product', inputSchema: { type: 'object' } },
      ],
    };
    const { fetch } = mockFetch(json({ jsonrpc: '2.0', id: 1, result: all }));
    const client = await connect(fetch);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['publish_to_social', 'list_smm_campaigns']);
    expect(ALLOWED_TOOLS.size).toBe(11);
  });

  it('refuses a tool outside the allowlist without calling UniLink', async () => {
    const { fetch, calls } = mockFetch();
    const client = await connect(fetch);
    const call = client.callTool({ name: 'delete_block', arguments: { blockId: 1 } });
    await expect(call).rejects.toBeInstanceOf(McpError);
    await expect(call).rejects.toMatchObject({ code: -32602 });
    expect(calls).toHaveLength(0);
  });

  it('says a post without an idempotencyKey may have gone out, and is not retryable', async () => {
    const { fetch } = mockFetch(offline);
    const client = await connect(fetch);
    const body = textOf(await client.callTool({ name: 'publish_to_social', arguments: { content: 'Hi', platforms: ['x'] } }));
    expect(body).toMatchObject({ success: false, errorCode: 'NETWORK_ERROR', retryable: false });
    expect(body.message).toMatch(/may have gone out.*list_smm_campaigns/);
  });

  it('says a post with an idempotencyKey can be repeated with the same key', async () => {
    const { fetch } = mockFetch(new Response('', { status: 524 }));
    const client = await connect(fetch);
    const body = textOf(
      await client.callTool({ name: 'schedule_social_post', arguments: { content: 'Hi', platforms: ['x'], idempotencyKey: 'k-9' } }),
    );
    expect(body).toMatchObject({ success: false, errorCode: 'HTTP_ERROR', retryable: true });
    expect(body.message).toContain('same idempotencyKey (k-9)');
  });

  it('marks a lost answer on a read tool retryable', async () => {
    const { fetch } = mockFetch(offline);
    const client = await connect(fetch);
    const body = textOf(await client.callTool({ name: 'list_smm_campaigns', arguments: { profileId: 1 } }));
    expect(body).toMatchObject({ errorCode: 'NETWORK_ERROR', retryable: true });
  });
});

describe('MCP proxy, refused requests', () => {
  const textOf = (result: unknown) => JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text);

  it('passes retryable and retryAfterSeconds through for a 429 that outlasted the retries', async () => {
    const { fetch } = mockFetch(new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
    const client = await connect(fetch);
    const body = textOf(await client.callTool({ name: 'publish_to_social', arguments: { content: 'Hi', platforms: ['x'] } }));
    expect(body).toEqual({ success: false, errorCode: 'RATE_LIMITED', message: 'UniLink answered HTTP 429.', retryable: true, retryAfterSeconds: 30 });
  });

  it('marks a 503 retryable', async () => {
    const { fetch } = mockFetch(new Response('', { status: 503 }));
    const client = await connect(fetch);
    const body = textOf(await client.callTool({ name: 'list_smm_campaigns', arguments: { profileId: 1 } }));
    expect(body).toMatchObject({ errorCode: 'UNAVAILABLE', retryable: true });
    expect(body).not.toHaveProperty('retryAfterSeconds');
  });
});
