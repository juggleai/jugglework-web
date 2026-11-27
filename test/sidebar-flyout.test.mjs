import assert from "node:assert/strict";
import { test } from "node:test";
import { createSidebarFlyout } from "../sidebar-flyout.js";

class FakeElement {
  constructor() { this.dataset = {}; this.listeners = new Map(); this.children = new Set(); }
  addEventListener(type, handler) { this.listeners.set(type, [...(this.listeners.get(type) || []), handler]); }
  emit(type, event = {}) { for (const handler of this.listeners.get(type) || []) handler({ target: this, ...event }); }
  contains(node) { return node === this || this.children.has(node); }
}
// `instanceof Element` in the module needs a global; keep the fake minimal.
globalThis.Element = FakeElement;

function harness({ active = true } = {}) {
  const shell = new FakeElement();
  const rail = new FakeElement();
  const sidebar = new FakeElement();
  const navButton = Object.assign(new FakeElement(), { closest: (selector) => (selector === "[data-nav]" ? navButton : null), matches: () => true });
  const avatar = Object.assign(new FakeElement(), { closest: () => null, matches: () => true });
  const remoteButton = Object.assign(new FakeElement(), { closest: (selector) => (selector === "[data-nav]" ? remoteButton : null), dataset: { nav: "remote" }, matches: () => true });
  navButton.dataset = { nav: "chat" };
  rail.children.add(navButton); rail.children.add(avatar); rail.children.add(remoteButton);
  let now = 0;
  const timers = [];
  const win = {
    setTimeout: (fn, ms) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); },
  };
  const advance = (ms) => {
    now += ms;
    for (const timer of [...timers].filter((item) => item.at <= now).sort((a, b) => a.at - b.at)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
  };
  const state = { active };
  const previews = [];
  const flyout = createSidebarFlyout({ shell, rail, sidebar, isActive: () => state.active, onPreview: (nav) => previews.push(nav), win });
  return { shell, rail, sidebar, navButton, remoteButton, avatar, advance, flyout, state, previews };
}

test("hovering a navigation icon opens the flyout after a short delay", () => {
  const h = harness();
  h.rail.emit("mouseover", { target: h.navButton });
  assert.equal(h.shell.dataset.flyout, undefined);
  h.advance(130);
  assert.equal(h.shell.dataset.flyout, "open");
});

test("hovering the avatar or theme button does not open it", () => {
  const h = harness();
  h.rail.emit("mouseover", { target: h.avatar });
  h.advance(500);
  assert.equal(h.shell.dataset.flyout, undefined);
});

test("leaving the rail closes after a grace period, and reaching the card keeps it open", () => {
  const h = harness();
  h.flyout.open();
  h.rail.emit("mouseleave");
  h.advance(100);
  h.sidebar.emit("mouseenter");
  h.advance(500);
  assert.equal(h.shell.dataset.flyout, "open");
  h.sidebar.emit("mouseleave");
  h.advance(100);
  assert.equal(h.shell.dataset.flyout, "open");
  h.advance(200);
  assert.equal(h.shell.dataset.flyout, undefined);
});

test("moving off the rail before the open delay elapses cancels opening", () => {
  const h = harness();
  h.rail.emit("mouseover", { target: h.navButton });
  h.rail.emit("mouseleave");
  h.advance(600);
  assert.equal(h.shell.dataset.flyout, undefined);
});

test("never opens while the sidebar is pinned or on a compact screen", () => {
  const h = harness({ active: false });
  h.rail.emit("mouseover", { target: h.navButton });
  h.advance(600);
  h.flyout.open();
  assert.equal(h.shell.dataset.flyout, undefined);
});

test("Escape and keyboard focus elsewhere dismiss it; keyboard focus on the rail opens it", () => {
  const h = harness();
  h.rail.emit("focusin", { target: h.navButton });
  assert.equal(h.shell.dataset.flyout, "open");
  h.shell.emit("keydown", { key: "Escape" });
  assert.equal(h.shell.dataset.flyout, undefined);
  h.flyout.open();
  h.shell.emit("focusin", { target: Object.assign(new FakeElement(), {}) });
  assert.equal(h.shell.dataset.flyout, undefined);
});

test("the list follows the icon under the pointer: opening previews it, moving to another icon swaps it", () => {
  const h = harness();
  h.rail.emit("mouseover", { target: h.navButton });
  h.advance(130);
  assert.deepEqual(h.previews, ["chat"]);
  h.rail.emit("mouseover", { target: h.remoteButton });
  assert.deepEqual(h.previews, ["chat", "remote"]);
  h.rail.emit("mouseover", { target: h.navButton });
  assert.deepEqual(h.previews, ["chat", "remote", "chat"]);
});

test("moving between icons keeps the flyout open even if the pointer briefly leaves the rail", () => {
  const h = harness();
  h.flyout.open();
  h.rail.emit("mouseleave");
  h.advance(100);
  h.rail.emit("mouseover", { target: h.remoteButton });
  h.advance(500);
  assert.equal(h.shell.dataset.flyout, "open");
});

test("closing the flyout drops the preview, so the sidebar returns to the current page", () => {
  const h = harness();
  h.flyout.open();
  h.rail.emit("mouseover", { target: h.remoteButton });
  h.rail.emit("mouseleave");
  h.advance(300);
  assert.equal(h.shell.dataset.flyout, undefined);
  assert.equal(h.previews.at(-1), null);
});

test("keyboard focus on an icon previews that icon's list", () => {
  const h = harness();
  h.rail.emit("focusin", { target: h.remoteButton });
  assert.equal(h.shell.dataset.flyout, "open");
  assert.equal(h.previews.at(-1), "remote");
});
