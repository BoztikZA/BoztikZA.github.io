// Photo Check-Up maths and privacy guarantees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../../../js/photo-check-core.js");
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log("  ok ", name); };

/** Builds RGBA pixels from a function of the pixel index. */
const image = (fn, w = 100, h = 100) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set([...fn(i, w), 255], i * 4);
  return d;
};
const ramp = (lo, hi) => (i, w) => lo + (hi - lo) * ((i % w) - 5) / (w - 11);

test("print sizes: a 3000×2000 photo against 10×15 cm and A2", () => {
  const rows = core.printSizes(3000, 2000);
  assert.equal(rows[0].rating, "excellent");
  assert.equal(rows[0].ppi, 498);
  assert.equal(rows.at(-1).rating, "soft");
  assert.deepEqual(core.printSizes(2000, 3000), rows, "orientation must not matter");
  for (const r of rows) assert.ok(r.cropPercent >= 0 && r.cropPercent < 20, r.name);
});
test("faded, yellowed colour is detected and balanced", () => {
  const px = image((i, w) => { const v = ramp(90, 180)(i, w); const k = Math.floor(i / w) % 3; return [v + 40 + (k === 0 ? 25 : 0), v + 25 + (k === 1 ? 25 : 0), v - 30 + (k === 2 ? 25 : 0)]; });
  const s = core.analyse(px, 100, 100);
  assert.equal(s.faded, true);
  assert.equal(s.monochrome, false);
  assert.equal(s.cast, "yellow");
  const after = core.analyse(core.applyLuts(new Uint8ClampedArray(px), core.buildLuts(s, 1, "colour")), 100, 100);
  assert.ok(after.tones[1] - after.tones[0] > s.tones[1] - s.tones[0]);
  assert.equal(after.cast, null);
});
test("sepia is recognised and 'keep tint' preserves it", () => {
  const px = image((i, w) => { const v = ramp(60, 190)(i, w); return [v + 30, v + 10, v - 20]; });
  const s = core.analyse(px, 100, 100);
  assert.equal(s.monochrome, true);
  assert.equal(s.toned, true);
  assert.equal(s.cast, null);
  const out = core.applyLuts(new Uint8ClampedArray(px), core.buildLuts(s, 1, "tone"));
  const mid = (50 * 100 + 50) * 4;
  assert.ok(out[mid] > out[mid + 1] && out[mid + 1] > out[mid + 2]);
});
test("zero strength changes nothing; flat images are not blown out", () => {
  const s = core.analyse(image(() => [128, 128, 128]), 100, 100);
  const none = core.buildLuts(s, 0, "colour");
  for (let v = 0; v < 256; v++) assert.equal(none[0][v], v);
  const full = core.buildLuts(s, 1, "colour");
  assert.ok(Math.abs(full[0][128] - 128) <= 2);
});
test("tiny images and export limits are safe", () => {
  assert.doesNotThrow(() => core.analyse(image(() => [0, 0, 0], 1, 1), 1, 1));
  const [w, h] = core.fitWithin(8000, 6000, 16e6);
  assert.ok(w * h <= 16e6 && Math.abs(w / h - 4 / 3) < 0.01);
  assert.deepEqual(core.fitWithin(800, 600, 16e6), [800, 600]);
});
test("the tool has no way to transmit a photo", () => {
  for (const f of ["js/photo-check.js", "js/photo-check-core.js"]) {
    const src = readFileSync(new URL("../../../" + f, import.meta.url), "utf8");
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|https?:\/\//.test(src), f);
  }
});
console.log(`\n${passed} passed, 0 failed`);
