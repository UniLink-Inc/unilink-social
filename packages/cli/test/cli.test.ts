import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { UniLinkError, UniLinkSocial, type UniLinkSocialOptions } from '@unilink/social';
import { configPath, parseCli, run, UsageError, type CliDeps, type SocialClient } from '../src/cli.js';
import { ACCOUNT, headerOf, json, mockFetch, toolStructured, toolText } from '../../sdk/test/helpers.js';

const POST_RESULT = {
  campaignId: 901,
  status: 'published',
  text: 'campaignId=901 status=published idempotentReplay=false',
  idempotentReplay: false,
  idempotencyKey: 'k',
  platforms: [],
};

/** A fake client whose methods resolve to `POST_RESULT`-like values, plus captured deps output. */
function harness(env: Record<string, string | undefined> = { UNILINK_API_KEY: 'ulk_env' }, config = {}) {
  const fake = {
    account: vi.fn(async () => ({ email: 'owner@example.org', planId: 1, profiles: [{ id: 42, username: 'maria', name: 'Maria' }], text: 'Account: owner@example.org' })),
    accounts: vi.fn(async () => ({ accounts: [], notConnected: [], text: 'accounts' })),
    publish: vi.fn(async () => POST_RESULT),
    schedule: vi.fn(async () => ({ ...POST_RESULT, status: 'scheduled' })),
    draft: vi.fn(async () => ({ campaignId: 902, status: 'draft', text: 'campaignId=902 status=draft' })),
    listPosts: vi.fn(async () => ({ campaigns: [], hasMore: false, nextSkip: null, text: 'list' })),
    getPost: vi.fn(async () => ({ text: 'details' })),
    cancel: vi.fn(async () => ({ campaignId: 77, status: 'draft', text: 'campaignId=77 status=draft' })),
    reschedule: vi.fn(async () => ({ campaignId: 77, status: 'scheduled', text: 'campaignId=77 status=scheduled' })),
    analytics: vi.fn(async () => ({ posts: [], text: 'analytics' })),
    uploadMedia: vi.fn(async () => ({ url: 'https://cdn.example.org/u.jpg', type: 'image', bytes: 3, contentType: 'image/jpeg' })),
  };
  const out: string[] = [];
  const err: string[] = [];
  const created: UniLinkSocialOptions[] = [];
  const saved: unknown[] = [];
  const deps: Partial<CliDeps> = {
    env,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    createClient: (options) => {
      created.push(options);
      return fake as unknown as SocialClient;
    },
    loadConfig: async () => ({ ...config }),
    saveConfig: async (c) => {
      saved.push(c);
      return '/home/u/.config/unilink/config.json';
    },
    readFile: async () => new Uint8Array([1, 2, 3]),
    prompt: async () => 'ulk_prompted',
  };
  return { fake, out, err, created, saved, deps, run: (...argv: string[]) => run(argv, deps) };
}

describe('parseCli', () => {
  it('splits the command, its arguments and the options', () => {
    const p = parseCli(['post', 'Hello', 'world', '--to', 'x,linkedin', '--media', 'a.jpg', '--media', 'https://e.org/b.png', '--json']);
    expect(p.command).toBe('post');
    expect(p.args).toEqual(['Hello', 'world']);
    expect(p.values.to).toBe('x,linkedin');
    expect(p.values.media).toEqual(['a.jpg', 'https://e.org/b.png']);
    expect(p.values.json).toBe(true);
  });

  it('refuses an unknown option', () => {
    expect(() => parseCli(['post', 'x', '--bogus'])).toThrow(UsageError);
  });
});

describe('configPath', () => {
  it('uses APPDATA on Windows and XDG_CONFIG_HOME or ~/.config elsewhere', () => {
    expect(configPath({ APPDATA: 'AD' }, 'win32', 'H')).toBe(join('AD', 'unilink', 'config.json'));
    expect(configPath({ XDG_CONFIG_HOME: 'X' }, 'linux', 'H')).toBe(join('X', 'unilink', 'config.json'));
    expect(configPath({}, 'darwin', 'H')).toBe(join('H', '.config', 'unilink', 'config.json'));
  });
});

describe('post', () => {
  it('publishes now, mapping x to twitter, and prints the server text', async () => {
    const h = harness();
    expect(await h.run('post', 'Hello world', '--to', 'x, linkedin')).toBe(0);
    expect(h.created[0]).toEqual({ apiKey: 'ulk_env', onRetry: expect.any(Function) });
    expect(h.fake.publish).toHaveBeenCalledWith({ content: 'Hello world', platforms: ['twitter', 'linkedin'] });
    expect(h.out).toEqual([POST_RESULT.text]);
  });

  it('schedules with --at or --next-slot, saves with --draft, and passes --title and --profile', async () => {
    const h = harness();
    await h.run('post', 'A', '--to', 'bluesky', '--at', '2030-01-01T10:00:00Z', '--profile', '43', '--title', 'T');
    expect(h.fake.schedule).toHaveBeenCalledWith({ content: 'A', platforms: ['bluesky'], profileId: 43, title: 'T', scheduleAt: '2030-01-01T10:00:00.000Z' });
    expect(h.created[0]).toEqual({ apiKey: 'ulk_env', profileId: 43, onRetry: expect.any(Function) });

    await h.run('post', 'B', '--to', 'threads', '--next-slot');
    expect(h.fake.schedule).toHaveBeenLastCalledWith({ content: 'B', platforms: ['threads'], nextFreeSlot: true });

    await h.run('post', 'C', '--to', 'tiktok', '--draft');
    expect(h.fake.draft).toHaveBeenCalledWith({ content: 'C', platforms: ['tiktok'] });
  });

  it('sends the TikTok privacy choice and requires it outside drafts', async () => {
    const h = harness();
    expect(await h.run('post', 'V', '--to', 'tiktok', '--media', 'https://e.org/v.mp4')).toBe(2);
    expect(h.err[0]).toMatch(/--tiktok-privacy/);
    expect(await h.run('post', 'V', '--to', 'tiktok', '--media', 'https://e.org/v.mp4', '--tiktok-privacy', 'friends')).toBe(0);
    expect(h.fake.publish).toHaveBeenCalledWith({
      content: 'V',
      platforms: ['tiktok'],
      mediaUrls: ['https://e.org/v.mp4'],
      platformOptions: { tiktok: { privacyLevel: 'friends' } },
    });
  });

  it.each([
    [['post', '--to', 'x'], /needs the text/],
    [['post', 'Hi'], /needs --to/],
    [['post', 'Hi', '--to', 'myspace'], null],
    [['post', 'Hi', '--to', 'x', '--draft', '--next-slot'], /--draft cannot/],
    [['post', 'Hi', '--to', 'x', '--at', '2030-01-01T00:00:00Z', '--next-slot'], /not both/],
    [['post', 'Hi', '--to', 'x', '--at', 'tomorrow'], /not a date/],
  ])('rejects %j before calling the API', async (argv, message) => {
    const h = harness();
    const code = await h.run(...(argv as string[]));
    expect(code).toBeGreaterThan(0);
    if (message) expect(h.err.join('\n')).toMatch(message);
    expect(h.fake.publish).not.toHaveBeenCalled();
    expect(h.fake.schedule).not.toHaveBeenCalled();
  });

  it('uploads a local --media file first and passes the URL on; an https link passes through', async () => {
    const h = harness();
    expect(await h.run('post', 'Pic', '--to', 'instagram', '--media', 'photos/pic.JPG', '--media', 'https://e.org/b.png')).toBe(0);
    expect(h.fake.uploadMedia).toHaveBeenCalledWith({ data: new Uint8Array([1, 2, 3]), filename: 'pic.JPG', contentType: 'image/jpeg' });
    expect(h.fake.publish).toHaveBeenCalledWith({
      content: 'Pic',
      platforms: ['instagram'],
      mediaUrls: ['https://cdn.example.org/u.jpg', 'https://e.org/b.png'],
    });
    expect(h.err[0]).toBe('Uploaded photos/pic.JPG -> https://cdn.example.org/u.jpg');
  });

  it('exits 1 when every platform failed, and prints JSON with --json', async () => {
    const h = harness();
    h.fake.publish.mockResolvedValueOnce({ ...POST_RESULT, status: 'failed' });
    expect(await h.run('post', 'Hi', '--to', 'x', '--json')).toBe(1);
    expect(JSON.parse(h.out[0] ?? '')).toMatchObject({ campaignId: 901, status: 'failed' });
  });
});

describe('other commands', () => {
  it('lists, shows, cancels and reschedules by campaign id', async () => {
    const h = harness();
    expect(await h.run('posts', '--status', 'scheduled', '--take', '5')).toBe(0);
    expect(h.fake.listPosts).toHaveBeenCalledWith({ profileId: undefined, status: 'scheduled', take: 5 });
    expect(await h.run('post-info', '77')).toBe(0);
    expect(h.fake.getPost).toHaveBeenCalledWith(77, { profileId: undefined });
    expect(await h.run('cancel', '77', '--profile', '42')).toBe(0);
    expect(h.fake.cancel).toHaveBeenCalledWith(77, { profileId: 42 });
    expect(await h.run('reschedule', '77', '--next-slot')).toBe(0);
    expect(h.fake.reschedule).toHaveBeenCalledWith({ campaignId: 77, profileId: undefined, nextFreeSlot: true });
    expect(await h.run('analytics', '--days', '7')).toBe(0);
    expect(h.fake.analytics).toHaveBeenCalledWith({ profileId: undefined, days: 7 });
    expect(await h.run('whoami')).toBe(0);
    expect(await h.run('accounts')).toBe(0);
  });

  it('refuses bad arguments with exit code 2', async () => {
    const h = harness();
    expect(await h.run('posts', '--status', 'archived')).toBe(2);
    expect(await h.run('cancel')).toBe(2);
    expect(await h.run('cancel', 'abc')).toBe(2);
    expect(await h.run('reschedule', '77')).toBe(2);
    expect(await h.run('frobnicate')).toBe(2);
  });

  it('explains a missing key with the signup link', async () => {
    const h = harness({});
    expect(await h.run('accounts')).toBe(1);
    expect(h.err[0]).toMatch(/^Error \[UNAUTHORIZED\]: No API key/);
    expect(h.err[0]).toContain('https://unil.ink/?utm_source=cli');
    expect(h.created).toHaveLength(0);
  });

  it('reads the key from the saved config when UNILINK_API_KEY is unset', async () => {
    const h = harness({}, { apiKey: 'ulk_saved', baseUrl: 'https://staging.example.org' });
    expect(await h.run('accounts')).toBe(0);
    expect(h.created[0]).toEqual({ apiKey: 'ulk_saved', baseUrl: 'https://staging.example.org', onRetry: expect.any(Function) });
  });

  it('prints the server error with its code and a hint', async () => {
    const h = harness();
    h.fake.publish.mockRejectedValueOnce(new UniLinkError({ code: 'SOCIAL_PLAN_REQUIRED', field: 'posts', message: 'Monthly limit reached.' }));
    expect(await h.run('post', 'Hi', '--to', 'x')).toBe(1);
    expect(h.err[0]).toBe('Error [SOCIAL_PLAN_REQUIRED]: Monthly limit reached.\nUniLink Social removes the free monthly post limit: https://unilink.us/billing#social');
  });
});

describe('login', () => {
  it('checks the key, then saves it', async () => {
    const h = harness({});
    expect(await h.run('login', '--key', ' ulk_new ')).toBe(0);
    expect(h.created[0]).toEqual({ apiKey: 'ulk_new', onRetry: expect.any(Function) });
    expect(h.saved).toEqual([{ apiKey: 'ulk_new' }]);
    expect(h.out[0]).toMatch(/^Logged in as owner@example.org \(1 profile\)/);
  });

  it('asks for the key when --key is left out, and saves a key without profile:read with a warning', async () => {
    const h = harness({});
    h.fake.account.mockRejectedValueOnce(new UniLinkError({ code: 'MISSING_SCOPE', message: 'scope' }));
    expect(await h.run('login')).toBe(0);
    expect(h.saved).toEqual([{ apiKey: 'ulk_prompted' }]);
    expect(h.err[0]).toMatch(/profile:read/);
  });

  it('does not save a key the server refuses', async () => {
    const h = harness({});
    h.fake.account.mockRejectedValueOnce(new UniLinkError({ code: 'UNAUTHORIZED', message: 'bad key' }));
    expect(await h.run('login', '--key', 'ulk_bad')).toBe(1);
    expect(h.saved).toEqual([]);
  });
});

describe('wiring with the real SDK (mocked fetch)', () => {
  it('post --media ./file uploads to the media route, then publishes with the returned URL', async () => {
    const { fetch, calls } = mockFetch(
      toolStructured('Account: owner@example.org', ACCOUNT),
      json({ url: 'https://cdn.unilink.us/u/pic.jpg', type: 'image', bytes: 3, contentType: 'image/jpeg' }),
      toolStructured('Post sent.', {
        campaignId: 5,
        status: 'published',
        nextFreeSlot: false,
        idempotentReplay: false,
        platforms: [{ platform: 'instagram', status: 'PUBLISHED', postId: 9, url: 'https://instagram.com/p/x' }],
      }),
    );
    const h = harness();
    const deps = { ...h.deps, createClient: (o: UniLinkSocialOptions) => new UniLinkSocial({ ...o, fetch }) };
    expect(await run(['post', 'Pic', '--to', 'instagram', '--media', './pic.jpg', '--json'], deps)).toBe(0);

    expect(calls[0]?.rpc?.params?.name).toBe('get_account_info');
    expect(calls[1]?.url).toBe('https://unilink.us/api/profiles/42/social-planner/media');
    expect(headerOf(calls[1]!, 'x-api-key')).toBe('ulk_env');
    expect((calls[1]?.init.body as FormData).get('file')).toBeInstanceOf(Blob);
    expect(calls[2]?.rpc?.params).toMatchObject({
      name: 'publish_to_social',
      arguments: { profileId: 42, content: 'Pic', platforms: ['instagram'], mediaUrls: ['https://cdn.unilink.us/u/pic.jpg'] },
    });
    expect(JSON.parse(h.out[0] ?? '')).toMatchObject({ campaignId: 5, status: 'published' });
  });

  it('reports a UniLink API without structured results as UNSUPPORTED_SERVER', async () => {
    const { fetch } = mockFetch(toolText('Account: owner@example.org'), toolText('Account: owner@example.org'));
    const h = harness();
    const deps = { ...h.deps, createClient: (o: UniLinkSocialOptions) => new UniLinkSocial({ ...o, fetch }) };
    expect(await run(['whoami'], deps)).toBe(1);
    expect(h.err[0]).toMatch(/^Error \[UNSUPPORTED_SERVER\]: .*requires UniLink API with structured results \(December 2026 or later\)/);
    expect(await run(['whoami', '--json'], deps)).toBe(1);
    expect(JSON.parse(h.out[0] ?? '')).toMatchObject({ error: { code: 'UNSUPPORTED_SERVER' } });
  });
});

describe('fix round 1', () => {
  it('sends --at without an offset as the local time, converted to UTC', async () => {
    const h = harness();
    expect(await h.run('post', 'A', '--to', 'bluesky', '--at', '2030-01-01T10:00')).toBe(0);
    expect(h.fake.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleAt: new Date(2030, 0, 1, 10, 0).toISOString() }),
    );
    expect(await h.run('reschedule', '77', '--at', '2030-01-01T10:00+02:00')).toBe(0);
    expect(h.fake.reschedule).toHaveBeenCalledWith({ campaignId: 77, profileId: undefined, scheduleAt: '2030-01-01T08:00:00.000Z' });
  });

  it('exits 3 on a partial result', async () => {
    const h = harness();
    h.fake.publish.mockResolvedValueOnce({ ...POST_RESULT, status: 'partial' });
    expect(await h.run('post', 'Hi', '--to', 'x,linkedin')).toBe(3);
  });

  it('passes --idempotency-key on to the SDK', async () => {
    const h = harness();
    expect(await h.run('post', 'Hi', '--to', 'x', '--idempotency-key', 'again-1')).toBe(0);
    expect(h.fake.publish).toHaveBeenCalledWith({ content: 'Hi', platforms: ['twitter'], idempotencyKey: 'again-1' });
  });

  it('prints the idempotency key of a failed post, as text and with --json', async () => {
    const lost = () => new UniLinkError({ code: 'NETWORK_ERROR', message: 'UniLink did not answer.', idempotencyKey: 'k-123' });
    const h = harness();
    h.fake.publish.mockRejectedValueOnce(lost());
    expect(await h.run('post', 'Hi', '--to', 'x')).toBe(1);
    expect(h.err[0]).toContain('Idempotency key: k-123');
    expect(h.err[0]).toContain('--idempotency-key k-123');

    h.fake.publish.mockRejectedValueOnce(lost());
    expect(await h.run('post', 'Hi', '--to', 'x', '--json')).toBe(1);
    expect(JSON.parse(h.out.at(-1) ?? '')).toEqual({
      error: { code: 'NETWORK_ERROR', message: 'UniLink did not answer.', idempotencyKey: 'k-123' },
    });
  });

  it('prints a usage error as JSON with --json', async () => {
    const h = harness();
    expect(await h.run('cancel', '--json')).toBe(2);
    expect(JSON.parse(h.out[0] ?? '')).toMatchObject({ error: { code: 'USAGE' } });
  });

  it('tells the person when it waits to retry', async () => {
    const h = harness();
    expect(await h.run('accounts')).toBe(0);
    h.created[0]?.onRetry?.({ attempt: 1, delayMs: 2500, error: new UniLinkError({ code: 'BUSY', message: 'busy' }) });
    expect(h.err).toContain('Retrying in 3s (BUSY)...');
  });

  it('refuses a non-https base URL from the saved config', async () => {
    const h = harness({}, { apiKey: 'ulk_saved', baseUrl: 'http://evil.example.org' });
    const deps = { ...h.deps, createClient: (o: UniLinkSocialOptions) => new UniLinkSocial(o) };
    expect(await run(['accounts'], deps)).toBe(1);
    expect(h.err[0]).toMatch(/^Error \[INVALID_ARGUMENT\]: baseUrl must use https/);
  });
});

describe('polish round', () => {
  it('refuses a date-only --at instead of reading it as midnight UTC', async () => {
    const h = harness();
    expect(await h.run('post', 'A', '--to', 'bluesky', '--at', '2026-03-01')).toBe(2);
    expect(h.err[0]).toMatch(/--at needs a time as well as a date, e\.g\. 2026-03-01T09:00/);
    expect(await h.run('reschedule', '77', '--at', '2026-03-01')).toBe(2);
    expect(h.fake.schedule).not.toHaveBeenCalled();
    expect(h.fake.reschedule).not.toHaveBeenCalled();
  });

  it.each(['NETWORK_ERROR', 'HTTP_ERROR', 'BUSY', 'UNAVAILABLE', 'INTERNAL'])('shows the idempotency key hint after %s', async (code) => {
    const h = harness();
    h.fake.publish.mockRejectedValueOnce(new UniLinkError({ code, message: 'm', idempotencyKey: 'k-1' }));
    expect(await h.run('post', 'Hi', '--to', 'x')).toBe(1);
    expect(h.err[0]).toContain('--idempotency-key k-1');
  });

  it.each(['INVALID_ARGUMENT', 'NOT_CONNECTED', 'SOCIAL_PLAN_REQUIRED', 'LIMIT_REACHED'])('hides it after %s (nothing was posted)', async (code) => {
    const h = harness();
    h.fake.publish.mockRejectedValueOnce(new UniLinkError({ code, message: 'm', idempotencyKey: 'k-1' }));
    expect(await h.run('post', 'Hi', '--to', 'x')).toBe(1);
    expect(h.err[0]).not.toContain('idempotency');
  });
});
