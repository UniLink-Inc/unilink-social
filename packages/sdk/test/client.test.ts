import { describe, expect, it, vi } from 'vitest';
import {
  AuthenticationError,
  BusyError,
  InternalError,
  InvalidArgumentError,
  NotFoundError,
  RateLimitedError,
  SocialPlanRequiredError,
  UniLinkSocial,
  checkBaseUrl,
} from '../src/index.js';
import { ACCOUNT_TEXT, crlf, headerOf, json, mockFetch, toolError, toolText } from './helpers.js';

const PUBLISH_TEXT = crlf(
  'Post sent.',
  'Campaign ID: 901',
  'Title: "Hello"',
  '',
  'Platform results:',
  '  Twitter/X: SUCCESS — https://x.com/maria/status/1',
  '  LinkedIn: FAILED — token expired, reconnect',
  '',
  'Overall: 1/2 platforms accepted the post.',
  '',
  'campaignId=901 status=partial idempotentReplay=false',
  'twitter: PUBLISHED postId=7001 platformPostId=1 url=https://x.com/maria/status/1',
  'linkedin: FAILED postId=7002 error=token expired, reconnect',
);

function client(fetch: typeof globalThis.fetch, extra: Partial<ConstructorParameters<typeof UniLinkSocial>[0]> = {}) {
  const sleep = vi.fn(async (_ms: number) => {});
  return { social: new UniLinkSocial({ apiKey: 'ulk_test', fetch, sleep, ...extra }), sleep };
}

describe('request shape', () => {
  it('posts one JSON-RPC tools/call to /mcp with X-API-Key and the protocol header', async () => {
    const { fetch, calls } = mockFetch(toolText(ACCOUNT_TEXT));
    const { social } = client(fetch);

    const info = await social.account();

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://unilink.us/mcp');
    expect(call.url).not.toContain('ulk_test');
    expect(call.init.method).toBe('POST');
    expect(headerOf(call, 'X-API-Key')).toBe('ulk_test');
    expect(headerOf(call, 'Authorization')).toBeNull();
    expect(headerOf(call, 'Content-Type')).toBe('application/json');
    expect(headerOf(call, 'MCP-Protocol-Version')).toBe('2025-06-18');
    expect(call.rpc).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_account_info', arguments: {} } });
    expect(typeof call.rpc!.id).toBe('number');

    expect(info.email).toBe('owner@example.org');
    expect(info.profiles).toEqual([
      { id: 42, username: 'maria', name: 'Maria Studio' },
      { id: 43, username: 'second', name: 'Untitled' },
    ]);
  });

  it('honours baseUrl without a trailing slash', async () => {
    const { fetch, calls } = mockFetch(json({ jsonrpc: '2.0', id: 1, result: { tools: [] } }));
    const { social } = client(fetch, { baseUrl: 'https://staging.example.test/' });
    await social.listTools();
    expect(calls[0]!.url).toBe('https://staging.example.test/mcp');
    expect(calls[0]!.rpc!.method).toBe('tools/list');
  });
});

describe('publish', () => {
  it('resolves the first profile once, maps x to twitter, sends a generated idempotencyKey and reads the result lines', async () => {
    const { fetch, calls } = mockFetch(toolText(ACCOUNT_TEXT), toolText(PUBLISH_TEXT), toolText(PUBLISH_TEXT));
    const { social } = client(fetch);

    const result = await social.publish({ content: 'Hello', platforms: ['x', 'LinkedIn' as 'linkedin', 'x'] });
    await social.publish({ content: 'Again', platforms: ['linkedin'] });

    expect(calls.map((c) => c.rpc!.params!.name)).toEqual(['get_account_info', 'publish_to_social', 'publish_to_social']);
    const args = calls[1]!.rpc!.params!.arguments!;
    expect(args).toMatchObject({ profileId: 42, content: 'Hello', platforms: ['twitter', 'linkedin'] });
    expect(args.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(calls[2]!.rpc!.params!.arguments!.idempotencyKey).not.toBe(args.idempotencyKey);

    expect(result).toMatchObject({
      campaignId: 901,
      status: 'partial',
      idempotentReplay: false,
      idempotencyKey: args.idempotencyKey,
      platforms: [
        { platform: 'twitter', status: 'PUBLISHED', postId: 7001, platformPostId: '1', url: 'https://x.com/maria/status/1' },
        { platform: 'linkedin', status: 'FAILED', postId: 7002, error: 'token expired, reconnect' },
      ],
    });
    expect(result.text).toBe(PUBLISH_TEXT);
  });

  it('sends mediaUrls, title, platformOptions and a caller-given key untouched', async () => {
    const { fetch, calls } = mockFetch(toolText(PUBLISH_TEXT));
    const { social } = client(fetch, { profileId: 7 });
    await social.publish({
      content: 'Clip',
      platforms: ['tiktok'],
      mediaUrls: ['https://cdn.example.org/a.mp4'],
      title: 'Launch',
      platformOptions: { tiktok: { privacyLevel: 'public' } },
      idempotencyKey: 'launch-1',
    });
    expect(calls[0]!.rpc!.params!.arguments).toEqual({
      profileId: 7,
      content: 'Clip',
      platforms: ['tiktok'],
      mediaUrls: ['https://cdn.example.org/a.mp4'],
      title: 'Launch',
      platformOptions: { tiktok: { privacyLevel: 'public' } },
      idempotencyKey: 'launch-1',
    });
  });

  it('refuses an unknown platform or a bad key before any request', async () => {
    const { fetch, calls } = mockFetch();
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.publish({ content: 'x', platforms: ['myspace' as 'x'] })).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(social.publish({ content: 'x', platforms: ['x'], idempotencyKey: 'has space' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      field: 'idempotencyKey',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('schedule and reschedule', () => {
  it('sends scheduleAt as ISO 8601 from a Date', async () => {
    const text = crlf('Post scheduled for 2026-12-24 10:00 UTC.', '', 'campaignId=5 status=scheduled scheduledAt=2026-12-24T10:00:00Z idempotentReplay=false', 'twitter: SCHEDULED postId=9');
    const { fetch, calls } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 1 });
    const result = await social.schedule({ content: 'Soon', platforms: ['x'], scheduleAt: new Date('2026-12-24T10:00:00Z') });
    expect(calls[0]!.rpc!.params!.name).toBe('schedule_social_post');
    expect(calls[0]!.rpc!.params!.arguments).toMatchObject({ scheduleAt: '2026-12-24T10:00:00.000Z' });
    expect(calls[0]!.rpc!.params!.arguments).not.toHaveProperty('useNextFreeSlot');
    expect(result).toMatchObject({ campaignId: 5, status: 'scheduled', scheduledAt: '2026-12-24T10:00:00Z' });
  });

  it('maps nextFreeSlot to useNextFreeSlot and refuses both or neither', async () => {
    const { fetch, calls } = mockFetch(toolText(crlf('campaignId=6 status=scheduled scheduledAt=2026-12-25T09:00:00Z')));
    const { social } = client(fetch, { profileId: 1 });
    await social.reschedule({ campaignId: 6, nextFreeSlot: true });
    expect(calls[0]!.rpc!.params).toEqual({ name: 'reschedule_social_post', arguments: { profileId: 1, campaignId: 6, useNextFreeSlot: true } });

    await expect(social.schedule({ content: 'a', platforms: ['x'] } as never)).rejects.toBeInstanceOf(InvalidArgumentError);
    await expect(
      social.schedule({ content: 'a', platforms: ['x'], scheduleAt: '2026-12-25T09:00:00Z', nextFreeSlot: true } as never),
    ).rejects.toBeInstanceOf(InvalidArgumentError);
    expect(calls).toHaveLength(1);
  });
});

describe('error mapping', () => {
  it('maps a tool error to its typed class with field and does not retry it', async () => {
    const { fetch, calls } = mockFetch(
      toolError({ errorCode: 'SOCIAL_PLAN_REQUIRED', message: 'The month’s 5 free posts are used.', retryable: false, field: 'posts' }),
    );
    const { social } = client(fetch, { profileId: 1 });
    const error = await social.publish({ content: 'a', platforms: ['x'] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SocialPlanRequiredError);
    expect(error).toMatchObject({ code: 'SOCIAL_PLAN_REQUIRED', field: 'posts', retryable: false, tool: 'publish_to_social' });
    expect(calls).toHaveLength(1);
  });

  it('does not retry INTERNAL', async () => {
    const { fetch, calls } = mockFetch(toolError({ errorCode: 'INTERNAL', message: 'Something went wrong', retryable: false }));
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.draft({ content: 'a', platforms: ['x'] })).rejects.toBeInstanceOf(InternalError);
    expect(calls).toHaveLength(1);
  });

  it('maps NOT_FOUND', async () => {
    const { fetch } = mockFetch(toolError({ errorCode: 'NOT_FOUND', message: 'Campaign not found.', retryable: false }));
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.getPost(1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('turns a 401 into AuthenticationError with the server description', async () => {
    const { fetch } = mockFetch(json({ error: 'invalid_api_key', error_description: 'The API key is invalid, expired or revoked' }, 401));
    const { social } = client(fetch);
    await expect(social.account()).rejects.toMatchObject({
      name: 'AuthenticationError',
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'The API key is invalid, expired or revoked',
    });
  });

  it('turns a missing scope (-32602) into MISSING_SCOPE', async () => {
    const { fetch } = mockFetch(
      json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: "This API key is missing the scope 'profile:read' that get_account_info needs." } }),
    );
    const { social } = client(fetch);
    const error = await social.account().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error).toMatchObject({ code: 'MISSING_SCOPE', rpcCode: -32602 });
  });

  it('turns another JSON-RPC error into PROTOCOL_ERROR', async () => {
    const { fetch } = mockFetch(json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }, 413));
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.publish({ content: 'a', platforms: ['x'] })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', rpcCode: -32600, status: 413 });
  });

  it('reports a network failure as NETWORK_ERROR', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof globalThis.fetch;
    const { social } = client(fetch);
    await expect(social.account()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('retries', () => {
  it('repeats BUSY with the same idempotencyKey, waiting retryAfterSeconds', async () => {
    const { fetch, calls } = mockFetch(
      toolError({ errorCode: 'BUSY', message: 'Another post is being published.', retryable: true, retryAfterSeconds: 2 }),
      toolText(PUBLISH_TEXT),
    );
    const { social, sleep } = client(fetch, { profileId: 1 });
    const result = await social.publish({ content: 'a', platforms: ['x'] });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.rpc!.params!.arguments!.idempotencyKey).toBe(calls[0]!.rpc!.params!.arguments!.idempotencyKey);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(result.campaignId).toBe(901);
  });

  it('gives up after maxRetries and throws the typed error', async () => {
    const busy = () => toolError({ errorCode: 'RATE_LIMITED', message: 'Too many tool calls', retryable: true, retryAfterSeconds: 1 });
    const { fetch, calls } = mockFetch(busy(), busy(), busy());
    const { social, sleep } = client(fetch, { profileId: 1, maxRetries: 2 });
    await expect(social.listPosts()).rejects.toBeInstanceOf(RateLimitedError);
    expect(calls).toHaveLength(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('backs off exponentially when no retryAfterSeconds is given', async () => {
    const busy = () => toolError({ errorCode: 'BUSY', message: 'busy', retryable: true });
    const { fetch } = mockFetch(busy(), busy(), busy(), busy());
    const { social, sleep } = client(fetch, { profileId: 1 });
    await expect(social.cancel(3)).rejects.toBeInstanceOf(BusyError);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000]);
  });

  it('repeats HTTP 429 using Retry-After', async () => {
    const { fetch, calls } = mockFetch(new Response('', { status: 429, headers: { 'Retry-After': '3' } }), toolText(ACCOUNT_TEXT));
    const { social, sleep } = client(fetch);
    await social.account();
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(3000);
  });
});

describe('reading answers', () => {
  it('lists connected accounts per platform', async () => {
    const text = crlf(
      'Connected social accounts for @maria:',
      '',
      '  Facebook Page: Maria Studio (ID: 11) [posts go here]',
      '  Instagram: NOT connected',
      '  Twitter/X: @maria (ID: 12) [posts go here]',
      '  Twitter/X: @maria_alt (ID: 13)',
      '  Discord: #news in Maria HQ (ID: 14) [posts go here]',
      '  Slack: NOT connected',
    );
    const { fetch, calls } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    const result = await social.accounts();
    expect(calls[0]!.rpc!.params).toEqual({ name: 'smm_list_connected_accounts', arguments: { profileId: 42 } });
    expect(result.accounts).toEqual([
      { platform: 'facebook', label: 'Maria Studio', id: 11, postsHere: true },
      { platform: 'twitter', label: '@maria', id: 12, postsHere: true },
      { platform: 'twitter', label: '@maria_alt', id: 13, postsHere: false },
      { platform: 'discord', label: '#news in Maria HQ', id: 14, postsHere: true },
    ]);
    expect(result.notConnected).toEqual(['instagram', 'slack']);
  });

  it('lists campaigns with their posts and pagination', async () => {
    const text = crlf(
      'Campaigns for @maria (3 total, scheduled, showing 1-2):',
      '',
      '  [ID: 31] "Launch — part 1" — Scheduled — Twitter/X, LinkedIn — 2026-12-01 09:30',
      '    Scheduled: 2026-12-24T10:00:00Z',
      '    Twitter/X: Scheduled',
      '    LinkedIn: Scheduled',
      '',
      '  [ID: 30] "Hello" — Completed — Bluesky — 2026-11-30 08:00',
      '    Bluesky: Published — https://bsky.app/profile/maria/post/1',
      '',
      'Pagination: {"hasMore":true,"nextSkip":2}',
    );
    const { fetch, calls } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    const list = await social.listPosts({ status: 'scheduled', take: 2 });
    expect(calls[0]!.rpc!.params!.arguments).toEqual({ profileId: 42, status: 'scheduled', take: 2 });
    expect(list.total).toBe(3);
    expect(list.hasMore).toBe(true);
    expect(list.nextSkip).toBe(2);
    expect(list.campaigns).toEqual([
      {
        id: 31,
        title: 'Launch — part 1',
        status: 'Scheduled',
        platforms: ['Twitter/X', 'LinkedIn'],
        createdAt: '2026-12-01 09:30',
        scheduledAt: '2026-12-24T10:00:00Z',
        posts: [
          { platform: 'Twitter/X', status: 'Scheduled' },
          { platform: 'LinkedIn', status: 'Scheduled' },
        ],
      },
      {
        id: 30,
        title: 'Hello',
        status: 'Completed',
        platforms: ['Bluesky'],
        createdAt: '2026-11-30 08:00',
        posts: [{ platform: 'Bluesky', status: 'Published', url: 'https://bsky.app/profile/maria/post/1' }],
      },
    ]);
  });

  it('reads one campaign with metrics', async () => {
    const text = crlf(
      'Campaign #30 — "Hello"',
      'Status: Completed',
      'Created: 2026-11-30 08:00',
      'Content: Status: not a field',
      '',
      'Platform Results:',
      '  Bluesky:',
      '    Post ID: 501',
      '    Status: Published',
      '    URL: https://bsky.app/profile/maria/post/1',
      '    Metrics: Likes: 4, Comments: 1, Reposts: 2, Impressions: 0, Views: 9 (updated 2026-12-01 10:00 UTC)',
      '  LinkedIn:',
      '    Post ID: 502',
      '    Status: Failed',
      '    Error: token expired',
      '    Metrics: none recorded yet',
      '',
      'Total engagement: 4 likes, 1 comments',
    );
    const { fetch } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    const details = await social.getPost(30);
    expect(details).toMatchObject({ campaignId: 30, title: 'Hello', status: 'Completed' });
    expect(details.posts).toEqual([
      {
        platform: 'Bluesky',
        postId: 501,
        status: 'Published',
        url: 'https://bsky.app/profile/maria/post/1',
        metrics: { likes: 4, comments: 1, reposts: 2, impressions: 0, views: 9 },
      },
      { platform: 'LinkedIn', postId: 502, status: 'Failed', error: 'token expired' },
    ]);
  });

  it('reads analytics lines', async () => {
    const text = crlf(
      'Top 1 published post(s) of @maria by engagement (likes + comments + reposts), last 7 days:',
      'bluesky postId=501 url=https://bsky.app/p/1 publishedAt=2026-11-30T08:00:00Z likes=4 comments=1 reposts=2 views=9 impressions=0 metricsUpdatedAt=2026-12-01T10:00:00Z',
      '',
      'Measured: bluesky every 6 hours.',
    );
    const { fetch, calls } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    const result = await social.analytics({ days: 7 });
    expect(calls[0]!.rpc!.params).toEqual({ name: 'get_social_analytics', arguments: { profileId: 42, days: 7 } });
    expect(result.posts).toEqual([
      {
        platform: 'bluesky',
        postId: 501,
        url: 'https://bsky.app/p/1',
        publishedAt: '2026-11-30T08:00:00Z',
        likes: 4,
        comments: 1,
        reposts: 2,
        views: 9,
        impressions: 0,
        metricsUpdatedAt: '2026-12-01T10:00:00Z',
      },
    ]);
  });

  it('reads the draft and cancel lines', async () => {
    const { fetch, calls } = mockFetch(
      toolText(crlf('Draft saved; nothing was posted or scheduled.', 'Campaign ID: 77', '', 'campaignId=77 status=draft')),
      toolText(crlf('Scheduled post cancelled.', '', 'campaignId=78 status=draft')),
    );
    const { social } = client(fetch, { profileId: 42 });
    expect(await social.draft({ content: 'Idea', platforms: ['instagram'], title: 'T' })).toMatchObject({ campaignId: 77, status: 'draft' });
    expect(calls[0]!.rpc!.params).toEqual({
      name: 'create_social_draft',
      arguments: { profileId: 42, message: 'Idea', platforms: ['instagram'], title: 'T' },
    });
    expect(await social.cancel(78)).toMatchObject({ campaignId: 78, status: 'draft' });
    expect(calls[1]!.rpc!.params).toEqual({ name: 'cancel_scheduled_post', arguments: { profileId: 42, campaignId: 78 } });
  });
});

describe('uploadMedia', () => {
  it('posts multipart field "file" to the social-planner media route with X-API-Key', async () => {
    const uploaded = { url: 'https://cdn.unilink.us/m/abc.jpg', type: 'image', bytes: 3, contentType: 'image/jpeg' };
    const { fetch, calls } = mockFetch(json(uploaded));
    const { social } = client(fetch, { profileId: 42 });
    const result = await social.uploadMedia({ data: new Uint8Array([1, 2, 3]), filename: 'photo.jpg', contentType: 'image/jpeg' });
    expect(result).toEqual(uploaded);
    const call = calls[0]!;
    expect(call.url).toBe('https://unilink.us/api/profiles/42/social-planner/media');
    expect(call.init.method).toBe('POST');
    expect(headerOf(call, 'X-API-Key')).toBe('ulk_test');
    expect(headerOf(call, 'Authorization')).toBeNull();
    const form = call.init.body as FormData;
    const file = form.get('file') as Blob & { name?: string };
    expect(file.size).toBe(3);
    expect(file.type).toBe('image/jpeg');
    expect(file.name).toBe('photo.jpg');
  });

  it('says so when the server has no upload route yet', async () => {
    const { fetch } = mockFetch(new Response('', { status: 404 }));
    const { social } = client(fetch, { profileId: 42 });
    await expect(social.uploadMedia({ data: new Uint8Array([1]), filename: 'a.png' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
    });
  });
});

describe('lost answers on post calls', () => {
  const gateway = (status: number) => new Response('<html>error</html>', { status, headers: { 'Content-Type': 'text/html' } });

  it.each([502, 504, 524])('repeats a publish after HTTP %i with the same idempotencyKey', async (status) => {
    const { fetch, calls } = mockFetch(gateway(status), toolText(PUBLISH_TEXT.replace('idempotentReplay=false', 'idempotentReplay=true')));
    const { social } = client(fetch, { profileId: 1 });
    const result = await social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'key-1' });
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.rpc!.params!.arguments!.idempotencyKey)).toEqual(['key-1', 'key-1']);
    expect(result).toMatchObject({ campaignId: 901, idempotentReplay: true, idempotencyKey: 'key-1' });
  });

  it('repeats a schedule after a network failure, then BUSY, with the same key', async () => {
    const { fetch, calls } = mockFetch(
      () => {
        throw new TypeError('fetch failed');
      },
      toolError({ errorCode: 'BUSY', message: 'still running', retryable: true, retryAfterSeconds: null }),
      toolText(crlf('Scheduled.', 'campaignId=5 status=scheduled scheduledAt=2030-01-01T10:00:00Z idempotentReplay=true')),
    );
    const onRetry = vi.fn();
    const { social, sleep } = client(fetch, { profileId: 1, onRetry });
    const result = await social.schedule({ content: 'a', platforms: ['x'], nextFreeSlot: true });
    const keys = calls.map((c) => c.rpc!.params!.arguments!.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(result.idempotencyKey).toBe(keys[0]);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 15_000]);
    expect(onRetry.mock.calls.map((c) => c[0].error.code)).toEqual(['NETWORK_ERROR', 'BUSY']);
  });

  it('puts the idempotencyKey on the error when it gives up', async () => {
    const { fetch } = mockFetch(gateway(524), gateway(524));
    const { social } = client(fetch, { profileId: 1, maxRetries: 1 });
    await expect(social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'key-2' })).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status: 524,
      idempotencyKey: 'key-2',
    });
  });

  it('puts the key on a non-retryable tool error too', async () => {
    const { fetch } = mockFetch(toolError({ errorCode: 'NOT_CONNECTED', message: 'Connect X first.', retryable: false }));
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'key-3' })).rejects.toMatchObject({
      code: 'NOT_CONNECTED',
      idempotencyKey: 'key-3',
    });
  });

  it('does not repeat a call without an idempotencyKey after a lost answer', async () => {
    const { fetch, calls } = mockFetch(gateway(524));
    const { social } = client(fetch, { profileId: 1 });
    await expect(social.callTool('list_smm_campaigns', { profileId: 1 })).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 524 });
    expect(calls).toHaveLength(1);
  });

  it('stops waiting once maxRetryWaitMs would be exceeded', async () => {
    const { fetch, calls } = mockFetch(
      toolError({ errorCode: 'BUSY', message: 'busy', retryable: true, retryAfterSeconds: 40 }),
      toolError({ errorCode: 'BUSY', message: 'busy', retryable: true, retryAfterSeconds: 40 }),
    );
    const { social, sleep } = client(fetch, { profileId: 1 });
    await expect(social.cancel(3)).rejects.toBeInstanceOf(BusyError);
    expect(calls).toHaveLength(2);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([40_000]);
  });
});

describe('base URL', () => {
  it.each(['https://unilink.us', 'https://unilink.us/', 'http://localhost:5000', 'http://127.0.0.1:8080', 'http://[::1]:3000'])(
    'accepts %s',
    (url) => {
      expect(checkBaseUrl(url)).toBe(url.replace(/\/$/, ''));
    },
  );

  it.each(['http://unilink.us', 'http://localhost.evil.org', 'ftp://unilink.us', 'unilink.us'])('refuses %s', (url) => {
    expect(() => checkBaseUrl(url)).toThrow(InvalidArgumentError);
    expect(() => new UniLinkSocial({ apiKey: 'k', baseUrl: url })).toThrow(/baseUrl/);
  });
});

describe('uploadMedia limits', () => {
  it('waits out a 429 with Retry-After, then uploads', async () => {
    const uploaded = { url: 'https://cdn.unilink.us/m/a.jpg', type: 'image', bytes: 1, contentType: 'image/jpeg' };
    const { fetch, calls } = mockFetch(json({ message: 'Another upload is in progress.' }, 429, { 'Retry-After': '5' }), json(uploaded));
    const { social, sleep } = client(fetch, { profileId: 42 });
    expect(await social.uploadMedia({ data: new Uint8Array([1]), filename: 'a.jpg' })).toEqual(uploaded);
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it('throws RateLimitedError with retryAfterSeconds when the wait is too long (daily cap)', async () => {
    const { fetch, calls } = mockFetch(json({ message: 'Daily upload limit reached.' }, 429, { 'Retry-After': '36000' }));
    const { social } = client(fetch, { profileId: 42 });
    await expect(social.uploadMedia({ data: new Uint8Array([1]), filename: 'a.jpg' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: 36000,
      message: 'Daily upload limit reached.',
    });
    expect(calls).toHaveLength(1);
  });
});

describe('campaign details anchoring', () => {
  it('ignores a "Platform Results:" line inside the content', async () => {
    const text = crlf(
      'Campaign #31 — "Tricky"',
      'Status: Draft',
      'Created: 2026-11-30 08:00',
      'Content: Line one',
      'Platform Results:',
      '  Fake:',
      '    Post ID: 1',
      '',
      'No platform posts recorded for this campaign yet.',
    );
    const { fetch } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    expect(await social.getPost(31)).toMatchObject({ campaignId: 31, status: 'Draft', posts: [] });
  });

  it('reads the posts after the real header when the content contains one', async () => {
    const text = crlf(
      'Campaign #32 — "Tricky"',
      'Status: Completed',
      'Created: 2026-11-30 08:00',
      'Content: Platform Results:',
      'Status: fake',
      '',
      'Platform Results:',
      '  Bluesky:',
      '    Post ID: 9',
      '    Status: Published',
      '',
      'Total engagement: 0 likes, 0 comments',
    );
    const { fetch } = mockFetch(toolText(text));
    const { social } = client(fetch, { profileId: 42 });
    const details = await social.getPost(32);
    expect(details.status).toBe('Completed');
    expect(details.posts).toEqual([{ platform: 'Bluesky', postId: 9, status: 'Published' }]);
  });
});

describe('BUSY after a lost answer', () => {
  const lost = () => new Response('', { status: 524 });
  const busy = () => toolError({ errorCode: 'BUSY', message: 'still running', retryable: true, retryAfterSeconds: null });

  it('keeps asking every 15 s while the first call runs, past maxRetries, until the replay comes', async () => {
    const { fetch, calls } = mockFetch(lost(), busy(), busy(), busy(), toolText(PUBLISH_TEXT.replace('idempotentReplay=false', 'idempotentReplay=true')));
    const { social, sleep } = client(fetch, { profileId: 1 });
    const result = await social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'k-busy' });
    expect(calls).toHaveLength(5);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 15_000, 15_000, 15_000]);
    expect(result.idempotentReplay).toBe(true);
  });

  it('gives up with the key once maxRetryWaitMs is used up', async () => {
    const { fetch, calls } = mockFetch(lost(), busy(), busy(), busy(), busy());
    const { social, sleep } = client(fetch, { profileId: 1 });
    await expect(social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'k-busy' })).rejects.toMatchObject({
      code: 'BUSY',
      idempotencyKey: 'k-busy',
    });
    expect(calls).toHaveLength(5);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 15_000, 15_000, 15_000]);
  });

  it('keeps the short backoff for BUSY when no answer was lost', async () => {
    const { fetch } = mockFetch(busy(), busy(), busy(), busy());
    const { social, sleep } = client(fetch, { profileId: 1 });
    await expect(social.publish({ content: 'a', platforms: ['x'], idempotencyKey: 'k' })).rejects.toBeInstanceOf(BusyError);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000]);
  });
});
