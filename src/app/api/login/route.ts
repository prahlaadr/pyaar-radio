import { NextResponse } from "next/server";
import { OWNER_COOKIE } from "@/lib/access";

export async function POST(request: Request) {
  const { password } = await request.json().catch(() => ({}));
  const sitePassword = process.env.SITE_PASSWORD;
  const adminToken = process.env.ADMIN_TOKEN;
  const isAdminLogin = !!adminToken && password === adminToken;
  const isSite = !!sitePassword && password === sitePassword;

  if (!isSite && !isAdminLogin) {
    return adminToken
      ? NextResponse.json({ error: "Wrong password" }, { status: 401 })
      : NextResponse.json({ error: "No password is set up yet. Add ADMIN_TOKEN in Vercel, then redeploy." }, { status: 503 });
  }

  // ADMIN_TOKEN opens the library and the write routes (src/lib/access.ts); SITE_PASSWORD
  // only gets past the front door when that is set.
  const response = NextResponse.json({ ok: true });
  response.cookies.set(isAdminLogin ? OWNER_COOKIE : "pyaar-auth", password, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365, // a year: one login per browser
  });
  return response;
}

// Log out
export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete(OWNER_COOKIE);
  response.cookies.delete("pyaar-auth");
  return response;
}
