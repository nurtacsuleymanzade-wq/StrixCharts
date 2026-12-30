/* StrixCharts · Big Trade · Duvar Çarpışması (v1)
 *
 * Live aggressive-trade bubbles + detection of big trades that hit an order-book wall.
 *  - Trades: Binance USDT-M aggTrade websocket (fstream .../market/ws/<sym>@aggTrade, fallback
 *    .../ws/<sym>@trade), optional Bybit linear + OKX swap aggregation. Seeded with recent
 *    Binance aggTrades (REST) so bubbles exist right after switching on.
 *  - "Big" = burst notional (same aggressor side, fills within ~300 ms) >= dynamic threshold:
 *    a percentile of recent burst sizes for the selected symbol, with a manual USD override.
 *  - Walls are NOT detected again here: wall levels come from the Order Book "Yorum Beyni"
 *    (window.__strixObBrain.walls()). A big burst whose price range reaches a wall on the
 *    opposite side (aggressive buys into an ask wall, aggressive sells into a bid wall) is a
 *    "Duvara çarptı" hit. After a short window the hit gets an outcome from live book changes:
 *    Emilim / Duvar tutuyor / Kırıldı / Duvar çekildi (blöf) / Belirsiz.
 *  - Outcomes emit explicit paper signals (LONG/SHORT, kâğıt üzerinde) with measured-only evidence
 *    from strix-ob-rulebook.json (no guessed probabilities). Live WS trades also feed OB Brain.
 *  - Panel starts closed; nothing is fetched or drawn while it is closed.
 */
(function () {
  "use strict";

  var LS = "strix_bigtrade_cfg_v1";
  var DEF = { pct: 99, manualUsd: 0, burstMs: 300, bubbles: true, labels: true, hitsOnly: false,
              bybit: false, okx: false, delta: false, outcomeSec: 30, apFeed: true };
  var cfg = load();
  function load() {
    var c = Object.assign({}, DEF);
    try { var s = JSON.parse(localStorage.getItem(LS) || "null"); if (s && typeof s === "object") Object.assign(c, s); } catch (e) {}
    c.pct = Math.min(99.9, Math.max(90, Number(c.pct) || 99));
    c.manualUsd = Math.max(0, Number(c.manualUsd) || 0);
    c.burstMs = Math.min(2000, Math.max(50, Number(c.burstMs) || 300));
    c.outcomeSec = Math.min(120, Math.max(10, Number(c.outcomeSec) || 30));
    return c;
  }
  function save() { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) {} }

  var MAX_BURSTS = 700;        // bubbles kept
  var MAX_BURST_STATS = 6000;  // burst sizes kept for the percentile
  var STATS_KEEP_MS = 20 * 60000;
  var MAX_HITS = 40;
  var DELTA_KEEP_MS = 30 * 60000;

  var S = {
    on: false, sym: "",
    ws: {}, wsState: {}, retry: {},
    bursts: [],            // finished + open big bursts (bubbles), oldest first
    closedRecent: [],      // recent closed bursts (to promote when the threshold becomes known)
    open: {},              // venue -> open burst
    stats: [],             // {t, n} burst notionals
    thr: 0, thrAuto: 0,
    hits: [],              // newest first
    delta: [],             // per-second {t, d, b, s}
    deltaMap: {},
    tradesSeen: 0, bigSeen: 0,
    lastPrice: 0,
    brainAsked: false,
    apLast: 0, apLine: null,
    panelSig: "",
    raf: 0, timer: 0,
    drawn: 0
  };

  // ------------------------------------------------------------------ helpers
  function getSymbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value.toUpperCase();
    return (new URLSearchParams(location.search).get("symbol") || "BTCUSDT").toUpperCase();
  }
  function baseAsset(sym) { return sym.replace(/USDT$|USDC$|BUSD$|USD$/i, "") || ""; }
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
  function fmtUsd(v) {
    var a = Math.abs(v);
    if (!isFinite(v)) return "—";
    var sign = v < 0 ? "−" : "";
    if (a >= 1e9) return sign + "$" + (a / 1e9).toFixed(2).replace(".", ",") + "B";
    if (a >= 1e6) return sign + "$" + (a / 1e6).toFixed(2).replace(".", ",") + "M";
    if (a >= 1e3) return sign + "$" + (a / 1e3).toFixed(0) + "K";
    return sign + "$" + Math.round(a);
  }
  function fmtQ(q) {
    if (!isFinite(q)) return "—";
    return q.toLocaleString("tr-TR", { maximumFractionDigits: q >= 100 ? 0 : (q >= 1 ? 2 : 3) });
  }
  function clock(ts) { return new Date(ts + 3 * 3600 * 1000).toISOString().slice(11, 19); }
  function quantile(arr, q) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(s.length * q))];
  }
  function brain() { return window.__strixObBrain || null; }

  // ------------------------------------------------------------------ threshold
  function recomputeThreshold() {
    var cut = Date.now() - STATS_KEEP_MS;
    while (S.stats.length && S.stats[0].t < cut) S.stats.shift();
    if (S.stats.length > MAX_BURST_STATS) S.stats.splice(0, S.stats.length - MAX_BURST_STATS);
    if (S.stats.length >= 40) {
      S.thrAuto = quantile(S.stats.map(function (x) { return x.n; }), cfg.pct / 100);
    }
    var prev = S.thr;
    S.thr = cfg.manualUsd > 0 ? cfg.manualUsd : S.thrAuto;
    if (S.thr > 0 && S.thr !== prev) {
      // promote recent bursts that qualify under the (new) threshold, e.g. right after seeding
      var cut = Date.now() - STATS_KEEP_MS;
      S.closedRecent.forEach(function (b) {
        if (!b.big && b.t1 >= cut && b.usd >= S.thr) { b.big = true; S.bigSeen++; addBubble(b); checkWallHit(b); }
      });
      S.bursts.sort(function (a, b) { return a.t0 - b.t0; });
    }
  }

  // ------------------------------------------------------------------ bursts
  // trade: {t(ms), p, q, buy(aggressor), venue}
  function onTrade(tr) {
    if (!S.on) return;
    S.tradesSeen++;
    S.lastPrice = tr.p;
    addDelta(tr);
    if (tr.venue === "binance" && !tr.seeded) {
      var br = brain();
      if (br && br.ingestTrade) br.ingestTrade({ sym: S.sym, t: tr.t, p: tr.p, q: tr.q, buy: tr.buy });
    }
    var o = S.open[tr.venue];
    // same aggressor, gap <= burst window, and the whole burst stays short (max 4x window, >= 1 s)
    if (o && o.buy === tr.buy && tr.t - o.t1 <= cfg.burstMs && tr.t - o.t0 <= Math.max(1000, cfg.burstMs * 4)) {
      o.t1 = Math.max(o.t1, tr.t);
      o.qty += tr.q; o.usd += tr.p * tr.q; o.n++;
      o.pMin = Math.min(o.pMin, tr.p); o.pMax = Math.max(o.pMax, tr.p);
      if (o.big) { o.price = o.usd / o.qty; checkWallHit(o); }
      return;
    }
    if (o) closeBurst(o);
    S.open[tr.venue] = { venue: tr.venue, buy: tr.buy, t0: tr.t, t1: tr.t, qty: tr.q, usd: tr.p * tr.q,
                         n: 1, pMin: tr.p, pMax: tr.p, price: tr.p, big: false, hit: null, closed: false };
  }
  function closeBurst(b) {
    if (b.closed) return;
    b.closed = true;
    if (S.open[b.venue] === b) delete S.open[b.venue];
    S.stats.push({ t: b.t1, n: b.usd });
    S.closedRecent.push(b);
    if (S.closedRecent.length > 3000) S.closedRecent.splice(0, S.closedRecent.length - 3000);
    if (!S.thr) recomputeThreshold();
    if (S.thr > 0 && b.usd >= S.thr) {
      if (!b.big) { b.big = true; S.bigSeen++; addBubble(b); }
      checkWallHit(b);
    }
  }
  function addBubble(b) {
    if (S.bursts.indexOf(b) >= 0) return;
    S.bursts.push(b);
    if (S.bursts.length > MAX_BURSTS) S.bursts.splice(0, S.bursts.length - MAX_BURSTS);
  }
  // open bursts that already exceed the threshold are shown immediately
  function flushOpen() {
    var now = Date.now();
    Object.keys(S.open).forEach(function (v) {
      var b = S.open[v];
      if (now - b.t1 > Math.max(cfg.burstMs, 250) + 50 || now - b.t0 > 3000) { closeBurst(b); return; }
      if (!b.big && S.thr > 0 && b.usd >= S.thr) { b.big = true; S.bigSeen++; addBubble(b); checkWallHit(b); }
    });
  }

  function addDelta(tr) {
    var sec = Math.floor(tr.t / 1000);
    var d = S.deltaMap[sec];
    if (!d) {
      d = S.deltaMap[sec] = { t: sec, d: 0 };
      S.delta.push(d);
      var cut = Math.floor(Date.now() / 1000) - DELTA_KEEP_MS / 1000;
      while (S.delta.length && S.delta[0].t < cut) { delete S.deltaMap[S.delta[0].t]; S.delta.shift(); }
    }
    d.d += (tr.buy ? 1 : -1) * tr.p * tr.q;
  }

  // ------------------------------------------------------------------ walls (from OB brain)
  function clusterTol() {
    try {
      var rb = brain() && brain().rulebook && brain().rulebook();
      var v = rb && rb.thresholds && Number(rb.thresholds.clusterUsd);
      if (isFinite(v) && v > 0) return v;
    } catch (e) {}
    return Math.max(2, S.lastPrice * 0.00004);
  }
  function liveWalls() {
    var b = brain();
    if (!b || !b.walls) return [];
    var st = b.state ? b.state() : null;
    if (st && st.sym && st.sym !== S.sym) return [];
    return b.walls().filter(function (w) { return w && isFinite(w.price); });
  }
  function brainActive() {
    var b = brain();
    var st = b && b.state ? b.state() : null;
    return !!(st && st.active && st.depthOk);
  }
  function sizeAround(w) {
    var b = brain();
    var st = b && b.state ? b.state() : null;
    if (!st || !st.book) return null;
    var lv = w.side === "bid" ? st.book.bids : st.book.asks;
    var tol = clusterTol(), sum = 0;
    for (var i = 0; i < lv.length; i++) if (Math.abs(lv[i][0] - w.price) <= tol) sum += lv[i][1];
    return sum;
  }

  function checkWallHit(b) {
    if (b.hit || !b.big) return;
    var walls = liveWalls();
    if (!walls.length) return;
    var tol = clusterTol();
    var wantSide = b.buy ? "ask" : "bid";
    var best = null;
    for (var i = 0; i < walls.length; i++) {
      var w = walls[i];
      if (w.side !== wantSide) continue;
      // wall must still have been present around the burst (not long gone)
      if (w.done && w.resolvedAt && w.resolvedAt < b.t0 - 5000) continue;
      var reach = b.buy ? (b.pMax >= w.price - tol) : (b.pMin <= w.price + tol);
      var started = b.buy ? (b.pMin <= w.price + tol) : (b.pMax >= w.price - tol);
      if (!reach || !started) continue;
      var ref = w.engagedAt ? Math.max(w.sizeBefore || 0, w.peakQty || 0) : Math.max(w.peakQty || 0, w.curQty || 0);
      if (!(ref > 0)) continue;
      if (!best || Math.abs(w.price - b.price) < Math.abs(best.price - b.price)) best = w;
    }
    if (!best) return;
    var w = best;
    // merge with a recent hit on the same wall (same attack)
    for (var j = 0; j < S.hits.length; j++) {
      var h0 = S.hits[j];
      if (h0.wallKey === w.key && b.t0 - h0.tLast <= 20000) {
        h0.usd += b.usd; h0.qty += b.qty; h0.tLast = b.t1; h0.parts++;
        h0.pMin = Math.min(h0.pMin, b.pMin); h0.pMax = Math.max(h0.pMax, b.pMax);
        b.hit = h0;
        S.panelSig = "";
        return;
      }
    }
    var sizeNow = sizeAround(w);
    var hit = {
      id: "h" + b.t0 + "_" + Math.round(w.price * 100),
      t: b.t0, tLast: b.t1, wallKey: w.key, wallSide: w.side, wallPrice: w.price,
      buy: b.buy, usd: b.usd, qty: b.qty, parts: 1, venue: b.venue,
      pMin: b.pMin, pMax: b.pMax, price: b.buy ? b.pMax : b.pMin,
      wallQty0: Math.max(w.curQty || 0, sizeNow || 0, w.engagedAt ? 0 : (w.peakQty || 0) * 0.5),
      wallPeak: Math.max(w.peakQty || 0, w.sizeBefore || 0),
      wallMedianMult: Math.max(w.peakMedianMult || 0, w.medianMult || 0),
      eatRate: w.eatRate || 0, gonePctRecent: w.gonePctRecent || 0, refills: w.refills || 0,
      minQty: sizeNow == null ? (w.curQty || 0) : sizeNow,
      outcome: "", outcomeTs: 0, signal: null, detail: "", simulated: !!b.simulated
    };
    b.hit = hit;
    S.hits.unshift(hit);
    if (S.hits.length > MAX_HITS) S.hits.length = MAX_HITS;
    S.panelSig = "";
    feedAsistan(hit, "hit");
  }

  var OUT = {
    absorption: { label: "Emilim", kind: "absorption", color: "#f59e0b" },
    holding: { label: "Duvar tutuyor", kind: "holding", color: "#38bdf8" },
    broken: { label: "Kırıldı", kind: "broken", color: "#ef4444" },
    bluff: { label: "Duvar çekildi (blöf)", kind: "bluff", color: "#a78bfa" },
    unclear: { label: "Belirsiz", kind: "", color: "#94a3b8" }
  };
  function probText(kind, setupKey) {
    try {
      var b = brain();
      if (b && b.rulebook && b.evidenceInfo) {
        var rb = b.rulebook();
        if (setupKey && rb && rb.setups && rb.setups[setupKey]) return b.evidenceInfo(rb.setups[setupKey]).text;
        if (kind && rb && rb.labels && rb.labels[kind]) return b.evidenceInfo(rb.labels[kind]).text;
      }
    } catch (e) {}
    return "veri birikiyor (n=0)";
  }

  function resolveHits() {
    var now = Date.now();
    var walls = liveWalls();
    var b = brain();
    var st = b && b.state ? b.state() : null;
    S.hits.forEach(function (h) {
      if (h.outcome) return;
      var w = null;
      for (var i = 0; i < walls.length; i++) if (walls[i].key === h.wallKey) { w = walls[i]; break; }
      var cur = w ? sizeAround(w) : null;
      if (cur == null && w) cur = w.curQty;
      if (cur != null) h.minQty = Math.min(h.minQty, cur);
      var px = S.lastPrice || (st && st.mid) || 0;
      var through = h.wallSide === "ask" ? px > h.wallPrice + Math.max(3, h.wallPrice * 0.00006)
                                         : px < h.wallPrice - Math.max(3, h.wallPrice * 0.00006);
      var age = now - h.tLast;
      var ref = Math.max(h.wallQty0, h.wallPeak * 0.5);
      // brain's own classification wins when it has one for this wall after the hit
      if (w && w.outcome && w.resolvedAt && w.resolvedAt >= h.t - 3000 &&
          (w.outcome === "broken" || w.outcome === "absorption" || w.outcome === "holding" || w.outcome === "bluff")) {
        if (w.outcome === "broken" || w.outcome === "bluff" || age >= 8000) {
          return setOutcome(h, w.outcome, now, "Yorum Beyni sınıflandırması");
        }
      }
      if (through && (cur == null || cur <= 0.3 * ref) && age >= 4000) {
        return setOutcome(h, "broken", now, "Fiyat duvarın ötesine geçti, duvarda kalan " + fmtQ(cur || 0));
      }
      if (age < cfg.outcomeSec * 1000) return;
      if (cur != null && cur <= 0.35 * ref && !through) {
        return setOutcome(h, "bluff", now, "Duvar büyük ölçüde kayboldu ama fiyat geçmedi");
      }
      if (!through && cur != null && cur >= 0.45 * ref) {
        var eaten = h.qty >= 0.15 * ref || h.minQty <= 0.7 * ref;
        return setOutcome(h, eaten ? "absorption" : "holding", now,
          "Duvarda kalan " + fmtQ(cur) + " / önce " + fmtQ(ref) + " " + baseAsset(S.sym));
      }
      if (through) return setOutcome(h, "broken", now, "Fiyat duvarın ötesinde");
      setOutcome(h, "unclear", now, cur == null ? "Duvar artık izlenmiyor" : "Net sonuç yok");
    });
  }
  function setOutcome(h, kind, now, detail) {
    h.outcome = kind; h.outcomeTs = now; h.detail = detail || "";
    var b = brain();
    if (b && b.evaluateSignal && kind && kind !== "unclear") {
      var walls = liveWalls();
      var w = null;
      for (var i = 0; i < walls.length; i++) if (walls[i].key === h.wallKey) { w = walls[i]; break; }
      var fakeW = w || {
        side: h.wallSide, price: h.wallPrice, sizeBefore: h.wallQty0, peakQty: h.wallPeak,
        curQty: h.minQty, medianMult: h.wallMedianMult, peakMedianMult: h.wallMedianMult,
        traded: h.qty, refills: h.refills || 0, fastRefills: 0, eatRate: h.eatRate || 0
      };
      h.eatRate = fakeW.eatRate || h.eatRate || 0;
      h.gonePctRecent = fakeW.gonePctRecent || h.gonePctRecent || 0;
      h.refills = fakeW.refills || h.refills || 0;
      h.signal = b.evaluateSignal(fakeW, kind);
    }
    S.panelSig = "";
    feedAsistan(h, "outcome");
  }

  // ------------------------------------------------------------------ Asistan+ (one short line, ≤1 / 60 s)
  function feedAsistan(h, phase) {
    if (!cfg.apFeed) return;
    var now = Date.now();
    if (now - S.apLast < 60000 && phase !== "outcome") return;
    if (now - S.apLast < 60000 && S.apLine && S.apLine.id === h.id && S.apLine.phase === "outcome") return;
    var sideTxt = h.wallSide === "ask" ? "satış duvarına" : "alış duvarına";
    var txt;
    if (phase === "hit" || !h.outcome) {
      txt = "Big Trade " + fmtUsd(h.usd) + " " + (h.buy ? "agresif alış" : "agresif satış") + " " + fmtP(h.wallPrice) + " " + sideTxt + " çarptı, sonuç bekleniyor.";
    } else if (h.signal) {
      txt = h.signal.headline + " (kâğıt üzerinde) · " + fmtUsd(h.usd) + " → " + fmtP(h.wallPrice) + " " + sideTxt + ": " + OUT[h.outcome].label + ". " + h.signal.mechanism;
    } else {
      txt = "Big Trade " + fmtUsd(h.usd) + " → " + fmtP(h.wallPrice) + " " + sideTxt + " çarptı: " + OUT[h.outcome].label + ".";
    }
    S.apLast = now;
    S.apLine = { id: h.id, phase: h.outcome ? "outcome" : "hit", ts: now, text: txt, prob: h.signal ? h.signal.evidence.text : probText(h.outcome ? OUT[h.outcome].kind : "") };
  }
  function renderAsistan() {
    var card = document.getElementById("stx-ap-card");
    if (!card || card.classList.contains("hidden")) return;
    var body = card.querySelector(".stx-ap-body");
    if (!body) return;
    var all = body.querySelectorAll("[data-bt-ap]");
    for (var k = 1; k < all.length; k++) all[k].remove();
    var ex = all[0] || null;
    var line = S.apLine;
    if (!S.on || !line || Date.now() - line.ts > 5 * 60000) { if (ex) ex.remove(); return; }
    var html = "<div class='stx-bt-ap-l'><b>💥 Big Trade · Duvar</b> <i>" + esc(clock(line.ts)) + "</i> " + esc(line.text) +
      " <em>(" + esc(line.prob) + ")</em></div>";
    if (ex && ex.innerHTML === html) return;
    if (!ex) {
      ex = document.createElement("div");
      ex.className = "stx-bt-ap";
      ex.setAttribute("data-bt-ap", "1");
    }
    var brainBlk = body.querySelector("[data-ob-brain-ap]");
    if (brainBlk && brainBlk.parentNode) { if (ex.previousSibling !== brainBlk) brainBlk.parentNode.insertBefore(ex, brainBlk.nextSibling); }
    else if (!ex.parentNode) {
      var why = body.querySelector(".stx-ap-why");
      if (why && why.parentNode) why.parentNode.insertBefore(ex, why.nextSibling); else body.appendChild(ex);
    }
    ex.innerHTML = html;
  }

  // ------------------------------------------------------------------ sockets
  function setWsState(v, s) { S.wsState[v] = s; S.panelSig = ""; }
  function closeWs(v) {
    var ws = S.ws[v];
    if (ws) { try { ws.onclose = null; ws.close(); } catch (e) {} }
    delete S.ws[v];
    clearTimeout(S.retry[v]);
  }
  function scheduleReconnect(v, fn) {
    if (!S.on) return;
    clearTimeout(S.retry[v]);
    S.retry[v] = setTimeout(function () { if (S.on) fn(); }, 4000);
  }
  function connectBinance() {
    var sym = S.sym.toLowerCase();
    var urls = ["wss://fstream.binance.com/market/ws/" + sym + "@aggTrade", "wss://fstream.binance.com/ws/" + sym + "@trade"];
    var idx = 0;
    function open() {
      if (!S.on) return;
      var url = urls[idx % urls.length];
      var got = false;
      var ws;
      try { ws = new WebSocket(url); } catch (e) { setWsState("binance", "hata"); return; }
      S.ws.binance = ws;
      setWsState("binance", "bağlanıyor");
      var watch = setTimeout(function () { if (!got && S.ws.binance === ws) { idx++; try { ws.close(); } catch (e) {} } }, 8000);
      ws.onopen = function () { setWsState("binance", "bağlı"); };
      ws.onmessage = function (m) {
        if (S.ws.binance !== ws || getSymbol() !== S.sym) return;
        got = true;
        try {
          var d = JSON.parse(m.data); if (d.data) d = d.data;
          if (!d || (d.e !== "aggTrade" && d.e !== "trade")) return;
          if (d.X && d.X !== "MARKET") return;
          if (!S.firstLiveT) S.firstLiveT = Number(d.T);
          onTrade({ t: Number(d.T), p: parseFloat(d.p), q: parseFloat(d.q), buy: !d.m, venue: "binance" });
        } catch (e) {}
      };
      ws.onclose = function () {
        clearTimeout(watch);
        if (S.ws.binance !== ws) return;
        if (!got) idx++;
        setWsState("binance", "koptu");
        scheduleReconnect("binance", open);
      };
      ws.onerror = function () {};
    }
    open();
  }
  function connectBybit() {
    function open() {
      if (!S.on || !cfg.bybit) return;
      var ws;
      try { ws = new WebSocket("wss://stream.bybit.com/v5/public/linear"); } catch (e) { return; }
      S.ws.bybit = ws;
      var ping;
      setWsState("bybit", "bağlanıyor");
      ws.onopen = function () {
        ws.send(JSON.stringify({ op: "subscribe", args: ["publicTrade." + S.sym] }));
        setWsState("bybit", "bağlı");
        ping = setInterval(function () { try { ws.send(JSON.stringify({ op: "ping" })); } catch (e) {} }, 20000);
      };
      ws.onmessage = function (m) {
        if (S.ws.bybit !== ws) return;
        try {
          var d = JSON.parse(m.data);
          if (!d.topic || d.topic.indexOf("publicTrade.") !== 0 || !Array.isArray(d.data)) return;
          d.data.forEach(function (x) {
            onTrade({ t: Number(x.T), p: parseFloat(x.p), q: parseFloat(x.v), buy: x.S === "Buy", venue: "bybit" });
          });
        } catch (e) {}
      };
      ws.onclose = function () { clearInterval(ping); if (S.ws.bybit !== ws) return; setWsState("bybit", "koptu"); scheduleReconnect("bybit", open); };
    }
    open();
  }
  // OKX swap sizes are in contracts; ctVal converts to base units.
  var okxCtVal = {};
  function okxContract(sym) {
    var inst = baseAsset(sym) + "-USDT-SWAP";
    if (okxCtVal[inst]) return Promise.resolve({ inst: inst, ct: okxCtVal[inst] });
    return fetch("https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=" + inst).then(function (r) { return r.json(); }).then(function (j) {
      var ct = j && j.data && j.data[0] ? parseFloat(j.data[0].ctVal) : NaN;
      if (!(ct > 0)) ct = 1;
      okxCtVal[inst] = ct;
      return { inst: inst, ct: ct };
    }).catch(function () { return { inst: inst, ct: NaN }; });
  }
  function connectOkx() {
    var sym = S.sym;
    okxContract(sym).then(function (info) {
      if (!S.on || !cfg.okx || sym !== S.sym || !(info.ct > 0)) return;
      (function open() {
        if (!S.on || !cfg.okx) return;
        var ws;
        try { ws = new WebSocket("wss://ws.okx.com:8443/ws/v5/public"); } catch (e) { return; }
        S.ws.okx = ws;
        var ping;
        setWsState("okx", "bağlanıyor");
        ws.onopen = function () {
          ws.send(JSON.stringify({ op: "subscribe", args: [{ channel: "trades", instId: info.inst }] }));
          setWsState("okx", "bağlı");
          ping = setInterval(function () { try { ws.send("ping"); } catch (e) {} }, 20000);
        };
        ws.onmessage = function (m) {
          if (S.ws.okx !== ws || m.data === "pong") return;
          try {
            var d = JSON.parse(m.data);
            if (!d.arg || d.arg.channel !== "trades" || !Array.isArray(d.data)) return;
            d.data.forEach(function (x) {
              onTrade({ t: Number(x.ts), p: parseFloat(x.px), q: parseFloat(x.sz) * info.ct, buy: x.side === "buy", venue: "okx" });
            });
          } catch (e) {}
        };
        ws.onclose = function () { clearInterval(ping); if (S.ws.okx !== ws) return; setWsState("okx", "koptu"); scheduleReconnect("okx", open); };
      })();
    });
  }

  // Seed recent Binance aggTrades so the threshold and bubbles are ready immediately.
  function seed(sym) {
    return fetch("https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + encodeURIComponent(sym) + "&limit=1000").then(function (r) { return r.ok ? r.json() : []; }).then(function (arr) {
      if (!Array.isArray(arr) || !arr.length || sym !== S.sym || !S.on) return null;
      var first = Number(arr[0].a);
      if (first > 1000) {
        return fetch("https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + encodeURIComponent(sym) + "&limit=1000&fromId=" + (first - 1000)).then(function (r) { return r.ok ? r.json() : []; }).then(function (prev) {
          return (Array.isArray(prev) ? prev.filter(function (x) { return Number(x.a) < first; }) : []).concat(arr);
        }).catch(function () { return arr; });
      }
      return arr;
    }).then(function (arr) {
      if (!arr || sym !== S.sym || !S.on) return;
      var lastLive = S.firstLiveId || Infinity;
      arr.forEach(function (a) {
        if (S.firstLiveT && Number(a.T) >= S.firstLiveT) return;
        onTrade({ t: Number(a.T), p: parseFloat(a.p), q: parseFloat(a.q), buy: !a.m, venue: "binance", seeded: true });
      });
      var o = S.open.binance; if (o) closeBurst(o);
      recomputeThreshold();
      // re-evaluate seeded bubbles against threshold (threshold known only after stats exist)
      S.panelSig = "";
    }).catch(function () {});
  }

  // ------------------------------------------------------------------ chart drawing
  var canvas = null, strip = null;
  function chartParts() {
    var o = window.orderflow;
    if (!o || !o.chart || !o.candleSeries || !o.candles || !o.candles.t || o.candles.t.length < 2) return null;
    return { o: o, c: o.candles };
  }
  function xOfTime(ts, c, tsec) {
    var t = c.t, n = t.length;
    // binary search: last index with t[i] <= tsec
    var lo = 0, hi = n - 1;
    if (tsec < t[0]) return null;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (t[mid] <= tsec) lo = mid; else hi = mid - 1; }
    var i = lo;
    var xi = ts.timeToCoordinate(t[i]);
    var span = i + 1 < n ? (t[i + 1] - t[i]) : (i > 0 ? t[i] - t[i - 1] : 60);
    var xj, frac;
    if (i + 1 < n) { xj = ts.timeToCoordinate(t[i + 1]); frac = span > 0 ? (tsec - t[i]) / span : 0; }
    else {
      var xp = i > 0 ? ts.timeToCoordinate(t[i - 1]) : null;
      if (xi == null || xp == null) return xi;
      xj = xi + (xi - xp); frac = span > 0 ? (tsec - t[i]) / span : 0;
    }
    if (xi == null) return null;
    if (xj == null) return xi;
    return xi + (xj - xi) * Math.max(0, Math.min(1.5, frac));
  }
  function syncCanvas(cvs, el) {
    var w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return null;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cvs.width !== pw || cvs.height !== ph) { cvs.width = pw; cvs.height = ph; cvs.style.width = w + "px"; cvs.style.height = h + "px"; }
    var ctx = cvs.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }
  function radius(usd) {
    var ref = S.thr > 0 ? S.thr : 1;
    var r = 5 + 9 * Math.sqrt(Math.max(0, usd / ref - 1)) * 0.6 + 3 * Math.log10(Math.max(1, usd / ref));
    return Math.max(4, Math.min(26, r));
  }

  function draw() {
    S.raf = 0;
    if (!S.on) return;
    var el = document.getElementById("chart");
    var cp = chartParts();
    if (el && canvas && cp) {
      var sc = syncCanvas(canvas, el);
      if (sc) drawBubbles(sc, cp);
    }
    if (el && strip) {
      if (cfg.delta) { strip.classList.remove("hidden"); var ss = syncCanvas(strip, el); if (ss && cp) drawDelta(ss, cp); }
      else strip.classList.add("hidden");
    }
    S.raf = requestAnimationFrame(draw);
  }

  function drawBubbles(sc, cp) {
    if (!cfg.bubbles) { S.drawn = 0; return; }
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = cp.o.chart.timeScale(), series = cp.o.candleSeries, c = cp.c;
    var rightEdge = w - 64;
    var maxUsd = 0;
    S.bursts.forEach(function (b) { if (b.usd > maxUsd) maxUsd = b.usd; });
    var drawn = 0;
    var list = S.bursts.filter(function (b) {
      if (cfg.hitsOnly && !b.hit) return false;
      if (S.thr > 0 && b.usd < S.thr && !b.hit) return false;
      return true;
    }).sort(function (a, b) { return b.usd - a.usd; }); // big ones underneath? draw big first so small stay visible
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    // 1) place bubbles
    var placed = [];
    list.forEach(function (b) {
      var x = xOfTime(ts, c, (b.t0 + b.t1) / 2000);
      if (x == null || x < -30 || x > rightEdge + 10) return;
      var pr = b.hit ? b.hit.wallPrice : (b.buy ? b.pMax : b.pMin);
      var y = series.priceToCoordinate(b.price);
      if (b.hit) { var yw = series.priceToCoordinate(pr); if (yw != null) y = yw; }
      if (y == null || y < -30 || y > h + 30) return;
      var r = radius(b.usd);
      // hide a smaller bubble that sits almost on top of an already placed bigger one (same candle cluster)
      var covered = placed.some(function (q) {
        var dx = q.x - x, dy = q.y - y;
        return Math.sqrt(dx * dx + dy * dy) < q.r * 0.75 && !b.hit;
      });
      if (covered && !b.hit) return;
      placed.push({ b: b, x: x, y: y, r: r });
    });
    // 2) draw bubbles (bigger first), then labels with simple collision avoidance
    var labelBoxes = [];
    function placeLabel(x, ly, tw, th, dir) {
      var y0 = ly;
      for (var tries = 1; tries <= 10; tries++) {
        var box = { x1: x - tw / 2 - 1, x2: x + tw / 2 + 1, y1: ly - th / 2 - 1, y2: ly + th / 2 + 1 };
        var clash = labelBoxes.some(function (q) { return !(box.x2 < q.x1 || box.x1 > q.x2 || box.y2 < q.y1 || box.y1 > q.y2); });
        if (!clash && ly >= 8 && ly <= h - 20) { labelBoxes.push(box); return ly; }
        ly = y0 + dir * tries * (th + 2);
      }
      labelBoxes.push({ x1: x - tw / 2, x2: x + tw / 2, y1: ly - th / 2, y2: ly + th / 2 });
      return ly;
    }
    placed.sort(function (a, b) { return b.b.usd - a.b.usd; });
    placed.forEach(function (P) {
      var b = P.b, x = P.x, y = P.y, r = P.r;
      var col = b.buy ? "#22c55e" : "#ef4444";
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = b.buy ? "rgba(34,197,94,0.38)" : "rgba(239,68,68,0.38)";
      ctx.fill();
      ctx.lineWidth = b.n > 1 ? 1.2 : 1.8;
      ctx.strokeStyle = col;
      ctx.stroke();
      if (b.hit) {
        var oc = b.hit.outcome ? OUT[b.hit.outcome].color : "#facc15";
        ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.lineWidth = 2.2; ctx.strokeStyle = oc; ctx.stroke();
        var lab = b.hit.outcome ? OUT[b.hit.outcome].label : "Duvara çarptı";
        ctx.font = "800 10px Inter, system-ui, sans-serif";
        var tw = ctx.measureText(lab).width + 10;
        var ly = b.buy ? y - r - 14 : y + r + 14;
        ly = placeLabel(x, ly, tw, 14, b.buy ? -1 : 1);
        ctx.fillStyle = "rgba(10,14,22,0.88)";
        ctx.fillRect(x - tw / 2, ly - 7, tw, 14);
        ctx.strokeStyle = oc; ctx.lineWidth = 1; ctx.strokeRect(x - tw / 2, ly - 7, tw, 14);
        ctx.fillStyle = oc; ctx.fillText(lab, x, ly);
      }
      if (cfg.labels && (r >= 9 || b.hit)) {
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(fmtUsd(b.usd), x, y);
      }
      if (b.venue !== "binance" && r >= 8) {
        ctx.font = "700 8px Inter, system-ui, sans-serif";
        ctx.fillStyle = "#cbd5e1";
        ctx.fillText(b.venue === "bybit" ? "BY" : "OKX", x, y + r + 6);
      }
      drawn++;
    });
    S.drawn = drawn;
  }

  function drawDelta(sc, cp) {
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = cp.o.chart.timeScale(), c = cp.c;
    var rightEdge = w - 64;
    var H = 46, top = h - H - 22;
    if (!S.delta.length) return;
    // CVD over kept window, sampled per candle bucket
    var bars = [];
    var step = c.t.length > 1 ? c.t[c.t.length - 1] - c.t[c.t.length - 2] : 60;
    var map = {};
    var cum = 0;
    for (var i = 0; i < S.delta.length; i++) {
      var d = S.delta[i];
      cum += d.d;
      var k = Math.floor(d.t / step) * step;
      if (!map[k]) { map[k] = { t: k, d: 0, cvd: 0 }; bars.push(map[k]); }
      map[k].d += d.d; map[k].cvd = cum;
    }
    if (!bars.length) return;
    var mx = 0, cmin = Infinity, cmax = -Infinity;
    bars.forEach(function (b) { mx = Math.max(mx, Math.abs(b.d)); cmin = Math.min(cmin, b.cvd); cmax = Math.max(cmax, b.cvd); });
    ctx.fillStyle = "rgba(10,14,22,0.55)";
    ctx.fillRect(0, top, rightEdge, H);
    var midY = top + H / 2;
    var bw = Math.max(1, Math.min(8, (rightEdge / Math.max(20, bars.length)) * 0.6));
    bars.forEach(function (b) {
      var x = xOfTime(ts, c, b.t + step / 2);
      if (x == null || x < 0 || x > rightEdge) return;
      var bh = mx > 0 ? (Math.abs(b.d) / mx) * (H / 2 - 3) : 0;
      ctx.fillStyle = b.d >= 0 ? "rgba(34,197,94,0.75)" : "rgba(239,68,68,0.75)";
      ctx.fillRect(x - bw / 2, b.d >= 0 ? midY - bh : midY, bw, bh);
    });
    if (cmax > cmin) {
      ctx.beginPath(); ctx.strokeStyle = "#facc15"; ctx.lineWidth = 1.3;
      var st = false;
      bars.forEach(function (b) {
        var x = xOfTime(ts, c, b.t + step / 2);
        if (x == null || x < 0 || x > rightEdge) return;
        var y = top + H - 3 - ((b.cvd - cmin) / (cmax - cmin)) * (H - 6);
        if (!st) { ctx.moveTo(x, y); st = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
    var last = bars[bars.length - 1];
    ctx.font = "700 9.5px Inter, system-ui, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText("Delta (mum) · CVD " + fmtUsd(last.cvd) + " · canlı akış", 6, top + 2);
  }

  // ------------------------------------------------------------------ panel
  var panel = null, btn = null, body = null;
  function buildUi() {
    var tb = document.querySelector(".tb-features");
    var chartEl = document.getElementById("chart");
    if (!tb || !chartEl) return false;
    canvas = document.createElement("canvas");
    canvas.className = "stx-canvas stx-bt-overlay hidden";
    chartEl.appendChild(canvas);
    strip = document.createElement("canvas");
    strip.className = "stx-canvas stx-bt-strip hidden";
    chartEl.appendChild(strip);

    btn = document.createElement("button");
    btn.id = "bt-toggle";
    btn.type = "button";
    btn.className = "btn stx-bt-btn";
    btn.textContent = "Big Trade ▾";
    btn.title = "Big Trade · Duvar Çarpışması: canlı büyük agresif işlem baloncukları ve emir duvarına çarpan büyük işlemler (başlangıçta kapalı)";
    tb.appendChild(btn);

    panel = document.createElement("div");
    panel.id = "stx-bt-panel";
    panel.className = "stx-bt-panel hidden";
    panel.innerHTML =
      "<div class='stx-bt-head'><div class='stx-bt-title'>💥 Big Trade · Duvar Çarpışması <span data-bt-sym></span></div>" +
      "<div class='stx-bt-acts'><button type='button' data-bt-close title='Kapat'>✕</button></div></div>" +
      "<div class='stx-bt-body'>" +
      "<div class='stx-bt-status' data-bt-status></div>" +
      "<div class='stx-bt-ctl'>" +
      "<label title='Son ~20 dakikadaki işlem patlamalarının (aynı yönde ~300 ms içindeki dolumlar) büyüklük yüzdeliği. Yüksek = daha az, daha büyük baloncuk.'>Otomatik eşik <select data-bt-pct>" +
      "<option value='97'>Büyük (%97)</option><option value='99'>Çok büyük (%99)</option><option value='99.5'>Dev (%99,5)</option><option value='99.8'>Sadece en dev (%99,8)</option></select></label>" +
      "<label title='Doluysa otomatik eşik yerine bu USD değeri kullanılır. Boş = otomatik.'>Elle eşik ($) <input data-bt-manual type='number' min='0' step='1000' placeholder='otomatik' /></label>" +
      "<label title='Aynı yöndeki dolumlar bu süre içinde tek büyük işlem sayılır'>Birleştirme <input data-bt-burst type='number' min='50' max='2000' step='50' /> ms</label>" +
      "<label title='Çarpışmadan sonra sonucun (emilim / kırıldı) değerlendirildiği süre'>Sonuç süresi <input data-bt-out type='number' min='10' max='120' step='5' /> sn</label>" +
      "</div>" +
      "<div class='stx-bt-checks'>" +
      "<label><input type='checkbox' data-bt-bubbles /> Baloncuklar</label>" +
      "<label><input type='checkbox' data-bt-labels /> $ etiketi</label>" +
      "<label><input type='checkbox' data-bt-hitsonly /> Sadece duvara çarpanlar</label>" +
      "<label><input type='checkbox' data-bt-delta /> Delta/CVD şeridi</label>" +
      "<label title='Bybit USDT perpetual işlemlerini de ekler'><input type='checkbox' data-bt-bybit /> Bybit</label>" +
      "<label title='OKX USDT swap işlemlerini de ekler'><input type='checkbox' data-bt-okx /> OKX</label>" +
      "<label title='Asistan+ açıkken en fazla dakikada bir kısa satır ekler'><input type='checkbox' data-bt-ap /> Asistan+ satırı</label>" +
      "</div>" +
      "<div class='stx-bt-legend'><i class='b'></i> agresif alış &nbsp;<i class='s'></i> agresif satış &nbsp;<i class='h'></i> duvara çarptı &nbsp;<i class='m'></i> ince halka = birleşik dolum</div>" +
      "<div class='stx-bt-sec'>Duvara çarpan büyük işlemler</div>" +
      "<div class='stx-bt-hits' data-bt-hits></div>" +
      "<div class='stx-bt-sec'>Son büyük işlemler</div>" +
      "<div class='stx-bt-recent' data-bt-recent></div>" +
      "<div class='stx-bt-note'>Duvarlar Order Book <b>Yorum Beyni</b>'nin izlediği duvarlardır (ayrı duvar tespiti yok). Canlı işlem akışı erime hızını besler; sinyaller <b>kâğıt üzerinde</b> eşik bazlıdır ve kanıt oranı yalnızca ölçülen veriyle gösterilir.</div>" +
      "</div>";
    document.body.appendChild(panel);
    body = panel.querySelector(".stx-bt-body");

    // place under toolbar, right side
    function place() {
      var top = 110;
      var hd = document.querySelector("header.toolbar");
      if (hd) top = Math.round(hd.getBoundingClientRect().bottom) + 10;
      panel.style.top = top + "px";
      panel.style.left = Math.max(8, window.innerWidth - 410) + "px";
    }
    place();
    window.addEventListener("resize", place);
    makeDrag(panel, panel.querySelector(".stx-bt-head"));

    btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOn(!S.on); });
    panel.querySelector("[data-bt-close]").addEventListener("click", function () { setOn(false); });

    var q = function (s) { return panel.querySelector(s); };
    q("[data-bt-pct]").value = String(cfg.pct);
    if (!q("[data-bt-pct]").value) q("[data-bt-pct]").value = "99";
    q("[data-bt-manual]").value = cfg.manualUsd > 0 ? String(cfg.manualUsd) : "";
    q("[data-bt-burst]").value = String(cfg.burstMs);
    q("[data-bt-out]").value = String(cfg.outcomeSec);
    q("[data-bt-bubbles]").checked = !!cfg.bubbles;
    q("[data-bt-labels]").checked = !!cfg.labels;
    q("[data-bt-hitsonly]").checked = !!cfg.hitsOnly;
    q("[data-bt-delta]").checked = !!cfg.delta;
    q("[data-bt-bybit]").checked = !!cfg.bybit;
    q("[data-bt-okx]").checked = !!cfg.okx;
    q("[data-bt-ap]").checked = !!cfg.apFeed;
    panel.addEventListener("change", function (ev) {
      var t = ev.target;
      if (!t) return;
      if (t.hasAttribute("data-bt-pct")) cfg.pct = Number(t.value) || 99;
      else if (t.hasAttribute("data-bt-manual")) cfg.manualUsd = Math.max(0, Number(t.value) || 0);
      else if (t.hasAttribute("data-bt-burst")) cfg.burstMs = Math.min(2000, Math.max(50, Number(t.value) || 300));
      else if (t.hasAttribute("data-bt-out")) cfg.outcomeSec = Math.min(120, Math.max(10, Number(t.value) || 30));
      else if (t.hasAttribute("data-bt-bubbles")) cfg.bubbles = !!t.checked;
      else if (t.hasAttribute("data-bt-labels")) cfg.labels = !!t.checked;
      else if (t.hasAttribute("data-bt-hitsonly")) cfg.hitsOnly = !!t.checked;
      else if (t.hasAttribute("data-bt-delta")) cfg.delta = !!t.checked;
      else if (t.hasAttribute("data-bt-ap")) cfg.apFeed = !!t.checked;
      else if (t.hasAttribute("data-bt-bybit")) { cfg.bybit = !!t.checked; if (S.on) { if (cfg.bybit) connectBybit(); else { closeWs("bybit"); delete S.wsState.bybit; } } }
      else if (t.hasAttribute("data-bt-okx")) { cfg.okx = !!t.checked; if (S.on) { if (cfg.okx) connectOkx(); else { closeWs("okx"); delete S.wsState.okx; } } }
      save();
      recomputeThreshold();
      S.panelSig = "";
      renderPanel();
    });
    return true;
  }
  function makeDrag(el, handle) {
    handle.addEventListener("mousedown", function (e) {
      if (e.target.closest("button")) return;
      var r = el.getBoundingClientRect();
      var dx = e.clientX - r.left, dy = e.clientY - r.top;
      function mv(ev) {
        el.style.left = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - dx)) + "px";
        el.style.top = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - dy)) + "px";
      }
      function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
      window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
      e.preventDefault();
    });
  }

  function renderPanel() {
    if (!panel || !S.on) return;
    var unit = baseAsset(S.sym);
    var walls = liveWalls().filter(function (w) { return !w.done; });
    var stTxt = ["Binance " + (S.wsState.binance || "—")];
    if (cfg.bybit) stTxt.push("Bybit " + (S.wsState.bybit || "—"));
    if (cfg.okx) stTxt.push("OKX " + (S.wsState.okx || "—"));
    var thrTxt = S.thr > 0 ? fmtUsd(S.thr) + (cfg.manualUsd > 0 ? " (elle)" : " (otomatik %" + String(cfg.pct).replace(".", ",") + ")") : "hesaplanıyor";
    var wallTxt = brainActive() ? (walls.length + " duvar izleniyor") : "duvar verisi bekleniyor (Yorum Beyni)";
    var status = "<b>Eşik:</b> " + esc(thrTxt) + " · <b>Akış:</b> " + esc(stTxt.join(", ")) + "<br><b>Duvar:</b> " + esc(wallTxt) +
      " · işlem " + S.tradesSeen.toLocaleString("tr-TR") + " · büyük " + S.bursts.length;
    var hits = S.hits.length ? S.hits.slice(0, 15).map(function (h) {
      var oc = h.outcome ? OUT[h.outcome] : null;
      var evTxt = h.signal ? h.signal.evidence.text : (oc ? probText(oc.kind) : "veri birikiyor (n=0)");
      var res = oc ? "<span class='stx-bt-oc' style='color:" + oc.color + "'>" + esc(oc.label) + "</span> <em>(" + esc(evTxt) + ")</em>"
                   : "<span class='stx-bt-oc wait'>sonuç bekleniyor…</span>";
      var refQ = Math.max(h.wallQty0, h.wallPeak * 0.5);
      var wSz = (brain() && brain().fmtWallSize) ? brain().fmtWallSize(refQ, h.wallPrice, h.wallMedianMult, unit) : (fmtQ(refQ) + " " + unit);
      var sigHtml = h.signal ? ("<div class='stx-bt-sig " + (h.signal.direction === "LONG" ? "long" : "short") + "'>" +
        "<b>" + esc(h.signal.headline) + "</b> <span>kâğıt üzerinde</span>" +
        "<div class='stx-bt-sig-m'>" + esc(h.signal.mechanism) + "</div>" +
        "<div class='stx-bt-sig-p'><b>Giriş:</b> " + esc(h.signal.entry) + " · <b>Stop:</b> " + esc(h.signal.stop) + " · <b>Hedef:</b> " + esc(h.signal.target) + "</div>" +
        "</div>") : "";
      var spd = (h.eatRate > 0.01 || h.gonePctRecent > 0 || h.refills > 0) ? (" · erime " + fmtQ(h.eatRate || 0) + " " + unit + "/sn · −%" + (h.gonePctRecent || 0) + " · " + (h.refills || 0) + " dolum") : "";
      return "<div class='stx-bt-hit " + (h.buy ? "buy" : "sell") + "'>" +
        "<div><i>" + esc(clock(h.t)) + "</i> <b class='stx-bt-flag'>Duvara çarptı</b> · " + fmtUsd(h.usd) + " " +
        (h.buy ? "agresif alış" : "agresif satış") + (h.parts > 1 ? " (" + h.parts + " patlama)" : "") +
        (h.venue !== "binance" ? " · " + esc(h.venue) : "") + (h.simulated ? " · <u>test</u>" : "") + "</div>" +
        "<div>" + (h.wallSide === "ask" ? "Satış duvarı" : "Alış duvarı") + " <b>" + fmtP(h.wallPrice) + "</b> · " +
        esc(wSz) + esc(spd) + " → " + res + "</div>" +
        sigHtml +
        (h.detail ? "<div class='stx-bt-det'>" + esc(h.detail) + "</div>" : "") + "</div>";
    }).join("") : "<div class='stx-bt-empty'>Henüz duvara çarpan büyük işlem yok. Büyük bir işlem Yorum Beyni'nin izlediği bir duvarın fiyatına ulaşınca burada görünür.</div>";
    var recent = S.bursts.filter(function (b) { return b.big && (S.thr <= 0 || b.usd >= S.thr); }).slice(-8).reverse().map(function (b) {
      return "<div class='stx-bt-r " + (b.buy ? "buy" : "sell") + "'><i>" + esc(clock(b.t1)) + "</i> " + (b.buy ? "▲ alış" : "▼ satış") +
        " <b>" + fmtUsd(b.usd) + "</b> · " + fmtQ(b.qty) + " " + esc(unit) + " @ " + fmtP(b.price) + (b.n > 1 ? " · " + b.n + " dolum" : "") +
        (b.venue !== "binance" ? " · " + esc(b.venue) : "") + (b.hit ? " · <b class='stx-bt-flag'>duvar</b>" : "") + "</div>";
    }).join("") || "<div class='stx-bt-empty'>Büyük işlem bekleniyor…</div>";
    var sig = status + hits + recent;
    if (sig === S.panelSig) return;
    S.panelSig = sig;
    panel.querySelector("[data-bt-status]").innerHTML = status;
    panel.querySelector("[data-bt-hits]").innerHTML = hits;
    panel.querySelector("[data-bt-recent]").innerHTML = recent;
    var sy = panel.querySelector("[data-bt-sym]"); if (sy) sy.textContent = S.sym;
  }

  // ------------------------------------------------------------------ lifecycle
  function resetData(sym) {
    S.sym = sym;
    S.bursts = []; S.closedRecent = []; S.open = {}; S.stats = []; S.firstLiveT = 0; S.hits = []; S.delta = []; S.deltaMap = {};
    S.thr = 0; S.thrAuto = 0; S.tradesSeen = 0; S.bigSeen = 0; S.lastPrice = 0; S.apLine = null;
    S.panelSig = "";
  }
  function setOn(on) {
    on = !!on;
    if (on === S.on) return;
    S.on = on;
    btn.classList.toggle("active", on);
    panel.classList.toggle("hidden", !on);
    canvas.classList.toggle("hidden", !on);
    if (!on) {
      ["binance", "bybit", "okx"].forEach(closeWs);
      clearInterval(S.timer);
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = 0;
      strip.classList.add("hidden");
      releaseBrain();
      renderAsistan();
      return;
    }
    resetData(getSymbol());
    askBrain();
    seed(S.sym);
    connectBinance();
    if (cfg.bybit) connectBybit();
    if (cfg.okx) connectOkx();
    S.timer = setInterval(tick, 500);
    if (!S.raf) S.raf = requestAnimationFrame(draw);
    S.panelSig = "";
    renderPanel();
  }
  function askBrain() {
    var b = brain();
    if (b && b.setWanted) { b.setWanted(true); S.brainAsked = true; }
  }
  function releaseBrain() {
    if (!S.brainAsked) return;
    S.brainAsked = false;
    var b = brain();
    if (!b || !b.setWanted) return;
    var gz = document.getElementById("stx-gz-card");
    if (gz && !gz.classList.contains("hidden")) return; // Gözetçi still needs it
    b.setWanted(false);
  }
  function tick() {
    if (!S.on) return;
    var sym = getSymbol();
    if (sym !== S.sym) {
      ["binance", "bybit", "okx"].forEach(closeWs);
      resetData(sym);
      seed(sym);
      connectBinance();
      if (cfg.bybit) connectBybit();
      if (cfg.okx) connectOkx();
    }
    // keep the brain reading while we are on (other panels may release it)
    var b = brain();
    var st = b && b.state ? b.state() : null;
    if (st && !st.active) askBrain();
    flushOpen();
    recomputeThreshold();
    // bursts that were big under an older lower threshold stay; nothing removed
    resolveHits();
    renderPanel();
    renderAsistan();
  }

  // Test hook: simulate a big burst at a wall price (used for verification only).
  function simulate(opts) {
    opts = opts || {};
    if (!S.on) setOn(true);
    var walls = liveWalls();
    var w = null;
    if (opts.wallPrice) {
      walls.forEach(function (x) { if (!w || Math.abs(x.price - opts.wallPrice) < Math.abs(w.price - opts.wallPrice)) w = x; });
    } else {
      var px = S.lastPrice;
      walls.filter(function (x) { return !x.done; }).forEach(function (x) { if (!w || Math.abs(x.price - px) < Math.abs(w.price - px)) w = x; });
    }
    if (!w) return { ok: false, reason: "no wall", walls: walls.length };
    var buy = w.side === "ask";
    var now = Date.now();
    var usd = Number(opts.usd) || Math.max(S.thr * 2, 500000);
    var b = { venue: "binance", buy: buy, t0: now, t1: now + 100, qty: usd / w.price, usd: usd, n: 3,
              pMin: buy ? w.price - 1 : w.price, pMax: buy ? w.price : w.price + 1, price: w.price, big: true, hit: null, closed: true, simulated: true };
    addBubble(b);
    checkWallHit(b);
    S.panelSig = "";
    renderPanel();
    return { ok: !!b.hit, wall: { side: w.side, price: w.price }, hits: S.hits.length };
  }

  function boot() {
    if (!buildUi()) { setTimeout(boot, 800); return; }
    window.__strixBigTrade = {
      state: function () { return S; },
      cfg: function () { return cfg; },
      setOn: setOn,
      simulate: simulate,
      resolveNow: function () { S.hits.forEach(function (h) { if (!h.outcome) h.tLast = Date.now() - cfg.outcomeSec * 1000 - 1; }); resolveHits(); renderPanel(); },
      drawn: function () { return S.drawn; }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
