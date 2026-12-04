# @unilink/social-cli

`unilink`: post to 13 social networks from your terminal with
[UniLink Social Planner](https://unil.ink/?utm_source=npm&utm_medium=oss&utm_campaign=unilink-social).

```sh
npm install -g @unilink/social-cli
unilink login                      # paste a key from Dashboard > Settings > Developer API
unilink accounts                   # what is connected
unilink post "Launch day!" --to x,linkedin,bluesky
```

The key must be for all profiles, with the scopes profile:read, social:read and social:write. `login` stores it in
`~/.config/unilink/config.json` (`%APPDATA%\unilink\config.json` on Windows), readable only by you.
`UNILINK_API_KEY` in the environment takes precedence.

## Commands

```
unilink login [--key <key>]
unilink whoami
unilink accounts
unilink post "<text>" --to x,linkedin [--media <url|file>]... [--at <ISO 8601> | --next-slot] [--draft]
             [--title <title>] [--tiktok-privacy public|friends|private]
unilink posts [--status scheduled|draft|published|failed] [--take n] [--skip n]
unilink post-info <campaignId>
unilink cancel <campaignId>
unilink reschedule <campaignId> --at <ISO 8601> | --next-slot
unilink analytics [--days n] [--platform name]
```

Global options: `--profile <id>` (default: your first profile) and `--json` (machine-readable output).

- `--media https://…` passes the link on. `--media ./photo.jpg` uploads the file first, which
  **requires UniLink API ≥ next release**.
- `--to` takes facebook, instagram, x (or twitter), linkedin, telegram, pinterest, threads, discord, youtube, tiktok,
  bluesky, wordpress and slack. TikTok also needs `--tiktok-privacy`.
- `analytics` needs the account API key (Account settings → API key), not a scoped key.
- Exit codes: 0 done; 1 the server refused, or the post failed on every network; 2 a mistake in the command line.

The Free plan allows 5 posts a month; UniLink Social removes that limit ([billing](https://unilink.us/billing#social)).

MIT
