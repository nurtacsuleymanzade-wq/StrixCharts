/* StrixCharts · Sinyal Paneli (NCE-Trading-sistem signals.json feed, v3)
 *
 * Floating, toggleable panel (starts closed; polls only while open).
 *  - Polls https://raw.githubusercontent.com/nurtacsuleymanzade-wq/NCE-Trading-sistem/main/docs/signals/signals.json
 *    every 30 s with a cache-buster; falls back to
 *    https://nurtacsuleymanzade-wq.github.io/NCE-Trading-sistem/docs/signals/signals.json if that fails.
 *  - Shows newest events first, type badges, type filters, trader_type next to label,
 *    "kâğıt üzerinde" on trade events, measured-only evidence (a % is shown ONLY when
 *    hit_rate, n > 0, and control are all present; else "veri birikiyor (n=…)").
 *  - Optional chart overlay marks Entry / Stop / Target of currently open trades.
 *  - Handles 0 events, 404, and CORS/network errors gracefully.
 */
(function () {
  "use strict";

  var FEED_URL = "https://raw.githubusercontent.com/nurtacsuleymanzade-wq/NCE-Trading-sistem/main/docs/signals/signals.json";
  var FEED_FALLBACK_URL = "https://nurtacsuleymanzade-wq.github.io/NCE-Trading-sistem/docs/signals/signals.json";
  var POLL_MS = 30000;
  var LS = "strix_signal_panel_v1";

  var TYPES = {
    trade_open:  { label: "İşlem Aç",    color: "#38bdf8", trade: true },
    trade_close: { label: "İşlem Kapat", color: "#a78bfa", trade: true },
    stop_move:   { label: "Stop Taşı",   color: "#fbbf24", trade: true },
    wall_new:    { label: "Yeni Duvar",  color: "#34d399", trade: false },
    wall_gone:   { label: "Duvar Gitti", color: "#f472b6", trade: false },
    squeeze:     { label: "Sıkışma",     color: "#fb923c", trade: false },
    whale:       { label: "Balina",      color: "#facc15", trade: false },
    aggression:  { label: "⚡ Agresyon", color: "#fdba74", trade: false },
    level_test:  { label: "◎ Seviye testi", color: "#c4b5fd", trade: false }
  };
  var TRADER_LABELS = {
    inisiyatif: "inisiyatif",
    responsif: "responsif",
    tuzak: "tuzak",
    tukenme: "tükenme",
    belirsiz: "belirsiz"
  };

  var cfg = (function () {
    var d = { filter: "all", markChart: true };
    try { var x = JSON.parse(localStorage.getItem(LS) || "null"); if (x && typeof x === "object") Object.assign(d, x); } catch (e) {}
    return d;
  })();
  function saveCfg() { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch (e) {} }

  var S = {
    open: false,
    timer: null,
    loading: false,
    status: "idle", // idle | ok | empty | error
    statusMsg: "",
    updated: "",
    symbol: "",
    events: [],     // oldest -> newest as received
    priceLines: []
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function fmtP(v) {
    var n = Number(v);
    if (!isFinite(n)) return "—";
    var dec = Math.abs(n) >= 1000 ? 1 : (Math.abs(n) >= 1 ? 2 : 5);
    return n.toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }
  function fmtUsd(v) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return "";
    if (n >= 1e9) return "~" + (n / 1e9).toFixed(2).replace(".", ",") + "B$";
    if (n >= 1e6) return "~" + (n / 1e6).toFixed(2).replace(".", ",") + "M$";
    if (n >= 1e3) return "~" + Math.round(n / 1e3) + "k$";
    return "~" + Math.round(n) + "$";
  }
  function fmtNum(v) {
    var n = Number(v);
    if (!isFinite(n)) return String(v);
    return n.toLocaleString("tr-TR", { maximumFractionDigits: 2 });
  }

  var UNKNOWN = { label: "◇ Bilgi", color: "#cbd5e1", trade: false };
  function own(obj, key) { return obj != null && Object.prototype.hasOwnProperty.call(obj, key); }
  function has(v) { return v !== undefined && v !== null && v !== ""; }
  function isNum(v) {
    return (typeof v === "number" && isFinite(v)) ||
      (typeof v === "string" && v.trim() !== "" && isFinite(Number(v)));
  }
  function txt(v, limit) {
    if (!has(v)) return "";
    var out;
    if (typeof v === "object") {
      try {
        out = Array.isArray(v)
          ? v.map(function (x) { return txt(x); }).join(", ")
          : Object.keys(v).filter(function (k) { return has(v[k]); }).map(function (k) { return k + ": " + (typeof v[k] === "object" ? JSON.stringify(v[k]) : String(v[k])); }).join(" · ");
      } catch (err) { out = ""; }
    } else if (typeof v === "number") out = fmtNum(v);
    else out = String(v);
    out = out || "";
    limit = limit || 600;
    return out.length > limit ? out.slice(0, limit) + "…" : out;
  }
  function knownType(e) { return typeof e.type === "string" && own(TYPES, e.type); }
  function typeMeta(e) { return knownType(e) ? TYPES[e.type] : UNKNOWN; }
  function isTradeEvent(e) { return !!typeMeta(e).trade; }
  function first(e, keys) {
    var tv = e.trigger_values && typeof e.trigger_values === "object" && !Array.isArray(e.trigger_values) ? e.trigger_values : {};
    var srcs = [e, tv];
    for (var i = 0; i < srcs.length; i++) {
      for (var j = 0; j < keys.length; j++) {
        if (own(srcs[i], keys[j]) && has(srcs[i][keys[j]])) return { key: keys[j], value: srcs[i][keys[j]], nested: i === 1 };
      }
    }
    return null;
  }
  function normName(v) {
    var raw = txt(v, 120).trim();
    var k = raw.toLowerCase().replace(/[\s-]+/g, "_");
    var names = {
      vah: "VAH", val: "VAL", poc: "POC",
      day_high: "Günün yükseği", daily_high: "Günün yükseği", high: "Günün yükseği",
      gun_yuksegi: "Günün yükseği", günlük_yüksek: "Günün yükseği",
      "günün_yükseği": "Günün yükseği", "günün_tepesi": "Günün tepesi", gun_tepesi: "Günün tepesi",
      day_low: "Günün düşüğü", daily_low: "Günün düşüğü", low: "Günün düşüğü",
      gun_dusugu: "Günün düşüğü", günlük_düşük: "Günün düşüğü", "günün_düşüğü": "Günün düşüğü",
      pdh: "Önceki günün yükseği", pdl: "Önceki günün düşüğü",
      previous_day_high: "Önceki günün yükseği", previous_day_low: "Önceki günün düşüğü"
    };
    return own(names, k) ? names[k] : raw;
  }
  function levelTitle(e) {
    var lv = e.level, name = "", price = "";
    var nf = first(e, ["level_name", "level_type", "level_kind", "level_label", "level_id", "zone", "name"]);
    if (nf) name = normName(nf.value);
    if (lv && typeof lv === "object" && !Array.isArray(lv)) {
      var innerName = lv.name || lv.type || lv.label || lv.level_name || lv.level_type;
      if (has(innerName)) name = normName(innerName);
      lv = has(lv.price) ? lv.price : (has(lv.value) ? lv.value : (has(lv.level) ? lv.level : null));
    }
    if (isNum(lv)) price = fmtP(lv);
    else if (has(lv)) price = txt(lv, 160);
    else {
      var alt = first(e, ["level_price"]);
      if (alt && isNum(alt.value)) price = fmtP(alt.value);
    }
    if (!name && has(e.label) && txt(e.label).toLowerCase() !== "yeni" &&
        ["probe", "kabul", "red", "ret"].indexOf(txt(e.label).toLowerCase()) < 0) name = normName(e.label);
    if (!name) {
      var candidates = [
        [/\bVAH\b/i, "VAH", ["vah", "vah_15m", "vah_4h"]],
        [/\bVAL\b/i, "VAL", ["val", "val_15m", "val_4h"]],
        [/(günün\s+(?:yükseği|tepesi)|gün(?:ün)?\s+yüksek|günlük\s+yüksek|day[_\s-]high|daily[_\s-]high)/i, "Günün yükseği", ["day_high", "daily_high"]],
        [/(günün\s+(?:düşüğü|dibi)|günlük\s+düşük|day[_\s-]low|daily[_\s-]low)/i, "Günün düşüğü", ["day_low", "daily_low"]],
        [/\bPOC\b/, "POC", ["poc"]]
      ];
      var matched = [];
      var tv = e.trigger_values && typeof e.trigger_values === "object" ? e.trigger_values : {};
      candidates.forEach(function (c) {
        if (isNum(lv) && c[2].some(function (k) { return isNum(e[k]) && Number(e[k]) === Number(lv) || isNum(tv[k]) && Number(tv[k]) === Number(lv); })) matched.push(c[1]);
      });
      if (!matched.length) {
        [e.setup_name, e.text_tr, typeof e.id === "string" ? e.id.replace(/_/g, " ") : ""].some(function (source) {
          if (typeof source !== "string") return false;
          candidates.forEach(function (c) { if (c[0].test(source) && matched.indexOf(c[1]) < 0) matched.push(c[1]); });
          return matched.length > 0;
        });
      }
      if (matched.length === 1) name = matched[0];
    }
    var kind = has(e.kind) ? txt(e.kind, 120) : "";
    var kinds = { probe: "yokluyor", kabul: "kabul", red: "red" };
    var kk = kind.toLowerCase();
    if (own(kinds, kk)) kind = kinds[kk];
    var levelText = name && price ? (price.toLowerCase().indexOf(name.toLowerCase()) === 0 ? price : name + " " + price) : (name || price);
    return ["Seviye testi", levelText || "seviye belirtilmedi", kind || "durum belirtilmedi"].join(" · ");
  }

  var FIELD_NAMES = {
    price: "Fiyat", level: "Seviye", level_name: "Seviye adı", level_type: "Seviye türü",
    label: "Etiket", kind: "Tür", side: "Taraf", direction: "Yön", tier: "Duvar büyüklüğü",
    btc: "BTC", usd: "USD", x_median: "Medyan katı", ratio: "Oran", delta: "Delta",
    delta_5m: "5 dk delta", delta_btc: "Delta BTC", delta_usd: "Delta USD",
    message: "Mesaj", description: "Açıklama", summary: "Özet", value: "Değer",
    timeframe: "Zaman dilimi", duration_s: "Süre (sn)", tier_name: "Katman"
  };
  function fieldLine(k, v) {
    var name = own(FIELD_NAMES, k) ? FIELD_NAMES[k] : k;
    var value;
    if (k === "price" && isNum(v)) value = fmtP(v);
    else if (k === "usd" && isNum(v)) value = fmtUsd(v) || txt(v);
    else if (k === "tier") value = tierName(v);
    else value = txt(v);
    return name + ": " + value;
  }
  function extraFields(e, excluded) {
    var skip = ["id", "ref_id", "type", "time", "time_ms", "time_utc3", "timestamp", "ts", "schema",
      "trader_type", "setup_name", "combo_groups", "trigger_values", "mechanism", "evidence", "text_tr"];
    return Object.keys(e).filter(function (k) {
      return skip.indexOf(k) < 0 && excluded.indexOf(k) < 0 && has(e[k]);
    }).map(function (k) { return fieldLine(k, e[k]); });
  }
  function tierName(v) {
    var k = txt(v, 80).toLowerCase();
    return k === "buyuk" || k === "büyük" ? "Büyük" : (k === "orta" ? "Orta" : txt(v, 80));
  }
  function labelName(v) {
    var raw = txt(v, 120);
    var labels = {
      yeni: "Yeni", emilim: "emilim", kirildi: "kırıldı", cekildi: "çekildi",
      blóf: "blöf", blof: "blöf", tutuyor: "tutuyor", tutuldu: "tutuldu",
      probe: "yokluyor", kabul: "kabul", red: "red"
    };
    var k = raw.toLowerCase();
    return own(labels, k) ? labels[k] : raw;
  }
  function signed(v) { return (Number(v) > 0 ? "+" : "") + fmtNum(v); }

  function aggressionDetails(e, used) {
    var out = [];
    var tvUsed = [];
    function pick(keys) {
      var x = first(e, keys);
      if (x) {
        if (x.nested) tvUsed.push(x.key); else used.push(x.key);
      }
      return x;
    }
    var delta = pick(["delta_5m_btc", "delta_5m", "fut_delta_5m_btc", "fut_delta_5m", "delta_btc", "delta",
      "delta_5m_musd", "fut_delta_5m_musd", "fut_aggr_net_5m_musd", "delta_musd", "delta_5m_usd", "delta_usd", "delta_5m_pct"]);
    var median = pick(["median_delta", "median_abs_delta", "median_abs_delta_5m", "median_delta_5m", "delta_median", "delta_5m_median", "median_abs_delta_btc"]);
    var ratio = pick(["delta_ratio", "delta_x_median", "delta_multiple", "delta_mult", "abs_delta_ratio", "delta_5m_ratio", "delta_5m_x_median", "delta_x", "x_median", "ratio"]);
    var move = pick(["price_move_5m_pct", "move_5m_pct", "price_change_5m_pct", "change_5m_pct", "ret_5m_pct", "return_5m_pct", "move_pct", "price_move_pct", "price_change_pct", "change_pct", "pct_change", "return_pct"]);
    if (delta) {
      var unit = /musd/.test(delta.key) ? " M$" : (/usd/.test(delta.key) ? " $" : (/btc/.test(delta.key) ? " BTC" : ""));
      var dv = isNum(delta.value) ? signed(delta.value) + unit : txt(delta.value);
      if (/pct$/.test(delta.key) && isNum(delta.value)) dv = "%" + fmtNum(delta.value);
      out.push("5 dk delta: " + dv);
    }
    if (median) out.push("Medyan delta: " + txt(median.value));
    if (ratio) out.push(isNum(ratio.value) ? fmtNum(ratio.value) + "× medyan" : "Medyan katı: " + txt(ratio.value));
    if (move) out.push("Fiyat değişimi: " + (isNum(move.value) ? "%" + fmtNum(move.value) : txt(move.value)));
    var dirText = "";
    var d = txt(e.direction || e.side || "", 80).toLowerCase();
    if (["long", "buy", "buyer", "bid", "up", "alim", "alım", "alis", "alış"].indexOf(d) >= 0) dirText = "Agresif alım";
    else if (["short", "sell", "seller", "ask", "down", "satim", "satım", "satis", "satış"].indexOf(d) >= 0) dirText = "Agresif satış";
    else if (delta && isNum(delta.value) && Number(delta.value) !== 0) dirText = Number(delta.value) > 0 ? "Agresif alım" : "Agresif satış";
    return { title: dirText || "Agresyon", bits: out, tvUsed: tvUsed };
  }

  // Measured-only evidence formatter (never shows a % unless hit_rate, n > 0, and control are all present)
  function formatEvidence(ev) {
    if (!ev || typeof ev === "string") return "veri birikiyor (n=0)";
    var n = Number(ev.n);
    if (!isFinite(n) || n < 0) n = 0;
    var hr = ev.hit_rate === null || ev.hit_rate === undefined || ev.hit_rate === "" ? NaN : Number(ev.hit_rate);
    var ctrl = ev.control === null || ev.control === undefined || ev.control === "" ? NaN : Number(ev.control);
    if (!isFinite(hr) || !isFinite(ctrl) || n <= 0) {
      return "veri birikiyor (n=" + Math.round(n) + ")";
    }
    var hrFrac = hr > 1 ? hr / 100 : hr;
    var ctrlFrac = ctrl > 1 ? ctrl / 100 : ctrl;
    var lvlMap = { kanitli: "kanıtlı", zayif: "zayıf", veri_birikiyor: "veri birikiyor" };
    var rawLvl = lvlMap[ev.level] || ev.level || "";
    var se = Math.sqrt(Math.max(1e-9, ctrlFrac * (1 - ctrlFrac) / n));
    var sig = (hrFrac - 0.002) > ctrlFrac && ((hrFrac - 0.002 - ctrlFrac) / se) >= 1.96;
    var lvl = (n >= 100 && sig) ? "kanıtlı" : (n >= 10 ? "zayıf" : "veri birikiyor");
    if (rawLvl && rawLvl !== "kanıtlı") lvl = rawLvl;
    return "ölçülen %" + Math.round(hrFrac * 100) + " · kontrol %" + Math.round(ctrlFrac * 100) + " · n=" + Math.round(n) + " · " + lvl;
  }

  // ------------------------------------------------------------------ Chart price lines for open trades
  function clearChartLines() {
    var o = window.orderflow;
    if (o && o.candleSeries && S.priceLines.length) {
      S.priceLines.forEach(function (pl) { try { o.candleSeries.removePriceLine(pl); } catch (e) {} });
    }
    S.priceLines = [];
  }
  function syncChartLines() {
    clearChartLines();
    if (!S.open || !cfg.markChart || !S.events.length) return;
    var o = window.orderflow;
    if (!o || !o.candleSeries || !o.candleSeries.createPriceLine) return;

    var closedIds = {};
    var latestStop = {};
    S.events.forEach(function (e) {
      if (e.type === "trade_close" && e.ref_id) closedIds[e.ref_id] = true;
      if (e.type === "stop_move" && e.ref_id && isFinite(Number(e.stop))) latestStop[e.ref_id] = Number(e.stop);
    });
    var opens = S.events.filter(function (e) { return e.type === "trade_open" && e.id && !closedIds[e.id]; }).slice(-3);
    opens.forEach(function (tr) {
      var dir = txt(tr.direction || "").toUpperCase();
      var tag = (dir ? dir + " " : "") + (tr.setup_name || "İşlem");
      var entry = Number(tr.entry != null ? tr.entry : tr.price);
      var stop = latestStop[tr.id] != null ? latestStop[tr.id] : Number(tr.stop);
      var target = Number(tr.target);
      function add(p, title, color, style) {
        if (!isFinite(p) || !(p > 0)) return;
        try {
          var pl = o.candleSeries.createPriceLine({ price: p, color: color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title: title });
          S.priceLines.push(pl);
        } catch (e) {}
      }
      add(entry, "Giriş · " + tag + " (kâğıt)", "#38bdf8", 0);
      add(stop, "Stop · " + tag, "#f87171", 2);
      add(target, "Hedef · " + tag, "#4ade80", 2);
    });
  }

  // ------------------------------------------------------------------ Fetching
  function applyPayload(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.events)) {
      S.status = "error";
      S.statusMsg = "Geçersiz signals.json biçimi (events dizisi bekleniyor).";
      S.events = [];
      render();
      syncChartLines();
      return;
    }
    S.updated = data.updated_utc3 || "";
    S.symbol = data.symbol || "";
    var seen = new Set();
    S.events = [];
    data.events.slice(-500).forEach(function (raw) {
      var e = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { type: "bilinmeyen", value: raw == null ? "boş kayıt" : raw };
      var key = JSON.stringify(e);
      if (seen.has(key)) return;
      seen.add(key);
      S.events.push(e);
    });
    S.status = S.events.length ? "ok" : "empty";
    S.statusMsg = S.events.length ? "" : "Henüz sinyal olayı yok (0 kayıt).";
    render();
    syncChartLines();
  }

  async function poll() {
    if (!S.open || S.loading) return;
    S.loading = true;
    renderStatus();
    try {
      var r = null, lastErr = null;
      var urls = [FEED_URL, FEED_FALLBACK_URL];
      for (var ui = 0; ui < urls.length; ui++) {
        try {
          var resp = await fetch(urls[ui] + "?t=" + Date.now(), { cache: "no-store" });
          if (resp.ok) { r = resp; S.source = ui === 0 ? "primary" : "fallback"; break; }
          r = resp;
        } catch (e) { lastErr = e; }
      }
      if (!r && lastErr) throw lastErr;
      if (!r.ok) {
        S.status = "error";
        S.statusMsg = r.status === 404
          ? "Sinyal dosyası henüz yayınlanmamış (HTTP 404) — Trader bot ilk yazımı yaptığında burada görünecek."
          : "Sinyal beslemesi okunamadı (HTTP " + r.status + ").";
        S.events = [];
        S.loading = false;
        render();
        syncChartLines();
        return;
      }
      var data = await r.json();
      S.loading = false;
      applyPayload(data);
    } catch (err) {
      S.loading = false;
      S.status = "error";
      S.statusMsg = "Sinyal beslemesine ulaşılamadı (ağ/CORS hatası). 30 sn sonra tekrar denenecek.";
      S.events = [];
      render();
      syncChartLines();
    }
  }

  // ------------------------------------------------------------------ UI
  var btn = null, panel = null;

  function buildUi() {
    var tb = document.querySelector(".tb-features");
    if (!tb) return false;

    btn = document.createElement("button");
    btn.id = "sp-toggle";
    btn.type = "button";
    btn.className = "btn stx-sp-btn";
    btn.textContent = "Sinyal Paneli ▾";
    btn.title = "Sinyal Paneli: Trader bot signals.json canlı akışı (başlangıçta kapalı)";
    tb.appendChild(btn);

    panel = document.createElement("div");
    panel.id = "stx-sp-panel";
    panel.className = "stx-sp-panel hidden";
    var filterBtns = [["all", "Tümü"], ["group:trades", "İşlem sinyalleri"], ["group:info", "Akış haberi"]].map(function (f) {
        return "<button type='button' class='stx-sp-f' data-sp-f='" + f[0] + "'>" + f[1] + "</button>";
      }).join("") +
      Object.keys(TYPES).map(function (k) {
        return "<button type='button' class='stx-sp-f' data-sp-f='" + k + "'>" + esc(TYPES[k].label) + "</button>";
      }).join("") +
      "<button type='button' class='stx-sp-f hidden' data-sp-f='group:other'>Diğer bilgiler</button>";

    panel.innerHTML =
      "<div class='stx-sp-head'>" +
      "<div class='stx-sp-title'>📡 Sinyal Paneli <span data-sp-sym></span></div>" +
      "<div class='stx-sp-acts'>" +
      "<button type='button' data-sp-refresh title='Şimdi yenile'>↻</button>" +
      "<button type='button' data-sp-close title='Kapat'>✕</button>" +
      "</div></div>" +
      "<div class='stx-sp-body'>" +
      "<div class='stx-sp-meta' data-sp-meta></div>" +
      "<div class='stx-sp-opts'>" +
      "<label><input type='checkbox' data-sp-chart /> Açık işlemleri grafikte göster (Giriş / Stop / Hedef)</label>" +
      "</div>" +
      "<div class='stx-sp-filters' data-sp-filters>" + filterBtns + "</div>" +
      "<div class='stx-sp-list' data-sp-list></div>" +
      "<div class='stx-sp-foot'>Kaynak: NCE-Trading-sistem/docs/signals/signals.json · 30 sn'de bir yenilenir · İşlemler <b>kâğıt üzerinde</b>.</div>" +
      "</div>";
    document.body.appendChild(panel);

    function place() {
      var top = 110;
      var hd = document.querySelector("header.toolbar");
      if (hd) top = Math.round(hd.getBoundingClientRect().bottom) + 10;
      panel.style.top = top + "px";
      panel.style.left = Math.max(8, window.innerWidth - 436) + "px";
    }
    place();
    window.addEventListener("resize", place);
    makeDrag(panel, panel.querySelector(".stx-sp-head"));

    btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOpen(!S.open); });
    panel.querySelector("[data-sp-close]").addEventListener("click", function () { setOpen(false); });
    panel.querySelector("[data-sp-refresh]").addEventListener("click", function () { poll(); });

    var cb = panel.querySelector("[data-sp-chart]");
    cb.checked = !!cfg.markChart;
    cb.addEventListener("change", function () { cfg.markChart = !!cb.checked; saveCfg(); syncChartLines(); });

    panel.querySelector("[data-sp-filters]").addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("[data-sp-f]") : null;
      if (!b) return;
      cfg.filter = b.getAttribute("data-sp-f") || "all";
      saveCfg();
      render();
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

  function renderStatus() {
    if (!panel) return;
    var symEl = panel.querySelector("[data-sp-sym]");
    if (symEl) symEl.textContent = S.symbol || "";
    var meta = panel.querySelector("[data-sp-meta]");
    if (!meta) return;
    var parts = [];
    if (S.loading) parts.push("Yükleniyor…");
    else if (S.status === "ok") {
      var trades = S.events.filter(isTradeEvent);
      var closes = trades.filter(function (e) { return e.type === "trade_close"; });
      var wins = closes.filter(function (e) { return e.result === "win"; }).length;
      var losses = closes.filter(function (e) { return e.result === "loss"; }).length;
      parts.push("<b>" + S.events.length + "</b> olay");
      parts.push("İşlem sinyali: <b>" + trades.length + "</b>");
      parts.push("Akış haberi: <b>" + (S.events.length - trades.length) + "</b>");
      if (closes.length) parts.push("Kapanış sonuçları: " + wins + " kazanç / " + losses + " kayıp / " + (closes.length - wins - losses) + " diğer");
    }
    else if (S.status === "empty") parts.push("0 olay");
    else if (S.status === "error") parts.push("Bağlantı uyarısı");
    if (S.updated) parts.push("Güncelleme: " + esc(S.updated));
    meta.innerHTML = parts.join(" · ");
  }

  function renderEvent(e) {
    var known = knownType(e);
    var tm = typeMeta(e);
    var isTrade = !!tm.trade;
    var isWall = e.type === "wall_new" || e.type === "wall_gone";
    var used = [];
    var tvUsed = [];
    var tLabel = isTrade ? txt(e.setup_name || tm.label) : tm.label;
    var infoBits = [];

    if (isTrade) tLabel = txt(e.setup_name) || tm.label;
    else if (e.type === "level_test") {
      tLabel = levelTitle(e);
      used.push("level", "kind", "level_name", "level_type", "level_kind", "level_label", "level_id", "level_price", "zone", "name", "label");
    } else if (e.type === "aggression") {
      var ag = aggressionDetails(e, used);
      tLabel = ag.title;
      if (has(e.setup_name) && txt(e.setup_name) !== ag.title) tLabel = txt(e.setup_name) + " · " + ag.title;
      infoBits = ag.bits;
      tvUsed = ag.tvUsed;
    } else if (!known) {
      tLabel = "Diğer bilgi · " + (txt(e.type, 120) || "türü belirtilmedi");
    } else if (has(e.setup_name)) {
      tLabel = txt(e.setup_name);
    } else if (!isWall && has(e.label)) {
      tLabel = labelName(e.label);
    }

    var rawTrader = txt(e.trader_type, 120);
    var trType = own(TRADER_LABELS, rawTrader) ? TRADER_LABELS[rawTrader] : rawTrader;
    var cardLabel = "";
    if (has(e.label)) {
      used.push("label");
      var ln = labelName(e.label);
      if (isWall) {
        cardLabel = ln;
        if (has(e.setup_name) || ln.toLowerCase() !== "yeni") {
          // Keep the original wall/setup title and append the feed label once.
          if (tLabel.toLowerCase().indexOf(ln.toLowerCase()) < 0) tLabel += " · " + ln;
        } else {
          tLabel = "yeni";
        }
      } else if (isTrade && tLabel.indexOf(ln) < 0) {
        tLabel = tLabel + " · " + ln;
      }
    }
    // Preserve the established evidence-label + trader-type presentation.
    var titleWithTrader = trType ? (tLabel + " · " + trType) : tLabel;
    var dir = txt(e.direction, 80).toUpperCase();
    var dirCls = dir === "LONG" ? "long" : (dir === "SHORT" ? "short" : "");

    var badges = "";
    if (!isTrade) badges += "<span class='stx-sp-info'>Akış haberi · bilgi</span>";
    badges += "<span class='stx-sp-badge' style='border-color:" + tm.color + ";color:" + tm.color + "'>" + esc(known ? tm.label : "◇ " + (txt(e.type, 120) || "Bilinmeyen tür")) + "</span>";
    if (isWall && has(e.tier)) {
      var tk = txt(e.tier).toLowerCase();
      var tc = tk === "buyuk" || tk === "büyük" ? "buyuk" : (tk === "orta" ? "orta" : "other");
      var tierTitle = tc === "buyuk" ? "Büyük duvar: medyanın en az 10 katı" : (tc === "orta" ? "Orta duvar: medyanın en az 5 katı ve en az 20 BTC" : "Duvar büyüklüğü");
      badges += "<span class='stx-sp-tier " + tc + "' title='" + tierTitle + "'>" + esc(tierName(e.tier)) + "</span>";
      used.push("tier");
    }
    if (isWall && cardLabel) badges += "<span class='stx-sp-label" + (cardLabel === "Yeni" ? " new" : "") + "'>" + esc(cardLabel) + "</span>";
    if (dir) {
      used.push("direction");
      if (isTrade) badges += "<span class='stx-sp-dir " + dirCls + "'>" + esc(dir) + "</span>";
      else {
        var flowDir = dir === "LONG" ? "yükseliş yönlü" : (dir === "SHORT" ? "düşüş yönlü" : dir);
        badges += "<span class='stx-sp-dir neutral'>" + esc("Akış: " + flowDir) + "</span>";
      }
    }
    if (isTrade) badges += "<span class='stx-sp-paper'>kâğıt üzerinde</span>";
    if (isTrade && e.result) {
      var resCls = e.result === "win" ? "win" : (e.result === "loss" ? "loss" : "be");
      var pnl = isNum(e.pnl_pct) ? (" " + (Number(e.pnl_pct) > 0 ? "+" : "") + Number(e.pnl_pct).toFixed(2) + "%") : "";
      badges += "<span class='stx-sp-res " + resCls + "'>" + esc(txt(e.result).toUpperCase() + pnl) + "</span>";
    }

    var plan = [];
    if (isTrade) {
      if (isNum(e.entry)) plan.push("<b>Giriş:</b> " + esc(fmtP(e.entry)));
      else if (isNum(e.price)) plan.push("<b>Fiyat:</b> " + esc(fmtP(e.price)));
      if (isNum(e.stop)) plan.push("<b>Stop:</b> " + esc(fmtP(e.stop)));
      if (isNum(e.target)) plan.push("<b>Hedef:</b> " + esc(fmtP(e.target)));
    } else if (isNum(e.price)) {
      plan.push("<b>Fiyat:</b> " + esc(fmtP(e.price)));
      used.push("price");
    }

    var wallBits = [];
    if (isWall || isTrade || e.type === "whale" || e.type === "squeeze") {
      if (e.side) { wallBits.push(e.side === "bid" ? "Alış duvarı" : (e.side === "ask" ? "Satış duvarı" : txt(e.side))); used.push("side"); }
      if (isNum(e.btc)) { wallBits.push(fmtNum(e.btc) + " BTC"); used.push("btc"); }
      if (isNum(e.usd)) { if (fmtUsd(e.usd)) wallBits.push(fmtUsd(e.usd)); used.push("usd"); }
      if (isNum(e.x_median)) { wallBits.push(fmtNum(e.x_median) + "× medyan"); used.push("x_median"); }
      if (isNum(e.dist_pct)) { wallBits.push("mesafe %" + fmtNum(e.dist_pct)); used.push("dist_pct"); }
      if (e.gone_how) { wallBits.push(e.gone_how === "cekildi" ? "çekildi" : (e.gone_how === "yendi" ? "yendi" : txt(e.gone_how))); used.push("gone_how"); }
    }

    var extras = [];
    if (!known || e.type === "level_test" || e.type === "aggression") {
      var excluded = used.concat(["entry", "stop", "target", "result", "pnl_pct", "direction"]);
      extras = extraFields(e, excluded);
      if (!known) {
        if (has(e.setup_name)) extras.unshift("Ad: " + txt(e.setup_name));
      } else if (e.type === "level_test" && has(e.setup_name) && levelTitle(e).indexOf(txt(e.setup_name)) < 0) {
        extras.unshift("Ad: " + txt(e.setup_name));
      }
    }

    var trigBits = [];
    if (e.trigger_values && typeof e.trigger_values === "object") {
      Object.keys(e.trigger_values).forEach(function (k) {
        if (tvUsed.indexOf(k) >= 0) return;
        var v = e.trigger_values[k];
        if (!has(v)) return;
        trigBits.push(k + ": " + txt(v));
      });
    }

    var timeText = txt(e.time_utc3);
    if (!timeText && isNum(e.time_ms)) {
      try {
        var dt = new Date(Number(e.time_ms));
        if (isFinite(dt.getTime())) timeText = dt.toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      } catch (err) {}
    }
    var evTxt = e.evidence !== undefined ? formatEvidence(e.evidence) : (!known ? formatEvidence(null) : "");
    return "<div class='stx-sp-card " + (isTrade ? "stx-sp-trade" : "stx-sp-news") + "' data-sp-type='" + esc(txt(e.type, 120)) + "' style='border-left-color:" + tm.color + "'>" +
      "<div class='stx-sp-row1'><span class='stx-sp-time'>" + esc(timeText) + "</span>" + badges + "</div>" +
      "<div class='stx-sp-lbl'>" + esc(titleWithTrader) +
      (Array.isArray(e.combo_groups) && e.combo_groups.length ? " <small>[" + esc(txt(e.combo_groups)) + "]</small>" : "") + "</div>" +
      (infoBits.length ? "<div class='stx-sp-flow'>" + esc(infoBits.join(" · ")) + "</div>" : "") +
      (e.text_tr ? "<div class='stx-sp-txt'>" + esc(txt(e.text_tr, 4000)) + "</div>" : "") +
      (wallBits.length ? "<div class='stx-sp-wall'>" + esc(wallBits.join(" · ")) + "</div>" : "") +
      (extras.length ? "<div class='stx-sp-extra'>" + esc(extras.join(" · ")) + "</div>" : "") +
      (trigBits.length ? "<div class='stx-sp-trig'>" + esc(trigBits.join(" · ")) + "</div>" : "") +
      (e.mechanism ? "<div class='stx-sp-mech'>" + esc(txt(e.mechanism, 4000)) + "</div>" : "") +
      (plan.length ? "<div class='stx-sp-plan'>" + plan.join(" · ") + "</div>" : "") +
      (evTxt ? "<div class='stx-sp-ev'><b>Kanıt:</b> " + esc(txt(evTxt)) + "</div>" : "") +
      "</div>";
  }

  function safeRenderEvent(e) {
    try { return renderEvent(e); }
    catch (err) {
      var content = "";
      try { content = JSON.stringify(e); } catch (ignored) { content = ""; }
      return "<div class='stx-sp-card stx-sp-news'><div class='stx-sp-row1'><span class='stx-sp-info'>Akış haberi · bilgi</span></div>" +
        "<div class='stx-sp-lbl'>Diğer bilgi · " + esc(typeof e.type === "string" ? e.type : "türü belirtilmedi") + "</div>" +
        "<div class='stx-sp-extra'>" + esc((content || "").slice(0, 2000)) + "</div></div>";
    }
  }

  function render() {
    if (!panel) return;
    renderStatus();
    var hasOther = S.events.some(function (e) { return !knownType(e); });
    var other = panel.querySelector("[data-sp-f='group:other']");
    if (other) other.classList.toggle("hidden", !hasOther && cfg.filter !== "group:other");
    var flt = panel.querySelectorAll("[data-sp-f]");
    var valid = false;
    for (var j = 0; j < flt.length; j++) if (flt[j].getAttribute("data-sp-f") === cfg.filter) valid = true;
    if (!valid) cfg.filter = "all";
    for (var i = 0; i < flt.length; i++) {
      flt[i].classList.toggle("active", flt[i].getAttribute("data-sp-f") === cfg.filter);
    }
    var list = panel.querySelector("[data-sp-list]");
    if (!list) return;
    if (S.status === "error") {
      list.innerHTML = "<div class='stx-sp-empty warn'>" + esc(S.statusMsg) + "</div>";
      return;
    }
    if (!S.events.length) {
      list.innerHTML = "<div class='stx-sp-empty'>" + esc(S.statusMsg || "Henüz sinyal olayı yok (0 kayıt).") + "</div>";
      return;
    }
    var newest = S.events.slice().reverse();
    if (cfg.filter === "group:trades") newest = newest.filter(isTradeEvent);
    else if (cfg.filter === "group:info") newest = newest.filter(function (e) { return !isTradeEvent(e); });
    else if (cfg.filter === "group:other") newest = newest.filter(function (e) { return !knownType(e); });
    else if (cfg.filter !== "all") newest = newest.filter(function (e) { return e.type === cfg.filter; });
    if (!newest.length) {
      list.innerHTML = "<div class='stx-sp-empty'>Seçili filtrede olay yok.</div>";
      return;
    }
    // Separate sections with independent limits keep frequent flow news from hiding trade signals.
    var trades = newest.filter(isTradeEvent);
    var news = newest.filter(function (e) { return !isTradeEvent(e); });
    function section(kind, title, items) {
      if (!items.length) return "";
      return "<section class='stx-sp-section " + kind + "'><div class='stx-sp-section-title'>" + title +
        " <span>(" + items.length + (items.length > 120 ? "; son 120 gösteriliyor" : "") + ")</span></div>" +
        items.slice(0, 120).map(safeRenderEvent).join("") + "</section>";
    }
    var tradeHtml = section("trades", "İşlem sinyalleri · kâğıt üzerinde", trades);
    var newsHtml = section("news", "Akış haberi · bilgi (işlem değildir)", news);
    list.innerHTML = isTradeEvent(newest[0]) ? tradeHtml + newsHtml : newsHtml + tradeHtml;
  }

  function setOpen(next) {
    next = !!next;
    if (next === S.open) return;
    S.open = next;
    btn.classList.toggle("active", next);
    panel.classList.toggle("hidden", !next);
    if (!next) {
      clearInterval(S.timer); S.timer = null;
      clearChartLines();
      return;
    }
    render();
    poll();
    S.timer = setInterval(poll, POLL_MS);
  }

  function boot() {
    if (window.__strixSignalPanel || document.getElementById("stx-sp-panel")) return;
    if (!buildUi()) { setTimeout(boot, 800); return; }
    window.__strixSignalPanel = {
      state: function () { return S; },
      setOpen: setOpen,
      poll: poll,
      formatEvidence: formatEvidence,
      loadMock: function (payload) { applyPayload(payload); }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
