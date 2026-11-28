import assert from "node:assert/strict";
import { test } from "node:test";

import { appendAttachments, checkTextFile, formatTextAttachment, isProbablyText } from "../text-attachments.js";

test("accepts text and code files and rejects others", () => {
  assert.equal(checkTextFile({ name: "notes.md", type: "", size: 10 }), "");
  assert.equal(checkTextFile({ name: "data", type: "text/plain", size: 10 }), "");
  assert.match(checkTextFile({ name: "photo.png", type: "image/png", size: 10 }), /仅支持文本/);
  assert.match(checkTextFile({ name: "big.txt", type: "text/plain", size: 600 * 1024 }), /超过/);
});

test("detects binary content", () => {
  assert.equal(isProbablyText("hello"), true);
  assert.equal(isProbablyText("a\u0000b"), false);
  assert.equal(isProbablyText("bad \uFFFD bytes"), false);
});

test("uses a fence longer than any backtick run in the file", () => {
  assert.equal(formatTextAttachment("a.js", "let x = 1;\n"), "文件：a.js\n```js\nlet x = 1;\n```");
  const nested = formatTextAttachment("a.md", "```js\ncode\n```");
  assert.ok(nested.includes("````md\n```js\ncode\n```\n````"));
});

test("strips newlines and backticks from the file name", () => {
  assert.equal(formatTextAttachment("a`\nb.txt", "x").split("\n")[0], "文件：a b.txt");
});

test("appends blocks after the draft", () => {
  assert.equal(appendAttachments("请总结  \n", ["B1", "B2"]), "请总结\n\nB1\n\nB2\n\n");
  assert.equal(appendAttachments("", ["B1"]), "B1\n\n");
});
