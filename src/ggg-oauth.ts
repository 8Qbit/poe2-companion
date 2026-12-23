import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import {
  assertNotRateLimited,
  ensureDir,
  fetchWithTimeout,
  recordRateLimit,
  stripTrailingSlash,
} from "./http-cache.ts";
import type {
  CompanionConfig,
  GggCharacterListResponse,
  GggCharacterPayload,
  GggProfileResponse,
  OAuthDraftEmail,
  OAuthLoginResult,
  OAuthStatus,
  OAuthTokenResponse,
  StoredOAuthToken,
} from "./types.ts";

// --- Native GGG OAuth 2.1 + PKCE (only active when user supplies their own client_id) ---

export function buildOAuthUserAgent(
  config?: Pick<CompanionConfig, "oauthClientId"> | null,
): string {
  const clientId = config?.oauthClientId || "poe2-companion";
  return `OAuth ${clientId}/0.6 (contact: https://github.com/8Qbit/poe2-companion)`;
}

function readStoredToken(
  config: Pick<CompanionConfig, "oauthTokenPath">,
): StoredOAuthToken | null {
  if (!fs.existsSync(config.oauthTokenPath)) return null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(config.oauthTokenPath, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    return raw as StoredOAuthToken;
  } catch {
    return null;
  }
}

function saveStoredToken(
  config: Pick<CompanionConfig, "runtimeDir" | "oauthTokenPath">,
  tokenData: OAuthTokenResponse,
): StoredOAuthToken {
  ensureDir(config.runtimeDir);
  const expiresAt = tokenData.expires_in
    ? Date.now() + Number(tokenData.expires_in) * 1000
    : null;
  const payload: StoredOAuthToken = { ...tokenData, savedAt: Date.now(), expiresAt };
  const tmp = `${config.oauthTokenPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, config.oauthTokenPath);
  return payload;
}

export function getOAuthStatus(
  config: Partial<
    Pick<
      CompanionConfig,
      "oauthClientId" | "oauthClientSecret" | "oauthRedirectUri" | "oauthTokenPath"
    >
  >,
): OAuthStatus {
  const configured = Boolean(config.oauthClientId);
  const token = config.oauthTokenPath ? readStoredToken({ oauthTokenPath: config.oauthTokenPath }) : null;
  const hasToken = Boolean(token?.access_token);
  const hasRefreshToken = Boolean(token?.refresh_token);
  const expired = Boolean(token?.expiresAt && Date.now() > token.expiresAt - 60_000);
  return {
    configured,
    clientType: config.oauthClientSecret
      ? "confidential"
      : configured
        ? "public_pkce"
        : "unconfigured",
    redirectUri: config.oauthRedirectUri ?? "http://127.0.0.1:8789/callback",
    hasToken,
    hasRefreshToken,
    tokenValid: hasToken && !expired,
    canRefresh: configured && hasRefreshToken,
    expiresAtIso: token?.expiresAt ? new Date(token.expiresAt).toISOString() : null,
    scope: token?.scope ?? null,
  };
}

export function draftOAuthRequestEmail({
  appName = "PoE2 AI Companion",
  contactEmail = "<your-email>",
  redirectUri = "http://127.0.0.1:8789/callback",
}: {
  appName?: string;
  contactEmail?: string;
  redirectUri?: string;
} = {}): OAuthDraftEmail {
  return {
    to: "oauth@grindinggear.com",
    subject: `OAuth 2.1 Public Client Registration Request — ${appName}`,
    body: [
      "Hello GGG Developer Support,",
      "",
      "I would like to request OAuth 2.1 access and register a Public Client application for a free, open-source, non-commercial Path of Exile 2 community companion tool.",
      "",
      `- Application name: ${appName}`,
      "- Homepage / Repository: https://github.com/8Qbit/poe2-companion",
      "- Client type: Public Client (native local desktop/WSL tool using PKCE S256)",
      "- Grant types: authorization_code, refresh_token",
      `- Redirect URI: ${redirectUri}`,
      "- Scopes required: account:profile, account:characters (read-only)",
      `- Contact email: ${contactEmail}`,
      "- Usage: Standalone, strictly read-only character/build inspection (equipped gear, inventory, skills, passives via poe2-skilltree-export), Rune/build-history analysis, batch inventory triage, craft-vs-buy cost estimates, local Client.txt session/death/trade analytics, read-only loot filter checks, Ctrl+C item comparisons, cached currency/wiki lookups, an optional localhost read-only web HUD (127.0.0.1, zero game injection), and official Path of Exile 2 Trade2 upgrade searches running locally on each user's own computer via a cache-first MCP server (poe2://). Free, non-commercial, zero external tool dependencies, no central token storage, no gameplay automation, no memory reading, and respects all X-Rate-Limit-* headers.",
      "",
      "Thank you very much for your time!",
    ].join("\n"),
  };
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function startOAuthLogin(
  config: CompanionConfig,
  { timeoutMs = 180_000 }: { timeoutMs?: number } = {},
): Promise<OAuthLoginResult> {
  if (!config.oauthClientId) {
    throw new Error(
      "POE2_OAUTH_CLIENT_ID is not configured in .env. Register your own client with oauth@grindinggear.com first (run `tools/poe2-state auth draft-request`).",
    );
  }

  const oauthBase = stripTrailingSlash(config.gggOAuthBaseUrl);
  const redirect = new URL(config.oauthRedirectUri);
  const host = redirect.hostname;
  const port = Number(redirect.port || 80);
  const callbackPath = redirect.pathname || "/callback";

  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const state = base64Url(crypto.randomBytes(16));

  const authorizeUrl = new URL(`${oauthBase}/oauth/authorize`);
  authorizeUrl.searchParams.set("client_id", config.oauthClientId);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", "account:profile account:characters");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("redirect_uri", config.oauthRedirectUri);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", `http://${host}:${port}`);
      if (reqUrl.pathname !== callbackPath) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const error = reqUrl.searchParams.get("error");
      const gotState = reqUrl.searchParams.get("state");
      const gotCode = reqUrl.searchParams.get("code");
      if (error) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end(`OAuth error: ${error}`);
        clearTimeout(timer);
        server.close();
        reject(new Error(`OAuth authorization failed: ${error}`));
        return;
      }
      if (!gotCode || gotState !== state) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid OAuth state or missing code.");
        clearTimeout(timer);
        server.close();
        reject(new Error("Invalid OAuth state or missing authorization code."));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(
        "Authorization received. You can close this browser tab and return to poe2-companion.",
      );
      clearTimeout(timer);
      server.close();
      resolve(gotCode);
    });

    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for GGG OAuth browser callback."));
    }, timeoutMs);

    server.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    server.listen(port, host, () => {
      console.error(`Open this URL in your browser to authorize:\n${authorizeUrl.toString()}`);
    });
  });

  const body = new URLSearchParams({
    client_id: config.oauthClientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: config.oauthRedirectUri,
    code_verifier: codeVerifier,
  });
  if (config.oauthClientSecret) {
    body.set("client_secret", config.oauthClientSecret);
  }

  const tokenUrl = `${oauthBase}/oauth/token`;
  const bucket = new URL(tokenUrl).hostname;
  const tokenRes = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: {
      "User-Agent": buildOAuthUserAgent(config),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  recordRateLimit(bucket, tokenRes.status, tokenRes.headers);
  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GGG OAuth token exchange failed (${tokenRes.status}): ${errText.slice(0, 300)}`);
  }
  const tokenData = (await tokenRes.json()) as OAuthTokenResponse;
  saveStoredToken(config, tokenData);
  return { ok: true, authorizeUrl: authorizeUrl.toString(), status: getOAuthStatus(config) };
}

export async function refreshOAuthToken(config: CompanionConfig): Promise<StoredOAuthToken> {
  const token = readStoredToken(config);
  if (!config.oauthClientId || !token?.refresh_token) {
    throw new Error("Cannot refresh GGG OAuth token: missing client_id or refresh_token.");
  }
  const tokenUrl = `${stripTrailingSlash(config.gggOAuthBaseUrl)}/oauth/token`;
  const bucket = new URL(tokenUrl).hostname;
  assertNotRateLimited(bucket);
  const body = new URLSearchParams({
    client_id: config.oauthClientId,
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
  });
  if (config.oauthClientSecret) {
    body.set("client_secret", config.oauthClientSecret);
  }
  const tokenRes = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: {
      "User-Agent": buildOAuthUserAgent(config),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  recordRateLimit(bucket, tokenRes.status, tokenRes.headers);
  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`GGG OAuth token refresh failed (${tokenRes.status}): ${errText.slice(0, 300)}`);
  }
  const next = (await tokenRes.json()) as OAuthTokenResponse;
  if (!next.refresh_token) {
    next.refresh_token = token.refresh_token;
  }
  return saveStoredToken(config, next);
}

export async function ensureValidAccessToken(config: CompanionConfig): Promise<string> {
  const token = readStoredToken(config);
  if (!token?.access_token) {
    throw new Error("No GGG OAuth access token stored. Run `tools/poe2-state auth login` first.");
  }
  const expired = Boolean(token.expiresAt && Date.now() > token.expiresAt - 60_000);
  if (!expired) {
    return token.access_token;
  }
  if (!config.oauthClientId || !token.refresh_token) {
    throw new Error(
      "GGG OAuth access token expired and cannot be refreshed. Run `tools/poe2-state auth login`.",
    );
  }
  const refreshed = await refreshOAuthToken(config);
  return refreshed.access_token;
}

async function gggAuthenticatedGet<T>(config: CompanionConfig, apiPath: string): Promise<T> {
  const url = `${stripTrailingSlash(config.gggApiBaseUrl)}${apiPath}`;
  const bucket = new URL(url).hostname;
  assertNotRateLimited(bucket);
  const accessToken = await ensureValidAccessToken(config);
  const res = await fetchWithTimeout(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": buildOAuthUserAgent(config),
      Accept: "application/json",
    },
  });
  const rl = recordRateLimit(bucket, res.status, res.headers);
  if (!res.ok) {
    const text = await res.text();
    const hint =
      res.status === 429 && rl.retryAfterSec !== null ? ` (retry after ${rl.retryAfterSec}s)` : "";
    throw new Error(`GGG API ${apiPath} failed (${res.status}${hint}): ${text.slice(0, 240)}`);
  }
  return (await res.json()) as T;
}

export async function fetchGggProfile(config: CompanionConfig): Promise<GggProfileResponse> {
  return gggAuthenticatedGet<GggProfileResponse>(config, "/profile");
}

export async function fetchGggCharacters(
  config: CompanionConfig,
): Promise<GggCharacterListResponse> {
  return gggAuthenticatedGet<GggCharacterListResponse>(config, "/character/poe2");
}

export async function fetchGggCharacter(
  config: CompanionConfig,
  charName: string,
): Promise<GggCharacterPayload> {
  return gggAuthenticatedGet<GggCharacterPayload>(
    config,
    `/character/poe2/${encodeURIComponent(charName)}`,
  );
}
