import { cookies } from "next/headers";

// Routes that change things (like a song, apply radar picks, start a scan) can be gated
// behind an admin cookie set by /login. The gate is OFF until ADMIN_TOKEN is set
// (owner decision Dec 16, 2026: single user for now). To lock writes later, set
// ADMIN_TOKEN in Vercel and log in once per browser at /login with it.
export async function isAdmin(): Promise<boolean> {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return true;
  const c = await cookies();
  return c.get("pyaar-admin")?.value === token;
}
