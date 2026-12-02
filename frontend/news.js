// News & calendar view: headlines for watchlist/portfolio symbols, upcoming
// earnings / dividend dates and user-entered macro events (FED, TCMB...).
import { ICON } from "./icons.js?v=12";

const TYPE_LABELS = { earnings: "Bilanço", dividend: "Temettü", manual: "Etkinlik" };

export class NewsView {
  constructor({ api, root, symbols, current, openChart }) {
    Object.assign(this, { api, root, symbols, current, openChart });
    this.scope = "all"; // "all" | "symbol"
    this.built = false;
  }

  build() {
    this.built = true;
    this.root.innerHTML = `
      <div class="nv">
        <section class="nv-col">
          <div class="nv-head">
            <h2>Haberler</h2>
            <div class="group" id="nv-scope">
              <button data-scope="all" title="İzleme listesi ve portföydeki tüm semboller">Tümü</button>
              <button data-scope="symbol" id="nv-scope-sym">Sembol</button>
            </div>
            <a class="btn small" id="nv-kap" target="_blank" rel="noopener" href="https://www.kap.org.tr/tr/bildirim-sorgu">KAP bildirimleri <span class="visually-hidden">(yeni sekmede açılır)</span></a>
          </div>
          <div id="nv-news" class="nv-list"><p class="muted">Yükleniyor…</p></div>
          <p class="footnote">Başlıklar Yahoo Finance'ten gelir (çoğunlukla İngilizce). BIST şirket bildirimleri için KAP bağlantısını kullanın.</p>
        </section>
        <section class="nv-col nv-cal">
          <div class="nv-head"><h2>Takvim</h2><span class="muted small">önümüzdeki 4 ay</span></div>
          <form class="nv-form" id="nv-form">
            <input name="date" type="date" required>
            <input name="title" placeholder="ör. FED faiz kararı, TCMB PPK" required maxlength="120">
            <button class="btn small primary">Ekle</button>
          </form>
          <div id="nv-cal" class="nv-list"></div>
        </section>
      </div>`;
    this.root.querySelectorAll("#nv-scope button").forEach((b) => (b.onclick = () => { this.scope = b.dataset.scope; this.refresh(); }));
    this.root.querySelector("#nv-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target;
      await this.api("/api/events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date: f.date.value, title: f.title.value }) });
      f.reset();
      this.loadCalendar();
    });
    this.root.addEventListener("click", async (e) => {
      const s = e.target.closest("[data-sym]");
      if (s) { e.preventDefault(); this.openChart(s.dataset.sym); return; }
      const d = e.target.closest("[data-del-event]");
      if (d) { await this.api(`/api/events/${d.dataset.delEvent}`, { method: "DELETE" }); this.loadCalendar(); }
    });
  }

  async refresh() {
    if (!this.built) this.build();
    const sym = this.current();
    this.root.querySelector("#nv-scope-sym").textContent = sym;
    this.root.querySelectorAll("#nv-scope button").forEach((b) => b.classList.toggle("active", b.dataset.scope === this.scope));
    this.loadNews();
    this.loadCalendar();
  }

  _q() { return this.scope === "symbol" ? `?symbol=${encodeURIComponent(this.current())}` : ""; }

  async loadNews() {
    const el = this.root.querySelector("#nv-news");
    el.innerHTML = `<p class="muted">Yükleniyor…</p>`;
    try {
      const items = await this.api(`/api/news${this._q()}`);
      el.innerHTML = items.length ? items.map((n) => `
        <article class="nv-item">
          <div class="nv-meta"><b class="tag" data-sym="${n.symbol}">${n.symbol}</b> <span>${esc(n.provider)}</span> <span title="${n.time ? new Date(n.time * 1000).toLocaleString("tr-TR") : ""}">${ago(n.time)}</span></div>
          ${/^https?:\/\//i.test(n.url || "") ? `<a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer" class="nv-title">${esc(n.title)}</a>` : `<div class="nv-title">${esc(n.title)}</div>`}
          ${n.summary ? `<div class="nv-sum muted">${esc(n.summary)}</div>` : ""}
        </article>`).join("") : `<p class="muted">Haber bulunamadı.</p>`;
    } catch (e) { el.innerHTML = `<p class="down">Haberler alınamadı: ${esc(e.message)}</p>`; }
  }

  async loadCalendar() {
    const el = this.root.querySelector("#nv-cal");
    try {
      const evs = await this.api(`/api/calendar${this._q()}`);
      const today = new Date().toISOString().slice(0, 10);
      let lastDate = null;
      el.innerHTML = evs.length ? evs.map((e) => {
        const head = e.date !== lastDate ? `<div class="nv-date ${e.date < today ? "past" : ""}">${fmtDate(e.date)}${e.date === today ? ` <span class="chip chip-on">bugün</span>` : ""}</div>` : "";
        lastDate = e.date;
        return `${head}<div class="nv-ev ${e.date < today ? "past" : ""}">
          <span class="ev-type ev-${e.type}">${TYPE_LABELS[e.type]}</span>
          ${e.symbol ? `<b class="tag" data-sym="${e.symbol}">${e.symbol}</b>` : ""}
          <span>${esc(e.symbol ? e.title.replace(e.symbol + " ", "") : e.title)}</span>
          ${e.detail ? `<span class="muted small">${esc(e.detail)}</span>` : ""}
          ${e.type === "manual" ? `<button class="btn link" data-del-event="${e.id}" title="Sil" aria-label="Sil">${ICON.x}</button>` : ""}
        </div>`;
      }).join("") : `<p class="muted">Yaklaşan etkinlik yok. FED / TCMB toplantı tarihlerini yukarıdan ekleyebilirsiniz.</p>`;
    } catch (e) { el.innerHTML = `<p class="down">Takvim alınamadı: ${esc(e.message)}</p>`; }
  }
}

function ago(t) {
  if (!t) return "";
  const s = Date.now() / 1000 - t;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} dk önce`;
  if (s < 86400) return `${Math.round(s / 3600)} sa önce`;
  return `${Math.round(s / 86400)} gün önce`;
}
const fmtDate = (d) => new Date(d + "T00:00:00").toLocaleDateString("tr-TR", { weekday: "short", day: "numeric", month: "long", year: "numeric" });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
