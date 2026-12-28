/* Layout search: fills a sheet or a roll with blocks of equal pieces, always separable by straight cuts.
   Many quick random fills steered by what is hard to place, then the worst parts of the best answer are rebuilt.
   Pure arithmetic, millimetres, no interface: it runs in montage_pack.worker.js and in Node for the checks.

   item: { w, h, q, b:{top,bottom,left,right} (bleed), g (gap between its own copies), sx, sy (copies share their
   vertical / horizontal cuts), o: "auto" | "plain" | "turn" }   sep: gap between different designs */
const EPS = 0.001;
export function rng(seed = 1) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/* the one or two ways a piece can lie, with its outer size and the step to the next copy */
function faces(items) {
  const out = [];
  items.forEach((d, i) => {
    const one = (w, h, t) => out.push({ i, w, h, t, b: d.b, W: w + d.b.left + d.b.right, H: h + d.b.top + d.b.bottom, px: w + (d.sx ? 0 : d.b.left + d.b.right + d.g), py: h + (d.sy ? 0 : d.b.top + d.b.bottom + d.g), sx: d.sx, sy: d.sy });
    if (d.o !== "turn") one(d.w, d.h, 0);
    if (d.o !== "plain" && d.w !== d.h) one(d.h, d.w, 1);
  });
  return out;
}
const across = (f, W) => (f.W > W + EPS ? 0 : 1 + Math.floor((W - f.W + EPS) / f.px));
const down = (f, H) => (f.H > H + EPS ? 0 : 1 + Math.floor((H - f.H + EPS) / f.py));
const bw = (f, n) => f.W + (n - 1) * f.px, bh = (f, k) => f.H + (k - 1) * f.py;

/* reach[x] = the most of x millimetres that some row of pieces can really use; the rest is lost for sure */
function reach(sizes, max, sep) {
  const step = max > 1500 ? 2 : 1, n = Math.ceil(max / step) + 2, hit = new Uint8Array(n), best = new Float64Array(n);
  hit[0] = 1;
  for (let x = 0; x < n; x++) if (hit[x]) for (const s of sizes) { const y = x + Math.round((s + sep) / step); if (y < n) hit[y] = 1; }
  let last = 0;
  for (let x = 0; x < n; x++) { if (hit[x]) last = x; best[x] = last * step; }
  return (free) => (free <= 0 ? 0 : Math.max(0, free - best[Math.min(n - 1, Math.floor((free + sep) / step + 0.3))]));
}

/* whole: every design lies in one block, whatever extra copies that block holds */
function packer(items, sep, W, H, rand, whole) {
  const F = faces(items), lostX = reach(F.map((f) => f.W), W, sep), lostY = reach(F.map((f) => f.H), Math.min(H, 4000), sep);
  const taste = items.map(() => 1), order = F.map((_, k) => k);
  /* fill one rectangle with what is left; every split goes edge to edge, so a guillotine can follow it */
  function fill(x, y, w, h, left, noise, out) {
    let best = null, score = -Infinity;
    for (const k of order) {
      const f = F[k], rem = left[f.i];
      if (!rem) continue;
      const nx = across(f, w), ny = nx && down(f, h);
      if (!ny) continue;
      let n, m;
      if (whole) {
        if (rem > nx * ny) continue;
        const low = Math.ceil(rem / nx), top = Math.min(ny, rem), at = (k) => Math.ceil(rem / k) * k;
        m = low + Math.floor(rand() * (top - low + 1));
        if (rand() < 0.7) for (let k = low; k <= top; k++) if (at(k) < at(m)) m = k;
        n = Math.ceil(rem / m);
      } else if (rem >= nx * ny) { n = nx; m = ny; if (noise) { const r = rand(); if (r < 0.18 && n > 1) n -= 1 + Math.floor(rand() * (n - 1)); else if (r > 0.82 && m > 1) m -= 1 + Math.floor(rand() * (m - 1)); } }
      else if (rand() < 0.5) { m = Math.min(ny, rem); n = Math.max(1, Math.min(nx, Math.floor(rem / m))); }
      else { n = Math.min(nx, rem); m = Math.max(1, Math.min(ny, Math.floor(rem / n))); }
      // a shorter last row can leave a better place for another design
      if (!whole && rem < nx * ny && noise && rand() < 0.3) { if (n > m) n = 1 + Math.floor(rand() * n); else m = 1 + Math.floor(rand() * m); }
      const a = bw(f, n), c = bh(f, m), loss = lostX(w - a - sep) * c + lostY(h - c - sep) * a;
      const s = (f.w * f.h * n * m * taste[f.i] - loss * 0.9) * (1 + noise * (rand() - 0.5));
      if (s > score) { score = s; best = { f, n, m, a, c }; }
    }
    if (!best) return 0;
    const { f, n, m, a, c } = best;
    left[f.i] = whole ? 0 : left[f.i] - n * m;
    out.push({ f, x, y, n, m });
    let used = f.w * f.h * n * m;
    const rw = w - a - sep, rh = h - c - sep;
    // keep the larger leftover whole, sometimes the other way round
    const wide = (rw * h > rh * w) !== (noise && rand() < 0.3);
    if (wide) { if (rh > 0) used += fill(x, y + c + sep, a, rh, left, noise, out); if (rw > 0) used += fill(x + a + sep, y, rw, h, left, noise, out); }
    else { if (rw > 0) used += fill(x + a + sep, y, rw, c, left, noise, out); if (rh > 0) used += fill(x, y + c + sep, w, rh, left, noise, out); }
    return used;
  }
  return { F, fill, taste };
}
const extent = (blocks, y0) => Math.max(...blocks.map((k) => k.y + bh(k.f, k.m))) - y0;
const none = (left) => left.every((n) => n === 0);

/* pieces of the chosen blocks; copies that touch share one cut, so only outer edges keep their bleed */
function pieces(blocks) {
  const L = [];
  for (const { f, x, y, n, m } of blocks) for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) L.push({ d: f.i, x: x + f.b.left + c * f.px, y: y + f.b.top + r * f.py, w: f.w, h: f.h, t: f.t,
    b: { left: f.sx && c ? 0 : f.b.left, right: f.sx && c < n - 1 ? 0 : f.b.right, top: f.sy && r ? 0 : f.b.top, bottom: f.sy && r < m - 1 ? 0 : f.b.bottom } });
  return L;
}

/* ---- roll: the exact quantities on the shortest feed ---- */
export function packRoll(items, sep, W, { ms = 1500, seed = 7, max = 60000 } = {}) {
  const rand = rng(seed), P = packer(items, sep, W, max, rand), { F } = P;
  if (items.some((_, i) => !F.some((f) => f.i === i && f.W <= W + EPS))) return null;
  const floor = items.reduce((a, d) => a + d.w * d.h * d.q, 0) / W, end = Date.now() + ms;
  /* full-width rows, each as dense as a few tries can make it */
  function rows(want, noise, limit) {
    const left = [...want], out = [];
    let total = 0;
    while (!none(left)) {
      let best = null;
      const tries = noise ? 6 : 24;
      for (let t = 0; t < tries; t++) {
        const f = F[noise ? Math.floor(rand() * F.length) : t % F.length];
        if (!left[f.i] || f.W > W + EPS) continue;
        const k = 1 + Math.floor(rand() * (rand() < 0.5 ? 2 : 5)), h = bh(f, k), rem = [...left], blocks = [], used = P.fill(0, 0, W, h, rem, noise || 0.2, blocks);
        if (!blocks.length) continue;
        const real = extent(blocks, 0), rate = (used / (W * (real + sep))) * (1 + (noise ? 0.06 : 0) * (rand() - 0.5));
        if (!best || rate > best.rate) best = { rate, h: real, blocks, rem };
      }
      if (!best) continue;
      out.push({ h: best.h, blocks: best.blocks }); total += best.h + (out.length > 1 ? sep : 0);
      if (total > limit) return null;
      best.rem.forEach((n, i) => { left[i] = n; });
    }
    return { rows: out, len: total };
  }
  const want = items.map((d) => d.q);
  const begun = Date.now();
  let best = rows(want, 0, Infinity), spins = 0, gain = begun;
  if (!best) return null;
  // stop when the time is up, when nothing can be better, or when it has stopped improving for long enough
  const good = () => { const now = Date.now(); return best.len <= floor + EPS || now >= end || now - gain > (items.length > 1 ? 350 : 200) + 2 * (gain - begun); };
  for (let t = 0; t < 12 && !good(); t++) { const z = rows(want, 0.3, best.len); if (z && z.len < best.len) { best = z; gain = Date.now(); } }
  /* take out a few poor rows together with some others, and pack their pieces again, tighter */
  const load = (r) => r.blocks.reduce((a, k) => a + k.f.w * k.f.h * k.n * k.m, 0) / (W * r.h);
  while (!good()) {
    spins++;
    const many = rand() < 0.15 ? best.rows.length : Math.min(best.rows.length, 1 + Math.floor(rand() * 5)), picked = new Set();
    const poor = best.rows.map((r, i) => [load(r) + rand() * 0.25, i]).sort((a, b) => a[0] - b[0]);
    for (const [, i] of poor.slice(0, many)) picked.add(i);
    const need = items.map(() => 0);
    let old = -sep;
    for (const i of picked) { old += best.rows[i].h + sep; for (const k of best.rows[i].blocks) need[k.f.i] += k.n * k.m; }
    const again = rand() < 0.5 && old < 4000 ? box(need, old - 0.5) : rows(need, 0.1 + rand() * 0.6, old);
    if (again && again.len < old - 0.01) gain = Date.now();
    if (again && again.len <= old + EPS) best = { rows: [...best.rows.filter((_, i) => !picked.has(i)), ...again.rows], len: best.len - old + again.len };
  }
  /* the same pieces as one free rectangle, a little shorter than before */
  function box(need, h) {
    for (let t = 0; t < 8; t++) { const left = [...need], blocks = []; for (let i = 0; i < items.length; i++) P.taste[i] = Math.exp((rand() - 0.5) * 1.4); P.fill(0, 0, W, h, left, 0.5, blocks); P.taste.fill(1); if (none(left)) { const real = extent(blocks, 0); return { rows: [{ h: real, blocks }], len: real }; } }
    return null;
  }
  let y = 0;
  const blocks = [];
  for (const r of best.rows.sort((a, b) => load(b) - load(a))) { for (const k of r.blocks) blocks.push({ ...k, y: k.y + y }); y += r.h + sep; }
  return { L: pieces(blocks), len: y - sep, floor, spins };
}

/* ---- sheet: the fewest sheets that give every quantity ---- */
export function packSheet(items, sep, W, H, { ms = 800, seed = 7, fixed = null, whole = false } = {}) {
  const rand = rng(seed), P = packer(items, sep, W, H, rand, whole), { F } = P, end = Date.now() + ms, area = W * H;
  const most = items.map((_, i) => Math.max(0, ...F.filter((f) => f.i === i).map((f) => Math.floor(((W + f.px) * (H + f.py)) / (f.px * f.py)))));
  if (items.some((_, i) => !F.some((f) => f.i === i && f.W <= W + EPS && f.H <= H + EPS))) return null;
  const counts = (r) => fixed || items.map((d) => Math.ceil(d.q / r)), sizeOf = (c) => c.reduce((a, n, i) => a + n * items[i].w * items[i].h, 0);
  const possible = (r) => { const c = counts(r); return c.every((n, i) => n <= most[i]) && sizeOf(c) <= area; };
  function place(c, until, tries = Infinity) {
    const hard = items.map(() => 1);
    P.taste.fill(1);
    let ok = null, seen = 0;
    for (let t = 0; t < tries && (t < 30 || Date.now() < until); t++) {
      const left = [...c], blocks = [];
      if (t) for (let k = 0; k < items.length; k++) P.taste[k] = hard[k] * (0.6 + rand() * 0.9);
      P.fill(0, 0, W, H, left, t ? 0.15 + rand() * 0.7 : 0, blocks);
      if (none(left)) { if (!ok || blocks.length < ok.length) ok = blocks; if (++seen > 12) break; }
      else if (!ok) left.forEach((n, i) => { hard[i] = Math.min(4, Math.max(0.5, hard[i] * (n ? 1.04 : 0.98))); });
    }
    return ok;
  }
  if (fixed) { const blocks = possible(1) && place(fixed, end); return blocks ? { L: pieces(blocks), counts: fixed } : null; }
  // only these numbers of sheets change what a sheet must hold
  const steps = new Set();
  items.forEach((d, i) => { for (let c = 1; c <= most[i]; c++) steps.add(Math.ceil(d.q / c)); });
  const runs = [...steps].sort((a, b) => a - b).filter(possible);
  if (!runs.length) return null;
  let lo = 0, hi = runs.length - 1, best = null;
  const attempt = (k, slice) => { const blocks = place(counts(runs[k]), Math.min(end, Date.now() + slice)); if (blocks) { best = { runs: runs[k], blocks }; hi = k; } return !!blocks; };
  if (!attempt(hi, ms / 3)) return null;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (!attempt(mid, ms / 14)) lo = mid + 1; }
  // the search above may give up too early on a number that is possible: spend the rest of the time below the best
  while (hi > 0 && Date.now() < end) { let won = false; for (let k = hi - 1; k >= Math.max(0, hi - 4) && Date.now() < end; k--) if (attempt(k, Math.max(20, (end - Date.now()) / 5))) { won = true; break; } if (!won && Date.now() + 25 > end) break; }
  const c = counts(best.runs);
  return { L: pieces(best.blocks), runs: best.runs, counts: c, floor: runs[0], blocks: best.blocks.length };
}
