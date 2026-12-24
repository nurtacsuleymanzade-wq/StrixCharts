/**
 * Liquidity Pools & Stop-Hunt Sweep Detector ("Pools").
 *
 * Identifies resting stop-liquidity pools and tracks their causal reaction lifecycle
 * (zero lookahead — works identically in History, Replay, and Live):
 *   1. Equal Highs (EQH) & Equal Lows (EQL): confirmed swing pivots clustered within tolerance
 *   2. Previous Day High / Low (PDH / PDL)
 *   3. Session High / Low (Asia 00-08, London 08-13:30, NY 13:30-21:00 UTC)
 *
 * Lifecycle of every pool (strictly causal bar-by-bar):
 *   - ACTIVE: Untested liquidity pool extended to the right.
 *   - SWEPT (Reclaim): Price wicks past the pool level and closes back inside -> marked as SWP ▲ / ▼.
 *   - BROKEN (Acceptance): Price closes cleanly beyond the pool level -> pool consumed.
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import type { Candles } from "./api";
import { ui } from "./ui";

export interface PoolsSettings {
  showEq: boolean;          // Equal Highs / Equal Lows (EQH / EQL)
  showPd: boolean;          // Previous Day High / Low (PDH / PDL)
  showSessions: boolean;    // Asia, London, NY High / Low
  eqTolPct: number;         // EQH/EQL clustering tolerance % (0.05..0.60, default 0.15)
  pivotBars: number;        // Swing pivot confirmation bars each side (3..10, default 5)
  showClosed: boolean;      // Keep swept/broken pools faintly visible
  alert: boolean;           // Soft chime when a pool is swept & reclaimed in Live/Replay
}

export const DEFAULT_POOLS_SETTINGS: PoolsSettings = {
  showEq: true,
  showPd: true,
  showSessions: true,
  eqTolPct: 0.15,
  pivotBars: 5,
  showClosed: true,
  alert: false,
};

export interface PoolsContext {
  precision: number;
  tfSeconds: number;
}

export type PoolKind = "eq" | "pd" | "asia" | "london" | "ny";
export type PoolStatus = "active" | "swept" | "broken";

export interface LiquidityPool {
  id: string;
  kind: PoolKind;
  side: "high" | "low";
  label: string;
  price: number;
  startTime: number;
  endTime: number | null;   // null while active
  touches: number;
  status: PoolStatus;
  sweepTime: number | null;
  sweepExtreme: number | null;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

/**
 * Pure causal detector over candle arrays.
 * When `excludeLast` is true (Live/Replay forming bar), sweeep/break checks only finalize on closed bars,
 * while active pools extend through the current bar.
 */
export function detectLiquidityPools(
  c: Pick<Candles, "t" | "o" | "h" | "l" | "c">,
  s: PoolsSettings,
  excludeLast = false,
): LiquidityPool[] {
  const n = c.t.length;
  const closedEnd = excludeLast ? Math.max(0, n - 1) : n;
  if (closedEnd < 15) return [];

  const pools: LiquidityPool[] = [];
  const pLen = Math.max(3, Math.min(12, Math.round(s.pivotBars)));
  const tolFrac = Math.max(0.0003, Math.min(0.01, s.eqTolPct / 100));

  // 1. Causal Equal Highs (EQH) & Equal Lows (EQL)
  if (s.showEq) {
    const scanStart = Math.max(pLen, closedEnd - 450);
    const pivotHighs: { idx: number; time: number; price: number }[] = [];
    const pivotLows: { idx: number; time: number; price: number }[] = [];

    for (let i = scanStart; i < closedEnd - pLen; i++) {
      let isH = true;
      let isL = true;
      for (let j = i - pLen; j <= i + pLen; j++) {
        if (j === i) continue;
        if (c.h[j] >= c.h[i]) isH = false;
        if (c.l[j] <= c.l[i]) isL = false;
        if (!isH && !isL) break;
      }
      if (isH) pivotHighs.push({ idx: i, time: c.t[i], price: c.h[i] });
      if (isL) pivotLows.push({ idx: i, time: c.t[i], price: c.l[i] });
    }

    // Cluster equal highs (confirmed only at second pivot's confirmation bar: p2.idx + pLen)
    const usedH = new Set<number>();
    for (let a = 0; a < pivotHighs.length; a++) {
      if (usedH.has(a)) continue;
      const cluster = [pivotHighs[a]];
      for (let b = a + 1; b < pivotHighs.length; b++) {
        if (usedH.has(b)) continue;
        if (Math.abs(pivotHighs[b].price - pivotHighs[a].price) / pivotHighs[a].price <= tolFrac) {
          cluster.push(pivotHighs[b]);
          usedH.add(b);
        }
      }
      if (cluster.length >= 2) {
        usedH.add(a);
        const lastPiv = cluster[cluster.length - 1];
        const confirmIdx = lastPiv.idx + pLen;
        if (confirmIdx < closedEnd) {
          const level = cluster.reduce((m, p) => Math.max(m, p.price), -Infinity);
          pools.push({
            id: `eqh|${cluster[0].time}`,
            kind: "eq",
            side: "high",
            label: `EQH (${cluster.length}×)`,
            price: level,
            startTime: cluster[0].time,
            endTime: null,
            touches: cluster.length,
            status: "active",
            sweepTime: null,
            sweepExtreme: null,
          });
        }
      }
    }

    // Cluster equal lows
    const usedL = new Set<number>();
    for (let a = 0; a < pivotLows.length; a++) {
      if (usedL.has(a)) continue;
      const cluster = [pivotLows[a]];
      for (let b = a + 1; b < pivotLows.length; b++) {
        if (usedL.has(b)) continue;
        if (Math.abs(pivotLows[b].price - pivotLows[a].price) / pivotLows[a].price <= tolFrac) {
          cluster.push(pivotLows[b]);
          usedL.add(b);
        }
      }
      if (cluster.length >= 2) {
        usedL.add(a);
        const lastPiv = cluster[cluster.length - 1];
        const confirmIdx = lastPiv.idx + pLen;
        if (confirmIdx < closedEnd) {
          const level = cluster.reduce((m, p) => Math.min(m, p.price), Infinity);
          pools.push({
            id: `eql|${cluster[0].time}`,
            kind: "eq",
            side: "low",
            label: `EQL (${cluster.length}×)`,
            price: level,
            startTime: cluster[0].time,
            endTime: null,
            touches: cluster.length,
            status: "active",
            sweepTime: null,
            sweepExtreme: null,
          });
        }
      }
    }
  }

  // 2. Group bars by UTC day for PDH/PDL and Session H/L
  const days = new Map<number, { startIdx: number; endIdx: number }>();
  for (let i = 0; i < closedEnd; i++) {
    const day = Math.floor(c.t[i] / 86400) * 86400;
    const d = days.get(day);
    if (!d) days.set(day, { startIdx: i, endIdx: i });
    else d.endIdx = i;
  }
  const dayKeys = [...days.keys()].sort((a, b) => a - b);

  if (s.showPd && dayKeys.length >= 2) {
    // Only the latest completed day's PDH/PDL (active during today)
    const prevDay = dayKeys[dayKeys.length - 2];
    const todayDay = dayKeys[dayKeys.length - 1];
    const prevSpan = days.get(prevDay)!;
    const todaySpan = days.get(todayDay)!;
    let pdh = -Infinity, pdl = Infinity;
    for (let i = prevSpan.startIdx; i <= prevSpan.endIdx; i++) {
      if (c.h[i] > pdh) pdh = c.h[i];
      if (c.l[i] < pdl) pdl = c.l[i];
    }
    if (pdh > -Infinity) {
      pools.push({
        id: `pdh|${todayDay}`, kind: "pd", side: "high", label: "PDH",
        price: pdh, startTime: c.t[todaySpan.startIdx], endTime: null,
        touches: 1, status: "active", sweepTime: null, sweepExtreme: null,
      });
    }
    if (pdl < Infinity) {
      pools.push({
        id: `pdl|${todayDay}`, kind: "pd", side: "low", label: "PDL",
        price: pdl, startTime: c.t[todaySpan.startIdx], endTime: null,
        touches: 1, status: "active", sweepTime: null, sweepExtreme: null,
      });
    }
  }

  if (s.showSessions && dayKeys.length >= 1) {
    const todayDay = dayKeys[dayKeys.length - 1];
    const todaySpan = days.get(todayDay)!;
    const lastSec = c.t[todaySpan.endIdx] - todayDay;

    const addSession = (kind: PoolKind, name: string, s0: number, s1: number) => {
      if (lastSec < s1) return; // session not yet finished -> causal wait
      let sh = -Infinity, sl = Infinity, startT = 0;
      for (let i = todaySpan.startIdx; i <= todaySpan.endIdx; i++) {
        const sec = c.t[i] - todayDay;
        if (sec >= s0 && sec < s1) {
          if (startT === 0) startT = c.t[i];
          if (c.h[i] > sh) sh = c.h[i];
          if (c.l[i] < sl) sl = c.l[i];
        }
      }
      if (sh > -Infinity) {
        pools.push({
          id: `${kind}h|${todayDay}`, kind, side: "high", label: `${name} H`,
          price: sh, startTime: todayDay + s1, endTime: null,
          touches: 1, status: "active", sweepTime: null, sweepExtreme: null,
        });
        pools.push({
          id: `${kind}l|${todayDay}`, kind, side: "low", label: `${name} L`,
          price: sl, startTime: todayDay + s1, endTime: null,
          touches: 1, status: "active", sweepTime: null, sweepExtreme: null,
        });
      }
    };

    addSession("asia", "Asia", 0, 8 * 3600);
    addSession("london", "Lon", 8 * 3600, 13.5 * 3600);
    addSession("ny", "NY", 13.5 * 3600, 21 * 3600);
  }

  // 3. Evaluate causal Sweep & Break lifecycle for each pool from its activation bar forward
  for (const pool of pools) {
    // Find first closed bar strictly after pool formation/activation
    let startCheck = 0;
    while (startCheck < closedEnd && c.t[startCheck] < pool.startTime) startCheck++;
    if (pool.kind === "eq") {
      // For EQH/EQL, only check after confirmation window so pivots aren't swept by themselves
      startCheck = Math.min(closedEnd, startCheck + pLen * 2);
    }

    for (let i = startCheck; i < closedEnd; i++) {
      if (pool.side === "high") {
        if (c.c[i] > pool.price) {
          pool.status = "broken";
          pool.endTime = c.t[i];
          break;
        }
        if (c.h[i] > pool.price && c.c[i] <= pool.price) {
          pool.status = "swept";
          pool.endTime = c.t[i];
          pool.sweepTime = c.t[i];
          pool.sweepExtreme = c.h[i];
          break;
        }
      } else {
        if (c.c[i] < pool.price) {
          pool.status = "broken";
          pool.endTime = c.t[i];
          break;
        }
        if (c.l[i] < pool.price && c.c[i] >= pool.price) {
          pool.status = "swept";
          pool.endTime = c.t[i];
          pool.sweepTime = c.t[i];
          pool.sweepExtreme = c.l[i];
          break;
        }
      }
    }
  }

  return pools;
}

export class LiquidityPoolsLayer {
  enabled = false;
  settings: PoolsSettings = { ...DEFAULT_POOLS_SETTINGS };
  onAlert: (msg: string) => void = () => {};
  stats = { active: 0, swept: 0, broken: 0 };

  private ctx: PoolsContext | null = null;
  private allCandles: Pick<Candles, "t" | "o" | "h" | "l" | "c"> | null = null;
  private isLiveOrReplay = false;
  private pools: LiquidityPool[] = [];
  private alertedSweeps = new Set<string>();

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: PoolsPrimitive;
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
    this.prim = new PoolsPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  getActivePools(): LiquidityPool[] {
    return this.enabled ? this.pools.filter((p) => p.status === "active") : [];
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (on) this.recompute();
    else {
      this.pools = [];
      this.stats = { active: 0, swept: 0, broken: 0 };
      this.redraw();
    }
  }

  update(partial: Partial<PoolsSettings>) {
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) this.recompute();
  }

  setData(ctx: PoolsContext, all: Pick<Candles, "t" | "o" | "h" | "l" | "c">, liveOrReplay: boolean) {
    this.ctx = ctx;
    this.allCandles = all;
    this.isLiveOrReplay = liveOrReplay;
    if (this.enabled) this.recompute();
  }

  resetAlerts() { this.alertedSweeps.clear(); }

  redraw() { this.prim.requestUpdate(); }

  recompute() {
    if (!this.enabled || !this.allCandles || !this.ctx) {
      this.pools = [];
      this.stats = { active: 0, swept: 0, broken: 0 };
      this.redraw();
      return;
    }

    this.pools = detectLiquidityPools(this.allCandles, this.settings, this.isLiveOrReplay);
    let active = 0, swept = 0, broken = 0;
    for (const p of this.pools) {
      if (p.status === "active") active++;
      else if (p.status === "swept") {
        swept++;
        if (this.settings.alert && this.isLiveOrReplay && p.sweepTime && !this.alertedSweeps.has(p.id)) {
          this.alertedSweeps.add(p.id);
          // Alert only if sweep is recent (within last 3 bars)
          const lastT = this.allCandles.t[this.allCandles.t.length - 1] ?? 0;
          if (lastT - p.sweepTime <= this.ctx.tfSeconds * 3) {
            this.playChime(p.side === "low");
            this.onAlert(`Liquidity Sweep: ${p.label} @ ${p.price.toFixed(this.ctx.precision)}`);
          }
        }
      } else {
        broken++;
      }
    }
    this.stats = { active, swept, broken };
    this.redraw();
  }

  private playChime(bull: boolean) {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(bull ? 660 : 420, ac.currentTime);
      osc.frequency.exponentialRampToValueAtTime(bull ? 880 : 310, ac.currentTime + 0.14);
      gain.gain.setValueAtTime(0.05, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.24);
    } catch { /* ignore */ }
  }

  private colorFor(p: LiquidityPool): string {
    if (p.kind === "eq") return p.side === "high" ? "rgba(255, 107, 107, A)" : "rgba(47, 224, 185, A)";
    if (p.kind === "pd") return p.side === "high" ? "rgba(245, 185, 66, A)" : "rgba(88, 166, 255, A)";
    if (p.kind === "asia") return "rgba(163, 113, 247, A)";
    if (p.kind === "london") return "rgba(88, 166, 255, A)";
    return "rgba(245, 185, 66, A)";
  }

  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.ctx || !this.price || !this.allCandles || this.allCandles.t.length === 0) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const ts = this.chart.timeScale();
    const lw = Math.max(1, Math.floor(vr));
    const prec = this.ctx.precision;

    ctx.save();
    ctx.font = `600 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";

    for (const pool of this.pools) {
      if (pool.status !== "active" && !this.settings.showClosed) continue;
      const y = Math.round((this.view.pTop - pool.price) * this.view.D);
      if (y < -20 || y > bitmapSize.height + 20) continue;

      const x0Css = ts.timeToCoordinate(pool.startTime as Time);
      const xStart = x0Css !== null ? Math.max(0, Math.round((x0Css as number) * hr)) : 0;
      const x1Css = pool.endTime !== null ? ts.timeToCoordinate(pool.endTime as Time) : null;
      const xEnd = pool.status === "active"
        ? bitmapSize.width
        : x1Css !== null ? Math.min(bitmapSize.width, Math.round((x1Css as number) * hr)) : bitmapSize.width;

      if (xEnd <= xStart) continue;

      const alpha = pool.status === "active" ? "0.78" : pool.status === "swept" ? "0.38" : "0.22";
      ctx.fillStyle = this.colorFor(pool).replace("A", alpha);

      if (pool.status === "active") {
        // Crisp dashed line for active pool
        const on = Math.max(4, Math.round(6 * hr));
        const step = Math.round(on * 1.6);
        for (let x = xStart; x < xEnd; x += step) {
          ctx.fillRect(x, y, Math.min(on, xEnd - x), lw);
        }
      } else {
        // Faint dotted line for swept/broken pool
        const on = Math.max(2, Math.round(3 * hr));
        for (let x = xStart; x < xEnd; x += on * 3) {
          ctx.fillRect(x, y, Math.min(on, xEnd - x), lw);
        }
      }

      // Label at right edge for active pools
      if (pool.status === "active") {
        ctx.textAlign = "right";
        const text = `${pool.label} ${pool.price.toFixed(prec)}`;
        const lx = bitmapSize.width - Math.round(8 * hr);
        const ly = y - Math.round(7 * vr);
        ctx.lineWidth = 3 * vr;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(11,14,19,0.9)";
        ctx.strokeText(text, lx, ly);
        ctx.fillStyle = this.colorFor(pool).replace("A", "0.95");
        ctx.fillText(text, lx, ly);
      }

      // Sweep badge at the exact sweep candle
      if (pool.status === "swept" && pool.sweepTime !== null && pool.sweepExtreme !== null) {
        const sxCss = ts.timeToCoordinate(pool.sweepTime as Time);
        if (sxCss !== null) {
          const sx = Math.round((sxCss as number) * hr);
          const sy = Math.round((this.view.pTop - pool.sweepExtreme) * this.view.D);
          if (sy >= 0 && sy <= bitmapSize.height) {
            const bull = pool.side === "low";
            const offset = Math.round(13 * vr) * (bull ? 1 : -1);
            ctx.textAlign = "center";
            ctx.fillStyle = bull ? "#2fe0b9" : "#ff6b6b";
            ctx.strokeStyle = "rgba(11,14,19,0.92)";
            ctx.lineWidth = 3 * vr;
            const badge = bull ? `▲ SWP` : `▼ SWP`;
            ctx.strokeText(badge, sx, sy + offset);
            ctx.fillText(badge, sx, sy + offset);
          }
        }
      }
    }

    ctx.restore();
  }
}

class PoolsPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: LiquidityPoolsLayer) {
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

export type _PoolsLogical = Logical;
