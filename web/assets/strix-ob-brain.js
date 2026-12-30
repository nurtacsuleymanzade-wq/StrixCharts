/* StrixCharts · Order Book "Yorum Beyni" (wall interpreter & threshold signals, v2)
 *
 * Extends the floating Order Book panel with:
 *   - Per-wall size in base asset, ~USD, and × median (e.g. "7,74 BTC · ~380k$ · 15× medyan")
 *   - Per-wall absorption speed (BTC/sn eaten, % gone in last 5-10 s) + refill count,
 *     fed in real time by the Big Trade websocket stream when active (REST fallback otherwise)
 *   - Explicit threshold-based paper signals ("LONG sinyali · güven: orta" / "SHORT sinyali · güven: düşük")
 *     with entry, stop, target, triggering values, and one-line sebep-sonuç mechanism;
 *     always labeled "kâğıt üzerinde"
 *   - Measured-only evidence next to every signal/label from ./assets/strix-ob-rulebook.json:
 *     NO guessed probabilities. A % is shown ONLY when measured.hit_rate, measured.n (>0),
 *     and measured.control are all populated. Evidence is "kanıtlı" only if n>=100 and
 *     statistically significant vs control after fees, else "zayıf" or "veri birikiyor".
 */
(function () {
  "use strict";

  var RULEBOOK_URL = "./assets/strix-ob-rulebook.json?v=3";
  var DEFAULT_RULEBOOK = {
    version: 2,
    evidencePolicy: { minProvenN: 100, minWeakN: 10, minZScore: 1.96, defaultFeeEdge: 0.002 },
    labels: {
      bluff: { label: "Sahte duvar (blöf)", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } },
      absorption: { label: "Emilim (absorpsiyon)", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } },
      broken: { label: "Savunma kırıldı", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } },
      holding: { label: "Duvar tutuyor", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } }
    },
    setups: {
      absorption_long: {
        direction: "LONG", label: "Emilim LONG",
        mechanism: "Büyük alıcı agresif satışı emiyor, satıcılar sıkışıyor, stoplar yukarı yakıt.",
        thresholds: { minMedianMult: 10, highMedianMult: 15, lowMedianMult: 6, minBtc: 5, highBtc: 10, lowBtc: 3, minTradedFrac: 0.30, maxRefillSec: 10, minRefillsForHigh: 2 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      },
      absorption_short: {
        direction: "SHORT", label: "Emilim SHORT",
        mechanism: "Büyük satıcı agresif alışı emiyor, alıcılar sıkışıyor, stoplar aşağı yakıt.",
        thresholds: { minMedianMult: 10, highMedianMult: 15, lowMedianMult: 6, minBtc: 5, highBtc: 10, lowBtc: 3, minTradedFrac: 0.30, maxRefillSec: 10, minRefillsForHigh: 2 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      },
      broken_long: {
        direction: "LONG", label: "Kırılım LONG",
        mechanism: "Satış duvarı yenilenmeden yendi, üstteki short stopları tetiklenip yukarı ivme açıyor.",
        thresholds: { minMedianMult: 8, highMedianMult: 14, lowMedianMult: 5, minBtc: 4, highBtc: 9, lowBtc: 2.5, minTradedFrac: 0.40, maxRemainFrac: 0.30 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      },
      broken_short: {
        direction: "SHORT", label: "Kırılım SHORT",
        mechanism: "Alış duvarı yenilenmeden yendi, alttaki long stopları tetiklenip aşağı ivme açıyor.",
        thresholds: { minMedianMult: 8, highMedianMult: 14, lowMedianMult: 5, minBtc: 4, highBtc: 9, lowBtc: 2.5, minTradedFrac: 0.40, maxRemainFrac: 0.30 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      },
      bluff_long: {
        direction: "LONG", label: "Blöf LONG",
        mechanism: "Sahte satış duvarı çekildi; üstteki yapay baskı kalkınca fiyat yukarı rahatlıyor.",
        thresholds: { minMedianMult: 8, highMedianMult: 14, lowMedianMult: 5, minBtc: 4, highBtc: 9, lowBtc: 2.5, maxRemainFrac: 0.35, maxTradedFrac: 0.25, minAgeMs: 8000 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      },
      bluff_short: {
        direction: "SHORT", label: "Blöf SHORT",
        mechanism: "Sahte alış duvarı çekildi; alttaki yapay destek kalkınca fiyat aşağı sarkıyor.",
        thresholds: { minMedianMult: 8, highMedianMult: 14, lowMedianMult: 5, minBtc: 4, highBtc: 9, lowBtc: 2.5, maxRemainFrac: 0.35, maxTradedFrac: 0.25, minAgeMs: 8000 },
        measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" }
      }
    },
    thresholds: {
      wallQuantile: 0.90, wallQuantileMult: 4.0, wallMinBtc: 3.0, clusterUsd: 2.0, trackRangePct: 0.45,
      approachPct: 0.06, engageUsd: 1.5, minWallAgeMs: 8000, pullFrac: 0.35, pullMaxTradedFrac: 0.25,
      absorbMinTradedFrac: 0.15, absorbHoldFrac: 0.45, refillDropFrac: 0.70, refillRecoverFrac: 0.85,
      breakRemainFrac: 0.30, breakThroughUsd: 3.0, resolveAfterMs: 90000, forgetAfterMs: 20000,
      eventKeepMs: 600000, panelCooldownMs: 20000, asistanCooldownMs: 60000, asistanMaxAgeMs: 300000,
      maxWallsPerSide: 3, brokenMinTradedFrac: 0.30, eatWindowSec: 8
    }
  };
  var rulebook = DEFAULT_RULEBOOK;

  function T(k) {
    var t = rulebook.thresholds || {};
    var d = DEFAULT_RULEBOOK.thresholds;
    var v = Number(t[k]);
    return isFinite(v) ? v : d[k];
  }
  function loadRulebook() {
    return fetch(RULEBOOK_URL, { cache: "no-cache" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.labels) {
        rulebook = j;
        rulebook.thresholds = Object.assign({}, DEFAULT_RULEBOOK.thresholds, j.thresholds || {});
        rulebook.setups = Object.assign({}, DEFAULT_RULEBOOK.setups, j.setups || {});
        rulebook.evidencePolicy = Object.assign({}, DEFAULT_RULEBOOK.evidencePolicy, j.evidencePolicy || {});
      }
    }).catch(function () {});
  }

  // Measured-only evidence formatter: NO guessed probabilities.
  // Shows a % ONLY when hit_rate AND n (>0) AND control are all valid numbers.
  function normFrac(v) {
    if (v === null || v === undefined || v === "") return NaN;
    var n = Number(v);
    if (!isFinite(n)) return NaN;
    return n > 1 ? n / 100 : n;
  }
  function evidenceInfo(entry) {
    var m = (entry && entry.measured) || {};
    var n = Number(m.n);
    if (!isFinite(n) || n < 0) n = 0;
    var hr = normFrac(m.hit_rate);
    var ctrl = normFrac(m.control);
    var pol = rulebook.evidencePolicy || DEFAULT_RULEBOOK.evidencePolicy;
    var hasAll = isFinite(hr) && isFinite(ctrl) && n > 0;
    if (!hasAll) {
      return {
        measured: false, n: Math.round(n), hitRatePct: null, controlPct: null,
        level: "veri birikiyor",
        text: "veri birikiyor (n=" + Math.round(n) + ")"
      };
    }
    var feeEdge = isFinite(Number(m.fee_bps)) ? Number(m.fee_bps) / 10000 : (Number(pol.defaultFeeEdge) || 0.002);
    var netHr = hr - feeEdge;
    var se = Math.sqrt(Math.max(1e-9, ctrl * (1 - ctrl) / n));
    var z = (netHr - ctrl) / se;
    var sig = netHr > ctrl && z >= (Number(pol.minZScore) || 1.96);
    var level = (n >= (Number(pol.minProvenN) || 100) && sig) ? "kanıtlı"
      : (n >= (Number(pol.minWeakN) || 10) ? "zayıf" : "veri birikiyor");
    if (m.level === "kanıtlı" && !(n >= (Number(pol.minProvenN) || 100) && sig)) {
      // guard: never mark kanıtlı unless n>=100 and significant vs control after fees
      level = n >= (Number(pol.minWeakN) || 10) ? "zayıf" : "veri birikiyor";
    }
    var hrPct = Math.round(hr * 100);
    var ctrlPct = Math.round(ctrl * 100);
    return {
      measured: true, n: Math.round(n), hitRatePct: hrPct, controlPct: ctrlPct,
      level: level,
      text: "ölçülen %" + hrPct + " · kontrol %" + ctrlPct + " · n=" + Math.round(n) + " · " + level
    };
  }
  function labelEvidence(kind) {
    var L = (rulebook.labels && rulebook.labels[kind]) || DEFAULT_RULEBOOK.labels[kind] || {};
    return evidenceInfo(L);
  }
  function setupDef(setupKey) {
    return (rulebook.setups && rulebook.setups[setupKey]) || DEFAULT_RULEBOOK.setups[setupKey] || null;
  }
  function labelOf(kind) {
    var L = (rulebook.labels && rulebook.labels[kind]) || DEFAULT_RULEBOOK.labels[kind] || {};
    return L.label || kind;
  }

  // ------------------------------------------------------------------ helpers
  function getSymbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value.toUpperCase();
    return (new URLSearchParams(location.search).get("symbol") || "BTCUSDT").toUpperCase();
  }
  function baseAsset(sym) { return sym.replace(/USDT$|BUSD$|USDC$|USD$/i, "") || ""; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function fmtP(v) {
    if (!isFinite(v)) return "—";
    var dec = v >= 1000 ? 1 : (v >= 1 ? 2 : 5);
    return v.toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }
  function fmtQ(q) {
    if (!isFinite(q)) return "—";
    var a = Math.abs(q);
    if (a >= 1000) return q.toLocaleString("tr-TR", { maximumFractionDigits: 0 });
    if (a >= 100) return q.toLocaleString("tr-TR", { maximumFractionDigits: 1 });
    if (a >= 1) return q.toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    return q.toLocaleString("tr-TR", { maximumFractionDigits: 3 });
  }
  function fmtUsdShort(v) {
    if (!isFinite(v) || v <= 0) return "~0$";
    if (v >= 1e9) return "~" + (v / 1e9).toFixed(2).replace(".", ",") + "B$";
    if (v >= 1e6) return "~" + (v / 1e6).toFixed(2).replace(".", ",") + "M$";
    if (v >= 1e3) return "~" + Math.round(v / 1e3) + "k$";
    return "~" + Math.round(v) + "$";
  }
  function fmtWallSize(qty, price, medianMult, unit) {
    var parts = [fmtQ(qty) + " " + unit, fmtUsdShort(qty * price)];
    if (isFinite(medianMult) && medianMult > 0) parts.push(Math.round(medianMult) + "× medyan");
    return parts.join(" · ");
  }
  function clock(ts) { return new Date(ts + 3 * 3600 * 1000).toISOString().slice(11, 16); }
  function quantile(arr, q) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(s.length * q))];
  }

  // ------------------------------------------------------------------ state
  var S = {
    sym: "",
    active: false,
    walls: {},
    events: [],
    trades: [],          // {id, t, p, q, sell, ws}
    lastTradeId: 0,
    lastWsTradeTs: 0,
    book: null,
    mid: 0,
    bestBid: 0,
    bestAsk: 0,
    bidMedian: 0,
    askMedian: 0,
    bidShare: 50,
    depthTimer: null,
    tradeTimer: null,
    depthOk: false,
    tradeOk: false,
    lastDepthTs: 0,
    samples: 0,
    apLastPush: 0,
    apLastSig: "",
    apLines: [],
    panelSig: "",
    errors: 0
  };

  function resetFor(sym) {
    S.sym = sym;
    S.walls = {};
    S.events = [];
    S.trades = [];
    S.lastTradeId = 0;
    S.lastWsTradeTs = 0;
    S.book = null;
    S.mid = 0;
    S.bidMedian = 0;
    S.askMedian = 0;
    S.samples = 0;
    S.apLastSig = "";
    S.apLines = [];
    S.panelSig = "";
  }

  function obPanelOpen() {
    var p = document.getElementById("stx-ob-panel");
    return !!(p && !p.classList.contains("hidden"));
  }
  function apOpen() {
    var c = document.getElementById("stx-ap-card");
    return !!(c && !c.classList.contains("hidden"));
  }

  // Live trade stream hook (called by Big Trade websocket when active)
  function ingestTrade(tr) {
    if (!S.active || !tr) return;
    if (tr.sym && tr.sym !== S.sym) return;
    var t = Number(tr.t), p = Number(tr.p), q = Number(tr.q);
    if (!isFinite(t) || !isFinite(p) || !(q > 0)) return;
    S.trades.push({ id: 0, t: t, p: p, q: q, sell: !tr.buy, ws: true });
    S.lastWsTradeTs = Date.now();
    S.tradeOk = true;
    if (S.trades.length > 60000) S.trades.splice(0, S.trades.length - 60000);
  }

  // ------------------------------------------------------------------ data
  async function pollDepth() {
    var sym = getSymbol();
    if (sym !== S.sym) resetFor(sym);
    try {
      var r = await fetch("https://fapi.binance.com/fapi/v1/depth?symbol=" + encodeURIComponent(sym) + "&limit=1000");
      if (!r.ok) { S.errors++; return; }
      var d = await r.json();
      if (getSymbol() !== sym) return;
      var bids = (d.bids || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }).filter(function (x) { return x[1] > 0; });
      var asks = (d.asks || []).map(function (x) { return [parseFloat(x[0]), parseFloat(x[1])]; }).filter(function (x) { return x[1] > 0; });
      if (!bids.length || !asks.length) return;
      S.depthOk = true;
      analyze(sym, bids, asks, Date.now());
    } catch (e) { S.errors++; }
  }
  async function pollTrades() {
    var sym = getSymbol();
    if (sym !== S.sym) return;
    // When Big Trade WS is actively feeding us trades, skip redundant REST trade polling
    if (Date.now() - S.lastWsTradeTs < 4000) {
      var cut0 = Date.now() - 15 * 60000;
      while (S.trades.length && S.trades[0].t < cut0) S.trades.shift();
      return;
    }
    try {
      var url = "https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + encodeURIComponent(sym) + "&limit=1000";
      if (S.lastTradeId) url += "&fromId=" + (S.lastTradeId + 1);
      var r = await fetch(url);
      if (!r.ok) {
        if (r.status === 400) S.lastTradeId = 0;
        return;
      }
      var arr = await r.json();
      if (getSymbol() !== sym || !Array.isArray(arr)) return;
      for (var i = 0; i < arr.length; i++) {
        var a = arr[i];
        var id = Number(a.a);
        if (id <= S.lastTradeId) continue;
        S.lastTradeId = id;
        S.trades.push({ id: id, t: Number(a.T), p: parseFloat(a.p), q: parseFloat(a.q), sell: !!a.m, ws: false });
      }
      var cut = Date.now() - 15 * 60000;
      while (S.trades.length && S.trades[0].t < cut) S.trades.shift();
      if (S.trades.length > 60000) S.trades.splice(0, S.trades.length - 60000);
      S.tradeOk = true;
    } catch (e) { S.errors++; }
  }

  function tradedInto(w, t0, tol) {
    var sum = 0, ext = null;
    for (var i = S.trades.length - 1; i >= 0; i--) {
      var tr = S.trades[i];
      if (tr.t < t0) break;
      if (w.side === "bid") {
        if (tr.sell && tr.p <= w.price + tol) sum += tr.q;
        if (ext === null || tr.p < ext) ext = tr.p;
      } else {
        if (!tr.sell && tr.p >= w.price - tol) sum += tr.q;
        if (ext === null || tr.p > ext) ext = tr.p;
      }
    }
    return { qty: sum, extreme: ext };
  }
  function extremeTradeSince(t0, side) {
    var ext = null;
    for (var i = S.trades.length - 1; i >= 0; i--) {
      var tr = S.trades[i];
      if (tr.t < t0) break;
      if (ext === null) ext = tr.p;
      else if (side === "bid") ext = Math.min(ext, tr.p);
      else ext = Math.max(ext, tr.p);
    }
    return ext;
  }

  // Per-wall absorption speed (BTC/s eaten + % disappeared in last 5-10 s)
  function computeEatSpeed(w, now, tol) {
    var winSec = Math.max(5, Math.min(10, T("eatWindowSec") || 8));
    var t0 = now - winSec * 1000;
    var recent = tradedInto(w, t0, tol).qty;
    w.eatRate = recent / winSec;
    // compare current wall size to size 5-10s ago from w.hist
    var refQty = null;
    for (var i = w.hist.length - 1; i >= 0; i--) {
      var dt = now - w.hist[i].t;
      if (dt >= 5000 && dt <= 12000) { refQty = w.hist[i].q; break; }
    }
    if (refQty === null && w.hist.length >= 2) {
      var oldest = w.hist[0];
      if (now - oldest.t >= 4000) refQty = oldest.q;
    }
    if (refQty && refQty > 0) {
      var gone = Math.max(0, (refQty - w.curQty) / refQty * 100);
      w.gonePctRecent = Math.min(100, Math.round(gone));
    } else {
      w.gonePctRecent = 0;
    }
    w.eatWindowSec = winSec;
  }

  // ------------------------------------------------------------------ wall detection
  function findWalls(levels, side, mid, rangeLo, rangeHi) {
    var inRange = levels.filter(function (x) {
      return side === "bid" ? (x[0] >= rangeLo && x[0] <= mid) : (x[0] <= rangeHi && x[0] >= mid);
    });
    var sizes = inRange.map(function (x) { return x[1]; });
    var q = quantile(sizes, T("wallQuantile"));
    var thr = Math.max(q * T("wallQuantileMult"), T("wallMinBtc"));
    var cw = T("clusterUsd");
    // Apples-to-apples median: bucket levels by 2*clusterUsd (same width as a wall cluster)
    var bucketStep = Math.max(cw * 2, mid * 0.00004);
    var buckets = {};
    inRange.forEach(function (x) {
      var bk = Math.floor(x[0] / bucketStep);
      buckets[bk] = (buckets[bk] || 0) + x[1];
    });
    var bVals = Object.keys(buckets).map(function (k) { return buckets[k]; });
    var med = quantile(bVals.length ? bVals : sizes, 0.50);
    var seeds = inRange.filter(function (x) { return x[1] >= thr; }).sort(function (a, b) { return b[1] - a[1]; });
    var walls = [];
    seeds.forEach(function (sd) {
      if (walls.some(function (w) { return Math.abs(w.price - sd[0]) <= cw * 2; })) return;
      var qty = 0;
      inRange.forEach(function (x) { if (Math.abs(x[0] - sd[0]) <= cw) qty += x[1]; });
      walls.push({
        side: side, price: sd[0], qty: qty,
        mult: q > 0 ? sd[1] / q : 0,
        medianMult: med > 0 ? qty / med : 0
      });
    });
    walls.sort(function (a, b) { return b.qty - a.qty; });
    return { thr: thr, median: med, walls: walls.slice(0, T("maxWallsPerSide")) };
  }

  function sizeAround(w) {
    if (!S.book) return null;
    var lv = w.side === "bid" ? S.book.bids : S.book.asks;
    var cw = T("clusterUsd"), sum = 0;
    for (var i = 0; i < lv.length; i++) if (Math.abs(lv[i][0] - w.price) <= cw) sum += lv[i][1];
    return sum;
  }

  function wallKey(side, price) { return side + ":" + price.toFixed(2); }

  function analyze(sym, bids, asks, now) {
    var bestBid = bids[0][0], bestAsk = asks[0][0];
    if (!(bestBid > 0) || !(bestAsk > 0)) return;
    var mid = (bestBid + bestAsk) / 2;
    S.book = { bids: bids, asks: asks };
    S.mid = mid; S.bestBid = bestBid; S.bestAsk = bestAsk; S.lastDepthTs = now; S.samples++;
    var range = T("trackRangePct") / 100;
    var lo = mid * (1 - range), hi = mid * (1 + range);
    var coverLo = bids[bids.length - 1][0], coverHi = asks[asks.length - 1][0];

    var bSum = 0, aSum = 0;
    bids.forEach(function (x) { if (x[0] >= mid * 0.997) bSum += x[1]; });
    asks.forEach(function (x) { if (x[0] <= mid * 1.003) aSum += x[1]; });
    S.bidShare = (bSum + aSum) > 0 ? bSum / (bSum + aSum) * 100 : 50;

    var fb = findWalls(bids, "bid", mid, Math.max(lo, coverLo), hi);
    var fa = findWalls(asks, "ask", mid, lo, Math.min(hi, coverHi));
    S.bidMedian = fb.median;
    S.askMedian = fa.median;
    var cur = {};
    fb.walls.concat(fa.walls).forEach(function (w) {
      var key = null;
      Object.keys(S.walls).forEach(function (k) {
        var tw = S.walls[k];
        if (!key && tw.side === w.side && !tw.done && Math.abs(tw.price - w.price) <= T("clusterUsd")) key = k;
      });
      if (!key) {
        var near = Object.keys(S.walls).some(function (k) {
          var tw = S.walls[k];
          if (tw.done && now - tw.resolvedAt > 90000) return false;
          return tw.side === w.side && Math.abs(tw.price - w.price) <= T("clusterUsd") * 3;
        });
        if (near) return;
        key = wallKey(w.side, w.price);
      }
      if (!cur[key] || cur[key].qty < w.qty) cur[key] = w;
    });

    var tol = T("clusterUsd");
    Object.keys(cur).forEach(function (k) {
      var c = cur[k];
      var w = S.walls[k];
      if (!w) {
        w = S.walls[k] = {
          key: k, side: c.side, price: c.price, firstSeen: now, lastSeen: now, samples: 0,
          peakQty: c.qty, curQty: c.qty, mult: c.mult, medianMult: c.medianMult, peakMedianMult: c.medianMult,
          hist: [], state: "watching", engagedAt: 0, approachAt: 0, sizeBefore: c.qty,
          traded: 0, refills: 0, fastRefills: 0, dipped: false, dippedAt: 0, minQtyEngaged: c.qty,
          eatRate: 0, gonePctRecent: 0, eatWindowSec: T("eatWindowSec") || 8,
          resolvedAt: 0, done: false, outcome: "", signal: null, lastCommentTs: 0
        };
      }
      w.lastSeen = now;
      w.samples++;
      w.curQty = c.qty;
      w.mult = c.mult;
      w.medianMult = c.medianMult;
      if (!w.engagedAt) {
        w.peakQty = Math.max(w.peakQty, c.qty);
        w.peakMedianMult = Math.max(w.peakMedianMult || 0, c.medianMult || 0);
        w.sizeBefore = w.peakQty;
      }
      w.hist.push({ t: now, q: c.qty });
      if (w.hist.length > 120) w.hist.shift();
    });

    Object.keys(S.walls).forEach(function (k) {
      var w = S.walls[k];
      if (cur[k] || w.done) return;
      var covered = w.side === "bid" ? (w.price >= coverLo && w.price <= bestBid + tol) : (w.price <= coverHi && w.price >= bestAsk - tol);
      var crossed = (w.side === "bid" && bestBid < w.price - tol) || (w.side === "ask" && bestAsk > w.price + tol);
      if (!covered && !crossed) return;
      var left = crossed ? 0 : sizeAround(w);
      w.curQty = left === null ? 0 : left;
      var sideMed = w.side === "bid" ? S.bidMedian : S.askMedian;
      if (sideMed > 0) w.medianMult = w.curQty / sideMed;
      if (w.curQty > T("pullFrac") * w.peakQty) w.lastSeen = now;
      w.hist.push({ t: now, q: w.curQty });
    });

    Object.keys(S.walls).forEach(function (k) {
      var w = S.walls[k];
      if (w.done) {
        if (now - w.resolvedAt > T("eventKeepMs")) delete S.walls[k];
        return;
      }
      computeEatSpeed(w, now, tol);
      var distUsd = w.side === "bid" ? (bestBid - w.price) : (w.price - bestAsk);
      var distPct = distUsd / mid * 100;
      w.distPct = distPct;
      w.distUsd = distUsd;
      var crossed = distUsd < -tol;
      var engaged = distUsd <= T("engageUsd") || crossed;

      if (!w.approachAt && distPct <= T("approachPct")) w.approachAt = now;

      if (engaged && !w.engagedAt) {
        w.engagedAt = now;
        var pre = w.hist.filter(function (h) { return h.t >= now - 60000 && h.t < now; }).map(function (h) { return h.q; });
        w.sizeBefore = Math.max(w.peakQty * 0.5, pre.length ? Math.max.apply(null, pre) : w.peakQty, w.curQty);
        w.minQtyEngaged = w.curQty;
      }

      if (w.engagedAt) {
        var ti = tradedInto(w, w.engagedAt - 1500, tol);
        w.traded = ti.qty;
        if (w.curQty < T("refillDropFrac") * w.sizeBefore) {
          if (!w.dipped) { w.dipped = true; w.dippedAt = now; }
        } else if (w.dipped && w.curQty >= T("refillRecoverFrac") * w.sizeBefore) {
          w.refills++;
          if (w.dippedAt && (now - w.dippedAt) <= 10000) w.fastRefills = (w.fastRefills || 0) + 1;
          w.dipped = false;
          w.dippedAt = 0;
        }
        w.minQtyEngaged = Math.min(w.minQtyEngaged, w.curQty);
        var ext = extremeTradeSince(w.engagedAt - 1500, w.side);
        var through = ext !== null && (w.side === "bid" ? ext < w.price - T("breakThroughUsd") : ext > w.price + T("breakThroughUsd"));
        var heldMs = now - w.engagedAt;
        if ((through || crossed) && w.curQty <= T("breakRemainFrac") * w.sizeBefore && w.refills === 0 &&
            w.traded >= T("brokenMinTradedFrac") * w.sizeBefore) {
          resolve(w, "broken", now);
        } else if (crossed && w.curQty <= T("breakRemainFrac") * w.sizeBefore && w.refills === 0 &&
                   now - w.engagedAt > 20000) {
          w.peakQty = w.sizeBefore;
          resolve(w, "bluff", now);
        } else if (heldMs >= 6000 && !through && !crossed &&
                   w.traded >= T("absorbMinTradedFrac") * w.sizeBefore &&
                   (w.refills >= 1 || w.curQty >= T("absorbHoldFrac") * w.sizeBefore)) {
          if (w.outcome !== "absorption") resolve(w, "absorption", now, true);
          else if (now - w.lastCommentTs > 120000) { w.lastCommentTs = now; pushEvent(w, "absorption", now, true); }
        } else if (heldMs >= 8000 && !through && !crossed && w.curQty >= T("absorbHoldFrac") * w.sizeBefore) {
          if (w.outcome !== "holding" && w.outcome !== "absorption") resolve(w, "holding", now, true);
        }
        if (w.resolvedAt && !w.done && now - w.engagedAt > T("resolveAfterMs") && distPct > T("approachPct")) {
          w.done = true;
        }
      } else {
        var age = now - w.firstSeen;
        if (age >= T("minWallAgeMs") && w.samples >= 3 && w.curQty <= T("pullFrac") * w.peakQty) {
          var t0 = w.hist.length ? w.hist[Math.max(0, w.hist.length - 6)].t : w.firstSeen;
          var tt = tradedInto(w, t0, tol).qty;
          if (tt <= T("pullMaxTradedFrac") * (w.peakQty - w.curQty)) {
            w.pulledAt = now;
            resolve(w, "bluff", now);
          } else if (w.curQty <= 0.1 * w.peakQty && now - w.lastSeen > 6000) {
            w.done = true; w.resolvedAt = now;
          }
        }
        if (!cur[k] && now - w.lastSeen > T("forgetAfterMs")) delete S.walls[k];
        if (w.side === "bid" ? w.price < lo : w.price > hi) { if (now - w.lastSeen > T("forgetAfterMs")) delete S.walls[k]; }
      }
    });

    renderPanel(true);
    renderAsistan();
  }

  function resolve(w, kind, now, keepTracking) {
    w.outcome = kind;
    w.resolvedAt = now;
    w.lastCommentTs = now;
    w.signal = evaluateSignal(w, kind);
    if (!keepTracking) w.done = true;
    if (kind === "absorption" || kind === "holding") w.state = kind; else w.state = "done";
    pushEvent(w, kind, now, false);
  }

  function pushEvent(w, kind, now, update) {
    var c = buildOutcomeComment(w, kind, now);
    S.events.unshift({ ts: now, key: w.key, kind: kind, price: w.price, side: w.side, comment: c, signal: c.signal, update: !!update });
    if (S.events.length > 12) S.events.length = 12;
  }

  // ------------------------------------------------------------------ levels & signal evaluation
  function nextLevelBeyond(w) {
    var best = null;
    Object.keys(S.walls).forEach(function (k) {
      var o = S.walls[k];
      if (o === w || o.done || o.side !== w.side) return;
      var beyond = w.side === "bid" ? o.price < w.price - T("clusterUsd") : o.price > w.price + T("clusterUsd");
      if (!beyond) return;
      if (!best || Math.abs(o.price - w.price) < Math.abs(best.price - w.price)) best = o;
    });
    if (best) return best.price;
    var step = w.price >= 10000 ? 50 : (w.price >= 1000 ? 10 : (w.price >= 100 ? 1 : w.price * 0.002));
    if (w.side === "bid") return Math.floor((w.price - step * 0.2) / step) * step;
    return Math.ceil((w.price + step * 0.2) / step) * step;
  }
  function targetBeyond(w) {
    var best = null;
    var opp = w.side === "bid" ? "ask" : "bid";
    Object.keys(S.walls).forEach(function (k) {
      var o = S.walls[k];
      if (o.done || o.side !== opp) return;
      if (!best || Math.abs(o.price - S.mid) < Math.abs(best.price - S.mid)) best = o;
    });
    if (best) return best.price;
    return w.side === "bid" ? S.mid * 1.0015 : S.mid * 0.9985;
  }
  function buffer(w) { return Math.max(T("breakThroughUsd"), w.price * 0.00008); }

  // Explicit threshold-based signal evaluator (LONG / SHORT, confidence from thresholds/thickness, never fake %)
  function evaluateSignal(w, kind) {
    var setupKey = "";
    if (kind === "absorption" || kind === "holding") setupKey = w.side === "bid" ? "absorption_long" : "absorption_short";
    else if (kind === "broken") setupKey = w.side === "ask" ? "broken_long" : "broken_short";
    else if (kind === "bluff") setupKey = w.side === "ask" ? "bluff_long" : "bluff_short";
    else return null;

    var def = setupDef(setupKey);
    if (!def) return null;
    var th = def.thresholds || {};
    var unit = baseAsset(S.sym);
    var refQty = Math.max(w.sizeBefore || 0, w.peakQty || 0, w.curQty || 0);
    var mm = Math.max(w.peakMedianMult || 0, w.medianMult || 0);
    var eatenPct = refQty > 0 ? Math.min(200, Math.round((w.traded || 0) / refQty * 100)) : 0;
    var refills = w.refills || 0;
    var fastRefills = w.fastRefills || 0;

    // Confidence strictly from rulebook thresholds & wall thickness
    var conf = "düşük";
    if (kind === "absorption") {
      var hasMin = mm >= (th.minMedianMult || 10) && refQty >= (th.minBtc || 5) && eatenPct >= Math.round((th.minTradedFrac || 0.30) * 100);
      var hasHigh = mm >= (th.highMedianMult || 15) && refQty >= (th.highBtc || 10) && eatenPct >= Math.round((th.minTradedFrac || 0.30) * 100) && (fastRefills >= 1 || refills >= (th.minRefillsForHigh || 2));
      if (hasHigh) conf = "yüksek";
      else if (hasMin && (fastRefills >= 1 || refills >= 1 || w.curQty >= T("absorbHoldFrac") * refQty)) conf = "orta";
      else conf = "düşük";
    } else if (kind === "holding") {
      conf = (mm >= (th.minMedianMult || 10) && refQty >= (th.minBtc || 5)) ? "düşük" : "düşük";
    } else if (kind === "broken") {
      if (mm >= (th.highMedianMult || 14) && refQty >= (th.highBtc || 9) && eatenPct >= Math.round((th.minTradedFrac || 0.40) * 100)) conf = "yüksek";
      else if (mm >= (th.minMedianMult || 8) && refQty >= (th.minBtc || 4) && eatenPct >= Math.round((th.minTradedFrac || 0.40) * 100)) conf = "orta";
      else conf = "düşük";
    } else if (kind === "bluff") {
      if (mm >= (th.highMedianMult || 14) && refQty >= (th.highBtc || 9)) conf = "orta";
      else conf = "düşük";
    }

    var buf = buffer(w);
    var next = nextLevelBeyond(w);
    var tgt = targetBeyond(w);
    var dir = def.direction;
    var entry = "", stop = "", target = "";
    if (kind === "absorption" || kind === "holding") {
      if (dir === "LONG") {
        entry = fmtP(w.price) + " – " + fmtP(w.price + buf * 2);
        stop = fmtP(w.price - buf * 2) + " altı";
        target = fmtP(tgt);
      } else {
        entry = fmtP(w.price - buf * 2) + " – " + fmtP(w.price);
        stop = fmtP(w.price + buf * 2) + " üstü";
        target = fmtP(tgt);
      }
    } else if (kind === "broken") {
      if (dir === "LONG") {
        entry = fmtP(w.price + buf) + " üstü";
        stop = fmtP(w.price - buf * 2) + " altı";
        target = fmtP(next);
      } else {
        entry = fmtP(w.price - buf) + " altı";
        stop = fmtP(w.price + buf * 2) + " üstü";
        target = fmtP(next);
      }
    } else if (kind === "bluff") {
      if (dir === "LONG") {
        entry = fmtP(S.mid || w.price) + " → " + fmtP(w.price);
        stop = fmtP((S.mid || w.price) * 0.9985) + " altı";
        target = fmtP(next);
      } else {
        entry = fmtP(S.mid || w.price) + " → " + fmtP(w.price);
        stop = fmtP((S.mid || w.price) * 1.0015) + " üstü";
        target = fmtP(next);
      }
    }

    var trigParts = [fmtWallSize(refQty, w.price, mm, unit)];
    if (kind === "bluff") trigParts.push("kalan " + fmtQ(w.curQty) + " " + unit);
    else trigParts.push("%" + eatenPct + " yendi");
    if (refills > 0) trigParts.push(refills + " dolum" + (fastRefills > 0 ? " (≤10 sn)" : ""));
    if (w.eatRate > 0.01) trigParts.push(fmtQ(w.eatRate) + " " + unit + "/sn");

    var ev = evidenceInfo(def);
    return {
      setupKey: setupKey,
      direction: dir,
      confidence: conf,
      headline: dir + " sinyali · güven: " + conf,
      paperTag: "kâğıt üzerinde",
      entry: entry,
      stop: stop,
      target: target,
      mechanism: def.mechanism || "",
      triggerValues: trigParts.join(" · "),
      evidence: ev
    };
  }

  function statsText(w) {
    var unit = baseAsset(S.sym);
    var parts = [
      fmtWallSize(w.sizeBefore, w.price, w.peakMedianMult || w.medianMult, unit),
      "işlenen " + fmtQ(w.traded) + " " + unit,
      "kalan " + fmtQ(w.curQty) + " " + unit,
      w.refills + " dolum"
    ];
    if (w.eatRate > 0.01 || w.gonePctRecent > 0) {
      parts.push("erime " + fmtQ(w.eatRate) + " " + unit + "/sn (son " + (w.eatWindowSec || 8) + " sn −%" + (w.gonePctRecent || 0) + ")");
    }
    return parts.join(" · ");
  }

  // ------------------------------------------------------------------ comments
  function activeWalls(side) {
    return Object.keys(S.walls).map(function (k) { return S.walls[k]; })
      .filter(function (w) { return !w.done && w.side === side && w.samples >= 2 && w.curQty >= T("pullFrac") * w.peakQty; })
      .sort(function (a, b) { return Math.abs(a.distUsd || 0) - Math.abs(b.distUsd || 0); });
  }

  function buildSetupComment() {
    if (!S.mid || S.samples < 2) return null;
    var bids = activeWalls("bid"), asks = activeWalls("ask");
    var bw = bids[0] || null, aw = asks[0] || null;
    if (!bw && !aw) return null;
    var unit = baseAsset(S.sym);
    var share = Math.round(S.bidShare);
    var parts = [], teyit = [], iptal = [];
    var heavy = share >= 58 ? "bid" : (share <= 42 ? "ask" : "");
    var intro = heavy === "bid" ? "Alış tarafı ağır (±%0,3 derinlikte alış %" + share + ")" :
      (heavy === "ask" ? "Satış tarafı ağır (±%0,3 derinlikte satış %" + (100 - share) + ")" :
        "Derinlik dengede (alış %" + share + " / satış %" + (100 - share) + ")");
    var desc = [];
    if (bw) desc.push(fmtP(bw.price) + " alış duvarı (" + fmtWallSize(bw.curQty, bw.price, bw.medianMult, unit) + ")");
    if (aw) desc.push(fmtP(aw.price) + " satış duvarı (" + fmtWallSize(aw.curQty, aw.price, aw.medianMult, unit) + ")");
    parts.push(intro + "; izlenen duvarlar: " + desc.join(" | ") + ".");

    if (bw) {
      var bNext = nextLevelBeyond(bw), bTgt = aw ? aw.price : targetBeyond(bw), bBuf = buffer(bw);
      teyit.push(fmtP(bw.price) + " desteğinde ≥%30 yenip 10 sn içinde dolması → LONG (hedef " + fmtP(bTgt) + ")");
      iptal.push(fmtP(bw.price - bBuf) + " altına sarkması → " + fmtP(bNext));
    }
    if (aw) {
      var aNext = nextLevelBeyond(aw), aTgt = bw ? bw.price : targetBeyond(aw), aBuf = buffer(aw);
      teyit.push(fmtP(aw.price) + " direncinde ≥%30 yenip 10 sn içinde dolması → SHORT (hedef " + fmtP(aTgt) + ")");
      iptal.push(fmtP(aw.price + aBuf) + " üstüne taşması → " + fmtP(aNext));
    }
    var ev = labelEvidence("absorption");
    return {
      kind: "setup",
      title: "Kurulum izleme (temas bekleniyor)",
      text: parts.join(" "),
      teyit: teyit.join("; "),
      iptal: iptal.join("; "),
      prob: ev.text,
      signal: null,
      short: setupShort(bw, aw)
    };
  }
  function setupShort(bw, aw) {
    var s = [];
    if (bw) s.push(fmtP(bw.price) + " alış duvarı: emilim olursa LONG, kırılırsa SHORT (" + fmtP(nextLevelBeyond(bw)) + ")");
    if (aw) s.push(fmtP(aw.price) + " satış duvarı: emilim olursa SHORT, kırılırsa LONG (" + fmtP(nextLevelBeyond(aw)) + ")");
    return s.join(" · ");
  }

  function buildOutcomeComment(w, kind, now) {
    var unit = baseAsset(S.sym);
    var P = fmtP(w.price);
    var sig = w.signal || evaluateSignal(w, kind);
    var ev = sig ? sig.evidence : labelEvidence(kind);
    var next = nextLevelBeyond(w), tgt = targetBeyond(w), buf = buffer(w);
    var text = "", teyit = "", iptal = "";
    if (kind === "bluff") {
      text = P + " " + (w.side === "ask" ? "satış" : "alış") + " duvarı " + (w.engagedAt ? "temasta" : "fiyat gelmeden") + " çekildi (" + fmtQ(w.peakQty) + " → " + fmtQ(w.curQty) + " " + unit + ").";
      teyit = "duvarın geri konmaması ve fiyatın " + P + " yönüne ilerlemesi";
      iptal = "duvarın " + P + " seviyesine geri konması";
    } else if (kind === "absorption") {
      text = P + " " + (w.side === "ask" ? "satış" : "alış") + " duvarında emilim tespit edildi (" + (w.refills ? w.refills + " dolum" : "duvar tutundu") + ", fiyat geçemedi).";
      teyit = "duvarın yerinde kalması ve fiyatın " + fmtP(tgt) + " yönüne dönmesi";
      iptal = "duvarın yenip " + fmtP(next) + " tarafına geçilmesi";
    } else if (kind === "holding") {
      text = "Fiyat " + P + " " + (w.side === "ask" ? "satış" : "alış") + " duvarına değdi, duvar şimdilik yerinde (" + fmtQ(w.curQty) + "/" + fmtQ(w.sizeBefore) + " " + unit + ").";
      teyit = "duvar yerindeyken " + fmtP(tgt) + " yönüne tepki";
      iptal = fmtP(w.side === "ask" ? w.price + buf : w.price - buf) + " ötesine geçiş";
    } else if (kind === "broken") {
      text = P + " " + (w.side === "ask" ? "satış" : "alış") + " duvarı yenilenmeden yendi ve fiyat geçti.";
      teyit = "fiyatın " + P + " ötesinde kalıp " + fmtP(next) + " yönüne devam etmesi";
      iptal = "fiyatın hızla " + P + " içine geri dönmesi";
    }
    return {
      kind: kind,
      title: labelOf(kind) + " · " + P,
      text: text,
      stats: statsText(w),
      teyit: teyit,
      iptal: iptal,
      prob: ev.text,
      signal: sig
    };
  }

  // ------------------------------------------------------------------ Order Book panel rendering
  function ensureBox() {
    var panel = document.getElementById("stx-ob-panel");
    if (!panel) return null;
    var box = panel.querySelector("[data-ob-brain]");
    if (box) return box;
    var intel = panel.querySelector("[data-ob-intel]");
    box = document.createElement("div");
    box.className = "stx-obw-box";
    box.setAttribute("data-ob-brain", "1");
    if (intel && intel.parentNode) intel.parentNode.insertBefore(box, intel.nextSibling);
    else (panel.querySelector(".stx-fp-body") || panel).appendChild(box);
    return box;
  }

  function signalHtml(sig) {
    if (!sig) return "";
    var cls = sig.direction === "LONG" ? "long" : "short";
    return "<div class='stx-obw-sig " + cls + "'>" +
      "<div class='stx-obw-sig-top'><span class='stx-obw-sig-badge " + cls + "'>" + esc(sig.headline) + "</span>" +
      "<span class='stx-obw-paper'>" + esc(sig.paperTag) + "</span></div>" +
      "<div class='stx-obw-sig-vals'>" + esc(sig.triggerValues) + "</div>" +
      "<div class='stx-obw-sig-mech'>" + esc(sig.mechanism) + "</div>" +
      "<div class='stx-obw-sig-plan'><span><b>Giriş:</b> " + esc(sig.entry) + "</span><span><b>Stop:</b> " + esc(sig.stop) + "</span><span><b>Hedef:</b> " + esc(sig.target) + "</span></div>" +
      "<div class='stx-obw-sig-ev'><b>Kanıt:</b> " + esc(sig.evidence.text) + "</div>" +
      "</div>";
  }

  function commentHtml(c, ts, tag) {
    var tone = c.kind === "absorption" || c.kind === "holding" ? "hold" : (c.kind === "broken" ? "brk" : (c.kind === "bluff" ? "bluff" : "setup"));
    return "<div class='stx-obw-c " + tone + "'>" +
      "<div class='stx-obw-h'><span>" + (ts ? esc(clock(ts)) + " · " : "") + esc(tag || c.title) + "</span><b>" + esc(c.prob) + "</b></div>" +
      (c.signal ? signalHtml(c.signal) : "") +
      "<div class='stx-obw-t'>" + esc(c.text) + "</div>" +
      (c.stats ? "<div class='stx-obw-s'>" + esc(c.stats) + "</div>" : "") +
      "<div class='stx-obw-ti'><span><b>Teyit:</b> " + esc(c.teyit) + "</span><span><b>İptal:</b> " + esc(c.iptal) + "</span></div>" +
      "</div>";
  }

  function renderPanel(force) {
    if (!obPanelOpen()) return;
    var box = ensureBox();
    if (!box) return;
    var now = Date.now();
    var unit = baseAsset(S.sym);
    var setup = buildSetupComment();
    var evs = S.events.filter(function (e) { return now - e.ts < T("eventKeepMs"); }).slice(0, 4);
    var tracked = Object.keys(S.walls).map(function (k) { return S.walls[k]; }).filter(function (w) { return !w.done && w.samples >= 2; })
      .sort(function (a, b) { return b.curQty - a.curQty; }).slice(0, 4);
    var html = "<div class='stx-obw-title'>Yorum Beyni · Duvar Okuması <span class='stx-obw-tag'>kâğıt üzerinde · eşik bazlı sinyaller</span></div>";
    if (!S.depthOk) {
      html += "<div class='stx-obw-muted'>Emir defteri bekleniyor…</div>";
    } else {
      html += setup ? commentHtml(setup, 0, "Kurulum izleme (temas bekleniyor)") :
        "<div class='stx-obw-muted'>±%" + String(T("trackRangePct")).replace(".", ",") + " aralıkta belirgin duvar yok; izleme sürüyor.</div>";
      if (tracked.length) {
        html += "<div class='stx-obw-walls'>" + tracked.map(function (w) {
          var st = w.engagedAt ? (w.outcome ? labelOf(w.outcome) : "test ediliyor") : (w.approachAt ? "fiyat yaklaşıyor" : "izliyor");
          var fastMelt = (w.gonePctRecent >= 30 || w.eatRate >= 1);
          var speed = "erime " + fmtQ(w.eatRate || 0) + " " + unit + "/sn · son " + (w.eatWindowSec || 8) + " sn −%" + (w.gonePctRecent || 0) + " · " + (w.refills || 0) + " dolum";
          return "<span class='" + w.side + (fastMelt ? " melting" : "") + "'>" +
            (w.side === "bid" ? "Alış" : "Satış") + " <b>" + esc(fmtP(w.price)) + "</b> · " +
            esc(fmtWallSize(w.curQty, w.price, w.medianMult, unit)) + " · " + esc(st) +
            "<br><i>" + esc(speed) + "</i></span>";
        }).join("") + "</div>";
      }
      if (evs.length) {
        html += "<div class='stx-obw-evhead'>Aktif / Son Sinyaller (duvar tepkisi)</div>" + evs.map(function (e) { return commentHtml(e.comment, e.ts); }).join("");
      } else {
        html += "<div class='stx-obw-muted stx-obw-noev'>Henüz duvar tepkisi yok: çekilme, emilim ya da kırılma görüldüğünde LONG/SHORT sinyali burada oluşur.</div>";
      }
    }
    if (!force && html === S.panelSig) return;
    S.panelSig = html;
    box.innerHTML = html;
  }

  // ------------------------------------------------------------------ Asistan+ feed (rate-limited)
  function buildApLines() {
    var now = Date.now();
    var lines = [];
    var evs = S.events.filter(function (e) { return now - e.ts < T("asistanMaxAgeMs"); }).slice(0, 2);
    evs.forEach(function (e) {
      var c = e.comment;
      var head = c.signal ? (c.signal.headline + " (kâğıt üzerinde) · " + c.signal.triggerValues) : c.text;
      lines.push({
        ts: e.ts, text: head,
        mech: c.signal ? c.signal.mechanism : "",
        plan: c.signal ? ("Giriş: " + c.signal.entry + " · Stop: " + c.signal.stop + " · Hedef: " + c.signal.target) : ("Teyit: " + c.teyit + " · İptal: " + c.iptal),
        prob: c.prob
      });
    });
    var setup = buildSetupComment();
    if (setup && lines.length < 2) {
      lines.push({ ts: 0, text: setup.text, mech: "", plan: "Teyit: " + setup.teyit + " · İptal: " + setup.iptal, prob: setup.prob });
    }
    return lines;
  }
  function renderAsistan() {
    if (!apOpen()) return;
    var card = document.getElementById("stx-ap-card");
    var body = card && card.querySelector(".stx-ap-body");
    if (!body) return;
    var now = Date.now();
    var lines = buildApLines();
    var sig = lines.map(function (l) { return l.ts + "|" + l.text; }).join("||");
    var existing = body.querySelector("[data-ob-brain-ap]");
    var cooldown = T("asistanCooldownMs");
    if (sig !== S.apLastSig && (now - S.apLastPush >= cooldown || !S.apLines.length)) {
      S.apLines = lines;
      S.apLastSig = sig;
      S.apLastPush = now;
    }
    if (!S.apLines.length) return;
    var html = "<div class='stx-obw-ap-t'>🧠 Order Book Yorum Beyni <span>kâğıt üzerinde · eşik bazlı</span></div>" +
      S.apLines.map(function (l) {
        return "<div class='stx-obw-ap-l'>" + (l.ts ? "<i>" + esc(clock(l.ts)) + "</i> " : "") + esc(l.text) +
          " <em>(" + esc(l.prob) + ")</em>" +
          (l.mech ? "<br><span class='stx-obw-ap-m'>" + esc(l.mech) + "</span>" : "") +
          "<br>" + esc(l.plan) + "</div>";
      }).join("");
    if (existing && existing.innerHTML === html) return;
    if (!existing) {
      existing = document.createElement("div");
      existing.className = "stx-obw-ap";
      existing.setAttribute("data-ob-brain-ap", "1");
      var why = body.querySelector(".stx-ap-why");
      if (why && why.parentNode) why.parentNode.insertBefore(existing, why.nextSibling);
      else body.appendChild(existing);
    }
    existing.innerHTML = html;
  }

  // ------------------------------------------------------------------ lifecycle
  function start() {
    if (S.active) return;
    S.active = true;
    pollDepth(); pollTrades();
    S.depthTimer = setInterval(pollDepth, 2000);
    S.tradeTimer = setInterval(pollTrades, 1500);
  }
  function stop() {
    if (!S.active) return;
    S.active = false;
    clearInterval(S.depthTimer); clearInterval(S.tradeTimer);
    S.depthTimer = S.tradeTimer = null;
  }
  function sync() {
    var want = obPanelOpen() || apOpen() || !!window.__strixObBrainWanted;
    if (want) start(); else stop();
    if (obPanelOpen()) renderPanel(false);
    if (apOpen()) renderAsistan();
  }

  function boot() {
    loadRulebook().then(function () {
      setInterval(sync, 1000);
      sync();
      var card = document.getElementById("stx-ap-card");
      if (card && window.MutationObserver) {
        var pending = false;
        new MutationObserver(function () {
          if (pending || !apOpen() || card.querySelector("[data-ob-brain-ap]")) return;
          pending = true;
          setTimeout(function () { pending = false; renderAsistan(); }, 0);
        }).observe(card, { childList: true, subtree: true });
      }
    });
    window.__strixObBrain = {
      state: function () { return S; },
      rulebook: function () { return rulebook; },
      setup: function () { return buildSetupComment(); },
      events: function () { return S.events; },
      setWanted: function (v) { window.__strixObBrainWanted = !!v; sync(); },
      walls: function () { return Object.keys(S.walls).map(function (k) { return S.walls[k]; }); },
      ingestTrade: ingestTrade,
      evidenceInfo: evidenceInfo,
      evaluateSignal: evaluateSignal,
      fmtWallSize: fmtWallSize,
      setRulebook: function (rb) {
        if (rb && rb.labels) {
          rulebook = rb;
          rulebook.thresholds = Object.assign({}, DEFAULT_RULEBOOK.thresholds, rb.thresholds || {});
          rulebook.setups = Object.assign({}, DEFAULT_RULEBOOK.setups, rb.setups || {});
          rulebook.evidencePolicy = Object.assign({}, DEFAULT_RULEBOOK.evidencePolicy, rb.evidencePolicy || {});
        }
      }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
