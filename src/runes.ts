import type {
  BuildAnalysis,
  CharacterBuildModel,
  GearResistances,
  RuneEffectKind,
  RuneOptimizationReport,
  RuneRecommendation,
  RuneTier,
  SocketedRuneInfo,
} from "./types.ts";

const RUNE_TIER_VALUES: Readonly<Record<Exclude<RuneTier, "soul_core">, Record<string, number>>> = {
  lesser: { fire_res: 10, cold_res: 10, lightning_res: 10, life: 30, mana: 25, phys_dmg: 14, armour_ev_es: 14 },
  normal: { fire_res: 14, cold_res: 14, lightning_res: 14, life: 50, mana: 40, phys_dmg: 16, armour_ev_es: 16 },
  greater: { fire_res: 18, cold_res: 18, lightning_res: 18, life: 75, mana: 60, phys_dmg: 20, armour_ev_es: 20 },
};

const ARMOUR_CORE_SLOTS = new Set(["Helmet", "Body Armour", "Gloves", "Boots"]);
const WEAPON_SLOTS = new Set(["Weapon 1", "Weapon 1 Swap", "Weapon 1 Set 3"]);

const ELE_META: Readonly<
  Record<
    "fire" | "cold" | "lightning",
    { kind: RuneEffectKind; baseName: string; resKey: keyof GearResistances; label: string }
  >
> = {
  fire: { kind: "fire_res", baseName: "Desert Rune", resKey: "fire", label: "Fire" },
  cold: { kind: "cold_res", baseName: "Glacial Rune", resKey: "cold", label: "Cold" },
  lightning: { kind: "lightning_res", baseName: "Storm Rune", resKey: "lightning", label: "Lightning" },
};

function kindToElement(kind: RuneEffectKind): "fire" | "cold" | "lightning" | null {
  if (kind === "fire_res") return "fire";
  if (kind === "cold_res") return "cold";
  if (kind === "lightning_res") return "lightning";
  return null;
}

function formatRuneName(tier: RuneTier, baseName: string): string {
  if (tier === "lesser") return `Lesser ${baseName}`;
  if (tier === "greater") return `Greater ${baseName}`;
  return baseName;
}

function parseRuneName(rawName: string): { tier: RuneTier; kind: RuneEffectKind; estimatedValue: number | null } {
  const lower = rawName.trim().toLowerCase();
  if (lower.includes("soul core")) {
    if (lower.includes("tacati")) return { tier: "soul_core", kind: "chaos_res", estimatedValue: 7 };
    if (lower.includes("citaqualotl")) return { tier: "soul_core", kind: "all_res", estimatedValue: 5 };
    if (lower.includes("azcapa")) return { tier: "soul_core", kind: "spirit", estimatedValue: 15 };
    return { tier: "soul_core", kind: "other", estimatedValue: null };
  }

  let tier: RuneTier = "normal";
  if (lower.startsWith("lesser ")) tier = "lesser";
  else if (lower.startsWith("greater ")) tier = "greater";

  let kind: RuneEffectKind = "other";
  if (lower.includes("desert rune")) kind = "fire_res";
  else if (lower.includes("glacial rune")) kind = "cold_res";
  else if (lower.includes("storm rune")) kind = "lightning_res";
  else if (lower.includes("body rune")) kind = "life";
  else if (lower.includes("mind rune")) kind = "mana";
  else if (lower.includes("iron rune")) kind = "phys_dmg";

  const tierTable = RUNE_TIER_VALUES[tier];
  const estimatedValue = kind in tierTable ? (tierTable[kind] ?? null) : null;
  return { tier, kind, estimatedValue };
}

function inferRuneFromModLine(rawMod: string): {
  runeName: string;
  tier: RuneTier;
  kind: RuneEffectKind;
  estimatedValue: number | null;
} | null {
  const fire = /\+(\d+)% to Fire Resistance/i.exec(rawMod);
  if (fire?.[1]) {
    const val = Number(fire[1]);
    const tier: RuneTier = val >= 16 ? "greater" : val >= 12 ? "normal" : "lesser";
    return { runeName: formatRuneName(tier, "Desert Rune"), tier, kind: "fire_res", estimatedValue: val };
  }
  const cold = /\+(\d+)% to Cold Resistance/i.exec(rawMod);
  if (cold?.[1]) {
    const val = Number(cold[1]);
    const tier: RuneTier = val >= 16 ? "greater" : val >= 12 ? "normal" : "lesser";
    return { runeName: formatRuneName(tier, "Glacial Rune"), tier, kind: "cold_res", estimatedValue: val };
  }
  const light = /\+(\d+)% to Lightning Resistance/i.exec(rawMod);
  if (light?.[1]) {
    const val = Number(light[1]);
    const tier: RuneTier = val >= 16 ? "greater" : val >= 12 ? "normal" : "lesser";
    return { runeName: formatRuneName(tier, "Storm Rune"), tier, kind: "lightning_res", estimatedValue: val };
  }
  const chaos = /\+(\d+)% to Chaos Resistance/i.exec(rawMod);
  if (chaos?.[1]) {
    return { runeName: "Soul Core of Tacati", tier: "soul_core", kind: "chaos_res", estimatedValue: Number(chaos[1]) };
  }
  const allRes = /\+(\d+)% to all Elemental Resistances/i.exec(rawMod);
  if (allRes?.[1]) {
    return { runeName: "Soul Core of Citaqualotl", tier: "soul_core", kind: "all_res", estimatedValue: Number(allRes[1]) };
  }
  return null;
}

/**
 * Extract socketed Runes & Soul Cores from a CharacterBuildModel (handles both PoB2 XML and GGG OAuth runeMods).
 */
export function extractSocketedRunes(build: CharacterBuildModel): SocketedRuneInfo[] {
  const out: SocketedRuneInfo[] = [];
  for (const item of build.equipment) {
    const itemLabel = item.name ? `${item.name} (${item.baseType})` : item.baseType;
    const explicitRunes = [...item.explicitMods, ...item.runeMods];
    let foundNamedInSlot = false;

    for (const line of explicitRunes) {
      const m = /^(?:Rune|Soul Core):\s*(.+)$/i.exec(line.trim());
      if (!m?.[1]) continue;
      foundNamedInSlot = true;
      const runeName = m[1].trim();
      const parsed = parseRuneName(runeName);
      out.push({
        slot: item.slot,
        itemLabel,
        runeName,
        tier: parsed.tier,
        kind: parsed.kind,
        estimatedValue: parsed.estimatedValue,
        corrupted: item.corrupted,
      });
    }

    if (!foundNamedInSlot && item.runeMods.length > 0) {
      for (const line of item.runeMods) {
        const inferred = inferRuneFromModLine(line);
        if (!inferred) continue;
        out.push({
          slot: item.slot,
          itemLabel,
          runeName: inferred.runeName,
          tier: inferred.tier,
          kind: inferred.kind,
          estimatedValue: inferred.estimatedValue,
          corrupted: item.corrupted,
        });
      }
    }
  }
  return out;
}

function zeroResDeltas(): GearResistances {
  return { fire: 0, cold: 0, lightning: 0, chaos: 0 };
}

function getEffectiveResAndOvercap(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
): { res: GearResistances; overcap: GearResistances } {
  const rs = build.reportedStats;
  return {
    res: {
      fire: rs?.FireResist ?? analysis.gearResistances.fire,
      cold: rs?.ColdResist ?? analysis.gearResistances.cold,
      lightning: rs?.LightningResist ?? analysis.gearResistances.lightning,
      chaos: rs?.ChaosResist ?? analysis.gearResistances.chaos,
    },
    overcap: {
      fire: rs?.FireResistOverCap ?? 0,
      cold: rs?.ColdResistOverCap ?? 0,
      lightning: rs?.LightningResistOverCap ?? 0,
      chaos: rs?.ChaosResistOverCap ?? 0,
    },
  };
}

/**
 * Pure Rune & Soul Core optimizer for the active build (0 network calls).
 */
export function optimizeRunes(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
): RuneOptimizationReport {
  const { res: currentResistances, overcap } = getEffectiveResAndOvercap(build, analysis);
  const projectedResistances: GearResistances = { ...currentResistances };
  const effectivePool: Record<"fire" | "cold" | "lightning", number> = {
    fire: currentResistances.fire + overcap.fire,
    cold: currentResistances.cold + overcap.cold,
    lightning: currentResistances.lightning + overcap.lightning,
  };

  const socketedRunes = extractSocketedRunes(build);
  const recommendations: RuneRecommendation[] = [];
  const notes: string[] = [];
  const hasCI = (analysis.passives?.keystones ?? []).some((k) => k.name === "Chaos Inoculation");
  const touchedIndices = new Set<number>();

  const applyResDelta = (deltas: GearResistances): void => {
    projectedResistances.fire += deltas.fire;
    projectedResistances.cold += deltas.cold;
    projectedResistances.lightning += deltas.lightning;
    projectedResistances.chaos += deltas.chaos;
    effectivePool.fire += deltas.fire;
    effectivePool.cold += deltas.cold;
    effectivePool.lightning += deltas.lightning;
  };

  const mostNeededElement = (): "fire" | "cold" | "lightning" | null => {
    const candidates: Array<{ el: "fire" | "cold" | "lightning"; val: number }> = [
      { el: "fire", val: Math.min(75, effectivePool.fire) },
      { el: "cold", val: Math.min(75, effectivePool.cold) },
      { el: "lightning", val: Math.min(75, effectivePool.lightning) },
    ];
    const uncapped = candidates.filter((c) => c.val < 75).sort((a, b) => a.val - b.val);
    return uncapped[0]?.el ?? null;
  };

  // Rule A: Upgrade Lesser/Normal elemental resistance runes to Greater for elements currently below 75%.
  socketedRunes.forEach((rune, idx) => {
    if (rune.corrupted || !ARMOUR_CORE_SLOTS.has(rune.slot)) return;
    if (rune.tier !== "lesser" && rune.tier !== "normal") return;
    const el = kindToElement(rune.kind);
    if (!el || effectivePool[el] >= 75) return;
    const curVal = rune.estimatedValue ?? (rune.tier === "lesser" ? 10 : 14);
    const gain = 18 - curVal;
    if (gain <= 0) return;

    const meta = ELE_META[el];
    const resDeltas = zeroResDeltas();
    resDeltas[meta.resKey] = gain;
    recommendations.push({
      slot: rune.slot,
      itemLabel: rune.itemLabel,
      action: "upgrade_tier",
      currentRune: rune.runeName,
      suggestedRune: `Greater ${meta.baseName}`,
      reason: `${meta.label} Resistance is ${effectivePool[el]}% (< 75% cap); upgrading gives +${gain}% ${meta.label} Res.`,
      resDeltas,
    });
    applyResDelta(resDeltas);
    touchedIndices.add(idx);
  });

  // Rule B: Swap resistance runes from overcapped/excess elements to uncapped elements.
  for (let pass = 0; pass < socketedRunes.length; pass += 1) {
    const targetEl = mostNeededElement();
    if (!targetEl) break;

    let bestIdx = -1;
    let bestExcess = -Infinity;
    socketedRunes.forEach((rune, idx) => {
      if (touchedIndices.has(idx) || rune.corrupted || !ARMOUR_CORE_SLOTS.has(rune.slot)) return;
      const srcEl = kindToElement(rune.kind);
      if (!srcEl || srcEl === targetEl) return;
      const curVal = rune.estimatedValue ?? 14;
      const srcAfter = effectivePool[srcEl] - curVal;
      const targetVal = effectivePool[targetEl];
      // Allow swap if source stays >= 75% OR strictly shrinks total deficit.
      const beforeDeficit = Math.max(0, 75 - effectivePool[srcEl]) + Math.max(0, 75 - targetVal);
      const afterDeficit = Math.max(0, 75 - srcAfter) + Math.max(0, 75 - (targetVal + 18));
      const excess = effectivePool[srcEl] - targetVal;
      if ((srcAfter >= 75 || afterDeficit < beforeDeficit) && excess > bestExcess && excess >= 10) {
        bestExcess = excess;
        bestIdx = idx;
      }
    });

    if (bestIdx < 0) break;
    const rune = socketedRunes[bestIdx];
    if (!rune) break;
    const srcEl = kindToElement(rune.kind);
    if (!srcEl) break;
    const curVal = rune.estimatedValue ?? 14;
    const targetMeta = ELE_META[targetEl];
    const srcMeta = ELE_META[srcEl];
    const resDeltas = zeroResDeltas();
    resDeltas[srcMeta.resKey] = -curVal;
    resDeltas[targetMeta.resKey] = 18;
    recommendations.push({
      slot: rune.slot,
      itemLabel: rune.itemLabel,
      action: "swap_element",
      currentRune: rune.runeName,
      suggestedRune: `Greater ${targetMeta.baseName}`,
      reason: `${srcMeta.label} has headroom (${effectivePool[srcEl]}%) while ${targetMeta.label} is ${effectivePool[targetEl]}%.`,
      resDeltas,
    });
    applyResDelta(resDeltas);
    touchedIndices.add(bestIdx);
  }

  // Rule C: Upgrade Lesser Iron Runes on active weapons at Lv 50+.
  if (build.level >= 50) {
    for (const rune of socketedRunes) {
      if (rune.corrupted || !WEAPON_SLOTS.has(rune.slot)) continue;
      if (rune.kind === "phys_dmg" && rune.tier === "lesser") {
        recommendations.push({
          slot: rune.slot,
          itemLabel: rune.itemLabel,
          action: "upgrade_tier",
          currentRune: rune.runeName,
          suggestedRune: "Greater Iron Rune",
          reason: "Upgrades local Physical Damage rune from ~14% to ~20% (multiplicative weapon scaling).",
          resDeltas: zeroResDeltas(),
          otherGain: "+~6% local phys dmg per rune",
        });
      }
    }
  }

  // Rule D: Suggest socketing missing runes on non-corrupted Rare/Unique core armour while resistances are uncapped.
  if (build.level >= 40) {
    const slotsWithRunes = new Set(socketedRunes.map((r) => r.slot));
    for (const item of build.equipment) {
      if (!ARMOUR_CORE_SLOTS.has(item.slot) || item.corrupted || slotsWithRunes.has(item.slot)) continue;
      if (item.rarity !== "RARE" && item.rarity !== "UNIQUE") continue;
      const targetEl = mostNeededElement();
      if (!targetEl) break;
      const targetMeta = ELE_META[targetEl];
      const resDeltas = zeroResDeltas();
      resDeltas[targetMeta.resKey] = 18;
      recommendations.push({
        slot: item.slot,
        itemLabel: item.name ? `${item.name} (${item.baseType})` : item.baseType,
        action: "add_socket_rune",
        currentRune: null,
        suggestedRune: `Greater ${targetMeta.baseName}`,
        reason: `No socketed Rune detected in ${item.slot}; adding a socket + Greater ${targetMeta.baseName} fixes ${targetMeta.label} Res (${effectivePool[targetEl]}%).`,
        resDeltas,
      });
      applyResDelta(resDeltas);
    }
  }

  // Cap displayed projected resistances at 75 for snapshot-based stats (note overcap separately).
  const hasSnapshotRes =
    build.reportedStats?.FireResist !== undefined &&
    build.reportedStats?.ColdResist !== undefined &&
    build.reportedStats?.LightningResist !== undefined;
  if (hasSnapshotRes) {
    projectedResistances.fire = Math.min(75, effectivePool.fire);
    projectedResistances.cold = Math.min(75, effectivePool.cold);
    projectedResistances.lightning = Math.min(75, effectivePool.lightning);
  }

  if (build.level >= 60 && !hasCI && currentResistances.chaos <= 0) {
    notes.push(
      "Chaos Resistance is <= 0% — consider Soul Core of Tacati (+7% Chaos Res) once elemental resistances are capped.",
    );
  }
  notes.push(
    "Rune values use PoE 2 tier estimates (Lesser +10%, Normal +14%, Greater +18% ele res; +7% Chaos for Tacati). Swapping runes requires replacing the existing socketed rune in-game.",
  );

  return {
    ok: true,
    characterName: build.name,
    currentResistances,
    projectedResistances,
    socketedRunes,
    recommendations,
    notes,
  };
}

function formatRes(r: GearResistances): string {
  return `F ${r.fire}% / C ${r.cold}% / L ${r.lightning}% / Ch ${r.chaos}%`;
}

function formatResDelta(d: GearResistances): string {
  const parts: string[] = [];
  if (d.fire !== 0) parts.push(`${d.fire > 0 ? "+" : ""}${d.fire}% Fire`);
  if (d.cold !== 0) parts.push(`${d.cold > 0 ? "+" : ""}${d.cold}% Cold`);
  if (d.lightning !== 0) parts.push(`${d.lightning > 0 ? "+" : ""}${d.lightning}% Lightning`);
  if (d.chaos !== 0) parts.push(`${d.chaos > 0 ? "+" : ""}${d.chaos}% Chaos`);
  return parts.join(", ");
}

export function formatRuneOptimizationMarkdown(report: RuneOptimizationReport): string {
  if (!report.ok) {
    return `### Rune & Soul Core Optimizer\n- ${report.error}`;
  }
  const lines: string[] = [];
  lines.push(`### Rune & Soul Core Optimizer — ${report.characterName}`);
  lines.push(`- Current Resistances: **${formatRes(report.currentResistances)}**`);
  lines.push(`- Projected After Runes: **${formatRes(report.projectedResistances)}**`);
  lines.push(`- Detected Socketed Runes: **${report.socketedRunes.length}**`);

  if (report.recommendations.length === 0) {
    lines.push("", "No immediate Rune/Soul Core upgrades or swaps recommended.");
  } else {
    lines.push("", "#### Recommended Changes");
    report.recommendations.forEach((rec, idx) => {
      const deltaText = formatResDelta(rec.resDeltas) || rec.otherGain || "";
      const swap = rec.currentRune ? `\`${rec.currentRune}\` -> \`${rec.suggestedRune}\`` : `Socket \`${rec.suggestedRune}\``;
      lines.push(
        `${idx + 1}. **${rec.slot}** (${rec.itemLabel}): ${swap}${deltaText ? ` (${deltaText})` : ""}`,
      );
      lines.push(`   - ${rec.reason}`);
    });
  }

  for (const n of report.notes) {
    lines.push("", `> ${n}`);
  }
  return lines.join("\n");
}
