// Turn-share matrix -- js/ui/turns.js
// The per-road turn share inputs.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cfg,   // js/core/config.js,
  clamp,   // js/core/util.js,
} = BS;

// ---- turn-share matrix UI
const turnRows = document.getElementById("turnRows");
let turnEls = [];
function rebuildTurnRows() {
  turnRows.innerHTML = "";
  turnEls = [];
  cfg.turnPct.forEach((row, i) => {
    const det = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = `Road ${i + 1} → others`;
    det.appendChild(sum);
    turnEls[i] = [];
    for (let j = 0; j < row.length; j++) {
      if (j === i) continue;
      const r = document.createElement("div");
      r.className = "row";
      r.innerHTML =
        `<label>&rarr; Road ${j + 1}</label>` +
        `<input type="number" min="0" max="100" step="5" value="${Math.round(row[j])}">` +
        `<span class="unit">%</span>`;
      const el = r.querySelector("input");
      turnEls[i][j] = el;
      el.addEventListener("input", () => {
        const v = parseFloat(el.value);
        if (isNaN(v)) return;
        setPct(i, j, clamp(v, 0, 100));
      });
      det.appendChild(r);
    }
    turnRows.appendChild(det);
  });
}
// set row[i][j] = v, then rescale the row's other exits so shares total 100%
function setPct(i, j, v) {
  const row = cfg.turnPct[i];
  const others = [];
  for (let k = 0; k < row.length; k++) if (k !== i && k !== j) others.push(k);
  const oldSum = others.reduce((s, k) => s + row[k], 0);
  row[j] = v;
  const remain = Math.max(0, 100 - v);
  if (oldSum > 1e-9) for (const k of others) row[k] *= remain / oldSum;
  else for (const k of others) row[k] = remain / Math.max(1, others.length);
  for (const k of others) {
    const el = turnEls[i][k];
    if (el && document.activeElement !== el) el.value = Math.round(row[k]);
  }
}

// Published for other modules:
BS.rebuildTurnRows = rebuildTurnRows;
})(window.BikeSim = window.BikeSim || {});
