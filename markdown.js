// Minimal, safe Markdown. parseMarkdown() is pure (no DOM) so it can be unit tested;
// renderMarkdown() builds DOM nodes with textContent only, never innerHTML.

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function safeHref(value) {
  try {
    if (/^\/\//.test(String(value).trim())) return null; // protocol-relative: no scheme was written
    const url = new URL(String(value).trim(), "https://invalid.local");
    if (url.origin === "https://invalid.local" && !/^[a-z][a-z0-9+.-]*:/i.test(String(value).trim())) return null;
    return SAFE_PROTOCOLS.has(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

const INLINE = [
  { type: "code", re: /^`([^`\n]+)`/ },
  { type: "link", re: /^\[([^\]\n]+)\]\(([^)\s]+)\)/ },
  { type: "strong", re: /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/ },
  { type: "em", re: /^(\*|_)(?=\S)([^*_\n]*?\S)\1/ },
  { type: "del", re: /^~~(?=\S)([\s\S]*?\S)~~/ },
  { type: "autolink", re: /^https?:\/\/[^\s<>)\]]+/ },
];

export function parseInline(source, depth = 0) {
  const out = [];
  let text = "";
  const flush = () => { if (text) { out.push({ type: "text", text }); text = ""; } };
  let rest = String(source);
  while (rest.length) {
    let matched = false;
    const first = rest[0];
    if (first === "\\" && rest.length > 1 && /[\\`*_{}\[\]()#+\-.!~|>]/.test(rest[1])) {
      text += rest[1]; rest = rest.slice(2); continue;
    }
    if (depth < 4 && (first === "`" || first === "[" || first === "*" || first === "_" || first === "~" || first === "h")) {
      for (const rule of INLINE) {
        const match = rest.match(rule.re);
        if (!match) continue;
        flush();
        if (rule.type === "code") out.push({ type: "code", text: match[1] });
        else if (rule.type === "link") out.push({ type: "link", href: match[2], children: parseInline(match[1], depth + 1) });
        else if (rule.type === "autolink") {
          const trimmed = match[0].replace(/[.,;:!?]+$/, "");
          out.push({ type: "link", href: trimmed, children: [{ type: "text", text: trimmed }] });
          rest = rest.slice(trimmed.length); matched = true; break;
        }
        else if (rule.type === "del") out.push({ type: "del", children: parseInline(match[1], depth + 1) });
        else out.push({ type: rule.type, children: parseInline(match[2], depth + 1) });
        rest = rest.slice(match[0].length);
        matched = true;
        break;
      }
    }
    if (!matched) { text += rest[0]; rest = rest.slice(1); }
  }
  flush();
  return out;
}

const FENCE = /^(\s{0,3})(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  return value.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || HR.test(line) || BULLET.test(line) || ORDERED.test(line) || QUOTE.test(line);
}

export function parseMarkdown(source, depth = 0) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    const fence = line.match(FENCE);
    if (fence) {
      const marker = fence[2];
      const body = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[index])) { body.push(lines[index]); index += 1; }
      index += 1; // closing fence; an unterminated fence (mid-stream) just runs to the end
      blocks.push({ type: "code", lang: fence[3] || "", text: body.join("\n") });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) { blocks.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2]) }); index += 1; continue; }
    if (HR.test(line)) { blocks.push({ type: "hr" }); index += 1; continue; }

    if (QUOTE.test(line) && depth < 4) {
      const body = [];
      while (index < lines.length && QUOTE.test(lines[index])) { body.push(lines[index].match(QUOTE)[1]); index += 1; }
      blocks.push({ type: "quote", children: parseMarkdown(body.join("\n"), depth + 1) });
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && TABLE_DIVIDER.test(lines[index + 1]) && lines[index + 1].includes("-")) {
      const header = splitRow(line);
      const aligns = splitRow(lines[index + 1]).map((cell) => (cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : null));
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) { rows.push(splitRow(lines[index])); index += 1; }
      blocks.push({
        type: "table",
        aligns,
        header: header.map((cell) => parseInline(cell)),
        rows: rows.map((row) => header.map((_, column) => parseInline(row[column] ?? ""))),
      });
      continue;
    }

    const bullet = line.match(BULLET);
    const ordered = line.match(ORDERED);
    if ((bullet || ordered) && depth < 4) {
      const isOrdered = Boolean(ordered);
      const baseIndent = (bullet || ordered)[1].length;
      const items = [];
      while (index < lines.length) {
        const current = lines[index];
        const itemMatch = isOrdered ? current.match(ORDERED) : current.match(BULLET);
        if (itemMatch && itemMatch[1].length <= baseIndent + 1) {
          items.push({ lines: [itemMatch[3]] });
          index += 1;
          continue;
        }
        if (!current.trim()) {
          const next = lines[index + 1];
          if (next !== undefined && (/^\s{2,}\S/.test(next) || (isOrdered ? ORDERED : BULLET).test(next)) && items.length) { items.at(-1).lines.push(""); index += 1; continue; }
          break;
        }
        if (/^\s{2,}\S/.test(current) && items.length) { items.at(-1).lines.push(current.replace(/^\s{1,4}/, "")); index += 1; continue; }
        break;
      }
      blocks.push({
        type: "list",
        ordered: isOrdered,
        start: isOrdered ? Number(ordered[2]) : 1,
        items: items.map((item) => {
          const task = item.lines[0].match(/^\[( |x|X)\]\s+(.*)$/);
          if (task) item.lines[0] = task[2];
          return { checked: task ? task[1] !== " " : null, children: parseMarkdown(item.lines.join("\n"), depth + 1) };
        }),
      });
      continue;
    }

    const paragraph = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !startsBlock(lines[index])) { paragraph.push(lines[index]); index += 1; }
    blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
  }
  return blocks;
}

function renderInline(nodes, parent) {
  for (const node of nodes) {
    if (node.type === "text") {
      const pieces = node.text.split("\n");
      pieces.forEach((piece, i) => { if (i) parent.append(document.createElement("br")); if (piece) parent.append(document.createTextNode(piece)); });
    } else if (node.type === "code") {
      const el = document.createElement("code"); el.textContent = node.text; parent.append(el);
    } else if (node.type === "link") {
      const href = safeHref(node.href);
      if (!href) { renderInline(node.children, parent); continue; }
      const el = document.createElement("a");
      el.href = href; el.target = "_blank"; el.rel = "noopener noreferrer nofollow";
      renderInline(node.children, el); parent.append(el);
    } else {
      const el = document.createElement({ strong: "strong", em: "em", del: "del" }[node.type]);
      renderInline(node.children, el); parent.append(el);
    }
  }
}

function renderBlocks(blocks, parent, options) {
  for (const block of blocks) {
    if (block.type === "paragraph") { const el = document.createElement("p"); renderInline(block.children, el); parent.append(el); }
    else if (block.type === "heading") { const el = document.createElement(`h${Math.min(6, block.level)}`); renderInline(block.children, el); parent.append(el); }
    else if (block.type === "hr") parent.append(document.createElement("hr"));
    else if (block.type === "quote") { const el = document.createElement("blockquote"); renderBlocks(block.children, el, options); parent.append(el); }
    else if (block.type === "code") parent.append(options.renderCode ? options.renderCode(block) : defaultCode(block));
    else if (block.type === "list") {
      const el = document.createElement(block.ordered ? "ol" : "ul");
      if (block.ordered && block.start !== 1) el.start = block.start;
      for (const item of block.items) {
        const li = document.createElement("li");
        if (item.checked !== null) {
          const box = document.createElement("input"); box.type = "checkbox"; box.disabled = true; box.checked = item.checked; box.className = "md-task";
          li.append(box);
          li.classList.add("task");
        }
        const tight = item.children.length === 1 && item.children[0].type === "paragraph";
        if (tight) renderInline(item.children[0].children, li); else renderBlocks(item.children, li, options);
        el.append(li);
      }
      parent.append(el);
    } else if (block.type === "table") {
      const wrap = document.createElement("div"); wrap.className = "md-table";
      const table = document.createElement("table");
      const thead = table.createTHead().insertRow();
      block.header.forEach((cell, i) => { const th = document.createElement("th"); if (block.aligns[i]) th.style.textAlign = block.aligns[i]; renderInline(cell, th); thead.append(th); });
      const body = table.createTBody();
      for (const row of block.rows) {
        const tr = body.insertRow();
        row.forEach((cell, i) => { const td = tr.insertCell(); if (block.aligns[i]) td.style.textAlign = block.aligns[i]; renderInline(cell, td); });
      }
      wrap.append(table); parent.append(wrap);
    }
  }
}

function defaultCode(block) {
  const pre = document.createElement("pre");
  const code = document.createElement("code");
  code.textContent = block.text;
  pre.append(code);
  return pre;
}

export function renderMarkdown(source, options = {}) {
  const root = document.createElement("div");
  root.className = "markdown";
  renderBlocks(parseMarkdown(source), root, options);
  return root;
}

/** How many leading blocks are identical in both lists. Blocks are plain JSON, so structural equality is exact. */
export function stableBlockCount(previous, next) {
  const limit = Math.min(previous.length, next.length);
  let count = 0;
  while (count < limit && JSON.stringify(previous[count]) === JSON.stringify(next[count])) count += 1;
  return count;
}

/**
 * A markdown view that can be updated in place while text streams in. Only blocks from the first changed one
 * onward are rebuilt, so finished paragraphs, tables and code blocks keep their DOM (selection, scroll, copy
 * button state) and the work per update stays proportional to the unfinished tail, not the whole answer.
 */
export function createMarkdownView(options = {}) {
  const root = document.createElement("div");
  root.className = "markdown";
  let blocks = [];
  let source = null;
  return {
    element: root,
    update(text) {
      const value = String(text ?? "");
      if (value === source) return { kept: blocks.length, rebuilt: 0 };
      source = value;
      const next = parseMarkdown(value);
      const kept = stableBlockCount(blocks, next);
      while (root.childNodes.length > kept) root.lastChild.remove();
      renderBlocks(next.slice(kept), root, options);
      blocks = next;
      return { kept, rebuilt: next.length - kept };
    },
    get source() { return source; },
  };
}
