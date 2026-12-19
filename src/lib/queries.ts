import type { ArtistFilters, ChapterType } from "./types";
import { NTS_GENRE_TOKENS, NTS_SUBGENRES, NTS_SUBGENRE_TOKENS } from "./nts-genre-map";

// Filter tracks by NTS genre, two levels deep (mirrors nts.live/explore/genre).
// Each selected genre is its own FACET; a song must match ALL facets (AND / set
// intersection — selecting jazz + hip-hop yields jazz-rap, songs that are both).
// A facet's tokens are OR'd within it: a top-genre uses all its tokens UNLESS one
// of its subgenres is selected, in which case only those subgenres apply
// (drill-down narrows). Subgenres whose top isn't selected are their own facet.
// Tokens match whole-word against the comma-separated Genres so "dub" never
// matches "dub techno". Returns null when nothing is selected.
export function ntsGenreClause(ntsGenres: string[], ntsSubgenres: string[] = []): string | null {
  const subs = new Set(ntsSubgenres);
  const norm = `(',' || REPLACE(LOWER(Genres), ', ', ',') || ',')`;
  const orOf = (toks: string[]) =>
    `(${toks.map((t) => `${norm} LIKE '%,${t.replace(/'/g, "''")},%'`).join(" OR ")})`;
  const facets: string[] = [];
  for (const top of ntsGenres || []) {
    const chosen = (NTS_SUBGENRES[top] || []).filter((s) => subs.has(s));
    const toks = chosen.length
      ? chosen.flatMap((s) => NTS_SUBGENRE_TOKENS[s] || [])
      : NTS_GENRE_TOKENS[top] || [];
    if (toks.length) facets.push(orOf(toks));
  }
  const topOf = (sub: string) => Object.keys(NTS_SUBGENRES).find((t) => (NTS_SUBGENRES[t] || []).includes(sub));
  for (const sub of subs) {
    const parent = topOf(sub);
    if (parent && ntsGenres.includes(parent)) continue; // folded into that top's facet
    const toks = NTS_SUBGENRE_TOKENS[sub] || [];
    if (toks.length) facets.push(orOf(toks));
  }
  if (facets.length === 0) return null;
  return `(Genres IS NOT NULL AND Genres <> '' AND ${facets.join(" AND ")})`;
}

export function buildArtistQuery(filters: ArtistFilters): string {
  const conditions: string[] = [];

  if (filters.channels.length > 0) {
    const list = filters.channels.map((c) => `'${c}'`).join(", ");
    conditions.push(`channel IN (${list})`);
  }

  if (filters.samay) {
    conditions.push(`samay LIKE '%${filters.samay}%'`);
  }

  if (filters.desi) {
    // desi is now an orthogonal boolean (desi_bool), de-conflated from pillar names.
    // Fall back to the legacy desi column when desi_bool is absent.
    conditions.push(`(COALESCE(NULLIF(desi_bool, ''), CASE WHEN desi = 'Desi' THEN 'true' ELSE 'false' END) = 'true')`);
  }

  if (filters.vibes.length > 0) {
    // Exact pipe-token match so "Soul" doesn't also match "Soulful" (or "Dub"→"Dubstep").
    // OR within the facet: selecting multiple genres/moods broadens the results.
    const vibeConds = filters.vibes.map((v) => `('|' || vibes || '|') ILIKE '%|${v}|%'`);
    conditions.push(`(${vibeConds.join(" OR ")})`);
  }

  if (filters.pillars && filters.pillars.length > 0) {
    // pillar_v2 is the __laad 6-pillar spine (pipe-separated); fall back to legacy pillar.
    const col = `COALESCE(NULLIF(pillar_v2, ''), pillar)`;
    const pillarConds = filters.pillars.map((p) => `${col} ILIKE '%${p}%'`);
    conditions.push(`(${pillarConds.join(" OR ")})`);
  }

  if (filters.bpmMin > 0 || filters.bpmMax < 300) {
    const min = filters.bpmMin > 0 ? filters.bpmMin : 0;
    const max = filters.bpmMax < 300 ? filters.bpmMax : 999;
    if (filters.halfTime) {
      // Match original range OR double OR half
      const halfMin = Math.round(min / 2);
      const halfMax = Math.round(max / 2);
      const doubleMin = min * 2;
      const doubleMax = max * 2;
      conditions.push(`((bpm_high >= ${min} AND bpm_low <= ${max}) OR (bpm_high >= ${halfMin} AND bpm_low <= ${halfMax}) OR (bpm_high >= ${doubleMin} AND bpm_low <= ${doubleMax}))`);
    } else {
      if (filters.bpmMin > 0) conditions.push(`bpm_high >= ${min}`);
      if (filters.bpmMax < 300) conditions.push(`bpm_low <= ${max}`);
    }
  }

  // Search is handled client-side by Fuse.js for fuzzy matching

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  // Order by the __laad energy spine (stillest → most kinetic), then name.
  const energyRank = `CASE COALESCE(NULLIF(pillar_v2, ''), pillar)
    WHEN 'Soullaad' THEN 1 WHEN 'Hypelaad' THEN 2 WHEN 'Perclaad' THEN 3
    WHEN 'Rowdylaad' THEN 4 WHEN 'Crowdlaad' THEN 5 WHEN 'Traplaad' THEN 6 ELSE 9 END`;
  return `SELECT * FROM artists ${where} ORDER BY ${energyRank}, artist`;
}

// One row per song. The masterlist can hold the same song on two rows: an older import
// (often the one with BPM and key) and the row the YouTube Music sync added. They share a
// Video ID (since the Dec 2026 ID fill), and the sync marks both Liked, so without this a
// list shows the song twice. Keeps the row that has a BPM. Goes after WHERE, before ORDER BY.
const ONE_PER_SONG = `QUALIFY ROW_NUMBER() OVER (
      PARTITION BY COALESCE(NULLIF("Video ID", ''), LOWER("Track Name") || ':::' || LOWER("Artist Name(s)"))
      ORDER BY (CASE WHEN COALESCE(Tempo, '') <> '' THEN 0 ELSE 1 END)
    ) = 1`;

export function buildTrackSearchQuery(search: string): string {
  const s = search.replace(/'/g, "''");
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE "Track Name" ILIKE '%${s}%'
      OR "Artist Name(s)" ILIKE '%${s}%'
    ${ONE_PER_SONG}
    ORDER BY TRY_CAST(Popularity AS INT) DESC
    LIMIT 50
  `;
}

export function buildTrackLookupQuery(trackName: string, artistName: string): string {
  const t = trackName.replace(/'/g, "''");
  const a = artistName.replace(/'/g, "''");
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE "Track Name" ILIKE '${t}'
      AND "Artist Name(s)" ILIKE '%${a}%'
    LIMIT 1
  `;
}

export function buildBatchTrackLookupQuery(pairs: { track: string; artist: string }[]): string {
  const conditions = pairs.map(({ track, artist }) => {
    const t = track.replace(/'/g, "''");
    const a = artist.replace(/'/g, "''");
    return `("Track Name" ILIKE '${t}' AND "Artist Name(s)" ILIKE '%${a}%')`;
  });
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE ${conditions.join(" OR ")}
  `;
}

export interface RadioArtist {
  artist: string;
  aliases: string[];
}

function radioArtistConditions(artists: RadioArtist[]): string {
  return artists.map((a) => {
    const allNames = [a.artist, ...a.aliases.filter((n) => !n.startsWith("~"))];
    return allNames.map((name) => {
      const escaped = name.replace(/'/g, "''").toLowerCase();
      return `_artists_lower LIKE '%;${escaped};%'`;
    }).join(" OR ");
  }).map((c) => `(${c})`).join(" OR ");
}

// Every masterlist song by a set of artists, as its own table. Matching 600+ artist names
// against 87K rows takes a second or more; doing it once per artist set (instead of on
// every radio pick) is what keeps "next" instant.
export function buildRadioPoolQuery(artists: RadioArtist[], table: string): string {
  return `CREATE OR REPLACE TABLE ${table} AS SELECT * FROM masterlist WHERE ${radioArtistConditions(artists)} ${ONE_PER_SONG}`;
}

// `poolTable`: a table made by buildRadioPoolQuery for these same artists. When given,
// the pick reads from it and skips the artist matching.
export function buildScoredRandomQuery(
  artists: RadioArtist[],
  currentBPM: number,
  compatibleKeys?: number[],
  excludeTrackKeys?: string[],
  poolTable?: string,
): string {
  const conditions = [poolTable ? "TRUE" : `(${radioArtistConditions(artists)})`];

  if (excludeTrackKeys && excludeTrackKeys.length > 0) {
    const excludeConds = excludeTrackKeys.map((k) => {
      const escaped = k.replace(/'/g, "''");
      return `'${escaped}'`;
    });
    conditions.push(`(LOWER("Track Name") || ':::' || LOWER("Artist Name(s)")) NOT IN (${excludeConds.join(",")})`);
  }

  // Score: BPM proximity (0-30 pts) + key compatibility (0-20 pts) + randomness
  const bpmScore = currentBPM > 0
    ? `GREATEST(0, 30 - ABS(COALESCE(TRY_CAST(Tempo AS FLOAT), 0) - ${currentBPM}))`
    : "0";

  const keyScore = compatibleKeys && compatibleKeys.length > 0
    ? `CASE WHEN TRY_CAST(Key AS INT) IN (${compatibleKeys.join(",")}) THEN 20 ELSE 0 END`
    : "0";

  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM ${poolTable || "masterlist"}
    WHERE ${conditions.join(" AND ")}
    ORDER BY (${bpmScore} + ${keyScore} + RANDOM() * 15) DESC
    LIMIT 1
  `;
}

export function buildFilteredTracksQuery(
  artists: RadioArtist[],
  bpmMin = 0,
  bpmMax = 300,
  halfTime = false,
  ntsGenres: string[] = [],
  ntsSubgenres: string[] = [],
): string {
  const artistConditions = artists.map((a) => {
    const allNames = [a.artist, ...a.aliases.filter((n) => !n.startsWith("~"))];
    return allNames.map((name) => {
      const escaped = name.replace(/'/g, "''").toLowerCase();
      return `_artists_lower LIKE '%;${escaped};%'`;
    }).join(" OR ");
  }).map((c) => `(${c})`).join(" OR ");

  const conditions = [`(${artistConditions})`];

  if (bpmMin > 0 || bpmMax < 300) {
    const min = bpmMin > 0 ? bpmMin : 0;
    const max = bpmMax < 300 ? bpmMax : 999;
    const tempo = "TRY_CAST(Tempo AS FLOAT)";
    if (halfTime) {
      const halfMin = Math.round(min / 2);
      const halfMax = Math.round(max / 2);
      const doubleMin = min * 2;
      const doubleMax = max * 2;
      conditions.push(`(${tempo} IS NOT NULL AND ((${tempo} >= ${min} AND ${tempo} <= ${max}) OR (${tempo} >= ${halfMin} AND ${tempo} <= ${halfMax}) OR (${tempo} >= ${doubleMin} AND ${tempo} <= ${doubleMax})))`);
    } else {
      if (bpmMin > 0) conditions.push(`${tempo} >= ${min}`);
      if (bpmMax < 300) conditions.push(`${tempo} <= ${max}`);
    }
  }

  const ntsClause = ntsGenreClause(ntsGenres, ntsSubgenres);
  if (ntsClause) conditions.push(ntsClause);

  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE ${conditions.join(" AND ")}
    ${ONE_PER_SONG}
    ORDER BY "Artist Name(s)", TRY_CAST(Tempo AS FLOAT) DESC
  `;
}

export function buildAvailableTagsQuery(): string {
  return `
    SELECT DISTINCT unnest(string_split(Tags, '|')) as tag
    FROM masterlist WHERE Tags <> '' AND Tags IS NOT NULL
    ORDER BY tag
  `;
}

export function buildTagRadioQuery(tags: string[]): string {
  const tagConds = tags.map((t) => {
    const escaped = t.replace(/'/g, "''");
    return `Tags ILIKE '%${escaped}%'`;
  });
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE ${tagConds.join(" OR ")}
    ORDER BY RANDOM()
    LIMIT 1
  `;
}

export function buildTagSectionQuery(tag: string, search: string, bpmMin: number, bpmMax: number, desi?: string): string {
  const conditions: string[] = [];
  const escapedTag = tag.replace(/'/g, "''");
  conditions.push(`Tags ILIKE '%${escapedTag}%'`);

  if (search) {
    const s = search.replace(/'/g, "''");
    conditions.push(`("Track Name" ILIKE '%${s}%' OR "Artist Name(s)" ILIKE '%${s}%' OR "Album Name" ILIKE '%${s}%')`);
  }

  if (bpmMin > 0) {
    conditions.push(`TRY_CAST(Tempo AS FLOAT) >= ${bpmMin}`);
  }
  if (bpmMax < 300) {
    conditions.push(`TRY_CAST(Tempo AS FLOAT) <= ${bpmMax}`);
  }

  if (desi) {
    conditions.push(`EXISTS (SELECT 1 FROM artists a WHERE a.desi = '${desi}' AND _artists_lower LIKE '%;' || LOWER(a.artist) || ';%')`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    ${where}
    ${ONE_PER_SONG}
    ORDER BY "Artist Name(s)", "Track Name"
  `;
}

export function buildTamilQuery(search: string, bpmMin: number, bpmMax: number): string {
  const conditions: string[] = [];

  if (search) {
    const s = search.replace(/'/g, "''");
    conditions.push(`("Track Name" ILIKE '%${s}%' OR Artist ILIKE '%${s}%' OR Album ILIKE '%${s}%')`);
  }

  if (bpmMin > 0) {
    conditions.push(`TRY_CAST(Tempo AS FLOAT) >= ${bpmMin}`);
  }
  if (bpmMax < 300) {
    conditions.push(`TRY_CAST(Tempo AS FLOAT) <= ${bpmMax}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  return `
    SELECT
      "Track Name" as trackName,
      Artist as artistNames,
      Album as albumName,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      "Video ID" as videoId
    FROM tamil
    ${where}
    ORDER BY Artist, "Track Name"
  `;
}

export function buildIlaiyaraajaQuery(search: string): string {
  const conditions: string[] = [];

  if (search) {
    const s = search.replace(/'/g, "''");
    conditions.push(`("Track Name" ILIKE '%${s}%' OR Film ILIKE '%${s}%')`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  return `
    SELECT
      "Track Name" as trackName,
      Film as artistNames,
      '' as albumName,
      NULL as tempo,
      '' as duration,
      "Video ID" as videoId
    FROM ilaiyaraaja
    ${where}
    ORDER BY "Track Name", Film
  `;
}

export function buildTracksQuery(
  artistName: string,
  aliases: string[],
  bpmMin = 0,
  bpmMax = 300,
  halfTime = false,
): string {
  const allNames = [artistName, ...aliases.filter((a) => !a.startsWith("~"))];
  // Use pre-computed _artists_lower column: ';lowercase_name;' format enables fast LIKE contains
  const artistConds = allNames.map((name) => {
    const escaped = name.replace(/'/g, "''").toLowerCase();
    return `_artists_lower LIKE '%;${escaped};%'`;
  });

  const conditions = [`(${artistConds.join(" OR ")})`];

  if (bpmMin > 0 || bpmMax < 300) {
    const min = bpmMin > 0 ? bpmMin : 0;
    const max = bpmMax < 300 ? bpmMax : 999;
    const tempo = "TRY_CAST(Tempo AS FLOAT)";
    if (halfTime) {
      const halfMin = Math.round(min / 2);
      const halfMax = Math.round(max / 2);
      const doubleMin = min * 2;
      const doubleMax = max * 2;
      conditions.push(`(${tempo} IS NOT NULL AND ((${tempo} >= ${min} AND ${tempo} <= ${max}) OR (${tempo} >= ${halfMin} AND ${tempo} <= ${halfMax}) OR (${tempo} >= ${doubleMin} AND ${tempo} <= ${doubleMax})))`);
    } else {
      if (bpmMin > 0) conditions.push(`${tempo} >= ${min}`);
      if (bpmMax < 300) conditions.push(`${tempo} <= ${max}`);
    }
  }

  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId,
      "Release Date" as releaseDate
    FROM masterlist
    WHERE ${conditions.join(" AND ")}
    ${ONE_PER_SONG}
    ORDER BY TRY_CAST(Tempo AS FLOAT) DESC
  `;
}

// Every song of several albums at once (the Albums tab's "All songs" view)
export function buildAlbumsTracksQuery(albums: { title: string; artist: string }[]): string {
  const conds = albums.map((al) => {
    const t = al.title.replace(/'/g, "''");
    const a = al.artist.replace(/'/g, "''").toLowerCase();
    return `(LOWER("Album Name") = LOWER('${t}') AND _artists_lower LIKE '%;${a};%')`;
  });
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId,
      TRY_CAST("Track No" AS INT) as trackNo
    FROM masterlist
    WHERE ${conds.join(" OR ")}
    -- one row per song: the masterlist can hold a song twice (liked + saved album)
    QUALIFY ROW_NUMBER() OVER (
      PARTITION BY LOWER("Album Name"), COALESCE(NULLIF("Video ID", ''), LOWER("Track Name"))
      ORDER BY "Liked" DESC
    ) = 1
  `;
}

export function buildAlbumTracksQuery(albumTitle: string, artistName: string): string {
  const t = albumTitle.replace(/'/g, "''");
  const a = artistName.replace(/'/g, "''").toLowerCase();
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId,
      TRY_CAST("Track No" AS INT) as trackNo
    FROM masterlist
    WHERE LOWER("Album Name") = LOWER('${t}')
      AND _artists_lower LIKE '%;${a};%'
    -- one row per song: the masterlist can hold a song twice (liked + saved album)
    QUALIFY ROW_NUMBER() OVER (
      PARTITION BY COALESCE(NULLIF("Video ID", ''), LOWER("Track Name"))
      ORDER BY "Liked" DESC
    ) = 1
    ORDER BY TRY_CAST("Track No" AS INT) NULLS LAST, "Track Name"
  `;
}


export function buildLikedTracksQuery(searchTerm = "", ntsGenres: string[] = [], ntsSubgenres: string[] = []): string {
  const conditions = [`Liked = 'Yes'`];
  if (searchTerm.trim()) {
    const s = searchTerm.replace(/'/g, "''").toLowerCase();
    conditions.push(`(LOWER("Track Name") LIKE '%${s}%' OR LOWER("Artist Name(s)") LIKE '%${s}%' OR LOWER("Album Name") LIKE '%${s}%')`);
  }
  const ntsClause = ntsGenreClause(ntsGenres, ntsSubgenres);
  if (ntsClause) conditions.push(ntsClause);
  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId,
      TRY_CAST("Liked Position" AS INT) as likedPosition,
      "First Liked At" as firstLikedAt,
      TRY_CAST(Energy AS FLOAT) as energy,
      TRY_CAST(Danceability AS FLOAT) as danceability,
      TRY_CAST(Valence AS FLOAT) as valence
    FROM masterlist
    WHERE ${conditions.join(" AND ")}
    ${ONE_PER_SONG}
    ORDER BY likedPosition NULLS LAST, "First Liked At" DESC NULLS LAST, "Artist Name(s)", "Track Name"
  `;
}

// BPM range targets for each chapter type (energy arc)
const CHAPTER_BPM_OFFSETS: Record<ChapterType, { min: number; max: number }> = {
  intro: { min: -20, max: -5 },
  buildup: { min: -5, max: 10 },
  cruise: { min: -5, max: 5 },
  peak: { min: 5, max: 20 },
  comedown: { min: -15, max: -5 },
  closer: { min: -25, max: -10 },
};

/**
 * Suggest tracks for a chapter based on the average BPM/key of the prior chapter
 * and the target chapter type's energy profile.
 * Returns 3 tracks scored by BPM fit + key compatibility + randomness.
 */
export function buildChapterSuggestionQuery(
  avgBpm: number,
  compatibleKeys: number[],
  targetChapter: ChapterType,
  excludeTrackKeys?: string[],
): string {
  const offset = CHAPTER_BPM_OFFSETS[targetChapter];
  const targetBpm = avgBpm + (offset.min + offset.max) / 2;
  const bpmRange = Math.abs(offset.max - offset.min) / 2 + 10; // allow some slack

  const conditions: string[] = [
    `TRY_CAST(Tempo AS FLOAT) IS NOT NULL`,
    `TRY_CAST(Tempo AS FLOAT) BETWEEN ${Math.max(0, targetBpm - bpmRange)} AND ${targetBpm + bpmRange}`,
  ];

  if (excludeTrackKeys && excludeTrackKeys.length > 0) {
    const excludeConds = excludeTrackKeys.map((k) => `'${k.replace(/'/g, "''")}'`);
    conditions.push(`(LOWER("Track Name") || ':::' || LOWER("Artist Name(s)")) NOT IN (${excludeConds.join(",")})`);
  }

  const bpmScore = `GREATEST(0, 30 - ABS(TRY_CAST(Tempo AS FLOAT) - ${targetBpm}))`;
  const keyScore = compatibleKeys.length > 0
    ? `CASE WHEN TRY_CAST(Key AS INT) IN (${compatibleKeys.join(",")}) THEN 20 ELSE 0 END`
    : "0";

  return `
    SELECT
      "Track Name" as trackName,
      "Artist Name(s)" as artistNames,
      "Album Name" as albumName,
      Genres as genres,
      TRY_CAST(Tempo AS FLOAT) as tempo,
      Duration as duration,
      TRY_CAST(Key AS INT) as key,
      TRY_CAST(Popularity AS INT) as popularity,
      "Video ID" as videoId,
      "Soundcloud ID" as soundcloudId,
      "Bandcamp ID" as bandcampId
    FROM masterlist
    WHERE ${conditions.join(" AND ")}
    ${ONE_PER_SONG}
    ORDER BY (${bpmScore} + ${keyScore} + RANDOM() * 10) DESC
    LIMIT 3
  `;
}
