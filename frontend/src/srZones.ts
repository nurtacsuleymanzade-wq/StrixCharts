/**
 * Institutional Support & Resistance ("S/R") Layer.
 *
 * Completely independent feature, zero-repaint (uses confirmed causal pivots), works across all loaded days.
 * Features:
 *   1. Causal Swing High / Swing Low pivot detection (`pivotLen` bars left & right).
 *   2. Adaptive ATR-based zone clustering so nearby swings merge into clean institutional bands.
 *   3. Multi-touch & volume-reaction strength scoring (filters out weak 1-touch noise).
 *   4. Role Reversal (S/R Flip): flags former Resistance broken upward as FLIP SUP and former Support broken
 *      downward as FLIP RES.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import type { Candles } from "./api";
import { ui } from "./ui";

export interface SrSettings {
  pivotLen: number;     // bars left & right for swing confirmation (3..12, default 5)
  minTouches: number;   // minimum distinct touches to qualify (2..5, default 2)
  maxZones: number;     // maximum strongest zones to render (4..16, default 8)
  showFlips: boolean;   // highlight S/R role reversals (broken & flipped zones)
}

export const DEFAULT_SR_SETTINGS: SrSettings = {
  pivotLen: 5,
  minTouches: 2,
  maxZones: 8,
  showFlips: true,
};

export type SrRole = "support" | "resistance" | "flip_support" | "flip_resistance";

export interface SrZone {
  id: string;
  low: number;
  high: number;
  mid: number;
  touches: number;
  role: SrRole;
  firstTime: number;
  lastTouchTime: number;
  score: number;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

/**
 * Pure causal Support & Resistance zone detector.
 */
export function detectSrZones(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v">,
  s: SrSettings,
  excludeLast = false,
): SrZone[] {
  const n = c.t.length;
  const end = excludeLast ? Math.max(0, n - 1) : n;
  const pLen = Math.max(2, Math.min(15, Math.round(s.pivotLen)));
  if (end < pLen * 2 + 5) return [];

  // 1. Compute average ATR & average volume across loaded history
  let trSum = 0;
  let volSum = 0;
  for (let i = 0; i < end; i++) {
    const tr = i === 0
      ? c.h[i] - c.l[i]
      : Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - c.c[i - 1]), Math.abs(c.l[i] - c.c[i - 1]));
    trSum += tr;
    volSum += c.v[i] || 0;
  }
  const avgAtr = Math.max(trSum / end, 1e-9);
  const avgVol = Math.max(volSum / end, 1e-9);
  const clusterTol = avgAtr * 0.65;

  // 2. Extract confirmed Swing Highs and Swing Lows
  interface Pivot { idx: number; time: number; price: number; type: "high" | "low"; volWeight: number }
  const pivots: Pivot[] = [];

  for (let i = pLen; i < end - pLen; i++) {
    const hi = c.h[i], lo = c.l[i];
    let isH = true, isL = true;
    for (let k = 1; k <= pLen; k++) {
      if (c.h[i - k] >= hi || c.h[i + k] > hi) isH = false;
      if (c.l[i - k] <= lo || c.l[i + k] < lo) isL = false;
      if (!isH && !isL) break;
    }
    const vw = Math.min(2.5, (c.v[i] || avgVol) / avgVol);
    if (isH) pivots.push({ idx: i, time: c.t[i], price: hi, type: "high", volWeight: vw });
    if (isL) pivots.push({ idx: i, time: c.t[i], price: lo, type: "low", volWeight: vw });
  }

  if (pivots.length === 0) return [];

  // 3. Cluster nearby pivots into horizontal zones
  interface Cluster {
    low: number;
    high: number;
    sumP: number;
    pivots: Pivot[];
    highCount: number;
    lowCount: number;
    volScore: number;
  }
  const clusters: Cluster[] = [];

  for (const p of pivots) {
    let best: Cluster | null = null;
    let bestDist = Infinity;
    for (const cl of clusters) {
      const mid = cl.sumP / cl.pivots.length;
      const dist = Math.abs(p.price - mid);
      if (dist <= clusterTol && dist < bestDist) {
        best = cl;
        bestDist = dist;
      }
    }
    if (best) {
      best.low = Math.min(best.low, p.price);
      best.high = Math.max(best.high, p.price);
      best.sumP += p.price;
      best.pivots.push(p);
      if (p.type === "high") best.highCount++;
      else best.lowCount++;
      best.volScore += p.volWeight;
    } else {
      clusters.push({
        low: p.price,
        high: p.price,
        sumP: p.price,
        pivots: [p],
        highCount: p.type === "high" ? 1 : 0,
        lowCount: p.type === "low" ? 1 : 0,
        volScore: p.volWeight,
      });
    }
  }

  const lastClose = c.c[end - 1];
  const minTouches = Math.max(2, Math.min(8, Math.round(s.minTouches)));
  const candidates: SrZone[] = [];

  for (const cl of clusters) {
    // Ensure a minimum readable thickness
    const pad = Math.max((cl.high - cl.low) * 0.15, avgAtr * 0.14);
    const low = cl.low - pad;
    const high = cl.high + pad;
    const mid = (low + high) / 2;

    // Count distinct non-adjacent touches across loaded history
    let touches = 0;
    let lastTouchIdx = -999;
    let firstTime = cl.pivots[0].time;
    let lastTouchTime = cl.pivots[cl.pivots.length - 1].time;
    for (let i = cl.pivots[0].idx; i < end; i++) {
      if (c.l[i] <= high && c.h[i] >= low) {
        if (i - lastTouchIdx >= pLen) {
          touches++;
          lastTouchIdx = i;
          lastTouchTime = c.t[i];
        }
      }
    }

    if (touches < minTouches) continue;

    // Determine role & S/R Flip (role reversal)
    const isBelowPrice = mid <= lastClose;
    const wasMostlyRes = cl.highCount > cl.lowCount;
    const wasMostlySup = cl.lowCount > cl.highCount;
    const hasBothSides = cl.highCount >= 1 && cl.lowCount >= 1;

    let role: SrRole;
    if (isBelowPrice) {
      role = (s.showFlips && (wasMostlyRes || hasBothSides)) ? "flip_support" : "support";
    } else {
      role = (s.showFlips && (wasMostlySup || hasBothSides)) ? "flip_resistance" : "resistance";
    }

    // Score: touches + recency + volume reaction + proximity to current price
    const recency = lastTouchIdx / Math.max(1, end);
    const distPct = Math.abs(mid - lastClose) / Math.max(lastClose, 1e-9);
    const proxBonus = Math.max(0, 2.5 - distPct * 40);
    const score = touches * 2.2 + recency * 2.0 + Math.min(3, cl.volScore * 0.4) + proxBonus;

    candidates.push({
      id: `sr|${mid.toFixed(4)}`,
      low,
      high,
      mid,
      touches,
      role,
      firstTime,
      lastTouchTime,
      score,
    });
  }

  // Sort by strength and keep top non-overlapping zones
  candidates.sort((a, b) => b.score - a.score);
  const maxZ = Math.max(2, Math.min(20, Math.round(s.maxZones)));
  const selected: SrZone[] = [];

  for (const cand of candidates) {
    if (selected.length >= maxZ) break;
    const overlaps = selected.some((z) => cand.low <= z.high + avgAtr * 0.25 && cand.high >= z.low - avgAtr * 0.25);
    if (!overlaps) selected.push(cand);
  }

  return selected;
}

export class SrZonesLayer {
  enabled = false;
  settings: SrSettings = { ...DEFAULT_SR_SETTINGS };
  stats = { support: 0, resistance: 0, flips: 0 };

  private candles: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v"> | null = null;
  private precision = 1;
  private isLive = false;
  private zones: SrZone[] = [];

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: SrZonesPrimitive;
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
    this.prim = new SrZonesPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  setLive(live: boolean) {
    this.isLive = live;
    if (this.enabled) this.recompute();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) this.recompute();
    else {
      this.zones = [];
      this.stats = { support: 0, resistance: 0, flips: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<SrSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) this.recompute();
  }

  setCandles(c: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v">, precision: number) {
    this.candles = c;
    this.precision = precision;
    if (this.enabled) this.recompute();
  }

  redraw() { this.prim.requestUpdate(); }

  recompute() {
    if (!this.enabled || !this.candles || this.candles.t.length < 15) {
      this.zones = [];
      this.stats = { support: 0, resistance: 0, flips: 0 };
      this.redraw();
      return;
    }
    this.zones = detectSrZones(this.candles, this.settings, this.isLive);
    let support = 0, resistance = 0, flips = 0;
    for (const z of this.zones) {
      if (z.role === "support") support++;
      else if (z.role === "resistance") resistance++;
      else flips++;
    }
    this.stats = { support, resistance, flips };
    this.redraw();
  }

  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.price || this.zones.length === 0) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const ts = this.chart.timeScale();
    const visRange = ts.getVisibleRange();
    const firstVisT = visRange ? (visRange.from as number) : 0;
    const prec = this.precision;

    ctx.save();
    ctx.font = `600 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";

    for (const z of this.zones) {
      const yTop = Math.round((this.view.pTop - z.high) * this.view.D);
      const yBot = Math.round((this.view.pTop - z.low) * this.view.D);
      const yMid = Math.round((yTop + yBot) / 2);
      if (yBot < 0 || yTop > bitmapSize.height) continue;

      const x0Css = ts.timeToCoordinate(z.firstTime as Time);
      const x0 = x0Css !== null
        ? Math.max(0, Math.round((x0Css as number) * hr))
        : (z.firstTime <= firstVisT ? 0 : bitmapSize.width);
      const w = bitmapSize.width - x0;
      if (w <= 4) continue;
      const h = Math.max(4, yBot - yTop);

      const isFlip = z.role === "flip_support" || z.role === "flip_resistance";
      const isSup = z.role === "support" || z.role === "flip_support";
      const rgb = isFlip
        ? (isSup ? "56, 189, 248" : "251, 146, 60") // Sky Blue (Flip Sup) / Amber-Orange (Flip Res)
        : (isSup ? "34, 197, 94" : "239, 68, 68");  // Clean Green (Support) / Clean Red (Resistance)

      ctx.fillStyle = `rgba(${rgb}, 0.14)`;
      ctx.fillRect(x0, yTop, w, h);

      ctx.strokeStyle = `rgba(${rgb}, 0.72)`;
      ctx.lineWidth = Math.max(1, Math.round(1.2 * vr));
      if (isFlip) ctx.setLineDash([Math.round(5 * hr), Math.round(3 * hr)]);
      else ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x0, yTop);
      ctx.lineTo(bitmapSize.width, yTop);
      ctx.moveTo(x0, yBot);
      ctx.lineTo(bitmapSize.width, yBot);
      ctx.stroke();
      ctx.setLineDash([]);

      // Right-side pill label
      const prefix = z.role === "flip_support"
        ? "FLIP SUP"
        : z.role === "flip_resistance"
          ? "FLIP RES"
          : z.role === "support" ? "SUP" : "RES";
      const tag = `${prefix} (${z.touches}×) ${z.mid.toFixed(prec)}`;
      const tw = ctx.measureText(tag).width;
      const padX = Math.round(5 * hr);
      const bw = tw + padX * 2;
      const bh = Math.round(15 * vr);
      const bx = bitmapSize.width - bw - Math.round(6 * hr);

      ctx.fillStyle = "rgba(11, 14, 19, 0.82)";
      ctx.fillRect(bx, yMid - bh / 2, bw, bh);
      ctx.strokeStyle = `rgba(${rgb}, 0.85)`;
      ctx.lineWidth = Math.max(1, Math.round(1 * vr));
      ctx.strokeRect(bx, yMid - bh / 2, bw, bh);

      ctx.textAlign = "right";
      ctx.fillStyle = `rgba(${rgb}, 0.98)`;
      ctx.fillText(tag, bx + bw - padX, yMid);
    }

    ctx.restore();
  }
}

class SrZonesPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: SrZonesLayer) {
    const view = {
      draw: (target: CanvasRenderingTarget2D) => target.useBitmapCoordinateSpace((scope) => layer.draw(scope)),
    };
    this.views = [{ zOrder: () => "bottom", renderer: () => view }];
  }
  attached(p: { requestUpdate: () => void }) { this.requestUpdateFn = p.requestUpdate; }
  detached() { this.requestUpdateFn = null; }
  paneViews() { return this.views; }
  requestUpdate() { this.requestUpdateFn?.(); }
}

export type _SrZonesLogical = Logical;
