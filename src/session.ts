import {
  ACT_SCENE_RE,
  IGNORED_SCENES,
  RE_CONNECTED,
  RE_DEATH,
  RE_GEN_AREA,
  RE_LEVEL_UP,
  RE_LOG_LINE,
  RE_SCENE,
  RE_WHISPER,
  readClientLogRaw,
} from "./local-client.ts";
import { readActiveBuild } from "./sync.ts";
import type {
  CompanionConfig,
  LevelUpEvent,
  ParsedTradeWhisper,
  SessionCharacter,
  SessionDeathProfile,
  SessionStats,
  SessionTradeSummary,
  SessionZoneRun,
  WhisperEvent,
  ZoneCategory,
  ZoneDeathStat,
} from "./types.ts";

const TOWN_NAMES = new Set([
  "clearfell encampment",
  "the ardura caravan",
  "ziggurat encampment",
  "the ziggurat refuge",
  "kingsmarch",
  "the rogue harbour",
]);

interface OpenRun {
  name: string;
  areaCode: string | null;
  areaLevel: number | null;
  category: ZoneCategory;
  startedAt: string;
  startedMs: number;
  deaths: number;
  levelUps: number;
}

export function parseLogTimestampMs(timestamp: string): number {
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(timestamp);
  if (!m) return Date.now();
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  ).getTime();
}

export function classifyZone(
  name: string,
  areaCode: string | null,
  areaLevel: number | null,
): ZoneCategory {
  const nameLower = name.toLowerCase();
  const codeLower = (areaCode ?? "").toLowerCase();
  if (nameLower.includes("hideout") || codeLower.includes("hideout")) {
    return "hideout";
  }
  if (codeLower.includes("town") || TOWN_NAMES.has(nameLower)) {
    return "town";
  }
  if (/^map/i.test(areaCode ?? "") || (areaLevel !== null && areaLevel >= 65)) {
    return "map";
  }
  return "combat";
}

function normalizeTradeCurrency(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "ex" || lower.startsWith("exalted")) return "exalted";
  if (lower === "c" || lower.startsWith("chaos")) return "chaos";
  if (lower === "div" || lower.startsWith("divine")) return "divine";
  if (lower === "alch" || lower.startsWith("alchemy")) return "alchemy";
  if (lower === "regal") return "regal";
  return lower.replace(/\s+/g, " ");
}

/**
 * Parse a standard PoE / PoE 2 trade whisper line into structured item/price metadata.
 */
export function parseTradeWhisper(wh: WhisperEvent): ParsedTradeWhisper | null {
  const msg = wh.message.trim();
  const direction: "incoming" | "outgoing" = wh.direction === "from" ? "incoming" : "outgoing";

  const mItem = /would like to buy your (.+?) listed for ([\d.]+)\s+([a-zA-Z' -]+?)(?:\s+in\s+([^(\n]+))?(?:\s*\(|$)/i.exec(msg);
  if (mItem?.[1] && mItem[2] && mItem[3]) {
    return {
      timestamp: wh.timestamp,
      direction,
      player: wh.player,
      item: mItem[1].trim(),
      priceAmount: Number.isFinite(Number(mItem[2])) ? Number(mItem[2]) : null,
      priceCurrency: normalizeTradeCurrency(mItem[3]),
      league: mItem[4]?.trim() || null,
      rawMessage: msg,
    };
  }

  const mBulk = /like to buy your (\d+)\s+(.+?) for my ([\d.]+)\s+([a-zA-Z' -]+?)(?:\s+in\s+([^(\n]+))?$/i.exec(msg);
  if (mBulk?.[1] && mBulk[2] && mBulk[3] && mBulk[4]) {
    return {
      timestamp: wh.timestamp,
      direction,
      player: wh.player,
      item: `${mBulk[1]} ${mBulk[2].trim()}`,
      priceAmount: Number.isFinite(Number(mBulk[3])) ? Number(mBulk[3]) : null,
      priceCurrency: normalizeTradeCurrency(mBulk[4]),
      league: mBulk[5]?.trim() || null,
      rawMessage: msg,
    };
  }

  const mWtb = /^wtb\s+(.+?)(?:\s+(?:for\s+)?([\d.]+)\s*(ex|exalted|chaos|c|div|divine|alch))?$/i.exec(msg);
  if (mWtb?.[1]) {
    return {
      timestamp: wh.timestamp,
      direction,
      player: wh.player,
      item: mWtb[1].trim(),
      priceAmount: mWtb[2] && Number.isFinite(Number(mWtb[2])) ? Number(mWtb[2]) : null,
      priceCurrency: mWtb[3] ? normalizeTradeCurrency(mWtb[3]) : null,
      league: null,
      rawMessage: msg,
    };
  }

  return null;
}

/**
 * Pure session & map-run analyzer for PoE 2 LatestClient.txt / Client.txt text.
 */
export function analyzeClientLogSession(
  text: string,
  nowMs = Date.now(),
): Omit<Extract<SessionStats, { ok: true }>, "ok" | "sourceFile"> {
  const lines = text.split(/\r?\n/);
  const runs: SessionZoneRun[] = [];
  const characters = new Map<string, SessionCharacter>();
  const levelUps: LevelUpEvent[] = [];
  const whispers: WhisperEvent[] = [];
  const parsedTrades: ParsedTradeWhisper[] = [];

  let activeCharacterName: string | null = null;
  let pendingGen: { areaLevel: number; areaCode: string } | null = null;
  let openRun: OpenRun | null = null;
  let sessionStartedAt: string | null = null;
  let lastEventAt: string | null = null;
  let lastEventMs = 0;
  let totalDeaths = 0;

  const closeOpenRun = (endedAt: string, endedMs: number): void => {
    if (!openRun) return;
    const durationSec = Math.max(0, Math.round((endedMs - openRun.startedMs) / 1000));
    runs.push({
      name: openRun.name,
      areaCode: openRun.areaCode,
      areaLevel: openRun.areaLevel,
      category: openRun.category,
      startedAt: openRun.startedAt,
      endedAt,
      durationSec,
      deaths: openRun.deaths,
      levelUps: openRun.levelUps,
    });
    openRun = null;
  };

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const m = RE_LOG_LINE.exec(rawLine);
    if (!m || m[1] === undefined || m[2] === undefined) continue;
    const timestamp = m[1];
    const msg = m[2].trim();
    const tsMs = parseLogTimestampMs(timestamp);
    if (!sessionStartedAt) sessionStartedAt = timestamp;
    lastEventAt = timestamp;
    lastEventMs = tsMs;

    if (RE_CONNECTED.test(msg)) {
      // Returning to login / character select ends the current zone run.
      closeOpenRun(timestamp, tsMs);
      pendingGen = null;
      continue;
    }

    const gen = RE_GEN_AREA.exec(msg);
    if (gen && gen[1] !== undefined && gen[2] !== undefined) {
      pendingGen = { areaLevel: Number(gen[1]), areaCode: gen[2] };
      continue;
    }

    const scene = RE_SCENE.exec(msg);
    if (scene && scene[1] !== undefined) {
      const sceneName = scene[1].trim();
      if (IGNORED_SCENES.has(sceneName) || ACT_SCENE_RE.test(sceneName)) {
        continue;
      }
      // Same zone without a fresh area generation is just a reload / tab return.
      if (openRun && openRun.name === sceneName && !pendingGen) {
        continue;
      }
      closeOpenRun(timestamp, tsMs);
      const areaCode = pendingGen?.areaCode ?? null;
      const areaLevel = pendingGen?.areaLevel ?? null;
      pendingGen = null;
      openRun = {
        name: sceneName,
        areaCode,
        areaLevel,
        category: classifyZone(sceneName, areaCode, areaLevel),
        startedAt: timestamp,
        startedMs: tsMs,
        deaths: 0,
        levelUps: 0,
      };
      continue;
    }

    const lvl = RE_LEVEL_UP.exec(msg);
    if (lvl && lvl[1] !== undefined && lvl[2] !== undefined && lvl[3] !== undefined) {
      const name = lvl[1].trim();
      const className = lvl[2].trim();
      const level = Number(lvl[3]);
      const existing: SessionCharacter = characters.get(name) ?? {
        name,
        className: null,
        level: null,
        deaths: 0,
      };
      existing.className = className;
      existing.level = level;
      existing.lastEventAt = timestamp;
      characters.set(name, existing);
      activeCharacterName = name;
      levelUps.push({ timestamp, character: name, className, level });
      if (openRun) openRun.levelUps += 1;
      continue;
    }

    const death = RE_DEATH.exec(msg);
    if (death && death[1] !== undefined) {
      const name = death[1].trim();
      const existing: SessionCharacter = characters.get(name) ?? {
        name,
        className: null,
        level: null,
        deaths: 0,
      };
      existing.deaths += 1;
      existing.lastEventAt = timestamp;
      characters.set(name, existing);
      activeCharacterName = name;
      totalDeaths += 1;
      if (openRun) openRun.deaths += 1;
      continue;
    }

    const wh = RE_WHISPER.exec(msg);
    if (wh && wh[1] !== undefined && wh[2] !== undefined && wh[3] !== undefined) {
      const whisper: WhisperEvent = {
        timestamp,
        direction: wh[1].toLowerCase() === "to" ? "to" : "from",
        player: wh[2].trim(),
        message: wh[3],
      };
      whispers.push(whisper);
      if (whispers.length > 10) whispers.shift();
      const parsedTrade = parseTradeWhisper(whisper);
      if (parsedTrade) parsedTrades.push(parsedTrade);
    }
  }

  // Leave an active run open if log was updated within 10 minutes; otherwise close at lastEventMs.
  if (openRun) {
    const stillActive = nowMs - lastEventMs < 600_000 && nowMs >= openRun.startedMs;
    const endMs = stillActive ? nowMs : Math.max(openRun.startedMs, lastEventMs);
    runs.push({
      name: openRun.name,
      areaCode: openRun.areaCode,
      areaLevel: openRun.areaLevel,
      category: openRun.category,
      startedAt: openRun.startedAt,
      endedAt: stillActive ? null : lastEventAt,
      durationSec: Math.max(0, Math.round((endMs - openRun.startedMs) / 1000)),
      deaths: openRun.deaths,
      levelUps: openRun.levelUps,
    });
  }

  let combatDurationSec = 0;
  let townHideoutDurationSec = 0;
  let combatZonesRun = 0;
  let mapsRun = 0;
  let mapDurationTotal = 0;

  for (const run of runs) {
    if (run.category === "map") {
      mapsRun += 1;
      combatZonesRun += 1;
      mapDurationTotal += run.durationSec;
      combatDurationSec += run.durationSec;
    } else if (run.category === "combat") {
      combatZonesRun += 1;
      combatDurationSec += run.durationSec;
    } else {
      townHideoutDurationSec += run.durationSec;
    }
  }

  const totalDurationSec = combatDurationSec + townHideoutDurationSec;
  const hideoutPercent =
    totalDurationSec > 0
      ? Math.round((townHideoutDurationSec / totalDurationSec) * 1000) / 10
      : 0;

  // Aggregate death profile across zones.
  const deathByZoneMap = new Map<string, ZoneDeathStat>();
  let highestDeathAreaLevel: number | null = null;
  for (const run of runs) {
    if (run.deaths <= 0) continue;
    const prev = deathByZoneMap.get(run.name);
    if (prev) {
      prev.deaths += run.deaths;
      if (run.areaLevel !== null && (prev.areaLevel === null || run.areaLevel > prev.areaLevel)) {
        prev.areaLevel = run.areaLevel;
      }
    } else {
      deathByZoneMap.set(run.name, {
        zone: run.name,
        areaLevel: run.areaLevel,
        category: run.category,
        deaths: run.deaths,
      });
    }
    if (run.areaLevel !== null && (highestDeathAreaLevel === null || run.areaLevel > highestDeathAreaLevel)) {
      highestDeathAreaLevel = run.areaLevel;
    }
  }
  const byZone = Array.from(deathByZoneMap.values()).sort((a, b) => b.deaths - a.deaths);
  const deathProfile: SessionDeathProfile = {
    totalDeaths,
    deadliestZone: byZone[0]?.zone ?? null,
    highestDeathAreaLevel,
    byZone,
    buildRiskHints: [],
  };

  // Aggregate trade whisper currency totals.
  const incomingCurrencyTotals: Record<string, number> = {};
  const outgoingCurrencyTotals: Record<string, number> = {};
  let incomingCount = 0;
  let outgoingCount = 0;
  for (const t of parsedTrades) {
    const bucket = t.direction === "incoming" ? incomingCurrencyTotals : outgoingCurrencyTotals;
    if (t.direction === "incoming") incomingCount += 1;
    else outgoingCount += 1;
    if (t.priceAmount !== null && t.priceCurrency) {
      bucket[t.priceCurrency] = Math.round(((bucket[t.priceCurrency] ?? 0) + t.priceAmount) * 100) / 100;
    }
  }
  const tradeSummary: SessionTradeSummary = {
    totalTradeWhispers: parsedTrades.length,
    incomingCount,
    outgoingCount,
    incomingCurrencyTotals,
    outgoingCurrencyTotals,
    recentTrades: parsedTrades.slice(-10),
  };

  return {
    activeCharacter: activeCharacterName ? (characters.get(activeCharacterName) ?? null) : null,
    sessionStartedAt,
    lastEventAt,
    totalDurationSec,
    combatDurationSec,
    townHideoutDurationSec,
    hideoutPercent,
    totalZonesEntered: runs.length,
    combatZonesRun,
    mapsRun,
    averageMapDurationSec: mapsRun > 0 ? Math.round(mapDurationTotal / mapsRun) : null,
    averageCombatDurationSec:
      combatZonesRun > 0 ? Math.round(combatDurationSec / combatZonesRun) : null,
    totalDeaths,
    levelUps: levelUps.slice(-15),
    recentRuns: runs.slice(-15),
    recentWhispers: whispers,
    deathProfile,
    tradeSummary,
  };
}

export function readSessionStats(
  config: Pick<CompanionConfig, "latestClientLog" | "clientLog" | "activeCharacterOverride" | "activeBuildPath">,
): SessionStats {
  const raw = readClientLogRaw(config);
  if (!raw.ok) {
    return { ok: false, error: raw.error };
  }
  const stats = analyzeClientLogSession(raw.text);
  const override = config.activeCharacterOverride?.trim() ?? "";
  if (override && stats.activeCharacter?.name.toLowerCase() !== override.toLowerCase()) {
    stats.activeCharacter = {
      name: override,
      className: null,
      level: null,
      deaths: 0,
    };
  }
  if (stats.totalDeaths > 0) {
    try {
      const active = readActiveBuild(config);
      if (active) {
        const rs = active.build.reportedStats;
        const fire = rs?.FireResist ?? active.analysis.gearResistances.fire;
        const cold = rs?.ColdResist ?? active.analysis.gearResistances.cold;
        const light = rs?.LightningResist ?? active.analysis.gearResistances.lightning;
        const chaos = rs?.ChaosResist ?? active.analysis.gearResistances.chaos;
        const hasCI = (active.analysis.passives?.keystones ?? []).some((k) => k.name === "Chaos Inoculation");
        const hints: string[] = [];
        const lowEle: string[] = [];
        if (fire < 75) lowEle.push(`Fire ${fire}%`);
        if (cold < 75) lowEle.push(`Cold ${cold}%`);
        if (light < 75) lowEle.push(`Lightning ${light}%`);
        if (lowEle.length > 0) {
          hints.push(`Uncapped resistances during deaths: ${lowEle.join(", ")}.`);
        }
        if (chaos <= 0 && !hasCI && (stats.deathProfile.highestDeathAreaLevel ?? 0) >= 45) {
          hints.push(`Chaos Resistance is ${chaos}% in high-level zones (Lv ${stats.deathProfile.highestDeathAreaLevel}).`);
        }
        if (rs?.Life !== undefined && (stats.deathProfile.highestDeathAreaLevel ?? 0) >= 65 && rs.Life < 2200) {
          hints.push(`Relatively low Life pool (${rs.Life}) for map tier Lv ${stats.deathProfile.highestDeathAreaLevel}.`);
        }
        stats.deathProfile.buildRiskHints = hints;
      }
    } catch {
      // Non-fatal if active build cannot be read.
    }
  }
  return { ok: true, sourceFile: raw.sourceFile, ...stats };
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

export function formatSessionStatsMarkdown(stats: SessionStats): string {
  if (!stats.ok) {
    return `### PoE 2 Session Stats\n- Unavailable: ${stats.error}`;
  }
  const lines: string[] = [];
  const charText = stats.activeCharacter
    ? `${stats.activeCharacter.name} (${stats.activeCharacter.className || "?"} Lv ${stats.activeCharacter.level ?? "?"})`
    : "unknown";
  lines.push(`### PoE 2 Session & Map Stats — ${charText}`);
  lines.push(
    `- Tracked Time: **${formatDuration(stats.totalDurationSec)}** (Combat: **${formatDuration(stats.combatDurationSec)}** | Town/Hideout: **${formatDuration(stats.townHideoutDurationSec)}**, **${stats.hideoutPercent}%**)`,
  );
  lines.push(
    `- Zones: **${stats.totalZonesEntered}** total | Combat Zones: **${stats.combatZonesRun}** | Maps: **${stats.mapsRun}**${stats.averageMapDurationSec !== null ? ` (avg ${formatDuration(stats.averageMapDurationSec)})` : stats.averageCombatDurationSec !== null ? ` (avg combat ${formatDuration(stats.averageCombatDurationSec)})` : ""}`,
  );
  lines.push(
    `- Deaths: **${stats.totalDeaths}** | Level-ups: **${stats.levelUps.length}**`,
  );

  if (stats.recentRuns.length > 0) {
    lines.push("", "#### Recent Runs");
    lines.push("| Zone | Level | Type | Duration | Deaths |");
    lines.push("|---|---:|---|---:|---:|");
    for (const run of stats.recentRuns) {
      const liveMark = run.endedAt === null ? " *(active)*" : "";
      lines.push(
        `| ${run.name}${liveMark} | ${run.areaLevel ?? "?"} | ${run.category} | ${formatDuration(run.durationSec)} | ${run.deaths} |`,
      );
    }
  }

  if (stats.deathProfile.totalDeaths > 0) {
    lines.push("", "#### Death Profile");
    lines.push(
      `- Deadliest Zone: **${stats.deathProfile.deadliestZone ?? "unknown"}**${stats.deathProfile.highestDeathAreaLevel !== null ? ` | Highest Death Area Lv: **${stats.deathProfile.highestDeathAreaLevel}**` : ""}`,
    );
    for (const z of stats.deathProfile.byZone.slice(0, 5)) {
      lines.push(`  - ${z.zone} (Lv ${z.areaLevel ?? "?"}, ${z.category}): **${z.deaths}** death(s)`);
    }
    for (const hint of stats.deathProfile.buildRiskHints) {
      lines.push(`  - Risk Hint: ${hint}`);
    }
  }

  if (stats.tradeSummary.totalTradeWhispers > 0) {
    const fmtTotals = (totals: Record<string, number>): string =>
      Object.entries(totals)
        .map(([cur, amt]) => `${amt} ${cur}`)
        .join(", ") || "none";
    lines.push("", "#### Trade Whispers");
    lines.push(
      `- Total: **${stats.tradeSummary.totalTradeWhispers}** (incoming: ${stats.tradeSummary.incomingCount} [${fmtTotals(stats.tradeSummary.incomingCurrencyTotals)}] | outgoing: ${stats.tradeSummary.outgoingCount} [${fmtTotals(stats.tradeSummary.outgoingCurrencyTotals)}])`,
    );
    for (const t of stats.tradeSummary.recentTrades.slice(-5)) {
      const price = t.priceAmount !== null && t.priceCurrency ? ` (${t.priceAmount} ${t.priceCurrency})` : "";
      lines.push(`  - \`${t.timestamp}\` ${t.direction} **${t.player}**: ${t.item}${price}`);
    }
  }

  if (stats.recentWhispers.length > 0 && stats.tradeSummary.totalTradeWhispers === 0) {
    lines.push("", "#### Recent Whispers");
    for (const wh of stats.recentWhispers.slice(-5)) {
      lines.push(`- \`${wh.timestamp}\` ${wh.direction} **${wh.player}**: ${wh.message}`);
    }
  }

  return lines.join("\n");
}
