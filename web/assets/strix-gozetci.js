/* StrixCharts · Gözetçi (opening watcher & guide)
 *
 * Shows an opening summary card when the site opens (exception to "panels start closed"):
 * dismissible, collapses to a small "Gözetçi" toggle button, dismissal remembered for the
 * browser session, re-openable anytime. Reads state that existing modules already compute
 * (window.__strixProSuite, window.__strixObBrain, candles) instead of duplicating fetch logic.
 * Measured evidence comes from assets/strix-ob-rulebook.json (no guessed probabilities).
 * Analysis only — not a buy/sell order.
 */
(function () {
  "use strict";

  var SS_KEY = "strix_gozetci_dismissed_session";
  var REFRESH_MS = 20000;
  var RULEBOOK_URL = "./assets/strix-ob-rulebook.json?v=3";
  var DEFAULT_GZ = {
    labels: {
      support_hold: { label: "Destek tutarsa yukarı tepki", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } },
      resistance_hold: { label: "Direnç tutarsa aşağı tepki", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } },
      liquidity_magnet: { label: "Likidite mıknatısı", measured: { hit_rate: null, n: 0, control: null, level: "veri birikiyor" } }
    }
  };
  var gzCfg = DEFAULT_GZ;
  var brainLabels = {};

  function loadRulebook() {
    return fetch(RULEBOOK_URL, { cache: "no-cache" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j) return;
      if (j.gozetci && j.gozetci.labels) gzCfg = j.gozetci;
      if (j.labels) brainLabels = j.labels;
    }).catch(function () {});
  }
  function probText(L) {
    if (window.__strixObBrain && window.__strixObBrain.evidenceInfo) {
      return window.__strixObBrain.evidenceInfo(L || {}).text;
    }
    var m = (L && L.measured) || {};
    var n = Number(m.n);
    if (!isFinite(n) || n < 0) n = 0;
    var hr = m.hit_rate === null || m.hit_rate === undefined ? NaN : Number(m.hit_rate);
    var ctrl = m.control === null || m.control === undefined ? NaN : Number(m.control);
    if (!isFinite(hr) || !isFinite(ctrl) || n <= 0) return "veri birikiyor (n=" + Math.round(n) + ")";
    if (hr <= 1) hr *= 100;
    if (ctrl <= 1) ctrl *= 100;
    var lvl = m.level || (n >= 100 ? "kanıtlı" : (n >= 10 ? "zayıf" : "veri birikiyor"));
    return "ölçülen %" + Math.round(hr) + " · kontrol %" + Math.round(ctrl) + " · n=" + Math.round(n) + " · " + lvl;
  }
  function fmtWallInfo(w) {
    if (window.__strixObBrain && window.__strixObBrain.fmtWallSize) {
      return window.__strixObBrain.fmtWallSize(w.curQty, w.price, w.medianMult || w.peakMedianMult, base());
    }
    return fmtQ(w.curQty) + " " + base();
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function fmtP(v) {
    if (!isFinite(v) || v <= 0) return "—";
    var dec = v >= 1000 ? 1 : (v >= 1 ? 2 : 5);
    return v.toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }
  function fmtQ(q) { return isFinite(q) ? q.toLocaleString("tr-TR", { maximumFractionDigits: q >= 100 ? 0 : 1 }) : "—"; }
  function clock() { return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(11, 16); }
  function suite() { return window.__strixProSuite || null; }
  function of() { return window.orderflow || null; }
  function candles() { var o = of(); return o && o.candles && o.candles.t && o.candles.t.length ? o.candles : null; }
  function symbol() { var s = document.getElementById("symbol"); return s && s.value ? s.value.toUpperCase() : "BTCUSDT"; }
  function base() { return symbol().replace(/USDT$|USDC$|BUSD$/i, ""); }

  // ------------------------------------------------------------------ gather state
  function lastPrice() {
    var c = candles();
    if (c) return c.c[c.c.length - 1];
    var s = suite();
    try { var a = s && s.asistan(); if (a && a.curPrice > 0) return a.curPrice; } catch (e) {}
    return 0;
  }

  function trendRead() {
    var s = suite();
    var tr = null;
    try { tr = s && s.trend(); } catch (e) {}
    var names = { up: "Yükseliş trendi", down: "Düşüş trendi", side: "Yatay / kararsız" };
    if (tr && tr.main) {
      var m = tr.main;
      var mtf = (tr.mtf || []).filter(function (x) { return x.r; }).map(function (x) {
        return x.tf + ": " + (x.r.cls === "up" ? "yukarı" : x.r.cls === "down" ? "aşağı" : "yatay");
      }).join(", ");
      return { src: "Trend paneli", text: (names[m.cls] || m.cls) + (m.sub ? " (" + m.sub + ")" : "") + (m.conf ? " · güven %" + Math.round(m.conf) : "") + (mtf ? " · " + mtf : ""), cls: m.cls };
    }
    var c = candles();
    if (!c || c.c.length < 60) return { src: "grafik", text: "Grafik verisi bekleniyor…", cls: "" };
    var n = c.c.length, k20 = 2 / 21, k50 = 2 / 51, e20 = c.c[0], e50 = c.c[0];
    var e20prev = e20;
    for (var i = 1; i < n; i++) {
      e20 = c.c[i] * k20 + e20 * (1 - k20);
      e50 = c.c[i] * k50 + e50 * (1 - k50);
      if (i === n - 11) e20prev = e20;
    }
    var px = c.c[n - 1];
    var cls = (e20 > e50 && px > e20 && e20 > e20prev) ? "up" : ((e20 < e50 && px < e20 && e20 < e20prev) ? "down" : "side");
    var slope = (e20 - e20prev) / px * 100;
    return { src: "grafik EMA20/50", text: names[cls] + " · fiyat " + fmtP(px) + ", EMA20 " + fmtP(e20) + " / EMA50 " + fmtP(e50) + " (EMA20 eğimi " + (slope >= 0 ? "+" : "") + slope.toFixed(2) + "%)", cls: cls };
  }

  function fundingRead() {
    var s = suite();
    var f = null, a = null;
    try { f = s && s.funding(); } catch (e) {}
    try { a = s && s.asistan(); } catch (e) {}
    var parts = [];
    if (f && isFinite(Number(f.lastFundingRate))) {
      var fr = Number(f.lastFundingRate) * 100;
      var mood = fr >= 0.03 ? "long tarafı kalabalık (aşırı pozitif)" : (fr <= -0.01 ? "short tarafı kalabalık (negatif)" : "dengeli");
      parts.push("Funding " + (fr >= 0 ? "+" : "") + fr.toFixed(4) + "% · " + mood);
    } else parts.push("Funding bekleniyor…");
    if (a && a.factors) {
      var ss = a.factors.filter(function (x) { return x.name === "Smart Signal"; })[0];
      if (ss && ss.loaded) parts.push("Long/Short (Smart Signal): " + ss.valText);
    }
    try {
      var sd = s && s.smartSignal && s.smartSignal();
      if (sd && sd.topPosition && isFinite(Number(sd.topPosition.longShortRatio))) parts.push("Top trader L/S " + Number(sd.topPosition.longShortRatio).toFixed(2));
    } catch (e) {}
    return parts.join(" · ");
  }

  function asistanRead() {
    var s = suite();
    try {
      var a = s && s.asistan();
      if (a && a.curPrice > 0) return { text: a.verdictLabel + " · yukarı %" + a.upPct + " / aşağı %" + a.dnPct, a: a };
    } catch (e) {}
    return { text: "Asistan+ verisi bekleniyor…", a: null };
  }

  function brainRead() {
    var b = window.__strixObBrain;
    if (!b) return { text: "Order Book yorum beyni yüklenmedi.", events: [], walls: [] };
    var st = b.state();
    var evs = (b.events() || []).filter(function (e) { return Date.now() - e.ts < 10 * 60000; });
    var walls = (b.walls ? b.walls() : []).filter(function (w) { return !w.done && w.samples >= 2; });
    var txt;
    if (!st.samples) txt = "Emir defteri okunuyor…";
    else if (evs.length) txt = "Son tepki: " + evs[0].comment.title + " @ " + fmtP(evs[0].price);
    else txt = "Son 10 dk'da duvar tepkisi (blöf / emilim / kırılma) yok; " + walls.length + " büyük duvar izleniyor.";
    return { text: txt, events: evs, walls: walls, mid: st.mid, setup: b.setup() };
  }

  function liqRead(a) {
    if (a && (a.shortZone || a.longZone)) {
      var t = [];
      if (a.shortZone) t.push("üstte short likiditesi " + fmtP(a.shortZone.price) + " (+" + a.shortZone.distPct.toFixed(2) + "%)");
      if (a.longZone) t.push("altta long likiditesi " + fmtP(a.longZone.price) + " (" + a.longZone.distPct.toFixed(2) + "%)");
      return t.join(", ");
    }
    return "Likidite bölgeleri bekleniyor…";
  }

  function swingLevels() {
    var s = suite();
    var ict = null;
    try { ict = s && s.ictPa(); } catch (e) {}
    var out = { src: "", highs: [], lows: [] };
    var A = ict && ict.last;
    if (A) {
      var sw = A.swings || A.pivots || null;
      if (Array.isArray(sw)) {
        sw.forEach(function (p) {
          var price = Number(p.price != null ? p.price : p.p);
          var isHigh = p.type === "high" || p.kind === "high" || p.isHigh === true || p.h === true;
          if (isFinite(price)) (isHigh ? out.highs : out.lows).push(price);
        });
        if (out.highs.length || out.lows.length) { out.src = "ICT"; return out; }
      }
    }
    // fallback: simple swing pivots from the chart candles already loaded (k=3)
    var c = candles();
    if (!c) return out;
    var n = c.c.length, k = 3, from = Math.max(k, n - 240);
    for (var i = from; i < n - k; i++) {
      var hi = true, lo = true;
      for (var j = i - k; j <= i + k; j++) {
        if (j === i) continue;
        if (c.h[j] >= c.h[i]) hi = false;
        if (c.l[j] <= c.l[i]) lo = false;
      }
      if (hi) out.highs.push(c.h[i]);
      if (lo) out.lows.push(c.l[i]);
    }
    out.src = "grafik swing";
    return out;
  }

  function zonesRead() {
    var s = suite();
    try { return (s && s.zones()) || []; } catch (e) { return []; }
  }

  // ------------------------------------------------------------------ key levels
  function buildLevels() {
    var px = lastPrice();
    var levels = [];
    if (!(px > 0)) return levels;
    var br = brainRead();
    var a = asistanRead().a;
    var sw = swingLevels();
    var zones = zonesRead();

    function recentOutcome(side, price) {
      for (var i = 0; i < br.events.length; i++) {
        var e = br.events[i];
        if (e.side === side && Math.abs(e.price - price) / price < 0.0006) return e;
      }
      return null;
    }
    var buf = Math.max(px * 0.00008, 0.1);

    // nearest big bid wall below, ask wall above
    var bids = br.walls.filter(function (w) { return w.side === "bid" && w.price < px; }).sort(function (x, y) { return y.price - x.price; });
    var asks = br.walls.filter(function (w) { return w.side === "ask" && w.price > px; }).sort(function (x, y) { return x.price - y.price; });
    var nextBelow = function (p) {
      var c = bids.filter(function (w) { return w.price < p - px * 0.0001; })[0];
      if (c) return c.price;
      var l = sw.lows.filter(function (v) { return v < p - px * 0.0002; }).sort(function (x, y) { return y - x; })[0];
      return l || p * 0.9985;
    };
    var nextAbove = function (p) {
      var c = asks.filter(function (w) { return w.price > p + px * 0.0001; })[0];
      if (c) return c.price;
      var h = sw.highs.filter(function (v) { return v > p + px * 0.0002; }).sort(function (x, y) { return x - y; })[0];
      return h || p * 1.0015;
    };

    if (bids.length) {
      var w = bids[0], P = w.price, nb = nextBelow(P), tgt = asks.length ? asks[0].price : nextAbove(px);
      var oc = recentOutcome("bid", P);
      var sig = (oc && oc.signal) || w.signal || null;
      var wInfo = fmtWallInfo(w);
      var eatTxt = "erime " + fmtQ(w.eatRate || 0) + " " + base() + "/sn · son " + (w.eatWindowSec || 8) + " sn −%" + (w.gonePctRecent || 0) + " · " + (w.refills || 0) + " dolum";
      var scen = "Alış duvarı (" + wInfo + "; " + eatTxt + "). Fiyat " + fmtP(P) + " seviyesine iner ve duvar emilimle tutunursa LONG, yenip kırılırsa SHORT senaryosu izlenir.";
      if (oc) scen = "Son okuma: " + oc.comment.text + " " + scen;
      var kind = oc ? oc.kind : (w.outcome || "");
      var pk = kind === "absorption" || kind === "holding" ? brainLabels[kind] : (gzCfg.labels && gzCfg.labels.support_hold);
      levels.push({
        role: "Destek", price: P, lo: P - buf * 2, hi: P + buf * 2, color: "#34d399",
        panel: "Order Book", panelBtn: "ob-toggle", panelId: "stx-ob-panel",
        source: "Order Book Yorum Beyni · " + wInfo + (kind ? " · " + ((brainLabels[kind] && brainLabels[kind].label) || kind) : ""),
        signal: sig,
        scenario: scen,
        teyit: "fiyatın " + fmtP(P) + " civarında duvar yerindeyken tutunması ve " + fmtP(tgt) + " yönüne dönmesi",
        iptal: "duvarın çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(nb) + " altında kalması",
        entry: sig ? sig.entry : (fmtP(P) + " – " + fmtP(P + buf * 4) + " (duvar üstü tepki bölgesi)"),
        stop: sig ? sig.stop : (fmtP(Math.min(nb, P - buf * 4)) + " altı"),
        target: sig ? sig.target : fmtP(tgt),
        prob: sig ? sig.evidence.text : probText(pk)
      });
    }
    if (asks.length) {
      var w2 = asks[0], P2 = w2.price, na = nextAbove(P2), tgt2 = bids.length ? bids[0].price : nextBelow(px);
      var oc2 = recentOutcome("ask", P2);
      var sig2 = (oc2 && oc2.signal) || w2.signal || null;
      var wInfo2 = fmtWallInfo(w2);
      var eatTxt2 = "erime " + fmtQ(w2.eatRate || 0) + " " + base() + "/sn · son " + (w2.eatWindowSec || 8) + " sn −%" + (w2.gonePctRecent || 0) + " · " + (w2.refills || 0) + " dolum";
      var scen2 = "Satış duvarı (" + wInfo2 + "; " + eatTxt2 + "). Fiyat " + fmtP(P2) + " seviyesine çıkar ve duvar emilimle tutunursa SHORT, yenip kırılırsa LONG senaryosu izlenir.";
      if (oc2) scen2 = "Son okuma: " + oc2.comment.text + " " + scen2;
      var kind2 = oc2 ? oc2.kind : (w2.outcome || "");
      var pk2 = kind2 === "absorption" || kind2 === "holding" ? brainLabels[kind2] : (gzCfg.labels && gzCfg.labels.resistance_hold);
      levels.push({
        role: "Direnç", price: P2, lo: P2 - buf * 2, hi: P2 + buf * 2, color: "#f472b6",
        panel: "Order Book", panelBtn: "ob-toggle", panelId: "stx-ob-panel",
        source: "Order Book Yorum Beyni · " + wInfo2 + (kind2 ? " · " + ((brainLabels[kind2] && brainLabels[kind2].label) || kind2) : ""),
        signal: sig2,
        scenario: scen2,
        teyit: "fiyatın " + fmtP(P2) + " civarında duvar yerindeyken geri çevrilmesi ve " + fmtP(tgt2) + " yönüne dönmesi",
        iptal: "duvarın çekilmesi ya da yenip dolmaması ve fiyatın " + fmtP(na) + " üstünde kalması",
        entry: sig2 ? sig2.entry : (fmtP(P2 - buf * 4) + " – " + fmtP(P2) + " (duvar altı tepki bölgesi)"),
        stop: sig2 ? sig2.stop : (fmtP(Math.max(na, P2 + buf * 4)) + " üstü"),
        target: sig2 ? sig2.target : fmtP(tgt2),
        prob: sig2 ? sig2.evidence.text : probText(pk2)
      });
    }
    // liquidity magnet: nearest of short/long liq zones
    if (a && (a.shortZone || a.longZone)) {
      var zs = [a.shortZone, a.longZone].filter(Boolean).sort(function (x, y) { return Math.abs(x.distPct) - Math.abs(y.distPct); });
      var z = zs[0];
      var up = z.price > px;
      levels.push({
        role: up ? "Likidite (üst)" : "Likidite (alt)", price: z.price, lo: z.low || z.price, hi: z.high || z.price, color: "#fbbf24",
        panel: "Liq Heatmap", panelBtn: "liq-toggle", panelId: "",
        source: "Liq Heatmap · " + (up ? "short" : "long") + " likidite havuzu",
        scenario: "Fiyat " + fmtP(z.price) + " civarındaki " + (up ? "short" : "long") + " likiditesine çekilebilir; oraya ulaşınca süpürme sonrası geri dönüş ya da kırılım devamı izlenmeli.",
        teyit: up ? "fiyatın " + fmtP(z.price) + " üstüne fitil atıp yeniden altına dönmesi (süpürme) ya da üstünde kalıcı tutunması (devam)" : "fiyatın " + fmtP(z.price) + " altına fitil atıp yeniden üstüne dönmesi (süpürme) ya da altında kalıcı tutunması (devam)",
        iptal: up ? "fiyatın bu bölgeye gelmeden " + fmtP(bids.length ? bids[0].price : px * 0.997) + " altına inmesi" : "fiyatın bu bölgeye gelmeden " + fmtP(asks.length ? asks[0].price : px * 1.003) + " üstüne çıkması",
        entry: fmtP(z.low || z.price) + " – " + fmtP(z.high || z.price) + " (tepki izleme bölgesi)",
        stop: up ? fmtP((z.high || z.price) * 1.0015) + " üstü" : fmtP((z.low || z.price) * 0.9985) + " altı",
        target: fmtP(px),
        prob: probText(gzCfg.labels && gzCfg.labels.liquidity_magnet)
      });
    }
    // manual zones from Bölgeler
    zones.forEach(function (zz) {
      var mid = (Number(zz.upper) + Number(zz.lower)) / 2;
      if (!isFinite(mid)) return;
      levels.push({
        role: "Bölge", price: mid, lo: Number(zz.lower), hi: Number(zz.upper), color: "#a855f7",
        panel: "Bölgeler", panelBtn: "zones-toggle", panelId: "stx-zn-panel",
        source: "Bölgeler · elle çizilen bölge",
        scenario: "Elle işaretlenen " + fmtP(Number(zz.lower)) + " – " + fmtP(Number(zz.upper)) + " bölgesinde fiyatın tepkisi izlenmeli.",
        teyit: "bölge içinde dönüş mumu ve bölge dışına taşamama",
        iptal: "bölgenin kapanışla geçilmesi",
        entry: fmtP(Number(zz.lower)) + " – " + fmtP(Number(zz.upper)),
        stop: mid < px ? fmtP(Number(zz.lower) - buf * 4) + " altı" : fmtP(Number(zz.upper) + buf * 4) + " üstü",
        target: fmtP(px),
        prob: probText(gzCfg.labels && gzCfg.labels.support_hold)
      });
    });
    levels.sort(function (x, y) { return Math.abs(x.price - px) - Math.abs(y.price - px); });
    return levels.slice(0, 3);
  }

  // ------------------------------------------------------------------ chart highlight
  var tempLines = [];
  var tempTimer = null;
  function clearLines() {
    var o = of();
    if (o && o.candleSeries) tempLines.forEach(function (l) { try { o.candleSeries.removePriceLine(l); } catch (e) {} });
    tempLines = [];
    var tag = document.getElementById("stx-gz-chart-tag");
    if (tag) tag.remove();
  }
  function highlightLevel(lv) {
    var o = of();
    if (!o || !o.candleSeries || typeof o.candleSeries.createPriceLine !== "function") return false;
    clearLines();
    if (tempTimer) clearTimeout(tempTimer);
    var mk = function (price, title, style, width) {
      try {
        tempLines.push(o.candleSeries.createPriceLine({ price: price, color: lv.color, lineWidth: width || 2, lineStyle: style, axisLabelVisible: true, title: title }));
      } catch (e) {}
    };
    mk(lv.price, "Gözetçi · " + lv.role, 0, 2);
    if (isFinite(lv.lo) && isFinite(lv.hi) && lv.hi > lv.lo) { mk(lv.lo, "", 2, 1); mk(lv.hi, "", 2, 1); }
    var chartEl = document.getElementById("chart");
    if (chartEl) {
      chartEl.classList.remove("stx-gz-flash");
      void chartEl.offsetWidth;
      chartEl.classList.add("stx-gz-flash");
      var y = null;
      try { y = o.candleSeries.priceToCoordinate(lv.price); } catch (e) {}
      var tag = document.createElement("div");
      tag.id = "stx-gz-chart-tag";
      var r = chartEl.getBoundingClientRect();
      tag.style.left = (r.left + 12) + "px";
      var inView = y != null && isFinite(y) && y > 0 && y < r.height;
      tag.style.top = (r.top + (inView ? Math.max(4, y - 26) : 8)) + "px";
      tag.style.borderColor = lv.color;
      tag.textContent = "Gözetçi · " + lv.role + " " + fmtP(lv.price) + (inView ? "" : " (şu an görünen fiyat aralığının dışında; grafiği uzaklaştırın)");
      document.body.appendChild(tag);
    }
    tempTimer = setTimeout(function () { clearLines(); if (chartEl) chartEl.classList.remove("stx-gz-flash"); }, 15000);
    return true;
  }

  function openPanel(btnId, panelId) {
    var btn = document.getElementById(btnId);
    if (!btn) return false;
    var isOpen = btn.classList.contains("active");
    if (panelId) {
      var p = document.getElementById(panelId);
      if (p) isOpen = !p.classList.contains("hidden");
    }
    if (!isOpen) btn.click();
    var target = panelId ? document.getElementById(panelId) : btn;
    [btn, target].forEach(function (el) {
      if (!el) return;
      el.classList.remove("stx-gz-panel-flash");
      void el.offsetWidth;
      el.classList.add("stx-gz-panel-flash");
      setTimeout(function () { el.classList.remove("stx-gz-panel-flash"); }, 3200);
    });
    return true;
  }

  // ------------------------------------------------------------------ UI
  var card = null, toggle = null, refreshTimer = null, currentLevels = [];
  var GUIDE = [
    ["Order Book", "ob-toggle", "Canlı alış/satış derinliği ve büyük duvarlar; alttaki Yorum Beyni duvarın blöf mü, emilim mi, kırıldı mı olduğunu Teyit/İptal ile yorumlar."],
    ["Asistan+", "asistan-toggle", "Funding, Smart Signal, likidite ve emir defterini birleştirip yön olasılığını özetler."],
    ["Trend", "trend-toggle", "Trend yönü ve gücü; 15m / 1h / 4h uyumu."],
    ["Liq Heatmap", "liq-toggle", "Kaldıraçlı pozisyonların tasfiye olacağı likidite bölgeleri (fiyatın mıknatısları)."],
    ["Bölgeler", "zones-toggle", "Hacim profili bölgeleri ve elle çizdiğin destek/direnç bölgeleri."],
    ["ICT FVG", "ict-toggle", "FVG, swing, BOS/CHoCH gibi ICT / Price Action seviyeleri."],
    ["S/R", "sr-toggle", "Otomatik destek & direnç bölgeleri ve rol değişimleri."],
    ["Smart Signal", "ss-toggle", "Büyük oyuncuların long/short oranı ve ortalama girişleri."],
    ["Nihat & Ziya ▾", "nz-toggle", "VPR, DKAP, seanslar, VWAP ve diğer ek analiz araçları."],
    ["Hız & Varış", "hiz-toggle", "Fiyatın bir seviyeye ne kadar sürede varabileceğine dair hız tahmini."]
  ];

  function dismissedThisSession() { try { return sessionStorage.getItem(SS_KEY) === "1"; } catch (e) { return false; } }
  function setDismissed(v) { try { if (v) sessionStorage.setItem(SS_KEY, "1"); else sessionStorage.removeItem(SS_KEY); } catch (e) {} }

  function build() {
    if (card) return;
    toggle = document.createElement("button");
    toggle.id = "stx-gz-toggle";
    toggle.type = "button";
    toggle.textContent = "👁 Gözetçi";
    toggle.title = "Gözetçi · açılış özeti, izlenecek seviyeler ve panel rehberi";
    document.body.appendChild(toggle);
    toggle.addEventListener("click", function () { if (card.classList.contains("hidden")) open(); else dismiss(); });

    card = document.createElement("div");
    card.id = "stx-gz-card";
    card.className = "hidden";
    card.innerHTML =
      "<div class='stx-gz-head'><div class='stx-gz-title'>👁 Gözetçi <span data-gz-sym></span></div>" +
      "<div class='stx-gz-acts'><button type='button' data-gz-refresh title='Yenile'>↻</button><button type='button' data-gz-close title='Kapat (bu oturumda kapalı kalır)'>✕</button></div></div>" +
      "<div class='stx-gz-body' data-gz-body><div class='stx-gz-muted'>Piyasa özeti hazırlanıyor…</div></div>";
    document.body.appendChild(card);
    card.querySelector("[data-gz-close]").addEventListener("click", dismiss);
    card.querySelector("[data-gz-refresh]").addEventListener("click", render);
    card.addEventListener("click", function (ev) {
      var t = ev.target.closest("[data-gz-level]");
      if (t) {
        var lv = currentLevels[Number(t.getAttribute("data-gz-level"))];
        if (lv) highlightLevel(lv);
        return;
      }
      var pb = ev.target.closest("[data-gz-panel]");
      if (pb) openPanel(pb.getAttribute("data-gz-panel"), pb.getAttribute("data-gz-panelid") || "");
    });
  }

  function placeToggle() {
    var hdr = document.querySelector("header.toolbar");
    var top = hdr ? Math.round(hdr.getBoundingClientRect().bottom) + 8 : 60;
    var lb = document.getElementById("live-bar");
    if (lb && !lb.classList.contains("hidden")) top = Math.max(top, Math.round(lb.getBoundingClientRect().bottom) + 8);
    toggle.style.top = top + "px";
    card.style.top = top + "px";
  }

  function open() {
    build();
    setDismissed(false);
    card.classList.remove("hidden");
    toggle.classList.add("active");
    placeToggle();
    if (window.__strixObBrain && window.__strixObBrain.setWanted) window.__strixObBrain.setWanted(true);
    render();
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(render, REFRESH_MS);
  }
  function dismiss() {
    if (!card) return;
    setDismissed(true);
    card.classList.add("hidden");
    toggle.classList.remove("active");
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (window.__strixObBrain && window.__strixObBrain.setWanted) window.__strixObBrain.setWanted(false);
    clearLines();
  }

  function row(label, text, btn, pid) {
    return "<div class='stx-gz-row'><span class='stx-gz-k'>" + esc(label) + "</span><span class='stx-gz-v'>" + esc(text) + "</span>" +
      (btn ? "<button type='button' class='stx-gz-plink' data-gz-panel='" + btn + "' data-gz-panelid='" + (pid || "") + "'>aç</button>" : "") + "</div>";
  }

  function render() {
    if (!card || card.classList.contains("hidden")) return;
    var body = card.querySelector("[data-gz-body]");
    card.querySelector("[data-gz-sym]").textContent = symbol();
    var c = candles();
    if (!c) {
      body.innerHTML = "<div class='stx-gz-muted'>Grafik henüz yüklenmedi. Üstten <b>Live</b>'a bas ya da bir gün seçip <b>Load</b>'a bas; veri gelince Gözetçi özeti burada görünecek.</div>" + guideHtml() + disclaimer();
      return;
    }
    var px = lastPrice();
    var tr = trendRead();
    var asi = asistanRead();
    var br = brainRead();
    var sw = swingLevels();
    var zones = zonesRead();
    var nz = null;
    try { nz = window.__STRIX_NZ_DEBUG__ ? window.__STRIX_NZ_DEBUG__() : null; } catch (e) {}
    var nzOn = nz && nz.cfg ? Object.keys(nz.cfg).filter(function (k) { return nz.cfg[k] === true; }) : [];
    var ict = null;
    try { ict = suite() && suite().ictPa(); } catch (e) {}
    var sh = sw.highs.filter(function (v) { return v > px; }).sort(function (a, b) { return a - b; })[0];
    var sl = sw.lows.filter(function (v) { return v < px; }).sort(function (a, b) { return b - a; })[0];

    currentLevels = buildLevels();
    var lvHtml = currentLevels.length ? currentLevels.map(function (lv, i) {
      return "<div class='stx-gz-lv' style='border-left-color:" + lv.color + "'>" +
        "<div class='stx-gz-lv-h'><button type='button' class='stx-gz-lvbtn' data-gz-level='" + i + "' title='Grafikte göster'>" + esc(lv.role) + " " + esc(fmtP(lv.price)) + " ◎</button>" +
        "<button type='button' class='stx-gz-plink' data-gz-panel='" + lv.panelBtn + "' data-gz-panelid='" + lv.panelId + "'>" + esc(lv.panel) + "</button>" +
        "<b class='stx-gz-prob'>" + esc(lv.prob) + "</b></div>" +
        "<div class='stx-gz-src'>" + esc(lv.source) + "</div>" +
        (lv.signal ? "<div class='stx-gz-sig " + (lv.signal.direction === "LONG" ? "long" : "short") + "'><b>" + esc(lv.signal.headline) + "</b> <span>kâğıt üzerinde</span><br><small>" + esc(lv.signal.triggerValues) + "</small><br><i>" + esc(lv.signal.mechanism) + "</i></div>" : "") +
        "<div class='stx-gz-scn'>" + esc(lv.scenario) + "</div>" +
        "<div class='stx-gz-ti'><span><b>Teyit:</b> " + esc(lv.teyit) + "</span><span><b>İptal:</b> " + esc(lv.iptal) + "</span></div>" +
        "<div class='stx-gz-plan'><span><b>Giriş bölgesi:</b> " + esc(lv.entry) + "</span><span><b>Stop:</b> " + esc(lv.stop) + "</span><span><b>Hedef:</b> " + esc(lv.target) + "</span></div>" +
        "</div>";
    }).join("") : "<div class='stx-gz-muted'>Şu an belirgin bir seviye yok; emir defteri duvarları okunuyor…</div>";

    var evHtml = br.events.length ? "<div class='stx-gz-evs'>" + br.events.slice(0, 2).map(function (e) {
      var sg = e.signal || (e.comment && e.comment.signal);
      var pre = sg ? "<b>" + esc(sg.headline) + "</b> (kâğıt üzerinde) · " : "";
      return "<div>" + pre + esc(e.comment.text) + " <em>(" + esc(e.comment.prob) + ")</em></div>";
    }).join("") + "</div>" : "";

    body.innerHTML =
      "<div class='stx-gz-hello'>Merhaba 👋 Şu an fiyat <b>" + esc(fmtP(px)) + "</b>. Önce piyasa durumuna, sonra izlenecek seviyelere bak.</div>" +
      "<div class='stx-gz-sec'>Piyasa durumu</div>" +
      row("Trend", tr.text + " [" + tr.src + "]", "trend-toggle", "stx-tr-panel") +
      row("Asistan+", asi.text, "asistan-toggle", "") +
      row("Funding / L-S", fundingRead(), "ss-toggle", "") +
      row("Order Book", br.text, "ob-toggle", "stx-ob-panel") + evHtml +
      row("Likidite", liqRead(asi.a), "liq-toggle", "") +
      row("ICT / swing", (sh ? "üstte swing tepe " + fmtP(sh) : "üstte swing tepe yok") + " · " + (sl ? "altta swing dip " + fmtP(sl) : "altta swing dip yok") + (ict && ict.active ? " [ICT açık]" : " [" + sw.src + "]"), "ict-toggle", "") +
      row("Bölgeler", zones.length ? zones.length + " elle çizilmiş bölge var" : "Elle çizilmiş bölge yok", "zones-toggle", "stx-zn-panel") +
      row("Nihat & Ziya", nzOn.length ? "Açık araçlar: " + nzOn.join(", ") : "Ek araçlar kapalı", "nz-toggle", "") +
      "<div class='stx-gz-sec'>Şimdi izlenecek " + (currentLevels.length || "") + " seviye <small>(seviyeye tıkla → grafikte gösterilir, panel adına tıkla → panel açılır)</small></div>" +
      lvHtml +
      guideHtml() + disclaimer() +
      "<div class='stx-gz-foot'>Güncelleme " + clock() + " TSİ · " + Math.round(REFRESH_MS / 1000) + " sn'de bir yenilenir</div>";
  }
  function guideHtml() {
    return "<details class='stx-gz-guide'><summary>Nereden ne yapılır?</summary>" + GUIDE.map(function (g) {
      return "<div class='stx-gz-grow'><button type='button' class='stx-gz-plink' data-gz-panel='" + g[1] + "'>" + esc(g[0]) + "</button><span>" + esc(g[2]) + "</span></div>";
    }).join("") + "</details>";
  }
  function disclaimer() { return "<div class='stx-gz-disc'>Kâğıt üzerinde eşik bazlı analiz ve sinyaller — otomatik al-sat emri değildir.</div>"; }

  function boot() {
    loadRulebook().then(function () {
      build();
      placeToggle();
      window.addEventListener("resize", placeToggle);
      if (dismissedThisSession()) { card.classList.add("hidden"); }
      else open();
      // candles may arrive after load; refresh soon after opening
      setTimeout(function () { if (card && !card.classList.contains("hidden")) render(); }, 5000);
    });
    window.__strixGozetci = {
      open: open, dismiss: dismiss,
      isOpen: function () { return !!(card && !card.classList.contains("hidden")); },
      levels: function () { return currentLevels; },
      highlight: highlightLevel,
      lines: function () { return tempLines.length; }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
