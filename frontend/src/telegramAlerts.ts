/**
 * Reliable Telegram Alert Manager ("TG") + On-Chart Custom Price Alarm Renderer.
 *
 * Strictly sends alerts in LIVE mode only (never fires in History or Replay).
 * Routes through local FastAPI `/api/telegram` proxy (zero CORS issues) with direct fallback.
 * Stores credentials & custom price alarms safely in browser `localStorage` (never in URL).
 * Supports user-selectable alerts:
 *   1. GEX Level Touch (individually selectable: Call Wall, Put Wall, Gamma Flip, Max Pain, ±1σ EM)
 *   2. Trapped Stacked Imbalance (Trap+) new closed-bar event
 *   3. ABS Big Trade (Abs+) new closed-bar event
 *   4. Custom Price Alarms (per symbol: Above ▲ / Below ▼ / Touch ◆) drawn directly on chart
 */
import {
  LineSeries,
  type IChartApi, type IPrimitivePaneView, type ISeriesApi, type ISeriesPrimitive,
  type Logical, type SeriesType, type Time,
} from "lightweight-charts";
import type { BitmapCoordinatesRenderingScope, CanvasRenderingTarget2D } from "fancy-canvas";
import type { GexSnapshot } from "./gammaGex";
import type { TrappedImbZone } from "./trappedImb";
import type { AbsBigTradeEvent } from "./absBigTrade";
import { fmtUsd } from "./bigPrints";
import { ui } from "./ui";
import { apiUrl } from "./backend";

export type PriceAlarmDir = "above" | "below" | "touch";

export interface CustomPriceAlarm {
  id: string;
  symbol: string;
  price: number;
  dir: PriceAlarmDir;
  note: string;
  active: boolean;
}

export interface TelegramConfig {
  enabled: boolean;
  token: string;
  chatId: string;
  cooldownMin: number;
  // User-selectable alert switches
  alertGex: boolean;
  gexCallWall: boolean;
  gexPutWall: boolean;
  gexFlip: boolean;
  gexMaxPain: boolean;
  gexEm: boolean;
  gexTolPct: number;     // proximity tolerance % (default 0.12%)
  alertTrap: boolean;
  alertAbs: boolean;
  alertPrice: boolean;
}

export const DEFAULT_TG_CONFIG: TelegramConfig = {
  enabled: false,
  token: "",
  chatId: "",
  cooldownMin: 5,
  alertGex: true,
  gexCallWall: true,
  gexPutWall: true,
  gexFlip: true,
  gexMaxPain: false,
  gexEm: false,
  gexTolPct: 0.12,
  alertTrap: true,
  alertAbs: true,
  alertPrice: true,
};

const STORAGE_CFG_KEY = "strix_tg_config_v1";
const STORAGE_ALARMS_KEY = "strix_tg_alarms_v1";

interface View { w: number; h: number; hr: number; vr: number; pTop: number; D: number }

export function loadTgConfig(): TelegramConfig {
  try {
    const raw = localStorage.getItem(STORAGE_CFG_KEY);
    if (!raw) return { ...DEFAULT_TG_CONFIG };
    return { ...DEFAULT_TG_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_TG_CONFIG };
  }
}

export function saveTgConfig(cfg: TelegramConfig) {
  try { localStorage.setItem(STORAGE_CFG_KEY, JSON.stringify(cfg)); } catch { /* ignore */ }
}

export function loadPriceAlarms(): CustomPriceAlarm[] {
  try {
    const raw = localStorage.getItem(STORAGE_ALARMS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function savePriceAlarms(alarms: CustomPriceAlarm[]) {
  try { localStorage.setItem(STORAGE_ALARMS_KEY, JSON.stringify(alarms)); } catch { /* ignore */ }
}

/** Send a message via local StrixCharts FastAPI proxy (zero CORS), with direct fallback. */
export async function sendTelegramMessage(token: string, chatId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const t = token.replace(/\s+/g, "").replace(/^bot/i, "");
  const c = chatId.replace(/\s+/g, "");
  if (!t || !c) return { ok: false, error: "Bot Token ve Chat ID girilmelidir." };

  let proxyErr = "";
  try {
    const resp = await fetch(apiUrl("/api/telegram"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, chat_id: c, text }),
    });
    if (resp.status !== 404) {
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) return { ok: true };
      proxyErr = data.detail || data.description || `HTTP ${resp.status}`;
      // If Telegram itself rejected credentials/chat (400), return immediately
      if (resp.status === 400) return { ok: false, error: proxyErr };
    }
  } catch (e) {
    proxyErr = e instanceof Error ? e.message : String(e);
  }

  // Direct fallback (keep literal ':' in bot<token>)
  try {
    const direct = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: c, text, disable_web_page_preview: true }),
    });
    const data = await direct.json().catch(() => ({}));
    if (direct.ok && data.ok) return { ok: true };
    let desc = String(data.description || `HTTP ${direct.status}`);
    if (/chat not found|bot can't initiate/i.test(desc)) desc += " (Botuna /start yazmalısın)";
    return { ok: false, error: desc };
  } catch (e) {
    const msg = proxyErr || (e instanceof Error ? e.message : String(e));
    return { ok: false, error: `Bağlantı hatası: ${msg}` };
  }
}

export class TelegramAlertLayer {
  config: TelegramConfig = loadTgConfig();
  alarms: CustomPriceAlarm[] = loadPriceAlarms();
  lastStatus = "Live modda seçtiğin seviyeler ve sinyaller için Telegram bildirimi gönderir.";
  onAlarmsChange: () => void = () => {};

  private symbol = "BTCUSDT";
  private tf = "5m";
  private precision = 1;
  private isLive = false;
  private lastPrice: number | null = null;
  private cooldowns = new Map<string, number>();

  private host: ISeriesApi<SeriesType, Time>;
  private price: ISeriesApi<SeriesType, Time> | null = null;
  private prim: TelegramAlarmPrimitive;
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
    this.prim = new TelegramAlarmPrimitive(this);
    this.host.attachPrimitive(this.prim);
  }

  setPriceSeries(s: ISeriesApi<SeriesType, Time>) { this.price = s; }

  setContext(symbol: string, tf: string, precision: number) {
    if (this.symbol !== symbol) this.lastPrice = null;
    this.symbol = symbol;
    this.tf = tf;
    this.precision = precision;
    this.redraw();
  }

  setLive(live: boolean) {
    this.isLive = live;
    if (!live) this.lastPrice = null;
  }

  updateConfig(partial: Partial<TelegramConfig>) {
    this.config = { ...this.config, ...partial };
    saveTgConfig(this.config);
    this.redraw();
  }

  addPriceAlarm(price: number, dir: PriceAlarmDir, note = "") {
    if (!Number.isFinite(price) || price <= 0) return;
    this.alarms.push({
      id: `pa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: this.symbol,
      price,
      dir,
      note: note.trim(),
      active: true,
    });
    savePriceAlarms(this.alarms);
    this.onAlarmsChange();
    this.redraw();
  }

  removePriceAlarm(id: string) {
    this.alarms = this.alarms.filter((a) => a.id !== id);
    savePriceAlarms(this.alarms);
    this.onAlarmsChange();
    this.redraw();
  }

  getSymbolAlarms(): CustomPriceAlarm[] {
    return this.alarms.filter((a) => a.symbol === this.symbol);
  }

  redraw() { this.prim.requestUpdate(); }

  private canSend(key: string): boolean {
    if (!this.isLive || !this.config.enabled) return false;
    if (!this.config.token.trim() || !this.config.chatId.trim()) return false;
    const now = Date.now();
    const cdMs = Math.max(1, this.config.cooldownMin) * 60_000;
    const prev = this.cooldowns.get(key) ?? 0;
    if (now - prev < cdMs) return false;
    this.cooldowns.set(key, now);
    return true;
  }

  private async dispatch(key: string, text: string) {
    if (!this.canSend(key)) return;
    const res = await sendTelegramMessage(this.config.token, this.config.chatId, text);
    const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    this.lastStatus = res.ok
      ? `Gönderildi (${hhmm}) · ${this.symbol}`
      : `Hata (${hhmm}): ${res.error}`;
  }

  async sendTest(): Promise<{ ok: boolean; error?: string }> {
    const msg = `✅ StrixCharts Telegram Bağlantısı Başarılı!\nParite: ${this.symbol} (${this.tf})\nSeçili uyarılar Live modda aktif olarak iletilecektir.`;
    const res = await sendTelegramMessage(this.config.token, this.config.chatId, msg);
    const hhmm = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    this.lastStatus = res.ok ? `Test mesajı gönderildi (${hhmm})` : `Test hatası: ${res.error}`;
    return res;
  }

  /** Called on every Live price tick to check Custom Price Alarms & GEX Level Touches. */
  onLivePrice(currentPrice: number, gex: GexSnapshot | null) {
    if (!this.isLive || !Number.isFinite(currentPrice) || currentPrice <= 0) return;
    const prev = this.lastPrice;
    this.lastPrice = currentPrice;
    if (!this.config.enabled) return;

    const prec = this.precision;

    // 1. Custom Price Alarms
    if (this.config.alertPrice) {
      let changed = false;
      for (const a of this.alarms) {
        if (!a.active || a.symbol !== this.symbol) continue;
        const tol = a.price * 0.0005;
        let hit = false;
        if (a.dir === "above") {
          hit = prev !== null ? (prev < a.price && currentPrice >= a.price) : currentPrice >= a.price;
        } else if (a.dir === "below") {
          hit = prev !== null ? (prev > a.price && currentPrice <= a.price) : currentPrice <= a.price;
        } else {
          hit = Math.abs(currentPrice - a.price) <= tol ||
            (prev !== null && ((prev < a.price && currentPrice >= a.price) || (prev > a.price && currentPrice <= a.price)));
        }
        if (hit) {
          a.active = false;
          changed = true;
          const dirLabel = a.dir === "above" ? "Üstüne Çıktı ▲" : a.dir === "below" ? "Altına İndi ▼" : "Temas Etti ◆";
          const noteLine = a.note ? `\nNot: ${a.note}` : "";
          const text = `🔔 ${this.symbol} (${this.tf}) · ÖZEL FİYAT ALARMI\nHedef Seviye: ${a.price.toFixed(prec)} (${dirLabel})\nAnlık Fiyat: ${currentPrice.toFixed(prec)}${noteLine}`;
          this.dispatch(`price|${a.id}`, text);
        }
      }
      if (changed) {
        savePriceAlarms(this.alarms);
        this.onAlarmsChange();
        this.redraw();
      }
    }

    // 2. GEX Level Touch Alerts (only if GEX snapshot matches current symbol)
    if (this.config.alertGex && gex) {
      const tolFrac = Math.max(0.02, Math.min(1.5, this.config.gexTolPct)) / 100;
      const regime = gex.totalNetGex >= 0 ? "+GEX SAKİN (Mean-Revert)" : "-GEX VOLATİL (Trend/Kırılım)";
      const flipInfo = gex.gammaFlip !== null ? `Flip: ${gex.gammaFlip.toFixed(prec)}` : "";

      const checkLevel = (enabled: boolean, key: string, name: string, level: number | null, tip: string) => {
        if (!enabled || level === null || level <= 0) return;
        const distFrac = Math.abs(currentPrice - level) / level;
        if (distFrac <= tolFrac) {
          const text = `🟣 ${this.symbol} (${this.tf}) · GEX ${name} TEMASI\nFiyat: ${currentPrice.toFixed(prec)} | ${name}: ${level.toFixed(prec)}\nRejim: ${regime}${flipInfo ? ` | ${flipInfo}` : ""}\nÖneri: ${tip}`;
          this.dispatch(`gex|${this.symbol}|${key}|${level.toFixed(prec)}`, text);
        }
      };

      checkLevel(
        this.config.gexCallWall, "cw", "CALL WALL (Tavan)", gex.callWall?.strike ?? null,
        "Direnç/tavan duvarına ulaşıldı. Üst fitilde ★ ABS ▼ veya kırmızı Big Print onayı bekle.",
      );
      checkLevel(
        this.config.gexPutWall, "pw", "PUT WALL (Taban)", gex.putWall?.strike ?? null,
        "Destek/taban duvarına ulaşıldı. Alt fitilde ★ ABS ▲ veya yeşil Big Print onayı bekle.",
      );
      checkLevel(
        this.config.gexFlip, "flip", "GAMMA FLIP (Eşik)", gex.gammaFlip,
        "Rejim eşiğine temas edildi. Gövde kapanışı ve Big Print yönüne göre kırılım/red takip et.",
      );
      checkLevel(
        this.config.gexMaxPain, "mp", "MAX PAIN", gex.maxPain,
        "Vade mıknatıs seviyesine ulaşıldı. Vade kapanışına yakınsa yatay sıkışma olabilir.",
      );
      checkLevel(
        this.config.gexEm, "emh", "+1σ BEKLENEN ÜST SINIR", gex.em24hHigh,
        "24 saatlik istatistiksel üst sınıra ulaşıldı. Kâr alımı veya tepki dönüşü kontrol et.",
      );
      checkLevel(
        this.config.gexEm, "eml", "-1σ BEKLENEN ALT SINIR", gex.em24hLow,
        "24 saatlik istatistiksel alt sınıra ulaşıldı. Tepki alımı veya ★ ABS ▲ ara.",
      );
    }
  }

  /** Called when TrappedImbLayer detects a new closed-bar Trapped Stacked Imbalance in Live mode. */
  notifyTrap(z: TrappedImbZone) {
    if (!this.config.alertTrap) return;
    const prec = this.precision;
    const dirText = z.dir === "bull"
      ? "BOĞA TUZAĞI ▲ (Agresif Satıcılar Tuzağa Düştü)"
      : "AYI TUZAĞI ▼ (Agresif Alıcılar Tuzağa Düştü)";
    const text = `⚡ ${this.symbol} (${this.tf}) · TRAPPED STACKED IMBALANCE (${z.grade})\nYön: ${dirText}\nBölge: ${z.low.toFixed(prec)} – ${z.high.toFixed(prec)} (${z.rows} satır)\nKapanış: ${z.closePrice.toFixed(prec)} | Hacim Payı: %${z.volSharePct.toFixed(0)}`;
    this.dispatch(`trap|${this.symbol}|${z.id}`, text);
  }

  /** Called when AbsBigTradeLayer detects a new closed-bar ABS Big Trade in Live mode. */
  notifyAbs(ev: AbsBigTradeEvent) {
    if (!this.config.alertAbs) return;
    const prec = this.precision;
    const dirText = ev.dir === "bull"
      ? "BOĞA EMİLİMİ ▲ (Alt Fitil POC Sıkışması)"
      : "AYI EMİLİMİ ▼ (Üst Fitil POC Sıkışması)";
    const aggr = ev.printSide === "sell" ? "Satış" : "Alış";
    const text = `★ ${this.symbol} (${this.tf}) · ABS BIG TRADE (${ev.grade})\nYön: ${dirText}\nEmilen Big Print: ${fmtUsd(ev.printUsd)} (${aggr})\nPOC: ${ev.pocPrice.toFixed(prec)} | Kapanış: ${ev.closePrice.toFixed(prec)}\nFitil Ucu (Stop Ref): ${ev.extremePrice.toFixed(prec)}`;
    this.dispatch(`abs|${this.symbol}|${ev.id}`, text);
  }

  /** Draw active Custom Price Alarms on the chart canvas. */
  draw(scope: BitmapCoordinatesRenderingScope) {
    if (!this.price) return;
    const symAlarms = this.alarms.filter((a) => a.active && a.symbol === this.symbol);
    if (symAlarms.length === 0) return;

    const { context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr } = scope;
    const hCss = bitmapSize.height / vr;
    const pTop = this.price.coordinateToPrice(0) as number | null;
    const pBot = this.price.coordinateToPrice(hCss) as number | null;
    if (pTop === null || pBot === null || pTop <= pBot) return;

    this.view = { w: bitmapSize.width, h: bitmapSize.height, hr, vr, pTop, D: bitmapSize.height / (pTop - pBot) };
    const prec = this.precision;

    ctx.save();
    ctx.font = `700 ${Math.round(9 * vr * ui.ts)}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "middle";

    for (const a of symAlarms) {
      const y = Math.round((this.view.pTop - a.price) * this.view.D);
      if (y < 6 || y > bitmapSize.height - 6) continue;

      const color = "#38bdf8";
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.2, Math.round(1.3 * vr));
      ctx.setLineDash([Math.round(4 * hr), Math.round(4 * hr)]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(bitmapSize.width, y);
      ctx.stroke();
      ctx.setLineDash([]);

      const sym = a.dir === "above" ? "▲" : a.dir === "below" ? "▼" : "◆";
      const label = `TG ALARM ${a.price.toFixed(prec)} ${sym}${a.note ? ` · ${a.note}` : ""}`;
      const tw = ctx.measureText(label).width;
      const padX = Math.round(6 * hr);
      const bw = tw + padX * 2;
      const bh = Math.round(15 * vr);
      const bx = bitmapSize.width - bw - Math.round(12 * hr);

      ctx.fillStyle = "rgba(11, 14, 19, 0.90)";
      ctx.fillRect(bx, y - bh / 2, bw, bh);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.round(1.1 * vr));
      ctx.strokeRect(bx, y - bh / 2, bw, bh);

      ctx.textAlign = "right";
      ctx.fillStyle = color;
      ctx.fillText(label, bx + bw - padX, y + Math.round(0.5 * vr));
    }

    ctx.restore();
  }
}

class TelegramAlarmPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdateFn: (() => void) | null = null;
  private views: IPrimitivePaneView[];

  constructor(layer: TelegramAlertLayer) {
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

export type _TelegramLogical = Logical;
