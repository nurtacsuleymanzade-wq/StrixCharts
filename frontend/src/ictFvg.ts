/**
 * ICT Fair Value Gap (FVG) & Inverse Fair Value Gap (IFVG) Engine + Smart Alert HUD.
 *
 * Completely independent, zero-repaint (closed bars only in Live/Replay), works across all loaded days.
 * Implements authentic ICT methodology:
 *   1. FVG (BISI / SIBI): 3-candle price imbalance with ATR gap filter + 50% Consequent Encroachment (CE).
 *   2. IFVG (Inverse FVG): When price closes cleanly through an active FVG, it inverts into opposite polarity
 *      (Bearish FVG closed above -> Bullish IFVG support; Bullish FVG closed below -> Bearish IFVG resistance).
 *   3. Liquidity Sweep + IFVG Confluence (ICT 2022/2024 Model): Checks if price swept a prior causal Swing High
 *      or Swing Low within the last 20 bars before inverting an FVG -> flags as "★ IFVG LONG (A+)" / "★ IFVG SHORT (A+)".
 *   4. Smart Alert System: Draws clear signal badges, displays an actionable on-chart ICT Setup HUD
 *      (Entry Zone, CE, Invalidation/SL, Liquidity Target/TP & R:R), and plays an optional Web Audio chime.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import type { Candles } from "./api";
import { ui } from "./ui";

export interface IctFvgSettings {
  minGapAtr: number;     // min gap size as fraction of ATR (0.10..0.80, default 0.20)
  showFvg: boolean;      // show active FVGs
  showIfvg: boolean;     // show inverted FVGs (IFVG)
  showRetests: boolean;  // show FVG/IFVG retest continuation signals
  showClosed: boolean;   // keep invalidated zones faintly visible for backtesting
  sound: boolean;        // play subtle Web Audio alert chime on new setups in Live/Replay
}

export const DEFAULT_ICT_FVG_SETTINGS: IctFvgSettings = {
  minGapAtr: 0.20,
  showFvg: true,
  showIfvg: true,
  showRetests: true,
  showClosed: true,
  sound: true,
};

export type FvgStatus = "active" | "ifvg" | "closed";

export interface FvgZone {
  id: string;
  origSide: "bull" | "bear";   // original FVG polarity
  activeSide: "bull" | "bear"; // current polarity (flips when status === "ifvg")
  low: number;
  high: number;
  ce: number;                  // 50% Consequent Encroachment
  startTime: number;           // candle i timestamp (completion of 3-candle pattern)
  invertTime: number | null;   // candle timestamp when body-closed through -> became IFVG
  endTime: number | null;      // candle timestamp when IFVG was later invalidated
  status: FvgStatus;
  displacement: boolean;       // strong middle candle body
  mitigated: boolean;          // wicked into FVG and held
}

export type IctSignalKind = "ifvg_sweep" | "ifvg" | "fvg_retest" | "ifvg_retest";

export interface IctSignal {
  id: string;
  time: number;
  dir: "long" | "short";
  kind: IctSignalKind;
  grade: "A+" | "A" | "B";
  price: number;        // close price at trigger bar
  entryLow: number;
  entryHigh: number;
  ce: number;
  sl: number;           // structural invalidation
  tp: number;           // nearest opposing swing liquidity target
  rr: number;           // reward-to-risk ratio
  reason: string;
}

export interface IctAnalysis {
  zones: FvgZone[];
  signals: IctSignal[];
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const SWING_LEN = 4;

/**
 * Pure causal ICT FVG, IFVG & Setup Alert engine (zero repaint).
 */
export function detectIctFvg(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  s: IctFvgSettings,
  excludeLast = false,
): IctAnalysis {
  const n = c.t.length;
  const end = excludeLast ? Math.max(0, n - 1) : n;
  if (end < 10) return { zones: [], signals: [] };

  // 1. Rolling 14-bar ATR
  const atr = new Float64Array(end);
  let trSum = 0;
  for (let i = 0; i < end; i++) {
    const tr = i === 0
      ? c.h[i] - c.l[i]
      : Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - c.c[i - 1]), Math.abs(c.l[i] - c.c[i - 1]));
    if (i < 14) { trSum += tr; atr[i] = trSum / (i + 1); }
    else atr[i] = (atr[i - 1] * 13 + tr) / 14;
  }

  // 2. Precompute causal Swing Highs & Swing Lows (confirmed at idx + SWING_LEN)
  // For each bar i, track recent sweeps of prior confirmed swings
  const swingHighs: { idx: number; confirmIdx: number; price: number }[] = [];
  const swingLows: { idx: number; confirmIdx: number; price: number }[] = [];
  for (let i = SWING_LEN; i < end - SWING_LEN; i++) {
    let isH = true, isL = true;
    const hi = c.h[i], lo = c.l[i];
    for (let k = 1; k <= SWING_LEN; k++) {
      if (c.h[i - k] >= hi || c.h[i + k] > hi) isH = false;
      if (c.l[i - k] <= lo || c.l[i + k] < lo) isL = false;
      if (!isH && !isL) break;
    }
    if (isH) swingHighs.push({ idx: i, confirmIdx: i + SWING_LEN, price: hi });
    if (isL) swingLows.push({ idx: i, confirmIdx: i + SWING_LEN, price: lo });
  }

  // Helper: did price sweep a prior confirmed swing low/high within the last 20 bars (strictly after the swing formed)?
  const hadRecentSweep = (barIdx: number, dir: "long" | "short"): { swept: boolean; extreme: number } => {
    const winStart = Math.max(0, barIdx - 20);
    if (dir === "long") {
      let overallMin = c.l[barIdx];
      for (let k = winStart; k <= barIdx; k++) if (c.l[k] < overallMin) overallMin = c.l[k];
      for (let sIdx = swingLows.length - 1; sIdx >= 0; sIdx--) {
        const sw = swingLows[sIdx];
        if (sw.confirmIdx >= barIdx) continue;
        if (barIdx - sw.idx > 140) break;
        const scanFrom = Math.max(winStart, sw.idx + 1);
        let minAfter = Infinity;
        for (let k = scanFrom; k <= barIdx; k++) if (c.l[k] < minAfter) minAfter = c.l[k];
        if (minAfter < sw.price) return { swept: true, extreme: minAfter };
      }
      return { swept: false, extreme: overallMin };
    } else {
      let overallMax = c.h[barIdx];
      for (let k = winStart; k <= barIdx; k++) if (c.h[k] > overallMax) overallMax = c.h[k];
      for (let sIdx = swingHighs.length - 1; sIdx >= 0; sIdx--) {
        const sw = swingHighs[sIdx];
        if (sw.confirmIdx >= barIdx) continue;
        if (barIdx - sw.idx > 140) break;
        const scanFrom = Math.max(winStart, sw.idx + 1);
        let maxAfter = -Infinity;
        for (let k = scanFrom; k <= barIdx; k++) if (c.h[k] > maxAfter) maxAfter = c.h[k];
        if (maxAfter > sw.price) return { swept: true, extreme: maxAfter };
      }
      return { swept: false, extreme: overallMax };
    }
  };

  // Helper: find nearest opposing confirmed swing liquidity target
  const findTarget = (barIdx: number, dir: "long" | "short", entry: number, slDist: number): number => {
    const fallback = dir === "long" ? entry + slDist * 2.2 : entry - slDist * 2.2;
    if (dir === "long") {
      let best = Infinity;
      for (let sIdx = swingHighs.length - 1; sIdx >= 0; sIdx--) {
        const sw = swingHighs[sIdx];
        if (sw.confirmIdx > barIdx) continue;
        if (barIdx - sw.idx > 250) break;
        if (sw.price > entry + slDist * 1.1 && sw.price < best) best = sw.price;
      }
      return Number.isFinite(best) ? best : fallback;
    } else {
      let best = -Infinity;
      for (let sIdx = swingLows.length - 1; sIdx >= 0; sIdx--) {
        const sw = swingLows[sIdx];
        if (sw.confirmIdx > barIdx) continue;
        if (barIdx - sw.idx > 250) break;
        if (sw.price < entry - slDist * 1.1 && sw.price > best) best = sw.price;
      }
      return Number.isFinite(best) ? best : fallback;
    }
  };

  const zones: FvgZone[] = [];
  const signals: IctSignal[] = [];
  const openZones: { z: FvgZone; startIdx: number; retestSignaled: boolean; ifvgRetestSignaled: boolean }[] = [];
  const signalBarUsed = new Set<number>();

  const minGapMult = Math.max(0.05, Math.min(1.5, s.minGapAtr));

  for (let i = 2; i < end; i++) {
    const barT = c.t[i];
    const barAtr = Math.max(atr[i], 1e-9);

    // A. Evaluate existing open FVGs & IFVGs on bar i
    for (let k = openZones.length - 1; k >= 0; k--) {
      const item = openZones[k];
      const z = item.z;
      if (i <= item.startIdx) continue;

      if (z.status === "active") {
        // Check inversion: clean body close through opposing boundary
        const invertedBull = z.origSide === "bear" && c.c[i] > z.high && c.c[i] > c.o[i];
        const invertedBear = z.origSide === "bull" && c.c[i] < z.low && c.c[i] < c.o[i];

        if (invertedBull || invertedBear) {
          z.status = "ifvg";
          z.activeSide = invertedBull ? "bull" : "bear";
          z.invertTime = barT;

          // Emit IFVG setup signal (prioritize A+ Liquidity Sweep + IFVG)
          if (s.showIfvg && !signalBarUsed.has(i)) {
            const dir = invertedBull ? "long" : "short";
            const sweep = hadRecentSweep(i, dir);
            const entry = c.c[i];
            const rawSl = dir === "long"
              ? Math.min(sweep.extreme, z.low) - barAtr * 0.15
              : Math.max(sweep.extreme, z.high) + barAtr * 0.15;
            const slDist = Math.max(Math.abs(entry - rawSl), barAtr * 0.5);
            const sl = dir === "long" ? entry - slDist : entry + slDist;
            const tp = findTarget(i, dir, entry, slDist);
            const rr = Math.abs(tp - entry) / slDist;

            // Only alert on quality IFVGs (either sweep confluence OR displacement FVG)
            if (sweep.swept || z.displacement) {
              signalBarUsed.add(i);
              signals.push({
                id: `ifvg|${dir}|${barT}`,
                time: barT,
                dir,
                kind: sweep.swept ? "ifvg_sweep" : "ifvg",
                grade: sweep.swept ? "A+" : "A",
                price: entry,
                entryLow: z.low,
                entryHigh: z.high,
                ce: z.ce,
                sl,
                tp,
                rr,
                reason: sweep.swept
                  ? (dir === "long" ? "Likidite Süpürme + Bullish IFVG Dönüşü" : "Likidite Süpürme + Bearish IFVG Dönüşü")
                  : (dir === "long" ? "Bearish FVG Yukarı Kırıldı (Bullish IFVG)" : "Bullish FVG Aşağı Kırıldı (Bearish IFVG)"),
              });
            }
          }
          continue;
        }

        // Check FVG Retest + Rejection (continuation)
        const touched = c.l[i] <= z.high && c.h[i] >= z.low;
        if (touched) {
          z.mitigated = true;
          if (s.showRetests && s.showFvg && z.displacement && !item.retestSignaled && !signalBarUsed.has(i)) {
            const bullReject = z.origSide === "bull" && c.l[i] <= z.high && c.c[i] > z.ce && c.c[i] > c.o[i];
            const bearReject = z.origSide === "bear" && c.h[i] >= z.low && c.c[i] < z.ce && c.c[i] < c.o[i];
            if (bullReject || bearReject) {
              item.retestSignaled = true;
              signalBarUsed.add(i);
              const dir = bullReject ? "long" : "short";
              const entry = c.c[i];
              const sl = dir === "long" ? Math.min(c.l[i], z.low) - barAtr * 0.15 : Math.max(c.h[i], z.high) + barAtr * 0.15;
              const slDist = Math.max(Math.abs(entry - sl), barAtr * 0.45);
              const tp = findTarget(i, dir, entry, slDist);
              signals.push({
                id: `fvgr|${dir}|${barT}`,
                time: barT,
                dir,
                kind: "fvg_retest",
                grade: "B",
                price: entry,
                entryLow: z.low,
                entryHigh: z.high,
                ce: z.ce,
                sl,
                tp,
                rr: Math.abs(tp - entry) / slDist,
                reason: dir === "long" ? "Bullish FVG 50% CE Destek Tepkisi" : "Bearish FVG 50% CE Direnç Tepkisi",
              });
            }
          }
        }
      } else if (z.status === "ifvg") {
        // Check IFVG invalidation (clean close back through opposite side)
        const broken = z.activeSide === "bull" ? c.c[i] < z.low : c.c[i] > z.high;
        if (broken) {
          z.status = "closed";
          z.endTime = barT;
          openZones.splice(k, 1);
          continue;
        }

        // Check IFVG Retest + Hold
        if (s.showRetests && s.showIfvg && !item.ifvgRetestSignaled && !signalBarUsed.has(i)) {
          const bullHold = z.activeSide === "bull" && c.l[i] <= z.high && c.c[i] > z.high && c.c[i] > c.o[i];
          const bearHold = z.activeSide === "bear" && c.h[i] >= z.low && c.c[i] < z.low && c.c[i] < c.o[i];
          if (bullHold || bearHold) {
            item.ifvgRetestSignaled = true;
            signalBarUsed.add(i);
            const dir = bullHold ? "long" : "short";
            const entry = c.c[i];
            const sl = dir === "long" ? Math.min(c.l[i], z.low) - barAtr * 0.15 : Math.max(c.h[i], z.high) + barAtr * 0.15;
            const slDist = Math.max(Math.abs(entry - sl), barAtr * 0.45);
            const tp = findTarget(i, dir, entry, slDist);
            signals.push({
              id: `ifvgr|${dir}|${barT}`,
              time: barT,
              dir,
              kind: "ifvg_retest",
              grade: "A",
              price: entry,
              entryLow: z.low,
              entryHigh: z.high,
              ce: z.ce,
              sl,
              tp,
              rr: Math.abs(tp - entry) / slDist,
              reason: dir === "long" ? "Bullish IFVG Retest Onayı" : "Bearish IFVG Retest Onayı",
            });
          }
        }
      }
    }

    // B. Detect new 3-candle FVG completing on bar i (bars i-2, i-1, i)
    const midBody = Math.abs(c.c[i - 1] - c.o[i - 1]);
    const refAtr = Math.max(atr[i - 1], 1e-9);
    const displacement = midBody >= refAtr * 0.65;

    // Bullish FVG (BISI): c.l[i] > c.h[i-2]
    const bullGap = c.l[i] - c.h[i - 2];
    if (bullGap > 0 && bullGap >= refAtr * minGapMult && c.c[i - 1] > c.o[i - 1]) {
      const z: FvgZone = {
        id: `bull|${barT}`,
        origSide: "bull",
        activeSide: "bull",
        low: c.h[i - 2],
        high: c.l[i],
        ce: (c.h[i - 2] + c.l[i]) / 2,
        startTime: barT,
        invertTime: null,
        endTime: null,
        status: "active",
        displacement,
        mitigated: false,
      };
      zones.push(z);
      openZones.push({ z, startIdx: i, retestSignaled: false, ifvgRetestSignaled: false });
    }

    // Bearish FVG (SIBI): c.h[i] < c.l[i-2]
    const bearGap = c.l[i - 2] - c.h[i];
    if (bearGap > 0 && bearGap >= refAtr * minGapMult && c.c[i - 1] < c.o[i - 1]) {
      const z: FvgZone = {
        id: `bear|${barT}`,
        origSide: "bear",
        activeSide: "bear",
        low: c.h[i],
        high: c.l[i - 2],
        ce: (c.h[i] + c.l[i - 2]) / 2,
        startTime: barT,
        invertTime: null,
        endTime: null,
        status: "active",
        displacement,
        mitigated: false,
      };
      zones.push(z);
      openZones.push({ z, startIdx: i, retestSignaled: false, ifvgRetestSignaled: false });
    }
  }

  return { zones, signals };
}

/** Play a subtle offline Web Audio chime (ascending for LONG, descending for SHORT). */
function playAlertChime(dir: "long" | "short") {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = dir === "long" ? [587.33, 880] : [659.25, 440];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
    setTimeout(() => { ctx.close().catch(() => {}); }, 600);
  } catch {
    // Ignore autoplay restrictions before first user gesture
  }
}

export class IctFvgLayer {
  enabled = false;
  settings: IctFvgSettings = { ...DEFAULT_ICT_FVG_SETTINGS };
  stats = { activeFvg: 0, activeIfvg: 0, signals: 0 };
  onAlert: (msg: string) => void = () => {};

  private candles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private precision = 1;
  private isLive = false;
  private zones: FvgZone[] = [];
  private signals: IctSignal[] = [];
  private lastAlertId: string | null = null;

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: IctFvgPrimitive;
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
    this.prim = new IctFvgPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  setLive(live: boolean) {
    this.isLive = live;
    if (this.enabled) this.recompute(false);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) {
      this.lastAlertId = null;
      this.recompute(false);
    } else {
      this.zones = [];
      this.signals = [];
      this.stats = { activeFvg: 0, activeIfvg: 0, signals: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<IctFvgSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) this.recompute(false);
  }

  setCandles(c: Pick<Candles, "t" | "o" | "h" | "l" | "c">, precision: number, allowAlert = false) {
    this.candles = c;
    this.precision = precision;
    if (this.enabled) this.recompute(allowAlert);
  }

  redraw() { this.prim.requestUpdate(); }

  recompute(allowAlert = false) {
    if (!this.enabled || !this.candles || this.candles.t.length < 10) {
      this.zones = [];
      this.signals = [];
      this.stats = { activeFvg: 0, activeIfvg: 0, signals: 0 };
      this.redraw();
      return;
    }

    const res = detectIctFvg(this.candles, this.settings, this.isLive);
    this.zones = res.zones;
    this.signals = res.signals;

    let activeFvg = 0, activeIfvg = 0;
    for (const z of this.zones) {
      if (z.status === "active") activeFvg++;
      else if (z.status === "ifvg") activeIfvg++;
    }
    this.stats = { activeFvg, activeIfvg, signals: this.signals.length };

    const latest = this.signals.length > 0 ? this.signals[this.signals.length - 1] : null;
    if (latest) {
      if (allowAlert && this.lastAlertId !== null && latest.id !== this.lastAlertId) {
        if (this.settings.sound) playAlertChime(latest.dir);
        const dirTxt = latest.dir === 'long' ? 'LONG' : 'SHORT';
        this.onAlert(`ICT ${dirTxt} (${latest.grade}): ${latest.reason} | SL ${latest.sl.toFixed(this.precision)} · TP ${latest.tp.toFixed(this.precision)}`);
      }
      this.lastAlertId = latest.id;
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
    if (!this.enabled || !this.price || !this.candles) return;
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
    const prec = this.precision;

    ctx.save();
    ctx.font = `600 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";

    // 1. Draw FVG & IFVG Zones
    for (const z of this.zones) {
      if (z.status === "active" && !this.settings.showFvg) continue;
      if (z.status === "ifvg" && !this.settings.showIfvg) continue;
      if (z.status === "closed" && !this.settings.showClosed) continue;

      if (z.startTime > lastVisT) continue;
      if (z.status === "closed" && z.endTime !== null && z.endTime < firstVisT) continue;

      const yTop = Math.round((this.view.pTop - z.high) * this.view.D);
      const yBot = Math.round((this.view.pTop - z.low) * this.view.D);
      const yCe = Math.round((this.view.pTop - z.ce) * this.view.D);
      if (yBot < 0 || yTop > bitmapSize.height) continue;

      const zoneStart = z.status === "ifvg" && z.invertTime !== null ? z.invertTime : z.startTime;
      const x0 = Math.max(0, this.xForTime(zoneStart, hr, bitmapSize.width, firstVisT, lastVisT));
      const x1 = z.status === "closed" && z.endTime !== null
        ? Math.min(bitmapSize.width, this.xForTime(z.endTime, hr, bitmapSize.width, firstVisT, lastVisT))
        : bitmapSize.width;
      const w = x1 - x0;
      if (w <= 2) continue;
      const h = Math.max(3, yBot - yTop);

      const isIfvg = z.status === "ifvg";
      const isClosed = z.status === "closed";

      // Distinct, vivid colors on dark background:
      // Bullish FVG: Emerald (16, 185, 129) | Bearish FVG: Rose (244, 63, 94)
      // Bullish IFVG: Electric Cyan (0, 229, 255) | Bearish IFVG: Vivid Orange-Magenta (255, 110, 64)
      const rgb = isIfvg
        ? (z.activeSide === "bull" ? "0, 229, 255" : "255, 110, 64")
        : (z.activeSide === "bull" ? "16, 185, 129" : "244, 63, 94");

      const fillA = isIfvg ? 0.24 : isClosed ? 0.08 : 0.17;
      const borderA = isIfvg ? 0.95 : isClosed ? 0.35 : 0.72;

      ctx.fillStyle = `rgba(${rgb}, ${fillA})`;
      ctx.fillRect(x0, yTop, w, h);

      ctx.strokeStyle = `rgba(${rgb}, ${borderA})`;
      ctx.lineWidth = isIfvg ? Math.max(2, Math.round(1.8 * vr)) : Math.max(1, Math.round(1.2 * vr));
      if (isClosed) ctx.setLineDash([Math.round(3 * hr), Math.round(3 * hr)]);
      else ctx.setLineDash([]);
      ctx.strokeRect(x0, yTop, w, h);

      // 50% Consequent Encroachment (CE) dashed midline for active FVG & IFVG
      if (!isClosed && h >= 8) {
        ctx.strokeStyle = `rgba(${rgb}, 0.55)`;
        ctx.lineWidth = Math.max(1, Math.round(1 * vr));
        ctx.setLineDash([Math.round(4 * hr), Math.round(4 * hr)]);
        ctx.beginPath();
        ctx.moveTo(x0, yCe);
        ctx.lineTo(x1, yCe);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Right-edge label for open zones
      if (!isClosed) {
        const tag = isIfvg
          ? `IFVG ${z.activeSide === "bull" ? "↑" : "↓"} ${z.ce.toFixed(prec)}`
          : `FVG ${z.activeSide === "bull" ? "+" : "-"} ${z.ce.toFixed(prec)}`;
        ctx.textAlign = "right";
        ctx.fillStyle = `rgba(${rgb}, 0.95)`;
        ctx.fillText(tag, bitmapSize.width - Math.round(8 * hr), yCe);
      }
    }

    // 2. Draw Closed-Bar ICT Signal Badges
    ctx.font = `700 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "center";
    for (const sig of this.signals) {
      if (sig.time < firstVisT || sig.time > lastVisT) continue;
      const xCss = ts.timeToCoordinate(sig.time as Time);
      if (xCss === null) continue;
      const x = Math.round((xCss as number) * hr);
      const yAnchor = Math.round((this.view.pTop - (sig.dir === "long" ? sig.entryLow : sig.entryHigh)) * this.view.D);
      const y = sig.dir === "long"
        ? Math.min(bitmapSize.height - Math.round(16 * vr), yAnchor + Math.round(18 * vr))
        : Math.max(Math.round(16 * vr), yAnchor - Math.round(18 * vr));

      const isLong = sig.dir === "long";
      const isTopGrade = sig.kind === "ifvg_sweep";
      const label = sig.kind === "ifvg_sweep"
        ? (isLong ? "★ IFVG LONG" : "★ IFVG SHORT")
        : sig.kind === "ifvg"
          ? (isLong ? "IFVG LONG" : "IFVG SHORT")
          : sig.kind === "ifvg_retest"
            ? (isLong ? "IFVG RT ▲" : "IFVG RT ▼")
            : (isLong ? "FVG ▲" : "FVG ▼");

      const padX = Math.round(5 * hr);
      const tw = ctx.measureText(label).width;
      const bw = tw + padX * 2;
      const bh = Math.round(16 * vr);

      ctx.fillStyle = isTopGrade
        ? (isLong ? "rgba(0, 229, 255, 0.94)" : "rgba(255, 110, 64, 0.94)")
        : (isLong ? "rgba(16, 185, 129, 0.88)" : "rgba(244, 63, 94, 0.88)");
      ctx.beginPath();
      ctx.roundRect(x - bw / 2, y - bh / 2, bw, bh, Math.round(4 * vr));
      ctx.fill();

      ctx.fillStyle = "#090c10";
      ctx.fillText(label, x, y + Math.round(0.5 * vr));
    }

    // 3. Draw Actionable ICT Alert HUD (top-right, showing latest valid setup)
    const latest = this.signals.length > 0 ? this.signals[this.signals.length - 1] : null;
    if (latest) {
      const isLong = latest.dir === "long";
      const accent = isLong ? "#00e5ff" : "#ff6e40";
      const title = `${latest.grade === "A+" ? "★ " : ""}ICT ${latest.dir === "long" ? "LONG" : "SHORT"} (${latest.grade}) · ${latest.reason}`;
      const plan = `Bölge: ${latest.entryLow.toFixed(prec)}–${latest.entryHigh.toFixed(prec)} (CE ${latest.ce.toFixed(prec)})  |  SL: ${latest.sl.toFixed(prec)}  |  TP: ${latest.tp.toFixed(prec)} (${latest.rr.toFixed(1)}R)`;

      const padX = Math.round(10 * hr);
      const padY = Math.round(7 * vr);
      ctx.font = `700 ${Math.round(10.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      const w1 = ctx.measureText(title).width;
      ctx.font = `500 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      const w2 = ctx.measureText(plan).width;

      const boxW = Math.min(bitmapSize.width - Math.round(24 * hr), Math.max(w1, w2) + padX * 2);
      const boxH = Math.round(38 * vr);
      const bx = bitmapSize.width - boxW - Math.round(12 * hr);
      const by = Math.round(12 * vr);

      ctx.fillStyle = "rgba(11, 14, 19, 0.88)";
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.5, Math.round(1.5 * vr));
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, Math.round(6 * vr));
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.fillStyle = accent;
      ctx.font = `700 ${Math.round(10.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(title, bx + padX, by + padY + Math.round(5 * vr));

      ctx.fillStyle = "#e2e8f0";
      ctx.font = `500 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(plan, bx + padX, by + boxH - padY - Math.round(4 * vr));
    }

    ctx.restore();
  }
}

class IctFvgPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: IctFvgLayer) {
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

export type _IctFvgLogical = Logical;
