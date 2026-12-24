/**
 * Daily Bias & Liquidity Targets (HTF Structure + Orderflow + Target Probability).
 *
 * Computes a transparent 5-factor Daily Bias score from the already-loaded candle/CVD series
 * and previous-day profile levels (PDH, PDL, PD-VAH, PD-VAL, PD-POC, Daily Open, Session VWAP):
 *   1. Previous Day Value Area position (25%)
 *   2. Today's Session VWAP position & slope (25%)
 *   3. HTF (1H) Swing Structure HH/HL vs LH/LL (20%)
 *   4. Daily Open position (15%)
 *   5. Intraday CVD flow & momentum (15%)
 *
 * Projects the nearest untested Upside and Downside liquidity targets (PDH, PDL, PD-VAH/VAL/POC,
 * Daily Open, Today H/L, and active HVN / Stacked Imbalance magnets) with estimated hit probability (%).
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { getProfiles, type Candles, type ProfileData } from "./api";
import { historyEnd, type Engine } from "./engine";
import { computeLevels } from "./profiles";
import { ui } from "./ui";

export interface BiasSettings {
  showLevels: boolean;  // draw PDH, PDL, PD-VAH, PD-VAL, PD-POC, Daily Open lines
  showHud: boolean;     // show floating Daily Bias & Targets HUD card
  maxTargets: number;   // max upside / downside targets listed (2..5, default 3)
}

export const DEFAULT_BIAS_SETTINGS: BiasSettings = {
  showLevels: true,
  showHud: true,
  maxTargets: 3,
};

export interface BiasContext {
  symbol: string;
  start: string;
  end: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface BiasFactor {
  name: string;
  score: number;        // -1 (bear) .. +1 (bull)
  note: string;
}

export interface BiasTarget {
  label: string;
  price: number;
  dir: "up" | "down";
  distPct: number;      // % distance from current price (positive for up, negative for down)
  probPct: number;      // estimated probability (15..88%)
  weight: number;       // structural importance
}

export interface DailyLevels {
  todayStart: number;
  dailyOpen: number;
  todayHigh: number;
  todayLow: number;
  vwap: number | null;
  vwapSlope: number;    // +1 rising, -1 falling, 0 flat
  pdh: number | null;
  pdl: number | null;
  pdVah: number | null;
  pdVal: number | null;
  pdPoc: number | null;
}

export interface BiasReport {
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  bullPct: number;      // 12..88
  bearPct: number;      // 12..88
  currentPrice: number;
  dailyRangePct: number;
  levels: DailyLevels;
  factors: BiasFactor[];
  upside: BiasTarget[];
  downside: BiasTarget[];
}

export interface ExternalMagnet {
  price: number;
  label: string;
  weight?: number;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const LADDER: number[] = [];
for (let e = 0; e < 8; e++) for (const m of [1, 2, 5]) LADDER.push(m * 10 ** e);
const clean = (x: number) => Number(x.toPrecision(12));
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/**
 * Pure computation of Daily Bias + Target Probabilities from candle arrays and optional prev-day profile.
 */
export function computeDailyBias(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v" | "bv" | "sv" | "cvd_c">,
  prevProfile: ProfileData | null,
  externalMagnets: ExternalMagnet[] = [],
  maxTargets = 3,
): BiasReport | null {
  const n = c.t.length;
  if (n < 2) return null;

  const lastT = c.t[n - 1];
  const price = c.c[n - 1];
  const todayStart = Math.floor(lastT / 86400) * 86400;
  const prevStart = todayStart - 86400;

  // Locate start of today and previous day
  let todayIdx = n - 1;
  while (todayIdx > 0 && c.t[todayIdx - 1] >= todayStart) todayIdx--;

  let prevStartIdx = -1;
  let prevEndIdx = -1;
  for (let i = todayIdx - 1; i >= 0; i--) {
    if (c.t[i] >= prevStart && c.t[i] < todayStart) {
      if (prevEndIdx < 0) prevEndIdx = i;
      prevStartIdx = i;
    } else if (c.t[i] < prevStart) {
      break;
    }
  }

  // Today metrics + Session VWAP
  const dailyOpen = c.o[todayIdx];
  let todayHigh = -Infinity;
  let todayLow = Infinity;
  let pvSum = 0;
  let vSum = 0;
  let vwapPrev = 0;
  const vwapArr: number[] = [];
  for (let i = todayIdx; i < n; i++) {
    if (c.h[i] > todayHigh) todayHigh = c.h[i];
    if (c.l[i] < todayLow) todayLow = c.l[i];
    const tp = (c.h[i] + c.l[i] + c.c[i]) / 3;
    const v = c.v[i];
    pvSum += tp * v;
    vSum += v;
    vwapArr.push(vSum > 0 ? pvSum / vSum : tp);
  }
  const vwap = vwapArr.length ? vwapArr[vwapArr.length - 1] : null;
  const lookSlope = Math.min(vwapArr.length - 1, 12);
  vwapPrev = lookSlope > 0 ? vwapArr[vwapArr.length - 1 - lookSlope] : (vwap ?? price);
  const vwapSlope = vwap === null ? 0 : vwap > vwapPrev * 1.00015 ? 1 : vwap < vwapPrev * 0.99985 ? -1 : 0;

  // Previous day H/L
  let pdh: number | null = null;
  let pdl: number | null = null;
  if (prevStartIdx >= 0 && prevEndIdx >= prevStartIdx) {
    pdh = -Infinity;
    pdl = Infinity;
    for (let i = prevStartIdx; i <= prevEndIdx; i++) {
      if (c.h[i] > pdh) pdh = c.h[i];
      if (c.l[i] < pdl) pdl = c.l[i];
    }
  }

  // Previous day Value Area (VAH / VAL / POC)
  let pdVah: number | null = null;
  let pdVal: number | null = null;
  let pdPoc: number | null = null;
  if (prevProfile && prevProfile.b.length > 0) {
    const lv = computeLevels(prevProfile, 1, 70);
    pdVah = lv.vah;
    pdVal = lv.val;
    pdPoc = lv.poc;
  }

  // Factor 1: Previous Day Value Area position (25%)
  let fVa = 0;
  let vaNote = "No prev day";
  if (pdVah !== null && pdVal !== null && pdPoc !== null) {
    if (price > pdVah) {
      fVa = 1;
      vaNote = "Above PD-VAH";
    } else if (price < pdVal) {
      fVa = -1;
      vaNote = "Below PD-VAL";
    } else {
      fVa = price >= pdPoc ? 0.35 : -0.35;
      vaNote = price >= pdPoc ? "Inside VA > POC" : "Inside VA < POC";
    }
  } else if (pdh !== null && pdl !== null) {
    const mid = (pdh + pdl) / 2;
    fVa = price > pdh ? 1 : price < pdl ? -1 : price >= mid ? 0.35 : -0.35;
    vaNote = price > pdh ? "Above PDH" : price < pdl ? "Below PDL" : "Inside PD range";
  }

  // Factor 2: Session VWAP position & slope (25%)
  let fVwap = 0;
  let vwapNote = "Flat";
  if (vwap !== null) {
    if (price > vwap) {
      fVwap = vwapSlope > 0 ? 1 : vwapSlope === 0 ? 0.65 : 0.3;
      vwapNote = vwapSlope > 0 ? "Above & rising" : "Above VWAP";
    } else if (price < vwap) {
      fVwap = vwapSlope < 0 ? -1 : vwapSlope === 0 ? -0.65 : -0.3;
      vwapNote = vwapSlope < 0 ? "Below & falling" : "Below VWAP";
    }
  }

  // Factor 3: HTF 1H Swing Structure (20%)
  const { score: fStruct, note: structNote } = computeHtfStructure(c);

  // Factor 4: Daily Open position (15%)
  const openDiffPct = ((price - dailyOpen) / Math.max(1e-9, dailyOpen)) * 100;
  const fOpen = clamp(openDiffPct / 0.6, -1, 1);
  const openNote = `${openDiffPct >= 0 ? "+" : ""}${openDiffPct.toFixed(2)}% vs Open`;

  // Factor 5: Intraday CVD flow (15%)
  const cvdBase = todayIdx > 0 ? c.cvd_c[todayIdx - 1] : 0;
  const dayCvd = c.cvd_c[n - 1] - cvdBase;
  let dayVol = 0;
  for (let i = todayIdx; i < n; i++) dayVol += c.v[i];
  const cvdRatio = dayVol > 0 ? dayCvd / dayVol : 0;
  // Also check recent CVD momentum (last ~20 bars)
  const recStart = Math.max(todayIdx, n - 20);
  const recCvd = c.cvd_c[n - 1] - c.cvd_c[recStart];
  const fCvd = clamp(cvdRatio * 8 + (recCvd > 0 ? 0.25 : recCvd < 0 ? -0.25 : 0), -1, 1);
  const cvdNote = dayCvd >= 0 ? "Net Buyers" : "Net Sellers";

  const factors: BiasFactor[] = [
    { name: "PD Value", score: fVa, note: vaNote },
    { name: "VWAP", score: fVwap, note: vwapNote },
    { name: "1H Yapı", score: fStruct, note: structNote },
    { name: "D.Open", score: fOpen, note: openNote },
    { name: "CVD", score: fCvd, note: cvdNote },
  ];

  const totalScore = fVa * 0.25 + fVwap * 0.25 + fStruct * 0.20 + fOpen * 0.15 + fCvd * 0.15;
  const bullPct = Math.round(clamp(50 + totalScore * 38, 12, 88));
  const bearPct = 100 - bullPct;
  const direction: BiasReport["direction"] = bullPct >= 60 ? "BULLISH" : bullPct <= 40 ? "BEARISH" : "NEUTRAL";

  // Volatility scale for target hit probabilities (use max of today range or recent prev-day range, min 0.4% of price)
  const prevRange = pdh !== null && pdl !== null ? pdh - pdl : 0;
  const todayRange = todayHigh - todayLow;
  const atrScale = Math.max(price * 0.005, prevRange * 0.75, todayRange);
  const dailyRangePct = (atrScale / Math.max(1e-9, price)) * 100;

  // Collect candidate liquidity targets
  const rawTargets: { label: string; price: number; weight: number }[] = [];
  if (pdh !== null) rawTargets.push({ label: "PDH", price: pdh, weight: 1.15 });
  if (pdl !== null) rawTargets.push({ label: "PDL", price: pdl, weight: 1.15 });
  if (pdVah !== null) rawTargets.push({ label: "PD-VAH", price: pdVah, weight: 1.0 });
  if (pdVal !== null) rawTargets.push({ label: "PD-VAL", price: pdVal, weight: 1.0 });
  if (pdPoc !== null) rawTargets.push({ label: "PD-POC", price: pdPoc, weight: 1.1 });
  rawTargets.push({ label: "D.Open", price: dailyOpen, weight: 0.9 });
  if (vwap !== null && Math.abs(vwap - price) / price > 0.0015) {
    rawTargets.push({ label: "VWAP", price: vwap, weight: 0.95 });
  }
  if (todayHigh > price * 1.0012) rawTargets.push({ label: "Today High", price: todayHigh, weight: 1.0 });
  if (todayLow < price * 0.9988) rawTargets.push({ label: "Today Low", price: todayLow, weight: 1.0 });

  for (const m of externalMagnets) {
    rawTargets.push({ label: m.label, price: m.price, weight: m.weight ?? 1.0 });
  }

  // Deduplicate targets that are within 0.10% of each other (keep higher weight)
  const minGap = price * 0.0010;
  const ups: BiasTarget[] = [];
  const downs: BiasTarget[] = [];

  const scoreTarget = (tp: number, dir: "up" | "down", weight: number): number => {
    const dist = Math.abs(tp - price);
    const normDist = dist / Math.max(1e-9, atrScale);
    // Distance decay: closer targets have higher reach probability
    const distFactor = Math.exp(-0.85 * normDist);
    // Bias alignment: targets in the bias direction get boosted, counter-trend get penalized
    const dirProb = dir === "up" ? bullPct / 100 : bearPct / 100;
    const raw = (0.30 + 0.58 * distFactor) * (0.62 + 0.65 * dirProb) * (0.9 + 0.1 * weight);
    return Math.round(clamp(raw * 100, 15, 86));
  };

  const addUnique = (arr: BiasTarget[], cand: BiasTarget) => {
    const existing = arr.find((x) => Math.abs(x.price - cand.price) < minGap);
    if (existing) {
      if (cand.weight > existing.weight) {
        Object.assign(existing, cand);
      }
    } else {
      arr.push(cand);
    }
  };

  for (const rt of rawTargets) {
    const diff = rt.price - price;
    if (Math.abs(diff) < price * 0.0005) continue; // already sitting right on it
    const dir: "up" | "down" = diff > 0 ? "up" : "down";
    const distPct = (diff / price) * 100;
    const item: BiasTarget = {
      label: rt.label,
      price: rt.price,
      dir,
      distPct,
      probPct: scoreTarget(rt.price, dir, rt.weight),
      weight: rt.weight,
    };
    if (dir === "up") addUnique(ups, item);
    else addUnique(downs, item);
  }

  ups.sort((a, b) => a.price - b.price);
  downs.sort((a, b) => b.price - a.price);

  return {
    direction,
    bullPct,
    bearPct,
    currentPrice: price,
    dailyRangePct,
    levels: { todayStart, dailyOpen, todayHigh, todayLow, vwap, vwapSlope, pdh, pdl, pdVah, pdVal, pdPoc },
    factors,
    upside: ups.slice(0, maxTargets),
    downside: downs.slice(0, maxTargets),
  };
}

/** Resamples available bars into 1H buckets and evaluates last swing highs/lows. */
function computeHtfStructure(c: Pick<Candles, "t" | "h" | "l" | "c">): { score: number; note: string } {
  const buckets = new Map<number, { h: number; l: number; c: number }>();
  for (let i = 0; i < c.t.length; i++) {
    const hk = Math.floor(c.t[i] / 3600) * 3600;
    let b = buckets.get(hk);
    if (!b) {
      b = { h: c.h[i], l: c.l[i], c: c.c[i] };
      buckets.set(hk, b);
    } else {
      if (c.h[i] > b.h) b.h = c.h[i];
      if (c.l[i] < b.l) b.l = c.l[i];
      b.c = c.c[i];
    }
  }
  const bars = [...buckets.values()];
  if (bars.length < 6) return { score: 0, note: "Building 1H" };

  // Find swing highs & lows (3-bar fractal)
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 1; i < bars.length - 1; i++) {
    if (bars[i].h >= bars[i - 1].h && bars[i].h > bars[i + 1].h) highs.push(bars[i].h);
    if (bars[i].l <= bars[i - 1].l && bars[i].l < bars[i + 1].l) lows.push(bars[i].l);
  }
  if (highs.length < 2 || lows.length < 2) {
    const last = bars[bars.length - 1].c;
    const prev = bars[Math.max(0, bars.length - 5)].c;
    const s = last > prev * 1.002 ? 0.5 : last < prev * 0.998 ? -0.5 : 0;
    return { score: s, note: s > 0 ? "1H Rising" : s < 0 ? "1H Falling" : "1H Sideways" };
  }

  const hh = highs[highs.length - 1] > highs[highs.length - 2];
  const hl = lows[lows.length - 1] > lows[lows.length - 2];
  const lh = highs[highs.length - 1] < highs[highs.length - 2];
  const ll = lows[lows.length - 1] < lows[lows.length - 2];

  if (hh && hl) return { score: 1, note: "HH + HL (Up)" };
  if (lh && ll) return { score: -1, note: "LH + LL (Down)" };
  if (hh && ll) return { score: 0.15, note: "Expanding" };
  return { score: -0.15, note: "Compressing" };
}

export class BiasLayer {
  enabled = false;
  settings: BiasSettings = { ...DEFAULT_BIAS_SETTINGS };
  onStatus: (msg: string, err?: boolean) => void = () => {};

  private ctx: BiasContext | null = null;
  private allCandles: Candles | null = null;
  private prevDayProfile: ProfileData | null = null;
  private prevDayLoadedKey = "";
  private pendingKey = "";
  private rowStep = 0;

  private live: Engine | null = null;
  private view: View | null = null;
  private prim: BiasPrimitive;
  private carrier: ISeriesApi<"Line">;
  private price!: ISeriesApi<SeriesType, Time>;
  private hudEl: HTMLElement | null = null;
  private getExtraMagnets: () => ExternalMagnet[] = () => [];
  private lastReport: BiasReport | null = null;

  constructor(private chart: IChartApi, hudEl: HTMLElement | null, extraMagnets: () => ExternalMagnet[]) {
    this.hudEl = hudEl;
    this.getExtraMagnets = extraMagnets;
    this.carrier = chart.addSeries(LineSeries, {
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new BiasPrimitive(this);
    this.carrier.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) {
    this.price = s;
  }

  setLive(e: Engine | null) {
    this.live = e;
    this.prevDayLoadedKey = "";
    this.prevDayProfile = null;
    this.recompute();
  }

  setContext(ctx: BiasContext, all: Candles) {
    const id = `${ctx.symbol}|${ctx.start}|${ctx.end}`;
    const prevId = this.ctx ? `${this.ctx.symbol}|${this.ctx.start}|${this.ctx.end}` : "";
    this.ctx = ctx;
    this.allCandles = all;
    this.carrier.applyOptions({ priceFormat: { type: "price", precision: ctx.precision, minMove: ctx.tick } });
    if (id !== prevId) {
      this.prevDayLoadedKey = "";
      this.prevDayProfile = null;
      this.pendingKey = "";
      this.rowStep = 0;
    }
    if (this.enabled) this.ensurePrevDayProfile();
    this.recompute();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) this.ensurePrevDayProfile();
    this.recompute();
  }

  update(s: Partial<BiasSettings>) {
    Object.assign(this.settings, s);
    this.recompute();
  }

  redraw() {
    this.prim.requestUpdate();
  }

  report(): BiasReport | null {
    return this.lastReport;
  }

  private ensurePrevDayProfile() {
    if (!this.enabled || !this.ctx || !this.allCandles || this.allCandles.t.length === 0) return;
    const lastT = this.allCandles.t[this.allCandles.t.length - 1];
    const todayStart = Math.floor(lastT / 86400) * 86400;
    const prevStart = todayStart - 86400;
    const rangeStart = Date.parse(this.ctx.start + "T00:00:00Z") / 1000;
    if (prevStart < rangeStart) return; // only 1 day loaded, no prev day available

    if (this.rowStep === 0) {
      const refPrice = this.allCandles.o[0] || this.allCandles.c[0];
      const m = LADDER.find((x) => x * this.ctx!.tick >= refPrice * 0.00025) ?? LADDER[LADDER.length - 1];
      this.rowStep = clean(m * this.ctx.tick);
    }

    const key = `${this.ctx.symbol}|${prevStart}|${this.rowStep}`;
    if (this.prevDayLoadedKey === key || this.pendingKey === key) return;

    // If live engine already holds yesterday (e.g., replay across midnight), read directly from engine
    if (this.live && prevStart >= this.live.base) {
      this.prevDayProfile = this.live.profile(`bias|${prevStart}`, prevStart, todayStart, this.rowStep, null);
      this.prevDayLoadedKey = key;
      return;
    }

    this.pendingKey = key;
    const ctx = this.ctx;
    getProfiles(ctx.symbol, ctx.start, historyEnd(ctx.end, this.live), this.rowStep, [[prevStart, todayStart]], null)
      .then((res) => {
        if (this.pendingKey !== key) return;
        this.prevDayProfile = res.profiles[0] ?? null;
        this.prevDayLoadedKey = key;
        this.pendingKey = "";
        this.recompute();
      })
      .catch(() => {
        if (this.pendingKey === key) this.pendingKey = "";
      });
  }

  recompute() {
    if (!this.enabled || !this.allCandles || this.allCandles.t.length < 2) {
      this.lastReport = null;
      this.renderHud();
      this.redraw();
      return;
    }
    this.ensurePrevDayProfile();
    this.lastReport = computeDailyBias(
      this.allCandles,
      this.prevDayProfile,
      this.getExtraMagnets(),
      this.settings.maxTargets,
    );
    this.renderHud();
    this.redraw();
  }

  private renderHud() {
    const el = this.hudEl;
    if (!el) return;
    if (!this.enabled || !this.settings.showHud || !this.lastReport || !this.ctx) {
      el.classList.add("hidden");
      return;
    }
    const r = this.lastReport;
    const p = this.ctx.precision;
    const dirCls = r.direction === "BULLISH" ? "bull" : r.direction === "BEARISH" ? "bear" : "neut";
    const mainPct = r.direction === "BEARISH" ? r.bearPct : r.bullPct;

    const factorHtml = r.factors.map((f) => {
      const cls = f.score >= 0.25 ? "bull" : f.score <= -0.25 ? "bear" : "neut";
      return `<span class="bias-f ${cls}" title="${f.note}"><i></i>${f.name}</span>`;
    }).join("");

    const rowHtml = (t: BiasTarget) =>
      `<div class="bias-t ${t.dir}">` +
      `<span class="bt-lbl">${t.label}</span>` +
      `<span class="bt-px">${t.price.toFixed(p)}</span>` +
      `<span class="bt-dist">${t.distPct >= 0 ? "+" : ""}${t.distPct.toFixed(2)}%</span>` +
      `<span class="bt-prob"><b>%${t.probPct}</b></span>` +
      `</div>`;

    el.innerHTML =
      `<div class="bias-head">` +
        `<span class="bias-title">DAILY BIAS</span>` +
        `<span class="bias-badge ${dirCls}">${r.direction} · %${mainPct}</span>` +
      `</div>` +
      `<div class="bias-bar"><div class="bias-fill ${dirCls}" style="width:${r.bullPct}%"></div></div>` +
      `<div class="bias-factors">${factorHtml}</div>` +
      (r.upside.length ? `<div class="bias-sec">▲ Yukarı Hedefler</div>${r.upside.map(rowHtml).join("")}` : "") +
      (r.downside.length ? `<div class="bias-sec">▼ Aşağı Hedefler</div>${r.downside.map(rowHtml).join("")}` : "") +
      (!r.upside.length && !r.downside.length ? `<div class="bias-empty">Belirgin uzak hedef yok</div>` : "");

    el.classList.remove("hidden");
  }

  // ---------------------------------------------------------------- canvas level lines
  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.settings.showLevels || !this.lastReport || !this.ctx || !this.price) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const lv = this.lastReport.levels;
    const lw = Math.max(1, Math.floor(vr));
    const prec = this.ctx.precision;

    const lines: { price: number | null; label: string; color: string; dashed: boolean }[] = [
      { price: lv.pdh, label: "PDH", color: "rgba(239, 83, 80, 0.72)", dashed: true },
      { price: lv.pdl, label: "PDL", color: "rgba(38, 166, 154, 0.72)", dashed: true },
      { price: lv.pdVah, label: "PD-VAH", color: "rgba(120, 165, 235, 0.48)", dashed: true },
      { price: lv.pdVal, label: "PD-VAL", color: "rgba(120, 165, 235, 0.48)", dashed: true },
      { price: lv.pdPoc, label: "PD-POC", color: "rgba(245, 185, 66, 0.65)", dashed: true },
      { price: lv.dailyOpen, label: "D.Open", color: "rgba(210, 218, 226, 0.42)", dashed: true },
    ];

    ctx.save();
    ctx.font = `600 ${Math.round(10 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const leftPad = Math.round(10 * hr);
    const usedY: number[] = [];
    const hh = Math.round(7 * vr * ui.ts);

    for (const item of lines) {
      if (item.price === null) continue;
      const y = Math.round((this.view.pTop - item.price) * this.view.D);
      if (y < 0 || y > bitmapSize.height) continue;

      ctx.fillStyle = item.color;
      if (!item.dashed) {
        ctx.fillRect(0, y, bitmapSize.width, lw);
      } else {
        const on = Math.max(3, Math.round(5 * hr));
        const step = on * 2;
        for (let x = 0; x < bitmapSize.width; x += step) {
          ctx.fillRect(x, y, Math.min(on, bitmapSize.width - x), lw);
        }
      }

      if (y >= hh * 2 && y <= bitmapSize.height - hh * 2 && !usedY.some((u) => Math.abs(u - y) < hh * 2)) {
        usedY.push(y);
        const text = `${item.label} ${item.price.toFixed(prec)}`;
        ctx.lineWidth = 3 * vr;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(11,14,19,0.9)";
        ctx.strokeText(text, leftPad, y - hh);
        ctx.fillStyle = item.color.replace(/[\d.]+\)$/, "0.95)");
        ctx.fillText(text, leftPad, y - hh);
      }
    }
    ctx.restore();
  }
}

class BiasPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: BiasLayer) {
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
