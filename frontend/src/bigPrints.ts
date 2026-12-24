/**
 * ATAS-Style Big Prints ("Prints") + Wick POC Absorption Squeeze ("★ ABS").
 *
 * Completely independent from StrixCharts' native `Big trades` layer (leaves `bubbles.ts` untouched).
 * Features:
 *   1. Burst Aggregation: merges split market-order fills on the same side within `aggMs`
 *      (default 250 ms) into ONE institutional print (VWAP price).
 *   2. USD Notional Filter (`q * p` = exact USD value on Binance USDT-M Futures) with selectable
 *      label display: `$2.66M` (USD) or `58.8` (base volume).
 *   3. Wick POC + Big Print Squeeze (`★ ABS`): detects candles where the Footprint POC sits at
 *      the top or bottom wick extreme AND a Big Print pins/squeezes that exact Wick POC — marking
 *      high-conviction institutional absorption on the chart in History, Replay, and Live modes.
 */
import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive,
  Logical, SeriesType, Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { getFootprint, type Candles, type FootprintChunk } from "./api";
import { historyEnd, type BigTrades, type Engine } from "./engine";
import { ui } from "./ui";

export type PrintLabelMode = "usd" | "vol";

export interface BigPrintSettings {
  minUsd: number;           // minimum notional USD (e.g. 250_000)
  aggMs: number;            // merge same-side fills within this ms window (0..2000, default 250)
  showLabels: boolean;      // draw label inside prints
  labelMode: PrintLabelMode;// "usd" ($2.66M) or "vol" (58.8)
  wickAbs: boolean;         // highlight candles with Wick POC + Big Print squeeze (★ ABS)
  maxPrints: number;        // cap rendered prints for 60fps performance
}

export const DEFAULT_BIG_PRINTS_SETTINGS: BigPrintSettings = {
  minUsd: 250_000,
  aggMs: 250,
  showLabels: true,
  labelMode: "usd",
  wickAbs: true,
  maxPrints: 400,
};

export interface BigPrintsContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface AggregatedPrint {
  t: number;            // ms timestamp of first fill
  sell: boolean;
  price: number;        // volume-weighted average fill price
  qty: number;          // total base asset quantity (BTC/ETH/etc.)
  usd: number;          // total USD notional (qty * price)
  fills: number;        // number of merged fills/prints
}

export interface WickPocAbsorption {
  time: number;         // candle UTC seconds
  dir: "bull" | "bear"; // bull = bottom wick POC squeezed; bear = top wick POC squeezed
  pocPrice: number;
  extremePrice: number; // candle low (bull) or high (bear)
  printUsd: number;     // total USD of Big Print(s) squeezing the Wick POC
  printQty: number;     // total base volume of Big Print(s) squeezing the Wick POC
}

interface FPCell { minR: number; b: Float64Array; s: Float64Array }
interface Hit { x: number; y: number; r: number; idx: number }

const BUY_RGB = "47, 224, 185";
const SELL_RGB = "255, 107, 107";
const CHUNK_BARS = 80;
const ROW_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
const clean = (x: number) => Number(x.toPrecision(12));

export function fmtUsd(v: number): string {
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${Math.round(v)}`;
}

export function fmtVol(v: number): string {
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  if (v >= 100) return v.toFixed(0);
  if (v >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function pickRowStep(highs: number[], lows: number[], tick: number): number {
  const n = highs.length;
  if (n === 0 || tick <= 0) return tick || 1;
  const start = Math.max(0, n - 60);
  const ranges: number[] = [];
  for (let i = start; i < n; i++) {
    const r = highs[i] - lows[i];
    if (r > 0) ranges.push(r);
  }
  if (!ranges.length) return tick;
  ranges.sort((a, b) => a - b);
  const target = ranges[Math.floor(ranges.length / 2)] / 10;
  for (const m of ROW_STEPS) {
    const step = clean(m * tick);
    if (step >= target) return step;
  }
  return clean(ROW_STEPS[ROW_STEPS.length - 1] * tick);
}

/**
 * Pure burst aggregator & USD filter over BigTrades arrays.
 */
export function aggregateBigPrints(d: BigTrades, s: BigPrintSettings): AggregatedPrint[] {
  const len = d.t.length;
  if (len === 0) return [];

  const order = new Int32Array(len);
  for (let i = 0; i < len; i++) order[i] = i;
  order.sort((a, b) => d.t[a] - d.t[b]);

  const aggMs = Math.max(0, Math.min(5000, s.aggMs));
  const minUsd = Math.max(1000, s.minUsd);
  const out: AggregatedPrint[] = [];

  let activeBuy: { tLast: number; tStart: number; qty: number; pq: number; usd: number; fills: number } | null = null;
  let activeSell: { tLast: number; tStart: number; qty: number; pq: number; usd: number; fills: number } | null = null;

  const flush = (c: typeof activeBuy, sell: boolean) => {
    if (!c || c.usd < minUsd || c.qty <= 0) return;
    out.push({
      t: c.tStart,
      sell,
      price: c.pq / c.qty,
      qty: c.qty,
      usd: c.usd,
      fills: c.fills,
    });
  };

  for (let k = 0; k < len; k++) {
    const i = order[k];
    const t = d.t[i];
    const sell = !!d.sell[i];
    const q = d.q[i];
    const p = d.p[i];
    if (q <= 0 || p <= 0) continue;
    const usd = q * p;
    const fills = Math.max(1, d.n[i] || 1);

    const cur = sell ? activeSell : activeBuy;
    const curAvgP = cur ? cur.pq / cur.qty : p;
    const canMerge =
      cur !== null &&
      aggMs > 0 &&
      t - cur.tLast <= aggMs &&
      Math.abs(p - curAvgP) / curAvgP <= 0.0035;

    if (canMerge && cur) {
      cur.tLast = t;
      cur.qty += q;
      cur.pq += p * q;
      cur.usd += usd;
      cur.fills += fills;
    } else {
      flush(cur, sell);
      const next = { tLast: t, tStart: t, qty: q, pq: p * q, usd, fills };
      if (sell) activeSell = next;
      else activeBuy = next;
    }
  }

  flush(activeBuy, false);
  flush(activeSell, true);

  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * Pure Wick POC + Big Print Squeeze ("Güçlü Emilim") detector.
 * Flags candles where the Footprint POC is at the top or bottom wick tip AND at least one
 * aggregated Big Print sits right on that Wick POC, trapping/squeezing aggression.
 */
export function detectWickPocAbsorptions(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  prints: AggregatedPrint[],
  tfSeconds: number,
  rowStep: number,
  getFp: (time: number) => FPCell | null,
  excludeLast = false,
): WickPocAbsorption[] {
  const n = c.t.length;
  const end = excludeLast ? Math.max(0, n - 1) : n;
  if (end === 0 || prints.length === 0 || rowStep <= 0) return [];

  // Bucket prints by candle open timestamp
  const byBar = new Map<number, AggregatedPrint[]>();
  for (const pr of prints) {
    const barT = Math.floor(pr.t / 1000 / tfSeconds) * tfSeconds;
    const arr = byBar.get(barT);
    if (arr) arr.push(pr);
    else byBar.set(barT, [pr]);
  }

  const out: WickPocAbsorption[] = [];
  const start = Math.max(0, end - 300);

  for (let i = start; i < end; i++) {
    const barT = c.t[i];
    const barPrints = byBar.get(barT);
    if (!barPrints || barPrints.length === 0) continue;

    const fp = getFp(barT);
    if (!fp || fp.b.length < 3) continue;

    const len = fp.b.length;
    let pocIdx = 0;
    let pocVol = -1;
    for (let k = 0; k < len; k++) {
      const tv = fp.b[k] + fp.s[k];
      if (tv > pocVol) { pocVol = tv; pocIdx = k; }
    }
    if (pocVol <= 0) continue;

    const pocPrice = clean((fp.minR + pocIdx) * rowStep);
    const pocRel = len > 1 ? pocIdx / (len - 1) : 0.5;
    const range = c.h[i] - c.l[i];
    if (range <= 0) continue;

    const bodyTop = Math.max(c.o[i], c.c[i]);
    const bodyBot = Math.min(c.o[i], c.c[i]);
    const tol = Math.max(rowStep * 2.2, range * 0.22);

    // Top wick POC (Bearish strong absorption)
    const isTopWickPoc = pocRel >= 0.65 && pocPrice >= bodyTop - rowStep * 1.2 && c.c[i] <= pocPrice + rowStep * 0.5;
    // Bottom wick POC (Bullish strong absorption)
    const isBotWickPoc = pocRel <= 0.35 && pocPrice <= bodyBot + rowStep * 1.2 && c.c[i] >= pocPrice - rowStep * 0.5;

    if (!isTopWickPoc && !isBotWickPoc) continue;

    const matching = barPrints.filter((pr) => Math.abs(pr.price - pocPrice) <= tol);
    if (matching.length === 0) continue;

    const printUsd = matching.reduce((s, x) => s + x.usd, 0);
    const printQty = matching.reduce((s, x) => s + x.qty, 0);

    out.push({
      time: barT,
      dir: isTopWickPoc ? "bear" : "bull",
      pocPrice,
      extremePrice: isTopWickPoc ? c.h[i] : c.l[i],
      printUsd,
      printQty,
    });
  }

  return out;
}

export class BigPrintsLayer {
  enabled = false;
  settings: BigPrintSettings = { ...DEFAULT_BIG_PRINTS_SETTINGS };
  data: BigTrades | null = null;
  prints: AggregatedPrint[] = [];
  absorptions: WickPocAbsorption[] = [];

  private ctx: BigPrintsContext | null = null;
  private allCandles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private times: number[] = [];
  private tf = 60;
  private live: Engine | null = null;
  private taken = 0;
  private rowStep = 0;

  // Footprint cache for Wick POC detection in History mode
  private fpCells = new Map<number, FPCell>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private fetchTimer: number | undefined;
  private generation = 0;

  private hits: Hit[] = [];
  private prims: BigPrintsPrimitive[] = [];
  private usdMax = 1;

  constructor(private chart: IChartApi) {}

  attachTo(series: ISeriesApi<SeriesType, Time>) {
    const p = new BigPrintsPrimitive(this, series);
    series.attachPrimitive(p);
    this.prims.push(p);
  }

  setContext(ctx: BigPrintsContext, c: { t: number[] }, all: Pick<Candles, "t" | "o" | "h" | "l" | "c">) {
    const id = (x: BigPrintsContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.times = c.t;
    this.tf = ctx.tfSeconds;
    this.allCandles = all;
    if (!same) {
      this.fpCells.clear();
      this.fetchedChunks.clear();
      this.pendingChunks.clear();
      this.generation++;
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    } else if (this.rowStep <= 0) {
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    }
    if (this.enabled) {
      this.recompute();
      this.scheduleFpFetch();
    }
  }

  setCandles(times: number[], tfSeconds: number) {
    this.times = times;
    this.tf = tfSeconds;
    this.redraw();
  }

  setData(d: BigTrades | null) {
    this.data = d;
    this.recompute();
  }

  setLive(e: Engine | null, history: BigTrades | null) {
    this.live = e;
    this.taken = 0;
    this.fpCells.clear();
    this.fetchedChunks.clear();
    this.pendingChunks.clear();
    this.generation++;
    if (!e) return;
    const h = history ?? { t: [], sell: [], q: [], n: [], p: [], pmin: [], pmax: [], days: [] };
    this.data = {
      t: [...h.t], sell: [...h.sell], q: [...h.q], n: [...h.n], p: [...h.p],
      pmin: [...h.pmin], pmax: [...h.pmax], days: [...h.days],
    };
    this.refresh();
  }

  refresh() {
    const e = this.live;
    const d = this.data;
    if (!e || !d) return;
    const b = e.big;
    for (; this.taken < b.t.length; this.taken++) {
      const i = this.taken;
      d.t.push(b.t[i]); d.sell.push(b.sell[i]); d.q.push(b.q[i]); d.n.push(b.n[i]); d.p.push(b.p[i]);
      d.pmin.push(b.pmin[i]); d.pmax.push(b.pmax[i]);
    }
    this.recompute();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) {
      this.recompute();
      this.scheduleFpFetch();
    } else {
      this.prints = [];
      this.absorptions = [];
      this.hits = [];
      this.redraw();
    }
  }

  update(partial: Partial<BigPrintSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) {
      this.recompute();
      this.scheduleFpFetch();
    }
  }

  count() { return this.prints.length; }
  absorptionCount() { return this.absorptions.length; }

  absorptionAt(time: number): WickPocAbsorption | null {
    return this.absorptions.find((a) => a.time === time) ?? null;
  }

  hitTest(x: number, y: number): AggregatedPrint | null {
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      const dx = x - h.x;
      const dy = y - h.y;
      if (dx * dx + dy * dy <= h.r * h.r) return this.prints[h.idx] ?? null;
    }
    return null;
  }

  redraw() { for (const p of this.prims) p.requestUpdate(); }

  private getFpForTime(t: number): FPCell | null {
    if (!this.ctx || this.rowStep <= 0) return null;
    if (this.live && t >= this.live.base) {
      const fp = this.live.footprint(t, this.ctx.tfSeconds, this.rowStep);
      return fp ? { minR: fp.r0, b: fp.b, s: fp.s } : null;
    }
    return this.fpCells.get(t) ?? null;
  }

  private scheduleFpFetch() {
    if (!this.enabled || !this.settings.wickAbs || !this.ctx || !this.allCandles) return;
    if (this.fetchTimer !== undefined) return;
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = undefined;
      this.fetchFpNeeded();
    }, 100);
  }

  private async fetchFpNeeded() {
    const ctx = this.ctx;
    const all = this.allCandles;
    if (!this.enabled || !this.settings.wickAbs || !ctx || !all || this.rowStep <= 0 || all.t.length === 0) return;

    const n = all.t.length;
    const startIdx = Math.max(0, n - 300);
    const tf = ctx.tfSeconds;
    const step = CHUNK_BARS * tf;
    const needed = new Set<number>();

    for (let i = startIdx; i < n; i++) {
      const t = all.t[i];
      if (this.live && t >= this.live.base) continue;
      const k = Math.floor(t / step) * step;
      if (!this.fetchedChunks.has(k) && !this.pendingChunks.has(k)) needed.add(k);
    }
    if (needed.size === 0) return;

    const gen = this.generation;
    const end = historyEnd(ctx.end, this.live);
    await Promise.all([...needed].map(async (k) => {
      this.pendingChunks.add(k);
      try {
        const chunk: FootprintChunk = await getFootprint(ctx.symbol, ctx.start, end, ctx.tf, this.rowStep, k, k + step);
        if (gen !== this.generation) return;
        for (let i = 0; i < chunk.t.length; i++) {
          const a = chunk.off[i], z = chunk.off[i + 1];
          if (z <= a) continue;
          let minR = Infinity, maxR = -Infinity;
          for (let j = a; j < z; j++) {
            if (chunk.r[j] < minR) minR = chunk.r[j];
            if (chunk.r[j] > maxR) maxR = chunk.r[j];
          }
          const b = new Float64Array(maxR - minR + 1);
          const s = new Float64Array(maxR - minR + 1);
          for (let j = a; j < z; j++) {
            const idx = chunk.r[j] - minR;
            b[idx] = chunk.b[j];
            s[idx] = chunk.s[j];
          }
          this.fpCells.set(chunk.t[i], { minR, b, s });
        }
        this.fetchedChunks.add(k);
      } catch { /* ignore */ }
      finally {
        if (gen === this.generation) this.pendingChunks.delete(k);
      }
    }));

    if (gen === this.generation && this.enabled) this.recompute();
  }

  recompute() {
    if (!this.enabled || !this.data) {
      this.prints = [];
      this.absorptions = [];
      this.redraw();
      return;
    }
    this.prints = aggregateBigPrints(this.data, this.settings);
    this.usdMax = this.prints.reduce((m, p) => Math.max(m, p.usd), this.settings.minUsd);

    if (this.settings.wickAbs && this.allCandles && this.ctx && this.rowStep > 0) {
      this.absorptions = detectWickPocAbsorptions(
        this.allCandles,
        this.prints,
        this.ctx.tfSeconds,
        this.rowStep,
        (t) => this.getFpForTime(t),
        this.live !== null,
      );
    } else {
      this.absorptions = [];
    }
    this.redraw();
  }

  private xAt(ms: number, ts: ReturnType<IChartApi["timeScale"]>): number | null {
    const n = this.times.length;
    if (n === 0) return null;
    const sec = ms / 1000;
    const tf = this.tf;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (this.times[m] <= sec) lo = m;
      else hi = m - 1;
    }
    if (sec < this.times[lo] || sec >= this.times[lo] + tf) return null;
    const x = ts.logicalToCoordinate(lo as Logical);
    if (x === null) return null;
    const sp = ts.options().barSpacing;
    return x + ((sec - this.times[lo]) / tf - 0.5) * sp;
  }

  draw(scope: CanvasRenderingTarget2D, series: ISeriesApi<SeriesType, Time>) {
    if (!this.enabled || (this.prints.length === 0 && this.absorptions.length === 0) || this.times.length === 0) {
      this.hits = [];
      return;
    }

    const ts = this.chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) { this.hits = []; return; }

    const t0 = this.times[Math.max(0, Math.floor(range.from))] * 1000;
    const t1 = (this.times[Math.min(this.times.length - 1, Math.ceil(range.to))] + this.tf) * 1000;

    const visIdx: number[] = [];
    for (let i = 0; i < this.prints.length; i++) {
      const t = this.prints[i].t;
      if (t >= t0 && t <= t1) visIdx.push(i);
    }
    if (visIdx.length > this.settings.maxPrints) {
      visIdx.sort((a, b) => this.prints[b].usd - this.prints[a].usd);
      visIdx.length = this.settings.maxPrints;
      visIdx.sort((a, b) => a - b);
    }

    const hits: Hit[] = [];
    const logMin = Math.log10(Math.max(1000, this.settings.minUsd));
    const logMax = Math.max(logMin + 0.5, Math.log10(Math.max(this.usdMax, this.settings.minUsd * 2)));

    scope.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      const pxRatio = (hr + vr) * 0.5;
      ctx.save();
      ctx.font = `700 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // 1. Draw ATAS-style Big Print bubbles
      for (const idx of visIdx) {
        const pr = this.prints[idx];
        const xCss = this.xAt(pr.t, ts);
        const yCss = series.priceToCoordinate(pr.price);
        if (xCss === null || yCss === null) continue;

        const norm = Math.max(0, Math.min(1, (Math.log10(pr.usd) - logMin) / (logMax - logMin)));
        const rCss = 7 + norm * 16;
        const x = xCss * hr;
        const y = yCss * vr;
        const r = rCss * pxRatio;

        const rgb = pr.sell ? SELL_RGB : BUY_RGB;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${0.26 + norm * 0.22})`;
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, 1.9 * pxRatio);
        ctx.strokeStyle = `rgba(${rgb}, 0.95)`;
        ctx.stroke();

        if (this.settings.showLabels && rCss >= 9) {
          const tag = this.settings.labelMode === "vol" ? fmtVol(pr.qty) : fmtUsd(pr.usd);
          ctx.lineWidth = 3 * vr;
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(11,14,19,0.92)";
          ctx.strokeText(tag, x, y);
          ctx.fillStyle = "#f0f6fc";
          ctx.fillText(tag, x, y);
        }

        hits.push({ x: xCss, y: yCss, r: rCss + 3, idx });
      }

      // 2. Draw Wick POC + Big Print Strong Absorption highlights (★ ABS)
      if (this.settings.wickAbs && this.absorptions.length > 0) {
        const sp = Math.max(8, ts.options().barSpacing);
        for (const ab of this.absorptions) {
          if (ab.time * 1000 < t0 || ab.time * 1000 > t1) continue;
          const xCss = ts.timeToCoordinate(ab.time as Time);
          const yPocCss = series.priceToCoordinate(ab.pocPrice);
          const yExtCss = series.priceToCoordinate(ab.extremePrice);
          if (xCss === null || yPocCss === null || yExtCss === null) continue;

          const x = Math.round((xCss as number) * hr);
          const yPoc = Math.round((yPocCss as number) * vr);
          const yExt = Math.round((yExtCss as number) * vr);
          const color = ab.dir === "bull" ? "#2fe0b9" : "#ff6b6b";

          // Glowing gold ring around the Wick POC level
          const boxW = Math.round(Math.max(18, Math.min(44, sp * 0.85)) * hr);
          const boxH = Math.round(12 * vr);
          ctx.fillStyle = "rgba(255, 204, 0, 0.22)";
          ctx.fillRect(x - Math.round(boxW / 2), yPoc - Math.round(boxH / 2), boxW, boxH);
          ctx.strokeStyle = "#ffcc00";
          ctx.lineWidth = Math.max(1.5, 1.8 * pxRatio);
          ctx.strokeRect(x - Math.round(boxW / 2), yPoc - Math.round(boxH / 2), boxW, boxH);

          // Crisp ★ ABS badge above top wick or below bottom wick
          const dirSign = ab.dir === "bull" ? 1 : -1;
          const yBadge = yExt + Math.round(16 * vr) * dirSign;
          const badge = ab.dir === "bull" ? "★ ABS ▲" : "★ ABS ▼";

          ctx.lineWidth = 3.5 * vr;
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(11,14,19,0.95)";
          ctx.strokeText(badge, x, yBadge);
          ctx.fillStyle = "#ffcc00";
          ctx.fillText(badge, x, yBadge);

          // Subtle connector dot at extreme
          ctx.beginPath();
          ctx.arc(x, yExt, Math.max(2.5, 3 * pxRatio), 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }
      }

      ctx.restore();
    });

    this.hits = hits;
  }
}

class BigPrintsPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(private layer: BigPrintsLayer, private series: ISeriesApi<SeriesType, Time>) {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => layer.draw(target, this.series),
    };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }
  attached(p: { requestUpdate: () => void }) { this.requestUpdateFn = p.requestUpdate; }
  detached() { this.requestUpdateFn = null; }
  paneViews() { return this.views; }
  requestUpdate() { this.requestUpdateFn?.(); }
}
