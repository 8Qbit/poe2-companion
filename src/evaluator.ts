import { getItemAllMods, summarizeModLines } from "./character.ts";
import { parseClipboardItemText, readWindowsClipboardItem } from "./local-client.ts";
import { readActiveBuild } from "./sync.ts";
import { searchTradeItems } from "./trade.ts";
import type {
  CharacterBuildModel,
  CharacterItem,
  CompanionConfig,
  ItemEvaluationResult,
  ItemStatSummary,
  ParsedClipboardItem,
  TradeItemMetrics,
  TradeSearchParams,
  TradeSearchResult,
  TradeStatFilterInput,
} from "./types.ts";

const ITEM_CLASS_TO_SLOTS: Readonly<Record<string, readonly string[]>> = {
  helmets: ["Helmet"],
  "body armours": ["Body Armour"],
  gloves: ["Gloves"],
  boots: ["Boots"],
  amulets: ["Amulet"],
  belts: ["Belt"],
  rings: ["Ring 1", "Ring 2"],
  shields: ["Weapon 2"],
  bucklers: ["Weapon 2"],
  foci: ["Weapon 2"],
  quivers: ["Weapon 2"],
  staves: ["Weapon 1"],
  quarterstaves: ["Weapon 1"],
  wands: ["Weapon 1"],
  sceptres: ["Weapon 1"],
  bows: ["Weapon 1"],
  crossbows: ["Weapon 1"],
  spears: ["Weapon 1"],
  flails: ["Weapon 1"],
  claws: ["Weapon 1"],
  daggers: ["Weapon 1"],
  "one hand swords": ["Weapon 1"],
  "two hand swords": ["Weapon 1"],
  "one hand axes": ["Weapon 1"],
  "two hand axes": ["Weapon 1"],
  "one hand maces": ["Weapon 1"],
  "two hand maces": ["Weapon 1"],
  charms: ["Charm 1", "Charm 2", "Charm 3"],
  "life flasks": ["Flask 1"],
  "mana flasks": ["Flask 2"],
};

const ITEM_CLASS_TO_TRADE_CATEGORY: Readonly<Record<string, string>> = {
  helmets: "armour.helmet",
  "body armours": "armour.chest",
  gloves: "armour.gloves",
  boots: "armour.boots",
  amulets: "accessory.amulet",
  belts: "accessory.belt",
  rings: "accessory.ring",
  shields: "armour.shield",
  bucklers: "armour.buckler",
  foci: "armour.focus",
  quivers: "armour.quiver",
  staves: "weapon.staff",
  quarterstaves: "weapon.warstaff",
  wands: "weapon.wand",
  sceptres: "weapon.sceptre",
  bows: "weapon.bow",
  crossbows: "weapon.crossbow",
  spears: "weapon.spear",
  flails: "weapon.flail",
  claws: "weapon.claw",
  daggers: "weapon.dagger",
  "one hand swords": "weapon.onesword",
  "two hand swords": "weapon.twosword",
  "one hand axes": "weapon.oneaxe",
  "two hand axes": "weapon.twoaxe",
  "one hand maces": "weapon.onemace",
  "two hand maces": "weapon.twomace",
};

const METRIC_LABELS: Array<[keyof TradeItemMetrics, string, string]> = [
  ["pdps", "pDPS", ""],
  ["edps", "eDPS", ""],
  ["dps", "DPS", ""],
  ["aps", "APS", ""],
  ["crit", "Crit", "%"],
  ["armour", "AR", ""],
  ["evasion", "EV", ""],
  ["es", "ES", ""],
  ["block", "Block", "%"],
  ["spirit", "Spirit", ""],
];

function stripTagSuffix(line: string): string {
  return line.replace(/\s*\((implicit|enchant|rune|crafted|fractured)\)\s*$/i, "").trim();
}

function scoreDefenseUtility(stats: ItemStatSummary): number {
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

export function computeMetricDeltas(
  candidate: TradeItemMetrics | null | undefined,
  equipped: TradeItemMetrics | null | undefined,
): TradeItemMetrics | null {
  if (!candidate || !equipped) return null;
  const out: TradeItemMetrics = {};
  for (const [key] of METRIC_LABELS) {
    const a = candidate[key];
    const b = equipped[key];
    if (a !== undefined && b !== undefined) {
      const delta = Math.round((a - b) * 100) / 100;
      if (delta !== 0) out[key] = delta;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function formatMetricsLine(metrics: TradeItemMetrics, signed = false): string[] {
  const out: string[] = [];
  for (const [key, label, unit] of METRIC_LABELS) {
    const val = metrics[key];
    if (val === undefined || val === 0) continue;
    const prefix = signed && val > 0 ? "+" : "";
    out.push(`${prefix}${val}${unit} ${label}`);
  }
  return out;
}

function pickComparisonSlot(
  itemClass: string | null,
  build: CharacterBuildModel | null,
  slotOverride?: string,
): { matchedSlot: string | null; equippedItem: CharacterItem | null } {
  if (slotOverride?.trim()) {
    const target = slotOverride.trim();
    const equipped =
      build?.equipment.find((e) => e.slot.toLowerCase() === target.toLowerCase()) ?? null;
    return { matchedSlot: target, equippedItem: equipped };
  }
  const key = (itemClass ?? "").trim().toLowerCase();
  const candidates = ITEM_CLASS_TO_SLOTS[key];
  if (!candidates || candidates.length === 0) {
    return { matchedSlot: null, equippedItem: null };
  }
  if (!build) {
    return { matchedSlot: candidates[0] ?? null, equippedItem: null };
  }
  if (candidates.length === 1) {
    const slot = candidates[0] ?? null;
    const equipped = slot ? (build.equipment.find((e) => e.slot === slot) ?? null) : null;
    return { matchedSlot: slot, equippedItem: equipped };
  }

  // Multi-slot items (Rings, Charms): prefer an empty slot first, otherwise the weaker equipped slot.
  for (const slot of candidates) {
    if (!build.equipment.some((e) => e.slot === slot)) {
      return { matchedSlot: slot, equippedItem: null };
    }
  }
  let weakestSlot: string = candidates[0] ?? "Ring 1";
  let weakestItem: CharacterItem | null = null;
  let weakestScore = Infinity;
  for (const slot of candidates) {
    const item = build.equipment.find((e) => e.slot === slot) ?? null;
    const score = item ? scoreDefenseUtility(summarizeModLines(getItemAllMods(item))) : -1;
    if (score < weakestScore) {
      weakestScore = score;
      weakestSlot = slot;
      weakestItem = item;
    }
  }
  return { matchedSlot: weakestSlot, equippedItem: weakestItem };
}

function computeDeltas(a: ItemStatSummary, b: ItemStatSummary): ItemStatSummary {
  return {
    fireRes: a.fireRes - b.fireRes,
    coldRes: a.coldRes - b.coldRes,
    lightningRes: a.lightningRes - b.lightningRes,
    chaosRes: a.chaosRes - b.chaosRes,
    flatLife: a.flatLife - b.flatLife,
    flatEnergyShield: a.flatEnergyShield - b.flatEnergyShield,
    flatMana: a.flatMana - b.flatMana,
    strength: a.strength - b.strength,
    dexterity: a.dexterity - b.dexterity,
    intelligence: a.intelligence - b.intelligence,
    movementSpeed: a.movementSpeed - b.movementSpeed,
    spirit: a.spirit - b.spirit,
  };
}

const STAT_LABELS: Array<[keyof ItemStatSummary, string, string]> = [
  ["fireRes", "Fire Res", "%"],
  ["coldRes", "Cold Res", "%"],
  ["lightningRes", "Lightning Res", "%"],
  ["chaosRes", "Chaos Res", "%"],
  ["flatLife", "Life", ""],
  ["flatEnergyShield", "ES", ""],
  ["flatMana", "Mana", ""],
  ["strength", "Str", ""],
  ["dexterity", "Dex", ""],
  ["intelligence", "Int", ""],
  ["movementSpeed", "MS", "%"],
  ["spirit", "Spirit", ""],
];

export function formatDeltaHighlights(deltas: ItemStatSummary): string[] {
  const out: string[] = [];
  for (const [key, label, unit] of STAT_LABELS) {
    const val = deltas[key];
    if (val === 0) continue;
    const sign = val > 0 ? "+" : "";
    out.push(`${sign}${val}${unit} ${label}`);
  }
  return out;
}

function buildPriceCheckFilters(
  item: ParsedClipboardItem,
  stats: ItemStatSummary,
): Partial<TradeSearchParams> | null {
  const categoryKey = (item.itemClass ?? "").trim().toLowerCase();
  const category = ITEM_CLASS_TO_TRADE_CATEGORY[categoryKey];
  if (item.rarity?.toLowerCase() === "unique" && item.name) {
    return { name: item.name, category, stats: [] };
  }
  if (!category) return null;

  const filters: TradeStatFilterInput[] = [];
  const pushFloor = (text: string, value: number, minThreshold: number): void => {
    if (value >= minThreshold && filters.length < 3) {
      filters.push({ text, min: Math.max(1, Math.floor(value * 0.8)) });
    }
  };
  pushFloor("fire resistance", stats.fireRes, 15);
  pushFloor("cold resistance", stats.coldRes, 15);
  pushFloor("lightning resistance", stats.lightningRes, 15);
  pushFloor("chaos resistance", stats.chaosRes, 10);
  pushFloor("maximum life", stats.flatLife, 40);
  pushFloor("movement speed", stats.movementSpeed, 10);

  const m = item.metrics;
  const query: Partial<TradeSearchParams> = { category, stats: filters };
  if (m?.pdps !== undefined && m.pdps >= 80) {
    query.minPdps = Math.floor(m.pdps * 0.85);
  }
  if (m?.armour !== undefined && m.armour >= 150) {
    query.minArmour = Math.floor(m.armour * 0.8);
  }
  if (m?.evasion !== undefined && m.evasion >= 150) {
    query.minEvasion = Math.floor(m.evasion * 0.8);
  }
  if (m?.es !== undefined && m.es >= 80) {
    query.minEs = Math.floor(m.es * 0.8);
  }
  return query;
}

/**
 * Evaluate a Ctrl+C PoE 2 item against the currently synced build slot (+ optional Trade2 price check).
 */
export async function evaluateClipboardItem(
  config: CompanionConfig,
  {
    rawText,
    checkPrice = false,
    slotOverride,
  }: { rawText?: string; checkPrice?: boolean; slotOverride?: string } = {},
): Promise<ItemEvaluationResult> {
  let parsed: ReturnType<typeof parseClipboardItemText>;
  if (rawText !== undefined) {
    parsed = parseClipboardItemText(rawText);
  } else {
    const clip = readWindowsClipboardItem();
    if (!clip.ok) {
      return { ok: false, error: clip.error || "Failed to read Windows clipboard." };
    }
    parsed = parseClipboardItemText(clip.raw);
  }
  if (!parsed.isPoeItem) {
    return { ok: false, error: "Clipboard does not contain a PoE 2 item dump (Ctrl+C in-game)." };
  }

  const active = readActiveBuild(config);
  const { matchedSlot, equippedItem } = pickComparisonSlot(
    parsed.itemClass,
    active?.build ?? null,
    slotOverride,
  );
  const candidateMods = [
    ...parsed.enchantLines,
    ...parsed.implicits,
    ...parsed.explicits,
  ].map(stripTagSuffix);
  const candidateStats = summarizeModLines(candidateMods);
  const candidateMetrics = parsed.metrics ?? null;
  const equippedMetrics = equippedItem?.metrics ?? null;

  let equippedStats: ItemStatSummary | null = null;
  let deltas: ItemStatSummary | null = null;
  let metricDeltas: TradeItemMetrics | null = null;
  let highlights: string[] = [];
  let verdict = "";

  if (!matchedSlot) {
    highlights = [
      ...(candidateMetrics ? formatMetricsLine(candidateMetrics) : []),
      ...formatDeltaHighlights(candidateStats),
    ];
    verdict = "Parsed item (no directly comparable equipment slot matched in active build).";
  } else if (!equippedItem) {
    highlights = [
      ...(candidateMetrics ? formatMetricsLine(candidateMetrics) : []),
      ...formatDeltaHighlights(candidateStats),
    ];
    verdict = `Fills currently empty ${matchedSlot} slot${highlights.length > 0 ? ` (${highlights.join(", ")})` : ""}.`;
  } else {
    equippedStats = summarizeModLines(getItemAllMods(equippedItem));
    deltas = computeDeltas(candidateStats, equippedStats);
    metricDeltas = computeMetricDeltas(candidateMetrics, equippedMetrics);
    const metricHighlights = metricDeltas ? formatMetricsLine(metricDeltas, true) : [];
    const statHighlights = formatDeltaHighlights(deltas);
    highlights = [...metricHighlights, ...statHighlights];

    const isWeaponSlot = matchedSlot.startsWith("Weapon 1");
    const dpsDelta = metricDeltas?.dps ?? metricDeltas?.pdps ?? 0;
    const defDelta =
      (metricDeltas?.armour ?? 0) * 0.08 +
      (metricDeltas?.evasion ?? 0) * 0.08 +
      (metricDeltas?.es ?? 0) * 0.15 +
      (metricDeltas?.block ?? 0) * 2.5;
    const totalResDelta = deltas.fireRes + deltas.coldRes + deltas.lightningRes + deltas.chaosRes;
    const scoreDelta =
      scoreDefenseUtility(candidateStats) -
      scoreDefenseUtility(equippedStats) +
      defDelta +
      (isWeaponSlot ? dpsDelta * 0.35 : 0);

    if (isWeaponSlot && metricDeltas && (metricDeltas.dps !== undefined || metricDeltas.pdps !== undefined)) {
      if (dpsDelta >= 20) {
        verdict = `Likely weapon DPS upgrade for ${matchedSlot} (${highlights.join(", ")}).`;
      } else if (dpsDelta <= -20) {
        verdict = `Likely weapon DPS downgrade for ${matchedSlot} (${highlights.join(", ")}).`;
      } else {
        verdict = `Comparable weapon DPS for ${matchedSlot} (${highlights.join(", ")}).`;
      }
    } else if (scoreDelta > 15) {
      verdict = `Likely upgrade for ${matchedSlot} (${highlights.join(", ")}).`;
    } else if (scoreDelta < -15) {
      verdict = `Likely downgrade for ${matchedSlot} (${highlights.join(", ")}).`;
    } else if (totalResDelta !== 0 || highlights.length > 0) {
      verdict = `Trade-off / sidegrade for ${matchedSlot} (${highlights.join(", ")}).`;
    } else if (isWeaponSlot && candidateMetrics && (candidateMetrics.pdps || candidateMetrics.dps)) {
      verdict = `Parsed weapon metrics (${formatMetricsLine(candidateMetrics).join(", ")}); equipped ${matchedSlot} lacks local damage stats for exact DPS delta.`;
    } else {
      verdict = `Comparable core stats vs equipped ${matchedSlot} (check special/skill mods manually).`;
    }
  }

  let priceCheck: TradeSearchResult | null = null;
  if (checkPrice) {
    const query = buildPriceCheckFilters(parsed, candidateStats);
    if (query) {
      priceCheck = await searchTradeItems(config, {
        ...query,
        status: "securable",
        limit: 5,
      });
    }
  }

  return {
    ok: true,
    clipboardItem: parsed,
    matchedSlot,
    equippedItem,
    candidateStats,
    equippedStats,
    deltas,
    candidateMetrics,
    equippedMetrics,
    metricDeltas,
    verdict,
    highlights,
    priceCheck,
  };
}

export function formatItemEvaluationMarkdown(res: ItemEvaluationResult): string {
  if (!res.ok) {
    return `### Item Evaluation\n- ${res.error}`;
  }
  const it = res.clipboardItem;
  const label =
    it.name && it.baseType && it.name !== it.baseType
      ? `**${it.name}** (${it.baseType})`
      : `**${it.name ?? it.baseType ?? "Item"}**`;
  const lines: string[] = [];
  lines.push(`### Item Evaluation: ${label} [${(it.rarity ?? "?").toUpperCase()}]`);
  lines.push(`- Verdict: ${res.verdict}`);
  if (res.matchedSlot) {
    const eqLabel = res.equippedItem
      ? res.equippedItem.name
        ? `${res.equippedItem.name} (${res.equippedItem.baseType})`
        : res.equippedItem.baseType
      : "*(empty)*";
    lines.push(`- Compared Against: **${res.matchedSlot}** — ${eqLabel}`);
  }
  if (res.candidateMetrics) {
    const metricParts = formatMetricsLine(res.candidateMetrics);
    if (metricParts.length > 0) {
      lines.push(`- Item Metrics: ${metricParts.join(" | ")}`);
    }
  }
  if (res.metricDeltas) {
    const deltaParts = formatMetricsLine(res.metricDeltas, true);
    if (deltaParts.length > 0) {
      lines.push(`- Metric Deltas: ${deltaParts.join(" | ")}`);
    }
  }
  if (res.deltas && res.highlights.length > 0) {
    lines.push(`- Stat Deltas: ${res.highlights.join(" | ")}`);
  } else if (res.highlights.length > 0) {
    lines.push(`- Key Stats: ${res.highlights.join(" | ")}`);
  }

  if (res.priceCheck) {
    lines.push("", "#### Trade2 Price Check");
    if (!res.priceCheck.ok) {
      lines.push(`- Unavailable: ${res.priceCheck.error}`);
    } else {
      lines.push(
        `- Matches: **${res.priceCheck.total}** | Open: ${res.priceCheck.tradeUrl}`,
      );
      for (const l of res.priceCheck.listings.slice(0, 5)) {
        const price = l.price ? `${l.price.amount} ${l.price.currency}` : "unpriced";
        lines.push(`  - ${l.name ?? l.baseType} [${l.rarity}] — **${price}**`);
      }
    }
  }

  return lines.join("\n");
}
