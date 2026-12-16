// Route choice -- js/routing/routeChoice.js
// Live travel-time estimates that split riders between the box and a slip lane.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  clamp, len, normAngle, rand,   // js/core/util.js,
  cornerSpeed,   // js/core/constants.js,
  light,   // js/signals/light.js,
  APPS,   // js/geometry/approaches.js,
  sim,   // js/core/state.js,
} = BS;

// ---------------------------------------------------------------- route choice
// The EXIT arm still comes from the configured turn shares (pickExit) --
// what riders choose freely is HOW to get there: the main junction box or
// one of the slip lanes serving that same turn. The choice is an estimated
// travel time built only from LIVE state (approach queue, signal phase,
// box occupancy, per-lane density, merge plugging), so the split
// self-balances: a jammed box loads the lanes, a clogged lane sends riders
// back through the box. Decided at spawn and RE-WEIGHED en route while the
// choice is still physically reachable.

// free-flow ride time of a whole polyline at its OWN curvature: every
// bend caps the speed at cornerSpeed(kappa), so a sharply drawn bypass is
// honestly slower than a gentle sweep of the same length. (The points sit
// ~1.2 m apart after smoothing, so per-point curvature is the true one.)
// Cached per lane; the cache key is cruise speed.
function laneFreeTime(lane) {
  const vC = cfg.cruiseKmh / 3.6;
  if (lane._ft && lane._ft.vC === vC) return lane._ft.t;
  const pts = lane.pts;
  let t = 0;
  for (let k = 1; k < pts.length - 1; k++) {
    const p = pts[k - 1], q = pts[k], r = pts[k + 1];
    const a = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const b = Math.hypot(r[0] - q[0], r[1] - q[1]);
    const cosA = clamp(((q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1])) / (a * b || 1), -1, 1);
    const kappa = Math.acos(cosA) / Math.max((a + b) / 2, 0.4);
    const v = Math.min(vC, cornerSpeed(kappa));
    t += a / v;
  }
  t += Math.hypot(pts[pts.length - 1][0] - pts[pts.length - 2][0],
                  pts[pts.length - 1][1] - pts[pts.length - 2][1]) / vC;
  lane._ft = { vC, t };
  return t;
}

// estimated travel time (s) via the main box from arm `from` (to `to`,
// when known): the base crossing at cornering pace -- stop line to stop
// line PLUS the turn's own arc, since a turn sweeps J*theta more distance
// than going straight across -- then every rider still queued on the
// approach (each discharges ~1.2 s behind the one ahead), bikes currently
// occupying the box, and the expected signal wait (about half the average
// remaining off-green when not green). The comparison against a lane is
// TOTAL time vs TOTAL time, or the box wins by construction.
function mainRouteCost(from, to) {
  let queued = 0, boxLoad = 0;
  for (const b of sim.bikes) {
    if (b.from === from && !b.crossedLine && !b.slip) queued++;
    else if (!b.exited && !b.slip && len(b.x, b.y) < cfg.junctionHalf + 2) boxLoad++;
  }
  let signalWait = 0;
  if (cfg.lightsOn && light.stateFor(from) !== "green") {
    const cyc = cfg.phases.reduce((s, p) => s + p.green, 0) +
                (cfg.yellowT + cfg.clearT) * cfg.phases.length;
    signalWait = 0.5 * cyc / Math.max(1, cfg.phases.length);
  }
  const vBox = (cfg.cruiseKmh / 3.6) * 0.8;          // box is taken below cruise
  // heading change of the turn: 0 = straight through, pi/2 = right angle
  let theta = Math.PI / 2;                           // median guess when unknown
  if (to !== undefined) {
    const A = APPS[from], B = APPS[to];
    theta = Math.abs(normAngle(Math.atan2(B.u[1], B.u[0]) - Math.atan2(A.d[1], A.d[0])));
  }
  const dist = 2 * cfg.junctionHalf + cfg.junctionHalf * 0.6 * theta;
  return dist / vBox + 1.5 + queued * 1.2 + boxLoad * 0.9 + signalWait;
}

// estimated travel time (s) via `lane`: the curvature-honest free-flow
// time of the lane's OWN midsection, inflated by the density of riders
// already on it down to a walking-pace crawl near jam density, plus a
// merge penalty for slow riders plugging the exit near the join. The
// stretches where the lane runs alongside its own entry/exit roads (out
// to the branch, on from the merge) are legs the main route covers TOO --
// they cancel out of the comparison, so only the bypass proper is weighed
// against the box.
function laneCost(lane) {
  const vC = cfg.cruiseKmh / 3.6;
  let onLane = 0;
  for (const b of sim.bikes) if (b.lane === lane && !b.exited) onLane++;
  const density = onLane / Math.max(lane.len, 1);          // bikes per meter
  const A = APPS[lane.from], B = APPS[lane.to];
  const P0 = lane.pts[0], Pn = lane.pts[lane.pts.length - 1];
  const shareA = Math.max(0, (P0[0] * A.u[0] + P0[1] * A.u[1]) - cfg.junctionHalf);
  const shareB = Math.max(0, (Pn[0] * B.u[0] + Pn[1] * B.u[1]) - cfg.junctionHalf);
  const shared = Math.min(Math.max(0, lane.len - 4), shareA + shareB);
  const effLen = Math.max(4, lane.len - shared);
  // own-section free time: the lane's full ride time minus the shared
  // road legs (straight, at cruise); can never beat riding it straight
  const tFree = Math.max(effLen / vC, laneFreeTime(lane) - shared / vC);
  const vOwn = effLen / tFree;                             // curvature-honest pace
  const v = Math.max(vOwn * (1 - density / 0.42), 0.7);    // ~0.42 bikes/m = jammed
  let merge = 0;
  for (const b of sim.bikes) {
    if (!b.exited || b.exitJ !== lane.to) continue;
    const along = b.x * B.u[0] + b.y * B.u[1];
    if (along > cfg.junctionHalf && along < cfg.junctionHalf + 18 && b.speed < 3) merge++;
  }
  return effLen / v + merge * 0.8;
}

// best lane for a turn, or null = the main box. ±`noise` s of personal
// preference keeps the split mixed instead of every rider flipping the
// same way at once. `est`, when given, receives both estimates ({main,
// lane}) so the decision can be shown on the picked rider.
function chooseLane(from, to, noise = 2, est = null) {
  const lanes = cfg.slipLanes.filter(l => l.from === from && l.to === to);
  const mainT = mainRouteCost(from, to);
  if (est) est.main = mainT;
  if (!lanes.length) return null;
  let best = null, bestT = Infinity;
  for (const l of lanes) {
    const t = laneCost(l);
    if (t < bestT) { bestT = t; best = l; }
  }
  if (est) est.lane = bestT;
  return bestT + rand(-noise, noise) < mainT ? best : null;
}

// Published for other modules:
BS.chooseLane = chooseLane; BS.laneCost = laneCost; BS.mainRouteCost = mainRouteCost;
})(window.BikeSim = window.BikeSim || {});
