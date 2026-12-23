import fs from "node:fs";
import path from "node:path";
import { readJsonOrNull, sanitizeFileSegment, writeJsonAtomic } from "./http-cache.ts";
import type {
  BuildAnalysis,
  BuildHistoryDiff,
  BuildHistoryEntry,
  BuildHistoryReport,
  BuildHistorySlotEntry,
  BuildProviderName,
  CharacterBuildModel,
  CompanionConfig,
  GearResistances,
} from "./types.ts";

const MAX_HISTORY_ENTRIES = 30;
const DIFF_STAT_KEYS = [
  "Life",
  "EnergyShield",
  "Mana",
  "SpiritUnreserved",
  "TotalEHP",
  "TotalDPS",
  "CombinedDPS",
  "FireResist",
  "ColdResist",
  "LightningResist",
  "ChaosResist",
] as const;

interface StoredHistoryFile {
  characterName: string;
  entries: BuildHistoryEntry[];
}

function historyFilePath(
  config: Pick<CompanionConfig, "historyDir">,
  characterName: string,
): string {
  const safe = sanitizeFileSegment(characterName).toLowerCase();
  const baseDir = path.resolve(config.historyDir) + path.sep;
  const full = path.resolve(config.historyDir, `${safe}.json`);
  if (!full.startsWith(baseDir)) {
    throw new Error(`Refusing unsafe history path: ${full}`);
  }
  return full;
}

export function buildHistoryEntry(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
  provider: BuildProviderName,
  syncedAt: string,
): BuildHistoryEntry {
  const equipmentSummary: Record<string, BuildHistorySlotEntry> = {};
  for (const item of build.equipment) {
    const label = item.name ? `${item.name} (${item.baseType})` : item.baseType;
    equipmentSummary[item.slot] = {
      label,
      rarity: item.rarity,
      ilvl: item.ilvl,
    };
  }
  const keystones = (analysis.passives?.keystones ?? []).map((k) => k.name).sort();
  return {
    syncedAt,
    provider,
    name: build.name,
    className: build.className,
    ascendancy: build.ascendancy,
    level: build.level,
    league: build.league,
    passiveCount: build.passiveCount,
    keystones,
    gearResistances: { ...analysis.gearResistances },
    gearTotals: { ...analysis.gearTotals },
    ...(build.reportedStats ? { reportedStats: { ...build.reportedStats } } : {}),
    equipmentSummary,
  };
}

function entryFingerprint(entry: BuildHistoryEntry): string {
  return JSON.stringify({
    level: entry.level,
    passiveCount: entry.passiveCount,
    keystones: entry.keystones,
    gearResistances: entry.gearResistances,
    gearTotals: entry.gearTotals,
    reportedStats: entry.reportedStats ?? null,
    equipmentSummary: entry.equipmentSummary,
  });
}

export function recordBuildHistory(
  config: Pick<CompanionConfig, "historyDir">,
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
  provider: BuildProviderName,
  syncedAt = new Date().toISOString(),
): { recorded: boolean; entryCount: number } {
  const filePath = historyFilePath(config, build.name);
  const existing = readJsonOrNull<StoredHistoryFile>(filePath);
  const entries = Array.isArray(existing?.entries) ? [...existing.entries] : [];
  const next = buildHistoryEntry(build, analysis, provider, syncedAt);
  const prev = entries[entries.length - 1];
  if (prev && entryFingerprint(prev) === entryFingerprint(next)) {
    return { recorded: false, entryCount: entries.length };
  }
  entries.push(next);
  const trimmed = entries.slice(-MAX_HISTORY_ENTRIES);
  writeJsonAtomic(filePath, {
    characterName: build.name,
    entries: trimmed,
  } satisfies StoredHistoryFile);
  return { recorded: true, entryCount: trimmed.length };
}

export function diffBuildHistory(
  older: BuildHistoryEntry,
  newer: BuildHistoryEntry,
): BuildHistoryDiff {
  const gearResDeltas: GearResistances = {
    fire: newer.gearResistances.fire - older.gearResistances.fire,
    cold: newer.gearResistances.cold - older.gearResistances.cold,
    lightning: newer.gearResistances.lightning - older.gearResistances.lightning,
    chaos: newer.gearResistances.chaos - older.gearResistances.chaos,
  };

  const statDeltas: Record<string, number> = {};
  for (const key of DIFF_STAT_KEYS) {
    const a = older.reportedStats?.[key];
    const b = newer.reportedStats?.[key];
    if (a !== undefined && b !== undefined) {
      const delta = Math.round((b - a) * 100) / 100;
      if (delta !== 0) statDeltas[key] = delta;
    }
  }

  const allSlots = new Set([
    ...Object.keys(older.equipmentSummary),
    ...Object.keys(newer.equipmentSummary),
  ]);
  const changedSlots: Array<{ slot: string; before: string | null; after: string | null }> = [];
  for (const slot of Array.from(allSlots).sort()) {
    const before = older.equipmentSummary[slot]?.label ?? null;
    const after = newer.equipmentSummary[slot]?.label ?? null;
    if (before !== after) {
      changedSlots.push({ slot, before, after });
    }
  }

  const oldKs = new Set(older.keystones);
  const newKs = new Set(newer.keystones);
  const addedKeystones = newer.keystones.filter((k) => !oldKs.has(k));
  const removedKeystones = older.keystones.filter((k) => !newKs.has(k));

  return {
    fromSyncedAt: older.syncedAt,
    toSyncedAt: newer.syncedAt,
    levelDelta: newer.level - older.level,
    passiveDelta: newer.passiveCount - older.passiveCount,
    gearResDeltas,
    statDeltas,
    changedSlots,
    addedKeystones,
    removedKeystones,
  };
}

export function listHistoryCharacters(
  config: Pick<CompanionConfig, "historyDir">,
): Array<{ name: string; className: string | null; level: number | null; league: string | null }> {
  if (!fs.existsSync(config.historyDir)) return [];
  let files: string[];
  try {
    files = fs.readdirSync(config.historyDir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: Array<{
    name: string;
    className: string | null;
    level: number | null;
    league: string | null;
  }> = [];
  for (const file of files) {
    const parsed = readJsonOrNull<StoredHistoryFile>(path.join(config.historyDir, file));
    const latest = parsed?.entries?.[parsed.entries.length - 1];
    if (!parsed?.characterName) continue;
    out.push({
      name: parsed.characterName,
      className: latest?.ascendancy || latest?.className || null,
      level: latest?.level ?? null,
      league: latest?.league ?? null,
    });
  }
  return out;
}

export function readBuildHistory(
  config: Pick<CompanionConfig, "historyDir" | "activeBuildPath">,
  { charName = null, limit = 10 }: { charName?: string | null; limit?: number } = {},
): BuildHistoryReport {
  let targetName = charName?.trim() || "";
  if (!targetName) {
    const active = readJsonOrNull<{ build?: { name?: string } }>(config.activeBuildPath);
    targetName = active?.build?.name?.trim() || "";
  }
  if (!targetName) {
    const saved = listHistoryCharacters(config);
    targetName = saved[0]?.name ?? "";
  }
  if (!targetName) {
    return {
      ok: false,
      characterName: null,
      error: "No build history recorded yet. Run `sync_active_character` first.",
    };
  }

  const filePath = historyFilePath(config, targetName);
  const stored = readJsonOrNull<StoredHistoryFile>(filePath);
  if (!stored || !Array.isArray(stored.entries) || stored.entries.length === 0) {
    return {
      ok: false,
      characterName: targetName,
      error: `No build history recorded for "${targetName}" yet.`,
    };
  }

  const clampedLimit = Math.min(Math.max(1, Math.trunc(limit)), MAX_HISTORY_ENTRIES);
  const entries = stored.entries.slice(-clampedLimit);
  const latest = entries[entries.length - 1];
  const prev = entries.length >= 2 ? entries[entries.length - 2] : undefined;
  const latestDiff = prev && latest ? diffBuildHistory(prev, latest) : null;

  return {
    ok: true,
    characterName: stored.characterName,
    entries,
    latestDiff,
  };
}

function fmtSigned(val: number, suffix = ""): string {
  return `${val > 0 ? "+" : ""}${val}${suffix}`;
}

export function formatBuildHistoryMarkdown(report: BuildHistoryReport): string {
  if (!report.ok) {
    return `### Build Progression History\n- ${report.error}`;
  }
  const lines: string[] = [];
  lines.push(`### Build Progression History — ${report.characterName} (${report.entries.length} snapshots)`);
  lines.push("");
  lines.push("| Synced At | Lv | Passives | Gear Res (F/C/L/Ch) | Life | DPS | Source |");
  lines.push("|---|---:|---:|---|---:|---:|---|");
  for (const e of report.entries) {
    const ts = e.syncedAt.replace("T", " ").slice(0, 16);
    const gr = e.gearResistances;
    const life = e.reportedStats?.Life ?? e.gearTotals.flatLife;
    const dps = e.reportedStats?.TotalDPS ?? e.reportedStats?.CombinedDPS;
    lines.push(
      `| \`${ts}\` | ${e.level} | ${e.passiveCount} | ${gr.fire}/${gr.cold}/${gr.lightning}/${gr.chaos} | ${life} | ${dps !== undefined ? Math.round(dps) : "—"} | \`${e.provider}\` |`,
    );
  }

  if (report.latestDiff) {
    const d = report.latestDiff;
    lines.push("", "#### Latest Upgrade Diff");
    const summary: string[] = [];
    if (d.levelDelta !== 0) summary.push(`Lv ${fmtSigned(d.levelDelta)}`);
    if (d.passiveDelta !== 0) summary.push(`Passives ${fmtSigned(d.passiveDelta)}`);
    const gr = d.gearResDeltas;
    if (gr.fire || gr.cold || gr.lightning || gr.chaos) {
      summary.push(
        `Gear Res F ${fmtSigned(gr.fire, "%")} / C ${fmtSigned(gr.cold, "%")} / L ${fmtSigned(gr.lightning, "%")} / Ch ${fmtSigned(gr.chaos, "%")}`,
      );
    }
    for (const [k, v] of Object.entries(d.statDeltas)) {
      summary.push(`${k} ${fmtSigned(Math.round(v * 10) / 10)}`);
    }
    if (summary.length > 0) {
      lines.push(`- Stats: ${summary.join(" | ")}`);
    }
    if (d.addedKeystones.length > 0) {
      lines.push(`- Added Keystones: ${d.addedKeystones.join(", ")}`);
    }
    if (d.removedKeystones.length > 0) {
      lines.push(`- Removed Keystones: ${d.removedKeystones.join(", ")}`);
    }
    if (d.changedSlots.length > 0) {
      lines.push("- Changed Slots:");
      for (const ch of d.changedSlots) {
        lines.push(`  - **${ch.slot}**: ${ch.before ?? "*(empty)*"} -> ${ch.after ?? "*(empty)*"}`);
      }
    }
  }

  return lines.join("\n");
}
