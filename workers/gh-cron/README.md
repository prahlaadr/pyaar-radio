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

## Setup (Prahlaad, about 5 minutes)

1. **Create the GitHub token:** github.com, then Settings, Developer settings, Fine-grained tokens,
   Generate new token.
   - Name: `pyaar-radio-gh-cron`.
   - Expiration: 1 year. Set a reminder.
   - Repository access: Only select repositories, then `prahlaadr/pyaar-radio`.
   - Permissions: Repository permissions, then **Actions: Read and write**. Leave everything
     else at No access.
   - Generate, then copy the token.
2. **Deploy from this folder:**
   ```bash
   cd ~/Projects/01-web-apps/pyaar-radio/workers/gh-cron
   bunx wrangler login                      # opens the browser; pick the pyaarproject account
   bunx wrangler secret put GITHUB_TOKEN    # paste the token when asked
   bunx wrangler deploy
   ```
3. **Check it:** open the URL `wrangler deploy` prints (…workers.dev). It shows one line
   per workflow ("ok (3.2h)" or "would dispatch"). The page is read-only; only the cron
   dispatches. Logs: Cloudflare dashboard, then Workers & Pages, `pyaar-radio-gh-cron`, Logs.

## Upkeep

- **Token expiry:** when the token expires, the report shows `GitHub 401`. Make a new token
  (step 1) and run `bunx wrangler secret put GITHUB_TOKEN` again.
- **Turning it off:** `bunx wrangler delete`, or remove the cron in the dashboard.
- **Second safety net:** the pyaar-health monitor (`~/Projects/04-automation/pyaar-health`,
  `check_radio_jobs`) still raises an alarm if a daily job goes 36 h without success.
