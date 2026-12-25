import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import type { Stats, History, Sample } from "./stats.js";

const URL = "https://kcd-mp.com/server-list";
const ADDRESS = "boehmische-chroniken.de:7777";
const DETAIL_URL = `https://kcd-mp.com/join/${ADDRESS}`;
const PERIOD = 18_000_000;
const REFRESH = 60_000;
const file = join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "BoehmischeChroniken", "streamdeck-stats.json");
type State = { record: number; samples: Sample[]; latest: { players: number; maximum: number; at: string } | null };
let state: State = { record: 0, samples: [], latest: null };
let initialized: Promise<void> | undefined;
let inflight: Promise<void> | undefined;
let lastAttempt = 0;
function textOf(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim();
}
type PlayerCount = { players: number; maximum: number };

function parseCount(value: string): PlayerCount | null {
  const match = /^(\d+)\s*\/\s*(\d+)$/.exec(value);
  if (!match) return null;
  const players = Number(match[1]), maximum = Number(match[2]);
  if (!Number.isSafeInteger(players) || !Number.isSafeInteger(maximum) || players < 0 || maximum < 1 || players > maximum) return null;
  return { players, maximum };
}

// The join page is server-specific and is not affected by list pagination.
export function parseDetail(html: string): PlayerCount | null {
  const addresses = [...html.matchAll(/<code\b[^>]*>([\s\S]*?)<\/code>/gi)]
    .map(match => textOf(match[1]));
  if (!addresses.includes(ADDRESS)) return null;
  const counts = [...html.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)]
    .filter(match => textOf(match[1]) === "Players");
  return counts.length === 1 ? parseCount(textOf(counts[0][2])) : null;
}

export function parseListing(html: string): PlayerCount | null {
  const rows = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const matching = rows.filter(row => {
    const addresses = [...row.matchAll(/<code\b[^>]*\bdata-field=["']address["'][^>]*>([\s\S]*?)<\/code>/gi)];
    return addresses.length === 1 && textOf(addresses[0][1]) === ADDRESS;
  });
  if (matching.length !== 1) return null;
  const cells = matching[0].match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
  const counts = cells.map(cell => textOf(cell)).filter(value => /^\d+\s*\/\s*\d+$/.test(value));
  return counts.length === 1 ? parseCount(counts[0]) : null;
}

async function fetchCount(url: string, parse: (html: string) => PlayerCount | null): Promise<PlayerCount | null> {
  const response = await fetch(url, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(8000) });
  return response.ok ? parse(await response.text()) : null;
}

export async function fetchPlayerCount(): Promise<PlayerCount> {
  // A missing/unavailable page is not evidence that there are zero players.
  const detail = await fetchCount(DETAIL_URL, parseDetail).catch(() => null);
  if (detail) return detail;
  const listing = await fetchCount(URL, parseListing);
  if (!listing) throw new Error("Server not found in public listing");
  return listing;
}
function trim() {
  const now = Date.now();
  state.samples = state.samples.filter(s => Number.isSafeInteger(s.players) && s.players >= 0 && Number.isFinite(Date.parse(s.timestamp)) && Date.parse(s.timestamp) >= now - PERIOD && Date.parse(s.timestamp) <= now);
}
async function initialize() {
  try {
    const raw: unknown = JSON.parse(await readFile(file, "utf8"));
    if (raw && typeof raw === "object") {
      const value = raw as Partial<State>;
      if (Number.isSafeInteger(value.record) && (value.record ?? -1) >= 0 && Array.isArray(value.samples)) {
        state = { record: value.record!, samples: value.samples, latest: value.latest ?? null };
        trim();
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Cannot load local statistics:", e);
  }
}
async function poll() {
  const listing = await fetchPlayerCount();
  const at = new Date().toISOString();
  state.latest = { ...listing, at };
  state.record = Math.max(state.record, listing.players);
  state.samples.push({ timestamp: at, players: listing.players });
  trim();
  await mkdir(dirname(file), { recursive: true });
  const temp = file + ".tmp";
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
  await rename(temp, file);
}
export async function refresh(): Promise<void> {
  initialized ??= initialize();
  await initialized;
  if (inflight) return inflight;
  if (Date.now() - lastAttempt < REFRESH) return;
  lastAttempt = Date.now();
  inflight = poll().catch(e => { console.warn("Local stats poll failed:", e); }).finally(() => { inflight = undefined; });
  return inflight;
}
export function getStats(): Stats {
  trim();
  const fresh = state.latest !== null && Date.now() - Date.parse(state.latest.at) <= REFRESH * 2;
  return {
    online: fresh ? true : null, stale: !fresh,
    players: { current: fresh ? state.latest!.players : null, maximum: state.latest?.maximum ?? null, record: state.record },
    lastUpdated: state.latest?.at ?? null, source: "public-master-list-local"
  };
}
export function getHistory(): History {
  trim();
  return { period: "5h", samples: [...state.samples] };
}
