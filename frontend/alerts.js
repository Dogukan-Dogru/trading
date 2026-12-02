// Alerts panel: create / list / re-arm / delete alerts, Telegram status,
// browser notifications and in-page toasts for fired alerts.
import { ICON } from "./icons.js?v=12";

const IV_LABELS = { "1m": "1dk", "5m": "5dk", "15m": "15dk", "1h": "1s", "4h": "4s", "1d": "1G", "1w": "1H", "1mo": "1A" };

export class AlertsPanel {
  constructor({ api, root, getContext, fmt, onChange }) {
    Object.assign(this, { api, root, getContext, fmt, onChange });
    this.kinds = [];
    this.alerts = [];
  }

  async init() {
    const [kinds, me] = await Promise.all([this.api("/api/alerts/kinds"), this.api("/api/me")]);
    this.kinds = kinds;
    this.root.innerHTML = `
      <form class="al-form" id="al-form">
        <div class="al-row"><label>Sembol</label><input name="symbol" data-symbols required autocomplete="off" spellcheck="false"></div>
        <div class="al-row"><label>Koşul</label><select name="kind">${kinds.map((k) => `<option value="${k.kind}">${k.label}</option>`).join("")}</select></div>
        <div class="al-row" data-p="level"><label>Seviye</label><input name="level" type="number" step="any"></div>
        <div class="al-row" data-p="pct"><label>Değişim %</label><input name="pct" type="number" step="any" placeholder="ör. 3 veya -3"></div>
        <div class="al-row" data-p="period"><label>Periyot</label><input name="period" type="number" min="2" max="500"></div>
        <div class="al-row" data-p="interval"><label>Zaman dilimi</label><select name="interval">${Object.entries(IV_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
        <div class="al-row"><label>Not</label><input name="note" maxlength="200" placeholder="isteğe bağlı"></div>
        <div class="al-actions"><span class="al-err" id="al-err"></span><button type="submit" class="btn primary">Alarm oluştur</button></div>
      </form>
      <div class="al-channels">
        <div id="al-tg">${me.telegram_bot
          ? `<form class="al-tg-form" id="al-tg-form">Telegram:
               <input name="chat" value="${String(me.telegram_chat || "").replace(/[^\d-]/g, "")}" placeholder="sohbet ID" inputmode="numeric" size="12">
               <button class="btn link">kaydet</button>
               <button type="button" class="btn link" id="al-tg-test">test et</button>
               <span class="hint" title="Telegram'da botunuza /start yazın, ardından @userinfobot'a yazarak kendi sohbet ID'nizi öğrenin ve buraya girin. Alarmlarınız sadece bu sohbete gider.">?</span>
             </form>`
          : `Telegram: <span class="muted">yapılandırılmamış</span> <span class="hint" title="Proje klasöründeki .env dosyasına TELEGRAM_BOT_TOKEN ekleyip sunucuyu yeniden başlatın">?</span>`}</div>
        <div id="al-push"></div>
      </div>
      <div class="al-list" id="al-list"></div>`;

    const form = this.root.querySelector("#al-form");
    form.kind.addEventListener("change", () => this._syncFields());
    form.addEventListener("submit", (e) => { e.preventDefault(); this._create(); });
    const tgForm = this.root.querySelector("#al-tg-form");
    if (tgForm) tgForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await this.api("/api/me/telegram", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: tgForm.chat.value }) });
        this.toast("Telegram sohbet ID'si kaydedildi");
      } catch (err) { this.toast(err.message, true); }
    });
    const test = this.root.querySelector("#al-tg-test");
    if (test) test.onclick = async () => {
      test.textContent = "…";
      const r = await this.api("/api/telegram/test", { method: "POST" });
      test.textContent = r.ok ? "gönderildi" : "hata";
      if (!r.ok) this.toast(r.info, true);
    };
    this._syncPush();
    this.prefill();
    await this.refresh();
  }

  _syncPush() {
    const el = this.root.querySelector("#al-push");
    if (!("Notification" in window)) { el.textContent = "Tarayıcı bildirimi desteklenmiyor"; return; }
    if (Notification.permission === "granted") { el.innerHTML = `Tarayıcı bildirimi: <span class="up">açık</span>`; return; }
    el.innerHTML = `Tarayıcı bildirimi: <button class="btn link">izin ver</button>`;
    el.querySelector("button").onclick = async () => { await Notification.requestPermission(); this._syncPush(); };
  }

  _syncFields() {
    const form = this.root.querySelector("#al-form");
    const k = this.kinds.find((x) => x.kind === form.kind.value);
    this.root.querySelectorAll("[data-p]").forEach((row) => { row.style.display = k.params.includes(row.dataset.p) ? "" : "none"; });
    if (!form.period.value || form.dataset.lastKind?.slice(0, 3) !== k.kind.slice(0, 3)) {
      form.period.value = k.kind.startsWith("rsi") ? 14 : 200;
    }
    if (k.kind.startsWith("rsi") && (form.dataset.lastKind || "").slice(0, 3) !== "rsi") form.level.value = k.kind === "rsi_below" ? 30 : 70;
    if (k.kind.startsWith("price") && (form.dataset.lastKind || "").slice(0, 5) !== "price") this.prefill(true);
    form.dataset.lastKind = k.kind;
  }

  // Fill the form from the chart: current symbol / interval / last price.
  prefill(levelOnly = false) {
    const form = this.root.querySelector("#al-form");
    if (!form) return;
    const c = this.getContext();
    if (!levelOnly) {
      form.symbol.value = c.symbol;
      form.interval.value = c.interval;
    }
    if (c.last != null && form.kind.value.startsWith("price")) form.level.value = +c.last.toFixed(c.precision);
    if (!levelOnly) this._syncFields();
  }
  setLevel(price) {
    const form = this.root.querySelector("#al-form");
    form.kind.value = price >= (this.getContext().last ?? price) ? "price_cross_up" : "price_cross_down";
    this._syncFields();
    form.level.value = +price.toFixed(this.getContext().precision);
  }

  async _create() {
    const form = this.root.querySelector("#al-form"), err = this.root.querySelector("#al-err");
    const k = this.kinds.find((x) => x.kind === form.kind.value);
    const params = {};
    for (const p of k.params) params[p] = form[p].value;
    err.textContent = "";
    try {
      await this.api("/api/alerts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: form.symbol.value.trim().toUpperCase(), kind: k.kind, params, note: form.note.value }),
      });
      form.note.value = "";
      await this.refresh();
      this.toast("Alarm oluşturuldu");
    } catch (e) { err.textContent = e.message; }
  }

  describe(a) {
    const p = a.params;
    const lvl = (v) => new Intl.NumberFormat("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(v);
    switch (a.kind) {
      case "price_cross_up": return `Fiyat yukarı keser ${lvl(p.level)}`;
      case "price_cross_down": return `Fiyat aşağı keser ${lvl(p.level)}`;
      case "change_above": return `Günlük değişim ≥ %${this.fmt(p.pct)}`;
      case "change_below": return `Günlük değişim ≤ %${this.fmt(p.pct)}`;
      case "rsi_below": return `RSI(${p.period}, ${IV_LABELS[p.interval]}) ≤ ${p.level}`;
      case "rsi_above": return `RSI(${p.period}, ${IV_LABELS[p.interval]}) ≥ ${p.level}`;
      case "ema_cross_up": return `Fiyat yukarı keser EMA(${p.period}, ${IV_LABELS[p.interval]})`;
      case "ema_cross_down": return `Fiyat aşağı keser EMA(${p.period}, ${IV_LABELS[p.interval]})`;
      default: return a.kind;
    }
  }

  async refresh() {
    this.alerts = await this.api("/api/alerts");
    const list = this.root.querySelector("#al-list");
    if (!this.alerts.length) { list.innerHTML = `<p class="muted al-empty">Henüz alarm yok.</p>`; this.onChange(this.alerts); return; }
    const sorted = [...this.alerts].sort((a, b) => b.active - a.active || b.id - a.id);
    list.innerHTML = sorted.map((a) => `
      <div class="al-item ${a.active ? "" : "fired"}" data-id="${a.id}">
        <div class="al-main">
          <b data-sym="${a.symbol}">${a.symbol}</b> <span>${this.describe(a)}</span>
          ${a.note ? `<div class="muted al-note">${escapeHtml(a.note)}</div>` : ""}
          <div class="al-status">${a.active ? `<span class="chip chip-on">aktif</span>` : `<span class="chip">tetiklendi</span> <span class="muted">${new Date(a.triggered_at * 1000).toLocaleString("tr-TR")}</span>`}</div>
        </div>
        <div class="al-btns">
          ${a.active ? "" : `<button class="btn link" data-act="rearm" title="Yeniden kur" aria-label="Yeniden kur">${ICON.rearm}</button>`}
          <button class="btn link" data-act="del" title="Sil" aria-label="Sil">${ICON.x}</button>
        </div>
      </div>`).join("");
    list.querySelectorAll(".al-item").forEach((el) => {
      const id = +el.dataset.id;
      el.querySelector("[data-act=del]").onclick = async () => { await this.api(`/api/alerts/${id}`, { method: "DELETE" }); this.refresh(); };
      const re = el.querySelector("[data-act=rearm]");
      if (re) re.onclick = async () => { await this.api(`/api/alerts/${id}/rearm`, { method: "POST" }); this.refresh(); };
    });
    this.onChange(this.alerts);
  }

  // Called when the server pushes a fired alert.
  fired(a) {
    this.toast(a.message.replace(/\n/g, "  "), false, 12000);
    if ("Notification" in window && Notification.permission === "granted") {
      const [title, ...rest] = a.message.split("\n");
      new Notification(title, { body: rest.join("\n") });
    }
    this.refresh();
  }

  toast(text, error = false, ms = 3500) {
    let box = document.querySelector(".toasts");
    if (!box) { box = document.createElement("div"); box.className = "toasts"; document.body.appendChild(box); }
    const t = document.createElement("div");
    t.className = "toast" + (error ? " error" : "");
    t.textContent = text;
    t.onclick = () => t.remove();
    box.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
