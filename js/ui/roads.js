// Road rows -- js/ui/roads.js
// Per-road inputs: angle, demand, carriageway widths, green phase.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  clamp,   // js/core/util.js,
  geometryChanged,   // js/sim/engine.js,
  rebuildApproaches,   // js/geometry/approaches.js,
} = BS;

// js/ui/controls.js
// and this module call each other, so it loads later and these are looked up on
// BS when called:
function rebuildPhaseRows(...args) { return BS.rebuildPhaseRows(...args); }

// dynamic per-road sections: angle + demand + width
const roadRows = document.getElementById("roadRows");
function rebuildRoadRows() {
  roadRows.innerHTML = "";
  cfg.roadAngles.forEach((deg, i) => {
    const det = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = `Road ${i + 1}`;
    det.appendChild(sum);
    const mkRow = (label, unit, min, max, step, val, onSet) => {
      const r = document.createElement("div");
      r.className = "row";
      r.innerHTML =
        `<label>${label}</label>` +
        `<input type="number" min="${min}" max="${max}" step="${step}" value="${val}">` +
        `<span class="unit">${unit}</span>`;
      const el = r.querySelector("input");
      el.addEventListener("input", () => {
        const v = parseFloat(el.value);
        if (!isNaN(v)) onSet(v);
      });
      det.appendChild(r);
    };
    mkRow("Angle", "&deg;", 0, 359, 5, deg,
      v => { cfg.roadAngles[i] = clamp(v, 0, 359); geometryChanged(); });
    mkRow("Demand", "/min", 0, 600, 5, cfg.roadRates[i],
      v => { cfg.roadRates[i] = clamp(v, 0, 600); });
    // the two carriageways of a road may differ in width: `in` carries the
    // traffic entering the junction from it, `out` the traffic leaving on it
    const setW = v => {
      cfg.roadInW[i] = clamp(cfg.roadInW[i], 1, 30);
      cfg.roadOutW[i] = clamp(cfg.roadOutW[i], 1, 30);
      rebuildApproaches();
    };
    mkRow("In lane width", "m", 1, 30, 0.5, cfg.roadInW[i],
      v => { cfg.roadInW[i] = v; setW(); });
    mkRow("Out lane width", "m", 1, 30, 0.5, cfg.roadOutW[i],
      v => { cfg.roadOutW[i] = v; setW(); });
    mkRow("Green phase", "", 1, Math.max(1, cfg.phases.length), 1,
      (cfg.roadPhase[i] ?? 0) + 1,
      v => {
        cfg.roadPhase[i] = clamp(Math.round(v) - 1, 0, Math.max(0, cfg.phases.length - 1));
        rebuildPhaseRows();
      });
    roadRows.appendChild(det);
  });
}

// Published for other modules:
BS.rebuildRoadRows = rebuildRoadRows;
})(window.BikeSim = window.BikeSim || {});
