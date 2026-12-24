/**
 * Stacked Imbalance zones (breakout / momentum validation).
 *
 * Scans each candle's footprint rows at a fixed price resolution for consecutive diagonal
 * bid/ask imbalances (e.g. 3+ stacked rows of >= 300% buy or sell imbalance) and extends
 * each detected impulse band forward until price revisits and touches it.
 *
 * Works identically in History, Replay (zero lookahead), and Live modes.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive, type Logical,
  type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { getFootprint, type AfterRange, type FootprintChunk } from "./api";
import { historyEnd, type Engine } from "./engine";
import type { FPCandle } from "./footprint";
import { ui } from "./ui";

export interface StackedImbSettings {
  ratio: number;        // diagonal imbalance ratio (e.g. 3 = 300%)
  minStack: number;     // minimum consecutive imbalanced rows (2..6, default 3)
  lookback: number;     // max recent candles scanned (20..1000, default 250)
  grace: number;        // candles after formation before touch closes zone (0..20, default 1)
  showClosed: boolean;  // keep tested zones dimly visible up to touch candle
  alert: boolean;       // notify + chime on live/replay touch
}

export const DEFAULT_STACKED_IMB_SETTINGS: StackedImbSettings = {
  ratio: 3,
  minStack: 3,
  lookback: 250,
  grace: 1,
  showClosed: true,
  alert: false,
};

export interface StackedImbContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface StackedImbZone {
  time: number;         // candle open time (UTC seconds)
  side: "buy" | "sell";
  low: number;
  high: number;
  rows: number;         // number of stacked imbalanced rows
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const CHUNK_BARS = 240;
const LADDER: number[] = [];
for (let e = 0; e < 8; e++) for (const m of [1, 2, 5]) LADDER.push(m * 10 ** e);
const clean = (x: number) => Number(x.toPrecision(12));

const C = {
  buyActiveFill: "rgba(38, 166, 154, 0.18)",
  buyActiveBorder: "rgba(38, 166, 154, 0.72)",
  buyClosedFill: "rgba(38, 166, 154, 0.055)",
  buyClosedBorder: "rgba(38, 166, 154, 0.24)",
  buyLabel: "#4dd0c4",

  sellActiveFill: "rgba(239, 83, 80, 0.18)",
  sellActiveBorder: "rgba(239, 83, 80, 0.72)",
  sellClosedFill: "rgba(239, 83, 80, 0.055)",
  sellClosedBorder: "rgba(239, 83, 80, 0.24)",
  sellLabel: "#ff8a87",
};

/**
 * Pure stacked diagonal imbalance detector on a single candle's footprint.
 *
 * - Buy imbalance at row `k`:  b[k] >= ratio * s[k - 1]  (and b[k] > 0)
 * - Sell imbalance at row `k`: s[k] >= ratio * b[k + 1]  (and s[k] > 0)
 */
export function detectStackedImbalances(
  fp: Pick<FPCandle, "r0" | "b" | "s">,
  row: number,
  time: number,
  ratio: number,
  minStack: number,
  minCellVol = 0,
): StackedImbZone[] {
  const n = fp.b.length;
  if (n < 2) return [];
  const need = Math.max(2, Math.round(minStack));
  const out: StackedImbZone[] = [];

  // Buy stack (ask[k] vs bid[k - 1])
  let runStart = -1;
  for (let k = 1; k < n; k++) {
    const ask = fp.b[k];
    const bidBelow = fp.s[k - 1];
    const ok = ask > minCellVol && (bidBelow > 0 ? ask >= ratio * bidBelow : ask > minCellVol * 2);
    if (ok) {
      if (runStart < 0) runStart = k;
    } else {
      if (runStart >= 0 && k - runStart >= need) {
        out.push({
          time,
          side: "buy",
          low: clean((fp.r0 + runStart) * row),
          high: clean((fp.r0 + k) * row),
          rows: k - runStart,
        });
      }
      runStart = -1;
    }
  }
  if (runStart >= 0 && n - runStart >= need) {
    out.push({
      time,
      side: "buy",
      low: clean((fp.r0 + runStart) * row),
      high: clean((fp.r0 + n) * row),
      rows: n - runStart,
    });
  }

  // Sell stack (bid[k] vs ask[k + 1])
  runStart = -1;
  for (let k = 0; k < n - 1; k++) {
    const bid = fp.s[k];
    const askAbove = fp.b[k + 1];
    const ok = bid > minCellVol && (askAbove > 0 ? bid >= ratio * askAbove : bid > minCellVol * 2);
    if (ok) {
      if (runStart < 0) runStart = k;
    } else {
      if (runStart >= 0 && k - runStart >= need) {
        out.push({
          time,
          side: "sell",
          low: clean((fp.r0 + runStart) * row),
          high: clean((fp.r0 + k) * row),
          rows: k - runStart,
        });
      }
      runStart = -1;
    }
  }
  if (runStart >= 0 && (n - 1) - runStart >= need) {
    out.push({
      time,
      side: "sell",
      low: clean((fp.r0 + runStart) * row),
      high: clean((fp.r0 + n - 1) * row),
      rows: (n - 1) - runStart,
    });
  }

  return out;
}

export class StackedImbLayer {
  enabled = false;
  settings: StackedImbSettings = { ...DEFAULT_STACKED_IMB_SETTINGS };
  onStatus: (msg: string, err?: boolean) => void = () => {};
  onAlert: (msg: string) => void = () => {};
  stats = { active: 0, closed: 0, scanned: 0 };
  private lastActiveTargets: { price: number; label: string; side: "buy" | "sell" }[] = [];
  getActiveTargets() { return this.enabled ? this.lastActiveTargets : []; }

  private ctx: StackedImbContext | null = null;
  private times: number[] = [];
  private allTimes: number[] = [];
  private opens: number[] = [];
  private highs: number[] = [];
  private lows: number[] = [];
  private vols: number[] = [];
  private rowStep = 0;

  private cells = new Map<number, FPCandle>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private failedChunks = new Map<number, number>();
  private zoneCache = new Map<string, StackedImbZone[]>();
  private touchCache = new Map<string, { i: number; upto: number }>();
  private alerted = new Set<string>();

  private after: AfterRange | null = null;
  private live: Engine | null = null;
  private view: View | null = null;
  private fetchTimer: number | undefined;
  private generation = 0;
  private prim: StackedImbPrimitive;
  private carrier: ISeriesApi<"Line">;
  private price!: ISeriesApi<SeriesType, Time>;

  constructor(private chart: IChartApi) {
    this.carrier = chart.addSeries(LineSeries, {
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new StackedImbPrimitive(this);
    this.carrier.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) {
    this.price = s;
  }

  setAfter(a: AfterRange | null) {
    this.after = a;
    this.touchCache.clear();
    this.redraw();
  }

  setLive(e: Engine | null) {
    this.live = e;
    if (e) this.after = null;
    this.cells.clear();
    this.fetchedChunks.clear();
    this.pendingChunks.clear();
    this.failedChunks.clear();
    this.zoneCache.clear();
    this.touchCache.clear();
    this.alerted.clear();
    this.generation++;
    this.redraw();
  }

  setContext(
    ctx: StackedImbContext,
    c: { t: number[] },
    all: { t: number[]; o: number[]; h: number[]; l: number[]; v: number[] },
  ) {
    const id = (x: StackedImbContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.times = c.t;
    this.allTimes = all.t;
    this.opens = all.o;
    this.highs = all.h;
    this.lows = all.l;
    this.vols = all.v;
    this.touchCache.clear();
    this.carrier.applyOptions({ priceFormat: { type: "price", precision: ctx.precision, minMove: ctx.tick } });
    if (!same) {
      this.cells.clear();
      this.fetchedChunks.clear();
      this.pendingChunks.clear();
      this.failedChunks.clear();
      this.zoneCache.clear();
      this.alerted.clear();
      this.generation++;
      this.rowStep = 0;
    }
    this.redraw();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.redraw();
  }

  update(s: Partial<StackedImbSettings>) {
    const clearZones = s.ratio !== undefined || s.minStack !== undefined;
    const clearTouch = s.grace !== undefined;
    Object.assign(this.settings, s);
    if (clearZones) this.zoneCache.clear();
    if (clearTouch || clearZones) {
      this.touchCache.clear();
      this.alerted.clear();
    }
    this.redraw();
  }

  redraw() {
    this.prim.requestUpdate();
  }

  private indexAtOrAfter(t: number, ts = this.times): number {
    let lo = 0;
    let hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private xOfTime(t: number): number | null {
    const ts = this.chart.timeScale();
    const n = this.times.length;
    if (n === 0) return null;
    const sp = ts.options().barSpacing;
    if (t < this.times[0]) {
      const x0 = ts.logicalToCoordinate(0 as Logical);
      return x0 === null ? null : x0 - sp / 2 - ((this.times[0] - t) / this.ctx!.tfSeconds) * sp;
    }
    const i = this.indexAtOrAfter(t);
    const x = ts.logicalToCoordinate(Math.min(i, n - 1) as Logical);
    if (x === null) return null;
    if (i < n) return x - sp / 2;
    const tf = this.ctx!.tfSeconds;
    return x + sp / 2 + Math.max(0, (t - (this.times[n - 1] + tf)) / tf) * sp;
  }

  private scanRange(): { startIdx: number; endIdx: number } {
    const n = this.allTimes.length;
    if (n === 0) return { startIdx: 0, endIdx: -1 };
    const maxBars = Math.max(20, Math.min(1000, Math.round(this.settings.lookback)));
    return { startIdx: Math.max(0, n - maxBars), endIdx: n - 1 };
  }

  private scheduleFetch() {
    if (this.fetchTimer !== undefined) return;
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = undefined;
      this.fetchNeeded();
    }, 80);
  }

  private async fetchNeeded() {
    const ctx = this.ctx;
    if (!this.enabled || !ctx || this.rowStep <= 0 || this.allTimes.length === 0) return;
    const { startIdx, endIdx } = this.scanRange();
    const row = this.rowStep;
    const tf = ctx.tfSeconds;
    const step = CHUNK_BARS * tf;
    const needed = new Set<number>();
    const nowMs = Date.now();

    for (let i = startIdx; i <= endIdx; i++) {
      const t = this.allTimes[i];
      if (this.live && t >= this.live.base) continue; // served directly from live engine
      const k = Math.floor(t / step) * step;
      if (!this.fetchedChunks.has(k) && !this.pendingChunks.has(k) && (this.failedChunks.get(k) ?? 0) <= nowMs) {
        needed.add(k);
      }
    }
    if (needed.size === 0) return;

    const gen = this.generation;
    const end = historyEnd(ctx.end, this.live);
    await Promise.all([...needed].map(async (k) => {
      this.pendingChunks.add(k);
      try {
        const chunk = await getFootprint(ctx.symbol, ctx.start, end, ctx.tf, row, k, k + step);
        if (gen !== this.generation) return;
        this.ingestChunk(chunk);
        this.fetchedChunks.add(k);
      } catch (e) {
        if (gen !== this.generation) return;
        this.failedChunks.set(k, Date.now() + 5000);
        this.onStatus(`Stacked Imbalance data failed (${(e as Error).message})`, true);
      } finally {
        if (gen === this.generation) this.pendingChunks.delete(k);
      }
    }));

    if (gen === this.generation) this.redraw();
  }

  private ingestChunk(c: FootprintChunk) {
    for (let i = 0; i < c.t.length; i++) {
      const a = c.off[i];
      const z = c.off[i + 1];
      if (z <= a) continue;
      let minR = Infinity;
      let maxR = -Infinity;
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
      this.cells.set(c.t[i], { r0: minR, b, s, poc: 0, maxSide: 0 });
    }
  }

  private candleFp(t: number): FPCandle | undefined {
    if (this.live && t >= this.live.base) {
      return this.live.footprint(t, this.ctx!.tfSeconds, this.rowStep);
    }
    return this.cells.get(t);
  }

  private zonesAt(idx: number): StackedImbZone[] {
    const t = this.allTimes[idx];
    const isForming = this.live !== null && idx === this.allTimes.length - 1 && t + this.ctx!.tfSeconds > this.live.now;
    const s = this.settings;
    const key = `${t}|${s.ratio}|${s.minStack}`;
    if (!isForming) {
      const hit = this.zoneCache.get(key);
      if (hit) return hit;
    }
    const fp = this.candleFp(t);
    if (!fp) return [];
    // Filter out tiny noise cells (< 0.5% of average candle volume / 10)
    const minCell = (this.vols[idx] || 0) * 0.002;
    const zones = detectStackedImbalances(fp, this.rowStep, t, s.ratio, s.minStack, minCell);
    if (!isForming) {
      this.zoneCache.set(key, zones);
      if (this.zoneCache.size > 1500) this.zoneCache.clear();
    }
    return zones;
  }

  private touchIndex(z: StackedImbZone, formationIdx: number): number {
    const grace = Math.max(0, Math.round(this.settings.grace));
    const k = `${z.time}|${z.side}|${z.low}|${z.high}|${grace}`;
    let entry = this.touchCache.get(k);
    if (!entry) {
      if (this.touchCache.size > 1500) this.touchCache.clear();
      entry = { i: -1, upto: formationIdx + 1 + grace };
      this.touchCache.set(k, entry);
    }
    if (entry.i < 0) {
      for (let j = entry.upto; j < this.allTimes.length; j++) {
        if (this.lows[j] <= z.high && this.highs[j] >= z.low) {
          entry.i = j;
          break;
        }
      }
      entry.upto = Math.max(entry.upto, this.allTimes.length - 1);
    }
    if (entry.i < 0 && this.after && !this.live) {
      const a = this.after;
      for (let j = 0; j < a.t.length; j++) {
        if (a.lo[j] <= z.high && a.hi[j] >= z.low) return this.allTimes.length;
      }
    }
    return entry.i;
  }

  private maybeAlert(z: StackedImbZone, ti: number) {
    if (!this.settings.alert || !this.live || ti < 0 || ti < this.allTimes.length - 1) return;
    const key = `${z.time}|${z.side}|${z.low}`;
    if (this.alerted.has(key)) return;
    this.alerted.add(key);
    const p = this.ctx!.precision;
    const sideLabel = z.side === "buy" ? "Buy" : "Sell";
    const msg = `Stacked ${sideLabel} Imbalance touched: ${z.low.toFixed(p)}–${z.high.toFixed(p)}`;
    setTimeout(() => this.onAlert(msg), 0);
  }

  // ---------------------------------------------------------------- drawing
  draw(scope: BitmapCoordinatesRenderingScope, layer: "zones" | "top") {
    if (!this.enabled || !this.ctx || this.times.length === 0 || !this.price) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    if (this.rowStep === 0) {
      const refPrice = this.opens[0] || pTop;
      const m = LADDER.find((x) => x * this.ctx!.tick >= refPrice * 0.00018) ?? LADDER[LADDER.length - 1];
      this.rowStep = clean(m * this.ctx.tick);
    }

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const { startIdx, endIdx } = this.scanRange();
    if (endIdx < startIdx) return;

    if (layer === "top") {
      this.drawLabels(ctx, startIdx, endIdx);
      return;
    }

    // Check if any non-live candles in scan range still need footprint data
    let needFetch = false;
    for (let i = startIdx; i <= endIdx; i++) {
      const t = this.allTimes[i];
      if (this.live && t >= this.live.base) continue;
      if (!this.cells.has(t)) { needFetch = true; break; }
    }
    if (needFetch) this.scheduleFetch();

    const v = this.view;
    const wCss = v.w / v.hr;
    const sp = this.chart.timeScale().options().barSpacing;
    const lw = Math.max(1, Math.floor(v.vr));
    let activeCount = 0;
    let closedCount = 0;
    const activeTargets: { price: number; label: string; side: "buy" | "sell" }[] = [];

    for (let i = startIdx; i <= endIdx; i++) {
      const t = this.allTimes[i];
      const zones = this.zonesAt(i);
      if (zones.length === 0) continue;
      const x0 = this.xOfTime(t);
      if (x0 === null) continue;
      const xStart = x0 + sp * 0.5;
      const isForming = this.live !== null && i === this.allTimes.length - 1 && t + this.ctx.tfSeconds > this.live.now;

      for (const z of zones) {
        const ti = isForming ? -1 : this.touchIndex(z, i);
        const fill = z.side === "buy" ? (ti >= 0 ? C.buyClosedFill : C.buyActiveFill) : (ti >= 0 ? C.sellClosedFill : C.sellActiveFill);
        const border = z.side === "buy" ? (ti >= 0 ? C.buyClosedBorder : C.buyActiveBorder) : (ti >= 0 ? C.sellClosedBorder : C.sellActiveBorder);

        if (ti >= 0) {
          closedCount++;
          this.maybeAlert(z, ti);
          if (!this.settings.showClosed) continue;
          const xt = ti >= this.allTimes.length
            ? (this.xOfTime(this.allTimes[this.allTimes.length - 1]) ?? wCss) + sp * 0.5
            : (this.xOfTime(this.allTimes[ti]) ?? wCss) + sp * 0.5;
          if (xt < 0 || xStart > wCss) continue;
          this.drawZone(ctx, z, xStart, xt, fill, border, lw, true);
        } else {
          activeCount++;
          activeTargets.push({ price: (z.low + z.high) / 2, label: `S.Imb ${z.side === "buy" ? "Buy" : "Sell"}`, side: z.side });
          if (xStart > wCss) continue;
          this.drawZone(ctx, z, xStart, wCss, fill, border, lw, isForming);
        }
      }
    }

    this.stats = { active: activeCount, closed: closedCount, scanned: endIdx - startIdx + 1 };
    this.lastActiveTargets = activeTargets;
  }

  private y(price: number) {
    return (this.view!.pTop - price) * this.view!.D;
  }

  private drawZone(
    ctx: CanvasRenderingContext2D,
    z: StackedImbZone,
    x0Css: number,
    x1Css: number,
    fill: string,
    border: string,
    lw: number,
    dashed: boolean,
  ) {
    const v = this.view!;
    const a = Math.round(Math.max(0, x0Css * v.hr));
    const b = Math.round(Math.min(v.w, x1Css * v.hr));
    if (b <= a) return;

    const yTop = Math.round(this.y(z.high));
    const yBot = Math.round(this.y(z.low));
    if (yBot < 0 || yTop > v.h) return;

    const cTop = Math.max(0, yTop);
    const cBot = Math.min(v.h, Math.max(yTop + Math.max(2, lw * 2), yBot));
    const h = cBot - cTop;
    if (h <= 0) return;

    ctx.fillStyle = fill;
    ctx.fillRect(a, cTop, b - a, h);

    ctx.fillStyle = border;
    const phase = Math.round(x0Css * v.hr);
    if (yTop >= 0 && yTop <= v.h) this.hline(ctx, a, b, yTop, lw, dashed, phase);
    if (yBot >= 0 && yBot <= v.h && yBot - yTop >= lw * 2) this.hline(ctx, a, b, yBot - lw, lw, dashed, phase);
  }

  private hline(ctx: CanvasRenderingContext2D, a: number, b: number, y: number, lw: number, dashed: boolean, phase: number) {
    if (!dashed) { ctx.fillRect(a, y, b - a, lw); return; }
    const on = Math.max(2, Math.round(3 * this.view!.hr));
    const step = on * 2;
    for (let x = phase + Math.max(0, Math.floor((a - phase) / step)) * step; x < b; x += step) {
      const l = Math.max(a, x);
      if (x + on > l) ctx.fillRect(l, y, Math.min(b, x + on) - l, lw);
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, startIdx: number, endIdx: number) {
    const v = this.view!;
    const right = v.w - Math.round(10 * v.hr);
    const hh = Math.round(7 * v.vr * ui.ts);
    const prec = this.ctx!.precision;
    const used: number[] = [];

    ctx.save();
    ctx.font = `600 ${Math.round(10 * v.vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";

    for (let i = endIdx; i >= startIdx; i--) {
      const t = this.allTimes[i];
      if (this.live && i === this.allTimes.length - 1 && t + this.ctx!.tfSeconds > this.live.now) continue;
      const zones = this.zonesAt(i);
      for (const z of zones) {
        if (this.touchIndex(z, i) >= 0) continue;
        const mid = (z.low + z.high) / 2;
        const y = Math.round(this.y(mid));
        if (y < hh * 2 || y > v.h - hh * 2) continue;
        if (used.some((u) => Math.abs(u - y) < hh * 2.1)) continue;
        used.push(y);
        const label = `IMB ${mid.toFixed(prec)}`;
        ctx.lineWidth = 3 * v.vr;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(11,14,19,0.9)";
        ctx.strokeText(label, right, y);
        ctx.fillStyle = z.side === "buy" ? C.buyLabel : C.sellLabel;
        ctx.fillText(label, right, y);
      }
    }
    ctx.restore();
  }
}

class StackedImbPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: StackedImbLayer) {
    const make = (which: "zones" | "top") => ({
      draw: (target: CanvasRenderingTarget2D) => target.useBitmapCoordinateSpace((scope) => layer.draw(scope, which)),
    });
    const below = make("zones");
    const top = make("top");
    this.views = [
      { zOrder: () => "normal", renderer: () => below },
      { zOrder: () => "top", renderer: () => top },
    ];
  }
  attached(p: { requestUpdate: () => void }) { this.requestUpdateFn = p.requestUpdate; }
  detached() { this.requestUpdateFn = null; }
  paneViews() { return this.views; }
  requestUpdate() { this.requestUpdateFn?.(); }
}
