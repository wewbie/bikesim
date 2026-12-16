// Input binding helper -- js/ui/helpers.js
// bindNum(): number inputs, kept in a list so presets can refresh them all.
(function (BS) {
"use strict";

// ---------------------------------------------------------------- UI wiring
const numBindings = [];   // {el, get}: number inputs, so presets can refresh them all
function bindNum(id, get, set) {
  const el = document.getElementById(id);
  numBindings.push({ el, get });
  el.value = get();
  const apply = () => {
    let v = parseFloat(el.value);
    if (isNaN(v)) return;
    if (el.min !== "" && v < +el.min) v = +el.min;
    if (el.max !== "" && v > +el.max) v = +el.max;
    set(v);
  };
  el.addEventListener("input", apply);
  el.addEventListener("change", () => { apply(); el.value = get(); });  // snap back if blank
  el.addEventListener("keydown", e => { if (e.key === "Enter") el.blur(); });
}
function refreshNumInputs() { for (const b of numBindings) b.el.value = b.get(); }

// Published for other modules:
BS.bindNum = bindNum; BS.refreshNumInputs = refreshNumInputs;
})(window.BikeSim = window.BikeSim || {});
