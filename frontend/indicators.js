// Indicator math + registry. Formulas match backend/indicators.py.

export function sma(vals, n) {
  const out = new Array(vals.length).fill(null);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= n) sum -= vals[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// EMA seeded with the SMA of the first n non-null values (TradingView style).
export function ema(vals, n) {
  const out = new Array(vals.length).fill(null);
  const k = 2 / (n + 1);
  let start = vals.findIndex((v) => v != null);
  if (start < 0 || vals.length - start < n) return out;
  let prev = 0;
  for (let i = start; i < start + n; i++) prev += vals[i];
  prev /= n;
  out[start + n - 1] = prev;
  for (let i = start + n; i < vals.length; i++) {
    prev = vals[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(vals, n) {
  const out = new Array(vals.length).fill(null);
  if (vals.length <= n) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= n; i++) {
    const d = vals[i] - vals[i - 1];
    if (d > 0) ag += d; else al -= d;
  }
  ag /= n; al /= n;
  out[n] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = n + 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n;
    al = (al * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

function stdev(vals, n, means) {
  const out = new Array(vals.length).fill(null);
  for (let i = n - 1; i < vals.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (vals[j] - means[i]) ** 2;
    out[i] = Math.sqrt(s / n);
  }
  return out;
}

const toLine = (bars, vals) => {
  const out = [];
  for (let i = 0; i < bars.length; i++) if (vals[i] != null && isFinite(vals[i])) out.push({ time: bars[i].time, value: vals[i] });
  return out;
};

// Each definition: pane "main" (overlay), "own" (separate pane) or "volume".
// compute(bars, params, colors, ctx) -> [{ kind: "line"|"hist", data, color, title, priceLines }]
export const DEFS = {
  VOL: {
    label: "Hacim", pane: "volume", params: {}, colors: [],
  },
  SMA: {
    label: "SMA", pane: "main", params: { period: 20 }, colors: ["#f5c242"],
    compute: (b, p, c) => [{ kind: "line", data: toLine(b, sma(b.map((x) => x.close), p.period)), color: c[0], title: `SMA ${p.period}` }],
  },
  EMA: {
    label: "EMA", pane: "main", params: { period: 50 }, colors: ["#e57cff"],
    compute: (b, p, c) => [{ kind: "line", data: toLine(b, ema(b.map((x) => x.close), p.period)), color: c[0], title: `EMA ${p.period}` }],
  },
  BB: {
    label: "Bollinger", pane: "main", params: { period: 20, mult: 2 }, colors: ["#5aa9e6"],
    compute: (b, p, c) => {
      const cl = b.map((x) => x.close), m = sma(cl, p.period), sd = stdev(cl, p.period, m);
      const up = m.map((v, i) => (v == null ? null : v + p.mult * sd[i]));
      const lo = m.map((v, i) => (v == null ? null : v - p.mult * sd[i]));
      return [
        { kind: "line", data: toLine(b, up), color: c[0], title: "" },
        { kind: "line", data: toLine(b, m), color: c[0], title: `BB ${p.period}`, dashed: true },
        { kind: "line", data: toLine(b, lo), color: c[0], title: "" },
      ];
    },
  },
  VWAP: {
    label: "VWAP", pane: "main", params: {}, colors: ["#ff9f43"], note: "Yalnızca gün içi grafiklerde, günlük sıfırlanır",
    compute: (b, p, c, ctx) => {
      if (!ctx.intraday || !b.some((x) => x.volume > 0)) return [];
      const out = new Array(b.length).fill(null);
      let day = null, pv = 0, vv = 0;
      for (let i = 0; i < b.length; i++) {
        const d = Math.floor(b[i].time / 86400); // bar times are already local-shifted
        if (d !== day) { day = d; pv = 0; vv = 0; }
        const tp = (b[i].high + b[i].low + b[i].close) / 3;
        pv += tp * (b[i].volume || 0); vv += b[i].volume || 0;
        out[i] = vv ? pv / vv : null;
      }
      return [{ kind: "line", data: toLine(b, out), color: c[0], title: "VWAP" }];
    },
  },
  RSI: {
    label: "RSI", pane: "own", params: { period: 14, upper: 70, lower: 30 }, colors: ["#b388ff"],
    compute: (b, p, c) => [{
      kind: "line", data: toLine(b, rsi(b.map((x) => x.close), p.period)), color: c[0], title: `RSI ${p.period}`,
      precision: 2, priceLines: [p.upper, p.lower],
    }],
  },
  MACD: {
    label: "MACD", pane: "own", params: { fast: 12, slow: 26, signal: 9 }, colors: ["#4c8dff", "#ff9f43"],
    compute: (b, p, c) => {
      const cl = b.map((x) => x.close), f = ema(cl, p.fast), s = ema(cl, p.slow);
      const macd = f.map((v, i) => (v == null || s[i] == null ? null : v - s[i]));
      const sig = ema(macd, p.signal);
      const hist = macd.map((v, i) => (v == null || sig[i] == null ? null : v - sig[i]));
      const histData = [];
      for (let i = 0; i < b.length; i++) {
        if (hist[i] == null) continue;
        const prev = hist[i - 1] ?? 0, h = hist[i];
        const color = h >= 0 ? (h >= prev ? "#26a69a" : "#7fcfc6") : (h <= prev ? "#ef5350" : "#f5a3a1");
        histData.push({ time: b[i].time, value: h, color });
      }
      return [
        { kind: "hist", data: histData, title: "" },
        { kind: "line", data: toLine(b, macd), color: c[0], title: `MACD ${p.fast},${p.slow}` },
        { kind: "line", data: toLine(b, sig), color: c[1], title: `Sinyal ${p.signal}` },
      ];
    },
  },
};

export const PARAM_LABELS = { period: "Periyot", mult: "Çarpan", upper: "Üst", lower: "Alt", fast: "Hızlı", slow: "Yavaş", signal: "Sinyal" };

export const DEFAULT_INDICATORS = [
  { type: "VOL" },
  { type: "EMA", params: { period: 20 }, colors: ["#f5c242"] },
  { type: "EMA", params: { period: 50 }, colors: ["#e57cff"] },
  { type: "RSI" },
];

let nextId = 1;
export function makeIndicator(spec) {
  const def = DEFS[spec.type];
  return {
    id: nextId++,
    type: spec.type,
    params: { ...def.params, ...(spec.params || {}) },
    colors: [...(spec.colors && spec.colors.length ? spec.colors : def.colors)],
    visible: spec.visible !== false,
  };
}
export const serialize = (list) => list.map(({ type, params, colors, visible }) => ({ type, params, colors, visible }));
