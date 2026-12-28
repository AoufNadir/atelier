// Checks the montage layout search on random jobs: node tools/dev/check_montage_pack.mjs [seed]
// Every layout must hold the asked quantities, stay inside the sheet or roll, overlap nothing and separate by straight cuts.
import assert from "node:assert/strict";
import { packRoll, packSheet, rng } from "../../atelier/public/atelier/montage_pack.js";

const E = 0.01;
const outer = (p) => ({ x0: p.x - p.b.left, y0: p.y - p.b.top, x1: p.x + p.w + p.b.right, y1: p.y + p.h + p.b.bottom });
/* one straight cut must always split what is left in two, until every piece is alone */
function cuttable(a) {
  if (a.length < 2) return true;
  for (const [lo, hi] of [["x0", "x1"], ["y0", "y1"]]) {
    const s = [...a].sort((p, q) => p[lo] - q[lo]);
    let edge = s[0][hi];
    for (let i = 1; i < s.length; i++) {
      if (s[i][lo] >= edge - E) return cuttable(s.slice(0, i)) && cuttable(s.slice(i));
      edge = Math.max(edge, s[i][hi]);
    }
  }
  return false;
}
function sound(L, W, H, what) {
  const a = L.map(outer);
  for (const p of a) assert.ok(p.x0 > -E && p.y0 > -E && p.x1 < W + E && p.y1 < H + E, `outside: ${what}`);
  a.sort((p, q) => p.y0 - q.y0);
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length && a[j].y0 < a[i].y1 - E; j++) assert.ok(a[j].x0 > a[i].x1 - E || a[i].x0 > a[j].x1 - E, `overlap: ${what}`);
  assert.ok(cuttable(a), `no straight cut: ${what}`);
}

const R = rng(+process.argv[2] || 7), n = (a, b) => Math.round(a + R() * (b - a)), one = (a) => a[Math.floor(R() * a.length)];
const design = (w, h, q, b, g) => ({ w, h, q, b: { top: b, bottom: b, left: b, right: b }, g, o: one(["auto", "auto", "plain", "turn"]) });
let sheets = 0, rolls = 0, none = 0;
for (let k = 0; k < 40; k++) {
  const b = one([0, 2, 3]), items = Array.from({ length: n(1, 4) }, () => design(n(45, 150), n(45, 215), n(1, 2000), b, 0)), [W, H] = one([[310, 440], [490, 690], [320, 478]]);
  const r = packSheet(items, 0, W, H, { ms: 120, seed: k + 1 }), what = JSON.stringify({ items, W, H });
  if (!r) { none++; continue; }
  sound(r.L, W, H, what);
  items.forEach((d, i) => {
    const placed = r.L.filter((p) => (p.d ?? p.i) === i).length;
    assert.equal(placed, r.counts[i], `count: ${what}`);
    assert.ok(placed * r.runs >= d.q, `short: ${what}`);
  });
  assert.ok(r.runs >= r.floor, `below the possible minimum: ${what}`);
  sheets++;
}
for (let k = 0; k < 25; k++) {
  const items = Array.from({ length: n(1, 4) }, () => design(n(60, 900), n(60, 1000), n(1, 40), 0, 3)), W = one([1030, 1240, 1490]), r = packRoll(items, 3, W, { ms: 120, seed: k + 1 }), what = JSON.stringify({ items, W });
  if (!r) { none++; continue; }
  sound(r.L, W, r.len, what);
  items.forEach((d, i) => assert.equal(r.L.filter((p) => (p.d ?? p.i) === i).length, d.q, `quantity: ${what}`));
  assert.ok(r.len >= r.floor - E, `shorter than possible: ${what}`);
  rolls++;
}
/* one block for each design: a regular grid, and still every quantity */
let whole = 0;
for (let k = 0; k < 25; k++) {
  const items = Array.from({ length: n(2, 5) }, () => design(n(45, 110), n(45, 120), n(20, 2000), 2, 0)), r = packSheet(items, 0, 490, 690, { ms: 100, seed: k + 1, whole: true }), what = JSON.stringify(items);
  if (!r) { none++; continue; }
  sound(r.L, 490, 690, what);
  items.forEach((d, i) => { const own = r.L.filter((p) => p.d === i); assert.ok(own.length * r.runs >= d.q, `short: ${what}`); assert.equal(new Set(own.map((p) => p.x)).size * new Set(own.map((p) => p.y)).size, own.length, `not one block: ${what}`); });
  assert.equal(r.blocks, items.length, `blocks: ${what}`);
  whole++;
}
/* a known job: 25 business cards on an SRA3 sheet, not 24 */
assert.equal(packSheet([{ w: 90, h: 50, q: 500, b: { top: 2, bottom: 2, left: 2, right: 2 }, g: 0, o: "auto" }], 0, 310, 440, { ms: 200 }).runs, 20);
console.log(`ok: ${sheets} sheets, ${rolls} rolls, ${whole} with one block for each design, ${none} that cannot fit`);
