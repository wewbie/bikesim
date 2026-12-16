// Road arms and carriageways -- js/geometry/approaches.js
// The arm frames derived from the road angles, carriageway widths, and the lateral sampling rules.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  clamp, rightOf,   // js/core/util.js,
  sim,   // js/core/state.js,
} = BS;

// ------------------------------------------------------- carriageway widths
// A road's two carriageways can be different widths: `in` carries the
// traffic ENTERING the junction from this arm, `out` the traffic LEAVING on
// it. The road strip stays centred on the arm axis -- its edges are always
// +-hw, hw = (in + out) / 2 -- so only the CENTRELINE moves: it sits
// `mid` = (out - in) / 2 off the axis, toward the in lane when the out lane
// is the wider one, so that each lane runs from the centreline to its own
// road edge (in: mid .. +hw, out: -hw .. mid).
// Every rule below speaks in CENTRELINE distances, not distances from the
// arm axis:
//   inLat(A, x, y)   = q,  signed: + on the entering side, 0 at the
//                        centreline, inW at the road edge
//   outLat(A, x, y)  = -q, same thing seen from the leaving side
//   armQ(A, s, q)    = world point q metres from the centreline, s out
// With equal widths mid = 0 and all three are exactly the old lateral
// offsets, so nothing else changes for a symmetric road.
const inLat = (A, x, y) => x * A.r[0] + y * A.r[1] - A.mid;
const outLat = (A, x, y) => A.mid - (x * A.r[0] + y * A.r[1]);
function armQ(A, s, q) {
  const L = A.mid + q;
  return [A.u[0] * s + A.r[0] * L, A.u[1] * s + A.r[1] * L];
}

// Lateral band offset that PRIORITIZES PARALLEL ROUTES: a lone line at a
// random lateral spot cuts across the streams already riding the road, and
// every diagonal convergence onto it is a conflict. Sampling prefers spots
// alongside existing riders -- close enough to share the stream (~0.8-2 m
// of lateral gap), never directly overlapping (< 0.7 m) -- and falls back
// to a uniform spread when the road is empty. `out` selects the half:
// false = riders ENTERING from this arm, true = riders EXITING onto it
// (right-hand traffic puts those on opposite sides of the centerline).
function sampleLat(armIdx, out = false) {
  const A = APPS[armIdx];
  const HW = Math.max(0.6, out ? A.outW : A.inW);    // width of the band asked for
  const lo = HW * 0.12, hi = HW * 0.84;
  const spots = [];
  for (const b of sim.bikes) {
    const onExit = b.exited && b.exitJ === armIdx;
    const onEntry = !b.exited && b.from === armIdx;
    if (out ? !onExit : !onEntry) continue;
    const along = b.x * A.u[0] + b.y * A.u[1];
    if (along < cfg.junctionHalf + 1) continue;      // still turning: no line yet
    const lat = onExit ? outLat(A, b.x, b.y) : inLat(A, b.x, b.y);
    if (lat > 0.2 && lat < HW) spots.push(lat);
  }
  if (!spots.length) return lo + (hi - lo) * Math.random();   // empty road
  let best = lo + (hi - lo) * Math.random(), bestS = -Infinity;
  for (let c = 0; c < 8; c++) {                    // score candidate bands
    const L = lo + (hi - lo) * Math.random();
    let s = 0;
    for (const sp of spots) {
      const d = Math.abs(L - sp);
      if (d < 0.7) s -= 4;                         // overlap risk: strong avoid
      else if (d < 2.2) s += 2 - Math.abs(d - 1.2);// alongside = parallel route
    }
    if (s > bestS) { bestS = s; best = L; }
  }
  return best;
}

// Map a rider's lane preference to a lateral position in the road's safe
// right-hand band. `bias` runs [-1, 1]: -1 hugs the centerline side, 1 hugs
// the road-edge side. The mapping is LINEAR across the whole band -- the old
// (0.5 + bias) * hw * 0.9 formula saturated at hw - 0.75 for every bias above
// ~0.37, so all right-turners and slip riders spawned on ONE line. Spreading
// them across the width is what lets the junction run several abreast.
function laneLat(hw, bias) {
  const lo = Math.max(0.3, hw * 0.12);
  const hi = Math.max(lo + 0.1, hw - 0.75);
  return clamp(lo + (hi - lo) * (0.5 + 0.5 * clamp(bias, -1, 1)), lo, hi);
}

// Exit-gate assignment: the point where a route crosses the junction rim
// into the exit road should be EVENLY SPREAD along the exit lane entrance,
// not clustered on a few spots -- random or preference-based sampling piles
// riders onto the same gate and they all merge at one point. A golden-ratio
// cursor per arm hands each new route the next slot around the band:
// consecutive riders land at different lateral points, and the sequence
// covers the band evenly while still looking organic (never striped).
const EXIT_GATE_PHI = 0.6180339887;
const exitGateCursor = [];
function sampleExitGate(armIdx) {
  const A0 = APPS[armIdx];
  const HW = Math.max(0.6, A0.outW);
  const lo = 0.25, hi = 0.78;                // fraction of the leaving carriageway
  if (!exitGateCursor[armIdx]) exitGateCursor[armIdx] = Math.random();
  exitGateCursor[armIdx] = (exitGateCursor[armIdx] + EXIT_GATE_PHI) % 1;
  const f0 = exitGateCursor[armIdx];
  const latAt = f => HW * (lo + (hi - lo) * f);
  // exits already in use around this rim: lateral offsets of riders riding
  // out of this arm (negative in the arm's entering frame)
  const A = APPS[armIdx];
  const used = [];
  for (const b of sim.bikes) {
    if (!b.exited || b.exitJ !== armIdx) continue;
    const along = b.x * A.u[0] + b.y * A.u[1];
    if (along < cfg.junctionHalf - 6) continue;      // still in the turn
    used.push(outLat(A, b.x, b.y));
  }
  // Nudge the golden slot to the least-occupied nearby gate: keep the even
  // spread, but merge into an empty part of the exit lane instead of piling
  // onto the rider already there.
  let best = f0, bestS = Infinity;
  for (const df of [0, 0.12, -0.12, 0.24, -0.24]) {
    const f = clamp(f0 + df, 0, 1);
    const lat = latAt(f);
    let s = Math.abs(df) * 4;
    for (const l of used) {
      const g = Math.abs(l - lat);
      if (g < 0.9) s += 5 * (1 - g / 0.9);
      else if (g < 1.6) s += 0.6;
    }
    if (s < bestS) { bestS = s; best = f; }
  }
  return latAt(best);
}

// ---------------------------------------------------------------- approaches (derived from road angles)
// One approach per road end ("arm"). u points from the junction center out to
// the arm's far end; d is the travel direction of bikes entering from it.
// Replaced IN PLACE by rebuildApproaches(): every module holds this array.
const APPS = [];
function rebuildApproaches() {
  const next = cfg.roadAngles.map((deg, i) => {
    const rad = deg * Math.PI / 180;
    const u = [Math.cos(rad), Math.sin(rad)];
    const d = [-u[0], -u[1]];
    // carriageway widths (see "carriageway widths" above): the strip is
    // centred on the axis, the centreline sits `mid` off it -- toward the
    // IN lane when the out lane is the wider one, so each lane runs from
    // the centreline to its own road edge
    const inW = Math.max(0.75, cfg.roadInW?.[i] ?? cfg.roadHalfWidths?.[i] ?? 3.5);
    const outW = Math.max(0.75, cfg.roadOutW?.[i] ?? cfg.roadHalfWidths?.[i] ?? 3.5);
    cfg.roadHalfWidths[i] = (inW + outW) / 2;
    return {
      i, deg, rad, u, d,
      inW, outW,                          // entering / leaving carriageway widths
      mid: (outW - inW) / 2,              // centreline offset from the arm axis
      hw: (inW + outW) / 2,               // half of the total road width
      r: rightOf(d),                       // right-hand side of entering traffic
      or: [-rightOf(d)[0], -rightOf(d)[1]],// right-hand side of OUTgoing traffic
      color: `hsl(${Math.round(i * 137.5) % 360}, 65%, 62%)`,
    };
  });
  APPS.length = 0;
  APPS.push(...next);
}
// which road strip is this point on? (nearest arm by lateral overshoot;
// null when the point isn't near any road). lat is the raw arm coordinate;
// x/y are kept so callers can read it as a CENTRELINE distance (inLat/outLat)
function armForPoint(p) {
  let best = null, bestV = Infinity;
  for (const A of APPS) {
    const along = p[0] * A.u[0] + p[1] * A.u[1];
    if (along < 3 || along > cfg.spawnDist - 3) continue;
    const lat = p[0] * A.r[0] + p[1] * A.r[1];
    const v = Math.abs(lat) - A.hw;
    if (v < bestV) { bestV = v; best = { arm: A.i, along, lat, x: p[0], y: p[1] }; }
  }
  return bestV <= 3 ? best : null;
}

// Published for other modules:
BS.APPS = APPS; BS.armForPoint = armForPoint; BS.armQ = armQ; BS.inLat = inLat; BS.laneLat = laneLat; BS.outLat = outLat; BS.rebuildApproaches = rebuildApproaches; BS.sampleExitGate = sampleExitGate; BS.sampleLat = sampleLat;
})(window.BikeSim = window.BikeSim || {});
