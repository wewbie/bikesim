// Configuration -- js/core/config.js
// cfg: every user-tunable parameter of a scenario, plus the map camera.
(function (BS) {
"use strict";

// ---------------------------------------------------------------- config
const cfg = {
  roadInW:  [3.5, 3.5, 3.5, 3.5],   // per-road width of the carriageway ENTERING
  roadOutW: [3.5, 3.5, 3.5, 3.5],   // the junction (in) and LEAVING on it (out), m.
                                    // They may differ: see the centreline note
                                    // just above sampleLat()
  roadHalfWidths: [3.5, 3.5, 3.5, 3.5], // derived: (in + out) / 2, kept so older
                                    // presets and checks keep reading it
  wrongWayPct: 20,         // % of riders willing to ride up the ONCOMING side of
                           // their road to get past a queue (a personal trait
                           // drawn at spawn; only congestion sends them there)
  wwQueue: 5,              // congestion trigger: at least this many riders
                           // standing/creeping ahead on the rider's own road
  junctionHalf: 8,        // junction radius: stop lines sit this far from center (m)
  roadAngles: [0, 90, 180, 270],  // degrees; each entry is one road END (arm) meeting the junction
  roadRates:  [6, 6, 6, 6],       // bikes per minute entering from that arm
  demandOn: false,        // replace the static roadRates with a LOOPING
                          // schedule of demand phases (cfg.demandPhases):
                          // each phase holds its own per-road rates for its
                          // own duration -- a rush surge, a calm lull, a
                          // second surge... The active phase is derived
                          // from simTime (stateless), so reset() restarts
                          // the schedule and edits apply live.
  demandPhases: [],       // [{ dur: s, rates: [per-road bikes/min] }]
  safeGap: 1.5,           // m minimum bumper-to-bumper gap bikes keep from each other
  straightenPct: 70,      // % of riders who straighten up before the junction
  discipline: 60,         // 0-100: how strongly riders hold their PLANNED line.
                          // 0 = weave freely (gap-filling slides, path
                          // deformation, squeeze mode); 100 = hold the line --
                          // blockers are answered with braking plus a slow,
                          // bounded sideways drift. Lateral motion is
                          // RATE-LIMITED at every setting: riders drift onto
                          // an offset line over meters (as tracker footage of
                          // real riders shows), they never snap across.
  turnPct: [],                    // turnPct[i][j] = % of bikes from arm i heading to arm j
  slipUsagePct: 100,      // % of riders willing to consider a slip lane for
                          // their turn (a personal trait drawn at spawn);
                          // among the willing, live congestion decides
  slipLanes: [],                  // {from, to, auto, pts, len}: turn bypasses.
                                  // pts is a dense world polyline (resampled
                                  // ~1.2 m). auto lanes are generated from
                                  // slipPts(); drawn lanes keep the traced
                                  // points (smoothed). Both are the same
                                  // thing downstream: a polyline riders
                                  // follow, render, and weigh for congestion.
  pedRate: 20,            // pedestrian crossings per minute (all arms pooled)
  sharedSpace: false,     // pedestrians also roam THROUGH the junction (and the
                          // traffic lights are switched off) -- the plaza-style
                          // mixed flow seen in the tracker footage
  bikeLen: 1.8,           // bike + rider footprint length (m): gap and
                          // collision accounting use it, and the wheelbase /
                          // drawn frame scale with it
  bikeWid: 0.55,          // footprint width (m): drawn body and the capsule
                          // body radius in collision checks scale with it
  cruiseKmh: 16,          // typical urban cycling speed (12-20 km/h)
  lightsOn: true,
  yellowT: 3,
  clearT: 1,               // all-red clearance between phases (s)
  actuated: true,          // extend a green while its roads still have demand
  advisory: false,         // ADVISORY lights: the signal is a suggestion, not
                           // a stop. Green riders keep priority; red riders
                           // roll up at scanning pace and give way to any
                           // green rider whose route interferes with theirs
                           // (taking the gap after a few seconds of courtesy)
  roadPhase: [0, 1, 0, 1], // road i shows green during phase roadPhase[i]
  phases: [{ green: 18 }, { green: 18 }],  // per-phase green durations (s)
  spawnDist: 75,         // entry-road length: bikes spawn and despawn this far
                          // from the center (m) -- set through setSpawnDist()
  wheelbase: 1.1,        // m, front axle to rear axle; DERIVED from bikeLen by
                          // updateBikeGeom(), never set by hand
  simSpeed: 1,
  paused: false,
  showPaths: false,
  showHeat: false,
  showSpeeds: false,      // per-bike km/h labels
  showTurns: false,       // per-bike movement marker: a compass needle at
                          // each rider pointing down the exit road, colored
                          // left / straight / right
  showWWMark: true,       // wrong-way halo: on by default (the behaviour this
                          // toggle wraps predates it); drawn at 50% opacity
  showBikes: true,        // vehicles visible; off = heatmap-only view
};
const cam = { zoom: 1, x: 0, y: 0 };   // map camera: zoom factor + pan offset (screen px)
// the wheelbase is tied to the ADJUSTABLE footprint length (cfg.bikeLen), so
// a longer bike also steers, collides and draws as a longer machine. It lives on cfg
// (cfg.wheelbase), like the entry length (cfg.spawnDist), so every module
// reads one live value.
function updateBikeGeom() { cfg.wheelbase = cfg.bikeLen * (1.1 / 1.8); }

// Canvas pixels (the camera above is in CSS px; this is what the map is drawn
// on). resize() in render/canvas.js owns every field.
const view = {
  pxRatio: 1,      // devicePixelRatio
  wpx: 0, hpx: 0,  // canvas size in CSS px
  scale: 6,        // world metres -> CSS px at zoom 1 (the map fits the roads)
};

// Published for other modules:
BS.cam = cam; BS.cfg = cfg; BS.updateBikeGeom = updateBikeGeom; BS.view = view;
})(window.BikeSim = window.BikeSim || {});
