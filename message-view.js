import { h, icon } from "./dom-utils.js";
import { createMarkdownView, renderMarkdown } from "./markdown.js";
import { highlight, languageFor } from "./highlight.js";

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
  const label = h("span", { class: "code-lang", text: block.lang || "text" });
  const copy = h("button", { type: "button", class: "code-copy", "aria-label": "复制代码" }, icon("copy"), h("span", { text: "复制" }));
  copy.addEventListener("click", async () => {
    const ok = await copyText(block.text);
    const text = copy.querySelector("span");
    text.textContent = ok ? "已复制" : "复制失败";
    window.setTimeout(() => { text.textContent = "复制"; }, 1400);
  });
  return h("div", { class: "code-block" },
    h("div", { class: "code-head" }, label, copy),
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

function textOf(message) {
  return message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
}

/**
 * options.onRegenerate(message) adds a "重新生成" action; options.status adds a footer note.
 * Returns <article data-message-id>. Parts are individually keyed so streaming updates can replace one node.
 */
export function createMessageNode(message, options = {}) {
  const article = h("article", { class: `message message-${message.role}`, dataset: { messageId: domKey(message.id) } });
  if (message.role === "user") {
    article.append(h("div", { class: "bubble", text: textOf(message) }));
    const copy = actionButton("copy", "复制", async (button) => flash(button, await copyText(textOf(message))));
    article.append(h("div", { class: "msg-actions" }, copy));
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
    article.append(h("div", { class: "msg-footer" }, h("span", { class: "typing", "aria-label": "正在生成" }, h("i"), h("i"), h("i"))));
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
  if (actions.length) article.append(h("div", { class: "msg-actions" }, actions));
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
