/* Symbol search dropdown for every input marked `data-symbols`.
 *
 * Empty input: the curated list, grouped by market, so a forgotten name can be browsed.
 * Typing: matches on the code or the company name (Turkish letters fold, so "turk" finds
 * Türk Hava Yolları), best first. Arrow keys move, Enter or a click picks, Escape closes.
 * Picking writes the code into the input and fires `change`, so each input's own
 * handler (open the chart, add to the watchlist, fill a form) runs as before.
 */

const MAX_ROWS = 60;
const FOLD = { ç: "c", ğ: "g", ı: "i", i̇: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
const fold = (s) => s.toLocaleLowerCase("tr").replace(/[çğıöşüâîû]|i̇/g, (c) => FOLD[c] || c);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function initSymbolPicker({ symbols, marketLabels, marketOrder, inWatch }) {
  let index = [];          // [{ s, code, name }] built lazily once symbols arrive
  let curated = [];
  let input = null, items = [], cursor = -1;

  const box = document.createElement("div");
  box.className = "sym-pick";
  box.id = "sym-pick";
  box.setAttribute("role", "listbox");
  box.hidden = true;
  document.body.appendChild(box);

  function build() {
    const all = Object.values(symbols);
    index = all.map((s) => ({ s, code: s.symbol.toLowerCase(), name: fold(s.name) }));
    curated = all.filter((s) => s.curated);
  }

  function rank(q) {
    const out = [];
    for (const e of index) {
      let r;
      if (e.code === q) r = 0;
      else if (e.code.startsWith(q)) r = 1;
      else if (e.name.startsWith(q)) r = 2;
      else if (e.name.includes(" " + q)) r = 3;
      else if (e.code.includes(q)) r = 4;
      else if (e.name.includes(q)) r = 5;
      else continue;
      // Curated symbols first inside a tier, then shorter codes.
      out.push([r * 2 + (e.s.curated ? 0 : 1), e.code.length, e.s]);
    }
    out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].symbol.localeCompare(b[2].symbol));
    return { total: out.length, list: out.slice(0, MAX_ROWS).map((x) => x[2]) };
  }

  function mark(text, q) {
    if (!q) return esc(text);
    const i = fold(text).indexOf(q);
    if (i < 0) return esc(text);
    return esc(text.slice(0, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length));
  }

  function row(s, q, n, grouped = false) {
    const listed = input?.id === "wl-add-input" && inWatch(s.symbol);
    const tag = listed ? "listede" : grouped ? "" : esc(marketLabels[s.market] || s.market);
    return `<div class="sp-row" role="option" id="sp-${n}" data-symbol="${esc(s.symbol)}">
      <b>${mark(s.symbol, q)}</b><span class="sp-name">${mark(s.name, q)}</span>
      <span class="sp-mkt">${tag}</span></div>`;
  }

  function render() {
    if (!index.length) build();
    const q = fold(input.value.trim());
    let html = "";
    if (!q) {
      items = [];
      for (const m of marketOrder) {
        const group = curated.filter((s) => s.market === m);
        if (!group.length) continue;
        html += `<div class="sp-group">${esc(marketLabels[m])}</div>`;
        for (const s of group) { html += row(s, "", items.length, true); items.push(s); }
      }
      const more = index.length - curated.length;
      if (more > 0) html += `<div class="sp-foot">Yazmaya başlayın: ${more.toLocaleString("tr-TR")} BIST ve NASDAQ hissesi daha aranabilir.</div>`;
    } else {
      const { total, list } = rank(q);
      items = list;
      html = list.map((s, i) => row(s, q, i)).join("");
      if (!total) html = `<div class="sp-foot">“${esc(input.value.trim())}” için sonuç yok. Kod (THYAO) ya da şirket adı (Türk Hava) deneyin.</div>`;
      else if (total > list.length) html += `<div class="sp-foot">${total.toLocaleString("tr-TR")} sonuçtan ilk ${list.length} gösteriliyor; aramayı daraltın.</div>`;
    }
    box.innerHTML = html;
    cursor = q && items.length ? 0 : -1;
    paint();
    place();
    box.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function paint() {
    box.querySelectorAll(".sp-row").forEach((el, i) => el.classList.toggle("on", i === cursor));
    const on = box.querySelector(".sp-row.on");
    if (on) { on.scrollIntoView({ block: "nearest" }); input.setAttribute("aria-activedescendant", on.id); }
    else input?.removeAttribute("aria-activedescendant");
  }

  function place() {
    const r = input.getBoundingClientRect();
    const w = Math.max(r.width, 340);
    box.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
    box.style.top = r.bottom + 4 + "px";
    box.style.width = w + "px";
    box.style.maxHeight = Math.max(160, Math.min(440, innerHeight - r.bottom - 16)) + "px";
  }

  function close() {
    box.hidden = true;
    input?.setAttribute("aria-expanded", "false");
    input?.removeAttribute("aria-activedescendant");
    cursor = -1;
  }

  function pick(s) {
    const el = input;
    close();
    el.value = s.symbol;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const isPicker = (el) => el instanceof HTMLInputElement && el.hasAttribute("data-symbols");

  document.addEventListener("focusin", (e) => {
    if (!isPicker(e.target)) return;
    input = e.target;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-controls", "sym-pick");
    input.setAttribute("aria-autocomplete", "list");
    render();
  });
  document.addEventListener("input", (e) => { if (e.target === input && isPicker(input) && document.activeElement === input) render(); });
  document.addEventListener("focusout", (e) => {
    if (e.target === input && !box.contains(e.relatedTarget)) setTimeout(() => document.activeElement !== input && close(), 120);
  });
  // Capture phase, so the input's own Enter handler sees the picked code.
  document.addEventListener("keydown", (e) => {
    if (e.target !== input || box.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      cursor = (cursor + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      paint();
    } else if (e.key === "Enter" && cursor >= 0 && items[cursor]) {
      e.preventDefault(); e.stopPropagation();
      pick(items[cursor]);
    } else if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      close();
    }
  }, true);
  box.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the input
  box.addEventListener("click", (e) => {
    const el = e.target.closest(".sp-row");
    if (el && symbols[el.dataset.symbol]) pick(symbols[el.dataset.symbol]);
  });
  box.addEventListener("mousemove", (e) => {
    const el = e.target.closest(".sp-row");
    const i = el ? [...box.querySelectorAll(".sp-row")].indexOf(el) : -1;
    if (i >= 0 && i !== cursor) { cursor = i; paint(); }
  });
  addEventListener("resize", () => !box.hidden && place());
  document.addEventListener("scroll", (e) => { if (!box.hidden && !box.contains(e.target)) place(); }, true);

  return { reindex: build };
}
