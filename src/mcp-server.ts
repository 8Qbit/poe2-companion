#!/usr/bin/env node
import readline from "node:readline";
import { draftOAuthRequestEmail, searchPoe2Wiki } from "./apis.ts";
import { formatBuildAnalysisMarkdown } from "./character.ts";
import { loadConfig } from "./config.ts";
import { readWindowsClipboardItem } from "./local-client.ts";
import {
  buildUnifiedSnapshot,
  formatSnapshotMarkdown,
  getProvidersStatus,
  readActiveBuild,
  syncCharacter,
} from "./sync.ts";
import { formatTradeResultsMarkdown, searchTradeItems, searchTradeStats } from "./trade.ts";
import type {
  BuildSyncSource,
  CompanionConfig,
  TradeListingStatus,
  TradeStatFilterInput,
} from "./types.ts";

const PROTOCOL_VERSION = "2024-11-05";

const VALID_SOURCES: ReadonlySet<BuildSyncSource> = new Set([
  "auto",
  "ggg-oauth",
  "local-xml",
  "clipboard",
]);

const VALID_TRADE_STATUS: ReadonlySet<TradeListingStatus> = new Set([
  "securable",
  "available",
  "online",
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
        maxPrice: { type: "number" },
        priceCurrency: { type: "string", default: "exalted" },
        status: { type: "string", enum: ["securable", "available", "online"], default: "securable" },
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
    name: "lookup_poe2_wiki",
    description:
      "Search poe2wiki.net for Path of Exile 2 mechanics, items, skills, resistances, or currencies (cached locally).",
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
  if (typeof value === "string" && VALID_SOURCES.has(value as BuildSyncSource)) {
    return value as BuildSyncSource;
  }
  return "auto";
}

function asTradeStatus(value: unknown): TradeListingStatus {
  if (typeof value === "string" && VALID_TRADE_STATUS.has(value as TradeListingStatus)) {
    return value as TradeListingStatus;
  }
  return "securable";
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
      let active = readActiveBuild(config);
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
        maxPrice: asNumber(args.maxPrice),
        priceCurrency: asString(args.priceCurrency),
        status: asTradeStatus(args.status),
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
    case "lookup_poe2_wiki": {
      const query = asString(args.query) ?? "";
      const res = await searchPoe2Wiki(config, query, asNumber(args.limit) ?? 3);
      return {
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        isError: !res.ok,
      };
    }
    case "get_companion_status": {
      const status = getProvidersStatus(config);
      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        isError: false,
      };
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
    let active = readActiveBuild(config);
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

  return null;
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
        },
        serverInfo: { name: "poe2-companion", version: "0.3.0" },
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
