/* The files of a finished montage: what the press prints and what the plotter or the die maker cuts.
   Every sheet and face is a page at its true size. The artwork is placed as it came, never redrawn. Lengths are mm from the top left. */
const { bytesFor, fitted, lies, outline, seenPage, sidesFor, turned } = await import("./montage_files.js" + new URL(import.meta.url).search);
const A = "./printflow-studio/assets/", PT = 72 / 25.4, LONG = 5000;
const n = (v) => String(+v.toFixed(4)), MAG = [0, 1, 0, 0];
const flip = (R, p) => (R.E.side ? { ...p, y: R.H - p.y - p.h, b: { ...p.b, top: p.b.bottom, bottom: p.b.top } } : { ...p, x: R.W - p.x - p.w, b: { ...p.b, left: p.b.right, right: p.b.left } });

/* the pages to print: one for each different sheet and face */
export function pressSheets(s, R) {
  if (R.kind === "book") return R.book.sheets.flatMap((sheet, i) => ["front", "back"].map((side) => {
    const B = R.book, I = R.input, q = B.spread, bl = I.bleedMm, a = B.turn ? I.pageHeightMm : I.pageWidthMm, c = B.turn ? I.pageWidthMm : I.pageHeightMm, one = s.ds[0]?.file;
    const L = sheet[side].map((no, j) => ({ d: 0, x: q.x + bl + (B.turn ? 0 : j * a), y: q.y + bl + (B.turn ? j * c : 0), w: a, h: c, k: B.turn ? 1 : 0, face: one && no <= one.np && no <= I.pageCount ? { ...one, p: no } : null,
      b: B.turn ? { left: bl, right: bl, top: j ? 0 : bl, bottom: j ? bl : 0 } : { top: bl, bottom: bl, left: j ? 0 : bl, right: j ? bl : 0 } }));
    const cx = q.x + q.w / 2, cy = q.y + q.h / 2; // where the sheet is folded, outside the finished size only
    return { W: R.W, H: R.H, L, back: side === "back", no: i + 1, of: B.sheets.length, runs: I.copies, whole: { x: q.x + bl, y: q.y + bl, w: q.w - 2 * bl, h: q.h - 2 * bl, b: { top: bl, bottom: bl, left: bl, right: bl } }, folds: B.turn ? [["h", cy]] : [["v", cx]] };
  }));
  const forms = R.forms || [{ L: R.L, need: R.need }], two = R.E.flip === "rv";
  return forms.flatMap((f, i) => (two ? [false, true] : [false]).map((back) => ({ W: R.W, H: R.H, back, no: i + 1, of: forms.length, runs: R.kind === "sheet" ? f.need : 1, marks: R.kind === "blk" && R.blk ? R.blocks.map((q) => ({ q, m: R.blk.mark, arrow: R.blockCfg?.arrowMm || 0, stroke: R.blockCfg?.stroke || 1 })) : null,
    L: f.L.map((p) => { const [side, k] = lies(R, p, back); return { ...(back ? flip(R, p) : p), k, face: s.ds[p.d][side], hind: side === "back" }; }) })));
}
/* one block alone, from its own corner */
export function blockSheet(s, R, i) {
  const q = R.blocks[i], [all] = pressSheets(s, R);
  return { ...all, W: q.w, H: q.h, L: all.L.filter((p) => p.x >= q.x - 0.01 && p.x < q.x + q.w && p.y >= q.y - 0.01 && p.y < q.y + q.h).map((p) => ({ ...p, x: p.x - q.x, y: p.y - q.y })), marks: [{ ...all.marks[i], q: { ...q, x: 0, y: 0 } }] };
}
/* PDF readers stop at 5 m: a longer feed is cut between two rows, where no piece is */
function parts(sheet, most = LONG) {
  if (sheet.H <= most) return [sheet];
  const spans = [...sheet.L.map((p) => [p.y - p.b.top, p.y + p.h + p.b.bottom]), ...(sheet.marks || []).map((k) => [k.q.y, k.q.y + k.q.h])].sort((a, b) => a[0] - b[0]), gaps = [];
  let end = 0;
  for (const [a, b] of spans) { if (a > end - 0.001) gaps.push(end ? (a + end) / 2 : 0); end = Math.max(end, b); }
  gaps.push(sheet.H);
  const out = []; let from = 0;
  for (let i = 1; i < gaps.length; i++) if (i === gaps.length - 1 || gaps[i + 1] - from > most) { out.push([from, gaps[i]]); from = gaps[i]; }
  return out.map(([a, b], i) => ({ ...sheet, H: b - a, part: i + 1, parts: out.length, L: sheet.L.filter((p) => p.y >= a && p.y < b).map((p) => ({ ...p, y: p.y - a })), marks: sheet.marks?.filter((k) => k.q.y >= a - 0.01 && k.q.y < b).map((k) => ({ ...k, q: { ...k.q, y: k.q.y - a } })) }));
}

/* lines in the margins that show where to cut: each stops before it would print on another piece */
export function cropMarks(sheet) {
  if (sheet.marks) return [];
  const L = sheet.whole ? [sheet.whole] : sheet.L, out = [], away = 1, long = 4, cell = 60, grid = new Map(), eps = 0.02;
  if (L.length > 2500) return [];
  const box = (p) => [p.x - p.b.left, p.y - p.b.top, p.x + p.w + p.b.right, p.y + p.h + p.b.bottom], each = (x0, y0, x1, y1, f) => { for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) for (let j = Math.floor(y0 / cell); j <= Math.floor(y1 / cell); j++) f(i + ":" + j); };
  L.forEach((p, i) => each(...box(p), (k) => { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }));
  const free = (x0, y0, x1, y1) => { if (x0 < 0.5 || y0 < 0.5 || x1 > sheet.W - 0.5 || y1 > sheet.H - 0.5) return false; let ok = true; each(x0, y0, x1, y1, (k) => { for (const i of grid.get(k) || []) { const [a, b, c, d] = box(L[i]); if (a < x1 + eps && c > x0 - eps && b < y1 + eps && d > y0 - eps) ok = false; } }); return ok; };
  const seen = new Set(), add = (x0, y0, x1, y1) => { const k = [x0, y0, x1, y1].map((v) => v.toFixed(2)).join(); if (!seen.has(k)) { seen.add(k); out.push([x0, y0, x1, y1]); } };
  for (const p of L) for (const len of [long, 2.5]) { // a shorter one when there is little room
    let miss = 0;
    for (const x of [p.x, p.x + p.w]) for (const [y0, y1] of [[p.y - p.b.top - away - len, p.y - p.b.top - away], [p.y + p.h + p.b.bottom + away, p.y + p.h + p.b.bottom + away + len]]) free(x, y0, x, y1) ? add(x, y0, x, y1) : miss++;
    for (const y of [p.y, p.y + p.h]) for (const [x0, x1] of [[p.x - p.b.left - away - len, p.x - p.b.left - away], [p.x + p.w + p.b.right + away, p.x + p.w + p.b.right + away + len]]) free(x0, y, x1, y) ? add(x0, y, x1, y) : miss++;
    if (!miss) break;
  }
  const w = sheet.whole;
  for (const [way, at] of sheet.folds || []) if (way === "v") for (const [a, b] of [[w.y - w.b.top - away - long, w.y - w.b.top - away], [w.y + w.h + w.b.bottom + away, w.y + w.h + w.b.bottom + away + long]]) { if (a > 0.5 && b < sheet.H - 0.5) out.push([at, a, at, b, 1]); } else for (const [a, b] of [[w.x - w.b.left - away - long, w.x - w.b.left - away], [w.x + w.w + w.b.right + away, w.x + w.w + w.b.right + away + long]]) if (a > 0.5 && b < sheet.W - 0.5) out.push([a, at, b, at, 1]);
  return out;
}

/* the cutting and folding lines of every piece on its sheet */
export function cutLines(s, sheet) {
  const cut = [], fold = [], cache = new Map(), pieces = sheet.whole ? [{ ...sheet.whole, d: 0, k: 0 }] : sheet.L;
  for (const p of pieces) {
    const d = sheet.whole ? { w: p.w, h: p.h } : s.ds[p.d], w = +d.w, h = +d.h, key = p.d + (p.hind ? "b" : "");
    if (!cache.has(key)) { const o = outline(d.cut, w, h), seen = (list) => (p.hind || sheet.back ? list.map(([op, ...v]) => [op, ...v.map((x, i) => (i % 2 ? x : w - x))]) : list); cache.set(key, { cut: seen(o.cut), fold: seen(o.fold) }); }
    const m = turned(p, p.k), o = cache.get(key), put = (list) => list.map(([op, ...v]) => { const out = [op]; for (let i = 0; i < v.length; i += 2) out.push(m[0] * v[i] + m[2] * v[i + 1] + m[4], m[1] * v[i] + m[3] * v[i + 1] + m[5]); return out; });
    cut.push(put(o.cut)); if (o.fold.length) fold.push(put(o.fold));
  }
  if (cut.reduce((a, p) => a + p.length, 0) > 1500000) throw Object.assign(new Error("خطوط القص كثيرة جدًا لملف واحد. بسّط المسار أو قلّل القطع."), { told: true });
  return { cut, fold };
}
/* for the offset press, in the empty margins only: crosses to lay one colour on another, and a bar of the four inks to read
   their strength across the sheet. The bar stands at the free end of the sheet, away from the grippers */
export function pressMarks(sheet) {
  const box = sheet.whole ? [sheet.whole] : sheet.L, x0 = Math.min(...box.map((p) => p.x - p.b.left)), x1 = Math.max(...box.map((p) => p.x + p.w + p.b.right)), y0 = Math.min(...box.map((p) => p.y - p.b.top)), y1 = Math.max(...box.map((p) => p.y + p.h + p.b.bottom));
  const lines = cropMarks(sheet), clear = (x, y, r) => !lines.some(([a, b, c, d]) => a < x + r && c > x - r && b < y + r && d > y - r), crosses = [], bar = [], r = 2;
  for (const x of [x0 / 2, (x1 + sheet.W) / 2]) if (Math.min(x, sheet.W - x) >= r + 0.8) for (const [from, dir] of [[y0 + 6, 1], [y1 - 6, -1]]) for (let k = 0; k < 40; k++) if (clear(x, from + dir * k, r + 0.4)) { crosses.push([x, from + dir * k, r]); break; }
  if (y0 >= 6) { const h = Math.min(5, y0 - 2.5), y = y0 - 1 - h, inks = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0.5, 0, 0, 0], [0, 0.5, 0, 0], [0, 0, 0.5, 0], [0, 0, 0, 0.5]]; let i = 0;
    for (let x = x0; x + 5 <= x1 + 0.01; x += 5) if (!lines.some(([a, b, c, d]) => a < x + 5.4 && c > x - 0.4 && b < y + h && d > y)) bar.push([x, y, 5, h, inks[i++ % 8]]); }
  return { crosses, bar };
}
const pathPdf = (list) => list.map(([op, ...v]) => v.map(n).join(" ") + ({ M: " m", L: " l", C: " c", Z: "h" })[op]).join("\n");

/* one PDF. art: the customers' files.  crop: marks around the pieces.  lines: cutting lines as their own inks.  note: a small line in the margin */
export async function makePdf(s, sheets, { art = true, crop = true, lines = false, note = "", frames = false, press = false } = {}, tell) {
  const L = await import(A + "pdf-lib-1.17.1.js"), { PDFDocument, PDFName } = L, doc = await PDFDocument.create({ updateMetadata: false }), ctx = doc.context, name = PDFName.of;
  const pages = sheets.flatMap((x) => parts(x)), faces = new Map(), keyOf = (f) => f.h + "/" + f.p;
  if (art) {
    const by = new Map();
    for (const p of pages) for (const c of p.L) if (c.face && !faces.has(keyOf(c.face))) { faces.set(keyOf(c.face), null); if (!by.has(c.face.h)) by.set(c.face.h, { t: c.face.t, list: [] }); by.get(c.face.h).list.push(c.face); }
    let done = 0;
    for (const [hash, { t, list }] of by) {
      const bytes = await bytesFor(hash);
      if (t !== "pdf") { const img = t === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes); faces.set(keyOf(list[0]), { ref: img.ref, m: (f) => [f.w, 0, 0, -f.l, 0, f.l] }); }
      else {
        const src = await PDFDocument.load(bytes, { updateMetadata: false }), full = list.map((f) => [f, src.getPage(f.p - 1)]).filter(([, p]) => p.node.Contents()), seen = full.map(([, p]) => seenPage(L, p));
        const got = full.length ? await doc.embedPages(full.map(([, p]) => p), seen.map((v) => v.crop), seen.map(() => [1, 0, 0, 1, 0, 0])) : [];
        got.forEach((x, i) => { const v = seen[i]; faces.set(keyOf(full[i][0]), { ref: x.ref, m: (f) => { const a = f.w / v.w, b = f.l / v.l; return [v.m[0] * a, v.m[1] * b, v.m[2] * a, v.m[3] * b, v.m[4] * a, v.m[5] * b]; } }); });
      }
      tell?.(++done, by.size);
    }
  }
  const ink = (label, c, k) => ctx.obj([name("Separation"), name(label), name("DeviceCMYK"), ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [0, 0, 0, 0], C1: c, N: 1 })]);
  const inks = ctx.register(ctx.obj({ All: ink("All", [1, 1, 1, 1]), Cut: ink("CutContour", MAG), Fold: ink("Fold", [1, 0, 0, 0]) })), font = note ? await doc.embedFont(L.StandardFonts.Helvetica) : null;
  for (const sh of pages) {
    const page = doc.addPage([sh.W * PT, sh.H * PT]), out = [`q ${n(PT)} 0 0 ${n(-PT)} 0 ${n(sh.H * PT)} cm`], used = {};
    if (art) for (const p of sh.L) {
      const got = p.face && faces.get(keyOf(p.face)); if (!got) continue;
      const id = "A" + got.ref.objectNumber; used[id] = got.ref;
      const w = p.k % 2 ? p.h : p.w, h = p.k % 2 ? p.w : p.h, want = sidesFor(p.b, p.k), b = want.map((v) => v || (s.one ? 0.25 : 0.1)), f = p.face, a = fitted(f, w, h, want), /* a hair over a shared cut, so no white line shows there */ q = got.m(f), m = [q[0] * a.sx, q[1] * a.sy, q[2] * a.sx, q[3] * a.sy, q[4] * a.sx + a.x, q[5] * a.sy + a.y];
      out.push("q " + turned(p, p.k).map(n).join(" ") + " cm");
      const inside = 0.1, have = f.fit === "mirror" ? [Math.max(-inside, (f.bl || 0) * a.sx - inside), Math.max(-inside, (f.bl || 0) * a.sy - inside)] : null;
      const cols = [[have ? -Math.min(b[0], have[0]) : -b[0], have ? w + Math.min(b[2], have[0]) : w + b[2], 1, 0]], rows = [[have ? -Math.min(b[1], have[1]) : -b[1], have ? h + Math.min(b[3], have[1]) : h + b[3], 1, 0]];
      if (have) { // the colour does not go far enough past the cut: the drawing goes on as its own reflection
        if (b[0] > have[0] + 0.001) cols.push([-b[0], -have[0], -1, -2 * have[0]]); if (b[2] > have[0] + 0.001) cols.push([w + have[0], w + b[2], -1, 2 * (w + have[0])]);
        if (b[1] > have[1] + 0.001) rows.push([-b[1], -have[1], -1, -2 * have[1]]); if (b[3] > have[1] + 0.001) rows.push([h + have[1], h + b[3], -1, 2 * (h + have[1])]);
      }
      for (const [x0, x1, kx, dx] of cols) for (const [y0, y1, ky, dy] of rows) out.push(`q ${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(y1 - y0)} re W n ${[m[0] * kx, m[1] * ky, m[2] * kx, m[3] * ky, m[4] * kx + dx, m[5] * ky + dy].map((v) => String(+v.toFixed(7))).join(" ")} cm /${id} Do Q`);
      out.push("Q");
    }
    if (frames) for (const p of sh.L) if (!p.face) out.push(`0 0 0 1 K 0.15 w ${n(p.x + 0.5)} ${n(p.y + 0.5)} ${n(p.w - 1)} ${n(p.h - 1)} re S 1 0 0 0 K ${n(p.x + 1)} ${n(p.y + 1)} ${n(p.w - 2)} ${n(p.h - 2)} re S`);
    if (art && sh.marks) for (const { q, m, arrow, stroke } of sh.marks) { // read by the camera of the plotter
      const x = q.x + m.x, y = q.y + m.y, r = x + m.w, d = y + m.h, z = m.len;
      out.push(`0 0 0 1 K ${n(stroke)} w`, ...[[x, y, 1, 1], [r, y, -1, 1], [x, d, 1, -1], [r, d, -1, -1]].map(([i, j, u, v]) => `${n(i)} ${n(j + v * z)} m ${n(i)} ${n(j)} l ${n(i + u * z)} ${n(j)} l S`));
      if (arrow) { const c = q.x + q.w / 2; out.push(`0 0 0 1 k ${n(c)} ${n(q.y + arrow * 0.2)} m ${n(c + arrow * 0.32)} ${n(q.y + arrow * 0.75)} l ${n(c - arrow * 0.32)} ${n(q.y + arrow * 0.75)} l h f`); }
    }
    if (crop) { const list = cropMarks(sh); if (list.length) out.push("/All CS 1 SCN 0.1 w", ...list.map(([a, b, c, d, dash]) => `${dash ? "[1 0.6] 0 d " : ""}${n(a)} ${n(b)} m ${n(c)} ${n(d)} l S${dash ? " [] 0 d" : ""}`)); }
    if (press) { const { crosses, bar } = pressMarks(sh);
      out.push(...bar.map(([x, y, w, h, c]) => `${c.map(n).join(" ")} k ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`), "/All CS 1 SCN 0.1 w", ...crosses.map(([x, y, r]) => { const c = r * 0.6, q = c * 0.5523, a = (...v) => v.map(n).join(" "); return `${a(x - r, y)} m ${a(x + r, y)} l S ${a(x, y - r)} m ${a(x, y + r)} l S ${a(x + c, y)} m ${a(x + c, y + q, x + q, y + c, x, y + c)} c ${a(x - q, y + c, x - c, y + q, x - c, y)} c ${a(x - c, y - q, x - q, y - c, x, y - c)} c ${a(x + q, y - c, x + c, y - q, x + c, y)} c S`; })); }
    if (lines) { const { cut, fold } = cutLines(s, sh); if (fold.length) out.push("/Fold CS 1 SCN 0.1 w [3 1.5] 0 d", ...fold.map((p) => pathPdf(p) + " S"), "[] 0 d"); out.push("/Cut CS 1 SCN 0.1 w", ...cut.map((p) => pathPdf(p) + " S")); }
    if (note) {
      const top = Math.min(...sh.L.map((p) => p.y - p.b.top), sh.H), text = [note, sh.of > 1 ? `Sheet ${sh.no}/${sh.of}` : "", sheets.some((x) => x.back) ? (sh.back ? "Back" : "Front") : "", sh.parts > 1 ? `Part ${sh.part}/${sh.parts}` : "", sh.runs > 1 ? `x ${sh.runs}` : "", `${n(sh.W)} x ${n(sh.H)} mm`].filter(Boolean).join("   ");
      const low = sh.H - Math.max(...sh.L.map((p) => p.y + p.h + p.b.bottom)), y = top >= 9.5 ? (press ? 2.6 : 4) : low >= 9.5 ? sh.H - 2.5 : 0; // only where the margin is empty
      if (y) { used.font = font; out.push(`BT 0 0 0 1 k /F ${n(2.2)} Tf 1 0 0 -1 8 ${n(y)} Tm (${text.replace(/[^\x20-\x7e]/g, "").replace(/([()\\])/g, "\\$1")}) Tj${press ? ["1 0 0 0", "0 1 0 0", "0 0 1 0", "0 0 0 1"].map((c, i) => ` ${c} k (   ${["Cyan", "Magenta", "Yellow", "Black"][i]}) Tj`).join("") : ""} ET`); }
    }
    out.push("Q");
    const { font: f, ...objects } = used;
    page.node.set(name("Resources"), ctx.obj({ XObject: objects, ColorSpace: inks, ...(f && { Font: { F: f.ref } }) }));
    page.node.set(name("Contents"), ctx.register(ctx.flateStream(out.join("\n"))));
  }
  doc.catalog.set(name("ViewerPreferences"), ctx.obj({ PrintScaling: name("None") })); // real size, whatever the reader proposes
  doc.setProducer("Raqmi Atelier"); doc.setCreator("Raqmi Atelier");
  return { blob: new Blob([await doc.save()], { type: "application/pdf" }), pages: pages.length, cutFeed: pages.some((p) => p.parts > 1) };
}

export function makeSvg(s, sheet) {
  const { cut, fold } = cutLines(s, sheet), d = (p) => p.map(([op, ...v]) => op + v.map(n).join(" ")).join(""), layer = (id, color, list, dash) => (list.length ? `<g id="${id}" fill="none" stroke="${color}" stroke-width="0.1"${dash ? ' stroke-dasharray="3 1.5"' : ""}>${list.map((p) => `<path d="${d(p)}"/>`).join("")}</g>` : "");
  return new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${n(sheet.W)}mm" height="${n(sheet.H)}mm" viewBox="0 0 ${n(sheet.W)} ${n(sheet.H)}">${layer("CutContour", "#ff00ff", cut)}${layer("Fold", "#00a0e0", fold, 1)}</svg>`], { type: "image/svg+xml" });
}
/* DXF for cutting tables and die makers: curves become short straight steps, within two hundredths of a millimetre */
export function makeDxf(s, sheet) {
  const { cut, fold } = cutLines(s, sheet), out = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009", "9", "$INSUNITS", "70", "4", "9", "$EXTMIN", "10", "0", "20", "0", "9", "$EXTMAX", "10", n(sheet.W), "20", n(sheet.H), "0", "ENDSEC", "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", "2"];
  for (const [a, c] of [["CUT", 1], ["FOLD", 5]]) out.push("0", "LAYER", "2", a, "70", "0", "62", String(c), "6", "CONTINUOUS");
  out.push("0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES");
  const line = (layer, pts, closed) => { if (pts.length < 2) return; out.push("0", "POLYLINE", "8", layer, "66", "1", "70", closed ? "1" : "0", "10", "0", "20", "0"); for (const [x, y] of pts) out.push("0", "VERTEX", "8", layer, "10", n(x), "20", n(sheet.H - y)); out.push("0", "SEQEND", "8", layer); };
  for (const [layer, list] of [["CUT", cut], ["FOLD", fold]]) for (const path of list) {
    let pts = [];
    for (const [op, ...v] of path) {
      if (op === "M") { line(layer, pts, false); pts = [v]; }
      else if (op === "L") pts.push(v);
      else if (op === "C") { const [x, y] = pts.at(-1), size = Math.hypot(v[0] - x, v[1] - y) + Math.hypot(v[2] - v[0], v[3] - v[1]) + Math.hypot(v[4] - v[2], v[5] - v[3]), k = Math.min(200, Math.max(4, Math.ceil(Math.sqrt(size) * 3.2))); for (let i = 1; i <= k; i++) { const t = i / k, q = 1 - t; pts.push([0, 1].map((j) => q * q * q * [x, y][j] + 3 * q * q * t * v[j] + 3 * q * t * t * v[2 + j] + t * t * t * v[4 + j])); } }
      else if (pts.length) { const a = pts[0], b = pts.at(-1); if (pts.length > 2 && Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.002) pts.pop(); line(layer, pts, true); pts = [a]; }
    }
    if (pts.length > 1) line(layer, pts, false);
  }
  out.push("0", "ENDSEC", "0", "EOF");
  return new Blob([out.join("\r\n") + "\r\n"], { type: "application/dxf" });
}
