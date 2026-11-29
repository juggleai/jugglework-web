// Local stub of the Cloud API surface used by JuggleWork Web, for manual/visual verification only.
import { createServer } from "node:http";

const PORT = Number(process.env.STUB_PORT || 4188);
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-jugglework-org-id, accept, last-event-id",
  "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
};
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", ...cors }); res.end(JSON.stringify(body)); };

let seq = 0;
const ORGS = [
  { id: "o0", name: "个人空间", kind: "personal", role: "owner", tier: "pro" },
  { id: "o1", name: "演示组织", kind: "organization", role: "owner", tier: "team" },
  { id: "o2", name: "设计团队", kind: "organization", role: "member", tier: "team" },
];
let activeOrgId = "o1";
const DEVICE = { id: "dev-1", displayName: "演示 MacBook", presence: "online", localControlEnabled: true, platform: "macOS", appVersion: "1.2.42", protocolVersion: 1, connectionGeneration: 3,
  capabilities: { features: ["session.steer", "session.model-selection", "session.permission-mode", "session.prompt-model", "session.prompt-variant"], operations: ["workspace.list", "session.list", "session.snapshot", "session.prompt", "session.abort", "session.create", "session.model.set", "session.permission-mode.set", "interaction.permission.reply"].map((operation) => ({ operation, payloadVersions: operation === "session.prompt" ? [1, 2] : [1] })) } };
const stubLog = [];
const controls = new Map();
const commands = new Map();
const streams = new Set();
let evSeq = 0;
const T = "2026-11-27T10:00:00.000Z";
const part = (type, text, extra = {}) => ({ type, id: `p${++seq}`, text, ...extra });
const tool = (name, title, status) => ({ type: "tool", id: `p${++seq}`, name, title, status, input: null, output: null });
const permissionMode = { revision: 1, requestedMode: "request-approval", effectiveMode: "request-approval", profileVersion: 3, updatedAt: 1796000000000 };
const remote = {
  workspaces: [{ id: "ws1", name: "jugglework" }, { id: "ws2", name: "jugglechat-server" }],
  sessions: [{ id: "s1", workspaceId: "ws1", title: "Web端", status: "running", updatedAt: new Date().toISOString() }, { id: "s2", workspaceId: "ws1", title: "性能优化", status: "idle", updatedAt: new Date(Date.now() - 86400000).toISOString() }],
  messages: [
    { id: "m1", role: "user", createdAt: T, completedAt: T, parts: [part("text", "帮我把 web 端对齐 desktop 的界面")] },
    { id: "m2", role: "assistant", createdAt: T, completedAt: null, parts: [part("reasoning", "先看两个仓库的结构。"), part("text", "我先看一下 **两个仓库** 的结构：\n\n- `jugglework-web`\n- `jugglework-desktop`"), tool("bash", "ls apps", "completed"), tool("read", "app.js", "running")] },
  ],
  todos: [{ id: "t1", content: "阅读 desktop 布局", status: "completed", priority: "high" }, { id: "t2", content: "重写 web 壳层", status: "in_progress", priority: "high" }, { id: "t3", content: "补充测试", status: "pending", priority: "medium" }],
  interactions: [{ id: "i1", sessionId: "s1", runId: null, status: "pending", title: "允许执行 bash", createdAt: T, expiresAt: null, type: "permission", description: "npm test", permittedResponses: ["allow_once", "reject"], resolution: null }],
};
function evEnvelope(cs, data, commandId = null) { evSeq += 1; return { schemaVersion: 1, payloadVersion: 1, eventId: `00000000-0000-4000-8000-${String(evSeq).padStart(12, "0")}`, cursor: evSeq, sequence: evSeq, controlSessionId: cs.id, deviceId: DEVICE.id, commandId, workspaceId: cs.scope.workspaceId, sessionId: cs.scope.sessionId, runId: null, occurredAt: T, data }; }
function pushEvent(csId, data, commandId) { const cs = controls.get(csId); if (!cs) return; const e = evEnvelope(cs, data, commandId); for (const w of streams) if (w.csId === csId) w.res.write(`id: ${e.cursor}\nevent: message\ndata: ${JSON.stringify(e)}\n\n`); }
function desktopEvents(req, res, csId) { res.writeHead(200, { "content-type": "text/event-stream", ...cors }); const w = { csId, res }; streams.add(w); req.on("close", () => streams.delete(w)); }
async function desktopCommand(req, res, csId) {
  const b = await body(req); const cs = controls.get(csId); const cid = id("cmd");
  const args = b.arguments || {};
  let result;
  if (b.operation === "workspace.list") result = { workspaces: remote.workspaces };
  else if (b.operation === "session.list") result = { sessions: remote.sessions.filter((x) => x.workspaceId === args.workspaceId) };
  else if (b.operation === "session.snapshot") result = { schemaVersion: 1, workspace: remote.workspaces.find((w) => w.id === args.workspaceId), session: { id: args.sessionId, workspaceId: args.workspaceId, title: remote.sessions.find((x) => x.id === args.sessionId).title, status: remote.sessions.find((x) => x.id === args.sessionId).status, createdAt: T, updatedAt: T, activeRunId: remote.sessions.find((x) => x.id === args.sessionId).status === "running" ? "run1" : null }, modelPreference: { revision: 1, mode: "explicit", model: { providerID: "p1", modelID: "m1" }, updatedAt: 1796000000000 }, modelVariants: [{ providerID: "p1", modelID: "m1", variants: ["low", "medium", "high"] }], permissionMode: { ...permissionMode }, messages: remote.messages, todos: remote.todos, interactions: args.sessionId === "s1" ? remote.interactions : [], pendingOperations: [], capturedAt: T };
  else if (b.operation === "session.create") { const sid = id("s"); remote.sessions.unshift({ id: sid, workspaceId: args.workspaceId, title: args.title, status: "idle", updatedAt: new Date().toISOString() }); result = { sessionId: sid }; }
  else if (b.operation === "session.permission-mode.set") {
    permissionMode.revision += 1; permissionMode.requestedMode = args.requestedMode; permissionMode.effectiveMode = args.requestedMode; permissionMode.updatedAt += 1;
    stubLog.push({ operation: b.operation, args }); result = { ...permissionMode };
  }
  else if (b.operation === "session.prompt") { stubLog.push({ operation: b.operation, payloadVersion: b.payloadVersion, args }); result = { disposition: "started", runId: "run2", generation: 1 }; }
  else result = { status: "ok" };
  const terminal = { id: cid, commandId: cid, controlSessionId: csId, deviceId: DEVICE.id, idempotencyKey: b.idempotencyKey, status: "succeeded", result: { operation: b.operation, result } };
  commands.set(cid, terminal);
  json(res, 202, { commandId: cid, controlSessionId: csId, deviceId: DEVICE.id, idempotencyKey: b.idempotencyKey, status: "pending" });
  if (b.operation === "session.snapshot") setTimeout(() => pushEvent(csId, { type: "command.lifecycle", commandId: cid, status: "succeeded" }, cid), 80);
  if (b.operation === "interaction.permission.reply") setTimeout(() => { remote.interactions[0] = { ...remote.interactions[0], status: "resolved", resolution: args.response }; pushEvent(csId, { type: "interaction.upsert", interaction: remote.interactions[0] }); }, 100);
}

const smsSentAt = {};
const conversations = new Map();
const messages = new Map();
const runs = new Map();
const runBodies = [];
const id = (p) => `${p}_${++seq}`;
const now = () => new Date().toISOString();

const ANSWER = "好的，下面是一个示例：\n\n## 要点\n\n1. **先列目标**，再拆步骤\n2. 使用 `npm test` 验证\n\n```js\n// 求和\nconst sum = (a, b) => a + b;\nconsole.log(sum(1, 2), \"ok\");\n```\n\n```python\n@cache\ndef fib(n):\n    return n if n < 2 else fib(n - 1) + fib(n - 2)\n```\n\n| 项目 | 状态 |\n| --- | --- |\n| 登录 | 完成 |\n| 对话 | 进行中 |\n\n参见 [文档](https://example.com)。";

function body(req) { return new Promise((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d ? JSON.parse(d) : {})); }); }
function conv(c) { return { id: c.id, title: c.title, defaultProviderId: "p1", defaultModelId: "m1", activeRunId: c.activeRunId || "", revision: c.revision, createdAt: c.createdAt, updatedAt: c.updatedAt }; }

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname.replace("/jwork/api", "");
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  if (p === "/ready") return json(res, 200, { ok: true });
  if (p === "/auth/sms/send-code") {
    const b = await body(req);
    if (!/^1[3-9]\d{9}$/.test(String(b.phone || ""))) return json(res, 400, { error: "invalid_phone", message: "请输入有效的中国大陆手机号。" });
    if (smsSentAt[b.phone] && Date.now() - smsSentAt[b.phone] < 8000) { res.setHeader("Retry-After", "8"); return json(res, 429, { error: "rate_limited", message: "验证码发送过于频繁，请稍后重试。" }); }
    smsSentAt[b.phone] = Date.now();
    console.log(`[stub] sms code for ${b.phone}: 123456`);
    return json(res, 200, { success: true, expiresAt: new Date(Date.now() + 300000).toISOString(), resendAfter: 8 });
  }
  if (p === "/auth/sign-in/sms") {
    const b = await body(req);
    if (b.code !== "123456") return json(res, 401, { error: "invalid_code", message: "手机号或验证码无效。" });
    return json(res, 200, { token: "jws_stub", user: { id: "u1", name: null, account: "u_" + b.phone.slice(-4), phone: b.phone }, registered: b.phone.endsWith("0000") });
  }
  if (p === "/auth/sign-in/account") return json(res, 200, { token: "jws_stub", user: { id: "u1", name: "测试用户", account: "tester" } });
  if (p === "/v1/me" && req.method === "GET") {
    if (req.headers.authorization !== "Bearer jws_stub") return json(res, 401, { error: "unauthorized", message: "Authentication is required." });
    return json(res, 200, { user: { id: "u1", name: null, account: "u_8000", phone: "13800138000" } });
  }
  if (p === "/v1/me/orgs") return json(res, 200, { orgs: ORGS, activeOrgId });
  if (p === "/v1/me/active-organization" && req.method === "POST") { const b = await body(req); if (!ORGS.some((o) => o.id === b.organizationId)) return json(res, 404, { error: "not_found", message: "no such org" }); activeOrgId = b.organizationId; return json(res, 200, { success: true }); }
  if (p === "/v1/tenant-account") {
    const personal = activeOrgId === "o0";
    return json(res, 200, { kind: personal ? "personal" : "organization", tier: personal ? "pro" : "team", status: "active", tierVersion: "1", points: { available: personal ? "1280" : "0", reserved: "0", version: "1" }, permissions: { canViewLedger: true, canManageBilling: true } });
  }
  if (p === "/v1/me/desktop-config") return json(res, 200, { desktopRemoteFeatureGates: { schemaVersion: 1, enrollment: true, readOnlyControl: true, sessionMutation: true, interactions: true }, desktopRemotePolicyVersion: "stub-1" });
  if (p === "/v1/desktop-devices") return json(res, 200, { items: [DEVICE] });
  if (p === "/v1/desktop-control-sessions" && req.method === "POST") { const b = await body(req); const cs = { id: id("cs"), deviceId: DEVICE.id, status: "active", expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(), authenticatedAt: now(), lastActiveAt: now(), scope: b }; controls.set(cs.id, cs); return json(res, 201, cs); }
  let cm;
  if ((cm = p.match(/^\/v1\/desktop-control-sessions\/([^/]+)$/)) && req.method === "DELETE") { controls.delete(cm[1]); res.writeHead(204, cors); return res.end(); }
  if ((cm = p.match(/^\/v1\/desktop-control-sessions\/([^/]+)\/commands$/)) && req.method === "POST") return desktopCommand(req, res, cm[1]);
  if ((cm = p.match(/^\/v1\/desktop-control-sessions\/([^/]+)\/commands\/([^/]+)$/))) { const c = commands.get(cm[2]); return c ? json(res, 200, c) : json(res, 404, { error: "not_found", message: "x" }); }
  if ((cm = p.match(/^\/v1\/desktop-control-sessions\/([^/]+)\/events$/))) return desktopEvents(req, res, cm[1]);
  if (p === "/v1/plugins") return json(res, 200, { items: [{ id: "pl1", name: "Design Review", description: "审阅设计稿并给出建议", status: "active", memberCount: 3 }, { id: "pl2", name: "Release Notes", description: "", status: "active", memberCount: 2 }] });
  if (p === "/v1/mcp-connections") return json(res, 200, { connections: [{ id: "c1", name: "GitHub", status: "active", connectedForMe: true, needsReconnect: false }, { id: "c2", name: "Linear", status: "active", connectedForMe: false, needsReconnect: true }, { id: "c3", name: "Notion", status: "active", connectedForMe: false, needsReconnect: false }] });
  if (p === "/__log") return json(res, 200, stubLog);
  if (p === "/v1/chat/config") return json(res, 200, { schemaVersion: 1, enabled: true, webSearch: { available: process.env.STUB_WEB_SEARCH !== "off" }, defaultProviderId: "p1", defaultModelId: "m1", limits: { maxInputBytes: 2000, maxOutputTokens: 4096, runTimeoutSeconds: 120 } });
  if (p === "/v1/chat/models") return json(res, 200, { items: [{ providerId: "p1", providerName: "JuggleRouter", modelId: "m1", modelName: "claude-sonnet-5.5", contextWindow: 200000, variants: ["low", "medium", "high"] }, { providerId: "p1", providerName: "JuggleRouter", modelId: "m2", modelName: "gpt-5", variants: [] }, { providerId: "p2", providerName: "Anthropic", modelId: "m3", modelName: "claude-opus-4", variants: [] }, { providerId: "p2", providerName: "Anthropic", modelId: "m4", modelName: "claude-haiku-4", variants: [] }, { providerId: "p3", providerName: "DeepSeek", modelId: "m5", modelName: "deepseek-v4", variants: [] }] });
  if (p === "/v1/chat/conversations" && req.method === "GET") return json(res, 200, { items: [...conversations.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(conv), nextCursor: "" });
  if (p === "/v1/chat/conversations" && req.method === "POST") {
    const b = await body(req); const c = { id: id("conv"), title: b.title || "新对话", revision: 1, createdAt: now(), updatedAt: now() };
    conversations.set(c.id, c); messages.set(c.id, []); return json(res, 201, conv(c));
  }
  let m;
  if ((m = p.match(/^\/v1\/chat\/conversations\/([^/]+)$/))) {
    const c = conversations.get(m[1]); if (!c) return json(res, 404, { error: "not_found", message: "x" });
    if (req.method === "GET") return json(res, 200, conv(c));
    if (req.method === "PATCH") { const b = await body(req); c.title = b.title || c.title; c.revision += 1; return json(res, 200, conv(c)); }
    if (req.method === "DELETE") { conversations.delete(m[1]); res.writeHead(204, cors); return res.end(); }
  }
  if ((m = p.match(/^\/v1\/chat\/conversations\/([^/]+)\/messages$/))) return json(res, 200, { items: messages.get(m[1]) || [], nextCursor: 0 });
  if ((m = p.match(/^\/v1\/chat\/conversations\/([^/]+)\/runs$/))) {
    const b = await body(req); const c = conversations.get(m[1]); const list = messages.get(m[1]);
    for (const r of runs.values()) if (r.conversationId === m[1] && r.clientRequestId === b.clientRequestId) return json(res, 200, { ...runView(r), replayed: true });
    if (b.webSearch && process.env.STUB_WEB_SEARCH === "off") return json(res, 422, { error: "web_search_unavailable", message: "Web search is not available for this organization." });
    runBodies.push(b);
    let userId = b.userMessageId;
    if (b.operation !== "regenerate") {
      userId = id("msg"); list.push({ id: userId, conversationId: m[1], role: "user", parts: b.parts, status: "completed", sequence: list.length + 1, current: true });
      if (c.title === "新对话") c.title = b.parts[0].text.slice(0, 40);
    } else for (const x of list) if (x.role === "assistant") x.current = false;
    const aid = id("msg");
    list.push({ id: aid, conversationId: m[1], role: "assistant", parts: [], status: "pending", sequence: list.length + 1, current: true });
    const run = { id: id("run"), conversationId: m[1], clientRequestId: b.clientRequestId, userMessageId: userId, assistantMessageId: aid, status: "queued", lastEventSequence: 0, events: [], cancelled: false };
    runs.set(run.id, run); c.activeRunId = run.id; c.updatedAt = now();
    generate(run, list, c, Boolean(b.webSearch));
    return json(res, 202, { ...runView(run), replayed: false, eventsUrl: `/api/v1/chat/runs/${run.id}/events` });
  }
  if ((m = p.match(/^\/v1\/chat\/runs\/([^/]+)$/))) { const r = runs.get(m[1]); return r ? json(res, 200, runView(r)) : json(res, 404, { error: "not_found", message: "x" }); }
  if ((m = p.match(/^\/v1\/chat\/runs\/([^/]+)\/cancel$/))) { const r = runs.get(m[1]); if (r) r.cancelled = true; return json(res, 202, runView(r)); }
  if ((m = p.match(/^\/v1\/chat\/runs\/([^/]+)\/events$/))) {
    const r = runs.get(m[1]); let after = Number(url.searchParams.get("after") || 0);
    res.writeHead(200, { "content-type": "text/event-stream", ...cors });
    const timer = setInterval(() => {
      for (const e of r.events) if (e.sequence > after) { res.write(`id: ${e.sequence}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); after = e.sequence; }
      if (r.events.some((e) => e.sequence <= after && e.type.startsWith("run.") && e.type !== "run.started")) { clearInterval(timer); res.end(); }
    }, 60);
    req.on("close", () => clearInterval(timer));
    return;
  }
  if (p === "/__runs") return json(res, 200, runBodies);
  json(res, 404, { error: "not_found", message: p });
}).listen(PORT, "127.0.0.1", () => console.log(`stub http://127.0.0.1:${PORT}`));

function runView(r) {
  const list = messages.get(r.conversationId); const a = list.find((x) => x.id === r.assistantMessageId);
  return { id: r.id, conversationId: r.conversationId, userMessageId: r.userMessageId, assistantMessageId: r.assistantMessageId, status: r.status, lastEventSequence: r.lastEventSequence, assistant: a };
}
function emit(r, type, data) { r.lastEventSequence += 1; r.events.push({ schemaVersion: 1, runId: r.id, sequence: r.lastEventSequence, type, occurredAt: now(), data }); }
const SEARCH_ITEMS = [
  { title: "联邦储备委员会宣布利率决定", url: "https://news.example.com/fed", siteName: "示例新闻", date: "2026-11-28", snippet: "..." },
  { title: "恶意链接", url: "javascript:alert(1)", siteName: "evil", date: "", snippet: "" },
  { title: "市场收盘综述", url: "https://markets.example.org/close", siteName: "", date: "2026-11-27", snippet: "..." },
];
async function generate(r, list, c, webSearch = false) {
  const a = list.find((x) => x.id === r.assistantMessageId);
  await new Promise((x) => setTimeout(x, 150)); r.status = "running"; a.status = "streaming"; emit(r, "run.started", { runId: r.id, messageId: a.id });
  let text = "";
  let answer = ANSWER;
  if (webSearch) {
    emit(r, "tool.search.started", { messageId: a.id, callId: "call_1", query: "最新 利率 决定" });
    await new Promise((x) => setTimeout(x, 700));
    const part = { type: "sources", callId: "call_1", query: "最新 利率 决定", status: "ok", items: SEARCH_ITEMS };
    a.parts = [{ type: "text", text: "" }, part];
    emit(r, "tool.search.completed", { messageId: a.id, callId: "call_1", query: part.query, status: "ok", items: part.items });
    answer = "利率维持不变[1]，市场收盘小幅上涨[3]，另有未知引用[9]。";
  }
  for (const ch of answer.match(/[\s\S]{1,6}/g)) {
    if (r.cancelled) { r.status = "cancelled"; a.status = text ? "partial" : "failed"; c.activeRunId = ""; emit(r, "run.cancelled", { runId: r.id, messageId: a.id, status: "cancelled" }); return; }
    await new Promise((x) => setTimeout(x, 40)); text += ch; a.parts = [{ type: "text", text }, ...a.parts.filter((part) => part.type === "sources")]; emit(r, "message.delta", { messageId: a.id, text: ch });
  }
  a.status = "completed"; r.status = "completed"; c.activeRunId = ""; c.updatedAt = now();
  emit(r, "message.completed", { messageId: a.id, runId: r.id, status: "completed" }); emit(r, "run.completed", { runId: r.id, messageId: a.id, status: "completed" });
}
