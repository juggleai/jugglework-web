import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createWebControllerServer } from "../server.mjs";
import { applyServerOrigin, configPathFromEnv, loadWebConfig, normalizeServerOrigin, parseWebConfig } from "../web-config.js";

test("server origins are plain https origins, or http on loopback", () => {
  assert.equal(normalizeServerOrigin("https://work.jugglework.cn"), "https://work.jugglework.cn");
  assert.equal(normalizeServerOrigin(" https://work.juggle.im/ "), "https://work.juggle.im");
  assert.equal(normalizeServerOrigin("http://127.0.0.1:4188"), "http://127.0.0.1:4188");
  for (const bad of ["http://work.example.com", "ftp://x.test", "https://u:p@x.test", "https://x.test/jwork", "https://x.test/?a=1", "https://x.test/#h", "work.example.com", "", null]) {
    assert.equal(normalizeServerOrigin(bad), null, String(bad));
  }
});

test("config rejects unknown keys and bad origins with a readable error", () => {
  assert.deepEqual({ ...parseWebConfig({ serverOrigin: "https://a.example.com" }) }, { serverOrigin: "https://a.example.com" });
  assert.deepEqual({ ...parseWebConfig({}) }, {});
  assert.throws(() => parseWebConfig({ serverOrigin: "http://a.example.com" }), /https/);
  assert.throws(() => parseWebConfig({ serverorigin: "https://a.example.com" }), /未知配置项/);
  assert.throws(() => parseWebConfig([]), /JSON 对象/);
  assert.throws(() => parseWebConfig(null), /JSON 对象/);
});

test("the config file is chosen by path or by environment name", () => {
  assert.equal(configPathFromEnv({}, "/app"), null);
  assert.equal(configPathFromEnv({ JUGGLEWORK_WEB_ENV: "cn" }, "/app"), path.join("/app", "config", "cn.json"));
  assert.equal(configPathFromEnv({ JUGGLEWORK_WEB_CONFIG: "/etc/web.json", JUGGLEWORK_WEB_ENV: "cn" }, "/app"), "/etc/web.json");
  for (const bad of ["../x", "CN", "a/b", "a b", ""]) {
    if (bad === "") continue;
    assert.throws(() => configPathFromEnv({ JUGGLEWORK_WEB_ENV: bad }, "/app"), /小写字母/, bad);
  }
});

test("loading fails loudly on a missing or invalid file", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "web-config-"));
  mkdirSync(path.join(dir, "config"));
  writeFileSync(path.join(dir, "config", "ok.json"), JSON.stringify({ serverOrigin: "https://work.example.com" }));
  writeFileSync(path.join(dir, "config", "bad.json"), "{ not json");
  writeFileSync(path.join(dir, "config", "wrong.json"), JSON.stringify({ serverOrigin: "http://work.example.com" }));
  assert.equal(loadWebConfig({ JUGGLEWORK_WEB_ENV: "ok" }, dir).serverOrigin, "https://work.example.com");
  assert.deepEqual({ ...loadWebConfig({}, dir) }, {});
  assert.throws(() => loadWebConfig({ JUGGLEWORK_WEB_ENV: "missing" }, dir), /无法读取配置文件/);
  assert.throws(() => loadWebConfig({ JUGGLEWORK_WEB_ENV: "bad" }, dir), /无效/);
  assert.throws(() => loadWebConfig({ JUGGLEWORK_WEB_ENV: "wrong" }, dir), /https/);
});

test("only the default server address in the login form changes", () => {
  const html = '<a>x</a><input id="baseUrl" type="url" value="https://work.juggle.im" spellcheck="false" /><b>y</b>';
  assert.equal(applyServerOrigin(html, undefined), html);
  assert.equal(applyServerOrigin(html, "https://work.jugglework.cn"), '<a>x</a><input id="baseUrl" type="url" value="https://work.jugglework.cn" spellcheck="false" /><b>y</b>');
  assert.throws(() => applyServerOrigin("<html></html>", "https://work.jugglework.cn"), /找不到/);
});

test("the served page carries the configured server address, and the other assets are untouched", async () => {
  const server = createWebControllerServer({ config: Object.freeze({ serverOrigin: "https://work.jugglework.cn" }) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(`${base}/`)).text();
    assert.match(html, /id="baseUrl" type="url" value="https:\/\/work\.jugglework\.cn"/);
    assert.doesNotMatch(html, /value="https:\/\/work\.juggle\.im"/);
    assert.equal((await fetch(`${base}/index.html`)).status, 200);
    const js = await (await fetch(`${base}/app.js`)).text();
    assert.ok(js.includes("请输入部署 origin"));
    assert.equal((await fetch(`${base}/web-config.js`)).status, 404, "the server-side config module must not be served");
    assert.equal((await fetch(`${base}/config/cn.json`)).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("without a config the built-in default stays", async () => {
  const server = createWebControllerServer({ config: Object.freeze({}) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
    assert.match(html, /value="https:\/\/work\.juggle\.im"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
