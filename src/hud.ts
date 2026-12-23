import http from "node:http";
import type { AddressInfo } from "node:net";
import { fetchLiveEconomy } from "./apis.ts";
import { evaluateClipboardItem } from "./evaluator.ts";
import { readBuildHistory } from "./history.ts";
import { readHudFeed } from "./http-cache.ts";
import { renderHudHtml } from "./hud-ui.ts";
import { readLocalClientLog } from "./local-client.ts";
import { optimizeRunes } from "./runes.ts";
import { readSessionStats } from "./session.ts";
import { loadActiveBuildWithPassives, syncCharacter } from "./sync.ts";
import type { CompanionConfig, HudStatePayload } from "./types.ts";

/**
 * Assemble a complete HUD state snapshot strictly from local files and cache (0 external HTTP calls).
 */
export async function buildHudState(config: CompanionConfig): Promise<HudStatePayload> {
  const [active, economyRes] = await Promise.all([
    loadActiveBuildWithPassives(config),
    fetchLiveEconomy(config, { league: config.league, cacheOnly: true }),
  ]);
  const log = readLocalClientLog(config);
  const session = readSessionStats(config);
  const feed = readHudFeed(config);

  let resistances: HudStatePayload["resistances"] = null;
  let vitals: HudStatePayload["vitals"] = null;
  let keystones: string[] = [];
  let warnings: string[] = [];
  let runes: HudStatePayload["runes"] = null;
  let historyDiff: HudStatePayload["historyDiff"] = null;

  if (active) {
    const rs = active.build.reportedStats;
    const gr = active.analysis.gearResistances;
    const hasSnapshotRes =
      rs?.FireResist !== undefined &&
      rs?.ColdResist !== undefined &&
      rs?.LightningResist !== undefined &&
      rs?.ChaosResist !== undefined;

    resistances = hasSnapshotRes
      ? {
          fire: rs.FireResist ?? 0,
          cold: rs.ColdResist ?? 0,
          lightning: rs.LightningResist ?? 0,
          chaos: rs.ChaosResist ?? 0,
          overcaps: {
            fire: rs.FireResistOverCap ?? 0,
            cold: rs.ColdResistOverCap ?? 0,
            lightning: rs.LightningResistOverCap ?? 0,
            chaos: rs.ChaosResistOverCap ?? 0,
          },
          source: "snapshot",
        }
      : {
          fire: gr.fire,
          cold: gr.cold,
          lightning: gr.lightning,
          chaos: gr.chaos,
          overcaps: { fire: 0, cold: 0, lightning: 0, chaos: 0 },
          source: "gear",
        };

    vitals = {
      life: rs?.Life ?? active.analysis.gearTotals.flatLife,
      es: rs?.EnergyShield ?? active.analysis.gearTotals.flatEnergyShield,
      mana: rs?.Mana ?? active.analysis.gearTotals.flatMana,
      spiritFree: rs?.SpiritUnreserved,
      spiritTotal: rs?.Spirit ?? (active.analysis.gearTotals.spirit || undefined),
      dps: rs?.TotalDPS ?? rs?.CombinedDPS,
      str: rs?.Str,
      reqStr: rs?.ReqStr,
      dex: rs?.Dex,
      reqDex: rs?.ReqDex,
      int: rs?.Int,
      reqInt: rs?.ReqInt,
    };

    keystones = (active.analysis.passives?.keystones ?? []).map((k) => k.name);
    warnings = active.analysis.warnings;
    runes = optimizeRunes(active.build, active.analysis);

    const hist = readBuildHistory(config, { charName: active.build.name, limit: 2 });
    if (hist.ok && hist.latestDiff) {
      historyDiff = hist.latestDiff;
    }
  }

  const economy: HudStatePayload["economy"] = economyRes.ok
    ? {
        primaryCurrency: economyRes.primaryCurrency,
        exaltedPerDivine:
          typeof economyRes.ratesPerPrimary.exalted === "number"
            ? Math.round(economyRes.ratesPerPrimary.exalted * 10) / 10
            : null,
        chaosPerDivine:
          typeof economyRes.ratesPerPrimary.chaos === "number"
            ? Math.round(economyRes.ratesPerPrimary.chaos * 10) / 10
            : null,
        source: economyRes.source,
      }
    : null;

  return {
    generatedAt: new Date().toISOString(),
    league: config.league,
    clientRunning: log.ok ? log.likelyRunning : false,
    logUpdatedSecAgo: log.ok ? log.secondsSinceUpdate : null,
    activeCharacter: active
      ? {
          name: active.build.name,
          className: active.build.className,
          ascendancy: active.build.ascendancy,
          level: active.build.level,
          source: active.build.source,
          syncedAt: active.syncedAt,
        }
      : null,
    resistances,
    vitals,
    keystones,
    warnings,
    runes,
    session,
    economy,
    historyDiff,
    feed,
  };
}

function stableSignature(payload: HudStatePayload): string {
  return JSON.stringify({
    ...payload,
    generatedAt: "",
    logUpdatedSecAgo: null,
  });
}

export interface RunningHudServer {
  host: string;
  port: number;
  url: string;
  server: http.Server;
  close: () => Promise<void>;
}

/**
 * Start the zero-dependency localhost Companion HUD HTTP + SSE server.
 */
export async function startHudServer(
  config: CompanionConfig,
  {
    host = "127.0.0.1",
    port = 8790,
    pollMs = 2000,
  }: { host?: string; port?: number; pollMs?: number } = {},
): Promise<RunningHudServer> {
  const html = renderHudHtml();
  const clients = new Set<http.ServerResponse>();
  let lastSig = "";

  const broadcastState = async (force = false): Promise<HudStatePayload> => {
    const state = await buildHudState(config);
    const sig = stableSignature(state);
    if (force || sig !== lastSig) {
      lastSig = sig;
      const chunk = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
      for (const client of clients) {
        try {
          client.write(chunk);
        } catch {
          clients.delete(client);
        }
      }
    }
    return state;
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    if (req.method === "GET" && urlPath === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && urlPath === "/api/state") {
      void buildHudState(config)
        .then((state) => {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(JSON.stringify(state, null, 2));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }

    if (req.method === "GET" && urlPath === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      clients.add(res);
      req.on("close", () => {
        clients.delete(res);
      });
      void buildHudState(config)
        .then((state) => {
          lastSig = stableSignature(state);
          res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
        })
        .catch(() => {
          // Ignore transient state error on initial SSE push.
        });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/evaluate-clipboard") {
      void evaluateClipboardItem(config, { checkPrice: false })
        .then(async (result) => {
          await broadcastState(true);
          res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/sync-clipboard") {
      void syncCharacter(config, { source: "clipboard" })
        .then(async (result) => {
          await broadcastState(true);
          res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
          res.end(JSON.stringify(result));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });

  const pollTimer = setInterval(() => {
    if (clients.size === 0) return;
    void broadcastState(false).catch(() => {});
  }, Math.max(500, pollMs));
  pollTimer.unref();

  const heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      try {
        client.write(": ping\n\n");
      } catch {
        clients.delete(client);
      }
    }
  }, 25_000);
  heartbeatTimer.unref();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  const actualPort = addr?.port ?? port;
  const url = `http://${host}:${actualPort}`;

  return {
    host,
    port: actualPort,
    url,
    server,
    close: async () => {
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      for (const client of clients) {
        try {
          client.end();
        } catch {}
      }
      clients.clear();
      if (typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
