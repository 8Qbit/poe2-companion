import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseItemMetricsFromLines } from "./character.ts";
import type {
  ClientLogResult,
  ClipboardReadResult,
  CompanionConfig,
  DeathEvent,
  LevelUpEvent,
  LocalBuildInfo,
  LocalBuildKind,
  LocalFilterFileInfo,
  LocalGameConfig,
  LootFilterReport,
  ParsedClientLog,
  ParsedClipboardResult,
  SessionCharacter,
  WhisperEvent,
  ZoneEntry,
} from "./types.ts";

const TAIL_BYTES = 512 * 1024;
export const IGNORED_SCENES = new Set(["(null)", "(unknown)", "Atlas"]);
export const ACT_SCENE_RE = /^Act\s+\d+$/i;

export const RE_LOG_LINE = /^(\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2})\s+\d+\s+[0-9a-f]+\s+\[\w+\s+Client\s+\d+\]\s+(.*)$/;
export const RE_CONNECTED = /^Connected to ([^\s]+) in (\d+)ms\.?$/i;
const RE_ASYNC_CONNECT = /^Async connecting to ([^\s:]+)(?::\d+)?/i;
export const RE_GEN_AREA = /^Generating level (\d+) area "([^"]+)" with seed (\d+)/i;
export const RE_SCENE = /^\[SCENE\] Set Source \[([^\]]+)\]/i;
export const RE_LEVEL_UP = /^:\s+(.+?)\s+\(([^)]+)\)\s+is now level (\d+)\s*$/i;
export const RE_DEATH = /^:\s+(.+?)\s+has been slain\.?\s*$/i;
export const RE_WHISPER = /^@(From|To)\s+([^:]+):\s*(.*)$/;

interface PendingAreaGen {
  areaLevel: number;
  areaCode: string;
  seed: string;
  generatedAt: string;
}

function readTailUtf8(filePath: string, maxBytes = TAIL_BYTES): { text: string; stat: fs.Stats } {
  const stat = fs.statSync(filePath);
  if (stat.size <= maxBytes) {
    return { text: fs.readFileSync(filePath, "utf8"), stat };
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const start = stat.size - maxBytes;
    const buffer = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buffer, 0, maxBytes, start);
    let text = buffer.subarray(0, bytesRead).toString("utf8");
    // Drop the likely-truncated first line when slicing mid-file.
    const firstNl = text.indexOf("\n");
    if (firstNl >= 0) {
      text = text.slice(firstNl + 1);
    }
    return { text, stat };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Pure parser for PoE 2 Client.txt / LatestClient.txt content.
 */
export function parseClientLogText(text: string): ParsedClientLog {
  const lines = text.split(/\r?\n/);
  let gateway: string | null = null;
  let gatewayPingMs: number | null = null;
  let pendingAreaGen: PendingAreaGen | null = null;
  let currentZone: ZoneEntry | null = null;
  const recentZones: ZoneEntry[] = [];
  const characters = new Map<string, SessionCharacter>();
  let activeCharacterName: string | null = null;
  const levelUps: LevelUpEvent[] = [];
  const deaths: DeathEvent[] = [];
  const whispers: WhisperEvent[] = [];
  let parsedLines = 0;

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const m = RE_LOG_LINE.exec(rawLine);
    if (!m || m[1] === undefined || m[2] === undefined) continue;
    parsedLines += 1;
    const timestamp = m[1];
    const msg = m[2].trim();

    const conn = RE_CONNECTED.exec(msg);
    if (conn && conn[1] !== undefined && conn[2] !== undefined) {
      gateway = conn[1];
      gatewayPingMs = Number(conn[2]);
      // Reconnecting to login server typically precedes character select.
      pendingAreaGen = null;
      continue;
    }

    const asyncConn = RE_ASYNC_CONNECT.exec(msg);
    if (asyncConn && asyncConn[1] !== undefined && !gateway) {
      gateway = asyncConn[1];
      continue;
    }

    const gen = RE_GEN_AREA.exec(msg);
    if (gen && gen[1] !== undefined && gen[2] !== undefined && gen[3] !== undefined) {
      pendingAreaGen = {
        areaLevel: Number(gen[1]),
        areaCode: gen[2],
        seed: gen[3],
        generatedAt: timestamp,
      };
      continue;
    }

    const sceneMatch = RE_SCENE.exec(msg);
    if (sceneMatch && sceneMatch[1] !== undefined) {
      const sceneName = sceneMatch[1].trim();
      if (IGNORED_SCENES.has(sceneName) || ACT_SCENE_RE.test(sceneName)) {
        continue;
      }
      const sameZone = currentZone !== null && currentZone.name === sceneName && !pendingAreaGen;
      const zoneEntry: ZoneEntry = {
        name: sceneName,
        areaCode: pendingAreaGen
          ? pendingAreaGen.areaCode
          : currentZone?.name === sceneName
            ? currentZone.areaCode
            : null,
        areaLevel: pendingAreaGen
          ? pendingAreaGen.areaLevel
          : currentZone?.name === sceneName
            ? currentZone.areaLevel
            : null,
        enteredAt: timestamp,
      };
      pendingAreaGen = null;
      currentZone = zoneEntry;
      if (!sameZone) {
        recentZones.push(zoneEntry);
        if (recentZones.length > 15) recentZones.shift();
      }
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
      existing.deaths = (existing.deaths || 0) + 1;
      existing.lastEventAt = timestamp;
      characters.set(name, existing);
      activeCharacterName = name;
      deaths.push({
        timestamp,
        character: name,
        zone: currentZone?.name ?? null,
      });
      continue;
    }

    const wh = RE_WHISPER.exec(msg);
    if (wh && wh[1] !== undefined && wh[2] !== undefined && wh[3] !== undefined) {
      const direction: "from" | "to" = wh[1].toLowerCase() === "to" ? "to" : "from";
      whispers.push({
        timestamp,
        direction,
        player: wh[2].trim(),
        message: wh[3],
      });
      if (whispers.length > 10) whispers.shift();
    }
  }

  const sessionCharacters = Array.from(characters.values()).sort((a, b) =>
    (b.lastEventAt ?? "").localeCompare(a.lastEventAt ?? ""),
  );
  const activeCharacter = activeCharacterName ? (characters.get(activeCharacterName) ?? null) : null;

  return {
    gateway,
    gatewayPingMs,
    activeCharacter,
    sessionCharacters,
    currentZone,
    recentZones: recentZones.slice(-10),
    levelUps: levelUps.slice(-15),
    deaths: deaths.slice(-15),
    totalDeaths: deaths.length,
    whispers,
    parsedLines,
  };
}

export type ClientLogRawResult =
  | { ok: true; sourceFile: string; text: string; stat: fs.Stats }
  | { ok: false; error: string; sourceFile: string | null };

export function readClientLogRaw(
  config: Pick<CompanionConfig, "latestClientLog" | "clientLog">,
): ClientLogRawResult {
  let sourceFile: string | null = null;
  if (config.latestClientLog && fs.existsSync(config.latestClientLog)) {
    try {
      if (fs.statSync(config.latestClientLog).size > 0) {
        sourceFile = config.latestClientLog;
      }
    } catch {
      // Fall through to Client.txt.
    }
  }
  if (!sourceFile && config.clientLog && fs.existsSync(config.clientLog)) {
    sourceFile = config.clientLog;
  }

  if (!sourceFile) {
    return {
      ok: false,
      error: "No PoE 2 client log found.",
      sourceFile: null,
    };
  }

  try {
    const { text, stat } = readTailUtf8(sourceFile);
    return { ok: true, sourceFile, text, stat };
  } catch (err) {
    return {
      ok: false,
      sourceFile,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function readLocalClientLog(
  config: Pick<CompanionConfig, "latestClientLog" | "clientLog" | "activeCharacterOverride">,
): ClientLogResult {
  const raw = readClientLogRaw(config);
  if (!raw.ok) {
    return {
      ok: false,
      error: raw.error,
      sourceFile: raw.sourceFile,
      likelyRunning: false,
    };
  }

  const parsed = parseClientLogText(raw.text);
  const override = config.activeCharacterOverride?.trim() ?? "";
  let overrideApplied = false;
  if (override) {
    const matched = parsed.sessionCharacters.find(
      (c) => c.name.toLowerCase() === override.toLowerCase(),
    );
    parsed.activeCharacter = matched ?? {
      name: override,
      className: null,
      level: null,
      deaths: 0,
    };
    overrideApplied = true;
  }
  const secondsSinceUpdate = Math.max(0, Math.round((Date.now() - raw.stat.mtimeMs) / 1000));
  return {
    ok: true,
    sourceFile: raw.sourceFile,
    mtimeIso: raw.stat.mtime.toISOString(),
    mtimeMs: raw.stat.mtimeMs,
    sizeBytes: raw.stat.size,
    secondsSinceUpdate,
    likelyRunning: secondsSinceUpdate < 600,
    overrideApplied,
    ...parsed,
  };
}

export function readLocalGameConfig(config: Pick<CompanionConfig, "myGamesDir">): LocalGameConfig {
  if (!config.myGamesDir) {
    return {
      ok: false,
      configPath: null,
      settings: {},
      filterFiles: [],
      buildPlannerFiles: [],
    };
  }
  const iniPath = path.join(config.myGamesDir, "poe2_production_Config.ini");
  const result: LocalGameConfig = {
    ok: false,
    configPath: iniPath,
    settings: {},
    filterFiles: [],
    buildPlannerFiles: [],
  };

  const ALLOWED_KEYS = new Set([
    "item_filter",
    "item_filter_loaded_successfully",
    "borderless_windowed_fullscreen",
    "hide_all_filtered_ground_items",
    "language",
  ]);

  if (fs.existsSync(iniPath)) {
    try {
      const content = fs.readFileSync(iniPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || line.startsWith("[")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        if (ALLOWED_KEYS.has(key)) {
          result.settings[key] = line.slice(eq + 1).trim();
        }
      }
      result.ok = true;
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    }
  }

  if (fs.existsSync(config.myGamesDir)) {
    try {
      result.filterFiles = fs
        .readdirSync(config.myGamesDir)
        .filter((f) => f.toLowerCase().endsWith(".filter"))
        .sort();
    } catch {
      // Ignore directory read error.
    }
    const bpDir = path.join(config.myGamesDir, "BuildPlanner");
    if (fs.existsSync(bpDir)) {
      try {
        result.buildPlannerFiles = fs
          .readdirSync(bpDir)
          .filter((f) => f.toLowerCase().endsWith(".build"))
          .sort();
      } catch {
        // Ignore directory read error.
      }
    }
  }

  return result;
}

/**
 * Strictly read-only inspection of active and local PoE 2 loot filters.
 * Never modifies or overwrites game filter files.
 */
export function inspectLootFilter(
  config: Pick<CompanionConfig, "myGamesDir">,
  nowMs = Date.now(),
): LootFilterReport {
  const gameCfg = readLocalGameConfig(config);
  const activeFilterId = gameCfg.settings.item_filter?.trim() || null;
  const loadedRaw = gameCfg.settings.item_filter_loaded_successfully;
  const loadedSuccessfully =
    loadedRaw === "true" ? true : loadedRaw === "false" ? false : null;

  let onlineFiltersCount = 0;
  const localFilters: LocalFilterFileInfo[] = [];

  if (config.myGamesDir && fs.existsSync(config.myGamesDir)) {
    const onlineDir = path.join(config.myGamesDir, "OnlineFilters");
    if (fs.existsSync(onlineDir)) {
      try {
        onlineFiltersCount = fs
          .readdirSync(onlineDir, { withFileTypes: true })
          .filter((d) => d.isFile()).length;
      } catch {
        // Ignore directory read error.
      }
    }

    for (const fileName of gameCfg.filterFiles) {
      const fullPath = path.join(config.myGamesDir, fileName);
      try {
        const stat = fs.statSync(fullPath);
        const head = fs.readFileSync(fullPath, "utf8").split(/\r?\n/).slice(0, 40);
        let versionHint: string | null = null;
        let strictnessHint: string | null = null;
        for (const rawLine of head) {
          const line = rawLine.trim();
          if (!line.startsWith("#")) continue;
          if (!versionHint) {
            const vm = /\b(?:VERSION|VER)\s*[:=-]\s*(v?\d[A-Za-z0-9._-]*)/i.exec(line);
            if (vm && vm[1] !== undefined) versionHint = vm[1].replace(/^v/i, "");
          }
          if (!strictnessHint) {
            const sm = /\b(?:STRICTNESS|STYLE|TYPE)\s*[:=-]\s*([A-Za-z0-9 _-]{2,32})/i.exec(line);
            if (sm && sm[1] !== undefined) strictnessHint = sm[1].trim();
          }
        }
        const ageDays = Math.max(0, Math.floor((nowMs - stat.mtimeMs) / 86_400_000));
        localFilters.push({
          fileName,
          path: fullPath,
          sizeBytes: stat.size,
          mtimeIso: stat.mtime.toISOString(),
          ageDays,
          versionHint,
          strictnessHint,
        });
      } catch {
        // Ignore unreadable filter file.
      }
    }
  }

  localFilters.sort((a, b) => a.ageDays - b.ageDays);

  const matchedLocal = activeFilterId
    ? (localFilters.find(
        (f) =>
          f.fileName.toLowerCase() === activeFilterId.toLowerCase() ||
          path.basename(f.fileName, ".filter").toLowerCase() === activeFilterId.toLowerCase(),
      ) ?? null)
    : null;

  let sourceKind: LootFilterReport["sourceKind"] = "none";
  if (!activeFilterId) sourceKind = "none";
  else if (matchedLocal) sourceKind = "local_file";
  else if (onlineFiltersCount > 0 || /^[A-Za-z0-9]{6,12}$/.test(activeFilterId)) {
    sourceKind = "online_synced";
  } else {
    sourceKind = "unknown";
  }

  const warnings: string[] = [];
  if (!config.myGamesDir) {
    warnings.push("POE2_MY_GAMES_DIR / WIN_USER is not configured; cannot inspect local filters.");
  } else if (!activeFilterId) {
    warnings.push("No active loot filter configured in poe2_production_Config.ini.");
  }
  if (loadedSuccessfully === false) {
    warnings.push("PoE 2 reported item_filter_loaded_successfully=false for the active filter.");
  }
  if (matchedLocal && matchedLocal.ageDays > 60) {
    warnings.push(
      `Active local filter "${matchedLocal.fileName}" is ${matchedLocal.ageDays} days old — check for an updated version.`,
    );
  }
  if (localFilters.length > 0 && sourceKind === "online_synced") {
    const oldest = localFilters[localFilters.length - 1];
    if (oldest && oldest.ageDays > 180) {
      warnings.push(
        `Unused local filter "${oldest.fileName}" is ${oldest.ageDays} days old (your active filter is account-synced).`,
      );
    }
  }

  return {
    ok: gameCfg.ok || localFilters.length > 0,
    myGamesDir: config.myGamesDir,
    activeFilterId,
    loadedSuccessfully,
    sourceKind,
    onlineFiltersCount,
    localFilters,
    warnings,
  };
}

export function formatLootFilterMarkdown(report: LootFilterReport): string {
  const lines: string[] = [];
  lines.push("### PoE 2 Loot Filter Status (Read-Only)");
  lines.push(
    `- Active Filter: ${report.activeFilterId ? `\`${report.activeFilterId}\`` : "none"} (${report.sourceKind}) | Loaded OK: ${report.loadedSuccessfully ?? "unknown"}`,
  );
  lines.push(`- Synced Online Filters Cached: ${report.onlineFiltersCount}`);
  if (report.warnings.length > 0) {
    lines.push("", "#### Warnings");
    for (const w of report.warnings) lines.push(`- ${w}`);
  }
  if (report.localFilters.length > 0) {
    lines.push("", "#### Local `.filter` Files");
    for (const f of report.localFilters) {
      const meta = [
        f.versionHint ? `v${f.versionHint}` : null,
        f.strictnessHint || null,
        `${f.ageDays}d old`,
        `${Math.round(f.sizeBytes / 1024)} KB`,
      ]
        .filter(Boolean)
        .join(", ");
      lines.push(`- \`${f.fileName}\` (${meta})`);
    }
  }
  lines.push(
    "",
    "> Read-only check: PoE 2 account-synced filters (e.g. FilterBlade) are updated directly via your PoE account or FilterBlade; this tool never overwrites game filter files.",
  );
  return lines.join("\n");
}

export function discoverLocalBuilds(
  config: Pick<CompanionConfig, "localBuildsDir" | "repoBuildsDir" | "myGamesDir">,
): LocalBuildInfo[] {
  const builds: LocalBuildInfo[] = [];
  const pushBuildFile = (fullPath: string, fileName: string, kind: LocalBuildKind): void => {
    try {
      const stat = fs.statSync(fullPath);
      builds.push({
        name: path.basename(fileName, path.extname(fileName)),
        path: fullPath,
        kind,
        mtimeIso: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
      });
    } catch {
      // Ignore transient file errors.
    }
  };
  const scanDir = (dir: string, ext: string, kind: LocalBuildKind): void => {
    if (!dir || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        // One level deep for organized PoB2 subfolders.
        const subDir = path.join(dir, entry.name);
        try {
          for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (sub.isFile() && sub.name.toLowerCase().endsWith(ext)) {
              pushBuildFile(path.join(subDir, sub.name), sub.name, kind);
            }
          }
        } catch {
          // Ignore unreadable subfolder.
        }
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(ext)) continue;
      pushBuildFile(path.join(dir, entry.name), entry.name, kind);
    }
  };

  scanDir(config.localBuildsDir, ".xml", "pob2_xml");
  scanDir(config.repoBuildsDir, ".xml", "pob2_xml");
  if (config.myGamesDir) {
    scanDir(path.join(config.myGamesDir, "BuildPlanner"), ".build", "ingame_build");
  }

  builds.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return builds;
}

/**
 * Pure parser for PoE 2 Ctrl+C clipboard item dumps.
 */
export function parseClipboardItemText(text: string): ParsedClipboardResult {
  const cleaned = String(text ?? "").replace(/\r/g, "").trim();
  if (!cleaned) {
    return { isPoeItem: false, raw: "" };
  }
  const isPoeItem =
    /^Item Class:/m.test(cleaned) ||
    (/^Rarity:/m.test(cleaned) && cleaned.includes("--------"));
  if (!isPoeItem) {
    return { isPoeItem: false, raw: cleaned };
  }

  const sections = cleaned
    .split(/\n-{4,}\n/)
    .map((sec) =>
      sec
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    )
    .filter((sec) => sec.length > 0);

  let itemClass: string | null = null;
  let rarity: string | null = null;
  let name: string | null = null;
  let baseType: string | null = null;
  let itemLevel: number | null = null;
  let quality: number | null = null;
  let sockets: string | null = null;
  let corrupted = false;
  let unidentified = false;
  const requirements: Record<string, string> = {};
  const implicits: string[] = [];
  const explicits: string[] = [];
  const enchantLines: string[] = [];

  const header = sections[0];
  if (header) {
    const nameLines: string[] = [];
    for (const line of header) {
      if (line.startsWith("Item Class:")) {
        itemClass = line.slice("Item Class:".length).trim();
      } else if (line.startsWith("Rarity:")) {
        rarity = line.slice("Rarity:".length).trim();
      } else {
        nameLines.push(line);
      }
    }
    if (nameLines.length >= 2) {
      name = nameLines[0] ?? null;
      baseType = nameLines[nameLines.length - 1] ?? null;
    } else if (nameLines.length === 1) {
      name = nameLines[0] ?? null;
      baseType = nameLines[0] ?? null;
    }
  }

  const modSections: string[][] = [];
  const propertyLines: string[] = [];
  for (let i = 1; i < sections.length; i += 1) {
    const lines = sections[i];
    if (!lines || lines.length === 0) continue;
    const firstLine = lines[0];
    if (lines.length === 1 && firstLine === "Corrupted") {
      corrupted = true;
      continue;
    }
    if (lines.length === 1 && firstLine === "Unidentified") {
      unidentified = true;
      continue;
    }
    if (firstLine === "Requirements:") {
      for (const reqLine of lines.slice(1)) {
        const colon = reqLine.indexOf(":");
        if (colon > 0) {
          const k = reqLine.slice(0, colon).trim().toLowerCase();
          const v = reqLine.slice(colon + 1).trim();
          requirements[k] = v;
        }
      }
      continue;
    }
    if (lines.some((l) => /^Item Level:/i.test(l))) {
      for (const l of lines) {
        const m = /^Item Level:\s*(\d+)/i.exec(l);
        if (m && m[1] !== undefined) itemLevel = Number(m[1]);
      }
      continue;
    }
    const socketsLine = lines.find((l) => /^Sockets:/i.test(l));
    if (socketsLine !== undefined) {
      const m = /^Sockets:\s*(.+)$/i.exec(socketsLine);
      if (m && m[1] !== undefined) sockets = m[1].trim();
      continue;
    }
    if (lines.some((l) => /^Quality:/i.test(l))) {
      for (const l of lines) {
        const m = /^Quality:\s*\+?(\d+)%/i.exec(l);
        if (m && m[1] !== undefined) quality = Number(m[1]);
        propertyLines.push(l);
      }
      continue;
    }
    if (lines.every((l) => l.endsWith("(enchant)"))) {
      enchantLines.push(...lines);
      continue;
    }
    if (lines.every((l) => l.endsWith("(implicit)"))) {
      implicits.push(...lines);
      continue;
    }
    if (lines.every((l) => /^Note:|^Right click|^Can be|^Place into|^Travel to/i.test(l))) {
      continue;
    }
    // Heuristic: skip pure property blocks like "Armour: 120" / "Energy Shield: 45".
    const looksLikeStatsBlock =
      i <= 2 &&
      lines.every((l) => /^[A-Za-z ]+:\s*[\d.+\-%() /]+/.test(l)) &&
      !lines.some((l) => /\(implicit\)|\(enchant\)|\(rune\)|\(crafted\)/.test(l));
    if (looksLikeStatsBlock) {
      propertyLines.push(...lines);
      continue;
    }
    modSections.push(lines);
  }

  const metrics = parseItemMetricsFromLines(propertyLines);

  for (const sec of modSections) {
    for (const line of sec) {
      if (line === "Corrupted") {
        corrupted = true;
      } else if (line === "Unidentified") {
        unidentified = true;
      } else if (line.endsWith("(implicit)")) {
        implicits.push(line);
      } else if (line.endsWith("(enchant)")) {
        enchantLines.push(line);
      } else {
        explicits.push(line);
      }
    }
  }

  return {
    isPoeItem: true,
    itemClass,
    rarity,
    name,
    baseType,
    itemLevel,
    quality,
    sockets,
    requirements,
    enchantLines,
    implicits,
    explicits,
    corrupted,
    unidentified,
    ...(metrics ? { metrics } : {}),
    sections,
    raw: cleaned,
  };
}

export function readWindowsClipboardItem(): ClipboardReadResult {
  const proc = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-Command", "Get-Clipboard -Raw"],
    {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 6000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    },
  );

  if (proc.error) {
    return {
      ok: false,
      isPoeItem: false,
      error: `Failed to run powershell.exe: ${proc.error.message}`,
      raw: "",
      item: null,
    };
  }

  if (proc.status !== 0) {
    const stderr = (proc.stderr ?? "").trim();
    return {
      ok: false,
      isPoeItem: false,
      error: stderr || `powershell.exe exited with code ${proc.status}`,
      raw: "",
      item: null,
    };
  }

  const raw = (proc.stdout ?? "").replace(/\r/g, "").trim();
  if (!raw) {
    return {
      ok: false,
      isPoeItem: false,
      error: "Windows clipboard is empty (or does not contain text).",
      raw: "",
      item: null,
    };
  }

  const parsed = parseClipboardItemText(raw);
  return {
    ok: true,
    isPoeItem: parsed.isPoeItem,
    raw,
    item: parsed.isPoeItem ? parsed : null,
  };
}
