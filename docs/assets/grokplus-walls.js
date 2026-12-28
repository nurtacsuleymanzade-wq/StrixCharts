/* grok+ v6: Wick-Tip Wall-Collision Absorption Engine
 * Detects aggressive selling/buying hitting a resting order wall at wick tips where price stalls
 * (especially across 2+ consecutive/nearby candles) and renders:
 *   - Crisp wick-tip collision box (green buyer / pink seller / gold star mega-wall)
 *   - Rounded USD strength pill badge (▲ $2.74M, ▼ $3.74M, ★⚡ ▲ $4.57M, ★⚡ ▼ $23.6M)
 *   - Right-extending horizontal dashed line (colored while active, dimmed gray dashed once broken)
 * Exposes window.__grokplus.signals compatible with Grok 2.0 Plus Tier 3.
 */
(function () {
  "use strict";

  var LS_SENS = "grokplus.sens";
  var LS_ON = "grokplus.walls.on";
  var LS_SHOW_BROKEN = "grokplus.walls.broken";

  var on = false;
  try { on = localStorage.getItem(LS_ON) === "1"; } catch (e) {}
  var showBroken = true;
  try {
    var sb = localStorage.getItem(LS_SHOW_BROKEN);
    if (sb !== null) showBroken = sb !== "0";
  } catch (e) {}

  var canvas = null, tip = null, pop = null, button = null;
  var signals = [];
  var lastKey = "";
  var hitBoxes = []; // [{ x, y, w, h, sig }]

  var C_BULL = "#48d597";
  var C_BULL_LINE = "rgba(52, 211, 153, 0.78)";
  var C_BULL_FILL = "rgba(52, 211, 153, 0.14)";
  var C_BEAR = "#ec5a93";
  var C_BEAR_LINE = "rgba(236, 90, 147, 0.80)";
  var C_BEAR_FILL = "rgba(236, 90, 147, 0.14)";
  var C_GOLD = "#f3c948";
  var C_GOLD_FILL = "rgba(243, 201, 72, 0.16)";
  var C_BOLT = "#f97316";
  var C_BROKEN = "rgba(148, 163, 184, 0.34)";

  function sens() {
    try {
      var raw = localStorage.getItem(LS_SENS);
      var v = raw == null ? 2 : Number(raw);
      return Math.max(1, Math.min(5, Math.round(isFinite(v) ? v : 2)));
    } catch (e) { return 2; }
  }
  function setSens(v) { try { localStorage.setItem(LS_SENS, String(v)); } catch (e) {} }
  function saveOn() { try { localStorage.setItem(LS_ON, on ? "1" : "0"); } catch (e) {} }
  function saveBroken() { try { localStorage.setItem(LS_SHOW_BROKEN, showBroken ? "1" : "0"); } catch (e) {} }

  function symbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value;
    return new URLSearchParams(location.search).get("symbol") || "BTCUSDT";
  }
  function replayNow() {
    var of = window.orderflow;
    if (of && of.replay && typeof of.replay.now === "number" && of.replay.now > 0) {
      return Math.floor(of.replay.now);
    }
    return null;
  }
  function fmtUsd(v) {
    if (!isFinite(v) || v <= 0) return "$0";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e7) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1e5) return "$" + Math.round(v / 1e3) + "K";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v);
  }
  function fmtPrice(v) {
    if (!isFinite(v)) return "—";
    if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    if (v >= 1) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    return v.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 6 });
  }
  function getTick() {
    try {
      var of = window.orderflow;
      var pf = of && of.candleSeries && of.candleSeries.options().priceFormat;
      if (pf && pf.minMove) return pf.minMove;
    } catch (e) {}
    return 0.1;
  }

  function nearManualDrawing(price, atr) {
    try {
      var of = window.orderflow;
      var dr = of && of.drawings;
      if (!dr) return false;
      var list = dr.items || dr.list || dr._items || [];
      if (!Array.isArray(list) || !list.length) return false;
      var tol = Math.max(atr * 0.4, price * 0.0006);
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it) continue;
        if (typeof it.p === "number" && Math.abs(it.p - price) <= tol) return true;
        if (typeof it.p1 === "number" && typeof it.p2 === "number") {
          var lo = Math.min(it.p1, it.p2) - tol, hi = Math.max(it.p1, it.p2) + tol;
          if (price >= lo && price <= hi) return true;
        }
      }
    } catch (e) {}
    return false;
  }

  // ------------------------------------------------------------------ detection engine
  function computeWalls(force) {
    var of = window.orderflow;
    var c = of && of.candles;
    if (!c || !c.t || c.t.length < 12) {
      signals = [];
      expose();
      return;
    }
    var rn = replayNow();
    var n = c.t.length;
    if (rn !== null) {
      while (n > 0 && c.t[n - 1] > rn) n--;
    }
    if (n < 12) { signals = []; expose(); return; }

    var s = sens();
    var key = [symbol(), n, c.t[0], c.t[n - 1], c.c[n - 1], c.v[n - 1], s].join("|");
    if (!force && key === lastKey) return;
    lastKey = key;

    var tk = getTick();
    // Rolling 20-bar ATR and notional USD volume baseline
    var atr = new Float64Array(n);
    var usdVol = new Float64Array(n);
    var avgUsd = new Float64Array(n);
    var trSum = 0, uvSum = 0, win = 20;
    for (var i = 0; i < n; i++) {
      var prevC = i > 0 ? c.c[i - 1] : c.o[i];
      var tr = Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - prevC), Math.abs(c.l[i] - prevC));
      var mid = (c.h[i] + c.l[i]) * 0.5;
      var uv = (c.v[i] || 0) * mid;
      usdVol[i] = uv;
      trSum += tr;
      uvSum += uv;
      if (i >= win) {
        var j = i - win;
        var pj = j > 0 ? c.c[j - 1] : c.o[j];
        trSum -= Math.max(c.h[j] - c.l[j], Math.abs(c.h[j] - pj), Math.abs(c.l[j] - pj));
        uvSum -= usdVol[j];
        atr[i] = trSum / win;
        avgUsd[i] = uvSum / win;
      } else {
        atr[i] = trSum / (i + 1);
        avgUsd[i] = uvSum / (i + 1);
      }
    }

    // Sensitivity 1 (strictest) -> 5 (most sensitive)
    var volMults = [0, 1.95, 1.45, 1.15, 0.90, 0.68];
    var wickMins = [0, 0.30, 0.23, 0.18, 0.14, 0.10];
    var volMult = volMults[s] || 1.45;
    var wickMin = wickMins[s] || 0.23;

    var hasBV = !!(c.bv && c.bv.length >= n && c.sv && c.sv.length >= n);
    var cands = [];

    for (var i = 5; i < n; i++) {
      var o = c.o[i], h = c.h[i], l = c.l[i], cl = c.c[i];
      var range = Math.max(h - l, tk);
      var a = Math.max(atr[i], tk * 4);
      var baseUsd = Math.max(avgUsd[i], 1);
      var bodyLo = Math.min(o, cl), bodyHi = Math.max(o, cl);
      var lowerWick = bodyLo - l;
      var upperWick = h - bodyHi;
      var lowerRatio = lowerWick / range;
      var upperRatio = upperWick / range;
      var closePos = (cl - l) / range; // 0 = closed at low, 1 = closed at high

      var bv = hasBV ? (c.bv[i] || 0) : (c.v[i] || 0) * (cl >= o ? 0.56 : 0.44);
      var sv = hasBV ? (c.sv[i] || 0) : (c.v[i] || 0) * (cl <= o ? 0.56 : 0.44);
      var sellUsd = sv * ((l + bodyLo) * 0.5);
      var buyUsd = bv * ((h + bodyHi) * 0.5);
      var totalUsd = usdVol[i];

      // Check neighbor stall (next or prev bar tests the same wick tip and fails to break)
      var tol = Math.max(a * 0.32, cl * 0.0006);
      var lowStall = false;
      if (i + 1 < n && Math.abs(c.l[i + 1] - l) <= tol && c.c[i + 1] >= l + range * 0.15) lowStall = true;
      if (i - 1 >= 0 && Math.abs(c.l[i - 1] - l) <= tol && c.c[i - 1] >= l + range * 0.15) lowStall = true;

      var highStall = false;
      if (i + 1 < n && Math.abs(c.h[i + 1] - h) <= tol && c.c[i + 1] <= h - range * 0.15) highStall = true;
      if (i - 1 >= 0 && Math.abs(c.h[i - 1] - h) <= tol && c.c[i - 1] <= h - range * 0.15) highStall = true;

      // Local swing context (wick tip is near local 5-bar low/high)
      var locLow = l, locHigh = h;
      for (var k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 2); k++) {
        if (c.l[k] < locLow) locLow = c.l[k];
        if (c.h[k] > locHigh) locHigh = c.h[k];
      }
      var nearLocLow = (l - locLow) <= tol * 1.1;
      var nearLocHigh = (locHigh - h) <= tol * 1.1;

      // Buyer wall (lower wick absorbs aggressive selling & stalls price)
      var bullScore = 0;
      if (nearLocLow && totalUsd >= baseUsd * volMult * 0.85 && sellUsd >= baseUsd * volMult * 0.38) {
        if (lowerRatio >= wickMin || (lowStall && closePos >= 0.30)) {
          var sellDom = sv / Math.max(bv + sv, 1e-9);
          if (sellDom >= 0.42 || lowerRatio >= wickMin + 0.12 || lowStall) {
            bullScore = sellUsd * (1 + lowerRatio) * (lowStall ? 1.45 : 1);
          }
        }
      }
      if (bullScore > 0) {
        cands.push({
          idx: i, dir: "bull", price: l,
          pLow: l, pHigh: Math.min(bodyLo, l + Math.max(lowerWick * 0.85, a * 0.28)),
          usd: sellUsd, totalUsd: totalUsd, bv: bv, sv: sv, atr: a, score: bullScore
        });
      }

      // Seller wall (upper wick absorbs aggressive buying & stalls price)
      var bearScore = 0;
      if (nearLocHigh && totalUsd >= baseUsd * volMult * 0.85 && buyUsd >= baseUsd * volMult * 0.38) {
        if (upperRatio >= wickMin || (highStall && closePos <= 0.70)) {
          var buyDom = bv / Math.max(bv + sv, 1e-9);
          if (buyDom >= 0.42 || upperRatio >= wickMin + 0.12 || highStall) {
            bearScore = buyUsd * (1 + upperRatio) * (highStall ? 1.45 : 1);
          }
        }
      }
      if (bearScore > 0) {
        cands.push({
          idx: i, dir: "bear", price: h,
          pLow: Math.max(bodyHi, h - Math.max(upperWick * 0.85, a * 0.28)), pHigh: h,
          usd: buyUsd, totalUsd: totalUsd, bv: bv, sv: sv, atr: a, score: bearScore
        });
      }
    }

    // Cluster nearby same-side candidates testing the same wall level
    var clusters = [];
    for (var ci = 0; ci < cands.length; ci++) {
      var ca = cands[ci];
      var merged = null;
      for (var j = clusters.length - 1; j >= 0; j--) {
        var clu = clusters[j];
        if (ca.idx - clu.idx1 > 8) continue;
        if (clu.dir !== ca.dir) continue;
        var tol2 = Math.max(ca.atr * 0.45, ca.price * 0.0009);
        if (Math.abs(clu.price - ca.price) <= tol2) {
          merged = clu;
          break;
        }
      }
      if (merged) {
        merged.idx1 = Math.max(merged.idx1, ca.idx);
        merged.usd += ca.usd;
        merged.totalUsd += ca.totalUsd;
        merged.bv += ca.bv;
        merged.sv += ca.sv;
        merged.stallCount += 1;
        merged.score += ca.score;
        if (ca.dir === "bull") {
          merged.price = Math.min(merged.price, ca.price);
          merged.pLow = Math.min(merged.pLow, ca.pLow);
          merged.pHigh = Math.max(merged.pHigh, ca.pHigh);
        } else {
          merged.price = Math.max(merged.price, ca.price);
          merged.pLow = Math.min(merged.pLow, ca.pLow);
          merged.pHigh = Math.max(merged.pHigh, ca.pHigh);
        }
      } else {
        clusters.push({
          idx0: ca.idx, idx1: ca.idx, dir: ca.dir,
          price: ca.price, pLow: ca.pLow, pHigh: ca.pHigh,
          usd: ca.usd, totalUsd: ca.totalUsd, bv: ca.bv, sv: ca.sv,
          atr: ca.atr, stallCount: 1, score: ca.score
        });
      }
    }

    // Count additional adjacent stall candles that hit the same wall zone without breaking it
    for (var m = 0; m < clusters.length; m++) {
      var w = clusters[m];
      var zTol = Math.max(w.atr * 0.32, w.price * 0.0006);
      var scanStart = Math.max(0, w.idx0 - 2);
      var scanEnd = Math.min(n - 1, w.idx1 + 3);
      var extraStalls = 0;
      for (var k = scanStart; k <= scanEnd; k++) {
        if (k >= w.idx0 && k <= w.idx1) continue;
        if (w.dir === "bull") {
          if (Math.abs(c.l[k] - w.pLow) <= zTol && c.c[k] >= w.pLow) {
            extraStalls++;
            w.usd += (hasBV ? (c.sv[k] || 0) : (c.v[k] || 0) * 0.5) * w.price * 0.65;
            w.idx0 = Math.min(w.idx0, k);
            w.idx1 = Math.max(w.idx1, k);
          }
        } else {
          if (Math.abs(c.h[k] - w.pHigh) <= zTol && c.c[k] <= w.pHigh) {
            extraStalls++;
            w.usd += (hasBV ? (c.bv[k] || 0) : (c.v[k] || 0) * 0.5) * w.price * 0.65;
            w.idx0 = Math.min(w.idx0, k);
            w.idx1 = Math.max(w.idx1, k);
          }
        }
      }
      w.stallCount += extraStalls;
    }

    // Rank USD strength to highlight mega/star walls cleanly
    var sortedUsd = clusters.map(function (x) { return x.usd; }).sort(function (a, b) { return a - b; });
    var p65 = sortedUsd.length ? sortedUsd[Math.floor(sortedUsd.length * 0.65)] : 0;

    // Limit clutter per window: keep strongest walls spaced at least 2 bars apart on same side
    var kept = [];
    for (var m = 0; m < clusters.length; m++) {
      var w = clusters[m];
      var breakPad = Math.max(tk * 2, w.atr * 0.12);
      var broken = false, brokenTs = null;
      for (var j = w.idx1 + 1; j < n; j++) {
        if (w.dir === "bull" && c.c[j] < w.pLow - breakPad) {
          broken = true; brokenTs = c.t[j]; break;
        }
        if (w.dir === "bear" && c.c[j] > w.pHigh + breakPad) {
          broken = true; brokenTs = c.t[j]; break;
        }
      }
      var isStar = (w.stallCount >= 2 && w.usd >= p65 * 0.72) || (w.usd >= p65 && w.usd > 0);
      var boxH = Math.max(w.pHigh - w.pLow, w.atr * 0.22);
      var pLow = w.dir === "bull" ? w.pLow : (w.pHigh - boxH);
      var pHigh = w.dir === "bull" ? (w.pLow + boxH) : w.pHigh;

      kept.push({
        state: "confirmed",
        dir: w.dir,
        price: w.price,
        edge_price: w.price,
        confirm_ts: c.t[w.idx1],
        t0: c.t[w.idx0],
        t1: c.t[w.idx1],
        pLow: pLow,
        pHigh: pHigh,
        usd: w.usd,
        totalUsd: w.totalUsd,
        bv: w.bv,
        sv: w.sv,
        stallCount: w.stallCount,
        star: isStar,
        broken: broken,
        broken_ts: brokenTs,
        atr: w.atr
      });
    }

    // Cap total walls to keep chart crisp (prefer active & highest USD)
    var maxWalls = [0, 18, 28, 40, 56, 75][s] || 28;
    if (kept.length > maxWalls) {
      kept.sort(function (a, b) {
        var sa = (a.broken ? 0.65 : 1) * a.usd;
        var sb = (b.broken ? 0.65 : 1) * b.usd;
        return sb - sa;
      });
      kept = kept.slice(0, maxWalls);
      kept.sort(function (a, b) { return a.t0 - b.t0; });
    }
    // Re-rank star walls on the final kept set (~38% gold mega-walls, ~62% green/pink normal walls)
    var finalUsd = kept.map(function (x) { return x.usd; }).sort(function (a, b) { return a - b; });
    var starCut = finalUsd.length ? finalUsd[Math.floor(finalUsd.length * 0.62)] : 0;
    for (var fi = 0; fi < kept.length; fi++) {
      var fw = kept[fi];
      fw.star = (fw.usd >= starCut && fw.usd > 0) || (fw.stallCount >= 3 && fw.usd >= starCut * 0.7);
    }

    signals = kept;
    updatePopMeta();
    expose();
  }

  function expose() {
    var active = 0, stars = 0;
    for (var i = 0; i < signals.length; i++) {
      if (!signals[i].broken) active++;
      if (signals[i].star) stars++;
    }
    window.__grokplus = {
      on: on,
      version: 6,
      mode: "wall-collision",
      sensitivity: sens(),
      confirmed: signals.length,
      active: active,
      stars: stars,
      signals: signals
    };
  }

  // ------------------------------------------------------------------ UI
  function updatePopMeta() {
    if (!pop) return;
    var el = pop.querySelector(".grokplus-pop-meta");
    if (!el) return;
    var act = 0, brk = 0;
    for (var i = 0; i < signals.length; i++) {
      if (signals[i].broken) brk++; else act++;
    }
    el.textContent = "Aktif duvar: " + act + " · Kırılan: " + brk + " (" + symbol() + ")";
  }

  function positionPop() {
    if (!pop || !button || pop.classList.contains("hidden")) return;
    var r = button.getBoundingClientRect();
    var left = Math.min(window.innerWidth - 265, Math.max(8, r.left));
    pop.style.left = left + "px";
    pop.style.top = (r.bottom + 6) + "px";
  }

  function ensureUi() {
    var tb = document.querySelector(".tb-features") || document.querySelector("header.toolbar");
    if (!tb) return;

    if (!button) {
      button = document.getElementById("grokplus-toggle");
      if (!button) {
        button = document.createElement("button");
        button.id = "grokplus-toggle";
        button.className = "btn grokplus-btn";
        button.textContent = "grok+";
        button.title = "grok+ · Fitil Ucu Emir Duvarı & Emilim Çarpışması (sağ tık: ayarlar)";
        tb.appendChild(button);
      } else {
        button.classList.add("grokplus-btn");
      }
      button.classList.toggle("active", on);

      button.addEventListener("click", function (ev) {
        ev.stopPropagation();
        on = !on;
        saveOn();
        button.classList.toggle("active", on);
        if (canvas) canvas.classList.toggle("hidden", !on);
        if (!on && tip) tip.classList.add("hidden");
        if (pop) pop.classList.toggle("hidden", !on);
        if (on) {
          positionPop();
          computeWalls(true);
          draw();
        } else {
          expose();
        }
      });
      button.addEventListener("contextmenu", function (ev) {
        ev.preventDefault();
        if (pop) {
          pop.classList.toggle("hidden");
          positionPop();
        }
      });
    }

    if (!pop) {
      pop = document.createElement("div");
      pop.id = "grokplus-pop";
      pop.className = "grokplus-pop hidden";
      pop.innerHTML =
        "<div class='grokplus-pop-row'><b>grok+ · Duvar Emilimi</b>" +
        "<button type='button' class='btn' data-gp-close style='padding:1px 6px;font-size:11px'>✕</button></div>" +
        "<div class='grokplus-pop-row'><span>Hassasiyet (1–5)</span>" +
        "<input type='range' min='1' max='5' step='1' value='" + sens() + "'>" +
        "<span class='grokplus-pop-val'>" + sens() + "</span></div>" +
        "<label class='grokplus-pop-row' style='cursor:pointer'><span>Kırılan duvarları gri kesikli göster</span>" +
        "<input type='checkbox' data-gp-broken " + (showBroken ? "checked" : "") + "></label>" +
        "<div class='grokplus-pop-leg'>" +
        "<span style='color:#48d597;font-weight:700'>■ ▲ $M</span> Alıcı emir duvarı (fitil ucu satış emilimi)<br>" +
        "<span style='color:#ec5a93;font-weight:700'>■ ▼ $M</span> Satıcı emir duvarı (fitil ucu alış emilimi)<br>" +
        "<span style='color:#f3c948;font-weight:700'>★⚡ $M</span> Güçlü / çoklu mum savunulan dev duvar<br>" +
        "<span style='color:#94a3b8'>- - -</span> Kırılmış eski duvar seviyesi" +
        "</div>" +
        "<div class='grokplus-pop-meta'>Hazır</div>";
      document.body.appendChild(pop);

      var rng = pop.querySelector("input[type='range']");
      var valEl = pop.querySelector(".grokplus-pop-val");
      rng.addEventListener("input", function () {
        var v = Number(rng.value);
        valEl.textContent = String(v);
        setSens(v);
        computeWalls(true);
        draw();
      });
      var cb = pop.querySelector("[data-gp-broken]");
      cb.addEventListener("change", function () {
        showBroken = !!cb.checked;
        saveBroken();
        draw();
      });
      pop.querySelector("[data-gp-close]").addEventListener("click", function () {
        pop.classList.add("hidden");
      });
      document.addEventListener("click", function (ev) {
        if (!pop || pop.classList.contains("hidden")) return;
        if (!pop.contains(ev.target) && ev.target !== button) pop.classList.add("hidden");
      });
    }

    if (!tip) {
      tip = document.createElement("div");
      tip.id = "grokplus-tip";
      tip.className = "grokplus-tip hidden";
      document.body.appendChild(tip);
    }

    var chartEl = document.getElementById("chart");
    if (chartEl && !canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "grokplus-canvas";
      canvas.className = "grokplus-canvas" + (on ? "" : " hidden");
      chartEl.appendChild(canvas);
    }
  }

  // ------------------------------------------------------------------ rendering
  function roundRect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function draw() {
    if (!on || !canvas) return;
    var of = window.orderflow;
    var chartEl = document.getElementById("chart");
    if (!of || !of.chart || !of.candleSeries || !chartEl) return;

    var w = chartEl.clientWidth, h = chartEl.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw; canvas.height = ph;
      canvas.style.width = w + "px"; canvas.style.height = h + "px";
      canvas.style.left = "0px"; canvas.style.top = "0px";
    }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    hitBoxes = [];

    if (!signals.length) return;

    var ts = of.chart.timeScale();
    var series = of.candleSeries;
    var rightEdge = w - 64;
    var placedPills = [];

    // Pass 1: Horizontal dashed lines (so boxes & pills draw cleanly on top)
    for (var i = 0; i < signals.length; i++) {
      var a = signals[i];
      if (a.broken && !showBroken) continue;
      var x0 = ts.timeToCoordinate(a.t0);
      var x1 = ts.timeToCoordinate(a.t1);
      if (x0 == null && x1 == null) continue;
      if (x0 == null) x0 = x1;
      if (x1 == null) x1 = x0;
      if (x1 < -30 || x0 > rightEdge + 10) continue;

      var yLine = series.priceToCoordinate(a.price);
      if (yLine == null || yLine < 6 || yLine > h - 18) continue;

      ctx.save();
      ctx.beginPath();
      ctx.setLineDash(a.broken ? [5, 5] : [6, 5]);
      ctx.lineWidth = a.broken ? 1.15 : (a.star ? 1.7 : 1.4);
      ctx.strokeStyle = a.broken ? C_BROKEN : (a.dir === "bull" ? C_BULL_LINE : C_BEAR_LINE);
      var lineStart = Math.max(0, x1 + 6);
      ctx.moveTo(lineStart, Math.round(yLine) + 0.5);
      ctx.lineTo(rightEdge, Math.round(yLine) + 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // Pass 2: Wick-tip collision boxes + rounded USD pills
    ctx.font = "700 11px Inter, system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "middle";

    for (var i = 0; i < signals.length; i++) {
      var a = signals[i];
      if (a.broken && !showBroken) continue;
      var x0 = ts.timeToCoordinate(a.t0);
      var x1 = ts.timeToCoordinate(a.t1);
      if (x0 == null && x1 == null) continue;
      if (x0 == null) x0 = x1;
      if (x1 == null) x1 = x0;
      if (x1 < -20 || x0 > rightEdge - 4) continue;

      var yLo = series.priceToCoordinate(a.pLow);
      var yHi = series.priceToCoordinate(a.pHigh);
      if (yLo == null || yHi == null) continue;
      var topY = Math.min(yLo, yHi), botY = Math.max(yLo, yHi);
      if (botY < 4 || topY > h - 16) continue;

      // Wick-tip box
      var bx = Math.min(x0, x1) - 6;
      var bw = Math.max(14, Math.abs(x1 - x0) + 12);
      var bh = Math.max(10, Math.min(26, botY - topY));
      var by = a.dir === "bull" ? (botY - bh) : topY;

      var boxStroke = a.star ? C_GOLD : (a.dir === "bull" ? C_BULL : C_BEAR);
      var boxFill = a.star ? C_GOLD_FILL : (a.dir === "bull" ? C_BULL_FILL : C_BEAR_FILL);
      ctx.save();
      if (a.broken) ctx.globalAlpha = 0.72;
      ctx.fillStyle = boxFill;
      ctx.strokeStyle = boxStroke;
      ctx.lineWidth = a.star ? 2.0 : 1.7;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, Math.round(bw), Math.round(bh));
      ctx.restore();

      // Pill badge
      var arrow = a.dir === "bull" ? "▲" : "▼";
      var usdTxt = fmtUsd(a.usd);
      var labelFull = a.star ? ("★ ⚡ " + arrow + " " + usdTxt) : (arrow + " " + usdTxt);
      var tw = ctx.measureText(labelFull).width;
      var pw2 = Math.ceil(tw + 14);
      var ph2 = 19;
      var px = Math.max(4, Math.min(rightEdge - pw2 - 4, (bx + bw * 0.5) - pw2 * 0.5));
      var py = a.dir === "bull" ? (by + bh + 7) : (by - ph2 - 7);

      // Anti-overlap staggering against previously placed pills
      for (var tries = 0; tries < 5; tries++) {
        var clash = false;
        for (var p = 0; p < placedPills.length; p++) {
          var o = placedPills[p];
          if (px < o.x + o.w + 4 && px + pw2 + 4 > o.x && py < o.y + o.h + 3 && py + ph2 + 3 > o.y) {
            clash = true; break;
          }
        }
        if (!clash) break;
        py += a.dir === "bull" ? (ph2 + 4) : -(ph2 + 4);
      }
      py = Math.max(6, Math.min(h - ph2 - 22, py));
      placedPills.push({ x: px, y: py, w: pw2, h: ph2 });

      var pillBg = a.star ? C_GOLD : (a.dir === "bull" ? C_BULL : C_BEAR);
      ctx.save();
      if (a.broken) ctx.globalAlpha = 0.85;
      roundRect(ctx, px, py, pw2, ph2, 4.5);
      ctx.fillStyle = pillBg;
      ctx.fill();

      var cy = py + ph2 * 0.5 + 0.5;
      var tx = px + 7;
      ctx.fillStyle = "#0b1118";
      if (a.star) {
        ctx.fillText("★", tx, cy);
        tx += ctx.measureText("★ ").width;
        ctx.fillStyle = C_BOLT;
        ctx.fillText("⚡", tx, cy);
        tx += ctx.measureText("⚡ ").width;
        ctx.fillStyle = "#0b1118";
        ctx.fillText(arrow + " " + usdTxt, tx, cy);
      } else {
        ctx.fillText(arrow + " " + usdTxt, tx, cy);
      }
      ctx.restore();

      hitBoxes.push({ x: px, y: py, w: pw2, h: ph2, sig: a });
      hitBoxes.push({ x: bx, y: by, w: bw, h: bh, sig: a });
    }
  }

  function buildTip(a) {
    var sideCls = a.star ? "gt-gold" : (a.dir === "bull" ? "gt-bull" : "gt-bear");
    var sideLbl = a.dir === "bull" ? "Alıcı Emir Duvarı (Fitil Emilimi)" : "Satıcı Emir Duvarı (Fitil Emilimi)";
    var badge = a.broken
      ? "<span class='gt-badge gt-brk'>Kırıldı</span>"
      : "<span class='gt-badge gt-hold'>Aktif Savunma</span>";
    var html =
      "<div class='gt-head'><span class='" + sideCls + "'>" + (a.star ? "★⚡ " : "") + sideLbl + "</span>" + badge + "</div>" +
      "<div class='gt-row'>Duvar Seviyesi: <b>" + fmtPrice(a.price) + "</b></div>" +
      "<div class='gt-row'>Emilen Çarpışma Hacmi: <b>" + fmtUsd(a.usd) + "</b></div>" +
      "<div class='gt-row'>Duvara Takılan Mum: <b>" + a.stallCount + " mum</b></div>" +
      "<div class='gt-row'>Durum: <b>" + (a.broken ? "Kapanışla kırıldı (gri kesikli)" : "Fiyat geçemedi — dönüş bölgesi") + "</b></div>";
    if (nearManualDrawing(a.price, a.atr || 50)) {
      html += "<div class='gt-draw'>Kendi çizdiğin kutu / seviye yakınında</div>";
    }
    return html;
  }

  function onMove(ev) {
    if (!on || !tip) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var r = chartEl.getBoundingClientRect();
    var x = ev.clientX - r.left, y = ev.clientY - r.top;
    var hit = null;
    for (var i = hitBoxes.length - 1; i >= 0; i--) {
      var b = hitBoxes[i];
      if (x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4) {
        hit = b.sig; break;
      }
    }
    if (!hit) { tip.classList.add("hidden"); return; }
    tip.innerHTML = buildTip(hit);
    tip.style.left = Math.max(8, Math.min(window.innerWidth - 330, ev.clientX + 14)) + "px";
    tip.style.top = Math.max(8, Math.min(window.innerHeight - 155, ev.clientY + 14)) + "px";
    tip.classList.remove("hidden");
  }

  function loop() {
    if (on) {
      computeWalls(false);
      draw();
    }
    requestAnimationFrame(loop);
  }

  function boot() {
    ensureUi();
    var chartEl = document.getElementById("chart");
    if (chartEl) {
      chartEl.addEventListener("mousemove", onMove);
      chartEl.addEventListener("mouseleave", function () { if (tip) tip.classList.add("hidden"); });
    }
    window.addEventListener("resize", positionPop);
    expose();
    requestAnimationFrame(loop);
    setInterval(function () { if (on) computeWalls(false); }, 1500);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
