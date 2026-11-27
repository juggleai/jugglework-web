import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampSidebarWidth, createSidebarResizer, readStoredSidebarWidth, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH, SIDEBAR_WIDTH_KEY, STAGE_MIN_WIDTH,
} from "../sidebar-resize.js";

function fakeHandle() {
  const listeners = new Map();
  const attributes = new Map();
  return {
    addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) || []), fn]),
    emit: (type, event = {}) => { for (const fn of listeners.get(type) || []) fn({ preventDefault() {}, ...event }); },
    setAttribute: (key, value) => attributes.set(key, value),
    attr: (key) => attributes.get(key),
    setPointerCapture() {}, releasePointerCapture() {}, focus() {},
  };
}
function fakeRoot() {
  const vars = new Map();
  const classes = new Set();
  return { style: { setProperty: (key, value) => vars.set(key, value) }, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, vars, classes };
}
function memory(initial) {
  const values = new Map(initial === undefined ? [] : [[SIDEBAR_WIDTH_KEY, String(initial)]]);
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), values };
}
const make = (options = {}) => {
  const handle = fakeHandle();
  const root = fakeRoot();
  const storage = memory(options.stored);
  const resizer = createSidebarResizer({ handle, root, storage, getViewportWidth: () => options.viewport ?? 1440, ...options.extra });
  return { handle, root, storage, resizer };
};

test("clamp keeps the width inside the limits and leaves room for the main area", () => {
  assert.equal(clampSidebarWidth(100), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(9999), SIDEBAR_MAX_WIDTH);
  assert.equal(clampSidebarWidth(300), 300);
  assert.equal(clampSidebarWidth("abc"), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(clampSidebarWidth(400, 1000, 56), 400);
  assert.equal(clampSidebarWidth(470, 1000, 56), 1000 - 56 - STAGE_MIN_WIDTH);
  assert.equal(clampSidebarWidth(400, 600, 56), SIDEBAR_MIN_WIDTH);
});

test("a saved width is restored and an invalid one falls back", () => {
  assert.equal(make({ stored: 340 }).resizer.width(), 340);
  assert.equal(make({ stored: "nonsense" }).resizer.width(), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(make({ stored: 5000 }).resizer.width(), SIDEBAR_MAX_WIDTH);
  assert.equal(readStoredSidebarWidth({ getItem() { throw new Error("denied"); } }), null);
  assert.equal(make().root.vars.get("--sidebar-w"), `${SIDEBAR_DEFAULT_WIDTH}px`);
});

test("dragging follows the pointer, shows the resizing state, and saves only when released", () => {
  const { handle, root, storage } = make();
  handle.emit("pointerdown", { pointerId: 1, button: 0, clientX: 324 });
  assert.ok(root.classes.has("resizing"));
  handle.emit("pointermove", { pointerId: 1, clientX: 424 });
  assert.equal(root.vars.get("--sidebar-w"), `${SIDEBAR_DEFAULT_WIDTH + 100}px`);
  assert.equal(storage.values.size, 0);
  handle.emit("pointermove", { pointerId: 1, clientX: 0 });
  assert.equal(root.vars.get("--sidebar-w"), `${SIDEBAR_MIN_WIDTH}px`);
  handle.emit("pointermove", { pointerId: 1, clientX: 900 });
  assert.equal(root.vars.get("--sidebar-w"), `${SIDEBAR_MAX_WIDTH}px`);
  handle.emit("pointerup", { pointerId: 1 });
  assert.ok(!root.classes.has("resizing"));
  assert.equal(storage.getItem(SIDEBAR_WIDTH_KEY), String(SIDEBAR_MAX_WIDTH));
});

test("moves from another pointer or without a press are ignored; a right click does not start a drag", () => {
  const { handle, root } = make();
  handle.emit("pointermove", { pointerId: 1, clientX: 500 });
  assert.equal(root.vars.get("--sidebar-w"), `${SIDEBAR_DEFAULT_WIDTH}px`);
  handle.emit("pointerdown", { pointerId: 1, button: 2, clientX: 324 });
  assert.ok(!root.classes.has("resizing"));
  handle.emit("pointerdown", { pointerId: 1, button: 0, clientX: 324 });
  handle.emit("pointermove", { pointerId: 2, clientX: 500 });
  assert.equal(root.vars.get("--sidebar-w"), `${SIDEBAR_DEFAULT_WIDTH}px`);
});

test("keyboard resizes in steps, Home and End jump to the limits, double click resets", () => {
  const { handle, resizer, storage } = make();
  handle.emit("keydown", { key: "ArrowRight" });
  assert.equal(resizer.width(), SIDEBAR_DEFAULT_WIDTH + 16);
  handle.emit("keydown", { key: "ArrowLeft", shiftKey: true });
  assert.equal(resizer.width(), SIDEBAR_DEFAULT_WIDTH + 16 - 48);
  handle.emit("keydown", { key: "End" });
  assert.equal(resizer.width(), SIDEBAR_MAX_WIDTH);
  handle.emit("keydown", { key: "Home" });
  assert.equal(resizer.width(), SIDEBAR_MIN_WIDTH);
  assert.equal(storage.getItem(SIDEBAR_WIDTH_KEY), String(SIDEBAR_MIN_WIDTH));
  handle.emit("dblclick");
  assert.equal(resizer.width(), SIDEBAR_DEFAULT_WIDTH);
  assert.equal(handle.attr("aria-valuenow"), String(SIDEBAR_DEFAULT_WIDTH));
});

test("does nothing while resizing is disabled (collapsed or compact layouts)", () => {
  const { handle, resizer, root } = make({ extra: { isEnabled: () => false } });
  handle.emit("pointerdown", { pointerId: 1, button: 0, clientX: 324 });
  handle.emit("keydown", { key: "ArrowRight" });
  handle.emit("dblclick");
  assert.equal(resizer.width(), SIDEBAR_DEFAULT_WIDTH);
  assert.ok(!root.classes.has("resizing"));
});
