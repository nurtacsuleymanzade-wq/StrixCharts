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
      if (d && d.symbol === sym) {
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

  // ================================================================== 3. MULTI-EXCHANGE LIQ HEATMAP
  var LIQ_LS = "strix.liq.v1";
  var liqCfg = { on: false, showEst: true, showLive: true };
  try {
    var savedL = JSON.parse(localStorage.getItem(LIQ_LS) || "null");
    if (savedL) {
      liqCfg.on = !!savedL.on;
      if (typeof savedL.showEst === "boolean") liqCfg.showEst = savedL.showEst;
      if (typeof savedL.showLive === "boolean") liqCfg.showLive = savedL.showLive;
    }
  } catch (e) {}
  function saveLiq() { try { localStorage.setItem(LIQ_LS, JSON.stringify(liqCfg)); } catch (e) {} }

  var liqBtn = null, liqCaret = null, liqPop = null, liqCanvas = null;
  var liqSym = "", oiData = null, oiLastFetch = 0;
  var liveBuckets = {}; // priceBucket -> { longUsd, shortUsd, count, lastTs }
  var liveEventsCount = 0, liveTotalUsd = 0;
  var wsSockets = {}; // name -> WebSocket
  var wsConnected = {}; // name -> boolean

  function connectedExCount() {
    var n = 0;
    for (var k in wsConnected) if (wsConnected[k]) n++;
    return n;
  }

  function closeAllLiqWs() {
    for (var k in wsSockets) {
      try { wsSockets[k].onclose = null; wsSockets[k].onerror = null; wsSockets[k].close(); } catch (e) {}
    }
    wsSockets = {};
    wsConnected = {};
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

  function connectMultiExchangeWs(sym) {
    closeAllLiqWs();
    if (!liqCfg.on || !liqCfg.showLive) return;
    var base = baseAsset(sym);

    function openWs(name, url, onOpen, onMsg) {
      try {
        var ws = new WebSocket(url);
        wsSockets[name] = ws;
        ws.onopen = function () {
          wsConnected[name] = true;
          updateLiqPopMeta();
          try { if (onOpen) onOpen(ws); } catch (e) {}
        };
        ws.onmessage = function (ev) {
          try { onMsg(JSON.parse(ev.data)); } catch (e) {}
        };
        ws.onerror = function () { wsConnected[name] = false; updateLiqPopMeta(); };
        ws.onclose = function () { wsConnected[name] = false; updateLiqPopMeta(); };
      } catch (e) {}
    }

    // 1. Binance Futures all-market forceOrder stream (filtered by active symbol)
    openWs("Binance", "wss://fstream.binance.com/ws/!forceOrder@arr", null, function (d) {
      var o = d && d.o;
      if (!o || String(o.s || "").toUpperCase() !== sym) return;
      var p = parseFloat(o.ap || o.p), q = parseFloat(o.q);
      recordLiq(p, p * q, o.S === "SELL" ? "long" : "short");
    });

    // 2. Bybit Linear USDT perpetual
    openWs("Bybit", "wss://stream.bybit.com/v5/public/linear", function (ws) {
      ws.send(JSON.stringify({ op: "subscribe", args: ["allLiquidation." + sym] }));
    }, function (d) {
      var arr = d && d.data;
      if (!Array.isArray(arr)) return;
      for (var i = 0; i < arr.length; i++) {
        var x = arr[i];
        var p = parseFloat(x.p), q = parseFloat(x.v);
        recordLiq(p, p * q, x.S === "Sell" ? "long" : "short");
      }
    });

    // 3. OKX SWAP liquidation-orders
    var okxInst = base + "-USDT-SWAP";
    openWs("OKX", "wss://ws.okx.com/ws/v5/public", function (ws) {
      ws.send(JSON.stringify({ op: "subscribe", args: [{ channel: "liquidation-orders", instType: "SWAP" }] }));
    }, function (d) {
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
    });

    // 4. Gate.io USDT Futures liquidates
    var gateContract = base + "_USDT";
    openWs("Gate", "wss://fx-ws.gateio.ws/v4/ws/usdt", function (ws) {
      ws.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), channel: "futures.liquidates", event: "subscribe", payload: [gateContract] }));
    }, function (d) {
      if (d && d.channel === "futures.liquidates" && d.event === "update" && d.result) {
        var items = Array.isArray(d.result) ? d.result : [d.result];
        for (var i = 0; i < items.length; i++) {
          var r = items[i];
          var p = parseFloat(r.fill_price || r.order_price), sz = Math.abs(parseFloat(r.size || 0));
          recordLiq(p, p * sz * 0.001, (r.size || 0) < 0 ? "long" : "short");
        }
      }
    });

    // 5. Deribit Perpetual (BTC / ETH / SOL)
    if (base === "BTC" || base === "ETH" || base === "SOL") {
      openWs("Deribit", "wss://www.deribit.com/ws/api/v2", function (ws) {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/subscribe", params: { channels: ["trades." + base + "-PERPETUAL.100ms"] } }));
      }, function (d) {
        var arr = d && d.params && d.params.data;
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length; i++) {
          var t = arr[i];
          if (!t.liquidation) continue;
          recordLiq(parseFloat(t.price), parseFloat(t.amount || 0), t.direction === "sell" ? "long" : "short");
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
      if (liqCfg.on && liqCfg.showLive) connectMultiExchangeWs(sym);
    }
    oiLastFetch = now;
    try {
      var r = await marketFetch("/api/market/oi?symbol=" + encodeURIComponent(sym) + "&period=15m");
      if (!r.ok) return;
      var d = await r.json();
      if (d && d.symbol === sym) { oiData = d; updateLiqPopMeta(); }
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
  }

  function renderLiqPop() {
    if (!liqPop) return;
    liqPop.innerHTML =
      "<div class='stx-pop-head'><span>Likidasyon Heatmap</span>" +
      "<button type='button' class='stx-pop-close' data-liq-close>✕</button></div>" +
      "<div class='stx-row'><span class='stx-muted'>Tahmini OI Kümeleri + Canlı Borsa Likidasyonları</span>" +
      "<span class='stx-liq-badge' data-liq-badge><span class='stx-liq-dot'></span>Canlı: " + connectedExCount() + " borsa</span></div>" +
      "<label class='stx-row' style='cursor:pointer'><span>Tahmini OI Kaldıraç Havuzları (10x/25x/50x/100x)</span>" +
      "<input type='checkbox' data-liq-est " + (liqCfg.showEst ? "checked" : "") + "></label>" +
      "<label class='stx-row' style='cursor:pointer'><span>Canlı Çoklu Borsa Akışı (Binance, Bybit, OKX, Gate, Deribit)</span>" +
      "<input type='checkbox' data-liq-live " + (liqCfg.showLive ? "checked" : "") + "></label>" +
      "<div class='stx-liq-scale'></div>" +
      "<div class='stx-row stx-muted'><span>Düşük yoğunluk</span><span>Orta</span><span>Sıcak Liq Havuzu</span></div>" +
      "<div class='stx-muted' data-liq-meta>Hazır</div>";
    liqPop.querySelector("[data-liq-close]").onclick = function () { liqPop.classList.add("hidden"); };
    liqPop.querySelector("[data-liq-est]").onchange = function (e) { liqCfg.showEst = !!e.target.checked; saveLiq(); };
    liqPop.querySelector("[data-liq-live]").onchange = function (e) {
      liqCfg.showLive = !!e.target.checked; saveLiq();
      if (liqCfg.on && liqCfg.showLive) connectMultiExchangeWs(getSymbol());
      else closeAllLiqWs();
      updateLiqPopMeta();
    };
    updateLiqPopMeta();
  }

  function heatColor(t, alpha) {
    // aggr.trade style: deep navy -> cyan -> yellow -> orange -> hot pink
    var r, g, b;
    if (t < 0.33) {
      var u = t / 0.33;
      r = Math.round(14 + u * 10); g = Math.round(40 + u * 130); b = Math.round(95 + u * 145);
    } else if (t < 0.66) {
      var u = (t - 0.33) / 0.33;
      r = Math.round(24 + u * 226); g = Math.round(170 + u * 45); b = Math.round(240 - u * 210);
    } else {
      var u = (t - 0.66) / 0.34;
      r = Math.round(250 - u * 12); g = Math.round(215 - u * 145); b = Math.round(30 + u * 115);
    }
    return "rgba(" + r + "," + g + "," + b + "," + alpha.toFixed(3) + ")";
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
    var oiVal = (oiData && oiData.openInterestValue > 0) ? oiData.openInterestValue : (curPrice * 50000);

    // Layer A: Estimated OI + Leverage Liquidation Pools (projected from real recent candles & swings)
    if (liqCfg.showEst) {
      var rows = 44;
      var bins = new Float64Array(rows);
      var binPrice = new Float64Array(rows);
      var yTop = 14, yBot = h - 26;
      var pTop = series.coordinateToPrice(yTop);
      var pBot = series.coordinateToPrice(yBot);
      if (pTop != null && pBot != null && pTop > pBot) {
        var span = pTop - pBot;
        for (var r = 0; r < rows; r++) binPrice[r] = pTop - (r + 0.5) * (span / rows);

        // Leverage liquidation offsets (maintenance margin ~0.4%): 100x (~0.9%), 50x (~1.9%), 25x (~3.8%), 10x (~9.5%)
        var levs = [
          { off: 0.009, w: 0.34 },
          { off: 0.019, w: 0.30 },
          { off: 0.038, w: 0.22 },
          { off: 0.095, w: 0.14 }
        ];
        var look = Math.min(n, 160);
        var volSum = 0;
        for (var i = n - look; i < n; i++) volSum += (c.v[i] || 0);
        var volAvg = Math.max(volSum / look, 1e-9);

        for (var i = n - look; i < n; i++) {
          var wt = ((c.v[i] || 0) / volAvg) * (0.4 + 0.6 * ((i - (n - look)) / look));
          // Boost local swing pivots
          var isHi = (i > 1 && i < n - 1 && c.h[i] >= c.h[i - 1] && c.h[i] >= c.h[i + 1]);
          var isLo = (i > 1 && i < n - 1 && c.l[i] <= c.l[i - 1] && c.l[i] <= c.l[i + 1]);
          if (isHi || isLo) wt *= 1.85;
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
        // Smooth bins slightly for heatmap glow
        var maxB = 0;
        var smooth = new Float64Array(rows);
        for (var r = 0; r < rows; r++) {
          var v = bins[r] * 0.6 + (r > 0 ? bins[r - 1] * 0.2 : 0) + (r < rows - 1 ? bins[r + 1] * 0.2 : 0);
          smooth[r] = v;
          if (v > maxB) maxB = v;
        }
        if (maxB > 0) {
          var rowH = (yBot - yTop) / rows;
          var stripW = Math.min(185, Math.max(95, w * 0.16));
          for (var r = 0; r < rows; r++) {
            var norm = smooth[r] / maxB;
            if (norm < 0.08) continue;
            var y = yTop + r * rowH;
            var bw = stripW * (0.18 + 0.82 * norm);
            // Subtle background band across right half + vivid right-edge heatmap bar
            ctx.fillStyle = heatColor(norm, 0.05 + norm * 0.16);
            ctx.fillRect(rightEdge - stripW * 1.9, y, stripW * 1.9, Math.max(1.5, rowH - 0.6));
            ctx.fillStyle = heatColor(norm, 0.25 + norm * 0.45);
            ctx.fillRect(rightEdge - bw, y, bw, Math.max(1.5, rowH - 0.8));
          }
          // Label the single hottest long & hottest short pool
          var hotShort = -1, hotShortV = 0, hotLong = -1, hotLongV = 0;
          for (var r = 0; r < rows; r++) {
            if (binPrice[r] > curPrice && smooth[r] > hotShortV) { hotShortV = smooth[r]; hotShort = r; }
            if (binPrice[r] < curPrice && smooth[r] > hotLongV) { hotLongV = smooth[r]; hotLong = r; }
          }
          ctx.font = "700 10px Inter, system-ui, sans-serif";
          ctx.textBaseline = "middle";
          function drawHotLabel(idx, tag) {
            if (idx < 0) return;
            var y = yTop + (idx + 0.5) * rowH;
            var estUsd = oiVal * 0.018 * (smooth[idx] / maxB);
            var txt = tag + " " + fmtPrice(binPrice[idx]) + " (~" + fmtUsd(estUsd) + ")";
            var tw = ctx.measureText(txt).width;
            ctx.fillStyle = "rgba(12, 17, 26, 0.84)";
            ctx.fillRect(rightEdge - tw - 14, y - 8, tw + 10, 16);
            ctx.fillStyle = "#fde047";
            ctx.fillText(txt, rightEdge - tw - 9, y);
          }
          drawHotLabel(hotShort, "Short Liq");
          drawHotLabel(hotLong, "Long Liq");
        }
      }
    }

    // Layer B: Live Multi-Exchange Captured Liquidations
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
          ctx.fillStyle = b.longUsd >= b.shortUsd ? "rgba(244, 63, 94, 0.78)" : "rgba(52, 211, 153, 0.78)";
          ctx.fillRect(rightEdge - bw, y - 2.5, bw, 5);
        }
      }
    }

    // Compact honest legend pill at top-right of chart
    var leg = "Tahmini OI Kümeleri + Canlı: " + connectedExCount() + " borsa";
    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    var lw = ctx.measureText(leg).width;
    ctx.fillStyle = "rgba(15, 20, 31, 0.85)";
    ctx.fillRect(rightEdge - lw - 16, 8, lw + 12, 18);
    ctx.strokeStyle = "rgba(192, 132, 252, 0.45)";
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
        ssData = await r.json();
        renderSsCard();
        return;
      }
    } catch (e) {}
    // Direct CORS fallback to Binance Smart Signal public endpoint
    try {
      var r2 = await fetch("https://www.binance.com/bapi/futures/v1/public/future/smart-money/signal/overview?symbol=" + encodeURIComponent(sym));
      if (r2.ok) {
        var j = await r2.json();
        if (j && j.success && j.data) {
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
      el.style.top = Math.max(44, Math.min(window.innerHeight - 50, ly + (ev.clientY - sy))) + "px";
    });
    window.addEventListener("mouseup", function () { dragging = false; });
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
      fetchFunding(true);
      if (liqCfg.on) fetchOi(true);
      if (ssCfg.on) fetchSmartSignal(true);
    }
  }

  function loop() {
    drawKillZones();
    drawLiqHeatmap();
    drawSmartLines();
    requestAnimationFrame(loop);
  }

  function boot() {
    ensureUi();
    ensureTopbarToggle();
    lastWatchedSym = getSymbol();
    fetchFunding(true);
    if (liqCfg.on) { fetchOi(true); if (liqCfg.showLive) connectMultiExchangeWs(lastWatchedSym); }
    if (ssCfg.on) { renderSsCard(); fetchSmartSignal(true); }

    var sel = document.getElementById("symbol");
    if (sel) sel.addEventListener("change", checkSymbolSwitch);

    setInterval(function () {
      updateFrPill();
      checkSymbolSwitch();
    }, 1000);
    setInterval(function () {
      fetchFunding(false);
      if (liqCfg.on) fetchOi(false);
      if (ssCfg.on) fetchSmartSignal(false);
    }, 15000);

    window.__strixProSuite = {
      version: 1,
      killZone: function () { return kzCfg; },
      funding: function () { return frData; },
      liqHeatmap: function () { return { on: liqCfg.on, exchanges: connectedExCount(), liveEvents: liveEventsCount, oi: oiData }; },
      smartSignal: function () { return ssData; }
    };

    requestAnimationFrame(loop);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
