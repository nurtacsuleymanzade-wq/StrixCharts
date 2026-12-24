/**
 * HVN Profile indicator (High Volume Nodes with till-touch zone extensions).
 *
 * Divides chart history into configurable time periods (1m to 1w), builds a fixed-resolution
 * volume profile for each period, smooths the volume distribution to find High Volume Node (HVN)
 * plateaus/clusters, and extends each zone forward as a support/resistance band until price
 * revisits and touches it.
 *
 * Works identically in History, Replay (zero lookahead), and Live modes without touching any
 * existing chart or profile logic.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive, type Logical,
  type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { getProfiles, type AfterRange, type ProfileData } from "./api";
import { historyEnd, mergeProfiles, type Engine } from "./engine";
import { ui } from "./ui";

export type HvnPeriod = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w";

export const HVN_PERIOD_SECONDS: Record<HvnPeriod, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

export const HVN_PERIODS: HvnPeriod[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

export interface HvnSettings {
  period: HvnPeriod;      // profile period length (default "30m")
  threshold: number;      // % of peak smoothed volume (20..98, default 70)
  smooth: number;         // smoothing passes for plateau detection (0..5, default 2)
  minRows: number;        // minimum cluster height in rows (1..20, default 2)
  gap: number;            // max gap in rows merged into one cluster (0..5, default 1)
  grace: number;          // chart candles after period end before touch can close zone (0..20, default 1)
  maxPeriods: number;     // max periods back from the end of data (5..200, default 48)
  showPoc: boolean;       // draw internal cluster POC line
  showHist: boolean;      // draw subtle volume histogram per period
  showClosed: boolean;    // keep touched zones dimly visible up to their touch candle
  alert: boolean;         // notify + soft chime when a live/replay candle touches an active zone
}

export const DEFAULT_HVN_SETTINGS: HvnSettings = {
  period: "30m",
  threshold: 70,
  smooth: 2,
  minRows: 2,
  gap: 1,
  grace: 1,
  maxPeriods: 48,
  showPoc: true,
  showHist: true,
  showClosed: true,
  alert: false,
};

export interface HvnContext {
  symbol: string;
  start: string;
  end: string;
  tfSeconds: number;
  tick: number;
  precision: number;
}

export interface HvnZone {
  startRow: number;   // index into ProfileData (0-based)
  endRow: number;     // inclusive index into ProfileData
  low: number;        // bottom price of zone
  high: number;       // top price of zone
  poc: number;        // single highest-volume row price inside cluster
  vol: number;        // total raw volume in cluster
  strength: number;   // 0..1 peak smoothed volume relative to period peak
}

interface PeriodWindow { from: number; to: number }
interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const C = {
  // Active (untested) HVN zone: warm amber/orange distinct from blue Profiles
  activeFill: "rgba(255, 158, 94, 0.16)",
  activeBorder: "rgba(255, 158, 94, 0.62)",
  activePoc: "rgba(255, 198, 128, 0.88)",
  // Closed (tested) HVN zone: faint so active zones stand out
  closedFill: "rgba(255, 158, 94, 0.055)",
  closedBorder: "rgba(255, 158, 94, 0.22)",
  closedPoc: "rgba(255, 198, 128, 0.28)",
  // Developing (current open period) HVN zone
  liveFill: "rgba(255, 158, 94, 0.09)",
  liveBorder: "rgba(255, 158, 94, 0.35)",
  // Period histogram bars
  histBase: "rgba(139, 148, 158, 0.18)",
  histHvn: "rgba(255, 158, 94, 0.45)",
  label: "#ffb27a",
};

const HIST_WIDTH_SHARE = 0.22;
const HIST_MAX_WIDTH = 56; // css px

const LADDER: number[] = [];
for (let e = 0; e < 8; e++) for (const m of [1, 2, 5]) LADDER.push(m * 10 ** e);

/** Remove floating-point dust (0.30000000000000004 -> 0.3). */
const clean = (x: number) => Number(x.toPrecision(12));

/**
 * Pure HVN zone detection on a dense volume profile.
 *
 * 1. Sums buy+sell volume per row.
 * 2. Applies `smoothPasses` of [0.25, 0.5, 0.25] 1D smoothing for plateau detection.
 * 3. Selects rows >= `thresholdPct`% of the period's peak smoothed volume.
 * 4. Clusters selected rows, bridging gaps of up to `gapTolerance` rows.
 * 5. Filters out clusters narrower than `minRows` and computes each cluster's internal POC.
 */
export function detectHvnZones(
  p: ProfileData,
  thresholdPct: number,
  smoothPasses: number,
  minRows: number,
  gapTolerance: number,
): HvnZone[] {
  const n = p.b.length;
  if (n === 0) return [];

  const raw = new Float64Array(n);
  let totalAll = 0;
  for (let i = 0; i < n; i++) {
    const v = p.b[i] + p.s[i];
    raw[i] = v;
    totalAll += v;
  }
  if (totalAll <= 0) return [];

  let sm = Float64Array.from(raw);
  const passes = Math.max(0, Math.min(8, Math.round(smoothPasses)));
  if (passes > 0 && n > 1) {
    let tmp = new Float64Array(n);
    for (let pass = 0; pass < passes; pass++) {
      tmp[0] = 0.75 * sm[0] + 0.25 * sm[1];
      for (let i = 1; i < n - 1; i++) {
        tmp[i] = 0.25 * sm[i - 1] + 0.5 * sm[i] + 0.25 * sm[i + 1];
      }
      tmp[n - 1] = 0.25 * sm[n - 2] + 0.75 * sm[n - 1];
      const swap = sm;
      sm = tmp;
      tmp = swap;
    }
  }

  let peak = 0;
  for (let i = 0; i < n; i++) if (sm[i] > peak) peak = sm[i];
  if (peak <= 0) return [];

  const cutoff = peak * (Math.max(1, Math.min(100, thresholdPct)) / 100);
  const gapMax = Math.max(0, Math.round(gapTolerance));
  const minH = Math.max(1, Math.round(minRows));

  // Build clusters while bridging gaps <= gapMax
  const clusters: [number, number][] = [];
  let start = -1;
  let lastActive = -1;
  for (let i = 0; i < n; i++) {
    if (sm[i] >= cutoff) {
      if (start < 0) {
        start = i;
      } else if (i - lastActive - 1 > gapMax) {
        clusters.push([start, lastActive]);
        start = i;
      }
      lastActive = i;
    }
  }
  if (start >= 0) clusters.push([start, lastActive]);

  const zones: HvnZone[] = [];
  for (const [s, e] of clusters) {
    if (e - s + 1 < minH) continue;
    let pocIdx = s;
    let maxRaw = -1;
    let maxSm = -1;
    let vol = 0;
    for (let i = s; i <= e; i++) {
      vol += raw[i];
      if (sm[i] > maxSm) maxSm = sm[i];
      if (raw[i] > maxRaw || (raw[i] === maxRaw && sm[i] > sm[pocIdx])) {
        maxRaw = raw[i];
        pocIdx = i;
      }
    }
    if (vol <= 0) continue;
    zones.push({
      startRow: s,
      endRow: e,
      low: clean((p.r0 + s) * p.row),
      high: clean((p.r0 + e + 1) * p.row),
      poc: clean((p.r0 + pocIdx + 0.5) * p.row),
      vol,
      strength: maxSm / peak,
    });
  }
  return zones;
}

export class HvnLayer {
  enabled = false;
  settings: HvnSettings = { ...DEFAULT_HVN_SETTINGS };
  onStatus: (msg: string, err?: boolean) => void = () => {};
  onAlert: (msg: string) => void = () => {};

  /** Number of active (untested) and closed HVN zones on the last draw (for popover info). */
  stats = { active: 0, closed: 0, periods: 0 };
  private lastActiveTargets: { price: number; label: string }[] = [];
  getActiveTargets() { return this.enabled ? this.lastActiveTargets : []; }

  private ctx: HvnContext | null = null;
  private times: number[] = [];
  private allTimes: number[] = [];
  private highs: number[] = [];
  private lows: number[] = [];
  private opens: number[] = [];
  private rowStep = 0;

  private cache = new Map<string, ProfileData>();      // "from-to|row" -> ProfileData
  private zoneCache = new WeakMap<ProfileData, { key: string; zones: HvnZone[] }>();
  private touchCache = new Map<string, { i: number; upto: number }>();
  private alerted = new Set<string>();                 // zone keys already alerted in live/replay
  private pending = new Set<string>();
  private failed = new Map<string, number>();
  private tries = new Map<string, number>();

  private after: AfterRange | null = null;
  private live: Engine | null = null;
  private merged = new Map<string, { h: ProfileData; l: ProfileData; out: ProfileData }>();

  private view: View | null = null;
  private fetchTimer: number | undefined;
  private generation = 0;
  private prim: HvnPrimitive;
  private carrier: ISeriesApi<"Line">;
  private price!: ISeriesApi<SeriesType, Time>;

  /**
   * Must be created BEFORE the candle series so HVN zones render cleanly behind candles and footprints.
   */
  constructor(private chart: IChartApi) {
    this.carrier = chart.addSeries(LineSeries, {
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      autoscaleInfoProvider: () => null,
    });
    this.prim = new HvnPrimitive(this);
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
    if (e) this.after = null; // replay must never peek into future after-range
    this.merged.clear();
    this.touchCache.clear();
    this.alerted.clear();
    this.redraw();
  }

  setContext(
    ctx: HvnContext,
    c: { t: number[] },
    all: { t: number[]; o: number[]; h: number[]; l: number[] },
  ) {
    const id = (x: HvnContext) => `${x.symbol}|${x.start}|${x.end}`;
    const same = this.ctx !== null && id(this.ctx) === id(ctx);
    this.ctx = ctx;
    this.times = c.t;
    this.allTimes = all.t;
    this.opens = all.o;
    this.highs = all.h;
    this.lows = all.l;
    this.touchCache.clear();
    this.carrier.applyOptions({ priceFormat: { type: "price", precision: ctx.precision, minMove: ctx.tick } });
    if (!same) {
      this.cache.clear();
      this.pending.clear();
      this.failed.clear();
      this.tries.clear();
      this.merged.clear();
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

  update(s: Partial<HvnSettings>) {
    const periodChanged = s.period !== undefined && s.period !== this.settings.period;
    const graceChanged = s.grace !== undefined && s.grace !== this.settings.grace;
    Object.assign(this.settings, s);
    if (periodChanged || graceChanged) {
      this.touchCache.clear();
      this.alerted.clear();
    }
    this.redraw();
  }

  redraw() {
    this.prim.requestUpdate();
  }

  // ---------------------------------------------------------------- time <-> x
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

  // ---------------------------------------------------------------- periods & data
  private periodsWanted(): PeriodWindow[] {
    if (!this.ctx) return [];
    const step = HVN_PERIOD_SECONDS[this.settings.period];
    const rangeStart = Date.parse(this.ctx.start + "T00:00:00Z") / 1000;
    const rangeEnd = Date.parse(this.ctx.end + "T00:00:00Z") / 1000 + 86400;
    const now = this.live?.now;
    const effectiveEnd = now !== undefined ? Math.min(rangeEnd, now) : rangeEnd;
    if (effectiveEnd <= rangeStart) return [];

    // Align to clean UTC period boundaries (for 1w, align to Monday 00:00 UTC)
    const epochOffset = this.settings.period === "1w" ? 4 * 86400 : 0; // 1970-01-01 was Thursday
    const firstFrom = Math.floor((rangeStart - epochOffset) / step) * step + epochOffset;
    const lastFrom = Math.floor((effectiveEnd - 1 - epochOffset) / step) * step + epochOffset;

    const maxP = Math.max(1, Math.min(200, Math.round(this.settings.maxPeriods)));
    const totalCount = Math.floor((lastFrom - firstFrom) / step) + 1;
    const startFrom = totalCount > maxP ? lastFrom - (maxP - 1) * step : firstFrom;

    const out: PeriodWindow[] = [];
    for (let t = Math.max(firstFrom, startFrom); t <= lastFrom; t += step) {
      const from = Math.max(rangeStart, t);
      const to = t + step;
      if (now !== undefined && from >= now) break;
      out.push({ from, to });
    }
    return out;
  }

  private ckey(from: number, to: number, row: number) {
    return `${from}-${to}|${row}`;
  }

  private data(w: PeriodWindow): ProfileData | undefined {
    const row = this.rowStep;
    if (row <= 0) return undefined;
    const e = this.live;
    if (!e || w.to <= e.base) return this.cache.get(this.ckey(w.from, w.to, row));

    const slot = `hvn|${w.from}|${w.to}`;
    const l = e.profile(slot, Math.max(w.from, e.base), w.to, row, null);
    if (w.from >= e.base) return l;

    const h = this.cache.get(this.ckey(w.from, e.base, row));
    if (!h) return undefined;
    const key = `${slot}|${row}`;
    const m = this.merged.get(key);
    if (m && m.h === h && m.l === l) return m.out;
    const out = mergeProfiles(h, l, w.from, w.to);
    this.merged.set(key, { h, l, out });
    if (this.merged.size > 120) this.merged.delete(this.merged.keys().next().value!);
    return out;
  }

  private missing(periods: PeriodWindow[]): PeriodWindow[] {
    const row = this.rowStep;
    if (row <= 0) return [];
    const out: PeriodWindow[] = [];
    const seen = new Set<string>();
    const nowMs = Date.now();
    for (const w of periods) {
      if (this.data(w)) continue;
      let target = w;
      if (this.live && w.to > this.live.base) {
        if (w.from >= this.live.base) continue; // completely inside live engine
        target = { from: w.from, to: this.live.base };
      }
      const k = this.ckey(target.from, target.to, row);
      if (seen.has(k) || this.pending.has(k) || (this.failed.get(k) ?? 0) > nowMs) continue;
      seen.add(k);
      out.push(target);
    }
    return out;
  }

  private scheduleFetch() {
    if (this.fetchTimer !== undefined) return;
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = undefined;
      if (!this.enabled || !this.ctx || !this.view || this.times.length === 0) return;
      const miss = this.missing(this.periodsWanted());
      if (miss.length) this.load(miss);
    }, 60);
  }

  private async load(reqs: PeriodWindow[]) {
    const ctx = this.ctx!;
    const row = this.rowStep;
    const gen = this.generation;
    const todo: PeriodWindow[] = [];
    for (const r of reqs) {
      const k = this.ckey(r.from, r.to, row);
      if (this.pending.has(k)) continue;
      this.pending.add(k);
      todo.push(r);
    }
    if (!todo.length) return;

    // Server allows up to 64 ranges per call; batch in chunks of 32 for fast response
    const chunks: PeriodWindow[][] = [];
    for (let i = 0; i < todo.length; i += 32) chunks.push(todo.slice(i, i + 32));

    await Promise.all(chunks.map(async (part) => {
      try {
        const res = await getProfiles(
          ctx.symbol,
          ctx.start,
          historyEnd(ctx.end, this.live),
          row,
          part.map((r) => [r.from, r.to]),
          null,
        );
        if (gen !== this.generation) return;
        res.profiles.forEach((p, idx) => {
          const w = part[idx];
          this.cache.set(this.ckey(w.from, w.to, row), p);
        });
        this.prune();
      } catch (e) {
        if (gen !== this.generation) return;
        let maxTry = 0;
        for (const r of part) {
          const k = this.ckey(r.from, r.to, row);
          this.failed.set(k, Date.now() + 5000);
          const n = (this.tries.get(k) ?? 0) + 1;
          this.tries.set(k, n);
          maxTry = Math.max(maxTry, n);
        }
        if (maxTry >= 3) this.onStatus(`HVN profiles could not be loaded (${(e as Error).message})`, true);
      } finally {
        if (gen === this.generation) {
          for (const r of part) this.pending.delete(this.ckey(r.from, r.to, row));
        }
      }
    }));

    if (gen === this.generation) this.redraw();
  }

  private prune() {
    if (this.cache.size <= 300) return;
    const drop = this.cache.size - 240;
    let i = 0;
    for (const k of this.cache.keys()) {
      this.cache.delete(k);
      if (++i >= drop) break;
    }
  }

  // ---------------------------------------------------------------- zone detection & touch tracking
  private zonesFor(p: ProfileData): HvnZone[] {
    const s = this.settings;
    const key = `${s.threshold}|${s.smooth}|${s.minRows}|${s.gap}`;
    const hit = this.zoneCache.get(p);
    if (hit && hit.key === key) return hit.zones;
    const zones = detectHvnZones(p, s.threshold, s.smooth, s.minRows, s.gap);
    this.zoneCache.set(p, { key, zones });
    return zones;
  }

  /**
   * First candle index (in `allTimes`) after `to` (+ grace bars) whose [low, high] overlaps [zLow, zHigh].
   * Returns -1 if untouched so far, or `allTimes.length` if touched after the loaded range in History mode.
   */
  private touchIndex(zLow: number, zHigh: number, to: number): number {
    const grace = Math.max(0, Math.round(this.settings.grace));
    const k = `${zLow}|${zHigh}|${to}|${grace}`;
    let entry = this.touchCache.get(k);
    if (!entry) {
      if (this.touchCache.size > 1200) this.touchCache.clear();
      entry = { i: -1, upto: this.indexAtOrAfter(to, this.allTimes) + grace };
      this.touchCache.set(k, entry);
    }
    if (entry.i < 0) {
      for (let j = entry.upto; j < this.allTimes.length; j++) {
        if (this.lows[j] <= zHigh && this.highs[j] >= zLow) {
          entry.i = j;
          break;
        }
      }
      entry.upto = Math.max(entry.upto, this.allTimes.length - 1);
    }
    if (entry.i < 0 && this.after && !this.live) {
      const a = this.after;
      for (let j = 0; j < a.t.length; j++) {
        if (a.lo[j] <= zHigh && a.hi[j] >= zLow) return this.allTimes.length;
      }
    }
    return entry.i;
  }

  private maybeAlert(w: PeriodWindow, z: HvnZone, ti: number) {
    if (!this.settings.alert || !this.live || ti < 0) return;
    // Only alert when the latest forming/just-closed candle is the touch candle
    if (ti < this.allTimes.length - 1) return;
    const key = `${w.from}|${z.low}|${z.high}`;
    if (this.alerted.has(key)) return;
    this.alerted.add(key);
    const p = this.ctx!.precision;
    const msg = `HVN zone touched: ${z.low.toFixed(p)}–${z.high.toFixed(p)} (POC ${z.poc.toFixed(p)})`;
    playChime();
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
      // Fixed price resolution (~0.025% of price; e.g. ~$20-$25 on BTC) so HVN clusters are stable across zooms
      const refPrice = this.opens[0] || pTop;
      const m = LADDER.find((x) => x * this.ctx!.tick >= refPrice * 0.00025) ?? LADDER[LADDER.length - 1];
      this.rowStep = clean(m * this.ctx.tick);
    }

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const periods = this.periodsWanted();

    if (layer === "top") {
      this.drawLabels(ctx, periods);
      return;
    }

    if (this.missing(periods).length) this.scheduleFetch();

    let activeCount = 0;
    let closedCount = 0;
    const activeTargets: { price: number; label: string }[] = [];
    const v = this.view;
    const wCss = v.w / v.hr;
    const sp = this.chart.timeScale().options().barSpacing;
    const lw = Math.max(1, Math.floor(v.vr));

    for (const w of periods) {
      const p = this.data(w);
      if (!p || p.b.length === 0) continue;
      const zones = this.zonesFor(p);
      const x0 = this.xOfTime(w.from);
      const x1Raw = this.xOfTime(w.to);
      if (x0 === null || x1Raw === null) continue;

      const isOpen = this.live !== null && w.to > this.live.now;
      const x1 = isOpen ? Math.min(x1Raw, this.xOfTime(this.live!.now) ?? x1Raw) : x1Raw;

      // 1. Optional subtle period histogram at the left edge of the period
      if (this.settings.showHist && x1 > x0 && x0 + HIST_MAX_WIDTH > 0 && x0 < wCss) {
        this.drawHistogram(ctx, p, zones, x0, x1);
      }

      // 2. HVN zones + till-touch extensions
      for (const z of zones) {
        if (isOpen) {
          this.drawZoneBox(ctx, z, x0, x1, C.liveFill, C.liveBorder, this.settings.showPoc ? C.closedPoc : null, lw, true);
          continue;
        }
        const ti = this.touchIndex(z.low, z.high, w.to);
        if (ti >= 0) {
          closedCount++;
          this.maybeAlert(w, z, ti);
          if (!this.settings.showClosed) continue;
          const xt = ti >= this.allTimes.length
            ? (this.xOfTime(this.allTimes[this.allTimes.length - 1]) ?? wCss) + sp / 2
            : (this.xOfTime(this.allTimes[ti]) ?? wCss) + sp / 2;
          if (xt < 0 || x0 > wCss) continue;
          this.drawZoneBox(ctx, z, x0, xt, C.closedFill, C.closedBorder, this.settings.showPoc ? C.closedPoc : null, lw, true);
        } else {
          activeCount++;
          activeTargets.push({ price: z.poc, label: `HVN (${this.settings.period})` });
          if (x0 > wCss) continue;
          this.drawZoneBox(ctx, z, x0, wCss, C.activeFill, C.activeBorder, this.settings.showPoc ? C.activePoc : null, lw, false);
        }
      }
    }

    this.stats = { active: activeCount, closed: closedCount, periods: periods.length };
    this.lastActiveTargets = activeTargets;
  }

  private y(price: number) {
    return (this.view!.pTop - price) * this.view!.D;
  }

  private drawHistogram(
    ctx: CanvasRenderingContext2D,
    p: ProfileData,
    zones: HvnZone[],
    x0: number,
    x1: number,
  ) {
    const v = this.view!;
    const n = p.b.length;
    const lenCss = Math.min(HIST_MAX_WIDTH, (x1 - x0) * HIST_WIDTH_SHARE);
    if (lenCss < 2) return;

    let maxTot = 0;
    for (let i = 0; i < n; i++) {
      const tot = p.b[i] + p.s[i];
      if (tot > maxTot) maxTot = tot;
    }
    if (maxTot <= 0) return;

    const inHvn = new Uint8Array(n);
    for (const z of zones) for (let i = z.startRow; i <= z.endRow; i++) inHvn[i] = 1;

    const spine = Math.round(x0 * v.hr);
    const lenPx = Math.max(1, Math.round(lenCss * v.hr));
    const scale = lenPx / maxTot;

    for (let i = 0; i < n; i++) {
      const tot = p.b[i] + p.s[i];
      if (tot <= 0) continue;
      const yTop = Math.round(this.y((p.r0 + i + 1) * p.row));
      const yBot = Math.round(this.y((p.r0 + i) * p.row));
      if (yBot < 0 || yTop > v.h) continue;
      const h = Math.max(1, yBot - yTop - (yBot - yTop >= 3 ? 1 : 0));
      const w = Math.max(1, Math.round(tot * scale));
      ctx.fillStyle = inHvn[i] ? C.histHvn : C.histBase;
      ctx.fillRect(spine, yTop, w, h);
    }
  }

  private drawZoneBox(
    ctx: CanvasRenderingContext2D,
    z: HvnZone,
    x0Css: number,
    x1Css: number,
    fill: string,
    border: string,
    pocColor: string | null,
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

    const clampedTop = Math.max(0, yTop);
    const clampedBot = Math.min(v.h, Math.max(yTop + lw, yBot));
    const h = clampedBot - clampedTop;
    if (h <= 0) return;

    ctx.fillStyle = fill;
    ctx.fillRect(a, clampedTop, b - a, h);

    // Top and bottom borders
    ctx.fillStyle = border;
    if (yTop >= 0 && yTop <= v.h) this.hline(ctx, a, b, yTop, lw, dashed, Math.round(x0Css * v.hr));
    if (yBot >= 0 && yBot <= v.h && yBot - yTop >= lw * 2) {
      this.hline(ctx, a, b, yBot - lw, lw, dashed, Math.round(x0Css * v.hr));
    }

    // Internal POC line
    if (pocColor) {
      const yPoc = Math.round(this.y(z.poc));
      if (yPoc >= 0 && yPoc <= v.h) {
        ctx.fillStyle = pocColor;
        this.hline(ctx, a, b, yPoc, lw, dashed, Math.round(x0Css * v.hr));
      }
    }
  }

  private hline(
    ctx: CanvasRenderingContext2D,
    a: number,
    b: number,
    y: number,
    lw: number,
    dashed: boolean,
    phase: number,
  ) {
    if (!dashed) {
      ctx.fillRect(a, y, b - a, lw);
      return;
    }
    const on = Math.max(2, Math.round(3 * this.view!.hr));
    const step = on * 2;
    for (let x = phase + Math.max(0, Math.floor((a - phase) / step)) * step; x < b; x += step) {
      const l = Math.max(a, x);
      if (x + on > l) ctx.fillRect(l, y, Math.min(b, x + on) - l, lw);
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, periods: PeriodWindow[]) {
    const v = this.view!;
    const right = v.w - Math.round(10 * v.hr);
    ctx.save();
    ctx.font = `600 ${Math.round(10 * v.vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    const used: number[] = [];
    const hh = Math.round(7 * v.vr * ui.ts);
    const prec = this.ctx!.precision;

    // Draw newest periods' active labels first so recent HVNs win if labels would overlap
    for (let idx = periods.length - 1; idx >= 0; idx--) {
      const w = periods[idx];
      if (this.live && w.to > this.live.now) continue;
      const p = this.data(w);
      if (!p || p.b.length === 0) continue;
      for (const z of this.zonesFor(p)) {
        if (this.touchIndex(z.low, z.high, w.to) >= 0) continue;
        const y = Math.round(this.y(z.poc));
        if (y < hh * 2 || y > v.h - hh * 2) continue;
        if (used.some((u) => Math.abs(u - y) < hh * 2.1)) continue;
        used.push(y);
        const label = `HVN ${z.poc.toFixed(prec)}`;
        ctx.lineWidth = 3 * v.vr;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(11,14,19,0.9)";
        ctx.strokeText(label, right, y);
        ctx.fillStyle = C.label;
        ctx.fillText(label, right, y);
      }
    }
    ctx.restore();
  }
}

/** Soft, unobtrusive Web Audio chime for live/replay HVN touch alerts (silently ignored if blocked). */
let audioCtx: AudioContext | null = null;
function playChime() {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audioCtx ??= new Ctor();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.14);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch { /* audio unavailable */ }
}

class HvnPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: HvnLayer) {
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
