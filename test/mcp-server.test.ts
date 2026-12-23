import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

interface RpcResponse {
  id: number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function runMcpSession(
  requests: Array<Record<string, unknown>>,
  envOverrides: Record<string, string>,
): Promise<RpcResponse[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve("src/mcp-server.ts")], {
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`MCP server exited with code ${code}: ${stderr}`));
        return;
      }
      const lines = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as RpcResponse);
      resolve(lines);
    });
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

test("MCP server exposes poe2:// cache-first resources with 0 network calls", async () => {
  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "poe2-mcp-test-"));
  try {
    const responses = await runMcpSession(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "resources/list", params: {} },
        { jsonrpc: "2.0", id: 8, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 9, method: "prompts/list", params: {} },
        {
          jsonrpc: "2.0",
          id: 10,
          method: "prompts/get",
          params: { name: "fix-resistances", arguments: { budget: "10", currency: "exalted" } },
        },
        {
          jsonrpc: "2.0",
          id: 11,
          method: "resources/read",
          params: { uri: "poe2://session-stats" },
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "resources/read",
          params: { uri: "poe2://live-state" },
        },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "resources/read",
          params: { uri: "poe2://active-build" },
        },
        {
          jsonrpc: "2.0",
          id: 5,
          method: "resources/read",
          params: { uri: "poe2://active-build.json" },
        },
        {
          jsonrpc: "2.0",
          id: 6,
          method: "resources/read",
          params: { uri: "poe2://status" },
        },
        {
          jsonrpc: "2.0",
          id: 7,
          method: "resources/read",
          params: { uri: "poe2://does-not-exist" },
        },
        {
          jsonrpc: "2.0",
          id: 12,
          method: "tools/call",
          params: {
            name: "lookup_currency_price",
            arguments: { query: "greater jeweller", cacheOnly: true, format: "json" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 13,
          method: "resources/read",
          params: { uri: "poe2://build-history" },
        },
        {
          jsonrpc: "2.0",
          id: 14,
          method: "tools/call",
          params: {
            name: "list_characters",
            arguments: { includeGggOAuth: false, format: "json" },
          },
        },
        {
          jsonrpc: "2.0",
          id: 15,
          method: "tools/call",
          params: {
            name: "optimize_runes",
            arguments: { format: "json" },
          },
        },
      ],
      {
        POE2_RUNTIME_DIR: tmpRuntime,
        POE2_BUILDS_DIR: path.join(tmpRuntime, "no-builds"),
        POE2_CLIENT_LOG: path.join(tmpRuntime, "missing-client.txt"),
        POE2_LATEST_CLIENT_LOG: path.join(tmpRuntime, "missing-latest.txt"),
        WIN_USER: "",
      },
    );

    assert.equal(responses.length, 15);

    const init = responses.find((r) => r.id === 1);
    const serverInfo = init?.result?.serverInfo as { version?: string } | undefined;
    assert.equal(serverInfo?.version, "0.5.0");
    const caps = init?.result?.capabilities as Record<string, unknown> | undefined;
    assert.ok(caps?.tools);
    assert.ok(caps?.resources);
    assert.ok(caps?.prompts);

    const toolList = responses.find((r) => r.id === 8);
    const tools = toolList?.result?.tools as Array<{ name: string }> | undefined;
    assert.equal(tools?.length, 20);
    assert.ok(tools?.some((t) => t.name === "lookup_currency_price"));
    assert.ok(tools?.some((t) => t.name === "find_upgrades"));
    assert.ok(tools?.some((t) => t.name === "get_build_history"));
    assert.ok(tools?.some((t) => t.name === "list_characters"));
    assert.ok(tools?.some((t) => t.name === "optimize_runes"));
    assert.ok(tools?.some((t) => t.name === "plan_resistance_fix"));
    assert.ok(tools?.some((t) => t.name === "evaluate_inventory"));
    assert.ok(tools?.some((t) => t.name === "estimate_craft_vs_buy"));

    const currCall = responses.find((r) => r.id === 12);
    const currText = (currCall?.result?.content as Array<{ text: string }> | undefined)?.[0]?.text ?? "{}";
    const currJson = JSON.parse(currText) as { ok?: boolean; source?: string };
    assert.equal(currJson.ok, false);
    assert.equal(currJson.source, "cache_miss");

    const promptList = responses.find((r) => r.id === 9);
    const prompts = promptList?.result?.prompts as Array<{ name: string }> | undefined;
    assert.deepEqual(
      prompts?.map((p) => p.name),
      ["fix-resistances", "evaluate-drop", "session-recap", "upgrade-slot"],
    );

    const promptGet = responses.find((r) => r.id === 10);
    const messages = promptGet?.result?.messages as Array<{ content: { text: string } }> | undefined;
    assert.match(messages?.[0]?.content.text ?? "", /totalBudget: 10/);

    const sessionRes = responses.find((r) => r.id === 11);
    const sessionContents = sessionRes?.result?.contents as Array<{ text: string }> | undefined;
    assert.equal(
      (JSON.parse(sessionContents?.[0]?.text ?? "{}") as { ok?: boolean }).ok,
      false,
    );

    const resList = responses.find((r) => r.id === 2);
    const resources = resList?.result?.resources as Array<{ uri: string }> | undefined;
    assert.deepEqual(
      resources?.map((r) => r.uri),
      [
        "poe2://live-state",
        "poe2://active-build",
        "poe2://active-build.json",
        "poe2://status",
        "poe2://session-stats",
        "poe2://build-history",
      ],
    );

    const histRes = responses.find((r) => r.id === 13);
    const histContents = histRes?.result?.contents as Array<{ text: string }> | undefined;
    assert.equal((JSON.parse(histContents?.[0]?.text ?? "{}") as { ok?: boolean }).ok, false);

    const charsCall = responses.find((r) => r.id === 14);
    const charsText = (charsCall?.result?.content as Array<{ text: string }> | undefined)?.[0]?.text ?? "{}";
    assert.equal((JSON.parse(charsText) as { ok?: boolean }).ok, true);

    const liveState = responses.find((r) => r.id === 3);
    const liveContents = liveState?.result?.contents as Array<{ text: string }> | undefined;
    const liveJson = JSON.parse(liveContents?.[0]?.text ?? "{}") as {
      publicApis?: { economy?: { source?: string; ok?: boolean } };
    };
    assert.equal(liveJson.publicApis?.economy?.ok, false);
    assert.equal(liveJson.publicApis?.economy?.source, "cache_miss");

    const activeMd = responses.find((r) => r.id === 4);
    const activeMdContents = activeMd?.result?.contents as Array<{ mimeType: string; text: string }> | undefined;
    assert.equal(activeMdContents?.[0]?.mimeType, "text/markdown");
    assert.match(activeMdContents?.[0]?.text ?? "", /No active build synced yet/);

    const activeJson = responses.find((r) => r.id === 5);
    const activeJsonContents = activeJson?.result?.contents as Array<{ text: string }> | undefined;
    assert.equal(
      (JSON.parse(activeJsonContents?.[0]?.text ?? "{}") as { ok?: boolean }).ok,
      false,
    );

    const status = responses.find((r) => r.id === 6);
    const statusContents = status?.result?.contents as Array<{ text: string }> | undefined;
    const statusJson = JSON.parse(statusContents?.[0]?.text ?? "{}") as {
      localCache?: { entryCount?: number };
    };
    assert.equal(statusJson.localCache?.entryCount, 0);

    const unknown = responses.find((r) => r.id === 7);
    assert.equal(unknown?.error?.code, -32002);
  } finally {
    fs.rmSync(tmpRuntime, { recursive: true, force: true });
  }
});
