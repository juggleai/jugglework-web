// Builds the remote `session.prompt` arguments for the composer. Plain text keeps the v1 shape; as soon as the
// draft carries image attachments the prompt becomes a v2 ordered `parts` list (text first, then files), which
// the server validates strictly (see desktop_control.go: unknown fields rejected, data URL must match the mime).

export const PROMPT_FILE_LIMITS = Object.freeze({ maxFiles: 3, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 });
const DATA_URL = /^data:(image\/png|image\/jpeg|image\/gif|image\/webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Decoded byte length of a base64 payload (padding aware), without decoding it. */
export function base64DecodedBytes(encoded) {
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  return Math.floor(encoded.length / 4) * 3 - padding;
}

/** Safe, readable file name for an attachment: no separators or control characters, never empty, bounded. */
export function attachmentFilename(name, mime, now = new Date()) {
  const extension = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[mime] || "png";
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  const cleaned = String(name || "").replace(/[\\/\u0000-\u001f\u007f]/g, "").trim();
  const safe = cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : `sketch-${stamp}.${extension}`;
  return [...safe].slice(0, 120).join("");
}

/**
 * Validates and adds an image attachment. Returns `{ attachments }` on success or `{ error }` with a message
 * the UI can show. Attachments are `{ id, filename, mime, dataUrl, bytes }`.
 */
export function addImageAttachment(attachments, { dataUrl, filename, id }) {
  const match = DATA_URL.exec(String(dataUrl || ""));
  if (!match) return { error: "只支持 PNG、JPEG、GIF 或 WebP 图片" };
  const bytes = base64DecodedBytes(match[2]);
  if (bytes <= 0) return { error: "图片内容为空" };
  if (bytes > PROMPT_FILE_LIMITS.maxFileBytes) return { error: "单张图片不能超过 10 MB" };
  if (attachments.length >= PROMPT_FILE_LIMITS.maxFiles) return { error: `最多附加 ${PROMPT_FILE_LIMITS.maxFiles} 张图片` };
  const total = attachments.reduce((sum, item) => sum + item.bytes, 0) + bytes;
  if (total > PROMPT_FILE_LIMITS.maxTotalBytes) return { error: "图片总大小不能超过 20 MB" };
  const name = attachmentFilename(filename, match[1]);
  return { attachments: [...attachments, { id, filename: name, mime: match[1], dataUrl, bytes }] };
}

export function removeAttachment(attachments, id) {
  return attachments.filter((item) => item.id !== id);
}

/**
 * Prompt arguments for `session.prompt`. Returns `{ payloadVersion, arguments }`.
 * Without attachments this is the existing v1 shape. With attachments it is v2 `parts`; the optional `model` and
 * `variant` ride along unchanged because both versions accept them.
 */
export function buildPromptRequest({ workspaceId, sessionId, text, whenBusy, attachments = [], extra = {} }) {
  if (!attachments.length) return { payloadVersion: 1, arguments: { workspaceId, sessionId, prompt: text, whenBusy, ...extra } };
  const parts = [];
  if (text.trim()) parts.push({ type: "text", text });
  for (const item of attachments) parts.push({ type: "file", mime: item.mime, filename: item.filename, url: item.dataUrl });
  return { payloadVersion: 2, arguments: { workspaceId, sessionId, parts, whenBusy, ...extra } };
}

/**
 * Whether the drawing action may be used for the selected session, with the reason shown when it may not.
 * Needs v2 `session.prompt`, and v2 is not defined for end-to-end encrypted control sessions.
 */
export function drawAvailability({ nav, hasSession, supportsV2, encrypted, busy }) {
  if (nav !== "remote") return { enabled: false, reason: "快速对话暂不支持附加图像，请在远程会话中使用" };
  if (!hasSession) return { enabled: false, reason: "请先选择一个会话" };
  if (encrypted) return { enabled: false, reason: "端到端加密会话暂不支持图片" };
  if (!supportsV2) return { enabled: false, reason: "当前 Desktop 版本不支持附加图片" };
  if (busy) return { enabled: false, reason: "会话正在运行，请稍后再试" };
  return { enabled: true, reason: "" };
}
