// Spatial grid -- js/sim/grid.js
// Who is near whom, without every rider scanning every other rider.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const { sim,   // js/core/state.js,
} = BS;

// A uniform grid over the map. Each cell lists the ARRAY INDICES of the
// riders (or walkers) in it, so nothing is copied and callers keep working
// with the same objects they always did.
//
// What a query promises -- and this is what lets it replace a full scan
// without changing a single result bit:
//   * SUPerset: every object whose live position is within r of (x, y) is
//     returned. Nothing else is guaranteed about what else comes back, so
//     every caller keeps its own distance test and `continue`s.
//   * ORIGINAL ORDER: indices come back ascending, exactly the order a
//     `for (const o of sim.bikes)` scan visits them in. Riders react to
//     neighbours by summing steering pushes, and the heat map accumulates in
//     pair order -- a different visiting order would change the last bits.
//   * EXACT: the grid is never stale. Anything that moves a rider or walker
//     calls gridSyncBike()/gridSyncPed() right after, so a query sees the
//     position the object has NOW, even in the middle of the update loop
//     (rider 40 already rolled forward when rider 41 looks around).
//
// Cost: O(n) to rebuild, about (2r/CELL)^2 map lookups + the real neighbours
// per query, independent of how crowded the map is.
//
// Limits, on purpose:
//   * every query allocates its own small result array, so queries may nest;
//   * the empty result is one shared array: iterate it, never append to it;
//   * a grid rebuilt for an array that has since been replaced, grown or
//     shrunk rebuilds itself on the next query (reset, spawns, cleanup), so
//     callers only need rebuildGrids() when they want control of WHEN.

const CELL = 8;                 // m per cell: about a road width plus one
                                // interaction radius, so the short-range
                                // queries touch 1-4 cells and the ~10 m
                                // following scan a few dozen
// cell key = (cy + KEY_OY) * KEY_STRIDE + (cx + KEY_OX). +512 cells = +-4 km
// around the junction at this cell size, far beyond the longest entry road
// (150 m), and it keeps every key a small integer.
const KEY_OX = 512, KEY_OY = 512, KEY_STRIDE = 4096;
const EPS = 1e-6;               // m added to every query radius: the test here
                                // is on squared distances, the callers' on
                                // hypot -- the margin makes this one the
                                // looser of the two at the boundary
const NONE = [];                // shared empty result (see the limits above)

function makeGrid() {
  return { arr: null, len: -1,      // the array this grid indexes, and its length
           cells: new Map(),        // cell key -> array of indices
           stamp: new Uint32Array(0),   // per index: id of the last query that hit it
           qid: 0,                  // running query id
           x0: 0, x1: -1, y0: 0, y1: -1 };   // bounding box of the occupied cells
}
const bikes = makeGrid(), peds = makeGrid();

const cellX = x => Math.floor(x / CELL), cellY = y => Math.floor(y / CELL);
const keyOf = (x, y) => (cellY(y) + KEY_OY) * KEY_STRIDE + cellX(x) + KEY_OX;

// index one object (its gi/gk fields are the grid's own bookkeeping)
function insert(g, o, i) {
  const k = keyOf(o.x, o.y), cx = cellX(o.x), cy = cellY(o.y);
  o.gi = i; o.gk = k;
  let c = g.cells.get(k);
  if (c === undefined) g.cells.set(k, c = []);
  c.push(i);
  if (cx < g.x0) g.x0 = cx;
  if (cx > g.x1) g.x1 = cx;
  if (cy < g.y0) g.y0 = cy;
  if (cy > g.y1) g.y1 = cy;
}

function rebuild(g, arr) {
  for (const c of g.cells.values()) c.length = 0;   // keep the arrays: cells come back every step
  g.arr = arr; g.len = arr.length;
  if (g.stamp.length < arr.length) g.stamp = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(16, arr.length + 1))));
  g.x0 = Infinity; g.y0 = Infinity; g.x1 = -Infinity; g.y1 = -Infinity;
  for (let i = 0; i < arr.length; i++) insert(g, arr[i], i);
}

// an object moved: follow it into its new cell. Its old entry is left behind
// on purpose -- removing from the middle of a cell costs more than it saves,
// a stale entry is filtered out by the live distance test, and a repeated
// index costs nothing because the result is collected through `stamp`. All
// leftovers vanish at the next rebuild.
function sync(g, o) {
  const arr = g.arr;
  // not indexed (or the array was replaced since): the next query rebuilds
  if (arr === null || arr.length !== g.len || arr[o.gi] !== o) return;
  const k = keyOf(o.x, o.y);
  if (k === o.gk) return;
  o.gk = k;
  let c = g.cells.get(k);
  if (c === undefined) g.cells.set(k, c = []);
  c.push(o.gi);
  const cx = cellX(o.x), cy = cellY(o.y);
  if (cx < g.x0) g.x0 = cx;
  if (cx > g.x1) g.x1 = cx;
  if (cy < g.y0) g.y0 = cy;
  if (cy > g.y1) g.y1 = cy;
}

// ascending indices of everything in `arr` within r of (x, y), less `skip`
function near(g, arr, x, y, r, skip) {
  if (g.arr !== arr || g.len !== arr.length) rebuild(g, arr);
  const n = arr.length;
  if (!n) return NONE;
  const R = r + EPS;
  const x0 = cellX(x - R), x1 = cellX(x + R), y0 = cellY(y - R), y1 = cellY(y + R);
  // riders are spread along a few roads, walkers stay near the box: most
  // queries from the far end of an arm miss the occupied cells entirely
  if (x1 >= g.x0 && x0 <= g.x1 && y1 >= g.y0 && y0 <= g.y1) {
    let qid = ++g.qid >>> 0;
    if (qid === 0) { g.stamp.fill(0); qid = g.qid = 1; }   // wrapped (11+ hours): old marks would read as hits
    const stamp = g.stamp, cells = g.cells, R2 = R * R;
    for (let cy = y0; cy <= y1; cy++) {
      const row = (cy + KEY_OY) * KEY_STRIDE + KEY_OX;
      for (let cx = x0; cx <= x1; cx++) {
        const c = cells.get(row + cx);
        if (c === undefined) continue;
        for (let k = 0; k < c.length; k++) {
          const i = c[k], o = arr[i];
          const dx = o.x - x, dy = o.y - y;
          if (dx * dx + dy * dy <= R2) stamp[i] = qid;
        }
      }
    }
    // collect in index order -- the order of a full scan of `arr`
    const out = [], si = skip === null || skip === undefined ? -1 : skip.gi;
    for (let i = 0; i < n; i++) if (stamp[i] === qid && i !== si) out.push(i);
    return out.length ? out : NONE;
  }
  return NONE;
}

function rebuildGrids() { rebuild(bikes, sim.bikes); rebuild(peds, sim.peds); }

// Published for other modules:
BS.rebuildGrids = rebuildGrids;
BS.gridSyncBike = b => sync(bikes, b);
BS.gridSyncPed = p => sync(peds, p);
BS.bikesNear = (x, y, r, skip) => near(bikes, sim.bikes, x, y, r, skip);
BS.pedsNear = (x, y, r, skip) => near(peds, sim.peds, x, y, r, skip);
})(window.BikeSim = window.BikeSim || {});
