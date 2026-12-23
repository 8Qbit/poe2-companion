import { lookupCurrencyPrice } from "./apis.ts";
import { recordHudFeed } from "./http-cache.ts";
import { parseClipboardItemText, readWindowsClipboardItem } from "./local-client.ts";
import { readActiveBuild } from "./sync.ts";
import { searchTradeItems } from "./trade.ts";
import type {
  CompanionConfig,
  CraftActionEstimate,
  CraftVsBuyReport,
  TradeSearchResult,
} from "./types.ts";

interface CraftTargetItem {
  name: string | null;
  baseType: string;
  rarity: string;
  ilvl: number | null;
  quality: number | null;
  corrupted: boolean;
  explicitCount: number;
  socketCount: number;
  itemClass: string | null;
  slot: string | null;
}

const CASTER_HINTS = /wand|staff|sceptre|focus/i;
const WEAPON_HINTS = /mace|maul|hammer|sword|axe|bow|crossbow|spear|flail|claw|dagger|quarterstaff|warstaff/i;
const ARMOUR_HINTS = /helmet|helm|greathelm|circlet|cap|body armour|cuirass|plate|robe|vest|coat|gloves|gauntlets|mitts|boots|greaves|sandals|shield|buckler/i;

function pickQualityCurrency(item: CraftTargetItem): string | null {
  const probe = `${item.itemClass ?? ""} ${item.baseType} ${item.slot ?? ""}`;
  if (CASTER_HINTS.test(probe)) return "Arcanist's Etcher";
  if (WEAPON_HINTS.test(probe) || item.slot?.startsWith("Weapon 1")) return "Blacksmith's Whetstone";
  if (ARMOUR_HINTS.test(probe) || item.slot === "Helmet" || item.slot === "Body Armour" || item.slot === "Gloves" || item.slot === "Boots") {
    return "Armourer's Scrap";
  }
  return null;
}

function inferTradeCategory(item: CraftTargetItem): string | undefined {
  const probe = `${item.itemClass ?? ""} ${item.slot ?? ""}`.toLowerCase();
  if (probe.includes("helmet") || probe.includes("helm")) return "armour.helmet";
  if (probe.includes("body") || probe.includes("chest")) return "armour.chest";
  if (probe.includes("glove")) return "armour.gloves";
  if (probe.includes("boot")) return "armour.boots";
  if (probe.includes("belt")) return "accessory.belt";
  if (probe.includes("amulet")) return "accessory.amulet";
  if (probe.includes("ring")) return "accessory.ring";
  if (probe.includes("shield")) return "armour.shield";
  if (probe.includes("buckler")) return "armour.buckler";
  if (probe.includes("focus")) return "armour.focus";
  if (probe.includes("quiver")) return "armour.quiver";
  if (probe.includes("two hand mace") || /maul|greathammer|greatmace/i.test(item.baseType)) return "weapon.twomace";
  if (probe.includes("two hand sword")) return "weapon.twosword";
  if (probe.includes("two hand axe")) return "weapon.twoaxe";
  if (probe.includes("one hand mace")) return "weapon.onemace";
  if (probe.includes("bow") && !probe.includes("cross")) return "weapon.bow";
  if (probe.includes("crossbow")) return "weapon.crossbow";
  if (probe.includes("wand")) return "weapon.wand";
  if (probe.includes("quarterstaff") || probe.includes("warstaff")) return "weapon.warstaff";
  if (probe.includes("staff")) return "weapon.staff";
  return undefined;
}

export function buildCraftPlan(
  item: CraftTargetItem,
): Array<{ action: string; currencyName: string; quantity: number; note: string }> {
  if (item.corrupted) return [];
  const plan: Array<{ action: string; currencyName: string; quantity: number; note: string }> = [];

  const qualCurrency = pickQualityCurrency(item);
  const currentQ = item.quality ?? 0;
  if (qualCurrency && currentQ < 20) {
    const qty = Math.max(1, 20 - currentQ);
    plan.push({
      action: `Raise quality ${currentQ}% -> 20%`,
      currencyName: qualCurrency,
      quantity: qty,
      note: qualCurrency === "Blacksmith's Whetstone"
        ? "Multiplicative local damage upgrade."
        : "Improves local base defence/property.",
    });
  }

  const probe = `${item.itemClass ?? ""} ${item.baseType} ${item.slot ?? ""}`;
  const canHaveRuneSocket =
    WEAPON_HINTS.test(probe) ||
    ARMOUR_HINTS.test(probe) ||
    CASTER_HINTS.test(probe) ||
    item.slot?.startsWith("Weapon 1") === true;
  if (canHaveRuneSocket && item.socketCount === 0) {
    plan.push({
      action: "Add 1st Rune socket",
      currencyName: "Artificer's Orb",
      quantity: 1,
      note: "Unlocks a Rune / Soul Core slot.",
    });
  }

  if (item.rarity.toUpperCase() === "RARE" && item.explicitCount < 6) {
    const slams = Math.min(2, 6 - item.explicitCount);
    plan.push({
      action: `Slam ${slams} open affix(es)`,
      currencyName: "Exalted Orb",
      quantity: slams,
      note: `Item currently has ~${item.explicitCount}/6 explicit modifiers.`,
    });
  }

  return plan;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Estimate crafting currency cost (from cached poe.ninja rates) vs. buying a replacement on Trade2.
 */
export async function estimateCraftVsBuy(
  config: CompanionConfig,
  {
    slot,
    rawText,
    compareTrade = true,
    cacheOnly = false,
    league,
  }: {
    slot?: string;
    rawText?: string;
    compareTrade?: boolean;
    cacheOnly?: boolean;
    league?: string;
  } = {},
): Promise<CraftVsBuyReport> {
  const targetLeague = league || config.league;
  const active = readActiveBuild(config);
  let target: CraftTargetItem | null = null;

  if (slot?.trim()) {
    const needle = slot.trim().toLowerCase();
    const equipped = active?.build.equipment.find((e) => e.slot.toLowerCase() === needle);
    if (!equipped) {
      return { ok: false, error: `No equipped item found in slot "${slot}" of active build.` };
    }
    const runeLines = equipped.explicitMods.filter((m) => /^(?:Rune|Soul Core):/i.test(m));
    const nonRuneExplicits = equipped.explicitMods.filter((m) => !/^(?:Rune|Soul Core):/i.test(m));
    target = {
      name: equipped.name,
      baseType: equipped.baseType,
      rarity: equipped.rarity,
      ilvl: equipped.ilvl,
      quality: equipped.quality,
      corrupted: equipped.corrupted,
      explicitCount: nonRuneExplicits.length + equipped.craftedMods.length + equipped.fracturedMods.length,
      socketCount: runeLines.length + equipped.runeMods.length,
      itemClass: null,
      slot: equipped.slot,
    };
  } else {
    const parsed = rawText !== undefined
      ? parseClipboardItemText(rawText)
      : (() => {
          const clip = readWindowsClipboardItem();
          return clip.ok ? parseClipboardItemText(clip.raw) : null;
        })();
    if (!parsed || !parsed.isPoeItem) {
      return {
        ok: false,
        error: "Provide --slot <slot> or copy a PoE 2 item with Ctrl+C before running craft-check.",
      };
    }
    const socketCount = parsed.sockets ? parsed.sockets.replace(/\s+/g, "").length : 0;
    target = {
      name: parsed.name,
      baseType: parsed.baseType ?? parsed.itemClass ?? "Item",
      rarity: parsed.rarity ?? "NORMAL",
      ilvl: parsed.itemLevel,
      quality: parsed.quality,
      corrupted: parsed.corrupted,
      explicitCount: parsed.explicits.length,
      socketCount,
      itemClass: parsed.itemClass,
      slot: null,
    };
  }

  const targetLabel =
    target.name && target.name !== target.baseType
      ? `${target.name} (${target.baseType})`
      : target.name ?? target.baseType;

  const reasons: string[] = [];
  if (target.corrupted) {
    return {
      ok: true,
      targetLabel,
      slot: target.slot,
      ilvl: target.ilvl,
      corrupted: true,
      league: targetLeague,
      economySource: "unavailable",
      actions: [],
      totalEstimatedExalted: 0,
      totalEstimatedChaos: 0,
      tradeComparableMinPrice: null,
      recommendation: "skip",
      reasons: ["Item is Corrupted and cannot be modified with crafting currency."],
    };
  }

  const rawPlan = buildCraftPlan(target);
  const actions: CraftActionEstimate[] = [];
  let economySource: CraftVsBuyReport["ok"] extends never ? never : "live" | "cache" | "stale_cache" | "unavailable" = "unavailable";
  let sumEx = 0;
  let sumChaos = 0;
  let anyPriced = false;

  for (const step of rawPlan) {
    const priceRes = await lookupCurrencyPrice(config, step.currencyName, {
      league: targetLeague,
      cacheOnly,
      limit: 1,
    });
    let unitEx: number | null = null;
    let totalEx: number | null = null;
    let totalChaos: number | null = null;
    if (priceRes.ok && priceRes.matches[0]) {
      economySource = priceRes.source;
      const m = priceRes.matches[0];
      unitEx = m.exaltedValue;
      if (m.exaltedValue !== null) {
        totalEx = round2(m.exaltedValue * step.quantity);
        sumEx += totalEx;
        anyPriced = true;
      }
      if (m.chaosValue !== null) {
        totalChaos = round2(m.chaosValue * step.quantity);
        sumChaos += totalChaos;
      }
    }
    actions.push({
      action: step.action,
      currencyName: step.currencyName,
      quantity: step.quantity,
      unitExalted: unitEx,
      totalExalted: totalEx,
      totalChaos,
      note: step.note,
    });
  }

  const totalEstimatedExalted = anyPriced ? round2(sumEx) : null;
  const totalEstimatedChaos = anyPriced ? round2(sumChaos) : null;

  let tradeComparableMinPrice: {
    amount: number;
    currency: string;
    tradeUrl: string;
    totalMatches: number;
  } | null = null;

  if (compareTrade && !cacheOnly) {
    const category = inferTradeCategory(target);
    if (category) {
      const tr: TradeSearchResult = await searchTradeItems(config, {
        league: targetLeague,
        category,
        rarity: target.rarity.toLowerCase() === "unique" ? "unique" : "rare",
        maxLevel: active?.build.level,
        status: "securable",
        limit: 3,
      });
      if (tr.ok && tr.listings[0]?.price) {
        tradeComparableMinPrice = {
          amount: tr.listings[0].price.amount,
          currency: tr.listings[0].price.currency,
          tradeUrl: tr.tradeUrl,
          totalMatches: tr.total,
        };
      }
    }
  }

  const charLevel = active?.build.level ?? null;
  let recommendation: "craft" | "buy" | "skip" = "craft";
  if (charLevel !== null && target.ilvl !== null && charLevel >= 50 && target.ilvl < charLevel - 14) {
    recommendation = "skip";
    reasons.push(
      `Low item level (${target.ilvl} vs character Lv ${charLevel}); avoid heavy Exalted slams on an outdated base.`,
    );
  } else if (actions.length === 0) {
    recommendation = "skip";
    reasons.push("Item is already 20% quality, socketed, and full on modifiers.");
  } else if (
    tradeComparableMinPrice &&
    tradeComparableMinPrice.currency.toLowerCase().includes("exalted") &&
    totalEstimatedExalted !== null &&
    tradeComparableMinPrice.amount <= Math.max(1, totalEstimatedExalted * 1.2)
  ) {
    recommendation = "buy";
    reasons.push(
      `Comparable Trade2 listings start at ${tradeComparableMinPrice.amount} ${tradeComparableMinPrice.currency} vs ~${totalEstimatedExalted} Ex estimated crafting cost.`,
    );
  } else {
    recommendation = "craft";
    reasons.push(
      totalEstimatedExalted !== null
        ? `Estimated crafting cost is ~${totalEstimatedExalted} Ex${totalEstimatedChaos !== null ? ` (~${totalEstimatedChaos} Chaos)` : ""} — good value for quality/socket/affix upgrades.`
        : "Low-risk incremental upgrades available (currency cache unavailable for exact Exalted total).",
    );
  }

  const report: CraftVsBuyReport = {
    ok: true,
    targetLabel,
    slot: target.slot,
    ilvl: target.ilvl,
    corrupted: false,
    league: targetLeague,
    economySource,
    actions,
    totalEstimatedExalted,
    totalEstimatedChaos,
    tradeComparableMinPrice,
    recommendation,
    reasons,
  };
  recordHudFeed(config, {
    kind: "craft_check",
    title: `Craft vs Buy: ${targetLabel}`,
    subtitle: target.slot ? `${target.slot} • ilvl ${target.ilvl ?? "?"}` : `ilvl ${target.ilvl ?? "?"}`,
    verdict: `${recommendation.toUpperCase()}${totalEstimatedExalted !== null ? ` • ~${totalEstimatedExalted} Ex` : ""}`,
    tradeUrl: tradeComparableMinPrice?.tradeUrl,
    items: actions.map((a) => ({
      label: `${a.quantity}x ${a.currencyName}`,
      price: a.totalExalted !== null ? `~${a.totalExalted} Ex` : undefined,
      details: a.action,
    })),
    warnings: reasons,
  });
  return report;
}

export function formatCraftVsBuyMarkdown(report: CraftVsBuyReport): string {
  if (!report.ok) {
    return `### Craft vs. Buy Estimator\n- ${report.error}`;
  }
  const lines: string[] = [];
  lines.push(`### Craft vs. Buy — ${report.targetLabel}${report.slot ? ` [${report.slot}]` : ""}`);
  lines.push(
    `- Recommendation: **${report.recommendation.toUpperCase()}** | ilvl: ${report.ilvl ?? "?"} | Economy: \`${report.economySource}\``,
  );
  if (report.totalEstimatedExalted !== null) {
    lines.push(
      `- Estimated Craft Cost: **~${report.totalEstimatedExalted} Ex**${report.totalEstimatedChaos !== null ? ` (~${report.totalEstimatedChaos} Chaos)` : ""}`,
    );
  }
  if (report.tradeComparableMinPrice) {
    const p = report.tradeComparableMinPrice;
    lines.push(
      `- Trade2 Floor: **${p.amount} ${p.currency}** (${p.totalMatches} matches) — ${p.tradeUrl}`,
    );
  }
  if (report.actions.length > 0) {
    lines.push("", "#### Suggested Steps");
    for (const a of report.actions) {
      const cost =
        a.totalExalted !== null
          ? `~${a.totalExalted} Ex`
          : "price n/a";
      lines.push(`- ${a.quantity}x **${a.currencyName}** — ${a.action} (${cost}) — ${a.note}`);
    }
  }
  if (report.reasons.length > 0) {
    lines.push("", "#### Reasoning");
    for (const r of report.reasons) lines.push(`- ${r}`);
  }
  return lines.join("\n");
}
