// Demand and bike spawning -- js/sim/spawner.js
// The looping demand schedule and the per-arm bike spawner.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  APPS,   // js/geometry/approaches.js,
  Bike,   // js/agents/Bike.js,
  len,   // js/core/util.js,
  sim,   // js/core/state.js,
} = BS;

// ---------------------------------------------------------------- spawner
// ---- demand schedule: time-varying demand per arm -----------------------
// With cfg.demandOn, the static roadRates are replaced by a looping
// schedule of phases, each with its own duration and per-road rates. The
// active phase is derived from simTime (stateless): no clock to advance or
// resync, so reset() restarts the schedule, phase edits apply on the next
// spawn tick, and the spawner never drifts. Disabled or empty schedule =
// the static rates.
function demandTotal() {
  return cfg.demandPhases.reduce((s, p) => s + Math.max(1, p.dur ?? 0), 0);
}
function demandState() {
  const total = demandTotal();
  let t = cfg.demandOn && total > 0 ? sim.time % total : 0;
  for (let k = 0; k < cfg.demandPhases.length; k++) {
    const dur = Math.max(1, cfg.demandPhases[k].dur ?? 0);
    if (t < dur) return { idx: k, left: dur - t, total };
    t -= dur;
  }
  return { idx: -1, left: 0, total };
}
function effRate(i) {
  const st = demandState();
  if (!cfg.demandOn || st.idx < 0) return cfg.roadRates[i] ?? 0;
  return cfg.demandPhases[st.idx].rates?.[i] ?? cfg.roadRates[i] ?? 0;
}
function initSpawners() { sim.spawners = APPS.map(() => ({ acc: 0 })); }
function runSpawners(dt) {
  for (let i = 0; i < APPS.length; i++) {
    const sp = sim.spawners[i];
    sp.acc += (effRate(i) / 60) * dt;
    while (sp.acc >= 1) {
      const probe = new Bike(i);
      // blocked only by bikes in the same corridor (same arm, same side):
      // a jammed opposing exit queue 3.5 m away must not seal this inlet
      const A = APPS[i];
      const blocked = sim.bikes.some(o => {
        const dx = o.x - probe.x, dy = o.y - probe.y;
        if (len(dx, dy) > 6) return false;
        // lateral clearance matches a bike's actual width (plus margin), not
        // a whole lane: the old 2.5 m veto refused to fill an EMPTY column
        // beside a rider two bike-widths away, so multi-column queuing could
        // never form at the spawn end
        return Math.abs(dx * A.u[0] + dy * A.u[1]) < 6 &&
               Math.abs(dx * A.r[0] + dy * A.r[1]) < 1.4;
      });
      if (blocked) { sp.acc = 0.99; break; }         // wait for space, keep demand
      sim.bikes.push(probe);
      sp.acc -= 1;
    }
  }
}

// Published for other modules:
BS.demandState = demandState; BS.effRate = effRate; BS.initSpawners = initSpawners; BS.runSpawners = runSpawners;
})(window.BikeSim = window.BikeSim || {});
