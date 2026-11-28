import assert from "node:assert/strict";
import { test } from "node:test";

import { blockShortcut, draftPlainText, isDraftEmpty, inlineShortcut, parseDraft, parseInline, safeLinkAddress, serializeDraft } from "../markdown-draft.js";

const roundTrip = (text) => serializeDraft(parseDraft(text));

test("inline formatting parses to runs", () => {
  assert.deepEqual(parseInline("a **b** *c* `d`"), [
    { text: "a " }, { bold: true, text: "b" }, { text: " " }, { italic: true, text: "c" }, { text: " " }, { code: true, text: "d" },
  ]);
  assert.deepEqual(parseInline("***x***"), [{ bold: true, italic: true, text: "x" }]);
  assert.deepEqual(parseInline("**a *b* c**"), [{ bold: true, text: "a " }, { bold: true, italic: true, text: "b" }, { bold: true, text: " c" }]);
});

test("unmatched markers stay literal", () => {
  assert.deepEqual(parseInline("2 * 3 * 4"), [{ text: "2 * 3 * 4" }]);
  assert.deepEqual(parseInline("**open"), [{ text: "**open" }]);
});

test("links accept only web and mail addresses", () => {
  assert.deepEqual(parseInline("[官网](https://example.com)"), [{ href: "https://example.com/", text: "官网" }]);
  assert.deepEqual(parseInline("[x](javascript:alert(1))"), [{ text: "[x](javascript:alert(1))" }]);
  assert.equal(safeLinkAddress("data:text/html,x"), null);
  assert.equal(safeLinkAddress("mailto:a@b.co"), "mailto:a@b.co");
});

test("blocks: headings, bullets and numbered lists", () => {
  const blocks = parseDraft("# 标题\n## 二级\n- 甲\n* 乙\n1. 一\n2. 二\n正文");
  assert.deepEqual(blocks.map((block) => block.type), ["h1", "h2", "bullet", "bullet", "number", "number", "paragraph"]);
  assert.equal(draftPlainText(blocks), "标题\n二级\n甲\n乙\n一\n二\n正文");
});

test("a fenced code block is never reinterpreted", () => {
  const source = "```md\n# not a heading\n- not a list\n**raw**\n```";
  const blocks = parseDraft(source);
  assert.ok(blocks.every((block) => block.type === "paragraph"));
  assert.equal(roundTrip(source), source);
});

test("plain text survives a round trip untouched", () => {
  for (const text of ["hello world", "路径 /usr/local/bin 与 a_b_c", "price: 5*3=15", "", "a\n\nb", "#没有空格"]) assert.equal(roundTrip(text), text);
});

test("formatting round trips", () => {
  for (const text of ["# 标题", "- 甲\n- 乙", "1. 一\n2. 二", "**粗** 和 *斜* 与 `码`", "[官网](https://example.com/)", "**a *b* c**"]) assert.equal(roundTrip(text), text);
});

test("numbered lists keep their start and renumber", () => {
  assert.equal(roundTrip("3. 三\n7. 七"), "3. 三\n4. 七");
  assert.equal(roundTrip("1. a\n正文\n1. b"), "1. a\n正文\n1. b");
});

test("block shortcuts need the trailing space", () => {
  assert.deepEqual(blockShortcut("# "), { type: "h1", consumed: 2 });
  assert.deepEqual(blockShortcut("### "), { type: "h3", consumed: 4 });
  assert.deepEqual(blockShortcut("- "), { type: "bullet", consumed: 2 });
  assert.deepEqual(blockShortcut("4. "), { type: "number", consumed: 3, start: 4 });
  assert.equal(blockShortcut("#"), null);
  assert.equal(blockShortcut("#### "), null);
  assert.equal(blockShortcut("a - "), null);
});

test("inline shortcuts fire on the closing marker", () => {
  assert.deepEqual(inlineShortcut("x **bold**"), { start: 2, end: 10, text: "bold", format: { bold: true } });
  assert.deepEqual(inlineShortcut("say *hi*"), { start: 4, end: 8, text: "hi", format: { italic: true } });
  assert.deepEqual(inlineShortcut("run `ls`"), { start: 4, end: 8, text: "ls", format: { code: true } });
  assert.equal(inlineShortcut("2 * 3 *"), null);
  assert.equal(inlineShortcut("plain"), null);
  const link = inlineShortcut("see [docs](https://a.co)");
  assert.equal(link.text, "docs");
  assert.equal(link.format.href, "https://a.co/");
  assert.equal(inlineShortcut("[x](javascript:1)"), null);
});

import { formatState, setLink, toggleFormat } from "../markdown-draft.js";

test("toggleFormat bolds a selection and turns it off again", () => {
  const runs = [{ text: "hello world" }];
  const bold = toggleFormat(runs, 6, 11, "bold");
  assert.deepEqual(bold, [{ text: "hello " }, { bold: true, text: "world" }]);
  assert.equal(serializeDraft([{ type: "paragraph", runs: bold }]), "hello **world**");
  assert.deepEqual(toggleFormat(bold, 6, 11, "bold"), [{ text: "hello world" }]);
});

test("toggleFormat over mixed text turns the format on for everything", () => {
  const runs = [{ bold: true, text: "ab" }, { text: "cd" }];
  assert.deepEqual(toggleFormat(runs, 0, 4, "bold"), [{ bold: true, text: "abcd" }]);
});

test("code replaces bold and italic on the same text", () => {
  const runs = [{ bold: true, italic: true, text: "x" }];
  assert.deepEqual(toggleFormat(runs, 0, 1, "code"), [{ code: true, text: "x" }]);
});

test("toggleFormat splits inside one run", () => {
  assert.deepEqual(toggleFormat([{ text: "abcdef" }], 2, 4, "italic"), [{ text: "ab" }, { italic: true, text: "cd" }, { text: "ef" }]);
});

test("setLink adds, removes and rejects unsafe addresses", () => {
  const runs = [{ text: "see docs now" }];
  const linked = setLink(runs, 4, 8, "https://a.co");
  assert.deepEqual(linked, [{ text: "see " }, { href: "https://a.co/", text: "docs" }, { text: " now" }]);
  assert.equal(serializeDraft([{ type: "paragraph", runs: linked }]), "see [docs](https://a.co/) now");
  assert.deepEqual(setLink(linked, 4, 8, null), [{ text: "see docs now" }]);
  assert.equal(setLink(runs, 4, 8, "javascript:alert(1)"), null);
});

test("formatState reports uniform formatting only", () => {
  const runs = [{ bold: true, text: "ab" }, { bold: true, italic: true, text: "cd" }];
  assert.deepEqual(formatState(runs, 0, 4), { bold: true, italic: false, code: false, href: "" });
  assert.deepEqual(formatState(runs, 2, 4), { bold: true, italic: true, code: false, href: "" });
  assert.equal(formatState([{ href: "https://a.co/", text: "x" }], 0, 1).href, "https://a.co/");
});

test("the placeholder stays hidden under a bare list item or heading", () => {
  assert.equal(isDraftEmpty([]), true);
  assert.equal(isDraftEmpty([{ type: "paragraph", runs: [] }]), true);
  assert.equal(isDraftEmpty([{ type: "paragraph", runs: [{ text: "\u200b" }] }]), true);
  assert.equal(isDraftEmpty([{ type: "paragraph", runs: [{ text: "a" }] }]), false);
  assert.equal(isDraftEmpty([{ type: "number", start: 1, runs: [] }]), false);
  assert.equal(isDraftEmpty([{ type: "bullet", runs: [] }]), false);
  assert.equal(isDraftEmpty([{ type: "h1", runs: [] }]), false);
  assert.equal(isDraftEmpty([{ type: "paragraph", runs: [] }, { type: "paragraph", runs: [] }]), false);
});
