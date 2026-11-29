// DOM-free helpers for quick-chat web search: which sources a message carries, how they are numbered, and
// which [n] markers in an answer may become links. Result URLs come from a third party, so only http(s) passes.

const SEARCH_STATUS_TEXT = {
  ok: "",
  empty: "没有找到相关结果",
  failed: "搜索失败，以下回答未使用搜索结果",
  rate_limited: "搜索次数已达上限，以下回答未使用搜索结果",
  skipped: "此消息未使用联网搜索",
};

export function safeWebUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.toString() : "";
  } catch { return ""; }
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** The "sources" parts of a message, in the order the searches ran. */
export function sourceParts(message) {
  return (Array.isArray(message?.parts) ? message.parts : []).filter((part) => part?.type === "sources");
}

/**
 * Flat, numbered list across every search of a message. The server numbers results the same way (continuing
 * across rounds), so [n] in the answer points at entry n here. Items with an unsafe URL are dropped but still
 * take their number, which keeps later numbers aligned with what the model saw.
 */
export function numberedSources(message) {
  const entries = [];
  let number = 0;
  for (const part of sourceParts(message)) {
    if (part.status !== "ok") continue;
    for (const item of Array.isArray(part.items) ? part.items : []) {
      number += 1;
      const url = safeWebUrl(item?.url);
      if (!url) continue;
      entries.push({
        number, url,
        title: String(item?.title || "").trim() || hostOf(url) || url,
        site: String(item?.siteName || "").trim() || hostOf(url),
        date: String(item?.date || "").trim(),
        snippet: String(item?.snippet || "").trim(),
      });
    }
  }
  return entries;
}

/** One short line per search that did not produce usable results. */
export function searchNotes(message) {
  const notes = [];
  for (const part of sourceParts(message)) {
    const text = SEARCH_STATUS_TEXT[part.status];
    if (text) notes.push(text);
  }
  return [...new Set(notes)];
}

/** The most recent search that has started but not finished, from live events, for the "正在搜索" line. */
export function searchingQuery(message) {
  const pending = message?.searching;
  return pending && typeof pending.query === "string" ? pending.query : "";
}

/**
 * Splits text into plain and citation pieces. Only [n] that match a known source become citations; any other
 * bracketed number stays text, so a model that writes "[3]" without a third source cannot produce a dead link.
 */
export function splitCitations(text, sources) {
  const known = new Map(sources.map((source) => [source.number, source]));
  const pieces = [];
  let last = 0;
  for (const match of String(text).matchAll(/\[(\d{1,3})\]/g)) {
    const source = known.get(Number(match[1]));
    if (!source) continue;
    if (match.index > last) pieces.push({ text: text.slice(last, match.index) });
    pieces.push({ citation: source });
    last = match.index + match[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last) });
  return pieces;
}
