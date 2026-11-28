// Floating format toolbar for the composer selection (link, bold, italic, block style), like desktop's
// ComposerSelectionToolbar. It only acts through the editor's public methods.

import { h, icon } from "./dom-utils.js";

const STYLES = [["paragraph", "正文"], ["h1", "标题 1"], ["h2", "标题 2"], ["h3", "标题 3"], ["bullet", "无序列表"], ["number", "有序列表"]];

export function mountComposerToolbar(editor) {
  const bar = h("div", { class: "composer-toolbar hidden", role: "toolbar", "aria-label": "格式工具栏" });
  const link = h("button", { type: "button", class: "ct-btn", "aria-label": "链接", title: "链接" }, icon("link"));
  const bold = h("button", { type: "button", class: "ct-btn ct-text", "aria-label": "加粗", title: "加粗" }, h("b", { text: "B" }));
  const italic = h("button", { type: "button", class: "ct-btn ct-text", "aria-label": "斜体", title: "斜体" }, h("i", { text: "I" }));
  const style = h("select", { class: "ct-style", "aria-label": "段落样式" }, STYLES.map(([value, text]) => h("option", { value, text })));
  const address = h("input", { class: "ct-address", type: "url", placeholder: "https://", "aria-label": "链接地址", autocomplete: "off" });
  const confirm = h("button", { type: "button", class: "ct-btn", "aria-label": "确定" }, icon("check"));
  const cancel = h("button", { type: "button", class: "ct-btn", "aria-label": "取消" }, icon("x"));
  const main = h("div", { class: "ct-row" }, link, bold, italic, h("div", { class: "ct-style-wrap" }, style, icon("chevron-down", "ct-chev")));
  const linkRow = h("div", { class: "ct-row hidden" }, address, confirm, cancel);
  bar.append(main, linkRow);
  document.body.append(bar);

  let saved = null;
  let frame = 0;

  function hide() {
    saved = null;
    bar.classList.add("hidden");
    main.classList.remove("hidden");
    linkRow.classList.add("hidden");
  }

  function refresh() {
    frame = 0;
    // Typing an address moves focus (and the selection) into the toolbar input: leave the bar alone then.
    if (document.activeElement === address) return;
    const info = editor.disabled ? null : editor.selectionFormat();
    if (!info) { hide(); return; }
    saved = info;
    bold.setAttribute("aria-pressed", String(info.bold));
    italic.setAttribute("aria-pressed", String(info.italic));
    link.setAttribute("aria-pressed", String(Boolean(info.href)));
    style.value = info.type;
    bar.classList.remove("hidden");
    const width = bar.offsetWidth || 200;
    const above = info.rect.top >= 54;
    const left = Math.max(8, Math.min((info.rect.left + info.rect.right) / 2 - width / 2, document.documentElement.clientWidth - width - 8));
    bar.style.setProperty("left", `${left}px`);
    bar.style.setProperty("top", `${above ? info.rect.top - bar.offsetHeight - 6 : info.rect.bottom + 6}px`);
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(refresh); };
  document.addEventListener("selectionchange", schedule);
  // Moving focus elsewhere (a dropdown, another field) leaves no editor selection to format.
  editor.addEventListener("blur", () => { if (document.activeElement !== address && !bar.contains(document.activeElement)) schedule(); });
  document.addEventListener("focusin", (event) => { if (!bar.contains(event.target) && !editor.contains(event.target)) hide(); });
  window.addEventListener("resize", schedule);
  document.addEventListener("pointerdown", (event) => { if (!bar.contains(event.target) && !editor.contains(event.target)) hide(); }, true);

  // Keep the editor's selection while pressing toolbar buttons.
  bar.addEventListener("mousedown", (event) => { if (event.target.closest("button")) event.preventDefault(); });

  bold.addEventListener("click", () => { editor.formatSelection("bold"); schedule(); });
  italic.addEventListener("click", () => { editor.formatSelection("italic"); schedule(); });
  style.addEventListener("change", () => { editor.focus(); editor.applyBlockStyle(style.value); schedule(); });

  link.addEventListener("click", () => {
    address.value = saved?.href || "";
    main.classList.add("hidden");
    linkRow.classList.remove("hidden");
    address.focus();
  });
  function finishLink(apply) {
    const value = address.value.trim();
    // The selection moved into the input; the editor restores it from the saved offsets via a re-read.
    if (apply && !editor.applyLink(value)) { address.classList.add("invalid"); return; }
    address.classList.remove("invalid");
    hide();
    editor.focus();
  }
  confirm.addEventListener("click", () => finishLink(true));
  cancel.addEventListener("click", () => finishLink(false));
  address.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); finishLink(true); }
    if (event.key === "Escape") { event.preventDefault(); finishLink(false); }
  });
  return { hide };
}
