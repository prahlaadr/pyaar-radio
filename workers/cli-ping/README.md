# pyaar-radio-cli-ping (Cloudflare Worker)

The use counter for the terminal radio in `cli/`. It keeps one number per day for installs
and one for launches, and nothing else: no IP address, no user agent, no channel name.

| Request | What it does |
|---|---|
| `GET https://cli.pyaarproject.org/ping?e=install` | adds 1 to `install:YYYY-MM-DD` (sent once by `cli/install.sh`) |
| `GET https://cli.pyaarproject.org/ping?e=play` | adds 1 to `play:YYYY-MM-DD` (sent once per launch of `pyaar-channels`) |
| `GET https://cli.pyaarproject.org/stats` | returns every count as JSON |

Anyone can skip the count by setting `PYAAR_NO_PING=1`. Two pings in the same instant can
count as one; that is fine for a rough "is anyone using it" number.

## Deploy (first done Dec 30, 2026)

```bash
cd workers/cli-ping
bunx wrangler deploy
curl https://cli.pyaarproject.org/stats
```

A new count can take up to a minute to show in `/stats`.
