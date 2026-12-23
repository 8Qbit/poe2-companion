import { readClientLogRaw } from "./local-client.ts";
import type {
  CompanionConfig,
  LevelUpEvent,
  SessionCharacter,
  SessionStats,
  SessionZoneRun,
  WhisperEvent,
  ZoneCategory,
} from "./types.ts";

const IGNORED_SCENES = new Set(["(null)", "(unknown)", "Atlas"]);
const ACT_SCENE_RE = /^Act\s+\d+$/i;
const TOWN_NAMES = new Set([
  "clearfell encampment",
  "the ardura caravan",
  "ziggurat encampment",
  "the ziggurat refuge",
  "kingsmarch",
  "the rogue harbour",
]);

const RE_LOG_LINE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+\d+\s+[0-9a-f]+\s+\[\w+\s+Client\s+\d+\]\s+(.*)$/;
const RE_CONNECTED = /^Connected to ([^\s]+) in (\d+)ms\.?$/i;
const RE_GEN_AREA = /^Generating level (\d+) area "([^"]+)" with seed (\d+)/i;
const RE_SCENE = /^\[SCENE\] Set Source \[([^\]]+)\]/i;
const RE_LEVEL_UP = /^:\s+(.+?)\s+\(([^)]+)\)\s+is now level (\d+)\s*$/i;
const RE_DEATH = /^:\s+(.+?)\s+has been slain\.?\s*$/i;
const RE_WHISPER = /^@(From|To)\s+([^:]+):\s*(.*)$/;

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
      whispers.push({
        timestamp,
        direction: wh[1].toLowerCase() === "to" ? "to" : "from",
        player: wh[2].trim(),
        message: wh[3],
      });
      if (whispers.length > 10) whispers.shift();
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
  };
}

export function readSessionStats(
  config: Pick<CompanionConfig, "latestClientLog" | "clientLog" | "activeCharacterOverride">,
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
      className: stats.activeCharacter?.name.toLowerCase() === override.toLowerCase()
        ? stats.activeCharacter.className
        : null,
      level: null,
      deaths: 0,
    };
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

  if (stats.recentWhispers.length > 0) {
    lines.push("", "#### Recent Whispers");
    for (const wh of stats.recentWhispers.slice(-5)) {
      lines.push(`- \`${wh.timestamp}\` ${wh.direction} **${wh.player}**: ${wh.message}`);
    }
  }

  return lines.join("\n");
}
