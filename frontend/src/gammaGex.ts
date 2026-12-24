/**
 * Institutional Free Crypto Gamma & Options Intelligence ("GEX") Layer
 * powered by Deribit Public API (zero API key, direct CORS browser fetch).
 *
 * Supports BTC, ETH, and Deribit USDC-settled options (SOL, XRP, AVAX, etc.).
 * Computes all key free options/gamma metrics from a single public endpoint:
 *   1. Strike-by-strike Black-Scholes Gamma & Dealer Net GEX ($ per 1% move)
 *   2. Distinct Net Call Wall (strongest +netGex resistance) & Net Put Wall (strongest -netGex support)
 *   3. Gamma Flip / Zero-Gamma level (regime boundary: +GEX stabilizing vs -GEX volatile) + distance %
 *   4. Absolute Gamma Pin (strongest total gamma magnet near expiry)
 *   5. Max Pain (minimum option-buyer payout strike for active expiry filter)
 *   6. 24h Expected Move (±1σ implied range from ATM IV)
 *   7. Put/Call OI Ratio, ATM IV%, and Next Expiry timestamp
 *   8. Right-edge Profile (Net GEX or Call/Put OI) + clean non-overlapping HUD
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import { ui } from "./ui";

export type GexExpiryFilter = "all" | "7d" | "30d" | "nearest";
export type GexProfileMode = "gex" | "oi";

export interface GexSettings {
  expiry: GexExpiryFilter;
  profileMode: GexProfileMode;
  showProfile: boolean;
  showWalls: boolean;
  showMaxPain: boolean;
  showExpectedMove: boolean;
}

export const DEFAULT_GEX_SETTINGS: GexSettings = {
  expiry: "all",
  profileMode: "gex",
  showProfile: true,
  showWalls: true,
  showMaxPain: true,
  showExpectedMove: true,
};

export interface DeribitBookSummary {
  instrument_name: string;
  open_interest: number;
  mark_iv: number;
  underlying_price: number;
  estimated_delivery_price?: number;
}

export interface ParsedOption {
  strike: number;
  isCall: boolean;
  expiryMs: number;
  oi: number;
  iv: number;    // decimal, e.g. 0.65
  spot: number;
}

export interface GexStrikeRow {
  strike: number;
  callGex: number;
  putGex: number;
  netGex: number;
  absGex: number;
  callOi: number;
  putOi: number;
}

export interface GexSnapshot {
  base: string;
  spot: number;
  contractCount: number;
  totalNetGex: number;
  callWall: { strike: number; gex: number } | null;
  putWall: { strike: number; gex: number } | null;
  gammaPin: { strike: number; absGex: number } | null;
  gammaFlip: number | null;
  maxPain: number | null;
  atmIvPct: number | null;
  em24hHigh: number | null;
  em24hLow: number | null;
  pcOiRatio: number | null;
  nextExpiryMs: number | null;
  strikes: GexStrikeRow[];
  updatedAt: number;
}

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);
const MS_PER_YEAR = 365.25 * 86400 * 1000;
const REFRESH_MS = 60_000;

/** Extract base asset from Binance-style symbol (e.g. BTCUSDT -> BTC, ETHUSDC -> ETH). */
export function extractBaseAsset(symbol: string): string {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  for (const q of ["USDT", "USDC", "BUSD", "USD", "PERP"]) {
    if (s.endsWith(q) && s.length > q.length) return s.slice(0, -q.length);
  }
  return s;
}

/** Parse Deribit option instrument name, e.g. BTC-20DEC26-45000-C or SOL_USDC-20DEC26-150-P. */
export function parseDeribitInstrument(name: string): { base: string; expiryMs: number; strike: number; isCall: boolean } | null {
  const m = /^([A-Z0-9_]+)-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:\.\d+)?)-([CP])$/.exec(name);
  if (!m) return null;
  const rawBase = m[1];
  const base = rawBase.includes("_") ? rawBase.split("_")[0] : rawBase;
  const day = Number(m[2]);
  const mon = MONTHS[m[3]];
  const year = 2000 + Number(m[4]);
  const strike = Number(m[5]);
  if (mon === undefined || !Number.isFinite(strike) || strike <= 0) return null;
  // Deribit options expire at 08:00 UTC
  const expiryMs = Date.UTC(year, mon, day, 8, 0, 0);
  return { base, expiryMs, strike, isCall: m[6] === "C" };
}

/** Standard Black-Scholes Gamma (r = 0 for crypto options). */
export function bsGamma(spot: number, strike: number, tYears: number, iv: number): number {
  if (spot <= 0 || strike <= 0 || tYears <= 0 || iv <= 0.005) return 0;
  const sqrtT = Math.sqrt(tYears);
  const sigSqrtT = iv * sqrtT;
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * tYears) / sigSqrtT;
  const pdf = INV_SQRT_2PI * Math.exp(-0.5 * d1 * d1);
  return pdf / (spot * sigSqrtT);
}

/** Pure institutional GEX + Max Pain + Expected Move + P/C OI computation from Deribit book summaries. */
export function computeGexSnapshot(
  raw: DeribitBookSummary[],
  targetBase: string,
  expiryFilter: GexExpiryFilter,
  nowMs = Date.now(),
): GexSnapshot | null {
  const parsed: ParsedOption[] = [];
  let spotSum = 0;
  let spotCnt = 0;

  for (const item of raw) {
    const oi = Number(item.open_interest);
    const ivPct = Number(item.mark_iv);
    const spot = Number(item.underlying_price || item.estimated_delivery_price || 0);
    if (!Number.isFinite(oi) || oi <= 0 || !Number.isFinite(ivPct) || ivPct <= 1 || spot <= 0) continue;

    const info = parseDeribitInstrument(item.instrument_name);
    if (!info || info.base !== targetBase) continue;
    if (info.expiryMs <= nowMs - 3600_000) continue;

    parsed.push({
      strike: info.strike,
      isCall: info.isCall,
      expiryMs: info.expiryMs,
      oi,
      iv: ivPct / 100,
      spot,
    });
    spotSum += spot;
    spotCnt++;
  }

  if (parsed.length === 0 || spotCnt === 0) return null;
  const spot = spotSum / spotCnt;

  // Next active expiry (> nowMs)
  let nextExpiryMs: number | null = null;
  for (const o of parsed) {
    if (o.expiryMs > nowMs && (nextExpiryMs === null || o.expiryMs < nextExpiryMs)) {
      nextExpiryMs = o.expiryMs;
    }
  }

  // Apply expiry filter
  let filtered = parsed;
  if (expiryFilter === "7d") {
    const cutoff = nowMs + 7 * 86400 * 1000;
    filtered = parsed.filter((o) => o.expiryMs <= cutoff);
  } else if (expiryFilter === "30d") {
    const cutoff = nowMs + 30 * 86400 * 1000;
    filtered = parsed.filter((o) => o.expiryMs <= cutoff);
  } else if (expiryFilter === "nearest" && nextExpiryMs !== null) {
    filtered = parsed.filter((o) => o.expiryMs === nextExpiryMs);
  }
  if (filtered.length === 0) filtered = parsed;

  // Aggregate strike-level GEX & OI + find ATM IV for 24h Expected Move
  const byStrike = new Map<number, GexStrikeRow>();
  let totalNetGex = 0;
  let totalCallOi = 0;
  let totalPutOi = 0;

  // ATM IV: weighted average IV of options closest to spot with >= 12h to expiry (up to 14d)
  let atmIvNum = 0;
  let atmIvDen = 0;
  let closestDist = Infinity;
  let fallbackAtmIv = 0;

  for (const o of filtered) {
    const tYears = Math.max((o.expiryMs - nowMs) / MS_PER_YEAR, 1 / (365.25 * 24));
    const gamma = bsGamma(spot, o.strike, tYears, o.iv);
    const gexUsd = gamma * o.oi * spot * spot * 0.01;

    let row = byStrike.get(o.strike);
    if (!row) {
      row = { strike: o.strike, callGex: 0, putGex: 0, netGex: 0, absGex: 0, callOi: 0, putOi: 0 };
      byStrike.set(o.strike, row);
    }
    if (o.isCall) {
      row.callGex += gexUsd;
      row.callOi += o.oi;
      totalCallOi += o.oi;
    } else {
      row.putGex -= gexUsd;
      row.putOi += o.oi;
      totalPutOi += o.oi;
    }

    const dist = Math.abs(o.strike - spot) / spot;
    if (dist < closestDist) {
      closestDist = dist;
      fallbackAtmIv = o.iv;
    }
    const hrsToExp = (o.expiryMs - nowMs) / 3600_000;
    if (dist <= 0.04 && hrsToExp >= 8 && hrsToExp <= 24 * 14) {
      const w = o.oi / (dist + 0.005);
      atmIvNum += o.iv * w;
      atmIvDen += w;
    }
  }

  const atmIv = atmIvDen > 0 ? atmIvNum / atmIvDen : (fallbackAtmIv > 0 ? fallbackAtmIv : null);
  const atmIvPct = atmIv !== null ? atmIv * 100 : null;
  // 24h 1-sigma Expected Move = Spot * IV * sqrt(1 / 365.25)
  const emDelta = atmIv !== null ? spot * atmIv * Math.sqrt(1 / 365.25) : null;
  const em24hHigh = emDelta !== null ? spot + emDelta : null;
  const em24hLow = emDelta !== null ? spot - emDelta : null;
  const pcOiRatio = totalCallOi > 0 ? totalPutOi / totalCallOi : null;

  const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  let callWall: { strike: number; gex: number } | null = null;
  let putWall: { strike: number; gex: number } | null = null;
  let gammaPin: { strike: number; absGex: number } | null = null;

  for (const r of strikes) {
    r.netGex = r.callGex + r.putGex;
    r.absGex = r.callGex + Math.abs(r.putGex);
    totalNetGex += r.netGex;

    // Distinct Net Call Wall: strongest strictly positive Net GEX strike (never collides with Put Wall!)
    if (r.netGex > 0 && r.strike >= spot * 0.92 && r.strike <= spot * 1.45) {
      if (!callWall || r.netGex > callWall.gex) callWall = { strike: r.strike, gex: r.netGex };
    }
    // Distinct Net Put Wall: strongest strictly negative Net GEX strike (never collides with Call Wall!)
    if (r.netGex < 0 && r.strike >= spot * 0.55 && r.strike <= spot * 1.08) {
      if (!putWall || Math.abs(r.netGex) > Math.abs(putWall.gex)) putWall = { strike: r.strike, gex: r.netGex };
    }
    // Absolute Gamma Pin: highest total gamma magnitude near spot
    if (r.strike >= spot * 0.85 && r.strike <= spot * 1.15) {
      if (!gammaPin || r.absGex > gammaPin.absGex) gammaPin = { strike: r.strike, absGex: r.absGex };
    }
  }

  // Fallback if all strikes had one-sided netGex
  if (!callWall) {
    for (const r of strikes) {
      if (r.strike >= spot && r.strike <= spot * 1.45 && (!callWall || r.callGex > callWall.gex)) {
        callWall = { strike: r.strike, gex: r.callGex };
      }
    }
  }
  if (!putWall) {
    for (const r of strikes) {
      if (r.strike <= spot && r.strike >= spot * 0.55 && (!putWall || Math.abs(r.putGex) > Math.abs(putWall.gex))) {
        putWall = { strike: r.strike, gex: r.putGex };
      }
    }
  }

  // Compute Max Pain across strikes in [0.60*spot .. 1.40*spot]
  let maxPain: number | null = null;
  let minPainVal = Infinity;
  const painCandidates = strikes.filter((r) => r.strike >= spot * 0.60 && r.strike <= spot * 1.40);
  for (const cand of painCandidates) {
    const k = cand.strike;
    let pain = 0;
    for (const r of strikes) {
      if (k > r.strike && r.callOi > 0) pain += (k - r.strike) * r.callOi;
      if (k < r.strike && r.putOi > 0) pain += (r.strike - k) * r.putOi;
    }
    if (pain < minPainVal) {
      minPainVal = pain;
      maxPain = k;
    }
  }

  // Compute Gamma Flip (Zero-GEX spot price) by scanning total net GEX across [0.78*spot .. 1.22*spot]
  const totalNetAt = (testSpot: number): number => {
    let net = 0;
    for (const o of filtered) {
      const tYears = Math.max((o.expiryMs - nowMs) / MS_PER_YEAR, 1 / (365.25 * 24));
      const g = bsGamma(testSpot, o.strike, tYears, o.iv) * o.oi * testSpot * testSpot * 0.01;
      net += o.isCall ? g : -g;
    }
    return net;
  };

  let gammaFlip: number | null = null;
  const steps = 60;
  const loS = spot * 0.78;
  const hiS = spot * 1.22;
  let prevS = loS;
  let prevV = totalNetAt(prevS);
  let bestDist = Infinity;

  for (let i = 1; i <= steps; i++) {
    const curS = loS + ((hiS - loS) * i) / steps;
    const curV = totalNetAt(curS);
    if ((prevV <= 0 && curV >= 0) || (prevV >= 0 && curV <= 0)) {
      const denom = curV - prevV;
      const frac = Math.abs(denom) > 1e-9 ? -prevV / denom : 0.5;
      const cross = prevS + (curS - prevS) * Math.max(0, Math.min(1, frac));
      const dist = Math.abs(cross - spot);
      if (dist < bestDist) {
        bestDist = dist;
        gammaFlip = cross;
      }
    }
    prevS = curS;
    prevV = curV;
  }

  return {
    base: targetBase,
    spot,
    contractCount: filtered.length,
    totalNetGex,
    callWall,
    putWall,
    gammaPin,
    gammaFlip,
    maxPain,
    atmIvPct,
    em24hHigh,
    em24hLow,
    pcOiRatio,
    nextExpiryMs,
    strikes,
    updatedAt: nowMs,
  };
}

function fmtUsdCompact(v: number): string {
  const sign = v < 0 ? "-" : "+";
  const a = Math.abs(v);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(0)}K`;
  return `${sign}$${a.toFixed(0)}`;
}

function fmtExpiryShort(ms: number | null): string {
  if (ms === null) return "—";
  const d = new Date(ms);
  const diffH = Math.max(0, Math.round((ms - Date.now()) / 3600_000));
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = MONTH_NAMES[d.getUTCMonth()];
  if (diffH < 48) return `${dd} ${mm} (${diffH}s)`;
  return `${dd} ${mm} (${Math.round(diffH / 24)}g)`;
}

export class GammaGexLayer {
  enabled = false;
  settings: GexSettings = { ...DEFAULT_GEX_SETTINGS };
  statusText = "Deribit ücretsiz canlı opsiyon Gamma (GEX) haritası.";
  snapshot: GexSnapshot | null = null;

  private symbol = "BTCUSDT";
  private precision = 1;
  private rawCache: { base: string; data: DeribitBookSummary[]; ts: number } | null = null;
  private refreshTimer: number | undefined;
  private loading = false;
  private generation = 0;

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: GammaGexPrimitive;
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
    this.prim = new GammaGexPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  setSymbol(symbol: string, precision: number) {
    const changed = this.symbol !== symbol;
    this.symbol = symbol;
    this.precision = precision;
    if (changed && this.enabled) {
      this.snapshot = null;
      this.generation++;
      this.fetchAndCompute(true);
    }
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    this.clearTimer();
    if (on) {
      this.fetchAndCompute(false);
      this.refreshTimer = window.setInterval(() => {
        if (this.enabled) this.fetchAndCompute(true);
      }, REFRESH_MS);
    } else {
      this.redraw();
    }
  }

  update(partial: Partial<GexSettings>) {
    const expiryChanged = partial.expiry !== undefined && partial.expiry !== this.settings.expiry;
    this.settings = { ...this.settings, ...partial };
    if (this.enabled) {
      if (expiryChanged && this.rawCache && this.rawCache.base === extractBaseAsset(this.symbol)) {
        this.recomputeFromCache();
      } else {
        this.redraw();
      }
    }
  }

  refreshNow() {
    if (this.enabled) this.fetchAndCompute(true);
  }

  redraw() { this.prim.requestUpdate(); }

  private clearTimer() {
    if (this.refreshTimer !== undefined) {
      window.clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private recomputeFromCache() {
    if (!this.rawCache) return;
    const base = extractBaseAsset(this.symbol);
    this.snapshot = computeGexSnapshot(this.rawCache.data, base, this.settings.expiry);
    if (!this.snapshot) {
      this.statusText = `Deribit'te ${base} için aktif opsiyon kontratı bulunamadı (BTC, ETH, SOL desteklenir).`;
    } else {
      const reg = this.snapshot.totalNetGex >= 0 ? "+GEX (Sakin)" : "-GEX (Volatil)";
      const hhmm = new Date(this.snapshot.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      this.statusText = `${base} · ${this.snapshot.contractCount} kontrat · ${reg} · ${hhmm}`;
    }
    this.redraw();
  }

  private async fetchAndCompute(force: boolean) {
    const base = extractBaseAsset(this.symbol);
    if (!force && this.rawCache && this.rawCache.base === base && Date.now() - this.rawCache.ts < REFRESH_MS) {
      this.recomputeFromCache();
      return;
    }
    if (this.loading) return;
    this.loading = true;
    const gen = this.generation;
    this.statusText = `Deribit ${base} opsiyon verileri yükleniyor...`;
    this.redraw();

    try {
      const currency = (base === "BTC" || base === "ETH") ? base : "USDC";
      const url = `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json() as { result?: DeribitBookSummary[] };
      if (gen !== this.generation) return;
      const list = Array.isArray(json.result) ? json.result : [];
      this.rawCache = { base, data: list, ts: Date.now() };
      this.recomputeFromCache();
    } catch {
      if (gen === this.generation) {
        this.statusText = `Deribit bağlantısı kurulamadı. İnternet bağlantını kontrol edip Yenile'ye bas.`;
        this.redraw();
      }
    } finally {
      this.loading = false;
    }
  }

  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.enabled || !this.price || !this.snapshot) return;
    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const snap = this.snapshot;
    const prec = this.precision;
    // Left offset clears the drawing toolbar (~48px) and TradingView watermark (~60px)
    const leftSafeX = Math.round(64 * hr);

    ctx.save();

    // 1. Right-Edge Horizontal Profile (Net GEX or Call/Put OI)
    if (this.settings.showProfile && snap.strikes.length > 0) {
      const visStrikes = snap.strikes.filter((r) => r.strike >= pBot && r.strike <= pTop);
      const maxBarW = Math.min(Math.round(135 * hr), Math.round(bitmapSize.width * 0.18));
      const rightEdge = bitmapSize.width - Math.round(2 * hr);

      let minStepPx = Math.round(12 * vr);
      for (let i = 1; i < visStrikes.length; i++) {
        const dy = Math.abs((visStrikes[i].strike - visStrikes[i - 1].strike) * this.view.D);
        if (dy > 2 && dy < minStepPx) minStepPx = dy;
      }
      const barH = Math.max(Math.round(3 * vr), Math.min(Math.round(11 * vr), Math.round(minStepPx * 0.72)));

      if (this.settings.profileMode === "gex") {
        let maxAbsNet = 0;
        for (const r of visStrikes) {
          const a = Math.abs(r.netGex);
          if (a > maxAbsNet) maxAbsNet = a;
        }
        if (maxAbsNet > 0) {
          for (const r of visStrikes) {
            const y = Math.round((this.view.pTop - r.strike) * this.view.D);
            const frac = Math.abs(r.netGex) / maxAbsNet;
            const bw = Math.max(Math.round(3 * hr), Math.round(frac * maxBarW));
            const isPos = r.netGex >= 0;
            ctx.fillStyle = isPos ? "rgba(0, 230, 180, 0.34)" : "rgba(255, 77, 141, 0.36)";
            ctx.fillRect(rightEdge - bw, y - Math.floor(barH / 2), bw, barH);
            ctx.fillStyle = isPos ? "rgba(0, 230, 180, 0.88)" : "rgba(255, 77, 141, 0.88)";
            ctx.fillRect(rightEdge - bw, y - Math.floor(barH / 2), Math.max(2, Math.round(2 * hr)), barH);
          }
        }
      } else {
        // Call / Put Open Interest split bars
        let maxOi = 0;
        for (const r of visStrikes) {
          if (r.callOi > maxOi) maxOi = r.callOi;
          if (r.putOi > maxOi) maxOi = r.putOi;
        }
        if (maxOi > 0) {
          const halfH = Math.max(Math.round(2 * vr), Math.floor(barH / 2));
          for (const r of visStrikes) {
            const y = Math.round((this.view.pTop - r.strike) * this.view.D);
            if (r.callOi > 0) {
              const bw = Math.max(Math.round(2 * hr), Math.round((r.callOi / maxOi) * maxBarW));
              ctx.fillStyle = "rgba(16, 185, 129, 0.55)";
              ctx.fillRect(rightEdge - bw, y - halfH, bw, halfH);
            }
            if (r.putOi > 0) {
              const bw = Math.max(Math.round(2 * hr), Math.round((r.putOi / maxOi) * maxBarW));
              ctx.fillStyle = "rgba(244, 63, 94, 0.55)";
              ctx.fillRect(rightEdge - bw, y, bw, halfH);
            }
          }
        }
      }
    }

    // Track drawn label Ys to prevent overlapping badges on the left
    const drawnLabelYs: number[] = [];
    const drawLevel = (price: number, label: string, color: string, dash: number[], lineWidth = 1.6) => {
      const y = Math.round((this.view.pTop - price) * this.view.D);
      if (y < Math.round(10 * vr) || y > bitmapSize.height - Math.round(54 * vr)) return;

      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.round(lineWidth * vr));
      ctx.setLineDash(dash.map((d) => Math.round(d * hr)));
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(bitmapSize.width, y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = `700 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.textBaseline = "middle";
      const tw = ctx.measureText(label).width;
      const padX = Math.round(6 * hr);
      const bw = tw + padX * 2;
      const bh = Math.round(16 * vr);

      // Nudge label vertically if another level pill is right at the same Y
      let ly = y;
      for (const prevY of drawnLabelYs) {
        if (Math.abs(ly - prevY) < bh + Math.round(2 * vr)) {
          ly = prevY + bh + Math.round(2 * vr);
        }
      }
      drawnLabelYs.push(ly);

      ctx.fillStyle = "rgba(11, 14, 19, 0.90)";
      ctx.fillRect(leftSafeX, ly - bh / 2, bw, bh);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.round(1.1 * vr));
      ctx.strokeRect(leftSafeX, ly - bh / 2, bw, bh);

      ctx.textAlign = "left";
      ctx.fillStyle = color;
      ctx.fillText(label, leftSafeX + padX, ly + Math.round(0.5 * vr));
    };

    // 2. 24h Expected Move (±1σ) subtle envelope lines
    if (this.settings.showExpectedMove && snap.em24hHigh !== null && snap.em24hLow !== null) {
      drawLevel(snap.em24hHigh, `+1σ EM (24s) ${snap.em24hHigh.toFixed(prec)}`, "rgba(148, 163, 184, 0.78)", [2, 4], 1.1);
      drawLevel(snap.em24hLow, `-1σ EM (24s) ${snap.em24hLow.toFixed(prec)}`, "rgba(148, 163, 184, 0.78)", [2, 4], 1.1);
    }

    // 3. Max Pain level
    if (this.settings.showMaxPain && snap.maxPain !== null) {
      drawLevel(snap.maxPain, `MAX PAIN ${snap.maxPain.toFixed(prec)}`, "#c084fc", [3, 4], 1.3);
    }

    // 4. Key Gamma Walls, Pin & Flip
    if (this.settings.showWalls) {
      if (snap.callWall) {
        const isPin = snap.gammaPin && snap.gammaPin.strike === snap.callWall.strike;
        drawLevel(
          snap.callWall.strike,
          `CALL WALL ${snap.callWall.strike.toFixed(prec)} (${fmtUsdCompact(snap.callWall.gex)})${isPin ? " · PIN" : ""}`,
          "#00e6b4",
          [6, 4],
          1.7,
        );
      }
      if (snap.putWall) {
        const isPin = snap.gammaPin && snap.gammaPin.strike === snap.putWall.strike;
        drawLevel(
          snap.putWall.strike,
          `PUT WALL ${snap.putWall.strike.toFixed(prec)} (${fmtUsdCompact(snap.putWall.gex)})${isPin ? " · PIN" : ""}`,
          "#ff4d8d",
          [6, 4],
          1.7,
        );
      }
      if (
        snap.gammaPin &&
        (!snap.callWall || snap.gammaPin.strike !== snap.callWall.strike) &&
        (!snap.putWall || snap.gammaPin.strike !== snap.putWall.strike)
      ) {
        drawLevel(snap.gammaPin.strike, `GAMMA PIN ${snap.gammaPin.strike.toFixed(prec)}`, "#38bdf8", [4, 4], 1.3);
      }
      if (snap.gammaFlip !== null) {
        const distPct = ((snap.gammaFlip - snap.spot) / snap.spot) * 100;
        const distStr = `${distPct >= 0 ? "+" : ""}${distPct.toFixed(1)}%`;
        drawLevel(snap.gammaFlip, `GAMMA FLIP ${snap.gammaFlip.toFixed(prec)} (${distStr})`, "#fbbf24", [], 1.8);
      }
    }

    // 5. Clean Bottom-Left Institutional GEX HUD (offset past TradingView watermark)
    const isPosRegime = snap.totalNetGex >= 0;
    const regColor = isPosRegime ? "#00e6b4" : "#ff4d8d";
    const regLabel = isPosRegime ? "+GEX SAKİN (Mean-Revert)" : "-GEX VOLATİL (Trend/Kırılım)";
    const ivStr = snap.atmIvPct !== null ? `ATM IV ${snap.atmIvPct.toFixed(0)}%` : "IV —";
    const pcStr = snap.pcOiRatio !== null ? `P/C ${snap.pcOiRatio.toFixed(2)}` : "P/C —";
    const line1 = `DERIBIT GEX · ${snap.base}  |  ${regLabel} (${fmtUsdCompact(snap.totalNetGex)})  ·  ${ivStr}  ·  ${pcStr}`;

    const flipStr = snap.gammaFlip !== null ? snap.gammaFlip.toFixed(prec) : "—";
    const cwStr = snap.callWall ? snap.callWall.strike.toFixed(prec) : "—";
    const pwStr = snap.putWall ? snap.putWall.strike.toFixed(prec) : "—";
    const mpStr = snap.maxPain !== null ? snap.maxPain.toFixed(prec) : "—";
    const line2 = `Flip: ${flipStr}  ·  Call Wall: ${cwStr}  ·  Put Wall: ${pwStr}  ·  Max Pain: ${mpStr}`;

    const emStr = snap.em24hLow !== null && snap.em24hHigh !== null
      ? `24s ±1σ: ${snap.em24hLow.toFixed(prec)}–${snap.em24hHigh.toFixed(prec)}`
      : "24s ±1σ: —";
    const line3 = `${emStr}  ·  Sonraki Vade: ${fmtExpiryShort(snap.nextExpiryMs)}  ·  ${snap.contractCount} kontrat`;

    const padX = Math.round(10 * hr);
    const padY = Math.round(6 * vr);
    ctx.font = `700 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w1 = ctx.measureText(line1).width;
    ctx.font = `500 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w2 = Math.max(ctx.measureText(line2).width, ctx.measureText(line3).width);

    const boxW = Math.min(bitmapSize.width - leftSafeX - Math.round(12 * hr), Math.max(w1, w2) + padX * 2);
    const boxH = Math.round(48 * vr);
    const bx = leftSafeX;
    const by = bitmapSize.height - boxH - Math.round(10 * vr);

    ctx.fillStyle = "rgba(11, 14, 19, 0.90)";
    ctx.strokeStyle = regColor;
    ctx.lineWidth = Math.max(1.2, Math.round(1.3 * vr));
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, Math.round(6 * vr));
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = regColor;
    ctx.font = `700 ${Math.round(9.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(line1, bx + padX, by + padY + Math.round(4 * vr));

    ctx.fillStyle = "#e2e8f0";
    ctx.font = `500 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(line2, bx + padX, by + Math.round(boxH * 0.52));

    ctx.fillStyle = "#94a3b8";
    ctx.font = `500 ${Math.round(8.5 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(line3, bx + padX, by + boxH - padY - Math.round(3 * vr));

    ctx.restore();
  }
}

class GammaGexPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: GammaGexLayer) {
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

export type _GammaGexLogical = Logical;
