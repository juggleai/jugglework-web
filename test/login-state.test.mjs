import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codeError, createResendCooldown, describeLoginError, loginFieldsError, normalizePhone, phoneError,
  resendSeconds, signInRequestFor, smsCodeRequest, smsSignInRequest, validPhone, validSmsCode,
} from "../login-state.js";

function memoryStorage() {
  const values = new Map();
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k), values };
}

test("phone numbers are normalized exactly like the server does", () => {
  assert.equal(normalizePhone(" 138-0013 8000 "), "13800138000");
  assert.equal(normalizePhone("+86 138 0013 8000"), "13800138000");
  assert.equal(normalizePhone("008613800138000"), "13800138000");
  assert.equal(normalizePhone("8613800138000"), "13800138000");
  assert.equal(normalizePhone("(138)00138000"), "13800138000");
  assert.equal(normalizePhone("86"), "86", "a bare prefix is not stripped to empty");
});

test("only mainland mobile numbers are valid", () => {
  assert.equal(validPhone("13800138000"), true);
  assert.equal(validPhone("+8619912345678"), true);
  for (const bad of ["", "12800138000", "1380013800", "138001380000", "abcdefghijk", "02112345678"]) assert.equal(validPhone(bad), false, bad);
  assert.equal(phoneError(""), "请输入手机号");
  assert.match(phoneError("123"), /有效/);
  assert.equal(phoneError("13800138000"), "");
});

test("the code must be exactly six digits", () => {
  assert.equal(validSmsCode("123456"), true);
  assert.equal(validSmsCode(" 123456 "), true);
  for (const bad of ["", "12345", "1234567", "12345a", "１２３４５６"]) assert.equal(validSmsCode(bad), false, bad);
  assert.equal(codeError(""), "请输入验证码");
  assert.match(codeError("12"), /6 位/);
  assert.equal(codeError("123456"), "");
});

test("requests carry the normalized phone and never extra fields", () => {
  assert.deepEqual(smsCodeRequest("+86 138-0013-8000"), { phone: "13800138000" });
  assert.deepEqual(smsSignInRequest("138 0013 8000", " 123456 "), { phone: "13800138000", code: "123456" });
});

test("each tab selects the matching Cloud endpoint and body", () => {
  assert.deepEqual(signInRequestFor("sms", { phone: "13800138000", code: "123456" }), { path: "/auth/sign-in/sms", body: { phone: "13800138000", code: "123456" } });
  assert.deepEqual(signInRequestFor("account", { identity: " tom ", password: "pw" }), { path: "/auth/sign-in/account", body: { account: "tom", password: "pw" } });
  assert.deepEqual(signInRequestFor("email", { identity: "a@b.co", password: "pw" }), { path: "/auth/sign-in/email", body: { email: "a@b.co", password: "pw" } });
});

test("field validation reports the first problem for the active tab only", () => {
  assert.equal(loginFieldsError("sms", { phone: "", code: "" }), "请输入手机号");
  assert.equal(loginFieldsError("sms", { phone: "13800138000", code: "" }), "请输入验证码");
  assert.equal(loginFieldsError("sms", { phone: "13800138000", code: "123456", identity: "", password: "" }), "");
  assert.equal(loginFieldsError("account", { identity: "", password: "x" }), "请输入账号");
  assert.equal(loginFieldsError("email", { identity: "", password: "x" }), "请输入邮箱");
  assert.equal(loginFieldsError("account", { identity: "tom", password: "" }), "请输入密码");
  assert.equal(loginFieldsError("account", { identity: "tom", password: "x" }), "");
});

test("the resend cooldown is clamped to a sane range", () => {
  assert.equal(resendSeconds({ resendAfter: 45 }), 45);
  assert.equal(resendSeconds({ resendAfter: 44.2 }), 45);
  assert.equal(resendSeconds({ resendAfter: 0 }), 60);
  assert.equal(resendSeconds({ resendAfter: -5 }), 60);
  assert.equal(resendSeconds({ resendAfter: "abc" }), 60);
  assert.equal(resendSeconds(null), 60);
  assert.equal(resendSeconds({ resendAfter: 10 ** 9 }), 600);
});

test("the cooldown survives a reload and stores no phone number or code", () => {
  const storage = memoryStorage();
  let clock = 1_000_000;
  const cooldown = createResendCooldown(storage, "k", () => clock);
  assert.equal(cooldown.remaining(), 0);
  cooldown.start(60);
  assert.equal(cooldown.remaining(), 60);
  clock += 25_000;
  assert.equal(createResendCooldown(storage, "k", () => clock).remaining(), 35, "a new instance sees the same cooldown");
  clock += 40_000;
  assert.equal(cooldown.remaining(), 0);
  assert.deepEqual([...storage.values.values()].filter((v) => !/^\d+$/.test(v)), [], "only a timestamp is stored");
  cooldown.start(30);
  cooldown.clear();
  assert.equal(cooldown.remaining(), 0);
});

test("a broken storage backend never throws", () => {
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  const cooldown = createResendCooldown(broken);
  assert.doesNotThrow(() => cooldown.start(60));
  assert.equal(cooldown.remaining(), 0);
  assert.doesNotThrow(() => cooldown.clear());
});

test("error text prefers the server message and falls back by code", () => {
  assert.equal(describeLoginError({ code: "invalid_code", message: "手机号或验证码无效。" }), "手机号或验证码无效。");
  assert.match(describeLoginError({ code: "sms_unavailable", message: "HTTP 503" }), /暂不可用/);
  assert.match(describeLoginError({ code: "rate_limited", message: "HTTP 429" }), /频繁/);
  assert.ok(describeLoginError(null).length > 0);
});
