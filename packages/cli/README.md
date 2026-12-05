# @unilink/social-cli

`unilink`: post to 13 social networks from your terminal with
[UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social).

```sh
npm install -g @unilink/social-cli    # Node 20+, 22+ recommended
unilink login                      # paste a key from Dashboard > Settings > Developer API
unilink accounts                   # what is connected
unilink post "Launch day!" --to x,linkedin,bluesky
```

The CLI requires UniLink API with structured results (December 2026 or later); an older server fails with
`UNSUPPORTED_SERVER`.

The key must be for all profiles, with the scopes profile:read, social:read and social:write. `login` stores it in
`~/.config/unilink/config.json` (`%APPDATA%\unilink\config.json` on Windows), readable only by you.
`UNILINK_API_KEY` in the environment takes precedence. `login` asks for the key without echoing it; `login --key
<key>` also works, but leaves the key in your shell history.

## Commands

```
unilink login
unilink whoami
unilink accounts
unilink post "<text>" --to x,linkedin [--media <url|file>]... [--at <date> | --next-slot] [--draft]
             [--title <title>] [--tiktok-privacy public|friends|private] [--idempotency-key <key>]
unilink posts [--status scheduled|draft|published|failed] [--take n] [--skip n]
unilink post-info <campaignId>
unilink cancel <campaignId>
unilink reschedule <campaignId> --at <date> | --next-slot
unilink analytics [--days n] [--platform name]
```

Global options: `--profile <id>` (default: your first profile) and `--json` (machine-readable output).

- `--media https://…` passes the link on. `--media ./photo.jpg` uploads the file first, one file at a time. The
  upload route ships with the next UniLink Core release; until then the upload answers `NOT_FOUND`.
- `--at` takes ISO 8601 with a time. A time without an offset (`2026-03-01T10:00`) is your computer's local time;
  add `Z` or `+02:00` to say otherwise. A date alone is refused.
- When a post's answer is lost, the CLI repeats it with the same idempotency key. If it still fails, the error shows
  the key: check `unilink posts`, or run the same command again with `--idempotency-key <key>`, which cannot post
  twice. While it waits to repeat a call it prints `Retrying in Ns (CODE)...` to stderr.
- `--to` takes facebook, instagram, x (or twitter), linkedin, telegram, pinterest, threads, discord, youtube, tiktok,
  bluesky, wordpress and slack. TikTok also needs `--tiktok-privacy`.
- `analytics` needs the account API key (Account settings → API key), not a scoped key.
- Exit codes: 0 done; 1 the server refused, or the post failed on every network; 2 a mistake in the command line;
  3 partial (some networks took the post, some failed).
- With `--json`, results go to stdout as JSON, and so do errors: `{"error":{"code","message","idempotencyKey"}}`
  (`idempotencyKey` only for a failed post).

The Free plan allows 5 posts a month; UniLink Social removes that limit ([billing](https://unilink.us/billing#social)).

MIT
