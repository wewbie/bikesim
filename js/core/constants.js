// Rider physics constants -- js/core/constants.js
// Acceleration, braking, steering and grip limits, and the wrong-way riding tuning.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  clamp,   // js/core/util.js,
} = BS;

const ACCEL = 2.2, BRAKE = 4.5;          // m/s^2
const COMFORT_DECEL = 2.2; // m/s^2 -- comfortable decel budgeted when planning
                           // the approach to a bend; deliberately its own
                           // constant (numerically equal to ACCEL by tuning
                           // coincidence) so future accel changes never
                           // silently rewrite the corner-braking profile
const FEATHER_DECEL = 1.5; // m/s^2 -- gentle braking into a PLANNED stop: real
                           // riders ease off ~8 m out, brake ~1.5 rather than
                           // the 3.8 the hard envelope implies, and feather to
                           // nothing over the last meter (the BRAKE envelope
                           // stays everywhere else -- it is the safety margin)
const MAX_STEER_ANGLE = 0.6; // rad -- handlebar lock. Below a real bike's: riders
                             // avoid twitching the bars; turns are planned ahead
                             // and taken as smooth arcs, not low-speed jerks
const STEER_RATE = 1.5;     // rad/s -- how fast the rider can turn the handlebar.
                            // Deliberately gentle: steering inputs ramp in over
                            // ~0.4 s, so the bike bends rather than snaps.
                            // At speed the LAT_ACC grip cap dominates anyway.
const LAT_ACC = 2.4;        // m/s^2 -- comfortable lateral grip at a crawl; the
                            // reference grip the speed falloff below starts from
const GRAV = 9.81;          // m/s^2 -- for the lean angle

// lateral grip available at speed v (m/s^2): full comfort grip at walking
// pace, shrinking as the rider speeds up -- turning capability is BEST at
// low speed and degrades with every bit of pace (less margin to lean, no
// room for emergency arcs at cruise). Used BOTH for the handlebar grip cap
// and for corner-speed planning, so a planned line is always executable.
function latAccAt(v) {
  return LAT_ACC * clamp(1.2 - 0.08 * v, 0.55, 1.0);
}
// executable cornering speed for a bend of curvature kappa: the speed whose
// demanded lateral grip equals the grip available AT that speed (grip falls
// with speed, so this iterates v^2 * kappa = latAccAt(v) to its fixed point)
function cornerSpeed(kappa) {
  let v = Math.sqrt(LAT_ACC / kappa);           // constant-grip starting point
  for (let it = 0; it < 5; it++) v = Math.sqrt(latAccAt(v) / kappa);
  return v;
}
const REVERSE_SPEED = -0.9; // backing-out speed (m/s), used only to escape deadlocks
const STOP_BACK = 2.5;      // m: the stop line sits this far back from the junction
                            // rim (cfg.junctionHalf), so the pedestrian crossing
                            // fits BETWEEN the line and the box. A crossing inside
                            // the box meant every walker stopped riders INSIDE
                            // the junction, and the box locked up for the cross
                            // street; behind the line (the old layout) it stopped
                            // the head of the standing queue instead.
const PED_DECEL = 2.5;     // m/s^2 -- braking budget when a walker is in the
                           // rider's corridor: firm, but not an emergency stop
                           // (the envelope a rider can actually follow)
const HEADWAY_T = 0.7;    // s -- desired reaction-time gap when following another bike
const STRAIGHTEN_DIST = 3;  // m before the junction where riders straighten up
const SCAN_DIST = 5;      // m before the stop line where unsignalized riders
                          // shed pace to scan the box (see update)
const WAYPOINT_R = 1.6;   // waypoint arrival radius (m)

// ---- wrong-way riding: a share of riders (cfg.wrongWayPct) will go up the
// ONCOMING side of their road to get past a queue (see Bike.wwConsider).
const WW_LINE_MIN = 0.35;   // m a wrong-way rider keeps off the centreline: for
                            // them the centreline is the right-hand edge
const WW_SPEED = 0.6;       // x cruise: the cautious pace ridden on the wrong side
const WW_ACTION = 14;       // m: an oncoming rider closer than this must be
                            // cleared now; farther ones only steer the line choice
const WW_CROSS_T = 1.3;     // s: the oncoming gap needed to cross the centreline
const WW_PREPOSITION = 0.9; // m: how far off the centreline-hugging line the
                            // rider will already move for riders still farther
                            // off than WW_ACTION
const WW_SHOVE = 1.6;       // m/s: how fast a wrong-way rider is shouldered
                            // out of a contact (the other rider never moves)

// ---- yellow-light stop/go decision: on yellow onset a rolling rider near
// the line commits to proceed when a comfortable stop no longer fits
const YELLOW_MARGIN = 0.5;  // m of extra stopping distance before committing

// ---- shoulder check: before a sideways gap-fill, look for a rider closing
// from behind on the candidate line (real riders glance back; without this
// they cut straight across faster riders)
const SHOULDER_BASE = 3.5;  // m behind me that always counts
const SHOULDER_T = 1.6;     // s of the closing rider's travel added to that
const SHOULDER_LAT = 1.0;   // m: rider counts as "on the candidate line"
const SHOULDER_CLOSE = 0.5; // m/s: ignore riders clearly slower than me

// ---- walker prediction: how far ahead the rider looks at a walker's
// velocity when choosing which side to pass (capped so a distant walker is
// not extrapolated across the road)
const PED_PREDICT_T = 1.5;  // s

// Published for other modules:
BS.ACCEL = ACCEL; BS.BRAKE = BRAKE; BS.COMFORT_DECEL = COMFORT_DECEL; BS.GRAV = GRAV; BS.HEADWAY_T = HEADWAY_T; BS.MAX_STEER_ANGLE = MAX_STEER_ANGLE; BS.PED_DECEL = PED_DECEL; BS.REVERSE_SPEED = REVERSE_SPEED; BS.STOP_BACK = STOP_BACK; BS.SCAN_DIST = SCAN_DIST; BS.STEER_RATE = STEER_RATE; BS.STRAIGHTEN_DIST = STRAIGHTEN_DIST; BS.WAYPOINT_R = WAYPOINT_R; BS.WW_ACTION = WW_ACTION; BS.WW_CROSS_T = WW_CROSS_T; BS.WW_LINE_MIN = WW_LINE_MIN; BS.WW_PREPOSITION = WW_PREPOSITION; BS.WW_SHOVE = WW_SHOVE; BS.WW_SPEED = WW_SPEED; BS.YELLOW_MARGIN = YELLOW_MARGIN; BS.SHOULDER_BASE = SHOULDER_BASE; BS.SHOULDER_T = SHOULDER_T; BS.SHOULDER_LAT = SHOULDER_LAT; BS.SHOULDER_CLOSE = SHOULDER_CLOSE; BS.PED_PREDICT_T = PED_PREDICT_T; BS.cornerSpeed = cornerSpeed; BS.latAccAt = latAccAt;
})(window.BikeSim = window.BikeSim || {});
