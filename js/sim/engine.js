// Simulation engine -- js/sim/engine.js
// reset() and step(dt): the order in which every subsystem advances one step.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  light,   // js/signals/light.js,
  addHeat, heat,   // js/sim/heat.js,
  initSpawners, runSpawners,   // js/sim/spawner.js,
  APPS, outLat, rebuildApproaches,   // js/geometry/approaches.js,
  validateSlipLanes,   // js/ui/slipLanes.js,
  runPedSpawner,   // js/agents/Ped.js,
  negotiate, segSegDist, wrongSidePair,   // js/sim/conflicts.js,
  cfg,   // js/core/config.js,
  WW_LINE_MIN, WW_SHOVE,   // js/core/constants.js,
  len,   // js/core/util.js,
  sim,   // js/core/state.js,
  rebuildGrids, bikesNear, gridSyncBike, gridSyncPed,   // js/sim/grid.js
} = BS;

function reset() {
  sim.bikes = [];
  sim.peds = [];
  sim.pedAcc = 0;
  sim.cleared = 0;
  sim.time = 0;
  sim.clearedHist = [{ t: 0, n: 0 }];
  sim.lastClearedSample = -1;
  sim.nextId = 0;
  light.t = 0;
  light.idx = 0;
  light.sub = "green";
  heat.cells.fill(0);
  heat.peak = 0;
  sim.wwCrossings = 0;
  sim.wwContacts = 0;
  for (const k in sim.wwWhy) sim.wwWhy[k] = 0;
  initSpawners();
}

// geometry (arm count / angles) changed: rebuild derived state and restart
function geometryChanged() {
  rebuildApproaches();
  validateSlipLanes();
  reset();
}
function step(dt) {
  light.step(dt);
  runSpawners(dt);
  runPedSpawner(dt);
  // the spatial grid indexes the riders and walkers as they are NOW, so the
  // ones spawned just above are visible to everyone this step. Riders keep it
  // current themselves as they move (gridSyncBike in Bike.update).
  rebuildGrids();
  negotiate();
  for (const b of sim.bikes) b.update(dt);
  for (const p of sim.peds) p.update(dt);
  for (let i = sim.peds.length - 1; i >= 0; i--) {
    if (sim.peds[i].done()) sim.peds.splice(i, 1);
  }
  // hard anti-overlap: each bike is a CAPSULE (rear axle to front axle, body
  // radius) -- two bikes whose bodies touch get pushed apart along the
  // contact line. This catches front-wheel-over-body crossings that
  // axle-point checks miss entirely.
  const CAP_R = 0.45 * (cfg.bikeWid / 0.55), MIN_D = CAP_R * 2;   // body radius
                                     // scales with the adjustable bike width
                                     // (0.45 m at the default 0.55 m footprint)
  const bikes = sim.bikes;
  // Two capsules can only touch if their MIDPOINTS are within 2.1 m. Rider
  // b's midpoint sits up to half a wheelbase from its rear axle, so every
  // pair that passes that test has b within 2.1 m + half a wheelbase of a's
  // midpoint. The grid is asked exactly that: centred on a's midpoint (the
  // same value the test below uses -- it is computed once, up here), in the
  // i < j order of the old full scan; the midpoint test itself stays. a is
  // never re-queried: a shove moves a, not the centre, and b's positions are
  // live (each shove is followed by a grid sync, so a rider pushed into a
  // later rider's range is seen by the rest of this pass).
  const REACH = 2.1 + cfg.wheelbase / 2;
  for (let i = 0; i < bikes.length; i++) {
    const a = bikes[i];
    const ahx = Math.cos(a.heading), ahy = Math.sin(a.heading);
    const amx = a.x + ahx * cfg.wheelbase / 2, amy = a.y + ahy * cfg.wheelbase / 2;
    const near = bikesNear(amx, amy, REACH, a);
    for (let k = 0; k < near.length; k++) {
      const j = near[k];
      if (j <= i) continue;
      const b = bikes[j];
      // WRONG-WAY contact: a rider on the wrong side of its road touching a
      // right-way rider of that road (the queue beside it, or -- the case
      // that matters -- oncoming traffic it failed to clear). The rule of
      // the feature is decided here, physically: the wrong-way rider gives
      // way -- it takes the WHOLE separation, the other rider is not moved
      // by a millimetre. (Every other pair involving a rider clear of the
      // junction stays exempt, as before.)
      const aWW = wrongSidePair(a, b), bWW = wrongSidePair(b, a);
      // no-clip once either rider is clear of the junction (see Bike.update):
      // a positional shove here would still bend the overtaken rider off its
      // line, toward the road edge and its speed cap
      if ((a.exited || b.exited) && !aWW && !bWW) continue;
      const bhx = Math.cos(b.heading), bhy = Math.sin(b.heading);
      const bmx = b.x + bhx * cfg.wheelbase / 2, bmy = b.y + bhy * cfg.wheelbase / 2;
      const dxm = bmx - amx, dym = bmy - amy;
      if (dxm * dxm + dym * dym > 2.1 * 2.1) continue;   // quick reject
      const res = segSegDist(a.x, a.y, a.x + ahx * cfg.wheelbase, a.y + ahy * cfg.wheelbase,
                             b.x, b.y, b.x + bhx * cfg.wheelbase, b.y + bhy * cfg.wheelbase);
      if (res.d >= MIN_D) continue;
      if (aWW || bWW) {
        // The wrong-way rider is shouldered aside -- PROGRESSIVELY: at most
        // WW_SHOVE of separation per second. A head-on overlap is worked
        // out over the steps the other rider takes to ride past (toward
        // whichever side of the oncoming carriageway has more room), never
        // teleported, and whatever the road leaves no room for simply
        // stays a brush until the other rider is past.
        const w = aWW ? a : b, s = aWW ? 1 : -1;
        const step = Math.min((MIN_D - res.d) + 0.002, WW_SHOVE * dt);
        if (res.d > 1e-6) {
          const ux = (res.c1x - res.c2x) / res.d, uy = (res.c1y - res.c2y) / res.d;
          w.x += ux * step * s; w.y += uy * step * s;
        } else {
          const A = APPS[w.from], e = outLat(A, w.x, w.y);
          const toEdge = A.outW - WW_LINE_MIN - e > e - WW_LINE_MIN;   // more room out there?
          const dir = toEdge ? -1 : 1;                                 // -1 = away from the centreline
          w.x += A.r[0] * dir * step; w.y += A.r[1] * dir * step;
        }
        addHeat((res.c1x + res.c2x) / 2, (res.c1y + res.c2y) / 2, 0.5);   // contact!
        sim.wwContacts++;
        w.stayOnRoad(); w.clampToRight(); w.clampApproachRight();
        gridSyncBike(w);
        continue;
      }
      // every other contact: both riders take half the separation
      let ux, uy, push;
      if (res.d > 1e-6) {
        ux = (res.c1x - res.c2x) / res.d;
        uy = (res.c1y - res.c2y) / res.d;
        push = (MIN_D - res.d) / 2 + 0.001;
      } else {                                           // dead center: separate on heading
        ux = ahy - bhy; uy = bhx - ahx;
        const ul = Math.hypot(ux, uy) || 1;
        ux = ux / ul; uy = uy / ul;
        push = MIN_D / 2;
      }
      addHeat((res.c1x + res.c2x) / 2, (res.c1y + res.c2y) / 2, 0.5);   // contact!
      a.x += ux * push; a.y += uy * push;
      b.x -= ux * push; b.y -= uy * push;
      a.stayOnRoad(); b.stayOnRoad();
      a.clampToRight(); b.clampToRight();
      a.clampApproachRight(); b.clampApproachRight();
      gridSyncBike(a); gridSyncBike(b);
    }
  }
  // ---- pedestrians vs bikes: a ped inside a bike's capsule (body radii
  // summed) is shoved out along the shortest exit -- the walker yields the
  // physical space, since the rider's speed control already yielded. Fast
  // close passes and contact heat the map: in shared space these are the
  // everyday conflicts riders manage.
  for (const p of sim.peds) {
    // Only a rider within 2 m of the walker passes the first test below. The
    // walker MOVES when it is shoved, and the rest of its scan is measured
    // from the new position: ask the grid again and carry on past this rider.
    let near = bikesNear(p.x, p.y, 2, null), k = 0;
    while (k < near.length) {
      const j = near[k++], b = bikes[j];
      const dxp = p.x - b.x, dyp = p.y - b.y;
      if (dxp * dxp + dyp * dyp > 4) continue;
      const bhx = Math.cos(b.heading), bhy = Math.sin(b.heading);
      const res = segSegDist(b.x, b.y, b.x + bhx * cfg.wheelbase, b.y + bhy * cfg.wheelbase,
                             p.x, p.y, p.x + 1e-4, p.y);
      const minD = 0.28 * (cfg.bikeWid / 0.55) + 0.22;   // bike body radius (width-
                                                         // scaled) + pedestrian radius
      if (res.d >= minD) {
        if (res.d < 1.1 && Math.abs(b.speed) > 1.5) addHeat(p.x, p.y, 0.5 * dt);
        continue;
      }
      addHeat(p.x, p.y, 0.5);
      if (res.d > 1e-6) {
        p.x += (p.x - res.c1x) / res.d * (minD - res.d + 0.01);
        p.y += (p.y - res.c1y) / res.d * (minD - res.d + 0.01);
      } else {
        p.x += bhx * (minD + 0.05); p.y += bhy * (minD + 0.05);
      }
      gridSyncPed(p);
      near = bikesNear(p.x, p.y, 2, null);
      for (k = 0; k < near.length && near[k] <= j; k++);   // riders up to this one were already seen
    }
  }
  sim.bikes = sim.bikes.filter(b => {
    if (b.done() || len(b.x, b.y) > cfg.spawnDist + 6) { sim.cleared++; return false; }
    return true;
  });
  sim.time += dt;
  if (sim.time - sim.lastClearedSample >= 1) {          // one sample per simulated second
    sim.clearedHist.push({ t: sim.time, n: sim.cleared });
    sim.lastClearedSample = sim.time;
  }
}

// Published for other modules:
BS.geometryChanged = geometryChanged; BS.reset = reset; BS.step = step;
})(window.BikeSim = window.BikeSim || {});
