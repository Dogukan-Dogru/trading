// Drawing tools rendered as a Lightweight Charts series primitive.
//
// Points are stored as { time: UTC seconds, price }. Times are mapped to x via
// the bar index ("logical"), interpolating between bars and extrapolating past
// either end, so drawings survive interval changes and can extend into the future.
import { tok, hex, FONT_UI } from "./theme.js?v=12";

export const TOOLS = {
  trend:      { label: "Trend çizgisi", points: 2, key: "t" },
  ray:        { label: "Işın", points: 2 },
  extended:   { label: "Uzatılmış çizgi", points: 2 },
  hline:      { label: "Yatay çizgi", points: 1, key: "h" },
  hray:       { label: "Yatay ışın", points: 1, key: "j" },
  vline:      { label: "Dikey çizgi", points: 1, key: "v" },
  channel:    { label: "Paralel kanal", points: 3 },
  fib:        { label: "Fibonacci düzeltmesi", points: 2, key: "f" },
  rect:       { label: "Dikdörtgen", points: 2 },
  text:       { label: "Not / etiket", points: 1 },
  long:       { label: "Uzun pozisyon (long)", points: 1, key: "l" },
  short:      { label: "Kısa pozisyon (short)", points: 1, key: "s" },
  measure:    { label: "Tarih ve fiyat aralığı", points: 2 },
  pricerange: { label: "Fiyat aralığı", points: 2 },
  daterange:  { label: "Tarih aralığı", points: 2 },
  ruler:      { label: "Cetvel (geçici ölçüm, Shift+tık)", points: 2, ephemeral: true, as: "measure" },
};

// Shared across all chart panels; toggled from the drawing toolbar.
export const drawPrefs = { magnet: false, stay: false, lock: false, hidden: false };

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ["#787b86", "#f23645", "#ff9800", "#4caf50", "#089981", "#00bcd4", "#787b86"];
const GREEN = tok("color-ok"), RED = tok("color-bad"), BLUE = tok("color-cool"), GREY = tok("color-muted");
const NEUTRAL = tok("color-rule-2"), INK = tok("color-ink"), GROUND = tok("color-paper-3");
const LABEL_FONT = (px) => `${px}px ${FONT_UI}`;
const HIT_PX = 6;

export class DrawingLayer {
  constructor(opts) {
    // opts: { getTimes(), getBars(), toDisplay(t), fromDisplay(t), stepSec(), fmtPrice(p) }
    this.o = opts;
    this.drawings = [];
    this.preview = null;
    this.temp = null; // ruler result, not saved
    this.selectedId = null;
    this._view = { renderer: () => ({ draw: (target) => this._draw(target) }), zOrder: () => "top" };
  }

  // --- primitive interface ---
  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this.requestUpdate = requestUpdate; }
  detached() { this.chart = this.series = null; this.requestUpdate = null; }
  paneViews() { return [this._view]; }
  update() { this.requestUpdate && this.requestUpdate(); }

  // --- coordinate helpers ---
  _logical(t) {
    const times = this.o.getTimes();
    const n = times.length;
    if (!n) return null;
    const dt = this.o.toDisplay(t), step = this.o.stepSec();
    if (dt <= times[0]) return (dt - times[0]) / step;
    if (dt >= times[n - 1]) return n - 1 + (dt - times[n - 1]) / step;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= dt) lo = mid; else hi = mid; }
    return lo + (dt - times[lo]) / (times[hi] - times[lo]);
  }
  _timeFromLogical(l) {
    const times = this.o.getTimes();
    const n = times.length, step = this.o.stepSec();
    if (!n) return null;
    let dt;
    if (l <= 0) dt = times[0] + l * step;
    else if (l >= n - 1) dt = times[n - 1] + (l - (n - 1)) * step;
    else { const i = Math.floor(l); dt = times[i] + (l - i) * (times[i + 1] - times[i]); }
    return this.o.fromDisplay(Math.round(dt));
  }
  timeToX(t) {
    const l = this._logical(t);
    return l == null ? null : this.chart.timeScale().logicalToCoordinate(l);
  }
  xToTime(x) {
    const l = this.chart.timeScale().coordinateToLogical(x);
    return l == null ? null : this._timeFromLogical(l);
  }
  priceToY(p) { return this.series.priceToCoordinate(p); }
  yToPrice(y) { return this.series.coordinateToPrice(y); }
  toPixel(pt) { return { x: this.timeToX(pt.time), y: this.priceToY(pt.price) }; }
  fromPixel(x, y) { return { time: this.xToTime(x), price: this.yToPrice(y) }; }

  /** Magnet: snap to the nearest open/high/low/close of the bar under x. */
  snap(x, y) {
    const bars = this.o.getBars();
    const l = Math.round(this.chart.timeScale().coordinateToLogical(x) ?? -1);
    const b = bars[l];
    if (!b) return null;
    let best = null;
    for (const p of [b.open, b.high, b.low, b.close]) {
      const py = this.priceToY(p);
      if (py != null && (!best || Math.abs(py - y) < best.d)) best = { d: Math.abs(py - y), p };
    }
    return best && { time: this.o.fromDisplay(b.time), price: best.p };
  }

  _paneH() { return this.chart.panes()[0]?.getHeight?.() ?? 2000; }

  // --- geometry per drawing (in pixels) ---
  _geom(d) {
    const P = d.points.map((p) => this.toPixel(p));
    if (P.some((p) => p.x == null || p.y == null)) return null;
    const W = this.chart.timeScale().width();
    const g = { segs: [], handles: P, fills: [], labels: [], boxes: [] };
    const col = d.color, fp = this.o.fmtPrice;
    const t = d.type;
    if (t === "trend" && P.length >= 2) g.segs.push([P[0], P[1], col]);
    if (t === "ray" && P.length >= 2) g.segs.push([P[0], extend(P[0], P[1], W), col]);
    if (t === "extended" && P.length >= 2) g.segs.push([extend(P[1], P[0], W), extend(P[0], P[1], W), col]);
    if (t === "hline" || t === "hray") {
      g.segs.push([{ x: t === "hline" ? 0 : P[0].x, y: P[0].y }, { x: W, y: P[0].y }, col]);
      g.labels.push({ x: W - 4, y: P[0].y - 4, text: fp(d.points[0].price), color: col, align: "right" });
    }
    if (t === "vline") {
      g.segs.push([{ x: P[0].x, y: 0 }, { x: P[0].x, y: this._paneH() }, col]);
      g.boxes.push({ x: P[0].x, y: this._paneH() - 4, lines: [this._fmtTime(d.points[0].time)], bg: col, anchor: "above" });
    }
    if (t === "channel" && P.length >= 2) {
      g.segs.push([P[0], P[1], col]);
      if (P.length >= 3) {
        const dy = P[2].y - lineYAt(P[0], P[1], P[2].x);
        const a = { x: P[0].x, y: P[0].y + dy }, b = { x: P[1].x, y: P[1].y + dy };
        g.segs.push([a, b, col]);
        g.fills.push({ poly: [P[0], P[1], b, a], color: col });
        g.handles = [P[0], P[1], { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }];
      }
    }
    if (t === "fib" && P.length >= 2) {
      const [p1, p2] = d.points;
      const x1 = Math.min(P[0].x, P[1].x), x2 = Math.max(P[0].x, P[1].x);
      let prevY = null;
      FIB_LEVELS.forEach((lv, i) => {
        // TradingView convention: 1 at the first point, 0 at the second.
        const price = p2.price + (p1.price - p2.price) * lv;
        const y = this.priceToY(price);
        if (y == null) return;
        g.segs.push([{ x: x1, y }, { x: x2, y }, FIB_COLORS[i]]);
        g.labels.push({ x: x1 - 4, y: y + 4, text: `${lv} (${fp(price)})`, color: FIB_COLORS[i], align: "right" });
        if (prevY != null) g.fills.push({ poly: [{ x: x1, y: prevY }, { x: x2, y: prevY }, { x: x2, y }, { x: x1, y }], color: FIB_COLORS[i] });
        prevY = y;
      });
      g.segs.push([P[0], P[1], tok("color-muted", 0.6), true]);
    }
    if (t === "rect" && P.length >= 2) {
      const [a, b] = P, c = { x: b.x, y: a.y }, e = { x: a.x, y: b.y };
      g.segs.push([a, c, col], [c, b, col], [b, e, col], [e, a, col]);
      g.fills.push({ poly: [a, c, b, e], color: col, alpha: 0.15 });
    }
    if (t === "text") g.text = { x: P[0].x, y: P[0].y, text: d.text || "", color: col };
    if ((t === "long" || t === "short") && P.length >= 3) this._position(d, P, g);
    if ((t === "measure" || t === "pricerange" || t === "daterange") && P.length >= 2) this._measure(d, P, g);
    return g;
  }

  _position(d, P, g) {
    const [e, tp, sl] = d.points, long = d.type === "long", fp = this.o.fmtPrice;
    const xa = Math.min(P[0].x, P[1].x), xb = Math.max(P[0].x, P[1].x), xm = (xa + xb) / 2;
    const yE = P[0].y, yT = P[1].y, yS = P[2].y;
    const zone = (y) => [{ x: xa, y: yE }, { x: xb, y: yE }, { x: xb, y }, { x: xa, y }];
    g.fills.push({ poly: zone(yT), color: GREEN, alpha: 0.2 }, { poly: zone(yS), color: RED, alpha: 0.2 });
    g.segs.push([{ x: xa, y: yE }, { x: xb, y: yE }, GREY]);
    g.handles = [P[0], { x: P[0].x, y: yT }, { x: P[0].x, y: yS }, { x: P[1].x, y: yE }];

    const dir = long ? 1 : -1;
    const pct = (p) => ((p - e.price) / e.price) * 100 * dir;
    const qty = parseFloat(d.text) || 0;
    const amt = (p) => (qty ? ` · ${signed((p - e.price) * dir * qty, fp)}` : "");
    const rr = Math.abs(tp.price - e.price) / (Math.abs(e.price - sl.price) || Infinity);
    const outside = (y) => (y < yE ? "above" : "below");
    g.boxes.push({ x: xm, y: yT, anchor: outside(yT), bg: GREEN,
      lines: [`Hedef ${fp(tp.price)}  ${signedPct(pct(tp.price))}${amt(tp.price)}`] });
    g.boxes.push({ x: xm, y: yS, anchor: outside(yS), bg: RED,
      lines: [`Stop ${fp(sl.price)}  ${signedPct(pct(sl.price))}${amt(sl.price)}`] });

    // Replay the bars inside the box: did price fill the entry, then hit target or stop?
    const r = this._simulate(d);
    let status = "Giriş bekleniyor", bg = NEUTRAL;
    if (r && r.kind !== "pending") {
      const x1 = this.chart.timeScale().logicalToCoordinate(r.fill);
      const x2 = this.chart.timeScale().logicalToCoordinate(r.exit);
      const y2 = this.priceToY(r.price);
      if (x1 != null && x2 != null && y2 != null) g.segs.push([{ x: x1, y: yE }, { x: x2, y: y2 }, INK, true, true]);
      const res = `${signedPct(pct(r.price))}${amt(r.price)}`;
      if (r.kind === "target") { status = `Hedefe ulaştı ${res}`; bg = GREEN; }
      else if (r.kind === "stop") { status = `Stop oldu ${res}`; bg = RED; }
      else { status = `Açık ${res}`; bg = pct(r.price) >= 0 ? GREEN : RED; }
    }
    const head = `${long ? "Long" : "Short"} ${fp(e.price)}${qty ? ` · ${qty} adet` : ""} · R/R ${isFinite(rr) ? rr.toFixed(2) : "–"}`;
    g.boxes.push({ x: xm, y: yE, anchor: "center", bg, lines: [head, status] });
  }

  _simulate(d) {
    const bars = this.o.getBars();
    const [e, tp, sl] = d.points;
    const l0 = this._logical(e.time), l1 = this._logical(tp.time);
    if (l0 == null || l1 == null) return null;
    const i0 = Math.max(0, Math.ceil(Math.min(l0, l1) - 1e-6));
    const i1 = Math.min(bars.length - 1, Math.floor(Math.max(l0, l1) + 1e-6));
    const long = d.type === "long";
    let fill = null;
    for (let i = i0; i <= i1; i++) {
      const b = bars[i];
      if (fill == null) {
        if (b.low <= e.price && b.high >= e.price) fill = i; else continue;
      }
      // Same-bar ambiguity resolves to the stop (conservative).
      if (long ? b.low <= sl.price : b.high >= sl.price) return { fill, exit: i, price: sl.price, kind: "stop" };
      if (long ? b.high >= tp.price : b.low <= tp.price) return { fill, exit: i, price: tp.price, kind: "target" };
    }
    if (fill == null) return { kind: "pending" };
    return { fill, exit: i1, price: bars[i1].close, kind: "open" };
  }

  _measure(d, P, g) {
    const [a, b] = d.points, fp = this.o.fmtPrice;
    const up = b.price >= a.price;
    const col = d.type === "daterange" ? BLUE : up ? BLUE : RED;
    const xa = Math.min(P[0].x, P[1].x), xb = Math.max(P[0].x, P[1].x);
    const ya = Math.min(P[0].y, P[1].y), yb = Math.max(P[0].y, P[1].y);
    const xm = (xa + xb) / 2, ym = (ya + yb) / 2;
    g.fills.push({ poly: [{ x: xa, y: ya }, { x: xb, y: ya }, { x: xb, y: yb }, { x: xa, y: yb }], color: col, alpha: 0.15 });
    const lines = [];
    if (d.type !== "daterange") {
      g.segs.push([{ x: xm, y: P[0].y }, { x: xm, y: P[1].y }, col, false, true]);
      const diff = b.price - a.price;
      lines.push(`${signed(diff, fp)} (${signedPct((diff / a.price) * 100)})`);
    }
    if (d.type !== "pricerange") {
      g.segs.push([{ x: P[0].x, y: ym }, { x: P[1].x, y: ym }, col, false, true]);
      const bars = Math.round(this._logical(b.time) - this._logical(a.time));
      lines.push(`${bars} bar · ${fmtDur(Math.abs(b.time - a.time))}`);
    }
    if (d.type === "pricerange") g.segs.push([{ x: xa, y: P[0].y }, { x: xb, y: P[0].y }, col], [{ x: xa, y: P[1].y }, { x: xb, y: P[1].y }, col]);
    if (d.type === "daterange") g.segs.push([{ x: P[0].x, y: ya }, { x: P[0].x, y: yb }, col], [{ x: P[1].x, y: ya }, { x: P[1].x, y: yb }, col]);
    const below = !up || d.type === "daterange";
    g.boxes.push({ x: xm, y: below ? yb : ya, anchor: below ? "below" : "above", bg: col, lines });
  }

  _fmtTime(t) {
    const d = new Date(t * 1000);
    return this.o.stepSec() >= 86400
      ? d.toLocaleDateString("tr-TR", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })
      : d.toLocaleString("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  hitTest(x, y) {
    if (drawPrefs.hidden) return null;
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i], g = this._geom(d);
      if (!g) continue;
      const handle = g.handles.findIndex((h) => Math.hypot(h.x - x, h.y - y) <= HIT_PX + 2);
      if (handle >= 0 && !["hline", "hray", "vline", "text"].includes(d.type)) return { drawing: d, handle };
      if (g.segs.some(([a, b]) => distToSeg(x, y, a, b) <= HIT_PX)) return { drawing: d, handle: -1 };
      if (g.fills.some((f) => inPoly(x, y, f.poly))) return { drawing: d, handle: -1 };
      const bx = d._box;
      if (d.type === "text" && bx && x >= bx.x && x <= bx.x + bx.w && y >= bx.y && y <= bx.y + bx.h)
        return { drawing: d, handle: -1 };
    }
    return null;
  }

  _draw(target) {
    if (!this.chart || !this.series) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      const list = drawPrefs.hidden ? [] : [...this.drawings];
      if (this.preview) list.push(this.preview);
      if (this.temp) list.push(this.temp);
      for (const d of list) {
        const g = this._geom(d);
        if (!g) continue;
        const sel = d.id != null && d.id === this.selectedId;
        for (const f of g.fills) {
          ctx.fillStyle = withAlpha(f.color, f.alpha ?? 0.08);
          ctx.beginPath();
          f.poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
          ctx.closePath(); ctx.fill();
        }
        for (const [a, b, color, dashed, arrow] of g.segs) {
          ctx.strokeStyle = color; ctx.lineWidth = sel ? 2 : 1.5;
          ctx.setLineDash(dashed ? [4, 4] : []);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          if (arrow && Math.hypot(b.x - a.x, b.y - a.y) > 8) {
            const ang = Math.atan2(b.y - a.y, b.x - a.x);
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(b.x - 8 * Math.cos(ang - 0.45), b.y - 8 * Math.sin(ang - 0.45));
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(b.x - 8 * Math.cos(ang + 0.45), b.y - 8 * Math.sin(ang + 0.45));
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
        ctx.font = LABEL_FONT(11);
        for (const l of g.labels) {
          ctx.fillStyle = l.color; ctx.textAlign = l.align || "left"; ctx.fillText(l.text, l.x, l.y);
        }
        for (const bx of g.boxes) drawBox(ctx, bx);
        if (g.text) {
          ctx.font = LABEL_FONT(13);
          const t = g.text, w = ctx.measureText(t.text).width + 12, h = 22;
          d._box = { x: t.x, y: t.y - h, w, h }; // kept for hit-testing
          ctx.fillStyle = withAlpha(t.color, 0.2);
          ctx.strokeStyle = t.color; ctx.lineWidth = sel ? 2 : 1;
          ctx.beginPath(); ctx.roundRect(t.x, t.y - h, w, h, 4); ctx.fill(); ctx.stroke();
          ctx.fillStyle = INK; ctx.textAlign = "left"; ctx.fillText(t.text, t.x + 6, t.y - 7);
        }
        if (sel || d === this.preview) {
          for (const h of g.handles) {
            ctx.fillStyle = GROUND; ctx.strokeStyle = d.color; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(h.x, h.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          }
        }
      }
    });
  }
}

// --- drawing / formatting utils ---
function drawBox(ctx, { x, y, lines, bg, anchor }) {
  ctx.font = LABEL_FONT(12);
  const lh = 16, pad = 6;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const h = lines.length * lh + pad;
  const top = anchor === "above" ? y - h - 4 : anchor === "below" ? y + 4 : y - h / 2;
  ctx.fillStyle = bg;
  ctx.beginPath(); ctx.roundRect(x - w / 2, top, w, h, 4); ctx.fill();
  ctx.fillStyle = bg === NEUTRAL ? INK : GROUND; ctx.textAlign = "center";
  lines.forEach((l, i) => ctx.fillText(l, x, top + pad / 2 + lh * (i + 1) - 4));
}
const signed = (v, fp) => (v >= 0 ? "+" : "−") + fp(Math.abs(v));
const signedPct = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
function fmtDur(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.round((s % 3600) / 60);
  if (d >= 1) return h ? `${d} gün ${h} sa` : `${d} gün`;
  if (h >= 1) return m ? `${h} sa ${m} dk` : `${h} sa`;
  return `${m} dk`;
}

// --- geometry utils ---
function extend(a, b, W) {
  if (b.x === a.x) return { x: b.x, y: b.y > a.y ? 1e5 : -1e5 };
  const xEnd = b.x > a.x ? W : 0;
  return { x: xEnd, y: a.y + ((b.y - a.y) * (xEnd - a.x)) / (b.x - a.x) };
}
function lineYAt(a, b, x) { return b.x === a.x ? a.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x); }
function distToSeg(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  let t = len ? ((px - a.x) * dx + (py - a.y) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
function withAlpha(color, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const r = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color);
  return r ? `rgba(${r[1]},${r[2]},${r[3]},${a})` : color;
}

// --- interaction controller ---------------------------------------------
// Handles tool clicks, preview, selection, dragging and keyboard deletion.
export class DrawingController {
  constructor({ layer, chart, container, api, onChange, onContext = () => {}, isActive = () => true }) {
    Object.assign(this, { layer, chart, container, api, onChange, onContext, isActive });
    this.tool = null;
    this.points = [];
    this.color = hex("color-accent");
    this.ctx = null; // { symbol, unit }
    this.drag = null;

    // All gestures are handled on the DOM directly: while a tool is active (or a
    // selected drawing is grabbed) the events never reach the chart, so it
    // doesn't pan; plain clicks pass through for normal chart use.
    const cap = { capture: true };
    container.addEventListener("pointerdown", (e) => this._down(e), cap);
    container.addEventListener("mousedown", (e) => { if (this.tool || this.drag) e.stopPropagation(); }, cap);
    container.addEventListener("pointermove", (e) => this._hover(e), cap);
    container.addEventListener("dblclick", (e) => this._dbl(e), cap);
    container.addEventListener("contextmenu", (e) => this._context(e), cap);
    window.addEventListener("pointermove", (e) => this._dragMove(e));
    window.addEventListener("pointerup", (e) => this._up(e));
    window.addEventListener("keydown", (e) => this._key(e));
  }

  async load(symbol, unit) {
    this.ctx = { symbol, unit };
    this.cancel();
    this.layer.drawings = [];
    this.layer.selectedId = null;
    this.layer.temp = null;
    this.layer.update();
    const list = await this.api(`/api/drawings?symbol=${encodeURIComponent(symbol)}&unit=${unit}`);
    if (this.ctx.symbol !== symbol || this.ctx.unit !== unit) return; // switched meanwhile
    this.layer.drawings = list;
    this.layer.update();
    this.onChange();
  }

  setTool(tool) {
    this.tool = tool;
    this.points = [];
    this.layer.preview = null;
    if (tool) this.layer.temp = null;
    this.container.classList.toggle("drawing-mode", !!tool);
    this.container.style.touchAction = tool ? "none" : "";
    this.layer.update();
    this.onChange();
  }
  cancel() { this.setTool(null); }

  selected() { return this.layer.drawings.find((d) => d.id === this.layer.selectedId) || null; }

  _local(e) {
    const r = this.container.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  _inMainPane(x, y) {
    const h = this.chart.panes()[0]?.getHeight?.() ?? Infinity;
    return x >= 0 && y >= 0 && y <= h && x <= this.chart.timeScale().width();
  }
  _pt(x, y) {
    if (!this._inMainPane(x, y)) return null;
    const pt = (drawPrefs.magnet && this.layer.snap(x, y)) || this.layer.fromPixel(x, y);
    return pt.time == null || pt.price == null ? null : pt;
  }

  _down(e) {
    if (e.button !== 0) return;
    const { x, y } = this._local(e);
    this.press = { x, y };
    // Shift+click anywhere starts a temporary ruler, like TradingView.
    if (!this.tool && e.shiftKey && this._inMainPane(x, y)) this.setTool("ruler");
    if (this.tool) { e.stopPropagation(); e.preventDefault(); return; }
    if (drawPrefs.lock) return;
    const hit = this._inMainPane(x, y) ? this.layer.hitTest(x, y) : null;
    if (!hit || hit.drawing.id !== this.layer.selectedId) return;
    // Grab the selected drawing: take over the gesture so the chart doesn't pan.
    e.stopPropagation(); e.preventDefault();
    const d = hit.drawing;
    this.drag = { d, handle: hit.handle, x0: x, y0: y, orig: d.points.map((p) => ({ ...p })), px: d.points.map((p) => this.layer.toPixel(p)), moved: false };
  }

  _up(e) {
    const press = this.press;
    this.press = null;
    if (this.drag) return this._dragEnd();
    if (!press || e.button !== 0) return;
    const { x, y } = this._local(e);
    if (Math.hypot(x - press.x, y - press.y) > 5) return; // that was a pan, not a click
    if (this.tool) return this._toolClick(x, y);
    if (this.layer.temp) { this.layer.temp = null; this.layer.update(); return; }
    if (this._inMainPane(x, y)) this._select(x, y);
  }

  _select(x, y) {
    const hit = this.layer.hitTest(x, y);
    const id = hit ? hit.drawing.id : null;
    if (id === this.layer.selectedId) return;
    this.layer.selectedId = id;
    this.layer.update();
    this.onChange();
  }

  /** Default target/stop for a fresh position: a box right of the click. */
  _positionPoints(x, y, pt, long) {
    const dir = long ? -1 : 1; // target is above (smaller y) for longs
    const t = this.layer.xToTime(x + 160);
    const tp = this.layer.yToPrice(y + dir * 70), sl = this.layer.yToPrice(y - dir * 45);
    if (t == null || tp == null || sl == null) return null;
    return [pt, { time: t, price: tp }, { time: t, price: sl }];
  }

  async _toolClick(x, y) {
    const pt = this._pt(x, y);
    if (!pt) return;
    const tool = this.tool, def = TOOLS[tool];
    this.points.push(pt);
    if (this.points.length < def.points) { this._preview(x, y); return; }
    let points = this.points, text = "";
    if (tool === "long" || tool === "short") {
      points = this._positionPoints(x, y, pt, tool === "long");
      if (!points) return this.cancel();
    }
    if (def.ephemeral) {
      this.layer.temp = { id: null, type: def.as, points, color: this.color, text: "" };
      this.cancel();
      return;
    }
    if (tool === "text") {
      text = (prompt("Not metni:") || "").trim();
      if (!text) { this.cancel(); return; }
    }
    const body = { ...this.ctx, type: tool, points, text, color: this.color };
    if (drawPrefs.stay) this.setTool(tool); else this.cancel();
    const saved = await this.api("/api/drawings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    this.layer.drawings.push(saved);
    this.layer.selectedId = saved.id;
    this.layer.update();
    this.onChange();
  }

  _hover(e) {
    const { x, y } = this._local(e);
    if (this.tool) return this._preview(x, y);
    if (this.drag) return;
    const hit = this._inMainPane(x, y) && this.layer.drawings.length ? this.layer.hitTest(x, y) : null;
    this.container.classList.toggle("over-drawing", !!hit);
  }

  _preview(x, y) {
    if (!this.tool || !this.points.length) return;
    const pt = this._pt(x, y);
    if (!pt) return;
    const def = TOOLS[this.tool];
    this.layer.preview = { id: null, type: def.as || this.tool, points: [...this.points, pt], color: this.color, text: "" };
    this.layer.update();
  }

  _context(e) {
    e.preventDefault();
    e.stopPropagation();
    if (this.tool) { this.cancel(); return; } // right-click aborts a drawing in progress
    const { x, y } = this._local(e);
    const hit = this._inMainPane(x, y) ? this.layer.hitTest(x, y) : null;
    if (hit && hit.drawing.id !== this.layer.selectedId) {
      this.layer.selectedId = hit.drawing.id;
      this.layer.update();
      this.onChange();
    }
    this.onContext(e, hit ? hit.drawing : null);
  }

  async _dbl(e) {
    if (this.tool) return;
    const { x, y } = this._local(e);
    const hit = this._inMainPane(x, y) ? this.layer.hitTest(x, y) : null;
    if (!hit) return;
    const d = hit.drawing;
    e.stopPropagation();
    if (d.type === "text") {
      const t = prompt("Not metni:", d.text || "");
      if (t == null || !t.trim()) return;
      d.text = t.trim();
    } else if (d.type === "long" || d.type === "short") {
      const q = prompt("Pozisyon miktarı (adet). Boş bırakırsanız sadece yüzde gösterilir:", d.text || "");
      if (q == null) return;
      const n = parseFloat(q.replace(",", "."));
      d.text = isFinite(n) && n > 0 ? String(n) : "";
    } else return;
    this.layer.update();
    await this.save(d);
  }

  _dragMove(e) {
    if (!this.drag) return;
    const { x, y } = this._local(e);
    const g = this.drag, dx = x - g.x0, dy = y - g.y0;
    if (Math.abs(dx) + Math.abs(dy) > 2) g.moved = true;
    const at = (i, ddx, ddy) => this.layer.fromPixel(g.px[i].x + ddx, g.px[i].y + ddy);
    const move = (i) => {
      const p = at(i, dx, dy);
      if (p.time != null && p.price != null) g.d.points[i] = p;
    };
    const pts = g.d.points;
    if (g.handle >= 0 && (g.d.type === "long" || g.d.type === "short")) {
      if (g.handle === 0) {
        // entry: moves start time and entry price
        const p = (drawPrefs.magnet && this.layer.snap(g.px[0].x + dx, g.px[0].y + dy)) || at(0, dx, dy);
        if (p.time != null && p.price != null) pts[0] = p;
      } else if (g.handle === 3) {
        const t = this.layer.xToTime(g.px[1].x + dx);
        if (t != null) { pts[1] = { ...pts[1], time: t }; pts[2] = { ...pts[2], time: t }; }
      } else {
        const p = this.layer.yToPrice(g.px[g.handle].y + dy);
        if (p != null) pts[g.handle] = { time: g.orig[g.handle].time, price: p };
      }
    } else if (g.handle >= 0) {
      if (g.d.type === "channel" && g.handle === 2) {
        // middle handle of the parallel line: move only the offset point vertically
        const p = this.layer.fromPixel(g.px[2].x, g.px[2].y + dy);
        if (p.price != null) pts[2] = { time: g.orig[2].time, price: p.price };
      } else {
        const p = (drawPrefs.magnet && this.layer.snap(g.px[g.handle].x + dx, g.px[g.handle].y + dy)) || at(g.handle, dx, dy);
        if (p.time != null && p.price != null) pts[g.handle] = p;
      }
    } else {
      pts.forEach((_, i) => move(i));
    }
    this.layer.update();
  }

  async _dragEnd() {
    const { d, moved } = this.drag;
    this.drag = null;
    if (moved) await this.save(d);
  }

  async save(d) {
    await this.api(`/api/drawings/${d.id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...this.ctx, type: d.type, points: d.points, text: d.text || "", color: d.color }),
    });
  }

  async setColor(color) {
    this.color = color;
    const d = this.selected();
    if (d) { d.color = color; this.layer.update(); await this.save(d); }
  }

  async deleteSelected() {
    const d = this.selected();
    if (!d) return;
    this.layer.drawings = this.layer.drawings.filter((x) => x !== d);
    this.layer.selectedId = null;
    this.layer.update();
    this.onChange();
    await this.api(`/api/drawings/${d.id}`, { method: "DELETE" });
  }

  async clearAll() {
    if (!this.layer.drawings.length || !confirm(`${this.ctx.symbol} üzerindeki tüm çizimler silinsin mi?`)) return;
    this.layer.drawings = [];
    this.layer.selectedId = null;
    this.layer.update();
    this.onChange();
    await this.api(`/api/drawings?symbol=${encodeURIComponent(this.ctx.symbol)}&unit=${this.ctx.unit}`, { method: "DELETE" });
  }

  _key(e) {
    if (!this.isActive() || e.target.matches("input, textarea, select")) return;
    if (e.key === "Escape") {
      this.cancel(); this.layer.selectedId = null; this.layer.temp = null; this.layer.update(); this.onChange();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && this.layer.selectedId != null) { e.preventDefault(); this.deleteSelected(); }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const tool = Object.keys(TOOLS).find((k) => TOOLS[k].key === e.key.toLowerCase());
      if (tool) { e.preventDefault(); this.setTool(tool); }
    }
  }
}
