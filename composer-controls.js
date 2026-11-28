// Composer status controls shared by quick chat and remote tasks, matching desktop's composer toolbar:
// access mode (permission-mode-select.tsx), reasoning effort (model-behavior-select.tsx) and the context
// ring (context-usage.tsx). Every control is real: it reads the session snapshot and sends the same
// remote operations desktop's own controller uses, and hides itself when the device does not advertise it.

import { h, icon } from "./dom-utils.js";
import { accessModeView, contextUsage, formatTokenCount } from "./composer-status.js";
import { effortLabel } from "./quick-chat.js";

const ACCESS_ROWS = [
  { value: "request-approval", label: "请求审批", icon: "shield", description: "遵循运行时权限策略。出现需要审批的请求时由你决定：允许一次、本会话一直允许或拒绝。" },
  { value: "full-access", label: "完全访问", icon: "warning", tone: "warn", description: "自动允许开启后产生的权限请求，作用于当前会话及其子任务。系统、组织与连接器限制仍然有效。" },
];

/** Dropdown rows for the access control, with the current requested mode checked. */
export function accessOptions(permissionMode) {
  return ACCESS_ROWS.map((row) => ({ ...row }));
}

/** What the access trigger shows: label, leading icon and tone, plus the value to mark as selected. */
export function accessTrigger(permissionMode) {
  const view = accessModeView(permissionMode);
  if (!view) return null;
  return {
    value: view.requestedMode,
    label: view.label,
    short: view.label,
    leadIcon: view.warning ? "warning" : "shield",
    tone: view.warning ? "warn" : "",
  };
}

/**
 * Fills the context ring and its pop-over. `usage` comes from composer-status.contextUsage().
 * The ring is amber because the web only has an estimate (no provider-reported token counts).
 */
export function renderContextRing(button, usage) {
  const ring = button.querySelector("#contextRing");
  const percent = usage.percentage ?? 0;
  ring.setAttribute("stroke-dasharray", `${Math.min(100, Math.max(0, percent))} 100`);
  button.dataset.source = "estimate";
  button.title = usage.label;
  button.setAttribute("aria-label", `上下文用量：${usage.label}`);
  button._usage = usage;
}

/** Opens the context detail pop-over next to the ring (desktop opens a dialog; this is the same content). */
export function openContextPopover(button) {
  closeContextPopover();
  const usage = button._usage;
  if (!usage) return;
  const bar = h("i");
  bar.style.setProperty("width", `${usage.limit > 0 ? Math.min(100, usage.percentage) : 0}%`);
  const pop = h("div", { class: "context-pop", role: "dialog", "aria-label": "上下文用量", id: "contextPopover" },
    h("h4", { text: "上下文用量" }),
    h("p", { class: "cp-sub", text: "当前有效上下文" }),
    h("div", { class: "cp-big" },
      h("strong", { text: usage.percentage === null ? "—" : `${usage.percentage.toFixed(1)}%` }),
      h("span", { text: `已使用 ${formatTokenCount(usage.used)}${usage.limit > 0 ? ` / ${formatTokenCount(usage.limit)}` : ""}` })),
    usage.limit <= 0 ? h("div", { class: "cp-warn", text: "模型未提供上下文上限" }) : null,
    h("div", { class: "cp-bar" }, bar),
    h("p", { class: "cp-note", text: "根据已加载的对话内容估算。隐藏的系统提示词、工具 Schema、技能、MCP 定义和提供商分词方式会影响最终结果。" }));
  document.body.append(pop);
  const box = button.getBoundingClientRect();
  const width = pop.offsetWidth;
  pop.style.setProperty("left", `${Math.max(8, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 8))}px`);
  pop.style.setProperty("top", `${Math.max(8, box.top - pop.offsetHeight - 8)}px`);
  button.setAttribute("aria-expanded", "true");
  const outside = (event) => { if (!pop.contains(event.target) && !button.contains(event.target)) closeContextPopover(); };
  const key = (event) => { if (event.key === "Escape") closeContextPopover(); };
  pop._cleanup = () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key); };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", key);
}

export function closeContextPopover() {
  const pop = document.getElementById("contextPopover");
  if (!pop) return;
  pop._cleanup?.();
  pop.remove();
  document.getElementById("contextButton")?.setAttribute("aria-expanded", "false");
}

/** Reasoning-effort dropdown rows for a list of level names, led by the provider default. */
export function effortRows(levels) {
  return [{ value: "", label: "默认", short: "默认" }, ...levels.map((value) => ({ value, label: effortLabel(value), short: effortLabel(value) }))];
}
