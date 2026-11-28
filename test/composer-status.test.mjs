import assert from "node:assert/strict";
import { test } from "node:test";

import { accessModeView, contextUsage, estimateMessagesTokens, estimateTextTokens, formatTokenCount, remoteCurrentModel, remoteEffortOptions, sortEfforts } from "../composer-status.js";

test("token estimate matches desktop's heuristic", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("abcd"), 1);
  assert.equal(estimateTextTokens("你好"), 2);
  assert.equal(estimateTextTokens("ab cd"), 2); // 4 letters + one space = 4.25/4 rounded up
});

test("message estimate adds overheads and skips superseded answers", () => {
  const messages = [
    { role: "user", parts: [{ type: "text", text: "你好" }] },
    { role: "assistant", current: false, parts: [{ type: "text", text: "旧回答".repeat(50) }] },
    { role: "assistant", parts: [{ type: "text", text: "abcd" }] },
  ];
  assert.equal(estimateMessagesTokens(messages), (2 + 2 + 4) + (1 + 2 + 4));
  assert.equal(estimateMessagesTokens([{ role: "user", parts: [] }]), 0);
});

test("token counts format compactly", () => {
  assert.deepEqual([0, 999, 1000, 12_500, 200_000, 1_000_000, 1_250_000].map(formatTokenCount), ["0", "999", "1K", "13K", "200K", "1M", "1.3M"]);
});

test("context usage reports a percentage only when the limit is known", () => {
  const known = contextUsage([{ role: "user", parts: [{ type: "text", text: "a".repeat(400) }] }], 1000);
  assert.equal(known.used, 100 + 2 + 4);
  assert.ok(Math.abs(known.percentage - 10.6) < 0.01);
  assert.match(known.label, /^10\.6% · 106 \/ 1K$/);
  const unknown = contextUsage([], 0, "你好");
  assert.equal(unknown.percentage, null);
  assert.match(unknown.label, /未提供上下文上限/);
  assert.equal(contextUsage([{ role: "user", parts: [{ type: "text", text: "x".repeat(40000) }] }], 100).percentage, 100);
});

test("effort levels sort low to high", () => {
  assert.deepEqual(sortEfforts(["high", "custom", "low", "xhigh", "medium", "low"]), ["low", "medium", "high", "xhigh", "custom"]);
});

test("remote effort options come from the snapshot for the current model only", () => {
  const snapshot = { modelVariants: [{ providerID: "p", modelID: "m", variants: ["high", "low"] }], modelPreference: { mode: "explicit", model: { providerID: "p", modelID: "m" } } };
  assert.deepEqual(remoteEffortOptions(snapshot, remoteCurrentModel(snapshot)), ["low", "high"]);
  assert.deepEqual(remoteEffortOptions(snapshot, { providerID: "p", modelID: "other" }), []);
  assert.equal(remoteCurrentModel({ modelPreference: { mode: "auto", model: null } }), null);
  assert.deepEqual(remoteEffortOptions({}, null), []);
});

test("access mode view names every effective state", () => {
  assert.equal(accessModeView(null), null);
  const view = (effectiveMode, requestedMode = "full-access") => accessModeView({ requestedMode, effectiveMode });
  assert.deepEqual([view("request-approval", "request-approval").label, view("full-access").label, view("full-access-paused").label, view("full-access-suspended").label], ["请求审批", "完全访问", "完全访问已暂停", "完全访问已挂起"]);
  assert.equal(view("request-approval", "request-approval").warning, false);
  assert.equal(view("full-access").warning, true);
  assert.equal(view("full-access-paused").fullAccessRequested, true);
});
