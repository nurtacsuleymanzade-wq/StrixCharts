/* StrixCharts · Fixed-Range Volume Profile & TPO (Market Profile) Drawing Tool (v1)
 *
 * Reuses the existing left drawing toolbar (#draw-bar). Starts idle (no overlay until drawn).
 *  - Drag across any time range on the chart to place a fixed-range profile.
 *  - Toggle each range between VP (Volume Profile) and TPO (30-min letter Market Profile,
 *    auto-adapting to the closest sensible period on higher timeframes).
 *  - Computes and labels POC, VAH, and VAL (70% Value Area).
 *  - Move (drag header), resize left/right edges, or delete each range.
 *  - Always releases chart pan/zoom on pointerup, pointercancel, and Escape.
 */
(function () {
  "use strict";

  var LS = "strix_range_profiles_v1";
  var LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  var PERIOD_COLORS = ["#38bdf8", "#34d399", "#fbbf24", "#f472b6", "#a78bfa", "#fb923c", "#2dd4bf", "#facc15"];

  var S = {
    sym: "",
    activeTool: false,
    items: [],          // [{id, t1, t2, mode:'vp'|'tpo'}]
    selectedId: null,
    drag: null,         // {kind:'create'|'move'|'left'|'right', id, startX, origT1, origT2, t1, t2, ptrId}
    raf: 0
  };

  function getSymbol() {
    var sel = document.getElementById("symbol");
    if (sel && sel.value) return sel.value.toUpperCase();
    return (new URLSearchParams(location.search).get("symbol") || "BTCUSDT").toUpperCase();
  }
  function of() { return window.orderflow || null; }
  function getCandles() {
    var o = of();
    return o && o.candles && o.candles.t && o.candles.t.length > 1 ? o.candles : null;
  }
  function fmtP(v) {
    if (!isFinite(v)) return "—";
    var dec = v >= 1000 ? 1 : (v >= 1 ? 2 : 5);
    return v.toLocaleString("tr-TR", { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }
  function loadItems(sym) {
    try {
      var all = JSON.parse(localStorage.getItem(LS) || "{}");
      var arr = all && Array.isArray(all[sym]) ? all[sym] : [];
      return arr.filter(function (x) { return x && isFinite(x.t1) && isFinite(x.t2) && x.t2 > x.t1; });
    } catch (e) { return []; }
  }
  function saveItems() {
    if (!S.sym) return;
    try {
      var all = JSON.parse(localStorage.getItem(LS) || "{}");
      if (!all || typeof all !== "object") all = {};
      all[S.sym] = S.items.slice(0, 20);
      localStorage.setItem(LS, JSON.stringify(all));
    } catch (e) {}
  }

  // Time <-> X helpers (handles timestamps between candles smoothly)
  function xOfTime(ts, c, tsec) {
    var t = c.t, n = t.length;
    if (tsec <= t[0]) return ts.timeToCoordinate(t[0]);
    if (tsec >= t[n - 1]) {
      var xLast = ts.timeToCoordinate(t[n - 1]);
      var xPrev = ts.timeToCoordinate(t[n - 2]);
      if (xLast == null || xPrev == null) return xLast;
      var step = Math.max(1, t[n - 1] - t[n - 2]);
      return xLast + (xLast - xPrev) * Math.min(2, (tsec - t[n - 1]) / step);
    }
    var lo = 0, hi = n - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (t[mid] <= tsec) lo = mid; else hi = mid - 1; }
    var xi = ts.timeToCoordinate(t[lo]);
    var xj = lo + 1 < n ? ts.timeToCoordinate(t[lo + 1]) : null;
    if (xi == null) return xj;
    if (xj == null) return xi;
    var span = Math.max(1, t[lo + 1] - t[lo]);
    return xi + (xj - xi) * ((tsec - t[lo]) / span);
  }
  function timeOfX(ts, c, x) {
    var t = ts.coordinateToTime(x);
    if (typeof t === "number" && isFinite(t)) return t;
    // fallback: nearest candle by logical index
    var log = ts.coordinateToLogical(x);
    if (typeof log === "number" && isFinite(log)) {
      var idx = Math.max(0, Math.min(c.t.length - 1, Math.round(log)));
      return c.t[idx];
    }
    return null;
  }

  // ------------------------------------------------------------------ Profile math (VP & TPO)
  function computeProfile(c, t1, t2, mode) {
    var loT = Math.min(t1, t2), hiT = Math.max(t1, t2);
    var idxs = [];
    var pLo = Infinity, pHi = -Infinity;
    for (var i = 0; i < c.t.length; i++) {
      if (c.t[i] >= loT && c.t[i] <= hiT) {
        idxs.push(i);
        if (c.l[i] < pLo) pLo = c.l[i];
        if (c.h[i] > pHi) pHi = c.h[i];
      }
    }
    if (!idxs.length || !(pHi > pLo)) return null;

    var nb = mode === "tpo" ? 28 : 36;
    var step = (pHi - pLo) / nb;
    if (!(step > 0)) return null;

    var barStep = c.t.length > 1 ? Math.max(1, c.t[c.t.length - 1] - c.t[c.t.length - 2]) : 60;
    // TPO uses 30-min letter periods, or closest sensible period if candle timeframe > 30m
    var tpoSec = barStep <= 1800 ? 1800 : barStep;
    var tpoLabel = tpoSec === 1800 ? "30dk" : (tpoSec < 3600 ? Math.round(tpoSec / 60) + "dk" : (tpoSec < 86400 ? Math.round(tpoSec / 3600) + "s" : Math.round(tpoSec / 86400) + "g"));

    var counts = new Array(nb).fill(0);
    var rowLetters = mode === "tpo" ? Array.from({ length: nb }, function () { return []; }) : null;

    if (mode === "tpo") {
      var periods = [];
      var pMap = {};
      idxs.forEach(function (i) {
        var pk = Math.floor((c.t[i] - loT) / tpoSec);
        if (!pMap[pk]) { pMap[pk] = { k: pk, lo: c.l[i], hi: c.h[i] }; periods.push(pMap[pk]); }
        else { if (c.l[i] < pMap[pk].lo) pMap[pk].lo = c.l[i]; if (c.h[i] > pMap[pk].hi) pMap[pk].hi = c.h[i]; }
      });
      periods.sort(function (a, b) { return a.k - b.k; });
      periods.forEach(function (pr, pi) {
        var ch = LETTERS[pi % LETTERS.length];
        var b0 = Math.max(0, Math.min(nb - 1, Math.floor((pr.lo - pLo) / step)));
        var b1 = Math.max(0, Math.min(nb - 1, Math.floor((pr.hi - pLo) / step)));
        for (var b = b0; b <= b1; b++) {
          counts[b] += 1;
          rowLetters[b].push({ ch: ch, pi: pi });
        }
      });
    } else {
      idxs.forEach(function (i) {
        var vol = Math.max(0, Number(c.v[i]) || 0);
        if (!(vol > 0)) vol = 1;
        var b0 = Math.max(0, Math.min(nb - 1, Math.floor((c.l[i] - pLo) / step)));
        var b1 = Math.max(0, Math.min(nb - 1, Math.floor((c.h[i] - pLo) / step)));
        var span = b1 - b0 + 1;
        var per = vol / span;
        for (var b = b0; b <= b1; b++) counts[b] += per;
      });
    }

    var total = 0, pocBin = 0, maxVal = 0;
    for (var b = 0; b < nb; b++) {
      total += counts[b];
      if (counts[b] > maxVal) { maxVal = counts[b]; pocBin = b; }
    }
    if (!(total > 0)) return null;

    // 70% Value Area expansion from POC
    var vaTarget = total * 0.70;
    var vaSum = counts[pocBin];
    var vaLo = pocBin, vaHi = pocBin;
    while (vaSum < vaTarget && (vaLo > 0 || vaHi < nb - 1)) {
      var upVal = vaHi + 1 < nb ? counts[vaHi + 1] : -1;
      var dnVal = vaLo - 1 >= 0 ? counts[vaLo - 1] : -1;
      if (upVal >= dnVal && vaHi + 1 < nb) { vaHi++; vaSum += counts[vaHi]; }
      else if (vaLo - 1 >= 0) { vaLo--; vaSum += counts[vaLo]; }
      else break;
    }

    return {
      nb: nb, pLo: pLo, pHi: pHi, step: step,
      counts: counts, maxVal: maxVal, total: total,
      pocBin: pocBin, poc: pLo + (pocBin + 0.5) * step,
      vaLo: vaLo, vaHi: vaHi,
      val: pLo + vaLo * step, vah: pLo + (vaHi + 1) * step,
      rowLetters: rowLetters, tpoLabel: tpoLabel, bars: idxs.length
    };
  }

  // ------------------------------------------------------------------ Chart lock helpers (always safe)
  function lockChart(lock) {
    var o = of();
    if (!o || !o.chart) return;
    o.chart.applyOptions({ handleScroll: !lock, handleScale: !lock });
  }
  function setToolActive(on) {
    S.activeTool = !!on;
    if (toolBtn) toolBtn.classList.toggle("active", S.activeTool);
    var chartEl = document.getElementById("chart");
    if (chartEl) chartEl.style.cursor = S.activeTool ? "crosshair" : "";
    if (hintEl) hintEl.classList.toggle("hidden", !S.activeTool);
    if (S.activeTool) {
      // switch core drawing tool back to select so we don't collide
      var o = of();
      if (o && o.drawings && o.drawings.setTool) o.drawings.setTool("select");
    }
  }
  function endDrag() {
    if (!S.drag) return;
    var d = S.drag;
    S.drag = null;
    try { if (d.ptrId != null && chartWrap) chartWrap.releasePointerCapture(d.ptrId); } catch (e) {}
    lockChart(false);
    saveItems();
  }

  // ------------------------------------------------------------------ DOM & Controls
  var canvas = null, controlsLayer = null, toolBtn = null, hintEl = null, chartWrap = null;
  var ctrlNodes = {};

  function buildUi() {
    var drawBar = document.getElementById("draw-bar");
    var chartEl = document.getElementById("chart");
    chartWrap = document.querySelector(".chart-wrap");
    if (!drawBar || !chartEl || !chartWrap) return false;

    canvas = document.createElement("canvas");
    canvas.className = "stx-canvas stx-rp-overlay";
    chartEl.appendChild(canvas);

    controlsLayer = document.createElement("div");
    controlsLayer.className = "stx-rp-controls";
    chartEl.appendChild(controlsLayer);

    hintEl = document.createElement("div");
    hintEl.className = "stx-rp-hint hidden";
    hintEl.textContent = "Sabit Aralık Profili (VP / TPO): grafikte sürükleyerek aralık seç · Esc iptal";
    chartWrap.appendChild(hintEl);

    toolBtn = document.createElement("button");
    toolBtn.id = "draw-range-profile";
    toolBtn.type = "button";
    toolBtn.className = "btn icon";
    toolBtn.title = "Sabit Aralık Profili (VP / TPO): sürükleyerek aralık seç, POC/VAH/VAL göster";
    toolBtn.innerHTML = "<svg viewBox='0 0 16 16' width='16' height='16' fill='none' stroke='currentColor' stroke-width='1.4' stroke-linecap='round'><rect x='2' y='2.5' width='12' height='11' rx='1' stroke-opacity='.55'/><path d='M3.5 5h4.5M3.5 8h8M3.5 11h5.5' stroke-width='1.8'/></svg>";
    var sep = drawBar.querySelector(".draw-sep");
    if (sep) drawBar.insertBefore(toolBtn, sep);
    else drawBar.appendChild(toolBtn);

    toolBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      toolBtn.blur();
      setToolActive(!S.activeTool);
    });

    // If user clicks any other drawing tool, deactivate range-profile mode
    drawBar.addEventListener("click", function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest("[data-tool]") : null;
      if (b && S.activeTool) setToolActive(false);
    });

    chartWrap.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("keydown", function (e) {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || "")) return;
      if (e.key === "Escape") {
        if (S.drag && S.drag.kind === "create") { S.drag = null; lockChart(false); }
        else endDrag();
        setToolActive(false);
        S.selectedId = null;
      } else if ((e.key === "Delete" || e.key === "Backspace") && S.selectedId) {
        deleteItem(S.selectedId);
      }
    });

    S.sym = getSymbol();
    S.items = loadItems(S.sym);
    loop();
    return true;
  }

  function deleteItem(id) {
    S.items = S.items.filter(function (x) { return x.id !== id; });
    if (S.selectedId === id) S.selectedId = null;
    if (ctrlNodes[id]) { ctrlNodes[id].remove(); delete ctrlNodes[id]; }
    saveItems();
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    if (!S.activeTool) return;
    if (e.target && e.target.closest && e.target.closest(".draw-bar, .stx-rp-hdr, .stx-fp, .stx-bt-panel, #stx-gz-card, #stx-ap-card")) return;
    var o = of(), c = getCandles();
    var chartEl = document.getElementById("chart");
    if (!o || !o.chart || !c || !chartEl) return;
    var rect = chartEl.getBoundingClientRect();
    var x = e.clientX - rect.left;
    if (x < 0 || x > rect.width - 60 || e.clientY < rect.top || e.clientY > rect.bottom) return;
    var t = timeOfX(o.chart.timeScale(), c, x);
    if (t == null) return;
    e.preventDefault();
    e.stopPropagation();
    lockChart(true);
    try { chartWrap.setPointerCapture(e.pointerId); } catch (err) {}
    S.drag = { kind: "create", startX: x, t1: t, t2: t, ptrId: e.pointerId };
  }

  function onPointerMove(e) {
    if (!S.drag) return;
    var o = of(), c = getCandles();
    var chartEl = document.getElementById("chart");
    if (!o || !o.chart || !c || !chartEl) return;
    var rect = chartEl.getBoundingClientRect();
    var x = Math.max(0, Math.min(rect.width - 64, e.clientX - rect.left));
    var ts = o.chart.timeScale();
    var t = timeOfX(ts, c, x);
    if (t == null) return;

    if (S.drag.kind === "create") {
      S.drag.t2 = t;
    } else {
      var item = S.items.find(function (it) { return it.id === S.drag.id; });
      if (!item) return;
      if (S.drag.kind === "move") {
        var dt = t - S.drag.startT;
        item.t1 = S.drag.origT1 + dt;
        item.t2 = S.drag.origT2 + dt;
      } else if (S.drag.kind === "left") {
        item.t1 = Math.min(t, S.drag.origT2 - 60);
      } else if (S.drag.kind === "right") {
        item.t2 = Math.max(t, S.drag.origT1 + 60);
      }
    }
  }

  function onPointerUp(e) {
    if (!S.drag) return;
    var d = S.drag;
    if (d.kind === "create") {
      var loT = Math.min(d.t1, d.t2), hiT = Math.max(d.t1, d.t2);
      if (hiT - loT >= 60) {
        var id = "rp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        S.items.push({ id: id, t1: loT, t2: hiT, mode: "vp" });
        S.selectedId = id;
      }
      endDrag();
      setToolActive(false);
    } else {
      endDrag();
    }
  }

  function startItemDrag(ev, item, kind) {
    if (ev.button !== 0) return;
    var o = of(), c = getCandles();
    var chartEl = document.getElementById("chart");
    if (!o || !o.chart || !c || !chartEl) return;
    var rect = chartEl.getBoundingClientRect();
    var x = ev.clientX - rect.left;
    var t = timeOfX(o.chart.timeScale(), c, x);
    if (t == null) return;
    ev.preventDefault();
    ev.stopPropagation();
    S.selectedId = item.id;
    lockChart(true);
    try { chartWrap.setPointerCapture(ev.pointerId); } catch (err) {}
    S.drag = { kind: kind, id: item.id, startX: x, startT: t, origT1: item.t1, origT2: item.t2, ptrId: ev.pointerId };
  }

  function syncHeaderControl(item, x1, x2, yTop, prof) {
    var el = ctrlNodes[item.id];
    if (!el) {
      el = document.createElement("div");
      el.className = "stx-rp-hdr";
      el.innerHTML =
        "<span class='stx-rp-edge left' data-rp-edge='left' title='Sol kenarı sürükle'>⋮</span>" +
        "<span class='stx-rp-drag' data-rp-move title='Aralığı sürükleyerek taşı'>⇄</span>" +
        "<button type='button' class='stx-rp-mode' data-rp-mode title='VP / TPO arasında geçiş yap'></button>" +
        "<span class='stx-rp-meta' data-rp-meta></span>" +
        "<button type='button' class='stx-rp-del' data-rp-del title='Profili sil'>✕</button>" +
        "<span class='stx-rp-edge right' data-rp-edge='right' title='Sağ kenarı sürükle'>⋮</span>";
      controlsLayer.appendChild(el);
      ctrlNodes[item.id] = el;

      el.querySelector("[data-rp-mode]").addEventListener("click", function (ev) {
        ev.stopPropagation();
        item.mode = item.mode === "vp" ? "tpo" : "vp";
        S.selectedId = item.id;
        saveItems();
      });
      el.querySelector("[data-rp-del]").addEventListener("click", function (ev) {
        ev.stopPropagation();
        deleteItem(item.id);
      });
      el.querySelector("[data-rp-move]").addEventListener("pointerdown", function (ev) { startItemDrag(ev, item, "move"); });
      el.querySelector("[data-rp-edge='left']").addEventListener("pointerdown", function (ev) { startItemDrag(ev, item, "left"); });
      el.querySelector("[data-rp-edge='right']").addEventListener("pointerdown", function (ev) { startItemDrag(ev, item, "right"); });
    }
    var btn = el.querySelector("[data-rp-mode]");
    var meta = el.querySelector("[data-rp-meta]");
    btn.textContent = item.mode === "vp" ? "VP" : "TPO";
    btn.classList.toggle("tpo", item.mode === "tpo");
    meta.textContent = item.mode === "tpo" ? (prof ? prof.tpoLabel : "30dk") : "70% VA";
    el.classList.toggle("selected", S.selectedId === item.id);
    var left = Math.max(4, Math.min(x1, x2));
    var top = Math.max(6, yTop - 24);
    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
    el.style.display = "flex";
  }

  // ------------------------------------------------------------------ Drawing
  function draw() {
    var sym = getSymbol();
    if (sym !== S.sym) {
      S.sym = sym;
      Object.keys(ctrlNodes).forEach(function (k) { ctrlNodes[k].remove(); delete ctrlNodes[k]; });
      S.items = loadItems(sym);
      S.selectedId = null;
    }

    var el = document.getElementById("chart");
    var o = of(), c = getCandles();
    if (!el || !canvas) return;
    var w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw; canvas.height = ph;
      canvas.style.width = w + "px"; canvas.style.height = h + "px";
    }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!o || !o.chart || !o.candleSeries || !c) {
      Object.keys(ctrlNodes).forEach(function (k) { ctrlNodes[k].style.display = "none"; });
      return;
    }

    var ts = o.chart.timeScale(), series = o.candleSeries;
    var rightEdge = w - 64;
    var seen = {};

    // Preview while dragging to create
    if (S.drag && S.drag.kind === "create") {
      var px1 = xOfTime(ts, c, Math.min(S.drag.t1, S.drag.t2));
      var px2 = xOfTime(ts, c, Math.max(S.drag.t1, S.drag.t2));
      if (px1 != null && px2 != null) {
        ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
        ctx.strokeStyle = "rgba(56, 189, 248, 0.75)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(px1, 8, Math.max(2, px2 - px1), h - 32);
        ctx.strokeRect(px1, 8, Math.max(2, px2 - px1), h - 32);
        ctx.setLineDash([]);
      }
    }

    S.items.forEach(function (item) {
      seen[item.id] = true;
      var x1 = xOfTime(ts, c, Math.min(item.t1, item.t2));
      var x2 = xOfTime(ts, c, Math.max(item.t1, item.t2));
      if (x1 == null || x2 == null || x2 < 0 || x1 > rightEdge) {
        if (ctrlNodes[item.id]) ctrlNodes[item.id].style.display = "none";
        return;
      }
      var prof = computeProfile(c, item.t1, item.t2, item.mode);
      if (!prof) {
        if (ctrlNodes[item.id]) ctrlNodes[item.id].style.display = "none";
        return;
      }

      var yTop = series.priceToCoordinate(prof.pHi);
      var yBot = series.priceToCoordinate(prof.pLo);
      if (yTop == null || yBot == null) return;
      var boxL = Math.max(0, Math.min(x1, x2));
      var boxR = Math.min(rightEdge, Math.max(x1, x2));
      var boxW = Math.max(16, boxR - boxL);
      var boxH = Math.max(12, yBot - yTop);

      // Subtle range backdrop & vertical borders
      ctx.fillStyle = item.mode === "tpo" ? "rgba(129, 140, 248, 0.06)" : "rgba(56, 189, 248, 0.06)";
      ctx.fillRect(boxL, yTop, boxW, boxH);
      ctx.strokeStyle = S.selectedId === item.id ? "rgba(250, 204, 21, 0.75)" : "rgba(148, 163, 184, 0.35)";
      ctx.lineWidth = 1;
      ctx.strokeRect(boxL, yTop, boxW, boxH);

      var maxBarW = Math.min(boxW * 0.78, 220);

      if (item.mode === "tpo") {
        var maxLetters = Math.max(1, prof.maxVal);
        var cellW = Math.max(5, Math.min(11, maxBarW / maxLetters));
        for (var b = 0; b < prof.nb; b++) {
          var y1 = series.priceToCoordinate(prof.pLo + (b + 1) * prof.step);
          var y2 = series.priceToCoordinate(prof.pLo + b * prof.step);
          if (y1 == null || y2 == null) continue;
          var rh = Math.max(1, Math.abs(y2 - y1));
          var inVa = b >= prof.vaLo && b <= prof.vaHi;
          var letters = prof.rowLetters[b];
          if (!letters.length) continue;
          if (inVa) {
            ctx.fillStyle = "rgba(129, 140, 248, 0.14)";
            ctx.fillRect(boxL + 1, Math.min(y1, y2), letters.length * cellW, rh);
          }
          ctx.font = "700 " + Math.max(7, Math.min(10, Math.floor(rh - 1))) + "px ui-monospace, monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          var yc = (y1 + y2) / 2;
          for (var li = 0; li < letters.length; li++) {
            var lx = boxL + 2 + li * cellW;
            if (lx > boxR - 4) break;
            var col = PERIOD_COLORS[letters[li].pi % PERIOD_COLORS.length];
            if (rh >= 8 && cellW >= 7) {
              ctx.fillStyle = col;
              ctx.fillText(letters[li].ch, lx, yc);
            } else {
              ctx.fillStyle = col;
              ctx.fillRect(lx, Math.min(y1, y2) + 0.5, Math.max(3, cellW - 1), Math.max(1.5, rh - 1));
            }
          }
        }
      } else {
        for (var b2 = 0; b2 < prof.nb; b2++) {
          var yy1 = series.priceToCoordinate(prof.pLo + (b2 + 1) * prof.step);
          var yy2 = series.priceToCoordinate(prof.pLo + b2 * prof.step);
          if (yy1 == null || yy2 == null) continue;
          var bw = (prof.counts[b2] / prof.maxVal) * maxBarW;
          var inV = b2 >= prof.vaLo && b2 <= prof.vaHi;
          ctx.fillStyle = b2 === prof.pocBin ? "rgba(250, 204, 21, 0.78)"
            : (inV ? "rgba(56, 189, 248, 0.55)" : "rgba(100, 116, 139, 0.30)");
          ctx.fillRect(boxL + 1, Math.min(yy1, yy2) + 0.5, Math.max(1, bw), Math.max(1, Math.abs(yy2 - yy1) - 1));
        }
      }

      // Draw POC, VAH, VAL lines and badges
      function drawKeyLine(price, label, color, dashed) {
        var y = series.priceToCoordinate(price);
        if (y == null || y < 2 || y > h - 18) return;
        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = dashed ? 1.1 : 1.8;
        if (dashed) ctx.setLineDash([4, 3]);
        ctx.moveTo(boxL, y);
        ctx.lineTo(boxR, y);
        ctx.stroke();
        ctx.setLineDash([]);
        var txt = label + " " + fmtP(price);
        ctx.font = "700 9.5px Inter, system-ui, sans-serif";
        var tw = ctx.measureText(txt).width + 8;
        var lx = Math.min(rightEdge - tw - 2, boxR - tw - 2);
        if (lx < boxL + 2) lx = boxL + 2;
        ctx.fillStyle = "rgba(10, 14, 22, 0.88)";
        ctx.fillRect(lx, y - 7, tw, 13);
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(lx, y - 7, tw, 13);
        ctx.fillStyle = color;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(txt, lx + 4, y - 0.5);
        ctx.restore();
      }

      drawKeyLine(prof.vah, "VAH", "#38bdf8", true);
      drawKeyLine(prof.poc, "POC", "#facc15", false);
      drawKeyLine(prof.val, "VAL", "#34d399", true);

      syncHeaderControl(item, boxL, boxR, yTop, prof);
    });

    Object.keys(ctrlNodes).forEach(function (k) {
      if (!seen[k]) { ctrlNodes[k].remove(); delete ctrlNodes[k]; }
    });
  }

  function loop() {
    draw();
    S.raf = requestAnimationFrame(loop);
  }

  function boot() {
    if (!buildUi()) { setTimeout(boot, 800); return; }
    window.__strixRangeProfile = {
      state: function () { return S; },
      setToolActive: setToolActive,
      addRange: function (t1, t2, mode) {
        var id = "rp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        S.items.push({ id: id, t1: Math.min(t1, t2), t2: Math.max(t1, t2), mode: mode === "tpo" ? "tpo" : "vp" });
        S.selectedId = id;
        saveItems();
        return id;
      },
      toggleMode: function (id) {
        var it = S.items.find(function (x) { return x.id === id; });
        if (it) { it.mode = it.mode === "vp" ? "tpo" : "vp"; saveItems(); }
      },
      deleteItem: deleteItem,
      clearAll: function () { S.items = []; S.selectedId = null; saveItems(); }
    };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
