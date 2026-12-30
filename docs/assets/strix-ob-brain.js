/* StrixCharts · Order Book "Yorum Beyni" (wall interpreter)
 *
 * Extends the existing floating Order Book panel's "Yorum & Derinlik Tespitleri" box
 * (docs/assets/strix-pro-suite.js, section 12) with trader-style scenario comments about
 * large walls and how the book reacts when price approaches / touches them:
 *   - bluff      : wall pulled / shrank sharply before price reached it
 *   - absorption : wall traded into but held / kept refilling, price could not pass
 *   - broken     : wall eaten and not refilled, price went through
 * Every comment is a scenario with concrete Teyit (confirmation) and İptal (invalidation)
 * price levels, both before price reaches a wall (setup reading) and after the reaction
 * (outcome reading). Probabilities are estimates and come ONLY from the rulebook JSON
 * (./assets/strix-ob-rulebook.json) so measured hit rates can replace the heuristics.
 *
 * Rulebook format (strix-ob-rulebook.json):
 * {
 *   "version": 1,
 *   "labels": {
 *     "bluff" | "absorption" | "broken" | "holding": {
 *        "label": "<Turkish label>",
 *        "probability": 0.58,                         // heuristic estimate, fraction 0..1
 *        "measured": { "hitRate": null | 0..1,        // fill from measured data (Akış Lab rulebook)
 *                      "samples": 0, "horizonSec": null, "source": null }
 *     }, ...
 *   },
 *   "thresholds": { ... detection parameters, see file ... }
 * }
 * If labels.<kind>.measured.hitRate is a number and measured.samples > 0, the UI shows
 * "ölçülen %X (n=N)"; otherwise it shows "tahmini %X · kanıtlanmamış".
 * Never a buy/sell signal.
 */
(function () {
  "use strict";

  var RULEBOOK_URL = "./assets/strix-ob-rulebook.json?v=1";
  var DEFAULT_RULEBOOK = {
    version: 1,
    labels: {
      bluff: { label: "Sahte duvar (blöf)", probability: 0.58, measured: { hitRate: null, samples: 0 } },
      absorption: { label: "Emilim (absorpsiyon)", probability: 0.62, measured: { hitRate: null, samples: 0 } },
      broken: { label: "Savunma kırıldı", probability: 0.60, measured: { hitRate: null, samples: 0 } },
      holding: { label: "Duvar tutuyor", probability: 0.55, measured: { hitRate: null, samples: 0 } }
    },
    thresholds: {
      wallQuantile: 0.90, wallQuantileMult: 4.0, wallMinBtc: 3.0, clusterUsd: 2.0, trackRangePct: 0.45,
      approachPct: 0.06, engageUsd: 1.5, minWallAgeMs: 8000, pullFrac: 0.35, pullMaxTradedFrac: 0.25,
      absorbMinTradedFrac: 0.15, absorbHoldFrac: 0.45, refillDropFrac: 0.70, refillRecoverFrac: 0.85,
      breakRemainFrac: 0.30, breakThroughUsd: 3.0, resolveAfterMs: 90000, forgetAfterMs: 20000,
      eventKeepMs: 600000, panelCooldownMs: 20000, asistanCooldownMs: 60000, asistanMaxAgeMs: 300000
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
      }
    }).catch(function () {});
  }
  // Probability for a label: measured hit rate if present, else heuristic.
  function probInfo(kind) {
    var L = (rulebook.labels && rulebook.labels[kind]) || DEFAULT_RULEBOOK.labels[kind] || {};
    var m = L.measured || {};
    var hr = m.hitRate;
    if (typeof hr === "number" && isFinite(hr) && Number(m.samples) > 0) {
      var hp = hr > 1 ? hr : hr * 100;
      return { pct: Math.round(hp), measured: true, text: "ölçülen %" + Math.round(hp) + " (n=" + Number(m.samples) + ")" };
    }
    var p = Number(L.probability);
    if (!isFinite(p)) p = 0.55;
    if (p <= 1) p = p * 100;
    return { pct: Math.round(p), measured: false, text: "tahmini %" + Math.round(p) + " · kanıtlanmamış" };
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
  // Turkish formatting: 48.737,2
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
  function fmtUsd(v) {
    if (!isFinite(v) || v <= 0) return "$0";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(0) + "K";
    return "$" + Math.round(v);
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
    walls: {},          // key -> wall
    events: [],         // outcome / change events, newest first
    trades: [],         // recent aggTrades {id, t, p, q, sell}
    lastTradeId: 0,
    book: null,         // last depth snapshot
    mid: 0,
    bestBid: 0,
    bestAsk: 0,
    bidShare: 50,       // % of ±0.3% depth on bid side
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
    S.book = null;
    S.mid = 0;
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
    try {
      var url = "https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + encodeURIComponent(sym) + "&limit=1000";
      if (S.lastTradeId) url += "&fromId=" + (S.lastTradeId + 1);
      var r = await fetch(url);
      if (!r.ok) {
        // fromId too old or transient error: restart from latest next time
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
        S.trades.push({ id: id, t: Number(a.T), p: parseFloat(a.p), q: parseFloat(a.q), sell: !!a.m });
      }
      var cut = Date.now() - 15 * 60000;
      while (S.trades.length && S.trades[0].t < cut) S.trades.shift();
      if (S.trades.length > 60000) S.trades.splice(0, S.trades.length - 60000);
      S.tradeOk = true;
    } catch (e) { S.errors++; }
  }

  // Aggressive volume into a wall since time t0.
  // bid wall: aggressive sells (m=true) printed at/below wall price (+ small tolerance)
  // ask wall: aggressive buys (m=false) printed at/above wall price (- small tolerance)
  function tradedInto(w, t0, tol) {
    var sum = 0, ext = null;
    for (var i = S.trades.length - 1; i >= 0; i--) {
      var tr = S.trades[i];
      if (tr.t < t0) break;
      if (w.side === "bid") {
        if (tr.sell && tr.p <= w.price + tol) { sum += tr.q; }
        if (ext === null || tr.p < ext) ext = tr.p;
      } else {
        if (!tr.sell && tr.p >= w.price - tol) { sum += tr.q; }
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

  // ------------------------------------------------------------------ wall detection
  function findWalls(levels, side, mid, rangeLo, rangeHi) {
    var inRange = levels.filter(function (x) {
      return side === "bid" ? (x[0] >= rangeLo && x[0] <= mid) : (x[0] <= rangeHi && x[0] >= mid);
    });
    var q = quantile(inRange.map(function (x) { return x[1]; }), T("wallQuantile"));
    var thr = Math.max(q * T("wallQuantileMult"), T("wallMinBtc"));
    var cw = T("clusterUsd");
    // Seed = a single price level well above typical size; wall size = liquidity within ±clusterUsd of the seed.
    // (Chaining neighbours is avoided: on a dense book it would merge the whole side into one "wall".)
    var seeds = inRange.filter(function (x) { return x[1] >= thr; }).sort(function (a, b) { return b[1] - a[1]; });
    var walls = [];
    seeds.forEach(function (sd) {
      if (walls.some(function (w) { return Math.abs(w.price - sd[0]) <= cw * 2; })) return;
      var qty = 0;
      inRange.forEach(function (x) { if (Math.abs(x[0] - sd[0]) <= cw) qty += x[1]; });
      walls.push({ side: side, price: sd[0], qty: qty, mult: q > 0 ? sd[1] / q : 0 });
    });
    walls.sort(function (a, b) { return b.qty - a.qty; });
    return { thr: thr, walls: walls.slice(0, T("maxWallsPerSide")) };
  }

  // Current liquidity within ±clusterUsd of a tracked wall price (so shrinking is measured, not only "still a wall").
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

    // depth balance within ±0.3%
    var bSum = 0, aSum = 0;
    bids.forEach(function (x) { if (x[0] >= mid * 0.997) bSum += x[1]; });
    asks.forEach(function (x) { if (x[0] <= mid * 1.003) aSum += x[1]; });
    S.bidShare = (bSum + aSum) > 0 ? bSum / (bSum + aSum) * 100 : 50;

    var fb = findWalls(bids, "bid", mid, Math.max(lo, coverLo), hi);
    var fa = findWalls(asks, "ask", mid, lo, Math.min(hi, coverHi));
    var cur = {};
    fb.walls.concat(fa.walls).forEach(function (w) {
      // match to an existing tracked wall on same side within clusterUsd (price may shift a tick)
      var key = null;
      Object.keys(S.walls).forEach(function (k) {
        var tw = S.walls[k];
        if (!key && tw.side === w.side && !tw.done && Math.abs(tw.price - w.price) <= T("clusterUsd")) key = k;
      });
      if (!key) {
        // new wall must be clearly away from any tracked wall on the same side (incl. recently resolved ones)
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
    // update / create
    Object.keys(cur).forEach(function (k) {
      var c = cur[k];
      var w = S.walls[k];
      if (!w) {
        w = S.walls[k] = {
          key: k, side: c.side, price: c.price, firstSeen: now, lastSeen: now, samples: 0,
          peakQty: c.qty, curQty: c.qty, mult: c.mult, hist: [],
          state: "watching", engagedAt: 0, approachAt: 0, sizeBefore: c.qty,
          traded: 0, refills: 0, dipped: false, minQtyEngaged: c.qty,
          resolvedAt: 0, done: false, outcome: "", lastCommentTs: 0
        };
      }
      w.lastSeen = now;
      w.samples++;
      w.curQty = c.qty;
      w.mult = c.mult;
      if (!w.engagedAt) {
        w.peakQty = Math.max(w.peakQty, c.qty);
        w.sizeBefore = w.peakQty;
      }
      w.hist.push({ t: now, q: c.qty });
      if (w.hist.length > 120) w.hist.shift();
    });

    // walls missing from this snapshot: size ~0 (pulled or eaten) unless out of coverage / out of range
    Object.keys(S.walls).forEach(function (k) {
      var w = S.walls[k];
      if (cur[k] || w.done) return;
      var covered = w.side === "bid" ? (w.price >= coverLo && w.price <= bestBid + tol) : (w.price <= coverHi && w.price >= bestAsk - tol);
      var crossed = (w.side === "bid" && bestBid < w.price - tol) || (w.side === "ask" && bestAsk > w.price + tol);
      if (!covered && !crossed) return; // out of view: keep last value, don't judge
      // still in view but no longer a "wall": measure what is actually left around that price
      var left = crossed ? 0 : sizeAround(w);
      w.curQty = left === null ? 0 : left;
      if (w.curQty > T("pullFrac") * w.peakQty) w.lastSeen = now;
      w.hist.push({ t: now, q: 0 });
    });

    // evaluate each tracked wall
    Object.keys(S.walls).forEach(function (k) {
      var w = S.walls[k];
      if (w.done) {
        if (now - w.resolvedAt > T("eventKeepMs")) delete S.walls[k];
        return;
      }
      var distUsd = w.side === "bid" ? (bestBid - w.price) : (w.price - bestAsk);
      var distPct = distUsd / mid * 100;
      w.distPct = distPct;
      w.distUsd = distUsd;
      var crossed = distUsd < -tol;
      var engaged = distUsd <= T("engageUsd") || crossed;

      if (!w.approachAt && distPct <= T("approachPct")) w.approachAt = now;

      if (engaged && !w.engagedAt) {
        w.engagedAt = now;
        // size before contact: max size seen in the last ~60s before engagement
        var pre = w.hist.filter(function (h) { return h.t >= now - 60000 && h.t < now; }).map(function (h) { return h.q; });
        w.sizeBefore = Math.max(w.peakQty * 0.5, pre.length ? Math.max.apply(null, pre) : w.peakQty, w.curQty);
        w.minQtyEngaged = w.curQty;
      }

      if (w.engagedAt) {
        var ti = tradedInto(w, w.engagedAt - 1500, tol);
        w.traded = ti.qty;
        // refill counting
        if (w.curQty < T("refillDropFrac") * w.sizeBefore) w.dipped = true;
        else if (w.dipped && w.curQty >= T("refillRecoverFrac") * w.sizeBefore) { w.refills++; w.dipped = false; }
        w.minQtyEngaged = Math.min(w.minQtyEngaged, w.curQty);
        var ext = extremeTradeSince(w.engagedAt - 1500, w.side);
        var through = ext !== null && (w.side === "bid" ? ext < w.price - T("breakThroughUsd") : ext > w.price + T("breakThroughUsd"));
        var heldMs = now - w.engagedAt;
        if ((through || crossed) && w.curQty <= T("breakRemainFrac") * w.sizeBefore && w.refills === 0 &&
                   w.traded >= T("brokenMinTradedFrac") * w.sizeBefore) {
          resolve(w, "broken", now);
        } else if (crossed && w.curQty <= T("breakRemainFrac") * w.sizeBefore && w.refills === 0 &&
                   now - w.engagedAt > 20000) {
          // price went through but the wall was mostly cancelled, not traded: treat as pulled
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
          // price left the wall after a reaction: finish tracking
          w.done = true;
        }
      } else {
        // not engaged: pulled?
        var age = now - w.firstSeen;
        if (age >= T("minWallAgeMs") && w.samples >= 3 && w.curQty <= T("pullFrac") * w.peakQty) {
          var t0 = w.hist.length ? w.hist[Math.max(0, w.hist.length - 6)].t : w.firstSeen;
          var tt = tradedInto(w, t0, tol).qty;
          if (tt <= T("pullMaxTradedFrac") * (w.peakQty - w.curQty)) {
            w.pulledAt = now;
            resolve(w, "bluff", now);
          } else if (w.curQty <= 0.1 * w.peakQty && now - w.lastSeen > 6000) {
            w.done = true; w.resolvedAt = now; // gone, but traded away: no bluff call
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
    if (!keepTracking) w.done = true;
    if (kind === "absorption" || kind === "holding") w.state = kind; else w.state = "done";
    pushEvent(w, kind, now, false);
  }

  function pushEvent(w, kind, now, update) {
    var c = buildOutcomeComment(w, kind, now);
    S.events.unshift({ ts: now, key: w.key, kind: kind, price: w.price, side: w.side, comment: c, update: !!update });
    if (S.events.length > 12) S.events.length = 12;
  }

  // ------------------------------------------------------------------ levels for scenarios
  function nextLevelBeyond(w) {
    // nearest other tracked wall further from price on the same side; else a round step beyond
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
    // nearest wall on the opposite side (where a reversal would aim), else 0.15% away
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

  function statsText(w) {
    var unit = baseAsset(S.sym);
    return "Önce " + fmtQ(w.sizeBefore) + " " + unit + " (" + fmtUsd(w.sizeBefore * w.price) + "), duvara işlenen " +
      fmtQ(w.traded) + " " + unit + ", kalan " + fmtQ(w.curQty) + " " + unit + ", yenilenme " + w.refills + " kez.";
  }

  // ------------------------------------------------------------------ comments
  function activeWalls(side) {
    return Object.keys(S.walls).map(function (k) { return S.walls[k]; })
      .filter(function (w) { return !w.done && w.side === side && w.samples >= 2 && w.curQty >= T("pullFrac") * w.peakQty; })
      .sort(function (a, b) { return Math.abs(a.distUsd || 0) - Math.abs(b.distUsd || 0); });
  }

  // Setup reading: before price reaches the wall.
  function buildSetupComment() {
    if (!S.mid || S.samples < 2) return null;
    var bids = activeWalls("bid"), asks = activeWalls("ask");
    var bw = bids[0] || null, aw = asks[0] || null;
    if (!bw && !aw) return null;
    var unit = baseAsset(S.sym);
    var share = Math.round(S.bidShare);
    var parts = [];
    var teyit = [], iptal = [];
    var probs = [];
    var heavy = share >= 58 ? "bid" : (share <= 42 ? "ask" : "");
    var intro = heavy === "bid" ? "Alış tarafı ağır (±%0,3 derinlikte alış %" + share + ")" :
      (heavy === "ask" ? "Satış tarafı ağır (±%0,3 derinlikte satış %" + (100 - share) + ")" :
        "Derinlik dengede (alış %" + share + " / satış %" + (100 - share) + ")");
    var desc = [];
    if (bw) desc.push(fmtP(bw.price) + " seviyesinde büyük bir alış duvarı (" + fmtQ(bw.curQty) + " " + unit + ", tipik seviyenin ~" + Math.round(bw.mult) + " katı) destek olarak duruyor");
    if (aw) desc.push(fmtP(aw.price) + " seviyesinde büyük bir satış duvarı (" + fmtQ(aw.curQty) + " " + unit + ", tipik seviyenin ~" + Math.round(aw.mult) + " katı) direnç olarak duruyor");
    parts.push(intro + " ve " + desc.join("; ") + ".");

    if (bw) {
      var bNext = nextLevelBeyond(bw), bTgt = aw ? aw.price : targetBeyond(bw);
      var bBuf = buffer(bw);
      if (bw.engagedAt && (bw.outcome === "absorption" || bw.outcome === "holding")) {
        parts.push("Fiyat " + fmtP(bw.price) + " desteğini test ediyor ve duvar şimdilik yerinde.");
      } else {
        parts.push("Fiyat " + fmtP(bw.price) + " seviyesine inip duvar yerinde kalır ya da yenip yeniden dolarsa yukarı dönüş olasılığı yüksek; duvar çekilirse ya da yeniden dolmadan yenirse " + fmtP(bNext) + " altı açılır.");
      }
      teyit.push("fiyat " + fmtP(bw.price) + " seviyesine indiğinde duvarın en az %" + Math.round(T("absorbHoldFrac") * 100) + "'inin yerinde kalması ya da yenilenmesi ve fiyatın " + fmtP(bw.price - bBuf) + " altına inmemesi (hedef " + fmtP(bTgt) + ")");
      iptal.push(fmtP(bw.price) + " duvarının fiyat gelmeden %" + Math.round((1 - T("pullFrac")) * 100) + "'ten fazla çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(bNext) + " altında kalması");
      probs.push(labelOf("absorption") + " senaryosu " + probInfo("absorption").text);
    }
    if (aw) {
      var aNext = nextLevelBeyond(aw), aTgt = bw ? bw.price : targetBeyond(aw);
      var aBuf = buffer(aw);
      if (aw.engagedAt && (aw.outcome === "absorption" || aw.outcome === "holding")) {
        parts.push("Fiyat " + fmtP(aw.price) + " direncini test ediyor ve duvar şimdilik yerinde.");
      } else {
        parts.push("Fiyat " + fmtP(aw.price) + " seviyesine çıkıp duvar yerinde kalır ya da yenip yeniden dolarsa aşağı dönüş olasılığı yüksek; duvar çekilirse ya da yeniden dolmadan yenirse " + fmtP(aNext) + " üstü açılır.");
      }
      teyit.push("fiyat " + fmtP(aw.price) + " seviyesine çıktığında duvarın en az %" + Math.round(T("absorbHoldFrac") * 100) + "'inin yerinde kalması ya da yenilenmesi ve fiyatın " + fmtP(aw.price + aBuf) + " üstüne çıkmaması (hedef " + fmtP(aTgt) + ")");
      iptal.push(fmtP(aw.price) + " duvarının fiyat gelmeden %" + Math.round((1 - T("pullFrac")) * 100) + "'ten fazla çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(aNext) + " üstünde kalması");
      if (!bw) probs.push(labelOf("absorption") + " senaryosu " + probInfo("absorption").text);
    }
    return {
      kind: "setup",
      title: "Kurulum okuması",
      text: parts.join(" "),
      teyit: teyit.join("; "),
      iptal: iptal.join("; "),
      prob: probs.join(" · "),
      short: setupShort(bw, aw)
    };
  }
  function setupShort(bw, aw) {
    var s = [];
    if (bw) s.push(fmtP(bw.price) + " alış duvarı: tutar/yenilenirse yukarı dönüş, çekilir/yenirse " + fmtP(nextLevelBeyond(bw)) + " altı açılır");
    if (aw) s.push(fmtP(aw.price) + " satış duvarı: tutar/yenilenirse aşağı dönüş, çekilir/yenirse " + fmtP(nextLevelBeyond(aw)) + " üstü açılır");
    return s.join(" · ");
  }

  // Outcome reading: after the book reacted.
  function buildOutcomeComment(w, kind, now) {
    var unit = baseAsset(S.sym);
    var P = fmtP(w.price);
    var sideTxt = w.side === "bid" ? "alış" : "satış";
    var next = nextLevelBeyond(w), tgt = targetBeyond(w), buf = buffer(w);
    var pi = probInfo(kind);
    var text = "", teyit = "", iptal = "";
    if (kind === "bluff") {
      if (w.side === "ask") {
        text = P + " satış duvarı " + (w.engagedAt ? "fiyat değdiğinde" : "fiyat gelmeden") + " çekildi (" + fmtQ(w.peakQty) + " → " + fmtQ(w.curQty) + " " + unit + "). " +
          labelOf("bluff") + " — gerçek niyet ters yönde olabilir: üstteki satış baskısı gerçek değildiyse fiyatın " + P + " seviyesine doğru rahatlaması, hatta üstünü denemesi olasılığı artar.";
        teyit = "fiyatın " + P + " seviyesine doğru yükselmesi ve duvarın geri konmaması";
        iptal = "duvarın " + P + " seviyesine geri konması ya da fiyatın " + fmtP(S.mid * 0.999) + " altına dönmesi";
      } else {
        text = P + " alış duvarı " + (w.engagedAt ? "fiyat değdiğinde" : "fiyat gelmeden") + " çekildi (" + fmtQ(w.peakQty) + " → " + fmtQ(w.curQty) + " " + unit + "). " +
          labelOf("bluff") + " — gerçek niyet ters yönde olabilir: alttaki destek gerçek değildiyse fiyatın " + P + " seviyesine doğru sarkması, hatta " + fmtP(next) + " altını denemesi olasılığı artar.";
        teyit = "fiyatın " + P + " seviyesine doğru düşmesi ve duvarın geri konmaması";
        iptal = "duvarın " + P + " seviyesine geri konması ya da fiyatın " + fmtP(S.mid * 1.001) + " üstüne dönmesi";
      }
    } else if (kind === "absorption") {
      if (w.side === "ask") {
        text = P + " seviyesine kadar emilim var, buradan yukarı çıkmaz — dönüş olasılığı yüksek. " + P + " satış duvarı yeniyor ama " +
          (w.refills ? w.refills + " kez yeniden doldu" : "büyük kısmı yerinde kaldı") + ", fiyat geçemedi. " + labelOf("absorption") + ".";
        teyit = "duvarın yerinde kalması ve fiyatın " + P + " altında kalıp " + fmtP(tgt) + " seviyesine dönmesi";
        iptal = "duvarın yeniden dolmadan yenmesi ve fiyatın " + fmtP(next) + " üstünde tutunması";
      } else {
        text = P + " seviyesine kadar emilim var, aşağı inme olasılığı düşük — yukarı dönüş olasılığı yüksek. " + P + " alış duvarı yeniyor ama " +
          (w.refills ? w.refills + " kez yeniden doldu" : "büyük kısmı yerinde kaldı") + ", fiyat geçemedi. " + labelOf("absorption") + ".";
        teyit = "duvarın yerinde kalması ve fiyatın " + P + " üstünde kalıp " + fmtP(tgt) + " seviyesine dönmesi";
        iptal = "duvarın yeniden dolmadan yenmesi ve fiyatın " + fmtP(next) + " altında tutunması";
      }
    } else if (kind === "holding") {
      if (w.side === "ask") {
        text = "Fiyat " + P + " satış duvarına geldi, duvar büyük ölçüde yerinde (" + fmtQ(w.curQty) + "/" + fmtQ(w.sizeBefore) + " " + unit + ") ve henüz yoğun yenmedi. Duvar tutarsa aşağı dönüş, çekilirse " + fmtP(next) + " üstü açılır.";
        teyit = "fiyatın " + fmtP(w.price + buf) + " üstüne çıkamaması ve " + fmtP(tgt) + " seviyesine dönmesi";
        iptal = "duvarın çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(next) + " üstünde kalması";
      } else {
        text = "Fiyat " + P + " alış duvarına geldi, duvar büyük ölçüde yerinde (" + fmtQ(w.curQty) + "/" + fmtQ(w.sizeBefore) + " " + unit + ") ve henüz yoğun yenmedi. Duvar tutarsa yukarı dönüş, çekilirse " + fmtP(next) + " altı açılır.";
        teyit = "fiyatın " + fmtP(w.price - buf) + " altına inememesi ve " + fmtP(tgt) + " seviyesine dönmesi";
        iptal = "duvarın çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(next) + " altında kalması";
      }
    } else if (kind === "broken") {
      if (w.side === "ask") {
        text = P + " satış duvarı yenildi ve yeniden dolmadı. " + labelOf("broken") + " — yukarı devam olasılığı yüksek; " + fmtP(next) + " sıradaki seviye.";
        teyit = "fiyatın " + P + " üstünde tutunması ve duvarın geri dolmaması (hedef " + fmtP(next) + ")";
        iptal = "fiyatın yeniden " + P + " altına düşmesi ya da " + P + " seviyesinde satış duvarının yeniden belirmesi";
      } else {
        text = P + " alış duvarı yenildi ve yeniden dolmadı. " + labelOf("broken") + " — aşağı devam olasılığı yüksek; " + fmtP(next) + " sıradaki seviye.";
        teyit = "fiyatın " + P + " altında tutunması ve duvarın geri dolmaması (hedef " + fmtP(next) + ")";
        iptal = "fiyatın yeniden " + P + " üstüne çıkması ya da " + P + " seviyesinde alış duvarının yeniden belirmesi";
      }
    }
    return {
      kind: kind,
      title: labelOf(kind),
      text: text,
      stats: statsText(w),
      teyit: teyit,
      iptal: iptal,
      prob: pi.text,
      side: w.side,
      sideTxt: sideTxt,
      price: w.price
    };
  }

  // ------------------------------------------------------------------ rendering (inside existing Order Book panel)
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

  function commentHtml(c, ts, tag) {
    var tone = c.kind === "absorption" || c.kind === "holding" ? "hold" : (c.kind === "broken" ? "brk" : (c.kind === "bluff" ? "bluff" : "setup"));
    return "<div class='stx-obw-c " + tone + "'>" +
      "<div class='stx-obw-h'><span>" + (ts ? esc(clock(ts)) + " · " : "") + esc(tag || c.title) + "</span><b>" + esc(c.prob) + "</b></div>" +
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
    var setup = buildSetupComment();
    var evs = S.events.filter(function (e) { return now - e.ts < T("eventKeepMs"); }).slice(0, 4);
    var tracked = Object.keys(S.walls).map(function (k) { return S.walls[k]; }).filter(function (w) { return !w.done && w.samples >= 2; })
      .sort(function (a, b) { return b.curQty - a.curQty; }).slice(0, 4);
    var html = "<div class='stx-obw-title'>Yorum Beyni · Duvar Okuması <span class='stx-obw-tag'>olasılıklar tahmini · sinyal değil</span></div>";
    if (!S.depthOk) {
      html += "<div class='stx-obw-muted'>Emir defteri bekleniyor…</div>";
    } else {
      html += setup ? commentHtml(setup, 0, "Kurulum okuması (fiyat duvara gelmeden)") :
        "<div class='stx-obw-muted'>±%" + String(T("trackRangePct")).replace(".", ",") + " aralıkta tipik seviyenin belirgin üstünde duvar yok; senaryo için duvar bekleniyor.</div>";
      if (tracked.length) {
        html += "<div class='stx-obw-walls'>" + tracked.map(function (w) {
          var st = w.engagedAt ? (w.outcome ? labelOf(w.outcome) : "test ediliyor") : (w.approachAt ? "fiyat yaklaşıyor" : "izliyor");
          return "<span class='" + w.side + "'>" + (w.side === "bid" ? "Alış" : "Satış") + " " + esc(fmtP(w.price)) + " · " + esc(fmtQ(w.curQty)) + " " + esc(baseAsset(S.sym)) +
            " · " + esc(st) + (w.engagedAt ? " · işlenen " + esc(fmtQ(w.traded)) + ", yenilenme " + w.refills : "") + "</span>";
        }).join("") + "</div>";
      }
      if (evs.length) {
        html += "<div class='stx-obw-evhead'>Tepki okuması (duvar tepkisinden sonra)</div>" + evs.map(function (e) { return commentHtml(e.comment, e.ts); }).join("");
      } else {
        html += "<div class='stx-obw-muted stx-obw-noev'>Henüz duvar tepkisi yok: çekilme, emilim ya da kırılma görüldüğünde burada yorumlanacak.</div>";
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
      lines.push({ ts: e.ts, text: c.text, teyit: c.teyit, iptal: c.iptal, prob: c.prob });
    });
    var setup = buildSetupComment();
    if (setup && lines.length < 2) lines.push({ ts: 0, text: setup.text, teyit: setup.teyit, iptal: setup.iptal, prob: setup.prob });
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
    var html = "<div class='stx-obw-ap-t'>🧠 Order Book Yorum Beyni <span>tahmini · sinyal değil</span></div>" +
      S.apLines.map(function (l) {
        return "<div class='stx-obw-ap-l'>" + (l.ts ? "<i>" + esc(clock(l.ts)) + "</i> " : "") + esc(l.text) +
          " <em>(" + esc(l.prob) + ")</em><br><b>Teyit:</b> " + esc(l.teyit) + " · <b>İptal:</b> " + esc(l.iptal) + "</div>";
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
      // Asistan+ re-renders its body every few seconds; re-insert our block right away so it doesn't blink.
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
      // Gözetçi asks the brain to keep reading the book while its card is open.
      setWanted: function (v) { window.__strixObBrainWanted = !!v; sync(); },
      walls: function () { return Object.keys(S.walls).map(function (k) { return S.walls[k]; }); },
      setRulebook: function (rb) { if (rb && rb.labels) { rulebook = rb; rulebook.thresholds = Object.assign({}, DEFAULT_RULEBOOK.thresholds, rb.thresholds || {}); } }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
