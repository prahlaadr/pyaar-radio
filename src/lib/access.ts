// Who may see what. Visitors get the channels, the monthly playlists and the set pages; everything else (the song
// library, playlists, radar, write routes) needs the owner's login.
//
// src/middleware.ts applies this to every request, files in public/ included. It is an allow
// list on purpose: a new page or data file stays private until it is added here.

export const OWNER_COOKIE = "pyaar-admin";   // set by /api/login, holds ADMIN_TOKEN

// ADMIN_TOKEN unset: nobody is the owner on the deployed site, so forgetting it hides the
// library instead of exposing it. Local dev stays open.
export function isOwner(cookie: string | undefined): boolean {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return process.env.NODE_ENV !== "production";
  return cookie === token;
}

// The playlists behind the channels and the monthly ones. Liked songs and the rest are private.
// Written by scripts/build-public-data.ts, passed in at build time by next.config.ts.
const PUBLIC_PLAYLISTS = new Set((process.env.PUBLIC_PLAYLIST_IDS || "").split(",").filter(Boolean));

const PUBLIC_PATHS = new Set([
  "/", "/login", "/sets", "/tv",
  "/api/login",
  "/api/search-yt", "/api/search-sc",   // the player looks for another upload when a channel song won't play
  "/data/channels.json", "/data/starred.json", "/data/channel-bios.json",
  "/data/tamil-channel.json", "/data/nts.json", "/data/tv/channels.json",
  "/playlists/_index.json",             // visitors get the filtered copy, see middleware.ts
  "/cli/install.sh", "/cli/pyaar-channels",   // the terminal radio's installer and program
  "/favicon.ico", "/icon.svg", "/icon-192.png", "/icon-512.png", "/manifest.json",
]);
const PUBLIC_PATTERNS = [
  /^\/sets\/[a-z0-9-]+$/,
  /^\/data\/channel-(genres|soundcloud)\/[a-z0-9-]+\.json$/,
];

// Library pages that also exist as a channel: visitors go to the channel instead of the login
export const CHANNEL_INSTEAD: Record<string, string> = {
  "/ambient": "ambient", "/tamil": "tamil", "/tamil/ilaiyaraaja": "ilaiyaraaja",
};

export function isPublicPath(path: string): boolean {
  if (PUBLIC_PATHS.has(path) || PUBLIC_PATTERNS.some((re) => re.test(path))) return true;
  const playlist = path.match(/^\/playlists\/([\w-]+)\.json$/);
  return !!playlist && PUBLIC_PLAYLISTS.has(playlist[1]);
}
