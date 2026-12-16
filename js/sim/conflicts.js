// Priority and conflict negotiation -- js/sim/conflicts.js
// Who yields to whom: spilled riders, advisory reds, the right-hand rule, wrong-way pairs.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS, inLat, outLat,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
  addHeat,   // js/sim/heat.js,
  light,   // js/signals/light.js,
  clamp, len,   // js/core/util.js,
  sim,   // js/core/state.js,
  bikesNear,   // js/sim/grid.js
} = BS;

// is this bike spilled into the ONCOMING half of its road? (lining up that
// crossed the centerline -- it must yield to oncoming traffic there. A
// wrong-way rider lives there, so they count as spilled too)
function spilledHalf(bk) {
  if (bk.crossedLine) return false;
  const A = APPS[bk.from];
  const lat = bk.x * A.r[0] + bk.y * A.r[1];       // from the arm axis
  return inLat(A, bk.x, bk.y) < -0.15 && Math.abs(lat) < A.hw + 1;
}

// is this rider on the wrong side of its approach road right now? (from the
// moment it commits to crossing over until it passes the stop line). The
// rule of the feature: such a rider gives way to every right-way rider on
// that road -- the queue beside it and the oncoming traffic -- and those
// riders never adjust for it.
function wrongSide(bk) { return bk.wrongWay && !bk.crossedLine && !bk.exited; }
// ...is `other` a right-way rider on that same road?
function wrongSidePair(w, other) {
  return wrongSide(w) && !other.wrongWay &&
         (other.exited ? other.exitJ === w.from : !other.crossedLine && other.from === w.from);
}
// centre-to-centre room a wrong-way rider needs from another rider's line to
// pass clear (the anti-overlap capsule distance, plus a margin)
function wwNeed() { return 0.9 * (cfg.bikeWid / 0.55) + 0.1; }

// ---- conflict negotiation: runs BEFORE the bikes act each step, so both
// riders of a close conflict agree on who goes first instead of each
// dodging on their own. Right-hand rule: the bike on the other's RIGHT has
// priority (real traffic rule); head-on ties break by id.
function negotiate() {
  const bikes = sim.bikes;
  for (const b of bikes) { b.conflict = null; b.hasPriority = null; }
  for (let i = 0; i < bikes.length; i++) {
    // only riders within 4.6 m can reach any rule below (the widest gate is
    // the wrong-way pair's 3.2 m), so ask the grid instead of scanning the
    // map. It answers in ascending index order, i.e. exactly the pairs this
    // loop used to visit as i < j: the first conflict assigned to a rider,
    // and the order the heat map fills in, are unchanged.
    const a = bikes[i], near = bikesNear(a.x, a.y, 4.6, a);
    for (let k = 0; k < near.length; k++) {
      const j = near[k];
      if (j <= i) continue;
      const b = bikes[j];
      // WRONG-WAY riders give way to every right-way rider on their road --
      // the queue beside them and, above all, the oncoming traffic riding
      // out along it, who are otherwise exempt from every bike-to-bike rule
      // and never adjust. The wrong-way rider does all of the yielding; this
      // only arms the close-range hold (wwScan brakes for oncoming riders
      // from much farther out).
      const aW = wrongSidePair(a, b), bW = wrongSidePair(b, a);
      if (aW || bW) {
        const loser = aW ? a : b, winner = aW ? b : a;
        const dxw = winner.x - loser.x, dyw = winner.y - loser.y;
        if (Math.hypot(dxw, dyw) > 3.2) continue;
        const lx = Math.cos(loser.heading), ly = Math.sin(loser.heading);
        // still nose to nose? once the other rider is behind me, it's over
        if (dxw * lx + dyw * ly < -0.8) continue;
        // ...and a rider on another line is no conflict either -- oncoming
        // traffic passing with room to spare, or the standing queue beside
        // me: wwScan keeps the wrong-way rider's line clear of both. Only a
        // rider actually overlapping that line holds me
        const WA = APPS[loser.from];
        if (Math.abs(outLat(WA, loser.x, loser.y) - outLat(WA, winner.x, winner.y)) >= wwNeed()) continue;
        if (!loser.conflict) loser.conflict = winner;
        if (!winner.hasPriority) winner.hasPriority = loser;
        continue;
      }
      if (a.exited || b.exited) continue;       // clear of the junction: nothing to negotiate
      const rx = b.x - a.x, ry = b.y - a.y;
      const dist = Math.hypot(rx, ry);
      if (dist > 2.6) continue;
      const hax = Math.cos(a.heading), hay = Math.sin(a.heading);
      const hbx = Math.cos(b.heading), hby = Math.sin(b.heading);
      const ahead = rx * hax + ry * hay;         // b ahead of a?
      const aheadB = -(rx * hbx + ry * hby);     // a ahead of b?
      if (ahead < -0.2 || aheadB < -0.2) continue;      // someone already passed
      const align = hax * hbx + hay * hby;
      const side = rx * -hay + ry * hax;         // b on a's right? (side > 0)
      if (align > 0.3 && Math.abs(side) < 1.2) continue;  // same direction: following handles it
      // only IMMINENT conflicts, and only real ones: the two riders, each
      // holding its line and speed, must come within a body length of each
      // other within the next 1.5 s (constant-velocity closest approach).
      // The old test -- "within 2.6 m and closing, or within 2.2 m at any
      // speed" -- called a rider passing a standing queue in the next lane a
      // conflict, and an opposing stream passing 2 m to the side a conflict:
      // both made the loser brake to a stop for traffic that was never going
      // to touch it, and that is what froze the head of a discharging queue.
      // In dense crowds everything is near everything -- over-negotiating
      // freezes flow.
      const rvx = b.speed * hbx - a.speed * hax, rvy = b.speed * hby - a.speed * hay;
      const vv = rvx * rvx + rvy * rvy;
      const tc = vv > 1e-6 ? clamp(-(rx * rvx + ry * rvy) / vv, 0, 1.5) : 0;
      const miss = Math.hypot(rx + rvx * tc, ry + rvy * tc);
      if (miss > 1.0 * (cfg.bikeWid / 0.55)) continue;
      // RIGHT OF WAY: a bike spilled into the oncoming half of a road always
      // yields to oncoming traffic there -- spilled lining-up never blocks
      // the opposing direction
      const aSpill = spilledHalf(a), bSpill = spilledHalf(b);
      if (aSpill !== bSpill) {
        const winner = aSpill ? b : a;
        const loser = winner === a ? b : a;
        if (!loser.conflict) loser.conflict = winner;
        if (!winner.hasPriority) winner.hasPriority = loser;
        addHeat((a.x + b.x) / 2, (a.y + b.y) / 2, 0.06);   // conflict point
        continue;
      }
      // ADVISORY lights: GREEN has priority over RED. The red rider should
      // have given way at the line; if the two still meet, the green rider
      // rides through and the red one holds. (Both still pre-line -- a rider
      // already crossing the box has committed and is arbitrated by the
      // ordinary right-hand rule below.)
      if (cfg.advisory) {
        const aRed = !a.crossedLine && !a.exited && light.stateFor(a.from) === "red";
        const bRed = !b.crossedLine && !b.exited && light.stateFor(b.from) === "red";
        if (aRed !== bRed) {
          const winner = aRed ? b : a;
          const loser = winner === a ? b : a;
          if (!loser.conflict) loser.conflict = winner;
          if (!winner.hasPriority) winner.hasPriority = loser;
          addHeat((a.x + b.x) / 2, (a.y + b.y) / 2, 0.06);   // conflict point
          continue;
        }
      }
      // the signal, not peer negotiation, governs bikes waiting at their line
      if (a.waitingRed || b.waitingRed) continue;
      let winner, loser;
      if (align < -0.3) {
        // OPPOSING riders. The right-hand rule says nothing here -- each
        // rider sees the other on its own LEFT -- so `side > 0 ? b : a` below
        // handed every opposing pair to whichever rider had the lower index:
        // a left-turner could win against the oncoming stream it is supposed
        // to give way to. Traffic law instead: straight beats turning, and
        // between two opposing turners the right-turner gives way to the
        // left-turner. Anything else keeps the stable tie-break.
        const ka = a.turnKind, kb = b.turnKind;
        if ((ka === "S") !== (kb === "S")) winner = ka === "S" ? a : b;
        else if (ka === "L" && kb === "R") winner = a;
        else if (ka === "R" && kb === "L") winner = b;
        else winner = a.id < b.id ? a : b;
      } else if (Math.abs(side) < 0.25) {        // head-on: stable tie-break
        winner = a.id < b.id ? a : b;
      } else {
        winner = side > 0 ? b : a;               // right-hand rule
      }
      loser = winner === a ? b : a;
      if (!loser.conflict) loser.conflict = winner;
      if (!winner.hasPriority) winner.hasPriority = loser;
      addHeat((a.x + b.x) / 2, (a.y + b.y) / 2, 0.06);     // conflict point
    }
  }
}

// distance between two 2D segments (clamped closest points, one refinement)
function segSegDist(p1x, p1y, q1x, q1y, p2x, p2y, q2x, q2y) {
  const d1x = q1x - p1x, d1y = q1y - p1y, d2x = q2x - p2x, d2y = q2y - p2y;
  const f = d1x * d1x + d1y * d1y || 1e-9, g = d2x * d2x + d2y * d2y || 1e-9;
  let s = clamp(((p2x - p1x) * d1x + (p2y - p1y) * d1y) / f, 0, 1);
  let t = clamp(((p2x - p1x) * d2x + (p2y - p1y) * d2y) / g, 0, 1);
  s = clamp(((p2x + d2x * t - p1x) * d1x + (p2y + d2y * t - p1y) * d1y) / f, 0, 1);
  t = clamp(((p1x + d1x * s - p2x) * d2x + (p1y + d1y * s - p2y) * d2y) / g, 0, 1);
  const c1x = p1x + d1x * s, c1y = p1y + d1y * s;
  const c2x = p2x + d2x * t, c2y = p2y + d2y * t;
  return { d: Math.hypot(c1x - c2x, c1y - c2y), c1x, c1y, c2x, c2y };
}

// Do two riders' committed routes interfere inside the junction box? Used by
// the ADVISORY-lights yield: a red rider gives way only to priority riders
// whose path actually crosses its own, not to every green flow at the
// junction. Verdicts are cached per (bike id, path version) pair -- routes
// are frozen between rebuilds, so the geometry only changes when a path is
// re-anchored or deformed (both bump pathVer).
const crossCache = new Map();
function pathsCross(a, b) {
  const key = a.id < b.id
    ? a.id + ":" + a.pathVer + ":" + b.id + ":" + b.pathVer
    : b.id + ":" + b.pathVer + ":" + a.id + ":" + a.pathVer;
  let v = crossCache.get(key);
  if (v !== undefined) return v;
  const J = cfg.junctionHalf + 2;
  const pa = a.path.filter(p => len(p[0], p[1]) < J);
  const pb = b.path.filter(p => len(p[0], p[1]) < J);
  v = false;
  outer: for (let i = 0; i < pa.length - 1; i++) {
    for (let j = 0; j < pb.length - 1; j++) {
      if (segSegDist(pa[i][0], pa[i][1], pa[i + 1][0], pa[i + 1][1],
                     pb[j][0], pb[j][1], pb[j + 1][0], pb[j + 1][1]).d < 1.2) {
        v = true; break outer;
      }
    }
  }
  if (crossCache.size > 6000) crossCache.clear();
  crossCache.set(key, v);
  return v;
}

// Published for other modules:
BS.negotiate = negotiate; BS.pathsCross = pathsCross; BS.segSegDist = segSegDist; BS.spilledHalf = spilledHalf; BS.wrongSidePair = wrongSidePair; BS.wwNeed = wwNeed;
})(window.BikeSim = window.BikeSim || {});
