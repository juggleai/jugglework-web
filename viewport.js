// Keeps the layout usable when a soft keyboard opens. Chrome resizes the layout viewport itself
// (interactive-widget=resizes-content); iOS Safari only shrinks the visual viewport, so the keyboard
// height is published as --kb-inset and the shell is pinned to the visual viewport.

/** Height of the part of the layout viewport covered by the keyboard, in CSS pixels (never negative). */
export function keyboardInset(layoutHeight, viewport) {
  if (!viewport) return 0;
  const covered = layoutHeight - viewport.height - (viewport.offsetTop || 0);
  // Small differences come from browser chrome (URL bar collapsing), not a keyboard.
  return covered > 120 ? Math.round(covered) : 0;
}

export function installViewportTracking(root = document.documentElement, view = window) {
  const viewport = view.visualViewport;
  if (!viewport) return () => {};
  let frame = 0;
  const apply = () => {
    frame = 0;
    const inset = keyboardInset(view.innerHeight, viewport);
    root.style.setProperty("--kb-inset", `${inset}px`);
    root.style.setProperty("--vv-height", `${Math.round(viewport.height)}px`);
    root.dataset.keyboard = inset > 0 ? "open" : "closed";
  };
  const schedule = () => { if (!frame) frame = view.requestAnimationFrame(apply); };
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  view.addEventListener("orientationchange", schedule);
  apply();
  return () => {
    viewport.removeEventListener("resize", schedule);
    viewport.removeEventListener("scroll", schedule);
    view.removeEventListener("orientationchange", schedule);
  };
}
