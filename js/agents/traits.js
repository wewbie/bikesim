// Rider traits -- js/agents/traits.js
// Per-rider physical traits and vehicle-type mix, drawn once at spawn.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  ACCEL,   // js/core/constants.js,
  TAU, rand,   // js/core/util.js,
} = BS;

// Vehicle-type mix: a city non-motorised stream is not one vehicle. E-bikes
// pull away faster and cruise faster, shared bikes are slower and sluggish.
// Only the dynamics change here; geometry stays at cfg.bikeLen/bikeWid
// because the collision capsule in engine.js uses the one global width.
const RIDER_TYPES = [
  { id: "city",  w: 0.55, cruiseMul: 1.00, accelMul: 1.00, powMul: 1.00, launchMul: 1.00 },
  { id: "ebike", w: 0.30, cruiseMul: 1.08, accelMul: 1.20, powMul: 1.05, launchMul: 0.85 },
  { id: "share", w: 0.15, cruiseMul: 0.93, accelMul: 0.90, powMul: 0.97, launchMul: 1.12 },
];

function pickRiderType() {
  const u = Math.random();
  let acc = 0;
  for (const t of RIDER_TYPES) {
    acc += t.w;
    if (u < acc) return t;
  }
  return RIDER_TYPES[0];
}

// One draw per rider, at spawn. The order of the rand() calls matches the
// old inline constructor block so a run with an all-city mix consumes the
// same random stream in the same order (the old behaviour is preserved
// whenever a type's multipliers are 1).
function makeRiderTraits() {
  const type = pickRiderType();
  const accel0 = ACCEL * rand(0.95, 1.4) * type.accelMul;   // m/s^2 off the line (strength)
  const vPow = rand(3.2, 4.2) * type.powMul;                // power-falloff speed (m/s)
  const launchDelay = rand(0.2, 0.55) * type.launchMul;     // s: reaction hold at green
  const wanderAmp = rand(0.03, 0.07);                       // slow cruise-speed drift (fraction)
  const wanderF = rand(0.06, 0.16);                         // Hz
  const cadAmp = rand(0.01, 0.025);                         // pedal-stroke speed flutter (fraction)
  const cadF = rand(0.8, 1.2);                              // Hz (~50-72 rpm)
  const crawlAmp = rand(2, 3.2) * Math.PI / 180;            // rad: balance weave at crawl
  const cruiseAmp = rand(0.35, 0.55) * Math.PI / 180;       // rad: line wander at cruise
  const weaveF = rand(0.2, 0.6);                            // Hz: crawl weave frequency
  const phW = rand(0, TAU);                                 // shared phase for the wander terms
  const reactTau = rand(0.15, 0.35);                        // s: follower reaction lag
  return {
    rideType: type.id, cruiseMul: type.cruiseMul,
    accel0, vPow, launchDelay, wanderAmp, wanderF, cadAmp, cadF,
    crawlAmp, cruiseAmp, weaveF, phW, reactTau,
  };
}

// Published for other modules:
BS.RIDER_TYPES = RIDER_TYPES; BS.makeRiderTraits = makeRiderTraits;
})(window.BikeSim = window.BikeSim || {});
