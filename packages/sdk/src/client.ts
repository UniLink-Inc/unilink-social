import { AuthenticationError, createError, InvalidArgumentError, NotFoundError, UniLinkError } from './errors.js';
import {
  parseAccountInfo,
  parseAnalytics,
  parseCampaignDetails,
  parseCampaignList,
  parseCampaignTrailer,
  parseConnectedAccounts,
  resultText,
} from './parse.js';
import {
  PLATFORMS,
  type AccountInfo,
  type AnalyticsInput,
  type BrandBrief,
  type CampaignDetails,
  type CampaignList,
  type CampaignRef,
  type ConnectedAccounts,
  type DraftInput,
  type ListPostsInput,
  type Platform,
  type PlatformInput,
  type PostInput,
  type PostResult,
  type RescheduleInput,
  type ScheduleInput,
  type SocialAnalytics,
  type ToolResult,
  type UploadedMedia,
  type UploadMediaInput,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://unilink.us';
/** The newest MCP protocol version the hosted endpoint speaks (it also accepts 2025-03-26). */
export const PROTOCOL_VERSION = '2025-06-18';
export const SDK_VERSION = '0.1.0';

/** Tool errors the SDK repeats by itself: the call did not run, or did nothing, and the server marks them retryable. */
const RETRYABLE_TOOL_CODES = new Set(['BUSY', 'RATE_LIMITED', 'UNAVAILABLE']);
/** HTTP answers that mean the request was not processed. */
const RETRYABLE_HTTP = new Set([429, 503]);
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,64}$/;

export interface UniLinkSocialOptions {
  /** A UniLink API key, sent as the X-API-Key header. */
  apiKey: string;
  /** Default https://unilink.us. */
  baseUrl?: string;
  /** The profile methods use when the call names none. Default: the account's first profile. */
  profileId?: number;
  /** Default: the global fetch (Node 18+). */
  fetch?: typeof fetch;
  /** How many times a retryable failure (BUSY, RATE_LIMITED, UNAVAILABLE, HTTP 429/503) is repeated. Default 3. */
  maxRetries?: number;
  /** Per-request timeout. Default 240 000 ms (a publish downloads the media before it answers). */
  timeoutMs?: number;
  userAgent?: string;
  /** Replaces the wait between retries (tests). */
  sleep?: (ms: number) => Promise<void>;
}

interface JsonRpcErrorBody {
  code?: number;
  message?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A new idempotency key: a UUID where the runtime has one, else time + randomness. */
export function newIdempotencyKey(): string {
  const uuid = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
  return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Platform names as the server takes them: lower case, `x` → `twitter`, no repeats. */
export function normalizePlatforms(platforms: PlatformInput[] | string[]): Platform[] {
  const out: Platform[] = [];
  for (const raw of platforms) {
    const name = String(raw).trim().toLowerCase();
    const platform = (name === 'x' ? 'twitter' : name) as Platform;
    if (!(PLATFORMS as readonly string[]).includes(platform))
      throw new InvalidArgumentError({
        code: 'INVALID_ARGUMENT',
        field: 'platforms',
        message: `Unknown platform: ${raw}. Allowed: ${PLATFORMS.join(', ')} (or x for twitter).`,
      });
    if (!out.includes(platform)) out.push(platform);
  }
  return out;
}

/**
 * Client for UniLink Social Planner over UniLink's hosted MCP endpoint (POST /mcp, JSON-RPC 2.0, stateless).
 *
 * ```ts
 * const social = new UniLinkSocial({ apiKey: process.env.UNILINK_API_KEY! });
 * await social.publish({ content: 'Hello', platforms: ['x', 'linkedin'] });
 * ```
 */
export class UniLinkSocial {
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;
  readonly #userAgent: string;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #profileId?: number;
  #defaultProfile?: Promise<number>;
  #nextId = 1;

  constructor(options: UniLinkSocialOptions) {
    if (!options?.apiKey) throw new Error('UniLinkSocial: apiKey is required (create one in the UniLink Dashboard).');
    this.#apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('UniLinkSocial: no fetch available; use Node 18+ or pass options.fetch.');
    this.#fetch = f;
    this.#maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.#timeoutMs = options.timeoutMs ?? 240_000;
    this.#userAgent = options.userAgent ?? `unilink-social-sdk/${SDK_VERSION}`;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#profileId = options.profileId;
  }

  // ─── Transport ────────────────────────────────────────────────────────────

  /**
   * One JSON-RPC request to POST /mcp; returns its `result`. Throws a UniLinkError on an HTTP failure or a JSON-RPC
   * error. A tool error is a result (isError: true), not an exception, at this level.
   */
  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: this.#nextId++, method, ...(params ? { params } : {}) });
    const res = await this.#send(`${this.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        'X-API-Key': this.#apiKey,
        'User-Agent': this.#userAgent,
      },
      body,
    });
    const payload = (await readJson(res)) as { result?: T; error?: unknown } | undefined;
    if (res.status === 401 || res.status === 403) throw authError(res.status, payload);
    if (payload && typeof payload.error === 'object' && payload.error !== null)
      throw jsonRpcError(payload.error as JsonRpcErrorBody, res.status);
    if (!res.ok)
      throw new UniLinkError({ code: 'HTTP_ERROR', status: res.status, message: `UniLink answered HTTP ${res.status}.` });
    if (payload && 'result' in payload) return payload.result as T;
    throw new UniLinkError({ code: 'PROTOCOL_ERROR', status: res.status, message: 'UniLink sent an answer this SDK cannot read.' });
  }

  /** The tools this API key may call, as the server lists them (names, descriptions, input schemas). */
  async listTools(): Promise<{ tools: Array<{ name: string; description?: string; inputSchema?: unknown; [k: string]: unknown }> }> {
    return this.request('tools/list', {});
  }

  /**
   * Calls a tool and returns its result. A tool error is thrown as a typed UniLinkError; BUSY, RATE_LIMITED and
   * UNAVAILABLE are repeated first (up to maxRetries, waiting retryAfterSeconds when the server gives it).
   */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    for (let attempt = 0; ; attempt++) {
      const result = await this.request<ToolResult>('tools/call', { name, arguments: args });
      if (!result?.isError) return result;
      const error = toolError(name, result);
      if (error.retryable && RETRYABLE_TOOL_CODES.has(error.code) && attempt < this.#maxRetries) {
        await this.#sleep(backoff(attempt, error.retryAfterSeconds));
        continue;
      }
      throw error;
    }
  }

  async #send(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(this.#timeoutMs) });
      } catch (cause) {
        const timedOut = (cause as Error)?.name === 'TimeoutError';
        throw new UniLinkError({
          code: 'NETWORK_ERROR',
          message: timedOut ? `UniLink did not answer within ${this.#timeoutMs} ms.` : `Could not reach UniLink: ${(cause as Error)?.message ?? cause}`,
        });
      }
      if (RETRYABLE_HTTP.has(res.status) && attempt < this.#maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await this.#sleep(backoff(attempt, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined));
        continue;
      }
      return res;
    }
  }

  async #text(name: string, args: Record<string, unknown>): Promise<string> {
    return resultText(await this.callTool(name, args));
  }

  /** The given profile, the client's default, or the account's first profile (looked up once). */
  async #profile(profileId?: number): Promise<number> {
    if (profileId !== undefined) return profileId;
    if (this.#profileId !== undefined) return this.#profileId;
    this.#defaultProfile ??= this.account().then((info) => {
      const first = info.profiles[0];
      if (!first) throw new NotFoundError({ code: 'NOT_FOUND', message: 'This UniLink account has no profile yet.' });
      return first.id;
    });
    try {
      return await this.#defaultProfile;
    } catch (error) {
      this.#defaultProfile = undefined;
      throw error;
    }
  }

  // ─── Social Planner ───────────────────────────────────────────────────────

  /** The account, its plan and its profiles (get_account_info). Needs the profile:read scope on a scoped key. */
  async account(): Promise<AccountInfo> {
    return parseAccountInfo(await this.#text('get_account_info', {}));
  }

  /** Social accounts connected to the profile, per platform, and which one each post goes to (smm_list_connected_accounts). */
  async accounts(profileId?: number): Promise<ConnectedAccounts> {
    return parseConnectedAccounts(await this.#text('smm_list_connected_accounts', { profileId: await this.#profile(profileId) }));
  }

  /** Publishes now (publish_to_social). Safe to retry with the same idempotencyKey. */
  async publish(input: PostInput): Promise<PostResult> {
    const args = await this.#postArgs(input);
    return postResult(await this.#text('publish_to_social', args), args.idempotencyKey as string);
  }

  /** Schedules for `scheduleAt` or the profile's next free slot (schedule_social_post). */
  async schedule(input: ScheduleInput): Promise<PostResult> {
    const timing = when(input);
    const args = { ...(await this.#postArgs(input)), ...timing };
    return postResult(await this.#text('schedule_social_post', args), args.idempotencyKey as string);
  }

  /** Saves a draft in the Social Planner; nothing is posted (create_social_draft). Platforms need not be connected. */
  async draft(input: DraftInput): Promise<CampaignRef> {
    const platforms = normalizePlatforms(input.platforms);
    const args: Record<string, unknown> = {
      profileId: await this.#profile(input.profileId),
      message: input.content,
      platforms,
    };
    if (input.mediaUrls?.length) args.mediaUrls = input.mediaUrls;
    if (input.title) args.title = input.title;
    return campaignRef(await this.#text('create_social_draft', args));
  }

  /** The profile's campaigns, newest first (list_smm_campaigns). */
  async listPosts(input: ListPostsInput = {}): Promise<CampaignList> {
    const args: Record<string, unknown> = { profileId: await this.#profile(input.profileId) };
    if (input.status) args.status = input.status;
    if (input.take !== undefined) args.take = input.take;
    if (input.skip !== undefined) args.skip = input.skip;
    return parseCampaignList(await this.#text('list_smm_campaigns', args));
  }

  /** One campaign with every platform's post, status, link, error and metrics (get_campaign_details). */
  async getPost(campaignId: number, options: { profileId?: number } = {}): Promise<CampaignDetails> {
    const profileId = await this.#profile(options.profileId);
    return parseCampaignDetails(await this.#text('get_campaign_details', { profileId, campaignId }));
  }

  /** Cancels a scheduled post; it becomes a draft again (cancel_scheduled_post). */
  async cancel(campaignId: number, options: { profileId?: number } = {}): Promise<CampaignRef> {
    const profileId = await this.#profile(options.profileId);
    return campaignRef(await this.#text('cancel_scheduled_post', { profileId, campaignId }));
  }

  /** Moves a scheduled post (reschedule_social_post). */
  async reschedule(input: RescheduleInput): Promise<CampaignRef> {
    const timing = when(input);
    const args = { profileId: await this.#profile(input.profileId), campaignId: input.campaignId, ...timing };
    return campaignRef(await this.#text('reschedule_social_post', args));
  }

  /**
   * Stored metrics of the profile's published posts, most engagement first (get_social_analytics). Scoped (ulk_) keys
   * cannot call this tool; it needs the account key or an OAuth connection.
   */
  async analytics(input: AnalyticsInput = {}): Promise<SocialAnalytics> {
    const args: Record<string, unknown> = { profileId: await this.#profile(input.profileId) };
    if (input.days !== undefined) args.days = input.days;
    if (input.platform) args.platform = input.platform;
    if (input.take !== undefined) args.take = input.take;
    const text = await this.#text('get_social_analytics', args);
    return { posts: parseAnalytics(text), text };
  }

  /** The owner's brand voice, for writing posts in their name (get_brand_brief). Same key rule as analytics(). */
  async brandBrief(profileId?: number): Promise<BrandBrief> {
    return { text: await this.#text('get_brand_brief', { profileId: await this.#profile(profileId) }) };
  }

  /**
   * Uploads an image or video and returns its public URL, to pass in mediaUrls.
   * POST /api/profiles/{profileId}/social-planner/media (multipart field `file`); needs the social:write scope.
   * Requires a UniLink API release that has this route; older servers answer 404.
   */
  async uploadMedia(input: UploadMediaInput): Promise<UploadedMedia> {
    const profileId = await this.#profile(input.profileId);
    const blob =
      input.data instanceof Blob && (input.data.type || !input.contentType)
        ? input.data
        : new Blob([input.data as BlobPart], { type: input.contentType ?? 'application/octet-stream' });
    const form = new FormData();
    form.append('file', blob, input.filename);
    const res = await this.#send(`${this.baseUrl}/api/profiles/${encodeURIComponent(String(profileId))}/social-planner/media`, {
      method: 'POST',
      headers: { 'X-API-Key': this.#apiKey, Accept: 'application/json', 'User-Agent': this.#userAgent },
      body: form,
    });
    const payload = (await readJson(res)) as Record<string, unknown> | undefined;
    if (res.status === 401 || res.status === 403) throw authError(res.status, payload);
    if (!res.ok) {
      const message = (payload?.message ?? payload?.Message) as string | undefined;
      throw createError({
        code: res.status === 404 ? 'NOT_FOUND' : res.status === 400 || res.status === 415 ? 'INVALID_ARGUMENT' : 'HTTP_ERROR',
        status: res.status,
        message:
          message ??
          (res.status === 404
            ? 'Media upload is not available: the profile was not found, or this UniLink API does not have the upload route yet.'
            : `Upload failed: HTTP ${res.status}.`),
      });
    }
    return payload as unknown as UploadedMedia;
  }

  async #postArgs(input: PostInput): Promise<Record<string, unknown>> {
    const idempotencyKey = input.idempotencyKey ?? newIdempotencyKey();
    if (!IDEMPOTENCY_KEY.test(idempotencyKey))
      throw new InvalidArgumentError({
        code: 'INVALID_ARGUMENT',
        field: 'idempotencyKey',
        message: "idempotencyKey must be 1-64 letters, digits, '-' or '_'.",
      });
    const platforms = normalizePlatforms(input.platforms);
    const args: Record<string, unknown> = {
      profileId: await this.#profile(input.profileId),
      content: input.content,
      platforms,
      idempotencyKey,
    };
    if (input.mediaUrls?.length) args.mediaUrls = input.mediaUrls;
    if (input.title) args.title = input.title;
    if (input.platformOptions) args.platformOptions = input.platformOptions;
    return args;
  }
}

/** scheduleAt XOR useNextFreeSlot, as the server takes them. */
function when(input: { scheduleAt?: string | Date; nextFreeSlot?: boolean }): Record<string, unknown> {
  const hasAt = input.scheduleAt !== undefined && input.scheduleAt !== '';
  if (hasAt === Boolean(input.nextFreeSlot))
    throw new InvalidArgumentError({
      code: 'INVALID_ARGUMENT',
      field: 'scheduleAt',
      message: 'Give exactly one of scheduleAt or nextFreeSlot: true.',
    });
  if (input.nextFreeSlot) return { useNextFreeSlot: true };
  const at = input.scheduleAt instanceof Date ? input.scheduleAt.toISOString() : String(input.scheduleAt);
  return { scheduleAt: at };
}

function postResult(text: string, idempotencyKey: string): PostResult {
  const t = parseCampaignTrailer(text);
  return {
    campaignId: t?.campaignId ?? 0,
    status: t?.status ?? 'unknown',
    ...(t?.scheduledAt ? { scheduledAt: t.scheduledAt } : {}),
    idempotentReplay: t?.idempotentReplay ?? false,
    idempotencyKey,
    platforms: t?.platforms ?? [],
    text,
  };
}

function campaignRef(text: string): CampaignRef {
  const t = parseCampaignTrailer(text);
  return {
    campaignId: t?.campaignId ?? 0,
    status: t?.status ?? 'unknown',
    ...(t?.scheduledAt ? { scheduledAt: t.scheduledAt } : {}),
    text,
  };
}

function backoff(attempt: number, retryAfterSeconds?: number): number {
  if (retryAfterSeconds !== undefined && retryAfterSeconds > 0) return Math.min(retryAfterSeconds * 1000, 60_000);
  return Math.min(1000 * 2 ** attempt, 30_000);
}

async function readJson(res: Response): Promise<unknown> {
  const raw = await res.text().catch(() => '');
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** A tool error: the result text is JSON {success:false, errorCode, message, retryable, field?, retryAfterSeconds?}. */
function toolError(tool: string, result: ToolResult): UniLinkError {
  const text = resultText(result);
  let body: { errorCode?: string; message?: string; retryable?: boolean; field?: string; retryAfterSeconds?: number } | undefined;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (!body?.errorCode) return new UniLinkError({ code: 'PROTOCOL_ERROR', message: text || `${tool} failed.`, tool });
  return createError({
    code: body.errorCode,
    message: body.message ?? body.errorCode,
    retryable: body.retryable === true,
    field: body.field,
    retryAfterSeconds: body.retryAfterSeconds,
    tool,
  });
}

function authError(status: number, payload: unknown): AuthenticationError {
  const body = (payload ?? {}) as { error?: unknown; error_description?: unknown };
  const description = typeof body.error_description === 'string' ? body.error_description : undefined;
  return new AuthenticationError({
    code: status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
    status,
    message:
      description ??
      (status === 401 ? 'The API key is invalid, expired or revoked.' : 'This API key may not use the endpoint.'),
  });
}

/** JSON-RPC refusals: -32602 for an unknown tool or a scoped key without the tool's scope, -32600 for a bad request. */
function jsonRpcError(error: JsonRpcErrorBody, status: number): UniLinkError {
  const message = error.message ?? 'JSON-RPC error';
  const scope = /scope/i.test(message);
  return createError({
    code: scope ? 'MISSING_SCOPE' : 'PROTOCOL_ERROR',
    rpcCode: error.code,
    status,
    message,
  });
}
