/**
 * Hover flyout for a collapsed sidebar. The sidebar stays out of the layout; while the pointer is on the rail or
 * on the card itself the card floats over the page. A short grace period keeps it open while the pointer crosses
 * the gap between the rail and the card, and a keyboard user can reach it with focus.
 */
export function createSidebarFlyout({ shell, rail, sidebar, isActive, onPreview, win = window, openDelayMs = 120, closeDelayMs = 220 }) {
  let openTimer = null;
  let closeTimer = null;

  const isOpen = () => shell.dataset.flyout === "open";
  const clearTimers = () => {
    win.clearTimeout(openTimer);
    win.clearTimeout(closeTimer);
    openTimer = null;
    closeTimer = null;
  };

  function open() {
    if (!isActive()) return;
    win.clearTimeout(closeTimer);
    closeTimer = null;
    if (isOpen()) return;
    shell.dataset.flyout = "open";
  }

  function close() {
    clearTimers();
    if (isOpen()) delete shell.dataset.flyout;
    onPreview?.(null);
  }

  // The icon under the pointer decides which list the open flyout shows.
  const navOf = (target) => target?.closest?.("[data-nav]")?.dataset?.nav || null;
  function preview(target) {
    const nav = navOf(target);
    if (nav) onPreview?.(nav);
  }

  function scheduleOpen(target) {
    if (!isActive()) return;
    win.clearTimeout(closeTimer);
    closeTimer = null;
    if (isOpen() || openTimer) return;
    openTimer = win.setTimeout(() => { openTimer = null; open(); preview(target); }, openDelayMs);
  }

  function scheduleClose() {
    win.clearTimeout(openTimer);
    openTimer = null;
    if (!isOpen() || closeTimer) return;
    closeTimer = win.setTimeout(() => { closeTimer = null; close(); }, closeDelayMs);
  }

  // Only the navigation icons open it; the avatar and theme buttons at the bottom are not "the sidebar's" rail.
  const trigger = (event) => event.target instanceof Element && event.target.closest("[data-nav]");

  rail.addEventListener("mouseover", (event) => {
    if (!trigger(event)) { if (isOpen()) scheduleClose(); return; }
    // An already-open flyout swaps its list immediately; a closed one previews when it opens.
    if (isOpen()) { win.clearTimeout(closeTimer); closeTimer = null; preview(event.target); } else scheduleOpen(event.target);
  });
  rail.addEventListener("mouseleave", scheduleClose);
  sidebar.addEventListener("mouseenter", () => { if (isOpen()) { win.clearTimeout(closeTimer); closeTimer = null; } });
  sidebar.addEventListener("mouseleave", scheduleClose);
  rail.addEventListener("focusin", (event) => { if (trigger(event) && event.target.matches(":focus-visible")) { open(); preview(event.target); } });
  shell.addEventListener("focusin", (event) => {
    if (isOpen() && event.target instanceof Element && !sidebar.contains(event.target) && !rail.contains(event.target)) close();
  });
  shell.addEventListener("keydown", (event) => { if (event.key === "Escape" && isOpen()) close(); });

  return { open, close, isOpen };
}
