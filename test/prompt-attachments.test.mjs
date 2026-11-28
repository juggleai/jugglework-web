import assert from "node:assert/strict";
import { test } from "node:test";

import { addImageAttachment, attachmentFilename, base64DecodedBytes, buildPromptRequest, drawAvailability, removeAttachment } from "../prompt-attachments.js";
import { exportScale, newStroke } from "../sketch-canvas.js";

const png = (size = 8) => `data:image/png;base64,${Buffer.alloc(size, 1).toString("base64")}`;

test("base64 length maps to decoded bytes, padding included", () => {
  for (const size of [1, 2, 3, 4, 5, 100]) assert.equal(base64DecodedBytes(Buffer.alloc(size, 7).toString("base64")), size);
});

test("filenames never carry separators or control characters", () => {
  const now = new Date(2026, 10, 28, 9, 5, 7);
  assert.equal(attachmentFilename("", "image/png", now), "sketch-20261128-090507.png");
  assert.equal(attachmentFilename("a/b\\c.png", "image/png", now), "abc.png");
  assert.equal(attachmentFilename("..", "image/jpeg", now), "sketch-20261128-090507.jpg");
  assert.equal(attachmentFilename("x\u0000y\n.png", "image/png", now), "xy.png");
  assert.equal([...attachmentFilename("长".repeat(400), "image/png", now)].length, 120);
});

test("attachments are validated against the protocol limits", () => {
  assert.match(addImageAttachment([], { dataUrl: "data:text/html;base64,AAAA", id: "1" }).error, /PNG/);
  assert.match(addImageAttachment([], { dataUrl: "http://example.test/a.png", id: "1" }).error, /PNG/);
  assert.match(addImageAttachment([], { dataUrl: "data:image/png;base64,", id: "1" }).error, /PNG/);
  const one = addImageAttachment([], { dataUrl: png(), id: "1" });
  assert.equal(one.attachments.length, 1);
  assert.equal(one.attachments[0].mime, "image/png");
  assert.equal(one.attachments[0].bytes, 8);
  let list = one.attachments;
  list = addImageAttachment(list, { dataUrl: png(), id: "2" }).attachments;
  list = addImageAttachment(list, { dataUrl: png(), id: "3" }).attachments;
  assert.equal(list.length, 3);
  assert.match(addImageAttachment(list, { dataUrl: png(), id: "4" }).error, /最多/);
  assert.match(addImageAttachment([], { dataUrl: png(11 * 1024 * 1024), id: "x" }).error, /10 MB/);
  const big = addImageAttachment([], { dataUrl: png(9 * 1024 * 1024), id: "a" }).attachments;
  const bigger = addImageAttachment(big, { dataUrl: png(9 * 1024 * 1024), id: "b" }).attachments;
  assert.match(addImageAttachment(bigger, { dataUrl: png(4 * 1024 * 1024), id: "c" }).error, /20 MB/);
  assert.deepEqual(removeAttachment(list, "2").map((item) => item.id), ["1", "3"]);
});

test("text-only prompts stay on the v1 shape", () => {
  const request = buildPromptRequest({ workspaceId: "w", sessionId: "s", text: "hi", whenBusy: "reject", extra: { variant: "high" } });
  assert.equal(request.payloadVersion, 1);
  assert.deepEqual(request.arguments, { workspaceId: "w", sessionId: "s", prompt: "hi", whenBusy: "reject", variant: "high" });
});

test("prompts with images become ordered v2 parts, text first", () => {
  const attachments = addImageAttachment([], { dataUrl: png(), id: "1", filename: "a.png" }).attachments;
  const request = buildPromptRequest({ workspaceId: "w", sessionId: "s", text: "看图", whenBusy: "reject", attachments });
  assert.equal(request.payloadVersion, 2);
  assert.equal(request.arguments.prompt, undefined);
  assert.deepEqual(request.arguments.parts.map((part) => part.type), ["text", "file"]);
  assert.deepEqual(request.arguments.parts[1], { type: "file", mime: "image/png", filename: "a.png", url: attachments[0].dataUrl });
  assert.ok(request.arguments.parts[1].url.startsWith("data:image/png;base64,"));
});

test("an image-only prompt carries no empty text part", () => {
  const attachments = addImageAttachment([], { dataUrl: png(), id: "1" }).attachments;
  const request = buildPromptRequest({ workspaceId: "w", sessionId: "s", text: "  ", whenBusy: "reject", attachments });
  assert.deepEqual(request.arguments.parts.map((part) => part.type), ["file"]);
});

test("drawing is gated by mode, version, encryption and run state", () => {
  const ok = { nav: "remote", hasSession: true, supportsV2: true, encrypted: false, busy: false };
  assert.equal(drawAvailability(ok).enabled, true);
  assert.match(drawAvailability({ ...ok, nav: "chat" }).reason, /快速对话/);
  assert.equal(drawAvailability({ ...ok, hasSession: false }).enabled, false);
  assert.match(drawAvailability({ ...ok, encrypted: true }).reason, /加密/);
  assert.match(drawAvailability({ ...ok, supportsV2: false }).reason, /Desktop 版本/);
  assert.match(drawAvailability({ ...ok, busy: true }).reason, /运行/);
});

test("export scale caps the longest edge and never upscales", () => {
  assert.equal(exportScale(800, 600), 1);
  assert.equal(exportScale(3200, 1000), 0.5);
  assert.equal(exportScale(1000, 4000), 0.4);
  assert.deepEqual(newStroke("pen", "#000", 4), { tool: "pen", color: "#000", width: 4, points: [] });
});
