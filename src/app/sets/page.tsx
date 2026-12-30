import type { Metadata } from "next";
import Link from "next/link";
import { RECORDED_SETS } from "@/lib/sets";

const description = "Recorded mixes from Pyaar Radio.";

export const metadata: Metadata = {
  title: "Sets | Pyaar Radio",
  description,
  openGraph: { title: "Sets | Pyaar Radio", description, url: "/sets", siteName: "Pyaar Radio" },
};

export default function SetsPage() {
  return (
    <main className="min-h-dvh bg-background text-foreground">
      <div className="mx-auto max-w-2xl px-5 py-6">
        <Link href="/" className="font-display text-lg font-semibold tracking-tight">Pyaar Radio</Link>
        <h1 className="mt-10 mb-4 text-2xl font-semibold">Sets</h1>
        <ul className="border-t border-border">
          {RECORDED_SETS.map((s) => (
            <li key={s.slug} className="border-b border-border">
              <Link href={`/sets/${s.slug}`} className="flex items-center gap-4 py-3 hover:bg-surface">
                {s.cover ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.cover} alt="" width={56} height={56} className="h-14 w-14 shrink-0 bg-surface-alt object-cover" />
                ) : (
                  <span className="h-14 w-14 shrink-0 bg-surface-alt" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block text-xs text-muted">{s.code}</span>
                  <span className="block font-medium">{s.title}</span>
                </span>
                <span className="text-xs tabular-nums text-muted">{s.duration}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
