import { chmod, mkdir, readFile as fsReadFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import {
  normalizePlatforms,
  UniLinkError,
  UniLinkSocial,
  type CampaignStatusFilter,
  type AnalyticsPlatform,
  type PlatformOptions,
  type UniLinkSocialOptions,
} from '@unilink/social';

export const CLI_VERSION = '0.1.0';
export const SIGNUP_URL = 'https://unil.ink/?utm_source=cli&utm_medium=oss&utm_campaign=unilink-social';
const UPGRADE_URL = 'https://unilink.us/billing#social';

/** The client methods the CLI uses (an UniLinkSocial in production, a fake in tests). */
export type SocialClient = Pick<
  UniLinkSocial,
  'account' | 'accounts' | 'publish' | 'schedule' | 'draft' | 'listPosts' | 'getPost' | 'cancel' | 'reschedule' | 'analytics' | 'uploadMedia'
>;

export interface StoredConfig {
  apiKey?: string;
  baseUrl?: string;
}

export interface CliDeps {
  env: Record<string, string | undefined>;
  stdout(text: string): void;
  stderr(text: string): void;
  createClient(options: UniLinkSocialOptions): SocialClient;
  loadConfig(): Promise<StoredConfig>;
  /** Returns the path written. */
  saveConfig(config: StoredConfig): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  /** Asks for a secret without echoing it. */
  prompt(question: string): Promise<string>;
}

/** A mistake in the command line: exit code 2. */
export class UsageError extends Error {}

const OPTIONS = {
  json: { type: 'boolean' },
  profile: { type: 'string' },
  key: { type: 'string' },
  to: { type: 'string' },
  media: { type: 'string', multiple: true },
  at: { type: 'string' },
  'next-slot': { type: 'boolean' },
  draft: { type: 'boolean' },
  title: { type: 'string' },
  'idempotency-key': { type: 'string' },
  'tiktok-privacy': { type: 'string' },
  status: { type: 'string' },
  take: { type: 'string' },
  skip: { type: 'string' },
  days: { type: 'string' },
  platform: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

export type CliValues = ReturnType<typeof parseCli>['values'];

export const HELP = `unilink ${CLI_VERSION}: publish and schedule social posts with UniLink Social Planner

Usage: unilink <command> [options]

Commands
  login                         Save your UniLink API key (asks for it without echo; --key <key> also
                                works but leaves the key in your shell history)
  whoami                        Your account, plan and profiles
  accounts                      Social accounts connected to the profile
  post "<text>" --to x,linkedin Publish now, or with --at / --next-slot schedule, or with --draft save a draft
      [--media <url|file>]...     Up to 10; a local file is uploaded first
      [--at <date> | --next-slot] [--draft] [--title <title>]
      [--tiktok-privacy public|friends|private]   Required when posting to TikTok
      [--idempotency-key <key>]   Repeat a post whose answer was lost; it cannot post twice
  posts [--status scheduled|draft|published|failed] [--take n] [--skip n]
  post-info <campaignId>        One post with each network's status, link, error and metrics
  cancel <campaignId>           Cancel a scheduled post (it becomes a draft)
  reschedule <campaignId> --at <date> | --next-slot
  analytics [--days n] [--platform name]

Global options
  --profile <id>   Profile to use (default: your first profile)
  --json           Machine-readable output
  -h, --help       This help
  -v, --version    Version

Dates are ISO 8601 with a time. Without an offset (2026-03-01T10:00) the time is your computer's
local time; add Z or +02:00 to say otherwise.

Exit codes: 0 done, 1 error (or every network failed), 2 bad command line,
3 partial (some networks took the post, some failed).
With --json an error goes to stdout as {"error":{"code","message","idempotencyKey"}}.

Networks: facebook, instagram, x (twitter), linkedin, telegram, pinterest, threads, discord,
youtube, tiktok, bluesky, wordpress, slack.

The key comes from UNILINK_API_KEY or from the file \`unilink login\` writes.
No account yet? Create one free: ${SIGNUP_URL}`;

/** Splits argv into the command, its positional arguments and the options. Throws UsageError. */
export function parseCli(argv: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [command, ...rest] = parsed.positionals;
  return { command, args: rest, values: parsed.values };
}

/** Where `unilink login` keeps the key: %APPDATA%\unilink on Windows, $XDG_CONFIG_HOME/unilink or ~/.config/unilink elsewhere. */
export function configPath(env: Record<string, string | undefined> = process.env, platform = process.platform, home = homedir()): string {
  const base =
    platform === 'win32' ? env.APPDATA ?? join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME ?? join(home, '.config');
  return join(base, 'unilink', 'config.json');
}

const CONTENT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};

export async function run(argv: string[], overrides: Partial<CliDeps> = {}): Promise<number> {
  const deps: CliDeps = { ...defaultDeps(), ...overrides };
  let parsed: ReturnType<typeof parseCli>;
  try {
    parsed = parseCli(argv);
  } catch (error) {
    deps.stderr(`${(error as Error).message}\nRun \`unilink --help\` for usage.`);
    return 2;
  }
  const { command, args, values } = parsed;
  if (values.version) {
    deps.stdout(CLI_VERSION);
    return 0;
  }
  if (values.help || !command) {
    deps.stdout(HELP);
    return 0;
  }

  try {
    return await dispatch(command, args, values, deps);
  } catch (error) {
    const known = error instanceof UniLinkError;
    const code = error instanceof UsageError ? 'USAGE' : known ? error.code : 'ERROR';
    const message = (error as Error)?.message ?? String(error);
    const idempotencyKey = known ? error.idempotencyKey : undefined;
    if (values.json) {
      deps.stdout(JSON.stringify({ error: { code, message, ...(idempotencyKey ? { idempotencyKey } : {}) } }, null, 2));
    } else if (error instanceof UsageError) {
      deps.stderr(`${message}\nRun \`unilink --help\` for usage.`);
    } else if (known) {
      deps.stderr(`Error [${code}]: ${message}${hint(error)}${keyHint(error)}`);
    } else {
      deps.stderr(`Error: ${message}`);
    }
    return error instanceof UsageError ? 2 : 1;
  }
}

/** For a failed post: how to find out whether it went out, and how to repeat it safely. */
/** Failures after which nobody knows whether the post went out. A refused post (bad argument, not connected) did not. */
const UNCERTAIN = new Set(['NETWORK_ERROR', 'HTTP_ERROR', 'BUSY', 'UNAVAILABLE', 'INTERNAL']);

function keyHint(error: UniLinkError): string {
  if (!error.idempotencyKey || !UNCERTAIN.has(error.code)) return '';
  return (
    `\nIdempotency key: ${error.idempotencyKey}` +
    '\nCheck `unilink posts` before posting again, or repeat the same command with ' +
    `--idempotency-key ${error.idempotencyKey}: it cannot post twice.`
  );
}

function hint(error: UniLinkError): string {
  switch (error.code) {
    case 'UNAUTHORIZED':
      return '\nRun `unilink login` with a valid key.';
    case 'FORBIDDEN':
      return '\nUse a key for all profiles (not bound to one profile).';
    case 'MISSING_SCOPE':
      return '\nCreate a key with the profile:read, social:read and social:write scopes in Dashboard > Settings > Developer API.';
    case 'SOCIAL_PLAN_REQUIRED':
      return `\nUniLink Social removes the free monthly post limit: ${UPGRADE_URL}`;
    case 'NOT_CONNECTED':
      return '\nConnect the account in the UniLink Dashboard (Social Planner), then run `unilink accounts`.';
    default:
      return '';
  }
}

async function dispatch(command: string, args: string[], values: CliValues, deps: CliDeps): Promise<number> {
  const out = (text: string, data: unknown) => deps.stdout(values.json ? JSON.stringify(data, null, 2) : text.trimEnd());

  switch (command) {
    case 'login':
      return login(values, deps);
    case 'whoami': {
      const info = await (await client(values, deps)).account();
      out(info.text, info);
      return 0;
    }
    case 'accounts': {
      const result = await (await client(values, deps)).accounts(profileOf(values));
      out(result.text, result);
      return 0;
    }
    case 'post':
      return post(args, values, deps, out);
    case 'posts': {
      const status = values.status as CampaignStatusFilter | undefined;
      if (status && !['scheduled', 'draft', 'published', 'failed'].includes(status))
        throw new UsageError('--status must be scheduled, draft, published or failed.');
      const list = await (await client(values, deps)).listPosts({
        profileId: profileOf(values),
        ...(status ? { status } : {}),
        ...(values.take ? { take: intOf('--take', values.take) } : {}),
        ...(values.skip ? { skip: intOf('--skip', values.skip, 0) } : {}),
      });
      out(list.text, list);
      return 0;
    }
    case 'post-info': {
      const details = await (await client(values, deps)).getPost(idOf(args), { profileId: profileOf(values) });
      out(details.text, details);
      return 0;
    }
    case 'cancel': {
      const result = await (await client(values, deps)).cancel(idOf(args), { profileId: profileOf(values) });
      out(result.text, result);
      return 0;
    }
    case 'reschedule': {
      const campaignId = idOf(args);
      const timing = timingOf(values);
      if (!timing) throw new UsageError('reschedule needs --at <ISO 8601> or --next-slot.');
      const result = await (await client(values, deps)).reschedule({ campaignId, profileId: profileOf(values), ...timing });
      out(result.text, result);
      return 0;
    }
    case 'analytics': {
      const result = await (await client(values, deps)).analytics({
        profileId: profileOf(values),
        ...(values.days ? { days: intOf('--days', values.days) } : {}),
        ...(values.platform ? { platform: values.platform as AnalyticsPlatform } : {}),
      });
      out(result.text, result);
      return 0;
    }
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

async function login(values: CliValues, deps: CliDeps): Promise<number> {
  const key = (values.key ?? (await deps.prompt('UniLink API key: '))).trim();
  if (!key) throw new UsageError(`No key given. Create one in the UniLink Dashboard (Settings > Developer API). No account yet? ${SIGNUP_URL}`);
  const config = await deps.loadConfig();
  const baseUrl = deps.env.UNILINK_BASE_URL ?? config.baseUrl;
  const social = deps.createClient({ apiKey: key, ...(baseUrl ? { baseUrl } : {}), onRetry: retryNotice(deps) });

  let who = '';
  try {
    const info = await social.account();
    who = ` as ${info.email ?? 'your account'} (${info.profiles.length} profile${info.profiles.length === 1 ? '' : 's'})`;
  } catch (error) {
    // A key without profile:read still works for social commands with --profile; any other failure means a bad key.
    if (!(error instanceof UniLinkError && error.code === 'MISSING_SCOPE')) throw error;
    deps.stderr('Warning: this key lacks the profile:read scope, so pass --profile <id> to every command.');
  }
  const path = await deps.saveConfig({ ...config, apiKey: key });
  deps.stdout(`Logged in${who}. Key saved to ${path}`);
  return 0;
}

async function post(
  args: string[],
  values: CliValues,
  deps: CliDeps,
  out: (text: string, data: unknown) => void,
): Promise<number> {
  const content = args.join(' ').trim();
  if (!content) throw new UsageError('post needs the text: unilink post "Hello" --to x,linkedin');
  if (!values.to) throw new UsageError('post needs --to, e.g. --to x,linkedin');
  const platforms = normalizePlatforms(values.to.split(',').map((p) => p.trim()).filter(Boolean));
  const timing = timingOf(values);
  if (values.draft && timing) throw new UsageError('--draft cannot be combined with --at or --next-slot.');

  let platformOptions: PlatformOptions | undefined;
  const privacy = values['tiktok-privacy'];
  if (privacy !== undefined) {
    if (!['public', 'friends', 'private'].includes(privacy)) throw new UsageError('--tiktok-privacy must be public, friends or private.');
    platformOptions = { tiktok: { privacyLevel: privacy as 'public' | 'friends' | 'private' } };
  } else if (platforms.includes('tiktok') && !values.draft) {
    throw new UsageError('TikTok needs --tiktok-privacy public|friends|private: who can see the video is your choice.');
  }

  const social = await client(values, deps);
  const profileId = profileOf(values);
  const mediaUrls: string[] = [];
  for (const media of values.media ?? []) {
    if (/^https?:\/\//i.test(media)) {
      mediaUrls.push(media);
      continue;
    }
    const data = await deps.readFile(media);
    const uploaded = await social.uploadMedia({
      data,
      filename: basename(media),
      contentType: CONTENT_TYPES[extname(media).toLowerCase()] ?? 'application/octet-stream',
      ...(profileId !== undefined ? { profileId } : {}),
    });
    if (!values.json) deps.stderr(`Uploaded ${media} -> ${uploaded.url}`);
    mediaUrls.push(uploaded.url);
  }

  const base = {
    content,
    platforms,
    ...(profileId !== undefined ? { profileId } : {}),
    ...(mediaUrls.length ? { mediaUrls } : {}),
    ...(values.title ? { title: values.title } : {}),
  };
  if (values.draft) {
    const draft = await social.draft(base);
    out(draft.text, draft);
    return 0;
  }
  const idempotencyKey = values['idempotency-key'];
  const withOptions = {
    ...base,
    ...(platformOptions ? { platformOptions } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  const result = timing ? await social.schedule({ ...withOptions, ...timing }) : await social.publish(withOptions);
  out(result.text, result);
  return result.status === 'failed' ? 1 : result.status === 'partial' ? 3 : 0;
}

function timingOf(values: CliValues): { scheduleAt: string } | { nextFreeSlot: true } | undefined {
  if (values.at && values['next-slot']) throw new UsageError('Give --at or --next-slot, not both.');
  if (values.at) {
    // JavaScript reads a bare date as midnight UTC, not local midnight: ask for the time instead of guessing.
    if (/^\d{4}-\d{2}-\d{2}$/.test(values.at.trim()))
      throw new UsageError(`--at needs a time as well as a date, e.g. ${values.at.trim()}T09:00 (your local time).`);
    const at = new Date(values.at);
    if (Number.isNaN(at.getTime()))
      throw new UsageError(`--at is not a date: ${values.at}. Use ISO 8601, e.g. 2026-03-01T10:00 or 2026-03-01T10:00:00Z.`);
    // The server reads a time without an offset as UTC; a person typing 10:00 means 10:00 where they are.
    return { scheduleAt: at.toISOString() };
  }
  if (values['next-slot']) return { nextFreeSlot: true };
  return undefined;
}

function intOf(name: string, raw: string, min = 1): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`${name} must be a whole number${min > 0 ? ' above 0' : ''}.`);
  return n;
}

function idOf(args: string[]): number {
  if (!args[0]) throw new UsageError('This command needs a campaign id (see `unilink posts`).');
  return intOf('campaign id', args[0]);
}

function profileOf(values: CliValues): number | undefined {
  return values.profile !== undefined ? intOf('--profile', values.profile) : undefined;
}

async function client(values: CliValues, deps: CliDeps): Promise<SocialClient> {
  const config = await deps.loadConfig();
  const apiKey = deps.env.UNILINK_API_KEY || config.apiKey;
  if (!apiKey)
    throw new UniLinkError({
      code: 'UNAUTHORIZED',
      message: `No API key. Run \`unilink login\` or set UNILINK_API_KEY. No UniLink account yet? Create one free: ${SIGNUP_URL}`,
    });
  const baseUrl = deps.env.UNILINK_BASE_URL || config.baseUrl;
  const profileId = profileOf(values);
  return deps.createClient({
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    ...(profileId !== undefined ? { profileId } : {}),
    onRetry: retryNotice(deps),
  });
}

/** Tells the person why nothing happens while the SDK waits to repeat a call (BUSY, rate limit, lost answer). */
function retryNotice(deps: CliDeps): UniLinkSocialOptions['onRetry'] {
  return ({ delayMs, error }) => deps.stderr(`Retrying in ${Math.ceil(delayMs / 1000)}s (${error.code})...`);
}

// ─── Defaults: real files, terminal and network ─────────────────────────────

function defaultDeps(): CliDeps {
  return {
    env: process.env,
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    createClient: (options) => new UniLinkSocial(options),
    loadConfig,
    saveConfig,
    readFile: async (path) => new Uint8Array(await fsReadFile(path)),
    prompt: promptHidden,
  };
}

async function loadConfig(): Promise<StoredConfig> {
  try {
    return JSON.parse(await fsReadFile(configPath(), 'utf8')) as StoredConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/** Writes the config readable by the user only (0600; Windows ignores the mode and keeps the profile folder's ACL). */
async function saveConfig(config: StoredConfig): Promise<string> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
  return path;
}

async function promptHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: Boolean(process.stdin.isTTY) });
  try {
    return await new Promise<string>((resolve) => rl.question('', resolve));
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
}
