import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { analyzeCharacterBuild } from "../src/character.ts";
import { loadConfig } from "../src/config.ts";
import { evaluateClipboardItem } from "../src/evaluator.ts";
import { inspectLootFilter } from "../src/local-client.ts";
import { analyzeClientLogSession, classifyZone, parseLogTimestampMs } from "../src/session.ts";
import type { CharacterBuildModel } from "../src/types.ts";

test("analyzeClientLogSession tracks durations, excludes login idle time, and classifies zones", () => {
  assert.equal(classifyZone("Clearfell Hideout", "HideoutClearfell", 60), "hideout");
  assert.equal(classifyZone("The Ziggurat Refuge", "G_Endgame_Town", 65), "town");
  assert.equal(classifyZone("Precursor Tower", "MapUniqueInitialTower", 65), "map");
  assert.equal(classifyZone("The Red Vale", "G1_5", 5), "combat");

  const sample = [
    "2026/12/23 01:00:00 100 1111 [INFO Client 1] Connected to ams.login.pathofexile2.com in 15ms.",
    '2026/12/23 01:00:10 101 1111 [DEBUG Client 1] Generating level 65 area "MapForest" with seed 123',
    "2026/12/23 01:00:10 102 1111 [INFO Client 1] [SCENE] Set Source [Forest Map]",
    "2026/12/23 01:02:10 103 1111 [INFO Client 1] : HeroTest (Sorceress) is now level 70",
    "2026/12/23 01:03:00 104 1111 [INFO Client 1] : HeroTest has been slain.",
    '2026/12/23 01:04:10 105 1111 [DEBUG Client 1] Generating level 65 area "G_Endgame_Town" with seed 1',
    "2026/12/23 01:04:10 106 1111 [INFO Client 1] [SCENE] Set Source [The Ziggurat Refuge]",
    "2026/12/23 01:05:10 107 1111 [INFO Client 1] Connected to ams.login.pathofexile2.com in 15ms.",
    // 30-minute idle at character select should NOT be added to town time.
    '2026/12/23 01:35:10 108 1111 [DEBUG Client 1] Generating level 68 area "MapCrypt" with seed 456',
    "2026/12/23 01:35:10 109 1111 [INFO Client 1] [SCENE] Set Source [Crypt Map]",
    "2026/12/23 01:37:10 110 1111 [INFO Client 1] @From Buyer: WTB item",
  ].join("\n");

  const nowMs = parseLogTimestampMs("2026/12/23 01:38:10");
  const stats = analyzeClientLogSession(sample, nowMs);
  assert.equal(stats.mapsRun, 2);
  assert.equal(stats.combatDurationSec, 420); // 240s Forest Map + 180s Crypt Map
  assert.equal(stats.townHideoutDurationSec, 60); // 60s town only (30m login excluded!)
  assert.equal(stats.averageMapDurationSec, 210);
  assert.equal(stats.hideoutPercent, 12.5);
  assert.equal(stats.totalDeaths, 1);
  assert.equal(stats.recentRuns[0]?.deaths, 1);
  assert.equal(stats.recentRuns[0]?.levelUps, 1);
  assert.equal(stats.recentWhispers.length, 1);
});

test("evaluateClipboardItem computes exact deltas against equipped slot and empty slot", async () => {
  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-eval-test-"));
  try {
    const cfg = loadConfig(tmpRuntime);
    const build: CharacterBuildModel = {
      source: "clipboard",
      name: "TestHero",
      className: "Duelist",
      ascendancy: "Master at Arms",
      level: 69,
      league: null,
      fetchedAt: new Date().toISOString(),
      equipment: [
        {
          slot: "Helmet",
          name: "Old Helm",
          baseType: "Greathelm",
          rarity: "RARE",
          ilvl: 50,
          quality: 0,
          levelReq: 50,
          enchantMods: [],
          runeMods: [],
          implicitMods: [],
          explicitMods: ["+20 to maximum Life", "+10% to Fire Resistance"],
          craftedMods: [],
          fracturedMods: [],
          corrupted: false,
        },
      ],
      skillGroups: [],
      passiveNodeIds: [],
      passiveCount: 0,
    };
    fs.mkdirSync(cfg.runtimeDir, { recursive: true });
    fs.writeFileSync(
      cfg.activeBuildPath,
      JSON.stringify({
        build,
        analysis: analyzeCharacterBuild(build),
        sourceRef: "test",
        syncedAt: new Date().toISOString(),
      }),
      "utf8",
    );

    const helmDump = [
      "Item Class: Helmets",
      "Rarity: Rare",
      "Frost Crown",
      "Gallant Helm",
      "--------",
      "Item Level: 61",
      "--------",
      "+120 to maximum Life",
      "+38% to Cold Resistance",
      "+20% to Lightning Resistance",
    ].join("\n");
    const helmEval = await evaluateClipboardItem(cfg, { rawText: helmDump, checkPrice: false });
    assert.equal(helmEval.ok, true);
    if (helmEval.ok) {
      assert.equal(helmEval.matchedSlot, "Helmet");
      assert.equal(helmEval.deltas?.flatLife, 100);
      assert.equal(helmEval.deltas?.coldRes, 38);
      assert.equal(helmEval.deltas?.lightningRes, 20);
      assert.equal(helmEval.deltas?.fireRes, -10);
      assert.match(helmEval.verdict, /upgrade/i);
    }

    const bootsDump = [
      "Item Class: Boots",
      "Rarity: Rare",
      "Quick Step",
      "Straw Sandals",
      "--------",
      "20% increased Movement Speed",
      "+18% to Fire Resistance",
    ].join("\n");
    const bootsEval = await evaluateClipboardItem(cfg, { rawText: bootsDump, checkPrice: false });
    assert.equal(bootsEval.ok, true);
    if (bootsEval.ok) {
      assert.equal(bootsEval.matchedSlot, "Boots");
      assert.equal(bootsEval.equippedItem, null);
      assert.match(bootsEval.verdict, /empty Boots slot/i);
    }
  } finally {
    fs.rmSync(tmpRuntime, { recursive: true, force: true });
  }
});

test("inspectLootFilter detects online-synced active filter and warns on stale local file", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-filter-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "poe2_production_Config.ini"),
      "[GENERAL]\nitem_filter=ABC123XY\nitem_filter_loaded_successfully=true\n",
      "utf8",
    );
    fs.mkdirSync(path.join(tmpDir, "OnlineFilters"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "OnlineFilters", "ABC123XY.filter"), "Show\n", "utf8");
    const oldFilterPath = path.join(tmpDir, "old_neversink.filter");
    fs.writeFileSync(
      oldFilterPath,
      "# VERSION: 1.0.2\n# STRICTNESS: Semi-Strict\nShow\n",
      "utf8",
    );
    const oldTime = new Date(Date.now() - 200 * 86_400_000);
    fs.utimesSync(oldFilterPath, oldTime, oldTime);

    const report = inspectLootFilter({ myGamesDir: tmpDir });
    assert.equal(report.ok, true);
    assert.equal(report.activeFilterId, "ABC123XY");
    assert.equal(report.loadedSuccessfully, true);
    assert.equal(report.sourceKind, "online_synced");
    assert.equal(report.onlineFiltersCount, 1);
    assert.equal(report.localFilters[0]?.versionHint, "1.0.2");
    assert.equal(report.localFilters[0]?.strictnessHint, "Semi-Strict");
    assert.ok(report.warnings.some((w) => /Unused local filter/.test(w)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("evaluateClipboardItem computes weapon DPS deltas and shield armour/block metrics", async () => {
  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-eval-wpn-"));
  try {
    const cfg = loadConfig(tmpRuntime);
    const build: CharacterBuildModel = {
      source: "clipboard",
      name: "WeaponHero",
      className: "Duelist",
      ascendancy: "Master at Arms",
      level: 70,
      league: null,
      fetchedAt: new Date().toISOString(),
      equipment: [
        {
          slot: "Weapon 1",
          name: "Old Maul",
          baseType: "Stone Maul",
          rarity: "RARE",
          ilvl: 60,
          quality: 10,
          levelReq: 58,
          enchantMods: [],
          runeMods: [],
          implicitMods: [],
          explicitMods: [],
          craftedMods: [],
          fracturedMods: [],
          corrupted: false,
          metrics: { pdps: 200, dps: 200, aps: 1.0 },
        },
      ],
      skillGroups: [],
      passiveNodeIds: [],
      passiveCount: 0,
    };
    fs.mkdirSync(cfg.runtimeDir, { recursive: true });
    fs.writeFileSync(
      cfg.activeBuildPath,
      JSON.stringify({
        build,
        analysis: analyzeCharacterBuild(build),
        sourceRef: "test",
        syncedAt: new Date().toISOString(),
      }),
      "utf8",
    );

    const candMace = [
      "Item Class: Two Hand Maces",
      "Rarity: Rare",
      "New Maul",
      "Anvil Maul",
      "--------",
      "Physical Damage: 200-300 (augmented)",
      "Attacks per Second: 1.20",
      "--------",
      "+2 to Level of all Melee Skills",
    ].join("\n");
    const res = await evaluateClipboardItem(cfg, { rawText: candMace, checkPrice: false });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.candidateMetrics?.pdps, 300);
      assert.equal(res.metricDeltas?.pdps, 100);
      assert.equal(res.metricDeltas?.dps, 100);
      assert.match(res.verdict, /weapon DPS upgrade/i);
    }
  } finally {
    fs.rmSync(tmpRuntime, { recursive: true, force: true });
  }
});
