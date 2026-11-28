// Composer input shared by quick chat and remote tasks. Mirrors the desktop composer: a growing, plain
// contenteditable that keeps the draft as Markdown text but shows headings, lists, bold, italic, inline
// code and links while typing, plus a selection toolbar (link / bold / italic / block style).
//
// The element exposes the same surface app.js used on the old <textarea> (value, disabled, placeholder,
// focus(), setSelectionRange(), "input" and "keydown" events), so call sites need no changes.

import { blockShortcut, draftPlainText, formatState, isDraftEmpty, inlineShortcut, normalizeRuns, parseDraft, serializeDraft, setLink, toggleFormat } from "./markdown-draft.js";

const BLOCK_TAG = { paragraph: "div", h1: "h1", h2: "h2", h3: "h3", bullet: "div", number: "div" };

function blockElement(block) {
  const node = document.createElement(BLOCK_TAG[block.type] || "div");
  node.className = `cb cb-${block.type}`;
  node.dataset.block = block.type;
  if (block.type === "number" && Number.isInteger(block.start)) node.dataset.start = String(block.start);
  appendRuns(node, block.runs || []);
  if (!node.firstChild) node.append(document.createElement("br"));
  return node;
}

function appendRuns(parent, runs) {
  for (const run of runs) {
    let node = document.createTextNode(run.text);
    if (run.code) { const code = document.createElement("code"); code.append(node); node = code; }
    if (run.italic) { const em = document.createElement("em"); em.append(node); node = em; }
    if (run.bold) { const strong = document.createElement("strong"); strong.append(node); node = strong; }
    if (run.href) { const a = document.createElement("a"); a.href = run.href; a.rel = "noopener noreferrer"; a.target = "_blank"; a.className = "composer-rich-link"; a.append(node); node = a; }
    parent.append(node);
  }
}

/** Reads the runs of one block element back from the DOM. */
function runsOf(element) {
  const runs = [];
  const walk = (node, format) => {
    if (node.nodeType === Node.TEXT_NODE) { if (node.nodeValue) runs.push({ ...format, text: node.nodeValue }); return; }
    if (node.nodeType !== Node.ELEMENT_NODE || node.nodeName === "BR") return;
    const next = { ...format };
    if (node.nodeName === "STRONG" || node.nodeName === "B") next.bold = true;
    if (node.nodeName === "EM" || node.nodeName === "I") next.italic = true;
    if (node.nodeName === "CODE") next.code = true;
    if (node.nodeName === "A" && node.getAttribute("href")) next.href = node.getAttribute("href");
    for (const child of node.childNodes) walk(child, next);
  };
  for (const child of element.childNodes) walk(child, {});
  return normalizeRuns(runs);
}

function blocksOf(root) {
  const blocks = [];
  for (const child of root.children) {
    const type = child.dataset.block || (/^H[123]$/.test(child.nodeName) ? child.nodeName.toLowerCase() : "paragraph");
    const block = { type, runs: runsOf(child) };
    if (type === "number" && child.dataset.start) block.start = Number(child.dataset.start);
    blocks.push(block);
  }
  return blocks;
}

/** Character offset of the caret inside `root`, counted over the serialized draft is not needed: plain-text offset is enough. */
function textOffset(root, container, offset) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(container, offset);
  return range.toString().length;
}

/**
 * Creates the editor inside `host` (an element that replaces the old textarea) and returns it.
 * `host` is the contenteditable itself, so existing id and aria wiring keeps working.
 */
export function createComposerEditor(host, { onSubmit, onChange } = {}) {
  host.contentEditable = "true";
  host.setAttribute("role", "textbox");
  host.setAttribute("aria-multiline", "true");
  host.spellcheck = false;
  host.classList.add("composer-editor");
  host.dataset.empty = "true";

  let disabled = false;
  let composing = false;
  let placeholder = host.getAttribute("data-placeholder") || "";
  const undoStack = [];
  const redoStack = [];
  let lastSnapshot = "";

  function snapshotText() { return serializeDraft(blocksOf(host)).replace(/\u200b/g, ""); }

  function updateEmpty() {
    host.dataset.empty = isDraftEmpty(blocksOf(host)) ? "true" : "false";
  }

  function render(text) {
    host.replaceChildren(...parseDraft(text).map(blockElement));
    if (!host.firstChild) host.append(blockElement({ type: "paragraph", runs: [] }));
    updateEmpty();
  }

  function remember() {
    const now = snapshotText();
    if (now === lastSnapshot) return;
    undoStack.push(lastSnapshot);
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    lastSnapshot = now;
  }

  function caretIn(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function placeCaretAtEnd(target = host.lastElementChild) {
    if (!target) return;
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function currentBlock() {
    const selection = getSelection();
    if (!selection?.rangeCount) return null;
    let node = selection.anchorNode;
    while (node && node.parentNode !== host) node = node.parentNode;
    return node instanceof HTMLElement ? node : null;
  }

  function emitInput() {
    updateEmpty();
    host.dispatchEvent(new Event("input", { bubbles: true }));
    onChange?.();
  }

  function setBlockType(block, type, start) {
    const next = blockElement({ type, runs: runsOf(block), start });
    block.replaceWith(next);
    return next;
  }

  /** "# ", "- ", "1. " typed at the start of a block turns it into that block. */
  function applyBlockShortcut() {
    const selection = getSelection();
    const block = currentBlock();
    if (!block || !selection.isCollapsed || block.dataset.block !== "paragraph") return false;
    const text = block.textContent;
    const shortcut = blockShortcut(text);
    if (!shortcut) return false;
    const next = blockElement({ type: shortcut.type, runs: [], start: shortcut.start });
    block.replaceWith(next);
    caretIn(next, 0);
    return true;
  }

  /** **bold**, *italic*, `code`, [text](https://...) typed in a text node turns into formatted text. */
  function applyInlineShortcut() {
    const selection = getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const node = selection.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE || node.parentElement?.closest("code")) return false;
    const before = node.nodeValue.slice(0, selection.anchorOffset);
    const match = inlineShortcut(before);
    if (!match) return false;
    const after = node.nodeValue.slice(selection.anchorOffset);
    const head = document.createTextNode(before.slice(0, match.start));
    const formatted = [];
    appendRuns({ append: (n) => formatted.push(n) }, [{ ...match.format, text: match.text }]);
    // The caret must land in a plain text node *after* the formatted span, otherwise the next characters
    // would inherit the bold/italic/code/link format. A zero-width space holds the spot when nothing follows.
    const tail = document.createTextNode(after || "\u200b");
    node.replaceWith(head, ...formatted, tail);
    caretIn(tail, after ? 0 : 1);
    return true;
  }

  /** Drops the zero-width caret anchor from a text node once real characters sit next to it. */
  function cleanZeroWidth() {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const doomed = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.length > 1 && node.nodeValue.includes("\u200b")) doomed.push(node);
    for (const node of doomed) {
      const selection = getSelection();
      const caret = selection?.anchorNode === node ? selection.anchorOffset : null;
      const marks = node.nodeValue.slice(0, caret ?? node.nodeValue.length).split("\u200b").length - 1;
      node.nodeValue = node.nodeValue.replace(/\u200b/g, "");
      if (caret !== null) caretIn(node, Math.max(0, Math.min(caret - marks, node.nodeValue.length)));
    }
  }

  function insertText(text) {
    const selection = getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
    const block = currentBlock();
    let last = null;
    lines.forEach((line, index) => {
      if (index > 0 && block) {
        const split = splitBlockAtCaret();
        if (split) last = split;
      }
      const target = getSelection().getRangeAt(0);
      const node = document.createTextNode(line);
      target.insertNode(node);
      target.setStartAfter(node);
      target.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(target);
      last = node;
    });
    if (last) host.normalize();
  }

  /** Enter: splits the block at the caret; an empty list item leaves the list. */
  function splitBlockAtCaret() {
    const selection = getSelection();
    const block = currentBlock();
    if (!block || !selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) range.deleteContents();
    const type = block.dataset.block || "paragraph";
    if ((type === "bullet" || type === "number") && !block.textContent.replace(/\u200b/g, "")) {
      const plain = setBlockType(block, "paragraph");
      placeCaretAtEnd(plain);
      return plain;
    }
    const tail = document.createRange();
    tail.setStart(range.endContainer, range.endOffset);
    tail.setEnd(block, block.childNodes.length);
    const fragment = tail.extractContents();
    const nextType = /^h[123]$/.test(type) ? "paragraph" : type;
    const next = blockElement({ type: nextType, runs: [] });
    next.replaceChildren(...fragment.childNodes);
    if (!next.firstChild) next.append(document.createElement("br"));
    if (!block.firstChild) block.append(document.createElement("br"));
    block.after(next);
    caretIn(next, 0);
    return next;
  }

  function handleKeydown(event) {
    if (disabled) return;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === "Enter" && !event.isComposing && !composing && event.keyCode !== 229) {
      if (event.shiftKey) {
        event.preventDefault();
        splitBlockAtCaret();
        remember();
        emitInput();
        return;
      }
      // Plain Enter sends. app.js owns the submit rules (disabled button, busy state).
      event.preventDefault();
      onSubmit?.(event);
      return;
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === "z") { event.preventDefault(); undo(); return; }
    if (mod && (event.key.toLowerCase() === "y" || (event.shiftKey && event.key.toLowerCase() === "z"))) { event.preventDefault(); redo(); return; }
    if (mod && event.key.toLowerCase() === "b") { event.preventDefault(); format("bold"); return; }
    if (mod && event.key.toLowerCase() === "i") { event.preventDefault(); format("italic"); return; }
    if (event.key === "Backspace") {
      const block = currentBlock();
      const selection = getSelection();
      if (block && selection?.isCollapsed && textOffset(block, selection.anchorNode, selection.anchorOffset) === 0 && block.dataset.block !== "paragraph") {
        event.preventDefault();
        const plain = setBlockType(block, "paragraph");
        placeCaretAtEnd(plain);
        const range = document.createRange(); range.selectNodeContents(plain); range.collapse(true);
        getSelection().removeAllRanges(); getSelection().addRange(range);
        remember(); emitInput();
      }
    }
  }

  // The link address field takes focus away from the editor, so the last usable selection is remembered
  // as { blockIndex, start, end } and restored when a link is applied.
  let remembered = null;

  function rememberSelection() {
    const picked = selectionInBlock();
    remembered = picked ? { index: [...host.children].indexOf(picked.block), start: picked.start, end: picked.end } : null;
  }

  function restoreRemembered() {
    if (!remembered) return null;
    const block = host.children[remembered.index];
    if (!block) return null;
    return { block, start: remembered.start, end: remembered.end };
  }

  /** Character offsets of the selection inside one block, or null when it spans blocks or leaves the editor. */
  function selectionInBlock() {
    const selection = getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) return null;
    const range = selection.getRangeAt(0);
    const block = currentBlock();
    if (!block || !block.contains(range.startContainer) || !block.contains(range.endContainer)) return null;
    return { block, start: textOffset(block, range.startContainer, range.startOffset), end: textOffset(block, range.endContainer, range.endOffset) };
  }

  function selectTextRange(block, start, end) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let offset = 0;
    let from = null;
    let to = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.nodeValue.length;
      if (!from && start <= offset + length) from = [node, start - offset];
      if (!to && end <= offset + length) { to = [node, end - offset]; break; }
      offset += length;
    }
    if (!from || !to) return;
    const range = document.createRange();
    range.setStart(...from);
    range.setEnd(...to);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }

  /** Rebuilds one block with new runs and keeps the same characters selected. */
  function replaceRuns(block, runs, start, end) {
    const type = block.dataset.block || "paragraph";
    const next = blockElement({ type, runs, start: block.dataset.start ? Number(block.dataset.start) : undefined });
    block.replaceWith(next);
    selectTextRange(next, start, end);
    remember();
    emitInput();
  }

  function format(kind) {
    const picked = selectionInBlock();
    if (!picked) return;
    replaceRuns(picked.block, toggleFormat(runsOf(picked.block), picked.start, picked.end, kind), picked.start, picked.end);
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(lastSnapshot);
    lastSnapshot = undoStack.pop();
    render(lastSnapshot);
    placeCaretAtEnd();
    emitInput();
  }

  function redo() {
    if (!redoStack.length) return;
    undoStack.push(lastSnapshot);
    lastSnapshot = redoStack.pop();
    render(lastSnapshot);
    placeCaretAtEnd();
    emitInput();
  }

  host.addEventListener("keydown", handleKeydown);
  host.addEventListener("compositionstart", () => { composing = true; });
  host.addEventListener("compositionend", () => { composing = false; applyInlineShortcut(); remember(); emitInput(); });

  host.addEventListener("beforeinput", (event) => {
    if (disabled) { event.preventDefault(); return; }
    // Normalise structure ourselves: paragraph breaks go through splitBlockAtCaret.
    if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") { event.preventDefault(); splitBlockAtCaret(); remember(); emitInput(); }
    if (event.inputType === "historyUndo") { event.preventDefault(); undo(); }
    if (event.inputType === "historyRedo") { event.preventDefault(); redo(); }
  });

  host.addEventListener("input", (event) => {
    if (event.isTrusted === false) return; // our own dispatch
    if (!composing) {
      cleanZeroWidth();
      if (!host.firstElementChild) host.append(blockElement({ type: "paragraph", runs: [] }));
      applyBlockShortcut();
      applyInlineShortcut();
    }
    remember();
    updateEmpty();
    onChange?.();
  });

  host.addEventListener("paste", (event) => {
    if (disabled) { event.preventDefault(); return; }
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    // Pasted Markdown keeps its structure (headings, lists, code fences) like desktop.
    const selection = getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) selection.getRangeAt(0).deleteContents();
    const blocks = parseDraft(text);
    const block = currentBlock();
    if (blocks.length === 1 && blocks[0].type === "paragraph") {
      const range = getSelection().getRangeAt(0);
      const nodes = [];
      appendRuns({ append: (n) => nodes.push(n) }, blocks[0].runs.length ? blocks[0].runs : [{ text: "" }]);
      for (const node of nodes.reverse()) range.insertNode(node);
      const last = nodes[0];
      if (last) { range.setStartAfter(last); range.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(range); }
    } else if (block) {
      const empty = !block.textContent.replace(/\u200b/g, "");
      const elements = blocks.map(blockElement);
      if (empty) block.replaceWith(...elements); else {
        const split = splitBlockAtCaret();
        (split || block).before(...elements.slice(0, -1));
        const lastElement = elements[elements.length - 1];
        if (split && !split.textContent) split.replaceWith(lastElement); else (split || block).before(lastElement);
      }
      placeCaretAtEnd(elements[elements.length - 1]);
    }
    host.normalize();
    remember();
    emitInput();
  });

  host.addEventListener("drop", (event) => { event.preventDefault(); });

  // ---- public surface (textarea-compatible) ----
  Object.defineProperties(host, {
    value: {
      configurable: true,
      get() { return snapshotText(); },
      set(next) {
        render(String(next ?? ""));
        lastSnapshot = snapshotText();
        undoStack.length = 0; redoStack.length = 0;
      },
    },
    disabled: {
      configurable: true,
      get() { return disabled; },
      set(next) {
        disabled = Boolean(next);
        host.contentEditable = disabled ? "false" : "true";
        host.setAttribute("aria-disabled", disabled ? "true" : "false");
      },
    },
    placeholder: {
      configurable: true,
      get() { return placeholder; },
      set(next) { placeholder = String(next ?? ""); host.setAttribute("data-placeholder", placeholder); },
    },
    selectionStart: { configurable: true, get() { return host.value.length; } },
  });
  host.setSelectionRange = () => placeCaretAtEnd();
  host.insertMarkdown = (text) => { host.value = `${host.value}${text}`; placeCaretAtEnd(); emitInput(); };
  host.formatSelection = format;
  host.applyBlockStyle = (type) => {
    const block = currentBlock();
    if (!block) return;
    const next = setBlockType(block, type, undefined);
    placeCaretAtEnd(next);
    remember(); emitInput();
  };
  /** Sets a link on the selection; an empty address removes it. Returns false for an unsafe address. */
  host.applyLink = (address) => {
    const picked = selectionInBlock() || restoreRemembered();
    if (!picked) return false;
    const runs = setLink(runsOf(picked.block), picked.start, picked.end, address ? address : null);
    if (!runs) return false;
    replaceRuns(picked.block, runs, picked.start, picked.end);
    return true;
  };
  /** State for the selection toolbar, or null when nothing formattable is selected. */
  host.selectionFormat = () => {
    const picked = selectionInBlock();
    if (!picked) return null;
    rememberSelection();
    const range = getSelection().getRangeAt(0);
    return { type: picked.block.dataset.block || "paragraph", rect: range.getBoundingClientRect(), ...formatState(runsOf(picked.block), picked.start, picked.end) };
  };

  render("");
  lastSnapshot = "";
  return host;
}
