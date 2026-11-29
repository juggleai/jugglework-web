import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyServerOrigin, loadWebConfig } from "./web-config.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.WEBCONTROLLER_HOST?.trim() || "127.0.0.1";
const requestedPort = Number(process.env.WEBCONTROLLER_PORT || 4177);
const port = Number.isSafeInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535
  ? requestedPort
  : 4177;

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/markdown-draft.js", ["markdown-draft.js", "text/javascript; charset=utf-8"]],
  ["/composer-editor.js", ["composer-editor.js", "text/javascript; charset=utf-8"]],
  ["/composer-status.js", ["composer-status.js", "text/javascript; charset=utf-8"]],
  ["/composer-controls.js", ["composer-controls.js", "text/javascript; charset=utf-8"]],
  ["/prompt-attachments.js", ["prompt-attachments.js", "text/javascript; charset=utf-8"]],
  ["/sketch-canvas.js", ["sketch-canvas.js", "text/javascript; charset=utf-8"]],
  ["/composer-toolbar.js", ["composer-toolbar.js", "text/javascript; charset=utf-8"]],
  ["/dropdown.js", ["dropdown.js", "text/javascript; charset=utf-8"]],
  ["/text-attachments.js", ["text-attachments.js", "text/javascript; charset=utf-8"]],
  ["/sse.js", ["sse.js", "text/javascript; charset=utf-8"]],
  ["/remote-session-state.js", ["remote-session-state.js", "text/javascript; charset=utf-8"]],
  ["/remote-session-stream.js", ["remote-session-stream.js", "text/javascript; charset=utf-8"]],
  ["/control-session-renewal.js", ["control-session-renewal.js", "text/javascript; charset=utf-8"]],
  ["/session-creation.js", ["session-creation.js", "text/javascript; charset=utf-8"]],
  ["/remote-notifications.js", ["remote-notifications.js", "text/javascript; charset=utf-8"]],
  ["/remote-e2ee.js", ["remote-e2ee.js", "text/javascript; charset=utf-8"]],
  ["/e2ee-negotiation.js", ["e2ee-negotiation.js", "text/javascript; charset=utf-8"]],
  ["/remote-e2ee-envelope.js", ["remote-e2ee-envelope.js", "text/javascript; charset=utf-8"]],
  ["/busy-session-state.js", ["busy-session-state.js", "text/javascript; charset=utf-8"]],
  ["/workspace-selection.js", ["workspace-selection.js", "text/javascript; charset=utf-8"]],
  ["/dom-utils.js", ["dom-utils.js", "text/javascript; charset=utf-8"]],
  ["/markdown.js", ["markdown.js", "text/javascript; charset=utf-8"]],
  ["/message-view.js", ["message-view.js", "text/javascript; charset=utf-8"]],
  ["/chat-state.js", ["chat-state.js", "text/javascript; charset=utf-8"]],
  ["/web-search.js", ["web-search.js", "text/javascript; charset=utf-8"]],
  ["/quick-chat-stream.js", ["quick-chat-stream.js", "text/javascript; charset=utf-8"]],
  ["/quick-chat.js", ["quick-chat.js", "text/javascript; charset=utf-8"]],
  ["/highlight.js", ["highlight.js", "text/javascript; charset=utf-8"]],
  ["/login-state.js", ["login-state.js", "text/javascript; charset=utf-8"]],
  ["/session-store.js", ["session-store.js", "text/javascript; charset=utf-8"]],
  ["/account-model.js", ["account-model.js", "text/javascript; charset=utf-8"]],
  ["/tooltip.js", ["tooltip.js", "text/javascript; charset=utf-8"]],
  ["/sidebar-flyout.js", ["sidebar-flyout.js", "text/javascript; charset=utf-8"]],
  ["/sidebar-resize.js", ["sidebar-resize.js", "text/javascript; charset=utf-8"]],
  ["/viewport.js", ["viewport.js", "text/javascript; charset=utf-8"]],
  ["/theme-init.js", ["theme-init.js", "text/javascript; charset=utf-8"]],
  ["/assets/logo.png", ["assets/logo.png", "image/png"]],
  ["/assets/icon-192.png", ["assets/icon-192.png", "image/png"]],
  ["/assets/icon-512.png", ["assets/icon-512.png", "image/png"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
]);

export function createWebControllerServer({ config = loadWebConfig(process.env, root) } = {}) {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url || "/", "http://localhost").pathname;
    if (pathname === "/health") {
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({ status: "ready" }));
      return;
    }

    const asset = files.get(pathname);
    if (!asset) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    try {
      let body = await readFile(path.join(root, asset[0]));
      if (asset[0] === "index.html") body = Buffer.from(applyServerOrigin(body.toString("utf8"), config.serverOrigin));
      response.writeHead(200, {
        "content-type": asset[1],
        "cache-control": "no-store",
        "content-security-policy": [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self'",
          "img-src 'self' data:",
          "connect-src https: http://127.0.0.1:* http://localhost:*",
          "frame-ancestors 'none'",
          "base-uri 'none'",
          "form-action 'self'",
        ].join("; "),
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      response.end(body);
    } catch {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end("Failed to load page");
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createWebControllerServer();
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`JuggleWork webcontroller diagnostics: http://${host}:${actualPort}`);
  });
}
