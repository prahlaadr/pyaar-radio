import type { PlaylistIndexEntry, PlaylistData } from "./types";

let cachedIndex: PlaylistIndexEntry[] | null = null;

export async function fetchPlaylistIndex(): Promise<PlaylistIndexEntry[]> {
  if (cachedIndex) return cachedIndex;
  const res = await fetch("/playlists/_index.json");
  const data = await res.json();
  cachedIndex = data.playlists as PlaylistIndexEntry[];
  return cachedIndex;
}

export async function fetchPlaylist(playlistId: string): Promise<PlaylistData> {
  const res = await fetch(`/playlists/${playlistId}.json`);
  return res.json();
}

// Monthly playlists are named by month + year, often with a playful spelling
// ("Dec 26", "Mirch 23", "decembrrr ‘21", "Sept 22"). Returns the month it stands for.
const MONTH_MAP: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  // Creative spellings
  mirch: 3, feeb: 2, febyouary: 2, jooli: 7, joon: 6, apreel: 4, aprul: 4,
  agust: 8, ock: 10, okt: 10, simptember: 9, decembrrr: 12, novemburr: 11,
  mai: 5, juun: 6, deck: 12, murch: 3, march: 3, june: 6, july: 7, august: 8,
  april: 4, november: 11, september: 9, october: 10, february: 2, january: 1, december: 12,
};
const MONTH_RE = /^(\w+)\s*['‘’]?(\d{2})\b/i;

export function parseArchiveDate(title: string): { month: number; year: number } | null {
  const m = title.trim().match(MONTH_RE);
  if (!m) return null;
  const month = MONTH_MAP[m[1].toLowerCase()];
  if (!month) return null;
  return { month, year: parseInt(m[2], 10) + 2000 };
}
