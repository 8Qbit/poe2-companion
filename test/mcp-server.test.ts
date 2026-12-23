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
      ],
      {
        POE2_RUNTIME_DIR: tmpRuntime,
        POE2_BUILDS_DIR: path.join(tmpRuntime, "no-builds"),
        POE2_CLIENT_LOG: path.join(tmpRuntime, "missing-client.txt"),
        POE2_LATEST_CLIENT_LOG: path.join(tmpRuntime, "missing-latest.txt"),
        WIN_USER: "",
      },
    );

    assert.equal(responses.length, 7);

    const init = responses.find((r) => r.id === 1);
    const caps = init?.result?.capabilities as Record<string, unknown> | undefined;
    assert.ok(caps?.tools);
    assert.ok(caps?.resources);

    const resList = responses.find((r) => r.id === 2);
    const resources = resList?.result?.resources as Array<{ uri: string }> | undefined;
    assert.deepEqual(
      resources?.map((r) => r.uri),
      [
        "poe2://live-state",
        "poe2://active-build",
        "poe2://active-build.json",
        "poe2://status",
      ],
    );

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
