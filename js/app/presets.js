// Scenario presets -- js/app/presets.js
// Saving and loading whole scenarios in localStorage.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  BUILTIN_PRESETS,   // js/app/builtinPresets.js,
  cfg, updateBikeGeom,   // js/core/config.js,
  clamp,   // js/core/util.js,
  rebuildPhaseRows, setSpawnDist, syncLightsBtn,   // js/ui/controls.js,
  rebuildApproaches,   // js/geometry/approaches.js,
  rebuildSlipList, validateSlipLanes,   // js/ui/slipLanes.js,
  autoLaneRaw, isRightTurn, laneBlockedByRoad, makeLane,   // js/routing/slipLane.js,
  rebuildRoadRows,   // js/ui/roads.js,
  rebuildTurnRows,   // js/ui/turns.js,
  rebuildDemandRows,   // js/ui/demand.js,
  refreshNumInputs,   // js/ui/helpers.js,
  reset,   // js/sim/engine.js,
} = BS;

// ---------------------------------------------------------------- scenario presets
// A preset snapshots everything that DEFINES a scenario (geometry, demand,
// turn shares, slip lanes, signal plan, rider behavior) into localStorage.
// Runtime state (bikes, camera, pause, sim speed) is NOT saved.
const PRESET_KEY = "bikeSimPresets_v1";
const presetNameIn = document.getElementById("presetName");
const presetSel = document.getElementById("presetSel");

function loadStore() {
  try { return JSON.parse(localStorage.getItem(PRESET_KEY)) || []; }
  catch { return []; }
}
function saveStore(list) {
  try { localStorage.setItem(PRESET_KEY, JSON.stringify(list)); }
  catch { alert("Could not save preset: browser storage unavailable."); }
}
function addOption(group, value, text) {
  const o = document.createElement("option");
  o.value = value; o.textContent = text;
  group.appendChild(o);
}
function addGroup(label) {
  const g = document.createElement("optgroup");
  g.label = label;
  presetSel.appendChild(g);
  return g;
}
// Built-in presets on top, this browser's saved presets underneath. A saved
// preset cannot take a built-in's name, so names stay unambiguous.
function rebuildPresetSel() {
  const list = loadStore();
  presetSel.innerHTML = "";
  const gb = addGroup("Built-in");
  for (const p of BUILTIN_PRESETS) addOption(gb, p.name, `${p.name} (${p.roads} roads)`);
  const gs = addGroup("My scenarios");
  if (!list.length) {
    addOption(gs, "", "(no saved scenarios)");
    return;
  }
  for (const p of list) addOption(gs, p.name, `${p.name} (${p.roads} roads)`);
}
const builtinByName = name => BUILTIN_PRESETS.find(p => p.name === name);

// deep copy of the scenario-defining config
function snapshotCfg() {
  return {
    roadAngles: cfg.roadAngles.slice(),
    roadInW: cfg.roadInW.slice(),
    roadOutW: cfg.roadOutW.slice(),
    roadHalfWidths: cfg.roadHalfWidths.slice(),
    roadRates: cfg.roadRates.slice(),
    demandOn: cfg.demandOn,
    // demand phases round-trip duration + per-road rates
    demandPhases: cfg.demandPhases.map(p => ({
      dur: p.dur,
      rates: (p.rates || []).map(r => r),
    })),
    roadPhase: cfg.roadPhase.slice(),
    phases: cfg.phases.map(p => ({ green: p.green })),
    turnPct: cfg.turnPct.map(r => r.slice()),
    slipUsagePct: cfg.slipUsagePct,
    wrongWayPct: cfg.wrongWayPct,
    wwQueue: cfg.wwQueue,
    // lanes round-trip their whole polyline (rounded to cm -- plenty)
    slipLanes: cfg.slipLanes.map(s => ({
      from: s.from, to: s.to, auto: s.auto,
      pts: s.pts.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)]),
    })),
    junctionHalf: cfg.junctionHalf,
    spawnDist: cfg.spawnDist,
    cruiseKmh: cfg.cruiseKmh,
    bikeLen: cfg.bikeLen,
    bikeWid: cfg.bikeWid,
    safeGap: cfg.safeGap,
    straightenPct: cfg.straightenPct,
    strictRoutes: cfg.discipline >= 85,   // legacy field for older presets
    discipline: cfg.discipline,
    pedRate: cfg.pedRate,
    sharedSpace: cfg.sharedSpace,
    lightsOn: cfg.lightsOn,
    yellowT: cfg.yellowT,
    clearT: cfg.clearT,
    actuated: cfg.actuated,
    advisory: cfg.advisory,
  };
}

// replace the whole scenario with a snapshot (clamped + padded defensively,
// so presets saved with older/different road counts still load)
function applySnapshot(s) {
  const n = clamp(s.roadAngles?.length ?? 4, 2, 8);
  cfg.roadAngles = Array.from({ length: n }, (_, i) => clamp(s.roadAngles[i] ?? i * 360 / n, 0, 359));
  cfg.roadRates = Array.from({ length: n }, (_, i) => clamp(s.roadRates?.[i] ?? 6, 0, 600));
  // demand schedule: presets from before it existed load with it off; known
  // phases are kept, their rates padded/clamped to the current road count
  cfg.demandOn = !!s.demandOn && Array.isArray(s.demandPhases) && s.demandPhases.length > 0;
  cfg.demandPhases = (Array.isArray(s.demandPhases) ? s.demandPhases : []).slice(0, 8)
    .map(p => ({
      dur: clamp(p?.dur ?? 120, 5, 3600),
      rates: Array.from({ length: n }, (_, i) => clamp(p?.rates?.[i] ?? 0, 0, 600)),
    }));
  // carriageway widths; presets from before index_3_8 only know one width
  // per road (a half-width), which becomes both of its carriageways. The
  // 60 cap only matters to such a preset: it keeps its old geometry on load
  // (the panel clamps to 30 on the next edit)
  cfg.roadInW = Array.from({ length: n }, (_, i) =>
    clamp(s.roadInW?.[i] ?? s.roadHalfWidths?.[i] ?? 3.5, 1, 60));
  cfg.roadOutW = Array.from({ length: n }, (_, i) =>
    clamp(s.roadOutW?.[i] ?? s.roadHalfWidths?.[i] ?? 3.5, 1, 60));
  cfg.roadHalfWidths = Array.from({ length: n }, (_, i) => clamp(s.roadHalfWidths?.[i] ?? 3.5, 1, 60));
  cfg.phases = (s.phases?.length ? s.phases : [{ green: 18 }, { green: 18 }])
    .map(p => ({ green: clamp(p.green ?? 18, 1, 120) }));
  cfg.roadPhase = Array.from({ length: n }, (_, i) =>
    clamp(Math.round(s.roadPhase?.[i] ?? i % 2), 0, cfg.phases.length - 1));
  cfg.turnPct = cfg.roadAngles.map((_, i) => {
    const row = Array(n).fill(0);
    const src = s.turnPct?.[i];
    if (src) for (let j = 0; j < n; j++) row[j] = clamp(src[j] ?? 0, 0, 100);
    return row;
  });
  cfg.junctionHalf = clamp(s.junctionHalf ?? 8, 5, 60);
  cfg.slipUsagePct = clamp(s.slipUsagePct ?? 100, 0, 100);
  // wrong-way riding: presets from before index_3_8 have no field, and a
  // scenario saved then did not have the behaviour -- it loads switched off
  cfg.wrongWayPct = clamp(s.wrongWayPct ?? 0, 0, 100);
  cfg.wwQueue = clamp(Math.round(s.wwQueue ?? 5), 2, 40);
  setSpawnDist(clamp(s.spawnDist ?? 75, 25, 150));
  cfg.cruiseKmh = clamp(s.cruiseKmh ?? 16, 5, 35);
  cfg.bikeLen = clamp(s.bikeLen ?? 1.8, 1, 3);
  cfg.bikeWid = clamp(s.bikeWid ?? 0.55, 0.3, 1.2);
  updateBikeGeom();
  cfg.safeGap = clamp(s.safeGap ?? 1.5, 0.5, 6);
  cfg.straightenPct = clamp(s.straightenPct ?? 70, 0, 100);
  // discipline replaces the old strictRoutes checkbox; migrate old presets
  // (strict on -> full discipline, off -> loose)
  cfg.discipline = s.discipline !== undefined
    ? clamp(s.discipline, 0, 100)
    : (s.strictRoutes !== false ? 100 : 25);
  cfg.pedRate = clamp(s.pedRate ?? 20, 0, 240);
  cfg.sharedSpace = !!s.sharedSpace;
  document.getElementById("sharedSpace").checked = cfg.sharedSpace;
  cfg.yellowT = clamp(s.yellowT ?? 3, 0.5, 10);
  cfg.clearT = clamp(s.clearT ?? 1, 0, 10);
  cfg.lightsOn = !!s.lightsOn;
  cfg.actuated = !!s.actuated;
  cfg.advisory = !!s.advisory;

  rebuildApproaches();
  // slip lanes: rebuild selects for the new arm set, then re-add the saved
  // ones whose arms are still there and whose ground is still legal (never
  // across a third road). Saved polylines round-trip; legacy {from,
  // to}-only presets get a freshly generated bypass.
  cfg.slipLanes = [];
  validateSlipLanes();
  for (const sl of (s.slipLanes || [])) {
    if (sl.from >= n || sl.to >= n || sl.from === sl.to) continue;
    let lane = null;
    if (Array.isArray(sl.pts) && sl.pts.length >= 2 && (sl.auto === false || isRightTurn(sl.from, sl.to))) {
      lane = makeLane(sl.from, sl.to, sl.pts, sl.auto);
    } else if (!sl.pts && isRightTurn(sl.from, sl.to)) {
      lane = makeLane(sl.from, sl.to, autoLaneRaw(sl.from, sl.to), true);
    }
    if (lane && laneBlockedByRoad(lane) < 0) cfg.slipLanes.push(lane);
  }
  rebuildSlipList();
  rebuildRoadRows();
  rebuildTurnRows();
  rebuildPhaseRows();
  rebuildDemandRows();
  refreshNumInputs();
  syncLightsBtn();
  reset();
}

document.getElementById("presetSave").addEventListener("click", () => {
  let name = presetNameIn.value.trim();
  const list = loadStore();
  if (!name) name = "Scenario " + (list.length + 1);
  if (builtinByName(name)) {
    alert(`"${name}" is a built-in preset and cannot be overwritten. Choose another name.`);
    return;
  }
  const entry = {
    name,
    roads: cfg.roadAngles.length,
    saved: new Date().toISOString().slice(0, 10),
    cfg: snapshotCfg(),
  };
  const k = list.findIndex(p => p.name === name);
  if (k >= 0) list[k] = entry; else list.push(entry);   // same name = overwrite
  saveStore(list);
  presetNameIn.value = "";
  rebuildPresetSel();
  presetSel.value = name;
});
presetNameIn.addEventListener("keydown", e => {
  if (e.key === "Enter") document.getElementById("presetSave").click();
});

// apply a preset by name (built-in first, then this browser's saved ones);
// returns false when no such preset exists
function loadPreset(name) {
  const p = builtinByName(name) || loadStore().find(p => p.name === name);
  if (!p) return false;
  applySnapshot(p.cfg);
  // tweak + re-save under the same name (a built-in keeps its name in the
  // box as a label; saving under it is refused)
  presetNameIn.value = p.name;
  if (presetSel) presetSel.value = p.name;
  return true;
}
document.getElementById("presetLoad").addEventListener("click", () => { loadPreset(presetSel.value); });

document.getElementById("presetDelete").addEventListener("click", () => {
  if (builtinByName(presetSel.value)) return;   // built-ins are not deletable
  const list = loadStore();
  const k = list.findIndex(p => p.name === presetSel.value);
  if (k < 0) return;
  list.splice(k, 1);
  saveStore(list);
  rebuildPresetSel();
});
rebuildPresetSel();

// Published for other modules:
BS.snapshotCfg = snapshotCfg; BS.applySnapshot = applySnapshot; BS.loadPreset = loadPreset;
})(window.BikeSim = window.BikeSim || {});
