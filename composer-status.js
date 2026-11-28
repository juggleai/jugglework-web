// DOM-free helpers for the composer's status controls, shared by quick chat and remote tasks:
// the context-size ring (same estimate heuristic as desktop's context-usage-data.ts), and the
// state behind the remote session's model, reasoning-effort and access-mode controls.

const MESSAGE_OVERHEAD_TOKENS = 4;
const PART_OVERHEAD_TOKENS = 2;

/** Light, model-independent token estimate: ~4 ASCII characters per token, one token per non-ASCII character. */
export function estimateTextTokens(text) {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of String(text ?? "")) {
    if (/\s/u.test(character)) ascii += 0.25;
    else if (character.codePointAt(0) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4 + nonAscii);
}

function safeJson(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try { return JSON.stringify(value) ?? ""; } catch { return String(value); }
}

function partTokens(part) {
  let text = "";
  if (part?.type === "text" || part?.type === "reasoning") text = String(part.text ?? "");
  else if (part?.type === "file") text = [part.filename, part.mime].filter(Boolean).join(" ");
  else if (part?.type === "tool") text = [part.name, part.title, safeJson(part.input), safeJson(part.output)].filter(Boolean).join("\n");
  const content = estimateTextTokens(text);
  return content > 0 ? content + PART_OVERHEAD_TOKENS : 0;
}

/** Estimated tokens held by the loaded conversation. Hidden system prompts and tool schemas are not counted. */
export function estimateMessagesTokens(messages) {
  let total = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.current === false) continue; // a superseded regenerated answer is not part of the context
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    const tokens = parts.reduce((sum, part) => sum + partTokens(part), 0);
    if (tokens > 0) total += tokens + MESSAGE_OVERHEAD_TOKENS;
  }
  return total;
}

export function formatTokenCount(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, "")}K`;
  return String(n);
}

/**
 * Summary behind the ring: { used, limit, percentage|null, label }. `limit` 0 means the model publishes none,
 * in which case there is no percentage and the ring stays empty.
 */
export function contextUsage(messages, limit, draftText = "") {
  const used = estimateMessagesTokens(messages) + estimateTextTokens(draftText);
  const cap = Number.isFinite(limit) && limit > 0 ? Math.round(limit) : 0;
  const percentage = cap > 0 ? Math.min(100, (used / cap) * 100) : null;
  const label = cap > 0
    ? `${percentage.toFixed(1)}% · ${formatTokenCount(used)} / ${formatTokenCount(cap)}`
    : `已使用约 ${formatTokenCount(used)} · 模型未提供上下文上限`;
  return { used, limit: cap, percentage, label };
}

const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

/** Orders reasoning levels the way desktop does: well-known names low to high, then the rest alphabetically. */
export function sortEfforts(values) {
  return [...new Set(values)].sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a);
    const ib = EFFORT_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return ia === -1 ? 1 : ib === -1 ? -1 : ia - ib;
    return a.localeCompare(b);
  });
}

/** The levels a remote session's current model publishes, from the snapshot's modelVariants. */
export function remoteEffortOptions(snapshot, model) {
  if (!model) return [];
  const entry = (snapshot?.modelVariants || []).find((item) => item.providerID === model.providerID && item.modelID === model.modelID);
  return entry ? sortEfforts(entry.variants) : [];
}

/** The model a remote task will use: the session's explicit preference, otherwise unknown (Desktop decides). */
export function remoteCurrentModel(snapshot) {
  const preference = snapshot?.modelPreference;
  return preference?.mode === "explicit" && preference.model ? preference.model : null;
}

/** What the access-mode control shows for a snapshot's permissionMode. */
export function accessModeView(permissionMode) {
  if (!permissionMode) return null;
  const { requestedMode, effectiveMode } = permissionMode;
  const full = effectiveMode === "full-access";
  const paused = effectiveMode === "full-access-paused";
  const suspended = effectiveMode === "full-access-suspended";
  return {
    requestedMode,
    effectiveMode,
    label: full ? "完全访问" : paused ? "完全访问已暂停" : suspended ? "完全访问已挂起" : "请求审批",
    warning: full || paused || suspended,
    fullAccessRequested: requestedMode === "full-access",
  };
}
