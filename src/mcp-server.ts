#!/usr/bin/env node
import readline from "node:readline";
import {
  draftOAuthRequestEmail,
  formatCurrencyLookupMarkdown,
  lookupCurrencyPrice,
  searchPoe2Wiki,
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
import {
  formatBuildHistoryMarkdown,
  readBuildHistory,
} from "./history.ts";
import {
  formatLootFilterMarkdown,
  inspectLootFilter,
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
  TradeListingStatus,
  TradeSortField,
  TradeStatFilterInput,
  UpgradeFocus,
} from "./types.ts";

const PROTOCOL_VERSION = "2024-11-05";
const VALID_UPGRADE_FOCUS: ReadonlySet<UpgradeFocus> = new Set([
  "auto",
  "resistances",
  "life",
  "es",
  "dps",
]);

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
}

interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: McpPromptArgument[];
}

const PROMPTS: McpPromptDefinition[] = [
  {
    name: "fix-resistances",
    description:
      "Inspect the active build's resistance/empty-slot gaps and search official Trade2 for affordable upgrades.",
    arguments: [
      { name: "budget", description: "Max price per item (e.g. 5 or 15).", required: false },
      { name: "currency", description: "Price currency (exalted, chaos, divine).", required: false },
    ],
  },
  {
    name: "evaluate-drop",
    description:
      "Evaluate the item currently copied with Ctrl+C against the equipped slot (+ optional Trade2 price check).",
    arguments: [
      { name: "checkPrice", description: "Set to 'true' to also check Trade2 prices.", required: false },
    ],
  },
  {
    name: "session-recap",
    description:
      "Summarize the current play session: combat vs town/hideout time, maps/zones cleared, deaths, and level-ups.",
    arguments: [],
  },
  {
    name: "upgrade-slot",
    description:
      "Analyze a specific equipment slot on the active build and search Trade2 for concrete upgrades.",
    arguments: [
      { name: "slot", description: "Target slot (e.g. Helmet, Boots, Gloves, Ring, Amulet).", required: true },
      { name: "budget", description: "Max price per item.", required: false },
      { name: "currency", description: "Price currency (exalted, chaos, divine).", required: false },
    ],
  },
];

const RESOURCES: McpResourceDefinition[] = [
  {
    uri: "poe2://live-state",
    name: "PoE 2 Live Game State (Cache-First)",
    description:
      "Cache-first local PoE 2 snapshot combining fresh LatestClient.txt/Client.txt telemetry, game config, locally cached economy/meta/leagues, and active build summary with 0 network calls.",
    mimeType: "application/json",
  },
  {
    uri: "poe2://active-build",
    name: "Active Character Build Analysis (Markdown)",
    description:
      "Native Markdown build analysis from .runtime/active-build.json (gear resistances, flat totals, empty slots, warnings, equipped items, skills) with 0 network calls.",
    mimeType: "text/markdown",
  },
  {
    uri: "poe2://active-build.json",
    name: "Active Character Build Analysis (JSON)",
    description:
      "Full structured character build model and analysis from .runtime/active-build.json with 0 network calls.",
    mimeType: "application/json",
  },
  {
    uri: "poe2://status",
    name: "Companion Status & Local Cache Inventory",
    description:
      "Readiness of standalone local, Trade2, Wiki, public API, and OAuth providers plus cached disk files with ages and sizes (0 network calls).",
    mimeType: "application/json",
  },
  {
    uri: "poe2://session-stats",
    name: "Session & Map Run Analytics",
    description:
      "Local zone/map session telemetry parsed from LatestClient.txt/Client.txt (durations, hideout %, deaths, level-ups, whispers) with 0 network calls.",
    mimeType: "application/json",
  },
  {
    uri: "poe2://build-history",
    name: "Build Progression History",
    description:
      "Timestamped character snapshots and latest upgrade diff from .runtime/history/ (0 network calls).",
    mimeType: "application/json",
  },
];

const TOOLS: McpToolDefinition[] = [
  {
    name: "get_live_game_state",
    description:
      "Return a unified live Path of Exile 2 snapshot combining local Windows client logs (LatestClient.txt/Client.txt), loot filter/config, active trade2 leagues, live poe.ninja economy/meta, and active build summary.",
    inputSchema: {
      type: "object",
      properties: {
        includeEconomy: { type: "boolean", default: true },
        includeBuild: { type: "boolean", default: true },
        includeClipboard: { type: "boolean", default: false },
        syncBuild: { type: "boolean", default: false },
        charName: { type: "string" },
        forceApi: { type: "boolean", default: false },
        cacheOnly: {
          type: "boolean",
          default: false,
          description: "Serve economy/meta/leagues strictly from local disk cache (0 network calls).",
        },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sync_active_character",
    description:
      "Sync the active PoE 2 character natively using GGG OAuth 2.1 (when configured), local exported .xml fallback, or a build share code in the Windows clipboard.",
    inputSchema: {
      type: "object",
      properties: {
        charName: { type: "string" },
        source: {
          type: "string",
          enum: ["auto", "ggg-oauth", "local-xml", "clipboard"],
          default: "auto",
        },
        force: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "analyze_character_build",
    description:
      "Analyze the active character build natively (gear resistance totals, flat life/ES/mana/attribute/MS/Spirit sums, empty core slots, warnings, equipped items, and skill groups).",
    inputSchema: {
      type: "object",
      properties: {
        syncIfMissing: { type: "boolean", default: true },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_trade_items",
    description:
      "Search the official Path of Exile 2 Trade2 marketplace for gear upgrades (e.g. boots with Fire Resistance under level/price caps). Respects X-Rate-Limit-* headers.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description: "Item slot or Trade2 category (e.g. boots, helmet, chest, gloves, ring, amulet, belt, staff, wand, shield, armour.boots).",
        },
        stats: {
          type: "array",
          description: "Stat filters (either natural text like 'fire resistance' or Trade2 stat id).",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              text: { type: "string" },
              min: { type: "number" },
              max: { type: "number" },
            },
            additionalProperties: false,
          },
        },
        rarity: { type: "string" },
        maxLevel: { type: "number" },
        maxStr: { type: "number" },
        maxDex: { type: "number" },
        maxInt: { type: "number" },
        minDps: { type: "number", description: "Minimum total weapon DPS." },
        minPdps: { type: "number", description: "Minimum weapon physical DPS (pDPS)." },
        minEdps: { type: "number", description: "Minimum weapon elemental DPS (eDPS)." },
        minArmour: { type: "number", description: "Minimum total Armour." },
        minEvasion: { type: "number", description: "Minimum total Evasion Rating." },
        minEs: { type: "number", description: "Minimum total Energy Shield." },
        minSpirit: { type: "number", description: "Minimum Spirit." },
        minBlock: { type: "number", description: "Minimum Block Chance (%)." },
        maxPrice: { type: "number" },
        priceCurrency: {
          type: "string",
          description:
            "Currency filter ('any' / omitted for relative cross-currency pricing, or 'exalted', 'chaos', 'divine', 'exalted_divine').",
        },
        status: { type: "string", enum: ["securable", "available", "online"], default: "securable" },
        sort: {
          type: "string",
          enum: ["price", "dps", "pdps", "edps", "ar", "ev", "es"],
          default: "price",
        },
        league: { type: "string" },
        limit: { type: "number", default: 5 },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_trade_stats",
    description:
      "Search official PoE 2 Trade2 stat filter definitions (cached locally) to find exact stat IDs for search_trade_items.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", default: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "read_windows_clipboard_item",
    description:
      "Read the native Windows clipboard from WSL (Ctrl+C in PoE 2) and return parsed item structure (class, rarity, name, base, ilvl, quality, sockets, mods).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "evaluate_clipboard_item",
    description:
      "Compare the Ctrl+C item on the Windows clipboard against the matching equipped slot in the active build (resistance/life/ES/MS/attribute deltas) and optionally price-check it on Trade2.",
    inputSchema: {
      type: "object",
      properties: {
        checkPrice: {
          type: "boolean",
          default: false,
          description: "If true, query official Trade2 for comparable listings or Unique prices.",
        },
        slotOverride: { type: "string" },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_session_stats",
    description:
      "Analyze the current PoE 2 session from LatestClient.txt/Client.txt (combat vs town/hideout %, maps/zones run, average durations, deaths, level-ups, whispers) with 0 network calls.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "inspect_loot_filter",
    description:
      "Read-only inspection of the active PoE 2 loot filter (account-synced or local .filter), load status, and local filter file age/version hints (0 network calls, never modifies game files).",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "lookup_poe2_wiki",
    description:
      "Search poe2wiki.net for Path of Exile 2 mechanics, items, skills, or currencies (cached locally, with infobox fallback).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", default: 3 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "lookup_currency_price",
    description:
      "Look up current poe.ninja exchange price (in Exalted, Chaos, and Divine) for any specific PoE 2 currency/orb/fragment (cached locally).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Currency name or id (e.g. 'greater jeweller', 'divine', 'chaos')." },
        league: { type: "string" },
        cacheOnly: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        limit: { type: "number", default: 5 },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_companion_status",
    description:
      "Inspect readiness of all standalone local, Trade2, Wiki, public economy/meta, and GGG OAuth 2.1 + PKCE providers.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "find_upgrades",
    description:
      "Build-aware Trade2 upgrade finder: reads active-build.json gaps, level/attribute caps, and keystones (CI, Iron Reflexes), runs Official Trade2 search (with relaxed fallback), and ranks the TOP 3 upgrades by net build utility.",
    inputSchema: {
      type: "object",
      properties: {
        slot: {
          type: "string",
          description: "Optional target slot (e.g. Boots, Helmet, Body Armour, Gloves, Belt, Amulet, Ring, Weapon 1). Auto-selects the weakest/empty slot if omitted.",
        },
        focus: {
          type: "string",
          enum: ["auto", "resistances", "life", "es", "dps"],
          default: "auto",
        },
        maxPrice: { type: "number" },
        priceCurrency: {
          type: "string",
          description: "Currency ('any'/omitted for relative pricing, or 'exalted', 'chaos', 'divine').",
        },
        status: { type: "string", enum: ["securable", "available", "online"], default: "securable" },
        league: { type: "string" },
        limit: { type: "number", default: 3 },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_build_history",
    description:
      "Read timestamped character progression snapshots and the latest upgrade diff (Lv, passives, Life, DPS, resistances, changed slots, added/removed Keystones) from .runtime/history/ (0 network calls).",
    inputSchema: {
      type: "object",
      properties: {
        charName: { type: "string" },
        limit: { type: "number", default: 10 },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_characters",
    description:
      "List discovered PoE 2 characters across active-build.json, Client.txt, local XML exports, history, and optionally live GGG OAuth GET /character/poe2.",
    inputSchema: {
      type: "object",
      properties: {
        includeGggOAuth: { type: "boolean", default: false },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "optimize_runes",
    description:
      "Analyze socketed Runes & Soul Cores on the active build (0 network calls) and recommend tier upgrades (Lesser/Normal -> Greater), element swaps from overcapped resistances, weapon Iron Rune upgrades, and Chaos Soul Core notes.",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "plan_resistance_fix",
    description:
      "Multi-slot resistance & budget planner: combines free Rune upgrades/swaps with an optimal 1-2 slot Trade2 upgrade bundle inside a single total budget to cap Fire/Cold/Lightning resistances.",
    inputSchema: {
      type: "object",
      properties: {
        totalBudget: { type: "number", default: 10 },
        priceCurrency: { type: "string", default: "exalted" },
        maxSlots: { type: "number", default: 2 },
        slots: { type: "array", items: { type: "string" } },
        includeRuneSwaps: { type: "boolean", default: true },
        status: { type: "string", enum: ["securable", "available", "online"], default: "securable" },
        league: { type: "string" },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "evaluate_inventory",
    description:
      "Batch triage GGG OAuth backpack inventory (`build.inventory`) or an array of raw Ctrl+C item dumps into Potential Upgrades, Worth Price-Checking, and Likely Vendor.",
    inputSchema: {
      type: "object",
      properties: {
        rawItems: {
          type: "array",
          items: { type: "string" },
          description: "Optional raw Ctrl+C item dumps when GGG OAuth inventory is unavailable.",
        },
        priceCheckTop: { type: "boolean", default: false },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "estimate_craft_vs_buy",
    description:
      "Compare crafting currency costs (quality orbs, Artificer's Orb, Exalted slams via cached poe.ninja prices) against official Trade2 replacement floor price for an equipped slot or Ctrl+C item.",
    inputSchema: {
      type: "object",
      properties: {
        slot: { type: "string", description: "Equipped slot in active build (e.g. 'Weapon 1', 'Helmet'). Uses Windows clipboard if omitted." },
        rawText: { type: "string", description: "Optional raw Ctrl+C item dump." },
        compareTrade: { type: "boolean", default: true },
        cacheOnly: { type: "boolean", default: false },
        league: { type: "string" },
        format: { type: "string", enum: ["markdown", "json"], default: "markdown" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "draft_ggg_oauth_request",
    description:
      "Generate a ready-to-send email draft for oauth@grindinggear.com requesting an OAuth 2.1 Public Client (PKCE) for the free, open-source, standalone PoE2 AI Companion tool.",
    inputSchema: {
      type: "object",
      properties: {
        appName: { type: "string", default: "PoE2 AI Companion" },
        contactEmail: { type: "string", default: "<your-email>" },
      },
      additionalProperties: false,
    },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asSyncSource(value: unknown): BuildSyncSource {
  if (typeof value === "string" && VALID_BUILD_SYNC_SOURCES.has(value as BuildSyncSource)) {
    return value as BuildSyncSource;
  }
  return "auto";
}

function asTradeStatus(value: unknown): TradeListingStatus {
  if (typeof value === "string" && VALID_TRADE_STATUSES.has(value as TradeListingStatus)) {
    return value as TradeListingStatus;
  }
  return "securable";
}

function asTradeSort(value: unknown): TradeSortField | undefined {
  if (typeof value === "string" && VALID_TRADE_SORTS.has(value as TradeSortField)) {
    return value as TradeSortField;
  }
  return undefined;
}

function asUpgradeFocus(value: unknown): UpgradeFocus {
  if (typeof value === "string" && VALID_UPGRADE_FOCUS.has(value as UpgradeFocus)) {
    return value as UpgradeFocus;
  }
  return "auto";
}

function asStatFilters(value: unknown): TradeStatFilterInput[] {
  if (!Array.isArray(value)) return [];
  const out: TradeStatFilterInput[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    const id = asString(rec.id);
    const text = asString(rec.text);
    if (!id && !text) continue;
    out.push({
      id,
      text,
      min: asNumber(rec.min),
      max: asNumber(rec.max),
    });
  }
  return out;
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id: JsonRpcId, result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id: JsonRpcId, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function callTool(
  config: CompanionConfig,
  name: string | undefined,
  args: Record<string, unknown> = {},
): Promise<McpToolCallResult> {
  switch (name) {
    case "get_live_game_state": {
      const snapshot = await buildUnifiedSnapshot(config, {
        includeEconomy: asBoolean(args.includeEconomy, true),
        includeBuild: asBoolean(args.includeBuild, true),
        includeClipboard: asBoolean(args.includeClipboard, false),
        syncBuild: asBoolean(args.syncBuild, false),
        charName: asString(args.charName) || null,
        forceApi: asBoolean(args.forceApi, false),
        cacheOnly: asBoolean(args.cacheOnly, false),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(snapshot, null, 2)
          : formatSnapshotMarkdown(snapshot);
      return { content: [{ type: "text", text }], isError: false };
    }
    case "sync_active_character": {
      const res = await syncCharacter(config, {
        charName: asString(args.charName) || null,
        source: asSyncSource(args.source),
        force: asBoolean(args.force, false),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        isError: !res.ok,
      };
    }
    case "analyze_character_build": {
      let active = await loadActiveBuildWithPassives(config);
      if (!active && asBoolean(args.syncIfMissing, true)) {
        const synced = await syncCharacter(config, { source: "auto" });
        if (!synced.ok) {
          return {
            content: [{ type: "text", text: `No active build available: ${synced.error}` }],
            isError: true,
          };
        }
        active = {
          build: synced.build,
          analysis: synced.analysis,
          sourceRef: synced.sourceRef,
          syncedAt: synced.syncedAt,
        };
      }
      if (!active) {
        return {
          content: [{ type: "text", text: "No active build loaded. Call sync_active_character first." }],
          isError: true,
        };
      }
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(active, null, 2)
          : formatBuildAnalysisMarkdown(active.build, active.analysis);
      return { content: [{ type: "text", text }], isError: false };
    }
    case "search_trade_items": {
      const res = await searchTradeItems(config, {
        league: asString(args.league),
        category: asString(args.category),
        rarity: asString(args.rarity),
        maxLevel: asNumber(args.maxLevel),
        maxStr: asNumber(args.maxStr),
        maxDex: asNumber(args.maxDex),
        maxInt: asNumber(args.maxInt),
        minDps: asNumber(args.minDps),
        minPdps: asNumber(args.minPdps),
        minEdps: asNumber(args.minEdps),
        minArmour: asNumber(args.minArmour),
        minEvasion: asNumber(args.minEvasion),
        minEs: asNumber(args.minEs),
        minSpirit: asNumber(args.minSpirit),
        minBlock: asNumber(args.minBlock),
        maxPrice: asNumber(args.maxPrice),
        priceCurrency: asString(args.priceCurrency),
        status: asTradeStatus(args.status),
        sort: asTradeSort(args.sort),
        stats: asStatFilters(args.stats),
        limit: asNumber(args.limit),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(res, null, 2)
          : formatTradeResultsMarkdown(res);
      return { content: [{ type: "text", text }], isError: !res.ok };
    }
    case "search_trade_stats": {
      const query = asString(args.query) ?? "";
      const stats = await searchTradeStats(config, query, asNumber(args.limit) ?? 10);
      return {
        content: [{ type: "text", text: JSON.stringify(stats, null, 2) }],
        isError: false,
      };
    }
    case "read_windows_clipboard_item": {
      const clip = readWindowsClipboardItem();
      return {
        content: [{ type: "text", text: JSON.stringify(clip, null, 2) }],
        isError: !clip.ok,
      };
    }
    case "evaluate_clipboard_item": {
      const res = await evaluateClipboardItem(config, {
        checkPrice: asBoolean(args.checkPrice, false),
        slotOverride: asString(args.slotOverride),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(res, null, 2)
          : formatItemEvaluationMarkdown(res);
      return { content: [{ type: "text", text }], isError: !res.ok };
    }
    case "get_session_stats": {
      const stats = readSessionStats(config);
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(stats, null, 2)
          : formatSessionStatsMarkdown(stats);
      return { content: [{ type: "text", text }], isError: !stats.ok };
    }
    case "inspect_loot_filter": {
      const report = inspectLootFilter(config);
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatLootFilterMarkdown(report);
      return { content: [{ type: "text", text }], isError: false };
    }
    case "lookup_poe2_wiki": {
      const query = asString(args.query) ?? "";
      const res = await searchPoe2Wiki(config, query, asNumber(args.limit) ?? 3);
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        isError: !res.ok,
      };
    }
    case "lookup_currency_price": {
      const query = asString(args.query) ?? "";
      const res = await lookupCurrencyPrice(config, query, {
        league: asString(args.league),
        cacheOnly: asBoolean(args.cacheOnly, false),
        force: asBoolean(args.force, false),
        limit: asNumber(args.limit) ?? 5,
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(res, null, 2)
          : formatCurrencyLookupMarkdown(res);
      return { content: [{ type: "text", text }], isError: !res.ok };
    }
    case "get_companion_status": {
      const status = getProvidersStatus(config);
      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        isError: false,
      };
    }
    case "find_upgrades": {
      const res = await findBuildUpgrades(config, {
        slot: asString(args.slot),
        focus: asUpgradeFocus(args.focus),
        maxPrice: asNumber(args.maxPrice),
        priceCurrency: asString(args.priceCurrency),
        status: asTradeStatus(args.status),
        league: asString(args.league),
        limit: asNumber(args.limit) ?? 3,
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(res, null, 2)
          : formatUpgradeSearchMarkdown(res);
      return { content: [{ type: "text", text }], isError: !res.ok };
    }
    case "get_build_history": {
      const report = readBuildHistory(config, {
        charName: asString(args.charName) || null,
        limit: asNumber(args.limit) ?? 10,
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatBuildHistoryMarkdown(report);
      return { content: [{ type: "text", text }], isError: !report.ok };
    }
    case "list_characters": {
      const report = await listAvailableCharacters(config, {
        includeGggOAuth: asBoolean(args.includeGggOAuth, false),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatCharacterListMarkdown(report);
      return { content: [{ type: "text", text }], isError: false };
    }
    case "optimize_runes": {
      const active = await loadActiveBuildWithPassives(config);
      const report = active
        ? optimizeRunes(active.build, active.analysis)
        : { ok: false as const, error: "No active build synced yet. Run `sync_active_character` first." };
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatRuneOptimizationMarkdown(report);
      return { content: [{ type: "text", text }], isError: !report.ok };
    }
    case "plan_resistance_fix": {
      const slots = Array.isArray(args.slots)
        ? args.slots.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : undefined;
      const res = await planResistanceFix(config, {
        totalBudget: asNumber(args.totalBudget),
        priceCurrency: asString(args.priceCurrency),
        maxSlots: asNumber(args.maxSlots),
        slots,
        includeRuneSwaps: asBoolean(args.includeRuneSwaps, true),
        status: asTradeStatus(args.status),
        league: asString(args.league),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(res, null, 2)
          : formatResistancePlanMarkdown(res);
      return { content: [{ type: "text", text }], isError: !res.ok };
    }
    case "evaluate_inventory": {
      const rawItems = Array.isArray(args.rawItems)
        ? args.rawItems.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : undefined;
      const report = await evaluateInventory(config, {
        rawItems,
        priceCheckTop: asBoolean(args.priceCheckTop, false),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatInventoryTriageMarkdown(report);
      return { content: [{ type: "text", text }], isError: !report.ok };
    }
    case "estimate_craft_vs_buy": {
      const report = await estimateCraftVsBuy(config, {
        slot: asString(args.slot),
        rawText: asString(args.rawText),
        compareTrade: asBoolean(args.compareTrade, true),
        cacheOnly: asBoolean(args.cacheOnly, false),
        league: asString(args.league),
      });
      const text =
        asString(args.format) === "json"
          ? JSON.stringify(report, null, 2)
          : formatCraftVsBuyMarkdown(report);
      return { content: [{ type: "text", text }], isError: !report.ok };
    }
    case "draft_ggg_oauth_request": {
      const draft = draftOAuthRequestEmail({
        appName: asString(args.appName) || "PoE2 AI Companion",
        contactEmail: asString(args.contactEmail) || "<your-email>",
        redirectUri: config.oauthRedirectUri,
      });
      const text = `To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`;
      return { content: [{ type: "text", text }], isError: false };
    }
    default:
      throw new Error(`Unknown tool: ${String(name)}`);
  }
}

async function readResource(
  config: CompanionConfig,
  uri: string | undefined,
): Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> } | null> {
  if (uri === "poe2://live-state") {
    const snapshot = await buildUnifiedSnapshot(config, {
      includeEconomy: true,
      includeBuild: true,
      syncBuild: false,
      cacheOnly: true,
    });
    return {
      contents: [
        { uri, mimeType: "application/json", text: JSON.stringify(snapshot, null, 2) },
      ],
    };
  }

  if (uri === "poe2://active-build" || uri === "poe2://active-build.json") {
    let active = await loadActiveBuildWithPassives(config);
    if (!active) {
      const localOnly = await syncCharacter(config, { source: "local-xml" });
      if (localOnly.ok) {
        active = {
          build: localOnly.build,
          analysis: localOnly.analysis,
          sourceRef: localOnly.sourceRef,
          syncedAt: localOnly.syncedAt,
        };
      }
    }
    if (uri === "poe2://active-build") {
      const text = active
        ? formatBuildAnalysisMarkdown(active.build, active.analysis)
        : "No active build synced yet. Call `sync_active_character` (clipboard, local-xml, or ggg-oauth) first.";
      return { contents: [{ uri, mimeType: "text/markdown", text }] };
    }
    const payload = active
      ? { ok: true, ...active }
      : { ok: false, error: "No active build synced yet." };
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) }],
    };
  }

  if (uri === "poe2://status") {
    const status = getProvidersStatus(config);
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(status, null, 2) }],
    };
  }

  if (uri === "poe2://session-stats") {
    const stats = readSessionStats(config);
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(stats, null, 2) }],
    };
  }

  if (uri === "poe2://build-history") {
    const report = readBuildHistory(config);
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(report, null, 2) }],
    };
  }

  return null;
}

function getPromptMessages(
  name: string | undefined,
  args: Record<string, unknown>,
): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } | null {
  const budget = asString(args.budget) || "5";
  const currency = asString(args.currency) || "exalted";

  switch (name) {
    case "fix-resistances":
      return {
        description: "Find affordable Trade2 upgrades to fix resistance and empty-slot gaps.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `First call \`optimize_runes\` (0 network calls) to see free Rune tier upgrades/swaps, then call \`plan_resistance_fix\` (totalBudget: ${budget}, priceCurrency: "${currency}", maxSlots: 2, status: "securable") to combine Rune adjustments with affordable Trade2 upgrades that reach the 75% elemental resistance cap.`,
            },
          },
        ],
      };
    case "evaluate-drop": {
      const checkPrice = asString(args.checkPrice) === "true";
      return {
        description: "Evaluate the Ctrl+C item against the equipped slot.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Call \`evaluate_clipboard_item\` (checkPrice: ${checkPrice}) on my copied PoE 2 item, compare it honestly against my currently equipped slot (life, resistances, MS, Spirit, attributes), and advise whether to equip, stash, or skip it.`,
            },
          },
        ],
      };
    }
    case "session-recap":
      return {
        description: "Summarize current PoE 2 session and map-run statistics.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "Read `poe2://session-stats` and `poe2://live-state` (both 0 network calls) and give a concise recap of active character, zone/maps cleared, combat vs town/hideout %, deaths & death profile/risk hints, level-ups, and trade whisper summary.",
            },
          },
        ],
      };
    case "upgrade-slot": {
      const slot = asString(args.slot) || "Boots";
      return {
        description: `Search Trade2 upgrades for ${slot}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read \`poe2://active-build\`, inspect my current **${slot}** slot and weakest build stats, then call \`find_upgrades\` for slot "${slot}" (status: "securable", maxPrice: ${budget}, priceCurrency: "${currency}", limit: 3). Explain the TOP 3 trade-offs honestly.`,
            },
          },
        ],
      };
    }
    default:
      return null;
  }
}

async function handleRequest(msg: JsonRpcRequest): Promise<void> {
  const { id, method, params } = msg;
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }
  if (id === undefined || id === null) {
    return;
  }
  try {
    if (method === "initialize") {
      sendResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: { name: "poe2-companion", version: "0.5.0" },
      });
      return;
    }
    if (method === "ping") {
      sendResult(id, {});
      return;
    }
    if (method === "tools/list") {
      sendResult(id, { tools: TOOLS });
      return;
    }
    if (method === "tools/call") {
      const toolName = asString(params?.name);
      const toolArgs = asRecord(params?.arguments);
      const config = loadConfig();
      const out = await callTool(config, toolName, toolArgs);
      sendResult(id, out);
      return;
    }
    if (method === "resources/list") {
      sendResult(id, { resources: RESOURCES });
      return;
    }
    if (method === "resources/read") {
      const uri = asString(params?.uri);
      const config = loadConfig();
      const result = await readResource(config, uri);
      if (!result) {
        sendError(id, -32002, `Resource not found: ${String(uri)}`);
        return;
      }
      sendResult(id, result);
      return;
    }
    if (method === "prompts/list") {
      sendResult(id, { prompts: PROMPTS });
      return;
    }
    if (method === "prompts/get") {
      const promptName = asString(params?.name);
      const promptArgs = asRecord(params?.arguments);
      const result = getPromptMessages(promptName, promptArgs);
      if (!result) {
        sendError(id, -32602, `Prompt not found: ${String(promptName)}`);
        return;
      }
      sendResult(id, result);
      return;
    }
    sendError(id, -32601, `Method not found: ${String(method)}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

let requestQueue: Promise<void> = Promise.resolve();
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: JsonRpcRequest;
  try {
    parsed = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    sendError(null, -32700, "Parse error");
    return;
  }
  requestQueue = requestQueue
    .then(() => handleRequest(parsed))
    .catch((err: unknown) => {
      console.error("Request error:", err);
    });
});
console.error("poe2-companion MCP server started (stdio transport)");
