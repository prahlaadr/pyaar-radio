import { cookies } from "next/headers";
import { OWNER_COOKIE, isOwner } from "./access";

// For the routes that change things (like a song, apply radar picks, start a scan). The
// middleware already turns visitors away; this second check keeps the routes safe on their own.
export async function isAdmin(): Promise<boolean> {
  return isOwner((await cookies()).get(OWNER_COOKIE)?.value);
}
