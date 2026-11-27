// DOM-free helpers for Cloud sign-in. Mirrors the contract used by the Cloud /login page:
//   POST /auth/sms/send-code   { phone }        -> { success, expiresAt, resendAfter }
//   POST /auth/sign-in/sms     { phone, code }  -> { token, user, registered?, needsOrganization? }
//   POST /auth/sign-in/account { account, password }
//   POST /auth/sign-in/email   { email, password }

export const LOGIN_MODES = Object.freeze(["sms", "account", "email"]);
export const DEFAULT_RESEND_SECONDS = 60;
export const MAX_RESEND_SECONDS = 600;

const MAINLAND_PHONE = /^1[3-9][0-9]{9}$/;
const SMS_CODE = /^[0-9]{6}$/;

/** Same normalization the server applies: strip separators and a leading country code. */
export function normalizePhone(value) {
  let phone = String(value ?? "").trim().replace(/[\s\-()]/g, "");
  for (const prefix of ["+86", "0086", "86"]) {
    if (phone.startsWith(prefix) && phone.length > prefix.length) {
      phone = phone.slice(prefix.length);
      break;
    }
  }
  return phone;
}

export function validPhone(value) {
  return MAINLAND_PHONE.test(normalizePhone(value));
}

export function normalizeSmsCode(value) {
  return String(value ?? "").trim();
}

export function validSmsCode(value) {
  return SMS_CODE.test(normalizeSmsCode(value));
}

/** Returns an error message for the phone field, or "" when it is acceptable. */
export function phoneError(value) {
  if (!String(value ?? "").trim()) return "请输入手机号";
  return validPhone(value) ? "" : "请输入有效的中国大陆手机号";
}

export function codeError(value) {
  if (!String(value ?? "").trim()) return "请输入验证码";
  return validSmsCode(value) ? "" : "请输入 6 位数字验证码";
}

export function smsCodeRequest(phone) {
  return { phone: normalizePhone(phone) };
}

export function smsSignInRequest(phone, code) {
  return { phone: normalizePhone(phone), code: normalizeSmsCode(code) };
}

/** Clamps the server-provided cooldown so a malformed value can neither lock the UI nor disable the limit. */
export function resendSeconds(result) {
  const value = Number(result?.resendAfter);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_RESEND_SECONDS;
  return Math.min(MAX_RESEND_SECONDS, Math.ceil(value));
}

/** Remaining whole seconds until `until` (epoch ms). */
export function secondsLeft(until, now = Date.now()) {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * Cooldown that survives a page refresh inside the same tab so refreshing cannot be used to hammer the send
 * endpoint. Only the phone digest-free "until" timestamp is stored, never the phone number or a code.
 */
export function createResendCooldown(storage, key = "jugglework.web.sms-cooldown.v1", now = () => Date.now()) {
  const read = () => {
    try {
      const value = Number(storage?.getItem(key));
      return Number.isFinite(value) ? value : 0;
    } catch { return 0; }
  };
  return {
    start(seconds) {
      const until = now() + seconds * 1000;
      try { storage?.setItem(key, String(until)); } catch { /* cooldown is best effort */ }
      return until;
    },
    until: read,
    remaining: () => secondsLeft(read(), now()),
    clear() { try { storage?.removeItem(key); } catch { /* ignore */ } },
  };
}

const MESSAGES = {
  invalid_phone: "请输入有效的中国大陆手机号。",
  invalid_code: "手机号或验证码无效。",
  rate_limited: "操作过于频繁，请稍后重试。",
  sms_unavailable: "短信登录暂不可用，请改用账号或邮箱登录。",
  sms_delivery_failed: "验证码发送失败，请稍后重试。",
  user_not_found: "用户不存在。",
  invalid_credentials: "账号或密码错误。",
};

/** Prefers the server's localized message, then a code-specific fallback. */
export function describeLoginError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (error?.message && !/^HTTP \d+$/.test(error.message)) return error.message;
  return MESSAGES[code] || (error instanceof Error && error.message) || "登录失败，请稍后重试。";
}

/** Chooses which sign-in call to make from the active tab. */
export function signInRequestFor(mode, fields) {
  if (mode === "sms") return { path: "/auth/sign-in/sms", body: smsSignInRequest(fields.phone, fields.code) };
  if (mode === "email") return { path: "/auth/sign-in/email", body: { email: String(fields.identity ?? "").trim(), password: fields.password } };
  return { path: "/auth/sign-in/account", body: { account: String(fields.identity ?? "").trim(), password: fields.password } };
}

/** Returns "" when the active tab's fields are ready to submit, otherwise the first error message. */
export function loginFieldsError(mode, fields) {
  if (mode === "sms") return phoneError(fields.phone) || codeError(fields.code);
  if (!String(fields.identity ?? "").trim()) return mode === "email" ? "请输入邮箱" : "请输入账号";
  if (!fields.password) return "请输入密码";
  return "";
}
