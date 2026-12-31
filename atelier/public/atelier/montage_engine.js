/* Montage calculation behind the page (no interface here).
   The layout numbers come from PrintFlow's own engine: the page talks to its worker directly, and the server
   checks the final geometry again before anything is saved. Lengths are millimetres everywhere. */
const { exactRuns } = await import("./montage_exact.js" + new URL(import.meta.url).search);
const base = import.meta.url, assets = "./printflow-studio/assets/";
const WORKERS = 3, SHEET_BUDGET = 4000, BUDGET = 15000, ROLL_LENGTH = 50000;

/* ---- workers: a few at a time, answers remembered, old questions dropped ----
   studio = PrintFlow's engine, search = our own packer (montage_pack.js) */
const known = new Map();
let ticket = 0;
const settle = (job, value) => { if (job.settled) return; job.settled = true; clearTimeout(job.timer); if (value.stale || value.broken) known.delete(job.key); job.resolve(value); };
function team(url, read) {
  const crew = [], queue = [];
  const retire = (hand) => { hand.worker.terminate(); crew.splice(crew.indexOf(hand), 1); };
  function hire() {
    const hand = { worker: new Worker(url, { type: "module" }), job: null };
    hand.worker.onmessage = ({ data }) => { if (!hand.job || data.id !== hand.job.id) return; const { value, more } = read(data); if (value) settle(hand.job, value); if (!more) { hand.job = null; next(); } };
    hand.worker.onerror = () => { const job = hand.job; retire(hand); if (job) settle(job, { broken: true }); next(); };
    crew.push(hand);
    return hand;
  }
  function next() {
    while (queue.length) {
      const hand = crew.find((h) => !h.job) || (crew.length < WORKERS && hire());
      if (!hand) return;
      const job = hand.job = queue.shift();
      job.timer = setTimeout(() => { retire(hand); settle(job, { late: true }); next(); }, job.budget);
      hand.worker.postMessage({ id: job.id, ...job.question });
    }
  }
  return {
    ask(question, budget) {
      const key = url + JSON.stringify(question);
      if (known.has(key)) return known.get(key);
      let job;
      const answer = new Promise((resolve) => { job = { id: ++ticket, key, question, budget, resolve }; });
      known.set(key, answer);
      if (known.size > 240) known.delete(known.keys().next().value);
      queue.push(job); next();
      return answer;
    },
    drop() { for (const job of queue.splice(0)) settle(job, { stale: true }); for (const hand of crew.filter((h) => h.job)) { const job = hand.job; retire(hand); settle(job, { stale: true }); } },
    close() { this.drop(); for (const hand of crew.splice(0)) hand.worker.terminate(); },
  };
}
// the studio answers with the layout first and its advice later: it stays busy until the advice is out
const studio = team(new URL(assets + "montage.worker-CDPqAYZS.js", base).href, (d) => (d.kind === "layout" ? { value: d.calculation, more: true } : d.kind === "error" ? { value: { message: d.message } } : {}));
const search = team(new URL("./montage_pack.worker.js" + new URL(base).search, base).href, (d) => ({ value: { found: d.result, message: d.message } }));
const ask = (state, machine, budget = BUDGET) => studio.ask({ state, machines: [machine] }, budget);
export const forget = () => known.clear();
/* the user changed something: whatever is still being worked out no longer matters */
export const dropPending = () => { studio.drop(); search.drop(); };
export const closeEngine = () => { studio.close(); search.close(); };

/* ---- small helpers ---- */
export const sum = (list, f = (x) => x) => list.reduce((a, x, i) => a + f(x, i), 0);
const r4 = (n) => Math.round(n * 10000) / 10000;
const box = (v) => ({ top: v, bottom: v, left: v, right: v });
const sidesOf = (b) => (b && typeof b === "object" ? { top: b.top || 0, bottom: b.bottom || 0, left: b.left || 0, right: b.right || 0 } : box(+b || 0));
const count = (space, size, gap) => Math.max(0, Math.floor((space + gap + 0.001) / (size + gap)));
const same = (a, b) => Math.abs(a - b) < 0.0005;
export const oneBleed = (b) => { const s = sidesOf(b); return new Set(Object.values(s)).size === 1 ? s.top : null; };
const SHARE = { per: "perPiece", outer: "outerOnly", h: "sharedHorizontal", v: "sharedVertical" };
const UNSHARE = Object.fromEntries(Object.entries(SHARE).map(([k, v]) => [v, k]));

/* ---- what the page keeps about one job. null = automatic ---- */
let designNo = 0;
export const newDesign = (o = {}) => ({ id: "d" + ++designNo, n: "", w: 0, h: 0, q: 1, o: "auto", bl: null, gs: null, bm: "per", fx: null, raw: null, file: null, back: null, cut: null, ...o });
/* its files and its cutting lines: they are printed and cut, but they never move a piece */
const filesOf = (d) => ({ file: d.file || undefined, back: d.back || undefined, cut: d.cut || undefined });
const fileKey = (d) => [d.file, d.back].map((f) => f && [f.h, f.p, f.fit, f.box, f.bl]).concat(d.cut ? [d.cut.k, d.cut.r, d.cut.n, d.cut.cut?.length, d.cut.fold?.length] : [null]);
export const newJob = (o = {}) => ({
  way: "", kind: "sheet", faces: 1, flip: "rv", gut: 10, where: "in", src: "supplier", sup: "", b: "job", r: 0, sm: [320, 450],
  mach: "", mt: "", media: "", ds: [newDesign()], bl: null, gap: null, mg: null, pn: null, bar: null, grip: null, ls: null, fixOn: 0, short: 0, over: null, box: 0, ex: 0, one: 0, grp: "",
  alt: "auto", blk: null, bk: { p: 16, w: 148, h: 210, q: 100, side: "right", cover: "" }, hand: null, ...o,
});
/* a copy safe to change; the saved layout and the files inside designs stay shared */
export const copyJob = (s) => ({ ...s, sm: [...s.sm], mg: s.mg && [...s.mg], ds: s.ds.map((d) => ({ ...d })), blk: s.blk && { ...s.blk }, bk: { ...s.bk }, ls: s.ls && { ...s.ls } });
const PRICE_ONLY = ["sup", "b", "r", "over", "box"];
/* cards of one size that all have the same back: one set of plates prints it on every sheet */
export const oneBack = (s) => s.kind === "sheet" && s.ds.length > 1 && s.ds.every((d) => d.back && +d.w === +s.ds[0].w && +d.h === +s.ds[0].h && JSON.stringify(fileKey(d)[1]) === JSON.stringify(fileKey(s.ds[0])[1]));
/* the part of a job that changes its layout */
export const layoutKey = (s) => JSON.stringify([Object.entries(s).filter(([k]) => ![...PRICE_ONLY, "hand", "ds", "bk"].includes(k)), s.ds.map(({ raw, n, file, back, cut, ...d }) => d), { ...s.bk, cover: "" }, ...(s.kind === "sheet" && s.ds.length > 1 && s.where === "out" ? [s.b, s.r] : []), oneBack(s), ...(s.kind === "sheet" && s.ds.length > 1 ? grouped(s).order : [])]);
/* the part that moves pieces: what is lost around the run changes the cheapest size, not a layout already chosen */
export const drawKey = (s) => layoutKey({ ...s, ls: null });
export const jobKey = (s) => layoutKey(s) + JSON.stringify([PRICE_ONLY.map((k) => s[k]), s.bk.cover, s.ds.map((d) => [d.n, fileKey(d)])]) + (s.hand?.id || "");

/* ---- lists ---- */
export const FAMILY = { sheet: "ورق", roll: "رولو", book: "كتيّب" };
export const techOf = (way, presses) => (!way ? "digital" : way.engine === "roll" ? "roll"
  : presses.find((p) => p.id === way.press && p.kind !== "roll")?.kind || (/أوفست|offset/i.test(way.name) ? "offset" : "digital"));
const inFamily = (kind) => (p) => (p.kind === "roll") === (kind === "roll");
export const machinesFor = (kind, D, keep) => D.presses.filter((p) => inFamily(kind)(p) && (!p.archived || p.id === keep));
export function usualMachine(way, D) {
  const list = machinesFor(way.engine, D), tech = techOf(way, D.presses);
  return list.find((p) => p.id === way.press) || list.find((p) => p.kind === tech && p.main) || list.find((p) => p.kind === tech) || null;
}
/* one entry per material; its sizes are the stock items inside it */
const TRAIL = /[\s·,(-]*(?:SRA3\+?|A[0-6]\+?|(?:\d+(?:[.,]\d+)?\s*(?:mm|cm|m|مم|سم|م)?\s*[x×*]\s*)?\d+(?:[.,]\d+)?\s*(?:mm|cm|m|مم|سم|م)?)\)?$/i;
export const baseName = (name) => { const cut = name.replace(TRAIL, "").trim(); return cut.length > 2 ? cut : name; };
export function materialGroups(media) {
  const groups = new Map();
  for (const m of media) {
    const [kind, grade, gsm, color] = m.group, label = baseName(m.item_name);
    const key = [kind, grade === m.item_code || grade === m.item_code.toLowerCase() ? label.toLowerCase() : grade, gsm || "", color || ""].join("|");
    if (!groups.has(key)) groups.set(key, { key, kind: m.kind, label, items: [] });
    groups.get(key).items.push(m);
  }
  const list = [...groups.values()], seen = {};
  for (const g of list) { const n = (seen[g.kind + g.label] = (seen[g.kind + g.label] || 0) + 1); if (n > 1) g.label = g.items[0].item_name; }
  for (const g of list) g.label = "\u2068" + g.label + "\u2069"; // a French name keeps its own direction in the Arabic page
  return list;
}

/* ---- automatic values: what was not typed comes from the machine and the print method ---- */
const EDGE = { roll: [20, 20, 15, 15], sheet: [5, 5, 5, 5] };
export const machineEdges = (p, tech) => (p?.margins ? [p.margins.top, p.margins.bottom, p.margins.right, p.margins.left] : EDGE[tech === "roll" ? "roll" : "sheet"]);
export const machinePince = (p) => p?.pince ?? 12;
export const machineGrip = (p) => p?.grip || "long";
/* An offset sheet is laid out as it enters the press: the gripped edge at the bottom, the colour bar at the other end. */
const placed = (m, E) => { if (!E.off || !m.height_mm) return m; const a = Math.max(m.width_mm, m.height_mm), b = Math.min(m.width_mm, m.height_mm); return { ...m, width_mm: E.grip === "short" ? b : a, height_mm: E.grip === "short" ? a : b }; };
/* what may not be printed at each edge: margins, grippers and colour bar together */
const safe = (E) => [(E.flip === "dp" && E.bar ? Math.max(E.mg[0], E.pn) : E.mg[0]) + E.bar, /* a tumbled sheet is gripped at this end too: no colour bar there */ E.mg[1] + E.pn, E.mg[2], E.mg[3]];
/* ---- the sides of a roll: what the print leaves of its width ----
   [start, end, right, left] in s.mg; an empty side is worked out. The machine's own sides only guide the layout: a piece that
   needs that room is still printed, and when one side is typed the other takes the rest: nothing is refused while the piece fits. */
export const STRIP = 200; // mm: a side narrower than this is lost (header); from here on it is a strip that may be kept
export const stripOf = (p) => p?.strip ?? STRIP;
const low3 = (n) => Math.floor(n * 1000 + 1e-6) / 1000;
/* the narrowest width that takes every design once, in the direction it may turn */
function leastWidth(s, E) {
  const k = s.kind === "roll" && s.blk?.on && !s.blk.raw && s.ds.length === 1 ? s.blk : null, nx = k ? Math.max(1, Math.round(+k.nx || 1)) : 1;
  const one = (d) => { const B = sidesOf(d.bl ?? E.bl), x = B.left + B.right; return d.o === "plain" ? +d.w + x : d.o === "turn" ? +d.h + x : Math.min(+d.w, +d.h) + x; };
  return nx * (Math.max(...s.ds.map(one)) + (k ? 2 * (Math.max(1, +k.pad) + CUT) : 0)) + (k ? Math.max(0, +k.gx - MARK_GAP.x) * (nx - 1) : 0);
}
function onRoll(s, E, m) {
  if (s.kind !== "roll" || !(m.width_mm > 0)) return E;
  const [t, b, r, l] = E.mg, free = low3(m.width_mm - leastWidth(s, E)), own = [s.mg?.[2] != null, s.mg?.[3] != null];
  if (r + l <= free + 0.001 || !(free >= 0)) return free >= 0 ? E : { ...E, mg: [t, b, 0, 0] };
  const give = (v) => [Math.min(v, free), low3(free - Math.min(v, free))];
  const [right, left] = own[0] === own[1] ? [low3(free / 2), low3(free / 2)] : own[0] ? give(r) : give(l).reverse();
  return { ...E, mg: [t, b, right, left] };
}
/* where the printed part stands on the width: in the middle, or against the side that was typed */
const span = (R) => (R.blocks?.length ? [Math.min(...R.blocks.map((k) => k.x)), Math.max(...R.blocks.map((k) => k.x + k.w))] : [R.L.reduce((n, p) => Math.min(n, p.x - p.b.left), Infinity), R.L.reduce((n, p) => Math.max(n, p.x + p.w + p.b.right), 0)]);
function centred(R, s, E) {
  const [a, z] = span(R), rest = R.W - (z - a), [, , r, l] = E.mg, own = [s.mg?.[2] != null, s.mg?.[3] != null];
  const at = own[0] && !own[1] ? rest - r : own[1] && !own[0] ? l : rest / 2, dx = r4(Math.min(Math.max(at, l), rest - r) - a);
  if (Math.abs(dx) > 0.001) R.L = R.L.map((p) => ({ ...p, x: r4(p.x + dx) }));
  return R;
}

/* What a job spends besides its printed media, from the machine: make-ready sheets for each set of plates (each paper on a
   digital press), a share of the run that is spoiled, and the length lost at both ends of a roll feed. */
export const NO_LOSS = { sheets: 0, percent: 0, start: 0, end: 0 };
export const LOSS_OF = (kind) => (kind === "roll" ? ["percent", "start", "end"] : ["sheets", "percent"]);
const r3 = (n) => Math.round((+n || 0) * 1000) / 1000;
export const cleanLoss = (kind, v) => Object.fromEntries(LOSS_OF(kind).map((k) => [k, k === "sheets" ? Math.round(+v?.[k] || 0) : r3(v?.[k])]));
const lossOf = (s, E) => ({ ...NO_LOSS, ...(ownMaterial(s) ? null : cleanLoss(s.kind, s.ls || (s.hand ? s.hand.job.loss : E.auto.ls))) });
/* how many sets of plates one sheet needs */
export const plateSets = (E, kind) => (!E.off ? 1 : kind === "book" ? 2 : E.flip === "rv" ? 2 : 1);
const jobSets = (s, E, forms) => (forms > 1 && E.flip === "rv" && E.off && oneBack(s) ? forms + 1 : plateSets(E, "sheet") * forms);
export function eff(s, D) {
  const way = D.ways.find((w) => w.name === s.way) || D.ways.find((w) => w.engine === s.kind);
  const inside = s.where === "in", mc = inside ? D.presses.find((p) => p.id === s.mach) || null : null;
  const tech = s.kind === "roll" ? "roll" : inside && mc ? mc.kind : techOf(way, D.presses), off = tech === "offset";
  const auto = { bl: way?.bleed ?? (tech === "roll" ? 0 : off ? 3 : 2), gap: way?.gap ?? (tech === "roll" ? 3 : 0), mg: machineEdges(mc, tech), pn: off ? machinePince(mc) : 0, bar: off ? mc?.bar || 0 : 0, grip: off ? machineGrip(mc) : "", ls: { ...NO_LOSS, ...(D.regular ? null : mc?.loss) } };
  const flip = s.kind === "book" || s.faces !== 2 || tech === "roll" ? "recto" : off ? s.flip : "rv";
  return { way, mc, tech, off, auto, flip, bl: s.bl ?? auto.bl, gap: s.gap ?? auto.gap, mg: auto.mg.map((v, i) => s.mg?.[i] ?? v), pn: off ? s.pn ?? auto.pn : 0, bar: off ? s.bar ?? auto.bar : 0, grip: off ? s.grip || auto.grip : "" };
}
export const ownMaterial = (s) => s.where === "out" && s.src === "supplier";
const supplied = (s) => ({ virt: true, item_code: "", item_name: "خامة المورد", kind: s.kind === "roll" ? "roll" : "sheet", width_mm: +s.sm[0], height_mm: s.kind === "roll" ? ROLL_LENGTH : +s.sm[1], uom: s.kind === "roll" ? "م²" : "ورقة", available: Infinity });
export function feeds(m, p, grip) {
  if (p.kind === "roll") return m.width_mm <= p.width_mm + 0.1;
  const a = Math.min(m.width_mm, m.height_mm), b = Math.max(m.width_mm, m.height_mm), x = Math.min(p.width_mm, p.height_mm) + 0.1, y = Math.max(p.width_mm, p.height_mm) + 0.1;
  return p.kind === "offset" && grip && grip !== machineGrip(p) ? a <= y && b <= x : a <= x && b <= y; // by its other edge
}
const stockFor = (s, D, any) => { const p = s.where === "in" && D.presses.find((x) => x.id === s.mach); return D.media.filter((m) => (m.kind === "roll") === (s.kind === "roll") && (any || D.groupOf[m.item_code] === s.mt) && (!p || feeds(m, p, s.grip))); };

/* ---- blocks on a roll ---- */
const BLOCK = { enabled: false, widthMode: "machine", widthMm: 1600, lengthMm: 1000, gapMm: 20, acrossGap: 20, paddingMm: 7, markOffsetMm: 1, markLengthMm: 20, arrowMm: 8, minPitch: true, hugInk: true };
let rollGrid = null;
const loadGrid = async () => (rollGrid ||= await import(new URL(assets + "roll-grid.js", base).href));
/* what the page asks: how many blocks across (nx) and along (ny), or pieces in one block (px, py), and the distance between crop marks (gx, gy).
   The size of a block is a result. by: the number that holds along the feed, "n" blocks or "p" pieces */
export const blockForm = () => ({ on: 1, nx: 1, ny: null, px: null, py: null, by: "p", gx: 20, gy: 30, pad: 8, full: 1 }); // 8 mm: the camera of the cutter must not take the print for a mark
const CUT = BLOCK.markOffsetMm, TIP = BLOCK.arrowMm; // the mark sits this far inside the block; the reading triangle stands before it
export const MARK_GAP = { x: 2 * CUT, y: 2 * CUT + TIP };
function blockSize(s, E, m) {
  const k = s.blk, d = s.ds[0], [, , r, l] = E.mg, usable = m.width_mm - l - r, q = Math.max(1, Math.round(+d.q)), nx = Math.max(1, Math.min(20, Math.round(+k.nx || 1)));
  const across = Math.max(0, +k.gx - MARK_GAP.x), along = Math.max(0, +k.gy - MARK_GAP.y), pad = Math.max(1, +k.pad), inset = pad + CUT, B = sidesOf(d.bl ?? E.bl), sx = d.bm === "outer" || d.bm === "h", sy = d.bm === "outer" || d.bm === "v";
  const p = pitch({ b: B, g: E.gap, sx, sy }), dir = turnOf(d), up = +d.w > +d.h;
  let best = null;
  for (const way of dir === "auto" ? [up ? "horizontal" : "vertical", up ? "vertical" : "horizontal"] : [dir]) {
    const plain = (way === "horizontal") === up || +d.w === +d.h, w = plain ? +d.w : +d.h, h = plain ? +d.h : +d.w, ink = { x: B.left + B.right, y: B.top + B.bottom };
    const most = Math.floor(((usable - across * (nx - 1)) / nx - 2 * inset - ink.x + p.x + 1e-6) / (w + p.x));
    if (most < 1) continue;
    const a = k.px ? Math.min(most, k.px) : most, len = (b) => Math.max(50, r4(TIP + 2 * inset + ink.y + b * (h + p.y) - p.y));
    const b = Math.min(Math.ceil(q / (nx * a)), k.by === "n" ? Math.ceil(q / (nx * a * Math.max(1, k.ny || 1))) : k.py || Math.max(1, Math.floor((1000 - len(0)) / (h + p.y))));
    const wide = 2 * inset + ink.x + a * (w + p.x) - p.x, lines = Math.ceil(Math.ceil(q / (a * b)) / nx), feed = lines * len(b) + (lines - 1) * along;
    if (!best || feed < best.feed - 0.01) best = { feed, a, b, w, h, t: plain ? 0 : 1, p, lines, wide, cfg: { ...BLOCK, enabled: true, fillLast: k.full !== 0, widthMode: "custom", edges: [], columns: nx, widthMm: Math.min(usable - across * (nx - 1), r4(nx * wide)), lengthMm: len(b), acrossGap: across, gapMm: along, paddingMm: pad,
      markLengthMm: Math.max(1, Math.min(BLOCK.markLengthMm, Math.floor((Math.min(wide, len(b) - TIP) - 2 * CUT) / 3))), manualGrid: { cols: a, rows: b, span: r4(wide - 2 * inset), orientation: way, autoLength: len(b) } } };
  }
  let can = 0;
  if (!best) for (let n = nx - 1; n > 0 && !can; n--) if (Math.min(+d.w, +d.h) + B.left + B.right + 2 * inset <= (usable - across * (n - 1)) / n && !blockSize({ ...s, blk: { ...k, nx: n, px: null } }, E, m).err) can = n;
  if (!best) return { err: `${nx > 1 ? `لا يتسع عرض الخامة لـ ${nx} بلوكات متجاورة` : "القطعة لا تتسع في البلوك"}.`, fix: [...(can ? [fix(`اجعلها ${can} على العرض`, (x) => { x.blk = { ...x.blk, nx: can, px: null }; })] : []), fix("ألغِ التقسيم", (x) => { x.blk = { ...x.blk, on: 0 }; })] };
  // a plain grid. The feed ends with a whole row of full blocks: the media under them is used in any case
  const { cfg, a, b, w, h, t, lines, wide } = best, left = l + (usable - across * (nx - 1) - cfg.widthMm) / 2, L = [], blocks = [], full = a * b, whole = lines * nx * full, all = k.full !== 0 && whole <= 30000 ? whole : q;
  for (let n = 0; n * full < all; n++) {
    const x = left + (n % nx) * (cfg.widthMm / nx + across), y = E.mg[0] + Math.floor(n / nx) * (cfg.lengthMm + along);
    blocks.push({ x, y, w: cfg.widthMm / nx, h: cfg.lengthMm });
    for (let i = 0; i < Math.min(full, all - n * full); i++) L.push({ d: 0, x: x + (cfg.widthMm / nx - wide) / 2 + inset + B.left + (i % a) * (w + p.x), y: y + TIP + inset + B.top + Math.floor(i / a) * (h + p.y), w, h, t, b: B });
  }
  return { cfg, made: { L, W: m.width_mm, H: r4(E.mg[0] + lines * cfg.lengthMm + (lines - 1) * along + E.mg[1]), blocks } };
}
/* the numbers of the blocks as they came out, and where their crop marks stand */
function readBlocks(R, cfg) {
  const lines = new Set(R.blocks.map((k) => k.y)).size, nx = cfg.columns || 1, k = R.blocks[0], arrow = cfg.arrowMm || 0, off = Math.max(1, cfg.markOffsetMm || 0), inset = (cfg.paddingMm || 0) + (cfg.markOffsetMm || 0);
  const L = R.L.filter((p) => p.x >= k.x - 0.01 && p.x < k.x + k.w && p.y >= k.y - 0.01 && p.y < k.y + k.h), low = (f) => Math.min(...L.map(f)), ys = new Set(L.map((p) => p.y)).size;
  const dx = cfg.hugInk ? Math.max(0, low((p) => p.x - p.b.left) - k.x - inset) : 0, dy = cfg.hugInk ? Math.max(0, low((p) => p.y - p.b.top) - k.y - inset - arrow) : 0;
  const size = { x: dx + off, y: dy + off + arrow, w: k.w - 2 * (dx + off), h: k.h - 2 * (dy + off) - arrow, len: cfg.markLengthMm || BLOCK.markLengthMm }, next = R.blocks[1], under = R.blocks[nx];
  return { nx, ny: lines, px: Math.round(L.length / ys), py: ys, w: r4(size.w), h: r4(size.h), gx: next && next.y === k.y ? r4(next.x - k.x - size.w) : null, gy: under ? r4(under.y - k.y - size.h) : null, pad: cfg.paddingMm, mark: size };
}
/* small labels in an order or an offer are cut in blocks without being asked, as the studio always did */
const autoBlocks = (s, D) => s.kind === "roll" && s.blk == null && s.ds.length === 1 && D.auto && (D.auto.cut || (D.auto.grid && +s.ds[0].q >= 1000));
async function blocksFor(s, E, m, D) {
  if (s.kind !== "roll" || s.ds.length !== 1) return null;
  if (s.blk) return s.blk.on ? { ...BLOCK, ...s.blk.raw, enabled: true } : null;
  if (!autoBlocks(s, D)) return null;
  const d = s.ds[0], [t, b, r, l] = E.mg, long = Math.max(d.w, d.h), usable = m.width_mm - l - r;
  if (D.auto.grid && +d.q >= 1000 && long <= 150 && usable >= long + 60) {
    const { bestRollGrid } = await loadGrid();
    return { ...BLOCK, ...bestRollGrid({ width_mm: +d.w, height_mm: +d.h, qty: +d.q, gap_mm: E.gap }, m.width_mm, { top: t, bottom: b, right: r, left: l }, BLOCK, turnOf(d)), widthMm: m.width_mm };
  }
  if (D.auto.cut && long <= 50 && usable >= 180) return { ...BLOCK, enabled: true, columns: 2, lengthMm: 250, fillLast: true, widthMm: m.width_mm };
  return null;
}

/* ---- question for the engine ---- */
const turnOf = (d, force) => { if (force) return force; if (d.o === "auto" || +d.w === +d.h) return "auto"; return (+d.w > +d.h) === (d.o === "plain") ? "horizontal" : "vertical"; };
const enough = (q, s) => (s.kind === "sheet" && s.short > 0 ? Math.max(1, Math.ceil(+(q * (1 - s.short / 100)).toFixed(6))) : Math.max(1, Math.round(q)));
const FLIP = { recto: "recto", rv: "recto-verso", bas: "bascule", dp: "double-pince" };
function question(s, E, m, blocks, { turn, full } = {}) {
  const [t, b, r, l] = E.mg, roll = s.kind === "roll", H = m.height_mm || ROLL_LENGTH, own = E.grip === "short"; // the studio knows no short-edge grip: it is part of the margin there
  const margins = { top: t + E.bar, bottom: b + (own ? E.pn : 0), right: r, left: l }, pinceMm = own ? 0 : E.pn;
  const state = {
    kind: E.tech, machineId: "raqmi-selected-press", margins, pinceMm, sheetW: m.width_mm, sheetH: H, customSheet: false, autoSuggest: false,
    calcMode: s.fixOn && !roll ? "fixed" : "quantity", bleedShared: sidesOf(E.bl), bleedLayoutMode: "perPiece", method: FLIP[E.flip], gutterMm: +s.gut || 0,
    gripMm: Math.max(E.pn || 10, E.flip === "dp" && E.bar ? safe(E)[0] : 0), cutMethod: "guillotine", sharedCut: false, doubleCut: false, defaultGapMm: E.gap, pairGaps: {},
    rollBlocks: blocks || { ...BLOCK, widthMm: m.width_mm },
    stickers: s.ds.map((d) => ({
      ...(full ? { bleedLinked: false, ...d.raw, ...filesOf(d), name: d.n } : { name: "" }), id: d.id, widthMm: +d.w, heightMm: +d.h, bleed: sidesOf(d.bl ?? E.bl), bleedLinked: false,
      bleedLayoutMode: SHARE[s.one && s.kind === "sheet" && !s.fixOn ? "outer" : d.bm], quantity: full ? +d.q : enough(+d.q, s), orientation: turnOf(d, turn || (s.blk?.on && !s.blk.raw && blocks?.manualGrid?.orientation)), intraGapMm: E.gap,
      ...(d.gs != null && { groupGapMm: +d.gs }), ...(s.fixOn && !roll && { copiesPerSheet: Math.max(1, Math.round(+d.fx || 1)) }),
    })),
  };
  const machine = { id: "raqmi-selected-press", name: "", kind: E.tech, margins, enabled: true, isDefault: true, priseDePince: pinceMm,
    ...(roll ? { mediaWidthMm: Math.max(m.width_mm, E.mc?.width_mm || 0), loadedMediaWidthMm: m.width_mm, maxRunLengthM: H / 1000, sheetSizes: [] }
      : { sheetSizes: [{ id: "raqmi-stock-sheet", widthMm: m.width_mm, heightMm: H, label: "" }] }) };
  return { state, machine };
}

/* ---- regular rows for rolls: instant, and as short as the engine's answer when one design repeats ---- */
const pitch = (d) => ({ x: d.sx ? 0 : d.b.left + d.b.right + d.g, y: d.sy ? 0 : d.b.top + d.b.bottom + d.g });
function rows(designs, W, start) {
  let y = 0, high = 0, x = 0, last = null, only = null;
  const L = [], order = designs.map((d, i) => i).sort((a, b) => designs[b].h - designs[a].h);
  for (const i of order) {
    const d = designs[i], w = d.w + d.b.left + d.b.right, h = d.h + d.b.top + d.b.bottom, p = pitch(d);
    if (w > W + 0.001) return null;
    for (let k = 0; k < d.q; k++) {
      let nx = last === null ? 0 : x + (last === i ? p.x - d.b.left - d.b.right : Math.max(d.gs, designs[last].gs));
      if (nx + w > W + 0.001 || (last !== null && last !== i && (d.sy || designs[last].sy))) { y += high + (only === i ? p.y - d.b.top - d.b.bottom : d.gs); high = 0; last = null; nx = 0; }
      if (!high) { high = h; only = i; } else { high = Math.max(high, h); if (only !== i) only = -1; }
      L.push({ d: d.i, x: start[0] + nx + d.b.left, y: start[1] + y + d.b.top, w: d.w, h: d.h, t: d.t ? 1 : 0, b: { ...d.b } });
      x = nx + w; last = i;
    }
  }
  for (const [i, d] of designs.entries()) if ((d.sx && d.b.left + d.b.right) || (d.sy && d.b.top + d.b.bottom)) shareEdges(L.filter((p) => p.d === designs[i].i), d);
  return { L, len: y + high };
}
/* pieces that touch share one cut: only the outer edges keep their bleed */
function shareEdges(L, d) {
  const key = (x, y) => Math.round(x * 100) + ":" + Math.round(y * 100), at = new Set(L.map((p) => key(p.x, p.y)));
  for (const p of L) {
    if (d.sx) { if (at.has(key(p.x - p.w, p.y))) p.b.left = 0; if (at.has(key(p.x + p.w, p.y))) p.b.right = 0; }
    if (d.sy) { if (at.has(key(p.x, p.y - p.h))) p.b.top = 0; if (at.has(key(p.x, p.y + p.h))) p.b.bottom = 0; }
  }
}
function turns(designs) {
  let all = [[]];
  for (const d of designs) {
    const ways = [];
    if (d.o !== "turn") ways.push(d);
    if (d.o !== "plain" && d.w !== d.h) ways.push({ ...d, w: d.h, h: d.w, t: 1 });
    all = all.length * ways.length > 64 ? all.map((r) => [...r, ways[0]]) : all.flatMap((r) => ways.map((x) => [...r, x]));
  }
  return all;
}
function rollRows(s, E, m) {
  const [t, b, r, l] = E.mg, W = m.width_mm - l - r;
  const designs = s.ds.map((d, i) => ({ i, w: +d.w, h: +d.h, q: Math.max(1, Math.round(+d.q)), b: sidesOf(d.bl ?? E.bl), g: E.gap, gs: Math.max(E.gap, +d.gs || 0), sx: d.bm === "outer" || d.bm === "h", sy: d.bm === "outer" || d.bm === "v", o: d.o }));
  let best = null;
  for (const c of turns(designs)) { const z = rows(c, W, [l, t]); if (z && (!best || z.len < best.len - 0.01)) best = z; }
  return best && { L: best.L, H: r4(best.len + t + b), W: m.width_mm };
}

/* ---- our own search: fewest sheets, shortest feed (montage_pack.js) ---- */
/* the part of the sheet the first face may use; the back takes the other half, its mirror */
function field(E, m, gut) {
  const [t, b, r, l] = safe(E), W = m.width_mm, H = m.height_mm, z = { x: l, y: t, W: W - l - r, H: H - t - b };
  if (E.flip === "dp") { z.y = Math.max(E.pn || 10, t, b); z.H = H / 2 - z.y; z.mirror = "y"; } // both ends are gripped
  if (E.flip === "bas") { z.x = Math.max(l, r); z.W = W / 2 - gut - z.x; z.mirror = "x"; }
  return z;
}
/* one edge colour everywhere: pieces stand against each other, a single cut parts them, and only the open sides keep their bleed */
const flushOf = (s, E) => (s.one && s.kind === "sheet" && !s.fixOn ? Math.max(0, ...s.ds.flatMap((d) => Object.values(sidesOf(d.bl ?? E.bl)))) : -1);
function openSides(L, B) {
  const touch = (p, side) => { const x = side === "left" || side === "right", at = { left: p.x, right: p.x + p.w, top: p.y, bottom: p.y + p.h }[side], [a, b] = x ? [p.y, p.y + p.h] : [p.x, p.x + p.w]; let met = 0;
    for (const q of L) { if (q === p || Math.abs({ left: q.x + q.w, right: q.x, top: q.y + q.h, bottom: q.y }[side] - at) > 0.01) continue; const [c, d] = x ? [q.y, q.y + q.h] : [q.x, q.x + q.w]; met += Math.max(0, Math.min(b, d) - Math.max(a, c)); }
    return met >= b - a - 0.02; };
  return L.map((p) => ({ ...p, b: Object.fromEntries(["left", "right", "top", "bottom"].map((k) => [k, touch(p, k) ? 0 : B])) }));
}
async function searched(s, E, m, quick, more) {
  const roll = s.kind === "roll", fixed = s.fixOn && !roll ? s.ds.map((d) => Math.max(1, Math.round(+d.fx || 1))) : null;
  const z = roll ? { x: E.mg[3], y: E.mg[0], W: m.width_mm - E.mg[2] - E.mg[3] } : field(E, m, +s.gut || 0), B = flushOf(s, E);
  if (B >= 0) { z.x += B; z.y += B; z.W -= 2 * B; z.H -= 2 * B; }
  if (fixed && z.mirror) { if (fixed.some((n) => n % 2)) return null; fixed.forEach((n, i) => { fixed[i] = n / 2; }); }
  const items = s.ds.map((d) => { const n = roll ? Math.max(1, Math.round(+d.q)) : enough(+d.q, s); return { w: +d.w, h: +d.h, q: z.mirror ? Math.ceil(n / 2) : n, b: sidesOf(B >= 0 ? 0 : d.bl ?? E.bl), g: B >= 0 ? 0 : E.gap, sx: d.bm === "outer" || d.bm === "h", sy: d.bm === "outer" || d.bm === "v", o: d.o }; });
  const sep = B >= 0 ? 0 : Math.max(E.gap, ...(s.ds.length > 1 ? s.ds.map((d) => +d.gs || 0) : [0]));
  // several designs have many good layouts: each idle worker starts from another point, and the best answer is kept
  const starts = quick || s.ds.length < 2 ? [7] : [7, 11, 23];
  const tries = await Promise.all(starts.map((seed) => search.ask({ roll, items, sep, W: z.W, H: z.H, options: { ms: quick ? 120 : roll ? 1500 : 900, seed, fixed, ...more } }, BUDGET)));
  if (tries.some((t) => t.stale)) return { stale: true };
  for (const t of tries) if (t.message) console.error("montage search:", t.message);
  const size = (f) => (roll ? f.len : f.runs ?? 0), found = tries.map((t) => t.found).filter(Boolean).reduce((x, y) => (!x || size(y) < size(x) || (!roll && size(y) === size(x) && cutsOf(y.L) < cutsOf(x.L)) ? y : x), null);
  if (!found) return null;
  let L = found.L;
  if (!roll) { // in the middle of the printable part, as a sheet is cut from both sides
    const left = z.W - Math.max(...L.map((p) => p.x + p.w + p.b.right)), low = z.H - Math.max(...L.map((p) => p.y + p.h + p.b.bottom));
    L = L.map((p) => ({ ...p, x: p.x + left / 2, y: p.y + low / 2 }));
  }
  L = L.map((p) => ({ ...p, x: p.x + z.x, y: p.y + z.y }));
  if (B > 0) L = openSides(L, B);
  if (z.mirror === "x") L = [...L, ...L.map((p) => ({ ...p, x: m.width_mm - p.x - p.w, b: { ...p.b, left: p.b.right, right: p.b.left } }))];
  if (z.mirror === "y") L = [...L, ...L.map((p) => ({ ...p, y: m.height_mm - p.y - p.h, b: { ...p.b, top: p.b.bottom, bottom: p.b.top } }))];
  return { L, W: m.width_mm, H: roll ? r4(tail(L) + E.mg[1]) : m.height_mm, blocks: null, sure: !roll && found.runs != null && found.runs === found.floor };
}

/* ---- result in one shape for the page ---- */
const tail = (L) => Math.max(...L.map((p) => p.y + p.h + p.b.bottom));
function fromEngine(result, s, E) {
  const at = Object.fromEntries(s.ds.map((d, i) => [d.id, i]));
  let L = result.placed.map((p) => ({ d: at[p.groupId] ?? 0, x: p.x, y: p.y, w: p.w, h: p.h, t: p.rotated ? 1 : 0, b: sidesOf(p.bleed) }));
  const blocks = result.rollBlocks?.length ? result.rollBlocks.map((k) => ({ x: k.x, y: k.y, w: k.w, h: k.h })) : null;
  let H = result.sheetHeightMm;
  if (s.kind === "roll" && !blocks) { // the engine leaves an uneven lead; the feed starts right after the margin
    const lead = Math.min(...L.map((p) => p.y - p.b.top)) - E.mg[0];
    if (lead > 0.001) L = L.map((p) => ({ ...p, y: p.y - lead }));
    H = tail(L) + E.mg[1];
  }
  return { L, W: result.sheetWidthMm, H: r4(H), blocks };
}
function totals(R, s, E, m) {
  const counts = s.ds.map((d, i) => R.L.reduce((n, p) => n + (p.d === i), 0));
  R.ct = counts; R.per = R.L.length; R.E = E; R.m = m; R.miss = counts.some((c) => !c);
  if (s.kind === "roll") { const [a, z] = span(R); R.side = { right: r4(R.W - z), left: r4(a), all: r4(R.W - (z - a)) }; R.kind = R.blocks ? "blk" : "roll"; R.need = 1; R.made = counts; R.area = (R.W * R.H) / 1e6; R.use = Math.ceil(+(R.area * 1000).toFixed(8)) / 1000; }
  else { R.kind = "sheet"; R.need = R.miss ? 0 : Math.max(...s.ds.map((d, i) => Math.ceil(enough(+d.q, s) / counts[i]))); R.made = counts.map((c) => c * R.need); R.area = (R.need * R.W * R.H) / 1e6; R.use = R.need; }
  return summed(R, s);
}
function summed(R, s) {
  if (R.kind === "sheet") R.cuts = sum(R.forms || [R], (f) => cutsOf(f.L));
  R.want = sum(s.ds, (d) => +d.q); R.got = sum(R.made);
  R.waste = R.area ? Math.max(0, 1 - sum(s.ds, (d, i) => d.w * d.h * R.made[i]) / 1e6 / R.area) : 0;
  return R;
}
/* the designs spread over several different sheets, each printed its own number of times. R.L is the first of them */
function spreadTotals(parts, s, E, m) {
  const forms = parts.map(({ L, need }) => { const ct = s.ds.map((d, i) => L.reduce((n, p) => n + (p.d === i), 0)); return { L, ct, need: need || Math.max(...ct.map((c, i) => (c ? Math.ceil(enough(+s.ds[i].q, s) / c) : 0))) }; });
  const made = s.ds.map((d, i) => sum(forms, (f) => f.ct[i] * f.need)), need = sum(forms, (f) => f.need), W = m.width_mm, H = m.height_mm;
  return summed({ forms, L: forms[0].L, W, H, blocks: null, kind: "sheet", E, m, per: 0, ct: s.ds.map((d, i) => sum(forms, (f) => f.ct[i])), made, miss: made.some((n) => !n), need, use: need, area: (need * W * H) / 1e6 }, s);
}
/* one of those sheets, as a job of its own: what the full editor and the PDF work on */
export function formJob(s, R, i) {
  const f = R.forms[i], ids = s.ds.map((d, k) => k).filter((k) => f.ct[k]), x = { ...s, hand: null, ds: ids.map((k) => ({ ...s.ds[k], q: Math.min(+s.ds[k].q, f.ct[k] * f.need) })) };
  return { s: x, R: { ...R, forms: null, alts: [], L: f.L.map((p) => ({ ...p, d: ids.indexOf(p.d) })), ct: ids.map((k) => f.ct[k]), per: f.L.length, need: f.need, use: f.need } };
}
/* straight cuts that take one sheet apart, the easy way: blocks are separated, then each regular block is cut line by line */
const at1 = (v) => Math.round(v * 10);
export function cutsOf(L) {
  const spans = (list, x) => list.map((p) => (x ? [at1(p.x), at1(p.x + p.w)] : [at1(p.y), at1(p.y + p.h)]));
  const apart = (S) => { const list = [...new Map(S.map((v) => [String(v), v])).values()].sort((a, b) => a[0] - b[0]); return list.every((v, i) => !i || v[0] >= list[i - 1][1] - 1) ? list.length : 0; };
  /* rows and columns that a straight cut crosses from end to end, though a few places in them may be empty */
  const grid = (list, X0 = [], Y0 = []) => { const X = spans(list, 1), Y = spans(list, 0), fresh = (S, had) => [...new Set(S.flat())].filter((v) => !had.some((k) => Math.abs(k - v) <= 1)).length; const all = apart(X) * apart(Y); return all && list.length > all / 2 ? 1 + fresh(X, X0) + fresh(Y, Y0) : 0; }; // one more than the cuts, so none is not "no grid"
  const strips = (list, x) => {
    const out = [];
    let end = -Infinity;
    for (const p of [...list].sort((a, b) => (x ? a.x - b.x : a.y - b.y))) { const [a, b] = spans([p], x)[0]; if (a >= end - 1) out.push([]); out.at(-1).push(p); end = Math.max(end, b); }
    return out;
  };
  /* X0, Y0: lines already cut around these pieces. Where two blocks touch, one cut serves both */
  const count = (list, tried, X0 = [], Y0 = []) => {
    const whole = grid(list, X0, Y0);
    if (whole) return whole - 1;
    let best = Infinity;
    for (const x of [1, 0]) {
      const parts = strips(list, x);
      if (parts.length < 2 || tried === x) continue;
      const groups = [parts[0]]; // neighbours cut at the same places stay together
      for (const p of parts.slice(1)) { const both = [...groups.at(-1), ...p]; if (grid(both)) groups[groups.length - 1] = both; else groups.push(p); }
      const ends = groups.map((g) => { const k = spans(g, x).flat(); return [Math.min(...k), Math.max(...k)]; }), had = x ? X0 : Y0;
      const lines = groups.map((g, i) => [...had, ...(i < groups.length - 1 ? [ends[i][1]] : []), ...(i ? [ends[i - 1][1]] : [])]); // freed by a cut along its far edge
      best = Math.min(best, groups.length - 1 + sum(groups, (g, i) => count(g, x, x ? lines[i] : X0, x ? Y0 : lines[i])));
    }
    return best;
  };
  return count(L);
}
/* ---- many designs of one size (cards, labels): one full grid, and each design takes as many of its places as it needs ---- */
export const DESIGNS = 300;
/* do all the drawings end in one colour at the cut? true, false, or null when a file is missing */
export function oneEdge(s, one) { // one: the copies of this design only, where a front meets its front and a back its back
  const ds = one ? [one] : s.ds, two = s.faces === 2, groups = one ? [[one.file], ...(two && one.back ? [[one.back]] : [])] : [ds.flatMap((d) => [d.file, ...(two && d.back ? [d.back] : [])])];
  const tone = (f) => [0, 2, 4].map((i) => parseInt(f.e.slice(i, i + 2), 16));
  if (ds.some((d) => d.cut && !["rect", "round"].includes(d.cut.k)) || groups.flat().some((f) => f?.e === "")) return false;
  if (groups.flat().some((f) => f?.e == null)) return null;
  return groups.every((g) => g.every((f) => tone(f).every((n, j) => Math.abs(n - tone(g[0])[j]) < 24)));
}
export const sameSize = (s) => s.kind === "sheet" && s.ds.every((d) => +d.w === +s.ds[0].w && +d.h === +s.ds[0].h && JSON.stringify(d.bl) === JSON.stringify(s.ds[0].bl));
const alike = (s) => s.ds.length > 1 && sameSize(s) && !s.fixOn && s.ds.every((d) => d.o === s.ds[0].o && (s.one || d.bm === "per"));
/* rows and columns with every card the same way up: fewer cuts, and one direction of the paper in the whole deck */
function straight(s, E, m) {
  const z = field(E, m, +s.gut || 0), d = s.ds[0], b = sidesOf(d.bl ?? E.bl), g = Math.max(E.gap, ...s.ds.map((x) => +x.gs || 0));
  let best = null;
  for (const turned of d.o === "turn" ? [1] : d.o === "plain" ? [0] : [0, 1]) {
    const w = turned ? +d.h : +d.w, h = turned ? +d.w : +d.h, px = s.one ? w : w + b.left + b.right + g, py = s.one ? h : h + b.top + b.bottom + g;
    const nx = Math.floor((z.W - w - b.left - b.right + 0.001) / px) + 1, ny = Math.floor((z.H - h - b.top - b.bottom + 0.001) / py) + 1;
    if (nx > 0 && ny > 0 && (!best || nx * ny > best.nx * best.ny)) best = { turned, w, h, px, py, nx, ny };
  }
  if (!best) return null;
  const { turned, w, h, px, py, nx, ny } = best, x0 = z.x + (z.W - (nx - 1) * px - w - b.left - b.right) / 2 + b.left, y0 = z.y + (z.H - (ny - 1) * py - h - b.top - b.bottom) / 2 + b.top;
  let L = Array.from({ length: nx * ny }, (_, i) => { const c = i % nx, r = (i - c) / nx; return { d: 0, x: x0 + c * px, y: y0 + r * py, w, h, t: turned, b: { left: s.one && c ? 0 : b.left, right: s.one && c < nx - 1 ? 0 : b.right, top: s.one && r ? 0 : b.top, bottom: s.one && r < ny - 1 ? 0 : b.bottom } }; });
  if (z.mirror === "x") L = [...L, ...L.map((p) => ({ ...p, x: m.width_mm - p.x - p.w, b: { ...p.b, left: p.b.right, right: p.b.left } }))];
  if (z.mirror === "y") L = [...L, ...L.map((p) => ({ ...p, y: m.height_mm - p.y - p.h, b: { ...p.b, top: p.b.bottom, bottom: p.b.top } }))];
  return { L, W: m.width_mm, H: m.height_mm };
}
/* cards are gathered by hand after the cut: the same colour, or the same drawing, stand together. On an offset press each
   colour is then in its own columns, along the way the sheet travels, so its ink is set without touching the others */
const TONES = /(^|[^\p{L}])(blue?|bleue?s?|green|verte?s?|red|rouges?|yellow|jaunes?|orange|purple|violette?|pink|rose|black|noire?s?|white|blanc(?:he)?s?|gr[ae]y|grise?|brown|marron|أزرق|زرقاء|أخضر|خضراء|أحمر|حمراء|أصفر|صفراء|أسود|سوداء|أبيض|بيضاء|برتقالي|بنفسجي|وردي)(?=[^\p{L}]|$)/giu;
export function grouped(s) {
  const at = s.ds.map((d, i) => i), hue = s.ds.map((d) => d.file?.c ?? null), known = hue.filter((c) => c != null).length > 1;
  const seen = [...new Set(hue.filter((c) => c >= 0))].map((c) => (c > 340 ? c - 360 : c)).sort((a, b) => a - b), step = new Map(); // near hues are one colour
  let no = 0; seen.forEach((c, i) => { if (i && c - seen[i - 1] > 12) no++; step.set(c, no); });
  const tone = at.map((i) => { const c = hue[i]; return c == null ? 99 : c < 0 ? 60 - c : step.get(c > 340 ? c - 360 : c); });
  const bare = s.ds.map((d) => (d.n || "").replace(TONES, "$1").replace(/[^\p{L}\p{N}+]+/gu, " ").trim().toLowerCase()), named = s.ds.filter((d) => TONES.test((TONES.lastIndex = 0, d.n || ""))).length >= s.ds.length / 2;
  const shape = new Map(), form = bare.map((n, i) => { const k = named ? n : "" + i; if (!shape.has(k)) shape.set(k, shape.size); return shape.get(k); });
  const way = s.grp === "list" ? [] : s.grp === "shape" ? [form, tone] : [tone];
  return { order: at.sort((a, b) => way.reduce((v, k) => v || k[a] - k[b], 0) || a - b), tone, form, colours: known && new Set(tone).size > 1, shapes: named && shape.size < s.ds.length };
}
async function gridOf(s, E, m, quick, ready) {
  const sub = { ...s, ds: [{ ...s.ds[0], q: 1e6 }] }, r = ready || await searched(sub, { ...E, gap: Math.max(E.gap, ...s.ds.map((d) => +d.gs || 0)) }, m, quick);
  if (!r || r.stale) return r;
  const twice = field(E, m, +s.gut || 0).mirror ? 2 : 1, half = r.L.slice(0, r.L.length / twice), at = half.map((p, i) => i).sort((a, b) => half[a].y - half[b].y || half[a].x - half[b].x);
  const q = s.ds.map((d) => Math.ceil(enough(+d.q, s) / twice)), n = half.length;
  /* the fewest sheets that give these designs what they need, when each place is printed once per sheet */
  const runs = (ids) => {
    if (ids.length > n) return Infinity;
    let low = 1, top = Math.max(...ids.map((i) => q[i]));
    while (low < top) { const mid = (low + top) >> 1; if (sum(ids, (i) => Math.ceil(q[i] / mid)) <= n) top = mid; else low = mid + 1; }
    return low;
  };
  const fill = (ids) => {
    const need = runs(ids), ct = ids.map((i) => Math.ceil(q[i] / need)), L = [];
    for (let left = n - sum(ct); left > 0; left--) { let k = 0; ids.forEach((i, j) => { if (q[i] / ct[j] > q[ids[k]] / ct[k]) k = j; }); ct[k]++; } // no place stays empty
    const by = ids.map((i, j) => [i, ct[j]]).sort((a, b) => rank[a[0]] - rank[b[0]]);
    return place(by.map((x) => x[0]), by.map((x) => x[1]), L);
  };
  const kinds = grouped(s), rank = []; kinds.order.forEach((i, k) => { rank[i] = k; });
  /* each design in one tidy block when it can be: rows or columns, whichever keeps more of them whole */
  const down = [...at].sort((a, b) => half[a].x + half[a].w / 2 - half[b].x - half[b].w / 2 || half[a].y - half[b].y);
  const loose = (order, ct) => { let k = 0; return sum(ct, (c) => { const own = order.slice(k, k += c).map((i) => half[i]); return own.length ? (Math.max(...own.map((p) => p.x + p.w)) - Math.min(...own.map((p) => p.x))) * (Math.max(...own.map((p) => p.y + p.h)) - Math.min(...own.map((p) => p.y))) : 0; }); };
  const place = (ids, ct, L = []) => {
    const order = (s.grp !== "list" && (kinds.colours || (s.grp === "shape" && kinds.shapes))) || loose(down, ct) < loose(at, ct) - 1 ? down : at;
    let at0 = 0;
    ids.forEach((i, j) => { for (let c = 0; c < ct[j]; c++, at0++) for (let k = 0; k < twice; k++) L.push({ ...r.L[order[at0] + k * n], d: i }); });
    return L;
  };
  /* sheets that give every design its number exactly, places left empty rather than cards left over */
  const exact = (unit, every) => {
    const forms = exactRuns(kinds.order.map((i) => Math.round(+s.ds[i].q) / twice), n, { unit, every });
    return forms && forms.map((f) => ({ need: f.run, L: place(kinds.order, f.ct), free: (n - sum(f.ct)) * twice }));
  };
  return { n, runs, fill, exact, W: r.W, H: r.H };
}
/* what one more printed sheet costs, and one more different sheet: its plates and what it spends to be made ready. In sheets when nothing has a price */
function perSheet(s, E, m, D) {
  const ls = lossOf(s, E), sets = jobSets(s, E, 3) - jobSets(s, E, 2), set = E.off && s.where === "in" ? D.plates?.[E.mc?.id] : null;
  const fee = s.where === "out" ? +(s.r || 0) * ({ sheet: 1, area: (m.width_mm * m.height_mm) / 1e6 }[s.b] || 0) : 0, rate = m.virt ? 0 : +m.rate || 0, sheet = rate * (1 + ls.percent / 100) + fee, priced = sheet > 0;
  return { every: priced ? rate * ls.sheets * sets + (set ? set.plates * sets * (set.rate || 0) : 0) : ls.sheets * sets, unit: priced ? sheet : 1 + ls.percent / 100 };
}
/* designs with near quantities share a sheet, the others get their own: fewer sheets against more plates and more trial sheets.
   Every way of cutting the list, sorted by quantity, is weighed by what it costs; a layout is searched only when it could win */
async function spread(s, E, m, D, one, quick, grid) {
  const n = s.ds.length, order = s.ds.map((d, i) => i).sort((a, b) => enough(+s.ds[b].q, s) - enough(+s.ds[a].q, s));
  const { every, unit } = perSheet(s, E, m, D);
  const z = field(E, m, +s.gut || 0), room = z.W * z.H * (z.mirror ? 2 : 1), size = (i) => enough(+s.ds[i].q, s) * s.ds[i].w * s.ds[i].h;
  const single = (one?.need ?? sum(order, size) / room) * unit + every, step = single * EXTRA, limit = one ? (single + step) * 1.1 : Infinity;
  const known = new Map(), key = (a, b) => a + ":" + b, cost = (a, b) => (known.get(key(a, b))?.need ?? Math.ceil(sum(order.slice(a, b), size) / room)) * unit + every + step;
  const sheetOf = async (a, b, better) => {
    const ids = order.slice(a, b), sub = { ...s, ds: ids.map((i) => s.ds[i]) }, was = known.get(key(a, b)), r = await searched(sub, E, m, !better, { ms: better ? 500 : quick ? 50 : 120 });
    if (r?.stale) return true;
    const L = r?.L.map((p) => ({ ...p, d: ids[p.d] })), ct = r && ids.map((i) => L.reduce((c, p) => c + (p.d === i), 0)), need = r ? Math.max(...ids.map((i, k) => Math.ceil(enough(+s.ds[i].q, s) / ct[k]))) : Infinity;
    if (!was || need < was.need || (need === was.need && L && cutsOf(L) < cutsOf(was.L))) known.set(key(a, b), { need, L, sure: r?.sure });
    return false;
  };
  const search = async (list, better) => (await Promise.all(list.map(([a, b]) => sheetOf(a, b, better)))).some(Boolean);
  let late = false;
  const best = () => {
    const to = [{ v: 0, cut: [] }];
    for (let b = 1; b <= n; b++) for (let a = 0; a < b; a++) { if (b - a === n || !to[a]) continue; if (late && !known.has(key(a, b))) continue; const v = to[a].v + cost(a, b); if (!to[b] || v < to[b].v) to[b] = { v, cut: [...to[a].cut, [a, b]] }; }
    return to[n] || { v: Infinity, cut: [] };
  };
  const alone = order.map((i, k) => [k, k + 1]);
  if (grid) for (let a = 0; a < n; a++) for (let b = a + 1; b <= n; b++) known.set(key(a, b), { need: grid.runs(order.slice(a, b)), sure: true });
  else if ((!quick || !one) && (await search(alone))) return { stale: true };
  let way;
  const until = performance.now() + (quick ? 900 : 4000); // many designs have more ways than can be tried: then the best of those that were
  for (;;) {
    late = performance.now() > until;
    way = best();
    if (!(way.v < limit)) { way = null; break; }
    const open = way.cut.filter(([a, b]) => !known.has(key(a, b)));
    if (!open.length) break;
    if (await search(open)) return { stale: true };
  }
  const finish = (cut) => grid ? (cut.every(([a, b]) => known.get(key(a, b)).need < Infinity) ? cut.map(([a, b]) => ({ L: grid.fill(order.slice(a, b)) })) : null) : (cut.every(([a, b]) => known.get(key(a, b))?.L) ? cut.map(([a, b]) => ({ L: known.get(key(a, b)).L })) : null);
  if (way && !quick && (await search(way.cut.filter(([a, b]) => b - a > 1 && !known.get(key(a, b)).sure), true))) return { stale: true };
  return { split: way && finish(way.cut), each: (quick && one) || (way && way.cut.length === n) ? null : finish(alone) };
}
const EXTRA = 0.01; // one more file and one more pile to handle: worth it only when it saves more than this share

export function money(R, s, D) {
  const m = R.m, cover = s.kind === "book" && s.bk.cover ? D.media.find((x) => x.item_code === s.bk.cover) : null;
  const roll = s.kind === "roll", book = s.kind === "book", ls = lossOf(s, R.E), sets = plateSets(R.E, s.kind), good = R.need, covers = cover ? R.input.copies : 0;
  const spoiled = (n) => Math.ceil(+((n * ls.percent) / 100).toFixed(6)), papers = sets > 1 && book ? R.sig - (cover ? 1 : 0) : 1, forms = R.forms?.length || 1;
  const take = (n, times) => { const setup = ls.sheets * times, spoil = spoiled(n); return { good: n, setup, spoil, need: n + setup + spoil }; };
  if (roll) {
    const setup = (R.W * (ls.start + ls.end)) / 1e6, spoil = (R.area * ls.percent) / 100;
    R.take = { good: R.area, setup, spoil }; R.draw = R.area + setup + spoil; R.use = Math.ceil(+(R.draw * 1000).toFixed(8)) / 1000; R.all = R.draw;
  } else {
    R.take = take(good, book ? sets * papers : jobSets(s, R.E, forms)); R.use = R.draw = R.take.need;
    if (cover) { R.takeCover = take(covers, sets); R.cov = R.takeCover.need; }
    R.all = ((R.use + (R.cov || 0)) * R.W * R.H) / 1e6;
  }
  const t = R.take, c = R.takeCover, rate = m.rate, priced = !m.virt && rate != null && !(cover && cover.rate == null);
  R.ls = ls; R.lost = t.setup + t.spoil + (c ? c.setup + c.spoil : 0);
  R.mcost = m.virt ? 0 : priced ? rate * R.draw + (cover ? cover.rate * R.cov : 0) : null;
  R.lcost = priced ? rate * (t.setup + t.spoil) + (c ? cover.rate * (c.setup + c.spoil) : 0) : 0;
  R.scost = s.where === "out" ? +(s.r || 0) * { job: 1, piece: R.want, sheet: roll ? 0 : good + covers, area: R.area }[s.b] : 0;
  // plates and fixed make-ready of our own offset press. A plan approved before this was counted keeps its figures.
  const set = R.E.off && s.where === "in" && !(s.hand && !s.hand.job.loss && !s.ls) ? D.plates?.[R.E.mc?.id] : null, plates = set ? set.plates * (book ? sets * R.sig : jobSets(s, R.E, forms)) : 0;
  R.plates = set ? { n: plates, rate: set.rate, base: set.base, cost: plates && set.rate == null ? null : set.base + plates * (set.rate || 0) } : null;
  R.cost = R.mcost == null || R.plates?.cost === null ? null : R.mcost + R.scost + (R.plates?.cost || 0);
  R.short = m.virt ? 0 : Math.max(0, +(R.use - m.available).toFixed(3)) || (cover && cover.available < R.cov ? R.cov - cover.available : 0);
  for (const a of R.alts || []) if (a.m) money(a, s, D);
  return R;
}

/* ---- booklets: one open spread on each sheet, folded and stapled ---- */
export function imposeBook(input) {
  const { pageCount, copies, pageWidthMm: w, pageHeightMm: h, sheetWidthMm: W, sheetHeightMm: H, bleedMm: b, margins: g, binding } = input;
  const sw = 2 * w + 2 * b, sh = h + 2 * b, uw = W - g.left - g.right, uh = H - g.top - g.bottom;
  const straight = sw <= uw + 0.001 && sh <= uh + 0.001, turned = sh <= uw + 0.001 && sw <= uh + 0.001;
  if (!straight && !turned) return null;
  const turn = !straight, a = turn ? sh : sw, c = turn ? sw : sh, P = Math.ceil(pageCount / 4) * 4;
  const side = (x, y) => (binding === "left" ? [x, y] : [y, x]);
  return { P, sig: P / 4, turn, spread: { x: g.left + (uw - a) / 2, y: g.top + (uh - c) / 2, w: a, h: c },
    sheets: Array.from({ length: P / 4 }, (_, i) => ({ front: side(P - 2 * i, 2 * i + 1), back: side(2 * i + 2, P - 2 * i - 1) })), total: (P / 4) * copies };
}
function bookInput(s, E, m) {
  const [t, b, r, l] = safe(E), B = s.bk;
  return { pageCount: Math.round(B.p), copies: Math.round(B.q), pageWidthMm: +B.w, pageHeightMm: +B.h, sheetWidthMm: m.width_mm, sheetHeightMm: m.height_mm, bleedMm: oneBleed(E.bl) ?? 0,
    margins: { top: t, bottom: b, left: l, right: r }, binding: B.side };
}
function bookResult(s, E, m, input) {
  const plan = imposeBook(input), cover = !!s.bk.cover;
  if (!plan) return null;
  const inner = (plan.sig - (cover ? 1 : 0)) * input.copies, cov = cover ? input.copies : 0, W = m.width_mm, H = m.height_mm;
  return { kind: "book", W, H, L: [], book: plan, input, per: 1, sig: plan.sig, P: plan.P, blank: plan.P - input.pageCount, need: inner, cov, use: inner, E, m, made: [input.copies], want: input.copies, got: input.copies,
    area: ((inner + cov) * W * H) / 1e6, waste: 1 - (2 * input.pageWidthMm * input.pageHeightMm) / (W * H) };
}

/* ---- one layout on one known material ---- */
const fix = (t, f, open) => ({ t, f, open });
const iso = (t) => "\u2066" + t + "\u2069";
/* can one piece be printed at all? plain arithmetic, so the page can say why not and offer a way out */
function room(d, E, m, kind, gut) {
  const B = sidesOf(d.bl ?? E.bl), fit = (w, h, W, H) => w + B.left + B.right <= W + 0.001 && h + B.top + B.bottom <= H + 0.001;
  const { W, H } = field(E, kind === "roll" ? { ...m, height_mm: m.height_mm || ROLL_LENGTH } : placed(m, E), gut);
  return { W, H, ok: (d.o !== "turn" && fit(+d.w, +d.h, W, H)) || (d.o !== "plain" && fit(+d.h, +d.w, W, H)) };
}
const fits = (s, E, m) => (s.kind === "book" ? !!imposeBook(bookInput(s, E, placed(m, E))) : s.ds.every((d) => room(d, onRoll(s, E, m), m, s.kind, +s.gut || 0).ok));
function wayOut(s, E, m, D) {
  const out = [], roll = s.kind === "roll";
  if (s.grip && s.grip !== E.auto.grip) out.push(fix("المسكة كما في الماكينة", (x) => { x.grip = null; }));
  if (s.media && D.media.some((x) => x.item_code !== m.item_code && D.groupOf[x.item_code] === s.mt && stockFor(s, D).includes(x) && fits(s, E, x))) out.push(fix("اترك المقاس للنظام", (x) => { x.media = ""; }));
  if (!m.virt && s.where === "in") { // another machine that takes the chosen material
    const mine = D.media.filter((x) => D.groupOf[x.item_code] === s.mt), p = machinesFor(s.kind, D).find((k) => k.id !== s.mach && k.kind === E.tech && mine.some((x) => feeds(x, k) && fits(s, eff({ ...s, mach: k.id, mg: null, pn: null, bar: null, grip: null }, D), x)));
    if (p) out.push(fix("اطبعها على " + p.name, (x) => { x.mach = p.id; x.media = ""; x.mg = x.pn = x.bar = x.grip = null; }));
  }
  if (!m.virt) { // the closest other material: same kind of paper first, then the nearest weight
    const mine = D.media.find((x) => D.groupOf[x.item_code] === s.mt)?.group || [], far = (x) => (x.group[0] !== mine[0] || x.group[1] !== mine[1]) * 1000 + Math.abs((x.group[2] || 0) - (mine[2] || 0));
    const other = stockFor(s, D, true).filter((x) => D.groupOf[x.item_code] !== s.mt && fits(s, E, x)).sort((a, b) => (b.available > 0) - (a.available > 0) || far(a) - far(b) || a.width_mm * (a.height_mm || 1) - b.width_mm * (b.height_mm || 1))[0];
    if (other) out.push(fix("استعمل \u2068" + other.item_name + "\u2069", (x) => { x.mt = D.groupOf[other.item_code]; x.media = ""; }));
  }
  if (E.flip === "bas" || E.flip === "dp") out.push(fix("ألواح لكل وجه", (x) => { x.flip = "rv"; }));
  return out.slice(0, 3);
}
async function layout(s, E0, m, D, u, quick) {
  const E = onRoll(s, E0, m);
  let R = await layoutOn(s, E, placed(m, E), D, u, quick);
  if (R.blocks && s.kind === "roll" && (s.mg?.[2] == null) !== (s.mg?.[3] == null)) { // blocks are centred between the margins: close the free side
    const right = s.mg[2] != null, [a, z] = span(R), other = low3(R.W - (z - a) - E.mg[right ? 2 : 3]);
    const mg = [E.mg[0], E.mg[1], right ? E.mg[2] : other, right ? other : E.mg[3]], next = other >= 0 && await layoutOn({ ...s, mg }, { ...E, mg }, m, D, u, quick);
    if (next?.stale) return next;
    if (next && !next.err && next.H <= R.H + 0.01) R = next;
  }
  return R.err || R.stale ? R : Object.assign(R, { m }); // the stock item keeps its own way of writing the size
}
async function layoutOn(s, E, m, D, u, quick) {
  const size = (w, h) => iso(u.f(w) + (h ? "×" + u.f(h) : "") + " " + u.n);
  if (!(m.width_mm > 0 && (m.height_mm > 0 || m.kind === "roll"))) return { err: "اكتب مقاس خامة المورد.", fix: [] };
  if (s.kind === "book") {
    const B = s.bk;
    if (!(B.w > 0 && B.h > 0 && B.p > 0 && B.q > 0)) return { err: "اكتب عدد الصفحات ومقاسها وعدد النسخ.", fix: [] };
    if (B.p > 512) return { err: "الحد الأقصى 512 صفحة في الكتيّب الواحد.", fix: [] };
    if (B.cover && B.p <= 4) return { err: "كتيّب من 4 صفحات هو ورقة واحدة: لا غلاف منفصل فيه.", fix: [fix("نفس ورق الداخل", (x) => { x.bk.cover = ""; })] };
    return bookResult(s, E, m, bookInput(s, E, m)) || { err: "الصفحتان المفتوحتان أكبر من الورقة " + size(m.width_mm, m.height_mm) + ".", fix: wayOut(s, E, m, D) };
  }
  const big = s.ds.find((d) => !room(d, E, m, s.kind, +s.gut || 0).ok);
  if (big) {
    const r = room(big, E, m, s.kind, +s.gut || 0), name = s.ds.length > 1 && big.n ? "«" + big.n + "»" : "القطعة";
    return { err: s.kind === "roll" ? `${name} أعرض من اللفّة: المتاح للطباعة ${size(r.W)}.` : `${name} أكبر من مساحة الطباعة ${size(r.W, r.H)}${big.o === "auto" ? "، حتى بعد التدوير" : ""}.`, fix: wayOut(s, E, m, D) };
  }
  if (s.kind === "roll" && s.blk?.on && !s.blk.raw && s.ds.length === 1) {
    const { err, fix: way, cfg, made } = blockSize(s, E, m);
    if (err) return { err, fix: way };
    const R = totals(made, s, E, m);
    return withLength(Object.assign(R, { alts: [], blockCfg: cfg, blk: readBlocks(R, cfg) }), s, m, u);
  }
  const roll = s.kind === "roll", blocks = await blocksFor(s, E, m, D);
  if (roll && blocks) E = { ...E, mg: !autoBlocks(s, D) ? E.mg : E.mg.map((v, i) => (i < 2 || s.mg?.[i] != null ? v : Math.max(20, v))) };
  if (roll && !blocks) { // plain rows are easier to cut: they stay unless the search saves real length
    const plain = rollRows(s, E, m), tight = D.regular ? null : await searched(s, E, m, quick);
    if (tight?.stale) return { stale: true };
    const best = tight && (!plain || tight.H < plain.H * 0.998) ? tight : plain;
    return best ? withLength(totals(centred(best, s, E), s, E, m), s, m, u) : { err: "لا يتسع هذا العمل على الخامة المختارة.", fix: wayOut(s, E, m, D) };
  }
  const main = question(s, E, m, blocks), many = s.ds.length > 1;
  const single = !roll && !many && !s.fixOn && !quick && s.ds[0].o === "auto" && +s.ds[0].w !== +s.ds[0].h;
  const grid = !D.studioOnly && alike(s) ? await gridOf(s, E, m, quick) : null, everyone = s.ds.map((d, i) => i);
  if (grid) return grid.stale ? { stale: true } : severals(s, E, m, D, grid.runs(everyone) < Infinity ? [{ L: grid.fill(everyone), W: grid.W, H: grid.H }] : [], quick, grid);
  const own = roll || D.studioOnly ? null : await searched(s, E, m, quick);
  if (own?.stale) return { stale: true };
  // several designs: the studio is asked only when our answer is not already the best possible
  // the studio folds a sheet by its shape, not by its gripped edge: those layouts are only ours
  const alone = E.off && (E.flip === "bas" || E.flip === "dp") && m.width_mm <= m.height_mm, skip = alone || (own && many && (quick || own.sure || s.fixOn));
  const [calc, ...others] = await Promise.all([skip ? {} : ask(main.state, main.machine, own ? SHEET_BUDGET : BUDGET), ...(single && !alone ? ["horizontal", "vertical"].map((t) => { const q = question(s, E, m, blocks, { turn: t }); return ask(q.state, q.machine); }) : [])]);
  if (calc.stale) return { stale: true };
  const theirs = calc.result && calc.result.ok !== false && calc.result.placed?.length ? fromEngine(calc.result, s, E) : null;
  if (!theirs && !own && (roll || !many || s.fixOn)) {
    if (calc.late) return { err: "احتاج هذا الترتيب وقتًا أطول من المعتاد.", fix: [fix("حاول من جديد", () => {}, "again")] };
    if (calc.broken) return { err: "لم يعمل محرك الحساب. حدّث الصفحة ثم أعد المحاولة.", fix: [fix("حاول من جديد", () => {}, "again")] };
    if (s.fixOn && alone && s.ds.some((d) => d.fx % 2)) return { err: "الورقة تُقلب على وسطها، فعدد كل تصميم يجب أن يكون زوجيًا.", fix: [fix("اجعله زوجيًا", (x) => x.ds.forEach((d) => { d.fx += d.fx % 2; })), fix("ارجع إلى الحساب التلقائي", (x) => { x.fixOn = 0; })] };
    if (s.fixOn) { const best = calc.failure?.suggestion?.perGroup; return { err: s.ds.length > 1 ? "الأعداد التي حددتها لا تتسع على الورقة." : "العدد الذي حددته لا يتسع على الورقة.", fix: [...(best && Object.keys(best).length === s.ds.length ? [fix("اجعلها " + s.ds.map((d) => best[d.id]).join(" · "), (x) => x.ds.forEach((d) => { d.fx = best[d.id] || 1; }))] : []), fix("ارجع إلى الحساب التلقائي", (x) => { x.fixOn = 0; })] }; }
    if (blocks) return { err: calc.message || "القطعة لا تتسع في البلوك.", fix: [fix("ألغِ التقسيم", (x) => { x.blk = { ...blockForm(), on: 0 }; }), fix("اترك مقاس البلوك للنظام", (x) => { x.blk = blockForm(); })] };
    return { err: calc.message || (s.ds.length > 1 ? "التصاميم معًا لا تتسع على خامة واحدة." : "لا يتسع هذا العمل على الخامة المختارة."), fix: wayOut(s, E, m, D) };
  }
  if (!roll && many) return severals(s, E, m, D, [theirs, own, ...(calc.variants || []).map((v) => (v.result?.placed?.length ? fromEngine(v.result, s, E) : null))], quick);
  // fewer sheets wins; at the same number, the layout that needs fewer cuts
  const sheets = (a) => { const n = totals({ ...a }, s, E, m); return n.miss ? Infinity : n.need + n.cuts * 1e-6; };
  const made = !theirs || (own && sheets(own) < sheets(theirs)) ? own : theirs;
  const alts = [{ key: "auto", ...made }];
  if (own && theirs && made === own) alts.push({ key: "studio", label: "أبسط قصًا", ...theirs });
  others.forEach((o, i) => { if (o.result?.placed?.length) alts.push({ key: ["horizontal", "vertical"][i], ...fromEngine(o.result, s, E) }); });
  const shape = (a) => a.L.length + ":" + a.L.map((p) => p.t).sort().join(""), seen = new Set();
  const list = alts.map((a) => totals({ ...a }, s, E, m)).filter((a) => { const k = shape(a) + a.need; if (a.miss && a.key !== "auto") return false; return !seen.has(k) && seen.add(k); });
  const R = list.find((a) => a.key === s.alt) || list[0];
  return withLength(Object.assign({ ...R }, { alts: list, blockCfg: blocks, ...(blocks && R.blocks && { blk: readBlocks(R, blocks) }) }), s, m, u);
}
/* several designs: all on one sheet, or spread over a few different sheets, whichever costs less altogether */
async function severals(s, E, m, D, found, quick, grid) {
  const free = !quick && !s.fixOn && !(grid && s.ds.length > grid.n), whole = free ? await searched(s, E, m, true, { ms: 500, whole: true }) : null;
  if (whole?.stale) return { stale: true };
  const singles = [...found, whole].filter(Boolean).map((a) => totals({ ...a }, s, E, m)).filter((a) => !a.miss), first = (list, f) => list.reduce((a, b) => (!a || f(b) < f(a) ? b : a), null);
  const one = first(singles, (a) => a.need + a.cuts * 1e-6);
  const more = s.fixOn ? {} : await spread(s, E, m, D, one, quick, grid);
  if (more.stale) return { stale: true };
  const [split, each] = [more.split, more.each].map((p) => p && money(spreadTotals(p, s, E, m), s, D));
  if (one) money(one, s, D);
  else if (!split && !each) return { err: "التصاميم معًا لا تتسع على خامة واحدة.", fix: wayOut(s, E, m, D) };
  // without the price of its plates, another set of them cannot be weighed: the page then offers it, and does not choose it
  const blind = E.off && (s.where === "out" || !D.plates?.[E.mc?.id] || one?.plates?.cost === null), worth = (a) => (a.cost > 0 && (one || a).cost > 0 ? a.cost : a.all) * (1 + EXTRA * ((a.forms?.length || 1) - 1));
  const exactly = (g) => {
    const { unit, every } = perSheet(s, E, m, D), forms = g.exact(unit, every + unit * (one?.need || 100) * EXTRA);
    return forms && Object.assign(money(forms.length > 1 ? spreadTotals(forms, s, E, m) : totals({ L: forms[0].L, W: g.W, H: g.H, blocks: null }, s, E, m), s, D), { free: sum(forms, (f) => f.free) });
  };
  const exact = grid && (s.ex || !quick) ? exactly(grid) : null; // no card over and no card missing: chosen when asked for, or when it costs nothing more
  const row = grid && !quick && straight(s, E, m), even = row && (await gridOf(s, E, m, quick, row));
  const list = [!(blind && exact?.forms) && exact, one, split, each].filter(Boolean), cheap = blind && one ? one : first(list, worth), best = (s.ex && exact) || cheap, alts = [Object.assign({ ...best }, { key: "auto" })], shape = (a) => a.need + ":" + a.cuts + ":" + (a.forms?.length || 1) + ":" + a.got, seen = new Set([shape(best)]);
  const idle = (a) => s.ex && a.got > best.got && a.need >= best.need && a.cuts >= best.cuts && !(a.cost < best.cost); // pieces left over for nothing
  const add = (key, a) => { if (a && !seen.has(shape(a)) && (key === s.alt || !idle(a))) { seen.add(shape(a)); alts.push(Object.assign({ ...a }, { key })); } };
  add("one", one); add("split", split); if (exact && worth(exact) <= worth(cheap) * 1.5) add("exact", exact);
  if (even && even.n <= grid.n) { const a = exactly(even); if (a && a.cuts < best.cuts * 0.95 && worth(a) <= worth(best) * 1.5) add("straight", a); }
  if (each && worth(each) <= worth(best) * 1.5) add("each", each);
  const easy = one && first(singles.filter((a) => a.need <= one.need * 1.25), (a) => a.cuts);
  if (easy && easy.cuts < one.cuts * 0.9) add("easy", easy);
  if (whole) { const w = totals({ ...whole }, s, E, m); if (!w.miss && one && w.need <= one.need * 1.25) add("whole", w); }
  const R = alts.find((a) => a.key === s.alt) || alts[0];
  // asked for exact numbers: say what they cost more than the cheapest way, or that they cannot be had
  const fair = s.ex && { more: exact ? Math.max(0, exact.need - cheap.need) : 0, cost: exact?.cost > 0 && cheap.cost > 0 ? Math.max(0, exact.cost - cheap.cost) : null, none: !exact };
  return Object.assign({ ...R }, { alts, blockCfg: null, fair });
}
/* a feed longer than the roll itself cannot be approved: say it here, before the server does */
function withLength(R, s, m, u) {
  const ls = lossOf(s, R.E), ends = ls.start + ls.end;
  if (s.kind === "roll" && !m.virt && m.height_mm && R.H + ends > m.height_mm + 0.006) { const n = Math.max(2, Math.ceil(R.H / Math.max(1, m.height_mm - ends))); return { err: `طول السحب ${iso(u.f(r4(R.H + ends)) + " " + u.n)}${ends ? " مع ما يضيع أوله وآخره" : ""} أكبر من طول اللفّة ${iso(u.f(m.height_mm) + " " + u.n)}.`, fix: s.ds.length === 1 && s.ds[0].q > n ? [fix(`اجعل الكمية ${Math.floor(s.ds[0].q / n)} واطبعها ${n === 2 ? "مرتين" : n + " مرات"}`, (x) => { x.ds[0].q = Math.floor(x.ds[0].q / n); })] : [] }; }
  return R;
}

/* ---- the whole job: choose the size when it is automatic, then lay out ---- */
export const better = (a, b) => (a.R.short > 0) - (b.R.short > 0) || (a.R.cost == null) - (b.R.cost == null) || (a.R.cost ?? 0) - (b.R.cost ?? 0) || a.R.all - b.R.all || a.R.waste - b.R.waste;
export async function compute(s, D, u, quick) {
  if (s.hand) return money(fromSaved(s, D), s, D);
  const E = eff(s, D);
  if (s.where === "in" && !E.mc) return { err: machinesFor(s.kind, D).length ? "اختر الماكينة." : "لا ماكينة مسجّلة لهذه الطباعة.", fix: [fix("الماكينات", null, "mach")], E };
  if (s.kind !== "book" && s.ds.some((d) => !(d.w > 0 && d.h > 0 && d.q > 0))) return { err: s.ds.length > 1 ? "اكتب المقاس والكمية لكل تصميم." : "اكتب مقاس القطعة والكمية لترى الرسم.", fix: [], soft: true, E };
  let m = null;
  if (ownMaterial(s)) m = supplied(s);
  else {
    if (!s.mt) return { err: "اختر الخامة لترى الرسم.", fix: [], soft: true, E };
    m = s.media && D.media.find((x) => x.item_code === s.media && D.groupOf[x.item_code] === s.mt);
    if (!m) {
      const list = stockFor(s, D);
      if (!list.length) return { err: "لا مقاس من هذه الخامة تقبله الماكينة.", fix: wayOut(s, E, { width_mm: 0, height_mm: 0 }, D), E };
      if (list.length === 1) m = list[0];
      else {
        const tried = await Promise.all(list.map(async (x) => ({ m: x, R: await layout({ ...s, alt: "auto" }, E, x, D, u, true) })));
        if (tried.some((x) => x.R.stale)) return { stale: true };
        const good = tried.filter((x) => !x.R.err).map((x) => ({ m: x.m, R: money(x.R, s, D) })).sort(better);
        m = good[0]?.m || list.sort((a, b) => b.width_mm * (b.height_mm || 1) - a.width_mm * (a.height_mm || 1))[0];
      }
    }
  }
  const R = await layout(s, E, m, D, u, quick);
  if (R.err || R.stale) return { E, m, ...R };
  R.auto = !s.media && !m.virt;
  return money(R, s, D);
}
/* every size of the material (or of all materials), solved on the current machine or on the first one that takes it */
export function compare(s, D, u, all, each) {
  const now = D.presses.find((p) => p.id === s.mach), inside = s.where === "in";
  const list = D.media.filter((m) => (m.kind === "roll") === (s.kind === "roll") && (all || D.groupOf[m.item_code] === s.mt));
  return Promise.all(list.map(async (m) => {
    const mc = !inside ? null : now && feeds(m, now, s.grip) ? now : machinesFor(s.kind, D).find((p) => feeds(m, p));
    if (inside && !mc) return each({ m, no: "أكبر من كل الماكينات" });
    const c = { ...copyJob(s), hand: null, alt: "auto", src: "stock", mach: mc?.id || s.mach, mt: D.groupOf[m.item_code], media: m.item_code, ...(mc && mc !== now && { mg: null, pn: null, bar: null, grip: null, ls: null }) };
    if (c.bk.cover === m.item_code) c.bk.cover = "";
    const R = await compute(c, D, u, true);
    if (!R.stale) each({ m, mc, R, no: R.err ? "لا يتسع للعمل" : "" });
  }));
}

const other = (grip) => (grip === "long" ? "short" : "long");
/* ---- suggestions: each one is really worked out, and shown only when it saves something ---- */
export async function ideas(s, R, D, u, words) {
  const out = [], roll = s.kind === "roll", one = s.ds.length === 1;
  if (R.err || s.hand || D.fixed) return out;
  const now = roll ? await compute(copyJob(s), D, u, true) : R; // rolls are compared with the same quick rows on both sides
  const spent = (x) => (roll ? x.H / 1000 : x.need), less = (x) => (roll ? `${(spent(now) - spent(x)).toFixed(2)} م أقل` : `${words(R.need - x.need, "sheet")} أقل`);
  const attempt = async (f) => { const c = copyJob(s); f(c); const r = await compute(c, D, u, true); return r.err || r.stale ? null : r; };
  const add = (t, d, f, more) => out.push({ t, d, f, ...more });
  if (s.media && !ownMaterial(s)) { const f = (c) => { c.media = ""; }, r = await attempt(f); if (r && r.m !== R.m && r.cost != null && R.cost != null && r.cost < R.cost * 0.99) add("اترك المقاس للنظام", { save: R.cost - r.cost }, f); }
  const split = !R.forms && R.alts?.find((a) => a.key === "split"); // chosen by the page itself when the plates have a price
  if (split && split.need <= R.need * 0.9) add(`وزّعها على ${words(split.forms.length, "form")}`, `${words(R.need - split.need, "sheet")} أقل` + (R.E.off ? `، مقابل ${words((D.plates?.[R.E.mc?.id]?.plates || 4) * (jobSets(s, R.E, split.forms.length) - jobSets(s, R.E, 1)), "plate")} زيادة` : ""), (c) => { c.alt = "split"; });
  if (s.kind !== "book") {
    if (s.ds.some((d) => d.o !== "auto")) { const f = (c) => c.ds.forEach((d) => { d.o = "auto"; }), r = await attempt(f); if (r && spent(r) < spent(now) * 0.99) add("اترك الاتجاه للنظام", less(r), f); }
    const alike = roll ? null : oneEdge(s); // one cut instead of two, only where the colour is the same on both sides of it
    if (!roll && !s.one && !s.fixOn && alike !== false) { const f = (c) => { c.one = 1; for (const d of c.ds) d.bm = "per"; }, r = await attempt(f), fewer = r ? R.cuts - r.cuts : 0;
      if (r && r.need <= R.need && (r.need < R.need * 0.985 || fewer >= Math.max(2, R.cuts * 0.1))) add("قصّة واحدة بين القطع بدل قصّتين", [r.need < R.need ? less(r) : "", fewer > 0 ? `${words(fewer, "cut")} أقل` : ""].filter(Boolean).join("، ") + (alike ? ". لون الحواف واحد في ملفاتك" : ". يصلح إن كان لون الحواف واحدًا"), f); }
    // colours that differ from one design to the next: the copies of each may still share their cut
    const own = s.ds.map((d) => oneEdge(s, d)), open = (d, i) => d.bm === "per" && own[i] !== false && (roll || own[i]) && Object.values(sidesOf(d.bl ?? R.E.bl)).some(Boolean);
    if (R.kind !== "blk" && (roll || (!s.one && !s.fixOn && alike === false)) && s.ds.some(open)) { const f = (c) => c.ds.forEach((d, i) => { if (open(d, i)) d.bm = "outer"; }), r = await attempt(f), fewer = r && !roll ? R.cuts - r.cuts : 0;
      if (r && (roll ? spent(r) < spent(now) * 0.985 : r.need <= R.need && (r.need < R.need * 0.985 || fewer >= Math.max(2, R.cuts * 0.1)))) add("قصّة واحدة بين نسخ التصميم نفسه", [spent(r) < spent(now) ? less(r) : "", fewer > 0 ? `${words(fewer, "cut")} أقل` : ""].filter(Boolean).join("، ") + (s.ds.every((d, i) => !open(d, i) || own[i]) ? ". لون حوافه واحد في ملفك" : ". يصلح إن كان لون الحواف واحدًا"), f); }
    if (R.E.flip === "rv" && R.E.off) { const f = (c) => { c.flip = "bas"; }, r = await attempt(f); const n = D.plates?.[R.E.mc?.id]?.plates || 4, known = R.plates && r?.cost != null && R.cost != null;
      if (r && (known ? r.cost < R.cost * 0.99 : r.need <= R.need * 1.15)) add("اطبع الوجهين بالألواح نفسها", known ? { save: R.cost - r.cost, why: `: ${n} ألواح بدل ${2 * n}` } : `${n} ألواح بدل ${2 * n}، بنفس الجودة`, f); }
    if (R.E.off && R.kind === "sheet" && !s.fixOn && !(R.E.mc && !feeds(R.m, R.E.mc, other(R.E.grip)))) { const f = (c) => { c.media = c.media || (c.src === "stock" || c.where === "in" ? R.m.item_code : ""); c.grip = other(R.E.grip); }, r = await attempt(f); if (r && r.need < R.need) add("المسكة على الضلع " + (R.E.grip === "long" ? "القصير" : "الطويل"), less(r) + ". تأكد أن ماكينتك تقبلها", f); }
    if (R.kind === "blk" && one && s.blk?.on && !s.blk.raw) { // a slightly longer block often saves whole gaps
      let best = null;
      for (let n = Math.max(1, Math.floor(R.blk.py * 0.7)); n <= Math.ceil(R.blk.py * 1.4); n++) {
        const blk = { ...s.blk, by: "p", py: n }, z = n === R.blk.py ? {} : blockSize({ ...s, blk }, R.E, R.m);
        if (z.made && z.cfg.lengthMm <= Math.max(1000, R.blk.h) && z.made.H < (best ? best.H - 1 : R.H * 0.98)) best = { H: z.made.H, n, blk };
      }
      if (best) add(`${best.n} قطع على طول البلوك بدل ${R.blk.py}`, `${((R.H - best.H) / 1000).toFixed(2)} م أقل في السحب`, (c) => { c.blk = best.blk; }, { rows: best.n });
    }
    if (R.kind === "roll" && one && s.ds[0].q >= 300 && R.H > 2000) add("قسّم السحب إلى بلوكات 1 م", "أسهل في القص والحمل", (c) => { c.blk = blockForm(); });
  }
  return out.slice(0, 3);
}

/* ---- the nearest quantities that leave nothing unused: a little more, or a little less ----
   "more" fills the media this job takes anyway. "less" (at most `max`, a share of the order) saves a sheet or a row.
   With blocks, other numbers of pieces along the block are tried too. Each answer is laid out again before it is shown. */
export async function quantities(s, R, D, u, max = 0.1) {
  if (R.err || s.hand || D.fixed || s.kind === "book" || s.short > 0 || s.ex || s.box > 0 || !(max > 0)) return null;
  const roll = s.kind === "roll", q = s.ds.map((d) => Math.max(1, Math.round(+d.q))), sheets = R.kind === "sheet", one = s.ds.length === 1, size = (r) => (roll ? r.H : r.need), step = roll ? 1 : Math.max(0.5, R.need * 0.01), all = sum(q, (n) => n);
  const change = (to, blk) => (c) => { c.ds.forEach((d, i) => { d.q = to[i]; }); if (blk) c.blk = { ...blk }; };
  const trial = async (to, blk, quick = true) => { const c = copyJob(s); change(to, blk)(c); if (!ownMaterial(s)) c.media = R.m.item_code; const r = await compute(c, D, u, quick); return r.err || r.stale ? null : r; };
  // laid out with that quantity, and really no longer (or really shorter) than now
  const made = async (dir, to, blk) => {
    if (to.some((n) => n < 1 || n > 1e6) || to.every((n, i) => n === q[i]) || (dir < 0 && to.some((n, i) => q[i] - n > q[i] * max))) return null;
    for (const quick of [true, false]) { const r = await trial(to, blk, quick); if (r && (dir < 0 ? size(r) <= size(R) - step : size(r) <= size(R) + 0.01) && (r.kind === "blk" && one ? r.got === to[0] : r.got >= sum(to, (n) => n))) return { dir, to, blk, R: r }; }
    return null;
  };
  let up = null, down = null;
  if (R.kind === "blk" && s.ds.length === 1 && s.blk?.on && !s.blk.raw) {
    const now = R.blk.py, list = [], most = Math.max(1000, R.blk.h);
    for (const n of [now, ...Array.from({ length: Math.ceil(now * 1.4) }, (_, i) => i + 1).filter((n) => n !== now && n >= Math.floor(now * 0.7))]) {
      const blk = { ...s.blk, by: "p", py: n, ny: null, full: 1 }, z = blockSize({ ...s, blk }, R.E, R.m), g = z.cfg?.manualGrid;
      if (z.err || g.rows !== n || (n !== now && z.cfg.lengthMm > most)) continue;
      const row = g.cols * n * z.cfg.columns, lines = z.made.blocks.length / z.cfg.columns, line = z.cfg.lengthMm + z.cfg.gapMm;
      for (let k = lines; k > 0 && q[0] - row * k <= q[0] * max; k--) list.push({ n, blk: { ...s.blk, by: "p", py: n, ny: null }, q: row * k, H: z.made.H - (lines - k) * line });
    }
    const other = (x) => (x.n === now ? 1 : 0.98), sorted = (a, cost) => a.map((x) => [cost(x), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]); // another block only for a real gain
    const more = sorted(list.filter((x) => x.q >= q[0] && (x.n === now || x.q - q[0] <= q[0] * max) && x.H <= R.H + 0.5), (x) => x.H / other(x) + x.q * 1e-6);
    const less = sorted(list.filter((x) => x.q < q[0] && x.H < Math.min(R.H, more[0]?.H ?? R.H) - 1), (x) => x.H / x.q / (R.H / q[0]) / other(x) + (q[0] - x.q) / q[0]);
    const use = async (dir, x) => { const kept = x.n === now && s.blk.by !== "n" ? await made(dir, [x.q]) : null; return kept && kept.R.blk.py === now ? kept : made(dir, [x.q], x.blk); };
    const same = async (x) => { const r = await trial(q, x.blk); return r && r.got === q[0] && r.H < R.H ? { dir: 0, to: q, blk: x.blk, R: r } : null; }; // the ordered quantity itself fills another block
    // another quantity may turn the pieces, so the next best is tried when one does not come out as counted
    const first = async (dir, a) => { for (const x of a.slice(0, 8)) { if (x.q === q[0] && x.n === now) return null; const m = x.q === q[0] ? await same(x) : await use(dir, x); if (m) return m; } return null; };
    up = await first(1, more); down = await first(-1, less);
  } else if (sheets) {
    let per = R.ct;
    if (s.ds.length === 1 && !s.fixOn) { const r = await trial([1e6]); if (r && r.per > per[0]) per = [r.per]; } // what a full sheet holds
    up = await made(1, one ? per.map((n) => n * R.need) : R.made);
    if (s.ds.length > 1 && !s.fixOn) for (const part of [max, max / 2]) { // several designs: is there still room for more of each?
      const r = await trial(q.map((n) => Math.ceil(n * (1 + part))));
      if (r && r.need <= R.need && r.got > sum(up ? up.to : R.made, (n) => n)) { up = await made(1, r.forms ? r.made : r.ct.map((n) => n * R.need)) || up; break; }
    }
    if (R.need > 1) down = await made(-1, q.map((n, i) => Math.min(n, one ? per[i] * (R.need - 1) : R.made[i] - per[i])));
  } else {
    const at = {}, wide = q.map(() => 1); // pieces side by side in a full row
    for (const p of R.L) { const k = p.d + ":" + Math.round(p.y * 10); at[k] = (at[k] || 0) + 1; wide[p.d] = Math.max(wide[p.d], at[k]); }
    up = await made(1, q.map((n, i) => Math.ceil(n / wide[i]) * wide[i])); down = await made(-1, q.map((n, i) => Math.floor(n / wide[i]) * wide[i] || n));
  }
  const filled = R.got === all; // nothing to repair: only a clear gain is worth recommending
  const out = [up, down].filter((x) => x && (x.dir >= 0 || x.R.area / sum(x.to, (n) => n) < (R.area / all) * 0.9999)).map((x) => {
    const total = sum(x.to, (n) => n), by = Math.abs(total - all);
    return { dir: x.dir, by, total, parts: x.to.map((n, i) => ({ i, by: n - q[i], to: n })).filter((p) => p.by), rows: x.R.kind === "blk" ? x.R.blk.py : 0, blocks: x.R.blocks?.length || 0, size: size(x.R), waste: x.R.waste, each: x.R.cost == null ? null : x.R.cost / total,
      worth: (x.R.area / total) / (R.area / all) + (0.5 * by) / all, f: change(x.to, x.blk) };
  });
  const best = out.reduce((a, x) => (x.by <= all * max && x.worth < (a?.worth ?? (filled ? 0.97 : 0.9999)) ? x : a), null);
  if (best) best.best = true;
  return { list: out, size: size(R), rows: R.kind === "blk" ? R.blk.py : 0, blocks: R.blocks?.length || 0, each: R.cost == null ? null : R.cost / all, full: filled };
}

/* ---- the plan the server checks and keeps ---- */
export function toJob(s, R) {
  if (s.hand) { // the kept layout, with the files as they are now
    const job = s.hand.job, st = job.state?.stickers, own = st?.length === s.ds.length && s.ds.some((d, i) => JSON.stringify(fileKey(d)) !== JSON.stringify(fileKey(st[i])));
    return { ...job, ...(s.kind === "sheet" && s.ds.length > 1 && { sum_designs: 1 }), ...(s.ls && !ownMaterial(s) && { loss: cleanLoss(s.kind, s.ls) }), ...(own && { state: { ...job.state, stickers: st.map((k, i) => { const { file, back, cut, ...rest } = k; return { ...rest, ...filesOf(s.ds[i]) }; }) } }) };
  }
  const E = R.E, m = s.kind === "roll" ? R.m : { ...R.m, width_mm: R.W, height_mm: R.H }, extra = { way: s.way, short: s.short, over: s.over, ...(s.box > 0 && { box: s.box }), ...(s.ex && { ex: 1 }), ...(s.one && { one: 1 }), ...(s.grp && { grp: s.grp }), flip: s.flip, ...(s.kind === "roll" && { mg: s.mg }), media: s.media ? 1 : 0, faces: s.faces, ...(E.off && { grip: E.grip, pn: E.pn, bar: E.bar }) };
  const { state } = question(s, E, m, R.blockCfg, { full: true, turn: ["horizontal", "vertical"].includes(s.alt) ? s.alt : undefined });
  const common = { studio: 1, item_code: m.item_code, machine: E.mc?.name || "", sheet_width: m.width_mm, ...(!ownMaterial(s) && { loss: cleanLoss(s.kind, R.ls) }) };
  if (s.kind === "book") {
    const B = R.input;
    return { ...common, kind: "booklet", sheet_height: m.height_mm, designs: [[B.pageWidthMm, B.pageHeightMm, B.copies]], pieces: [], runs: R.book.total, book: B, mode: "quantity",
      state: { ...state, kind: "digital", booklet: B, method: "recto-verso", stickers: [{ ...state.stickers[0], name: s.ds[0]?.n || "", widthMm: B.pageWidthMm, heightMm: B.pageHeightMm, quantity: B.copies }], raqmi: extra } };
  }
  const roll = s.kind === "roll", rows = (L) => L.map((p) => { const d = s.ds[p.d], w = r4(+d.w), h = r4(+d.h); return [p.d, r4(p.x), r4(p.y), p.t ? h : w, p.t ? w : h, r4(p.b.right), r4(p.b.bottom), !!p.t, r4(p.b.left), r4(p.b.top)]; });
  return { ...common, kind: E.tech, sheet_height: roll ? R.H : m.height_mm, designs: s.ds.map((d) => [r4(+d.w), r4(+d.h), Math.round(+d.q)]), ...(!roll && s.ds.length > 1 && { sum_designs: 1 }), // the order line takes them all
    ...(R.forms ? { pieces: [], forms: R.forms.map((f) => ({ pieces: rows(f.L), runs: f.need })) } : { pieces: rows(R.L) }),
    runs: R.need, ...(roll && { roll_feed_version: 1, roll_design_version: 2, block_count: R.blocks?.length || 0 }), ...(!roll && s.short > 0 && { shortfall: s.short / 100 }), state: { ...state, raqmi: extra }, mode: state.calcMode };
}
/* jobs saved before the gripped edge was a choice drew an upright sheet with the grippers on its right */
const edges = (E) => (E.side ? [E.mg[0], E.mg[1], E.mg[2] + E.pn, E.mg[3]] : safe(E));
/* the grippers and the bar of a saved offset job, apart from the plain margins */
function gripOf(input, tech) {
  const x = input.state?.raqmi || {}, g = (input.kind === "booklet" ? input.book?.margins : input.state?.margins) || null, off = tech === "offset", in4 = g && [g.top || 0, g.bottom || 0, g.right || 0, g.left || 0], pince = input.kind === "offset" ? input.state?.pinceMm ?? null : null;
  if (!off || !x.grip) { // the old upright sheet is turned to enter by its gripped edge
    const up = off && input.sheet_width < input.sheet_height;
    return { mg: in4, now: in4 && up ? [in4[3], in4[2], in4[0], in4[1]] : in4, pn: input.kind === "booklet" ? 0 : pince, bar: null, grip: up && off ? "long" : null, side: up ? "right" : "" };
  }
  const bar = Math.min(x.bar || 0, in4?.[0] ?? 0), inside = input.kind === "booklet" || x.grip === "short", pn = inside ? Math.min(x.pn || 0, in4?.[1] ?? 0) : pince;
  const mg = in4 && [r4(in4[0] - bar), r4(in4[1] - (inside ? pn : 0)), in4[2], in4[3]];
  return { mg, now: mg, pn, bar, grip: x.grip, side: "" };
}
/* the same layout as the full editor's own engine would hand it over (printflow-studio/assets/given-layout.js) */
export function toGiven(s, R, job) {
  if (R.kind === "book" || R.kind === "blk") return null;
  const ids = (job.state?.stickers || []).map((d) => d.id), sheet = R.kind === "sheet", [t, b, r, l] = sheet ? edges(R.E) : R.E.mg, half = R.kind === "sheet" && ["bas", "dp"].includes(R.E.flip);
  return {
    placed: R.L.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h, rotated: !!p.t, groupId: ids[p.d], color: colorOf(p.d), bleed: { ...p.b } })),
    copiesPerSheet: R.per, sheetsNeeded: R.need, wastePercent: R.waste * 100, sheetWidthMm: R.W, sheetHeightMm: R.H, rotated: R.L.some((p) => p.t),
    printableArea: { x: l, y: t, w: R.W - l - r, h: R.H - t - b }, cutPattern: new Set(R.L.map((p) => p.d + ":" + p.t)).size > 1 ? "blocks" : "rows",
    ...(R.kind === "roll" && { rollFeeds: [{ start: 0, end: R.H }] }),
    ...(half && { gutterMm: R.E.flip === "bas" ? +s.gut || 0 : 0, flipAxis: !R.E.side === (R.E.flip === "bas") ? { axis: "vertical", position: R.W / 2, split: "width" } : { axis: "horizontal", position: R.H / 2, split: "height" } }),
  };
}
/* the calculator keeps its older, simpler plan: one design in regular rows on a roll */
export const toSimple = (s, R) => ({ item_code: R.m.item_code, width_mm: +s.ds[0].w, height_mm: +s.ds[0].h, qty: Math.round(+s.ds[0].q), side_mm: R.E.mg[2], lead_mm: R.E.mg[0], trail_mm: R.E.mg[1], gap_mm: R.E.gap, rotation: R.L[0]?.t ? "rotated" : "fixed" });

/* ---- back from a saved plan, or from the full editor ---- */
let handNo = 0;
const typedEdges = (v) => (Array.isArray(v) && v.length === 4 && v.some((n) => n != null) ? v.map((n) => (typeof n === "number" && n >= 0 && n <= 10000 ? n : null)) : null);
export function fromJob(input, D) {
  const state = input.state || {}, extra = state.raqmi || {}, book = input.kind === "booklet", roll = input.kind === "roll", run = input.execution || {};
  const kind = book ? "book" : roll ? "roll" : "sheet", stickers = state.stickers || [], tech = run.tech || (book ? "digital" : input.kind);
  const press = D.presses.find((p) => p.id === run.press) || D.presses.find((p) => p.kind === tech && p.name === input.machine) || (run.mode === "outside" ? null : D.presses.find((p) => p.kind === tech));
  const ways = D.ways.filter((w) => w.engine === kind);
  const way = ways.find((w) => w.name === extra.way) || ways.find((w) => press && w.press === press.id) || ways.find((w) => techOf(w, D.presses) === tech) || ways[0];
  const g = gripOf(input, tech), flip = { bascule: "bas", "double-pince": "dp" }[state.method] || "rv", blocks = state.rollBlocks;
  const s = newJob({
    way: way?.name || "", kind, mach: press?.id || "", faces: book || (state.method && state.method !== "recto") || extra.faces === 2 ? 2 : 1, flip, gut: state.gutterMm ?? 10,
    where: run.mode === "outside" ? "out" : "in", src: run.source || "supplier", sup: run.supplier || "", b: run.basis || "job", r: run.rate || 0,
    sm: [run.media_width || input.sheet_width || 320, run.media_height || input.sheet_height || 450], mt: D.groupOf[input.item_code] || "", media: input.item_code || "",
    ds: (input.designs || []).map((d, i) => { const k = stickers[i] || {}; return newDesign({ ...(k.id && { id: k.id }), n: k.name || "", w: d[0], h: d[1], q: d[2], o: ({ horizontal: d[0] > d[1] ? "plain" : "turn", vertical: d[0] > d[1] ? "turn" : "plain" })[k.orientation] || "auto",
      bl: k.bleed ? (oneBleed(k.bleed) ?? k.bleed) : null, gs: k.groupGapMm ?? null, bm: UNSHARE[k.bleedLayoutMode || state.bleedLayoutMode] || "per", fx: k.copiesPerSheet ?? null, raw: k, file: k.file || null, back: k.back || null, cut: k.cut || null }); }),
    mg: roll && "mg" in extra ? typedEdges(extra.mg) : g.now, pn: g.pn, bar: g.bar, grip: g.grip, fixOn: state.calcMode === "fixed" ? 1 : 0,
    short: Math.round((input.shortfall || 0) * 1000) / 10, over: extra.over ?? null, box: +extra.box || 0, ex: extra.ex ? 1 : 0, one: extra.one ? 1 : 0, grp: ["shape", "list"].includes(extra.grp) ? extra.grp : "", ls: input.loss ? cleanLoss(kind, input.loss) : null, gap: stickers[0]?.intraGapMm ?? null, blk: roll ? (blocks?.enabled ? { ...blockForm(), raw: blocks } : { ...blockForm(), on: 0 }) : null,
  });
  if (g.side) for (const d of s.ds) { d.o = { plain: "turn", turn: "plain" }[d.o] || d.o; d.bm = { h: "v", v: "h" }[d.bm] || d.bm; } // the sheet is turned, and its pieces with it
  if (!s.ds.length) s.ds = [newDesign()];
  if (book && input.book) { const B = input.book; s.bk = { p: B.pageCount, w: B.pageWidthMm, h: B.pageHeightMm, q: B.copies, side: B.binding, cover: input.cover_code || "" }; s.bl = B.bleedMm; }
  tidy(s, D);
  const { execution, cover_code, ...job } = input;
  s.hand = { id: ++handNo, job };
  return s;
}
/* ---- a saved montage: the draft as it was typed, or the approved layout ---- */
export function toSaved(s) {
  const same = s.hand?.job?.state?.stickers?.length === s.ds.length; // the files are already in the kept layout: once is enough
  return { s: same ? { ...s, ds: s.ds.map((d) => ({ ...d, raw: null })) } : s };
}
export function fromSavedJob(content, D, way) {
  if (content.job) { const s = fromJob(content.job, D); if (way && D.ways.some((w) => w.name === way && w.engine === s.kind)) s.way = way; return s; }
  const old = content.s, files = old.hand?.job?.state?.stickers || [], s = newJob({ ...old, sm: [...(old.sm || [320, 450])], bk: { ...newJob().bk, ...old.bk }, hand: old.hand ? { id: ++handNo, job: old.hand.job } : null });
  s.ds = old.ds.map((d, i) => newDesign({ ...d, raw: d.raw || files[i] || null, id: d.raw?.id || files[i]?.id || "d" + ++designNo }));
  // lists change while a draft waits
  if (way) s.way = way;
  if (!D.ways.some((w) => w.name === s.way && w.engine === s.kind)) s.way = D.ways.find((w) => w.engine === s.kind)?.name || "";
  if (s.where === "in" && !D.presses.some((p) => p.id === s.mach && !p.archived)) s.mach = usualMachine(D.ways.find((w) => w.name === s.way) || { engine: s.kind, name: "" }, D)?.id || "";
  if (!s.hand && s.media && !D.groupOf[s.media]) s.media = "";
  if (!s.hand && s.mt && !D.groups.some((g) => g.key === s.mt)) s.mt = "";
  return s;
}
/* figures and pieces for the list; the server reduces them, and works them out itself on approval */
export function toInfo(s, R, names) {
  const book = s.kind === "book", d = s.ds[0], base = { kind: s.kind, way: s.way, press: s.where === "in" ? s.mach : "", place: names.place, designs: s.ds.length, w: +(book ? s.bk.w : d.w), h: +(book ? s.bk.h : d.h), want: book ? +s.bk.q : sum(s.ds, (x) => +x.q) };
  if (!R || R.err) return { ...base, error: R?.err || "لم يكتمل الحساب" };
  return { ...base, item: names.item, flip: R.E.flip, width: R.W, height: R.H, per: R.per, use: R.use, cov: R.cov || 0, got: R.got, length: s.kind === "roll" ? R.H : 0, area: R.area, blocks: R.blocks?.length || 0, forms: R.forms?.length || 0,
    pages: R.P || 0, blank: R.blank || 0, bleed: R.input?.bleedMm || 0, waste: +(R.waste * 100).toFixed(1), pieces: R.L.filter((p) => p.y < 2.4 * R.W).slice(0, 5000).map((p) => [p.d, p.x, p.y, p.w, p.h]) };
}
export function drawLook(k, bw, bh) {
  if (!k?.w || !k.h) return "";
  const K = Math.min((bw - 2) / k.w, (bh - 2) / k.h), f = (n) => n.toFixed(1), W = k.w * K, H = k.h * K;
  let g = `<rect x="1" y="1" width="${f(W)}" height="${f(H)}" fill="#fff" stroke="#33475B"/>`;
  for (const [d, x, y, w, h, n, dx, dy] of k.p) for (let i = 0; i < n; i++) g += `<rect x="${f(1 + (x + i * dx) * K)}" y="${f(1 + (y + i * dy) * K)}" width="${f(w * K)}" height="${f(Math.max(0.5, Math.min(h, k.h - y - i * dy) * K))}" fill="${colorOf(d)}2E" stroke="#0B1F2E" stroke-width="${Math.min(w, h) * K < 5 ? 0.12 : bw < 100 ? 0.5 : 1}"/>`;
  if (k.cut) g += `<path d="M1 ${f(1 + H)}h${f(W)}" stroke="#fff" stroke-width="3"/><path d="M1 ${f(1 + H)}h${f(W)}" stroke="#D9730D" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  return `<svg width="${(W + 2).toFixed(0)}" height="${(H + 2).toFixed(0)}" direction="ltr" aria-hidden="true">${g}</svg>`;
}
/* values equal to the automatic ones are automatic: they follow the machine and the method again */
function tidy(s, D) {
  const { auto } = eff(s, D), near = (a, b) => a.every((v, i) => v == null || same(v, b[i]));
  const bleeds = new Set(s.ds.map((d) => JSON.stringify(d.bl)));
  if (s.kind !== "book" && bleeds.size === 1) { s.bl = s.ds[0].bl; s.ds.forEach((d) => { d.bl = null; }); }
  if (typeof s.bl === "number" && same(s.bl, auto.bl)) s.bl = null;
  if (s.gap != null && same(s.gap, auto.gap)) s.gap = null;
  if (s.mg && s.kind === "roll") s.mg = s.mg.map((v, i) => (v == null || same(v, auto.mg[i]) ? null : v));
  if (s.mg && near(s.mg, auto.mg)) s.mg = null;
  if (s.pn != null && same(s.pn, auto.pn)) s.pn = null;
  if (s.bar != null && same(s.bar, auto.bar)) s.bar = null;
  if (s.grip === auto.grip) s.grip = null;
  if (s.ls && LOSS_OF(s.kind).every((k) => same(s.ls[k], auto.ls[k]))) s.ls = null;
}
function savedBlocks(job, L) {
  const c = job.state?.rollBlocks || {}, g = job.state?.margins || {}, cols = c.columns || 1, usable = job.sheet_width - (g.left || 0) - (g.right || 0), across = c.acrossGap || 0, span = usable - across * (cols - 1);
  const wide = c.widthMode === "custom" ? c.widthMm : span, edges = c.edges?.length === cols - 1 ? [0, ...c.edges, 1] : Array.from({ length: cols + 1 }, (_, i) => i / cols), x0 = (g.left || 0) + (span - wide) / 2;
  const feed = (g.top || 0) + (g.bottom || 0), gap = c.independentFeeds ? Math.max(feed, c.minPitch ? c.gapMm || 0 : 0) : c.gapMm || 0;
  return Array.from({ length: job.block_count }, (_, i) => { const k = i % cols, row = Math.floor(i / cols); return { x: x0 + edges[k] * wide + k * across, y: (g.top || 0) + row * (c.lengthMm + gap), w: wide * (edges[k + 1] - edges[k]), h: c.lengthMm }; });
}
function fromSaved(s, D) {
  const job = s.hand.job, was = eff(s, D), held = was.off ? gripOf(job, "offset") : null, E = held ? { ...was, mg: held.mg || was.mg, pn: held.pn ?? was.pn, bar: held.bar || 0, side: held.side } : was, m = ownMaterial(s) || !job.item_code ? { ...supplied(s), width_mm: job.sheet_width } : D.media.find((x) => x.item_code === job.item_code) ||
    { item_code: job.item_code, item_name: job.item_code, kind: s.kind === "roll" ? "roll" : "sheet", width_mm: job.sheet_width, height_mm: job.sheet_height, uom: s.kind === "roll" ? "م²" : "ورقة", available: Infinity, gone: true };
  if (s.kind === "book") { const R = bookResult(s, E, { ...m, width_mm: job.sheet_width, height_mm: job.sheet_height }, job.book); return R ? { ...R, m, hand: 1 } : { err: "تعذّر عرض الكتيّب المحفوظ.", fix: [], E }; }
  const placedOf = (list) => list.map(([d, x, y, w, h, right, bottom, t, left = 0, top = 0]) => ({ d, x, y, w, h, t: t ? 1 : 0, b: { top, bottom, left, right } }));
  if (job.forms) return Object.assign(spreadTotals(job.forms.map((f) => ({ L: placedOf(f.pieces), need: f.runs })), s, E, { ...m, width_mm: job.sheet_width, height_mm: job.sheet_height }), { m, hand: 1, alts: [] });
  const L = placedOf(job.pieces);
  const R = totals({ L, W: job.sheet_width, H: job.sheet_height, blocks: job.block_count ? savedBlocks(job, L) : null }, s, E, m);
  if (s.kind !== "roll") { R.need = job.runs; R.use = job.runs; R.made = R.ct.map((c) => c * job.runs); R.got = sum(R.made); R.area = (job.runs * R.W * R.H) / 1e6; R.waste = Math.max(0, 1 - sum(s.ds, (d, i) => d.w * d.h * R.made[i]) / 1e6 / R.area); }
  R.hand = 1; R.alts = []; R.blockCfg = job.state?.rollBlocks;
  if (R.blocks) R.blk = readBlocks(R, R.blockCfg);
  return R;
}

/* ---- drawing, in screen pixels, so that no label goes under 12px ---- */
const COLORS = ["#0B8A7A", "#B4641A", "#6A4BB8", "#A3243B", "#2F6DB5", "#5B7A1E", "#8A4B7D", "#3E5C76"];
export const colorOf = (i) => COLORS[i % 8];
export const LAYERS = { art: "التصاميم", bleed: "زيادة القص", area: "حدود الطباعة", size: "مقاس كل قطعة", ruler: "المسطرة" };
const MOST = 900;
export const drawnAll = (R) => R.kind === "book" || R.kind === "blk" || R.L.length <= MOST;
export const blockRows = (R) => (R.blocks ? new Set(R.blocks.map((k) => k.y)).size : 0);
/* the reading triangle over a block, as it is printed */
const tip = (x, y, K) => `<path d="M${(x).toFixed(1)} ${(y + TIP * 0.2 * K).toFixed(1)}l${(TIP * 0.32 * K).toFixed(1)} ${(TIP * 0.55 * K).toFixed(1)}h${(-TIP * 0.64 * K).toFixed(1)}z" fill="#0B1F2E"/>`;
/* one block, measured from its placed pieces and its printed marks, not from what was typed */
export const MARK_LINE = 1; // mm: the marks are printed as lines this thick, centred on the measured edge
export function measureBlock(R, i) {
  const q = R.blocks[i], nx = R.blk.nx, at = (k) => ({ x: k.x + R.blk.mark.x, y: k.y + R.blk.mark.y, r: k.x + R.blk.mark.x + R.blk.mark.w, b: k.y + R.blk.mark.y + R.blk.mark.h }), k = at(q);
  const L = R.L.filter((p) => p.x >= q.x - 0.01 && p.x < q.x + q.w && p.y >= q.y - 0.01 && p.y < q.y + q.h), xs = [...new Set(L.map((p) => r4(p.x)))].sort((a, b) => a - b), ys = [...new Set(L.map((p) => r4(p.y)))].sort((a, b) => a - b), one = L[0];
  const beside = R.blocks.find((z, j) => j !== i && Math.floor(j / nx) === Math.floor(i / nx) && Math.abs(j - i) === 1), under = R.blocks[i + nx] || R.blocks[i - nx];
  const gap = (a, b, x, y) => r4(Math.max(a[x], b[x]) - Math.min(a[y], b[y]));
  return { i, q, mark: k, L, w: r4(k.r - k.x), h: r4(k.b - k.y), cols: xs.length, rows: ys.length, n: L.length, full: R.blk.px * R.blk.py, piece: [one.w, one.h], bleed: one.b,
    left: r4(Math.min(...L.map((p) => p.x - p.b.left)) - k.x), right: r4(k.r - Math.max(...L.map((p) => p.x + p.w + p.b.right))), top: r4(Math.min(...L.map((p) => p.y - p.b.top)) - k.y), bottom: r4(k.b - Math.max(...L.map((p) => p.y + p.h + p.b.bottom))),
    px: xs.length > 1 ? r4(xs[1] - xs[0] - one.w) : null, py: ys.length > 1 ? r4(ys[1] - ys[0] - one.h) : null, gx: beside ? gap(k, at(beside), "x", "r") : null, gy: under ? gap(k, at(under), "y", "b") : null,
    beside: beside && at(beside), under: under && at(under), len: R.blk.mark.len, x: r4(k.x), y: r4(k.y), edge: r4(R.W - k.r) };
}
/* the block as the files need it: its frame, its marks and its pieces from its own corner */
export function blockParts(R, i) {
  const z = measureBlock(R, i), q = z.q, c = R.blockCfg, arrow = c.arrowMm || 0;
  return { block: { w: r4(q.w), h: r4(q.h), markOffsetMm: r4(z.mark.x - q.x), padY: r4(z.mark.y - q.y - arrow - (z.mark.x - q.x)), arrowMm: arrow, markLengthMm: z.len, stroke: c.stroke || MARK_LINE },
    cells: z.L.map((p) => ({ x: r4(p.x - q.x), y: r4(p.y - q.y), w: p.w, h: p.h, rotated: !!p.t, bleed: p.b })), key: z.n === z.full ? "full" : "part" + i };
}
/* the block alone and large, with its measures around it */
export function drawBlock(R, i, bw, bh, u) {
  const z = measureBlock(R, i), k = z.mark, pad = { l: 66, r: 66, t: 62, b: 62 }, K = Math.min((bw - pad.l - pad.r) / z.w, (bh - pad.t - pad.b) / z.h), f = (n) => n.toFixed(1), ox = (bw - z.w * K) / 2, oy = (bh - z.h * K) / 2;
  const X = (x) => ox + (x - k.x) * K, Y = (y) => oy + (y - k.y) * K, a = X(k.x), b = X(k.r), c = Y(k.y), d = Y(k.b), line = Math.max(1.6, MARK_LINE * K), n = Math.max(8, z.len * K);
  const box = (x, y, w, h, at) => `<rect x="${f(X(x))}" y="${f(Y(y))}" width="${f(w * K)}" height="${f(h * K)}" ${at}/>`, ink = "#0B1F2E", blue = "#0B6B78";
  const label = (x, y, v, turn) => { const w = v.length * 7.4 + 10; return `<g transform="translate(${f(x)} ${f(y)})${turn ? " rotate(-90)" : ""}"><rect x="${f(-w / 2)}" y="-10" width="${f(w)}" height="20" rx="4" fill="#fff"/><text y="4.5" text-anchor="middle" font-size="13" font-weight="700" fill="${blue}">${v}</text></g>`; };
  const span = (x1, y1, x2, y2) => { const up = Math.abs(x1 - x2) < 0.1; return `<path d="M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}M${up ? `${f(x1 - 5)} ${f(y1)}h10M${f(x2 - 5)} ${f(y2)}h10` : `${f(x1)} ${f(y1 - 5)}v10M${f(x2)} ${f(y2 - 5)}v10`}" stroke="${blue}" stroke-width="1.4" fill="none"/>`; };
  const corners = (x, r, y, e, at) => `<path d="M${f(x)} ${f(y + n)}V${f(y)}h${f(n)}M${f(r - n)} ${f(y)}H${f(r)}v${f(n)}M${f(x)} ${f(e - n)}V${f(e)}h${f(n)}M${f(r - n)} ${f(e)}H${f(r)}v${f(-n)}" fill="none" ${at}/>`;
  const hx = z.beside && z.beside.x < k.x ? bw - 24 : 24; // the height stands on the free side
  let g = `<rect width="${bw}" height="${bh}" fill="#fff"/>`;
  for (const o of [z.beside, z.under]) if (o) g += corners(X(o.x), X(o.r), Y(o.y), Y(o.b), `stroke="#A9B6C3" stroke-width="${f(line)}"`);
  if (Object.values(z.bleed).some(Boolean)) for (const p of z.L) g += box(p.x - p.b.left, p.y - p.b.top, p.w + p.b.left + p.b.right, p.h + p.b.top + p.b.bottom, 'fill="#C2185B14" stroke="#C2185B" stroke-width=".8" stroke-dasharray="4 3"');
  for (const p of z.L) g += box(p.x, p.y, p.w, p.h, `fill="${colorOf(0)}2E" stroke="${ink}" stroke-width="${z.n > 400 ? 0.5 : 1}"`);
  g += corners(a, b, c, d, `stroke="${ink}" stroke-width="${f(line)}"`) + tip((a + b) / 2, Y(z.q.y), K);
  g += span(a, 26, b, 26) + label((a + b) / 2, 26, u.f(z.w)) + span(hx, c, hx, d) + label(hx, (c + d) / 2, u.f(z.h), 1);
  const p0 = z.L[0];
  if (z.left > 0) { const y = Y(p0.y + p0.h / 2); g += span(a, y, X(k.x + z.left), y) + label(a - 18, y, u.f(z.left)); }
  if (z.beside) { const right = z.beside.x > k.x, from = right ? b : X(z.beside.r), to = right ? X(z.beside.x) : a, y = Y(k.b - z.h * 0.3); g += span(from, y, to, y) + label(right ? to + 24 : from - 24, y, u.f(z.gx)); }
  if (z.under) { const down = z.under.y > k.y, from = down ? d : Y(z.under.b), to = down ? Y(z.under.y) : c, x = X(k.x + z.w * 0.3); g += span(x, from, x, to) + label(x, down ? to + 16 : from - 14, u.f(z.gy)); }
  return `<svg width="${bw}" height="${bh}" viewBox="0 0 ${bw} ${bh}" direction="ltr" role="img" aria-label="مخطط البلوك">${g}</svg>`;
}
/* where the marks of neighbouring blocks meet, enlarged: the place that a cut goes through */
export function drawCorner(R, i, bw, bh, u) {
  const z = measureBlock(R, i), k = z.mark, right = z.beside ? z.beside.x > k.x : true, down = z.under ? z.under.y > k.y : true, cx = right ? k.r : k.x, cy = down ? k.b : k.y, sx = right ? 1 : -1, sy = down ? 1 : -1, gx = z.gx ?? 0, gy = z.gy ?? 0;
  const inX = right ? z.right : z.left, inY = down ? z.bottom : z.top, K = Math.min(bw / (gx + 2 * inX + 56), bh / (gy + 2 * inY + 46)), x0 = cx + (sx * gx) / 2 - bw / K / 2, y0 = cy + (sy * gy) / 2 - bh / K / 2, f = (n) => n.toFixed(1), X = (x) => (x - x0) * K, Y = (y) => (y - y0) * K, blue = "#0B6B78", W = bw / K, H = bh / K;
  const label = (x, y, v) => { const w = v.length * 7.4 + 12; return `<rect x="${f(x - w / 2)}" y="${f(y - 11)}" width="${f(w)}" height="22" rx="4" fill="#fff" stroke="#D5DEE7"/><text x="${f(x)}" y="${f(y + 4.5)}" text-anchor="middle" font-size="13" font-weight="700" fill="${blue}">${v}</text>`; };
  const span = (x1, y1, x2, y2, v, lx = 0, ly = 0) => { const up = Math.abs(x1 - x2) < 0.01, a = X(x1), b = Y(y1), c = X(x2), d = Y(y2); return `<path d="M${f(a)} ${f(b)}L${f(c)} ${f(d)}M${up ? `${f(a - 5)} ${f(b)}h10M${f(c - 5)} ${f(d)}h10` : `${f(a)} ${f(b - 5)}v10M${f(c)} ${f(d - 5)}v10`}" stroke="${blue}" stroke-width="1.6"/>` + label((a + c) / 2 + lx, (b + d) / 2 + ly, v); };
  let g = `<rect width="${bw}" height="${bh}" fill="#fff"/>`;
  if (cx + 0.01 > R.W - W || x0 < 0) g += `<path d="M${f(X(x0 < 0 ? 0 : R.W))} 0V${bh}" stroke="#33475B"/>`;
  for (const p of R.L) if (p.x < x0 + W && p.x + p.w > x0 && p.y < y0 + H && p.y + p.h > y0) {
    if (Object.values(p.b).some(Boolean)) g += `<rect x="${f(X(p.x - p.b.left))}" y="${f(Y(p.y - p.b.top))}" width="${f((p.w + p.b.left + p.b.right) * K)}" height="${f((p.h + p.b.top + p.b.bottom) * K)}" fill="#C2185B14" stroke="#C2185B" stroke-width=".8" stroke-dasharray="4 3"/>`;
    g += `<rect x="${f(X(p.x))}" y="${f(Y(p.y))}" width="${f(p.w * K)}" height="${f(p.h * K)}" fill="${colorOf(0)}2E" stroke="#0B1F2E"/>`;
  }
  const m = R.blk.mark, n = m.len;
  for (const q of R.blocks) { const x = q.x + m.x, y = q.y + m.y, r = x + m.w, b = y + m.h; if (x > x0 + W || r < x0 || y > y0 + H || b < y0 - n) continue; g += `<path d="M${f(X(x))} ${f(Y(y + n))}V${f(Y(y))}h${f(n * K)}M${f(X(r - n))} ${f(Y(y))}H${f(X(r))}v${f(n * K)}M${f(X(x))} ${f(Y(b - n))}V${f(Y(b))}h${f(n * K)}M${f(X(r - n))} ${f(Y(b))}H${f(X(r))}v${f(-n * K)}" fill="none" stroke="#0B1F2E" stroke-width="${f(MARK_LINE * K)}"/>`; }
  if (z.gx != null) g += span(cx, cy - sy * 13, cx + sx * gx, cy - sy * 13, u.f(z.gx), 0, -sy * 20);
  if (z.gy != null) g += span(cx - sx * 13, cy, cx - sx * 13, cy + sy * gy, u.f(z.gy), -sx * 26);
  if (inX > 0) g += span(cx - sx * inX, cy - sy * (n + 3), cx, cy - sy * (n + 3), u.f(inX), 0, -sy * 20);
  if (inY > 0) g += span(cx - sx * (n + 3), cy - sy * inY, cx - sx * (n + 3), cy, u.f(inY), -sx * 26);
  return `<svg width="${bw}" height="${bh}" viewBox="0 0 ${bw} ${bh}" direction="ltr" role="img" aria-label="زاوية البلوك مكبّرة">${g}</svg>`;
}
export function draw(R, s, bw, bh, u, o = {}) {
  if (!R || R.err) return "";
  const mini = o.mini, ly = mini ? {} : o.ly || {}, E = R.E, z = o.z || 1, [t, b, r, l] = E.mg, W = R.W, f1 = (n) => n.toFixed(1);
  let H = R.H, blocks = null, L = R.forms?.[o.sig || 0]?.L || R.L, from = 0;
  if (R.kind === "blk") { // three rows of blocks at a time: the whole feed would be a thread
    const tops = [...new Set(R.blocks.map((k) => k.y))].sort((a, c) => a - c), n = Math.min(mini ? 2 : 3, tops.length), at = Math.min(o.from || 0, tops.length - n);
    from = at ? tops[at] - 1 : 0;
    const end = at + n < tops.length ? tops[at + n] : R.H;
    blocks = R.blocks.map((k, i) => ({ ...k, no: i + 1 })).filter((k) => k.y >= from && k.y < end - 0.01);
    L = L.filter((p) => p.y >= from && p.y < end); H = end - from;
  }
  const pad = mini ? 1 : 34, k = Math.min((bw - 2 * pad) / W, (bh - 2 * pad) / H) * z, K = !mini && s.kind === "roll" && H / W > 2.2 ? Math.max(k, (((bw - 2 * pad) * 0.62) / W) * z) : k;
  const w = W * K, h = H * K, SW = Math.max(mini ? w + 2 : bw, w + 2 * pad), SH = Math.max(mini ? h + 2 : bh, h + 2 * pad), X = (SW - w) / 2, Y = Math.max(pad, (SH - h) / 2);
  const rect = (x, y, a, c, at) => `<rect x="${f1(X + x * K)}" y="${f1(Y + (y - from) * K)}" width="${f1(Math.max(0, a * K))}" height="${f1(Math.max(0, c * K))}" ${at}/>`;
  const text = (x, y, v, at = "") => `<text x="${f1(x)}" y="${f1(y)}" text-anchor="middle" font-size="12" font-weight="600" fill="#0B1F2E" ${at}>${v}</text>`;
  const dash = 'fill="none" stroke="#0B6B78" stroke-dasharray="6 4"', blue = 'stroke="#C2185B" stroke-width=".8" stroke-dasharray="4 3"';
  let g = rect(0, from, W, H, 'fill="#fff" stroke="#33475B"');
  const flat = R.kind === "sheet" || R.kind === "book", up = !!E.side, [T, , Q, P] = E.off ? edges(E) : E.mg;
  if (flat && E.pn && !mini) for (const end of E.flip === "dp" ? [0, 1] : [1]) {
    g += up ? rect(end ? W - E.pn : 0, 0, E.pn, H, 'fill="#F6E3C5" stroke="#B4641A"') : rect(0, end ? H - E.pn : 0, W, E.pn, 'fill="#F6E3C5" stroke="#B4641A"');
    if (!up && E.pn * K > 15) g += text(X + w / 2, Y + (end ? H - E.pn / 2 : E.pn / 2) * K + 4, "مسكة الورق", 'style="fill:#7A4B00"');
  }
  if (flat && E.bar && !mini) { // a row of colour patches at the end of the sheet
    const side = Math.max(E.bar, 2), n = Math.max(1, Math.floor((W - P - Q) / side)), x0 = P + (W - P - Q - n * side) / 2, y0 = T - E.bar;
    for (let i = 0; i < n; i++) g += rect(x0 + i * side, y0, side, E.bar, `fill="${["#0B8FC4", "#C2338A", "#E3C21C", "#26323D"][i % 4]}" fill-opacity=".75"`);
  }
  if (R.kind === "book") {
    const B = R.book, i = Math.min(o.sig || 0, R.sig - 1), pages = B.sheets[i][o.back ? "back" : "front"], q = B.spread, I = R.input, bl = I.bleedMm;
    if (ly.area) g += rect(I.margins.left, I.margins.top, W - I.margins.left - I.margins.right, H - I.margins.top - I.margins.bottom, dash);
    if (ly.bleed && bl) g += rect(q.x, q.y, q.w, q.h, 'fill="none" ' + blue);
    if (o.art) g = o.art[0] + g;
    pages.forEach((no, j) => {
      const a = B.turn ? I.pageHeightMm : I.pageWidthMm, c = B.turn ? I.pageWidthMm : I.pageHeightMm, x = q.x + bl + (B.turn ? 0 : j * a), y = q.y + bl + (B.turn ? j * c : 0), blank = no > I.pageCount;
      g += rect(x, y, a, c, `fill="${blank ? "#fff" : "#0B8A7A22"}" stroke="#0B1F2E" stroke-width="${mini ? 0.5 : 1}"`);
      const shown = o.art && !blank && o.art[3]({ x, y, w: a, h: c }, no, X, Y, K, B.turn);
      if (shown) g += shown;
      if (!mini) g += text(X + (x + a / 2) * K, Y + (y + c / 2) * K + 6, blank ? "بيضاء" : no, `style="font-size:${blank ? 13 : 20}px;fill:${blank ? "#7A4B00" : "#0B1F2E"}"`);
    });
    if (!mini) { const mx = X + (q.x + q.w / 2) * K, my = Y + (q.y + q.h / 2) * K; g += B.turn ? `<path d="M${X + q.x * K - 5} ${my}H${X + (q.x + q.w) * K + 5}" stroke="#D9730D" stroke-dasharray="6 4"/>` : `<path d="M${mx} ${Y + q.y * K - 5}V${Y + (q.y + q.h) * K + 5}" stroke="#D9730D" stroke-dasharray="6 4"/>`; }
  } else {
    if (ly.area) { const c = flat && E.off ? edges(E) : [t, b, r, l]; g += rect(c[3], from ? from : c[0], W - c[3] - c[2], from || R.kind === "blk" ? H - (from ? 0 : c[0]) : H - c[0] - c[1], dash); }
    if (E.flip === "bas" && !mini) g += !up ? rect(W / 2 - s.gut, 0, 2 * s.gut, H, 'fill="#EEF3F7" stroke="#8CA0B3" stroke-dasharray="3 3"') : rect(0, H / 2 - s.gut, W, 2 * s.gut, 'fill="#EEF3F7" stroke="#8CA0B3" stroke-dasharray="3 3"');
    if (blocks && !R.blk) for (const q of blocks) g += rect(q.x, q.y, q.w, q.h, 'fill="#F4F8FB" stroke="#8CA0B3"');
    const most = mini ? (blocks ? 300 : 120) : blocks ? 3000 : MOST;
    if (L.length > most) L = [...L].sort((a, c) => a.y - c.y).slice(0, most);
    if (o.back) L = L.map((p) => (up ? { ...p, y: H - p.y - p.h, b: { ...p.b, top: p.b.bottom, bottom: p.b.top } } : { ...p, x: W - p.x - p.w, b: { ...p.b, left: p.b.right, right: p.b.left } })); // turned over with the same gripped edge
    if (blocks && R.blk) for (const q of blocks) { const k = R.blk.mark, a = X + (q.x + k.x) * K, b2 = X + (q.x + k.x + k.w) * K, c = Y + (q.y - from + k.y) * K, d = Y + (q.y - from + k.y + k.h) * K, n = Math.max(3, k.len * K); g += `<path d="M${f1(a)} ${f1(c + n)}V${f1(c)}h${f1(n)}M${f1(b2 - n)} ${f1(c)}H${f1(b2)}v${f1(n)}M${f1(a)} ${f1(d - n)}V${f1(d)}h${f1(n)}M${f1(b2 - n)} ${f1(d)}H${f1(b2)}v${f1(-n)}" fill="none" stroke="#0B1F2E" stroke-width="${mini ? 0.8 : 2}"/>` + (mini ? "" : tip(X + (q.x + q.w / 2) * K, Y + (q.y - from) * K, K)); }
    if (ly.bleed) for (const p of L) if (p.b.left || p.b.right || p.b.top || p.b.bottom) g += rect(p.x - p.b.left, p.y - p.b.top, p.w + p.b.left + p.b.right, p.h + p.b.top + p.b.bottom, `fill="${colorOf(p.d)}14" ${blue}`);
    if (o.art) { const [defs, skin] = o.art; g = defs + g; for (const p of L) g += skin(p, X, Y - from * K, K, !!o.back, mini); }
    for (const p of L) {
      const shared = E.flip === "bas" || E.flip === "dp", front = !up === (E.flip === "bas") ? p.x + p.w / 2 < W / 2 : p.y + p.h / 2 < H / 2;
      g += rect(p.x, p.y, p.w, p.h, `fill="${o.art?.[2](p, !!o.back) ? "none" : colorOf(p.d) + "2E"}" stroke="#0B1F2E" stroke-width="${mini ? 0.5 : L.length > 400 ? 0.6 : 1}"`);
      if (ly.size && !o.art?.[2](p, !!o.back) && p.w * K > 58 && p.h * K > 18) g += text(X + (p.x + p.w / 2) * K, Y + (p.y - from + p.h / 2) * K + 4, (shared && p.w * K > 96 ? (front ? "وجه · " : "ظهر · ") : "") + u.f(p.w) + "×" + u.f(p.h));
    }
    if (blocks && !mini) for (const q of blocks) { const mx = X + (q.x + q.w / 2) * K, my = Y + (q.y - from + q.h / 2) * K; g += `<g data-blk="${q.no - 1}" style="cursor:pointer"><title>معاينة هذا البلوك</title><rect x="${f1(mx - 38)}" y="${f1(my - 13)}" width="76" height="26" rx="6" fill="#04304A"/>${text(mx, my + 5, "بلوك " + q.no, 'style="fill:#fff"')}</g>`; }
  }
  if (ly.ruler) {
    const st = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((v) => v * K >= 46) || 10000, first = Math.ceil(from / (st / 5)) * (st / 5);
    let c = "", lb = "";
    for (let x = 0, i = 0; x <= W + 0.01; x += st / 5, i++) { const a = X + x * K; c += `M${f1(a)} ${f1(Y - (i % 5 ? 14 : 18))}V${f1(Y - 11)}`; if (!(i % 5)) lb += text(a, Y - 21, u.f(x)); }
    for (let y = first; y <= from + H + 0.01; y += st / 5) { const a = Y + (y - from) * K, main = Math.round(y / (st / 5)) % 5 === 0; c += `M${f1(X - (main ? 18 : 14))} ${f1(a)}H${f1(X - 11)}`; if (main && y > from) lb += `<text transform="translate(${f1(X - 21)} ${f1(a)}) rotate(-90)" text-anchor="middle" font-size="12" font-weight="600" fill="#0B1F2E">${u.f(y)}</text>`; }
    g += `<path d="${c}" stroke="#53617A"/>` + lb;
  } else if (!mini) g += text(X + w / 2, Y - 12, u.f(W) + " " + u.n);
  if (!mini && R.side && s.kind === "roll" && R.side.all > 0.05) { // what the width is made of: side, print, side
    const { left, right } = R.side, yy = Y + h + 9, at = [0, left, W - right, W].map((v) => X + v * K);
    g += `<path d="M${f1(at[0])} ${f1(yy)}H${f1(at[3])}${at.map((a) => `M${f1(a)} ${f1(yy - 4)}v8`).join("")}" stroke="#0B6B78" fill="none"/>`;
    [[left, 0], [W - left - right, 1], [right, 2]].forEach(([v, i]) => { if (v > 0.05) { const wide = u.f(v).length * 7 + 4, mid = (at[i] + at[i + 1]) / 2, a = i === 0 ? Math.min(mid, at[1] - wide / 2 + 4) : i === 2 ? Math.max(mid, at[2] + wide / 2 - 4) : mid; g += text(a, yy + 18, u.f(v), 'style="fill:#0B6B78"'); } });
  }
  if (!mini && s.kind === "roll" && L.length && !from && H >= R.H - 0.01) { // and the length: blank start, print, blank end
    const [y0, y1] = R.kind === "blk" ? [t, H - b] : [Math.min(...R.L.map((p) => p.y - p.b.top)), Math.max(...R.L.map((p) => p.y + p.h + p.b.bottom))], xx = X + w + 9, at = [0, y0, y1, H].map((v) => Y + v * K);
    g += `<path d="M${f1(xx)} ${f1(at[0])}V${f1(at[3])}${at.map((a) => `M${f1(xx - 4)} ${f1(a)}h8`).join("")}" stroke="#0B6B78" fill="none"/>`;
    [y0, y1 - y0, H - y1].forEach((v, i) => { if (v > 0.05) { const wide = u.f(v).length * 7 + 4, mid = (at[i] + at[i + 1]) / 2, a = i === 0 ? Math.min(mid, at[1] - wide / 2 + 4) : i === 2 ? Math.max(mid, at[2] + wide / 2 - 4) : mid; g += `<text transform="translate(${f1(xx + 18)} ${f1(a)}) rotate(-90)" text-anchor="middle" font-size="12" font-weight="600" fill="#0B6B78">${u.f(v)}</text>`; } });
  }
  return `<svg width="${SW.toFixed(0)}" height="${SH.toFixed(0)}" direction="ltr" role="img" aria-label="الرسم">${g}</svg>`;
}
