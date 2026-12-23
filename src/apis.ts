import { fetchJsonCached } from "./http-cache.ts";
import type {
  ActiveLeague,
  ActiveLeaguesResult,
  CompanionConfig,
  CurrencyLine,
  CurrencyLookupEntry,
  CurrencyLookupResult,
  LiveEconomyResult,
  MetaSnapshotResult,
  WikiLookupResult,
  WikiSearchEntry,
} from "./types.ts";

// Re-export modular HTTP/cache and GGG OAuth APIs for backward compatibility.
export {
  PUBLIC_USER_AGENT,
  assertNotRateLimited,
  clearRateLimitState,
  fetchJsonCached,
  fetchWithTimeout,
  listCacheEntries,
  parseRateLimitHeaders,
  recordRateLimit,
  type HeaderInput,
  type HeaderRecord,
} from "./http-cache.ts";
export {
  buildOAuthUserAgent,
  draftOAuthRequestEmail,
  ensureValidAccessToken,
  fetchGggCharacter,
  fetchGggCharacters,
  fetchGggProfile,
  getOAuthStatus,
  refreshOAuthToken,
  startOAuthLogin,
} from "./ggg-oauth.ts";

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
