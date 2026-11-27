/**
 * Resizable sidebar. The width lives in the --sidebar-w CSS variable (set through the style API, so no inline
 * style attribute is needed under the page's CSP) and is remembered across reloads.
 */
export const SIDEBAR_WIDTH_KEY = "jugglework.web.sidebar-width.v1";
export const SIDEBAR_DEFAULT_WIDTH = 268;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 480;
/** The main area must keep at least this much room, whatever the stored width says. */
export const STAGE_MIN_WIDTH = 480;
const KEY_STEP = 16;
const KEY_STEP_LARGE = 48;

export function clampSidebarWidth(width, viewportWidth = Infinity, railWidth = 56) {
  const number = Number(width);
  const wanted = Number.isFinite(number) ? number : SIDEBAR_DEFAULT_WIDTH;
  const roomy = Number.isFinite(viewportWidth) ? viewportWidth - railWidth - STAGE_MIN_WIDTH : SIDEBAR_MAX_WIDTH;
  const max = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, roomy));
  return Math.round(Math.min(Math.max(wanted, SIDEBAR_MIN_WIDTH), max));
}

export function readStoredSidebarWidth(storage) {
  try {
    const raw = storage?.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null || raw === undefined) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function createSidebarResizer({ handle, root, storage, getViewportWidth = () => window.innerWidth, getRailWidth = () => 56, isEnabled = () => true, onChange } = {}) {
  let width = clampSidebarWidth(readStoredSidebarWidth(storage) ?? SIDEBAR_DEFAULT_WIDTH, getViewportWidth(), getRailWidth());
  let drag = null;

  function apply(next, { persist = false } = {}) {
    width = clampSidebarWidth(next, getViewportWidth(), getRailWidth());
    root.style.setProperty("--sidebar-w", `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
    handle.setAttribute("aria-valuemin", String(SIDEBAR_MIN_WIDTH));
    handle.setAttribute("aria-valuemax", String(SIDEBAR_MAX_WIDTH));
    if (persist) {
      try { storage?.setItem(SIDEBAR_WIDTH_KEY, String(width)); } catch { /* a display preference only */ }
    }
    onChange?.(width);
  }

  function stop(commit) {
    if (!drag) return;
    const finished = drag;
    drag = null;
    root.classList.remove("resizing");
    try { handle.releasePointerCapture?.(finished.pointerId); } catch { /* already released */ }
    if (commit) apply(width, { persist: true });
  }

  handle.addEventListener("pointerdown", (event) => {
    if (!isEnabled() || (event.button !== undefined && event.button !== 0)) return;
    event.preventDefault();
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    root.classList.add("resizing");
    try { handle.setPointerCapture?.(event.pointerId); } catch { /* synthetic events have no active pointer */ }
    handle.focus?.({ preventScroll: true });
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    apply(drag.startWidth + (event.clientX - drag.startX));
  });
  handle.addEventListener("pointerup", () => stop(true));
  handle.addEventListener("pointercancel", () => stop(true));
  handle.addEventListener("lostpointercapture", () => stop(true));
  handle.addEventListener("dblclick", () => { if (isEnabled()) apply(SIDEBAR_DEFAULT_WIDTH, { persist: true }); });
  handle.addEventListener("keydown", (event) => {
    if (!isEnabled()) return;
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const next = event.key === "ArrowLeft" ? width - step
      : event.key === "ArrowRight" ? width + step
      : event.key === "Home" ? SIDEBAR_MIN_WIDTH
      : event.key === "End" ? SIDEBAR_MAX_WIDTH
      : null;
    if (next === null) return;
    event.preventDefault();
    apply(next, { persist: true });
  });

  apply(width);
  return { apply, width: () => width, reset: () => apply(SIDEBAR_DEFAULT_WIDTH, { persist: true }) };
}
