// Pedestrian agent -- js/agents/Ped.js
// Walkers crossing the arms or roaming a shared space.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  TAU, clamp, len, rand,   // js/core/util.js,
  APPS,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
  light,   // js/signals/light.js,
  sim,   // js/core/state.js,
  bikesNear, pedsNear, gridSyncPed,   // js/sim/grid.js
} = BS;

// ---------------------------------------------------------------- pedestrians

// The tracker footage this models (a real campus junction at class change)
// shows a SHARED SPACE: walkers stream across the riding surface everywhere,
// and riders negotiate with them by SPEED -- they shed pace smoothly as
// pedestrian density ahead rises, then creep and weave through at walking
// pace. Full stops are rare and brief. These agents reproduce the pedestrian
// side; the rider side lives in Bike.update()'s pedestrian block.
class Ped {
  constructor(x, y, tx, ty, arm = -1) {
    this.x = x; this.y = y;
    this.tx = tx; this.ty = ty;        // goal point (walked to on a straight line)
    this.prefSpeed = rand(1.0, 1.7);   // m/s: amble .. brisk walk
    this.speed = this.prefSpeed;
    this.heading = Math.atan2(ty - y, tx - x);
    this.phase = rand(0, TAU);         // walk-cycle phase (rendered wobble)
    this.age = 0;
    this.waitT = 0;                    // seconds spent waiting at the curb
    this.arm = arm;                    // road being crossed (-1: roaming, no signal)
    this.gi = -1; this.gk = 0;   // spatial-grid bookkeeping (js/sim/grid.js owns both)
  }

  update(dt) {
    this.age += dt;
    this.phase += dt * (3.5 + this.speed * 2.5);   // step frequency grows with pace
    let dx = this.tx - this.x, dy = this.ty - this.y;
    const dl = len(dx, dy) || 1;
    let vx = dx / dl, vy = dy / dl;
    const wx = vx, wy = vy;            // the line I mean to walk
    let brake = 1;
    // ---- am I on the carriageway yet? (the junction disk or any arm's strip)
    // Only a walker still on the sidewalk may hesitate; see the curb rule.
    const J = cfg.junctionHalf;
    let onRoad = len(this.x, this.y) < J;
    for (let k = 0; !onRoad && k < APPS.length; k++) {
      const A = APPS[k];
      if (this.x * A.u[0] + this.y * A.u[1] > 0 &&
          Math.abs(this.x * A.r[0] + this.y * A.r[1]) < A.hw) onRoad = true;
    }
    // ---- bikes. Two different situations, and telling them apart matters:
    //   * a rider MOVING at me gets the right of way -- I slow and sidestep
    //     to whichever side is further off their line. Slow or weaving riders
    //     get no such courtesy: that interplay (riders thread, walkers amble)
    //     is exactly what the footage shows.
    //   * a rider STANDING in my way: I walk around it. The sidestep above
    //     is perpendicular to the RIDER's line, which for a walker crossing
    //     that line is "back the way I came" -- so the old rule (which also
    //     fired for standing riders) parked the walker in front of the first
    //     stopped bike it met. A rider holds for a walker in its corridor,
    //     so rider and walker then waited for each other indefinitely.
    // Both scans ask the spatial grid for who is close (ascending index,
    // the order of the old full scans); the distance tests below still decide.
    for (const j of bikesNear(this.x, this.y, 2.5, null)) {
      const b = sim.bikes[j];
      const rx = this.x - b.x, ry = this.y - b.y;
      const d = len(rx, ry);
      if (d > 2.5 || d < 1e-6) continue;
      const bhx = Math.cos(b.heading), bhy = Math.sin(b.heading);
      // 1 = this rider is facing straight at me. (It used to carry a minus
      // sign, which made it +1 for a rider riding AWAY: walkers gave way to
      // the backs of departing riders and walked around the front of the
      // ones that were stopped and holding for them.)
      const toward = (rx * bhx + ry * bhy) / d;
      if (b.speed > 0.5) {
        if (toward < 0.55) continue;
        const side = rx * -bhy + ry * bhx;          // me on the bike's right? (> 0)
        const s = side >= 0 ? 1 : -1;
        const w = 1 - d / 2.5;
        vx += -bhy * s * 1.2 * w;
        vy += bhx * s * 1.2 * w;
        brake = Math.min(brake, 0.35 + 0.65 * d / 2.5);
      } else if (toward < 0.55) {
        // A rider standing (or creeping) in my way that is NOT facing me --
        // the queue beside me, a rider stopped side-on: head for the NEARER
        // END of its body and pass round that, at full pace.
        //   * A rider standing FACING me is holding for me (it stops for a
        //     walker in its corridor): I keep walking straight past its front
        //     wheel. Sidestepping around it instead kept me inside its
        //     corridor, so it went on holding and inching forward, and
        //     pushed me along with it for meters.
        //   * Pushing sideways off the MIDDLE of a body only slides the
        //     walker along its whole length -- the long way round. That is
        //     what a walker pressing on the flank of a stopped bike did:
        //     three seconds to get past one rider.
        const ahead = -(rx * wx + ry * wy);          // the rider along my line...
        const side = rx * -wy + ry * wx;             // ...and me on its right
        if (ahead > 0.15 && ahead < 1.6 && Math.abs(side) < 0.65) {
          const L = cfg.wheelbase;
          const t = clamp((rx * bhx + ry * bhy) / L, 0, 1);   // where along its body I am
          const sgn = t < 0.5 ? -1 : 1;                      // rear end or front end
          const off = (sgn > 0 ? L : 0) + sgn * 0.9;          // a step beyond that end
          const qx = -rx + bhx * off, qy = -ry + bhy * off;
          const ql = len(qx, qy) || 1;
          vx += qx / ql * 1.2;
          vy += qy / ql * 1.2;
        }
      }
    }
    // ---- at the curb: wait for a gap. A walker does not step in front of a
    // rider who could not stop, and does not walk into a standing queue --
    // both froze riders for as long as the walker was in their corridor.
    // Where the rider's line crosses mine (s along my line, t along theirs):
    //   * a rider standing or creeping on my line within a couple of meters
    //     blocks it outright;
    //   * a moving rider blocks it if it reaches the crossing point before I
    //     would be clear of it, within a short horizon;
    //   * a rider STANDING AT A GREEN LIGHT is about to move: it is judged as
    //     if it were already rolling at a slow pace. Otherwise a walker set
    //     off in front of a red-light queue and was halfway across its lane
    //     when the light changed -- right when the queue pulls away.
    // The courtesy rule above still applies to riders already close.
    // Only BEFORE stepping onto the carriageway: once on the road a walker
    // keeps going and the riders give way (Bike.update's pedestrian block).
    if (!onRoad && dl > 1) {
      // ---- signalized crossing: a walker crosses a road while ITS light is
      // red -- the riders on it are standing behind the line, on the other
      // side of the crossing. They cross on their green; a walker stepping
      // off the curb then met the head of the queue on the crossing and held
      // it there for the whole green. Walkers therefore wait out the green
      // and the yellow of the road they cross, and also the tail of its red:
      // a crossing must be finished (with a second to spare) before that
      // road's light turns green again. Only a crossing has a signal
      // (this.arm); roamers and unsignalized junctions keep the gap rule alone.
      const lit = cfg.lightsOn && !cfg.advisory && this.arm >= 0;
      let signalWait = false;
      if (lit) {
        const XA = APPS[this.arm], L = light;
        const crossT = (2 * XA.hw + 1.2) / this.prefSpeed;   // the full width, at my pace
        const redLeft = L.stateFor(this.arm) === "red"
          ? (L.sub === "green" ? Math.max(1, cfg.phases[L.idx]?.green ?? 18) - L.t : 0) +
            (L.sub === "green" ? cfg.yellowT + cfg.clearT : L.sub === "yellow" ? cfg.clearT : 0)
          : 0;
        // 1.8x: on the way over the riders leaving the box cross the walker's
        // line on the far half and the walker gives way to each of them, so
        // the crossing takes about 1.6x the free pace (measured in a dump)
        signalWait = redLeft < crossT * 1.8 + 1;
      }
      let threat = false;
      for (const j of bikesNear(this.x, this.y, 10, null)) {
        const b = sim.bikes[j];
        // a rider PARKED at a red light on the road I may cross now stays put
        // until I am across (see redLeft): not a threat
        if (lit && b.speed < 0.5 && !b.crossedLine && light.stateFor(b.from) === "red") continue;
        const rx = this.x - b.x, ry = this.y - b.y;
        const bhx = Math.cos(b.heading), bhy = Math.sin(b.heading);
        const rolling = b.speed >= 1.2 || (b.speed > 0.5 && light.stateFor(b.from) === "green");
        const v = rolling ? Math.max(b.speed, 2) : Math.max(b.speed, 0);
        const cross = bhx * wy - bhy * wx;
        let s;                                   // how far along MY line we would meet
        if (Math.abs(cross) < 0.2) {             // riding (nearly) along my line
          s = -(rx * wx + ry * wy);              // its position along my line
          if (s < -0.3 || s > 2.4 || Math.abs(rx * -wy + ry * wx) > 0.7) continue;
          threat = true; break;
        }
        const t = (rx * wy - ry * wx) / cross;   // its distance to the meeting point
        s = (rx * bhy - ry * bhx) / cross;       // mine
        if (t < 0 || t > 10 || s < -0.3 || s > dl) continue;
        const tBike = t / Math.max(v, 0.3), tMe = Math.max(s, 0) / this.prefSpeed;
        if (!rolling ? s < 2.4 : (tBike < 2.5 && tBike < tMe + 1.2)) { threat = true; break; }
      }
      if (signalWait) {
        // the signal decides, not patience: a walker who gave up here would
        // step out in front of the releasing queue, which is the very clog
        this.waitT += dt;
        brake = 0;
      } else if (threat) {
        this.waitT += dt;
        // patience runs out: after a few seconds the walker goes anyway,
        // slowly, and the riders hold for it
        brake = this.waitT < 4 ? 0 : Math.min(brake, 0.6);
      } else {
        this.waitT = 0;
      }
    }
    // ---- other pedestrians: soft separation so streams don't collapse into
    // a single file
    for (const j of pedsNear(this.x, this.y, 0.8, this)) {
      const p = sim.peds[j];
      const rx = this.x - p.x, ry = this.y - p.y;
      const d2 = rx * rx + ry * ry;
      if (d2 > 0.64 || d2 < 1e-9) continue;
      const d = Math.sqrt(d2);
      const push = (0.8 - d) / 0.8 * 0.8;
      vx += rx / d * push;
      vy += ry / d * push;
    }
    const vl = len(vx, vy) || 1;
    // pace changes smoothly: pedestrians don't jack-rabbit
    this.speed += clamp(this.prefSpeed * brake - this.speed, -2.5 * dt, 1.5 * dt);
    this.x += vx / vl * this.speed * dt;
    this.y += vy / vl * this.speed * dt;
    this.heading = Math.atan2(vy / vl, vx / vl);
    gridSyncPed(this);            // the walker has moved: the grid follows it
  }

  done() {
    return len(this.tx - this.x, this.ty - this.y) < 0.6 || this.age > 120;
  }
}


function spawnPed() {
  const n = APPS.length;
  const ai = Math.floor(Math.random() * n);
  const A = APPS[ai];
  const J = cfg.junctionHalf;
  const roamer = cfg.sharedSpace && Math.random() < 0.45;
  // distance of the band from the center: roamers start at a sidewalk corner
  // outside the box, crossings run just OUTSIDE the box rim -- between the
  // rim and the stop line, which stands STOP_BACK metres further out
  const cr = roamer ? J + rand(1.5, 3.5) : J + rand(0.3, 1.3);
  if (roamer) {
    // shared-space roamer: from a sidewalk corner straight through the box
    // to a far corner -- the plaza-style diagonal flow from the footage
    const aj = (ai + 1 + Math.floor(Math.random() * (n - 1))) % n;
    const B = APPS[aj];
    const off = A => A.hw + rand(0.3, 1.2);
    const sA = Math.random() < 0.5 ? 1 : -1, sB = Math.random() < 0.5 ? 1 : -1;
    sim.peds.push(new Ped(
      A.u[0] * cr + A.r[0] * sA * off(A), A.u[1] * cr + A.r[1] * sA * off(A),
      B.u[0] * cr + B.r[0] * sB * off(B), B.u[1] * cr + B.r[1] * sB * off(B)));
  } else {
    // crossing: straight over one road inside a narrow band -- a zebra
    // crossing just outside the junction rim, between the box and the stop
    // line, as on a real junction (the stop line is set back from the
    // crossing, never the other way round). Where the band sat before:
    //   * 1.5-3.5 m BEHIND the stop line, i.e. exactly where the head of a
    //     red-light queue stands: walkers walked into the standing queue and
    //     froze every rider in it for the whole crossing;
    //   * then 0.6-1.6 m INSIDE the rim, i.e. inside the box: every walker
    //     stopped riders in the junction, and the box locked up for the
    //     cross street. Out here a walker only stops riders who are waiting
    //     at the line or already leaving -- never anyone the box depends on.
    const s = Math.random() < 0.5 ? 1 : -1;       // which side I start on
    const lat0 = A.hw + 0.6;
    const sx = A.u[0] * cr, sy = A.u[1] * cr;
    const rx = A.r[0] * lat0, ry = A.r[1] * lat0;
    sim.peds.push(new Ped(sx + rx * s, sy + ry * s, sx - rx * s, sy - ry * s, ai));
  }
}

function runPedSpawner(dt) {
  if (cfg.pedRate <= 0) return;
  sim.pedAcc += dt * cfg.pedRate / 60;
  while (sim.pedAcc >= 1) {
    sim.pedAcc -= 1;
    spawnPed();
  }
}

// Published for other modules:
BS.runPedSpawner = runPedSpawner;
})(window.BikeSim = window.BikeSim || {});
