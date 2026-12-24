/**
 * Dedicated Professional Trapped Stacked Imbalance ("Trap+") Indicator.
 *
 * Independent from S.Imb and Imb+. Scans ALL loaded days on the chart.
 * Institutional Trapped Orderflow Logic:
 *   1. Real Stacked Imbalance: >= `minStack` consecutive diagonal imbalanced rows (>= `ratio`x)
 *      where each row carries meaningful volume (>= `minRowMult` * bar average row volume).
 *   2. Trapped Confirmation (Opposing Close + Wick Squeeze):
 *      - Bullish Trap ("TRAP ▲" — Trapped Sellers): Aggressive SELL stack forms in the lower half/wick,
 *        yet the candle closes ABOVE the stack (sellers are immediately underwater).
 *      - Bearish Trap ("TRAP ▼" — Trapped Buyers): Aggressive BUY stack forms in the upper half/wick,
 *        yet the candle closes BELOW the stack (buyers are immediately underwater).
 *   3. Grading (A+ vs A):
 *      - A+: Stack sits in the extreme 45% wick AND candle closes cleanly beyond the stack in the reversal direction.
 *      - A: Standard opposing-close trapped stacked imbalance.
 *   4. Lifecycle: Stays ACTIVE until a subsequent candle body-closes through the far side (rescuing trapped traders).
 *   5. Live Callback: Fires `onNewTrap` on newly closed bars in Live mode for Telegram alerts.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { getFootprint, type Candles, type FootprintChunk } from "./api";
import { historyEnd, type Engine } from "./engine";
import { ui } from "./ui";

export interface TrappedImbSettings {
  ratio: number;        // diagonal imbalance ratio (2..4, default 3)
  minStack: number;     // min consecutive rows (2..6, default 3)
  minRowMult: number;   // min row vol vs bar avg (1.0..3.0, default 1.2)
  onlyAPlus: boolean;   // filter to A+ extreme wick traps only
  showClosed: boolean;  // keep invalidated/rescued zones visible for backtesting
}

export const DEFAULT_TRAPPED_IMB_SETTINGS: TrappedImbSettings = {
  ratio: 3,
  minStack: 3,
  minRowMult: 1.2,
  onlyAPlus: false,
  showClosed: true,
};

export interface TrappedImbContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface TrapFPCell {
  minR: number;
  b: Float64Array;
  s: Float64Array;
}

export interface TrappedImbZone {
  id: string;
  dir: "bull" | "bear";     // bull = trapped sellers (reversal UP ▲), bear = trapped buyers (reversal DOWN ▼)
  grade: "A+" | "A";
  low: number;
  high: number;
  mid: number;
  closePrice: number;
  startTime: number;
  endTime: number | null;
  status: "active" | "tested" | "closed";
  rows: number;
  stackVol: number;
  volSharePct: number;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const CHUNK_BARS = 120;
const MAX_CONCURRENT_FETCH = 4;
const ROW_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
const clean = (x: number) => Number(x.toPrecision(12));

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
 * Pure institutional Trapped Stacked Imbalance detector (zero-repaint on closed bars).
 */
export function detectTrappedImbalances(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  getFp: (time: number) => TrapFPCell | null,
  rowStep: number,
  s: TrappedImbSettings,
  excludeLast = false,
): TrappedImbZone[] {
  const n = c.t.length;
  const closedEnd = excludeLast ? Math.max(0, n - 1) : n;
  if (closedEnd < 10 || rowStep <= 0) return [];

  const minStack = Math.max(2, Math.min(6, Math.round(s.minStack)));

  // Rolling 14-bar ATR to skip flat micro-doji noise
  const atr = new Float64Array(closedEnd);
  let trSum = 0;
  for (let i = 0; i < closedEnd; i++) {
    const tr = i === 0
      ? c.h[i] - c.l[i]
      : Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - c.c[i - 1]), Math.abs(c.l[i] - c.c[i - 1]));
    if (i < 14) { trSum += tr; atr[i] = trSum / (i + 1); }
    else atr[i] = (atr[i - 1] * 13 + tr) / 14;
  }

  const out: TrappedImbZone[] = [];

  for (let i = 5; i < closedEnd; i++) {
    const fp = getFp(c.t[i]);
    if (!fp || fp.b.length < minStack + 1) continue;

    const range = c.h[i] - c.l[i];
    if (range <= 0 || range < atr[i] * 0.45) continue;

    const len = fp.b.length;
    let totalVol = 0;
    for (let k = 0; k < len; k++) totalVol += fp.b[k] + fp.s[k];
    if (totalVol <= 0) continue;
    const minRowVol = (totalVol / len) * Math.max(0.5, s.minRowMult);

    const pushIfTrapped = (aggrSide: "buy" | "sell", r0: number, cnt: number, stackVol: number) => {
      if (cnt < minStack) return;
      const low = clean((fp.minR + r0) * rowStep);
      const high = clean((fp.minR + r0 + cnt) * rowStep);
      const mid = (low + high) / 2;
      const relPos = (mid - c.l[i]) / range; // 0 = bottom, 1 = top

      if (aggrSide === "buy") {
        // Aggressive BUY stack trapped -> candle must close BELOW the stack (or bearish close <= mid)
        const trapped = c.c[i] <= low || (c.c[i] < c.o[i] && c.c[i] <= mid && relPos >= 0.48);
        if (!trapped) return;
        const isAPlus = c.c[i] <= low && relPos >= 0.55;
        if (s.onlyAPlus && !isAPlus) return;
        out.push({
          id: `trap|bear|${c.t[i]}|${low}`,
          dir: "bear",
          grade: isAPlus ? "A+" : "A",
          low,
          high,
          mid,
          closePrice: c.c[i],
          startTime: c.t[i],
          endTime: null,
          status: "active",
          rows: cnt,
          stackVol,
          volSharePct: Math.min(100, (stackVol / totalVol) * 100),
        });
      } else {
        // Aggressive SELL stack trapped -> candle must close ABOVE the stack (or bullish close >= mid)
        const trapped = c.c[i] >= high || (c.c[i] > c.o[i] && c.c[i] >= mid && relPos <= 0.52);
        if (!trapped) return;
        const isAPlus = c.c[i] >= high && relPos <= 0.45;
        if (s.onlyAPlus && !isAPlus) return;
        out.push({
          id: `trap|bull|${c.t[i]}|${low}`,
          dir: "bull",
          grade: isAPlus ? "A+" : "A",
          low,
          high,
          mid,
          closePrice: c.c[i],
          startTime: c.t[i],
          endTime: null,
          status: "active",
          rows: cnt,
          stackVol,
          volSharePct: Math.min(100, (stackVol / totalVol) * 100),
        });
      }
    };

    // Buy Imbalance runs: b[k] >= ratio * s[k-1]
    let runStart = -1, runCount = 0, runVol = 0;
    for (let k = 1; k < len; k++) {
      const ask = fp.b[k];
      const bidBelow = fp.s[k - 1];
      const rowVol = ask + fp.s[k];
      const ok = rowVol >= minRowVol && (bidBelow === 0 ? ask > minRowVol : ask >= bidBelow * s.ratio);
      if (ok) {
        if (runStart < 0) runStart = k;
        runCount++;
        runVol += rowVol;
      } else {
        pushIfTrapped("buy", runStart, runCount, runVol);
        runStart = -1; runCount = 0; runVol = 0;
      }
    }
    pushIfTrapped("buy", runStart, runCount, runVol);

    // Sell Imbalance runs: s[k] >= ratio * b[k+1]
    runStart = -1; runCount = 0; runVol = 0;
    for (let k = 0; k < len - 1; k++) {
      const bid = fp.s[k];
      const askAbove = fp.b[k + 1];
      const rowVol = bid + fp.b[k];
      const ok = rowVol >= minRowVol && (askAbove === 0 ? bid > minRowVol : bid >= askAbove * s.ratio);
      if (ok) {
        if (runStart < 0) runStart = k;
        runCount++;
        runVol += rowVol;
      } else {
        pushIfTrapped("sell", runStart, runCount, runVol);
        runStart = -1; runCount = 0; runVol = 0;
      }
    }
    pushIfTrapped("sell", runStart, runCount, runVol);
  }

  // Lifecycle: stays active until a later closed bar rescues trapped traders (body close through far side)
  const timeToIdx = new Map<number, number>();
  for (let i = 0; i < closedEnd; i++) timeToIdx.set(c.t[i], i);

  for (const z of out) {
    const sIdx = timeToIdx.get(z.startTime);
    if (sIdx === undefined) continue;
    for (let j = sIdx + 1; j < closedEnd; j++) {
      const touched = c.l[j] <= z.high && c.h[j] >= z.low;
      if (touched && z.status === "active") z.status = "tested";
      const invalidated = z.dir === "bull" ? c.c[j] < z.low : c.c[j] > z.high;
      if (invalidated) {
        z.status = "closed";
        z.endTime = c.t[j];
        break;
      }
    }
  }

  return out;
}

export class TrappedImbLayer {
  enabled = false;
  settings: TrappedImbSettings = { ...DEFAULT_TRAPPED_IMB_SETTINGS };
  stats = { active: 0, aPlus: 0, total: 0 };
  onNewTrap: (trap: TrappedImbZone) => void = () => {};

  private ctx: TrappedImbContext | null = null;
  private allCandles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private live: Engine | null = null;
  private rowStep = 0;

  private cells = new Map<number, TrapFPCell>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private failedChunks = new Map<number, number>();
  private fetchTimer: number | undefined;
  private fetchingLoop = false;
  private generation = 0;
  private alertedIds = new Set<string>();
  private seededLive = false;

  private zones: TrappedImbZone[] = [];
  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: TrappedImbPrimitive;
  private view: View = { w: 0, h: 0, hr: 1, vr: 1, pTop: 0, D: 1 };

  constructor(private chart: IChartApi) {
    this.host = chart.addSeries(LineSeries, {
      color: "transparent",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new TrappedImbPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) {
      this.seededLive = false;
      this.recompute(false);
      this.scheduleFetch();
    } else {
      this.zones = [];
      this.stats = { active: 0, aPlus: 0, total: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<TrappedImbSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) {
      this.recompute(false);
      this.scheduleFetch();
    }
  }

  setLive(e: Engine | null) {
    this.live = e;
    this.cells.clear();
    this.fetchedChunks.clear();
    this.pendingChunks.clear();
    this.failedChunks.clear();
    this.alertedIds.clear();
    this.seededLive = false;
    this.generation++;
    if (this.enabled) {
      this.recompute(false);
      this.scheduleFetch();
    }
  }

  setContext(ctx: TrappedImbContext, all: Pick<Candles, "t" | "o" | "h" | "l" | "c">) {
    const id = (x: TrappedImbContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.allCandles = all;
    if (!same) {
      this.cells.clear();
      this.fetchedChunks.clear();
      this.pendingChunks.clear();
      this.failedChunks.clear();
      this.alertedIds.clear();
      this.seededLive = false;
      this.generation++;
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    } else if (this.rowStep <= 0) {
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    }
    if (this.enabled) {
      this.recompute(false);
      this.scheduleFetch();
    }
  }

  redraw() { this.prim.requestUpdate(); }

  private getFpForTime(t: number): TrapFPCell | null {
    if (!this.ctx || this.rowStep <= 0) return null;
    if (this.live && t >= this.live.base) {
      const fp = this.live.footprint(t, this.ctx.tfSeconds, this.rowStep);
      return fp ? { minR: fp.r0, b: fp.b, s: fp.s } : null;
    }
    return this.cells.get(t) ?? null;
  }

  private scheduleFetch() {
    if (!this.enabled || !this.ctx || !this.allCandles) return;
    if (this.fetchTimer !== undefined) return;
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = undefined;
      this.fetchNeeded();
    }, 90);
  }

  private async fetchNeeded() {
    if (this.fetchingLoop) return;
    const ctx = this.ctx;
    const all = this.allCandles;
    if (!this.enabled || !ctx || !all || this.rowStep <= 0 || all.t.length === 0) return;

    const n = all.t.length;
    const tf = ctx.tfSeconds;
    const step = CHUNK_BARS * tf;
    const neededSet = new Set<number>();
    const nowMs = Date.now();

    for (let i = 0; i < n; i++) {
      const t = all.t[i];
      if (this.live && t >= this.live.base) continue;
      const k = Math.floor(t / step) * step;
      if (!this.fetchedChunks.has(k) && !this.pendingChunks.has(k) && (this.failedChunks.get(k) ?? 0) <= nowMs) {
        neededSet.add(k);
      }
    }
    if (neededSet.size === 0) return;

    const queue = [...neededSet].sort((a, b) => b - a);
    const gen = this.generation;
    const end = historyEnd(ctx.end, this.live);

    this.fetchingLoop = true;
    try {
      for (let off = 0; off < queue.length; off += MAX_CONCURRENT_FETCH) {
        if (gen !== this.generation || !this.enabled) break;
        const batch = queue.slice(off, off + MAX_CONCURRENT_FETCH);
        await Promise.all(batch.map(async (k) => {
          this.pendingChunks.add(k);
          try {
            const chunk = await getFootprint(ctx.symbol, ctx.start, end, ctx.tf, this.rowStep, k, k + step);
            if (gen !== this.generation) return;
            this.ingestChunk(chunk);
            this.fetchedChunks.add(k);
          } catch {
            if (gen === this.generation) this.failedChunks.set(k, Date.now() + 6000);
          } finally {
            if (gen === this.generation) this.pendingChunks.delete(k);
          }
        }));
        if (gen === this.generation && this.enabled) this.recompute(false);
      }
    } finally {
      this.fetchingLoop = false;
    }
  }

  private ingestChunk(c: FootprintChunk) {
    for (let i = 0; i < c.t.length; i++) {
      const a = c.off[i], z = c.off[i + 1];
      if (z <= a) continue;
      let minR = Infinity, maxR = -Infinity;
      for (let j = a; j < z; j++) {
        if (c.r[j] < minR) minR = c.r[j];
        if (c.r[j] > maxR) maxR = c.r[j];
      }
      const len = maxR - minR + 1;
      const b = new Float64Array(len);
      const s = new Float64Array(len);
      for (let j = a; j < z; j++) {
        const idx = c.r[j] - minR;
        b[idx] = c.b[j];
        s[idx] = c.s[j];
      }
      this.cells.set(c.t[i], { minR, b, s });
    }
  }

  recompute(allowEmit = false) {
    if (!this.enabled || !this.allCandles || !this.ctx || this.allCandles.t.length < 10) {
      this.zones = [];
      this.stats = { active: 0, aPlus: 0, total: 0 };
      this.redraw();
      return;
    }
    if (this.rowStep <= 0) this.rowStep = pickRowStep(this.allCandles.h, this.allCandles.l, this.ctx.tick);
    this.zones = detectTrappedImbalances(
      this.allCandles,
      (t) => this.getFpForTime(t),
      this.rowStep,
      this.settings,
      this.live !== null,
    );

    let active = 0, aPlus = 0;
    for (const z of this.zones) {
      if (z.status !== "closed") {
        active++;
        if (z.grade === "A+") aPlus++;
      }
    }
    this.stats = { active, aPlus, total: this.zones.length };

    if (!this.seededLive) {
      for (const z of this.zones) this.alertedIds.add(z.id);
      this.seededLive = true;
    } else if (allowEmit && this.live !== null && this.allCandles.t.length >= 2) {
      const lastClosedT = this.allCandles.t[this.allCandles.t.length - 2];
      for (const z of this.zones) {
        if (z.startTime === lastClosedT && !this.alertedIds.has(z.id)) {
          this.alertedIds.add(z.id);
          this.onNewTrap(z);
        }
      }
    }

    this.redraw();
  }

  private xForTime(t: number, hr: number, wBmp: number, firstVisT: number, lastVisT: number): number {
    const xCss = this.chart.timeScale().timeToCoordinate(t as Time);
    if (xCss !== null) return Math.round((xCss as number) * hr);
    if (t <= firstVisT) return 0;
    if (t >= lastVisT) return wBmp;
    return 0;
  }

  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.ctx || !this.price || this.zones.length === 0) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const ts = this.chart.timeScale();
    const visRange = ts.getVisibleRange();
    const firstVisT = visRange ? (visRange.from as number) : 0;
    const lastVisT = visRange ? (visRange.to as number) : Number.MAX_SAFE_INTEGER;
    const prec = this.ctx.precision;

    ctx.save();
    ctx.textBaseline = "middle";

    for (const z of this.zones) {
      if (z.status === "closed" && !this.settings.showClosed) continue;
      if (z.startTime > lastVisT) continue;
      if (z.status === "closed" && z.endTime !== null && z.endTime < firstVisT) continue;

      const yTop = Math.round((this.view.pTop - z.high) * this.view.D);
      const yBot = Math.round((this.view.pTop - z.low) * this.view.D);
      if (yBot < 0 || yTop > bitmapSize.height) continue;

      const x0 = Math.max(0, this.xForTime(z.startTime, hr, bitmapSize.width, firstVisT, lastVisT));
      const x1 = z.status === "closed" && z.endTime !== null
        ? Math.min(bitmapSize.width, this.xForTime(z.endTime, hr, bitmapSize.width, firstVisT, lastVisT))
        : bitmapSize.width;
      const w = x1 - x0;
      if (w <= 2) continue;
      const h = Math.max(4, yBot - yTop);

      // Distinct institutional colors: Bullish Trap (Trapped Sellers) = Gold/Amber; Bearish Trap (Trapped Buyers) = Vivid Magenta/Purple
      const rgb = z.dir === "bull" ? "251, 191, 36" : "217, 70, 239";
      const fillA = z.status === "active" ? (z.grade === "A+" ? 0.30 : 0.22) : z.status === "tested" ? 0.18 : 0.10;
      const borderA = z.status === "active" ? 0.96 : z.status === "tested" ? 0.78 : 0.42;

      ctx.fillStyle = `rgba(${rgb}, ${fillA})`;
      ctx.fillRect(x0, yTop, w, h);

      ctx.strokeStyle = `rgba(${rgb}, ${borderA})`;
      ctx.lineWidth = z.grade === "A+" && z.status === "active" ? Math.max(2, Math.round(2 * vr)) : Math.max(1.2, Math.round(1.4 * vr));
      if (z.status !== "active") ctx.setLineDash([Math.round(4 * hr), Math.round(3 * hr)]);
      else ctx.setLineDash([]);
      ctx.strokeRect(x0, yTop, w, h);
      ctx.setLineDash([]);

      // Origin candle badge if visible
      if (z.startTime >= firstVisT && z.startTime <= lastVisT) {
        const badge = z.grade === "A+"
          ? (z.dir === "bull" ? "⚡A+ TRAP ▲" : "⚡A+ TRAP ▼")
          : (z.dir === "bull" ? "TRAP ▲" : "TRAP ▼");
        ctx.font = `700 ${Math.round(8.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
        const tw = ctx.measureText(badge).width;
        const padX = Math.round(4 * hr);
        const bh = Math.round(14 * vr);
        const by = z.dir === "bull" ? yBot + Math.round(9 * vr) : yTop - Math.round(9 * vr);
        ctx.fillStyle = `rgba(${rgb}, 0.92)`;
        ctx.beginPath();
        ctx.roundRect(x0, by - bh / 2, tw + padX * 2, bh, Math.round(3 * vr));
        ctx.fill();
        ctx.textAlign = "left";
        ctx.fillStyle = "#0b0e13";
        ctx.fillText(badge, x0 + padX, by + Math.round(0.5 * vr));
      }

      // Right-edge tag for active zones
      if (z.status !== "closed") {
        ctx.font = `600 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = "right";
        ctx.fillStyle = `rgba(${rgb}, 0.96)`;
        ctx.fillText(`TRAP ${z.dir === "bull" ? "▲" : "▼"} ${z.mid.toFixed(prec)}`, bitmapSize.width - Math.round(8 * hr), Math.round((yTop + yBot) / 2));
      }
    }

    ctx.restore();
  }
}

class TrappedImbPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: TrappedImbLayer) {
    const view = {
      draw: (target: CanvasRenderingTarget2D) => target.useBitmapCoordinateSpace((scope) => layer.draw(scope)),
    };
    this.views = [{ zOrder: () => "normal", renderer: () => view }];
  }
  attached(p: { requestUpdate: () => void }) { this.requestUpdateFn = p.requestUpdate; }
  detached() { this.requestUpdateFn = null; }
  paneViews() { return this.views; }
  requestUpdate() { this.requestUpdateFn?.(); }
}

export type _TrappedImbLogical = Logical;
