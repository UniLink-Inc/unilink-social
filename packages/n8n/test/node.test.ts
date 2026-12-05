import { describe, expect, it, vi } from 'vitest';
import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { UniLinkApi } from '../credentials/UniLinkApi.credentials.js';
import { checkBaseUrl, idempotencyKey, toUtcIso, UniLink } from '../nodes/UniLink/UniLink.node.js';

const answer = (result: Record<string, unknown>) => ({ statusCode: 200, body: { jsonrpc: '2.0', id: 1, result } });
/** A tool's answer as UniLink sends it: the text block plus structuredContent. */
const reply = (structuredContent: Record<string, unknown>, text = 'text answer') => answer({ content: [{ type: 'text', text }], structuredContent });
/** A text-only answer: a tool error, or a UniLink API older than the node needs. */
const textOnly = (text: string, isError = false) => answer({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
const posted = (campaignId: number, status = 'published') => reply({ campaignId, status, nextFreeSlot: false, idempotentReplay: false, platforms: [] });

/** A fake n8n context: node parameters per item, and a recorded httpRequestWithAuthentication. */
function context(
  params: Record<string, unknown>[],
  replies: unknown[],
  continueOnFail = false,
  env: { runIndex?: number; timezone?: string; baseUrl?: string } = {},
) {
  const http = vi.fn(async () => replies.shift());
  const ctx = {
    getInputData: () => params.map(() => ({ json: {} })),
    getNodeParameter: (name: string, i: number, fallback?: unknown) => params[i]?.[name] ?? fallback,
    getCurrentNodeParameter: (name: string) => params[0]?.[name],
    getCredentials: async () => ({ apiKey: 'ulk_test', baseUrl: env.baseUrl ?? 'https://unilink.us/' }),
    getExecutionId: () => 'exec:123',
    getInstanceId: () => 'instance-a',
    getWorkflow: () => ({ id: 'wf1', name: 'W', active: false }),
    getWorkflowDataProxy: () => ({ $runIndex: env.runIndex ?? 0 }),
    getTimezone: () => env.timezone ?? 'UTC',
    getNode: () => ({ name: 'UniLink', type: 'uniLink', typeVersion: 1, position: [0, 0], parameters: {} }),
    continueOnFail: () => continueOnFail,
    helpers: { httpRequestWithAuthentication: http },
  };
  return { ctx, http };
}

describe('n8n node', () => {
  it('publishes through the uniLinkApi credential with a per-item idempotency key', async () => {
    const { ctx, http } = context(
      [{ operation: 'publish', profileId: '42', content: 'Hi', platforms: ['twitter'], mediaUrls: 'https://e.org/a.jpg\r\nhttps://res.cloudinary.com/d/image/upload/w_500,h_300/b.jpg\n', tiktokPrivacy: '' }],
      [
        reply({
          campaignId: 9,
          status: 'partial',
          nextFreeSlot: false,
          idempotentReplay: false,
          platforms: [{ platform: 'twitter', status: 'PUBLISHED', postId: 1, url: 'https://x.com/a' }],
        }),
      ],
    );

    const [out] = await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);

    expect(http).toHaveBeenCalledTimes(1);
    const [credential, request] = http.mock.calls[0] as unknown as [string, { url: string; body: { method: string; params: unknown } }];
    expect(credential).toBe('uniLinkApi');
    expect(request.url).toBe('https://unilink.us/mcp');
    expect(request.body.method).toBe('tools/call');
    expect(request.body.params).toEqual({
      name: 'publish_to_social',
      arguments: {
        profileId: 42,
        platforms: ['twitter'],
        mediaUrls: ['https://e.org/a.jpg', 'https://res.cloudinary.com/d/image/upload/w_500,h_300/b.jpg'],
        content: 'Hi',
        idempotencyKey: idempotencyKey(['instance-a', 'wf1', 'exec:123', 0, 0]),
      },
    });
    expect(out?.[0]?.json).toMatchObject({ campaignId: 9, status: 'partial', idempotentReplay: false, platforms: [{ platform: 'twitter', status: 'PUBLISHED', postId: 1 }] });
  });

  it('schedules into the next free slot, drafts with message, lists and cancels', async () => {
    const { ctx, http } = context(
      [
        { operation: 'schedule', profileId: 42, content: 'S', platforms: ['bluesky'], when: 'nextSlot' },
        { operation: 'draft', profileId: 42, content: 'D', platforms: ['slack'] },
        { operation: 'list', profileId: 42, status: 'draft', take: 5 },
        { operation: 'cancel', profileId: 42, campaignId: 77 },
      ],
      [
        reply({ campaignId: 1, status: 'scheduled', scheduledAt: '2030-01-01T10:00:00Z', nextFreeSlot: true, idempotentReplay: false, platforms: [] }),
        reply({ campaignId: 2, status: 'draft', platforms: ['slack'], dashboardUrl: 'https://unilink.us/social-planner' }),
        reply({ profileId: 42, total: 1, skip: 0, hasMore: false, campaigns: [] }),
        reply({ campaignId: 77, status: 'draft' }),
      ],
    );

    const [out] = await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);

    const sent = http.mock.calls.map((c) => (c as unknown as [string, { body: { params: { name: string; arguments: Record<string, unknown> } } }])[1].body.params);
    expect(sent[0]).toMatchObject({ name: 'schedule_social_post', arguments: { useNextFreeSlot: true, content: 'S' } });
    expect(sent[0]?.arguments).not.toHaveProperty('scheduleAt');
    expect(sent[1]).toEqual({ name: 'create_social_draft', arguments: { profileId: 42, platforms: ['slack'], message: 'D' } });
    expect(sent[2]).toEqual({ name: 'list_smm_campaigns', arguments: { profileId: 42, status: 'draft', take: 5 } });
    expect(sent[3]).toEqual({ name: 'cancel_scheduled_post', arguments: { profileId: 42, campaignId: 77 } });
    expect(out?.[0]?.json).toMatchObject({ status: 'scheduled', scheduledAt: '2030-01-01T10:00:00Z' });
    expect(out?.[2]?.json).toMatchObject({ total: 1, hasMore: false, campaigns: [] });
  });

  it('reports a tool error with its code, and keeps going when Continue On Fail is set', async () => {
    const { ctx } = context(
      [{ operation: 'cancel', profileId: 42, campaignId: 1 }],
      [textOnly(JSON.stringify({ success: false, errorCode: 'NOT_FOUND', message: 'No such campaign.', retryable: false }), true)],
      true,
    );
    const [out] = await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);
    expect(out?.[0]?.json).toEqual({ error: '[NOT_FOUND] No such campaign.' });

    const failing = context([{ operation: 'cancel', profileId: 42, campaignId: 1 }], [{ statusCode: 401, body: { error: 'invalid_api_key', error_description: 'Revoked.' } }]);
    await expect(new UniLink().execute.call(failing.ctx as unknown as IExecuteFunctions)).rejects.toThrow('UniLink refused the API key: Revoked.');
  });

  it('outputs structuredContent plus the text', async () => {
    const structured = {
      campaignId: 812,
      title: 'Launch',
      status: 'partial',
      nextFreeSlot: false,
      idempotentReplay: false,
      platforms: [
        { platform: 'twitter', status: 'PUBLISHED', postId: 4410, url: 'https://x.com/a' },
        { platform: 'telegram', status: 'SKIPPED', error: 'Telegram is not connected' },
      ],
    };
    const list = { profileId: 42, total: 3, skip: 0, hasMore: true, nextSkip: 1, campaigns: [{ id: 5, status: 'completed', platforms: ['twitter'], createdAt: '2026-03-01T10:00:00Z', posts: [] }] };
    const text = 'Sent.\r\ncampaignId=1 status=failed idempotentReplay=true\r\n';
    const { ctx } = context(
      [
        { operation: 'publish', profileId: 42, content: 'Hi', platforms: ['twitter', 'telegram'] },
        { operation: 'list', profileId: 42, take: 1 },
      ],
      [reply(structured, text), reply(list, 'Campaigns for @maria (3 total, showing 1-1):\r\n')],
    );

    const [out] = await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);

    expect(out?.[0]?.json).toEqual({ ...structured, text });
    expect(out?.[1]?.json).toEqual({ ...list, text: 'Campaigns for @maria (3 total, showing 1-1):\r\n' });
  });

  it('loads profiles and the connected platforms of the chosen profile', async () => {
    const { ctx } = context(
      [{ profileId: 42 }],
      [
        reply({ planId: 1, profiles: [{ id: 42, username: 'maria', name: 'Maria Studio' }, { id: 43, username: 'second' }] }),
        reply({
          profileId: 42,
          platforms: [
            { platform: 'facebook', status: 'connected', accounts: [{ id: 5, name: 'Old Page', postsHere: false }, { id: 6, name: 'Maria Studio', postsHere: true }] },
            { platform: 'tiktok', status: 'action_needed', accounts: [], note: 'Connect it for posting in the UniLink Dashboard' },
            { platform: 'instagram', status: 'not_connected', accounts: [] },
            { platform: 'twitter', status: 'connected', accounts: [{ id: 7, name: 'maria', postsHere: true }] },
          ],
        }),
      ],
    );
    const node = new UniLink();
    const load = ctx as unknown as ILoadOptionsFunctions;
    expect(await node.methods.loadOptions.getProfiles.call(load)).toEqual([
      { name: '@maria (Maria Studio)', value: 42 },
      { name: '@second (Untitled)', value: 43 },
    ]);
    expect(await node.methods.loadOptions.getPlatforms.call(load)).toEqual([
      { name: 'Facebook: Maria Studio', value: 'facebook' },
      { name: 'X (Twitter): maria', value: 'twitter' },
    ]);
  });

  it('reports a UniLink API without structured results as UNSUPPORTED_SERVER, in operations and option lists', async () => {
    const { ctx } = context([{ operation: 'cancel', profileId: 42, campaignId: 1 }], [textOnly('campaignId=1 status=draft')], true);
    const [out] = await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);
    expect(out?.[0]?.json).toEqual({
      error:
        '[UNSUPPORTED_SERVER] cancel_scheduled_post answered without a structured result. This node requires UniLink API with structured results (December 2026 or later).',
    });

    const load = context([{ profileId: 42 }], [textOnly('Account: owner@example.org')]).ctx as unknown as ILoadOptionsFunctions;
    await expect(new UniLink().methods.loadOptions.getProfiles.call(load)).rejects.toThrow(/^\[UNSUPPORTED_SERVER\]/);
  });
});

describe('n8n node, fix round 1', () => {
  const post = { operation: 'publish', profileId: 42, content: 'Hi', platforms: ['twitter'] };
  const keyOf = (http: ReturnType<typeof vi.fn>, n = 0) =>
    (http.mock.calls[n] as unknown as [string, { body: { params: { arguments: { idempotencyKey: string } } } }])[1].body.params.arguments
      .idempotencyKey;

  it('gives each loop batch its own idempotency key although item indexes repeat', async () => {
    const first = context([post], [posted(1)], false, { runIndex: 0 });
    const second = context([post], [posted(2)], false, { runIndex: 1 });
    await new UniLink().execute.call(first.ctx as unknown as IExecuteFunctions);
    await new UniLink().execute.call(second.ctx as unknown as IExecuteFunctions);
    const a = keyOf(first.http);
    const b = keyOf(second.http);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(b).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it('builds the key from instance, workflow, execution, run and item', () => {
    const base = ['instance-a', 'wf1', '123', 0, 0];
    const key = idempotencyKey(base);
    expect(idempotencyKey([...base])).toBe(key);
    for (let i = 0; i < base.length; i++) {
      const changed = [...base];
      changed[i] = typeof changed[i] === 'number' ? 1 : 'other';
      expect(idempotencyKey(changed)).not.toBe(key);
    }
    expect(key).toMatch(/^n8n-[0-9a-f]{28}$/);
  });

  it('reads Schedule At in the workflow time zone', async () => {
    const { ctx, http } = context(
      [{ operation: 'schedule', profileId: 42, content: 'S', platforms: ['bluesky'], when: 'at', scheduleAt: '2030-07-01T10:00:00' }],
      [posted(1, 'scheduled')],
      false,
      { timezone: 'Europe/Kyiv' },
    );
    await new UniLink().execute.call(ctx as unknown as IExecuteFunctions);
    const args = (http.mock.calls[0] as unknown as [string, { body: { params: { arguments: { scheduleAt: string } } } }])[1].body.params
      .arguments;
    expect(args.scheduleAt).toBe('2030-07-01T07:00:00.000Z');
  });

  it('converts wall time across time zones and keeps an explicit offset', () => {
    expect(toUtcIso('2030-01-15T10:00:00', 'America/New_York')).toBe('2030-01-15T15:00:00.000Z');
    expect(toUtcIso('2030-07-15T10:00:00', 'America/New_York')).toBe('2030-07-15T14:00:00.000Z');
    expect(toUtcIso('2030-01-15T10:00:00.000', 'UTC')).toBe('2030-01-15T10:00:00.000Z');
    expect(toUtcIso('2030-01-15T10:00:00+02:00', 'America/New_York')).toBe('2030-01-15T08:00:00.000Z');
    expect(() => toUtcIso('soon', 'UTC')).toThrow(/not a date/);
  });

  it('refuses a credential base URL that is not https (except localhost)', async () => {
    expect(checkBaseUrl('http://localhost:5000/')).toBe('http://localhost:5000');
    expect(() => checkBaseUrl('http://unilink.us')).toThrow(/https/);
    const { ctx, http } = context([post], [], false, { baseUrl: 'http://unilink.us' });
    await expect(new UniLink().execute.call(ctx as unknown as IExecuteFunctions)).rejects.toThrow(/must use https/);
    expect(http).not.toHaveBeenCalled();
  });

  it('can be used as an AI agent tool', () => {
    expect(new UniLink().description.usableAsTool).toBe(true);
  });
});

describe('credential test request', () => {
  /** Evaluates the n8n expression `={{ … }}` the way n8n would, for one Base URL. */
  const resolve = (baseUrl: string) => {
    const expression = String(new UniLinkApi().test.request.baseURL);
    const body = expression.replace(/^=\{\{/, '').replace(/\}\}$/, '');
    return new Function('$credentials', `return (${body});`)({ baseUrl }) as string;
  };

  it.each(['https://unilink.us', 'https://unilink.us/', 'http://localhost:5000', 'http://127.0.0.1', 'http://[::1]:3000/'])('tests %s as given', (url) => {
    expect(resolve(url)).toBe(url);
  });

  it.each(['http://unilink.us', 'http://localhost.evil.org', 'http://127.0.0.1.evil.org', 'ftp://unilink.us'])('never sends the key to %s', (url) => {
    expect(resolve(url)).toBe('https://base-url-must-use-https.invalid');
  });
});
