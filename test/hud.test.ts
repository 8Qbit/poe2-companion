import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { analyzeCharacterBuild } from "../src/character.ts";
import { loadConfig } from "../src/config.ts";
import { recordHudFeed } from "../src/http-cache.ts";
import { startHudServer } from "../src/hud.ts";
import type { CharacterBuildModel, HudStatePayload } from "../src/types.ts";

test("HUD server serves HTML, /api/state JSON, and initial SSE state event with 0 external calls", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-hud-test-"));
  const cfg = loadConfig(tmpDir);
  fs.mkdirSync(cfg.runtimeDir, { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, "LatestClient.txt"),
    [
      '2026/12/23 15:00:00 1 1111 [DEBUG Client 1] Generating level 66 area "MapForest" with seed 123',
      "2026/12/23 15:00:00 2 1111 [INFO Client 1] [SCENE] Set Source [Forest Map]",
      "2026/12/23 15:01:00 3 1111 [INFO Client 1] : HudHero (Master at Arms) is now level 71",
    ].join("\n"),
    "utf8",
  );

  const build: CharacterBuildModel = {
    source: "clipboard",
    name: "HudHero",
    className: "Duelist",
    ascendancy: "Master at Arms",
    level: 71,
    league: "Conquerors of Wraeclast",
    fetchedAt: new Date().toISOString(),
    equipment: [
      {
        slot: "Helmet",
        name: "Test Helm",
        baseType: "Goliath Greathelm",
        rarity: "RARE",
        ilvl: 70,
        quality: 0,
        levelReq: 58,
        enchantMods: [],
        runeMods: [],
        implicitMods: [],
        explicitMods: ["Rune: Lesser Desert Rune", "+120 to maximum Life"],
        craftedMods: [],
        fracturedMods: [],
        corrupted: false,
      },
    ],
    skillGroups: [],
    passiveNodeIds: [],
    passiveCount: 0,
    reportedStats: {
      Life: 2075,
      Mana: 800,
      FireResist: 73,
      ColdResist: 63,
      LightningResist: 75,
      LightningResistOverCap: 4,
      ChaosResist: 0,
      TotalDPS: 10533,
    },
  };
  fs.writeFileSync(
    cfg.activeBuildPath,
    JSON.stringify({ build, analysis: analyzeCharacterBuild(build), sourceRef: "test", syncedAt: new Date().toISOString() }),
    "utf8",
  );
  recordHudFeed(cfg, {
    kind: "upgrades",
    title: "Upgrades: Boots",
    subtitle: "HudHero • 810 matches",
    items: [
      {
        label: "Rage Dash",
        price: "1 exalted",
        badge: "score 142.4",
        teleportUrl: "https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast/test",
        tooltip: {
          name: "Rage Dash",
          baseType: "Iron Greaves",
          rarity: "RARE",
          ilvl: 65,
          explicits: ["+25% to Cold Resistance"],
          price: "1 exalted",
          seller: "Seller#1",
        },
      },
    ],
  });

  const running = await startHudServer(
    { ...cfg, latestClientLog: path.join(tmpDir, "LatestClient.txt"), clientLog: path.join(tmpDir, "LatestClient.txt") },
    { host: "127.0.0.1", port: 0, pollMs: 1000 },
  );
  try {
    const htmlRes = await fetch(`${running.url}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get("content-type") ?? "", /text\/html/);
    const html = await htmlRes.text();
    assert.match(html, /PoE 2 Companion HUD/);
    assert.match(html, /EventSource\("\/events"\)/);
    assert.match(html, /id="itemTooltip"/);
    assert.match(html, /Teleport/);

    const stateRes = await fetch(`${running.url}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = (await stateRes.json()) as HudStatePayload;
    assert.equal(state.activeCharacter?.name, "HudHero");
    assert.equal(state.resistances?.fire, 73);
    assert.equal(state.resistances?.overcaps.lightning, 4);
    assert.equal(state.feed.length, 1);
    assert.equal(state.feed[0]?.title, "Upgrades: Boots");
    assert.equal(
      state.feed[0]?.items?.[0]?.teleportUrl,
      "https://www.pathofexile.com/trade2/search/poe2/Conquerors%20of%20Wraeclast/test",
    );
    assert.equal(state.feed[0]?.items?.[0]?.tooltip?.name, "Rage Dash");
    assert.deepEqual(state.feed[0]?.items?.[0]?.tooltip?.explicits, ["+25% to Cold Resistance"]);
    assert.equal(state.runes?.ok, true);
    assert.equal(state.session.ok, true);

    const sseLine = await new Promise<string>((resolve, reject) => {
      const req = http.get(`${running.url}/events`, (res) => {
        assert.match(String(res.headers["content-type"] ?? ""), /text\/event-stream/);
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          if (buf.includes("event: state") && buf.includes("\n\n")) {
            res.destroy();
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on("error", reject);
      setTimeout(() => {
        req.destroy();
        reject(new Error("Timed out waiting for initial SSE event"));
      }, 3000);
    });
    assert.match(sseLine, /"HudHero"/);
  } finally {
    await running.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
