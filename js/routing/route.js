// Route building -- js/routing/route.js
// Planned path from an entry arm to an exit arm through the junction box.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS, armQ, sampleExitGate, sampleLat,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
  clamp, normAngle,   // js/core/util.js,
} = BS;

// ---------------------------------------------------------------- route building
// Builds a waypoint polyline from arm ai to arm aj. Right-hand traffic: the
// lateral offset is toward `r` of the entering direction. Works for any pair
// of arm angles; the corner is where the two straight legs intersect.
function buildRoute(ai, aj, latIn = sampleLat(ai), latOut) {
  const A = APPS[ai], B = APPS[aj];
  const J = cfg.junctionHalf;
  const hwB = B.outW;                      // width of the LEAVING carriageway
  // turn envelope: a turn may exit anywhere in the WHOLE safe band of the
  // destination road, from corner-tight to center-wide -- confining turns
  // to a sub-band (the old right-turn 0.45 cap) made every rider funnel
  // through one narrow bundle. The only hard rule left: never the oncoming
  // half -- the clamp floor below keeps every gate centerline-safe.
  const crossDir = A.d[0] * B.d[1] - A.d[1] * B.d[0];
  // screen coords (y down): crossDir < 0 = RIGHT turn, > 0 = LEFT turn
  // straight through: the exit arm's entering direction is opposite to mine.
  // A through rider must KEEP HIS COLUMN across the junction -- entry and
  // exit lateral offsets equal -- so through traffic reads as parallel
  // streams using the full road width. Sampling a fresh exit gate for a
  // straight move drew every rider diagonally toward a different line: the
  // junction looked like a compulsory slalom.
  const through = (A.d[0] * B.d[0] + A.d[1] * B.d[1]) < -0.9;
  // latIn / latOut are CENTRELINE distances (see inLat/outLat). latIn is
  // signed: a wrong-way rider enters from the oncoming side (negative)
  if (through && latOut === undefined && latIn >= 0) latOut = latIn;
  else if (latOut === undefined) {
    // exit gate: where this route crosses the junction rim into the exit
    // road -- assigned EVENLY along the exit entrance band (golden-ratio
    // cursor per arm), so consecutive riders merge into the exit at
    // different lateral points instead of piling onto one.
    latOut = sampleExitGate(aj);
  }
  // keep the planned path OFF the road edge after the junction (pursuit
  // tracks the path closely, so a near-edge path = edge riding) AND off the
  // centerline (the clamp floor below)
  latOut = clamp(latOut, Math.max(0.4, hwB * 0.25), Math.max(0.5, hwB * 0.78));
  const at = (vec, s, perp, lat) => [vec[0] * s + perp[0] * lat, vec[1] * s + perp[1] * lat];

  const spawn = armQ(A, cfg.spawnDist, latIn);
  const entry = armQ(A, J, latIn);                 // at the stop line
  const exit  = armQ(B, J, -latOut);               // leaving side = -q
  const far   = armQ(B, cfg.spawnDist, -latOut);

  const pts = [spawn, entry];
  // corner = intersection of the incoming and outgoing center-legs
  const cross = A.d[0] * B.d[1] - A.d[1] * B.d[0];
  if (Math.abs(cross) > 1e-4) {
    const ex = exit[0] - entry[0], ey = exit[1] - entry[1];
    const t = (ex * B.d[1] - ey * B.d[0]) / cross;   // entry + t*A.d = exit + s*B.d
    const corner = [entry[0] + A.d[0] * t, entry[1] + A.d[1] * t];
    // Proper turn arc: fillet the corner with a CIRCULAR arc tangent to both
    // legs, using as much of the available leg length as fits (90%). A
    // quadratic Bezier clean through the centre-line intersection is
    // straight near both ends and concentrates nearly all its curvature at
    // the apex, so riders enter straight and then have to jerk the bars at
    // the middle of the box -- exactly the late, seemingly arbitrary turn.
    // The fillet spreads the same total turn over the whole junction, with
    // straight run-ins/outs that line up with the rider's own lateral line.
    // Right turns take the near corner, left turns sweep wide; both use the
    // space actually available.
    const u1 = A.d, u2 = B.u;
    const theta = Math.acos(clamp(u1[0] * u2[0] + u1[1] * u2[1], -1, 1));
    const d1 = (entry[0] - corner[0]) * u1[0] + (entry[1] - corner[1]) * u1[1];
    const d2 = (exit[0] - corner[0]) * u2[0] + (exit[1] - corner[1]) * u2[1];
    const t1 = Math.abs(d1), t2 = Math.abs(d2);
    const s1 = d1 < 0 ? -1 : 1, s2 = d2 < 0 ? -1 : 1;
    const tn = 0.9 * Math.min(t1, t2);
    let arc = null;
    // A fillet only makes sense for a real bend with enough leg to fit it.
    // Near-parallel arms put the corner far away and can flip the centre to
    // the wrong side, sweeping ~350 degrees instead of ~10 -- verify the arc
    // actually turns by the intended angle before using it.
    if (theta > 0.25 && theta < Math.PI - 0.25 && tn > 0.3) {
      const T1 = [corner[0] + u1[0] * s1 * tn, corner[1] + u1[1] * s1 * tn];
      const T2 = [corner[0] + u2[0] * s2 * tn, corner[1] + u2[1] * s2 * tn];
      const R = tn * Math.tan(theta / 2);
      // centre on the inside of the turn
      const nrm = crossDir > 0 ? [u1[1], -u1[0]] : [-u1[1], u1[0]];
      const ctr = [T1[0] + nrm[0] * R, T1[1] + nrm[1] * R];
      const a1 = Math.atan2(T1[1] - ctr[1], T1[0] - ctr[0]);
      const a2 = Math.atan2(T2[1] - ctr[1], T2[0] - ctr[0]);
      const da = normAngle(a2 - a1);
      const turnSign = crossDir > 0 ? 1 : -1;
      if (da * turnSign > 0 && Math.abs(Math.abs(da) - theta) < 0.35) {
        arc = { T1, T2, R, ctr, a1, da };
      }
    }
    if (arc) {
      if (Math.hypot(arc.T1[0] - entry[0], arc.T1[1] - entry[1]) > 0.05) pts.push(arc.T1);
      for (let k = 1; k <= 8; k++) {
        const a = arc.a1 + arc.da * k / 9;
        pts.push([arc.ctr[0] + Math.cos(a) * arc.R, arc.ctr[1] + Math.sin(a) * arc.R]);
      }
      if (Math.hypot(arc.T2[0] - exit[0], arc.T2[1] - exit[1]) > 0.05) pts.push(arc.T2);
    } else {
      // Gentle cubic tangent to both legs. This covers through movements and
      // near-parallel arm pairs, where the corner intersection lies far away
      // and a Bezier through it would hairpin across the box (the path would
      // double back and the rider would appear to turn the wrong way). With
      // control points a third of the chord in, the fallback stays between
      // the two lateral lines and never reverses.
      const ex = exit[0] - entry[0], ey = exit[1] - entry[1];
      const chord = Math.hypot(ex, ey);
      const c = Math.max(0.05, Math.min(chord / 3, 0.5 * Math.min(t1, t2)));
      const P1 = [entry[0] + u1[0] * c, entry[1] + u1[1] * c];
      const P2 = [exit[0] - u2[0] * c, exit[1] - u2[1] * c];
      for (let k = 1; k <= 7; k++) {
        const s = k / 8, m = 1 - s;
        pts.push([
          m ** 3 * entry[0] + 3 * m * m * s * P1[0] + 3 * m * s * s * P2[0] + s ** 3 * exit[0],
          m ** 3 * entry[1] + 3 * m * m * s * P1[1] + 3 * m * s * s * P2[1] + s ** 3 * exit[1],
        ]);
      }
    }
  }   // parallel legs (straight through): entry -> exit is already a straight line
  pts.push(exit, far);

  // dense planned path: sample the control polyline every ~1.2 m. Bikes
  // decide this route at spawn and follow it with room for deviation.
  const path = [];
  const sample = (p, q) => {
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const n = Math.max(1, Math.ceil(L / 1.2));
    for (let k = 1; k <= n; k++) {
      path.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]);
    }
  };
  for (let k = 0; k < pts.length - 1; k++) sample(pts[k], pts[k + 1]);
  return { pts, path, latOut };
}

// Published for other modules:
BS.buildRoute = buildRoute;
})(window.BikeSim = window.BikeSim || {});
