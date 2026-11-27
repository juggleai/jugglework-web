import assert from "node:assert/strict";
import { test } from "node:test";
import { createSessionStore, isAuthRejection, SESSION_KEY, SESSION_MAX_AGE_MS } from "../session-store.js";

function memoryStorage() {
  const values = new Map();
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k), values };
}
const origin = "https://work.juggle.im";

test("round-trips token, origin, organization and display fields", () => {
  const store = createSessionStore(memoryStorage());
  assert.equal(store.save({ token: "tok", origin, activeOrgId: "org_1", user: { name: "A", phone: "138" } }), true);
  const record = store.read();
  assert.equal(record.token, "tok");
  assert.equal(record.origin, origin);
  assert.equal(record.activeOrgId, "org_1");
  assert.deepEqual(record.user, { name: "A", phone: "138" });
});

test("never persists unknown user fields such as passwords", () => {
  const storage = memoryStorage();
  createSessionStore(storage).save({ token: "tok", origin, user: { name: "A", password: "hunter2", token: "x", id: "u1" } });
  const raw = storage.getItem(SESSION_KEY);
  assert.ok(!raw.includes("hunter2"));
  assert.deepEqual(JSON.parse(raw).user, { name: "A" });
});

test("expires after the maximum age and removes the record", () => {
  let time = 1_000;
  const storage = memoryStorage();
  const store = createSessionStore(storage, { now: () => time });
  store.save({ token: "tok", origin });
  time += SESSION_MAX_AGE_MS - 1;
  assert.ok(store.read());
  time += 2;
  assert.equal(store.read(), null);
  assert.equal(storage.values.size, 0);
});

test("re-saving the same token keeps the original sign-in time, a new token resets it", () => {
  let time = 1_000;
  const store = createSessionStore(memoryStorage(), { now: () => time });
  store.save({ token: "tok", origin });
  time += 5_000;
  store.setActiveOrg("org_2");
  assert.equal(store.read().savedAt, 1_000);
  assert.equal(store.read().activeOrgId, "org_2");
  store.save({ token: "other", origin });
  assert.equal(store.read().savedAt, 6_000);
});

test("drops corrupt, incomplete or future-dated records", () => {
  for (const raw of ["{", "null", "[]", JSON.stringify({ token: "", origin, savedAt: 1 }), JSON.stringify({ token: "t", origin: "", savedAt: 1 }), JSON.stringify({ token: "t", origin }), JSON.stringify({ token: "t", origin, savedAt: 99_999_999 })]) {
    const storage = memoryStorage();
    storage.setItem(SESSION_KEY, raw);
    assert.equal(createSessionStore(storage, { now: () => 1_000 }).read(), null, raw);
    assert.equal(storage.values.size, 0, raw);
  }
});

test("rejects saving without a token or origin and clear removes the record", () => {
  const storage = memoryStorage();
  const store = createSessionStore(storage);
  assert.equal(store.save({ token: "", origin }), false);
  assert.equal(store.save({ token: "t", origin: "" }), false);
  store.save({ token: "t", origin });
  store.clear();
  assert.equal(store.read(), null);
});

test("survives unavailable or throwing storage", () => {
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); }, removeItem() { throw new Error("denied"); } };
  const store = createSessionStore(broken);
  assert.equal(store.save({ token: "t", origin }), false);
  assert.equal(store.read(), null);
  assert.doesNotThrow(() => store.clear());
  assert.equal(createSessionStore(null).read(), null);
});

test("only 401 and 403 count as an auth rejection", () => {
  assert.equal(isAuthRejection({ status: 401 }), true);
  assert.equal(isAuthRejection({ status: 403 }), true);
  for (const error of [{ status: 500 }, { status: 429 }, new Error("network"), null, undefined]) assert.equal(isAuthRejection(error), false);
});
