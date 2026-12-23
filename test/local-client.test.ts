import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, parseEnvFile } from "../src/config.ts";
import {
  parseClientLogText,
  parseClipboardItemText,
  readLocalGameConfig,
} from "../src/local-client.ts";
import {
  listBuildProviderCandidates,
  sanitizeFileSegment,
  selectBuildProvider,
} from "../src/sync.ts";
import type { LocalBuildRef } from "../src/types.ts";

test("parseClientLogText tracks character switch, level-ups, deaths, zones, and whispers", () => {
  const sample = [
    "2026/12/22 21:39:16 198869984 4f3e486a [INFO Client 22276] Connected to ams.login.pathofexile2.com in 15ms.",
    '2026/12/22 21:48:43 199437296 2caa05ff [DEBUG Client 22276] Generating level 65 area "MapUniqueInitialTower" with seed 743996184',
    "2026/12/22 21:48:44 199437300 775ae813 [INFO Client 22276] [SCENE] Set Source [Precursor Tower]",
    "2026/12/22 21:51:14 199588015 3ef23181 [INFO Client 22276] : HeroOne (Master at Arms) is now level 69",
    '2026/12/22 22:50:31 203144906 2caa05ff [DEBUG Client 22276] Generating level 5 area "G1_5" with seed 3246394128',
    "2026/12/22 22:50:31 203145203 775ae813 [INFO Client 22276] [SCENE] Set Source [(null)]",
    "2026/12/22 22:50:31 203145204 775ae813 [INFO Client 22276] [SCENE] Set Source [The Red Vale]",
    "2026/12/22 22:50:32 203145210 775ae813 [INFO Client 22276] [SCENE] Set Source [(unknown)]",
    "2026/12/22 22:50:33 203145211 775ae813 [INFO Client 22276] [SCENE] Set Source [Act 1]",
    "2026/12/22 23:00:49 203762734 3ef23181 [INFO Client 22276] : HeroTwo (Sorceress) is now level 6",
    "2026/12/22 23:12:17 204451109 3ef23181 [INFO Client 22276] : HeroTwo has been slain.",
    "2026/12/22 23:12:30 204460000 3ef23181 [INFO Client 22276] @From TraderBob: Hi, I would like to buy your Dusk Vigil",
  ].join("\r\n");

  const parsed = parseClientLogText(sample);
  assert.equal(parsed.gateway, "ams.login.pathofexile2.com");
  assert.equal(parsed.gatewayPingMs, 15);
  assert.equal(parsed.activeCharacter?.name, "HeroTwo");
  assert.equal(parsed.activeCharacter?.className, "Sorceress");
  assert.equal(parsed.activeCharacter?.level, 6);
  assert.equal(parsed.activeCharacter?.deaths, 1);
  assert.equal(parsed.currentZone?.name, "The Red Vale");
  assert.equal(parsed.currentZone?.areaLevel, 5);
  assert.equal(parsed.currentZone?.areaCode, "G1_5");
  assert.equal(parsed.recentZones.length, 2);
  assert.equal(parsed.sessionCharacters.length, 2);
  assert.equal(parsed.totalDeaths, 1);
  assert.equal(parsed.whispers.length, 1);
  assert.equal(parsed.whispers[0]?.direction, "from");
});

test("parseClipboardItemText parses PoE 2 rare item dump", () => {
  const dump = [
    "Item Class: Helmets",
    "Rarity: Rare",
    "Doom Crown",
    "Twig Circlet",
    "--------",
    "Quality: +20% (augmented)",
    "Energy Shield: 54 (augmented)",
    "--------",
    "Requirements:",
    "Level: 12",
    "Int: 24",
    "--------",
    "Sockets: S",
    "--------",
    "Item Level: 14",
    "--------",
    "+12 to maximum Energy Shield (implicit)",
    "--------",
    "+35 to maximum Life",
    "+18% to Fire Resistance",
    "Corrupted",
  ].join("\n");

  const parsed = parseClipboardItemText(dump);
  if (!parsed.isPoeItem) {
    assert.fail("Expected clipboard text to be parsed as a PoE item");
  }
  assert.equal(parsed.itemClass, "Helmets");
  assert.equal(parsed.rarity, "Rare");
  assert.equal(parsed.name, "Doom Crown");
  assert.equal(parsed.baseType, "Twig Circlet");
  assert.equal(parsed.quality, 20);
  assert.equal(parsed.itemLevel, 14);
  assert.equal(parsed.sockets, "S");
  assert.equal(parsed.requirements.int, "24");
  assert.equal(parsed.corrupted, true);
  assert.deepEqual(parsed.implicits, ["+12 to maximum Energy Shield (implicit)"]);
  assert.ok(parsed.explicits.includes("+35 to maximum Life"));
  assert.ok(parsed.explicits.includes("+18% to Fire Resistance"));
  assert.ok(!parsed.explicits.includes("Corrupted"));
});

test("parseClipboardItemText extracts weapon DPS and shield defence metrics", () => {
  const maceDump = [
    "Item Class: Two Hand Maces",
    "Rarity: Rare",
    "Skull Breaker",
    "Anvil Maul",
    "--------",
    "Quality: +20% (augmented)",
    "Physical Damage: 120-240 (augmented)",
    "Elemental Damage: 20-40 (augmented)",
    "Critical Hit Chance: 6.50%",
    "Attacks per Second: 1.25",
    "--------",
    "Item Level: 70",
    "--------",
    "+3 to Level of all Melee Skills",
  ].join("\n");
  const mace = parseClipboardItemText(maceDump);
  assert.equal(mace.isPoeItem, true);
  if (mace.isPoeItem) {
    assert.equal(mace.metrics?.pdps, 225);
    assert.equal(mace.metrics?.edps, 37.5);
    assert.equal(mace.metrics?.dps, 262.5);
    assert.equal(mace.metrics?.aps, 1.25);
    assert.equal(mace.metrics?.crit, 6.5);
  }

  const shieldDump = [
    "Item Class: Shields",
    "Rarity: Rare",
    "Sorrow Fend",
    "Blacksteel Tower Shield",
    "--------",
    "Block chance: 26%",
    "Armour: 449 (augmented)",
    "--------",
    "+147 to maximum Life",
  ].join("\n");
  const shield = parseClipboardItemText(shieldDump);
  assert.equal(shield.isPoeItem, true);
  if (shield.isPoeItem) {
    assert.equal(shield.metrics?.armour, 449);
    assert.equal(shield.metrics?.block, 26);
  }
});

test("parseEnvFile handles export, quotes, comments, and invalid keys", () => {
  const parsed = parseEnvFile(
    [
      "# comment",
      'export POE2_LEAGUE="Conquerors of Wraeclast"',
      "WIN_USER='example'",
      "BAD-KEY=ignored",
      "EMPTY=",
    ].join("\n"),
  );
  assert.equal(parsed.POE2_LEAGUE, "Conquerors of Wraeclast");
  assert.equal(parsed.WIN_USER, "example");
  assert.equal("BAD-KEY" in parsed, false);
  assert.equal(parsed.EMPTY, "");
});

test("loadConfig returns null myGamesDir when WIN_USER is unset and readLocalGameConfig avoids cwd", () => {
  const cfg = loadConfig("/tmp/nonexistent-poe2-companion-test");
  assert.equal(cfg.myGamesDir, null);
  const gameCfg = readLocalGameConfig(cfg);
  assert.equal(gameCfg.ok, false);
  assert.equal(gameCfg.configPath, null);
});

test("loadConfig resolves native Windows default paths when platform is win32", () => {
  const cfg = loadConfig("/tmp/nonexistent-poe2-companion-win", {
    platform: "win32",
    homeDir: "C:\\Users\\Exile",
  });
  assert.equal(cfg.gameDir, "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2");
  assert.equal(
    cfg.clientLog,
    "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\Client.txt",
  );
  assert.equal(
    cfg.latestClientLog,
    "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2\\logs\\LatestClient.txt",
  );
  assert.equal(cfg.myGamesDir, "C:\\Users\\Exile\\Documents\\My Games\\Path of Exile 2");
  assert.equal(
    cfg.localBuildsDir,
    "C:\\Users\\Exile\\Documents\\Path of Building (PoE2)\\Builds",
  );
});

test("sanitizeFileSegment prevents path traversal", () => {
  assert.equal(sanitizeFileSegment("../../etc/passwd"), "etc_passwd");
  assert.ok(!sanitizeFileSegment("../Hero").includes("/"));
  assert.ok(!sanitizeFileSegment("../Hero").includes("\\"));
  assert.equal(sanitizeFileSegment("   "), "character");
});

test("parseClipboardItemText rejects plain non-item text", () => {
  assert.equal(parseClipboardItemText("hello world").isPoeItem, false);
  assert.equal(parseClipboardItemText("").isPoeItem, false);
});

test("selectBuildProvider prioritizes ggg-oauth > local-xml and matches character name", () => {
  const builds: LocalBuildRef[] = [
    { name: "HeroOne", path: "/builds/HeroOne.xml", kind: "pob2_xml", mtimeMs: 200 },
    { name: "HeroTwo", path: "/builds/HeroTwo.xml", kind: "pob2_xml", mtimeMs: 100 },
  ];

  const localPick = selectBuildProvider(
    { league: "Conquerors of Wraeclast" },
    { charName: "HeroTwo", source: "auto", localBuilds: builds, oauthStatus: { tokenValid: false } },
  );
  if (localPick.provider === null) {
    assert.fail("Expected local-xml provider");
  }
  assert.equal(localPick.provider, "local-xml");
  assert.equal(localPick.ref, "/builds/HeroTwo.xml");
  assert.equal(localPick.matchedCharacter, true);

  const oauthPick = selectBuildProvider(
    { league: "Conquerors of Wraeclast" },
    { charName: "HeroTwo", source: "auto", localBuilds: builds, oauthStatus: { tokenValid: true } },
  );
  if (oauthPick.provider === null) {
    assert.fail("Expected ggg-oauth provider");
  }
  assert.equal(oauthPick.provider, "ggg-oauth");
  assert.equal(oauthPick.ref, "/character/poe2/HeroTwo");
});

test("listBuildProviderCandidates supports clipboard and refreshable oauth fallback order", () => {
  const builds: LocalBuildRef[] = [
    { name: "HeroTwo", path: "/builds/HeroTwo.xml", kind: "pob2_xml", mtimeMs: 100 },
  ];

  const clip = listBuildProviderCandidates(
    { league: "Conquerors of Wraeclast" },
    { charName: "HeroTwo", source: "clipboard", localBuilds: builds, oauthStatus: { tokenValid: false } },
  );
  assert.equal(clip.length, 1);
  assert.equal(clip[0]?.provider, "clipboard");

  const refreshable = listBuildProviderCandidates(
    { league: "Conquerors of Wraeclast" },
    {
      charName: "HeroTwo",
      source: "auto",
      localBuilds: builds,
      oauthStatus: { tokenValid: false, canRefresh: true },
    },
  );
  assert.deepEqual(
    refreshable.map((c) => c.provider),
    ["ggg-oauth", "local-xml"],
  );
});
