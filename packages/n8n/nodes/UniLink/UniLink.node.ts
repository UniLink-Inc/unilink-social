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
}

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

/** One tools/call to UniLink's hosted MCP endpoint. Throws on a transport, JSON-RPC or tool error. */
export async function callTool(ctx: Context, name: string, args: IDataObject, itemIndex = 0): Promise<string> {
  const credentials = await ctx.getCredentials('uniLinkApi');
  const baseUrl = String(credentials.baseUrl || 'https://unilink.us').replace(/\/+$/, '');
  const response = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'uniLinkApi', {
    method: 'POST',
    url: `${baseUrl}/mcp`,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    json: true,
    timeout: 240_000,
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
  return text;
}

/** "campaignId=… status=… …" and the per-platform lines the post tools end with; pagination for the list tool. */
export function parseResult(text: string): IDataObject {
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
        description: 'Public https links to images or videos, separated by commas or new lines (up to 10)',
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
        const text = await callTool(this, 'get_account_info', {});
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
        const text = await callTool(this, 'smm_list_connected_accounts', { profileId: Number(profileId) });
        const options: INodePropertyOptions[] = [];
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
            .split(/[\n,]/)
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
            // A retried execution must not post twice: one key per execution and item.
            args.idempotencyKey = `n8n-${this.getExecutionId()}-${i}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
            if (operation === 'schedule') {
              tool = 'schedule_social_post';
              if (this.getNodeParameter('when', i) === 'nextSlot') args.useNextFreeSlot = true;
              else args.scheduleAt = new Date(this.getNodeParameter('scheduleAt', i) as string).toISOString();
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

        const text = await callTool(this, tool, args, i);
        out.push({ json: parseResult(text), pairedItem: { item: i } });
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
