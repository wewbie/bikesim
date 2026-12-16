// Monitoring charts -- js/app/monitor.js
// Bikes cleared vs time and clear rate vs time.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  TAU, clamp,   // js/core/util.js,
  sim,   // js/core/state.js,
} = BS;

// ------------------------------------------------- monitoring charts
// Two openable charts share one generic time-series renderer:
//   * Bikes cleared vs time -- cumulative despawns, one sample per sim second
//   * Clear rate vs time     -- bikes per minute over a trailing 60 s window
//     (shorter window early in the run, scaled to a per-minute figure)
// Each chart has one series, so no legend: the summary names what is
// plotted, the end label carries the current value, and axis ticks + the
// tooltip cover the rest. Series hues #3987e5 (blue) and #d95926 (orange,
// the next categorical slot) are validated on this panel surface:
// dark-band lightness, chroma floor, and 3:1 contrast all pass. Grid is
// recessive hairline; all text wears ink tokens, never the series color.
const CLR_PANEL = "#1a2029";      // surface: marker rings cut in this color
const CLR_GRID = "#2c3542";       // hairline, one step off the surface
const CLR_INK = "#8a97a8";        // axis text (muted token)
const CLR_TEXT = "#dce3ec";       // values (primary token)
const T_PAD = { l: 38, r: 14, t: 14, b: 22 };
const T_H = 190;

function fmtClock(s) {
  const m = Math.floor(s / 60), ss = Math.round(s - m * 60);
  return m + ":" + String(ss).padStart(2, "0");
}
// cleanest tick step from the ladder that yields ~`target` ticks over span
function tickStep(span, target, ladder) {
  const raw = span / target;
  for (const st of ladder) if (st >= raw) return st;
  return ladder[ladder.length - 1];
}
const TIME_LADDER = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const COUNT_LADDER = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150,
                      200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000,
                      5000, 10000, 20000, 50000];

function makeTimeChart(boxId, cvId, tipId) {
  const box = document.getElementById(boxId);
  const cv = document.getElementById(cvId);
  const tip = document.getElementById(tipId);
  const ctx = cv.getContext("2d");
  let hover = -1;                 // hovered sample index (-1 = none)
  let pts = [];                   // the series currently on screen
  let tTop = 30;                  // its x-axis span (for pointer snapping)

  function size() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(80, box.clientWidth - 2);   // inside the hairline border
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(T_H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return w;
  }
  // nearest sample to a pointer x, snapped in time so the crosshair finds the X
  function nearest(px) {
    const w = box.clientWidth - 2;
    const t = (px - T_PAD.l) / (w - T_PAD.l - T_PAD.r) * tTop;
    let best = 0, bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.abs(pts[i][0] - t);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  cv.addEventListener("pointermove", e => { hover = nearest(e.offsetX); });
  cv.addEventListener("pointerleave", () => { hover = -1; });
  cv.addEventListener("keydown", e => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const d = e.key === "ArrowLeft" ? -1 : 1;
      hover = clamp((hover < 0 ? pts.length - 1 : hover) + d, 0, pts.length - 1);
    } else if (e.key === "Home") {
      hover = 0;
    } else if (e.key === "End") {
      hover = pts.length - 1;
    }
  });
  cv.addEventListener("blur", () => { hover = -1; });

  // draw one series ([[t, v], ...]) in `color`. fmtEnd renders the end
  // label, fmtTip the tooltip value; yFloor is the initial axis window so a
  // fresh run doesn't render as a dot.
  function draw(series, color, fmtEnd, fmtTip, yFloor, yUnit) {
    pts = series;
    if (hover >= pts.length) hover = pts.length - 1;
    const w = size(), h = T_H;
    const pw = w - T_PAD.l - T_PAD.r, ph = h - T_PAD.t - T_PAD.b;
    ctx.clearRect(0, 0, w, h);

    // axis ranges padded to clean tick boundaries; the first 30 s / yFloor
    // window keeps a fresh run legible
    tTop = Math.max(30, Math.ceil(sim.time / 30) * 30);
    const tStep = tickStep(tTop, 5, TIME_LADDER);
    const tTopR = Math.ceil(tTop / tStep) * tStep;
    let vMax = yFloor;
    for (const [, v] of series) if (v > vMax) vMax = v;
    const vStep = tickStep(vMax, 4, COUNT_LADDER);
    const vTop = Math.ceil(vMax / vStep) * vStep;
    const X = t => T_PAD.l + t / tTopR * pw;
    const Y = v => T_PAD.t + ph - v / vTop * ph;

    ctx.font = '10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = CLR_INK;
    ctx.strokeStyle = CLR_GRID;
    ctx.lineWidth = 1;
    // vertical gridlines + time ticks (x)
    ctx.textAlign = "center";
    for (let t = 0; t <= tTopR + 1e-9; t += tStep) {
      const x = Math.round(X(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, T_PAD.t);
      ctx.lineTo(x, T_PAD.t + ph);
      ctx.stroke();
      ctx.fillText(fmtClock(t), x, h - 8);
    }
    // horizontal gridlines + value ticks (y)
    ctx.textAlign = "right";
    for (let v = 0; v <= vTop + 1e-9; v += vStep) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(T_PAD.l, y);
      ctx.lineTo(T_PAD.l + pw, y);
      ctx.stroke();
      ctx.fillText(String(v), T_PAD.l - 5, y + 3);
    }
    // y-axis unit caption, top-left
    ctx.textAlign = "left";
    ctx.fillText(yUnit, 3, 9);

    // area wash at 10%, then the 2px line
    ctx.beginPath();
    series.forEach(([t, v], i) => i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v)));
    ctx.lineTo(X(sim.time), Y(0));
    ctx.lineTo(X(0), Y(0));
    ctx.closePath();
    ctx.globalAlpha = 0.1;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    series.forEach(([t, v], i) => i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // end dot: series fill with a 2px surface ring so it stays legible on
    // the line; the current value rides beside it in ink, not the series hue
    const [lastT, lastV] = series[series.length - 1];
    const ex = X(lastT), ey = Y(lastV);
    ctx.beginPath();
    ctx.arc(ex, ey, 6, 0, TAU);
    ctx.fillStyle = CLR_PANEL;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex, ey, 4, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.font = 'bold 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = CLR_TEXT;
    ctx.textAlign = "right";
    ctx.fillText(fmtEnd(lastV), Math.min(ex - 9, w - 4), Math.max(T_PAD.t + 10, ey - 8));

    // hover layer: crosshair snapped to the nearest sample + tooltip
    if (hover >= 0) {
      const [ht, hv] = pts[hover];
      const hx = X(ht), hy = Y(hv);
      ctx.strokeStyle = CLR_GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(hx) + 0.5, T_PAD.t);
      ctx.lineTo(Math.round(hx) + 0.5, T_PAD.t + ph);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, hy, 6, 0, TAU);
      ctx.fillStyle = CLR_PANEL;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, TAU);
      ctx.fillStyle = color;
      ctx.fill();

      tip.textContent = "";
      const v = document.createElement("div");
      v.className = "v";
      v.textContent = fmtTip(hv);
      const t = document.createElement("div");
      t.className = "t";
      t.textContent = `at ${fmtClock(ht)}`;
      tip.appendChild(v);
      tip.appendChild(t);
      tip.hidden = false;
      const bw = tip.offsetWidth, bh = tip.offsetHeight;
      tip.style.left =
        clamp(ex < hx ? hx - bw - 10 : hx + 10, 0, box.clientWidth - bw) + "px";
      tip.style.top = clamp(hy - bh - 8, 0, T_H - bh) + "px";
    } else {
      tip.hidden = true;
    }
  }
  return { draw };
}

const clearedChart = makeTimeChart("clearedBox", "clearedCv", "clearedTip");
const rateChart = makeTimeChart("rateBox", "rateCv", "rateTip");

// cumulative series + a live point at "now" so the line reaches the current second
function clearedSeries() {
  const pts = sim.clearedHist.map(s => [s.t, s.n]);
  pts.push([sim.time, sim.cleared]);
  return pts;
}
// bikes per minute over a trailing 60 s window -- one O(n) pass with a
// moving window start (j). Early in the run the window is shorter and the
// rate is scaled up to a per-minute figure, so the ramp reads immediately.
function rateSeries() {
  const pts = [];
  let j = 0;
  const rateAt = (t, n) => {
    while (j + 1 < sim.clearedHist.length && sim.clearedHist[j + 1].t <= t - 60) j++;
    const win = t - sim.clearedHist[j].t;
    if (win < 1) return pts.length ? pts[pts.length - 1][1] : 0;
    return (n - sim.clearedHist[j].n) * 60 / win;
  };
  for (const s of sim.clearedHist) pts.push([s.t, rateAt(s.t, s.n)]);
  pts.push([sim.time, rateAt(sim.time, sim.cleared)]);
  return pts;
}

function drawMonitors() {
  if (clearedBox.open)
    clearedChart.draw(clearedSeries(), "#3987e5",
                      v => String(Math.round(v)), v => `${Math.round(v)} cleared`,
                      10, "bikes");
  if (rateBox.open)
    rateChart.draw(rateSeries(), "#d95926",
                   v => v.toFixed(1), v => `${v.toFixed(1)} bikes/min`,
                   5, "bikes/min");
}

// Published for other modules:
BS.drawMonitors = drawMonitors; BS.fmtClock = fmtClock;
})(window.BikeSim = window.BikeSim || {});
