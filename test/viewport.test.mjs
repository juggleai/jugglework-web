import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { keyboardInset } from "../viewport.js";
import { createWebControllerServer } from "../server.mjs";

test("keyboard inset is the covered part of the layout viewport", () => {
  assert.equal(keyboardInset(800, { height: 500, offsetTop: 0 }), 300);
  assert.equal(keyboardInset(800, { height: 480, offsetTop: 20 }), 300);
  assert.equal(keyboardInset(800, { height: 800, offsetTop: 0 }), 0);
});

test("browser chrome changes are not mistaken for a keyboard, and bad input is safe", () => {
  assert.equal(keyboardInset(800, { height: 740, offsetTop: 0 }), 0, "a collapsing URL bar");
  assert.equal(keyboardInset(800, { height: 900, offsetTop: 0 }), 0, "never negative");
  assert.equal(keyboardInset(800, null), 0);
  assert.equal(keyboardInset(800, { height: 500 }), 300, "offsetTop is optional");
});

test("the web app manifest is valid and its icons are served", async (context) => {
  const manifest = JSON.parse(await readFile(new URL("../manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.ok(manifest.name && manifest.short_name);
  const sizes = manifest.icons.map((icon) => icon.sizes).sort();
  assert.deepEqual(sizes, ["192x192", "512x512"]);

  const server = createWebControllerServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const served = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get("content-type"), /manifest\+json/);
  for (const icon of manifest.icons) {
    const response = await fetch(`${base}${icon.src}`);
    assert.equal(response.status, 200, icon.src);
    assert.equal(response.headers.get("content-type"), "image/png");
  }
});

test("the stylesheet respects safe areas and avoids 100vh traps", async () => {
  const css = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  for (const edge of ["top", "right", "bottom", "left"]) assert.match(css, new RegExp(`env\\(safe-area-inset-${edge}`));
  assert.match(css, /100dvh/);
  assert.doesNotMatch(css, /height:\s*100vh/);
  assert.match(css, /\[data-keyboard="open"\]/);
});
