// DOM-free helpers for the Cloud quick-chat surface (/v1/chat/*).
import { draftPlainText, parseDraft } from "./markdown-draft.js";

/** The server titles a chat with the first characters of the first message, which may carry Markdown markers. */
export function plainTitle(title) {
  const text = draftPlainText(parseDraft(String(title ?? ""))).replace(/\s+/g, " ").trim();
  return text || String(title ?? "").trim();
}

export const TERMINAL_RUN_EVENTS = new Set(["run.completed", "run.failed", "run.cancelled", "run.interrupted"]);
export const ACTIVE_RUN_STATUSES = new Set(["queued", "running"]);

export function isTerminalRunEvent(type) {
  return TERMINAL_RUN_EVENTS.has(type);
}

export function messageText(message) {
  if (!message || !Array.isArray(message.parts)) return "";
  return message.parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("");
}

/** The server keeps superseded regenerated answers with current=false; the UI shows only the current branch. */
export function visibleMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message && message.current !== false && (message.role === "user" || message.role === "assistant"))
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

export function lastUserMessage(messages) {
  const visible = visibleMessages(messages);
  for (let i = visible.length - 1; i >= 0; i -= 1) if (visible[i].role === "user") return visible[i];
  return null;
}

export function lastAssistantMessage(messages) {
  const visible = visibleMessages(messages);
  for (let i = visible.length - 1; i >= 0; i -= 1) if (visible[i].role === "assistant") return visible[i];
  return null;
}

function withText(message, mutate) {
  const parts = Array.isArray(message.parts) ? message.parts.map((part) => ({ ...part })) : [];
  let index = parts.findIndex((part) => part.type === "text");
  if (index < 0) { parts.push({ type: "text", text: "" }); index = parts.length - 1; }
  parts[index].text = mutate(parts[index].text || "");
  return { ...message, parts };
}

/**
 * Applies one SSE envelope to a message array. Returns { messages, terminal, snapshotRequired }.
 * Unknown event types are ignored so older web builds keep working when the server adds events.
 */
export function applyChatEvent(messages, envelope) {
  const type = envelope?.type;
  const data = envelope?.data || {};
  const result = { messages, terminal: null, snapshotRequired: false };
  if (type === "snapshot.required") { result.snapshotRequired = true; return result; }
  if (type === "run.started") {
    result.messages = messages.map((message) => (message.id === data.messageId ? { ...message, status: "streaming" } : message));
  } else if (type === "message.delta" && typeof data.text === "string") {
    let found = false;
    result.messages = messages.map((message) => {
      if (message.id !== data.messageId) return message;
      found = true;
      return { ...withText(message, (text) => text + data.text), status: "streaming" };
    });
    if (!found) result.snapshotRequired = true;
  } else if (type === "tool.search.started" && typeof data.query === "string") {
    // Live progress only. The finished search arrives as a "sources" part with the completed event.
    result.messages = messages.map((message) => (message.id === data.messageId ? { ...message, status: "streaming", searching: { callId: data.callId, query: data.query } } : message));
  } else if (type === "tool.search.completed" && typeof data.callId === "string") {
    let found = false;
    result.messages = messages.map((message) => {
      if (message.id !== data.messageId) return message;
      found = true;
      const parts = Array.isArray(message.parts) ? message.parts.filter((part) => !(part.type === "sources" && part.callId === data.callId)) : [];
      parts.push({ type: "sources", callId: data.callId, query: String(data.query ?? ""), status: String(data.status ?? ""), items: Array.isArray(data.items) ? data.items : [] });
      const { searching, ...rest } = message;
      return { ...rest, parts, status: "streaming" };
    });
    if (!found) result.snapshotRequired = true;
  } else if (type === "message.completed") {
    result.messages = messages.map((message) => (message.id === data.messageId ? { ...message, status: "completed" } : message));
  } else if (isTerminalRunEvent(type)) {
    result.terminal = type.slice(4);
    result.messages = messages.map((message) => {
      if (message.id !== data.messageId || message.status === "completed") return message;
      return { ...message, status: messageText(message) ? "partial" : "failed" };
    });
  }
  return result;
}

const DAY = 86_400_000;

/** Groups conversations (already ordered newest first) the way the desktop sidebar does. */
export function groupConversations(items, now = Date.now()) {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const buckets = [
    { key: "today", label: "今天", items: [] },
    { key: "yesterday", label: "昨天", items: [] },
    { key: "week", label: "近 7 天", items: [] },
    { key: "month", label: "近 30 天", items: [] },
    { key: "older", label: "更早", items: [] },
  ];
  for (const item of items) {
    const time = Date.parse(item.updatedAt);
    const bucket = !Number.isFinite(time) || time < today - 30 * DAY ? 4
      : time >= today ? 0
      : time >= today - DAY ? 1
      : time >= today - 7 * DAY ? 2
      : 3;
    buckets[bucket].items.push(item);
  }
  return buckets.filter((bucket) => bucket.items.length > 0);
}

const ERROR_TEXT = {
  chat_disabled: "快速对话在当前服务器上未启用。",
  model_unavailable: "所选模型当前不可用，请换一个模型。",
  run_active: "这个对话仍在生成回答，请稍后或先停止。",
  chat_capacity: "服务器正忙，请稍后重试。",
  idempotency_conflict: "这条消息的请求编号已被其他内容占用，请重新发送。",
  revision_conflict: "对话已在别处更新，请刷新后重试。",
  cursor_expired: "事件游标已过期，正在重新同步。",
  forbidden: "你没有访问这个对话的权限。",
  web_search_unavailable: "当前组织未开启联网搜索，请关闭搜索后重试。",
  not_found: "对话不存在或已被删除。",
};

export function describeChatError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (ERROR_TEXT[code]) return ERROR_TEXT[code];
  return error instanceof Error && error.message ? error.message : "请求失败，请稍后重试。";
}

export function utf8Length(value) {
  return new TextEncoder().encode(String(value)).byteLength;
}

/**
 * One logical send keeps one client request id so a retry after an ambiguous network failure
 * cannot create a second user message. A different conversation or text starts a new attempt.
 */
export function createSendAttempts(createKey) {
  let current = null;
  return {
    begin(conversationId, text) {
      if (!current || current.conversationId !== conversationId || current.text !== text) {
        current = { conversationId, text, clientRequestId: createKey() };
      }
      return current;
    },
    settle() { current = null; },
    peek() { return current; },
  };
}
