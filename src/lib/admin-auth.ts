import { cookies } from "next/headers";

// Routes that change things (like a song, apply radar picks, start a scan) need the
// admin cookie, set by /login. The site itself can stay public: only writes are gated.
// The secret is ADMIN_TOKEN (or SITE_PASSWORD if that is what is set). In production
// with neither set the routes refuse everything; local dev stays open.
export async function isAdmin(): Promise<boolean> {
  const token = process.env.ADMIN_TOKEN || process.env.SITE_PASSWORD;
  if (!token) return process.env.NODE_ENV !== "production";
  const c = await cookies();
  return c.get("pyaar-admin")?.value === token || c.get("pyaar-auth")?.value === token;
}
