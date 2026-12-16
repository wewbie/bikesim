// Turn shares -- js/routing/turns.js
// Default turn matrix and the exit-arm draw from the configured shares.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  APPS,   // js/geometry/approaches.js,
  cfg,   // js/core/config.js,
} = BS;

// Default turn shares for arm i: the straightest exit gets 70%, right turns
// (no conflict) get double the share of left turns (which must yield).
function makeDefaultRow(i) {
  const n = APPS.length;
  const row = Array(n).fill(0);
  const A = APPS[i];
  const others = [];
  let best = -1, bestDot = Infinity;
  for (let j = 0; j < n; j++) {
    if (j === i) continue;
    others.push(j);
    const dot = A.d[0] * APPS[j].d[0] + A.d[1] * APPS[j].d[1];
    if (dot < bestDot) { bestDot = dot; best = j; }   // straightest = dot most negative (opposite)
  }
  if (others.length === 1) { row[others[0]] = 100; return row; }
  row[best] = 70;
  const rest = others.filter(j => j !== best);
  // screen coords (y down): crossDir < 0 = right turn, > 0 = left turn
  const rights = rest.filter(j => (A.d[0] * APPS[j].d[1] - A.d[1] * APPS[j].d[0]) < -0.5);
  const lefts = rest.filter(j => (A.d[0] * APPS[j].d[1] - A.d[1] * APPS[j].d[0]) > 0.5);
  const tot = rights.length * 2 + lefts.length;
  for (const j of rights) row[j] = 30 * (2 / tot);
  for (const j of lefts) row[j] = 30 * (1 / tot);
  return row;
}

// Pick an exit arm: the configured turn shares ARE the distribution --
// sampled verbatim. (Earlier versions layered "resistance" terms on top:
// turn-shape penalties and congestion weights. Both silently rewrote the
// configured percentages -- congestion worst of all, since it counted the
// exit arm's own ENTERING red-light queue, so busy junctions played
// whatever shares they felt like.)
function pickExit(ai) {
  const row = cfg.turnPct[ai] || [];
  let total = 0;
  const ws = APPS.map((B, j) => {
    if (j === ai) return 0;
    const share = Math.max(0, row[j] || 0);
    total += share;
    return share;
  });
  if (total <= 0) return (ai + 1) % APPS.length;
  let r = Math.random() * total;
  for (let j = 0; j < ws.length; j++) { r -= ws[j]; if (r <= 0 && ws[j] > 0) return j; }
  return (ai + 1) % APPS.length;
}

// Published for other modules:
BS.makeDefaultRow = makeDefaultRow; BS.pickExit = pickExit;
})(window.BikeSim = window.BikeSim || {});
