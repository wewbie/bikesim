// Utilities -- js/core/util.js
// Small math and angle helpers shared by every module.
(function (BS) {
"use strict";

// ---------------------------------------------------------------- utilities
const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const len = (x, y) => Math.hypot(x, y);
const lerp = (a, b, t) => a + (b - a) * t;
function normAngle(a) { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; }
// right-hand perpendicular in screen coords (y down): heading east -> right is south
const rightOf = v => [-v[1], v[0]];

// Published for other modules:
BS.TAU = TAU; BS.clamp = clamp; BS.len = len; BS.lerp = lerp; BS.normAngle = normAngle; BS.rand = rand; BS.rightOf = rightOf;
})(window.BikeSim = window.BikeSim || {});
