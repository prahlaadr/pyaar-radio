import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import CopyLinkButton from "@/components/copy-link-button";
import { RECORDED_SETS, getSet, mixcloudEmbedUrl, mixcloudUrl } from "@/lib/sets";

type Props = { params: Promise<{ slug: string }> };

// Only the sets in src/lib/sets.ts exist; any other address is a 404.
export const dynamicParams = false;
export const generateStaticParams = () => RECORDED_SETS.map(({ slug }) => ({ slug }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const s = getSet((await params).slug);
  if (!s) return {};
  const title = `${s.code}: ${s.title}`;
  return {
    title: `${title} | Pyaar Radio`,
    description: s.description,
    alternates: { canonical: `/sets/${s.slug}` },
    openGraph: {
      title,
      description: s.description,
      url: `/sets/${s.slug}`,
      siteName: "Pyaar Radio",
      images: s.cover ? [{ url: s.cover, alt: `Cover of ${title}` }] : undefined,
    },
    twitter: { card: "summary" },
  };
}

export default async function SetPage({ params }: Props) {
  const s = getSet((await params).slug);
  if (!s) notFound();

  return (
    <main className="min-h-dvh bg-background text-foreground">
      <div className="mx-auto max-w-2xl px-5 py-6">
        <nav className="flex items-baseline justify-between">
          <Link href="/" className="font-display text-lg font-semibold tracking-tight">Pyaar Radio</Link>
          <Link href="/sets" className="text-sm text-muted hover:text-foreground">All sets</Link>
        </nav>

        <header className="mt-10 flex flex-col gap-5 sm:flex-row sm:items-end">
          {s.cover && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={s.cover} alt={`Cover of ${s.title}`} width={208} height={208} className="h-52 w-52 shrink-0 bg-surface-alt object-cover" />
          )}
          <div className="min-w-0">
            <p className="text-sm text-muted">{s.code}</p>
            <h1 className="mt-1 text-3xl font-semibold leading-tight text-balance">{s.title}</h1>
            <p className="mt-2 text-sm text-muted">
              {s.by}, <span className="tabular-nums">{s.duration}</span>
            </p>
          </div>
        </header>

        {/* Mixcloud's own player: it cannot be driven from the page, so play is pressed in it */}
        <iframe
          src={mixcloudEmbedUrl(s)}
          title={`Play ${s.title} on Mixcloud`}
          className="mt-6 h-[120px] w-full border-0 bg-surface"
          allow="autoplay; encrypted-media"
        />

        <div className="mt-4 flex flex-wrap items-center gap-4">
          <CopyLinkButton />
          <a href={mixcloudUrl(s)} target="_blank" rel="noopener noreferrer" className="text-sm text-muted underline underline-offset-4 hover:text-foreground">
            Open on Mixcloud
          </a>
        </div>

        <p className="mt-8 text-base text-secondary">{s.description}</p>

        {s.tracklist?.length ? (
          <section className="mt-8">
            <h2 className="text-sm font-semibold">Tracklist</h2>
            <ol className="mt-2 border-t border-border">
              {s.tracklist.map((t, i) => (
                <li key={i} className="flex gap-4 border-b border-border-subtle py-2 text-sm">
                  <span className="w-6 tabular-nums text-muted">{i + 1}</span>
                  <span>{t.title}<span className="text-muted"> by {t.artist}</span></span>
                </li>
              ))}
            </ol>
          </section>
        ) : s.featuring.length > 0 && (
          <section className="mt-8">
            <h2 className="text-sm font-semibold">Featuring</h2>
            <p className="mt-1 text-sm text-secondary">{s.featuring.join(", ")} and more</p>
          </section>
        )}

        {s.tags.length > 0 && <p className="mt-6 text-sm text-muted">{s.tags.join(", ")}</p>}
      </div>
    </main>
  );
}
