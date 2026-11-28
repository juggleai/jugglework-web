// DOM-free model for the composer's Markdown support, mirroring jugglework-desktop's composer
// (markdown-editing.ts): a draft is stored and sent as Markdown text, and shown as lightly formatted
// blocks (headings h1-h3, bullet and numbered lists, **bold**, *italic*, `code`, [links](https://...)).
// Fenced code, paths and other ordinary text stay literal.
//
// Model:  block = { type: "paragraph" | "h1" | "h2" | "h3" | "bullet" | "number", marker?: string, runs: Run[] }
//         run   = { text, bold?, italic?, code?, href? }
// Only real formatting is turned back into Markdown, so a round trip never rewrites plain text.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^(#{1,3})[ \t]+/;
const LIST = /^([ \t]*)(?:(\d{1,9})([.)、．）])([ \t]+|(?=[^\s\d])|$)|([-+*])([ \t]+))/;

export function safeLinkAddress(address) {
  try {
    const url = new URL(String(address ?? "").trim());
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href.replace(/\(/g, "%28").replace(/\)/g, "%29") : null;
  } catch { return null; }
}

function sameFormat(a, b) {
  return Boolean(a.bold) === Boolean(b.bold) && Boolean(a.italic) === Boolean(b.italic) && Boolean(a.code) === Boolean(b.code) && (a.href || "") === (b.href || "");
}

/** Merges neighbouring runs that share a format and drops empty runs. */
export function normalizeRuns(runs) {
  const result = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = result[result.length - 1];
    if (last && sameFormat(last, run)) last.text += run.text;
    else result.push({ ...run });
  }
  return result;
}

const INLINE = [
  { name: "code", re: /`([^`\n]+)`/y },
  { name: "bolditalic", re: /\*\*\*([^*\n]+?)\*\*\*/y },
  // Bold may contain a single-star italic span: **a *b* c**.
  { name: "bold", re: /\*\*((?:[^*\n]|\*(?!\*)[^*\n]*\*(?!\*))+?)\*\*(?!\*)/y },
  { name: "italic", re: /\*([^*\s][^*\n]*?)\*/y },
  { name: "link", re: /\[((?:\\.|[^\]\\])+)\]\(([^\s()]+)\)/y },
];

/** Parses inline Markdown into formatted runs. Unmatched markers stay literal text. */
export function parseInline(source, base = {}) {
  const runs = [];
  let plain = "";
  const flush = () => { if (plain) { runs.push({ ...base, text: plain }); plain = ""; } };
  let index = 0;
  while (index < source.length) {
    let matched = false;
    for (const rule of INLINE) {
      rule.re.lastIndex = index;
      const match = rule.re.exec(source);
      if (!match) continue;
      // Read the end now: the regexes are shared, so the recursive parseInline below resets lastIndex.
      const end = rule.re.lastIndex;
      if (rule.name === "link") {
        const href = safeLinkAddress(match[2]);
        if (!href) continue;
        flush();
        runs.push(...parseInline(match[1].replace(/\\([\\[\]])/g, "$1"), { ...base, href }));
      } else if (rule.name === "code") {
        flush();
        runs.push({ ...base, code: true, text: match[1] });
      } else {
        flush();
        const format = rule.name === "bold" ? { bold: true } : rule.name === "italic" ? { italic: true } : { bold: true, italic: true };
        runs.push(...parseInline(match[1], { ...base, ...format }));
      }
      index = end;
      matched = true;
      break;
    }
    if (!matched) { plain += source[index]; index += 1; }
  }
  flush();
  return normalizeRuns(runs);
}

/** Splits a stored draft into blocks. Fenced code lines are kept as literal paragraphs. */
export function parseDraft(text) {
  const blocks = [];
  let fence = "";
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const boundary = FENCE.exec(line);
    if (boundary) {
      if (!fence) fence = boundary[1];
      else if (boundary[1].startsWith(fence) && !boundary[2].trim()) fence = "";
      blocks.push({ type: "paragraph", runs: line ? [{ text: line }] : [] });
      continue;
    }
    if (fence) { blocks.push({ type: "paragraph", runs: line ? [{ text: line }] : [] }); continue; }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: `h${heading[1].length}`, runs: parseInline(line.slice(heading[0].length)) });
      continue;
    }
    const list = LIST.exec(line);
    if (list) {
      const ordered = Boolean(list[2]);
      blocks.push({ type: ordered ? "number" : "bullet", marker: list[0], start: ordered ? Number(list[2]) : undefined, runs: parseInline(line.slice(list[0].length)) });
      continue;
    }
    blocks.push({ type: "paragraph", runs: parseInline(line) });
  }
  return blocks;
}

function serializeRuns(runs) {
  let output = "";
  let open = [];
  for (const run of runs) {
    const marks = run.code ? ["`"] : [...(run.bold ? ["**"] : []), ...(run.italic ? ["*"] : [])];
    const next = [...open.filter((mark) => marks.includes(mark)), ...marks.filter((mark) => !open.includes(mark))];
    let common = 0;
    while (common < open.length && open[common] === next[common]) common += 1;
    output += open.slice(common).reverse().join("") + next.slice(common).join("");
    const url = run.href ? safeLinkAddress(run.href) : null;
    output += url ? `[${run.text.replace(/[\\[\]]/g, "\\$&")}](${url})` : run.text;
    open = next;
  }
  return output + open.reverse().join("");
}

/** Turns blocks back into Markdown text. Numbered items are renumbered from the list start. */
export function serializeDraft(blocks) {
  const lines = [];
  let counter = 0;
  let previous = "";
  for (const block of blocks) {
    const content = serializeRuns(block.runs || []);
    if (block.type === "number") {
      // The first item of a list fixes the start; later items count up from it.
      if (previous !== "number") counter = Number.isInteger(block.start) ? block.start : 1;
      else counter += 1;
      lines.push(`${counter}. ${content}`);
    } else if (block.type === "bullet") lines.push(`- ${content}`);
    else if (/^h[123]$/.test(block.type)) lines.push(`${"#".repeat(Number(block.type.slice(1)))} ${content}`);
    else lines.push(content);
    previous = block.type;
  }
  return lines.join("\n");
}

/** Plain text of the draft, used for emptiness checks. */
export function draftPlainText(blocks) {
  return blocks.map((block) => (block.runs || []).map((run) => run.text).join("")).join("\n");
}

/**
 * True when the draft shows the placeholder: no text and a single plain paragraph. A bare list item or heading
 * (e.g. right after typing "1. ") is real structure, so the placeholder must not return underneath it.
 */
export function isDraftEmpty(blocks) {
  if (blocks.length > 1) return false;
  if (blocks.length === 1 && (blocks[0].type || "paragraph") !== "paragraph") return false;
  return draftPlainText(blocks).replace(/\u200b/g, "").length === 0;
}

/**
 * Block shortcut typed at the start of a line: "# " "## " "### " "- " "* " "+ " "1. ".
 * Returns { type, consumed, start } or null.
 */
export function blockShortcut(lineText) {
  const heading = /^(#{1,3}) $/.exec(lineText);
  if (heading) return { type: `h${heading[1].length}`, consumed: lineText.length };
  if (/^[-+*] $/.test(lineText)) return { type: "bullet", consumed: lineText.length };
  const number = /^(\d{1,9})[.)] $/.exec(lineText);
  if (number) return { type: "number", consumed: lineText.length, start: Number(number[1]) };
  return null;
}

/**
 * Inline shortcut: when the caret sits right after a closing marker, converts the preceding span.
 * Input is the text before the caret in one text run. Returns { start, end, text, format } or null.
 */
export function inlineShortcut(before) {
  const rules = [
    { re: /(?:^|[^`])`([^`\n]+)`$/, format: { code: true }, open: 1, close: 1 },
    { re: /\*\*\*([^*\n]+)\*\*\*$/, format: { bold: true, italic: true }, open: 3, close: 3 },
    { re: /\*\*([^*\n]+)\*\*$/, format: { bold: true }, open: 2, close: 2 },
    { re: /(?:^|[^*])\*([^*\s][^*\n]*)\*$/, format: { italic: true }, open: 1, close: 1 },
  ];
  for (const rule of rules) {
    const match = rule.re.exec(before);
    if (!match) continue;
    const inner = match[1];
    const end = before.length;
    const start = end - inner.length - rule.open - rule.close;
    return { start, end, text: inner, format: rule.format };
  }
  const link = /\[((?:\\.|[^\]\\])+)\]\(([^\s()]+)\)$/.exec(before);
  if (link) {
    const href = safeLinkAddress(link[2]);
    if (href) return { start: before.length - link[0].length, end: before.length, text: link[1].replace(/\\([\\[\]])/g, "$1"), format: { href } };
  }
  return null;
}

/** Splits runs so that [start, end) of the block text is covered by whole runs. Returns { runs, from, to } indexes. */
function isolate(runs, start, end) {
  const pieces = [];
  let offset = 0;
  for (const run of runs) {
    const length = run.text.length;
    const cuts = [start, end].filter((point) => point > offset && point < offset + length).map((point) => point - offset);
    let last = 0;
    for (const cut of [...cuts, length]) {
      if (cut > last) pieces.push({ run: { ...run, text: run.text.slice(last, cut) }, start: offset + last, end: offset + cut });
      last = cut;
    }
    offset += length;
  }
  return pieces;
}

/**
 * Toggles bold / italic / code on [start, end) of a block's text. Turns the format off when every
 * selected character already has it. Code is exclusive with bold and italic, like desktop's serializer.
 */
export function toggleFormat(runs, start, end, kind) {
  if (!["bold", "italic", "code"].includes(kind) || end <= start) return normalizeRuns(runs);
  const pieces = isolate(runs, start, end);
  const inside = pieces.filter((piece) => piece.start >= start && piece.end <= end);
  const allOn = inside.length > 0 && inside.every((piece) => piece.run[kind]);
  return normalizeRuns(pieces.map((piece) => {
    if (piece.start < start || piece.end > end) return piece.run;
    const next = { ...piece.run };
    if (allOn) delete next[kind];
    else {
      next[kind] = true;
      if (kind === "code") { delete next.bold; delete next.italic; } else delete next.code;
    }
    return next;
  }));
}

/** Sets (or, with a null address, removes) a link over [start, end). Returns the new runs or null for an unsafe address. */
export function setLink(runs, start, end, address) {
  const href = address === null ? "" : safeLinkAddress(address);
  if (address !== null && !href) return null;
  const pieces = isolate(runs, start, end);
  return normalizeRuns(pieces.map((piece) => {
    if (piece.start < start || piece.end > end) return piece.run;
    const next = { ...piece.run };
    if (href) next.href = href; else delete next.href;
    return next;
  }));
}

/** Format state of [start, end): which toggles are fully on, and the link address when uniform. */
export function formatState(runs, start, end) {
  const inside = isolate(runs, start, end).filter((piece) => piece.start >= start && piece.end <= end);
  const all = (key) => inside.length > 0 && inside.every((piece) => piece.run[key]);
  const hrefs = new Set(inside.map((piece) => piece.run.href || ""));
  return { bold: all("bold"), italic: all("italic"), code: all("code"), href: hrefs.size === 1 ? [...hrefs][0] : "" };
}
