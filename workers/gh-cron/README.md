# pyaar-radio-gh-cron (Cloudflare Worker)

GitHub sometimes skips or delays scheduled workflow runs (review backlog B1: the daily
Sync Crates job ran 15 to 20 hours late or not at all). This Worker is the backstop:
every 4 hours it checks each workflow's last **successful** run and dispatches the
workflow only if that run is older than allowed. A job that already ran on time is
left alone, and one that is running or queued counts as on time, so there are no double runs.

| Workflow | Expected | Dispatched if no success in |
|---|---|---|
| `crates.yml` (Sync Crates) | daily | 20 h |
| `sync-masterlist.yml` (Sync YouTube Music) | daily | 20 h |
| `radar-scan.yml` | weekly | 8 days |
| `sources.yml` (collectors) | monthly | 32 days |
| `crate-audit.yml` | monthly | 32 days |

Change the list in `wrangler.toml` (`WATCH`). The GitHub schedules stay as they are;
the Worker only fills gaps.

## Setup (done Dec 16, 2026)

- **Worker:** `pyaar-radio-gh-cron` on the pyaarproject Cloudflare account. Cron `17 */4 * * *`,
  `workers_dev = false`, so there is no public URL. The account's workers.dev subdomain
  `pyaarproject` was created so cron schedules could be saved.
- **Secret `GITHUB_TOKEN`:** the fine-grained token `pyaar-radio-dispatch`, scoped to repo
  `prahlaadr/pyaar-radio` only with Actions and Contents read/write, expiring Dec 2027. The same
  token is the Vercel env `GITHUB_DISPATCH_TOKEN`, which the radar Refresh / Apply buttons and
  the channel heart use. A copy is in `~/Projects/.secrets/secrets.env` (`GITHUB_DISPATCH_TOKEN`).
- **Redeploy after a change:** `cd workers/gh-cron && bunx wrangler deploy`.
- **See what it did:** `bunx wrangler tail`, or the dashboard: Workers & Pages, then
  `pyaar-radio-gh-cron`, then Logs.

## Upkeep

- **Token expiry (Dec 2027):** make a new fine-grained token with the same scope, then:
  1. `bunx wrangler secret put GITHUB_TOKEN`
  2. `vercel env rm GITHUB_DISPATCH_TOKEN production && vercel env add GITHUB_DISPATCH_TOKEN production`
  3. update secrets.env
  4. redeploy the site
- **Turning it off:** `bunx wrangler delete`, or remove the cron in the dashboard.
- **Second safety net:** the pyaar-health monitor (`~/Projects/04-automation/pyaar-health`,
  `check_radio_jobs`) still raises an alarm if a daily job goes 36 h without success.
