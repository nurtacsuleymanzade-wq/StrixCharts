/* StrixCharts · Sinyal Paneli (NCE-Trading-sistem signals.json feed, v2)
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
    aggression:  { label: "Agresyon",    color: "#f87171", trade: false }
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
      var dir = (tr.direction || "").toUpperCase();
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
    S.events = data.events.slice(-500);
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
    var filterBtns = "<button type='button' class='stx-sp-f' data-sp-f='all'>Tümü</button>" +
      Object.keys(TYPES).map(function (k) {
        return "<button type='button' class='stx-sp-f' data-sp-f='" + k + "'>" + esc(TYPES[k].label) + "</button>";
      }).join("");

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
    else if (S.status === "ok") parts.push("<b>" + S.events.length + "</b> olay");
    else if (S.status === "empty") parts.push("0 olay");
    else if (S.status === "error") parts.push("Bağlantı uyarısı");
    if (S.updated) parts.push("Güncelleme: " + esc(S.updated));
    meta.innerHTML = parts.join(" · ");
  }

  function renderEvent(e) {
    var tm = TYPES[e.type] || { label: e.type || "Olay", color: "#94a3b8", trade: false };
    var tLabel = e.setup_name || tm.label;
    var trType = e.trader_type && TRADER_LABELS[e.trader_type] ? TRADER_LABELS[e.trader_type] : (e.trader_type || "");
    var titleWithTrader = trType ? (tLabel + " · " + trType) : tLabel;
    var dir = e.direction ? String(e.direction).toUpperCase() : "";
    var dirCls = dir === "LONG" ? "long" : (dir === "SHORT" ? "short" : "");
    var isTrade = !!tm.trade;

    var badges = "<span class='stx-sp-badge' style='border-color:" + tm.color + ";color:" + tm.color + "'>" + esc(tm.label) + "</span>";
    if (dir) badges += "<span class='stx-sp-dir " + dirCls + "'>" + esc(dir) + "</span>";
    if (isTrade) badges += "<span class='stx-sp-paper'>kâğıt üzerinde</span>";
    if (e.result) {
      var resCls = e.result === "win" ? "win" : (e.result === "loss" ? "loss" : "be");
      var pnl = isFinite(Number(e.pnl_pct)) ? (" " + (Number(e.pnl_pct) > 0 ? "+" : "") + Number(e.pnl_pct).toFixed(2) + "%") : "";
      badges += "<span class='stx-sp-res " + resCls + "'>" + esc(String(e.result).toUpperCase() + pnl) + "</span>";
    }

    var plan = [];
    if (isFinite(Number(e.entry))) plan.push("<b>Giriş:</b> " + esc(fmtP(e.entry)));
    else if (isFinite(Number(e.price))) plan.push("<b>Fiyat:</b> " + esc(fmtP(e.price)));
    if (isFinite(Number(e.stop))) plan.push("<b>Stop:</b> " + esc(fmtP(e.stop)));
    if (isFinite(Number(e.target))) plan.push("<b>Hedef:</b> " + esc(fmtP(e.target)));

    var wallBits = [];
    if (e.side) wallBits.push(e.side === "bid" ? "Alış duvarı" : "Satış duvarı");
    if (isFinite(Number(e.btc))) wallBits.push(fmtNum(e.btc) + " BTC");
    if (isFinite(Number(e.usd))) wallBits.push(fmtUsd(e.usd));
    if (isFinite(Number(e.x_median))) wallBits.push(fmtNum(e.x_median) + "× medyan");
    if (isFinite(Number(e.dist_pct))) wallBits.push("mesafe %" + fmtNum(e.dist_pct));
    if (e.gone_how) wallBits.push(e.gone_how === "cekildi" ? "çekildi" : (e.gone_how === "yendi" ? "yendi" : e.gone_how));

    var trigBits = [];
    if (e.trigger_values && typeof e.trigger_values === "object") {
      Object.keys(e.trigger_values).forEach(function (k) {
        trigBits.push(k + ": " + fmtNum(e.trigger_values[k]));
      });
    }

    var evTxt = e.evidence !== undefined ? formatEvidence(e.evidence) : "";
    return "<div class='stx-sp-card' style='border-left-color:" + tm.color + "'>" +
      "<div class='stx-sp-row1'><span class='stx-sp-time'>" + esc(e.time_utc3 || "") + "</span>" + badges + "</div>" +
      "<div class='stx-sp-lbl'>" + esc(titleWithTrader) +
      (Array.isArray(e.combo_groups) && e.combo_groups.length ? " <small>[" + esc(e.combo_groups.join(" + ")) + "]</small>" : "") + "</div>" +
      (e.text_tr ? "<div class='stx-sp-txt'>" + esc(e.text_tr) + "</div>" : "") +
      (wallBits.length ? "<div class='stx-sp-wall'>" + esc(wallBits.join(" · ")) + "</div>" : "") +
      (trigBits.length ? "<div class='stx-sp-trig'>" + esc(trigBits.join(" · ")) + "</div>" : "") +
      (e.mechanism ? "<div class='stx-sp-mech'>" + esc(e.mechanism) + "</div>" : "") +
      (plan.length ? "<div class='stx-sp-plan'>" + plan.join(" · ") + "</div>" : "") +
      (evTxt ? "<div class='stx-sp-ev'><b>Kanıt:</b> " + esc(evTxt) + "</div>" : "") +
      "</div>";
  }

  function render() {
    if (!panel) return;
    renderStatus();
    var flt = panel.querySelectorAll("[data-sp-f]");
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
    if (cfg.filter !== "all") {
      newest = newest.filter(function (e) { return e.type === cfg.filter; });
    }
    if (!newest.length) {
      list.innerHTML = "<div class='stx-sp-empty'>Seçili filtrede olay yok.</div>";
      return;
    }
    list.innerHTML = newest.slice(0, 120).map(renderEvent).join("");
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
