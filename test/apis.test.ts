import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import test from "node:test";
import {
  assertNotRateLimited,
  buildOAuthUserAgent,
  clearRateLimitState,
  draftOAuthRequestEmail,
  fetchJsonCached,
  listCacheEntries,
  parseRateLimitHeaders,
  recordRateLimit,
} from "../src/apis.ts";
import {
  analyzeCharacterBuild,
  decodeBuildShareCode,
  normalizeGggCharacter,
  parseBuildXml,
} from "../src/character.ts";
import {
  buildTradeSearchPayload,
  matchTradeStats,
  normalizeTradeMods,
  resolveCategory,
} from "../src/trade.ts";
import type { GggCharacterPayload, TradeStatEntry } from "../src/types.ts";

test("parseRateLimitHeaders and proactive recordRateLimit enforce GGG policy/state limits", () => {
  clearRateLimitState();
  const headers = new Headers({
    "X-Rate-Limit-Account": "5:10:60,15:60:120",
    "X-Rate-Limit-Account-State": "1:10:0,2:60:0",
    "X-Rate-Limit-Ip": "5:10:60",
    "X-Rate-Limit-Ip-State": "5:10:0",
    "Retry-After": "42",
  });
  const parsed = parseRateLimitHeaders(headers);
  assert.equal(parsed.accountPolicy, "5:10:60,15:60:120");
  assert.equal(parsed.ipState, "5:10:0");
  assert.equal(parsed.retryAfterSec, 42);

  recordRateLimit("test.bucket", 200, headers);
  assert.throws(() => assertNotRateLimited("test.bucket"), /Rate-limited/);
  clearRateLimitState();
});

test("buildOAuthUserAgent and draftOAuthRequestEmail reflect standalone v0.3 tool", () => {
  const ua = buildOAuthUserAgent({ oauthClientId: "poe2-test-client" });
  assert.match(ua, /^OAuth poe2-test-client\/0\.3 \(contact: https:\/\/github\.com\/8Qbit\/poe2-companion\)$/);

  const draft = draftOAuthRequestEmail({ contactEmail: "dev@example.com" });
  assert.equal(draft.to, "oauth@grindinggear.com");
  assert.match(draft.body, /account:profile, account:characters/);
  assert.match(draft.body, /Standalone/);
  assert.match(draft.body, /Trade2/);
  assert.ok(!/headless Path of Building/i.test(draft.body));
});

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

test("fetchJsonCached cacheOnly returns cache_miss, cache, or stale_cache without network calls and listCacheEntries inspects disk cache", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-cache-test-"));
  try {
    const cfg = { cacheDir: tmpDir };
    const miss = await fetchJsonCached<{ ok: boolean }>(
      cfg,
      "missing_key",
      "https://invalid.example.test/never-called",
      60_000,
      { cacheOnly: true },
    );
    assert.equal(miss.ok, false);
    assert.equal(miss.source, "cache_miss");

    // Write fresh cache entry.
    fs.writeFileSync(
      path.join(tmpDir, "fresh_key.json"),
      JSON.stringify({ fetchedAt: Date.now(), data: { value: 1 } }),
      "utf8",
    );
    const hit = await fetchJsonCached<{ value: number }>(
      cfg,
      "fresh_key",
      "https://invalid.example.test/never-called",
      60_000,
      { cacheOnly: true },
    );
    assert.equal(hit.ok, true);
    assert.equal(hit.source, "cache");
    assert.equal(hit.data.value, 1);

    // Write stale cache entry.
    fs.writeFileSync(
      path.join(tmpDir, "stale_key.json"),
      JSON.stringify({ fetchedAt: Date.now() - 120_000, data: { value: 2 } }),
      "utf8",
    );
    const stale = await fetchJsonCached<{ value: number }>(
      cfg,
      "stale_key",
      "https://invalid.example.test/never-called",
      60_000,
      { cacheOnly: true },
    );
    assert.equal(stale.ok, true);
    assert.equal(stale.source, "stale_cache");
    assert.equal(stale.data.value, 2);

    const listed = listCacheEntries(cfg);
    assert.equal(listed.length, 2);
    assert.equal(listed[0]?.key, "fresh_key");
    assert.equal(listed[1]?.key, "stale_key");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
