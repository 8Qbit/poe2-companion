import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type {
  ActiveLeague,
  ActiveLeaguesResult,
  CacheEntrySummary,
  CachedFetchResult,
  CompanionConfig,
  CurrencyLine,
  CurrencyLookupEntry,
  CurrencyLookupResult,
  GggCharacterPayload,
  GggProfileResponse,
  LiveEconomyResult,
  MetaSnapshotResult,
  OAuthDraftEmail,
  OAuthLoginResult,
  OAuthStatus,
  OAuthTokenResponse,
  RateLimitInfo,
  StoredOAuthToken,
  WikiLookupResult,
  WikiSearchEntry,
} from "./types.ts";

export const PUBLIC_USER_AGENT = "poe2-companion/0.3 (+https://github.com/8Qbit/poe2-companion)";
const REQUEST_TIMEOUT_MS = 10_000;
const rateLimitCooldownUntilMs = new Map<string, number>();

export type HeaderRecord = Record<string, string | string[] | undefined>;
export type HeaderInput = Headers | HeaderRecord | null | undefined;

interface CacheEntry<T> {
  fetchedAt: number;
  data: T;
}

interface Trade2LeaguesApiResponse {
  result?: Array<{ id: string; realm?: string; text?: string }>;
}

interface PoeNinjaEconomyItem {
  id?: string;
  name?: string;
}

interface PoeNinjaEconomyLine {
  id: string;
  primaryValue?: number | null;
  volumePrimaryValue?: number | null;
  maxVolumeCurrency?: string | null;
  maxVolumeRate?: number | null;
  sparkline?: { totalChange?: number | null } | null;
}

interface PoeNinjaEconomyApiResponse {
  core?: {
    primary?: string;
    rates?: Record<string, number>;
    items?: PoeNinjaEconomyItem[];
  };
  items?: PoeNinjaEconomyItem[];
  lines?: PoeNinjaEconomyLine[];
}

interface PoeNinjaBuildIndexEntry {
  leagueName?: string;
  leagueUrl?: string;
  total?: number;
  statistics?: Array<{ class: string; percentage?: number; trend?: number }>;
}

interface PoeNinjaBuildIndexApiResponse {
  leagueBuilds?: PoeNinjaBuildIndexEntry[];
}

interface WikiQueryApiResponse {
  query?: {
    redirects?: Array<{ from?: string; to?: string }>;
    pages?: Record<
      string,
      {
        title?: string;
        extract?: string;
        revisions?: Array<{ slots?: { main?: { "*"?: string } } }>;
      }
    >;
  };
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

export function buildOAuthUserAgent(
  config?: Pick<CompanionConfig, "oauthClientId"> | null,
): string {
  const clientId = config?.oauthClientId || "poe2-companion";
  return `OAuth ${clientId}/0.3 (contact: https://github.com/8Qbit/poe2-companion)`;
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

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function cachePath(config: Pick<CompanionConfig, "cacheDir">, key: string): string {
  const safe = key.replace(/[^a-zA-Z0-9._-]+/g, "_");
  return path.join(config.cacheDir, `${safe}.json`);
}

function readCache<T>(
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

function writeCache<T>(config: Pick<CompanionConfig, "cacheDir">, key: string, data: T): void {
  ensureDir(config.cacheDir);
  const file = cachePath(config, key);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ fetchedAt: Date.now(), data }, null, 2), "utf8");
  fs.renameSync(tmp, file);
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
  const existing = readCache<T>(config, key, ttlMs);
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
    writeCache(config, key, data);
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

export async function fetchActiveLeagues(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  { force = false, cacheOnly = false }: { force?: boolean; cacheOnly?: boolean } = {},
): Promise<ActiveLeaguesResult> {
  const res = await fetchJsonCached<Trade2LeaguesApiResponse>(
    config,
    "trade2_leagues",
    "https://www.pathofexile.com/api/trade2/data/leagues",
    30 * 60 * 1000,
    { force, cacheOnly },
  );
  if (!res.ok) return res;
  const leagues: ActiveLeague[] = Array.isArray(res.data?.result)
    ? res.data.result
        .filter((l) => l.realm === "poe2")
        .map((l) => ({ id: l.id, text: l.text || l.id }))
    : [];
  const activeChallengeLeague =
    leagues.find((l) => !/^(Standard|Hardcore|HC )/i.test(l.id))?.id ??
    leagues[0]?.id ??
    config.league;
  return {
    ok: true,
    source: res.source,
    ageSec: res.ageSec,
    warning: res.warning,
    activeChallengeLeague,
    leagues,
  };
}

async function fetchRawEconomy(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  {
    league,
    force = false,
    cacheOnly = false,
  }: { league?: string; force?: boolean; cacheOnly?: boolean } = {},
): Promise<
  | {
      ok: true;
      targetLeague: string;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      data: PoeNinjaEconomyApiResponse;
      itemMeta: Map<string, PoeNinjaEconomyItem>;
    }
  | {
      ok: false;
      targetLeague: string;
      source: "error" | "cache_miss";
      error: string;
      data: null;
    }
> {
  const targetLeague = league || config.league;
  const url = `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(targetLeague)}&type=Currency`;
  const res = await fetchJsonCached<PoeNinjaEconomyApiResponse>(
    config,
    `economy_${targetLeague}`,
    url,
    5 * 60 * 1000,
    { force, cacheOnly },
  );
  if (!res.ok) {
    return {
      ok: false,
      targetLeague,
      source: res.source,
      error: res.error,
      data: null,
    };
  }
  const itemMeta = new Map<string, PoeNinjaEconomyItem>();
  for (const item of [...(res.data?.core?.items ?? []), ...(res.data?.items ?? [])]) {
    if (item && item.id) itemMeta.set(item.id, item);
  }
  return {
    ok: true,
    targetLeague,
    source: res.source,
    ageSec: res.ageSec,
    warning: res.warning,
    data: res.data,
    itemMeta,
  };
}

export async function fetchLiveEconomy(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  opts: { league?: string; force?: boolean; cacheOnly?: boolean } = {},
): Promise<LiveEconomyResult> {
  const res = await fetchRawEconomy(config, opts);
  if (!res.ok) {
    return { ok: false, source: res.source, error: res.error, data: null };
  }

  const core = res.data?.core ?? {};
  const lines = Array.isArray(res.data?.lines) ? res.data.lines : [];
  const topCurrencies: CurrencyLine[] = [...lines]
    .sort((a, b) => (b.volumePrimaryValue ?? 0) - (a.volumePrimaryValue ?? 0))
    .slice(0, 10)
    .map((line) => ({
      id: line.id,
      name: res.itemMeta.get(line.id)?.name || line.id,
      primaryValue: line.primaryValue ?? null,
      volumePrimaryValue: line.volumePrimaryValue ?? null,
      maxVolumeCurrency: line.maxVolumeCurrency ?? null,
      maxVolumeRate: line.maxVolumeRate ?? null,
      totalChange7d: line.sparkline?.totalChange ?? null,
    }));

  return {
    ok: true,
    source: res.source,
    ageSec: res.ageSec,
    warning: res.warning,
    league: res.targetLeague,
    primaryCurrency: core.primary || "divine",
    ratesPerPrimary: core.rates ?? {},
    topCurrencies,
  };
}

function roundPrice(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value === 0) return 0;
  if (Math.abs(value) >= 100) return Math.round(value * 10) / 10;
  if (Math.abs(value) >= 1) return Math.round(value * 100) / 100;
  return Number(value.toPrecision(3));
}

export async function lookupCurrencyPrice(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  query: string,
  {
    league,
    force = false,
    cacheOnly = false,
    limit = 5,
  }: { league?: string; force?: boolean; cacheOnly?: boolean; limit?: number } = {},
): Promise<CurrencyLookupResult> {
  const trimmed = query.trim();
  const fallbackLeague = league || config.league;
  if (!trimmed) {
    return {
      ok: false,
      query,
      league: fallbackLeague,
      source: "error",
      error: "Currency search query cannot be empty.",
    };
  }
  const res = await fetchRawEconomy(config, { league, force, cacheOnly });
  if (!res.ok) {
    return {
      ok: false,
      query: trimmed,
      league: res.targetLeague,
      source: res.source,
      error: res.error,
    };
  }

  const core = res.data?.core ?? {};
  const primaryCurrency = core.primary || "divine";
  const lines = Array.isArray(res.data?.lines) ? res.data.lines : [];
  const lineById = new Map<string, PoeNinjaEconomyLine>();
  for (const line of lines) {
    if (line && line.id) lineById.set(line.id, line);
  }

  const exPerDivine =
    typeof core.rates?.exalted === "number" && core.rates.exalted > 0
      ? core.rates.exalted
      : lineById.get("exalted")?.primaryValue
        ? 1 / Number(lineById.get("exalted")?.primaryValue)
        : null;
  const chaosPerDivine =
    typeof core.rates?.chaos === "number" && core.rates.chaos > 0
      ? core.rates.chaos
      : lineById.get("chaos")?.primaryValue
        ? 1 / Number(lineById.get("chaos")?.primaryValue)
        : null;

  const candidates: Array<{ id: string; name: string; line: PoeNinjaEconomyLine | null }> = [];
  const seenIds = new Set<string>();
  for (const line of lines) {
    if (!line?.id) continue;
    seenIds.add(line.id);
    candidates.push({
      id: line.id,
      name: res.itemMeta.get(line.id)?.name || line.id,
      line,
    });
  }
  if (!seenIds.has(primaryCurrency)) {
    candidates.push({
      id: primaryCurrency,
      name:
        res.itemMeta.get(primaryCurrency)?.name ||
        (primaryCurrency === "divine" ? "Divine Orb" : primaryCurrency),
      line: null,
    });
  }

  const normQuery = trimmed.toLowerCase().replace(/['’-]/g, " ").replace(/\s+/g, " ").trim();
  const tokens = normQuery.split(" ").filter(Boolean);
  const scored: Array<{ entry: CurrencyLookupEntry; score: number }> = [];

  for (const cand of candidates) {
    const idNorm = cand.id.toLowerCase().replace(/['’-]/g, " ").replace(/\s+/g, " ").trim();
    const nameNorm = cand.name.toLowerCase().replace(/['’-]/g, " ").replace(/\s+/g, " ").trim();
    const allMatch = tokens.every((tok) => idNorm.includes(tok) || nameNorm.includes(tok));
    if (!allMatch) continue;

    let score = 100;
    if (nameNorm === normQuery || idNorm === normQuery) score += 200;
    else if (nameNorm.startsWith(normQuery) || idNorm.startsWith(normQuery)) score += 80;
    else if (nameNorm.includes(normQuery) || idNorm.includes(normQuery)) score += 40;
    score -= Math.min(30, nameNorm.length);

    const divVal = cand.line ? (cand.line.primaryValue ?? null) : 1;
    const exVal = divVal !== null && exPerDivine !== null ? divVal * exPerDivine : null;
    const chaosVal = divVal !== null && chaosPerDivine !== null ? divVal * chaosPerDivine : null;

    scored.push({
      score,
      entry: {
        id: cand.id,
        name: cand.name,
        divineValue: roundPrice(divVal),
        exaltedValue: roundPrice(exVal),
        chaosValue: roundPrice(chaosVal),
        volumePrimaryValue: roundPrice(cand.line?.volumePrimaryValue ?? null),
        totalChange7d: roundPrice(cand.line?.sparkline?.totalChange ?? null),
      },
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score || (b.entry.volumePrimaryValue ?? 0) - (a.entry.volumePrimaryValue ?? 0),
  );
  const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), 15);

  return {
    ok: true,
    query: trimmed,
    league: res.targetLeague,
    source: res.source,
    ageSec: res.ageSec,
    warning: res.warning,
    primaryCurrency,
    matches: scored.slice(0, clampedLimit).map((s) => s.entry),
  };
}

export function formatCurrencyLookupMarkdown(res: CurrencyLookupResult): string {
  if (!res.ok) {
    return `### Currency Lookup Error (${res.league})\n- Query: \`${res.query}\`\n- ${res.error}`;
  }
  const lines = [
    `### Currency Price Lookup: "${res.query}" (${res.league}, \`${res.source}\`, ${res.ageSec}s old)`,
  ];
  if (res.warning) lines.push(`- Note: ${res.warning}`);
  if (res.matches.length === 0) {
    lines.push("", `No currency matched "${res.query}".`);
    return lines.join("\n");
  }
  lines.push("");
  for (const m of res.matches) {
    const prices: string[] = [];
    if (m.exaltedValue !== null) prices.push(`**${m.exaltedValue} Ex**`);
    if (m.chaosValue !== null) prices.push(`**${m.chaosValue} Chaos**`);
    if (m.divineValue !== null) prices.push(`${m.divineValue} Div`);
    const trend =
      m.totalChange7d !== null ? ` | 7d: ${m.totalChange7d >= 0 ? "+" : ""}${m.totalChange7d}%` : "";
    lines.push(`- **${m.name}** (\`${m.id}\`): ${prices.join(" / ") || "n/a"}${trend}`);
  }
  return lines.join("\n");
}

export async function fetchMetaSnapshot(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  {
    league,
    force = false,
    cacheOnly = false,
  }: { league?: string; force?: boolean; cacheOnly?: boolean } = {},
): Promise<MetaSnapshotResult> {
  const targetLeague = league || config.league;
  const res = await fetchJsonCached<PoeNinjaBuildIndexApiResponse>(
    config,
    "poeninja_build_index_state",
    "https://poe.ninja/poe2/api/data/build-index-state",
    15 * 60 * 1000,
    { force, cacheOnly },
  );
  if (!res.ok) return res;
  const list = Array.isArray(res.data?.leagueBuilds) ? res.data.leagueBuilds : [];
  const matched =
    list.find((l) => l.leagueName?.toLowerCase() === targetLeague.toLowerCase()) ??
    list[0] ??
    null;
  if (!matched) {
    return { ok: false, source: res.source, error: `No meta index entry for league ${targetLeague}` };
  }
  const topClasses = (matched.statistics ?? []).slice(0, 5).map((s) => ({
    class: s.class,
    percentage: Number((s.percentage ?? 0).toFixed(1)),
    trend: s.trend ?? 0,
  }));
  return {
    ok: true,
    source: res.source,
    ageSec: res.ageSec,
    warning: res.warning,
    leagueName: matched.leagueName ?? targetLeague,
    leagueUrl: matched.leagueUrl,
    totalIndexed: matched.total ?? 0,
    topClasses,
  };
}

function cleanWikitextValue(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1")
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/'''?/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractWikiInfoboxSummary(wikitext: string): string | null {
  if (!wikitext || !wikitext.trim()) return null;
  const fields = new Map<string, string>();
  const lineRe = /^\|\s*([a-zA-Z0-9_]+)\s*=\s*(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(wikitext)) !== null) {
    const key = m[1]?.toLowerCase();
    const val = m[2] ? cleanWikitextValue(m[2]) : "";
    if (key && val && !fields.has(key)) {
      fields.set(key, val);
    }
  }

  const parts: string[] = [];
  const classId = fields.get("class_id");
  const gemTags = fields.get("gem_tags");
  if (classId && gemTags) {
    parts.push(`${classId} (${gemTags}).`);
  } else if (classId) {
    parts.push(`${classId}.`);
  } else if (gemTags) {
    parts.push(`Tags: ${gemTags}.`);
  }

  for (const key of ["gem_description", "stat_text", "explicit_stat_text", "help_text", "flavour_text"]) {
    const val = fields.get(key);
    if (val && !parts.some((p) => p.includes(val))) {
      parts.push(val.endsWith(".") ? val : `${val}.`);
      if (parts.join(" ").length >= 180) break;
    }
  }

  const summary = parts.join(" ").replace(/\s+/g, " ").trim();
  if (!summary) return null;
  return summary.length > 320 ? `${summary.slice(0, 317).trimEnd()}...` : summary;
}

function collectWikiRedirects(
  redirects: Array<{ from?: string; to?: string }> | undefined,
  redirectMap: Map<string, string>,
): void {
  for (const r of redirects ?? []) {
    if (r.from && r.to) {
      redirectMap.set(r.from.toLowerCase(), r.to.toLowerCase());
    }
  }
}

/**
 * Search poe2wiki.net via official MediaWiki API (cached for 1 hour).
 */
export async function searchPoe2Wiki(
  config: Pick<CompanionConfig, "cacheDir">,
  query: string,
  limit = 3,
): Promise<WikiLookupResult> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ok: false, query, error: "Wiki search query cannot be empty." };
  }
  const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), 10);
  const openUrl = `https://www.poe2wiki.net/w/api.php?action=opensearch&search=${encodeURIComponent(trimmed)}&limit=${clampedLimit}&format=json`;
  const openRes = await fetchJsonCached<unknown>(
    config,
    `wiki_open_${trimmed.toLowerCase()}_${clampedLimit}`,
    openUrl,
    60 * 60 * 1000,
  );
  if (!openRes.ok) {
    return { ok: false, query: trimmed, error: openRes.error };
  }
  if (!Array.isArray(openRes.data) || openRes.data.length < 4) {
    return { ok: true, query: trimmed, source: openRes.source, results: [] };
  }
  const titles = Array.isArray(openRes.data[1]) ? (openRes.data[1] as unknown[]).map(String) : [];
  const urls = Array.isArray(openRes.data[3]) ? (openRes.data[3] as unknown[]).map(String) : [];
  if (titles.length === 0) {
    return { ok: true, query: trimmed, source: openRes.source, results: [] };
  }

  const extractsByTitle = new Map<string, string>();
  const redirectMap = new Map<string, string>();
  const queryUrl = `https://www.poe2wiki.net/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&exsentences=3&redirects=1&titles=${encodeURIComponent(titles.join("|"))}&format=json`;
  const detailRes = await fetchJsonCached<WikiQueryApiResponse>(
    config,
    `wiki_extract_${titles.join("_").toLowerCase()}`,
    queryUrl,
    60 * 60 * 1000,
  );
  if (detailRes.ok && detailRes.data.query) {
    collectWikiRedirects(detailRes.data.query.redirects, redirectMap);
    for (const page of Object.values(detailRes.data.query.pages ?? {})) {
      if (page.title && page.extract) {
        extractsByTitle.set(page.title.toLowerCase(), page.extract.trim());
      }
    }
  }

  const missingTitles = titles.filter((title) => {
    const key = title.toLowerCase();
    const resolvedKey = redirectMap.get(key) ?? key;
    return !extractsByTitle.get(resolvedKey) && !extractsByTitle.get(key);
  });

  if (missingTitles.length > 0) {
    const revUrl = `https://www.poe2wiki.net/w/api.php?action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=${encodeURIComponent(missingTitles.join("|"))}&format=json`;
    const revRes = await fetchJsonCached<WikiQueryApiResponse>(
      config,
      `wiki_rev_${missingTitles.join("_").toLowerCase()}`,
      revUrl,
      60 * 60 * 1000,
    );
    if (revRes.ok && revRes.data.query) {
      collectWikiRedirects(revRes.data.query.redirects, redirectMap);
      for (const page of Object.values(revRes.data.query.pages ?? {})) {
        const wikitext = page.revisions?.[0]?.slots?.main?.["*"];
        if (!page.title || !wikitext) continue;
        const fallback = extractWikiInfoboxSummary(wikitext);
        if (fallback) {
          extractsByTitle.set(page.title.toLowerCase(), fallback);
        }
      }
    }
  }

  const results: WikiSearchEntry[] = titles.map((title, idx) => {
    const key = title.toLowerCase();
    const resolvedKey = redirectMap.get(key) ?? key;
    return {
      title,
      url: urls[idx] ?? `https://www.poe2wiki.net/wiki/${encodeURIComponent(title.replace(/\s+/g, "_"))}`,
      summary: extractsByTitle.get(resolvedKey) ?? extractsByTitle.get(key) ?? null,
    };
  });

  return {
    ok: true,
    query: trimmed,
    source: openRes.source,
    results,
  };
}

// --- Native GGG OAuth 2.1 + PKCE (only active when user supplies their own client_id) ---

function readStoredToken(
  config: Pick<CompanionConfig, "oauthTokenPath">,
): StoredOAuthToken | null {
  if (!fs.existsSync(config.oauthTokenPath)) return null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(config.oauthTokenPath, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    return raw as StoredOAuthToken;
  } catch {
    return null;
  }
}

function saveStoredToken(
  config: Pick<CompanionConfig, "runtimeDir" | "oauthTokenPath">,
  tokenData: OAuthTokenResponse,
): StoredOAuthToken {
  ensureDir(config.runtimeDir);
  const expiresAt = tokenData.expires_in
    ? Date.now() + Number(tokenData.expires_in) * 1000
    : null;
  const payload: StoredOAuthToken = { ...tokenData, savedAt: Date.now(), expiresAt };
  const tmp = `${config.oauthTokenPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, config.oauthTokenPath);
  return payload;
}

export function getOAuthStatus(
  config: Partial<
    Pick<
      CompanionConfig,
      "oauthClientId" | "oauthClientSecret" | "oauthRedirectUri" | "oauthTokenPath"
    >
  >,
): OAuthStatus {
  const configured = Boolean(config.oauthClientId);
  const token = config.oauthTokenPath
    ? readStoredToken({ oauthTokenPath: config.oauthTokenPath })
    : null;
  const hasToken = Boolean(token?.access_token);
  const hasRefreshToken = Boolean(token?.refresh_token);
  const expired = Boolean(token?.expiresAt && Date.now() > token.expiresAt - 60_000);
  return {
    configured,
    clientType: config.oauthClientSecret
      ? "confidential"
      : configured
        ? "public_pkce"
        : "unconfigured",
    redirectUri: config.oauthRedirectUri ?? "http://127.0.0.1:8789/callback",
    hasToken,
    hasRefreshToken,
    tokenValid: hasToken && !expired,
    canRefresh: configured && hasRefreshToken,
    expiresAtIso: token?.expiresAt ? new Date(token.expiresAt).toISOString() : null,
    scope: token?.scope ?? null,
  };
}

export function draftOAuthRequestEmail({
  appName = "PoE2 AI Companion",
  contactEmail = "<your-email>",
  redirectUri = "http://127.0.0.1:8789/callback",
}: {
  appName?: string;
  contactEmail?: string;
  redirectUri?: string;
} = {}): OAuthDraftEmail {
  return {
    to: "oauth@grindinggear.com",
    subject: `OAuth 2.1 Public Client Registration Request — ${appName}`,
    body: [
      "Hello GGG Developer Support,",
      "",
      "I would like to request OAuth 2.1 access and register a Public Client application for a free, open-source, non-commercial Path of Exile 2 community companion tool.",
      "",
      `- Application name: ${appName}`,
      "- Homepage / Repository: https://github.com/8Qbit/poe2-companion",
      "- Client type: Public Client (native local desktop/WSL tool using PKCE S256)",
      "- Grant types: authorization_code, refresh_token",
      `- Redirect URI: ${redirectUri}`,
      "- Scopes required: account:profile, account:characters (read-only)",
      `- Contact email: ${contactEmail}`,
      "- Usage: Standalone, strictly read-only character/build inspection (equipped gear, inventory, skills, passives), local Client.txt session analytics, read-only loot filter checks, Ctrl+C item comparisons, and official Path of Exile 2 Trade2 upgrade searches running locally on each user's own computer via a cache-first MCP server (poe2://). Free, non-commercial, zero external tool dependencies, no central token storage, no gameplay automation, no memory reading, and respects all X-Rate-Limit-* headers.",
      "",
      "Thank you very much for your time!",
    ].join("\n"),
  };
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export async function startOAuthLogin(
  config: CompanionConfig,
  { timeoutMs = 180_000 }: { timeoutMs?: number } = {},
): Promise<OAuthLoginResult> {
  if (!config.oauthClientId) {
    throw new Error(
      "POE2_OAUTH_CLIENT_ID is not configured in .env. Register your own client with oauth@grindinggear.com first (run `tools/poe2-state auth draft-request`).",
    );
  }

  const oauthBase = stripTrailingSlash(config.gggOAuthBaseUrl);
  const redirect = new URL(config.oauthRedirectUri);
  const host = redirect.hostname;
  const port = Number(redirect.port || 80);
  const callbackPath = redirect.pathname || "/callback";

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const state = base64Url(crypto.randomBytes(16));

  const authorizeUrl = new URL(`${oauthBase}/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", config.oauthClientId);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", "account:profile account:characters");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("redirect_uri", config.oauthRedirectUri);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", `http://${host}:${port}`);
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const error = reqUrl.searchParams.get("error");
      const gotState = reqUrl.searchParams.get("state");
      const gotCode = reqUrl.searchParams.get("code");
      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end(`OAuth error: ${error}`);
        clearTimeout(timer);
        server.close();
        reject(new Error(`OAuth authorization failed: ${error}`));
        return;
      }
      if (!gotCode || gotState !== state) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid OAuth state or missing code.");
        clearTimeout(timer);
        server.close();
        reject(new Error("Invalid OAuth state or missing authorization code."));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        "Authorization received. You can close this browser tab and return to poe2-companion.",
      );
      clearTimeout(timer);
      server.close();
      resolve(gotCode);
    });

    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for GGG OAuth browser callback."));
    }, timeoutMs);

    server.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    server.listen(port, host, () => {
      console.error(`Open this URL in your browser to authorize:\n${authorizeUrl.toString()}`);
    });
  });

  const body = new URLSearchParams({
    client_id: config.oauthClientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: config.oauthRedirectUri,
    code_verifier: codeVerifier,
  });
  if (config.oauthClientSecret) {
    body.set("client_secret", config.oauthClientSecret);
  }

  const tokenUrl = `${oauthBase}/oauth/token`;
  const bucket = new URL(tokenUrl).hostname;
  const tokenRes = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: {
      "User-Agent": buildOAuthUserAgent(config),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  recordRateLimit(bucket, tokenRes.status, tokenRes.headers);
  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GGG OAuth token exchange failed (${tokenRes.status}): ${errText.slice(0, 300)}`);
  }
  const tokenData = (await tokenRes.json()) as OAuthTokenResponse;
  saveStoredToken(config, tokenData);
  return { ok: true, authorizeUrl: authorizeUrl.toString(), status: getOAuthStatus(config) };
}

export async function refreshOAuthToken(config: CompanionConfig): Promise<StoredOAuthToken> {
  const token = readStoredToken(config);
  if (!config.oauthClientId || !token?.refresh_token) {
    throw new Error("Cannot refresh GGG OAuth token: missing client_id or refresh_token.");
  }
  const tokenUrl = `${stripTrailingSlash(config.gggOAuthBaseUrl)}/oauth/token`;
  const bucket = new URL(tokenUrl).hostname;
  assertNotRateLimited(bucket);
  const body = new URLSearchParams({
    client_id: config.oauthClientId,
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
  });
  if (config.oauthClientSecret) {
    body.set("client_secret", config.oauthClientSecret);
  }
  const tokenRes = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: {
      "User-Agent": buildOAuthUserAgent(config),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  recordRateLimit(bucket, tokenRes.status, tokenRes.headers);
  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GGG OAuth token refresh failed (${tokenRes.status}): ${errText.slice(0, 300)}`);
  }
  const next = (await tokenRes.json()) as OAuthTokenResponse;
  if (!next.refresh_token) {
    next.refresh_token = token.refresh_token;
  }
  return saveStoredToken(config, next);
}

export async function ensureValidAccessToken(config: CompanionConfig): Promise<string> {
  const token = readStoredToken(config);
  if (!token?.access_token) {
    throw new Error("No GGG OAuth access token stored. Run `tools/poe2-state auth login` first.");
  }
  const expired = Boolean(token.expiresAt && Date.now() > token.expiresAt - 60_000);
  if (!expired) {
    return token.access_token;
  }
  if (!config.oauthClientId || !token.refresh_token) {
    throw new Error(
      "GGG OAuth access token expired and cannot be refreshed. Run `tools/poe2-state auth login`.",
    );
  }
  const refreshed = await refreshOAuthToken(config);
  return refreshed.access_token;
}

async function gggAuthenticatedGet<T>(config: CompanionConfig, apiPath: string): Promise<T> {
  const url = `${stripTrailingSlash(config.gggApiBaseUrl)}${apiPath}`;
  const bucket = new URL(url).hostname;
  assertNotRateLimited(bucket);
  const accessToken = await ensureValidAccessToken(config);
  const res = await fetchWithTimeout(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": buildOAuthUserAgent(config),
      Accept: "application/json",
    },
  });
  const rl = recordRateLimit(bucket, res.status, res.headers);
  if (!res.ok) {
    const text = await res.text();
    const hint =
      res.status === 429 && rl.retryAfterSec !== null ? ` (retry after ${rl.retryAfterSec}s)` : "";
    throw new Error(`GGG API ${apiPath} failed (${res.status}${hint}): ${text.slice(0, 240)}`);
  }
  return (await res.json()) as T;
}

export async function fetchGggProfile(config: CompanionConfig): Promise<GggProfileResponse> {
  return gggAuthenticatedGet<GggProfileResponse>(config, "/profile");
}

export async function fetchGggCharacter(
  config: CompanionConfig,
  charName: string,
): Promise<GggCharacterPayload> {
  return gggAuthenticatedGet<GggCharacterPayload>(
    config,
    `/character/poe2/${encodeURIComponent(charName)}`,
  );
}
