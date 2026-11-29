import assert from "node:assert/strict";
import { test } from "node:test";
import { applyChatEvent } from "../chat-state.js";
import { hostOf, numberedSources, safeWebUrl, searchNotes, searchingQuery, splitCitations } from "../web-search.js";

const assistant = { id: "a1", role: "assistant", sequence: 2, current: true, parts: [], status: "streaming" };
const item = (n, url = `https://site${n}.example.com/page`) => ({ title: `标题${n}`, url, siteName: `站点${n}`, date: "2026-11-01", snippet: `摘要${n}` });

test("only http and https result URLs become links", () => {
  assert.equal(safeWebUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeWebUrl("http://example.com"), "http://example.com/");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "//evil.example", "https://user:pw@example.com/", "", null, "not a url"]) {
    assert.equal(safeWebUrl(bad), "", String(bad));
  }
  assert.equal(hostOf("https://www.example.com/x"), "example.com");
});

test("sources are numbered across searches and unsafe items keep their number", () => {
  const message = {
    parts: [
      { type: "text", text: "答案" },
      { type: "sources", callId: "c1", query: "a", status: "ok", items: [item(1), item(2, "javascript:alert(1)")] },
      { type: "sources", callId: "c2", query: "b", status: "ok", items: [item(3)] },
    ],
  };
  const sources = numberedSources(message);
  assert.deepEqual(sources.map((source) => source.number), [1, 3], "the dropped second result still takes number 2");
  assert.equal(sources[0].title, "标题1");
  assert.equal(sources[1].site, "站点3");
});

test("a search that found nothing has a note and no sources", () => {
  const message = { parts: [{ type: "sources", callId: "c1", query: "a", status: "empty", items: [] }, { type: "sources", callId: "c2", query: "b", status: "failed" }, { type: "sources", status: "failed" }] };
  assert.equal(numberedSources(message).length, 0);
  assert.deepEqual(searchNotes(message), ["没有找到相关结果", "搜索失败，以下回答未使用搜索结果"]);
});

test("only citations that match a source become links", () => {
  const sources = numberedSources({ parts: [{ type: "sources", status: "ok", items: [item(1), item(2)] }] });
  const pieces = splitCitations("据报道[1]，另有说法[2][7]。", sources);
  assert.deepEqual(pieces.filter((piece) => piece.citation).map((piece) => piece.citation.number), [1, 2]);
  assert.equal(pieces.map((piece) => piece.text ?? `{${piece.citation.number}}`).join(""), "据报道{1}，另有说法{2}[7]。", "[7] has no source and stays text");
  assert.deepEqual(splitCitations("没有引用", sources), [{ text: "没有引用" }]);
});

test("search events show progress, then attach sources to the message", () => {
  let messages = [assistant];
  let result = applyChatEvent(messages, { type: "tool.search.started", data: { messageId: "a1", callId: "c1", query: "今天 新闻" } });
  messages = result.messages;
  assert.equal(searchingQuery(messages[0]), "今天 新闻");
  assert.equal(messages[0].status, "streaming");

  result = applyChatEvent(messages, { type: "tool.search.completed", data: { messageId: "a1", callId: "c1", query: "今天 新闻", status: "ok", items: [item(1)] } });
  messages = result.messages;
  assert.equal(searchingQuery(messages[0]), "", "progress clears when the search completes");
  assert.equal(messages[0].parts.filter((part) => part.type === "sources").length, 1);
  assert.equal(numberedSources(messages[0])[0].url, "https://site1.example.com/page");

  // A replayed completion for the same call replaces its sources instead of duplicating them.
  const replay = applyChatEvent(messages, { type: "tool.search.completed", data: { messageId: "a1", callId: "c1", query: "今天 新闻", status: "ok", items: [item(1)] } });
  assert.equal(replay.messages[0].parts.filter((part) => part.type === "sources").length, 1);
  assert.equal(assistant.parts.length, 0, "inputs are not mutated");
});

test("text deltas keep arriving after sources were attached", () => {
  let messages = [assistant];
  messages = applyChatEvent(messages, { type: "tool.search.completed", data: { messageId: "a1", callId: "c1", query: "q", status: "ok", items: [item(1)] } }).messages;
  messages = applyChatEvent(messages, { type: "message.delta", data: { messageId: "a1", text: "你好" } }).messages;
  assert.equal(messages[0].parts.find((part) => part.type === "text").text, "你好");
  assert.equal(messages[0].parts.filter((part) => part.type === "sources").length, 1);
});

test("a search event for an unknown message asks for a snapshot", () => {
  assert.equal(applyChatEvent([assistant], { type: "tool.search.completed", data: { messageId: "missing", callId: "c1", status: "ok", items: [] } }).snapshotRequired, true);
});
