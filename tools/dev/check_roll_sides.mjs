/* The sides of a roll take what the print leaves of its width. Run: node tools/dev/check_roll_sides.mjs */
import assert from "node:assert/strict";
const E = await import(new URL("../../atelier/public/atelier/montage_engine.js?check", import.meta.url).href);
const u = { k: 1, n: "mm", f: String }, press = { id: "roll", kind: "roll", name: "R", width_mm: 1800 };
const media = (w) => ({ item_code: "A", item_name: "A", kind: "roll", width_mm: w, height_mm: 50000, available: 81, rate: 150, uom: "م²", group: ["roll"] });
const D = (w) => ({ media: [media(w)], presses: [press], ways: [{ name: "Roll", engine: "roll", press: "roll" }], groups: [{ key: "g", kind: "roll" }], groupOf: { A: "g" }, rates: [], plates: {}, hidden: [], regular: true });
const job = (w, h, q, o = {}) => E.newJob({ way: "Roll", kind: "roll", mach: "roll", mt: "g", media: "A", where: "in", ds: [E.newDesign({ w, h, q, ...o.d })], bl: 0, ...o.s });
const run = async (s, W = 1620) => { const R = await E.compute(s, D(W), u); if (!R.err) for (const p of R.L) assert.ok(p.x - p.b.left >= R.E.mg[3] - 0.004 && p.x + p.w + p.b.right <= R.W - R.E.mg[2] + 0.004, "the server refuses a piece on a margin"); return R; };
const side = (R) => [R.side.right, R.side.left];

let R = await run(job(1550, 2000, 1)); // his banner: 162 cm roll, 155 cm print
assert.deepEqual([R.err, ...side(R), R.H], [undefined, 35, 35, 2040]);
R = await run(job(1550, 2000, 1, { s: { mg: [50, 50, null, null] } })); // only the length grows
assert.deepEqual([...side(R), R.H, R.use, R.cost], [35, 35, 2100, 3.402, 510.3]);
R = await run(job(1550, 2000, 1, { s: { mg: [null, null, 50, null] } })); // one side typed: the other takes the rest
assert.deepEqual(side(R), [50, 20]);
R = await run(job(1550, 2000, 1, { s: { mg: [null, null, null, 60] } }));
assert.deepEqual(side(R), [10, 60]);
for (const mg of [[null, null, 500, null], [null, null, 500, 500], [50, 50, 50, 50]]) { R = await run(job(1550, 2000, 1, { s: { mg } })); assert.equal(R.err, undefined); assert.equal(R.side.all, 70); }
R = await run(job(1610, 2000, 1)); // less than the machine asks for on each side: still printed
assert.deepEqual(side(R), [5, 5]);
R = await run(job(1630, 2000, 1, { d: { o: "plain" } }));
assert.match(R.err, /أعرض من اللفّة/);
R = await run(job(400, 400, 9)); // several across: the free width stands on both sides
assert.equal(R.side.right, R.side.left);
R = await run(job(400, 400, 9, { s: { mg: [null, null, 100, null] } }));
assert.equal(R.side.right, 100);
R = await run(job(50, 50, 500, { s: { blk: E.blockForm(), mg: [null, null, 120, null] } })); // cut in blocks: the same rule
assert.equal(R.kind, "blk"); assert.ok(Math.abs(R.side.right - 120) < 0.01, String(R.side.right));
const saved = E.toJob(job(1550, 2000, 1, { s: { mg: [50, 50, 50, null] } }), await run(job(1550, 2000, 1, { s: { mg: [50, 50, 50, null] } })));
assert.deepEqual([saved.state.margins, saved.state.raqmi.mg], [{ top: 50, bottom: 50, right: 50, left: 15 }, [50, 50, 50, null]]);
assert.deepEqual(E.fromJob({ ...saved, execution: { mode: "inside", tech: "roll", press: "roll" } }, D(1620)).mg, [50, 50, 50, null]);
console.log("roll sides: ok");
process.exit(0);
