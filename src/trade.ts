import { gzipSync } from "node:zlib";
import {
  PUBLIC_USER_AGENT,
  assertNotRateLimited,
  fetchJsonCached,
  fetchWithTimeout,
  recordRateLimit,
} from "./http-cache.ts";
import { FRAME_TO_RARITY } from "./character.ts";
import type {
  CompanionConfig,
  HudItemTooltip,
  TradeItemMetrics,
  TradeListingItem,
  TradeListingStatus,
  TradeResolvedStat,
  TradeSearchParams,
  TradeSearchResult,
  TradeSortField,
  TradeStatEntry,
} from "./types.ts";

export const VALID_TRADE_STATUSES: ReadonlySet<TradeListingStatus> = new Set([
  "securable",
  "available",
  "online",
]);

export const VALID_TRADE_SORTS: ReadonlySet<TradeSortField> = new Set([
  "price",
  "dps",
  "pdps",
  "edps",
  "ar",
  "ev",
  "es",
]);

const CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  weapon: "weapon",
  weapons: "weapon",
  armour: "armour",
  armor: "armour",
  accessory: "accessory",
  boots: "armour.boots",
  boot: "armour.boots",
  helmet: "armour.helmet",
  helm: "armour.helmet",
  chest: "armour.chest",
  body: "armour.chest",
  "body armour": "armour.chest",
  "body armor": "armour.chest",
  bodyarmour: "armour.chest",
  gloves: "armour.gloves",
  glove: "armour.gloves",
  ring: "accessory.ring",
  rings: "accessory.ring",
  amulet: "accessory.amulet",
  belt: "accessory.belt",
  shield: "armour.shield",
  focus: "armour.focus",
  quiver: "armour.quiver",
  buckler: "armour.buckler",
  staff: "weapon.staff",
  warstaff: "weapon.warstaff",
  quarterstaff: "weapon.warstaff",
  wand: "weapon.wand",
  sceptre: "weapon.sceptre",
  scepter: "weapon.sceptre",
  bow: "weapon.bow",
  crossbow: "weapon.crossbow",
  spear: "weapon.spear",
  mace: "weapon.onemace",
  onemace: "weapon.onemace",
  twomace: "weapon.twomace",
  sword: "weapon.onesword",
  onesword: "weapon.onesword",
  twosword: "weapon.twosword",
  axe: "weapon.oneaxe",
  oneaxe: "weapon.oneaxe",
  twoaxe: "weapon.twoaxe",
  claw: "weapon.claw",
  dagger: "weapon.dagger",
  flail: "weapon.flail",
  talisman: "weapon.talisman",
};

/**
 * Pseudo stat IDs listed in PoE 2 /api/trade2/data/stats that currently match 0 items
 * on live Trade2 searches (explicit equivalents should be chosen instead unless requested by exact ID).
 */
const BROKEN_PSEUDO_STATS: ReadonlySet<string> = new Set([
  "pseudo.pseudo_increased_movement_speed",
]);

interface Trade2StatsApiResponse {
  result?: Array<{
    id?: string;
    label?: string;
    entries?: Array<{ id?: string; text?: string; type?: string }>;
  }>;
}

interface Trade2SearchApiResponse {
  id?: string;
  total?: number;
  result?: string[];
  error?: { message?: string };
}

type RawTradeMod = string | { description?: string; text?: string };

interface Trade2FetchListingRaw {
  id?: string;
  listing?: {
    indexed?: string;
    fee?: number;
    price?: { amount?: number; currency?: string; type?: string };
    account?: { name?: string };
  };
  item?: {
    name?: string;
    baseType?: string;
    typeLine?: string;
    frameType?: number;
    rarity?: string;
    ilvl?: number;
    sockets?: unknown[];
    properties?: Array<{ name?: string; values?: Array<Array<string | number>> }>;
    requirements?: Array<{ name?: string; values?: Array<Array<string | number>> }>;
    extended?: {
      dps?: number;
      pdps?: number;
      edps?: number;
      ar?: number;
      ev?: number;
      es?: number;
    };
    implicitMods?: RawTradeMod[];
    explicitMods?: RawTradeMod[];
    craftedMods?: RawTradeMod[];
    enchantMods?: RawTradeMod[];
    runeMods?: RawTradeMod[];
    fracturedMods?: RawTradeMod[];
    desecratedMods?: RawTradeMod[];
    corrupted?: boolean;
  };
}

export function normalizeTradeMods(rawMods: RawTradeMod[] | undefined): string[] {
  if (!Array.isArray(rawMods)) return [];
  const out: string[] = [];
  for (const mod of rawMods) {
    const raw =
      typeof mod === "string"
        ? mod
        : typeof mod?.description === "string"
          ? mod.description
          : typeof mod?.text === "string"
            ? mod.text
            : "";
    if (!raw) continue;
    // Strip PoE 2 bracket markup like "[Resistances|Fire Resistance]" -> "Fire Resistance" or "[Evasion]" -> "Evasion".
    const cleaned = raw
      .replace(/\[(?:[^\]|]+\|)?([^\]]+)\]/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

interface Trade2FetchApiResponse {
  result?: Trade2FetchListingRaw[];
}

export function resolveCategory(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.includes(".")) return trimmed;
  return CATEGORY_ALIASES[trimmed] ?? null;
}

export async function fetchTradeStats(
  config: Pick<CompanionConfig, "cacheDir">,
  { force = false }: { force?: boolean } = {},
): Promise<TradeStatEntry[]> {
  const res = await fetchJsonCached<Trade2StatsApiResponse>(
    config,
    "trade2_stats",
    "https://www.pathofexile.com/api/trade2/data/stats",
    24 * 60 * 60 * 1000,
    { force },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Trade2 stat definitions: ${res.error}`);
  }
  const entries: TradeStatEntry[] = [];
  for (const group of res.data.result ?? []) {
    for (const entry of group.entries ?? []) {
      if (entry.id && entry.text) {
        entries.push({
          id: entry.id,
          text: entry.text,
          type: entry.type || group.id || "explicit",
        });
      }
    }
  }
  return entries;
}

/**
 * Pure scorer ranking Trade2 stat entries for a human query like "fire resistance" or "movement speed".
 */
export function matchTradeStats(
  entries: TradeStatEntry[],
  query: string,
  limit = 10,
): TradeStatEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const scored: Array<{ entry: TradeStatEntry; score: number }> = [];

  for (const entry of entries) {
    const textLower = entry.text.toLowerCase();
    const idLower = entry.id.toLowerCase();
    if (idLower === normalized) {
      scored.push({ entry, score: 1000 });
      continue;
    }
    const cleanText = textLower.replace(/^[+#%]+/, "").replace(/\s+/g, " ").trim();
    const matchesAllTokens = tokens.every(
      (tok) => textLower.includes(tok) || idLower.includes(tok),
    );
    if (!matchesAllTokens) continue;

    let score = 100;
    if (textLower.includes(normalized)) score += 60;
    if (cleanText.endsWith(normalized)) score += 50;
    if (
      cleanText.startsWith(`to ${normalized}`) ||
      cleanText.startsWith(`total to ${normalized}`) ||
      cleanText === normalized
    ) {
      score += 80;
    }
    if (entry.type === "pseudo") {
      score += BROKEN_PSEUDO_STATS.has(idLower) ? -60 : 45;
    } else if (entry.type === "explicit") {
      score += 20;
    }
    // Penalize indirect or negative stats like "Penetrates", "Presence", "less", "Monster", "Maximum ... Resistance" unless asked.
    if (/penetrat|presence|enemies|reduced|\bless\b|monster|against|nearby|allies|minions/.test(textLower)) {
      if (!tokens.some((t) => textLower.includes(t) && /penetrat|presence|enemies|reduced|less|monster|minion|allies/.test(t))) {
        score -= 40;
      }
    }
    if (textLower.includes("maximum") && !normalized.includes("maximum")) {
      score -= 15;
    }
    // Shorter canonical text wins ties.
    score -= Math.min(25, Math.floor(textLower.length / 4));
    scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.text.length - b.entry.text.length);
  return scored.slice(0, Math.max(1, limit)).map((s) => s.entry);
}

export async function searchTradeStats(
  config: Pick<CompanionConfig, "cacheDir">,
  query: string,
  limit = 10,
): Promise<TradeStatEntry[]> {
  const entries = await fetchTradeStats(config);
  return matchTradeStats(entries, query, limit);
}

/**
 * Pure request builder for POST /api/trade2/search/poe2/<league>.
 */
export function buildTradeSearchPayload(
  params: TradeSearchParams,
  resolvedCategory: string | null,
  resolvedStats: TradeResolvedStat[],
): Record<string, unknown> {
  const filters: Record<string, unknown> = {};

  const typeFilters: Record<string, unknown> = {};
  if (resolvedCategory) {
    typeFilters.category = { option: resolvedCategory };
  }
  if (params.rarity) {
    typeFilters.rarity = { option: params.rarity.trim().toLowerCase() };
  }
  if (Object.keys(typeFilters).length > 0) {
    filters.type_filters = { filters: typeFilters };
  }

  const reqFilters: Record<string, unknown> = {};
  if (typeof params.maxLevel === "number" && Number.isFinite(params.maxLevel)) {
    reqFilters.lvl = { max: params.maxLevel };
  }
  if (typeof params.maxStr === "number" && Number.isFinite(params.maxStr)) {
    reqFilters.str = { max: params.maxStr };
  }
  if (typeof params.maxDex === "number" && Number.isFinite(params.maxDex)) {
    reqFilters.dex = { max: params.maxDex };
  }
  if (typeof params.maxInt === "number" && Number.isFinite(params.maxInt)) {
    reqFilters.int = { max: params.maxInt };
  }
  if (Object.keys(reqFilters).length > 0) {
    filters.req_filters = { filters: reqFilters };
  }

  const eqFilters: Record<string, unknown> = {};
  if (typeof params.minDps === "number" && Number.isFinite(params.minDps)) {
    eqFilters.dps = { min: params.minDps };
  }
  if (typeof params.minPdps === "number" && Number.isFinite(params.minPdps)) {
    eqFilters.pdps = { min: params.minPdps };
  }
  if (typeof params.minEdps === "number" && Number.isFinite(params.minEdps)) {
    eqFilters.edps = { min: params.minEdps };
  }
  if (typeof params.minArmour === "number" && Number.isFinite(params.minArmour)) {
    eqFilters.ar = { min: params.minArmour };
  }
  if (typeof params.minEvasion === "number" && Number.isFinite(params.minEvasion)) {
    eqFilters.ev = { min: params.minEvasion };
  }
  if (typeof params.minEs === "number" && Number.isFinite(params.minEs)) {
    eqFilters.es = { min: params.minEs };
  }
  if (typeof params.minSpirit === "number" && Number.isFinite(params.minSpirit)) {
    eqFilters.spirit = { min: params.minSpirit };
  }
  if (typeof params.minBlock === "number" && Number.isFinite(params.minBlock)) {
    eqFilters.block = { min: params.minBlock };
  }
  if (Object.keys(eqFilters).length > 0) {
    filters.equipment_filters = { filters: eqFilters };
  }

  if (typeof params.maxPrice === "number" && Number.isFinite(params.maxPrice)) {
    const rawCurrency = params.priceCurrency?.trim().toLowerCase() ?? "";
    const priceFilter: Record<string, unknown> = { max: params.maxPrice };
    if (rawCurrency && rawCurrency !== "any" && rawCurrency !== "relative") {
      priceFilter.option = rawCurrency;
    }
    filters.trade_filters = {
      filters: {
        price: priceFilter,
      },
    };
  }

  const statFilters = resolvedStats.map((s) => {
    const value: Record<string, number> = {};
    if (typeof s.min === "number" && Number.isFinite(s.min)) value.min = s.min;
    if (typeof s.max === "number" && Number.isFinite(s.max)) value.max = s.max;
    return Object.keys(value).length > 0
      ? { id: s.id, value, disabled: false }
      : { id: s.id, disabled: false };
  });

  const query: Record<string, unknown> = {
    status: { option: params.status ?? "securable" },
  };
  if (params.name?.trim()) query.name = params.name.trim();
  if (params.type?.trim()) query.type = params.type.trim();
  if (statFilters.length > 0) {
    query.stats = [{ type: "and", filters: statFilters }];
  }
  if (Object.keys(filters).length > 0) {
    query.filters = filters;
  }

  const sortField = params.sort ?? "price";
  const sort: Record<string, "asc" | "desc"> =
    sortField === "price" ? { price: "asc" } : { [sortField]: "desc" };

  return {
    query,
    sort,
  };
}

function stripMarkup(raw: string): string {
  return raw
    .replace(/\[(?:[^\]|]+\|)?([^\]]+)\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPropMetric(
  props: Array<{ name?: string; values?: Array<Array<string | number>> }> | undefined,
  nameRegex: RegExp,
): number | undefined {
  if (!Array.isArray(props)) return undefined;
  const prop = props.find((p) => nameRegex.test(stripMarkup(String(p?.name ?? ""))));
  const raw = prop?.values?.[0]?.[0];
  if (raw === undefined || raw === null) return undefined;
  const match = /-?\d+(?:\.\d+)?/.exec(String(raw));
  if (!match || match[0] === undefined) return undefined;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : undefined;
}

function extractItemMetrics(item: Trade2FetchListingRaw["item"]): TradeItemMetrics | undefined {
  if (!item) return undefined;
  const ext = item.extended;
  const props = item.properties;
  const metrics: TradeItemMetrics = {};

  if (typeof ext?.dps === "number" && Number.isFinite(ext.dps)) metrics.dps = Math.round(ext.dps * 10) / 10;
  if (typeof ext?.pdps === "number" && Number.isFinite(ext.pdps)) metrics.pdps = Math.round(ext.pdps * 10) / 10;
  if (typeof ext?.edps === "number" && Number.isFinite(ext.edps)) metrics.edps = Math.round(ext.edps * 10) / 10;

  const aps = extractPropMetric(props, /^attacks per second$/i);
  if (aps !== undefined) metrics.aps = aps;
  const crit = extractPropMetric(props, /^critical (?:hit |strike )?chance$/i);
  if (crit !== undefined) metrics.crit = crit;

  const armour =
    typeof ext?.ar === "number" && Number.isFinite(ext.ar)
      ? Math.round(ext.ar)
      : extractPropMetric(props, /^armour$/i);
  if (armour !== undefined) metrics.armour = armour;

  const evasion =
    typeof ext?.ev === "number" && Number.isFinite(ext.ev)
      ? Math.round(ext.ev)
      : extractPropMetric(props, /^evasion rating$/i);
  if (evasion !== undefined) metrics.evasion = evasion;

  const es =
    typeof ext?.es === "number" && Number.isFinite(ext.es)
      ? Math.round(ext.es)
      : extractPropMetric(props, /^energy shield$/i);
  if (es !== undefined) metrics.es = es;

  const block = extractPropMetric(props, /^block chance$/i);
  if (block !== undefined) metrics.block = block;

  const spirit = extractPropMetric(props, /^spirit$/i);
  if (spirit !== undefined) metrics.spirit = spirit;

  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

function extractReqValue(
  item: Trade2FetchListingRaw["item"],
  nameRegex: RegExp,
): number | null {
  const reqs = item?.requirements;
  if (!Array.isArray(reqs)) return null;
  const req = reqs.find((r) => nameRegex.test(stripMarkup(String(r?.name ?? ""))));
  const raw = req?.values?.[0]?.[0];
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Build a stateless Trade2 single-item URL (`gzip + base64url` query ID) pointing straight
 * to the exact seller listing so GGG's official "Travel to Hideout" button is 1 click away.
 */
export function buildSingleItemTradeUrl(
  league: string,
  item: Pick<TradeListingItem, "name" | "baseType" | "rarity" | "ilvl" | "price" | "goldFee" | "seller">,
): string | undefined {
  const baseType = item.baseType?.trim();
  const seller = item.seller?.trim();
  if (!baseType || !seller) return undefined;

  const filters: Record<string, unknown> = {};
  if (typeof item.ilvl === "number" && Number.isFinite(item.ilvl)) {
    filters.type_filters = { filters: { ilvl: { min: item.ilvl, max: item.ilvl } } };
  }
  const tradeFilters: Record<string, unknown> = {
    account: { input: seller },
  };
  if (item.price && typeof item.price.amount === "number" && item.price.currency) {
    tradeFilters.price = {
      option: item.price.currency,
      min: item.price.amount,
      max: item.price.amount,
    };
  }
  filters.trade_filters = { filters: tradeFilters };

  const query: Record<string, unknown> = {
    status: { option: item.goldFee !== null ? "securable" : "available" },
    type: baseType,
    stats: [{ type: "and", filters: [] }],
    filters,
  };
  // Never pass `name` for Rare/Magic/Normal items — Trade2 rejects random generated names.
  if (item.rarity.toUpperCase() === "UNIQUE" && item.name?.trim()) {
    query.name = item.name.trim();
  }

  const encoded = gzipSync(Buffer.from(JSON.stringify(query), "utf8")).toString("base64url");
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league.trim())}/${encoded}`;
}

export function tradeListingToHudTooltip(
  item: TradeListingItem,
  deltas?: string[],
): HudItemTooltip {
  const priceStr = item.price ? `${item.price.amount} ${item.price.currency}` : null;
  return {
    name: item.name,
    baseType: item.baseType,
    rarity: item.rarity,
    ilvl: item.ilvl,
    quality: item.quality ?? null,
    sockets: item.sockets ?? null,
    requirements: {
      level: item.levelReq,
      str: item.strReq ?? null,
      dex: item.dexReq ?? null,
      int: item.intReq ?? null,
    },
    metrics: item.metrics,
    enchants: item.enchants,
    runes: item.runes,
    implicits: item.implicits,
    fractured: item.fractured ?? [],
    desecrated: item.desecrated ?? [],
    explicits: item.explicits,
    corrupted: item.corrupted,
    price: priceStr,
    goldFee: item.goldFee,
    seller: item.seller,
    indexed: item.indexed,
    deltas: deltas && deltas.length > 0 ? deltas : undefined,
  };
}

export async function searchTradeItems(
  config: Pick<CompanionConfig, "cacheDir" | "league">,
  params: TradeSearchParams = {},
): Promise<TradeSearchResult> {
  const league = (params.league || config.league).trim();
  const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? 5)), 10);
  const resolvedCategory = resolveCategory(params.category);
  if (params.category && !resolvedCategory) {
    return {
      ok: false,
      league,
      error: `Unknown Trade2 item category "${params.category}". Try e.g. boots, helmet, chest, gloves, ring, amulet, belt, staff, wand, shield, or a dotted id like armour.boots.`,
    };
  }

  const resolvedStats: TradeResolvedStat[] = [];
  const requestedStats = params.stats ?? [];
  if (requestedStats.length > 0) {
    let allStats: TradeStatEntry[];
    try {
      allStats = await fetchTradeStats(config);
    } catch (err) {
      return {
        ok: false,
        league,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    for (const s of requestedStats) {
      if (s.id) {
        const exact = allStats.find((e) => e.id === s.id);
        resolvedStats.push({
          input: s.id,
          id: s.id,
          text: exact?.text ?? s.id,
          min: s.min,
          max: s.max,
        });
      } else if (s.text) {
        const top = matchTradeStats(allStats, s.text, 1)[0];
        if (!top) {
          return {
            ok: false,
            league,
            error: `Could not resolve Trade2 stat matching "${s.text}". Use search_trade_stats to inspect exact stat names.`,
          };
        }
        resolvedStats.push({
          input: s.text,
          id: top.id,
          text: top.text,
          min: s.min,
          max: s.max,
        });
      }
    }
  }

  const payload = buildTradeSearchPayload(params, resolvedCategory, resolvedStats);
  const searchUrl = `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(league)}`;
  const bucket = "www.pathofexile.com";

  try {
    assertNotRateLimited(bucket);
    const searchRes = await fetchWithTimeout(searchUrl, {
      method: "POST",
      headers: {
        "User-Agent": PUBLIC_USER_AGENT,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const rl = recordRateLimit(bucket, searchRes.status, searchRes.headers);
    if (!searchRes.ok) {
      const errText = await searchRes.text();
      const hint =
        searchRes.status === 429 && rl.retryAfterSec !== null
          ? ` (retry after ${rl.retryAfterSec}s)`
          : "";
      return {
        ok: false,
        league,
        error: `Trade2 search failed (${searchRes.status}${hint}): ${errText.slice(0, 240)}`,
      };
    }

    const searchJson = (await searchRes.json()) as Trade2SearchApiResponse;
    if (!searchJson.id) {
      return {
        ok: false,
        league,
        error: searchJson.error?.message || "Trade2 search returned no query ID.",
      };
    }
    const queryId = searchJson.id;
    const total = Number(searchJson.total ?? 0);
    const ids = (searchJson.result ?? []).slice(0, limit);
    const tradeUrl = `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`;

    if (ids.length === 0) {
      return {
        ok: true,
        league,
        queryId,
        tradeUrl,
        total,
        resolvedCategory,
        resolvedStats,
        listings: [],
      };
    }

    assertNotRateLimited(bucket);
    const fetchUrl = `https://www.pathofexile.com/api/trade2/fetch/${ids.join(",")}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    const fetchRes = await fetchWithTimeout(fetchUrl, {
      headers: {
        "User-Agent": PUBLIC_USER_AGENT,
        Accept: "application/json",
      },
    });
    const fetchRl = recordRateLimit(bucket, fetchRes.status, fetchRes.headers);
    if (!fetchRes.ok) {
      const hint =
        fetchRes.status === 429 && fetchRl.retryAfterSec !== null
          ? ` (retry after ${fetchRl.retryAfterSec}s)`
          : "";
      return {
        ok: false,
        league,
        error: `Trade2 fetch failed (${fetchRes.status}${hint}). Search URL: ${tradeUrl}`,
      };
    }

    const fetchJson = (await fetchRes.json()) as Trade2FetchApiResponse;
    const listings: TradeListingItem[] = (fetchJson.result ?? []).map((entry) => {
      const item = entry.item;
      const listing = entry.listing;
      const frameRarity =
        typeof item?.frameType === "number" ? FRAME_TO_RARITY[item.frameType] : undefined;
      const explicits = [
        ...normalizeTradeMods(item?.explicitMods),
        ...normalizeTradeMods(item?.craftedMods),
      ];
      const base: TradeListingItem = {
        id: entry.id ?? "",
        name: item?.name?.trim() || null,
        baseType: (item?.baseType || item?.typeLine || "Unknown").trim(),
        rarity: (item?.rarity || frameRarity || "NORMAL").toUpperCase(),
        ilvl: typeof item?.ilvl === "number" ? item.ilvl : null,
        quality: extractPropMetric(item?.properties, /^quality$/i) ?? null,
        levelReq: extractReqValue(item, /^level$/i),
        strReq: extractReqValue(item, /^str(?:ength)?$/i),
        dexReq: extractReqValue(item, /^dex(?:terity)?$/i),
        intReq: extractReqValue(item, /^int(?:elligence)?$/i),
        sockets: Array.isArray(item?.sockets) ? item.sockets.length : undefined,
        price:
          listing?.price &&
          typeof listing.price.amount === "number" &&
          listing.price.currency
            ? {
                amount: listing.price.amount,
                currency: listing.price.currency,
                type: listing.price.type,
              }
            : null,
        goldFee: typeof listing?.fee === "number" ? listing.fee : null,
        seller: listing?.account?.name ?? null,
        indexed: listing?.indexed ?? null,
        implicits: normalizeTradeMods(item?.implicitMods),
        explicits,
        enchants: normalizeTradeMods(item?.enchantMods),
        runes: normalizeTradeMods(item?.runeMods),
        fractured: normalizeTradeMods(item?.fracturedMods),
        desecrated: normalizeTradeMods(item?.desecratedMods),
        corrupted: Boolean(item?.corrupted),
        metrics: extractItemMetrics(item),
      };
      base.itemUrl = buildSingleItemTradeUrl(league, base);
      return base;
    });

    return {
      ok: true,
      league,
      queryId,
      tradeUrl,
      total,
      resolvedCategory,
      resolvedStats,
      listings,
    };
  } catch (err) {
    return {
      ok: false,
      league,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatTradeResultsMarkdown(res: TradeSearchResult): string {
  if (!res.ok) {
    return `### Trade2 Search Error (${res.league})\n- ${res.error}`;
  }
  const lines: string[] = [];
  lines.push(`### PoE 2 Trade2 Results (${res.league})`);
  const filterParts: string[] = [];
  if (res.resolvedCategory) filterParts.push(`category=\`${res.resolvedCategory}\``);
  for (const s of res.resolvedStats) {
    const range =
      s.min !== undefined && s.max !== undefined
        ? `${s.min}..${s.max}`
        : s.min !== undefined
          ? `>= ${s.min}`
          : s.max !== undefined
            ? `<= ${s.max}`
            : "any";
    filterParts.push(`\`${s.text}\` (${range})`);
  }
  if (filterParts.length > 0) {
    lines.push(`- Filters: ${filterParts.join(" | ")}`);
  }
  lines.push(`- Matches: **${res.total}** | Open search: ${res.tradeUrl}`);

  if (res.listings.length === 0) {
    lines.push("", "No matching listings found.");
    return lines.join("\n");
  }

  lines.push("");
  res.listings.forEach((item, idx) => {
    const label = item.name ? `**${item.name}** (${item.baseType})` : `**${item.baseType}**`;
    const price = item.price ? `${item.price.amount} ${item.price.currency}` : "unpriced";
    const fee = item.goldFee !== null ? ` | fee ${item.goldFee.toLocaleString("en-US")} gold` : "";
    const lvl = item.levelReq !== null ? ` | req Lv ${item.levelReq}` : "";
    const metricParts: string[] = [];
    if (item.metrics?.pdps !== undefined) metricParts.push(`pDPS ${item.metrics.pdps}`);
    if (item.metrics?.dps !== undefined && item.metrics.dps !== item.metrics.pdps) {
      metricParts.push(`DPS ${item.metrics.dps}`);
    }
    if (item.metrics?.aps !== undefined) metricParts.push(`APS ${item.metrics.aps}`);
    if (item.metrics?.armour !== undefined) metricParts.push(`AR ${item.metrics.armour}`);
    if (item.metrics?.evasion !== undefined) metricParts.push(`EV ${item.metrics.evasion}`);
    if (item.metrics?.es !== undefined) metricParts.push(`ES ${item.metrics.es}`);
    if (item.metrics?.block !== undefined) metricParts.push(`Block ${item.metrics.block}%`);
    if (item.metrics?.spirit !== undefined) metricParts.push(`Spirit ${item.metrics.spirit}`);
    const metricsStr = metricParts.length > 0 ? ` | ${metricParts.join(", ")}` : "";
    lines.push(
      `${idx + 1}. ${label} [${item.rarity}] — **${price}**${fee}${lvl}${metricsStr}${item.corrupted ? " | Corrupted" : ""}`,
    );
    const allMods = [...item.enchants, ...item.runes, ...item.implicits, ...item.explicits];
    if (allMods.length > 0) {
      lines.push(`   - ${allMods.slice(0, 6).join(" | ")}`);
    }
  });

  return lines.join("\n");
}
