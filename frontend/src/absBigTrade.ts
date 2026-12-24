/**
 * Dedicated Professional ABS Big Trade ("Abs+") Indicator.
 *
 * Independent from Big Trades and Prints. Combines burst-aggregated Big Prints (>= minUsd)
 * with real Footprint Wick-Extreme POC detection on closed candles (zero repaint).
 * Institutional Absorption Criteria:
 *   1. Wick Extreme POC: Footprint POC sits in the top 35% or bottom 35% of the candle range.
 *   2. Big Print Pin / Squeeze: Aggregated Big Print (>= minUsd) executes right on that Wick POC.
 *   3. Absorption Proof & Grading:
 *      - A+ (Opposing Aggression Absorbed):
 *        * Bullish (★ A+ ABS ▲): SELL Big Print hammers the bottom-wick POC, yet candle closes cleanly ABOVE POC.
 *        * Bearish (★ A+ ABS ▼): BUY Big Print hammers the top-wick POC, yet candle closes cleanly BELOW POC.
 *      - A (Strong Wick POC Pin): High-notional Big Print pins the Wick POC with rejection close.
 *   4. Defense Line Lifecycle: Draws a glowing Wick-POC squeeze box + horizontal defense line extending
 *      forward until a subsequent candle body-closes through the wick extreme.
 *   5. Live Callback: Fires `onNewAbs` on newly closed bars in Live mode for Telegram alerts.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { getFootprint, type BigTrades, type Candles, type FootprintChunk } from "./api";
import { historyEnd, type Engine } from "./engine";
import { aggregateBigPrints, DEFAULT_BIG_PRINTS_SETTINGS, fmtUsd, type AggregatedPrint } from "./bigPrints";
import { ui } from "./ui";

export interface AbsBigTradeSettings {
  minUsd: number;         // min aggregated Big Print USD notional (default $500K)
  aggMs: number;          // burst aggregation window in ms (default 250ms)
  onlyAPlus: boolean;     // show only A+ opposing-aggression absorptions
  showDefenseLine: boolean; // extend horizontal defense line from POC until broken
  showClosed: boolean;    // keep broken absorption levels visible for backtesting
}

export const DEFAULT_ABS_BIG_TRADE_SETTINGS: AbsBigTradeSettings = {
  minUsd: 500_000,
  aggMs: 250,
  onlyAPlus: false,
  showDefenseLine: true,
  showClosed: true,
};

export interface AbsBigTradeContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface AbsFPCell {
  minR: number;
  b: Float64Array;
  s: Float64Array;
}

export interface AbsBigTradeEvent {
  id: string;
  time: number;
  dir: "bull" | "bear";     // bull = bottom wick absorption (▲), bear = top wick absorption (▼)
  grade: "A+" | "A";
  pocPrice: number;
  extremePrice: number;     // wick extreme (natural stop reference)
  closePrice: number;
  printUsd: number;
  printQty: number;
  printSide: "buy" | "sell";
  status: "active" | "closed";
  endTime: number | null;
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
 * Pure institutional ABS Big Trade detector (zero-repaint on closed bars).
 */
export function detectAbsBigTrades(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  prints: AggregatedPrint[],
  tfSeconds: number,
  rowStep: number,
  getFp: (time: number) => AbsFPCell | null,
  s: AbsBigTradeSettings,
  excludeLast = false,
): AbsBigTradeEvent[] {
  const n = c.t.length;
  const closedEnd = excludeLast ? Math.max(0, n - 1) : n;
  if (closedEnd === 0 || prints.length === 0 || rowStep <= 0) return [];

  const byBar = new Map<number, AggregatedPrint[]>();
  for (const pr of prints) {
    const barT = Math.floor(pr.t / 1000 / tfSeconds) * tfSeconds;
    const arr = byBar.get(barT);
    if (arr) arr.push(pr);
    else byBar.set(barT, [pr]);
  }

  const out: AbsBigTradeEvent[] = [];

  for (let i = 0; i < closedEnd; i++) {
    const barT = c.t[i];
    const barPrints = byBar.get(barT);
    if (!barPrints || barPrints.length === 0) continue;

    const fp = getFp(barT);
    if (!fp || fp.b.length < 3) continue;

    const range = c.h[i] - c.l[i];
    if (range <= 0) continue;

    const len = fp.b.length;
    let pocIdx = 0;
    let pocVol = -1;
    for (let k = 0; k < len; k++) {
      const tv = fp.b[k] + fp.s[k];
      if (tv > pocVol) { pocVol = tv; pocIdx = k; }
    }
    if (pocVol <= 0) continue;

    const pocPrice = clean((fp.minR + pocIdx) * rowStep);
    const pocRel = (pocPrice - c.l[i]) / range; // 0 = bottom, 1 = top

    const isBottomWickPoc = pocRel <= 0.35 && c.c[i] >= pocPrice;
    const isTopWickPoc = pocRel >= 0.65 && c.c[i] <= pocPrice;
    if (!isBottomWickPoc && !isTopWickPoc) continue;

    // Check if any aggregated Big Print squeezes/pins this Wick POC
    const tol = Math.max(rowStep * 2.5, range * 0.24);
    let bestPr: AggregatedPrint | null = null;
    for (const pr of barPrints) {
      if (Math.abs(pr.price - pocPrice) <= tol) {
        if (!bestPr || pr.usd > bestPr.usd) bestPr = pr;
      }
    }
    if (!bestPr) continue;

    const dir: "bull" | "bear" = isBottomWickPoc ? "bull" : "bear";
    // A+: Aggressive market orders hammered the wick extreme in the WRONG direction and got absorbed!
    const opposingAggression = (dir === "bull" && bestPr.sell) || (dir === "bear" && !bestPr.sell);
    const rejectionClose = dir === "bull" ? c.c[i] > pocPrice + range * 0.15 : c.c[i] < pocPrice - range * 0.15;
    const grade: "A+" | "A" = (opposingAggression && rejectionClose) ? "A+" : "A";
    if (s.onlyAPlus && grade !== "A+") continue;

    out.push({
      id: `abs|${dir}|${barT}`,
      time: barT,
      dir,
      grade,
      pocPrice,
      extremePrice: dir === "bull" ? c.l[i] : c.h[i],
      closePrice: c.c[i],
      printUsd: bestPr.usd,
      printQty: bestPr.qty,
      printSide: bestPr.sell ? "sell" : "buy",
      status: "active",
      endTime: null,
    });
  }

  // Defense-line lifecycle: stays active until a later closed bar breaks the wick extreme
  const timeToIdx = new Map<number, number>();
  for (let i = 0; i < closedEnd; i++) timeToIdx.set(c.t[i], i);

  for (const ev of out) {
    const sIdx = timeToIdx.get(ev.time);
    if (sIdx === undefined) continue;
    for (let j = sIdx + 1; j < closedEnd; j++) {
      const broken = ev.dir === "bull" ? c.c[j] < ev.extremePrice : c.c[j] > ev.extremePrice;
      if (broken) {
        ev.status = "closed";
        ev.endTime = c.t[j];
        break;
      }
    }
  }

  return out;
}

export class AbsBigTradeLayer {
  enabled = false;
  settings: AbsBigTradeSettings = { ...DEFAULT_ABS_BIG_TRADE_SETTINGS };
  stats = { active: 0, aPlus: 0, total: 0 };
  onNewAbs: (ev: AbsBigTradeEvent) => void = () => {};

  private ctx: AbsBigTradeContext | null = null;
  private allCandles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private rawBig: BigTrades | null = null;
  private live: Engine | null = null;
  private taken = 0;
  private rowStep = 0;

  private cells = new Map<number, AbsFPCell>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private failedChunks = new Map<number, number>();
  private fetchTimer: number | undefined;
  private fetchingLoop = false;
  private generation = 0;
  private alertedIds = new Set<string>();
  private seededLive = false;

  private events: AbsBigTradeEvent[] = [];
  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: AbsBigTradePrimitive;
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
    this.prim = new AbsBigTradePrimitive(this);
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
      this.events = [];
      this.stats = { active: 0, aPlus: 0, total: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<AbsBigTradeSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) {
      this.recompute(false);
      this.scheduleFetch();
    }
  }

  setLive(e: Engine | null, history: BigTrades | null = null) {
    this.live = e;
    this.taken = 0;
    this.cells.clear();
    this.fetchedChunks.clear();
    this.pendingChunks.clear();
    this.failedChunks.clear();
    this.alertedIds.clear();
    this.seededLive = false;
    this.generation++;
    if (e) {
      const h = history ?? { t: [], sell: [], q: [], n: [], p: [], pmin: [], pmax: [], days: [] };
      this.rawBig = {
        t: [...h.t], sell: [...h.sell], q: [...h.q], n: [...h.n], p: [...h.p],
        pmin: [...h.pmin], pmax: [...h.pmax], days: [...h.days],
      };
      this.refresh(false);
    } else if (this.enabled) {
      this.recompute(false);
      this.scheduleFetch();
    }
  }

  refresh(allowEmit = true) {
    const e = this.live;
    const d = this.rawBig;
    if (!e || !d) return;
    const b = e.big;
    for (; this.taken < b.t.length; this.taken++) {
      const i = this.taken;
      d.t.push(b.t[i]); d.sell.push(b.sell[i]); d.q.push(b.q[i]); d.n.push(b.n[i]); d.p.push(b.p[i]);
      d.pmin.push(b.pmin[i]); d.pmax.push(b.pmax[i]);
    }
    if (this.enabled) this.recompute(allowEmit);
  }

  setBigTrades(d: BigTrades | null) {
    this.rawBig = d;
    if (this.enabled) this.recompute(this.live !== null);
  }

  setContext(ctx: AbsBigTradeContext, all: Pick<Candles, "t" | "o" | "h" | "l" | "c">) {
    const id = (x: AbsBigTradeContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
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

  private getFpForTime(t: number): AbsFPCell | null {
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
    }, 100);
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
    if (!this.enabled || !this.allCandles || !this.ctx || !this.rawBig || this.allCandles.t.length < 5) {
      this.events = [];
      this.stats = { active: 0, aPlus: 0, total: 0 };
      this.redraw();
      return;
    }
    if (this.rowStep <= 0) this.rowStep = pickRowStep(this.allCandles.h, this.allCandles.l, this.ctx.tick);

    const prints = aggregateBigPrints(this.rawBig, {
      ...DEFAULT_BIG_PRINTS_SETTINGS,
      minUsd: this.settings.minUsd,
      aggMs: this.settings.aggMs,
      showLabels: false,
      wickAbs: false,
    });

    this.events = detectAbsBigTrades(
      this.allCandles,
      prints,
      this.ctx.tfSeconds,
      this.rowStep,
      (t) => this.getFpForTime(t),
      this.settings,
      this.live !== null,
    );

    let active = 0, aPlus = 0;
    for (const ev of this.events) {
      if (ev.status === "active") {
        active++;
        if (ev.grade === "A+") aPlus++;
      }
    }
    this.stats = { active, aPlus, total: this.events.length };

    if (!this.seededLive) {
      for (const ev of this.events) this.alertedIds.add(ev.id);
      this.seededLive = true;
    } else if (allowEmit && this.live !== null && this.allCandles.t.length >= 2) {
      const lastClosedT = this.allCandles.t[this.allCandles.t.length - 2];
      for (const ev of this.events) {
        if (ev.time === lastClosedT && !this.alertedIds.has(ev.id)) {
          this.alertedIds.add(ev.id);
          this.onNewAbs(ev);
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
    if (!this.enabled || !this.ctx || !this.price || this.events.length === 0) return;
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
    const sp = ts.options().barSpacing;

    ctx.save();
    ctx.textBaseline = "middle";

    for (const ev of this.events) {
      if (ev.status === "closed" && !this.settings.showClosed) continue;
      if (ev.time > lastVisT) continue;
      if (ev.status === "closed" && ev.endTime !== null && ev.endTime < firstVisT) continue;

      const yPoc = Math.round((this.view.pTop - ev.pocPrice) * this.view.D);
      const yExt = Math.round((this.view.pTop - ev.extremePrice) * this.view.D);
      if (Math.min(yPoc, yExt) > bitmapSize.height || Math.max(yPoc, yExt) < 0) continue;

      const isBull = ev.dir === "bull";
      const isAPlus = ev.grade === "A+";
      const mainColor = isBull ? "#00e6b4" : "#ff4d8d";
      const gold = "#fbbf24";

      // 1. Horizontal defense line extending from Wick POC until broken
      if (this.settings.showDefenseLine) {
        const x0 = Math.max(0, this.xForTime(ev.time, hr, bitmapSize.width, firstVisT, lastVisT));
        const x1 = ev.status === "closed" && ev.endTime !== null
          ? Math.min(bitmapSize.width, this.xForTime(ev.endTime, hr, bitmapSize.width, firstVisT, lastVisT))
          : bitmapSize.width;
        if (x1 > x0 + 4) {
          ctx.strokeStyle = ev.status === "active" ? mainColor : "rgba(148, 163, 184, 0.35)";
          ctx.lineWidth = ev.status === "active" && isAPlus ? Math.max(1.5, Math.round(1.6 * vr)) : Math.max(1, Math.round(1.1 * vr));
          ctx.setLineDash([Math.round(5 * hr), Math.round(4 * hr)]);
          ctx.beginPath();
          ctx.moveTo(x0, yPoc);
          ctx.lineTo(x1, yPoc);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // 2. Glowing Gold Wick-POC Squeeze Box + Badge on the candle itself
      if (ev.time >= firstVisT && ev.time <= lastVisT) {
        const xCss = ts.timeToCoordinate(ev.time as Time);
        if (xCss === null) continue;
        const x = Math.round((xCss as number) * hr);
        const boxW = Math.max(Math.round(14 * hr), Math.round(sp * 0.95 * hr));
        const boxH = Math.max(Math.round(10 * vr), Math.round(this.rowStep * 1.4 * this.view.D));

        ctx.fillStyle = isBull ? "rgba(0, 230, 180, 0.24)" : "rgba(255, 77, 141, 0.24)";
        ctx.strokeStyle = isAPlus ? gold : mainColor;
        ctx.lineWidth = Math.max(1.8, Math.round(2 * vr));
        ctx.fillRect(x - boxW / 2, yPoc - boxH / 2, boxW, boxH);
        ctx.strokeRect(x - boxW / 2, yPoc - boxH / 2, boxW, boxH);

        const label = `${isAPlus ? "★A+ " : ""}ABS ${isBull ? "▲" : "▼"} ${fmtUsd(ev.printUsd)}`;
        ctx.font = `700 ${Math.round(8.8 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        const padX = Math.round(5 * hr);
        const bw = tw + padX * 2;
        const bh = Math.round(15 * vr);
        const by = isBull
          ? Math.min(bitmapSize.height - Math.round(14 * vr), yExt + Math.round(14 * vr))
          : Math.max(Math.round(14 * vr), yExt - Math.round(14 * vr));

        ctx.fillStyle = isAPlus ? "rgba(251, 191, 36, 0.94)" : (isBull ? "rgba(0, 230, 180, 0.90)" : "rgba(255, 77, 141, 0.90)");
        ctx.beginPath();
        ctx.roundRect(x - bw / 2, by - bh / 2, bw, bh, Math.round(4 * vr));
        ctx.fill();

        ctx.textAlign = "center";
        ctx.fillStyle = "#090c10";
        ctx.fillText(label, x, by + Math.round(0.5 * vr));
      }
    }

    ctx.restore();
  }
}

class AbsBigTradePrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: AbsBigTradeLayer) {
    const view = {
      draw: (target: CanvasRenderingTarget2D) => target.useBitmapCoordinateSpace((scope) => layer.draw(scope)),
    };
    this.views = [{ zOrder: () => "top", renderer: () => view }];
  }
  attached(p: { requestUpdate: () => void }) { this.requestUpdateFn = p.requestUpdate; }
  detached() { this.requestUpdateFn = null; }
  paneViews() { return this.views; }
  requestUpdate() { this.requestUpdateFn?.(); }
}

export type _AbsBigTradeLogical = Logical;
