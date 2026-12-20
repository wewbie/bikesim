// Scenario controls -- js/ui/controls.js
// Number inputs, checkboxes, the signal phase editor and the toggle buttons.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  bindNum,   // js/ui/helpers.js,
  cfg, updateBikeGeom,   // js/core/config.js,
  rebuildDemandRows,   // js/ui/demand.js,
  APPS, rebuildApproaches,   // js/geometry/approaches.js,
  makeDefaultRow,   // js/routing/turns.js,
  rebuildRoadRows,   // js/ui/roads.js,
  rebuildTurnRows,   // js/ui/turns.js,
  validateSlipLanes,   // js/ui/slipLanes.js,
  reset,   // js/sim/engine.js,
  clamp,   // js/core/util.js,
  rebuildHeatGrid,   // js/sim/heat.js,
  resize,   // js/render/canvas.js,
  light,   // js/signals/light.js,
} = BS;

bindNum("roadCount",
  () => cfg.roadAngles.length,
  n => {
    const oldRates = cfg.roadRates, oldW = cfg.roadHalfWidths,
          oldIn = cfg.roadInW, oldOut = cfg.roadOutW;
    cfg.roadAngles = Array.from({ length: n }, (_, i) => i * 360 / n);
    cfg.roadRates = Array.from({ length: n }, (_, i) => oldRates[i] ?? 30);
    // demand phases carry their own per-road rates: resize them the same way
    for (const ph of cfg.demandPhases) {
      const oldPr = ph.rates;
      ph.rates = Array.from({ length: n }, (_, i) => oldPr?.[i] ?? oldRates[i] ?? 30);
    }
    rebuildDemandRows();
    cfg.roadInW = Array.from({ length: n }, (_, i) => oldIn?.[i] ?? oldW[i] ?? 3.5);
    cfg.roadOutW = Array.from({ length: n }, (_, i) => oldOut?.[i] ?? oldW[i] ?? 3.5);
    cfg.roadHalfWidths = Array.from({ length: n }, (_, i) => oldW[i] ?? 3.5);
    // fresh signal plan: classic two-phase (opposite roads together)
    cfg.roadPhase = Array.from({ length: n }, (_, i) => i % 2);
    cfg.phases = [{ green: 18 }, { green: 18 }];
    rebuildApproaches();
    cfg.turnPct = cfg.roadAngles.map((_, i) => makeDefaultRow(i));
    rebuildRoadRows();
    rebuildTurnRows();
    rebuildPhaseRows();
    validateSlipLanes();
    reset();
  });
bindNum("junction", () => cfg.junctionHalf, v => cfg.junctionHalf = v);
// entry-road length: new routes/spawns pick it up immediately; existing
// bikes past the new end despawn naturally. Heat grid + map scale re-fit.
function setSpawnDist(v) {
  cfg.spawnDist = clamp(Math.round(v), 25, 150);
  rebuildHeatGrid();
  resize();
}
bindNum("spawnDist", () => cfg.spawnDist, setSpawnDist);
bindNum("cruise", () => cfg.cruiseKmh, v => cfg.cruiseKmh = v);
bindNum("safeGap", () => cfg.safeGap, v => cfg.safeGap = v);
bindNum("bikeLen", () => cfg.bikeLen, v => { cfg.bikeLen = v; updateBikeGeom(); });
bindNum("bikeWid", () => cfg.bikeWid, v => cfg.bikeWid = v);
bindNum("straightenPct", () => cfg.straightenPct, v => cfg.straightenPct = v);
bindNum("yellowT", () => cfg.yellowT, v => cfg.yellowT = v);
bindNum("clearT", () => cfg.clearT, v => cfg.clearT = v);
// Speed slider. The track is logarithmic (0.1x at the left end, 1x in the
// middle, 10x at the right) so the everyday range around 1x gets half the
// travel instead of 9% of it; the result snaps to the old 0.05 steps.
const speedValEl = document.getElementById("simSpeedVal");
bindNum("simSpeed", () => cfg.simSpeed, v => cfg.simSpeed = v, {
  enc: v => Math.round(50 * Math.log10(Math.max(v, 0.1) / 0.1)),
  dec: s => +((0.1 * Math.pow(10, s / 50) / 0.05).toFixed(0) * 0.05).toFixed(2),
  label: v => { speedValEl.textContent = (+v.toFixed(2)) + "×"; },
});
bindNum("pedRate", () => cfg.pedRate, v => cfg.pedRate = v);
document.getElementById("sharedSpace").addEventListener("change", e => {
  cfg.sharedSpace = e.target.checked;
  // a shared space has no signals (as in the footage): switching the mode on
  // turns the lights off; turning it off does not switch them back on
  if (cfg.sharedSpace && cfg.lightsOn) {
    cfg.lightsOn = false;
    syncLightsBtn();
  }
});
document.getElementById("sharedSpace").checked = cfg.sharedSpace;

// ---- signal phase editor: one row per phase (green duration + which roads
// serve + remove), membership comes from each road's "Green phase" input
const phaseRows = document.getElementById("phaseRows");
function rebuildPhaseRows() {
  phaseRows.innerHTML = "";
  cfg.phases.forEach((ph, k) => {
    const roads = APPS.filter((A, i) => (cfg.roadPhase[i] ?? 0) === k)
      .map(A => "R" + (A.i + 1)).join(", ") || "no roads";
    const r = document.createElement("div");
    r.className = "row";
    r.innerHTML =
      `<label>Phase ${k + 1}<br><span style="color:var(--dim);font-size:11px">${roads}</span></label>` +
      `<input type="number" min="1" max="120" step="1" value="${ph.green}">` +
      `<span class="unit">s</span>`;
    const el = r.querySelector("input");
    el.addEventListener("input", () => {
      const v = parseFloat(el.value);
      if (!isNaN(v)) ph.green = clamp(v, 1, 120);
    });
    const del = document.createElement("button");
    del.textContent = "✕";
    del.title = "Remove phase";
    del.addEventListener("click", () => {
      if (cfg.phases.length <= 1) return;
      cfg.phases.splice(k, 1);
      // remap memberships: later phases shift down, this phase's roads -> 1
      cfg.roadPhase = cfg.roadPhase.map(p => p > k ? p - 1 : (p === k ? 0 : p));
      light.idx = Math.min(light.idx, cfg.phases.length - 1);
      light.sub = "green"; light.t = 0;
      rebuildPhaseRows();
      rebuildRoadRows();
    });
    r.appendChild(del);
    phaseRows.appendChild(r);
  });
}
document.getElementById("addPhase").addEventListener("click", () => {
  if (cfg.phases.length >= 8) return;
  cfg.phases.push({ green: 15 });
  rebuildPhaseRows();
  rebuildRoadRows();
});

document.getElementById("lightsOn").addEventListener("change", e => {
  cfg.lightsOn = e.target.checked; syncLightsBtn();
});
document.getElementById("actuated").addEventListener("change",
  e => cfg.actuated = e.target.checked);
document.getElementById("advisory").addEventListener("change",
  e => cfg.advisory = e.target.checked);
bindNum("discipline", () => cfg.discipline, v => cfg.discipline = v);
bindNum("slipUsage", () => cfg.slipUsagePct, v => cfg.slipUsagePct = v);
// wrong-way riding: the share is drawn per rider at spawn (live for new
// riders), the queue threshold is read on every check (live for everyone)
bindNum("wrongWayPct", () => cfg.wrongWayPct, v => cfg.wrongWayPct = v);
bindNum("wwQueue", () => cfg.wwQueue, v => cfg.wwQueue = Math.round(v));
const lightsBtn = document.getElementById("lightsBtn");
function syncLightsBtn() {
  lightsBtn.textContent = cfg.lightsOn ? "Lights: ON" : "Lights: off";
  lightsBtn.classList.toggle("on", cfg.lightsOn);
  document.getElementById("lightsOn").checked = cfg.lightsOn;
  document.getElementById("actuated").checked = cfg.actuated;
  document.getElementById("advisory").checked = cfg.advisory;
}
lightsBtn.addEventListener("click", () => { cfg.lightsOn = !cfg.lightsOn; syncLightsBtn(); });
const pathsBtn = document.getElementById("pathsBtn");
pathsBtn.addEventListener("click", () => {
  cfg.showPaths = !cfg.showPaths;
  pathsBtn.classList.toggle("on", cfg.showPaths);
});
const heatBtn = document.getElementById("heatBtn");
heatBtn.addEventListener("click", () => {
  cfg.showHeat = !cfg.showHeat;
  heatBtn.classList.toggle("on", cfg.showHeat);
});
const bikesBtn = document.getElementById("bikesBtn");
bikesBtn.addEventListener("click", () => {
  cfg.showBikes = !cfg.showBikes;
  bikesBtn.classList.toggle("on", cfg.showBikes);
});
const speedBtn = document.getElementById("speedBtn");
speedBtn.addEventListener("click", () => {
  cfg.showSpeeds = !cfg.showSpeeds;
  speedBtn.classList.toggle("on", cfg.showSpeeds);
});
const turnsBtn = document.getElementById("turnsBtn");
turnsBtn.addEventListener("click", () => {
  cfg.showTurns = !cfg.showTurns;
  turnsBtn.classList.toggle("on", cfg.showTurns);
});
const wwBtn = document.getElementById("wwBtn");
wwBtn.addEventListener("click", () => {
  cfg.showWWMark = !cfg.showWWMark;
  wwBtn.classList.toggle("on", cfg.showWWMark);
});
const pauseBtn = document.getElementById("pauseBtn");
pauseBtn.addEventListener("click", () => {
  cfg.paused = !cfg.paused;
  pauseBtn.textContent = cfg.paused ? "Resume" : "Pause";
  pauseBtn.classList.toggle("on", cfg.paused);
});
document.getElementById("resetBtn").addEventListener("click", reset);

// Published for other modules:
BS.bikesBtn = bikesBtn; BS.heatBtn = heatBtn; BS.lightsBtn = lightsBtn; BS.pauseBtn = pauseBtn; BS.rebuildPhaseRows = rebuildPhaseRows; BS.setSpawnDist = setSpawnDist; BS.speedBtn = speedBtn; BS.syncLightsBtn = syncLightsBtn; BS.turnsBtn = turnsBtn; BS.wwBtn = wwBtn;
})(window.BikeSim = window.BikeSim || {});
