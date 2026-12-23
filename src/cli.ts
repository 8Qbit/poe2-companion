#!/usr/bin/env node
import {
  draftOAuthRequestEmail,
  fetchGggProfile,
  formatCurrencyLookupMarkdown,
  getOAuthStatus,
  lookupCurrencyPrice,
  searchPoe2Wiki,
  startOAuthLogin,
} from "./apis.ts";
import { formatBuildAnalysisMarkdown } from "./character.ts";
import { loadConfig } from "./config.ts";
import { estimateCraftVsBuy, formatCraftVsBuyMarkdown } from "./crafting.ts";
import {
  evaluateClipboardItem,
  evaluateInventory,
  formatInventoryTriageMarkdown,
  formatItemEvaluationMarkdown,
} from "./evaluator.ts";
import { formatBuildHistoryMarkdown, readBuildHistory } from "./history.ts";
import { startHudServer } from "./hud.ts";
import {
  discoverLocalBuilds,
  formatLootFilterMarkdown,
  inspectLootFilter,
  readLocalClientLog,
  readWindowsClipboardItem,
} from "./local-client.ts";
import { formatRuneOptimizationMarkdown, optimizeRunes } from "./runes.ts";
import { formatSessionStatsMarkdown, readSessionStats } from "./session.ts";
import {
  VALID_BUILD_SYNC_SOURCES,
  buildUnifiedSnapshot,
  formatCharacterListMarkdown,
  formatSnapshotMarkdown,
  getProvidersStatus,
  listAvailableCharacters,
  loadActiveBuildWithPassives,
  syncCharacter,
} from "./sync.ts";
import {
  VALID_TRADE_SORTS,
  VALID_TRADE_STATUSES,
  formatTradeResultsMarkdown,
  searchTradeItems,
  searchTradeStats,
} from "./trade.ts";
import {
  findBuildUpgrades,
  formatResistancePlanMarkdown,
  formatUpgradeSearchMarkdown,
  planResistanceFix,
} from "./upgrades.ts";
import type {
  BuildSyncSource,
  CompanionConfig,
  ProviderStatusEntry,
  TradeListingStatus,
  TradeSortField,
  TradeStatFilterInput,
  UpgradeFocus,
} from "./types.ts";

const VALID_UPGRADE_FOCUS: ReadonlySet<UpgradeFocus> = new Set([
  "auto",
  "resistances",
  "life",
  "es",
  "dps",
]);

function isUpgradeFocus(value: string): value is UpgradeFocus {
  return VALID_UPGRADE_FOCUS.has(value as UpgradeFocus);
}

function isTradeSort(value: string): value is TradeSortField {
  return VALID_TRADE_SORTS.has(value as TradeSortField);
}

interface ParsedCliArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
  multiFlags: Record<string, string[]>;
}

function isBuildSyncSource(value: string): value is BuildSyncSource {
  return VALID_BUILD_SYNC_SOURCES.has(value as BuildSyncSource);
}

function isTradeStatus(value: string): value is TradeListingStatus {
  return VALID_TRADE_STATUSES.has(value as TradeListingStatus);
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const multiFlags: Record<string, string[]> = {};
  const addFlag = (key: string, value: string | boolean): void => {
    flags[key] = value;
    if (typeof value === "string") {
      if (!multiFlags[key]) multiFlags[key] = [];
      multiFlags[key].push(value);
    }
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0) {
      addFlag(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      addFlag(key, next);
      i += 1;
    } else {
      addFlag(key, true);
    }
  }
  return { positional, flags, multiFlags };
}

function parseStatArg(raw: string): TradeStatFilterInput {
  const colonIdx = raw.lastIndexOf(":");
  if (colonIdx > 0) {
    const left = raw.slice(0, colonIdx).trim();
    const right = raw.slice(colonIdx + 1).trim();
    const maybeMin = Number(right);
    if (right !== "" && Number.isFinite(maybeMin)) {
      return left.includes(".") ? { id: left, min: maybeMin } : { text: left, min: maybeMin };
    }
  }
  const trimmed = raw.trim();
  return trimmed.includes(".") ? { id: trimmed } : { text: trimmed };
}

function printUsage(): void {
  console.log(`Usage: tools/poe2-state <command> [options]

Commands:
  snapshot [--json] [--sync] [--clipboard] [--char <name>] [--no-economy] [--cache-only|--offline] [--force]
      Unified snapshot from local PoE 2 client + public APIs + active build state.
  sync [--char <name>] [--source auto|ggg-oauth|local-xml|clipboard] [--force] [--json]
      Sync the active character via GGG OAuth, local XML fallback, or Windows clipboard share code.
  analyze [--json] [--sync]
      Show native build analysis (gear resistances, stat totals, Keystones/Notables, empty slots, warnings, skills).
  upgrades [--slot <slot>] [--focus auto|resistances|life|es|dps] [--max-price <n>]
           [--currency any|exalted|chaos|divine] [--status securable|available|online] [--limit 3] [--league <name>] [--json]
      Build-aware Trade2 upgrade finder ranked by net build utility (respects caps and keystones).
  history [--char <name>] [--limit <n>] [--json]
      Show timestamped build progression history and latest upgrade diff.
  characters [--oauth] [--json]
      List discovered characters (active build, Client.txt, local XML, history, optional GGG OAuth).
  trade [--category <slot>] [--stat "<name>[:min]"]... [--max-level <n>] [--max-price <n>]
        [--currency any|exalted|chaos|divine|exalted_divine] [--rarity normal|magic|rare|unique]
        [--min-dps <n>] [--min-pdps <n>] [--min-edps <n>] [--min-armour <n>] [--min-evasion <n>]
        [--min-es <n>] [--min-spirit <n>] [--min-block <n>] [--sort price|dps|pdps|edps|ar|ev|es]
        [--status securable|available|online] [--limit <n>] [--league <name>] [--json]
      Search official PoE 2 Trade2 marketplace for matching upgrades.
  trade-stats <query> [--limit <n>] [--json]
      Search official Trade2 stat filter definitions.
  currency <query> [--league <name>] [--cache-only|--offline] [--force] [--limit <n>] [--json]
      Look up poe.ninja exchange price (Exalted / Chaos / Divine) for any currency or orb.
  wiki <query> [--limit <n>] [--json]
      Search poe2wiki.net for mechanics, items, skills, or gems.
  clipboard [--json]
      Read and parse the current Windows clipboard item (Ctrl+C).
  evaluate [--price] [--slot <name>] [--json]
      Compare the Ctrl+C item against your equipped slot (+ optional Trade2 price check).
  runes [--json]
      Analyze socketed Runes & Soul Cores and suggest tier upgrades / element swaps (0 network calls).
  plan-res [--budget <n>] [--currency <c>] [--slots <n>] [--no-runes] [--status ...] [--league <name>] [--json]
      Combine Rune swaps with an optimal multi-slot Trade2 upgrade bundle inside one total budget.
  triage [--price] [--json]
      Batch triage GGG OAuth backpack inventory into upgrades, price-checks, and vendor items.
  craft-check [--slot <slot>] [--no-trade] [--cache-only] [--league <name>] [--json]
      Compare crafting currency cost (poe.ninja) against Trade2 replacement floor price.
  session [--json]
      Analyze combat vs town/hideout time, maps/zones, death profile, and trade whispers.
  filter [--json]
      Read-only inspection of active loot filter status and local .filter files.
  status [--json]
      Show readiness of all standalone local, API, Trade2, Wiki, and OAuth providers.
  watch [--interval <sec>] [--auto-sync]
      Poll LatestClient.txt & local builds folder and refresh .runtime/live-state.json.
  hud [--port 8790] [--host 127.0.0.1]
      Start the live read-only local Companion Web HUD (SSE, 0 external dependencies).
  auth status [--verify] | login | draft-request [--email <addr>]
      Manage native GGG OAuth 2.1 + PKCE credentials (requires your own POE2_OAUTH_CLIENT_ID).`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWatch(
  config: CompanionConfig,
  { intervalSec = 5, autoSync = false }: { intervalSec?: number; autoSync?: boolean } = {},
): Promise<void> {
  console.log(
    `[poe2-state watch] Polling every ${intervalSec}s (league=${config.league}, autoSync=${autoSync})`,
  );
  let lastLogMtime = 0;
  let lastBuildSig = "";
  let lastChar: string | null = null;
  let lastZone: string | null = null;

  const stop = (): void => {
    console.log("\n[poe2-state watch] Stopped.");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (true) {
    const log = readLocalClientLog(config);
    const builds = discoverLocalBuilds(config);
    const buildSig = builds.map((b) => `${b.path}:${b.mtimeMs}`).join("|");
    const logChanged = log.ok && log.mtimeMs !== lastLogMtime;
    const buildChanged = buildSig !== lastBuildSig;

    if (logChanged || buildChanged) {
      if (log.ok) lastLogMtime = log.mtimeMs;
      lastBuildSig = buildSig;

      let charChanged = false;
      if (logChanged && log.ok) {
        const curChar = log.activeCharacter
          ? `${log.activeCharacter.name} (${log.activeCharacter.className || "?"} Lv ${log.activeCharacter.level ?? "?"})`
          : "unknown";
        const curZone = log.currentZone?.name || "unknown";
        charChanged = curChar !== lastChar;
        const zoneChanged = curZone !== lastZone;
        if (charChanged || zoneChanged) {
          console.log(
            `[${new Date().toISOString()}] char=${curChar} | zone=${curZone} | deaths=${log.totalDeaths}`,
          );
          lastChar = curChar;
          lastZone = curZone;
        }
      }
      const latestBuild = builds[0];
      if (buildChanged && latestBuild) {
        console.log(
          `[${new Date().toISOString()}] builds updated: latest=${latestBuild.name} (${latestBuild.kind})`,
        );
      }

      await buildUnifiedSnapshot(config, {
        includeEconomy: true,
        includeBuild: true,
        syncBuild: autoSync && (buildChanged || charChanged),
      });
    }

    await sleep(intervalSec * 1000);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const { positional, flags, multiFlags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0] ?? "snapshot";
  const asJson = Boolean(flags.json);

  if (cmd === "help" || flags.help) {
    printUsage();
    return;
  }

  if (cmd === "status") {
    const status = getProvidersStatus(config);
    if (asJson) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log(`### PoE 2 Companion Status (${config.league})`);
    for (const [key, info] of Object.entries(status) as Array<[string, ProviderStatusEntry]>) {
      console.log(`- ${info.ready ? "[OK]" : "[--]"} ${key}${info.note ? ` — ${info.note}` : ""}`);
    }
    return;
  }

  if (cmd === "clipboard") {
    const clip = readWindowsClipboardItem();
    if (asJson) {
      console.log(JSON.stringify(clip, null, 2));
    } else if (clip.isPoeItem && clip.item) {
      console.log(
        `${clip.item.rarity || "?"} ${clip.item.name ?? clip.item.baseType} (${clip.item.baseType || clip.item.itemClass || "?"}) ilvl ${clip.item.itemLevel ?? "?"}`,
      );
      if (clip.item.implicits.length) console.log("Implicits:", clip.item.implicits.join(" | "));
      if (clip.item.explicits.length) console.log("Mods:", clip.item.explicits.join(" | "));
    } else {
      console.error(clip.ok ? "Clipboard does not contain a PoE 2 item dump." : clip.error);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "evaluate") {
    const res = await evaluateClipboardItem(config, {
      checkPrice: Boolean(flags.price),
      slotOverride: typeof flags.slot === "string" ? flags.slot : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(formatItemEvaluationMarkdown(res));
      if (!res.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "runes") {
    const active = await loadActiveBuildWithPassives(config);
    const report = active
      ? optimizeRunes(active.build, active.analysis)
      : { ok: false as const, error: "No active build synced yet. Run `tools/poe2-state sync` first." };
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatRuneOptimizationMarkdown(report));
      if (!report.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "plan-res") {
    const rawStatus = typeof flags.status === "string" ? flags.status : "securable";
    if (!isTradeStatus(rawStatus)) {
      console.error(
        `Invalid --status "${rawStatus}". Expected one of: ${Array.from(VALID_TRADE_STATUSES).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const numFlag = (k: string): number | undefined => {
      const v = flags[k];
      if (typeof v !== "string") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const res = await planResistanceFix(config, {
      totalBudget: numFlag("budget") ?? 10,
      priceCurrency: typeof flags.currency === "string" ? flags.currency : "exalted",
      maxSlots: numFlag("slots") ?? 2,
      includeRuneSwaps: !flags["no-runes"],
      status: rawStatus,
      league: typeof flags.league === "string" ? flags.league : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(formatResistancePlanMarkdown(res));
      if (!res.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "triage") {
    const report = await evaluateInventory(config, {
      priceCheckTop: Boolean(flags.price),
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatInventoryTriageMarkdown(report));
      if (!report.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "craft-check") {
    const report = await estimateCraftVsBuy(config, {
      slot: typeof flags.slot === "string" ? flags.slot : undefined,
      compareTrade: !flags["no-trade"],
      cacheOnly: Boolean(flags["cache-only"] || flags.offline),
      league: typeof flags.league === "string" ? flags.league : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatCraftVsBuyMarkdown(report));
      if (!report.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "session") {
    const stats = readSessionStats(config);
    if (asJson) {
      console.log(JSON.stringify(stats, null, 2));
    } else {
      console.log(formatSessionStatsMarkdown(stats));
      if (!stats.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "filter") {
    const report = inspectLootFilter(config);
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatLootFilterMarkdown(report));
    }
    return;
  }

  if (cmd === "sync") {
    const rawSource = typeof flags.source === "string" ? flags.source : "auto";
    if (!isBuildSyncSource(rawSource)) {
      console.error(
        `Invalid --source "${rawSource}". Expected one of: ${Array.from(VALID_BUILD_SYNC_SOURCES).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const res = await syncCharacter(config, {
      charName: typeof flags.char === "string" ? flags.char : null,
      source: rawSource,
      force: Boolean(flags.force),
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.ok) {
      console.log(
        `Synced ${res.characterName} via ${res.providerUsed} (${res.cached ? "cached" : "fresh"}) from ${res.sourceRef}\n`,
      );
      console.log(formatBuildAnalysisMarkdown(res.build, res.analysis));
    } else {
      console.error(`Sync failed: ${res.error}`);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "analyze") {
    let active = await loadActiveBuildWithPassives(config);
    if (!active || flags.sync) {
      const synced = await syncCharacter(config, {
        charName: typeof flags.char === "string" ? flags.char : null,
        source: "auto",
        force: Boolean(flags.force),
      });
      if (!synced.ok) {
        console.error(`No active build available: ${synced.error}`);
        process.exitCode = 1;
        return;
      }
      active = {
        build: synced.build,
        analysis: synced.analysis,
        sourceRef: synced.sourceRef,
        syncedAt: synced.syncedAt,
      };
    }
    if (asJson) {
      console.log(JSON.stringify(active, null, 2));
    } else {
      console.log(formatBuildAnalysisMarkdown(active.build, active.analysis));
    }
    return;
  }

  if (cmd === "upgrades") {
    const rawStatus = typeof flags.status === "string" ? flags.status : "securable";
    if (!isTradeStatus(rawStatus)) {
      console.error(
        `Invalid --status "${rawStatus}". Expected one of: ${Array.from(VALID_TRADE_STATUSES).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const rawFocus = typeof flags.focus === "string" ? flags.focus : "auto";
    if (!isUpgradeFocus(rawFocus)) {
      console.error(
        `Invalid --focus "${rawFocus}". Expected one of: ${Array.from(VALID_UPGRADE_FOCUS).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const numFlag = (k: string): number | undefined => {
      const v = flags[k];
      if (typeof v !== "string") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const res = await findBuildUpgrades(config, {
      slot: typeof flags.slot === "string" ? flags.slot : undefined,
      focus: rawFocus,
      maxPrice: numFlag("max-price"),
      priceCurrency: typeof flags.currency === "string" ? flags.currency : undefined,
      status: rawStatus,
      league: typeof flags.league === "string" ? flags.league : undefined,
      limit: numFlag("limit") ?? 3,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(formatUpgradeSearchMarkdown(res));
      if (!res.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "history") {
    const limit = flags.limit !== undefined ? Number(flags.limit) : 10;
    const report = readBuildHistory(config, {
      charName: typeof flags.char === "string" ? flags.char : null,
      limit: Number.isFinite(limit) ? limit : 10,
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatBuildHistoryMarkdown(report));
      if (!report.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "characters") {
    const report = await listAvailableCharacters(config, {
      includeGggOAuth: Boolean(flags.oauth),
    });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatCharacterListMarkdown(report));
    }
    return;
  }

  if (cmd === "trade-stats") {
    const query = positional.slice(1).join(" ").trim();
    if (!query) {
      console.error("Usage: tools/poe2-state trade-stats <query>");
      process.exitCode = 1;
      return;
    }
    const limit = flags.limit !== undefined ? Number(flags.limit) : 10;
    const stats = await searchTradeStats(config, query, Number.isFinite(limit) ? limit : 10);
    if (asJson) {
      console.log(JSON.stringify(stats, null, 2));
    } else if (stats.length === 0) {
      console.log(`No Trade2 stats matched "${query}".`);
    } else {
      for (const s of stats) {
        console.log(`- \`${s.id}\` [${s.type}] — ${s.text}`);
      }
    }
    return;
  }

  if (cmd === "trade") {
    const rawStatus = typeof flags.status === "string" ? flags.status : "securable";
    if (!isTradeStatus(rawStatus)) {
      console.error(
        `Invalid --status "${rawStatus}". Expected one of: ${Array.from(VALID_TRADE_STATUSES).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const rawSort = typeof flags.sort === "string" ? flags.sort : "price";
    if (!isTradeSort(rawSort)) {
      console.error(
        `Invalid --sort "${rawSort}". Expected one of: ${Array.from(VALID_TRADE_SORTS).join(", ")}.`,
      );
      process.exitCode = 1;
      return;
    }
    const numFlag = (k: string): number | undefined => {
      const v = flags[k];
      if (typeof v !== "string") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };
    const stats = (multiFlags.stat ?? []).map(parseStatArg);
    const res = await searchTradeItems(config, {
      league: typeof flags.league === "string" ? flags.league : undefined,
      category: typeof flags.category === "string" ? flags.category : undefined,
      rarity: typeof flags.rarity === "string" ? flags.rarity : undefined,
      maxLevel: numFlag("max-level"),
      maxStr: numFlag("max-str"),
      maxDex: numFlag("max-dex"),
      maxInt: numFlag("max-int"),
      minDps: numFlag("min-dps"),
      minPdps: numFlag("min-pdps"),
      minEdps: numFlag("min-edps"),
      minArmour: numFlag("min-armour"),
      minEvasion: numFlag("min-evasion"),
      minEs: numFlag("min-es"),
      minSpirit: numFlag("min-spirit"),
      minBlock: numFlag("min-block"),
      maxPrice: numFlag("max-price"),
      priceCurrency: typeof flags.currency === "string" ? flags.currency : undefined,
      status: rawStatus,
      sort: rawSort,
      stats,
      limit: numFlag("limit"),
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(formatTradeResultsMarkdown(res));
      if (!res.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "currency") {
    const query = positional.slice(1).join(" ").trim();
    if (!query) {
      console.error("Usage: tools/poe2-state currency <query>");
      process.exitCode = 1;
      return;
    }
    const limit = flags.limit !== undefined ? Number(flags.limit) : 5;
    const res = await lookupCurrencyPrice(config, query, {
      league: typeof flags.league === "string" ? flags.league : undefined,
      cacheOnly: Boolean(flags["cache-only"] || flags.offline),
      force: Boolean(flags.force),
      limit: Number.isFinite(limit) ? limit : 5,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(formatCurrencyLookupMarkdown(res));
      if (!res.ok) process.exitCode = 1;
    }
    return;
  }

  if (cmd === "wiki") {
    const query = positional.slice(1).join(" ").trim();
    if (!query) {
      console.error("Usage: tools/poe2-state wiki <query>");
      process.exitCode = 1;
      return;
    }
    const limit = flags.limit !== undefined ? Number(flags.limit) : 3;
    const res = await searchPoe2Wiki(config, query, Number.isFinite(limit) ? limit : 3);
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (!res.ok) {
      console.error(`Wiki lookup failed: ${res.error}`);
      process.exitCode = 1;
    } else if (res.results.length === 0) {
      console.log(`No poe2wiki.net results for "${query}".`);
    } else {
      for (const item of res.results) {
        console.log(`- **${item.title}** — ${item.url}`);
        if (item.summary) console.log(`  ${item.summary}`);
      }
    }
    return;
  }

  if (cmd === "snapshot") {
    const snapshot = await buildUnifiedSnapshot(config, {
      includeEconomy: !flags["no-economy"],
      includeBuild: true,
      includeClipboard: Boolean(flags.clipboard),
      syncBuild: Boolean(flags.sync),
      charName: typeof flags.char === "string" ? flags.char : null,
      forceApi: Boolean(flags.force),
      forceSync: Boolean(flags.force),
      cacheOnly: Boolean(flags["cache-only"] || flags.offline),
    });
    if (asJson) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      console.log(formatSnapshotMarkdown(snapshot));
    }
    return;
  }

  if (cmd === "hud") {
    const portRaw = flags.port !== undefined ? Number(flags.port) : 8790;
    const port = Number.isFinite(portRaw) && portRaw >= 0 ? Math.trunc(portRaw) : 8790;
    const host = typeof flags.host === "string" && flags.host.trim() ? flags.host.trim() : "127.0.0.1";
    const running = await startHudServer(config, { host, port });
    console.log(`[poe2-state hud] Live Companion HUD running at ${running.url}`);
    console.log(
      `[poe2-state hud] 1-monitor Borderless tip: msedge --app=${running.url} (or chrome --app=${running.url})`,
    );
    await new Promise<void>((resolve) => {
      const stop = (): void => {
        console.log("\n[poe2-state hud] Stopping...");
        void running.close().finally(resolve);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }

  if (cmd === "watch") {
    const intervalSec = Math.max(1, Number(flags.interval || 5));
    await runWatch(config, { intervalSec, autoSync: Boolean(flags["auto-sync"]) });
    return;
  }

  if (cmd === "auth") {
    const sub = positional[1] ?? "status";
    if (sub === "status") {
      const status = getOAuthStatus(config);
      if (flags.verify && (status.tokenValid || status.canRefresh)) {
        const profile = await fetchGggProfile(config);
        console.log(JSON.stringify({ ...getOAuthStatus(config), profile }, null, 2));
        return;
      }
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    if (sub === "draft-request") {
      const draft = draftOAuthRequestEmail({
        contactEmail: typeof flags.email === "string" ? flags.email : "<your-email>",
        redirectUri: config.oauthRedirectUri,
      });
      if (asJson) {
        console.log(JSON.stringify(draft, null, 2));
      } else {
        console.log(`To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`);
      }
      return;
    }
    if (sub === "login") {
      const result = await startOAuthLogin(config);
      console.log(JSON.stringify(result.status, null, 2));
      return;
    }
    console.error(`Unknown auth subcommand: ${sub}`);
    process.exitCode = 1;
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printUsage();
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
