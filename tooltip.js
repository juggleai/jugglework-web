/**
 * One shared tooltip for every element that carries data-tip. Native title attributes are slow to appear and
 * cannot be styled; this shows on hover and on keyboard focus, never covers its own trigger, and stays on screen.
 */
export function createTooltip(bubble, { delayMs = 350, doc = document, win = window } = {}) {
  let timer = null;
  let current = null;

  function place(target) {
    const rect = target.getBoundingClientRect();
    const tip = bubble.getBoundingClientRect();
    // Tips on the rail normally sit to the right; while the sidebar floats there, they would cover its title.
    const flyoutOpen = Boolean(target.closest(".app-shell")?.dataset.flyout);
    const side = target.dataset.tipSide || (target.closest(".rail") && !flyoutOpen ? "right" : "bottom");
    let left;
    let top;
    if (side === "right") {
      left = rect.right + 10;
      top = rect.top + (rect.height - tip.height) / 2;
    } else {
      left = rect.left + (rect.width - tip.width) / 2;
      top = rect.bottom + 8;
    }
    left = Math.min(Math.max(8, left), win.innerWidth - tip.width - 8);
    top = Math.min(Math.max(8, top), win.innerHeight - tip.height - 8);
    bubble.style.setProperty("left", `${Math.round(left)}px`);
    bubble.style.setProperty("top", `${Math.round(top)}px`);
  }

  function show(target) {
    const text = target.dataset.tip;
    if (!text) return;
    current = target;
    bubble.textContent = text;
    place(target);
    bubble.classList.add("show");
  }

  function hide() {
    win.clearTimeout(timer);
    timer = null;
    current = null;
    bubble.classList.remove("show");
  }

  function schedule(target, wait) {
    win.clearTimeout(timer);
    if (current === target) return;
    timer = win.setTimeout(() => show(target), wait);
  }

  const find = (event) => (event.target instanceof Element ? event.target.closest("[data-tip]") : null);

  doc.addEventListener("mouseover", (event) => {
    const target = find(event);
    if (!target) { if (current) hide(); return; }
    // Moving between two tipped elements swaps instantly once one is already showing.
    schedule(target, current ? 0 : delayMs);
  });
  doc.addEventListener("mouseout", (event) => {
    const target = find(event);
    if (target && !target.contains(event.relatedTarget)) hide();
  });
  doc.addEventListener("focusin", (event) => {
    const target = find(event);
    // Only keyboard focus: a mouse click already hides the tip and should not bring it back.
    if (target && target.matches(":focus-visible")) schedule(target, 0);
  });
  doc.addEventListener("focusout", hide);
  doc.addEventListener("mousedown", hide);
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });
  win.addEventListener("scroll", hide, true);
  win.addEventListener("resize", hide);

  return { show, hide };
}
