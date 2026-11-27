/**
 * Persists the Cloud sign-in across page refreshes.
 *
 * Only the bearer token, the server it belongs to, the active organization and a few display fields are kept.
 * Passwords and SMS codes never reach this module. The record is bound to the server origin, so a token is never
 * replayed against a different server, and it expires on its own after a bounded lifetime even if the server keeps
 * accepting it.
 */
export const SESSION_KEY = "jugglework.web.session.v1";
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const USER_FIELDS = ["name", "account", "phone", "email"];

function safeUser(user) {
  if (!user || typeof user !== "object") return null;
  const picked = {};
  for (const key of USER_FIELDS) if (typeof user[key] === "string" && user[key].length <= 200) picked[key] = user[key];
  return Object.keys(picked).length ? picked : null;
}

export function createSessionStore(storage, { now = () => Date.now(), maxAgeMs = SESSION_MAX_AGE_MS } = {}) {
  function clear() {
    try { storage?.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
  }

  function save({ token, origin, activeOrgId = null, user = null }) {
    if (typeof token !== "string" || !token || typeof origin !== "string" || !origin) return false;
    const existing = read();
    // Keep the original sign-in time when the same token is re-saved (for example after switching organization).
    const savedAt = existing && existing.token === token && existing.origin === origin ? existing.savedAt : now();
    const record = { token, origin, activeOrgId: typeof activeOrgId === "string" ? activeOrgId : null, user: safeUser(user), savedAt };
    try {
      storage.setItem(SESSION_KEY, JSON.stringify(record));
      return true;
    } catch {
      return false;
    }
  }

  function read() {
    let record;
    try {
      const raw = storage?.getItem(SESSION_KEY);
      if (!raw) return null;
      record = JSON.parse(raw);
    } catch {
      clear();
      return null;
    }
    if (!record || typeof record !== "object" || typeof record.token !== "string" || !record.token ||
        typeof record.origin !== "string" || !record.origin || !Number.isFinite(record.savedAt)) {
      clear();
      return null;
    }
    const age = now() - record.savedAt;
    if (age < 0 || age > maxAgeMs) {
      clear();
      return null;
    }
    return {
      token: record.token,
      origin: record.origin,
      activeOrgId: typeof record.activeOrgId === "string" ? record.activeOrgId : null,
      user: safeUser(record.user),
      savedAt: record.savedAt,
    };
  }

  function setActiveOrg(activeOrgId) {
    const record = read();
    if (record) save({ ...record, activeOrgId });
  }

  return { save, read, clear, setActiveOrg };
}

/** A 401/403 means the token is dead and must be dropped; anything else (offline, 5xx) must keep it. */
export function isAuthRejection(error) {
  return error?.status === 401 || error?.status === 403;
}
