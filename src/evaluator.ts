import { getItemAllMods, summarizeModLines } from "./character.ts";
import { recordHudFeed } from "./http-cache.ts";
import { parseClipboardItemText, readWindowsClipboardItem } from "./local-client.ts";
import { readActiveBuild } from "./sync.ts";
import { searchTradeItems } from "./trade.ts";
import type {
  CharacterBuildModel,
  CharacterItem,
  CompanionConfig,
  InventoryTriageCategory,
  InventoryTriageEntry,
  InventoryTriageReport,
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

  const evalResult: ItemEvaluationResult = {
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
  const label =
    parsed.name && parsed.baseType && parsed.name !== parsed.baseType
      ? `${parsed.name} (${parsed.baseType})`
      : parsed.name ?? parsed.baseType ?? "Item";
  const parseReqNum = (key: string): number | null => {
    const raw = parsed.requirements[key] ?? parsed.requirements[key.toLowerCase()];
    if (!raw) return null;
    const m = /\d+/.exec(raw);
    return m ? Number(m[0]) : null;
  };
  const socketCount = parsed.sockets ? parsed.sockets.replace(/\s+/g, "").length : null;
  recordHudFeed(config, {
    kind: "clipboard_eval",
    title: `Ctrl+C: ${label}`,
    subtitle: matchedSlot ? `vs ${matchedSlot}` : parsed.itemClass ?? undefined,
    verdict,
    tradeUrl: priceCheck?.ok ? priceCheck.tradeUrl : undefined,
    items: [
      {
        label,
        details: highlights.slice(0, 8).join(" | ") || undefined,
        tooltip: {
          name: parsed.name,
          baseType: parsed.baseType ?? parsed.name ?? "Item",
          rarity: (parsed.rarity ?? "NORMAL").toUpperCase(),
          itemClass: parsed.itemClass,
          ilvl: parsed.itemLevel,
          quality: parsed.quality,
          sockets: socketCount && socketCount > 0 ? socketCount : null,
          requirements: {
            level: parseReqNum("Level"),
            str: parseReqNum("Str"),
            dex: parseReqNum("Dex"),
            int: parseReqNum("Int"),
          },
          metrics: candidateMetrics ?? undefined,
          enchants: parsed.enchantLines,
          implicits: parsed.implicits,
          explicits: parsed.explicits,
          corrupted: parsed.corrupted,
          deltas: highlights.length > 0 ? highlights : undefined,
        },
      },
    ],
  });
  return evalResult;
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

function inferSlotFromBaseType(baseType: string, itemClass?: string | null): string | null {
  const cls = (itemClass ?? "").trim().toLowerCase();
  if (cls && ITEM_CLASS_TO_SLOTS[cls]?.[0]) {
    return ITEM_CLASS_TO_SLOTS[cls]?.[0] ?? null;
  }
  const b = baseType.toLowerCase();
  if (/greaves|boots|sandals|shoes|leggings|sabatons/.test(b)) return "Boots";
  if (/helm|greathelm|cap|crown|circlet|hood|mask|visage/.test(b)) return "Helmet";
  if (/cuirass|plate|armour|robe|vest|coat|jacket|brigandine|garb|regalia|raiment/.test(b)) return "Body Armour";
  if (/mitts|gloves|gauntlets|wraps|bracers|grips/.test(b)) return "Gloves";
  if (/belt|sash|buckle/.test(b)) return "Belt";
  if (/amulet|talisman|collar|torc/.test(b)) return "Amulet";
  if (/\bring\b|\bloop\b|\bband\b/.test(b)) return "Ring 1";
  if (/shield|buckler|focus|quiver/.test(b)) return "Weapon 2";
  if (/maul|mace|hammer|sword|axe|bow|crossbow|spear|flail|claw|dagger|staff|wand|sceptre/.test(b)) return "Weapon 1";
  return null;
}

/**
 * Pure classifier triaging a single inventory item into upgrade / price_check / vendor.
 */
export function classifyInventoryItem(
  item: CharacterItem,
  build: CharacterBuildModel | null,
  index: number,
  itemClass?: string | null,
): InventoryTriageEntry {
  const label = item.name ? `${item.name} (${item.baseType})` : item.baseType;
  const inferredSlot = inferSlotFromBaseType(item.baseType, itemClass);
  const resolvedClass = itemClass ?? (
    inferredSlot === "Helmet" ? "helmets" :
    inferredSlot === "Body Armour" ? "body armours" :
    inferredSlot === "Gloves" ? "gloves" :
    inferredSlot === "Boots" ? "boots" :
    inferredSlot === "Amulet" ? "amulets" :
    inferredSlot === "Belt" ? "belts" :
    inferredSlot?.startsWith("Ring") ? "rings" : null
  );
  const { matchedSlot, equippedItem } = pickComparisonSlot(resolvedClass, build);
  const mods = getItemAllMods(item);
  const candStats = summarizeModLines(mods);

  let category: InventoryTriageCategory = "vendor";
  let scoreDelta: number | null = null;
  let highlights: string[] = [];
  let reason = "No meaningful upgrade or high-value roll detected.";

  if (matchedSlot && !equippedItem) {
    category = "upgrade";
    highlights = [
      ...(item.metrics ? formatMetricsLine(item.metrics) : []),
      ...formatDeltaHighlights(candStats),
    ];
    reason = `Fills empty ${matchedSlot} slot.`;
  } else if (matchedSlot && equippedItem) {
    const eqStats = summarizeModLines(getItemAllMods(equippedItem));
    const deltas = computeDeltas(candStats, eqStats);
    const metricDeltas = computeMetricDeltas(item.metrics ?? null, equippedItem.metrics ?? null);
    scoreDelta = Math.round((scoreDefenseUtility(candStats) - scoreDefenseUtility(eqStats)) * 10) / 10;
    const dpsDelta = metricDeltas?.dps ?? metricDeltas?.pdps ?? 0;
    highlights = [
      ...(metricDeltas ? formatMetricsLine(metricDeltas, true) : []),
      ...formatDeltaHighlights(deltas),
    ];
    if (scoreDelta > 15 || (matchedSlot.startsWith("Weapon 1") && dpsDelta >= 20)) {
      category = "upgrade";
      reason = dpsDelta >= 20
        ? `Weapon DPS upgrade (+${dpsDelta} DPS) for ${matchedSlot}.`
        : `Defensive/utility upgrade (+${scoreDelta} score) for ${matchedSlot}.`;
    }
  }

  if (category !== "upgrade") {
    const totalEleRes = candStats.fireRes + candStats.coldRes + candStats.lightningRes;
    const hasSkillLevelMod = mods.some((m) => /\+\d+ to Level of all .+ Skills/i.test(m));
    const highPdps = (item.metrics?.pdps ?? 0) >= 250;
    if (item.rarity === "UNIQUE" || item.rarity === "RELIC") {
      category = "price_check";
      reason = `${item.rarity} item — check Trade2 value.`;
    } else if (
      totalEleRes >= 60 ||
      candStats.chaosRes >= 20 ||
      candStats.flatLife >= 90 ||
      candStats.movementSpeed >= 20 ||
      highPdps ||
      hasSkillLevelMod
    ) {
      category = "price_check";
      const triggers: string[] = [];
      if (totalEleRes >= 60) triggers.push(`${totalEleRes}% ele res`);
      if (candStats.chaosRes >= 20) triggers.push(`${candStats.chaosRes}% chaos res`);
      if (candStats.flatLife >= 90) triggers.push(`+${candStats.flatLife} life`);
      if (candStats.movementSpeed >= 20) triggers.push(`${candStats.movementSpeed}% MS`);
      if (highPdps) triggers.push(`${item.metrics?.pdps} pDPS`);
      if (hasSkillLevelMod) triggers.push("+Skill Levels");
      reason = `High roll (${triggers.join(", ")}) — worth price-checking.`;
    }
    if (highlights.length === 0) {
      highlights = [
        ...(item.metrics ? formatMetricsLine(item.metrics) : []),
        ...formatDeltaHighlights(candStats),
      ];
    }
  }

  return {
    index,
    label,
    rarity: item.rarity,
    ilvl: item.ilvl,
    matchedSlot,
    category,
    scoreDelta,
    highlights,
    reason,
  };
}

function clipboardToCharacterItem(parsed: ParsedClipboardItem): CharacterItem {
  return {
    slot: "Inventory",
    name: parsed.name && parsed.name !== parsed.baseType ? parsed.name : null,
    baseType: parsed.baseType ?? parsed.itemClass ?? "Unknown Base",
    rarity: (parsed.rarity ?? "NORMAL").toUpperCase(),
    ilvl: parsed.itemLevel,
    quality: parsed.quality,
    levelReq: parsed.requirements.level ? Number(parsed.requirements.level) || null : null,
    enchantMods: parsed.enchantLines.map(stripTagSuffix),
    runeMods: [],
    implicitMods: parsed.implicits.map(stripTagSuffix),
    explicitMods: parsed.explicits.map(stripTagSuffix),
    craftedMods: [],
    fracturedMods: [],
    corrupted: parsed.corrupted,
    ...(parsed.metrics ? { metrics: parsed.metrics } : {}),
  };
}

/**
 * Batch triage GGG OAuth backpack inventory or an array of raw Ctrl+C item dumps.
 */
export async function evaluateInventory(
  config: CompanionConfig,
  { rawItems, priceCheckTop = false }: { rawItems?: string[]; priceCheckTop?: boolean } = {},
): Promise<InventoryTriageReport> {
  const active = readActiveBuild(config);
  const build = active?.build ?? null;

  let items: Array<{ item: CharacterItem; itemClass?: string | null }> = [];
  let source: "ggg-inventory" | "raw-items" = "ggg-inventory";

  if (Array.isArray(rawItems) && rawItems.length > 0) {
    source = "raw-items";
    for (const raw of rawItems) {
      const parsed = parseClipboardItemText(raw);
      if (!parsed.isPoeItem) continue;
      items.push({ item: clipboardToCharacterItem(parsed), itemClass: parsed.itemClass });
    }
  } else {
    const inv = build?.inventory ?? [];
    if (inv.length === 0) {
      return {
        ok: false,
        error:
          "No inventory items available in active build. GGG OAuth populates `inventory` automatically; before OAuth is active, pass `rawItems` (Ctrl+C item dumps) for batch triage.",
      };
    }
    items = inv.map((item) => ({ item }));
  }

  const upgrades: InventoryTriageEntry[] = [];
  const priceChecks: InventoryTriageEntry[] = [];
  const vendor: InventoryTriageEntry[] = [];

  items.forEach(({ item, itemClass }, idx) => {
    const entry = classifyInventoryItem(item, build, idx, itemClass);
    if (entry.category === "upgrade") upgrades.push(entry);
    else if (entry.category === "price_check") priceChecks.push(entry);
    else vendor.push(entry);
  });

  if (priceCheckTop && priceChecks.length > 0) {
    for (const entry of priceChecks.slice(0, 3)) {
      const orig = items[entry.index];
      if (!orig) continue;
      const stats = summarizeModLines(getItemAllMods(orig.item));
      const catKey = (orig.itemClass ?? "").toLowerCase();
      const category = ITEM_CLASS_TO_TRADE_CATEGORY[catKey];
      if (entry.rarity === "UNIQUE" && orig.item.name) {
        entry.priceCheck = await searchTradeItems(config, {
          name: orig.item.name,
          category,
          status: "securable",
          limit: 3,
        });
      } else if (category) {
        const filters: TradeStatFilterInput[] = [];
        if (stats.fireRes >= 20 && filters.length < 2) filters.push({ text: "fire resistance", min: Math.floor(stats.fireRes * 0.8) });
        if (stats.coldRes >= 20 && filters.length < 2) filters.push({ text: "cold resistance", min: Math.floor(stats.coldRes * 0.8) });
        if (stats.lightningRes >= 20 && filters.length < 2) filters.push({ text: "lightning resistance", min: Math.floor(stats.lightningRes * 0.8) });
        if (stats.flatLife >= 60 && filters.length < 3) filters.push({ text: "maximum life", min: Math.floor(stats.flatLife * 0.8) });
        entry.priceCheck = await searchTradeItems(config, {
          category,
          stats: filters,
          status: "securable",
          limit: 3,
        });
      }
    }
  }

  return {
    ok: true,
    characterName: build?.name ?? null,
    source,
    totalScanned: items.length,
    upgrades,
    priceChecks,
    vendor,
  };
}

export function formatInventoryTriageMarkdown(report: InventoryTriageReport): string {
  if (!report.ok) {
    return `### Inventory Triage\n- ${report.error}`;
  }
  const lines: string[] = [];
  lines.push(
    `### Inventory Triage${report.characterName ? ` — ${report.characterName}` : ""} (${report.totalScanned} scanned, \`${report.source}\`)`,
  );
  lines.push(
    `- Upgrades: **${report.upgrades.length}** | Price-Check: **${report.priceChecks.length}** | Vendor: **${report.vendor.length}**`,
  );

  const renderGroup = (title: string, list: InventoryTriageEntry[]): void => {
    if (list.length === 0) return;
    lines.push("", `#### ${title}`);
    for (const e of list) {
      const priceNote = e.priceCheck?.ok && e.priceCheck.listings[0]?.price
        ? ` | floor **${e.priceCheck.listings[0].price.amount} ${e.priceCheck.listings[0].price.currency}**`
        : "";
      lines.push(`- **${e.label}** [${e.rarity}${e.matchedSlot ? `, ${e.matchedSlot}` : ""}]${priceNote} — ${e.reason}`);
      if (e.highlights.length > 0) {
        lines.push(`  - ${e.highlights.slice(0, 6).join(" | ")}`);
      }
    }
  };

  renderGroup("Potential Upgrades", report.upgrades);
  renderGroup("Worth Price-Checking", report.priceChecks);
  renderGroup("Likely Vendor", report.vendor);
  return lines.join("\n");
}
