/* Grok Nihai — Dönüş & Devam Karar Motoru, Gerçek Geçmiş Testi ve İleri Kâğıt Günlüğü
 * - Başlangıçta kapalı, sürüklenebilir yüzer pencere (toolbar: "Grok Nihai ▾")
 * - Tahmini yüzde YOK: % yalnızca ölçülen geçmiş testi veya sonuçlanmış ileri günlükten gelir,
 *   daima n, kontrol tabanı ve kanıt seviyesi (kanıtlı / zayıf / veri birikiyor) ile birlikte gösterilir.
 * - Tüm kâğıt sinyallerde "kâğıt üzerinde" etiketi ve tek satırlık sebep-sonuç mekanizması bulunur.
 */
(function () {
  "use strict";
  if (window.__strixGrokNihaiLoaded) return;
  window.__strixGrokNihaiLoaded = true;

  var CFG_LS = "strix_groknihai_cfg_v1";
  var BT_LS  = "strix_groknihai_bt_v1";
  var FWD_LS = "strix_groknihai_fwd_v1";

  var DEFAULT_CFG = {
    tf: "15m",
    btDays: 30,
    swingLb: 5,
    sweepAtr: 0.25,
    vwapSigma: 1.8,
    volMult: 1.2,
    rrTarget: 2.0,
    feeBps: 8,
    maxHoldBars: 36,
    showLines: true,
    showMarkers: true,
    alertSound: false,
    alertBrowser: false,
    alertMinCond: 4
  };

  function loadJson(key, fb) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fb;
    } catch (e) { return fb; }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  var cfg = Object.assign({}, DEFAULT_CFG, loadJson(CFG_LS, {}));
  var btCache = loadJson(BT_LS, {});
  var fwdLog = loadJson(FWD_LS, []);
  if (!Array.isArray(fwdLog)) fwdLog = [];

  var S = {
    open: false,
    tab: "live", // live | backtest | forward | settings
    symbol: "BTCUSDT",
    loadingLive: false,
    liveErr: "",
    lastLiveTs: 0,
    bars: [],
    htfBars: [],
    ind: null,
    regime: null,
    deriv: { funding: null, oiChgPct: null, lsRatio: null, ts: 0 },
    setups: [],
    recentTriggers: [],
    selectedSetupId: null,
    priceLines: [],
    btRunning: false,
    btProgress: 0,
    btStatus: "",
    btResult: null,
    alertedKeys: {},
    pollTimer: null,
    rafId: 0
  };

  // ------------------------------------------------------------------ Helpers
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getSymbol() {
    var sel = document.getElementById("symbol");
    var v = sel && sel.value ? sel.value : (new URLSearchParams(location.search).get("symbol") || "BTCUSDT");
    return String(v).toUpperCase().replace(/[^A-Z0-9]/g, "") || "BTCUSDT";
  }
  function getHtf(tf) {
    if (tf === "5m") return "1h";
    if (tf === "15m") return "1h";
    if (tf === "1h") return "4h";
    return "1d";
  }
  function tfMs(tf) {
    var map = { "1m": 60000, "5m": 300000, "15m": 900000, "30m": 1800000, "1h": 3600000, "4h": 14400000, "1d": 86400000 };
    return map[tf] || 900000;
  }
  function fmtP(p) {
    if (!isFinite(p)) return "—";
    if (Math.abs(p) >= 1000) return p.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (Math.abs(p) >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return p.toFixed(5);
  }
  function fmtPct(v, dec) {
    if (!isFinite(v)) return "—";
    return "%" + (v * 100).toFixed(dec == null ? 1 : dec);
  }
  function fmtSigned(v, dec) {
    if (!isFinite(v)) return "—";
    var d = dec == null ? 2 : dec;
    return (v >= 0 ? "+" : "") + v.toFixed(d);
  }
  function fmtTimeTR(ms) {
    try {
      return new Date(ms).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      return new Date(ms).toISOString().slice(5, 16).replace("T", " ");
    }
  }
  function cfgHash() {
    return [cfg.swingLb, cfg.sweepAtr, cfg.vwapSigma, cfg.volMult, cfg.rrTarget, cfg.feeBps, cfg.maxHoldBars].join("_");
  }
  function btKey(sym, tf, days) {
    return [sym, tf, days, cfgHash()].join("|");
  }

  // Normal CDF / two-tailed p-value approximation (Abramowitz & Stegun)
  function normCdf(x) {
    var t = 1 / (1 + 0.2316419 * Math.abs(x));
    var d = 0.3989422804014327 * Math.exp(-x * x / 2);
    var p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x > 0 ? 1 - p : p;
  }
  function twoPropZ(w1, n1, w2, n2) {
    if (n1 <= 0 || n2 <= 0) return { z: 0, p: 1 };
    var p1 = w1 / n1, p2 = w2 / n2;
    var pool = (w1 + w2) / (n1 + n2);
    var se = Math.sqrt(Math.max(1e-9, pool * (1 - pool) * (1 / n1 + 1 / n2)));
    var z = (p1 - p2) / se;
    var pval = 2 * (1 - normCdf(Math.abs(z)));
    return { z: z, p: pval };
  }

  // Strict Evidence Classification per Nurtac's rules
  function classifyEvidence(stats) {
    if (!stats || !stats.n || stats.n <= 0) {
      return { level: "veri birikiyor", cls: "birik", showPct: false, label: "veri birikiyor (n=0)" };
    }
    var n = stats.n;
    var hr = stats.hitRate;
    var ctrl = stats.controlRate;
    var z = stats.z || 0;
    var avgR = stats.avgR || 0;
    var isProven = (n >= 100 && hr > ctrl && z >= 1.96 && avgR > 0);
    if (isProven) {
      return { level: "kanıtlı", cls: "kanitli", showPct: true, label: "kanıtlı" };
    }
    if (n >= 30) {
      return { level: "zayıf", cls: "zayif", showPct: true, label: "zayıf" };
    }
    return { level: "veri birikiyor", cls: "birik", showPct: true, label: "veri birikiyor (n=" + n + ")" };
  }

  function renderEvidenceBadge(stats) {
    var ev = classifyEvidence(stats);
    if (!ev.showPct) {
      return "<span class='stx-gn-ev'><span class='stx-gn-ev-lvl birik'>" + esc(ev.label) + "</span></span>";
    }
    var ctrlTxt = isFinite(stats.controlRate) ? (" · kontrol " + fmtPct(stats.controlRate, 1)) : "";
    var rTxt = isFinite(stats.avgR) ? (" · ort. R " + fmtSigned(stats.avgR, 2)) : "";
    return "<span class='stx-gn-ev'>" +
      "<span>ölçülen <b>" + fmtPct(stats.hitRate, 1) + "</b>" + ctrlTxt + " · n=" + stats.n + rTxt + "</span>" +
      "<span class='stx-gn-ev-lvl " + ev.cls + "'>" + esc(ev.label) + "</span>" +
      "</span>";
  }

  // ------------------------------------------------------------------ Data Fetching (Binance Futures + Spot fallback)
  async function fetchKlinesPage(sym, tf, limit, endTime) {
    var qs = "symbol=" + encodeURIComponent(sym) + "&interval=" + encodeURIComponent(tf) + "&limit=" + limit + (endTime ? "&endTime=" + endTime : "");
    var urls = [
      "https://fapi.binance.com/fapi/v1/klines?" + qs,
      "https://api.binance.com/api/v3/klines?" + qs
    ];
    for (var i = 0; i < urls.length; i++) {
      try {
        var r = await fetch(urls[i]);
        if (r.ok) {
          var arr = await r.json();
          if (Array.isArray(arr) && arr.length) return arr;
        }
      } catch (e) {}
    }
    return [];
  }

  function parseKlines(raw) {
    var out = new Array(raw.length);
    for (var i = 0; i < raw.length; i++) {
      var k = raw[i];
      var v = +k[5] || 0;
      var tb = +k[9] || 0;
      var delta = 2 * tb - v;
      out[i] = {
        t: +k[0],
        o: +k[1],
        h: +k[2],
        l: +k[3],
        c: +k[4],
        v: v,
        tb: tb,
        delta: delta,
        deltaRatio: v > 0 ? delta / v : 0
      };
    }
    return out;
  }

  async function fetchHistoricalKlines(sym, tf, days, onProg) {
    var ms = tfMs(tf);
    var totalBarsNeeded = Math.min(10000, Math.ceil((days * 86400000) / ms) + 120);
    var endTime = Date.now();
    var chunks = [];
    var fetched = 0;
    var guard = 0;
    while (fetched < totalBarsNeeded && guard < 12) {
      guard++;
      var batch = Math.min(1500, totalBarsNeeded - fetched);
      var raw = await fetchKlinesPage(sym, tf, batch, endTime);
      if (!raw.length) break;
      chunks.unshift(raw);
      fetched += raw.length;
      endTime = (+raw[0][0]) - 1;
      if (onProg) onProg(Math.min(45, Math.round((fetched / totalBarsNeeded) * 45)), "Mum verisi indiriliyor (" + fetched + " mum)...");
      if (raw.length < batch) break;
    }
    var merged = [];
    var seen = {};
    for (var c = 0; c < chunks.length; c++) {
      for (var j = 0; j < chunks[c].length; j++) {
        var ts = +chunks[c][j][0];
        if (!seen[ts]) { seen[ts] = true; merged.push(chunks[c][j]); }
      }
    }
    merged.sort(function (a, b) { return (+a[0]) - (+b[0]); });
    return parseKlines(merged);
  }

  async function fetchDerivatives(sym) {
    var out = { funding: null, oiChgPct: null, lsRatio: null, ts: Date.now() };
    try {
      var p1 = fetch("https://fapi.binance.com/fapi/v1/premiumIndex?symbol=" + encodeURIComponent(sym))
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var p2 = fetch("https://fapi.binance.com/futures/data/openInterestHist?symbol=" + encodeURIComponent(sym) + "&period=15m&limit=6")
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var p3 = fetch("https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=" + encodeURIComponent(sym) + "&period=15m&limit=2")
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var res = await Promise.all([p1, p2, p3]);
      if (res[0] && res[0].lastFundingRate != null) out.funding = +res[0].lastFundingRate;
      if (Array.isArray(res[1]) && res[1].length >= 2) {
        var oFirst = +res[1][0].sumOpenInterest;
        var oLast = +res[1][res[1].length - 1].sumOpenInterest;
        if (oFirst > 0) out.oiChgPct = (oLast - oFirst) / oFirst;
      }
      if (Array.isArray(res[2]) && res[2].length) {
        out.lsRatio = +res[2][res[2].length - 1].longShortRatio;
      }
    } catch (e) {}
    return out;
  }

  // Read live StrixCharts modules (reuse, never duplicate)
  function readLiveStrixContext() {
    var ctx = { obBidWall: null, obAskWall: null, obAbsorbing: null, btRecentHit: null, rpLevels: null };
    try {
      if (window.__strixObBrain && typeof window.__strixObBrain.walls === "function") {
        var ws = window.__strixObBrain.walls() || [];
        for (var i = 0; i < ws.length; i++) {
          var w = ws[i];
          if (!w || !w.price) continue;
          if (w.side === "bid" && (!ctx.obBidWall || (w.medMult || 0) > (ctx.obBidWall.medMult || 0))) ctx.obBidWall = w;
          if (w.side === "ask" && (!ctx.obAskWall || (w.medMult || 0) > (ctx.obAskWall.medMult || 0))) ctx.obAskWall = w;
          if ((w.refills || 0) >= 1 || (w.absRate || 0) > 0) ctx.obAbsorbing = w;
        }
      }
    } catch (e) {}
    try {
      if (window.__strixBigTrade && typeof window.__strixBigTrade.state === "function") {
        var bts = window.__strixBigTrade.state();
        if (bts && Array.isArray(bts.hits) && bts.hits.length) {
          var lastH = bts.hits[bts.hits.length - 1];
          if (lastH && (Date.now() - (lastH.tLast || lastH.t || 0)) < 180000) ctx.btRecentHit = lastH;
        }
      }
    } catch (e) {}
    try {
      if (window.__strixRangeProfile && typeof window.__strixRangeProfile.state === "function") {
        var rps = window.__strixRangeProfile.state();
        if (rps && Array.isArray(rps.items) && rps.items.length) {
          ctx.rpLevels = rps.items[rps.items.length - 1];
        }
      }
    } catch (e) {}
    return ctx;
  }

  // ------------------------------------------------------------------ Indicators (Deterministic, O(n))
  function computeIndicators(bars) {
    var n = bars.length;
    var ema20 = new Float64Array(n);
    var ema50 = new Float64Array(n);
    var atr = new Float64Array(n);
    var adx = new Float64Array(n);
    var volSma = new Float64Array(n);
    var cvd = new Float64Array(n);
    var vwap = new Float64Array(n);
    var vwapStd = new Float64Array(n);
    var bbw = new Float64Array(n);

    var k20 = 2 / 21, k50 = 2 / 51;
    var trSum = 0, pDmSum = 0, mDmSum = 0, dxSum = 0;
    var dayKey = -1, pvSum = 0, vSum = 0, p2vSum = 0;
    var cSum = 0;

    for (var i = 0; i < n; i++) {
      var b = bars[i];
      var typ = (b.h + b.l + b.c) / 3;
      if (i === 0) {
        ema20[0] = b.c;
        ema50[0] = b.c;
        atr[0] = b.h - b.l;
        cvd[0] = b.delta;
      } else {
        ema20[i] = b.c * k20 + ema20[i - 1] * (1 - k20);
        ema50[i] = b.c * k50 + ema50[i - 1] * (1 - k50);
        cvd[i] = cvd[i - 1] + b.delta;
        var prev = bars[i - 1];
        var tr = Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c));
        var upM = b.h - prev.h;
        var dnM = prev.l - b.l;
        var pDm = (upM > dnM && upM > 0) ? upM : 0;
        var mDm = (dnM > upM && dnM > 0) ? dnM : 0;
        if (i <= 14) {
          trSum += tr; pDmSum += pDm; mDmSum += mDm;
          atr[i] = trSum / i;
        } else {
          trSum = trSum - (trSum / 14) + tr;
          pDmSum = pDmSum - (pDmSum / 14) + pDm;
          mDmSum = mDmSum - (mDmSum / 14) + mDm;
          atr[i] = trSum / 14;
        }
        var pDi = trSum > 0 ? (100 * pDmSum / trSum) : 0;
        var mDi = trSum > 0 ? (100 * mDmSum / trSum) : 0;
        var dx = (pDi + mDi) > 0 ? (100 * Math.abs(pDi - mDi) / (pDi + mDi)) : 0;
        if (i < 28) {
          dxSum += dx;
          adx[i] = dxSum / Math.max(1, i - 13);
        } else {
          adx[i] = (adx[i - 1] * 13 + dx) / 14;
        }
      }

      // Volume SMA 20
      cSum += b.v;
      if (i >= 20) cSum -= bars[i - 20].v;
      volSma[i] = cSum / Math.min(20, i + 1);

      // UTC-day Session VWAP & std
      var dk = Math.floor(b.t / 86400000);
      if (dk !== dayKey) { dayKey = dk; pvSum = 0; vSum = 0; p2vSum = 0; }
      pvSum += typ * b.v;
      vSum += b.v;
      p2vSum += typ * typ * b.v;
      var vw = vSum > 0 ? pvSum / vSum : typ;
      vwap[i] = vw;
      var variance = vSum > 0 ? Math.max(0, (p2vSum / vSum) - vw * vw) : 0;
      vwapStd[i] = Math.sqrt(variance);

      // BB Width (20)
      if (i >= 19) {
        var s = 0, s2 = 0;
        for (var j = i - 19; j <= i; j++) { s += bars[j].c; s2 += bars[j].c * bars[j].c; }
        var mean = s / 20;
        var sd = Math.sqrt(Math.max(0, s2 / 20 - mean * mean));
        bbw[i] = mean > 0 ? (4 * sd) / mean : 0;
      }
    }

    return { ema20: ema20, ema50: ema50, atr: atr, adx: adx, volSma: volSma, cvd: cvd, vwap: vwap, vwapStd: vwapStd, bbw: bbw };
  }

  function detectKillZone() {
    var d = new Date();
    var utcH = d.getUTCHours() + d.getUTCMinutes() / 60;
    if (utcH >= 0 && utcH < 4) return { name: "Asya KZ", cls: "neu" };
    if (utcH >= 7 && utcH < 10) return { name: "Londra Açılış KZ", cls: "bull" };
    if (utcH >= 12 && utcH < 15) return { name: "NY Açılış KZ", cls: "sqz" };
    if (utcH >= 15 && utcH < 17) return { name: "Londra Kapanış", cls: "neu" };
    return { name: "Seans Dışı", cls: "neu" };
  }

  function computeRegime(bars, ind, htfBars, deriv, strixCtx) {
    var i = bars.length - 1;
    if (i < 55) return null;
    var b = bars[i];
    var adxV = ind.adx[i];
    var e20 = ind.ema20[i], e50 = ind.ema50[i];
    var bbwCur = ind.bbw[i];
    var bbwBelow = 0;
    for (var j = Math.max(20, i - 50); j < i; j++) if (ind.bbw[j] < bbwCur) bbwBelow++;
    var bbwPct = bbwBelow / Math.max(1, i - Math.max(20, i - 50));

    var regLabel = "YATAY (Range)";
    var regCls = "neu";
    if (bbwPct <= 0.22 && adxV < 22) {
      regLabel = "SIKIŞMA (Squeeze)";
      regCls = "sqz";
    } else if (adxV >= 22 && e20 > e50 && b.c > e20) {
      regLabel = "YÜKSELİŞ TRENDİ";
      regCls = "bull";
    } else if (adxV >= 22 && e20 < e50 && b.c < e20) {
      regLabel = "DÜŞÜŞ TRENDİ";
      regCls = "bear";
    }

    // MTF bias
    var mtfLabel = "Nötr", mtfDir = 0, mtfCls = "neu";
    if (htfBars && htfBars.length >= 52) {
      var hInd = computeIndicators(htfBars);
      var hi = htfBars.length - 1;
      var hc = htfBars[hi].c;
      if (hInd.ema20[hi] > hInd.ema50[hi] && hc >= hInd.ema20[hi]) { mtfLabel = getHtf(cfg.tf) + " Yükseliş"; mtfDir = 1; mtfCls = "bull"; }
      else if (hInd.ema20[hi] < hInd.ema50[hi] && hc <= hInd.ema20[hi]) { mtfLabel = getHtf(cfg.tf) + " Düşüş"; mtfDir = -1; mtfCls = "bear"; }
      else { mtfLabel = getHtf(cfg.tf) + " Karışık"; }
    }

    var vwZ = ind.vwapStd[i] > 0 ? (b.c - ind.vwap[i]) / ind.vwapStd[i] : 0;

    // Derivatives squeeze fuel
    var sqzFuel = "Dengeli", sqzCls = "neu";
    if (deriv && deriv.funding != null) {
      if (deriv.funding <= -0.0002 || (deriv.lsRatio != null && deriv.lsRatio < 0.85)) {
        sqzFuel = "Short Sıkışma Yakıtı"; sqzCls = "bull";
      } else if (deriv.funding >= 0.0004 || (deriv.lsRatio != null && deriv.lsRatio > 1.6)) {
        sqzFuel = "Long Kalabalık (Risk)"; sqzCls = "bear";
      }
    }

    return {
      regLabel: regLabel, regCls: regCls,
      adx: adxV, bbwPct: bbwPct,
      mtfLabel: mtfLabel, mtfDir: mtfDir, mtfCls: mtfCls,
      vwap: ind.vwap[i], vwapZ: vwZ,
      sqzFuel: sqzFuel, sqzCls: sqzCls,
      funding: deriv ? deriv.funding : null,
      oiChgPct: deriv ? deriv.oiChgPct : null,
      lsRatio: deriv ? deriv.lsRatio : null,
      kz: detectKillZone(),
      strixCtx: strixCtx
    };
  }

  // ------------------------------------------------------------------ 5 Deterministic Setup Evaluators
  var SETUP_META = [
    {
      id: "sweep_reclaim",
      name: "Likidite Süpürme & Geri Alım",
      kind: "DÖNÜŞ",
      kindCls: "rev",
      mechLong: "Swing dip altındaki stoplar fitille süpürüldü, alıcılar satışı emip fiyatı seviyenin içine kapattı; tuzağa düşen shortlar yukarı yakıt oluşturur.",
      mechShort: "Swing tepe üstündeki stoplar fitille süpürüldü, satıcılar alışı emip fiyatı seviyenin içine kapattı; tuzağa düşen longlar aşağı yakıt oluşturur."
    },
    {
      id: "delta_div_choch",
      name: "Delta Uyumsuzluğu + Yapı Kırılımı",
      kind: "DÖNÜŞ",
      kindCls: "rev",
      mechLong: "Fiyat yeni dip yaparken kümülatif taker deltası daha yüksek dip yaptı (satış baskısı tükendi) ve mikro tepe kırılımı alıcı kontrolünü teyit etti.",
      mechShort: "Fiyat yeni tepe yaparken kümülatif taker deltası daha düşük tepe yaptı (alış baskısı tükendi) ve mikro dip kırılımı satıcı kontrolünü teyit etti."
    },
    {
      id: "vwap_stretch_rev",
      name: "VWAP ±σ Ekstrem Tükenme",
      kind: "DÖNÜŞ",
      kindCls: "rev",
      mechLong: "Fiyat gün içi VWAP'tan aşırı aşağı gerildi, yüksek hacimli reddedilme mumuyla satış tükendi; ortalama (VWAP) yönüne geri çekilme başlar.",
      mechShort: "Fiyat gün içi VWAP'tan aşırı yukarı gerildi, yüksek hacimli reddedilme mumuyla alış tükendi; ortalama (VWAP) yönüne geri çekilme başlar."
    },
    {
      id: "trend_pullback",
      name: "Trend VWAP / EMA Geri Çekilmesi",
      kind: "DEVAM",
      kindCls: "cont",
      mechLong: "Yükseliş trendinde fiyat VWAP/EMA20 değer bölgesine geri çekildi, yapı bozulmadan taker deltası tekrar alıcı lehine döndü.",
      mechShort: "Düşüş trendinde fiyat VWAP/EMA20 değer bölgesine geri çekildi, yapı bozulmadan taker deltası tekrar satıcı lehine döndü."
    },
    {
      id: "breakout_retest",
      name: "Kırılım & Kabul Retesti",
      kind: "DEVAM",
      kindCls: "cont",
      mechLong: "Fiyat son konsolidasyon tepesini hacimle kırdı, retest mumunda eski direncin üzerinde pozitif delta ile tutundu (kabul).",
      mechShort: "Fiyat son konsolidasyon dibini hacimle kırdı, retest mumunda eski desteğin altında negatif delta ile tutundu (kabul)."
    }
  ];

  function evalSweepReclaim(bars, ind, i, c, liveCtx) {
    var lb = Math.max(3, c.swingLb | 0);
    if (i < lb * 3 + 5) return null;
    var b = bars[i], atrV = Math.max(1e-8, ind.atr[i]);
    var volR = ind.volSma[i] > 0 ? b.v / ind.volSma[i] : 0;

    // Find recent swing low & swing high in [i-30 .. i-2]
    var swLow = Infinity, swHigh = -Infinity;
    for (var j = Math.max(2, i - 28); j <= i - 2; j++) {
      if (bars[j].l < swLow) swLow = bars[j].l;
      if (bars[j].h > swHigh) swHigh = bars[j].h;
    }

    var sweepLo = swLow - b.l;
    var sweepHi = b.h - swHigh;
    var isLongSide = sweepLo >= sweepHi;
    var dir = isLongSide ? "LONG" : "SHORT";
    var sweepDist = isLongSide ? sweepLo : sweepHi;
    var reclaimed = isLongSide ? (b.c > swLow && b.c > b.o) : (b.c < swHigh && b.c < b.o);
    var deltaOk = isLongSide ? (b.delta > 0 || (b.deltaRatio > -0.08 && b.c > (b.h + b.l) * 0.55))
                             : (b.delta < 0 || (b.deltaRatio < 0.08 && b.c < (b.h + b.l) * 0.45));
    var volOk = volR >= c.volMult;
    var sweepOk = sweepDist >= c.sweepAtr * atrV;

    var obSupport = false, obVal = "duvar yok";
    if (liveCtx && liveCtx.obBidWall && isLongSide) { obSupport = true; obVal = "Bid duvar " + (liveCtx.obBidWall.medMult || 0).toFixed(1) + "×"; }
    else if (liveCtx && liveCtx.obAskWall && !isLongSide) { obSupport = true; obVal = "Ask duvar " + (liveCtx.obAskWall.medMult || 0).toFixed(1) + "×"; }
    else {
      var vwZ = ind.vwapStd[i] > 0 ? (b.c - ind.vwap[i]) / ind.vwapStd[i] : 0;
      obSupport = isLongSide ? (vwZ <= -0.8) : (vwZ >= 0.8);
      obVal = "VWAP " + fmtSigned(vwZ, 1) + "σ";
    }

    var checks = [
      { label: "Swing seviyesi fitille süpürüldü (≥" + c.sweepAtr + "×ATR)", ok: sweepOk, val: (sweepDist / atrV).toFixed(2) + "×ATR" },
      { label: "Kapanış seviyenin içine geri döndü (Reclaim)", ok: reclaimed, val: fmtP(b.c) + (isLongSide ? " > " : " < ") + fmtP(isLongSide ? swLow : swHigh) },
      { label: "Taker delta dönüş yönünde onay verdi", ok: deltaOk, val: "Δ " + fmtSigned(b.delta, 1) + " (" + fmtPct(b.deltaRatio, 0) + ")" },
      { label: "Hacim ortalamanın üzerinde (≥" + c.volMult + "×)", ok: volOk, val: volR.toFixed(2) + "×" },
      { label: "Ek bağlam (VWAP sapması / OB duvarı)", ok: obSupport, val: obVal }
    ];
    var met = checks.filter(function (x) { return x.ok; }).length;
    var triggered = sweepOk && reclaimed && deltaOk && volOk;

    var entry = b.c;
    var risk = isLongSide ? Math.max(atrV * 0.6, (entry - b.l) + atrV * 0.15) : Math.max(atrV * 0.6, (b.h - entry) + atrV * 0.15);
    var stop = isLongSide ? entry - risk : entry + risk;
    var target = isLongSide ? entry + risk * c.rrTarget : entry - risk * c.rrTarget;
    var invText = isLongSide
      ? ("Süpürme dibi (" + fmtP(b.l) + ") altında mum kapanışı senaryoyu iptal eder.")
      : ("Süpürme tepesi (" + fmtP(b.h) + ") üstünde mum kapanışı senaryoyu iptal eder.");

    return {
      id: "sweep_reclaim", dir: dir, triggered: triggered, met: met, total: 5,
      checks: checks, entry: entry, stop: stop, target: target, rr: c.rrTarget,
      invalidation: invText,
      triggerSummary: "Fitil " + (sweepDist / atrV).toFixed(2) + "×ATR · Hacim " + volR.toFixed(2) + "× · Δ " + fmtSigned(b.delta, 1)
    };
  }

  function evalDeltaDivChoch(bars, ind, i, c) {
    if (i < 40) return null;
    var b = bars[i], atrV = Math.max(1e-8, ind.atr[i]);
    var volR = ind.volSma[i] > 0 ? b.v / ind.volSma[i] : 0;

    // Split last 24 bars into older window [i-24..i-11] and recent window [i-10..i-1]
    var oldLo = Infinity, oldLoI = i - 20, oldHi = -Infinity, oldHiI = i - 20;
    var recLo = Infinity, recLoI = i - 5, recHi = -Infinity, recHiI = i - 5;
    for (var j = i - 24; j <= i - 11; j++) {
      if (bars[j].l < oldLo) { oldLo = bars[j].l; oldLoI = j; }
      if (bars[j].h > oldHi) { oldHi = bars[j].h; oldHiI = j; }
    }
    for (var k = i - 10; k <= i - 1; k++) {
      if (bars[k].l < recLo) { recLo = bars[k].l; recLoI = k; }
      if (bars[k].h > recHi) { recHi = bars[k].h; recHiI = k; }
    }

    var bullPriceDiv = recLo < oldLo;
    var bullCvdDiv = ind.cvd[recLoI] > ind.cvd[oldLoI];
    var bearPriceDiv = recHi > oldHi;
    var bearCvdDiv = ind.cvd[recHiI] < ind.cvd[oldHiI];

    // Micro CHoCH: close breaks previous 3-bar high (for long) or 3-bar low (for short)
    var microHi = Math.max(bars[i - 1].h, bars[i - 2].h, bars[i - 3].h);
    var microLo = Math.min(bars[i - 1].l, bars[i - 2].l, bars[i - 3].l);
    var bullChoch = b.c > microHi;
    var bearChoch = b.c < microLo;

    var bullScore = (bullPriceDiv ? 1 : 0) + (bullCvdDiv ? 1 : 0) + (bullChoch ? 1 : 0) + (b.delta > 0 ? 1 : 0);
    var bearScore = (bearPriceDiv ? 1 : 0) + (bearCvdDiv ? 1 : 0) + (bearChoch ? 1 : 0) + (b.delta < 0 ? 1 : 0);
    var isLong = bullScore >= bearScore;
    var dir = isLong ? "LONG" : "SHORT";

    var pDiv = isLong ? bullPriceDiv : bearPriceDiv;
    var cDiv = isLong ? bullCvdDiv : bearCvdDiv;
    var choch = isLong ? bullChoch : bearChoch;
    var dFlip = isLong ? (b.delta > 0) : (b.delta < 0);
    var climaxVol = Math.max(volR, ind.volSma[i - 1] > 0 ? bars[i - 1].v / ind.volSma[i - 1] : 0) >= 1.3;

    var checks = [
      { label: "Fiyat yeni uç yaptı (" + (isLong ? "daha düşük dip" : "daha yüksek tepe") + ")", ok: pDiv, val: isLong ? (fmtP(recLo) + " < " + fmtP(oldLo)) : (fmtP(recHi) + " > " + fmtP(oldHi)) },
      { label: "Kümülatif Taker Delta uyumsuzluk verdi", ok: cDiv, val: isLong ? "CVD yüksek dip" : "CVD düşük tepe" },
      { label: "Mikro yapı kırılımı (3-mum CHoCH)", ok: choch, val: fmtP(b.c) + (isLong ? " > " : " < ") + fmtP(isLong ? microHi : microLo) },
      { label: "Tetik mumunda taker delta yön lehine", ok: dFlip, val: "Δ " + fmtSigned(b.delta, 1) },
      { label: "Son 2 mumda hacim teyidi (≥1.3×)", ok: climaxVol, val: volR.toFixed(2) + "×" }
    ];
    var met = checks.filter(function (x) { return x.ok; }).length;
    var triggered = pDiv && cDiv && choch && dFlip;

    var entry = b.c;
    var risk = isLong ? Math.max(atrV * 0.8, (entry - recLo) + atrV * 0.15) : Math.max(atrV * 0.8, (recHi - entry) + atrV * 0.15);
    var stop = isLong ? entry - risk : entry + risk;
    var target = isLong ? entry + risk * c.rrTarget : entry - risk * c.rrTarget;
    var invText = isLong
      ? ("Uyumsuzluk dibi (" + fmtP(recLo) + ") kırılırsa dönüş tezi iptal olur.")
      : ("Uyumsuzluk tepesi (" + fmtP(recHi) + ") aşılırsa dönüş tezi iptal olur.");

    return {
      id: "delta_div_choch", dir: dir, triggered: triggered, met: met, total: 5,
      checks: checks, entry: entry, stop: stop, target: target, rr: c.rrTarget,
      invalidation: invText,
      triggerSummary: "CVD uyumsuzluğu · CHoCH " + fmtP(isLong ? microHi : microLo) + " · Δ " + fmtSigned(b.delta, 1)
    };
  }

  function evalVwapStretchRev(bars, ind, i, c) {
    if (i < 35) return null;
    var b = bars[i], atrV = Math.max(1e-8, ind.atr[i]);
    var volR = ind.volSma[i] > 0 ? b.v / ind.volSma[i] : 0;
    var vw = ind.vwap[i], sd = ind.vwapStd[i];
    var z = sd > 0 ? (b.c - vw) / sd : 0;
    var isLong = z <= 0;
    var dir = isLong ? "LONG" : "SHORT";

    var stretched = Math.abs(z) >= c.vwapSigma;
    var body = Math.max(1e-8, Math.abs(b.c - b.o));
    var wick = isLong ? (Math.min(b.o, b.c) - b.l) : (b.h - Math.max(b.o, b.c));
    var reject = (wick / body >= 0.9) || (isLong ? (b.c > b.o && b.c > bars[i - 1].h) : (b.c < b.o && b.c < bars[i - 1].l));
    var volClimax = volR >= Math.max(1.3, c.volMult);
    var deltaTurn = isLong ? (b.delta > 0) : (b.delta < 0);
    var notRunaway = ind.adx[i] < 32;

    var checks = [
      { label: "VWAP sapması ekstrem (≥" + c.vwapSigma + "σ)", ok: stretched, val: fmtSigned(z, 2) + "σ" },
      { label: "Reddedilme fitili veya yutan dönüş mumu", ok: reject, val: "Fitil/Gövde " + (wick / body).toFixed(2) + "×" },
      { label: "Hacim klimaksı (≥" + Math.max(1.3, c.volMult).toFixed(1) + "×)", ok: volClimax, val: volR.toFixed(2) + "×" },
      { label: "Taker delta dönüş yönüne geçti", ok: deltaTurn, val: "Δ " + fmtSigned(b.delta, 1) },
      { label: "Kaçan trend değil (ADX < 32)", ok: notRunaway, val: "ADX " + ind.adx[i].toFixed(1) }
    ];
    var met = checks.filter(function (x) { return x.ok; }).length;
    var triggered = stretched && reject && volClimax && deltaTurn;

    var entry = b.c;
    var risk = isLong ? Math.max(atrV * 0.7, (entry - b.l) + atrV * 0.2) : Math.max(atrV * 0.7, (b.h - entry) + atrV * 0.2);
    var stop = isLong ? entry - risk : entry + risk;
    var vwapDist = Math.abs(vw - entry);
    var tgtDist = Math.max(risk * Math.min(c.rrTarget, 1.8), vwapDist);
    var target = isLong ? entry + tgtDist : entry - tgtDist;
    var rr = tgtDist / risk;
    var invText = isLong
      ? ("Reddedilme dibi (" + fmtP(b.l) + ") altında kapanış mean-reversion tezini iptal eder.")
      : ("Reddedilme tepesi (" + fmtP(b.h) + ") üstünde kapanış mean-reversion tezini iptal eder.");

    return {
      id: "vwap_stretch_rev", dir: dir, triggered: triggered, met: met, total: 5,
      checks: checks, entry: entry, stop: stop, target: target, rr: rr,
      invalidation: invText,
      triggerSummary: "VWAP " + fmtSigned(z, 2) + "σ · Hacim " + volR.toFixed(2) + "× · ADX " + ind.adx[i].toFixed(0)
    };
  }

  function evalTrendPullback(bars, ind, i, c, mtfDir) {
    if (i < 55) return null;
    var b = bars[i], atrV = Math.max(1e-8, ind.atr[i]);
    var e20 = ind.ema20[i], e50 = ind.ema50[i], vw = ind.vwap[i];
    var isLong = e20 >= e50;
    var dir = isLong ? "LONG" : "SHORT";

    var trendOk = ind.adx[i] >= 18 && (isLong ? (e20 > e50 && ind.ema20[i] > ind.ema20[i - 3]) : (e20 < e50 && ind.ema20[i] < ind.ema20[i - 3]));
    var distEma = isLong ? Math.abs(b.l - e20) / atrV : Math.abs(b.h - e20) / atrV;
    var distVw = isLong ? Math.abs(b.l - vw) / atrV : Math.abs(b.h - vw) / atrV;
    var nearZone = Math.min(distEma, distVw) <= 0.45;
    var resumeCandle = isLong ? (b.c > b.o && b.c > e20 && b.delta > 0) : (b.c < b.o && b.c < e20 && b.delta < 0);
    var structIntact = isLong ? (b.l > e50 - atrV * 0.25) : (b.h < e50 + atrV * 0.25);
    var mtfAligned = (mtfDir === 0) ? true : (isLong ? mtfDir > 0 : mtfDir < 0);

    var checks = [
      { label: "Trend rejimi aktif (EMA20/50 + ADX ≥ 18)", ok: trendOk, val: "ADX " + ind.adx[i].toFixed(1) },
      { label: "VWAP veya EMA20 değer bölgesine temas (≤0.45×ATR)", ok: nearZone, val: Math.min(distEma, distVw).toFixed(2) + "×ATR" },
      { label: "Trend yönünde kapanış + Taker Delta onayı", ok: resumeCandle, val: "Δ " + fmtSigned(b.delta, 1) },
      { label: "Ana trend yapısı (EMA50) korunuyor", ok: structIntact, val: "EMA50 " + fmtP(e50) },
      { label: "Üst zaman dilimi (MTF) trendle uyumlu", ok: mtfAligned, val: mtfDir > 0 ? "Yükseliş" : (mtfDir < 0 ? "Düşüş" : "Nötr/Test") }
    ];
    var met = checks.filter(function (x) { return x.ok; }).length;
    var triggered = trendOk && nearZone && resumeCandle && structIntact;

    var entry = b.c;
    var risk = isLong ? Math.max(atrV * 0.75, (entry - Math.min(b.l, e50)) + atrV * 0.15) : Math.max(atrV * 0.75, (Math.max(b.h, e50) - entry) + atrV * 0.15);
    var stop = isLong ? entry - risk : entry + risk;
    var target = isLong ? entry + risk * c.rrTarget : entry - risk * c.rrTarget;
    var invText = isLong
      ? ("EMA50 (" + fmtP(e50) + ") altında mum kapanışı yükseliş devam yapısını bozar.")
      : ("EMA50 (" + fmtP(e50) + ") üstünde mum kapanışı düşüş devam yapısını bozar.");

    return {
      id: "trend_pullback", dir: dir, triggered: triggered, met: met, total: 5,
      checks: checks, entry: entry, stop: stop, target: target, rr: c.rrTarget,
      invalidation: invText,
      triggerSummary: "ADX " + ind.adx[i].toFixed(1) + " · Bölge mesafe " + Math.min(distEma, distVw).toFixed(2) + "×ATR · Δ " + fmtSigned(b.delta, 1)
    };
  }

  function evalBreakoutRetest(bars, ind, i, c) {
    if (i < 40) return null;
    var b = bars[i], atrV = Math.max(1e-8, ind.atr[i]);
    var volR = ind.volSma[i] > 0 ? b.v / ind.volSma[i] : 0;

    // Prior range [i-28 .. i-6]
    var rHi = -Infinity, rLo = Infinity;
    for (var j = i - 28; j <= i - 6; j++) {
      if (bars[j].h > rHi) rHi = bars[j].h;
      if (bars[j].l < rLo) rLo = bars[j].l;
    }

    // Did a breakout occur in [i-5 .. i-1]?
    var brokeUp = false, brokeDn = false, boVolOk = false;
    for (var k = i - 5; k <= i - 1; k++) {
      var vr = ind.volSma[k] > 0 ? bars[k].v / ind.volSma[k] : 0;
      if (bars[k].c > rHi) { brokeUp = true; if (vr >= c.volMult) boVolOk = true; }
      if (bars[k].c < rLo) { brokeDn = true; if (vr >= c.volMult) boVolOk = true; }
    }

    var isLong = brokeUp || (!brokeDn && b.c >= (rHi + rLo) * 0.5);
    var dir = isLong ? "LONG" : "SHORT";
    var lvl = isLong ? rHi : rLo;
    var hadBreak = isLong ? brokeUp : brokeDn;
    var retested = isLong ? (b.l <= lvl + atrV * 0.35 && b.l >= lvl - atrV * 0.6) : (b.h >= lvl - atrV * 0.35 && b.h <= lvl + atrV * 0.6);
    var accepted = isLong ? (b.c > lvl && b.c > b.o) : (b.c < lvl && b.c < b.o);
    var deltaOk = isLong ? (b.delta > 0) : (b.delta < 0);
    var volConfirm = boVolOk || volR >= c.volMult;

    var checks = [
      { label: "Son 22-mum aralığı son 5 mumda kırıldı", ok: hadBreak, val: (isLong ? "Üst " : "Alt ") + fmtP(lvl) },
      { label: "Kırılan seviyeye retest geldi", ok: retested, val: "Mesafe " + (Math.abs((isLong ? b.l : b.h) - lvl) / atrV).toFixed(2) + "×ATR" },
      { label: "Kapanış seviyenin kırılım tarafında (Kabul)", ok: accepted, val: fmtP(b.c) },
      { label: "Taker delta kırılım yönünde pozitif/negatif", ok: deltaOk, val: "Δ " + fmtSigned(b.delta, 1) },
      { label: "Kırılım veya retest hacmi ≥" + c.volMult + "×", ok: volConfirm, val: volR.toFixed(2) + "×" }
    ];
    var met = checks.filter(function (x) { return x.ok; }).length;
    var triggered = hadBreak && retested && accepted && deltaOk;

    var entry = b.c;
    var risk = isLong ? Math.max(atrV * 0.75, (entry - Math.min(b.l, lvl)) + atrV * 0.25) : Math.max(atrV * 0.75, (Math.max(b.h, lvl) - entry) + atrV * 0.25);
    var stop = isLong ? entry - risk : entry + risk;
    var target = isLong ? entry + risk * c.rrTarget : entry - risk * c.rrTarget;
    var invText = isLong
      ? ("Kırılan direnç (" + fmtP(lvl) + ") altına geri kapanış sahte kırılım (iptal) demektir.")
      : ("Kırılan destek (" + fmtP(lvl) + ") üstüne geri kapanış sahte kırılım (iptal) demektir.");

    return {
      id: "breakout_retest", dir: dir, triggered: triggered, met: met, total: 5,
      checks: checks, entry: entry, stop: stop, target: target, rr: c.rrTarget,
      invalidation: invText,
      triggerSummary: "Seviye " + fmtP(lvl) + " · Retest kabul · Δ " + fmtSigned(b.delta, 1)
    };
  }

  function evaluateAllAt(bars, ind, i, c, mtfDir, liveCtx) {
    var list = [
      evalSweepReclaim(bars, ind, i, c, liveCtx),
      evalDeltaDivChoch(bars, ind, i, c),
      evalVwapStretchRev(bars, ind, i, c),
      evalTrendPullback(bars, ind, i, c, mtfDir || 0),
      evalBreakoutRetest(bars, ind, i, c)
    ];
    var out = [];
    for (var k = 0; k < list.length; k++) {
      if (!list[k]) continue;
      var meta = SETUP_META[k];
      list[k].name = meta.name;
      list[k].kind = meta.kind;
      list[k].kindCls = meta.kindCls;
      list[k].mech = list[k].dir === "LONG" ? meta.mechLong : meta.mechShort;
      list[k].t = bars[i].t;
      out.push(list[k]);
    }
    return out;
  }

  // ------------------------------------------------------------------ Trade Resolution & Historical Backtester
  function resolveTradeOnBars(bars, idx, dir, entry, stop, target, maxHold, feeBps) {
    var risk = Math.abs(entry - stop);
    if (!(risk > 0)) return null;
    var feeCost = entry * (feeBps / 10000); // round-trip fee + slippage
    var feeR = feeCost / risk;
    var end = Math.min(bars.length - 1, idx + maxHold);
    for (var j = idx + 1; j <= end; j++) {
      var b = bars[j];
      var hitStop = dir === "LONG" ? (b.l <= stop) : (b.h >= stop);
      var hitTgt  = dir === "LONG" ? (b.h >= target) : (b.l <= target);
      // Conservative intrabar assumption: if both touched in same candle, count as STOP
      if (hitStop) return { win: false, r: -1 - feeR, exitIdx: j };
      if (hitTgt) {
        var rewardR = Math.abs(target - entry) / risk;
        return { win: true, r: rewardR - feeR, exitIdx: j };
      }
    }
    // Expired at end of hold window: mark-to-market net R
    var lastC = bars[end].c;
    var pnl = dir === "LONG" ? (lastC - entry) : (entry - lastC);
    var rNet = (pnl / risk) - feeR;
    return { win: rNet > 0, r: rNet, exitIdx: end, expired: true };
  }

  // Deterministic PRNG (Mulberry32) for reproducible control baseline
  function mulberry32(seed) {
    return function () {
      var t = seed += 0x6D2B79F5;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  async function runBacktest(sym, tf, days) {
    if (S.btRunning) return;
    S.btRunning = true;
    S.btProgress = 5;
    S.btStatus = "Binance Futures geçmiş mumları indiriliyor...";
    renderBody();

    try {
      var bars = await fetchHistoricalKlines(sym, tf, days, function (pct, msg) {
        S.btProgress = pct;
        S.btStatus = msg;
        updateBtProgressDom();
      });
      if (bars.length < 120) {
        S.btRunning = false;
        S.btStatus = "Yetersiz mum verisi (" + bars.length + " mum).";
        renderBody();
        return;
      }

      S.btProgress = 50;
      S.btStatus = "Göstergeler ve gerçek taker-delta hesaplanıyor (" + bars.length + " mum)...";
      updateBtProgressDom();
      await new Promise(function (r) { setTimeout(r, 0); });

      var ind = computeIndicators(bars);
      var statsMap = {};
      var cooldown = {};
      for (var m = 0; m < SETUP_META.length; m++) {
        var id = SETUP_META[m].id;
        statsMap[id] = { id: id, name: SETUP_META[m].name, kind: SETUP_META[m].kind, n: 0, wins: 0, rSum: 0, longN: 0, riskRatioSum: 0, rrSum: 0 };
        cooldown[id] = -1;
      }

      var maxIdx = bars.length - Math.max(5, Math.min(cfg.maxHoldBars, 20));
      for (var i = 60; i < maxIdx; i++) {
        if (i % 350 === 0) {
          S.btProgress = 50 + Math.round(((i - 60) / Math.max(1, maxIdx - 60)) * 38);
          S.btStatus = "Kurulumlar taranıyor (" + i + " / " + maxIdx + ")...";
          updateBtProgressDom();
          await new Promise(function (r) { setTimeout(r, 0); });
        }
        var evs = evaluateAllAt(bars, ind, i, cfg, 0, null);
        for (var e = 0; e < evs.length; e++) {
          var ev = evs[e];
          if (!ev.triggered) continue;
          if (i <= cooldown[ev.id]) continue; // prevent overlapping identical triggers
          var res = resolveTradeOnBars(bars, i, ev.dir, ev.entry, ev.stop, ev.target, cfg.maxHoldBars, cfg.feeBps);
          if (!res) continue;
          cooldown[ev.id] = Math.min(res.exitIdx, i + 4);
          var st = statsMap[ev.id];
          st.n++;
          if (res.win) st.wins++;
          st.rSum += res.r;
          if (ev.dir === "LONG") st.longN++;
          st.riskRatioSum += Math.abs(ev.entry - ev.stop) / Math.max(1e-8, ind.atr[i]);
          st.rrSum += ev.rr;
        }
      }

      // Control baseline per setup (400 deterministic random entries with matching direction mix & ATR stop/target geometry)
      S.btProgress = 90;
      S.btStatus = "Kontrol tabanı (rastgele giriş) hesaplanıyor...";
      updateBtProgressDom();
      await new Promise(function (r) { setTimeout(r, 0); });

      var rng = mulberry32(20261231);
      var rows = [];
      for (var m2 = 0; m2 < SETUP_META.length; m2++) {
        var st2 = statsMap[SETUP_META[m2].id];
        var ctrlN = 400, ctrlWins = 0, ctrlRSum = 0;
        var longProb = st2.n > 0 ? (st2.longN / st2.n) : 0.5;
        var avgRiskAtr = st2.n > 0 ? (st2.riskRatioSum / st2.n) : 1.0;
        var avgRr = st2.n > 0 ? (st2.rrSum / st2.n) : cfg.rrTarget;
        for (var cIdx = 0; cIdx < ctrlN; cIdx++) {
          var ri = 60 + Math.floor(rng() * Math.max(1, maxIdx - 61));
          var rDir = rng() < longProb ? "LONG" : "SHORT";
          var rEntry = bars[ri].c;
          var rRisk = Math.max(1e-8, ind.atr[ri] * avgRiskAtr);
          var rStop = rDir === "LONG" ? rEntry - rRisk : rEntry + rRisk;
          var rTgt  = rDir === "LONG" ? rEntry + rRisk * avgRr : rEntry - rRisk * avgRr;
          var rRes = resolveTradeOnBars(bars, ri, rDir, rEntry, rStop, rTgt, cfg.maxHoldBars, cfg.feeBps);
          if (rRes) {
            if (rRes.win) ctrlWins++;
            ctrlRSum += rRes.r;
          }
        }
        var hr = st2.n > 0 ? st2.wins / st2.n : 0;
        var ctrlHr = ctrlWins / ctrlN;
        var avgR = st2.n > 0 ? st2.rSum / st2.n : 0;
        var ctrlAvgR = ctrlRSum / ctrlN;
        var zp = twoPropZ(st2.wins, st2.n, ctrlWins, ctrlN);
        rows.push({
          id: st2.id,
          name: st2.name,
          kind: st2.kind,
          n: st2.n,
          wins: st2.wins,
          hitRate: hr,
          controlRate: ctrlHr,
          controlN: ctrlN,
          edge: hr - ctrlHr,
          avgR: avgR,
          controlAvgR: ctrlAvgR,
          z: zp.z,
          p: zp.p
        });
      }

      var result = {
        symbol: sym,
        tf: tf,
        days: days,
        barsCount: bars.length,
        feeBps: cfg.feeBps,
        rrTarget: cfg.rrTarget,
        computedAt: Date.now(),
        rows: rows
      };
      S.btResult = result;
      btCache[btKey(sym, tf, days)] = result;
      saveJson(BT_LS, btCache);
      S.btProgress = 100;
      S.btStatus = "Tamamlandı · " + bars.length + " mum · " + fmtTimeTR(result.computedAt);
    } catch (err) {
      S.btStatus = "Geçmiş testi hatası: " + (err && err.message ? err.message : String(err));
    }
    S.btRunning = false;
    renderBody();
  }

  function getBtRow(setupId) {
    if (!S.btResult || !S.btResult.rows) return null;
    for (var i = 0; i < S.btResult.rows.length; i++) {
      if (S.btResult.rows[i].id === setupId) return S.btResult.rows[i];
    }
    return null;
  }

  // ------------------------------------------------------------------ Forward Paper Journal
  function logForwardTriggers(sym, tf, closedBar, setups, strixCtx) {
    var changed = false;
    for (var i = 0; i < setups.length; i++) {
      var st = setups[i];
      if (!st.triggered) continue;
      var key = [sym, tf, st.id, closedBar.t].join("|");
      var exists = fwdLog.some(function (x) { return x.key === key; });
      if (exists) continue;
      fwdLog.unshift({
        key: key,
        symbol: sym,
        tf: tf,
        setupId: st.id,
        name: st.name,
        kind: st.kind,
        dir: st.dir,
        t: closedBar.t,
        loggedAt: Date.now(),
        entry: st.entry,
        stop: st.stop,
        target: st.target,
        rr: st.rr,
        summary: st.triggerSummary,
        mech: st.mech,
        obNote: (strixCtx && (strixCtx.obBidWall || strixCtx.obAskWall)) ? "OB duvar mevcut" : "",
        status: "OPEN", // OPEN | WIN | LOSS | EXP
        rNet: null,
        resolvedAt: null
      });
      changed = true;
    }
    if (fwdLog.length > 300) fwdLog = fwdLog.slice(0, 300);
    if (changed) saveJson(FWD_LS, fwdLog);
  }

  function resolveForwardLog(sym, bars) {
    if (!bars || !bars.length) return;
    var changed = false;
    var feeFrac = cfg.feeBps / 10000;
    for (var i = 0; i < fwdLog.length; i++) {
      var rec = fwdLog[i];
      if (rec.status !== "OPEN" || rec.symbol !== sym) continue;
      var risk = Math.abs(rec.entry - rec.stop);
      if (!(risk > 0)) continue;
      var feeR = (rec.entry * feeFrac) / risk;
      var barsAfter = 0;
      for (var j = 0; j < bars.length; j++) {
        var b = bars[j];
        if (b.t <= rec.t) continue;
        barsAfter++;
        var hitStop = rec.dir === "LONG" ? (b.l <= rec.stop) : (b.h >= rec.stop);
        var hitTgt  = rec.dir === "LONG" ? (b.h >= rec.target) : (b.l <= rec.target);
        if (hitStop) {
          rec.status = "LOSS";
          rec.rNet = -1 - feeR;
          rec.resolvedAt = Date.now();
          changed = true;
          break;
        }
        if (hitTgt) {
          rec.status = "WIN";
          rec.rNet = (Math.abs(rec.target - rec.entry) / risk) - feeR;
          rec.resolvedAt = Date.now();
          changed = true;
          break;
        }
        if (barsAfter >= cfg.maxHoldBars) {
          var pnl = rec.dir === "LONG" ? (b.c - rec.entry) : (rec.entry - b.c);
          rec.status = "EXP";
          rec.rNet = (pnl / risk) - feeR;
          rec.resolvedAt = Date.now();
          changed = true;
          break;
        }
      }
    }
    if (changed) saveJson(FWD_LS, fwdLog);
  }

  function computeForwardStats() {
    var closed = fwdLog.filter(function (x) { return x.status !== "OPEN" && isFinite(x.rNet); });
    var n = closed.length;
    if (!n) return { n: 0, hitRate: 0, controlRate: NaN, avgR: 0, z: 0 };
    var wins = closed.filter(function (x) { return x.status === "WIN" || (x.status === "EXP" && x.rNet > 0); }).length;
    var rSum = closed.reduce(function (a, x) { return a + x.rNet; }, 0);
    return { n: n, wins: wins, hitRate: wins / n, controlRate: NaN, avgR: rSum / n, z: 0 };
  }

  // ------------------------------------------------------------------ Alerts (Audio + Browser Notification)
  function playChime() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ctx = new AC();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(990, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.3);
    } catch (e) {}
  }

  function maybeAlert(sym, setups) {
    if (!cfg.alertSound && !cfg.alertBrowser) return;
    for (var i = 0; i < setups.length; i++) {
      var st = setups[i];
      var hit = st.triggered || (st.met >= cfg.alertMinCond);
      if (!hit) continue;
      var k = [sym, cfg.tf, st.id, st.t, st.triggered ? "T" : "M"].join("|");
      if (S.alertedKeys[k]) continue;
      S.alertedKeys[k] = true;
      if (cfg.alertSound) playChime();
      if (cfg.alertBrowser && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          new Notification("Grok Nihai · " + sym + " (" + cfg.tf + ")", {
            body: (st.triggered ? "TETİKLENDİ: " : "YAKLAŞIYOR: ") + st.name + " · " + st.dir + " (" + st.met + "/" + st.total + " koşul · kâğıt üzerinde)"
          });
        } catch (e) {}
      }
    }
  }

  // ------------------------------------------------------------------ Live Refresh
  async function refreshLive() {
    if (S.loadingLive) return;
    S.loadingLive = true;
    S.symbol = getSymbol();
    S.liveErr = "";

    // Load cached backtest for current symbol/tf if available
    var cached = btCache[btKey(S.symbol, cfg.tf, cfg.btDays)];
    S.btResult = cached || null;
    renderHeader();

    try {
      var res = await Promise.all([
        fetchKlinesPage(S.symbol, cfg.tf, 180),
        fetchKlinesPage(S.symbol, getHtf(cfg.tf), 80),
        fetchDerivatives(S.symbol)
      ]);
      var bars = parseKlines(res[0]);
      var htfBars = parseKlines(res[1]);
      S.deriv = res[2];
      if (bars.length < 60) {
        S.liveErr = "Yeterli canlı mum verisi alınamadı (" + S.symbol + ").";
      } else {
        S.bars = bars;
        S.htfBars = htfBars;
        S.ind = computeIndicators(bars);
        var strixCtx = readLiveStrixContext();
        S.regime = computeRegime(bars, S.ind, htfBars, S.deriv, strixCtx);

        // Evaluate last closed bar (length - 2) for forward logging, and live/latest bar (length - 1) for display
        var closedIdx = bars.length - 2;
        var liveIdx = bars.length - 1;
        var mtfDir = S.regime ? S.regime.mtfDir : 0;

        var closedSetups = evaluateAllAt(bars, S.ind, closedIdx, cfg, mtfDir, strixCtx);
        logForwardTriggers(S.symbol, cfg.tf, bars[closedIdx], closedSetups, strixCtx);
        resolveForwardLog(S.symbol, bars);

        S.setups = evaluateAllAt(bars, S.ind, liveIdx, cfg, mtfDir, strixCtx);
        // Sort: triggered first, then highest conditions met
        S.setups.sort(function (a, b) {
          if (a.triggered !== b.triggered) return a.triggered ? -1 : 1;
          return b.met - a.met;
        });

        // Collect recent triggered markers on last 90 bars for chart overlay
        var trigs = [];
        for (var j = Math.max(60, bars.length - 90); j < bars.length; j++) {
          var evs = evaluateAllAt(bars, S.ind, j, cfg, mtfDir, null);
          for (var e = 0; e < evs.length; e++) {
            if (evs[e].triggered) {
              trigs.push({
                t: Math.floor(bars[j].t / 1000),
                price: evs[e].dir === "LONG" ? bars[j].l : bars[j].h,
                ev: evs[e]
              });
            }
          }
        }
        S.recentTriggers = trigs;
        S.lastLiveTs = Date.now();
        maybeAlert(S.symbol, S.setups);
      }
    } catch (err) {
      S.liveErr = "Canlı veri alınamadı: " + (err && err.message ? err.message : String(err));
    }
    S.loadingLive = false;
    updateToolbarBadge();
    renderAll();
    syncChartLines();
    scheduleOverlayDraw();
  }

  // ------------------------------------------------------------------ Chart Price Lines & Marker Overlay
  function clearChartLines() {
    var o = window.orderflow;
    if (o && o.candleSeries && S.priceLines.length) {
      S.priceLines.forEach(function (pl) { try { o.candleSeries.removePriceLine(pl); } catch (e) {} });
    }
    S.priceLines = [];
  }

  function syncChartLines() {
    clearChartLines();
    if (!S.open || !cfg.showLines || !S.selectedSetupId) return;
    var o = window.orderflow;
    if (!o || !o.candleSeries || !o.candleSeries.createPriceLine) return;
    var st = S.setups.find(function (x) { return x.id === S.selectedSetupId; });
    if (!st) return;

    function add(p, title, color, style) {
      if (!isFinite(p) || !(p > 0)) return;
      try {
        var pl = o.candleSeries.createPriceLine({ price: p, color: color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title: title });
        S.priceLines.push(pl);
      } catch (e) {}
    }
    add(st.entry,  "GN Giriş · " + st.dir + " (kâğıt)", "#38bdf8", 0);
    add(st.stop,   "GN Stop · İptal", "#f87171", 2);
    add(st.target, "GN Hedef (" + st.rr.toFixed(1) + "R)", "#4ade80", 2);
  }

  var overlayCanvas = null, tipEl = null, drawnMarkers = [];
  function ensureOverlay() {
    var chartEl = document.getElementById("chart");
    if (!chartEl) return false;
    if (!overlayCanvas) {
      overlayCanvas = document.createElement("canvas");
      overlayCanvas.className = "stx-gn-overlay hidden";
      chartEl.appendChild(overlayCanvas);
    }
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "stx-gn-tip hidden";
      document.body.appendChild(tipEl);
      chartEl.addEventListener("mousemove", function (ev) {
        if (!S.open || !cfg.showMarkers || !drawnMarkers.length) { tipEl.classList.add("hidden"); return; }
        var rect = chartEl.getBoundingClientRect();
        var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
        var hit = null;
        for (var i = 0; i < drawnMarkers.length; i++) {
          var m = drawnMarkers[i];
          var d = Math.hypot(mx - m.x, my - m.y);
          if (d <= 12) { hit = m; break; }
        }
        if (!hit) { tipEl.classList.add("hidden"); return; }
        var e = hit.ev;
        tipEl.innerHTML =
          "<div style='font-weight:800;color:#f8fafc'>" + esc(e.name) + " · <span style='color:" + (e.dir === "LONG" ? "#4ade80" : "#f87171") + "'>" + e.dir + "</span> <small style='color:#93c5fd'>(kâğıt)</small></div>" +
          "<div style='color:#93c5fd;margin-top:2px'>" + esc(e.triggerSummary) + "</div>" +
          "<div style='color:#cbd5e1;font-style:italic;margin-top:2px'>" + esc(e.mech) + "</div>" +
          "<div style='color:#fde68a;margin-top:3px'>Giriş " + fmtP(e.entry) + " · Stop " + fmtP(e.stop) + " · Hedef " + fmtP(e.target) + "</div>";
        tipEl.style.left = Math.min(window.innerWidth - 320, ev.clientX + 14) + "px";
        tipEl.style.top  = Math.min(window.innerHeight - 130, ev.clientY + 14) + "px";
        tipEl.classList.remove("hidden");
      });
      chartEl.addEventListener("mouseleave", function () { if (tipEl) tipEl.classList.add("hidden"); });
    }
    return true;
  }

  function drawOverlay() {
    if (!ensureOverlay()) return;
    if (!S.open || !cfg.showMarkers || !S.recentTriggers.length) {
      overlayCanvas.classList.add("hidden");
      drawnMarkers = [];
      return;
    }
    var o = window.orderflow;
    var chartEl = document.getElementById("chart");
    if (!o || !o.chart || !o.candleSeries || !chartEl) {
      overlayCanvas.classList.add("hidden");
      return;
    }
    overlayCanvas.classList.remove("hidden");
    var dpr = window.devicePixelRatio || 1;
    var w = chartEl.clientWidth, h = chartEl.clientHeight;
    if (overlayCanvas.width !== Math.round(w * dpr) || overlayCanvas.height !== Math.round(h * dpr)) {
      overlayCanvas.width = Math.round(w * dpr);
      overlayCanvas.height = Math.round(h * dpr);
    }
    var ctx = overlayCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var ts = o.chart.timeScale();
    drawnMarkers = [];
    for (var i = 0; i < S.recentTriggers.length; i++) {
      var m = S.recentTriggers[i];
      var x = ts.timeToCoordinate(m.t);
      var y = o.candleSeries.priceToCoordinate(m.price);
      if (x == null || y == null || !isFinite(x) || !isFinite(y)) continue;
      if (x < 0 || x > w || y < 0 || y > h) continue;
      var isLong = m.ev.dir === "LONG";
      var py = isLong ? y + 14 : y - 14;
      ctx.save();
      ctx.fillStyle = isLong ? "rgba(34, 197, 94, 0.92)" : "rgba(239, 68, 68, 0.92)";
      ctx.strokeStyle = "#0b101b";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (isLong) {
        ctx.moveTo(x, py - 7); ctx.lineTo(x - 6, py + 5); ctx.lineTo(x + 6, py + 5);
      } else {
        ctx.moveTo(x, py + 7); ctx.lineTo(x - 6, py - 5); ctx.lineTo(x + 6, py - 5);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      drawnMarkers.push({ x: x, y: py, ev: m.ev });
    }
  }

  function scheduleOverlayDraw() {
    if (S.rafId) return;
    S.rafId = requestAnimationFrame(function () {
      S.rafId = 0;
      drawOverlay();
    });
  }

  // ------------------------------------------------------------------ UI Construction & Rendering
  var btn = null, panel = null;

  function updateToolbarBadge() {
    if (!btn) return;
    var trigCount = S.setups.filter(function (x) { return x.triggered; }).length;
    btn.classList.toggle("active", S.open);
    btn.classList.toggle("gn-hot", trigCount > 0);
    btn.textContent = trigCount > 0 ? ("Grok Nihai (" + trigCount + ") ▾") : "Grok Nihai ▾";
  }

  function renderHeader() {
    if (!panel) return;
    var symEl = panel.querySelector("[data-gn-sym]");
    if (symEl) symEl.textContent = S.symbol + " · " + cfg.tf;

    var ctxEl = panel.querySelector("[data-gn-ctx]");
    if (!ctxEl) return;
    if (!S.regime) {
      ctxEl.innerHTML = "<span class='stx-gn-pill neu'>" + (S.loadingLive ? "Piyasa rejimi ve gerçek taker-delta yükleniyor..." : (S.liveErr ? esc(S.liveErr) : "Veri bekleniyor")) + "</span>";
      return;
    }
    var r = S.regime;
    var pills = [];
    pills.push("<span class='stx-gn-pill " + r.regCls + "'>Rejim: <b>" + esc(r.regLabel) + "</b> (ADX " + r.adx.toFixed(0) + ")</span>");
    pills.push("<span class='stx-gn-pill " + r.mtfCls + "'>MTF: <b>" + esc(r.mtfLabel) + "</b></span>");
    var vwCls = Math.abs(r.vwapZ) >= 1.8 ? "sqz" : "neu";
    pills.push("<span class='stx-gn-pill " + vwCls + "'>VWAP: <b>" + fmtSigned(r.vwapZ, 2) + "σ</b> (" + fmtP(r.vwap) + ")</span>");
    var derivTxt = r.sqzFuel;
    if (r.funding != null) derivTxt += " · F:" + (r.funding * 100).toFixed(3) + "%";
    if (r.oiChgPct != null) derivTxt += " · OI:" + fmtSigned(r.oiChgPct * 100, 2) + "%";
    pills.push("<span class='stx-gn-pill " + r.sqzCls + "'>Türev: <b>" + esc(derivTxt) + "</b></span>");
    pills.push("<span class='stx-gn-pill " + r.kz.cls + "'>Seans: <b>" + esc(r.kz.name) + "</b></span>");
    if (r.strixCtx && (r.strixCtx.obBidWall || r.strixCtx.obAskWall)) {
      var wInfo = r.strixCtx.obBidWall ? ("Bid " + (r.strixCtx.obBidWall.medMult || 0).toFixed(0) + "×") : ("Ask " + (r.strixCtx.obAskWall.medMult || 0).toFixed(0) + "×");
      pills.push("<span class='stx-gn-pill sqz'>OB Duvar: <b>" + esc(wInfo) + "</b></span>");
    }
    ctxEl.innerHTML = pills.join("");
  }

  function renderTabs() {
    if (!panel) return;
    var trigCnt = S.setups.filter(function (x) { return x.triggered; }).length;
    var fwdCnt = fwdLog.length;
    panel.querySelectorAll("[data-gn-tab]").forEach(function (el) {
      var t = el.getAttribute("data-gn-tab");
      el.classList.toggle("active", t === S.tab);
      if (t === "live") el.innerHTML = "Canlı Kurulumlar" + (trigCnt ? "<span class='stx-gn-tab-cnt'>" + trigCnt + "</span>" : "");
      if (t === "forward") el.innerHTML = "İleri Günlük" + (fwdCnt ? "<span class='stx-gn-tab-cnt'>" + fwdCnt + "</span>" : "");
    });
  }

  function updateBtProgressDom() {
    if (!panel) return;
    var fill = panel.querySelector("[data-gn-prog]");
    var st = panel.querySelector("[data-gn-bt-status]");
    if (fill) fill.style.width = S.btProgress + "%";
    if (st) st.textContent = S.btStatus;
  }

  function renderLiveTab() {
    var html = [];
    html.push(
      "<div class='stx-gn-bar'>" +
      "<span>Kurulum skoru sağlanan koşul sayısıdır; tahmini % kullanılmaz.</span>" +
      "<div style='display:flex;gap:5px;align-items:center'>" +
      "<button type='button' class='stx-gn-btn primary sm' data-gn-quick-bt>⚡ Geçmiş Testini Çalıştır</button>" +
      "</div></div>"
    );

    if (S.liveErr) {
      html.push("<div class='stx-gn-note' style='color:#fca5a5'>" + esc(S.liveErr) + "</div>");
    }
    if (!S.setups.length) {
      html.push("<div class='stx-gn-note'>Canlı mumlar analiz ediliyor...</div>");
      return html.join("");
    }

    for (var i = 0; i < S.setups.length; i++) {
      var st = S.setups[i];
      var btRow = getBtRow(st.id);
      var cardCls = "stx-gn-card" + (st.triggered ? (st.dir === "LONG" ? " trig-long" : " trig-short") : (st.met >= 3 ? " near" : ""));
      var dirTag = st.triggered
        ? ("<span class='stx-gn-tag " + (st.dir === "LONG" ? "long" : "short") + "'>" + st.dir + " SİNYALİ</span><span class='stx-gn-tag paper'>kâğıt üzerinde</span>")
        : ("<span class='stx-gn-tag watch'>İZLEMEDE · " + st.dir + "</span>");

      var checksHtml = st.checks.map(function (ch) {
        return "<div class='stx-gn-chk-row " + (ch.ok ? "ok" : "no") + "'>" +
          "<span class='stx-gn-chk-l'><span class='stx-gn-chk-ic'>" + (ch.ok ? "✓" : "·") + "</span>" + esc(ch.label) + "</span>" +
          "<span class='stx-gn-chk-val'>" + esc(ch.val) + "</span>" +
          "</div>";
      }).join("");

      var isCharted = S.selectedSetupId === st.id;
      html.push(
        "<div class='" + cardCls + "'>" +
          "<div class='stx-gn-c-top'>" +
            "<div class='stx-gn-c-left'>" +
              "<span class='stx-gn-tag " + st.kindCls + "'>" + esc(st.kind) + "</span>" +
              "<span class='stx-gn-c-name'>" + esc(st.name) + "</span>" +
              dirTag +
            "</div>" +
            "<span class='stx-gn-score " + (st.triggered ? "hot" : "") + "'>" + st.met + " / " + st.total + " koşul</span>" +
          "</div>" +
          "<div class='stx-gn-chk'>" + checksHtml + "</div>" +
          "<div class='stx-gn-mech'><b>Sebep-Sonuç:</b> " + esc(st.mech) + "</div>" +
          "<div class='stx-gn-plan'>" +
            "<span class='p-en'>Giriş <b>" + fmtP(st.entry) + "</b></span>" +
            "<span class='p-st'>Stop <b>" + fmtP(st.stop) + "</b></span>" +
            "<span class='p-tg'>Hedef <b>" + fmtP(st.target) + "</b></span>" +
            "<span class='p-rr'>R:R <b>1:" + st.rr.toFixed(1) + "</b></span>" +
            "<span>Tetik: " + esc(st.triggerSummary) + "</span>" +
          "</div>" +
          "<div class='stx-gn-inv'><b>Bunu ne iptal eder?</b> " + esc(st.invalidation) + "</div>" +
          "<div class='stx-gn-c-foot'>" +
            renderEvidenceBadge(btRow) +
            "<button type='button' class='stx-gn-btn sm " + (isCharted ? "primary" : "") + "' data-gn-chart-setup='" + esc(st.id) + "'>" + (isCharted ? "✓ Grafikte" : "Grafikte Göster") + "</button>" +
          "</div>" +
        "</div>"
      );
    }
    return html.join("");
  }

  function renderBacktestTab() {
    var html = [];
    html.push(
      "<div class='stx-gn-bt-ctrl'>" +
        "<label>Süre <select data-gn-bt-days>" +
          [15, 30, 60, 90].map(function (d) { return "<option value='" + d + "'" + (cfg.btDays === d ? " selected" : "") + ">" + d + " gün</option>"; }).join("") +
        "</select></label>" +
        "<label>R:R <select data-gn-bt-rr>" +
          [1.5, 2.0, 2.5].map(function (r) { return "<option value='" + r + "'" + (cfg.rrTarget === r ? " selected" : "") + ">1:" + r.toFixed(1) + "</option>"; }).join("") +
        "</select></label>" +
        "<label>Komisyon+Kayma (bps) <input type='number' min='0' max='50' step='1' style='width:52px' data-gn-bt-fee value='" + cfg.feeBps + "' /></label>" +
        "<button type='button' class='stx-gn-btn primary' data-gn-run-bt" + (S.btRunning ? " disabled" : "") + ">" + (S.btRunning ? "Test Çalışıyor..." : "Geçmiş Testini Başlat") + "</button>" +
      "</div>"
    );

    if (S.btRunning || S.btStatus) {
      html.push(
        "<div class='stx-gn-prog'><div class='stx-gn-prog-fill' data-gn-prog style='width:" + S.btProgress + "%'></div></div>" +
        "<div style='font-size:10px;color:#93c5fd' data-gn-bt-status>" + esc(S.btStatus) + "</div>"
      );
    }

    if (S.btResult && S.btResult.rows) {
      var r = S.btResult;
      html.push(
        "<div style='font-size:10.5px;color:#cbd5e1'>Ölçüm: <b>" + esc(r.symbol) + " · " + esc(r.tf) + " · son " + r.days + " gün</b> (" + r.barsCount + " mum · " + r.feeBps + " bps gidiş-dönüş maliyet)</div>"
      );
      var rowsHtml = r.rows.map(function (row) {
        var ev = classifyEvidence(row);
        var edgeCls = row.edge > 0 ? "stx-gn-pos" : (row.edge < 0 ? "stx-gn-neg" : "");
        var rCls = row.avgR > 0 ? "stx-gn-pos" : (row.avgR < 0 ? "stx-gn-neg" : "");
        return "<tr>" +
          "<td><b>" + esc(row.name) + "</b><br/><small style='color:#94a3b8'>" + esc(row.kind) + "</small></td>" +
          "<td class='num'>" + row.n + "</td>" +
          "<td class='num'>" + (row.n > 0 ? fmtPct(row.hitRate, 1) : "—") + "</td>" +
          "<td class='num'>" + fmtPct(row.controlRate, 1) + "</td>" +
          "<td class='num " + edgeCls + "'>" + (row.n > 0 ? fmtSigned(row.edge * 100, 1) + "p" : "—") + "</td>" +
          "<td class='num " + rCls + "'>" + (row.n > 0 ? fmtSigned(row.avgR, 2) + "R" : "—") + "</td>" +
          "<td class='num'>" + (row.n > 0 ? row.p.toFixed(3) : "—") + "</td>" +
          "<td><span class='stx-gn-ev-lvl " + ev.cls + "'>" + esc(ev.label) + "</span></td>" +
        "</tr>";
      }).join("");
      html.push(
        "<div class='stx-gn-tbl-wrap'><table class='stx-gn-tbl'>" +
          "<thead><tr><th>Kurulum</th><th class='num'>n</th><th class='num'>Ölçülen</th><th class='num'>Kontrol</th><th class='num'>Fark</th><th class='num'>Ort. R</th><th class='num'>p</th><th>Kanıt</th></tr></thead>" +
          "<tbody>" + rowsHtml + "</tbody>" +
        "</table></div>"
      );
    } else if (!S.btRunning) {
      html.push("<div class='stx-gn-note'>Bu sembol ve zaman dilimi için henüz geçmiş testi çalıştırılmadı. <b>Geçmiş Testini Başlat</b> düğmesine basarak gerçek Binance Futures mumları ve gerçek taker-buy deltası üzerinde her kurulumun ölçülen başarısını hesaplayabilirsin.</div>");
    }

    html.push(
      "<div class='stx-gn-note'>" +
        "<b>Varsayımlar &amp; Sınırlamalar (Şeffaflık):</b> " +
        "(1) Giriş, sinyal mumunun kapanış fiyatından yapılır; ileriye bakma (lookahead) yoktur. " +
        "(2) Aynı gelecek mumda hem stop hem hedef değerse muhafazakâr olarak <b>STOP</b> sayılır. " +
        "(3) Her işlemde gidiş-dönüş <b>" + cfg.feeBps + " bps</b> komisyon + kayma düşülür. " +
        "(4) Kontrol tabanı, aynı mum verisinde aynı yön dağılımı ve stop/hedef geometrisiyle 400 rastgele giriştir. " +
        "(5) <b>kanıtlı</b> etiketi yalnızca <code>n ≥ 100</code>, kontrolden yüksek isabet, <code>p &lt; 0.05</code> ve net <code>Ort. R &gt; 0</code> şartlarının tümü sağlanırsa verilir. " +
        "(6) Geçmiş mumlarda canlı emir defteri (DOM) duvarı ve tarihsel OI olmadığından, geçmiş testi yalnızca mum + gerçek taker-buy delta + VWAP kurallarını ölçer; canlı duvar onayı İleri Günlükte ayrı takip edilir." +
      "</div>"
    );
    return html.join("");
  }

  function renderForwardTab() {
    var fStats = computeForwardStats();
    var html = [];
    html.push(
      "<div class='stx-gn-bar'>" +
        "<div><b>İleri Günlük (Kâğıt Üzerinde)</b> — Geçmiş testinden tamamen ayrı tutulur.<br/>" + renderEvidenceBadge(fStats) + "</div>" +
        "<div style='display:flex;gap:5px'>" +
          "<button type='button' class='stx-gn-btn sm' data-gn-fwd-csv>CSV İndir</button>" +
          "<button type='button' class='stx-gn-btn sm danger' data-gn-fwd-clear>Temizle</button>" +
        "</div>" +
      "</div>"
    );

    if (!fwdLog.length) {
      html.push("<div class='stx-gn-note'>Henüz canlı kapanmış mumda tetiklenen kâğıt kaydı yok. Pencere açıkken yeni kapanan mumlarda kurulum tetiklendikçe buraya otomatik işlenir ve hedef/stop sonucuna göre kapanır.</div>");
      return html.join("");
    }

    var rows = fwdLog.slice(0, 60).map(function (r) {
      var cls = r.status === "WIN" ? "win" : (r.status === "LOSS" ? "loss" : (r.status === "EXP" ? "exp" : ""));
      var stLbl = r.status === "OPEN" ? "AÇIK (kâğıt)" : (r.status + " · " + fmtSigned(r.rNet, 2) + "R");
      return "<div class='stx-gn-fwd-row " + cls + "'>" +
        "<div style='display:flex;justify-content:space-between;gap:6px'>" +
          "<span><b>" + esc(r.name) + "</b> · " + esc(r.symbol) + " " + esc(r.tf) + " · <b style='color:" + (r.dir === "LONG" ? "#4ade80" : "#f87171") + "'>" + r.dir + "</b> <span class='stx-gn-tag paper'>kâğıt üzerinde</span></span>" +
          "<span style='font-weight:800'>" + esc(stLbl) + "</span>" +
        "</div>" +
        "<div style='color:#94a3b8;font-size:10px;margin-top:2px'>" + fmtTimeTR(r.t) + " · Giriş " + fmtP(r.entry) + " · Stop " + fmtP(r.stop) + " · Hedef " + fmtP(r.target) + (r.obNote ? " · " + esc(r.obNote) : "") + "</div>" +
        "<div style='color:#cbd5e1;font-size:10px;margin-top:1px'>" + esc(r.summary) + "</div>" +
      "</div>";
    }).join("");
    html.push("<div class='stx-gn-fwd-list'>" + rows + "</div>");
    return html.join("");
  }

  function renderSettingsTab() {
    return (
      "<div class='stx-gn-cfg-grid'>" +
        "<div class='stx-gn-cfg-item'><label>Swing Bakış (mum)</label><input type='number' min='3' max='15' data-gn-cfg='swingLb' value='" + cfg.swingLb + "' /><small>Likidite süpürme referans aralığı</small></div>" +
        "<div class='stx-gn-cfg-item'><label>Süpürme Fitil Eşiği (×ATR)</label><input type='number' min='0.1' max='1.5' step='0.05' data-gn-cfg='sweepAtr' value='" + cfg.sweepAtr + "' /><small>Minimum stop-avı fitil derinliği</small></div>" +
        "<div class='stx-gn-cfg-item'><label>VWAP Ekstrem Sapma (σ)</label><input type='number' min='1.2' max='3.5' step='0.1' data-gn-cfg='vwapSigma' value='" + cfg.vwapSigma + "' /><small>VWAP tükenme dönüş eşiği</small></div>" +
        "<div class='stx-gn-cfg-item'><label>Hacim Çarpanı (×20-ort)</label><input type='number' min='1.0' max='3.0' step='0.1' data-gn-cfg='volMult' value='" + cfg.volMult + "' /><small>Katılım onayı eşiği</small></div>" +
        "<div class='stx-gn-cfg-item'><label>Hedef R:R Oranı</label><input type='number' min='1.2' max='4.0' step='0.1' data-gn-cfg='rrTarget' value='" + cfg.rrTarget + "' /><small>Risk/Ödül hedef çarpanı</small></div>" +
        "<div class='stx-gn-cfg-item'><label>Komisyon + Kayma (bps)</label><input type='number' min='0' max='50' step='1' data-gn-cfg='feeBps' value='" + cfg.feeBps + "' /><small>Gidiş-dönüş maliyet (8 bps = %0.08)</small></div>" +
        "<div class='stx-gn-cfg-item'><label>Grafik Görselleştirme</label>" +
          "<label style='font-weight:500'><input type='checkbox' data-gn-chk='showLines'" + (cfg.showLines ? " checked" : "") + " /> Seçili kurulum çizgileri (Giriş/Stop/Hedef)</label>" +
          "<label style='font-weight:500'><input type='checkbox' data-gn-chk='showMarkers'" + (cfg.showMarkers ? " checked" : "") + " /> Grafikte tetik işaretleri (marker)</label>" +
        "</div>" +
        "<div class='stx-gn-cfg-item'><label>Uyarılar</label>" +
          "<label style='font-weight:500'><input type='checkbox' data-gn-chk='alertSound'" + (cfg.alertSound ? " checked" : "") + " /> Sesli uyarı (Web Audio)</label>" +
          "<label style='font-weight:500'><input type='checkbox' data-gn-chk='alertBrowser'" + (cfg.alertBrowser ? " checked" : "") + " /> Tarayıcı bildirimi</label>" +
          "<div style='margin-top:3px'>Min. koşul: <select data-gn-cfg='alertMinCond'>" +
            [3, 4, 5].map(function (n) { return "<option value='" + n + "'" + (cfg.alertMinCond === n ? " selected" : "") + ">" + n + "/5 koşul</option>"; }).join("") +
          "</select></div>" +
        "</div>" +
      "</div>" +
      "<div style='display:flex;justify-content:flex-end;gap:6px;margin-top:6px'>" +
        "<button type='button' class='stx-gn-btn' data-gn-reset-cfg>Varsayılana Dön</button>" +
        "<button type='button' class='stx-gn-btn primary' data-gn-save-cfg>Kaydet &amp; Yeniden Hesapla</button>" +
      "</div>"
    );
  }

  function renderBody() {
    if (!panel) return;
    var body = panel.querySelector("[data-gn-body]");
    if (!body) return;
    if (S.tab === "live") body.innerHTML = renderLiveTab();
    else if (S.tab === "backtest") body.innerHTML = renderBacktestTab();
    else if (S.tab === "forward") body.innerHTML = renderForwardTab();
    else body.innerHTML = renderSettingsTab();

    var foot = panel.querySelector("[data-gn-foot]");
    if (foot) {
      foot.textContent = S.lastLiveTs ? ("Son güncelleme: " + fmtTimeTR(S.lastLiveTs) + " (UTC+3) · Tüm sinyaller kâğıt üzerindedir") : "Tüm sinyaller kâğıt üzerindedir";
    }
  }

  function renderAll() {
    renderHeader();
    renderTabs();
    renderBody();
  }

  function exportFwdCsv() {
    var hdr = "time,symbol,tf,setup,kind,dir,entry,stop,target,status,r_net,summary";
    var lines = fwdLog.map(function (r) {
      return [new Date(r.t).toISOString(), r.symbol, r.tf, '"' + (r.name || "").replace(/"/g, '""') + '"', r.kind, r.dir, r.entry, r.stop, r.target, r.status, r.rNet == null ? "" : r.rNet.toFixed(3), '"' + (r.summary || "").replace(/"/g, '""') + '"'].join(",");
    });
    var blob = new Blob([[hdr].concat(lines).join("\n")], { type: "text/csv;charset=utf-8;" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "grok-nihai-ileri-gunluk.csv";
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function makeDrag(el, handle) {
    handle.addEventListener("mousedown", function (e) {
      if (e.target.closest("button") || e.target.closest("select")) return;
      var r = el.getBoundingClientRect();
      var dx = e.clientX - r.left, dy = e.clientY - r.top;
      function mv(ev) {
        el.style.left = Math.max(0, Math.min(window.innerWidth - 80, ev.clientX - dx)) + "px";
        el.style.top  = Math.max(0, Math.min(window.innerHeight - 40, ev.clientY - dy)) + "px";
      }
      function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
      window.addEventListener("mousemove", mv);
      window.addEventListener("mouseup", up);
    });
  }

  function setOpen(v) {
    S.open = !!v;
    if (panel) panel.classList.toggle("hidden", !S.open);
    updateToolbarBadge();
    if (S.open) {
      refreshLive();
      if (!S.pollTimer) S.pollTimer = setInterval(function () { if (S.open) refreshLive(); }, 30000);
    } else {
      clearChartLines();
      if (overlayCanvas) overlayCanvas.classList.add("hidden");
      if (tipEl) tipEl.classList.add("hidden");
    }
  }

  function buildUi() {
    var tb = document.querySelector(".tb-features");
    if (!tb) return false;

    btn = document.createElement("button");
    btn.id = "gn-toggle";
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = "Grok Nihai ▾";
    btn.title = "Grok Nihai: Dönüş & Devam Kanıt Kartları, Gerçek Geçmiş Testi ve İleri Günlük (başlangıçta kapalı)";
    tb.appendChild(btn);

    panel = document.createElement("div");
    panel.id = "stx-gn-panel";
    panel.className = "stx-gn-panel hidden";
    panel.innerHTML =
      "<div class='stx-gn-head'>" +
        "<div class='stx-gn-title'>⚡ Grok Nihai <span class='stx-gn-badge-main'>Dönüş &amp; Devam</span> <span class='stx-gn-sym' data-gn-sym></span></div>" +
        "<div class='stx-gn-acts'>" +
          "<select data-gn-tf title='Analiz ve geçmiş testi zaman dilimi'>" +
            ["5m", "15m", "1h", "4h"].map(function (tf) { return "<option value='" + tf + "'" + (cfg.tf === tf ? " selected" : "") + ">" + tf + "</option>"; }).join("") +
          "</select>" +
          "<button type='button' data-gn-refresh title='Şimdi yenile'>↻</button>" +
          "<button type='button' data-gn-close title='Kapat'>✕</button>" +
        "</div>" +
      "</div>" +
      "<div class='stx-gn-ctx' data-gn-ctx></div>" +
      "<div class='stx-gn-tabs'>" +
        "<button type='button' class='stx-gn-tab active' data-gn-tab='live'>Canlı Kurulumlar</button>" +
        "<button type='button' class='stx-gn-tab' data-gn-tab='backtest'>Geçmiş Testi</button>" +
        "<button type='button' class='stx-gn-tab' data-gn-tab='forward'>İleri Günlük</button>" +
        "<button type='button' class='stx-gn-tab' data-gn-tab='settings'>Ayarlar</button>" +
      "</div>" +
      "<div class='stx-gn-body' data-gn-body></div>" +
      "<div class='stx-gn-foot'><span data-gn-foot>Tüm sinyaller kâğıt üzerindedir</span><span>Binance Futures taker-delta</span></div>";
    document.body.appendChild(panel);

    function place() {
      var top = 96;
      var hd = document.querySelector("header.toolbar");
      if (hd) top = Math.round(hd.getBoundingClientRect().bottom) + 10;
      panel.style.top = top + "px";
      panel.style.left = Math.max(8, Math.min(window.innerWidth - 556, Math.round((window.innerWidth - 540) * 0.5))) + "px";
    }
    place();
    window.addEventListener("resize", function () { if (S.open) scheduleOverlayDraw(); });
    makeDrag(panel, panel.querySelector(".stx-gn-head"));

    btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOpen(!S.open); });
    panel.querySelector("[data-gn-close]").addEventListener("click", function () { setOpen(false); });
    panel.querySelector("[data-gn-refresh]").addEventListener("click", function () { refreshLive(); });
    panel.querySelector("[data-gn-tf]").addEventListener("change", function (ev) {
      cfg.tf = ev.target.value;
      saveJson(CFG_LS, cfg);
      refreshLive();
    });

    panel.querySelector(".stx-gn-tabs").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-gn-tab]");
      if (!b) return;
      S.tab = b.getAttribute("data-gn-tab");
      renderTabs();
      renderBody();
    });

    panel.querySelector("[data-gn-body]").addEventListener("click", function (ev) {
      var t = ev.target;
      var chartBtn = t.closest("[data-gn-chart-setup]");
      if (chartBtn) {
        var id = chartBtn.getAttribute("data-gn-chart-setup");
        S.selectedSetupId = (S.selectedSetupId === id) ? null : id;
        syncChartLines();
        renderBody();
        return;
      }
      if (t.closest("[data-gn-quick-bt]")) {
        S.tab = "backtest";
        renderTabs();
        renderBody();
        runBacktest(S.symbol, cfg.tf, cfg.btDays);
        return;
      }
      if (t.closest("[data-gn-run-bt]")) {
        var dSel = panel.querySelector("[data-gn-bt-days]");
        var rSel = panel.querySelector("[data-gn-bt-rr]");
        var fInp = panel.querySelector("[data-gn-bt-fee]");
        if (dSel) cfg.btDays = +dSel.value || 30;
        if (rSel) cfg.rrTarget = +rSel.value || 2.0;
        if (fInp) cfg.feeBps = Math.max(0, Math.min(50, +fInp.value || 8));
        saveJson(CFG_LS, cfg);
        runBacktest(S.symbol, cfg.tf, cfg.btDays);
        return;
      }
      if (t.closest("[data-gn-fwd-csv]")) { exportFwdCsv(); return; }
      if (t.closest("[data-gn-fwd-clear]")) {
        fwdLog = [];
        saveJson(FWD_LS, fwdLog);
        renderTabs();
        renderBody();
        return;
      }
      if (t.closest("[data-gn-reset-cfg]")) {
        cfg = Object.assign({}, DEFAULT_CFG);
        saveJson(CFG_LS, cfg);
        refreshLive();
        return;
      }
      if (t.closest("[data-gn-save-cfg]")) {
        panel.querySelectorAll("[data-gn-cfg]").forEach(function (el) {
          var k = el.getAttribute("data-gn-cfg");
          var v = Number(el.value);
          if (isFinite(v)) cfg[k] = v;
        });
        panel.querySelectorAll("[data-gn-chk]").forEach(function (el) {
          cfg[el.getAttribute("data-gn-chk")] = !!el.checked;
        });
        if (cfg.alertBrowser && typeof Notification !== "undefined" && Notification.permission === "default") {
          try { Notification.requestPermission(); } catch (e) {}
        }
        saveJson(CFG_LS, cfg);
        refreshLive();
        return;
      }
    });

    // React to symbol change in main toolbar
    var symSel = document.getElementById("symbol");
    if (symSel) symSel.addEventListener("change", function () { if (S.open) refreshLive(); });

    // Hook chart pan/zoom redraw for markers
    setInterval(function () {
      if (S.open && cfg.showMarkers && S.recentTriggers.length) scheduleOverlayDraw();
    }, 1200);

    return true;
  }

  function boot() {
    if (!buildUi()) { setTimeout(boot, 700); return; }
    window.__strixGrokNihai = {
      state: function () { return S; },
      cfg: function () { return cfg; },
      setOpen: setOpen,
      setTab: function (t) { S.tab = t; renderTabs(); renderBody(); },
      refresh: refreshLive,
      runBacktest: function (days) { return runBacktest(getSymbol(), cfg.tf, days || cfg.btDays); },
      forwardLog: function () { return fwdLog; }
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
