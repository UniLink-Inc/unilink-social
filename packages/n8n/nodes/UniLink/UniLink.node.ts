import {
  NodeConnectionTypes,
  NodeOperationError,
  type IDataObject,
  type IExecuteFunctions,
  type ILoadOptionsFunctions,
  type INodeExecutionData,
  type INodePropertyOptions,
  type INodeType,
  type INodeTypeDescription,
} from 'n8n-workflow';

type Context = IExecuteFunctions | ILoadOptionsFunctions;

interface ToolResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  structuredContent?: unknown;
}

/** A tool's answer: its text, and its structuredContent when the server sends one (MCP 2025-06-18). */
export interface ToolAnswer {
  text: string;
  structured?: IDataObject;
}

const isObject = (v: unknown): v is IDataObject => typeof v === 'object' && v !== null && !Array.isArray(v);

const PLATFORM_NAMES: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  twitter: 'X (Twitter)',
  linkedin: 'LinkedIn',
  telegram: 'Telegram',
  pinterest: 'Pinterest',
  threads: 'Threads',
  discord: 'Discord',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  bluesky: 'Bluesky',
  wordpress: 'WordPress',
  slack: 'Slack',
};

/** The display names smm_list_connected_accounts prints, to platform keys. */
const DISPLAY_TO_PLATFORM: Record<string, string> = {
  'facebook page': 'facebook',
  'twitter/x': 'twitter',
  ...Object.fromEntries(Object.keys(PLATFORM_NAMES).map((p) => [p, p])),
};

const POSTING = ['publish', 'schedule', 'draft'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The credential's base URL without a trailing slash; only https, or http on localhost, so the key is never sent in clear text. */
export function checkBaseUrl(raw: string): string {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))))
    throw new Error(`The UniLink credential's Base URL must use https (http only for localhost): ${raw}`);
  return raw.replace(/\/+$/, '');
}

/** cyrb53: a small non-cryptographic 53-bit string hash, as 14 hex digits. */
function cyrb53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * The idempotency key of one post: the same for the node's own Retry On Fail, different for every item, every run of
 * the node inside a loop (Loop Over Items reuses item indexes, the run index tells the batches apart), every
 * execution, workflow and n8n instance (execution ids restart after a database reset or on another instance).
 */
export function idempotencyKey(parts: Array<string | number | undefined>): string {
  const text = parts.map((p) => String(p ?? '')).join('|');
  return `n8n-${cyrb53(text, 1)}${cyrb53(text, 2)}`;
}

/** UTC ISO time of a date-time the user picked: a value without an offset is wall time in the workflow's time zone. */
export function toUtcIso(value: string, timeZone: string): string {
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?$/);
  if (!m) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error(`Schedule At is not a date: ${value}`);
    return date.toISOString();
  }
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  let utc = wall - zoneOffsetMs(wall, timeZone);
  const second = zoneOffsetMs(utc, timeZone); // the offset can differ across a DST change
  utc = wall - second;
  return new Date(utc).toISOString();
}

function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** One tools/call to UniLink's hosted MCP endpoint. Throws on a transport, JSON-RPC or tool error. */
export async function callTool(ctx: Context, name: string, args: IDataObject, itemIndex = 0): Promise<ToolAnswer> {
  const credentials = await ctx.getCredentials('uniLinkApi');
  let baseUrl: string;
  try {
    baseUrl = checkBaseUrl(String(credentials.baseUrl || 'https://unilink.us'));
  } catch (error) {
    throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
  }
  const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'uniLinkApi', {
    method: 'POST',
    url: `${baseUrl}/mcp`,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    json: true,
    timeout: 120_000, // UniLink's proxy ends a request after about 100 s
    returnFullResponse: true,
    ignoreHttpStatusErrors: true,
  })) as { statusCode: number; body: { result?: ToolResult; error?: { code?: number; message?: string }; error_description?: string } };

  const body = response.body ?? {};
  const fail = (message: string) => new NodeOperationError(ctx.getNode(), message, { itemIndex });
  if (response.statusCode === 401 || response.statusCode === 403)
    throw fail(`UniLink refused the API key: ${body.error_description ?? `HTTP ${response.statusCode}`}`);
  if (body.error) throw fail(`UniLink: ${body.error.message ?? 'request refused'}`);
  if (response.statusCode >= 400 || !body.result) throw fail(`UniLink answered HTTP ${response.statusCode}`);

  const text = (body.result.content ?? []).map((c) => c.text ?? '').join('\n');
  if (body.result.isError) {
    let error: { errorCode?: string; message?: string } = {};
    try {
      error = JSON.parse(text) as typeof error;
    } catch {
      error = { message: text };
    }
    throw fail(`[${error.errorCode ?? 'ERROR'}] ${error.message ?? text}`);
  }
  const structured = body.result.structuredContent;
  return isObject(structured) ? { text, structured } : { text };
}

/**
 * The item a tool's answer becomes: its structuredContent plus `text` when the server sends structuredContent; else
 * "campaignId=… status=… …" and the per-platform lines the post tools end with, and pagination for the list tool.
 */
export function parseResult(text: string, structured?: IDataObject): IDataObject {
  if (structured) return { ...structured, text };
  const lines = text.split(/\r?\n/);
  const out: IDataObject = { text };
  const start = lines.map((l) => /^campaignId=\d+ status=/.test(l)).lastIndexOf(true);
  if (start >= 0) {
    const head = keyValues(lines[start] ?? '');
    out.campaignId = Number(head.campaignId);
    out.status = head.status;
    if (head.scheduledAt) out.scheduledAt = head.scheduledAt;
    if (head.idempotentReplay) out.idempotentReplay = head.idempotentReplay === 'true';
    const platforms: IDataObject[] = [];
    for (const line of lines.slice(start + 1)) {
      const m = line.match(/^([a-z]+): ([A-Z_]+)(.*)$/);
      if (!m) continue;
      let rest = m[3] ?? '';
      const result: IDataObject = { platform: m[1], status: m[2] };
      const e = rest.indexOf(' error=');
      if (e >= 0) {
        result.error = rest.slice(e + 7);
        rest = rest.slice(0, e);
      }
      Object.assign(result, keyValues(rest));
      platforms.push(result);
    }
    out.platforms = platforms;
  }
  for (const line of lines) {
    const m = line.match(/^Pagination: (\{.*\})\s*$/);
    if (m) out.pagination = JSON.parse(m[1] ?? '{}') as IDataObject;
  }
  return out;
}

function keyValues(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const token of s.trim().split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq > 0) out[token.slice(0, eq)] = token.slice(eq + 1);
  }
  return out;
}

export class UniLink implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'UniLink Social Planner',
    name: 'uniLink',
    icon: 'file:unilink.svg',
    group: ['output'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description: 'Publish, schedule and draft posts on 13 social networks with UniLink Social Planner',
    defaults: { name: 'UniLink Social Planner' },
    usableAsTool: true,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: 'uniLinkApi', required: true }],
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        default: 'publish',
        options: [
          { name: 'Publish', value: 'publish', action: 'Publish a post now', description: 'Post to the chosen networks right away' },
          { name: 'Schedule', value: 'schedule', action: 'Schedule a post', description: 'Post at a set time or in the next free queue slot' },
          { name: 'Draft', value: 'draft', action: 'Save a draft', description: 'Save the post as a draft without publishing it' },
          { name: 'List', value: 'list', action: 'List posts', description: 'List posts, newest first' },
          { name: 'Cancel', value: 'cancel', action: 'Cancel a scheduled post', description: 'Cancel a scheduled post; it becomes a draft' },
        ],
      },
      {
        displayName: 'Profile Name or ID',
        name: 'profileId',
        type: 'options',
        typeOptions: { loadOptionsMethod: 'getProfiles' },
        default: '',
        required: true,
        description:
          'The UniLink profile whose connected accounts post. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
      },
      {
        displayName: 'Content',
        name: 'content',
        type: 'string',
        typeOptions: { rows: 4 },
        default: '',
        required: true,
        displayOptions: { show: { operation: POSTING } },
        description: 'The post text, up to 5000 characters. Each network may shorten it to its own limit.',
      },
      {
        displayName: 'Platform Names or IDs',
        name: 'platforms',
        type: 'multiOptions',
        typeOptions: { loadOptionsMethod: 'getPlatforms', loadOptionsDependsOn: ['profileId'] },
        default: [],
        required: true,
        displayOptions: { show: { operation: POSTING } },
        description:
          'The connected accounts to post to. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
      },
      {
        displayName: 'Media URLs',
        name: 'mediaUrls',
        type: 'string',
        default: '',
        displayOptions: { show: { operation: POSTING } },
        description: 'Public https links to images or videos, one per line (up to 10)',
      },
      {
        displayName: 'Title',
        name: 'title',
        type: 'string',
        default: '',
        displayOptions: { show: { operation: POSTING } },
        description: 'Optional title, used by YouTube, Pinterest, WordPress and the campaign list',
      },
      {
        displayName: 'TikTok Privacy',
        name: 'tiktokPrivacy',
        type: 'options',
        default: '',
        displayOptions: { show: { operation: ['publish', 'schedule'] } },
        description: 'Who can see the TikTok video. Required when TikTok is among the platforms.',
        options: [
          { name: 'Not Set', value: '' },
          { name: 'Public', value: 'public' },
          { name: 'Friends', value: 'friends' },
          { name: 'Private', value: 'private' },
        ],
      },
      {
        displayName: 'When',
        name: 'when',
        type: 'options',
        default: 'at',
        displayOptions: { show: { operation: ['schedule'] } },
        options: [
          { name: 'At a Set Time', value: 'at' },
          { name: 'Next Free Queue Slot', value: 'nextSlot' },
        ],
      },
      {
        displayName: 'Schedule At',
        name: 'scheduleAt',
        type: 'dateTime',
        default: '',
        required: true,
        displayOptions: { show: { operation: ['schedule'], when: ['at'] } },
        description: 'When to publish; must be in the future',
      },
      {
        displayName: 'Campaign ID',
        name: 'campaignId',
        type: 'number',
        default: 0,
        required: true,
        displayOptions: { show: { operation: ['cancel'] } },
        description: 'The ID the Publish, Schedule or List operation returned',
      },
      {
        displayName: 'Status',
        name: 'status',
        type: 'options',
        default: '',
        displayOptions: { show: { operation: ['list'] } },
        options: [
          { name: 'All', value: '' },
          { name: 'Scheduled', value: 'scheduled' },
          { name: 'Draft', value: 'draft' },
          { name: 'Published', value: 'published' },
          { name: 'Failed', value: 'failed' },
        ],
      },
      {
        displayName: 'Limit',
        name: 'take',
        type: 'number',
        typeOptions: { minValue: 1, maxValue: 100 },
        default: 20,
        displayOptions: { show: { operation: ['list'] } },
        description: 'Max number of results to return',
      },
    ],
  };

  methods = {
    loadOptions: {
      async getProfiles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
        const { text, structured } = await callTool(this, 'get_account_info', {});
        if (structured)
          return (Array.isArray(structured.profiles) ? structured.profiles : []).filter(isObject).map((p) => ({
            name: `@${String(p.username ?? '')} (${String(p.name ?? 'Untitled')})`,
            value: Number(p.id),
          }));
        const options: INodePropertyOptions[] = [];
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^\s+- \[ID: (\d+)\] @(\S*) — (.*)$/);
          if (m) options.push({ name: `@${m[2]} (${m[3]})`, value: Number(m[1]) });
        }
        return options;
      },

      async getPlatforms(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
        const profileId = this.getCurrentNodeParameter('profileId');
        if (!profileId) return [];
        const { text, structured } = await callTool(this, 'smm_list_connected_accounts', { profileId: Number(profileId) });
        const options: INodePropertyOptions[] = [];
        if (structured) {
          for (const row of (Array.isArray(structured.platforms) ? structured.platforms : []).filter(isObject)) {
            const platform = String(row.platform ?? '');
            const accounts = (Array.isArray(row.accounts) ? row.accounts : []).filter(isObject);
            if (!PLATFORM_NAMES[platform] || accounts.length === 0) continue;
            const account = accounts.find((a) => a.postsHere === true) ?? accounts[0]!;
            options.push({ name: `${PLATFORM_NAMES[platform]}: ${String(account.name ?? '')}`, value: platform });
          }
          return options;
        }
        for (const line of text.split(/\r?\n/)) {
          const m = line.match(/^\s+([A-Za-z/ ]+?): (.*) \(ID: \d+\)/);
          const platform = m ? DISPLAY_TO_PLATFORM[(m[1] ?? '').trim().toLowerCase()] : undefined;
          if (platform && !options.some((o) => o.value === platform))
            options.push({ name: `${PLATFORM_NAMES[platform]}: ${m?.[2] ?? ''}`, value: platform });
        }
        return options;
      },
    },
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const out: INodeExecutionData[] = [];

    for (let i = 0; i < items.length; i++) {
      try {
        const operation = this.getNodeParameter('operation', i) as string;
        const profileId = Number(this.getNodeParameter('profileId', i));
        let tool: string;
        let args: IDataObject = { profileId };

        if (POSTING.includes(operation)) {
          const content = this.getNodeParameter('content', i) as string;
          const platforms = this.getNodeParameter('platforms', i) as string[];
          const mediaUrls = (this.getNodeParameter('mediaUrls', i, '') as string)
            .split(/\r?\n/) // not commas: image CDN links carry them (w_500,h_300)
            .map((u) => u.trim())
            .filter(Boolean);
          const title = this.getNodeParameter('title', i, '') as string;
          args.platforms = platforms;
          if (mediaUrls.length) args.mediaUrls = mediaUrls;
          if (title) args.title = title;

          if (operation === 'draft') {
            tool = 'create_social_draft';
            args.message = content;
          } else {
            args.content = content;
            const privacy = this.getNodeParameter('tiktokPrivacy', i, '') as string;
            if (privacy) args.platformOptions = { tiktok: { privacyLevel: privacy } };
            // The node's own Retry On Fail repeats the call with the same key, so it cannot post twice.
            args.idempotencyKey = idempotencyKey([
              this.getInstanceId(),
              this.getWorkflow().id,
              this.getExecutionId(),
              this.getWorkflowDataProxy(i).$runIndex,
              i,
            ]);
            if (operation === 'schedule') {
              tool = 'schedule_social_post';
              if (this.getNodeParameter('when', i) === 'nextSlot') args.useNextFreeSlot = true;
              else args.scheduleAt = toUtcIso(String(this.getNodeParameter('scheduleAt', i)), this.getTimezone());
            } else {
              tool = 'publish_to_social';
            }
          }
        } else if (operation === 'list') {
          tool = 'list_smm_campaigns';
          const status = this.getNodeParameter('status', i, '') as string;
          if (status) args.status = status;
          args.take = this.getNodeParameter('take', i, 20) as number;
        } else if (operation === 'cancel') {
          tool = 'cancel_scheduled_post';
          args = { profileId, campaignId: this.getNodeParameter('campaignId', i) as number };
        } else {
          throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, { itemIndex: i });
        }

        const { text, structured } = await callTool(this, tool, args, i);
        out.push({ json: parseResult(text, structured), pairedItem: { item: i } });
      } catch (error) {
        if (this.continueOnFail()) {
          out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
          continue;
        }
        throw error;
      }
    }
    return [out];
  }
}
