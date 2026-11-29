import assert from "node:assert/strict";
import { test } from "node:test";

import { createWebControllerServer } from "../server.mjs";

test("serves the diagnostic page with restrictive browser headers", async (context) => {
  const server = createWebControllerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const address = server.address();
  assert.equal(typeof address, "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
  const page = await response.text();
  assert.match(page, /连接你的 Desktop/);
  assert.match(page, /id="loginView"/);
  assert.match(page, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(page, /viewport-fit=cover/);
  assert.match(page, /data-login-mode="sms"/);
  assert.match(page, /id="sendCodeButton"/);
  assert.match(page, /id="smsCode"[^>]*autocomplete="one-time-code"/);
  assert.match(page, /class="[^"]*hidden[^"]*" id="appShell"/);
  // desktop-aligned shell: rail, sidebar, inset stage, side panel
  assert.match(page, /<nav class="rail"/);
  assert.match(page, /id="sidebar"/);
  assert.match(page, /class="stage"/);
  assert.match(page, /id="sidePanel"/);
  assert.match(page, /data-nav="chat"/);
  assert.match(page, /data-nav="remote"[^>]*aria-label="远程工作区"/);
  // settings is reached from the avatar menu; there is no standalone settings icon in the rail
  assert.doesNotMatch(page, /<button[^>]*class="rail-btn[^"]*"[^>]*data-nav="settings"/);
  assert.match(page, /id="sidebarSettings"/);
  assert.match(page, /data-settings-section="general"/);
  // the home icon opens AI chat; there is no logo or separate chat/devices icon in the rail
  assert.doesNotMatch(page, /class="rail-logo"/);
  assert.doesNotMatch(page, /data-nav="devices"/);
  assert.match(page, /<button class="rail-btn[^"]*" type="button" data-nav="chat"[^>]*><svg class="icon"><use href="#i-home"\/>/);
  assert.match(page, /<button class="rail-btn[^"]*" type="button" data-nav="remote"[^>]*><svg class="icon"><use href="#i-monitor"\/>/);
  assert.match(page, /id="newChatButton"/);
  assert.match(page, /id="sidebarResizer"[^>]*role="separator"/);
  assert.doesNotMatch(page, /sidebarCloudLabel|class="sidebar-foot"/);
  assert.match(page, /data-nav="chat" aria-label="首页"/);
  assert.match(page, /<h2 id="sidebarTitle">JuggleWork<\/h2>/);
  // pages
  assert.match(page, /id="devicesPage"/);
  assert.match(page, /id="settingsPage"/);
  assert.match(page, /id="conversationPage"/);
  assert.match(page, /id="workspaceList"/);
  assert.match(page, /id="conversationList"/);
  assert.match(page, /id="snapshot"/);
  assert.match(page, /id="chatThread"/);
  assert.match(page, /class="composer"/);
  assert.match(page, /id="composerPlusButton"/);
  assert.match(page, /id="composerFileInput"/);
  assert.match(page, /id="effortSelect"/);
  assert.match(page, /<div id="promptInput"[^>]*data-placeholder=/);
  assert.match(page, /id="modelSelect"/);
  // diagnostics and policy moved into settings, still present
  assert.match(page, /活动组织/);
  assert.match(page, /data-settings-section="server"/);
  assert.match(page, /id="baseUrl"/);
  assert.match(page, /data-settings-section="diagnostics"/);
  assert.match(page, /id="log"/);
  assert.match(page, /远程控制就绪度/);
  assert.match(page, /id="openConsoleButton"/);
  // title-only session creation contract is unchanged
  assert.match(page, /id="createSessionForm"/);
  assert.doesNotMatch(page, /id="sessionTitleInput"[^>]*maxlength=/);
  assert.match(page, /Maximum 120 Unicode code points/);
  assert.doesNotMatch(page, /id="createSessionForm"[\s\S]*name="prompt"/);
  // CSP forbids inline styles and scripts
  assert.doesNotMatch(page, /<style[\s>]/);
  assert.doesNotMatch(page, /\sstyle="/);
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)[^>]*>/);
});

test("exposes a local health endpoint and rejects unknown files", async (context) => {
  const server = createWebControllerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { status: "ready" });
  assert.equal((await fetch(`${base}/private.txt`)).status, 404);
});

test("serves the DOM-free remote control modules", async (context) => {
  const server = createWebControllerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const address = server.address();
  for (const asset of ["prompt-attachments.js", "sketch-canvas.js", "composer-status.js", "composer-controls.js", "sse.js", "remote-session-state.js", "remote-session-stream.js", "control-session-renewal.js", "remote-notifications.js", "remote-e2ee.js", "e2ee-negotiation.js", "remote-e2ee-envelope.js", "session-creation.js", "busy-session-state.js", "workspace-selection.js", "dom-utils.js", "markdown.js", "message-view.js", "chat-state.js", "web-search.js", "quick-chat-stream.js", "quick-chat.js", "text-attachments.js", "markdown-draft.js", "composer-editor.js", "composer-toolbar.js", "dropdown.js", "login-state.js", "session-store.js", "account-model.js", "tooltip.js", "sidebar-flyout.js", "sidebar-resize.js", "highlight.js", "viewport.js", "theme-init.js"]) {
    const response = await fetch(`http://127.0.0.1:${address.port}/${asset}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /javascript/);
  }
});
