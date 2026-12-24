/**
 * Footprint-Powered Orderflow Expert Assistant ("Asistan" / Tape Radar).
 *
 * Zero black-box scoring soup. Reads ACTUAL Footprint price-row data (in History, Replay, and Live)
 * strictly on CLOSED candles (zero repainting, zero lookahead) to detect 3 physically verifiable
 * orderflow microstructure events:
 *
 *   1. GERÇEK EMİLİM (Footprint Absorption):
 *      - Occurs at a meaningful local extreme or key level (HVN, S.Imb, VWAP, PDH/PDL, Session H/L).
 *      - Candle's POC (or extreme 30% wick rows) concentrates >= 32% of bar volume with elevated total volume.
 *      - Heavy aggressive market orders hit the extreme (sells at low / buys at high), YET the candle
 *        closes AWAY from the trapped POC (above POC at lows, below POC at highs).
 *
 *   2. GERÇEK YORGUNLUK (Footprint Exhaustion):
 *      - Price makes a new local extreme (12-bar high or low).
 *      - Aggressive volume at the very tip (top/bottom 2 Footprint rows) dries up to <= 18% of bar POC
 *        ("Exhaustion Print" — aggressors ran out of ammo) AND CVD/Delta diverges or rejects.
 *
 *   3. MOMENTUM DÖNÜŞÜ (Confirmed Momentum Flip):
 *      - Strictly a 2-step causal sequence: within 1–4 closed bars after a verified Absorption or
 *        Exhaustion, an initiative candle closes decisively THROUGH the trapped POC / trigger level
 *        with a strong opposite Delta flip (and bonus if diagonal imbalance appears).
 *      - Reports the exact structural invalidation price (the wick extreme of the setup bar).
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

export interface FPCandle {
  minR: number;
  b: Float64Array; // aggressive buys (ask trades) per row
  s: Float64Array; // aggressive sells (bid trades) per row
}

export interface StrategySettings {
  detectAbsorption: boolean;
  detectExhaustion: boolean;
  detectFlip: boolean;
  strictLocation: boolean;  // require local swing extreme or key level for Absorption
  showMarkers: boolean;     // draw ABS / EXH / FLIP markers + trapped POC ticks on chart
  showHud: boolean;         // show floating Expert Assistant commentary card
  alert: boolean;           // play chime on confirmed Momentum Flip in Live / Replay
}

export const DEFAULT_STRATEGY_SETTINGS: StrategySettings = {
  detectAbsorption: true,
  detectExhaustion: true,
  detectFlip: true,
  strictLocation: true,
  showMarkers: true,
  showHud: true,
  alert: false,
};

export interface StrategyContext {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface StrategyExternalZone {
  price: number;
  label: string;
  kind: "hvn" | "imb";
  side?: "buy" | "sell";
}

export type TapeEventKind = "abs" | "exh" | "flip";

export interface TapeEvent {
  index: number;
  time: number;
  kind: TapeEventKind;
  dir: "bull" | "bear";
  price: number;          // marker anchor (low for bull, high for bear)
  pocPrice: number;       // bar's Footprint POC price
  invalidation: number;   // exact wick extreme that invalidates the thesis
  headline: string;       // short Turkish title
  proof: string;          // exact verifiable Footprint numbers in Turkish
  guidance: string;       // calm expert assistant guidance
  hasImbalance: boolean;  // bonus diagonal imbalance confirmation
}

export interface AssistantSummary {
  status: "FLIP_BULL" | "FLIP_BEAR" | "SETUP_BULL" | "SETUP_BEAR" | "QUIET";
  badge: string;
  latest: TapeEvent | null;
  recent: TapeEvent[];    // last 3 events (newest first)
  events: TapeEvent[];    // all events in scan window
  scannedBars: number;
  fpCoveredBars: number;
  barTime: number;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const CHUNK_BARS = 80;
const SCAN_BARS = 180;
const ROW_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

const clean = (x: number) => Number(x.toPrecision(12));

/** Choose a sensible Footprint row step automatically (~8–16 rows per average bar). */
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
  const medRange = ranges[Math.floor(ranges.length / 2)];
  const targetStep = medRange / 10;
  for (const m of ROW_STEPS) {
    const step = clean(m * tick);
    if (step >= targetStep) return step;
  }
  return clean(ROW_STEPS[ROW_STEPS.length - 1] * tick);
}

/** Check if a Footprint candle contains at least one strong diagonal imbalance in `dir`. */
function hasDiagonalImbalance(fp: FPCandle, dir: "bull" | "bear", ratio = 3.0): boolean {
  const len = fp.b.length;
  if (len < 2) return false;
  let maxVol = 0;
  for (let k = 0; k < len; k++) {
    const tv = fp.b[k] + fp.s[k];
    if (tv > maxVol) maxVol = tv;
  }
  const minCell = maxVol * 0.12;
  if (dir === "bull") {
    for (let k = 1; k < len; k++) {
      const ask = fp.b[k];
      const bidBelow = fp.s[k - 1];
      if (ask >= minCell && (bidBelow === 0 ? ask > minCell * 1.5 : ask >= bidBelow * ratio)) return true;
    }
  } else {
    for (let k = 0; k < len - 1; k++) {
      const bid = fp.s[k];
      const askAbove = fp.b[k + 1];
      if (bid >= minCell && (askAbove === 0 ? bid > minCell * 1.5 : bid >= askAbove * ratio)) return true;
    }
  }
  return false;
}

/**
 * Pure Footprint Microstructure Detector.
 * Runs strictly on CLOSED bars (`0 .. end-1`, excluding live forming bar when `excludeLast` is true).
 */
export function detectFootprintEvents(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c" | "v" | "bv" | "sv" | "cvd_c">,
  getFp: (time: number) => FPCandle | null,
  rowStep: number,
  precision: number,
  settings: StrategySettings,
  keyPrices: number[] = [],
  excludeLast = false,
): AssistantSummary {
  const n = c.t.length;
  const end = excludeLast ? Math.max(0, n - 1) : n;
  const scanStart = Math.max(20, end - SCAN_BARS);

  const empty: AssistantSummary = {
    status: "QUIET",
    badge: "SAKİN",
    latest: null,
    recent: [],
    events: [],
    scannedBars: 0,
    fpCoveredBars: 0,
    barTime: n > 0 ? c.t[n - 1] : 0,
  };
  if (end < 21 || rowStep <= 0) return empty;

  // Rolling 20-bar volume prefix sum + ATR(14) for key-level proximity
  const volSum = new Float64Array(end + 1);
  const atr = new Float64Array(end);
  let trSum = 0;
  for (let i = 0; i < end; i++) {
    volSum[i + 1] = volSum[i] + c.v[i];
    const tr = i === 0
      ? c.h[i] - c.l[i]
      : Math.max(c.h[i] - c.l[i], Math.abs(c.h[i] - c.c[i - 1]), Math.abs(c.l[i] - c.c[i - 1]));
    if (i < 14) { trSum += tr; atr[i] = trSum / (i + 1); }
    else atr[i] = (atr[i - 1] * 13 + tr) / 14;
  }

  const events: TapeEvent[] = [];
  let fpCoveredBars = 0;
  // Track most recent Absorption/Exhaustion setup waiting for Momentum Flip confirmation
  let pendingSetup: { event: TapeEvent; expiresAtIdx: number } | null = null;

  const fmtP = (p: number) => p.toFixed(precision);

  for (let i = scanStart; i < end; i++) {
    const fp = getFp(c.t[i]);
    if (!fp || fp.b.length < 3) continue;
    fpCoveredBars++;

    const len = fp.b.length;
    const range = c.h[i] - c.l[i];
    if (range <= 0) continue;

    // Compute exact Footprint metrics for bar i
    let totalVol = 0;
    let totalBuy = 0;
    let totalSell = 0;
    let pocIdx = 0;
    let pocVol = -1;
    for (let k = 0; k < len; k++) {
      const bk = fp.b[k];
      const sk = fp.s[k];
      const tv = bk + sk;
      totalVol += tv;
      totalBuy += bk;
      totalSell += sk;
      if (tv > pocVol) { pocVol = tv; pocIdx = k; }
    }
    if (totalVol <= 0 || pocVol <= 0) continue;

    const pocPrice = clean((fp.minR + pocIdx) * rowStep);
    const pocRelPos = len > 1 ? pocIdx / (len - 1) : 0.5; // 0 = bottom row, 1 = top row
    const barDelta = totalBuy - totalSell;
    const avgVol = (volSum[i] - volSum[Math.max(0, i - 20)]) / Math.min(20, i);
    const volMult = avgVol > 0 ? c.v[i] / avgVol : 1;
    const closePos = (c.c[i] - c.l[i]) / range;

    // Bottom 30% rows & Top 30% rows volume & delta
    const bandRows = Math.max(1, Math.min(3, Math.ceil(len * 0.30)));
    let botVol = 0, botDelta = 0;
    for (let k = 0; k < bandRows; k++) {
      botVol += fp.b[k] + fp.s[k];
      botDelta += fp.b[k] - fp.s[k];
    }
    let topVol = 0, topDelta = 0;
    for (let k = len - bandRows; k < len; k++) {
      topVol += fp.b[k] + fp.s[k];
      topDelta += fp.b[k] - fp.s[k];
    }
    const botShare = botVol / totalVol;
    const topShare = topVol / totalVol;

    // Local swing context (10-bar and 12-bar highs/lows)
    let prevHigh10 = -Infinity, prevLow10 = Infinity;
    let prevHigh12 = -Infinity, prevLow12 = Infinity;
    let prevHighCvd = -Infinity, prevLowCvd = Infinity;
    for (let j = Math.max(0, i - 12); j < i; j++) {
      if (c.h[j] > prevHigh12) { prevHigh12 = c.h[j]; prevHighCvd = c.cvd_c[j]; }
      if (c.l[j] < prevLow12) { prevLow12 = c.l[j]; prevLowCvd = c.cvd_c[j]; }
      if (j >= i - 10) {
        if (c.h[j] > prevHigh10) prevHigh10 = c.h[j];
        if (c.l[j] < prevLow10) prevLowCvd = prevLowCvd; // keep lint clean
        if (c.l[j] < prevLow10) prevLow10 = c.l[j];
      }
    }
    const nearKey = keyPrices.some((kp) => Math.abs(c.l[i] - kp) <= atr[i] * 0.65 || Math.abs(c.h[i] - kp) <= atr[i] * 0.65);
    const atLocalLow = c.l[i] <= prevLow10 * 1.0002 || nearKey;
    const atLocalHigh = c.h[i] >= prevHigh10 * 0.9998 || nearKey;

    let emittedThisBar = false;

    // ---------------- STEP 2 CHECK FIRST: CONFIRMED MOMENTUM FLIP ----------------
    if (settings.detectFlip && pendingSetup && i <= pendingSetup.expiresAtIdx) {
      const st = pendingSetup.event;
      const deltaFrac = totalVol > 0 ? barDelta / totalVol : 0;

      if (st.dir === "bull") {
        // Invalidated if price broke below the setup's low
        if (c.l[i] < st.invalidation) {
          pendingSetup = null;
        } else if (
          c.c[i] > st.pocPrice &&
          c.c[i] > c.o[i] &&
          deltaFrac >= 0.14 &&
          closePos >= 0.60
        ) {
          const imb = hasDiagonalImbalance(fp, "bull", 3.0);
          const ev: TapeEvent = {
            index: i,
            time: c.t[i],
            kind: "flip",
            dir: "bull",
            price: c.l[i],
            pocPrice,
            invalidation: st.invalidation,
            headline: "YUKARI MOMENTUM DÖNÜŞÜ",
            proof: `Fiyat tuzak POC (${fmtP(st.pocPrice)}) üstünde kapattı · Alım Δ +%${Math.round(deltaFrac * 100)}${imb ? " + Alım Imbalance" : ""}`,
            guidance: `Kontrol alıcılara geçti. Geçersizlik (dip fitil): ${fmtP(st.invalidation)}.`,
            hasImbalance: imb,
          };
          events.push(ev);
          pendingSetup = null;
          emittedThisBar = true;
        }
      } else {
        if (c.h[i] > st.invalidation) {
          pendingSetup = null;
        } else if (
          c.c[i] < st.pocPrice &&
          c.c[i] < c.o[i] &&
          deltaFrac <= -0.14 &&
          closePos <= 0.40
        ) {
          const imb = hasDiagonalImbalance(fp, "bear", 3.0);
          const ev: TapeEvent = {
            index: i,
            time: c.t[i],
            kind: "flip",
            dir: "bear",
            price: c.h[i],
            pocPrice,
            invalidation: st.invalidation,
            headline: "AŞAĞI MOMENTUM DÖNÜŞÜ",
            proof: `Fiyat tuzak POC (${fmtP(st.pocPrice)}) altında kapattı · Satış Δ -%${Math.round(-deltaFrac * 100)}${imb ? " + Satış Imbalance" : ""}`,
            guidance: `Kontrol satıcılara geçti. Geçersizlik (tepe fitil): ${fmtP(st.invalidation)}.`,
            hasImbalance: imb,
          };
          events.push(ev);
          pendingSetup = null;
          emittedThisBar = true;
        }
      }
    } else if (pendingSetup && i > pendingSetup.expiresAtIdx) {
      pendingSetup = null;
    }

    if (emittedThisBar) continue;

    // ---------------- 1. FOOTPRINT ABSORPTION (GERÇEK EMİLİM) ----------------
    if (settings.detectAbsorption && volMult >= 1.35) {
      // Bullish Absorption at Low: POC trapped in bottom 35% + heavy selling absorbed + closes ABOVE POC
      const locOkBull = !settings.strictLocation || atLocalLow;
      if (
        locOkBull &&
        pocRelPos <= 0.35 &&
        botShare >= 0.32 &&
        botDelta < 0 &&
        c.c[i] > pocPrice &&
        closePos >= 0.45
      ) {
        const imb = hasDiagonalImbalance(fp, "bull", 3.0);
        const ev: TapeEvent = {
          index: i,
          time: c.t[i],
          kind: "abs",
          dir: "bull",
          price: c.l[i],
          pocPrice,
          invalidation: c.l[i],
          headline: "DİPTE GERÇEK EMİLİM (ABS)",
          proof: `Hacmin %${Math.round(botShare * 100)}'ı alt fitilde (${volMult.toFixed(1)}× hacim), satış emildi ve fiyat POC (${fmtP(pocPrice)}) üstünde kapattı`,
          guidance: `Satıcılar limit alımlarla karşılandı. İşlem için sonraki 1–3 mumda alıcı momentum onayı bekle (Geçersizlik: ${fmtP(c.l[i])}).`,
          hasImbalance: imb,
        };
        events.push(ev);
        pendingSetup = { event: ev, expiresAtIdx: i + 4 };
        continue;
      }

      // Bearish Absorption at High: POC trapped in top 35% + heavy buying absorbed + closes BELOW POC
      const locOkBear = !settings.strictLocation || atLocalHigh;
      if (
        locOkBear &&
        pocRelPos >= 0.65 &&
        topShare >= 0.32 &&
        topDelta > 0 &&
        c.c[i] < pocPrice &&
        closePos <= 0.55
      ) {
        const imb = hasDiagonalImbalance(fp, "bear", 3.0);
        const ev: TapeEvent = {
          index: i,
          time: c.t[i],
          kind: "abs",
          dir: "bear",
          price: c.h[i],
          pocPrice,
          invalidation: c.h[i],
          headline: "TEPEDE GERÇEK EMİLİM (ABS)",
          proof: `Hacmin %${Math.round(topShare * 100)}'ı üst fitilde (${volMult.toFixed(1)}× hacim), alım emildi ve fiyat POC (${fmtP(pocPrice)}) altında kapattı`,
          guidance: `Alıcılar limit satışlarla durduruldu. İşlem için sonraki 1–3 mumda satıcı momentum onayı bekle (Geçersizlik: ${fmtP(c.h[i])}).`,
          hasImbalance: imb,
        };
        events.push(ev);
        pendingSetup = { event: ev, expiresAtIdx: i + 4 };
        continue;
      }
    }

    // ---------------- 2. FOOTPRINT EXHAUSTION (GERÇEK YORGUNLUK) ----------------
    if (settings.detectExhaustion && len >= 4) {
      const tipRows = Math.min(2, Math.floor(len / 3));
      let topAskMax = 0;
      for (let k = len - tipRows; k < len; k++) topAskMax = Math.max(topAskMax, fp.b[k]);
      let botBidMax = 0;
      for (let k = 0; k < tipRows; k++) botBidMax = Math.max(botBidMax, fp.s[k]);

      const upperWickFrac = (c.h[i] - Math.max(c.o[i], c.c[i])) / range;
      const lowerWickFrac = (Math.min(c.o[i], c.c[i]) - c.l[i]) / range;

      // Bearish Exhaustion at new 12-bar high: top Ask dries up <= 18% of POC + (CVD div or rejection wick)
      const bearDiv = c.cvd_c[i] < prevHighCvd;
      if (
        c.h[i] > prevHigh12 &&
        topAskMax <= pocVol * 0.18 &&
        (bearDiv || upperWickFrac >= 0.28)
      ) {
        const pctOfPoc = Math.round((topAskMax / pocVol) * 100);
        const ev: TapeEvent = {
          index: i,
          time: c.t[i],
          kind: "exh",
          dir: "bear",
          price: c.h[i],
          pocPrice,
          invalidation: c.h[i],
          headline: "ALICI YORGUNLUĞU (EXH)",
          proof: `Yeni tepe (${fmtP(c.h[i])}) ama en üst kademede alım hacmi POC'un %${pctOfPoc}'ine düştü${bearDiv ? " + CVD uyumsuzluğu" : ""}`,
          guidance: `Alıcı nefesi kesildi. Short için hemen atlama; POC (${fmtP(pocPrice)}) altında satıcı kırılımı bekle.`,
          hasImbalance: false,
        };
        events.push(ev);
        pendingSetup = { event: ev, expiresAtIdx: i + 4 };
        continue;
      }

      // Bullish Exhaustion at new 12-bar low: bottom Bid dries up <= 18% of POC + (CVD div or rejection wick)
      const bullDiv = c.cvd_c[i] > prevLowCvd;
      if (
        c.l[i] < prevLow12 &&
        botBidMax <= pocVol * 0.18 &&
        (bullDiv || lowerWickFrac >= 0.28)
      ) {
        const pctOfPoc = Math.round((botBidMax / pocVol) * 100);
        const ev: TapeEvent = {
          index: i,
          time: c.t[i],
          kind: "exh",
          dir: "bull",
          price: c.l[i],
          pocPrice,
          invalidation: c.l[i],
          headline: "SATICI YORGUNLUĞU (EXH)",
          proof: `Yeni dip (${fmtP(c.l[i])}) ama en alt kademede satış hacmi POC'un %${pctOfPoc}'ine düştü${bullDiv ? " + CVD uyumsuzluğu" : ""}`,
          guidance: `Satıcı baskısı tükendi. Long için POC (${fmtP(pocPrice)}) üstünde alıcı momentum onayı bekle.`,
          hasImbalance: false,
        };
        events.push(ev);
        pendingSetup = { event: ev, expiresAtIdx: i + 4 };
        continue;
      }
    }
  }

  // Build assistant status: only active if the latest event happened within the last 5 closed bars
  const lastClosedIdx = end - 1;
  const latest = events.length ? events[events.length - 1] : null;
  const isFresh = latest !== null && (lastClosedIdx - latest.index) <= 5;

  let status: AssistantSummary["status"] = "QUIET";
  let badge = "SAKİN";
  if (isFresh && latest) {
    if (latest.kind === "flip") {
      status = latest.dir === "bull" ? "FLIP_BULL" : "FLIP_BEAR";
      badge = latest.dir === "bull" ? "DÖNÜŞ ▲" : "DÖNÜŞ ▼";
    } else {
      status = latest.dir === "bull" ? "SETUP_BULL" : "SETUP_BEAR";
      badge = latest.kind === "abs"
        ? (latest.dir === "bull" ? "EMİLİM ▲" : "EMİLİM ▼")
        : (latest.dir === "bull" ? "YORGUNLUK ▲" : "YORGUNLUK ▼");
    }
  }

  return {
    status,
    badge,
    latest: isFresh ? latest : null,
    recent: events.slice(-3).reverse(),
    events,
    scannedBars: Math.max(0, end - scanStart),
    fpCoveredBars,
    barTime: n > 0 ? c.t[n - 1] : 0,
  };
}

/**
 * StrategyLayer (Orderflow Expert Assistant):
 * Fetches real Footprint rows (synchronously from Live/Replay Engine, chunked via /api/footprint in History),
 * detects verified Absorption, Exhaustion, and Momentum Flip events on closed bars,
 * draws crisp markers + trapped POC levels on the chart, and updates the calm Expert Assistant HUD.
 */
export class StrategyLayer {
  enabled = false;
  settings: StrategySettings = { ...DEFAULT_STRATEGY_SETTINGS };
  onAlert: (msg: string) => void = () => {};

  private ctx: StrategyContext | null = null;
  private allCandles: Candles | null = null;
  private live: Engine | null = null;
  private rowStep = 0;

  // Footprint cache (History chunks)
  private cells = new Map<number, FPCandle>();
  private fetchedChunks = new Set<number>();
  private pendingChunks = new Set<number>();
  private failedChunks = new Map<number, number>();
  private fetchTimer: number | undefined;
  private generation = 0;

  private lastSummary: AssistantSummary | null = null;
  private lastAlertKey = "";

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: StrategyPrimitive;
  private view: View = { w: 0, h: 0, hr: 1, vr: 1, pTop: 0, D: 1 };

  constructor(
    private chart: IChartApi,
    private hudEl: HTMLElement | null,
    private getZones: () => StrategyExternalZone[],
    private getExtraLevels: () => number[],
  ) {
    this.host = chart.addSeries(LineSeries, {
      color: "transparent",
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new StrategyPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  summary(): AssistantSummary | null { return this.lastSummary; }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) {
      this.recompute();
      this.scheduleFetch();
    } else {
      this.lastSummary = null;
      this.renderHud();
      this.redraw();
    }
  }

  update(partial: Partial<StrategySettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) this.recompute();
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

  setContext(ctx: StrategyContext, allCandles: Candles) {
    const id = (x: StrategyContext) => `${x.symbol}|${x.start}|${x.end}|${x.tf}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.allCandles = allCandles;
    if (!same) {
      this.cells.clear();
      this.fetchedChunks.clear();
      this.pendingChunks.clear();
      this.failedChunks.clear();
      this.generation++;
      this.lastAlertKey = "";
      this.rowStep = pickRowStep(allCandles.h, allCandles.l, ctx.tick);
    } else if (this.rowStep <= 0) {
      this.rowStep = pickRowStep(allCandles.h, allCandles.l, ctx.tick);
    }
    if (this.enabled) {
      this.recompute();
      this.scheduleFetch();
    }
  }

  redraw() { this.prim.requestUpdate(); }

  private getFpForTime(t: number): FPCandle | null {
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
    const ctx = this.ctx;
    const all = this.allCandles;
    if (!this.enabled || !ctx || !all || this.rowStep <= 0 || all.t.length === 0) return;

    const n = all.t.length;
    const startIdx = Math.max(0, n - SCAN_BARS - 5);
    const tf = ctx.tfSeconds;
    const step = CHUNK_BARS * tf;
    const needed = new Set<number>();
    const nowMs = Date.now();

    for (let i = startIdx; i < n; i++) {
      const t = all.t[i];
      if (this.live && t >= this.live.base) continue; // served directly from Replay/Live engine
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

  private ingestChunk(c: FootprintChunk) {
    for (let i = 0; i < c.t.length; i++) {
      const a = c.off[i];
      const z = c.off[i + 1];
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
    if (!this.enabled || !this.allCandles || !this.ctx || this.allCandles.t.length < 21) {
      this.lastSummary = null;
      this.renderHud();
      this.redraw();
      return;
    }

    if (this.rowStep <= 0) {
      this.rowStep = pickRowStep(this.allCandles.h, this.allCandles.l, this.ctx.tick);
    }

    const keyPrices = [
      ...this.getZones().map((z) => z.price),
      ...this.getExtraLevels(),
    ].filter((x) => Number.isFinite(x) && x > 0);

    // Exclude currently forming last bar in Replay/Live so events NEVER repaint mid-candle
    this.lastSummary = detectFootprintEvents(
      this.allCandles,
      (t) => this.getFpForTime(t),
      this.rowStep,
      this.ctx.precision,
      this.settings,
      keyPrices,
      this.live !== null,
    );

    // Optional chime on brand-new confirmed Momentum Flip
    const lat = this.lastSummary.latest;
    if (this.settings.alert && lat && lat.kind === "flip") {
      const key = `${lat.time}|${lat.dir}`;
      if (key !== this.lastAlertKey) {
        this.lastAlertKey = key;
        this.playChime(lat.dir === "bull");
        this.onAlert(`${lat.headline} (${lat.pocPrice.toFixed(this.ctx.precision)})`);
      }
    }

    this.renderHud();
    this.redraw();
  }

  private playChime(bull: boolean) {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(bull ? 740 : 440, ac.currentTime);
      osc.frequency.exponentialRampToValueAtTime(bull ? 988 : 330, ac.currentTime + 0.14);
      gain.gain.setValueAtTime(0.06, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.24);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.25);
    } catch { /* ignore */ }
  }

  private fmtUtcShort(t: number): string {
    const d = new Date(t * 1000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }

  private renderHud() {
    const el = this.hudEl;
    if (!el) return;
    if (!this.enabled || !this.settings.showHud || !this.lastSummary || !this.ctx) {
      el.classList.add("hidden");
      return;
    }

    const s = this.lastSummary;
    const p = this.ctx.precision;
    const vCls =
      s.status === "FLIP_BULL" ? "bull" :
      s.status === "FLIP_BEAR" ? "bear" :
      s.status === "SETUP_BULL" || s.status === "SETUP_BEAR" ? "watch" : "neut";

    let bodyHtml = "";
    if (s.fpCoveredBars === 0) {
      bodyHtml = `<div class="st-reason">Footprint satırları yükleniyor... (Gerçek emilim ve yorgunluk için kapalı mum footprint verisi bekleniyor)</div>`;
    } else if (s.latest) {
      const ev = s.latest;
      bodyHtml =
        `<div class="st-alert ${ev.dir}">` +
          `<div class="st-ah">${ev.headline}</div>` +
          `<div class="st-ap">${ev.proof}</div>` +
          `<div class="st-ag">${ev.guidance}</div>` +
        `</div>`;
    } else {
      bodyHtml = `<div class="st-reason">Şu an taze bir Footprint emilimi, yorgunluk veya momentum dönüşü yok. Gürültü filtreleniyor — acele etme.</div>`;
    }

    const logHtml = s.recent.length
      ? `<div class="st-log-title">Son Doğrulanan Olaylar (${s.fpCoveredBars} mum tarandı)</div>` +
        s.recent.map((ev) => {
          const tag = ev.kind === "flip" ? "FLIP" : ev.kind === "abs" ? "ABS" : "EXH";
          return `<div class="st-log-row ${ev.dir}">` +
            `<span class="st-lt">${this.fmtUtcShort(ev.time)}</span>` +
            `<span class="st-lk ${ev.kind}">${tag} ${ev.dir === "bull" ? "▲" : "▼"}</span>` +
            `<span class="st-lp">POC ${ev.pocPrice.toFixed(p)}</span>` +
            `<span class="st-li">Inv ${ev.invalidation.toFixed(p)}</span>` +
          `</div>`;
        }).join("")
      : "";

    el.innerHTML =
      `<div class="st-head">` +
        `<span class="st-title">ORDERFLOW ASİSTANI</span>` +
        `<span class="st-badge ${vCls}">${s.badge}</span>` +
      `</div>` +
      bodyHtml +
      logHtml;

    el.classList.remove("hidden");
  }

  // ---------------------------------------------------------------- canvas markers
  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.settings.showMarkers || !this.lastSummary || !this.ctx || !this.price) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const ts = this.chart.timeScale();
    const sp = Math.max(4, ts.options().barSpacing * hr);

    ctx.save();
    ctx.font = `700 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const ev of this.lastSummary.events) {
      const xCss = ts.timeToCoordinate(ev.time as Time);
      if (xCss === null) continue;
      const x = Math.round((xCss as number) * hr);
      if (x < -40 || x > bitmapSize.width + 40) continue;

      const yAnchor = Math.round((this.view.pTop - ev.price) * this.view.D);
      const yPoc = Math.round((this.view.pTop - ev.pocPrice) * this.view.D);

      const color =
        ev.kind === "flip" ? (ev.dir === "bull" ? "#3fb950" : "#f85149") :
        ev.kind === "abs" ? (ev.dir === "bull" ? "#2fe0b9" : "#ff6b6b") :
        (ev.dir === "bull" ? "#58a6ff" : "#f5b942");

      // Draw crisp horizontal tick at the trapped Footprint POC so trader can visually verify inside the bar
      if (yPoc >= 0 && yPoc <= bitmapSize.height) {
        ctx.fillStyle = color;
        const tickW = Math.max(8 * hr, sp * 0.9);
        ctx.fillRect(Math.round(x - tickW / 2), yPoc, Math.round(tickW), Math.max(2, Math.round(2 * vr)));
      }

      if (yAnchor < 0 || yAnchor > bitmapSize.height) continue;
      const dirSign = ev.dir === "bull" ? 1 : -1;
      const yText = yAnchor + Math.round(14 * vr) * dirSign;

      const label =
        ev.kind === "flip" ? (ev.dir === "bull" ? "▲ FLIP" : "▼ FLIP") :
        ev.kind === "abs" ? (ev.dir === "bull" ? "● ABS" : "● ABS") :
        (ev.dir === "bull" ? "◇ EXH" : "◇ EXH");

      ctx.lineWidth = 3 * vr;
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(11,14,19,0.92)";
      ctx.strokeText(label, x, yText);
      ctx.fillStyle = color;
      ctx.fillText(label, x, yText);
    }

    ctx.restore();
  }
}

class StrategyPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: StrategyLayer) {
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

export type _AssistantLogical = Logical;
