import { NextResponse } from "next/server";

export async function POST(request: Request) {
  const { password } = await request.json();
  const sitePassword = process.env.SITE_PASSWORD;
  const adminToken = process.env.ADMIN_TOKEN;
  const isSite = !!sitePassword && password === sitePassword;
  const isAdminLogin = !!adminToken && password === adminToken;

  if (!isSite && !isAdminLogin) {
    return NextResponse.json({ error: "Invalid password" }, { status: 401 });
  }

  // ADMIN_TOKEN unlocks the write routes (see src/lib/admin-auth.ts) without making
  // the whole site private; SITE_PASSWORD still gates the site when it is set.
  const response = NextResponse.json({ ok: true });
  response.cookies.set(isSite ? "pyaar-auth" : "pyaar-admin", password, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
  return response;
}
