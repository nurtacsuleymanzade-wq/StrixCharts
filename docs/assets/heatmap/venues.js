/* Strix liquidity heatmap — multi-venue books, trades, liquidations.
 *
 * Venues reused from the site's existing multi-exchange feed
 * (docs/assets/strix-pro-suite.js, connectMultiExchangeWs):
 *   Binance, Bybit, OKX, Gate, Deribit.
 * Instrument names, ping payloads and contract multipliers follow that file,
 * with contract size refreshed from each venue's public instruments endpoint.
 *
 * Each feed keeps its own local book with that venue's sync rules and resyncs
 * on a gap. Sizes are normalised to BTC and USD notional on a shared price.
 */
(function (global) {
  "use strict";

  var SYMBOL = "BTCUSDT";
  var BASE = "BTC";

  function now() { return Date.now(); }

  var restPref = {};
  function fetchJson(urls) {
    var list = (Array.isArray(urls) ? urls : [urls]).slice();
    var prefKey = list[0];
    if (restPref[prefKey]) {
      list = [restPref[prefKey]].concat(list.filter(function (u) { return u !== restPref[prefKey]; }));
    }
    var i = 0;
    function next() {
      if (i >= list.length) return Promise.reject(new Error("snapshot failed"));
      var url = list[i++];
      return fetch(url, { cache: "no-store" }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json().then(function (j) {
          restPref[prefKey] = url;
          return j;
        });
      }).catch(function () { return next(); });
    }
    return next();
  }

  function Book() {
    this.bids = new Map();
    this.asks = new Map();
  }
  Book.prototype.clear = function () { this.bids.clear(); this.asks.clear(); };
  Book.prototype.set = function (side, price, qty) {
    var m = side === "bid" ? this.bids : this.asks;
    if (!(qty > 0)) m.delete(price);
    else m.set(price, qty);
  };
  Book.prototype.load = function (bids, asks) {
    this.clear();
    for (var i = 0; i < bids.length; i++) if (bids[i][1] > 0) this.bids.set(bids[i][0], bids[i][1]);
    for (var j = 0; j < asks.length; j++) if (asks[j][1] > 0) this.asks.set(asks[j][0], asks[j][1]);
  };
  Book.prototype.bestBid = function () {
    var x = -Infinity;
    this.bids.forEach(function (_q, p) { if (p > x) x = p; });
    return x;
  };
  Book.prototype.bestAsk = function () {
    var x = Infinity;
    this.asks.forEach(function (_q, p) { if (p < x) x = p; });
    return x;
  };
  Book.prototype.reach = function () {
    var bb = this.bestBid(), ba = this.bestAsk();
    var mid = (isFinite(bb) && isFinite(ba)) ? (bb + ba) / 2 : 0;
    var bidLo = Infinity, askHi = -Infinity, n = 0;
    this.bids.forEach(function (_q, p) {
      if (mid && p < mid * 0.97) return;
      n++; if (p < bidLo) bidLo = p;
    });
    this.asks.forEach(function (_q, p) {
      if (mid && p > mid * 1.03) return;
      n++; if (p > askHi) askHi = p;
    });
    if (!n) return null;
    return { bidLo: bidLo, askHi: askHi, levels: n };
  };
  Book.prototype.prune = function (mid) {
    if (!(mid > 0)) return;
    this.bids.forEach(function (_q, p) { if (p < mid * 0.97) this.bids.delete(p); }, this);
    this.asks.forEach(function (_q, p) { if (p > mid * 1.03) this.asks.delete(p); }, this);
  };

  function Feed(spec) {
    this.spec = spec;
    this.id = spec.id;
    this.book = new Book();
    this.status = "kapalı";
    this.detail = "";
    this.synced = false;
    this.gaps = 0;
    this.resyncs = 0;
    this.updates = 0;
    this.lastMsg = 0;
    this.lastTrade = 0;
    this.enabled = spec.defaultOn !== false;
    this.gen = 0;
    this.ws = null;
    this.pingTimer = null;
    this.reTimer = null;
    this.retry = 0;
    this.mult = spec.mult || 1; // contracts -> BTC; spot/linear coin qty uses 1
    this.inverse = !!spec.inverse; // Deribit: size already USD
  }

  Feed.prototype.toBtc = function (price, raw) {
    if (this.inverse) return price > 0 ? raw / price : 0;
    return raw * this.mult;
  };

  Feed.prototype.setStatus = function (s, detail) {
    this.status = s;
    this.detail = detail || "";
    if (global.StrixHeatVenues) global.StrixHeatVenues._emitStatus();
  };

  Feed.prototype.markGap = function (why) {
    this.gaps++;
    this.synced = false;
    this.book.clear();
    this.resyncs++;
    this.setStatus("senkron", why || "boşluk, yeniden senkron");
  };

  var Hub = {
    feeds: [],
    listeners: { book: [], trade: [], liq: [], status: [] },
    started: false,
    _statusQueued: false
  };

  Hub.on = function (ev, fn) { this.listeners[ev].push(fn); };
  Hub._emit = function (ev, payload) {
    var ls = this.listeners[ev];
    for (var i = 0; i < ls.length; i++) ls[i](payload);
  };
  Hub._emitStatus = function () {
    var self = this;
    if (self._statusQueued) return;
    self._statusQueued = true;
    setTimeout(function () {
      self._statusQueued = false;
      self._emit("status", self.snapshotStatus());
    }, 80);
  };

  Hub.snapshotStatus = function () {
    return this.feeds.map(function (f) {
      var reach = f.synced ? f.book.reach() : null;
      var bb = f.synced ? f.book.bestBid() : NaN;
      var ba = f.synced ? f.book.bestAsk() : NaN;
      return {
        id: f.id,
        venue: f.spec.venue,
        market: f.spec.market,
        label: f.spec.label,
        enabled: f.enabled,
        status: f.status,
        detail: f.detail,
        synced: f.synced,
        gaps: f.gaps,
        resyncs: f.resyncs,
        updates: f.updates,
        lastMsg: f.lastMsg,
        bestBid: bb,
        bestAsk: ba,
        reach: reach,
        mult: f.mult,
        inverse: f.inverse
      };
    });
  };

  Hub.stats = function () {
    var gaps = 0, synced = 0, enabled = 0;
    this.feeds.forEach(function (f) {
      if (!f.enabled) return;
      enabled++;
      gaps += f.gaps;
      if (f.synced) synced++;
    });
    return { enabled: enabled, synced: synced, gaps: gaps, feeds: this.snapshotStatus() };
  };

  function scheduleReconnect(feed, opener) {
    if (feed.reTimer) clearTimeout(feed.reTimer);
    var delay = Math.min(30000, 1200 * Math.pow(2, Math.min(4, feed.retry++)));
    feed.setStatus("yeniden", Math.round(delay / 1000) + " sn");
    feed.reTimer = setTimeout(function () {
      feed.reTimer = null;
      if (feed.enabled && Hub.started) opener();
    }, delay);
  }

  function closeFeed(feed) {
    feed.gen++;
    feed.synced = false;
    if (feed.pingTimer) { clearInterval(feed.pingTimer); feed.pingTimer = null; }
    if (feed.reTimer) { clearTimeout(feed.reTimer); feed.reTimer = null; }
    if (feed.ws) {
      try { feed.ws.onopen = feed.ws.onmessage = feed.ws.onclose = feed.ws.onerror = null; feed.ws.close(); } catch (e) {}
      feed.ws = null;
    }
  }

  function openSocket(feed, url, handlers) {
    closeFeed(feed);
    var gen = feed.gen;
    feed.setStatus("bağlanıyor");
    var ws;
    try { ws = new WebSocket(url); } catch (e) {
      feed.setStatus("hata", "soket açılamadı");
      scheduleReconnect(feed, function () { handlers.restart(); });
      return;
    }
    feed.ws = ws;
    ws.onopen = function () {
      if (gen !== feed.gen) { try { ws.close(); } catch (e) {} return; }
      feed.retry = 0;
      feed.lastMsg = now();
      feed.setStatus("bağlı", "defter bekleniyor");
      try { handlers.onOpen(ws); } catch (e) {}
      if (handlers.pingMs) {
        feed.pingTimer = setInterval(function () {
          if (gen !== feed.gen || ws.readyState !== 1) return;
          try {
            var p = typeof handlers.ping === "function" ? handlers.ping() : handlers.ping;
            ws.send(p);
          } catch (e) {}
        }, handlers.pingMs);
      }
    };
    ws.onmessage = function (ev) {
      if (gen !== feed.gen) return;
      feed.lastMsg = now();
      var raw = ev.data;
      if (raw === "pong" || raw === "ping") return;
      try { handlers.onMessage(typeof raw === "string" ? raw : "", ws); } catch (e) {
        feed.setStatus("hata", "mesaj");
      }
    };
    ws.onerror = function () {};
    ws.onclose = function () {
      if (feed.pingTimer) { clearInterval(feed.pingTimer); feed.pingTimer = null; }
      if (gen !== feed.gen) return;
      feed.ws = null;
      feed.synced = false;
      if (!feed.enabled || !Hub.started) { feed.setStatus("kapalı"); return; }
      feed.setStatus("koptu");
      scheduleReconnect(feed, function () { handlers.restart(); });
    };
  }

  function applyLevels(feed, bids, asks, replace) {
    if (replace) feed.book.clear();
    var i, px, raw, qty;
    for (i = 0; i < bids.length; i++) {
      px = +bids[i][0]; raw = +bids[i][1];
      qty = feed.toBtc(px, raw);
      feed.book.set("bid", px, qty);
    }
    for (i = 0; i < asks.length; i++) {
      px = +asks[i][0]; raw = +asks[i][1];
      qty = feed.toBtc(px, raw);
      feed.book.set("ask", px, qty);
    }
    feed.updates++;
    feed.synced = true;
    var bb = feed.book.bestBid(), ba = feed.book.bestAsk();
    if (isFinite(bb) && isFinite(ba)) feed.book.prune((bb + ba) / 2);
    feed.setStatus("canlı");
    Hub._emit("book", feed);
  }

  /* ---------------- Binance USD-M + spot diff depth ---------------- */

  function startBinance(feed) {
    var fut = feed.spec.market === "perp";
    var wsUrls = fut
      ? ["wss://fstream.binance.com/ws/" + SYMBOL.toLowerCase() + "@depth@100ms",
         "wss://fstream.binance.com/public/ws/" + SYMBOL.toLowerCase() + "@depth@100ms"]
      : ["wss://data-stream.binance.vision/ws/" + SYMBOL.toLowerCase() + "@depth@100ms",
         "wss://stream.binance.com:9443/ws/" + SYMBOL.toLowerCase() + "@depth@100ms"];
    var snapUrls = fut
      ? ["https://www.binance.com/fapi/v1/depth?symbol=" + SYMBOL + "&limit=1000",
         "https://fapi.binance.com/fapi/v1/depth?symbol=" + SYMBOL + "&limit=1000"]
      : ["https://data-api.binance.vision/api/v3/depth?symbol=" + SYMBOL + "&limit=1000",
         "https://api.binance.com/api/v3/depth?symbol=" + SYMBOL + "&limit=1000"];
    var urlIx = 0;
    var buf = [];
    var lastU = 0;
    var synced = false;
    var snapBusy = false;

    function restart() { startBinance(feed); }

    function snapshotThenDrain() {
      if (snapBusy) return;
      snapBusy = true;
      synced = false;
      feed.synced = false;
      feed.setStatus("senkron", "REST anlık görüntü");
      fetchJson(snapUrls).then(function (snap) {
        snapBusy = false;
        if (!feed.enabled || !Hub.started) return;
        var lastId = snap.lastUpdateId;
        var bids = (snap.bids || []).map(function (x) { return [+x[0], +x[1]]; });
        var asks = (snap.asks || []).map(function (x) { return [+x[0], +x[1]]; });
        feed.book.load(
          bids.map(function (x) { return [x[0], feed.toBtc(x[0], x[1])]; }),
          asks.map(function (x) { return [x[0], feed.toBtc(x[0], x[1])]; })
        );
        lastU = lastId;
        var kept = [];
        for (var i = 0; i < buf.length; i++) if (buf[i].u >= lastId) kept.push(buf[i]);
        buf = kept;
        var bridged = false;
        while (buf.length) {
          var ev = buf.shift();
          if (ev.u < lastId) continue;
          if (!bridged) {
            var covers = fut
              ? (ev.U <= lastId && ev.u >= lastId)
              : (ev.U <= lastId + 1 && ev.u >= lastId + 1);
            if (!covers) {
              if (ev.U > (fut ? lastId : lastId + 1)) {
                // Snapshot is older than the stream. Refetch; not a live gap yet.
                buf.unshift(ev);
                snapshotThenDrain();
                return;
              }
              continue;
            }
            bridged = true;
          } else if (!chainOk(ev)) {
            feed.markGap("U/u/pu boşluğu");
            buf.unshift(ev);
            snapshotThenDrain();
            return;
          }
          applyDiff(ev);
          lastU = ev.u;
        }
        if (!bridged) {
          // Snapshot is ahead of the buffer: wait for the covering event.
          feed.setStatus("senkron", "kapsayan güncelleme bekleniyor");
          return;
        }
        synced = true;
        feed.synced = true;
        feed.updates++;
        var bb = feed.book.bestBid(), ba = feed.book.bestAsk();
        if (isFinite(bb) && isFinite(ba)) feed.book.prune((bb + ba) / 2);
        feed.setStatus("canlı");
        Hub._emit("book", feed);
      }).catch(function () {
        snapBusy = false;
        feed.setStatus("hata", "REST yok");
        setTimeout(function () { if (feed.enabled && Hub.started) snapshotThenDrain(); }, 1500);
      });
    }

    function chainOk(ev) {
      if (fut) return ev.pu === lastU;
      return ev.U === lastU + 1;
    }

    function applyDiff(ev) {
      var i, px, q;
      for (i = 0; i < ev.b.length; i++) {
        px = +ev.b[i][0]; q = +ev.b[i][1];
        feed.book.set("bid", px, feed.toBtc(px, q));
      }
      for (i = 0; i < ev.a.length; i++) {
        px = +ev.a[i][0]; q = +ev.a[i][1];
        feed.book.set("ask", px, feed.toBtc(px, q));
      }
      feed.updates++;
    }

    function onEvent(ev) {
      if (!synced) {
        buf.push(ev);
        if (buf.length > 4000) buf.splice(0, buf.length - 2000);
        if (!snapBusy && lastU) {
          var snapId = lastU;
          var covers = fut ? (ev.U <= snapId && ev.u >= snapId) : (ev.U <= snapId + 1 && ev.u >= snapId + 1);
          if (covers) {
            var rest = buf.splice(0, buf.length);
            var started = false;
            for (var ri = 0; ri < rest.length; ri++) {
              var ev2 = rest[ri];
              if (!started) {
                var ok = fut ? (ev2.U <= snapId && ev2.u >= snapId) : (ev2.U <= snapId + 1 && ev2.u >= snapId + 1);
                if (!ok) continue;
                started = true;
              } else if (fut ? ev2.pu !== lastU : ev2.U !== lastU + 1) {
                feed.markGap("köprü sonrası zincir");
                buf = rest.slice(ri);
                snapshotThenDrain();
                return;
              }
              applyDiff(ev2);
              lastU = ev2.u;
            }
            if (started) {
              synced = true;
              feed.synced = true;
              feed.setStatus("canlı");
              Hub._emit("book", feed);
            }
          } else if (ev.U > (fut ? snapId : snapId + 1)) {
            snapshotThenDrain();
          }
        } else if (!snapBusy) snapshotThenDrain();
        return;
      }
      if (ev.u <= lastU) return;
      // Futures: pu must equal the previous event's u. Spot: U must equal previous u + 1.
      if (fut ? ev.pu !== lastU : ev.U !== lastU + 1) {
        feed.markGap("pu/U zinciri koptu");
        buf = [ev];
        synced = false;
        snapshotThenDrain();
        return;
      }
      applyDiff(ev);
      lastU = ev.u;
      feed.synced = true;
      Hub._emit("book", feed);
    }

    openSocket(feed, wsUrls[urlIx], {
      restart: restart,
      onOpen: function () {
        buf = [];
        synced = false;
        snapshotThenDrain();
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (d.e !== "depthUpdate") return;
        onEvent({ U: d.U, u: d.u, pu: d.pu, b: d.b || [], a: d.a || [] });
      }
    });
  }

  /* ---------------- Bybit v5 orderbook (WS snapshot + delta) ---------------- */

  function startBybit(feed) {
    var spot = feed.spec.market === "spot";
    var url = spot ? "wss://stream.bybit.com/v5/public/spot" : "wss://stream.bybit.com/v5/public/linear";
    var depth = feed.spec.depth || 200;
    var topic = "orderbook." + depth + "." + SYMBOL;
    var lastU = 0;
    var haveSnap = false;

    function restart() { startBybit(feed); }

    openSocket(feed, url, {
      restart: restart,
      pingMs: 20000,
      ping: function () { return JSON.stringify({ op: "ping" }); },
      onOpen: function (ws) {
        haveSnap = false;
        lastU = 0;
        ws.send(JSON.stringify({ op: "subscribe", args: [topic] }));
      },
      onMessage: function (raw, ws) {
        var d = JSON.parse(raw);
        if (d.op === "pong" || d.ret_msg === "pong") return;
        if (d.op === "subscribe" && d.success === false) {
          if (depth > 50) {
            depth = 50;
            topic = "orderbook.50." + SYMBOL;
            feed.spec.depth = 50;
            try { ws.send(JSON.stringify({ op: "subscribe", args: [topic] })); } catch (e) {}
          } else {
            feed.setStatus("yok", d.ret_msg || "sembol yok");
          }
          return;
        }
        if (d.topic !== topic || !d.data) return;
        var data = d.data;
        var u = data.u;
        if (d.type === "snapshot") {
          applyLevels(feed, data.b || [], data.a || [], true);
          lastU = u;
          haveSnap = true;
          return;
        }
        if (d.type !== "delta") return;
        if (!haveSnap) return;
        if (typeof u === "number" && lastU && u !== lastU + 1 && u !== lastU) {
          feed.markGap("Bybit u boşluğu " + lastU + "→" + u);
          haveSnap = false;
          try { ws.close(); } catch (e) {}
          return;
        }
        applyLevels(feed, data.b || [], data.a || [], false);
        if (typeof u === "number") lastU = u;
      }
    });
  }

  /* ---------------- OKX books (snapshot + seqId chain) ---------------- */

  function startOkx(feed) {
    var inst = feed.spec.inst;
    var lastSeq = null;

    function restart() { startOkx(feed); }

    openSocket(feed, "wss://ws.okx.com/ws/v5/public", {
      restart: restart,
      pingMs: 20000,
      ping: "ping",
      onOpen: function (ws) {
        lastSeq = null;
        ws.send(JSON.stringify({ op: "subscribe", args: [{ channel: "books", instId: inst }] }));
      },
      onMessage: function (raw, ws) {
        if (raw === "pong") return;
        var d = JSON.parse(raw);
        if (d.event === "error") {
          feed.setStatus("hata", d.msg || "OKX");
          return;
        }
        if (!d.arg || d.arg.channel !== "books" || !d.data || !d.data[0]) return;
        var row = d.data[0];
        var bids = (row.bids || []).map(function (x) { return [+x[0], +x[1]]; });
        var asks = (row.asks || []).map(function (x) { return [+x[0], +x[1]]; });
        if (d.action === "snapshot") {
          applyLevels(feed, bids, asks, true);
          lastSeq = row.seqId;
          return;
        }
        if (d.action !== "update") return;
        if (lastSeq == null) return;
        if (row.prevSeqId !== lastSeq) {
          feed.markGap("OKX seq " + lastSeq + "→" + row.prevSeqId);
          lastSeq = null;
          try { ws.close(); } catch (e) {}
          return;
        }
        applyLevels(feed, bids, asks, false);
        lastSeq = row.seqId;
      }
    });
  }

  /* ---------------- Gate REST snapshot + incremental ---------------- */

  function startGate(feed) {
    var spot = feed.spec.market === "spot";
    var url = spot ? "wss://api.gateio.ws/ws/v4/" : "wss://fx-ws.gateio.ws/v4/ws/usdt";
    var channel = spot ? "spot.order_book_update" : "futures.order_book_update";
    var snapUrl = spot
      ? "https://api.gateio.ws/api/v4/spot/order_book?currency_pair=BTC_USDT&limit=100&with_id=true"
      : "https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=BTC_USDT&limit=100&with_id=true";
    var buf = [];
    var localId = 0;
    var synced = false;
    var snapBusy = false;

    function restart() { startGate(feed); }

    function parseSide(arr, futures) {
      if (!arr) return [];
      return arr.map(function (x) {
        if (futures) return [+x.p, +x.s];
        return [+x[0], +x[1]];
      });
    }

    function takeSnapshot() {
      if (snapBusy) return;
      snapBusy = true;
      synced = false;
      feed.setStatus("senkron", "Gate REST");
      fetchJson(snapUrl).then(function (snap) {
        snapBusy = false;
        var id = snap.id;
        var bids = parseSide(snap.bids, !spot);
        var asks = parseSide(snap.asks, !spot);
        feed.book.load(
          bids.map(function (x) { return [x[0], feed.toBtc(x[0], x[1])]; }),
          asks.map(function (x) { return [x[0], feed.toBtc(x[0], x[1])]; })
        );
        localId = id;
        var pending = buf.slice();
        buf = [];
        var bridged = false;
        for (var i = 0; i < pending.length; i++) {
          var ev = pending[i];
          if (ev.u < localId + 1) continue;
          if (!bridged) {
            if (ev.U > localId + 1) {
              buf = pending.slice(i);
              takeSnapshot();
              return;
            }
            bridged = true;
          } else if (ev.U > localId + 1) {
            feed.markGap("Gate U boşluğu");
            buf = pending.slice(i);
            takeSnapshot();
            return;
          }
          applyLevels(feed, ev.b, ev.a, false);
          localId = ev.u;
        }
        if (!bridged) {
          feed.synced = true;
          feed.setStatus("senkron", "Gate köprü bekleniyor");
          return;
        }
        synced = true;
        feed.synced = true;
        feed.setStatus("canlı");
        Hub._emit("book", feed);
      }).catch(function () {
        snapBusy = false;
        feed.setStatus("hata", "Gate REST");
        setTimeout(function () { if (feed.enabled) takeSnapshot(); }, 1500);
      });
    }

    function onUpdate(ev) {
      if (!synced) {
        buf.push(ev);
        if (buf.length > 2000) buf.splice(0, 1000);
        if (!snapBusy && localId && ev.u >= localId + 1) {
          if (ev.U <= localId + 1) {
            var queued = buf.splice(0, buf.length);
            for (var qi = 0; qi < queued.length; qi++) {
              var qe = queued[qi];
              if (qe.u < localId + 1) continue;
              if (qe.U > localId + 1) {
                feed.markGap("Gate köprü boşluğu");
                buf = queued.slice(qi);
                synced = false;
                localId = 0;
                takeSnapshot();
                return;
              }
              applyLevels(feed, qe.b, qe.a, false);
              localId = qe.u;
            }
            synced = true;
            feed.synced = true;
            feed.setStatus("canlı");
          } else {
            takeSnapshot();
          }
        } else if (!snapBusy && !localId) takeSnapshot();
        return;
      }
      if (ev.u < localId + 1) return;
      if (ev.U > localId + 1) {
        feed.markGap("Gate zincir koptu");
        buf = [ev];
        synced = false;
        localId = 0;
        takeSnapshot();
        return;
      }
      applyLevels(feed, ev.b, ev.a, false);
      localId = ev.u;
    }

    openSocket(feed, url, {
      restart: restart,
      pingMs: 20000,
      ping: function () {
        return JSON.stringify(spot
          ? { time: Math.floor(now() / 1000), channel: "spot.ping" }
          : { time: Math.floor(now() / 1000), channel: "futures.ping" });
      },
      onOpen: function (ws) {
        buf = [];
        localId = 0;
        synced = false;
        var payload = spot ? ["BTC_USDT", "100ms"] : ["BTC_USDT", "100ms", "100"];
        ws.send(JSON.stringify({ time: Math.floor(now() / 1000), channel: channel, event: "subscribe", payload: payload }));
        takeSnapshot();
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (!d || d.channel !== channel || d.event !== "update" || !d.result) return;
        var r = d.result;
        onUpdate({
          U: r.U, u: r.u,
          b: parseSide(r.b, !spot),
          a: parseSide(r.a, !spot)
        });
      }
    });
  }

  /* ---------------- Deribit book ---------------- */

  function startDeribit(feed) {
    var inst = feed.spec.inst;
    var lastChange = null;

    function restart() { startDeribit(feed); }

    function rows(arr, snapshot) {
      var out = [];
      if (!arr) return out;
      for (var i = 0; i < arr.length; i++) {
        var x = arr[i];
        if (snapshot || typeof x[0] === "number") out.push([+x[0], +x[1]]);
        else out.push([+x[1], x[0] === "delete" ? 0 : +x[2]]);
      }
      return out;
    }

    openSocket(feed, "wss://www.deribit.com/ws/api/v2", {
      restart: restart,
      pingMs: 25000,
      ping: function () { return JSON.stringify({ jsonrpc: "2.0", id: 99, method: "public/test", params: {} }); },
      onOpen: function (ws) {
        lastChange = null;
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/set_heartbeat", params: { interval: 30 } }));
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "public/subscribe", params: { channels: ["book." + inst + ".100ms"] } }));
      },
      onMessage: function (raw, ws) {
        var d = JSON.parse(raw);
        if (d.method === "heartbeat" && d.params && d.params.type === "test_request") {
          try { ws.send(JSON.stringify({ jsonrpc: "2.0", id: 98, method: "public/test", params: {} })); } catch (e) {}
          return;
        }
        var data = d.params && d.params.data;
        if (!data || data.instrument_name !== inst) return;
        if (data.type === "snapshot") {
          applyLevels(feed, rows(data.bids, true), rows(data.asks, true), true);
          lastChange = data.change_id;
          return;
        }
        if (data.type !== "change") return;
        if (lastChange == null) return;
        if (data.prev_change_id !== lastChange) {
          feed.markGap("Deribit change_id");
          lastChange = null;
          try { ws.close(); } catch (e) {}
          return;
        }
        applyLevels(feed, rows(data.bids, false), rows(data.asks, false), false);
        lastChange = data.change_id;
      }
    });
  }

  /* ---------------- trades + liquidations ---------------- */

  function emitTrade(feed, t, price, qtyBtc, buy) {
    if (!(price > 0) || !(qtyBtc > 0)) return;
    feed.lastTrade = t || now();
    Hub._emit("trade", {
      t: t || now(),
      price: price,
      qty: qtyBtc,
      usd: price * qtyBtc,
      buy: !!buy,
      venue: feed.spec.venue,
      market: feed.spec.market,
      feed: feed.id
    });
  }

  function emitLiq(feed, t, price, qtyBtc, side) {
    if (!(price > 0) || !(qtyBtc > 0)) return;
    Hub._emit("liq", {
      t: t || now(),
      price: price,
      qty: qtyBtc,
      usd: price * qtyBtc,
      side: side,
      venue: feed.spec.venue,
      feed: feed.id
    });
  }

  function startTradeSocket(name, url, opts) {
    var gen = 0;
    var ws = null;
    var retry = 0;
    var timer = null;
    var pingTimer = null;
    function connect() {
      gen++;
      var my = gen;
      try { ws = new WebSocket(url); } catch (e) { timer = setTimeout(connect, 3000); return; }
      ws.onopen = function () {
        if (my !== gen) return;
        retry = 0;
        if (opts.onOpen) opts.onOpen(ws);
        if (opts.pingMs) {
          pingTimer = setInterval(function () {
            if (!ws || ws.readyState !== 1) return;
            try { ws.send(typeof opts.ping === "function" ? opts.ping() : opts.ping); } catch (e) {}
          }, opts.pingMs);
        }
      };
      ws.onmessage = function (ev) {
        if (my !== gen) return;
        if (ev.data === "pong") return;
        try { opts.onMessage(String(ev.data), ws); } catch (e) {}
      };
      ws.onclose = function () {
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        if (my !== gen || !Hub.started) return;
        var delay = Math.min(30000, 1200 * Math.pow(2, Math.min(4, retry++)));
        timer = setTimeout(connect, delay);
      };
    }
    Hub._tradeStops = Hub._tradeStops || [];
    Hub._tradeStops.push(function () {
      gen++;
      if (timer) clearTimeout(timer);
      if (pingTimer) clearInterval(pingTimer);
      if (ws) try { ws.close(); } catch (e) {}
    });
    connect();
  }

  function startPublicTrades(feedsById) {
    var bn = feedsById["binance-perp"];
    var bnSpot = feedsById["binance-spot"];
    startTradeSocket("bn-agg", "wss://fstream.binance.com/market/ws/btcusdt@aggTrade", {
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (d.e !== "aggTrade") return;
        emitTrade(bn, d.T, +d.p, +d.q, !d.m);
      }
    });
    startTradeSocket("bn-force", "wss://fstream.binance.com/market/ws/btcusdt@forceOrder", {
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        var o = d.o || d;
        if (!o || !o.p) return;
        var px = +(o.ap || o.p), q = +(o.q || 0);
        emitLiq(bn, o.T || d.E, px, q, o.S === "SELL" ? "long" : "short");
      }
    });
    startTradeSocket("bn-spot-agg", "wss://data-stream.binance.vision/ws/btcusdt@aggTrade", {
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (d.e !== "aggTrade") return;
        emitTrade(bnSpot, d.T, +d.p, +d.q, !d.m);
      }
    });

    startTradeSocket("bybit-trade", "wss://stream.bybit.com/v5/public/linear", {
      pingMs: 20000,
      ping: function () { return JSON.stringify({ op: "ping" }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: "subscribe", args: ["publicTrade." + SYMBOL, "allLiquidation." + SYMBOL] }));
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (!d || !d.topic || !Array.isArray(d.data)) return;
        if (d.topic.indexOf("publicTrade") === 0) {
          d.data.forEach(function (x) {
            emitTrade(feedsById["bybit-perp"], +x.T, +x.p, +x.v, x.S === "Buy");
          });
        } else if (d.topic.indexOf("allLiquidation") === 0) {
          d.data.forEach(function (x) {
            emitLiq(feedsById["bybit-perp"], +x.T, +x.p, +x.v, x.S === "Sell" ? "long" : "short");
          });
        }
      }
    });
    startTradeSocket("bybit-spot-trade", "wss://stream.bybit.com/v5/public/spot", {
      pingMs: 20000,
      ping: function () { return JSON.stringify({ op: "ping" }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: "subscribe", args: ["publicTrade." + SYMBOL] }));
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (!d || !Array.isArray(d.data) || String(d.topic || "").indexOf("publicTrade") !== 0) return;
        d.data.forEach(function (x) {
          emitTrade(feedsById["bybit-spot"], +x.T, +x.p, +x.v, x.S === "Buy");
        });
      }
    });

    startTradeSocket("okx-trade", "wss://ws.okx.com/ws/v5/public", {
      pingMs: 20000,
      ping: "ping",
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: "subscribe", args: [
          { channel: "trades", instId: "BTC-USDT-SWAP" },
          { channel: "trades", instId: "BTC-USDT" },
          { channel: "liquidation-orders", instType: "SWAP" }
        ] }));
      },
      onMessage: function (raw) {
        if (raw === "pong") return;
        var d = JSON.parse(raw);
        if (!d.arg || !Array.isArray(d.data)) return;
        if (d.arg.channel === "trades") {
          var feed = d.arg.instId === "BTC-USDT" ? feedsById["okx-spot"] : feedsById["okx-perp"];
          d.data.forEach(function (x) {
            var qty = feed.spec.market === "perp" ? (+x.sz) * feed.mult : +x.sz;
            emitTrade(feed, +x.ts, +x.px, qty, x.side === "buy");
          });
        } else if (d.arg.channel === "liquidation-orders") {
          d.data.forEach(function (row) {
            if (row.instId !== "BTC-USDT-SWAP" || !Array.isArray(row.details)) return;
            row.details.forEach(function (det) {
              var px = +det.bkPx;
              var qty = (+det.sz) * feedsById["okx-perp"].mult;
              emitLiq(feedsById["okx-perp"], +det.ts, px, qty, det.posSide === "long" || det.side === "sell" ? "long" : "short");
            });
          });
        }
      }
    });

    startTradeSocket("gate-trade", "wss://fx-ws.gateio.ws/v4/ws/usdt", {
      pingMs: 20000,
      ping: function () { return JSON.stringify({ time: Math.floor(now() / 1000), channel: "futures.ping" }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ time: Math.floor(now() / 1000), channel: "futures.trades", event: "subscribe", payload: ["BTC_USDT"] }));
        ws.send(JSON.stringify({ time: Math.floor(now() / 1000), channel: "futures.public_liquidates", event: "subscribe", payload: ["BTC_USDT"] }));
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (!d || d.event !== "update") return;
        var feed = feedsById["gate-perp"];
        if (d.channel === "futures.trades") {
          var items = Array.isArray(d.result) ? d.result : [d.result];
          items.forEach(function (x) {
            var sz = Math.abs(+x.size) * feed.mult;
            emitTrade(feed, (x.create_time_ms || x.create_time * 1000), +x.price, sz, +x.size > 0);
          });
        } else if (d.channel === "futures.public_liquidates") {
          var liqs = Array.isArray(d.result) ? d.result : [d.result];
          liqs.forEach(function (x) {
            var px = +(x.price || x.fill_price);
            var sz = Math.abs(+x.size) * feed.mult;
            emitLiq(feed, now(), px, sz, +x.size < 0 ? "long" : "short");
          });
        }
      }
    });
    startTradeSocket("gate-spot-trade", "wss://api.gateio.ws/ws/v4/", {
      pingMs: 20000,
      ping: function () { return JSON.stringify({ time: Math.floor(now() / 1000), channel: "spot.ping" }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ time: Math.floor(now() / 1000), channel: "spot.trades", event: "subscribe", payload: ["BTC_USDT"] }));
      },
      onMessage: function (raw) {
        var d = JSON.parse(raw);
        if (!d || d.channel !== "spot.trades" || d.event !== "update" || !d.result) return;
        var x = d.result;
        emitTrade(feedsById["gate-spot"], x.create_time_ms || now(), +x.price, +x.amount, x.side === "buy");
      }
    });

    startTradeSocket("deribit-trade", "wss://www.deribit.com/ws/api/v2", {
      pingMs: 25000,
      ping: function () { return JSON.stringify({ jsonrpc: "2.0", id: 99, method: "public/test", params: {} }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "public/set_heartbeat", params: { interval: 30 } }));
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "public/subscribe", params: { channels: ["trades.BTC-PERPETUAL.100ms"] } }));
      },
      onMessage: function (raw, ws) {
        var d = JSON.parse(raw);
        if (d.method === "heartbeat" && d.params && d.params.type === "test_request") {
          try { ws.send(JSON.stringify({ jsonrpc: "2.0", id: 98, method: "public/test", params: {} })); } catch (e) {}
          return;
        }
        var arr = d.params && d.params.data;
        if (!Array.isArray(arr)) return;
        var feed = feedsById["deribit-perp"];
        arr.forEach(function (t) {
          var usd = +t.amount; // inverse: amount is USD
          var px = +t.price;
          var qty = px > 0 ? usd / px : 0;
          if (t.liquidation) emitLiq(feed, t.timestamp, px, qty, t.direction === "sell" ? "long" : "short");
          else emitTrade(feed, t.timestamp, px, qty, t.direction === "buy");
        });
      }
    });
  }

  function loadMultipliers(feedsById) {
    fetchJson("https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=BTC-USDT-SWAP").then(function (j) {
      var ct = j && j.data && j.data[0] && +j.data[0].ctVal;
      if (ct > 0) feedsById["okx-perp"].mult = ct;
    }).catch(function () {});
    fetchJson("https://api.gateio.ws/api/v4/futures/usdt/contracts/BTC_USDT").then(function (j) {
      var m = j && +j.quanto_multiplier;
      if (m > 0) feedsById["gate-perp"].mult = m;
    }).catch(function () {});
  }

  var SPECS = [
    { id: "binance-perp", venue: "Binance", market: "perp", label: "Binance vadeli", start: startBinance, defaultOn: true },
    { id: "binance-spot", venue: "Binance", market: "spot", label: "Binance spot", start: startBinance, defaultOn: true },
    { id: "bybit-perp", venue: "Bybit", market: "perp", label: "Bybit vadeli", start: startBybit, depth: 200, defaultOn: true },
    { id: "bybit-spot", venue: "Bybit", market: "spot", label: "Bybit spot", start: startBybit, depth: 50, defaultOn: true },
    { id: "okx-perp", venue: "OKX", market: "perp", label: "OKX vadeli", start: startOkx, inst: "BTC-USDT-SWAP", mult: 0.01, defaultOn: true },
    { id: "okx-spot", venue: "OKX", market: "spot", label: "OKX spot", start: startOkx, inst: "BTC-USDT", mult: 1, defaultOn: true },
    { id: "gate-perp", venue: "Gate", market: "perp", label: "Gate vadeli", start: startGate, mult: 0.0001, defaultOn: true },
    { id: "gate-spot", venue: "Gate", market: "spot", label: "Gate spot", start: startGate, mult: 1, defaultOn: true },
    { id: "deribit-perp", venue: "Deribit", market: "perp", label: "Deribit vadeli", start: startDeribit, inst: "BTC-PERPETUAL", inverse: true, defaultOn: true }
  ];

  Hub.start = function () {
    if (this.started) return;
    this.started = true;
    this.feeds = SPECS.map(function (s) { return new Feed(s); });
    var byId = {};
    this.feeds.forEach(function (f) { byId[f.id] = f; });
    this.byId = byId;
    loadMultipliers(byId);
    this.feeds.forEach(function (f) { if (f.enabled) f.spec.start(f); });
    startPublicTrades(byId);
    this._emitStatus();
  };

  Hub.setEnabled = function (id, on) {
    var f = this.byId && this.byId[id];
    if (!f) return;
    f.enabled = !!on;
    if (!f.enabled) {
      closeFeed(f);
      f.book.clear();
      f.setStatus("kapalı");
    } else if (this.started) {
      f.spec.start(f);
    }
    this._emit("book", f);
  };

  Hub.stop = function () {
    this.started = false;
    (this.feeds || []).forEach(closeFeed);
    (this._tradeStops || []).forEach(function (fn) { fn(); });
    this._tradeStops = [];
  };

  global.StrixHeatVenues = Hub;
})(window);
