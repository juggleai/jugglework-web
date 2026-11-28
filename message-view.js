import { h, icon } from "./dom-utils.js";
import { createMarkdownView, renderMarkdown } from "./markdown.js";
import { highlight, languageFor } from "./highlight.js";
import { parseDraft } from "./markdown-draft.js";

export function domKey(value) { return encodeURIComponent(value); }

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", { class: "clip-offscreen", "aria-hidden": "true", tabindex: "-1" });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

function codeBlock(block) {
  const copy = h("button", { type: "button", class: "code-copy", "aria-label": "复制代码", title: "复制代码" }, icon("copy"), h("span", { text: "复制代码" }));
  copy.addEventListener("click", async () => {
    const ok = await copyText(block.text);
    const text = copy.querySelector("span");
    copy.replaceChild(icon(ok ? "check" : "alert"), copy.querySelector("svg"));
    text.textContent = ok ? "已复制" : "复制失败";
    window.setTimeout(() => { copy.replaceChild(icon("copy"), copy.querySelector("svg")); text.textContent = "复制代码"; }, 1400);
  });
  return h("div", { class: "code-block" },
    h("div", { class: "code-head" }, copy),
    h("pre", {}, highlightedCode(block)));
}

/** <code> whose children are token spans; every span's content is set with textContent only. */
function highlightedCode(block) {
  const code = document.createElement("code");
  if (languageFor(block.lang)) code.dataset.lang = languageFor(block.lang);
  for (const token of highlight(block.text, block.lang)) {
    if (token.type === "plain") { code.append(document.createTextNode(token.text)); continue; }
    const span = document.createElement("span");
    span.className = `tok-${token.type}`;
    span.textContent = token.text;
    code.append(span);
  }
  return code;
}

export function markdownNode(text) {
  return renderMarkdown(text, { renderCode: codeBlock });
}

/** Incrementally updatable markdown: finished blocks keep their DOM while the unfinished tail is rebuilt. */
export function createStreamingMarkdown() {
  return createMarkdownView({ renderCode: codeBlock });
}

const TOOL_STATUS = { pending: "等待", running: "运行中", completed: "完成", failed: "失败" };

export function createPartNode(part) {
  const key = domKey(String(part.id ?? part.type));
  if (part.type === "tool") {
    const status = TOOL_STATUS[part.status] || part.status;
    return h("div", { class: `tool-card ${part.status}`, dataset: { partId: key } },
      h("span", { class: "tool-status", "aria-label": status }, part.status === "running" ? h("span", { class: "spinner" }) : icon(part.status === "failed" ? "alert" : part.status === "completed" ? "check" : "tool")),
      h("span", { class: "tool-name", text: part.name }),
      part.title ? h("span", { class: "tool-title", text: part.title }) : null,
      h("span", { class: "tool-state", text: status }));
  }
  if (part.type === "file") {
    return h("div", { class: "tool-card completed", dataset: { partId: key } },
      h("span", { class: "tool-status" }, icon("tool")),
      h("span", { class: "tool-name", text: part.filename }),
      h("span", { class: "tool-state", text: part.mime }));
  }
  if (part.type === "reasoning") {
    const body = h("div", { class: "reasoning-body" }, markdownNode(part.text));
    return h("details", { class: "reasoning", dataset: { partId: key } }, h("summary", {}, icon("chevron-right", "chev"), h("span", { text: "思考过程" })), body);
  }
  const view = createStreamingMarkdown();
  view.update(typeof part.text === "string" ? part.text : "");
  const node = h("div", { class: "message-part text", dataset: { partId: key } }, view.element);
  views.set(node, view);
  return node;
}

const views = new WeakMap();

/** Same shape as desktop's formatMessageTimestamp: time today, "Mon D, time" otherwise. */
export function formatMessageTime(value, now = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString("zh-CN", { hour: "numeric", minute: "2-digit", hour12: false });
  if (date.toDateString() === now.toDateString()) return time;
  const day = date.toLocaleDateString("zh-CN", { month: "short", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${day} ${time}`;
}

function timeNode(message) {
  const stamp = message.completedAt || message.createdAt;
  const text = stamp ? formatMessageTime(stamp) : "";
  if (!text) return null;
  const date = new Date(stamp);
  return h("span", { class: "msg-time", title: Number.isNaN(date.getTime()) ? "" : date.toLocaleString("zh-CN"), text });
}

function textOf(message) {
  return message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
}

/**
 * options.onRegenerate(message) adds a "重新生成" action; options.status adds a footer note.
 * Returns <article data-message-id>. Parts are individually keyed so streaming updates can replace one node.
 */
/** User text keeps its line breaks; headings, lists, bold, italic, code and links render like the composer shows them. */
function userBubble(text) {
  const bubble = h("div", { class: "bubble" });
  if (!/[*`]|\]\(|^[ \t]*(?:#{1,3}\s|[-+]\s|\d+[.)])/m.test(text)) { bubble.textContent = text; return bubble; }
  const list = (type) => h(type === "number" ? "ol" : "ul");
  let open = null;
  for (const block of parseDraft(text)) {
    if (block.type === "bullet" || block.type === "number") {
      if (!open || open.type !== block.type) { open = { type: block.type, node: list(block.type) }; if (block.type === "number" && block.start > 1) open.node.start = block.start; bubble.append(open.node); }
      const li = h("li"); appendInlineRuns(li, block.runs); open.node.append(li);
      continue;
    }
    open = null;
    const node = /^h[123]$/.test(block.type) ? h(block.type) : h("div", { class: "bubble-line" });
    appendInlineRuns(node, block.runs);
    bubble.append(node);
  }
  return bubble;
}

function appendInlineRuns(parent, runs) {
  for (const run of runs) {
    let node = document.createTextNode(run.text);
    if (run.code) { const el = document.createElement("code"); el.append(node); node = el; }
    if (run.italic) { const el = document.createElement("em"); el.append(node); node = el; }
    if (run.bold) { const el = document.createElement("strong"); el.append(node); node = el; }
    if (run.href) { const el = document.createElement("a"); el.href = run.href; el.target = "_blank"; el.rel = "noopener noreferrer"; el.className = "composer-rich-link"; el.append(node); node = el; }
    parent.append(node);
  }
}

export function createMessageNode(message, options = {}) {
  const article = h("article", { class: `message message-${message.role}`, dataset: { messageId: domKey(message.id) } });
  if (message.role === "user") {
    article.append(userBubble(textOf(message)));
    const copy = actionButton("copy", "复制", async (button) => flash(button, await copyText(textOf(message))));
    article.append(h("div", { class: "msg-actions" }, timeNode(message), copy));
    return article;
  }
  if (message.role !== "assistant") {
    article.classList.add("message-muted");
    for (const part of message.parts) article.append(createPartNode(part));
    return article;
  }
  const body = h("div", { class: "assistant-body" });
  for (const part of message.parts) body.append(createPartNode(part));
  article.append(body);
  appendAssistantFooter(article, message, options);
  return article;
}

export function appendAssistantFooter(article, message, options = {}) {
  article.querySelector(":scope > .msg-footer")?.remove();
  article.querySelector(":scope > .msg-actions")?.remove();
  const streaming = message.status === "streaming" || message.status === "pending";
  article.classList.toggle("is-streaming", streaming);
  if (streaming) {
    article.append(h("div", { class: "msg-footer" }, h("div", { class: "live-activity", role: "status", "aria-live": "polite" }, h("span", { class: "live-activity-text", text: "生成回复中..." }))));
    return;
  }
  const notes = [];
  if (message.status === "partial") notes.push("回答已中断，以上为已生成的部分内容。");
  if (message.status === "failed") notes.push(options.errorText || "生成失败。");
  const actions = [];
  const hasText = message.parts.some((part) => part.type === "text" && part.text);
  if (hasText) actions.push(actionButton("copy", "复制", async (button) => flash(button, await copyText(textOf(message)))));
  if (options.onRegenerate) actions.push(actionButton("refresh", "重新生成", () => options.onRegenerate(message)));
  if (notes.length) article.append(h("div", { class: "msg-note", text: notes.join(" ") }));
  if (actions.length) article.append(h("div", { class: "msg-actions" }, actions, timeNode(message)));
}

function actionButton(iconName, label, onClick) {
  const button = h("button", { type: "button", class: "msg-action", "aria-label": label, "data-tip": label }, icon(iconName));
  button.addEventListener("click", () => onClick(button));
  return button;
}

function flash(button, ok) {
  const original = button.title;
  button.classList.add(ok ? "ok" : "bad");
  button.title = ok ? "已复制" : "复制失败";
  window.setTimeout(() => { button.classList.remove("ok", "bad"); button.title = original; }, 1200);
}

/**
 * Replaces one part in place (or appends it). A text part that already exists is patched through its markdown
 * view, so unchanged blocks are not rebuilt; every other kind of part is replaced.
 */
export function upsertPartNode(article, part) {
  const body = article.querySelector(".assistant-body") || article;
  const prior = body.querySelector(`[data-part-id="${CSS.escape(domKey(part.id))}"]`);
  const view = prior && views.get(prior);
  if (view && part.type === "text") { view.update(part.text); return; }
  const wasOpen = prior?.tagName === "DETAILS" ? prior.open : false;
  const node = createPartNode(part);
  if (node.tagName === "DETAILS" && wasOpen) node.open = true;
  if (prior) prior.replaceWith(node); else body.append(node);
}

/**
 * Streams text into an existing assistant message without rebuilding its finished blocks.
 * Returns false when the message has no text part yet, so the caller can fall back to a full render.
 */
export function patchStreamingMessage(article, message) {
  const body = article.querySelector(".assistant-body");
  if (!body) return false;
  let handled = true;
  for (const part of message.parts) {
    const node = body.querySelector(`[data-part-id="${CSS.escape(domKey(String(part.id ?? part.type)))}"]`);
    const view = node && views.get(node);
    if (part.type === "text" && view) view.update(part.text);
    else handled = false;
  }
  return handled;
}
