// Bike agent -- js/agents/Bike.js
// The rider: route following, car-following, signals, wrong-way riding, steering and integration.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS, armQ, inLat, laneLat, outLat, sampleLat,   // js/geometry/approaches.js,
  pickExit,   // js/routing/turns.js,
  cfg,   // js/core/config.js,
  chooseLane, laneCost, mainRouteCost,   // js/routing/routeChoice.js,
  buildSlipRoute, distToLane, isRightTurn,   // js/routing/slipLane.js,
  TAU, clamp, len, lerp, normAngle, rand,   // js/core/util.js,
  makeRiderTraits,   // js/agents/traits.js,
  buildRoute,   // js/routing/route.js,
  ACCEL, BRAKE, COMFORT_DECEL, GRAV, HEADWAY_T, MAX_STEER_ANGLE, PED_DECEL, REVERSE_SPEED, SCAN_DIST, STEER_RATE, STOP_BACK, STRAIGHTEN_DIST, WAYPOINT_R, WW_ACTION, WW_CROSS_T, WW_LINE_MIN, WW_PREPOSITION, WW_SPEED, YELLOW_MARGIN, cornerSpeed, latAccAt,   // js/core/constants.js,
  addHeat,   // js/sim/heat.js,
  pathsCross, spilledHalf, wwNeed,   // js/sim/conflicts.js,
  shoulderBlocked, pedPass,   // js/agents/perception.js,
  light,   // js/signals/light.js,
  sim,   // js/core/state.js,
  bikesNear, pedsNear, gridSyncBike,   // js/sim/grid.js
} = BS;

// ---------------------------------------------------------------- Bike agent
// seconds to cover `d` metres starting at speed v: accelerate at ACCEL up to
// a junction pace of 3 m/s, then hold it. Used to compare arrival times at a
// conflict point; the old "distance / max(speed, 1.2)" estimate called a
// rider standing at its line 6.9 s away from a point it reaches in ~3.3 s.
function timeToCover(d, v) {
  const V = 3;
  if (v >= V) return d / v;
  const t1 = (V - v) / ACCEL, d1 = (V * V - v * v) / (2 * ACCEL);
  if (d <= d1) return (-v + Math.sqrt(v * v + 2 * ACCEL * d)) / ACCEL;
  return t1 + (d - d1) / V;
}

class Bike {
  constructor(ai) {
    const A = APPS[ai];
    const aj = pickExit(ai);
    // how to reach that exit: the main box, or a slip lane serving the
    // turn, whichever looks fastest right now (see route choice above).
    // The bypass skips the signal; re-weighed en route while reachable.
    // The usage slider decides WHO is willing at all (a personal trait
    // drawn at spawn); congestion decides among the willing.
    this.slipWilling = Math.random() * 100 < cfg.slipUsagePct;
    this.est = {};                       // the two estimates, for the pick label
    const lane = this.slipWilling ? chooseLane(ai, aj, 2, this.est) : null;
    const useSlip = !!lane;
    // WRONG-WAY willingness (see wwConsider): a personal trait like slip
    // willingness. Right-turners never have it -- they need the right side
    // of the road for their turn -- nor do bypass riders. At 0% nobody
    // draws, so the default run consumes exactly as many random numbers
    // as before.
    this.wwWilling = cfg.wrongWayPct > 0 && !useSlip && !isRightTurn(ai, aj) &&
                     Math.random() * 100 < cfg.wrongWayPct;
    this.wrongWay = false;      // riding the ONCOMING side of the approach road
    this.wwState = "own";       // "own" | "wrong" | "merging" (see wwMergeCheck)
    this.wwDone = false;        // already rode wrong-way once: never cross over again
    this.wwMergeT = 0;          // throttle for the merge-back check (s)
    this.wwLat = 0;             // wrong-way line held: distance from the centreline (m)
    this.wwAim = 0;             //   ... and where it is drifting toward
    this.wwCap = null;          // hard speed cap from the oncoming yield (m/s)
    this.wwHold = false;        // held by oncoming traffic right now (not "stuck")
    this.wwPathLat = 0;         // wrong-way line the PLANNED path is anchored on
    this.wwAnchorT = 0;         //   ... throttle for re-anchoring it
    this.wwT = 0;               // cooldown of the "is it worth it?" check
    // lane choice follows the planned turn (decided at spawn, like the
    // route): right-turners prefer the right side, left-turners the
    // centerline side, through riders any column -- with ~8% odd ones out
    // who ignore the convention
    const ajD = APPS[aj].d;
    const crossDir = A.d[0] * ajD[1] - A.d[1] * ajD[0];
    // straight-through = exit arm's ENTERING direction is opposite to mine
    const dotD = A.d[0] * ajD[0] + A.d[1] * ajD[1];
    // movement kind for the turn marker (drawn when cfg.showTurns): the
    // same cross/dot convention as the lane-bias block below -- fixed at
    // spawn with the route, since the exit arm never changes afterwards
    this.turnKind = dotD < -0.9 ? "S"
      : crossDir < -0.5 ? "R"
      : crossDir > 0.5 ? "L" : "S";
    // Spread each stream over the WIDTH of the safe band instead of piling
    // everyone onto one line. Through riders keep their column across the
    // junction, so a wide spread here is what lets the box carry several
    // parallel streams; turners get a side-of-the-road preference without
    // collapsing into a single file (old ranges all saturated at the clamp).
    if (useSlip) this.laneBias = rand(0.3, 1.0);                       // bypassers: right side
    else if (Math.random() < 0.08) this.laneBias = rand(-1.0, 1.0);    // odd one out
    else if (dotD < -0.9) this.laneBias = rand(-0.8, 0.8);             // straight: any column
    else if (crossDir < -0.5) this.laneBias = rand(0.1, 0.95);         // right turn: right side
    // left turn: the innermost column, next to the centreline. A left-turner
    // waits at the head of the queue for a gap in the oncoming stream, and
    // every through rider queued behind it is held up; from the innermost
    // column the rest of the road still flows past it.
    else if (crossDir > 0.5) this.laneBias = rand(-1.0, -0.55);         // left turn: left edge
    else this.laneBias = rand(-0.4, 0.4);                              // near-straight: middle
    // spawn on the matching lateral spot (inside the road-edge repulsion
    // band, so a fresh rider never starts being pushed sideways)
    let latIn = laneLat(A.inW, this.laneBias);
    // choose an EMPTY lateral slot near this rider's preferred lane. The
    // preferred column is kept when it is clear; otherwise the rider steps
    // into the widest free gap. (The old rule pulled every newborn 90% of
    // the way onto the nearest rider's line, collapsing stream after stream
    // into one crowded column while the rest of the road stayed empty.)
    {
      const lo = 0.3, hi = Math.max(0.3, A.inW - 0.75);
      const cands = [latIn];
      for (const d of [-1.8, -1.0, 1.0, 1.8]) {
        const c = clamp(latIn + d, lo, hi);
        if (c > lo + 0.01 && c < hi - 0.01) cands.push(c);
      }
      let best = latIn, bestS = Infinity;
      for (const c of cands) {
        let s = Math.abs(c - latIn) * 0.5;       // stay near the preference
        for (const b of sim.bikes) {
          if (b.exited || b.from !== ai) continue;
          if (b.x * A.u[0] + b.y * A.u[1] < cfg.junctionHalf + 1) continue;
          const lat = inLat(A, b.x, b.y);
          const g = Math.abs(lat - c);
          if (g < 0.9) s += 6 * (1 - g / 0.9);   // overlapping a body
        }
        if (s < bestS) { bestS = s; best = c; }
      }
      latIn = clamp(best, lo, hi);
    }
    const route = useSlip ? buildSlipRoute(ai, aj, latIn, lane) : buildRoute(ai, aj, latIn);
    this.slip = useSlip;                        // on a slip-lane bypass
    this.lane = lane;                           // the lane being ridden (null = box)
    this.laneChoiceT = rand(0.5, 2);            // cooldown for the en-route re-weigh
    this.id = sim.nextId++;
    this.from = ai;
    this.d = A.d;                                 // entering travel direction
    this.color = A.color;
    this.pts = route.pts;                         // sparse control points (debug)
    this.path = route.path;                       // dense planned path (decided at spawn)
    this.pathVer = 1;                             // bumped on every path rebuild/
                                                  // deformation -- keys the advisory
                                                  // route-interference cache
    this.exitLat = route.latOut;                  // planned lateral spot on the exit road
    this.pathIdx = 0;                             // progress along the planned path
    const p = route.pts[0];
    this.x = p[0]; this.y = p[1];
    this.heading = Math.atan2(A.d[1], A.d[0]);
    this.gi = -1; this.gk = 0;   // spatial-grid bookkeeping (js/sim/grid.js owns both)
    this.cruise = (cfg.cruiseKmh / 3.6) * rand(0.8, 1.15);   // individual variation
    this.speed = rand(0.65, 0.95) * this.cruise;
    // rider "powertrain & hands" traits, drawn once at spawn by
    // js/agents/traits.js: vehicle type mix, a biological acceleration with
    // a power falloff and push-off, a reaction delay at green, cruise-speed
    // wander with a pedal-stroke flutter, and a low-speed balance weave
    // relaxing into a faint line wander. Inert until the consumers in
    // update() read them.
    const tr = makeRiderTraits();
    this.rideType = tr.rideType;     // "city" | "ebike" | "share"
    this.cruise *= tr.cruiseMul;
    this.speed *= tr.cruiseMul;
    this.accel0 = tr.accel0;                     // m/s^2 off the line (strength)
    this.vPow = tr.vPow;                         // power-falloff speed (m/s)
    this.launchDelay = tr.launchDelay;           // s: reaction hold at green
    this.wanderAmp = tr.wanderAmp;               // slow cruise-speed drift (fraction)
    this.wanderF = tr.wanderF;                   // Hz
    this.cadAmp = tr.cadAmp;                     // pedal-stroke speed flutter (fraction)
    this.cadF = tr.cadF;                         // Hz (~50-72 rpm)
    this.crawlAmp = tr.crawlAmp;                 // rad: balance weave at crawl
    this.cruiseAmp = tr.cruiseAmp;               // rad: line wander at cruise
    this.weaveF = tr.weaveF;                     // Hz: crawl weave frequency
    this.phW = tr.phW;                           // shared phase for the wander terms
    this.reactTau = tr.reactTau;                 // s: follower reaction lag
    this.stoppedFor = 0;
    this.stuckTotal = 0;        // cumulative standstill: survives the 2.5 s
                                // creep-nudge resets, feeds the reroute check
    this.creepFor = 0;          // escape maneuver: ignore peers, nudge forward
    this.revFor = 0;            // escape maneuver: back out of a deadlock
    this.escapeMode = "creep";  // which maneuver to try next when stuck
    this.nb = null;             // nearest blocker ahead {rx, ry} (for backing away)
    // slip-lane riders count as "past the line" from the start: the signal
    // and the approach guards don't govern the bypass
    this.crossedLine = useSlip; // has committed past the stop line
    this.waitingRed = false;
    this.sigState = "green";    // last signal state seen (yellow-decision edge)
    this.yellowGo = false;      // committed to cross the line on yellow
    this.stoodRed = false;      // stood at a red/yellow signal (arms the
                                // green reaction hold; cleared once rolling)
    this.inW = A.inW;          // entry road's ENTERING carriageway width
    this.mid = A.mid;          //   and where its centreline sits off the arm axis
    this.r = A.r;               // entry road's right-hand direction
    this.straighten = Math.random() * 100 < cfg.straightenPct;  // straighten-up rider?
    this.exitJ = aj;            // exit arm index (fixed at spawn)
    this.exited = false;        // has cleared the junction: right half only, no U-turns
    // left turns cross the oncoming stream (z of cross product, screen coords)
    const BD = APPS[aj].d;
    // left turns (crossDir > 0 in y-down screen coords) cross the oncoming
    // stream and must yield before entering
    this.crossesOncoming = (A.d[0] * BD[1] - A.d[1] * BD[0]) > 0.5;
    this.yieldFor = 0;          // seconds spent yielding for oncoming
    this.advFor = 0;            // seconds spent yielding at an advisory red
    this.leftYield = false;     // currently yielding before a left turn
    this.leftGap = Infinity;    // s: nearest oncoming rider's ETA minus my own
    this.heldBy = "";           // which rule is capping the speed to a stop
                                // right now (observation only -- tools/watch)
    this.mirrorBlock = false;   // observation only: gap-fill refused for a rider behind
    this.pedPassSide = 0;       // observation only: chosen pass side around a walker
    this.followT = 0;           // reaction-lagged follower target (see update)
    this.pedWait = false;       // waiting behind the stop line for a walker
                                // on the crossing (not "stuck": no creep nudge)
    this.holding = false;       // deliberately holding position (light/yield)
    this.conflict = null;       // negotiation: the bike I'm yielding to this step
    this.hasPriority = null;    // negotiation: the bike that is yielding to me
    this.conflictFor = 0;       // seconds spent yielding in the current conflict
    this.holdT = 0;             // continuous "deliberately holding" clock (see
                                // update: gates the stuck-escape maneuvers)
    this.repairT = rand(0, 0.4);// throttle for path repair (swerve around clogs)
    this.repairedUpTo = 0;      // watermark: path points already repaired once
    this.rerouteT = 0;          // cooldown for full reroutes
    this.committed = false;     // route re-anchored on the actual stop-line
                                // lateral just before the rider enters
    this.committedLat = null;   // the line that route was committed on
    this.queueFor = 0;          // seconds spent standing in a buildup
    this.platoonFor = 0;        // seconds left of the dense-following window a
                                // discharged queue keeps after it rolls (see packT)
    this.launchT = 0;           // green-launch clock: how long my queue has been
                                // releasing (stands/creeps at a green). While it
                                // runs, followers anticipate the rider ahead and
                                // no new sideways gap-fill aims are stacked --
                                // the queue pushes off together instead of
                                // diagonally at the same time
    this.slideLat = 0;          // held lateral offset: a squeeze-slide becomes a new line
    this.slideAim = 0;          // where slideLat is drifting toward (m, corridor frame)
    this.boxSlide = 0;          // in-junction gap-line offset (heading frame)
    this.boxAim = 0;            // where boxSlide is drifting toward
    this.lean = 0;              // current lean angle (rad), + = leaning right
    this.steer = 0;             // handlebar angle (rad)
    this.barVis = 0;            // drawn bar (rad) -- display filter state
    this.barVisT = 0;           //   only, written by barShown() in draw()
    this.desS = 0;              // low-passed steering command (rad offset from heading)
    this.smX = A.d[0];          // low-passed desired direction: dodge shoves,
    this.smY = A.d[1];          // edge corrections and waypoint switches bend
                                // the path instead of jerking the bars
  }

  // deform the PLANNED PATH around bikes occupying the junction: blocked
  // path points are bumped laterally toward the EMPTIER side (bikes highly
  // prefer riding through areas with no bikes). Self-limiting: once a point
  // is clear of obstacles it is no longer pushed.
  repairPath() {
    const J = cfg.junctionHalf;
    const path = this.path;
    // each path point can be repaired AT MOST ONCE: unlimited re-repair
    // drags the straight exit leg into the junction deformation and the
    // whole path slowly folds back on itself
    let lastBox = -1;
    for (let k = 0; k < path.length; k++) {
      if (len(path[k][0], path[k][1]) <= J + 5) lastBox = k;
    }
    const lim = Math.min(path.length - 1, this.pathIdx + 45, lastBox);
    let any = false;
    for (let k = this.pathIdx; k <= lim; k++) {
      if (k < this.repairedUpTo) continue;            // already repaired once
      const p = path[k];
      // deform the junction box only: bumping points on the approach leg
      // made riders weave diagonally for no visible reason before the line
      if (len(p[0], p[1]) > cfg.junctionHalf + 5) continue;
      let repX = 0, repY = 0, n = 0;
      for (const o of sim.bikes) {
        if (o === this) continue;
        const dx = p[0] - o.x, dy = p[1] - o.y;
        const d = len(dx, dy);
        if (d < 1.5 && d > 1e-6) { repX += dx / d * (1.5 - d); repY += dy / d * (1.5 - d); n++; }
      }
      if (!n) continue;                               // point already in empty space
      const q = path[Math.min(k + 1, path.length - 1)];
      const pPrev = path[Math.max(k - 1, 0)];
      const tx = q[0] - pPrev[0], ty = q[1] - pPrev[1];
      const tl = len(tx, ty) || 1;
      const nx = -ty / tl, ny = tx / tl;              // lateral normal
      // which side is emptier? repulsion split by side of the normal
      let repL = 0, repR = 0;
      for (const o of sim.bikes) {
        if (o === this) continue;
        const dx = p[0] - o.x, dy = p[1] - o.y;
        const d = len(dx, dy);
        if (d >= 2.6) continue;
        if (dx * nx + dy * ny >= 0) repL += 2.6 - d; else repR += 2.6 - d;
      }
      const sgn = repL <= repR ? 1 : -1;              // head for the emptier flank
      // shift stays small enough that adjacent path segments keep under the
      // 30 deg route guard (a sharp repaired kink = stutter at the box edge)
      const shift = sgn * clamp(0.9 + Math.min(repL, repR) * 0.3, 0.9, 1.4);
      path[k] = [p[0] + nx * shift, p[1] + ny * shift];
      this.repairedUpTo = k + 1;
      any = true;
    }
    if (any) {
      this.pathVer++;            // deformed geometry: interference cache re-arms
      // firm smoothing so the deformed stretch stays ridable -- bounded to
      // the repaired window (a kink is blended, the exit leg is not dragged)
      const lo = Math.max(1, this.pathIdx - 3);
      const hi = Math.min(path.length - 1, this.repairedUpTo + 6);
      for (let pass = 0; pass < 4; pass++) {
        for (let k = lo; k < hi; k++) {
          const p = path[k];
          path[k] = [
            (path[k - 1][0] + 2 * p[0] + path[k + 1][0]) / 4,
            (path[k - 1][1] + 2 * p[1] + path[k + 1][1]) / 4,
          ];
        }
      }
    }
  }

  // re-anchor the route on the line the rider is actually riding. The EXIT
  // decision and exit gate are never resampled: a rider who has entered the
  // junction keeps the turn they committed to.
  reroute(commit = false) {
    // NEVER replan a committed turn. Inside the box a fresh plan with a new
    // exit line makes the rider visibly change direction mid-junction; the
    // old replan fired every 5 s for any rider under 5 km/h, so congested
    // riders kept picking new turn lines/bands at random. In-junction
    // congestion is now answered with speed control and the gap line.
    // `commit` is the one sanctioned exception: a single re-anchor at the
    // stop line onto the line the rider actually reached.
    if (!commit && !this.exited && len(this.x, this.y) < cfg.junctionHalf + 2) return;
    if (commit) {
      // the turn supersedes the approach overtake line: start it clean on
      // the line the rider is actually on, then let the committed route and
      // its exit gate carry them through
      this.slideLat = 0; this.slideAim = 0;
      this.boxSlide = 0; this.boxAim = 0;
    }
    const EA = APPS[this.from], XB = APPS[this.exitJ];
    // approach line in CENTRELINE distance. Normally the rider's own
    // (entering) side; a wrong-way rider is anchored on the oncoming-side
    // line they are HOLDING (wwLat, chosen against the oncoming traffic and
    // the queue), so pursuit and lane keeping pull the same way
    const appLat = () => {
      if (this.wrongWay) {
        // merging back: the line crosses the centreline toward the rider's own
        // side, so allow the full span (the drift step still rate-limits it)
        if (this.wwState === "merging") {
          return clamp(-this.wwLat, -Math.max(0.4, EA.outW - 0.5), Math.max(0.5, EA.inW * 0.78));
        }
        return -clamp(this.wwLat, 0.35, Math.max(0.4, EA.outW - 0.5));
      }
      return clamp(inLat(EA, this.x, this.y),
                   Math.max(0.4, EA.inW * 0.25), Math.max(0.5, EA.inW * 0.78));
    };
    let latIn, latOut;
    if (this.exited) {
      // keep the approach line the rider actually committed on (for the
      // route overlay and for a consistent junction arc), and pin the exit
      // leg to the line being ridden out
      latIn = this.committedLat ?? sampleLat(this.from);
      latOut = clamp(outLat(XB, this.x, this.y),
                     Math.max(0.4, XB.outW * 0.25), Math.max(0.5, XB.outW * 0.78));
    } else {
      // keep the current approach line AND the originally planned exit
      // gate, so the rebuilt path passes through the rider's position
      // without changing where they are going
      latIn = appLat();
      latOut = this.exitLat;
      if (this.wrongWay) this.wwPathLat = latIn;      // the line the path now runs on
    }
    // an approach re-anchor of a straight-through rider must keep the
    // through leg straight; once outbound, the exit leg keeps the line the
    // rider is actually riding instead. (A wrong-way rider enters from the
    // oncoming side: its through leg is the diagonal back to its own
    // column on the exit road, so the planned exit gate stands.)
    if (!this.exited && !this.wrongWay) {
      const AD = EA.d, BD = APPS[this.exitJ].d;
      if (AD[0] * BD[0] + AD[1] * BD[1] < -0.9) latOut = latIn;
    }
    // the commit re-anchor records the exact line the rider entered on;
    // lane-keeping and the straight-zone trim must hold THAT line, not the
    // original lane preference, or they would bend the rider back off the
    // committed turn in the last meter. Once outbound it is retained as the
    // route-overlay/arc anchor (lane keeping uses the exit line there).
    if (!this.exited) this.committedLat = latIn;
    const route = this.slip
      ? buildSlipRoute(this.from, this.exitJ, latIn, this.lane)
      : buildRoute(this.from, this.exitJ, latIn, latOut);
    this.pts = route.pts;
    this.path = route.path;
    this.exitLat = route.latOut;
    let best = 0, bd = Infinity;
    for (let k = 0; k < this.path.length; k++) {
      const d = len(this.path[k][0] - this.x, this.path[k][1] - this.y);
      if (d < bd) { bd = d; best = k; }
    }
    // an exiting rider's progress must start on the exit leg, never on a
    // junction-arc point that happens to lie nearby
    if (this.exited) {
      while (best < this.path.length - 1 &&
             len(this.path[best][0], this.path[best][1]) < cfg.junctionHalf) best++;
    }
    this.pathIdx = best;
    this.repairedUpTo = 0;       // fresh path: repair window re-armed
    this.repairT = 0.2;          // repair the fresh path right away
    this.pathVer++;              // fresh geometry: interference cache re-arms
  }

  // swap between the main box and a slip lane while the choice is still
  // physically reachable (called from the en-route re-weigh and when a
  // lane is deleted under an uncommitted rider). Rebuilds the route from
  // the rider's CURRENT position; the exit arm and gate never change.
  switchRoute(lane) {
    const A = APPS[this.from];
    const latIn = clamp(inLat(A, this.x, this.y), 0.35, A.inW - 0.5);
    this.lane = lane;
    this.slip = !!lane;
    // a bypass rider never waits at the main line; a box rider (still
    // before it, per the caller's gate) is governed by the signal again
    this.crossedLine = !!lane;
    // a through movement keeps its column (entry lateral = exit lateral),
    // exactly like reroute()'s re-anchor
    const AD = A.d, BD = APPS[this.exitJ].d;
    const through = AD[0] * BD[0] + AD[1] * BD[1] < -0.9;
    const route = lane
      ? buildSlipRoute(this.from, this.exitJ, latIn, lane)
      : buildRoute(this.from, this.exitJ, latIn, through ? latIn : this.exitLat);
    this.pts = route.pts;
    this.path = route.path;
    this.exitLat = route.latOut;
    let best = 0, bd = Infinity;
    for (let k = 0; k < this.path.length; k++) {
      const d = len(this.path[k][0] - this.x, this.path[k][1] - this.y);
      if (d < bd) { bd = d; best = k; }
    }
    this.pathIdx = best;
    this.repairedUpTo = 0;
    this.repairT = 0.4;
    this.laneChoiceT = 2;        // don't immediately re-weigh the swap
    this.pathVer++;              // fresh geometry: interference cache re-arms
  }

  // signed distance from the FRONT AXLE to the stop line, along travel dir:
  // positive = before the line, negative = past it
  // (x, y is the rear axle; the front point sits one wheelbase ahead).
  // The line stands STOP_BACK metres outside the junction rim, with the
  // pedestrian crossing in between (see constants.js).
  distToStopLine() {
    const fx = this.x + Math.cos(this.heading) * cfg.wheelbase;
    const fy = this.y + Math.sin(this.heading) * cfg.wheelbase;
    return -(fx * this.d[0] + fy * this.d[1] + cfg.junctionHalf + STOP_BACK);
  }

  // the arm whose strip we're riding along right now (null while in the junction).
  // lat is the CENTRELINE distance, signed toward the rider's own side of
  // the road: + = they are on the entering side, - = on the leaving side
  corridorArm() {
    const hx = Math.cos(this.heading), hy = Math.sin(this.heading);
    for (const A of APPS) {
      const along = this.x * A.u[0] + this.y * A.u[1];
      if (along < 1 || along > cfg.spawnDist) continue;
      const lat = this.x * A.r[0] + this.y * A.r[1];
      if (Math.abs(lat) > A.hw + 2) continue;
      const dot = hx * A.d[0] + hy * A.d[1];
      if (dot > 0.5) return { A, lat: lat - A.mid, sgn: 1 };      // entering: right side = +r
      if (dot < -0.5) return { A, lat: lat - A.mid, sgn: -1 };    // exiting: right side = -r
    }
    return null;
  }

  // hard safety net: bikes never leave the road surface. Allowed area is the
  // junction disk (plus a corner allowance) plus any arm's strip; anything
  // outside is projected back onto the nearest strip. The FRONT axle is
  // checked too -- its sweep in turns is what visually pokes over the edge.
  // A rider on a slip lane rides on the LANE: a hand-drawn bypass may
  // legitimately leave the road network (cut across a corner, swing wide
  // around the back), so proximity to their own lane is legal surface.
  stayOnRoad() {
    if (this.slip && this.lane && distToLane(this.x, this.y, this.lane) < 2.6) return;
    if (len(this.x, this.y) <= cfg.junctionHalf + 5) return;
    let best = null, bestViol = Infinity;
    for (const A of APPS) {
      const along = this.x * A.u[0] + this.y * A.u[1];
      if (along < 0 || along > cfg.spawnDist + 2) continue;
      const lat = this.x * A.r[0] + this.y * A.r[1];
      const viol = Math.abs(lat) - A.hw;
      if (viol <= 0) { best = { A, along, lat }; break; }   // inside this arm
      if (viol < bestViol) { bestViol = viol; best = { A, along, lat }; }
    }
    if (!best) return;
    const HW = Math.max(0.3, best.A.hw - 0.3);
    const lat2 = clamp(best.lat, -HW, HW);
    const along2 = clamp(best.along, 0, cfg.spawnDist);
    this.x = best.A.u[0] * along2 + best.A.r[0] * lat2;
    this.y = best.A.u[1] * along2 + best.A.r[1] * lat2;
    // front axle: shift the whole bike inward by the front wheel's overhang
    const fx = this.x + Math.cos(this.heading) * cfg.wheelbase;
    const fy = this.y + Math.sin(this.heading) * cfg.wheelbase;
    const overF = Math.abs(fx * best.A.r[0] + fy * best.A.r[1]) - HW;
    if (overF > 0) {
      const s = Math.sign(fx * best.A.r[0] + fy * best.A.r[1]);
      this.x -= best.A.r[0] * s * overF;
      this.y -= best.A.r[1] * s * overF;
    }
  }

  // past the junction, a bike must stay WELL inside the right half of its
  // exit road: at least a quarter of the road width off the centerline (i.e.
  // around the middle of the outgoing half) -- riders hugging the centerline
  // meet oncoming traffic head-on. Lateral position in the outgoing frame is
  // clamped accordingly (the `or` side, negative in the entering frame `r`).
  // A right turn must LAND here -- a wide exit swing that carries the bike
  // across the centerline is pulled back.
  clampToRight() {
    if (!this.exited) return;
    if (len(this.x, this.y) < cfg.junctionHalf * 0.9) return;   // still turning
    const A = APPS[this.exitJ];
    const along = this.x * A.u[0] + this.y * A.u[1];
    if (along < 1 || along > cfg.spawnDist + 2) return;
    const minD = Math.max(0.25, A.outW * 0.25);   // quarter of the leaving carriageway off the centreline
    const lat = outLat(A, this.x, this.y);
    if (lat < minD) {          // small tolerance avoided: centerline-hugging is what
                              // made exit and oncoming streams meet
      const p = armQ(A, along, -minD);
      this.x = p[0]; this.y = p[1];
    }
    // front axle: pull the whole bike right by the wheel's overhang so the
    // sweep of a just-completed turn can't poke back toward the centerline
    const fx = this.x + Math.cos(this.heading) * cfg.wheelbase;
    const fy = this.y + Math.sin(this.heading) * cfg.wheelbase;
    const flat = outLat(A, fx, fy);
    if (flat < minD - 0.4) {
      this.x += A.r[0] * (flat - (minD - 0.4));
      this.y += A.r[1] * (flat - (minD - 0.4));
    }
  }

  // HARD RULE: before the stop line a bike rides its own (right) half of the
  // road -- unconditionally, whether or not oncoming traffic happens to be
  // around, so lining-up, dodging or crowd pressure can never spill a rider
  // into the oncoming lane (this used to be conditional on oncoming being
  // near, which let bikes line up across the centerline against empty
  // opposing phases and then meet oncoming flow side-on).
  // A WRONG-WAY rider is on that oncoming half on purpose: for them the rule
  // mirrors -- never back over the centreline, stay on the far side of it.
  clampApproachRight() {
    if (this.crossedLine) return;
    if (len(this.x, this.y) < cfg.junctionHalf * 0.9) return;   // still turning
    const A = APPS[this.from];
    const along = this.x * A.u[0] + this.y * A.u[1];
    if (along < 1 || along > cfg.spawnDist) return;
    const lat = inLat(A, this.x, this.y);
    // each rule keeps the rider `floor` metres onto THEIR OWN side of the
    // centreline: a right-way rider at +0.25, a wrong-way rider at -0.3.
    // A rider merging back (wwState "merging") stays on the wrong-side floor
    // until it has actually crossed to +0.25 in wwScan; switching the floor
    // first would teleport it across the centreline.
    const floor = this.wrongWay ? -0.3 : 0.25;
    const off = this.wrongWay ? lat - floor : floor - lat;   // > 0 = on the wrong side of the floor
    if (off > 0) {
      const p = armQ(A, along, floor);
      this.x = p[0]; this.y = p[1];
    }
  }

  // ------------------------------------------------------------ wrong way
  // Is the queue on my road worth going around, and is the oncoming side
  // open long enough to get across to it? "Congestion" is cfg.wwQueue or
  // more riders ahead on my own road who are standing or creeping (a line
  // flowing at cruise is not a queue). The crossing needs ~2 s of oncoming
  // gap: every outbound rider on my road between me and the junction is
  // coming at me, so none may be closer than it can travel in that time.
  wwConsider() {
    const A = APPS[this.from];
    const myAl = this.x * A.u[0] + this.y * A.u[1];
    const WW_LOOK = 30;                       // m of road ahead worth scanning
    let n = 0, tail = Infinity;
    for (const o of sim.bikes) {
      if (o === this || o.exited || o.crossedLine || o.from !== this.from ||
          o.slip || o.wrongWay) continue;
      const d = myAl - (o.x * A.u[0] + o.y * A.u[1]);    // > 0: ahead of me
      if (d < 1 || d > WW_LOOK) continue;
      tail = Math.min(tail, d);
      if (o.speed > 1.5 && !o.waitingRed) continue;      // flowing: not a queue
      n++;
    }
    const no = why => { sim.wwWhy[why]++; return false; };
    // tail >= 5: never cut in right behind a rider; rolling, so the
    // crossing is a real lane change, not a shove out of a standing line
    if (n < cfg.wwQueue) return no("queue");
    if (tail < 5) return no("tail");
    if (this.speed < 1) return no("slow");
    if (this.distToStopLine() < 4) return no("late");         // too late to mean anything
    if (A.outW < cfg.bikeWid + 0.5) return no("narrow");      // no room over there at all
    // the crossing cuts across the lane(s) on my left: a right-way rider
    // never adjusts for a wrong-way one, so the crossing rider has to be
    // sure none of them is about to be where the crossing goes -- nobody
    // closing from behind, nobody just ahead in the column next to me
    const myQ = inLat(A, this.x, this.y);
    for (const o of sim.bikes) {
      if (o === this || o.exited || o.crossedLine || o.from !== this.from || o.wrongWay) continue;
      const d = myAl - (o.x * A.u[0] + o.y * A.u[1]);    // > 0: ahead of me, < 0: behind
      if (d <= -6 || d >= 2.5) continue;
      if (d < 0 ? o.speed >= this.speed - 0.3 : inLat(A, o.x, o.y) < myQ + 0.9) return no("neighbour");
    }
    // The crossing rides BEHIND an oncoming rider that has just passed: the
    // next one must still be `WW_CROSS_T` seconds away. That is less than
    // the crossing takes on purpose -- for the first couple of seconds the
    // rider is still on its own side of the centreline, and from then on
    // wwScan stops it for anything it cannot clear.
    for (const o of sim.bikes) {
      if (o === this || !o.exited || o.exitJ !== this.from) continue;
      const d = myAl - (o.x * A.u[0] + o.y * A.u[1]);
      if (d < -2) continue;                               // already past me
      const tMeet = Math.max(d, 0) / Math.max(Math.max(o.speed, 0) + Math.max(this.speed, 1), 1.5);
      if (tMeet < WW_CROSS_T) return no("oncoming");
    }
    return true;
  }

  startWrongWay() {
    const A = APPS[this.from];
    this.wrongWay = true;
    this.wwState = "wrong";
    this.wwMergeT = 0.4;
    sim.wwCrossings++;
    // the right-hand rules below all key off slide/committed lines; a
    // wrong-way rider has a line of its own
    this.slideLat = 0; this.slideAim = 0;
    this.boxSlide = 0; this.boxAim = 0;
    this.wwLat = -inLat(A, this.x, this.y);      // starts where the rider is now...
    this.wwAim = WW_LINE_MIN;                    // ...and slides toward the centreline
    // re-anchor the route on the oncoming-side line (same exit gate; the
    // approach leg simply runs where the rider is going)
    this.reroute();
    addHeat(this.x, this.y, 0.3);                // the crossing is the conflict point
  }

  // Should this wrong-way rider merge back onto its own carriageway? Riders
  // cross over only to get past a queue, and in reality they return to their
  // own side once the queue is behind them and a gap opens -- they do NOT
  // ride the oncoming lane all the way into the junction. Called a few times
  // a second while wwState === "wrong". Merging is done only into a clear
  // own-side gap, because right-way riders never adjust for a wrong-way
  // rider (hardened rule): the merger must not create a conflict at all.
  wwMergeCheck() {
    if (this.wwState !== "wrong" || this.crossedLine) return;
    const A = APPS[this.from];
    const sp = Math.max(this.speed, 0);
    const dl = this.distToStopLine();
    if (dl < 4 + sp * 1.5) return;                        // too close to the line
    const line = clamp(laneLat(A.inW, this.laneBias), 0.4, Math.max(0.4, A.inW - 0.8));
    // The whole strip from the centreline out to the target line must be
    // clear: the rider crosses every own-side column in between, and own-side
    // riders never yield to a wrong-way rider (hardened rule), so any rider
    // in the crossing strip ahead or closing from behind is a contact.
    for (const o of sim.bikes) {
      if (o === this || o.exited || o.wrongWay || o.from !== this.from || o.crossedLine) continue;
      const latO = inLat(A, o.x, o.y);
      if (latO <= 0 || latO >= line + 1.0) continue;
      const along = (o.x - this.x) * this.d[0] + (o.y - this.y) * this.d[1];
      if (along > 5 + sp * 1.0) continue;                 // far enough ahead not to matter
      if (along < -(3 + 1.6 * Math.max(o.speed, 0.5))) continue;
      return;                                             // blocked: wait for a gap
    }
    this.wwState = "merging";
    this.wwAim = -line;                                   // wwLat: own side is negative
  }

  // On the wrong side of the approach road. Oncoming riders NEVER adjust for
  // a wrong-way rider, so all the giving way is done here, as a hard speed
  // cap (wwCap) plus a held line (wwLat -> wwAim, rate-limited like every
  // other lateral move):
  //   * line: as close to the centreline as the oncoming lines allow -- a
  //     wrong-way rider's right IS the centreline -- sliding toward the road
  //     edge when an oncoming rider's line leaves no room there. The
  //     right-way queue on the other side of the centreline counts too: a
  //     line must clear its columns (they are beside the rider, not ahead)
  //   * speed: cruise is capped well down; an oncoming rider that cannot be
  //     cleared laterally in time is stopped for, short of their line
  // A line only counts as available if the rider can actually REACH it
  // before the nearest oncoming rider arrives (a standing bike can barely
  // shift at all). Riders within ~30 m but outside the action range only
  // steer the CHOICE of line, so the rider pre-positions before it gets
  // critical.
  wwScan(dt, hx, hy) {
    const A = APPS[this.from];
    const W = A.outW, eMin = WW_LINE_MIN, eMax = W - 0.45;
    const need = wwNeed();
    const merging = this.wwState === "merging";      // riding back to my own side
    const e = outLat(A, this.x, this.y);             // my distance from the centreline
    // lateral drift rate (m/s): the rider's rate-limited slide, itself
    // bounded by the 30 deg heading limit -- a slow or standing bike can
    // barely shift sideways at all, which the reach test below must know
    const rho = Math.min(lerp(1.1, 0.45, cfg.discipline / 100), 0.5 * Math.max(this.speed, 0));
    const vMe = Math.max(this.speed, 0);
    // candidate lines across the oncoming carriageway
    const lines = [];
    for (let c = eMin; c < eMax; c += 0.3) lines.push(c);
    lines.push(eMax);
    let cap = this.crossedLine ? Infinity : this.cruise * WW_SPEED;   // cautious pace
    const soft = new Array(lines.length).fill(0);     // riders farther off: pre-position
    const hit = new Array(lines.length).fill(0);      // riders close: the line overlaps them
    let blocked = false, stopGap = Infinity, threatE = e;
    const threats = [];                                // lines of every oncoming rider in sight
    for (const o of sim.bikes) {
      if (o === this) continue;
      let oncoming = false;
      if (o.exited) {                                  // outbound along my road: oncoming
        if (o.exitJ !== this.from) continue;
        oncoming = true;
      } else if (o.crossedLine || o.from !== this.from || o.wrongWay) continue;
                                                     // the right-way queue on my road
      const rx = o.x - this.x, ry = o.y - this.y;
      const ahead = rx * hx + ry * hy;
      // an oncoming rider's front axle points at me, a wheelbase ahead of its rear one
      // Once the other rider is BEHIND me it has passed: it no longer holds me.
      // (The old test only dropped riders more than 2.4 m behind, so an
      // oncoming rider 2.5-3 m behind -- already past -- still counted as
      // "ahead", gave a negative stopping gap, and pinned a wrong-way rider
      // at a standstill inside the box until that rider had moved on.)
      if (ahead < -0.3 || ahead > 30) continue;
      const eO = outLat(A, o.x, o.y);                    // their line
      const vO = oncoming ? Math.max(o.speed, 0.6) : 0;  // a queue doesn't close on me
      const ttc = Math.max(ahead, 0) / (vO + Math.min(vMe, this.cruise * WW_SPEED));
      const near = ahead < WW_ACTION;
      if (oncoming) threats.push(eO);
      // every line that would overlap them is out -- marked whether or not
      // my own line already clears them (or the rider would slide back
      // onto a line it just left as soon as it had left it)
      for (let k = 0; k < lines.length; k++) {
        if (Math.abs(lines[k] - eO) < need) { if (near) hit[k]++; else soft[k]++; }
      }
      if (!near || !oncoming) continue;
      if (ahead < 6) cap = Math.min(cap, this.cruise * 0.4);   // pass at a brisk walk's pace
      // oncoming and my own line is in their path: I must shift `shift`
      // metres to clear them, and can only manage `reach` before they are
      // here. Not enough: stop short of their line.
      const shift = need - Math.abs(e - eO);
      if (shift > 0 && shift > rho * Math.max(ttc - 0.25, 0)) {
        blocked = true;
        const gap = ahead - 2 * cfg.wheelbase - 0.5;        // front axle to front axle
        if (gap < stopGap) { stopGap = gap; threatE = eO; }
      }
    }
    // the line.
    //   * An oncoming rider I can see whose line overlaps MINE: move now,
    //     to the clear line nearest my own, whatever the shift costs.
    //     (Waiting until it is "near" leaves the rider drifting the wrong
    //     way with no time to come back: momentum has to be paid for too.)
    //   * Otherwise: the clear line nearest the centreline; or, if a line
    //     that also clears the riders farther off costs less than
    //     WW_PREPOSITION metres, that one (cheap pre-positioning).
    let c0 = -1, c1 = -1, best = 0, bestScore = Infinity, threat = false;
    for (let k = 0; k < lines.length; k++) {
      if (!hit[k]) { if (c0 < 0) c0 = lines[k]; if (c1 < 0 && !soft[k]) c1 = lines[k]; }
      const s = hit[k] * 1e6 + soft[k] * 10 + lines[k];   // only used when no line is clear
      if (s < bestScore) { bestScore = s; best = k; }
    }
    if (blocked) {
      // an oncoming rider I cannot clear: lean away from their line as far
      // as the road allows, and stop for it
      const away = e === threatE ? (e + need <= eMax ? 1 : -1) : Math.sign(e - threatE);
      this.wwAim = clamp(e + away * need, eMin, eMax);
      cap = Math.min(cap, Math.sqrt(2 * BRAKE * Math.max(stopGap, 0)));
      addHeat(this.x, this.y, 0.06);                   // yielding to oncoming traffic
    } else if (merging) {
      // keep heading for the own-side line chosen by wwMergeCheck; oncoming
      // traffic still governs the speed through `blocked` / `cap` above
      this.wwAim = -clamp(laneLat(A.inW, this.laneBias), 0.4, Math.max(0.4, A.inW - 0.8));
    } else if (c0 < 0) {
      this.wwAim = lines[best];                       // nothing clears: the least overlapped
    } else {
      // does an oncoming rider I can see overlap my own line (with a margin)?
      for (const t of threats) if (Math.abs(e - t) < need + 0.25) threat = true;
      if (threat && c1 >= 0) {
        this.wwAim = c1;                              // the clear line nearest my own
      } else {
        this.wwAim = (c1 >= 0 && c1 - c0 <= WW_PREPOSITION) ? c1 : c0;
      }
    }
    this.wwLat += clamp(this.wwAim - this.wwLat, -rho * dt, rho * dt);
    // merged back: from now on this rider is an ordinary right-way rider on
    // its own carriageway (the wrong-side rules and the oncoming yield end)
    if (merging && (inLat(A, this.x, this.y) > 0.25 || this.crossedLine)) {
      this.wrongWay = false;
      this.wwState = "own";
      this.wwDone = true;                              // never cross over a second time
      this.wwCap = null;
      this.wwHold = false;
      this.wwLat = 0;
      this.wwAim = 0;
      this.reroute();
      return;
    }
    // keep the PLANNED path on the held line: pursuit and lane keeping must
    // pull the same way, or the rider is pinned between them (throttled --
    // the line itself only moves at the drift rate)
    this.wwAnchorT -= dt;
    if (this.wwAnchorT <= 0 && Math.abs(-this.wwLat - this.wwPathLat) > 0.3 && !this.crossedLine) {
      this.wwAnchorT = 0.3;
      this.reroute();
    }
    this.wwHold = blocked;
    this.wwCap = cap;
  }

  update(dt) {
    const hx = Math.cos(this.heading), hy = Math.sin(this.heading);
    const disc = cfg.discipline / 100;

    // ---- follow the PLANNED PATH (decided at spawn): advance progress along
    // it, then aim at a speed-scaled look-ahead point (pure pursuit). All
    // reactive behavior below merely deviates from the path -- pursuit
    // smoothly brings the bike back to it.
    while (this.pathIdx < this.path.length - 1) {
      const p = this.path[this.pathIdx], q = this.path[this.pathIdx + 1];
      const ex = q[0] - p[0], ey = q[1] - p[1];
      const t = ((this.x - p[0]) * ex + (this.y - p[1]) * ey) / (ex * ex + ey * ey || 1);
      if (t > 1) this.pathIdx++;
      else break;
    }
    // Inside the junction a shove/dodge can carry a rider a meter or two off
    // the line while the projection rule keeps pathIdx parked at the box
    // entry. The look-ahead then points at a part of the turn already passed,
    // and the rider visibly cuts/swings to chase it. Snap progress to the
    // nearest point within a short forward window -- advance only, never
    // backwards -- so pursuit always looks from the right part of the route.
    if (this.crossedLine && !this.exited) {
      const wEnd = Math.min(this.path.length - 1, this.pathIdx + 14);
      let best = this.pathIdx, bd = Infinity;
      for (let k = this.pathIdx; k <= wEnd; k++) {
        const dx = this.path[k][0] - this.x, dy = this.path[k][1] - this.y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = k; }
      }
      if (best > this.pathIdx) this.pathIdx = best;
    }
    // ---- straight-leg re-snap: if the rider has ended up well off their
    // planned line while riding a road straight (a dodge, a squeeze slide,
    // crowding), re-plan the route through where they actually are NOW.
    // Pursuit would otherwise bend the ride back to the OLD line, and an
    // offset chase is what folds a straight into a zigzag. (Slip riders
    // re-snap onto the same fixed channel, so they lose nothing.) Short
    // cooldown: a rider still pinned sideways re-snaps at most twice a
    // second, and clean riders never trigger.
    // Only on a road STRAIGHT clear of the box (approach or exit leg), and
    // only on the arm the rider is actually meant to be riding -- the old
    // gate fired anywhere a heading-aligned arm strip happened to contain the
    // bike, including inside the junction, and replanned turns mid-flight.
    const snapCor = this.corridorArm();
    const onStraightLeg = snapCor && len(this.x, this.y) > cfg.junctionHalf + 2 &&
      ((!this.crossedLine && snapCor.sgn > 0 && snapCor.A.i === this.from) ||
       (this.exited && snapCor.sgn < 0 && snapCor.A.i === this.exitJ));
    // (re-snaps are also suspended while the rider's own signal is red: a
    // queue shoved sideways by crowd pressure re-plans every half-second as
    // it creeps, and each replan bakes the queue's offset into the route.
    // Advisory mode keeps replanning: a red rider there is ROLLING, not
    // parked -- only a stopped yielder freezes its route)
    if (this.rerouteT <= 0 && this.speed > 0.5 && onStraightLeg &&
        !(!this.crossedLine && light.stateFor(this.from) === "red" &&
          (!cfg.advisory || this.waitingRed))) {
      // only re-snap an ALIGNED offset -- riding straight but parked in the
      // wrong lateral spot. Blessing a mid-maneuver diagonal made the dodge
      // itself the plan and riders crabbed down the straights (regression:
      // approach freeMean p90 went 0 -> 3+ deg). An off-axis rider first
      // straightens via pursuit -- a small S, not a big zigzag -- and only
      // then qualifies for a re-snap, which then holds them straight.
      const a = this.path[this.pathIdx];
      const b2 = this.path[Math.min(this.pathIdx + 1, this.path.length - 1)];
      const angOff = Math.abs(normAngle(Math.atan2(b2[1] - a[1], b2[0] - a[0]) - this.heading));
      if (angOff < 0.25) {
        let off = Infinity;
        const lim = Math.min(this.path.length - 1, this.pathIdx + 40);
        for (let k = this.pathIdx; k <= lim; k++) {
          const p = this.path[k];
          const d = len(p[0] - this.x, p[1] - this.y);
          if (d < off) off = d;
        }
        if (off > 1.0) {
          this.rerouteT = 0.5;
          this.reroute();
        }
      }
    }
    // ---- commit the turn on the line the rider actually reached. Just
    // before the stop line, re-anchor the route (same exit gate) onto the
    // current lateral line. A rider who slid to an offset column during the
    // approach would otherwise enter the box a lane-width off the planned
    // turn and visibly veer across the centre to rejoin it -- the worst
    // "illogical turn" cases were exactly this.
    if (!this.crossedLine && !this.committed && this.distToStopLine() < 0.6) {
      this.committed = true;
      this.reroute(true);
    }
    // longer look-ahead = larger turning radius = the bike sweeps smooth
    // arcs instead of twitching onto each new path segment. High discipline
    // shortens it: corner-cutting reads as "not following the route".
    let lookL = clamp(lerp(4 + this.speed * 1.4, 2.2 + this.speed * 0.8, disc), 3.2, 10);
    // inside the box, track the turn tightly: pure pursuit with a long look-
    // ahead rides a CHORD inside the arc (heading ~look/2R off the tangent),
    // which cuts the corner and reads as a swing across the junction that
    // has nothing to do with the rider's route. 0.55x keeps the offset small
    // while the steering low-pass still smooths the inputs.
    if (this.crossedLine && !this.exited) lookL = clamp(lookL * 0.55, 2.2, 5);
    let look = this.path[this.path.length - 1];
    let acc = 0;
    for (let k = this.pathIdx; k < this.path.length - 1; k++) {
      const p = this.path[k], q = this.path[k + 1];
      const segL = len(q[0] - p[0], q[1] - p[1]);
      if (acc + segL >= lookL) {
        const f2 = (lookL - acc) / (segL || 1);
        look = [p[0] + (q[0] - p[0]) * f2, p[1] + (q[1] - p[1]) * f2];
        break;
      }
      acc += segL;
    }

    // ---- desired direction: along the planned path, blended with deviation
    const toLX = look[0] - this.x, toLY = look[1] - this.y;
    const toLDist = len(toLX, toLY);
    let desX = toLX / (toLDist || 1), desY = toLY / (toLDist || 1);

    // ---- speed target: the rider's own wander rides on the base cruise -- a
    // slow attention drift plus a small pedal-stroke flutter. Every consumer
    // below applies Math.min(target, ...) caps, so the wander only shows when
    // riding FREE: red stops, corners and following never lift their limits.
    let target = this.cruise * clamp(
      1 + this.wanderAmp * Math.sin(TAU * this.wanderF * sim.time + this.phW)
        + this.cadAmp * Math.sin(TAU * this.cadF * sim.time + this.phW * 1.7),
      0.92, 1.08);
    // Which rule is holding the speed down to (near) zero right now. Purely
    // for OBSERVING clogs -- tools/watch prints it on a stopped rider -- it
    // feeds nothing back into the simulation. Every site that can cap the
    // target below a crawl tags it; the last one to fire is the one that
    // holds the rider.
    let why = "";

    // cornering speed from the PLANNED path: find the bend ahead and use an
    // approach profile -- cruise until braking distance demands slowing, so
    // riders don't crawl toward a turn that's still far away (this was the
    // entry-clog: bikes braking for a bend 10 m before they needed to)
    {
      let s = 0;                                    // arc length to the bend
      let vBend = Infinity;
      for (let k = this.pathIdx; k < this.path.length - 2; k++) {
        const p = this.path[k], q = this.path[k + 1], r = this.path[k + 2];
        const c1x = q[0] - p[0], c1y = q[1] - p[1];
        const c2x = r[0] - q[0], c2y = r[1] - q[1];
        const lA = len(c1x, c1y), lB = len(c2x, c2y);
        s += lA;
        if (lA > 0.01 && lB > 0.01) {
          const cosA = clamp((c1x * c2x + c1y * c2y) / (lA * lB), -1, 1);
          const kappa = Math.acos(cosA) / Math.max((lA + lB) / 2, 1);
          // radius under ~11 m: a real bend. The junction arcs are now built
          // from 7 curve points, so the estimated curvature is the TRUE one
          // (turn angle spread over every 1.2 m segment) instead of the old
          // chord-joint artifact ~3x larger -- the threshold tracks the real
          // corner radius, or wide junction turns stop triggering slowdowns
          if (kappa > 1 / 11) {
            vBend = cornerSpeed(kappa);
            break;
          }
        }
        if (s > 40) break;                          // no bend worth planning for
      }
      if (isFinite(vBend)) {
        target = Math.min(target, Math.sqrt(vBend * vBend + 2 * COMFORT_DECEL * Math.max(s - 3, 0)));
      }
    }

    // ---- unsignalized junction: shed pace over the last meters before the
    // line so entry riders arrive with margin to scan for conflicts (the
    // tracker footage of the shared-space junction shows exactly this --
    // riders drift in slower than cruise and roll through the box). A
    // signalled green keeps full speed: there the signal, not the rider,
    // has already arbitrated the box.
    if (!cfg.lightsOn && !this.crossedLine) {
      const dl = this.distToStopLine();
      if (dl > 0 && dl < SCAN_DIST) {
        target = Math.min(target, this.cruise * (0.7 + 0.3 * dl / SCAN_DIST));
      }
    }

    // catch-up guard: heading far off the planned tangent -> slow and recover
    {
      const tP = this.path[Math.min(this.pathIdx + 2, this.path.length - 1)];
      const angPath = Math.abs(normAngle(Math.atan2(tP[1] - this.y, tP[0] - this.x) - this.heading));
      if (angPath > 0.6) target = Math.min(target, Math.max(1.5, this.cruise * 0.4));
    }

    // ---- keep the plan clear: periodically deform the junction portion of
    // the planned path around bikes occupying it (swerve is planned, not
    // improvised), preferring empty space
    this.repairT -= dt;
    if (this.repairT <= 0) {
      this.repairT = 0.5;
      // slip lanes are a fixed channel: deformation would drag the arc
      // across the corner island. Low discipline -- or anyone who has been
      // standing in the buildup for a few seconds (planning the way through
      // a clog beats improvising it, whatever the rider's usual discipline):
      // pre-deforming the plan reads as "swerve" and disciplined riders
      // don't do it while the queue is still moving.
      if ((disc < 0.5 || this.queueFor > 3) && !this.exited && !this.slip &&
          len(this.x, this.y) < cfg.junctionHalf + 22) this.repairPath();
    }
    this.rerouteT -= dt;

    // ---- en-route route choice: while the rider is still upstream of the
    // OUTERMOST bypass branch (every option -- box or any lane -- is then
    // physically reachable from the road) and still has road before the
    // stop line, re-weigh the live congestion every ~2 s and swap on a
    // CLEAR win (2.5 s hysteresis so the split never flaps). This is what
    // keeps the junction self-balancing under changing load.
    this.laneChoiceT -= dt;
    // not while standing at a red: the re-weigh would fire every 2 s against
    // live queue lengths that jitter as riders pack, flapping the box/lane
    // choice, and a swap made from inside a standing queue has to carve a
    // fresh diagonal through it. Once rolling again the re-weigh resumes.
    // (Advisory mode: only a STOPPED yielder counts as standing at red.)
    // A wrong-way rider never re-weighs: a bypass branches off the rider's
    // own side of the road, and they have left it.
    if (this.laneChoiceT <= 0 && !this.exited && !this.wrongWay && this.distToStopLine() > 4 &&
        !(!this.crossedLine && light.stateFor(this.from) === "red" &&
          (!cfg.advisory || this.waitingRed))) {
      this.laneChoiceT = 2;
      // only the willing re-weigh onto a bypass; an unwilling rider (or
      // one already committed past every branch) keeps the box
      const lanes = this.slipWilling
        ? cfg.slipLanes.filter(l => l.from === this.from && l.to === this.exitJ)
        : [];
      if (lanes.length) {
        const A = APPS[this.from];
        const myAlong = this.x * A.u[0] + this.y * A.u[1];
        const maxBr = Math.max(...lanes.map(
          l => l.pts[0][0] * A.u[0] + l.pts[0][1] * A.u[1]));
        if (myAlong > maxBr + 4) {
          const mainT = mainRouteCost(this.from, this.exitJ);
          let best = null, bestT = Infinity;
          for (const l of lanes) {
            const t = laneCost(l);
            if (t < bestT) { bestT = t; best = l; }
          }
          this.est = { main: mainT, lane: bestT };   // refresh the pick label
          const curT = this.lane ? laneCost(this.lane) : mainT;
          let want = this.lane;
          if (this.lane && mainT + 2.5 < curT && (!best || mainT + 2.5 < bestT)) want = null;
          else if (!this.lane && best && bestT + 2.5 < mainT) want = best;
          else if (this.lane && best && best !== this.lane && bestT + 2.5 < curT) want = best;
          if (want !== this.lane) this.switchRoute(want);
        }
      }
    }

    // ---- wrong-way decision: a willing rider with a real queue ahead, and
    // a gap in the oncoming flow to cross the centreline in, moves over
    // (see wwConsider). Checked a couple of times a second while eligible.
    if (this.wwWilling && !this.wrongWay && !this.crossedLine && !this.wwDone) {
      this.wwT -= dt;
      if (this.wwT <= 0) {
        this.wwT = 0.4;
        if (this.wwConsider()) this.startWrongWay();
      }
    }
    // a wrong-way rider merges back onto its own carriageway once the queue
    // it crossed for is behind it and an own-side gap is open (wwMergeCheck)
    if (this.wwState === "wrong" && !this.exited) {
      this.wwMergeT -= dt;
      if (this.wwMergeT <= 0) {
        this.wwMergeT = 0.4;
        this.wwMergeCheck();
      }
    }
    // on the wrong side: pick the line and the speed the oncoming traffic
    // allows (a hard cap, applied after every other speed lift below)
    if (this.wrongWay && !this.exited) this.wwScan(dt, hx, hy);

    // ---- squeeze mode: standing in a buildup for a while relaxes every
    // politeness and lane-discipline rule in favor of getting forward --
    // riders slide through gaps, set up off their line, and stop treating
    // beside-the-path riders as blockers. Red lights still govern.
    // Only NEAR the junction though: farther out bikes go straight.
    // Queue time now counts at RED LIGHTS too (the old !waitingRed reset
    // meant the biggest buildup of all never triggered packing), and while
    // creeping: a queue rolling at walking pace is still a queue.
    this.queueFor = this.speed < 1.2 ? this.queueFor + dt : 0;
    const nearJ = len(this.x, this.y) < cfg.junctionHalf + 35;
    // platoon window: queueFor zeroes the moment a rider rolls at 1.2 m/s, so
    // a discharging queue dropped back to the open-road gap (1.5 m + 0.7 s)
    // within a second of starting, and the released line spread to ~6 m per
    // rider inside the box. The queue stays PACKED for 4 s after it starts
    // moving: armed while queued, run down only while flowing.
    if (this.queueFor > 0.8) this.platoonFor = 4;
    else if (this.platoonFor > 0) this.platoonFor = Math.max(0, this.platoonFor - dt);
    // Patience erodes with waiting time at EVERY discipline setting: strict
    // line-holders hold the line only until it obviously isn't moving, then
    // filter like everyone else (2 s for free riders, up to ~6 s for strict
    // ones). The old disc < 0.5 gate meant default 60% discipline never
    // entered squeeze mode at all -- all the gap-filling machinery below
    // was dead code at the shipped settings.
    const squeeze = nearJ && this.queueFor > 2 + 4 * disc;
    // the AIMED slide decays once the rider is flowing freely again, and
    // fast when they leave the junction approach (no weaving on open road).
    // On the exit road it decays at the normal rate: an overtaking line
    // must PERSIST, or riders fall back into the line they just escaped.
    // slideLat chases the aim at a rate limit (see the drift step below),
    // so the offset unwinds as a gentle return-to-line, not a jump.
    if (this.speed > 3 || !nearJ) {
      this.slideAim *= Math.max(0, 1 - (!nearJ ? 2.5 : 0.8) * dt);
      this.boxAim *= Math.max(0, 1 - (!nearJ ? 2.5 : 0.8) * dt);
      this.boxSlide *= Math.max(0, 1 - (!nearJ ? 2.5 : 0.8) * dt);
    }

    // ---- straight zones: riders hold a line PARALLEL to the road axis --
    // within 20 m of the stop line, and beyond 5 m past the junction on
    // the exit road. Turning there read as pointless diagonal riding;
    // dodges in the zone are handled by braking, and gap-filling only
    // happens in the stretch before the zone. (axis + target lateral
    // spot; the override itself is applied just before integrating)
    // `side` says which side of the centreline the rider's own carriageway
    // is on (+ = entering, - = leaving), `mid`/`w` describe it; tgt is a
    // CENTRELINE distance on that side (see the straight-zone override).
    let SZ = null;
    if (!this.crossedLine) {
      const dl = this.distToStopLine();
      if (dl < 20 && dl > -0.3) {
        if (this.wrongWay) {
          // a wrong-way rider holds their oncoming-side line instead; while
          // MERGING back the target crosses the centreline onto the own side
          const A0 = APPS[this.from];
          const merging = this.wwState === "merging";
          const W = merging ? Math.max(A0.outW, A0.inW) : A0.outW;
          const tgt = merging
            ? clamp(-this.wwLat, -(A0.outW - 0.6), Math.max(0.4, A0.inW - 0.75))
            : clamp(-this.wwLat, -(A0.outW - 0.6), -0.4);
          SZ = { ax: this.d[0], ay: this.d[1], side: 1, mid: this.mid, w: W, tgt };
        } else {
        SZ = {
          ax: this.d[0], ay: this.d[1], side: 1, mid: this.mid, w: this.inW,
          // same formula as the spawn offset, plus any held slide so
          // parallel columns persist right up to the line -- floored well
          // into the right half so a held slide can never aim across the
          // centerline (matches clampApproachRight's hard rule)
          tgt: clamp((this.committedLat ?? laneLat(this.inW, this.laneBias)) + this.slideLat,
                     0.35, Math.max(0.35, this.inW - 0.75)),
        };
        }
      }
    } else if (this.exited) {
      const EA = APPS[this.exitJ];
      if (this.x * EA.u[0] + this.y * EA.u[1] > cfg.junctionHalf + 5) {
        // target spot includes any held slide, so an overtaking line on the
        // exit road isn't fought by the straight-zone trim; the floor keeps
        // the trim from aiming a rider back toward the centerline
        SZ = { ax: -EA.d[0], ay: -EA.d[1], side: -1, mid: EA.mid, w: EA.outW,
               tgt: clamp((this.exitLat ?? 0.6) + this.slideLat,
                          Math.max(0.3, EA.outW * 0.25), Math.max(0.3, EA.outW - 0.75)) };
      }
    }

    // ---- traffic light (only before crossing the stop line)
    this.waitingRed = false;
    const state = light.stateFor(this.from);
    // Yellow-light stop/go decision, taken ONCE at the green -> yellow edge:
    // a rolling rider that can no longer stop comfortably before the line is
    // in the dilemma zone and commits to proceeding (keeps its pace through
    // the box) instead of braking hard, hesitating and creeping over anyway.
    if (state === "yellow" && this.sigState === "green" && !this.crossedLine && !this.slip) {
      const dlY = this.distToStopLine();
      const dStopC = (this.speed * this.speed) / (2 * COMFORT_DECEL);
      this.yellowGo = dlY > 0 && dlY < dStopC + YELLOW_MARGIN && this.speed > 1.5;
    }
    if (state !== "yellow") this.yellowGo = false;
    this.sigState = state;
    if (state !== "green" && !this.crossedLine) {
      const dl = this.distToStopLine();
      // The signal owns a rider up to the line AND a rider that already stood at
      // it: the capsule push of the queue behind can shove a standing rider a few
      // decimetres past the line (well short of the 1.8 m that counts as having
      // crossed). With the rule ending at -0.3 m such a rider came out from under
      // the signal and rode through the red. A rider still rolling keeps the old
      // margin so a yellow-light crossing is never cut off.
      const atLine = dl > -0.3 || (this.speed < 0.5 && dl > -cfg.bikeLen);
      const yellowProceed = state === "yellow" && this.yellowGo && !cfg.advisory;
      if (atLine && cfg.advisory) {
        // ADVISORY mode: the signal is a suggestion, not a stop. The rider
        // rolls up at scanning pace and must give way to anyone whose signal
        // is green AND whose committed route interferes with mine -- or who
        // is already riding through my crossing zone (a mid-box clearing
        // rider outranks the signal). ETA comparison, exactly like the
        // left-turn yield: I only give way if they'd still be in the box
        // while I am. After a few seconds of courtesy the rider takes the
        // gap instead of trapping itself at the line.
        if (dl < SCAN_DIST) {
          target = Math.min(target, this.cruise * (0.55 + 0.45 * dl / SCAN_DIST));
        }
        let interfere = false;
        if (dl < 15) {
          const myEta = (dl + 2 * cfg.junctionHalf) / Math.max(this.speed, 1.5);
          for (const o of sim.bikes) {
            if (o === this || o.exited) continue;
            const oIn = len(o.x, o.y) < cfg.junctionHalf + 2;
            if (!oIn && light.stateFor(o.from) !== "green") continue;
            if (!oIn && o.crossedLine) continue;      // outbound on the exit leg
            if (!oIn && o.distToStopLine() > 20) continue;   // not a factor yet
            if (!pathsCross(this, o)) continue;       // routes never meet
            const oEta = oIn ? 0 : o.distToStopLine() / Math.max(o.speed, 1.5);
            if (oEta > myEta) continue;               // both clear before they meet
            interfere = true; break;
          }
        }
        this.advFor = interfere ? this.advFor + dt : 0;
        if (interfere && this.advFor < 4) {
          const vStop = Math.sqrt(2 * BRAKE * Math.max(dl - 0.3, 0) * 0.85);
          target = Math.min(target, dl < 0.4 ? 0 : vStop);
          if (target < 0.5) why = "adv";
          if (state === "red") this.waitingRed = target < 1;
        }
      } else if (atLine && !yellowProceed) {
        // FEATHERED planned stop: the hard envelope decides when braking
        // starts (a full comfort profile from ~6.7 m out spread saturation
        // queues over ~2.5x the road and cost ~15% throughput), then a short
        // gentle tail owns the landing -- decel falls under 1 m/s^2 into the
        // stop, the brake-late-release-to-stop of a real rider. (A per-rider
        // stop-distance trait was tried here and dropped: it cost another
        // ~10% at saturation. FEATHER_DECEL above records the value the full
        // feather used.)
        // firm LATE brake, FEATHERED release over the last meter: the hard
        // envelope decides when braking starts (packed queues at saturation --
        // a pure 1.5 m/s^2 feather eased off 6.6 m out, spread standing
        // queues over ~2.5x the road and cost ~15% throughput, and even a
        // fudge-shifted 1.2 m tail cost ~10), then a short gentle tail owns
        // the landing: decel falls under 1 m/s^2 into the stop.
        // Brake-late-release-to-stop is how real riders come to rest. The
        // target never goes negative: a rider that overshot the line by a
        // few centimetres stops where it is instead of backing up (the old
        // `0.95 * dl + 0.03` went below zero just past the line).
        const vHard = Math.sqrt(2 * BRAKE * Math.max(dl, 0) * 0.85);
        const vStop = dl > 0.9 ? vHard : Math.max(0, 0.95 * dl + 0.03);
        target = Math.min(target, dl < 0.15 ? 0 : vStop);
        if (target < 0.5) why = "red";
        // a rider already STOPPED at yellow stands at the line like at red:
        // without this the creep nudge below fired through the yellow, and
        // queue fronts were already rolling when green arrived (the mass
        // jump-the-gun). Rolling yellow arrivals keep the proceed rule.
        if (state === "red" || (state === "yellow" && this.speed < 0.4)) {
          this.waitingRed = target < 1;
          if (this.waitingRed) this.stoodRed = true;   // arms the green reaction hold
        }
      }
    }
    // ---- green launch clock: from the moment my light turns green while I'm
    // part of the standing queue (queueFor already banked at red, and still
    // counting -- a queue rolling below walking pace is still releasing) the
    // clock runs. It gates the launch anticipation in car-following and
    // freezes new gap-fill aims, so the queue starts as a wave instead of
    // rider-by-rider. Rolling above walking pace zeroes queueFor and thus the
    // clock; a rider never queued at green never starts one.
    if (cfg.lightsOn && !this.crossedLine && !this.exited && state === "green" &&
        this.queueFor > 0.8) {
      this.launchT = Math.min(this.launchT + dt, 8);
    } else {
      this.launchT = 0;
    }

    // ---- left-turn yield: don't enter the box across oncoming traffic.
    // Yield to an oncoming rider already in the box, or one that would reach
    // the conflict zone first (ETA comparison). Who counts as "oncoming
    // traffic I must wait for":
    //   * an oncoming RIGHT-turner does not (it merges into the road I am
    //     turning into and gives way to me -- see negotiate);
    //   * a rider in the box counts only while it has not yet passed the
    //     point where my turn crosses its lane (it used to be "any oncoming
    //     rider anywhere in the box", so a stream that had already gone by
    //     still held every left-turner at the line);
    //   * a rider still approaching counts only if its own signal is green.
    // After 3.5 s of waiting the turner takes a REAL gap -- the nearest
    // oncoming rider at least half a second behind its own arrival -- rather
    // than the first one that comes: forcing it put the turner in the box in
    // front of the stream, where it stopped for every oncoming rider (they
    // have priority) and blocked the riders behind it.
    this.leftYield = false;
    this.leftGap = Infinity;            // s: nearest oncoming ETA minus my own
    if (!this.crossedLine && this.crossesOncoming) {
      const dl = this.distToStopLine();
      if (dl > 0.2 && dl < 12) {
        const J = cfg.junctionHalf;
        const myEta = timeToCover(dl + 0.6 * J, Math.max(this.speed, 0));
        let nearest = Infinity;
        for (const o of sim.bikes) {
          if (o === this) continue;
          if (o.d[0] * this.d[0] + o.d[1] * this.d[1] > -0.3) continue;   // not oncoming
          if (o.turnKind === "R") continue;
          if (len(o.x, o.y) < J + 1 && o.x * this.d[0] + o.y * this.d[1] > -4) { nearest = 0; break; }
          if (!o.crossedLine && o.distToStopLine() < 14 && light.stateFor(o.from) === "green") {
            const oEta = timeToCover(o.distToStopLine() + 0.6 * J, Math.max(o.speed, 0));
            if (oEta < nearest) nearest = oEta;
          }
        }
        this.leftYield = nearest < myEta;
        this.leftGap = nearest - myEta;
      }
    }
    const heldForLeft = this.leftYield || (this.yieldFor >= 3.5 && this.leftGap < 0.5);
    this.yieldFor = heldForLeft ? this.yieldFor + dt
      : (this.waitingRed || this.speed > 1.2 ? 0 : this.yieldFor);
    if (heldForLeft) {
      const dl = this.distToStopLine();
      const vStop = Math.sqrt(2 * BRAKE * Math.max(dl - 0.3, 0) * 0.85);
      target = Math.min(target, vStop);
      if (target < 0.5) why = "left";
    }
    // deliberately holding (yield / yielding to a negotiated winner):
    // not "stuck". BUT count continuous holding time globally: after 3.5 s
    // of holding, patience runs out no matter which rule triggered it --
    // otherwise re-detected conflict pairs reset the timer forever and
    // circular waits (A>B>C>A) never unwind.
    this.conflictFor = this.conflict ? this.conflictFor + dt : Math.max(0, this.conflictFor - dt);
    const holdNow = (heldForLeft && this.yieldFor < 5) ||
                    (!!this.conflict && (this.conflictFor < 2.5 || this.conflict.speed > 0.15));
    this.holdT = holdNow ? this.holdT + dt : 0;
    this.holding = holdNow && this.holdT < 3.5;

    // ---- car-following / collision avoidance against other bikes
    const lookAhead = 2.2 + this.speed * 1.7;
    // congestion packing: time spent standing/creeping in the buildup shrinks
    // the gap a rider accepts, from the open-road safe gap down to real queue
    // density (~0.55 m bumper-to-bumper, minimal headway) -- the pack
    // compacts like a real cycling crowd at a red instead of stringing out
    // down the whole road at full following distance
    const packT = clamp(Math.max(this.queueFor, this.platoonFor) / 4, 0, 1);
    const gapMin = Math.min(cfg.safeGap, 0.55);
    const nearby = [];               // (ahead, side, o) of close bikes, for gap-filling
    let lagGoal = Infinity;          // strongest moving-leader target this step
    this.mirrorBlock = false;        // observation only (per step)
    let blockDist = Infinity, blockSide = 0;   // nearest blocker: gap + lateral offset
    this.nb = null; let nbDist = Infinity, nbV = 0;
    // CLEAR OF THE JUNCTION = no bike-to-bike avoidance, either way. Every
    // rule below treats a rider within ~1.5 m laterally as "my leader" --
    // which is the whole exit band -- so on the exit leg each slower rider
    // collected a platoon behind it for the rest of the road, and side-by-
    // side riders merging onto one line braked each other to a stop. Past
    // the rim a rider now simply rides off along the exit line at their
    // own cruise; a faster rider rides through a slower one instead of
    // queueing behind it (accepted overlap). Riders still inside the box
    // ignore outbound riders too, so nothing on the exit leg can back up
    // into the junction. Pedestrians still govern (block below).
    if (!this.exited) {
    // Only riders within lookAhead + 2 get past the distance test, so the
    // grid names those (ascending index = the order of the old full scan;
    // steering pushes are summed in that order) and the map is not scanned.
    const near = bikesNear(this.x, this.y, lookAhead + 2, this);
    for (let k = 0; k < near.length; k++) {
      const o = sim.bikes[near[k]];
      // WRONG-WAY riders are the one exception on the other side of that
      // rule: a rider on the wrong side of its road must give way to the
      // oncoming traffic riding out along it -- and that traffic (exited,
      // so it reacts to nobody) never adjusts for the wrong-way rider.
      // wwScan() owns the whole exchange: the oncoming rider is not run
      // through the generic branches below.
      if (o.exited && !(this.wrongWay && o.exitJ === this.from)) continue;
      const rx = o.x - this.x, ry = o.y - this.y;
      const dist = len(rx, ry);
      if (dist > lookAhead + 2) continue;
      if (o.exited) continue;             // only a wrong-way rider's oncoming traffic gets here
      // negotiated: this bike is yielding to me -- ignore it while it is
      // actually yielding (slow) or still far enough away. A loser that
      // plows on anyway is a real hazard and I respond to it like any other
      // (no more T-boning a "yielder" that never yielded).
      if (this.hasPriority === o && o.conflict === this &&
          (o.speed < 0.6 || dist > 3.0)) continue;
      const ahead = rx * hx + ry * hy;
      const side = rx * -hy + ry * hx;   // signed lateral offset vs my heading
      const oAlign = (Math.cos(o.heading) * hx + Math.sin(o.heading) * hy);
      const oncoming = oAlign < -0.3;
      // ...and a right-way rider never adjusts for a wrong-way one: not for
      // a rider still on the wrong side of its approach road, not for one
      // coming at it head-on. No swing wide, no head-on brake, no dodge --
      // all the giving way is the wrong-way rider's (its own wwScan).
      if (!this.wrongWay && o.wrongWay && (!o.crossedLine || oncoming)) continue;
      // a wrong-way rider on their approach rides BESIDE the right-way
      // queue, a lane over: its columns are not leaders (wwScan keeps the
      // rider's line clear of them). Only another wrong-way rider ahead is.
      if (this.wrongWay && !this.crossedLine && !o.wrongWay && !oncoming && Math.abs(side) >= wwNeed() - 0.1) continue;
      // full lateral picture for gap-filling (branches below are narrower)
      if (dist < lookAhead + 2) nearby.push({ ahead, side, o });
      // How wide a strip around my own line counts as "my path", and whether
      // this rider is travelling the same way as me. A rider in the NEXT
      // COLUMN is not in my path: a packed queue stands handlebar to
      // handlebar (~1 m apart), and treating the neighbour beside me as a
      // leader froze every multi-column queue -- each rider was "held" by the
      // one next to it, so the head of the queue could not move at all until
      // the 2.5 s creep ladder fired, and the queue discharged stop-and-go.
      // Crossing and oncoming riders keep the wide strip: they are moving
      // THROUGH my line, not along it.
      const sameWay = oAlign > 0.3;
      const latLimit = oncoming ? 0.45 : (sameWay ? 0.35 : 0.95);
      // its velocity relative to mine, and where that takes us: closest
      // approach within the next second if both hold line and speed
      const ohx = Math.cos(o.heading), ohy = Math.sin(o.heading);
      const ovx = o.speed * ohx - this.speed * hx, ovy = o.speed * ohy - this.speed * hy;
      const vv = ovx * ovx + ovy * ovy;
      const tc = vv > 1e-6 ? clamp(-(rx * ovx + ry * ovy) / vv, 0, 1) : 0;
      const miss = Math.hypot(rx + ovx * tc, ry + ovy * tc);
      const body = 0.9 * (cfg.bikeWid / 0.55);     // capsule-to-capsule distance
      // Who counts as my LEADER: a rider that will be in my strip when I get
      // there. For a rider going my way that is the one in the strip now, or
      // drifting into it. For a rider crossing my line it is the one already
      // in the strip or moving into it -- NOT every rider within 1.5 m ahead,
      // which in the box made a rider brake for the stream beside it that was
      // never going to touch it.
      const strip = oncoming || sameWay ? latLimit + cfg.bikeWid : body;
      const sideV = o.speed * (ohx * -hy + ohy * hx);      // its drift across my line
      const inStrip = Math.abs(side) < strip ||
        Math.abs(side + sideV * ahead / Math.max(this.speed, 1)) < strip;
      if (!sameWay && dist < 2.5 && miss < body) {
        // a crossing or oncoming rider on a COLLISION COURSE with me right
        // now: hard brake, and one of the pair dodges.
        //   * Never for a rider going my way: the one beside or behind me is
        //     not a hazard, and braking for it was the queue-freezing bug.
        //   * "Collision course", not "within 1.5 m": in a busy box the
        //     rider beside you is within 1.5 m, and two crossing streams
        //     standing next to each other each braked for the other until
        //     the box locked solid.
        // Only ONE of the pair dodges -- the bike whose right side is toward
        // the other moves around it; the other holds its line (no mutual
        // spinning)
        target = Math.min(target, this.creepFor > 0 ? 1.2 : 0);
        if (target < 0.5) why = "close";
        let iDodge;
        if (Math.abs(side) < 0.25) iDodge = this.id > o.id;   // head-on: lower id holds line
        else iDodge = side > 0;                               // dodge if other is on my right
        // body-length emergency: a LATERAL dodge away from the other rider,
        // plus the hard brake above -- never a shove backwards or against the
        // route. The old vector away from the other bike could point
        // backwards/sideways through the box; in a crowd that is exactly what
        // reads as random turning. +1 = my left, -1 = my right.
        if (iDodge) {
          const push = Math.abs(side) < 0.25 ? -1 : (side > 0 ? 1 : -1);
          desX += hy * push * 0.9;
          desY -= hx * push * 0.9;
        }
        if (dist < blockDist) { blockDist = dist; blockSide = side; }
        if (dist < nbDist) { nbDist = dist; this.nb = { rx, ry }; nbV = Math.max(0, o.speed); }
      } else if (oncoming && ahead > 0.5 && ahead < 7) {
        // I have right of way over spilled lining-up: swing wide on the
        // OUTER side around the clog, braking only when truly head-on.
        // Bikes on separated lanes across the road don't move me at all.
        const nearMyLine = Math.abs(side) < 2.0;
        const inMyHalf = spilledHalf(o);   // it's sitting in MY travel half
        if (nearMyLine || inMyHalf) {
          // swing wide around the clog -- disciplined riders swing less,
          // but nobody plows into spilled lining-up head-on
          const close = 1 - ahead / 7;
          const k = (0.3 + 0.7 * close) * (1 - 0.55 * disc);
          desX += -hy * k;
          desY += hx * k;
          if (Math.abs(side) < 0.6) {
            const gap = ahead - cfg.bikeLen - cfg.safeGap + Math.abs(side);
            target = Math.min(target, Math.sqrt(2 * BRAKE * Math.max(gap, 0)));
            if (target < 0.5) why = "oncoming";
          }
        }
      } else if (ahead > 0 && ahead < lookAhead && inStrip) {
        const gap = ahead - cfg.bikeLen;               // bumper-to-bumper gap
        if (gap < blockDist) { blockDist = gap; blockSide = side; }
        if (dist < nbDist) { nbDist = dist; this.nb = { rx, ry }; nbV = Math.max(0, o.speed); }
        // safe-following distance (Gipps-style): minimum gap + reaction-time
        // headway + extra braking distance needed while closing on the leader
        // -- with the congestion-packing blend above (queue density once the
        // rider has been standing in the buildup for a few seconds)
        const leadV = Math.max(0, o.speed);
        const dv = Math.max(0, this.speed - leadV);
        const safeGap = lerp(cfg.safeGap, gapMin, packT) +
                        this.speed * lerp(HEADWAY_T, 0.3, packT) + (dv * dv) / (2 * BRAKE);
        // in squeeze mode a rider offset to the side isn't in my corridor --
        // slide past it instead of stopping behind it
        if (gap < safeGap && !(squeeze && Math.abs(side) > 0.9)) {
          // a MOVING leader: blend toward its speed, proportional to the gap
          // (so we sit at gap = safeGap, rolling along at exactly leadV).
          // A STOPPED leader: the proportional term is zero -- an instant
          // target of 0 slams the brakes at full BRAKE from cruise, stopping
          // a meter short and rear-ending the flow with a hard jerk. Use the
          // speed whose braking distance fits the gap instead: followers
          // decelerate proportionally and glide to a stop exactly at the
          // minimum gap (v = sqrt(2*BRAKE*(gap - safeGap))).
          const glide = Math.sqrt(2 * BRAKE * Math.max(gap - gapMin, 0));
          if (leadV > 0.2) {
            // never negative: a leader whose rear wheel is still beside my
            // front one (it is cutting into my line) means HOLD, not reverse
            // -- the unclamped ratio drove the target below zero and the
            // rider backed up at REVERSE_SPEED
            let followT = leadV * clamp(gap / safeGap, 0, 1);
            // green-launch anticipation: a queued rider whose light just went
            // green pushes off WITH the rider ahead instead of waiting for the
            // gap to open at their pace -- real cyclists watch the signal, not
            // the rear wheel in front of them, and start together. Without
            // this the start wave costs each rider ~a second of green; the
            // dv^2/(2*BRAKE) term in safeGap plus the hard stop below still
            // keep the pair apart while the gap unwinds. The boost FADES with
            // speed and is exactly gone at 1.2 m/s, where queueFor resets and
            // launchT hits zero -- the old boolean flipped off in one frame,
            // stepping the target down and pulsing the brakes mid-launch.
            if (this.launchT > 0 && gap > gapMin + 0.1) {
              const fade = clamp((1.2 - this.speed) / 0.5, 0, 1);
              followT = Math.min(this.cruise, followT + 1.1 * fade);
            }
            // moving-leader target is applied through the per-rider reaction
            // lag below (not instantaneously), so a leader's speed change
            // reaches the follower after ~reactTau seconds
            if (followT < lagGoal) lagGoal = followT;
          } else {
            target = Math.min(target, Math.min(glide, this.cruise));
          }
          if (target < 0.5) why = "leader";
        }
        // ease around a blocker continuously -- but only while actually
        // CLOSING on it. (Unconditional, this fired for every bike ahead in
        // the corridor and made loose riding wander for no visible reason:
        // riders level with traffic hold their line and adjust speed, as the
        // tracker footage shows.) Discipline shrinks the push to a whisper:
        // line-holding riders add a small easing, not a swerve.
        if (dv > 0.1 || gap < safeGap * 0.7) {
          const lim = latLimit + cfg.bikeWid;
          const w = clamp((lim - Math.abs(side)) / lim, 0, 1) * (1 - 0.8 * disc);
          const awayX = side >= 0 ? hy : -hy;
          const awayY = side >= 0 ? -hx : hx;
          desX += awayX * w * 0.35;
          desY += awayY * w * 0.35;
        }
      }
    }
    }
    // follower reaction lag: a first-order filter on the moving-leader
    // target (never on the hard stop below, so safety is unchanged). When no
    // moving leader is close the filter is primed at the current speed so it
    // never starts from zero when a leader appears.
    if (lagGoal < Infinity) {
      this.followT += (lagGoal - this.followT) * Math.min(1, dt / Math.max(this.reactTau, 1e-3));
      if (this.followT < target) {
        target = this.followT;
        if (target < 0.5) why = "leader";
      }
    } else {
      this.followT = Math.max(this.speed, 0);
    }
    if (blockDist < Math.max(0.6, cfg.safeGap * 0.4)) {
      // hard stop against a blocker inside the minimum gap -- EXCEPT while
      // launching at green behind a leader that is already rolling: a packed
      // follower (queue density is ~0.55 m bumper-to-bumper, under this 0.6 m
      // threshold) would otherwise stay pinned at zero until the leader
      // physically opens the gap, stretching the start wave down the whole
      // queue. A creep target keeps them rolling onto the leader's pace; it
      // fades with speed like the anticipation boost above (no step-off).
      target = Math.min(target,
        (this.launchT > 0 && nbV > 0.3) ? 0.7 * clamp((1.2 - this.speed) / 0.5, 0, 1) : 0);
      if (target < 0.5) why = "leader";
    }

    // ---- pedestrians (shared space): the riders in the footage never stop
    // dead for walkers unless truly forced -- they shed speed smoothly as
    // the pedestrian ahead closes (gap-profile below, floor ~ walking pace),
    // and they weave a handlebar's width around whoever stands in the
    // corridor. Weaving stays active on strict routes but at half push:
    // against a pedestrian, holding the exact line is not a thing riders do.
    this.pedWait = false;              // held behind the stop line for a walker on the crossing
    this.pedPassSide = 0;              // observation only (per step)
    if (sim.peds.length) {
      this.pedHold = false;            // reset each step (see stuck-escape below)
      const pedLook = 3 + this.speed * 1.8;
      // walkers within pedLook + 1 only (the grid), in the old scan order
      for (const pk of pedsNear(this.x, this.y, pedLook + 1, null)) {
        const p = sim.peds[pk];
        const rx = p.x - this.x, ry = p.y - this.y;
        const d = len(rx, ry);
        if (d > pedLook + 1) continue;
        const ahead = rx * hx + ry * hy;
        if (ahead < -0.4) continue;                      // behind me
        const side = rx * -hy + ry * hx;                 // ped on my right? (> 0)
        const absS = Math.abs(side);
        // where the walker will be sideways when I reach it: the weave picks
        // the side to pass BEHIND the walker from this (riders read walking
        // direction), while the slow/stop tests stay on the current position
        // so a predicted-only crossing never jams a dense shared space
        const sideWill = pedPass(this, p, ahead, side).sideWill;
        // The strip a walker has to be in to hold me up: my own body plus a
        // hand's width (0.85 m, not 1.15 m). A walker beside that strip is
        // passed at a crawl, not waited for.
        if (absS > 0.85) continue;                       // outside my corridor
        // A walker ON THE CROSSING ahead of me, in my line: wait BEHIND the
        // stop line. Riding onto the crossing and stopping there is what put
        // a rider inside the box at the mercy of everything that crosses it:
        // the walker takes a couple of seconds to clear a 1.7 m strip, and
        // for those seconds the box was blocked for the cross street too.
        if (!this.crossedLine && absS < 0.6) {
          const beyond = ahead - cfg.wheelbase - this.distToStopLine();   // walker past my line
          if (beyond > -0.3 && beyond < 2.6) {
            this.pedWait = true;
            const dl = this.distToStopLine();
            target = Math.min(target, dl > 0.15 ? Math.sqrt(2 * BRAKE * dl * 0.85) : 0);
            if (target < 0.5) why = "ped";
          }
        }
        // smooth gap profile: crawl to walking pace as they get close, stop
        // only when they're practically on the handlebar AND in my line. The
        // approach speed follows a braking ENVELOPE, not a linear ramp:
        // `gap * 1.6` needed 6.4 m/s^2 to follow from cruise -- more than the
        // brakes have -- so riders arriving at speed overshot the profile and
        // carried the walker along in front of them for meters.
        const gap = ahead - 0.55;
        if (gap < Math.max(1.2, this.speed * 1.1)) {
          if (gap < 0.55 && absS < 0.6) { target = Math.min(target, 0); this.pedHold = true; }
          else {
            const vStop = Math.sqrt(2 * PED_DECEL * Math.max(gap - 0.55, 0));
            target = Math.min(target, Math.min(this.cruise, Math.max(vStop, 0.6)));
          }
          if (target < 0.5) why = "ped";
        }
        // weave to the side OPPOSITE where the walker will be (pass behind):
        // right vector of heading = (-hy, hx); `pass` is +1 for right
        if (d < 5) {
          const w = clamp((0.85 - absS) / 0.85, 0, 1) * (1 - d / 5);
          const pass = sideWill >= 0 ? -1 : 1;
          const amp = 0.55 - 0.25 * disc;
          desX += -hy * pass * w * amp;
          desY +=  hx * pass * w * amp;
          if (w > 0) this.pedPassSide = pass;
        }
      }
    }

    // genuinely HELD UP = a real bike sits in my corridor close ahead.
    // Mere slowing (red light, cornering cap) must not trigger swerving --
    // that had free riders sliding sideways "for no reason".
    const heldUp = blockDist < 1 + this.speed * 1.2;

    // ---- negotiated conflict: I lost priority -- hold back and let the
    // winner through instead of gambling on my own dodge
    if (this.conflict) {
      const d = len(this.conflict.x - this.x, this.conflict.y - this.y);
      target = Math.min(target, Math.sqrt(2 * BRAKE * Math.max(d - 1.5, 0)));
      if (target < 0.5) why = "conflict";
    }

    // ---- stay on the road & keep right (only when on an arm, not in the junction)
    const cor = this.corridorArm();
    if (!this.exited && this.crossedLine && cor && cor.sgn < 0 &&
        len(this.x, this.y) > cfg.junctionHalf) {
      this.exited = true;    // cleared the junction, outbound on the exit road
      // one re-anchor as the rider leaves the box: keep the exit leg on the
      // line they actually exited on. Pursuit would otherwise chase the
      // PLANNED gate diagonally down the whole exit leg (the exit-crab
      // metric), and any dodge near the rim made that chase start sideways.
      // This does not change the turn -- it is already complete.
      this.reroute();
    }
    // A slip rider past the outer edge of the queue band (hw - 0.75) is
    // committed to the separated channel: the corridor rules below (edge
    // repulsion would read the outside channel as "off the road" and shove
    // them back into the queue, lane keeping aims at road spots) must let
    // the lane polyline govern instead.
    const slipChannel = this.slip && cor && Math.abs(cor.lat) > cor.A.hw - 0.75;
    // A wrong-way rider on their approach is on the road, but on the wrong
    // carriageway: the right-hand rules below (edge repulsion measured from
    // the wrong width, a preferred spot on the entering side, gap-filling)
    // would all drag them back across the centreline. They get the same two
    // ingredients pointed the other way: hold the wrong-way line chosen by
    // wwScan, and stay off the road edge.
    const wwCor = this.wrongWay && !this.crossedLine && cor && cor.sgn > 0 &&
                  cor.A.i === this.from;
    if (wwCor) {
      const A = cor.A, OW = A.outW;
      // err = target line minus the line being ridden (both centreline
      // distances, negative on this side): err < 0 = slide away from the
      // centreline, i.e. toward -r
      const err = -this.wwLat - cor.lat;
      const k2 = clamp(err * 0.35, -0.6, 0.6);
      desX += A.r[0] * k2;
      desY += A.r[1] * k2;
      const fx = this.x + Math.cos(this.heading) * cfg.wheelbase;
      const fy = this.y + Math.sin(this.heading) * cfg.wheelbase;
      const eW = Math.max(-cor.lat, -inLat(A, fx, fy));  // axle nearest the road edge
      const over = eW - (OW - 0.7);
      if (over > 0) {
        const k = over * 1.5 + over * over * 2.5;
        desX += A.r[0] * k;
        desY += A.r[1] * k;
        if (over > 0.3) target = Math.min(target, 3);
      }
    }
    if (cor && !slipChannel && !wwCor && len(this.x, this.y) > cfg.junctionHalf + 1) {
      const A = cor.A, latR = cor.lat;
      // width of the carriageway this rider's own side of the centreline
      // (entering riders the in lane, leaving riders the out lane)
      const cw = cor.sgn > 0 ? A.inW : A.outW;
      const fx = this.x + Math.cos(this.heading) * cfg.wheelbase;
      const fy = this.y + Math.sin(this.heading) * cfg.wheelbase;
      const latF = fx * A.r[0] + fy * A.r[1] - A.mid;
      // whichever axle is nearer an edge drives the correction, so the bike
      // starts bending away before the FRONT wheel reaches the edge
      const latW = Math.abs(latF) > Math.abs(latR) ? latF : latR;
      const inner = cw - 0.7;
      const over = Math.abs(latW) - inner;
      if (over > 0) {
        const s = Math.sign(latW);
        const k = over * 1.5 + over * over * 2.5;   // dominates every other force at the edge
        desX -= A.r[0] * s * k;
        desY -= A.r[1] * s * k;
        if (over > 0.3) target = Math.min(target, 3);   // slow down: grip then allows a sharp bend back
      }
      // hold the slid column: a squeeze-slide becomes a stable new line
      // (pursuit would otherwise pull the rider back onto their single
      // planned line every frame -- that was the single-file bug)
      if (Math.abs(this.slideLat) > 0.03) {
        const off = this.slideLat * cor.sgn;
        desX += A.r[0] * off * 1.2;
        desY += A.r[1] * off * 1.2;
      }
      // gentle pull toward this rider's preferred lateral spot. On the
      // approach it uses the SAME formula as the spawn offset -- a mismatch
      // here had riders crabbing diagonally down the whole leg. On the exit
      // road it is the rider's planned exit offset: the path already knows
      // where they are going, and pulling toward the turn-derived laneBias
      // there made them skew off-axis for the entire exit leg.
      const prefLat = (cor.sgn > 0 && !this.exited)
        ? (this.committedLat ?? laneLat(A.inW, this.laneBias))
        : (this.exitLat ?? 0.6);
      // a held slide may never aim outside the safe band: the hard right-
      // side clamps would otherwise pin the rider against the edge while
      // lane-keeping keeps pushing outward -- a tug-of-war that surfaced as
      // sideways crab right where riders should be settling on the line.
      const minL = (cor.sgn > 0 && !this.exited) ? 0.35 : Math.max(0.4, cw * 0.25);
      const tgtL = clamp(prefLat + this.slideLat, minL, Math.max(minL + 0.1, cw - 0.75));
      const err = tgtL - latR * cor.sgn;
      // lane-keeping softens in squeeze mode: forward beats form
      const k2 = clamp(err * 0.18, -0.5, 0.5) * cor.sgn * (squeeze ? 0.3 : 1);
      desX += A.r[0] * k2;
      desY += A.r[1] * k2;

      // ---- fill gaps: when held up by a slower bike ahead, check the
      // adjacent lane and AIM for it -- the drift step (below) then carries
      // the rider onto the offset line at a rider-realistic rate, so the
      // overtake reads as the slow diagonal you see in real riding, not a
      // lane-snap. Approaching riders: only close to the line (within 10 m
      // of the junction entrance), so farther out they follow their route
      // undisturbed. Exited riders: anywhere near the junction -- this is
      // what keeps the exit legs flowing past slower bikes instead of
      // clogging into a single queue.
      // No new gap line in the last meters before the line: the rider is
      // settling onto the line they will enter the junction on, and the
      // commit re-anchor below snaps the turn to exactly that line. (The
      // old rule filled gaps right up to the line, so a rider could enter
      // the box a lane-width off the turn it had planned.)
      // Anywhere in the buildup once squeeze has kicked in: the old 4-10 m
      // window only let the riders at the very head of the queue form
      // columns, so a 30 m red-light line stayed single-file while the road
      // beside it stood empty. Still not in the last meters before the line
      // (settling onto the committed turn matters more there).
      const dsl = this.distToStopLine();
      // Slip riders filter forward TOO, but only while still on the entry
      // road (before their bypass leaves the carriageway): the lane channel
      // passes through the standing red queue, and a bypass rider without
      // gap-filling sits behind it forever, never reaching the branch.
      // Once off-road on the bypass proper the corridor is gone and the
      // channel is back to fixed.
      const slipOnApproach = this.slip && cor.sgn > 0 && cor.A.i === this.from;
      // no NEW aims while the queue is launching at green (rolling out, still
      // below walking pace): squeezing sideways while everyone accelerates is
      // what made restarted queues converge diagonally into each other at the
      // box mouth. Aims already held (columns formed at red) persist --
      // slideAim is only frozen here, not decayed, so multi-column queues
      // discharge as columns and unwind once the flow is back at cruise.
      const launching = this.launchT > 0 && this.speed > 0.5;
      // A rider standing in the queue right at the line may still pull
      // alongside the head (real stop-line "front rows" are 2-3 abreast), so
      // the no-gap-fill zone near the line opens for stopped queued riders.
      const standing = this.speed < 0.3 && this.queueFor > 2;
      if (nearJ && (!this.slip || slipOnApproach) && heldUp && nearby.length &&
          !launching &&
          (this.exited || squeeze || (dsl < 10 && (dsl > 4 || (standing && dsl > 1.2))))) {
        const hi = cw - 0.9;
        // slides never cross the centerline into the oncoming lane: on the
        // approach lo stays well clear of clampApproachRight's 0.25 hard
        // rule so the two don't fight; exited riders keep a quarter-width
        // off the centerline (matches clampToRight's hard floor)
        const lo = this.exited ? Math.max(0.4, cw * 0.25) : (cor.sgn > 0 ? 0.4 : 0.3);
        const rightLat = latR * cor.sgn;
        // probe progressively wider bands so a rider can reach a genuinely
        // EMPTY column instead of only testing one lane-width over (empty
        // space two bikes away used to be invisible). High discipline probes
        // smaller steps (an easing over, not a dive).
        const shiftSteps = squeeze ? [0.8, 1.6, 2.4]
                                   : (disc > 0.85 ? [0.8, 1.6] : [1.0, 1.9]);
        const win = 2.5 + 1.5 * this.speed;    // slower riders accept shorter gaps
        let move = 0;
        // COMMIT to one overtake line at a time: while a drift is still in
        // progress, don't stack another aim on top of it -- riders in the
        // footage settle onto an offset line and ride it, they don't keep
        // reaching farther out every frame (aim stacking pinned riders
        // diagonally against the queue and ate throughput)
        const drifting = Math.abs(this.slideAim - this.slideLat) > 0.25;
        // fill gaps on the side this rider intends to turn toward: pile-up
        // riders slide toward their turn side so they're set up when flow
        // resumes (straights and odd ones prefer the right, traffic rule)
        const sides = this.laneBias < -0.1 ? [-1, 1] : [1, -1];
        if (!drifting) for (const step of shiftSteps) {
          for (const s of sides) {
            const cand = rightLat + s * step;
            if (cand < lo || cand > hi) continue;
            let blocked = false;
            for (const n of nearby) {
              // Is this rider ON the candidate line? `n.side` is its lateral
              // offset from ME and `s * step` is the candidate line's, both
              // in my own frame -- compare those two. (The old test compared
              // the rider's offset with `cand`, the candidate's distance from
              // the CENTRELINE: two different frames, so a rider on my right
              // "blocked" a move to my left and a move to my right was almost
              // never blocked -- queues squeezed against the road edge.)
              if (n.ahead > -1.5 && n.ahead < win &&
                  Math.abs(n.side - s * step) < 1.0) { blocked = true; break; }
            }
            // shoulder check: do not cut across a rider closing from behind
            if (!blocked && shoulderBlocked(this, s * step, nearby)) {
              blocked = true;
              this.mirrorBlock = true;
            }
            if (!blocked) {
              move = s * step;
              // AIM at the gap: the offset persists as the rider's intended
              // line until they're flowing freely again (multi-line queuing)
              let aim = clamp(this.slideAim + move, -(cw - 0.6), cw - 0.6);
              // near the line, do not push the aim farther out (the commit
              // re-anchor at dl < 0.6 and the 30 deg guard must not be fought)
              if (dsl < 2) {
                aim = clamp(aim, Math.min(-0.6, this.slideAim), Math.max(0.6, this.slideAim));
              }
              this.slideAim = aim;
              break;
            }
          }
          if (move !== 0) break;
        }
        // keep up speed while making for the gap -- but NEVER lift a red
        // stop: Math.max would otherwise cancel the light's zero target and
        // a squeezing rider would ride the gap straight through the red
        if (move !== 0 && !this.waitingRed && !this.pedWait) target = Math.max(target, this.cruise * 0.8);
      }
    }

    // ---- gap line inside the junction. The box has no arm frame, so scan
    // candidate lateral offsets across the width of the junction and score
    // the corridor each one opens 2-8 m ahead: the most EMPTY lane wins,
    // with a mild preference for staying near the planned route. The choice
    // persists as boxAim and boxSlide drifts onto it at a bounded rate --
    // one committed drift instead of a new shove every frame (the old
    // fixed ±1.3 m first-free-side poke was the drunken-wander source).
    // Slip riders keep their fixed channel.
    let boxBlocked = false;
    if (!this.slip && !cor &&
        len(this.x, this.y) < cfg.junctionHalf + 5 && nearby.length) {
      const win = Math.min(9, 2.5 + 1.8 * this.speed);
      // blocked = a bike close ahead in my corridor (not just anywhere near)
      let nearBlock = Infinity;
      for (const n of nearby) {
        if (n.ahead > -0.3 && n.ahead < win && Math.abs(n.side) < 1.1) {
          boxBlocked = true;
          nearBlock = Math.min(nearBlock, n.ahead);
        }
      }
      // a crawling rider should already start filtering around a bike a few
      // metres ahead -- waiting until it is within handlebar range wastes the
      // empty space beside it and then forces a sudden lunge
      if (boxBlocked && (heldUp || (this.speed < 2 && nearBlock < 4))) {
        // pick the offset with the LONGEST CLEAR RUN ahead, not just the
        // emptiest spot right now: scoring only immediate proximity sent
        // riders into pockets that closed again a meter further on, so they
        // wiggled between columns instead of committing to the gap that
        // actually went somewhere. The wider probe range lets a rider use
        // the whole width of the box when that's where the space is.
        let best = 0, bestScore = Infinity;
        for (const off of [-2.4, -1.8, -1.3, -0.7, 0, 0.7, 1.3, 1.8, 2.4]) {
          let run = win;                              // clear run length ahead
          for (const n of nearby) {
            if (n.ahead < -0.4 || n.ahead >= run) continue;
            if (Math.abs(n.side - off) < 1.0) run = Math.max(n.ahead, 0);
          }
          let score = -run + Math.abs(off) * 0.45;    // farthest clear run wins
          // don't flip sides of the route without reason: continuity
          if (off !== 0 && Math.sign(off) !== Math.sign(this.boxAim || this.boxSlide)) score += 0.35;
          if (score < bestScore) { bestScore = score; best = off; }
        }
        this.boxAim = clamp(best, -2.4, 2.4);
        if (this.boxAim !== 0) target = Math.max(target, this.cruise * 0.8);
      }
    }
    if (!boxBlocked) this.boxAim *= Math.max(0, 1 - 1.2 * dt);
    {
      // ride the gap line: boxSlide chases boxAim at 2 m/s of offset
      this.boxSlide += clamp(this.boxAim - this.boxSlide, -2 * dt, 2 * dt);
      if (Math.abs(this.boxSlide) > 0.02) {
        const amp = 0.9 * (1 - 0.6 * disc);
        desX += -hy * this.boxSlide * amp;     // right of heading = (-hy, hx)
        desY += hx * this.boxSlide * amp;
      }
    }

    // ---- drift step: slideLat chases slideAim at a RATE LIMIT. Overtakes
    // in the footage are ~5-degree diagonal drifts covering several meters
    // -- riders never snap across. Discipline sets the rate: free riders
    // drift at ~1.1 m/s of offset, line-holders at ~0.25 m/s.
    {
      const rate = lerp(1.1, 0.25, disc);
      this.slideLat += clamp(this.slideAim - this.slideLat, -rate * dt, rate * dt);
      this.slideLat = clamp(this.slideLat, -(this.inW - 0.5), this.inW - 0.5);
    }

    // ---- straighten up before the junction: straightening riders settle on
    // the right side and hold a line parallel to the road axis for the last
    // few meters, ignoring swerve prompts (they still brake for bikes ahead).
    // Exception: when the blocker is OFF to one side (a clog point, not a
    // queue), keep steering free so the rider can swerve around it.
    const swerveMode = blockDist < 4.5 && Math.abs(blockSide) > 0.7;
    if (this.straighten && !this.crossedLine && !swerveMode && !squeeze) {
      const dl = this.distToStopLine();
      if (dl < STRAIGHTEN_DIST && dl > -0.5) {
        // CENTRELINE distance on the entering side (negative = the rider is
        // on the oncoming side), and the width of the side they ride on
        const lat = inLat(APPS[this.from], this.x, this.y);
        const myW = this.wrongWay ? APPS[this.from].outW : this.inW;
        // set-up spot matches the turn-dependent lane choice (staggered per
        // rider: parallel columns, right-turners right, left-turners left)
        // -- same formula as the spawn offset, so an undisturbed rider is
        // ALREADY here and settles onto the line without diagonal steering.
        // A wrong-way rider settles on their wrong-way line instead.
        const rightTgt = this.wrongWay ? -this.wwLat
          : (this.committedLat ?? laneLat(this.inW, this.laneBias));
        let corr = clamp((rightTgt - lat) * 0.8, -0.6, 0.6);
        // the override replaces steering, so re-apply the road-edge repulsion
        // on top of the axis line -- otherwise crowd pressure rams riders
        // sideways onto the edge with nothing pushing back
        const fx2 = this.x + Math.cos(this.heading) * cfg.wheelbase;
        const fy2 = this.y + Math.sin(this.heading) * cfg.wheelbase;
        const latF2 = fx2 * this.r[0] + fy2 * this.r[1] - this.mid;
        const latW2 = Math.abs(latF2) > Math.abs(lat) ? latF2 : lat;
        const over2 = Math.abs(latW2) - (myW - 0.7);
        if (over2 > 0) corr -= Math.sign(latW2) * (over2 * 1.5 + over2 * over2 * 2.5);
        desX = this.d[0] + this.r[0] * clamp(corr, -1.2, 1.2);
        desY = this.d[1] + this.r[1] * clamp(corr, -1.2, 1.2);
      }
    }

    // ---- stuck recovery: a bike NEVER turns around or backs up -- that reads
    // as a U-turn and unwinds into the queue behind. When truly stuck it only
    // nudges forward through the conflict. Deliberate holds (signal, brief
    // clog wait, left yield) don't start the escape timer -- nor does a
    // wrong-way rider held by oncoming traffic: creeping forward into it is
    // exactly what "gives way" rules out.
    const wwHeld = this.wrongWay && this.wwHold;
    if (Math.abs(this.speed) < 0.15 && !this.waitingRed && !this.holding && !wwHeld && !this.pedWait) {
      this.stoppedFor += dt;
      // cumulative clock keeps counting THROUGH the creep-nudge resets: the
      // 2.5 s ladder zeroes stoppedFor every nudge, so on its own it can
      // never reach the 7 s reroute threshold. Only REAL progress clears
      // it -- inching at walking pace still counts as stuck.
      this.stuckTotal += dt;
    } else {
      this.stoppedFor = 0;
      if (this.speed > 0.5) this.stuckTotal = 0;
    }
    if (this.creepFor > 0) {
      this.creepFor -= dt;
      // nudge through the conflict -- at a walking-pace shuffle for a walker
      if (!this.waitingRed && !wwHeld && !this.pedWait) target = Math.max(target, this.pedHold ? 0.45 : 1.2);
    } else if (this.stoppedFor > 2.5) {
      this.stoppedFor = 0;
      this.creepFor = 1.4;
    }
    // A rider that has made NO real progress for 7 s gets the plan
    // re-anchored on its current line. Merely riding slowly is not a reason
    // to replan -- the old "< 5 km/h, reroute every 5 s" trigger fired all
    // through signals and queues, and each replan sampled a fresh exit gate,
    // which changed the rider's turn line at random.
    if (this.stuckTotal > 7 && this.rerouteT <= 0 && !this.waitingRed) {
      this.rerouteT = 5;
      this.reroute();
      this.creepFor = 1.2;
    }
    // negotiation winner: the other rider is yielding to me -- go, no need
    // to wait out the full stuck timer (still never plowing a pedestrian)
    if (this.hasPriority && this.stoppedFor > 0.8 && !this.waitingRed && !wwHeld) {
      target = Math.max(target, 1.0);
    }

    // ---- head-of-queue reaction hold: a real rider takes a beat to grab the
    // pedals after their light flips -- the queue head does not move on frame
    // 1. Only for a rider who actually STOOD at the signal (stoodRed, armed by
    // waitingRed, disarmed once properly rolling), basically at the line and
    // basically still -- a shared-space creaper or an unsignalized yeilder has
    // no green to react to and must never be held. Everyone behind follows
    // their leader as usual, so the delay is paid once per green, not per
    // rider. Placed after every target lift (creep nudge, gap-fill, priority)
    // so the hold is authoritative for its few tenths of a second; the
    // stuck-escape ladder needs 2.5 s, far beyond the hold.
    if (this.stoodRed && cfg.lightsOn && state === "green" &&
        this.launchT > 0 && this.launchT < this.launchDelay &&
        this.speed < 0.5 && this.distToStopLine() < 3) {
      target = Math.min(target, 0);
      why = "launch";
    }
    if (this.speed > 1.5) this.stoodRed = false;

    // ---- WRONG-WAY yield cap: authoritative. Everything above may lift the
    // target (creep nudge, gap-fill speed, a priority push); a rider on the
    // wrong side of the road never rides into oncoming traffic because of a
    // nudge. (Oncoming riders themselves never brake, swerve or get shoved
    // for a wrong-way rider -- see the avoidance loop and step().)
    if (this.wrongWay && this.wwCap !== null) {
      target = Math.min(target, this.wwCap);
      if (this.wwCap < 0.5) why = "ww";
    }
    // observation only: what a standing rider is being held by (see `why`)
    this.heldBy = target < 0.5 ? why : "";

    // ---- straight-zone override: desired direction becomes the road axis
    // plus a small lateral trim toward the rider's spot (a parallel offset
    // is still straight). Road-edge recovery gets a wider trim so riders
    // shoved toward the edge can bend back without leaving the surface.
    if (SZ) {
      const rx = -SZ.ay, ry = SZ.ax;               // right of the axis (the rider's side)
      // CENTRELINE distance on the rider's own side: seen from this side the
      // arm axis sits SZ.side * SZ.mid away from the centreline
      const lat = (this.x * rx + this.y * ry) - SZ.side * SZ.mid;
      let err = SZ.tgt - lat;
      const over = lat - (SZ.w - 0.7);             // toward the road edge
      if (over > 0) err -= over * 1.5;
      const trim = clamp(err * 0.3, -0.3, 0.3);
      desX = SZ.ax + rx * trim;
      desY = SZ.ay + ry * trim;
    }

    // ---- integrate
    // low-pass the desired DIRECTION itself (~0.15 s time constant): the
    // behaviors above emit single-frame impulses (a shove away from a bike,
    // an edge correction, a waypoint switch). Blending the command first
    // means each impulse bends the path gently -- minimal turning, and no
    // sudden handlebar jerks. Collision braking is untouched: it acts on
    // `target`, not on the direction.
    {
      const dl0 = len(desX, desY) || 1;
      desX /= dl0; desY /= dl0;
      const kb = Math.min(1, 7 * dt);
      this.smX += (desX - this.smX) * kb;
      this.smY += (desY - this.smY) * kb;
      const sl0 = len(this.smX, this.smY) || 1;
      desX = this.smX / sl0; desY = this.smY / sl0;
    }
    const dl2 = len(desX, desY) || 1;
    const desHeading = Math.atan2(desY / dl2, desX / dl2);
    // low-pass the steering command (~0.4 s time constant) so the remaining
    // heading error ramps in as a controlled arc. Only genuinely large
    // corrections (deadlock escapes) get a faster response.
    const dh = normAngle(desHeading - this.heading);
    // ---- rider hand texture, injected as a heading offset INTO the low-pass
    // target: below ~1 m/s a bicycle needs visible corrective steering (the
    // launch wiggle, the creep weave); by ~2.3 m/s the rider is steady and
    // only a faint ~0.5 deg line wander remains. Off while standing at a
    // signal (waitingRed), faded in above walking pace so a stationary bike
    // never twitches (the kinematics already freeze yaw at v=0). The existing
    // low-pass, steer-rate limit and route guards bound it; amplitudes sit
    // inside the measured crab budget (crawl wobble is invisible to the crab
    // probe, the cruise term is ~0.5 deg against a ~1.25x/deg sensitivity).
    let hNoise = 0;
    {
      const vN = Math.abs(this.speed);
      if (!this.waitingRed && vN > 0.25) {
        // no wobble while threading pedestrians: near walkers the rider's
        // steering is DELIBERATE (the ped weave in the avoidance block).
        // Stacked on the balance wiggle, the two made bike and pedestrian
        // re-read each other's line every frame and shared-space flow
        // measurably clogged.
        let pedNear = false;
        // the grid proposes (anything within ~3.5 m), the exact old test decides
        for (const pk of pedsNear(this.x, this.y, 3.5, null)) {
          const p = sim.peds[pk], dx = p.x - this.x, dy = p.y - this.y;
          if (dx * dx + dy * dy < 12) { pedNear = true; break; }   // ~3.5 m
        }
        if (!pedNear) {
          const k = clamp((vN - 0.9) / 1.4, 0, 1);   // 0 at crawl, 1 by 2.3 m/s
          hNoise =
            lerp(this.crawlAmp, this.cruiseAmp, k) *
              Math.sin(TAU * this.wanderF * sim.time + this.phW) +
            this.crawlAmp * (1 - k) *
              Math.sin(TAU * this.weaveF * sim.time + this.phW * 1.3);
          hNoise *= clamp((vN - 0.25) / 0.2, 0, 1);  // gentle fade-in from a stop
        }
      }
    }
    // once on the exit road, riders steer deliberately slower: no emergency
    // weaving past the junction, just gentle corrections back onto the path
    const tc = Math.abs(dh) > 0.9 ? 8 : (this.exited ? 1.8 : 2.5);         // s^-1
    this.desS = normAngle(this.desS + (dh + hNoise - this.desS) * Math.min(1, tc * dt));

    // kinematic bicycle with two points (rear axle = position, front axle one
    // wheelbase ahead): the rider turns the handlebar, grip limits the angle
    // at speed, and the frame converts steering into yaw. A stationary bike
    // cannot rotate at all, and backing up automatically reverses the yaw.
    const vAbs = Math.abs(this.speed);
    const deltaMax = Math.min(MAX_STEER_ANGLE, Math.atan(latAccAt(vAbs) * cfg.wheelbase / Math.max(vAbs * vAbs, 0.3)));
    let dTarget = clamp(this.desS * 1.0, -deltaMax, deltaMax);
    // before the junction, bikes stay within 30 deg of their road axis --
    // turns are made inside the junction, not by skewing on the approach
    if (!this.crossedLine) {
      const dev = normAngle(this.heading - Math.atan2(this.d[1], this.d[0]));
      const LIM = Math.PI / 6;
      if (Math.abs(dev) > LIM) dTarget = clamp(-dev, -0.3, 0.3);       // steer back
      else if (dTarget * dev > 0 && Math.abs(dev) > LIM - 0.05) dTarget = 0;  // don't push wider
    }
    // once past the junction, a bike never turns around: heading stays
    // within 90 deg of the exit road's outbound direction. Only enforced
    // clear of the turn itself -- a right turn STARTS at ~90 deg, and gating
    // it there forces wide, edge-grazing exit swings.
    if (this.exited && len(this.x, this.y) > cfg.junctionHalf + 8) {
      const EA = APPS[this.exitJ];
      const dev = normAngle(this.heading - Math.atan2(-EA.d[1], -EA.d[0]));
      if (Math.abs(dev) > Math.PI / 2) dTarget = clamp(-dev, -0.3, 0.3);
      else if (dTarget * dev > 0 && Math.abs(dev) > Math.PI / 2 - 0.05) dTarget = 0;
    }
    // gentle handlebar work on the exit road: bigger corrections ramp in
    // through the desS low-pass above, and the angle itself is capped lower
    if (this.exited) dTarget *= 0.6;
    // ROUTE-RELATIVE guard, active everywhere (approach, junction, exit):
    // heading must stay within 30 deg of the planned path's local tangent.
    // Following a bend is fine -- the tangent rotates with the curve -- but
    // shoves or conflicts can never spin a bike away from its route, and a
    // spun bike is actively steered back onto it.
    {
      const a = this.path[this.pathIdx];
      const b = this.path[Math.min(this.pathIdx + 1, this.path.length - 1)];
      const tangent = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const dev = normAngle(this.heading - tangent);
      const LIM = Math.PI / 6;
      if (Math.abs(dev) > LIM) dTarget = clamp(-dev, -0.35, 0.35);           // steer back onto the route
      else if (dTarget * dev > 0 && Math.abs(dev) > LIM - 0.05) dTarget = 0; // don't push wider
    }
    this.steer += clamp(dTarget - this.steer, -STEER_RATE * dt, STEER_RATE * dt);
    const omega = (this.speed / cfg.wheelbase) * Math.tan(this.steer);
    this.heading = normAngle(this.heading + omega * dt);

    // lean into the turn: tan(lean) = v^2 / (R g) = (v * w) / g
    const latA = omega * this.speed;
    const leanTarget = clamp(Math.atan(latA / GRAV), -0.7, 0.7);
    this.lean += (leanTarget - this.lean) * Math.min(1, 5 * dt);

    // biological actuator: per-rider strength with a POWER FALLOFF at speed
    // (a ~ P/(m v): full leg drive off the line, roughly half of it near
    // cruise -- nobody sprints back to 16 km/h in two seconds out of every
    // corner) and a gentler push-off from a standstill (pedal positioning
    // before force). Tuned to keep the saturation-flow cost inside the
    // throughput gate: the earlier, steeper curve (vPow 2.2-3.2) cost ~15%
    // at 120/min because queue discharge and exit clearing are acceleration-
    // bound. Braking keeps the global envelope: safety margin, not a trait.
    {
      let aNow = this.accel0 / (1 + Math.max(this.speed, 0) / this.vPow);
      if (this.speed < 0.3) aNow *= lerp(0.6, 1, Math.max(this.speed, 0) / 0.3);
      this.speed += clamp(target - this.speed, -BRAKE * dt, aNow * dt);
    }
    this.speed = Math.max(this.speed, REVERSE_SPEED);  // reverse only as an escape

    this.x += Math.cos(this.heading) * this.speed * dt;   // rear axle rolls along the heading
    this.y += Math.sin(this.heading) * this.speed * dt;
    this.stayOnRoad();
    this.clampToRight();
    this.clampApproachRight();
    gridSyncBike(this);           // the rider has moved: the grid follows it

    if (!this.crossedLine && this.distToStopLine() < -cfg.bikeLen) this.crossedLine = true;
  }

  done() {
    // outbound near the map edge: done, no matter what (anti-overlap shoves
    // can park a bike just outside the path end, and it would then deadlock
    // there blocking the whole exit)
    if (this.exited && len(this.x, this.y) > cfg.spawnDist - 6) return true;
    const last = this.path[this.path.length - 1];
    return this.pathIdx >= this.path.length - 3 &&
      len(last[0] - this.x, last[1] - this.y) < WAYPOINT_R * 1.6;
  }
}

// Published for other modules:
BS.Bike = Bike;
})(window.BikeSim = window.BikeSim || {});
