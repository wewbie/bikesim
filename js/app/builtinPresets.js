// Built-in scenario presets -- js/app/builtinPresets.js
// Presets that ship with the simulator, so they are available in every browser
// and online (saved presets live only in this browser's localStorage).
//
// Format = what the "Save current" button writes ({ name, roads, cfg }); they
// are loaded through the same applySnapshot() as saved presets, so anything
// saved in the UI can be pasted here verbatim. It is a JS file rather than
// .json files because the page runs from file:// and GitHub Pages, where
// fetching separate files is blocked / cache-prone.
(function (BS) {
"use strict";

const BUILTIN_PRESETS = [
  {
    // Three-arm junction measured on site ("6教" building): timed demand
    // schedule with a surge to 144 /min on R2, no signals, advisory-free.
    // Same content as tools/laneab/preset-6-55-3-real-3.json.
    name: "6教",
    roads: 3,
    cfg: {
      roadAngles: [0, 90, 180],
      roadInW: [3.4, 4, 3.4],
      roadOutW: [3.4, 4, 3.4],
      roadHalfWidths: [3.4, 4, 3.4],
      roadRates: [39, 144, 65],
      demandOn: true,
      demandPhases: [
        { dur: 240, rates: [39, 20, 65] },
        { dur: 360, rates: [39, 144, 35] },
        { dur: 120, rates: [39, 144, 65] },
        { dur: 120, rates: [20, 60, 30] },
        { dur: 20, rates: [3, 6, 6] },
      ],
      roadPhase: [0, 1, 0],
      phases: [{ green: 18 }, { green: 18 }],
      turnPct: [[0, 30, 70], [30, 0, 70], [30, 70, 0]],
      slipUsagePct: 100,
      wrongWayPct: 30,
      wwQueue: 5,
      slipLanes: [],
      junctionHalf: 6,
      spawnDist: 55,
      cruiseKmh: 16,
      bikeLen: 2,
      bikeWid: 0.3,
      safeGap: 1.5,
      straightenPct: 100,
      discipline: 90,
      pedRate: 0,
      sharedSpace: false,
      lightsOn: false,
      yellowT: 3,
      clearT: 1,
      actuated: true,
      advisory: false,
    },
  },
];

// Published for other modules:
BS.BUILTIN_PRESETS = BUILTIN_PRESETS;
// The scenario the page opens with (js/main.js applies it at startup; the
// guided tour is left alone, it brings its own).
BS.DEFAULT_PRESET = "6教";
})(window.BikeSim = window.BikeSim || {});
