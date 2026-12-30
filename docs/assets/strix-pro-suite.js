/* StrixCharts Pro Suite:
 * 1. Kill Zone Indicator (Tokyo, London, NY — editable hours in TSİ/UTC, persisted in localStorage)
 * 2. Multi-Exchange Liquidation Heatmap (5 live public exchange WebSockets + OI-estimated leverage pools)
 * 3. Live Funding Rate Toolbar Pill (per symbol, live countdown + 8-settlement history popover)
 * 4. Binance Smart Signal Mini-Card (Smart Money & Whale counts, profitable %, Avg Entry lines on chart)
 */
(function () {
  "use strict";

  // ------------------------------------------------------------------ shared helpers
  function apiBase() {
    var chosen = null;
    try {
      var q = new URLSearchParams(location.search).get("api");
      if (q !== null) {
        if (q.trim() === "") localStorage.removeItem("strix-api-base");
        else localStorage.setItem("strix-api-base", q.trim());
      }
      var saved = localStorage.getItem("strix-api-base");
      if (saved) chosen = saved;
    } catch (e) {}
    if (!chosen && typeof window.STRIX_API_BASE === "string" && window.STRIX_API_BASE) chosen = window.STRIX_API_BASE;
    var base = chosen !== null ? chosen : (location.hostname.endsWith(".github.io") ? "https://130-61-29-131.sslip.io/strixcharts-api" : "");
    return String(base).replace(/\/+$/, "");
  }
  function apiUrl(p) { return apiBase() + p; }
  var FALLBACK_MARKET_BASE = "https://130-61-29-131.sslip.io/strixcharts-api";
  async function marketFetch(path) {
    var primary = apiUrl(path);
    try {
      var r = await fetch(primary);
      if (r.ok) return r;
    } catch (e) {}
    if (!primary.startsWith(FALLBACK_MARKET_BASE)) {
      return fetch(FALLBACK_MARKET_BASE + path);
    }
    throw new Error("Market API unavailable");
  }
  function of() { return window.orderflow || null; }
  function getCandles() { var o = of(); return o && o.candles && o.candles.t && o.candles.t.length ? o.candles : null; }
  function getSymbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value.toUpperCase();
    return (new URLSearchParams(location.search).get("symbol") || "BTCUSDT").toUpperCase();
  }
  function baseAsset(sym) {
    return sym.replace(/USDT$|BUSD$|USDC$|USD$/i, "") || "BTC";
  }
  function replayNow() {
    var o = of();
    if (o && o.replay && typeof o.replay.now === "number" && o.replay.now > 0) return Math.floor(o.replay.now);
    return null;
  }
  function fmtUsd(v) {
    if (!isFinite(v) || v <= 0) return "$0";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }
  function fmtPrice(v) {
    if (!isFinite(v) || v <= 0) return "—";
    if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    if (v >= 1) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    return v.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 6 });
  }
  function syncCanvas(cvs, chartEl) {
    var w = chartEl.clientWidth, h = chartEl.clientHeight;
    if (!w || !h) return null;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cvs.width !== pw || cvs.height !== ph) {
      cvs.width = pw; cvs.height = ph;
      cvs.style.width = w + "px"; cvs.style.height = h + "px";
    }
    var ctx = cvs.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function hexToRgba(hex, a) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return "rgba(56,189,248," + a + ")";
    var n = parseInt(m[1], 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")";
  }
  function placePop(pop, anchor) {
    if (!pop || !anchor || pop.classList.contains("hidden")) return;
    var r = anchor.getBoundingClientRect();
    var pw = pop.offsetWidth || 280;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.left)) + "px";
    pop.style.top = (r.bottom + 6) + "px";
  }

  // ================================================================== 1. KILL ZONE
  var KZ_LS = "strix.killzone.v1";
  var KZ_DEFAULTS = {
    on: false,
    tzOffset: 3, // default TSİ (UTC+3) for Istanbul; user can toggle UTC (0)
    opacity: 0.11,
    sessions: [
      { id: "tokyo",  name: "Tokyo",  enabled: true, startUtc: 0,   endUtc: 540, color: "#38bdf8" }, // 00:00-09:00 UTC (03:00-12:00 TSİ)
      { id: "london", name: "London", enabled: true, startUtc: 420, endUtc: 600, color: "#f59e0b" }, // 07:00-10:00 UTC (10:00-13:00 TSİ)
      { id: "ny",     name: "NY",     enabled: true, startUtc: 720, endUtc: 900, color: "#a855f7" }  // 12:00-15:00 UTC (15:00-18:00 TSİ)
    ]
  };
  var kzCfg = loadKz();
  var kzBtn = null, kzCaret = null, kzPop = null, kzCanvas = null;

  function cloneDefaults() { return JSON.parse(JSON.stringify(KZ_DEFAULTS)); }
  function loadKz() {
    try {
      var raw = JSON.parse(localStorage.getItem(KZ_LS) || "null");
      if (raw && Array.isArray(raw.sessions) && raw.sessions.length === 3) return raw;
    } catch (e) {}
    return cloneDefaults();
  }
  function saveKz() { try { localStorage.setItem(KZ_LS, JSON.stringify(kzCfg)); } catch (e) {} }
  function minsToHHMM(mins) {
    var m = ((Math.round(mins) % 1440) + 1440) % 1440;
    var hh = Math.floor(m / 60), mm = m % 60;
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
  }
  function hhmmToMins(str) {
    var p = String(str || "00:00").split(":");
    return ((parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0)) % 1440;
  }
  function utcToDisplay(u) { return ((u + kzCfg.tzOffset * 60) % 1440 + 1440) % 1440; }
  function displayToUtc(d) { return ((d - kzCfg.tzOffset * 60) % 1440 + 1440) % 1440; }

  function renderKzPop() {
    if (!kzPop) return;
    var tzLabel = kzCfg.tzOffset === 3 ? "TSİ (UTC+3)" : "UTC";
    var html =
      "<div class='stx-pop-head'><span>Kill Zone · Seans Saatleri</span>" +
      "<button type='button' class='stx-pop-close' data-kz-close>✕</button></div>" +
      "<div class='stx-row'><span class='stx-muted'>Saat dilimi</span>" +
      "<div class='stx-seg'>" +
      "<button type='button' data-kz-tz='3' class='" + (kzCfg.tzOffset === 3 ? "active" : "") + "'>TSİ (UTC+3)</button>" +
      "<button type='button' data-kz-tz='0' class='" + (kzCfg.tzOffset === 0 ? "active" : "") + "'>UTC</button>" +
      "</div></div>";
    for (var i = 0; i < kzCfg.sessions.length; i++) {
      var s = kzCfg.sessions[i];
      html +=
        "<div class='stx-kz-item' data-kz-idx='" + i + "'>" +
        "<div class='stx-kz-top'>" +
        "<label><input type='checkbox' data-kz-en " + (s.enabled ? "checked" : "") + "> " + s.name + "</label>" +
        "<input type='color' data-kz-col value='" + s.color + "' title='Renk'>" +
        "</div>" +
        "<div class='stx-kz-times'>" +
        "<input type='time' data-kz-start value='" + minsToHHMM(utcToDisplay(s.startUtc)) + "'>" +
        "<span class='stx-muted'>→</span>" +
        "<input type='time' data-kz-end value='" + minsToHHMM(utcToDisplay(s.endUtc)) + "'>" +
        "<span class='stx-muted' style='margin-left:auto'>" + tzLabel + "</span>" +
        "</div></div>";
    }
    html +=
      "<div class='stx-row'><span class='stx-muted'>Şeffaflık</span>" +
      "<input type='range' data-kz-op min='0.04' max='0.28' step='0.01' value='" + kzCfg.opacity + "' style='width:120px;accent-color:#38bdf8'>" +
      "<span class='stx-muted'>" + Math.round(kzCfg.opacity * 100) + "%</span></div>" +
      "<div class='stx-kz-foot'>" +
      "<span class='stx-muted'>Saatleri istediğin gibi değiştir</span>" +
      "<button type='button' class='btn' data-kz-reset style='padding:2px 8px;font-size:11px'>Varsayılana Dön</button>" +
      "</div>";
    kzPop.innerHTML = html;

    kzPop.querySelector("[data-kz-close]").addEventListener("click", function () { kzPop.classList.add("hidden"); });
    kzPop.querySelectorAll("[data-kz-tz]").forEach(function (b) {
      b.addEventListener("click", function () {
        kzCfg.tzOffset = Number(b.getAttribute("data-kz-tz")) || 0;
        saveKz(); renderKzPop();
      });
    });
    kzPop.querySelectorAll(".stx-kz-item").forEach(function (row) {
      var idx = Number(row.getAttribute("data-kz-idx"));
      row.querySelector("[data-kz-en]").addEventListener("change", function (e) {
        kzCfg.sessions[idx].enabled = !!e.target.checked; saveKz();
      });
      row.querySelector("[data-kz-col]").addEventListener("input", function (e) {
        kzCfg.sessions[idx].color = e.target.value; saveKz();
      });
      row.querySelector("[data-kz-start]").addEventListener("change", function (e) {
        kzCfg.sessions[idx].startUtc = displayToUtc(hhmmToMins(e.target.value)); saveKz();
      });
      row.querySelector("[data-kz-end]").addEventListener("change", function (e) {
        kzCfg.sessions[idx].endUtc = displayToUtc(hhmmToMins(e.target.value)); saveKz();
      });
    });
    kzPop.querySelector("[data-kz-op]").addEventListener("input", function (e) {
      kzCfg.opacity = Number(e.target.value) || 0.11;
      saveKz();
      var sp = e.target.nextElementSibling;
      if (sp) sp.textContent = Math.round(kzCfg.opacity * 100) + "%";
    });
    kzPop.querySelector("[data-kz-reset]").addEventListener("click", function () {
      var keepOn = kzCfg.on;
      kzCfg = cloneDefaults();
      kzCfg.on = keepOn;
      saveKz(); renderKzPop();
    });
  }

  function inSession(utcMin, startM, endM) {
    if (startM === endM) return false;
    if (startM < endM) return utcMin >= startM && utcMin < endM;
    return utcMin >= startM || utcMin < endM; // overnight wrap
  }

  function drawKillZones() {
    if (!kzCfg.on || !kzCanvas) return;
    var o = of(), c = getCandles(), chartEl = document.getElementById("chart");
    if (!o || !o.chart || !c || !chartEl) return;
    var sc = syncCanvas(kzCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = o.chart.timeScale();
    var rightEdge = w - 64;
    var rn = replayNow();
    var n = c.t.length;
    if (rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    if (n < 2) return;

    // Estimate half bar width in pixels for clean edges
    var stepPx = 4;
    for (var k = Math.max(1, n - 30); k < n; k++) {
      var xa = ts.timeToCoordinate(c.t[k - 1]), xb = ts.timeToCoordinate(c.t[k]);
      if (xa != null && xb != null && xb > xa) { stepPx = Math.max(2, (xb - xa) * 0.5); break; }
    }

    ctx.font = "700 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "top";

    for (var si = 0; si < kzCfg.sessions.length; si++) {
      var s = kzCfg.sessions[si];
      if (!s.enabled) continue;
      var fill = hexToRgba(s.color, kzCfg.opacity);
      var edge = hexToRgba(s.color, Math.min(0.65, kzCfg.opacity * 3.5));
      var runStart = null, runEnd = null;

      function flushBand() {
        if (runStart == null || runEnd == null) return;
        var x0 = Math.max(0, runStart - stepPx);
        var x1 = Math.min(rightEdge, runEnd + stepPx);
        if (x1 > x0 + 2) {
          ctx.fillStyle = fill;
          ctx.fillRect(x0, 0, x1 - x0, h - 22);
          ctx.strokeStyle = edge;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x0) + 0.5, 0); ctx.lineTo(Math.round(x0) + 0.5, h - 22);
          ctx.stroke();
          // Top session pill label
          var lbl = s.name;
          var tw = ctx.measureText(lbl).width;
          if (x1 - x0 >= tw + 10) {
            var ly = 6 + si * 18;
            ctx.fillStyle = hexToRgba(s.color, 0.22);
            ctx.fillRect(x0 + 4, ly, tw + 10, 15);
            ctx.fillStyle = s.color;
            ctx.fillText(lbl, x0 + 9, ly + 2.5);
          }
        }
        runStart = null; runEnd = null;
      }

      for (var i = 0; i < n; i++) {
        var x = ts.timeToCoordinate(c.t[i]);
        if (x == null || x < -40 || x > rightEdge + 40) { flushBand(); continue; }
        var utcMin = Math.floor((c.t[i] % 86400) / 60);
        if (inSession(utcMin, s.startUtc, s.endUtc)) {
          if (runStart == null) runStart = x;
          runEnd = x;
        } else {
          flushBand();
        }
      }
      flushBand();
    }
  }

  // ================================================================== 2. LIVE FUNDING RATE
  var frPill = null, frPop = null;
  var frData = null, frSym = "", frLastFetch = 0;

  async function fetchFunding(force) {
    var sym = getSymbol();
    var now = Date.now();
    if (!force && sym === frSym && now - frLastFetch < 28000) return;
    frSym = sym;
    frLastFetch = now;
    try {
      var r = await marketFetch("/api/market/funding?symbol=" + encodeURIComponent(sym));
      if (!r.ok) throw new Error("HTTP " + r.status);
      var d = await r.json();
      if (d && d.symbol === sym && getSymbol() === sym) {
        frData = d;
        updateFrPill();
        if (frPop && !frPop.classList.contains("hidden")) renderFrPop();
      }
    } catch (e) {
      if (frPill && !frData) frPill.textContent = "FR: —";
    }
  }

  function fmtCountdown(targetMs) {
    var diff = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
    var hh = Math.floor(diff / 3600);
    var mm = Math.floor((diff % 3600) / 60);
    var ss = diff % 60;
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm + ":" + (ss < 10 ? "0" : "") + ss;
  }

  function updateFrPill() {
    if (!frPill) return;
    if (!frData) { frPill.textContent = "FR: yükleniyor…"; return; }
    var pct = frData.lastFundingRate * 100;
    var sign = pct >= 0 ? "+" : "";
    var cd = frData.nextFundingTime ? fmtCountdown(frData.nextFundingTime) : "--:--:--";
    frPill.classList.remove("fr-neg", "fr-high", "fr-warm");
    if (pct < 0) frPill.classList.add("fr-neg");
    else if (pct >= 0.03) frPill.classList.add("fr-high");
    else if (pct >= 0.015) frPill.classList.add("fr-warm");
    frPill.innerHTML =
      "<span>FR: " + sign + pct.toFixed(4) + "%</span>" +
      "<span class='fr-sep'>·</span>" +
      "<span class='fr-cd'>" + cd + "</span>";
    frPill.title = frData.symbol + " Canlı Funding Rate (Binance Futures) — geçmiş için tıkla";
  }

  function renderFrPop() {
    if (!frPop) return;
    if (!frData) {
      frPop.innerHTML = "<div class='stx-pop-head'><span>Funding Rate</span><button class='stx-pop-close' data-fr-close>✕</button></div><div class='stx-muted'>Yükleniyor…</div>";
      frPop.querySelector("[data-fr-close]").onclick = function () { frPop.classList.add("hidden"); };
      return;
    }
    var pct = frData.lastFundingRate * 100;
    var ann = pct * 3 * 365;
    var nextTsi = frData.nextFundingTime
      ? new Date(frData.nextFundingTime + 3 * 3600 * 1000).toISOString().slice(11, 16) + " TSİ"
      : "—";
    var histHtml = "";
    var hist = (frData.history || []).slice().reverse();
    for (var i = 0; i < hist.length; i++) {
      var h = hist[i];
      var hp = h.fundingRate * 100;
      var col = hp < 0 ? "#34d399" : (hp >= 0.03 ? "#fb7185" : "#cbd5e1");
      var dt = new Date(h.fundingTime + 3 * 3600 * 1000).toISOString().slice(5, 16).replace("T", " ") + " TSİ";
      histHtml += "<div class='stx-fr-hrow'><span>" + dt + "</span><b style='color:" + col + "'>" + (hp >= 0 ? "+" : "") + hp.toFixed(4) + "%</b></div>";
    }
    frPop.innerHTML =
      "<div class='stx-pop-head'><span>" + frData.symbol + " · Funding Rate</span>" +
      "<button type='button' class='stx-pop-close' data-fr-close>✕</button></div>" +
      "<div class='stx-fr-grid'>" +
      "<div><span class='stx-muted'>Anlık FR</span><b>" + (pct >= 0 ? "+" : "") + pct.toFixed(4) + "%</b></div>" +
      "<div><span class='stx-muted'>Yıllık</span><b>" + (ann >= 0 ? "+" : "") + ann.toFixed(1) + "%</b></div>" +
      "<div><span class='stx-muted'>Mark</span><b>" + fmtPrice(frData.markPrice) + "</b></div>" +
      "<div><span class='stx-muted'>Sonraki</span><b>" + nextTsi + "</b></div>" +
      "</div>" +
      "<div class='stx-fr-hist'><div class='stx-muted' style='margin-bottom:2px'>Son 8 Ödeme (Binance Futures)</div>" +
      (histHtml || "<div class='stx-muted'>Geçmiş yok</div>") + "</div>";
    frPop.querySelector("[data-fr-close]").onclick = function () { frPop.classList.add("hidden"); };
  }

  // ================================================================== 3. MULTI-EXCHANGE LIQ HEATMAP + TOUCH ALARMS
  var LIQ_LS = "strix.liq.v1";
  var liqCfg = {
    on: false,
    showEst: true,
    showLive: true,
    alarmInApp: true,
    alarmTg: true,
    alarmTolPct: 0.15,
    alarmCooldownMin: 5
  };
  try {
    var savedL = JSON.parse(localStorage.getItem(LIQ_LS) || "null");
    if (savedL) {
      liqCfg.on = !!savedL.on;
      if (typeof savedL.showEst === "boolean") liqCfg.showEst = savedL.showEst;
      if (typeof savedL.showLive === "boolean") liqCfg.showLive = savedL.showLive;
      if (typeof savedL.alarmInApp === "boolean") liqCfg.alarmInApp = savedL.alarmInApp;
      if (typeof savedL.alarmTg === "boolean") liqCfg.alarmTg = savedL.alarmTg;
      if (isFinite(Number(savedL.alarmTolPct)) && Number(savedL.alarmTolPct) >= 0.02) liqCfg.alarmTolPct = Number(savedL.alarmTolPct);
      if (isFinite(Number(savedL.alarmCooldownMin)) && Number(savedL.alarmCooldownMin) >= 1) liqCfg.alarmCooldownMin = Number(savedL.alarmCooldownMin);
    }
  } catch (e) {}
  function saveLiq() { try { localStorage.setItem(LIQ_LS, JSON.stringify(liqCfg)); } catch (e) {} }

  var liqBtn = null, liqCaret = null, liqPop = null, liqCanvas = null;
  var liqSym = "", oiData = null, oiLastFetch = 0;
  var liveBuckets = {}; // priceBucket -> { longUsd, shortUsd, count, lastTs }
  var liveEventsCount = 0, liveTotalUsd = 0;
  var wsSockets = {}; // name -> WebSocket
  var wsConnected = {}; // name -> boolean
  var liqLastZones = { symbol: "", curPrice: 0, updatedAt: 0, shortZone: null, longZone: null };
  var liqAlarmCooldowns = {}; // key -> timestamp ms
  var liqAlarmLastMsg = "";
  var liqAlarmLastTone = "";
  var liqToastEl = null, liqToastTimer = null;

  // --- Shared Live-Mode, Audio & Telegram Helpers ---
  function isLiveMode() {
    if (replayNow() !== null) return false;
    var rpLive = document.getElementById("rp-live");
    if (rpLive && rpLive.classList.contains("active")) return true;
    var lvBar = document.getElementById("live-bar");
    if (lvBar && !lvBar.classList.contains("hidden")) return true;
    return false;
  }

  function getActiveTf() {
    var act = document.querySelector("#timeframes .btn.active, #timeframes button.active");
    if (act && act.textContent) return act.textContent.trim();
    return (new URLSearchParams(location.search).get("tf") || "5m");
  }

  function nowTsiClock() {
    return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(11, 19) + " TSİ";
  }

  function readTgConfig() {
    try {
      var raw = localStorage.getItem("strix_tg_config_v1");
      if (!raw) return { enabled: false, token: "", chatId: "", cooldownMin: 5 };
      var j = JSON.parse(raw);
      return {
        enabled: !!j.enabled,
        token: String(j.token || "").trim(),
        chatId: String(j.chatId || "").trim(),
        cooldownMin: Number(j.cooldownMin) || 5
      };
    } catch (e) {
      return { enabled: false, token: "", chatId: "", cooldownMin: 5 };
    }
  }

  async function sendTgAlert(text) {
    var cfg = readTgConfig();
    var t = cfg.token.replace(/\s+/g, "").replace(/^bot/i, "");
    var c = cfg.chatId.replace(/\s+/g, "");
    if (!t || !c) {
      return { ok: false, missing: true, error: "TG Mesaj ayarında Bot Token / Chat ID eksik" };
    }
    var proxyErr = "";
    try {
      var resp = await fetch(apiUrl("/api/telegram"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: t, chat_id: c, text: text })
      });
      if (resp.status !== 404) {
        var data = await resp.json().catch(function () { return {}; });
        if (resp.ok && data.ok) return { ok: true };
        proxyErr = data.detail || data.description || ("HTTP " + resp.status);
        if (resp.status === 400) return { ok: false, error: proxyErr };
      }
    } catch (e) {
      proxyErr = e && e.message ? e.message : String(e);
    }
    try {
      var direct = await fetch("https://api.telegram.org/bot" + t + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: c, text: text, disable_web_page_preview: true })
      });
      var d2 = await direct.json().catch(function () { return {}; });
      if (direct.ok && d2.ok) return { ok: true };
      var desc = String(d2.description || ("HTTP " + direct.status));
      if (/chat not found|bot can't initiate/i.test(desc)) desc += " (Botuna /start yazmalısın)";
      return { ok: false, error: desc };
    } catch (e2) {
      return { ok: false, error: proxyErr || (e2 && e2.message ? e2.message : String(e2)) };
    }
  }

  var audioCtx = null;
  function unlockAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
    } catch (e) {}
  }
  document.addEventListener("pointerdown", unlockAudio, { passive: true });
  document.addEventListener("keydown", unlockAudio, { passive: true });

  function playAlarmChime(kind) {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      var freqs = kind === "long" ? [587.33, 880.0] : [880.0, 659.25];
      for (var i = 0; i < freqs.length; i++) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freqs[i], now + i * 0.14);
        gain.gain.setValueAtTime(0.0001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.32);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + i * 0.14);
        osc.stop(now + i * 0.14 + 0.34);
      }
    } catch (e) {}
  }

  function showLiqToast(kind, title, sub) {
    if (!liqToastEl) {
      liqToastEl = document.createElement("div");
      liqToastEl.id = "stx-liq-toast";
      liqToastEl.className = "stx-liq-toast hidden";
      liqToastEl.innerHTML =
        "<div class='stx-liq-toast-body'>" +
        "<div class='stx-liq-toast-title' data-t-title></div>" +
        "<div class='stx-liq-toast-sub' data-t-sub></div>" +
        "</div>" +
        "<button type='button' class='stx-pop-close' data-t-close title='Kapat'>✕</button>";
      document.body.appendChild(liqToastEl);
      liqToastEl.querySelector("[data-t-close]").addEventListener("click", function () {
        liqToastEl.classList.add("hidden");
      });
    }
    var _hdrT = document.querySelector("header.toolbar");
    var _topT = (_hdrT && !document.body.classList.contains("stx-topbar-collapsed")) ? (Math.round(_hdrT.getBoundingClientRect().bottom) + 10) : 22;
    liqToastEl.style.top = _topT + "px";
    liqToastEl.classList.remove("hidden", "short", "long");
    if (kind === "short" || kind === "long") liqToastEl.classList.add(kind);
    liqToastEl.querySelector("[data-t-title]").textContent = title;
    liqToastEl.querySelector("[data-t-sub]").textContent = sub;
    if (liqToastTimer) clearTimeout(liqToastTimer);
    liqToastTimer = setTimeout(function () {
      if (liqToastEl) liqToastEl.classList.add("hidden");
    }, 14000);
  }

  function setLiqAlarmStatus(msg, tone) {
    liqAlarmLastMsg = msg;
    liqAlarmLastTone = tone || "";
    if (!liqPop) return;
    var el = liqPop.querySelector("[data-liq-alarm-status]");
    if (el) {
      el.textContent = msg;
      el.className = "stx-liq-alarm-status" + (tone ? (" " + tone) : "");
    }
  }

  // --- grok+ Trapped / Absorbed Liquidity Summary for Touch Alerts ---
  function getGrokPlusSummaryForZone(zonePrice, curPrice) {
    var gp = window.__grokplus;
    var refP = (isFinite(zonePrice) && zonePrice > 0) ? zonePrice : curPrice;
    if (!gp || !Array.isArray(gp.signals) || !gp.signals.length || !isFinite(refP) || refP <= 0) {
      return {
        hasWall: false,
        totalUsd: 0,
        count: 0,
        tgLine: "grok+ Sıkışma/Emilim: Yakın aktif duvar yok",
        shortLine: "grok+: Yakın aktif duvar yok"
      };
    }
    var near = [];
    var allActive = [];
    for (var i = 0; i < gp.signals.length; i++) {
      var sg = gp.signals[i];
      if (!sg || sg.broken) continue;
      allActive.push(sg);
      var distZ = Math.abs(sg.price - refP) / refP;
      var distC = (isFinite(curPrice) && curPrice > 0) ? (Math.abs(sg.price - curPrice) / curPrice) : distZ;
      if (Math.min(distZ, distC) <= 0.014) {
        near.push({ sg: sg, dist: Math.min(distZ, distC) });
      }
    }
    if (near.length) {
      near.sort(function (a, b) {
        var sa = (a.sg.star ? 1.5 : 1) * (a.sg.usd || 0);
        var sb = (b.sg.star ? 1.5 : 1) * (b.sg.usd || 0);
        return sb - sa;
      });
      var sumUsd = 0;
      for (var j = 0; j < near.length; j++) sumUsd += (near[j].sg.usd || 0);
      var top = near[0].sg;
      var dirTxt = top.dir === "bull" ? "▲ Alıcı Duvarı" : "▼ Satıcı Duvarı";
      var starTxt = top.star ? " ★" : "";
      var cntTxt = near.length > 1 ? (" · " + near.length + " aktif duvar") : "";
      var detail = fmtUsd(sumUsd) + " (" + dirTxt + starTxt + " @ " + fmtPrice(top.price) + cntTxt + ")";
      return {
        hasWall: true,
        totalUsd: sumUsd,
        count: near.length,
        topWall: top,
        tgLine: "grok+ Sıkışma/Emilim: ~" + detail,
        shortLine: "grok+: ~" + fmtUsd(sumUsd) + " (" + dirTxt + starTxt + ")"
      };
    }
    if (allActive.length) {
      allActive.sort(function (a, b) {
        return Math.abs(a.price - refP) - Math.abs(b.price - refP);
      });
      var closest = allActive[0];
      var dPct = ((closest.price - refP) / refP) * 100;
      var dDir = closest.dir === "bull" ? "▲ Alıcı" : "▼ Satıcı";
      var dStar = closest.star ? " ★" : "";
      var cTxt = fmtUsd(closest.usd || 0) + " (" + dDir + dStar + " @ " + fmtPrice(closest.price) + ", " + (dPct >= 0 ? "+" : "") + dPct.toFixed(2) + "%)";
      return {
        hasWall: true,
        totalUsd: closest.usd || 0,
        count: 1,
        topWall: closest,
        tgLine: "grok+ En Yakın Duvar: ~" + cTxt,
        shortLine: "grok+: ~" + fmtUsd(closest.usd || 0) + " (" + dDir + dStar + " @ " + fmtPrice(closest.price) + ")"
      };
    }
    return {
      hasWall: false,
      totalUsd: 0,
      count: 0,
      tgLine: "grok+ Sıkışma/Emilim: Yakın aktif duvar yok",
      shortLine: "grok+: Yakın aktif duvar yok"
    };
  }

  function syncLiqTgCheckboxes() {
    var tgCb = document.getElementById("tg-liq-hm");
    if (tgCb) tgCb.checked = !!liqCfg.alarmTg;
    if (liqPop) {
      var liqCb = liqPop.querySelector("[data-liq-al-tg]");
      if (liqCb) liqCb.checked = !!liqCfg.alarmTg;
    }
  }

  function ensureTgLiqCheckbox() {
    var tgPop = document.getElementById("tg-pop");
    if (!tgPop || document.getElementById("tg-liq-hm")) return;
    var lbl = document.createElement("label");
    lbl.className = "row check";
    lbl.id = "tg-liq-row";
    lbl.title = "Fiyat Short Liq veya Long Liq bölgesine temas ettiğinde grok+ duvar özetiyle Telegram mesajı gönder";
    lbl.innerHTML = "<input id='tg-liq-hm' type='checkbox' /> <span>Liq Heatmap (Short / Long Liq Teması)</span>";
    var cb = lbl.querySelector("#tg-liq-hm");
    cb.checked = !!liqCfg.alarmTg;
    cb.addEventListener("change", function () {
      liqCfg.alarmTg = !!cb.checked;
      saveLiq();
      syncLiqTgCheckboxes();
    });
    var priceInp = tgPop.querySelector("#tg-price");
    var priceRow = priceInp ? priceInp.closest("label") : null;
    if (priceRow && priceRow.parentNode) {
      priceRow.parentNode.insertBefore(lbl, priceRow.nextSibling);
    } else {
      tgPop.appendChild(lbl);
    }
  }

  var lastBuiltTgPayload = "";

  async function triggerLiqAlert(dir, zone, curPrice, isTest) {
    var sym = getSymbol();
    var tf = getActiveTf();
    var isShort = dir === "short";
    var tag = isShort ? "SHORT LIQ" : "LONG LIQ";
    var zPrice = zone && zone.price ? zone.price : curPrice;
    var zUsd = zone && zone.usd ? zone.usd : 0;
    var gpSum = getGrokPlusSummaryForZone(zPrice, curPrice);
    var prefix = isTest ? "🧪 TEST · " : "🔔 ";
    var title = prefix + tag + " TEMASI · " + sym + " @ " + fmtPrice(curPrice);
    var sub = "Küme: " + fmtPrice(zPrice) + (zUsd > 0 ? (" (~" + fmtUsd(zUsd) + ")") : "") + " · " + gpSum.shortLine + " · " + nowTsiClock();

    if (liqCfg.alarmInApp || isTest) {
      playAlarmChime(dir);
      showLiqToast(dir, title, sub);
    }

    var tgText =
      (isTest ? "🧪 StrixCharts TEST · " : "🔔 StrixCharts · ") + tag + " TEMASI\n" +
      "Parite: " + sym + " (" + tf + ")\n" +
      "Anlık Fiyat: " + fmtPrice(curPrice) + "\n" +
      "Bölge: " + tag + " " + fmtPrice(zPrice) + (zUsd > 0 ? (" (~" + fmtUsd(zUsd) + ")") : "") + "\n" +
      gpSum.tgLine + "\n" +
      "Saat: " + nowTsiClock();
    lastBuiltTgPayload = tgText;

    if (liqCfg.alarmTg) {
      var res = await sendTgAlert(tgText);
      if (res.ok) {
        setLiqAlarmStatus("✓ " + (isTest ? "Test" : tag) + " alarmı + Telegram gönderildi (" + nowTsiClock().slice(0, 5) + ")", "ok");
        if (liqToastEl && !liqToastEl.classList.contains("hidden")) {
          liqToastEl.querySelector("[data-t-sub]").textContent = sub + " · Telegram ✓";
        }
      } else if (res.missing) {
        setLiqAlarmStatus("Ekran/ses alarmı çalıştı. Telegram için 'TG Mesaj' ayarından Bot Token ve Chat ID girin.", "warn");
      } else {
        setLiqAlarmStatus("Ekran alarmı çalıştı, Telegram hatası: " + res.error, "err");
      }
    } else if (isTest) {
      setLiqAlarmStatus("Ekran/ses testi çalıştı. Telegram kapalı — açmak için TG Mesaj → Liq Heatmap tikini işaretleyin.", "warn");
    } else {
      setLiqAlarmStatus("✓ Ekran/ses alarmı tetiklendi (" + nowTsiClock().slice(0, 5) + ")", "ok");
    }
    return { title: title, sub: sub, tgText: tgText, grokPlus: gpSum };
  }

  function checkLiqTouchAlarm(curPrice, lastHigh, lastLow, shortZone, longZone) {
    if (!liqCfg.on || (!liqCfg.alarmInApp && !liqCfg.alarmTg)) return;
    if (!isLiveMode()) return;
    var tol = Math.max(0.02, Math.min(2.0, Number(liqCfg.alarmTolPct) || 0.15)) / 100;
    var cdMs = Math.max(1, Number(liqCfg.alarmCooldownMin) || 5) * 60000;
    var now = Date.now();
    var sym = getSymbol();

    if (shortZone && shortZone.price > 0) {
      var distS = Math.abs(shortZone.price - curPrice) / curPrice;
      var hitS = distS <= tol || (isFinite(lastHigh) && lastHigh >= shortZone.price * (1 - tol));
      var keyS = sym + ":short";
      if (hitS && (!liqAlarmCooldowns[keyS] || now - liqAlarmCooldowns[keyS] >= cdMs)) {
        liqAlarmCooldowns[keyS] = now;
        triggerLiqAlert("short", shortZone, curPrice, false);
      }
    }
    if (longZone && longZone.price > 0) {
      var distL = Math.abs(curPrice - longZone.price) / curPrice;
      var hitL = distL <= tol || (isFinite(lastLow) && lastLow <= longZone.price * (1 + tol));
      var keyL = sym + ":long";
      if (hitL && (!liqAlarmCooldowns[keyL] || now - liqAlarmCooldowns[keyL] >= cdMs)) {
        liqAlarmCooldowns[keyL] = now;
        triggerLiqAlert("long", longZone, curPrice, false);
      }
    }
  }

  var wsPingTimers = {};
  var wsReconnectTimers = {};
  var wsRetryCount = {};
  var wsGeneration = 0;
  var wsUnavailable = {}; // name -> true when this exchange does not carry the current symbol (no reconnect loop)

  function connectedExCount() {
    var n = 0;
    for (var k in wsConnected) if (wsConnected[k] && !wsUnavailable[k]) n++;
    return n;
  }

  function closeAllLiqWs() {
    wsGeneration++;
    for (var k in wsPingTimers) { clearInterval(wsPingTimers[k]); }
    for (var k in wsReconnectTimers) { clearTimeout(wsReconnectTimers[k]); }
    for (var k in wsSockets) {
      try {
        wsSockets[k].onopen = null;
        wsSockets[k].onmessage = null;
        wsSockets[k].onclose = null;
        wsSockets[k].onerror = null;
        wsSockets[k].close();
      } catch (e) {}
    }
    wsPingTimers = {};
    wsReconnectTimers = {};
    wsRetryCount = {};
    wsSockets = {};
    wsConnected = {};
    wsUnavailable = {};
  }

  function recordLiq(price, usd, side) {
    if (!isFinite(price) || price <= 0 || !isFinite(usd) || usd <= 0) return;
    var step = price >= 10000 ? 25 : (price >= 1000 ? 5 : (price >= 100 ? 0.5 : (price >= 10 ? 0.05 : 0.005)));
    var b = Math.round(price / step) * step;
    var key = b.toFixed(4);
    if (!liveBuckets[key]) liveBuckets[key] = { price: b, longUsd: 0, shortUsd: 0, count: 0, lastTs: Date.now() };
    if (side === "long") liveBuckets[key].longUsd += usd;
    else liveBuckets[key].shortUsd += usd;
    liveBuckets[key].count++;
    liveBuckets[key].lastTs = Date.now();
    liveEventsCount++;
    liveTotalUsd += usd;
    updateLiqPopMeta();
  }

  // Other exchanges name some Binance contracts differently (Binance 1000PEPEUSDT = PEPE on OKX / Gate).
  var OKX_BASE_ALIAS = { "1000PEPE": "PEPE" };
  var GATE_BASE_ALIAS = { "1000PEPE": "PEPE" };
  // Binance USDT-M symbols that the other exchanges do not list (checked 2026-12-28): skip them instead of subscribing.
  var OKX_NOT_LISTED = { PAXGUSDT: 1, XAUTUSDT: 1 };
  // Deribit perpetual instrument per Binance symbol (only inverse BTC/ETH and the USDC linear perps exist).
  var DERIBIT_INSTRUMENT = {
    BTCUSDT: "BTC-PERPETUAL", ETHUSDT: "ETH-PERPETUAL", SOLUSDT: "SOL_USDC-PERPETUAL",
    XRPUSDT: "XRP_USDC-PERPETUAL", BNBUSDT: "BNB_USDC-PERPETUAL", DOGEUSDT: "DOGE_USDC-PERPETUAL",
    HYPEUSDT: "HYPE_USDC-PERPETUAL", ADAUSDT: "ADA_USDC-PERPETUAL", SUIUSDT: "SUI_USDC-PERPETUAL",
    LINKUSDT: "LINK_USDC-PERPETUAL", LTCUSDT: "LTC_USDC-PERPETUAL", AVAXUSDT: "AVAX_USDC-PERPETUAL",
    NEARUSDT: "NEAR_USDC-PERPETUAL", TAOUSDT: "TAO_USDC-PERPETUAL", "1000PEPEUSDT": "1000PEPE_USDC-PERPETUAL",
    TRXUSDT: "TRX_USDC-PERPETUAL", DOTUSDT: "DOT_USDC-PERPETUAL", ENAUSDT: "ENA_USDC-PERPETUAL",
    WLDUSDT: "WLD_USDC-PERPETUAL", UNIUSDT: "UNI_USDC-PERPETUAL",
    PAXGUSDT: "PAXG_USDC-PERPETUAL", XAUUSDT: "GOLD_USDC-PERPETUAL", XAUTUSDT: "GOLD_USDC-PERPETUAL",
    XAGUSDT: "SILVER_USDC-PERPETUAL", CLUSDT: "WTIOIL_USDC-PERPETUAL", BZUSDT: "BRENTOIL_USDC-PERPETUAL"
  };

  function connectMultiExchangeWs(sym) {
    closeAllLiqWs();
    if (!liqCfg.on || !liqCfg.showLive) return;
    var gen = wsGeneration;
    var base = baseAsset(sym);

    function openWs(name, url, opts) {
      if (gen !== wsGeneration || !liqCfg.on || !liqCfg.showLive) return;
      if (wsReconnectTimers[name]) { clearTimeout(wsReconnectTimers[name]); delete wsReconnectTimers[name]; }
      if (wsPingTimers[name]) { clearInterval(wsPingTimers[name]); delete wsPingTimers[name]; }
      try {
        var ws = new WebSocket(url);
        wsSockets[name] = ws;
        ws.onopen = function () {
          if (gen !== wsGeneration) { try { ws.close(); } catch (e) {} return; }
          wsConnected[name] = true;
          wsRetryCount[name] = 0;
          updateLiqPopMeta();
          try { if (opts.onOpen) opts.onOpen(ws); } catch (e) {}
          if (opts.pingMs && opts.pingPayload) {
            wsPingTimers[name] = setInterval(function () {
              if (gen !== wsGeneration || ws.readyState !== 1) return;
              try {
                var p = typeof opts.pingPayload === "function" ? opts.pingPayload() : opts.pingPayload;
                ws.send(p);
              } catch (e) {}
            }, opts.pingMs);
          }
        };
        ws.onmessage = function (ev) {
          if (gen !== wsGeneration) return;
          var raw = ev.data;
          if (raw === "pong" || raw === "ping") return;
          try {
            var d = JSON.parse(raw);
            if (opts.isRejected && opts.isRejected(d)) {
              wsUnavailable[name] = true;
              wsConnected[name] = false;
              updateLiqPopMeta();
              try { ws.close(); } catch (e) {}
              return;
            }
            if (opts.onRawJson && opts.onRawJson(d, ws)) return;
            if (opts.onMsg) opts.onMsg(d, ws);
          } catch (e) {}
        };
        ws.onerror = function () {};
        ws.onclose = function () {
          if (wsPingTimers[name]) { clearInterval(wsPingTimers[name]); delete wsPingTimers[name]; }
          if (gen !== wsGeneration) return;
          wsConnected[name] = false;
          updateLiqPopMeta();
          if (wsUnavailable[name]) return; // exchange rejected this symbol: do not reconnect
          if (liqCfg.on && liqCfg.showLive) {
            var tries = (wsRetryCount[name] || 0) + 1;
            wsRetryCount[name] = tries;
            var delay = Math.min(30000, 2000 * Math.pow(2, Math.min(4, tries - 1)));
            wsReconnectTimers[name] = setTimeout(function () { openWs(name, url, opts); }, delay);
          }
        };
      } catch (e) {}
    }

    // 1. Binance Futures all-market forceOrder stream
    openWs("Binance", "wss://fstream.binance.com/ws/!forceOrder@arr", {
      onMsg: function (d) {
        var o = d && d.o;
        if (!o || String(o.s || "").toUpperCase() !== sym) return;
        var p = parseFloat(o.ap || o.p), q = parseFloat(o.q);
        recordLiq(p, p * q, o.S === "SELL" ? "long" : "short");
      }
    });

    // 2. Bybit Linear USDT perpetual — requires JSON {"op":"ping"} every 20s
    openWs("Bybit", "wss://stream.bybit.com/v5/public/linear", {
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: "subscribe", args: ["allLiquidation." + sym] }));
      },
      pingMs: 20000,
      pingPayload: function () { return JSON.stringify({ op: "ping" }); },
      isRejected: function (d) { return !!(d && d.op === "subscribe" && d.success === false); },
      onMsg: function (d) {
        if (d && d.op === "pong") return;
        var arr = d && d.data;
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
          var x = arr[i];
          var p = parseFloat(x.p), q = parseFloat(x.v);
          recordLiq(p, p * q, x.S === "Sell" ? "long" : "short");
        }
      }
    });

    // 3. OKX SWAP liquidation-orders — requires plain-text "ping" every 20s
    var okxInst = (OKX_BASE_ALIAS[base] || base) + "-USDT-SWAP";
    if (!OKX_NOT_LISTED[sym]) openWs("OKX", "wss://ws.okx.com/ws/v5/public", {
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: "subscribe", args: [{ channel: "liquidation-orders", instType: "SWAP" }] }));
      },
      pingMs: 20000,
      pingPayload: "ping",
      onMsg: function (d) {
        var arr = d && d.data;
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
          if (arr[i].instId !== okxInst || !Array.isArray(arr[i].details)) continue;
          for (var j = 0; j < arr[i].details.length; j++) {
            var det = arr[i].details[j];
            var p = parseFloat(det.bkPx), sz = parseFloat(det.sz);
            recordLiq(p, p * sz * 0.01, det.posSide === "long" ? "long" : "short");
          }
        }
      }
    });

    // 4. Gate.io USDT Futures liquidates — requires futures.ping every 20s
    var gateContract = (GATE_BASE_ALIAS[base] || base) + "_USDT";
    openWs("Gate", "wss://fx-ws.gateio.ws/v4/ws/usdt", {
      onOpen: function (ws) {
        // futures.public_liquidates is the public channel; futures.liquidates now requires authentication
        ws.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), channel: "futures.public_liquidates", event: "subscribe", payload: [gateContract] }));
      },
      pingMs: 20000,
      pingPayload: function () { return JSON.stringify({ time: Math.floor(Date.now() / 1000), channel: "futures.ping" }); },
      isRejected: function (d) {
        return !!(d && d.channel === "futures.public_liquidates" && d.event === "subscribe" && (d.error || (d.result && d.result.status === "fail")));
      },
      onMsg: function (d) {
        if (d && d.channel === "futures.pong") return;
        if (d && d.channel === "futures.public_liquidates" && d.event === "update" && d.result) {
          var items = Array.isArray(d.result) ? d.result : [d.result];
          for (var i = 0; i < items.length; i++) {
            var r = items[i];
            if (r.contract && r.contract !== gateContract) continue;
            var p = parseFloat(r.price || r.fill_price || r.order_price), sz = Math.abs(parseFloat(r.size || 0));
            recordLiq(p, p * sz * 0.001, parseFloat(r.size || 0) < 0 ? "long" : "short");
          }
        }
      }
    });

    // 5. Deribit Perpetual (BTC / ETH / SOL) — 30s heartbeat + test_request response + 25s public/test
    var deribitInst = DERIBIT_INSTRUMENT[sym];
    if (deribitInst) {
      openWs("Deribit", "wss://www.deribit.com/ws/api/v2", {
        onOpen: function (ws) {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/set_heartbeat", params: { interval: 30 } }));
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "public/subscribe", params: { channels: ["trades." + deribitInst + ".100ms"] } }));
        },
        isRejected: function (d) { return !!(d && d.id === 2 && (d.error || (Array.isArray(d.result) && d.result.length === 0))); },
        pingMs: 25000,
        pingPayload: function () { return JSON.stringify({ jsonrpc: "2.0", id: 99, method: "public/test", params: {} }); },
        onRawJson: function (d, ws) {
          if (d && d.method === "heartbeat" && d.params && d.params.type === "test_request") {
            try { ws.send(JSON.stringify({ jsonrpc: "2.0", id: 98, method: "public/test", params: {} })); } catch (e) {}
            return true;
          }
          return false;
        },
        onMsg: function (d) {
          var arr = d && d.params && d.params.data;
          if (!Array.isArray(arr)) return;
          for (var i = 0; i < arr.length; i++) {
            var t = arr[i];
            if (!t.liquidation) continue;
            recordLiq(parseFloat(t.price), parseFloat(t.amount || 0), t.direction === "sell" ? "long" : "short");
          }
        }
      });
    }
  }

  async function fetchOi(force) {
    var sym = getSymbol();
    var now = Date.now();
    if (!force && sym === liqSym && now - oiLastFetch < 45000) return;
    if (sym !== liqSym) {
      liqSym = sym;
      liveBuckets = {};
      liveEventsCount = 0;
      liveTotalUsd = 0;
      oiData = null;
      liqLastZones = { symbol: sym, curPrice: 0, updatedAt: 0, shortZone: null, longZone: null };
      if (liqCfg.on && liqCfg.showLive) connectMultiExchangeWs(sym);
    }
    oiLastFetch = now;
    try {
      var r = await marketFetch("/api/market/oi?symbol=" + encodeURIComponent(sym) + "&period=15m");
      if (!r.ok) return;
      var d = await r.json();
      if (d && d.symbol === sym && getSymbol() === sym) { oiData = d; updateLiqPopMeta(); if (apOpen) renderApCard(); }
    } catch (e) {}
  }

  function updateLiqPopMeta() {
    if (!liqPop) return;
    var b = liqPop.querySelector("[data-liq-badge]");
    if (b) b.innerHTML = "<span class='stx-liq-dot'></span>Canlı: " + connectedExCount() + " borsa";
    var m = liqPop.querySelector("[data-liq-meta]");
    if (m) {
      var oiTxt = oiData && oiData.openInterestValue ? ("Açık Pozisyon (OI): " + fmtUsd(oiData.openInterestValue)) : "OI yükleniyor…";
      m.textContent = oiTxt + " · Yakalanan canlı liq: " + liveEventsCount + " (" + fmtUsd(liveTotalUsd) + ")";
    }
    var st = liqPop.querySelector("[data-liq-alarm-status]");
    if (st && !liqAlarmLastMsg) {
      var tg = readTgConfig();
      if (tg.token && tg.chatId) {
        st.textContent = "Telegram bağlı (TG Mesaj ayarları otomatik kullanılır).";
        st.className = "stx-liq-alarm-status ok";
      } else {
        st.textContent = "Ekran/ses alarmı hazır. Telegram için 'TG Mesaj' ayarından Token/Chat ID girin.";
        st.className = "stx-liq-alarm-status warn";
      }
    }
  }

  function renderLiqPop() {
    if (!liqPop) return;
    liqPop.innerHTML =
      "<div class='stx-pop-head'><span>Likidasyon Heatmap</span>" +
      "<button type='button' class='stx-pop-close' data-liq-close>✕</button></div>" +
      "<div class='stx-row'><span class='stx-muted'>Tahmini OI Kümeleri + Canlı Borsa Akışı</span>" +
      "<span class='stx-liq-badge' data-liq-badge><span class='stx-liq-dot'></span>Canlı: " + connectedExCount() + " borsa</span></div>" +
      "<label class='stx-row' style='cursor:pointer'><span>Tahmini OI Kaldıraç Havuzları (10x/25x/50x/100x)</span>" +
      "<input type='checkbox' data-liq-est " + (liqCfg.showEst ? "checked" : "") + "></label>" +
      "<label class='stx-row' style='cursor:pointer'><span>Canlı Çoklu Borsa Akışı (5 Borsa)</span>" +
      "<input type='checkbox' data-liq-live " + (liqCfg.showLive ? "checked" : "") + "></label>" +
      "<div class='stx-liq-scale'></div>" +
      "<div class='stx-row stx-muted'><span>Düşük yoğunluk</span><span>Orta</span><span>Sıcak Liq Havuzu</span></div>" +
      "<div class='stx-liq-alarm-box'>" +
      "<div class='stx-liq-alarm-title'><span>🔔 Short Liq / Long Liq Temas Alarmı</span><span class='stx-muted'>Live mod</span></div>" +
      "<label class='stx-row' style='cursor:pointer'><span>Temas Alarmı (Ses + Ekran)</span>" +
      "<input type='checkbox' data-liq-al-inapp " + (liqCfg.alarmInApp ? "checked" : "") + "></label>" +
      "<label class='stx-row' style='cursor:pointer'><span>Telegram Mesajı (TG Mesaj)</span>" +
      "<input type='checkbox' data-liq-al-tg " + (liqCfg.alarmTg ? "checked" : "") + "></label>" +
      "<div class='stx-liq-inputs'>" +
      "<label><span>Tolerans %</span><input type='number' step='0.05' min='0.02' max='2' data-liq-tol value='" + liqCfg.alarmTolPct + "'></label>" +
      "<label><span>Bekleme dk</span><input type='number' step='1' min='1' max='60' data-liq-cd value='" + liqCfg.alarmCooldownMin + "'></label>" +
      "</div>" +
      "<button type='button' class='stx-liq-test-btn' data-liq-test>🔔 Test Alarmı Gönder</button>" +
      "<div class='stx-liq-alarm-status" + (liqAlarmLastTone ? (" " + liqAlarmLastTone) : "") + "' data-liq-alarm-status>" + (liqAlarmLastMsg || "") + "</div>" +
      "</div>" +
      "<div class='stx-muted' data-liq-meta>Hazır</div>";

    liqPop.querySelector("[data-liq-close]").onclick = function () { liqPop.classList.add("hidden"); };
    liqPop.querySelector("[data-liq-est]").onchange = function (e) { liqCfg.showEst = !!e.target.checked; saveLiq(); };
    liqPop.querySelector("[data-liq-live]").onchange = function (e) {
      liqCfg.showLive = !!e.target.checked; saveLiq();
      if (liqCfg.on && liqCfg.showLive) connectMultiExchangeWs(getSymbol());
      else closeAllLiqWs();
      updateLiqPopMeta();
    };
    liqPop.querySelector("[data-liq-al-inapp]").onchange = function (e) { liqCfg.alarmInApp = !!e.target.checked; saveLiq(); };
    liqPop.querySelector("[data-liq-al-tg]").onchange = function (e) { liqCfg.alarmTg = !!e.target.checked; saveLiq(); syncLiqTgCheckboxes(); };
    liqPop.querySelector("[data-liq-tol]").onchange = function (e) {
      var v = Math.max(0.02, Math.min(2.0, Number(e.target.value) || 0.15));
      liqCfg.alarmTolPct = v; e.target.value = String(v); saveLiq();
    };
    liqPop.querySelector("[data-liq-cd]").onchange = function (e) {
      var v = Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 5)));
      liqCfg.alarmCooldownMin = v; e.target.value = String(v); saveLiq();
    };
    liqPop.querySelector("[data-liq-test]").onclick = function () {
      var snap = computeLiqSnapshot();
      var curP = (snap && snap.curPrice) || (liqLastZones.curPrice) || 0;
      var z = (snap && snap.shortZone) || liqLastZones.shortZone || { price: curP * 1.005, usd: 0 };
      triggerLiqAlert("short", z, curP, true);
    };
    updateLiqPopMeta();
  }

  function heatColor(t, alpha) {
    // Deep navy -> cyan -> amber -> orange -> hot magenta
    var r, g, b;
    if (t < 0.30) {
      var u = t / 0.30;
      r = Math.round(12 + u * 14); g = Math.round(36 + u * 138); b = Math.round(92 + u * 150);
    } else if (t < 0.65) {
      var u = (t - 0.30) / 0.35;
      r = Math.round(26 + u * 226); g = Math.round(174 + u * 36); b = Math.round(242 - u * 212);
    } else {
      var u = (t - 0.65) / 0.35;
      r = Math.round(252 - u * 12); g = Math.round(210 - u * 148); b = Math.round(30 + u * 138);
    }
    return "rgba(" + r + "," + g + "," + b + "," + alpha.toFixed(3) + ")";
  }

  // Fixed-tick zoom-independent liquidation pool engine (never shifts on chart zoom/pan or WS reconnects!)
  var liqPoolCache = { key: "", pools: null };

  function niceLiqStep(price) {
    var raw = price * 0.0012;
    if (raw >= 100) return Math.round(raw / 50) * 50;
    if (raw >= 25) return Math.round(raw / 10) * 10;
    if (raw >= 5) return Math.round(raw / 5) * 5;
    if (raw >= 1) return Math.round(raw);
    if (raw >= 0.1) return Math.round(raw * 10) / 10;
    if (raw >= 0.01) return Math.round(raw * 100) / 100;
    return Math.max(1e-6, raw);
  }

  function computeFixedLiqPools(c, n) {
    var curPrice = c.c[n - 1];
    if (!isFinite(curPrice) || curPrice <= 0) return null;
    var sym = getSymbol();
    var oiVal = (oiData && oiData.openInterestValue > 0) ? oiData.openInterestValue : (curPrice * 50000);

    var step = niceLiqStep(curPrice);
    var halfBins = 38;
    var centerTick = Math.round(curPrice / step) * step;
    var pTop = centerTick + halfBins * step;
    var pBot = Math.max(step, centerTick - halfBins * step);
    var rows = halfBins * 2;
    var span = pTop - pBot;

    var cacheKey = sym + "|" + n + "|" + c.t[n - 1] + "|" + centerTick.toFixed(4) + "|" + Math.round(oiVal / 1e6) + "|" + liveEventsCount;
    if (liqPoolCache.key === cacheKey && liqPoolCache.pools) {
      var cached = liqPoolCache.pools;
      cached.curPrice = curPrice;
      if (cached.shortZone) cached.shortZone.distPct = ((cached.shortZone.price - curPrice) / curPrice) * 100;
      if (cached.longZone) cached.longZone.distPct = ((cached.longZone.price - curPrice) / curPrice) * 100;
      return cached;
    }

    var bins = new Float64Array(rows);
    var binPrice = new Float64Array(rows);
    for (var r = 0; r < rows; r++) binPrice[r] = pTop - (r + 0.5) * step;

    var levs = [
      { off: 0.009, w: 0.34 },
      { off: 0.019, w: 0.30 },
      { off: 0.038, w: 0.22 },
      { off: 0.095, w: 0.14 }
    ];
    var look = Math.min(n, 180);
    var volSum = 0;
    for (var i = n - look; i < n; i++) volSum += (c.v[i] || 0);
    var volAvg = Math.max(volSum / look, 1e-9);

    for (var i = n - look; i < n; i++) {
      var wt = ((c.v[i] || 0) / volAvg) * (0.4 + 0.6 * ((i - (n - look)) / look));
      var isHi = (i > 1 && i < n - 1 && c.h[i] >= c.h[i - 1] && c.h[i] >= c.h[i + 1]);
      var isLo = (i > 1 && i < n - 1 && c.l[i] <= c.l[i - 1] && c.l[i] <= c.l[i + 1]);
      if (isHi || isLo) wt *= 1.9;
      var refP = (c.o[i] + c.c[i]) * 0.5;
      for (var lv = 0; lv < levs.length; lv++) {
        var longLiq = refP * (1 - levs[lv].off);
        var shortLiq = refP * (1 + levs[lv].off);
        if (longLiq < curPrice && longLiq >= pBot && longLiq <= pTop) {
          var bIdx = Math.min(rows - 1, Math.max(0, Math.floor((pTop - longLiq) / span * rows)));
          bins[bIdx] += wt * levs[lv].w;
        }
        if (shortLiq > curPrice && shortLiq >= pBot && shortLiq <= pTop) {
          var bIdx2 = Math.min(rows - 1, Math.max(0, Math.floor((pTop - shortLiq) / span * rows)));
          bins[bIdx2] += wt * levs[lv].w;
        }
      }
    }

    var lKeys = Object.keys(liveBuckets);
    for (var li = 0; li < lKeys.length; li++) {
      var lb = liveBuckets[lKeys[li]];
      if (lb.price >= pBot && lb.price <= pTop) {
        var bI = Math.min(rows - 1, Math.max(0, Math.floor((pTop - lb.price) / span * rows)));
        var boost = Math.min(2.2, (lb.longUsd + lb.shortUsd) / 250000);
        bins[bI] += boost;
      }
    }

    var maxB = 0;
    var smooth = new Float64Array(rows);
    for (var r = 0; r < rows; r++) {
      var v = bins[r] * 0.6 + (r > 0 ? bins[r - 1] * 0.2 : 0) + (r < rows - 1 ? bins[r + 1] * 0.2 : 0);
      smooth[r] = v;
      if (v > maxB) maxB = v;
    }

    var hotShort = -1, hotShortV = 0, hotLong = -1, hotLongV = 0;
    for (var r = 0; r < rows; r++) {
      if (binPrice[r] > curPrice * 1.0005 && smooth[r] > hotShortV) { hotShortV = smooth[r]; hotShort = r; }
      if (binPrice[r] < curPrice * 0.9995 && smooth[r] > hotLongV) { hotLongV = smooth[r]; hotLong = r; }
    }
    if (liqLastZones.symbol === sym) {
      if (liqLastZones.shortZone && hotShort >= 0) {
        var prevSIdx = Math.min(rows - 1, Math.max(0, Math.floor((pTop - liqLastZones.shortZone.price) / span * rows)));
        if (binPrice[prevSIdx] > curPrice * 1.0005 && smooth[prevSIdx] * 1.08 >= hotShortV) {
          hotShort = prevSIdx; hotShortV = smooth[prevSIdx];
        }
      }
      if (liqLastZones.longZone && hotLong >= 0) {
        var prevLIdx = Math.min(rows - 1, Math.max(0, Math.floor((pTop - liqLastZones.longZone.price) / span * rows)));
        if (binPrice[prevLIdx] < curPrice * 0.9995 && smooth[prevLIdx] * 1.08 >= hotLongV) {
          hotLong = prevLIdx; hotLongV = smooth[prevLIdx];
        }
      }
    }

    var shortZone = hotShort >= 0 && maxB > 0 ? {
      idx: hotShort,
      price: binPrice[hotShort],
      low: binPrice[hotShort] - step * 0.5,
      high: binPrice[hotShort] + step * 0.5,
      usd: oiVal * 0.018 * (smooth[hotShort] / maxB),
      distPct: ((binPrice[hotShort] - curPrice) / curPrice) * 100,
      norm: smooth[hotShort] / maxB
    } : null;
    var longZone = hotLong >= 0 && maxB > 0 ? {
      idx: hotLong,
      price: binPrice[hotLong],
      low: binPrice[hotLong] - step * 0.5,
      high: binPrice[hotLong] + step * 0.5,
      usd: oiVal * 0.018 * (smooth[hotLong] / maxB),
      distPct: ((binPrice[hotLong] - curPrice) / curPrice) * 100,
      norm: smooth[hotLong] / maxB
    } : null;

    var out = { rows: rows, step: step, binPrice: binPrice, smooth: smooth, maxB: maxB, curPrice: curPrice, oiVal: oiVal, shortZone: shortZone, longZone: longZone };
    liqPoolCache = { key: cacheKey, pools: out };
    return out;
  }

  function computeLiqSnapshot() {
    var c = getCandles();
    if (!c) return liqLastZones;
    var rn = replayNow();
    var n = c.t.length;
    if (rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    if (n < 10) return liqLastZones;
    var pools = computeFixedLiqPools(c, n);
    if (!pools) return liqLastZones;
    return {
      symbol: getSymbol(),
      curPrice: pools.curPrice,
      updatedAt: Date.now(),
      shortZone: pools.shortZone,
      longZone: pools.longZone
    };
  }

  function drawLiqHeatmap() {
    if (!liqCfg.on || !liqCanvas) return;
    var o = of(), c = getCandles(), chartEl = document.getElementById("chart");
    if (!o || !o.chart || !o.candleSeries || !c || !chartEl) return;
    var sc = syncCanvas(liqCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var series = o.candleSeries;
    var rightEdge = w - 64;
    var rn = replayNow();
    var n = c.t.length;
    if (rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    if (n < 10) return;

    var curPrice = c.c[n - 1];

    if (liqCfg.showEst) {
      var pools = computeFixedLiqPools(c, n);
      if (pools && pools.maxB > 0) {
        liqLastZones = {
          symbol: getSymbol(),
          curPrice: curPrice,
          updatedAt: Date.now(),
          shortZone: pools.shortZone,
          longZone: pools.longZone
        };

        var stripW = Math.min(196, Math.max(105, w * 0.165));
        for (var r = 0; r < pools.rows; r++) {
          var norm = pools.smooth[r] / pools.maxB;
          if (norm < 0.08) continue;
          var yHi = series.priceToCoordinate(pools.binPrice[r] + pools.step * 0.5);
          var yLo = series.priceToCoordinate(pools.binPrice[r] - pools.step * 0.5);
          if (yHi == null || yLo == null) continue;
          var yTopR = Math.min(yHi, yLo);
          var rowH = Math.max(2, Math.abs(yLo - yHi));
          if (yTopR + rowH < 12 || yTopR > h - 22) continue;
          var bw = stripW * (0.18 + 0.82 * norm);
          ctx.fillStyle = heatColor(norm, 0.05 + norm * 0.17);
          ctx.fillRect(rightEdge - stripW * 1.95, yTopR, stripW * 1.95, Math.max(1.6, rowH - 0.5));
          ctx.fillStyle = heatColor(norm, 0.28 + norm * 0.50);
          ctx.fillRect(rightEdge - bw, yTopR, bw, Math.max(1.6, rowH - 0.7));
        }

        var tolPct = Math.max(0.02, Math.min(2.0, Number(liqCfg.alarmTolPct) || 0.15));
        ctx.font = "700 10.5px Inter, system-ui, sans-serif";
        ctx.textBaseline = "middle";

        function drawMagnetZone(zone, tag, accentCol, glowCol) {
          if (!zone) return;
          var y = series.priceToCoordinate(zone.price);
          if (y == null || y < 14 || y > h - 24) return;
          var yHi = series.priceToCoordinate(zone.high);
          var yLo = series.priceToCoordinate(zone.low);
          var bandH = (yHi != null && yLo != null) ? Math.max(6, Math.abs(yLo - yHi)) : 8;
          var nearTouch = Math.abs(zone.distPct) <= tolPct;

          ctx.save();
          ctx.fillStyle = glowCol;
          ctx.fillRect(rightEdge - stripW * 1.15, y - bandH * 0.55, stripW * 1.15, bandH * 1.1);
          ctx.strokeStyle = accentCol;
          ctx.lineWidth = nearTouch ? 1.8 : 1.1;
          ctx.beginPath();
          ctx.moveTo(rightEdge - stripW * 1.15, Math.round(y) + 0.5);
          ctx.lineTo(rightEdge, Math.round(y) + 0.5);
          ctx.stroke();
          ctx.restore();

          var sign = zone.distPct >= 0 ? "+" : "";
          var txt = tag + " " + fmtPrice(zone.price) + " (~" + fmtUsd(zone.usd) + " · " + sign + zone.distPct.toFixed(2) + "%)" + (nearTouch ? " · TEMAS!" : "");
          var tw = ctx.measureText(txt).width;
          var bx = rightEdge - tw - 16;
          var by = Math.max(28, Math.min(h - 34, y));
          ctx.fillStyle = nearTouch ? "rgba(38, 16, 48, 0.96)" : "rgba(11, 16, 26, 0.90)";
          ctx.fillRect(bx, by - 9, tw + 12, 18);
          ctx.strokeStyle = nearTouch ? "#fde047" : accentCol;
          ctx.lineWidth = nearTouch ? 1.6 : 1;
          ctx.strokeRect(bx + 0.5, by - 8.5, tw + 11, 17);
          ctx.fillStyle = nearTouch ? "#fef08a" : "#fde047";
          ctx.fillText(txt, bx + 6, by);
        }

        drawMagnetZone(pools.shortZone, "Short Liq", "rgba(244, 114, 182, 0.85)", "rgba(236, 72, 153, 0.22)");
        drawMagnetZone(pools.longZone, "Long Liq", "rgba(52, 211, 153, 0.85)", "rgba(16, 185, 129, 0.22)");

        checkLiqTouchAlarm(curPrice, c.h[n - 1], c.l[n - 1], pools.shortZone, pools.longZone);
      }
    }

    if (liqCfg.showLive) {
      var keys = Object.keys(liveBuckets);
      var maxLive = 0;
      for (var i = 0; i < keys.length; i++) {
        var b = liveBuckets[keys[i]];
        var tot = b.longUsd + b.shortUsd;
        if (tot > maxLive) maxLive = tot;
      }
      if (maxLive > 0) {
        for (var i = 0; i < keys.length; i++) {
          var b = liveBuckets[keys[i]];
          var y = series.priceToCoordinate(b.price);
          if (y == null || y < 12 || y > h - 22) continue;
          var tot = b.longUsd + b.shortUsd;
          var frac = Math.min(1, tot / maxLive);
          var bw = 18 + frac * 78;
          ctx.fillStyle = b.longUsd >= b.shortUsd ? "rgba(244, 63, 94, 0.80)" : "rgba(52, 211, 153, 0.80)";
          ctx.fillRect(rightEdge - bw, y - 2.5, bw, 5);
        }
      }
    }

    var alarmTag = (liqCfg.alarmInApp || liqCfg.alarmTg) ? " · 🔔 Alarm" : "";
    var leg = "OI Kümeleri + Canlı: " + connectedExCount() + " borsa" + alarmTag;
    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    var lw = ctx.measureText(leg).width;
    ctx.fillStyle = "rgba(15, 20, 31, 0.86)";
    ctx.fillRect(rightEdge - lw - 16, 8, lw + 12, 18);
    ctx.strokeStyle = "rgba(192, 132, 252, 0.48)";
    ctx.strokeRect(rightEdge - lw - 15.5, 8.5, lw + 11, 17);
    ctx.fillStyle = "#e9d5ff";
    ctx.fillText(leg, rightEdge - lw - 10, 17);
  }

  // ================================================================== 4. BINANCE SMART SIGNAL
  var SS_LS = "strix.smartsignal.v1";
  var ssCfg = { on: false, collapsed: false, showLines: true };
  try {
    var savedS = JSON.parse(localStorage.getItem(SS_LS) || "null");
    if (savedS) {
      ssCfg.on = !!savedS.on;
      ssCfg.collapsed = !!savedS.collapsed;
      if (typeof savedS.showLines === "boolean") ssCfg.showLines = savedS.showLines;
    }
  } catch (e) {}
  function saveSs() { try { localStorage.setItem(SS_LS, JSON.stringify(ssCfg)); } catch (e) {} }

  var ssBtn = null, ssCard = null, ssCanvas = null;
  var ssData = null, ssSym = "", ssLastFetch = 0;

  async function fetchSmartSignal(force) {
    var sym = getSymbol();
    var now = Date.now();
    if (!force && sym === ssSym && now - ssLastFetch < 42000) return;
    ssSym = sym;
    ssLastFetch = now;
    try {
      var r = await marketFetch("/api/market/smart-signal?symbol=" + encodeURIComponent(sym));
      if (r.ok) {
        var sd = await r.json();
        if (getSymbol() !== sym) return; // a newer symbol was chosen while this request was in flight
        ssData = sd;
        renderSsCard();
        return;
      }
    } catch (e) {}
    // Direct CORS fallback to Binance Smart Signal public endpoint
    try {
      var r2 = await fetch("https://www.binance.com/bapi/futures/v1/public/future/smart-money/signal/overview?symbol=" + encodeURIComponent(sym));
      if (r2.ok) {
        var j = await r2.json();
        if (j && j.success && j.data && getSymbol() === sym) {
          ssData = { symbol: sym, source: "binance_smart_signal", overview: j.data, topPosition: null, topAccount: null, takerRatio: null };
          renderSsCard();
        }
      }
    } catch (e) {}
  }

  function renderSsCard() {
    if (!ssCard) return;
    var sym = getSymbol();
    var symEl = ssCard.querySelector("[data-ss-sym]");
    if (symEl) symEl.textContent = sym;
    var body = ssCard.querySelector(".stx-ss-body");
    if (!body) return;
    if (!ssData) {
      body.innerHTML = "<div class='stx-muted'>Binance Smart Signal yükleniyor…</div>";
      return;
    }
    var ov = ssData.overview;
    var tp = ssData.topPosition, ta = ssData.topAccount, tk = ssData.takerRatio;
    var ratio = ov ? Number(ov.longShortRatio || 0) : (tp ? Number(tp.longShortRatio || 0) : 1);
    var isLongDom = ratio >= 1;
    var longPct = ratio > 0 ? (ratio / (1 + ratio)) * 100 : 50;
    var shortPct = 100 - longPct;
    var srcLabel = ssData.source === "binance_smart_signal" ? "Kaynak: Binance Smart Signal" : "Kaynak: Binance Top Trader Oranları";

    var html =
      "<div class='stx-ss-dom " + (isLongDom ? "long" : "short") + "'>" +
      "<span>" + (isLongDom ? "▲ LONG AĞIRLIKLI" : "▼ SHORT AĞIRLIKLI") + "</span>" +
      "<span>L/S: " + ratio.toFixed(2) + "x</span></div>" +
      "<div><div class='stx-ss-bar'><div class='stx-ss-bar-l' style='width:" + longPct.toFixed(1) + "%'></div>" +
      "<div class='stx-ss-bar-s' style='width:" + shortPct.toFixed(1) + "%'></div></div>" +
      "<div class='stx-row stx-muted' style='margin-top:3px'><span>Long %" + longPct.toFixed(1) + "</span>" +
      (ov && ov.totalPositions ? ("<span>Toplam: " + fmtUsd(Number(ov.totalPositions)) + "</span>") : "") +
      "<span>Short %" + shortPct.toFixed(1) + "</span></div></div>";

    if (ov) {
      var lp = ov.longTraders ? Math.round((ov.longProfitTraders / ov.longTraders) * 100) : 0;
      var sp = ov.shortTraders ? Math.round((ov.shortProfitTraders / ov.shortTraders) * 100) : 0;
      var lwp = ov.longWhales ? Math.round((ov.longProfitWhales / ov.longWhales) * 100) : 0;
      var swp = ov.shortWhales ? Math.round((ov.shortProfitWhales / ov.shortWhales) * 100) : 0;
      html +=
        "<div class='stx-ss-grid'>" +
        "<div class='stx-ss-box'><span>Smart Long (" + ov.longTraders + " · kârda %" + lp + ")</span>" +
        "<b style='color:#34d399'>Ort: " + fmtPrice(Number(ov.longTradersAvgEntryPrice)) + "</b>" +
        "<span>Balina: " + ov.longWhales + " (kâr %" + lwp + ")</span></div>" +
        "<div class='stx-ss-box'><span>Smart Short (" + ov.shortTraders + " · kârda %" + sp + ")</span>" +
        "<b style='color:#f472b6'>Ort: " + fmtPrice(Number(ov.shortTradersAvgEntryPrice)) + "</b>" +
        "<span>Balina: " + ov.shortWhales + " (kâr %" + swp + ")</span></div>" +
        "</div>";
    }

    if (tp || ta || tk) {
      html += "<div class='stx-ss-ratios'>";
      if (tp) html += "<span>Top Poz: <b>" + Number(tp.longShortRatio).toFixed(2) + "</b></span>";
      if (ta) html += "<span>Top Hesap: <b>" + Number(ta.longShortRatio).toFixed(2) + "</b></span>";
      if (tk) html += "<span>Taker: <b>" + Number(tk.buySellRatio).toFixed(2) + "</b></span>";
      html += "</div>";
    }

    html +=
      "<div class='stx-ss-foot'>" +
      "<label style='display:flex;align-items:center;gap:5px;cursor:pointer'>" +
      "<input type='checkbox' data-ss-lines " + (ssCfg.showLines ? "checked" : "") + "> Ort. Giriş Çizgileri</label>" +
      "<span class='stx-ss-src'>" + srcLabel + "</span></div>";

    body.innerHTML = html;
    var cb = body.querySelector("[data-ss-lines]");
    if (cb) cb.onchange = function (e) { ssCfg.showLines = !!e.target.checked; saveSs(); };
  }

  function drawSmartLines() {
    if (!ssCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var show = ssCfg.on && ssCfg.showLines && ssData && ssData.overview;
    if (!show) {
      if (ssCanvas.width) {
        var ctx0 = ssCanvas.getContext("2d");
        ctx0.clearRect(0, 0, ssCanvas.width, ssCanvas.height);
      }
      return;
    }
    var o = of();
    if (!o || !o.candleSeries) return;
    var sc = syncCanvas(ssCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var series = o.candleSeries;
    var rightEdge = w - 64;
    var ov = ssData.overview;

    var lines = [
      { p: Number(ov.longTradersAvgEntryPrice), lbl: "SM Long Ort.", col: "#34d399", dash: [7, 4] },
      { p: Number(ov.shortTradersAvgEntryPrice), lbl: "SM Short Ort.", col: "#f472b6", dash: [7, 4] },
      { p: Number(ov.longWhalesAvgEntryPrice), lbl: "Balina Long", col: "#22d3ee", dash: [2, 3] },
      { p: Number(ov.shortWhalesAvgEntryPrice), lbl: "Balina Short", col: "#fb923c", dash: [2, 3] }
    ];

    ctx.font = "700 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    var usedY = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (!isFinite(ln.p) || ln.p <= 0) continue;
      var y = series.priceToCoordinate(ln.p);
      if (y == null || y < 10 || y > h - 22) continue;
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash(ln.dash);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = ln.col;
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(rightEdge, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.restore();

      var ly = y;
      for (var tries = 0; tries < 6; tries++) {
        var hitY = false;
        for (var u = 0; u < usedY.length; u++) {
          if (Math.abs(usedY[u] - ly) < 19) { hitY = true; break; }
        }
        if (!hitY) break;
        ly += 19;
      }
      usedY.push(ly);
      var txt = ln.lbl + " " + fmtPrice(ln.p);
      var tw = ctx.measureText(txt).width;
      ctx.fillStyle = "rgba(13, 18, 28, 0.88)";
      ctx.fillRect(8, ly - 8, tw + 10, 16);
      ctx.strokeStyle = ln.col;
      ctx.lineWidth = 1;
      ctx.strokeRect(8.5, ly - 7.5, tw + 9, 15);
      ctx.fillStyle = ln.col;
      ctx.fillText(txt, 13, ly);
    }
  }

  function makeDraggable(el, handle) {
    var dragging = false, sx = 0, sy = 0, lx = 0, ly = 0;
    handle.addEventListener("mousedown", function (ev) {
      if (ev.target.tagName === "BUTTON") return;
      dragging = true;
      sx = ev.clientX; sy = ev.clientY;
      var r = el.getBoundingClientRect();
      lx = r.left; ly = r.top;
      ev.preventDefault();
    });
    window.addEventListener("mousemove", function (ev) {
      if (!dragging) return;
      el.style.left = Math.max(6, Math.min(window.innerWidth - 120, lx + (ev.clientX - sx))) + "px";
      el.dataset.dragged = "1";
      el.style.top = Math.max(24, Math.min(window.innerHeight - 50, ly + (ev.clientY - sy))) + "px";
    });
    window.addEventListener("mouseup", function () { dragging = false; });
  }



  // ================================================================== 6. ASİSTAN+ (DIRECTIONAL PROBABILITY ENGINE)
  var apBtn = null, apCard = null, apOpen = false, apRefreshTimer = null;

  function activeKillZoneLabel() {
    var nowMin = (Math.floor((Date.now() + 3 * 3600 * 1000) / 60000)) % 1440;
    if (kzCfg && Array.isArray(kzCfg.zones)) {
      for (var i = 0; i < kzCfg.zones.length; i++) {
        var z = kzCfg.zones[i];
        if (!z.on) continue;
        var s = hmToMin(z.start), e = hmToMin(z.end);
        var inside = s <= e ? (nowMin >= s && nowMin < e) : (nowMin >= s || nowMin < e);
        if (inside) return { active: true, label: z.name + " KZ Aktif" };
      }
    }
    return { active: false, label: "KZ Dışı (TSİ)" };
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function computeAsistanAnalysis() {
    var sym = getSymbol();
    var tf = getActiveTf();
    var c = getCandles();
    var rn = replayNow();
    var n = c ? c.t.length : 0;
    if (c && rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    var curPrice = (c && n > 0) ? c.c[n - 1] : (frData && frData.markPrice ? Number(frData.markPrice) : 0);

    var factors = [];
    var reasons = [];
    var weightedSum = 0;
    var totalWeight = 0;

    function addFactor(name, valText, score, weight, loaded, reason) {
      var dir = !loaded ? "neutral" : (score >= 14 ? "bull" : (score <= -14 ? "bear" : "neutral"));
      var pill = !loaded ? "Yükleniyor" : (score >= 14 ? "Yukarı" : (score <= -14 ? "Aşağı" : "Nötr"));
      factors.push({ name: name, valText: valText, score: score, dir: dir, pill: pill, loaded: loaded });
      if (loaded) {
        weightedSum += clamp(score, -100, 100) * weight;
        totalWeight += weight;
        if (reason) reasons.push(reason);
      }
    }

    // 1. Funding Rate (22%)
    if (frData && isFinite(Number(frData.lastFundingRate))) {
      var frPct = Number(frData.lastFundingRate) * 100;
      var frScore = 0;
      var frWhy = "";
      if (frPct <= -0.004) {
        frScore = clamp((-frPct / 0.035) * 100, 20, 100);
        frWhy = "Funding negatif (" + frPct.toFixed(4) + "%): short tarafı kalabalık, yukarı squeeze yakıtı var.";
      } else if (frPct >= 0.018) {
        frScore = -clamp(((frPct - 0.01) / 0.045) * 100, 22, 100);
        frWhy = "Funding yüksek pozitif (+" + frPct.toFixed(4) + "%): long tarafı aşırı dolu, aşağı temizlik riski.";
      } else {
        frScore = -frPct * 600;
        frWhy = "Funding dengeli (" + (frPct >= 0 ? "+" : "") + frPct.toFixed(4) + "%): tek başına aşırı kalabalık yok.";
      }
      addFactor("Funding Rate (FR)", (frPct >= 0 ? "+" : "") + frPct.toFixed(4) + "%", frScore, 22, true, frWhy);
    } else {
      addFactor("Funding Rate (FR)", "Yükleniyor…", 0, 22, false, "");
    }

    // 2. Smart Signal (28%)
    if (ssData && (ssData.overview || ssData.topPosition || ssData.takerRatio)) {
      var ov = ssData.overview;
      var ratio = ov ? Number(ov.longShortRatio || 0) : (ssData.topPosition ? Number(ssData.topPosition.longShortRatio || 1) : 1);
      if (!isFinite(ratio) || ratio <= 0) ratio = 1;
      var ssScore = clamp((ratio - 1) * 125, -80, 80);
      var extraTxt = "L/S " + ratio.toFixed(2) + "x";
      if (ov && ov.longTraders && ov.shortTraders) {
        var lp = ov.longProfitTraders / Math.max(1, ov.longTraders);
        var sp = ov.shortProfitTraders / Math.max(1, ov.shortTraders);
        ssScore = clamp(ssScore + (lp - sp) * 45, -100, 100);
      }
      if (ssData.takerRatio && isFinite(Number(ssData.takerRatio.buySellRatio))) {
        var tk = Number(ssData.takerRatio.buySellRatio);
        ssScore = clamp(ssScore + (tk - 1) * 40, -100, 100);
      }
      var ssWhy = ssScore >= 14
        ? ("Smart Signal long ağırlıklı (" + extraTxt + "): akıllı para yukarı pozisyonlanıyor.")
        : (ssScore <= -14
          ? ("Smart Signal short ağırlıklı (" + extraTxt + "): akıllı para aşağı pozisyonlanıyor.")
          : ("Smart Signal dengede (" + extraTxt + "): belirgin balina üstünlüğü henüz yok."));
      addFactor("Smart Signal", extraTxt, ssScore, 28, true, ssWhy);
    } else {
      addFactor("Smart Signal", "Yükleniyor…", 0, 28, false, "");
    }

    // 3. Liq Heatmap Magnet Asymmetry (22%)
    var liqSnap = computeLiqSnapshot();
    var sZone = liqSnap && liqSnap.shortZone ? liqSnap.shortZone : null;
    var lZone = liqSnap && liqSnap.longZone ? liqSnap.longZone : null;
    if (sZone || lZone) {
      var pullUp = sZone ? (Math.max(1, sZone.usd) / Math.pow(Math.max(0.12, Math.abs(sZone.distPct)), 1.25)) : 0;
      var pullDn = lZone ? (Math.max(1, lZone.usd) / Math.pow(Math.max(0.12, Math.abs(lZone.distPct)), 1.25)) : 0;
      var liqScore = (pullUp + pullDn) > 0 ? ((pullUp - pullDn) / (pullUp + pullDn)) * 100 : 0;
      var valTxt = (sZone ? ("S " + sZone.distPct.toFixed(2) + "%") : "—") + " / " + (lZone ? ("L " + lZone.distPct.toFixed(2) + "%") : "—");
      var liqWhy = liqScore >= 14 && sZone
        ? ("Üstteki Short Liq (" + fmtPrice(sZone.price) + ", +" + sZone.distPct.toFixed(2) + "%) daha yakın/büyük mıknatıs.")
        : (liqScore <= -14 && lZone
          ? ("Alttaki Long Liq (" + fmtPrice(lZone.price) + ", " + lZone.distPct.toFixed(2) + "%) daha yakın/büyük mıknatıs.")
          : "Yukarı ve aşağı likidasyon mıknatısları birbirine yakın dengede.");
      addFactor("Liq Heatmap Mıknatıs", valTxt, liqScore, 22, true, liqWhy);
    } else {
      addFactor("Liq Heatmap Mıknatıs", "Yükleniyor…", 0, 22, false, "");
    }

    // 4. grok+ Wall Absorption (16%)
    var gp = window.__grokplus;
    if (gp && Array.isArray(gp.signals) && gp.signals.length && curPrice > 0) {
      var bullW = 0, bearW = 0, actBull = 0, actBear = 0;
      var recentCutoff = (c && n > 35) ? c.t[n - 35] : 0;
      for (var i = 0; i < gp.signals.length; i++) {
        var sg = gp.signals[i];
        if (sg.broken) continue;
        var dist = Math.abs(sg.price - curPrice) / curPrice;
        if (dist > 0.025 && sg.t1 < recentCutoff) continue;
        var w = (sg.star ? 2.1 : 1.0) * (1 / Math.max(0.0025, dist + 0.003));
        if (sg.dir === "bull") { bullW += w; actBull++; }
        else if (sg.dir === "bear") { bearW += w; actBear++; }
      }
      var gpScore = (bullW + bearW) > 0 ? ((bullW - bearW) / (bullW + bearW)) * 100 : 0;
      var gpTxt = actBull + " ▲ / " + actBear + " ▼";
      var gpWhy = gpScore >= 14
        ? ("grok+ altta " + actBull + " aktif alıcı duvarı gösteriyor (destek emilimi).")
        : (gpScore <= -14
          ? ("grok+ üstte " + actBear + " aktif satıcı duvarı gösteriyor (direnç emilimi).")
          : "grok+ yakın çevrede dengeli duvar dağılımı gösteriyor.");
      addFactor("grok+ Duvar Emilimi", gpTxt, gpScore, 16, true, gpWhy);
    } else {
      addFactor("grok+ Duvar Emilimi", gp ? "Aktif duvar yok" : "Yükleniyor…", 0, 16, !!gp, "");
    }

    // 5. Short-term Candle Momentum & Volume Delta (12%)
    if (c && n >= 12) {
      var win = Math.min(10, n - 1);
      var upV = 0, dnV = 0;
      for (var i = n - win; i < n; i++) {
        var body = c.c[i] - c.o[i];
        var rng = Math.max(1e-9, c.h[i] - c.l[i]);
        var vol = Math.max(1e-9, c.v[i] || 1);
        var rec = 0.5 + 0.5 * ((i - (n - win)) / win);
        if (body >= 0) upV += (Math.abs(body) / rng) * vol * rec;
        else dnV += (Math.abs(body) / rng) * vol * rec;
      }
      var momScore = (upV + dnV) > 0 ? ((upV - dnV) / (upV + dnV)) * 100 : 0;
      var chgPct = ((c.c[n - 1] - c.c[n - win]) / Math.max(1e-9, c.c[n - win])) * 100;
      var momTxt = (chgPct >= 0 ? "+" : "") + chgPct.toFixed(2) + "% (" + win + " mum)";
      addFactor("Kısa Vade Momentum", momTxt, momScore, 12, true, "");
    } else {
      addFactor("Kısa Vade Momentum", "Yükleniyor…", 0, 12, false, "");
    }

    // 6. Deep Order Book (cautious weight 7% — 25 Dec research showed OB alone doesn't hold OOS)
    var obFresh = obIntelState.sym === sym && obIntelState.samples >= 1 && (Date.now() - obIntelState.lastTs < 35000);
    if (obFresh) {
      addFactor("Order Book (ihtiyatlı)", obIntelState.valText, obIntelState.score, 7, true, obIntelState.reason);
    } else {
      addFactor("Order Book (ihtiyatlı)", "Derinlik bekleniyor…", 0, 7, false, "");
    }

    var rawScore = totalWeight > 0 ? (weightedSum / totalWeight) : 0;
    var prob = Math.round(clamp(50 + Math.abs(rawScore) * 0.42, 50, 92));
    var upPct = rawScore >= 0 ? prob : (100 - prob);
    var dnPct = 100 - upPct;

    var verdictClass = "neutral", verdictLabel = "◆ KARARSIZ / BEKLE";
    if (rawScore >= 22) { verdictClass = "bull"; verdictLabel = "▲ KUVVETLİ YUKARI"; }
    else if (rawScore <= -22) { verdictClass = "bear"; verdictLabel = "▼ KUVVETLİ AŞAĞI"; }
    else if (rawScore >= 11) { verdictClass = "bull"; verdictLabel = "↗ HAFİF YUKARI"; }
    else if (rawScore <= -11) { verdictClass = "bear"; verdictLabel = "↘ HAFİF AŞAĞI"; }

    return {
      symbol: sym,
      tf: tf,
      curPrice: curPrice,
      rawScore: rawScore,
      prob: prob,
      upPct: upPct,
      dnPct: dnPct,
      verdictClass: verdictClass,
      verdictLabel: verdictLabel,
      kz: activeKillZoneLabel(),
      factors: factors,
      reasons: reasons.slice(0, 4),
      shortZone: sZone,
      longZone: lZone,
      updatedAt: nowTsiClock()
    };
  }

  function renderApCard() {
    if (!apCard || !apOpen) return;
    var a = computeAsistanAnalysis();
    var symEl = apCard.querySelector("[data-ap-sym]");
    if (symEl) symEl.textContent = a.symbol + " · " + a.tf;
    var kzEl = apCard.querySelector("[data-ap-kz]");
    if (kzEl) {
      kzEl.textContent = a.kz.label;
      kzEl.className = "stx-ap-kz" + (a.kz.active ? "" : " off");
    }
    var body = apCard.querySelector(".stx-ap-body");
    if (!body) return;

    var fHtml = "";
    for (var i = 0; i < a.factors.length; i++) {
      var f = a.factors[i];
      fHtml +=
        "<div class='stx-ap-frow'>" +
        "<span class='stx-ap-fname'>" + f.name + "</span>" +
        "<span class='stx-ap-fval'>" + f.valText + "</span>" +
        "<span class='stx-ap-pill " + f.dir + "'>" + f.pill + "</span>" +
        "</div>";
    }

    var whyHtml = "";
    for (var j = 0; j < a.reasons.length; j++) {
      whyHtml += "<li>" + a.reasons[j] + "</li>";
    }
    if (!whyHtml) whyHtml = "<li>Canlı veriler yükleniyor, birkaç saniye içinde güncellenecek…</li>";

    var sTxt = a.shortZone
      ? (fmtPrice(a.shortZone.price) + " (+" + a.shortZone.distPct.toFixed(2) + "%)")
      : "Görünür aralıkta yok";
    var lTxt = a.longZone
      ? (fmtPrice(a.longZone.price) + " (" + a.longZone.distPct.toFixed(2) + "%)")
      : "Görünür aralıkta yok";

    var tabsHtml =
      "<div class='stx-ap-tabs'>" +
      "<button type='button' class='stx-ap-tab" + (apTab === "summary" ? " active" : "") + "' data-ap-tab='summary'>Özet</button>" +
      "<button type='button' class='stx-ap-tab" + (apTab === "strats" ? " active" : "") + "' data-ap-tab='strats'>Stratejiler &amp; Test (" + stratList.length + ")</button>" +
      "</div>";
    if (apTab === "strats") {
      body.innerHTML = tabsHtml + renderStratTabHtml();
      body.querySelectorAll("[data-ap-tab]").forEach(function (tb) {
        tb.addEventListener("click", function () { apTab = tb.getAttribute("data-ap-tab"); renderApCard(); });
      });
      bindStratEvents(body);
      return;
    }
    var actHits = getActiveStrategiesNow();
    var actHtml = "<div class='stx-ap-actstr'><div class='stx-ap-actstr-t'>Aktif Testli Stratejiler (" + actHits.length + ")</div>";
    if (!actHits.length) {
      actHtml += "<div class='stx-obi-muted'>Son kapanan mumda aktif strateji sinyali yok.</div>";
    } else {
      actHtml += actHits.map(function (h) {
        var dirCls = h.dir > 0 ? "bull" : "bear";
        var dirLbl = h.dir > 0 ? "LONG" : "SHORT";
        var btTxt = h.forward
          ? "İleri gözlem"
          : (h.bt ? ("OOS " + (h.bt.oos.expR >= 0 ? "+" : "") + h.bt.oos.expR + "R · %" + h.bt.oos.winRate) : "Test edilmedi");
        return "<div class='stx-ap-actstr-r'><span>" + pnEsc(h.strat.name) + "</span><b class='" + dirCls + "'>" + dirLbl + " · " + pnEsc(btTxt) + "</b></div>";
      }).join("");
    }
    actHtml += "</div>";

    body.innerHTML = tabsHtml +
      "<div class='stx-ap-verdict " + a.verdictClass + "'>" +
      "<div class='stx-ap-vtop'>" +
      "<span class='stx-ap-vlabel'>" + a.verdictLabel + "</span>" +
      "<span class='stx-ap-vpct'>%" + a.prob + "</span>" +
      "</div>" +
      "<div class='stx-ap-bar'>" +
      "<div class='stx-ap-bar-up' style='width:" + a.upPct + "%'></div>" +
      "<div class='stx-ap-bar-dn' style='width:" + a.dnPct + "%'></div>" +
      "</div>" +
      "<div class='stx-ap-vmeta'><span>Yukarı %" + a.upPct + "</span><span>Fiyat: " + fmtPrice(a.curPrice) + "</span><span>Aşağı %" + a.dnPct + "</span></div>" +
      "</div>" +
      "<div class='stx-ap-factors'>" + fHtml + "</div>" +
      "<div class='stx-ap-why'><div class='stx-ap-why-t'>Neden bu yön?</div><ul>" + whyHtml + "</ul></div>" +
      "<div class='stx-ap-targets'>" +
      "<div class='stx-ap-tbox'><span>En Yakın Short Liq (Üst Hedef)</span><b style='color:#f472b6'>" + sTxt + "</b></div>" +
      "<div class='stx-ap-tbox'><span>En Yakın Long Liq (Alt Hedef)</span><b style='color:#34d399'>" + lTxt + "</b></div>" +
      "</div>" +
      actHtml +
      "<div class='stx-ap-foot'><span>Güncelleme: " + a.updatedAt + "</span><span>Canlı veri özeti · YTD</span></div>";
    body.querySelectorAll("[data-ap-tab]").forEach(function (tb) {
      tb.addEventListener("click", function () { apTab = tb.getAttribute("data-ap-tab"); renderApCard(); });
    });
  }

  function setApOpen(next) {
    apOpen = !!next;
    if (apBtn) apBtn.classList.toggle("active", apOpen);
    if (apCard) {
      if (apOpen && !apCard.dataset.dragged) {
        var _hdrA = document.querySelector("header.toolbar");
        var _topA = (_hdrA && !document.body.classList.contains("stx-topbar-collapsed")) ? (Math.round(_hdrA.getBoundingClientRect().bottom) + 14) : 28;
        apCard.style.top = _topA + "px";
      }
      apCard.classList.toggle("hidden", !apOpen);
    }
    if (apRefreshTimer) { clearInterval(apRefreshTimer); apRefreshTimer = null; }
    obSyncBgPolling();
    if (apOpen) {
      fetchFunding(false);
      fetchSmartSignal(false);
      fetchOi(false);
      renderApCard();
      setTimeout(function () { if (apTab === "summary") renderApCard(); }, 1200);
      apRefreshTimer = setInterval(function () { if (apTab === "summary") renderApCard(); }, 4000);
    }
  }

  // ================================================================== 5. COLLAPSIBLE TOPBAR ARROW
  var TB_LS = "strix_topbar_collapsed";
  var tbCollapsed = false;
  try { tbCollapsed = localStorage.getItem(TB_LS) === "1"; } catch (e) {}
  var tbToggleBtn = null;

  function closeAllPopovers() {
    document.querySelectorAll(".popover, .stx-pop, .grokplus-pop").forEach(function (el) {
      el.classList.add("hidden");
    });
  }

  function syncTopbarTogglePos() {
    if (!tbToggleBtn) return;
    if (tbCollapsed) {
      tbToggleBtn.style.top = "0px";
    } else {
      var hdr = document.querySelector("header.toolbar");
      var topPx = hdr ? Math.max(0, Math.round(hdr.getBoundingClientRect().bottom)) : 0;
      tbToggleBtn.style.top = topPx + "px";
    }
  }

  function triggerChartResize() {
    function doResize() {
      var chartEl = document.getElementById("chart");
      var o = of();
      if (chartEl && o && o.chart) {
        try {
          if (typeof o.chart.resize === "function") {
            o.chart.resize(chartEl.clientWidth, chartEl.clientHeight);
          } else if (typeof o.chart.applyOptions === "function") {
            o.chart.applyOptions({ width: chartEl.clientWidth, height: chartEl.clientHeight });
          }
        } catch (e) {}
      }
      window.dispatchEvent(new Event("resize"));
      syncTopbarTogglePos();
    }
    doResize();
    requestAnimationFrame(doResize);
    setTimeout(doResize, 80);
  }

  function applyTopbarState(collapsed, persist) {
    tbCollapsed = !!collapsed;
    document.body.classList.toggle("stx-topbar-collapsed", tbCollapsed);
    if (tbToggleBtn) {
      tbToggleBtn.textContent = tbCollapsed ? "▼" : "▲";
      tbToggleBtn.title = tbCollapsed ? "Menüyü aç" : "Menüyü gizle";
      tbToggleBtn.setAttribute("aria-label", tbToggleBtn.title);
      tbToggleBtn.setAttribute("aria-expanded", tbCollapsed ? "false" : "true");
    }
    if (persist) {
      try { localStorage.setItem(TB_LS, tbCollapsed ? "1" : "0"); } catch (e) {}
    }
    closeAllPopovers();
    // Keep Smart Signal card cleanly inside viewport when collapsing/expanding
    if (ssCard) {
      var curTop = parseInt(ssCard.style.top || "", 10);
      if (tbCollapsed && (!curTop || curTop > 100)) ssCard.style.top = "28px";
      else if (!tbCollapsed && curTop === 28) ssCard.style.top = "142px";
    }
    triggerChartResize();
  }

  function ensureTopbarToggle() {
    if (tbToggleBtn) return;
    tbToggleBtn = document.createElement("button");
    tbToggleBtn.id = "stx-topbar-toggle";
    tbToggleBtn.type = "button";
    tbToggleBtn.className = "stx-topbar-toggle";
    tbToggleBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      applyTopbarState(!tbCollapsed, true);
    });
    document.body.appendChild(tbToggleBtn);
    applyTopbarState(tbCollapsed, false);
    window.addEventListener("resize", syncTopbarTogglePos);
    var hdr = document.querySelector("header.toolbar");
    if (hdr && typeof ResizeObserver !== "undefined") {
      new ResizeObserver(syncTopbarTogglePos).observe(hdr);
    }
  }

  // ================================================================== UI BOOTSTRAP
  function ensureUi() {
    var tbFeat = document.querySelector(".tb-features") || document.querySelector("header.toolbar");
    var tbData = document.querySelector(".tb-data");
    var chartEl = document.getElementById("chart");
    if (!tbFeat || !chartEl) return;

    // 3. Funding Rate Pill (always visible in toolbar)
    if (!frPill) {
      frPill = document.createElement("button");
      frPill.id = "stx-fr-pill";
      frPill.type = "button";
      frPill.className = "stx-fr-pill";
      frPill.textContent = "FR: …";
      if (tbData) tbData.appendChild(frPill);
      else tbFeat.insertBefore(frPill, tbFeat.firstChild);

      frPop = document.createElement("div");
      frPop.id = "stx-fr-pop";
      frPop.className = "stx-pop hidden";
      document.body.appendChild(frPop);

      frPill.addEventListener("click", function (ev) {
        ev.stopPropagation();
        frPop.classList.toggle("hidden");
        if (!frPop.classList.contains("hidden")) {
          renderFrPop();
          placePop(frPop, frPill);
          fetchFunding(true);
        }
      });
    }

    // 1. Kill Zone split button
    if (!kzBtn) {
      var wrap = document.createElement("div");
      wrap.className = "split";
      kzBtn = document.createElement("button");
      kzBtn.id = "kz-toggle";
      kzBtn.className = "btn stx-kz-btn" + (kzCfg.on ? " active" : "");
      kzBtn.textContent = "Kill Zone";
      kzBtn.title = "Tokyo, London ve New York Kill Zone seans bantları";
      kzCaret = document.createElement("button");
      kzCaret.className = "btn caret";
      kzCaret.innerHTML = "&#9662;";
      kzCaret.title = "Kill Zone saat ayarları";
      wrap.appendChild(kzBtn);
      wrap.appendChild(kzCaret);
      tbFeat.appendChild(wrap);

      kzPop = document.createElement("div");
      kzPop.id = "stx-kz-pop";
      kzPop.className = "stx-pop hidden";
      document.body.appendChild(kzPop);
      renderKzPop();

      kzBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        kzCfg.on = !kzCfg.on;
        saveKz();
        kzBtn.classList.toggle("active", kzCfg.on);
        if (kzCanvas) kzCanvas.classList.toggle("hidden", !kzCfg.on);
      });
      kzCaret.addEventListener("click", function (ev) {
        ev.stopPropagation();
        kzPop.classList.toggle("hidden");
        if (!kzPop.classList.contains("hidden")) { renderKzPop(); placePop(kzPop, kzBtn); }
      });

      kzCanvas = document.createElement("canvas");
      kzCanvas.id = "stx-kz-canvas";
      kzCanvas.className = "stx-canvas" + (kzCfg.on ? "" : " hidden");
      chartEl.appendChild(kzCanvas);
    }

    // 2. Multi-Exchange Liq Heatmap split button
    if (!liqBtn) {
      var wrapL = document.createElement("div");
      wrapL.className = "split";
      liqBtn = document.createElement("button");
      liqBtn.id = "liq-toggle";
      liqBtn.className = "btn stx-liq-btn" + (liqCfg.on ? " active" : "");
      liqBtn.textContent = "Liq Heatmap";
      liqBtn.title = "Çoklu borsa canlı likidasyon akışı + tahmini OI kaldıraç kümeleri";
      liqCaret = document.createElement("button");
      liqCaret.className = "btn caret";
      liqCaret.innerHTML = "&#9662;";
      liqCaret.title = "Liq Heatmap katman ayarları";
      wrapL.appendChild(liqBtn);
      wrapL.appendChild(liqCaret);
      tbFeat.appendChild(wrapL);

      liqPop = document.createElement("div");
      liqPop.id = "stx-liq-pop";
      liqPop.className = "stx-pop hidden";
      document.body.appendChild(liqPop);
      renderLiqPop();

      liqBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        liqCfg.on = !liqCfg.on;
        saveLiq();
        liqBtn.classList.toggle("active", liqCfg.on);
        if (liqCanvas) liqCanvas.classList.toggle("hidden", !liqCfg.on);
        if (liqCfg.on) {
          fetchOi(true);
          if (liqCfg.showLive) connectMultiExchangeWs(getSymbol());
        } else {
          closeAllLiqWs();
        }
        updateLiqPopMeta();
      });
      liqCaret.addEventListener("click", function (ev) {
        ev.stopPropagation();
        liqPop.classList.toggle("hidden");
        if (!liqPop.classList.contains("hidden")) { renderLiqPop(); placePop(liqPop, liqBtn); }
      });

      liqCanvas = document.createElement("canvas");
      liqCanvas.id = "stx-liq-canvas";
      liqCanvas.className = "stx-canvas" + (liqCfg.on ? "" : " hidden");
      chartEl.appendChild(liqCanvas);
    }

    // 4. Binance Smart Signal button + floating card
    if (!ssBtn) {
      ssBtn = document.createElement("button");
      ssBtn.id = "ss-toggle";
      ssBtn.className = "btn stx-ss-btn" + (ssCfg.on ? " active" : "");
      ssBtn.textContent = "Smart Signal";
      ssBtn.title = "Binance Smart Signal · Smart Money & Balina pozisyonları ve ortalama giriş çizgileri";
      tbFeat.appendChild(ssBtn);

      ssCard = document.createElement("div");
      ssCard.id = "stx-ss-card";
      ssCard.className = "stx-ss-card" + (ssCfg.on ? "" : " hidden") + (ssCfg.collapsed ? " collapsed" : "");
      ssCard.innerHTML =
        "<div class='stx-ss-head'>" +
        "<div class='stx-ss-title'><span>Smart Signal</span><span class='stx-ss-sym' data-ss-sym>" + getSymbol() + "</span></div>" +
        "<div class='stx-ss-acts'>" +
        "<button type='button' class='stx-pop-close' data-ss-min title='Küçült'>—</button>" +
        "<button type='button' class='stx-pop-close' data-ss-close title='Kapat'>✕</button>" +
        "</div></div>" +
        "<div class='stx-ss-body'></div>";
      document.body.appendChild(ssCard);
      makeDraggable(ssCard, ssCard.querySelector(".stx-ss-head"));

      ssBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        ssCfg.on = !ssCfg.on;
        saveSs();
        ssBtn.classList.toggle("active", ssCfg.on);
        ssCard.classList.toggle("hidden", !ssCfg.on);
        if (ssCanvas) ssCanvas.classList.toggle("hidden", !ssCfg.on);
        if (ssCfg.on) { renderSsCard(); fetchSmartSignal(true); }
      });
      ssCard.querySelector("[data-ss-min]").addEventListener("click", function () {
        ssCfg.collapsed = !ssCfg.collapsed;
        saveSs();
        ssCard.classList.toggle("collapsed", ssCfg.collapsed);
      });
      ssCard.querySelector("[data-ss-close]").addEventListener("click", function () {
        ssCfg.on = false; saveSs();
        ssBtn.classList.remove("active");
        ssCard.classList.add("hidden");
        if (ssCanvas) ssCanvas.classList.add("hidden");
      });

      ssCanvas = document.createElement("canvas");
      ssCanvas.id = "stx-ss-canvas";
      ssCanvas.className = "stx-canvas" + (ssCfg.on ? "" : " hidden");
      chartEl.appendChild(ssCanvas);
    }

    // 5. Asistan+ toolbar button (right next to Smart Signal) + floating modal card
    if (!apBtn) {
      apBtn = document.createElement("button");
      apBtn.id = "asistan-toggle";
      apBtn.className = "btn stx-ap-btn";
      apBtn.textContent = "Asistan+";
      apBtn.title = "Asistan+ · Funding, Smart Signal, Liq Heatmap ve grok+ verileriyle anlık yön ihtimali";
      tbFeat.appendChild(apBtn);

      apCard = document.createElement("div");
      apCard.id = "stx-ap-card";
      apCard.className = "stx-ap-card hidden";
      apCard.innerHTML =
        "<div class='stx-ap-head'>" +
        "<div class='stx-ap-title'><span>✨ Asistan+</span><span class='stx-ss-sym' data-ap-sym>" + getSymbol() + "</span><span class='stx-ap-kz off' data-ap-kz>KZ</span></div>" +
        "<div class='stx-ss-acts'>" +
        "<button type='button' class='stx-pop-close' data-ap-refresh title='Yenile'>↻</button>" +
        "<button type='button' class='stx-pop-close' data-ap-close title='Kapat'>✕</button>" +
        "</div></div>" +
        "<div class='stx-ap-body'></div>";
      document.body.appendChild(apCard);
      makeDraggable(apCard, apCard.querySelector(".stx-ap-head"));

      apBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        setApOpen(!apOpen);
      });
      apCard.querySelector("[data-ap-refresh]").addEventListener("click", function () {
        fetchFunding(true);
        fetchSmartSignal(true);
        fetchOi(true);
        renderApCard();
      });
      apCard.querySelector("[data-ap-close]").addEventListener("click", function () {
        setApOpen(false);
      });
    }

    // Inject Liq Heatmap checkbox inside TG Mesaj popover (#tg-pop)
    ensureTgLiqCheckbox();

    // Outside click closes popovers
    document.addEventListener("click", function (ev) {
      if (frPop && !frPop.classList.contains("hidden") && !frPop.contains(ev.target) && ev.target !== frPill) frPop.classList.add("hidden");
      if (kzPop && !kzPop.classList.contains("hidden") && !kzPop.contains(ev.target) && ev.target !== kzCaret && ev.target !== kzBtn) kzPop.classList.add("hidden");
      if (liqPop && !liqPop.classList.contains("hidden") && !liqPop.contains(ev.target) && ev.target !== liqCaret && ev.target !== liqBtn) liqPop.classList.add("hidden");
    });
  }

  var lastWatchedSym = "";
  function checkSymbolSwitch() {
    var sym = getSymbol();
    if (sym !== lastWatchedSym) {
      lastWatchedSym = sym;
      if (frData && frData.symbol !== sym) { frData = null; updateFrPill(); }
      if (ssData && ssData.symbol !== sym) { ssData = null; renderSsCard(); }
      fetchFunding(true);
      if (liqCfg.on || apOpen) fetchOi(true);
      if (ssCfg.on || apOpen) fetchSmartSignal(true);
      if (apOpen) renderApCard();
    }
  }

  function loop() {
    drawKillZones();
    drawLiqHeatmap();
    drawSmartLines();
    drawVpZones();
    drawManualZones();
    drawReversals();
    drawIctPa();
    if (window.__STRIX_NZ_DRAW__) window.__STRIX_NZ_DRAW__();
    requestAnimationFrame(loop);
  }

  // Verified active Binance USDT-M perpetual contracts (exchangeInfo + OI + funding + ratios + trades, 2026-12-28).
  // Option values stay the exact Binance symbol; only the visible label gets a friendly name.
  var CURATED_SYMBOLS = [
    ["BTCUSDT", ""], ["ETHUSDT", ""], ["SOLUSDT", ""],
    ["PAXGUSDT", "Altın PAXG"], ["XAUUSDT", "Altın"], ["XAUTUSDT", "Altın XAUT"],
    ["XAGUSDT", "Gümüş"], ["CLUSDT", "Petrol WTI"], ["BZUSDT", "Petrol Brent"],
    ["XRPUSDT", ""], ["BNBUSDT", ""], ["DOGEUSDT", ""], ["HYPEUSDT", ""], ["ADAUSDT", ""],
    ["SUIUSDT", ""], ["LINKUSDT", ""], ["LTCUSDT", ""], ["AVAXUSDT", ""], ["NEARUSDT", ""],
    ["TAOUSDT", ""], ["1000PEPEUSDT", ""], ["TRXUSDT", ""], ["DOTUSDT", ""], ["ENAUSDT", ""],
    ["WLDUSDT", ""], ["UNIUSDT", ""]
  ];
  var curatedSet = {};
  CURATED_SYMBOLS.forEach(function (x) { curatedSet[x[0]] = 1; });

  function ensureSymbolOptions() {
    var sel = document.getElementById("symbol");
    if (!sel || !sel.options.length) return; // wait until the app filled the list from /api/symbols
    var localGroup = null, existing = {}, missing = false;
    for (var i = 0; i < sel.children.length; i++) {
      if (sel.children[i].tagName === "OPTGROUP") localGroup = sel.children[i];
    }
    for (var j = 0; j < sel.options.length; j++) existing[sel.options[j].value] = sel.options[j];
    for (var k = 0; k < CURATED_SYMBOLS.length; k++) if (!existing[CURATED_SYMBOLS[k][0]]) missing = true;
    var labelsWrong = false;
    CURATED_SYMBOLS.forEach(function (x) {
      var o = existing[x[0]];
      if (o && x[1] && o.textContent !== x[0] + " (" + x[1] + ")") labelsWrong = true;
    });
    if (!missing && !labelsWrong && sel.getAttribute("data-stx-pairs") === "1") return;
    var was = sel.value;
    var extras = [];
    for (var m = 0; m < sel.options.length; m++) {
      var op = sel.options[m];
      if (!curatedSet[op.value] && !(op.parentNode && op.parentNode.tagName === "OPTGROUP")) extras.push(op.value);
    }
    var localNodes = localGroup ? Array.prototype.slice.call(localGroup.children) : [];
    sel.replaceChildren();
    CURATED_SYMBOLS.forEach(function (x) {
      sel.add(new Option(x[1] ? x[0] + " (" + x[1] + ")" : x[0], x[0]));
    });
    extras.forEach(function (v) { sel.add(new Option(v, v)); });
    if (localGroup) {
      var g = document.createElement("optgroup");
      g.label = localGroup.label || "Local data";
      localNodes.forEach(function (n) { if (!curatedSet[n.value]) g.appendChild(n); });
      if (g.children.length) sel.appendChild(g);
    }
    if (was) sel.value = was;
    sel.setAttribute("data-stx-pairs", "1");
  }


  // ================================================================== 7-10. ORDER BOOK · BÖLGELER · TREND · DÖNÜŞ İŞARETLERİ (v9 panels)
  function pnEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function pnLoad(key, def) {
    try {
      var raw = JSON.parse(localStorage.getItem(key) || "null");
      if (raw && typeof raw === "object") return Object.assign({}, def, raw);
    } catch (e) {}
    return Object.assign({}, def);
  }
  function pnSave(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
  function pnDecimals(step) {
    var s = Number(step);
    if (!isFinite(s) || s <= 0) return 2;
    var str = s.toFixed(12).replace(/0+$/, "");
    var i = str.indexOf(".");
    return i < 0 ? 0 : str.length - i - 1;
  }
  function pnFmtP(p, dec) {
    if (!isFinite(p)) return "—";
    return Number(p).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function pnFmtQ(q) {
    if (!isFinite(q)) return "—";
    var a = Math.abs(q);
    if (a >= 1e9) return (q / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return (q / 1e6).toFixed(2) + "M";
    if (a >= 1e4) return (q / 1e3).toFixed(1) + "K";
    if (a >= 100) return q.toFixed(0);
    if (a >= 1) return q.toFixed(2);
    return q.toFixed(3);
  }
  function pnLastPrice() {
    var c = getCandles();
    if (!c) return NaN;
    var n = c.t.length;
    var rn = replayNow();
    if (rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    return n > 0 ? Number(c.c[n - 1]) : NaN;
  }
  function pnTopBelowToolbar() {
    var hdr = document.querySelector("header.toolbar");
    return (hdr && !document.body.classList.contains("stx-topbar-collapsed")) ? (Math.round(hdr.getBoundingClientRect().bottom) + 12) : 26;
  }
  // Shared floating panel behaviour: draggable, collapsible, position + open state in localStorage.
  function pnMakePanel(opts) {
    var st = pnLoad(opts.ls, { open: false, collapsed: false, left: null, top: null });
    st.open = !!st.open;
    var panel = document.createElement("div");
    panel.id = opts.id;
    panel.className = "stx-fp " + opts.cls + (st.open ? "" : " hidden") + (st.collapsed ? " collapsed" : "");
    panel.innerHTML =
      "<div class='stx-fp-head'>" +
      "<div class='stx-fp-title'>" + opts.title + " <span class='stx-ss-sym' data-fp-sym>" + pnEsc(getSymbol()) + "</span></div>" +
      "<div class='stx-ss-acts'>" +
      "<button type='button' class='stx-pop-close' data-fp-min title='Küçült / Büyüt'>—</button>" +
      "<button type='button' class='stx-pop-close' data-fp-close title='Kapat'>✕</button>" +
      "</div></div>" +
      "<div class='stx-fp-body'>" + opts.body + "</div>";
    document.body.appendChild(panel);
    function placeDefault() {
      if (panel.dataset.dragged) return;
      var lb = document.getElementById("live-bar");
      var base = pnTopBelowToolbar();
      if (lb && !lb.classList.contains("hidden")) base = Math.max(base, Math.round(lb.getBoundingClientRect().bottom) + 10);
      panel.style.top = (base + opts.defTopExtra) + "px";
    }
    if (isFinite(st.left) && st.left !== null && isFinite(st.top) && st.top !== null) {
      panel.style.left = Math.max(4, Math.min(window.innerWidth - 80, st.left)) + "px";
      panel.style.top = Math.max(4, Math.min(window.innerHeight - 40, st.top)) + "px";
      panel.dataset.dragged = "1";
    } else {
      panel.style.left = opts.defLeft + "px";
      panel.style.top = pnTopBelowToolbar() + opts.defTopExtra + "px";
    }
    var head = panel.querySelector(".stx-fp-head");
    makeDraggable(panel, head);
    function savePos() {
      if (!panel.dataset.dragged) return;
      var r = panel.getBoundingClientRect();
      st.left = Math.round(r.left); st.top = Math.round(r.top);
      pnSave(opts.ls, st);
    }
    window.addEventListener("mouseup", function () { setTimeout(savePos, 0); });
    var btn = document.createElement("button");
    btn.id = opts.btnId;
    btn.type = "button";
    btn.className = "btn " + opts.btnCls + (st.open ? " active" : "");
    btn.textContent = opts.btnText;
    btn.title = opts.btnTitle;
    opts.toolbar.appendChild(btn);
    function setOpen(next) {
      st.open = !!next;
      pnSave(opts.ls, st);
      btn.classList.toggle("active", st.open);
      panel.classList.toggle("hidden", !st.open);
      if (st.open) { placeDefault(); setTimeout(placeDefault, 400); }
      if (opts.onToggle) opts.onToggle(st.open);
    }
    btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOpen(!st.open); });
    panel.querySelector("[data-fp-close]").addEventListener("click", function () { setOpen(false); });
    panel.querySelector("[data-fp-min]").addEventListener("click", function () {
      st.collapsed = !st.collapsed;
      pnSave(opts.ls, st);
      panel.classList.toggle("collapsed", st.collapsed);
    });
    setTimeout(placeDefault, 600);
    setTimeout(placeDefault, 2500);
    window.addEventListener("resize", placeDefault);
    return {
      panel: panel, btn: btn, state: st,
      isOpen: function () { return st.open; },
      setOpen: setOpen,
      save: function () { pnSave(opts.ls, st); },
      setSym: function () { var s = panel.querySelector("[data-fp-sym]"); if (s) s.textContent = getSymbol(); }
    };
  }

  // ------------------------------------------------------------------ 7. ORDER BOOK PANEL
  var OB_META = {
    BTCUSDT: [0.1, 3], ETHUSDT: [0.01, 3], SOLUSDT: [0.01, 2], PAXGUSDT: [0.01, 3], XAUUSDT: [0.01, 3],
    XAUTUSDT: [0.01, 3], XAGUSDT: [0.01, 3], CLUSDT: [0.01, 2], BZUSDT: [0.01, 2], XRPUSDT: [0.0001, 1],
    BNBUSDT: [0.01, 2], DOGEUSDT: [0.00001, 0], HYPEUSDT: [0.001, 2], ADAUSDT: [0.0001, 0], SUIUSDT: [0.0001, 1],
    LINKUSDT: [0.001, 2], LTCUSDT: [0.01, 3], AVAXUSDT: [0.001, 0], NEARUSDT: [0.001, 0], TAOUSDT: [0.01, 3],
    "1000PEPEUSDT": [0.0000001, 0], TRXUSDT: [0.00001, 0], DOTUSDT: [0.0001, 1], ENAUSDT: [0.00001, 0],
    WLDUSDT: [0.0001, 0], UNIUSDT: [0.001, 0]
  };
  var OB_LS = "strix_ob_panel_v1";
  var obUi = null, obWs = null, obGen = 0, obRetry = 0, obReTimer = null, obWatchTimer = null, obRestTimer = null;
  var obLastMsg = 0, obWsBook = null, obRestBook = null, obSym = "", obStatus = "kapalı", obRenderPending = false;
  var obLastUpdateId = 0, obUpdates = 0;

  function obMeta(sym) {
    var m = OB_META[sym];
    if (m) return { tick: m[0], qdec: m[1] };
    var p = pnLastPrice();
    var tick = !isFinite(p) ? 0.01 : (p >= 1000 ? 0.1 : p >= 10 ? 0.01 : p >= 1 ? 0.001 : p >= 0.01 ? 0.00001 : 0.0000001);
    return { tick: tick, qdec: 3 };
  }
  function obGroupMult() { return Math.max(1, Number(obUi && obUi.state.group) || 1); }

  function obSetStatus(s) {
    obStatus = s;
    if (!obUi) return;
    var el = obUi.panel.querySelector("[data-ob-status]");
    if (el) { el.textContent = s; el.className = "stx-ob-status" + (s === "canlı" ? " ok" : (s.indexOf("REST") >= 0 ? " warn" : "")); }
  }

  function obCloseWs() {
    obGen++;
    if (obReTimer) { clearTimeout(obReTimer); obReTimer = null; }
    if (obWs) {
      try { obWs.onopen = obWs.onmessage = obWs.onclose = obWs.onerror = null; obWs.close(); } catch (e) {}
      obWs = null;
    }
  }
  function obConnect(sym) {
    obCloseWs();
    if (!obUi || !obUi.isOpen()) return;
    var gen = obGen;
    obSetStatus("bağlanıyor");
    try {
      var ws = new WebSocket("wss://fstream.binance.com/ws/" + sym.toLowerCase() + "@depth20@100ms");
      obWs = ws;
      ws.onopen = function () {
        if (gen !== obGen) { try { ws.close(); } catch (e) {} return; }
        obRetry = 0;
        obLastMsg = Date.now();
      };
      ws.onmessage = function (ev) {
        if (gen !== obGen) return;
        obLastMsg = Date.now();
        try {
          var d = JSON.parse(ev.data);
          var b = d.b || d.bids, a = d.a || d.asks;
          if (!b || !a) return;
          if (d.s && String(d.s).toUpperCase() !== sym) return;
          obWsBook = {
            bids: b.map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }),
            asks: a.map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }),
            ts: Date.now()
          };
          obUpdates++;
          obSetStatus("canlı");
          obScheduleRender();
        } catch (e) {}
      };
      ws.onerror = function () {};
      ws.onclose = function () {
        if (gen !== obGen) return;
        obWs = null;
        if (!obUi.isOpen()) return;
        obSetStatus(obRestBook ? "REST yedek" : "yeniden bağlanıyor");
        var delay = Math.min(30000, 1500 * Math.pow(2, Math.min(4, obRetry++)));
        obReTimer = setTimeout(function () { if (gen === obGen) obConnect(sym); }, delay);
      };
    } catch (e) {
      obSetStatus("REST yedek");
    }
  }
  async function obFetchRest(sym) {
    try {
      var r = await fetch("https://fapi.binance.com/fapi/v1/depth?symbol=" + encodeURIComponent(sym) + "&limit=500");
      if (!r.ok) return;
      var d = await r.json();
      if (getSymbol() !== sym || !obUi || !obUi.isOpen()) return;
      obRestBook = {
        bids: (d.bids || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }),
        asks: (d.asks || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }),
        ts: Date.now()
      };
      obAnalyzeSnapshot(sym, obRestBook.bids, obRestBook.asks);
      var wsFresh = obWsBook && Date.now() - obWsBook.ts < 5000;
      if (!wsFresh) { obSetStatus("REST yedek"); obScheduleRender(); }
      else if (obGroupMult() > 1) obScheduleRender();
    } catch (e) {}
  }
  function obMerged() {
    var ws = obWsBook && Date.now() - obWsBook.ts < 6000 ? obWsBook : null;
    var rest = obRestBook;
    if (!ws) return rest ? { bids: rest.bids, asks: rest.asks } : null;
    if (!rest || obGroupMult() <= 1) return { bids: ws.bids, asks: ws.asks };
    var bids = ws.bids.slice(), asks = ws.asks.slice();
    var lowBid = bids.length ? bids[bids.length - 1][0] : -Infinity;
    var highAsk = asks.length ? asks[asks.length - 1][0] : Infinity;
    rest.bids.forEach(function (x) { if (x[0] < lowBid) bids.push(x); });
    rest.asks.forEach(function (x) { if (x[0] > highAsk) asks.push(x); });
    return { bids: bids, asks: asks };
  }
  function obGroupLevels(levels, g, isBid) {
    if (g <= 1.0000001 * 0 + obTickCache) {
      // fallthrough handled below
    }
    var out = [], map = {};
    var eps = g * 1e-6;
    for (var i = 0; i < levels.length; i++) {
      var p = levels[i][0], q = levels[i][1];
      if (!(q > 0)) continue;
      var k = isBid ? Math.floor(p / g + 1e-6) : Math.ceil(p / g - 1e-6);
      var key = String(k);
      if (!map[key]) { map[key] = { price: k * g, size: 0 }; out.push(map[key]); }
      map[key].size += q;
    }
    out.sort(function (a, b) { return isBid ? b.price - a.price : a.price - b.price; });
    return out;
  }
  var obTickCache = 0.1;

  function obScheduleRender() {
    if (obRenderPending) return;
    obRenderPending = true;
    setTimeout(function () { obRenderPending = false; obRender(); }, 180);
  }
  function obRowHtml(lv, side, maxCum, dec, wallThr) {
    var cumPct = maxCum > 0 ? Math.min(100, lv.cum / maxCum * 100) : 0;
    var sizePct = maxCum > 0 ? Math.min(100, lv.size / maxCum * 100) : 0;
    var wall = lv.size >= wallThr && wallThr > 0;
    return "<div class='stx-ob-row " + side + (wall ? " wall" : "") + "' title='" + (wall ? "Büyük duvar: medyanın " : "") + (wall ? (lv.size / Math.max(1e-12, obMedianShown)).toFixed(1) + " katı" : "") + "'>" +
      "<span class='stx-ob-bar' style='width:" + cumPct.toFixed(1) + "%'></span>" +
      "<span class='stx-ob-bar2' style='width:" + sizePct.toFixed(1) + "%'></span>" +
      "<span class='p'>" + pnFmtP(lv.price, dec) + (wall ? " <b class='stx-ob-walltag'>DUVAR</b>" : "") + "</span>" +
      "<span class='s'>" + pnFmtQ(lv.size) + "</span>" +
      "<span class='c'>" + pnFmtQ(lv.cum) + "</span></div>";
  }
  var obMedianShown = 0;
  function obRender() {
    if (!obUi || !obUi.isOpen()) return;
    var body = obUi.panel.querySelector("[data-ob-rows]");
    if (!body) return;
    var sym = getSymbol();
    var book = obMerged();
    if (!book || !book.bids.length || !book.asks.length) {
      body.innerHTML = "<div class='stx-ob-empty'>Emir defteri verisi bekleniyor…</div>";
      return;
    }
    var meta = obMeta(sym);
    obTickCache = meta.tick;
    var mult = obGroupMult();
    var g = meta.tick * mult;
    var dec = pnDecimals(g);
    var bids = obGroupLevels(book.bids, g, true);
    var asks = obGroupLevels(book.asks, g, false);
    var bestBid = bids[0].price, bestAsk = asks[0].price;
    var mid = (bestBid + bestAsk) / 2;
    var spread = bestAsk - bestBid;
    var spreadPct = mid > 0 ? spread / mid * 100 : 0;
    var N = 9;
    var aShow = asks.slice(0, N), bShow = bids.slice(0, N);
    var cum = 0;
    aShow.forEach(function (x) { cum += x.size; x.cum = cum; });
    cum = 0;
    bShow.forEach(function (x) { cum += x.size; x.cum = cum; });
    var maxCum = Math.max(aShow.length ? aShow[aShow.length - 1].cum : 0, bShow.length ? bShow[bShow.length - 1].cum : 0);
    var sizes = aShow.concat(bShow).map(function (x) { return x.size; }).sort(function (a, b) { return a - b; });
    var median = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
    var mean = sizes.length ? sizes.reduce(function (a, b) { return a + b; }, 0) / sizes.length : 0;
    obMedianShown = median;
    var wallMult = Math.max(2, Number(obUi.state.wallMult) || 4);
    var wallThr = Math.max(median * wallMult, mean * 2);
    var bidSum = 0, askSum = 0;
    bids.slice(0, 20).forEach(function (x) { bidSum += x.size; });
    asks.slice(0, 20).forEach(function (x) { askSum += x.size; });
    var tot = bidSum + askSum;
    var bidPct = tot > 0 ? bidSum / tot * 100 : 50;
    var html = "";
    for (var i = aShow.length - 1; i >= 0; i--) html += obRowHtml(aShow[i], "ask", maxCum, dec, wallThr);
    html += "<div class='stx-ob-mid'><span>Spread <b>" + pnFmtP(spread, Math.max(dec, pnDecimals(meta.tick))) + "</b> (%" + spreadPct.toFixed(4) + ")</span><span>Orta <b>" + pnFmtP(mid, Math.max(dec, pnDecimals(meta.tick))) + "</b></span></div>";
    for (var j = 0; j < bShow.length; j++) html += obRowHtml(bShow[j], "bid", maxCum, dec, wallThr);
    body.innerHTML = html;
    var ib = obUi.panel.querySelector("[data-ob-imb]");
    if (ib) {
      ib.innerHTML = "<div class='stx-ob-imb-b' style='width:" + bidPct.toFixed(1) + "%'></div>" +
        "<span class='l'>Alış %" + bidPct.toFixed(1) + "</span><span class='r'>Satış %" + (100 - bidPct).toFixed(1) + "</span>";
    }
    obUi.setSym();
  }
  function obStart() {
    var sym = getSymbol();
    obSym = sym;
    obWsBook = null; obRestBook = null; obUpdates = 0;
    obConnect(sym);
    obFetchRest(sym);
    if (obRestTimer) clearInterval(obRestTimer);
    obRestTimer = setInterval(function () { if (obUi && obUi.isOpen()) obFetchRest(getSymbol()); }, 6000);
    if (obWatchTimer) clearInterval(obWatchTimer);
    obWatchTimer = setInterval(function () {
      if (!obUi || !obUi.isOpen()) return;
      // keepalive watchdog: depth20@100ms streams every 100ms; silence > 8s means a dead socket
      if (obWs && obLastMsg && Date.now() - obLastMsg > 8000) { try { obWs.close(); } catch (e) {} }
      if (!obWs && obWsBook && Date.now() - obWsBook.ts > 6000) obScheduleRender();
    }, 3000);
    obRender();
  }
  function obStop() {
    obCloseWs();
    if (obRestTimer) { clearInterval(obRestTimer); obRestTimer = null; }
    if (obWatchTimer) { clearInterval(obWatchTimer); obWatchTimer = null; }
    obSetStatus("kapalı");
  }
  function obOnSymbol() {
    if (!obUi) return;
    obUi.setSym();
    if (obUi.isOpen()) obStart();
    else { obWsBook = null; obRestBook = null; }
  }
  function ensureOrderBookPanel(tbFeat) {
    if (obUi) return;
    var groups = [1, 2, 5, 10, 25, 50, 100];
    obUi = pnMakePanel({
      id: "stx-ob-panel", cls: "stx-ob-panel", ls: OB_LS, toolbar: tbFeat,
      btnId: "ob-toggle", btnCls: "stx-ob-btn", btnText: "Order Book",
      btnTitle: "Order Book · Binance vadeli canlı emir defteri (alış / satış derinliği, duvarlar)",
      title: "Order Book", defLeft: 14, defTopExtra: 0,
      body:
        "<div class='stx-ob-tools'>" +
        "<label title='Fiyat kademelerini birleştirir: örn. 2× tick her 2 fiyat adımını tek satırda toplar, defteri sadeleştirir.'>Gruplama <span class='stx-ob-tip' title='Fiyat kademelerini birleştirir: örn. 2× tick her 2 fiyat adımını tek satırda toplar, defteri sadeleştirir.'>?</span> <select data-ob-group title='2× tick = 2 fiyat adımı tek satırda toplanır'>" + groups.map(function (m) { return "<option value='" + m + "'>" + m + "× tick</option>"; }).join("") + "</select></label>" +
        "<label title='Ortanca (medyan) kademe büyüklüğünün kaç katı emir duvar sayılsın: örn. 4× medyan = normal kademenin en az 4 katı büyük emir.'>Duvar <span class='stx-ob-tip' title='Ortanca (medyan) kademe büyüklüğünün kaç katı emir duvar sayılsın: örn. 4× medyan = normal kademenin en az 4 katı büyük emir.'>?</span> <select data-ob-wall title='4× medyan = ortanca kademenin en az 4 katı emir duvar sayılır'>" + [3, 4, 5, 8].map(function (m) { return "<option value='" + m + "'>" + m + "× medyan</option>"; }).join("") + "</select></label>" +
        "<span class='stx-ob-status' data-ob-status>kapalı</span>" +
        "</div>" +
        "<div class='stx-ob-imb' data-ob-imb></div>" +
        "<div class='stx-ob-cols'><span>Fiyat</span><span>Miktar</span><span>Toplam</span></div>" +
        "<div class='stx-ob-rows' data-ob-rows><div class='stx-ob-empty'>Emir defteri verisi bekleniyor…</div></div>" +
        "<div class='stx-obi-box' data-ob-intel><div class='stx-obi-title'>Yorum &amp; Derinlik Tespitleri</div><div class='stx-obi-muted'>Derin emir defteri (500 kademe) analiz ediliyor…</div></div>" +
        "<div class='stx-ob-foot'>Binance USDT-M vadeli · üstte satışlar (kırmızı), altta alışlar (yeşil)</div>",
      onToggle: function (open) { if (open) obStart(); else obStop(); obSyncBgPolling(); }
    });
    var gs = obUi.panel.querySelector("[data-ob-group]");
    gs.value = String(obGroupMult());
    gs.addEventListener("change", function () { obUi.state.group = Number(gs.value) || 1; obUi.save(); obRender(); if (obGroupMult() > 1) obFetchRest(getSymbol()); });
    var ws = obUi.panel.querySelector("[data-ob-wall]");
    ws.value = String(Math.max(2, Number(obUi.state.wallMult) || 4));
    ws.addEventListener("change", function () { obUi.state.wallMult = Number(ws.value) || 4; obUi.save(); obRender(); });
    if (obUi.isOpen()) obStart();
  }

  // ------------------------------------------------------------------ 8. BÖLGELER PANEL (manual zones only)
  var ZN_LS = "strix_zones_panel_v1";
  var ZN_DATA_LS = "strix_manual_zones_v1";
  var ZN_TYPES = {
    destek: { label: "Destek", color: "#22c55e" },
    direnc: { label: "Direnç", color: "#ef4444" },
    arz: { label: "Arz", color: "#f97316" },
    talep: { label: "Talep", color: "#38bdf8" },
    diger: { label: "Diğer", color: "#a855f7" }
  };
  var znUi = null, znCanvas = null, znEditId = null, znAlarmState = {}, znListSig = "";
  function znAll() {
    try {
      var raw = JSON.parse(localStorage.getItem(ZN_DATA_LS) || "{}");
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch (e) { return {}; }
  }
  function znSaveAll(all) { pnSave(ZN_DATA_LS, all); }
  function znFor(sym) {
    var all = znAll();
    return Array.isArray(all[sym]) ? all[sym] : [];
  }
  function znSetFor(sym, arr) {
    var all = znAll();
    if (arr.length) all[sym] = arr; else delete all[sym];
    znSaveAll(all);
  }
  function znNorm(z) {
    var up = Number(z.upper), lo = Number(z.lower);
    if (!isFinite(up) || !isFinite(lo)) return null;
    if (lo > up) { var t = lo; lo = up; up = t; }
    if (!(up > 0)) return null;
    var type = ZN_TYPES[z.type] ? z.type : "diger";
    return {
      id: String(z.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7))),
      name: String(z.name || "").slice(0, 80),
      type: type,
      color: /^#[0-9a-f]{6}$/i.test(z.color || "") ? z.color : ZN_TYPES[type].color,
      upper: up, lower: lo,
      tf: String(z.tf || "").slice(0, 30),
      visible: z.visible !== false,
      alarm: z.alarm === true
    };
  }
  function znDistText(z, p) {
    if (!isFinite(p) || p <= 0) return "—";
    if (p >= z.lower && p <= z.upper) return "içinde";
    if (p < z.lower) return "+" + ((z.lower - p) / p * 100).toFixed(2) + "%";
    return "−" + ((p - z.upper) / p * 100).toFixed(2) + "%";
  }
  function znFormVals() {
    var p = znUi.panel;
    return {
      name: p.querySelector("[data-zn-name]").value.trim(),
      type: p.querySelector("[data-zn-type]").value,
      color: p.querySelector("[data-zn-color]").value,
      upper: parseFloat(String(p.querySelector("[data-zn-upper]").value).replace(",", ".")),
      lower: parseFloat(String(p.querySelector("[data-zn-lower]").value).replace(",", ".")),
      tf: p.querySelector("[data-zn-tf]").value.trim()
    };
  }
  function znMsg(t, tone) {
    var el = znUi.panel.querySelector("[data-zn-msg]");
    if (el) { el.textContent = t || ""; el.className = "stx-zn-msg" + (tone ? " " + tone : ""); }
  }
  function znResetForm() {
    var p = znUi.panel;
    znEditId = null;
    ["[data-zn-name]", "[data-zn-upper]", "[data-zn-lower]", "[data-zn-tf]"].forEach(function (s) { p.querySelector(s).value = ""; });
    p.querySelector("[data-zn-save]").textContent = "Bölge Ekle";
    p.querySelector("[data-zn-cancel]").classList.add("hidden");
  }
  function znSubmit() {
    var v = znFormVals();
    if (!isFinite(v.upper) && isFinite(v.lower)) v.upper = v.lower;
    if (!isFinite(v.lower) && isFinite(v.upper)) v.lower = v.upper;
    if (!isFinite(v.upper) || !isFinite(v.lower) || v.upper <= 0 || v.lower <= 0) { znMsg("Üst ve alt fiyat girin.", "err"); return; }
    var sym = getSymbol();
    var arr = znFor(sym);
    if (znEditId) {
      arr = arr.map(function (z) {
        if (z.id !== znEditId) return z;
        return znNorm(Object.assign({}, z, v, { id: z.id }));
      }).filter(Boolean);
      znMsg("Bölge güncellendi.", "ok");
    } else {
      var z = znNorm(Object.assign({}, v, { visible: true, alarm: false }));
      if (!z) { znMsg("Geçersiz fiyat.", "err"); return; }
      if (!z.name) z.name = ZN_TYPES[z.type].label;
      arr.push(z);
      znMsg("Bölge eklendi.", "ok");
    }
    znSetFor(sym, arr);
    znResetForm();
    znRenderList(true);
  }
  function znRenderList(force) {
    if (!znUi) return;
    var sym = getSymbol();
    var arr = znFor(sym);
    var p = pnLastPrice();
    var sig = sym + "|" + JSON.stringify(arr) + "|" + (isFinite(p) ? p.toPrecision(8) : "");
    if (!force && sig === znListSig) return;
    znListSig = sig;
    var box = znUi.panel.querySelector("[data-zn-list]");
    var cnt = znUi.panel.querySelector("[data-zn-count]");
    if (cnt) cnt.textContent = arr.length + " bölge";
    if (!arr.length) {
      box.innerHTML = "<div class='stx-zn-empty'>Bu paritede kayıtlı bölge yok. Bölgeleri yalnızca sen eklersin.</div>";
      return;
    }
    var sorted = arr.slice().sort(function (a, b) { return b.upper - a.upper; });
    box.innerHTML = sorted.map(function (z) {
      var d = znDistText(z, p);
      return "<div class='stx-zn-item" + (z.visible ? "" : " off") + "' data-id='" + pnEsc(z.id) + "'>" +
        "<div class='stx-zn-row1'>" +
        "<input type='checkbox' data-zn-vis " + (z.visible ? "checked" : "") + " title='Grafikte göster / gizle' />" +
        "<span class='stx-zn-dot' style='background:" + pnEsc(z.color) + "'></span>" +
        "<b class='stx-zn-name'>" + pnEsc(z.name || ZN_TYPES[z.type].label) + "</b>" +
        "<span class='stx-zn-type'>" + ZN_TYPES[z.type].label + (z.tf ? " · " + pnEsc(z.tf) : "") + "</span>" +
        "<span class='stx-zn-dist" + (d === "içinde" ? " in" : "") + "'>" + d + "</span>" +
        "</div>" +
        "<div class='stx-zn-row2'>" +
        "<span class='stx-zn-range'>" + fmtPrice(z.lower) + " – " + fmtPrice(z.upper) + "</span>" +
        "<label class='stx-zn-alarm' title='Fiyat bu bölgeye değince uygulama içi alarm ve (TG Mesaj ayarlıysa) Telegram bildirimi'><input type='checkbox' data-zn-alarm " + (z.alarm ? "checked" : "") + " /> Temas alarmı</label>" +
        "<button type='button' class='stx-zn-mini' data-zn-edit title='Düzenle'>Düzenle</button>" +
        "<button type='button' class='stx-zn-mini del' data-zn-del title='Sil'>Sil</button>" +
        "</div></div>";
    }).join("");
  }
  function znUpdateDistances() {
    if (!znUi || !znUi.isOpen()) return;
    var p = pnLastPrice();
    var arr = znFor(getSymbol());
    var byId = {};
    arr.forEach(function (z) { byId[z.id] = z; });
    znUi.panel.querySelectorAll(".stx-zn-item").forEach(function (it) {
      var z = byId[it.getAttribute("data-id")];
      var el = it.querySelector(".stx-zn-dist");
      if (z && el) { var d = znDistText(z, p); el.textContent = d; el.classList.toggle("in", d === "içinde"); }
    });
  }
  function znExport() {
    var all = znAll();
    var blob = new Blob([JSON.stringify({ app: "StrixCharts", type: "manual_zones", version: 1, exportedAt: new Date().toISOString(), zones: all }, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "strixcharts-bolgeler.json";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    znMsg("Dışa aktarıldı.", "ok");
  }
  function znImportFile(file) {
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var j = JSON.parse(String(rd.result));
        var src = j && j.zones && typeof j.zones === "object" ? j.zones : j;
        var all = znAll();
        var added = 0;
        if (Array.isArray(src)) {
          var sym = getSymbol();
          var cur = znFor(sym);
          src.forEach(function (z) { var n = znNorm(z); if (n) { n.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7); cur.push(n); added++; } });
          all[sym] = cur;
        } else if (src && typeof src === "object") {
          Object.keys(src).forEach(function (sym) {
            if (!Array.isArray(src[sym])) return;
            var key = sym.toUpperCase();
            var cur = Array.isArray(all[key]) ? all[key] : [];
            var ids = {};
            cur.forEach(function (z) { ids[z.id] = 1; });
            src[sym].forEach(function (z) {
              var n = znNorm(z);
              if (!n) return;
              if (ids[n.id]) n.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
              cur.push(n); added++;
            });
            all[key] = cur;
          });
        }
        znSaveAll(all);
        znRenderList(true);
        znMsg(added + " bölge içe aktarıldı.", "ok");
      } catch (e) { znMsg("JSON okunamadı.", "err"); }
    };
    rd.readAsText(file);
  }
  function drawManualZones() {
    if (!znCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var arr = znFor(getSymbol()).filter(function (z) { return z.visible !== false; });
    if (!arr.length) {
      if (znCanvas.width) znCanvas.getContext("2d").clearRect(0, 0, znCanvas.width, znCanvas.height);
      return;
    }
    var o = of();
    if (!o || !o.candleSeries) return;
    var sc = syncCanvas(znCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var series = o.candleSeries;
    var rightEdge = w - 64;
    ctx.font = "700 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    arr.forEach(function (z) {
      var y1 = series.priceToCoordinate(z.upper);
      var y2 = series.priceToCoordinate(z.lower);
      if (y1 == null || y2 == null) return;
      var top = Math.min(y1, y2), bot = Math.max(y1, y2);
      if (bot < 0 || top > h) return;
      if (bot - top < 3) { var mid = (top + bot) / 2; top = mid - 1.5; bot = mid + 1.5; }
      ctx.fillStyle = hexToRgba(z.color, 0.16);
      ctx.fillRect(0, top, rightEdge, bot - top);
      ctx.fillStyle = hexToRgba(z.color, 0.75);
      ctx.fillRect(0, Math.round(top), rightEdge, 1);
      ctx.fillRect(0, Math.round(bot) - 1, rightEdge, 1);
      var lbl = (z.name || ZN_TYPES[z.type].label) + " · " + ZN_TYPES[z.type].label;
      var tw = ctx.measureText(lbl).width;
      var ly = Math.max(9, Math.min(h - 9, (top + bot) / 2));
      ctx.fillStyle = "rgba(13, 18, 28, 0.72)";
      ctx.fillRect(rightEdge - tw - 14, ly - 8, tw + 10, 16);
      ctx.fillStyle = z.color;
      ctx.fillText(lbl, rightEdge - tw - 9, ly);
    });
  }
  async function znCheckAlarms() {
    if (!isLiveMode()) return;
    var sym = getSymbol();
    var arr = znFor(sym);
    if (!arr.some(function (z) { return z.alarm; })) return;
    var c = getCandles();
    var p = pnLastPrice();
    if (!c || !isFinite(p)) return;
    var n = c.t.length;
    var hi = Number(c.h[n - 1]), lo = Number(c.l[n - 1]);
    var now = Date.now();
    for (var i = 0; i < arr.length; i++) {
      var z = arr[i];
      if (!z.alarm) continue;
      var key = sym + ":" + z.id;
      var touching = (p >= z.lower && p <= z.upper) || (isFinite(hi) && isFinite(lo) && hi >= z.lower && lo <= z.upper);
      var st = znAlarmState[key] || { inside: false, last: 0 };
      if (touching && !st.inside && now - st.last > 5 * 60000) {
        st.last = now;
        var nm = z.name || ZN_TYPES[z.type].label;
        var title = "🔔 BÖLGE TEMASI · " + sym + " @ " + fmtPrice(p);
        var sub = nm + " (" + ZN_TYPES[z.type].label + ") " + fmtPrice(z.lower) + " – " + fmtPrice(z.upper) + " · " + nowTsiClock();
        playAlarmChime(p >= (z.lower + z.upper) / 2 ? "short" : "long");
        showLiqToast("zone", title, sub);
        var tg = readTgConfig();
        if (tg.token && tg.chatId) {
          sendTgAlert("🔔 StrixCharts · BÖLGE TEMASI\nParite: " + sym + " (" + getActiveTf() + ")\nAnlık Fiyat: " + fmtPrice(p) + "\nBölge: " + nm + " (" + ZN_TYPES[z.type].label + ") " + fmtPrice(z.lower) + " – " + fmtPrice(z.upper) + "\nSaat: " + nowTsiClock());
        }
      }
      st.inside = touching;
      znAlarmState[key] = st;
    }
  }
  function ensureZonesPanel(tbFeat, chartEl) {
    if (znUi) return;
    vpCanvas = document.createElement("canvas");
    vpCanvas.id = "stx-vp-zones-canvas";
    vpCanvas.className = "stx-canvas";
    chartEl.appendChild(vpCanvas);
    znCanvas = document.createElement("canvas");
    znCanvas.id = "stx-zones-canvas";
    znCanvas.className = "stx-canvas";
    chartEl.appendChild(znCanvas);
    var typeOpts = Object.keys(ZN_TYPES).map(function (k) { return "<option value='" + k + "'>" + ZN_TYPES[k].label + "</option>"; }).join("");
    znUi = pnMakePanel({
      id: "stx-zn-panel", cls: "stx-zn-panel", ls: ZN_LS, toolbar: tbFeat,
      btnId: "zones-toggle", btnCls: "stx-zn-btn", btnText: "Bölgeler",
      btnTitle: "Bölgeler · HVN, LVN, VAH, VAL, Value Area, POC, Premium/Discount ve geçmiş olasılıklar",
      title: "Bölgeler", defLeft: 350, defTopExtra: 0,
      body:
        "<div class='stx-vp-top'>" +
        "<label>Dönem <select data-vp-period>" +
        "<option value='prev_day'>Önceki Gün</option>" +
        "<option value='today'>Bugün</option>" +
        "<option value='3d'>Son 3 Gün</option>" +
        "<option value='7d'>Son 7 Gün</option></select></label>" +
        "<button type='button' class='stx-zn-mini' data-vp-clear>Tümünü Kapat</button></div>" +
        "<div data-vp-box><div class='stx-obi-muted'>Hacim profili hazırlanıyor…</div></div>" +
        "<details class='stx-zn-manual-det'><summary>Kendi Manuel Bölgelerim &amp; Alarmlar</summary>" +
        "<div class='stx-zn-form'>" +
        "<input type='text' data-zn-name placeholder='İsim / not' maxlength='80' />" +
        "<div class='stx-zn-f2'><select data-zn-type>" + typeOpts + "</select><input type='color' data-zn-color value='" + ZN_TYPES.destek.color + "' title='Renk' /></div>" +
        "<div class='stx-zn-f2'><input type='text' inputmode='decimal' data-zn-upper placeholder='Üst fiyat' /><input type='text' inputmode='decimal' data-zn-lower placeholder='Alt fiyat' /></div>" +
        "<input type='text' data-zn-tf placeholder='Zaman dilimi notu (örn. 4h)' maxlength='30' />" +
        "<div class='stx-zn-f3'>" +
        "<button type='button' class='stx-zn-mini' data-zn-cur title='Şu anki fiyatı üst ve alt alana yazar'>Mevcut fiyattan ekle</button>" +
        "<button type='button' class='stx-zn-primary' data-zn-save>Bölge Ekle</button>" +
        "<button type='button' class='stx-zn-mini hidden' data-zn-cancel>Vazgeç</button>" +
        "</div>" +
        "<div class='stx-zn-msg' data-zn-msg></div>" +
        "</div>" +
        "<div class='stx-zn-listhead'><span data-zn-count>0 bölge</span><span class='stx-zn-io'>" +
        "<button type='button' class='stx-zn-mini' data-zn-export title='Tüm bölgeleri JSON olarak indir'>Dışa aktar</button>" +
        "<button type='button' class='stx-zn-mini' data-zn-import title='JSON dosyasından bölge yükle'>İçe aktar</button>" +
        "<input type='file' accept='application/json,.json' data-zn-file class='hidden' /></span></div>" +
        "<div class='stx-zn-list' data-zn-list></div></details>",
      onToggle: function (open) { znRenderList(true); if (open) vpRenderPanel(true); }
    });
    var p = znUi.panel;
    var vpSel = p.querySelector("[data-vp-period]");
    if (vpSel) {
      vpSel.value = vpCfg.period || "prev_day";
      vpSel.addEventListener("change", function () {
        vpCfg.period = vpSel.value; vpSave(); vpRenderSig = ""; vpRenderPanel(true); drawVpZones();
      });
    }
    var vpClr = p.querySelector("[data-vp-clear]");
    if (vpClr) {
      vpClr.addEventListener("click", function () {
        VP_LAYERS.forEach(function (l) { vpCfg[l.id] = false; });
        vpSave(); vpRenderSig = ""; vpRenderPanel(true); drawVpZones();
      });
    }
    p.addEventListener("change", function (ev) {
      var cb = ev.target && ev.target.closest ? ev.target.closest("[data-vp-layer]") : null;
      if (!cb) return;
      vpCfg[cb.getAttribute("data-vp-layer")] = !!cb.checked;
      vpSave();
      drawVpZones();
    });
    if (znUi.isOpen()) vpRenderPanel(true);
    p.querySelector("[data-zn-type]").addEventListener("change", function (e) {
      p.querySelector("[data-zn-color]").value = ZN_TYPES[e.target.value].color;
    });
    p.querySelector("[data-zn-cur]").addEventListener("click", function () {
      var px = pnLastPrice();
      if (!isFinite(px)) { znMsg("Fiyat henüz yüklenmedi.", "err"); return; }
      var s = String(Number(px.toPrecision(10)));
      p.querySelector("[data-zn-upper]").value = s;
      p.querySelector("[data-zn-lower]").value = s;
      znMsg("Mevcut fiyat yazıldı; üst ve alt sınırı düzenleyip Bölge Ekle'ye bas.", "");
    });
    p.querySelector("[data-zn-save]").addEventListener("click", znSubmit);
    p.querySelector("[data-zn-cancel]").addEventListener("click", function () { znResetForm(); znMsg("", ""); });
    p.querySelector("[data-zn-export]").addEventListener("click", znExport);
    var file = p.querySelector("[data-zn-file]");
    p.querySelector("[data-zn-import]").addEventListener("click", function () { file.click(); });
    file.addEventListener("change", function () { if (file.files && file.files[0]) znImportFile(file.files[0]); file.value = ""; });
    p.querySelector("[data-zn-list]").addEventListener("click", function (ev) {
      var it = ev.target.closest(".stx-zn-item");
      if (!it) return;
      var id = it.getAttribute("data-id");
      var sym = getSymbol();
      var arr = znFor(sym);
      if (ev.target.hasAttribute("data-zn-del")) {
        znSetFor(sym, arr.filter(function (z) { return z.id !== id; }));
        if (znEditId === id) znResetForm();
        znRenderList(true);
      } else if (ev.target.hasAttribute("data-zn-edit")) {
        var z = arr.filter(function (x) { return x.id === id; })[0];
        if (!z) return;
        znEditId = id;
        p.querySelector("[data-zn-name]").value = z.name || "";
        p.querySelector("[data-zn-type]").value = z.type;
        p.querySelector("[data-zn-color]").value = z.color;
        p.querySelector("[data-zn-upper]").value = String(z.upper);
        p.querySelector("[data-zn-lower]").value = String(z.lower);
        p.querySelector("[data-zn-tf]").value = z.tf || "";
        p.querySelector("[data-zn-save]").textContent = "Kaydet";
        p.querySelector("[data-zn-cancel]").classList.remove("hidden");
        znMsg("Düzenleniyor…", "");
      }
    });
    p.querySelector("[data-zn-list]").addEventListener("change", function (ev) {
      var it = ev.target.closest(".stx-zn-item");
      if (!it) return;
      var id = it.getAttribute("data-id");
      var sym = getSymbol();
      var arr = znFor(sym);
      var changed = false;
      arr.forEach(function (z) {
        if (z.id !== id) return;
        if (ev.target.hasAttribute("data-zn-vis")) { z.visible = !!ev.target.checked; changed = true; }
        if (ev.target.hasAttribute("data-zn-alarm")) { z.alarm = !!ev.target.checked; changed = true; delete znAlarmState[sym + ":" + id]; }
      });
      if (changed) { znSetFor(sym, arr); znRenderList(true); }
    });
    znRenderList(true);
    setInterval(function () { znUpdateDistances(); znCheckAlarms(); }, 1500);
    window.addEventListener("storage", function (e) { if (e.key === ZN_DATA_LS) znRenderList(true); });
  }

  // ------------------------------------------------------------------ shared candle maths (Trend + Dönüş İşaretleri)
  function pnEma(arr, period) {
    var out = new Array(arr.length);
    if (!arr.length) return out;
    var k = 2 / (period + 1), prev = arr[0];
    out[0] = prev;
    for (var i = 1; i < arr.length; i++) { prev = arr[i] * k + prev * (1 - k); out[i] = prev; }
    return out;
  }
  function pnRsi(closes, period) {
    var out = new Array(closes.length).fill(NaN);
    if (closes.length <= period) return out;
    var g = 0, l = 0;
    for (var i = 1; i <= period; i++) { var d = closes[i] - closes[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= period; l /= period;
    out[period] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (var j = period + 1; j < closes.length; j++) {
      var dd = closes[j] - closes[j - 1];
      g = (g * (period - 1) + Math.max(0, dd)) / period;
      l = (l * (period - 1) + Math.max(0, -dd)) / period;
      out[j] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }
  function pnAtr(H, L, C, period) {
    var n = C.length, tr = new Array(n), out = new Array(n).fill(NaN);
    for (var i = 0; i < n; i++) {
      tr[i] = i === 0 ? H[i] - L[i] : Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1]));
    }
    if (n <= period) return out;
    var s = 0;
    for (var j = 1; j <= period; j++) s += tr[j];
    out[period] = s / period;
    for (var k = period + 1; k < n; k++) out[k] = (out[k - 1] * (period - 1) + tr[k]) / period;
    return out;
  }
  function pnAdx(H, L, C, period) {
    var n = C.length;
    var res = { adx: NaN, pdi: NaN, mdi: NaN };
    if (n < period * 3) return res;
    var tr = [], pdm = [], mdm = [];
    for (var i = 1; i < n; i++) {
      var up = H[i] - H[i - 1], dn = L[i - 1] - L[i];
      pdm.push(up > dn && up > 0 ? up : 0);
      mdm.push(dn > up && dn > 0 ? dn : 0);
      tr.push(Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1])));
    }
    var atr = 0, sp = 0, sm = 0;
    for (var j = 0; j < period; j++) { atr += tr[j]; sp += pdm[j]; sm += mdm[j]; }
    var dxs = [], pdi = 0, mdi = 0;
    for (var k = period; k < tr.length; k++) {
      atr = atr - atr / period + tr[k];
      sp = sp - sp / period + pdm[k];
      sm = sm - sm / period + mdm[k];
      pdi = atr > 0 ? 100 * sp / atr : 0;
      mdi = atr > 0 ? 100 * sm / atr : 0;
      dxs.push(pdi + mdi > 0 ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0);
    }
    if (dxs.length < period) return res;
    var adx = 0;
    for (var m = 0; m < period; m++) adx += dxs[m];
    adx /= period;
    for (var q = period; q < dxs.length; q++) adx = (adx * (period - 1) + dxs[q]) / period;
    return { adx: adx, pdi: pdi, mdi: mdi };
  }
  // Confirmed fractal pivots: pivot needs k bars on each side; the right-side bars must exist (no repaint).
  function pnPivots(H, L, n, k) {
    var highs = [], lows = [];
    for (var i = k; i < n - k; i++) {
      var isH = true, isL = true;
      for (var d = 1; d <= k; d++) {
        if (H[i] < H[i - d] || H[i] <= H[i + d]) isH = false;
        if (L[i] > L[i - d] || L[i] >= L[i + d]) isL = false;
      }
      if (isH) highs.push({ i: i, p: H[i] });
      if (isL) lows.push({ i: i, p: L[i] });
    }
    return { highs: highs, lows: lows };
  }
  function pnSliceCandles(c, n) {
    var o = { t: [], o: [], h: [], l: [], c: [], v: [], delta: [], cvd: [] };
    var hasCvd = Array.isArray(c.cvd_c) && c.cvd_c.length >= n;
    var hasBv = Array.isArray(c.bv) && Array.isArray(c.sv) && c.bv.length >= n;
    var run = 0;
    for (var i = 0; i < n; i++) {
      o.t.push(c.t[i]); o.o.push(Number(c.o[i])); o.h.push(Number(c.h[i])); o.l.push(Number(c.l[i])); o.c.push(Number(c.c[i]));
      o.v.push(Number(c.v ? c.v[i] : 0) || 0);
      var dl = hasBv ? (Number(c.bv[i]) || 0) - (Number(c.sv[i]) || 0) : NaN;
      o.delta.push(dl);
      if (hasCvd) o.cvd.push(Number(c.cvd_c[i]));
      else { run += isFinite(dl) ? dl : 0; o.cvd.push(run); }
    }
    o.hasFlow = hasBv || hasCvd;
    return o;
  }
  function pnVisibleN(c) {
    var n = c.t.length;
    var rn = replayNow();
    if (rn !== null) { while (n > 0 && c.t[n - 1] > rn) n--; }
    return n;
  }

  // ------------------------------------------------------------------ 9. TREND PANEL
  var TR_LS = "strix_trend_panel_v1";
  var trUi = null, trCache = {}, trOi = {}, trLastKey = "", trBusy = false, trResult = null;
  var TR_TF_SEC = { "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "2h": 7200, "4h": 14400, "1d": 86400 };

  async function trKlines(sym, tf, limit) {
    var key = sym + "|" + tf;
    var hit = trCache[key];
    if (hit && Date.now() - hit.ts < 60000) return hit.data;
    var r = await fetch("https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) + "&interval=" + tf + "&limit=" + (limit || 300));
    if (!r.ok) throw new Error("HTTP " + r.status);
    var rows = await r.json();
    var d = { t: [], o: [], h: [], l: [], c: [], v: [], delta: [], cvd: [], hasFlow: true };
    var run = 0;
    rows.forEach(function (k) {
      d.t.push(k[0] / 1000); d.o.push(+k[1]); d.h.push(+k[2]); d.l.push(+k[3]); d.c.push(+k[4]); d.v.push(+k[5]);
      var dl = 2 * (+k[9]) - (+k[5]);
      d.delta.push(dl); run += dl; d.cvd.push(run);
    });
    trCache[key] = { ts: Date.now(), data: d };
    return d;
  }
  async function trOiChange(sym) {
    var hit = trOi[sym];
    if (hit && Date.now() - hit.ts < 120000) return hit.v;
    var v = NaN;
    try {
      var r = await marketFetch("/api/market/oi?symbol=" + encodeURIComponent(sym) + "&period=15m");
      if (r.ok) {
        var d = await r.json();
        var hst = d && Array.isArray(d.history) ? d.history : [];
        if (hst.length >= 5) {
          var a = Number(hst[Math.max(0, hst.length - 17)].sumOpenInterest), b = Number(hst[hst.length - 1].sumOpenInterest);
          if (a > 0) v = (b - a) / a * 100;
        }
      }
    } catch (e) {}
    if (!isFinite(v)) {
      try {
        var r2 = await fetch("https://fapi.binance.com/futures/data/openInterestHist?symbol=" + encodeURIComponent(sym) + "&period=15m&limit=20");
        if (r2.ok) {
          var h2 = await r2.json();
          if (Array.isArray(h2) && h2.length >= 5) {
            var a2 = Number(h2[Math.max(0, h2.length - 17)].sumOpenInterest), b2 = Number(h2[h2.length - 1].sumOpenInterest);
            if (a2 > 0) v = (b2 - a2) / a2 * 100;
          }
        }
      } catch (e2) {}
    }
    trOi[sym] = { ts: Date.now(), v: v };
    return v;
  }
  function trPct(x) { return (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(2) + "%"; }

  // Classify one series. Returns {cls:'up'|'down'|'side', sub, conf, reasons[], metrics}
  function trClassify(d, ctx) {
    var n = d.c.length;
    var reasons = [];
    if (n < 40) return { cls: "side", sub: "", conf: 0, reasons: ["Yeterli mum verisi yok (" + n + " mum)."], metrics: {} };
    var C = d.c, H = d.h, L = d.l;
    var price = C[n - 1];
    var e20 = pnEma(C, 20), e50 = pnEma(C, 50), e200 = n >= 60 ? pnEma(C, 200) : null;
    var atr = pnAtr(H, L, C, 14);
    var atrNow = atr[n - 1] || (price * 0.005);
    var adxR = pnAdx(H, L, C, 14);
    var piv = pnPivots(H, L, n, 3);
    var hs = piv.highs.slice(-3), ls = piv.lows.slice(-3);
    var score = 0, wsum = 0;

    // 1. Market structure
    var stTxt = "Yeterli swing noktası yok";
    var stScore = 0;
    if (hs.length >= 2 && ls.length >= 2) {
      var hh = hs[hs.length - 1].p > hs[hs.length - 2].p, hl = ls[ls.length - 1].p > ls[ls.length - 2].p;
      var lh = hs[hs.length - 1].p < hs[hs.length - 2].p, ll = ls[ls.length - 1].p < ls[ls.length - 2].p;
      var h1 = fmtPrice(hs[hs.length - 2].p), h2 = fmtPrice(hs[hs.length - 1].p), l1 = fmtPrice(ls[ls.length - 2].p), l2 = fmtPrice(ls[ls.length - 1].p);
      if (hh && hl) { stScore = 1; stTxt = "Yapı yükseliş: daha yüksek tepe (" + h1 + " → " + h2 + ") ve daha yüksek dip (" + l1 + " → " + l2 + ")."; }
      else if (lh && ll) { stScore = -1; stTxt = "Yapı düşüş: daha düşük tepe (" + h1 + " → " + h2 + ") ve daha düşük dip (" + l1 + " → " + l2 + ")."; }
      else if (hh && ll) { stScore = 0; stTxt = "Yapı karışık/genişleyen: tepe yükseldi (" + h1 + " → " + h2 + ") ama dip düştü (" + l1 + " → " + l2 + ")."; }
      else if (lh && hl) { stScore = 0; stTxt = "Yapı daralıyor: tepe alçaldı (" + h1 + " → " + h2 + "), dip yükseldi (" + l1 + " → " + l2 + ")."; }
      else { stScore = hh ? 0.5 : (ll ? -0.5 : 0); stTxt = "Yapı net değil: son swing tepeleri " + h1 + " → " + h2 + ", dipleri " + l1 + " → " + l2 + "."; }
    }
    score += stScore * 2; wsum += 2;
    reasons.push(stTxt);

    // 2. EMA position and slope
    var slope50 = (e50[n - 1] - e50[Math.max(0, n - 11)]) / atrNow; // ATR units over 10 bars
    var above20 = price > e20[n - 1], above50 = price > e50[n - 1];
    var has200 = e200 && n >= 200;
    var above200 = has200 ? price > e200[n - 1] : null;
    var emaScore = 0;
    if (e20[n - 1] > e50[n - 1] && above50) emaScore += 0.5;
    if (e20[n - 1] < e50[n - 1] && !above50) emaScore -= 0.5;
    if (slope50 > 0.3) emaScore += 0.3; else if (slope50 < -0.3) emaScore -= 0.3;
    if (has200) { if (above200 && e50[n - 1] > e200[n - 1]) emaScore += 0.2; else if (!above200 && e50[n - 1] < e200[n - 1]) emaScore -= 0.2; }
    emaScore = Math.max(-1, Math.min(1, emaScore));
    score += emaScore * 2; wsum += 2;
    var emaTxt = "Fiyat EMA20'nin " + (above20 ? "üstünde" : "altında") + ", EMA50'nin " + (above50 ? "üstünde" : "altında") +
      (has200 ? ", EMA200'ün " + (above200 ? "üstünde" : "altında") : "") + ". EMA50 eğimi " + (slope50 > 0.3 ? "yukarı" : slope50 < -0.3 ? "aşağı" : "yatay") +
      " (son 10 mumda " + (slope50 >= 0 ? "+" : "−") + Math.abs(slope50).toFixed(2) + " ATR).";
    reasons.push(emaTxt);

    // 3. Trend strength vs range
    var lb = Math.min(48, n);
    var hiR = -Infinity, loR = Infinity;
    for (var i = n - lb; i < n; i++) { hiR = Math.max(hiR, H[i]); loR = Math.min(loR, L[i]); }
    var widthAtr = (hiR - loR) / atrNow;
    var adx = adxR.adx;
    var ranging = (isFinite(adx) && adx < 18) || (isFinite(adx) && adx < 23 && Math.abs(slope50) < 0.25 && widthAtr < 9);
    var adxTxt = isFinite(adx) ? "ADX " + adx.toFixed(1) + " (" + (adx < 20 ? "zayıf / yatay" : adx < 25 ? "orta" : "güçlü trend") + ")" : "ADX hesaplanamadı";
    reasons.push(adxTxt + "; son " + lb + " mumun aralık genişliği " + widthAtr.toFixed(1) + " ATR, aralık " + fmtPrice(loR) + " – " + fmtPrice(hiR) + ".");

    var norm = wsum ? score / wsum : 0;
    var cls = "side";
    if (!ranging && norm >= 0.3 && adxR.pdi >= adxR.mdi) cls = "up";
    else if (!ranging && norm <= -0.3 && adxR.mdi > adxR.pdi) cls = "down";
    else if (!ranging && norm >= 0.45) cls = "up";
    else if (!ranging && norm <= -0.45) cls = "down";
    // Strong structure + EMA agreement can override a borderline ADX
    if (cls === "side" && stScore === 1 && emaScore >= 0.6 && isFinite(adx) && adx >= 22) cls = "up";
    if (cls === "side" && stScore === -1 && emaScore <= -0.6 && isFinite(adx) && adx >= 22) cls = "down";

    var sub = "";
    if (cls === "side") {
      // Accumulation / distribution inside the range
      var acc = 0, dist = 0;
      var half = Math.floor(lb / 2);
      if (d.hasFlow) {
        var cvdChg = d.cvd[n - 1] - d.cvd[n - lb];
        var volSum = 0;
        for (var v = n - lb; v < n; v++) volSum += d.v[v];
        var cvdNorm = volSum > 0 ? cvdChg / volSum : 0;
        var posInRange = hiR > loR ? (price - loR) / (hiR - loR) : 0.5;
        if (cvdNorm > 0.04) { acc += 1.5; reasons.push("CVD (alıcı−satıcı farkı) yatay aralıkta yükseliyor: hacmin %" + (cvdNorm * 100).toFixed(1) + "'i kadar net alım var → toplama işareti."); }
        else if (cvdNorm < -0.04) { dist += 1.5; reasons.push("CVD yatay aralıkta düşüyor: hacmin %" + (-cvdNorm * 100).toFixed(1) + "'i kadar net satış var → dağıtım işareti."); }
        else reasons.push("CVD yatay: aralıkta belirgin net alım ya da satış yok.");
        // volume on up vs down candles
        var upV = 0, dnV = 0;
        for (var u = n - lb; u < n; u++) { if (C[u] >= d.o[u]) upV += d.v[u]; else dnV += d.v[u]; }
        if (upV > dnV * 1.25) { acc += 0.7; reasons.push("Yeşil mumların hacmi kırmızı mumlardan belirgin fazla (" + (upV / Math.max(1e-9, dnV)).toFixed(2) + "×)."); }
        else if (dnV > upV * 1.25) { dist += 0.7; reasons.push("Kırmızı mumların hacmi yeşil mumlardan belirgin fazla (" + (dnV / Math.max(1e-9, upV)).toFixed(2) + "×)."); }
        if (posInRange < 0.35 && cvdNorm > 0) acc += 0.4;
        if (posInRange > 0.65 && cvdNorm < 0) dist += 0.4;
      }
      if (ctx && isFinite(ctx.oiChg)) {
        var pChg = (price - C[n - lb]) / C[n - lb] * 100;
        if (ctx.oiChg > 1.5 && Math.abs(pChg) < 1.5) {
          reasons.push("Açık pozisyon (OI) son ~4 saatte " + trPct(ctx.oiChg) + " arttı, fiyat ise yatay (" + trPct(pChg) + "): pozisyon birikiyor.");
        } else {
          reasons.push("Açık pozisyon (OI) değişimi son ~4 saatte " + trPct(ctx.oiChg) + ".");
        }
      }
      if (ctx && isFinite(ctx.funding)) {
        var f = ctx.funding * 100;
        if (f < -0.005) { acc += 0.6; reasons.push("Funding negatif (%" + f.toFixed(4) + "): short tarafı kalabalık, sıkışma yukarı yönlü çözülebilir."); }
        else if (f > 0.03) { dist += 0.6; reasons.push("Funding yüksek pozitif (%" + f.toFixed(4) + "): long tarafı kalabalık, dağıtım riski."); }
        else reasons.push("Funding nötr (%" + f.toFixed(4) + ").");
      }
      if (acc >= dist + 1) sub = "Akümülasyon";
      else if (dist >= acc + 1) sub = "Dağıtım";
      else sub = "Yatay";
      if (sub === "Yatay") reasons.push("Akümülasyon ile dağıtım işaretleri birbirini dengeliyor, alt etiket belirsiz.");
    }

    var agree = cls === "up" ? norm : cls === "down" ? -norm : 1 - Math.abs(norm);
    var conf = 50 + agree * 35;
    if (isFinite(adx)) {
      if (cls === "side") conf += adx < 20 ? 8 : -4;
      else conf += adx >= 25 ? 8 : 0;
    }
    if ((cls === "up" && stScore === 1) || (cls === "down" && stScore === -1)) conf += 5;
    conf = Math.round(Math.max(35, Math.min(95, conf)));
    return { cls: cls, sub: sub, conf: conf, reasons: reasons, metrics: { adx: adx, norm: norm, stScore: stScore, emaScore: emaScore } };
  }
  function trLabel(r) {
    if (!r) return "—";
    if (r.cls === "up") return "YÜKSELİŞ";
    if (r.cls === "down") return "DÜŞÜŞ";
    return "YATAY TREND";
  }
  function trShort(r) {
    if (!r || !r.conf) return "—";
    return r.cls === "up" ? "Yükseliş" : r.cls === "down" ? "Düşüş" : "Yatay";
  }
  function trChartSeries() {
    var c = getCandles();
    if (!c) return null;
    var n = pnVisibleN(c);
    if (n < 40) return null;
    return pnSliceCandles(c, n);
  }
  async function trCompute(force) {
    if (!trUi || !trUi.isOpen() || trBusy) return;
    var sym = getSymbol();
    var tf = getActiveTf();
    trBusy = true;
    try {
      var ctx = { oiChg: NaN, funding: NaN };
      var jobs = [trOiChange(sym).catch(function () { return NaN; })];
      var tfs = ["15m", "1h", "4h"];
      tfs.forEach(function (t) { jobs.push(trKlines(sym, t, 300).catch(function () { return null; })); });
      var cur = trChartSeries();
      var curFromChart = !!cur;
      if (!cur) jobs.push(trKlines(sym, TR_TF_SEC[tf] ? tf : "5m", 300).catch(function () { return null; }));
      var res = await Promise.all(jobs);
      if (getSymbol() !== sym) return;
      ctx.oiChg = res[0];
      if (frData && frData.symbol === sym && isFinite(Number(frData.lastFundingRate))) ctx.funding = Number(frData.lastFundingRate);
      if (!isFinite(ctx.funding)) {
        try {
          var rf = await fetch("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=" + encodeURIComponent(sym));
          if (rf.ok) { var pf = await rf.json(); if (pf && isFinite(Number(pf.lastFundingRate))) ctx.funding = Number(pf.lastFundingRate); }
        } catch (e3) {}
      }
      if (!cur) cur = res[4];
      var main = cur ? trClassify(cur, ctx) : { cls: "side", sub: "", conf: 0, reasons: ["Mum verisi alınamadı."], metrics: {} };
      var mtf = tfs.map(function (t, i) { var d = res[1 + i]; return { tf: t, r: d ? trClassify(d, null) : null }; });
      trResult = { sym: sym, tf: tf, main: main, mtf: mtf, at: Date.now(), src: curFromChart ? "grafik" : "Binance" };
      trRender();
    } catch (e) {
    } finally { trBusy = false; }
  }
  function trRender() {
    if (!trUi) return;
    var body = trUi.panel.querySelector("[data-tr-body]");
    if (!body) return;
    trUi.setSym();
    var x = trResult;
    if (!x || x.sym !== getSymbol()) { body.innerHTML = "<div class='stx-ob-empty'>Trend hesaplanıyor…</div>"; return; }
    var m = x.main;
    var clsName = m.cls === "up" ? "up" : m.cls === "down" ? "down" : "side";
    var title = trLabel(m) + (m.cls === "side" && m.sub && m.sub !== "Yatay" ? " · " + m.sub : "");
    var mtfHtml = x.mtf.map(function (t) {
      var c = t.r ? t.r.cls : "";
      return "<div class='stx-tr-mtf-i " + c + "'><span>" + t.tf + "</span><b>" + trShort(t.r) + "</b></div>";
    }).join("");
    body.innerHTML =
      "<div class='stx-tr-main " + clsName + "'><div class='stx-tr-lbl'>" + title + "</div>" +
      "<div class='stx-tr-meta'>" + pnEsc(x.sym) + " · " + pnEsc(x.tf) + " · Güven %" + m.conf + "</div>" +
      "<div class='stx-tr-conf'><div style='width:" + m.conf + "%'></div></div></div>" +
      "<div class='stx-tr-mtf'>" + mtfHtml + "</div>" +
      "<div class='stx-tr-why'><div class='stx-tr-why-t'>NEDEN?</div><ul>" + m.reasons.map(function (r) { return "<li>" + pnEsc(r) + "</li>"; }).join("") + "</ul></div>" +
      "<div class='stx-ob-foot'>Güncelleme " + new Date(x.at + 3 * 3600 * 1000).toISOString().slice(11, 16) + " TSİ · yalnızca bilgi, grafiğe çizim yapılmaz</div>";
  }
  function ensureTrendPanel(tbFeat) {
    if (trUi) return;
    trUi = pnMakePanel({
      id: "stx-tr-panel", cls: "stx-tr-panel", ls: TR_LS, toolbar: tbFeat,
      btnId: "trend-toggle", btnCls: "stx-tr-btn", btnText: "Trend",
      btnTitle: "Trend · yükseliş / düşüş / yatay trend sınıflandırması ve nedenleri",
      title: "Trend", defLeft: 690, defTopExtra: 0,
      body: "<div data-tr-body><div class='stx-ob-empty'>Trend hesaplanıyor…</div></div>",
      onToggle: function (open) { if (open) { fetchFunding(false); trRender(); trCompute(true); } }
    });
    setInterval(function () {
      if (!trUi.isOpen()) return;
      var key = getSymbol() + "|" + getActiveTf();
      if (key !== trLastKey) { trLastKey = key; trResult = null; trRender(); trCompute(true); }
    }, 1000);
    setInterval(function () { if (trUi.isOpen()) trCompute(false); }, 30000);
  }

  // ------------------------------------------------------------------ 10. DÖNÜŞ İŞARETLERİ (bottom / top reversal markers)
  var RV_LS = "strix_reversal_v1";
  var rvCfg = pnLoad(RV_LS, { on: false, sens: "orta", tg: false });
  var rvBtn = null, rvCaret = null, rvPop = null, rvCanvas = null, rvTip = null;
  var rvMarkers = [], rvHits = [], rvKey = "", rvSeen = {}, rvPrimed = false, rvPrimedKey = "";
  var RV_SENS = {
    dusuk: { k: 5, need: 3, gap: 16, label: "Düşük" },
    orta: { k: 3, need: 2, gap: 10, label: "Orta" },
    yuksek: { k: 2, need: 2, gap: 6, label: "Yüksek" }
  };
  function rvSave() { pnSave(RV_LS, rvCfg); }
  function rvParams() { return RV_SENS[rvCfg.sens] || RV_SENS.orta; }

  function rvCompute() {
    var c = getCandles();
    if (!c) { rvMarkers = []; return; }
    var n = pnVisibleN(c);
    var key = getSymbol() + "|" + getActiveTf() + "|" + n + "|" + (n ? c.t[n - 1] : 0) + "|" + rvCfg.sens + "|" + (n ? c.c[n - 1] : 0);
    if (key === rvKey) return;
    rvKey = key;
    if (n < 40) { rvMarkers = []; return; }
    var d = pnSliceCandles(c, n);
    var P = rvParams();
    var k = P.k;
    var rsi = pnRsi(d.c, 14);
    var atr = pnAtr(d.h, d.l, d.c, 14);
    var piv = pnPivots(d.h, d.l, n, k);
    var liq = null;
    try { liq = computeLiqSnapshot(); } catch (e) {}
    var out = [];

    function avgVol(i) {
      var s = 0, cnt = 0;
      for (var j = Math.max(0, i - 20); j < i; j++) { s += d.v[j]; cnt++; }
      return cnt ? s / cnt : 0;
    }
    function evalBottom(pv, prev) {
      var i = pv.i, reasons = [], cnt = 0;
      var o = d.o[i], h = d.h[i], l = d.l[i], cl = d.c[i];
      var rng = Math.max(1e-12, h - l);
      // 1 RSI
      if (prev && l < prev.p && isFinite(rsi[i]) && isFinite(rsi[prev.i]) && rsi[i] > rsi[prev.i] + 1) {
        cnt++; reasons.push("RSI pozitif uyumsuzluk: fiyat daha düşük dip yaptı ama RSI yükseldi (" + rsi[prev.i].toFixed(1) + " → " + rsi[i].toFixed(1) + ").");
      } else {
        var minR = Infinity;
        for (var q = Math.max(0, i - 3); q <= Math.min(n - 1, i + k); q++) if (isFinite(rsi[q])) minR = Math.min(minR, rsi[q]);
        var rec = false;
        for (var q2 = i; q2 <= Math.min(n - 1, i + k); q2++) if (isFinite(rsi[q2]) && rsi[q2] > 30) rec = true;
        if (minR < 30 && rec) { cnt++; reasons.push("RSI aşırı satımdan (" + minR.toFixed(1) + ") 30 üstüne geri döndü."); }
        else if (minR < 35 && rvCfg.sens === "yuksek" && rec) { cnt++; reasons.push("RSI düşük bölgeden (" + minR.toFixed(1) + ") toparlandı."); }
      }
      // 2 wick / engulfing
      var lowerWick = Math.min(o, cl) - l;
      var bullEng = i > 0 && cl > o && d.c[i - 1] < d.o[i - 1] && cl >= d.o[i - 1] && o <= d.c[i - 1];
      var bullEng2 = i + 1 < n && d.c[i + 1] > d.o[i + 1] && cl < o && d.c[i + 1] >= o && d.o[i + 1] <= cl;
      if (lowerWick / rng >= 0.5 && (cl - l) / rng >= 0.6) { cnt++; reasons.push("Uzun alt fitil: mum aralığının %" + Math.round(lowerWick / rng * 100) + "'i alt fitil, kapanış üst bölgede (satış reddedildi)."); }
      else if (bullEng || bullEng2) { cnt++; reasons.push("Yutan (engulfing) yükseliş mumu."); }
      // 3 volume / CVD
      var av = avgVol(i);
      var spike = av > 0 && d.v[i] >= av * 1.7;
      var absorb = d.hasFlow && isFinite(d.delta[i]) && d.v[i] > 0 && d.delta[i] < -0.2 * d.v[i] && (cl - l) / rng >= 0.5;
      var cvdDiv = false;
      if (prev && d.hasFlow && l < prev.p && d.cvd[i] > d.cvd[prev.i]) cvdDiv = true;
      if (spike) { cnt++; reasons.push("Hacim sıçraması: ortalama hacmin " + (d.v[i] / av).toFixed(1) + " katı."); }
      else if (absorb) { cnt++; reasons.push("Emilim: mumda net satış baskısı var ama fiyat aşağıda tutunamadı, kapanış yukarıda."); }
      else if (cvdDiv) { cnt++; reasons.push("CVD uyumsuzluğu: fiyat daha düşük dip yaparken CVD daha yüksek (gizli alım)."); }
      // 4 sweep / liq band
      var swept = prev && l < prev.p && cl > prev.p;
      var liqTouch = false;
      if (!swept && liq && liq.longZone && liq.longZone.price > 0 && i >= n - 30) {
        var zp = liq.longZone.price, tol = Math.max(zp * 0.0025, (atr[i] || 0) * 0.5);
        if (Math.abs(l - zp) <= tol || (l <= zp && cl >= zp)) liqTouch = true;
      }
      if (swept) { cnt++; reasons.push("Önceki swing dibinin (" + fmtPrice(prev.p) + ") altına sarkıp üstünde kapattı (likidite süpürme)."); }
      else if (liqTouch) { cnt++; reasons.push("Long Liq bandına (" + fmtPrice(liq.longZone.price) + ") değdi."); }
      return { cnt: cnt, reasons: reasons };
    }
    function evalTop(pv, prev) {
      var i = pv.i, reasons = [], cnt = 0;
      var o = d.o[i], h = d.h[i], l = d.l[i], cl = d.c[i];
      var rng = Math.max(1e-12, h - l);
      if (prev && h > prev.p && isFinite(rsi[i]) && isFinite(rsi[prev.i]) && rsi[i] < rsi[prev.i] - 1) {
        cnt++; reasons.push("RSI negatif uyumsuzluk: fiyat daha yüksek tepe yaptı ama RSI düştü (" + rsi[prev.i].toFixed(1) + " → " + rsi[i].toFixed(1) + ").");
      } else {
        var maxR = -Infinity;
        for (var q = Math.max(0, i - 3); q <= Math.min(n - 1, i + k); q++) if (isFinite(rsi[q])) maxR = Math.max(maxR, rsi[q]);
        var rec = false;
        for (var q2 = i; q2 <= Math.min(n - 1, i + k); q2++) if (isFinite(rsi[q2]) && rsi[q2] < 70) rec = true;
        if (maxR > 70 && rec) { cnt++; reasons.push("RSI aşırı alımdan (" + maxR.toFixed(1) + ") 70 altına geri döndü."); }
        else if (maxR > 65 && rvCfg.sens === "yuksek" && rec) { cnt++; reasons.push("RSI yüksek bölgeden (" + maxR.toFixed(1) + ") geri çekildi."); }
      }
      var upperWick = h - Math.max(o, cl);
      var bearEng = i > 0 && cl < o && d.c[i - 1] > d.o[i - 1] && cl <= d.o[i - 1] && o >= d.c[i - 1];
      var bearEng2 = i + 1 < n && d.c[i + 1] < d.o[i + 1] && cl > o && d.c[i + 1] <= o && d.o[i + 1] >= cl;
      if (upperWick / rng >= 0.5 && (h - cl) / rng >= 0.6) { cnt++; reasons.push("Uzun üst fitil: mum aralığının %" + Math.round(upperWick / rng * 100) + "'i üst fitil, kapanış alt bölgede (alış reddedildi)."); }
      else if (bearEng || bearEng2) { cnt++; reasons.push("Yutan (engulfing) düşüş mumu."); }
      var av = avgVol(i);
      var spike = av > 0 && d.v[i] >= av * 1.7;
      var absorb = d.hasFlow && isFinite(d.delta[i]) && d.v[i] > 0 && d.delta[i] > 0.2 * d.v[i] && (h - cl) / rng >= 0.5;
      var cvdDiv = prev && d.hasFlow && h > prev.p && d.cvd[i] < d.cvd[prev.i];
      if (spike) { cnt++; reasons.push("Hacim sıçraması: ortalama hacmin " + (d.v[i] / av).toFixed(1) + " katı."); }
      else if (absorb) { cnt++; reasons.push("Emilim: mumda net alış baskısı var ama fiyat yukarıda tutunamadı, kapanış aşağıda."); }
      else if (cvdDiv) { cnt++; reasons.push("CVD uyumsuzluğu: fiyat daha yüksek tepe yaparken CVD daha düşük (gizli satış)."); }
      var swept = prev && h > prev.p && cl < prev.p;
      var liqTouch = false;
      if (!swept && liq && liq.shortZone && liq.shortZone.price > 0 && i >= n - 30) {
        var zp = liq.shortZone.price, tol = Math.max(zp * 0.0025, (atr[i] || 0) * 0.5);
        if (Math.abs(h - zp) <= tol || (h >= zp && cl <= zp)) liqTouch = true;
      }
      if (swept) { cnt++; reasons.push("Önceki swing tepesinin (" + fmtPrice(prev.p) + ") üstüne çıkıp altında kapattı (likidite süpürme)."); }
      else if (liqTouch) { cnt++; reasons.push("Short Liq bandına (" + fmtPrice(liq.shortZone.price) + ") değdi."); }
      return { cnt: cnt, reasons: reasons };
    }

    piv.lows.forEach(function (pv, idx) {
      var prev = idx > 0 ? piv.lows[idx - 1] : null;
      var r = evalBottom(pv, prev);
      if (r.cnt >= P.need) out.push({ kind: "dip", i: pv.i, conf: pv.i + k, t: d.t[pv.i], price: pv.p, reasons: r.reasons, cnt: r.cnt });
    });
    piv.highs.forEach(function (pv, idx) {
      var prev = idx > 0 ? piv.highs[idx - 1] : null;
      var r = evalTop(pv, prev);
      if (r.cnt >= P.need) out.push({ kind: "tepe", i: pv.i, conf: pv.i + k, t: d.t[pv.i], price: pv.p, reasons: r.reasons, cnt: r.cnt });
    });
    out.sort(function (a, b) { return a.i - b.i; });
    // sparsity: keep stronger marker when two are closer than gap bars
    var kept = [];
    out.forEach(function (m) {
      var last = kept.length ? kept[kept.length - 1] : null;
      if (last && m.i - last.i < P.gap) {
        if (m.cnt > last.cnt) kept[kept.length - 1] = m;
        return;
      }
      kept.push(m);
    });
    rvMarkers = kept;
    rvCheckAlert(n, d);
  }
  function rvCheckAlert(n, d) {
    var pk = getSymbol() + "|" + getActiveTf() + "|" + rvCfg.sens;
    if (pk !== rvPrimedKey) { rvPrimedKey = pk; rvPrimed = false; rvSeen = {}; }
    var fresh = rvMarkers.filter(function (m) { return m.conf >= n - 2; });
    if (!rvPrimed) { rvMarkers.forEach(function (m) { rvSeen[m.kind + m.t] = 1; }); rvPrimed = true; return; }
    fresh.forEach(function (m) {
      var id = m.kind + m.t;
      if (rvSeen[id]) return;
      rvSeen[id] = 1;
      if (!rvCfg.on || !isLiveMode()) return;
      var sym = getSymbol();
      var isDip = m.kind === "dip";
      var title = (isDip ? "▲ DİP" : "▼ TEPE") + " DÖNÜŞ İŞARETİ · " + sym + " " + getActiveTf();
      var sub = fmtPrice(m.price) + " · " + m.reasons[0] + " · " + nowTsiClock();
      playAlarmChime(isDip ? "long" : "short");
      showLiqToast(isDip ? "long" : "short", title, sub);
      if (rvCfg.tg) {
        sendTgAlert("🔔 StrixCharts · " + (isDip ? "DİP" : "TEPE") + " DÖNÜŞ İŞARETİ\nParite: " + sym + " (" + getActiveTf() + ")\nSeviye: " + fmtPrice(m.price) + "\nNedenler:\n- " + m.reasons.join("\n- ") + "\nSaat: " + nowTsiClock());
      }
    });
  }
  function rvRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawReversals() {
    if (!rvCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    if (!rvCfg.on) {
      if (rvCanvas.width) { rvCanvas.getContext("2d").clearRect(0, 0, rvCanvas.width, rvCanvas.height); rvCanvas.width = 0; }
      rvHits = [];
      return;
    }
    rvCompute();
    var o = of(), c = getCandles();
    if (!o || !o.chart || !o.candleSeries || !c) return;
    var sc = syncCanvas(rvCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = o.chart.timeScale(), series = o.candleSeries;
    var rightEdge = w - 64;
    rvHits = [];
    ctx.font = "700 10.5px Inter, system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "middle";
    rvMarkers.forEach(function (m) {
      var x = ts.timeToCoordinate(m.t);
      if (x == null || x < -20 || x > rightEdge) return;
      var y = series.priceToCoordinate(m.price);
      if (y == null) return;
      var dip = m.kind === "dip";
      var label = dip ? "▲ DİP" : "▼ TEPE";
      var tw = ctx.measureText(label).width;
      var pw = Math.ceil(tw + 12), ph = 17;
      var px = Math.max(2, Math.min(rightEdge - pw - 2, x - pw / 2));
      var py = dip ? y + 8 : y - ph - 8;
      if (py < 2 || py + ph > h - 18) return;
      ctx.save();
      rvRoundRect(ctx, px, py, pw, ph, 4.5);
      ctx.fillStyle = dip ? "#48d597" : "#ec5a93";
      ctx.fill();
      ctx.fillStyle = "#0b1118";
      ctx.fillText(label, px + 6, py + ph / 2 + 0.5);
      ctx.restore();
      rvHits.push({ x: px, y: py, w: pw, h: ph, m: m });
    });
  }
  function rvOnMove(ev) {
    if (!rvCfg.on || !rvTip) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var r = chartEl.getBoundingClientRect();
    var x = ev.clientX - r.left, y = ev.clientY - r.top;
    var hit = null;
    for (var i = rvHits.length - 1; i >= 0; i--) {
      var b = rvHits[i];
      if (x >= b.x - 3 && x <= b.x + b.w + 3 && y >= b.y - 3 && y <= b.y + b.h + 3) { hit = b.m; break; }
    }
    if (!hit) { rvTip.classList.add("hidden"); return; }
    var dip = hit.kind === "dip";
    rvTip.innerHTML = "<div class='gt-head'><span style='color:" + (dip ? "#48d597" : "#ec5a93") + ";font-weight:800'>" + (dip ? "▲ DİP dönüşü" : "▼ TEPE dönüşü") + "</span><span>" + hit.cnt + " onay</span></div>" +
      "<div class='gt-row'>Seviye: <b>" + fmtPrice(hit.price) + "</b> · " + rvParams().k + " mum sonra onaylandı</div>" +
      "<ul class='stx-rv-why'>" + hit.reasons.map(function (t) { return "<li>" + pnEsc(t) + "</li>"; }).join("") + "</ul>";
    rvTip.style.left = Math.max(8, Math.min(window.innerWidth - 340, ev.clientX + 14)) + "px";
    rvTip.style.top = Math.max(8, Math.min(window.innerHeight - 170, ev.clientY + 14)) + "px";
    rvTip.classList.remove("hidden");
  }
  function renderRvPop() {
    if (!rvPop) return;
    rvPop.innerHTML =
      "<div class='stx-pop-head'><b>Dönüş İşaretleri</b><button type='button' class='stx-pop-close' data-rv-close>✕</button></div>" +
      "<div class='stx-rv-row'><span>Hassasiyet</span><span class='stx-rv-sens'>" +
      ["dusuk", "orta", "yuksek"].map(function (s) { return "<button type='button' data-rv-sens='" + s + "' class='" + (rvCfg.sens === s ? "active" : "") + "'>" + RV_SENS[s].label + "</button>"; }).join("") +
      "</span></div>" +
      "<label class='stx-rv-row' style='cursor:pointer'><span>Yeni işaret gelince Telegram'a gönder</span><input type='checkbox' data-rv-tg " + (rvCfg.tg ? "checked" : "") + " /></label>" +
      "<div class='stx-rv-note'>Onaylı swing diplerinde yeşil ▲ DİP, tepelerinde kırmızı ▼ TEPE. En az 2 onay gerekir (RSI uyumsuzluğu/toparlanma, fitil veya yutan mum, hacim/CVD, likidite süpürme). İşaretin üstüne gelince nedenler görünür.</div>" +
      "<div class='stx-rv-note' data-rv-count></div>";
    rvPop.querySelector("[data-rv-close]").onclick = function () { rvPop.classList.add("hidden"); };
    rvPop.querySelectorAll("[data-rv-sens]").forEach(function (b) {
      b.onclick = function () { rvCfg.sens = b.getAttribute("data-rv-sens"); rvSave(); rvKey = ""; renderRvPop(); placePop(rvPop, rvCaret); };
    });
    rvPop.querySelector("[data-rv-tg]").onchange = function (e) { rvCfg.tg = !!e.target.checked; rvSave(); };
    var cc = rvPop.querySelector("[data-rv-count]");
    if (cc) cc.textContent = rvCfg.on ? ("Grafikte " + rvMarkers.length + " işaret var.") : "Kapalı.";
  }
  function ensureReversalUi(tbFeat, chartEl) {
    if (rvBtn) return;
    var wrap = document.createElement("div");
    wrap.className = "split";
    rvBtn = document.createElement("button");
    rvBtn.id = "reversal-toggle";
    rvBtn.type = "button";
    rvBtn.className = "btn stx-rv-btn" + (rvCfg.on ? " active" : "");
    rvBtn.textContent = "Dönüş İşaretleri";
    rvBtn.title = "Dönüş İşaretleri · onaylı dip (▲ DİP) ve tepe (▼ TEPE) dönüşleri";
    rvCaret = document.createElement("button");
    rvCaret.type = "button";
    rvCaret.className = "btn caret";
    rvCaret.innerHTML = "&#9662;";
    rvCaret.title = "Dönüş İşaretleri ayarları";
    wrap.appendChild(rvBtn);
    wrap.appendChild(rvCaret);
    tbFeat.appendChild(wrap);
    rvPop = document.createElement("div");
    rvPop.id = "stx-rv-pop";
    rvPop.className = "stx-pop hidden";
    document.body.appendChild(rvPop);
    renderRvPop();
    rvBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      rvCfg.on = !rvCfg.on;
      rvSave();
      rvBtn.classList.toggle("active", rvCfg.on);
      rvKey = "";
    });
    rvCaret.addEventListener("click", function (ev) {
      ev.stopPropagation();
      rvPop.classList.toggle("hidden");
      if (!rvPop.classList.contains("hidden")) { renderRvPop(); placePop(rvPop, rvCaret); }
    });
    document.addEventListener("click", function (ev) {
      if (rvPop && !rvPop.classList.contains("hidden") && !rvPop.contains(ev.target) && ev.target !== rvCaret) rvPop.classList.add("hidden");
    });
    rvCanvas = document.createElement("canvas");
    rvCanvas.id = "stx-rv-canvas";
    rvCanvas.className = "stx-canvas";
    chartEl.appendChild(rvCanvas);
    rvTip = document.createElement("div");
    rvTip.id = "stx-rv-tip";
    rvTip.className = "stx-rv-tip hidden";
    document.body.appendChild(rvTip);
    chartEl.addEventListener("mousemove", rvOnMove);
    chartEl.addEventListener("mouseleave", function () { if (rvTip) rvTip.classList.add("hidden"); });
  }


  // ------------------------------------------------------------------ 11. HIZ & VARIŞ PANELİ (S = V × T)
  var HZ_LS = "strix_hiz_panel_v1";
  var hzUi = null, hzLastSig = "", hzCustom = {};
  var HZ_CAP_CANDLES = 1000;

  function hzTfSeconds(c, n) {
    var lbl = getActiveTf();
    if (TR_TF_SEC[lbl]) return TR_TF_SEC[lbl];
    var diffs = [];
    for (var i = Math.max(1, n - 50); i < n; i++) {
      var d = Number(c.t[i]) - Number(c.t[i - 1]);
      if (d > 0) diffs.push(d);
    }
    if (!diffs.length) return 60;
    diffs.sort(function (a, b) { return a - b; });
    var m = diffs[Math.floor(diffs.length / 2)];
    return m > 100000 ? m / 1000 : m; // ms vs s safety
  }
  function hzDur(sec) {
    if (!isFinite(sec) || sec < 0) return "—";
    var m = Math.round(sec / 60);
    if (m < 1) return "<1 dk";
    if (m < 60) return m + " dk";
    var h = Math.floor(m / 60), mm = m % 60;
    if (h < 48) return h + " sa" + (mm ? " " + mm + " dk" : "");
    var dd = Math.floor(h / 24);
    return dd + " gün" + (h % 24 ? " " + (h % 24) + " sa" : "");
  }
  function hzClock(sec) {
    var d = new Date(Date.now() + sec * 1000 + 3 * 3600 * 1000);
    var now = new Date(Date.now() + 3 * 3600 * 1000);
    var hm = d.toISOString().slice(11, 16);
    var sameDay = d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
    return (sameDay ? "" : d.toISOString().slice(8, 10) + "." + d.toISOString().slice(5, 7) + " ") + hm + " TSİ";
  }
  function hzCandlesTxt(cn) {
    if (cn < 1) return "<1 mum";
    if (cn < 10) return "≈" + cn.toFixed(1) + " mum";
    return "≈" + Math.round(cn) + " mum";
  }
  function hzFmtSmall(v, dec) {
    var a = Math.abs(v);
    if (a === 0) return pnFmtP(0, Math.min(dec, 2)) === "—" ? "0" : (0).toFixed(Math.min(dec, 2));
    var d = dec;
    // keep ~3 significant digits for small values (e.g. speed per candle on 1000PEPE or CL)
    while (a * Math.pow(10, d) < 100 && d < 10) d++;
    return a.toLocaleString("en-US", { minimumFractionDigits: Math.min(d, dec + 4), maximumFractionDigits: d });
  }
  function hzSigned(v, dec) {
    if (!isFinite(v)) return "—";
    return (v > 0 ? "+" : v < 0 ? "−" : "") + hzFmtSmall(v, dec);
  }
  function hzDec(p) {
    var a = Math.abs(p);
    if (a >= 1000) return 1;
    if (a >= 10) return 2;
    if (a >= 1) return 3;
    if (a >= 0.01) return 5;
    return 7;
  }

  function hzStats(d, n, N) {
    var start = n - 1 - N;
    var C = d.c;
    var p0 = C[start], p1 = C[n - 1];
    var net = p1 - p0;
    var path = 0;
    for (var i = start + 1; i < n; i++) path += Math.abs(C[i] - C[i - 1]);
    var er = path > 0 ? Math.abs(net) / path : 0;
    var half = Math.floor(N / 2);
    var vAll = net / N;
    var vRecent = (C[n - 1] - C[n - 1 - half]) / half;
    var vEarlier = (C[n - 1 - half] - C[start]) / (N - half);
    // ATR over N (true range)
    var trSum = 0;
    for (var j = start + 1; j < n; j++) {
      trSum += Math.max(d.h[j] - d.l[j], Math.abs(d.h[j] - C[j - 1]), Math.abs(d.l[j] - C[j - 1]));
    }
    var atr = trSum / N;
    var absStep = path / N;
    return { N: N, p0: p0, p1: p1, net: net, netPct: p0 > 0 ? net / p0 * 100 : 0, path: path, er: er, vAll: vAll, vRecent: vRecent, vEarlier: vEarlier, atr: atr, absStep: absStep };
  }

  function hzTargetEta(price, target, st, tfSec, label, sub) {
    var dist = Math.abs(target - price);
    var dec = hzDec(price);
    var dir = target > price ? 1 : -1;
    var distTxt = fmtPrice(dist) + " (%" + (price > 0 ? (dist / price * 100).toFixed(2) : "0") + ") " + (dir > 0 ? "yukarıda" : "aşağıda");
    var html = "<div class='stx-hz-tg'><div class='stx-hz-tg-h'><b>" + pnEsc(label) + "</b><span>" + pnEsc(sub || "") + "</span></div>" +
      "<div class='stx-hz-tg-d'>Hedef " + fmtPrice(target) + " · uzaklık " + distTxt + "</div>";
    var v = st.vAll;
    var flatThr = 0.03 * st.atr;
    var toward = Math.abs(v) >= flatThr && Math.sign(v) === dir;
    if (Math.abs(v) < flatThr) {
      html += "<div class='stx-hz-eta flat'>Yönlü hız: fiyat yatay, yönlü varış süresi hesaplanamıyor.</div>";
    } else if (!toward) {
      html += "<div class='stx-hz-eta away'>Yönlü hız: fiyat hedeften uzaklaşıyor (" + (v > 0 ? "yukarı" : "aşağı") + " gidiyor).</div>";
    } else {
      var cn = dist / Math.abs(v);
      if (cn > HZ_CAP_CANDLES) {
        html += "<div class='stx-hz-eta'>Yönlü hız: " + HZ_CAP_CANDLES + " mumdan uzun, anlamlı bir tahmin yok.</div>";
      } else {
        var sec = cn * tfSec;
        html += "<div class='stx-hz-eta toward'>Yönlü hız: " + hzCandlesTxt(cn) + " · " + hzDur(sec) + " · " + hzClock(sec) + "</div>";
      }
    }
    var typ = Math.max(st.atr, st.absStep);
    if (typ > 0) {
      var rw = Math.pow(dist / typ, 2);
      if (rw > HZ_CAP_CANDLES) html += "<div class='stx-hz-rw'>Dalgalı yol: " + HZ_CAP_CANDLES + " mumdan uzun (tahmin belirsiz).</div>";
      else html += "<div class='stx-hz-rw'>Dalgalı yol (tipik): " + hzCandlesTxt(rw) + " · " + hzDur(rw * tfSec) + "</div>";
    }
    return html + "</div>";
  }

  function hzCompute() {
    var c = getCandles();
    if (!c) return null;
    var n = pnVisibleN(c);
    if (n < 12) return null;
    var d = pnSliceCandles(c, n);
    var N = Math.max(6, Math.min(n - 2, Number(hzUi.state.lookback) || 20));
    var st = hzStats(d, n, N);
    st.tfSec = hzTfSeconds(c, n);
    st.n = n;
    st.windows = [10, 20, 50].filter(function (w) { return w <= n - 2; }).map(function (w) { return hzStats(d, n, w); });
    return st;
  }

  function hzRender() {
    if (!hzUi || !hzUi.isOpen()) return;
    var body = hzUi.panel.querySelector("[data-hz-out]");
    if (!body) return;
    hzUi.setSym();
    var st = hzCompute();
    if (!st) { body.innerHTML = "<div class='stx-ob-empty'>Hesap için yeterli mum yok.</div>"; return; }
    var sym = getSymbol();
    var price = st.p1;
    var dec = hzDec(price);
    var perHour = 3600 / st.tfSec;
    var erTxt = st.er >= 0.5 ? "düz (yönlü hareket)" : st.er >= 0.3 ? "karışık" : "dalgalı (zikzak)";
    var spTxt;
    var ar = Math.abs(st.vRecent), ae = Math.abs(st.vEarlier);
    if (ar > ae * 1.2) spTxt = "hızlanıyor";
    else if (ar < ae * 0.8) spTxt = "yavaşlıyor";
    else spTxt = "aynı hızda";
    var dirTxt = st.vAll > 0.03 * st.atr ? "yukarı" : st.vAll < -0.03 * st.atr ? "aşağı" : "yatay";
    var horizon = Number(hzUi.state.horizon) || 60; // minutes
    var hc = horizon * 60 / st.tfSec;
    var proj = st.vAll * hc;
    var vol = st.atr * Math.sqrt(hc);
    var winHtml = st.windows.map(function (w) {
      return "<span" + (w.N === st.N ? " class='on'" : "") + ">" + w.N + " mum: " + hzSigned(w.net, dec) + " · ER " + w.er.toFixed(2) + "</span>";
    }).join("");
    var html =
      "<div class='stx-hz-sec'><div class='stx-hz-t'>Hız · son " + st.N + " mum (" + pnEsc(getActiveTf()) + ")</div>" +
      "<div class='stx-hz-kv'><span>Net hareket (S)</span><b>" + hzSigned(st.net, dec) + " (" + (st.netPct >= 0 ? "+" : "−") + Math.abs(st.netPct).toFixed(2) + "%)</b></div>" +
      "<div class='stx-hz-kv'><span>Toplam yol</span><b>" + hzFmtSmall(st.path, dec) + "</b></div>" +
      "<div class='stx-hz-kv'><span>Yönlü hız (V)</span><b>" + hzSigned(st.vAll, dec) + " / mum · " + hzSigned(st.vAll * perHour, dec) + " / saat · " + dirTxt + "</b></div>" +
      "<div class='stx-hz-kv'><span>ATR</span><b>" + hzFmtSmall(st.atr, dec) + " / mum</b></div>" +
      "<div class='stx-hz-kv'><span>Hız değişimi</span><b>" + spTxt + " (son yarı " + hzSigned(st.vRecent, dec) + ", önceki " + hzSigned(st.vEarlier, dec) + ")</b></div>" +
      "<div class='stx-hz-kv'><span>Verimlilik (ER)</span><b>" + st.er.toFixed(2) + " · " + erTxt + "</b></div>" +
      "<div class='stx-hz-wins'>" + winHtml + "</div></div>" +
      "<div class='stx-hz-sec'><div class='stx-hz-t'>Tahmini hareket · sonraki " + (horizon >= 60 ? (horizon / 60) + " saat" : horizon + " dk") + " (" + (hc < 1 ? hc.toFixed(1) : Math.round(hc)) + " mum)</div>" +
      "<div class='stx-hz-kv'><span>Hız korunursa</span><b>" + hzSigned(proj, dec) + " → " + fmtPrice(price + proj) + "</b></div>" +
      "<div class='stx-hz-kv'><span>Oynaklık aralığı</span><b>" + fmtPrice(price - vol) + " – " + fmtPrice(price + vol) + " (±" + hzFmtSmall(vol, dec) + ")</b></div></div>" +
      "<div class='stx-hz-sec'><div class='stx-hz-t'>Bölgelere varış · fiyat " + fmtPrice(price) + "</div>";
    var zones = znFor(sym).slice().sort(function (a, b) {
      function dd(z) { return price >= z.lower && price <= z.upper ? 0 : Math.min(Math.abs(price - z.lower), Math.abs(price - z.upper)); }
      return dd(a) - dd(b);
    });
    if (!zones.length) html += "<div class='stx-hz-empty'>Bu paritede kayıtlı bölge yok. Bölgeler panelinden ekleyebilir ya da aşağıya hedef fiyat yazabilirsin.</div>";
    zones.forEach(function (z) {
      var nm = z.name || ZN_TYPES[z.type].label;
      var sub = ZN_TYPES[z.type].label + (z.tf ? " · " + z.tf : "");
      if (price >= z.lower && price <= z.upper) {
        html += "<div class='stx-hz-tg'><div class='stx-hz-tg-h'><b>" + pnEsc(nm) + "</b><span>" + pnEsc(sub) + "</span></div><div class='stx-hz-eta in'>Fiyat bu bölgenin içinde (" + fmtPrice(z.lower) + " – " + fmtPrice(z.upper) + ").</div></div>";
        return;
      }
      var target = price < z.lower ? z.lower : z.upper;
      html += hzTargetEta(price, target, st, st.tfSec, nm, sub + " · " + fmtPrice(z.lower) + "–" + fmtPrice(z.upper));
    });
    var custom = hzCustom[sym];
    if (isFinite(custom) && custom > 0) {
      if (Math.abs(custom - price) <= st.atr * 0.02) html += "<div class='stx-hz-tg'><div class='stx-hz-tg-h'><b>Özel hedef</b></div><div class='stx-hz-eta in'>Fiyat hedefte (" + fmtPrice(custom) + ").</div></div>";
      else html += hzTargetEta(price, custom, st, st.tfSec, "Özel hedef", "");
    }
    html += "</div><div class='stx-ob-foot'>Hepsi tahmindir, garanti değildir. Yönlü süre T = S / V; dalgalı yol (S / tipik mum hareketi)² ile hesaplanır.</div>";
    var sig = html;
    if (sig === hzLastSig) return;
    hzLastSig = sig;
    body.innerHTML = html;
  }

  function ensureHizPanel(tbFeat) {
    if (hzUi) return;
    hzUi = pnMakePanel({
      id: "stx-hz-panel", cls: "stx-hz-panel", ls: HZ_LS, toolbar: tbFeat,
      btnId: "hiz-toggle", btnCls: "stx-hz-btn", btnText: "Hız & Varış",
      btnTitle: "Hız & Varış · S = V × T ile hız ve bölgelere tahmini varış süresi",
      title: "Hız & Varış", defLeft: 14, defTopExtra: 40,
      body:
        "<div class='stx-hz-tools'>" +
        "<label>Bakış <select data-hz-n>" + [10, 20, 30, 50, 100].map(function (n) { return "<option value='" + n + "'>" + n + " mum</option>"; }).join("") + "</select></label>" +
        "<label>Süre <select data-hz-h><option value='30'>30 dk</option><option value='60'>1 saat</option><option value='240'>4 saat</option></select></label>" +
        "</div>" +
        "<div class='stx-hz-custom'><input type='text' inputmode='decimal' data-hz-target placeholder='Özel hedef fiyat' /><button type='button' class='stx-zn-mini' data-hz-add>Ekle</button><button type='button' class='stx-zn-mini' data-hz-clear title='Özel hedefi kaldır'>Sil</button></div>" +
        "<div data-hz-out><div class='stx-ob-empty'>Hesaplanıyor…</div></div>",
      onToggle: function (open) { if (open) { hzLastSig = ""; hzRender(); } }
    });
    var ns = hzUi.panel.querySelector("[data-hz-n]");
    ns.value = String(Number(hzUi.state.lookback) || 20);
    if (!ns.value) ns.value = "20";
    ns.addEventListener("change", function () { hzUi.state.lookback = Number(ns.value) || 20; hzUi.save(); hzLastSig = ""; hzRender(); });
    var hs = hzUi.panel.querySelector("[data-hz-h]");
    hs.value = String(Number(hzUi.state.horizon) || 60);
    if (!hs.value) hs.value = "60";
    hs.addEventListener("change", function () { hzUi.state.horizon = Number(hs.value) || 60; hzUi.save(); hzLastSig = ""; hzRender(); });
    var inp = hzUi.panel.querySelector("[data-hz-target]");
    function addCustom() {
      var v = parseFloat(String(inp.value).replace(",", "."));
      if (!isFinite(v) || v <= 0) return;
      hzCustom[getSymbol()] = v;
      hzUi.state.custom = hzCustom;
      hzUi.save();
      hzLastSig = "";
      hzRender();
    }
    hzUi.panel.querySelector("[data-hz-add]").addEventListener("click", addCustom);
    inp.addEventListener("keydown", function (e) { if (e.key === "Enter") addCustom(); });
    hzUi.panel.querySelector("[data-hz-clear]").addEventListener("click", function () {
      delete hzCustom[getSymbol()];
      inp.value = "";
      hzUi.state.custom = hzCustom;
      hzUi.save();
      hzLastSig = "";
      hzRender();
    });
    if (hzUi.state.custom && typeof hzUi.state.custom === "object") hzCustom = hzUi.state.custom;
    if (hzCustom[getSymbol()]) inp.value = String(hzCustom[getSymbol()]);
    if (hzUi.isOpen()) hzRender();
    setInterval(function () { if (hzUi.isOpen()) hzRender(); }, 2000);
  }


  // ================================================================== 12. DEEP ORDER BOOK INTEL & COMMENTARY + FORWARD LOG
  var OB_FWD_LS = "strix_ob_forward_v1";
  var obIntelState = {
    sym: "",
    samples: 0,
    emaBidPct05: 50,
    emaBidPct15: 50,
    emaDepth05: 0,
    emaSpreadPct: 0,
    imbStreakSide: "",
    imbStreakStart: 0,
    trackedWalls: {}, // key -> { side, price, firstSeen, lastSeen, peakUsd, curUsd, samples, distPct }
    persistentWalls: [],
    events: [],       // { ts, clock, text, tone }
    eventCd: {},      // key -> ts
    summaryLines: [],
    score: 0,         // cautious [-55, +55] for Asistan+
    valText: "Bekleniyor",
    reason: "",
    lastTs: 0,
    mid: 0
  };
  var obBgTimer = null;
  var obFwdRecords = [];
  try {
    var _rawFwd = JSON.parse(localStorage.getItem(OB_FWD_LS) || "[]");
    if (Array.isArray(_rawFwd)) obFwdRecords = _rawFwd.slice(-60);
  } catch (e) {}
  function obSaveFwd() { try { localStorage.setItem(OB_FWD_LS, JSON.stringify(obFwdRecords.slice(-60))); } catch (e) {} }

  function obResetIntel(sym) {
    obIntelState.sym = sym;
    obIntelState.samples = 0;
    obIntelState.emaBidPct05 = 50;
    obIntelState.emaBidPct15 = 50;
    obIntelState.emaDepth05 = 0;
    obIntelState.emaSpreadPct = 0;
    obIntelState.imbStreakSide = "";
    obIntelState.imbStreakStart = 0;
    obIntelState.trackedWalls = {};
    obIntelState.persistentWalls = [];
    obIntelState.events = [];
    obIntelState.eventCd = {};
    obIntelState.summaryLines = [];
    obIntelState.score = 0;
    obIntelState.valText = "Veri toplanıyor…";
    obIntelState.reason = "";
    obIntelState.lastTs = 0;
    obIntelState.mid = 0;
  }

  function obPushEvent(key, text, tone) {
    var now = Date.now();
    if (obIntelState.eventCd[key] && now - obIntelState.eventCd[key] < 25000) return;
    obIntelState.eventCd[key] = now;
    obIntelState.events.unshift({ ts: now, clock: nowTsiClock().slice(0, 5), text: text, tone: tone || "info" });
    if (obIntelState.events.length > 6) obIntelState.events.length = 6;
  }

  function obAnalyzeSnapshot(sym, bids, asks) {
    if (!bids || !bids.length || !asks || !asks.length) return;
    if (obIntelState.sym !== sym) obResetIntel(sym);
    var now = Date.now();
    var bestBid = bids[0][0], bestAsk = asks[0][0];
    if (!(bestBid > 0) || !(bestAsk > 0) || bestAsk < bestBid) return;
    var mid = (bestBid + bestAsk) / 2;
    var spreadPct = (bestAsk - bestBid) / mid * 100;
    obIntelState.mid = mid;
    obIntelState.lastTs = now;
    obIntelState.samples++;

    // Aggregate deeper book within +-0.5% and +-1.5%
    var b05 = 0, a05 = 0, b15 = 0, a15 = 0;
    var bStep = mid * 0.0004; // 4 bps bucket for wall clustering
    if (!(bStep > 0)) bStep = 0.01;
    var bidBuckets = {}, askBuckets = {};
    for (var i = 0; i < bids.length; i++) {
      var bp = bids[i][0], bq = bids[i][1];
      if (!(bq > 0)) continue;
      var bd = (mid - bp) / mid;
      var bu = bp * bq;
      if (bd <= 0.005) b05 += bu;
      if (bd <= 0.015) {
        b15 += bu;
        if (bd <= 0.012) {
          var bk = String(Math.floor(bp / bStep));
          if (!bidBuckets[bk]) bidBuckets[bk] = { price: Math.floor(bp / bStep) * bStep, usd: 0 };
          bidBuckets[bk].usd += bu;
        }
      }
    }
    for (var j = 0; j < asks.length; j++) {
      var ap = asks[j][0], aq = asks[j][1];
      if (!(aq > 0)) continue;
      var ad = (ap - mid) / mid;
      var au = ap * aq;
      if (ad <= 0.005) a05 += au;
      if (ad <= 0.015) {
        a15 += au;
        if (ad <= 0.012) {
          var ak = String(Math.ceil(ap / bStep));
          if (!askBuckets[ak]) askBuckets[ak] = { price: Math.ceil(ap / bStep) * bStep, usd: 0 };
          askBuckets[ak].usd += au;
        }
      }
    }
    // Fallback if book is shallower than 0.5%
    if (b05 + a05 === 0) {
      for (var i2 = 0; i2 < bids.length; i2++) b05 += bids[i2][0] * bids[i2][1];
      for (var j2 = 0; j2 < asks.length; j2++) a05 += asks[j2][0] * asks[j2][1];
    }
    var tot05 = b05 + a05, tot15 = b15 + a15;
    var rawBid05 = tot05 > 0 ? (b05 / tot05 * 100) : 50;
    var rawBid15 = tot15 > 0 ? (b15 / tot15 * 100) : rawBid05;

    var alpha = obIntelState.samples === 1 ? 1 : 0.25;
    obIntelState.emaBidPct05 = obIntelState.emaBidPct05 * (1 - alpha) + rawBid05 * alpha;
    obIntelState.emaBidPct15 = obIntelState.emaBidPct15 * (1 - alpha) + rawBid15 * alpha;
    obIntelState.emaDepth05 = obIntelState.samples === 1 ? tot05 : (obIntelState.emaDepth05 * 0.88 + tot05 * 0.12);
    obIntelState.emaSpreadPct = obIntelState.samples === 1 ? spreadPct : (obIntelState.emaSpreadPct * 0.88 + spreadPct * 0.12);

    // Sustained imbalance streak
    var sideNow = obIntelState.emaBidPct05 >= 62 ? "bid" : (obIntelState.emaBidPct05 <= 38 ? "ask" : "");
    if (sideNow && sideNow === obIntelState.imbStreakSide) {
      var durSec = Math.round((now - obIntelState.imbStreakStart) / 1000);
      if (durSec >= 15 && durSec <= 25) {
        obPushEvent("imb:" + sideNow,
          (sideNow === "bid" ? "Alıcı baskısı sürüyor (%" + Math.round(obIntelState.emaBidPct05) + ")" : "Satıcı baskısı sürüyor (%" + Math.round(100 - obIntelState.emaBidPct05) + ")"),
          sideNow === "bid" ? "bull" : "bear");
      }
    } else if (sideNow) {
      obIntelState.imbStreakSide = sideNow;
      obIntelState.imbStreakStart = now;
    } else {
      obIntelState.imbStreakSide = "";
      obIntelState.imbStreakStart = 0;
    }

    // Notable walls detection across buckets
    var allB = [];
    Object.keys(bidBuckets).forEach(function (k) { allB.push({ side: "bid", key: "b:" + k, price: bidBuckets[k].price, usd: bidBuckets[k].usd }); });
    Object.keys(askBuckets).forEach(function (k) { allB.push({ side: "ask", key: "a:" + k, price: askBuckets[k].price, usd: askBuckets[k].usd }); });
    var usds = allB.map(function (x) { return x.usd; }).sort(function (a, b) { return a - b; });
    var medUsd = usds.length ? usds[Math.floor(usds.length / 2)] : 0;
    var meanUsd = usds.length ? usds.reduce(function (a, b) { return a + b; }, 0) / usds.length : 0;
    var minWallUsd = Math.max(medUsd * 5.5, meanUsd * 3.0, tot05 * 0.09);
    var curMap = {};
    allB.forEach(function (b) {
      if (b.usd >= minWallUsd && b.usd > 5000) curMap[b.key] = b;
    });

    // Update tracked walls & detect pulled/eaten
    var trk = obIntelState.trackedWalls;
    Object.keys(curMap).forEach(function (k) {
      var b = curMap[k];
      var distPct = (b.price - mid) / mid * 100;
      if (!trk[k]) {
        trk[k] = { side: b.side, price: b.price, firstSeen: now, lastSeen: now, peakUsd: b.usd, curUsd: b.usd, samples: 1, distPct: distPct };
      } else {
        trk[k].lastSeen = now;
        trk[k].curUsd = b.usd;
        trk[k].peakUsd = Math.max(trk[k].peakUsd, b.usd);
        trk[k].samples++;
        trk[k].distPct = distPct;
      }
    });
    Object.keys(trk).forEach(function (k) {
      var w = trk[k];
      if (curMap[k]) return;
      var age = now - w.lastSeen;
      if (w.samples >= 3) {
        // Wall vanished after being persistent
        var distNow = Math.abs(w.price - mid) / mid;
        var crossed = (w.side === "bid" && mid <= w.price * 1.0008) || (w.side === "ask" && mid >= w.price * 0.9992) || distNow < 0.0008;
        if (crossed) {
          obPushEvent("eat:" + k, fmtPrice(w.price) + " " + (w.side === "bid" ? "alış" : "satış") + " duvarı yenildi (" + fmtUsd(w.peakUsd) + ")", w.side === "bid" ? "bear" : "bull");
        } else {
          obPushEvent("pull:" + k, fmtPrice(w.price) + " " + (w.side === "bid" ? "alış" : "satış") + " duvarı çekildi (" + fmtUsd(w.peakUsd) + ")", "warn");
        }
        delete trk[k];
      } else if (age > 12000) {
        delete trk[k];
      }
    });

    var persist = Object.keys(trk).map(function (k) { return trk[k]; })
      .filter(function (w) { return w.samples >= 3; })
      .sort(function (a, b) { return b.curUsd - a.curUsd; })
      .slice(0, 4);
    obIntelState.persistentWalls = persist;

    // Thin liquidity / wide spread
    var thinLiq = obIntelState.samples >= 4 && obIntelState.emaDepth05 > 0 && tot05 < obIntelState.emaDepth05 * 0.58;
    var wideSpread = obIntelState.samples >= 4 && obIntelState.emaSpreadPct > 0 && spreadPct > obIntelState.emaSpreadPct * 2.2 && spreadPct > 0.015;
    if (thinLiq) obPushEvent("thin", "±%0.5 derinlikte likidite inceldi (" + fmtUsd(tot05) + ")", "warn");
    if (wideSpread) obPushEvent("spread", "Spread olağandışı genişledi (%" + spreadPct.toFixed(3) + ")", "warn");

    // Build concise plain-Turkish commentary (max 3 lines)
    var lines = [];
    var bp05 = Math.round(obIntelState.emaBidPct05);
    var streakSec = obIntelState.imbStreakStart ? Math.round((now - obIntelState.imbStreakStart) / 1000) : 0;
    if (bp05 >= 62) {
      lines.push("±%0.5 derinlikte alıcılar %" + bp05 + " baskın" + (streakSec >= 10 ? " (" + streakSec + " sn'dir sürüyor)." : "."));
    } else if (bp05 <= 38) {
      lines.push("±%0.5 derinlikte satıcılar %" + (100 - bp05) + " baskın" + (streakSec >= 10 ? " (" + streakSec + " sn'dir sürüyor)." : "."));
    } else {
      lines.push("±%0.5 derinlik dengede (Alış %" + bp05 + " / Satış %" + (100 - bp05) + ", toplam " + fmtUsd(tot05) + ").");
    }
    if (persist.length) {
      var topW = persist[0];
      var dStr = (topW.distPct >= 0 ? "+" : "") + topW.distPct.toFixed(2) + "%";
      lines.push((topW.side === "bid" ? "Altta " : "Üstte ") + fmtPrice(topW.price) + " (" + dStr + ") seviyesinde " + fmtUsd(topW.curUsd) + " kalıcı " + (topW.side === "bid" ? "alış" : "satış") + " duvarı.");
    } else if (obIntelState.samples >= 3) {
      lines.push("Yakın ±%1.2 bantta belirgin kalıcı duvar yok.");
    }
    if (wideSpread) lines.push("Uyarı: spread normalin üstünde (%" + spreadPct.toFixed(3) + "), kayma riski.");
    else if (thinLiq) lines.push("Uyarı: yakın derinlik inceldi (" + fmtUsd(tot05) + "), ani sıçrama olabilir.");
    obIntelState.summaryLines = lines.slice(0, 3);

    // Cautious score for Asistan+ (capped to [-55, +55]; 25 Dec research showed OB alone doesn't hold OOS)
    var sc = 0;
    if (bp05 >= 62 && streakSec >= 10) sc += Math.min(35, (bp05 - 50) * 1.4);
    else if (bp05 <= 38 && streakSec >= 10) sc -= Math.min(35, (50 - bp05) * 1.4);
    var bWallUsd = 0, aWallUsd = 0;
    persist.forEach(function (w) { if (w.side === "bid") bWallUsd += w.curUsd; else aWallUsd += w.curUsd; });
    if (bWallUsd + aWallUsd > 0) sc += ((bWallUsd - aWallUsd) / (bWallUsd + aWallUsd)) * 20;
    obIntelState.score = clamp(Math.round(sc), -55, 55);
    obIntelState.valText = "Alış %" + bp05 + (persist.length ? (" · " + persist.length + " duvar") : "");
    if (obIntelState.score >= 16) {
      obIntelState.reason = "Order Book (±%0.5) alıcı ağırlıklı (%" + bp05 + ") — ikincil teyit olarak olumlu (tek başına zayıf).";
    } else if (obIntelState.score <= -16) {
      obIntelState.reason = "Order Book (±%0.5) satıcı ağırlıklı (%" + (100 - bp05) + ") — ikincil teyit olarak baskılı (tek başına zayıf).";
    } else {
      obIntelState.reason = "";
    }

    // Forward outcome tracker for OB-based strategy ideas (cannot be backtested on free history)
    obUpdateForwardOutcomes(sym, mid, now);
    if (Math.abs(obIntelState.score) >= 24 && streakSec >= 15) {
      var lastSame = obFwdRecords.length ? obFwdRecords[obFwdRecords.length - 1] : null;
      if (!lastSame || lastSame.sym !== sym || now - lastSame.ts > 15 * 60000) {
        obFwdRecords.push({
          id: now.toString(36),
          sym: sym,
          ts: now,
          clock: nowTsiClock().slice(0, 5),
          dir: obIntelState.score > 0 ? "long" : "short",
          entry: mid,
          note: (obIntelState.score > 0 ? "Alış %" + bp05 : "Satış %" + (100 - bp05)) + (persist.length ? " + duvar" : ""),
          res15: null,
          res60: null
        });
        obSaveFwd();
      }
    }
    obRenderCommentary();
  }

  function obUpdateForwardOutcomes(sym, mid, now) {
    var dirty = false;
    for (var i = 0; i < obFwdRecords.length; i++) {
      var rec = obFwdRecords[i];
      if (rec.sym !== sym) continue;
      var ageMin = (now - rec.ts) / 60000;
      var chgPct = ((mid - rec.entry) / rec.entry) * 100 * (rec.dir === "long" ? 1 : -1);
      if (rec.res15 === null && ageMin >= 15) { rec.res15 = Number(chgPct.toFixed(3)); dirty = true; }
      if (rec.res60 === null && ageMin >= 60) { rec.res60 = Number(chgPct.toFixed(3)); dirty = true; }
    }
    if (dirty) obSaveFwd();
  }

  function obRenderCommentary() {
    if (!obUi || !obUi.isOpen()) return;
    var box = obUi.panel.querySelector("[data-ob-intel]");
    if (!box) return;
    var st = obIntelState;
    if (!st.summaryLines.length) {
      box.innerHTML = "<div class='stx-obi-title'>Yorum &amp; Derinlik Tespitleri</div><div class='stx-obi-muted'>Derin emir defteri (500 kademe) analiz ediliyor…</div>";
      return;
    }
    var sumHtml = st.summaryLines.map(function (l) { return "<li>" + pnEsc(l) + "</li>"; }).join("");
    var evHtml = st.events.length
      ? "<div class='stx-obi-evhead'>Son Olaylar</div><div class='stx-obi-evs'>" +
        st.events.slice(0, 4).map(function (e) {
          return "<div class='stx-obi-ev " + pnEsc(e.tone) + "'><span>" + pnEsc(e.clock) + "</span>" + pnEsc(e.text) + "</div>";
        }).join("") + "</div>"
      : "";
    box.innerHTML = "<div class='stx-obi-title'>Yorum &amp; Derinlik Tespitleri <span class='stx-obi-tag'>±%0.5–1.5</span></div>" +
      "<ul class='stx-obi-list'>" + sumHtml + "</ul>" + evHtml;
  }

  function obSyncBgPolling() {
    var needBg = apOpen && (!obUi || !obUi.isOpen());
    if (needBg && !obBgTimer) {
      var poll = async function () {
        if (!apOpen || (obUi && obUi.isOpen())) return;
        var sym = getSymbol();
        try {
          var r = await fetch("https://fapi.binance.com/fapi/v1/depth?symbol=" + encodeURIComponent(sym) + "&limit=500");
          if (!r.ok) return;
          var d = await r.json();
          if (getSymbol() !== sym) return;
          var bids = (d.bids || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; });
          var asks = (d.asks || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; });
          obAnalyzeSnapshot(sym, bids, asks);
        } catch (e) {}
      };
      poll();
      obBgTimer = setInterval(poll, 15000);
    } else if (!needBg && obBgTimer) {
      clearInterval(obBgTimer);
      obBgTimer = null;
    }
  }


  // ================================================================== 13. ENRICHED ICT & PRICE ACTION MODULE (attached to #ict-pop)
  var ICT_PA_LS = "strix_ict_pa_v1";
  var ICT_PA_CONCEPTS = [
    { id: "swing",  label: "Swing High / Swing Low",     def: true,  desc: "Onaylı tepe (SH) ve dip (SL) dönüş noktaları" },
    { id: "bos",    label: "BOS (Yapı Kırılımı)",        def: true,  desc: "Trend yönünde son swing tepe/dibinin kapanışla kırılması" },
    { id: "choch",  label: "CHoCH / MSS (Dönüş)",        def: true,  desc: "Ters yöne ilk yapı kırılımı — olası trend değişimi" },
    { id: "ob",     label: "Order Block (OB)",           def: true,  desc: "Yapı kıran sert hareketten önceki son zıt renkli mum" },
    { id: "bb",     label: "Breaker Block (BB)",         def: false, desc: "Kapanışla kırılıp destek↔direnç rol değiştiren OB" },
    { id: "mb",     label: "Mitigation Block (MB)",      def: false, desc: "Süpürme olmadan başarısız olup yeniden test edilen blok" },
    { id: "hhll",   label: "HH / HL / LH / LL",          def: false, desc: "Yükselen/alçalan tepe ve dip yapı etiketleri" },
    { id: "bslssl", label: "BSL / SSL Likidite",         def: false, desc: "Alıcı (BSL) ve satıcı (SSL) stop kümelerinin uç seviyeleri" },
    { id: "eqhl",   label: "EQH / EQL (Eşit Tepe/Dip)",  def: false, desc: "Birbirine çok yakın çift tepe/dip — güçlü likidite mıknatısı" },
    { id: "sweep",  label: "Likidite Süpürme (Sweep)",   def: false, desc: "Önceki swing üstüne/altına fitil atıp içeride kapanma" },
    { id: "pd",     label: "Premium / Discount (EQ %50)",def: false, desc: "Son işlem aralığının %50 üstü pahalı, altı ucuz bölge" },
    { id: "ote",    label: "OTE (%61.8 – %78.6)",        def: false, desc: "Son impuls hareketinin optimal Fibonacci giriş bandı" },
    { id: "pdhl",   label: "PDH / PDL (Önceki Gün)",     def: false, desc: "Önceki UTC gününün en yüksek ve en düşük seviyeleri" },
    { id: "disp",   label: "Displacement (Sert İvme)",   def: false, desc: "Gövdesi 1.5× ATR üstünde güçlü kurumsal mumlar" }
  ];
  var ictPaDef = {};
  ICT_PA_CONCEPTS.forEach(function (c) { ictPaDef[c.id] = c.def; });
  var ictPaCfg = pnLoad(ICT_PA_LS, ictPaDef);
  var ictPaCanvas = null, ictPaKey = "", ictPaCache = null;

  function ictPaSave() { pnSave(ICT_PA_LS, ictPaCfg); }
  function ictToggleActive() {
    var b = document.getElementById("ict-toggle");
    return !!(b && b.classList.contains("active"));
  }

  // Zero-lookahead causal ICT & Price Action engine on candle series d ({t,o,h,l,c,v})
  // Every swing pivot at index p is ONLY known once bar i = p + k closes.
  function ictPaAnalyze(d, k) {
    k = k || 3;
    var n = d.c.length;
    var out = {
      swings: [],   // { i, conf, kind:'H'|'L', price, tag:'HH'|'HL'|'LH'|'LL'|'SH'|'SL' }
      bos: [],      // { i, fromI, price, dir:'bull'|'bear', kind:'BOS'|'CHoCH' }
      obs: [],      // { i, t, high, low, dir:'bull'|'bear', broken:false, brokenAt:-1, breaker:false }
      mbs: [],      // { i, t, high, low, dir:'bull'|'bear' }
      sweeps: [],   // { i, t, price, level, dir:'bull'|'bear' }
      eqs: [],      // { i1, i2, price, kind:'EQH'|'EQL' }
      bsl: null,    // { price, i }
      ssl: null,    // { price, i }
      range: null,  // { high, low, eq, dir, oteLow, oteHigh, startI }
      pdh: null, pdl: null,
      disps: [],    // { i, t, dir:'bull'|'bear', price }
      fvgs: []      // { i, low, high, dir:'bull'|'bear', active:true }
    };
    if (n < 20) return out;
    var atr = pnAtr(d.h, d.l, d.c, 14);
    var lastH = null, prevH = null, lastL = null, prevL = null;
    var trend = 0; // 1 bull, -1 bear, 0 init
    var brokenHIdx = -1, brokenLIdx = -1;
    var activeObs = [];
    var activeFvgs = [];

    for (var i = 0; i < n; i++) {
      var a = atr[i] || (d.c[i] * 0.004);
      // 1. Causal FVG (3-bar pattern ending at bar i)
      if (i >= 2) {
        if (d.l[i] > d.h[i - 2] && (d.l[i] - d.h[i - 2]) >= a * 0.2) {
          var fg = { i: i, low: d.h[i - 2], high: d.l[i], dir: "bull", active: true };
          out.fvgs.push(fg); activeFvgs.push(fg);
        } else if (d.h[i] < d.l[i - 2] && (d.l[i - 2] - d.h[i]) >= a * 0.2) {
          var fg2 = { i: i, low: d.h[i], high: d.l[i - 2], dir: "bear", active: true };
          out.fvgs.push(fg2); activeFvgs.push(fg2);
        }
        for (var f = activeFvgs.length - 1; f >= 0; f--) {
          var z = activeFvgs[f];
          if (z.i === i) continue;
          if ((z.dir === "bull" && d.c[i] < z.low) || (z.dir === "bear" && d.c[i] > z.high)) {
            z.active = false; activeFvgs.splice(f, 1);
          }
        }
      }

      // 2. Displacement candle
      var body = Math.abs(d.c[i] - d.o[i]);
      var rng = Math.max(1e-12, d.h[i] - d.l[i]);
      if (i >= 14 && body >= a * 1.5 && body / rng >= 0.65) {
        out.disps.push({ i: i, t: d.t[i], dir: d.c[i] > d.o[i] ? "bull" : "bear", price: d.c[i] > d.o[i] ? d.l[i] : d.h[i] });
      }

      // 3. Causal confirmed pivot at p = i - k
      var p = i - k;
      if (p >= k) {
        var isH = true, isL = true;
        for (var u = 1; u <= k; u++) {
          if (d.h[p] < d.h[p - u] || d.h[p] <= d.h[p + u]) isH = false;
          if (d.l[p] > d.l[p - u] || d.l[p] >= d.l[p + u]) isL = false;
        }
        if (isH) {
          var tagH = lastH ? (d.h[p] > lastH.price ? "HH" : "LH") : "SH";
          var swH = { i: p, conf: i, t: d.t[p], kind: "H", price: d.h[p], tag: tagH };
          out.swings.push(swH);
          // Equal Highs check
          if (lastH && Math.abs(d.h[p] - lastH.price) <= Math.max(a * 0.28, d.h[p] * 0.0008) && (p - lastH.i) >= 4) {
            out.eqs.push({ i1: lastH.i, i2: p, t1: d.t[lastH.i], t2: d.t[p], price: (d.h[p] + lastH.price) / 2, kind: "EQH" });
          }
          // Mitigation block: lower high (failed to sweep prior high)
          if (lastH && d.h[p] < lastH.price && trend === -1) {
            for (var mb = p; mb >= Math.max(0, p - 4); mb--) {
              if (d.c[mb] > d.o[mb]) { out.mbs.push({ i: mb, t: d.t[mb], high: d.h[mb], low: d.l[mb], dir: "bear" }); break; }
            }
          }
          prevH = lastH; lastH = swH;
        }
        if (isL) {
          var tagL = lastL ? (d.l[p] < lastL.price ? "LL" : "HL") : "SL";
          var swL = { i: p, conf: i, t: d.t[p], kind: "L", price: d.l[p], tag: tagL };
          out.swings.push(swL);
          if (lastL && Math.abs(d.l[p] - lastL.price) <= Math.max(a * 0.28, d.l[p] * 0.0008) && (p - lastL.i) >= 4) {
            out.eqs.push({ i1: lastL.i, i2: p, t1: d.t[lastL.i], t2: d.t[p], price: (d.l[p] + lastL.price) / 2, kind: "EQL" });
          }
          if (lastL && d.l[p] > lastL.price && trend === 1) {
            for (var mb2 = p; mb2 >= Math.max(0, p - 4); mb2--) {
              if (d.c[mb2] < d.o[mb2]) { out.mbs.push({ i: mb2, t: d.t[mb2], high: d.h[mb2], low: d.l[mb2], dir: "bull" }); break; }
            }
          }
          prevL = lastL; lastL = swL;
        }
      }

      // 4. Liquidity Sweep (wick beyond prior confirmed swing, close back inside)
      if (lastH && lastH.i < i && d.h[i] > lastH.price && d.c[i] < lastH.price) {
        out.sweeps.push({ i: i, t: d.t[i], price: d.h[i], level: lastH.price, dir: "bear" });
      }
      if (lastL && lastL.i < i && d.l[i] < lastL.price && d.c[i] > lastL.price) {
        out.sweeps.push({ i: i, t: d.t[i], price: d.l[i], level: lastL.price, dir: "bull" });
      }

      // 5. BOS / CHoCH + Order Block creation
      if (lastH && lastH.i !== brokenHIdx && d.c[i] > lastH.price) {
        brokenHIdx = lastH.i;
        var kindB = trend === -1 ? "CHoCH" : "BOS";
        trend = 1;
        out.bos.push({ i: i, fromI: lastH.i, t1: d.t[lastH.i], t2: d.t[i], price: lastH.price, dir: "bull", kind: kindB });
        // Bullish OB: last bearish candle before the impulsive push
        for (var ob = i - 1; ob >= Math.max(0, i - 12); ob--) {
          if (d.c[ob] < d.o[ob]) {
            var newOb = { i: ob, conf: i, t: d.t[ob], high: d.h[ob], low: d.l[ob], dir: "bull", broken: false, brokenAt: -1, breaker: false };
            out.obs.push(newOb); activeObs.push(newOb);
            break;
          }
        }
      }
      if (lastL && lastL.i !== brokenLIdx && d.c[i] < lastL.price) {
        brokenLIdx = lastL.i;
        var kindS = trend === 1 ? "CHoCH" : "BOS";
        trend = -1;
        out.bos.push({ i: i, fromI: lastL.i, t1: d.t[lastL.i], t2: d.t[i], price: lastL.price, dir: "bear", kind: kindS });
        for (var ob2 = i - 1; ob2 >= Math.max(0, i - 12); ob2--) {
          if (d.c[ob2] > d.o[ob2]) {
            var newOb2 = { i: ob2, conf: i, t: d.t[ob2], high: d.h[ob2], low: d.l[ob2], dir: "bear", broken: false, brokenAt: -1, breaker: false };
            out.obs.push(newOb2); activeObs.push(newOb2);
            break;
          }
        }
      }

      // 6. Breaker Block: OB cleanly broken by a close in opposite direction
      for (var oIdx = activeObs.length - 1; oIdx >= 0; oIdx--) {
        var curOb = activeObs[oIdx];
        if (i <= curOb.conf) continue;
        if (curOb.dir === "bull" && d.c[i] < curOb.low) {
          curOb.broken = true; curOb.brokenAt = i; curOb.breaker = true; curOb.breakerDir = "bear";
          activeObs.splice(oIdx, 1);
        } else if (curOb.dir === "bear" && d.c[i] > curOb.high) {
          curOb.broken = true; curOb.brokenAt = i; curOb.breaker = true; curOb.breakerDir = "bull";
          activeObs.splice(oIdx, 1);
        }
      }
    }

    // 7. BSL / SSL: highest un-swept swing high & lowest un-swept swing low in recent 160 bars
    var curP = d.c[n - 1];
    var recentCut = Math.max(0, n - 180);
    var bestBsl = null, bestSsl = null;
    for (var s = 0; s < out.swings.length; s++) {
      var sw = out.swings[s];
      if (sw.i < recentCut) continue;
      if (sw.kind === "H" && sw.price > curP && (!bestBsl || sw.price > bestBsl.price)) bestBsl = sw;
      if (sw.kind === "L" && sw.price < curP && (!bestSsl || sw.price < bestSsl.price)) bestSsl = sw;
    }
    out.bsl = bestBsl;
    out.ssl = bestSsl;

    // 8. Premium / Discount & OTE from latest major swing pair
    var recentH = out.swings.filter(function (x) { return x.kind === "H"; }).slice(-3);
    var recentL = out.swings.filter(function (x) { return x.kind === "L"; }).slice(-3);
    if (recentH.length && recentL.length) {
      var rH = recentH.reduce(function (a, b) { return b.price > a.price ? b : a; });
      var rL = recentL.reduce(function (a, b) { return b.price < a.price ? b : a; });
      if (rH.price > rL.price) {
        var dir = rH.i > rL.i ? "bull" : "bear";
        var span = rH.price - rL.price;
        var eq = (rH.price + rL.price) / 2;
        var oteLow = dir === "bull" ? (rH.price - span * 0.786) : (rL.price + span * 0.618);
        var oteHigh = dir === "bull" ? (rH.price - span * 0.618) : (rL.price + span * 0.786);
        out.range = { high: rH.price, low: rL.price, eq: eq, dir: dir, oteLow: oteLow, oteHigh: oteHigh, startI: Math.min(rH.i, rL.i) };
      }
    }

    // 9. Previous UTC Day High / Low (PDH / PDL)
    var lastDay = Math.floor(d.t[n - 1] / 86400);
    var pDay = lastDay - 1;
    var pdh = -Infinity, pdl = Infinity;
    for (var q = 0; q < n; q++) {
      var day = Math.floor(d.t[q] / 86400);
      if (day === pDay) {
        if (d.h[q] > pdh) pdh = d.h[q];
        if (d.l[q] < pdl) pdl = d.l[q];
      }
    }
    if (isFinite(pdh) && isFinite(pdl)) { out.pdh = pdh; out.pdl = pdl; }
    out.trend = trend;
    return out;
  }

  function ensureIctPaUi(chartEl) {
    var pop = document.getElementById("ict-pop");
    if (!pop || document.getElementById("stx-ict-pa-sec")) return;
    var sec = document.createElement("div");
    sec.id = "stx-ict-pa-sec";
    sec.className = "stx-ict-pa-sec";
    var rowsHtml = ICT_PA_CONCEPTS.map(function (c) {
      return "<label class='stx-ict-row' title='" + pnEsc(c.desc) + "'>" +
        "<input type='checkbox' data-ict-pa='" + c.id + "' " + (ictPaCfg[c.id] ? "checked" : "") + " />" +
        "<span class='stx-ict-txt'><b>" + pnEsc(c.label) + "</b><small>" + pnEsc(c.desc) + "</small></span>" +
        "</label>";
    }).join("");
    sec.innerHTML =
      "<div class='stx-ict-pa-head'><span>Price Action &amp; ICT Kavramları</span>" +
      "<span class='stx-ict-pa-acts'><button type='button' class='stx-zn-mini' data-ict-pa-all='0'>Temizle</button>" +
      "<button type='button' class='stx-zn-mini' data-ict-pa-all='def'>Önerilen</button></span></div>" +
      "<div class='stx-ict-pa-list'>" + rowsHtml + "</div>";
    var info = document.getElementById("ict-info");
    if (info && info.parentNode === pop) pop.insertBefore(sec, info);
    else pop.appendChild(sec);

    sec.addEventListener("change", function (ev) {
      var cb = ev.target;
      if (!cb || !cb.hasAttribute("data-ict-pa")) return;
      var id = cb.getAttribute("data-ict-pa");
      ictPaCfg[id] = !!cb.checked;
      ictPaSave();
      // If user explicitly ticks a concept while ICT FVG master button is off, turn it on so she sees it immediately
      if (cb.checked && !ictToggleActive()) {
        var btn = document.getElementById("ict-toggle");
        if (btn) { btn.click(); pop.classList.remove("hidden"); }
      }
    });
    sec.querySelectorAll("[data-ict-pa-all]").forEach(function (b) {
      b.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var mode = b.getAttribute("data-ict-pa-all");
        ICT_PA_CONCEPTS.forEach(function (c) { ictPaCfg[c.id] = mode === "def" ? c.def : false; });
        ictPaSave();
        sec.querySelectorAll("[data-ict-pa]").forEach(function (el) { el.checked = !!ictPaCfg[el.getAttribute("data-ict-pa")]; });
      });
    });

    if (!ictPaCanvas) {
      ictPaCanvas = document.createElement("canvas");
      ictPaCanvas.id = "stx-ict-pa-canvas";
      ictPaCanvas.className = "stx-canvas";
      chartEl.appendChild(ictPaCanvas);
    }
  }

  function drawIctPa() {
    if (!ictPaCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var anyOn = false;
    for (var k in ictPaCfg) if (ictPaCfg[k]) { anyOn = true; break; }
    if (!ictToggleActive() || !anyOn) {
      if (ictPaCanvas.width) { ictPaCanvas.getContext("2d").clearRect(0, 0, ictPaCanvas.width, ictPaCanvas.height); ictPaCanvas.width = 0; }
      return;
    }
    var o = of(), c = getCandles();
    if (!o || !o.chart || !o.candleSeries || !c) return;
    var n = pnVisibleN(c);
    if (n < 20) return;
    var key = getSymbol() + "|" + getActiveTf() + "|" + n + "|" + c.t[n - 1] + "|" + c.c[n - 1];
    if (key !== ictPaKey || !ictPaCache) {
      ictPaKey = key;
      ictPaCache = ictPaAnalyze(pnSliceCandles(c, n), 3);
    }
    var sc = syncCanvas(ictPaCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = o.chart.timeScale(), series = o.candleSeries;
    var rightEdge = w - 64;
    var A = ictPaCache;

    function hLine(price, xStart, xEnd, col, dash, label, labelRight) {
      var y = series.priceToCoordinate(price);
      if (y == null || y < 6 || y > h - 18) return;
      ctx.save();
      ctx.beginPath();
      if (dash) ctx.setLineDash(dash);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.15;
      ctx.moveTo(Math.max(0, xStart), Math.round(y) + 0.5);
      ctx.lineTo(Math.min(rightEdge, xEnd), Math.round(y) + 0.5);
      ctx.stroke();
      if (label) {
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        var tw = ctx.measureText(label).width;
        var lx = labelRight ? (Math.min(rightEdge, xEnd) - tw - 8) : (Math.max(4, xStart + 4));
        ctx.fillStyle = "rgba(13,18,28,0.82)";
        ctx.fillRect(lx - 3, y - 7, tw + 6, 14);
        ctx.fillStyle = col;
        ctx.fillText(label, lx, y);
      }
      ctx.restore();
    }

    // 1. Premium / Discount & OTE (drawn first, behind everything)
    if ((ictPaCfg.pd || ictPaCfg.ote) && A.range) {
      var rg = A.range;
      var x0 = ts.timeToCoordinate(c.t[rg.startI]);
      if (x0 == null) x0 = Math.max(0, rightEdge - 260);
      x0 = Math.max(0, Math.min(rightEdge - 80, x0));
      if (ictPaCfg.pd) {
        var yH = series.priceToCoordinate(rg.high), yE = series.priceToCoordinate(rg.eq), yL = series.priceToCoordinate(rg.low);
        if (yH != null && yE != null && yL != null) {
          ctx.fillStyle = "rgba(244, 63, 94, 0.05)";
          ctx.fillRect(x0, Math.min(yH, yE), rightEdge - x0, Math.abs(yE - yH));
          ctx.fillStyle = "rgba(34, 197, 94, 0.05)";
          ctx.fillRect(x0, Math.min(yE, yL), rightEdge - x0, Math.abs(yL - yE));
          hLine(rg.eq, x0, rightEdge, "#94a3b8", [4, 4], "EQ %50 " + fmtPrice(rg.eq), true);
        }
      }
      if (ictPaCfg.ote) {
        var yO1 = series.priceToCoordinate(rg.oteHigh), yO2 = series.priceToCoordinate(rg.oteLow);
        if (yO1 != null && yO2 != null) {
          var ot = Math.min(yO1, yO2), obH = Math.abs(yO2 - yO1);
          ctx.fillStyle = "rgba(250, 204, 21, 0.10)";
          ctx.fillRect(x0, ot, rightEdge - x0, obH);
          ctx.strokeStyle = "rgba(250, 204, 21, 0.55)";
          ctx.lineWidth = 1;
          ctx.strokeRect(x0 + 0.5, ot + 0.5, rightEdge - x0 - 1, obH);
          ctx.font = "700 9.5px Inter, system-ui, sans-serif";
          ctx.fillStyle = "#facc15";
          ctx.textBaseline = "middle";
          ctx.fillText("OTE 61.8–78.6", x0 + 6, ot + obH / 2);
        }
      }
    }

    // 2. Order Blocks (max 4 active)
    if (ictPaCfg.ob) {
      var actObs = A.obs.filter(function (z) { return !z.broken; }).slice(-4);
      actObs.forEach(function (z) {
        var x = ts.timeToCoordinate(z.t);
        if (x == null) x = 0;
        if (x > rightEdge) return;
        var y1 = series.priceToCoordinate(z.high), y2 = series.priceToCoordinate(z.low);
        if (y1 == null || y2 == null) return;
        var top = Math.min(y1, y2), bh = Math.max(4, Math.abs(y2 - y1));
        var col = z.dir === "bull" ? "#22c55e" : "#f43f5e";
        ctx.fillStyle = hexToRgba(col, 0.16);
        ctx.fillRect(Math.max(0, x), top, rightEdge - Math.max(0, x), bh);
        ctx.strokeStyle = hexToRgba(col, 0.72);
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.max(0, x) + 0.5, top + 0.5, rightEdge - Math.max(0, x) - 1, bh);
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        ctx.fillStyle = col;
        ctx.textBaseline = "middle";
        ctx.fillText(z.dir === "bull" ? "OB+" : "OB−", Math.max(4, x + 5), top + bh / 2);
      });
    }

    // 3. Breaker Blocks (max 3)
    if (ictPaCfg.bb) {
      var bbs = A.obs.filter(function (z) { return z.breaker; }).slice(-3);
      bbs.forEach(function (z) {
        var x = ts.timeToCoordinate(z.t);
        if (x == null) x = 0;
        if (x > rightEdge) return;
        var y1 = series.priceToCoordinate(z.high), y2 = series.priceToCoordinate(z.low);
        if (y1 == null || y2 == null) return;
        var top = Math.min(y1, y2), bh = Math.max(4, Math.abs(y2 - y1));
        var col = z.breakerDir === "bull" ? "#38bdf8" : "#fb923c";
        ctx.save();
        ctx.fillStyle = hexToRgba(col, 0.13);
        ctx.fillRect(Math.max(0, x), top, rightEdge - Math.max(0, x), bh);
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = hexToRgba(col, 0.8);
        ctx.strokeRect(Math.max(0, x) + 0.5, top + 0.5, rightEdge - Math.max(0, x) - 1, bh);
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        ctx.fillStyle = col;
        ctx.textBaseline = "middle";
        ctx.fillText(z.breakerDir === "bull" ? "BB+" : "BB−", Math.max(4, x + 5), top + bh / 2);
        ctx.restore();
      });
    }

    // 4. Mitigation Blocks (max 2)
    if (ictPaCfg.mb) {
      A.mbs.slice(-2).forEach(function (z) {
        var x = ts.timeToCoordinate(z.t);
        if (x == null || x > rightEdge) return;
        var y1 = series.priceToCoordinate(z.high), y2 = series.priceToCoordinate(z.low);
        if (y1 == null || y2 == null) return;
        var top = Math.min(y1, y2), bh = Math.max(4, Math.abs(y2 - y1));
        var col = "#a855f7";
        ctx.fillStyle = hexToRgba(col, 0.12);
        ctx.fillRect(Math.max(0, x), top, rightEdge - Math.max(0, x), bh);
        ctx.strokeStyle = hexToRgba(col, 0.6);
        ctx.strokeRect(Math.max(0, x) + 0.5, top + 0.5, rightEdge - Math.max(0, x) - 1, bh);
        ctx.font = "700 9px Inter, system-ui, sans-serif";
        ctx.fillStyle = col;
        ctx.textBaseline = "middle";
        ctx.fillText("MB", Math.max(4, x + 4), top + bh / 2);
      });
    }

    // 5. BOS & CHoCH (max 5 recent)
    if (ictPaCfg.bos || ictPaCfg.choch) {
      A.bos.slice(-6).forEach(function (b) {
        if (b.kind === "BOS" && !ictPaCfg.bos) return;
        if (b.kind === "CHoCH" && !ictPaCfg.choch) return;
        var x1 = ts.timeToCoordinate(b.t1), x2 = ts.timeToCoordinate(b.t2);
        if (x1 == null && x2 == null) return;
        if (x1 == null) x1 = 0;
        if (x2 == null) x2 = rightEdge;
        if (x2 < 0 || x1 > rightEdge) return;
        var col = b.kind === "CHoCH" ? "#facc15" : (b.dir === "bull" ? "#34d399" : "#f472b6");
        hLine(b.price, x1, x2, col, b.kind === "CHoCH" ? [3, 2] : [6, 3], b.kind + (b.dir === "bull" ? " ↑" : " ↓"), false);
      });
    }

    // 6. BSL / SSL
    if (ictPaCfg.bslssl) {
      if (A.bsl) {
        var xb = ts.timeToCoordinate(A.bsl.t);
        hLine(A.bsl.price, xb == null ? 0 : xb, rightEdge, "#38bdf8", [2, 3], "BSL " + fmtPrice(A.bsl.price), true);
      }
      if (A.ssl) {
        var xs = ts.timeToCoordinate(A.ssl.t);
        hLine(A.ssl.price, xs == null ? 0 : xs, rightEdge, "#fb923c", [2, 3], "SSL " + fmtPrice(A.ssl.price), true);
      }
    }

    // 7. EQH / EQL (max 4)
    if (ictPaCfg.eqhl) {
      A.eqs.slice(-4).forEach(function (eq) {
        var x1 = ts.timeToCoordinate(eq.t1), x2 = ts.timeToCoordinate(eq.t2);
        if (x2 == null || x2 < 0) return;
        hLine(eq.price, x1 == null ? 0 : x1, Math.min(rightEdge, x2 + 40), eq.kind === "EQH" ? "#f472b6" : "#34d399", [2, 2], eq.kind, true);
      });
    }

    // 8. PDH / PDL
    if (ictPaCfg.pdhl && A.pdh && A.pdl) {
      hLine(A.pdh, 0, rightEdge, "#60a5fa", [8, 4], "PDH " + fmtPrice(A.pdh), true);
      hLine(A.pdl, 0, rightEdge, "#60a5fa", [8, 4], "PDL " + fmtPrice(A.pdl), true);
    }

    // 9. Swing High / Swing Low & HH/HL/LH/LL (max 14 recent)
    if (ictPaCfg.swing || ictPaCfg.hhll) {
      ctx.font = "700 9.5px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      A.swings.slice(-14).forEach(function (sw) {
        var x = ts.timeToCoordinate(sw.t), y = series.priceToCoordinate(sw.price);
        if (x == null || y == null || x < 4 || x > rightEdge - 4 || y < 12 || y > h - 22) return;
        var lbl = ictPaCfg.hhll ? sw.tag : (sw.kind === "H" ? "SH" : "SL");
        var col = sw.kind === "H" ? "#f472b6" : "#34d399";
        var py = sw.kind === "H" ? y - 10 : y + 10;
        var tw = ctx.measureText(lbl).width;
        ctx.fillStyle = "rgba(13,18,28,0.78)";
        ctx.fillRect(x - tw / 2 - 3, py - 6, tw + 6, 12);
        ctx.fillStyle = col;
        ctx.fillText(lbl, x - tw / 2, py);
      });
    }

    // 10. Sweeps (max 6)
    if (ictPaCfg.sweep) {
      ctx.font = "700 9.5px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      A.sweeps.slice(-6).forEach(function (sp) {
        var x = ts.timeToCoordinate(sp.t), y = series.priceToCoordinate(sp.price);
        if (x == null || y == null || x < 4 || x > rightEdge - 4) return;
        var py = sp.dir === "bear" ? y - 12 : y + 12;
        ctx.fillStyle = "#facc15";
        ctx.fillText(sp.dir === "bear" ? "⚡Sweep" : "⚡Sweep", x - 18, py);
      });
    }

    // 11. Displacement markers (max 8)
    if (ictPaCfg.disp) {
      A.disps.slice(-8).forEach(function (dp) {
        var x = ts.timeToCoordinate(dp.t), y = series.priceToCoordinate(dp.price);
        if (x == null || y == null || x < 4 || x > rightEdge - 4) return;
        ctx.fillStyle = dp.dir === "bull" ? "#22d3ee" : "#fb7185";
        ctx.beginPath();
        ctx.arc(x, dp.dir === "bull" ? y + 5 : y - 5, 3, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }


  // ================================================================== 14. ASİSTAN+ STRATEGY LIBRARY, BUILDER & BACKTESTER
  var STRAT_LS = "strix_strategies_v1";
  var STRAT_RES_LS = "strix_strat_results_v1";
  var STRAT_BLOCKS = [
    { id: "trend_ema", label: "Trend (EMA20/50)" },
    { id: "bos",       label: "BOS (Yapı Kırılımı)" },
    { id: "choch",     label: "CHoCH / MSS (Dönüş)" },
    { id: "sweep",     label: "Likidite Süpürme (Sweep)" },
    { id: "ob",        label: "Order Block (OB)" },
    { id: "fvg",       label: "FVG (Boşluk)" },
    { id: "ote",       label: "Discount / Premium (OTE)" },
    { id: "kz",        label: "Kill Zone (Londra / NY)" },
    { id: "rsi",       label: "RSI Momentum Onayı" },
    { id: "vol",       label: "Hacim Sıçraması (>1.3×)" }
  ];
  var DEFAULT_STRATEGIES = [
    {
      id: "ict_sweep_ob",
      name: "ICT Sweep + OB/FVG Dönüşü",
      desc: "Onaylı likidite süpürmesi sonrası aktif Order Block veya FVG tepkisi",
      kind: "rule",
      dir: "both",
      blocks: ["sweep", "ob"],
      slAtr: 1.2,
      tpR: 2.0,
      builtin: true
    },
    {
      id: "bos_ote_pullback",
      name: "BOS + Trend Geri Çekilme",
      desc: "EMA20/50 trend yönünde BOS sonrası Discount/Premium (OTE) alanından devam",
      kind: "rule",
      dir: "both",
      blocks: ["trend_ema", "bos", "ote"],
      slAtr: 1.3,
      tpR: 2.0,
      builtin: true
    },
    {
      id: "kz_trend_cont",
      name: "Kill Zone + Trend + Hacim",
      desc: "Londra veya NY Kill Zone saatlerinde EMA trend uyumu ve hacim onayı",
      kind: "rule",
      dir: "both",
      blocks: ["kz", "trend_ema", "rsi"],
      slAtr: 1.2,
      tpR: 2.2,
      builtin: true
    },
    {
      id: "choch_reversal",
      name: "CHoCH / MSS Yapı Dönüşü",
      desc: "Onaylı karakter değişimi (CHoCH) + RSI momentum ve hacim teyidi",
      kind: "rule",
      dir: "both",
      blocks: ["choch", "rsi", "vol"],
      slAtr: 1.3,
      tpR: 2.0,
      builtin: true
    },
    {
      id: "ob_forward_watch",
      name: "Order Book Duvar / Dengesizlik",
      desc: "Canlı ileri gözlem — geçmiş OB verisi ücretsiz olmadığı için backtest yapılamaz",
      kind: "ob_forward",
      dir: "both",
      blocks: [],
      slAtr: 1.0,
      tpR: 1.5,
      builtin: true
    }
  ];

  var apTab = "summary"; // "summary" | "strats"
  var stratBtTf = "15m";
  var stratRunningId = null;
  var stratShowBuilder = false;

  function loadStrategies() {
    try {
      var raw = JSON.parse(localStorage.getItem(STRAT_LS) || "null");
      if (Array.isArray(raw) && raw.length) return raw;
    } catch (e) {}
    return JSON.parse(JSON.stringify(DEFAULT_STRATEGIES));
  }
  function saveStrategies(list) { try { localStorage.setItem(STRAT_LS, JSON.stringify(list)); } catch (e) {} }
  function loadStratResults() {
    try {
      var raw = JSON.parse(localStorage.getItem(STRAT_RES_LS) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (e) { return {}; }
  }
  function saveStratResults(map) { try { localStorage.setItem(STRAT_RES_LS, JSON.stringify(map)); } catch (e) {} }

  var stratList = loadStrategies();
  var stratResults = loadStratResults();

  // Precompute causal per-bar feature table for zero-lookahead evaluation & backtesting
  function stratBuildFeatures(d) {
    var n = d.c.length;
    var e20 = pnEma(d.c, 20), e50 = pnEma(d.c, 50);
    var atr = pnAtr(d.h, d.l, d.c, 14);
    var rsi = pnRsi(d.c, 14);
    var A = ictPaAnalyze(d, 3);

    // Index causal events by bar i (only available at/after confirmation bar!)
    var bosAt = new Array(n), sweepAt = new Array(n), obAddedAt = new Array(n), fvgAddedAt = new Array(n);
    A.bos.forEach(function (b) { if (b.i < n) bosAt[b.i] = b; });
    A.sweeps.forEach(function (s) { if (s.i < n) sweepAt[s.i] = s; });
    A.obs.forEach(function (o) { if (o.conf < n) { if (!obAddedAt[o.conf]) obAddedAt[o.conf] = []; obAddedAt[o.conf].push(o); } });
    A.fvgs.forEach(function (f) { if (f.i < n) { if (!fvgAddedAt[f.i]) fvgAddedAt[f.i] = []; fvgAddedAt[f.i].push(f); } });

    var bullTrend = new Uint8Array(n), bearTrend = new Uint8Array(n);
    var recentBosBull = new Uint8Array(n), recentBosBear = new Uint8Array(n);
    var recentChochBull = new Uint8Array(n), recentChochBear = new Uint8Array(n);
    var recentSweepBull = new Uint8Array(n), recentSweepBear = new Uint8Array(n);
    var nearObBull = new Uint8Array(n), nearObBear = new Uint8Array(n);
    var nearFvgBull = new Uint8Array(n), nearFvgBear = new Uint8Array(n);
    var inDiscount = new Uint8Array(n), inPremium = new Uint8Array(n);
    var inKz = new Uint8Array(n);
    var rsiBull = new Uint8Array(n), rsiBear = new Uint8Array(n);
    var volSpike = new Uint8Array(n);

    var liveObs = [], liveFvgs = [];
    var lastBosBullI = -999, lastBosBearI = -999;
    var lastChochBullI = -999, lastChochBearI = -999;
    var lastSwBullI = -999, lastSwBearI = -999;
    var volSum = 0;

    for (var i = 0; i < n; i++) {
      var a = atr[i] || (d.c[i] * 0.004);
      var cl = d.c[i];
      if (i >= 50) {
        if (e20[i] > e50[i] && cl > e50[i]) bullTrend[i] = 1;
        if (e20[i] < e50[i] && cl < e50[i]) bearTrend[i] = 1;
      }
      var bEv = bosAt[i];
      if (bEv) {
        if (bEv.kind === "BOS") { if (bEv.dir === "bull") lastBosBullI = i; else lastBosBearI = i; }
        else { if (bEv.dir === "bull") lastChochBullI = i; else lastChochBearI = i; }
      }
      if (i - lastBosBullI <= 12) recentBosBull[i] = 1;
      if (i - lastBosBearI <= 12) recentBosBear[i] = 1;
      if (i - lastChochBullI <= 6) recentChochBull[i] = 1;
      if (i - lastChochBearI <= 6) recentChochBear[i] = 1;

      var sEv = sweepAt[i];
      if (sEv) { if (sEv.dir === "bull") lastSwBullI = i; else lastSwBearI = i; }
      if (i - lastSwBullI <= 5) recentSweepBull[i] = 1;
      if (i - lastSwBearI <= 5) recentSweepBear[i] = 1;

      if (obAddedAt[i]) liveObs = liveObs.concat(obAddedAt[i]);
      if (fvgAddedAt[i]) liveFvgs = liveFvgs.concat(fvgAddedAt[i]);
      // Maintain only un-broken active OBs/FVGs up to bar i
      for (var o = liveObs.length - 1; o >= 0; o--) {
        var oz = liveObs[o];
        if ((oz.dir === "bull" && cl < oz.low) || (oz.dir === "bear" && cl > oz.high) || i - oz.i > 120) {
          liveObs.splice(o, 1);
        } else {
          if (oz.dir === "bull" && d.l[i] <= oz.high + a * 0.25 && cl >= oz.low) nearObBull[i] = 1;
          if (oz.dir === "bear" && d.h[i] >= oz.low - a * 0.25 && cl <= oz.high) nearObBear[i] = 1;
        }
      }
      for (var f = liveFvgs.length - 1; f >= 0; f--) {
        var fz = liveFvgs[f];
        if ((fz.dir === "bull" && cl < fz.low) || (fz.dir === "bear" && cl > fz.high) || i - fz.i > 80) {
          liveFvgs.splice(f, 1);
        } else {
          if (fz.dir === "bull" && d.l[i] <= fz.high + a * 0.15 && cl >= fz.low) nearFvgBull[i] = 1;
          if (fz.dir === "bear" && d.h[i] >= fz.low - a * 0.15 && cl <= fz.high) nearFvgBear[i] = 1;
        }
      }

      // Causal 40-bar range Discount / Premium
      if (i >= 40) {
        var rH = -Infinity, rL = Infinity;
        for (var q = i - 40; q <= i; q++) { if (d.h[q] > rH) rH = d.h[q]; if (d.l[q] < rL) rL = d.l[q]; }
        if (rH > rL) {
          var pos = (cl - rL) / (rH - rL);
          if (pos <= 0.45) inDiscount[i] = 1;
          if (pos >= 0.55) inPremium[i] = 1;
        }
      }

      // London (07:00-10:00 UTC) or NY (12:00-15:00 UTC) Kill Zone
      var utcMin = Math.floor((d.t[i] % 86400) / 60);
      if ((utcMin >= 420 && utcMin < 600) || (utcMin >= 720 && utcMin < 900)) inKz[i] = 1;

      if (isFinite(rsi[i])) {
        if (rsi[i] >= 42 && rsi[i] <= 66 && (i > 0 && rsi[i] >= rsi[i - 1])) rsiBull[i] = 1;
        if (rsi[i] >= 34 && rsi[i] <= 58 && (i > 0 && rsi[i] <= rsi[i - 1])) rsiBear[i] = 1;
      }

      volSum += d.v[i];
      if (i >= 20) {
        volSum -= d.v[i - 20];
        var avgV = volSum / 20;
        if (avgV > 0 && d.v[i] >= avgV * 1.3) volSpike[i] = 1;
      }
    }

    return {
      atr: atr, bullTrend: bullTrend, bearTrend: bearTrend,
      recentBosBull: recentBosBull, recentBosBear: recentBosBear,
      recentChochBull: recentChochBull, recentChochBear: recentChochBear,
      recentSweepBull: recentSweepBull, recentSweepBear: recentSweepBear,
      nearObBull: nearObBull, nearObBear: nearObBear,
      nearFvgBull: nearFvgBull, nearFvgBear: nearFvgBear,
      inDiscount: inDiscount, inPremium: inPremium,
      inKz: inKz, rsiBull: rsiBull, rsiBear: rsiBear, volSpike: volSpike
    };
  }

  function stratSignalAt(strat, feat, i) {
    if (!strat || strat.kind !== "rule" || !Array.isArray(strat.blocks) || !strat.blocks.length) return 0;
    function checkDir(side) {
      var isBull = side === 1;
      for (var b = 0; b < strat.blocks.length; b++) {
        var blk = strat.blocks[b];
        if (blk === "trend_ema" && !(isBull ? feat.bullTrend[i] : feat.bearTrend[i])) return false;
        if (blk === "bos" && !(isBull ? feat.recentBosBull[i] : feat.recentBosBear[i])) return false;
        if (blk === "choch" && !(isBull ? feat.recentChochBull[i] : feat.recentChochBear[i])) return false;
        if (blk === "sweep" && !(isBull ? feat.recentSweepBull[i] : feat.recentSweepBear[i])) return false;
        if (blk === "ob" && !(isBull ? (feat.nearObBull[i] || feat.nearFvgBull[i]) : (feat.nearObBear[i] || feat.nearFvgBear[i]))) return false;
        if (blk === "fvg" && !(isBull ? feat.nearFvgBull[i] : feat.nearFvgBear[i])) return false;
        if (blk === "ote" && !(isBull ? feat.inDiscount[i] : feat.inPremium[i])) return false;
        if (blk === "kz" && !feat.inKz[i]) return false;
        if (blk === "rsi" && !(isBull ? feat.rsiBull[i] : feat.rsiBear[i])) return false;
        if (blk === "vol" && !feat.volSpike[i]) return false;
      }
      return true;
    }
    var allowL = strat.dir !== "short", allowS = strat.dir !== "long";
    if (allowL && checkDir(1)) return 1;
    if (allowS && checkDir(-1)) return -1;
    return 0;
  }

  function stratSummarizeTrades(trades) {
    var n = trades.length;
    if (!n) return { trades: 0, winRate: 0, expR: 0, pf: 0, maxDdR: 0, netR: 0 };
    var wins = 0, grossWin = 0, grossLoss = 0, eq = 0, peak = 0, maxDd = 0;
    for (var i = 0; i < n; i++) {
      var r = trades[i].r;
      if (r > 0) { wins++; grossWin += r; } else { grossLoss += Math.abs(r); }
      eq += r;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDd) maxDd = peak - eq;
    }
    var pf = grossLoss > 0 ? (grossWin / grossLoss) : (grossWin > 0 ? 99 : 0);
    return {
      trades: n,
      winRate: Number((wins / n * 100).toFixed(1)),
      expR: Number((eq / n).toFixed(2)),
      pf: Number(Math.min(99, pf).toFixed(2)),
      maxDdR: Number(maxDd.toFixed(2)),
      netR: Number(eq.toFixed(2))
    };
  }

  // Real historical backtest on Binance Futures klines (1000 candles, 70% IS / 30% OOS, 0.08% round-trip fee, no lookahead)
  var stratKlineCache = {};
  async function runStrategyBacktest(strat, sym, tf) {
    var ck = sym + "|" + tf;
    var cached = stratKlineCache[ck];
    var d = null;
    if (cached && Date.now() - cached.ts < 180000) {
      d = cached.d;
    } else {
      try {
        var r = await fetch("https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) + "&interval=" + encodeURIComponent(tf) + "&limit=1000");
        if (r.ok) {
          var rows = await r.json();
          d = { t: [], o: [], h: [], l: [], c: [], v: [] };
          rows.forEach(function (k) {
            d.t.push(k[0] / 1000); d.o.push(+k[1]); d.h.push(+k[2]); d.l.push(+k[3]); d.c.push(+k[4]); d.v.push(+k[5]);
          });
          stratKlineCache[ck] = { ts: Date.now(), d: d };
        }
      } catch (e) {}
    }
    var usedTf = tf;
    if (!d) {
      var cc = getCandles();
      if (cc && getSymbol() === sym && pnVisibleN(cc) >= 120) {
        d = pnSliceCandles(cc, pnVisibleN(cc));
        usedTf = getActiveTf() + " (grafik)";
      } else {
        throw new Error("Geçmiş mum verisi alınamadı");
      }
    }
    var n = d.c.length;
    if (n < 120) throw new Error("Yetersiz mum (" + n + ")");
    var feat = stratBuildFeatures(d);
    var slMult = Math.max(0.4, Math.min(4.0, Number(strat.slAtr) || 1.2));
    var tpR = Math.max(0.8, Math.min(6.0, Number(strat.tpR) || 2.0));
    var feeRoundTrip = 0.0008; // 0.04% entry + 0.04% exit Binance Futures taker
    var splitIdx = Math.floor(n * 0.70);
    var allTrades = [], isTrades = [], oosTrades = [];

    var i = 55;
    while (i < n - 3) {
      var sig = stratSignalAt(strat, feat, i);
      if (!sig) { i++; continue; }
      var a = feat.atr[i];
      if (!isFinite(a) || a <= 0) { i++; continue; }
      // Enter at next bar's open (strict zero-lookahead)
      var entryIdx = i + 1;
      var entry = d.o[entryIdx];
      var risk = a * slMult;
      if (!(risk > 0) || !(entry > 0)) { i++; continue; }
      var sl = sig === 1 ? (entry - risk) : (entry + risk);
      var tp = sig === 1 ? (entry + risk * tpR) : (entry - risk * tpR);
      var feeR = (feeRoundTrip * entry) / risk;

      var exitR = null, exitIdx = Math.min(n - 1, entryIdx + 48);
      for (var j = entryIdx; j <= Math.min(n - 1, entryIdx + 48); j++) {
        var hitSl = sig === 1 ? (d.l[j] <= sl) : (d.h[j] >= sl);
        var hitTp = sig === 1 ? (d.h[j] >= tp) : (d.l[j] <= tp);
        // Conservative tie-breaker: if both hit in same candle, assume SL first
        if (hitSl) { exitR = -1.0 - feeR; exitIdx = j; break; }
        if (hitTp) { exitR = tpR - feeR; exitIdx = j; break; }
      }
      if (exitR === null) {
        var closeP = d.c[exitIdx];
        exitR = ((closeP - entry) * sig) / risk - feeR;
      }
      var trObj = { entryIdx: entryIdx, exitIdx: exitIdx, dir: sig, r: exitR };
      allTrades.push(trObj);
      if (entryIdx < splitIdx) isTrades.push(trObj); else oosTrades.push(trObj);
      i = exitIdx + 1; // no overlapping positions
    }

    var res = {
      id: strat.id,
      sym: sym,
      tf: usedTf,
      candles: n,
      testedAt: nowTsiClock().slice(0, 5),
      full: stratSummarizeTrades(allTrades),
      is: stratSummarizeTrades(isTrades),
      oos: stratSummarizeTrades(oosTrades),
      lowSample: allTrades.length < 20 || oosTrades.length < 8
    };
    stratResults[strat.id + "|" + sym + "|" + tf] = res;
    saveStratResults(stratResults);
    return res;
  }

  // Evaluate which strategies in the library are currently firing on the latest closed chart candle
  var activeStratCache = { key: "", list: [] };
  function getActiveStrategiesNow() {
    var c = getCandles();
    if (!c) return [];
    var n = pnVisibleN(c);
    if (n < 60) return [];
    var sym = getSymbol(), tf = getActiveTf();
    var key = sym + "|" + tf + "|" + n + "|" + c.t[n - 1] + "|" + stratList.length;
    if (key === activeStratCache.key) return activeStratCache.list;
    var sliceN = Math.min(n, 260);
    var d = pnSliceCandles(c, n);
    if (n > sliceN) {
      ["t", "o", "h", "l", "c", "v"].forEach(function (k) { d[k] = d[k].slice(n - sliceN); });
    }
    var feat = stratBuildFeatures(d);
    var lastClosed = d.c.length - 2; // closed candle, zero repaint
    var hits = [];
    stratList.forEach(function (st) {
      if (st.kind === "ob_forward") {
        if (Math.abs(obIntelState.score) >= 24) {
          hits.push({ strat: st, dir: obIntelState.score > 0 ? 1 : -1, bt: null, forward: true });
        }
        return;
      }
      var sig = stratSignalAt(st, feat, lastClosed);
      if (sig) {
        var bt = stratResults[st.id + "|" + sym + "|" + tf] || stratResults[st.id + "|" + sym + "|" + stratBtTf] || null;
        hits.push({ strat: st, dir: sig, bt: bt, forward: false });
      }
    });
    activeStratCache = { key: key, list: hits };
    return hits;
  }

  function renderStratTabHtml() {
    var sym = getSymbol();
    var tfOpts = ["5m", "15m", "1h", "4h"].map(function (t) {
      return "<option value='" + t + "'" + (stratBtTf === t ? " selected" : "") + ">" + t + "</option>";
    }).join("");
    var builderHtml = stratShowBuilder ? (
      "<div class='stx-st-builder'>" +
      "<input type='text' data-st-name placeholder='Strateji adı (örn. Sweep + OTE)' maxlength='50' />" +
      "<div class='stx-st-b2'>" +
      "<select data-st-dir><option value='both'>Long + Short</option><option value='long'>Sadece Long</option><option value='short'>Sadece Short</option></select>" +
      "<label>SL <input type='number' data-st-sl value='1.2' min='0.5' max='3.5' step='0.1' /> ATR</label>" +
      "<label>TP <input type='number' data-st-tp value='2.0' min='1.0' max='5.0' step='0.2' /> R</label>" +
      "</div>" +
      "<div class='stx-st-blks'>" + STRAT_BLOCKS.map(function (b) {
        return "<label><input type='checkbox' data-st-blk='" + b.id + "' /> " + pnEsc(b.label) + "</label>";
      }).join("") + "</div>" +
      "<div class='stx-st-bacts'><button type='button' class='stx-zn-primary' data-st-create>Kaydet</button>" +
      "<button type='button' class='stx-zn-mini' data-st-cancel>Vazgeç</button></div></div>"
    ) : "";

    var cardsHtml = stratList.map(function (st) {
      if (st.kind === "ob_forward") {
        var fwd = obFwdRecords.filter(function (r) { return r.sym === sym; });
        var done15 = fwd.filter(function (r) { return r.res15 !== null; });
        var wins15 = done15.filter(function (r) { return r.res15 > 0; }).length;
        var fwdInfo = fwd.length
          ? (fwd.length + " gözlem kaydı · 15dk sonuçlanan: " + done15.length + (done15.length ? (" (%" + Math.round(wins15 / done15.length * 100) + " yön doğru)") : ""))
          : "0 kayıt · uygulama açıkken güçlü OB sinyalleri otomatik kaydedilir.";
        return "<div class='stx-st-card'>" +
          "<div class='stx-st-ch'><b>" + pnEsc(st.name) + "</b><span class='stx-st-badge warn'>İleri Gözlem</span></div>" +
          "<div class='stx-st-desc'>" + pnEsc(st.desc) + "</div>" +
          "<div class='stx-st-fwd'>" + pnEsc(fwdInfo) + "</div></div>";
      }
      var res = stratResults[st.id + "|" + sym + "|" + stratBtTf];
      var running = stratRunningId === st.id;
      var resHtml = "";
      if (res) {
        var f = res.full, o = res.oos;
        resHtml = "<div class='stx-st-res'>" +
          "<div><span>Toplam (" + res.candles + " mum):</span> <b>" + f.trades + " işlem · %" + f.winRate + " · Ort " + (f.expR >= 0 ? "+" : "") + f.expR + "R · PF " + f.pf + " · DD " + f.maxDdR + "R</b></div>" +
          "<div><span>Test (OOS %30):</span> <b style='color:" + (o.expR > 0 ? "#34d399" : "#f472b6") + "'>" + o.trades + " işlem · %" + o.winRate + " · Ort " + (o.expR >= 0 ? "+" : "") + o.expR + "R · PF " + o.pf + "</b></div>" +
          (res.lowSample ? "<div class='stx-st-warn'>⚠ Az işlem — istatistiksel olarak güvenilmez.</div>" : "") +
          "</div>";
      }
      var blks = (st.blocks || []).map(function (b) { return "<span class='stx-st-chip'>" + pnEsc(b) + "</span>"; }).join("");
      return "<div class='stx-st-card'>" +
        "<div class='stx-st-ch'><b>" + pnEsc(st.name) + "</b>" +
        "<span class='stx-st-cacts'>" +
        "<button type='button' class='stx-zn-mini' data-st-run='" + pnEsc(st.id) + "'" + (running ? " disabled" : "") + ">" + (running ? "Test…" : "Test Et") + "</button>" +
        (!st.builtin ? "<button type='button' class='stx-zn-mini del' data-st-del='" + pnEsc(st.id) + "'>Sil</button>" : "") +
        "</span></div>" +
        "<div class='stx-st-desc'>" + pnEsc(st.desc || ("SL " + st.slAtr + " ATR · TP " + st.tpR + "R")) + "</div>" +
        "<div class='stx-st-chips'>" + blks + "</div>" + resHtml + "</div>";
    }).join("");

    return "<div class='stx-st-bar'>" +
      "<label>Test TF <select data-st-tf>" + tfOpts + "</select></label>" +
      "<button type='button' class='stx-zn-mini' data-st-runall>Hepsini Test Et</button>" +
      "<button type='button' class='stx-zn-primary' data-st-new>+ Yeni Strateji</button>" +
      "</div>" + builderHtml +
      "<div class='stx-st-list'>" + cardsHtml + "</div>" +
      "<div class='stx-ob-foot'>1000 gerçek Binance mumu · %0.08 komisyon dahil · lookahead yok · 70/30 IS/OOS · gerçek emir yok.</div>";
  }

  function bindStratEvents(body) {
    var tfSel = body.querySelector("[data-st-tf]");
    if (tfSel) tfSel.addEventListener("change", function () { stratBtTf = tfSel.value; renderApCard(); });
    var newBtn = body.querySelector("[data-st-new]");
    if (newBtn) newBtn.addEventListener("click", function () { stratShowBuilder = !stratShowBuilder; renderApCard(); });
    var cancelBtn = body.querySelector("[data-st-cancel]");
    if (cancelBtn) cancelBtn.addEventListener("click", function () { stratShowBuilder = false; renderApCard(); });
    var createBtn = body.querySelector("[data-st-create]");
    if (createBtn) createBtn.addEventListener("click", function () {
      var name = (body.querySelector("[data-st-name]").value || "").trim();
      var dir = body.querySelector("[data-st-dir]").value;
      var sl = parseFloat(body.querySelector("[data-st-sl]").value) || 1.2;
      var tp = parseFloat(body.querySelector("[data-st-tp]").value) || 2.0;
      var blks = [];
      body.querySelectorAll("[data-st-blk]:checked").forEach(function (c) { blks.push(c.getAttribute("data-st-blk")); });
      if (!name || !blks.length) return;
      stratList.push({
        id: "u_" + Date.now().toString(36),
        name: name,
        desc: "SL " + sl + " ATR · TP " + tp + "R · " + dir,
        kind: "rule",
        dir: dir,
        blocks: blks,
        slAtr: sl,
        tpR: tp,
        builtin: false
      });
      saveStrategies(stratList);
      stratShowBuilder = false;
      renderApCard();
    });
    body.querySelectorAll("[data-st-del]").forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-st-del");
        stratList = stratList.filter(function (x) { return x.id !== id; });
        saveStrategies(stratList);
        renderApCard();
      });
    });
    body.querySelectorAll("[data-st-run]").forEach(function (b) {
      b.addEventListener("click", async function () {
        var id = b.getAttribute("data-st-run");
        var st = stratList.filter(function (x) { return x.id === id; })[0];
        if (!st || stratRunningId) return;
        stratRunningId = id; renderApCard();
        try { await runStrategyBacktest(st, getSymbol(), stratBtTf); } catch (e) {}
        stratRunningId = null; renderApCard();
      });
    });
    var runAll = body.querySelector("[data-st-runall]");
    if (runAll) runAll.addEventListener("click", async function () {
      if (stratRunningId) return;
      var sym = getSymbol();
      for (var i = 0; i < stratList.length; i++) {
        if (stratList[i].kind !== "rule") continue;
        stratRunningId = stratList[i].id; renderApCard();
        try { await runStrategyBacktest(stratList[i], sym, stratBtTf); } catch (e) {}
      }
      stratRunningId = null; renderApCard();
    });
  }

  var pnLastSym = "";

  // ================================================================== 15. VOLUME PROFILE ZONES, BUSINESS/OVERLAP ZONES & EMPIRICAL PROBABILITIES (reworked Bölgeler panel)
  var VP_LS = "strix_vp_zones_v1";
  var VP_LAYERS = [
    { id: "poc",      label: "POC",                         col: "#facc15", desc: "En yüksek hacimli fiyat seviyesi" },
    { id: "vah",      label: "VAH",                         col: "#f472b6", desc: "Value Area üst sınırı (%70 hacim)" },
    { id: "val",      label: "VAL",                         col: "#34d399", desc: "Value Area alt sınırı (%70 hacim)" },
    { id: "va",       label: "Value Area (VA)",             col: "#60a5fa", desc: "%70 hacmin oluştuğu ana değer bandı" },
    { id: "hvn",      label: "HVN",                         col: "#38bdf8", desc: "Yüksek hacimli düğümler (fiyatı tutan)" },
    { id: "lvn",      label: "LVN",                         col: "#a855f7", desc: "Düşük hacimli boşluklar (hızlı geçiş)" },
    { id: "bz_ziya",  label: "Business Zone (Ziya)",        col: "#14b8a6", desc: "VAL–en yakın LVN ve VAH–en yakın LVN arası; temas edilmemiş bölgeler daha güçlü" },
    { id: "bz_nihat", label: "Business Zone (Nihat)",       col: "#f59e0b", desc: "Yüksek hacimli bölgenin başladığı ve bittiği üst/alt kenar bantları" },
    { id: "overlap",  label: "Overlap Zone (Çok Günlü)",    col: "#ec4899", desc: "Son 5 günün Business Zone, VAH, VAL ve POC bölgelerinin üst üste geldiği alanlar" },
    { id: "pd",       label: "Premium / Discount",          col: "#fb923c", desc: "Dönem aralığının %50 üstü pahalı, altı ucuz" },
    { id: "prev",     label: "Önceki Gün (PDH/PDL/dPOC)",   col: "#94a3b8", desc: "Önceki UTC günün tepe, dip ve POC seviyesi" }
  ];
  var vpDef = { period: "prev_day" };
  VP_LAYERS.forEach(function (l) { vpDef[l.id] = false; }); // ALL OFF by default until user ticks!
  var vpCfg = pnLoad(VP_LS, vpDef);
  var vpCanvas = null;
  var vpHistCache = {}; // sym -> { ts, bars, days }
  var vpProfCache = {}; // sym|period -> { ts, prof, prevDay, overlaps, source, hist }
  var vpProbCache = {}; // sym|period|stateKey|relBucket -> res
  var vpBusy = {};
  var vpRenderSig = "";

  function vpSave() { pnSave(VP_LS, vpCfg); }

  function vpBuildFromCandles(bars, binCount) {
    if (!bars || !bars.length) return null;
    var lo = Infinity, hi = -Infinity, totVol = 0;
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].l < lo) lo = bars[i].l;
      if (bars[i].h > hi) hi = bars[i].h;
      totVol += bars[i].v;
    }
    if (!(hi > lo) || !(totVol > 0)) return null;
    var nb = binCount || 48;
    var step = (hi - lo) / nb;
    var bins = new Float64Array(nb);
    for (var i2 = 0; i2 < bars.length; i2++) {
      var b = bars[i2];
      var i0 = Math.max(0, Math.min(nb - 1, Math.floor((b.l - lo) / step)));
      var i1 = Math.max(0, Math.min(nb - 1, Math.floor((b.h - lo) / step)));
      var span = i1 - i0 + 1;
      var per = b.v / span;
      for (var k = i0; k <= i1; k++) bins[k] += per;
    }
    return vpExtractLevels(bins, lo, step, hi, totVol);
  }

  // Extract POC, VAH, VAL, HVN, LVN, EQ, Business Zones (Ziya & Nihat) from volume bins
  function vpExtractLevels(bins, lo, step, hi, totVol) {
    var nb = bins.length;
    var pocIdx = 0, maxV = -1;
    for (var i = 0; i < nb; i++) {
      if (bins[i] > maxV) { maxV = bins[i]; pocIdx = i; }
    }
    var poc = lo + (pocIdx + 0.5) * step;
    var vaVol = bins[pocIdx], target = totVol * 0.70;
    var up = pocIdx, dn = pocIdx;
    while (vaVol < target && (up < nb - 1 || dn > 0)) {
      var vUp = up < nb - 1 ? bins[up + 1] : -1;
      var vDn = dn > 0 ? bins[dn - 1] : -1;
      if (vUp >= vDn && up < nb - 1) { up++; vaVol += bins[up]; }
      else if (dn > 0) { dn--; vaVol += bins[dn]; }
      else break;
    }
    var vah = lo + (up + 1) * step;
    var val = lo + dn * step;

    var sm = new Float64Array(nb);
    var sumSm = 0;
    for (var s = 0; s < nb; s++) {
      var prev = s > 0 ? bins[s - 1] : bins[s];
      var next = s < nb - 1 ? bins[s + 1] : bins[s];
      sm[s] = prev * 0.25 + bins[s] * 0.5 + next * 0.25;
      sumSm += sm[s];
    }
    var avgV = sumSm / nb;
    var hvns = [], lvns = [];
    for (var j = 2; j < nb - 2; j++) {
      if (sm[j] > sm[j - 1] && sm[j] >= sm[j + 1] && sm[j] >= avgV * 1.35) {
        var pH = lo + (j + 0.5) * step;
        if (Math.abs(pH - poc) > step * 1.8) hvns.push({ price: pH, low: lo + j * step, high: lo + (j + 1) * step, vol: sm[j] });
      }
      if (sm[j] < sm[j - 1] && sm[j] <= sm[j + 1] && sm[j] <= avgV * 0.55) {
        lvns.push({ price: lo + (j + 0.5) * step, low: lo + j * step, high: lo + (j + 1) * step, vol: sm[j], idx: j });
      }
    }
    hvns.sort(function (a, b) { return b.vol - a.vol; });
    lvns.sort(function (a, b) { return a.vol - b.vol; });

    // Business Zone (Ziya — ziya-baysal-giris-stop.md 2.5):
    // VAL down to the nearest real local LVN below VAL; mirrored: VAH up to the nearest LVN above VAH.
    // All local minima of the smoothed profile are searched (not only the deepest few).
    // Width is capped; if no LVN is nearby the zone is skipped instead of spanning the tail.
    var ziyaLower = null, ziyaUpper = null;
    var minima = [];
    for (var mj = 1; mj < nb - 1; mj++) {
      var mPrev = sm[mj - 1], mNext = sm[mj + 1];
      if (sm[mj] <= mPrev && sm[mj] <= mNext && (sm[mj] < mPrev || sm[mj] < mNext) && sm[mj] <= avgV * 0.85) {
        minima.push(lo + (mj + 0.5) * step);
      }
    }
    var vaWidth = Math.max(vah - val, step * 2);
    var maxBzW = Math.max(vaWidth * 0.6, poc * 0.004);
    var nearLo = null, nearHi = null;
    for (var mi = 0; mi < minima.length; mi++) {
      var mp = minima[mi];
      if (mp < val && (nearLo === null || mp > nearLo)) nearLo = mp;
      if (mp > vah && (nearHi === null || mp < nearHi)) nearHi = mp;
    }
    if (nearLo !== null && val - nearLo > step * 0.25 && val - nearLo <= maxBzW) {
      ziyaLower = { low: nearLo, high: val, mid: (nearLo + val) / 2, side: "lower", untouched: null };
    }
    if (nearHi !== null && nearHi - vah > step * 0.25 && nearHi - vah <= maxBzW) {
      ziyaUpper = { low: vah, high: nearHi, mid: (vah + nearHi) / 2, side: "upper", untouched: null };
    }

    // Business Zone (Nihat — nihat-taghizadeh-giris-stop.md 3.2):
    // Upper and lower transition edges where high-volume regions begin and end (edge bands, not single points).
    var bzNihat = [];
    var hvThresh = avgV * 1.12;
    var inHv = false, regStart = -1;
    var regions = [];
    for (var ni = 0; ni < nb; ni++) {
      if (sm[ni] >= hvThresh && !inHv) { inHv = true; regStart = ni; }
      else if ((sm[ni] < hvThresh || ni === nb - 1) && inHv) {
        var regEnd = sm[ni] >= hvThresh ? ni : (ni - 1);
        if (regEnd - regStart >= 2) regions.push([regStart, regEnd]);
        inHv = false;
      }
    }
    regions.sort(function (a, b) { return (b[1] - b[0]) - (a[1] - a[0]); });
    regions.slice(0, 2).forEach(function (reg, rIdx) {
      var eLo = Math.max(lo, lo + (reg[0] - 0.6) * step);
      var eLoHi = lo + (reg[0] + 0.8) * step;
      var eHiLo = lo + (reg[1] + 0.2) * step;
      var eHi = Math.min(hi, lo + (reg[1] + 1.6) * step);
      bzNihat.push({ low: eLo, high: eLoHi, mid: (eLo + eLoHi) / 2, label: "Nihat Alt Kenar" + (rIdx ? " #" + (rIdx + 1) : "") });
      bzNihat.push({ low: eHiLo, high: eHi, mid: (eHiLo + eHi) / 2, label: "Nihat Üst Kenar" + (rIdx ? " #" + (rIdx + 1) : "") });
    });

    return {
      high: hi, low: lo, eq: (hi + lo) / 2,
      poc: poc, vah: vah, val: val,
      hvns: hvns.slice(0, 3),
      lvns: lvns.slice(0, 2),
      bzZiya: { lower: ziyaLower, upper: ziyaUpper },
      bzNihat: bzNihat,
      step: step, totVol: totVol
    };
  }

  // Mark whether Ziya Business Zones have been touched by subsequent candles
  function vpCheckZiyaUntouched(prof, afterBars) {
    if (!prof || !prof.bzZiya || !afterBars || !afterBars.length) return;
    ["lower", "upper"].forEach(function (side) {
      var z = prof.bzZiya[side];
      if (!z) return;
      z.untouched = true;
      for (var i = 0; i < afterBars.length; i++) {
        if (afterBars[i].h >= z.low && afterBars[i].l <= z.high) { z.untouched = false; break; }
      }
    });
  }

  // Overlap Zones (nihat-taghizadeh-giris-stop.md 3.3):
  // Levels from the last 5 completed UTC days (POC, VAH, VAL, Ziya BZ edges, Nihat edges).
  // Tight clusters: levels are grouped only while they stay within a small tolerance of the
  // cluster's first level, so long chains are not merged into one wide band.
  function vpComputeOverlaps(hist, todayUtc) {
    if (!hist || !hist.days || hist.days.order.length < 3) return [];
    var pastDays = hist.days.order.filter(function (d) { return d < todayUtc; }).slice(-5);
    if (pastDays.length < 2) return [];
    var lv = [];
    for (var i = 0; i < pastDays.length; i++) {
      var d = pastDays[i];
      var bars = hist.days.map[d];
      if (!bars || bars.length < 12) continue;
      var pr = vpBuildFromCandles(bars, 36);
      if (!pr) continue;
      var tag = new Date(d * 86400000).toISOString().slice(5, 10).replace("-", "/");
      lv.push({ p: pr.poc, day: d, label: tag + " POC" });
      lv.push({ p: pr.vah, day: d, label: tag + " VAH" });
      lv.push({ p: pr.val, day: d, label: tag + " VAL" });
      if (pr.bzZiya.lower) { lv.push({ p: pr.bzZiya.lower.low, day: d, label: tag + " BZ↓" }); }
      if (pr.bzZiya.upper) { lv.push({ p: pr.bzZiya.upper.high, day: d, label: tag + " BZ↑" }); }
      pr.bzNihat.forEach(function (nz) { lv.push({ p: nz.mid, day: d, label: tag + " Kenar" }); });
    }
    if (lv.length < 4) return [];
    lv.sort(function (a, b) { return a.p - b.p; });
    var ref = lv[Math.floor(lv.length / 2)].p;
    var tol = ref * 0.0012;      // levels within ~0.12% belong together
    var maxW = ref * 0.003;      // a cluster never grows wider than ~0.3%
    var clusters = [], cur = null;
    for (var k = 0; k < lv.length; k++) {
      var L = lv[k];
      if (cur && L.p - cur.lo <= tol && L.p - cur.first <= maxW) {
        cur.items.push(L); cur.lo = L.p;
      } else {
        cur = { first: L.p, lo: L.p, items: [L] };
        clusters.push(cur);
      }
    }
    var zones = [];
    clusters.forEach(function (c) {
      var days = {};
      c.items.forEach(function (x) { days[x.day] = 1; });
      var nd = Object.keys(days).length;
      if (nd < 2 || c.items.length < 3) return;
      var ps = c.items.map(function (x) { return x.p; });
      var cLo = Math.min.apply(null, ps), cHi = Math.max.apply(null, ps);
      var pad = ref * 0.0004;
      var labels = [];
      c.items.forEach(function (x) { if (labels.indexOf(x.label) < 0 && labels.length < 4) labels.push(x.label); });
      zones.push({
        low: cLo - pad, high: cHi + pad, mid: (cLo + cHi) / 2,
        maxDays: nd, count: c.items.length, labels: labels
      });
    });
    zones.sort(function (a, b) { return (b.maxDays - a.maxDays) || (b.count - a.count); });
    return zones.slice(0, 4);
  }

  // Real tick-level volume-at-price from /api/profiles (uses marketFetch for both localhost & live GitHub Pages!)
  // Real server shape: { profiles: [{ from, to, row, r0, b: [...], s: [...] }] } where bin i covers [(r0+i)*row, (r0+i+1)*row)
  async function vpTryApiProfile(sym, fromSec, toSec, refPrice) {
    try {
      var meta = obMeta(sym);
      var tick = meta.tick || 0.1;
      var targetRow = Math.max(tick, (refPrice || 100) * 0.0008);
      var row = Math.max(tick, Math.round(targetRow / tick) * tick);
      row = Number(row.toFixed(pnDecimals(tick)));
      var d0 = new Date(fromSec * 1000).toISOString().slice(0, 10);
      var d1 = new Date((toSec - 1) * 1000).toISOString().slice(0, 10);
      var path = "/api/profiles?symbol=" + encodeURIComponent(sym) + "&start=" + d0 + "&end=" + d1 + "&row=" + row + "&ranges=" + fromSec + "-" + toSec;
      var r = await marketFetch(path);
      if (!r || !r.ok) return null;
      var j = await r.json();
      var p = j && Array.isArray(j.profiles) ? j.profiles[0] : null;
      if (!p || !Array.isArray(p.b) || p.b.length < 6 || !(p.row > 0)) return null;
      var buys = p.b, sells = p.s || [];
      var rawN = buys.length;
      var lo = p.r0 * p.row;
      var hi = (p.r0 + rawN) * p.row;
      var nb = Math.min(64, rawN);
      var step = (hi - lo) / nb;
      var bins = new Float64Array(nb);
      var tot = 0;
      for (var i = 0; i < rawN; i++) {
        var v = (Number(buys[i]) || 0) + (Number(sells[i]) || 0);
        if (!(v > 0)) continue;
        var priceMid = (p.r0 + i + 0.5) * p.row;
        var bi = Math.max(0, Math.min(nb - 1, Math.floor((priceMid - lo) / step)));
        bins[bi] += v; tot += v;
      }
      if (!(tot > 0)) return null;
      return vpExtractLevels(bins, lo, step, hi, tot);
    } catch (e) { return null; }
  }

  // Fallback 5m Binance candles for higher-resolution volume profile when /api/profiles is unavailable
  async function vpFetch5mWindow(sym, fromSec, toSec) {
    var all = [];
    var endMs = toSec * 1000;
    var startMs = fromSec * 1000;
    for (var pg = 0; pg < 2; pg++) {
      var url = "https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) +
        "&interval=5m&limit=1000&startTime=" + startMs + "&endTime=" + endMs;
      try {
        var r = await fetch(url);
        if (!r.ok) break;
        var rows = await r.json();
        if (!Array.isArray(rows) || !rows.length) break;
        var chunk = rows.map(function (k) {
          return { t: Math.floor(k[0] / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] };
        });
        all = chunk.concat(all);
        if (rows.length < 990) break;
        endMs = rows[0][0] - 1;
        if (endMs <= startMs) break;
      } catch (e) { break; }
    }
    return all.filter(function (b) { return b.t >= fromSec && b.t < toSec; });
  }

  // Paginated real Binance 1h history (3 pages x 1000 = ~3000 candles = ~125 days), cached per symbol
  async function vpFetchHistory1h(sym) {
    var hit = vpHistCache[sym];
    if (hit && Date.now() - hit.ts < 600000) return hit;
    try {
      var ss = sessionStorage.getItem("strix_vp_h1_" + sym);
      if (ss) {
        var parsed = JSON.parse(ss);
        if (parsed && Date.now() - parsed.ts < 600000 && Array.isArray(parsed.bars) && parsed.bars.length > 500) {
          var obj0 = { ts: parsed.ts, bars: parsed.bars, days: vpGroupByDay(parsed.bars) };
          vpHistCache[sym] = obj0;
          return obj0;
        }
      }
    } catch (e) {}

    var all = [];
    var endTime = null;
    for (var pg = 0; pg < 3; pg++) {
      var url = "https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) + "&interval=1h&limit=1000" + (endTime ? ("&endTime=" + endTime) : "");
      try {
        var r = await fetch(url);
        if (!r.ok) break;
        var rows = await r.json();
        if (!Array.isArray(rows) || !rows.length) break;
        var chunk = rows.map(function (k) {
          return { t: Math.floor(k[0] / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] };
        });
        all = chunk.concat(all);
        endTime = rows[0][0] - 1;
        if (rows.length < 990) break;
      } catch (e) { break; }
    }
    if (all.length < 48) return null;
    var seen = {}, clean = [];
    for (var i = 0; i < all.length; i++) {
      if (!seen[all[i].t]) { seen[all[i].t] = 1; clean.push(all[i]); }
    }
    clean.sort(function (a, b) { return a.t - b.t; });
    var obj = { ts: Date.now(), bars: clean, days: vpGroupByDay(clean) };
    vpHistCache[sym] = obj;
    try { sessionStorage.setItem("strix_vp_h1_" + sym, JSON.stringify({ ts: obj.ts, bars: clean })); } catch (e) {}
    return obj;
  }

  function vpGroupByDay(bars) {
    var map = {}, order = [];
    for (var i = 0; i < bars.length; i++) {
      var d = Math.floor(bars[i].t / 86400);
      if (!map[d]) { map[d] = []; order.push(d); }
      map[d].push(bars[i]);
    }
    return { map: map, order: order };
  }

  // Classify current price state relative to the active profile, Business Zones & Overlap Zones
  function vpClassifyState(price, prof, overlaps) {
    if (!prof || !isFinite(price) || price <= 0) return { key: "unknown", label: "Veri bekleniyor", sub: "" };
    var pocTol = Math.max(prof.step * 0.75, price * 0.0015);
    var pdTxt = price >= prof.eq ? "Premium (%50 üstü)" : "Discount (%50 altı)";
    var tags = [];
    for (var i = 0; i < prof.hvns.length; i++) {
      if (price >= prof.hvns[i].low && price <= prof.hvns[i].high) { tags.push("HVN üzerinde"); break; }
    }
    for (var j = 0; j < prof.lvns.length; j++) {
      if (price >= prof.lvns[j].low && price <= prof.lvns[j].high) { tags.push("LVN boşluğunda"); break; }
    }
    var inBz = false;
    if (prof.bzZiya && prof.bzZiya.upper && price >= prof.bzZiya.upper.low && price <= prof.bzZiya.upper.high) {
      inBz = true; tags.push("Ziya Üst BZ" + (prof.bzZiya.upper.untouched === true ? " (Temas edilmemiş)" : ""));
    }
    if (prof.bzZiya && prof.bzZiya.lower && price >= prof.bzZiya.lower.low && price <= prof.bzZiya.lower.high) {
      inBz = true; tags.push("Ziya Alt BZ" + (prof.bzZiya.lower.untouched === true ? " (Temas edilmemiş)" : ""));
    }
    if (prof.bzNihat) {
      for (var n = 0; n < prof.bzNihat.length; n++) {
        if (price >= prof.bzNihat[n].low && price <= prof.bzNihat[n].high) { inBz = true; tags.push(prof.bzNihat[n].label); break; }
      }
    }
    var inOv = null;
    if (overlaps && overlaps.length) {
      for (var ov = 0; ov < overlaps.length; ov++) {
        if (price >= overlaps[ov].low && price <= overlaps[ov].high) {
          inOv = overlaps[ov];
          tags.push("Overlap ×" + overlaps[ov].maxDays);
          break;
        }
      }
    }
    var sub = pdTxt + (tags.length ? (" · " + tags.join(" · ")) : "");
    if (price > prof.vah) return { key: "above_vah", label: "VAH Üstü (Value Area Dışı)", sub: sub, inBz: inBz, inOv: inOv };
    if (price < prof.val) return { key: "below_val", label: "VAL Altı (Value Area Dışı)", sub: sub, inBz: inBz, inOv: inOv };
    if (Math.abs(price - prof.poc) <= pocTol) return { key: "at_poc", label: "POC Üzerinde (Değer Merkezi)", sub: sub, inBz: inBz, inOv: inOv };
    if (price > prof.poc) return { key: "va_upper", label: "Value Area İçi (POC Üstü)", sub: sub, inBz: inBz, inOv: inOv };
    return { key: "va_lower", label: "Value Area İçi (POC Altı)", sub: sub, inBz: inBz, inOv: inOv };
  }

  // Nearest zone above & below current price (includes Business Zones & Overlap Zones)
  function vpNearestZones(price, prof, prevDay, overlaps) {
    if (!prof || !isFinite(price)) return { above: null, below: null };
    var pts = [
      { name: "POC", p: prof.poc },
      { name: "VAH", p: prof.vah },
      { name: "VAL", p: prof.val },
      { name: "EQ %50", p: prof.eq }
    ];
    prof.hvns.forEach(function (h, idx) { pts.push({ name: "HVN" + (idx + 1), p: h.price }); });
    prof.lvns.forEach(function (l, idx) { pts.push({ name: "LVN" + (idx + 1), p: l.price }); });
    if (prof.bzZiya) {
      if (prof.bzZiya.upper) pts.push({ name: "Ziya Üst BZ", p: prof.bzZiya.upper.mid });
      if (prof.bzZiya.lower) pts.push({ name: "Ziya Alt BZ", p: prof.bzZiya.lower.mid });
    }
    if (prof.bzNihat) {
      prof.bzNihat.forEach(function (nz) { pts.push({ name: nz.label, p: nz.mid }); });
    }
    if (overlaps && overlaps.length) {
      overlaps.forEach(function (ov, idx) { pts.push({ name: "Overlap ×" + ov.maxDays, p: ov.mid }); });
    }
    if (prevDay) {
      pts.push({ name: "PDH", p: prevDay.high }, { name: "PDL", p: prevDay.low }, { name: "dPOC", p: prevDay.poc });
    }
    var above = null, below = null;
    var minGap = price * 0.0005;
    pts.forEach(function (pt) {
      if (!isFinite(pt.p)) return;
      var diff = pt.p - price;
      if (diff > minGap && (!above || pt.p < above.p)) above = pt;
      if (diff < -minGap && (!below || pt.p > below.p)) below = pt;
    });
    return { above: above, below: below };
  }

  // Helper: compute target pair for a given profile & stateKey
  function vpTargetsFor(prof, price, stateKey) {
    var vaW = Math.max(prof.vah - prof.val, prof.poc * 0.004);
    if (stateKey === "above_vah") {
      // Ensure continuation target is strictly ahead of current price
      var contUp = Math.max(prof.vah + vaW * 0.5, price + vaW * 0.5);
      return { upT: contUp, dnT: prof.poc, upLabel: "Yukarı devam", dnLabel: "VA içine dönüş (POC)" };
    }
    if (stateKey === "below_val") {
      var contDn = Math.min(prof.val - vaW * 0.5, price - vaW * 0.5);
      return { upT: prof.poc, dnT: contDn, upLabel: "VA içine dönüş (POC)", dnLabel: "Aşağı devam" };
    }
    if (stateKey === "va_upper") return { upT: prof.vah, dnT: prof.poc, upLabel: "VAH'a çıkış", dnLabel: "POC'a iniş" };
    if (stateKey === "va_lower") return { upT: prof.poc, dnT: prof.val, upLabel: "POC'a çıkış", dnLabel: "VAL'e iniş" };
    return { upT: prof.vah, dnT: prof.val, upLabel: "VAH'a çıkış", dnLabel: "VAL'e iniş" };
  }

  // Empirical zero-lookahead historical probabilities:
  // - Matches selected period (1d / 3d / 7d rolling profile; 'today' clearly notes previous-day basis)
  // - Strictly requires BOTH targets ahead of price (upT > p && dnT < p)
  // - Matches historical events to current relative position between targets
  // - Reports distance-based random-walk baseline & explicit unresolved % (never dropped!)
  function vpComputeEmpiricalProbs(hist, period, stateKey, curProf, curPrice) {
    if (!hist || !hist.days || hist.days.order.length < 12 || !curProf || !isFinite(curPrice)) return null;
    var order = hist.days.order, map = hist.days.map;
    var winDays = period === "7d" ? 7 : (period === "3d" ? 3 : 1);
    var periodNote = period === "7d" ? "Son 7 gün profili" : (period === "3d" ? "Son 3 gün profili" : (period === "today" ? "Önceki gün profili (bugün tamamlanmadı)" : "Önceki gün profili"));

    var curTgt = vpTargetsFor(curProf, curPrice, stateKey);
    var spanCur = curTgt.upT - curTgt.dnT;
    var curRel = spanCur > 0 ? Math.max(0.05, Math.min(0.95, (curPrice - curTgt.dnT) / spanCur)) : 0.5;
    // Driftless random-walk probability of hitting upT before dnT = (p - dnT) / (upT - dnT)
    var baseUpPct = Math.round(curRel * 100);
    var baseDnPct = 100 - baseUpPct;

    // Precompute rolling window profiles ending at day di-1
    var barsAll = hist.bars;
    var idxByT = {};
    for (var b = 0; b < barsAll.length; b++) idxByT[barsAll[b].t] = b;

    var allEvents = [];
    var lastEventIdx = -999;

    for (var di = winDays; di < order.length - 1; di++) {
      var winBars = [];
      for (var w = di - winDays; w < di; w++) {
        var wb = map[order[w]];
        if (wb) for (var k = 0; k < wb.length; k++) winBars.push(wb[k]);
      }
      var todayBars = map[order[di]];
      if (winBars.length < 16 || !todayBars || todayBars.length < 6) continue;
      var refP = vpBuildFromCandles(winBars, 36);
      if (!refP) continue;
      var vaW = Math.max(refP.vah - refP.val, refP.poc * 0.004);
      var pocTol = refP.poc * 0.0018;

      for (var ti = 0; ti < todayBars.length; ti++) {
        var bar = todayBars[ti];
        var gIdx = idxByT[bar.t];
        if (gIdx == null || gIdx - lastEventIdx < 12 || gIdx + 24 >= barsAll.length) continue;
        var p = bar.c;
        var match = false, upT = 0, dnT = 0;
        if (stateKey === "above_vah" && p > refP.vah) {
          upT = refP.vah + vaW * 0.5; dnT = refP.poc;
          if (upT > p * 1.0005 && dnT < p * 0.9995) match = true;
        } else if (stateKey === "below_val" && p < refP.val) {
          upT = refP.poc; dnT = refP.val - vaW * 0.5;
          if (upT > p * 1.0005 && dnT < p * 0.9995) match = true;
        } else if (stateKey === "va_upper" && p > refP.poc + pocTol && p < refP.vah) {
          upT = refP.vah; dnT = refP.poc;
          if (upT > p * 1.0005 && dnT < p * 0.9995) match = true;
        } else if (stateKey === "va_lower" && p < refP.poc - pocTol && p > refP.val) {
          upT = refP.poc; dnT = refP.val;
          if (upT > p * 1.0005 && dnT < p * 0.9995) match = true;
        } else if (stateKey === "at_poc" && Math.abs(p - refP.poc) <= pocTol) {
          upT = refP.vah; dnT = refP.val;
          if (upT > p * 1.0005 && dnT < p * 0.9995) match = true;
        }
        if (!match) continue;
        lastEventIdx = gIdx;

        var rel = (p - dnT) / (upT - dnT);
        var hit = 0;
        for (var f = gIdx + 1; f <= gIdx + 24; f++) {
          var fb = barsAll[f];
          var hUp = fb.h >= upT, hDn = fb.l <= dnT;
          if (hUp && hDn) { hit = (fb.c >= p ? 1 : -1); break; }
          if (hUp) { hit = 1; break; }
          if (hDn) { hit = -1; break; }
        }
        var accept = null;
        if (stateKey === "above_vah" && gIdx + 3 < barsAll.length) accept = barsAll[gIdx + 3].c > refP.vah;
        else if (stateKey === "below_val" && gIdx + 3 < barsAll.length) accept = barsAll[gIdx + 3].c < refP.val;
        allEvents.push({ rel: rel, hit: hit, accept: accept });
      }
    }

    // Filter to events near current relative position (±0.22); fall back to all if <10 matched
    var matched = allEvents.filter(function (e) { return Math.abs(e.rel - curRel) <= 0.22; });
    var used = matched.length >= 10 ? matched : allEvents;
    var relMatched = matched.length >= 10;

    var upHits = 0, dnHits = 0, unresolved = 0, acceptCnt = 0, rejectCnt = 0;
    for (var m = 0; m < used.length; m++) {
      if (used[m].hit === 1) upHits++;
      else if (used[m].hit === -1) dnHits++;
      else unresolved++;
      if (used[m].accept === true) acceptCnt++;
      else if (used[m].accept === false) rejectCnt++;
    }
    var total = upHits + dnHits + unresolved;
    var arTot = acceptCnt + rejectCnt;
    var upPct = total ? Math.round(upHits / total * 100) : 0;
    var dnPct = total ? Math.round(dnHits / total * 100) : 0;
    var unresPct = total ? Math.max(0, 100 - upPct - dnPct) : 0;

    return {
      stateKey: stateKey,
      periodNote: periodNote,
      days: order.length,
      total: total,
      resolved: upHits + dnHits,
      upLabel: curTgt.upLabel,
      dnLabel: curTgt.dnLabel,
      upT: curTgt.upT,
      dnT: curTgt.dnT,
      upPct: upPct,
      dnPct: dnPct,
      unresPct: unresPct,
      baseUpPct: baseUpPct,
      baseDnPct: baseDnPct,
      relMatched: relMatched,
      acceptPct: arTot ? Math.round(acceptCnt / arTot * 100) : null,
      rejectPct: arTot ? (100 - Math.round(acceptCnt / arTot * 100)) : null,
      lowSample: total < 15
    };
  }

  async function vpLoadForSymbol(sym, period) {
    var key = sym + "|" + period;
    var hit = vpProfCache[key];
    if (hit && Date.now() - hit.ts < 120000) return hit;
    if (vpBusy[key]) return null;
    vpBusy[key] = true;
    try {
      var hist = await vpFetchHistory1h(sym);
      var todayUtc = Math.floor(Date.now() / 86400000);
      var fromSec, toSec, bars = [];
      if (period === "today") {
        fromSec = todayUtc * 86400; toSec = Math.floor(Date.now() / 1000);
        bars = (hist && hist.days.map[todayUtc]) ? hist.days.map[todayUtc] : [];
      } else if (period === "prev_day") {
        fromSec = (todayUtc - 1) * 86400; toSec = todayUtc * 86400;
        bars = (hist && hist.days.map[todayUtc - 1]) ? hist.days.map[todayUtc - 1] : [];
      } else if (period === "3d") {
        fromSec = (todayUtc - 3) * 86400; toSec = Math.floor(Date.now() / 1000);
        if (hist) bars = hist.bars.filter(function (b) { return b.t >= fromSec; });
      } else {
        fromSec = (todayUtc - 7) * 86400; toSec = Math.floor(Date.now() / 1000);
        if (hist) bars = hist.bars.filter(function (b) { return b.t >= fromSec; });
      }
      var prevBars = (hist && hist.days.map[todayUtc - 1]) ? hist.days.map[todayUtc - 1] : [];
      var prevDay = prevBars.length ? vpBuildFromCandles(prevBars, 40) : null;

      var refP = pnLastPrice() || (bars.length ? bars[bars.length - 1].c : 0);
      var apiProf = await vpTryApiProfile(sym, fromSec, toSec, refP);
      var prof = apiProf, source = "Gerçek hacim profili (/api/profiles)";
      if (!prof) {
        var bars5m = await vpFetch5mWindow(sym, fromSec, toSec);
        if (bars5m && bars5m.length >= 12) {
          prof = vpBuildFromCandles(bars5m, 54);
          source = "Mum hacmi yaklaşımı (5m)";
        } else if (bars.length) {
          prof = vpBuildFromCandles(bars, 48);
          source = "Mum hacmi yaklaşımı (1h)";
        }
      }
      // Check untouched status for Ziya Business Zones using candles after the profile end
      if (prof && prof.bzZiya) {
        ["lower", "upper"].forEach(function (sd) { if (prof.bzZiya[sd]) prof.bzZiya[sd].untouched = null; });
        if (hist) {
          var afterBars = [];
          if (period === "prev_day") afterBars = hist.days.map[todayUtc] || [];
          else if (period === "3d" || period === "7d") afterBars = hist.bars.filter(function (b) { return b.t >= toSec; });
          // "today" is still forming: untouched stays unknown.
          if (afterBars.length) vpCheckZiyaUntouched(prof, afterBars);
        }
      }
      var overlaps = vpComputeOverlaps(hist, todayUtc);
      var res = { ts: Date.now(), prof: prof, prevDay: prevDay, overlaps: overlaps, source: source, hist: hist };
      vpProfCache[key] = res;
      if (znUi && znUi.isOpen()) vpRenderPanel(true);
      return res;
    } finally {
      vpBusy[key] = false;
    }
  }

  function vpRenderPanel(force) {
    if (!znUi) return;
    var box = znUi.panel.querySelector("[data-vp-box]");
    if (!box) return;
    var sym = getSymbol();
    var period = vpCfg.period || "prev_day";
    var key = sym + "|" + period;
    var data = vpProfCache[key];
    if (!data) {
      vpLoadForSymbol(sym, period);
      box.innerHTML = "<div class='stx-obi-muted'>Hacim profili ve ~125 günlük geçmiş veriler hesaplanıyor…</div>";
      return;
    }
    var prof = data.prof, prevDay = data.prevDay, overlaps = data.overlaps || [];
    var price = pnLastPrice();
    if (prof && (!isFinite(price) || price <= 0 || price > prof.poc * 3 || price < prof.poc / 3)) {
      var hb = data.hist && data.hist.bars;
      if (hb && hb.length) price = hb[hb.length - 1].c;
    }
    var sig = key + "|" + (isFinite(price) ? price.toPrecision(7) : "") + "|" + JSON.stringify(vpCfg) + "|" + (prof ? prof.poc : 0);
    if (!force && sig === vpRenderSig) return;
    vpRenderSig = sig;

    if (!prof) {
      box.innerHTML = "<div class='stx-obi-muted'>Bu dönem için yeterli hacim verisi bulunamadı.</div>";
      return;
    }

    var state = vpClassifyState(price, prof, overlaps);
    var near = vpNearestZones(price, prof, prevDay, overlaps);
    var curTgt = vpTargetsFor(prof, price, state.key);
    var relBucket = Math.round(((price - curTgt.dnT) / Math.max(curTgt.upT - curTgt.dnT, 1e-9)) * 10);
    var pk = sym + "|" + period + "|" + state.key + "|" + relBucket;
    var prob = vpProbCache[pk];
    if (!prob && data.hist) {
      prob = vpComputeEmpiricalProbs(data.hist, period, state.key, prof, price);
      if (prob) vpProbCache[pk] = prob;
    }

    function layerPrice(id) {
      if (id === "poc") return fmtPrice(prof.poc);
      if (id === "vah") return fmtPrice(prof.vah);
      if (id === "val") return fmtPrice(prof.val);
      if (id === "va")  return fmtPrice(prof.val) + " – " + fmtPrice(prof.vah);
      if (id === "hvn") return prof.hvns.length ? (prof.hvns.length + " seviye") : "yok";
      if (id === "lvn") return prof.lvns.length ? (prof.lvns.length + " boşluk") : "yok";
      if (id === "bz_ziya") {
        var zc = (prof.bzZiya.upper ? 1 : 0) + (prof.bzZiya.lower ? 1 : 0);
        return zc ? (zc + " bölge") : "yok";
      }
      if (id === "bz_nihat") return prof.bzNihat.length ? (prof.bzNihat.length + " kenar") : "yok";
      if (id === "overlap") return overlaps.length ? (overlaps.length + " çakışma") : "yok";
      if (id === "pd")  return "EQ " + fmtPrice(prof.eq);
      if (id === "prev") return prevDay ? (fmtPrice(prevDay.low) + " – " + fmtPrice(prevDay.high)) : "—";
      return "";
    }

    var layersHtml = VP_LAYERS.map(function (l) {
      return "<label class='stx-vp-row' title='" + pnEsc(l.desc) + "'>" +
        "<input type='checkbox' data-vp-layer='" + l.id + "' " + (vpCfg[l.id] ? "checked" : "") + " />" +
        "<span class='stx-zn-dot' style='background:" + l.col + "'></span>" +
        "<span class='stx-vp-lbl'>" + pnEsc(l.label) + "</span>" +
        "<span class='stx-vp-val'>" + pnEsc(layerPrice(l.id)) + "</span></label>";
    }).join("");

    var upTxt = near.above ? (near.above.name + " · " + fmtPrice(near.above.p) + " (+" + ((near.above.p - price) / price * 100).toFixed(2) + "%)") : "—";
    var dnTxt = near.below ? (near.below.name + " · " + fmtPrice(near.below.p) + " (−" + ((price - near.below.p) / price * 100).toFixed(2) + "%)") : "—";

    var probHtml = "";
    if (prob && prob.total > 0) {
      var arHtml = prob.acceptPct !== null
        ? "<div class='stx-vp-ar'>3 saat sonra: <b>Kabul %" + prob.acceptPct + "</b> (dışarıda kalma) · <b>Red %" + prob.rejectPct + "</b> (VA'ya dönüş)</div>"
        : "";
      probHtml =
        "<div class='stx-vp-prob'>" +
        "<div class='stx-vp-pt'>Bu Bölgeden Nereye Gider? <span>n=" + prob.total + " (" + prob.days + "g · " + pnEsc(prob.periodNote) + ")</span></div>" +
        "<div class='stx-vp-pbar'><div class='up' style='width:" + prob.upPct + "%'></div><div class='dn' style='width:" + prob.dnPct + "%'></div><div class='unres' style='width:" + prob.unresPct + "%'></div></div>" +
        "<div class='stx-vp-plbls'><span style='color:#34d399'>" + pnEsc(prob.upLabel) + " (" + fmtPrice(prob.upT) + ") %" + prob.upPct + "</span>" +
        "<span style='color:#f472b6'>" + pnEsc(prob.dnLabel) + " (" + fmtPrice(prob.dnT) + ") %" + prob.dnPct + "</span></div>" +
        "<div class='stx-vp-unres'>24s içinde ikisine de temas yok: <b>%" + prob.unresPct + "</b></div>" +
        "<div class='stx-vp-base'>Mesafe bazlı rastgele yürüyüş tabanı: ↑%" + prob.baseUpPct + " / ↓%" + prob.baseDnPct + (prob.relMatched ? " (konum eşleşmeli)" : " (tüm durum örnekleri)") + "</div>" +
        arHtml +
        (prob.lowSample ? "<div class='stx-st-warn'>⚠ Az örnek (n=" + prob.total + ") — istatistiksel olarak zayıf.</div>" : "") +
        "<div class='stx-vp-note'>Her iki hedefin de fiyatın önünde olduğu geçmiş 24s ilk temas oranları (lookahead yok, garanti değil).</div></div>";
    } else {
      probHtml = "<div class='stx-vp-prob'><div class='stx-obi-muted'>Benzer geçmiş durum sayısı yeterli değil.</div></div>";
    }

    box.innerHTML =
      "<div class='stx-vp-loc'>" +
      "<div class='stx-vp-loc-h'><span>Şu An Neredeyiz?</span><span class='stx-obi-tag'>" + pnEsc(data.source) + "</span></div>" +
      "<div class='stx-vp-loc-main'>" + pnEsc(state.label) + "</div>" +
      "<div class='stx-vp-loc-sub'>" + pnEsc(state.sub) + "</div>" +
      "<div class='stx-vp-near'><div><span>En yakın üst:</span><b>" + pnEsc(upTxt) + "</b></div>" +
      "<div><span>En yakın alt:</span><b>" + pnEsc(dnTxt) + "</b></div></div></div>" +
      probHtml +
      "<div class='stx-vp-layers'>" + layersHtml + "</div>";
  }

  function drawVpZones() {
    if (!vpCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var anyOn = VP_LAYERS.some(function (l) { return !!vpCfg[l.id]; });
    if (!anyOn) {
      if (vpCanvas.width) { vpCanvas.getContext("2d").clearRect(0, 0, vpCanvas.width, vpCanvas.height); vpCanvas.width = 0; }
      return;
    }
    var sym = getSymbol(), period = vpCfg.period || "prev_day";
    var data = vpProfCache[sym + "|" + period];
    if (!data || !data.prof) { vpLoadForSymbol(sym, period); return; }
    var o = of();
    if (!o || !o.candleSeries) return;
    var sc = syncCanvas(vpCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var series = o.candleSeries, rightEdge = w - 64;
    var prof = data.prof, prev = data.prevDay, overlaps = data.overlaps || [];

    function line(p, col, dash, lbl, width) {
      var y = series.priceToCoordinate(p);
      if (y == null || y < 6 || y > h - 18) return;
      ctx.save();
      ctx.beginPath();
      if (dash) ctx.setLineDash(dash);
      ctx.strokeStyle = col;
      ctx.lineWidth = width || 1.3;
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(rightEdge, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.font = "700 10px Inter, system-ui, sans-serif";
      ctx.textBaseline = "middle";
      var tw = ctx.measureText(lbl).width;
      ctx.fillStyle = "rgba(13,18,28,0.84)";
      ctx.fillRect(rightEdge - tw - 14, y - 8, tw + 10, 16);
      ctx.fillStyle = col;
      ctx.fillText(lbl, rightEdge - tw - 9, y);
      ctx.restore();
    }
    function band(pHi, pLo, col, alpha, lbl, borderCol) {
      var y1 = series.priceToCoordinate(pHi), y2 = series.priceToCoordinate(pLo);
      if (y1 == null || y2 == null) return;
      var top = Math.min(y1, y2), bh = Math.max(4, Math.abs(y2 - y1));
      if (top + bh < 0 || top > h) return;
      ctx.fillStyle = hexToRgba(col, alpha);
      ctx.fillRect(0, top, rightEdge, bh);
      if (borderCol) {
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 1.1;
        ctx.strokeRect(0.5, top + 0.5, rightEdge - 1, bh - 1);
      }
      if (lbl) {
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        ctx.fillStyle = col;
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, 8, top + bh / 2);
      }
    }

    if (vpCfg.pd) {
      band(prof.high, prof.eq, "#f43f5e", 0.05, "Premium");
      band(prof.eq, prof.low, "#22c55e", 0.05, "Discount");
      line(prof.eq, "#fb923c", [4, 4], "EQ %50 " + fmtPrice(prof.eq), 1.1);
    }
    if (vpCfg.va) band(prof.vah, prof.val, "#60a5fa", 0.11, "Value Area (%70)");
    if (vpCfg.hvn) {
      prof.hvns.forEach(function (hv, i) { band(hv.high, hv.low, "#38bdf8", 0.18, "HVN" + (i + 1)); });
    }
    if (vpCfg.lvn) {
      prof.lvns.forEach(function (lv, i) { band(lv.high, lv.low, "#a855f7", 0.14, "LVN" + (i + 1)); });
    }
    if (vpCfg.bz_ziya && prof.bzZiya) {
      function zLbl(z, name) { return name + (z.untouched === true ? " ★ (Temas yok)" : (z.untouched === false ? " (Temaslı)" : "")); }
      if (prof.bzZiya.upper) {
        var zu = prof.bzZiya.upper;
        band(zu.high, zu.low, "#14b8a6", zu.untouched === true ? 0.18 : 0.09, zLbl(zu, "Ziya Üst BZ"), zu.untouched === true ? "rgba(20,184,166,0.7)" : null);
      }
      if (prof.bzZiya.lower) {
        var zl = prof.bzZiya.lower;
        band(zl.high, zl.low, "#14b8a6", zl.untouched === true ? 0.18 : 0.09, zLbl(zl, "Ziya Alt BZ"), zl.untouched === true ? "rgba(20,184,166,0.7)" : null);
      }
    }
    if (vpCfg.bz_nihat && prof.bzNihat) {
      prof.bzNihat.forEach(function (nz) {
        band(nz.high, nz.low, "#f59e0b", 0.18, nz.label, "rgba(245,158,11,0.55)");
      });
    }
    if (vpCfg.overlap && overlaps.length) {
      overlaps.forEach(function (ov) {
        var a = Math.min(0.16, 0.06 + ov.maxDays * 0.025);
        band(ov.high, ov.low, "#ec4899", a, "Overlap " + ov.maxDays + " gün · " + ov.count + " seviye", "rgba(236,72,153,0.45)");
      });
    }
    if (vpCfg.vah) line(prof.vah, "#f472b6", [6, 3], "VAH " + fmtPrice(prof.vah), 1.4);
    if (vpCfg.val) line(prof.val, "#34d399", [6, 3], "VAL " + fmtPrice(prof.val), 1.4);
    if (vpCfg.poc) line(prof.poc, "#facc15", null, "POC " + fmtPrice(prof.poc), 1.7);
    if (vpCfg.prev && prev) {
      line(prev.high, "#94a3b8", [2, 3], "PDH " + fmtPrice(prev.high), 1.1);
      line(prev.low,  "#94a3b8", [2, 3], "PDL " + fmtPrice(prev.low),  1.1);
      line(prev.poc,  "#cbd5e1", [3, 3], "dPOC " + fmtPrice(prev.poc), 1.1);
    }
  }

  function ensurePanels() {
    var tbFeat = document.querySelector(".tb-features") || document.querySelector("header.toolbar");
    var chartEl = document.getElementById("chart");
    if (!tbFeat || !chartEl) return false;
    ensureOrderBookPanel(tbFeat);
    ensureZonesPanel(tbFeat, chartEl);
    ensureTrendPanel(tbFeat);
    ensureReversalUi(tbFeat, chartEl);
    ensureHizPanel(tbFeat);
    ensureIctPaUi(chartEl);
    pnLastSym = getSymbol();
    return true;
  }
  function panelsTick() {
    if (!obUi) { if (!ensurePanels()) return; }
    var s = getSymbol();
    if (s !== pnLastSym) {
      pnLastSym = s;
      obOnSymbol();
      if (znUi) { znUi.setSym(); znResetForm(); znRenderList(true); vpRenderSig = ""; if (znUi.isOpen()) vpRenderPanel(true); drawVpZones(); }
      if (trUi) trUi.setSym();
      ictPaKey = "";
      obResetIntel(s);
      obSyncBgPolling();
      if (hzUi) { hzUi.setSym(); hzLastSig = ""; var hi = hzUi.panel.querySelector('[data-hz-target]'); if (hi) hi.value = hzCustom[s] ? String(hzCustom[s]) : ''; hzRender(); }
      rvKey = "";
    }
    if (znUi) { znRenderList(false); if (znUi.isOpen()) vpRenderPanel(false); }
  }

  function boot() {
    ensureUi();
    ensureSymbolOptions();
    ensureTopbarToggle();
    ensurePanels();
    lastWatchedSym = getSymbol();
    fetchFunding(true);
    if (liqCfg.on) { fetchOi(true); if (liqCfg.showLive) connectMultiExchangeWs(lastWatchedSym); }
    if (ssCfg.on) { renderSsCard(); fetchSmartSignal(true); }

    var sel = document.getElementById("symbol");
    if (sel) sel.addEventListener("change", checkSymbolSwitch);

    setInterval(function () {
      updateFrPill();
      ensureSymbolOptions();
      checkSymbolSwitch();
      panelsTick();
    }, 1000);
    setInterval(function () {
      fetchFunding(false);
      if (liqCfg.on || apOpen) fetchOi(false);
      if (ssCfg.on || apOpen) fetchSmartSignal(false);
    }, 15000);

    window.__strixProSuite = {
      version: 3,
      lastTgPayload: function () { return lastBuiltTgPayload; },
      wsStatus: function () { return Object.assign({}, wsConnected); },
      killZone: function () { return kzCfg; },
      funding: function () { return frData; },
      liqHeatmap: function () { return { on: liqCfg.on, exchanges: connectedExCount(), liveEvents: liveEventsCount, oi: oiData, zones: liqLastZones, alarm: { inApp: liqCfg.alarmInApp, tg: liqCfg.alarmTg, tolPct: liqCfg.alarmTolPct, cooldownMin: liqCfg.alarmCooldownMin } }; },
      smartSignal: function () { return ssData; },
      asistan: function () { return computeAsistanAnalysis(); },
      orderBook: function () { return { open: !!(obUi && obUi.isOpen()), status: obStatus, updates: obUpdates, symbol: obSym, connected: !!(obWs && obWs.readyState === 1) }; },
      zones: function () { return znFor(getSymbol()); },
      trend: function () { return trResult; },
      hiz: function () { return hzCompute(); },
      obIntel: function () { return obIntelState; },
      ictPa: function () { return { cfg: ictPaCfg, concepts: ICT_PA_CONCEPTS.map(function (c) { return c.id; }), active: ictToggleActive(), last: ictPaCache }; },
      strategies: function () { return { list: stratList, results: stratResults, forward: obFwdRecords, activeNow: getActiveStrategiesNow() }; },
      runBacktest: function (id, sym, tf) {
        var st = stratList.filter(function (x) { return x.id === id; })[0];
        return st ? runStrategyBacktest(st, sym || getSymbol(), tf || stratBtTf) : Promise.reject(new Error("not found"));
      },
      vpState: function () { return { cfg: vpCfg, cacheKeys: Object.keys(vpProfCache), probCache: vpProbCache, profCache: vpProfCache }; },
      reversals: function () { rvCompute(); return { on: rvCfg.on, sens: rvCfg.sens, markers: rvMarkers }; },
      testLiqAlarm: function () {
        var snap = computeLiqSnapshot();
        var curP = (snap && snap.curPrice) || liqLastZones.curPrice || 0;
        var z = (snap && snap.shortZone) || liqLastZones.shortZone || { price: curP * 1.005, usd: 0 };
        return triggerLiqAlert("short", z, curP, true);
      }
    };

    window.__STRIX_NZ_BRIDGE__ = {
      of: of,
      getCandles: getCandles,
      getSymbol: getSymbol,
      baseAsset: baseAsset,
      fmtUsd: fmtUsd,
      fmtPrice: fmtPrice,
      syncCanvas: syncCanvas,
      hexToRgba: hexToRgba,
      pnEsc: pnEsc,
      pnLoad: pnLoad,
      pnSave: pnSave,
      pnMakePanel: pnMakePanel,
      pnLastPrice: pnLastPrice
    };
    (function loadNihatZiya() {
      if (!document.getElementById("strix-nz-css")) {
        var lk = document.createElement("link");
        lk.id = "strix-nz-css";
        lk.rel = "stylesheet";
        lk.href = "./assets/strix-nihat-ziya.css?v=6";
        document.head.appendChild(lk);
      }
      if (!document.getElementById("strix-nz-js")) {
        var sc = document.createElement("script");
        sc.id = "strix-nz-js";
        sc.src = "./assets/strix-nihat-ziya.js?v=6";
        document.body.appendChild(sc);
      }
    })();

    requestAnimationFrame(loop);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
