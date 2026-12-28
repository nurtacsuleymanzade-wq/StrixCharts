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

  function boot() {
    ensureUi();
    ensureSymbolOptions();
    ensureTopbarToggle();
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
