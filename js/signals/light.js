// Traffic light controller -- js/signals/light.js
// Signal plan: green -> yellow -> all-red clearance -> next phase, with optional actuation.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
  sim,   // js/core/state.js,
} = BS;

// ---------------------------------------------------------------- traffic light controller
// Configurable signal plan. Each road is assigned to a PHASE
// (cfg.roadPhase[i]); every phase has its own green duration
// (cfg.phases[p].green). Phases run in order: green -> yellow (all serving
// roads) -> all-red clearance -> next phase. Any grouping works: 2 phases
// (opposite roads together, the classic crossing), one phase per road, or
// custom sets for e.g. 5-way junctions.
// Optional actuation: a green is EXTENDED while its roads still have riders
// waiting before the line (up to double the configured green), and only
// while the next phase has nobody waiting -- the configured durations stay
// the master knob.
const light = {
  t: 0,
  idx: 0,        // current phase index into cfg.phases
  sub: "green",  // green | yellow | allred
  phaseRoads(k) {
    const r = [];
    for (let i = 0; i < APPS.length; i++) if ((cfg.roadPhase[i] ?? 0) === k) r.push(i);
    return r;
  },
  stateFor(roadIdx) {   // "green" | "yellow" | "red"
    if (!cfg.lightsOn) return "green";
    if ((cfg.roadPhase[roadIdx] ?? 0) === this.idx)
      return this.sub === "green" ? "green" : "yellow";
    return "red";
  },
  advance() {
    let k = this.idx, guard = cfg.phases.length;
    do { k = (k + 1) % cfg.phases.length; guard--; }
    while (guard > 0 && this.phaseRoads(k).length === 0);   // skip empty phases
    this.idx = k;
  },
  step(dt) {
    if (!cfg.lightsOn || cfg.phases.length === 0) return;
    this.t += dt;
    if (this.sub === "green") {
      const dur = Math.max(1, cfg.phases[this.idx]?.green ?? 18);
      let waiting = 0, nextWaiting = 0;
      const nextIdx = (this.idx + 1) % cfg.phases.length;
      for (const b of sim.bikes) {
        if (b.crossedLine) continue;
        const ph = cfg.roadPhase[b.from] ?? 0;
        // the WHOLE queue counts: a long line 60 m back is still demand
        if (ph === this.idx) waiting++;
        else if (ph === nextIdx) nextWaiting++;
      }
      if (this.t < dur) return;                              // minimum green
      // extend for demand, but never starve the next phase
      if (cfg.actuated && waiting > 0 && this.t < dur * 2 && nextWaiting === 0) return;
      this.t = 0;
      this.sub = "yellow";
    } else if (this.sub === "yellow") {
      if (this.t >= cfg.yellowT) { this.t = 0; this.sub = "allred"; }
    } else {                                               // all-red clearance
      if (this.t >= cfg.clearT) { this.t = 0; this.sub = "green"; this.advance(); }
    }
  },
};

// Published for other modules:
BS.light = light;
})(window.BikeSim = window.BikeSim || {});
