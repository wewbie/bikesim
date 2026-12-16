// Guided feature tour -- js/tour/tour.js
// Activates ONLY when the page is opened with ?tour in the URL (tour.html
// redirects to index.html?tour=1). A plain index.html is completely unaffected.
//
// What it does: a 60-second scripted walkthrough of every feature in the
// control panel, starting from the saved scenario "6-55-3-real-3". It plays
// scene by scene and loops forever until the viewer leaves the tour (Exit
// button or reload without ?tour). Like the rest of the project:
// zero dependencies, no build step.
//
// Wayfinding (where the viewer should look at any moment) is carried by four
// things that all change together on every scene:
//   1. PANEL FOCUS -- the panel is turned in 3D toward the viewer, everything
//      not being talked about is dimmed, and the section(s) that are become a
//      card that lifts off the panel, numbered like the caption.
//   2. LEADER -- a line runs from the caption's step number to that card, so
//      the caption and the controls it describes are visibly one thing.
//   3. MAP CALLOUTS -- the feature narrated is pinned on the map (road labels,
//      the wrong-way rider, the live signal state, the conflict hotspot), and
//      the camera follows it when it moves.
//   4. MAP STAGE -- the map lies back in 3D like a table and swings on every
//      scene change, which marks "new scene" without any text.
//
// Sizing is for video: the caption scales with the window height (vh) and the
// control panel is zoomed by the same rule (see fit()), so every piece of
// text keeps the same share of the frame at 720p, 1080p or 4K.
(function (BS) {
"use strict";
if (!/[?&]tour/.test(location.search)) return;

// Read from other modules (loaded before this file -- see index.html):
const {
  cfg, cam, view,   // js/core/config.js,
  sim, ui,   // js/core/state.js,
  applySnapshot,   // js/app/presets.js,
  syncLightsBtn,   // js/ui/controls.js,
  refreshNumInputs,   // js/ui/helpers.js,
  resize,   // js/render/canvas.js,
  clamp,   // js/core/util.js,
  APPS,   // js/geometry/approaches.js,
  light,   // js/signals/light.js,
  heat,   // js/sim/heat.js,
  demandState, effRate,   // js/sim/spawner.js,
} = BS;
if (!applySnapshot) return;

// ---------------------------------------------------------------- scenario
// The preset this tour presents (saved preset "6-55-3-real-3", verbatim --
// same content as tools/laneab/preset-6-55-3-real-3.json).
const PRESET = {
  name: "6-55-3-real-3",
  cfg: {
    roadAngles: [0, 90, 180],
    roadInW: [3.4, 4, 3.4],
    roadOutW: [3.4, 4, 3.4],
    roadHalfWidths: [3.4, 4, 3.4],
    roadRates: [39, 144, 65],
    demandOn: true,
    demandPhases: [
      { dur: 240, rates: [39, 20, 65] },
      { dur: 360, rates: [39, 144, 35] },
      { dur: 120, rates: [39, 144, 65] },
      { dur: 120, rates: [20, 60, 30] },
      { dur: 20, rates: [3, 6, 6] },
    ],
    roadPhase: [0, 1, 0],
    phases: [{ green: 18 }, { green: 18 }],
    turnPct: [[0, 30, 70], [30, 0, 70], [30, 70, 0]],
    slipUsagePct: 100,
    wrongWayPct: 30,
    wwQueue: 5,
    slipLanes: [],
    junctionHalf: 6,
    spawnDist: 55,
    cruiseKmh: 16,
    bikeLen: 2,
    bikeWid: 0.3,
    safeGap: 1.5,
    straightenPct: 100,
    strictRoutes: true,
    discipline: 90,
    pedRate: 0,
    sharedSpace: false,
    lightsOn: false,
    yellowT: 3,
    clearT: 1,
    actuated: true,
    advisory: false,
  },
};

// ---------------------------------------------------------------- helpers
const $ = id => document.getElementById(id);
const root = document.documentElement, panel = $("panel"), wrap = $("canvasWrap");

// toggle-button sync: set the cfg flag AND the button's "on" class in one go
function setBtn(btnId, prop, on) {
  cfg[prop] = on;
  const b = $(btnId);
  if (b) b.classList.toggle("on", on);
}
function setLights(on) { cfg.lightsOn = on; syncLightsBtn(); }
function setNum(prop, v) { cfg[prop] = v; refreshNumInputs(); }

// <details> groups (roads, demand phases): leave only `keep` open
function openOnly(box, keep) { for (const o of box.children) o.open = o === keep; }

// world point `along` metres out road `k` (lateral 0 = the road axis)
function onArm(k, along) {
  const A = APPS[k];
  return A ? [A.u[0] * along, A.u[1] * along] : [0, 0];
}

// ---------------------------------------------------------------- overlay UI
// Everything below only exists in tour mode (html.tourOn), so a plain
// index.html is untouched. Caption sizes are in em off its own font-size,
// which tracks the window height -- see fit().
const style = document.createElement("style");
style.textContent = `
html.tourOn {
  --tourZ: 1;
  --tourYaw: 12deg;    /* panel: turned toward the viewer about its map-side edge */
  --tourTilt: 18deg;   /* map: laid back like a table (driven every frame) */
  --tourP: 2400px;     /* map perspective distance (set by fit()) */
  --tourPB: 3200px;    /* panel perspective distance (set by fit()) */
}
/* ---- 1. panel focus: a slab turned in 3D; non-topic sections fade back,
   the topic lifts off as a numbered card */
html.tourOn body {
  perspective: var(--tourPB);
  perspective-origin: calc(180px * var(--tourZ)) 50%;
}
html.tourOn #panel {
  zoom: var(--tourZ); height: 100%;
  scrollbar-width: none;
  transform: rotateY(var(--tourYaw)) scale(.976);   /* shrink: the near edge must stay on screen */
  transform-origin: 100% 50%;
  perspective: 1500px;                             /* depth for the cards below */
  background: linear-gradient(90deg, #1d242e, #171c24 70%);
  box-shadow: -12px 0 34px rgba(0, 0, 0, .55);
}
html.tourOn #panel::-webkit-scrollbar { display: none; }
html.tourOn #panel > :not(.tourSec) { opacity: .45; }
/* the panel at its design height (830 px) is 13.5 px text -- unreadable once a
   recording is scaled down, so zoom the whole column instead of restyling it.
   (zoom scales px lengths only, so height:100% still fills the window) */
html.tourOn #panel .tourSec {
  position: relative; z-index: 0;
  margin: 0 -10px; padding: 0 10px 8px;
  border-radius: 10px;
  opacity: .3;
  transform: translateZ(0);
  transition: opacity .45s, transform .75s cubic-bezier(.2, .85, .25, 1),
              background-color .45s, box-shadow .45s;
}
html.tourOn #panel .tourSec.on {
  opacity: 1; z-index: 2;
  /* lift off the panel, and turn back by the panel's yaw so the card faces
     the viewer while the panel around it recedes */
  transform: translateZ(34px) rotateY(calc(var(--tourYaw) * -1));
  background: rgba(77, 163, 255, .10);
  box-shadow: 0 0 0 1.5px rgba(77, 163, 255, .8), 0 10px 30px rgba(0, 0, 0, .55);
}
/* step number on the first topic card: the same number the caption shows */
html.tourOn #panel .tourSec.lead::before {
  content: attr(data-step);
  position: absolute; right: -4px; top: -11px; z-index: 3;
  min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px;
  background: var(--accent); color: #0b1522; text-align: center;
  font-weight: 800; font-size: 13px; line-height: 22px;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 3px #10141a, 0 0 14px rgba(77, 163, 255, .8);
}
/* the list row that is running RIGHT NOW (active demand / signal phase) */
html.tourOn .tourNow {
  background: rgba(77, 163, 255, .16); border-radius: 6px;
  box-shadow: inset 3px 0 0 var(--accent);
}
html.tourOn #armInfo { font-size: calc(12.5px * var(--tourZ)); }

/* ---- 4. map stage: the map lies back in 3D */
html.tourOn #canvasWrap { perspective: var(--tourP); perspective-origin: 50% 38%; }
html.tourOn #cv {
  transform: rotateX(var(--tourTilt));
  box-shadow: 0 0 0 1px rgba(77, 163, 255, .22), 0 30px 80px rgba(0, 0, 0, .6);
}

/* ---- 3. map callouts: same plane as the map, each one stood upright */
#tourMarks {
  position: absolute; inset: 0; pointer-events: none;
  transform: rotateX(var(--tourTilt));
}
.tourMark {
  position: absolute; left: 0; top: 0;
  transform-origin: 0 0;
  font-size: clamp(13px, 1.75vh, 30px);
  color: #4da3ff;      /* overridden per callout */
}
.tourMark .ring {
  position: absolute; left: -.42em; top: -.42em; width: .84em; height: .84em;
  border-radius: 50%; border: .13em solid currentColor; background: #fff;
  box-shadow: 0 0 0 .16em rgba(0, 0, 0, .35);
}
.tourMark::before {   /* pulse around the pin */
  content: ""; position: absolute; left: -1.1em; top: -1.1em; width: 2.2em; height: 2.2em;
  border-radius: 50%; border: .1em solid currentColor;
  animation: tourPulse 1.7s ease-out infinite;
}
.tourMark .stem {
  position: absolute; left: -.06em; bottom: .3em; width: .12em; height: .9em;
  border-radius: 1em; background: currentColor;
}
.tourMark .tag {
  position: absolute; left: 0; bottom: 1.2em;
  white-space: nowrap; padding: .28em .7em; border-radius: .5em;
  background: rgba(13, 19, 28, .94); border: .1em solid currentColor; color: #fff;
  font-weight: 600; line-height: 1.25; letter-spacing: .01em;
  box-shadow: 0 .2em .6em rgba(0, 0, 0, .5);
}
@keyframes tourPulse {
  from { transform: scale(.35); opacity: .95; }
  to   { transform: scale(1);   opacity: 0; }
}

/* ---- caption + leader */
#tourBox {
  position: absolute; left: 50%; bottom: 2.4vh; transform: translateX(-50%);
  transform-origin: 50% 100%;
  width: min(44em, calc(100% - 3em));
  font-size: clamp(17px, 2.3vh, 40px);
  background: linear-gradient(180deg, rgba(20, 28, 40, .96), rgba(13, 19, 28, .96));
  border: 1px solid rgba(77, 163, 255, .38); border-left: .3em solid var(--accent);
  border-radius: .7em; padding: .8em 1.2em .9em 1em;
  z-index: 10;
  box-shadow: 0 .6em 2.2em rgba(0, 0, 0, .6);
}
#tourBox.tourIn { animation: tourFlip .55s cubic-bezier(.2, .85, .3, 1.04) both; }
/* the caption swings up from the map plane: it reads as standing on the stage */
@keyframes tourFlip {
  from { transform: translateX(-50%) perspective(40em) rotateX(62deg); opacity: 0; }
  to   { transform: translateX(-50%) perspective(40em) rotateX(0deg);  opacity: 1; }
}
#tourHead { display: flex; align-items: center; gap: .7em; }
#tourStep {
  flex: none; display: flex; align-items: baseline; gap: .1em;
  padding: .1em .5em .16em; border-radius: .4em;
  background: linear-gradient(180deg, #86c0ff, #3f93ea); color: #0b1522;
  box-shadow: inset 0 -.14em 0 rgba(0, 0, 0, .22), 0 .18em .5em rgba(0, 0, 0, .5);
}
#tourStep b { font-size: 1.55em; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
#tourStep i { font-style: normal; font-weight: 700; font-size: .8em; opacity: .75; }
#tourTitle { color: #fff; font-weight: 700; font-size: 1.32em; line-height: 1.2; }
#tourText { color: var(--text); font-size: 1em; line-height: 1.45; margin-top: .45em; }
#tourText b { color: #fff; font-weight: 700; }
#tourBarWrap { display: flex; gap: .3em; margin-top: .8em; }
#tourBarWrap i { flex: 1; height: .28em; border-radius: 99px; background: #2a3441; overflow: hidden; }
#tourBarWrap b { display: block; height: 100%; width: 0; background: var(--accent); }
#tourLink {
  position: fixed; left: 0; top: 0; width: 100%; height: 100%;
  pointer-events: none; z-index: 30; overflow: visible;
  transition: opacity .3s;
}
#tourLinkP {
  fill: none; stroke: var(--accent); stroke-width: 2; stroke-linecap: round;
  filter: drop-shadow(0 0 4px rgba(77, 163, 255, .9));
}
#tourDot {
  fill: var(--accent); transform-box: fill-box; transform-origin: center;
  animation: tourBeat 1.1s ease-in-out infinite alternate;
}
@keyframes tourBeat { from { transform: scale(.7); } to { transform: scale(1.5); } }
`;
document.head.appendChild(style);

// ---- panel sections: wrap each "h2 ... up to the next h2" run in one box, so a
// whole section can be dimmed / lifted as a unit. Done once, at tour start:
// the rows editors rebuild INSIDE these boxes, so nothing below depends on it.
const SECS = [];
for (const h2 of panel.querySelectorAll(":scope > h2")) {
  const w = document.createElement("div");
  w.className = "tourSec";
  h2.before(w);
  w.appendChild(h2);
  for (let n = w.nextElementSibling; n && n.tagName !== "H2"; n = w.nextElementSibling) w.appendChild(n);
  SECS.push(w);
}

// panel spotlight: lift the sections this scene talks about, fade all others.
// Returns the first one (the numbered card the leader line runs to).
let leadSec = null;
function spot(names) {
  leadSec = null;
  for (const w of SECS) w.classList.remove("on", "lead");
  for (const nm of names || []) {
    const w = SECS.find(w => w.firstElementChild.tagName === "H2" && w.firstElementChild.textContent.trim().startsWith(nm));
    if (!w) continue;
    w.classList.add("on");
    if (!leadSec) leadSec = w;
  }
  if (leadSec) {
    leadSec.classList.add("lead");
    leadSec.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

// the list row that is running right now (active demand / signal phase)
let nowEl = null;
function setNow(box, idx) {
  const t = box && idx >= 0 ? box.children[idx] : null;
  if (t === nowEl) return;
  if (nowEl) nowEl.classList.remove("tourNow");
  nowEl = t;
  if (nowEl) nowEl.classList.add("tourNow");
}

// ---- caption
const box = document.createElement("div");
box.id = "tourBox";
box.innerHTML = `
  <div id="tourHead"><span id="tourStep"><b id="tourNum"></b><i id="tourOf"></i></span><span id="tourTitle"></span></div>
  <div id="tourText"></div>
  <div id="tourBarWrap"></div>`;
wrap.appendChild(box);

// ---- map callout layer
const marks = document.createElement("div");
marks.id = "tourMarks";
wrap.appendChild(marks);

// ---- leader line (full-window SVG; nothing in it takes input)
const NS = "http://www.w3.org/2000/svg";
const link = document.createElementNS(NS, "svg"); link.id = "tourLink";
const linkP = document.createElementNS(NS, "path"); linkP.id = "tourLinkP";
const linkDot = document.createElementNS(NS, "circle"); linkDot.id = "tourDot";
linkDot.setAttribute("r", "4");
link.appendChild(linkP); link.appendChild(linkDot);
document.body.appendChild(link);

// Panel zoom: 1.0 at the 830 px window height the panel was designed for, and
// growing with taller windows so its text keeps its share of the frame. The
// caption needs no JS -- its font-size is in vh. The two 3D perspective
// distances scale with the window too, so the depth reads the same at any
// resolution.
function fit() {
  const z = Math.min(1.8, Math.max(1, window.innerHeight / 830));
  root.style.setProperty("--tourZ", z.toFixed(3));
  root.style.setProperty("--tourP", Math.round(window.innerHeight * 2.4) + "px");
  root.style.setProperty("--tourPB", Math.round(360 * z * 9) + "px");
  resize();   // the wider panel leaves the map canvas narrower
}
root.classList.add("tourOn");
fit();
window.addEventListener("resize", fit);

// the global hotkeys (space, l/r/h/b/s/t/w) would fight the script -- swallow
// them for the duration of the tour (typing in panel inputs still works)
window.addEventListener("keydown", e => {
  if (e.target instanceof HTMLInputElement) return;
  if ([" ", "l", "r", "h", "b", "s", "t", "w", "Escape"].includes(e.key)) {
    e.stopPropagation(); e.preventDefault();
  }
}, true);

// ---------------------------------------------------------------- map callouts
// A callout = { x, y (world m), t (label), c (color) }. Labels may be recomputed
// every frame (live rates, signal state); text is only written back when it
// changes. Elements are pooled, and one that falls off the map or behind the
// caption is hidden rather than left floating over the panel.
const markEls = [];
function drawMarks(list) {
  const phi = +curPhi * Math.PI / 180;
  const up = 1 / Math.cos(phi);               // stand upright on the tilted map
  const s = view.scale * cam.zoom, W = view.wpx, H = view.hpx;
  const capTop = box.offsetTop - 14;          // the caption owns everything below
  while (markEls.length < list.length) {
    const el = document.createElement("div");
    el.className = "tourMark";
    el.innerHTML = '<span class="ring"></span><span class="stem"></span><span class="tag"></span>';
    marks.appendChild(el);
    markEls.push({ el, tag: el.lastElementChild, t: "", tw: 0 });
  }
  markEls.forEach((m, i) => {
    const d = list[i];
    if (!d) { m.el.style.visibility = "hidden"; m.t = ""; return; }
    const sx = W / 2 + cam.x + d.x * s, sy = H / 2 + cam.y + d.y * s;
    if (sx < 30 || sx > W - 30 || sy < 34 || sy > capTop) {
      m.el.style.visibility = "hidden"; m.t = "";
      return;
    }
    m.el.style.visibility = "visible";
    if (m.t !== d.t) { m.t = d.t; m.tag.textContent = d.t; m.tw = m.tag.offsetWidth; }
    // keep the whole label on the map: slide it along its stem
    // (24 px, not 10: the near edge of the tilted map is drawn slightly larger)
    const over = sx - m.tw / 2 < 24 ? 24 - (sx - m.tw / 2) : sx + m.tw / 2 > W - 24 ? W - 24 - (sx + m.tw / 2) : 0;
    m.tag.style.left = over + "px";
    m.el.style.color = d.c || "#4da3ff";
    m.el.style.transform = `translate(${sx.toFixed(1)}px,${sy.toFixed(1)}px) scaleY(${up.toFixed(4)})`;
  });
}

// camera glide target (screen-space pan offsets, zoom factor) -- the driver
// loop below eases cam toward it every frame
let tz = 1, tx = 0, ty = 0, liftY = 0;   // liftY = ty as set at scene start
function camTarget(z, x = 0, y = 0) { tz = z; tx = x; ty = y; }

// keep a moving subject comfortably in frame: the glide target is re-derived
// from it every frame, so the eased camera trails it instead of jumping
function follow(wx, wy) {
  const s = view.scale * cam.zoom;
  tx = clamp(0.1 * view.wpx - wx * s, -0.26 * view.wpx, 0.26 * view.wpx);
  ty = clamp(liftY - wy * s, liftY - 0.2 * view.hpx, liftY + 0.1 * view.hpx);
}

// ---------------------------------------------------------------- scenes
// One scene = a caption + panel spotlight + map callouts + setup on entry,
// each 7.5 s (8 scenes = the 60-second loop). Everything the panel offers is
// covered: presets, junction geometry, roads, demand schedule, turn shares,
// slip lanes, pedestrians, bike footprint, rider behavior, wrong-way riding,
// traffic lights, signal phases, run controls, overlays, monitoring, stats.
const roadRows = $("roadRows"), demandRows = $("demandRows"), phaseRows = $("phaseRows");
let wwB = null, selAcc = 0, hotAcc = 0, hotSpot = null;

// the wrong-way rider scene 4 follows: keep the same one while it lasts, so
// the callout does not jump between riders
function wwRider() {
  if (wwB && wwB.wrongWay && sim.bikes.includes(wwB)) return wwB;
  wwB = sim.bikes.find(b => b.wrongWay && b.wwHold) || sim.bikes.find(b => b.wrongWay) || null;
  return wwB;
}
// pick a rider near the junction (one the zoomed-in map can actually show)
function pickNear() {
  const near = sim.bikes.filter(b => Math.hypot(b.x, b.y) < 15);
  ui.selectedBike = near.length ? near[Math.floor(Math.random() * near.length)] : null;
}

const SCENES = [
  {
    dur: 7.5, tilt: 22,
    title: "场景预设",
    h2: ["Scenario presets"],
    body: "一个场景的全部内容——道路几何、车流需求、转向比例、辅道、信号灯、骑行者行为——都可以保存为浏览器预设。已加载 <b>“6-55-3-real-3”</b>：一个三岔路口，按时间表分配车流。地图上的三块路牌对应面板里的 R1 / R2 / R3。",
    enter() {
      applySnapshot(PRESET.cfg);
      $("presetName").value = PRESET.name;
      cfg.simSpeed = 1.5;
      if (cfg.paused) $("pauseBtn").click();
      setBtn("pathsBtn", "showPaths", false);
      setBtn("heatBtn", "showHeat", false);
      setBtn("speedBtn", "showSpeeds", false);
      setBtn("turnsBtn", "showTurns", false);
      setBtn("wwBtn", "showWWMark", true);
      setBtn("bikesBtn", "showBikes", true);
      setLights(false);
      ui.selectedBike = null;
      wwB = null;
      $("clearedBox").open = false;
      $("rateBox").open = false;
      openOnly(roadRows, null);
      openOnly(demandRows, null);
      camTarget(1);
    },
    marks() {
      const d = cfg.spawnDist * 0.5;
      return APPS.map(A => ({ x: A.u[0] * d, y: A.u[1] * d, t: `Road ${A.i + 1} · ${Math.round(effRate(A.i))}/min`, c: A.color }));
    },
  },
  {
    dur: 7.5, tilt: 15,
    title: "路口与道路几何",
    h2: ["Junction", "Roads: angle & demand"],
    body: "道路数量与角度不限。每个进口道可单独设置<b>路口半宽</b>、<b>引道长度</b>和<b>进 / 出口车道宽度</b>——每次修改都会实时重建地图和正在运行的模拟。",
    enter() {
      openOnly(roadRows, roadRows.children[0]);   // Road 1's numbers on show
      camTarget(2);
    },
    marks() {
      const J = cfg.junctionHalf, A = APPS[0];
      return [
        { x: 0, y: 0, t: `路口 · 半宽 ${J} m`, c: "#4da3ff" },
        A ? { x: A.u[0] * (J + 9), y: A.u[1] * (J + 9), t: `Road 1 · 进口 ${A.inW} m + 出口 ${A.outW} m`, c: A.color } : null,
      ];
    },
  },
  {
    dur: 7.5, tilt: 20,
    title: "车流需求时间表",
    h2: ["Demand schedule"],
    body: "循环时间表取代静态需求：先平缓，随后 <b>第 2 条路激增到 144 辆/分</b>，接着全路口高峰，最后回落。重置会让时间表从头开始；面板会高亮当前阶段。",
    enter() {
      // Every pass of the tour restarts the scenario, and the 60-second loop
      // never runs long enough to reach the surge this scene narrates (it
      // starts 240 s in). The schedule is derived from sim.time, so wind the
      // clock to just before it and the surge arrives on cue. The chart series
      // is restarted at the same moment: a gap would read as "nothing cleared
      // for three minutes", which never happened.
      sim.time = PRESET.cfg.demandPhases[0].dur - 8;
      sim.clearedHist = [{ t: sim.time, n: sim.cleared }];
      sim.lastClearedSample = sim.time;
      openOnly(demandRows, demandRows.children[1]);
      setNum("simSpeed", 4);
      camTarget(1.6);
    },
    tick() {
      const st = demandState();
      setNow(demandRows, st.idx);
    },
    marks() {
      const r = Math.round(effRate(1)), p = onArm(1, cfg.junctionHalf + 8);
      return [{ x: p[0], y: p[1], t: `Road 2 · ${r}/min${r >= 100 ? "  ▲ 激增" : "  · 平峰"}`, c: r >= 100 ? "#ffb347" : "#8fd0ff" }];
    },
  },
  {
    dur: 7.5, tilt: 10,
    title: "骑行行为与逆行",
    h2: ["Rider behavior"],
    body: "巡航速度、安全间距与守规率（此处 90%：按计划路线骑行）。前方排队超过 <b>5 辆</b>时，<b>30%</b> 的骑行者会借对向车道超车——橙色光环 = 正在逆行，红色 = 因对向来车被拦停。",
    enter() { setNum("simSpeed", 2); camTarget(2.5); wwB = null; },
    tick() {
      const b = wwRider();
      if (b) { follow(b.x, b.y); return; }
      // nobody on the wrong side right now: show the longest queue instead
      const q = APPS.map(() => 0);
      for (const o of sim.bikes) if (!o.crossedLine && q[o.from] !== undefined) q[o.from]++;
      const k = q.indexOf(Math.max(...q));
      const p = onArm(k, cfg.junctionHalf + 5);
      follow(p[0], p[1]);
    },
    marks() {
      const b = wwRider();
      if (b) return [{ x: b.x, y: b.y, t: b.wwHold ? "逆行 · 被对向来车拦停" : "逆行 · 借对向车道超车", c: b.wwHold ? "#ff4040" : "#ff8a3d" }];
      const q = APPS.map(() => 0);
      for (const o of sim.bikes) if (!o.crossedLine && q[o.from] !== undefined) q[o.from]++;
      const k = q.indexOf(Math.max(...q));
      const p = onArm(k, cfg.junctionHalf + 5);
      return [{ x: p[0], y: p[1], t: `Road ${k + 1} 排队 ${q[k]} 辆 · 满 5 辆触发逆行`, c: "#ffb347" }];
    },
  },
  {
    dur: 7.5, tilt: 10,
    title: "叠加层与查看",
    h2: ["Simulation"],
    body: "转向箭头显示每辆车的意图出口，左转 / 直行 / 右转各有一色；Routes 描出规划路径——<b>点选任意骑行者</b>，地图上就只剩他的路线。速度着色、暂停、重置与缩放都在同一行。",
    enter() {
      setBtn("turnsBtn", "showTurns", true);
      setBtn("pathsBtn", "showPaths", true);
      setNum("simSpeed", 1.5);
      camTarget(2.2);
      selAcc = 0;
      ui.selectedBike = null;
      pickNear();
    },
    tick(p, dt) {
      if (!ui.selectedBike) pickNear();
      selAcc += dt;
      if (selAcc > 2.2) { selAcc = 0; pickNear(); }   // a different rider every few seconds
      const b = ui.selectedBike;
      if (b) follow(b.x, b.y);
    },
    marks() {
      const b = ui.selectedBike;
      return b ? [{ x: b.x, y: b.y, t: `选中 #${b.id} · 只显示他的路线`, c: "#ffd24a" }] : [];
    },
  },
  {
    dur: 7.5, tilt: 16,
    title: "交通信号",
    h2: ["Traffic light", "Signal phases"],
    body: "绿灯、黄灯、全红清空，然后切换下一相位——每条道路分配到一个相位。感应控制会在该相位道路仍有需求时<b>延长绿灯</b>（最多 2 倍）；建议模式把信号降级为优先通行提示。",
    enter() {
      ui.selectedBike = null;
      setBtn("pathsBtn", "showPaths", false);
      setBtn("turnsBtn", "showTurns", false);
      setLights(true);
      setNum("simSpeed", 2.5);
      camTarget(1.6);
      openOnly(roadRows, null);
    },
    tick() { setNow(phaseRows, light.idx); },
    marks() {
      if (!cfg.lightsOn) return [];
      const J = cfg.junctionHalf, sub = light.sub;
      const name = { green: "绿", yellow: "黄", red: "红" };
      const col = { green: "#3ddc55", yellow: "#f5c518", red: "#ff4040" };
      const head = sub === "green" ? `绿灯 · 相位 ${light.idx + 1}` : sub === "yellow" ? "黄灯 · 准备清空" : "全红 · 清空路口";
      const list = [{ x: 0, y: -(J + 4), t: head, c: sub === "green" ? "#3ddc55" : sub === "yellow" ? "#f5c518" : "#ff4040" }];
      for (const A of APPS) {
        const st = light.stateFor(A.i), p = onArm(A.i, J + 4);
        list.push({ x: p[0], y: p[1], t: `R${A.i + 1} ${name[st]}`, c: col[st] });
      }
      return list;
    },
  },
  {
    dur: 7.5, tilt: 20,
    title: "行人与冲突热力",
    h2: ["Pedestrians"],
    body: "行人按设定速率过街，物理上让行于骑行者；共享空间模式下信号灯关闭，行人可在整个路口自由穿行。热力图累积每一次贴近经过和接触——<b>红色就是冲突扎堆的地方</b>。",
    enter() {
      setNum("pedRate", 30);
      setBtn("heatBtn", "showHeat", true);
      setNum("simSpeed", 2);
      camTarget(1.9);
      hotAcc = 0; hotSpot = null;
    },
    tick(p, dt) {
      // hottest cell of the (cumulative) heat grid, re-read a few times a second
      hotAcc += dt;
      if (hotAcc > 0.25 || !hotSpot) {
        hotAcc = 0;
        let bi = -1, bv = 0;
        const c = heat.cells;
        if (c) for (let k = 0; k < c.length; k++) if (c[k] > bv) { bv = c[k]; bi = k; }
        hotSpot = bi < 0 ? null : {
          x: -heat.half + ((bi % heat.n) + 0.5) * (2 * heat.half / heat.n),
          y: -heat.half + (Math.floor(bi / heat.n) + 0.5) * (2 * heat.half / heat.n),
          v: bv,
        };
      }
      if (hotSpot) follow(hotSpot.x, hotSpot.y);
    },
    marks() {
      return hotSpot ? [{ x: hotSpot.x, y: hotSpot.y, t: "冲突热点 · 这里最红", c: "#ff5a3c" }] : [];
    },
  },
  {
    dur: 7.5, tilt: 24,
    title: "监测与实时编辑",
    h2: ["Monitoring"],
    body: "图表记录累计通过数和通过率随时间的变化；计数器统计在场骑行者、红灯等待、行人和逆行接触数。左侧每个数字都在<b>实时修改运行中的模拟</b>——任何状态都可以存为预设。",
    enter() {
      setNum("simSpeed", 2);
      camTarget(1);
      $("clearedBox").open = true;
      $("rateBox").open = true;
    },
  },
];

// ---------------------------------------------------------------- driver
const tourNum = $("tourNum"), tourOf = $("tourOf"), tourTitle = $("tourTitle"), tourText = $("tourText");
tourOf.textContent = "/ " + SCENES.length;
const zoomVal = $("zoomVal");
// one progress segment per scene; the current one fills as the scene plays
const segs = SCENES.map(() => {
  const seg = document.createElement("i"), fill = document.createElement("b");
  seg.appendChild(fill);
  $("tourBarWrap").appendChild(seg);
  return fill;
});
let si = 0, sceneStart = 0, lastNow = performance.now();
let tilt = SCENES[0].tilt, curPhi = 0;   // resting tilt (deg) and the value actually shown

function startScene(i) {
  si = i;
  sceneStart = performance.now();
  const s = SCENES[i];
  setNow(null, -1);
  s.enter();
  spot(s.h2);
  if (leadSec) leadSec.dataset.step = i + 1;
  tourNum.textContent = i + 1;
  tourTitle.textContent = s.title;
  tourText.innerHTML = s.body;
  // replay the caption swing (remove + reflow + add restarts the animation)
  box.classList.remove("tourIn");
  void box.offsetWidth;
  box.classList.add("tourIn");
  segs.forEach((b, k) => { b.style.width = k < i ? "100%" : "0"; });
  // Lift the map so the junction sits in the middle of the area left above
  // the caption instead of partly behind it.
  liftY = ty = -Math.round((box.offsetHeight + parseFloat(getComputedStyle(box).bottom)) / 2);
}

// leader line: caption step number -> numbered panel card. `p` (0..1) is how
// far it has drawn on; the card is re-measured every frame because it is
// mid-flight (lifting off the panel) while the line grows.
function leader(p) {
  link.style.opacity = leadSec ? 1 : 0;
  if (!leadSec) return;
  const b = document.getElementById("tourStep").getBoundingClientRect();
  const r = leadSec.getBoundingClientRect(), pr = panel.getBoundingClientRect();
  const sx = b.left - 6, sy = b.top + b.height / 2;
  const ex = Math.min(r.right + 5, pr.right + 8), ey = clamp(r.top + 1, pr.top + 18, pr.bottom - 18);
  const dx = Math.max(40, sx - ex);
  linkP.setAttribute("d", `M${sx.toFixed(1)} ${sy.toFixed(1)}` +
    `C${(sx - dx * 0.55).toFixed(1)} ${sy.toFixed(1)} ${(ex + dx * 0.45).toFixed(1)} ${ey.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
  const L = linkP.getTotalLength();
  linkP.style.strokeDasharray = L.toFixed(0);
  linkP.style.strokeDashoffset = (L * (1 - p)).toFixed(1);
  linkDot.setAttribute("cx", ex.toFixed(1));
  linkDot.setAttribute("cy", ey.toFixed(1));
}

function loop(now) {
  const dt = Math.min((now - lastNow) / 1000, 0.1);
  lastNow = now;
  let s = SCENES[si], el = (now - sceneStart) / 1000;
  if (el >= s.dur) { startScene((si + 1) % SCENES.length); s = SCENES[si]; el = 0; }
  if (s.tick) s.tick(el / s.dur, dt);
  // ease the camera toward this scene's target
  const k = 1 - Math.pow(0.05, dt);
  cam.zoom += (tz - cam.zoom) * k;
  cam.x += (tx - cam.x) * k;
  cam.y += (ty - cam.y) * k;
  if (zoomVal) zoomVal.textContent = Math.round(cam.zoom * 100) + "%";
  segs[si].style.width = (100 * el / s.dur) + "%";
  // map tilt: settle toward this scene's resting angle, with one swing at
  // the start of every scene (the "new scene" cue)
  tilt += ((s.tilt ?? 18) - tilt) * k;
  const u = Math.min(1, el / 1.4);
  const phi = tilt + 22 * Math.sin(Math.PI * u) ** 2;
  if (Math.abs(phi - curPhi) > 0.02) {
    curPhi = phi;
    root.style.setProperty("--tourTilt", phi.toFixed(2) + "deg");
  }
  drawMarks(s.marks ? s.marks() : []);
  leader(Math.min(1, el / 0.7));
  requestAnimationFrame(loop);
}

startScene(0);
requestAnimationFrame(loop);
})(window.BikeSim = window.BikeSim || {});
