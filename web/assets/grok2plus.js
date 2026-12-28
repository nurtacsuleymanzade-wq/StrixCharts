/* Grok 2.0 Plus — kutu setup'ı için 3 kademeli hedef göstergesi.
 * grok+ v5'ten tamamen bağımsızdır: yalnızca okur (window.__grokplus.signals veya /api/grokplus/absorption),
 * grok+ düğmesine, ayarına veya çizimine dokunmaz. Kullanıcının kendi çizimlerini de değiştirmez.
 *
 * Tier 1: Çizilen kutunun içindeki hacim POC'u (kutu yoksa önceki gün değer alanının karşı tarafı / POC)
 * Tier 2: Önceki günün yükseği (Long) / düşüğü (Short)
 * Tier 3: Tier 2'nin ötesindeki bir sonraki onaylı grok+ emilim kümesi
 * Güncel fiyatın işlem yönünde geride bıraktığı kademeler grafikten ve listeden otomatik düşer.
 */
(function () {
  "use strict";

  var DAY = 86400;
  var COLORS = { 1: "#fbbf24", 2: "#22d3ee", 3: "#c084fc" };
  var LS_KEY = "grok2plus.state";

  var on = false;
  var btn = null, win = null, canvas = null;
  var pickMode = false;
  var state = { dir: "long", entry: null, entryTime: null, stop: null, stopAuto: false };
  var prevDay = null;          // { key, day, poc, vah, val, high, low, source }
  var prevPending = "";
  var boxPoc = null;           // { key, price, box }
  var boxPending = "";
  var absSignals = [];
  var absFetchedAt = 0;
  var absInFlight = false;
  var absUnavailable = false;
  var lastRenderKey = "";
  var tiers = [];
  var symbolsCache = null;

  try {
    var saved = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (saved && (saved.dir === "long" || saved.dir === "short")) state.dir = saved.dir;
  } catch (e) {}
  function saveState() { try { localStorage.setItem(LS_KEY, JSON.stringify({ dir: state.dir })); } catch (e) {} }

  // ---------------------------------------------------------------- helpers
  function of() { return window.orderflow || null; }
  function candles() { var o = of(); return o && o.candles && o.candles.t && o.candles.t.length ? o.candles : null; }
  // Same backend choice as the app (frontend/src/backend.ts) and grok+: on *.github.io use the Oracle backend,
  // locally the same origin; ?api=<url> overrides (remembered), ?api= clears; window.STRIX_API_BASE also works.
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
  function apiUrl(path) { return apiBase() + path; }

  function qs() { return new URLSearchParams(location.search); }
  function symbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value;
    return qs().get("symbol") || "BTCUSDT";
  }
  function tick() {
    var s = symbolsCache && symbolsCache[symbol()];
    if (s && s.tick) return s.tick;
    var o = of();
    try { var pf = o.candleSeries.options().priceFormat; if (pf && pf.minMove) return pf.minMove; } catch (e) {}
    return 0.1;
  }
  function precision() {
    var s = symbolsCache && symbolsCache[symbol()];
    if (s && typeof s.precision === "number") return s.precision;
    var t = tick(), p = 0;
    while (p < 8 && Math.abs(Math.round(t * Math.pow(10, p)) - t * Math.pow(10, p)) > 1e-9) p++;
    return p;
  }
  function fmtP(v) {
    if (!isFinite(v)) return "—";
    var p = precision();
    return v.toLocaleString("en-US", { minimumFractionDigits: p, maximumFractionDigits: p });
  }
  function fmtNum(v, d) { return v.toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function dayStr(sec) { return new Date(sec * 1000).toISOString().slice(0, 10); }
  function isLong() { return state.dir === "long"; }
  function beyond(price, ref) { return isLong() ? price > ref : price < ref; }

  function replayNow() {
    var o = of();
    if (o && o.replay && typeof o.replay.now === "number" && o.replay.now > 0) return Math.floor(o.replay.now);
    return null;
  }
  function isLiveMode() {
    if (qs().get("live") === "1") return true;
    var lb = document.getElementById("live-bar");
    if (lb && !lb.classList.contains("hidden")) return true;
    var mb = document.querySelector('#mode-switch [data-mode="live"]');
    return !!(mb && mb.classList.contains("active"));
  }
  function lastPrice() {
    var c = candles();
    if (!c) return null;
    var rn = replayNow();
    if (rn !== null) {
      for (var i = c.t.length - 1; i >= 0; i--) if (c.t[i] <= rn) return c.c[i];
    }
    return c.c[c.t.length - 1];
  }
  function refTime() {
    var c = candles();
    if (!c) return null;
    var rn = replayNow();
    if (rn !== null) return rn;
    return c.t[c.t.length - 1];
  }
  function barTimeOf(sec, tArr) {
    if (!tArr || !tArr.length) return sec;
    var lo = 0, hi = tArr.length - 1;
    if (sec <= tArr[0]) return tArr[0];
    if (sec >= tArr[hi]) return tArr[hi];
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (tArr[mid] <= sec) lo = mid + 1; else hi = mid - 1; }
    return tArr[Math.max(0, hi)];
  }
  function yesterdayUtc() { return dayStr(Math.floor(Date.now() / 1000) - DAY); }
  // The archive profile API rejects any end date of today (UTC) or later, so clamp it.
  function clampEnd(end) { var y = yesterdayUtc(); return end && end < y ? end : y; }
  function dateInputs() {
    var s = document.getElementById("start"), e = document.getElementById("end");
    return { start: s && s.value ? s.value : null, end: e && e.value ? e.value : null };
  }

  // ---------------------------------------------------------------- previous day levels
  function rowSize() {
    var c = candles();
    var tk = tick();
    var p = c ? (c.o[0] || c.c[0]) : 1;
    var mult = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
    for (var i = 0; i < mult.length; i++) if (mult[i] * tk >= p * 25e-5) return Number((mult[i] * tk).toPrecision(12));
    return Number((mult[mult.length - 1] * tk).toPrecision(12));
  }

  function valueArea(prof, pct) {
    var b = prof.b || [], s = prof.s || [], n = b.length;
    if (!n) return null;
    var tot = [], sum = 0;
    for (var i = 0; i < n; i++) { tot.push((b[i] || 0) + (s[i] || 0)); sum += tot[i]; }
    if (!(sum > 0)) return null;
    var poc = 0;
    for (var j = 1; j < n; j++) if (tot[j] > tot[poc]) poc = j;
    var lo = poc, hi = poc, acc = tot[poc], target = sum * pct / 100;
    while (acc < target && (lo > 0 || hi < n - 1)) {
      var up = hi < n - 1 ? tot[hi + 1] + (hi + 2 < n ? tot[hi + 2] : 0) : -1;
      var dn = lo > 0 ? tot[lo - 1] + (lo - 2 >= 0 ? tot[lo - 2] : 0) : -1;
      if (up >= dn) { hi = Math.min(n - 1, hi + 2); acc += Math.max(0, up); }
      else { lo = Math.max(0, lo - 2); acc += Math.max(0, dn); }
    }
    var row = prof.row, r0 = prof.r0 || 0;
    return {
      poc: (r0 + poc + 0.5) * row,
      vah: (r0 + hi + 1) * row,
      val: (r0 + lo) * row
    };
  }

  function candleDayHL(from, to) {
    var c = candles();
    if (!c) return null;
    var hi = -Infinity, lo = Infinity, n = 0;
    for (var i = 0; i < c.t.length; i++) {
      if (c.t[i] >= from && c.t[i] < to) { hi = Math.max(hi, c.h[i]); lo = Math.min(lo, c.l[i]); n++; }
    }
    return n ? { high: hi, low: lo } : null;
  }

  function ensurePrevDay() {
    var rt = refTime();
    if (rt === null) return;
    var day = Math.floor(rt / DAY) * DAY;
    var prev = day - DAY;
    var key = symbol() + "|" + prev + "|" + rowSize();
    if ((prevDay && prevDay.key === key) || prevPending === key) return;
    prevPending = key;
    var d = dateInputs();
    var pdStr = dayStr(prev);
    var start = pdStr;
    var end = clampEnd(pdStr);
    var row = rowSize();
    var url = apiUrl("/api/profiles?") + new URLSearchParams({ symbol: symbol(), start: start, end: end, row: String(row), ranges: prev + "-" + day }).toString();
    fetch(url).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (data) {
      var prof = data && data.profiles && data.profiles[0];
      var va = prof ? valueArea(prof, 70) : null;
      var hl = candleDayHL(prev, day);
      return (hl ? Promise.resolve(hl) : fetchDayHL(pdStr)).then(function (h) {
        if (prevPending !== key) return;
        prevDay = { key: key, day: prev, poc: va ? va.poc : null, vah: va ? va.vah : null, val: va ? va.val : null,
          high: h ? h.high : null, low: h ? h.low : null, source: va ? "profil" : "yok" };
        prevPending = "";
        lastRenderKey = "";
      });
    }).catch(function () {
      if (prevPending !== key) return;
      var hl2 = candleDayHL(prev, day);
      prevDay = { key: key, day: prev, poc: null, vah: null, val: null, high: hl2 ? hl2.high : null, low: hl2 ? hl2.low : null, source: "yok" };
      prevPending = "";
      lastRenderKey = "";
    });
  }

  function fetchDayHL(pdStr) {
    var url = apiUrl("/api/candles?") + new URLSearchParams({ symbol: symbol(), start: pdStr, end: pdStr, tf: "1h", cvd: "none" }).toString();
    return fetch(url).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.h || !d.h.length) return null;
      return { high: Math.max.apply(null, d.h), low: Math.min.apply(null, d.l) };
    }).catch(function () { return null; });
  }

  // ---------------------------------------------------------------- drawn box POC
  function drawnBoxes() {
    var o = of();
    var dr = o && o.drawings;
    var list = dr && Array.isArray(dr.items) ? dr.items : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || it.kind !== "rect" || !it.a || !it.b) continue;
      out.push({
        id: it.id,
        t0: Math.min(it.a.t, it.b.t), t1: Math.max(it.a.t, it.b.t),
        p0: Math.min(it.a.p, it.b.p), p1: Math.max(it.a.p, it.b.p)
      });
    }
    return out;
  }

  // Tier 1 uses a drawn box only when the entry sits inside that box (price range, and time range
  // when the entry time is known). Otherwise Tier 1 falls back to the previous day's value area.
  function pickBox() {
    if (state.entry === null) return null;
    var boxes = drawnBoxes();
    var tk = tick();
    var et = state.entryTime;
    var loose = null;
    for (var i = boxes.length - 1; i >= 0; i--) {
      var bx = boxes[i];
      if (!(state.entry >= bx.p0 - tk && state.entry <= bx.p1 + tk)) continue;
      if (et !== null && et >= bx.t0 - 60 && et <= bx.t1 + 60) return bx;
      if (loose === null) loose = bx;
    }
    if (et === null) return loose;
    return loose && et >= loose.t0 - 3600 && et <= loose.t1 + 3600 ? loose : null;
  }

  function ensureBoxPoc() {
    var box = pickBox();
    if (!box) { boxPoc = null; return null; }
    var row = rowSize();
    var key = [symbol(), box.id, box.t0, box.t1, box.p0, box.p1, row].join("|");
    if (boxPoc && boxPoc.key === key) return box;
    if (boxPending === key) return box;
    boxPending = key;
    var d = dateInputs();
    var s0 = dayStr(box.t0), s1 = dayStr(box.t1);
    var start = s0;
    var end = clampEnd(s1 < s0 ? s0 : s1);
    if (end < start) end = start;
    var t1 = Math.max(box.t1, box.t0 + 1);
    var url = apiUrl("/api/profiles?") + new URLSearchParams({
      symbol: symbol(), start: start, end: end, row: String(row),
      ranges: Math.floor(box.t0) + "-" + Math.ceil(t1),
      p_from: String(box.p0), p_to: String(box.p1)
    }).toString();
    fetch(url).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).then(function (data) {
      if (boxPending !== key) return;
      var prof = data && data.profiles && data.profiles[0];
      var price = null;
      if (prof && prof.b && prof.b.length) {
        var best = -1, bi = -1;
        for (var i = 0; i < prof.b.length; i++) {
          var mid = ((prof.r0 || 0) + i + 0.5) * prof.row;
          if (mid < box.p0 - prof.row || mid > box.p1 + prof.row) continue;
          var v = (prof.b[i] || 0) + (prof.s[i] || 0);
          if (v > best) { best = v; bi = i; }
        }
        if (bi >= 0 && best > 0) price = ((prof.r0 || 0) + bi + 0.5) * prof.row;
      }
      boxPoc = { key: key, price: price, box: box };
      boxPending = "";
      lastRenderKey = "";
    }).catch(function () {
      if (boxPending !== key) return;
      boxPoc = { key: key, price: null, box: box };
      boxPending = "";
    });
    return box;
  }

  // ---------------------------------------------------------------- grok+ v5 absorption (read-only)
  function sens() {
    try { var v = Number(localStorage.getItem("grokplus.sens")); return v >= 1 && v <= 5 ? Math.round(v) : 2; } catch (e) { return 2; }
  }
  function ensureAbsorption() {
    var g = window.__grokplus;
    if (g && g.on && Array.isArray(g.signals)) { absSignals = g.signals; return; }
    var now = Date.now();
    if (absInFlight || now - absFetchedAt < (isLiveMode() ? 8000 : 30000)) return;
    var c = candles();
    if (!c) return;
    absInFlight = true;
    var live = isLiveMode();
    var params = new URLSearchParams({ symbol: symbol(), start: dayStr(c.t[0]), end: dayStr(c.t[c.t.length - 1]), sensitivity: String(sens()), mode: live ? "live" : "history" });
    var rn = replayNow();
    if (rn !== null) params.set("ref_ts", String(rn));
    fetch(apiUrl("/api/grokplus/absorption?") + params.toString()).then(function (r) {
      if (!r.ok) { absUnavailable = true; return null; }
      return r.json();
    }).then(function (d) {
      if (d && Array.isArray(d.events)) { absSignals = d.events; absUnavailable = false; lastRenderKey = ""; }
    }).catch(function () { absUnavailable = true; }).then(function () { absInFlight = false; absFetchedAt = Date.now(); });
  }

  // ---------------------------------------------------------------- tiers
  function tier1(entry) {
    var box = pickBox();
    if (box && boxPoc && boxPoc.price !== null && boxPoc.box && boxPoc.box.id === box.id) {
      return { price: boxPoc.price, name: "Kutu POC" };
    }
    if (box && (!boxPoc || boxPoc.box.id !== box.id)) return { price: null, name: "Kutu POC hesaplanıyor…" };
    var pd = prevDay;
    if (!pd) return { price: null, name: "Dün değer alanı yükleniyor…" };
    var cand = null;
    if (pd.vah !== null && pd.val !== null) {
      if (entry >= pd.vah) cand = { price: pd.val, name: "Dün VAL" };
      else if (entry <= pd.val) cand = { price: pd.vah, name: "Dün VAH" };
      else cand = isLong() ? { price: pd.vah, name: "Dün VAH" } : { price: pd.val, name: "Dün VAL" };
    }
    if (cand && beyond(cand.price, entry)) return cand;
    // Kural adayı işlem yönünde değilse: işlem yönündeki en yakın önceki gün seviyesi (POC / VAH / VAL)
    var best = null;
    [["Dün POC", pd.poc], ["Dün VAH", pd.vah], ["Dün VAL", pd.val]].forEach(function (lv) {
      if (lv[1] === null || lv[1] === undefined || !beyond(lv[1], entry)) return;
      if (!best || Math.abs(lv[1] - entry) < Math.abs(best.price - entry)) best = { price: lv[1], name: lv[0] };
    });
    if (best) return best;
    if (pd.poc === null && pd.vah === null) return { price: null, name: "Önceki gün profili yok" };
    return { price: null, name: "İşlem yönünde önceki gün seviyesi yok" };
  }

  function computeTiers() {
    tiers = [];
    if (state.entry === null) return;
    var entry = state.entry;
    var t1 = tier1(entry);
    tiers.push({ n: 1, price: t1.price, name: t1.name });
    var pd = prevDay;
    var t2 = pd ? (isLong() ? pd.high : pd.low) : null;
    tiers.push({ n: 2, price: t2, name: isLong() ? "Dün Yüksek" : "Dün Düşük" });

    var base = t2 !== null && t2 !== undefined ? t2 : (t1.price !== null ? t1.price : entry);
    if (!beyond(base, entry)) base = entry;
    var rt = refTime();
    var best = null;
    var opp = isLong() ? "bear" : "bull";
    for (var pass = 0; pass < 2 && best === null; pass++) {
      for (var i = 0; i < absSignals.length; i++) {
        var a = absSignals[i];
        if (!a || a.state !== "confirmed") continue;
        if (rt !== null && a.confirm_ts && a.confirm_ts > rt + 60) continue;
        if (pass === 0 && a.dir !== opp) continue;
        var p = typeof a.edge_price === "number" ? a.edge_price : a.price;
        if (!isFinite(p) || !beyond(p, base)) continue;
        if (best === null || Math.abs(p - base) < Math.abs(best.price - base)) best = { price: p, a: a };
      }
    }
    var t3none = absUnavailable ? "grok+ emilim verisi bu sunucuda yok" : "grok+ emilim kümesi yok";
    tiers.push({ n: 3, price: best ? best.price : null, name: best ? ("grok+ Emilim" + (best.a.status === "broken" ? " (kırılmış)" : "")) : t3none });
  }

  function suggestStop() {
    if (state.entry === null) return null;
    var tk = tick();
    var box = pickBox();
    if (box && state.entry >= box.p0 - tk && state.entry <= box.p1 + tk) {
      return isLong() ? box.p0 - 2 * tk : box.p1 + 2 * tk;
    }
    var best = null;
    for (var i = 0; i < absSignals.length; i++) {
      var a = absSignals[i];
      if (!a || a.state !== "confirmed") continue;
      if (isLong() ? a.dir !== "bull" : a.dir !== "bear") continue;
      var p = typeof a.edge_price === "number" ? a.edge_price : a.price;
      if (isLong() ? p < state.entry : p > state.entry) {
        if (best === null || Math.abs(p - state.entry) < Math.abs(best - state.entry)) best = p;
      }
    }
    if (best !== null) return isLong() ? best - 2 * tk : best + 2 * tk;
    if (box) return isLong() ? box.p0 - 2 * tk : box.p1 + 2 * tk;
    return null;
  }

  function distText(price) {
    var tk = tick();
    var d = price - state.entry;
    var ticks = Math.round(d / tk);
    var pct = d / state.entry * 100;
    var sg = function (x, s) { return (x > 0 ? "+" : x < 0 ? "−" : "") + s; };
    return sg(ticks, Math.abs(ticks).toLocaleString("tr-TR")) + " tick · " + sg(pct, "%" + fmtNum(Math.abs(pct), 2));
  }

  // ---------------------------------------------------------------- UI
  function ensureUi() {
    var gp = document.getElementById("grokplus-toggle");
    if (!btn) {
      btn = document.createElement("button");
      btn.id = "grok2plus-toggle";
      btn.className = "btn g2p-btn";
      btn.type = "button";
      btn.textContent = "Grok 2.0 Plus";
      btn.title = "Grok 2.0 Plus: kutu setup'ı için 3 kademeli hedef (Tier 1 kutu POC, Tier 2 dün yüksek/düşük, Tier 3 grok+ emilim)";
      btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOn(!on); });
      if (gp && gp.parentElement) {
        var caret = gp.nextElementSibling;
        var anchor = caret && caret.classList.contains("caret") ? caret : gp;
        anchor.parentElement.insertBefore(btn, anchor.nextSibling);
      } else {
        var stall = document.getElementById("stall-toggle");
        if (stall && stall.parentElement) stall.parentElement.insertBefore(btn, stall.nextSibling);
        else (document.querySelector("header.toolbar") || document.body).appendChild(btn);
      }
    }
    if (!win) {
      win = document.createElement("div");
      win.id = "grok2plus-win";
      win.className = "g2p-win hidden";
      win.innerHTML =
        "<div class='g2p-head' id='g2p-head'><span>Grok 2.0 Plus · Hedefler</span><span class='g2p-hbtns'>" +
          "<button type='button' id='g2p-collapse' title='Daralt / Genişlet'>–</button>" +
          "<button type='button' id='g2p-close' title='Kapat'>×</button></span></div>" +
        "<div class='g2p-body'>" +
          "<div class='g2p-row'><span class='g2p-lbl'>Yön</span><div class='g2p-seg'>" +
            "<button type='button' id='g2p-long'>Long (Alış)</button><button type='button' id='g2p-short'>Short (Satış)</button></div></div>" +
          "<div class='g2p-row'><span class='g2p-lbl'>Giriş</span><input type='number' id='g2p-entry' step='any' placeholder='Giriş fiyatı'></div>" +
          "<div class='g2p-row'><button type='button' class='g2p-mini' id='g2p-pick'>Grafikten Giriş Seç</button>" +
            "<button type='button' class='g2p-mini' id='g2p-last'>Güncel Fiyat</button></div>" +
          "<div class='g2p-row'><span class='g2p-lbl'>Stop</span><input type='number' id='g2p-stop' step='any' placeholder='İsteğe bağlı'>" +
            "<button type='button' class='g2p-mini' id='g2p-stopauto' title='Kutunun veya en yakın savunma seviyesinin hemen dışına stop öner'>Öner</button></div>" +
          "<div class='g2p-row'><button type='button' class='g2p-mini' id='g2p-clear'>Temizle</button><span class='g2p-rr' id='g2p-rr'></span></div>" +
          "<div class='g2p-tiers' id='g2p-tiers'></div>" +
          "<div class='g2p-note' id='g2p-note'></div>" +
        "</div>";
      document.body.appendChild(win);
      var r = btn.getBoundingClientRect();
      var left = 64;
      var top = Math.min(window.innerHeight - 320, r.bottom + 70);
      try {
        var pos = JSON.parse(localStorage.getItem(LS_KEY + ".pos") || "null");
        if (pos && isFinite(pos.left) && isFinite(pos.top)) { left = pos.left; top = pos.top; }
      } catch (e) {}
      win.style.left = Math.max(0, Math.min(window.innerWidth - 60, left)) + "px";
      win.style.top = Math.max(0, Math.min(window.innerHeight - 40, top)) + "px";
      bindWin();
    }
    if (!canvas) {
      var chartEl = document.getElementById("chart");
      var host = chartEl && chartEl.parentElement;
      if (host) {
        canvas = document.createElement("canvas");
        canvas.id = "grok2plus-canvas";
        canvas.className = "g2p-canvas hidden";
        host.appendChild(canvas);
      }
    }
  }

  function bindWin() {
    var $ = function (id) { return win.querySelector("#" + id); };
    $("g2p-close").addEventListener("click", function () { setOn(false); });
    $("g2p-collapse").addEventListener("click", function () {
      win.classList.toggle("collapsed");
      this.textContent = win.classList.contains("collapsed") ? "+" : "–";
    });
    $("g2p-long").addEventListener("click", function () { state.dir = "long"; saveState(); if (state.stopAuto) state.stop = suggestStop(); changed(); });
    $("g2p-short").addEventListener("click", function () { state.dir = "short"; saveState(); if (state.stopAuto) state.stop = suggestStop(); changed(); });
    $("g2p-entry").addEventListener("change", function () {
      var v = parseFloat(String(this.value).replace(",", "."));
      if (isFinite(v) && v > 0) { state.entry = v; state.entryTime = null; if (state.stopAuto) state.stop = suggestStop(); }
      changed();
    });
    $("g2p-stop").addEventListener("change", function () {
      var v = parseFloat(String(this.value).replace(",", "."));
      state.stop = isFinite(v) && v > 0 ? v : null;
      state.stopAuto = false;
      changed();
    });
    $("g2p-stopauto").addEventListener("click", function () {
      var s = suggestStop();
      if (s !== null) { state.stop = s; state.stopAuto = true; }
      changed();
    });
    $("g2p-last").addEventListener("click", function () {
      var p = lastPrice();
      if (p !== null) { state.entry = p; var rt = refTime(); state.entryTime = rt; if (state.stopAuto) state.stop = suggestStop(); }
      changed();
    });
    $("g2p-pick").addEventListener("click", function () { setPick(!pickMode); });
    $("g2p-clear").addEventListener("click", function () {
      state.entry = null; state.entryTime = null; state.stop = null; state.stopAuto = false;
      setPick(false);
      changed();
    });
    win.addEventListener("pointerdown", function (ev) { ev.stopPropagation(); });
    win.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });

    var head = $("g2p-head"), drag = null;
    head.addEventListener("pointerdown", function (ev) {
      if (ev.target.tagName === "BUTTON") return;
      drag = { dx: ev.clientX - win.offsetLeft, dy: ev.clientY - win.offsetTop };
      head.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    head.addEventListener("pointermove", function (ev) {
      if (!drag) return;
      var l = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - drag.dx));
      var t = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - drag.dy));
      win.style.left = l + "px"; win.style.top = t + "px";
    });
    head.addEventListener("pointerup", function () {
      if (!drag) return;
      drag = null;
      try { localStorage.setItem(LS_KEY + ".pos", JSON.stringify({ left: win.offsetLeft, top: win.offsetTop })); } catch (e) {}
    });
  }

  function setPick(v) {
    pickMode = !!v;
    var b = win && win.querySelector("#g2p-pick");
    if (b) { b.classList.toggle("armed", pickMode); b.textContent = pickMode ? "Grafiğe tıkla…" : "Grafikten Giriş Seç"; }
    var chartEl = document.getElementById("chart");
    if (chartEl) chartEl.style.cursor = pickMode ? "crosshair" : "";
  }

  function onChartPointer(ev) {
    if (!on || !pickMode) return;
    var o = of();
    var chartEl = document.getElementById("chart");
    if (!o || !o.candleSeries || !chartEl) return;
    var rect = chartEl.getBoundingClientRect();
    var x = ev.clientX - rect.left, y = ev.clientY - rect.top;
    var p = o.candleSeries.coordinateToPrice(y);
    if (p === null || !isFinite(p)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.type !== "pointerdown") return;
    var tk = tick();
    p = Math.round(p / tk) * tk;
    state.entry = Number(p.toPrecision(12));
    var t = null;
    try { t = o.chart.timeScale().coordinateToTime(x); } catch (e) {}
    if (t && typeof t === "object" && t.timestamp) t = t.timestamp;
    state.entryTime = typeof t === "number" ? t : null;
    if (state.entryTime === null) {
      // zaman ekseninden okunamazsa: tıklanan x'e en yakın görünen mum
      try {
        var c = candles(), ts = o.chart.timeScale(), best = null, bd = Infinity;
        for (var i = 0; i < c.t.length; i++) {
          var cx = ts.timeToCoordinate(c.t[i]);
          if (cx !== null && Math.abs(cx - x) < bd) { bd = Math.abs(cx - x); best = c.t[i]; }
        }
        state.entryTime = best;
      } catch (e2) {}
    }
    if (state.stopAuto) state.stop = suggestStop();
    setPick(false);
    changed();
  }

  function setOn(v) {
    on = !!v;
    if (btn) btn.classList.toggle("active", on);
    if (win) win.classList.toggle("hidden", !on);
    if (canvas) canvas.classList.toggle("hidden", !on);
    if (!on) {
      setPick(false);
      if (canvas) { var ctx = canvas.getContext("2d"); if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height); }
    } else {
      absFetchedAt = 0;
      changed();
    }
  }

  function changed() { lastRenderKey = ""; update(); }

  // ---------------------------------------------------------------- render
  function update() {
    if (!on) return;
    ensurePrevDay();
    ensureBoxPoc();
    ensureAbsorption();
    computeTiers();
    var cur = lastPrice();
    var boxes = drawnBoxes().map(function (b) { return b.id + ":" + b.t0 + ":" + b.p0 + ":" + b.p1; }).join(",");
    var key = [state.dir, state.entry, state.stop, cur, prevDay && prevDay.key, prevDay && prevDay.poc, boxPoc && boxPoc.key, boxPoc && boxPoc.price, absSignals.length, boxes, symbol()].join("|");
    if (key !== lastRenderKey) { lastRenderKey = key; renderPanel(cur); }
    draw(cur);
  }

  function activeTier(t, cur) {
    return t.price !== null && t.price !== undefined && isFinite(t.price) && (cur === null || beyond(t.price, cur));
  }

  function renderPanel(cur) {
    if (!win) return;
    var $ = function (id) { return win.querySelector("#" + id); };
    $("g2p-long").className = isLong() ? "on-long" : "";
    $("g2p-short").className = !isLong() ? "on-short" : "";
    var ei = $("g2p-entry");
    if (document.activeElement !== ei) ei.value = state.entry !== null ? String(Number(state.entry.toPrecision(12))) : "";
    var si = $("g2p-stop");
    if (document.activeElement !== si) si.value = state.stop !== null ? String(Number(state.stop.toPrecision(12))) : "";
    var rr = $("g2p-rr");
    rr.textContent = "";
    var list = $("g2p-tiers");
    var note = $("g2p-note");
    if (state.entry === null) {
      list.innerHTML = "<div class='g2p-note'>Giriş fiyatını seç: grafikten tıkla, güncel fiyatı al ya da yaz.</div>";
      note.textContent = "";
      return;
    }
    var html = "";
    var shown = 0;
    for (var i = 0; i < tiers.length; i++) {
      var t = tiers[i];
      var has = t.price !== null && t.price !== undefined && isFinite(t.price);
      var act = activeTier(t, cur);
      if (act) shown++;
      var sub;
      if (!has) sub = t.name;
      else if (!act) sub = t.name + " · " + fmtP(t.price) + " · fiyat bu hedefi geçti";
      else sub = t.name + " · " + fmtP(t.price) + " · " + distText(t.price);
      html += "<div class='g2p-tier" + (has && !act ? " passed" : "") + "'><span class='g2p-dot' style='background:" + COLORS[t.n] + "'></span>" +
        "<span><b style='color:" + COLORS[t.n] + "'>Tier " + t.n + "</b> <span class='g2p-sub'>" + sub + "</span></span></div>";
      if (act && state.stop !== null && Math.abs(state.entry - state.stop) > 0) {
        var r = Math.abs(t.price - state.entry) / Math.abs(state.entry - state.stop);
        rr.dataset["r" + t.n] = r.toFixed(2);
      }
    }
    list.innerHTML = html;
    if (state.stop !== null && Math.abs(state.entry - state.stop) > 0) {
      var parts = [];
      for (var k = 0; k < tiers.length; k++) {
        if (activeTier(tiers[k], cur)) parts.push("T" + tiers[k].n + " " + fmtNum(Math.abs(tiers[k].price - state.entry) / Math.abs(state.entry - state.stop), 2) + "R");
      }
      rr.textContent = "Stop " + fmtP(state.stop) + (parts.length ? " · " + parts.join(" · ") : "");
    }
    var mode = isLiveMode() ? "Canlı" : (replayNow() !== null ? "Replay" : "Geçmiş");
    note.textContent = mode + " · Güncel " + (cur !== null ? fmtP(cur) : "—") + " · Giriş " + fmtP(state.entry) +
      (shown ? "" : " · Yönde aktif hedef kalmadı") + (pickBox() ? "" : " · Giriş çizili bir kutunun içinde değil: Tier 1 önceki gün değer alanından");
  }

  function draw(cur) {
    if (!canvas || !on) return;
    var o = of();
    var chartEl = document.getElementById("chart");
    var host = canvas.parentElement;
    if (!o || !o.chart || !o.candleSeries || !chartEl || !host) return;
    var rect = chartEl.getBoundingClientRect();
    var hostRect = host.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = rect.width, h = rect.height;
    if (w <= 0 || h <= 0) return;
    canvas.style.left = (rect.left - hostRect.left) + "px";
    canvas.style.top = (rect.top - hostRect.top) + "px";
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (state.entry === null) return;

    var series = o.candleSeries;
    var ts = o.chart.timeScale();
    var c = candles();
    var x0 = 0;
    if (state.entryTime !== null && c) {
      var xx = ts.timeToCoordinate(barTimeOf(state.entryTime, c.t));
      if (xx !== null && isFinite(xx)) x0 = Math.max(0, xx);
    } else if (c) {
      var xl = ts.timeToCoordinate(c.t[c.t.length - 1]);
      if (xl !== null) x0 = Math.max(0, xl - 40);
    }
    var xEnd = w - 64;
    if (xEnd <= x0 + 10) x0 = Math.max(0, xEnd - 120);

    ctx.font = "600 11px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textBaseline = "middle";

    function hline(price, color, dash, width) {
      var y = series.priceToCoordinate(price);
      if (y === null || !isFinite(y)) return null;
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(x0, y + 0.5); ctx.lineTo(xEnd, y + 0.5); ctx.stroke();
      ctx.restore();
      return y;
    }
    function label(text, y, color, row) {
      if (y === null) return;
      var tw = ctx.measureText(text).width;
      var lx = Math.max(2, xEnd - tw - 10);
      var ly = y + (row || 0);
      ctx.save();
      ctx.fillStyle = "rgba(11,16,25,0.86)";
      ctx.strokeStyle = color; ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(lx - 4, ly - 8, tw + 8, 16, 4); else ctx.rect(lx - 4, ly - 8, tw + 8, 16);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillText(text, lx, ly);
      ctx.restore();
    }

    var ye = hline(state.entry, isLong() ? "rgba(52,211,153,.95)" : "rgba(251,113,133,.95)", [], 1.6);
    if (ye !== null) {
      ctx.save();
      ctx.fillStyle = isLong() ? "#34d399" : "#fb7185";
      ctx.beginPath(); ctx.arc(x0, ye, 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      label("Giriş · " + fmtP(state.entry) + " · " + (isLong() ? "Long" : "Short"), ye, isLong() ? "#6ee7b7" : "#fda4af", 0);
    }
    if (state.stop !== null) {
      var ys = hline(state.stop, "rgba(248,113,113,.9)", [3, 3], 1.2);
      label("Stop · " + fmtP(state.stop) + " · " + distText(state.stop), ys, "#fca5a5", 0);
    }
    var usedY = [];
    for (var i = 0; i < tiers.length; i++) {
      var t = tiers[i];
      if (!activeTier(t, cur)) continue;
      var col = COLORS[t.n];
      var y = hline(t.price, col, [7, 4], t.n === 1 ? 1.6 : 1.3);
      if (y === null) continue;
      ctx.save();
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(xEnd, y); ctx.lineTo(xEnd - 7, y - 4); ctx.lineTo(xEnd - 7, y + 4);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      var off = 0;
      for (var u = 0; u < usedY.length; u++) if (Math.abs(usedY[u] - (y + off)) < 16) off += (isLong() ? -17 : 17);
      usedY.push(y + off);
      label("Tier " + t.n + " · " + t.name + " · " + fmtP(t.price) + " · " + distText(t.price), y, col, off);
    }
  }

  function loop() {
    try { if (on) update(); } catch (e) { if (!loop.warned) { loop.warned = true; console.warn("Grok 2.0 Plus", e); } }
    requestAnimationFrame(loop);
  }

  function boot() {
    ensureUi();
    fetch(apiUrl("/api/symbols")).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { if (d && d.symbols) symbolsCache = d.symbols; }).catch(function () {});
    var wrap = document.querySelector(".chart-wrap") || document.getElementById("chart");
    if (wrap) {
      wrap.addEventListener("pointerdown", onChartPointer, true);
      wrap.addEventListener("click", function (ev) { if (on && pickMode) { ev.preventDefault(); ev.stopPropagation(); } }, true);
    }
    document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && pickMode) setPick(false); });
    window.__grok2plus = {
      version: 1,
      get on() { return on; },
      get state() { return { dir: state.dir, entry: state.entry, entryTime: state.entryTime, stop: state.stop }; },
      get tiers() { return tiers.map(function (t) { return { n: t.n, price: t.price, name: t.name }; }); },
      get prevDay() { return prevDay; },
      get boxPoc() { return boxPoc; },
      setEntry: function (p, t) { state.entry = p; state.entryTime = t == null ? null : t; changed(); },
      setDir: function (d) { state.dir = d === "short" ? "short" : "long"; changed(); },
      toggle: setOn
    };
    requestAnimationFrame(loop);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
