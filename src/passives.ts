import {
  PUBLIC_USER_AGENT,
  assertNotRateLimited,
  fetchWithTimeout,
  readCacheEntry,
  recordRateLimit,
  writeCacheEntry,
} from "./http-cache.ts";
import type {
  CachedFetchResult,
  CompanionConfig,
  PassiveNodeKind,
  PassiveTreeIndex,
  PassiveTreeNodeInfo,
  ResolvedPassiveNode,
  ResolvedPassiveSummary,
} from "./types.ts";

export const PASSIVE_TREE_EXPORT_URL =
  "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/main/data.json";
export const PASSIVE_TREE_CACHE_KEY = "poe2_passive_tree_index";
const PASSIVE_TREE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface RawTreeNode {
  name?: string;
  stats?: string[];
  isKeystone?: boolean;
  isNotable?: boolean;
  ascendancyId?: string;
  ascendancyName?: string;
}

interface RawTreeClass {
  ascendancies?: Array<{ id?: string; name?: string }>;
}

interface RawTreeExport {
  tree?: string;
  classes?: RawTreeClass[];
  nodes?: Record<string, RawTreeNode>;
}

function cleanNodeStat(raw: string): string {
  return raw
    .replace(/\[(?:[^\]|]+\|)?([^\]]+)\]/g, "$1")
    .replace(/\r?\n+/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Compact GGG's ~5 MB official PoE 2 passive tree JSON into a ~200 KB Keystone/Notable lookup index.
 */
export function buildCompactPassiveIndex(raw: unknown): PassiveTreeIndex {
  const data = (raw && typeof raw === "object" ? raw : {}) as RawTreeExport;
  const ascendancyNames = new Map<string, string>();
  for (const cls of Array.isArray(data.classes) ? data.classes : []) {
    for (const asc of Array.isArray(cls.ascendancies) ? cls.ascendancies : []) {
      if (asc.id && asc.name) ascendancyNames.set(asc.id, asc.name);
    }
  }

  const nodes: Record<string, PassiveTreeNodeInfo> = {};
  const rawNodes = data.nodes && typeof data.nodes === "object" ? data.nodes : {};
  for (const [id, node] of Object.entries(rawNodes)) {
    if (!node || typeof node !== "object") continue;
    const isKeystone = Boolean(node.isKeystone);
    const isNotable = Boolean(node.isNotable);
    if (!isKeystone && !isNotable) continue;
    const name = String(node.name ?? "").trim();
    if (!name) continue;

    const ascendancy =
      node.ascendancyName?.trim() ||
      (node.ascendancyId ? ascendancyNames.get(node.ascendancyId) : undefined) ||
      undefined;
    const kind: PassiveNodeKind = isKeystone
      ? "keystone"
      : ascendancy || node.ascendancyId
        ? "ascendancy"
        : "notable";
    const stats = Array.isArray(node.stats)
      ? node.stats.map((s) => cleanNodeStat(String(s))).filter(Boolean)
      : [];
    nodes[id] = {
      name,
      kind,
      ...(ascendancy ? { ascendancy } : {}),
      stats,
    };
  }

  return {
    ...(typeof data.tree === "string" && data.tree.trim() ? { treeVersion: data.tree.trim() } : {}),
    nodes,
  };
}

/**
 * Load the compact passive tree index from disk cache (7d TTL), fetching from GGG's GitHub export on miss.
 */
export async function fetchPassiveTreeIndex(
  config: Pick<CompanionConfig, "cacheDir">,
  { force = false, cacheOnly = false }: { force?: boolean; cacheOnly?: boolean } = {},
): Promise<CachedFetchResult<PassiveTreeIndex>> {
  const existing = readCacheEntry<PassiveTreeIndex>(
    config,
    PASSIVE_TREE_CACHE_KEY,
    PASSIVE_TREE_TTL_MS,
  );
  if (!force && existing && existing.fresh) {
    return { ok: true, source: "cache", ageSec: existing.ageSec, data: existing.data };
  }

  if (cacheOnly) {
    if (existing) {
      return {
        ok: true,
        source: "stale_cache",
        ageSec: existing.ageSec,
        warning: "Serving stale passive tree index (cacheOnly=true)",
        data: existing.data,
      };
    }
    return {
      ok: false,
      source: "cache_miss",
      error: "Passive tree index not cached locally yet (cacheOnly=true)",
      data: null,
    };
  }

  try {
    const bucket = new URL(PASSIVE_TREE_EXPORT_URL).hostname;
    assertNotRateLimited(bucket);
    const res = await fetchWithTimeout(
      PASSIVE_TREE_EXPORT_URL,
      { headers: { "User-Agent": PUBLIC_USER_AGENT, Accept: "application/json" } },
      20_000,
    );
    recordRateLimit(bucket, res.status, res.headers);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const raw = (await res.json()) as unknown;
    const compact = buildCompactPassiveIndex(raw);
    writeCacheEntry(config, PASSIVE_TREE_CACHE_KEY, compact);
    return { ok: true, source: "live", ageSec: 0, data: compact };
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

/**
 * Resolve allocated passive node IDs into sorted Keystones, Ascendancy Notables, and Notables.
 */
export function resolvePassiveNodes(
  nodeIds: number[],
  index: PassiveTreeIndex,
): ResolvedPassiveSummary {
  const keystones: ResolvedPassiveNode[] = [];
  const ascendancyNotables: ResolvedPassiveNode[] = [];
  const notables: ResolvedPassiveNode[] = [];
  const seenNames = new Set<string>();
  let matchedCount = 0;

  for (const id of nodeIds) {
    const info = index.nodes[String(id)];
    if (!info) continue;
    matchedCount += 1;
    const key = `${info.kind}:${info.name.toLowerCase()}`;
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    const resolved: ResolvedPassiveNode = {
      id,
      name: info.name,
      kind: info.kind,
      ...(info.ascendancy ? { ascendancy: info.ascendancy } : {}),
      stats: info.stats,
    };
    if (info.kind === "keystone") keystones.push(resolved);
    else if (info.kind === "ascendancy") ascendancyNotables.push(resolved);
    else notables.push(resolved);
  }

  const byName = (a: ResolvedPassiveNode, b: ResolvedPassiveNode): number =>
    a.name.localeCompare(b.name);
  keystones.sort(byName);
  ascendancyNotables.sort(byName);
  notables.sort(byName);

  return {
    totalNodes: nodeIds.length,
    matchedCount,
    keystones,
    ascendancyNotables,
    notables,
  };
}
