// Scene rendering -- js/render/scene.js
// draw(): roads, markings, heat map, routes, pedestrians, bikes, lights.
(function (BS) {
"use strict";

// Read from other modules (loaded first -- see the script tags in index.html):
const {
  cam, cfg, view,   // js/core/config.js,
  ctx,   // js/render/canvas.js,
  APPS, armForPoint, armQ, inLat, outLat,   // js/geometry/approaches.js,
  TAU, clamp,   // js/core/util.js,
  HEAT_MAX, heat,   // js/sim/heat.js,
  STOP_BACK,   // js/core/constants.js,
  demandState, effRate,   // js/sim/spawner.js,
  fmtClock,   // js/app/monitor.js,
  light,   // js/signals/light.js,
  sim, ui,   // js/core/state.js,
} = BS;

// rotate a point given in an arm's local frame (x = outward along the arm) to world
function armPt(rad, lx, ly) {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c * lx - s * ly, s * lx + c * ly];
}

const armInfoEl = document.getElementById("armInfo");   // per-arm stats box
let armInfoLast = 0;                                    // last refresh (ms)

// ---- drawn handlebar (DRAW-ONLY) ----
// What the FRONT WHEEL shows. The simulated bar (b.steer) is honest
// kinematics but busy to look at: line-holding chatter around a bend (a
// ~1 Hz, couple-of-degree swing worth ~1.5 cm on the road), queue launches
// and deadlock escapes all flick it, and the wheel reads as wobbling once it
// is more than a few pixels long. So the wheel shows a gentled copy of the
// bar -- never the other way round: nothing here feeds the sim.
//   * honest 1:1 scale (it used to be drawn x1.3 for emphasis)
//   * angles past BAR_KNEE are compressed (lock-to-lock reads as a firm
//     hold, not a flick)
//   * a short lag in SIM time: chatter faster than ~0.5 s is damped, a real
//     turn comes through nearly intact; a paused sim holds its pose
const BAR_GAIN = 1.0;                   // drawn angle per simulated bar angle
const BAR_KNEE = 12 * Math.PI / 180;    // rad: compression starts here
const BAR_TAIL = 0.5;                   // slope beyond the knee
const BAR_TAU = 0.25;                   // s (sim time): display lag
function barShown(b) {
  let s = (b.steer || 0) * BAR_GAIN;
  const a = Math.abs(s);
  if (a > BAR_KNEE) s = Math.sign(s) * (BAR_KNEE + (a - BAR_KNEE) * BAR_TAIL);
  const dts = sim.time - b.barVisT;
  if (dts <= 0) return b.barVis;        // paused, or drawn twice in one step
  b.barVis += (s - b.barVis) * (1 - Math.exp(-dts / BAR_TAU));
  b.barVisT = sim.time;
  return b.barVis;
}

function draw() {
  const J = cfg.junctionHalf;
  const invZ = 1 / cam.zoom;               // keeps text a constant screen size
  // ...and fK keeps it constant whatever the entry length. World->screen
  // factor is `scale`, which is proportional to 1/SPAWN_DIST (the map fits
  // the roads in view), so a world-space font must grow WITH SPAWN_DIST to
  // render at one constant screen size -- fK = SD/75 cancels the map-fit
  // ratio exactly (75 is the reference length everything was tuned at).
  const fK = invZ * cfg.spawnDist / 75;
  ctx.setTransform(view.pxRatio, 0, 0, view.pxRatio, 0, 0);
  ctx.fillStyle = "#3d5a3a";                       // grass
  ctx.fillRect(0, 0, view.wpx, view.hpx);
  ctx.translate(view.wpx / 2 + cam.x, view.hpx / 2 + cam.y);
  ctx.scale(view.scale * cam.zoom, view.scale * cam.zoom);

  // road strips: one per arm, drawn in the arm's rotated frame with its own width
  ctx.fillStyle = "#3a3f47";
  for (const A of APPS) {
    ctx.save();
    ctx.rotate(A.rad);
    ctx.fillRect(0, -A.hw, cfg.spawnDist, A.hw * 2);
    ctx.restore();
  }
  // junction disk slightly darker
  ctx.fillStyle = "#343941";
  ctx.beginPath(); ctx.arc(0, 0, J, 0, TAU); ctx.fill();

  // slip lanes: bypass ribbons -- generated corner hugs and hand-drawn
  // ones alike are just a dense polyline now, stroked as one ribbon
  for (const s of cfg.slipLanes) {
    const dense = s.pts;
    const stroke = () => {
      ctx.beginPath();
      ctx.moveTo(dense[0][0], dense[0][1]);
      for (const p of dense) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    };
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = "#2c3542"; ctx.lineWidth = 2.7; stroke();   // island edge
    ctx.strokeStyle = "#3a3f47"; ctx.lineWidth = 2.3; stroke();   // surface
    ctx.strokeStyle = "#c9b458"; ctx.lineWidth = 0.14;            // dashed guide
    ctx.setLineDash([1.3, 1.5]); stroke(); ctx.setLineDash([]);
    // travel-direction arrowhead ~2/3 along: the lane runs start road ->
    // end road, and the arrow makes the drawing direction obvious
    const k = Math.floor(dense.length * 0.65);
    if (k < dense.length - 1) {
      const p = dense[k], q = dense[k + 1];
      const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
      ctx.fillStyle = "#c9b458";
      ctx.beginPath();
      ctx.moveTo(p[0] + Math.cos(a) * 0.9, p[1] + Math.sin(a) * 0.9);
      ctx.lineTo(p[0] + Math.cos(a + 2.6) * 0.9, p[1] + Math.sin(a + 2.6) * 0.9);
      ctx.lineTo(p[0] + Math.cos(a - 2.6) * 0.9, p[1] + Math.sin(a - 2.6) * 0.9);
      ctx.closePath(); ctx.fill();
    }
  }

  // lane-drawing preview: the placed points, a live rubber-band to the
  // cursor, and where the finished lane's ends will snap to. Nothing is
  // drawn before the first click (an empty array here would otherwise
  // throw and kill the whole render loop).
  if (ui.laneDraw) {
    const all = ui.mouseW ? [...ui.laneDraw.pts, ui.mouseW] : ui.laneDraw.pts;
    if (all.length) {
      ctx.lineWidth = 0.3; ctx.strokeStyle = "#4da3ff";
      ctx.setLineDash([0.9, 0.6]);
      ctx.beginPath();
      ctx.moveTo(all[0][0], all[0][1]);
      for (const p of all) ctx.lineTo(p[0], p[1]);
      ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.fillStyle = "#4da3ff";
    for (const p of ui.laneDraw.pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 0.34, 0, TAU); ctx.fill(); }
    // snap markers on the start/end roads once they're identifiable
    const s0 = ui.laneDraw.pts.length ? armForPoint(ui.laneDraw.pts[0]) : null;
    const s1 = ui.mouseW ? armForPoint(ui.mouseW) : null;
    for (const [m, tag] of [[s0, "start"], [s1, ""]]) {
      if (!m) continue;
      const A = APPS[m.arm];
      // same snap the finished lane gets (CENTRELINE distances, own side)
      const [px, py] = tag === "start"
        ? armQ(A, m.along, clamp(inLat(A, m.x, m.y), 0.35, A.inW - 0.4))
        : armQ(A, m.along, -clamp(outLat(A, m.x, m.y), Math.max(0.4, A.outW * 0.25), A.outW - 0.4));
      ctx.strokeStyle = "#4da3ff"; ctx.lineWidth = 0.18;
      ctx.beginPath(); ctx.arc(px, py, 0.8, 0, TAU); ctx.stroke();
    }
  }

  // markings per arm (skipped inside the junction disk)
  for (const A of APPS) {
    ctx.save();
    ctx.rotate(A.rad);
    // dashed centre line -- between the two carriageways, so it sits off the
    // arm axis when the in and out lanes are different widths (local y is
    // the negative of the arm's lateral coordinate)
    ctx.strokeStyle = "#c9b458"; ctx.lineWidth = 0.15; ctx.setLineDash([1.6, 1.6]);
    ctx.beginPath(); ctx.moveTo(J, -A.mid); ctx.lineTo(cfg.spawnDist, -A.mid); ctx.stroke();
    ctx.setLineDash([]);
    // edge lines
    ctx.strokeStyle = "#5a616c"; ctx.lineWidth = 0.18;
    ctx.beginPath();
    ctx.moveTo(J, -A.hw); ctx.lineTo(cfg.spawnDist, -A.hw);
    ctx.moveTo(J, A.hw); ctx.lineTo(cfg.spawnDist, A.hw);
    ctx.stroke();
    // pedestrian crossing: zebra stripes in the band between the box rim and
    // the stop line -- the band walkers are spawned on (see Ped.js)
    ctx.fillStyle = "rgba(232,232,232,.5)";
    for (let l = -A.hw + 0.3; l < A.hw - 0.3; l += 1.0) ctx.fillRect(J + 0.3, l, 1.0, 0.5);
    // stop line: STOP_BACK metres outside the rim, behind the crossing
    ctx.strokeStyle = "#e8e8e8"; ctx.lineWidth = 0.35;
    ctx.beginPath(); ctx.moveTo(J + STOP_BACK, -A.hw); ctx.lineTo(J + STOP_BACK, A.hw); ctx.stroke();
    ctx.restore();
  }

  // dimension indicators for the geometry parameters
  {
    const A0 = APPS[0];
    const dimS = cfg.spawnDist - Math.min(14, cfg.spawnDist * 0.2);   // stay on-road
    const [x1, y1] = armPt(A0.rad, dimS, -A0.hw);
    const [x2, y2] = armPt(A0.rad, dimS, A0.hw);
    dim(x1, y1, x2, y2, `road ${(A0.hw * 2).toFixed(1)} m` +
      (A0.inW === A0.outW ? "" : `  (in ${A0.inW.toFixed(1)} + out ${A0.outW.toFixed(1)})`), 2.4 * fK);
    dim(-J, J + 9, J, J + 9, `junction ${(J * 2).toFixed(1)} m`, 2.4 * fK);
  }

  // conflict heatmap: the grid is rasterized into an offscreen image (one
  // pixel per cell) and drawn scaled up with bilinear smoothing, so hot
  // spots read as precise, softly blended glows instead of blocky squares.
  // Additive glow, black-red-orange-yellow; drawn under the bikes.
  if (cfg.showHeat) {
    if (!heat.cv) {
      heat.cv = document.createElement("canvas");
      heat.cv.width = heat.n; heat.cv.height = heat.n;
      heat.ctx = heat.cv.getContext("2d");
      heat.img = heat.ctx.createImageData(heat.n, heat.n);
    }
    const d = heat.img.data;
    // normalize against the hottest cell ever (floor HEAT_MAX so one early
    // event doesn't instantly read as full red before a peak builds up)
    const hScale = Math.max(heat.peak, HEAT_MAX);
    for (let k = 0, p = 0; k < heat.cells.length; k++, p += 4) {
      const h = heat.cells[k];
      if (h < 0.03) { d[p + 3] = 0; continue; }
      const t = Math.min(1, h / hScale);
      d[p] = 255;
      d[p + 1] = 40 + 190 * t * t;
      d[p + 2] = 0;
      d[p + 3] = 255 * (0.12 + 0.55 * t);
    }
    heat.ctx.putImageData(heat.img, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(heat.cv, -heat.half, -heat.half, heat.half * 2, heat.half * 2);
    ctx.restore();
  }

  // routes (debug) -- suppressed while a rider is picked: their route shows
  // ONLY that bike's plan
  if (cfg.showPaths && !ui.selectedBike) {
    ctx.lineWidth = 0.1;
    for (const b of sim.bikes) {
      ctx.strokeStyle = b.color + "66";
      ctx.beginPath();
      ctx.moveTo(b.pts[0][0], b.pts[0][1]);
      for (const p of b.pts) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    }
  }

  // picked rider: its route ONLY -- the dense planned path pursuit follows,
  // the sparse waypoints, a ring around the rider, and a small info label.
  // Cleared when the rider despawns or Escape is pressed.
  if (ui.selectedBike) {
    if (!sim.bikes.includes(ui.selectedBike)) ui.selectedBike = null;
    else {
      const b = ui.selectedBike;
      ctx.strokeStyle = "#ffd24a";
      ctx.lineWidth = 0.14;
      ctx.beginPath();
      ctx.moveTo(b.path[0][0], b.path[0][1]);
      for (const p of b.path) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      ctx.fillStyle = "#ffd24a";
      for (const p of b.pts) { ctx.beginPath(); ctx.arc(p[0], p[1], 0.28, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.arc(b.x, b.y, 1.1, 0, TAU); ctx.stroke();
      ctx.font = (2.2 * fK) + "px Segoe UI";
      ctx.textAlign = "center";
      ctx.fillText("#" + b.id + "  " + Math.round(Math.max(b.speed, 0) * 3.6) + " km/h" +
        (b.slip ? "  slip" : "") +
        (b.wrongWay ? "  wrong way" : "") +
        // the route decision this rider is acting on: estimated seconds
        // via the box vs via the lane (distance + curvature + congestion)
        (b.est && isFinite(b.est.lane)
          ? `  box ${Math.round(b.est.main)}s · lane ${Math.round(b.est.lane)}s`
          : ""),
        b.x, b.y - 1.6 * fK);
    }
  }

  // pedestrians: small walkers with a visible step wobble; drawn under the
  // bikes so the riders (the sim's subject) read on top in a crowd.
  // Hidden in bikes-off mode so only the heatmap reads.
  if (cfg.showBikes) for (const p of sim.peds) {
    const wob = Math.sin(p.phase) * 0.07;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.heading);
    ctx.fillStyle = "#cfc9bd";
    ctx.strokeStyle = "rgba(0,0,0,.45)"; ctx.lineWidth = 0.06;
    ctx.beginPath(); ctx.ellipse(0, 0, 0.26, 0.19, 0, 0, TAU); ctx.fill(); ctx.stroke();
    // shoulders rocking with the walk cycle
    ctx.strokeStyle = "rgba(0,0,0,.35)"; ctx.lineWidth = 0.09;
    ctx.beginPath(); ctx.moveTo(0.06, -0.15 + wob); ctx.lineTo(0.06, 0.15 + wob); ctx.stroke();
    ctx.restore();
  }

  // bikes: two-point agents -- rear axle at (x,y), front axle one wheelbase
  // ahead; the front wheel visibly turns with the steering angle (gentled:
  // see barShown).
  // Bikes-off: vehicles invisible, the heatmap stands alone.
  if (cfg.showBikes) for (const b of sim.bikes) {
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.heading);
    const lean = b.lean || 0;
    // a wrong-way rider wears a halo: orange while riding the oncoming side,
    // red while actually held for oncoming traffic. Half-transparent so the
    // frame and the road under the rider still read through it; toggleable
    // like the other per-bike overlays.
    if (b.wrongWay && cfg.showWWMark) {
      ctx.fillStyle = b.wwHold ? "rgba(255,64,64,.5)" : "rgba(255,138,61,.5)";
      ctx.beginPath();
      ctx.arc(cfg.wheelbase / 2, 0, Math.max(cfg.bikeWid, 0.55) / 2 + 0.42, 0, TAU);
      ctx.fill();
    }
    // frame connecting the two points
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 0.24; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(cfg.wheelbase, 0); ctx.stroke();
    // body + rider, leaning: shifts toward the inside of the turn, plus a
    // subtle CADENCE SWAY -- the rider rocks a little with each pedal stroke
    // while rolling (draw-only: reads the speed and pedal traits, writes no
    // sim state). A standing queue goes still, which now reads as intentional
    // because every rolling rider visibly moves.
    const sway = Math.sin(TAU * b.cadF * sim.time + b.phW * 1.7) * 0.12 *
                 Math.min(1, Math.max(0, b.speed) / 1.2);
    ctx.save();
    ctx.translate(0, lean * 0.45 + sway);
    const sLen = cfg.bikeLen / 1.8;   // length scale: overhangs follow the wheelbase
    const w = cfg.bikeWid * Math.max(0.55, Math.cos(lean));
    ctx.fillStyle = b.color;
    ctx.strokeStyle = "rgba(0,0,0,.5)"; ctx.lineWidth = 0.07;
    roundedRect(-0.3 * sLen, -w / 2, cfg.wheelbase + 0.45 * sLen, w, w / 2);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = "rgba(0,0,0,.45)";
    ctx.beginPath(); ctx.arc(cfg.wheelbase / 2, lean * 0.6 + sway * 1.4, 0.17, 0, TAU); ctx.fill();
    ctx.restore();
    // wheels on the ground line; front one turned by the (gentled) bar
    ctx.fillStyle = "rgba(0,0,0,.6)";
    roundedRect(-0.34 * sLen, -0.15, 0.68 * sLen, 0.3, 0.15); ctx.fill();
    ctx.save();
    ctx.translate(cfg.wheelbase, 0);
    ctx.rotate(barShown(b));
    roundedRect(-0.34 * sLen, -0.15, 0.68 * sLen, 0.3, 0.15); ctx.fill();
    ctx.restore();
    ctx.restore();
  }

  // per-bike speed labels: a small km/h number beside each rider (toggle).
  // Drawn after the bikes so it reads on top, offset to the rider's left so
  // it doesn't cover the bike itself.
  if (cfg.showSpeeds && cfg.showBikes) {
    ctx.font = (2.2 * invZ) + "px Segoe UI";
    ctx.textAlign = "center";
    for (const b of sim.bikes) {
      const hx = Math.cos(b.heading), hy = Math.sin(b.heading);
      const px = b.x + hy * 1.3, py = b.y - hx * 1.3;   // left of the heading
      ctx.fillStyle = "rgba(255,255,255,.9)";
      ctx.fillText((b.speed * 3.6).toFixed(0), px, py);
    }
    ctx.textAlign = "left";
  }

  // per-bike turn markers: a small arrow beside each rider pointing at the
  // road the rider is bound for, colored by the movement fixed at spawn --
  // left / straight / right (toggle). The arrow is a COMPASS NEEDLE, not a
  // heading-relative: it aims at the world direction of the EXIT arm, so it
  // stays pinned on the destination while the bike itself sweeps through
  // the junction -- the needle visibly swings from "down my road" to "down
  // the exit road" as the rider turns. Drawn on the rider's RIGHT (speed
  // labels sit on the left), so both overlays can be on at once without
  // covering each other or the bike.
  if (cfg.showTurns && cfg.showBikes) {
    const mLen = 1.5 * invZ, mW = 0.24 * invZ;   // constant screen size
    for (const b of sim.bikes) {
      const ox = b.x - Math.sin(b.heading) * 1.35,
            oy = b.y + Math.cos(b.heading) * 1.35;
      ctx.save();
      ctx.translate(ox, oy);
      // world direction of the exit road: bikes leave along the arm's u
      // (center -> arm end), the same direction their exit leg runs on
      const E = APPS[b.exitJ];
      ctx.rotate(Math.atan2(E.u[1], E.u[0]));
      ctx.strokeStyle = ctx.fillStyle =
        b.turnKind === "L" ? "#f5c518" : b.turnKind === "R" ? "#d95926" : "#4da3ff";
      ctx.lineWidth = mW;
      ctx.beginPath();
      ctx.moveTo(-mLen * 0.7, 0);
      ctx.lineTo(mLen * 0.25, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(mLen * 0.7, 0);
      ctx.lineTo(mLen * 0.1, -mLen * 0.36);
      ctx.lineTo(mLen * 0.1, mLen * 0.36);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  // live numbers per arm: rendered as a DOM info box pinned to the canvas's
  // top right (refreshed ~6x/s). The old world-space labels scaled badly
  // with the entry length and cluttered the map; DOM text is constant-size
  // by construction. Numbers: configured demand, active bikes, waiting at
  // red, and the average speed of riders from this road NOT yet past the
  // stop line (past it they're no longer that road's approach traffic).
  const nowMs = performance.now();
  if (nowMs - armInfoLast > 150) {
    armInfoLast = nowMs;
    let html = "";
    // demand schedule status: which phase is running and how long is left
    if (cfg.demandOn && cfg.demandPhases.length) {
      const st = demandState();
      if (st.idx >= 0)
        html += `<div>Phase <b>${st.idx + 1}</b> · <b>${Math.ceil(st.left)}</b>s left · ` +
                `cycle ${fmtClock(st.total)}</div>`;
    }
    for (const A of APPS) {
      let active = 0, waiting = 0, vSum = 0, vN = 0, ww = 0;
      for (const b of sim.bikes) {
        if (b.from !== A.i) continue;
        active++;
        if (b.waitingRed) waiting++;
        if (b.wrongWay && !b.crossedLine) ww++;
        if (!b.crossedLine) { vSum += b.speed; vN++; }
      }
      html += `<div><span class="r" style="color:${A.color}">R${A.i + 1}</span>` +
        ` · ${effRate(A.i)}/min · <b>${active}</b> active · <b>${waiting}</b> waiting · ` +
        (vN ? `avg <b>${(vSum / vN * 3.6).toFixed(1)}</b> km/h` : `avg – km/h`) +
        (ww ? ` · <b>${ww}</b> wrong way` : "") + `</div>`;
    }
    armInfoEl.innerHTML = html;
  }

  // traffic lights: one signal per arm, on its right-hand corner
  for (const A of APPS) {
    const [px, py] = armPt(A.rad, J + 2.5, A.hw + 2);
    const st = light.stateFor(A.i);
    const col = st === "green" ? "#3ddc55" : st === "yellow" ? "#f5c518" : "#ff4040";
    ctx.beginPath(); ctx.arc(px, py, 0.9, 0, TAU);
    ctx.fillStyle = "#20242b"; ctx.fill();
    ctx.lineWidth = 0.45; ctx.strokeStyle = col; ctx.stroke();
    ctx.beginPath(); ctx.arc(px, py, 0.5, 0, TAU);
    // advisory mode: red is a yield suggestion, drawn hollow so the signal
    // reads "give way", not "stop"
    if (cfg.advisory && st === "red") {
      ctx.lineWidth = 0.28; ctx.strokeStyle = col; ctx.stroke();
    } else {
      ctx.fillStyle = col; ctx.fill();
    }
  }

  // scale bar (zoom-aware: snaps to a readable round distance)
  ctx.setTransform(view.pxRatio, 0, 0, view.pxRatio, 0, 0);
  ctx.fillStyle = "rgba(255,255,255,.55)";
  ctx.font = "12px Segoe UI";
  const targetPx = 90;
  const rawM = targetPx / (view.scale * cam.zoom);
  const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const barM = nice.find(v => v >= rawM) ?? 1000;
  const barPx = barM * view.scale * cam.zoom;
  ctx.fillRect(view.wpx - barPx - 18, view.hpx - 24, barPx, 3);
  ctx.fillText(barM + " m", view.wpx - barPx - 18, view.hpx - 30);
}

function roundedRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// dimension line with end ticks, arrowheads and a centered label (world units).
// fs = label font size in world px; all mark sizes track it.
function dim(x1, y1, x2, y2, label, fs = 2.4) {
  const k = fs / 2.4;
  const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L;      // along the line
  const nx = -uy, ny = ux;             // normal
  ctx.strokeStyle = "rgba(255,255,255,.8)";
  ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.lineWidth = 0.14 * k;
  ctx.beginPath();
  ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
  for (const [px, py] of [[x1, y1], [x2, y2]]) {   // end ticks
    ctx.moveTo(px - nx * 1.2 * k, py - ny * 1.2 * k);
    ctx.lineTo(px + nx * 1.2 * k, py + ny * 1.2 * k);
  }
  ctx.stroke();
  const arrow = (px, py, s) => {                   // arrowhead pointing outward
    ctx.beginPath();
    ctx.moveTo(px + ux * 1.6 * k * s, py + uy * 1.6 * k * s);
    ctx.lineTo(px - ux * 0.5 * k * s + nx * 0.5 * k, py - uy * 0.5 * k * s + ny * 0.5 * k);
    ctx.lineTo(px - ux * 0.5 * k * s - nx * 0.5 * k, py - uy * 0.5 * k * s - ny * 0.5 * k);
    ctx.closePath(); ctx.fill();
  };
  arrow(x1, y1, -1); arrow(x2, y2, 1);
  ctx.font = fs + "px Segoe UI";
  ctx.textAlign = "center";
  ctx.fillText(label, (x1 + x2) / 2 + nx * 2.0 * k, (y1 + y2) / 2 + ny * 2.0 * k);
  ctx.textAlign = "left";
}

// Published for other modules:
BS.draw = draw;
})(window.BikeSim = window.BikeSim || {});
