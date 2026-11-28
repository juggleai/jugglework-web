import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyChatEvent, createSendAttempts, describeChatError, groupConversations,
  isTerminalRunEvent, lastAssistantMessage, lastUserMessage, messageText, visibleMessages,
} from "../chat-state.js";

const user = { id: "u1", role: "user", sequence: 1, current: true, parts: [{ type: "text", text: "hi" }], status: "completed" };
const assistant = { id: "a1", role: "assistant", sequence: 2, current: true, parts: [], status: "pending" };

test("deltas append to the assistant text and mark it streaming", () => {
  let messages = [user, assistant];
  messages = applyChatEvent(messages, { type: "run.started", data: { messageId: "a1" } }).messages;
  messages = applyChatEvent(messages, { type: "message.delta", data: { messageId: "a1", text: "你" } }).messages;
  messages = applyChatEvent(messages, { type: "message.delta", data: { messageId: "a1", text: "好" } }).messages;
  assert.equal(messageText(messages[1]), "你好");
  assert.equal(messages[1].status, "streaming");
  assert.equal(user.parts[0].text, "hi", "inputs are not mutated");
  assert.equal(assistant.parts.length, 0);
});

test("a delta for an unknown message asks for a snapshot", () => {
  const result = applyChatEvent([user], { type: "message.delta", data: { messageId: "missing", text: "x" } });
  assert.equal(result.snapshotRequired, true);
});

test("completion and terminal events set final statuses", () => {
  const streaming = [user, { ...assistant, status: "streaming", parts: [{ type: "text", text: "部分" }] }];
  assert.equal(applyChatEvent(streaming, { type: "message.completed", data: { messageId: "a1" } }).messages[1].status, "completed");
  const cancelled = applyChatEvent(streaming, { type: "run.cancelled", data: { messageId: "a1" } });
  assert.equal(cancelled.terminal, "cancelled");
  assert.equal(cancelled.messages[1].status, "partial");
  const empty = applyChatEvent([user, { ...assistant, status: "streaming" }], { type: "run.failed", data: { messageId: "a1" } });
  assert.equal(empty.terminal, "failed");
  assert.equal(empty.messages[1].status, "failed");
});

test("a completed message is not downgraded by a late terminal event", () => {
  const done = [user, { ...assistant, status: "completed", parts: [{ type: "text", text: "ok" }] }];
  assert.equal(applyChatEvent(done, { type: "run.completed", data: { messageId: "a1" } }).messages[1].status, "completed");
});

test("unknown events and snapshot.required are handled safely", () => {
  const messages = [user, assistant];
  assert.equal(applyChatEvent(messages, { type: "future.thing", data: {} }).messages, messages);
  assert.equal(applyChatEvent(messages, { type: "snapshot.required" }).snapshotRequired, true);
  assert.equal(isTerminalRunEvent("run.started"), false);
  assert.equal(isTerminalRunEvent("run.interrupted"), true);
});

test("only the current branch is visible, in sequence order", () => {
  const old = { ...assistant, id: "a0", current: false, sequence: 2 };
  const fresh = { ...assistant, id: "a2", sequence: 3 };
  const system = { id: "s", role: "system", sequence: 0, parts: [] };
  const visible = visibleMessages([fresh, old, user, system]);
  assert.deepEqual(visible.map((m) => m.id), ["u1", "a2"]);
  assert.equal(lastUserMessage([user, fresh]).id, "u1");
  assert.equal(lastAssistantMessage([user, fresh]).id, "a2");
});

test("conversations group like the desktop sidebar", () => {
  const now = new Date("2026-11-27T15:00:00").getTime();
  const iso = (offsetHours) => new Date(now - offsetHours * 3_600_000).toISOString();
  const groups = groupConversations([
    { id: "1", updatedAt: iso(1) }, { id: "2", updatedAt: iso(20) }, { id: "3", updatedAt: iso(24 * 3) },
    { id: "4", updatedAt: iso(24 * 20) }, { id: "5", updatedAt: iso(24 * 90) },
  ], now);
  assert.deepEqual(groups.map((g) => g.key), ["today", "yesterday", "week", "month", "older"]);
  assert.deepEqual(groups.flatMap((g) => g.items.map((i) => i.id)), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(groupConversations([], now), []);
});

test("one logical send keeps one request id until it settles", () => {
  let n = 0;
  const attempts = createSendAttempts(() => `key-${++n}`);
  const first = attempts.begin("c1", "hello");
  assert.equal(attempts.begin("c1", "hello").clientRequestId, first.clientRequestId);
  assert.notEqual(attempts.begin("c1", "different").clientRequestId, first.clientRequestId);
  attempts.settle();
  assert.equal(attempts.peek(), null);
  assert.notEqual(attempts.begin("c1", "hello").clientRequestId, first.clientRequestId);
});

test("error codes map to readable Chinese text", () => {
  assert.match(describeChatError({ code: "model_unavailable" }), /模型/);
  assert.match(describeChatError({ code: "run_active" }), /生成/);
  assert.equal(describeChatError(new Error("boom")), "boom");
  assert.ok(describeChatError(null).length > 0);
});

import { plainTitle } from "../chat-state.js";

test("plainTitle strips Markdown markers from a server-generated title", () => {
  assert.equal(plainTitle("# 总结\n- 要点一\n- 要点二 **重点** 与 `code`\n请看 [文档](https://a.co)"), "总结 要点一 要点二 重点 与 code 请看 文档");
  assert.equal(plainTitle("普通标题"), "普通标题");
  assert.equal(plainTitle(""), "");
});
