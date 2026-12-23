import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CompanionConfig } from "./types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

/**
 * Parse simple KEY=VALUE lines from a .env file.
 * Does not mutate process.env.
 */
export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) {
      line = line.slice("export ".length).trim();
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

export function loadConfig(
  repoRoot: string = DEFAULT_REPO_ROOT,
  opts?: { platform?: NodeJS.Platform; homeDir?: string },
): CompanionConfig {
  const envPath = path.join(repoRoot, ".env");
  let fileEnv: Record<string, string> = {};
  try {
    if (fs.existsSync(envPath)) {
      fileEnv = parseEnvFile(fs.readFileSync(envPath, "utf8"));
    }
  } catch {
    // Ignore unreadable .env and fall back to defaults / process.env.
  }

  const get = (key: string, fallback = ""): string => {
    const fromProc = process.env[key];
    if (fromProc !== undefined && fromProc !== "") return fromProc;
    const fromFile = fileEnv[key];
    if (fromFile !== undefined && fromFile !== "") return fromFile;
    return fallback;
  };

  const platform = opts?.platform ?? process.platform;
  const isWin = platform === "win32";
  const gamePath = isWin ? path.win32 : path;
  const homeDir = opts?.homeDir ?? os.homedir();

  const winUser = get("WIN_USER", "");
  const defaultGameDir = isWin
    ? "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Path of Exile 2"
    : "/mnt/c/Program Files (x86)/Steam/steamapps/common/Path of Exile 2";
  const gameDir = get("POE2_GAME_DIR", defaultGameDir);
  const clientLog = get("POE2_CLIENT_LOG", gamePath.join(gameDir, "logs", "Client.txt"));
  const latestClientLog = get(
    "POE2_LATEST_CLIENT_LOG",
    gamePath.join(gamePath.dirname(clientLog), "LatestClient.txt"),
  );
  const defaultMyGamesDir = isWin
    ? gamePath.join(homeDir, "Documents", "My Games", "Path of Exile 2")
    : winUser
      ? `/mnt/c/Users/${winUser}/Documents/My Games/Path of Exile 2`
      : "";
  const myGamesDir = get("POE2_MY_GAMES_DIR", defaultMyGamesDir) || null;
  const repoBuildsDir = path.join(repoRoot, "builds");
  const defaultBuildsDir = isWin
    ? gamePath.join(homeDir, "Documents", "Path of Building (PoE2)", "Builds")
    : winUser
      ? `/mnt/c/Users/${winUser}/Documents/Path of Building (PoE2)/Builds`
      : repoBuildsDir;
  const localBuildsDir = get("POE2_BUILDS_DIR", get("POB2_BUILDS_DIR", defaultBuildsDir));
  const runtimeDir = get("POE2_RUNTIME_DIR", path.join(repoRoot, ".runtime"));

  return {
    repoRoot,
    runtimeDir,
    cacheDir: path.join(runtimeDir, "cache"),
    charactersDir: path.join(runtimeDir, "characters"),
    historyDir: path.join(runtimeDir, "history"),
    oauthTokenPath: path.join(runtimeDir, ".poe2-oauth.json"),
    liveStatePath: path.join(runtimeDir, "live-state.json"),
    syncStatePath: path.join(runtimeDir, "sync-state.json"),
    activeBuildPath: path.join(runtimeDir, "active-build.json"),
    hudFeedPath: path.join(runtimeDir, "hud-feed.json"),
    league: get("POE2_LEAGUE", "Conquerors of Wraeclast"),
    winUser,
    gameDir,
    clientLog,
    latestClientLog,
    myGamesDir,
    localBuildsDir,
    repoBuildsDir,
    activeCharacterOverride: get("POE2_ACTIVE_CHARACTER", ""),
    oauthClientId: get("POE2_OAUTH_CLIENT_ID", ""),
    oauthClientSecret: get("POE2_OAUTH_CLIENT_SECRET", ""),
    oauthRedirectUri: get("POE2_OAUTH_REDIRECT_URI", "http://127.0.0.1:8789/callback"),
    gggApiBaseUrl: get("POE2_GGG_API_BASE_URL", "https://api.pathofexile.com"),
    gggOAuthBaseUrl: get("POE2_GGG_OAUTH_BASE_URL", "https://www.pathofexile.com"),
  };
}
