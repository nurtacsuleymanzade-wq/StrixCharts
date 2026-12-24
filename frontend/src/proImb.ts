/**
 * Institutional Stacked Imbalance ("Imb+").
 *
 * Completely independent from the original `S.Imb` layer (leaves `stackedImb.ts` untouched).
 * Works across ALL loaded days on the chart (`lookback: 0` = full loaded history).
 * Enforces the 5 institutional orderflow rules on real Footprint row data:
 *   1. Min Row Volume Filter: every imbalanced row must have >= `minRowMult` × bar's average row volume.
 *   2. Impulse vs. Trapped Classification:
 *      - IMP (Impulse): stack aligns with candle close direction (true defense zone).
 *      - TRAP (Trapped): stack opposes candle close direction (trapped traders / magnet).
 *   3. Displacement Filter: skips tiny flat micro-doji bars.
 *   4. Body-Break Invalidation (Not 1-Tick Wick): first wick touch marks the zone TESTED (the actual
 *      reaction entry zone); the zone only closes when a subsequent candle CLOSES cleanly through it.
 *   5. Zone Merging: adjacent/overlapping stacks of the same side & type merge into one clean block.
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

export interface ProImbSettings {
  ratio: number;          // diagonal ratio (2, 3, 4 -> 200%, 300%, 400%)
  minStack: number;       // min consecutive imbalanced rows (2..6, default 3)
  minRowMult: number;     // min row volume relative to bar average row volume (1.0..3.0, default 1.2)
  showTrapped: boolean;   // also show Trapped Stacks (amber/violet)
  showClosed: boolean;    // keep body-broken zones visible for backtesting
  lookback: number;       // 0 = ALL loaded days on chart; >0 = last N bars
}

export const DEFAULT_PRO_IMB_SETTINGS: ProImbSettings = {
  ratio: 3,
  minStack: 3,
  minRowMult: 1.2,
  showTrapped: true,
  showClosed: true,
  lookback: 0,            // 0 = scan every loaded day on the chart
};

export interface ProImbContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface FPCell {
  minR: number;
  b: Float64Array;
  s: Float64Array;
}

export type ImbRole = "impulse" | "trapped";
export type ImbStatus = "untested" | "tested" | "closed";

export interface ProImbZone {
  id: string;
  side: "buy" | "sell";
  role: ImbRole;
  low: number;
  high: number;
  mid: number;
  startTime: number;
  endTime: number | null;
  status: ImbStatus;
  firstTouchTime: number | null;
  rows: number;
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
 * Pure Institutional Stacked Imbalance detector & lifecycle engine.
 */
export function detectProImbalances(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  getFp: (time: number) => FPCell | null,
  rowStep: number,
  s: ProImbSettings,
  excludeLast = false,
): ProImbZone[] {
  const n = c.t.length;
  const closedEnd = excludeLast ? Math.max(0, n - 1) : n;
  if (closedEnd < 10 || rowStep <= 0) return [];

  // lookback <= 0 means scan ALL loaded days/bars on the chart
  const scanStart = s.lookback > 0
    ? Math.max(5, closedEnd - Math.max(20, Math.round(s.lookback)))
    : 5;
  const minStack = Math.max(2, Math.min(6, Math.round(s.minStack)));

  // Rolling 14-bar ATR for displacement filter
  const atr = new Float64Array(closedEnd);
  let trSum = 0;
  for (let i = 0; i < closedEnd; i++) {
    const tr = i === 0
      ? c.h[i] - c.l[i]
      : Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - c.c[i - 1]), Math.abs(c.l[i] - c.c[i - 1]));
    if (i < 14) { trSum += tr; atr[i] = trSum / (i + 1); }
    else atr[i] = (atr[i - 1] * 13 + tr) / 14;
  }

  const rawZones: ProImbZone[] = [];

  for (let i = scanStart; i < closedEnd; i++) {
    const fp = getFp(c.t[i]);
    if (!fp || fp.b.length < minStack + 1) continue;

    const range = c.h[i] - c.l[i];
    if (range <= 0) continue;
    const body = Math.abs(c.c[i] - c.o[i]);
    // Rule 3: Displacement filter (skip tiny micro-dojis)
    if (range < atr[i] * 0.45 && body < range * 0.25) continue;

    const len = fp.b.length;
    let totalVol = 0;
    for (let k = 0; k < len; k++) totalVol += fp.b[k] + fp.s[k];
    const avgRowVol = totalVol / len;
    const minRowVol = avgRowVol * Math.max(0.5, s.minRowMult); // Rule 1: Min Row Volume Filter

    const closePos = (c.c[i] - c.l[i]) / range;
    const isBullBar = c.c[i] > c.o[i] || closePos >= 0.60;
    const isBearBar = c.c[i] < c.o[i] || closePos <= 0.40;

    let runStart = -1;
    let runCount = 0;
    const pushRun = (side: "buy" | "sell", r0: number, cnt: number) => {
      if (cnt < minStack) return;
      const role: ImbRole = side === "buy"
        ? (isBullBar ? "impulse" : "trapped")
        : (isBearBar ? "impulse" : "trapped");
      if (role === "trapped" && !s.showTrapped) return;

      const low = clean((fp.minR + r0) * rowStep);
      const high = clean((fp.minR + r0 + cnt) * rowStep);
      rawZones.push({
        id: `${side}|${role}|${c.t[i]}|${low}`,
        side,
        role,
        low,
        high,
        mid: (low + high) / 2,
        startTime: c.t[i],
        endTime: null,
        status: "untested",
        firstTouchTime: null,
        rows: cnt,
      });
    };

    // Scan Buy Imbalances: b[k] >= ratio * s[k-1]
    for (let k = 1; k < len; k++) {
      const ask = fp.b[k];
      const bidBelow = fp.s[k - 1];
      const rowVol = ask + fp.s[k];
      const ok = rowVol >= minRowVol && (bidBelow === 0 ? ask > minRowVol : ask >= bidBelow * s.ratio);
      if (ok) {
        if (runStart < 0) runStart = k;
        runCount++;
      } else {
        pushRun("buy", runStart, runCount);
        runStart = -1;
        runCount = 0;
      }
    }
    pushRun("buy", runStart, runCount);

    // Scan Sell Imbalances: s[k] >= ratio * b[k+1]
    runStart = -1;
    runCount = 0;
    for (let k = 0; k < len - 1; k++) {
      const bid = fp.s[k];
      const askAbove = fp.b[k + 1];
      const rowVol = bid + fp.b[k];
      const ok = rowVol >= minRowVol && (askAbove === 0 ? bid > minRowVol : bid >= askAbove * s.ratio);
      if (ok) {
        if (runStart < 0) runStart = k;
        runCount++;
      } else {
        pushRun("sell", runStart, runCount);
        runStart = -1;
        runCount = 0;
      }
    }
    pushRun("sell", runStart, runCount);
  }

  // Rule 5: Merge overlapping/adjacent zones of same side & role formed within 2 bars
  const merged: ProImbZone[] = [];
  for (const z of rawZones) {
    let prev: ProImbZone | undefined;
    for (let mIdx = merged.length - 1; mIdx >= Math.max(0, merged.length - 12); mIdx--) {
      const m = merged[mIdx];
      if (
        m.side === z.side &&
        m.role === z.role &&
        Math.abs(z.startTime - m.startTime) <= 300 * 6 &&
        z.low <= m.high + rowStep &&
        z.high >= m.low - rowStep
      ) {
        prev = m;
        break;
      }
    }
    if (prev) {
      prev.low = Math.min(prev.low, z.low);
      prev.high = Math.max(prev.high, z.high);
      prev.mid = (prev.low + prev.high) / 2;
      prev.rows = Math.max(prev.rows, z.rows);
    } else {
      merged.push(z);
    }
  }

  // Rule 4: Causal Body-Break Lifecycle (first wick touch = TESTED; close beyond = CLOSED)
  const timeToIdx = new Map<number, number>();
  for (let i = 0; i < closedEnd; i++) timeToIdx.set(c.t[i], i);

  for (const z of merged) {
    const sIdx = timeToIdx.get(z.startTime);
    if (sIdx === undefined) continue;
    for (let j = sIdx + 1; j < closedEnd; j++) {
      const touched = c.l[j] <= z.high && c.h[j] >= z.low;
      if (touched && z.status === "untested") {
        z.status = "tested";
        z.firstTouchTime = c.t[j];
      }
      const broken = z.side === "buy"
        ? (z.role === "impulse" ? c.c[j] < z.low : c.c[j] > z.high)
        : (z.role === "impulse" ? c.c[j] > z.high : c.c[j] < z.low);
      if (broken) {
        z.status = "closed";
        z.endTime = c.t[j];
        break;
      }
    }
  }

  return merged;
}

export class ProImbLayer {
  enabled = false;
  settings: ProImbSettings = { ...DEFAULT_PRO_IMB_SETTINGS };
  stats = { untested: 0, tested: 0, trapped: 0 };

  private ctx: ProImbContext | null = null;
  private allCandles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private live: Engine | null = null;
  private rowStep = 0;

  private cells = new Map<number, FPCell>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private failedChunks = new Map<number, number>();
  private fetchTimer: number | undefined;
  private fetchingLoop = false;
  private generation = 0;

  private zones: ProImbZone[] = [];
  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: ProImbPrimitive;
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
    this.prim = new ProImbPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  getActiveZones(): ProImbZone[] {
    return this.enabled ? this.zones.filter((z) => z.status !== "closed") : [];
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) {
      this.recompute();
      this.scheduleFetch();
    } else {
      this.zones = [];
      this.stats = { untested: 0, tested: 0, trapped: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<ProImbSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) {
      this.recompute();
      this.scheduleFetch();
    }
  }

  setLive(e: Engine | null) {
    this.live = e;
    this.cells.clear();
    this.fetchedChunks.clear();
    this.pendingChunks.clear();
    this.failedChunks.clear();
    this.generation++;
    if (this.enabled) {
      this.recompute();
      this.scheduleFetch();
    }
  }

  setContext(ctx: ProImbContext, all: Pick<Candles, "t" | "o" | "h" | "l" | "c">) {
    const id = (x: ProImbContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.allCandles = all;
    if (!same) {
      this.cells.clear();
      this.fetchedChunks.clear();
      this.pendingChunks.clear();
      this.failedChunks.clear();
      this.generation++;
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    } else if (this.rowStep <= 0) {
      this.rowStep = pickRowStep(all.h, all.l, ctx.tick);
    }
    if (this.enabled) {
      this.recompute();
      this.scheduleFetch();
    }
  }

  redraw() { this.prim.requestUpdate(); }

  private getFpForTime(t: number): FPCell | null {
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
    }, 80);
  }

  private async fetchNeeded() {
    if (this.fetchingLoop) return;
    const ctx = this.ctx;
    const all = this.allCandles;
    if (!this.enabled || !ctx || !all || this.rowStep <= 0 || all.t.length === 0) return;

    const n = all.t.length;
    const startIdx = this.settings.lookback > 0
      ? Math.max(0, n - Math.max(20, Math.round(this.settings.lookback)))
      : 0;
    const tf = ctx.tfSeconds;
    const step = CHUNK_BARS * tf;
    const neededSet = new Set<number>();
    const nowMs = Date.now();

    for (let i = startIdx; i < n; i++) {
      const t = all.t[i];
      if (this.live && t >= this.live.base) continue;
      const k = Math.floor(t / step) * step;
      if (!this.fetchedChunks.has(k) && !this.pendingChunks.has(k) && (this.failedChunks.get(k) ?? 0) <= nowMs) {
        neededSet.add(k);
      }
    }
    if (neededSet.size === 0) return;

    // Fetch newest chunks first in throttled batches so recent days appear immediately
    // and older days stream in seamlessly across the full loaded date range.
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
        if (gen === this.generation && this.enabled) this.recompute();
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

  recompute() {
    if (!this.enabled || !this.allCandles || !this.ctx || this.allCandles.t.length < 10) {
      this.zones = [];
      this.stats = { untested: 0, tested: 0, trapped: 0 };
      this.redraw();
      return;
    }
    if (this.rowStep <= 0) this.rowStep = pickRowStep(this.allCandles.h, this.allCandles.l, this.ctx.tick);
    this.zones = detectProImbalances(
      this.allCandles,
      (t) => this.getFpForTime(t),
      this.rowStep,
      this.settings,
      this.live !== null,
    );
    let untested = 0, tested = 0, trapped = 0;
    for (const z of this.zones) {
      if (z.status === "untested") untested++;
      else if (z.status === "tested") tested++;
      if (z.status !== "closed" && z.role === "trapped") trapped++;
    }
    this.stats = { untested, tested, trapped };
    this.redraw();
  }

  /** Map any bar timestamp (even scrolled off-screen to the left/right) to bitmap X. */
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
    ctx.font = `600 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";

    for (const z of this.zones) {
      if (z.status === "closed" && !this.settings.showClosed) continue;
      // Skip zones completely outside visible time range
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
      const h = Math.max(3, yBot - yTop);

      const isTrap = z.role === "trapped";
      const rgb = isTrap
        ? (z.side === "buy" ? "255, 196, 0" : "192, 132, 252")
        : (z.side === "buy" ? "0, 230, 180" : "255, 82, 82");

      // High-contrast opacity tuned for dark #0b0e13 background + backtesting visibility
      const fillA = z.status === "untested" ? 0.28 : z.status === "tested" ? 0.19 : 0.13;
      const borderA = z.status === "untested" ? 0.96 : z.status === "tested" ? 0.78 : 0.52;

      ctx.fillStyle = `rgba(${rgb}, ${fillA})`;
      ctx.fillRect(x0, yTop, w, h);

      ctx.strokeStyle = `rgba(${rgb}, ${borderA})`;
      ctx.lineWidth = z.status === "untested" ? Math.max(2, Math.round(2 * vr)) : Math.max(1.2, Math.round(1.4 * vr));
      if (z.status !== "untested" || isTrap) {
        ctx.setLineDash([Math.round(4 * hr), Math.round(3 * hr)]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.strokeRect(x0, yTop, w, h);
      ctx.setLineDash([]);

      // First-touch reaction dot
      if (z.firstTouchTime !== null) {
        const txCss = ts.timeToCoordinate(z.firstTouchTime as Time);
        if (txCss !== null) {
          const tx = Math.round((txCss as number) * hr);
          const ty = Math.round((yTop + yBot) / 2);
          ctx.beginPath();
          ctx.arc(tx, ty, Math.max(2.5, 3 * hr), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${rgb}, 0.95)`;
          ctx.fill();
        }
      }

      // Label at right edge for active zones
      if (z.status !== "closed") {
        const tag = `${isTrap ? "TRAP" : "IMP"} ${z.status === "tested" ? "·T" : ""} ${z.mid.toFixed(prec)}`;
        ctx.textAlign = "right";
        ctx.fillStyle = `rgba(${rgb}, 0.95)`;
        ctx.fillText(tag, bitmapSize.width - Math.round(8 * hr), Math.round((yTop + yBot) / 2));
      }
    }

    ctx.restore();
  }
}

class ProImbPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: ProImbLayer) {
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

export type _ProImbLogical = Logical;
