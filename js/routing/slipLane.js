// Slip lanes -- js/routing/slipLane.js
// Right-turn bypasses: generated or hand-drawn polylines and the routes that ride them.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS, armQ, inLat, outLat,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
  clamp, len,   // js/core/util.js,
  buildRoute,   // js/routing/route.js,
} = BS;

// ---------------------------------------------------------------- slip lanes
// A slip lane is a channelized RIGHT-turn bypass: it branches off the entry
// road near the stop line, hugs the OUTSIDE of the corner (clearing the
// junction disk entirely) and merges onto the exit road's right side.
// Riders on it never enter the box and skip the signal.
function slipPts(ai, aj) {
  const A = APPS[ai], B = APPS[aj];
  const J = cfg.junctionHalf;
  const at = (vec, s, perp, lat) => [vec[0] * s + perp[0] * lat, vec[1] * s + perp[1] * lat];
  // lane offset from centerline: OUTSIDE the road edge. A channel inside
  // the carriageway (the old hw-1.2) runs straight through the standing
  // red-light queue and the bypass jams behind it.
  const edge = A => A.hw + 0.9;
  const start = at(A.u, J + 10, A.r, edge(A));    // branch-off point on the entry road
  const inPt  = at(A.u, J + 2, A.r, edge(A));     // fully on the slip lane
  const outPt = at(B.u, J + 6, B.or, edge(B));    // merge point on the exit road
  // corner control point: intersection of the two leg directions, pushed
  // radially outward until the arc clears the junction disk
  const cross = A.d[0] * B.d[1] - A.d[1] * B.d[0];
  let corner;
  if (Math.abs(cross) > 1e-4) {
    const ex = outPt[0] - inPt[0], ey = outPt[1] - inPt[1];
    const t = (ex * B.d[1] - ey * B.d[0]) / cross;
    corner = [inPt[0] + A.d[0] * t, inPt[1] + A.d[1] * t];
  } else {
    corner = [(inPt[0] + outPt[0]) / 2, (inPt[1] + outPt[1]) / 2];
  }
  const cl = len(corner[0], corner[1]) || 1;
  const push = Math.max(cl, J + 2.5);
  corner = [corner[0] / cl * push, corner[1] / cl * push];
  const bez = k => [
    (1 - k) ** 2 * inPt[0] + 2 * (1 - k) * k * corner[0] + k ** 2 * outPt[0],
    (1 - k) ** 2 * inPt[1] + 2 * (1 - k) * k * corner[1] + k ** 2 * outPt[1],
  ];
  const arc = [];
  for (let k = 1; k <= 7; k++) arc.push(bez(k / 8));   // dense curve points
  return { start, inPt, outPt, arc,
           edgeIn: edge(A), edgeOut: edge(B) };
}

// ---- lane polyline helpers -------------------------------------------
// Every lane (generated or hand-drawn) is stored as ONE dense polyline in
// world coordinates, so routing, rendering and congestion accounting all
// consume the same shape. Hand-drawn points pass through two Chaikin
// passes (corner-cutting that keeps the endpoints exact), then a uniform
// ~1.2 m resample -- the same pitch the route builder samples at, so a
// lane's stored points can be spliced straight into a rider's path.
function chaikin(pts) {
  if (pts.length < 3) return pts.map(p => p.slice());
  const out = [pts[0].slice(), pts[0].slice()];
  for (let k = 0; k < pts.length - 1; k++) {
    const p = pts[k], q = pts[k + 1];
    out.push([p[0] * 0.75 + q[0] * 0.25, p[1] * 0.75 + q[1] * 0.25]);
    out.push([p[0] * 0.25 + q[0] * 0.75, p[1] * 0.25 + q[1] * 0.75]);
  }
  out.push(pts[pts.length - 1].slice(), pts[pts.length - 1].slice());
  return out;
}
function resamplePoly(pts, step = 1.2) {
  const out = [pts[0].slice()];
  let acc = 0;                       // distance since the last emitted sample
  for (let k = 1; k < pts.length; k++) {
    const p = pts[k - 1], q = pts[k];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    let t = step - acc;
    while (t <= L) {
      out.push([p[0] + (q[0] - p[0]) * t / L, p[1] + (q[1] - p[1]) * t / L]);
      t += step;
    }
    acc = (acc + L) % step;
  }
  const lastIn = pts[pts.length - 1], lastOut = out[out.length - 1];
  if (Math.hypot(lastIn[0] - lastOut[0], lastIn[1] - lastOut[1]) > 0.05)
    out.push(lastIn.slice());
  return out;
}
// A drawn lane must LEAVE the carriageway and run outside the road edge,
// like a real channelized bypass: any stretch that stays inside its own
// entry/exit road's strip runs through the standing red-light queue, and
// bypass riders jam behind it (a separated lane clears the queue band
// entirely -- only the short taper crosses its edge margin). Points on
// the from-arm are pushed to the right of the road; points on the to-arm
// to the right of the OUTBOUND direction (the merge side). The corner
// region near the junction rim (along <= J+1) keeps the drawn shape.
function pushOutsideRoads(from, to, raw) {
  const J = cfg.junctionHalf;
  const A = APPS[from], B = APPS[to];
  return raw.map(p => {
    const alongA = p[0] * A.u[0] + p[1] * A.u[1];
    const latA = p[0] * A.r[0] + p[1] * A.r[1];
    if (alongA > J + 1 && alongA < cfg.spawnDist && Math.abs(latA) < A.hw + 0.6) {
      const s = latA >= A.mid ? 1 : -1;            // which side of the centreline
      return [A.u[0] * alongA + A.r[0] * s * (A.hw + 0.9),
              A.u[1] * alongA + A.r[1] * s * (A.hw + 0.9)];
    }
    const alongB = p[0] * B.u[0] + p[1] * B.u[1];
    const latB = p[0] * B.r[0] + p[1] * B.r[1];
    if (alongB > J + 1 && alongB < cfg.spawnDist && Math.abs(latB) < B.hw + 0.6) {
      const s = latB <= B.mid ? -1 : 1;   // outbound side of the exit road
      return [B.u[0] * alongB + B.r[0] * s * (B.hw + 0.9),
              B.u[1] * alongB + B.r[1] * s * (B.hw + 0.9)];
    }
    return p;
  });
}

// raw control points -> a lane object (dense pts + arc length)
function makeLane(from, to, rawPts, auto) {
  const fixed = auto ? rawPts : pushOutsideRoads(from, to, rawPts);
  const pts = resamplePoly(chaikin(chaikin(fixed)));
  let L = 0;
  for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  return { from, to, auto: !!auto, pts, len: L };
}
// the generated right-turn bypass, expressed as raw control points
function autoLaneRaw(ai, aj) {
  const g = slipPts(ai, aj);
  return [g.start, g.inPt, ...g.arc, g.outPt];
}
// May a lane occupy this ground? A slip lane runs BESIDE or AROUND the
// road network, never across it: any lane point falling on a THIRD road's
// strip (or inside the junction disk, where every arm's strip converges)
// would have riders crossing a road at grade -- these lanes are not
// bridges and not tunnels. Returns the offending arm index, or -1.
function laneBlockedByRoad(lane) {
  for (const p of lane.pts) {
    for (const A of APPS) {
      if (A.i === lane.from || A.i === lane.to) continue;   // own arms are fine
      const along = p[0] * A.u[0] + p[1] * A.u[1];
      if (along < -1 || along > cfg.spawnDist + 1) continue;
      if (Math.abs(p[0] * A.r[0] + p[1] * A.r[1]) < A.hw + 0.5) return A.i;
    }
  }
  return -1;
}

// nearest distance from a point to a lane polyline. Points sit ~1.2 m
// apart, so nearest-point distance is within ~0.6 m of the true distance
// -- plenty for the "am I on my lane?" surface exemption.
function distToLane(x, y, lane) {
  let best = Infinity;
  for (const p of lane.pts) {
    const d = Math.hypot(p[0] - x, p[1] - y);
    if (d < best) best = d;
  }
  return best;
}

// route for a slip-lane rider: straight approach, taper onto the lane
// polyline, ride it, merge out along the exit road. Works for the
// generated corner bypass and for any hand-drawn lane the same way.
function buildSlipRoute(ai, aj, latIn, lane) {
  if (!lane) lane = cfg.slipLanes.find(l => l.from === ai && l.to === aj);
  if (!lane) return buildRoute(ai, aj, latIn);
  const A = APPS[ai], B = APPS[aj];
  const spawn = armQ(A, cfg.spawnDist, latIn);
  const P0 = lane.pts[0], Pn = lane.pts[lane.pts.length - 1];
  // lane start in the entry arm's frame: taper onto it over ~12 m. A
  // same-along jump from latIn to the lane offset put a sideways jog in
  // the path that pursuit rode as a diagonal veer -- riders rammed into
  // the road edge.
  const along0 = clamp(P0[0] * A.u[0] + P0[1] * A.u[1], 4, cfg.spawnDist - 4);
  // the lane's own start lateral, UNCLAMPED -- a separated channel starts
  // outside the road edge (hw + ~0.9), and the taper below bridges to it
  const lat0 = inLat(A, P0[0], P0[1]);
  const taperS = Math.min(cfg.spawnDist - 3, along0 + 12);
  const p1 = armQ(A, taperS, latIn);
  const p2 = armQ(A, (taperS + along0) / 2, (latIn + lat0) / 2);
  // merge: the lane ends outside the exit road's edge; the route tapers
  // back onto the carriageway (clamped into the safe outgoing band, same
  // bounds the exit-leg lane keeping uses)
  const latOut = clamp(outLat(B, Pn[0], Pn[1]),
                       Math.max(0.4, B.outW * 0.25), Math.max(0.5, B.outW - 0.75));
  const outA = clamp(Pn[0] * B.u[0] + Pn[1] * B.u[1], 4, cfg.spawnDist - 4);
  const pOut = armQ(B, Math.min(cfg.spawnDist - 3, outA + 8), -latOut);
  const far = armQ(B, cfg.spawnDist, -latOut);
  const pts = [spawn, p1, p2, ...lane.pts, pOut, far];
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

// is i -> j a right turn? (cross product sign, screen coords y down)
function isRightTurn(i, j) {
  const A = APPS[i].d, B = APPS[j].d;
  return (A[0] * B[1] - A[1] * B[0]) < -0.5;
}

// Published for other modules:
BS.autoLaneRaw = autoLaneRaw; BS.buildSlipRoute = buildSlipRoute; BS.distToLane = distToLane; BS.isRightTurn = isRightTurn; BS.laneBlockedByRoad = laneBlockedByRoad; BS.makeLane = makeLane;
})(window.BikeSim = window.BikeSim || {});
