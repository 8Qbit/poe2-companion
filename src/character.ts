import zlib from "node:zlib";
import { resolvePassiveNodes } from "./passives.ts";
import type {
  BuildAnalysis,
  CharacterBuildModel,
  CharacterGem,
  CharacterItem,
  CharacterSkillGroup,
  GearResistances,
  GearTotals,
  GggCharacterData,
  GggCharacterPayload,
  GggGem,
  GggItem,
  GggItemProperty,
  ItemStatSummary,
  PassiveTreeIndex,
  SlotHighlight,
  TradeItemMetrics,
} from "./types.ts";

const BASE_CLASSES: ReadonlySet<string> = new Set([
  "Warrior",
  "Marauder",
  "Ranger",
  "Huntress",
  "Sorceress",
  "Witch",
  "Monk",
  "Shadow",
  "Mercenary",
  "Duelist",
  "Templar",
  "Druid",
]);

const ASCENDANCY_TO_CLASS: Readonly<Record<string, string>> = {
  Titan: "Warrior",
  Warbringer: "Warrior",
  "Smith of Kitava": "Warrior",
  Deadeye: "Ranger",
  Pathfinder: "Ranger",
  Amazon: "Huntress",
  Ritualist: "Huntress",
  Stormweaver: "Sorceress",
  Chronomancer: "Sorceress",
  "Disciple of Varashta": "Sorceress",
  Infernalist: "Witch",
  "Blood Mage": "Witch",
  Lich: "Witch",
  "Abyssal Lich": "Witch",
  Invoker: "Monk",
  "Acolyte of Chayula": "Monk",
  Assassin: "Shadow",
  Infiltrator: "Shadow",
  Witchhunter: "Mercenary",
  "Gemling Legionnaire": "Mercenary",
  Tactician: "Mercenary",
  "Master at Arms": "Duelist",
  Knight: "Duelist",
  Oracle: "Druid",
  Shaman: "Druid",
};

const SLOT_MAP: Readonly<Record<string, string>> = {
  Weapon: "Weapon 1",
  Offhand: "Weapon 2",
  Weapon2: "Weapon 1 Swap",
  Offhand2: "Weapon 2 Swap",
  Weapon3: "Weapon 1 Set 3",
  Offhand3: "Weapon 2 Set 3",
  Helm: "Helmet",
  BodyArmour: "Body Armour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Ring: "Ring 1",
  Ring2: "Ring 2",
  Ring3: "Ring 3",
  Belt: "Belt",
};

export const FRAME_TO_RARITY: Readonly<Record<number, string>> = {
  0: "NORMAL",
  1: "MAGIC",
  2: "RARE",
  3: "UNIQUE",
  9: "RELIC",
};

const CORE_SLOTS: readonly string[] = [
  "Weapon 1",
  "Helmet",
  "Body Armour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring 1",
  "Ring 2",
  "Belt",
  "Flask 1",
  "Flask 2",
  "Charm 1",
];

const TRACKED_PLAYER_STATS: ReadonlySet<string> = new Set([
  "Life",
  "EnergyShield",
  "Mana",
  "Spirit",
  "SpiritUnreserved",
  "Str",
  "Dex",
  "Int",
  "ReqStr",
  "ReqDex",
  "ReqInt",
  "FireResist",
  "ColdResist",
  "LightningResist",
  "ChaosResist",
  "FireResistOverCap",
  "ColdResistOverCap",
  "LightningResistOverCap",
  "ChaosResistOverCap",
  "TotalEHP",
  "TotalDPS",
  "AverageDamage",
  "CombinedDPS",
  "Speed",
  "HitChance",
  "CritChance",
  "ManaCost",
  "ManaPerSecondCost",
  "ManaRegenRecovery",
  "Armour",
  "Evasion",
]);

function isWrappedCharacterPayload(
  payload: GggCharacterPayload | GggCharacterData,
): payload is GggCharacterPayload {
  return (
    "character" in payload &&
    typeof payload.character === "object" &&
    payload.character !== null
  );
}

function resolveClassInfo(rawClass: string | undefined): {
  className: string;
  ascendancy: string | null;
} {
  const name = String(rawClass ?? "").trim();
  if (!name) return { className: "Unknown", ascendancy: null };
  if (BASE_CLASSES.has(name)) return { className: name, ascendancy: null };
  const base = ASCENDANCY_TO_CLASS[name];
  if (base) return { className: base, ascendancy: name };
  return { className: name, ascendancy: null };
}

function mapSlotName(item: GggItem): string | null {
  const invId = String(item.inventoryId ?? "").trim();
  if (invId === "Flask") {
    const idx = typeof item.x === "number" && Number.isFinite(item.x) ? item.x + 1 : 1;
    return `Flask ${idx}`;
  }
  if (invId === "Charm" || invId === "Charms") {
    const idx = typeof item.x === "number" && Number.isFinite(item.x) ? item.x + 1 : 1;
    return `Charm ${idx}`;
  }
  return SLOT_MAP[invId] ?? null;
}

function extractPropNumber(
  list: GggItemProperty[] | undefined,
  propName: string,
): number | null {
  if (!Array.isArray(list)) return null;
  const prop = list.find((p) => String(p?.name ?? "").toLowerCase() === propName.toLowerCase());
  const raw = prop?.values?.[0]?.[0];
  if (raw === undefined || raw === null) return null;
  const match = /\d+/.exec(String(raw));
  return match && match[0] !== undefined ? Number(match[0]) : null;
}

function parseGemEntry(gem: GggGem): CharacterGem | null {
  const name = String(gem.baseType ?? gem.typeLine ?? gem.name ?? "").trim();
  if (!name) return null;
  const level =
    extractPropNumber(gem.properties, "Level") ??
    (typeof gem.level === "number" && Number.isFinite(gem.level) ? gem.level : 1);
  const quality =
    extractPropNumber(gem.properties, "Quality") ??
    (typeof gem.quality === "number" && Number.isFinite(gem.quality) ? gem.quality : 0);
  return {
    name,
    level,
    quality,
    enabled: gem.enabled !== false,
    corrupted: Boolean(gem.corrupted),
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseDamageRangesAvg(raw: string): number {
  const re = /(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/g;
  let total = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      total += (a + b) / 2;
    }
  }
  return total;
}

function stripPropMarkup(raw: string): string {
  return raw
    .replace(/\[(?:[^\]|]+\|)?([^\]]+)\]/g, "$1")
    .replace(/\((?:augmented|unmet|mutated|fractured)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse local weapon DPS (pDPS/eDPS/DPS/APS/Crit) and armour/shield metrics from PoE 2 item property lines.
 */
export function parseItemMetricsFromLines(lines: string[]): TradeItemMetrics | undefined {
  let physAvg = 0;
  let eleAvg = 0;
  let chaosAvg = 0;
  let aps: number | undefined;
  let crit: number | undefined;
  let armour: number | undefined;
  let evasion: number | undefined;
  let es: number | undefined;
  let block: number | undefined;
  let spirit: number | undefined;

  for (const rawLine of lines) {
    const line = stripPropMarkup(rawLine);
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!val) continue;

    if (key === "physical damage") {
      physAvg += parseDamageRangesAvg(val);
    } else if (key === "elemental damage") {
      eleAvg += parseDamageRangesAvg(val);
    } else if (key === "chaos damage") {
      chaosAvg += parseDamageRangesAvg(val);
    } else if (key === "attacks per second") {
      const m = /\d+(?:\.\d+)?/.exec(val);
      if (m) aps = Number(m[0]);
    } else if (key === "critical hit chance" || key === "critical strike chance") {
      const m = /\d+(?:\.\d+)?/.exec(val);
      if (m) crit = Number(m[0]);
    } else if (key === "armour") {
      const m = /\d+/.exec(val);
      if (m) armour = Number(m[0]);
    } else if (key === "evasion rating" || key === "evasion") {
      const m = /\d+/.exec(val);
      if (m) evasion = Number(m[0]);
    } else if (key === "energy shield") {
      const m = /\d+/.exec(val);
      if (m) es = Number(m[0]);
    } else if (key === "block chance" || key === "chance to block") {
      const m = /\d+(?:\.\d+)?/.exec(val);
      if (m) block = Number(m[0]);
    } else if (key === "spirit") {
      const m = /\d+/.exec(val);
      if (m) spirit = Number(m[0]);
    }
  }

  const metrics: TradeItemMetrics = {};
  if (aps !== undefined && aps > 0) {
    metrics.aps = round1(aps) === aps ? aps : Math.round(aps * 100) / 100;
    if (physAvg > 0) metrics.pdps = round1(physAvg * aps);
    if (eleAvg > 0) metrics.edps = round1(eleAvg * aps);
    const totalAvg = physAvg + eleAvg + chaosAvg;
    if (totalAvg > 0) metrics.dps = round1(totalAvg * aps);
  }
  if (crit !== undefined) metrics.crit = crit;
  if (armour !== undefined) metrics.armour = armour;
  if (evasion !== undefined) metrics.evasion = evasion;
  if (es !== undefined) metrics.es = es;
  if (block !== undefined) metrics.block = block;
  if (spirit !== undefined) metrics.spirit = spirit;

  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

function extractGggItemMetrics(props: GggItemProperty[] | undefined): TradeItemMetrics | undefined {
  if (!Array.isArray(props) || props.length === 0) return undefined;
  const lines: string[] = [];
  for (const p of props) {
    if (!p?.name || !Array.isArray(p.values) || p.values.length === 0) continue;
    const vals = p.values
      .map((pair) => (pair?.[0] !== undefined ? String(pair[0]) : ""))
      .filter(Boolean)
      .join(", ");
    if (vals) lines.push(`${p.name}: ${vals}`);
  }
  return parseItemMetricsFromLines(lines);
}

function normalizeGggItem(item: GggItem, slot: string): CharacterItem {
  const frameRarity =
    typeof item.frameType === "number" ? FRAME_TO_RARITY[item.frameType] : undefined;
  const rarity = String(item.rarity ?? "").trim().toUpperCase() || frameRarity || "NORMAL";
  const baseType = String(item.baseType ?? item.typeLine ?? "").trim() || "Unknown Base";
  const name = item.name ? String(item.name).trim() || null : null;
  const metrics = extractGggItemMetrics(item.properties);

  return {
    slot,
    name: name && name !== baseType ? name : null,
    baseType,
    rarity,
    ilvl: typeof item.ilvl === "number" && Number.isFinite(item.ilvl) ? item.ilvl : null,
    quality: extractPropNumber(item.properties, "Quality"),
    levelReq: extractPropNumber(item.requirements, "Level"),
    enchantMods: Array.isArray(item.enchantMods) ? item.enchantMods.map(String) : [],
    runeMods: Array.isArray(item.runeMods) ? item.runeMods.map(String) : [],
    implicitMods: Array.isArray(item.implicitMods) ? item.implicitMods.map(String) : [],
    explicitMods: Array.isArray(item.explicitMods) ? item.explicitMods.map(String) : [],
    craftedMods: Array.isArray(item.craftedMods) ? item.craftedMods.map(String) : [],
    fracturedMods: Array.isArray(item.fracturedMods) ? item.fracturedMods.map(String) : [],
    corrupted: Boolean(item.corrupted),
    ...(metrics ? { metrics } : {}),
  };
}

/**
 * Normalize a GGG GET /character/poe2/<name> response directly into CharacterBuildModel.
 */
export function normalizeGggCharacter(
  payload: GggCharacterPayload | GggCharacterData,
  fallbackName = "Character",
): CharacterBuildModel {
  if (!payload || typeof payload !== "object") {
    throw new Error("Invalid GGG character payload: expected an object.");
  }
  const character = isWrappedCharacterPayload(payload) ? payload.character : payload;
  const { className, ascendancy } = resolveClassInfo(character.class);
  const equipment: CharacterItem[] = [];

  for (const item of Array.isArray(character.equipment) ? character.equipment : []) {
    const slot = mapSlotName(item);
    if (!slot) continue;
    equipment.push(normalizeGggItem(item, slot));
  }

  const skillGroups: CharacterSkillGroup[] = [];
  if (Array.isArray(character.skills) && character.skills.length > 0) {
    for (const entry of character.skills) {
      if (Array.isArray(entry.gems)) {
        const gems = entry.gems
          .map(parseGemEntry)
          .filter((g): g is CharacterGem => g !== null);
        if (gems.length > 0) skillGroups.push({ slot: entry.slot ?? null, gems });
      } else {
        const main = parseGemEntry(entry);
        const supports = Array.isArray(entry.socketedItems)
          ? entry.socketedItems
              .map(parseGemEntry)
              .filter((g): g is CharacterGem => g !== null)
          : [];
        if (main) skillGroups.push({ slot: entry.slot ?? null, gems: [main, ...supports] });
      }
    }
  } else {
    for (const item of Array.isArray(character.equipment) ? character.equipment : []) {
      const socketed = Array.isArray(item.socketedItems) ? item.socketedItems : [];
      const gems = socketed
        .map(parseGemEntry)
        .filter((g): g is CharacterGem => g !== null);
      if (gems.length > 0) {
        skillGroups.push({ slot: mapSlotName(item), gems });
      }
    }
  }

  const passives = character.passives ?? {};
  const nodeSet = new Set<number>();
  for (const raw of [...(passives.hashes ?? []), ...(passives.hashes_ex ?? [])]) {
    const n = Number(raw);
    if (Number.isFinite(n)) nodeSet.add(n);
  }
  const passiveNodeIds = Array.from(nodeSet);

  const inventory: CharacterItem[] = [];
  if (Array.isArray(character.inventory)) {
    for (const item of character.inventory) {
      if (!item || typeof item !== "object") continue;
      inventory.push(normalizeGggItem(item, "Inventory"));
    }
  }

  return {
    source: "ggg-oauth",
    name: String(character.name ?? fallbackName).trim() || fallbackName,
    className,
    ascendancy,
    level: Math.max(1, Number(character.level ?? 1)),
    league: character.league ? String(character.league) : null,
    fetchedAt: new Date().toISOString(),
    equipment,
    ...(inventory.length > 0 ? { inventory } : {}),
    skillGroups,
    passiveNodeIds,
    passiveCount: passiveNodeIds.length,
  };
}

function unescapeXml(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseXmlAttrs(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrText)) !== null) {
    if (m[1] !== undefined && m[2] !== undefined) {
      attrs[m[1]] = unescapeXml(m[2]);
    }
  }
  return attrs;
}

function interpolateModRange(rawLine: string): {
  text: string;
  kind: "enchant" | "rune" | "crafted" | "fractured" | "normal";
} {
  let kind: "enchant" | "rune" | "crafted" | "fractured" | "normal" = "normal";
  if (rawLine.includes("{enchant}")) kind = "enchant";
  else if (rawLine.includes("{rune}")) kind = "rune";
  else if (rawLine.includes("{crafted}")) kind = "crafted";
  else if (rawLine.includes("{fractured}")) kind = "fractured";

  const rangeMatch = /\{range:([0-9.]+)\}/.exec(rawLine);
  const rangeVal =
    rangeMatch && rangeMatch[1] !== undefined ? Number(rangeMatch[1]) : 0.5;
  const clamped = Number.isFinite(rangeVal) ? Math.min(1, Math.max(0, rangeVal)) : 0.5;

  let text = rawLine.replace(/\{[^}]*\}/g, "").trim();
  text = text.replace(
    /\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g,
    (_full, aStr: string, bStr: string) => {
      const a = Number(aStr);
      const b = Number(bStr);
      const interpolated = a + clamped * (b - a);
      return Number.isInteger(a) && Number.isInteger(b)
        ? String(Math.round(interpolated))
        : interpolated.toFixed(1).replace(/\.0$/, "");
    },
  );
  return { text, kind };
}

const XML_ITEM_SKIP_RE =
  /^(Unique ID|Base Type Id|Crafted|Prefix|Suffix|Sockets|Energy Shield|Armour|Evasion|Ward|Charm Slots|Catalyst|CatalystQuality|Selected Variant|Variant|Has Alt Variant|Has Alt Variant Two|League|Source|Note|Radius|Limited to|Quality|Item Level|LevelReq|Implicits|Shaper Item|Elder Item|Fractured Item|Synthesised Item|Mirrored|Unidentified|Requirements|Level|Str|Dex|Int|Physical Damage|Elemental Damage|Chaos Damage|Critical Hit Chance|Attacks per Second|Reload Time|Block chance|Chance to Block|Spirit):/i;

function parseXmlItemBlock(rawBlock: string, slot: string): CharacterItem {
  const withoutTags = rawBlock.replace(/<ModRange[^>]*\/>/g, "");
  const lines = unescapeXml(withoutTags)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let rarity = "NORMAL";
  let ilvl: number | null = null;
  let quality: number | null = null;
  let levelReq: number | null = null;
  let implicitsExpected = 0;
  let seenImplicitsHeader = false;
  let headerEnded = false;
  let corrupted = false;
  const titleLines: string[] = [];
  const enchantMods: string[] = [];
  const runeMods: string[] = [];
  const implicitMods: string[] = [];
  const explicitMods: string[] = [];
  const craftedMods: string[] = [];
  const fracturedMods: string[] = [];

  for (const line of lines) {
    if (line.startsWith("Rarity:")) {
      rarity = line.slice("Rarity:".length).trim().toUpperCase() || "NORMAL";
      continue;
    }
    if (line.startsWith("Item Level:")) {
      const n = Number(/\d+/.exec(line)?.[0]);
      if (Number.isFinite(n)) ilvl = n;
      headerEnded = true;
      continue;
    }
    if (line.startsWith("Quality:")) {
      const n = Number(/\d+/.exec(line)?.[0]);
      if (Number.isFinite(n)) quality = n;
      headerEnded = true;
      continue;
    }
    if (line.startsWith("LevelReq:")) {
      const n = Number(/\d+/.exec(line)?.[0]);
      if (Number.isFinite(n)) levelReq = n;
      headerEnded = true;
      continue;
    }
    if (line.startsWith("Implicits:")) {
      const n = Number(/\d+/.exec(line)?.[0]);
      implicitsExpected = Number.isFinite(n) ? n : 0;
      seenImplicitsHeader = true;
      headerEnded = true;
      continue;
    }
    if (XML_ITEM_SKIP_RE.test(line)) {
      headerEnded = true;
      continue;
    }
    if (!headerEnded && !seenImplicitsHeader) {
      titleLines.push(line);
      continue;
    }
    if (line === "Corrupted") {
      corrupted = true;
      continue;
    }
    const { text, kind } = interpolateModRange(line);
    if (!text) continue;
    if (seenImplicitsHeader && implicitMods.length + enchantMods.length + runeMods.length < implicitsExpected) {
      if (kind === "enchant") enchantMods.push(text);
      else if (kind === "rune") runeMods.push(text);
      else implicitMods.push(text);
      continue;
    }
    if (kind === "enchant") enchantMods.push(text);
    else if (kind === "rune") runeMods.push(text);
    else if (kind === "crafted") craftedMods.push(text);
    else if (kind === "fractured") fracturedMods.push(text);
    else explicitMods.push(text);
  }

  let name: string | null = null;
  let baseType = "Unknown Base";
  if (titleLines.length >= 2) {
    name = titleLines[0] ?? null;
    baseType = titleLines[titleLines.length - 1] ?? "Unknown Base";
  } else if (titleLines.length === 1) {
    baseType = titleLines[0] ?? "Unknown Base";
  }

  const metrics = parseItemMetricsFromLines(lines);

  return {
    slot,
    name,
    baseType,
    rarity,
    ilvl,
    quality,
    levelReq,
    enchantMods,
    runeMods,
    implicitMods,
    explicitMods,
    craftedMods,
    fracturedMods,
    corrupted,
    ...(metrics ? { metrics } : {}),
  };
}

/**
 * Decode a base64 / base64url + zlib compressed PoB 2 share code into XML.
 */
export function decodeBuildShareCode(code: string): string {
  const cleaned = code.replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Share code is empty.");
  }
  const normalized = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const compressed = Buffer.from(padded, "base64");
  const xml = zlib.inflateSync(compressed).toString("utf8");
  if (!/<PathOfBuilding|<Build\b/i.test(xml)) {
    throw new Error("Decoded share code does not appear to be a valid PoB build XML.");
  }
  return xml;
}

/**
 * Parse a PoB 2 build XML export (pure TypeScript, zero external XML dependencies).
 */
export function parseBuildXml(
  xml: string,
  fallbackName = "Character",
  source: "local-xml" | "clipboard" = "local-xml",
): CharacterBuildModel {
  const buildMatch = /<Build\s+([^>]*?)(\/>|>)/.exec(xml);
  const buildAttrs = buildMatch && buildMatch[1] !== undefined ? parseXmlAttrs(buildMatch[1]) : {};
  const rawClass = buildAttrs.className || "Unknown";
  const rawAsc = buildAttrs.ascendClassName && buildAttrs.ascendClassName !== "None"
    ? buildAttrs.ascendClassName
    : null;
  const level = Math.max(1, Number(buildAttrs.level || 1));

  const reportedStats: Record<string, number> = {};
  const statRe = /<PlayerStat\s+([^>]*?)\/?>/g;
  let statMatch: RegExpExecArray | null;
  while ((statMatch = statRe.exec(xml)) !== null) {
    const attrs = parseXmlAttrs(statMatch[1] ?? "");
    const statName = attrs.stat;
    const statVal = attrs.value !== undefined ? Number(attrs.value) : NaN;
    if (statName && TRACKED_PLAYER_STATS.has(statName) && Number.isFinite(statVal)) {
      reportedStats[statName] = Math.round(statVal * 100) / 100;
    }
  }

  // Extract items by numeric id.
  const itemsById = new Map<string, string>();
  const itemRe = /<Item\s+([^>]*)>([\s\S]*?)<\/Item>/g;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRe.exec(xml)) !== null) {
    const itemId = parseXmlAttrs(itemMatch[1] ?? "").id;
    if (itemId && itemMatch[2] !== undefined) {
      itemsById.set(itemId, itemMatch[2]);
    }
  }

  // Select active ItemSet.
  const itemsHeaderMatch = /<Items\s+([^>]*)>/.exec(xml);
  const activeItemSetId =
    itemsHeaderMatch && itemsHeaderMatch[1] !== undefined
      ? (parseXmlAttrs(itemsHeaderMatch[1]).activeItemSet ?? "1")
      : "1";
  const itemSetRe = /<ItemSet\s+([^>]*)>([\s\S]*?)<\/ItemSet>/g;
  let chosenItemSetBody = "";
  let firstItemSetBody = "";
  let isMatch: RegExpExecArray | null;
  while ((isMatch = itemSetRe.exec(xml)) !== null) {
    const body = isMatch[2] ?? "";
    if (!firstItemSetBody) firstItemSetBody = body;
    const attrs = parseXmlAttrs(isMatch[1] ?? "");
    if (attrs.id === activeItemSetId) {
      chosenItemSetBody = body;
      break;
    }
  }
  const itemSetBody = chosenItemSetBody || firstItemSetBody;

  const equipment: CharacterItem[] = [];
  const slotRe = /<Slot\s+([^>]*?)\/?>/g;
  let slotMatch: RegExpExecArray | null;
  while ((slotMatch = slotRe.exec(itemSetBody)) !== null) {
    const attrs = parseXmlAttrs(slotMatch[1] ?? "");
    const itemId = attrs.itemId;
    const slotName = attrs.name;
    if (!itemId || itemId === "0" || !slotName) continue;
    const rawItem = itemsById.get(itemId);
    if (!rawItem) continue;
    equipment.push(parseXmlItemBlock(rawItem, slotName));
  }

  // Parse active SkillSet.
  const skillsHeaderMatch = /<Skills\s+([^>]*)>/.exec(xml);
  const activeSkillSetId =
    skillsHeaderMatch && skillsHeaderMatch[1] !== undefined
      ? (parseXmlAttrs(skillsHeaderMatch[1]).activeSkillSet ?? "1")
      : "1";
  const skillSetRe = /<SkillSet\s+([^>]*)>([\s\S]*?)<\/SkillSet>/g;
  let chosenSkillSetBody = "";
  let firstSkillSetBody = "";
  let ssMatch: RegExpExecArray | null;
  while ((ssMatch = skillSetRe.exec(xml)) !== null) {
    const body = ssMatch[2] ?? "";
    if (!firstSkillSetBody) firstSkillSetBody = body;
    if (parseXmlAttrs(ssMatch[1] ?? "").id === activeSkillSetId) {
      chosenSkillSetBody = body;
      break;
    }
  }
  const skillSetBody = chosenSkillSetBody || firstSkillSetBody;

  const skillGroups: CharacterSkillGroup[] = [];
  const skillRe = /<Skill\s+([^>]*)>([\s\S]*?)<\/Skill>/g;
  let skMatch: RegExpExecArray | null;
  while ((skMatch = skillRe.exec(skillSetBody)) !== null) {
    const skAttrs = parseXmlAttrs(skMatch[1] ?? "");
    const gems: CharacterGem[] = [];
    const gemRe = /<Gem\s+([^>]*?)\/?>/g;
    let gMatch: RegExpExecArray | null;
    while ((gMatch = gemRe.exec(skMatch[2] ?? "")) !== null) {
      const gAttrs = parseXmlAttrs(gMatch[1] ?? "");
      const gemName = gAttrs.nameSpec || gAttrs.skillId || "";
      if (!gemName) continue;
      gems.push({
        name: gemName,
        level: Math.max(1, Number(gAttrs.level || 1)),
        quality: Math.max(0, Number(gAttrs.quality || 0)),
        enabled: gAttrs.enabled !== "false",
        corrupted: gAttrs.corrupted === "true",
      });
    }
    if (gems.length > 0) {
      const weaponSets: number[] = [];
      if (skAttrs.set1 === "true") weaponSets.push(1);
      if (skAttrs.set2 === "true") weaponSets.push(2);
      if (skAttrs.set3 === "true") weaponSets.push(3);
      skillGroups.push({
        slot: skAttrs.slot || null,
        source: skAttrs.source || null,
        ...(weaponSets.length > 0 ? { weaponSets } : {}),
        enabled: skAttrs.enabled !== "false",
        gems,
      });
    }
  }

  // Parse active Spec nodes.
  const treeHeaderMatch = /<Tree\s+([^>]*)>/.exec(xml);
  const activeSpecIdx =
    treeHeaderMatch && treeHeaderMatch[1] !== undefined
      ? Math.max(1, Number(parseXmlAttrs(treeHeaderMatch[1]).activeSpec || 1))
      : 1;
  const specRe = /<Spec\s+([^>]*?)(\/>|>)/g;
  const specs: string[] = [];
  let spMatch: RegExpExecArray | null;
  while ((spMatch = specRe.exec(xml)) !== null) {
    const attrs = parseXmlAttrs(spMatch[1] ?? "");
    specs.push(attrs.nodes ?? "");
  }
  const chosenNodesStr = specs[activeSpecIdx - 1] ?? specs[0] ?? "";
  const nodeSet = new Set<number>();
  for (const part of chosenNodesStr.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const n = Number(trimmed);
    if (Number.isFinite(n)) nodeSet.add(n);
  }
  const passiveNodeIds = Array.from(nodeSet);

  return {
    source,
    name: fallbackName,
    className: rawClass,
    ascendancy: rawAsc,
    level,
    league: null,
    fetchedAt: new Date().toISOString(),
    equipment,
    skillGroups,
    passiveNodeIds,
    passiveCount: passiveNodeIds.length,
    reportedStats: Object.keys(reportedStats).length > 0 ? reportedStats : undefined,
  };
}

export function getItemAllMods(item: CharacterItem): string[] {
  return [
    ...item.enchantMods,
    ...item.runeMods,
    ...item.implicitMods,
    ...item.fracturedMods,
    ...item.explicitMods,
    ...item.craftedMods,
  ];
}

const RE_SINGLE_RES = /^\+?(-?\d+)% to (Fire|Cold|Lightning|Chaos) Resistance$/i;
const RE_DUAL_RES = /^\+?(-?\d+)% to (Fire|Cold|Lightning) and (Fire|Cold|Lightning) Resistances$/i;
const RE_ALL_ELE_RES = /^\+?(-?\d+)% to all Elemental Resistances$/i;
const RE_FLAT_LIFE = /^\+?(\d+) to maximum Life$/i;
const RE_FLAT_ES = /^\+?(\d+) to maximum Energy Shield$/i;
const RE_FLAT_MANA = /^\+?(\d+) to maximum Mana$/i;
const RE_STR = /^\+?(\d+) to Strength$/i;
const RE_DEX = /^\+?(\d+) to Dexterity$/i;
const RE_INT = /^\+?(\d+) to Intelligence$/i;
const RE_DUAL_ATTR = /^\+?(\d+) to (Strength|Dexterity|Intelligence) and (Strength|Dexterity|Intelligence)$/i;
const RE_ALL_ATTR = /^\+?(\d+) to all Attributes$/i;
const RE_MOVE_SPEED = /^\+?(\d+)% increased Movement Speed$/i;
const RE_SPIRIT = /^\+?(\d+) to Spirit$/i;
const RE_HIGHLIGHT_MOD =
  /Resistance|maximum Life|maximum Energy Shield|maximum Mana|Movement Speed|Spirit|Level of all|extra|more Spell Damage|Trigger|Grants Skill/i;

function addSummaryAttr(sum: ItemStatSummary, attr: string, amount: number): void {
  const lower = attr.toLowerCase();
  if (lower === "strength") sum.strength += amount;
  else if (lower === "dexterity") sum.dexterity += amount;
  else if (lower === "intelligence") sum.intelligence += amount;
}

function addSummaryRes(sum: ItemStatSummary, element: string, amount: number): void {
  const lower = element.toLowerCase();
  if (lower === "fire") sum.fireRes += amount;
  else if (lower === "cold") sum.coldRes += amount;
  else if (lower === "lightning") sum.lightningRes += amount;
  else if (lower === "chaos") sum.chaosRes += amount;
}

/**
 * Sum core resistance, pool, attribute, movement speed, and spirit stats from raw PoE 2 mod lines.
 */
export function summarizeModLines(mods: string[]): ItemStatSummary {
  const sum: ItemStatSummary = {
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
  for (const mod of mods) {
    let m: RegExpExecArray | null;
    if ((m = RE_SINGLE_RES.exec(mod)) && m[1] !== undefined && m[2] !== undefined) {
      addSummaryRes(sum, m[2], Number(m[1]));
    } else if (
      (m = RE_DUAL_RES.exec(mod)) &&
      m[1] !== undefined &&
      m[2] !== undefined &&
      m[3] !== undefined
    ) {
      const val = Number(m[1]);
      addSummaryRes(sum, m[2], val);
      addSummaryRes(sum, m[3], val);
    } else if ((m = RE_ALL_ELE_RES.exec(mod)) && m[1] !== undefined) {
      const val = Number(m[1]);
      sum.fireRes += val;
      sum.coldRes += val;
      sum.lightningRes += val;
    } else if ((m = RE_FLAT_LIFE.exec(mod)) && m[1] !== undefined) {
      sum.flatLife += Number(m[1]);
    } else if ((m = RE_FLAT_ES.exec(mod)) && m[1] !== undefined) {
      sum.flatEnergyShield += Number(m[1]);
    } else if ((m = RE_FLAT_MANA.exec(mod)) && m[1] !== undefined) {
      sum.flatMana += Number(m[1]);
    } else if ((m = RE_STR.exec(mod)) && m[1] !== undefined) {
      sum.strength += Number(m[1]);
    } else if ((m = RE_DEX.exec(mod)) && m[1] !== undefined) {
      sum.dexterity += Number(m[1]);
    } else if ((m = RE_INT.exec(mod)) && m[1] !== undefined) {
      sum.intelligence += Number(m[1]);
    } else if (
      (m = RE_DUAL_ATTR.exec(mod)) &&
      m[1] !== undefined &&
      m[2] !== undefined &&
      m[3] !== undefined
    ) {
      const val = Number(m[1]);
      addSummaryAttr(sum, m[2], val);
      addSummaryAttr(sum, m[3], val);
    } else if ((m = RE_ALL_ATTR.exec(mod)) && m[1] !== undefined) {
      const val = Number(m[1]);
      sum.strength += val;
      sum.dexterity += val;
      sum.intelligence += val;
    } else if ((m = RE_MOVE_SPEED.exec(mod)) && m[1] !== undefined) {
      sum.movementSpeed += Number(m[1]);
    } else if ((m = RE_SPIRIT.exec(mod)) && m[1] !== undefined) {
      sum.spirit += Number(m[1]);
    }
  }
  return sum;
}

const KEYSTONE_NOTES: Readonly<Record<string, string>> = {
  "Chaos Inoculation":
    "Keystone Chaos Inoculation allocated: immune to Chaos damage (Chaos Resistance is irrelevant).",
  "Iron Reflexes":
    "Keystone Iron Reflexes allocated: Evasion Rating converts to Armour.",
  "Giant's Blood":
    "Keystone Giant's Blood allocated: Two-Handed melee weapons can be wielded in one hand (triples attribute requirements).",
  "Mind over Matter":
    "Keystone Mind over Matter allocated: all damage is taken from Mana before Life (Mana recovery is defensive EHP).",
  "Eldritch Battery":
    "Keystone Eldritch Battery allocated: Energy Shield converts to maximum Mana.",
  "Blood Magic":
    "Keystone Blood Magic allocated: removes Mana; skills cost Life instead.",
  "Resolute Technique":
    "Keystone Resolute Technique allocated: hits cannot be evaded and cannot deal Critical Hits (Crit mods add no DPS).",
};

/**
 * Pure local analysis of a CharacterBuildModel: gear resistance/stat totals, empty slots, passives, and warnings.
 */
export function analyzeCharacterBuild(
  build: CharacterBuildModel,
  passiveIndex?: PassiveTreeIndex | null,
): BuildAnalysis {
  const gearResistances: GearResistances = { fire: 0, cold: 0, lightning: 0, chaos: 0 };
  const gearTotals: GearTotals = {
    flatLife: 0,
    flatEnergyShield: 0,
    flatMana: 0,
    strength: 0,
    dexterity: 0,
    intelligence: 0,
    allAttributes: 0,
    movementSpeed: 0,
    spirit: 0,
  };

  const occupiedSlots = new Set<string>();
  const slotHighlights: SlotHighlight[] = [];
  let bootsHaveMoveSpeed = false;

  for (const item of build.equipment) {
    occupiedSlots.add(item.slot);
    const mods = getItemAllMods(item);
    const itemSum = summarizeModLines(mods);
    gearResistances.fire += itemSum.fireRes;
    gearResistances.cold += itemSum.coldRes;
    gearResistances.lightning += itemSum.lightningRes;
    gearResistances.chaos += itemSum.chaosRes;
    gearTotals.flatLife += itemSum.flatLife;
    gearTotals.flatEnergyShield += itemSum.flatEnergyShield;
    gearTotals.flatMana += itemSum.flatMana;
    gearTotals.strength += itemSum.strength;
    gearTotals.dexterity += itemSum.dexterity;
    gearTotals.intelligence += itemSum.intelligence;
    gearTotals.movementSpeed += itemSum.movementSpeed;
    gearTotals.spirit += itemSum.spirit;
    if (item.slot === "Boots" && itemSum.movementSpeed > 0) {
      bootsHaveMoveSpeed = true;
    }
    for (const mod of mods) {
      const m = RE_ALL_ATTR.exec(mod);
      if (m && m[1] !== undefined) {
        gearTotals.allAttributes += Number(m[1]);
      }
    }

    const label = item.name ? `${item.name} (${item.baseType})` : item.baseType;
    const keyMods = mods.filter((mod) => RE_HIGHLIGHT_MOD.test(mod)).slice(0, 4);
    slotHighlights.push({
      slot: item.slot,
      rarity: item.rarity,
      label,
      ilvl: item.ilvl,
      keyMods,
    });
  }

  const emptySlots = CORE_SLOTS.filter((slot) => !occupiedSlots.has(slot));
  const warnings: string[] = [];

  if (emptySlots.length > 0) {
    warnings.push(`Empty core slot(s): ${emptySlots.join(", ")}.`);
  }

  const passives =
    passiveIndex && build.passiveNodeIds.length > 0
      ? resolvePassiveNodes(build.passiveNodeIds, passiveIndex)
      : undefined;
  const allocatedKeystones = new Set((passives?.keystones ?? []).map((k) => k.name));

  const eleThreshold = build.level >= 30 ? 75 : 30;
  for (const [label, value] of [
    ["Fire", gearResistances.fire],
    ["Cold", gearResistances.cold],
    ["Lightning", gearResistances.lightning],
  ] as const) {
    if (value < eleThreshold) {
      warnings.push(
        `Low ${label} Resistance from gear (+${value}%, target >= ${eleThreshold}% before campaign penalties / passive tree).`,
      );
    }
  }
  if (gearResistances.chaos <= 0 && build.level >= 25 && !allocatedKeystones.has("Chaos Inoculation")) {
    warnings.push(`Chaos Resistance from gear is +${gearResistances.chaos}%.`);
  }
  if (occupiedSlots.has("Boots") && !bootsHaveMoveSpeed) {
    warnings.push("Equipped Boots have no Movement Speed modifier.");
  }

  if (build.level >= 50) {
    const weaponSlots = new Set(["Weapon 1", "Weapon 1 Swap", "Weapon 1 Set 3"]);
    for (const item of build.equipment) {
      if (
        weaponSlots.has(item.slot) &&
        (item.rarity === "RARE" || item.rarity === "UNIQUE") &&
        item.quality === 0 &&
        !item.corrupted
      ) {
        const label = item.name ? `${item.name} (${item.baseType})` : item.baseType;
        warnings.push(
          `Weapon "${label}" (${item.slot}) has 0% Quality (use Blacksmith's Whetstones for multiplicative local damage).`,
        );
      }
    }
  }

  if (build.reportedStats) {
    const rs = build.reportedStats;
    for (const [attrLabel, valKey, reqKey] of [
      ["Str", "Str", "ReqStr"],
      ["Dex", "Dex", "ReqDex"],
      ["Int", "Int", "ReqInt"],
    ] as const) {
      const val = rs[valKey];
      const req = rs[reqKey];
      if (val !== undefined && req !== undefined && req > 0) {
        if (val < req) {
          warnings.push(`Below ${attrLabel} requirement: ${val}/${req}.`);
        } else if (val - req <= 10) {
          warnings.push(`Tight ${attrLabel} margin: ${val}/${req} (+${val - req} spare).`);
        }
      }
    }
  }

  const reBrutality = /^brutality\b/i;
  const reElemForBrutality =
    /^(lightning|cold|fire)\s+(attunement|infusion)|^neural overload|^electrocute|^conduction/i;
  const reElemFocus = /^elemental focus\b/i;
  const reAilmentForElemFocus =
    /^electrocute|^neural overload|^conduction|^ignite|^freeze|^shock/i;

  for (const sg of build.skillGroups) {
    if (sg.enabled === false) continue;
    const enabledGems = sg.gems.filter((g) => g.enabled);
    if (enabledGems.length < 2) continue;
    const leadName = enabledGems[0]?.name ?? "Skill";
    const hasBrutality = enabledGems.some((g) => reBrutality.test(g.name));
    if (hasBrutality) {
      const conflicting = enabledGems
        .filter((g) => reElemForBrutality.test(g.name))
        .map((g) => g.name);
      if (conflicting.length > 0) {
        warnings.push(
          `Gem anti-synergy in "${leadName}": Brutality cuts elemental damage by 50%, weakening ${conflicting.join(", ")}.`,
        );
      }
    }
    const hasElemFocus = enabledGems.some((g) => reElemFocus.test(g.name));
    if (hasElemFocus) {
      const conflicting = enabledGems
        .filter((g) => reAilmentForElemFocus.test(g.name))
        .map((g) => g.name);
      if (conflicting.length > 0) {
        warnings.push(
          `Gem anti-synergy in "${leadName}": Elemental Focus prevents inflicting Elemental Ailments, breaking ${conflicting.join(", ")}.`,
        );
      }
    }
  }

  const notes: string[] = [
    "Gear totals sum explicit/implicit/enchant/rune/crafted/fractured modifiers on equipped items only. Passive tree bonuses and campaign resistance penalties apply separately in-game.",
  ];
  if ((build.source === "local-xml" || build.source === "clipboard") && build.reportedStats) {
    notes.push(
      "Snapshot includes pre-computed PlayerStat values embedded in the imported XML/share-code build.",
    );
  }
  for (const ks of passives?.keystones ?? []) {
    const note = KEYSTONE_NOTES[ks.name];
    if (note) notes.push(note);
  }

  return {
    gearResistances,
    gearTotals,
    emptySlots,
    slotHighlights,
    warnings,
    notes,
    ...(passives ? { passives } : {}),
  };
}

export function formatBuildAnalysisMarkdown(
  build: CharacterBuildModel,
  analysis: BuildAnalysis,
): string {
  const lines: string[] = [];
  const asc = build.ascendancy ? ` / ${build.ascendancy}` : "";
  lines.push(`### Character Build: ${build.name} (${build.className}${asc} Lv ${build.level})`);
  lines.push(
    `- Source: \`${build.source}\`${build.league ? ` | League: ${build.league}` : ""} | Passive Nodes: ${build.passiveCount} | Equipped Items: ${build.equipment.length}`,
  );
  const gr = analysis.gearResistances;
  lines.push(
    `- Gear Resistances (items only): Fire **+${gr.fire}%** | Cold **+${gr.cold}%** | Lightning **+${gr.lightning}%** | Chaos **+${gr.chaos}%**`,
  );
  const gt = analysis.gearTotals;
  lines.push(
    `- Gear Totals (items only): +${gt.flatLife} Life | +${gt.flatEnergyShield} ES | +${gt.flatMana} Mana | +${gt.strength} Str / +${gt.dexterity} Dex / +${gt.intelligence} Int | +${gt.movementSpeed}% MS | +${gt.spirit} Spirit`,
  );

  if (build.reportedStats) {
    const rs = build.reportedStats;
    const fmtRes = (val: number, overcap?: number): string =>
      overcap !== undefined && overcap > 0 ? `${val}(+${overcap})` : String(val);

    const parts: string[] = [];
    if (rs.Life !== undefined) parts.push(`Life ${rs.Life}`);
    if (rs.EnergyShield !== undefined) parts.push(`ES ${rs.EnergyShield}`);
    if (rs.Mana !== undefined) parts.push(`Mana ${rs.Mana}`);
    if (rs.Spirit !== undefined) {
      parts.push(
        rs.SpiritUnreserved !== undefined
          ? `Spirit ${rs.SpiritUnreserved}/${rs.Spirit} free`
          : `Spirit ${rs.Spirit}`,
      );
    }
    if (
      rs.FireResist !== undefined &&
      rs.ColdResist !== undefined &&
      rs.LightningResist !== undefined &&
      rs.ChaosResist !== undefined
    ) {
      parts.push(
        `Res ${fmtRes(rs.FireResist, rs.FireResistOverCap)}/${fmtRes(rs.ColdResist, rs.ColdResistOverCap)}/${fmtRes(rs.LightningResist, rs.LightningResistOverCap)}/${fmtRes(rs.ChaosResist, rs.ChaosResistOverCap)}`,
      );
    }
    if (parts.length > 0) {
      lines.push(`- Embedded Snapshot Stats: ${parts.join(" | ")}`);
    }

    const combatParts: string[] = [];
    const dps = rs.TotalDPS ?? rs.CombinedDPS;
    if (dps !== undefined) combatParts.push(`DPS ${Math.round(dps)}`);
    if (rs.AverageDamage !== undefined) combatParts.push(`Avg ${Math.round(rs.AverageDamage)}`);
    if (rs.Speed !== undefined) combatParts.push(`Speed ${rs.Speed}/s`);
    if (rs.HitChance !== undefined) combatParts.push(`Hit ${rs.HitChance}%`);
    if (rs.ManaCost !== undefined || rs.ManaRegenRecovery !== undefined) {
      const costText =
        rs.ManaPerSecondCost !== undefined
          ? `${rs.ManaCost ?? "?"} (${rs.ManaPerSecondCost}/s)`
          : String(rs.ManaCost ?? "?");
      combatParts.push(`Mana Cost ${costText} vs Regen ${rs.ManaRegenRecovery ?? "?"}/s`);
    }
    const attrParts: string[] = [];
    if (rs.Str !== undefined) attrParts.push(`Str ${rs.Str}${rs.ReqStr !== undefined ? `/${rs.ReqStr}` : ""}`);
    if (rs.Dex !== undefined) attrParts.push(`Dex ${rs.Dex}${rs.ReqDex !== undefined ? `/${rs.ReqDex}` : ""}`);
    if (rs.Int !== undefined) attrParts.push(`Int ${rs.Int}${rs.ReqInt !== undefined ? `/${rs.ReqInt}` : ""}`);
    if (attrParts.length > 0) combatParts.push(attrParts.join(" "));
    if (combatParts.length > 0) {
      lines.push(`- Snapshot Combat & Reqs: ${combatParts.join(" | ")}`);
    }
  }

  if (analysis.warnings.length > 0) {
    lines.push("", "#### Gaps & Warnings");
    for (const w of analysis.warnings) {
      lines.push(`- ${w}`);
    }
  }

  if (analysis.slotHighlights.length > 0) {
    lines.push("", "#### Equipped Gear");
    for (const sh of analysis.slotHighlights) {
      const modsText = sh.keyMods.length > 0 ? ` — ${sh.keyMods.join("; ")}` : "";
      lines.push(`- **${sh.slot}**: ${sh.label} [${sh.rarity}]${modsText}`);
    }
  }

  if (build.skillGroups.length > 0) {
    lines.push("", "#### Skills");
    for (const sg of build.skillGroups) {
      let prefix = "";
      if (sg.slot) {
        prefix = `[${sg.slot}] `;
      } else if (sg.weaponSets && sg.weaponSets.length > 0 && sg.weaponSets.length < 3) {
        prefix = `[Set ${sg.weaponSets.join("/")}] `;
      }
      const gemText = sg.gems
        .map((g) => `${g.name} (Lv ${g.level}${g.quality > 0 ? ` Q${g.quality}%` : ""}${g.enabled ? "" : ", off"})`)
        .join(" + ");
      lines.push(`- ${prefix}${gemText}`);
    }
  }

  if (
    analysis.passives &&
    (analysis.passives.keystones.length > 0 ||
      analysis.passives.ascendancyNotables.length > 0 ||
      analysis.passives.notables.length > 0)
  ) {
    lines.push("", "#### Keystones & Notables");
    if (analysis.passives.keystones.length > 0) {
      for (const ks of analysis.passives.keystones) {
        const desc = ks.stats.length > 0 ? ` — ${ks.stats.slice(0, 2).join("; ")}` : "";
        lines.push(`- **Keystone: ${ks.name}**${desc}`);
      }
    }
    if (analysis.passives.ascendancyNotables.length > 0) {
      lines.push(
        `- **Ascendancy**: ${analysis.passives.ascendancyNotables.map((n) => n.name).join(", ")}`,
      );
    }
    if (analysis.passives.notables.length > 0) {
      const shown = analysis.passives.notables.slice(0, 12).map((n) => n.name);
      const extra = analysis.passives.notables.length - shown.length;
      lines.push(
        `- **Notables (${analysis.passives.notables.length})**: ${shown.join(", ")}${extra > 0 ? ` (+${extra} more)` : ""}`,
      );
    }
  }

  if (analysis.notes.length > 0) {
    lines.push("", ...analysis.notes.map((n) => `> ${n}`));
  }

  return lines.join("\n");
}
