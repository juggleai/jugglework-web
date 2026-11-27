import assert from "node:assert/strict";
import { test } from "node:test";
import { followChatRun } from "../quick-chat-stream.js";

const encoder = new TextEncoder();
function sse(...events) {
  const text = events.map((e) => `id: ${e.sequence}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(text)); c.close(); } }), { status: 200 });
}
const ev = (sequence, type, data = {}) => ({ sequence, type, data });
const noWait = () => Promise.resolve();

test("delivers events in order and stops at a terminal event", async () => {
  const seen = [];
  const result = await followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait,
    fetchImpl: async () => sse(ev(1, "run.started"), ev(2, "message.delta"), ev(3, "run.completed")),
    onEvent: (e) => { seen.push(e.sequence); },
  });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(result.outcome, "terminal");
  assert.equal(result.lastSequence, 3);
});

test("resumes from the last sequence after a dropped connection and skips replays", async () => {
  const urls = [];
  let call = 0;
  const seen = [];
  const result = await followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait,
    fetchImpl: async (url) => {
      urls.push(new URL(url).searchParams.get("after"));
      call += 1;
      if (call === 1) return sse(ev(1, "run.started"), ev(2, "message.delta"));
      if (call === 2) throw new TypeError("network down");
      return sse(ev(2, "message.delta"), ev(3, "message.delta"), ev(4, "run.completed"));
    },
    onEvent: (e) => { seen.push(e.sequence); },
  });
  assert.deepEqual(seen, [1, 2, 3, 4]);
  assert.equal(result.outcome, "terminal");
  assert.deepEqual(urls.slice(0, 2), ["0", "2"]);
});

test("a stream that ends without a terminal event is reported, not looped forever", async () => {
  const result = await followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait,
    fetchImpl: async () => sse(ev(1, "run.started")),
    onEvent: () => {},
  });
  assert.equal(result.outcome, "ended");
});

test("snapshot.required and HTTP 410 ask the caller for a snapshot", async () => {
  const required = await followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait,
    fetchImpl: async () => new Response("event: snapshot.required\ndata: {}\n\n", { status: 200 }),
    onEvent: () => {},
  });
  assert.equal(required.outcome, "snapshot");
  const gone = await followChatRun({ url: "https://x.test/events", headers: {}, wait: noWait, fetchImpl: async () => new Response("", { status: 410 }), onEvent: () => {} });
  assert.equal(gone.outcome, "snapshot");
});

test("authorization failures are permanent and not retried", async () => {
  let calls = 0;
  await assert.rejects(followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait,
    fetchImpl: async () => { calls += 1; return new Response("", { status: 401 }); },
    onEvent: () => {},
  }), /rejected/);
  assert.equal(calls, 1);
});

test("transient failures stop after the retry budget", async () => {
  let calls = 0;
  await assert.rejects(followChatRun({
    url: "https://x.test/events", headers: {}, wait: noWait, maxRetries: 2,
    fetchImpl: async () => { calls += 1; throw new TypeError("offline"); },
    onEvent: () => {},
  }), /offline/);
  assert.equal(calls, 3);
});

test("aborting returns quietly", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await followChatRun({ url: "https://x.test/events", headers: {}, signal: controller.signal, fetchImpl: async () => { throw new Error("unreachable"); }, onEvent: () => {} });
  assert.equal(result.outcome, "aborted");
});
