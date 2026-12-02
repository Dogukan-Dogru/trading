// Portfolio view: add/edit/delete lots, totals in TL and USD, allocation, holdings.
import { ICON } from "./icons.js?v=13";

// Fixed categorical order (validated on the dark surface): BIST, ABD, Döviz, Madenler.
const MARKET_COLORS = { bist: "var(--color-cat-1)", nasdaq: "var(--color-cat-2)", fx: "var(--color-cat-3)", metal: "var(--color-cat-4)" };
const MARKET_LABELS = { bist: "BIST", nasdaq: "ABD", fx: "Döviz", metal: "Madenler" };
const MARKET_ORDER = ["bist", "nasdaq", "fx", "metal"];
const CCY = { TRY: "₺", USD: "$" };

export class PortfolioView {
  constructor({ api, root, fmt, symbols, openChart }) {
    Object.assign(this, { api, root, fmt, symbols, openChart });
    this.ccy = localStorage.getItem("pt-pf-ccy") || "TRY";
    this.expanded = new Set();
    this.editing = null;
    this.data = null;
    this.built = false;
  }

  build() {
    this.built = true;
    const today = new Date().toISOString().slice(0, 10);
    this.root.innerHTML = `
      <div class="pf">
        <div class="pf-head">
          <h2>Portföy</h2>
          <div class="group" id="pf-ccy"><button data-ccy="TRY">TL</button><button data-ccy="USD">USD</button></div>
          <span class="muted pf-fx" id="pf-fx"></span>
        </div>
        <div class="pf-cards" id="pf-cards"></div>
        <div class="pf-alloc" id="pf-alloc"></div>
        <form class="pf-form" id="pf-form">
          <input name="symbol" data-symbols placeholder="Sembol" required autocomplete="off" spellcheck="false">
          <input name="qty" type="number" step="any" min="0" placeholder="Adet" required>
          <input name="cost" type="number" step="any" min="0" placeholder="Birim maliyet" required>
          <input name="date" type="date" value="${today}" max="${today}" required title="Alış tarihi (USD maliyeti bu tarihteki kurla hesaplanır)">
          <input name="note" placeholder="Not (isteğe bağlı)" maxlength="200">
          <button class="btn primary" type="submit" id="pf-submit">Ekle</button>
          <button class="btn" type="button" id="pf-cancel" hidden>Vazgeç</button>
          <span class="al-err" id="pf-err"></span>
        </form>
        <div class="pf-table-wrap"><table class="pf-table" id="pf-table"></table></div>
        <p class="footnote">USD maliyet, alış tarihindeki USD/TRY kapanışıyla hesaplanır; TL varlıklarda USD K/Z kur etkisinden arındırılmış getiridir.
        Maliyet sembolün kendi para biriminde girilir (BIST: TL, ABD: USD, Gram Altın: TL).</p>
      </div>`;
    const form = this.root.querySelector("#pf-form");
    form.addEventListener("submit", (e) => { e.preventDefault(); this._submit(); });
    form.symbol.addEventListener("change", () => this._costHint());
    this.root.querySelector("#pf-cancel").onclick = () => this._resetForm();
    this.root.querySelectorAll("#pf-ccy button").forEach((b) => {
      b.onclick = () => { this.ccy = b.dataset.ccy; localStorage.setItem("pt-pf-ccy", this.ccy); this.render(); };
    });
    this.root.querySelector("#pf-table").addEventListener("click", (e) => this._tableClick(e));
  }

  async refresh() {
    if (!this.built) this.build();
    try {
      this.data = await this.api("/api/portfolio");
      this.render();
    } catch (e) {
      this.root.querySelector("#pf-err").textContent = e.message;
    }
  }

  _costHint() {
    const form = this.root.querySelector("#pf-form");
    const m = this.symbols[form.symbol.value.trim().toUpperCase()];
    form.cost.placeholder = m ? `Birim maliyet (${m.currency === "TRY" ? "TL" : "USD"})` : "Birim maliyet";
  }

  // ---------- rendering ----------
  money(v, ccy = this.ccy, dp = 2) { return v == null ? "—" : `${CCY[ccy]}${this.fmt(v, dp)}`; }
  signed(v, ccy = this.ccy) { return v == null ? "—" : `${v >= 0 ? "+" : "−"}${CCY[ccy]}${this.fmt(Math.abs(v), 2)}`; }
  pct(v) { return v == null || !isFinite(v) ? "—" : `${v >= 0 ? "+" : "−"}%${this.fmt(Math.abs(v), 2)}`; }
  cls(v) { return v == null ? "" : v >= 0 ? "up" : "down"; }

  render() {
    const d = this.data;
    if (!d) return;
    const c = this.ccy.toLowerCase(), t = d.totals;
    this.root.querySelectorAll("#pf-ccy button").forEach((b) => b.classList.toggle("active", b.dataset.ccy === this.ccy));
    this.root.querySelector("#pf-fx").textContent = t.fx ? `USD/TRY ${this.fmt(t.fx, 4)}` : "";

    const other = this.ccy === "TRY" ? "USD" : "TRY", o = other.toLowerCase();
    this.root.querySelector("#pf-cards").innerHTML = d.holdings.length ? `
      <div class="card"><div class="card-label">Toplam değer</div><div class="card-value">${this.money(t[`value_${c}`])}</div>
        <div class="card-sub muted">${this.money(t[`value_${o}`], other)}</div></div>
      <div class="card"><div class="card-label">Toplam K/Z (${this.ccy === "TRY" ? "TL" : "USD"})</div>
        <div class="card-value ${this.cls(t[`pnl_${c}`])}">${this.signed(t[`pnl_${c}`])}</div>
        <div class="card-sub ${this.cls(t[`pnl_${c}`])}">${this.pct(t[`pnl_${c}_pct`])}</div></div>
      <div class="card"><div class="card-label">Toplam K/Z (${other === "TRY" ? "TL" : "USD"})</div>
        <div class="card-value ${this.cls(t[`pnl_${o}`])}">${this.signed(t[`pnl_${o}`], other)}</div>
        <div class="card-sub ${this.cls(t[`pnl_${o}`])}">${this.pct(t[`pnl_${o}_pct`])}</div></div>
      <div class="card"><div class="card-label">Bugün</div>
        <div class="card-value ${this.cls(t[`day_${c}`])}">${this.signed(t[`day_${c}`])}</div>
        <div class="card-sub ${this.cls(t[`day_${c}`])}">${this.pct(t[`day_${c}_pct`])}</div></div>` : "";

    this._renderAlloc(d);
    this._renderTable(d);
  }

  _renderAlloc(d) {
    const el = this.root.querySelector("#pf-alloc");
    const parts = MARKET_ORDER.filter((m) => (d.allocation[m] || 0) > 0).map((m) => ({ m, w: d.allocation[m] }));
    if (!parts.length) { el.innerHTML = ""; return; }
    const c = this.ccy.toLowerCase();
    const valueOf = (m) => d.holdings.filter((h) => h.market === m).reduce((s, h) => s + h[`value_${c}`], 0);
    el.innerHTML = `
      <div class="alloc-title">Dağılım</div>
      <div class="alloc-bar" role="img" aria-label="Piyasa dağılımı: ${parts.map((p) => `${MARKET_LABELS[p.m]} %${this.fmt(p.w, 1)}`).join(", ")}">
        ${parts.map((p) => `<div class="alloc-seg" style="flex:${p.w};background:${MARKET_COLORS[p.m]}" data-tip="${MARKET_LABELS[p.m]}: %${this.fmt(p.w, 1)}, ${this.money(valueOf(p.m))}"></div>`).join("")}
      </div>
      <div class="alloc-legend">${parts.map((p) => `<span><i style="background:${MARKET_COLORS[p.m]}"></i>${MARKET_LABELS[p.m]} <b>%${this.fmt(p.w, 1)}</b></span>`).join("")}</div>`;
    const tip = document.querySelector(".viz-tip") || Object.assign(document.body.appendChild(document.createElement("div")), { className: "viz-tip" });
    el.querySelectorAll(".alloc-seg").forEach((seg) => {
      seg.onmousemove = (e) => { tip.textContent = seg.dataset.tip; tip.style.display = "block"; tip.style.left = e.clientX + 12 + "px"; tip.style.top = e.clientY + 12 + "px"; };
      seg.onmouseleave = () => { tip.style.display = "none"; };
    });
  }

  _renderTable(d) {
    const table = this.root.querySelector("#pf-table");
    if (!d.holdings.length) {
      table.innerHTML = `<tbody><tr><td class="muted pf-empty">Henüz pozisyon yok. Yukarıdaki formdan sembol, adet, birim maliyet ve alış tarihini girerek ekleyin.</td></tr></tbody>`;
      return;
    }
    const c = this.ccy.toLowerCase();
    const lotsBy = {};
    for (const l of d.lots) (lotsBy[l.symbol] ||= []).push(l);
    const rows = d.holdings.map((h) => {
      const open = this.expanded.has(h.symbol);
      const native = h.currency;
      const lots = open ? (lotsBy[h.symbol] || []).map((l) => `
        <tr class="lot">
          <td class="lot-date">${l.date}${l.note ? ` <span class="muted">${esc(l.note)}</span>` : ""}</td>
          <td class="num">${this.fmt(l.qty, l.qty % 1 ? 4 : 0)}</td>
          <td class="num">${this.money(l.cost, native, l.precision)}</td>
          <td class="num muted">kur ${l.fx_buy ? this.fmt(l.fx_buy, 2) : "—"}</td>
          <td class="num">${this.money(l[`value_${c}`])}</td>
          <td class="num ${this.cls(l[`pnl_${c}`])}">${this.signed(l[`pnl_${c}`])}</td>
          <td class="num ${this.cls(l.pnl_try_pct)}">${this.pct(l.pnl_try_pct)}</td>
          <td class="num ${this.cls(l.pnl_usd_pct)}">${this.pct(l.pnl_usd_pct)}</td>
          <td></td>
          <td class="num"><button class="btn link" data-edit="${l.id}" title="Düzenle" aria-label="Düzenle">${ICON.pencil}</button><button class="btn link" data-del="${l.id}" title="Sil" aria-label="Sil">${ICON.x}</button></td>
        </tr>`).join("") : "";
      return `
        <tr class="holding">
          <td><button class="btn link pf-exp" data-exp="${h.symbol}" title="Alımları göster" aria-label="Alımları göster" aria-expanded="${open}">${open ? ICON.chevDown : ICON.chevRight}</button>
            <i class="mk" style="background:${MARKET_COLORS[h.market]}"></i>
            <b class="pf-sym" data-sym="${h.symbol}">${h.symbol}</b> <span class="muted">${h.lots > 1 ? `${h.lots} alım` : ""}</span></td>
          <td class="num">${this.fmt(h.qty, h.qty % 1 ? 4 : 0)}</td>
          <td class="num">${this.money(h.avg_cost, native, h.precision)}</td>
          <td class="num">${this.money(h.last, native, h.precision)} <span class="${this.cls(h.change_pct)} small">${this.pct(h.change_pct)}</span></td>
          <td class="num">${this.money(h[`value_${c}`])}</td>
          <td class="num ${this.cls(h[`pnl_${c}`])}">${this.signed(h[`pnl_${c}`])}</td>
          <td class="num ${this.cls(h.pnl_try_pct)}">${this.pct(h.pnl_try_pct)}</td>
          <td class="num ${this.cls(h.pnl_usd_pct)}">${this.pct(h.pnl_usd_pct)}</td>
          <td class="num">%${this.fmt(h.weight, 1)}</td>
          <td></td>
        </tr>${lots}`;
    }).join("");
    table.innerHTML = `
      <thead><tr>
        <th>Sembol</th><th class="num">Adet</th><th class="num">Ort. maliyet</th><th class="num">Son fiyat</th>
        <th class="num">Değer</th><th class="num">K/Z</th><th class="num">K/Z % (TL)</th><th class="num">K/Z % (USD)</th>
        <th class="num">Ağırlık</th><th></th>
      </tr></thead><tbody>${rows}</tbody>`;
  }

  // ---------- actions ----------
  async _tableClick(e) {
    const t = e.target.closest("[data-exp],[data-edit],[data-del],[data-sym]");
    if (!t) return;
    if (t.dataset.exp) {
      const s = t.dataset.exp;
      this.expanded.has(s) ? this.expanded.delete(s) : this.expanded.add(s);
      this.render();
    } else if (t.dataset.sym) {
      this.openChart(t.dataset.sym);
    } else if (t.dataset.del) {
      if (!confirm("Bu alım kaydı silinsin mi?")) return;
      await this.api(`/api/portfolio/${t.dataset.del}`, { method: "DELETE" });
      this.refresh();
    } else if (t.dataset.edit) {
      const l = this.data.lots.find((x) => x.id === +t.dataset.edit);
      const form = this.root.querySelector("#pf-form");
      form.symbol.value = l.symbol; form.qty.value = l.qty; form.cost.value = l.cost;
      form.date.value = l.date; form.note.value = l.note || "";
      this.editing = l.id;
      this.root.querySelector("#pf-submit").textContent = "Kaydet";
      this.root.querySelector("#pf-cancel").hidden = false;
      this._costHint();
      form.qty.focus();
    }
  }

  _resetForm() {
    const form = this.root.querySelector("#pf-form");
    form.reset();
    form.date.value = new Date().toISOString().slice(0, 10);
    this.editing = null;
    this.root.querySelector("#pf-submit").textContent = "Ekle";
    this.root.querySelector("#pf-cancel").hidden = true;
    this._costHint();
  }

  async _submit() {
    const form = this.root.querySelector("#pf-form"), err = this.root.querySelector("#pf-err");
    err.textContent = "";
    const body = {
      symbol: form.symbol.value.trim().toUpperCase(), qty: parseFloat(form.qty.value),
      cost: parseFloat(form.cost.value), date: form.date.value, note: form.note.value,
    };
    try {
      await this.api(this.editing ? `/api/portfolio/${this.editing}` : "/api/portfolio", {
        method: this.editing ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      this.expanded.add(body.symbol);
      this._resetForm();
      await this.refresh();
    } catch (e) { err.textContent = e.message; }
  }
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
