// Small dependency-free syntax highlighter. highlight() returns [{type, text}] tokens whose texts always
// concatenate back to the input, so rendering with textContent can never alter or inject content.

const WORDS = (value) => new Set(value.split(/\s+/).filter(Boolean));

const JS_KEYWORDS = WORDS("as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of package private protected public return set static super switch this throw try type typeof var void while with yield");
const PY_KEYWORDS = WORDS("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case");
const GO_KEYWORDS = WORDS("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var");
const RUST_KEYWORDS = WORDS("as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while");
const JAVA_KEYWORDS = WORDS("abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static super switch synchronized this throw throws transient try void volatile while var record");
const C_KEYWORDS = WORDS("auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace template typename public private protected virtual using new delete nullptr bool");
const SH_KEYWORDS = WORDS("if then else elif fi for while until do done case esac in function select time return exit export local readonly declare unset source alias set shift trap break continue");
const SQL_KEYWORDS = WORDS("select from where insert into values update set delete create table alter drop index join left right inner outer full on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end primary key foreign references default unique constraint begin commit rollback with");
const LITERALS = WORDS("true false null undefined nil None True False NaN Infinity iota");

const BUILTIN_TYPES = WORDS("string number boolean object any unknown never void int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float float32 float64 byte rune error str bool usize isize i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 Promise Array Map Set Record Date Error Object String Number Boolean");

/**
 * A language spec describes how comments and strings are written, which words are keywords, and a few
 * flags. Everything is tokenized by one scanner so the behavior is uniform and easy to test.
 */
const LANGUAGES = {
  js: { keywords: JS_KEYWORDS, line: ["//"], block: [["/*", "*/"]], strings: ["\"", "'", "`"], regexNumbers: true },
  python: { keywords: PY_KEYWORDS, line: ["#"], block: [], strings: ["\"\"\"", "'''", "\"", "'"], decorators: true },
  go: { keywords: GO_KEYWORDS, line: ["//"], block: [["/*", "*/"]], strings: ["`", "\"", "'"] },
  rust: { keywords: RUST_KEYWORDS, line: ["//"], block: [["/*", "*/"]], strings: ["\"", "'"], macros: true },
  java: { keywords: JAVA_KEYWORDS, line: ["//"], block: [["/*", "*/"]], strings: ["\"\"\"", "\"", "'"], decorators: true },
  c: { keywords: C_KEYWORDS, line: ["//"], block: [["/*", "*/"]], strings: ["\"", "'"], preprocessor: true },
  shell: { keywords: SH_KEYWORDS, line: ["#"], block: [], strings: ["\"", "'", "`"], variables: true },
  sql: { keywords: SQL_KEYWORDS, line: ["--"], block: [["/*", "*/"]], strings: ["'", "\""], caseInsensitive: true },
  json: { keywords: new Set(), line: [], block: [], strings: ["\""], jsonKeys: true },
  yaml: { keywords: new Set(), line: ["#"], block: [], strings: ["\"", "'"], yamlKeys: true },
  css: { keywords: new Set(), line: [], block: [["/*", "*/"]], strings: ["\"", "'"], css: true },
  markup: { keywords: new Set(), line: [], block: [["<!--", "-->"]], strings: ["\"", "'"], markup: true },
  diff: { keywords: new Set(), line: [], block: [], strings: [], diff: true },
};

const ALIASES = {
  js: "js", javascript: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", typescript: "js", tsx: "js",
  py: "python", python: "python", python3: "python",
  go: "go", golang: "go",
  rs: "rust", rust: "rust",
  java: "java", kotlin: "java", kt: "java", scala: "java", swift: "java", cs: "java", csharp: "java", dart: "java",
  c: "c", h: "c", cpp: "c", "c++": "c", cc: "c", hpp: "c", objc: "c",
  sh: "shell", bash: "shell", zsh: "shell", shell: "shell", console: "shell", fish: "shell",
  sql: "sql", mysql: "sql", postgres: "sql", postgresql: "sql", sqlite: "sql",
  json: "json", jsonc: "json", json5: "json",
  yaml: "yaml", yml: "yaml", toml: "yaml", ini: "yaml",
  css: "css", scss: "css", less: "css",
  html: "markup", xml: "markup", svg: "markup", vue: "markup", markup: "markup",
  diff: "diff", patch: "diff",
};

export function languageFor(name) {
  return ALIASES[String(name ?? "").trim().toLowerCase()] || null;
}

const isIdentStart = (ch) => /[A-Za-z_$\u00a0-\uffff]/.test(ch);
const isIdentPart = (ch) => /[A-Za-z0-9_$\u00a0-\uffff]/.test(ch);
const isDigit = (ch) => ch >= "0" && ch <= "9";

function scanString(source, start, quote) {
  const triple = quote.length === 3;
  let index = start + quote.length;
  while (index < source.length) {
    const ch = source[index];
    if (ch === "\\" && !triple) { index += 2; continue; }
    if (ch === "\\" && triple) { index += 2; continue; }
    if (triple ? source.startsWith(quote, index) : ch === quote) return index + quote.length;
    if (!triple && quote !== "`" && ch === "\n") return index; // unterminated single-line string stops at the line end
    index += 1;
  }
  return source.length; // unterminated while streaming: color everything to the end
}

function scanNumber(source, start) {
  let index = start;
  if (source[index] === "0" && /[xXbBoO]/.test(source[index + 1] || "")) index += 2;
  while (index < source.length && /[0-9a-fA-F_.]/.test(source[index])) {
    if (source[index] === "." && !isDigit(source[index + 1] || "")) break;
    index += 1;
  }
  if (/[eE]/.test(source[index] || "") && /[+\-0-9]/.test(source[index + 1] || "")) {
    index += 2;
    while (index < source.length && isDigit(source[index])) index += 1;
  }
  while (index < source.length && /[uUlLfFnN]/.test(source[index])) index += 1;
  return index;
}

function push(tokens, type, text) {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) last.text += text;
  else tokens.push({ type, text });
}

function highlightDiff(source) {
  const tokens = [];
  const lines = source.split("\n");
  lines.forEach((line, i) => {
    const text = i < lines.length - 1 ? `${line}\n` : line;
    let type = "plain";
    if (/^(\+\+\+|---) /.test(line) || /^(diff |index )/.test(line)) type = "meta";
    else if (line.startsWith("@@")) type = "keyword";
    else if (line.startsWith("+")) type = "inserted";
    else if (line.startsWith("-")) type = "deleted";
    push(tokens, type, text);
  });
  return tokens;
}

export function highlight(source, languageName) {
  const text = String(source ?? "");
  const key = languageFor(languageName);
  if (!key) return text ? [{ type: "plain", text }] : [];
  const spec = LANGUAGES[key];
  if (spec.diff) return highlightDiff(text);
  if (text.length > 60_000) return [{ type: "plain", text }]; // keep the main thread responsive on huge blocks

  const tokens = [];
  let index = 0;
  let lineStart = true;
  while (index < text.length) {
    const ch = text[index];

    if (ch === "\n") { push(tokens, "plain", ch); index += 1; lineStart = true; continue; }
    if (ch === " " || ch === "\t" || ch === "\r") { push(tokens, "plain", ch); index += 1; continue; }

    const blockOpen = spec.block.find(([open]) => text.startsWith(open, index));
    if (blockOpen) {
      const close = text.indexOf(blockOpen[1], index + blockOpen[0].length);
      const end = close < 0 ? text.length : close + blockOpen[1].length;
      push(tokens, "comment", text.slice(index, end));
      index = end; lineStart = false; continue;
    }
    const lineOpen = spec.line.find((open) => text.startsWith(open, index));
    if (lineOpen && !(spec.markup)) {
      // yaml "#" and shell "#" only start a comment at a word boundary, not inside "a#b" or "$#".
      const previous = text[index - 1];
      const boundary = lineOpen !== "#" || index === 0 || /[\s]/.test(previous);
      if (boundary && !(key === "shell" && previous === "$")) {
        let end = text.indexOf("\n", index);
        if (end < 0) end = text.length;
        push(tokens, "comment", text.slice(index, end));
        index = end; continue;
      }
    }

    if (spec.preprocessor && ch === "#" && lineStart) {
      let end = text.indexOf("\n", index);
      if (end < 0) end = text.length;
      push(tokens, "meta", text.slice(index, end));
      index = end; continue;
    }
    lineStart = false;

    if (spec.markup && ch === "<") {
      const match = /^<\/?[A-Za-z][\w:-]*/.exec(text.slice(index, index + 80));
      if (match) { push(tokens, "tag", match[0]); index += match[0].length; continue; }
    }
    if (spec.css && (ch === "." || ch === "#") && isIdentStart(text[index + 1] || "")) {
      let end = index + 1;
      while (end < text.length && /[\w-]/.test(text[end])) end += 1;
      push(tokens, "type", text.slice(index, end)); index = end; continue;
    }
    if (spec.css && ch === "@") {
      let end = index + 1;
      while (end < text.length && /[\w-]/.test(text[end])) end += 1;
      push(tokens, "keyword", text.slice(index, end)); index = end; continue;
    }

    const quote = spec.strings.find((open) => text.startsWith(open, index));
    if (quote) {
      const end = scanString(text, index, quote);
      const literal = text.slice(index, end);
      let type = "string";
      if (spec.jsonKeys || spec.yamlKeys) {
        const rest = text.slice(end).match(/^[ \t]*:/);
        if (rest) type = "property";
      }
      push(tokens, type, literal);
      index = end; continue;
    }

    if (spec.variables && ch === "$") {
      let end = index + 1;
      if (text[end] === "{") { const close = text.indexOf("}", end); end = close < 0 ? text.length : close + 1; }
      else if (text[end] === "(") { push(tokens, "operator", "$"); index += 1; continue; }
      else while (end < text.length && /[\w@#?*!$-]/.test(text[end])) end += 1;
      push(tokens, "variable", text.slice(index, end)); index = end; continue;
    }
    if (spec.decorators && ch === "@" && isIdentStart(text[index + 1] || "")) {
      let end = index + 1;
      while (end < text.length && /[\w.]/.test(text[end])) end += 1;
      push(tokens, "meta", text.slice(index, end)); index = end; continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(text[index + 1] || "") && !isIdentPart(text[index - 1] || ""))) {
      const end = scanNumber(text, index);
      push(tokens, "number", text.slice(index, end)); index = end; continue;
    }

    if (isIdentStart(ch) || (spec.css && ch === "-" && isIdentStart(text[index + 1] || ""))) {
      let end = index + 1;
      while (end < text.length && (isIdentPart(text[end]) || (spec.css && text[end] === "-") || (spec.yamlKeys && text[end] === "-"))) end += 1;
      const word = text.slice(index, end);
      const lookup = spec.caseInsensitive ? word.toLowerCase() : word;
      const next = text.slice(end).match(/^[ \t]*(\(|:(?!:))/);
      const after = text[end];
      let type = "plain";
      if (spec.keywords.has(lookup)) type = "keyword";
      else if (LITERALS.has(word)) type = "literal";
      else if (BUILTIN_TYPES.has(word) && !spec.css) type = "type";
      else if (spec.macros && after === "!") type = "function";
      else if (spec.yamlKeys && next && next[1] === ":") type = "property";
      else if (spec.css && next && next[1] === ":") type = "property";
      else if (next && next[1] === "(" && !spec.css) type = "function";
      else if (/^[A-Z][A-Za-z0-9]+$/.test(word) && /[a-z]/.test(word) && !spec.css) type = "type";
      push(tokens, type, word);
      index = end; continue;
    }

    push(tokens, /[{}()[\];,.]/.test(ch) ? "punct" : "operator", ch);
    index += 1;
  }
  return tokens;
}

export function tokensToText(tokens) {
  return tokens.map((token) => token.text).join("");
}
