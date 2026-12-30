import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { CHANNEL_INSTEAD, OWNER_COOKIE, isOwner, isPublicPath } from "@/lib/access";
import { VIEW_COOKIE } from "@/lib/view";

// The rules are in src/lib/access.ts.
export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const owner = isOwner(request.cookies.get(OWNER_COOKIE)?.value);
  const isPage = !/^\/(api|data|playlists)\//.test(pathname) && !/\.\w+$/.test(pathname);

  // SITE_PASSWORD, when set, also hides the public part from anyone without it
  const sitePassword = process.env.SITE_PASSWORD;
  const mayVisit = !sitePassword || request.cookies.get("pyaar-auth")?.value === sitePassword;
  const isLogin = pathname === "/login" || pathname === "/api/login";

  if (!owner && !(isPublicPath(pathname) && (mayVisit || isLogin))) {
    if (!isPage) return NextResponse.json({ error: "Log in at /login" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    if (mayVisit && CHANNEL_INSTEAD[pathname]) {
      return NextResponse.redirect(new URL(`/?tab=channels#ch=${CHANNEL_INSTEAD[pathname]}`, request.url));
    }
    const login = new URL("/login", request.url);
    login.searchParams.set("next", pathname + search);
    return NextResponse.redirect(login);
  }

  // The full index names every playlist; visitors get the public ones only
  const response = !owner && pathname === "/playlists/_index.json"
    ? NextResponse.rewrite(new URL("/data/public-playlists.json", request.url))
    : NextResponse.next();

  const view = owner ? "owner" : "public";
  if (isPage && request.cookies.get(VIEW_COOKIE)?.value !== view) {
    response.cookies.set(VIEW_COOKIE, view, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  }
  return response;
}

export const config = { matcher: ["/((?!_next/).*)"] };
