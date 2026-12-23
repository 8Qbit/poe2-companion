import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CacheEntrySummary,
  CachedFetchResult,
  CompanionConfig,
  HudFeedEntry,
  RateLimitInfo,
} from "./types.ts";

export const PUBLIC_USER_AGENT = "poe2-companion/0.6 (+https://github.com/8Qbit/poe2-companion)";
export const REQUEST_TIMEOUT_MS = 10_000;
const rateLimitCooldownUntilMs = new Map<string, number>();

export type HeaderRecord = Record<string, string | string[] | undefined>;
export type HeaderInput = Headers | HeaderRecord | null | undefined;

interface CacheEntry<T> {
  fetchedAt: number;
  data: T;
}

interface RateLimitTriplet {
  hits: number;
  periodSec: number;
  penaltySec: number;
}

function parseTriplets(headerVal: string | null): RateLimitTriplet[] {
  if (!headerVal) return [];
  const out: RateLimitTriplet[] = [];
  for (const part of headerVal.split(",")) {
    const segs = part.trim().split(":");
    if (segs.length !== 3) continue;
    const hits = Number(segs[0]);
    const periodSec = Number(segs[1]);
    const penaltySec = Number(segs[2]);
    if (Number.isFinite(hits) && Number.isFinite(periodSec) && Number.isFinite(penaltySec)) {
      out.push({ hits, periodSec, penaltySec });
    }
  }
  return out;
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

export function readJsonOrNull<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export function sanitizeFileSegment(name: string | null | undefined): string {
  const cleaned = String(name ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  return cleaned || "character";
}

export function readHudFeed(
  config: Pick<CompanionConfig, "hudFeedPath">,
): HudFeedEntry[] {
  const raw = readJsonOrNull<unknown>(config.hudFeedPath);
  return Array.isArray(raw) ? (raw as HudFeedEntry[]) : [];
}

export function recordHudFeed(
  config: Partial<Pick<CompanionConfig, "hudFeedPath">>,
  entry: Omit<HudFeedEntry, "id" | "timestamp">,
): void {
  if (!config.hudFeedPath) return;
  try {
    const existing = readHudFeed({ hudFeedPath: config.hudFeedPath });
    const next: HudFeedEntry = {
      id: crypto.randomBytes(6).toString("hex"),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    const merged = [next, ...existing].slice(0, 6);
    writeJsonAtomic(config.hudFeedPath, merged);
  } catch {
    // Non-fatal if HUD feed write fails.
  }
}

export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function parseRateLimitHeaders(headers: HeaderInput): RateLimitInfo {
  const get = (name: string): string | null => {
    if (!headers) return null;
    if (headers instanceof Headers) return headers.get(name);
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key) return null;
    const val = headers[key];
    if (val === undefined) return null;
    return Array.isArray(val) ? val.join(", ") : val;
  };
  const retryAfterRaw = get("retry-after");
  const retryAfterSec =
    retryAfterRaw !== null && /^\d+$/.test(retryAfterRaw.trim())
      ? Number(retryAfterRaw.trim())
      : null;
  return {
    accountPolicy: get("x-rate-limit-account"),
    accountState: get("x-rate-limit-account-state"),
    ipPolicy: get("x-rate-limit-ip"),
    ipState: get("x-rate-limit-ip-state"),
    retryAfterSec,
  };
}

export function clearRateLimitState(): void {
  rateLimitCooldownUntilMs.clear();
}

export function assertNotRateLimited(bucket: string): void {
  const until = rateLimitCooldownUntilMs.get(bucket) ?? 0;
  if (Date.now() < until) {
    const waitSec = Math.ceil((until - Date.now()) / 1000);
    throw new Error(`Rate-limited (${bucket}); retry after ${waitSec}s`);
  }
}

export function recordRateLimit(
  bucket: string,
  status: number,
  headers: HeaderInput,
): RateLimitInfo {
  const parsed = parseRateLimitHeaders(headers);
  let cooldownSec = 0;

  if (status === 429) {
    cooldownSec = parsed.retryAfterSec ?? 60;
  }

  // Proactive check against GGG X-Rate-Limit-* policy vs state headers.
  const pairs: Array<[string | null, string | null]> = [
    [parsed.ipPolicy, parsed.ipState],
    [parsed.accountPolicy, parsed.accountState],
  ];
  for (const [policyHeader, stateHeader] of pairs) {
    const policies = parseTriplets(policyHeader);
    const states = parseTriplets(stateHeader);
    for (let i = 0; i < Math.min(policies.length, states.length); i += 1) {
      const p = policies[i];
      const s = states[i];
      if (!p || !s) continue;
      if (s.penaltySec > 0) {
        cooldownSec = Math.max(cooldownSec, s.penaltySec);
      } else if (s.hits >= p.hits) {
        cooldownSec = Math.max(cooldownSec, 2);
      }
    }
  }

  if (cooldownSec > 0) {
    const nextUntil = Date.now() + cooldownSec * 1000;
    const prevUntil = rateLimitCooldownUntilMs.get(bucket) ?? 0;
    rateLimitCooldownUntilMs.set(bucket, Math.max(prevUntil, nextUntil));
  }
  return parsed;
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cachePath(config: Pick<CompanionConfig, "cacheDir">, key: string): string {
  const safe = key.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return path.join(config.cacheDir, `${safe}.json`);
}

export function readCacheEntry<T>(
  config: Pick<CompanionConfig, "cacheDir">,
  key: string,
  ttlMs: number,
): { data: T; fetchedAt: number; fresh: boolean; ageSec: number } | null {
  const file = cachePath(config, key);
  if (!fs.existsSync(file)) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(file, "utf8")) as CacheEntry<T>;
    const ageMs = Date.now() - entry.fetchedAt;
    return {
      data: entry.data,
      fetchedAt: entry.fetchedAt,
      fresh: ageMs < ttlMs,
      ageSec: Math.round(ageMs / 1000),
    };
  } catch {
    return null;
  }
}

export function writeCacheEntry<T>(
  config: Pick<CompanionConfig, "cacheDir">,
  key: string,
  data: T,
): void {
  writeJsonAtomic(cachePath(config, key), { fetchedAt: Date.now(), data });
}

export function listCacheEntries(
  config: Pick<CompanionConfig, "cacheDir">,
): CacheEntrySummary[] {
  if (!fs.existsSync(config.cacheDir)) return [];
  let names: string[];
  try {
    names = fs.readdirSync(config.cacheDir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const entries: CacheEntrySummary[] = [];
  for (const fileName of names) {
    const fullPath = path.join(config.cacheDir, fileName);
    try {
      const stat = fs.statSync(fullPath);
      let fetchedAt = stat.mtimeMs;
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as { fetchedAt?: unknown };
        if (typeof parsed.fetchedAt === "number" && Number.isFinite(parsed.fetchedAt)) {
          fetchedAt = parsed.fetchedAt;
        }
      } catch {
        // Fall back to file mtime if entry JSON is unreadable.
      }
      entries.push({
        key: fileName.slice(0, -".json".length),
        ageSec: Math.max(0, Math.round((Date.now() - fetchedAt) / 1000)),
        sizeBytes: stat.size,
      });
    } catch {
      // Ignore transient file errors.
    }
  }
  entries.sort((a, b) => a.ageSec - b.ageSec);
  return entries.slice(0, 30);
}

export async function fetchJsonCached<T>(
  config: Pick<CompanionConfig, "cacheDir">,
  key: string,
  url: string,
  ttlMs: number,
  {
    force = false,
    cacheOnly = false,
    headers = {},
  }: { force?: boolean; cacheOnly?: boolean; headers?: Record<string, string> } = {},
): Promise<CachedFetchResult<T>> {
  const existing = readCacheEntry<T>(config, key, ttlMs);
  if (!force && existing && existing.fresh) {
    return { ok: true, source: "cache", ageSec: existing.ageSec, data: existing.data };
  }

  if (cacheOnly) {
    if (existing) {
      return {
        ok: true,
        source: "stale_cache",
        ageSec: existing.ageSec,
        warning: "Serving stale local cache (cacheOnly=true)",
        data: existing.data,
      };
    }
    return {
      ok: false,
      source: "cache_miss",
      error: "Not cached locally yet (cacheOnly=true)",
      data: null,
    };
  }

  try {
    const bucket = new URL(url).hostname;
    assertNotRateLimited(bucket);
    const res = await fetchWithTimeout(url, {
      headers: { "User-Agent": PUBLIC_USER_AGENT, Accept: "application/json", ...headers },
    });
    const rl = recordRateLimit(bucket, res.status, res.headers);
    if (!res.ok) {
      const hint =
        res.status === 429 && rl.retryAfterSec !== null
          ? ` (retry after ${rl.retryAfterSec}s)`
          : "";
      throw new Error(`HTTP ${res.status} ${res.statusText}${hint}`);
    }
    const data = (await res.json()) as T;
    writeCacheEntry(config, key, data);
    return { ok: true, source: "live", ageSec: 0, data };
  } catch (err) {
    if (existing) {
      return {
        ok: true,
        source: "stale_cache",
        ageSec: existing.ageSec,
        warning: err instanceof Error ? err.message : String(err),
        data: existing.data,
      };
    }
    return {
      ok: false,
      source: "error",
      error: err instanceof Error ? err.message : String(err),
      data: null,
    };
  }
}
