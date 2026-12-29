// pyaar-radio-gh-cron: dispatch a GitHub workflow only when its last successful run
// is older than allowed (GitHub sometimes skips or delays scheduled runs).
// GITHUB_TOKEN: fine-grained token, repo prahlaadr/pyaar-radio only, permission
// "Actions: Read and write".

async function gh(env, path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${env.REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "pyaar-radio-gh-cron",
      ...(init.headers || {}),
    },
  });
  return r;
}

async function check(env, dispatch) {
  const watch = JSON.parse(env.WATCH);
  const report = [];
  const hour = new Date().getUTCHours();
  for (const [wf, rule] of Object.entries(watch)) {
    // a number = backstop only (dispatch when the last success is older than that many hours).
    // {at, max} = a daily job this Worker owns: dispatch in the `at` o'clock (UTC) slot, and
    // at any slot once the last success is older than `max` hours (a missed day).
    const maxHours = typeof rule === "number" ? rule : rule.max;
    const slot = typeof rule === "object" && hour === rule.at;
    const r = await gh(env, `/actions/workflows/${wf}/runs?status=success&per_page=1`);
    if (!r.ok) { report.push(`${wf}: GitHub ${r.status}`); continue; }
    const last = (await r.json()).workflow_runs?.[0];
    const age = last ? (Date.now() - Date.parse(last.created_at)) / 3.6e6 : Infinity;
    // a run already queued or in progress counts as "on it"
    const busy = await gh(env, `/actions/workflows/${wf}/runs?status=in_progress&per_page=1`);
    const queued = await gh(env, `/actions/workflows/${wf}/runs?status=queued&per_page=1`);
    const active = ((await busy.json()).total_count || 0) + ((await queued.json()).total_count || 0);
    if (!(age > maxHours || (slot && age > 12)) || active) { report.push(`${wf}: ok (${age.toFixed(1)}h${active ? ", running" : ""})`); continue; }
    if (!dispatch) { report.push(`${wf}: last success ${age.toFixed(1)}h ago, due, would dispatch`); continue; }
    const d = await gh(env, `/actions/workflows/${wf}/dispatches`, {
      method: "POST", body: JSON.stringify({ ref: "main" }), headers: { "Content-Type": "application/json" },
    });
    report.push(`${wf}: last success ${age.toFixed(1)}h ago, due, dispatched (${d.status})`);
  }
  return report.join("\n");
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(check(env, true).then((r) => console.log(r)));
  },
  // GET the worker URL to see the report. Read-only: only the cron dispatches.
  async fetch(_req, env) {
    return new Response(await check(env, false), { headers: { "Content-Type": "text/plain" } });
  },
};
