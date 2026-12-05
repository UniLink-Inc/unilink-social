// Results with structuredContent (MCP 2025-06-18). Each fixture follows the tool's outputSchema in UniLink-Core
// (UnilinkApp/Mcp/McpSocialOutput.cs): required fields always there, optional ones only when they have a value. The text of
// each reply says something else on purpose, so the assertions prove the values come from structuredContent.
import { describe, expect, it, vi } from 'vitest';
import { UniLinkError, UniLinkSocial } from '../src/index.js';
import { crlf, json, mockFetch, toolStructured, toolText } from './helpers.js';

function client(fetch: typeof globalThis.fetch) {
  return new UniLinkSocial({ apiKey: 'ulk_test', fetch, profileId: 42, sleep: vi.fn(async () => {}) });
}

/** A one-call client answering with `structured` (and a text that disagrees with it). */
function answering(structured: Record<string, unknown>, text = 'text answer') {
  const { fetch, calls } = mockFetch(toolStructured(text, structured));
  return { social: client(fetch), calls };
}

describe('structured results', () => {
  it('get_account_info: email, plan id and name, profiles with optional username and name', async () => {
    const { social } = answering(
      {
        email: 'owner@example.org',
        planId: 4,
        planName: 'Business',
        profiles: [{ id: 42, username: 'maria', name: 'Maria Studio' }, { id: 43 }],
      },
      crlf('Account: other@example.org', 'Plan: 1'),
    );
    expect(await social.account()).toEqual({
      email: 'owner@example.org',
      planId: 4,
      planName: 'Business',
      profiles: [
        { id: 42, username: 'maria', name: 'Maria Studio' },
        { id: 43, username: '', name: '' },
      ],
      text: crlf('Account: other@example.org', 'Plan: 1'),
    });
  });

  it('get_account_info with only the required profiles', async () => {
    const { social } = answering({ profiles: [] });
    expect(await social.account()).toEqual({ profiles: [], text: 'text answer' });
  });

  it('smm_list_connected_accounts: accounts, notConnected and every platform row with its status and note', async () => {
    const note = 'The TikTok account is linked to a block only; connect it for posting in the UniLink Dashboard';
    const { social, calls } = answering({
      profileId: 42,
      username: 'maria',
      platforms: [
        {
          platform: 'facebook',
          status: 'connected',
          accounts: [
            { id: 11, name: 'Maria Page', postsHere: false },
            { id: 12, name: 'Maria Shop', postsHere: true },
          ],
        },
        { platform: 'tiktok', status: 'action_needed', accounts: [], note },
        { platform: 'bluesky', status: 'not_connected', accounts: [] },
        { platform: 'slack', status: 'connected', accounts: [{ id: 7, postsHere: true }] },
      ],
    });
    const result = await social.accounts();
    expect(calls[0]!.rpc!.params).toEqual({ name: 'smm_list_connected_accounts', arguments: { profileId: 42 } });
    expect(result).toEqual({
      profileId: 42,
      username: 'maria',
      accounts: [
        { platform: 'facebook', label: 'Maria Page', id: 11, postsHere: false },
        { platform: 'facebook', label: 'Maria Shop', id: 12, postsHere: true },
        { platform: 'slack', label: '', id: 7, postsHere: true },
      ],
      notConnected: ['bluesky'],
      platforms: [
        {
          platform: 'facebook',
          status: 'connected',
          accounts: [
            { id: 11, name: 'Maria Page', postsHere: false },
            { id: 12, name: 'Maria Shop', postsHere: true },
          ],
        },
        { platform: 'tiktok', status: 'action_needed', accounts: [], note },
        { platform: 'bluesky', status: 'not_connected', accounts: [] },
        { platform: 'slack', status: 'connected', accounts: [{ id: 7, postsHere: true }] },
      ],
      text: 'text answer',
    });
  });

  it('publish_to_social: campaign, title, flags and per-platform rows; keeps the key it sent', async () => {
    const { social, calls } = answering(
      {
        campaignId: 812,
        title: 'Launch',
        status: 'partial',
        nextFreeSlot: false,
        idempotentReplay: false,
        platforms: [
          { platform: 'twitter', status: 'PUBLISHED', postId: 4410, platformPostId: '1', url: 'https://x.com/maria/status/1' },
          { platform: 'telegram', status: 'SKIPPED', error: 'Telegram is not connected' },
          { platform: 'threads', status: 'PROCESSING', postId: 4412 },
        ],
      },
      crlf('campaignId=1 status=failed idempotentReplay=true', 'twitter: FAILED'),
    );
    const result = await social.publish({ content: 'Hi', platforms: ['x', 'telegram', 'threads'], idempotencyKey: 'launch-1' });
    expect(calls[0]!.rpc!.params!.name).toBe('publish_to_social');
    expect(result).toEqual({
      campaignId: 812,
      title: 'Launch',
      status: 'partial',
      nextFreeSlot: false,
      idempotentReplay: false,
      idempotencyKey: 'launch-1',
      platforms: [
        { platform: 'twitter', status: 'PUBLISHED', postId: 4410, platformPostId: '1', url: 'https://x.com/maria/status/1' },
        { platform: 'telegram', status: 'SKIPPED', error: 'Telegram is not connected' },
        { platform: 'threads', status: 'PROCESSING', postId: 4412 },
      ],
      text: crlf('campaignId=1 status=failed idempotentReplay=true', 'twitter: FAILED'),
    });
  });

  it('schedule_social_post: scheduledAt, nextFreeSlot and an idempotent replay', async () => {
    const { social } = answering({
      campaignId: 813,
      status: 'scheduled',
      scheduledAt: '2031-05-06T13:00:00Z',
      nextFreeSlot: true,
      idempotentReplay: true,
      platforms: [{ platform: 'bluesky', status: 'SCHEDULED', postId: 4411 }],
    });
    const result = await social.schedule({ content: 'Soon', platforms: ['bluesky'], nextFreeSlot: true, idempotencyKey: 'k1' });
    expect(result).toEqual({
      campaignId: 813,
      status: 'scheduled',
      scheduledAt: '2031-05-06T13:00:00Z',
      nextFreeSlot: true,
      idempotentReplay: true,
      idempotencyKey: 'k1',
      platforms: [{ platform: 'bluesky', status: 'SCHEDULED', postId: 4411 }],
      text: 'text answer',
    });
  });

  it('create_social_draft: platforms and the dashboard link', async () => {
    const { social } = answering({
      campaignId: 900,
      title: 'Idea',
      status: 'draft',
      platforms: ['slack', 'discord'],
      dashboardUrl: 'https://unilink.us/social-planner',
    });
    expect(await social.draft({ content: 'D', platforms: ['slack', 'discord'] })).toEqual({
      campaignId: 900,
      title: 'Idea',
      status: 'draft',
      platforms: ['slack', 'discord'],
      dashboardUrl: 'https://unilink.us/social-planner',
      text: 'text answer',
    });
  });

  it('list_smm_campaigns: total, skip, hasMore, nextSkip, campaigns with post ids and codes', async () => {
    const { social } = answering({
      profileId: 42,
      total: 3,
      skip: 0,
      hasMore: true,
      nextSkip: 2,
      campaigns: [
        {
          id: 5,
          title: 'Hello',
          status: 'completed',
          platforms: ['twitter', 'linkedin'],
          createdAt: '2026-03-01T10:00:00Z',
          posts: [
            { platform: 'twitter', postId: 70, status: 'published', url: 'https://x.com/maria/status/70' },
            { platform: 'linkedin', postId: 71, status: 'needs_action' },
          ],
        },
        { id: 4, status: 'scheduled', platforms: ['bluesky'], createdAt: '2026-02-28T09:00:00Z', scheduledAt: '2031-05-06T13:00:00Z', posts: [] },
        { id: 3, status: 'publishing', platforms: ['unknown'], createdAt: '2026-02-27T09:00:00Z', posts: [{ platform: 'unknown', postId: 60, status: 'unknown' }] },
      ],
    });
    expect(await social.listPosts({ take: 2 })).toEqual({
      profileId: 42,
      total: 3,
      skip: 0,
      hasMore: true,
      nextSkip: 2,
      campaigns: [
        {
          id: 5,
          title: 'Hello',
          status: 'completed',
          platforms: ['twitter', 'linkedin'],
          createdAt: '2026-03-01T10:00:00Z',
          posts: [
            { platform: 'twitter', postId: 70, status: 'published', url: 'https://x.com/maria/status/70' },
            { platform: 'linkedin', postId: 71, status: 'needs_action' },
          ],
        },
        { id: 4, status: 'scheduled', platforms: ['bluesky'], createdAt: '2026-02-28T09:00:00Z', scheduledAt: '2031-05-06T13:00:00Z', posts: [] },
        { id: 3, status: 'publishing', platforms: ['unknown'], createdAt: '2026-02-27T09:00:00Z', posts: [{ platform: 'unknown', postId: 60, status: 'unknown' }] },
      ],
      text: 'text answer',
    });
  });

  it('list_smm_campaigns on the last page: no nextSkip', async () => {
    const { social } = answering({ profileId: 42, total: 0, skip: 0, hasMore: false, campaigns: [] });
    expect(await social.listPosts()).toMatchObject({ campaigns: [], total: 0, hasMore: false, nextSkip: null });
  });

  it('get_campaign_details: full content, created time, metrics with updatedAt, errors and totals', async () => {
    const content = 'Long post. '.repeat(30);
    const { social } = answering(
      {
        campaignId: 5,
        title: 'Hello',
        status: 'completed',
        createdAt: '2026-03-01T10:00:00Z',
        content,
        posts: [
          {
            platform: 'twitter',
            postId: 70,
            status: 'published',
            url: 'https://x.com/maria/status/70',
            metrics: { likes: 3, comments: 1, reposts: 2, impressions: 100, views: 50, updatedAt: '2026-03-02T08:00:00Z' },
          },
          { platform: 'linkedin', postId: 71, status: 'failed', error: 'token expired, reconnect' },
        ],
        totalLikes: 3,
        totalComments: 1,
      },
      crlf('Campaign #1 — "Other"', 'Status: Draft', `Content: ${content.slice(0, 200)}...`),
    );
    const details = await social.getPost(5);
    expect(details).toEqual({
      campaignId: 5,
      title: 'Hello',
      status: 'completed',
      createdAt: '2026-03-01T10:00:00Z',
      content,
      posts: [
        {
          platform: 'twitter',
          postId: 70,
          status: 'published',
          url: 'https://x.com/maria/status/70',
          metrics: { likes: 3, comments: 1, reposts: 2, impressions: 100, views: 50, updatedAt: '2026-03-02T08:00:00Z' },
        },
        { platform: 'linkedin', postId: 71, status: 'failed', error: 'token expired, reconnect' },
      ],
      totalLikes: 3,
      totalComments: 1,
      text: crlf('Campaign #1 — "Other"', 'Status: Draft', `Content: ${content.slice(0, 200)}...`),
    });
    expect(details.content!.length).toBeGreaterThan(200);
  });

  it('cancel_scheduled_post: campaign and draft status', async () => {
    const { social } = answering({ campaignId: 813, status: 'draft' });
    expect(await social.cancel(813)).toEqual({ campaignId: 813, status: 'draft', text: 'text answer' });
  });

  it('reschedule_social_post: the new time and whether it is the next free slot', async () => {
    const { social } = answering({ campaignId: 813, status: 'scheduled', scheduledAt: '2031-06-01T09:00:00Z', nextFreeSlot: false });
    expect(await social.reschedule({ campaignId: 813, scheduleAt: '2031-06-01T09:00:00Z' })).toEqual({
      campaignId: 813,
      status: 'scheduled',
      scheduledAt: '2031-06-01T09:00:00Z',
      nextFreeSlot: false,
      text: 'text answer',
    });
  });

  it('get_social_analytics: period, filter, posts and coverage', async () => {
    const coverage = 'Metrics are read for Facebook, Instagram, YouTube, TikTok, Bluesky and Pinterest.';
    const { social } = answering({
      profileId: 42,
      days: 30,
      platform: 'instagram',
      posts: [
        {
          platform: 'instagram',
          postId: 70,
          url: 'https://instagram.com/p/abc',
          publishedAt: '2026-03-01T10:00:00Z',
          likes: 10,
          comments: 2,
          reposts: 0,
          views: 300,
          impressions: 400,
          metricsUpdatedAt: '2026-03-02T08:00:00Z',
        },
        { platform: 'instagram', postId: 71, publishedAt: '2026-02-20T10:00:00Z', likes: 0, comments: 0, reposts: 0, views: 0, impressions: 0 },
      ],
      coverage,
    });
    expect(await social.analytics({ platform: 'instagram' })).toEqual({
      profileId: 42,
      days: 30,
      platform: 'instagram',
      posts: [
        {
          platform: 'instagram',
          postId: 70,
          url: 'https://instagram.com/p/abc',
          publishedAt: '2026-03-01T10:00:00Z',
          likes: 10,
          comments: 2,
          reposts: 0,
          views: 300,
          impressions: 400,
          metricsUpdatedAt: '2026-03-02T08:00:00Z',
        },
        { platform: 'instagram', postId: 71, publishedAt: '2026-02-20T10:00:00Z', likes: 0, comments: 0, reposts: 0, views: 0, impressions: 0 },
      ],
      coverage,
      text: 'text answer',
    });
  });

  it('get_brand_brief: fields by label', async () => {
    const { social } = answering({ profileId: 42, hasBrandVoice: true, fields: { brand: 'Maria Studio', tone: 'warm, direct' } });
    expect(await social.brandBrief()).toEqual({
      profileId: 42,
      hasBrandVoice: true,
      fields: { brand: 'Maria Studio', tone: 'warm, direct' },
      text: 'text answer',
    });
  });

  it('get_brand_brief without a brand voice: empty fields and the setup link', async () => {
    const { social } = answering({ profileId: 42, hasBrandVoice: false, fields: {}, setupUrl: 'https://unilink.us/social-planner/brand-projects' });
    expect(await social.brandBrief()).toEqual({
      profileId: 42,
      hasBrandVoice: false,
      fields: {},
      setupUrl: 'https://unilink.us/social-planner/brand-projects',
      text: 'text answer',
    });
  });
});

describe('structured results from a newer server', () => {
  it('ignores fields the SDK does not know, at every level', async () => {
    const { social } = answering({
      campaignId: 5,
      title: 'Hello',
      status: 'completed',
      createdAt: '2026-03-01T10:00:00Z',
      approvalState: 'approved',
      posts: [
        {
          platform: 'twitter',
          postId: 70,
          status: 'published',
          threadIndex: 0,
          metrics: { likes: 1, comments: 0, reposts: 0, impressions: 5, views: 2, bookmarks: 9 },
        },
      ],
      totalLikes: 1,
      totalComments: 0,
      totalBookmarks: 9,
    });
    expect(await social.getPost(5)).toEqual({
      campaignId: 5,
      title: 'Hello',
      status: 'completed',
      createdAt: '2026-03-01T10:00:00Z',
      posts: [{ platform: 'twitter', postId: 70, status: 'published', metrics: { likes: 1, comments: 0, reposts: 0, impressions: 5, views: 2 } }],
      totalLikes: 1,
      totalComments: 0,
      text: 'text answer',
    });
  });

  it('keeps a platform the SDK does not know in platforms but not in accounts', async () => {
    const { social } = answering({
      profileId: 42,
      platforms: [{ platform: 'mastodon', status: 'connected', accounts: [{ id: 3, name: 'maria', postsHere: true }], since: '2031' }],
    });
    expect(await social.accounts()).toEqual({
      profileId: 42,
      accounts: [],
      notConnected: [],
      platforms: [{ platform: 'mastodon', status: 'connected', accounts: [{ id: 3, name: 'maria', postsHere: true }] }],
      text: 'text answer',
    });
  });

  it('treats a field of the wrong type as absent', async () => {
    const { social } = answering({
      campaignId: 9,
      status: 'published',
      nextFreeSlot: false,
      idempotentReplay: false,
      platforms: [{ platform: 'twitter', status: 'PUBLISHED', postId: '7001', url: null }],
    });
    const result = await social.publish({ content: 'x', platforms: ['x'], idempotencyKey: 'k' });
    expect(result.platforms).toEqual([{ platform: 'twitter', status: 'PUBLISHED' }]);
  });
});

describe('a UniLink API without structured results', () => {
  it.each([
    ['absent', undefined],
    ['null', null],
    ['an array', [1, 2]],
    ['a string', 'campaignId=5'],
  ])('throws UNSUPPORTED_SERVER when structuredContent is %s', async (_label, structuredContent) => {
    const result = { content: [{ type: 'text', text: 'campaignId=901 status=published' }], ...(structuredContent === undefined ? {} : { structuredContent }) };
    const { fetch } = mockFetch(json({ jsonrpc: '2.0', id: 1, result }));
    const error = await client(fetch).publish({ content: 'x', platforms: ['x'], idempotencyKey: 'k' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UniLinkError);
    expect(error).toMatchObject({ code: 'UNSUPPORTED_SERVER', tool: 'publish_to_social', retryable: false });
    expect((error as Error).message).toMatch(/requires UniLink API with structured results \(December 2026 or later\)/);
  });

  it('does not repeat the call', async () => {
    const { fetch, calls } = mockFetch(toolText('Campaigns: none'));
    await expect(client(fetch).listPosts()).rejects.toMatchObject({ code: 'UNSUPPORTED_SERVER' });
    expect(calls).toHaveLength(1);
  });
});
