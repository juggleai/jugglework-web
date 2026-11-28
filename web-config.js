// Deployment configuration. The same code runs in every environment; each one points at its own
// jugglework-server through a JSON file chosen by JUGGLEWORK_WEB_CONFIG (a path) or, failing that,
// config/<JUGGLEWORK_WEB_ENV>.json. Without either, the built-in default (the value in index.html) is kept.

import { readFileSync } from "node:fs";
import path from "node:path";

const ENV_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A server origin is scheme + host (+ port) only: https, or http for loopback development. */
export function normalizeServerOrigin(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { return null; }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
  return url.origin;
}

/** Validates a parsed config object. Throws a readable error so a bad deploy fails at startup, not at first login. */
export function parseWebConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("配置必须是 JSON 对象");
  const known = new Set(["serverOrigin"]);
  for (const key of Object.keys(raw)) if (!known.has(key)) throw new Error(`未知配置项：${key}`);
  const config = {};
  if (raw.serverOrigin !== undefined) {
    const origin = normalizeServerOrigin(raw.serverOrigin);
    if (!origin) throw new Error("serverOrigin 必须是 https 地址，例如 https://work.example.com（本机调试可用 http://127.0.0.1:端口）");
    config.serverOrigin = origin;
  }
  return Object.freeze(config);
}

/** Resolves the config file path from the environment, or null when nothing is configured. */
export function configPathFromEnv(env, root) {
  const explicit = env.JUGGLEWORK_WEB_CONFIG?.trim();
  if (explicit) return path.resolve(explicit);
  const name = env.JUGGLEWORK_WEB_ENV?.trim();
  if (!name) return null;
  if (!ENV_NAME.test(name)) throw new Error("JUGGLEWORK_WEB_ENV 只能包含小写字母、数字和连字符");
  return path.join(root, "config", `${name}.json`);
}

export function loadWebConfig(env, root) {
  const file = configPathFromEnv(env, root);
  if (!file) return Object.freeze({});
  let text;
  try { text = readFileSync(file, "utf8"); } catch (error) { throw new Error(`无法读取配置文件 ${file}：${error.code || error.message}`); }
  try { return parseWebConfig(JSON.parse(text)); } catch (error) { throw new Error(`配置文件 ${file} 无效：${error.message}`); }
}

const DEFAULT_SERVER_INPUT = /(<input id="baseUrl" type="url" value=")[^"]*(")/;

/** Rewrites the default Server address in the login form. Everything else in the page is left untouched. */
export function applyServerOrigin(html, serverOrigin) {
  if (!serverOrigin) return html;
  if (!DEFAULT_SERVER_INPUT.test(html)) throw new Error("index.html 中找不到服务器地址输入框");
  return html.replace(DEFAULT_SERVER_INPUT, (_, head, tail) => `${head}${serverOrigin}${tail}`);
}
