import { h, clear, icon } from "./dom-utils.js";
import { createMessageNode, domKey, patchStreamingMessage, appendAssistantFooter } from "./message-view.js";
import {
  ACTIVE_RUN_STATUSES,
  applyChatEvent,
  createSendAttempts,
  describeChatError,
  plainTitle,
  lastAssistantMessage,
  lastUserMessage,
  messageText,
  utf8Length,
  visibleMessages,
} from "./chat-state.js";
import { followChatRun } from "./quick-chat-stream.js";

const MODEL_STORAGE_KEY = "jugglework.web.chat-model.v1";
const EFFORT_STORAGE_KEY = "jugglework.web.chat-effort.v1";
const EFFORT_LABELS = { none: "无", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最大", ultra: "极致" };

export function effortLabel(value) {
  const key = String(value || "").toLowerCase();
  return EFFORT_LABELS[key] || (key ? key.charAt(0).toUpperCase() + key.slice(1) : "默认");
}
const SUGGESTIONS = ["帮我梳理今天的工作重点", "把这段内容改写得更简洁", "解释一下这段代码的作用", "写一封得体的跟进邮件"];
const MAX_FOLLOW_ROUNDS = 6;

function normalizeMessage(message) {
  return { ...message, parts: Array.isArray(message?.parts) ? message.parts : [] };
}

function readStoredEfforts(storage) {
  try {
    const value = JSON.parse(storage?.getItem(EFFORT_STORAGE_KEY) || "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function readStoredModel(storage) {
  try {
    const value = JSON.parse(storage?.getItem(MODEL_STORAGE_KEY) || "null");
    return value && typeof value.providerId === "string" && typeof value.modelId === "string" ? value : null;
  } catch { return null; }
}

/**
 * Cloud quick chat (/v1/chat/*): private multi-turn AI conversations that need no Desktop.
 * All DOM access goes through the containers handed to render*(); network and UI helpers are injected.
 */
export function createQuickChat(deps) {
  const { request, streamUrl, streamHeaders, toast, log, confirm, askText, onChange, afterThreadUpdate, setPrompt, storage = null, createKey = () => crypto.randomUUID() } = deps;
  const attempts = createSendAttempts(createKey);
  const state = {
    status: "idle", // idle | loading | ready | disabled | error
    error: "",
    config: null,
    models: [],
    modelIndex: -1,
    conversations: [],
    nextCursor: "",
    loadingMore: false,
    selectedId: null,
    conversation: null,
    messages: [],
    loadingMessages: false,
    runId: null,
    running: false,
    sending: false,
    stopping: false,
    errors: new Map(),
    abort: null,
    generation: 0,
    efforts: readStoredEfforts(storage), // `${providerId}/${modelId}` -> chosen variant
    webSearch: false, // per-message choice: applies to the next send only
  };
  const dirty = new Set();
  let frame = 0;
  let threadRoot = null;

  const emit = () => onChange?.();

  function nextSequence() {
    return state.messages.reduce((max, message) => Math.max(max, message.sequence ?? 0), 0) + 1;
  }

  function currentModel() {
    return state.models[state.modelIndex] || null;
  }

  function pickModel(providerId, modelId) {
    const index = state.models.findIndex((model) => model.providerId === providerId && model.modelId === modelId);
    if (index >= 0) state.modelIndex = index;
  }

  function chooseDefaultModel() {
    const stored = readStoredModel(storage);
    state.modelIndex = -1;
    if (stored) pickModel(stored.providerId, stored.modelId);
    if (state.modelIndex < 0 && state.config) pickModel(state.config.defaultProviderId, state.config.defaultModelId);
    if (state.modelIndex < 0 && state.models.length) state.modelIndex = 0;
  }

  function effortKey(model) {
    return model ? `${model.providerId}/${model.modelId}` : "";
  }

  function effortOptions() {
    const variants = currentModel()?.variants;
    return Array.isArray(variants) ? variants.filter((value) => typeof value === "string" && value) : [];
  }

  /** The chosen level for the current model, or "" when the model has none or the choice is stale. */
  function currentEffort() {
    const options = effortOptions();
    if (!options.length) return "";
    const chosen = state.efforts[effortKey(currentModel())];
    return options.includes(chosen) ? chosen : "";
  }

  /** True when this organization has web search on and the server accepts it. */
  function webSearchAvailable() {
    return state.config?.webSearch?.available === true;
  }

  /** The toggle is off unless search is available, so a stale "on" can never reach the server. */
  function webSearchOn() {
    return state.webSearch && webSearchAvailable();
  }

  function setWebSearch(value) {
    state.webSearch = Boolean(value) && webSearchAvailable();
    emit();
  }

  function setEffort(value) {
    const model = currentModel();
    if (!model) return;
    const key = effortKey(model);
    if (value && effortOptions().includes(value)) state.efforts[key] = value;
    else delete state.efforts[key];
    try { storage?.setItem(EFFORT_STORAGE_KEY, JSON.stringify(state.efforts)); } catch { /* preference only */ }
    emit();
  }

  function rememberConversation(view) {
    if (!view?.id) return;
    const index = state.conversations.findIndex((item) => item.id === view.id);
    if (index >= 0) state.conversations.splice(index, 1);
    state.conversations.unshift(view);
  }

  async function loadAllMessages(conversationId) {
    const items = [];
    let after = 0;
    for (let page = 0; page < 50; page += 1) {
      const result = await request(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/messages?after=${after}&limit=100`);
      for (const message of result?.items || []) items.push(normalizeMessage(message));
      const next = Number(result?.nextCursor) || 0;
      if (!next || next <= after) break;
      after = next;
    }
    return items;
  }

  async function bootstrap() {
    if (state.status === "loading") return;
    state.status = "loading";
    state.error = "";
    emit();
    try {
      const config = await request("/v1/chat/config");
      state.config = config;
      if (config?.enabled !== true) { state.status = "disabled"; return; }
      const [models, list] = await Promise.all([request("/v1/chat/models"), request("/v1/chat/conversations?limit=50")]);
      state.models = Array.isArray(models?.items) ? models.items : [];
      state.conversations = Array.isArray(list?.items) ? list.items : [];
      state.nextCursor = typeof list?.nextCursor === "string" ? list.nextCursor : "";
      chooseDefaultModel();
      state.status = "ready";
    } catch (error) {
      state.status = "error";
      state.error = describeChatError(error);
      log("error", "快速对话初始化失败", { message: error?.message });
    } finally {
      emit();
      renderThread();
    }
  }

  function reset() {
    state.generation += 1;
    state.abort?.abort();
    Object.assign(state, {
      status: "idle", error: "", config: null, models: [], modelIndex: -1, conversations: [], nextCursor: "",
      loadingMore: false, selectedId: null, conversation: null, messages: [], loadingMessages: false, runId: null,
      running: false, sending: false, stopping: false, abort: null, webSearch: false,
    });
    state.errors.clear();
    attempts.settle();
    emit();
    renderThread();
  }

  async function loadMore() {
    if (!state.nextCursor || state.loadingMore) return;
    state.loadingMore = true;
    emit();
    try {
      const list = await request(`/v1/chat/conversations?limit=50&cursor=${encodeURIComponent(state.nextCursor)}`);
      const known = new Set(state.conversations.map((item) => item.id));
      for (const item of list?.items || []) if (!known.has(item.id)) state.conversations.push(item);
      state.nextCursor = typeof list?.nextCursor === "string" ? list.nextCursor : "";
    } catch (error) {
      toast(describeChatError(error));
    } finally {
      state.loadingMore = false;
      emit();
    }
  }

  function stopFollowing() {
    state.abort?.abort();
    state.abort = null;
  }

  async function select(conversationId, { force = false } = {}) {
    if (!conversationId) return;
    if (state.selectedId === conversationId && !force) return;
    stopFollowing();
    const generation = ++state.generation;
    Object.assign(state, { selectedId: conversationId, conversation: null, messages: [], runId: null, running: false, stopping: false, loadingMessages: true });
    emit();
    renderThread({ force: true });
    try {
      const [conversation, messages] = await Promise.all([
        request(`/v1/chat/conversations/${encodeURIComponent(conversationId)}`),
        loadAllMessages(conversationId),
      ]);
      if (generation !== state.generation) return;
      state.conversation = conversation;
      state.messages = messages;
      pickModel(conversation.defaultProviderId, conversation.defaultModelId);
      rememberConversation(conversation);
      state.loadingMessages = false;
      emit();
      renderThread({ force: true });
      if (conversation.activeRunId) await resume(conversation.activeRunId, generation);
    } catch (error) {
      if (generation !== state.generation) return;
      state.loadingMessages = false;
      if (error?.status === 404) {
        state.conversations = state.conversations.filter((item) => item.id !== conversationId);
        state.selectedId = null;
        toast(describeChatError(error));
      } else toast(describeChatError(error));
      emit();
      renderThread();
    }
  }

  function replaceAssistant(assistant) {
    if (!assistant?.id) return;
    const normalized = normalizeMessage(assistant);
    const index = state.messages.findIndex((message) => message.id === normalized.id);
    if (index >= 0) state.messages[index] = { ...state.messages[index], ...normalized };
    else state.messages.push(normalized);
  }

  async function resume(runId, generation) {
    const run = await request(`/v1/chat/runs/${encodeURIComponent(runId)}`);
    if (generation !== state.generation) return;
    replaceAssistant(run.assistant);
    renderThread();
    if (ACTIVE_RUN_STATUSES.has(run.status)) await follow(run, generation);
    else await finalize(run, generation);
  }

  async function follow(initialRun, generation) {
    const controller = new AbortController();
    state.abort = controller;
    state.runId = initialRun.id;
    state.running = true;
    emit();
    let cursor = Number(initialRun.lastEventSequence) || 0;
    try {
      for (let round = 0; round < MAX_FOLLOW_ROUNDS; round += 1) {
        const result = await followChatRun({
          url: streamUrl(initialRun.id),
          headers: streamHeaders,
          after: cursor,
          signal: controller.signal,
          onEvent: (envelope) => handleEvent(envelope, generation),
        });
        if (generation !== state.generation || result.outcome === "aborted") return;
        const run = await request(`/v1/chat/runs/${encodeURIComponent(initialRun.id)}`);
        if (generation !== state.generation) return;
        if (!ACTIVE_RUN_STATUSES.has(run.status)) { await finalize(run, generation); return; }
        // Stream closed early or the cursor expired: take the atomic run snapshot and keep following.
        replaceAssistant(run.assistant);
        cursor = Number(run.lastEventSequence) || 0;
        renderThread();
      }
      toast("连接多次中断，请刷新对话查看最新内容");
    } catch (error) {
      if (generation !== state.generation) return;
      log("error", "对话事件流失败", { message: error?.message });
      try {
        const run = await request(`/v1/chat/runs/${encodeURIComponent(initialRun.id)}`);
        if (generation === state.generation && !ACTIVE_RUN_STATUSES.has(run.status)) { await finalize(run, generation); return; }
      } catch { /* fall through to the toast */ }
      toast(describeChatError(error));
    } finally {
      if (generation === state.generation) {
        state.running = false;
        state.stopping = false;
        state.abort = null;
        emit();
      }
    }
  }

  function handleEvent(envelope, generation) {
    if (generation !== state.generation) return;
    const result = applyChatEvent(state.messages, envelope);
    state.messages = result.messages;
    const messageId = envelope?.data?.messageId;
    if (messageId) markDirty(messageId);
    else renderThread();
  }

  async function finalize(run, generation) {
    if (generation !== state.generation) return;
    if (run.status === "failed" && run.assistantMessageId) {
      state.errors.set(run.assistantMessageId, run.errorMessage || "生成失败，请重试。");
    }
    try {
      state.messages = await loadAllMessages(run.conversationId);
      if (generation !== state.generation) return;
    } catch { replaceAssistant(run.assistant); }
    state.running = false;
    state.runId = null;
    state.stopping = false;
    renderThread();
    await refreshConversation(run.conversationId, generation);
    emit();
  }

  async function refreshConversation(conversationId, generation = state.generation) {
    try {
      const conversation = await request(`/v1/chat/conversations/${encodeURIComponent(conversationId)}`);
      if (generation === state.generation && state.selectedId === conversationId) state.conversation = conversation;
      rememberConversation(conversation);
      emit();
    } catch { /* title refresh is best effort */ }
  }

  function markDirty(messageId) {
    dirty.add(messageId);
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      const ids = [...dirty];
      dirty.clear();
      for (const id of ids) patchMessage(id);
      afterThreadUpdate?.(false);
    });
  }

  function patchMessage(messageId) {
    if (!threadRoot) return;
    const message = state.messages.find((item) => item.id === messageId);
    if (!message) return;
    const prior = threadRoot.querySelector(`[data-message-id="${CSS.escape(domKey(messageId))}"]`);
    if (!prior) { renderThread(); return; }
    // While text streams in, patch the markdown in place so finished blocks keep their DOM. The footer only
    // needs rebuilding when the status changed (streaming -> completed/partial/failed).
    if (message.role === "assistant" && prior.dataset.status === message.status && patchStreamingMessage(prior, message)) return;
    if (message.role === "assistant" && patchStreamingMessage(prior, message)) {
      prior.dataset.status = message.status;
      appendAssistantFooter(prior, message, footerOptions(message));
      return;
    }
    const next = buildMessage(message);
    next.dataset.status = message.status;
    prior.replaceWith(next);
  }

  function footerOptions(message) {
    const last = lastAssistantMessage(state.messages);
    return {
      errorText: state.errors.get(message.id),
      onRegenerate: last && last.id === message.id && !state.running && !state.sending ? () => void regenerate() : null,
    };
  }

  function buildMessage(message) {
    const node = createMessageNode(message, footerOptions(message));
    node.dataset.status = message.status;
    return node;
  }

  async function admit(conversationId, body, keyScope, keyValue) {
    // Read once so the request id and the request body agree, even if the toggle changes mid-flight.
    const search = webSearchOn();
    const attempt = attempts.begin(keyScope, `${keyValue}\u0000${search ? "search" : ""}`);
    const model = currentModel();
    return request(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/runs`, {
      method: "POST",
      timeout: 20_000,
      body: { clientRequestId: attempt.clientRequestId, providerId: model?.providerId || "", modelId: model?.modelId || "", ...(currentEffort() ? { reasoningEffort: currentEffort() } : {}), ...(search ? { webSearch: true } : {}), ...body },
    });
  }

  function settleOnDefinitiveRejection(error) {
    if (Number.isSafeInteger(error?.status) && error.status >= 400 && error.status < 500 && error.code !== "idempotency_conflict") attempts.settle();
  }

  async function send(text) {
    const value = String(text ?? "").trim();
    if (!canSend(value)) return false;
    state.sending = true;
    emit();
    try {
      let conversationId = state.selectedId;
      if (!conversationId) {
        const model = currentModel();
        const created = await request("/v1/chat/conversations", { method: "POST", body: { title: "新对话", providerId: model?.providerId || "", modelId: model?.modelId || "" } });
        stopFollowing();
        state.generation += 1;
        Object.assign(state, { selectedId: created.id, conversation: created, messages: [], runId: null, running: false });
        rememberConversation(created);
        conversationId = created.id;
      }
      const generation = state.generation;
      let response;
      try {
        response = await admit(conversationId, { operation: "send", parts: [{ type: "text", text: value }] }, conversationId, `${currentModel()?.modelId || ""}\u0000${currentEffort()}\u0000${value}`);
      } catch (error) {
        settleOnDefinitiveRejection(error);
        if (error?.code === "run_active") void select(conversationId, { force: true });
        throw error;
      }
      attempts.settle();
      state.webSearch = false;
      if (generation !== state.generation) return true;
      if (response.replayed) state.messages = await loadAllMessages(conversationId);
      else {
        state.messages.push({ id: response.userMessageId, conversationId, role: "user", parts: [{ type: "text", text: value }], status: "completed", sequence: nextSequence(), current: true });
      }
      replaceAssistant(response.assistant);
      if (state.conversation) state.conversation = { ...state.conversation, activeRunId: response.id };
      renderThread({ force: true });
      void refreshConversation(conversationId, generation);
      state.sending = false;
      if (ACTIVE_RUN_STATUSES.has(response.status)) void follow(response, generation);
      else void finalize(response, generation);
      return true;
    } catch (error) {
      toast(describeChatError(error));
      log("error", "发送对话消息失败", { code: error?.code, message: error?.message });
      return false;
    } finally {
      state.sending = false;
      emit();
    }
  }

  async function regenerate() {
    const user = lastUserMessage(state.messages);
    const conversationId = state.selectedId;
    if (!user || !conversationId || state.running || state.sending) return;
    state.sending = true;
    emit();
    try {
      const generation = state.generation;
      let response;
      try {
        response = await admit(conversationId, { operation: "regenerate", userMessageId: user.id }, `${conversationId}:regenerate`, `${currentModel()?.modelId || ""}\u0000${currentEffort()}\u0000${user.id}`);
      } catch (error) {
        settleOnDefinitiveRejection(error);
        throw error;
      }
      attempts.settle();
      if (generation !== state.generation) return;
      state.messages = state.messages.filter((message) => !(message.role === "assistant" && (message.sequence ?? 0) > (user.sequence ?? 0)));
      replaceAssistant(response.assistant);
      renderThread({ force: true });
      state.sending = false;
      if (ACTIVE_RUN_STATUSES.has(response.status)) void follow(response, generation);
      else void finalize(response, generation);
    } catch (error) {
      toast(describeChatError(error));
    } finally {
      state.sending = false;
      emit();
    }
  }

  async function stop() {
    if (!state.runId || state.stopping) return;
    state.stopping = true;
    emit();
    try {
      await request(`/v1/chat/runs/${encodeURIComponent(state.runId)}/cancel`, { method: "POST", body: {} });
    } catch (error) {
      state.stopping = false;
      toast(describeChatError(error));
      emit();
    }
  }

  function newConversation() {
    stopFollowing();
    state.generation += 1;
    Object.assign(state, { selectedId: null, conversation: null, messages: [], runId: null, running: false, sending: false, stopping: false, loadingMessages: false });
    attempts.settle();
    emit();
    renderThread({ force: true });
  }

  function findConversation(conversationId) {
    if (state.conversation?.id === conversationId) return state.conversation;
    return state.conversations.find((item) => item.id === conversationId) || null;
  }

  /** Renames any conversation (the open one by default). Uses the cached revision and refreshes on conflict. */
  async function rename(conversationId = state.selectedId) {
    const conversation = findConversation(conversationId);
    if (!conversation) return;
    const title = await askText({ title: "重命名对话", value: conversation.title || "" });
    if (title === null || !title.trim() || title.trim() === conversation.title) return;
    if ([...title.trim()].length > 120) { toast("标题最长 120 个字符"); return; }
    try {
      const updated = await request(`/v1/chat/conversations/${encodeURIComponent(conversation.id)}`, { method: "PATCH", body: { title: title.trim(), expectedRevision: conversation.revision } });
      if (state.selectedId === updated.id) state.conversation = updated;
      rememberConversation(updated);
    } catch (error) {
      toast(describeChatError(error));
      if (error?.code === "revision_conflict") await refreshConversation(conversation.id);
    }
    emit();
  }

  /** Deletes any conversation (the open one by default). Leaves the open one untouched when another row is deleted. */
  async function remove(conversationId = state.selectedId) {
    const conversation = findConversation(conversationId);
    if (!conversation) return;
    const ok = await confirm({ title: "删除对话", body: `“${conversation.title || "新对话"}”及其全部消息将被永久删除，且无法恢复。`, action: "删除" });
    if (!ok) return;
    try {
      await request(`/v1/chat/conversations/${encodeURIComponent(conversation.id)}`, { method: "DELETE" });
    } catch (error) {
      if (error?.status !== 404) { toast(describeChatError(error)); return; } // already gone elsewhere: just drop it
    }
    state.conversations = state.conversations.filter((item) => item.id !== conversation.id);
    if (state.selectedId === conversation.id) newConversation();
    else emit();
  }

  function limit() { return Number(state.config?.limits?.maxInputBytes) || 0; }
  function isRunning() { return state.running || state.sending; }
  function canSend(text = "") {
    if (state.status !== "ready" || state.running || state.sending || state.loadingMessages) return false;
    const value = String(text).trim();
    if (!value || !currentModel()) return false;
    const max = limit();
    return !(max && utf8Length(value) > max);
  }

  function setModel(index) {
    if (!Number.isInteger(index) || !state.models[index]) return;
    state.modelIndex = index;
    const model = state.models[index];
    try { storage?.setItem(MODEL_STORAGE_KEY, JSON.stringify({ providerId: model.providerId, modelId: model.modelId })); } catch { /* preference only */ }
    emit();
  }

  /** Reasoning-effort dropdown. Hidden for models that publish no levels. */
  function renderEffortSelect(select) {
    const options = effortOptions();
    const signature = `${state.status}|${state.modelIndex}|${options.join(",")}|${currentEffort()}|${state.running || state.sending}`;
    select.classList.toggle("hidden", !options.length);
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    select.setOptions(
      [{ value: "", label: "默认", short: "默认" }, ...options.map((value) => ({ value, label: effortLabel(value), short: effortLabel(value) }))],
      currentEffort(),
    );
    select.disabled = state.running || state.sending;
  }

  /** Model dropdown with provider groups and a search box, like desktop's ModelSelect. */
  function renderModelSelect(select) {
    const signature = `${state.status}|${state.modelIndex}|${state.models.length}|${state.running || state.sending}`;
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    if (!state.models.length) {
      select.dataset.placeholder = state.status === "ready" ? "无可用模型" : "加载中…";
      select.setOptions([], "");
      select.disabled = true;
      return;
    }
    // Rows are grouped by provider (desktop's CommandGroup) and show the provider name under the model name.
    const providerLabel = (model) => model.providerName || model.providerId;
    const ordered = state.models.map((model, index) => ({ model, index }))
      .sort((a, b) => providerLabel(a.model).localeCompare(providerLabel(b.model), "zh")
        || (a.model.modelName || a.model.modelId).localeCompare(b.model.modelName || b.model.modelId, "zh"));
    select.setOptions(
      ordered.map(({ model, index }) => ({
        value: String(index),
        label: model.modelName || model.modelId,
        description: model.providerName || model.providerId,
        group: providerLabel(model),
      })),
      String(state.modelIndex),
    );
    select.disabled = state.running || state.sending;
  }

  function topbar() {
    const model = currentModel();
    return {
      title: plainTitle(state.conversation?.title) || (state.selectedId ? "对话" : "新对话"),
      meta: model ? `${model.providerName ? `${model.providerName} · ` : ""}${model.modelName || model.modelId}` : "AI 对话",
      busy: state.running || state.sending,
      hasConversation: Boolean(state.conversation),
    };
  }

  function renderSidebar(container, filter = "", { onPick, onMenu } = {}) {
    clear(container);
    if (state.status === "loading" || state.status === "idle") { container.append(h("div", { class: "tree-empty browser-loading", text: "正在读取对话…" })); return; }
    if (state.status === "disabled") { container.append(h("div", { class: "tree-empty", text: "快速对话在当前服务器上未启用" })); return; }
    if (state.status === "error") {
      container.append(h("div", { class: "tree-empty" }, h("div", { text: state.error }), h("button", { class: "ghost", type: "button", onClick: () => void bootstrap() }, "重试")));
      return;
    }
    const needle = filter.trim().toLowerCase();
    const items = needle ? state.conversations.filter((item) => (item.title || "").toLowerCase().includes(needle)) : state.conversations;
    if (!items.length && needle) container.append(h("div", { class: "tree-empty", text: "没有匹配的对话" }));
    // One flat "最近" list, newest first, like the history under the desktop's quick chat.
    for (const group of items.length ? [{ label: "最近", items }] : []) {
      container.append(h("div", { class: "tree-group-label", text: group.label }));
      for (const item of group.items) {
        const busy = (item.id === state.selectedId && state.running) || (item.activeRunId && item.id !== state.selectedId);
        const row = h("div", { class: `conv-item ${item.id === state.selectedId ? "selected" : ""}`, dataset: { conversationId: item.id } });
        const open = h("button", { type: "button", class: "conv-row", title: plainTitle(item.title) || "新对话" },
          h("span", { class: "name", text: plainTitle(item.title) || "新对话" }),
          busy ? h("span", { class: "row-trail" }, h("span", { class: "spinner", "aria-label": "正在生成" })) : null);
        open.addEventListener("click", () => { void select(item.id); onPick?.(item); });
        const more = h("button", { type: "button", class: "conv-more", "aria-label": `${item.title || "新对话"} 的更多操作`, "data-tip": "更多操作", "aria-haspopup": "menu" }, icon("more"));
        more.addEventListener("click", (event) => { event.stopPropagation(); onMenu?.(item, more); });
        row.append(open, more);
        container.append(row);
      }
    }
    if (state.nextCursor && !needle) {
      container.append(h("button", { type: "button", class: "ghost load-more", disabled: state.loadingMore, onClick: () => void loadMore() }, state.loadingMore ? "加载中…" : "加载更多"));
    }
  }

  function renderThread({ force = false } = {}, root = threadRoot) {
    if (root) threadRoot = root;
    if (!threadRoot) return;
    clear(threadRoot);
    if (state.status === "disabled") {
      threadRoot.append(h("div", { class: "welcome" }, h("h2", { text: "快速对话未启用" }), h("p", { text: "当前服务器没有开启 AI 快速对话。你仍然可以连接 Desktop 远程控制。" })));
      return;
    }
    if (state.status === "error") {
      threadRoot.append(h("div", { class: "welcome" }, h("h2", { text: "无法加载快速对话" }), h("p", { text: state.error })));
      return;
    }
    if (state.loadingMessages) { threadRoot.append(h("div", { class: "welcome browser-loading" }, h("p", { text: "正在读取对话…" }))); return; }
    const messages = visibleMessages(state.messages);
    if (!messages.length) {
      const suggestions = h("div", { class: "suggestions" });
      for (const text of SUGGESTIONS) suggestions.append(h("button", { type: "button", onClick: () => setPrompt?.(text, { focus: true }) }, text));
      threadRoot.append(h("div", { class: "welcome" },
        h("img", { src: "/assets/logo.png", alt: "", width: 64, height: 64 }),
        h("h2", { text: "有什么可以帮你？" }),
        h("p", { text: state.models.length ? "直接与 AI 对话，无需在线的 Desktop。对话仅你本人可见。" : "当前组织没有可用的模型，请联系管理员在 Cloud 中启用。" }),
        suggestions));
    } else {
      for (const message of messages) threadRoot.append(buildMessage(message));
    }
    afterThreadUpdate?.(force);
  }

  return {
    state,
    bootstrap, reset, select, newConversation, send, stop, regenerate, rename, remove, setModel, setEffort, loadMore,
    webSearchAvailable, webSearchOn, setWebSearch,
    renderSidebar, renderThread, renderModelSelect, renderEffortSelect, effortOptions, currentEffort, currentModel, topbar, canSend, isRunning, limit,
    hasText: () => messageText(lastAssistantMessage(state.messages)).length > 0,
    mountThread(root) { threadRoot = root; },
  };
}
