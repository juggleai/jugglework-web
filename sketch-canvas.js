// Sketch canvas for the "绘图" composer action: draw with pointer/touch, then export a PNG that is sent
// as a file part of a v2 `session.prompt`. Mirrors desktop's sketch dialog (pen, eraser, colours, undo, clear).
// All drawing state is kept in plain strokes so undo is exact and the export is deterministic.

import { h, icon } from "./dom-utils.js";

export const SKETCH_COLORS = ["#111827", "#e5484d", "#f76808", "#ffb224", "#30a46c", "#3e63dd", "#8e4ec6"];
export const SKETCH_WIDTHS = [2, 4, 8];
const SKETCH_BACKGROUND = "#ffffff";
const MAX_EXPORT_EDGE = 1600;

/** One stroke: tool, colour, width and the list of points. Pure data, so undo is just popping the last item. */
export function newStroke(tool, color, width) {
  return { tool, color, width, points: [] };
}

/** Largest scale that keeps the longest edge within MAX_EXPORT_EDGE (never upscales). */
export function exportScale(width, height) {
  const longest = Math.max(width, height);
  return longest > MAX_EXPORT_EDGE ? MAX_EXPORT_EDGE / longest : 1;
}

/** Paints strokes onto a 2d context. The eraser paints background colour so exports stay opaque. */
export function paintStrokes(ctx, strokes, scale = 1) {
  ctx.save();
  ctx.fillStyle = SKETCH_BACKGROUND;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    ctx.strokeStyle = stroke.tool === "eraser" ? SKETCH_BACKGROUND : stroke.color;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = (stroke.tool === "eraser" ? stroke.width * 3 : stroke.width) * scale;
    const [first, ...rest] = stroke.points;
    if (!rest.length) {
      ctx.beginPath();
      ctx.arc(first.x * scale, first.y * scale, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(first.x * scale, first.y * scale);
    for (const point of rest) ctx.lineTo(point.x * scale, point.y * scale);
    ctx.stroke();
  }
  ctx.restore();
}

/** Canvas to PNG data URL (`data:image/png;base64,...`), the shape the prompt file part requires. */
export function exportSketchPng(strokes, width, height) {
  const scale = exportScale(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  paintStrokes(canvas.getContext("2d"), strokes, scale);
  return canvas.toDataURL("image/png");
}

/**
 * Opens the sketch dialog. Resolves with `{ dataUrl, width, height }` when the user attaches the drawing,
 * or null when they cancel or the canvas is empty.
 */
export function openSketchDialog() {
  return new Promise((resolve) => {
    const strokes = [];
    let tool = "pen";
    let color = SKETCH_COLORS[0];
    let width = SKETCH_WIDTHS[1];
    let current = null;

    const canvas = h("canvas", { class: "sketch-canvas", "aria-label": "绘图区域" });
    const toolButtons = new Map();
    const colorButtons = new Map();
    const widthButtons = new Map();

    const redraw = () => {
      const ctx = canvas.getContext("2d");
      paintStrokes(ctx, strokes, canvas.width / Math.max(1, canvas.clientWidth));
      attach.disabled = !strokes.length;
      undo.disabled = !strokes.length;
      clear.disabled = !strokes.length;
    };
    const syncControls = () => {
      for (const [name, button] of toolButtons) button.setAttribute("aria-pressed", String(name === tool));
      for (const [name, button] of colorButtons) button.setAttribute("aria-pressed", String(name === color));
      for (const [name, button] of widthButtons) button.setAttribute("aria-pressed", String(Number(name) === width));
    };
    const tools = [["pen", "画笔", "pen"], ["eraser", "橡皮", "eraser"]];
    const toolbar = h("div", { class: "sketch-toolbar" });
    for (const [name, label, iconName] of tools) {
      const button = h("button", { type: "button", class: "sketch-tool", title: label, "aria-label": label }, icon(iconName));
      button.addEventListener("click", () => { tool = name; syncControls(); });
      toolButtons.set(name, button);
      toolbar.append(button);
    }
    toolbar.append(h("span", { class: "sketch-sep" }));
    for (const value of SKETCH_COLORS) {
      const button = h("button", { type: "button", class: "sketch-color", title: value, "aria-label": `颜色 ${value}` });
      button.style.setProperty("--swatch", value);
      button.addEventListener("click", () => { color = value; tool = "pen"; syncControls(); });
      colorButtons.set(value, button);
      toolbar.append(button);
    }
    toolbar.append(h("span", { class: "sketch-sep" }));
    for (const value of SKETCH_WIDTHS) {
      const bar = h("i");
      bar.style.setProperty("height", `${value}px`);
      const button = h("button", { type: "button", class: "sketch-width", title: `线宽 ${value}`, "aria-label": `线宽 ${value}` }, bar);
      button.addEventListener("click", () => { width = value; syncControls(); });
      widthButtons.set(String(value), button);
      toolbar.append(button);
    }

    const undo = h("button", { type: "button", class: "sketch-text-btn", text: "撤销" });
    const clear = h("button", { type: "button", class: "sketch-text-btn", text: "清空" });
    const cancel = h("button", { type: "button", class: "ghost", text: "取消" });
    const attach = h("button", { type: "button", class: "primary", text: "附加图像" });
    toolbar.append(h("span", { class: "sketch-spacer" }), undo, clear);

    const dialog = h("div", { class: "sketch-dialog", role: "dialog", "aria-modal": "true", "aria-label": "绘图" },
      h("h2", { text: "绘图" }), toolbar, h("div", { class: "sketch-stage" }, canvas),
      h("div", { class: "sketch-actions" }, cancel, attach));
    const layer = h("div", { class: "sketch-layer" }, dialog);
    document.body.append(layer);

    const fit = () => {
      const stage = canvas.parentElement.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.style.setProperty("width", `${stage.width}px`);
      canvas.style.setProperty("height", `${stage.height}px`);
      canvas.width = Math.max(1, Math.round(stage.width * ratio));
      canvas.height = Math.max(1, Math.round(stage.height * ratio));
      redraw();
    };

    const point = (event) => {
      const box = canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button > 0) return;
      canvas.setPointerCapture?.(event.pointerId);
      current = newStroke(tool, color, width);
      current.points.push(point(event));
      strokes.push(current);
      redraw();
      event.preventDefault();
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!current) return;
      current.points.push(point(event));
      redraw();
    });
    const end = () => { current = null; };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);

    const previousFocus = document.activeElement;
    const finish = (value) => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", fit);
      layer.remove();
      previousFocus?.focus?.();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") { event.preventDefault(); strokes.pop(); redraw(); }
    };
    undo.addEventListener("click", () => { strokes.pop(); redraw(); });
    clear.addEventListener("click", () => { strokes.length = 0; redraw(); });
    cancel.addEventListener("click", () => finish(null));
    layer.addEventListener("pointerdown", (event) => { if (event.target === layer) finish(null); });
    attach.addEventListener("click", () => {
      if (!strokes.length) return;
      const box = canvas.getBoundingClientRect();
      finish({ dataUrl: exportSketchPng(strokes, box.width, box.height), width: Math.round(box.width), height: Math.round(box.height) });
    });
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", fit);

    syncControls();
    fit();
    canvas.focus?.();
  });
}
