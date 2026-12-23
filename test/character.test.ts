import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import test from "node:test";
import {
  analyzeCharacterBuild,
  decodeBuildShareCode,
  normalizeGggCharacter,
  parseBuildXml,
  parseItemMetricsFromLines,
} from "../src/character.ts";
import {
  diffBuildHistory,
  readBuildHistory,
  recordBuildHistory,
} from "../src/history.ts";
import { optimizeRunes } from "../src/runes.ts";
import type { GggCharacterPayload, PassiveTreeIndex } from "../src/types.ts";

test("normalizeGggCharacter and analyzeCharacterBuild compute gear totals and warnings", () => {
  const payload: GggCharacterPayload = {
    character: {
      name: "HeroTest",
      class: "Stormweaver",
      level: 32,
      league: "Conquerors of Wraeclast",
      passives: { hashes: [54447, 1755, 4739, 1755] },
      equipment: [
        {
          id: "r1",
          frameType: 2,
          name: "Ember Band",
          baseType: "Ruby Ring",
          inventoryId: "Ring",
          ilvl: 30,
          implicitMods: ["+25% to Fire Resistance"],
          explicitMods: [
            "+40 to maximum Life",
            "+12% to Fire and Cold Resistances",
            "+10% to all Elemental Resistances",
            "+14 to Intelligence",
          ],
        },
        {
          id: "h1",
          frameType: 1,
          baseType: "Twig Circlet",
          inventoryId: "Helm",
          ilvl: 10,
          properties: [{ name: "Energy Shield", values: [["45", 0]] }],
          explicitMods: ["+15 to maximum Energy Shield"],
          socketedItems: [{ baseType: "Firebolt", level: 10, quality: 10 }],
        },
      ],
    },
  };

  const build = normalizeGggCharacter(payload);
  assert.equal(build.className, "Sorceress");
  assert.equal(build.ascendancy, "Stormweaver");
  assert.equal(build.passiveCount, 3);
  assert.equal(build.skillGroups.length, 1);
  assert.equal(build.equipment[1]?.metrics?.es, 45);

  const analysis = analyzeCharacterBuild(build);
  assert.equal(analysis.gearResistances.fire, 47);
  assert.equal(analysis.gearResistances.cold, 22);
  assert.equal(analysis.gearResistances.lightning, 10);
  assert.equal(analysis.gearResistances.chaos, 0);
  assert.equal(analysis.gearTotals.flatLife, 40);
  assert.equal(analysis.gearTotals.flatEnergyShield, 15);
  assert.equal(analysis.gearTotals.intelligence, 14);
  assert.ok(analysis.emptySlots.includes("Boots"));
  assert.ok(analysis.warnings.some((w) => /Boots/.test(w)));
  assert.ok(analysis.warnings.some((w) => /Fire Resistance/.test(w)));
});

test("parseBuildXml interpolates PoB mod ranges and decodeBuildShareCode inflates share codes", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build className="Sorceress" ascendClassName="None" level="8">
    <PlayerStat stat="Life" value="119"/>
    <PlayerStat stat="FireResist" value="9"/>
  </Build>
  <Items activeItemSet="1">
    <Item id="5">
      Rarity: RARE
Brood Band
Lazuli Ring
Item Level: 4
Implicits: 1
{tags:resource,mana}{range:0.5}+(20-30) to maximum Mana
{tags:resource,life}{prefix}{range:0.75}+(10-20) to maximum Life
{tags:fire_resistance}{suffix}{range:0.75}+(6-10)% to Fire Resistance
      <ModRange id="1" range="0.5"/>
    </Item>
    <ItemSet id="1">
      <Slot itemId="5" itemPbURL="" name="Ring 1"/>
      <Slot itemId="0" itemPbURL="" name="Boots"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill slot="Weapon 1">
        <Gem nameSpec="Firebolt" level="3" quality="0" enabled="true" corrupted="false"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec nodes="1755,4739"/>
  </Tree>
</PathOfBuilding2>`;

  const shareCode = zlib
    .deflateSync(Buffer.from(xml, "utf8"))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const decoded = decodeBuildShareCode(shareCode);
  assert.ok(decoded.includes("<PathOfBuilding2>"));

  const build = parseBuildXml(decoded, "TestSorceress");
  assert.equal(build.name, "TestSorceress");
  assert.equal(build.level, 8);
  assert.equal(build.passiveCount, 2);
  assert.equal(build.equipment.length, 1);
  assert.equal(build.reportedStats?.Life, 119);
  assert.equal(build.skillGroups[0]?.gems[0]?.name, "Firebolt");

  const analysis = analyzeCharacterBuild(build);
  assert.equal(analysis.gearTotals.flatMana, 25);
  assert.equal(analysis.gearTotals.flatLife, 18);
  assert.equal(analysis.gearResistances.fire, 9);
  assert.ok(analysis.emptySlots.includes("Boots"));
});

test("parseBuildXml handles non-self-closing Gem/Slot/PlayerStat tags, reordered Item attrs, and skips Base Type Id", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build className="Duelist" ascendClassName="Master at Arms" level="69">
    <PlayerStat stat="Life" value="1983"></PlayerStat>
  </Build>
  <Items activeItemSet="1">
    <Item variant="1" id="7">
      Rarity: RARE
Rune Horn
Commander Greathelm
Base Type Id: Metadata/Items/Armours/Helmets/StrHelm1
Item Level: 52
Armour: 240
Implicits: 0
+26 to maximum Life
    </Item>
    <ItemSet id="1">
      <Slot itemId="7" name="Helmet"></Slot>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem nameSpec="Rolling Slam" level="12" quality="0" enabled="true" corrupted="false">
          <StatSetIndex grantedEffect="RollingSlamPlayer" index="2"/>
          <StatSetCalcsIndex grantedEffect="RollingSlamPlayer" index="2"/>
        </Gem>
        <Gem nameSpec="Lightning Attunement" level="1" quality="0" enabled="true"/>
        <Gem nameSpec="Brutality I" level="1" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true">
        <Gem nameSpec="Herald of Thunder" level="13" quality="0" enabled="true" corrupted="false">
          <StatSetIndex grantedEffect="HeraldOfThunderPlayer" index="2"/>
        </Gem>
        <Gem nameSpec="Electrocute" level="1" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec nodes="1755"/>
  </Tree>
</PathOfBuilding2>`;

  const build = parseBuildXml(xml, "TestDuelist");
  assert.equal(build.reportedStats?.Life, 1983);
  assert.equal(build.equipment.length, 1);
  assert.equal(build.equipment[0]?.slot, "Helmet");
  assert.equal(build.equipment[0]?.baseType, "Commander Greathelm");
  assert.equal(build.equipment[0]?.metrics?.armour, 240);
  assert.equal(build.skillGroups.length, 2);
  assert.equal(build.skillGroups[0]?.gems[0]?.name, "Rolling Slam");
  assert.equal(build.skillGroups[1]?.gems[0]?.name, "Herald of Thunder");
});

test("parseBuildXml extracts weaponSets/extended PlayerStat, normalizeGggCharacter maps inventory, and Keystone analysis adjusts warnings", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build className="Duelist" ascendClassName="Master at Arms" level="70">
    <PlayerStat stat="Life" value="1983"/>
    <PlayerStat stat="TotalDPS" value="9968.9"/>
    <PlayerStat stat="ManaCost" value="98"/>
    <PlayerStat stat="LightningResistOverCap" value="4"/>
    <PlayerStat stat="Dex" value="92"/>
    <PlayerStat stat="ReqDex" value="88"/>
  </Build>
  <Items activeItemSet="1">
    <Item id="1">
      Rarity: RARE
Foe Bane
Anvil Maul
Item Level: 74
Quality: 0
Implicits: 0
+3 to Level of all Melee Skills
    </Item>
    <ItemSet id="1">
      <Slot itemId="1" name="Weapon 1 Swap"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true" set1="false" set2="true" set3="false">
        <Gem nameSpec="Rolling Slam" level="12" quality="0" enabled="true" corrupted="false"/>
        <Gem nameSpec="Lightning Attunement" level="1" quality="0" enabled="true" corrupted="false"/>
        <Gem nameSpec="Brutality I" level="1" quality="0" enabled="true" corrupted="false"/>
      </Skill>
      <Skill enabled="true" set1="true" set2="true" set3="true">
        <Gem nameSpec="Herald of Thunder" level="13" quality="0" enabled="true" corrupted="false"/>
        <Gem nameSpec="Elemental Focus" level="1" quality="0" enabled="true" corrupted="false"/>
        <Gem nameSpec="Electrocute" level="1" quality="0" enabled="true" corrupted="false"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec nodes="100,200"/>
  </Tree>
</PathOfBuilding2>`;

  const passiveIndex: PassiveTreeIndex = {
    nodes: {
      "100": { name: "Chaos Inoculation", kind: "keystone", stats: ["Maximum Life becomes 1 / Immune to Chaos Damage"] },
      "200": { name: "Iron Reflexes", kind: "keystone", stats: ["Converts all Evasion Rating to Armour"] },
    },
  };

  const parsed = parseBuildXml(xml, "Jaxter");
  assert.equal(parsed.reportedStats?.TotalDPS, 9968.9);
  assert.deepEqual(parsed.skillGroups[0]?.weaponSets, [2]);
  assert.deepEqual(parsed.skillGroups[1]?.weaponSets, [1, 2, 3]);

  const analysis = analyzeCharacterBuild(parsed, passiveIndex);
  assert.ok(analysis.warnings.some((w) => /0% Quality/.test(w)));
  assert.ok(analysis.warnings.some((w) => /Tight Dex margin: 92\/88/.test(w)));
  assert.ok(analysis.warnings.some((w) => /Brutality cuts elemental damage/.test(w)));
  assert.ok(analysis.warnings.some((w) => /Elemental Focus prevents inflicting Elemental Ailments/.test(w)));
  // Chaos Inoculation suppresses low Chaos Resistance warning.
  assert.ok(!analysis.warnings.some((w) => /Chaos Resistance/.test(w)));
  assert.ok(analysis.notes.some((n) => /Chaos Inoculation/.test(n)));
  assert.ok(analysis.notes.some((n) => /Iron Reflexes/.test(n)));

  const metrics = parseItemMetricsFromLines([
    "Physical Damage: 100-200 (augmented)",
    "Elemental Damage: 20-40 (augmented), 10-30",
    "Attacks per Second: 1.50",
    "Critical Hit Chance: 8.5%",
  ]);
  assert.equal(metrics?.pdps, 225);
  assert.equal(metrics?.edps, 75);
  assert.equal(metrics?.dps, 300);
  assert.equal(metrics?.aps, 1.5);
  assert.equal(metrics?.crit, 8.5);

  const ggg = normalizeGggCharacter({
    character: {
      name: "InvTest",
      class: "Duelist",
      level: 70,
      equipment: [],
      inventory: [
        {
          id: "inv1",
          frameType: 2,
          name: "Wrath Crest",
          baseType: "Corsair Cap",
          ilvl: 50,
          explicitMods: ["+33% to Cold Resistance"],
        },
      ],
    },
  });
  assert.equal(ggg.inventory?.length, 1);
  assert.equal(ggg.inventory?.[0]?.name, "Wrath Crest");
  assert.equal(ggg.inventory?.[0]?.slot, "Inventory");
});

test("recordBuildHistory deduplicates identical snapshots and diffBuildHistory reports upgrade deltas", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-history-test-"));
  try {
    const cfg = { historyDir: tmpDir, activeBuildPath: path.join(tmpDir, "active-build.json") };
    const baseBuild = parseBuildXml(
      `<PathOfBuilding2><Build className="Duelist" level="69"><PlayerStat stat="Life" value="1800"/><PlayerStat stat="TotalDPS" value="6500"/></Build><Items activeItemSet="1"><Item id="1">Rarity: RARE\nOld Mace\nStone Maul\nItem Level: 55\nImplicits: 0\n+10% to Fire Resistance</Item><ItemSet id="1"><Slot itemId="1" name="Weapon 1"/></ItemSet></Items><Tree activeSpec="1"><Spec nodes="1,2"/></Tree></PathOfBuilding2>`,
      "Jaxter",
    );
    const baseAnalysis = analyzeCharacterBuild(baseBuild);

    const first = recordBuildHistory(cfg, baseBuild, baseAnalysis, "clipboard", "2026-12-23T01:00:00Z");
    assert.deepEqual(first, { recorded: true, entryCount: 1 });
    const dup = recordBuildHistory(cfg, baseBuild, baseAnalysis, "clipboard", "2026-12-23T01:05:00Z");
    assert.deepEqual(dup, { recorded: false, entryCount: 1 });

    const upgraded = parseBuildXml(
      `<PathOfBuilding2><Build className="Duelist" level="71"><PlayerStat stat="Life" value="2075"/><PlayerStat stat="TotalDPS" value="10533"/></Build><Items activeItemSet="1"><Item id="1">Rarity: RARE\nFoe Bane\nAnvil Maul\nItem Level: 74\nImplicits: 0\n+30% to Fire Resistance</Item><ItemSet id="1"><Slot itemId="1" name="Weapon 1"/></ItemSet></Items><Tree activeSpec="1"><Spec nodes="1,2,3,4"/></Tree></PathOfBuilding2>`,
      "Jaxter",
    );
    const upgradedAnalysis = analyzeCharacterBuild(upgraded);
    const second = recordBuildHistory(cfg, upgraded, upgradedAnalysis, "clipboard", "2026-12-23T02:00:00Z");
    assert.deepEqual(second, { recorded: true, entryCount: 2 });

    const report = readBuildHistory(cfg, { charName: "Jaxter" });
    assert.equal(report.ok, true);
    if (report.ok && report.latestDiff) {
      assert.equal(report.latestDiff.levelDelta, 2);
      assert.equal(report.latestDiff.passiveDelta, 2);
      assert.equal(report.latestDiff.gearResDeltas.fire, 20);
      assert.equal(report.latestDiff.statDeltas.Life, 275);
      assert.equal(report.latestDiff.statDeltas.TotalDPS, 4033);
      assert.equal(report.latestDiff.changedSlots.length, 1);
      assert.equal(report.latestDiff.changedSlots[0]?.slot, "Weapon 1");

      const direct = diffBuildHistory(report.entries[0]!, report.entries[1]!);
      assert.equal(direct.levelDelta, 2);
    } else {
      assert.fail("Expected history report with latestDiff");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("optimizeRunes recommends tier upgrades for uncapped elements, swaps from overcapped sockets, and upgrades weapon Lesser Iron Runes", () => {
  const build = parseBuildXml(
    `<PathOfBuilding2>
      <Build className="Duelist" level="71">
        <PlayerStat stat="FireResist" value="73"/>
        <PlayerStat stat="ColdResist" value="55"/>
        <PlayerStat stat="LightningResist" value="75"/>
        <PlayerStat stat="LightningResistOverCap" value="18"/>
        <PlayerStat stat="ChaosResist" value="0"/>
      </Build>
      <Items activeItemSet="1">
        <Item id="1">Rarity: RARE\nFoe Bane\nAnvil Maul\nItem Level: 74\nImplicits: 0\nRune: Lesser Iron Rune</Item>
        <Item id="2">Rarity: RARE\nFire Helm\nGoliath Greathelm\nItem Level: 70\nImplicits: 0\nRune: Lesser Desert Rune</Item>
        <Item id="3">Rarity: RARE\nLight Boots\nReefsteel Greaves\nItem Level: 70\nImplicits: 0\nRune: Storm Rune</Item>
        <ItemSet id="1">
          <Slot itemId="1" name="Weapon 1"/>
          <Slot itemId="2" name="Helmet"/>
          <Slot itemId="3" name="Boots"/>
        </ItemSet>
      </Items>
      <Tree activeSpec="1"><Spec nodes="1"/></Tree>
    </PathOfBuilding2>`,
    "RuneHero",
  );
  const analysis = analyzeCharacterBuild(build);
  const report = optimizeRunes(build, analysis);
  assert.equal(report.ok, true);
  if (report.ok) {
    assert.ok(report.recommendations.some((r) => r.slot === "Helmet" && r.suggestedRune === "Greater Desert Rune"));
    assert.ok(report.recommendations.some((r) => r.slot === "Boots" && r.suggestedRune === "Greater Glacial Rune"));
    assert.ok(report.recommendations.some((r) => r.slot === "Weapon 1" && r.suggestedRune === "Greater Iron Rune"));
    assert.equal(report.projectedResistances.fire, 75);
    assert.equal(report.projectedResistances.cold, 73);
    assert.equal(report.projectedResistances.lightning, 75);
  }
});
