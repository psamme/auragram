import { promises as fs } from "fs";
import path from "path";

export type Entry = {
  u: string;
  aesthetic: number;
  tuff: number;
  archetype: string;
  t: number;
};

const BOARD_KEY = "auragram:board";
const SPEND_KEY = "auragram:spend";
const DATA_DIR = path.join(process.cwd(), ".data");
const BOARD_FILE = path.join(DATA_DIR, "leaderboard.json");
const SPEND_FILE = path.join(DATA_DIR, "spend.json");

const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
const useRedis = Boolean(upstashUrl && upstashToken);

async function redis(cmd: unknown[]): Promise<unknown> {
  const res = await fetch(upstashUrl!, {
    method: "POST",
    headers: { Authorization: `Bearer ${upstashToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const data = (await res.json()) as { result: unknown };
  return data.result;
}

async function readFileJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function writeFileJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

async function load(): Promise<Entry[]> {
  if (useRedis) {
    const raw = (await redis(["GET", BOARD_KEY])) as string | null;
    return raw ? (JSON.parse(raw) as Entry[]) : [];
  }
  return readFileJson<Entry[]>(BOARD_FILE, []);
}

async function save(entries: Entry[]): Promise<void> {
  const trimmed = entries
    .sort((a, b) => b.aesthetic + b.tuff - (a.aesthetic + a.tuff) || a.t - b.t)
    .slice(0, 200);
  if (useRedis) {
    await redis(["SET", BOARD_KEY, JSON.stringify(trimmed)]);
    return;
  }
  await writeFileJson(BOARD_FILE, trimmed);
}

export async function getBoard(limit = 25): Promise<Entry[]> {
  const entries = await load();
  return entries
    .sort((a, b) => b.aesthetic + b.tuff - (a.aesthetic + a.tuff) || a.t - b.t)
    .slice(0, limit);
}

export async function submitEntry(entry: Entry): Promise<void> {
  const entries = await load();
  const i = entries.findIndex((e) => e.u.toLowerCase() === entry.u.toLowerCase());
  if (i >= 0) {
    const existing = entries[i];
    if (entry.aesthetic + entry.tuff > existing.aesthetic + existing.tuff) entries[i] = entry;
  } else {
    entries.push(entry);
  }
  await save(entries);
}

// Cumulative model spend in USD, used to enforce the app budget cap.
export async function getSpend(): Promise<number> {
  if (useRedis) {
    const raw = (await redis(["GET", SPEND_KEY])) as string | null;
    return raw ? Number(raw) || 0 : 0;
  }
  const data = await readFileJson<{ usd: number }>(SPEND_FILE, { usd: 0 });
  return data.usd || 0;
}

export async function addSpend(usd: number): Promise<void> {
  if (!Number.isFinite(usd) || usd <= 0) return;
  if (useRedis) {
    await redis(["INCRBYFLOAT", SPEND_KEY, String(usd)]);
    return;
  }
  const current = await getSpend();
  await writeFileJson(SPEND_FILE, { usd: current + usd });
}
