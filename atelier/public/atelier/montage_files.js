/* Reads what a customer sends: artwork (PDF, AI, SVG, PNG, JPG, TIFF) and cutting lines (PDF, AI, SVG, DXF).
   Everything is found in the file itself: the finished size, the bleed that is really drawn, the cutting and folding
   lines, two faces. Files are read in the browser; only the file that will be printed is sent and kept.
   Lengths are mm from the top left of the page as it is seen. */
const A = "./printflow-studio/assets/", MM = 25.4 / 72, LIMIT = 24e6;
const lib = () => import(A + "pdf-lib-1.17.1.js"), trace = () => import(A + "auto-trace.js?v=20");
const stop = (t) => { throw Object.assign(new Error(t), { told: true }); };
const r2 = (n) => Math.round(n * 100) / 100, r5 = (n) => Math.round(n * 1e5) / 1e5;
export const ART = ".pdf,.ai,.svg,.png,.jpg,.jpeg,.tif,.tiff", DIE = ".pdf,.ai,.svg,.dxf";

/* ---- names that say what a line is for, in the languages files come in ---- */
const plain = (t) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s_:.\-]/g, "").replace(/\d+$/, "");
const CUTS = /^((perf|kiss|thru|through|die)?cut(contour|line|lines|path|ting|through)?|contourcut|contour|(trace|traces|ligne|lignes|forme|formes|contour)(de)?(la)?(coupe|decoupe)|decoupes?|coupes?|formes?|dielines?|die|stanz(e|en|kontur|linie)?|troquel|قص|خطالقص|خطوطالقص)$/;
const FOLDS = /^(folds?|foldlines?|crease|creasing|creases|scor(e|ing)|plis?|pliage|rainage|rainants?|rainures?|raineur|perfo?|perforations?|perforated|rill(en|linie)?|طي|خطالطي|خطوطالطي|ثني)$/;
export const lineUse = (name) => (CUTS.test(plain(name)) ? "cut" : FOLDS.test(plain(name)) ? "fold" : "");

/* ---- PDF drawing commands ---- */
function* commands(src) {
  const tok = /[\s\0]+|%[^\r\n]*|\/[^\s()[\]<>/%{}]*|<<|>>|<[^>]*>|\(|\[|\]|[^\s()[\]<>/%{}]+|[{})>]/gy;
  let args = [], list = null, depth = 0, m, begin = 0;
  while ((m = tok.exec(src))) {
    const t = m[0], c = t[0];
    if (c === "%" || /^[\s\0]/.test(t)) continue;
    if (t === "(") { let i = tok.lastIndex, n = 1; while (n && i < src.length) { const k = src[i++]; if (k === "\\") i++; else if (k === "(") n++; else if (k === ")") n--; } tok.lastIndex = i; if (!depth) (list || args).push(null); continue; }
    if (t === "<<") { depth++; continue; }
    if (t === ">>") { depth--; if (!depth) args.push(null); continue; }
    if (depth) continue;
    if (t === "[") { list = []; continue; }
    if (t === "]") { args.push(list || []); list = null; continue; }
    if (c === "/") { (list || args).push(t.slice(1).replace(/#([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)))); continue; }
    if (c === "<") { (list || args).push(null); continue; }
    if (/^[-+.\d]/.test(t)) { (list || args).push(parseFloat(t)); continue; }
    if (t === "true" || t === "false" || t === "null") { (list || args).push(null); continue; }
    if (t === "BI") { const end = /[\s]EI(?=[\s]|$)/g; end.lastIndex = src.indexOf("ID", tok.lastIndex); const e = end.exec(src); tok.lastIndex = e ? end.lastIndex : src.length; yield { op: "BI", args: [], begin, start: m.index, end: tok.lastIndex }; begin = tok.lastIndex; args = []; continue; }
    yield { op: t, args, begin, start: m.index, end: tok.lastIndex }; begin = tok.lastIndex; args = [];
  }
}
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const latin = (b) => { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return s; };
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v || 0)) * 255).toString(16).padStart(2, "0")).join("");
const ink4 = (c, m, y, k) => hex((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k));

/* Follows a page and the drawings nested in it. seen(path) is told of every painted path; what it answers "drop" to, and
   everything on a hidden layer, is taken out of the page. */
async function follow(doc, page, seen) {
  const L = await lib(), { PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = L, ctx = doc.context, get = (d, k) => (d && d.lookup ? d.lookup(PDFName.of(k)) : undefined);
  const text = (o) => (o?.decodeText ? o.decodeText() : o?.asString ? o.asString().replace(/^\//, "") : ""), nums = (a) => (a instanceof PDFArray ? a.asArray().map((v) => ctx.lookup(v)?.asNumber?.() ?? 0) : null);
  const decode = (st) => (st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st?.getContents ? st.getUnencodedContents?.() || st.getContents() : new Uint8Array());
  const off = new Set((get(get(get(doc.catalog, "OCProperties"), "D"), "OFF")?.asArray?.() || []).map(String)), facts = { text: false, image: false, dropped: 0 }, done = new Map();
  let total = 0;
  const run = (src, res, M, depth) => {
    total += src.length;
    if (total > 4e7) return null;
    const layers = get(res, "Properties"), spaces = get(res, "ColorSpace"), objects = get(res, "XObject"), edits = [], cut = (from, to, by) => edits.push([from, to, by]);
    let g = { m: M, spot: "", color: "#000000", fspot: "", dash: false, sp: null }, stack = [], tags = [], path = [], cur = [0, 0], start = [0, 0];
    const spotOf = (n) => { const a = spaces && spaces.lookup(PDFName.of(n)); return a instanceof PDFArray && /Separation/.test(String(a.lookup(0))) ? text(a.lookup(1)).replace(/#([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))) : ""; };
    const layerOf = (n) => { const ref = layers?.get(PDFName.of(n)), o = ref && ctx.lookup(ref); return o ? { name: text(get(o, "Name")), hidden: off.has(String(ref)) } : null; };
    const pt = (x, y) => { cur = [x, y]; return at(g.m, x, y); };
    for (const { op, args: a, begin, start: from, end } of commands(src)) {
      const top = tags.findLast((t) => t && (t.hidden || t.name)), hidden = tags.some((t) => t?.hidden), use = tags.map((t) => t && lineUse(t.name)).find(Boolean) || "";
      if (op === "q") stack.push({ ...g });
      else if (op === "Q") g = stack.pop() || g;
      else if (op === "cm") g.m = mul(g.m, a);
      else if (op === "BDC" || op === "BMC") tags.push(a[0] === "OC" && typeof a[1] === "string" ? layerOf(a[1]) : null);
      else if (op === "EMC") tags.pop();
      else if (op === "d") g.dash = (a[0] || []).some((v) => v > 0);
      else if (op === "CS") { g.spot = spotOf(a[0]); g.color = "#000000"; }
      else if (op === "cs") g.fspot = spotOf(a[0]);
      else if (op === "RG") { g.spot = ""; g.color = hex(...a); } else if (op === "G") { g.spot = ""; g.color = hex(a[0], a[0], a[0]); } else if (op === "K") { g.spot = ""; g.color = ink4(...a); }
      else if (op === "SC" || op === "SCN") { const n = a.filter((v) => typeof v === "number"); if (!g.spot) g.color = n.length === 4 ? ink4(...n) : n.length === 3 ? hex(...n) : n.length === 1 ? hex(n[0], n[0], n[0]) : g.color; }
      else if (op === "rg" || op === "g" || op === "k") g.fspot = "";
      else if (op === "m") { path.push(["M", ...pt(a[0], a[1])]); start = cur; }
      else if (op === "l") path.push(["L", ...pt(a[0], a[1])]);
      else if (op === "c") path.push(["C", ...at(g.m, a[0], a[1]), ...at(g.m, a[2], a[3]), ...pt(a[4], a[5])]);
      else if (op === "v") path.push(["C", ...at(g.m, ...cur), ...at(g.m, a[0], a[1]), ...pt(a[2], a[3])]);
      else if (op === "y") path.push(["C", ...at(g.m, a[0], a[1]), ...at(g.m, a[2], a[3]), ...pt(a[2], a[3])]);
      else if (op === "h") { path.push(["Z"]); cur = start; }
      else if (op === "re") { const [x, y, w, h] = a; path.push(["M", ...pt(x, y)], ["L", ...pt(x + w, y)], ["L", ...pt(x + w, y + h)], ["L", ...pt(x, y + h)], ["Z"]); cur = start = [x, y]; }
      else if (/^([SsfFn]|f\*|[Bb]\*?)$/.test(op)) {
        const line = /^[SsBb]/.test(op), fill = /^[fFBb]/.test(op), close = op === "s" || op[0] === "b";
        if (close && path.length) path.push(["Z"]);
        if (op !== "n" && path.length) {
          const what = hidden ? "drop" : seen({ path, line, fill, spot: line ? g.spot : "", fspot: fill ? g.fspot : "", layer: top?.name || "", use, color: line ? g.color : "", dash: line && g.dash });
          if (what) { const keep = what === "line" && fill; cut(from, end, keep ? (close ? "h " : "") + (op.endsWith("*") ? "f*" : "f") : "n"); facts.dropped++; }
        }
        path = [];
      } else if (["Tj", "TJ", "'", '"', "sh", "BI", "Do"].includes(op)) {
        const form = op === "Do" && objects?.lookup(PDFName.of(a[0]));
        if (hidden || (use && op !== "Do")) { cut(begin, end, " "); facts.dropped++; }
        else if (form?.dict && String(get(form.dict, "Subtype")) === "/Form") {
          const ref = String(objects.get(PDFName.of(a[0]))), oc = form.dict.get(PDFName.of("OC")), layer = oc && ctx.lookup(oc);
          if (oc && off.has(String(oc))) { cut(begin, end, " "); facts.dropped++; }
          else if (depth < 8) {
            const inner = get(form.dict, "Resources") || res, code = latin(decode(form)), named = layer ? text(get(layer, "Name")) : "";
            if (named) tags.push({ name: named });
            const made = run(code, inner, mul(g.m, nums(get(form.dict, "Matrix")) || [1, 0, 0, 1, 0, 0]), depth + 1);
            if (named) tags.pop();
            if (made != null && made !== code && !done.has(ref)) {
              done.set(ref, 1);
              const d = form.dict.clone(ctx); for (const k of ["Filter", "DecodeParms", "Length"]) d.delete(PDFName.of(k));
              const fresh = ctx.flateStream(bytesOf(made)); for (const [k, v] of d.entries()) if (!fresh.dict.has(k)) fresh.dict.set(k, v);
              objects.set(PDFName.of(a[0]), ctx.register(fresh));
            }
          }
        } else if (op === "Do" || op === "BI" || op === "sh") facts.image = true; else facts.text = true;
      }
    }
    if (!edits.length) return src;
    let out = "", from = 0;
    for (const [x, y, by] of edits) { out += src.slice(from, x) + " " + by + " "; from = y; }
    return out + src.slice(from);
  };
  const c = page.node.Contents();
  if (!c) return facts;
  const src = (c instanceof PDFArray ? c.asArray() : [c]).map((x) => latin(decode(ctx.lookup(x)))).join("\n"), made = run(src, page.node.Resources() || PDFDict.withContext(ctx), [1, 0, 0, 1, 0, 0], 0);
  if (made != null && made !== src) page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream(bytesOf(made))));
  return facts;
}

/* the page as it is seen: from its own points to mm from the top left */
export function seenPage(L, page) {
  const { x, y, width: w, height: h } = page.getCropBox(), unit = (page.node.lookup(L.PDFName.of("UserUnit"))?.asNumber?.() || 1) * MM, turn = ((page.getRotation().angle % 360) + 360) % 360;
  const m = turn === 90 ? [0, unit, unit, 0, -y * unit, -x * unit] : turn === 180 ? [-unit, 0, 0, unit, (x + w) * unit, -y * unit] : turn === 270 ? [0, -unit, -unit, 0, (y + h) * unit, (x + w) * unit] : [unit, 0, 0, -unit, -x * unit, (y + h) * unit];
  return { m, w: (turn % 180 ? h : w) * unit, l: (turn % 180 ? w : h) * unit, crop: { left: x, bottom: y, right: x + w, top: y + h } };
}
const mapPath = (path, m) => path.map(([op, ...c]) => { const out = [op]; for (let i = 0; i < c.length; i += 2) out.push(...at(m, c[i], c[i + 1])); return out; });
/* the true edges of curves, not of their handles */
export function bounds(paths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const path of paths) { let c = [0, 0]; for (const [op, ...p] of path) { if (op === "Z") continue; if (op === "C") for (let t = 1; t < 24; t++) { const k = t / 24, q = 1 - k; add(q * q * q * c[0] + 3 * q * q * k * p[0] + 3 * q * k * k * p[2] + k * k * k * p[4], q * q * q * c[1] + 3 * q * q * k * p[1] + 3 * q * k * k * p[3] + k * k * k * p[5]); } c = p.slice(-2); add(...c); } }
  return x1 > x0 || y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
/* the same lines as shares of the piece they cut */
const shares = (paths, b) => paths.flatMap((p) => p.map(([op, ...c]) => [op, ...c.map((v, i) => r5(i % 2 ? (v - b.y) / b.h : (v - b.x) / b.w))]));

/* ---- pictures of the pages ---- */
let pdfjs;
async function openPdf(bytes) {
  if (!pdfjs) { pdfjs = await import(A + "pdf-ClZ_1Nv1.js"); pdfjs.GlobalWorkerOptions.workerSrc = (await import(A + "pdf.worker.min-BIG6p7gg.js")).default; }
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  task.onPassword = () => task.destroy();
  return task.promise.catch(() => stop("الملف محمي أو تالف. احفظه من جديد بلا كلمة مرور."));
}
const canvasOf = (w, h) => Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
async function pageCanvas(doc, n, most, clear) {
  const page = await doc.getPage(n), v = page.getViewport({ scale: 1 }), view = page.getViewport({ scale: most / Math.max(v.width, v.height) }), c = canvasOf(view.width, view.height);
  await page.render({ canvasContext: c.getContext("2d", { willReadFrequently: true }), viewport: view, ...(clear && { background: "rgba(0,0,0,0)" }) }).promise;
  page.cleanup();
  return c;
}
function pictureCanvas(img, most) { const k = Math.min(1, most / Math.max(img.width, img.height)), c = canvasOf(img.width * k, img.height * k), g = c.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); return c; }
function thumb(c, most = 560) { const k = Math.min(1, most / Math.max(c.width, c.height)), t = canvasOf(c.width * k, c.height * k), g = t.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, t.width, t.height); g.imageSmoothingQuality = "high"; g.drawImage(c, 0, 0, t.width, t.height); return linkTo(t.toDataURL("image/jpeg", 0.86)); }
const links = new Map(); // the same drawing always has the same link
function linkTo(data) { if (!links.has(data)) { const b = atob(data.split(",")[1]); links.set(data, URL.createObjectURL(new Blob([bytesOf(b)], { type: "image/jpeg" }))); } return links.get(data); }

/* ---- what is really drawn near the edges ---- */
const inkOf = (c) => { const { width: W, height: H } = c, d = c.getContext("2d").getImageData(0, 0, W, H).data; return (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return false; const i = (y * W + x) * 4; return Math.min(d[i], d[i + 1], d[i + 2]) < 244 && d[i + 3] > 12; }; };
/* printed crop marks: thin lines in the margins, at the same place at both ends of the page and centred on it */
function markedTrim(c, ink, k) {
  const pairs = (across, along, on) => {
    const deep = Math.min(26 * k, along * 0.2), thin = 1.2 * k, clean = 0.8 * k;
    const lines = (y0, dir) => {
      const hits = new Map();
      for (let s = 0; s < deep; s++) { const y = y0 + dir * s; let from = -1; for (let x = 0; x <= across; x++) { const v = x < across && on(x, y); if (v && from < 0) from = x; if (!v && from >= 0) { const n = x - from; if (n <= thin && !on(from - clean, y) && !on(x + clean, y)) { const mid = Math.round((from + x - 1) / 2); for (const q of [mid - 1, mid, mid + 1]) hits.set(q, (hits.get(q) || 0) + 1); } from = -1; } } }
      const good = [...hits].filter(([, n]) => n >= 1.6 * k).sort((a, b) => b[1] - a[1]), out = [];
      for (const [x] of good) if (!out.some((o) => Math.abs(o - x) < 0.8 * k)) out.push(x);
      return out;
    };
    const a = lines(0, 1), b = lines(along - 1, -1), both = a.filter((x) => b.some((y) => Math.abs(x - y) <= Math.max(1.5, 0.35 * k))).sort((x, y) => x - y);
    let best = null;
    for (const x of both) for (const y of both) if (y - x > across * 0.3 && Math.abs(x + y - (across - 1)) <= Math.max(2, 0.8 * k) && x > 1.5 * k && (!best || y - x < best[1] - best[0])) best = [x, y];
    return best;
  };
  const x = pairs(c.width, c.height, ink), y = x && pairs(c.height, c.width, (a, b) => ink(b, a));
  if (!y) return null;
  const l = (x[0] + c.width - x[1]) / 2 / k, m = (y[0] + c.height - y[1]) / 2 / k; // marks are drawn the same on both sides
  return [l, m, l, m];
}
/* need: colour reaches the cut on some side.  have: how far it goes on past the cut there */
function reach(c, ink, k, box) {
  const [l, t, r, b] = box.map((v) => v * k), W = c.width, H = c.height, inside = Math.max(0.6 * k, 1.5), N = 160;
  let need = false, have = Infinity;
  for (const [side, room, x, y, dx, dy, ax, ay] of [["l", l, l, t, -1, 0, 0, H - t - b], ["r", r, W - r, t, 1, 0, 0, H - t - b], ["t", t, l, t, 0, -1, W - l - r, 0], ["b", b, l, H - b, 0, 1, W - l - r, 0]]) {
    const spots = Array.from({ length: N }, (_, i) => { const f = 0.04 + (0.92 * i) / (N - 1); return [x + ax * f - dx * 0.5, y + ay * f - dy * 0.5]; }).filter(([px, py]) => ink(px - dx * inside, py - dy * inside));
    if (spots.length < N * 0.04) continue;
    need = true;
    let far = 0;
    for (let d = Math.max(0.25 * k, 1); d <= Math.min(room, 12 * k); d += Math.max(0.25 * k, 0.5)) { if (spots.filter(([px, py]) => ink(px + dx * d, py + dy * d)).length < spots.length * 0.8) break; far = d; }
    have = Math.min(have, far + Math.max(0.3 * k, 1.2) >= room ? room : far);
  }
  return { need, have: need ? Math.floor((have / k) * 4 + 0.05) / 4 : 0 };
}
/* the one colour all along the cut, or null: cards with the same edge can share their cuts */
function edgeTone(c, k, box) {
  const [l, t, r, b] = box.map((v) => v * k), W = c.width, H = c.height, d = c.getContext("2d").getImageData(0, 0, W, H).data, seen = [];
  for (let i = 0; i < 90; i++) for (const o of [-0.8, -0.4, 0.4, 0.8]) {
    const f = 0.02 + (0.96 * i) / 89, x = l + (W - l - r) * f, y = t + (H - t - b) * f, e = o * k;
    for (const [px, py] of [[x, t + e], [x, H - b + e], [l + e, y], [W - r + e, y]]) { const q = (Math.min(H - 1, Math.max(0, Math.round(py))) * W + Math.min(W - 1, Math.max(0, Math.round(px)))) * 4; seen.push([d[q], d[q + 1], d[q + 2]]); }
  }
  const mid = [0, 1, 2].map((j) => seen.map((v) => v[j]).sort((a, b) => a - b)[seen.length >> 1]);
  return seen.filter((v) => v.every((n, j) => Math.abs(n - mid[j]) < 40)).length >= seen.length * 0.93 ? mid : null;
}
/* its colour as a hue; -1 without one, -2 when several share it */
function hueOf(c, k, box) {
  const [l, t, r, b] = box.map((v) => Math.max(0, v) * k), W = c.width, d = c.getContext("2d").getImageData(0, 0, W, c.height).data, bins = Array(36).fill(0), step = Math.max(2, Math.round(W / 120));
  let all = 0, full = 0;
  for (let y = Math.round(t); y < c.height - b; y += step) for (let x = Math.round(l); x < W - r; x += step) {
    const q = (y * W + x) * 4, [R, G, B] = [d[q], d[q + 1], d[q + 2]], top = Math.max(R, G, B), span = top - Math.min(R, G, B); all++;
    if (top < 50 || span < top * 0.3) continue;
    full++; bins[Math.floor(((top === R ? ((G - B) / span + 6) % 6 : top === G ? (B - R) / span + 2 : (R - G) / span + 4) * 6) % 36)]++;
  }
  if (full < all * 0.04) return -1;
  let best = 0, at = 0; for (let i = 0; i < 36; i++) { const n = bins[i] + bins[(i + 1) % 36] + bins[(i + 35) % 36]; if (n > best) { best = n; at = i; } }
  if (best < full * 0.62) return -2;
  const near = [-1, 0, 1].map((o) => bins[(at + o + 36) % 36]);
  return Math.round(((at + 0.5 + (near[2] - near[0]) / best) * 10 + 360) % 360);
}
const NORMS = [[841, 1189], [594, 841], [420, 594], [297, 420], [210, 297], [148, 210], [105, 148], [74, 105], [52, 74], [85, 55], [90, 50], [90, 55], [63, 88], [57, 87], [56, 87], [99, 210], [200, 200], [100, 100]];
const near = (a, b, t = 0.35) => Math.abs(a - b) <= t;
const norm = (w, h, list, t) => list.find(([a, b]) => (near(w, a, t) && near(h, b, t)) || (near(w, b, t) && near(h, a, t)));
/* a page without any sign: a known size with an equal border around it */
function guessBox(w, h, sizes) {
  if (norm(w, h, sizes, 0.6)) return null;
  for (const b of [3, 2, 5, 2.5, 4, 1.5, 1, 6, 8, 10]) if (norm(w - 2 * b, h - 2 * b, sizes)) return b;
  return null;
}
const tidyBox = (w, l, box) => { // half a millimetre of noise is not a size
  const snap = (full, a, b) => { const size = full - a - b, to = Math.round(size * 2) / 2; return near(size, to, 0.13) ? [a + (size - to) / 2, b + (size - to) / 2] : [a, b]; };
  const [x, z] = snap(w, box[0], box[2]), [y, q] = snap(l, box[1], box[3]);
  return [x, y, z, q].map((v) => Math.round(v * 1000) / 1000);
};
function study(c, w, l, given, sizes) {
  const k = c.width / w, ink = inkOf(c);
  let box = given, how = given ? "trim" : "page";
  if (!box) { box = markedTrim(c, ink, k); if (box) how = "marks"; }
  if (!box) { box = [0, 0, 0, 0]; const e = reach(c, ink, k, box), b = e.need ? guessBox(w, l, sizes) : null; if (b) { box = [b, b, b, b]; how = "guess"; } }
  box = tidyBox(w, l, box);
  const e = reach(c, ink, k, box), full = Math.min(...box);
  return { box, how, need: e.need, bl: e.need ? Math.min(e.have, Math.max(0, full)) : Math.max(0, r2(full)) };
}

/* ---- artwork ---- */
const stem = (n) => n.replace(/\.[^.]+$/, "");
const typeOf = (b) => { const h = latin(b.subarray(0, 1100)); return /^\s*%PDF-/.test(h) || (h.includes("%PDF-") && !h.startsWith("%!")) ? "pdf" : h.startsWith("\x89PNG") ? "png" : h.startsWith("\xff\xd8\xff") ? "jpg" : /^(II\*\0|MM\0\*)/.test(h) ? "tif" : /<svg[\s>]/i.test(h) || /^\s*<\?xml/.test(h) ? "svg" : h.startsWith("%!") ? "ps" : ""; };
function pictureDpi(b, type) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  if (type === "png") for (let i = 8; i + 12 < b.length; ) { const n = v.getUint32(i), t = latin(b.subarray(i + 4, i + 8)); if (t === "pHYs") return b[i + 16] === 1 ? v.getUint32(i + 8) * 0.0254 : 0; if (t === "IDAT") return 0; i += n + 12; }
  else for (let i = 2; i + 4 < b.length && b[i] === 0xff; ) { const m = b[i + 1], n = v.getUint16(i + 2); if (m === 0xda) break; if (m === 0xe0 && latin(b.subarray(i + 4, i + 8)) === "JFIF") { const u = b[i + 11], x = v.getUint16(i + 12); if (u && x > 1) return u === 2 ? x * 2.54 : x; } i += n + 2; }
  return 0;
}
const kept = new Map(); // pictures by file and page
const keyOf = (f, p) => f + "/" + p;
let serial = 0;
/* one file → its pages, each with its size, its bleed and its lines */
export async function readArt(file, { sizes = [], tell } = {}) {
  const known = [...sizes, ...NORMS], name = stem(file.name).slice(0, 80), ext = file.name.split(".").pop().toLowerCase();
  let bytes = new Uint8Array(await file.arrayBuffer()), type = typeOf(bytes), real = null, lines = null;
  if (type === "ps" || ext === "ai" && type !== "pdf") stop("احفظ ملف Illustrator بخيار «Create PDF Compatible File»، أو أرسله PDF.");
  if (!type) stop(({ cdr: "ملف CorelDRAW لا يُقرأ. صدّره PDF.", psd: "ملف Photoshop لا يُقرأ. صدّره PDF أو PNG." })[ext] || "صيغة لا تُقرأ. استعمل PDF أو AI أو SVG أو PNG أو JPG أو TIFF.");
  const id = "new" + ++serial;
  if (type === "tif") {
    const { U } = await import(A + "UTIF-D-EMVI-0.js?v=18"), buf = bytes.buffer, t = U.decode(buf)[0], dpi = t.t282 ? t.t282[0] * (t.t296?.[0] === 3 ? 2.54 : 1) : 0;
    if (!(t.t256[0] * t.t257[0] <= 6e7)) stop("الصورة أكبر من 60 ميغابكسل. صغّرها أو أرسلها PDF.");
    U.decodeImage(buf, t);
    const c = canvasOf(t.width, t.height); c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(U.toRGBA8(t)), t.width, t.height), 0, 0);
    bytes = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, "image/png"))).arrayBuffer()); type = "png"; real = { dpi };
  }
  if (type === "svg") {
    const got = await (await trace()).svgParts(new File([bytes], "a.svg", { type: "image/svg+xml" })).catch((e) => stop(/حوّل|استخدم/.test(e.message) ? e.message : "ملف SVG فيه عناصر لا تُقرأ. صدّره PDF."));
    const root = new DOMParser().parseFromString(latin(bytes), "image/svg+xml").documentElement; real = svgSize(root); lines = got.trace;
    bytes = new Uint8Array(await got.master.arrayBuffer()); type = "pdf";
  }
  const out = [];
  if (type !== "pdf") {
    const img = await createImageBitmap(new Blob([bytes])).catch(() => stop("الصورة تالفة أو صيغتها غير مدعومة.")), px = img.width, py = img.height, said = real?.dpi || pictureDpi(bytes, type), told = said > 97 || (said > 20 && ![72, 96].some((v) => near(said, v, 1)));
    const c = pictureCanvas(img, 1500), size = told ? null : known.find(([a, b]) => { const flip = px > py !== a > b, [m, n] = flip ? [b, a] : [a, b]; return near(px / py / (m / n), 1, 0.004) && (px / m) * 25.4 >= 140; });
    img.close();
    let w, l;
    if (size) [w, l] = px > py !== size[0] > size[1] ? [size[1], size[0]] : size; else { const dpi = told ? said : 300; w = (px / dpi) * 25.4; l = (py / dpi) * 25.4; }
    const line = type === "png" ? await (await trace()).alphaTrace(new Blob([bytes])).catch(() => null) : null;
    out.push(finish({ c, w, l, line, px, sure: told || !!size, p: 1 }));
    return { id, name, type, bytes, np: 1, pages: out };
  }
  const L = await lib();
  let doc;
  try { doc = await L.PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) { stop(/encrypt/i.test(e.message) ? "الملف محمي بكلمة مرور. احفظه من جديد بلا حماية." : "ملف PDF تالف. احفظه من جديد."); }
  const count = doc.getPageCount(), geo = [];
  if (count > 600) stop("في الملف أكثر من 600 صفحة. اقسمه.");
  let changed = false;
  for (let i = 0; i < count; i++) {
    const page = doc.getPage(i), v = seenPage(L, page), found = { cut: [], fold: [] };
    let facts;
    try { facts = await follow(doc, page, (x) => { const use = x.use || lineUse(x.spot) || (x.fspot && lineUse(x.fspot)); if (!use) return ""; found[use].push(mapPath(x.path, v.m)); return x.line && lineUse(x.spot) && !x.use ? "line" : "drop"; }); } catch { facts = {}; }
    if (facts.dropped) changed = true;
    const tb = page.node.lookup(L.PDFName.of("TrimBox")), t = tb && page.getTrimBox();
    let box = null;
    if (t) { const [x0, y0] = at(v.m, t.x, t.y), [x1, y1] = at(v.m, t.x + t.width, t.y + t.height); box = [Math.min(x0, x1), Math.min(y0, y1), v.w - Math.max(x0, x1), v.l - Math.max(y0, y1)].map((n) => (Math.abs(n) < 0.05 ? 0 : n)); if (!box.some((n) => n > 0.2) || box.some((n) => n < -0.5)) box = null; }
    geo.push({ ...v, box, found });
  }
  if (changed) bytes = new Uint8Array(await doc.save({ useObjectStreams: false }));
  const pdf = await openPdf(bytes);
  try {
    for (let i = 0; i < count; i++) {
      tell?.(i + 1, count);
      const g = geo[i], c = await pageCanvas(pdf, i + 1, 1500);
      if (real) { g.w = real.w; g.l = real.l; }
      const line = lines || (count === 1 && !g.found.cut.length && !g.box ? await (await trace()).alphaTrace(await pageCanvas(pdf, 1, 1500, true)).catch(() => null) : null);
      out.push(finish({ c, w: g.w, l: g.l, box: g.box, found: g.found, line, sure: true, p: i + 1 }));
    }
  } finally { await pdf.loadingTask.destroy(); }
  return { id, name, type, bytes, np: count, pages: out };

  function finish({ c, w, l, box, found, line, px, sure, p }) {
    let cut = null;
    const own = found?.cut.length ? found.cut : line ? [line.map(([op, ...v]) => [op, ...v.map((n, i) => n * (i % 2 ? l : w))])] : null, b = own && bounds(own);
    if (b && b.w > 3 && b.h > 3) { box = [b.x, b.y, w - b.x - b.w, l - b.y - b.h]; cut = { k: "file", n: name, cut: shares(own, b), fold: found ? shares(found.fold, b) : [] }; if (cut.cut.length + cut.fold.length > 18000) { cut = null; } }
    const s = cut ? { ...study(c, w, l, box.map((n) => Math.max(0, n)), known), box: box.map((n) => Math.round(n * 1000) / 1000), how: "cut" } : study(c, w, l, box, known);
    if (cut) s.need = found?.cut.length ? s.need : false; // a drawing cut along its own outline has nothing to bleed
    kept.set(keyOf(id, p), thumb(c));
    const tone = cut ? null : edgeTone(c, c.width / w, s.box), hue = hueOf(c, c.width / w, s.box);
    const W = w - s.box[0] - s.box[2], H = l - s.box[1] - s.box[3];
    return { p, w: r5(w), l: r5(l), W: r2(W), H: r2(H), ...s, cut, sure, e: tone ? tone.map((v) => v.toString(16).padStart(2, "0")).join("") : "", c: hue, px: px || 0, dpi: px ? Math.round((px / w) * 25.4) : 0, blank: !cut && blank(c) };
  }
}
const blank = (c) => { const ink = inkOf(c); let n = 0; for (let y = 4; y < c.height; y += 9) for (let x = 4; x < c.width; x += 9) if (ink(x, y)) n++; return n < 2; };

/* ---- a list of quantities (CSV): a name and a number on each line, in whatever order the columns are ---- */
const bare = (n) => n.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[\s_\-.()]+/g, " ").trim().toLowerCase(), digits = (v) => v.replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/[\s,\u00a0\u202f](?=\d{3}\b)/g, "").trim();
export async function readList(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > 2e6) stop("الجدول كبير جدًا.");
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) stop("احفظ جدول Excel بصيغة CSV ثم أضفه.");
  let text; try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("windows-1256").decode(bytes); }
  text = text.replace(/^\ufeff/, "").replace(/^sep=.\r?\n/i, "");
  const first = text.split("\n", 1)[0], sep = [";", "\t", ","].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a)), rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? "\n";
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += c; i++; } else if (c === '"') quoted = false; else if (i < text.length) cell += c; else quoted = false; continue; }
    if (c === '"') quoted = true; else if (c === sep || c === "\n") { row.push(cell.trim()); cell = ""; if (c === "\n") { if (row.some(Boolean)) rows.push(row); row = []; } } else if (c !== "\r") cell += c;
  }
  const whole = (v) => /^\d+$/.test(digits(v || "")), wide = Math.max(0, ...rows.map((r) => r.length)), cols = Array.from({ length: wide }, (_, i) => i), body = rows.slice(rows[0]?.some(whole) ? 0 : 1), head = body.length < rows.length ? rows[0] : [];
  const numbers = cols.filter((i) => body.filter((r) => whole(r[i])).length > body.length * 0.7), said = numbers.find((i) => /كمي|عدد|qt|quant|nombre|nb\b|count|copies/i.test(head[i] || "")), num = said ?? numbers[0], names = cols.find((i) => i !== num && !numbers.includes(i));
  if (num == null || !body.length) stop("لا أعداد في الجدول. اجعل فيه عمودًا للاسم وعمودًا للكمية.");
  return body.filter((r) => whole(r[num]) && +digits(r[num]) > 0).map((r) => ({ n: names == null ? "" : r[names] || "", q: +digits(r[num]) }));
}
/* the number of each name, by the same words; when no name is known, one line for each design in order */
export function listed(rows, names) {
  const by = new Map(rows.map((r) => [bare(r.n), r.q])), found = names.map((n) => by.get(bare(n)) ?? null), used = new Set(names.map(bare));
  if (!found.some((q) => q != null) && rows.length === names.length) return { q: rows.map((r) => r.q), left: [] };
  return { q: found, left: rows.filter((r) => !used.has(bare(r.n))).map((r) => r.n) };
}

/* ---- faces: which page is whose back ---- */
const BACK = /(^|[\s_\-.()])(verso|back|dos|rueckseite|ظهر|الظهر)([\s_\-.()\d]|$)/i, FRONT = /(^|[\s_\-.()])(recto|front|face|avant|وجه|الوجه)([\s_\-.()\d]|$)/i;
export const isBack = (n) => BACK.test(n);
export const pairName = (n) => n.replace(BACK, "$1$3").replace(FRONT, "$1$3").replace(/[\s_\-.()]+/g, " ").trim().toLowerCase();
/* how the pages of one file become designs. The backs of cards are usually all the same drawing */
export function facesOf(src) {
  const n = src.np;
  if (n === 1) return "one";
  if (n === 2) return "two";
  const pic = src.pages.map((p) => kept.get(keyOf(src.id, p.p)));
  if (n % 2 === 0 && src.pages.every((p, i) => !(i % 2) || pic[i] === pic[1]) && pic[0] !== pic[1]) return "two";
  if (n > 3 && isBack(src.name)) return "last";
  return "one";
}

/* ---- what the design keeps of a file ---- */
export const faceOf = (src, page, hash) => ({ h: hash, n: src.name, t: src.type, p: page.p, np: src.np, w: page.w, l: page.l, box: page.box, bl: page.bl, fit: page.need ? "mirror" : "real", e: page.e, c: page.c, ...(page.px && { px: page.px }) });
export const pictureOf = (file, page) => kept.get(keyOf(file, page));
export function rename(id, hash, np) { for (let p = 1; p <= np; p++) if (kept.has(keyOf(id, p))) kept.set(keyOf(hash, p), kept.get(keyOf(id, p))); }
const sent = new Map();
export async function send(src) {
  if (sent.has(src.id)) return sent.get(src.id);
  const body = new FormData(); body.append("file", new Blob([src.bytes]), src.name + "." + src.type);
  const r = await fetch("/api/method/atelier.api.upload_montage_file", { method: "POST", headers: { "X-Frappe-CSRF-Token": window.csrf_token || "", Accept: "application/json" }, body }), j = await r.json().catch(() => ({}));
  if (!r.ok) { let m = ""; try { m = JSON.parse(JSON.parse(j._server_messages)[0]).message; } catch {} stop(m || (r.status === 413 ? "الملف أكبر من الحد المسموح في هذا الموقع." : "لم يُرفع الملف. تحقق من الاتصال ثم أعد المحاولة.")); }
  sent.set(src.id, j.message); rename(src.id, j.message.h, src.np); loaded.set(j.message.h, Promise.resolve(src.bytes));
  return j.message;
}
const loaded = new Map();
export function bytesFor(hash) {
  if (!loaded.has(hash)) loaded.set(hash, fetch("/api/method/atelier.api.montage_file?h=" + hash).then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : stop("ملف التصميم غير موجود. أرفقه من جديد."))).catch((e) => { loaded.delete(hash); throw e; }));
  return loaded.get(hash);
}
/* the pictures of a saved montage, page by page. done() is called as they arrive */
const asked = new Set();
export async function showFaces(faces, done) {
  const by = new Map();
  for (const f of faces) if (f && !kept.has(keyOf(f.h, f.p)) && !asked.has(keyOf(f.h, f.p))) { asked.add(keyOf(f.h, f.p)); if (!by.has(f.h)) by.set(f.h, { t: f.t, p: new Set() }); by.get(f.h).p.add(f.p); }
  for (const [h, { t, p }] of by) {
    try {
      const bytes = await bytesFor(h);
      if (t !== "pdf") { const img = await createImageBitmap(new Blob([bytes])); kept.set(keyOf(h, 1), thumb(pictureCanvas(img, 900))); img.close(); done(); continue; }
      const doc = await openPdf(bytes);
      try { let n = 0; for (const page of p) { kept.set(keyOf(h, page), thumb(await pageCanvas(doc, page, 900))); if (++n % 6 === 0) done(); } } finally { await doc.loadingTask.destroy(); }
      done();
    } catch (e) { for (const page of p) asked.delete(keyOf(h, page)); done(e); }
  }
}

/* ---- where a drawing lies on the sheet: k quarter turns to the right ---- */
export const turned = (p, k) => (k === 1 ? [0, 1, -1, 0, p.x + p.w, p.y] : k === 2 ? [-1, 0, 0, -1, p.x + p.w, p.y + p.h] : k === 3 ? [0, -1, 1, 0, p.x, p.y + p.h] : [1, 0, 0, 1, p.x, p.y]);
export const sidesFor = (b, k) => { const a = [b.left, b.top, b.right, b.bottom]; return [0, 1, 2, 3].map((i) => a[(i + k) % 4]); }; // the edges of the sheet as the drawing sees them
/* the drawing on its piece of w × h, before it is turned: scale and corner of the whole page */
export function fitted(face, w, h, b = [0, 0, 0, 0]) {
  const [l, t, r, o] = face.box, tw = face.w - l - r, th = face.l - t - o, grow = face.fit === "grow", x = grow ? -b[0] : 0, y = grow ? -b[1] : 0, sx = (w + (grow ? b[0] + b[2] : 0)) / tw, sy = (h + (grow ? b[1] + b[3] : 0)) / th;
  return { x: x - l * sx, y: y - t * sy, sx, sy };
}

/* ---- the shape that is cut, on a piece of w × h mm ---- */
export function outline(cut, w, h) {
  const k = cut?.k || "rect", c = 0.5522847;
  if (k === "file") { const on = (list) => (list || []).map(([op, ...v]) => [op, ...v.map((n, i) => n * (i % 2 ? h : w))]); return { cut: on(cut.cut), fold: on(cut.fold) }; }
  if (k === "ellipse" || (k === "round" && cut.r > 0)) {
    const a = k === "ellipse" ? w / 2 : Math.min(cut.r, w / 2, h / 2), b = k === "ellipse" ? h / 2 : a, p = a * (1 - c), q = b * (1 - c);
    return { cut: [["M", a, 0], ["L", w - a, 0], ["C", w - p, 0, w, q, w, b], ["L", w, h - b], ["C", w, h - q, w - p, h, w - a, h], ["L", a, h], ["C", p, h, 0, h - q, 0, h - b], ["L", 0, b], ["C", 0, q, p, 0, a, 0], ["Z"]], fold: [] };
  }
  return { cut: [["M", 0, 0], ["L", w, 0], ["L", w, h], ["L", 0, h], ["Z"]], fold: [] };
}

/* ---- which face a piece shows, and how it is turned. On the back everything is seen from behind ---- */
const behind = (k, across) => (across ? (4 - k) % 4 : (6 - k) % 4);
export function lies(R, p, back) {
  const E = R.E, up = !!E.side, k = p.t ? 1 : 0;
  if (E.flip === "bas" || E.flip === "dp") { const across = !up === (E.flip === "bas"), front = across ? p.x + p.w / 2 < R.W / 2 : p.y + p.h / 2 < R.H / 2; return front ? ["file", k] : ["back", behind(k, across)]; }
  return back ? ["back", behind(k, !up)] : ["file", k];
}
/* the drawings and the cutting lines on the page, in the units of draw() */
export function skinOf(s, R, sig = 0) {
  const f2 = (n) => n.toFixed(2), link = (face) => face && kept.get(keyOf(face.h, face.p));
  const one = s.kind === "book" ? s.ds[0]?.file : null, shapes = s.ds.map((d) => d.cut && d.cut.k !== "rect" && !(d.cut.k === "round" && !d.cut.r));
  if (!s.ds.some((d) => link(d.file) || link(d.back)) && !shapes.some(Boolean) && !one) return null;
  const image = (face, w, h, sides, id) => { const a = fitted(face, w, h, sides); return `<image href="${link(face)}" x="${f2(a.x)}" y="${f2(a.y)}" width="${f2(face.w * a.sx)}" height="${f2(face.l * a.sy)}" preserveAspectRatio="none" clip-path="url(#${id})"/>`; };
  const seen = new Set(); let defs = "";
  const L = s.kind === "book" ? [] : R.forms?.[sig]?.L || R.L;
  const ready = (i, side) => { // one drawing for each design and face, used again for every copy
    const key = i + side, d = s.ds[i], face = d[side], w = +d.w, h = +d.h; if (seen.has(key)) return;
    seen.add(key);
    const o = shapes[i] && outline(d.cut, w, h), flat = (list) => list.map(([op, ...v]) => op + v.map((n, j) => f2(side === "back" && !(j % 2) ? w - n : n)).join(" ")).join("");
    defs += `<g id="mgd${key}">${link(face) ? `<clipPath id="mgc${key}"><rect width="${w}" height="${h}"/></clipPath>` + image(face, w, h, undefined, "mgc" + key) : ""}${o ? `<path d="${flat(o.cut)}" fill="none" stroke="#C2185B" stroke-width="1.4" vector-effect="non-scaling-stroke"/>${o.fold.length ? `<path d="${flat(o.fold)}" fill="none" stroke="#0B6B78" stroke-width="1.2" stroke-dasharray="5 3" vector-effect="non-scaling-stroke"/>` : ""}` : ""}</g>`;
  };
  for (const p of L) for (const side of R.E.flip === "recto" ? ["file"] : ["file", "back"]) ready(p.d, side);
  const place = (id, p, k, X, Y, K) => { const [a, b, c, e, x, y] = turned(p, k); return `<use href="#${id}" transform="matrix(${[a * K, b * K, c * K, e * K].map((n) => n.toFixed(5)).join(" ")} ${f2(X + x * K)} ${f2(Y + y * K)})"/>`; };
  return ["<defs>" + defs + "</defs>",
    (p, X, Y, K, back) => { const [side, k] = lies(R, p, back); return link(s.ds[p.d][side]) || shapes[p.d] ? place("mgd" + p.d + side, p, k, X, Y, K) : ""; },
    (p, back) => !!link(s.ds[p.d][lies(R, p, back)[0]]),
    (p, no, X, Y, K, turn) => { const face = one && no <= one.np && { ...one, p: no }; if (!link(face)) return ""; const w = turn ? p.h : p.w, h = turn ? p.w : p.h, id = "mgb" + no; return `<g transform="matrix(${turned(p, turn ? 1 : 0).map((n, i) => (i < 4 ? n * K : (i === 4 ? X : Y) + n * K).toFixed(4)).join(" ")})"><clipPath id="${id}"><rect width="${w}" height="${h}"/></clipPath>${image(face, w, h, undefined, id)}<rect width="${w}" height="${h}" fill="none" stroke="#0B1F2E" vector-effect="non-scaling-stroke"/></g>`; }];
}

/* ---- cutting lines sent as a file of their own ---- */
const UNIT = { mm: 1, cm: 10, in: 25.4, pt: MM, pc: MM * 12, px: 25.4 / 96, "": 25.4 / 96 };
function svgSize(root) {
  const read = (v) => { const m = /^\s*([\d.]+)\s*(mm|cm|in|pt|pc|px)?\s*$/.exec(v || ""); return m ? +m[1] * UNIT[m[2] || ""] : 0; }, vb = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  let w = read(root.getAttribute("width")), l = read(root.getAttribute("height"));
  if (!w && vb[2]) w = l ? (l * vb[2]) / vb[3] : vb[2] * UNIT.px; if (!l && vb[3]) l = (w * vb[3]) / vb[2];
  return { w, l, vb: vb.length === 4 ? vb : null };
}
function arc(x1, y1, rx, ry, turn, large, sweep, x2, y2) { // an SVG arc as curves
  rx = Math.abs(rx); ry = Math.abs(ry); if (!rx || !ry) return [["L", x2, y2]];
  const f = (turn * Math.PI) / 180, c = Math.cos(f), s = Math.sin(f), dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, a = c * dx + s * dy, b = -s * dx + c * dy, g = (a * a) / (rx * rx) + (b * b) / (ry * ry);
  if (g > 1) { rx *= Math.sqrt(g); ry *= Math.sqrt(g); }
  const q = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * b * b - ry * ry * a * a) / (rx * rx * b * b + ry * ry * a * a))) * (large === sweep ? -1 : 1), cx = (q * rx * b) / ry, cy = (-q * ry * a) / rx, X = c * cx - s * cy + (x1 + x2) / 2, Y = s * cx + c * cy + (y1 + y2) / 2;
  const t0 = Math.atan2((b - cy) / ry, (a - cx) / rx); let d = Math.atan2((-b - cy) / ry, (-a - cx) / rx) - t0; if (sweep && d < 0) d += 2 * Math.PI; if (!sweep && d > 0) d -= 2 * Math.PI;
  return round(X, Y, rx, ry, f, t0, d);
}
function round(X, Y, rx, ry, f, t0, d) {
  const n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 2) - 1e-6)), e = d / n, h = (4 / 3) * Math.tan(e / 4), c = Math.cos(f), s = Math.sin(f), P = (u, v) => [X + c * u - s * v, Y + s * u + c * v], out = [];
  for (let i = 0; i < n; i++) { const a = t0 + i * e, b = a + e; out.push(["C", ...P(rx * (Math.cos(a) - h * Math.sin(a)), ry * (Math.sin(a) + h * Math.cos(a))), ...P(rx * (Math.cos(b) + h * Math.sin(b)), ry * (Math.sin(b) - h * Math.cos(b))), ...P(rx * Math.cos(b), ry * Math.sin(b))]); }
  return out;
}
export function svgPath(d) {
  const tok = d.match(/[a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [], out = [];
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, op = "", last = "", hx = 0, hy = 0;
  const n = () => { const v = +tok[i++]; if (!Number.isFinite(v)) stop("مسار غير مفهوم في ملف SVG."); return v; };
  const flag = () => { const t = tok[i]; if (/^[01]./.test(t)) { tok[i] = t.slice(1); return +t[0]; } i++; return +t; };
  while (i < tok.length) {
    if (/^[a-z]$/i.test(tok[i])) op = tok[i++]; else if (!op || /z/i.test(op)) break;
    const u = op.toUpperCase(), r = op !== u, X = () => n() + (r ? x : 0), Y = () => n() + (r ? y : 0);
    let a, b, c, e, p, q;
    if (u === "Z") { out.push(["Z"]); x = sx; y = sy; last = u; continue; }
    if (u === "M") { p = X(); q = Y(); out.push(["M", p, q]); sx = p; sy = q; op = r ? "l" : "L"; }
    else if (u === "L") { p = X(); q = Y(); out.push(["L", p, q]); } else if (u === "H") { p = X(); q = y; out.push(["L", p, q]); } else if (u === "V") { p = x; q = Y(); out.push(["L", p, q]); }
    else if (u === "C") { a = X(); b = Y(); c = X(); e = Y(); p = X(); q = Y(); out.push(["C", a, b, c, e, p, q]); hx = c; hy = e; }
    else if (u === "S") { a = /[CS]/.test(last) ? 2 * x - hx : x; b = /[CS]/.test(last) ? 2 * y - hy : y; c = X(); e = Y(); p = X(); q = Y(); out.push(["C", a, b, c, e, p, q]); hx = c; hy = e; }
    else if (u === "Q" || u === "T") { if (u === "Q") { a = X(); b = Y(); } else { a = /[QT]/.test(last) ? 2 * x - hx : x; b = /[QT]/.test(last) ? 2 * y - hy : y; } p = X(); q = Y(); out.push(["C", (x + 2 * a) / 3, (y + 2 * b) / 3, (p + 2 * a) / 3, (q + 2 * b) / 3, p, q]); hx = a; hy = b; }
    else if (u === "A") { const rx = n(), ry = n(), t = n(), g = flag(), s = flag(); p = X(); q = Y(); out.push(...arc(x, y, rx, ry, t, g, s, p, q)); }
    else break;
    x = p; y = q; last = u;
  }
  return out;
}
function svgLines(textOf) {
  const root = new DOMParser().parseFromString(textOf, "image/svg+xml").documentElement;
  if (root.localName !== "svg") stop("ملف SVG تالف.");
  for (const n of [...root.querySelectorAll("script,foreignObject,image,iframe,animate,animateTransform,animateMotion,set,video,audio,a,use")]) n.remove();
  for (const n of [root, ...root.querySelectorAll("*")]) for (const a of [...n.attributes]) if (/^on/i.test(a.name) || /href|src/i.test(a.name)) n.removeAttribute(a.name);
  for (const n of root.querySelectorAll("style")) n.textContent = n.textContent.replace(/@import[^;]*;?|url\s*\([^)]*\)/gi, "");
  const size = svgSize(root), vb = size.vb || [0, 0, size.w / UNIT.px, size.l / UNIT.px], k = [size.w / vb[2], size.l / vb[3]], out = [];
  const host = document.createElement("div"); host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden"; const shade = host.attachShadow({ mode: "open" }); shade.append(document.importNode(root, true)); document.body.append(host);
  try {
    for (const n of shade.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon")) {
      if (n.closest("defs,clipPath,mask,symbol,pattern")) continue;
      const st = getComputedStyle(n), v = (a) => n[a]?.baseVal?.value || 0, pts = () => [...n.points].map((p, i) => [i ? "L" : "M", p.x, p.y]), tag = n.localName;
      if (st.display === "none") continue;
      let path = tag === "path" ? svgPath(n.getAttribute("d") || "") : tag === "line" ? [["M", v("x1"), v("y1")], ["L", v("x2"), v("y2")]] : tag === "polyline" ? pts() : tag === "polygon" ? [...pts(), ["Z"]] : null;
      if (tag === "rect") { const r = Math.max(v("rx"), v("ry")); path = outline(r ? { k: "round", r } : null, v("width"), v("height")).cut.map(([op, ...c]) => [op, ...c.map((q, i) => q + (i % 2 ? v("y") : v("x")))]); }
      if (tag === "circle" || tag === "ellipse") { const a = v("r") || v("rx"), b = v("r") || v("ry"); path = [["M", v("cx") + a, v("cy")], ...round(v("cx"), v("cy"), a, b, 0, 0, 2 * Math.PI), ["Z"]]; }
      let m = [1, 0, 0, 1, 0, 0]; for (let e = n; e && e.localName !== "svg"; e = e.parentElement) { const t = e.transform?.baseVal?.consolidate()?.matrix; if (t) m = mul([t.a, t.b, t.c, t.d, t.e, t.f], m); }
      m = mul([k[0], 0, 0, k[1], -vb[0] * k[0], -vb[1] * k[1]], m);
      let layer = ""; for (let e = n; e && e.localName !== "svg"; e = e.parentElement) { const t = e.getAttribute("inkscape:label") || e.getAttribute("data-name") || e.id; if (t && (!layer || lineUse(t))) layer = t; }
      const line = st.stroke !== "none", rgb = ((line ? st.stroke : st.fill).match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map((q) => q / 255);
      if (path?.length > 1) out.push({ path: mapPath(path, m), line, layer, color: hex(...rgb), dash: line && st.strokeDasharray !== "none" });
    }
  } finally { host.remove(); }
  return out;
}
/* DXF: what CAD and box-making programs write */
const ACI = { 1: "#ff0000", 2: "#d9b100", 3: "#00a651", 4: "#00a7c7", 5: "#0000ff", 6: "#d400d4", 7: "#000000" };
export function dxfLines(src) {
  const rows = src.split(/\r\n|\r|\n/), pairs = []; for (let i = 0; i + 1 < rows.length; i += 2) pairs.push([parseInt(rows[i], 10), rows[i + 1].trim()]);
  if (!pairs.some(([c, v]) => c === 2 && v === "ENTITIES")) stop("ملف DXF فارغ أو بصيغة ثنائية. احفظه DXF نصيًا (ASCII).");
  const units = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 }, u = pairs.findIndex(([c, v]) => c === 9 && v === "$INSUNITS"), k = (u >= 0 && units[+pairs[u + 1][1]]) || 1, layers = {}, blocks = {}, main = [];
  let section = "", item = null, block = null, holder = null;
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0) {
      if (item?.t === "LAYER") layers[item.g[2]?.[0]] = { color: Math.abs(+item.g[62]?.[0] || 7), dash: /dash|hidden|dot|pli|tiret/i.test(item.g[6]?.[0] || "") };
      item = { t: v, g: {}, list: [], subs: [] };
      if (v === "SECTION") section = pairs[i + 1]?.[1];
      else if (v === "BLOCK") { block = { items: [], head: item }; } else if (v === "ENDBLK") { if (block) blocks[block.head.g[2]?.[0]] = block; block = null; }
      else if (v === "VERTEX") holder?.subs.push(item); else if (v === "SEQEND") holder = null;
      else if (section === "ENTITIES" || (section === "BLOCKS" && block)) { (section === "ENTITIES" ? main : block.items).push(item); if (v === "POLYLINE") holder = item; }
      continue;
    }
    if (item) { (item.g[c] ||= []).push(v); item.list.push([c, +v]); }
  }
  const out = [], num = (e, c, d = 0) => +(e.g[c]?.[0] ?? d), rad = Math.PI / 180;
  const bulged = (pts, closed) => { const p = [["M", pts[0][0], pts[0][1]]], n = pts.length; for (let i = 0; i < n - (closed ? 0 : 1); i++) { const [x, y, b] = pts[i], [X, Y] = pts[(i + 1) % n]; if (!b) p.push(["L", X, Y]); else { const a = 4 * Math.atan(b), d = Math.hypot(X - x, Y - y), r = d / 2 / Math.sin(a / 2), h = r * Math.cos(a / 2), cx = (x + X) / 2 - ((Y - y) / d) * h, cy = (y + Y) / 2 + ((X - x) / d) * h; p.push(...round(cx, cy, Math.abs(r), Math.abs(r), 0, Math.atan2(y - cy, x - cx), a)); } } if (closed) p.push(["Z"]); return p; };
  const spline = (e) => { // sampled finely enough for a knife
    const deg = num(e, 71, 3), K = (e.g[40] || []).map(Number), X = (e.g[10] || []).map(Number), Y = (e.g[20] || []).map(Number), w = e.g[41]?.map(Number) || X.map(() => 1), n = X.length;
    if (n < 2 || K.length < n + deg + 1) return (e.g[11] || []).map((x, i) => [i ? "L" : "M", +x, +e.g[21][i]]);
    const at0 = (t) => { let s = deg; while (s < n - 1 && t >= K[s + 1]) s++; const d = Array.from({ length: deg + 1 }, (_, j) => { const q = s - deg + j; return [X[q] * w[q], Y[q] * w[q], w[q]]; }); for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) { const q = s - deg + j, a = (t - K[q]) / (K[q + deg - r + 1] - K[q] || 1); d[j] = d[j].map((v, z) => (1 - a) * d[j - 1][z] + a * v); } const p = d[deg]; return [p[0] / p[2], p[1] / p[2]]; };
    const N = Math.min(240, Math.max(24, n * 8)); return Array.from({ length: N + 1 }, (_, i) => [i ? "L" : "M", ...at0(K[deg] + ((K[n] - K[deg]) * i) / N)]);
  };
  const add = (list, m, from, depth) => {
    for (const e of list) {
      const layer = e.g[8]?.[0] || from?.layer || "", L = layers[layer] || {}, aci = +(e.g[62]?.[0] ?? 256), color = ACI[aci === 256 || aci === 0 ? L.color : aci] || "#53617a", dash = e.g[6] && !/bylayer/i.test(e.g[6][0]) ? !/continuous/i.test(e.g[6][0]) : !!L.dash;
      let p = null;
      if (e.t === "LINE") p = [["M", num(e, 10), num(e, 20)], ["L", num(e, 11), num(e, 21)]];
      else if (e.t === "CIRCLE") p = [["M", num(e, 10) + num(e, 40), num(e, 20)], ...round(num(e, 10), num(e, 20), num(e, 40), num(e, 40), 0, 0, 2 * Math.PI), ["Z"]];
      else if (e.t === "ARC") { const a = num(e, 50) * rad, r = num(e, 40); let d = num(e, 51) * rad - a; if (d <= 0) d += 2 * Math.PI; p = [["M", num(e, 10) + r * Math.cos(a), num(e, 20) + r * Math.sin(a)], ...round(num(e, 10), num(e, 20), r, r, 0, a, d)]; }
      else if (e.t === "ELLIPSE") { const X = num(e, 11), Y = num(e, 21), a = Math.hypot(X, Y), b = a * num(e, 40, 1), f = Math.atan2(Y, X), t = num(e, 41); let d = num(e, 42, 2 * Math.PI) - t; if (d <= 0) d += 2 * Math.PI; const c = Math.cos(f), s = Math.sin(f), u0 = a * Math.cos(t), v0 = b * Math.sin(t); p = [["M", num(e, 10) + c * u0 - s * v0, num(e, 20) + s * u0 + c * v0], ...round(num(e, 10), num(e, 20), a, b, f, t, d)]; }
      else if (e.t === "LWPOLYLINE") { const pts = []; for (const [c, v] of e.list) { if (c === 10) pts.push([v, 0, 0]); else if (c === 20 && pts.length) pts.at(-1)[1] = v; else if (c === 42 && pts.length) pts.at(-1)[2] = v; } if (pts.length > 1) p = bulged(pts, num(e, 70) & 1); }
      else if (e.t === "POLYLINE") { const pts = e.subs.filter((v) => !(num(v, 70) & 16)).map((v) => [num(v, 10), num(v, 20), num(v, 42)]); if (pts.length > 1) p = bulged(pts, num(e, 70) & 1); }
      else if (e.t === "SPLINE") p = spline(e);
      else if (e.t === "INSERT" && depth < 6 && blocks[e.g[2]?.[0]]) { const b = blocks[e.g[2][0]], a = num(e, 50) * rad, sx = num(e, 41, 1), sy = num(e, 42, 1), c = Math.cos(a), s = Math.sin(a); add(b.items, mul(m, mul([c * sx, s * sx, -s * sy, c * sy, num(e, 10), num(e, 20)], [1, 0, 0, 1, -num(b.head, 10), -num(b.head, 20)])), { layer }, depth + 1); }
      if (p?.length > 1) out.push({ path: mapPath(p, m), line: true, layer, color, dash });
    }
  };
  add(main, [k, 0, 0, -k, 0, 0], null, 0);
  return out;
}
/* → the kinds of line in the file, each to be cut, folded or left out */
export async function readDie(file) {
  if (file.size > LIMIT) stop("حجم الملف أكبر من 24 ميغابايت.");
  const bytes = new Uint8Array(await file.arrayBuffer()), type = typeOf(bytes), ext = file.name.split(".").pop().toLowerCase();
  let got = [];
  if (ext === "dxf") got = dxfLines(new TextDecoder().decode(bytes));
  else if (type === "svg") got = svgLines(new TextDecoder().decode(bytes));
  else if (type === "pdf") {
    const L = await lib(); let doc;
    try { doc = await L.PDFDocument.load(bytes, { updateMetadata: false }); } catch { stop("الملف محمي أو تالف. احفظه من جديد."); }
    const page = doc.getPage(0), v = seenPage(L, page);
    await follow(doc, page, (x) => { got.push({ ...x, path: mapPath(x.path, v.m), color: x.line ? x.color : "#53617a", layer: x.spot || x.fspot || x.layer }); });
  } else stop(type === "ps" ? "احفظ ملف Illustrator بخيار «Create PDF Compatible File»." : "خطوط القص تُقرأ من PDF أو AI أو SVG أو DXF، لا من صورة.");
  const strokes = got.filter((x) => x.line), use = strokes.length ? strokes : got;
  if (!use.length) stop("لا خطوط في هذا الملف. تأكد أن خطوط القص مسارات وليست صورة.");
  const groups = new Map();
  for (const x of use) { const key = [x.layer, x.color, x.dash ? 1 : 0].join("|"); if (!groups.has(key)) groups.set(key, { key, name: x.layer || "", color: x.color, dash: !!x.dash, paths: [] }); groups.get(key).paths.push(x.path); }
  const list = [...groups.values()].map((g) => ({ ...g, box: bounds(g.paths), n: g.paths.length })).filter((g) => g.box), size = (g) => g.box.w * g.box.h, open = (g) => g.paths.every((p) => p.length < 4 && !p.some((c) => c[0] === "Z"));
  if (!list.length) stop("لا خطوط في هذا الملف.");
  if (list.reduce((n, g) => n + g.paths.reduce((a, p) => a + p.length, 0), 0) > 18000) stop("الخطوط كثيرة جدًا. احذف ما ليس قصًا أو طيًا من الملف.");
  const named = list.some((g) => lineUse(g.name) === "cut"), solid = list.filter((g) => !g.dash), most = (solid.length ? solid : list).reduce((a, b) => (size(b) > size(a) * 1.001 ? b : a));
  for (const g of list) g.use = lineUse(g.name) || (named ? (g.dash ? "fold" : "") : g === most ? "cut" : g.dash || open(g) ? "fold" : "cut");
  return { name: stem(file.name).slice(0, 80), groups: list.sort((a, b) => size(b) - size(a)) };
}
export function dieCut(die) {
  const cut = die.groups.filter((g) => g.use === "cut").flatMap((g) => g.paths), fold = die.groups.filter((g) => g.use === "fold").flatMap((g) => g.paths), b = bounds(cut);
  if (!b || b.w < 3 || b.h < 3) return null;
  return { w: r2(b.w), h: r2(b.h), cut: { k: "file", n: die.name, cut: shares(cut, b), fold: shares(fold, b) } };
}
