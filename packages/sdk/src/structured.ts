// Readers for the tools' structuredContent (MCP 2025-06-18): the same facts as the text, typed, as each tool's outputSchema
// declares them. A field without a value is left out by the server, never null. Only the fields listed here are read, so a
// field the server adds later is ignored; a field of the wrong type is treated as absent.

import {
  PLATFORMS,
  type AccountInfo,
  type AnalyticsPost,
  type BrandBrief,
  type CampaignDetails,
  type CampaignList,
  type CampaignPostDetails,
  type CampaignPostSummary,
  type CampaignRef,
  type CampaignSummary,
  type ConnectedAccount,
  type ConnectedAccounts,
  type ConnectedPlatform,
  type DraftResult,
  type Platform,
  type PlatformResult,
  type PostMetrics,
  type PostResult,
  type Profile,
  type RescheduleResult,
  type SocialAnalytics,
  type ToolResult,
} from './types.js';

type Json = Record<string, unknown>;

/** The result's structuredContent when it is a JSON object, else undefined (a server without the feature sends none). */
export function structuredOf(result: ToolResult): Json | undefined {
  return isObject(result.structuredContent) ? result.structuredContent : undefined;
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const objects = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);

/** Sets `out[key]` only when `value` is defined, so an absent field stays absent. */
function put<T extends object, K extends keyof T>(out: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) out[key] = value;
}

export function accountInfoFrom(s: Json, text: string): AccountInfo {
  const info: AccountInfo = {
    profiles: objects(s.profiles).map((p): Profile => ({ id: num(p.id) ?? 0, username: str(p.username) ?? '', name: str(p.name) ?? '' })),
    text,
  };
  put(info, 'email', str(s.email));
  const planId = num(s.planId);
  if (planId !== undefined) {
    info.plan = String(planId);
    info.planId = planId;
  }
  put(info, 'planName', str(s.planName));
  return info;
}

export function connectedAccountsFrom(s: Json, text: string): ConnectedAccounts {
  const platforms = objects(s.platforms).map((row): ConnectedPlatform => {
    const platform: ConnectedPlatform = {
      platform: str(row.platform) ?? '',
      status: str(row.status) ?? '',
      accounts: objects(row.accounts).map((a) => {
        const account: ConnectedPlatform['accounts'][number] = { id: num(a.id) ?? 0, postsHere: bool(a.postsHere) ?? false };
        put(account, 'name', str(a.name));
        return account;
      }),
    };
    put(platform, 'note', str(row.note));
    return platform;
  });

  const accounts: ConnectedAccount[] = [];
  const notConnected: Platform[] = [];
  for (const row of platforms) {
    if (!isPlatform(row.platform)) continue;
    for (const a of row.accounts) accounts.push({ platform: row.platform, label: a.name ?? '', id: a.id, postsHere: a.postsHere });
    if (row.status === 'not_connected' && !notConnected.includes(row.platform)) notConnected.push(row.platform);
  }
  const out: ConnectedAccounts = { accounts, notConnected, platforms, text };
  put(out, 'profileId', num(s.profileId));
  put(out, 'username', str(s.username));
  return out;
}

function platformResultFrom(p: Json): PlatformResult {
  const result: PlatformResult = { platform: str(p.platform) ?? '', status: str(p.status) ?? '' };
  put(result, 'postId', num(p.postId));
  put(result, 'platformPostId', str(p.platformPostId));
  put(result, 'url', str(p.url));
  put(result, 'error', str(p.error));
  return result;
}

/** The fields every campaign result shares: campaignId, status, title, scheduledAt. */
function campaignRefFrom(s: Json, text: string): CampaignRef {
  const ref: CampaignRef = { campaignId: num(s.campaignId) ?? 0, status: str(s.status) ?? 'unknown', text };
  put(ref, 'title', str(s.title));
  put(ref, 'scheduledAt', str(s.scheduledAt));
  return ref;
}

export function postResultFrom(s: Json, text: string, idempotencyKey: string): PostResult {
  const result: PostResult = {
    ...campaignRefFrom(s, text),
    idempotentReplay: bool(s.idempotentReplay) ?? false,
    idempotencyKey,
    platforms: objects(s.platforms).map(platformResultFrom),
  };
  put(result, 'nextFreeSlot', bool(s.nextFreeSlot));
  return result;
}

export function draftResultFrom(s: Json, text: string): DraftResult {
  const result: DraftResult = campaignRefFrom(s, text);
  if (Array.isArray(s.platforms)) result.platforms = strings(s.platforms);
  put(result, 'dashboardUrl', str(s.dashboardUrl));
  return result;
}

export const cancelResultFrom = campaignRefFrom;

export function rescheduleResultFrom(s: Json, text: string): RescheduleResult {
  const result: RescheduleResult = campaignRefFrom(s, text);
  put(result, 'nextFreeSlot', bool(s.nextFreeSlot));
  return result;
}

export function campaignListFrom(s: Json, text: string): CampaignList {
  const campaigns = objects(s.campaigns).map((c): CampaignSummary => {
    const summary: CampaignSummary = {
      id: num(c.id) ?? 0,
      title: str(c.title) ?? '',
      status: str(c.status) ?? '',
      platforms: strings(c.platforms),
      createdAt: str(c.createdAt) ?? '',
      posts: objects(c.posts).map((p) => {
        const post: CampaignPostSummary = { platform: str(p.platform) ?? '', status: str(p.status) ?? '' };
        put(post, 'postId', num(p.postId));
        put(post, 'url', str(p.url));
        return post;
      }),
    };
    put(summary, 'scheduledAt', str(c.scheduledAt));
    return summary;
  });
  const list: CampaignList = { campaigns, hasMore: bool(s.hasMore) ?? false, nextSkip: num(s.nextSkip) ?? null, text };
  put(list, 'total', num(s.total));
  put(list, 'skip', num(s.skip));
  put(list, 'profileId', num(s.profileId));
  return list;
}

function metricsFrom(m: Json): PostMetrics {
  const metrics: PostMetrics = {
    likes: num(m.likes) ?? 0,
    comments: num(m.comments) ?? 0,
    reposts: num(m.reposts) ?? 0,
    impressions: num(m.impressions) ?? 0,
    views: num(m.views) ?? 0,
  };
  put(metrics, 'updatedAt', str(m.updatedAt));
  return metrics;
}

export function campaignDetailsFrom(s: Json, text: string): CampaignDetails {
  const details: CampaignDetails = {
    campaignId: num(s.campaignId) ?? 0,
    title: str(s.title) ?? '',
    status: str(s.status) ?? '',
    posts: objects(s.posts).map((p) => {
      const post: CampaignPostDetails = { platform: str(p.platform) ?? '' };
      put(post, 'postId', num(p.postId));
      put(post, 'status', str(p.status));
      put(post, 'url', str(p.url));
      put(post, 'error', str(p.error));
      if (isObject(p.metrics)) post.metrics = metricsFrom(p.metrics);
      return post;
    }),
    text,
  };
  put(details, 'createdAt', str(s.createdAt));
  put(details, 'scheduledAt', str(s.scheduledAt));
  put(details, 'content', str(s.content));
  put(details, 'totalLikes', num(s.totalLikes));
  put(details, 'totalComments', num(s.totalComments));
  return details;
}

export function analyticsFrom(s: Json, text: string): SocialAnalytics {
  const posts = objects(s.posts).map((p): AnalyticsPost => {
    const post: AnalyticsPost = {
      platform: str(p.platform) ?? '',
      postId: num(p.postId) ?? 0,
      likes: num(p.likes) ?? 0,
      comments: num(p.comments) ?? 0,
      reposts: num(p.reposts) ?? 0,
      views: num(p.views) ?? 0,
      impressions: num(p.impressions) ?? 0,
    };
    put(post, 'url', str(p.url));
    put(post, 'publishedAt', str(p.publishedAt));
    put(post, 'metricsUpdatedAt', str(p.metricsUpdatedAt));
    return post;
  });
  const out: SocialAnalytics = { posts, text };
  put(out, 'profileId', num(s.profileId));
  put(out, 'days', num(s.days));
  put(out, 'platform', str(s.platform));
  put(out, 'coverage', str(s.coverage));
  return out;
}

export function brandBriefFrom(s: Json, text: string): BrandBrief {
  const brief: BrandBrief = { text };
  put(brief, 'profileId', num(s.profileId));
  put(brief, 'hasBrandVoice', bool(s.hasBrandVoice));
  if (isObject(s.fields))
    brief.fields = Object.fromEntries(Object.entries(s.fields).filter((e): e is [string, string] => typeof e[1] === 'string'));
  put(brief, 'setupUrl', str(s.setupUrl));
  return brief;
}
