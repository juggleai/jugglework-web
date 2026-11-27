/**
 * Pure helpers for the account menu and the settings navigation. They mirror the desktop's
 * account-menu-model so the two clients describe an account the same way.
 */

const TIER_LABELS = {
  normal: "普通用户",
  pro: "Pro",
  power: "Power",
  lite_team: "团队轻量版",
  team: "Team",
  business: "Business",
};

export function tierLabel(tier) {
  return TIER_LABELS[tier] || "会员";
}

export function accountDisplayName(user) {
  return String(user?.name || "").trim() || String(user?.account || "").trim() || String(user?.email || "").trim()
    || String(user?.phone || "").trim() || "已登录";
}

export function accountInitial(user) {
  const name = accountDisplayName(user);
  const first = [...name][0] || "J";
  return first.toLocaleUpperCase();
}

/** Points arrive as decimal strings (int64). Anything unparsable shows as a dash instead of a wrong number. */
export function formatPoints(value, locale = "zh-CN") {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return "—";
  return new Intl.NumberFormat(locale).format(number);
}

/** "personal" or "team" when the signed-in member may buy a plan, otherwise null (hide the button). */
export function upgradeContext(account, organization) {
  if (!account?.permissions?.canManageBilling) return null;
  if (account.kind === "personal") return account.tier === "power" ? null : "personal";
  return organization?.role === "owner" ? "team" : null;
}

/** Personal workspaces first, then the rest, each group keeping the server's order. */
export function organizationGroups(organizations) {
  const personal = [];
  const others = [];
  for (const organization of Array.isArray(organizations) ? organizations : []) {
    (organization?.kind === "personal" ? personal : others).push(organization);
  }
  return { personal, others };
}

/** Management console and billing pages live next to the API on the same deployment. */
export function consoleUrl(origin, { membership } = {}) {
  // The tier selector lives under /dashboard/ (same as the desktop's upgrade link); the plain console opens the overview.
  const url = new URL(membership ? "/jwork/console/dashboard/" : "/jwork/console/", origin);
  if (membership) url.searchParams.set("membership", membership);
  return url.toString();
}

export const FEEDBACK_URL = "https://juggle.im/feedback";

export function feedbackUrl({ entrypoint = "web-account-menu", appVersion = "" } = {}) {
  const url = new URL(FEEDBACK_URL);
  url.searchParams.set("source", "jugglework-web");
  url.searchParams.set("entrypoint", entrypoint);
  if (appVersion) url.searchParams.set("appVersion", appVersion);
  return url.toString();
}

/**
 * Settings sections, grouped like the desktop's settings sidebar. "server" and "diagnostics" are
 * web-only because a browser has to be told where the Cloud is and cannot read local logs.
 */
export const SETTINGS_GROUPS = [
  {
    key: "global",
    label: "全局",
    items: [
      { key: "general", label: "通用", icon: "sliders" },
      { key: "appearance", label: "外观", icon: "palette" },
      { key: "notifications", label: "通知", icon: "bell" },
      { key: "remote", label: "远程控制", icon: "monitor" },
    ],
  },
  {
    key: "cloud",
    label: "云端",
    items: [
      { key: "account", label: "账户", icon: "user" },
      { key: "server", label: "服务器", icon: "cloud" },
      { key: "diagnostics", label: "诊断", icon: "pulse" },
    ],
  },
];

export const DEFAULT_SETTINGS_SECTION = "general";

export function settingsSectionKeys() {
  return SETTINGS_GROUPS.flatMap((group) => group.items.map((item) => item.key));
}

export function normalizeSettingsSection(value) {
  return settingsSectionKeys().includes(value) ? value : DEFAULT_SETTINGS_SECTION;
}
