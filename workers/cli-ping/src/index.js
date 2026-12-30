// Counts terminal-radio use: one number per day for installs and one for launches.
// Nothing about the caller is read or stored (no IP, no user agent, no channel).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ping") {
      const event = url.searchParams.get("e") === "install" ? "install" : "play";
      const key = `${event}:${new Date().toISOString().slice(0, 10)}`;
      const count = parseInt((await env.USES.get(key)) || "0", 10) + 1;
      await env.USES.put(key, String(count));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/stats") {
      const { keys } = await env.USES.list();
      const stats = {};
      for (const { name } of keys) stats[name] = parseInt(await env.USES.get(name), 10);
      return Response.json(stats);
    }
    return new Response("Not found", { status: 404 });
  },
};
