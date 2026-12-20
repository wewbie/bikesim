// Input binding helper -- js/ui/helpers.js
// bindNum(): number inputs, kept in a list so presets can refresh them all.
// Optional `xf` turns the input into a transformed slider: the element's own
// value is `enc(cfgValue)` and the config gets `dec(elementValue)`; `label`
// renders the read-out next to it.
(function (BS) {
"use strict";

// ---------------------------------------------------------------- UI wiring
const numBindings = [];   // {el, show, label}: number inputs, so presets can refresh them all
function bindNum(id, get, set, xf) {
  const el = document.getElementById(id);
  const show = () => xf ? xf.enc(get()) : get();
  numBindings.push({ el, show, get, label: xf ? xf.label : null });
  el.value = show();
  const apply = () => {
    let v = parseFloat(el.value);
    if (isNaN(v)) return;
    if (xf) v = xf.dec(v);
    else {
      if (el.min !== "" && v < +el.min) v = +el.min;
      if (el.max !== "" && v > +el.max) v = +el.max;
    }
    set(v);
  };
  el.addEventListener("input", () => { apply(); if (xf) xf.label(get()); });
  el.addEventListener("change", () => { apply(); el.value = show(); if (xf) xf.label(get()); });  // snap back if blank
  el.addEventListener("keydown", e => { if (e.key === "Enter") el.blur(); });
}
function refreshNumInputs() {
  for (const b of numBindings) { b.el.value = b.show(); if (b.label) b.label(b.get()); }
}

// Published for other modules:
BS.bindNum = bindNum; BS.refreshNumInputs = refreshNumInputs;
})(window.BikeSim = window.BikeSim || {});
