/* Exact quantities: cards of one size spread over sheets so that every design comes out in its ordered number, no more
   and no less. A design needs "a" places on sheets printed r times and "b" places on sheets printed t times, with
   a·r + b·t = its quantity. Two lengths of run are enough for boxed games, and every pair worth trying is counted:
   the places of all designs then only have to fit the sheets, some of which may keep empty places. */
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
const sum = (a) => a.reduce((x, y) => x + y, 0);

/* q: quantity of each design; n: places on a sheet; unit: cost of one sheet; every: cost of one more different sheet.
   → [{ run, ct: [places of each design] }], or null when it needs more different sheets than `most` */
export function exactRuns(q, n, { unit = 1, every = 0, most = 40, ms = 500 } = {}) {
  if (!q.length || !(n > 0) || q.some((v) => !(v > 0) || v % 1)) return null;
  const times = new Map();
  for (const v of q) times.set(v, (times.get(v) || 0) + 1);
  const kinds = [...times].sort((a, b) => a[0] - b[0]), all = sum(q), top = kinds.at(-1)[0], until = performance.now() + ms;
  let best = null;
  const offer = (r, t, a, k1, k2, blank) => {
    const forms = k1 + k2, sheets = k1 * r + k2 * t, cost = sheets * unit + forms * every;
    if (forms > most) return;
    if (!best || cost < best.cost - 1e-6 || (cost < best.cost + 1e-6 && (forms < best.forms || (forms === best.forms && blank < best.blank)))) best = { r, t, a, k1, k2, forms, sheets, cost, blank };
  };
  const g = kinds.reduce((x, [v]) => gcd(x, v), 0), pace = [...new Set([kinds[0][0], ...kinds.map(([v]) => v).slice(0, 5), top])];
  const runs = (from) => { const out = new Set(); for (const v of from) for (let k = 1; k <= Math.min(v, 2 * n); k++) if (!(v % k)) out.add(v / k); return [...out].sort((a, b) => b - a); };
  for (const r of runs([g])) { const places = all / r, k = Math.ceil(places / n); offer(r, 0, places, k, 0, k * n - places); }
  for (const r of runs(pace)) {
    if (performance.now() > until) break;
    const seen = new Set();
    for (const v of pace) for (let a = 0; a * r <= v && a <= 2 * n; a++) for (let b = 1; b <= 2 * n; b++) {
      const t = (v - a * r) / b;
      if (t < 1) break;
      if (t % 1 || t >= r || seen.has(t)) continue;
      seen.add(t);
      if (Math.ceil(all / n) * unit + 2 * every > (best?.cost ?? Infinity) + 1e-6) break;
      const step = t / gcd(r, t);
      let low = 0, room = 0, ok = true;
      for (const [w, m] of kinds) { // which numbers of places on the long run leave a whole number on the short one
        let a0 = 0;
        while (a0 < step && a0 * r <= w && (w - a0 * r) % t) a0++;
        if (a0 >= step || a0 * r > w) { ok = false; break; }
        low += m * a0; room += m * Math.floor((w - a0 * r) / r / step);
      }
      if (!ok) continue;
      for (let k1 = Math.max(1, Math.ceil(low / n)); k1 <= most; k1++) {
        const extra = Math.min(room, Math.floor((k1 * n - low) / step)), on = low + extra * step, rest = (all - on * r) / t, k2 = Math.ceil(rest / n);
        if (on) offer(r, t, on, k1, k2, k1 * n - on + k2 * n - rest);
        if (extra === room) break;
      }
    }
  }
  if (!best) return null;
  /* who goes where: whole designs on the long run first, at most one design on both */
  const { r, t } = best, step = t ? t / gcd(r, t) : 1, on = q.map((v) => { if (!t) return v / r; let a = 0; while ((v - a * r) % t) a++; return a; });
  if (t) { let left = (best.a - sum(on)) / step; for (const i of q.map((v, i) => i).sort((a, b) => q[b] - q[a] || a - b)) { const k = Math.min(left, Math.floor((q[i] - on[i] * r) / r / step)); on[i] += k * step; left -= k; } }
  const forms = [];
  for (const [run, k, need] of [[r, best.k1, on], [t, best.k2, q.map((v, i) => (t ? (v - on[i] * r) / t : 0))]]) {
    const own = Array.from({ length: k }, () => ({ run, ct: q.map(() => 0), free: n })), late = [];
    need.forEach((c, i) => { if (!c) return; const f = own.find((x) => x.free >= c); if (f) { f.ct[i] = c; f.free -= c; } else late.push([i, c]); });
    for (let [i, c] of late) for (const f of own) { const m = Math.min(c, f.free); f.ct[i] += m; f.free -= m; c -= m; } // only when it fits no sheet whole
    forms.push(...own.map(({ run: x, ct }) => ({ run: x, ct })));
  }
  return forms.filter((f) => f.ct.some(Boolean));
}
