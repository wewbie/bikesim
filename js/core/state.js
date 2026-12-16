// Runtime state -- js/core/state.js
// Mutable state shared across modules: the simulation (sim) and the view session (ui).
(function (BS) {
"use strict";

// In the single-file version these were module-level `let` variables that
// several functions reassigned. A module can't rebind another module's
// binding, so they live on one object each: whoever reassigns writes the field
// and everyone else reads it. reset() restarts everything but the id counter
// is also restarted there.
const sim = {
  time: 0,                 // elapsed simulated seconds (scaled by sim speed)
  bikes: [],               // live riders
  peds: [],                // live pedestrians
  cleared: 0,              // riders that reached the end of their route (run total)
  // clearance history for the monitor chart: one sample per simulated second,
  // cumulative bikes cleared. Sampled at the END of each step so a sample always
  // reflects the despawns that happened in it.
  clearedHist: [{ t: 0, n: 0 }],
  lastClearedSample: -1,
  nextId: 0,               // next Bike.id
  pedAcc: 0,               // pedestrian spawn accumulator
  spawners: [],            // one bike spawn accumulator per arm (initSpawners)
  wwCrossings: 0,          // riders who have moved over to the wrong side (run total)
  wwContacts: 0,           // wrong-way/right-way body contacts: the wrong-way
                           // rider took the whole separation each time
  wwWhy: { queue: 0, tail: 0, slow: 0, late: 0, narrow: 0, neighbour: 0, oncoming: 0 },
                           // why willing riders decided NOT to cross over (run total)
};

// View / interaction session state (nothing here is part of the simulation).
const ui = {
  selectedBike: null,      // clicked rider: the map shows this bike's route only
  laneDraw: null,          // { pts: [[x, y], ...] } while drawing a slip lane
  mouseW: null,            // cursor in world coords, for the rubber-band
};

// Published for other modules:
BS.sim = sim; BS.ui = ui;
})(window.BikeSim = window.BikeSim || {});
