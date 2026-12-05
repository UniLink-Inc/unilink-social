// Readers for the tools' text answers, used when a result carries no structuredContent (servers before the next UniLink
// release; see structured.ts). The server answers every tool in text (one `text` content block); the post tools end it with
// machine-readable lines, the others are read line by line. Lines end in \r\n (the server is .NET).

import type {
  AccountInfo,
  AnalyticsPost,
  CampaignDetails,
  CampaignList,
  CampaignPostDetails,
  CampaignRef,
  CampaignSummary,
  ConnectedAccount,
  ConnectedAccounts,
  Platform,
  PlatformResult,
  PostMetrics,
  ToolResult,
} from './types.js';

const lines = (text: string): string[] => text.split(/\r?\n/);

/** The text of a tool result: its text content blocks, joined. */
export function resultText(result: ToolResult): string {
  return (result.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n');
}

export function parseAccountInfo(text: string): AccountInfo {
  const info: AccountInfo = { profiles: [], text };
  for (const line of lines(text)) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^Account: (.*)$/))) info.email = m[1];
    else if ((m = line.match(/^Plan: (.*)$/))) info.plan = m[1];
    else if ((m = line.match(/^\s+- \[ID: (\d+)\] @(\S*) — (.*)$/)))
      info.profiles.push({ id: Number(m[1]), username: m[2] ?? '', name: m[3] ?? '' });
  }
  return info;
}

const DISPLAY_TO_PLATFORM: Record<string, Platform> = {
  facebook: 'facebook',
  'facebook page': 'facebook',
  instagram: 'instagram',
  'twitter/x': 'twitter',
  twitter: 'twitter',
  linkedin: 'linkedin',
  telegram: 'telegram',
  pinterest: 'pinterest',
  threads: 'threads',
  discord: 'discord',
  youtube: 'youtube',
  tiktok: 'tiktok',
  bluesky: 'bluesky',
  wordpress: 'wordpress',
  slack: 'slack',
};

/** The platform key of a display name the server prints ("Twitter/X", "Facebook Page"), or undefined. */
export function platformFromDisplay(name: string): Platform | undefined {
  return DISPLAY_TO_PLATFORM[name.trim().toLowerCase()];
}

export function parseConnectedAccounts(text: string): ConnectedAccounts {
  const accounts: ConnectedAccount[] = [];
  const notConnected: Platform[] = [];
  for (const line of lines(text)) {
    const m = line.match(/^\s+([A-Za-z/ ]+?): (.*)$/);
    if (!m) continue;
    const platform = platformFromDisplay(m[1] ?? '');
    if (!platform) continue;
    const rest = m[2] ?? '';
    if (rest === 'NOT connected') {
      if (!notConnected.includes(platform)) notConnected.push(platform);
      continue;
    }
    const a = rest.match(/^(.*) \(ID: (\d+)\)( \[posts go here\])?$/);
    if (a) accounts.push({ platform, label: a[1] ?? '', id: Number(a[2]), postsHere: Boolean(a[3]) });
  }
  return { accounts, notConnected, text };
}

/** "campaignId=… status=… [scheduledAt=…] [idempotentReplay=…]" and the per-platform lines after it. */
export function parseCampaignTrailer(text: string): (CampaignRef & { idempotentReplay?: boolean; platforms: PlatformResult[] }) | null {
  const all = lines(text);
  let start = -1;
  for (let i = all.length - 1; i >= 0; i--) {
    if (/^campaignId=\d+ status=/.test(all[i] ?? '')) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  const head = keyValues(all[start] ?? '');
  const ref: CampaignRef & { idempotentReplay?: boolean; platforms: PlatformResult[] } = {
    campaignId: Number(head.campaignId),
    status: head.status ?? '',
    text,
    platforms: [],
  };
  if (head.scheduledAt) ref.scheduledAt = head.scheduledAt;
  if (head.idempotentReplay !== undefined) ref.idempotentReplay = head.idempotentReplay === 'true';

  for (const line of all.slice(start + 1)) {
    const m = line.match(/^([a-z]+): ([A-Z_]+)(.*)$/);
    if (!m) continue;
    const result: PlatformResult = { platform: m[1] ?? '', status: m[2] ?? '' };
    let rest = m[3] ?? '';
    // error= is last and may hold spaces: everything after it is the error.
    const e = rest.indexOf(' error=');
    if (e >= 0) {
      result.error = rest.slice(e + ' error='.length);
      rest = rest.slice(0, e);
    }
    const kv = keyValues(rest);
    if (kv.postId) result.postId = Number(kv.postId);
    if (kv.platformPostId) result.platformPostId = kv.platformPostId;
    if (kv.url) result.url = kv.url;
    ref.platforms.push(result);
  }
  return ref;
}

/** Space-separated key=value tokens (values hold no spaces). */
function keyValues(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const token of s.trim().split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq > 0) out[token.slice(0, eq)] = token.slice(eq + 1);
  }
  return out;
}

/** "Pagination: {"hasMore":…,"nextSkip":…}" */
export function parsePagination(text: string): { hasMore: boolean; nextSkip: number | null } {
  for (const line of lines(text)) {
    const m = line.match(/^Pagination: (\{.*\})\s*$/);
    if (!m) continue;
    try {
      const p = JSON.parse(m[1] ?? '{}') as { hasMore?: boolean; nextSkip?: number | null };
      return { hasMore: p.hasMore === true, nextSkip: typeof p.nextSkip === 'number' ? p.nextSkip : null };
    } catch {
      break;
    }
  }
  return { hasMore: false, nextSkip: null };
}

export function parseCampaignList(text: string): CampaignList {
  const campaigns: CampaignSummary[] = [];
  let total: number | undefined;
  let current: CampaignSummary | undefined;
  for (const line of lines(text)) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^Campaigns for @\S* \((\d+) total/))) {
      total = Number(m[1]);
    } else if ((m = line.match(/^ {2}\[ID: (\d+)\] "(.*)" — ([A-Za-z]+) — (.*) — (\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/))) {
      current = {
        id: Number(m[1]),
        title: m[2] ?? '',
        status: m[3] ?? '',
        platforms: (m[4] ?? '').split(', ').filter(Boolean),
        createdAt: m[5] ?? '',
        posts: [],
      };
      campaigns.push(current);
    } else if (current && (m = line.match(/^ {4}Scheduled: (.*)$/))) {
      current.scheduledAt = m[1];
    } else if (current && (m = line.match(/^ {4}([^:]+): (.*?)(?: — (\S+))?$/))) {
      const post: CampaignSummary['posts'][number] = { platform: m[1] ?? '', status: m[2] ?? '' };
      if (m[3]) post.url = m[3];
      current.posts.push(post);
    } else if (line.trim() === '') {
      current = undefined;
    }
  }
  const list: CampaignList = { campaigns, ...parsePagination(text), text };
  if (total !== undefined) list.total = total;
  return list;
}

/**
 * get_campaign_details: header lines up to `Content:` (the content may span lines), then, when the campaign has posts,
 * an exact `Platform Results:` line, the posts, and a closing `Total engagement:` line. The content is the user's text,
 * so the posts are read only after the last exact `Platform Results:` line and only when that closing line is there.
 */
export function parseCampaignDetails(text: string): CampaignDetails {
  const details: CampaignDetails = { campaignId: 0, title: '', status: '', posts: [], text };
  const all = lines(text);
  for (const line of all) {
    let m: RegExpMatchArray | null;
    if (line.startsWith('Content:')) break;
    if ((m = line.match(/^Campaign #(\d+) — "(.*)"$/))) {
      details.campaignId = Number(m[1]);
      details.title = m[2] ?? '';
    } else if ((m = line.match(/^Status: (.*)$/))) details.status = m[1] ?? '';
    else if ((m = line.match(/^Scheduled: (.*)$/))) details.scheduledAt = m[1];
  }

  const lastLine = [...all].reverse().find((l) => l.trim() !== '') ?? '';
  const start = all.lastIndexOf('Platform Results:');
  if (start < 0 || !lastLine.startsWith('Total engagement:')) return details;

  let post: CampaignPostDetails | undefined;
  for (const line of all.slice(start + 1)) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^ {2}([^ :][^:]*):$/))) {
      post = { platform: m[1] ?? '' };
      details.posts.push(post);
    } else if (post && (m = line.match(/^ {4}(Post ID|Status|URL|Error|Metrics): (.*)$/))) {
      const value = m[2] ?? '';
      if (m[1] === 'Post ID') post.postId = Number(value);
      else if (m[1] === 'Status') post.status = value;
      else if (m[1] === 'URL') post.url = value;
      else if (m[1] === 'Error') post.error = value;
      else if (m[1] === 'Metrics') {
        const metrics = parseMetrics(value);
        if (metrics) post.metrics = metrics;
      }
    }
  }
  return details;
}

function parseMetrics(s: string): PostMetrics | undefined {
  const m = s.match(/Likes: (\d+), Comments: (\d+), Reposts: (\d+), Impressions: (\d+), Views: (\d+)/);
  if (!m) return undefined;
  return {
    likes: Number(m[1]),
    comments: Number(m[2]),
    reposts: Number(m[3]),
    impressions: Number(m[4]),
    views: Number(m[5]),
  };
}

export function parseAnalytics(text: string): AnalyticsPost[] {
  const posts: AnalyticsPost[] = [];
  for (const line of lines(text)) {
    const m = line.match(/^([a-z]+) (postId=\d+ .*)$/);
    if (!m) continue;
    const kv = keyValues(m[2] ?? '');
    const post: AnalyticsPost = {
      platform: m[1] ?? '',
      postId: Number(kv.postId),
      likes: Number(kv.likes ?? 0),
      comments: Number(kv.comments ?? 0),
      reposts: Number(kv.reposts ?? 0),
      views: Number(kv.views ?? 0),
      impressions: Number(kv.impressions ?? 0),
    };
    if (kv.url && kv.url !== 'none') post.url = kv.url;
    if (kv.publishedAt) post.publishedAt = kv.publishedAt;
    if (kv.metricsUpdatedAt && kv.metricsUpdatedAt !== 'unknown') post.metricsUpdatedAt = kv.metricsUpdatedAt;
    posts.push(post);
  }
  return posts;
}
