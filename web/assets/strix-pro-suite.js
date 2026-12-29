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

    body.innerHTML =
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
      "<div class='stx-ap-foot'><span>Güncelleme: " + a.updatedAt + "</span><span>Canlı veri özeti · YTD</span></div>";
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
    if (apOpen) {
      fetchFunding(false);
      fetchSmartSignal(false);
      fetchOi(false);
      renderApCard();
      setTimeout(renderApCard, 1200);
      apRefreshTimer = setInterval(renderApCard, 4000);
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
    drawManualZones();
    drawReversals();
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
    var N = 12;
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
    obRestTimer = setInterval(function () { if (obUi && obUi.isOpen()) obFetchRest(getSymbol()); }, 2000);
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
        "<label>Gruplama <select data-ob-group>" + groups.map(function (m) { return "<option value='" + m + "'>" + m + "× tick</option>"; }).join("") + "</select></label>" +
        "<label title='Medyan seviye büyüklüğünün kaç katından büyük emirler duvar sayılsın'>Duvar <select data-ob-wall>" + [3, 4, 5, 8].map(function (m) { return "<option value='" + m + "'>" + m + "× medyan</option>"; }).join("") + "</select></label>" +
        "<span class='stx-ob-status' data-ob-status>kapalı</span>" +
        "</div>" +
        "<div class='stx-ob-imb' data-ob-imb></div>" +
        "<div class='stx-ob-cols'><span>Fiyat</span><span>Miktar</span><span>Toplam</span></div>" +
        "<div class='stx-ob-rows' data-ob-rows><div class='stx-ob-empty'>Emir defteri verisi bekleniyor…</div></div>" +
        "<div class='stx-ob-foot'>Binance USDT-M vadeli · üstte satışlar (kırmızı), altta alışlar (yeşil)</div>",
      onToggle: function (open) { if (open) obStart(); else obStop(); }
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
    znCanvas = document.createElement("canvas");
    znCanvas.id = "stx-zones-canvas";
    znCanvas.className = "stx-canvas";
    chartEl.appendChild(znCanvas);
    var typeOpts = Object.keys(ZN_TYPES).map(function (k) { return "<option value='" + k + "'>" + ZN_TYPES[k].label + "</option>"; }).join("");
    znUi = pnMakePanel({
      id: "stx-zn-panel", cls: "stx-zn-panel", ls: ZN_LS, toolbar: tbFeat,
      btnId: "zones-toggle", btnCls: "stx-zn-btn", btnText: "Bölgeler",
      btnTitle: "Bölgeler · kendi destek / direnç / arz / talep bölgelerini elle ekle",
      title: "Bölgeler", defLeft: 350, defTopExtra: 0,
      body:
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
        "<div class='stx-zn-list' data-zn-list></div>",
      onToggle: function () { znRenderList(true); }
    });
    var p = znUi.panel;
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

  var pnLastSym = "";
  function ensurePanels() {
    var tbFeat = document.querySelector(".tb-features") || document.querySelector("header.toolbar");
    var chartEl = document.getElementById("chart");
    if (!tbFeat || !chartEl) return false;
    ensureOrderBookPanel(tbFeat);
    ensureZonesPanel(tbFeat, chartEl);
    ensureTrendPanel(tbFeat);
    ensureReversalUi(tbFeat, chartEl);
    ensureHizPanel(tbFeat);
    pnLastSym = getSymbol();
    return true;
  }
  function panelsTick() {
    if (!obUi) { if (!ensurePanels()) return; }
    var s = getSymbol();
    if (s !== pnLastSym) {
      pnLastSym = s;
      obOnSymbol();
      if (znUi) { znUi.setSym(); znResetForm(); znRenderList(true); }
      if (trUi) trUi.setSym();
      if (hzUi) { hzUi.setSym(); hzLastSig = ""; var hi = hzUi.panel.querySelector('[data-hz-target]'); if (hi) hi.value = hzCustom[s] ? String(hzCustom[s]) : ''; hzRender(); }
      rvKey = "";
    }
    if (znUi) znRenderList(false);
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
      reversals: function () { rvCompute(); return { on: rvCfg.on, sens: rvCfg.sens, markers: rvMarkers }; },
      testLiqAlarm: function () {
        var snap = computeLiqSnapshot();
        var curP = (snap && snap.curPrice) || liqLastZones.curPrice || 0;
        var z = (snap && snap.shortZone) || liqLastZones.shortZone || { price: curP * 1.005, usd: 0 };
        return triggerLiqAlert("short", z, curP, true);
      }
    };

    requestAnimationFrame(loop);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
