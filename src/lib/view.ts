// Which app to draw: the full one for the owner, the channels for everyone else. The
// middleware keeps this cookie in step with the real login on every page load. It grants
// nothing: the library's files need the login itself (src/lib/access.ts).
export const VIEW_COOKIE = "pyaar-view";

export const isOwnerView = () => document.cookie.split("; ").includes(`${VIEW_COOKIE}=owner`);
