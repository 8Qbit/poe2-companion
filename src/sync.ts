import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  fetchActiveLeagues,
  fetchGggCharacter,
  fetchLiveEconomy,
  fetchMetaSnapshot,
  getOAuthStatus,
  listCacheEntries,
} from "./apis.ts";
import {
  analyzeCharacterBuild,
  decodeBuildShareCode,
  normalizeGggCharacter,
  parseBuildXml,
} from "./character.ts";
import {
  discoverLocalBuilds,
  readLocalClientLog,
  readLocalGameConfig,
  readWindowsClipboardItem,
} from "./local-client.ts";
import type {
  BuildProviderCandidate,
  BuildProviderConfig,
  BuildProviderSelection,
  BuildSnapshotOptions,
  BuildStatePreview,
  CompanionConfig,
  ProviderStatusEntry,
  ProvidersStatus,
  SelectBuildProviderOptions,
  StoredActiveBuild,
  StoredSyncState,
  SyncAttemptFailure,
  SyncCharacterOptions,
  SyncResult,
  UnifiedSnapshot,
} from "./types.ts";

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function readJsonOrNull<T>(filePath: string): T | null {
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

function isPowershellAvailable(): boolean {
  if (process.platform === "win32") return true;
  const check = spawnSync("which", ["powershell.exe"], { stdio: "ignore" });
  return check.status === 0;
}

export function readActiveBuild(
  config: Pick<CompanionConfig, "activeBuildPath">,
): StoredActiveBuild | null {
  return readJsonOrNull<StoredActiveBuild>(config.activeBuildPath);
}

/**
 * Pure provider selector for testing.
 * Priority (auto): ggg-oauth (valid or refreshable token) > local-xml (name match > newest).
 */
export function listBuildProviderCandidates(
  config: BuildProviderConfig,
  { charName = null, source = "auto", localBuilds = [], oauthStatus = null }: SelectBuildProviderOptions = {},
): BuildProviderCandidate[] {
  const oauth = oauthStatus ?? getOAuthStatus(config);
  const xmlBuilds = localBuilds.filter((b) => b.kind === "pob2_xml");
  const normalizedTarget = charName ? charName.toLowerCase() : null;
  const exactXml = normalizedTarget
    ? (xmlBuilds.find((b) => b.name.toLowerCase() === normalizedTarget) ?? null)
    : null;
  const pickedXml = exactXml ?? xmlBuilds[0] ?? null;
  const oauthReady = Boolean(oauth.tokenValid || oauth.canRefresh);

  if (source === "clipboard") {
    return [{ provider: "clipboard", ref: "windows-clipboard", matchedCharacter: false }];
  }
  if (source === "ggg-oauth") {
    return oauthReady && charName
      ? [{ provider: "ggg-oauth", ref: `/character/poe2/${charName}`, matchedCharacter: true }]
      : [];
  }
  if (source === "local-xml") {
    return pickedXml
      ? [
          {
            provider: "local-xml",
            ref: pickedXml.path,
            mtimeMs: pickedXml.mtimeMs,
            matchedCharacter: Boolean(exactXml),
            buildName: pickedXml.name,
          },
        ]
      : [];
  }

  const candidates: BuildProviderCandidate[] = [];
  if (oauthReady && charName) {
    candidates.push({
      provider: "ggg-oauth",
      ref: `/character/poe2/${charName}`,
      matchedCharacter: true,
    });
  }
  if (pickedXml) {
    candidates.push({
      provider: "local-xml",
      ref: pickedXml.path,
      mtimeMs: pickedXml.mtimeMs,
      matchedCharacter: Boolean(exactXml),
      buildName: pickedXml.name,
    });
  }
  return candidates;
}

export function selectBuildProvider(
  config: BuildProviderConfig,
  opts: SelectBuildProviderOptions = {},
): BuildProviderSelection {
  const candidates = listBuildProviderCandidates(config, opts);
  const first = candidates[0];
  if (first) return first;

  const source = opts.source ?? "auto";
  if (source === "ggg-oauth") {
    return { provider: null, reason: "GGG OAuth token missing/expired or character name unknown." };
  }
  if (source === "local-xml") {
    return { provider: null, reason: "No local build XML exports found." };
  }
  return {
    provider: null,
    reason:
      "No build sync provider ready. Configure GGG OAuth (`tools/poe2-state auth draft-request`), import a share code via clipboard (`--source clipboard`), or place an exported .xml in builds/.",
  };
}

export function getProvidersStatus(config: CompanionConfig): ProvidersStatus {
  const latestExists = Boolean(config.latestClientLog && fs.existsSync(config.latestClientLog));
  const fullExists = Boolean(config.clientLog && fs.existsSync(config.clientLog));
  const iniPath = config.myGamesDir
    ? path.join(config.myGamesDir, "poe2_production_Config.ini")
    : null;
  const localBuilds = discoverLocalBuilds(config);
  const xmlBuilds = localBuilds.filter((b) => b.kind === "pob2_xml");
  const latestXml = xmlBuilds[0];
  const oauth = getOAuthStatus(config);

  const cacheEntries = listCacheEntries(config);
  return {
    localClientLog: {
      ready: latestExists || fullExists,
      source: latestExists ? config.latestClientLog : fullExists ? config.clientLog : null,
    },
    localGameConfig: {
      ready: Boolean(iniPath && fs.existsSync(iniPath)),
      path: iniPath,
    },
    windowsClipboard: {
      ready: isPowershellAvailable(),
      helper: path.join(config.repoRoot, "tools", "win-clipboard.sh"),
    },
    gggOAuth: {
      ready: oauth.tokenValid || oauth.canRefresh,
      ...oauth,
      note: oauth.tokenValid
        ? "Native GGG OAuth 2.1 token active."
        : oauth.canRefresh
          ? "Access token expired; refresh_token will renew automatically on next call."
          : oauth.configured
            ? "Client ID configured — run `tools/poe2-state auth login`."
            : "Requires personal GGG client_id from oauth@grindinggear.com (`tools/poe2-state auth draft-request`).",
    },
    localBuildFallback: {
      ready: xmlBuilds.length > 0,
      count: xmlBuilds.length,
      buildsDir: config.localBuildsDir,
      latest: latestXml ? { name: latestXml.name, mtimeIso: latestXml.mtimeIso } : null,
      note:
        xmlBuilds.length > 0
          ? "Optional pre-OAuth fallback active (parsed natively, zero external tools)."
          : "Optional: drop an exported .xml in builds/ or copy a share code to clipboard.",
    },
    trade2Api: {
      ready: true,
      endpoint: "https://www.pathofexile.com/api/trade2",
      note: "Official read-only PoE 2 Trade2 search & stat lookup (rate-limit aware).",
    },
    wikiApi: {
      ready: true,
      endpoint: "https://www.poe2wiki.net/w/api.php",
    },
    localCache: {
      ready: cacheEntries.length > 0,
      dir: config.cacheDir,
      entryCount: cacheEntries.length,
      entries: cacheEntries,
    },
    publicApis: {
      ready: true,
      endpoints: [
        "https://www.pathofexile.com/api/trade2/data/leagues",
        "https://www.pathofexile.com/api/trade2/data/stats",
        "https://poe.ninja/poe2/api/economy/exchange/current/overview",
        "https://poe.ninja/poe2/api/data/build-index-state",
      ],
    },
  };
}

function persistActiveBuild(
  config: CompanionConfig,
  storedSync: StoredSyncState,
  active: StoredActiveBuild,
): void {
  writeJsonAtomic(config.syncStatePath, storedSync);
  writeJsonAtomic(config.activeBuildPath, active);
}

async function trySyncCandidate(
  config: CompanionConfig,
  selection: BuildProviderCandidate,
  {
    resolvedChar,
    prevState,
    prevActive,
    nowIso,
    force,
  }: {
    resolvedChar: string | null;
    prevState: StoredSyncState | null;
    prevActive: StoredActiveBuild | null;
    nowIso: string;
    force: boolean;
  },
): Promise<SyncResult> {
  if (selection.provider === "clipboard") {
    const clip = readWindowsClipboardItem();
    if (!clip.ok || !clip.raw) {
      return {
        ok: false,
        providerUsed: "clipboard",
        characterName: resolvedChar,
        error: clip.error || "Windows clipboard is empty.",
      };
    }
    try {
      const xml = /<PathOfBuilding|<Build\b/i.test(clip.raw)
        ? clip.raw
        : decodeBuildShareCode(clip.raw);
      const build = parseBuildXml(xml, resolvedChar || "Clipboard Build", "clipboard");
      if (
        !resolvedChar &&
        prevActive &&
        prevActive.build.name &&
        prevActive.build.name !== "Clipboard Build" &&
        prevActive.build.className === build.className
      ) {
        build.name = prevActive.build.name;
      }
      const analysis = analyzeCharacterBuild(build);
      const stored: StoredSyncState = {
        providerUsed: "clipboard",
        characterName: build.name,
        sourceRef: "windows-clipboard",
        syncedAt: nowIso,
      };
      persistActiveBuild(config, stored, {
        build,
        analysis,
        sourceRef: "windows-clipboard",
        syncedAt: nowIso,
      });
      return {
        ok: true,
        providerUsed: "clipboard",
        characterName: build.name,
        sourceRef: "windows-clipboard",
        syncedAt: nowIso,
        cached: false,
        characterSummary: {
          name: build.name,
          class: build.ascendancy || build.className,
          level: build.level,
          league: build.league,
          equippedCount: build.equipment.length,
        },
        build,
        analysis,
      };
    } catch (err) {
      return {
        ok: false,
        providerUsed: "clipboard",
        characterName: resolvedChar,
        sourceRef: "windows-clipboard",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (selection.provider === "ggg-oauth") {
    if (!resolvedChar) {
      return {
        ok: false,
        providerUsed: "ggg-oauth",
        characterName: null,
        error: "Character name is required for GGG OAuth sync.",
      };
    }
    try {
      const data = await fetchGggCharacter(config, resolvedChar);
      ensureDir(config.charactersDir);
      const safeName = sanitizeFileSegment(resolvedChar);
      const outPath = path.resolve(config.charactersDir, `${safeName}.json`);
      const baseDir = path.resolve(config.charactersDir) + path.sep;
      if (!outPath.startsWith(baseDir)) {
        throw new Error(`Refusing unsafe character output path: ${outPath}`);
      }
      writeJsonAtomic(outPath, { fetchedAt: nowIso, character: data });

      const build = normalizeGggCharacter(data, resolvedChar);
      const analysis = analyzeCharacterBuild(build);
      const stored: StoredSyncState = {
        providerUsed: "ggg-oauth",
        characterName: build.name,
        sourceRef: outPath,
        rawJsonPath: outPath,
        syncedAt: nowIso,
      };
      persistActiveBuild(config, stored, { build, analysis, sourceRef: outPath, syncedAt: nowIso });
      return {
        ok: true,
        providerUsed: "ggg-oauth",
        characterName: build.name,
        sourceRef: outPath,
        rawJsonPath: outPath,
        syncedAt: nowIso,
        cached: false,
        characterSummary: {
          name: build.name,
          class: build.ascendancy || build.className,
          level: build.level,
          league: build.league,
          equippedCount: build.equipment.length,
        },
        build,
        analysis,
      };
    } catch (err) {
      return {
        ok: false,
        providerUsed: "ggg-oauth",
        characterName: resolvedChar,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // local-xml provider (pure TypeScript XML parse, zero external binaries)
  const unchanged =
    !force &&
    prevState !== null &&
    prevActive !== null &&
    prevState.providerUsed === "local-xml" &&
    prevState.sourceRef === selection.ref &&
    prevState.mtimeMs === selection.mtimeMs;

  if (unchanged && prevActive) {
    const b = prevActive.build;
    return {
      ok: true,
      providerUsed: "local-xml",
      characterName: b.name,
      sourceRef: selection.ref,
      matchedActiveCharacter: selection.matchedCharacter,
      syncedAt: prevState.syncedAt,
      cached: true,
      characterSummary: {
        name: b.name,
        class: b.ascendancy || b.className,
        level: b.level,
        league: b.league,
        equippedCount: b.equipment.length,
      },
      build: b,
      analysis: prevActive.analysis,
    };
  }

  try {
    const xml = fs.readFileSync(selection.ref, "utf8");
    const build = parseBuildXml(xml, selection.buildName || resolvedChar || "Character", "local-xml");
    const analysis = analyzeCharacterBuild(build);
    const stored: StoredSyncState = {
      providerUsed: "local-xml",
      characterName: build.name,
      sourceRef: selection.ref,
      mtimeMs: selection.mtimeMs,
      syncedAt: nowIso,
    };
    persistActiveBuild(config, stored, {
      build,
      analysis,
      sourceRef: selection.ref,
      syncedAt: nowIso,
    });
    return {
      ok: true,
      providerUsed: "local-xml",
      characterName: build.name,
      sourceRef: selection.ref,
      matchedActiveCharacter: selection.matchedCharacter,
      syncedAt: nowIso,
      cached: false,
      characterSummary: {
        name: build.name,
        class: build.ascendancy || build.className,
        level: build.level,
        league: build.league,
        equippedCount: build.equipment.length,
      },
      build,
      analysis,
    };
  } catch (err) {
    return {
      ok: false,
      providerUsed: "local-xml",
      characterName: selection.buildName || resolvedChar,
      sourceRef: selection.ref,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function syncCharacter(
  config: CompanionConfig,
  { charName = null, source = "auto", force = false }: SyncCharacterOptions = {},
): Promise<SyncResult> {
  const localLog = readLocalClientLog(config);
  const resolvedChar = charName || (localLog.ok ? localLog.activeCharacter?.name : null) || null;
  const localBuilds = discoverLocalBuilds(config);
  const oauthStatus = getOAuthStatus(config);
  const candidates = listBuildProviderCandidates(config, {
    charName: resolvedChar,
    source,
    localBuilds,
    oauthStatus,
  });

  if (candidates.length === 0) {
    const emptySelection = selectBuildProvider(config, {
      charName: resolvedChar,
      source,
      localBuilds,
      oauthStatus,
    });
    const emptyReason = emptySelection.provider === null ? emptySelection.reason : null;
    return {
      ok: false,
      providerUsed: null,
      characterName: resolvedChar,
      error: emptyReason || "No sync provider available.",
    };
  }

  const prevState = readJsonOrNull<StoredSyncState>(config.syncStatePath);
  const prevActive = readActiveBuild(config);
  const nowIso = new Date().toISOString();
  const attempted: SyncAttemptFailure[] = [];

  for (const candidate of candidates) {
    const res = await trySyncCandidate(config, candidate, {
      resolvedChar,
      prevState,
      prevActive,
      nowIso,
      force,
    });
    if (res.ok) {
      return attempted.length > 0 ? { ...res, attempted } : res;
    }
    attempted.push({ provider: candidate.provider, error: res.error });
    if (source !== "auto") {
      return res;
    }
  }

  return {
    ok: false,
    providerUsed: null,
    characterName: resolvedChar,
    attempted,
    error: attempted.map((a) => `${a.provider}: ${a.error}`).join(" | "),
  };
}

export async function buildUnifiedSnapshot(
  config: CompanionConfig,
  {
    includeEconomy = true,
    includeBuild = true,
    includeClipboard = false,
    syncBuild = false,
    charName = null,
    forceApi = false,
    forceSync = false,
    cacheOnly = false,
  }: BuildSnapshotOptions = {},
): Promise<UnifiedSnapshot> {
  const localLog = readLocalClientLog(config);
  const gameConfig = readLocalGameConfig(config);
  const localBuilds = discoverLocalBuilds(config);
  const providers = getProvidersStatus(config);
  const activeChar = charName || (localLog.ok ? localLog.activeCharacter?.name : null) || null;

  const snapshot: UnifiedSnapshot = {
    generatedAt: new Date().toISOString(),
    configuredLeague: config.league,
    localClient: {
      log: localLog,
      config: gameConfig,
      builds: localBuilds,
    },
    providers,
    publicApis: {},
    buildState: null,
    clipboard: null,
  };

  if (includeEconomy) {
    const [leagues, economy, meta] = await Promise.all([
      fetchActiveLeagues(config, { force: forceApi, cacheOnly }),
      fetchLiveEconomy(config, { league: config.league, force: forceApi, cacheOnly }),
      fetchMetaSnapshot(config, { league: config.league, force: forceApi, cacheOnly }),
    ]);
    snapshot.publicApis = { leagues, economy, meta };
  }

  if (includeClipboard) {
    snapshot.clipboard = readWindowsClipboardItem();
  }

  if (syncBuild) {
    snapshot.buildState = await syncCharacter(config, {
      charName: activeChar,
      source: "auto",
      force: forceSync,
    });
  } else if (includeBuild) {
    const syncState = readJsonOrNull<StoredSyncState>(config.syncStatePath);
    const activeBuild = readActiveBuild(config);
    const recommended = selectBuildProvider(config, {
      charName: activeChar,
      source: "auto",
      localBuilds,
    });
    const preview: BuildStatePreview = {
      ok: Boolean(syncState || activeBuild || recommended.provider),
      lastSync: syncState,
      activeBuild,
      recommendedProvider: recommended,
    };
    snapshot.buildState = preview;
  }

  try {
    writeJsonAtomic(config.liveStatePath, snapshot);
  } catch {
    // Non-fatal if snapshot write fails.
  }

  return snapshot;
}

function isSyncResult(state: SyncResult | BuildStatePreview): state is SyncResult {
  return "providerUsed" in state;
}

export function formatSnapshotMarkdown(snapshot: UnifiedSnapshot): string {
  const lines: string[] = [];
  const log = snapshot.localClient.log;
  lines.push(`### PoE 2 Live Game State (${snapshot.configuredLeague})`);
  lines.push(`- Updated: \`${snapshot.generatedAt}\``);

  if (log.ok) {
    const ac = log.activeCharacter;
    const charLabel = ac
      ? `**${ac.name}** (${ac.className || "?"} Lv ${ac.level ?? "?"})`
      : "unknown";
    const zoneLabel = log.currentZone
      ? `**${log.currentZone.name}**${log.currentZone.areaLevel ? ` (area Lv ${log.currentZone.areaLevel})` : ""}`
      : "unknown";
    lines.push(
      `- Local Client: ${log.likelyRunning ? "likely running" : "idle"} (log updated ${log.secondsSinceUpdate}s ago) | Gateway: ${log.gateway || "?"}${log.gatewayPingMs !== null ? ` (${log.gatewayPingMs}ms)` : ""}`,
    );
    lines.push(`- Active Character: ${charLabel} | Zone: ${zoneLabel}`);
    lines.push(`- Session Stats: ${log.levelUps.length} level-up(s) | ${log.totalDeaths} death(s)`);
    if (log.sessionCharacters.length > 1) {
      lines.push(
        `- Other Session Chars: ${log.sessionCharacters
          .filter((c) => c.name !== ac?.name)
          .map((c) => `${c.name} (${c.className || "?"} Lv ${c.level ?? "?"})`)
          .join(", ")}`,
      );
    }
  } else {
    lines.push(`- Local Client Log: unavailable (${log.error || "missing"})`);
  }

  const filter = snapshot.localClient.config.settings.item_filter;
  if (filter) {
    lines.push(`- Active Loot Filter: \`${filter}\``);
  }

  const econ = snapshot.publicApis.economy;
  if (econ?.ok) {
    const div = econ.ratesPerPrimary;
    lines.push(
      `- Live Economy (${econ.league}, ${econ.source}): **1 ${econ.primaryCurrency}** = **${div.exalted ?? "?"} Ex** / **${div.chaos ?? "?"} Chaos**`,
    );
  }

  const meta = snapshot.publicApis.meta;
  if (meta?.ok) {
    lines.push(
      `- Ladder Meta (${meta.totalIndexed.toLocaleString("en-US")} builds): ${meta.topClasses
        .slice(0, 3)
        .map((c) => `${c.class} ${c.percentage}%`)
        .join(", ")}`,
    );
  }

  const bs = snapshot.buildState;
  if (bs) {
    if (isSyncResult(bs)) {
      if (bs.ok) {
        lines.push(
          `- Build Sync: \`${bs.providerUsed}\` (${bs.cached ? "cached" : "synced"}) -> **${bs.characterName}** (${bs.build.className}${bs.build.ascendancy ? ` / ${bs.build.ascendancy}` : ""} Lv ${bs.build.level}, ${bs.build.equipment.length} equipped, ${bs.build.passiveCount} passives)`,
        );
        const gr = bs.analysis.gearResistances;
        lines.push(
          `- Gear Resistances (items only): Fire **+${gr.fire}%** | Cold **+${gr.cold}%** | Lightning **+${gr.lightning}%** | Chaos **+${gr.chaos}%**`,
        );
        if (bs.analysis.emptySlots.length > 0) {
          lines.push(`- Empty Core Slots: ${bs.analysis.emptySlots.join(", ")}`);
        }
        if (bs.analysis.warnings.length > 0) {
          lines.push("", "#### Build Warnings");
          for (const w of bs.analysis.warnings.slice(0, 6)) {
            lines.push(`- ${w}`);
          }
        }
      } else {
        lines.push(`- Build Sync Error: ${bs.error}`);
      }
    } else if (bs.activeBuild) {
      const b = bs.activeBuild.build;
      const gr = bs.activeBuild.analysis.gearResistances;
      lines.push(
        `- Active Build Cache: **${b.name}** (${b.className} Lv ${b.level}) | Gear Res: F +${gr.fire}% / C +${gr.cold}% / L +${gr.lightning}% / Ch +${gr.chaos}%`,
      );
    } else if (bs.recommendedProvider.provider) {
      lines.push(
        `- Build Sync Ready: \`${bs.recommendedProvider.provider}\` -> \`${bs.recommendedProvider.ref}\` (run with \`--sync\` to load)`,
      );
    }
  }

  if (snapshot.clipboard) {
    if (snapshot.clipboard.isPoeItem && snapshot.clipboard.item) {
      const it = snapshot.clipboard.item;
      lines.push(
        `- Clipboard Item: **${it.name}** (${it.rarity || "?"} ${it.baseType || it.itemClass || ""}, ilvl ${it.itemLevel ?? "?"})`,
      );
    } else {
      lines.push(
        `- Clipboard: ${snapshot.clipboard.ok ? "text present (not a PoE item)" : snapshot.clipboard.error}`,
      );
    }
  }

  lines.push("", "#### Providers");
  for (const [key, info] of Object.entries(snapshot.providers) as Array<
    [string, ProviderStatusEntry]
  >) {
    lines.push(`- ${info.ready ? "[OK]" : "[--]"} \`${key}\`${info.note ? ` — ${info.note}` : ""}`);
  }

  return lines.join("\n");
}
