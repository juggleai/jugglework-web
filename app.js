import { applyRemoteSessionEvent, createRemoteSessionState, establishRemoteSnapshotBaseline, scheduleRemoteStateRecovery } from "./remote-session-state.js";
import { createRemoteSessionStream } from "./remote-session-stream.js";
import { controlSessionExpiry, createCloudRequestError, createRenewalState, isMutationOperation, transitionRenewal } from "./control-session-renewal.js";
import { createBrowserNotificationController, notificationForDeviceTransition, notificationForRemoteEvent, notificationForStreamTransition } from "./remote-notifications.js";
import { canCreateSession, normalizeSessionTitle, SessionCreationMachine } from "./session-creation.js";
import {
  commandAAD,
  encryptRemoteControlPayload,
  formatE2EEFingerprint,
  sha256Hex,
} from "./remote-e2ee.js";
import { immutableEncryptionBinding, negotiateEncryptedControlSession } from "./e2ee-negotiation.js";
import { decryptControllerCommandTerminal, decryptControllerEventEnvelope } from "./remote-e2ee-envelope.js";
import { createPendingEnqueueState, isDefinitiveEnqueueOutcome, prepareEnqueueSubmission, resolveBusyMode, validRemotePrompt } from "./busy-session-state.js";
import { decideWorkspaceActivation } from "./workspace-selection.js";
import { clear, h, icon, relativeTime } from "./dom-utils.js";
import { createMessageNode, createPartNode, domKey, upsertPartNode, appendAssistantFooter } from "./message-view.js";
import { createQuickChat } from "./quick-chat.js";
import { appendAttachments, checkTextFile, formatTextAttachment, isProbablyText, MAX_TEXT_FILE_BYTES } from "./text-attachments.js";
import { createComposerEditor } from "./composer-editor.js";
import { createDropdown } from "./dropdown.js";
import { mountComposerToolbar } from "./composer-toolbar.js";
import { addImageAttachment, buildPromptRequest, drawAvailability, removeAttachment } from "./prompt-attachments.js";
import { openSketchDialog } from "./sketch-canvas.js";
import { accessOptions, accessTrigger, closeContextPopover, effortRows, openContextPopover, renderContextRing } from "./composer-controls.js";
import { accessModeView, contextUsage, remoteCurrentModel, remoteEffortOptions } from "./composer-status.js";
import { installViewportTracking } from "./viewport.js";
import { createSessionStore, isAuthRejection } from "./session-store.js";
import { createTooltip } from "./tooltip.js";
import { createSidebarFlyout } from "./sidebar-flyout.js";
import { createSidebarResizer } from "./sidebar-resize.js";
import {
  accountDisplayName, accountInitial, consoleUrl, feedbackUrl, formatPoints, normalizeSettingsSection,
  organizationGroups, SETTINGS_GROUPS, tierLabel, upgradeContext,
} from "./account-model.js";
import { createResendCooldown, describeLoginError, loginFieldsError, phoneError, resendSeconds, signInRequestFor, smsCodeRequest } from "./login-state.js";

const DISABLED_GATES = Object.freeze({
  enrollment: false,
  readOnlyControl: false,
  sessionMutation: false,
  interactions: false,
  backgroundLifecycle: false,
  eventCompaction: false,
  multiInstanceRouting: false,
  payloadEncryption: false,
  busySessionSteer: false,
  busySessionEnqueue: false,
  nativeMobile: false,
});

const GATE_LABELS = Object.freeze({
  enrollment: "设备注册",
  readOnlyControl: "只读控制",
  sessionMutation: "会话写操作",
  interactions: "权限与问答",
  backgroundLifecycle: "后台运行",
  eventCompaction: "事件压缩",
  multiInstanceRouting: "多实例路由",
  payloadEncryption: "端到端加密",
  busySessionSteer: "运行中 steer",
  busySessionEnqueue: "持久化队列",
  nativeMobile: "原生移动端",
});

const state = {
  attachments: [], // images attached to the next remote prompt (sketches), { id, filename, mime, dataUrl, bytes }
  remoteEffort: "", // reasoning level chosen for the next remote prompt ("" = Desktop default)
  token: null,
  user: null,
  organizations: [],
  activeOrgId: null,
  featureGates: { ...DISABLED_GATES },
  policyVersion: null,
  devices: [],
  selectedDeviceId: null,
  loginMode: "sms",
  smsCooldownTimer: null,
  sendingCode: false,
  cloud: { ready: false, cors: false, wssRoute: false },
  refreshTimer: null,
  controlSession: null,
  controlRenewal: createRenewalState(),
  workspaces: [],
  sessions: [],
  selectedWorkspaceId: null,
  selectedSessionId: null,
  snapshot: null,
  controlGeneration: 0,
  controlBusy: false,
  sessionCreationAttempt: null,
  activeRunId: null,
  activeRunGeneration: 0,
  pendingEnqueues: createPendingEnqueueState(100, window.localStorage),
  remoteModel: null,
  remoteStream: null,
  remoteStreamState: "CLOSED",
  remoteConnectionEpoch: 0,
  remoteEventBuffer: [],
  remoteRecovery: null,
  encryptedSessions: new Map(),
  encryptedCommandAttempts: new Map(),
  nav: "chat",
  settingsSection: "general",
  previewNav: null,
  tenantAccount: null,
  accountBusy: false,
  accountError: "",
  sessionLoadError: null,
  sidebarFilter: "",
  panelTab: "todos",
  autoFollow: true,
  userMenuOpen: false,
};

const element = (id) => document.getElementById(id);
const baseUrlInput = element("baseUrl");
const logElement = element("log");
const gateList = element("gateList");
const deviceList = element("deviceList");
const readiness = element("readiness");

// Composer widgets must exist before the first render reads promptInput.value.
const promptEditor = createComposerEditor(element("promptInput"), {
  onSubmit: () => { if (!element("sendPromptButton").disabled && !element("sendPromptButton").classList.contains("hidden")) void submitComposer(); },
});
mountComposerToolbar(promptEditor);
createDropdown(element("modelSelect"), { ariaLabel: "更换模型", searchable: true, searchPlaceholder: "搜索提供商和模型...", emptyText: "没有匹配的模型。" });
createDropdown(element("effortSelect"), { ariaLabel: "思考强度", heading: "思考强度" });
createDropdown(element("accessSelect"), { ariaLabel: "权限模式", variant: "rich", width: 360, chevron: "chevrons" }).dataset.style = "compact";
createDropdown(element("whenBusySelect"), { ariaLabel: "会话忙碌时", heading: "会话忙碌时" }).setOptions([
  { value: "reject", label: "忙碌时拒绝", short: "拒绝", description: "会话正在运行时不发送" },
  { value: "steer", label: "Steer 当前运行", short: "Steer", description: "把消息送入正在运行的任务" },
  { value: "enqueue", label: "本机持久排队", short: "排队", description: "等当前任务结束后依次执行" },
], "reject");

/* ------------------------------------------------------------------ */
const THEME_KEY = "jugglework.web.theme.v1";
const shell = element("appShell");
let sidebarFlyout = null;
createTooltip(element("tooltip"));
const MOBILE_QUERY = window.matchMedia("(max-width: 900px)");
const notifications = createBrowserNotificationController({
  focus() {
    window.focus();
    if (state.nav !== "remote") setNav("remote");
  },
});

const sessionCreation = new SessionCreationMachine({
  currentContext() {
    const device = selectedDevice();
    return {
      deviceId: state.selectedDeviceId,
      controlGeneration: state.controlGeneration,
      workspaceId: state.selectedWorkspaceId,
      accountId: state.user?.id ?? null,
      organizationId: state.activeOrgId,
      encryptionBinding: state.sessionCreationAttempt?.controlSession
        ? immutableEncryptionBinding(state.sessionCreationAttempt.controlSession, state.encryptedSessions.get(state.sessionCreationAttempt.controlSession.id))
        : null,
    };
  },
  createKey: () => crypto.randomUUID(),
  openControlSession,
  async renewControlSession(controlSession) {
    const renewed = await request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}/renew`, {
      method: "POST",
      body: { schemaVersion: 1 },
    });
    if (renewed?.id !== controlSession.id || renewed.deviceId !== controlSession.deviceId || renewed.status !== "active") {
      throw new Error("Workspace control session renewal response is invalid");
    }
    return renewed;
  },
  executeCreate: runSessionCreationCommand,
  resumeCommand: resumeSessionCreationCommand,
  listSessions: refreshRemoteSessions,
  establishBaseline: (sessionId) => selectRemoteSession(sessionId, { propagateFailure: true }),
  disposeControlSession(controlSession) {
    dropEncryptedControlSession(controlSession?.id);
    return request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}`, { method: "DELETE" });
  },
  onChange(attempt) {
    state.sessionCreationAttempt = attempt;
    renderSessionCreationGuidance();
    renderRemoteBrowser();
  },
});

export function normalizeBaseUrl(value) {
  const url = new URL(String(value || "").trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Server 地址必须使用 HTTP(S)");
  if (url.username || url.password || url.search || url.hash) throw new Error("Server 地址不能包含凭证、查询参数或片段");
  let pathname = url.pathname.replace(/\/+$/, "");
  if (pathname === "/jwork/api") pathname = "";
  else if (pathname === "/jwork") pathname = "";
  else if (pathname !== "") throw new Error("请输入部署 origin，例如 https://work.juggle.im");
  url.pathname = pathname || "/";
  return url.toString().replace(/\/$/, "");
}

function apiRoot() {
  return `${normalizeBaseUrl(baseUrlInput.value)}/jwork/api`;
}

function redact(value) {
  return String(value ?? "")
    .replace(/jws_[A-Za-z0-9_-]+/g, "jws_[REDACTED]")
    .replace(/jwenroll_[A-Za-z0-9_-]+/g, "jwenroll_[REDACTED]")
    .replace(/jwdagent_[A-Za-z0-9_-]+/g, "jwdagent_[REDACTED]")
    .replace(/("?(?:password|token|accessToken|authorization)"?\s*[:=]\s*")([^"]+)(")/gi, "$1[REDACTED]$3");
}

function log(level, message, data) {
  const row = document.createElement("div");
  row.className = "log-entry";
  const timestamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const serialized = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  row.innerHTML = `<span class="log-time"></span><span class="log-level"></span><span class="log-message"></span>`;
  row.children[0].textContent = timestamp;
  row.children[1].textContent = level.toUpperCase();
  row.children[1].classList.add(level);
  row.children[2].textContent = redact(`${message}${serialized}`);
  logElement.append(row);
  logElement.scrollTop = logElement.scrollHeight;
}

function toast(message) {
  const node = element("toast");
  node.textContent = message;
  node.classList.add("show");
  window.setTimeout(() => node.classList.remove("show"), 1800);
}

function showView(name) {
  const login = element("loginView");
  login.classList.toggle("hidden", name !== "login");
  shell.classList.toggle("hidden", name === "login");
  document.body.dataset.view = name;
  if (name !== "login") renderShell();
}

function showDeviceList() {
  resetRemoteBrowser();
  setNav("devices");
}

function openDeviceDetail(deviceId) {
  const device = state.devices.find((item) => item.id === deviceId);
  if (!device || device.presence !== "online") return;
  if (state.selectedDeviceId !== device.id) {
    resetRemoteBrowser();
    state.pendingEnqueues.clear();
  }
  state.selectedDeviceId = device.id;
  state.workspaces = [];
  state.sessions = [];
  state.selectedWorkspaceId = null;
  state.selectedSessionId = null;
  setNav("remote");
  renderReadiness();
  void loadRemoteWorkspaces();
}

async function request(path, options = {}) {
  const headers = new Headers({ Accept: "application/json", ...(options.headers || {}) });
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (state.activeOrgId) headers.set("x-jugglework-org-id", state.activeOrgId);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const method = options.method || "GET";
  const url = `${apiRoot()}${path}`;
  const started = performance.now();
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(options.timeout || 12_000),
    });
  } catch (error) {
    log("error", `${method} ${path} 网络失败`, { message: error instanceof Error ? error.message : "unknown" });
    throw error;
  }
  const text = await response.text();
  let payload = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  log(response.ok ? "success" : "error", `${method} ${path} → ${response.status} (${Math.round(performance.now() - started)}ms)`, response.ok ? undefined : payload);
  if (!response.ok) {
    const failure = createCloudRequestError(payload, response.status);
    // Only the sign-in endpoints may answer 401 for bad credentials; for everything else a 401 means the saved session is dead.
    if (state.token && response.status === 401 && !path.startsWith("/auth/")) expireSession();
    throw failure;
  }
  return payload;
}

function persistSession() {
  if (!state.token) return;
  try {
    sessionStore.save({ token: state.token, origin: new URL(normalizeBaseUrl(baseUrlInput.value)).origin, activeOrgId: state.activeOrgId, user: state.user });
  } catch { /* an unparsable server address is reported elsewhere */ }
}

let sessionExpiryHandled = false;
function expireSession() {
  if (sessionExpiryHandled) return;
  sessionExpiryHandled = true;
  sessionStore.clear();
  window.setTimeout(() => {
    sessionExpiryHandled = false;
    if (!state.token) return;
    logout();
    toast("登录已失效，请重新登录");
  }, 0);
}

/** Restores a saved sign-in after a refresh. Returns true when the app view was shown. */
async function restoreSession() {
  const saved = sessionStore.read();
  if (!saved) return false;
  let origin;
  try { origin = new URL(normalizeBaseUrl(baseUrlInput.value)).origin; } catch { return false; }
  // Restore the server the token belongs to, and never replay it anywhere else.
  baseUrlInput.value = saved.origin;
  if (saved.origin !== origin) origin = saved.origin;
  state.token = saved.token;
  state.activeOrgId = saved.activeOrgId;
  try {
    const me = await request("/v1/me");
    state.user = me?.user || saved.user;
    setBadge(element("authBadge"), state.user?.name || state.user?.account || state.user?.phone || "已登录", "good");
    log("success", "已恢复上次的登录状态");
    await loadOrganizations();
    afterLogin();
    return true;
  } catch (error) {
    if (isAuthRejection(error)) {
      sessionStore.clear();
      state.token = null;
      state.user = null;
      state.activeOrgId = null;
      return false;
    }
    // Offline or a server hiccup must not throw away a still-valid session: keep it and let the user retry by refreshing.
    state.token = null;
    state.user = null;
    state.activeOrgId = null;
    setLoginTip("暂时连不上服务器，请稍后刷新重试；已保存的登录状态仍然有效。");
    return false;
  }
}

function setBadge(node, text, type = "neutral") {
  node.textContent = text;
  node.className = `badge ${type}`;
}

function metric(index, text, type) {
  const strong = element("cloudMetrics").children[index].querySelector("strong");
  strong.textContent = text;
  strong.className = type || "";
}

async function checkCloud() {
  element("healthButton").disabled = true;
  state.cloud = { ready: false, cors: false, wssRoute: false };
  try {
    const origin = normalizeBaseUrl(baseUrlInput.value);
    const response = await fetch(`${origin}/jwork/api/ready`, {
      credentials: "omit",
      signal: AbortSignal.timeout(8_000),
    });
    state.cloud.ready = response.ok;
    state.cloud.cors = response.headers.get("access-control-allow-origin") === window.location.origin || response.type === "cors";
    metric(0, response.ok ? "READY" : `HTTP ${response.status}`, response.ok ? "good" : "bad");
    metric(1, state.cloud.cors ? "ALLOWED" : "CHECK", state.cloud.cors ? "good" : "");
    log(response.ok ? "success" : "error", `Cloud ready 检测 → ${response.status}`);

    const wssProbe = await fetch(`${origin}/jwork/api/desktop-agent/v1/connect`, {
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    state.cloud.wssRoute = wssProbe.status === 401 || wssProbe.status === 426 || wssProbe.status === 400;
    metric(2, state.cloud.wssRoute ? "EXPOSED" : `HTTP ${wssProbe.status}`, state.cloud.wssRoute ? "good" : "bad");
    log(state.cloud.wssRoute ? "success" : "error", `Desktop WSS 公共路由探测 → ${wssProbe.status}`);
    element("cloudLabel").textContent = response.ok ? "Cloud 可访问" : "Cloud 异常";
    element("cloudDetail").textContent = origin;
    element("loginCloudDot").className = `status-dot ${response.ok ? "online" : "error"}`;
    element("loginCloudStatus").textContent = response.ok ? "Cloud 已连接" : "Cloud 响应异常";
    renderCloudBadges(response.ok ? "online" : "error");
  } catch (error) {
    metric(0, "FAILED", "bad");
    metric(1, "FAILED", "bad");
    metric(2, "UNKNOWN", "bad");
    element("cloudLabel").textContent = "连接失败";
    element("loginCloudDot").className = "status-dot error";
    element("loginCloudStatus").textContent = "Cloud 连接失败";
    renderCloudBadges("error");
    log("error", "Cloud 检测失败", { message: error instanceof Error ? error.message : "unknown" });
  } finally {
    element("healthButton").disabled = false;
    renderReadiness();
  }
}

const smsCooldown = createResendCooldown(window.sessionStorage);
// The sign-in survives a refresh. localStorage is shared by every tab on this origin, so a sign-out in one tab
// clears it for all of them; the token itself is only ever sent to the origin it was issued by.
const sessionStore = createSessionStore(window.localStorage);

function setLoginTip(message, field = null) {
  element("loginFieldTip").textContent = message || "";
  for (const id of ["phone", "smsCode", "identity", "password"]) element(id).classList.toggle("invalid", Boolean(message) && id === field);
}

function loginFields() {
  return { phone: element("phone").value, code: element("smsCode").value, identity: element("identity").value, password: element("password").value };
}

function renderLoginMode() {
  const mode = state.loginMode;
  for (const button of document.querySelectorAll("[data-login-mode]")) {
    const active = button.dataset.loginMode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  element("loginSmsFields").classList.toggle("hidden", mode !== "sms");
  element("loginPasswordFields").classList.toggle("hidden", mode === "sms");
  element("loginSmsHint").classList.toggle("hidden", mode !== "sms");
  element("identityLabel").textContent = mode === "email" ? "邮箱" : "账号";
  element("identity").placeholder = mode === "email" ? "输入 Cloud 邮箱" : "输入 Cloud 账号";
  element("identity").type = mode === "email" ? "email" : "text";
  element("identity").autocomplete = mode === "email" ? "email" : "username";
  setLoginTip("");
}

function renderSendCodeButton() {
  const button = element("sendCodeButton");
  const remaining = smsCooldown.remaining();
  if (remaining > 0) {
    button.disabled = true;
    button.textContent = `${remaining} 秒后重发`;
    if (!state.smsCooldownTimer) state.smsCooldownTimer = window.setInterval(renderSendCodeButton, 1000);
    return;
  }
  window.clearInterval(state.smsCooldownTimer);
  state.smsCooldownTimer = null;
  button.disabled = state.sendingCode;
  button.textContent = state.sendingCode ? "发送中…" : "获取验证码";
}

async function sendSmsCode() {
  if (state.sendingCode || smsCooldown.remaining() > 0) return;
  const error = phoneError(element("phone").value);
  if (error) { setLoginTip(error, "phone"); element("phone").focus(); return; }
  setLoginTip("");
  state.sendingCode = true;
  renderSendCodeButton();
  try {
    const result = await request("/auth/sms/send-code", { method: "POST", body: smsCodeRequest(element("phone").value) });
    smsCooldown.start(resendSeconds(result));
    toast("验证码已发送，请查收短信");
    element("smsCode").focus();
  } catch (failure) {
    // A 429 means the server's cooldown is running, so mirror it instead of letting the user retry immediately.
    if (failure?.status === 429) smsCooldown.start(resendSeconds(null));
    setLoginTip(describeLoginError(failure), "phone");
  } finally {
    state.sendingCode = false;
    renderSendCodeButton();
  }
}

async function login(event) {
  event.preventDefault();
  if (element("loginButton").disabled) return;
  const fields = loginFields();
  const invalid = loginFieldsError(state.loginMode, fields);
  if (invalid) {
    const target = state.loginMode === "sms" ? (phoneError(fields.phone) ? "phone" : "smsCode") : (fields.identity.trim() ? "password" : "identity");
    setLoginTip(invalid, target);
    element(target).focus();
    return;
  }
  setLoginTip("");
  element("loginButton").disabled = true;
  try {
    const { path, body } = signInRequestFor(state.loginMode, fields);
    const payload = await request(path, { method: "POST", body });
    if (!payload?.token) throw new Error("登录响应未包含 session token");
    state.token = payload.token;
    state.user = payload.user || null;
    setBadge(element("authBadge"), state.user?.name || state.user?.account || state.user?.phone || "已登录", "good");
    log("success", payload.registered ? "注册并登录成功，登录状态已保存在本机浏览器" : "登录成功，登录状态已保存在本机浏览器");
    smsCooldown.clear();
    persistSession();
    await loadOrganizations();
    if (payload.needsOrganization || !state.organizations.length) toast(payload.registered ? "注册成功，请先在 Cloud 创建或加入组织" : "请先在 Cloud 创建或加入组织");
    afterLogin();
  } catch (error) {
    state.token = null;
    sessionStore.clear();
    setBadge(element("authBadge"), "登录失败", "bad");
    const message = describeLoginError(error);
    setLoginTip(message, state.loginMode === "sms" ? "smsCode" : "password");
    toast(message);
  } finally {
    element("password").value = "";
    element("smsCode").value = "";
    element("loginButton").disabled = false;
  }
}

async function loadOrganizations() {
  const payload = await request("/v1/me/orgs");
  state.organizations = Array.isArray(payload?.orgs) ? payload.orgs : [];
  state.activeOrgId = payload?.activeOrgId || state.organizations[0]?.id || null;
  persistSession();
  fenceAuthenticatedOperationalState();
  const select = element("organization");
  select.innerHTML = "";
  for (const organization of state.organizations) {
    const option = document.createElement("option");
    option.value = organization.id;
    option.textContent = `${organization.name} · ${organization.role}`;
    option.selected = organization.id === state.activeOrgId;
    select.append(option);
  }
  select.disabled = state.organizations.length === 0;
  void loadTenantAccount();
  element("refreshPolicyButton").disabled = !state.activeOrgId;
  element("refreshDevicesButton").disabled = !state.activeOrgId;
  if (state.activeOrgId) await loadPolicyAndDevices();
}

async function selectOrganization() {
  const organizationId = element("organization").value;
  if (!organizationId || organizationId === state.activeOrgId) return;
  await request("/v1/me/active-organization", {
    method: "POST",
    body: { organizationId },
  });
  resetRemoteBrowser();
  quickChat.reset();
  state.activeOrgId = organizationId;
  state.selectedDeviceId = null;
  persistSession();
  fenceAuthenticatedOperationalState();
  log("success", "活动组织已切换", { organizationId });
  await loadPolicyAndDevices();
  if (state.nav === "chat") void quickChat.bootstrap();
  renderShell();
}

async function loadPolicyAndDevices() {
  await Promise.allSettled([loadPolicy(), loadDevices()]);
}

async function loadPolicy() {
  if (!state.token || !state.activeOrgId) return;
  try {
    const payload = await request("/v1/me/desktop-config");
    const gates = payload?.desktopRemoteFeatureGates;
    state.featureGates = gates?.schemaVersion === 1
      ? Object.fromEntries(Object.keys(DISABLED_GATES).map((key) => [key, gates[key] === true]))
      : { ...DISABLED_GATES };
    state.policyVersion = typeof payload?.desktopRemotePolicyVersion === "string"
      ? payload.desktopRemotePolicyVersion
      : null;
  } catch {
    state.featureGates = { ...DISABLED_GATES };
    state.policyVersion = null;
  }
  renderPolicy();
  renderReadiness();
}

async function loadDevices() {
  if (!state.token || !state.activeOrgId) return;
  element("refreshDevicesButton").disabled = true;
  const selectedBeforeRefresh = state.selectedDeviceId;
  const previousDevices = new Map(state.devices.map((device) => [device.id, device]));
  const activeDeviceId = state.selectedSessionId ? state.selectedDeviceId : null;
  try {
    const payload = await request("/v1/desktop-devices");
    state.devices = Array.isArray(payload?.items) ? payload.items : [];
    const attempt = state.sessionCreationAttempt;
    if (attempt && !state.devices.some((device) => device.id === attempt.deviceId)) sessionCreation.fence();
    if (activeDeviceId) {
      notifications.notify(notificationForDeviceTransition(
        previousDevices.get(activeDeviceId),
        state.devices.find((device) => device.id === activeDeviceId),
        { active: state.selectedDeviceId === activeDeviceId && Boolean(state.selectedSessionId) },
      ));
    }
    if (!state.selectedDeviceId || !state.devices.some((device) => device.id === state.selectedDeviceId)) {
      state.selectedDeviceId = state.devices.find((device) => device.presence === "online")?.id || state.devices[0]?.id || null;
    }
    if (selectedBeforeRefresh && state.selectedDeviceId !== selectedBeforeRefresh) state.pendingEnqueues.clear();
    if (state.controlSession && state.controlSession.deviceId !== state.selectedDeviceId) resetRemoteBrowser();
  } catch {
    state.devices = [];
    state.selectedDeviceId = null;
    if (selectedBeforeRefresh) state.pendingEnqueues.clear();
  } finally {
    element("refreshDevicesButton").disabled = !state.activeOrgId;
  }
  renderDevices();
  renderReadiness();
  renderShell();
}

function renderPolicy() {
  element("policyVersion").textContent = state.policyVersion || "未返回";
  gateList.innerHTML = "";
  for (const [key, label] of Object.entries(GATE_LABELS)) {
    const enabled = state.featureGates[key] === true;
    const row = document.createElement("div");
    row.className = `gate ${enabled ? "enabled" : ""}`;
    row.innerHTML = `<span></span><span></span>`;
    row.children[0].textContent = label;
    row.children[1].textContent = enabled ? "ENABLED" : "DISABLED";
    gateList.append(row);
  }
}

function renderDevices() {
  deviceList.innerHTML = "";
  const onlineCount = state.devices.filter((device) => device.presence === "online").length;
  element("onlineDeviceCount").textContent = String(onlineCount);
  element("totalDeviceCount").textContent = `${state.devices.length} 台设备`;
  if (state.devices.length === 0) {
    deviceList.append(h("div", { class: "empty-state" }, h("strong", { text: "未发现 Desktop 设备" }), h("span", { text: "设备可能尚未注册，或不属于当前组织" })));
    return;
  }
  for (const device of state.devices) {
    const online = device.presence === "online";
    const badgeType = online ? "good" : device.presence === "stale" ? "warn" : "neutral";
    const meta = h("div", { class: "device-meta" });
    for (const value of [device.platform, `app ${device.appVersion || "—"}`, `protocol v${device.protocolVersion || 0}`, `generation ${device.connectionGeneration || 0}`]) {
      if (value) meta.append(h("span", { text: value }));
    }
    if (device.payloadEncryption?.signingIdentity?.fingerprint) {
      meta.append(h("code", {
        class: "device-fingerprint",
        title: "Compare through an independent channel. This page cannot defend against actively malicious Cloud-delivered JavaScript.",
        text: `identity ${formatE2EEFingerprint(device.payloadEncryption.signingIdentity.fingerprint)}`,
      }));
    }
    const item = h("button", { type: "button", class: `device ${device.presence || "offline"}`, dataset: { deviceId: device.id }, disabled: Boolean(state.sessionCreationAttempt) || !online },
      h("div", { class: "device-top" },
        h("div", { class: "device-name" }, h("span", { class: `device-dot ${device.presence || "offline"}` }), h("div", {}, h("strong", { text: device.displayName || device.id }), h("small", { text: device.id }))),
        h("span", { class: `badge ${badgeType}`, text: String(device.presence || "offline").toUpperCase() })),
      meta,
      h("div", { class: "device-enter" }, h("span", { text: online ? "打开工作区" : "当前不可用" }), online ? icon("chevron-right") : null));
    item.addEventListener("click", () => openDeviceDetail(device.id));
    deviceList.append(item);
  }
}

function readinessItems() {
  const selected = state.devices.find((device) => device.id === state.selectedDeviceId) || null;
  const operations = selected?.capabilities?.operations?.map((entry) => entry.operation) || [];
  const readOperationsReady = ["workspace.list", "session.list", "session.snapshot"].every((operation) => operations.includes(operation));
  return [
    { title: "Cloud API", pass: state.cloud.ready, detail: state.cloud.ready ? "HTTPS API 可访问" : "Cloud ready 检测未通过" },
    { title: "策略授权", pass: state.featureGates.enrollment && state.featureGates.readOnlyControl, detail: state.featureGates.enrollment && state.featureGates.readOnlyControl ? "Enrollment 与 Read-only 已启用" : "远程控制基础 gates 未启用" },
    { title: "Desktop 在线", pass: selected?.presence === "online" && selected?.localControlEnabled === true, detail: selected ? `${selected.presence} · localControl=${Boolean(selected.localControlEnabled)}` : "尚未选择设备" },
    { title: "只读命令", pass: readOperationsReady, detail: readOperationsReady ? "三个只读 operation 已广告，可通过 command lifecycle 轮询" : operations.length ? `当前仅广告：${operations.join(", ")}` : "Desktop 尚未广告只读 operation；请安装最新测试包" },
  ];
}

function selectedDevice() {
  return state.devices.find((device) => device.id === state.selectedDeviceId) || null;
}

function authenticatedOperationalScope() {
  let serverOrigin;
  try { serverOrigin = new URL(normalizeBaseUrl(baseUrlInput.value)).origin; } catch { return null; }
  return state.user?.id && state.activeOrgId
    ? { serverOrigin, accountId: state.user.id, organizationId: state.activeOrgId }
    : null;
}

function selectedOperationalScope(deviceId, workspaceId, sessionId) {
  const authenticated = authenticatedOperationalScope();
  return authenticated ? { ...authenticated, deviceId, workspaceId, sessionId } : null;
}

function fenceAuthenticatedOperationalState() {
  const authenticated = authenticatedOperationalScope();
  if (authenticated) state.pendingEnqueues.fenceAuthentication(authenticated);
  else state.pendingEnqueues.clear();
}

function dropEncryptedControlSession(controlSessionId) {
  if (!controlSessionId) return;
  state.encryptedSessions.delete(controlSessionId);
  for (const key of state.encryptedCommandAttempts.keys()) {
    if (key.startsWith(`${controlSessionId}\0`)) state.encryptedCommandAttempts.delete(key);
  }
}

/** True when the Desktop advertises `operation` at the given payload version. */
function advertisesPayloadVersion(operation, version, device = selectedDevice()) {
  return Array.isArray(device?.capabilities?.operations)
    && device.capabilities.operations.some((entry) => entry?.operation === operation && entry?.payloadVersions?.includes?.(version));
}

function advertisedOperations(device = selectedDevice()) {
  return Array.isArray(device?.capabilities?.operations)
    ? device.capabilities.operations.flatMap((entry) => typeof entry?.operation === "string" && entry?.payloadVersions?.includes?.(1) ? [entry.operation] : [])
    : [];
}

function resetRemoteBrowser() {
  sessionCreation.fence();
  state.controlGeneration += 1;
  const prior = state.controlSession;
  state.remoteStream?.stop("CLOSED");
  state.remoteStream = null;
  state.controlSession = null;
  state.controlRenewal = createRenewalState();
  state.workspaces = [];
  state.sessions = [];
  state.selectedWorkspaceId = null;
  state.selectedSessionId = null;
  state.snapshot = null;
  state.remoteEffort = "";
  state.attachments = [];
  state.remoteModel = null;
  state.remoteEventBuffer = [];
  state.remoteRecovery = null;
  state.remoteStreamState = "CLOSED";
  state.remoteConnectionEpoch = 0;
  state.controlBusy = false;
  state.pendingEnqueues.setScope(null);
  state.encryptedSessions.clear();
  state.encryptedCommandAttempts.clear();
  if (prior?.id && state.token) void request(`/v1/desktop-control-sessions/${encodeURIComponent(prior.id)}`, { method: "DELETE" }).catch(() => undefined);
  renderRemoteBrowser();
  renderSnapshot();
}

async function openControlSession({ workspaceId = null, sessionId = null } = {}) {
  const device = selectedDevice();
  if (!device || device.presence !== "online" || device.localControlEnabled !== true) throw new Error("Desktop 当前不可控制");
  const encryptionRequired = state.featureGates.payloadEncryption === true;
  const desktopEncryption = device.payloadEncryption;
  if (encryptionRequired && (desktopEncryption?.mode !== "e2ee-v1" || !device.capabilities?.features?.includes?.("payload.e2ee-v1"))) {
    throw new Error("Desktop did not advertise required end-to-end encryption");
  }
  if (encryptionRequired) {
    const negotiated = await negotiateEncryptedControlSession({ device, workspaceId, sessionId, request });
    state.encryptedSessions.set(negotiated.controlSession.id, negotiated.encryption);
    return negotiated.controlSession;
  }
  const session = await request("/v1/desktop-control-sessions", {
    method: "POST",
    body: {
      schemaVersion: 1, deviceId: device.id, workspaceId, sessionId, mode: "view",
    },
  });
  if (!session?.id || session.deviceId !== device.id) throw new Error("Control session 响应无效");
  if (session.payloadEncryption?.mode === "e2ee-v1") {
    throw new Error("Unexpected encrypted control session");
  }
  return session;
}

async function waitForCommand(controlSessionId, commandId, generation) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    if (generation !== state.controlGeneration) throw new Error("操作已取消");
    const command = await request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSessionId)}/commands/${encodeURIComponent(commandId)}`);
    if (["succeeded", "failed", "rejected", "expired", "cancelled"].includes(command?.status)) return command;
    await new Promise((resolve) => window.setTimeout(resolve, 450));
  }
  throw new Error("等待 Desktop 响应超时");
}

async function decryptCommandTerminal(controlSession, operation, terminal) {
  return decryptControllerCommandTerminal({
    terminal,
    encryption: state.encryptedSessions.get(controlSession.id) || null,
    controlSessionId: controlSession.id,
    deviceId: controlSession.deviceId,
    operation,
  });
}

async function executeRemoteCommand(controlSession, operation, argumentsValue, generation, idempotencyKey = crypto.randomUUID(), onCommand = null, payloadVersion = 1) {
  let created;
  try {
    const encryption = state.encryptedSessions.get(controlSession.id);
    const workspaceId = typeof argumentsValue.workspaceId === "string" ? argumentsValue.workspaceId : null;
    const sessionId = typeof argumentsValue.sessionId === "string" ? argumentsValue.sessionId : null;
    const plaintextRequest = { operation, payloadVersion, arguments: argumentsValue };
    let encryptedPayload = null;
    let payloadHash = null;
    if (encryption) {
      const attemptKey = `${controlSession.id}\0${idempotencyKey}`;
      const canonicalRequest = JSON.stringify(plaintextRequest);
      const prior = state.encryptedCommandAttempts.get(attemptKey);
      if (prior && prior.canonicalRequest !== canonicalRequest) throw new Error("Idempotency key conflicts with a prior encrypted command");
      if (prior) ({ encryptedPayload, payloadHash } = prior);
      else {
        encryptedPayload = await encryptRemoteControlPayload({
          key: encryption.outboundKey,
          aad: commandAAD({ controlSessionId: controlSession.id, deviceId: controlSession.deviceId, operation, workspaceId, sessionId, idempotencyKey, desktopKeyId: encryption.desktopKeyId, desktopStatementHash: encryption.desktopStatementHash, controllerKeyId: encryption.controllerKeyId }),
          value: plaintextRequest,
        });
        payloadHash = await sha256Hex(JSON.stringify(encryptedPayload));
        state.encryptedCommandAttempts.set(attemptKey, { canonicalRequest, encryptedPayload, payloadHash });
      }
    }
    created = await request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}/commands`, {
      method: "POST",
      body: encryption ? {
        schemaVersion: 1, operation, payloadVersion, idempotencyKey,
        payloadEncryption: { mode: "e2ee-v1", desktopKeyId: encryption.desktopKeyId, controllerKeyId: encryption.controllerKeyId },
        routing: { workspaceId, sessionId, payloadHash }, encryptedPayload,
      } : { schemaVersion: 1, operation, payloadVersion, arguments: argumentsValue, idempotencyKey },
    });
  } catch (error) {
    const definitiveClientRejection = Number.isSafeInteger(error?.status) && error.status >= 400 && error.status < 500 &&
      error?.code !== "idempotency_conflict";
    error.ambiguousMutation = isMutationOperation(operation) && !definitiveClientRejection;
    error.definitiveNonEnqueued = definitiveClientRejection;
    throw error;
  }
  if (!created?.commandId || created.controlSessionId !== controlSession.id || created.deviceId !== controlSession.deviceId || created.idempotencyKey !== idempotencyKey) {
    const error = new Error("Command 创建响应无效");
    error.ambiguousMutation = isMutationOperation(operation);
    throw error;
  }
  onCommand?.(created.commandId, created.controlSessionId);
  log("info", "command 已创建", { commandId: created.commandId, status: created.status });
  let terminal;
  try {
    terminal = await waitForCommand(created.controlSessionId, created.commandId, generation);
  } catch (error) {
    error.ambiguousMutation = isMutationOperation(operation);
    throw error;
  }
  return completeRemoteCommand(operation, created.controlSessionId, created.commandId, terminal);
}

async function completeRemoteCommand(operation, controlSessionId, commandId, terminal) {
  const controlSession = {
    id: controlSessionId,
    deviceId: state.controlSession?.deviceId || selectedDevice()?.id,
  };
  const encryption = state.encryptedSessions.get(controlSessionId);
  if (terminal?.payloadEncryption?.mode === "e2ee-v1" && !encryption) {
    if (terminal.status === "succeeded") return { commandId, result: null, reconcile: true };
    const error = new Error(terminal.controlSignal?.errorCode || `Command ${terminal.status}`);
    if (typeof terminal.controlSignal?.errorCode === "string") error.code = terminal.controlSignal.errorCode;
    error.safeTerminal = true;
    throw error;
  }
  try {
    terminal = await decryptCommandTerminal(controlSession, operation, terminal);
  } catch (error) {
    error.safeTerminal = true;
    throw error;
  }
  if (terminal.status !== "succeeded") {
    const error = new Error(terminal.error?.message || terminal.error?.code || `Command ${terminal.status}`);
    if (typeof terminal.error?.code === "string") error.code = terminal.error.code;
    error.safeTerminal = true;
    throw error;
  }
  if (terminal.result?.operation !== operation) {
    const error = new Error("Command terminal result operation is invalid");
    error.safeTerminal = true;
    throw error;
  }
  return { commandId, result: terminal.result.result, reconcile: false };
}

async function resumeRemoteCommand(operation, controlSessionId, commandId, generation) {
  const terminal = await waitForCommand(controlSessionId, commandId, generation);
  return completeRemoteCommand(operation, controlSessionId, commandId, terminal);
}

async function runSessionCreationCommand({ controlSession, arguments: argumentsValue, idempotencyKey, onCommand }) {
  if (state.controlBusy) throw new Error("Another remote operation is in progress");
  const generation = state.controlGeneration;
  state.controlBusy = true;
  renderRemoteBrowser();
  try {
    const completed = await executeRemoteCommand(controlSession, "session.create", argumentsValue, generation, idempotencyKey, onCommand);
    return completed.result;
  } finally {
    if (generation === state.controlGeneration) state.controlBusy = false;
    renderRemoteBrowser();
  }
}

async function resumeSessionCreationCommand(controlSession, commandId) {
  if (state.controlBusy) throw new Error("Another remote operation is in progress");
  const generation = state.controlGeneration;
  state.controlBusy = true;
  renderRemoteBrowser();
  try {
    const terminal = await decryptCommandTerminal(controlSession, "session.create", await waitForCommand(controlSession.id, commandId, generation));
    if (terminal.status !== "succeeded" || terminal.result?.operation !== "session.create") {
      const error = new Error(terminal.error?.message || terminal.error?.code || `Command ${terminal.status}`);
      if (typeof terminal.error?.code === "string") error.code = terminal.error.code;
      throw error;
    }
    return terminal.result.result;
  } finally {
    if (generation === state.controlGeneration) state.controlBusy = false;
    renderRemoteBrowser();
  }
}

function applyRenewalEvent(event) {
  const result = transitionRenewal(state.controlRenewal, event);
  state.controlRenewal = result.state;
  renderRemoteBrowser();
  renderInteractions();
  return result;
}

async function runRemoteOperation(operation, argumentsValue, scope, { selected = false, withCommand = false, idempotencyKey, onCommand, resume = null, payloadVersion = 1 } = {}) {
  if (state.controlBusy) throw new Error("已有远程读取正在进行");
  const device = selectedDevice();
  const ops = advertisedOperations(device);
  if (!ops.includes(operation)) throw new Error(`Desktop 未广告 ${operation}（当前广告：${ops.join(", ") || "无"}）`);
  state.controlBusy = true;
  const generation = state.controlGeneration;
  let disposable = null;
  if (selected && isMutationOperation(operation)) applyRenewalEvent({ type: "command_started", operation });
  renderRemoteBrowser();
  try {
    const session = selected ? state.controlSession : (disposable = await openControlSession(scope));
    if (!session || generation !== state.controlGeneration) throw new Error("操作已取消");
    const completed = resume
      ? await resumeRemoteCommand(operation, resume.controlSessionId, resume.commandId, generation)
      : await executeRemoteCommand(session, operation, argumentsValue, generation, idempotencyKey, onCommand, payloadVersion);
    return withCommand ? completed : completed.result;
  } catch (error) {
    if (selected && isMutationOperation(operation)) {
      const decision = applyRenewalEvent({ type: "command_failed", operation, errorCode: error?.code });
      if (decision.effects.includes("offer_renewal")) {
        log("info", "Cloud 要求在再次执行写操作前续期 control session", { operation });
      } else if (decision.effects.includes("recreate_session")) {
        window.setTimeout(() => void recreateSelectedControlSession(state.controlGeneration), 0);
      }
    }
    throw error;
  } finally {
    if (disposable?.id) {
      dropEncryptedControlSession(disposable.id);
      void request(`/v1/desktop-control-sessions/${encodeURIComponent(disposable.id)}`, { method: "DELETE" }).catch(() => undefined);
    }
    if (generation === state.controlGeneration) state.controlBusy = false;
    renderRemoteBrowser();
  }
}

async function loadRemoteWorkspaces() {
  if (state.sessionCreationAttempt) return;
  const device = selectedDevice();
  if (state.controlSession) closeSelectedControlSession();
  log("info", "开始读取工作区", { deviceId: state.selectedDeviceId, operations: advertisedOperations(device) });
  state.selectedWorkspaceId = null;
  state.selectedSessionId = null;
  state.sessions = [];
  state.snapshot = null;
  renderRemoteBrowser();
  renderSnapshot();
  try {
    const result = await runRemoteOperation("workspace.list", {}, {});
    log("info", "workspace.list 返回", result);
    state.workspaces = Array.isArray(result?.workspaces) ? result.workspaces : [];
    log("success", "workspace.list 完成", { count: state.workspaces.length });
  } catch (error) {
    log("error", "workspace.list 失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "读取工作区失败");
  }
  renderRemoteBrowser();
}

function collapseRemoteWorkspace() {
  closeSelectedControlSession();
  state.selectedWorkspaceId = null;
  state.selectedSessionId = null;
  state.sessions = [];
  state.snapshot = null;
  renderRemoteBrowser();
  renderSnapshot();
}

async function selectRemoteWorkspace(workspaceId) {
  if (state.sessionCreationAttempt && state.selectedWorkspaceId !== workspaceId) return;
  if (state.selectedWorkspaceId !== workspaceId) {
    if (state.selectedWorkspaceId) state.pendingEnqueues.clear();
    closeSelectedControlSession();
  }
  state.selectedWorkspaceId = workspaceId;
  state.selectedSessionId = null;
  state.sessions = [];
  state.snapshot = null;
  renderRemoteBrowser();
  renderSnapshot();
  try {
    const result = await runRemoteOperation("session.list", { workspaceId }, { workspaceId });
    if (state.selectedWorkspaceId !== workspaceId) return;
    state.sessions = Array.isArray(result?.sessions) ? result.sessions : [];
    log("success", "session.list 完成", { count: state.sessions.length });
  } catch (error) {
    log("error", "session.list 失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "读取会话失败");
  }
  renderRemoteBrowser();
}

async function refreshRemoteSessions(workspaceId) {
  const result = await runRemoteOperation("session.list", { workspaceId }, { workspaceId });
  if (state.selectedWorkspaceId !== workspaceId) throw new Error("Selected workspace changed during refresh");
  state.sessions = Array.isArray(result?.sessions) ? result.sessions : [];
  log("success", "session.list 完成", { count: state.sessions.length });
  renderRemoteBrowser();
  return state.sessions;
}

function renderSessionCreationGuidance() {
  const node = element("createSessionGuidance");
  const attempt = state.sessionCreationAttempt;
  let message = "";
  if (attempt?.status === "reauthentication_required") {
    message = "需要重新验证。请手动重试以续期原控制会话，并复用同一个创建请求编号。";
  } else if (attempt?.status === "ambiguous") {
    message = "创建结果不确定。请刷新该工作区的会话列表，在原设备与工作区上核对这次创建。";
  } else if (attempt?.status === "reconciliation_required") {
    message = "创建需要核对。请在原设备与工作区刷新会话列表；不会使用新的请求编号，也不会按标题猜测。";
  } else if (["submitting", "polling", "reconciling"].includes(attempt?.status)) {
    message = "正在创建。设备与工作区选择会被锁定，直到进入安全状态。";
  }
  node.textContent = message;
  node.classList.toggle("hidden", !message);
}

async function createRemoteSession(event) {
  event.preventDefault();
  if (["submitting", "polling", "reconciling"].includes(state.sessionCreationAttempt?.status)) return;
  const workspaceId = state.selectedWorkspaceId;
  const titleValue = element("sessionTitleInput").value;
  if (!canCreateSession({
    workspaceId,
    device: selectedDevice(),
    featureGates: state.featureGates,
    operations: advertisedOperations(),
    controlBusy: state.controlBusy,
    attempt: state.sessionCreationAttempt?.status === "reauthentication_required" ? null : state.sessionCreationAttempt,
  })) return;

  try {
    if (!state.sessionCreationAttempt && state.controlSession) {
      closeSelectedControlSession();
      state.selectedSessionId = null;
      state.snapshot = null;
      renderSnapshot();
    }
    const result = await sessionCreation.submit({ title: titleValue });
    if (result.status !== "succeeded") return;
    closeModal();
    element("sessionTitleInput").value = "";
    toast("空会话已创建，可以直接发送第一条消息");
    element("promptInput").focus();
  } catch (error) {
    log("error", "session.create 失败", { message: error instanceof Error ? error.message : "unknown" });
    if (state.sessionCreationAttempt?.status === "ambiguous") {
      toast("创建结果不确定，请先刷新会话列表再重试");
    } else if (state.sessionCreationAttempt?.status === "reauthentication_required") {
      toast("需要重新验证，请在准备好时手动重试");
    } else {
      toast(error instanceof Error ? error.message : "创建会话失败");
    }
    renderSessionCreationGuidance();
  } finally {
    renderRemoteBrowser();
  }
}

async function selectRemoteSession(sessionId, { propagateFailure = false } = {}) {
  const workspaceId = state.selectedWorkspaceId;
  if (!workspaceId) return;
  if (state.selectedSessionId === sessionId && state.controlSession) {
    try {
      await requestSelectedRecovery("manual_refresh", state.controlGeneration, propagateFailure);
    } catch (error) {
      if (propagateFailure) throw error;
    }
    return;
  }
  if (state.selectedSessionId && state.selectedSessionId !== sessionId) state.pendingEnqueues.clear();
  if (state.controlSession && state.selectedSessionId !== sessionId) closeSelectedControlSession();
  state.selectedSessionId = sessionId;
  state.snapshot = null;
  state.sessionLoadError = null;
  state.remoteStreamState = "CONNECTING";
  renderRemoteBrowser();
  renderSnapshot();
  const generation = state.controlGeneration;
  try {
    const controlSession = await openControlSession({ workspaceId, sessionId });
    if (generation !== state.controlGeneration || state.selectedSessionId !== sessionId) {
      void request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}`, { method: "DELETE" }).catch(() => undefined);
      if (propagateFailure) throw new Error("Session selection was fenced before its baseline was established");
      return;
    }
    state.controlSession = controlSession;
    state.pendingEnqueues.setScope(selectedOperationalScope(controlSession.deviceId, workspaceId, sessionId));
    state.controlRenewal = createRenewalState();
    state.remoteModel = createRemoteSessionState({ controlSessionId: controlSession.id, deviceId: controlSession.deviceId, workspaceId, sessionId });
    startSelectedStream(generation);
    const completed = await runRemoteOperation("session.snapshot", { workspaceId, sessionId }, { workspaceId, sessionId }, { selected: true, withCommand: true });
    if (generation !== state.controlGeneration || state.selectedSessionId !== sessionId) {
      if (propagateFailure) throw new Error("Session selection was fenced before its baseline was established");
      return;
    }
    await installSelectedSnapshot(completed.result, completed.commandId, false, generation);
    log("success", "session.snapshot 完成", { messages: completed.result?.messages?.length || 0, todos: completed.result?.todos?.length || 0 });
  } catch (error) {
    log("error", "session.snapshot 失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "读取会话快照失败");
    if (generation === state.controlGeneration && state.selectedSessionId === sessionId && !state.snapshot) {
      state.sessionLoadError = describeSessionLoadError(error);
      renderSnapshot();
    }
    if (propagateFailure) throw error;
  }
  renderRemoteBrowser();
}

/** Turns a failed snapshot read into a message that says what to try, instead of leaving the spinner up. */
function describeSessionLoadError(error) {
  const message = error instanceof Error ? error.message : "";
  if (/lifecycle boundary timed out/i.test(message)) {
    return { title: "没有收到 Desktop 的实时响应", detail: "命令已发出，但事件流 5 秒内没有返回完成通知。常见原因是反向代理缓冲了 SSE 长连接，或网络拦截了事件流。可以重试；若持续出现，请检查 /events 是否被代理缓冲。" };
  }
  if (/lifecycle boundary failed/i.test(message)) return { title: "Desktop 没有完成读取", detail: "Desktop 报告读取会话失败。请确认桌面端仍在运行并已允许远程控制。" };
  if (/等待 Desktop 响应超时/.test(message)) return { title: "Desktop 响应超时", detail: "Desktop 在 35 秒内没有回应，可能已离线或正忙。" };
  if (error?.status === 401 || error?.status === 403) return { title: "登录已失效", detail: "请重新登录后再试。" };
  return { title: "读取会话失败", detail: message || "未知错误，请查看设置里的诊断日志。" };
}

function retrySessionLoad() {
  const sessionId = state.selectedSessionId;
  if (!sessionId || state.controlBusy) return;
  state.sessionLoadError = null;
  closeSelectedControlSession();
  state.selectedSessionId = null;
  void selectRemoteSession(sessionId);
}

/**
 * Reasoning effort travels with the prompt as `variant`, which the protocol only accepts together with an explicit
 * `model` and only when the run is not queued or steered. Both are sent when the user chose a level.
 */
function remotePromptModelOptions(whenBusy) {
  if (!state.remoteEffort || whenBusy !== "reject") return {};
  const features = selectedDevice()?.capabilities?.features || [];
  const model = remoteCurrentModel(state.snapshot);
  if (!model || !features.includes("session.prompt-model") || !features.includes("session.prompt-variant")) return {};
  if (!remoteEffortOptions(state.snapshot, model).includes(state.remoteEffort)) return {};
  return { model: { providerID: model.providerID, modelID: model.modelID }, variant: state.remoteEffort };
}

/** Switches the session's access mode. Full access needs the same risk acknowledgement desktop asks for. */
async function changeAccessMode(requested) {
  const workspaceId = state.selectedWorkspaceId;
  const sessionId = state.selectedSessionId;
  const mode = state.snapshot?.permissionMode;
  if (!workspaceId || !sessionId || !mode || requested === mode.requestedMode) return;
  if (remoteMutationsUnsafe()) { toast("连接状态变化中，请稍后再试"); renderComposer(); return; }
  if (requested === "full-access") {
    const ok = await confirmDialog({
      title: "开启完全访问？",
      body: "完全访问会自动批准当前会话及其子任务的运行时权限请求。文件读取和修改、Shell 命令、网络与已连接服务的操作都将无需逐条确认；子任务继承此模式。系统权限、组织策略、只读限制与已禁用工具仍然有效。请确认你信任正在执行的任务。",
      action: "开启完全访问",
    });
    if (!ok) { element("accessSelect").dataset.signature = ""; renderComposer(); return; }
  }
  try {
    const result = await runRemoteOperation("session.permission-mode.set", {
      workspaceId, sessionId, expectedRevision: mode.revision, requestedMode: requested,
      acknowledgedProfileVersion: requested === "full-access" ? mode.profileVersion : null,
    }, { workspaceId, sessionId }, { selected: true });
    if (state.snapshot) state.snapshot = { ...state.snapshot, permissionMode: { ...mode, ...result } };
    toast(requested === "full-access" ? "已开启完全访问" : "已切换为请求审批");
  } catch (error) {
    toast(error?.code === "forbidden" ? "完全访问已被你的组织停用" : "权限模式更新失败");
    log("error", "权限模式更新失败", { code: error?.code, message: error?.message });
    await requestSelectedRecovery("permission_mode_failed", state.controlGeneration).catch(() => undefined);
  } finally {
    element("accessSelect").dataset.signature = "";
    renderComposer();
  }
}

async function sendRemotePrompt() {
  const workspaceId = state.selectedWorkspaceId;
  const sessionId = state.selectedSessionId;
  if (!workspaceId || !sessionId) return;
  const prompt = element("promptInput").value.trim();
  const selectedWhenBusy = element("whenBusySelect").value;
  const whenBusy = resolveBusyMode(selectedWhenBusy, selectedDevice());
  if (selectedWhenBusy !== whenBusy) {
    toast("Desktop 未独立声明该运行中会话能力");
    return;
  }
  const attachments = state.attachments;
  if (attachments.length) {
    // Images need the v2 prompt shape. Re-check the gate at send time: the session may have become busy or encrypted.
    const gate = drawAvailability({
      nav: "remote", hasSession: true, supportsV2: advertisesPayloadVersion("session.prompt", 2),
      encrypted: Boolean(state.controlSession && state.encryptedSessions.get(state.controlSession.id)), busy: false,
    });
    if (!gate.enabled) { toast(gate.reason); return; }
    if (whenBusy !== "reject") { toast("带图片的消息暂不支持排队或插话，请把“忙碌时”设为拒绝"); return; }
    if (prompt && new TextEncoder().encode(prompt).byteLength > 200000) { toast("文字不能超过 200,000 UTF-8 字节"); return; }
  } else if (!validRemotePrompt(prompt)) {
    toast("Prompt 必须为非空且不超过 200,000 UTF-8 字节");
    return;
  }
  element("sendPromptButton").disabled = true;
  const priorAttempt = whenBusy === "enqueue" ? state.pendingEnqueues.attempt() : null;
  const submission = whenBusy === "enqueue"
    ? prepareEnqueueSubmission(priorAttempt, { createKey: () => crypto.randomUUID(), controlSessionId: state.controlSession?.id })
    : { idempotencyKey: crypto.randomUUID(), resume: null, attempt: null };
  const idempotencyKey = submission.idempotencyKey;
  let commandId = submission.resume?.commandId || null;
  let controlSessionId = submission.resume?.controlSessionId || state.controlSession?.id;
  if (submission.attempt) state.pendingEnqueues.beginAttempt(submission.attempt);
  try {
    const built = buildPromptRequest({ workspaceId, sessionId, text: prompt, whenBusy, attachments, extra: remotePromptModelOptions(whenBusy) });
    const result = await runRemoteOperation("session.prompt", built.arguments, { workspaceId, sessionId }, {
      payloadVersion: built.payloadVersion,
      selected: true,
      withCommand: true,
      idempotencyKey,
      resume: submission.resume,
      onCommand: (id, commandScopeId) => {
        commandId = id;
        controlSessionId = commandScopeId;
        if (whenBusy === "enqueue") state.pendingEnqueues.setAttemptCommand(id, commandScopeId);
      },
    });
    if (whenBusy === "enqueue") state.pendingEnqueues.clearAttempt();
    if (result.reconcile) {
      await requestSelectedRecovery("enqueue_attempt_recovered", state.controlGeneration, true);
    } else if (result.result.disposition === "started") {
      const admitted = result.result;
      state.activeRunId = admitted.runId;
      state.activeRunGeneration = admitted.generation;
    } else if (result.result.disposition === "enqueued") {
      const admitted = result.result;
      state.pendingEnqueues.add({ id: admitted.pendingOperationId, mode: whenBusy, position: admitted.position, status: "pending" });
    }
    element("promptInput").value = "";
    state.attachments = [];
    log("success", "Prompt 已提交", { disposition: result.result?.disposition || "recovered", pendingOperationId: result.result?.pendingOperationId || null });
    toast(result.result?.disposition === "enqueued" ? "Prompt 已在 Desktop 本机持久排队" : "Prompt 已提交到 Desktop");
  } catch (error) {
    if (whenBusy === "enqueue" && error?.code === "idempotency_conflict") {
      state.pendingEnqueues.clearAttempt();
      try {
        await requestSelectedRecovery("enqueue_attempt_idempotency_conflict", state.controlGeneration, true);
        element("promptInput").value = "";
        log("success", "已从重复排队提交恢复会话状态", { idempotencyKey });
        toast("已恢复先前排队提交的会话状态");
        return;
      } catch (recoveryError) {
        log("error", "排队提交已存在，但快照恢复失败", { message: recoveryError instanceof Error ? recoveryError.message : "unknown" });
        toast("先前提交已被接受，但快照恢复失败");
        return;
      }
    }
    if (whenBusy === "enqueue" && (isDefinitiveEnqueueOutcome({ error }) || (!commandId && error?.ambiguousMutation !== true))) {
      state.pendingEnqueues.clearAttempt();
    }
    if (whenBusy === "enqueue" && commandId) {
      log("warning", "排队结果待恢复", { commandId, idempotencyKey });
    }
    log("error", "Prompt 提交失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "Prompt 提交失败");
  } finally {
    element("sendPromptButton").disabled = false;
    renderRemoteBrowser();
  }
}

async function cancelPendingRemoteOperation(pendingOperationId) {
  const pending = state.pendingEnqueues.list().find((item) => item.id === pendingOperationId);
  if (!pending || !state.controlSession) return;
  const workspaceId = state.selectedWorkspaceId;
  const sessionId = state.selectedSessionId;
  if (!workspaceId || !sessionId) return;
  try {
    const result = await runRemoteOperation("session.pending.cancel", {
      workspaceId,
      sessionId,
      pendingOperationId: pending.id,
    }, { workspaceId, sessionId }, { selected: true });
    if (!["cancelled", "already_cancelled", "not_cancellable"].includes(result.status)) {
      throw new Error("Desktop returned an invalid pending cancellation result");
    }
    state.pendingEnqueues.remove(pending.id);
  } catch (error) {
    toast(error instanceof Error ? error.message : "取消排队操作失败");
  }
}

function closeSelectedControlSession() {
  state.controlGeneration += 1;
  state.remoteStream?.stop("CLOSED");
  state.remoteStream = null;
  const prior = state.controlSession;
  dropEncryptedControlSession(prior?.id);
  state.controlSession = null;
  state.controlRenewal = createRenewalState();
  state.remoteModel = null;
  state.remoteEventBuffer = [];
  state.remoteRecovery = null;
  state.remoteStreamState = "CLOSED";
  state.remoteConnectionEpoch = 0;
  state.activeRunId = null;
  state.pendingEnqueues.setScope(null);
  if (prior?.id && state.token) void request(`/v1/desktop-control-sessions/${encodeURIComponent(prior.id)}`, { method: "DELETE" }).catch(() => undefined);
}

async function renewSelectedControlSession() {
  const controlSession = state.controlSession;
  if (!controlSession || state.controlBusy) return;
  const generation = state.controlGeneration;
  if (controlSessionExpiry(controlSession).state === "expired") {
    applyRenewalEvent({ type: "renew_failed", errorCode: "control_session_expired" });
    toast("Control session 已过期，正在创建新 session 并读取快照");
    await recreateSelectedControlSession(generation);
    return;
  }
  const requested = applyRenewalEvent({ type: "renew_requested" });
  if (!requested.effects.includes("renew_session")) return;
  try {
    const renewed = await request(`/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}/renew`, {
      method: "POST",
      body: { schemaVersion: 1 },
    });
    if (generation !== state.controlGeneration || state.controlSession?.id !== controlSession.id) return;
    if (renewed?.id !== controlSession.id || renewed.deviceId !== controlSession.deviceId || renewed.status !== "active") {
      throw new Error("Control session 续期响应无效");
    }
    state.controlSession = renewed;
    const encryption = state.encryptedSessions.get(controlSession.id);
    if (encryption) {
      if (renewed.payloadEncryption?.mode !== "e2ee-v1" || renewed.payloadEncryption.desktopKeyId !== encryption.desktopKeyId ||
          renewed.payloadEncryption.controllerKeyId !== encryption.controllerKeyId || renewed.payloadEncryption.desktopPublicKey !== encryption.desktopPublicKey) {
        throw new Error("Renewed control session changed its encryption binding");
      }
    }
    const result = applyRenewalEvent({ type: "renew_succeeded" });
    log("success", "Control session 已续期", {
      authenticatedAt: renewed.authenticatedAt,
      lastActiveAt: renewed.lastActiveAt,
      expiresAt: renewed.expiresAt,
    });
    toast(result.effects.includes("tell_user_to_retry") ? "身份证明已续期，请重试刚才的操作" : "Control session 已续期");
  } catch (error) {
    if (generation !== state.controlGeneration) return;
    const result = applyRenewalEvent({ type: "renew_failed", errorCode: error?.code });
    if (result.effects.includes("recreate_session")) {
      toast("原 control session 已关闭，正在创建新 session 并读取快照");
      await recreateSelectedControlSession(generation);
      return;
    }
    log("error", "Control session 续期失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "Control session 续期失败");
  }
}

function streamHeaders() {
  const headers = { Authorization: `Bearer ${state.token}` };
  if (state.activeOrgId) headers["x-jugglework-org-id"] = state.activeOrgId;
  return headers;
}

function startSelectedStream(generation) {
  const controlSession = state.controlSession;
  state.remoteEventBuffer = [];
  state.remoteStream = createRemoteSessionStream({
    url: `${apiRoot()}/v1/desktop-control-sessions/${encodeURIComponent(controlSession.id)}/events`,
    headers: streamHeaders,
    onState(value, detail) {
      if (generation !== state.controlGeneration) return;
      const previous = state.remoteStreamState;
      state.remoteStreamState = value;
      if (value === "LIVE" && previous !== "LIVE") state.remoteConnectionEpoch += 1;
      notifications.notify(notificationForStreamTransition(previous, value, {
        active: Boolean(state.controlSession),
        closed: detail?.closed === true,
        controlSessionId: state.controlSession?.id,
        transitionId: state.remoteConnectionEpoch,
      }));
      if (detail) log(value === "ERROR" ? "error" : "info", `SSE ${value}`, { message: detail.message });
      renderRemoteBrowser();
    },
    async onRecord(record) {
      if (generation !== state.controlGeneration) return;
      let envelope;
      try { envelope = JSON.parse(record.data); } catch { return requestSelectedRecovery("malformed_json", generation); }
      try { envelope = await decryptSelectedEventEnvelope(envelope); }
      catch { return requestSelectedRecovery("encrypted_event_invalid", generation); }
      if (!state.remoteModel?.installed) {
        if (state.remoteEventBuffer.length >= 1000) return requestSelectedRecovery("buffer_overflow", generation);
        state.remoteEventBuffer.push({ envelope, id: record.id });
        return;
      }
      await applySelectedEnvelope(envelope, record.id, generation);
    },
    async onResync(reason) {
      if (generation === state.controlGeneration) void recreateSelectedControlSession(generation);
    },
    onPoll: () => refreshSelectedSnapshot(generation, true),
    onPermanentError(error) { if (generation === state.controlGeneration) toast(error.message); },
    onClosed() { if (generation === state.controlGeneration) void recreateSelectedControlSession(generation); },
    onLog(message, error) { if (generation === state.controlGeneration) log("info", message, { message: error?.message }); },
  });
  state.remoteStream.start();
}

async function decryptSelectedEventEnvelope(envelope) {
  const encryption = state.controlSession ? state.encryptedSessions.get(state.controlSession.id) : null;
  return decryptControllerEventEnvelope(envelope, encryption || null);
}

async function applySelectedEnvelope(envelope, sseId, generation) {
  if (generation !== state.controlGeneration) return;
  try {
    const previousModel = state.remoteModel;
    const result = applyRemoteSessionEvent(previousModel, envelope, sseId);
    state.remoteModel = result.state;
    state.snapshot = result.state.snapshot;
    state.activeRunId = result.state.activeRun?.runId || null;
    notifications.notify(notificationForRemoteEvent(previousModel, result.state, envelope, result.effects));
    applyRenderEffects(result.effects);
    if (result.effects.some((effect) => effect.type === "resync")) void requestSelectedRecovery("event_requested", generation);
  } catch (error) {
    if (scheduleRemoteStateRecovery(error, {
      recoveryInFlight: Boolean(state.remoteRecovery),
      requestRecovery: (reason) => requestSelectedRecovery(reason, generation),
    })) {
      log("info", "增量事件缺少安全基线，已切换到快照恢复", { reason: error.message });
      return;
    }
    throw error;
  }
}

async function installSelectedSnapshot(snapshot, commandId, recovery, generation) {
  const deadline = Date.now() + 5_000;
  let boundaryIndex = -1;
  while (generation === state.controlGeneration && boundaryIndex < 0 && Date.now() < deadline) {
    boundaryIndex = state.remoteEventBuffer.findIndex(({ envelope }) => envelope.commandId === commandId &&
      envelope.data?.type === "command.lifecycle" && ["succeeded", "failed", "rejected", "expired", "cancelled"].includes(envelope.data.status));
    if (boundaryIndex < 0) await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (generation !== state.controlGeneration) return;
  if (boundaryIndex < 0) throw new Error("Snapshot command lifecycle boundary timed out");
  const boundary = state.remoteEventBuffer[boundaryIndex];
  if (boundary.envelope.data.status !== "succeeded") throw new Error("Snapshot command lifecycle boundary failed");
  const result = establishRemoteSnapshotBaseline(state.remoteModel, snapshot, boundary.envelope, boundary.id, commandId);
  state.remoteModel = result.state;
  state.snapshot = result.state.snapshot;
  state.pendingEnqueues.replace((snapshot.pendingOperations || []).map((pending) => ({
    id: pending.id,
    position: pending.position,
    mode: pending.mode,
    status: pending.status,
  })));
  state.activeRunId = result.state.activeRun?.runId || null;
  renderSnapshot();
  const buffered = state.remoteEventBuffer.slice(boundaryIndex + 1);
  state.remoteEventBuffer = [];
  for (const record of buffered) await applySelectedEnvelope(record.envelope, record.id, state.controlGeneration);
  if (recovery && state.remoteStreamState !== "POLLING") state.remoteStreamState = "LIVE";
  renderRemoteBrowser();
}

async function refreshSelectedSnapshot(generation, recovery = false) {
  if (generation !== state.controlGeneration || !state.controlSession) return;
  while (state.controlBusy && generation === state.controlGeneration) await new Promise((resolve) => window.setTimeout(resolve, 100));
  if (generation !== state.controlGeneration || !state.controlSession) return;
  const { selectedWorkspaceId: workspaceId, selectedSessionId: sessionId } = state;
  state.remoteModel = { ...state.remoteModel, installed: false };
  const completed = await runRemoteOperation("session.snapshot", { workspaceId, sessionId }, { workspaceId, sessionId }, { selected: true, withCommand: true });
  if (generation === state.controlGeneration) await installSelectedSnapshot(completed.result, completed.commandId, recovery, generation);
}

function requestSelectedRecovery(reason, generation, propagateFailure = false) {
  if (generation !== state.controlGeneration) return Promise.resolve();
  if (state.remoteRecovery) return state.remoteRecovery;
  state.remoteStreamState = "RESYNCING";
  renderRemoteBrowser();
  let recoveryPromise;
  recoveryPromise = refreshSelectedSnapshot(generation, true)
    .catch((error) => {
      if (generation !== state.controlGeneration) return;
      log("error", "快照恢复失败", { reason, message: error.message });
      if (propagateFailure) throw error;
      void recreateSelectedControlSession(generation);
    })
    .finally(() => {
      if (generation === state.controlGeneration && state.remoteRecovery === recoveryPromise) state.remoteRecovery = null;
    });
  // Publish the in-flight recovery before any command lifecycle can be
  // consumed. Otherwise an immediate stream event can recursively start a
  // second snapshot command for the same missing baseline.
  state.remoteRecovery = recoveryPromise;
  return recoveryPromise;
}

async function recreateSelectedControlSession(generation) {
  if (generation !== state.controlGeneration || !state.selectedWorkspaceId || !state.selectedSessionId) return;
  const workspaceId = state.selectedWorkspaceId;
  const sessionId = state.selectedSessionId;
  closeSelectedControlSession();
  await selectRemoteSession(sessionId);
  if (state.selectedWorkspaceId !== workspaceId) closeSelectedControlSession();
}

async function abortRemoteRun() {
  const workspaceId = state.selectedWorkspaceId;
  const sessionId = state.selectedSessionId;
  if (!workspaceId || !sessionId || !state.activeRunId) return;
  try {
    await runRemoteOperation("session.abort", { workspaceId, sessionId, expectedRunId: state.activeRunId }, { workspaceId, sessionId }, { selected: true });
    log("success", "Abort 已请求", { runId: state.activeRunId });
    toast("Abort 请求已发送");
    state.activeRunId = null;
  } catch (error) {
    log("error", "Abort 失败", { message: error instanceof Error ? error.message : "unknown" });
    toast(error instanceof Error ? error.message : "Abort 失败");
  } finally {
    renderRemoteBrowser();
  }
}
function renderCloudBadges(kind) {
  const dot = element("cloudDotSettings");
  if (dot) dot.className = `status-dot ${kind}`;
}

/* ------------------------------------------------------------------ */
/* shell: navigation, sidebar, topbar, panel                          */
/* ------------------------------------------------------------------ */

function isCompact() { return MOBILE_QUERY.matches; }

function setSidebar(open) {
  shell.dataset.sidebar = open ? "open" : "closed";
  if (state.previewNav) { state.previewNav = null; renderSidebarFrame(); renderSidebar(); }
  // A pinned sidebar has no flyout; and when a flyout is showing, the fold button's job is to pin it again.
  delete shell.dataset.flyout;
  updateFoldButton();
}

function updateFoldButton() {
  const button = element("sidebarFoldButton");
  const closed = shell.dataset.sidebar !== "open";
  const label = closed && !isCompact() ? "固定侧栏" : "收起侧栏";
  button.setAttribute("aria-label", label);
  button.dataset.tip = label;
}

/** After the user picks something in the sidebar: close the mobile drawer, or dismiss the desktop hover flyout. */
function afterSidebarPick() {
  if (isCompact()) setSidebar(false);
  else sidebarFlyout?.close();
}

function setPanel(open) {
  shell.dataset.panel = open ? "open" : "closed";
  element("panelToggle").setAttribute("aria-pressed", String(open));
  if (open) renderPanel();
}

function setNav(nav) {
  state.nav = nav;
  state.previewNav = null;
  state.sidebarFilter = "";
  element("sidebarSearchInput").value = "";
  element("sidebarSearch").classList.add("hidden");
  shell.dataset.mode = nav;
  if (nav === "chat") void quickChat.bootstrap().then(() => renderShell());
  if (isCompact() && nav === "devices") setSidebar(false);
  renderShell();
}

function renderShell() {
  const nav = state.nav;
  const showsConversation = nav === "remote" || nav === "chat";
  element("conversationPage").classList.toggle("hidden", !showsConversation);
  element("devicesPage").classList.toggle("hidden", nav !== "devices");
  element("settingsPage").classList.toggle("hidden", nav !== "settings");
  for (const button of document.querySelectorAll("[data-nav]")) button.classList.toggle("active", button.dataset.nav === nav);
  renderSidebarFrame();
  element("accountInitial").textContent = accountInitial(state.user);
  element("chatThread").classList.toggle("hidden", nav !== "chat");
  element("snapshot").classList.toggle("hidden", nav !== "remote");
  renderThemeControls();
  renderSidebar();
  renderTopbar();
  renderComposer();
  if (shell.dataset.panel === "open") renderPanel();
  if (nav === "chat") quickChat.renderThread({}, element("chatThread"));
  else if (nav === "remote") renderSnapshot();
}

/**
 * Which list the sidebar shows. It normally follows the current page, but while the collapsed sidebar floats
 * open, the rail icon under the pointer decides, so hovering 首页 / 远程工作区 previews that list without
 * leaving the current page. Settings has its own navigation and is never previewed.
 */
function sidebarMode() {
  return state.nav !== "settings" && state.previewNav ? state.previewNav : state.nav;
}

function renderSidebarFrame() {
  const mode = sidebarMode();
  element("sidebarTitle").textContent = mode === "chat" ? "JuggleWork" : mode === "settings" ? "设置" : "远程工作区";
  element("sidebarRemote").classList.toggle("hidden", mode === "chat" || mode === "settings");
  element("sidebarChat").classList.toggle("hidden", mode !== "chat");
  element("sidebarSettings").classList.toggle("hidden", mode !== "settings");
  element("sidebarSearchToggle").hidden = mode === "settings";
}

function previewSidebar(nav) {
  // Previewing the page that is already showing is the same as no preview.
  const next = (nav === "chat" || nav === "remote") && nav !== state.nav ? nav : null;
  if ((state.previewNav || null) === next) return;
  state.previewNav = next;
  // Typing in the search box belongs to the list that was showing; do not carry it over.
  state.sidebarFilter = "";
  element("sidebarSearchInput").value = "";
  element("sidebarSearch").classList.add("hidden");
  renderSidebarFrame();
  renderSidebar();
}

function renderSidebar() {
  const mode = sidebarMode();
  if (mode === "settings") { renderSettings(); return; }
  if (mode === "chat") {
    quickChat.renderSidebar(element("conversationList"), state.sidebarFilter, {
      onPick: afterSidebarPick,
      onMenu: (item, anchor) => openConversationMenu(item, anchor),
    });
    return;
  }
  renderDevicePill();
  renderRemoteBrowser();
}

function renderDevicePill() {
  const device = selectedDevice();
  element("devicePillDot").className = `device-dot ${device?.presence || "offline"}`;
  element("devicePillName").textContent = device ? device.displayName || device.id : state.devices.length ? "选择 Desktop" : "没有 Desktop";
  element("devicePillMeta").textContent = device ? `${device.platform || "Desktop"} · ${device.presence === "online" ? "在线" : device.presence || "离线"}` : "点击选择设备";
}

function renderTopbar() {
  const status = element("snapshotStatus");
  const dot = element("stageDot");
  const rename = element("renameButton");
  const remove = element("deleteButton");
  if (state.nav === "chat") {
    const info = quickChat.topbar();
    element("sessionStageTitle").textContent = info.title;
    element("sessionStageMeta").textContent = info.meta;
    status.textContent = "";
    dot.className = `live-dot ${info.busy ? "busy" : ""}`;
    rename.hidden = !info.hasConversation;
    remove.hidden = !info.hasConversation;
    element("panelToggle").hidden = true;
    if (shell.dataset.panel === "open") setPanel(false);
    return;
  }
  element("panelToggle").hidden = false;
  rename.hidden = true;
  remove.hidden = true;
  const session = state.sessions.find((item) => item.id === state.selectedSessionId);
  const workspace = state.workspaces.find((item) => item.id === state.selectedWorkspaceId);
  element("sessionStageTitle").textContent = state.snapshot?.session?.title || session?.title || (selectedDevice()?.displayName || "JuggleWork");
  element("sessionStageMeta").textContent = state.selectedSessionId
    ? workspace?.name || "Workspace"
    : selectedDevice() ? "选择或新建一个会话" : "先在左侧选择一台在线 Desktop";
  status.textContent = state.selectedSessionId ? state.remoteStreamState : "";
  status.className = `stream-state ${state.remoteStreamState.toLowerCase()}`;
  const running = Boolean(state.activeRunId);
  dot.className = `live-dot ${!state.selectedSessionId ? "" : running ? "busy" : state.remoteStreamState === "LIVE" ? "live" : ""}`;
}

function canCreateSessionNow() {
  return canCreateSession({
    workspaceId: state.selectedWorkspaceId,
    device: selectedDevice(),
    featureGates: state.featureGates,
    operations: advertisedOperations(),
    controlBusy: state.controlBusy,
    attempt: state.sessionCreationAttempt?.status === "reauthentication_required" ? null : state.sessionCreationAttempt,
  });
}

/** Remote workspace with nothing selected has no conversation to write to, so the input row is hidden. */
function composerVisible() {
  return state.nav === "chat" || Boolean(state.selectedSessionId);
}

function renderComposer() {
  const chat = state.nav === "chat";
  const visible = composerVisible();
  element("composerWrap").classList.toggle("hidden", !visible);
  // The jump-to-latest button floats above the input; without an input there is nothing to hover over.
  if (!visible) element("jumpLatest").classList.add("hidden");
  const input = element("promptInput");
  element("modelSelect").classList.toggle("hidden", !chat);
  element("composerPlusWrap").classList.toggle("hidden", !(chat || state.selectedSessionId));
  element("whenBusySelect").classList.toggle("hidden", chat);
  const sendButton = element("sendPromptButton");
  const stopButton = element("stopButton");
  const hint = element("composerHint");
  if (chat) {
    quickChat.renderModelSelect(element("modelSelect"));
    quickChat.renderEffortSelect(element("effortSelect"));
    element("accessSelect").classList.add("hidden");
    const text = input.value.trim();
    const max = quickChat.limit();
    const bytes = new TextEncoder().encode(text).byteLength;
    const over = max > 0 && bytes > max;
    hint.textContent = over ? `超出 ${Math.ceil((bytes - max) / 1024)} KB 上限` : "";
    hint.classList.toggle("over", over);
    input.disabled = quickChat.state.status === "disabled" || quickChat.state.status === "error";
    input.placeholder = quickChat.state.status === "disabled" ? "快速对话未启用" : "有问题，尽管问…";
    element("composerPlusButton").disabled = input.disabled || quickChat.isRunning();
    renderAttachments();
    renderModeStrip();
    const running = quickChat.state.running;
    stopButton.classList.toggle("hidden", !running);
    sendButton.classList.toggle("hidden", running);
    stopButton.disabled = quickChat.state.stopping;
    sendButton.disabled = !quickChat.canSend(text);
    element("pendingOperationStatus").classList.add("hidden");
    const model = quickChat.currentModel();
    renderContext(quickChat.state.messages, model?.contextWindow || 0, input.value);
  } else {
    hint.textContent = "";
    hint.classList.remove("over");
    input.disabled = false;
    input.placeholder = state.selectedSessionId ? "描述你的任务…" : "选择一个会话后开始";
    const aborting = Boolean(state.activeRunId) && advertisedOperations().includes("session.abort");
    stopButton.classList.toggle("hidden", !aborting);
    sendButton.classList.toggle("hidden", aborting && !input.value.trim() && !state.attachments.length);
    stopButton.disabled = !aborting || remoteMutationsUnsafe();
    element("composerPlusButton").disabled = !state.selectedSessionId;
    sendButton.disabled = remoteMutationsUnsafe() || !state.selectedSessionId || !(input.value.trim() || state.attachments.length) || !advertisedOperations().includes("session.prompt");
    renderAttachments();
    renderRemoteControls();
  }
  autosize(input);
}

/** Context ring: shown whenever a conversation is open. The limit is only known for quick chat models. */
function renderContext(messages, limit, draft) {
  const button = element("contextButton");
  const show = Boolean(messages?.length) || Boolean(draft?.trim());
  button.classList.toggle("hidden", !show);
  if (show) renderContextRing(button, contextUsage(messages, limit, draft));
}

/**
 * Remote task controls, driven by the session snapshot: access mode (session.permission-mode.set), reasoning
 * effort for the current model and the context ring. A control that the Desktop did not advertise stays hidden.
 */
function renderRemoteControls() {
  const snapshot = state.snapshot;
  const features = selectedDevice()?.capabilities?.features || [];
  const ops = advertisedOperations();
  const access = element("accessSelect");
  const trigger = snapshot && ops.includes("session.permission-mode.set") && features.includes("session.permission-mode") ? accessTrigger(snapshot.permissionMode) : null;
  access.classList.toggle("hidden", !trigger);
  if (trigger) {
    const signature = `${trigger.value}|${snapshot.permissionMode.effectiveMode}|${remoteMutationsUnsafe()}`;
    if (access.dataset.signature !== signature) {
      access.dataset.signature = signature;
      access.setOptions(accessOptions(snapshot.permissionMode).map((row) => ({ ...row, ...(row.value === trigger.value ? { short: trigger.short, leadIcon: trigger.leadIcon, tone: trigger.tone } : {}) })), trigger.value);
    }
    access.disabled = remoteMutationsUnsafe();
  }
  const levels = snapshot && features.includes("session.prompt-variant") ? remoteEffortOptions(snapshot, remoteCurrentModel(snapshot)) : [];
  const effort = element("effortSelect");
  effort.classList.toggle("hidden", !levels.length);
  if (levels.length) {
    const key = `${levels.join(",")}|${state.remoteEffort || ""}`;
    if (effort.dataset.signature !== key) {
      effort.dataset.signature = key;
      effort.setOptions(effortRows(levels), levels.includes(state.remoteEffort) ? state.remoteEffort : "");
    }
  }
  renderContext(snapshot?.messages || [], 0, element("promptInput").value);
}

function autosize(input) {
  input.style.setProperty("height", "auto");
  input.style.setProperty("height", `${Math.min(280, input.scrollHeight)}px`);
}

function remoteMutationsUnsafe() {
  const expiry = controlSessionExpiry(state.controlSession);
  const renewalBlocksMutation = ["renew_required", "renewing", "renew_failed", "recreating"].includes(state.controlRenewal.phase) || expiry.state === "expired";
  return state.controlBusy || renewalBlocksMutation || ["RESYNCING", "CLOSED", "ERROR"].includes(state.remoteStreamState);
}

/* ------------------------------------------------------------------ */
/* remote sidebar tree + operations                                   */
/* ------------------------------------------------------------------ */

function renderRemoteBrowser() {
  const operations = advertisedOperations();
  const expiry = controlSessionExpiry(state.controlSession);
  const unsafe = remoteMutationsUnsafe();
  const creationActive = Boolean(state.sessionCreationAttempt);

  const prompt = element("promptInput")?.value.trim() || "";
  if (state.nav === "remote") {
    const sendButton = element("sendPromptButton");
    if (sendButton) sendButton.disabled = unsafe || !state.selectedSessionId || !(prompt || state.attachments.length) || !operations.includes("session.prompt");
  }

  const pendingStatus = element("pendingOperationStatus");
  const pendingHandles = state.nav === "remote" ? state.pendingEnqueues.list() : [];
  clear(pendingStatus);
  pendingStatus.classList.toggle("hidden", pendingHandles.length === 0);
  for (const pending of pendingHandles) {
    const cancel = h("button", { type: "button", class: "ghost", disabled: unsafe }, "取消排队");
    cancel.addEventListener("click", () => void cancelPendingRemoteOperation(pending.id));
    pendingStatus.append(h("div", { class: "pending-operation-row" }, h("span", { text: `Desktop 队列 #${pending.position}` }), cancel));
  }

  const createButton = element("createSessionButton");
  let validTitle = false;
  try { normalizeSessionTitle(element("sessionTitleInput").value); validTitle = true; } catch { /* keep disabled */ }
  if (createButton) createButton.disabled = !canCreateSessionNow() || !validTitle;
  element("sessionTitleInput").disabled = creationActive;
  element("cancelCreateSessionButton").disabled = creationActive;
  renderControlSessionStatus(expiry);
  if (state.nav === "remote") { renderDevicePill(); renderTopbar(); renderComposer(); }

  const tree = element("workspaceList");
  clear(tree);
  const device = selectedDevice();
  if (!device) { tree.append(h("div", { class: "tree-empty", text: state.devices.length ? "选择一台在线 Desktop 后显示工作区" : "没有发现 Desktop，设备上线后会显示在这里" })); return; }
  if (device.presence !== "online") { tree.append(h("div", { class: "tree-empty", text: "该 Desktop 当前不在线" })); return; }
  if (!state.workspaces.length) {
    tree.append(h("div", { class: `tree-empty ${state.controlBusy ? "browser-loading" : ""}`, text: state.controlBusy ? "正在读取 Desktop 工作区…" : "当前 Desktop 没有可见工作区" }));
    return;
  }
  const attemptStatus = state.sessionCreationAttempt?.status;
  if (["ambiguous", "reconciliation_required"].includes(attemptStatus)) {
    const reconcile = h("button", { type: "button", class: "ghost", disabled: state.controlBusy }, "核对创建结果");
    reconcile.addEventListener("click", () => {
      void sessionCreation.reconcile().catch((error) => {
        log("error", "session.create reconciliation failed", { message: error.message });
        toast(error.message);
      });
    });
    tree.append(h("div", { class: "tree-empty" }, h("div", { text: "上一次创建会话的结果不确定。" }), reconcile));
  }
  const needle = state.sidebarFilter.trim().toLowerCase();
  for (const workspace of state.workspaces) {
    const expanded = workspace.id === state.selectedWorkspaceId;
    const matchesName = !needle || workspace.name.toLowerCase().includes(needle);
    const sessions = expanded ? state.sessions.filter((session) => !needle || (session.title || "").toLowerCase().includes(needle)) : [];
    if (needle && !matchesName && !sessions.length) continue;
    const button = h("button", { type: "button", class: "workspace-row", "aria-expanded": String(expanded), disabled: creationActive, title: workspace.id },
      icon(expanded ? "folder-open" : "folder"),
      h("span", { class: "name", text: workspace.name }),
      expanded && state.sessions.length ? h("span", { class: "count", text: String(state.sessions.length) }) : null);
    button.addEventListener("click", () => {
      const action = decideWorkspaceActivation({ selectedWorkspaceId: state.selectedWorkspaceId, requestedWorkspaceId: workspace.id, controlBusy: state.controlBusy });
      if (action === "collapse") { collapseRemoteWorkspace(); return; }
      if (action === "ignore") return;
      void selectRemoteWorkspace(workspace.id);
    });
    tree.append(button);
    if (!expanded) continue;
    const list = h("div", { class: "workspace-sessions" });
    if (!state.sessions.length) list.append(h("div", { class: `workspace-sessions-empty ${state.controlBusy ? "browser-loading" : ""}`, text: state.controlBusy ? "正在读取会话…" : "此工作区暂无会话" }));
    for (const session of sessions) {
      const busy = session.status === "running" || session.status === "retrying" || session.status === "waiting";
      const row = h("button", { type: "button", class: `session-row ${session.id === state.selectedSessionId ? "selected" : ""}`, disabled: creationActive, title: `${session.title || "未命名会话"} · ${relativeTime(session.updatedAt)}` },
        h("span", { class: "name", text: session.title || "未命名会话" }),
        h("span", { class: "row-trail" }, busy ? h("span", { class: "spinner", "aria-label": session.status }) : h("span", { text: relativeTime(session.updatedAt) })));
      row.addEventListener("click", () => { void selectRemoteSession(session.id); afterSidebarPick(); });
      list.append(row);
    }
    if (state.sessions.length) {
      const refresh = h("button", { type: "button", class: "session-row refresh-row", disabled: state.controlBusy || creationActive }, icon("refresh"), h("span", { class: "name", text: "刷新会话列表" }));
      refresh.addEventListener("click", () => {
        void refreshRemoteSessions(workspace.id).catch((error) => {
          log("error", "session.list 刷新失败", { message: error instanceof Error ? error.message : "unknown" });
          toast(error instanceof Error ? error.message : "读取会话失败");
        });
      });
      list.append(refresh);
    }
    tree.append(list);
  }
}

function formatRemaining(remainingMs) {
  if (!Number.isFinite(remainingMs)) return "有效期未知";
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  if (seconds < 60) return `剩余 ${seconds} 秒`;
  return `剩余约 ${Math.ceil(seconds / 60)} 分钟`;
}

function renderControlSessionStatus(expiry = controlSessionExpiry(state.controlSession)) {
  const root = element("controlSessionStatus");
  const button = element("renewControlSessionButton");
  if (!root || !button) return;
  if (!state.controlSession || state.nav !== "remote") { root.classList.add("hidden"); return; }
  root.classList.remove("danger", "success");
  const phase = state.controlRenewal.phase;
  let title = "";
  let detail = "";
  let showButton = expiry.state === "approaching";
  if (phase === "renew_required") {
    title = "需要重新验证"; detail = "使用当前登录续期一次，然后手动重试刚才的操作。"; showButton = true;
  } else if (phase === "renewing") {
    title = "正在续期"; detail = "被阻止的操作不会被自动重放。"; showButton = true;
  } else if (phase === "retry_required") {
    title = "已重新验证"; detail = "续期成功，请手动重试之前的操作（未被自动重放）。"; root.classList.add("success");
  } else if (phase === "renew_failed") {
    title = "续期失败"; detail = "没有任何写操作被重放。必要时请重新选择会话。"; root.classList.add("danger");
  } else if (phase === "recreating" || expiry.state === "expired") {
    title = "控制会话已过期"; detail = "正在创建新的 scoped session 并读取最新快照。"; root.classList.add("danger");
  } else if (expiry.state === "approaching") {
    title = "控制会话即将过期"; detail = formatRemaining(expiry.remainingMs);
  } else { root.classList.add("hidden"); return; }
  root.classList.remove("hidden");
  element("controlSessionStatusTitle").textContent = title;
  element("controlSessionStatusDetail").textContent = detail;
  button.classList.toggle("hidden", !showButton);
  button.disabled = state.controlBusy || phase === "renewing" || phase === "recreating" || expiry.state === "expired";
  button.textContent = phase === "renewing" ? "续期中…" : "续期";
}

/* ------------------------------------------------------------------ */
/* remote conversation rendering                                      */
/* ------------------------------------------------------------------ */

const conversationScroll = () => element("conversationScroll");

function nearBottom() {
  const node = conversationScroll();
  return node.scrollHeight - node.scrollTop - node.clientHeight < 120;
}

function scrollToLatest(force = false) {
  const node = conversationScroll();
  if (force || state.autoFollow) node.scrollTop = node.scrollHeight;
  element("jumpLatest").classList.toggle("hidden", nearBottom());
}

function renderSnapshot() {
  const root = element("snapshot");
  clear(root);
  const snapshot = state.snapshot;
  const model = state.remoteModel;
  if (!snapshot && state.selectedSessionId && state.sessionLoadError) {
    const failure = state.sessionLoadError;
    const retry = h("button", { type: "button", class: "primary", disabled: state.controlBusy }, icon("refresh"), "重试");
    retry.addEventListener("click", retrySessionLoad);
    root.append(h("div", { class: "welcome load-failed", role: "alert" },
      h("img", { src: "/assets/logo.png", alt: "", width: 64, height: 64 }),
      h("h2", { text: failure.title }),
      h("p", { text: failure.detail }),
      h("div", { class: "welcome-actions" }, retry)));
    renderTopbar();
    renderPanel();
    return;
  }
  if (!snapshot) {
    const loading = Boolean(state.selectedSessionId) || state.controlBusy;
    root.append(h("div", { class: `welcome ${loading && state.selectedSessionId ? "browser-loading" : ""}` },
      h("img", { src: "/assets/logo.png", alt: "", width: 64, height: 64 }),
      h("h2", { text: state.selectedSessionId ? "正在读取会话…" : selectedDevice() ? "选择一个会话" : "连接你的 Desktop" }),
      h("p", { text: state.selectedSessionId ? "正在等待 Desktop 返回会话历史。" : selectedDevice() ? "从左侧工作区里选择会话，或新建一个空会话。" : "在左侧选择一台在线的 Desktop，即可查看并继续它的会话。" })));
    renderTopbar();
    renderPanel();
    return;
  }
  const summary = h("div", { class: "session-summary", dataset: { section: "status" } });
  root.append(summary);
  renderSessionSummary();
  const list = h("div", { class: "message-list" });
  const ids = model?.messageOrder || snapshot.messages.map((message) => message.id);
  for (const id of ids) {
    const message = model?.messages.get(id) || snapshot.messages.find((item) => item.id === id);
    if (message) list.append(createMessageNode(message));
  }
  root.append(list);
  root.append(h("div", { class: "inline-interactions", dataset: { section: "interactions" } }));
  renderInteractions();
  renderTopbar();
  renderPanel();
  renderComposer();
  scrollToLatest(true);
}

function renderSessionSummary() {
  const root = element("snapshot").querySelector('[data-section="status"]');
  if (!root || !state.remoteModel) return;
  const status = state.remoteModel.snapshot?.session?.status || "unknown";
  const run = state.remoteModel.activeRun;
  const labels = { idle: "空闲", running: "运行中", waiting: "等待你的操作", retrying: "重试中", aborting: "正在停止", completed: "已完成", failed: "失败" };
  clear(root);
  root.append(h("strong", { text: labels[status] || status }), h("span", { text: run ? `run ${run.runId.slice(0, 12)} · ${run.status}` : state.remoteModel.lastError?.message || "没有正在运行的任务" }));
  root.classList.toggle("has-error", Boolean(state.remoteModel.lastError));
}

function interactionDisabled() {
  return state.remoteStreamState !== "LIVE" || ["renew_required", "renewing", "renew_failed", "recreating"].includes(state.controlRenewal.phase);
}

function interactionCard(item) {
  const pending = item.status === "pending";
  const card = h("div", { class: `interaction-card ${pending ? "pending" : "done"}`, dataset: { interactionId: domKey(item.id) } });
  card.append(h("h4", {}, icon(item.type === "permission" ? "lock" : "chat"), h("span", { text: item.title })));
  if (item.type === "permission") card.append(h("p", { text: item.description }));
  if (item.type === "question") for (const question of item.questions) card.append(h("p", { text: question.prompt }));
  if (pending && item.type === "permission") {
    const actions = h("div", { class: "actions" });
    for (const response of item.permittedResponses) {
      const button = h("button", { type: "button", class: response === "allow_once" ? "primary" : "ghost", disabled: interactionDisabled() }, response === "allow_once" ? "允许一次" : "拒绝");
      button.addEventListener("click", () => void replyToInteraction(item, response));
      actions.append(button);
    }
    card.append(actions);
  } else if (pending && item.type === "question") {
    const button = h("button", { type: "button", class: "primary", disabled: interactionDisabled() }, "回答");
    button.addEventListener("click", () => void replyToQuestion(item));
    card.append(h("div", { class: "actions" }, button));
  } else {
    const resolution = item.status === "expired" ? "已过期" : item.type === "permission" ? (item.resolution === "allow_once" ? "已允许一次" : "已拒绝") : "已回答";
    card.append(h("div", { class: "resolved", text: resolution }));
  }
  return card;
}

function renderInteractions() {
  const root = element("snapshot").querySelector('[data-section="interactions"]');
  if (root && state.remoteModel) {
    clear(root);
    for (const id of state.remoteModel.interactionOrder) {
      const item = state.remoteModel.interactions.get(id);
      if (item?.status === "pending") root.append(interactionCard(item));
    }
  }
  if (state.panelTab === "interactions" || shell.dataset.panel === "open") renderPanel();
  updatePanelBadge();
}

function updatePanelBadge() {
  const pending = state.remoteModel ? [...state.remoteModel.interactions.values()].filter((item) => item.status === "pending").length : 0;
  const tab = document.querySelector('[data-panel-tab="interactions"]');
  if (tab) tab.textContent = pending ? `待处理 · ${pending}` : "待处理";
}

function renderTodos() { renderPanel(); }

function renderPanel() {
  const body = element("panelBody");
  if (!body || shell.dataset.panel !== "open") { updatePanelBadge(); return; }
  for (const tab of document.querySelectorAll("[data-panel-tab]")) {
    const active = tab.dataset.panelTab === state.panelTab;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  updatePanelBadge();
  clear(body);
  const model = state.remoteModel;
  if (!model) { body.append(h("div", { class: "panel-empty", text: "选择一个会话后显示详情" })); return; }
  if (state.panelTab === "todos") {
    if (!model.todoOrder.length) { body.append(h("div", { class: "panel-empty", text: "这个会话还没有待办" })); return; }
    for (const id of model.todoOrder) {
      const todo = model.todos.get(id);
      body.append(h("div", { class: `todo-row ${todo.status}` },
        h("span", { class: "todo-box" }, todo.status === "completed" ? icon("check") : null),
        h("span", { class: "todo-text", text: todo.content })));
    }
  } else if (state.panelTab === "interactions") {
    const items = model.interactionOrder.map((id) => model.interactions.get(id)).filter(Boolean);
    if (!items.length) { body.append(h("div", { class: "panel-empty", text: "没有待处理的授权或问题" })); return; }
    for (const item of items) body.append(interactionCard(item));
  } else {
    const session = model.snapshot?.session;
    const rows = [
      ["状态", session?.status || "unknown"],
      ["流连接", state.remoteStreamState.toLowerCase()],
      ["运行", model.activeRun ? `${model.activeRun.runId.slice(0, 14)} · ${model.activeRun.status}` : "无"],
      ["设备", selectedDevice()?.displayName || "—"],
      ["工作区", state.workspaces.find((item) => item.id === state.selectedWorkspaceId)?.name || "—"],
      ["快照时间", model.snapshot?.capturedAt ? new Date(model.snapshot.capturedAt).toLocaleString("zh-CN") : "—"],
    ];
    for (const [key, value] of rows) body.append(h("div", { class: "kv" }, h("span", { text: key }), h("span", { text: value })));
  }
}

async function replyToInteraction(interaction, response) {
  try {
    await runRemoteOperation("interaction.permission.reply", { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId, interactionId: interaction.id, response }, { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId }, { selected: true });
  } catch (error) { toast(error.message || "授权回复失败"); }
}

async function replyToQuestion(interaction) {
  const answers = await askQuestions(interaction);
  if (!answers) return;
  try {
    await runRemoteOperation("interaction.question.reply", { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId, interactionId: interaction.id, answers }, { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId }, { selected: true });
  } catch (error) { toast(error.message || "问题回复失败"); }
}

function applyRenderEffects(effects) {
  const model = state.remoteModel;
  const stick = nearBottom();
  for (const effect of effects) {
    if (effect.type === "snapshot") { renderSnapshot(); continue; }
    if (effect.type === "message.upsert") {
      const list = element("snapshot").querySelector(".message-list");
      const prior = list?.querySelector(`[data-message-id="${CSS.escape(domKey(effect.messageId))}"]`);
      const node = createMessageNode(model.messages.get(effect.messageId));
      if (prior) prior.replaceWith(node); else list?.append(node);
    } else if (effect.type === "message.remove") {
      element("snapshot").querySelector(`[data-message-id="${CSS.escape(domKey(effect.messageId))}"]`)?.remove();
    } else if (effect.type === "message.part.upsert") {
      const message = model.messages.get(effect.messageId);
      const part = message.parts.find((item) => item.id === effect.partId);
      const article = element("snapshot").querySelector(`[data-message-id="${CSS.escape(domKey(effect.messageId))}"]`);
      if (article) upsertPartNode(article, part);
    } else if (effect.type === "todos.replace") renderPanel();
    else if (effect.type.startsWith("interaction.")) renderInteractions();
    else if (effect.type === "session.status" || effect.type === "run.status") { renderSessionSummary(); renderRemoteBrowser(); }
    else if (effect.type === "session.model.updated" || effect.type === "session.permission-mode.updated") renderComposer();
  }
  if (stick && state.autoFollow) scrollToLatest();
}

/* ------------------------------------------------------------------ */
/* readiness / diagnostics                                            */
/* ------------------------------------------------------------------ */

function renderReadiness() {
  clear(readiness);
  const items = readinessItems();
  for (const item of items) {
    readiness.append(h("div", { class: `check ${item.pass ? "pass" : "fail"}` },
      h("div", { class: "check-head" }, h("span", { class: "check-mark", text: item.pass ? "✓" : "×" }), h("strong", { text: item.title })),
      h("p", { text: item.detail })));
  }
  const allReady = items.every((item) => item.pass);
  setBadge(element("controlBadge"), allReady ? "READY" : "BLOCKED", allReady ? "good" : "warn");
  renderRemoteBrowser();
}

function renderNotificationPermission() {
  const button = element("notificationButton");
  const permission = notifications.permission();
  const labels = { default: "启用安全通知", granted: "通知已启用", denied: "通知已拒绝", unsupported: "浏览器不支持通知" };
  button.textContent = labels[permission] || labels.unsupported;
  button.disabled = permission !== "default";
}

/* ------------------------------------------------------------------ */
/* theme                                                              */
/* ------------------------------------------------------------------ */

function themePreference() {
  return document.documentElement.dataset.themePreference || "system";
}

function applyTheme(preference) {
  const dark = preference === "dark" || (preference === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePreference = preference;
  try { window.localStorage.setItem(THEME_KEY, preference); } catch { /* display preference only */ }
  renderThemeControls();
}

function renderThemeControls() {
  const dark = document.documentElement.dataset.theme === "dark";
  const toggle = element("themeToggle");
  clear(toggle);
  toggle.append(icon(dark ? "sun" : "moon"));
  toggle.setAttribute("aria-label", dark ? "切换到浅色" : "切换到深色");
  for (const button of document.querySelectorAll("[data-theme-choice]")) button.setAttribute("aria-pressed", String(button.dataset.themeChoice === themePreference()));
}

/* ------------------------------------------------------------------ */
/* modals + menus                                                     */
/* ------------------------------------------------------------------ */

let activeModal = null;

function openModal(id, focusId) {
  closeModal();
  element("modalLayer").classList.remove("hidden");
  const modal = element(id);
  modal.classList.remove("hidden");
  activeModal = { id, opener: document.activeElement };
  window.setTimeout(() => element(focusId || id)?.focus?.(), 0);
}

function closeModal() {
  if (!activeModal) return;
  element(activeModal.id).classList.add("hidden");
  element("modalLayer").classList.add("hidden");
  const opener = activeModal.opener;
  activeModal = null;
  opener?.focus?.();
}

function confirmDialog({ title, body, action = "确认" }) {
  return new Promise((resolve) => {
    element("confirmTitle").textContent = title;
    element("confirmBody").textContent = body;
    element("confirmOk").textContent = action;
    const done = (value) => { element("confirmOk").onclick = null; element("confirmCancel").onclick = null; closeModal(); resolve(value); };
    element("confirmOk").onclick = () => done(true);
    element("confirmCancel").onclick = () => done(false);
    openModal("confirmModal", "confirmCancel");
    activeModal.onDismiss = () => done(false);
  });
}

function textDialog({ title, value = "" }) {
  return new Promise((resolve) => {
    element("renameTitle").textContent = title;
    const input = element("renameInput");
    input.value = value;
    const form = element("renameForm");
    const done = (result) => { form.onsubmit = null; element("renameCancel").onclick = null; closeModal(); resolve(result); };
    form.onsubmit = (event) => { event.preventDefault(); done(input.value); };
    element("renameCancel").onclick = () => done(null);
    openModal("renameForm", "renameInput");
    input.select();
    activeModal.onDismiss = () => done(null);
  });
}

function askQuestions(interaction) {
  return new Promise((resolve) => {
    const fields = element("questionFields");
    clear(fields);
    interaction.questions.forEach((question, index) => {
      const group = h("fieldset", { class: "question-field", dataset: { questionId: question.id } }, h("legend", { text: question.prompt }));
      if (question.options.length) {
        const options = h("div", { class: "question-options" });
        question.options.forEach((option, optionIndex) => {
          const input = h("input", { type: question.multiple ? "checkbox" : "radio", name: `q${index}`, value: option, id: `q${index}o${optionIndex}` });
          options.append(h("label", {}, input, h("span", { text: option })));
        });
        group.append(options);
        group.append(h("input", { type: "text", class: "question-other", placeholder: "或输入自定义回答", "aria-label": `${question.prompt} 自定义回答` }));
      } else {
        group.append(h("input", { type: "text", class: "question-other", required: true, "aria-label": question.prompt }));
      }
      fields.append(group);
    });
    const form = element("questionForm");
    const done = (value) => { form.onsubmit = null; element("questionCancel").onclick = null; closeModal(); resolve(value); };
    form.onsubmit = (event) => {
      event.preventDefault();
      const answers = [];
      for (const group of fields.querySelectorAll("fieldset")) {
        const values = [...group.querySelectorAll("input:checked")].map((input) => input.value);
        const custom = group.querySelector(".question-other")?.value.trim();
        if (custom) values.push(custom);
        if (!values.length) { toast("请先回答所有问题"); return; }
        answers.push({ questionId: group.dataset.questionId, values });
      }
      done(answers);
    };
    element("questionCancel").onclick = () => done(null);
    openModal("questionForm");
    activeModal.onDismiss = () => done(null);
  });
}

function closePopovers() {
  const plusMenu = element("composerPlusMenu");
  if (!plusMenu.classList.contains("hidden")) {
    plusMenu.classList.add("hidden");
    element("composerPlusButton").setAttribute("aria-expanded", "false");
  }
  element("devicePopover").classList.add("hidden");
  element("accountMenu").classList.add("hidden");
  element("orgMenu").classList.add("hidden");
  const menu = element("conversationMenu");
  if (!menu.classList.contains("hidden")) {
    menu.classList.add("hidden");
    const opener = menu._opener;
    menu._opener = null;
    opener?.setAttribute("aria-expanded", "false");
    if (opener?.isConnected) opener.focus();
  }
}

/** Row action menu for a conversation. Keyboard: Up/Down move, Esc closes and returns focus to the "…" button. */
function openConversationMenu(item, anchor) {
  const menu = element("conversationMenu");
  if (!menu.classList.contains("hidden") && menu._opener === anchor) { closePopovers(); return; }
  closePopovers();
  clear(menu);
  const rename = h("button", { type: "button", role: "menuitem" }, icon("edit"), h("span", { text: "重命名" }));
  rename.addEventListener("click", () => { closePopovers(); void quickChat.rename(item.id); });
  const remove = h("button", { type: "button", role: "menuitem", class: "danger" }, icon("trash"), h("span", { text: "删除" }));
  remove.addEventListener("click", () => { closePopovers(); void quickChat.remove(item.id); });
  menu.append(rename, remove);
  menu.setAttribute("aria-label", `${item.title || "新对话"} 的操作`);
  const box = anchor.getBoundingClientRect();
  const width = 160;
  menu.style.setProperty("left", `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`);
  menu.style.setProperty("top", `${Math.min(box.bottom + 4, window.innerHeight - 100)}px`);
  menu.classList.remove("hidden");
  menu._opener = anchor;
  anchor.setAttribute("aria-expanded", "true");
  rename.focus();
}

/** "+" menu of the quick-chat composer. The Cloud chat API takes one text part, so only text-like files are offered. */
/** Plugins and MCP connections shown in the "+" menu. Loaded each time the menu opens; failures leave the group empty. */
const plusCatalog = { status: "idle", plugins: [], connections: [], token: 0 };

function mcpConnectionStatus(connection) {
  if (connection.status === "disabled") return { label: "已停用", tone: "muted", ready: false };
  if (connection.needsReconnect) return { label: "需要重新授权", tone: "warn", ready: false };
  if (connection.connectedForMe || connection.connected) return { label: "已连接", tone: "ok", ready: true };
  return { label: "未连接", tone: "warn", ready: false };
}

async function loadPlusCatalog() {
  const token = ++plusCatalog.token;
  plusCatalog.status = "loading";
  const [plugins, connections] = await Promise.allSettled([request("/v1/plugins"), request("/v1/mcp-connections")]);
  if (token !== plusCatalog.token) return;
  plusCatalog.plugins = plugins.status === "fulfilled" && Array.isArray(plugins.value?.items) ? plugins.value.items.filter((item) => item.status === "active" || !item.status) : [];
  plusCatalog.connections = connections.status === "fulfilled" && Array.isArray(connections.value?.connections) ? connections.value.connections : [];
  plusCatalog.status = "ready";
}

/**
 * Web search is a per-message switch in quick chat, offered only where the organization has turned it on.
 * Remote sessions run on the Desktop, which has its own search, so the entry stays a disabled note there.
 */
function webSearchEntry({ chat }) {
  const base = { id: "web-search", iconName: "globe", label: "网页搜索", description: "查找实时新闻和信息" };
  if (!chat) return { ...base, disabled: true, badge: { label: "暂不支持", tone: "muted" }, hint: "远程会话请在 Desktop 中使用网页搜索" };
  if (!quickChat.webSearchAvailable()) return { ...base, disabled: true, badge: { label: "未开启", tone: "muted" }, hint: "当前组织未开启联网搜索，请联系管理员在控制台开启" };
  const on = quickChat.webSearchOn();
  return {
    ...base, description: on ? "下一条消息将联网搜索，再次点击可关闭" : "让下一条消息联网搜索",
    badge: on ? { label: "已开启", tone: "ok" } : null,
    run: () => { quickChat.setWebSearch(!on); renderComposer(); },
  };
}

/** Menu groups in desktop's order: 添加 / 插件 / MCP. Entries without a web counterpart are not listed. */
function plusMenuGroups() {
  const loading = plusCatalog.status === "loading";
  const chat = state.nav === "chat";
  const unsupported = chat ? "快速对话暂不支持调用，请在远程会话中使用" : "暂不支持在这里选择，请在 Desktop 中使用";
  const draw = drawAvailability({
    nav: state.nav,
    hasSession: Boolean(state.selectedSessionId),
    supportsV2: advertisesPayloadVersion("session.prompt", 2),
    encrypted: Boolean(state.controlSession && state.encryptedSessions.get(state.controlSession.id)),
    busy: Boolean(state.activeRunId),
  });
  const add = [];
  // Text files are inlined into the draft, which only quick chat's single text message can carry.
  if (chat) add.push({ id: "file", iconName: "paperclip", label: "文件", description: "将文本文件附加到当前消息", run: () => element("composerFileInput").click() });
  add.push(
    { id: "draw", iconName: "pen", label: "绘图", description: "绘制并附加图像", disabled: !draw.enabled, hint: draw.reason, run: () => void attachSketch() },
    webSearchEntry({ chat }),
  );
  return [
    { id: "add", label: "添加", entries: add },
    { id: "plugins", label: "插件", empty: loading ? "正在加载插件…" : "当前组织没有可用插件", entries: plusCatalog.plugins.map((plugin) => ({
      id: `plugin:${plugin.id}`, iconName: "puzzle", label: plugin.name, description: plugin.description || `${plugin.memberCount || 0} 个组件`, disabled: true, hint: unsupported,
    })) },
    { id: "mcp", label: "MCP", empty: loading ? "正在加载 MCP 服务…" : "没有可用的已连接 MCP 服务", entries: plusCatalog.connections.map((connection) => {
      const status = mcpConnectionStatus(connection);
      return { id: `mcp:${connection.id}`, iconName: "plug", label: connection.name, description: "", badge: status, disabled: true, hint: status.ready ? unsupported : status.label };
    }) },
  ];
}

function renderPlusMenu() {
  const menu = element("composerPlusMenu");
  const focusedId = menu.querySelector("button:focus")?.dataset.entry;
  clear(menu);
  const buttons = [];
  plusMenuGroups().forEach((group, index) => {
    const section = h("section", { class: index ? "menu-section" : "" }, h("div", { class: "menu-heading", text: group.label }));
    for (const entry of group.entries) {
      const row = h("button", { type: "button", role: "menuitem", disabled: Boolean(entry.disabled), title: entry.hint || entry.description || "", dataset: { entry: entry.id } },
        h("span", { class: "item-icon" }, icon(entry.iconName)),
        h("span", { class: "item-copy" }, h("strong", { text: entry.label }), entry.description ? h("span", { text: entry.description }) : null),
        entry.badge ? h("span", { class: `item-badge tone-${entry.badge.tone}`, text: entry.badge.label }) : null);
      if (!entry.disabled) row.addEventListener("click", () => { closePopovers(); entry.run(); });
      section.append(row);
      buttons.push(row);
    }
    if (!group.entries.length) section.append(h("div", { class: "menu-empty", text: group.empty }));
    menu.append(section);
  });
  const restore = focusedId && buttons.find((button) => button.dataset.entry === focusedId && !button.disabled);
  return restore || buttons.find((button) => !button.disabled) || null;
}

function positionPlusMenu() {
  const menu = element("composerPlusMenu");
  // Desktop anchors this popup to the full composer width, 8px above it.
  const box = element("promptPanel").getBoundingClientRect();
  const width = Math.min(box.width + 2, window.innerWidth - 16);
  menu.style.setProperty("width", `${width}px`);
  menu.style.setProperty("left", `${Math.max(8, Math.min(box.left - 1, window.innerWidth - width - 8))}px`);
  menu.style.setProperty("top", `${Math.max(8, box.top - menu.offsetHeight - 8)}px`);
}

function openComposerPlusMenu() {
  const menu = element("composerPlusMenu");
  const anchor = element("composerPlusButton");
  if (!menu.classList.contains("hidden")) { closePopovers(); return; }
  closePopovers();
  menu.classList.remove("hidden");
  const first = renderPlusMenu();
  positionPlusMenu();
  anchor.setAttribute("aria-expanded", "true");
  first?.focus();
  void loadPlusCatalog().then(() => {
    if (menu.classList.contains("hidden")) return;
    const next = renderPlusMenu();
    positionPlusMenu();
    if (!menu.contains(document.activeElement)) next?.focus();
  });
}

/** Opens the sketch canvas and keeps the drawing as an attachment for the next remote prompt. */
async function attachSketch() {
  const drawing = await openSketchDialog();
  if (!drawing) return;
  const result = addImageAttachment(state.attachments, { dataUrl: drawing.dataUrl, id: crypto.randomUUID() });
  if (result.error) { toast(result.error); return; }
  state.attachments = result.attachments;
  renderComposer();
  element("promptInput").focus();
}

/** Chips for options that apply to the next message only (web search). Clicking a chip turns it off. */
function renderModeStrip() {
  const strip = element("composerModeStrip");
  const searching = state.nav === "chat" && quickChat.webSearchOn();
  strip.classList.toggle("hidden", !searching);
  const signature = searching ? "web-search" : "";
  if (strip.dataset.signature === signature) return;
  strip.dataset.signature = signature;
  clear(strip);
  if (!searching) return;
  const chip = h("button", { type: "button", class: "mode-chip", "aria-label": "关闭联网搜索", title: "点击关闭联网搜索", dataset: { mode: "web-search" } }, icon("globe"), h("span", { text: "联网搜索" }), icon("x"));
  chip.addEventListener("click", () => { quickChat.setWebSearch(false); renderComposer(); element("promptInput").focus(); });
  strip.append(chip);
}

/** Thumbnail strip above the input, one chip per attached image with a remove button. */
function renderAttachments() {
  const strip = element("attachmentStrip");
  const items = state.nav === "remote" ? state.attachments : [];
  strip.classList.toggle("hidden", !items.length);
  const signature = items.map((item) => item.id).join(",");
  if (strip.dataset.signature === signature) return;
  strip.dataset.signature = signature;
  clear(strip);
  for (const item of items) {
    const remove = h("button", { type: "button", class: "attachment-remove", "aria-label": `移除 ${item.filename}`, title: "移除" }, icon("x"));
    remove.addEventListener("click", () => { state.attachments = removeAttachment(state.attachments, item.id); renderComposer(); });
    strip.append(h("div", { class: "attachment-chip", title: `${item.filename} · ${Math.max(1, Math.round(item.bytes / 1024))} KB` },
      h("img", { src: item.dataUrl, alt: item.filename }), remove));
  }
}

async function addTextFiles(fileList) {
  const input = element("promptInput");
  const max = quickChat.limit();
  const blocks = [];
  for (const file of Array.from(fileList || [])) {
    const problem = checkTextFile(file, MAX_TEXT_FILE_BYTES);
    if (problem) { toast(problem); continue; }
    let content;
    try { content = await file.text(); } catch { toast(`无法读取“${file.name}”`); continue; }
    if (!isProbablyText(content)) { toast(`“${file.name}”不是有效的文本文件`); continue; }
    blocks.push(formatTextAttachment(file.name, content));
  }
  if (!blocks.length) return;
  const next = appendAttachments(input.value, blocks);
  if (max > 0 && new TextEncoder().encode(next.trim()).byteLength > max) {
    toast(`内容超出 ${Math.ceil(max / 1024)} KB 的单条消息上限，请减少文件`);
    return;
  }
  input.value = next;
  renderComposer();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function toggleDevicePopover() {
  const pop = element("devicePopover");
  if (!pop.classList.contains("hidden")) { pop.classList.add("hidden"); return; }
  closePopovers();
  clear(pop);
  if (!state.devices.length) pop.append(h("div", { class: "meta", text: "没有发现 Desktop" }));
  for (const device of state.devices) {
    const online = device.presence === "online";
    const item = h("button", { type: "button", role: "menuitem", disabled: !online || Boolean(state.sessionCreationAttempt) },
      h("span", { class: `device-dot ${device.presence || "offline"}` }),
      h("span", { text: device.displayName || device.id }),
      device.id === state.selectedDeviceId ? icon("check") : null);
    item.addEventListener("click", () => { closePopovers(); openDeviceDetail(device.id); });
    pop.append(item);
  }
  pop.append(h("div", { class: "sep" }));
  const all = h("button", { type: "button", role: "menuitem" }, icon("monitor"), h("span", { text: "查看全部设备" }));
  all.addEventListener("click", () => { closePopovers(); showDeviceList(); });
  pop.append(all);
  const anchor = element("devicePill").getBoundingClientRect();
  pop.style.setProperty("left", `${anchor.left}px`);
  pop.style.setProperty("top", `${anchor.bottom + 6}px`);
  pop.style.setProperty("min-width", `${anchor.width}px`);
  pop.classList.remove("hidden");
}

function activeOrganization() {
  return state.organizations.find((org) => org.id === state.activeOrgId) || null;
}

function serverOrigin() {
  try { return new URL(normalizeBaseUrl(baseUrlInput.value)).origin; } catch { return window.location.origin; }
}

function openExternal(url) {
  window.open(url, "_blank", "noopener,noreferrer");
}

async function loadTenantAccount() {
  if (!state.token || !state.activeOrgId) { state.tenantAccount = null; return; }
  const orgId = state.activeOrgId;
  state.accountBusy = true;
  state.accountError = "";
  try {
    const account = await request("/v1/tenant-account");
    if (orgId === state.activeOrgId) state.tenantAccount = account;
  } catch (error) {
    // Points are a convenience, not a gate: keep the menu usable and say why the balance is missing.
    if (orgId === state.activeOrgId) { state.tenantAccount = null; state.accountError = error?.status === 404 ? "" : "暂时无法读取积分"; }
  } finally {
    state.accountBusy = false;
    renderAccountSurfaces();
  }
}

function renderAccountSurfaces() {
  const points = formatPoints(state.tenantAccount?.points?.available);
  const name = accountDisplayName(state.user);
  const org = activeOrganization();
  const tier = tierLabel(state.tenantAccount?.tier || org?.tier);
  element("settingsPoints").textContent = state.accountBusy && !state.tenantAccount ? "加载中…" : points;
  element("settingsAvatar").textContent = accountInitial(state.user);
  element("settingsAccountName").textContent = name;
  element("settingsAccountMeta").textContent = `${tier} · ${org?.name || "暂无组织"}`;
  if (!element("accountMenu").classList.contains("hidden")) {
    renderAccountMenu();
    if (!element("orgMenu").classList.contains("hidden")) openOrgMenu(element("accountMenu").querySelector(".org-trigger"));
  }
}

async function changeOrganization(organizationId) {
  if (!organizationId || organizationId === state.activeOrgId || state.accountBusy) return;
  element("organization").value = organizationId;
  state.accountBusy = true;
  try {
    await selectOrganization();
    toast("已切换组织");
  } catch (error) {
    element("organization").value = state.activeOrgId || "";
    toast(error?.message || "切换组织失败");
  } finally {
    state.accountBusy = false;
    state.tenantAccount = null;
    void loadTenantAccount();
  }
}

function menuItem({ iconName, label, onClick, trailing, danger = false, disabled = false, submenu = false }) {
  const button = h("button", { type: "button", role: "menuitem", class: danger ? "danger" : "", disabled, "aria-haspopup": submenu ? "menu" : undefined },
    icon(iconName), h("span", { class: "label", text: label }), trailing || null);
  if (onClick) button.addEventListener("click", onClick);
  return button;
}

function renderAccountMenu() {
  const menu = element("accountMenu");
  clear(menu);
  const org = activeOrganization();
  const upgrade = upgradeContext(state.tenantAccount, org);
  const head = h("div", { class: "account-head" },
    h("div", { class: "account-head-copy" },
      h("strong", { text: accountDisplayName(state.user) }),
      h("small", { text: `${tierLabel(state.tenantAccount?.tier || org?.tier)} · ${org?.name || "暂无组织"}` })));
  if (upgrade) {
    const button = h("button", { type: "button", class: "upgrade-button" }, icon("sparkle"), h("span", { text: "升级" }));
    button.addEventListener("click", () => { closePopovers(); openExternal(consoleUrl(serverOrigin(), { membership: upgrade })); });
    head.append(button);
  }
  menu.append(head, h("div", { class: "sep" }));

  const points = state.accountBusy && !state.tenantAccount ? "加载中…" : formatPoints(state.tenantAccount?.points?.available);
  menu.append(
    menuItem({ iconName: "settings", label: "设置", onClick: () => { closePopovers(); openSettings(); } }),
    menuItem({ iconName: "coins", label: "积分余额", trailing: h("span", { class: "trail", text: points }), onClick: () => { closePopovers(); openExternal(consoleUrl(serverOrigin())); } }),
    menuItem({ iconName: "help", label: "帮助与反馈", onClick: () => { closePopovers(); openExternal(feedbackUrl()); } }),
  );
  if (state.accountError) menu.append(h("div", { class: "meta error", text: state.accountError }));
  menu.append(h("div", { class: "sep" }));

  const switcher = menuItem({ iconName: "globe", label: "切换组织", submenu: true, trailing: icon("chevron-right", "trail-icon") });
  switcher.classList.add("org-trigger");
  switcher.setAttribute("aria-expanded", String(!element("orgMenu").classList.contains("hidden")));
  switcher.addEventListener("click", (event) => { event.stopPropagation(); toggleOrgMenu(switcher); });
  switcher.addEventListener("mouseenter", () => { if (!isCompact() && element("orgMenu").classList.contains("hidden")) openOrgMenu(switcher); });
  switcher.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); openOrgMenu(switcher, { focus: true }); }
  });
  menu.append(
    switcher,
    menuItem({ iconName: "arrow-up-right", label: "管理控制台", onClick: () => { closePopovers(); openExternal(consoleUrl(serverOrigin())); } }),
    menuItem({ iconName: "logout", label: "退出登录", danger: true, onClick: () => { closePopovers(); logout(); } }),
  );
  // Hovering any other row folds the side menu away, like a native submenu.
  for (const other of menu.querySelectorAll(":scope > button:not(.org-trigger)")) other.addEventListener("mouseenter", closeOrgMenu);
}

function renderOrgMenu() {
  const menu = element("orgMenu");
  clear(menu);
  const groups = organizationGroups(state.organizations);
  const rows = [...groups.personal, ...(groups.personal.length && groups.others.length ? [null] : []), ...groups.others];
  if (!groups.personal.length && !groups.others.length) menu.append(h("div", { class: "meta", text: "暂无组织" }));
  for (const entry of rows) {
    if (!entry) { menu.append(h("div", { class: "sep" })); continue; }
    const active = entry.id === state.activeOrgId;
    const row = h("button", { type: "button", role: "menuitemradio", class: "org-row", "aria-checked": String(active), disabled: state.accountBusy, title: entry.name },
      h("span", { class: "org-badge", text: ([...String(entry.name || "?")][0] || "?").toLocaleUpperCase() }),
      h("span", { class: "label" }, h("span", { class: "org-name", text: entry.name }), h("small", { text: entry.kind === "personal" && !entry.tier ? "普通用户" : tierLabel(entry.tier) })),
      active ? icon("check", "trail-icon") : null);
    row.addEventListener("click", () => { closePopovers(); void changeOrganization(entry.id); });
    menu.append(row);
  }
}

function openOrgMenu(trigger, { focus = false } = {}) {
  const menu = element("orgMenu");
  renderOrgMenu();
  const parent = element("accountMenu").getBoundingClientRect();
  const row = trigger.getBoundingClientRect();
  menu.classList.remove("hidden");
  menu.style.setProperty("left", `${parent.right + 8}px`);
  menu.style.setProperty("top", "auto");
  menu.style.setProperty("bottom", "auto");
  // Align the bottom of the side menu with the bottom of the trigger row, then keep it inside the viewport.
  const height = menu.getBoundingClientRect().height;
  const top = Math.min(Math.max(8, row.bottom - height), Math.max(8, window.innerHeight - height - 8));
  menu.style.setProperty("top", `${top}px`);
  trigger.setAttribute("aria-expanded", "true");
  if (focus) menu.querySelector("button:not(:disabled)")?.focus();
}

function closeOrgMenu() {
  const menu = element("orgMenu");
  if (menu.classList.contains("hidden")) return;
  menu.classList.add("hidden");
  element("accountMenu").querySelector(".org-trigger")?.setAttribute("aria-expanded", "false");
}

function toggleOrgMenu(trigger) {
  if (element("orgMenu").classList.contains("hidden")) openOrgMenu(trigger); else closeOrgMenu();
}

function toggleAccountMenu() {
  const menu = element("accountMenu");
  if (!menu.classList.contains("hidden")) { closePopovers(); return; }
  closePopovers();
  renderAccountMenu();
  const anchor = element("accountButton").getBoundingClientRect();
  menu.style.setProperty("left", `${Math.max(8, anchor.right + 10)}px`);
  menu.style.setProperty("bottom", `${Math.max(8, window.innerHeight - anchor.bottom)}px`);
  menu.style.setProperty("top", "auto");
  menu.classList.remove("hidden");
  void loadTenantAccount();
}

/* ------------------------------------------------------------------ */
/* settings                                                           */
/* ------------------------------------------------------------------ */

function openSettings(section = state.settingsSection) {
  state.settingsSection = normalizeSettingsSection(section);
  if (state.nav !== "settings") setNav("settings"); else renderShell();
  afterSidebarPick();
  void loadTenantAccount();
}

function renderSettings() {
  const root = element("sidebarSettings");
  clear(root);
  for (const group of SETTINGS_GROUPS) {
    const card = h("div", { class: "settings-nav-group" }, h("div", { class: "settings-nav-label", text: group.label }));
    for (const item of group.items) {
      const active = item.key === state.settingsSection;
      const button = h("button", { type: "button", class: `settings-nav-item ${active ? "active" : ""}`, "aria-current": active ? "page" : undefined, dataset: { settingsNav: item.key } },
        icon(item.icon), h("span", { text: item.label }));
      button.addEventListener("click", () => {
        state.settingsSection = item.key;
        renderSettings();
        renderSettingsPage();
        afterSidebarPick();
      });
      card.append(button);
    }
    root.append(card);
  }
  renderSettingsPage();
}

function renderSettingsPage() {
  const section = normalizeSettingsSection(state.settingsSection);
  const label = SETTINGS_GROUPS.flatMap((group) => group.items).find((item) => item.key === section)?.label || "设置";
  element("settingsTitle").textContent = label;
  for (const node of document.querySelectorAll("[data-settings-section]")) node.classList.toggle("hidden", node.dataset.settingsSection !== section);
  renderAccountSurfaces();
}

/* ------------------------------------------------------------------ */
/* session lifecycle                                                  */
/* ------------------------------------------------------------------ */

function afterLogin() {
  const hasOnline = state.devices.some((device) => device.presence === "online");
  state.nav = "chat";
  showView("app");
  setSidebar(!isCompact());
  setNav("chat");
  if (state.selectedDeviceId && hasOnline && selectedDevice()?.presence === "online") void loadRemoteWorkspaces();
}

function logout() {
  void sessionCreation.disposeAndClear();
  resetRemoteBrowser();
  quickChat.reset();
  state.pendingEnqueues.clear();
  sessionStore.clear();
  state.token = null;
  state.user = null;
  state.organizations = [];
  state.activeOrgId = null;
  state.tenantAccount = null;
  state.accountError = "";
  state.settingsSection = "general";
  state.featureGates = { ...DISABLED_GATES };
  state.policyVersion = null;
  state.devices = [];
  state.selectedDeviceId = null;
  state.nav = "chat";
  element("organization").innerHTML = '<option value="">登录后加载</option>';
  element("organization").disabled = true;
  element("refreshPolicyButton").disabled = true;
  element("refreshDevicesButton").disabled = true;
  element("promptInput").value = "";
  element("phone").value = "";
  element("smsCode").value = "";
  element("password").value = "";
  setLoginTip("");
  closePopovers();
  closeModal();
  setBadge(element("authBadge"), "未登录", "neutral");
  renderPolicy();
  renderDevices();
  renderReadiness();
  log("info", "本地登录状态已清除");
  showView("login");
}

function report() {
  const selected = state.devices.find((device) => device.id === state.selectedDeviceId) || null;
  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    server: (() => { try { return normalizeBaseUrl(baseUrlInput.value); } catch { return "invalid"; } })(),
    cloud: state.cloud,
    authenticated: Boolean(state.token),
    user: state.user ? { id: state.user.id, account: state.user.account, email: state.user.email } : null,
    activeOrgId: state.activeOrgId,
    policyVersion: state.policyVersion,
    featureGates: state.featureGates,
    deviceCount: state.devices.length,
    selectedDevice: selected ? {
      id: selected.id,
      displayName: selected.displayName,
      presence: selected.presence,
      localControlEnabled: selected.localControlEnabled,
      appVersion: selected.appVersion,
      protocolVersion: selected.protocolVersion,
      capabilities: selected.capabilities,
    } : null,
    controllerRelayImplemented: true,
    controllerSSEImplemented: true,
    controllerStreamState: state.remoteStreamState,
    quickChat: { status: quickChat.state.status, models: quickChat.state.models.length, conversations: quickChat.state.conversations.length },
  }, null, 2);
}

/* quick chat wiring                                                  */
/* ------------------------------------------------------------------ */

const quickChat = createQuickChat({
  request,
  streamUrl: (runId) => `${normalizeBaseUrl(baseUrlInput.value)}/jwork/api/v1/chat/runs/${encodeURIComponent(runId)}/events`,
  streamHeaders,
  toast,
  log,
  confirm: confirmDialog,
  askText: textDialog,
  storage: window.localStorage,
  onChange: () => { if (state.nav === "chat") { renderSidebar(); renderTopbar(); renderComposer(); } },
  afterThreadUpdate: (force) => { if (state.nav === "chat") scrollToLatest(force); },
  setPrompt: (text, { focus } = {}) => {
    const input = element("promptInput");
    input.value = text;
    renderComposer();
    if (focus) input.focus();
  },
});
quickChat.mountThread(element("chatThread"));

/* ------------------------------------------------------------------ */
/* events                                                             */
/* ------------------------------------------------------------------ */

async function submitComposer() {
  if (state.nav === "chat") {
    const input = element("promptInput");
    const text = input.value;
    if (!quickChat.canSend(text)) return;
    state.autoFollow = true;
    const accepted = await quickChat.send(text);
    if (accepted) { input.value = ""; renderComposer(); scrollToLatest(true); }
    return;
  }
  state.autoFollow = true;
  await sendRemotePrompt();
}

function wireEvents() {
  element("healthButton").addEventListener("click", checkCloud);
  baseUrlInput.addEventListener("change", () => { logout(); void checkCloud(); });
  element("loginForm").addEventListener("submit", login);
  // Credentials must never reach the address bar: block native submission whatever else happens.
  element("loginForm").addEventListener("submit", (event) => event.preventDefault(), true);
  element("logoutButton").addEventListener("click", logout);
  element("openConsoleButton").addEventListener("click", () => openExternal(consoleUrl(serverOrigin())));
  element("openBillingButton").addEventListener("click", () => openExternal(consoleUrl(serverOrigin())));
  element("organization").addEventListener("change", () => void selectOrganization());
  element("refreshPolicyButton").addEventListener("click", () => void loadPolicy());
  element("refreshDevicesButton").addEventListener("click", () => void loadDevices());
  element("clearLogButton").addEventListener("click", () => { logElement.innerHTML = ""; });
  element("copyReportButton").addEventListener("click", async () => {
    await navigator.clipboard.writeText(report());
    toast("诊断报告已复制");
  });
  element("notificationButton").addEventListener("click", async () => {
    await notifications.requestPermission();
    renderNotificationPermission();
  });

  for (const button of document.querySelectorAll("[data-nav]")) button.addEventListener("click", () => {
    const nav = button.dataset.nav;
    if (nav === state.nav && !isCompact()) { setSidebar(shell.dataset.sidebar !== "open"); return; }
    if (isCompact() && nav === state.nav) { setSidebar(shell.dataset.sidebar !== "open"); return; }
    setNav(nav);
    if (isCompact() && (nav === "remote" || nav === "chat")) setSidebar(true);
  });
  for (const button of document.querySelectorAll("[data-toggle-sidebar]")) button.addEventListener("click", () => setSidebar(shell.dataset.sidebar !== "open"));
  sidebarFlyout = createSidebarFlyout({
    shell, rail: document.querySelector(".rail"), sidebar: element("sidebar"),
    isActive: () => state.token && !isCompact() && shell.dataset.sidebar === "closed",
    onPreview: previewSidebar,
  });
  updateFoldButton();
  MOBILE_QUERY.addEventListener("change", updateFoldButton);
  const resizer = createSidebarResizer({
    handle: element("sidebarResizer"), root: shell, storage: window.localStorage,
    getRailWidth: () => element("sidebarResizer").parentElement.getBoundingClientRect().left,
    isEnabled: () => !isCompact() && shell.dataset.sidebar === "open",
  });
  // The usable maximum depends on the window, so re-clamp when it changes.
  window.addEventListener("resize", () => resizer.apply(resizer.width()));
  element("backdrop").addEventListener("click", () => setSidebar(false));
  element("panelToggle").addEventListener("click", () => setPanel(shell.dataset.panel !== "open"));
  element("panelClose").addEventListener("click", () => setPanel(false));
  for (const tab of document.querySelectorAll("[data-panel-tab]")) tab.addEventListener("click", () => { state.panelTab = tab.dataset.panelTab; renderPanel(); });
  element("themeToggle").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
  for (const button of document.querySelectorAll("[data-theme-choice]")) button.addEventListener("click", () => applyTheme(button.dataset.themeChoice));
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (themePreference() === "system") applyTheme("system"); });
  MOBILE_QUERY.addEventListener("change", () => setSidebar(!MOBILE_QUERY.matches));
  element("accountButton").addEventListener("click", (event) => { event.stopPropagation(); toggleAccountMenu(); });
  element("devicePill").addEventListener("click", (event) => { event.stopPropagation(); toggleDevicePopover(); });
  document.addEventListener("click", (event) => { if (!event.target.closest?.(".popover") && !event.target.closest?.(".conv-more") && !event.target.closest?.(".composer-plus")) closePopovers(); });
  element("conversationMenu").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...element("conversationMenu").querySelectorAll("button")];
    const next = items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  });
  element("sidebarChat").addEventListener("scroll", closePopovers, { passive: true });

  element("sidebarSearchToggle").addEventListener("click", () => {
    const box = element("sidebarSearch");
    box.classList.toggle("hidden");
    if (!box.classList.contains("hidden")) element("sidebarSearchInput").focus();
    else { element("sidebarSearchInput").value = ""; state.sidebarFilter = ""; renderSidebar(); }
  });
  element("sidebarSearchInput").addEventListener("input", (event) => { state.sidebarFilter = event.target.value; renderSidebar(); });
  element("newChatButton").addEventListener("click", () => {
    quickChat.newConversation();
    element("promptInput").focus();
    afterSidebarPick();
  });

  element("conversationScroll").addEventListener("scroll", () => {
    state.autoFollow = nearBottom();
    element("jumpLatest").classList.toggle("hidden", state.autoFollow);
  }, { passive: true });
  element("jumpLatest").addEventListener("click", () => { state.autoFollow = true; scrollToLatest(true); });

  // Composer: Markdown-aware editor, three dropdowns and the selection toolbar (shared by chat and tasks).
  element("promptInput").addEventListener("input", () => { renderRemoteBrowserLight(); });
  element("sendPromptButton").addEventListener("click", () => void submitComposer());
  element("stopButton").addEventListener("click", () => {
    if (state.nav === "chat") void quickChat.stop();
    else if (state.activeRunId) void abortRemoteRun();
  });
  element("modelSelect").addEventListener("change", (event) => quickChat.setModel(Number(event.target.value)));
  element("effortSelect").addEventListener("change", (event) => {
    if (state.nav === "chat") quickChat.setEffort(event.target.value);
    else { state.remoteEffort = event.target.value; renderComposer(); }
  });
  element("accessSelect").addEventListener("change", (event) => void changeAccessMode(event.target.value));
  element("contextButton").addEventListener("click", (event) => {
    event.stopPropagation();
    if (document.getElementById("contextPopover")) closeContextPopover(); else openContextPopover(element("contextButton"));
  });
  element("composerPlusButton").addEventListener("click", (event) => { event.stopPropagation(); openComposerPlusMenu(); });
  element("composerFileInput").addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    void addTextFiles(files);
  });
  element("renameButton").addEventListener("click", () => void quickChat.rename(quickChat.state.selectedId));
  element("deleteButton").addEventListener("click", () => void quickChat.remove(quickChat.state.selectedId));

  element("createSessionForm").addEventListener("submit", (event) => void createRemoteSession(event));
  element("sessionTitleInput").addEventListener("input", renderRemoteBrowser);
  element("cancelCreateSessionButton").addEventListener("click", () => { if (!state.sessionCreationAttempt) element("sessionTitleInput").value = ""; closeModal(); });
  element("renewControlSessionButton").addEventListener("click", () => void renewSelectedControlSession());
  element("modalLayer").addEventListener("mousedown", (event) => { if (event.target === element("modalLayer")) { activeModal?.onDismiss?.(); closeModal(); } });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (activeModal) { activeModal.onDismiss?.(); closeModal(); }
      closePopovers();
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && state.token) {
      event.preventDefault();
      if (isCompact()) setSidebar(true);
      element("sidebarSearch").classList.remove("hidden");
      element("sidebarSearchInput").focus();
    }
  });

  for (const button of document.querySelectorAll("[data-login-mode]")) {
    button.addEventListener("click", () => {
      state.loginMode = button.dataset.loginMode;
      renderLoginMode();
      element(state.loginMode === "sms" ? "phone" : "identity").focus();
    });
  }
  element("sendCodeButton").addEventListener("click", () => void sendSmsCode());
  element("smsCode").addEventListener("input", (event) => { event.target.value = event.target.value.replace(/\D/g, "").slice(0, 6); setLoginTip(""); });
  for (const id of ["phone", "identity", "password"]) element(id).addEventListener("input", () => setLoginTip(""));
  window.setInterval(() => {
    if (state.token && element("autoRefresh").checked && (!document.hidden || state.selectedSessionId)) void loadDevices();
    if (state.controlSession) renderRemoteBrowser();
  }, 10_000);
}

/** Typing must stay cheap: only the controls that depend on the draft are updated. */
function renderRemoteBrowserLight() {
  renderComposer();
  if (state.nav === "remote") {
    const operations = advertisedOperations();
    const hasContent = Boolean(element("promptInput").value.trim()) || state.attachments.length > 0;
    element("sendPromptButton").disabled = remoteMutationsUnsafe() || !state.selectedSessionId || !hasContent || !operations.includes("session.prompt");
  }
}

renderPolicy();
renderReadiness();
renderNotificationPermission();
installViewportTracking();
renderThemeControls();
renderLoginMode();
renderSendCodeButton();
wireEvents();
log("info", "JuggleWork Web 已启动；密码和验证码不会被保存");
void checkCloud();
void restoreSession();
