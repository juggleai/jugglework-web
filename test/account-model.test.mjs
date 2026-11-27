import assert from "node:assert/strict";
import { test } from "node:test";
import {
  accountDisplayName, accountInitial, consoleUrl, feedbackUrl, formatPoints, normalizeSettingsSection,
  organizationGroups, SETTINGS_GROUPS, settingsSectionKeys, tierLabel, upgradeContext,
} from "../account-model.js";

test("display name falls back from name to account, email and phone", () => {
  assert.equal(accountDisplayName({ name: " 张三 ", account: "a" }), "张三");
  assert.equal(accountDisplayName({ name: "", account: "u_8000" }), "u_8000");
  assert.equal(accountDisplayName({ email: "a@b.co" }), "a@b.co");
  assert.equal(accountDisplayName({ phone: "13800138000" }), "13800138000");
  assert.equal(accountDisplayName(null), "已登录");
  assert.equal(accountInitial({ name: "yuwnloy" }), "Y");
  assert.equal(accountInitial({ name: "张三" }), "张");
  assert.equal(accountInitial(undefined), "已");
});

test("tier labels match the desktop and unknown tiers do not render as undefined", () => {
  assert.equal(tierLabel("lite_team"), "团队轻量版");
  assert.equal(tierLabel("team"), "Team");
  assert.equal(tierLabel("nope"), "会员");
  assert.equal(tierLabel(undefined), "会员");
});

test("points format from int64 strings and degrade to a dash", () => {
  assert.equal(formatPoints("0"), "0");
  assert.equal(formatPoints("1234567"), "1,234,567");
  assert.equal(formatPoints(null), "—");
  assert.equal(formatPoints(""), "—");
  assert.equal(formatPoints("abc"), "—");
  assert.equal(formatPoints("9223372036854775807"), "—");
});

test("upgrade is offered only to members who can manage billing", () => {
  const can = { canManageBilling: true };
  assert.equal(upgradeContext({ kind: "personal", tier: "pro", permissions: can }), "personal");
  assert.equal(upgradeContext({ kind: "personal", tier: "power", permissions: can }), null);
  assert.equal(upgradeContext({ kind: "organization", permissions: can }, { role: "owner" }), "team");
  assert.equal(upgradeContext({ kind: "organization", permissions: can }, { role: "member" }), null);
  assert.equal(upgradeContext({ kind: "personal", tier: "pro", permissions: { canManageBilling: false } }), null);
  assert.equal(upgradeContext(null, null), null);
});

test("organizations split into personal and others, keeping order", () => {
  const groups = organizationGroups([{ id: "1", kind: "organization" }, { id: "2", kind: "personal" }, { id: "3", kind: "organization" }]);
  assert.deepEqual(groups.personal.map((o) => o.id), ["2"]);
  assert.deepEqual(groups.others.map((o) => o.id), ["1", "3"]);
  assert.deepEqual(organizationGroups(undefined), { personal: [], others: [] });
});

test("console and feedback links stay on the expected origins", () => {
  assert.equal(consoleUrl("https://work.juggle.im"), "https://work.juggle.im/jwork/console/");
  assert.equal(consoleUrl("http://127.0.0.1:4188", { membership: "team" }), "http://127.0.0.1:4188/jwork/console/dashboard/?membership=team");
  const feedback = new URL(feedbackUrl({ entrypoint: "x" }));
  assert.equal(feedback.origin, "https://juggle.im");
  assert.equal(feedback.searchParams.get("source"), "jugglework-web");
  assert.equal(feedback.searchParams.get("entrypoint"), "x");
});

test("settings sections are unique, grouped, and unknown keys fall back", () => {
  const keys = settingsSectionKeys();
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(SETTINGS_GROUPS.map((group) => group.label), ["全局", "云端"]);
  assert.equal(normalizeSettingsSection("server"), "server");
  assert.equal(normalizeSettingsSection("bogus"), "general");
  assert.equal(normalizeSettingsSection(undefined), "general");
});
