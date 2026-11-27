import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInline, parseMarkdown, safeHref } from "../markdown.js";

test("blocks: headings, paragraphs, lists, quotes, rules", () => {
  const blocks = parseMarkdown("# 标题\n\n段落一\n续行\n\n- a\n- b\n\n1. x\n2. y\n\n> 引用\n\n---");
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "list", "list", "quote", "hr"]);
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[2].items.length, 2);
});

test("fenced code keeps its body verbatim and an unterminated fence runs to the end", () => {
  const closed = parseMarkdown("```js\nconst a = '*b*';\n```\n后文");
  assert.deepEqual(closed.map((b) => b.type), ["code", "paragraph"]);
  assert.equal(closed[0].lang, "js");
  assert.equal(closed[0].text, "const a = '*b*';");
  const streaming = parseMarkdown("```py\nprint(1)\nprint(2)");
  assert.equal(streaming.length, 1);
  assert.equal(streaming[0].text, "print(1)\nprint(2)");
});

test("tables parse header, alignment and rows, padding short rows", () => {
  const [table] = parseMarkdown("| 项 | 值 |\n| :-- | --: |\n| a | 1 |\n| b |");
  assert.equal(table.type, "table");
  assert.deepEqual(table.aligns, ["left", "right"]);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[1].length, 2);
});

test("task lists expose checked state and nested lists stay nested", () => {
  const [list] = parseMarkdown("- [x] done\n- [ ] todo\n- parent\n  - child");
  assert.deepEqual(list.items.map((i) => i.checked), [true, false, null]);
  assert.equal(list.items[2].children.some((c) => c.type === "list"), true);
});

test("inline: emphasis, code, links and escapes", () => {
  const nodes = parseInline("**粗** *斜* `c*d` [t](https://a.b) \\*x\\*");
  const types = nodes.map((n) => n.type);
  assert.ok(types.includes("strong") && types.includes("em") && types.includes("code") && types.includes("link"));
  assert.equal(nodes.find((n) => n.type === "code").text, "c*d");
  assert.equal(nodes.filter((n) => n.type === "text").map((n) => n.text).join("").includes("*x*"), true);
});

test("bare URLs become links without swallowing trailing punctuation", () => {
  const link = parseInline("看 https://example.com/a?b=1.").find((n) => n.type === "link");
  assert.equal(link.href, "https://example.com/a?b=1");
});

test("only http, https and mailto links are allowed", () => {
  assert.ok(safeHref("https://example.com"));
  assert.ok(safeHref("mailto:a@b.c"));
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("JaVaScRiPt:alert(1)"), null);
  assert.equal(safeHref("data:text/html;base64,AAAA"), null);
  assert.equal(safeHref("/relative/path"), null);
  assert.equal(safeHref("//evil.example"), null);
});

test("raw HTML is treated as text, never as markup", () => {
  const [paragraph] = parseMarkdown("<img src=x onerror=alert(1)> <script>x</script>");
  assert.ok(paragraph.children.every((n) => n.type === "text"));
});

test("pathological nesting terminates", () => {
  const deep = "> ".repeat(200) + "x";
  assert.ok(parseMarkdown(deep).length >= 1);
  assert.ok(parseInline("*".repeat(5000)).length >= 1);
});
