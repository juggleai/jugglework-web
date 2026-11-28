// DOM-free helpers for the quick-chat "+" menu. The Cloud chat API accepts one text part, so a file is
// attached by reading it in the browser and inlining its text as a fenced block.

export const MAX_TEXT_FILE_BYTES = 512 * 1024;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "env", "log", "xml", "html", "htm", "css", "scss",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "rb", "php", "sh",
  "zsh", "bash", "sql", "vue", "svelte", "lua", "r", "tex", "diff", "patch", "conf", "properties", "gradle",
]);

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
  return match ? match[1].toLowerCase() : "";
}

export function isTextFileCandidate(file) {
  if (!file) return false;
  const type = String(file.type || "").toLowerCase();
  if (type.startsWith("text/") || type === "application/json" || type === "application/xml" || type === "application/x-yaml") return true;
  return TEXT_EXTENSIONS.has(extensionOf(file.name));
}

/** Returns an error message, or "" when the file may be read. */
export function checkTextFile(file, maxBytes = MAX_TEXT_FILE_BYTES) {
  if (!isTextFileCandidate(file)) return `暂不支持“${file?.name || "该文件"}”，目前仅支持文本和代码文件`;
  if (file.size > maxBytes) return `“${file.name}”超过 ${Math.round(maxBytes / 1024)} KB，无法添加`;
  return "";
}

export function isProbablyText(content) {
  return typeof content === "string" && !content.includes("\u0000") && !content.includes("\uFFFD");
}

function fenceFor(content) {
  let longest = 0;
  for (const run of content.match(/`+/g) || []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** Renders one attachment as a fenced block. The fence is longer than any backtick run inside the content. */
export function formatTextAttachment(name, content) {
  const safeName = String(name || "文件").replace(/[\r\n`]+/g, " ").trim() || "文件";
  const body = String(content ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const fence = fenceFor(body);
  const language = extensionOf(safeName);
  return `文件：${safeName}\n${fence}${language}\n${body}\n${fence}`;
}

/** Appends attachment blocks after the current draft, separated by blank lines. */
export function appendAttachments(draft, blocks) {
  const parts = [String(draft ?? "").replace(/\s+$/, ""), ...blocks].filter((part) => part.length > 0);
  return `${parts.join("\n\n")}\n\n`;
}
