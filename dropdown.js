// Small custom dropdowns for the composer, styled like desktop's ModelSelect / ModelBehaviorSelect
// (a text trigger with a chevron, and a popover list with a check on the selected row).
// The trigger keeps the old <select> contract (value, disabled, "change" event) so app.js wiring is unchanged.

import { h, icon } from "./dom-utils.js";

/**
 * Turns an empty <button> into a dropdown. Options are set through setOptions().
 *   setOptions([{ value, label, description?, group? }], value)
 * Fires a "change" event on the button when the user picks a row.
 */
export function createDropdown(button, { ariaLabel = "", heading = "", searchable = false, searchPlaceholder = "搜索", emptyText = "没有匹配项", variant = "list", chevron = "chevron-down", width = 0 } = {}) {
  button.type = "button";
  button.classList.add("composer-dropdown");
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  if (ariaLabel) button.setAttribute("aria-label", ariaLabel);

  const label = h("span", { class: "dd-label" });
  const lead = h("span", { class: "dd-lead hidden" });
  button.replaceChildren(lead, label, icon(chevron, "dd-chev"));

  const panel = h("div", { class: `dd-panel dd-${variant} hidden`, role: "listbox", tabindex: "-1" });
  if (ariaLabel) panel.setAttribute("aria-label", ariaLabel);
  document.body.append(panel);

  let options = [];
  let current = "";
  let open = false;
  let active = -1;
  let search = null;
  let list = null;
  let footer = null;
  const forcedWidth = width;

  function visible() {
    const needle = search?.value.trim().toLowerCase() || "";
    return options.filter((option) => !needle || `${option.label} ${option.description || ""} ${option.group || ""}`.toLowerCase().includes(needle));
  }

  function renderList() {
    list.replaceChildren();
    const rows = visible();
    if (!rows.length) { list.append(h("div", { class: "dd-empty", text: emptyText })); active = -1; return; }
    if (active < 0 || active >= rows.length) active = Math.max(0, rows.findIndex((row) => row.value === current));
    let group = null;
    rows.forEach((option, index) => {
      if (option.group && option.group !== group) { group = option.group; list.append(h("div", { class: "dd-group", text: group })); }
      const selected = option.value === current;
      const rich = variant === "rich";
      const row = h("div", { class: `dd-item${index === active ? " active" : ""}${selected ? " selected" : ""}${option.disabled ? " disabled" : ""}`, role: "option", "aria-selected": selected ? "true" : "false", "aria-disabled": option.disabled ? "true" : null, dataset: { index: String(index) } },
        rich ? h("span", { class: "dd-check-slot" }, selected ? icon("check", "dd-check") : null) : null,
        rich && option.icon ? h("span", { class: `dd-icon${option.tone ? ` tone-${option.tone}` : ""}` }, icon(option.icon)) : null,
        h("span", { class: "dd-copy" },
          h("span", { class: "dd-title", text: option.label }),
          option.description ? h("span", { class: "dd-desc", text: option.description }) : null),
        rich ? null : icon("check", "dd-check"));
      row.addEventListener("mousemove", () => { if (active !== index) { active = index; markActive(); } });
      row.addEventListener("click", () => { if (!option.disabled) choose(option); });
      list.append(row);
    });
    if (footer) list.append(footer());
  }

  function markActive() {
    list.querySelectorAll(".dd-item").forEach((row) => row.classList.toggle("active", Number(row.dataset.index) === active));
    list.querySelector(".dd-item.active")?.scrollIntoView({ block: "nearest" });
  }

  function choose(option) {
    if (!option) return;
    close();
    if (option.value === current) return;
    current = option.value;
    syncLabel();
    button.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function syncLabel() {
    const selected = options.find((option) => option.value === current);
    label.textContent = selected ? (selected.short || selected.label) : (button.dataset.placeholder || "");
    const leadIcon = selected?.leadIcon || "";
    lead.classList.toggle("hidden", !leadIcon);
    lead.className = `dd-lead${leadIcon ? "" : " hidden"}${selected?.tone ? ` tone-${selected.tone}` : ""}`;
    lead.replaceChildren(...(leadIcon ? [icon(leadIcon)] : []));
  }

  function position() {
    const box = button.getBoundingClientRect();
    const width = Math.min(forcedWidth || (searchable ? 288 : 220), window.innerWidth - 16);
    panel.style.setProperty("width", `${width}px`);
    panel.style.setProperty("left", `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`);
    const height = panel.offsetHeight;
    const above = box.top - height - 8;
    panel.style.setProperty("top", `${above >= 8 ? above : Math.min(box.bottom + 8, window.innerHeight - height - 8)}px`);
  }

  function onKey(event) {
    const rows = visible();
    if (event.key === "Escape") { event.preventDefault(); close(); button.focus(); return; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!rows.length) return;
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      markActive();
      return;
    }
    if (event.key === "Enter") { event.preventDefault(); choose(rows[active]); }
    if (event.key === "Tab") close();
  }

  function onOutside(event) {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  }

  function openPanel() {
    if (button.disabled || open) return;
    open = true;
    panel.replaceChildren();
    if (heading) panel.append(h("div", { class: "dd-heading", text: heading }));
    if (searchable) {
      search = h("input", { class: "dd-search", type: "text", placeholder: searchPlaceholder, "aria-label": searchPlaceholder, autocomplete: "off", spellcheck: "false" });
      search.addEventListener("input", () => { active = 0; renderList(); position(); });
      panel.append(h("div", { class: "dd-search-wrap" }, icon("search"), search));
    } else search = null;
    list = h("div", { class: "dd-list" });
    panel.append(list);
    active = -1;
    renderList();
    panel.classList.remove("hidden");
    position();
    // Land on the current choice instead of the top of a long, grouped list.
    const selectedRow = list.querySelector(".dd-item.selected");
    if (selectedRow) list.scrollTop = Math.max(0, selectedRow.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 48);
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside, true);
    panel.addEventListener("keydown", onKey);
    (search || panel).focus({ preventScroll: true });
  }

  function close() {
    if (!open) return;
    open = false;
    panel.classList.add("hidden");
    panel.removeEventListener("keydown", onKey);
    document.removeEventListener("pointerdown", onOutside, true);
    button.setAttribute("aria-expanded", "false");
  }

  button.addEventListener("click", () => { if (open) close(); else openPanel(); });
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); openPanel(); }
  });
  window.addEventListener("resize", () => { if (open) position(); });

  Object.defineProperty(button, "value", { configurable: true, get: () => current, set(next) { current = String(next ?? ""); syncLabel(); } });
  button.setOptions = (next, value = current) => { options = next; current = String(value ?? ""); syncLabel(); if (open) renderList(); };
  button.setFooter = (build) => { footer = build; if (open) renderList(); };
  button.closeDropdown = close;
  return button;
}
