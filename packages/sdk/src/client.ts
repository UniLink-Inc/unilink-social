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
  accountInfoFrom,
  analyticsFrom,
  brandBriefFrom,
  campaignDetailsFrom,
  campaignListFrom,
  cancelResultFrom,
  connectedAccountsFrom,
  draftResultFrom,
  postResultFrom,
  rescheduleResultFrom,
  structuredOf,
} from './structured.js';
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
  type DraftResult,
  type ListPostsInput,
  type Platform,
  type PlatformInput,
  type PostInput,
  type PostResult,
  type RescheduleInput,
  type RescheduleResult,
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
/**
 * HTTP answers where nobody can tell whether the call ran: a bad gateway, a gateway timeout, and Cloudflare's 524 (the
 * origin took longer than ~100 s). A post call that carries an idempotency key is repeated after them with the same
 * key; the server then answers with the first call's result (idempotentReplay) or BUSY while it is still running.
 */
const AMBIGUOUS_HTTP = new Set([502, 504, 524]);
/**
 * After a lost answer, BUSY means the first call is still running (the server sends no retryAfterSeconds then).
 * A publish can run for minutes, so those repeats are spaced this far apart and limited only by maxRetryWaitMs.
 */
const BUSY_AFTER_LOST_MS = 15_000;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{1,64}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface RetryInfo {
  /** 1 for the first repeat. */
  attempt: number;
  /** How long the SDK waits before it. */
  delayMs: number;
  /** The failure being repeated. */
  error: UniLinkError;
}

export interface UniLinkSocialOptions {
  /** A UniLink API key, sent as the X-API-Key header. */
  apiKey: string;
  /** Default https://unilink.us. Must be https, except for localhost. */
  baseUrl?: string;
  /** The profile methods use when the call names none. Default: the account's first profile. */
  profileId?: number;
  /** Default: the global fetch. */
  fetch?: typeof fetch;
  /** How many times a retryable failure is repeated. Default 3. */
  maxRetries?: number;
  /**
   * The most the SDK sleeps in total between repeats of one call; a longer wait throws instead. Counts only the waits
   * between attempts, not the time the requests themselves take. Default 60 000 ms.
   */
  maxRetryWaitMs?: number;
  /** Per-request timeout. Default 120 000 ms (UniLink's proxy ends a request after about 100 s). */
  timeoutMs?: number;
  /** Timeout of one uploadMedia request (a 50 MB video on a slow uplink takes minutes). Default 600 000 ms. */
  uploadTimeoutMs?: number;
  userAgent?: string;
  /** Called before each repeat, e.g. to tell a person why nothing happens for a while. */
  onRetry?: (info: RetryInfo) => void;
  /** Replaces the wait between retries (tests). */
  sleep?: (ms: number) => Promise<void>;
}

interface JsonRpcErrorBody {
  code?: number;
  message?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A new idempotency key (a UUID). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** The base URL without a trailing slash; throws unless it is https, or http on localhost. The API key travels in a header. */
export function checkBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InvalidArgumentError({ code: 'INVALID_ARGUMENT', field: 'baseUrl', message: `baseUrl is not a URL: ${raw}` });
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new InvalidArgumentError({
      code: 'INVALID_ARGUMENT',
      field: 'baseUrl',
      message: `baseUrl must use https (http only for localhost), so the API key is not sent in clear text: ${raw}`,
    });
  return raw.replace(/\/+$/, '');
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
  readonly #maxRetryWaitMs: number;
  readonly #timeoutMs: number;
  readonly #uploadTimeoutMs: number;
  readonly #userAgent: string;
  readonly #onRetry?: (info: RetryInfo) => void;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #profileId?: number;
  #defaultProfile?: Promise<number>;
  #nextId = 1;

  constructor(options: UniLinkSocialOptions) {
    if (!options?.apiKey) throw new Error('UniLinkSocial: apiKey is required (create one in the UniLink Dashboard).');
    this.#apiKey = options.apiKey;
    this.baseUrl = checkBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    const f = options.fetch ?? globalThis.fetch;
    if (!f) throw new Error('UniLinkSocial: no fetch available; use Node 20+ or pass options.fetch.');
    this.#fetch = f;
    this.#maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.#maxRetryWaitMs = Math.max(0, options.maxRetryWaitMs ?? 60_000);
    this.#timeoutMs = options.timeoutMs ?? 120_000;
    this.#uploadTimeoutMs = options.uploadTimeoutMs ?? 600_000;
    this.#userAgent = options.userAgent ?? `unilink-social-sdk/${SDK_VERSION}`;
    this.#onRetry = options.onRetry;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#profileId = options.profileId;
  }

  // ─── Transport ────────────────────────────────────────────────────────────

  /**
   * One JSON-RPC request to POST /mcp; returns its `result`. Throws a UniLinkError on an HTTP failure or a JSON-RPC
   * error. A tool error is a result (isError: true), not an exception, at this level. HTTP 429 and 503 (the request
   * was not processed) are repeated first.
   */
  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    return this.#withRetries(() => this.#requestOnce<T>(method, params), (e, attempt) =>
      notProcessed(e) ? this.#backoff(attempt, e) : undefined,
    );
  }

  /** The tools this API key may call, as the server lists them (names, descriptions, input schemas). */
  async listTools(): Promise<{ tools: Array<{ name: string; description?: string; inputSchema?: unknown; [k: string]: unknown }> }> {
    return this.request('tools/list', {});
  }

  /**
   * Calls a tool and returns its result. A tool error is thrown as a typed UniLinkError. BUSY, RATE_LIMITED,
   * UNAVAILABLE and HTTP 429/503 are repeated first (waiting retryAfterSeconds when the server gives it). When `args`
   * carry an idempotencyKey, a lost answer (network failure, timeout, HTTP 502/504/524) is repeated too, with the same
   * key, and any error thrown for the call carries the key in `error.idempotencyKey`. A BUSY after a lost answer means
   * the first call is still running; it is repeated every 15 s until maxRetryWaitMs is used up.
   */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const key = typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined;
    let lost = false;
    const next = (e: UniLinkError, attempt: number): number | undefined => {
      if (key !== undefined && (e.code === 'NETWORK_ERROR' || (e.code === 'HTTP_ERROR' && AMBIGUOUS_HTTP.has(e.status ?? 0)))) {
        lost = true;
        return this.#backoff(attempt, e);
      }
      if (lost && e.code === 'BUSY' && e.retryable) return Math.max(BUSY_AFTER_LOST_MS, (e.retryAfterSeconds ?? 0) * 1000);
      if (notProcessed(e) || (e.retryable && RETRYABLE_TOOL_CODES.has(e.code))) return this.#backoff(attempt, e);
      return undefined;
    };
    try {
      return await this.#withRetries(async () => {
        const result = await this.#requestOnce<ToolResult>('tools/call', { name, arguments: args });
        if (result?.isError) throw toolError(name, result);
        return result;
      }, next);
    } catch (error) {
      if (key !== undefined && error instanceof UniLinkError) error.idempotencyKey = key;
      throw error;
    }
  }

  async #requestOnce<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: this.#nextId++, method, ...(params ? { params } : {}) });
    const res = await this.#fetchOnce(`${this.baseUrl}/mcp`, {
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
    if (!res.ok) throw httpError(res, `UniLink answered HTTP ${res.status}.`);
    if (payload && 'result' in payload) return payload.result as T;
    throw new UniLinkError({ code: 'PROTOCOL_ERROR', status: res.status, message: 'UniLink sent an answer this SDK cannot read.' });
  }

  async #fetchOnce(url: string, init: RequestInit, timeoutMs = this.#timeoutMs): Promise<Response> {
    try {
      return await this.#fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (cause) {
      const timedOut = (cause as Error)?.name === 'TimeoutError';
      throw new UniLinkError({
        code: 'NETWORK_ERROR',
        message: timedOut
          ? `UniLink did not answer within ${timeoutMs} ms.`
          : `Could not reach UniLink: ${(cause as Error)?.message ?? cause}`,
      });
    }
  }

  /** The standard wait before repeat number `attempt + 1`, or undefined once maxRetries repeats are used. */
  #backoff(attempt: number, error: UniLinkError): number | undefined {
    return attempt < this.#maxRetries ? backoff(attempt, error.retryAfterSeconds) : undefined;
  }

  /**
   * Runs `run`; after a failure, `next` gives the wait before the next attempt (undefined: throw). The waits add up
   * to at most maxRetryWaitMs.
   */
  async #withRetries<T>(run: () => Promise<T>, next: (error: UniLinkError, attempt: number) => number | undefined): Promise<T> {
    let waited = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof UniLinkError)) throw error;
        const delayMs = next(error, attempt);
        if (delayMs === undefined || waited + delayMs > this.#maxRetryWaitMs) throw error;
        waited += delayMs;
        this.#onRetry?.({ attempt: attempt + 1, delayMs, error });
        await this.#sleep(delayMs);
      }
    }
  }

  /**
   * Calls a tool and reads its result: from structuredContent when the server sends it, else from the text (servers
   * before the next UniLink release send text only).
   */
  async #read<T>(
    name: string,
    args: Record<string, unknown>,
    fromStructured: (structured: Record<string, unknown>, text: string) => T,
    fromText: (text: string) => T,
  ): Promise<T> {
    const result = await this.callTool(name, args);
    const text = resultText(result);
    const structured = structuredOf(result);
    return structured ? fromStructured(structured, text) : fromText(text);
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
    return this.#read('get_account_info', {}, accountInfoFrom, parseAccountInfo);
  }

  /** Social accounts connected to the profile, per platform, and which one each post goes to (smm_list_connected_accounts). */
  async accounts(profileId?: number): Promise<ConnectedAccounts> {
    const args = { profileId: await this.#profile(profileId) };
    return this.#read('smm_list_connected_accounts', args, connectedAccountsFrom, parseConnectedAccounts);
  }

  /** Publishes now (publish_to_social). Safe to retry with the same idempotencyKey. */
  async publish(input: PostInput): Promise<PostResult> {
    const args = await this.#postArgs(input);
    const key = args.idempotencyKey as string;
    return this.#read('publish_to_social', args, (s, text) => postResultFrom(s, text, key), (text) => postResult(text, key));
  }

  /** Schedules for `scheduleAt` or the profile's next free slot (schedule_social_post). */
  async schedule(input: ScheduleInput): Promise<PostResult> {
    const timing = when(input);
    const args = { ...(await this.#postArgs(input)), ...timing };
    const key = args.idempotencyKey as string;
    return this.#read('schedule_social_post', args, (s, text) => postResultFrom(s, text, key), (text) => postResult(text, key));
  }

  /** Saves a draft in the Social Planner; nothing is posted (create_social_draft). Platforms need not be connected. */
  async draft(input: DraftInput): Promise<DraftResult> {
    const platforms = normalizePlatforms(input.platforms);
    const args: Record<string, unknown> = {
      profileId: await this.#profile(input.profileId),
      message: input.content,
      platforms,
    };
    if (input.mediaUrls?.length) args.mediaUrls = input.mediaUrls;
    if (input.title) args.title = input.title;
    return this.#read('create_social_draft', args, draftResultFrom, campaignRef);
  }

  /** The profile's campaigns, newest first (list_smm_campaigns). */
  async listPosts(input: ListPostsInput = {}): Promise<CampaignList> {
    const args: Record<string, unknown> = { profileId: await this.#profile(input.profileId) };
    if (input.status) args.status = input.status;
    if (input.take !== undefined) args.take = input.take;
    if (input.skip !== undefined) args.skip = input.skip;
    return this.#read('list_smm_campaigns', args, campaignListFrom, parseCampaignList);
  }

  /** One campaign with every platform's post, status, link, error and metrics (get_campaign_details). */
  async getPost(campaignId: number, options: { profileId?: number } = {}): Promise<CampaignDetails> {
    const profileId = await this.#profile(options.profileId);
    return this.#read('get_campaign_details', { profileId, campaignId }, campaignDetailsFrom, parseCampaignDetails);
  }

  /** Cancels a scheduled post; it becomes a draft again (cancel_scheduled_post). */
  async cancel(campaignId: number, options: { profileId?: number } = {}): Promise<CampaignRef> {
    const profileId = await this.#profile(options.profileId);
    return this.#read('cancel_scheduled_post', { profileId, campaignId }, cancelResultFrom, campaignRef);
  }

  /** Moves a scheduled post (reschedule_social_post). */
  async reschedule(input: RescheduleInput): Promise<RescheduleResult> {
    const timing = when(input);
    const args = { profileId: await this.#profile(input.profileId), campaignId: input.campaignId, ...timing };
    return this.#read('reschedule_social_post', args, rescheduleResultFrom, campaignRef);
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
    return this.#read('get_social_analytics', args, analyticsFrom, (text) => ({ posts: parseAnalytics(text), text }));
  }

  /** The owner's brand voice, for writing posts in their name (get_brand_brief). Same key rule as analytics(). */
  async brandBrief(profileId?: number): Promise<BrandBrief> {
    const args = { profileId: await this.#profile(profileId) };
    return this.#read('get_brand_brief', args, brandBriefFrom, (text) => ({ text }));
  }

  /**
   * Uploads an image or video and returns its public URL, to pass in mediaUrls.
   * POST /api/profiles/{profileId}/social-planner/media (multipart field `file`); needs the social:write scope.
   * The server takes one upload per account at a time (10 a minute, 100 a day), so upload files one after another.
   * A 429 is waited out within maxRetryWaitMs, else thrown as RateLimitedError with retryAfterSeconds.
   * The route ships with the next UniLink Core release; a server without it answers 404.
   */
  async uploadMedia(input: UploadMediaInput): Promise<UploadedMedia> {
    const profileId = await this.#profile(input.profileId);
    const blob =
      input.data instanceof Blob && (input.data.type || !input.contentType)
        ? input.data
        : new Blob([input.data as BlobPart], { type: input.contentType ?? 'application/octet-stream' });
    const url = `${this.baseUrl}/api/profiles/${encodeURIComponent(String(profileId))}/social-planner/media`;
    return this.#withRetries(async () => {
      const form = new FormData();
      form.append('file', blob, input.filename);
      const res = await this.#fetchOnce(
        url,
        {
          method: 'POST',
          headers: { 'X-API-Key': this.#apiKey, Accept: 'application/json', 'User-Agent': this.#userAgent },
          body: form,
        },
        this.#uploadTimeoutMs,
      );
      const payload = (await readJson(res)) as Record<string, unknown> | undefined;
      if (res.status === 401 || res.status === 403) throw authError(res.status, payload);
      if (!res.ok) {
        const message = (payload?.message ?? payload?.Message) as string | undefined;
        if (res.status === 404 || res.status === 400 || res.status === 415)
          throw createError({
            code: res.status === 404 ? 'NOT_FOUND' : 'INVALID_ARGUMENT',
            status: res.status,
            message:
              message ??
              (res.status === 404
                ? 'Media upload is not available: the profile was not found, or this UniLink API does not have the upload route yet.'
                : `Upload failed: HTTP ${res.status}.`),
          });
        throw httpError(res, message ?? `Upload failed: HTTP ${res.status}.`);
      }
      return payload as unknown as UploadedMedia;
    }, (e, attempt) => (notProcessed(e) ? this.#backoff(attempt, e) : undefined));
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
  if (retryAfterSeconds !== undefined && retryAfterSeconds > 0) return retryAfterSeconds * 1000;
  return Math.min(1000 * 2 ** attempt, 30_000);
}

/** HTTP 429 and 503: the server refused the request before running it, so repeating it is always safe. */
function notProcessed(error: UniLinkError): boolean {
  return error.status !== undefined && (error.status === 429 || error.status === 503) && error.retryable;
}

/** A non-OK HTTP answer: 429 → RateLimitedError, 503 → UnavailableError (both retryable, with Retry-After), else HTTP_ERROR. */
function httpError(res: Response, message: string): UniLinkError {
  const retryAfter = Number(res.headers.get('retry-after'));
  const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  if (res.status === 429 || res.status === 503)
    return createError({
      code: res.status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE',
      status: res.status,
      retryable: true,
      retryAfterSeconds,
      message,
    });
  return new UniLinkError({ code: 'HTTP_ERROR', status: res.status, message });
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
