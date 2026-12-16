// Conflict heatmap grid -- js/sim/heat.js
// Cumulative conflict heat over a coarse grid of the map.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
} = BS;

// ---- conflict heatmap: a coarse grid over the map accumulates "heat"
// wherever bikes conflict -- negotiated standoffs (who-yields-to-whom
// fights) and actual bike-to-bike contact. Heat is CUMULATIVE: nothing
// decays, so the map is the total conflict history of the whole run.
// Colors normalize against the hottest cell ever recorded (heatPeak), so
// the gradient stays readable no matter how much has piled up.
const HEAT_CELL = 0.6;                       // m per grid cell (fine: crisp hot spots)
const HEAT_MAX = 8;                          // color-scale floor: early events don't
                                             // over-contrast before the peak builds
// One object, because the grid is REBUILT when the entry-road length changes
// (rebuildHeatGrid) while other modules keep reading it.
const heat = {
  half: 0,                  // grid spans [-half, +half] on both axes
  n: 0,                     // cells per side
  cells: null,              // cumulative heat per cell
  peak: 0,                  // hottest cell ever recorded
  cv: null, ctx: null, img: null,   // offscreen raster (lazy)
};
rebuildHeatGrid();          // function declarations are hoisted: this is the initial grid

// the grid tracks the entry-road length: rebuild when the road length changes
// (accumulated heat is cleared -- the geometry it mapped onto is gone anyway)
function rebuildHeatGrid() {
  heat.half = cfg.spawnDist + 5;
  heat.n = Math.ceil((heat.half * 2) / HEAT_CELL);
  heat.cells = new Float32Array(heat.n * heat.n);
  heat.peak = 0;
  heat.cv = null; heat.ctx = null; heat.img = null;   // re-rasterized on next draw
}
function heatIdx(x, y) {
  const i = Math.floor((x + heat.half) / HEAT_CELL);
  const j = Math.floor((y + heat.half) / HEAT_CELL);
  return (i < 0 || j < 0 || i >= heat.n || j >= heat.n) ? -1 : i + j * heat.n;
}
function addHeat(x, y, amt) {
  const k = heatIdx(x, y);
  if (k >= 0) {
    heat.cells[k] += amt;
    if (heat.cells[k] > heat.peak) heat.peak = heat.cells[k];
  }
}

// Published for other modules:
BS.addHeat = addHeat; BS.HEAT_MAX = HEAT_MAX; BS.heat = heat; BS.rebuildHeatGrid = rebuildHeatGrid;
})(window.BikeSim = window.BikeSim || {});
