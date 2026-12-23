import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  extractWikiInfoboxSummary,
  lookupCurrencyPrice,
} from "../src/apis.ts";
import { loadConfig } from "../src/config.ts";
import { estimateCraftVsBuy } from "../src/crafting.ts";
import {
  buildOAuthUserAgent,
  draftOAuthRequestEmail,
} from "../src/ggg-oauth.ts";
import {
  assertNotRateLimited,
  clearRateLimitState,
  fetchJsonCached,
  listCacheEntries,
  parseRateLimitHeaders,
  recordRateLimit,
} from "../src/http-cache.ts";
import {
  buildCompactPassiveIndex,
  resolvePassiveNodes,
} from "../src/passives.ts";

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

test("buildOAuthUserAgent and draftOAuthRequestEmail reflect standalone v0.5 tool", () => {
  const ua = buildOAuthUserAgent({ oauthClientId: "poe2-test-client" });
  assert.match(ua, /^OAuth poe2-test-client\/0\.5 \(contact: https:\/\/github\.com\/8Qbit\/poe2-companion\)$/);

  const draft = draftOAuthRequestEmail({ contactEmail: "dev@example.com" });
  assert.equal(draft.to, "oauth@grindinggear.com");
  assert.match(draft.body, /account:profile, account:characters/);
  assert.match(draft.body, /Standalone/);
  assert.match(draft.body, /Trade2/);
  assert.ok(!/headless Path of Building/i.test(draft.body));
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

test("lookupCurrencyPrice converts cached poe.ninja prices and extractWikiInfoboxSummary formats MediaWiki infoboxes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-curr-test-"));
  try {
    const economyFixture = {
      fetchedAt: Date.now(),
      data: {
        core: {
          primary: "divine",
          rates: { exalted: 300, chaos: 25 },
          items: [
            { id: "greater-jewellers-orb", name: "Greater Jeweller's Orb" },
            { id: "divine", name: "Divine Orb" },
          ],
        },
        lines: [
          { id: "greater-jewellers-orb", primaryValue: 0.005, volumePrimaryValue: 120, sparkline: { totalChange: -4.2 } },
          { id: "exalted", primaryValue: 1 / 300, volumePrimaryValue: 5000 },
          { id: "chaos", primaryValue: 1 / 25, volumePrimaryValue: 2000 },
        ],
      },
    };
    fs.writeFileSync(
      path.join(tmpDir, "economy_Conquerors_of_Wraeclast.json"),
      JSON.stringify(economyFixture),
      "utf8",
    );
    const res = await lookupCurrencyPrice(
      { cacheDir: tmpDir, league: "Conquerors of Wraeclast" },
      "greater jeweller",
      { cacheOnly: true },
    );
    assert.equal(res.ok, true);
    assert.equal(res.source, "cache");
    assert.equal(res.matches[0]?.id, "greater-jewellers-orb");
    assert.equal(res.matches[0]?.exaltedValue, 1.5);
    assert.equal(res.matches[0]?.chaosValue, 0.125);
    assert.equal(res.matches[0]?.divineValue, 0.005);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const wikitext = `{{Item
|class_id = Active Skill Gem
|gem_tags = Attack, Trigger, Melee, AoE
|help_text = Skills can be managed in the [[Skills Panel|Skills Panel]].
|stat_text = Triggered on Slam.<br>Deals {{c|lightning|Lightning}} damage.
}}`;
  const summary = extractWikiInfoboxSummary(wikitext);
  assert.ok(summary !== null);
  assert.match(summary, /Active Skill Gem \(Attack, Trigger, Melee, AoE\)/);
  assert.match(summary, /Triggered on Slam/);
  assert.ok(!summary.includes("[["));
});

test("buildCompactPassiveIndex compacts Keystones/Notables and resolvePassiveNodes classifies them", () => {
  const index = buildCompactPassiveIndex({
    tree: "0.2",
    classes: [{ ascendancies: [{ id: "Titan", name: "Titan" }] }],
    nodes: {
      "1": { name: "Small Str", stats: ["+5 to Strength"] },
      "10": {
        name: "Iron Reflexes",
        isKeystone: true,
        stats: ["Converts all [Evasion] Rating to [Armour]"],
      },
      "20": {
        name: "Heavy Weaponry",
        isNotable: true,
        stats: ["25% increased Melee Damage"],
      },
      "30": {
        name: "Earthbreaker",
        isNotable: true,
        ascendancyId: "Titan",
        stats: ["20% chance for Slam Skills to cause Aftershocks"],
      },
    },
  });

  assert.equal(index.treeVersion, "0.2");
  assert.equal(index.nodes["1"], undefined);
  assert.equal(index.nodes["10"]?.kind, "keystone");
  assert.equal(index.nodes["10"]?.stats[0], "Converts all Evasion Rating to Armour");
  assert.equal(index.nodes["30"]?.kind, "ascendancy");
  assert.equal(index.nodes["30"]?.ascendancy, "Titan");

  const resolved = resolvePassiveNodes([1, 10, 20, 30, 999], index);
  assert.equal(resolved.totalNodes, 5);
  assert.equal(resolved.matchedCount, 3);
  assert.deepEqual(resolved.keystones.map((k) => k.name), ["Iron Reflexes"]);
  assert.deepEqual(resolved.ascendancyNotables.map((n) => n.name), ["Earthbreaker"]);
  assert.deepEqual(resolved.notables.map((n) => n.name), ["Heavy Weaponry"]);
});

test("estimateCraftVsBuy prices quality/socket/slam upgrades from cache and skips corrupted items", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-craft-test-"));
  try {
    const cfg = loadConfig(tmpRoot);
    fs.mkdirSync(cfg.cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfg.cacheDir, "economy_Conquerors_of_Wraeclast.json"),
      JSON.stringify({
        fetchedAt: Date.now(),
        data: {
          core: { primary: "divine", rates: { exalted: 200, chaos: 20 } },
          items: [
            { id: "whetstone", name: "Blacksmith's Whetstone" },
            { id: "artificer", name: "Artificer's Orb" },
            { id: "exalted", name: "Exalted Orb" },
          ],
          lines: [
            { id: "whetstone", primaryValue: 0.0005, volumePrimaryValue: 100 },
            { id: "artificer", primaryValue: 0.005, volumePrimaryValue: 100 },
            { id: "exalted", primaryValue: 0.005, volumePrimaryValue: 5000 },
          ],
        },
      }),
      "utf8",
    );

    const rareWeapon = [
      "Item Class: Two Hand Maces",
      "Rarity: Rare",
      "Doom Maul",
      "Anvil Maul",
      "--------",
      "Quality: +10% (augmented)",
      "--------",
      "Item Level: 72",
      "--------",
      "90% increased Physical Damage",
      "+2 to Level of all Melee Skills",
    ].join("\n");
    const est = await estimateCraftVsBuy(cfg, {
      rawText: rareWeapon,
      compareTrade: false,
      cacheOnly: true,
    });
    assert.equal(est.ok, true);
    if (est.ok) {
      assert.equal(est.recommendation, "craft");
      assert.equal(est.economySource, "cache");
      // 10 whetstones (1 Ex) + 1 artificer (1 Ex) + 2 exalted slams (2 Ex) = 4 Ex
      assert.equal(est.totalEstimatedExalted, 4);
    }

    const corrupted = `${rareWeapon}\nCorrupted`;
    const skip = await estimateCraftVsBuy(cfg, {
      rawText: corrupted,
      compareTrade: false,
      cacheOnly: true,
    });
    assert.equal(skip.ok, true);
    if (skip.ok) {
      assert.equal(skip.recommendation, "skip");
      assert.equal(skip.corrupted, true);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
