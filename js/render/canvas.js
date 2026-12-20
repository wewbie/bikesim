// Canvas and camera -- js/render/canvas.js
// The map canvas, its pixel size, the world<->screen transform and rider picking.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cam, cfg, view,   // js/core/config.js,
  sim, ui,   // js/core/state.js,
} = BS;

// ---------------------------------------------------------------- rendering
const cv = document.getElementById("cv");
const ctx = cv.getContext("2d");

function resize() {
  view.pxRatio = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * view.pxRatio);
  cv.height = Math.round(h * view.pxRatio);
  view.wpx = w; view.hpx = h;
  // Portrait phone layout (#splitBar is only displayed there): the map strip
  // can be made short by dragging the split, so the fit follows the width
  // only -- otherwise shrinking the strip would shrink the junction too.
  const portrait = getComputedStyle(document.getElementById("splitBar")).display !== "none";
  view.scale = portrait ? w / (cfg.spawnDist * 1.85)
    : Math.min(w / (cfg.spawnDist * 1.85), h / (cfg.spawnDist * 1.5));
}
window.addEventListener("resize", resize);
// screen (CSS px) -> world (m), inverse of the draw transform
function screenToWorld(clientX, clientY) {
  const r = cv.getBoundingClientRect();
  return [(clientX - r.left - view.wpx / 2 - cam.x) / (view.scale * cam.zoom),
          (clientY - r.top - view.hpx / 2 - cam.y) / (view.scale * cam.zoom)];
}
function pickBike(e) {
  const [wx, wy] = screenToWorld(e.clientX, e.clientY);
  let best = null, bd = Infinity;
  for (const b of sim.bikes) {
    const d = Math.hypot(b.x - wx, b.y - wy);
    if (d < bd) { bd = d; best = b; }
  }
  // within ~12 px of the click (never smaller than 0.7 m so zoomed-out
  // picking still works in a crowd); clicking the selected rider deselects
  const pickR = Math.max(0.7, 12 / (view.scale * cam.zoom));
  ui.selectedBike = (best && bd < pickR && best !== ui.selectedBike) ? best : null;
}

// Published for other modules:
BS.ctx = ctx; BS.cv = cv; BS.pickBike = pickBike; BS.resize = resize; BS.screenToWorld = screenToWorld;
})(window.BikeSim = window.BikeSim || {});
