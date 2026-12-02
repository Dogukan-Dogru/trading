// One chart cell: series, indicators, drawings, alert lines, legend and data loading.
// app.js creates up to four of these for the split-screen layouts.
import { DEFS } from "./indicators.js?v=13";
import { DrawingLayer, DrawingController } from "./drawings.js?v=13";
import { tok, FONT_MEASURED } from "./theme.js?v=13";

const LWC = window.LightweightCharts;

export const INTERVAL_LABELS = { "1m": "1dk", "5m": "5dk", "15m": "15dk", "1h": "1s", "4h": "4s", "1d": "1G", "1w": "1H", "1mo": "1A" };
const INTERVAL_SEC = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400, "1w": 604800, "1mo": 2629800 };
const INTRADAY = new Set(["1m", "5m", "15m", "1h", "4h"]);
export const UNIT_LABELS = { TRY: "TL", USD: "USD", XAU: "Altın" };
// Lightweight Charts renders in UTC; shift intraday bars to the browser's zone (UTC+3 in TR).
const TZ_SHIFT = -new Date().getTimezoneOffset() * 60;
const UP = tok("color-ok"), DOWN = tok("color-bad");

export class ChartPanel {
  /**
   * shared: { symbols, api, fmt, fmtVol, indicators(), alerts(), activate(panel), isActive(panel), onDrawChange(panel) }
   */
  constructor(cell, shared, init) {
    this.cell = cell;
    this.s = shared;
    this.symbol = init.symbol || "XU100";
    this.interval = init.interval || "1d";
    this.type = init.type || "candles";
    this.unitPref = init.unit || null;
    this.raw = [];
    this.disp = [];
    this.dispIndex = new Map();
    this.indSeries = [];
    this.alertLines = [];
    this.loadSeq = 0;
    this.mainSeries = null;

    cell.innerHTML = `
      <div class="legend">
        <div class="legend-title"><strong class="lg-symbol">—</strong> <span class="lg-name"></span> <span class="lg-interval muted"></span><span class="lg-unit muted"></span></div>
        <div class="legend-ohlc"></div>
        <div class="legend-ind"></div>
      </div>
      <div class="chart-msg"></div>
      <div class="chart"></div>`;
    this.el = (sel) => cell.querySelector(sel);

    this.chart = LWC.createChart(this.el(".chart"), {
      autoSize: true,
      layout: {
        background: { color: tok("color-paper") }, textColor: tok("color-muted"), fontSize: 12, fontFamily: FONT_MEASURED,
        panes: { separatorColor: tok("color-rule"), separatorHoverColor: tok("color-rule-2"), enableResize: true },
      },
      grid: { vertLines: { color: tok("color-paper-2") }, horzLines: { color: tok("color-paper-2") } },
      rightPriceScale: { borderColor: tok("color-rule") },
      timeScale: { borderColor: tok("color-rule"), rightOffset: 6 },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: tok("color-rule-2"), labelBackgroundColor: tok("color-rule-2") },
        horzLine: { color: tok("color-rule-2"), labelBackgroundColor: tok("color-rule-2") },
      },
      localization: { locale: "tr-TR" },
    });
    this.volSeries = this.chart.addSeries(LWC.HistogramSeries, {
      priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false,
    });
    this.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    this.layer = new DrawingLayer({
      getTimes: () => this.disp.map((b) => b.time),
      getBars: () => this.disp,
      toDisplay: (t) => this.shift(t),
      fromDisplay: (t) => this.unshift(t),
      stepSec: () => INTERVAL_SEC[this.interval],
      fmtPrice: (p) => this.s.fmt(p, this.precision()),
    });
    this.drawings = new DrawingController({
      layer: this.layer, chart: this.chart, container: cell, api: this.s.api,
      isActive: () => this.s.isActive(this),
      onChange: () => this.s.onDrawChange(this),
      onContext: (e, d) => this.s.contextMenu(this, e, d),
    });

    this.chart.subscribeCrosshairMove((p) => this.updateLegend(p.time != null ? p : null));
    cell.addEventListener("pointerdown", () => this.s.activate(this), true);
  }

  // ---------- derived state ----------
  meta() { return this.s.symbols[this.symbol] || {}; }
  unit() {
    const m = this.meta(), units = m.units || [m.currency];
    return units.includes(this.unitPref) ? this.unitPref : units[0];
  }
  isNative() { return this.unit() === this.meta().currency; }
  precision() {
    if (this.isNative()) return this.meta().precision ?? 2;
    const last = this.raw.length ? Math.abs(this.raw[this.raw.length - 1].close) : 1;
    return Math.min(6, Math.max(2, Math.ceil(-Math.log10(last || 1)) + 3));
  }
  intraday() { return INTRADAY.has(this.interval); }
  shift(t) { return this.intraday() ? t + TZ_SHIFT : t; }
  unshift(t) { return this.intraday() ? t - TZ_SHIFT : t; }
  lastClose() { return this.raw.length ? this.raw[this.raw.length - 1].close : null; }
  config() { return { symbol: this.symbol, interval: this.interval, type: this.type, unit: this.unitPref }; }

  // ---------- setters ----------
  setSymbol(sym) { this.symbol = sym; this.reload(); }
  setInterval(iv) { this.interval = iv; this.load(true); }
  setType(t) { this.type = t; this.render(false); }
  setUnit(u) { this.unitPref = u === this.meta().currency ? null : u; this.reload(); }
  reload() {
    // Blank the previous asset right away so its price range isn't shown under the new title.
    this.mainSeries?.setData([]);
    this.volSeries.setData([]);
    this.drawings.load(this.symbol, this.unit()).catch(() => {});
    this.load(true);
  }

  /** Re-enable auto price scaling on every pane and show the latest ~150 bars. */
  resetView() {
    this.chart.panes().forEach((_, i) => {
      try { this.chart.priceScale("right", i).applyOptions({ autoScale: true }); } catch { /* pane without a right scale */ }
    });
    const n = this.disp.length;
    if (n) this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 150), to: n + 5 });
  }

  // ---------- series ----------
  makeMainSeries() {
    if (this.mainSeries) this.chart.removeSeries(this.mainSeries);
    const p = this.precision();
    const priceFormat = { type: "price", precision: p, minMove: 1 / 10 ** p };
    if (this.type === "line") {
      this.mainSeries = this.chart.addSeries(LWC.LineSeries, { color: tok("color-cool"), lineWidth: 2, priceFormat });
    } else if (this.type === "area") {
      this.mainSeries = this.chart.addSeries(LWC.AreaSeries, {
        lineColor: tok("color-cool"), topColor: tok("color-cool", 0.28), bottomColor: tok("color-cool", 0), lineWidth: 2, priceFormat,
      });
    } else {
      this.mainSeries = this.chart.addSeries(LWC.CandlestickSeries, {
        upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, priceFormat,
      });
    }
    this.mainSeries.attachPrimitive(this.layer);
    this.alertLines = [];
    this.drawAlertLines();
  }

  seriesData(bars) {
    const src = this.type === "heikin" ? heikinAshi(bars) : bars;
    if (this.type === "line" || this.type === "area") return src.map((b) => ({ time: b.time, value: b.close }));
    return src.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }));
  }
  volVisible() { return this.s.indicators().some((i) => i.type === "VOL" && i.visible) && this.disp.some((b) => b.volume > 0); }

  setBars(raw) {
    this.raw = raw;
    this.disp = raw.map((b) => ({ ...b, time: this.shift(b.time) }));
    this.dispIndex = new Map(this.disp.map((b, i) => [b.time, i]));
  }

  render(fit) {
    this.chart.applyOptions({ timeScale: { timeVisible: this.intraday(), secondsVisible: false } });
    this.makeMainSeries();
    this.mainSeries.setData(this.seriesData(this.disp));
    this.rebuildIndicators();
    if (fit) this.resetView();
    this.layer.update();
    this.updateLegend();
  }

  // ---------- indicators ----------
  rebuildIndicators() {
    for (const e of this.indSeries) e.series.forEach((s) => this.chart.removeSeries(s));
    this.indSeries = [];
    while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);
    this.volSeries.setData(this.volVisible() ? volumeData(this.disp) : []);
    if (!this.disp.length) return;
    const ctx = { intraday: this.intraday() };
    let nextPane = 1;
    for (const ind of this.s.indicators()) {
      const def = DEFS[ind.type];
      if (!ind.visible || !def.compute) continue;
      const outputs = def.compute(this.disp, ind.params, ind.colors, ctx);
      if (!outputs.length) continue;
      const pane = def.pane === "own" ? nextPane++ : 0;
      const p = def.pane === "own" ? 2 : this.precision();
      const series = outputs.map((o) => {
        const pr = o.precision ?? p;
        const common = { title: o.title, priceLineVisible: false, lastValueVisible: !!o.title, priceFormat: { type: "price", precision: pr, minMove: 1 / 10 ** pr } };
        const s = o.kind === "hist"
          ? this.chart.addSeries(LWC.HistogramSeries, common, pane)
          : this.chart.addSeries(LWC.LineSeries, { ...common, color: o.color, lineWidth: 1, lineStyle: o.dashed ? 2 : 0, crosshairMarkerVisible: false }, pane);
        s.setData(o.data);
        (o.priceLines || []).forEach((price) => s.createPriceLine({ price, color: tok("color-rule-2"), lineStyle: 2, lineWidth: 1, axisLabelVisible: false }));
        return s;
      });
      this.indSeries.push({ ind, outputs, series });
    }
    this.chart.panes().forEach((pn, i) => pn.setStretchFactor && pn.setStretchFactor(i === 0 ? 4 : 1));
  }

  refreshIndicatorData() {
    const ctx = { intraday: this.intraday() };
    for (const e of this.indSeries) {
      const outs = DEFS[e.ind.type].compute(this.disp, e.ind.params, e.ind.colors, ctx);
      if (outs.length !== e.series.length) return this.rebuildIndicators();
      outs.forEach((o, i) => e.series[i].setData(o.data));
      e.outputs = outs;
    }
  }

  indicatorsChanged() { this.rebuildIndicators(); this.updateLegend(); }

  // ---------- alerts ----------
  drawAlertLines() {
    if (!this.mainSeries) return;
    this.alertLines.forEach((l) => this.mainSeries.removePriceLine(l));
    this.alertLines = [];
    if (!this.isNative()) return;
    for (const a of this.s.alerts()) {
      if (!a.active || a.symbol !== this.symbol || !a.kind.startsWith("price")) continue;
      this.alertLines.push(this.mainSeries.createPriceLine({
        price: a.params.level, color: tok("color-accent"), lineStyle: 1, lineWidth: 1, axisLabelVisible: true, title: "alarm",
      }));
    }
  }

  // ---------- legend ----------
  updateLegend(param) {
    const m = this.meta(), fmt = this.s.fmt, u = this.unit();
    this.el(".lg-symbol").textContent = this.symbol;
    this.el(".lg-name").textContent = m.name || "";
    const gold = !this.isNative() && u === "XAU" ? (m.currency === "TRY" ? " (gram)" : " (ons)") : "";
    this.el(".lg-interval").textContent = INTERVAL_LABELS[this.interval];
    this.el(".lg-unit").textContent = `${UNIT_LABELS[u] || u || ""}${gold}`;
    const idx = param && param.time != null ? this.dispIndex.get(param.time) : this.disp.length - 1;
    const b = this.disp[idx];
    if (!b) { this.el(".legend-ohlc").textContent = ""; this.el(".legend-ind").innerHTML = ""; return; }
    const p = this.precision();
    const prev = idx > 0 ? this.disp[idx - 1].close : b.open;
    const chg = prev ? (b.close / prev - 1) * 100 : 0;
    const cls = chg >= 0 ? "up" : "down";
    this.el(".legend-ohlc").innerHTML =
      `A <b>${fmt(b.open, p)}</b> Y <b>${fmt(b.high, p)}</b> D <b>${fmt(b.low, p)}</b> K <b class="${cls}">${fmt(b.close, p)}</b>` +
      `<b class="${cls}">${chg >= 0 ? "+" : ""}${fmt(chg, 2)}%</b>` + (b.volume ? `Hacim <b>${this.s.fmtVol(b.volume)}</b>` : "");
    const parts = [];
    for (const e of this.indSeries) {
      e.outputs.forEach((o, i) => {
        if (!o.title) return;
        const pt = param && param.seriesData ? param.seriesData.get(e.series[i]) : o.data[o.data.length - 1];
        const dp = DEFS[e.ind.type].pane === "own" ? 2 : p;
        parts.push(`<span style="color:${o.color || tok("color-muted")}">${o.title} ${pt && pt.value != null ? fmt(pt.value, dp) : "—"}</span>`);
      });
    }
    this.el(".legend-ind").innerHTML = parts.join("");
  }

  // ---------- data ----------
  msg(text) { const el = this.el(".chart-msg"); el.textContent = text || ""; el.classList.toggle("show", !!text); }

  async load(fit = true) {
    const seq = ++this.loadSeq;
    if (fit) this.msg("Yükleniyor…");
    try {
      const res = await this.s.api(`/api/candles?symbol=${encodeURIComponent(this.symbol)}&interval=${this.interval}&unit=${this.unit()}`);
      if (seq !== this.loadSeq) return; // superseded by a newer request
      this.s.onSource?.(res.source);
      const prevLast = this.disp.length ? this.disp[this.disp.length - 1].time : null;
      this.setBars(res.candles);
      if (!this.raw.length) {
        this.msg(res.source && !res.source.ok ? "Veri kaynağına ulaşılamadığı için grafik yüklenemedi" : "Bu sembol/zaman dilimi için veri yok");
        this.render(true); return;
      }
      this.msg("");
      if (fit || prevLast == null) return this.render(true);
      // Live refresh: push only the changed/new trailing bars so the user's zoom is kept.
      const src = this.seriesData(this.disp), vol = volumeData(this.disp), showVol = this.volVisible();
      for (let i = 0; i < this.disp.length; i++) {
        if (this.disp[i].time < prevLast) continue;
        this.mainSeries.update(src[i]);
        if (showVol) this.volSeries.update(vol[i]);
      }
      this.refreshIndicatorData();
      this.updateLegend();
    } catch (e) {
      if (seq === this.loadSeq) this.msg("Veri alınamadı: " + e.message);
    }
  }
}

function heikinAshi(bars) {
  const out = [];
  let po, pc;
  for (const b of bars) {
    const c = (b.open + b.high + b.low + b.close) / 4;
    const o = po === undefined ? (b.open + b.close) / 2 : (po + pc) / 2;
    out.push({ ...b, open: o, close: c, high: Math.max(b.high, o, c), low: Math.min(b.low, o, c) });
    po = o; pc = c;
  }
  return out;
}
const VOL_UP = tok("color-ok", 0.32), VOL_DOWN = tok("color-bad", 0.32);
const volumeData = (bars) => bars.map((b) => ({
  time: b.time, value: b.volume || 0, color: b.close >= b.open ? VOL_UP : VOL_DOWN,
}));
