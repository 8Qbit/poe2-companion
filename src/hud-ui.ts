/**
 * Self-contained, zero-dependency HTML/CSS/JS frontend for the PoE 2 Companion Live HUD.
 * All dynamic text is escaped / set via DOM textContent to prevent XSS from untrusted whispers or item names.
 */
export function renderHudHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PoE 2 Companion HUD</title>
<style>
  :root {
    --bg: #0a0c10;
    --bg-vignette: radial-gradient(circle at 50% -15%, rgba(214, 178, 94, 0.12), transparent 55%);
    --card: #121620;
    --card-soft: #171c28;
    --border: #252b3b;
    --border-gold: rgba(214, 178, 94, 0.35);
    --text: #eef1f7;
    --muted: #8b95aa;
    --gold: #d6b25e;
    --gold-dim: rgba(214, 178, 94, 0.14);
    --fire: #ef5350;
    --cold: #4fc3f7;
    --light: #ffd54f;
    --chaos: #ba68c8;
    --ok: #4caf50;
    --warn: #ffb74d;
    --bad: #ef5350;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    background-image: var(--bg-vignette);
    color: var(--text);
    font-family: var(--sans);
    font-size: 13px;
    line-height: 1.45;
    min-height: 100vh;
  }
  body.compact {
    font-size: 12px;
  }
  .shell {
    max-width: 1180px;
    margin: 0 auto;
    padding: 14px 16px 24px;
  }
  body.compact .shell {
    max-width: 400px;
    padding: 8px 10px 16px;
  }
  header.topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: linear-gradient(180deg, #161b27 0%, #11151f 100%);
    border: 1px solid var(--border-gold);
    border-radius: 12px;
    padding: 10px 14px;
    margin-bottom: 12px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .status-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
    box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.5);
  }
  .status-dot.live {
    background: var(--ok);
    animation: pulse 2.2s infinite;
  }
  .status-dot.reconnecting {
    background: var(--warn);
  }
  @keyframes pulse {
    0% { box-shadow: 0 0 0 0 rgba(76, 175, 80, 0.55); }
    70% { box-shadow: 0 0 0 8px rgba(76, 175, 80, 0); }
    100% { box-shadow: 0 0 0 0 rgba(76, 175, 80, 0); }
  }
  .char-title {
    font-size: 15px;
    font-weight: 700;
    color: var(--gold);
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .char-sub {
    font-size: 11px;
    color: var(--muted);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--card-soft);
    color: var(--muted);
    white-space: nowrap;
  }
  .pill.gold { color: var(--gold); border-color: var(--border-gold); background: var(--gold-dim); }
  .pill.ok { color: #81c784; border-color: rgba(76, 175, 80, 0.35); background: rgba(76, 175, 80, 0.12); }
  .pill.warn { color: var(--warn); border-color: rgba(255, 183, 77, 0.35); background: rgba(255, 183, 77, 0.12); }
  .pill.bad { color: #ef9a9a; border-color: rgba(239, 83, 80, 0.35); background: rgba(239, 83, 80, 0.12); }
  button.btn {
    cursor: pointer;
    border: 1px solid var(--border);
    background: #1b2130;
    color: var(--text);
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 8px;
    transition: border-color 0.15s, background 0.15s, transform 0.08s;
  }
  button.btn:hover { border-color: var(--gold); background: #22293b; }
  button.btn:active { transform: translateY(1px); }
  button.btn.primary { border-color: var(--border-gold); background: var(--gold-dim); color: var(--gold); }
  button.btn:disabled { opacity: 0.55; cursor: wait; }

  .toast {
    display: none;
    margin-bottom: 10px;
    padding: 7px 11px;
    border-radius: 8px;
    font-size: 12px;
    border: 1px solid var(--border-gold);
    background: rgba(214, 178, 94, 0.12);
    color: var(--text);
  }
  .toast.show { display: block; }
  .toast.err { border-color: rgba(239, 83, 80, 0.45); background: rgba(239, 83, 80, 0.12); }

  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  @media (max-width: 820px) {
    .grid { grid-template-columns: 1fr; }
  }
  body.compact .grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 13px 14px;
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.28);
    min-width: 0;
  }
  .card.span2 { grid-column: 1 / -1; }
  body.compact .card.span2 { grid-column: auto; }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    padding-bottom: 7px;
  }
  .card-title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--gold);
  }
  .card-meta {
    font-size: 11px;
    color: var(--muted);
    font-family: var(--mono);
  }

  /* Resistance Bars */
  .res-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px 14px;
    margin-bottom: 12px;
  }
  .res-item { display: flex; flex-direction: column; gap: 4px; }
  .res-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-size: 12px;
  }
  .res-label { font-weight: 600; color: var(--muted); }
  .res-val { font-family: var(--mono); font-weight: 700; font-variant-numeric: tabular-nums; }
  .bar-track {
    height: 7px;
    background: #1d2332;
    border-radius: 999px;
    overflow: hidden;
    border: 1px solid rgba(255,255,255,0.04);
  }
  .bar-fill { height: 100%; border-radius: 999px; transition: width 0.25s ease; }

  /* Vitals Grid */
  .vitals {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 10px;
  }
  .kpi {
    background: var(--card-soft);
    border: 1px solid rgba(255,255,255,0.045);
    border-radius: 9px;
    padding: 7px 9px;
  }
  .kpi-k { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .kpi-v {
    font-family: var(--mono);
    font-size: 14px;
    font-weight: 700;
    margin-top: 1px;
    font-variant-numeric: tabular-nums;
  }
  .kpi-v.warn { color: var(--warn); }
  .kpi-v.bad { color: var(--bad); }
  .kpi-v.ok { color: #81c784; }

  .tags { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px; }
  .list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
  .list li {
    background: var(--card-soft);
    border: 1px solid rgba(255,255,255,0.04);
    border-left: 3px solid var(--border);
    border-radius: 7px;
    padding: 6px 9px;
    font-size: 12px;
  }
  .list li.warn-item { border-left-color: var(--warn); }
  .list li.rune-item { border-left-color: var(--gold); }
  .list li.bad-item { border-left-color: var(--bad); }

  /* Active Zone Timer Banner */
  .zone-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    background: linear-gradient(90deg, rgba(214, 178, 94, 0.12), rgba(23, 28, 40, 0.8));
    border: 1px solid var(--border-gold);
    border-radius: 10px;
    padding: 10px 12px;
    margin-bottom: 10px;
  }
  .zone-name { font-size: 14px; font-weight: 700; color: var(--text); }
  .zone-meta { font-size: 11px; color: var(--muted); }
  .zone-clock {
    font-family: var(--mono);
    font-size: 20px;
    font-weight: 700;
    color: var(--gold);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  table.mini {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
  }
  table.mini th {
    text-align: left;
    color: var(--muted);
    font-weight: 600;
    font-size: 10.5px;
    text-transform: uppercase;
    padding: 4px 6px;
    border-bottom: 1px solid var(--border);
  }
  table.mini td {
    padding: 5px 6px;
    border-bottom: 1px solid rgba(255,255,255,0.035);
    vertical-align: middle;
  }
  table.mini td.num, table.mini th.num { text-align: right; font-family: var(--mono); }
  body.compact table.mini th.hide-compact,
  body.compact table.mini td.hide-compact { display: none; }

  /* AI Companion Feed */
  .feed-list { display: flex; flex-direction: column; gap: 9px; }
  .feed-card {
    background: var(--card-soft);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
  }
  .feed-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
    margin-bottom: 5px;
  }
  .feed-title { font-weight: 700; font-size: 13px; color: var(--text); }
  .feed-sub { font-size: 11px; color: var(--muted); }
  .feed-verdict {
    font-size: 11.5px;
    color: var(--gold);
    margin: 4px 0 6px;
    font-weight: 600;
  }
  .feed-items { display: flex; flex-direction: column; gap: 5px; }
  .feed-item {
    background: rgba(10, 12, 16, 0.5);
    border: 1px solid rgba(255,255,255,0.05);
    border-radius: 7px;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    transition: border-color 0.14s, background 0.14s;
  }
  .feed-item.has-tooltip {
    cursor: default;
  }
  .feed-item.has-tooltip:hover,
  .feed-item.has-tooltip:focus {
    outline: none;
    border-color: var(--border-gold);
    background: rgba(214, 178, 94, 0.08);
  }
  .feed-item-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .feed-item-label { font-weight: 600; font-size: 12px; }
  .tt-hint { color: var(--gold); opacity: 0.78; font-size: 11px; margin-left: 4px; }
  .feed-item-details { font-family: var(--mono); font-size: 11px; color: #b7c0d4; }
  a.trade-link, a.teleport-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    text-decoration: none;
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 6px;
    white-space: nowrap;
  }
  a.trade-link {
    color: var(--gold);
    border: 1px solid var(--border-gold);
    background: var(--gold-dim);
  }
  a.trade-link:hover { background: rgba(214, 178, 94, 0.24); }
  a.teleport-link {
    color: #a5d6a7;
    border: 1px solid rgba(76, 175, 80, 0.45);
    background: rgba(76, 175, 80, 0.16);
  }
  a.teleport-link:hover { background: rgba(76, 175, 80, 0.28); border-color: rgba(129, 199, 132, 0.7); }

  /* Floating PoE 2 Item Hover Tooltip */
  .item-tooltip {
    position: fixed;
    z-index: 9999;
    pointer-events: none;
    display: none;
    max-width: 360px;
    min-width: 240px;
    background: #0c0e14;
    border: 1px solid #4a3f28;
    border-radius: 10px;
    box-shadow: 0 14px 40px rgba(0, 0, 0, 0.75);
    overflow: hidden;
    font-size: 12px;
    line-height: 1.4;
    color: #d4d7de;
  }
  .item-tooltip.show { display: block; }
  .tt-head {
    padding: 8px 12px;
    text-align: center;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    background: linear-gradient(180deg, rgba(255,255,255,0.06), rgba(0,0,0,0.2));
  }
  .tt-head.rarity-rare {
    color: #e7cf75;
    border-bottom-color: rgba(231, 207, 117, 0.4);
    background: linear-gradient(180deg, rgba(231, 207, 117, 0.18), rgba(24, 20, 10, 0.55));
  }
  .tt-head.rarity-unique {
    color: #e88c46;
    border-bottom-color: rgba(232, 140, 70, 0.45);
    background: linear-gradient(180deg, rgba(232, 140, 70, 0.2), rgba(28, 15, 8, 0.55));
  }
  .tt-head.rarity-magic {
    color: #8888ff;
    border-bottom-color: rgba(136, 136, 255, 0.4);
    background: linear-gradient(180deg, rgba(136, 136, 255, 0.18), rgba(14, 16, 30, 0.55));
  }
  .tt-head.rarity-normal {
    color: #d4d7de;
    border-bottom-color: rgba(212, 215, 222, 0.25);
  }
  .tt-name { font-size: 13.5px; font-weight: 700; letter-spacing: 0.01em; }
  .tt-base { font-size: 12px; opacity: 0.92; }
  .tt-rarity-tag { font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.72; margin-top: 2px; }
  .tt-sec {
    padding: 6px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    text-align: center;
  }
  .tt-sec:last-child { border-bottom: none; }
  .tt-sec.left { text-align: left; }
  .tt-line { font-family: var(--mono); font-size: 11px; color: #c4cbda; }
  .tt-req { font-size: 11.5px; color: #aeb6c7; }
  .tt-mod { font-size: 11.5px; padding: 1px 0; }
  .tt-mod.enchant { color: #d6b25e; }
  .tt-mod.rune { color: #d6b25e; }
  .tt-mod.implicit { color: #a4beff; }
  .tt-mod.fractured { color: #c2aa72; }
  .tt-mod.desecrated { color: #7ad8a4; }
  .tt-mod.explicit { color: #88aaff; }
  .tt-mod.corrupted { color: #ef5350; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; }
  .tt-deltas {
    background: rgba(129, 199, 132, 0.08);
    text-align: left;
    font-family: var(--mono);
    font-size: 11px;
    color: #eef1f7;
  }
  .tt-deltas-title { font-size: 10px; text-transform: uppercase; letter-spacing: 0.07em; color: #81c784; font-weight: 700; margin-bottom: 2px; }
  .tt-foot {
    background: rgba(0, 0, 0, 0.25);
    font-size: 11px;
    color: #9aa4ba;
    text-align: left;
  }
  .tt-foot-row { display: flex; justify-content: space-between; gap: 10px; }
  .tt-foot-val { color: #eef1f7; font-family: var(--mono); font-weight: 600; }
  .tt-tip { font-size: 10px; color: #81c784; margin-top: 4px; opacity: 0.9; }
  .empty { color: var(--muted); font-size: 12px; padding: 6px 0; }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <div id="statusDot" class="status-dot" title="Live stream status"></div>
      <div>
        <div id="charTitle" class="char-title">PoE 2 Companion HUD</div>
        <div id="charSub" class="char-sub">Waiting for local game state…</div>
      </div>
    </div>
    <div class="controls">
      <span id="leaguePill" class="pill gold">—</span>
      <span id="connPill" class="pill">CONNECTING</span>
      <button id="btnEval" class="btn primary" type="button">Eval Ctrl+C</button>
      <button id="btnSync" class="btn" type="button">Sync Build</button>
      <button id="btnCompact" class="btn" type="button">Compact</button>
    </div>
  </header>

  <div id="toast" class="toast"></div>

  <main class="grid">
    <section class="card" id="cardBuild">
      <div class="card-head">
        <span class="card-title">Build Vitals &amp; Resistances</span>
        <span id="resSource" class="card-meta"></span>
      </div>
      <div id="resGrid" class="res-grid"></div>
      <div id="vitalsGrid" class="vitals"></div>
      <div id="keystoneTags" class="tags"></div>
      <ul id="warningList" class="list"></ul>
    </section>

    <section class="card" id="cardSession">
      <div class="card-head">
        <span class="card-title">Live Session &amp; Map Timer</span>
        <span id="sessionMeta" class="card-meta"></span>
      </div>
      <div id="zoneBanner" class="zone-banner" style="display:none">
        <div>
          <div id="zoneName" class="zone-name">—</div>
          <div id="zoneMeta" class="zone-meta">—</div>
        </div>
        <div id="zoneClock" class="zone-clock">0:00</div>
      </div>
      <div id="sessionKpis" class="vitals"></div>
      <div id="deathBox"></div>
      <div id="runsBox"></div>
    </section>

    <section class="card span2" id="cardFeed">
      <div class="card-head">
        <span class="card-title">AI Companion Feed</span>
        <span id="feedMeta" class="card-meta">Trade2 • Eval • Craft • Res Plan</span>
      </div>
      <div id="feedBox" class="feed-list"></div>
    </section>

    <section class="card" id="cardRunes">
      <div class="card-head">
        <span class="card-title">Rune &amp; Soul Core Optimizer</span>
        <span id="runeMeta" class="card-meta"></span>
      </div>
      <ul id="runeList" class="list"></ul>
    </section>

    <section class="card" id="cardEcon">
      <div class="card-head">
        <span class="card-title">Economy &amp; Trade Whispers</span>
        <span id="econMeta" class="card-meta"></span>
      </div>
      <div id="econBox"></div>
      <div id="whisperBox" style="margin-top:10px"></div>
    </section>
  </main>
</div>

<div id="itemTooltip" class="item-tooltip" role="tooltip"></div>

<script>
(function() {
  "use strict";
  let lastState = null;
  let activeRunBaseSec = 0;
  let activeRunFetchedMs = 0;
  let isActiveRunLive = false;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); };

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return h + "h " + m + "m";
    if (m > 0) return m + ":" + String(rem).padStart(2, "0");
    return "0:" + String(rem).padStart(2, "0");
  }

  function fmtAgo(iso) {
    if (!iso) return "";
    const sec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (sec < 60) return sec + "s ago";
    if (sec < 3600) return Math.floor(sec / 60) + "m ago";
    return Math.floor(sec / 3600) + "h ago";
  }

  let toastTimer = null;
  function showToast(msg, isErr) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast show" + (isErr ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = "toast"; }, 5000);
  }

  // Compact overlay toggle
  const applyCompact = (on) => {
    document.body.classList.toggle("compact", on);
    $("btnCompact").textContent = on ? "Expand" : "Compact";
  };
  let compactMode = false;
  try { compactMode = localStorage.getItem("poe2hud_compact") === "1"; } catch {}
  applyCompact(compactMode);
  $("btnCompact").addEventListener("click", () => {
    compactMode = !compactMode;
    applyCompact(compactMode);
    try { localStorage.setItem("poe2hud_compact", compactMode ? "1" : "0"); } catch {}
  });

  async function postAction(btn, url, label) {
    btn.disabled = true;
    try {
      const res = await fetch(url, { method: "POST" });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        showToast(label + ": " + (data.error || "Failed"), true);
      } else {
        showToast(label + " updated!", false);
      }
    } catch (err) {
      showToast(label + ": " + (err.message || err), true);
    } finally {
      btn.disabled = false;
    }
  }
  $("btnEval").addEventListener("click", () => postAction($("btnEval"), "/api/evaluate-clipboard", "Eval Ctrl+C"));
  $("btnSync").addEventListener("click", () => postAction($("btnSync"), "/api/sync-clipboard", "Sync Build"));

  function renderResBar(label, val, overcap, colorVar, target) {
    const wrap = el("div", "res-item");
    const row = el("div", "res-row");
    row.appendChild(el("span", "res-label", label));
    const display = overcap > 0 ? val + "% (+" + overcap + ")" : val + "%";
    const valEl = el("span", "res-val", display);
    if (val >= target) valEl.style.color = "#81c784";
    else if (val >= target - 15) valEl.style.color = "var(--warn)";
    else valEl.style.color = "var(--bad)";
    row.appendChild(valEl);
    wrap.appendChild(row);
    const track = el("div", "bar-track");
    const fill = el("div", "bar-fill");
    const pct = Math.max(0, Math.min(100, (val / Math.max(1, target)) * 100));
    fill.style.width = pct + "%";
    fill.style.background = "var(" + colorVar + ")";
    track.appendChild(fill);
    wrap.appendChild(track);
    return wrap;
  }

  function renderKpi(label, value, cls) {
    const box = el("div", "kpi");
    box.appendChild(el("div", "kpi-k", label));
    box.appendChild(el("div", "kpi-v" + (cls ? " " + cls : ""), value));
    return box;
  }

  const tooltipEl = $("itemTooltip");
  let activeTooltip = null;

  function hideTooltip() {
    activeTooltip = null;
    tooltipEl.className = "item-tooltip";
    clear(tooltipEl);
  }

  function positionTooltip(clientX, clientY) {
    const pad = 10;
    const offset = 16;
    const rect = tooltipEl.getBoundingClientRect();
    let x = clientX + offset;
    let y = clientY + offset;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, clientX - rect.width - offset);
    }
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, clientY - rect.height - offset);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    tooltipEl.style.left = Math.round(x) + "px";
    tooltipEl.style.top = Math.round(y) + "px";
  }

  function appendModSection(mods, cls) {
    if (!mods || !mods.length) return;
    const sec = el("div", "tt-sec");
    for (const m of mods) sec.appendChild(el("div", "tt-mod " + cls, m));
    tooltipEl.appendChild(sec);
  }

  function renderTooltipContent(tt) {
    clear(tooltipEl);
    const rRaw = (tt.rarity || "NORMAL").toLowerCase();
    const rCls = rRaw === "unique" ? "rarity-unique" : rRaw === "rare" ? "rarity-rare" : rRaw === "magic" ? "rarity-magic" : "rarity-normal";

    const head = el("div", "tt-head " + rCls);
    if (tt.name && tt.name !== tt.baseType) {
      head.appendChild(el("div", "tt-name", tt.name));
      head.appendChild(el("div", "tt-base", tt.baseType));
    } else {
      head.appendChild(el("div", "tt-name", tt.baseType || tt.name || "Item"));
    }
    head.appendChild(el("div", "tt-rarity-tag", (tt.itemClass ? tt.itemClass + " • " : "") + (tt.rarity || "NORMAL")));
    tooltipEl.appendChild(head);

    const propLines = [];
    const topMeta = [];
    if (tt.ilvl !== null && tt.ilvl !== undefined) topMeta.push("iLvl " + tt.ilvl);
    if (tt.quality !== null && tt.quality !== undefined && tt.quality > 0) topMeta.push("Quality +" + tt.quality + "%");
    if (tt.sockets !== null && tt.sockets !== undefined && tt.sockets > 0) topMeta.push("Sockets " + tt.sockets);
    if (topMeta.length) propLines.push(topMeta.join(" • "));

    const m = tt.metrics;
    if (m) {
      const def = [];
      if (m.armour !== undefined) def.push("AR " + m.armour);
      if (m.evasion !== undefined) def.push("EV " + m.evasion);
      if (m.es !== undefined) def.push("ES " + m.es);
      if (m.block !== undefined) def.push("Block " + m.block + "%");
      if (m.spirit !== undefined) def.push("Spirit " + m.spirit);
      if (def.length) propLines.push(def.join(" • "));

      const off = [];
      if (m.pdps !== undefined) off.push("pDPS " + m.pdps);
      if (m.edps !== undefined) off.push("eDPS " + m.edps);
      if (m.dps !== undefined && m.dps !== m.pdps) off.push("DPS " + m.dps);
      if (m.aps !== undefined) off.push("APS " + m.aps);
      if (m.crit !== undefined) off.push("Crit " + m.crit + "%");
      if (off.length) propLines.push(off.join(" • "));
    }
    if (propLines.length) {
      const sec = el("div", "tt-sec");
      for (const line of propLines) sec.appendChild(el("div", "tt-line", line));
      tooltipEl.appendChild(sec);
    }

    const req = tt.requirements;
    if (req) {
      const reqParts = [];
      if (req.level) reqParts.push("Level " + req.level);
      if (req.str) reqParts.push(req.str + " Str");
      if (req.dex) reqParts.push(req.dex + " Dex");
      if (req.int) reqParts.push(req.int + " Int");
      if (reqParts.length) {
        const sec = el("div", "tt-sec");
        sec.appendChild(el("div", "tt-req", "Requires " + reqParts.join(", ")));
        tooltipEl.appendChild(sec);
      }
    }

    appendModSection(tt.enchants, "enchant");
    appendModSection(tt.runes, "rune");
    appendModSection(tt.implicits, "implicit");
    appendModSection(tt.fractured, "fractured");
    appendModSection(tt.desecrated, "desecrated");
    appendModSection(tt.explicits, "explicit");

    if (tt.corrupted) {
      const sec = el("div", "tt-sec");
      sec.appendChild(el("div", "tt-mod corrupted", "Corrupted"));
      tooltipEl.appendChild(sec);
    }

    if (tt.deltas && tt.deltas.length) {
      const sec = el("div", "tt-sec tt-deltas");
      sec.appendChild(el("div", "tt-deltas-title", "Build Delta"));
      sec.appendChild(el("div", "", tt.deltas.join(" | ")));
      tooltipEl.appendChild(sec);
    }

    const hasFoot = tt.price || (tt.goldFee !== null && tt.goldFee !== undefined) || tt.seller || tt.indexed;
    if (hasFoot) {
      const sec = el("div", "tt-sec tt-foot");
      const addRow = (k, v) => {
        const r = el("div", "tt-foot-row");
        r.appendChild(el("span", "", k));
        r.appendChild(el("span", "tt-foot-val", v));
        sec.appendChild(r);
      };
      if (tt.price) addRow("Price", tt.price);
      if (tt.goldFee !== null && tt.goldFee !== undefined) addRow("Gold Fee", tt.goldFee.toLocaleString("en-US"));
      if (tt.seller) addRow("Seller", tt.seller);
      if (tt.indexed) addRow("Indexed", fmtAgo(tt.indexed));
      if (tt.seller) sec.appendChild(el("div", "tt-tip", "Click Teleport ↗ to open this exact listing on Trade2"));
      tooltipEl.appendChild(sec);
    }
  }

  function showTooltip(tt, ev) {
    activeTooltip = tt;
    renderTooltipContent(tt);
    tooltipEl.className = "item-tooltip show";
    let cx = 24;
    let cy = 24;
    if (ev && typeof ev.clientX === "number" && typeof ev.clientY === "number" && (ev.clientX || ev.clientY)) {
      cx = ev.clientX;
      cy = ev.clientY;
    } else if (ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect) {
      const r = ev.currentTarget.getBoundingClientRect();
      cx = r.left + 16;
      cy = r.bottom;
    }
    positionTooltip(cx, cy);
  }

  window.addEventListener("scroll", hideTooltip, { passive: true });
  document.addEventListener("focusout", (ev) => {
    if (!ev.relatedTarget || !ev.relatedTarget.classList || !ev.relatedTarget.classList.contains("has-tooltip")) {
      hideTooltip();
    }
  });

  function render(state) {
    hideTooltip();
    lastState = state;
    $("leaguePill").textContent = state.league || "—";

    if (state.activeCharacter) {
      const c = state.activeCharacter;
      const asc = c.ascendancy ? " / " + c.ascendancy : "";
      $("charTitle").textContent = c.name + " • " + c.className + asc + " Lv " + c.level;
      $("charSub").textContent = "Source: " + c.source + " • Synced " + fmtAgo(c.syncedAt) +
        (state.clientRunning ? " • Client ACTIVE" : " • Client idle");
    } else {
      $("charTitle").textContent = "PoE 2 Companion HUD";
      $("charSub").textContent = "No active build synced yet";
    }

    const dot = $("statusDot");
    dot.className = "status-dot " + (state.clientRunning ? "live" : "live");

    // Resistances & Vitals
    const resGrid = $("resGrid");
    clear(resGrid);
    if (state.resistances) {
      const r = state.resistances;
      $("resSource").textContent = r.source === "snapshot" ? "in-game snapshot" : "items only";
      resGrid.appendChild(renderResBar("Fire", r.fire, r.overcaps.fire, "--fire", 75));
      resGrid.appendChild(renderResBar("Cold", r.cold, r.overcaps.cold, "--cold", 75));
      resGrid.appendChild(renderResBar("Lightning", r.lightning, r.overcaps.lightning, "--light", 75));
      resGrid.appendChild(renderResBar("Chaos", r.chaos, r.overcaps.chaos, "--chaos", 75));
    } else {
      $("resSource").textContent = "";
      resGrid.appendChild(el("div", "empty", "Sync a build to display resistances."));
    }

    const vitalsGrid = $("vitalsGrid");
    clear(vitalsGrid);
    if (state.vitals) {
      const v = state.vitals;
      if (v.life !== undefined) vitalsGrid.appendChild(renderKpi("Life", v.life));
      if (v.es !== undefined && v.es > 0) vitalsGrid.appendChild(renderKpi("Energy Shield", v.es));
      if (v.mana !== undefined) vitalsGrid.appendChild(renderKpi("Mana", v.mana));
      if (v.spiritTotal !== undefined) {
        vitalsGrid.appendChild(renderKpi("Spirit", (v.spiritFree ?? "?") + "/" + v.spiritTotal));
      }
      if (v.dps !== undefined) vitalsGrid.appendChild(renderKpi("Snapshot DPS", Math.round(v.dps).toLocaleString("en-US"), "ok"));
      if (v.str !== undefined && v.reqStr !== undefined) {
        const spare = v.str - v.reqStr;
        vitalsGrid.appendChild(renderKpi("Str / Req", v.str + "/" + v.reqStr, spare < 0 ? "bad" : spare <= 10 ? "warn" : ""));
      }
      if (v.dex !== undefined && v.reqDex !== undefined) {
        const spare = v.dex - v.reqDex;
        vitalsGrid.appendChild(renderKpi("Dex / Req", v.dex + "/" + v.reqDex, spare < 0 ? "bad" : spare <= 10 ? "warn" : ""));
      }
      if (v.int !== undefined && v.reqInt !== undefined) {
        const spare = v.int - v.reqInt;
        vitalsGrid.appendChild(renderKpi("Int / Req", v.int + "/" + v.reqInt, spare < 0 ? "bad" : spare <= 10 ? "warn" : ""));
      }
    }

    const ksBox = $("keystoneTags");
    clear(ksBox);
    for (const ks of state.keystones || []) {
      ksBox.appendChild(el("span", "pill gold", "Keystone: " + ks));
    }

    const warnList = $("warningList");
    clear(warnList);
    for (const w of (state.warnings || []).slice(0, 4)) {
      warnList.appendChild(el("li", "warn-item", w));
    }

    // Session & Live Timer
    const sess = state.session;
    const sessKpis = $("sessionKpis");
    const deathBox = $("deathBox");
    const runsBox = $("runsBox");
    clear(sessKpis); clear(deathBox); clear(runsBox);
    if (sess && sess.ok) {
      $("sessionMeta").textContent = state.logUpdatedSecAgo !== null ? "log " + state.logUpdatedSecAgo + "s ago" : "";
      const latestRun = sess.recentRuns && sess.recentRuns.length ? sess.recentRuns[sess.recentRuns.length - 1] : null;
      if (latestRun) {
        $("zoneBanner").style.display = "flex";
        $("zoneName").textContent = latestRun.name + (latestRun.areaLevel ? " • Lv " + latestRun.areaLevel : "");
        $("zoneMeta").textContent = latestRun.category.toUpperCase() + (latestRun.endedAt === null ? " • ACTIVE" : " • LAST ZONE");
        activeRunBaseSec = latestRun.durationSec || 0;
        activeRunFetchedMs = Date.now();
        isActiveRunLive = latestRun.endedAt === null;
        $("zoneClock").textContent = fmtDur(activeRunBaseSec);
      } else {
        $("zoneBanner").style.display = "none";
        isActiveRunLive = false;
      }

      sessKpis.appendChild(renderKpi("Maps Run", sess.mapsRun));
      sessKpis.appendChild(renderKpi("Avg Map", sess.averageMapDurationSec !== null ? fmtDur(sess.averageMapDurationSec) : "—"));
      sessKpis.appendChild(renderKpi("Hideout %", sess.hideoutPercent + "%", sess.hideoutPercent > 45 ? "warn" : ""));
      sessKpis.appendChild(renderKpi("Combat Time", fmtDur(sess.combatDurationSec)));
      sessKpis.appendChild(renderKpi("Deaths", sess.totalDeaths, sess.totalDeaths > 0 ? "bad" : "ok"));
      sessKpis.appendChild(renderKpi("Level-ups", (sess.levelUps || []).length));

      if (sess.deathProfile && sess.deathProfile.totalDeaths > 0) {
        const ul = el("ul", "list");
        ul.style.marginBottom = "8px";
        const li = el("li", "bad-item", "Deadliest: " + (sess.deathProfile.deadliestZone || "?") +
          (sess.deathProfile.highestDeathAreaLevel ? " (highest Lv " + sess.deathProfile.highestDeathAreaLevel + ")" : ""));
        ul.appendChild(li);
        for (const h of sess.deathProfile.buildRiskHints || []) {
          ul.appendChild(el("li", "warn-item", h));
        }
        deathBox.appendChild(ul);
      }

      const recent = (sess.recentRuns || []).slice(-6).reverse();
      if (recent.length > 0) {
        const tbl = el("table", "mini");
        const thead = el("thead");
        const htr = el("tr");
        htr.appendChild(el("th", "", "Zone"));
        htr.appendChild(el("th", "num hide-compact", "Lv"));
        htr.appendChild(el("th", "hide-compact", "Type"));
        htr.appendChild(el("th", "num", "Time"));
        htr.appendChild(el("th", "num", "Deaths"));
        thead.appendChild(htr);
        tbl.appendChild(thead);
        const tbody = el("tbody");
        for (const r of recent) {
          const tr = el("tr");
          tr.appendChild(el("td", "", r.name + (r.endedAt === null ? " *" : "")));
          tr.appendChild(el("td", "num hide-compact", r.areaLevel ?? "—"));
          tr.appendChild(el("td", "hide-compact", r.category));
          tr.appendChild(el("td", "num", fmtDur(r.durationSec)));
          tr.appendChild(el("td", "num", r.deaths));
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        runsBox.appendChild(tbl);
      }
    } else {
      $("zoneBanner").style.display = "none";
      $("sessionMeta").textContent = "no log";
      runsBox.appendChild(el("div", "empty", (sess && sess.error) || "Client log unavailable."));
    }

    // AI Companion Feed
    const feedBox = $("feedBox");
    clear(feedBox);
    const feed = state.feed || [];
    if (feed.length === 0) {
      feedBox.appendChild(el("div", "empty",
        "No live cards yet. Run find_upgrades, plan_resistance_fix, evaluate_clipboard_item, or estimate_craft_vs_buy (or click Eval Ctrl+C above)."));
    } else {
      for (const f of feed) {
        const fc = el("div", "feed-card");
        const top = el("div", "feed-top");
        const left = el("div");
        left.appendChild(el("div", "feed-title", f.title));
        left.appendChild(el("div", "feed-sub", (f.subtitle ? f.subtitle + " • " : "") + fmtAgo(f.timestamp)));
        top.appendChild(left);
        if (f.tradeUrl) {
          const a = el("a", "trade-link", "Open Trade2 ↗");
          a.href = f.tradeUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          top.appendChild(a);
        }
        fc.appendChild(top);
        if (f.verdict) fc.appendChild(el("div", "feed-verdict", f.verdict));
        if (f.items && f.items.length) {
          const list = el("div", "feed-items");
          for (const it of f.items) {
            const row = el("div", "feed-item");
            const head = el("div", "feed-item-head");
            const labelEl = el("span", "feed-item-label", it.label);
            if (it.tooltip) labelEl.appendChild(el("span", "tt-hint", "ⓘ"));
            head.appendChild(labelEl);
            const right = el("div", "controls");
            if (it.badge) right.appendChild(el("span", "pill gold", it.badge));
            if (it.price) right.appendChild(el("span", "pill ok", it.price));
            if (it.teleportUrl) {
              const tp = el("a", "teleport-link", "Teleport ↗");
              tp.href = it.teleportUrl;
              tp.target = "_blank";
              tp.rel = "noopener noreferrer";
              tp.title = "Opens this exact listing on official Trade2 — click Travel to Hideout there";
              right.appendChild(tp);
            } else if (it.tradeUrl && it.tradeUrl !== f.tradeUrl) {
              const a = el("a", "trade-link", "Trade2 ↗");
              a.href = it.tradeUrl;
              a.target = "_blank";
              a.rel = "noopener noreferrer";
              right.appendChild(a);
            }
            head.appendChild(right);
            row.appendChild(head);
            if (it.details) row.appendChild(el("div", "feed-item-details", it.details));
            if (it.tooltip) {
              row.classList.add("has-tooltip");
              row.tabIndex = 0;
              row.addEventListener("mouseenter", (ev) => showTooltip(it.tooltip, ev));
              row.addEventListener("mousemove", (ev) => {
                if (activeTooltip === it.tooltip) positionTooltip(ev.clientX, ev.clientY);
              });
              row.addEventListener("mouseleave", hideTooltip);
              row.addEventListener("focus", (ev) => showTooltip(it.tooltip, ev));
              row.addEventListener("blur", hideTooltip);
            }
            list.appendChild(row);
          }
          fc.appendChild(list);
        }
        if (f.warnings && f.warnings.length) {
          const ul = el("ul", "list");
          ul.style.marginTop = "6px";
          for (const w of f.warnings.slice(0, 2)) ul.appendChild(el("li", "warn-item", w));
          fc.appendChild(ul);
        }
        feedBox.appendChild(fc);
      }
    }

    // Runes Card
    const runeList = $("runeList");
    clear(runeList);
    if (state.runes && state.runes.ok) {
      const pr = state.runes.projectedResistances;
      $("runeMeta").textContent = "after: F " + pr.fire + " / C " + pr.cold + " / L " + pr.lightning;
      if (state.runes.recommendations.length === 0) {
        runeList.appendChild(el("li", "", "All detected Runes & Soul Cores look solid."));
      } else {
        for (const r of state.runes.recommendations.slice(0, 5)) {
          const swap = r.currentRune ? r.currentRune + " → " + r.suggestedRune : "Socket " + r.suggestedRune;
          runeList.appendChild(el("li", "rune-item", r.slot + ": " + swap + " — " + r.reason));
        }
      }
    } else {
      $("runeMeta").textContent = "";
      runeList.appendChild(el("li", "", "Sync a build to analyze socketed Runes."));
    }

    // Economy & Trade Whispers
    const econBox = $("econBox");
    const whisperBox = $("whisperBox");
    clear(econBox); clear(whisperBox);
    if (state.economy) {
      $("econMeta").textContent = state.economy.source;
      const g = el("div", "vitals");
      g.style.gridTemplateColumns = "repeat(2, minmax(0, 1fr))";
      g.appendChild(renderKpi("1 Divine in Exalted", state.economy.exaltedPerDivine ?? "—", "ok"));
      g.appendChild(renderKpi("1 Divine in Chaos", state.economy.chaosPerDivine ?? "—"));
      econBox.appendChild(g);
    } else {
      $("econMeta").textContent = "cache empty";
      econBox.appendChild(el("div", "empty", "Run snapshot once to populate economy cache."));
    }

    if (sess && sess.ok && sess.tradeSummary && sess.tradeSummary.totalTradeWhispers > 0) {
      const ts = sess.tradeSummary;
      whisperBox.appendChild(el("div", "char-sub",
        "Trade whispers: " + ts.incomingCount + " in / " + ts.outgoingCount + " out"));
      const ul = el("ul", "list");
      ul.style.marginTop = "6px";
      for (const t of ts.recentTrades.slice(-5).reverse()) {
        const p = t.priceAmount !== null && t.priceCurrency ? " (" + t.priceAmount + " " + t.priceCurrency + ")" : "";
        ul.appendChild(el("li", "", t.direction.toUpperCase() + " " + t.player + ": " + t.item + p));
      }
      whisperBox.appendChild(ul);
    } else {
      whisperBox.appendChild(el("div", "empty", "No trade whispers in current log tail."));
    }
  }

  // Live 1s ticking timer for active zone
  setInterval(() => {
    if (!isActiveRunLive || !activeRunFetchedMs) return;
    const elapsed = activeRunBaseSec + Math.floor((Date.now() - activeRunFetchedMs) / 1000);
    $("zoneClock").textContent = fmtDur(elapsed);
  }, 1000);

  // Connect Server-Sent Events
  function connectSse() {
    const connPill = $("connPill");
    const es = new EventSource("/events");
    es.addEventListener("state", (ev) => {
      connPill.textContent = "LIVE";
      connPill.className = "pill ok";
      try {
        render(JSON.parse(ev.data));
      } catch {}
    });
    es.onerror = () => {
      connPill.textContent = "RECONNECTING";
      connPill.className = "pill warn";
      $("statusDot").className = "status-dot reconnecting";
    };
  }
  connectSse();
})();
</script>
</body>
</html>`;
}
