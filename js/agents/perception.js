// Rider perception helpers -- js/agents/perception.js
// Read-only filters over the nearby list: shoulder checks and walker prediction.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  SHOULDER_BASE, SHOULDER_T, SHOULDER_LAT, SHOULDER_CLOSE, PED_PREDICT_T,   // js/core/constants.js,
} = BS;

// Would moving onto the candidate line cut off a rider closing from behind?
// `candRightLat` is the candidate offset from my own line in my heading frame
// (+ = to my right), the same frame as `n.side`; `nearby` is
// [{ ahead, side, o }] (ahead < 0 = behind me). Riders going my way that are
// already clear of the junction are ignored (they don't yield to anyone).
function shoulderBlocked(self, candRightLat, nearby) {
  if (!nearby || !nearby.length) return false;
  for (let k = 0; k < nearby.length; k++) {
    const n = nearby[k], o = n.o;
    if (!o || n.ahead >= -1.5 || o.exited) continue;      // only riders BEHIND me
    const behind = -n.ahead;
    const lookBack = SHOULDER_BASE + SHOULDER_T * Math.max(o.speed, 0.5);
    if (behind > lookBack) continue;                      // too far back to matter
    if (Math.abs(n.side - candRightLat) >= SHOULDER_LAT) continue;  // not on that line
    if (o.speed > self.speed - SHOULDER_CLOSE) return true;         // closing / matching: wait
  }
  return false;
}

// Where will this walker be, sideways in MY heading frame, when I get to it?
// Uses the walker's own velocity (Ped.heading / Ped.speed) and caps the
// horizon so a distant walker is not extrapolated across the whole road.
// `ahead` and `side` are the walker's current offsets from me.
function pedPass(self, ped, ahead, side) {
  const hp = ped.heading, hh = self.heading;
  const vSide = ped.speed * (Math.cos(hp) * -Math.sin(hh) + Math.sin(hp) * Math.cos(hh));
  const tMeet = Math.max(ahead, 0) / Math.max(self.speed, 0.6);
  const sideWill = side + vSide * Math.min(tMeet, PED_PREDICT_T);
  return { vSide, sideWill };
}

// Published for other modules:
BS.shoulderBlocked = shoulderBlocked; BS.pedPass = pedPass;
})(window.BikeSim = window.BikeSim || {});
