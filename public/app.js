/* Piyasa Takip — frontend shell: views, split-screen layout, toolbars, watchlist, live updates. */
import { DEFS, PARAM_LABELS, DEFAULT_INDICATORS, makeIndicator, serialize } from "./indicators.js?v=13";
import { TOOLS, drawPrefs } from "./drawings.js?v=13";
import { ChartPanel, INTERVAL_LABELS, UNIT_LABELS } from "./chartpanel.js?v=13";
import { AlertsPanel } from "./alerts.js?v=13";
import { PortfolioView } from "./portfolio.js?v=13";
import { NewsView } from "./news.js?v=13";
import { auth, initAuth, signOut } from "./auth.js?v=16";
import { initSymbolPicker } from "./symbolpicker.js?v=13";
import { tok, hex } from "./theme.js?v=13";
import { ICON } from "./icons.js?v=13";

const $ = (s) => document.querySelector(s);
const MARKET_LABELS = { bist: "BIST", nasdaq: "ABD", fx: "Döviz", metal: "Madenler" };
const MARKET_ORDER = ["bist", "nasdaq", "fx", "metal"];
const UNIT_TITLES = { TRY: "TL bazlı", USD: "Dolar bazlı", XAU: "Altın bazlı (TL varlıklarda gram, USD varlıklarda ons)" };
const DEFAULT_CELLS = [
  { symbol: "XU100", interval: "1d" }, { symbol: "USDTRY", interval: "1d" },
  { symbol: "IXIC", interval: "1d" }, { symbol: "GRAMALTIN", interval: "1d" },
];
const UP = tok("color-ok"), DOWN = tok("color-bad");

// ---------- persisted UI state ----------
const saved = JSON.parse(localStorage.getItem("pt-state") || "{}");
if (saved.symbol && !saved.cells) saved.cells = [{ symbol: saved.symbol, interval: saved.interval, type: saved.type, unit: saved.unit }];
const ui = {
  view: saved.view || "chart",
  layout: [1, 2, 4].includes(saved.layout) ? saved.layout : 1,
  active: saved.active || 0,
  cells: DEFAULT_CELLS.map((d, i) => ({ ...d, ...((saved.cells || [])[i] || {}) })),
};

const state = {
  symbols: {},
  watch: new Map(),
  indicators: [],
  templates: {},
  alerts: [],
  unseenAlerts: 0,
  panels: [],
};
const active = () => state.panels[ui.active] || state.panels[0];
function persist() {
  state.panels.forEach((p, i) => (ui.cells[i] = p.config()));
  localStorage.setItem("pt-state", JSON.stringify(ui));
}

// ---------- helpers ----------
const nf = new Map();
const fmt = (v, p = 2) => {
  if (v == null || !isFinite(v)) return "—";
  if (!nf.has(p)) nf.set(p, new Intl.NumberFormat("tr-TR", { minimumFractionDigits: p, maximumFractionDigits: p }));
  return nf.get(p).format(v);
};
const fmtVol = (v) => {
  if (!v) return "—";
  const u = [[1e9, "B"], [1e6, "M"], [1e3, "K"]].find(([n]) => v >= n);
  return u ? fmt(v / u[0], 2) + u[1] : fmt(v, 0);
};
async function api(path, opts = {}) {
  const token = auth.token();
  const headers = token ? { ...(opts.headers || {}), Authorization: `Bearer ${token}` } : opts.headers;
  const r = await fetch(path, { ...opts, headers });
  if (r.status === 401 && auth.client) { signOut(); throw new Error("Oturum sona erdi"); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
}
const jsonBody = (obj, method = "POST") => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

// ---------- panels / layout ----------
const shared = {
  symbols: state.symbols, api, fmt, fmtVol,
  indicators: () => state.indicators,
  alerts: () => state.alerts,
  isActive: (p) => p === active(),
  activate: (p) => activatePanel(state.panels.indexOf(p)),
  onDrawChange: (p) => { if (p === active()) syncDrawTools(); },
  contextMenu: (p, e, d) => showContextMenu(p, e, d),
  onSource: (h) => onSource(h),
};

// ---------- data source health (Yahoo rate limit / block / outage) ----------
const SOURCE_TEXT = {
  rate_limit: ["Veri kaynağı istekleri sınırladı",
    "Yahoo Finance kısa sürede çok fazla istek geldiği için geçici olarak yanıt vermiyor. Yeni fiyatlar birkaç dakika gecikebilir."],
  blocked: ["Veri kaynağı erişimi engelledi",
    "Yahoo Finance bu sunucudan gelen istekleri reddediyor, bu yüzden yeni fiyat alınamıyor. Sorun sürerse uygulamanın başka bir sunucuda ya da başka bir veri kaynağıyla çalışması gerekir."],
  down: ["Veri kaynağı şu an hizmet dışı",
    "Yahoo Finance geçici olarak çalışmıyor. Hizmet geri geldiğinde fiyatlar kendiliğinden güncellenir."],
  network: ["Veri kaynağına bağlanılamıyor",
    "Sunucu Yahoo Finance'e ulaşamıyor. İnternet bağlantısı ya da ağ ayarları sorunlu olabilir."],
  error: ["Veri kaynağından beklenmeyen yanıt",
    "Yahoo Finance anlaşılamayan bir yanıt döndürdü. Birkaç dakika sonra yeniden denenecek."],
};
const SOURCE_REPEAT_MS = 10 * 60 * 1000; // after "Tamam", stay quiet this long unless the problem changes
const src = { health: null, shownKind: null, shownAt: 0 };

function openSourceDialog() {
  const h = src.health;
  if (!h || h.ok) return;
  const [title, body] = SOURCE_TEXT[h.kind] || SOURCE_TEXT.error;
  const dlg = $("#src-dialog");
  dlg.querySelector("h2").textContent = title;
  dlg.querySelector(".src-body").textContent = body;
  const t = (s) => new Date(s * 1000).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  dlg.querySelector(".src-meta").textContent = h.last_ok
    ? `Grafiklerde ve listede son kaydedilen veriler gösteriliyor. Son başarılı güncelleme: ${t(h.last_ok)}.`
    : "Grafiklerde ve listede son kaydedilen veriler gösteriliyor.";
  dlg.querySelector(".src-detail").textContent = h.detail || "";
  dlg.querySelector("details").hidden = !h.detail;
  src.shownKind = h.kind; src.shownAt = Date.now();
  if (!dlg.open) dlg.showModal();
}

function onSource(h) {
  if (!h) return;
  const was = src.health;
  src.health = h;
  const badge = $("#src-badge");
  if (h.ok) {
    badge.hidden = true;
    if (was && !was.ok) {
      $("#src-dialog").open && $("#src-dialog").close();
      alertsPanel.toast("Veri kaynağı yeniden yanıt veriyor, fiyatlar güncelleniyor.");
    }
    return;
  }
  badge.hidden = false;
  badge.title = (SOURCE_TEXT[h.kind] || SOURCE_TEXT.error)[0];
  const quiet = src.shownKind === h.kind && Date.now() - src.shownAt < SOURCE_REPEAT_MS;
  if (!quiet) openSourceDialog();
}

// ---------- right-click menu on charts ----------
const ctxMenu = document.createElement("div");
ctxMenu.className = "ctx-menu";
ctxMenu.hidden = true;
document.body.appendChild(ctxMenu);
const hideCtx = () => { ctxMenu.hidden = true; };

function showContextMenu(p, e, d) {
  const items = [];
  if (d) {
    items.push(["del", "Çizimi sil", "Del"]);
    if (["hline", "hray"].includes(d.type) && p.isNative()) items.push(["alert", "Bu seviyeden alarm kur", ""]);
    items.push(null);
  }
  items.push(["reset", "Grafiği sıfırla (son fiyata odaklan)", "Alt+R"]);
  if (p.layer.drawings.length) items.push(["clear", `${p.symbol} çizimlerinin tümünü sil`, ""]);
  ctxMenu.innerHTML = items.map((it) => it
    ? `<button data-act="${it[0]}"><span>${it[1]}</span><kbd>${it[2]}</kbd></button>`
    : `<div class="ctx-sep"></div>`).join("");
  ctxMenu.hidden = false;
  ctxMenu.style.left = `${Math.min(e.clientX, innerWidth - ctxMenu.offsetWidth - 4)}px`;
  ctxMenu.style.top = `${Math.min(e.clientY, innerHeight - ctxMenu.offsetHeight - 4)}px`;
  ctxMenu.onclick = (ev) => {
    const act = ev.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    hideCtx();
    if (act === "del") p.drawings.deleteSelected();
    if (act === "reset") p.resetView();
    if (act === "clear") p.drawings.clearAll();
    if (act === "alert") {
      showTab("alerts");
      alertsPanel.prefill();
      alertsPanel.setLevel(d.points[0].price);
    }
  };
}
document.addEventListener("pointerdown", (e) => { if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) hideCtx(); }, true);
window.addEventListener("blur", hideCtx);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideCtx();
  // Alt+R: reset the active chart's view (TradingView's shortcut).
  if (e.altKey && !e.ctrlKey && e.key.toLowerCase() === "r" && ui.view === "chart" && !e.target.matches("input, textarea, select")) {
    e.preventDefault();
    active()?.resetView();
  }
});

function ensurePanels(n) {
  while (state.panels.length < n) {
    const i = state.panels.length;
    const cell = document.createElement("div");
    cell.className = "cell";
    $("#grid").appendChild(cell);
    const panel = new ChartPanel(cell, shared, ui.cells[i]);
    state.panels.push(panel);
    panel.reload();
  }
}

function setLayout(n) {
  ui.layout = n;
  ensurePanels(n);
  state.panels.forEach((p, i) => (p.cell.hidden = i >= n));
  if (ui.active >= n) ui.active = 0;
  $("#grid").className = `chart-grid layout-${n}`;
  document.querySelectorAll("#layouts button").forEach((b) => b.classList.toggle("active", +b.dataset.layout === n));
  activatePanel(ui.active, true);
}

function activatePanel(i, force = false) {
  if (i < 0 || (i === ui.active && !force)) return;
  const prev = active();
  if (prev && i !== ui.active) prev.drawings.cancel();
  ui.active = i;
  state.panels.forEach((p, j) => p.cell.classList.toggle("active", j === i && ui.layout > 1));
  persist();
  syncButtons();
  syncDrawTools();
}

const visiblePanels = () => state.panels.slice(0, ui.layout);

// ---------- views ----------
let portfolioView, newsView;
function showView(v) {
  ui.view = v;
  persist();
  document.querySelectorAll("#views button").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  $("#view-chart").hidden = v !== "chart";
  $("#view-portfolio").hidden = v !== "portfolio";
  $("#view-news").hidden = v !== "news";
  $("#chart-ctrl").classList.toggle("off", v !== "chart");
  if (v === "portfolio") portfolioView.refresh();
  if (v === "news") newsView.refresh();
}
function openChart(sym) {
  if (!state.symbols[sym]) return;
  showView("chart");
  setSymbol(sym);
}

// ---------- toolbar ----------
function setSymbol(sym) {
  sym = (sym || "").trim().toUpperCase();
  if (!state.symbols[sym]) return false;
  active().setSymbol(sym);
  persist();
  syncButtons();
  highlightWatch();
  return true;
}

function buildToolbar() {
  const box = $("#intervals");
  for (const iv of Object.keys(INTERVAL_LABELS)) {
    const b = document.createElement("button");
    b.textContent = INTERVAL_LABELS[iv];
    b.dataset.iv = iv;
    b.onclick = () => { active().setInterval(iv); persist(); syncButtons(); };
    box.appendChild(b);
  }
  document.querySelectorAll("#chart-types button").forEach((b) => {
    b.onclick = () => { active().setType(b.dataset.type); persist(); syncButtons(); };
  });
  document.querySelectorAll("#layouts button").forEach((b) => (b.onclick = () => setLayout(+b.dataset.layout)));
  document.querySelectorAll("#views button").forEach((b) => (b.onclick = () => showView(b.dataset.view)));
  const input = $("#symbol-input");
  const go = () => { if (setSymbol(input.value)) { input.value = ""; input.blur(); } };
  input.addEventListener("change", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}
function syncButtons() {
  const p = active();
  if (!p) return;
  document.querySelectorAll("#intervals button").forEach((b) => b.classList.toggle("active", b.dataset.iv === p.interval));
  document.querySelectorAll("#chart-types button").forEach((b) => b.classList.toggle("active", b.dataset.type === p.type));
  const units = p.meta().units || [];
  const ub = $("#units");
  ub.hidden = units.length < 2;
  ub.innerHTML = units.map((u) => `<button data-unit="${u}" title="${UNIT_TITLES[u]}" class="${u === p.unit() ? "active" : ""}">${UNIT_LABELS[u]}</button>`).join("");
  ub.querySelectorAll("button").forEach((b) => {
    b.onclick = () => { active().setUnit(b.dataset.unit); persist(); syncButtons(); syncDrawTools(); };
  });
  highlightWatch();
}

// ---------- indicators panel (shared by all charts) ----------
let saveTimer;
function indicatorsChanged() {
  state.panels.forEach((p) => p.indicatorsChanged());
  renderIndPanel();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api("/api/settings/indicators", jsonBody({ value: serialize(state.indicators) }, "PUT")), 400);
}

function renderIndPanel() {
  const el = $("#ind-panel");
  if (el.hidden) return;
  const hasVol = state.indicators.some((i) => i.type === "VOL");
  const addBtns = Object.entries(DEFS)
    .filter(([t]) => t !== "VOL" || !hasVol)
    .map(([t, d]) => `<button class="btn small" data-add="${t}" title="${d.note || ""}">+ ${d.label}</button>`).join("");
  const rows = state.indicators.map((ind) => {
    const def = DEFS[ind.type];
    const params = Object.entries(ind.params).map(([k, v]) =>
      `<label>${PARAM_LABELS[k] || k}<input type="number" data-id="${ind.id}" data-param="${k}" value="${v}" step="${k === "mult" ? 0.1 : 1}" min="${k === "mult" ? 0.1 : 1}"></label>`).join("");
    const colors = ind.colors.map((c, i) => `<input type="color" data-id="${ind.id}" data-color="${i}" value="${c}">`).join("");
    return `<div class="ind-row ${ind.visible ? "" : "off"}">
      <span class="name">${def.label}</span>${params}<span class="grow"></span>${colors}
      <button class="btn link" data-toggle="${ind.id}" title="Göster/gizle">${ind.visible ? ICON.eye : ICON.eyeOff}</button>
      <button class="btn link" data-remove="${ind.id}" title="Kaldır" aria-label="Kaldır">${ICON.x}</button></div>`;
  }).join("") || `<p class="muted">İndikatör yok.</p>`;
  const tplOpts = Object.keys(state.templates).map((n) => `<option>${n.replace(/</g, "&lt;")}</option>`).join("");
  el.innerHTML = `<h3>Ekle</h3><div class="ind-add">${addBtns}</div>
    <h3>Aktif <span class="muted">(tüm grafiklere uygulanır)</span></h3>${rows}
    <h3 style="margin-top:12px">Şablonlar</h3>
    <div class="ind-tpl">
      <select id="tpl-select">${tplOpts || "<option value=''>— kayıtlı şablon yok —</option>"}</select>
      <button class="btn small" id="tpl-apply" ${tplOpts ? "" : "disabled"}>Uygula</button>
      <button class="btn small" id="tpl-del" ${tplOpts ? "" : "disabled"}>Sil</button>
    </div>
    <div class="ind-tpl"><input id="tpl-name" placeholder="Şablon adı" maxlength="40"><button class="btn small" id="tpl-save">Mevcut ayarları kaydet</button></div>`;
}

function setupIndPanel() {
  const el = $("#ind-panel");
  $("#ind-btn").onclick = (e) => { e.stopPropagation(); el.hidden = !el.hidden; renderIndPanel(); };
  document.addEventListener("mousedown", (e) => { if (!el.hidden && !e.target.closest(".pop-wrap")) el.hidden = true; });
  const byId = (id) => state.indicators.find((i) => i.id === +id);
  const saveTemplates = () => api("/api/settings/indicator_templates", jsonBody({ value: state.templates }, "PUT"));
  el.addEventListener("click", async (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.add) { state.indicators.push(makeIndicator({ type: t.dataset.add })); indicatorsChanged(); }
    else if (t.dataset.toggle) { const i = byId(t.dataset.toggle); i.visible = !i.visible; indicatorsChanged(); }
    else if (t.dataset.remove) { state.indicators = state.indicators.filter((i) => i.id !== +t.dataset.remove); indicatorsChanged(); }
    else if (t.id === "tpl-save") {
      const name = $("#tpl-name").value.trim();
      if (!name) return $("#tpl-name").focus();
      state.templates[name] = serialize(state.indicators);
      await saveTemplates(); renderIndPanel();
    } else if (t.id === "tpl-apply") {
      const tpl = state.templates[$("#tpl-select").value];
      if (tpl) { state.indicators = tpl.map(makeIndicator); indicatorsChanged(); }
    } else if (t.id === "tpl-del") {
      const n = $("#tpl-select").value;
      if (n && confirm(`"${n}" şablonu silinsin mi?`)) { delete state.templates[n]; await saveTemplates(); renderIndPanel(); }
    }
  });
  el.addEventListener("change", (e) => {
    const t = e.target, ind = t.dataset.id && byId(t.dataset.id);
    if (!ind) return;
    if (t.dataset.param) {
      const v = parseFloat(t.value);
      if (!isFinite(v) || v <= 0) return;
      ind.params[t.dataset.param] = t.dataset.param === "mult" ? v : Math.round(v);
    }
    if (t.dataset.color) ind.colors[+t.dataset.color] = t.value;
    indicatorsChanged();
  });
}

// ---------- drawing toolbar (acts on the active chart) ----------
const svg = (d) => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONS = {
  cursor: svg('<path d="M5 3l10 7-4.5 1 2.5 5-2 1-2.5-5L5 15z"/>'),
  ruler: svg('<rect x="2" y="7" width="16" height="6" rx="1" transform="rotate(-30 10 10)"/><path d="M6.6 9.8l.9 1.5M9.2 8.3l1.4 2.4M11.8 6.8l.9 1.5"/>'),
  trend: svg('<path d="M4 16L16 4"/><circle cx="4" cy="16" r="1.6"/><circle cx="16" cy="4" r="1.6"/>'),
  ray: svg('<path d="M4 16L18 2"/><circle cx="4" cy="16" r="1.6"/><circle cx="11" cy="9" r="1.6"/>'),
  extended: svg('<path d="M1 19L19 1"/><circle cx="7" cy="13" r="1.6"/><circle cx="13" cy="7" r="1.6"/>'),
  hline: svg('<path d="M1 10h18"/><circle cx="10" cy="10" r="1.6"/>'),
  hray: svg('<path d="M5 10h14"/><circle cx="5" cy="10" r="1.6"/>'),
  vline: svg('<path d="M10 1v18"/><circle cx="10" cy="10" r="1.6"/>'),
  channel: svg('<path d="M2 12L12 3M8 17L18 8"/><circle cx="2" cy="12" r="1.4"/><circle cx="12" cy="3" r="1.4"/>'),
  fib: svg('<path d="M2 3h16M2 7.5h16M2 11h16M2 17h16" /><path d="M3 17L17 3" stroke-dasharray="2 2"/>'),
  rect: svg('<rect x="3" y="5" width="14" height="10" rx="1"/>'),
  text: svg('<path d="M4 4h12M10 4v13M7.5 17h5"/>'),
  long: svg('<rect class="ic-ok" x="3" y="3" width="14" height="7"/><rect class="ic-bad" x="3" y="10" width="14" height="6"/>'),
  short: svg('<rect class="ic-bad" x="3" y="3" width="14" height="6"/><rect class="ic-ok" x="3" y="9" width="14" height="7"/>'),
  measure: svg('<rect x="3" y="3" width="14" height="14" rx="1" stroke-dasharray="2 2"/><path d="M10 5v10M5 10h10M8.5 6.5L10 5l1.5 1.5M13.5 8.5L15 10l-1.5 1.5"/>'),
  pricerange: svg('<path d="M3 3h14M3 17h14M10 5v10M8 7l2-2 2 2M8 13l2 2 2-2"/>'),
  daterange: svg('<path d="M3 3v14M17 3v14M5 10h10M7 8l-2 2 2 2M13 8l2 2-2 2"/>'),
  magnet: svg('<path d="M5 3v7a5 5 0 0010 0V3h-3.5v7a1.5 1.5 0 01-3 0V3z"/><path d="M5 6.5h3.5M11.5 6.5H15"/>'),
  stay: svg('<path d="M4 16L14 6"/><path d="M12 3l5 5"/><path d="M15 15l3 3M18 15l-3 3"/>'),
  lock: svg('<rect x="4" y="9" width="12" height="9" rx="1.5"/><path d="M7 9V6a3 3 0 016 0v3"/>'),
  hidden: svg('<path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.5"/><path d="M3 17L17 3"/>'),
};
const DRAW_GROUPS = [
  { id: "cursor", label: "İmleç", tools: ["", "ruler"] },
  { id: "lines", label: "Çizgiler", tools: ["trend", "ray", "extended", "hline", "hray", "vline"] },
  { id: "fibs", label: "Kanal ve Fibonacci", tools: ["channel", "fib"] },
  { id: "positions", label: "Pozisyonlar", tools: ["long", "short"] },
  { id: "measure", label: "Ölçüm", tools: ["measure", "pricerange", "daterange"] },
  { id: "shapes", label: "Şekil ve not", tools: ["rect", "text"] },
];
const PREFS = [
  ["magnet", "Mıknatıs: noktaları mumun açılış/yüksek/düşük/kapanışına yapıştır"],
  ["stay", "Çizim modunda kal (bir çizimden sonra araç açık kalır)"],
  ["lock", "Tüm çizimleri kilitle (taşınamaz)"],
  ["hidden", "Tüm çizimleri gizle"],
];
const toolLabel = (k) => (k ? TOOLS[k].label : "İmleç (Esc)");
const toolTitle = (k) => toolLabel(k) + (k && TOOLS[k].key ? `  (Alt+${TOOLS[k].key.toUpperCase()})` : "");
const drawUI = (() => {
  try { return JSON.parse(localStorage.getItem("pt-draw")) || {}; } catch { return {}; }
})();
drawUI.last ||= {};
Object.assign(drawPrefs, drawUI.prefs || {});
const saveDrawUI = () => localStorage.setItem("pt-draw", JSON.stringify({ last: drawUI.last, prefs: drawPrefs }));

function buildDrawTools() {
  const fly = $("#draw-fly");
  $("#draw-groups").innerHTML = DRAW_GROUPS.map((g) => {
    const cur = drawUI.last[g.id] ?? g.tools[0];
    return `<div class="dt-group" data-group="${g.id}">
      <button class="dt-main" data-tool="${cur}" title="${toolTitle(cur)}">${ICONS[cur || "cursor"]}</button>
      ${g.tools.length > 1 ? `<button class="dt-more" data-more="${g.id}" title="${g.label}">›</button>` : ""}
    </div>`;
  }).join("");
  $("#draw-prefs").innerHTML = PREFS.map(([k, t]) => `<button data-pref="${k}" title="${t}">${ICONS[k]}</button>`).join("");

  const pick = (tool) => {
    fly.hidden = true;
    const p = active();
    p.drawings.setTool(tool || null);
  };
  const openFly = (gid, anchor) => {
    const g = DRAW_GROUPS.find((x) => x.id === gid);
    if (!fly.hidden && fly.dataset.group === gid) { fly.hidden = true; return; }
    fly.dataset.group = gid;
    fly.innerHTML = `<div class="dt-fly-head">${g.label}</div>` + g.tools.map((k) =>
      `<button data-fly-tool="${k}">${ICONS[k || "cursor"]}<span>${toolLabel(k)}</span>${k && TOOLS[k].key ? `<kbd>Alt+${TOOLS[k].key.toUpperCase()}</kbd>` : ""}</button>`).join("");
    fly.hidden = false;
    const r = anchor.closest(".dt-group").getBoundingClientRect();
    const vertical = $("#draw-tools").offsetWidth < 60;
    fly.style.left = `${vertical ? r.right + 4 : Math.min(r.left, innerWidth - fly.offsetWidth - 4)}px`;
    fly.style.top = `${vertical ? Math.min(r.top, innerHeight - fly.offsetHeight - 4) : r.bottom + 4}px`;
  };
  $("#draw-groups").addEventListener("click", (e) => {
    const more = e.target.closest("[data-more]");
    if (more) return openFly(more.dataset.more, more);
    const main = e.target.closest(".dt-main");
    if (main) pick(main.dataset.tool);
  });
  fly.addEventListener("click", (e) => {
    const b = e.target.closest("[data-fly-tool]");
    if (!b) return;
    drawUI.last[fly.dataset.group] = b.dataset.flyTool;
    saveDrawUI();
    const main = document.querySelector(`.dt-group[data-group="${fly.dataset.group}"] .dt-main`);
    main.dataset.tool = b.dataset.flyTool;
    main.title = toolTitle(b.dataset.flyTool);
    main.innerHTML = ICONS[b.dataset.flyTool || "cursor"];
    pick(b.dataset.flyTool);
  });
  document.addEventListener("pointerdown", (e) => {
    if (!fly.hidden && !e.target.closest("#draw-fly, [data-more]")) fly.hidden = true;
  });
  $("#draw-prefs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pref]");
    if (!b) return;
    drawPrefs[b.dataset.pref] = !drawPrefs[b.dataset.pref];
    saveDrawUI();
    state.panels.forEach((p) => p.layer.update());
    syncDrawTools();
  });

  $("#draw-color").value = hex("color-accent");
  $("#draw-alert").innerHTML = ICON.bell;
  $("#draw-del").innerHTML = ICON.trash;
  $("#draw-clear").innerHTML = ICON.clear;
  document.querySelectorAll("#layouts button").forEach((b) => (b.innerHTML = ICON["layout" + b.dataset.layout]));
  $("#draw-color").addEventListener("input", (e) => active().drawings.setColor(e.target.value));
  $("#draw-del").onclick = () => active().drawings.deleteSelected();
  $("#draw-clear").onclick = () => active().drawings.clearAll();
  $("#draw-alert").onclick = () => {
    const d = active().drawings.selected();
    if (!d || !["hline", "hray"].includes(d.type)) return;
    showTab("alerts");
    alertsPanel.prefill();
    alertsPanel.setLevel(d.points[0].price);
  };
}
function syncDrawTools() {
  const p = active();
  if (!p) return;
  const dc = p.drawings;
  const cur = dc.tool || "";
  document.querySelectorAll(".dt-group").forEach((el) => {
    const g = DRAW_GROUPS.find((x) => x.id === el.dataset.group);
    const main = el.querySelector(".dt-main");
    // Show the active tool on its group's button (e.g. Alt+L switches the positions group to long).
    if (cur && cur !== "ruler" && g.tools.includes(cur) && main.dataset.tool !== cur) {
      main.dataset.tool = cur; main.title = toolTitle(cur); main.innerHTML = ICONS[cur];
      drawUI.last[g.id] = cur; saveDrawUI();
    }
    main.classList.toggle("active", main.dataset.tool === cur);
  });
  document.querySelectorAll("#draw-prefs [data-pref]").forEach((b) => b.classList.toggle("active", !!drawPrefs[b.dataset.pref]));
  const sel = dc.selected();
  $("#draw-del").disabled = !sel;
  $("#draw-alert").disabled = !(sel && ["hline", "hray"].includes(sel.type) && p.isNative());
  if (sel) $("#draw-color").value = sel.color;
}

// ---------- alerts ----------
const alertsPanel = new AlertsPanel({
  api, root: $("#tab-alerts"), fmt,
  getContext: () => {
    const p = active();
    return {
      symbol: p.symbol, interval: p.interval, precision: p.meta().precision ?? 2,
      last: state.watch.get(p.symbol)?.last ?? (p.isNative() ? p.lastClose() : null),
    };
  },
  onChange: (alerts) => { state.alerts = alerts; state.panels.forEach((p) => p.drawAlertLines()); },
});
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $("#tab-watch").hidden = name !== "watch";
  $("#tab-alerts").hidden = name !== "alerts";
  if (name === "alerts") {
    state.unseenAlerts = 0;
    $("#al-badge").hidden = true;
    alertsPanel.prefill();
  }
}
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
$("#tab-alerts").addEventListener("click", (e) => { const s = e.target.closest("[data-sym]"); if (s) openChart(s.dataset.sym); });

// ---------- watchlist ----------
function sparkSvg(values, up) {
  if (!values || values.length < 2) return "";
  const w = 64, h = 24, min = Math.min(...values), max = Math.max(...values), rng = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - min) / rng) * (h - 4)}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline fill="none" stroke="${up ? UP : DOWN}" stroke-width="1.4" points="${pts}"/></svg>`;
}
function renderWatchlist(quotes) {
  const prev = state.watch;
  state.watch = new Map(quotes.map((q) => [q.symbol, q]));
  const body = $("#wl-body");
  body.innerHTML = "";
  for (const m of MARKET_ORDER) {
    const rows = quotes.filter((q) => q.market === m);
    if (!rows.length) continue;
    const g = document.createElement("div");
    g.className = "wl-group";
    g.textContent = MARKET_LABELS[m];
    body.appendChild(g);
    for (const q of rows) {
      const up = (q.change_pct ?? 0) >= 0;
      const row = document.createElement("div");
      row.className = "wl-row";
      row.dataset.symbol = q.symbol;
      row.title = q.high != null ? `Gün Y: ${fmt(q.high, q.precision)}  D: ${fmt(q.low, q.precision)}` : "";
      row.innerHTML =
        `<div class="wl-sym"><b>${q.symbol}</b><small>${q.name}</small></div>` +
        `<div>${sparkSvg(q.spark, up)}</div>` +
        `<div class="wl-last">${fmt(q.last, q.precision)}</div>` +
        `<div class="wl-chg ${up ? "up" : "down"}">${q.change_pct == null ? "—" : (up ? "+" : "") + fmt(q.change_pct, 2) + "%"}</div>` +
        `<button class="wl-del" title="Listeden çıkar" aria-label="${q.symbol} listeden çıkar">${ICON.x}</button>`;
      const old = prev.get(q.symbol);
      if (old && old.last != null && q.last !== old.last) row.classList.add(q.last > old.last ? "flash-up" : "flash-down");
      row.onclick = () => openChart(q.symbol);
      row.querySelector(".wl-del").onclick = async (e) => {
        e.stopPropagation();
        await api(`/api/watchlist/${q.symbol}`, { method: "DELETE" });
        renderWatchlist([...state.watch.values()].filter((x) => x.symbol !== q.symbol));
      };
      body.appendChild(row);
    }
  }
  highlightWatch();
}
function highlightWatch() {
  const sym = active()?.symbol;
  document.querySelectorAll(".wl-row").forEach((r) => r.classList.toggle("active", r.dataset.symbol === sym));
}
$("#wl-add").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#wl-add-input");
  const sym = input.value.trim().toUpperCase();
  if (!state.symbols[sym] || state.watch.has(sym)) { input.value = ""; return; }
  input.value = "…";
  try {
    const q = await api("/api/watchlist", jsonBody({ symbol: sym }));
    renderWatchlist([...state.watch.values(), q]);
  } finally { input.value = ""; }
});
$("#wl-add-input").addEventListener("change", (e) => {
  if (state.symbols[e.target.value.trim().toUpperCase()]) $("#wl-add").requestSubmit();
});

// ---------- live updates ----------
// ---------- live updates: one handler set, fed by the WebSocket or by polling ----------
function onWatchlistUpdate(list) {
  renderWatchlist(list);
  if (ui.view === "chart") visiblePanels().forEach((p) => p.load(false));
  if (ui.view === "portfolio") portfolioView.refresh();
}

function onAlertFired(a) {
  alertsPanel.fired(a);
  if ($("#tab-alerts").hidden) {
    state.unseenAlerts++;
    $("#al-badge").textContent = state.unseenAlerts;
    $("#al-badge").hidden = false;
  }
}

function setLive(ok) {
  const status = $("#status");
  status.className = ok ? "status live" : "status down";
  status.querySelector(".label").textContent = ok ? "canlı" : "bağlantı yok";
}

/** Serverless hosting (Vercel) has no WebSocket: ask /api/live on a timer instead. */
function startPolling() {
  let busy = false, timer = null;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await api("/api/live");
      setLive(true);
      onWatchlistUpdate(r.watchlist);
      onSource(r.source);
      (r.alerts || []).forEach(onAlertFired);
    } catch {
      setLive(false);
    } finally {
      busy = false;
    }
  };
  const restart = () => { clearInterval(timer); timer = setInterval(tick, auth.pollSeconds * 1000); };
  tick();
  restart();
  // Coming back to the tab: update now instead of waiting up to a minute.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { tick(); restart(); } });
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  const ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 30000);
  ws.onopen = () => {
    // The token goes in a message, not the URL, so it never lands in server logs.
    if (auth.token()) ws.send(JSON.stringify({ type: "auth", token: auth.token() }));
    setLive(true);
  };
  auth.onToken = (token) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "auth", token }));
  ws.onclose = () => {
    clearInterval(ping);
    setLive(false);
    setTimeout(connect, 3000);
  };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "watchlist") onWatchlistUpdate(m.data);
    else if (m.type === "source") onSource(m.data);
    else if (m.type === "alert") onAlertFired(m.data);
  };
}

// ---------- boot ----------
function buildUserMenu() {
  if (auth.mode !== "supabase") return;
  const el = $("#user-menu");
  el.hidden = false;
  el.querySelector(".user-email").textContent = auth.email();
  el.querySelector("button").onclick = () => signOut();
}

function showFatal(e) {
  document.body.innerHTML = `<p class="down" style="padding:24px">${String(e.message || e).replace(/</g, "&lt;")}</p>`;
}

async function boot() {
  try {
    await initAuth();
  } catch (e) {
    return showFatal(e);
  }
  buildUserMenu();
  const [syms, ind, tpl] = await Promise.all([
    api("/api/symbols"), api("/api/settings/indicators"), api("/api/settings/indicator_templates"),
  ]);
  for (const s of syms) state.symbols[s.symbol] = s;
  initSymbolPicker({
    symbols: state.symbols, marketLabels: MARKET_LABELS, marketOrder: MARKET_ORDER,
    inWatch: (sym) => state.watch.has(sym),
  });
  ui.cells.forEach((c, i) => { if (!state.symbols[c.symbol]) ui.cells[i] = { ...DEFAULT_CELLS[i] }; });
  state.indicators = (ind.value || DEFAULT_INDICATORS).filter((i) => DEFS[i.type]).map(makeIndicator);
  state.templates = tpl.value || {};

  portfolioView = new PortfolioView({ api, root: $("#view-portfolio"), fmt, symbols: state.symbols, openChart });
  newsView = new NewsView({ api, root: $("#view-news"), symbols: state.symbols, current: () => active().symbol, openChart });

  buildToolbar();
  buildDrawTools();
  setupIndPanel();
  setLayout(ui.layout);
  showView(ui.view);
  api("/api/watchlist").then(renderWatchlist).catch(() => {});
  alertsPanel.init().catch((e) => console.error(e));
  $("#src-badge").onclick = openSourceDialog;
  $("#src-dialog form").onsubmit = () => { src.shownAt = Date.now(); };
  if (auth.realtime === "poll") startPolling();
  else connect();
}
boot().catch((e) => {
  console.error(e);
  showFatal(new Error(`Uygulama başlatılamadı: ${e.message || e}. Sayfayı yenileyin; sorun sürerse sunucu kayıtlarına bakın.`));
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
