import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { dispatchWorkflow, putFile } from "@/lib/github-dispatch";

export const runtime = "nodejs";

interface SaveItem {
  artist: string;
  title: string;
  year?: string;
  source?: string;
  browseId?: string;
}

// POST /api/radar/apply — commit the picks to triage-runs/ and dispatch
// triage-apply.yml, which saves the albums to YT Music in the cloud.
// Body: { save: SaveItem[] } (the exportPicks payload).
export async function POST(req: Request) {
  const pw = process.env.SITE_PASSWORD;
  if (pw) {
    const c = await cookies();
    if (c.get("pyaar-auth")?.value !== pw) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }
  try {
    const payload = await req.json();
    const save: SaveItem[] = Array.isArray(payload?.save) ? payload.save : [];
    const skip: SaveItem[] = Array.isArray(payload?.skip) ? payload.skip : [];
    if (!save.length && !skip.length) {
      return NextResponse.json({ error: "No albums queued to save or skip." }, { status: 400 });
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19); // YYYY-MM-DDTHH-MM-SS
    const path = `triage-runs/web-${stamp}.json`;
    const file = {
      exportedAt: new Date().toISOString(),
      source: "deployed /radar Apply",
      counts: { save: save.length, skip: skip.length },
      save,
      skip,
    };

    await putFile(path, JSON.stringify(file, null, 2), `radar: web triage picks (${save.length} save, ${skip.length} skip)`);
    await dispatchWorkflow("triage-apply.yml", {
      triage_path: path,
      mode: "apply",
      run_sync: "true",
    });

    return NextResponse.json({
      ok: true,
      path,
      count: save.length,
      message: `Applying in the cloud: ${save.length} save${save.length === 1 ? "" : "s"}, ${skip.length} skip${skip.length === 1 ? "" : "s"}. The page updates after the next deploy.`,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
