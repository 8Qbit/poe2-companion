import { getItemAllMods, summarizeModLines } from "./character.ts";
import { computeMetricDeltas, formatDeltaHighlights, formatMetricsLine } from "./evaluator.ts";
import { recordHudFeed } from "./http-cache.ts";
import { optimizeRunes } from "./runes.ts";
import { loadActiveBuildWithPassives } from "./sync.ts";
import { resolveCategory, searchTradeItems, tradeListingToHudTooltip } from "./trade.ts";
import type {
  BuildAnalysis,
  CharacterBuildModel,
  CharacterItem,
  CompanionConfig,
  GearResistances,
  ItemStatSummary,
  RankedUpgradeCandidate,
  ResistancePlanParams,
  ResistancePlanResult,
  RuneRecommendation,
  SlotPlanPick,
  TradeListingItem,
  TradeSearchParams,
  TradeSearchResult,
  TradeStatFilterInput,
  UpgradeFocus,
  UpgradeSearchParams,
  UpgradeSearchResult,
} from "./types.ts";

const SLOT_ALIASES: Readonly<Record<string, string>> = {
  boots: "Boots",
  boot: "Boots",
  helmet: "Helmet",
  helm: "Helmet",
  chest: "Body Armour",
  body: "Body Armour",
  "body armour": "Body Armour",
  "body armor": "Body Armour",
  bodyarmour: "Body Armour",
  gloves: "Gloves",
  glove: "Gloves",
  belt: "Belt",
  amulet: "Amulet",
  "ring 1": "Ring 1",
  ring1: "Ring 1",
  "ring 2": "Ring 2",
  ring2: "Ring 2",
  "weapon 1": "Weapon 1",
  weapon1: "Weapon 1",
  weapon: "Weapon 1",
  mainhand: "Weapon 1",
  "weapon 1 swap": "Weapon 1 Swap",
  "weapon 2": "Weapon 2",
  weapon2: "Weapon 2",
  offhand: "Weapon 2",
  shield: "Weapon 2",
};

const ARMOUR_JEWELLERY_SLOTS = [
  "Boots",
  "Helmet",
  "Gloves",
  "Body Armour",
  "Belt",
  "Amulet",
  "Ring 1",
  "Ring 2",
] as const;

function scoreItemDefense(stats: ItemStatSummary): number {
  return (
    stats.fireRes +
    stats.coldRes +
    stats.lightningRes +
    stats.chaosRes * 1.5 +
    stats.flatLife * 0.4 +
    stats.flatEnergyShield * 0.3 +
    stats.movementSpeed * 2
  );
}

function inferCategoryForSlot(slot: string, equipped: CharacterItem | null): string {
  const s = slot.toLowerCase();
  if (s === "boots") return "armour.boots";
  if (s === "helmet") return "armour.helmet";
  if (s === "body armour") return "armour.chest";
  if (s === "gloves") return "armour.gloves";
  if (s === "belt") return "accessory.belt";
  if (s === "amulet") return "accessory.amulet";
  if (s.startsWith("ring")) return "accessory.ring";

  const base = (equipped?.baseType ?? "").toLowerCase();
  if (s === "weapon 2") {
    if (base.includes("buckler")) return "armour.buckler";
    if (base.includes("shield")) return "armour.shield";
    if (base.includes("focus")) return "armour.focus";
    if (base.includes("quiver")) return "armour.quiver";
    return "armour.shield";
  }
  if (base.includes("maul") || base.includes("greatmace") || base.includes("greathammer") || base.includes("hammer")) {
    return "weapon.twomace";
  }
  if (base.includes("quarterstaff") || base.includes("warstaff")) return "weapon.warstaff";
  if (base.includes("staff")) return "weapon.staff";
  if (base.includes("wand")) return "weapon.wand";
  if (base.includes("sceptre")) return "weapon.sceptre";
  if (base.includes("crossbow")) return "weapon.crossbow";
  if (base.includes("bow")) return "weapon.bow";
  if (base.includes("spear")) return "weapon.spear";
  if (base.includes("flail")) return "weapon.flail";
  if (base.includes("dagger")) return "weapon.dagger";
  if (base.includes("claw")) return "weapon.claw";
  if (base.includes("sword")) return "weapon.twosword";
  if (base.includes("axe")) return "weapon.twoaxe";
  if (base.includes("mace")) return "weapon.onemace";
  return resolveCategory(slot) ?? "weapon";
}

function resolveTargetSlot(
  build: CharacterBuildModel,
  rawSlot?: string,
): { targetSlot: string; equippedItem: CharacterItem | null } {
  const find = (slot: string): CharacterItem | null =>
    build.equipment.find((e) => e.slot.toLowerCase() === slot.toLowerCase()) ?? null;

  if (rawSlot?.trim()) {
    const key = rawSlot.trim().toLowerCase();
    if (key === "ring" || key === "rings") {
      const r1 = find("Ring 1");
      const r2 = find("Ring 2");
      if (!r1) return { targetSlot: "Ring 1", equippedItem: null };
      if (!r2) return { targetSlot: "Ring 2", equippedItem: null };
      const s1 = scoreItemDefense(summarizeModLines(getItemAllMods(r1)));
      const s2 = scoreItemDefense(summarizeModLines(getItemAllMods(r2)));
      return s1 <= s2
        ? { targetSlot: "Ring 1", equippedItem: r1 }
        : { targetSlot: "Ring 2", equippedItem: r2 };
    }
    const mapped = SLOT_ALIASES[key] ?? rawSlot.trim();
    return { targetSlot: mapped, equippedItem: find(mapped) };
  }

  // Auto-pick: empty core armour/jewellery slot first, otherwise lowest-scoring equipped slot.
  for (const slot of ARMOUR_JEWELLERY_SLOTS) {
    if (!find(slot)) return { targetSlot: slot, equippedItem: null };
  }
  let weakestSlot: string = "Boots";
  let weakestItem: CharacterItem | null = null;
  let weakestScore = Infinity;
  for (const slot of ARMOUR_JEWELLERY_SLOTS) {
    const item = find(slot);
    if (!item) continue;
    const score = scoreItemDefense(summarizeModLines(getItemAllMods(item)));
    if (score < weakestScore) {
      weakestScore = score;
      weakestSlot = slot;
      weakestItem = item;
    }
  }
  return { targetSlot: weakestSlot, equippedItem: weakestItem };
}

function getEffectiveResistances(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
): { fire: number; cold: number; lightning: number; chaos: number } {
  const rs = build.reportedStats;
  return {
    fire: rs?.FireResist ?? analysis.gearResistances.fire,
    cold: rs?.ColdResist ?? analysis.gearResistances.cold,
    lightning: rs?.LightningResist ?? analysis.gearResistances.lightning,
    chaos: rs?.ChaosResist ?? analysis.gearResistances.chaos,
  };
}

export interface DerivedUpgradePlan {
  targetSlot: string;
  resolvedCategory: string;
  equippedItem: CharacterItem | null;
  focus: UpgradeFocus;
  appliedCaps: {
    maxLevel: number;
    maxStr?: number;
    maxDex?: number;
    maxInt?: number;
  };
  appliedFilters: string[];
  primaryParams: TradeSearchParams;
  relaxedParams: TradeSearchParams;
}

/**
 * Pure planner translating a character's build gaps, attribute margins, and caps into Trade2 search params.
 */
export function deriveUpgradePlan(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
  params: UpgradeSearchParams = {},
  effectiveResOverride?: GearResistances,
): DerivedUpgradePlan {
  const { targetSlot, equippedItem } = resolveTargetSlot(build, params.slot);
  const resolvedCategory = inferCategoryForSlot(targetSlot, equippedItem);
  const isWeapon = resolvedCategory.startsWith("weapon");
  const focus: UpgradeFocus = params.focus ?? "auto";
  const equippedStats = equippedItem ? summarizeModLines(getItemAllMods(equippedItem)) : null;

  const rs = build.reportedStats;
  const appliedCaps: DerivedUpgradePlan["appliedCaps"] = {
    maxLevel: build.level,
  };
  if (rs?.Str !== undefined && rs.Str > 0) {
    appliedCaps.maxStr = Math.max(0, Math.floor(rs.Str - (equippedStats?.strength ?? 0)));
  }
  if (rs?.Dex !== undefined && rs.Dex > 0) {
    appliedCaps.maxDex = Math.max(0, Math.floor(rs.Dex - (equippedStats?.dexterity ?? 0)));
  }
  if (rs?.Int !== undefined && rs.Int > 0) {
    appliedCaps.maxInt = Math.max(0, Math.floor(rs.Int - (equippedStats?.intelligence ?? 0)));
  }

  const baseParams: TradeSearchParams = {
    league: params.league,
    category: resolvedCategory,
    maxLevel: appliedCaps.maxLevel,
    ...(appliedCaps.maxStr !== undefined ? { maxStr: appliedCaps.maxStr } : {}),
    ...(appliedCaps.maxDex !== undefined ? { maxDex: appliedCaps.maxDex } : {}),
    ...(appliedCaps.maxInt !== undefined ? { maxInt: appliedCaps.maxInt } : {}),
    ...(params.maxPrice !== undefined ? { maxPrice: params.maxPrice } : {}),
    ...(params.priceCurrency ? { priceCurrency: params.priceCurrency } : {}),
    status: params.status ?? "securable",
    limit: 10,
  };

  const statFilters: TradeStatFilterInput[] = [];
  const appliedFilters: string[] = [];
  let sort: TradeSearchParams["sort"] = "price";
  const eqFilters: Partial<TradeSearchParams> = {};

  if (focus === "dps" || (isWeapon && focus === "auto")) {
    sort = "pdps";
    const currentPdps = equippedItem?.metrics?.pdps;
    if (currentPdps !== undefined && currentPdps > 0) {
      eqFilters.minPdps = Math.round(currentPdps * 1.1);
      appliedFilters.push(`pDPS >= ${eqFilters.minPdps}`);
    } else {
      appliedFilters.push("sort=pdps");
    }
  } else {
    const effRes = effectiveResOverride ?? getEffectiveResistances(build, analysis);
    const missingEle = [
      { label: "fire resistance", val: effRes.fire },
      { label: "cold resistance", val: effRes.cold },
      { label: "lightning resistance", val: effRes.lightning },
    ]
      .filter((r) => r.val < 75)
      .sort((a, b) => a.val - b.val);

    if (targetSlot === "Boots") {
      const msMin = build.level >= 30 ? Math.max(15, equippedStats?.movementSpeed ?? 0) : 10;
      statFilters.push({ text: "movement speed", min: msMin });
      appliedFilters.push(`Movement Speed >= ${msMin}%`);
    }

    if (missingEle[0] && (focus === "auto" || focus === "resistances")) {
      const resMin = build.level >= 40 ? 20 : 12;
      statFilters.push({ text: missingEle[0].label, min: resMin });
      appliedFilters.push(`${missingEle[0].label} >= ${resMin}%`);
    }

    const preferEs =
      focus === "es" ||
      (focus === "auto" &&
        ((rs?.EnergyShield ?? 0) > (rs?.Life ?? 0) ||
          analysis.gearTotals.flatEnergyShield > analysis.gearTotals.flatLife));

    if (statFilters.length < 3 && (focus === "life" || (focus === "auto" && !preferEs))) {
      const lifeMin = build.level >= 40 ? 50 : 25;
      statFilters.push({ text: "maximum life", min: lifeMin });
      appliedFilters.push(`maximum life >= ${lifeMin}`);
    } else if (statFilters.length < 3 && preferEs) {
      const esMin = build.level >= 40 ? 40 : 15;
      statFilters.push({ text: "maximum energy shield", min: esMin });
      appliedFilters.push(`maximum energy shield >= ${esMin}`);
    }
  }

  const primaryParams: TradeSearchParams = {
    ...baseParams,
    ...eqFilters,
    sort,
    stats: statFilters,
  };

  const relaxedParams: TradeSearchParams = {
    ...baseParams,
    sort,
    stats: statFilters.slice(0, 1),
  };

  return {
    targetSlot,
    resolvedCategory,
    equippedItem,
    focus,
    appliedCaps,
    appliedFilters,
    primaryParams,
    relaxedParams,
  };
}

/**
 * Pure scorer ranking Trade2 listings by net build utility (uncapped res, life/ES, MS, DPS, keystone & attr safety).
 */
export function rankUpgradeListings(
  listings: TradeListingItem[],
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
  targetSlot: string,
  equippedItem: CharacterItem | null,
  focus: UpgradeFocus = "auto",
  effectiveResOverride?: GearResistances,
): RankedUpgradeCandidate[] {
  const emptyStats: ItemStatSummary = {
    fireRes: 0,
    coldRes: 0,
    lightningRes: 0,
    chaosRes: 0,
    flatLife: 0,
    flatEnergyShield: 0,
    flatMana: 0,
    strength: 0,
    dexterity: 0,
    intelligence: 0,
    movementSpeed: 0,
    spirit: 0,
  };
  const equippedStats = equippedItem ? summarizeModLines(getItemAllMods(equippedItem)) : emptyStats;
  const effRes = effectiveResOverride ?? getEffectiveResistances(build, analysis);
  const keystones = new Set((analysis.passives?.keystones ?? []).map((k) => k.name));
  const hasCI = keystones.has("Chaos Inoculation");
  const hasIronReflexes = keystones.has("Iron Reflexes");
  const rs = build.reportedStats;
  const preferEs =
    focus === "es" ||
    (focus === "auto" &&
      ((rs?.EnergyShield ?? 0) > (rs?.Life ?? 0) ||
        analysis.gearTotals.flatEnergyShield > analysis.gearTotals.flatLife));
  const isWeapon = targetSlot.startsWith("Weapon 1");

  const resWeight = (val: number): number => (val < 75 ? 2.2 : 0.5);

  const ranked = listings.map((listing): RankedUpgradeCandidate => {
    const mods = [...listing.enchants, ...listing.runes, ...listing.implicits, ...listing.explicits];
    const candStats = summarizeModLines(mods);
    const statDeltas: ItemStatSummary = {
      fireRes: candStats.fireRes - equippedStats.fireRes,
      coldRes: candStats.coldRes - equippedStats.coldRes,
      lightningRes: candStats.lightningRes - equippedStats.lightningRes,
      chaosRes: candStats.chaosRes - equippedStats.chaosRes,
      flatLife: candStats.flatLife - equippedStats.flatLife,
      flatEnergyShield: candStats.flatEnergyShield - equippedStats.flatEnergyShield,
      flatMana: candStats.flatMana - equippedStats.flatMana,
      strength: candStats.strength - equippedStats.strength,
      dexterity: candStats.dexterity - equippedStats.dexterity,
      intelligence: candStats.intelligence - equippedStats.intelligence,
      movementSpeed: candStats.movementSpeed - equippedStats.movementSpeed,
      spirit: candStats.spirit - equippedStats.spirit,
    };
    const metricDeltas = computeMetricDeltas(listing.metrics ?? null, equippedItem?.metrics ?? null);

    let score = 0;
    score += statDeltas.fireRes * resWeight(effRes.fire);
    score += statDeltas.coldRes * resWeight(effRes.cold);
    score += statDeltas.lightningRes * resWeight(effRes.lightning);
    score += hasCI ? 0 : statDeltas.chaosRes * (effRes.chaos < 30 ? 1.8 : 0.8);
    score += statDeltas.flatLife * (preferEs ? 0.1 : 0.55);
    score += statDeltas.flatEnergyShield * (preferEs ? 0.55 : 0.15);
    score += statDeltas.movementSpeed * (targetSlot === "Boots" ? 3.0 : 1.0);
    score += statDeltas.spirit * 2.5;

    if (isWeapon || focus === "dps") {
      score += (metricDeltas?.pdps ?? listing.metrics?.pdps ?? 0) * 0.5;
      score += (metricDeltas?.edps ?? 0) * 0.35;
    } else if (metricDeltas) {
      const arDelta = (metricDeltas.armour ?? 0) + (hasIronReflexes ? (metricDeltas.evasion ?? 0) : 0);
      const evDelta = hasIronReflexes ? 0 : (metricDeltas.evasion ?? 0);
      score += arDelta * 0.08 + evDelta * 0.06 + (metricDeltas.es ?? 0) * 0.15 + (metricDeltas.block ?? 0) * 2.5;
    }

    const warnings: string[] = [];
    if (rs) {
      for (const [label, curKey, reqKey, deltaVal] of [
        ["Str", "Str", "ReqStr", statDeltas.strength],
        ["Dex", "Dex", "ReqDex", statDeltas.dexterity],
        ["Int", "Int", "ReqInt", statDeltas.intelligence],
      ] as const) {
        const cur = rs[curKey];
        const req = rs[reqKey];
        if (cur !== undefined && req !== undefined && cur + deltaVal < req) {
          warnings.push(`Drops ${label} to ${cur + deltaVal}/${req} (below requirement).`);
          score -= 120;
        }
      }
    }

    const highlights = [
      ...(metricDeltas ? formatMetricsLine(metricDeltas, true) : listing.metrics ? formatMetricsLine(listing.metrics) : []),
      ...formatDeltaHighlights(statDeltas),
    ];

    return {
      listing,
      score: Math.round(score * 10) / 10,
      statDeltas,
      metricDeltas,
      highlights,
      warnings,
    };
  });

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.listing.price?.amount ?? Infinity) - (b.listing.price?.amount ?? Infinity);
  });
  return ranked;
}

export async function findBuildUpgrades(
  config: CompanionConfig,
  params: UpgradeSearchParams = {},
  effectiveResOverride?: GearResistances,
): Promise<UpgradeSearchResult> {
  const active = await loadActiveBuildWithPassives(config);
  if (!active) {
    return {
      ok: false,
      error: "No active build synced yet. Run `sync_active_character` first.",
    };
  }
  const plan = deriveUpgradePlan(active.build, active.analysis, params, effectiveResOverride);
  let res: TradeSearchResult = await searchTradeItems(config, plan.primaryParams);
  let relaxedFallback = false;

  if (res.ok && res.listings.length === 0 && plan.primaryParams.stats?.length) {
    const fallback = await searchTradeItems(config, plan.relaxedParams);
    if (fallback.ok && fallback.listings.length > 0) {
      res = fallback;
      relaxedFallback = true;
    }
  }
  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? 3)), 10);
  const ranked = rankUpgradeListings(
    res.listings,
    active.build,
    active.analysis,
    plan.targetSlot,
    plan.equippedItem,
    plan.focus,
    effectiveResOverride,
  ).slice(0, limit);

  const equippedLabel = plan.equippedItem
    ? plan.equippedItem.name
      ? `${plan.equippedItem.name} (${plan.equippedItem.baseType})`
      : plan.equippedItem.baseType
    : null;

  const result: UpgradeSearchResult = {
    ok: true,
    characterName: active.build.name,
    targetSlot: plan.targetSlot,
    resolvedCategory: plan.resolvedCategory,
    equippedLabel,
    focus: plan.focus,
    appliedCaps: plan.appliedCaps,
    appliedFilters: plan.appliedFilters,
    relaxedFallback,
    totalMatches: res.total,
    tradeUrl: res.tradeUrl,
    candidates: ranked,
  };
  recordHudFeed(config, {
    kind: "upgrades",
    title: `Upgrades: ${plan.targetSlot}`,
    subtitle: `${active.build.name} • ${res.total} matches (${plan.focus})`,
    tradeUrl: res.tradeUrl,
    items: ranked.map((c) => {
      const it = c.listing;
      return {
        label: it.name ? `${it.name} (${it.baseType})` : it.baseType,
        price: it.price ? `${it.price.amount} ${it.price.currency}` : "unpriced",
        badge: `score ${c.score}`,
        details: c.highlights.slice(0, 6).join(" | "),
        tradeUrl: res.tradeUrl,
        teleportUrl: it.itemUrl,
        tooltip: tradeListingToHudTooltip(it, c.highlights),
      };
    }),
    warnings: ranked.flatMap((c) => c.warnings).slice(0, 3),
  });
  return result;
}

export function formatUpgradeSearchMarkdown(res: UpgradeSearchResult): string {
  if (!res.ok) {
    return `### Build-Aware Upgrade Search\n- ${res.error}`;
  }
  const lines: string[] = [];
  const capParts = [`Lv <= ${res.appliedCaps.maxLevel}`];
  if (res.appliedCaps.maxStr !== undefined) capParts.push(`Str <= ${res.appliedCaps.maxStr}`);
  if (res.appliedCaps.maxDex !== undefined) capParts.push(`Dex <= ${res.appliedCaps.maxDex}`);
  if (res.appliedCaps.maxInt !== undefined) capParts.push(`Int <= ${res.appliedCaps.maxInt}`);

  lines.push(`### Smart Upgrade Recommendations — ${res.characterName} (${res.targetSlot})`);
  lines.push(`- Equipped: ${res.equippedLabel ?? "*(empty)*"} | Category: \`${res.resolvedCategory}\` | Focus: \`${res.focus}\``);
  lines.push(`- Caps: ${capParts.join(" | ")}${res.appliedFilters.length > 0 ? ` | Filters: ${res.appliedFilters.join(", ")}` : ""}`);
  if (res.relaxedFallback) {
    lines.push("- Note: Relaxed secondary stat filters because the strict query returned 0 matches.");
  }
  lines.push(`- Matches: **${res.totalMatches}** | Open Trade2: ${res.tradeUrl}`);

  if (res.candidates.length === 0) {
    lines.push("", "No matching upgrades found under these constraints.");
    return lines.join("\n");
  }

  lines.push("");
  res.candidates.forEach((c, idx) => {
    const it = c.listing;
    const label = it.name ? `**${it.name}** (${it.baseType})` : `**${it.baseType}**`;
    const price = it.price ? `${it.price.amount} ${it.price.currency}` : "unpriced";
    lines.push(`${idx + 1}. ${label} [${it.rarity}] — **${price}** (score **${c.score}**)`);
    if (c.highlights.length > 0) {
      lines.push(`   - Net Delta: ${c.highlights.slice(0, 8).join(" | ")}`);
    }
    for (const w of c.warnings) {
      lines.push(`   - Warning: ${w}`);
    }
  });

  return lines.join("\n");
}

function elementalDeficit(res: GearResistances): number {
  return Math.max(0, 75 - res.fire) + Math.max(0, 75 - res.cold) + Math.max(0, 75 - res.lightning);
}

function applyResDeltas(base: GearResistances, d: ItemStatSummary): GearResistances {
  return {
    fire: base.fire + d.fireRes,
    cold: base.cold + d.coldRes,
    lightning: base.lightning + d.lightningRes,
    chaos: base.chaos + d.chaosRes,
  };
}

/**
 * Pure combinator choosing the best 1-3 slot upgrade bundle within totalBudget that minimizes resistance deficit.
 */
export function selectBestSlotCombination(
  slotOptions: Array<{
    slot: string;
    equippedLabel: string | null;
    tradeUrl: string;
    budgetAllocated: number;
    candidates: RankedUpgradeCandidate[];
  }>,
  baseResistances: GearResistances,
  totalBudget: number,
): { picks: SlotPlanPick[]; projectedResistances: GearResistances; estimatedTotalCost: number; remainingDeficit: number } {
  let bestScore = -Infinity;
  let bestPicks: SlotPlanPick[] = [];
  let bestProj: GearResistances = { ...baseResistances };
  let bestCost = 0;

  const baseDeficit = elementalDeficit(baseResistances);
  const maxCheck = slotOptions.length;

  const evaluateCombo = (chosen: SlotPlanPick[]): void => {
    const cost = chosen.reduce((sum, p) => sum + (p.candidate.listing.price?.amount ?? 0), 0);
    if (totalBudget > 0 && cost > totalBudget) return;
    let proj: GearResistances = { ...baseResistances };
    let utility = 0;
    for (const p of chosen) {
      proj = applyResDeltas(proj, p.candidate.statDeltas);
      utility += p.candidate.score;
    }
    const afterDeficit = elementalDeficit(proj);
    const closed = baseDeficit - afterDeficit;
    const capBonus = afterDeficit === 0 ? 60 : 0;
    const score = closed * 4 + capBonus + utility * 0.25 - cost * 1.5;
    if (score > bestScore) {
      bestScore = score;
      bestPicks = chosen;
      bestProj = proj;
      bestCost = Math.round(cost * 100) / 100;
    }
  };

  // Baseline: keep current gear (never recommend swaps that worsen total deficit).
  evaluateCombo([]);

  // Single-slot options
  for (const s of slotOptions) {
    for (const c of s.candidates.slice(0, 4)) {
      evaluateCombo([{
        slot: s.slot,
        equippedLabel: s.equippedLabel,
        candidate: c,
        tradeUrl: s.tradeUrl,
        budgetAllocated: s.budgetAllocated,
      }]);
    }
  }

  // Two-slot combinations
  for (let i = 0; i < maxCheck; i += 1) {
    for (let j = i + 1; j < maxCheck; j += 1) {
      const s1 = slotOptions[i];
      const s2 = slotOptions[j];
      if (!s1 || !s2) continue;
      for (const c1 of s1.candidates.slice(0, 3)) {
        for (const c2 of s2.candidates.slice(0, 3)) {
          evaluateCombo([
            { slot: s1.slot, equippedLabel: s1.equippedLabel, candidate: c1, tradeUrl: s1.tradeUrl, budgetAllocated: s1.budgetAllocated },
            { slot: s2.slot, equippedLabel: s2.equippedLabel, candidate: c2, tradeUrl: s2.tradeUrl, budgetAllocated: s2.budgetAllocated },
          ]);
        }
      }
    }
  }

  return {
    picks: bestPicks,
    projectedResistances: bestProj,
    estimatedTotalCost: bestCost,
    remainingDeficit: elementalDeficit(bestProj),
  };
}

/**
 * Multi-slot resistance & budget planner combining zero-cost Rune swaps with optimal Trade2 upgrades.
 */
export async function planResistanceFix(
  config: CompanionConfig,
  params: ResistancePlanParams = {},
): Promise<ResistancePlanResult> {
  const active = await loadActiveBuildWithPassives(config);
  if (!active) {
    return {
      ok: false,
      error: "No active build synced yet. Run `sync_active_character` first.",
    };
  }

  const totalBudget = Math.max(0, params.totalBudget ?? 10);
  const priceCurrency = params.priceCurrency?.trim() || "exalted";
  const maxSlots = Math.min(Math.max(1, Math.trunc(params.maxSlots ?? 2)), 3);
  const includeRuneSwaps = params.includeRuneSwaps !== false;
  const beforeResistances = getEffectiveResistances(active.build, active.analysis);

  let runeRecommendations: RuneRecommendation[] = [];
  let afterRuneResistances: GearResistances = { ...beforeResistances };
  if (includeRuneSwaps) {
    const runeReport = optimizeRunes(active.build, active.analysis);
    if (runeReport.ok) {
      runeRecommendations = runeReport.recommendations.filter(
        (r) => r.resDeltas.fire !== 0 || r.resDeltas.cold !== 0 || r.resDeltas.lightning !== 0 || r.resDeltas.chaos !== 0,
      );
      afterRuneResistances = { ...runeReport.projectedResistances };
    }
  }

  if (elementalDeficit(afterRuneResistances) === 0) {
    return {
      ok: true,
      characterName: active.build.name,
      totalBudget,
      priceCurrency,
      beforeResistances,
      afterRuneResistances,
      projectedResistances: afterRuneResistances,
      runeRecommendations,
      slotPicks: [],
      estimatedTotalCost: 0,
      remainingDeficit: 0,
      warnings: [],
    };
  }

  const candidateSlots: string[] =
    params.slots && params.slots.length > 0
      ? params.slots.slice(0, maxSlots)
      : (() => {
          const scored = ARMOUR_JEWELLERY_SLOTS.map((slot) => {
            const it = active.build.equipment.find((e) => e.slot === slot) ?? null;
            const score = it ? scoreItemDefense(summarizeModLines(getItemAllMods(it))) : -1000;
            return { slot, score };
          }).sort((a, b) => a.score - b.score);
          return scored.slice(0, maxSlots).map((s) => s.slot);
        })();

  const perSlotBudget = totalBudget > 0 ? Math.max(1, Math.round((totalBudget / Math.max(1, candidateSlots.length)) * 10) / 10) : undefined;
  const slotOptions: Array<{
    slot: string;
    equippedLabel: string | null;
    tradeUrl: string;
    budgetAllocated: number;
    candidates: RankedUpgradeCandidate[];
  }> = [];
  const warnings: string[] = [];

  for (const slot of candidateSlots) {
    const res = await findBuildUpgrades(
      config,
      {
        slot,
        focus: "resistances",
        maxPrice: perSlotBudget,
        priceCurrency: priceCurrency === "any" ? undefined : priceCurrency,
        status: params.status ?? "securable",
        league: params.league,
        limit: 4,
      },
      afterRuneResistances,
    );
    if (!res.ok) {
      warnings.push(`${slot}: ${res.error}`);
      continue;
    }
    if (res.candidates.length === 0) {
      warnings.push(`${slot}: no affordable matches under ${perSlotBudget ?? "unlimited"} ${priceCurrency}.`);
      continue;
    }
    slotOptions.push({
      slot: res.targetSlot,
      equippedLabel: res.equippedLabel,
      tradeUrl: res.tradeUrl,
      budgetAllocated: perSlotBudget ?? 0,
      candidates: res.candidates,
    });
  }

  const combo = selectBestSlotCombination(slotOptions, afterRuneResistances, totalBudget);
  const planResult: ResistancePlanResult = {
    ok: true,
    characterName: active.build.name,
    totalBudget,
    priceCurrency,
    beforeResistances,
    afterRuneResistances,
    projectedResistances: combo.projectedResistances,
    runeRecommendations,
    slotPicks: combo.picks,
    estimatedTotalCost: combo.estimatedTotalCost,
    remainingDeficit: combo.remainingDeficit,
    warnings,
  };
  recordHudFeed(config, {
    kind: "resistance_plan",
    title: `Res Plan (${totalBudget} ${priceCurrency})`,
    subtitle: `F ${beforeResistances.fire}->${combo.projectedResistances.fire} / C ${beforeResistances.cold}->${combo.projectedResistances.cold} / L ${beforeResistances.lightning}->${combo.projectedResistances.lightning}`,
    verdict:
      combo.remainingDeficit === 0
        ? `Capped • Est. ${combo.estimatedTotalCost} ${priceCurrency}`
        : `Remaining ele deficit ${combo.remainingDeficit}%`,
    items: [
      ...runeRecommendations.slice(0, 3).map((r) => ({
        label: `${r.slot}: ${r.currentRune ? `${r.currentRune} -> ` : ""}${r.suggestedRune}`,
        badge: "RUNE",
        details: r.reason,
      })),
      ...combo.picks.map((p) => ({
        label: `${p.slot}: ${p.candidate.listing.name ?? p.candidate.listing.baseType}`,
        price: p.candidate.listing.price ? `${p.candidate.listing.price.amount} ${p.candidate.listing.price.currency}` : "unpriced",
        badge: `score ${p.candidate.score}`,
        details: p.candidate.highlights.slice(0, 5).join(" | "),
        tradeUrl: p.tradeUrl,
        teleportUrl: p.candidate.listing.itemUrl,
        tooltip: tradeListingToHudTooltip(p.candidate.listing, p.candidate.highlights),
      })),
    ],
    warnings,
  });
  return planResult;
}

export function formatResistancePlanMarkdown(res: ResistancePlanResult): string {
  if (!res.ok) {
    return `### Multi-Slot Resistance Plan\n- ${res.error}`;
  }
  const fmt = (r: GearResistances): string => `F ${r.fire}% / C ${r.cold}% / L ${r.lightning}% / Ch ${r.chaos}%`;
  const lines: string[] = [];
  lines.push(`### Resistance & Budget Plan — ${res.characterName} (Budget: ${res.totalBudget} ${res.priceCurrency})`);
  lines.push(`- Before: **${fmt(res.beforeResistances)}**`);
  if (res.runeRecommendations.length > 0) {
    lines.push(`- After Runes: **${fmt(res.afterRuneResistances)}**`);
  }
  lines.push(
    `- Projected Final: **${fmt(res.projectedResistances)}** (est. cost **${res.estimatedTotalCost} ${res.priceCurrency}**, remaining ele deficit: **${res.remainingDeficit}%**)`,
  );

  if (res.runeRecommendations.length > 0) {
    lines.push("", "#### Step 1 — Rune Adjustments");
    for (const r of res.runeRecommendations) {
      const swap = r.currentRune ? `\`${r.currentRune}\` -> \`${r.suggestedRune}\`` : `Socket \`${r.suggestedRune}\``;
      lines.push(`- **${r.slot}**: ${swap} — ${r.reason}`);
    }
  }

  if (res.slotPicks.length > 0) {
    lines.push("", "#### Step 2 — Recommended Gear Upgrades");
    res.slotPicks.forEach((p, idx) => {
      const it = p.candidate.listing;
      const price = it.price ? `${it.price.amount} ${it.price.currency}` : "unpriced";
      const label = it.name ? `**${it.name}** (${it.baseType})` : `**${it.baseType}**`;
      lines.push(`${idx + 1}. **${p.slot}**: ${label} — **${price}** (score **${p.candidate.score}**)`);
      if (p.candidate.highlights.length > 0) {
        lines.push(`   - Net Delta: ${p.candidate.highlights.slice(0, 6).join(" | ")}`);
      }
      lines.push(`   - Trade2: ${p.tradeUrl}`);
      for (const w of p.candidate.warnings) lines.push(`   - Warning: ${w}`);
    });
  } else if (res.remainingDeficit === 0) {
    lines.push("", "Elemental resistances reach 75% cap with Rune adjustments alone — **0 Trade2 purchases needed!**");
  }

  if (res.warnings.length > 0) {
    lines.push("", "#### Notes");
    for (const w of res.warnings) lines.push(`- ${w}`);
  }
  return lines.join("\n");
}
