/* StrixCharts · Isı Haritası paneli (v1)
 * Floating, toggleable panel that starts closed and shows ./heatmap.html in an iframe.
 * The iframe is created on first open (so the heatmap's exchange connections start only then)
 * and removed on close. Draggable by its header, resizable from the bottom-right corner.
 */
(function () {
  "use strict";
  var SRC = "./heatmap.html";
  var LS = "strix_heatmap_panel_v1";
  var btn = null, panel = null, open = false, placed = false;

  function loadCfg() { try { return JSON.parse(localStorage.getItem(LS) || "{}") || {}; } catch (e) { return {}; } }
  function saveCfg() {
    if (!panel) return;
    var r = panel.getBoundingClientRect();
    try { localStorage.setItem(LS, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) })); } catch (e) {}
  }

  function buildUi() {
    var tb = document.querySelector(".tb-features");
    if (!tb) return false;
    if (document.getElementById("hmx-toggle")) return true;

    btn = document.createElement("button");
    btn.id = "hmx-toggle";
    btn.type = "button";
    btn.className = "btn stx-hmx-btn";
    btn.textContent = "Isı Haritası ▾";
    btn.title = "Çoklu borsa likidite ısı haritası (başlangıçta kapalı)";
    tb.appendChild(btn);

    panel = document.createElement("div");
    panel.id = "stx-hmx-panel";
    panel.className = "stx-hmx-panel hidden";
    panel.innerHTML =
      "<div class='stx-hmx-head'>" +
      "<div class='stx-hmx-title'>🔥 Isı Haritası <span>BTCUSDT · Binance, Bybit, OKX, Gate, Deribit</span></div>" +
      "<div class='stx-hmx-acts'>" +
      "<a data-hmx-new href='" + SRC + "' target='_blank' rel='noopener' title='Ayrı sekmede aç'>↗</a>" +
      "<button type='button' data-hmx-close title='Kapat'>✕</button>" +
      "</div></div>" +
      "<div class='stx-hmx-body' data-hmx-body></div>" +
      "<div class='stx-hmx-resize' data-hmx-resize title='Boyutu değiştir'></div>";
    document.body.appendChild(panel);

    makeDrag(panel, panel.querySelector(".stx-hmx-head"));
    makeResize(panel, panel.querySelector("[data-hmx-resize]"));
    btn.addEventListener("click", function (ev) { ev.stopPropagation(); setOpen(!open); });
    panel.querySelector("[data-hmx-close]").addEventListener("click", function () { setOpen(false); });
    window.addEventListener("resize", function () { if (open) clamp(); });
    return true;
  }

  function place() {
    if (placed) return;
    placed = true;
    var cfg = loadCfg();
    var w = cfg.w || Math.min(1100, Math.round(window.innerWidth * 0.8));
    var h = cfg.h || Math.min(720, Math.round(window.innerHeight * 0.78));
    panel.style.width = Math.max(360, w) + "px";
    panel.style.height = Math.max(240, h) + "px";
    if (typeof cfg.left === "number" && typeof cfg.top === "number") {
      panel.style.left = cfg.left + "px";
      panel.style.top = cfg.top + "px";
    } else {
      var top = 110, hd = document.querySelector("header.toolbar");
      if (hd) top = Math.round(hd.getBoundingClientRect().bottom) + 10;
      panel.style.top = top + "px";
      panel.style.left = Math.max(8, Math.round((window.innerWidth - panel.offsetWidth) / 2)) + "px";
    }
    clamp();
  }

  function clamp() {
    var r = panel.getBoundingClientRect();
    panel.style.left = Math.max(0, Math.min(window.innerWidth - 80, r.left)) + "px";
    panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, r.top)) + "px";
  }

  function setOpen(v) {
    open = !!v;
    if (open) {
      panel.classList.remove("hidden");
      place();
      var body = panel.querySelector("[data-hmx-body]");
      if (!body.querySelector("iframe")) {
        var f = document.createElement("iframe");
        f.src = SRC;
        f.title = "Likidite ısı haritası";
        f.setAttribute("loading", "eager");
        body.appendChild(f);
      }
    } else {
      var old = panel.querySelector("iframe");
      if (old) old.remove();
    }
    panel.classList.toggle("hidden", !open);
    btn.classList.toggle("active", open);
    btn.textContent = open ? "Isı Haritası ▴" : "Isı Haritası ▾";
  }

  function makeDrag(el, handle) {
    handle.addEventListener("mousedown", function (e) {
      if (e.target.closest("button, a")) return;
      var r = el.getBoundingClientRect();
      var dx = e.clientX - r.left, dy = e.clientY - r.top;
      el.classList.add("stx-hmx-interacting");
      function mv(ev) {
        el.style.left = Math.max(0, Math.min(window.innerWidth - 60, ev.clientX - dx)) + "px";
        el.style.top = Math.max(0, Math.min(window.innerHeight - 30, ev.clientY - dy)) + "px";
      }
      function up() { el.classList.remove("stx-hmx-interacting"); saveCfg(); window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
      window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
      e.preventDefault();
    });
  }

  function makeResize(el, grip) {
    grip.addEventListener("mousedown", function (e) {
      var r = el.getBoundingClientRect();
      var sx = e.clientX, sy = e.clientY, sw = r.width, sh = r.height;
      el.classList.add("stx-hmx-interacting");
      function mv(ev) {
        el.style.width = Math.max(360, sw + ev.clientX - sx) + "px";
        el.style.height = Math.max(240, sh + ev.clientY - sy) + "px";
      }
      function up() { el.classList.remove("stx-hmx-interacting"); saveCfg(); window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
      window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
      e.preventDefault();
      e.stopPropagation();
    });
  }

  function boot() {
    if (buildUi()) return;
    var tries = 0;
    var t = setInterval(function () { tries++; if (buildUi() || tries > 40) clearInterval(t); }, 250);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  window.StrixHeatmapPanel = { open: function () { setOpen(true); }, close: function () { setOpen(false); }, isOpen: function () { return open; } };
})();
