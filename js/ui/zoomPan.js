// Map interaction -- js/ui/zoomPan.js
// Zoom, pan and the keyboard shortcuts.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cam, view,   // js/core/config.js,
  clamp,   // js/core/util.js,
  cv, pickBike, resize, screenToWorld,   // js/render/canvas.js,
  endLaneDraw, setSlipHint,   // js/ui/slipLanes.js,
  bikesBtn, heatBtn, lightsBtn, pauseBtn, speedBtn, turnsBtn, wwBtn,   // js/ui/controls.js,
  reset,   // js/sim/engine.js,
  ui,   // js/core/state.js,
} = BS;

// ---- map zoom & pan
const zoomVal = document.getElementById("zoomVal");
function updateZoomVal() { zoomVal.textContent = Math.round(cam.zoom * 100) + "%"; }
function setZoom(nz, px = 0, py = 0) {
  // keep the world point under screen offset (px,py) fixed while zooming
  nz = clamp(nz, 0.3, 12);
  const eff = nz / cam.zoom;
  cam.x = px - (px - cam.x) * eff;
  cam.y = py - (py - cam.y) * eff;
  cam.zoom = nz;
  updateZoomVal();
}
cv.addEventListener("wheel", e => {
  e.preventDefault();
  const r = cv.getBoundingClientRect();
  setZoom(cam.zoom * Math.exp(-e.deltaY * 0.0015),
          e.clientX - r.left - view.wpx / 2,
          e.clientY - r.top - view.hpx / 2);
}, { passive: false });
let panning = false, lastPX = 0, lastPY = 0;
let downX = 0, downY = 0;
cv.addEventListener("mousedown", e => {
  if (ui.laneDraw) {
    // placing a lane point: pan/pick are suspended while drawing (zoom
    // and right-drag-free; scroll still works)
    const [wx, wy] = screenToWorld(e.clientX, e.clientY);
    ui.laneDraw.pts.push([wx, wy]);
    setSlipHint("");   // a fresh point answers the previous validation error
    return;
  }
  panning = true; downX = e.clientX; downY = e.clientY; lastPX = e.clientX; lastPY = e.clientY;
});
window.addEventListener("mousemove", e => {
  if (ui.laneDraw) { ui.mouseW = screenToWorld(e.clientX, e.clientY); return; }
  if (!panning) return;
  cam.x += e.clientX - lastPX;
  cam.y += e.clientY - lastPY;
  lastPX = e.clientX; lastPY = e.clientY;
});
window.addEventListener("mouseup", e => {
  if (!panning) return;
  panning = false;
  // a barely-moved press is a PICK, not a pan: select the nearest rider
  if (Math.hypot(e.clientX - downX, e.clientY - downY) < 4) pickBike(e);
});

// ---- touch (phones): one finger pans, two fingers pinch-zoom around their
// midpoint. Touch events with preventDefault() also switch off the
// compatibility mouse events, so nothing below runs twice.
let pinch = null;   // { d0, zoom0, px, py, cx, cy }: start span / zoom, anchor offset, client mid
function canvasOffset(t) {
  const r = cv.getBoundingClientRect();
  return [t.clientX - r.left - view.wpx / 2, t.clientY - r.top - view.hpx / 2];
}
function lanePoint(t) {
  const [wx, wy] = screenToWorld(t.clientX, t.clientY);
  ui.laneDraw.pts.push([wx, wy]);
  setSlipHint("");   // a fresh point answers the previous validation error
}
cv.addEventListener("touchstart", e => {
  e.preventDefault();
  const t = e.touches;
  if (ui.laneDraw) { lanePoint(t[0]); return; }
  if (t.length >= 2) {
    panning = false;
    pinch = { d0: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY),
              zoom0: cam.zoom, px: 0, py: 0, cx: 0, cy: 0 };
    // anchor = midpoint of the two fingers, in canvas-centre offsets
    const mx = (t[0].clientX + t[1].clientX) / 2, my = (t[0].clientY + t[1].clientY) / 2;
    pinch.cx = mx; pinch.cy = my;
    [pinch.px, pinch.py] = canvasOffset({ clientX: mx, clientY: my });
    return;
  }
  panning = true; downX = t[0].clientX; downY = t[0].clientY; lastPX = downX; lastPY = downY;
}, { passive: false });
cv.addEventListener("touchmove", e => {
  e.preventDefault();
  const t = e.touches;
  if (ui.laneDraw) { ui.mouseW = screenToWorld(t[0].clientX, t[0].clientY); return; }
  if (pinch) {
    if (t.length < 2) return;
    const d = Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mx = (t[0].clientX + t[1].clientX) / 2, my = (t[0].clientY + t[1].clientY) / 2;
    // zoom about the ORIGINAL midpoint (in canvas offsets), and follow the
    // midpoint with the increment since the last event
    setZoom(pinch.zoom0 * d / pinch.d0, pinch.px, pinch.py);
    cam.x += mx - pinch.cx; cam.y += my - pinch.cy;
    pinch.cx = mx; pinch.cy = my;
    return;
  }
  if (!panning) return;
  cam.x += t[0].clientX - lastPX;
  cam.y += t[0].clientY - lastPY;
  lastPX = t[0].clientX; lastPY = t[0].clientY;
}, { passive: false });
function touchEnd(e) {
  const t = e.touches;   // fingers still down
  if (pinch && t.length < 2) pinch = null;
  if (t.length === 1) {   // pinch released to one finger: continue as a pan
    panning = true; lastPX = t[0].clientX; lastPY = t[0].clientY; downX = lastPX; downY = lastPY;
    return;
  }
  if (t.length === 0 && panning && !ui.laneDraw) {
    panning = false;
    const c = e.changedTouches[0];
    if (Math.hypot(c.clientX - downX, c.clientY - downY) < 10) pickBike(c);   // tap = pick
  }
}
cv.addEventListener("touchend", touchEnd);
cv.addEventListener("touchcancel", () => { panning = false; pinch = null; });
document.getElementById("zoomIn").addEventListener("click", () => setZoom(cam.zoom * 1.3));
document.getElementById("zoomOut").addEventListener("click", () => setZoom(cam.zoom / 1.3));
document.getElementById("zoomFit").addEventListener("click", () => {
  cam.zoom = 1; cam.x = 0; cam.y = 0; updateZoomVal();
});

// ---- map / panel split (portrait phone layout only; the handle is hidden
// otherwise). The map height is the --split fraction of the window height,
// kept in a CSS variable so the layout lives entirely in the stylesheet.
const splitBar = document.getElementById("splitBar");
const SPLIT_DEF = 40, SPLIT_MIN = 20, SPLIT_MAX = 70;   // % of window height
let splitDragging = false;
function setSplit(pct) {
  pct = Math.round(clamp(pct, SPLIT_MIN, SPLIT_MAX));
  document.documentElement.style.setProperty("--split", pct + "%");
  resize();   // the canvas element just changed size
}
splitBar.addEventListener("pointerdown", e => {
  splitDragging = true;
  splitBar.classList.add("on");
  splitBar.setPointerCapture(e.pointerId);
  e.preventDefault();
});
splitBar.addEventListener("pointermove", e => {
  if (splitDragging) setSplit(e.clientY / window.innerHeight * 100);
});
splitBar.addEventListener("pointerup", () => { splitDragging = false; splitBar.classList.remove("on"); });
splitBar.addEventListener("pointercancel", () => { splitDragging = false; splitBar.classList.remove("on"); });
splitBar.addEventListener("dblclick", () => setSplit(SPLIT_DEF));
window.addEventListener("keydown", e => {
  if (e.target instanceof HTMLInputElement) return;   // don't hijack typing
  if (e.code === "Space") { e.preventDefault(); pauseBtn.click(); }
  if (e.key === "Escape" && ui.laneDraw) { endLaneDraw(false); return; }
  if (e.key === "Enter" && ui.laneDraw) { endLaneDraw(true); return; }
  if (e.key === "Escape") ui.selectedBike = null;
  if (e.key === "l") lightsBtn.click();
  if (e.key === "r") reset();
  if (e.key === "h") heatBtn.click();
  if (e.key === "b") bikesBtn.click();
  if (e.key === "s") speedBtn.click();
  if (e.key === "t") turnsBtn.click();
  if (e.key === "w") wwBtn.click();
});
})(window.BikeSim = window.BikeSim || {});
