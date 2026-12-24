import { masFromUrl, masToUrl, type MaSpec } from "./ma";
import { HVN_PERIODS, type HvnPeriod } from "./hvn";
/**
 * The current view lives in the page URL so a reload (or a bookmark) restores it exactly:
 *   ?symbol=BTCUSDT&start=2025-10-10&end=2025-10-10&tf=1m&panes=vol,delta,cvd&cvd=none&fp=1&row=auto&imb=3&from=...&to=...
 * from/to are the visible time window in UTC seconds.
 */
export interface ViewState {
  symbol: string;
  start: string;
  end: string;
  tf: string;
  panes: string[];      // visible indicator panes, top to bottom
  cvd: "none" | "day";  // CVD anchor
  fp: boolean;          // footprint on/off
  row: string;          // footprint row size: "auto" or a price step
  imb: number;          // imbalance ratio (3 = 300%)
  bub: boolean;         // big trade bubbles on/off
  bf: "auto" | "manual";
  bs: "low" | "medium" | "strong";
  bmin: number;
  bmax: number | null;
  btxt: boolean;
  vw: boolean;          // VWAP on/off
  vwm: "session" | "rolling";
  vwn: number;
  vwu: "m" | "h" | "d";
  vwb: number[];        // enabled standard deviation bands
  pf: boolean;          // profiles on/off
  pt: "vol" | "ba" | "delta" | "dv";
  pp: string[];         // periods: day, vis
  pva: number;          // value area %
  prow: string;         // "auto" or a row size
  pnp: boolean;         // extend untested POCs
  pc: [number, number][]; // custom profile ranges (UTC seconds)
  hvn: boolean;         // HVN profile on/off
  hvnp: HvnPeriod;      // HVN period
  hvnt: number;         // HVN threshold %
  hvns: number;         // HVN smoothing passes
  hvnr: number;         // HVN min cluster rows
  hvng: number;         // HVN gap tolerance
  hvngr: number;        // HVN touch grace bars
  hvnm: number;         // HVN max periods
  hvnpoc: boolean;      // HVN show cluster POC
  hvnh: boolean;        // HVN show period histogram
  hvnc: boolean;        // HVN show closed zones
  hvna: boolean;        // HVN alert on touch
  simb: boolean;        // Stacked Imbalance on/off
  imbr: number;         // Stacked Imbalance ratio
  imbs: number;         // Stacked Imbalance min stack
  imbl: number;         // Stacked Imbalance lookback
  imbg: number;         // Stacked Imbalance grace
  imbc: boolean;        // Stacked Imbalance show closed
  imba: boolean;        // Stacked Imbalance alert
  sig: boolean;         // Reversal signals on/off
  siga: boolean;        // Absorption on/off
  sigd: boolean;        // Divergence on/off
  sigv: number;         // Volume mult
  sigp: number;         // Min delta %
  siglb: number;        // Div lookback
  sigl: boolean;        // Show labels
  bias: boolean;        // Daily Bias on/off
  biasl: boolean;       // Show HTF levels
  biash: boolean;       // Show Bias HUD
  biasm: number;        // Max targets
  strat: boolean;       // Orderflow Assistant on/off
  strabs: boolean;      // Footprint Absorption
  strexh: boolean;      // Footprint Exhaustion
  strflp: boolean;      // Momentum Flip
  strloc: boolean;      // Strict location filter
  strmrk: boolean;      // Show markers
  strh: boolean;        // Show Assistant HUD
  stral: boolean;       // Alert on Momentum Flip
  pools: boolean;       // Liquidity Pools on/off
  plseq: boolean;       // EQH/EQL
  plspd: boolean;       // PDH/PDL
  plsss: boolean;       // Session H/L
  plstol: number;       // EQ tolerance %
  plspiv: number;       // Pivot bars
  plscl: boolean;       // Show closed pools
  plsal: boolean;       // Alert on sweep
  bpr: boolean;         // ATAS Big Prints on/off
  bprusd: number;       // Min USD
  bprms: number;        // Merge window ms
  bprlbl: boolean;      // Show labels
  bprmode: "usd" | "vol";// Label format
  bprabs: boolean;      // Highlight Wick POC + Big Print squeeze
  pimb: boolean;        // Institutional Imb+ on/off
  pimbr: number;        // Ratio
  pimbs: number;        // Min stack
  pimbv: number;        // Min row vol mult
  pimbt: boolean;       // Show trapped
  pimbc: boolean;       // Show closed
  ict: boolean;         // ICT FVG & IFVG on/off
  ictgap: number;       // Min gap ATR mult
  ictfvg: boolean;      // Show active FVG
  ictifvg: boolean;     // Show IFVG
  ictret: boolean;      // Show retest signals
  ictcl: boolean;       // Show closed zones
  ictsnd: boolean;      // Sound alerts
  sr: boolean;          // Support & Resistance on/off
  srlen: number;        // Pivot length
  srmin: number;        // Min touches
  srmax: number;        // Max zones
  srflip: boolean;      // Show S/R flips
  gex: boolean;         // Deribit GEX on/off
  gexexp: "all" | "7d" | "30d" | "nearest";
  gexprof: boolean;     // Show right-side GEX profile
  gexwalls: boolean;    // Show Call/Put walls & Flip
  gexpmode: "gex" | "oi";
  gexmp: boolean;       // Show Max Pain
  gexem: boolean;       // Show 24h Expected Move
  trap: boolean;        // Trap+ on/off
  trapr: number;
  traps: number;
  trapv: number;
  trapa: boolean;
  trapc: boolean;
  abs: boolean;         // Abs+ on/off
  absusd: number;
  absms: number;
  absa: boolean;
  absl: boolean;
  absc: boolean;
  rp?: number;          // replay start (UTC seconds); undefined = no replay
  rs: number;           // replay speed
  live: boolean;        // live mode
  ld: number;           // live: days of history before today
  lfh: number | null;   // live: hours to fill with single trades (null = the whole gap)
  dom: boolean;         // order book ladder shown (live mode)
  dg?: number;          // ladder price grouping (undefined = the symbol's default)
  dw: number;           // ladder: seconds of the Sells / Buys columns
  mao: boolean;         // moving averages shown
  hm: boolean;          // liquidity heatmap shown (live mode)
  hlc: number;          // heatmap liquidity contrast 0-100
  htc: number;          // heatmap top contrast 0-100
  ma?: MaSpec[];        // the 4 moving averages (on/off, type, period, colour)
  from?: number;
  to?: number;
}

export function readUrl(): Partial<ViewState> {
  const p = new URLSearchParams(location.search);
  const num = (k: string) => {
    const v = Number(p.get(k));
    return p.has(k) && Number.isFinite(v) ? v : undefined;
  };
  const out: Partial<ViewState> = {};
  for (const k of ["symbol", "start", "end", "tf"] as const) {
    const v = p.get(k);
    if (v) out[k] = v;
  }
  if (p.has("panes")) out.panes = (p.get("panes") ?? "").split(",").filter(Boolean);
  const cvd = p.get("cvd");
  if (cvd === "none" || cvd === "day") out.cvd = cvd;
  if (p.has("fp")) out.fp = p.get("fp") === "1";
  const row = p.get("row");
  if (row && (row === "auto" || Number(row) > 0)) out.row = row;
  const imb = num("imb");
  if (imb && imb > 1) out.imb = imb;
  if (p.has("bub")) out.bub = p.get("bub") === "1";
  const bf = p.get("bf");
  if (bf === "auto" || bf === "manual") out.bf = bf;
  const bs = p.get("bs");
  if (bs === "low" || bs === "medium" || bs === "strong") out.bs = bs;
  const bmin = num("bmin");
  if (bmin !== undefined && bmin >= 0) out.bmin = bmin;
  if (p.has("bmax")) { const v = num("bmax"); out.bmax = v !== undefined && v > 0 ? v : null; }
  if (p.has("btxt")) out.btxt = p.get("btxt") === "1";
  if (p.has("vw")) out.vw = p.get("vw") === "1";
  const vwm = p.get("vwm");
  if (vwm === "session" || vwm === "rolling") out.vwm = vwm;
  const vwn = num("vwn");
  if (vwn !== undefined && vwn > 0) out.vwn = vwn;
  const vwu = p.get("vwu");
  if (vwu === "m" || vwu === "h" || vwu === "d") out.vwu = vwu;
  if (p.has("vwb")) out.vwb = (p.get("vwb") ?? "").split("").map(Number).filter((k) => k >= 1 && k <= 3);
  if (p.has("pf")) out.pf = p.get("pf") === "1";
  const pt = p.get("pt");
  if (pt === "vol" || pt === "ba" || pt === "delta" || pt === "dv") out.pt = pt;
  if (p.has("pp")) out.pp = (p.get("pp") ?? "").split(".").filter((x) => x === "day" || x === "vis");
  const pva = num("pva");
  if (pva !== undefined && pva >= 30 && pva <= 99) out.pva = pva;
  const prow = p.get("prow");
  if (prow && (prow === "auto" || Number(prow) > 0)) out.prow = prow;
  if (p.has("pnp")) out.pnp = p.get("pnp") === "1";
  if (p.has("pc")) {
    out.pc = (p.get("pc") ?? "").split(".").map((r) => r.split("-").map(Number) as [number, number])
      .filter((r) => r.length === 2 && r[1] > r[0] && r[0] > 0);
  }
  if (p.has("hvn")) out.hvn = p.get("hvn") === "1";
  const hvnp = p.get("hvnp");
  if (hvnp && (HVN_PERIODS as string[]).includes(hvnp)) out.hvnp = hvnp as HvnPeriod;
  const hvnt = num("hvnt");
  if (hvnt !== undefined && hvnt >= 20 && hvnt <= 98) out.hvnt = Math.round(hvnt);
  const hvns = num("hvns");
  if (hvns !== undefined && hvns >= 0 && hvns <= 5) out.hvns = Math.round(hvns);
  const hvnr = num("hvnr");
  if (hvnr !== undefined && hvnr >= 1 && hvnr <= 20) out.hvnr = Math.round(hvnr);
  const hvng = num("hvng");
  if (hvng !== undefined && hvng >= 0 && hvng <= 5) out.hvng = Math.round(hvng);
  const hvngr = num("hvngr");
  if (hvngr !== undefined && hvngr >= 0 && hvngr <= 20) out.hvngr = Math.round(hvngr);
  const hvnm = num("hvnm");
  if (hvnm !== undefined && hvnm >= 5 && hvnm <= 200) out.hvnm = Math.round(hvnm);
  if (p.has("hvnpoc")) out.hvnpoc = p.get("hvnpoc") === "1";
  if (p.has("hvnh")) out.hvnh = p.get("hvnh") === "1";
  if (p.has("hvnc")) out.hvnc = p.get("hvnc") === "1";
  if (p.has("hvna")) out.hvna = p.get("hvna") === "1";
  if (p.has("simb")) out.simb = p.get("simb") === "1";
  const imbr = num("imbr");
  if (imbr !== undefined && imbr > 1) out.imbr = imbr;
  const imbs = num("imbs");
  if (imbs !== undefined && imbs >= 2 && imbs <= 6) out.imbs = Math.round(imbs);
  const imbl = num("imbl");
  if (imbl !== undefined && imbl >= 20 && imbl <= 1000) out.imbl = Math.round(imbl);
  const imbg = num("imbg");
  if (imbg !== undefined && imbg >= 0 && imbg <= 20) out.imbg = Math.round(imbg);
  if (p.has("imbc")) out.imbc = p.get("imbc") === "1";
  if (p.has("imba")) out.imba = p.get("imba") === "1";
  if (p.has("sig")) out.sig = p.get("sig") === "1";
  if (p.has("siga")) out.siga = p.get("siga") === "1";
  if (p.has("sigd")) out.sigd = p.get("sigd") === "1";
  const sigv = num("sigv");
  if (sigv !== undefined && sigv >= 1.1 && sigv <= 4) out.sigv = sigv;
  const sigp = num("sigp");
  if (sigp !== undefined && sigp >= 5 && sigp <= 60) out.sigp = Math.round(sigp);
  const siglb = num("siglb");
  if (siglb !== undefined && siglb >= 4 && siglb <= 30) out.siglb = Math.round(siglb);
  if (p.has("sigl")) out.sigl = p.get("sigl") === "1";
  if (p.has("bias")) out.bias = p.get("bias") === "1";
  if (p.has("biasl")) out.biasl = p.get("biasl") === "1";
  if (p.has("biash")) out.biash = p.get("biash") === "1";
  const biasm = num("biasm");
  if (biasm !== undefined && biasm >= 2 && biasm <= 5) out.biasm = Math.round(biasm);
  if (p.has("strat")) out.strat = p.get("strat") === "1";
  if (p.has("strabs")) out.strabs = p.get("strabs") === "1";
  if (p.has("strexh")) out.strexh = p.get("strexh") === "1";
  if (p.has("strflp")) out.strflp = p.get("strflp") === "1";
  if (p.has("strloc")) out.strloc = p.get("strloc") === "1";
  if (p.has("strmrk")) out.strmrk = p.get("strmrk") === "1";
  if (p.has("strh")) out.strh = p.get("strh") === "1";
  if (p.has("stral")) out.stral = p.get("stral") === "1";
  if (p.has("pools")) out.pools = p.get("pools") === "1";
  if (p.has("plseq")) out.plseq = p.get("plseq") === "1";
  if (p.has("plspd")) out.plspd = p.get("plspd") === "1";
  if (p.has("plsss")) out.plsss = p.get("plsss") === "1";
  const plstol = num("plstol");
  if (plstol !== undefined && plstol >= 0.05 && plstol <= 0.6) out.plstol = Number(plstol.toFixed(2));
  const plspiv = num("plspiv");
  if (plspiv !== undefined && plspiv >= 3 && plspiv <= 10) out.plspiv = Math.round(plspiv);
  if (p.has("plscl")) out.plscl = p.get("plscl") === "1";
  if (p.has("plsal")) out.plsal = p.get("plsal") === "1";
  if (p.has("bpr")) out.bpr = p.get("bpr") === "1";
  const bprusd = num("bprusd");
  if (bprusd !== undefined && bprusd >= 10000) out.bprusd = Math.round(bprusd);
  const bprms = num("bprms");
  if (bprms !== undefined && bprms >= 0 && bprms <= 2000) out.bprms = Math.round(bprms);
  if (p.has("bprlbl")) out.bprlbl = p.get("bprlbl") === "1";
  const bprmode = p.get("bprmode");
  if (bprmode === "usd" || bprmode === "vol") out.bprmode = bprmode;
  if (p.has("bprabs")) out.bprabs = p.get("bprabs") === "1";
  if (p.has("pimb")) out.pimb = p.get("pimb") === "1";
  const pimbr = num("pimbr");
  if (pimbr !== undefined && pimbr >= 2 && pimbr <= 4) out.pimbr = pimbr;
  const pimbs = num("pimbs");
  if (pimbs !== undefined && pimbs >= 2 && pimbs <= 6) out.pimbs = Math.round(pimbs);
  const pimbv = num("pimbv");
  if (pimbv !== undefined && pimbv >= 1 && pimbv <= 3) out.pimbv = Number(pimbv.toFixed(1));
  if (p.has("pimbt")) out.pimbt = p.get("pimbt") === "1";
  if (p.has("pimbc")) out.pimbc = p.get("pimbc") === "1";
  if (p.has("ict")) out.ict = p.get("ict") === "1";
  const ictgap = num("ictgap");
  if (ictgap !== undefined && ictgap >= 0.05 && ictgap <= 1.0) out.ictgap = Number(ictgap.toFixed(2));
  if (p.has("ictfvg")) out.ictfvg = p.get("ictfvg") === "1";
  if (p.has("ictifvg")) out.ictifvg = p.get("ictifvg") === "1";
  if (p.has("ictret")) out.ictret = p.get("ictret") === "1";
  if (p.has("ictcl")) out.ictcl = p.get("ictcl") === "1";
  if (p.has("ictsnd")) out.ictsnd = p.get("ictsnd") === "1";
  if (p.has("sr")) out.sr = p.get("sr") === "1";
  const srlen = num("srlen");
  if (srlen !== undefined && srlen >= 3 && srlen <= 12) out.srlen = Math.round(srlen);
  const srmin = num("srmin");
  if (srmin !== undefined && srmin >= 2 && srmin <= 5) out.srmin = Math.round(srmin);
  const srmax = num("srmax");
  if (srmax !== undefined && srmax >= 4 && srmax <= 16) out.srmax = Math.round(srmax);
  if (p.has("srflip")) out.srflip = p.get("srflip") === "1";
  if (p.has("gex")) out.gex = p.get("gex") === "1";
  const gexexp = p.get("gexexp");
  if (gexexp === "all" || gexexp === "7d" || gexexp === "30d" || gexexp === "nearest") out.gexexp = gexexp;
  if (p.has("gexprof")) out.gexprof = p.get("gexprof") === "1";
  if (p.has("gexwalls")) out.gexwalls = p.get("gexwalls") === "1";
  const gexpmode = p.get("gexpmode");
  if (gexpmode === "gex" || gexpmode === "oi") out.gexpmode = gexpmode;
  if (p.has("gexmp")) out.gexmp = p.get("gexmp") === "1";
  if (p.has("gexem")) out.gexem = p.get("gexem") === "1";
  if (p.has("trap")) out.trap = p.get("trap") === "1";
  const trapr = num("trapr");
  if (trapr !== undefined && trapr >= 2 && trapr <= 4) out.trapr = trapr;
  const traps = num("traps");
  if (traps !== undefined && traps >= 2 && traps <= 6) out.traps = Math.round(traps);
  const trapv = num("trapv");
  if (trapv !== undefined && trapv >= 1 && trapv <= 3) out.trapv = Number(trapv.toFixed(1));
  if (p.has("trapa")) out.trapa = p.get("trapa") === "1";
  if (p.has("trapc")) out.trapc = p.get("trapc") === "1";
  if (p.has("abs")) out.abs = p.get("abs") === "1";
  const absusd = num("absusd");
  if (absusd !== undefined && absusd >= 50_000) out.absusd = Math.round(absusd);
  const absms = num("absms");
  if (absms !== undefined && absms >= 0 && absms <= 5000) out.absms = Math.round(absms);
  if (p.has("absa")) out.absa = p.get("absa") === "1";
  if (p.has("absl")) out.absl = p.get("absl") === "1";
  if (p.has("absc")) out.absc = p.get("absc") === "1";
  if (p.get("live") === "1") out.live = true;
  if (p.has("dom")) out.dom = p.get("dom") === "1";
  if (p.has("mao")) out.mao = p.get("mao") === "1";
  if (p.has("hm")) out.hm = p.get("hm") === "1";
  const hlc = num("hlc"), htc = num("htc");
  if (hlc !== undefined && hlc >= 0 && hlc <= 100) out.hlc = Math.round(hlc);
  if (htc !== undefined && htc >= 0 && htc <= 100) out.htc = Math.round(htc);
  const ma = masFromUrl(p.get("ma"));
  if (ma) out.ma = ma;
  const dg = num("dg");
  if (dg !== undefined && dg > 0) out.dg = dg;
  const dw = num("dw");
  if (dw !== undefined && [60, 300, 900, 3600].includes(dw)) out.dw = dw;
  const ld = num("ld");
  if (ld !== undefined && ld >= 0 && ld <= 30) out.ld = Math.round(ld);
  if (p.has("lfh")) { const v = p.get("lfh"); out.lfh = v === "all" ? null : Math.max(0, Math.min(48, Number(v) || 4)); }
  const rp = num("rp");
  if (rp !== undefined && rp > 0) out.rp = rp;
  const rs = num("rs");
  if (rs !== undefined && rs > 0) out.rs = rs;
  out.from = num("from");
  out.to = num("to");
  return out;
}

export function writeUrl(s: ViewState): void {
  const p = new URLSearchParams({
    symbol: s.symbol, start: s.start, end: s.end, tf: s.tf, panes: s.panes.join(","), cvd: s.cvd,
    fp: s.fp ? "1" : "0", row: s.row, imb: String(s.imb),
    bub: s.bub ? "1" : "0", bf: s.bf, bs: s.bs, bmin: String(s.bmin), bmax: s.bmax === null ? "" : String(s.bmax),
    btxt: s.btxt ? "1" : "0",
    vw: s.vw ? "1" : "0", vwm: s.vwm, vwn: String(s.vwn), vwu: s.vwu, vwb: s.vwb.join(""),
    pf: s.pf ? "1" : "0", pt: s.pt, pp: s.pp.join("."), pva: String(s.pva), prow: s.prow, pnp: s.pnp ? "1" : "0",
    pc: s.pc.map(([a, b]) => `${a}-${b}`).join("."),
    dom: s.dom ? "1" : "0", dw: String(s.dw),
    mao: s.mao ? "1" : "0", ma: masToUrl(s.ma ?? []),
    hm: s.hm ? "1" : "0", hlc: String(s.hlc), htc: String(s.htc),
    hvn: s.hvn ? "1" : "0",
  });
  if (s.hvn) {
    p.set("hvnp", s.hvnp);
    p.set("hvnt", String(s.hvnt));
    p.set("hvns", String(s.hvns));
    p.set("hvnr", String(s.hvnr));
    p.set("hvng", String(s.hvng));
    p.set("hvngr", String(s.hvngr));
    p.set("hvnm", String(s.hvnm));
    p.set("hvnpoc", s.hvnpoc ? "1" : "0");
    p.set("hvnh", s.hvnh ? "1" : "0");
    p.set("hvnc", s.hvnc ? "1" : "0");
    p.set("hvna", s.hvna ? "1" : "0");
  }
  if (s.simb) {
    p.set("simb", "1");
    p.set("imbr", String(s.imbr));
    p.set("imbs", String(s.imbs));
    p.set("imbl", String(s.imbl));
    p.set("imbg", String(s.imbg));
    p.set("imbc", s.imbc ? "1" : "0");
    p.set("imba", s.imba ? "1" : "0");
  }
  if (s.sig) {
    p.set("sig", "1");
    p.set("siga", s.siga ? "1" : "0");
    p.set("sigd", s.sigd ? "1" : "0");
    p.set("sigv", String(s.sigv));
    p.set("sigp", String(s.sigp));
    p.set("siglb", String(s.siglb));
    p.set("sigl", s.sigl ? "1" : "0");
  }
  if (s.bias) {
    p.set("bias", "1");
    p.set("biasl", s.biasl ? "1" : "0");
    p.set("biash", s.biash ? "1" : "0");
    p.set("biasm", String(s.biasm));
  }
  if (s.strat) {
    p.set("strat", "1");
    p.set("strabs", s.strabs ? "1" : "0");
    p.set("strexh", s.strexh ? "1" : "0");
    p.set("strflp", s.strflp ? "1" : "0");
    p.set("strloc", s.strloc ? "1" : "0");
    p.set("strmrk", s.strmrk ? "1" : "0");
    p.set("strh", s.strh ? "1" : "0");
    p.set("stral", s.stral ? "1" : "0");
  }
  if (s.pools) {
    p.set("pools", "1");
    p.set("plseq", s.plseq ? "1" : "0");
    p.set("plspd", s.plspd ? "1" : "0");
    p.set("plsss", s.plsss ? "1" : "0");
    p.set("plstol", String(s.plstol));
    p.set("plspiv", String(s.plspiv));
    p.set("plscl", s.plscl ? "1" : "0");
    p.set("plsal", s.plsal ? "1" : "0");
  }
  if (s.bpr) {
    p.set("bpr", "1");
    p.set("bprusd", String(s.bprusd));
    p.set("bprms", String(s.bprms));
    p.set("bprlbl", s.bprlbl ? "1" : "0");
    p.set("bprmode", s.bprmode);
    p.set("bprabs", s.bprabs ? "1" : "0");
  }
  if (s.pimb) {
    p.set("pimb", "1");
    p.set("pimbr", String(s.pimbr));
    p.set("pimbs", String(s.pimbs));
    p.set("pimbv", String(s.pimbv));
    p.set("pimbt", s.pimbt ? "1" : "0");
    p.set("pimbc", s.pimbc ? "1" : "0");
  }
  if (s.ict) {
    p.set("ict", "1");
    p.set("ictgap", String(s.ictgap));
    p.set("ictfvg", s.ictfvg ? "1" : "0");
    p.set("ictifvg", s.ictifvg ? "1" : "0");
    p.set("ictret", s.ictret ? "1" : "0");
    p.set("ictcl", s.ictcl ? "1" : "0");
    p.set("ictsnd", s.ictsnd ? "1" : "0");
  }
  if (s.sr) {
    p.set("sr", "1");
    p.set("srlen", String(s.srlen));
    p.set("srmin", String(s.srmin));
    p.set("srmax", String(s.srmax));
    p.set("srflip", s.srflip ? "1" : "0");
  }
  if (s.gex) {
    p.set("gex", "1");
    p.set("gexexp", s.gexexp);
    p.set("gexprof", s.gexprof ? "1" : "0");
    p.set("gexwalls", s.gexwalls ? "1" : "0");
    p.set("gexpmode", s.gexpmode);
    p.set("gexmp", s.gexmp ? "1" : "0");
    p.set("gexem", s.gexem ? "1" : "0");
  }
  if (s.trap) {
    p.set("trap", "1");
    p.set("trapr", String(s.trapr));
    p.set("traps", String(s.traps));
    p.set("trapv", String(s.trapv));
    p.set("trapa", s.trapa ? "1" : "0");
    p.set("trapc", s.trapc ? "1" : "0");
  }
  if (s.abs) {
    p.set("abs", "1");
    p.set("absusd", String(s.absusd));
    p.set("absms", String(s.absms));
    p.set("absa", s.absa ? "1" : "0");
    p.set("absl", s.absl ? "1" : "0");
    p.set("absc", s.absc ? "1" : "0");
  }
  if (s.dg !== undefined) p.set("dg", String(s.dg));
  if (s.live) {
    p.set("live", "1");
    p.set("ld", String(s.ld));
    p.set("lfh", s.lfh === null ? "all" : String(s.lfh));
  }
  if (s.rp !== undefined) {
    p.set("rp", String(s.rp));
    p.set("rs", String(s.rs));
  }
  if (s.from !== undefined && s.to !== undefined) {
    p.set("from", String(Math.round(s.from)));
    p.set("to", String(Math.round(s.to)));
  }
  const url = `${location.pathname}?${p}`;
  if (url !== location.pathname + location.search) history.replaceState(null, "", url);
}
