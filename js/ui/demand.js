// Demand schedule -- js/ui/demand.js
// The time-phased demand editor.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  clamp,   // js/core/util.js,
  APPS,   // js/geometry/approaches.js,
} = BS;

// ---- demand schedule UI: per-phase duration + per-road rates + remove.
// The checkbox arms the schedule; phases loop in list order.
const demandRows = document.getElementById("demandRows");
const demandStatus = document.getElementById("demandStatus");
function syncDemandUI() {
  document.getElementById("demandOn").checked = cfg.demandOn;
  demandStatus.hidden = !cfg.demandOn || cfg.demandPhases.length === 0;
}
function rebuildDemandRows() {
  demandRows.innerHTML = "";
  cfg.demandPhases.forEach((ph, k) => {
    const det = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = `Phase ${k + 1}`;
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
    mkRow("Duration", "s", 5, 3600, 5, ph.dur,
      v => { ph.dur = clamp(v, 5, 3600); });
    APPS.forEach((A, i) => {
      mkRow(`&rarr; Road ${i + 1}`, "/min", 0, 600, 5, ph.rates[i] ?? 0,
        v => { ph.rates[i] = clamp(v, 0, 600); });
    });
    const rm = document.createElement("button");
    rm.textContent = "✕ Remove phase";
    rm.addEventListener("click", () => {
      cfg.demandPhases.splice(k, 1);
      rebuildDemandRows();
      syncDemandUI();
    });
    det.appendChild(rm);
    demandRows.appendChild(det);
  });
  syncDemandUI();
}
document.getElementById("demandOn").addEventListener("change", e => {
  cfg.demandOn = e.target.checked;
  syncDemandUI();
});
document.getElementById("addDemandPhase").addEventListener("click", () => {
  if (cfg.demandPhases.length >= 8) return;
  cfg.demandPhases.push({ dur: 120, rates: cfg.roadRates.map(r => r) });
  rebuildDemandRows();
});

// Published for other modules:
BS.rebuildDemandRows = rebuildDemandRows;
})(window.BikeSim = window.BikeSim || {});
