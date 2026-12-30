/* Strix multi-venue liquidity heatmap: aggregate, render, detect. */
(function () {
  "use strict";

  var V = window.StrixHeatVenues;
  var LS = "strix_heatmap_v1";

  var DEFAULTS = {
    group: 5,
    windowMin: 5,
    contrast: 55,
    priceSpanPct: 0.7,
    wallMult: 4,
    wallMinBtc: 5,
    wallBandPct: 1,
    spoofLifeMs: 2000,
    spoofPullFrac: 0.30,
    spoofApproachPct: 0.10,
    spoofMaxTradedFrac: 0.15,
    absorbTradedFrac: 0.15,
    absorbRemainFrac: 0.45,
    holdRemainFrac: 0.70,
    holdMs: 120000,
    breakTradedFrac: 0.30,
    breakRemainFrac: 0.30,
    iceMult: 1.5,
    iceRefills: 2,
    sweepLevels: 4,
    sweepMs: 800,
    sweepBtc: 8,
    absDeltaBtc: 25,
    absMovePct: 0.04,
    absMs: 3000
  };

  var cfg = loadCfg();
  function loadCfg() {
    var c = Object.assign({}, DEFAULTS);
    try {
      var s = JSON.parse(localStorage.getItem(LS) || "null");
      if (s && typeof s === "object") Object.assign(c, s);
    } catch (e) {}
    return c;
  }
  function saveCfg() {
    try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) {}
  }

  var SAMPLE_MS = 250;
  var HIST_MS = 30 * 60 * 1000;
  var MAX_COLS = Math.ceil(HIST_MS / SAMPLE_MS) + 8;

  var state = {
    paused: false,
    follow: true,
    panMs: 0,
    priceShift: 0,
    hover: null,
    mode: "agg", // agg | venue id
    venueOn: {},
    cols: [],
    trades: [],
    liqs: [],
    events: [],
    walls: {},
    lastPrice: 0,
    bestBid: 0,
    bestAsk: 0,
    mid: 0,
    sampleTimer: 0,
    fps: 0,
    frames: 0,
    fpsT: 0,
    dirty: true
  };

  var canvas = document.getElementById("heat");
  var ctx = canvas.getContext("2d", { alpha: false });
  var tip = document.getElementById("tip");

  function $(id) { return document.getElementById(id); }

  function fmtPx(p) {
    if (!isFinite(p) || p <= 0) return "—";
    return p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }
  function fmtBtc(q) {
    if (!isFinite(q)) return "—";
    if (Math.abs(q) >= 100) return q.toFixed(1);
    if (Math.abs(q) >= 10) return q.toFixed(2);
    return q.toFixed(3);
  }
  function fmtUsd(v) {
    var a = Math.abs(v);
    if (a >= 1e9) return (v / 1e9).toFixed(2) + " mlr $";
    if (a >= 1e6) return (v / 1e6).toFixed(2) + " mn $";
    if (a >= 1e3) return (v / 1e3).toFixed(0) + " bin $";
    return Math.round(v) + " $";
  }
  function fmtTime(t) {
    var d = new Date(t);
    return d.toISOString().slice(11, 23);
  }
  function bucket(price, g) {
    return Math.round(price / g) * g;
  }

  function referenceFeed() {
    var order = state.mode !== "agg" ? [state.mode] : ["binance-perp", "bybit-perp", "okx-perp", "gate-perp", "deribit-perp", "binance-spot"];
    for (var i = 0; i < order.length; i++) {
      var f = V.byId && V.byId[order[i]];
      if (f && f.enabled && f.synced && isFinite(f.book.bestBid()) && isFinite(f.book.bestAsk())) return f;
    }
    return null;
  }

  function enabledFeeds() {
    return V.feeds.filter(function (f) {
      if (!f.enabled || !f.synced) return false;
      if (state.mode !== "agg" && f.id !== state.mode) return false;
      return true;
    });
  }

  function aggregate() {
    var g = cfg.group;
    var bids = new Map();
    var asks = new Map();
    var venueBids = new Map();
    var venueAsks = new Map();
    enabledFeeds().forEach(function (f) {
      f.book.bids.forEach(function (q, p) {
        var k = bucket(p, g);
        bids.set(k, (bids.get(k) || 0) + q);
        var key = k + "|" + f.id;
        venueBids.set(key, (venueBids.get(key) || 0) + q);
      });
      f.book.asks.forEach(function (q, p) {
        var k = bucket(p, g);
        asks.set(k, (asks.get(k) || 0) + q);
        var key = k + "|" + f.id;
        venueAsks.set(key, (venueAsks.get(key) || 0) + q);
      });
    });
    var ref = referenceFeed();
    if (ref) {
      state.bestBid = ref.book.bestBid();
      state.bestAsk = ref.book.bestAsk();
      if (isFinite(state.bestBid) && isFinite(state.bestAsk)) state.mid = (state.bestBid + state.bestAsk) / 2;
    }
    return { bids: bids, asks: asks, venueBids: venueBids, venueAsks: venueAsks, g: g };
  }

  function levelSize(agg, price) {
    var k = bucket(price, agg.g);
    return (agg.bids.get(k) || 0) + (agg.asks.get(k) || 0);
  }

  function venueBreak(agg, price) {
    var k = bucket(price, agg.g);
    var rows = [];
    V.feeds.forEach(function (f) {
      if (!f.enabled) return;
      var q = (agg.venueBids.get(k + "|" + f.id) || 0) + (agg.venueAsks.get(k + "|" + f.id) || 0);
      if (q > 0) rows.push({ id: f.id, label: f.spec.label, btc: q });
    });
    rows.sort(function (a, b) { return b.btc - a.btc; });
    return rows;
  }

  function sample() {
    if (!V.feeds.length) return;
    var agg = aggregate();
    state.lastAgg = agg;
    var mid = state.mid || state.lastPrice;
    if (!(mid > 0)) return;
    var t = Date.now();
    var span = mid * (cfg.priceSpanPct / 100) * 2.4;
    var lo = bucket(mid - span, cfg.group);
    var hi = bucket(mid + span, cfg.group);
    var n = Math.max(8, Math.round((hi - lo) / cfg.group) + 1);
    var sizes = new Float32Array(n);
    var max = 0;
    for (var i = 0; i < n; i++) {
      var px = lo + i * cfg.group;
      var q = (agg.bids.get(px) || 0) + (agg.asks.get(px) || 0);
      sizes[i] = q;
      if (q > max) max = q;
    }
    state.cols.push({ t: t, lo: lo, g: cfg.group, sizes: sizes, max: max, mid: mid, bid: state.bestBid, ask: state.bestAsk, last: state.lastPrice });
    var cut = t - HIST_MS;
    while (state.cols.length && (state.cols[0].t < cut || state.cols.length > MAX_COLS)) state.cols.shift();
    detect(agg, t);
    state.dirty = true;
    updateHud();
  }

  /* ---------------- detections ---------------- */

  function median(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function nearbySizes(agg, mid) {
    var band = mid * (cfg.wallBandPct / 100);
    var out = [];
    function take(map) {
      map.forEach(function (q, p) {
        if (Math.abs(p - mid) <= band && q > 0) out.push(q);
      });
    }
    take(agg.bids); take(agg.asks);
    return out;
  }

  function tradedAt(price, t0, t1) {
    var g = cfg.group;
    var k = bucket(price, g);
    var q = 0;
    for (var i = state.trades.length - 1; i >= 0; i--) {
      var tr = state.trades[i];
      if (tr.t < t0) break;
      if (tr.t > t1) continue;
      if (!tradeIncluded(tr)) continue;
      if (bucket(tr.price, g) === k) q += tr.qty;
    }
    return q;
  }

  function tradeIncluded(tr) {
    if (state.mode === "agg") return true;
    return tr.feed === state.mode;
  }

  function pushEvent(ev) {
    ev.id = ev.kind + ":" + ev.t + ":" + ev.price + ":" + (ev.outcome || "");
    for (var i = 0; i < state.events.length; i++) {
      if (state.events[i].id === ev.id) return;
    }
    state.events.unshift(ev);
    if (state.events.length > 200) state.events.length = 200;
    renderLog();
  }

  function venuesText(rows) {
    if (!rows || !rows.length) return "kaynak yok";
    return rows.slice(0, 4).map(function (r) { return r.label + " " + fmtBtc(r.btc); }).join(", ");
  }

  function detect(agg, t) {
    var mid = state.mid;
    if (!(mid > 0)) return;
    var sizes = nearbySizes(agg, mid);
    var med = median(sizes);
    state.median = med;
    var thr = Math.max(cfg.wallMinBtc, cfg.wallMult * med);
    state.wallThr = thr;

    var seen = {};
    function consider(map, side) {
      map.forEach(function (q, p) {
        if (Math.abs(p - mid) > mid * (cfg.wallBandPct / 100) * 1.6) return;
        if (q < thr) return;
        var key = side + ":" + p;
        seen[key] = true;
        var w = state.walls[key];
        if (!w) {
          state.walls[key] = w = {
            key: key, side: side, price: p, born: t, peak: q, size: q,
            traded: 0, refills: 0, maxVisible: q, dipped: false,
            hit: false, hitAt: 0, through: false, resolved: false
          };
        }
        if (q > w.peak) w.peak = q;
        if (q > w.maxVisible) w.maxVisible = q;
        if (w.dipped && q >= w.peak * 0.85) { w.refills++; w.dipped = false; }
        if (q <= w.peak * 0.70) w.dipped = true;
        w.size = q;
        w.venues = venueBreak(agg, p);
        w.traded = tradedAt(p, w.born, t);
      });
    }
    consider(agg.bids, "bid");
    consider(agg.asks, "ask");

    Object.keys(state.walls).forEach(function (key) {
      var w = state.walls[key];
      var live = seen[key] ? w.size : levelSize(agg, w.price);
      w.size = live;
      var age = t - w.born;
      var distPct = Math.abs(state.lastPrice - w.price) / w.price * 100;
      var approach = distPct <= cfg.spoofApproachPct;
      var tradedFrac = w.peak > 0 ? w.traded / w.peak : 0;
      var remainFrac = w.peak > 0 ? live / w.peak : 0;

      // Spoof / blöf
      if (!w.spoofed && age >= cfg.spoofLifeMs && w.peak >= thr && remainFrac <= cfg.spoofPullFrac && approach && tradedFrac < cfg.spoofMaxTradedFrac) {
        w.spoofed = true;
        pushEvent({
          kind: "spoof", t: t, price: w.price, side: w.side,
          title: "Blöf (spoof)",
          mech: "Duvar en az " + (cfg.spoofLifeMs / 1000) + " sn durdu, fiyat %" + cfg.spoofApproachPct + " içine yaklaşınca boyut %" + Math.round(cfg.spoofPullFrac * 100) + " veya altına çekildi ve zirvenin %" + Math.round(cfg.spoofMaxTradedFrac * 100) + "inden azı işlem gördü.",
          values: "zirve " + fmtBtc(w.peak) + " BTC · kalan " + fmtBtc(live) + " BTC · ömür " + (age / 1000).toFixed(1) + " sn · mesafe %" + distPct.toFixed(3) + " · işlem " + fmtBtc(w.traded) + " BTC",
          venues: venuesText(w.venues)
        });
      }

      var touched = state.lastPrice > 0 && Math.abs(state.lastPrice - w.price) <= cfg.group * 0.51;
      var printed = w.traded > 0 && touched;
      if (printed && !w.hit) { w.hit = true; w.hitAt = t; }

      if (w.hit && !w.resolved) {
        var through = w.side === "bid" ? state.lastPrice < w.price - cfg.group : state.lastPrice > w.price + cfg.group;
        w.through = through;
        var heldMs = t - w.hitAt;
        if (through && tradedFrac >= cfg.breakTradedFrac && remainFrac <= cfg.breakRemainFrac && w.refills === 0) {
          w.resolved = true;
          pushEvent({
            kind: "hit", outcome: "kirildi", t: t, price: w.price, side: w.side,
            title: "Duvara çarpma · kırıldı",
            mech: "Fiyat seviyeye geldi ve işlem gördü; zirvenin en az %" + Math.round(cfg.breakTradedFrac * 100) + " kadarı yenildi, kalan %" + Math.round(cfg.breakRemainFrac * 100) + " veya altı, yenilenme yok, fiyat geçti.",
            values: "işlem " + fmtBtc(w.traded) + " BTC (%" + (tradedFrac * 100).toFixed(0) + ") · kalan " + fmtBtc(live) + " BTC · yenilenme " + w.refills,
            venues: venuesText(w.venues)
          });
        } else if (!through && tradedFrac >= cfg.absorbTradedFrac && (remainFrac >= cfg.absorbRemainFrac || w.refills >= 1)) {
          w.resolved = true;
          pushEvent({
            kind: "hit", outcome: "emilim", t: t, price: w.price, side: w.side,
            title: "Duvara çarpma · emilim",
            mech: "Fiyat duvara değdi ve işlem gördü; en az %" + Math.round(cfg.absorbTradedFrac * 100) + " yenildi ama %" + Math.round(cfg.absorbRemainFrac * 100) + " veya fazlası duruyor ya da yenilendi, fiyat geçmedi.",
            values: "işlem " + fmtBtc(w.traded) + " BTC · kalan " + fmtBtc(live) + " BTC · yenilenme " + w.refills,
            venues: venuesText(w.venues)
          });
        } else if (!through && remainFrac >= cfg.holdRemainFrac && heldMs >= cfg.holdMs && w.traded > 0) {
          w.resolved = true;
          pushEvent({
            kind: "hit", outcome: "tutuyor", t: t, price: w.price, side: w.side,
            title: "Duvara çarpma · tutuyor",
            mech: "Agresif işlem altında duvarın en az %" + Math.round(cfg.holdRemainFrac * 100) + " kadarı duruyor ve fiyat " + (cfg.holdMs / 60000) + " dk boyunca geçmedi.",
            values: "kalan %" + (remainFrac * 100).toFixed(0) + " · işlem " + fmtBtc(w.traded) + " BTC · süre " + (heldMs / 1000).toFixed(0) + " sn",
            venues: venuesText(w.venues)
          });
        }
      }

      // Iceberg
      if (!w.ice && w.maxVisible > 0 && w.traded >= cfg.iceMult * w.maxVisible && w.refills >= cfg.iceRefills) {
        var passed = w.side === "bid" ? state.lastPrice < w.price - cfg.group : state.lastPrice > w.price + cfg.group;
        if (!passed) {
          w.ice = true;
          var hidden = Math.max(0, w.traded - w.maxVisible);
          pushEvent({
            kind: "iceberg", t: t, price: w.price, side: w.side,
            title: "Iceberg",
            mech: "Bu fiyatta işlem hacmi görünen en büyük boyutun en az " + cfg.iceMult + " katına çıktı, seviye en az " + cfg.iceRefills + " kez yenilendi ve fiyat geçmedi.",
            values: "işlem " + fmtBtc(w.traded) + " BTC · görünen max " + fmtBtc(w.maxVisible) + " BTC · yenilenme " + w.refills + " · tahmini gizli " + fmtBtc(hidden) + " BTC",
            venues: venuesText(w.venues)
          });
        }
      }

      if (!seen[key] && live < thr * 0.25 && t - w.born > 15000) delete state.walls[key];
    });

    detectSweepAbs(t);
  }

  function detectSweepAbs(t) {
    var refId = (referenceFeed() || {}).id;
    var winAll = state.trades.filter(function (tr) { return tr.t >= t - cfg.sweepMs && tradeIncluded(tr); });
    var win = winAll.filter(function (tr) { return !refId || tr.feed === refId; });
    if (win.length >= 6) {
      var hi = -Infinity, lo = Infinity, vol = 0, buy = 0;
      win.forEach(function (tr) {
        if (tr.price > hi) hi = tr.price;
        if (tr.price < lo) lo = tr.price;
      });
      winAll.forEach(function (tr) {
        vol += tr.qty;
        if (tr.buy) buy += tr.qty;
      });
      var levels = cfg.group > 0 ? (hi - lo) / cfg.group : 0;
      if (levels >= cfg.sweepLevels && vol >= cfg.sweepBtc) {
        var dir = buy >= vol - buy ? "alış" : "satış";
        var px = dir === "alış" ? hi : lo;
        if (!state._sweepAt || t - state._sweepAt > 4000) {
          state._sweepAt = t;
          pushEvent({
            kind: "sweep", t: t, price: px,
            title: "Süpürme / stop koşusu",
            mech: cfg.sweepMs + " ms içinde fiyat en az " + cfg.sweepLevels + " kademe geçti ve işlem patlaması en az " + cfg.sweepBtc + " BTC oldu.",
            values: "aralık " + fmtPx(lo) + "–" + fmtPx(hi) + " · kademe " + levels.toFixed(1) + " · hacim " + fmtBtc(vol) + " BTC · yön " + dir,
            venues: venueTradeText(winAll)
          });
        }
      }
    }

    var absAll = state.trades.filter(function (tr) { return tr.t >= t - cfg.absMs && tradeIncluded(tr); });
    var absWin = absAll.filter(function (tr) { return !refId || tr.feed === refId; });
    if (absWin.length) {
      var b = 0, s = 0, p0 = absWin[0].price, p1 = absWin[absWin.length - 1].price;
      absAll.forEach(function (tr) { if (tr.buy) b += tr.qty; else s += tr.qty; });
      var delta = b - s;
      var movePct = p0 > 0 ? Math.abs(p1 - p0) / p0 * 100 : 99;
      if (Math.abs(delta) >= cfg.absDeltaBtc && movePct <= cfg.absMovePct) {
        if (!state._absAt || t - state._absAt > 5000) {
          state._absAt = t;
          pushEvent({
            kind: "absorb", t: t, price: p1,
            title: "Emilim (fiyat durgun)",
            mech: cfg.absMs + " ms içinde agresif delta en az " + cfg.absDeltaBtc + " BTC oldu ama fiyat %" + cfg.absMovePct + " veya daha az değişti.",
            values: "delta " + fmtBtc(delta) + " BTC · alış " + fmtBtc(b) + " · satış " + fmtBtc(s) + " · fiyat değişimi %" + movePct.toFixed(3),
            venues: venueTradeText(absAll)
          });
        }
      }
    }
  }

  function venueTradeText(trades) {
    var m = {};
    trades.forEach(function (tr) { m[tr.venue] = (m[tr.venue] || 0) + tr.qty; });
    return Object.keys(m).map(function (k) { return k + " " + fmtBtc(m[k]); }).join(", ");
  }

  /* ---------------- render ---------------- */

  function layout() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return null;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var right = Math.max(92, Math.min(150, w * 0.16));
    var bottom = Math.max(54, Math.min(78, h * 0.16));
    var axis = 64;
    return { w: w, h: h, right: right, bottom: bottom, axis: axis, plotW: w - right - axis, plotH: h - bottom };
  }

  function nearestCol(vis, t) {
    if (!vis.length) return null;
    var lo = 0, hi = vis.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (vis[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    var a = vis[lo];
    var b = vis[Math.max(0, lo - 1)];
    return Math.abs(a.t - t) < Math.abs(b.t - t) ? a : b;
  }

  function heatLut(ref) {
    var lut = new Uint8Array(256 * 3);
    for (var i = 0; i < 256; i++) {
      var q = Math.expm1((i / 255) * Math.log1p(ref));
      var rgb = heatColor(Math.max(q, 1e-6), ref) || [7, 9, 13];
      lut[i * 3] = rgb[0]; lut[i * 3 + 1] = rgb[1]; lut[i * 3 + 2] = rgb[2];
    }
    return lut;
  }

  function heatColor(q, ref) {
    if (!(q > 0) || !(ref > 0)) return null;
    var contrast = cfg.contrast / 100;
    var x = Math.log1p(q) / Math.log1p(ref);
    x = Math.pow(Math.max(0, Math.min(1, x)), 1.35 - contrast * 0.9);
    // cold navy -> teal -> amber -> white
    var stops = [
      [8, 14, 28],
      [12, 48, 92],
      [14, 116, 144],
      [234, 179, 8],
      [255, 247, 220]
    ];
    var p = x * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(p));
    var f = p - i;
    var a = stops[i], b = stops[i + 1];
    return [
      Math.round(a[0] + (b[0] - a[0]) * f),
      Math.round(a[1] + (b[1] - a[1]) * f),
      Math.round(a[2] + (b[2] - a[2]) * f)
    ];
  }

  function viewWindow() {
    var now = Date.now() - (state.paused ? 0 : 0);
    var end = state.follow && !state.paused ? (state.cols.length ? state.cols[state.cols.length - 1].t : Date.now()) : (state.viewEnd || Date.now());
    if (state.follow && !state.paused && state.cols.length) end = state.cols[state.cols.length - 1].t;
    if (!state.follow) end = state.viewEnd || end;
    var span = cfg.windowMin * 60 * 1000;
    return { t0: end - span, t1: end, span: span };
  }

  function priceRange() {
    var mid = (state.mid || state.lastPrice || 0) + state.priceShift;
    if (!(mid > 0)) return { lo: 0, hi: 1 };
    var half = mid * (cfg.priceSpanPct / 100);
    return { lo: mid - half, hi: mid + half, mid: mid };
  }

  function yOf(price, L, pr) {
    return (pr.hi - price) / (pr.hi - pr.lo) * L.plotH;
  }
  function priceOf(y, L, pr) {
    return pr.hi - (y / L.plotH) * (pr.hi - pr.lo);
  }
  function xOf(t, L, vw) {
    return (t - vw.t0) / vw.span * L.plotW;
  }

  function draw() {
    var L = layout();
    if (!L) return;
    var vw = viewWindow();
    var pr = priceRange();
    ctx.fillStyle = "#07090d";
    ctx.fillRect(0, 0, L.w, L.h);

    var cols = state.cols;
    var ref = 1;
    for (var i = 0; i < cols.length; i++) if (cols[i].t >= vw.t0 && cols[i].max > ref) ref = cols[i].max;
    // percentile-ish: use 92% of max so one spike does not flatten the rest, contrast still applies
    ref = Math.max(ref * (0.55 + (100 - cfg.contrast) / 250), cfg.wallMinBtc);

    var heatKey = [cols.length, cols.length ? cols[cols.length - 1].t : 0, vw.t0, vw.t1, pr.lo, pr.hi, cfg.contrast, cfg.group, L.plotW, L.plotH, state.mode].join("|");
    if (cols.length && pr.hi > pr.lo && L.plotW > 2 && L.plotH > 2 && state.heatKey === heatKey && state.heatCanvas) {
      ctx.drawImage(state.heatCanvas, 0, 0, L.plotW, L.plotH);
    } else if (cols.length && pr.hi > pr.lo && L.plotW > 2 && L.plotH > 2) {
      state.heatKey = heatKey;
      var pw = Math.max(1, Math.floor(L.plotW));
      var ph = Math.max(1, Math.floor(L.plotH));
      var img = ctx.createImageData(pw, ph);
      var pix = img.data;
      var vis = [];
      for (var c = 0; c < cols.length; c++) {
        if (cols[c].t >= vw.t0 - SAMPLE_MS && cols[c].t <= vw.t1 + SAMPLE_MS) vis.push(cols[c]);
      }
      var lut = heatLut(ref);
      for (var x = 0; x < pw; x++) {
        var tt = vw.t0 + (x / pw) * vw.span;
        var col = nearestCol(vis, tt);
        if (col && Math.abs(col.t - tt) > SAMPLE_MS * 1.6) col = null;
        for (var y = 0; y < ph; y++) {
          var price = pr.hi - (y / ph) * (pr.hi - pr.lo);
          var q = 0;
          if (col) {
            var idx = Math.round((price - col.lo) / col.g);
            if (idx >= 0 && idx < col.sizes.length) q = col.sizes[idx];
          }
          var o = (y * pw + x) * 4;
          if (q > 0) {
            var li = Math.min(255, Math.max(0, Math.round(Math.log1p(q) / Math.log1p(ref) * 255)));
            pix[o] = lut[li * 3];
            pix[o + 1] = lut[li * 3 + 1];
            pix[o + 2] = lut[li * 3 + 2];
          } else {
            pix[o] = 7; pix[o + 1] = 9; pix[o + 2] = 13;
          }
          pix[o + 3] = 255;
        }
      }
      if (!state.heatCanvas) state.heatCanvas = document.createElement("canvas");
      if (state.heatCanvas.width !== pw || state.heatCanvas.height !== ph) {
        state.heatCanvas.width = pw;
        state.heatCanvas.height = ph;
      }
      state.heatCanvas.getContext("2d").putImageData(img, 0, 0);
      ctx.drawImage(state.heatCanvas, 0, 0, pw, ph);
    }

    // price grid
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    var step = niceStep((pr.hi - pr.lo) / 8, cfg.group);
    var p0 = Math.ceil(pr.lo / step) * step;
    for (var p = p0; p <= pr.hi; p += step) {
      var y = yOf(p, L, pr);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.plotW, y); ctx.stroke();
      ctx.fillText(fmtPx(p), L.plotW + 6, y + 3);
    }

    // time labels
    ctx.textAlign = "center";
    var tstep = vw.span / 6;
    for (var k = 0; k <= 6; k++) {
      var tt = vw.t0 + k * tstep;
      var x = xOf(tt, L, vw);
      ctx.fillStyle = "#64748b";
      ctx.fillText(fmtTime(tt).slice(0, 8), x, L.plotH + 12);
    }

    // bid ask last
    function hline(price, color, label) {
      if (!(price > 0)) return;
      var y = yOf(price, L, pr);
      if (y < 0 || y > L.plotH) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(L.plotW, y); ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = "right";
      var ly = y - 3;
      if (L.plotW < 560) {
        if (label !== "Son") return;
        ly = y - 4;
      } else {
        if (label === "Satış") ly = y - 8;
        if (label === "Alış") ly = y + 11;
      }
      ctx.fillText(label + " " + fmtPx(price), L.plotW - 6, ly);
    }
    hline(state.bestBid, "rgba(52,211,153,0.9)", "Alış");
    hline(state.bestAsk, "rgba(251,113,133,0.9)", "Satış");
    hline(state.lastPrice, "rgba(226,232,240,0.95)", "Son");

    // trades
    var maxUsd = 1;
    state.trades.forEach(function (tr) { if (tr.t >= vw.t0 && tr.usd > maxUsd) maxUsd = tr.usd; });
    for (var ti = 0; ti < state.trades.length; ti++) {
      var tr = state.trades[ti];
      if (!tradeIncluded(tr) || tr.t < vw.t0 || tr.t > vw.t1) continue;
      if (tr.price < pr.lo || tr.price > pr.hi) continue;
      if (tr.qty < 0.03 && tr.usd < 1500) continue;
      var rad = 1.4 + Math.sqrt(tr.usd / Math.max(maxUsd, 1)) * 9;
      if (tr.usd >= 250000) rad += 2;
      ctx.beginPath();
      ctx.fillStyle = tr.buy ? "rgba(52,211,153,0.78)" : "rgba(248,113,113,0.78)";
      ctx.arc(xOf(tr.t, L, vw), yOf(tr.price, L, pr), rad, 0, Math.PI * 2);
      ctx.fill();
      if (tr.usd >= 250000) {
        ctx.strokeStyle = "#f8fafc";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // liquidations
    state.liqs.forEach(function (lq) {
      if (lq.t < vw.t0 || lq.t > vw.t1) return;
      if (state.mode !== "agg" && lq.feed !== state.mode) return;
      if (lq.price < pr.lo || lq.price > pr.hi) return;
      var x = xOf(lq.t, L, vw), y = yOf(lq.price, L, pr);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(-4, -4, 8, 8);
      ctx.restore();
    });

    // event markers
    state.events.forEach(function (ev) {
      if (ev.t < vw.t0 || ev.t > vw.t1) return;
      if (ev.price < pr.lo || ev.price > pr.hi) return;
      var x = xOf(ev.t, L, vw), y = yOf(ev.price, L, pr);
      ctx.fillStyle = markerColor(ev);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#0b1220";
      ctx.stroke();
    });

    drawDepth(L, pr);
    drawBottom(L, vw);
    drawCross(L, pr, vw);

    state.frames++;
    var tnow = performance.now();
    if (!state.fpsT) state.fpsT = tnow;
    if (tnow - state.fpsT >= 1000) {
      state.fps = state.frames;
      state.frames = 0;
      state.fpsT = tnow;
      var fpsEl = $("fps");
      if (fpsEl) fpsEl.textContent = state.fps + " fps";
    }
  }

  function markerColor(ev) {
    if (ev.kind === "spoof") return "#c084fc";
    if (ev.kind === "iceberg") return "#38bdf8";
    if (ev.kind === "sweep") return "#fb923c";
    if (ev.kind === "absorb") return "#a3e635";
    if (ev.outcome === "kirildi") return "#f87171";
    if (ev.outcome === "tutuyor") return "#34d399";
    return "#facc15";
  }

  function niceStep(raw, group) {
    var s = Math.max(group, raw);
    var mag = Math.pow(10, Math.floor(Math.log10(s)));
    var n = s / mag;
    var step = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
    return Math.max(group, step * mag);
  }

  function drawDepth(L, pr) {
    var x0 = L.plotW + L.axis;
    var w = L.right;
    ctx.fillStyle = "#0b1018";
    ctx.fillRect(x0, 0, w, L.plotH);
    var agg = state.lastAgg;
    if (!agg) return;
    var max = 0.001;
    agg.bids.forEach(function (q, p) { if (p >= pr.lo && p <= pr.hi && q > max) max = q; });
    agg.asks.forEach(function (q, p) { if (p >= pr.lo && p <= pr.hi && q > max) max = q; });
    function bars(map, color) {
      map.forEach(function (q, p) {
        if (p < pr.lo || p > pr.hi) return;
        var y1 = yOf(p + agg.g / 2, L, pr);
        var y2 = yOf(p - agg.g / 2, L, pr);
        var bw = (q / max) * (w - 8);
        ctx.fillStyle = color;
        ctx.fillRect(x0 + 4, y1, bw, Math.max(1, y2 - y1 - 0.5));
      });
    }
    bars(agg.bids, "rgba(16,185,129,0.75)");
    bars(agg.asks, "rgba(244,63,94,0.72)");
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Derinlik", x0 + 6, 12);
  }

  function drawBottom(L, vw) {
    var y0 = L.plotH;
    var h = L.bottom;
    ctx.fillStyle = "#0b1018";
    ctx.fillRect(0, y0, L.plotW, h);
    var buckets = 48;
    var vol = new Array(buckets).fill(0);
    var delta = new Array(buckets).fill(0);
    state.trades.forEach(function (tr) {
      if (!tradeIncluded(tr) || tr.t < vw.t0 || tr.t > vw.t1) return;
      var i = Math.min(buckets - 1, Math.max(0, Math.floor((tr.t - vw.t0) / vw.span * buckets)));
      vol[i] += tr.qty;
      delta[i] += tr.buy ? tr.qty : -tr.qty;
    });
    var maxV = 0.001, maxD = 0.001;
    for (var i = 0; i < buckets; i++) {
      if (vol[i] > maxV) maxV = vol[i];
      if (Math.abs(delta[i]) > maxD) maxD = Math.abs(delta[i]);
    }
    var bw = L.plotW / buckets;
    var volBase = y0 + h * 0.46;
    var dBase = y0 + h * 0.78;
    for (var b = 0; b < buckets; b++) {
      var vh = (vol[b] / maxV) * (h * 0.34);
      ctx.fillStyle = "rgba(148,163,184,0.7)";
      ctx.fillRect(b * bw + 1, volBase - vh, Math.max(1, bw - 2), vh);
      var dh = (Math.abs(delta[b]) / maxD) * (h * 0.24);
      ctx.fillStyle = delta[b] >= 0 ? "rgba(52,211,153,0.85)" : "rgba(248,113,113,0.85)";
      if (delta[b] >= 0) ctx.fillRect(b * bw + 1, dBase - dh, Math.max(1, bw - 2), dh);
      else ctx.fillRect(b * bw + 1, dBase, Math.max(1, bw - 2), dh);
    }
    // imbalance from current book near mid
    var agg = state.lastAgg;
    var imb = 0;
    if (agg && state.mid) {
      var bid = 0, ask = 0, band = state.mid * 0.002;
      agg.bids.forEach(function (q, p) { if (Math.abs(p - state.mid) <= band) bid += q; });
      agg.asks.forEach(function (q, p) { if (Math.abs(p - state.mid) <= band) ask += q; });
      imb = (bid + ask) > 0 ? (bid - ask) / (bid + ask) : 0;
    }
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Hacim üstte, delta altta · dengesizlik " + (imb >= 0 ? "+" : "") + (imb * 100).toFixed(0) + "% (alış−satış, ±%0.2)", 8, y0 + 11);
  }

  function drawCross(L, pr, vw) {
    var hov = state.hover;
    if (!hov) return;
    ctx.strokeStyle = "rgba(226,232,240,0.35)";
    ctx.beginPath(); ctx.moveTo(hov.x, 0); ctx.lineTo(hov.x, L.plotH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, hov.y); ctx.lineTo(L.plotW, hov.y); ctx.stroke();
  }

  /* ---------------- UI ---------------- */

  function updateHud() {
    $("last").textContent = fmtPx(state.lastPrice);
    $("bid").textContent = fmtPx(state.bestBid);
    $("ask").textContent = fmtPx(state.bestAsk);
    var st = V.stats();
    $("sync").textContent = st.synced + "/" + st.enabled + " defter · boşluk " + st.gaps;
    $("sync").className = st.gaps ? "warn" : "ok";
  }

  function renderVenues() {
    var box = $("venues");
    var rows = V.snapshotStatus();
    box.innerHTML = rows.map(function (r) {
      var reach = "—";
      if (r.reach && isFinite(r.reach.bidLo) && isFinite(r.reach.askHi)) {
        reach = fmtPx(r.reach.bidLo) + " – " + fmtPx(r.reach.askHi);
      }
      var cls = r.synced ? "ok" : (r.status === "kapalı" ? "off" : "warn");
      return "<label class='venue " + cls + "'>" +
        "<input type='checkbox' data-feed='" + r.id + "'" + (r.enabled ? " checked" : "") + ">" +
        "<span class='dot'></span><b>" + r.label + "</b>" +
        "<em>" + r.status + (r.detail ? " · " + r.detail : "") + "</em>" +
        "<small>boşluk " + r.gaps + " · " + reach + "</small></label>";
    }).join("");
  }

  function renderLog() {
    var box = $("log");
    if (!state.events.length) {
      box.innerHTML = "<div class='empty'>Henüz olay yok. Eşikler ayarlardan değiştirilebilir.</div>";
      return;
    }
    box.innerHTML = state.events.slice(0, 40).map(function (ev) {
      return "<article class='ev " + ev.kind + "'>" +
        "<header><b>" + ev.title + "</b><time>" + fmtTime(ev.t) + "</time></header>" +
        "<div class='px'>" + fmtPx(ev.price) + (ev.side ? " · " + (ev.side === "bid" ? "alış duvarı" : "satış duvarı") : "") + "</div>" +
        "<p>" + ev.mech + "</p>" +
        "<small>" + ev.values + "</small>" +
        "<small>Kaynak: " + (ev.venues || "—") + "</small>" +
        "</article>";
    }).join("");
  }

  function fillSettings() {
    var form = $("settings");
    var fields = [
      ["wallMult", "Duvar çarpanı (medyan ×)"],
      ["wallMinBtc", "Duvar en az BTC"],
      ["wallBandPct", "Medyan bandı ±%"],
      ["spoofLifeMs", "Blöf en az ömür (ms)"],
      ["spoofPullFrac", "Blöf çekilme oranı"],
      ["spoofApproachPct", "Blöf yaklaşma %"],
      ["spoofMaxTradedFrac", "Blöf azami işlem oranı"],
      ["absorbTradedFrac", "Emilim asgari işlem oranı"],
      ["absorbRemainFrac", "Emilim asgari kalan"],
      ["holdRemainFrac", "Tutuyor asgari kalan"],
      ["holdMs", "Tutuyor süre (ms)"],
      ["breakTradedFrac", "Kırıldı asgari işlem"],
      ["breakRemainFrac", "Kırıldı azami kalan"],
      ["iceMult", "Iceberg işlem / görünen"],
      ["iceRefills", "Iceberg yenilenme"],
      ["sweepLevels", "Süpürme kademe"],
      ["sweepMs", "Süpürme pencere (ms)"],
      ["sweepBtc", "Süpürme hacim BTC"],
      ["absDeltaBtc", "Emilim delta BTC"],
      ["absMovePct", "Emilim azami fiyat %"],
      ["absMs", "Emilim pencere (ms)"]
    ];
    form.innerHTML = fields.map(function (f) {
      return "<label><span>" + f[1] + "</span><input data-k='" + f[0] + "' type='number' step='any' value='" + cfg[f[0]] + "'></label>";
    }).join("") + "<p class='note'>Duvar: fiyatın ±" + cfg.wallBandPct + "% içindeki medyan seviye boyutunun en az " + cfg.wallMult + " katı ve en az " + cfg.wallMinBtc + " BTC. Olasılık gösterilmez; yalnızca ölçülen değerler yazılır.</p>";
  }

  function hoverInfo(x, y) {
    var L = layout();
    if (!L || x > L.plotW || y > L.plotH) { tip.classList.add("hidden"); return; }
    var vw = viewWindow();
    var pr = priceRange();
    var price = priceOf(y, L, pr);
    var t = vw.t0 + (x / L.plotW) * vw.span;
    var agg = state.lastAgg;
    var size = 0, rows = [];
    if (agg) {
      size = levelSize(agg, price);
      rows = venueBreak(agg, price);
    }
    var near = null;
    state.events.forEach(function (ev) {
      if (Math.abs(ev.t - t) < vw.span * 0.02 && Math.abs(ev.price - price) <= cfg.group) near = ev;
    });
    var html = "<b>" + fmtPx(bucket(price, cfg.group)) + "</b> · " + fmtTime(t) +
      "<br>Boyut " + fmtBtc(size) + " BTC · " + fmtUsd(size * price);
    if (rows.length) {
      html += "<br>" + rows.map(function (r) { return r.label + ": " + fmtBtc(r.btc) + " BTC"; }).join("<br>");
    }
    if (near) html += "<br><b>" + near.title + "</b><br>" + near.values + "<br>" + near.mech;
    tip.innerHTML = html;
    tip.classList.remove("hidden");
    var left = Math.min(L.w - 240, x + 12);
    var top = Math.min(L.h - 80, y + 12);
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }

  function bind() {
    $("group").value = String(cfg.group);
    $("window").value = String(cfg.windowMin);
    $("contrast").value = String(cfg.contrast);
    $("group").onchange = function () { cfg.group = +this.value; state.cols = []; saveCfg(); };
    $("window").onchange = function () { cfg.windowMin = +this.value; saveCfg(); };
    $("contrast").oninput = function () { cfg.contrast = +this.value; saveCfg(); };
    $("pause").onclick = function () {
      state.paused = !state.paused;
      state.follow = !state.paused;
      if (state.paused && state.cols.length) state.viewEnd = state.cols[state.cols.length - 1].t;
      this.textContent = state.paused ? "Devam" : "Duraklat";
    };
    $("live").onclick = function () {
      state.paused = false; state.follow = true; state.priceShift = 0;
      $("pause").textContent = "Duraklat";
    };
    $("mode").onchange = function () { state.mode = this.value; state.cols = []; };
    $("set-btn").onclick = function () { $("settings-pop").classList.toggle("hidden"); };
    $("settings").addEventListener("change", function (e) {
      var k = e.target.getAttribute("data-k");
      if (!k) return;
      cfg[k] = +e.target.value;
      saveCfg();
    });
    $("venues").addEventListener("change", function (e) {
      var id = e.target.getAttribute("data-feed");
      if (!id) return;
      V.setEnabled(id, e.target.checked);
    });
    $("log-btn").onclick = function () { document.body.classList.toggle("log-open"); };

    var drag = null;
    canvas.addEventListener("mousedown", function (e) {
      drag = { x: e.clientX, y: e.clientY, pan: state.panMs, shift: state.priceShift, end: state.viewEnd || Date.now() };
      state.follow = false;
      state.paused = true;
      $("pause").textContent = "Devam";
    });
    window.addEventListener("mouseup", function () { drag = null; });
    canvas.addEventListener("mousemove", function (e) {
      var rect = canvas.getBoundingClientRect();
      var x = e.clientX - rect.left, y = e.clientY - rect.top;
      state.hover = { x: x, y: y };
      if (drag) {
        var L = layout();
        var dt = -((e.clientX - drag.x) / Math.max(1, L.plotW)) * cfg.windowMin * 60 * 1000;
        state.viewEnd = drag.end + dt;
        var pr = priceRange();
        state.priceShift = drag.shift + ((e.clientY - drag.y) / Math.max(1, L.plotH)) * (pr.hi - pr.lo);
      }
      hoverInfo(x, y);
    });
    canvas.addEventListener("mouseleave", function () { state.hover = null; tip.classList.add("hidden"); });
    canvas.addEventListener("wheel", function (e) {
      e.preventDefault();
      if (e.shiftKey) {
        cfg.priceSpanPct = Math.min(3, Math.max(0.15, cfg.priceSpanPct * (e.deltaY > 0 ? 1.08 : 0.92)));
      } else {
        var opts = [1, 5, 15, 30];
        var ix = opts.indexOf(cfg.windowMin);
        if (ix < 0) ix = 1;
        ix = Math.max(0, Math.min(opts.length - 1, ix + (e.deltaY > 0 ? 1 : -1)));
        cfg.windowMin = opts[ix];
        $("window").value = String(cfg.windowMin);
      }
      saveCfg();
    }, { passive: false });
    window.addEventListener("resize", function () { state.dirty = true; });
  }

  function loop() {
    draw();
    requestAnimationFrame(loop);
  }

  function boot() {
    if (window.self !== window.top) document.body.classList.add("embedded");
    bind();
    fillSettings();
    renderLog();
    V.on("status", function () { renderVenues(); updateHud(); });
    V.on("trade", function (tr) {
      state.trades.push(tr);
      var ref = referenceFeed();
      if (!ref || tr.feed === ref.id) state.lastPrice = tr.price;
      var cut = Date.now() - HIST_MS;
      while (state.trades.length && state.trades[0].t < cut) state.trades.shift();
      if (state.trades.length > 80000) state.trades.splice(0, state.trades.length - 60000);
    });
    V.on("liq", function (lq) {
      state.liqs.push(lq);
      var cut = Date.now() - HIST_MS;
      while (state.liqs.length && state.liqs[0].t < cut) state.liqs.shift();
    });
    V.start();
    renderVenues();
    state.sampleTimer = setInterval(sample, SAMPLE_MS);
    requestAnimationFrame(loop);

    window.__strixHeatmap = {
      stats: function () { return V.stats(); },
      events: function () { return state.events.slice(); },
      cfg: function () { return Object.assign({}, cfg); },
      fps: function () { return state.fps; },
      cols: function () { return state.cols.length; },
      trades: function () { return state.trades.length; },
      last: function () { return { price: state.lastPrice, bid: state.bestBid, ask: state.bestAsk, mid: state.mid, wallThr: state.wallThr, median: state.median }; }
    };
  }

  boot();
})();
