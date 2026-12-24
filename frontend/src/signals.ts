/**
 * Absorption & Delta Divergence reversal signals on the price chart.
 *
 * Uses the already-loaded candle + buy/sell volume + CVD arrays (zero extra network requests):
 *   1. Absorption: High relative volume + strong directional delta, yet price closes against
 *      the aggressive flow (limit orders absorbed the market aggression).
 *   2. Delta Divergence: Price makes a new local high/low over the lookback window while
 *      candle delta (and/or CVD) diverges negatively/positively (exhaustion / fakeout).
 *
 * Works identically in History, Replay (zero lookahead), and Live modes.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive, type Logical,
  type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import type { Candles } from "./api";
import { ui } from "./ui";

export interface SignalSettings {
  absorption: boolean;    // detect absorption candles
  divergence: boolean;    // detect delta / CVD divergences
  volMult: number;        // min volume relative to 20-bar average (1.2..4.0, default 1.5)
  minDeltaPct: number;    // min |delta|/volume % for absorption (5..60, default 15)
  divLookback: number;    // local swing lookback for divergence (4..30, default 10)
  labels: boolean;        // draw "ABS" / "DIV" text next to markers
}

export const DEFAULT_SIGNAL_SETTINGS: SignalSettings = {
  absorption: true,
  divergence: true,
  volMult: 1.5,
  minDeltaPct: 15,
  divLookback: 10,
  labels: true,
};

export interface DetectedSignal {
  index: number;
  time: number;
  kind: "abs" | "div";
  dir: "bull" | "bear";
  price: number;          // candle low (bull) or high (bear)
  detail: string;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const C = {
  bullAbs: "#2fe0b9",
  bearAbs: "#ff6b6b",
  bullDiv: "#58a6ff",
  bearDiv: "#ffb27a",
};

/**
 * Pure detector over closed candle arrays.
 */
export function detectReversalSignals(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v" | "bv" | "sv" | "cvd_c">,
  s: SignalSettings,
  includeLast = true,
): DetectedSignal[] {
  const n = c.t.length;
  const end = includeLast ? n : Math.max(0, n - 1);
  if (end < 3) return [];

  const out: DetectedSignal[] = [];
  const volWin = 20;
  let rollingVol = 0;

  // Prefix sum for fast 20-bar average volume
  const volSum = new Float64Array(end + 1);
  for (let i = 0; i < end; i++) volSum[i + 1] = volSum[i] + c.v[i];

  const minDeltaFrac = Math.max(0.01, Math.min(0.95, s.minDeltaPct / 100));
  const lb = Math.max(3, Math.min(40, Math.round(s.divLookback)));

  for (let i = 1; i < end; i++) {
    const v = c.v[i];
    if (v <= 0) continue;
    const delta = c.bv[i] - c.sv[i];
    const range = Math.max(1e-12, c.h[i] - c.l[i]);
    const closePos = (c.c[i] - c.l[i]) / range; // 0 = closed at low, 1 = closed at high

    // 1. Absorption
    if (s.absorption && i >= 5) {
      const wStart = Math.max(0, i - volWin);
      rollingVol = (volSum[i] - volSum[wStart]) / (i - wStart);
      if (rollingVol > 0 && v >= rollingVol * s.volMult && Math.abs(delta) / v >= minDeltaFrac) {
        // Bullish absorption: heavy selling (negative delta) absorbed -> candle closes green or in upper half
        if (delta < 0 && (c.c[i] >= c.o[i] || closePos >= 0.55)) {
          out.push({
            index: i,
            time: c.t[i],
            kind: "abs",
            dir: "bull",
            price: c.l[i],
            detail: `Bull ABS (Δ ${(delta).toFixed(1)}, Vol ${(v / rollingVol).toFixed(1)}×)`,
          });
        }
        // Bearish absorption: heavy buying (positive delta) absorbed -> candle closes red or in lower half
        else if (delta > 0 && (c.c[i] <= c.o[i] || closePos <= 0.45)) {
          out.push({
            index: i,
            time: c.t[i],
            kind: "abs",
            dir: "bear",
            price: c.h[i],
            detail: `Bear ABS (Δ +${(delta).toFixed(1)}, Vol ${(v / rollingVol).toFixed(1)}×)`,
          });
        }
      }
    }

    // 2. Delta Divergence
    if (s.divergence && i >= lb) {
      let prevHigh = -Infinity;
      let prevLow = Infinity;
      let prevMaxCvd = -Infinity;
      let prevMinCvd = Infinity;
      for (let j = i - lb; j < i; j++) {
        if (c.h[j] > prevHigh) prevHigh = c.h[j];
        if (c.l[j] < prevLow) prevLow = c.l[j];
        if (c.cvd_c[j] > prevMaxCvd) prevMaxCvd = c.cvd_c[j];
        if (c.cvd_c[j] < prevMinCvd) prevMinCvd = c.cvd_c[j];
      }

      // Bearish divergence: new local high (or sweep) while delta < 0 or CVD fails to make new high
      if (c.h[i] > prevHigh && (delta < 0 || c.cvd_c[i] < prevMaxCvd)) {
        out.push({
          index: i,
          time: c.t[i],
          kind: "div",
          dir: "bear",
          price: c.h[i],
          detail: delta < 0 ? "Bearish Delta Divergence (new high on negative delta)" : "Bearish CVD Divergence",
        });
      }
      // Bullish divergence: new local low (or sweep) while delta > 0 or CVD fails to make new low
      else if (c.l[i] < prevLow && (delta > 0 || c.cvd_c[i] > prevMinCvd)) {
        out.push({
          index: i,
          time: c.t[i],
          kind: "div",
          dir: "bull",
          price: c.l[i],
          detail: delta > 0 ? "Bullish Delta Divergence (new low on positive delta)" : "Bullish CVD Divergence",
        });
      }
    }
  }

  return out;
}

export class SignalLayer {
  enabled = false;
  settings: SignalSettings = { ...DEFAULT_SIGNAL_SETTINGS };
  stats = { abs: 0, div: 0 };

  private candles: Candles | null = null;
  private barOffset = 0;
  private forming = false;
  private signals: DetectedSignal[] = [];
  private byTime = new Map<number, DetectedSignal[]>();
  private view: View | null = null;
  private prim: SignalPrimitive;
  private carrier: ISeriesApi<"Line">;
  private price!: ISeriesApi<SeriesType, Time>;

  constructor(private chart: IChartApi) {
    this.carrier = chart.addSeries(LineSeries, {
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new SignalPrimitive(this);
    this.carrier.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) {
    this.price = s;
  }

  setData(c: Candles | null, offset = 0, hasFormingBar = false) {
    this.candles = c;
    this.barOffset = offset;
    this.forming = hasFormingBar;
    this.recompute();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.recompute();
  }

  update(s: Partial<SignalSettings>) {
    Object.assign(this.settings, s);
    this.recompute();
  }

  redraw() {
    this.prim.requestUpdate();
  }

  signalsAt(time: number): DetectedSignal[] {
    return this.enabled ? (this.byTime.get(time) ?? []) : [];
  }

  private recompute() {
    this.signals = [];
    this.byTime.clear();
    this.stats = { abs: 0, div: 0 };
    if (this.enabled && this.candles && this.candles.t.length > 0) {
      this.signals = detectReversalSignals(this.candles, this.settings, !this.forming);
      for (const sig of this.signals) {
        if (sig.kind === "abs") this.stats.abs++;
        else this.stats.div++;
        let arr = this.byTime.get(sig.time);
        if (!arr) { arr = []; this.byTime.set(sig.time, arr); }
        arr.push(sig);
      }
    }
    this.redraw();
  }

  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.candles || !this.price || this.signals.length === 0) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const ts = this.chart.timeScale();
    const lr = ts.getVisibleLogicalRange();
    if (!lr) return;

    const minChartIdx = Math.floor(lr.from) - 2;
    const maxChartIdx = Math.ceil(lr.to) + 2;
    const sp = ts.options().barSpacing;
    const showText = this.settings.labels && sp >= 6;
    const rPx = Math.max(3, Math.round(4 * vr * ui.ts));
    const padPx = Math.round(7 * vr * ui.ts);

    ctx.save();
    ctx.font = `700 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3 * vr;

    // Track per-candle vertical stacking if both ABS and DIV fire on the same bar
    const stackCount = new Map<string, number>();

    for (const sig of this.signals) {
      const chartIdx = sig.index - this.barOffset;
      if (chartIdx < minChartIdx || chartIdx > maxChartIdx) continue;
      const xCss = ts.logicalToCoordinate(chartIdx as Logical);
      if (xCss === null) continue;
      const x = Math.round(xCss * hr);
      if (x < -20 || x > bitmapSize.width + 20) continue;

      const sk = `${sig.index}|${sig.dir}`;
      const stack = stackCount.get(sk) ?? 0;
      stackCount.set(sk, stack + 1);

      const baseY = Math.round((this.view.pTop - sig.price) * this.view.D);
      const offsetStep = Math.round(14 * vr * ui.ts);
      const y = sig.dir === "bull"
        ? baseY + padPx + rPx + stack * offsetStep
        : baseY - padPx - rPx - stack * offsetStep;

      if (y < -20 || y > bitmapSize.height + 20) continue;

      const color = sig.kind === "abs"
        ? (sig.dir === "bull" ? C.bullAbs : C.bearAbs)
        : (sig.dir === "bull" ? C.bullDiv : C.bearDiv);

      ctx.fillStyle = color;
      if (sig.kind === "abs") {
        // Sharp triangle pointing toward the candle
        ctx.beginPath();
        if (sig.dir === "bull") {
          ctx.moveTo(x, y - rPx);
          ctx.lineTo(x - rPx, y + rPx);
          ctx.lineTo(x + rPx, y + rPx);
        } else {
          ctx.moveTo(x, y + rPx);
          ctx.lineTo(x - rPx, y - rPx);
          ctx.lineTo(x + rPx, y - rPx);
        }
        ctx.closePath();
        ctx.fill();
      } else {
        // Diamond marker for divergence
        ctx.beginPath();
        ctx.moveTo(x, y - rPx);
        ctx.lineTo(x + rPx, y);
        ctx.lineTo(x, y + rPx);
        ctx.lineTo(x - rPx, y);
        ctx.closePath();
        ctx.fill();
      }

      if (showText) {
        const text = sig.kind === "abs" ? "ABS" : "DIV";
        const ty = sig.dir === "bull" ? y + rPx + Math.round(8 * vr * ui.ts) : y - rPx - Math.round(8 * vr * ui.ts);
        ctx.textBaseline = "middle";
        ctx.strokeStyle = "rgba(11,14,19,0.92)";
        ctx.strokeText(text, x, ty);
        ctx.fillStyle = color;
        ctx.fillText(text, x, ty);
      }
    }
    ctx.restore();
  }
}

class SignalPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: SignalLayer) {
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
