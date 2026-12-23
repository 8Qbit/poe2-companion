# PoE 2 AI Companion

A **100% standalone**, free, open-source, **read-only** AI companion and universal **MCP server** for **Path of Exile 2** (`1.0` — **Conquerors of Wraeclast**).

Clone, build, connect **any MCP-compatible AI agent** (Antigravity, Claude Desktop, Claude Code, Cursor, Windsurf, Codex, etc.), and talk naturally while you play:
- *"I'm missing Fire Resistance — what should I upgrade?"*
- *"Check my active character and tell me what slots are empty."*
- *"Search Trade2 for boots with Fire Resistance under level 8 and 5 Exalted."*
- *"Check the item I just pressed Ctrl+C on."*

> **Zero external tool dependencies:** Pure TypeScript on Node.js >= 22.18 with **zero runtime npm dependencies**. No external build engines, no vendored MCP repos, no central server, no database, no game memory reading, and no gameplay automation. Only GGG OAuth 2.1 (optional, your own `client_id`) and official/public HTTP APIs are used.

## Quick Start
```bash
git clone https://github.com/8Qbit/poe2-companion.git
cd poe2-companion
./tools/setup-local.sh
npm run check
```

## Connect Any AI Agent (Universal MCP)
Point any stdio MCP client to `dist/mcp-server.js`:

```json
{
  "mcpServers": {
    "poe2_companion": {
      "command": "node",
      "args": ["/absolute/path/to/poe2-companion/dist/mcp-server.js"]
    }
  }
}
```

#### Windows MCP Clients Connecting to a WSL Install (Recommended for WSL users)
No Docker needed — Windows clients (Claude Desktop, Cursor, Windsurf, etc.) can invoke the WSL Node server directly via `wsl.exe`, sharing the exact same `.env`, `.runtime/` cache/history, `Client.txt`, and Windows clipboard:

```json
{
  "mcpServers": {
    "poe2_companion": {
      "command": "wsl.exe",
      "args": [
        "-e",
        "/absolute/path/to/node22",
        "/home/<user>/poe2-companion/dist/mcp-server.js"
      ]
    }
  }
}
```

#### Native Windows (Node.js >= 22.18)
On native Windows (`win32`), `src/config.ts` automatically defaults to `C:\Program Files (x86)\Steam\steamapps\common\Path of Exile 2` and `%USERPROFILE%\Documents\My Games\Path of Exile 2` (override in `.env` if your Steam library is on another drive):

```json
{
  "mcpServers": {
    "poe2_companion": {
      "command": "node",
      "args": ["C:\\path\\to\\poe2-companion\\dist\\mcp-server.js"]
    }
  }
}
```

### MCP Tools (`poe2_companion`)
| Tool | Description |
|---|---|
| `get_live_game_state` | Unified live snapshot: active character/zone/deaths/whispers from `LatestClient.txt`/`Client.txt`, loot filter, active Trade2 leagues, live `poe.ninja` economy & meta, and active build summary. Supports `cacheOnly: true` for guaranteed 0-network reads. |
| `sync_active_character` | Syncs the active character natively from `ggg-oauth` (when configured), an optional local `.xml` export, or a build share code on the Windows clipboard. |
| `analyze_character_build` | Native build analysis: summed gear resistances (Fire/Cold/Lightning/Chaos), flat Life/ES/Mana/Attributes/MS/Spirit, embedded DPS/mana/overcap/attribute-margin stats, passive tree Keystones & Notables (when cached), empty core slots, 0% weapon quality & gem anti-synergy warnings, equipped items, GGG OAuth `inventory` (when available), and skill groups with weapon-set tags. |
| `find_upgrades` | Build-aware Trade2 upgrade finder: reads `active-build.json` resistance/attribute caps & Keystones (`Chaos Inoculation`, `Iron Reflexes`), searches official Trade2 (with relaxed fallback), and ranks the **TOP 3** upgrades by net build utility. |
| `get_build_history` | Reads timestamped character progression snapshots and the latest upgrade diff (Lv, passives, Life, DPS, resistances, changed slots, added/removed Keystones) from `.runtime/history/` (0 network calls). |
| `optimize_runes` | Analyzes socketed Runes & Soul Cores on the active build (0 network calls) and recommends tier upgrades (`Lesser`/`Normal` → `Greater`), element swaps from overcapped resistances, weapon Iron Rune upgrades, and Chaos Soul Core notes. |
| `plan_resistance_fix` | Multi-slot resistance & budget planner: combines free Rune upgrades/swaps with an optimal 1–2 slot Trade2 bundle inside one total budget to cap Fire/Cold/Lightning resistances. |
| `evaluate_inventory` | Batch triage of GGG OAuth backpack `inventory` (or raw `Ctrl+C` item dumps) into Potential Upgrades, Worth Price-Checking, and Likely Vendor. |
| `estimate_craft_vs_buy` | Compares crafting currency costs (quality orbs, Artificer's Orb, Exalted slams via cached `poe.ninja` prices) against official Trade2 replacement floor price. |
| `list_characters` | Discovers characters across `active-build.json`, `Client.txt`, local XML builds, history, and optionally live GGG OAuth `GET /character/poe2`. |
| `search_trade_items` | Queries the official PoE 2 Trade2 marketplace (`/api/trade2/search` + `/fetch`) with category, natural-language stat filters (skips broken pseudo stats like Movement Speed), equipment filters (`minDps`, `minPdps`, `minEdps`, `minArmour`, `minEvasion`, `minEs`, `minSpirit`, `minBlock`), `sort`, level/attribute caps, relative or fixed-currency price caps, item metrics (`pDPS`/`DPS`/`APS`/`AR`/`EV`/`ES`/`Block`/`Spirit`), and a clickable Trade2 URL. |
| `search_trade_stats` | Searches cached official Trade2 stat filter definitions (`/api/trade2/data/stats`). |
| `lookup_currency_price` | Looks up current `poe.ninja` exchange prices (Exalted / Chaos / Divine) for any specific currency, orb, or fragment from the local economy cache (supports `cacheOnly: true`). |
| `read_windows_clipboard_item` | Reads and parses a `Ctrl+C` item dump from the Windows clipboard (WSL interop safe). |
| `evaluate_clipboard_item` | Compares a `Ctrl+C` item directly against the matching equipped slot (resistance/Life/ES/Mana/MS/attribute/Spirit deltas plus weapon `pDPS`/`eDPS`/`DPS`/`APS` & armour `AR`/`EV`/`ES`/`Block` deltas) with optional Trade2 price check (`checkPrice: true`). |
| `get_session_stats` | Local zone/map session analytics from `LatestClient.txt`/`Client.txt` (combat vs town/hideout %, average run times, deaths & death danger profile with build risk hints, level-ups, and parsed trade whisper totals — 0 network calls). |
| `inspect_loot_filter` | Read-only inspection of active loot filter status (account-synced or local `.filter`), load flag, and file age/version hints (0 network calls, never modifies game files). |
| `lookup_poe2_wiki` | Queries `poe2wiki.net` via the official MediaWiki API (cached locally, with `{{Item}}` infobox fallback when `extracts` is empty) for mechanics, gems, uniques, and currencies. |
| `get_companion_status` | Reports readiness of all local, Trade2, Wiki, public API, and OAuth providers. |
| `draft_ggg_oauth_request` | Generates a ready-to-send `oauth@grindinggear.com` Public Client registration email draft. |

### MCP Resources (`poe2://`, 0 network calls)
| URI | MIME Type | Description |
|---|---|---|
| `poe2://live-state` | `application/json` | Cache-first live snapshot (fresh `LatestClient.txt`/`Client.txt`, game config, locally cached economy/meta/leagues, and active build summary — strictly 0 HTTP requests). |
| `poe2://active-build` | `text/markdown` | Native Markdown build analysis read straight from `.runtime/active-build.json`. |
| `poe2://active-build.json` | `application/json` | Full structured character model & analysis JSON from `.runtime/active-build.json`. |
| `poe2://status` | `application/json` | Provider readiness plus local disk cache inventory (entry keys, ages, and byte sizes). |
| `poe2://session-stats` | `application/json` | Local zone/map session telemetry parsed from `LatestClient.txt`/`Client.txt` (combat vs town/hideout %, durations, deaths, level-ups, whispers — 0 network calls). |
| `poe2://build-history` | `application/json` | Timestamped character progression snapshots and latest upgrade diff from `.runtime/history/` (0 network calls). |

### MCP Prompts (Universal Shortcuts)
| Prompt | Arguments | What it guides the AI to do |
|---|---|---|
| `fix-resistances` | `budget?`, `currency?` | Call `optimize_runes` (0 network calls) first, then `plan_resistance_fix` to combine Rune swaps with an optimal 1–2 slot Trade2 bundle within budget. |
| `evaluate-drop` | `checkPrice?` | Run `evaluate_clipboard_item` on the copied `Ctrl+C` item and advise keep/equip/skip. |
| `session-recap` | — | Summarize `poe2://session-stats` and `poe2://live-state` (clear speed, hideout %, death profile & risk hints, level-ups, and trade whisper totals). |
| `upgrade-slot` | `slot`, `budget?`, `currency?` | Analyze a specific slot and call `find_upgrades` for the **TOP 3** ranked Trade2 upgrades with trade-offs. |

### Local Disk Caching (`.runtime/`)
| File / Cache Key | TTL | Purpose |
|---|---|---|
| `.runtime/active-build.json` | Persistent until next sync | Parsed character model + resistance/stat totals, empty slots, and warnings. |
| `.runtime/history/<char>.json` | Persistent (last 30 snapshots) | Deduplicated timestamped build progression history & upgrade diffs. |
| `.runtime/hud-feed.json` | Persistent (last 6 cards) | Live AI Companion Feed cards displayed inside the Web HUD. |
| `.runtime/live-state.json` | Updated on snapshot/watch | Latest unified live snapshot JSON. |
| `.runtime/cache/economy_<league>.json` | 5 min (stale served if offline/`cacheOnly`) | `poe.ninja` live currency exchange rates. |
| `.runtime/cache/poeninja_build_index_state.json` | 15 min | `poe.ninja` ladder class distribution. |
| `.runtime/cache/trade2_leagues.json` | 30 min | Official `/api/trade2/data/leagues` list. |
| `.runtime/cache/wiki_*.json` | 1 hour | `poe2wiki.net` search results, extracts, and `{{Item}}` infobox revisions. |
| `.runtime/cache/trade2_stats.json` | 24 hours | Official `/api/trade2/data/stats` stat definitions. |
| `.runtime/cache/poe2_passive_tree_index.json` | 7 days | Compact (~310 KB) Keystone/Notable lookup index built from GGG's official `poe2-skilltree-export`. |

## Live Companion HUD (Web / Overlay)
Start the zero-dependency live dashboard (`node:http` + Server-Sent Events, strictly read-only, 0 game injection):
```bash
./tools/poe2-state hud
# Open http://127.0.0.1:8790
```
- **2 monitors:** Keep `http://127.0.0.1:8790` open on your second screen (WSL2 forwards `127.0.0.1:8790` automatically to Windows).
- **1 monitor (Borderless Windowed):** Launch a slim frameless window via `msedge --app=http://127.0.0.1:8790` (or `chrome --app=http://127.0.0.1:8790`) and toggle **Compact**.
- Shows resistance bars with overcaps, Life/ES/Mana/Spirit/DPS, tight attribute warnings, Keystones, live ticking map timer, Death Profile & trade whispers, Rune recommendations, and live **AI Companion Feed** cards pushed automatically from `find_upgrades`, `plan_resistance_fix`, `evaluate_clipboard_item`, and `estimate_craft_vs_buy` — with PoE 2-style **full item hover tooltips** and per-item direct Trade2 links (**`Teleport ↗`** opens the exact seller listing on official Trade2 for 1-click **Travel to Hideout**; GGG locks the direct hideout-teleport API call to your logged-in `pathofexile.com` browser session).

## CLI Usage
```bash
# Unified live game state snapshot (+ sync active character, or offline cache-only)
./tools/poe2-state snapshot --sync
./tools/poe2-state snapshot --cache-only

# Analyze active character build (gear resistances, Keystones/Notables, gaps, skills)
./tools/poe2-state analyze

# Smart build-aware upgrade finder (ranks TOP 3 Trade2 listings by net build utility)
./tools/poe2-state upgrades --slot Boots --max-price 5 --limit 3
./tools/poe2-state upgrades --focus dps --limit 3

# Analyze Runes/Soul Cores, plan multi-slot resistance fix, triage inventory, or check craft vs buy
./tools/poe2-state runes
./tools/poe2-state plan-res --budget 10 --currency exalted --slots 2
./tools/poe2-state triage
./tools/poe2-state craft-check --slot "Weapon 1" --cache-only

# View build progression history & discovered characters
./tools/poe2-state history
./tools/poe2-state characters --oauth

# Search official PoE 2 Trade2 for upgrades (supports DPS/Armour/sort & relative pricing)
./tools/poe2-state trade --category boots --stat "fire resistance:15" --max-level 8 --max-price 5 --currency exalted --limit 3
./tools/poe2-state trade --category twomace --min-pdps 250 --sort pdps --max-level 71 --limit 3

# Look up Trade2 stat IDs, currency prices, or poe2wiki.net articles
./tools/poe2-state trade-stats "fire resistance"
./tools/poe2-state currency "greater jeweller" --cache-only
./tools/poe2-state wiki "Fire Resistance"

# Read a Ctrl+C item, compare it to your equipped slot (+ optional Trade2 price check), or import a build share code
./tools/poe2-state clipboard
./tools/poe2-state evaluate --price
./tools/poe2-state sync --source clipboard

# Inspect map/zone session stats and loot filter status (read-only, 0 network calls)
./tools/poe2-state session
./tools/poe2-state filter

# Check provider status or watch LatestClient.txt continuously
./tools/poe2-state status
./tools/poe2-state watch

# Native GGG OAuth 2.1 + PKCE helpers (requires your own POE2_OAUTH_CLIENT_ID)
./tools/poe2-state auth draft-request --email you@example.com
./tools/poe2-state auth login
./tools/poe2-state auth status --verify
```

## Project Layout
```text
src/
  types.ts         # Shared TypeScript interfaces & discriminated unions
  config.ts        # .env loader & portable path resolution
  http-cache.ts    # Fetch timeout, rate-limit policy/state guard, atomic JSON & disk cache
  ggg-oauth.ts     # GGG OAuth 2.1 + PKCE, token refresh, profile, character & character list APIs
  local-client.ts  # Client.txt tail parser, game config reader, Windows clipboard parser
  character.ts     # Native GGG JSON / XML / share-code parser, weapon/armour metrics & build analyzer
  passives.ts      # Compact PoE 2 passive tree Keystone/Notable index (GGG official export)
  runes.ts         # Rune & Soul Core tier/element swap optimizer (0 network calls)
  crafting.ts      # Craft vs. Buy currency cost estimator (poe.ninja vs Trade2)
  history.ts       # Deduplicated .runtime/history/ snapshots & upgrade diffs
  hud.ts           # Localhost HTTP + SSE server for Live Companion Web HUD
  hud-ui.ts        # Self-contained PoE 2 dark/gold HUD frontend (zero CDN deps)
  evaluator.ts     # Ctrl+C item evaluator, batch inventory triage & Trade2 price checks
  upgrades.ts      # Build-aware Trade2 upgrade planner & multi-slot resistance budget optimizer
  session.ts       # Map/zone session tracker, death danger profile & trade whisper parser
  apis.ts          # Trade2 leagues, poe.ninja economy/meta, currency lookup & Wiki client
  trade.ts         # Official PoE 2 Trade2 stat resolver, search & fetch client
  sync.ts          # Build sync orchestration (ggg-oauth > local-xml, clipboard), char list & snapshots
  cli.ts           # Standalone CLI (snapshot, sync, analyze, upgrades, history, characters, trade, ...)
  mcp-server.ts    # Universal zero-dependency stdio MCP server (poe2_companion)
dist/              # Compiled JS output & declarations (gitignored, built via `npm run build`)
test/              # Node built-in test runner suite (TypeScript)
tools/
  poe2-state       # Node >= 22.18 CLI wrapper
  setup-local.sh   # Local build & MCP config generator
```

## Terms of Service & Privacy
- Uses only official APIs (`api.pathofexile.com`, `/api/trade2`, `grindinggear/poe2-skilltree-export`), public community endpoints (`poe.ninja` economy/meta, `poe2wiki.net`), local `Client.txt`, explicit user `Ctrl+C` clipboard dumps, and optional local `.xml` exports.
- Sends a descriptive `User-Agent`, caches responses locally, and enforces both `429 Retry-After` and proactive `X-Rate-Limit-*` state/policy cooldowns.
- Each user authenticates their own GGG account locally (`http://127.0.0.1:8789/callback` with PKCE `S256`).
- `.env`, OAuth tokens (`.runtime/.poe2-oauth.json`, mode `0600`), local build files, and local `mcp_config.json` are gitignored.
- Note: native build analysis sums modifiers directly on equipped items; passive tree bonuses and campaign resistance penalties apply separately in-game.

## License
Licensed under the **MIT License** (see [LICENSE](LICENSE)).
