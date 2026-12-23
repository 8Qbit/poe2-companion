import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { analyzeCharacterBuild } from "../src/character.ts";
import {
  buildSingleItemTradeUrl,
  buildTradeSearchPayload,
  matchTradeStats,
  normalizeTradeMods,
  resolveCategory,
  tradeListingToHudTooltip,
} from "../src/trade.ts";
import type {
  CharacterBuildModel,
  PassiveTreeIndex,
  TradeListingItem,
  TradeStatEntry,
} from "../src/types.ts";
import { deriveUpgradePlan, rankUpgradeListings, selectBestSlotCombination } from "../src/upgrades.ts";

test("trade helpers resolve category aliases, rank stats, normalize PoE 2 mod objects, and build payloads", () => {
  assert.equal(resolveCategory("boots"), "armour.boots");
  assert.equal(resolveCategory("Body Armour"), "armour.chest");
  assert.equal(resolveCategory("weapon.wand"), "weapon.wand");
  assert.equal(resolveCategory("nonexistent_slot"), null);

  const sampleStats: TradeStatEntry[] = [
    { id: "explicit.stat_2653955271", text: "Damage Penetrates #% Fire Resistance", type: "explicit" },
    { id: "explicit.stat_3372524247", text: "#% to Fire Resistance", type: "explicit" },
    { id: "pseudo.pseudo_total_fire_resistance", text: "+#% total to Fire Resistance", type: "pseudo" },
    { id: "explicit.stat_4095671657", text: "#% to Maximum Fire Resistance", type: "explicit" },
  ];
  const ranked = matchTradeStats(sampleStats, "fire resistance", 3);
  assert.equal(ranked[0]?.id, "pseudo.pseudo_total_fire_resistance");
  assert.equal(ranked[1]?.id, "explicit.stat_3372524247");

  assert.deepEqual(
    normalizeTradeMods([
      { description: "+20% to [Resistances|Fire Resistance]" },
      { description: "+30 to [Evasion] Rating" },
      "10% increased Movement Speed",
    ]),
    ["+20% to Fire Resistance", "+30 to Evasion Rating", "10% increased Movement Speed"],
  );

  const payload = buildTradeSearchPayload(
    { maxLevel: 8, maxPrice: 5, priceCurrency: "exalted", status: "securable" },
    "armour.boots",
    [{ input: "fire resistance", id: "pseudo.pseudo_total_fire_resistance", text: "+#% total to Fire Resistance", min: 15 }],
  );
  assert.deepEqual(payload, {
    query: {
      status: { option: "securable" },
      stats: [
        {
          type: "and",
          filters: [
            { id: "pseudo.pseudo_total_fire_resistance", value: { min: 15 }, disabled: false },
          ],
        },
      ],
      filters: {
        type_filters: { filters: { category: { option: "armour.boots" } } },
        req_filters: { filters: { lvl: { max: 8 } } },
        trade_filters: { filters: { price: { max: 5, option: "exalted" } } },
      },
    },
    sort: { price: "asc" },
  });

  const uniquePayload = buildTradeSearchPayload(
    { name: "Dusk Vigil", status: "securable" },
    "weapon.staff",
    [],
  );
  assert.deepEqual(uniquePayload, {
    query: {
      status: { option: "securable" },
      name: "Dusk Vigil",
      filters: {
        type_filters: { filters: { category: { option: "weapon.staff" } } },
      },
    },
    sort: { price: "asc" },
  });
});

test("matchTradeStats skips broken pseudo and negative movement speed and buildTradeSearchPayload supports equipment_filters, sort, and relative currency", () => {
  const stats: TradeStatEntry[] = [
    { id: "pseudo.pseudo_increased_movement_speed", text: "#% increased Movement Speed", type: "pseudo" },
    { id: "explicit.stat_2146799605", text: "#% less Movement Speed", type: "explicit" },
    { id: "explicit.stat_2250533757", text: "#% increased Movement Speed", type: "explicit" },
  ];
  const ranked = matchTradeStats(stats, "movement speed", 2);
  assert.equal(ranked[0]?.id, "explicit.stat_2250533757");

  const payload = buildTradeSearchPayload(
    {
      minPdps: 250,
      minArmour: 150,
      maxPrice: 10,
      priceCurrency: "any",
      sort: "pdps",
      status: "securable",
    },
    "weapon.twomace",
    [],
  );
  assert.deepEqual(payload, {
    query: {
      status: { option: "securable" },
      filters: {
        type_filters: { filters: { category: { option: "weapon.twomace" } } },
        equipment_filters: { filters: { pdps: { min: 250 }, ar: { min: 150 } } },
        trade_filters: { filters: { price: { max: 10 } } },
      },
    },
    sort: { pdps: "desc" },
  });
});

test("deriveUpgradePlan and rankUpgradeListings prioritize uncapped resistances, honor keystones, and flag attribute drops", () => {
  const build: CharacterBuildModel = {
    source: "clipboard",
    name: "JaxterTest",
    className: "Duelist",
    ascendancy: "Master at Arms",
    level: 71,
    league: "Conquerors of Wraeclast",
    fetchedAt: new Date().toISOString(),
    equipment: [
      {
        slot: "Boots",
        name: "Old Greaves",
        baseType: "Iron Greaves",
        rarity: "RARE",
        ilvl: 50,
        quality: 0,
        levelReq: 45,
        enchantMods: [],
        runeMods: [],
        implicitMods: [],
        explicitMods: ["20% increased Movement Speed", "+15 to Dexterity"],
        craftedMods: [],
        fracturedMods: [],
        corrupted: false,
        metrics: { armour: 100 },
      },
    ],
    skillGroups: [],
    passiveNodeIds: [10],
    passiveCount: 1,
    reportedStats: {
      Life: 2000,
      EnergyShield: 0,
      FireResist: 73,
      ColdResist: 50,
      LightningResist: 75,
      ChaosResist: 0,
      Str: 170,
      ReqStr: 100,
      Dex: 95,
      ReqDex: 88,
      Int: 60,
      ReqInt: 15,
    },
  };
  const passiveIndex: PassiveTreeIndex = {
    nodes: {
      "10": { name: "Iron Reflexes", kind: "keystone", stats: ["Converts all Evasion Rating to Armour"] },
    },
  };
  const analysis = analyzeCharacterBuild(build, passiveIndex);
  const plan = deriveUpgradePlan(build, analysis, { slot: "boots", maxPrice: 5, priceCurrency: "chaos" });
  assert.equal(plan.targetSlot, "Boots");
  assert.equal(plan.resolvedCategory, "armour.boots");
  assert.equal(plan.appliedCaps.maxLevel, 71);
  // Dex cap subtracts the 15 Dex from Old Greaves!
  assert.equal(plan.appliedCaps.maxDex, 80);
  assert.ok(plan.appliedFilters.some((f) => /cold resistance/i.test(f)));
  assert.ok(plan.appliedFilters.some((f) => /Movement Speed >= 20%/i.test(f)));

  const listings: TradeListingItem[] = [
    {
      id: "l1",
      name: "Risky Step",
      baseType: "Steel Greaves",
      rarity: "RARE",
      ilvl: 65,
      levelReq: 60,
      price: { amount: 2, currency: "chaos" },
      goldFee: 500,
      seller: "A",
      indexed: null,
      implicits: [],
      explicits: ["25% increased Movement Speed", "+30% to Cold Resistance"],
      enchants: [],
      runes: [],
      corrupted: false,
      metrics: { armour: 150 },
    },
    {
      id: "l2",
      name: "Great Step",
      baseType: "Evade Greaves",
      rarity: "RARE",
      ilvl: 68,
      levelReq: 62,
      price: { amount: 3, currency: "chaos" },
      goldFee: 500,
      seller: "B",
      indexed: null,
      implicits: [],
      explicits: ["25% increased Movement Speed", "+35% to Cold Resistance", "+80 to maximum Life", "+10 to Dexterity"],
      enchants: [],
      runes: [],
      corrupted: false,
      metrics: { evasion: 220 },
    },
  ];
  const ranked = rankUpgradeListings(listings, build, analysis, "Boots", build.equipment[0]!, "auto");
  assert.equal(ranked[0]?.listing.name, "Great Step");
  assert.equal(ranked[0]?.warnings.length, 0);
  assert.ok(ranked[1]?.warnings.some((w) => /Drops Dex to 80\/88/.test(w)));
});

test("selectBestSlotCombination picks optimal 2-slot bundle within totalBudget to cap elemental resistances", () => {
  const mkCand = (name: string, amount: number, coldRes: number, fireRes: number, score: number) => ({
    listing: {
      id: name,
      name,
      baseType: "Base",
      rarity: "RARE",
      ilvl: 65,
      levelReq: 55,
      price: { amount, currency: "exalted" },
      goldFee: null,
      seller: null,
      indexed: null,
      implicits: [],
      explicits: [],
      enchants: [],
      runes: [],
      corrupted: false,
    },
    score,
    statDeltas: {
      fireRes,
      coldRes,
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
    },
    metricDeltas: null,
    highlights: [],
    warnings: [],
  });

  const combo = selectBestSlotCombination(
    [
      {
        slot: "Boots",
        equippedLabel: "Old Boots",
        tradeUrl: "https://example.test/boots",
        budgetAllocated: 5,
        candidates: [mkCand("BootsCap", 4, 25, 0, 60), mkCand("BootsExpensive", 9, 30, 20, 90)],
      },
      {
        slot: "Helmet",
        equippedLabel: "Old Helm",
        tradeUrl: "https://example.test/helm",
        budgetAllocated: 5,
        candidates: [mkCand("HelmFix", 4, 0, 20, 50)],
      },
    ],
    { fire: 60, cold: 50, lightning: 75, chaos: 0 },
    10,
  );
  assert.equal(combo.picks.length, 2);
  assert.equal(combo.estimatedTotalCost, 8);
  assert.equal(combo.remainingDeficit, 0);
  assert.equal(combo.projectedResistances.fire, 80);
  assert.equal(combo.projectedResistances.cold, 75);

  // Never recommend a downgrade that worsens resistance deficit compared to keeping current gear.
  const worseCombo = selectBestSlotCombination(
    [
      {
        slot: "Gloves",
        equippedLabel: "Old Gloves",
        tradeUrl: "https://example.test/gloves",
        budgetAllocated: 5,
        candidates: [mkCand("BadGloves", 1, 9, -20, 5)],
      },
    ],
    { fire: 75, cold: 75, lightning: 65, chaos: 0 },
    5,
  );
  assert.equal(worseCombo.picks.length, 0);
  assert.equal(worseCombo.remainingDeficit, 10);
});

test("buildSingleItemTradeUrl encodes stateless exact-listing queries and omits name for Rares", () => {
  const rareUrl = buildSingleItemTradeUrl("Conquerors of Wraeclast", {
    name: "Rage Hand",
    baseType: "Signet Cuffs",
    rarity: "RARE",
    ilvl: 68,
    price: { amount: 1, currency: "regal" },
    goldFee: 1200,
    seller: "Seller#1234",
  });
  assert.ok(rareUrl);
  assert.match(rareUrl, /^https:\/\/www\.pathofexile\.com\/trade2\/search\/poe2\/Conquerors%20of%20Wraeclast\//);
  const rareId = rareUrl.split("/").pop() ?? "";
  const rareDecoded = JSON.parse(gunzipSync(Buffer.from(rareId, "base64url")).toString("utf8")) as {
    status: { option: string };
    type: string;
    name?: string;
    filters: {
      type_filters?: { filters: { ilvl: { min: number; max: number } } };
      trade_filters: { filters: { account: { input: string }; price?: { option: string; min: number; max: number } } };
    };
  };
  assert.equal(rareDecoded.status.option, "securable");
  assert.equal(rareDecoded.type, "Signet Cuffs");
  assert.equal(rareDecoded.name, undefined);
  assert.deepEqual(rareDecoded.filters.type_filters?.filters.ilvl, { min: 68, max: 68 });
  assert.equal(rareDecoded.filters.trade_filters.filters.account.input, "Seller#1234");
  assert.deepEqual(rareDecoded.filters.trade_filters.filters.price, { option: "regal", min: 1, max: 1 });

  const uniqueUrl = buildSingleItemTradeUrl("Conquerors of Wraeclast", {
    name: "Dusk Vigil",
    baseType: "Ashen Staff",
    rarity: "UNIQUE",
    ilvl: 40,
    price: { amount: 5, currency: "exalted" },
    goldFee: null,
    seller: "Mage#99",
  });
  assert.ok(uniqueUrl);
  const uniqueId = uniqueUrl.split("/").pop() ?? "";
  const uniqueDecoded = JSON.parse(gunzipSync(Buffer.from(uniqueId, "base64url")).toString("utf8")) as {
    status: { option: string };
    name?: string;
  };
  assert.equal(uniqueDecoded.status.option, "available");
  assert.equal(uniqueDecoded.name, "Dusk Vigil");

  assert.equal(
    buildSingleItemTradeUrl("Conquerors of Wraeclast", {
      name: "No Seller",
      baseType: "Signet Cuffs",
      rarity: "RARE",
      ilvl: 68,
      price: null,
      goldFee: null,
      seller: null,
    }),
    undefined,
  );
});

test("tradeListingToHudTooltip preserves mods, requirements, metrics, metadata, and deltas", () => {
  const tt = tradeListingToHudTooltip(
    {
      id: "abc",
      name: "Rage Hand",
      baseType: "Signet Cuffs",
      rarity: "RARE",
      ilvl: 68,
      quality: 10,
      levelReq: 58,
      strReq: 40,
      dexReq: null,
      intReq: 30,
      sockets: 2,
      price: { amount: 2, currency: "exalted" },
      goldFee: 1450,
      seller: "Trader#42",
      indexed: "2026-12-23T12:00:00Z",
      enchants: ["+10% quality bonus"],
      runes: ["+12% to Cold Resistance"],
      implicits: ["+15 to maximum Life"],
      fractured: ["+40% to Fire Resistance"],
      desecrated: ["+20% to Chaos Resistance"],
      explicits: ["+85 to maximum Life"],
      corrupted: true,
      metrics: { armour: 150, es: 45 },
    },
    ["+85 Life", "+12% Cold Res"],
  );
  assert.equal(tt.name, "Rage Hand");
  assert.equal(tt.quality, 10);
  assert.equal(tt.sockets, 2);
  assert.deepEqual(tt.requirements, { level: 58, str: 40, dex: null, int: 30 });
  assert.deepEqual(tt.metrics, { armour: 150, es: 45 });
  assert.deepEqual(tt.fractured, ["+40% to Fire Resistance"]);
  assert.deepEqual(tt.desecrated, ["+20% to Chaos Resistance"]);
  assert.equal(tt.corrupted, true);
  assert.equal(tt.price, "2 exalted");
  assert.equal(tt.goldFee, 1450);
  assert.equal(tt.seller, "Trader#42");
  assert.deepEqual(tt.deltas, ["+85 Life", "+12% Cold Res"]);
});
