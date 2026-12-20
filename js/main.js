// Entry point -- js/main.js
// Startup and the animation loop. Must be the last script in index.html.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  step,   // js/sim/engine.js,
  draw,   // js/render/scene.js,
  drawMonitors,   // js/app/monitor.js,
  rebuildApproaches,   // js/geometry/approaches.js,
  makeDefaultRow,   // js/routing/turns.js,
  rebuildRoadRows,   // js/ui/roads.js,
  rebuildTurnRows,   // js/ui/turns.js,
  rebuildPhaseRows, syncLightsBtn,   // js/ui/controls.js,
  rebuildDemandRows,   // js/ui/demand.js,
  validateSlipLanes,   // js/ui/slipLanes.js,
  initSpawners,   // js/sim/spawner.js,
  resize,   // js/render/canvas.js,
  sim,   // js/core/state.js,
  DEFAULT_PRESET, loadPreset,   // js/app/builtinPresets.js, js/app/presets.js
} = BS;

// ---------------------------------------------------------------- main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (!cfg.paused) {
    // substep so fast-forward stays stable
    const total = dt * cfg.simSpeed;
    const n = Math.max(1, Math.ceil(total / 0.033));
    for (let i = 0; i < n; i++) step(total / n);
  }
  draw();
  if (clearedBox.open || rateBox.open) drawMonitors();
  document.getElementById("stActive").textContent = sim.bikes.length;
  document.getElementById("stCleared").textContent = sim.cleared;
  document.getElementById("stWaiting").textContent = sim.bikes.filter(b => b.waitingRed).length;
  document.getElementById("stPeds").textContent = sim.peds.length;
  document.getElementById("stWW").textContent = sim.wwCrossings;
  document.getElementById("stWWC").textContent = sim.wwContacts;
  requestAnimationFrame(frame);
}
rebuildApproaches();
cfg.turnPct = cfg.roadAngles.map((_, i) => makeDefaultRow(i));
rebuildRoadRows();
rebuildTurnRows();
rebuildPhaseRows();
rebuildDemandRows();
validateSlipLanes();
initSpawners();
resize();
syncLightsBtn();
// The page opens on a real scenario rather than the built-in 4-road default.
// Skipped for the guided tour (?tour=1), which brings its own preset.
if (!/[?&]tour=/.test(location.search)) loadPreset(DEFAULT_PRESET);
requestAnimationFrame(frame);

// Published for other modules:
BS.frame = frame;
})(window.BikeSim = window.BikeSim || {});
