/* StrixCharts — Nihat Taghizadeh & Ziya Baysal Yardımcı Araçları (v1)
 * Tüm araçlar varsayılan olarak KAPALI başlar; kapalıyken ağ isteği veya hesaplama yapılmaz.
 * Otomatik al-sat sinyali değil, grafiği okumaya yardımcı görsel araçlardır.
 */
(function () {
  "use strict";

  var B = window.__STRIX_NZ_BRIDGE__;
  if (!B) return;

  var NZ_LS = "strix_nz_tools_v1";
  var NZ_TOOLS = [
    // Öncelikli Fiyat Altı Paneller
    { id: "vpr",          sec: "panes",    label: "VPR — Hacim / Aralık",                col: "#22c55e", tag: "Yaklaşık", approx: true,  desc: "Hareketin hacmi / fiyat aralığı, 20 mum ortalamasına oranlanır (>1 kalın, <1 ince likidite)" },
    { id: "dkap",         sec: "panes",    label: "Katılım Döngüsü (DKAP)",              col: "#f97316", tag: "Yaklaşık", approx: true,  desc: "Mum hacmi vs son 30 seansın aynı saat dilimi ortalaması (boş kutu = ortalama)" },
    { id: "dvol",         sec: "panes",    label: "DVOL (Deribit) + VIX / VXN",          col: "#a855f7", tag: "BTC/ETH",  approx: false, desc: "Deribit DVOL (BTC/ETH) ile Cboe VIX ve VXN günlük kapanışları yan yana" },
    { id: "basis_oi",     sec: "panes",    label: "Basis, OI Geçmişi & CFTC COT",        col: "#38bdf8", tag: "Veri",     approx: false, desc: "Perp-Index basis, Binance OI geçmişi ve haftalık CME Bitcoin CFTC COT" },
    { id: "multi_ex",     sec: "panes",    label: "Çoklu Borsa Hacim & CVD",              col: "#f472b6", tag: "Yaklaşık", approx: true,  desc: "Binance, Bybit, OKX ve Coinbase saatlik hacmi (USD) ve Binance vadeli CVD; yalnızca açıkken yüklenir" },
    // Grafik Üstü İşaretler
    { id: "econ_cal",     sec: "overlays", label: "Ekonomik Takvim (CPI / PPI / Fed)",   col: "#ef4444", tag: "Resmi",    approx: false, desc: "Resmi BLS (CPI, PPI — 08:30 NY) ve Fed (FOMC — 14:00 NY) 2026–2027 tarihleri" },
    { id: "gm0930",       sec: "overlays", label: "09:30 NY Generative Model (BTC)",     col: "#facc15", tag: "Görsel",   approx: false, desc: "09:30 NY açılışı, Generate (G), Manipülasyon (M) ve 09:30–10:00 momentum penceresi" },
    { id: "sessions",     sec: "overlays", label: "Seans Profilleri (Asya/Lon/NY + IB)", col: "#60a5fa", tag: "DST",      approx: false, desc: "Yaz/kış saati uyumlu Asya, Londra, NY seans POC/VAH/VAL ve ilk 60 dk Initial Balance" },
    { id: "dev_profile",  sec: "overlays", label: "Gelişen POC/VA, Şekil & Tek Baskı",   col: "#14b8a6", tag: "AMT",      approx: false, desc: "Gelişen POC/VAH/VAL, profil şekli (D/P/b/Çift/Trend), Single Prints ve Unfinished Auction" },
    { id: "htf_vwap",     sec: "overlays", label: "Haftalık & Aylık VWAP",               col: "#e879f9", tag: "VWAP",     approx: false, desc: "Pazartesi 00:00 UTC haftalık ve ayın 1'i 00:00 UTC aylık VWAP çizgileri" },
    { id: "composite",    sec: "overlays", label: "Çok Günlü Kompozit Profil (5 gün)",   col: "#a3e635", tag: "Profil",   approx: false, desc: "Son 5 tamamlanmış UTC günün birleşik hacim profili: POC, VAH, VAL" },
    { id: "anchored",     sec: "overlays", label: "Çapalı Profil (Anchored)",             col: "#fbbf24", tag: "Tıkla",    approx: false, desc: "Grafikte bir muma tıkla; o mumdan şu ana kadarki hacim profili çizilir" },
    { id: "tpo",          sec: "overlays", label: "TPO / Market Profile (30 dk)",         col: "#818cf8", tag: "TPO",      approx: true,  desc: "Son günlerin 30 dakikalık TPO harfleri, TPO POC ve değer alanı" },
    { id: "auction",      sec: "overlays", label: "Açık Artırma: Gün Tipi, Değer Göçü, Failed/Finished", col: "#fb7185", tag: "AMT", approx: true, desc: "Gün tipi, POC/değer göçü, failed auction ve finished/unfinished auction işaretleri" },
    { id: "aggr_shift",   sec: "overlays", label: "Agresyon Değişimi (Aggression Shift)", col: "#2dd4bf", tag: "Delta",    approx: true,  desc: "Delta yönünün belirgin şekilde tersine döndüğü mumlar" },
    { id: "imb_vwap",     sec: "overlays", label: "Imbalance + VWAP Çakışması",          col: "#facc15", tag: "VWAP",     approx: true,  desc: "Günlük VWAP'a yakın, tek yönlü agresyonun baskın olduğu mumlar" },
    // Canlı Akış & Analiz Kartları
    { id: "vol_regime",   sec: "cards",    label: "Volatilite Rejimi & Duyarlılık",      col: "#fb923c", tag: "Yaklaşık", approx: true,  desc: "Yıllık gerçekleşen volatilite değişimi + DVOL vs fiyat korku/güven duyarlılığı" },
    { id: "tape_iceberg", sec: "cards",    label: "Tape (Time & Sales) & Iceberg",       col: "#2dd4bf", tag: "Canlı WS", approx: true,  desc: "Canlı Binance aggTrade akışı ve aynı fiyatta tekrarlanan olası iceberg emirleri" },
    { id: "opt_extra",    sec: "cards",    label: "Deribit Skew, Vanna/Charm, Net Drift, Vade", col: "#c084fc", tag: "Yaklaşık", approx: true, desc: "IV skew, Black-Scholes vanna/charm (GEX ile aynı dealer varsayımı), opsiyon işlemlerinden net drift, vade yoğunluğu" }
  ];

  var nzDef = { basisTab: "basis", tapeMinUsd: 10000 };
  NZ_TOOLS.forEach(function (t) { nzDef[t.id] = false; });
  var nzCfg = B.pnLoad(NZ_LS, nzDef);
  function nzSave() { B.pnSave(NZ_LS, nzCfg); }

  var nzUi = null;
  var nzCanvas = null;
  var nzDock = null;
  var nzCards = {}; // id -> { el, body }
  var nzPanes = {}; // id -> { wrap, cvs, meta, body }
  var nzLastSym = "";

  // Caches (populated lazily only when tool is ON)
  var dvolCache = {};   // cur -> { ts, data: [[ms,o,h,l,c], ...] }
  var basisCache = {};  // sym -> { ts, perp: [], oi: [], err }
  var cotCache = { ts: 0, rows: null, err: null };
  var dkapCache = {};   // sym|tf -> { ts, bucketAvg: {minOfDay: avg}, sessions: n }
  var optCache = {};    // cur -> { ts, summary }
  var htfCache = {};    // sym -> { ts, bars1h: [] }
  var busyFlags = {};

  // Live Tape / Iceberg WS state
  var tapeWs = null;
  var tapeSym = "";
  var tapeRows = [];    // { t, p, q, usd, isBuy, isIce }
  var tapeBuckets = {}; // key "side|price" -> { count, usd, firstT, lastT, p, isBuy }
  var iceLevels = [];   // { p, isBuy, usd, count, t }

  // ------------------------------------------------------------------ DST-aware NY / London time helpers
  var nyFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  });
  var lonFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  });

  function tzParts(sec, fmt) {
    var ps = fmt.formatToParts(new Date(sec * 1000));
    var m = {};
    for (var i = 0; i < ps.length; i++) m[ps[i].type] = ps[i].value;
    var hh = Number(m.hour);
    if (hh === 24) hh = 0;
    return {
      ymd: m.year + "-" + m.month + "-" + m.day,
      h: hh,
      min: Number(m.minute),
      minOfDay: hh * 60 + Number(m.minute)
    };
  }

  function nyLocalToUtcSec(ymd, hh, mm) {
    var p = ymd.split("-").map(Number);
    // Start with EST (-5h) guess, then refine with Intl offset
    var guess = Date.UTC(p[0], p[1] - 1, p[2], hh + 5, mm, 0) / 1000;
    var actual = tzParts(guess, nyFmt);
    var diffMin = (actual.h * 60 + actual.min) - (hh * 60 + mm);
    if (diffMin > 720) diffMin -= 1440;
    if (diffMin < -720) diffMin += 1440;
    return guess - diffMin * 60;
  }

  // ------------------------------------------------------------------ Official 2026-2027 BLS & Fed Calendar
  var ECON_EVENTS = (function () {
    var cpi = [
      "2026-01-13","2026-02-13","2026-03-11","2026-04-10","2026-05-12","2026-06-10",
      "2026-07-14","2026-08-12","2026-09-11","2026-10-14","2026-11-10","2026-12-10",
      "2027-01-13","2027-02-11","2027-03-10","2027-04-13","2027-05-12","2027-06-10",
      "2027-07-14","2027-08-11","2027-09-14","2027-10-14","2027-11-10","2027-12-10"
    ];
    var ppi = [
      "2026-01-14","2026-01-30","2026-02-27","2026-03-18","2026-04-14","2026-05-13",
      "2026-06-11","2026-07-15","2026-08-13","2026-09-10","2026-10-15","2026-11-13","2026-12-15",
      "2027-01-14","2027-02-12","2027-03-12","2027-04-14","2027-05-13","2027-06-11",
      "2027-07-15","2027-08-10","2027-09-10","2027-10-15","2027-11-12","2027-12-15"
    ];
    var fomc = [
      "2026-01-28","2026-03-18","2026-04-29","2026-06-17","2026-07-29","2026-09-16","2026-10-28","2026-12-09",
      "2027-01-27","2027-03-17","2027-04-28","2027-06-09","2027-07-28","2027-09-15","2027-10-27","2027-11-17"
    ];
    var out = [];
    cpi.forEach(function (d) { out.push({ kind: "CPI", col: "#ef4444", ymd: d, t: nyLocalToUtcSec(d, 8, 30), label: "CPI 08:30 NY" }); });
    ppi.forEach(function (d) { out.push({ kind: "PPI", col: "#f59e0b", ymd: d, t: nyLocalToUtcSec(d, 8, 30), label: "PPI 08:30 NY" }); });
    fomc.forEach(function (d) { out.push({ kind: "FOMC", col: "#a855f7", ymd: d, t: nyLocalToUtcSec(d, 14, 0), label: "Fed FOMC 14:00 NY" }); });
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  })();

  function deribitCurrency(sym) {
    var base = B.baseAsset(sym || "");
    if (base === "BTC" || base === "WBTC") return "BTC";
    if (base === "ETH" || base === "WETH") return "ETH";
    return null;
  }

  function fmtTsTr(sec) {
    return new Date(sec * 1000).toLocaleString("tr-TR", {
      timeZone: "Europe/Istanbul", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
    }) + " TSİ";
  }

  // ------------------------------------------------------------------ Data Fetchers (Lazy, Cached)
  async function fetchDvol(cur) {
    if (!cur) return null;
    var hit = dvolCache[cur];
    if (hit && Date.now() - hit.ts < 300000) return hit;
    var fk = "dvol|" + cur;
    if (busyFlags[fk]) return hit || null;
    busyFlags[fk] = true;
    try {
      var now = Date.now();
      var start = now - 120 * 86400000;
      var url = "https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=" + cur +
        "&resolution=1D&start_timestamp=" + start + "&end_timestamp=" + now;
      var r = await fetch(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      var j = await r.json();
      var data = (j && j.result && Array.isArray(j.result.data)) ? j.result.data : [];
      dvolCache[cur] = { ts: Date.now(), data: data, err: null };
    } catch (e) {
      dvolCache[cur] = { ts: Date.now(), data: [], err: String(e && e.message || e) };
    } finally {
      busyFlags[fk] = false;
    }
    if (nzCfg.dvol) renderDvolPane();
    if (nzCfg.vol_regime) renderVolCard();
    return dvolCache[cur];
  }

  async function fetchBasisAndOi(sym) {
    var hit = basisCache[sym];
    if (hit && Date.now() - hit.ts < 180000) return hit;
    var fk = "basis|" + sym;
    if (busyFlags[fk]) return hit || null;
    busyFlags[fk] = true;
    var res = { ts: Date.now(), perp: [], qtr: [], oi: [], err: null };
    try {
      var [rPrem, rOi, rQtr] = await Promise.all([
        fetch("https://fapi.binance.com/fapi/v1/premiumIndexKlines?symbol=" + encodeURIComponent(sym) + "&interval=1h&limit=168").catch(function () { return null; }),
        fetch("https://fapi.binance.com/futures/data/openInterestHist?symbol=" + encodeURIComponent(sym) + "&period=1h&limit=168").catch(function () { return null; }),
        fetch("https://fapi.binance.com/futures/data/basis?pair=" + encodeURIComponent(sym) + "&contractType=CURRENT_QUARTER&period=1h&limit=120").catch(function () { return null; })
      ]);
      if (rPrem && rPrem.ok) {
        var jp = await rPrem.json();
        if (Array.isArray(jp)) res.perp = jp.map(function (k) { return { t: Math.floor(k[0] / 1000), v: Number(k[4]) * 10000 }; }); // bps
      }
      if (rOi && rOi.ok) {
        var jo = await rOi.json();
        if (Array.isArray(jo)) res.oi = jo.map(function (x) { return { t: Math.floor(Number(x.timestamp) / 1000), v: Number(x.sumOpenInterestValue || x.sumOpenInterest) }; });
      }
      if (rQtr && rQtr.ok) {
        var jq = await rQtr.json();
        if (Array.isArray(jq)) res.qtr = jq.map(function (x) { return { t: Math.floor(Number(x.timestamp) / 1000), v: Number(x.basisRate) * 100 }; }); // %
      }
      if (!res.perp.length && !res.oi.length) res.err = "Binance Futures REST bu ağda yanıt vermedi (451/erişim kısıtı olabilir).";
    } catch (e) {
      res.err = String(e && e.message || e);
    } finally {
      busyFlags[fk] = false;
    }
    basisCache[sym] = res;
    if (nzCfg.basis_oi) renderBasisPane();
    return res;
  }

  async function fetchCot() {
    if (cotCache.rows && Date.now() - cotCache.ts < 1800000) return cotCache;
    if (busyFlags.cot) return cotCache;
    busyFlags.cot = true;
    try {
      var url = "https://publicreporting.cftc.gov/resource/gpe5-46if.json?$where=contract_market_name=%27BITCOIN%27&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=12";
      var r = await fetch(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      var rows = await r.json();
      cotCache = { ts: Date.now(), rows: Array.isArray(rows) ? rows : [], err: null };
    } catch (e) {
      cotCache = { ts: Date.now(), rows: [], err: String(e && e.message || e) };
    } finally {
      busyFlags.cot = false;
    }
    if (nzCfg.basis_oi) renderBasisPane();
    return cotCache;
  }

  async function fetchDkapHistory(sym) {
    var hit = dkapCache[sym];
    if (hit && Date.now() - hit.ts < 600000) return hit;
    var fk = "dkap|" + sym;
    if (busyFlags[fk]) return hit || null;
    busyFlags[fk] = true;
    try {
      // 30 days of 1h candles = 720 bars (1 single request!)
      var bars = [];
      var r = await fetch("https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) + "&interval=1h&limit=720").catch(function () { return null; });
      if (r && r.ok) {
        var rows = await r.json();
        if (Array.isArray(rows)) bars = rows.map(function (k) { return { t: Math.floor(k[0] / 1000), v: +k[5] }; });
      }
      // Fallback: use chart's own loaded candles if Binance direct REST is blocked
      if (bars.length < 48) {
        var c = B.getCandles();
        if (c && c.t.length > 20) {
          for (var i = 0; i < c.t.length; i++) bars.push({ t: c.t[i], v: c.v[i] });
        }
      }
      // Group by UTC hour-of-day (0..23) for 30-session average
      var sum = new Float64Array(24), cnt = new Uint32Array(24);
      var daysSeen = {};
      for (var j = 0; j < bars.length; j++) {
        var d = new Date(bars[j].t * 1000);
        var h = d.getUTCHours();
        sum[h] += bars[j].v;
        cnt[h] += 1;
        daysSeen[Math.floor(bars[j].t / 86400)] = 1;
      }
      var avgByHour = new Float64Array(24);
      var globalSum = 0, globalCnt = 0;
      for (var h2 = 0; h2 < 24; h2++) {
        if (cnt[h2] > 0) { avgByHour[h2] = sum[h2] / cnt[h2]; globalSum += sum[h2]; globalCnt += cnt[h2]; }
      }
      var globalAvg = globalCnt > 0 ? globalSum / globalCnt : 1;
      for (var h3 = 0; h3 < 24; h3++) if (!(avgByHour[h3] > 0)) avgByHour[h3] = globalAvg;
      dkapCache[sym] = { ts: Date.now(), avgByHour: avgByHour, sessions: Object.keys(daysSeen).length, source: (r && r.ok) ? "30 seans 1s" : "Grafik geçmişi" };
    } catch (e) {
      dkapCache[sym] = { ts: Date.now(), avgByHour: null, sessions: 0, source: "Hata" };
    } finally {
      busyFlags[fk] = false;
    }
    if (nzCfg.dkap) renderDkapPane();
    return dkapCache[sym];
  }

  async function fetchOptionsSummary(cur) {
    if (!cur) return null;
    var hit = optCache[cur];
    if (hit && Date.now() - hit.ts < 300000) return hit;
    var fk = "opt|" + cur;
    if (busyFlags[fk]) return hit || null;
    busyFlags[fk] = true;
    try {
      var r = await fetch("https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=" + cur + "&kind=option");
      if (!r.ok) throw new Error("HTTP " + r.status);
      var j = await r.json();
      var list = (j && Array.isArray(j.result)) ? j.result : [];
      var spot = 0;
      var callIvSum = 0, callIvW = 0, putIvSum = 0, putIvW = 0;
      var byExp = {};
      var unusual = [];
      var vannaSum = 0, charmSum = 0;
      var MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
      function npdf(x) { return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI); }
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        var parts = String(it.instrument_name || "").split("-");
        if (parts.length !== 4) continue;
        var exp = parts[1], strike = Number(parts[2]), cp = parts[3];
        var oi = Number(it.open_interest) || 0;
        var vol = Number(it.volume) || 0;
        var iv = Number(it.mark_iv) || 0;
        if (!spot && it.underlying_price > 0) spot = Number(it.underlying_price);
        if (!byExp[exp]) byExp[exp] = { exp: exp, callOi: 0, putOi: 0, vol: 0 };
        if (cp === "C") byExp[exp].callOi += oi; else byExp[exp].putOi += oi;
        byExp[exp].vol += vol;
        // OTM 5%-15% away from spot for 25-delta-like IV skew
        if (spot > 0 && iv > 5 && iv < 300 && oi > 5) {
          var ratio = strike / spot;
          if (cp === "C" && ratio >= 1.05 && ratio <= 1.18) { callIvSum += iv * oi; callIvW += oi; }
          if (cp === "P" && ratio <= 0.95 && ratio >= 0.82) { putIvSum += iv * oi; putIvW += oi; }
        }
        // Vanna / charm (Black-Scholes, r = 0), dealer sign: calls +, puts − (same convention as GEX)
        var em = /^([0-9]{1,2})([A-Z]{3})([0-9]{2})$/.exec(exp);
        var S = Number(it.underlying_price) || spot;
        if (em && S > 0 && strike > 0 && iv > 1 && oi > 0) {
          var expMs = Date.UTC(2000 + Number(em[3]), MON[em[2]], Number(em[1]), 8, 0, 0);
          var T = (expMs - Date.now()) / (365 * 86400000);
          if (T > 0) {
            var sig = iv / 100, sq = sig * Math.sqrt(T);
            var d1 = (Math.log(S / strike) + 0.5 * sig * sig * T) / sq;
            var d2 = d1 - sq;
            var vanna = npdf(d1) * (-d2 / sig);
            var charm = -npdf(d1) * (-d2 / (2 * T));
            var sgn = cp === "C" ? 1 : -1;
            vannaSum += sgn * vanna * oi * S * 0.01;
            charmSum += sgn * charm * oi / 365;
          }
        }
        if (vol > 20 && oi > 0) {
          unusual.push({ name: it.instrument_name, cp: cp, vol: vol, oi: oi, voi: vol / Math.max(oi, 1), iv: iv });
        }
      }
      var exps = Object.keys(byExp).map(function (k) { return byExp[k]; });
      exps.sort(function (a, b) { return (b.callOi + b.putOi) - (a.callOi + a.putOi); });
      unusual.sort(function (a, b) { return b.vol - a.vol; });
      var callIv = callIvW > 0 ? callIvSum / callIvW : null;
      var putIv = putIvW > 0 ? putIvSum / putIvW : null;
      optCache[cur] = {
        ts: Date.now(),
        spot: spot,
        callIv: callIv,
        putIv: putIv,
        skew: (putIv !== null && callIv !== null) ? (putIv - callIv) : null,
        topExps: exps.slice(0, 5),
        unusual: unusual.slice(0, 6),
        count: list.length,
        vanna: vannaSum,
        charm: charmSum,
        err: null
      };
    } catch (e) {
      optCache[cur] = { ts: Date.now(), err: String(e && e.message || e) };
    } finally {
      busyFlags[fk] = false;
    }
    if (nzCfg.opt_extra) renderOptCard();
    return optCache[cur];
  }

  async function fetchHtf1h(sym) {
    var hit = htfCache[sym];
    if (hit && Date.now() - hit.ts < 300000) return hit;
    var fk = "htf|" + sym;
    if (busyFlags[fk]) return hit || null;
    busyFlags[fk] = true;
    try {
      var bars = [];
      var r = await fetch("https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(sym) + "&interval=1h&limit=750").catch(function () { return null; });
      if (r && r.ok) {
        var rows = await r.json();
        if (Array.isArray(rows)) {
          bars = rows.map(function (k) {
            return { t: Math.floor(k[0] / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] };
          });
        }
      }
      htfCache[sym] = { ts: Date.now(), bars: bars };
    } catch (e) {
      htfCache[sym] = { ts: Date.now(), bars: [] };
    } finally {
      busyFlags[fk] = false;
    }
    if (nzCfg.vol_regime) renderVolCard();
    return htfCache[sym];
  }

  // ------------------------------------------------------------------ Live Tape & Iceberg WS
  function stopTapeWs() {
    if (tapeWs) {
      try { tapeWs.onclose = null; tapeWs.close(); } catch (e) {}
      tapeWs = null;
    }
    tapeSym = "";
  }

  function startTapeWs(sym) {
    if (!nzCfg.tape_iceberg) { stopTapeWs(); return; }
    if (tapeWs && tapeSym === sym && (tapeWs.readyState === 0 || tapeWs.readyState === 1)) return;
    stopTapeWs();
    tapeSym = sym;
    tapeRows = [];
    tapeBuckets = {};
    iceLevels = [];
    renderTapeCard();

    // Optional initial REST snapshot
    fetch("https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + encodeURIComponent(sym) + "&limit=40")
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (arr) {
        if (!Array.isArray(arr) || tapeSym !== sym) return;
        arr.forEach(function (tr) { ingestTrade(Number(tr.T), Number(tr.p), Number(tr.q), !tr.m); });
        renderTapeCard();
      }).catch(function () {});

    try {
      var ws = new WebSocket("wss://fstream.binance.com/ws/" + sym.toLowerCase() + "@aggTrade");
      tapeWs = ws;
      ws.onmessage = function (ev) {
        if (!nzCfg.tape_iceberg || tapeSym !== sym) return;
        try {
          var d = JSON.parse(ev.data);
          ingestTrade(Number(d.T), Number(d.p), Number(d.q), !d.m);
          scheduleTapeRender();
        } catch (e) {}
      };
      ws.onclose = function () {
        if (nzCfg.tape_iceberg && tapeSym === sym) {
          setTimeout(function () { if (nzCfg.tape_iceberg && tapeSym === sym) startTapeWs(sym); }, 3500);
        }
      };
    } catch (e) {}
  }

  var tapeRenderTimer = 0;
  function scheduleTapeRender() {
    if (tapeRenderTimer) return;
    tapeRenderTimer = setTimeout(function () {
      tapeRenderTimer = 0;
      if (nzCfg.tape_iceberg) renderTapeCard();
    }, 180);
  }

  function ingestTrade(ms, p, q, isBuy) {
    var usd = p * q;
    var nowSec = Math.floor(ms / 1000);
    // Iceberg heuristic: >= 4 fills at identical price & same aggressor side within 15s and >= $50k cumulative
    var key = (isBuy ? "B" : "S") + "|" + p;
    var b = tapeBuckets[key];
    if (!b || nowSec - b.lastT > 15) {
      b = { count: 0, usd: 0, firstT: nowSec, lastT: nowSec, p: p, isBuy: isBuy };
      tapeBuckets[key] = b;
    }
    b.count += 1;
    b.usd += usd;
    b.lastT = nowSec;
    var isIce = (b.count >= 4 && b.usd >= 50000);
    if (isIce) {
      var found = false;
      for (var i = 0; i < iceLevels.length; i++) {
        if (iceLevels[i].p === p && iceLevels[i].isBuy === isBuy) {
          iceLevels[i].usd = b.usd; iceLevels[i].count = b.count; iceLevels[i].t = nowSec;
          found = true; break;
        }
      }
      if (!found) {
        iceLevels.unshift({ p: p, isBuy: isBuy, usd: b.usd, count: b.count, t: nowSec });
        if (iceLevels.length > 10) iceLevels.length = 10;
      }
    }
    if (usd >= (nzCfg.tapeMinUsd || 10000) || isIce) {
      tapeRows.unshift({ t: ms, p: p, q: q, usd: usd, isBuy: isBuy, isIce: isIce });
      if (tapeRows.length > 60) tapeRows.length = 60;
    }
  }

  // ------------------------------------------------------------------ Sub-Pane Dock Helpers
  var nzDockBar = null;
  var nzLayoutSig = "";
  function ensureDock() {
    if (nzDock) return nzDock;
    var chartEl = document.getElementById("chart");
    if (!chartEl || !chartEl.parentElement) return null;
    nzDock = document.createElement("div");
    nzDock.id = "stx-nz-dock";
    nzDock.className = "hidden";
    nzDockBar = document.createElement("div");
    nzDockBar.className = "stx-nz-dock-bar";
    nzDockBar.innerHTML = "<span>Nihat &amp; Ziya panelleri</span><button type='button' data-nz-collapse></button>";
    nzDockBar.querySelector("button").addEventListener("click", function () {
      nzCfg.dockCollapsed = !nzCfg.dockCollapsed; nzSave(); nzLayoutSig = ""; layoutDock(); syncAllVisibility();
    });
    nzDock.appendChild(nzDockBar);
    // Sibling of #chart so the chart area itself can shrink and candles stay fully visible.
    chartEl.parentElement.appendChild(nzDock);
    return nzDock;
  }

  function priceScaleW() {
    try {
      var o = B.of();
      var w = o && o.chart ? o.chart.priceScale("right").width() : 0;
      return w > 20 ? w : 64;
    } catch (e) { return 64; }
  }

  // Reserve space under the chart for the dock (max ~38% of the chart area), keep panes aligned with candles.
  function layoutDock() {
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var wrap = chartEl.parentElement;
    var paneIds = ["vpr", "dkap", "dvol", "basis_oi", "multi_ex"];
    var on = paneIds.filter(function (id) { return !!nzCfg[id]; });
    var sig = on.join(",") + "|" + !!nzCfg.dockCollapsed + "|" + (wrap ? wrap.clientHeight : 0) + "|" + priceScaleW();
    if (sig === nzLayoutSig) return;
    nzLayoutSig = sig;
    if (!on.length || !nzDock) {
      chartEl.style.bottom = "";
      if (nzDock) nzDock.classList.add("hidden");
      window.dispatchEvent(new Event("resize"));
      return;
    }
    nzDock.classList.remove("hidden");
    var collapsed = !!nzCfg.dockCollapsed;
    nzDock.classList.toggle("collapsed", collapsed);
    var btn = nzDockBar.querySelector("button");
    btn.textContent = collapsed ? "▴ Panelleri aç" : "▾ Panelleri gizle";
    var wrapH = wrap.clientHeight || 600;
    var barH = 20;
    var h;
    if (collapsed) h = barH;
    else {
      var cap = Math.round(wrapH * 0.38);
      var heads = 0;
      on.forEach(function (id) {
        var pn = nzPanes[id];
        var hh = pn ? pn.wrap.querySelector(".stx-nz-pane-h") : null;
        heads += (hh ? hh.offsetHeight : 22) + 4;
      });
      var per = Math.max(70, Math.min(96, Math.floor((cap - barH - heads) / on.length)));
      h = Math.min(cap, barH + heads + on.length * per);
      on.forEach(function (id) {
        if (nzPanes[id]) nzPanes[id].body.style.height = per + "px";
      });
    }
    nzDock.style.height = h + "px";
    nzDock.style.right = priceScaleW() + "px";
    chartEl.style.bottom = h + "px";
    window.dispatchEvent(new Event("resize"));
    vprSig = ""; dkapSig = "";
  }

  function ensurePane(id, title, tall, extraBtnsHtml) {
    var dock = ensureDock();
    if (!dock) return null;
    if (nzPanes[id]) return nzPanes[id];
    var wrap = document.createElement("div");
    wrap.className = "stx-nz-pane";
    wrap.innerHTML =
      "<div class='stx-nz-pane-h'>" +
      "<div class='stx-nz-pane-title'>" + title + "</div>" +
      "<div class='stx-nz-pane-meta' data-meta></div>" +
      "<div class='stx-nz-pane-acts'>" + (extraBtnsHtml || "") +
      "<button type='button' data-close title='Kapat'>×</button></div></div>" +
      "<div class='stx-nz-pane-body" + (tall ? " tall" : "") + "' data-body><canvas></canvas></div>";
    wrap.querySelector("[data-close]").addEventListener("click", function () {
      nzCfg[id] = false; nzSave(); syncMenuCheckboxes(); syncAllVisibility();
    });
    dock.appendChild(wrap);
    nzPanes[id] = {
      wrap: wrap,
      cvs: wrap.querySelector("canvas"),
      meta: wrap.querySelector("[data-meta]"),
      body: wrap.querySelector("[data-body]")
    };
    return nzPanes[id];
  }

  function prepPaneCanvas(cvs) {
    var w = cvs.clientWidth, h = cvs.clientHeight;
    if (!w || !h) return null;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cvs.width !== pw || cvs.height !== ph) { cvs.width = pw; cvs.height = ph; }
    var ctx = cvs.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx: ctx, w: w, h: h };
  }

  // ------------------------------------------------------------------ 2. VPR Pane (Approximate)
  var vprSig = "";
  function renderVprPane(force) {
    if (!nzCfg.vpr) return;
    var p = ensurePane("vpr", "VPR · Hacim / Aralık <span class='stx-nz-tag approx'>Yaklaşık</span>", false);
    if (!p) return;
    var o = B.of(), c = B.getCandles();
    if (!o || !c || !o.chart) { p.meta.textContent = "Grafik mumu bekleniyor…"; return; }
    var ts = o.chart.timeScale();
    var vr = ts.getVisibleLogicalRange ? ts.getVisibleLogicalRange() : null;
    var sig = B.getSymbol() + "|" + c.t.length + "|" + c.c[c.c.length - 1] + "|" + (vr ? (Math.round(vr.from) + ":" + Math.round(vr.to)) : "");
    if (!force && sig === vprSig) return;
    vprSig = sig;

    var sc = prepPaneCanvas(p.cvs);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var n = c.t.length;
    var raw = new Float64Array(n);
    var ratio = new Float64Array(n);
    var minRng = Math.max((c.c[n - 1] || 100) * 0.0001, 1e-6);
    for (var i = 0; i < n; i++) {
      var rng = Math.max(c.h[i] - c.l[i], minRng);
      raw[i] = (c.v[i] || 0) / rng;
    }
    var win = 20, runSum = 0;
    for (var j = 0; j < n; j++) {
      runSum += raw[j];
      if (j >= win) runSum -= raw[j - win];
      var avg = runSum / Math.min(j + 1, win);
      ratio[j] = avg > 0 ? (raw[j] / avg) : 1;
    }

    // Collect visible bars
    var vis = [];
    var maxR = 2.2;
    for (var k = 0; k < n; k++) {
      var x = ts.timeToCoordinate(c.t[k]);
      if (x == null || x < -8 || x > w + 8) continue;
      var rv = Math.min(ratio[k], 4.5);
      if (rv > maxR) maxR = rv;
      vis.push({ x: x, r: rv, up: c.c[k] >= c.o[k] });
    }
    if (!vis.length) return;
    var bw = Math.max(2, Math.min(10, (vis.length > 1 ? Math.abs(vis[1].x - vis[0].x) * 0.72 : 5)));
    var y1 = h - (1.0 / maxR) * (h - 14) - 4;

    // 1.0 reference line
    ctx.strokeStyle = "rgba(148,163,184,0.45)";
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(0, y1); ctx.lineTo(w, y1); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9px Inter,sans-serif";
    ctx.fillText("1.0× (Kalın / İnce eşiği)", 6, Math.max(10, y1 - 3));

    var upSum = 0, upCnt = 0, dnSum = 0, dnCnt = 0;
    for (var m = 0; m < vis.length; m++) {
      var b = vis[m];
      var bh = Math.max(2, (b.r / maxR) * (h - 14));
      ctx.fillStyle = b.up
        ? (b.r >= 1 ? "rgba(34,197,94,0.82)" : "rgba(34,197,94,0.34)")
        : (b.r >= 1 ? "rgba(244,63,94,0.82)" : "rgba(244,63,94,0.34)");
      ctx.fillRect(b.x - bw / 2, h - bh - 4, bw, bh);
      if (m >= vis.length - 12) {
        if (b.up) { upSum += b.r; upCnt++; } else { dnSum += b.r; dnCnt++; }
      }
    }
    var uAvg = upCnt ? (upSum / upCnt) : 0, dAvg = dnCnt ? (dnSum / dnCnt) : 0;
    var sideTxt = (uAvg > dAvg * 1.1) ? "Yukarı kalın likidite" : (dAvg > uAvg * 1.1 ? "Aşağı kalın likidite" : "Dengeli likidite");
    p.meta.textContent = "Son: " + ratio[n - 1].toFixed(2) + "× · ↑" + uAvg.toFixed(2) + " / ↓" + dAvg.toFixed(2) + " · " + sideTxt;
  }

  // ------------------------------------------------------------------ 3. DKAP Participation Cycle (Approximate)
  var dkapSig = "";
  function renderDkapPane(force) {
    if (!nzCfg.dkap) return;
    var p = ensurePane("dkap", "Katılım Döngüsü · DKAP <span class='stx-nz-tag approx'>Yaklaşık · 30 seans</span>", false);
    if (!p) return;
    var sym = B.getSymbol();
    var hist = dkapCache[sym];
    if (!hist) { fetchDkapHistory(sym); p.meta.textContent = "30 seans saatlik ortalama yükleniyor…"; return; }
    var o = B.of(), c = B.getCandles();
    if (!o || !c || !o.chart || !hist.avgByHour) return;
    var ts = o.chart.timeScale();
    var vr = ts.getVisibleLogicalRange ? ts.getVisibleLogicalRange() : null;
    var sig = sym + "|" + c.t.length + "|" + c.v[c.v.length - 1] + "|" + (vr ? (Math.round(vr.from) + ":" + Math.round(vr.to)) : "");
    if (!force && sig === dkapSig) return;
    dkapSig = sig;

    var sc = prepPaneCanvas(p.cvs);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var n = c.t.length;
    // Scale hourly average down if chart TF is shorter than 1h
    var dt = n > 2 ? Math.max(60, c.t[n - 1] - c.t[n - 2]) : 3600;
    var tfScale = Math.min(24, dt / 3600);

    var vis = [];
    var maxRatio = 2.0;
    for (var i = 0; i < n; i++) {
      var x = ts.timeToCoordinate(c.t[i]);
      if (x == null || x < -8 || x > w + 8) continue;
      var hr = new Date(c.t[i] * 1000).getUTCHours();
      var baseAvg = Math.max(hist.avgByHour[hr] * tfScale, 1e-9);
      var r = Math.min((c.v[i] || 0) / baseAvg, 4.0);
      if (r > maxRatio) maxRatio = r;
      vis.push({ x: x, r: r });
    }
    if (!vis.length) return;
    var spacing = vis.length > 1 ? Math.abs(vis[1].x - vis[0].x) : 6;
      var bw = Math.max(1, Math.min(11, spacing * 0.72));
    var boxH = (1.0 / maxRatio) * (h - 14);
    var boxTop = h - boxH - 4;
    if (spacing < 4) {
      ctx.strokeStyle = "rgba(226,232,240,0.55)";
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(0, boxTop + 0.5); ctx.lineTo(w, boxTop + 0.5); ctx.stroke();
      ctx.setLineDash([]);
    }

    for (var j = 0; j < vis.length; j++) {
      var b = vis[j];
      var bh = Math.max(2, (b.r / maxRatio) * (h - 14));
      // Nihat color scheme: yellow (<0.65), blue (0.65-1.0), orange (1.0-1.4), red (>1.4)
      var col = b.r < 0.65 ? "#facc15" : (b.r < 1.0 ? "#38bdf8" : (b.r < 1.4 ? "#fb923c" : "#ef4444"));
      ctx.fillStyle = col;
      ctx.fillRect(b.x - bw / 2, h - bh - 4, bw, bh);
      // Hollow box = 30-session same-time average (1.0x)
      if (spacing >= 4) {
        ctx.strokeStyle = "rgba(226,232,240,0.45)";
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x - bw / 2 + 0.5, boxTop + 0.5, bw - 1, boxH);
      }
    }
    var lastR = vis[vis.length - 1].r;
    var stateTxt = lastR >= 1.4 ? "Çok Yüksek (Kırmızı)" : (lastR >= 1.0 ? "Ortalama Üstü (Turuncu)" : (lastR >= 0.65 ? "Ortalama Altı (Mavi)" : "Düşük Katılım (Sarı)"));
    p.meta.textContent = "Son: " + lastR.toFixed(2) + "× · " + stateTxt + " · " + hist.sessions + " gün";
  }

  // ------------------------------------------------------------------ 4. DVOL (Deribit) + VIX / VXN pane
  // VIX/VXN: Cboe daily closes, stored as a same-origin snapshot (docs/data/vix-vxn.json) because
  // Cboe, FRED and Yahoo do not allow browser requests from other sites.
  var vixCache = { ts: 0, data: null, err: null, busy: false };
  async function fetchVix() {
    if (vixCache.data && Date.now() - vixCache.ts < 3600000) return vixCache;
    if (vixCache.busy) return vixCache;
    vixCache.busy = true;
    try {
      var r = await fetch("./data/vix-vxn.json", { cache: "no-cache" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      var j = await r.json();
      vixCache = { ts: Date.now(), data: j, err: null, busy: false };
    } catch (e) {
      vixCache = { ts: Date.now(), data: null, err: String(e && e.message || e), busy: false };
    }
    if (nzCfg.dvol) renderDvolPane();
    return vixCache;
  }

  function dayKeyUtc(sec) { return new Date(sec * 1000).toISOString().slice(0, 10); }

  // x coordinate for a UTC day: the first candle of that day (time aligned with the chart)
  function dayX(c, ts, dayStr, cache) {
    if (dayStr in cache) return cache[dayStr];
    var x = null;
    for (var i = 0; i < c.t.length; i++) {
      var k = dayKeyUtc(c.t[i]);
      if (k === dayStr) { x = ts.timeToCoordinate(c.t[i]); break; }
      if (k > dayStr) break;
    }
    cache[dayStr] = x;
    return x;
  }

  function renderDvolPane() {
    if (!nzCfg.dvol) return;
    var p = ensurePane("dvol", "DVOL (Deribit) + VIX / VXN · günlük", false);
    if (!p) return;
    var sym = B.getSymbol();
    var cur = deribitCurrency(sym);
    var o = B.of(), c = B.getCandles();
    if (!vixCache.data && !vixCache.err) fetchVix();
    var d = cur ? dvolCache[cur] : null;
    if (cur && !d) { fetchDvol(cur); }
    if (!p.cvs) { p.body.innerHTML = "<canvas></canvas>"; p.cvs = p.body.querySelector("canvas"); }
    if (!o || !o.chart || !c) { p.meta.textContent = "Grafik mumu bekleniyor…"; return; }
    var ts = o.chart.timeScale();
    var sc = prepPaneCanvas(p.cvs);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var xc = {};
    var series = [];
    if (d && d.data && d.data.length) {
      series.push({ name: cur + " DVOL", col: "#a855f7", pts: d.data.map(function (r) { return [dayKeyUtc(Math.floor(r[0] / 1000)), r[4]]; }) });
    }
    var vx = vixCache.data;
    if (vx && Array.isArray(vx.VIX)) series.push({ name: "VIX", col: "#f87171", pts: vx.VIX });
    if (vx && Array.isArray(vx.VXN)) series.push({ name: "VXN", col: "#38bdf8", pts: vx.VXN });
    if (!series.length) {
      p.meta.textContent = (cur && d && d.err ? "DVOL alınamadı · " : "") + (vixCache.err ? "VIX/VXN verisi alınamadı" : "Yükleniyor…");
      return;
    }
    var legend = [];
    series.forEach(function (sr) {
      var vis = [];
      for (var i = 0; i < sr.pts.length; i++) {
        var x = dayX(c, ts, sr.pts[i][0], xc);
        if (x == null) continue;
        vis.push([x, sr.pts[i][1]]);
      }
      var lastPt = sr.pts[sr.pts.length - 1];
      legend.push({ name: sr.name, col: sr.col, v: lastPt[1] });
      if (vis.length < 2) return;
      var lo = Infinity, hi = -Infinity;
      vis.forEach(function (q) { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; });
      if (!(hi > lo)) { hi += 1; lo -= 1; }
      ctx.beginPath();
      vis.forEach(function (q, k) {
        var y = h - 6 - ((q[1] - lo) / (hi - lo)) * (h - 14);
        if (k === 0) ctx.moveTo(q[0], y); else ctx.lineTo(q[0], y);
      });
      ctx.strokeStyle = sr.col; ctx.lineWidth = 1.5; ctx.stroke();
    });
    ctx.font = "700 9.5px Inter,sans-serif";
    var lx = 6;
    legend.forEach(function (g) {
      var txt = g.name + " " + Number(g.v).toFixed(2);
      ctx.fillStyle = g.col;
      ctx.fillRect(lx, 5, 8, 3);
      ctx.fillText(txt, lx + 11, 11);
      lx += ctx.measureText(txt).width + 24;
    });
    var vDate = vx && vx.VIX && vx.VIX.length ? vx.VIX[vx.VIX.length - 1][0] : "";
    var note = cur ? "" : " · " + sym + " için DVOL yok (yalnızca BTC/ETH)";
    p.meta.textContent = "Her çizgi kendi ölçeğinde · VIX/VXN: Cboe günlük kapanış" + (vDate ? " (" + vDate + ")" : "") + note +
      (vixCache.err ? " · VIX/VXN verisi alınamadı" : "");
  }

  // ------------------------------------------------------------------ 6. Basis, OI History & CFTC COT Pane
  function renderBasisPane() {
    if (!nzCfg.basis_oi) return;
    var tabsHtml =
      "<button type='button' data-btab='basis' class='" + (nzCfg.basisTab === "basis" ? "on" : "") + "'>Basis</button>" +
      "<button type='button' data-btab='oi' class='" + (nzCfg.basisTab === "oi" ? "on" : "") + "'>OI</button>" +
      "<button type='button' data-btab='cot' class='" + (nzCfg.basisTab === "cot" ? "on" : "") + "'>COT (CME)</button>";
    var p = ensurePane("basis_oi", "Basis · OI Geçmişi · CFTC COT", true, tabsHtml);
    if (!p) return;
    // Bind tab buttons once
    p.wrap.querySelectorAll("[data-btab]").forEach(function (btn) {
      btn.classList.toggle("on", btn.getAttribute("data-btab") === nzCfg.basisTab);
      if (!btn.dataset.bound) {
        btn.dataset.bound = "1";
        btn.addEventListener("click", function () {
          nzCfg.basisTab = btn.getAttribute("data-btab");
          nzSave();
          renderBasisPane();
        });
      }
    });

    var sym = B.getSymbol();
    if (nzCfg.basisTab === "cot") {
      if (!cotCache.rows) { fetchCot(); p.meta.textContent = "CFTC CME Bitcoin COT yükleniyor…"; return; }
      p.cvs = null;
      if (!cotCache.rows.length) {
        p.body.innerHTML = "<div class='stx-nz-empty'>CFTC COT verisi alınamadı: " + B.pnEsc(cotCache.err || "boş") + "</div>";
        return;
      }
      var note = B.baseAsset(sym) !== "BTC" ? " (CME Bitcoin verisi — diğer coinler için CFTC COT yok)" : " (CME Bitcoin Vadeli · 5 BTC/kontrat)";
      p.meta.textContent = "Haftalık CFTC TFF" + note;
      var html = "<div style='height:100%;overflow-y:auto;padding:3px 6px'><table class='stx-nz-cot-tbl'>" +
        "<thead><tr><th>Tarih</th><th>OI</th><th>Kaldıraçlı Fon Net</th><th>Varlık Yön. Net</th><th>Dealer Net</th></tr></thead><tbody>";
      cotCache.rows.slice(0, 8).forEach(function (r) {
        var d = String(r.report_date_as_yyyy_mm_dd || "").slice(0, 10);
        var oi = Number(r.open_interest_all) || 0;
        var levNet = (Number(r.lev_money_positions_long) || 0) - (Number(r.lev_money_positions_short) || 0);
        var amNet = (Number(r.asset_mgr_positions_long) || 0) - (Number(r.asset_mgr_positions_short) || 0);
        var dlNet = (Number(r.dealer_positions_long_all) || 0) - (Number(r.dealer_positions_short_all) || 0);
        function fNet(v) { return "<span style='color:" + (v >= 0 ? "#34d399" : "#fb7185") + "'>" + (v >= 0 ? "+" : "") + v.toLocaleString("en-US") + "</span>"; }
        html += "<tr><td>" + d + "</td><td>" + oi.toLocaleString("en-US") + "</td><td>" + fNet(levNet) + "</td><td>" + fNet(amNet) + "</td><td>" + fNet(dlNet) + "</td></tr>";
      });
      html += "</tbody></table></div>";
      p.body.innerHTML = html;
      return;
    }

    var d = basisCache[sym];
    if (!d) { fetchBasisAndOi(sym); p.meta.textContent = sym + " Basis & OI geçmişi yükleniyor…"; return; }
    var series = nzCfg.basisTab === "oi" ? d.oi : d.perp;
    if (!series || !series.length) {
      p.cvs = null;
      p.body.innerHTML = "<div class='stx-nz-empty'>" + B.pnEsc(d.err || (sym + " için veri bulunamadı.")) + "</div>";
      p.meta.textContent = sym;
      return;
    }
    if (!p.cvs) { p.body.innerHTML = "<canvas></canvas>"; p.cvs = p.body.querySelector("canvas"); }
    var sc = prepPaneCanvas(p.cvs);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < series.length; i++) {
      if (series[i].v < lo) lo = series[i].v;
      if (series[i].v > hi) hi = series[i].v;
    }
    if (!(hi > lo)) { hi += 1; lo -= 1; }
    var col = nzCfg.basisTab === "oi" ? "#38bdf8" : "#f59e0b";

    // Zero line for basis
    if (nzCfg.basisTab === "basis" && lo < 0 && hi > 0) {
      var y0 = h - 10 - ((0 - lo) / (hi - lo)) * (h - 20);
      ctx.strokeStyle = "rgba(148,163,184,0.35)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(w - 48, y0); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    var startedB = false;
    for (var j = 0; j < series.length; j++) {
      var xo = B.of();
      var x = xo && xo.chart ? xo.chart.timeScale().timeToCoordinate(series[j].t) : null;
      if (x == null) { startedB = false; continue; }
      var y = h - 10 - ((series[j].v - lo) / (hi - lo)) * (h - 20);
      if (!startedB) { ctx.moveTo(x, y); startedB = true; } else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    var lastV = series[series.length - 1].v;
    var firstV = series[0].v;
    if (nzCfg.basisTab === "oi") {
      var pct = firstV > 0 ? ((lastV - firstV) / firstV * 100) : 0;
      p.meta.textContent = sym + " OI (7g 1s): " + B.fmtUsd(lastV) + " (" + (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%)";
      ctx.fillStyle = "#e2e8f0"; ctx.font = "700 9.5px Inter,sans-serif";
      ctx.fillText(B.fmtUsd(lastV), w - 48, 14);
    } else {
      var qLast = d.qtr && d.qtr.length ? (" · Çeyreklik: " + d.qtr[d.qtr.length - 1].v.toFixed(2) + "%") : "";
      p.meta.textContent = sym + " Perp-Index Basis: " + lastV.toFixed(2) + " bps" + qLast;
      ctx.fillStyle = "#e2e8f0"; ctx.font = "700 9.5px Inter,sans-serif";
      ctx.fillText(lastV.toFixed(1) + "bp", w - 48, 14);
    }
  }

  // ------------------------------------------------------------------ Floating Cards Helper
  function ensureCard(id, title, defLeft, defTop) {
    if (nzCards[id]) return nzCards[id];
    var el = document.createElement("div");
    el.className = "stx-nz-card hidden";
    el.style.left = defLeft + "px";
    el.style.top = defTop + "px";
    el.innerHTML =
      "<div class='stx-nz-card-h'><span>" + title + "</span><button type='button' data-x>×</button></div>" +
      "<div class='stx-nz-card-b' data-b></div>";
    var host = document.getElementById("chart") || document.body;
    host.appendChild(el);
    el.dataset.slot = String(Object.keys(nzCards).length);
    el.querySelector("[data-x]").addEventListener("click", function () {
      nzCfg[id] = false; nzSave(); syncMenuCheckboxes(); syncAllVisibility();
    });
    // Draggable header
    var hdr = el.querySelector(".stx-nz-card-h");
    hdr.addEventListener("mousedown", function (e) {
      if (e.target.tagName === "BUTTON") return;
      var sx = e.clientX, sy = e.clientY, r = el.getBoundingClientRect();
      var hr = (el.offsetParent || document.body).getBoundingClientRect();
      function mv(ev) {
        var maxL = Math.max(4, hr.width - 80), maxT = Math.max(4, hr.height - 40);
        el.style.left = Math.max(4, Math.min(maxL, r.left - hr.left + ev.clientX - sx)) + "px";
        el.style.top = Math.max(4, Math.min(maxT, r.top - hr.top + ev.clientY - sy)) + "px";
      }
      function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
      window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
    });
    nzCards[id] = { el: el, body: el.querySelector("[data-b]") };
    return nzCards[id];
  }

  // ------------------------------------------------------------------ 5. Volatility Regime & Sensitivity Card
  function renderVolCard() {
    if (!nzCfg.vol_regime) return;
    var card = ensureCard("vol_regime", "Volatilite Rejimi & Duyarlılık (Yaklaşık)", 12, 10);
    card.el.classList.remove("hidden");
    var sym = B.getSymbol();
    var cur = deribitCurrency(sym);
    var h = htfCache[sym];
    if (!h) { fetchHtf1h(sym); card.body.innerHTML = "<div class='stx-nz-empty'>Geçmiş fiyat verisi yükleniyor…</div>"; return; }
    if (cur && !dvolCache[cur]) fetchDvol(cur);

    // Build daily closes from 1h bars or chart candles
    var dayClose = {};
    var src = h.bars && h.bars.length ? h.bars : [];
    if (!src.length) {
      var c = B.getCandles();
      if (c) for (var i = 0; i < c.t.length; i++) src.push({ t: c.t[i], c: c.c[i] });
    }
    for (var j = 0; j < src.length; j++) {
      var dKey = Math.floor(src[j].t / 86400);
      dayClose[dKey] = src[j].c;
    }
    var days = Object.keys(dayClose).map(Number).sort(function (a, b) { return a - b; });
    var rets = [];
    for (var k = 1; k < days.length; k++) {
      var p0 = dayClose[days[k - 1]], p1 = dayClose[days[k]];
      if (p0 > 0 && p1 > 0) rets.push({ d: days[k], r: Math.log(p1 / p0) });
    }
    function annVol(slice) {
      if (slice.length < 3) return null;
      var mean = 0;
      for (var i = 0; i < slice.length; i++) mean += slice[i].r;
      mean /= slice.length;
      var v = 0;
      for (var j = 0; j < slice.length; j++) { var df = slice[j].r - mean; v += df * df; }
      return Math.sqrt(v / Math.max(1, slice.length - 1)) * Math.sqrt(365) * 100;
    }
    var rv7 = annVol(rets.slice(-7));
    var rv20 = annVol(rets.slice(-20));
    var rvPrev = annVol(rets.slice(-30, -10));
    var rvDiff = (rv20 !== null && rvPrev !== null) ? (rv20 - rvPrev) : null;
    var regime = rv20 === null ? "Yetersiz veri" : (rv20 > 65 ? "Yüksek Volatilite" : (rv20 < 35 ? "Düşük / Sıkışma" : "Normal Rejim"));
    var trendTxt = rvDiff === null ? "—" : (rvDiff > 5 ? "Genişliyor (+" + rvDiff.toFixed(1) + " puan)" : (rvDiff < -5 ? "Daralıyor (" + rvDiff.toFixed(1) + " puan)" : "Yatay (" + (rvDiff >= 0 ? "+" : "") + rvDiff.toFixed(1) + ")"));

    // Sensitivity analysis: correlation of daily DVOL changes vs daily BTC/ETH returns
    var sensHtml = "";
    if (!cur) {
      sensHtml = "<div class='stx-nz-note'>Duyarlılık analizi Deribit DVOL gerektirir; " + B.pnEsc(sym) + " için opsiyon verisi yok.</div>";
    } else {
      var dv = dvolCache[cur];
      if (!dv || !dv.data || dv.data.length < 10) {
        sensHtml = "<div class='stx-nz-note'>" + cur + " DVOL geçmişi yükleniyor…</div>";
      } else {
        var dvByDay = {};
        dv.data.forEach(function (row) { dvByDay[Math.floor(row[0] / 86400000)] = row[4]; });
        var pairs = [];
        for (var m = 1; m < days.length; m++) {
          var dk = days[m], pk = days[m - 1];
          if (dvByDay[dk] != null && dvByDay[pk] != null && dayClose[pk] > 0) {
            pairs.push({ dp: (dayClose[dk] - dayClose[pk]) / dayClose[pk] * 100, dd: dvByDay[dk] - dvByDay[pk] });
          }
        }
        var recent = pairs.slice(-14);
        var corr = 0;
        if (recent.length >= 5) {
          var mx = 0, my = 0;
          recent.forEach(function (z) { mx += z.dp; my += z.dd; });
          mx /= recent.length; my /= recent.length;
          var sxy = 0, sx2 = 0, sy2 = 0;
          recent.forEach(function (z) { var dx = z.dp - mx, dy = z.dd - my; sxy += dx * dy; sx2 += dx * dx; sy2 += dy * dy; });
          corr = (sx2 > 0 && sy2 > 0) ? (sxy / Math.sqrt(sx2 * sy2)) : 0;
        }
        var sensLabel = corr <= -0.25 ? "Korkuya Duyarlı (Düşüşte DVOL sıçrıyor)" :
          (corr >= 0.25 ? "Yukarı FOMO / Call Hedging (Yükselişte DVOL artıyor)" : "Nötr / Çift Yönlü Duyarlılık");
        var pillCls = corr <= -0.25 ? "dn" : (corr >= 0.25 ? "up" : "mid");
        var lastDvol = dv.data[dv.data.length - 1][4];
        sensHtml =
          "<div class='stx-nz-kv'><span>" + cur + " DVOL (İma Edilen)</span><b>" + lastDvol.toFixed(1) + "%</b></div>" +
          "<div class='stx-nz-kv'><span>14g Fiyat–DVOL Korelasyonu</span><b>" + corr.toFixed(2) + " (n=" + recent.length + ")</b></div>" +
          "<div style='margin-top:6px'><span class='stx-nz-pill " + pillCls + "'>" + sensLabel + "</span></div>";
      }
    }

    card.body.innerHTML =
      "<div class='stx-nz-kv'><span>7g Yıllık Volatilite (RV7)</span><b>" + (rv7 !== null ? rv7.toFixed(1) + "%" : "—") + "</b></div>" +
      "<div class='stx-nz-kv'><span>20g Yıllık Volatilite (RV20)</span><b>" + (rv20 !== null ? rv20.toFixed(1) + "%" : "—") + "</b></div>" +
      "<div class='stx-nz-kv'><span>Rejim</span><b>" + regime + "</b></div>" +
      "<div class='stx-nz-kv'><span>Rejim Değişimi</span><b>" + trendTxt + "</b></div>" +
      sensHtml +
      "<div class='stx-nz-note'>Yaklaşık sürüm: Nihat'ın özel Pine formülleri kamuya açık olmadığı için yıllık gerçekleşen volatilite ve 14g DVOL korelasyonu kullanılır.</div>";
  }

  // ------------------------------------------------------------------ 9. Tape & Iceberg Card
  function renderTapeCard() {
    if (!nzCfg.tape_iceberg) return;
    var card = ensureCard("tape_iceberg", "Tape (Time & Sales) & Iceberg", 12, 250);
    card.el.classList.remove("hidden");
    var sym = B.getSymbol();
    var st = (tapeWs && tapeWs.readyState === 1) ? "Canlı" : "Bağlanıyor…";
    var minU = nzCfg.tapeMinUsd || 10000;

    var rowsHtml = tapeRows.slice(0, 35).map(function (r) {
      var ts = new Date(r.t).toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul", hour12: false });
      var cls = r.isIce ? "ice" : (r.isBuy ? "buy" : "sell");
      return "<div class='stx-nz-trow " + cls + "'><span>" + ts + "</span><span>" + (r.isIce ? "🧊 " : "") + B.fmtPrice(r.p) + "</span><span>" + r.q.toFixed(3) + "</span><span>" + B.fmtUsd(r.usd) + "</span></div>";
    }).join("") || "<div class='stx-nz-empty'>Canlı işlem akışı bekleniyor…</div>";

    var iceHtml = iceLevels.length
      ? "<div class='stx-nz-ice-box'><b>🧊 Olası Iceberg Seviyeleri (15sn tekrar):</b><br>" +
        iceLevels.slice(0, 4).map(function (z) {
          return (z.isBuy ? "Satıcı emilimi (Alışa karşı) " : "Alıcı emilimi (Satışa karşı) ") +
            "<b>" + B.fmtPrice(z.p) + "</b> · " + z.count + "× · " + B.fmtUsd(z.usd);
        }).join("<br>") + "</div>"
      : "";

    card.body.innerHTML =
      "<div class='stx-nz-tape-ctrl'><span><b>" + B.pnEsc(sym) + "</b> · " + st + "</span>" +
      "<label>Min: <select data-tape-min>" +
      "<option value='1000'" + (minU === 1000 ? " selected" : "") + ">$1K</option>" +
      "<option value='10000'" + (minU === 10000 ? " selected" : "") + ">$10K</option>" +
      "<option value='50000'" + (minU === 50000 ? " selected" : "") + ">$50K</option>" +
      "<option value='100000'" + (minU === 100000 ? " selected" : "") + ">$100K</option></select></label></div>" +
      "<div class='stx-nz-tape-list'>" + rowsHtml + "</div>" + iceHtml;

    var sel = card.body.querySelector("[data-tape-min]");
    if (sel) sel.addEventListener("change", function () { nzCfg.tapeMinUsd = Number(sel.value) || 10000; nzSave(); renderTapeCard(); });
  }

  // ------------------------------------------------------------------ Extra: Deribit Options Skew & Expiries Card
  function renderOptCard() {
    if (!nzCfg.opt_extra) return;
    var card = ensureCard("opt_extra", "Deribit Skew · Vanna/Charm · Net Drift (Yaklaşık)", 340, 10);
    card.el.classList.remove("hidden");
    var sym = B.getSymbol();
    var cur = deribitCurrency(sym);
    if (!cur) {
      card.body.innerHTML = "<div class='stx-nz-empty'>" + B.pnEsc(sym) + " için Deribit opsiyon zinciri yok (yalnızca BTC ve ETH).</div>";
      return;
    }
    var d = optCache[cur];
    if (!d) { fetchOptionsSummary(cur); card.body.innerHTML = "<div class='stx-nz-empty'>Deribit " + cur + " opsiyon zinciri yükleniyor…</div>"; return; }
    if (d.err) { card.body.innerHTML = "<div class='stx-nz-empty'>Hata: " + B.pnEsc(d.err) + "</div>"; return; }

    var skewTxt = d.skew !== null ? ((d.skew >= 0 ? "+" : "") + d.skew.toFixed(1) + "% (" + (d.skew > 2 ? "Put Pahalı / Korku" : (d.skew < -2 ? "Call Pahalı / İyimser" : "Dengeli")) + ")") : "—";
    var expHtml = (d.topExps || []).map(function (e) {
      var pc = e.callOi > 0 ? (e.putOi / e.callOi).toFixed(2) : "—";
      return "<div class='stx-nz-kv'><span>" + e.exp + "</span><b>C:" + Math.round(e.callOi) + " · P:" + Math.round(e.putOi) + " (P/C " + pc + ")</b></div>";
    }).join("");
    var unuHtml = (d.unusual || []).slice(0, 4).map(function (u) {
      return "<div class='stx-nz-kv'><span>" + u.name + "</span><b>Hac:" + u.vol.toFixed(0) + " · IV:" + u.iv.toFixed(0) + "%</b></div>";
    }).join("");

    var dr = driftCache[cur];
    if (!dr || Date.now() - dr.ts > 120000) fetchNetDrift(cur);
    function fm(v) { var a = Math.abs(v); var t = a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : (a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : (a >= 1e3 ? (a / 1e3).toFixed(1) + "K" : a.toFixed(0))); return (v < 0 ? "−" : "") + t; }
    var driftHtml = "";
    if (dr && !dr.err && dr.n) {
      var net = dr.bull - dr.bear;
      var hrs = dr.oldest ? ((Date.now() - dr.oldest) / 3600000).toFixed(1) : "?";
      driftHtml = "<div class='stx-nz-sec'>Net Drift (son " + dr.n + " opsiyon işlemi, ~" + hrs + " saat)</div>" +
        "<div class='stx-nz-kv'><span>Boğa yönlü / Ayı yönlü</span><b>$" + fm(dr.bull) + " / $" + fm(dr.bear) + "</b></div>" +
        "<div class='stx-nz-kv'><span>Net</span><b style='color:" + (net >= 0 ? "#34d399" : "#fb7185") + "'>" + (net >= 0 ? "+" : "") + "$" + fm(net) + "</b></div>";
    } else driftHtml = "<div class='stx-nz-note'>Net drift " + (dr && dr.err ? "alınamadı" : "yükleniyor…") + "</div>";
    var greekHtml = "<div class='stx-nz-sec'>Vanna / Charm (Black-Scholes, yaklaşık)</div>" +
      "<div class='stx-nz-kv'><span>Net Vanna (1 vol puanı başına)</span><b>$" + fm(d.vanna || 0) + "</b></div>" +
      "<div class='stx-nz-kv'><span>Net Charm (1 gün başına delta)</span><b>" + fm(d.charm || 0) + " " + cur + "</b></div>";
    card.body.innerHTML =
      "<div class='stx-nz-kv'><span>OTM Put IV / Call IV</span><b>" + (d.putIv ? d.putIv.toFixed(1) + "%" : "—") + " / " + (d.callIv ? d.callIv.toFixed(1) + "%" : "—") + "</b></div>" +
      "<div class='stx-nz-kv'><span>IV Skew (Put − Call)</span><b>" + skewTxt + "</b></div>" +
      greekHtml + driftHtml +
      "<div class='stx-nz-sec'>En Yoğun Vade Günleri (OI)</div>" + expHtml +
      "<div class='stx-nz-sec'>Yüksek Hacimli Kontratlar (24s)</div>" + (unuHtml || "<div class='stx-nz-note'>Yüksek hacimli tekil kontrat yok.</div>") +
      "<div class='stx-nz-note'>Yaklaşık: Vanna/Charm GEX ile aynı dealer varsayımını kullanır (call +, put −). Net drift işlem yönünden türetilir. GEX, Call/Put Wall ve Gamma Flip üst çubuktaki GEX aracındadır.</div>";
  }

  // Net drift (approx): last public Deribit option trades. Bullish = call buys + put sells; bearish = call sells + put buys.
  var driftCache = {};
  async function fetchNetDrift(cur) {
    if (!cur) return null;
    var hit = driftCache[cur];
    if (hit && Date.now() - hit.ts < 120000) return hit;
    try {
      var r = await fetch("https://www.deribit.com/api/v2/public/get_last_trades_by_currency?currency=" + cur + "&kind=option&count=1000&sorting=desc");
      if (!r.ok) throw new Error("HTTP " + r.status);
      var j = await r.json();
      var tr = (j && j.result && j.result.trades) || [];
      var bull = 0, bear = 0, n = 0, oldest = null;
      tr.forEach(function (t) {
        var cp = String(t.instrument_name || "").slice(-1);
        var usd = (Number(t.amount) || 0) * (Number(t.index_price) || 0);
        var buy = t.direction === "buy";
        var isBull = (cp === "C" && buy) || (cp === "P" && !buy);
        if (isBull) bull += usd; else bear += usd;
        n++;
        if (oldest == null || t.timestamp < oldest) oldest = t.timestamp;
      });
      driftCache[cur] = { ts: Date.now(), bull: bull, bear: bear, n: n, oldest: oldest, err: null };
    } catch (e) {
      driftCache[cur] = { ts: Date.now(), err: String(e && e.message || e) };
    }
    if (nzCfg.opt_extra) renderOptCard();
    return driftCache[cur];
  }

  // ------------------------------------------------------------------ Chart Canvas Overlays
  function drawOverlays() {
    if (!nzCanvas) return;
    var chartEl = document.getElementById("chart");
    if (!chartEl) return;
    var anyOverlay = nzCfg.econ_cal || nzCfg.gm0930 || nzCfg.sessions || nzCfg.dev_profile || nzCfg.htf_vwap || nzCfg.composite || nzCfg.anchored || nzCfg.tpo || nzCfg.auction || nzCfg.aggr_shift || nzCfg.imb_vwap || (nzCfg.tape_iceberg && iceLevels.length > 0);
    if (!anyOverlay) {
      if (nzCanvas.width) { nzCanvas.getContext("2d").clearRect(0, 0, nzCanvas.width, nzCanvas.height); nzCanvas.width = 0; }
      return;
    }
    var o = B.of(), c = B.getCandles();
    if (!o || !o.chart || !o.candleSeries || !c) return;
    var sc = B.syncCanvas(nzCanvas, chartEl);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var ts = o.chart.timeScale(), series = o.candleSeries;
    var rightEdge = w - 64;

    // 7. Economic Calendar (Official BLS CPI/PPI & Fed FOMC)
    if (nzCfg.econ_cal) {
      var tFirst = c.t[0], tLast = c.t[c.t.length - 1] + 86400 * 30;
      ctx.save();
      for (var e = 0; e < ECON_EVENTS.length; e++) {
        var ev = ECON_EVENTS[e];
        if (ev.t < tFirst - 86400 || ev.t > tLast) continue;
        // Find nearest candle x or timeToCoordinate
        var x = ts.timeToCoordinate(ev.t);
        if (x == null) {
          // Snap to nearest candle within 1 bar
          var idx = nearestCandleIdx(c.t, ev.t);
          if (idx >= 0 && Math.abs(c.t[idx] - ev.t) <= 86400) x = ts.timeToCoordinate(c.t[idx]);
        }
        if (x == null || x < 4 || x > rightEdge - 4) continue;
        ctx.strokeStyle = B.hexToRgba(ev.col, 0.72);
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, 22); ctx.lineTo(Math.round(x) + 0.5, h - 22); ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = "700 9.5px Inter,sans-serif";
        var tw = ctx.measureText(ev.kind).width;
        ctx.fillStyle = ev.col;
        ctx.fillRect(x - tw / 2 - 4, 4, tw + 8, 15);
        ctx.fillStyle = "#0b0e13";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(ev.kind, x, 11.5);
      }
      ctx.restore();
    }

    // 8. 09:30 NY Generative Model (Visual BTC Adaptation + 09:30-10:00 Momentum Window)
    if (nzCfg.gm0930) drawGm0930(ctx, c, ts, series, w, h, rightEdge);

    // Extra: Session Profiles (Asia, London, NY + Initial Balance)
    if (nzCfg.sessions) drawSessionProfiles(ctx, c, ts, series, w, h, rightEdge);

    // Extra: Developing POC/VAH/VAL, Profile Shape, Single Prints & Unfinished Auction
    if (nzCfg.dev_profile) drawDevelopingProfile(ctx, c, ts, series, w, h, rightEdge);

    // Extra: Weekly & Monthly VWAP
    if (nzCfg.htf_vwap) drawHtfVwap(ctx, c, ts, series, w, h, rightEdge);
    if (nzCfg.composite) drawComposite(ctx, c, ts, series, rightEdge);
    if (nzCfg.anchored) drawAnchored(ctx, c, ts, series, rightEdge);
    if (nzCfg.tpo) drawTpo(ctx, c, ts, series, rightEdge);
    if (nzCfg.auction) drawAuction(ctx, c, ts, series, rightEdge, h);
    if (nzCfg.aggr_shift) drawAggrShift(ctx, c, ts, series);
    if (nzCfg.imb_vwap) drawImbVwap(ctx, c, ts, series);

    // 9. Iceberg markers on chart
    if (nzCfg.tape_iceberg && iceLevels.length) {
      ctx.save();
      for (var ic = 0; ic < Math.min(5, iceLevels.length); ic++) {
        var il = iceLevels[ic];
        var y = series.priceToCoordinate(il.p);
        if (y == null || y < 8 || y > h - 16) continue;
        ctx.strokeStyle = "rgba(56,189,248,0.8)";
        ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(rightEdge - 140, Math.round(y) + 0.5); ctx.lineTo(rightEdge, Math.round(y) + 0.5); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#38bdf8";
        ctx.font = "700 9.5px Inter,sans-serif";
        ctx.fillText("🧊 ICE " + B.fmtUsd(il.usd), rightEdge - 138, y - 4);
      }
      ctx.restore();
    }
  }

  function nearestCandleIdx(tsArr, target) {
    var lo = 0, hi = tsArr.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (tsArr[mid] < target) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function drawGm0930(ctx, c, ts, series, w, h, rightEdge) {
    var n = c.t.length;
    if (n < 5) return;
    var dt = Math.max(60, c.t[n - 1] - c.t[n - 2]);
    // Collect distinct NY days visible on chart
    var byNyDay = {};
    for (var i = 0; i < n; i++) {
      var x = ts.timeToCoordinate(c.t[i]);
      if (x == null || x < -40 || x > rightEdge + 40) continue;
      var np = tzParts(c.t[i], nyFmt);
      if (np.minOfDay >= 570 && np.minOfDay <= 615) { // 09:30 to 10:15 NY
        if (!byNyDay[np.ymd]) byNyDay[np.ymd] = [];
        byNyDay[np.ymd].push({ i: i, t: c.t[i], min: np.minOfDay, o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i] });
      }
    }
    ctx.save();
    if (dt > 900) {
      ctx.fillStyle = "rgba(13,18,28,0.85)";
      ctx.fillRect(10, 26, 295, 20);
      ctx.fillStyle = "#facc15";
      ctx.font = "600 10px Inter,sans-serif";
      ctx.fillText("09:30 GM: En iyi görünüm için 1m–5m zaman dilimine geçin.", 16, 39);
    }
    Object.keys(byNyDay).forEach(function (ymd) {
      var bars = byNyDay[ymd];
      if (!bars.length) return;
      var x0 = ts.timeToCoordinate(bars[0].t);
      if (x0 == null) return;
      // 09:30-10:00 NY momentum window shading
      var winEnd = bars[bars.length - 1];
      for (var wj = 0; wj < bars.length; wj++) if (bars[wj].min <= 600) winEnd = bars[wj];
      var xEnd = ts.timeToCoordinate(winEnd.t);
      if (xEnd != null && xEnd > x0) {
        ctx.fillStyle = "rgba(250,204,21,0.05)";
        ctx.fillRect(x0, 20, xEnd - x0, h - 42);
      }
      // 09:30 NY vertical open line
      ctx.strokeStyle = "rgba(250,204,21,0.75)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x0, 20); ctx.lineTo(x0, h - 22); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#facc15";
      ctx.font = "700 9.5px Inter,sans-serif";
      ctx.fillText("09:30 NY", x0 + 3, 32);

      if (bars.length < 3 || dt > 300) return;
      // Generate (G): first directional sequence breaking 09:30 body
      var b0 = bars[0];
      var bodyHi = Math.max(b0.o, b0.c), bodyLo = Math.min(b0.o, b0.c);
      var dir = 0; // +1 up, -1 down
      for (var k = 1; k < Math.min(bars.length, 6); k++) {
        if (bars[k].h > bodyHi && bars[k].l >= bodyLo) { dir = 1; break; }
        if (bars[k].l < bodyLo && bars[k].h <= bodyHi) { dir = -1; break; }
        if (bars[k].c !== bars[k].o) { dir = bars[k].c > bars[k].o ? 1 : -1; break; }
      }
      if (!dir) return;
      var gEndIdx = 1, gExt = dir > 0 ? b0.h : b0.l;
      for (var g = 1; g < Math.min(bars.length, 8); g++) {
        if (dir > 0) {
          if (bars[g].h >= gExt) { gExt = bars[g].h; gEndIdx = g; }
          else if (bars[g].c < bars[g].o) break;
        } else {
          if (bars[g].l <= gExt) { gExt = bars[g].l; gEndIdx = g; }
          else if (bars[g].c > bars[g].o) break;
        }
      }
      // Manipulation (M): 2-10 min counter-move after Generate
      var mStartIdx = gEndIdx;
      var mEndIdx = mStartIdx;
      var mExt = dir > 0 ? bars[mStartIdx].l : bars[mStartIdx].h;
      for (var m = mStartIdx + 1; m < bars.length; m++) {
        var mins = (bars[m].t - bars[mStartIdx].t) / 60;
        if (mins > 10) break;
        if (dir > 0) {
          if (bars[m].l <= mExt) { mExt = bars[m].l; mEndIdx = m; }
        } else {
          if (bars[m].h >= mExt) { mExt = bars[m].h; mEndIdx = m; }
        }
      }

      // Draw Generate box & Target line (Generate extreme)
      var xg1 = ts.timeToCoordinate(bars[gEndIdx].t);
      var yExt = series.priceToCoordinate(gExt);
      var yOpen = series.priceToCoordinate(b0.o);
      if (xg1 != null && yExt != null && yOpen != null) {
        ctx.fillStyle = "rgba(56,189,248,0.16)";
        ctx.fillRect(x0, Math.min(yOpen, yExt), Math.max(8, xg1 - x0), Math.max(6, Math.abs(yExt - yOpen)));
        ctx.fillStyle = "#38bdf8";
        ctx.fillText("G", x0 + 3, Math.min(yOpen, yExt) + 10);
        // Generate Extreme Target line
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 3]);
        var xTargetEnd = Math.min(rightEdge, (xEnd || xg1 + 120) + 80);
        ctx.beginPath(); ctx.moveTo(xg1, yExt); ctx.lineTo(xTargetEnd, yExt); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillText("G Hedef " + B.fmtPrice(gExt), xg1 + 4, yExt - 4);
      }
      // Draw Manipulation box if >= 2 min
      if (mEndIdx > mStartIdx && (bars[mEndIdx].t - bars[mStartIdx].t) >= 120) {
        var xm1 = ts.timeToCoordinate(bars[mEndIdx].t);
        var ymExt = series.priceToCoordinate(mExt);
        if (xg1 != null && xm1 != null && yExt != null && ymExt != null) {
          ctx.fillStyle = "rgba(244,63,94,0.16)";
          ctx.fillRect(xg1, Math.min(yExt, ymExt), Math.max(8, xm1 - xg1), Math.max(6, Math.abs(ymExt - yExt)));
          ctx.fillStyle = "#fb7185";
          ctx.fillText("M (" + Math.round((bars[mEndIdx].t - bars[mStartIdx].t) / 60) + "dk)", xg1 + 3, Math.max(yExt, ymExt) - 4);
        }
      }
    });
    ctx.restore();
  }

  // Extra: DST-aware Session Profiles (Asia, London, NY + Initial Balance)
  function drawSessionProfiles(ctx, c, ts, series, w, h, rightEdge) {
    var n = c.t.length;
    if (n < 10) return;
    // Group last 2 days of candles into Asia (00-08 UTC), London (08-16:30 Lon), NY (09:30-16:00 NY)
    var sessMap = {};
    var lastT = c.t[n - 1];
    var cutoff = lastT - 3 * 86400;
    for (var i = 0; i < n; i++) {
      if (c.t[i] < cutoff) continue;
      var dUtc = new Date(c.t[i] * 1000);
      var utcYmd = dUtc.toISOString().slice(0, 10);
      var uH = dUtc.getUTCHours();
      var lon = tzParts(c.t[i], lonFmt);
      var ny = tzParts(c.t[i], nyFmt);
      function push(key, label, col) {
        if (!sessMap[key]) sessMap[key] = { label: label, col: col, bars: [] };
        sessMap[key].bars.push({ t: c.t[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] });
      }
      if (uH >= 0 && uH < 8) push("A|" + utcYmd, "Asya", "#38bdf8");
      if (lon.minOfDay >= 480 && lon.minOfDay < 990) push("L|" + lon.ymd, "Londra", "#a855f7");
      if (ny.minOfDay >= 570 && ny.minOfDay < 960) push("N|" + ny.ymd, "NY", "#f59e0b");
    }

    ctx.save();
    Object.keys(sessMap).forEach(function (k) {
      var s = sessMap[k];
      if (s.bars.length < 3) return;
      var x0 = ts.timeToCoordinate(s.bars[0].t);
      var x1 = ts.timeToCoordinate(s.bars[s.bars.length - 1].t);
      if (x0 == null && x1 == null) return;
      var xl = Math.max(0, x0 == null ? 0 : x0);
      var xr = Math.min(rightEdge, x1 == null ? rightEdge : x1);
      if (xr - xl < 14) return;
      var prof = quickProfile(s.bars, 24);
      if (!prof) return;
      var yVah = series.priceToCoordinate(prof.vah);
      var yVal = series.priceToCoordinate(prof.val);
      var yPoc = series.priceToCoordinate(prof.poc);
      if (yVah != null && yVal != null) {
        ctx.fillStyle = B.hexToRgba(s.col, 0.07);
        ctx.fillRect(xl, Math.min(yVah, yVal), xr - xl, Math.abs(yVal - yVah));
      }
      if (yPoc != null) {
        ctx.strokeStyle = s.col; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(xl, yPoc); ctx.lineTo(xr, yPoc); ctx.stroke();
        ctx.fillStyle = s.col; ctx.font = "700 9px Inter,sans-serif";
        ctx.fillText(s.label + " POC", xl + 3, yPoc - 3);
      }
      // Initial Balance (first 60 min of session)
      var ibEnd = s.bars[0].t + 3600;
      var ibHi = -Infinity, ibLo = Infinity;
      for (var bi = 0; bi < s.bars.length && s.bars[bi].t <= ibEnd; bi++) {
        if (s.bars[bi].h > ibHi) ibHi = s.bars[bi].h;
        if (s.bars[bi].l < ibLo) ibLo = s.bars[bi].l;
      }
      var yIbH = series.priceToCoordinate(ibHi), yIbL = series.priceToCoordinate(ibLo);
      ctx.strokeStyle = B.hexToRgba(s.col, 0.55); ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
      if (yIbH != null) { ctx.beginPath(); ctx.moveTo(xl, yIbH); ctx.lineTo(xr, yIbH); ctx.stroke(); }
      if (yIbL != null) { ctx.beginPath(); ctx.moveTo(xl, yIbL); ctx.lineTo(xr, yIbL); ctx.stroke(); }
      ctx.setLineDash([]);
    });
    ctx.restore();
  }

  function quickProfile(bars, nb) {
    var lo = Infinity, hi = -Infinity, tot = 0;
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].l < lo) lo = bars[i].l;
      if (bars[i].h > hi) hi = bars[i].h;
      tot += bars[i].v || 0;
    }
    if (!(hi > lo) || !(tot > 0)) return null;
    var step = (hi - lo) / nb;
    var bins = new Float64Array(nb);
    for (var j = 0; j < bars.length; j++) {
      var i0 = Math.max(0, Math.min(nb - 1, Math.floor((bars[j].l - lo) / step)));
      var i1 = Math.max(0, Math.min(nb - 1, Math.floor((bars[j].h - lo) / step)));
      var per = (bars[j].v || 0) / (i1 - i0 + 1);
      for (var k = i0; k <= i1; k++) bins[k] += per;
    }
    var pocI = 0, mx = -1;
    for (var a = 0; a < nb; a++) if (bins[a] > mx) { mx = bins[a]; pocI = a; }
    var va = bins[pocI], tgt = tot * 0.7, up = pocI, dn = pocI;
    while (va < tgt && (up < nb - 1 || dn > 0)) {
      var vu = up < nb - 1 ? bins[up + 1] : -1, vd = dn > 0 ? bins[dn - 1] : -1;
      if (vu >= vd && up < nb - 1) { up++; va += bins[up]; } else if (dn > 0) { dn--; va += bins[dn]; } else break;
    }
    return { lo: lo, hi: hi, step: step, bins: bins, poc: lo + (pocI + 0.5) * step, vah: lo + (up + 1) * step, val: lo + dn * step, pocI: pocI, nb: nb };
  }

  // Extra: Developing POC/VAH/VAL, Profile Shape, Single Prints & Unfinished Auction
  function drawDevelopingProfile(ctx, c, ts, series, w, h, rightEdge) {
    var n = c.t.length;
    if (n < 12) return;
    var todayUtc = Math.floor(c.t[n - 1] / 86400);
    var dayBars = [];
    for (var i = 0; i < n; i++) {
      if (Math.floor(c.t[i] / 86400) === todayUtc) dayBars.push({ t: c.t[i], o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] });
    }
    if (dayBars.length < 4) return;

    // Developing curves (sample up to 60 points for speed)
    var stride = Math.max(1, Math.floor(dayBars.length / 60));
    var ptsPoc = [], ptsVah = [], ptsVal = [];
    for (var k = 2; k < dayBars.length; k += stride) {
      var pr = quickProfile(dayBars.slice(0, k + 1), 24);
      var x = ts.timeToCoordinate(dayBars[k].t);
      if (!pr || x == null) continue;
      ptsPoc.push([x, series.priceToCoordinate(pr.poc)]);
      ptsVah.push([x, series.priceToCoordinate(pr.vah)]);
      ptsVal.push([x, series.priceToCoordinate(pr.val)]);
    }
    var full = quickProfile(dayBars, 30);
    if (!full) return;

    ctx.save();
    function poly(pts, col, dash) {
      ctx.beginPath();
      if (dash) ctx.setLineDash(dash); else ctx.setLineDash([]);
      ctx.strokeStyle = col; ctx.lineWidth = 1.3;
      var started = false;
      for (var i = 0; i < pts.length; i++) {
        if (pts[i][1] == null) continue;
        if (!started) { ctx.moveTo(pts[i][0], pts[i][1]); started = true; } else ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.stroke();
    }
    poly(ptsPoc, "#facc15", null);
    poly(ptsVah, "rgba(244,114,182,0.7)", [3, 3]);
    poly(ptsVal, "rgba(52,211,153,0.7)", [3, 3]);
    ctx.setLineDash([]);

    // Classify Profile Shape (D, P, b, Double Distribution, Trend)
    var pocPos = (full.poc - full.lo) / Math.max(full.hi - full.lo, 1e-9);
    var peaks = 0, avgB = 0;
    for (var b = 0; b < full.nb; b++) avgB += full.bins[b];
    avgB /= full.nb;
    var singlePrints = [];
    for (var b2 = 2; b2 < full.nb - 2; b2++) {
      if (full.bins[b2] > full.bins[b2 - 1] && full.bins[b2] >= full.bins[b2 + 1] && full.bins[b2] > avgB * 1.4) peaks++;
      if (full.bins[b2] > 0 && full.bins[b2] < avgB * 0.25) {
        singlePrints.push({ lo: full.lo + b2 * full.step, hi: full.lo + (b2 + 1) * full.step });
      }
    }
    var shape = "D-Denge";
    if (peaks >= 2 && singlePrints.length >= 2) shape = "Çift Dağılım";
    else if (singlePrints.length >= 5) shape = "Trend Günü";
    else if (pocPos > 0.66) shape = "P-Profili (Üst Dağılım)";
    else if (pocPos < 0.34) shape = "b-Profili (Alt Dağılım)";

    // Unfinished auction check: top or bottom bar tested >= 2 times with near-equal extremes
    var tol = (full.hi - full.lo) * 0.008;
    var hiTouches = 0, loTouches = 0;
    for (var t2 = 0; t2 < dayBars.length; t2++) {
      if (Math.abs(dayBars[t2].h - full.hi) <= tol) hiTouches++;
      if (Math.abs(dayBars[t2].l - full.lo) <= tol) loTouches++;
    }
    var unfin = [];
    if (hiTouches >= 2) unfin.push("Üst Unfinished (" + B.fmtPrice(full.hi) + ")");
    if (loTouches >= 2) unfin.push("Alt Unfinished (" + B.fmtPrice(full.lo) + ")");

    // Draw Single Print bands (up to 4)
    singlePrints.slice(0, 4).forEach(function (sp) {
      var y1 = series.priceToCoordinate(sp.hi), y2 = series.priceToCoordinate(sp.lo);
      if (y1 == null || y2 == null) return;
      ctx.fillStyle = "rgba(20,184,166,0.16)";
      ctx.fillRect(rightEdge - 110, Math.min(y1, y2), 110, Math.max(4, Math.abs(y2 - y1)));
      ctx.fillStyle = "#2dd4bf"; ctx.font = "700 8.5px Inter,sans-serif";
      ctx.fillText("SP", rightEdge - 106, (y1 + y2) / 2 + 3);
    });

    // Compact badge top-left
    var lastC = dayBars[dayBars.length - 1].c;
    var ar = lastC > full.vah ? "VA Üstü (Kabul/Kopuş)" : (lastC < full.val ? "VA Altı (Kabul/Kopuş)" : "VA İçi (Denge)");
    var txt = "Profil: " + shape + " · " + ar + (unfin.length ? (" · " + unfin.join(", ")) : "");
    ctx.font = "600 10px Inter,sans-serif";
    var tw = ctx.measureText(txt).width;
    ctx.fillStyle = "rgba(13,18,28,0.86)";
    ctx.fillRect(10, 6, tw + 14, 18);
    ctx.fillStyle = "#2dd4bf";
    ctx.fillText(txt, 17, 18);
    ctx.restore();
  }

  // Extra: Weekly & Monthly VWAP
  function drawHtfVwap(ctx, c, ts, series, w, h, rightEdge) {
    var n = c.t.length;
    if (n < 5) return;
    var wSumPV = 0, wSumV = 0, curWeek = -1;
    var mSumPV = 0, mSumV = 0, curMonth = "";
    var wPts = [], mPts = [];
    for (var i = 0; i < n; i++) {
      var d = new Date(c.t[i] * 1000);
      var dow = (d.getUTCDay() + 6) % 7; // Mon=0
      var wkStart = Math.floor(c.t[i] / 86400) - dow;
      var moKey = d.getUTCFullYear() + "-" + d.getUTCMonth();
      if (wkStart !== curWeek) { curWeek = wkStart; wSumPV = 0; wSumV = 0; }
      if (moKey !== curMonth) { curMonth = moKey; mSumPV = 0; mSumV = 0; }
      var typ = (c.h[i] + c.l[i] + c.c[i]) / 3;
      var v = c.v[i] || 0;
      wSumPV += typ * v; wSumV += v;
      mSumPV += typ * v; mSumV += v;
      var x = ts.timeToCoordinate(c.t[i]);
      if (x != null && x >= -10 && x <= rightEdge + 10) {
        if (wSumV > 0) wPts.push([x, series.priceToCoordinate(wSumPV / wSumV), wSumPV / wSumV]);
        if (mSumV > 0) mPts.push([x, series.priceToCoordinate(mSumPV / mSumV), mSumPV / mSumV]);
      }
    }
    ctx.save();
    function drawLine(pts, col, lbl) {
      if (pts.length < 2) return;
      ctx.beginPath(); ctx.strokeStyle = col; ctx.lineWidth = 1.5;
      var st = false;
      for (var i = 0; i < pts.length; i++) {
        if (pts[i][1] == null) continue;
        if (!st) { ctx.moveTo(pts[i][0], pts[i][1]); st = true; } else ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.stroke();
      var last = pts[pts.length - 1];
      if (last && last[1] != null) {
        ctx.fillStyle = col; ctx.font = "700 9.5px Inter,sans-serif";
        ctx.fillText(lbl + " " + B.fmtPrice(last[2]), Math.min(rightEdge - 90, last[0] + 4), last[1] - 4);
      }
    }
    drawLine(wPts, "#e879f9", "W-VWAP");
    drawLine(mPts, "#38bdf8", "M-VWAP");
    ctx.restore();
  }


  // ================================================================== v2 additions
  function nzEsc(x) { return B.pnEsc(String(x)); }

  // ---------- Anchored profile: click a candle to anchor ----------
  var anchorT = null;
  var anchorArm = false;
  function setupAnchorClick() {
    var chartEl = document.getElementById("chart");
    if (!chartEl || chartEl.dataset.nzAnchor) return;
    chartEl.dataset.nzAnchor = "1";
    chartEl.addEventListener("click", function (ev) {
      if (!nzCfg.anchored || !anchorArm) return;
      var o = B.of(); if (!o || !o.chart) return;
      var rect = chartEl.getBoundingClientRect();
      var t = o.chart.timeScale().coordinateToTime(ev.clientX - rect.left);
      if (typeof t === "number") { anchorT = t; anchorArm = false; chartEl.style.cursor = ""; drawOverlays(); }
    }, true);
  }

  function profileOf(bars, nb) { return quickProfile(bars, nb || 40); }

  function drawProfileRight(ctx, series, prof, rightEdge, col, label, maxW) {
    if (!prof) return;
    var mx = 0;
    for (var i = 0; i < prof.nb; i++) if (prof.bins[i] > mx) mx = prof.bins[i];
    if (!(mx > 0)) return;
    for (var j = 0; j < prof.nb; j++) {
      var y1 = series.priceToCoordinate(prof.lo + (j + 1) * prof.step);
      var y2 = series.priceToCoordinate(prof.lo + j * prof.step);
      if (y1 == null || y2 == null) continue;
      var bw = (prof.bins[j] / mx) * maxW;
      var inVa = (prof.lo + (j + 0.5) * prof.step) <= prof.vah && (prof.lo + (j + 0.5) * prof.step) >= prof.val;
      ctx.fillStyle = B.hexToRgba(col, inVa ? 0.42 : 0.2);
      ctx.fillRect(rightEdge - bw, Math.min(y1, y2), bw, Math.max(1, Math.abs(y2 - y1) - 0.5));
    }
    var yp = series.priceToCoordinate(prof.poc);
    if (yp != null) {
      ctx.fillStyle = col; ctx.font = "700 9.5px Inter,sans-serif";
      ctx.fillText(label + " POC " + B.fmtPrice(prof.poc), rightEdge - maxW, yp - 3);
    }
  }

  function drawComposite(ctx, c, ts, series, rightEdge) {
    var n = c.t.length;
    var lastDay = Math.floor(c.t[n - 1] / 86400);
    var bars = [];
    for (var i = 0; i < n; i++) {
      var d = Math.floor(c.t[i] / 86400);
      if (d < lastDay && d >= lastDay - 5) bars.push({ h: c.h[i], l: c.l[i], v: c.v[i] });
    }
    if (bars.length < 10) return;
    var prof = profileOf(bars, 48);
    ctx.save();
    drawProfileRight(ctx, series, prof, rightEdge - 4, "#a3e635", "Kompozit 5g", 120);
    if (prof) {
      [prof.vah, prof.val].forEach(function (pp) {
        var y = series.priceToCoordinate(pp);
        if (y == null) return;
        ctx.strokeStyle = "rgba(163,230,53,0.6)"; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(rightEdge - 120, y); ctx.lineTo(rightEdge, y); ctx.stroke();
      });
    }
    ctx.restore();
  }

  function drawAnchored(ctx, c, ts, series, rightEdge) {
    ctx.save();
    if (anchorT == null) {
      ctx.font = "600 10px Inter,sans-serif";
      var txt = anchorArm ? "Çapalı profil: başlangıç mumuna tıkla" : "Çapalı profil: menüden 'Çapa seç' ile başlangıç seç";
      ctx.fillStyle = "rgba(13,18,28,0.85)"; ctx.fillRect(10, 28, ctx.measureText(txt).width + 14, 18);
      ctx.fillStyle = "#fbbf24"; ctx.fillText(txt, 17, 40);
      ctx.restore(); return;
    }
    var bars = [], i0 = -1;
    for (var i = 0; i < c.t.length; i++) {
      if (c.t[i] >= anchorT) { if (i0 < 0) i0 = i; bars.push({ h: c.h[i], l: c.l[i], v: c.v[i] }); }
    }
    if (bars.length < 2) { ctx.restore(); return; }
    var x = ts.timeToCoordinate(c.t[i0]);
    if (x != null) {
      ctx.strokeStyle = "rgba(251,191,36,0.8)"; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x, 20); ctx.lineTo(x, 1e4); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#fbbf24"; ctx.font = "700 9.5px Inter,sans-serif"; ctx.fillText("Çapa", x + 3, 56);
    }
    drawProfileRight(ctx, series, profileOf(bars, 48), rightEdge - 130, "#fbbf24", "Çapalı", 110);
    ctx.restore();
  }

  // ---------- TPO (30-minute brackets) ----------
  function drawTpo(ctx, c, ts, series, rightEdge) {
    var n = c.t.length;
    var dt = n > 2 ? c.t[1] - c.t[0] : 60;
    if (dt > 1800) return;
    var days = {};
    var order = [];
    for (var i = 0; i < n; i++) {
      var d = Math.floor(c.t[i] / 86400);
      if (!days[d]) { days[d] = []; order.push(d); }
      days[d].push(i);
    }
    var show = order.slice(-3);
    var letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuv";
    ctx.save();
    show.forEach(function (d) {
      var idx = days[d];
      var lo = Infinity, hi = -Infinity;
      idx.forEach(function (i) { if (c.l[i] < lo) lo = c.l[i]; if (c.h[i] > hi) hi = c.h[i]; });
      if (!(hi > lo)) return;
      var rows = 40, step = (hi - lo) / rows;
      var cnt = new Array(rows).fill(0);
      var lettersByRow = new Array(rows).fill(null).map(function () { return []; });
      var brackets = {};
      idx.forEach(function (i) {
        var b = Math.floor((c.t[i] % 86400) / 1800);
        var r0 = Math.max(0, Math.min(rows - 1, Math.floor((c.l[i] - lo) / step)));
        var r1 = Math.max(0, Math.min(rows - 1, Math.floor((c.h[i] - lo) / step)));
        for (var r = r0; r <= r1; r++) {
          if (lettersByRow[r].indexOf(b) < 0) { lettersByRow[r].push(b); cnt[r]++; }
        }
        brackets[b] = 1;
      });
      var pocR = 0;
      for (var r = 1; r < rows; r++) if (cnt[r] > cnt[pocR]) pocR = r;
      var total = cnt.reduce(function (a, b) { return a + b; }, 0);
      var up = pocR, dn = pocR, acc = cnt[pocR];
      while (acc < total * 0.7 && (up < rows - 1 || dn > 0)) {
        var vu = up < rows - 1 ? cnt[up + 1] : -1, vd = dn > 0 ? cnt[dn - 1] : -1;
        if (vu >= vd && up < rows - 1) { up++; acc += cnt[up]; } else if (dn > 0) { dn--; acc += cnt[dn]; } else break;
      }
      var x0 = ts.timeToCoordinate(c.t[idx[0]]);
      if (x0 == null) return;
      ctx.font = "600 7.5px ui-monospace,monospace";
      var cw = 5.2;
      for (var rr = 0; rr < rows; rr++) {
        var yA = series.priceToCoordinate(lo + (rr + 1) * step), yB = series.priceToCoordinate(lo + rr * step);
        if (yA == null || yB == null) continue;
        var y = (yA + yB) / 2 + 2.5;
        var inVa = rr >= dn && rr <= up;
        lettersByRow[rr].forEach(function (b, k) {
          ctx.fillStyle = rr === pocR ? "#facc15" : (inVa ? "rgba(165,180,252,0.95)" : "rgba(129,140,248,0.55)");
          ctx.fillText(letters[b] || "·", x0 + k * cw, y);
        });
      }
    });
    ctx.restore();
  }

  // ---------- Auction context: day type, value migration, failed & finished auction ----------
  function dayStats(c, d) {
    var idx = [];
    for (var i = 0; i < c.t.length; i++) if (Math.floor(c.t[i] / 86400) === d) idx.push(i);
    if (idx.length < 6) return null;
    var bars = idx.map(function (i) { return { t: c.t[i], o: c.o[i], h: c.h[i], l: c.l[i], c: c.c[i], v: c.v[i] }; });
    var prof = quickProfile(bars, 30);
    if (!prof) return null;
    var hi = -Infinity, lo = Infinity;
    bars.forEach(function (b) { if (b.h > hi) hi = b.h; if (b.l < lo) lo = b.l; });
    // initial balance: first 60 minutes
    var ibH = -Infinity, ibL = Infinity;
    bars.forEach(function (b) { if (b.t < bars[0].t + 3600 || b.t < d * 86400 + 3600) { if (b.h > ibH) ibH = b.h; if (b.l < ibL) ibL = b.l; } });
    return { d: d, idx: idx, bars: bars, prof: prof, hi: hi, lo: lo, ibH: ibH, ibL: ibL, open: bars[0].o, close: bars[bars.length - 1].c, x0: bars[0].t, x1: bars[bars.length - 1].t };
  }

  function dayType(s) {
    var rng = s.hi - s.lo, ib = Math.max(s.ibH - s.ibL, 1e-9);
    var ext = rng / ib;
    var closePos = (s.close - s.lo) / Math.max(rng, 1e-9);
    var peaks = 0, avg = 0;
    for (var i = 0; i < s.prof.nb; i++) avg += s.prof.bins[i];
    avg /= s.prof.nb;
    for (var j = 2; j < s.prof.nb - 2; j++) if (s.prof.bins[j] > s.prof.bins[j - 1] && s.prof.bins[j] >= s.prof.bins[j + 1] && s.prof.bins[j] > avg * 1.4) peaks++;
    if (peaks >= 2) return "Nötr / Çift Dağılım";
    if (ext >= 2.2 && (closePos > 0.8 || closePos < 0.2)) return "Trend Günü";
    if (ext >= 1.6) return "Normal Varyasyon";
    if (ext < 1.15) return "Sıkışık (Non-trend)";
    return "Normal Gün";
  }

  function drawAuction(ctx, c, ts, series, rightEdge, h) {
    var n = c.t.length;
    var lastDay = Math.floor(c.t[n - 1] / 86400);
    var firstDay = Math.floor(c.t[0] / 86400);
    var stats = [];
    for (var d = Math.max(firstDay, lastDay - 6); d <= lastDay; d++) { var st = dayStats(c, d); if (st) stats.push(st); }
    if (!stats.length) return;
    ctx.save();
    ctx.font = "700 9px Inter,sans-serif";
    for (var k = 0; k < stats.length; k++) {
      var s = stats[k], prev = k > 0 ? stats[k - 1] : null;
      var xa = ts.timeToCoordinate(s.x0), xb = ts.timeToCoordinate(s.x1);
      if (xb == null || xb < 0 || (xa != null && xa > rightEdge)) continue;
      var xl = Math.max(2, xa == null ? 2 : xa);
      var mig = "";
      if (prev) {
        var dp = s.prof.poc - prev.prof.poc;
        var overlap = Math.min(s.prof.vah, prev.prof.vah) - Math.max(s.prof.val, prev.prof.val);
        var dir = Math.abs(dp) < prev.prof.poc * 0.001 ? "yatay" : (dp > 0 ? "yukarı" : "aşağı");
        mig = " · Değer " + dir + (overlap <= 0 ? ", örtüşmüyor" : "");
      }
      var lbl = dayType(s) + mig;
      ctx.fillStyle = "rgba(13,18,28,0.78)";
      var tw = ctx.measureText(lbl).width;
      ctx.fillRect(xl, h - 40, tw + 8, 13);
      ctx.fillStyle = "#fda4af";
      ctx.fillText(lbl, xl + 4, h - 30);

      // Finished / unfinished auction at day's extremes (approx: repeated tests of the extreme)
      var tol = (s.hi - s.lo) * 0.006;
      var hiT = 0, loT = 0;
      s.bars.forEach(function (b) { if (s.hi - b.h <= tol) hiT++; if (b.l - s.lo <= tol) loT++; });
      var yh = series.priceToCoordinate(s.hi), yl = series.priceToCoordinate(s.lo);
      var xm = xb;
      ctx.font = "700 8.5px Inter,sans-serif";
      if (yh != null && yh > 8) { ctx.fillStyle = hiT >= 2 ? "#fb7185" : "#94a3b8"; ctx.fillText(hiT >= 2 ? "Unfinished ▲" : "Finished ▲", Math.min(xm, rightEdge - 60), yh - 3); }
      if (yl != null && yl < h - 8) { ctx.fillStyle = loT >= 2 ? "#fb7185" : "#94a3b8"; ctx.fillText(loT >= 2 ? "Unfinished ▼" : "Finished ▼", Math.min(xm, rightEdge - 60), yl + 10); }
      ctx.font = "700 9px Inter,sans-serif";

      // Failed auction: price trades beyond previous day's VAH/VAL, then a later candle closes back inside
      if (prev) {
        var brokeUp = false, brokeDn = false;
        for (var q = 0; q < s.bars.length; q++) {
          var b = s.bars[q];
          if (b.h > prev.prof.vah) brokeUp = true;
          if (b.l < prev.prof.val) brokeDn = true;
          if (brokeUp && b.c < prev.prof.vah && b.c > prev.prof.val) {
            var y = series.priceToCoordinate(b.h), x = ts.timeToCoordinate(b.t);
            if (x != null && y != null) { ctx.fillStyle = "#fb7185"; ctx.fillText("Failed ▲", x - 16, y - 6); }
            brokeUp = false;
          }
          if (brokeDn && b.c > prev.prof.val && b.c < prev.prof.vah) {
            var y2 = series.priceToCoordinate(b.l), x2 = ts.timeToCoordinate(b.t);
            if (x2 != null && y2 != null) { ctx.fillStyle = "#34d399"; ctx.fillText("Failed ▼", x2 - 16, y2 + 12); }
            brokeDn = false;
          }
        }
      }
    }
    ctx.restore();
  }

  // ---------- Aggression shift (approx: delta sign flip with strong delta) ----------
  function drawAggrShift(ctx, c, ts, series) {
    if (!c.bv || !c.sv) return;
    var n = c.t.length;
    ctx.save();
    ctx.font = "700 8.5px Inter,sans-serif";
    for (var i = 4; i < n; i++) {
      var x = ts.timeToCoordinate(c.t[i]);
      if (x == null || x < 0) continue;
      var prevD = 0, prevV = 0;
      for (var k = i - 3; k < i; k++) { prevD += (c.bv[k] || 0) - (c.sv[k] || 0); prevV += c.v[k] || 0; }
      var d = (c.bv[i] || 0) - (c.sv[i] || 0);
      if (!(prevV > 0) || !(c.v[i] > 0)) continue;
      if (prevD < -0.25 * prevV && d > 0.35 * c.v[i] && c.c[i] > c.o[i]) {
        var y = series.priceToCoordinate(c.l[i]);
        if (y != null) { ctx.fillStyle = "#2dd4bf"; ctx.fillText("AS▲", x - 7, y + 12); }
      } else if (prevD > 0.25 * prevV && d < -0.35 * c.v[i] && c.c[i] < c.o[i]) {
        var y2 = series.priceToCoordinate(c.h[i]);
        if (y2 != null) { ctx.fillStyle = "#fb7185"; ctx.fillText("AS▼", x - 7, y2 - 5); }
      }
    }
    ctx.restore();
  }

  // ---------- Imbalance + VWAP confluence (approx) ----------
  function drawImbVwap(ctx, c, ts, series) {
    if (!c.bv || !c.sv) return;
    var n = c.t.length;
    var pv = 0, vv = 0, day = -1;
    ctx.save();
    for (var i = 0; i < n; i++) {
      var d = Math.floor(c.t[i] / 86400);
      if (d !== day) { day = d; pv = 0; vv = 0; }
      var tp = (c.h[i] + c.l[i] + c.c[i]) / 3;
      pv += tp * (c.v[i] || 0); vv += c.v[i] || 0;
      if (!(vv > 0) || !(c.v[i] > 0)) continue;
      var vw = pv / vv;
      var x = ts.timeToCoordinate(c.t[i]);
      if (x == null || x < 0) continue;
      var near = c.l[i] <= vw && c.h[i] >= vw;
      var ratio = Math.abs((c.bv[i] || 0) - (c.sv[i] || 0)) / c.v[i];
      if (near && ratio >= 0.35) {
        var y = series.priceToCoordinate(vw);
        if (y == null) continue;
        ctx.strokeStyle = (c.bv[i] || 0) > (c.sv[i] || 0) ? "rgba(52,211,153,0.95)" : "rgba(251,113,133,0.95)";
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------- Multi-exchange volume & CVD pane ----------
  var mxCache = {};
  async function fetchMultiEx(sym) {
    var hit = mxCache[sym];
    if (hit && Date.now() - hit.ts < 180000) return hit;
    if (busyFlags["mx|" + sym]) return hit || null;
    busyFlags["mx|" + sym] = true;
    var base = B.baseAsset(sym);
    var res = { ts: Date.now(), vol: {}, cvd: {}, notes: [] };
    async function j(url) { try { var r = await fetch(url); return r.ok ? await r.json() : null; } catch (e) { return null; } }
    var out = await Promise.all([
      j("https://fapi.binance.com/fapi/v1/klines?symbol=" + sym + "&interval=1h&limit=168"),
      j("https://api.bybit.com/v5/market/kline?category=linear&symbol=" + sym + "&interval=60&limit=168"),
      j("https://www.okx.com/api/v5/market/history-candles?instId=" + base + "-USDT-SWAP&bar=1H&limit=100"),
      j("https://api.exchange.coinbase.com/products/" + base + "-USD/candles?granularity=3600"),
      Promise.resolve(null)
    ]);
    function add(map, t, v) { map[t] = (map[t] || 0) + v; }
    if (Array.isArray(out[0])) out[0].forEach(function (k) {
      var t = Math.floor(k[0] / 1000); add(res.vol, t, (+k[7]) || 0);
      add(res.cvd, t, 2 * (+k[10] || 0) - (+k[7] || 0));
    }); else res.notes.push("Binance yok");
    var by = out[1] && out[1].result && out[1].result.list;
    if (Array.isArray(by)) by.forEach(function (k) { add(res.vol, Math.floor(+k[0] / 1000), +k[6] || 0); }); else res.notes.push("Bybit yok");
    if (out[2] && Array.isArray(out[2].data)) out[2].data.forEach(function (k) { add(res.vol, Math.floor(+k[0] / 1000), +k[7] || 0); }); else res.notes.push("OKX yok");
    if (Array.isArray(out[3])) out[3].forEach(function (k) { add(res.vol, +k[0], (+k[5] || 0) * (+k[4] || 0)); }); else res.notes.push("Coinbase yok");
    if (out[4] && Array.isArray(out[4].data)) out[4].data.forEach(function (k) { add(res.cvd, Math.floor(+k[0] / 1000), (+k[1] || 0) - (+k[2] || 0)); }); else { /* OKX taker stats are not browser-accessible */ }
    busyFlags["mx|" + sym] = false;
    mxCache[sym] = res;
    return res;
  }

  function renderMultiExPane() {
    if (!nzCfg.multi_ex) return;
    var p = ensurePane("multi_ex", "Çoklu Borsa Hacim & CVD <span class='stx-nz-tag approx'>Yaklaşık · 1s</span>", false);
    if (!p) return;
    var sym = B.getSymbol();
    var d = mxCache[sym];
    if (!d || Date.now() - d.ts > 180000) { fetchMultiEx(sym).then(function () { if (nzCfg.multi_ex) renderMultiExPane(); }); if (!d) { p.meta.textContent = "Borsa verileri yükleniyor…"; return; } }
    var o = B.of(), c = B.getCandles();
    if (!o || !o.chart || !c) return;
    var ts = o.chart.timeScale();
    var sc = prepPaneCanvas(p.cvs);
    if (!sc) return;
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var hours = Object.keys(d.vol).map(Number).sort(function (a, b) { return a - b; });
    var maxV = 0;
    hours.forEach(function (t) { if (d.vol[t] > maxV) maxV = d.vol[t]; });
    var half = h * 0.55;
    hours.forEach(function (t) {
      var x = ts.timeToCoordinate(t);
      if (x == null) return;
      var x2 = ts.timeToCoordinate(t + 3600);
      var bw = x2 != null ? Math.max(1, (x2 - x) * 0.8) : 4;
      ctx.fillStyle = "rgba(244,114,182,0.55)";
      var bh = maxV > 0 ? (d.vol[t] / maxV) * (half - 6) : 0;
      ctx.fillRect(x, half - bh, bw, bh);
    });
    // CVD cumulative
    var ch = Object.keys(d.cvd).map(Number).sort(function (a, b) { return a - b; });
    var run = 0, pts = [];
    ch.forEach(function (t) { run += d.cvd[t]; pts.push([t, run]); });
    var lo = Infinity, hi = -Infinity;
    pts.forEach(function (q) { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; });
    if (pts.length > 1 && hi > lo) {
      ctx.beginPath();
      var started = false;
      pts.forEach(function (q) {
        var x = ts.timeToCoordinate(q[0]);
        if (x == null) return;
        var y = h - 3 - ((q[1] - lo) / (hi - lo)) * (h - half - 6);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 1.4; ctx.stroke();
    }
    ctx.fillStyle = "#94a3b8"; ctx.font = "600 9px Inter,sans-serif";
    ctx.fillText("Hacim (Binance+Bybit+OKX+Coinbase, USD)", 6, 11);
    ctx.fillStyle = "#38bdf8"; ctx.fillText("CVD (Binance vadeli taker)", 230, 11);
    p.meta.textContent = d.notes.length ? d.notes.join(", ") : "4 borsa · saatlik";
  }

  // ------------------------------------------------------------------ Menu & Lifecycle
  function syncMenuCheckboxes() {
    if (!nzUi) return;
    nzUi.panel.querySelectorAll("[data-nz-tool]").forEach(function (cb) {
      cb.checked = !!nzCfg[cb.getAttribute("data-nz-tool")];
    });
    var anyOn = NZ_TOOLS.some(function (t) { return !!nzCfg[t.id]; });
    var btn = document.getElementById("nz-toggle");
    if (btn) btn.classList.toggle("active", anyOn || nzUi.isOpen());
  }

  function syncAllVisibility() {
    // Sub-panes
    var paneIds = ["vpr", "dkap", "dvol", "basis_oi", "multi_ex"];
    var anyPane = false;
    paneIds.forEach(function (id) {
      if (nzCfg[id]) {
        anyPane = true;
        if (id === "vpr") renderVprPane(true);
        else if (id === "dkap") renderDkapPane(true);
        else if (id === "dvol") renderDvolPane();
        else if (id === "basis_oi") renderBasisPane();
        else if (id === "multi_ex") renderMultiExPane();
        if (nzPanes[id]) nzPanes[id].wrap.style.display = "";
      } else if (nzPanes[id]) {
        nzPanes[id].wrap.style.display = "none";
      }
    });
    nzLayoutSig = "";
    layoutDock();
    setupAnchorClick();

    // Floating cards
    if (nzCfg.vol_regime) renderVolCard(); else if (nzCards.vol_regime) nzCards.vol_regime.el.classList.add("hidden");
    if (nzCfg.opt_extra) renderOptCard(); else if (nzCards.opt_extra) nzCards.opt_extra.el.classList.add("hidden");
    if (nzCfg.tape_iceberg) startTapeWs(B.getSymbol());
    else { stopTapeWs(); if (nzCards.tape_iceberg) nzCards.tape_iceberg.el.classList.add("hidden"); }

    drawOverlays();
  }

  function nextEconHtml() {
    var nowSec = Math.floor(Date.now() / 1000);
    var upcoming = ECON_EVENTS.filter(function (e) { return e.t >= nowSec - 3600; }).slice(0, 3);
    if (!upcoming.length) return "";
    return "<div class='stx-nz-cal-next'><b>Yaklaşan Resmi Veriler (BLS / Fed):</b><br>" +
      upcoming.map(function (e) { return "• <b>" + e.kind + "</b> — " + fmtTsTr(e.t); }).join("<br>") + "</div>";
  }

  function initNzMenu() {
    var chartEl = document.getElementById("chart");
    var tbFeat = document.querySelector(".tb-features");
    if (!chartEl || !tbFeat) return;

    nzCanvas = document.createElement("canvas");
    nzCanvas.className = "stx-canvas stx-nz-overlay";
    chartEl.appendChild(nzCanvas);

    function renderGroup(secId, secTitle) {
      var rows = NZ_TOOLS.filter(function (t) { return t.sec === secId; }).map(function (t) {
        return "<label class='stx-nz-row' title='" + B.pnEsc(t.desc) + "'>" +
          "<input type='checkbox' data-nz-tool='" + t.id + "' " + (nzCfg[t.id] ? "checked" : "") + " />" +
          "<span class='stx-nz-dot' style='background:" + t.col + "'></span>" +
          "<span class='stx-nz-lbl'>" + B.pnEsc(t.label) + "</span>" +
          "<span class='stx-nz-tag" + (t.approx ? " approx" : "") + "'>" + B.pnEsc(t.tag) + "</span></label>";
      }).join("");
      return "<div class='stx-nz-sec'>" + secTitle + "</div>" + rows;
    }

    nzUi = B.pnMakePanel({
      id: "stx-nz-panel", cls: "stx-nz-panel", ls: "strix_nz_panel_pos_v1", toolbar: tbFeat,
      btnId: "nz-toggle", btnCls: "stx-nz-btn", btnText: "Nihat & Ziya ▾",
      btnTitle: "Nihat Taghizadeh & Ziya Baysal grafik okuma araçları (tümü varsayılan kapalı)",
      title: "Nihat & Ziya Araçları", defLeft: 460, defTopExtra: 0,
      body:
        "<div class='stx-nz-top'>" +
        "<span class='stx-nz-badge'>Grafik Okuma · Sinyal Değil</span>" +
        "<button type='button' class='stx-zn-mini' data-nz-clear>Tümünü Kapat</button></div>" +
        renderGroup("panes", "Fiyat Altı Paneller") +
        renderGroup("overlays", "Grafik Üstü İşaretler") +
        "<div class='stx-nz-anchor-row'><button type='button' class='stx-zn-mini' data-nz-anchor>Çapa seç (Çapalı Profil)</button></div>" +
        renderGroup("cards", "Canlı Akış & Volatilite") +
        nextEconHtml() +
        "<div class='stx-nz-note'>Business Zone (Ziya/Nihat) ve Overlap Zone katmanları <b>Bölgeler</b> panelindedir. Mevcut GEX, DOM, Heatmap, Big Trades ve CVD üst çubuktadır.</div>",
      onToggle: function () { syncMenuCheckboxes(); }
    });

    nzUi.panel.addEventListener("change", function (ev) {
      var cb = ev.target && ev.target.closest ? ev.target.closest("[data-nz-tool]") : null;
      if (!cb) return;
      nzCfg[cb.getAttribute("data-nz-tool")] = !!cb.checked;
      nzSave();
      syncMenuCheckboxes();
      syncAllVisibility();
    });
    var clr = nzUi.panel.querySelector("[data-nz-clear]");
    if (clr) clr.addEventListener("click", function () {
      NZ_TOOLS.forEach(function (t) { nzCfg[t.id] = false; });
      nzSave(); syncMenuCheckboxes(); syncAllVisibility();
    });

    var ab = nzUi.panel.querySelector("[data-nz-anchor]");
    if (ab) ab.addEventListener("click", function () {
      if (!nzCfg.anchored) { nzCfg.anchored = true; nzSave(); syncMenuCheckboxes(); syncAllVisibility(); }
      anchorArm = true;
      var chartEl = document.getElementById("chart");
      if (chartEl) chartEl.style.cursor = "crosshair";
      drawOverlays();
    });

    syncMenuCheckboxes();
    syncAllVisibility();
  }

  // Called on every rAF tick from strix-pro-suite.js (zero cost when all tools are OFF!)
  window.__STRIX_NZ_DRAW__ = function () {
    var sym = B.getSymbol();
    if (sym !== nzLastSym) {
      nzLastSym = sym;
      vprSig = ""; dkapSig = "";
      if (NZ_TOOLS.some(function (t) { return !!nzCfg[t.id]; })) syncAllVisibility();
    }
    if (nzCfg.vpr) renderVprPane(false);
    if (nzCfg.dkap) renderDkapPane(false);
    layoutDock();
    drawOverlays();
  };

  window.__STRIX_NZ_DEBUG__ = function () {
    return { cfg: nzCfg, tools: NZ_TOOLS.map(function (t) { return t.id; }), eventsCount: ECON_EVENTS.length, iceLevels: iceLevels.length };
  };

  initNzMenu();
})();
