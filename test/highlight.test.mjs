import assert from "node:assert/strict";
import { test } from "node:test";
import { highlight, languageFor, tokensToText } from "../highlight.js";
import { parseMarkdown, stableBlockCount } from "../markdown.js";

const types = (tokens) => tokens.filter((t) => t.type !== "plain" && t.type !== "punct" && t.type !== "operator").map((t) => `${t.type}:${t.text}`);

test("languages resolve through aliases and unknown names are left uncolored", () => {
  assert.equal(languageFor("TypeScript"), "js");
  assert.equal(languageFor("py"), "python");
  assert.equal(languageFor(" Bash "), "shell");
  assert.equal(languageFor("c++"), "c");
  assert.equal(languageFor("klingon"), null);
  assert.equal(languageFor(""), null);
  assert.deepEqual(highlight("let x = 1", "klingon"), [{ type: "plain", text: "let x = 1" }]);
  assert.deepEqual(highlight("", "js"), []);
});

test("tokens always reassemble to exactly the input, for every language and hostile text", () => {
  const samples = [
    "const a = `x ${1}` + 'it\\'s' // c\n/* m */ if (a) { return /re/g }",
    "def f(x):\n    \"\"\"doc\"\"\"\n    return x # c\n@dec\nclass A: pass",
    "package main\nfunc main() { fmt.Println(\"hi\") }",
    "fn main() { println!(\"{}\", 1u32); } // c",
    "#include <stdio.h>\nint main(void){ return 0; }",
    "if [ -n \"$X\" ]; then echo ${Y} $(date) # c\nfi",
    "SELECT a, COUNT(*) FROM t WHERE x = 'y' -- c\n;",
    "{\"a\": [1, 2.5e3, true, null], \"b\": \"c\"}",
    "name: x\nlist:\n  - a # c\n  - \"b\"",
    ".a > #b { color: red; margin: -1px } @media print {}",
    "<div class=\"a\"><!-- c --><span>t</span></div>",
    "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n ctx",
  ];
  const langs = ["js", "python", "go", "rust", "c", "shell", "sql", "json", "yaml", "css", "html", "diff"];
  samples.forEach((sample, i) => assert.equal(tokensToText(highlight(sample, langs[i])), sample, langs[i]));
  for (const lang of langs) {
    for (const hostile of ["<script>alert(1)</script>", "\"unterminated", "/* open", "`open ${", "'''open", "\\", "\u0000\u2028é中文😀", "$", "#", "a#b"]) {
      assert.equal(tokensToText(highlight(hostile, lang)), hostile, `${lang}: ${JSON.stringify(hostile)}`);
    }
  }
});

test("javascript: keywords, strings, comments, numbers and calls", () => {
  const out = types(highlight("const total = add(1, 2.5); // sum\nreturn \"ok\" + true;", "js"));
  assert.ok(out.includes("keyword:const"));
  assert.ok(out.includes("function:add"));
  assert.ok(out.includes("number:1"));
  assert.ok(out.includes("number:2.5"));
  assert.ok(out.includes("comment:// sum"));
  assert.ok(out.includes("keyword:return"));
  assert.ok(out.includes("string:\"ok\""));
  assert.ok(out.includes("literal:true"));
});

test("strings and comments hide keywords that appear inside them", () => {
  const out = types(highlight("x = 'if else return' // for while", "js"));
  assert.ok(out.includes("string:'if else return'"));
  assert.ok(out.includes("comment:// for while"));
  assert.equal(out.some((t) => t.startsWith("keyword:")), false);
});

test("an unterminated string or comment colors to the end while streaming", () => {
  assert.deepEqual(types(highlight("say(\"hel", "js")), ["function:say", "string:\"hel"]);
  assert.deepEqual(types(highlight("a /* never closed", "js")).slice(-1), ["comment:/* never closed"]);
  const lines = types(highlight("'abc\nconst x", "js"));
  assert.ok(lines.includes("keyword:const"), "a single-line string stops at the newline");
});

test("python triple quotes, decorators and comments", () => {
  const out = types(highlight("@app.route\ndef f():\n    \"\"\"doc\nmore\"\"\"  # note", "python"));
  assert.ok(out.includes("meta:@app.route"));
  assert.ok(out.includes("keyword:def"));
  assert.ok(out.includes("string:\"\"\"doc\nmore\"\"\""));
  assert.ok(out.includes("comment:# note"));
});

test("shell: variables and comments, but not a hash inside a word or $#", () => {
  const out = types(highlight("echo $HOME ${X} $# a#b # real", "shell"));
  assert.ok(out.includes("variable:$HOME"));
  assert.ok(out.includes("variable:${X}"));
  assert.ok(out.includes("variable:$#"));
  assert.ok(out.includes("comment:# real"));
  assert.equal(out.filter((t) => t.startsWith("comment:")).length, 1);
});

test("json separates property names from string values", () => {
  const out = types(highlight("{\"name\": \"x\", \"n\": 1, \"ok\": true}", "json"));
  assert.ok(out.includes("property:\"name\""));
  assert.ok(out.includes("string:\"x\""));
  assert.ok(out.includes("number:1"));
  assert.ok(out.includes("literal:true"));
});

test("sql keywords are case-insensitive", () => {
  const out = types(highlight("select * From t Where id = 1", "sql"));
  assert.ok(out.includes("keyword:select") && out.includes("keyword:From") && out.includes("keyword:Where"));
});

test("c: preprocessor lines and diff: added and removed lines", () => {
  assert.ok(types(highlight("#include <a.h>\nint x;", "c")).includes("meta:#include <a.h>"));
  const diff = highlight("-old\n+new\n@@ -1 +1 @@\n keep", "diff");
  assert.deepEqual(diff.map((t) => t.type), ["deleted", "inserted", "keyword", "plain"]);
});

test("very large blocks fall back to plain text instead of blocking", () => {
  const big = "a".repeat(70_000);
  assert.deepEqual(highlight(big, "js"), [{ type: "plain", text: big }]);
});

test("an unfinished fence streams into a stable prefix of finished blocks", () => {
  const first = parseMarkdown("# T\n\npara one\n\n```js\nconst a");
  const second = parseMarkdown("# T\n\npara one\n\n```js\nconst a = 1;\nlet b");
  assert.equal(stableBlockCount(first, second), 2, "heading and paragraph are unchanged, the open code block is not");
  assert.equal(stableBlockCount(second, second), second.length);
  assert.equal(stableBlockCount([], second), 0);
  const edited = parseMarkdown("# T\n\npara ONE\n\n```js\nconst a = 1;\nlet b");
  assert.equal(stableBlockCount(second, edited), 1, "an edit in the middle only keeps the blocks before it");
});
