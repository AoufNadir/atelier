import { computed, h, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "./vendor/vue.esm-browser.prod.js";
const version = new URL(import.meta.url).search;
const await0 = (load) => { let p; return () => (p ||= load().catch((e) => { p = null; throw e; })); }; // loaded when first needed
const engine = await import(`./montage_engine.js${version}`);
const { grouped: groupsOf, oneEdge, sameSize, compute, compare, ideas, quantities, better, draw, drawnAll, blockRows, colorOf, eff, feeds, newJob, newDesign, copyJob, layoutKey, drawKey, jobKey, fromJob, toJob, toGiven, formJob, toSimple, money: withCost,
  materialGroups, baseName, machinesFor, usualMachine, techOf, toSaved, fromSavedJob, toInfo, drawLook, ownMaterial, blockForm, measureBlock, blockParts, drawBlock, drawCorner, MARK_LINE, MARK_GAP, stripOf, machineEdges, machinePince, machineGrip, oneBleed, NO_LOSS, cleanLoss, dropPending, closeEngine, forget, sum, FAMILY, LAYERS, DESIGNS } = engine;

const STUDIO = "/assets/atelier/atelier/printflow-studio/index.html", UNIT_KEY = "raqmi-studio-display-unit", LAST_KEY = "raqmi-montage-last-material";
const UNITS = { mm: [1, 1, "مم"], cm: [10, 2, "سم"], m: [1000, 3, "م"] };
const TECH = { digital: "رقمية", offset: "أوفست", roll: "رولو" };
const BASIS = { job: "العمل كاملًا", piece: "القطعة", sheet: "الورقة", area: "م² خامة" };
/* names only: the workshop checks the sizes of its own machine before saving */
const MODELS = {
  digital: [["Xerox Versant 180", 330, 488], ["Konica C4080", 330, 487], ["Ricoh Pro C5300", 330, 488]],
  offset: [["Heidelberg SM 52", 520, 370], ["Heidelberg GTO 52", 520, 360], ["Ryobi 2 لون", 520, 375]],
  roll: [["Galaxy 3.2m", 3200], ["Roland VS-640", 1625], ["Mimaki CJV150", 1610]],
};
const FLIPS = { recto: "وجه واحد", rv: "وجهان", bas: "وجهان بنفس الألواح (قلب جانبي)", dp: "وجهان بنفس الألواح (قلب من الرأس)" };
const PATHS = {
  cut: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12", board: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  swap: "M7 4v13M7 4 3.5 7.5M7 4l3.5 3.5M17 20V7M17 20l3.5-3.5M17 20l-3.5-3.5", eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12ZM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", tool: "M4 7h10M18 7h2M4 17h2M10 17h10M16 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  book: "M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2ZM12 6v14", undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4", file: "M6 3h8l4 4v14H6zM14 3v4h4",
  minus: "M5 12h14", x: "M6 6l12 12M18 6 6 18", next: "M19 12H5M11 6l-6 6 6 6", prev: "M5 12h14M13 6l6 6-6 6", roll: "M12 3 3 8l9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5", image: "M4 5h16v14H4zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM4 16l5-4 4 3 3-2 4 3",
};
/* Arabic counted nouns: one, two, 3-10, 11 and more */
const NOUN = { box: ["علبة واحدة", "علبتين", "علب", "علبة"], card: ["بطاقة واحدة", "بطاقتان", "بطاقات", "بطاقة"], place: ["مكان واحد", "مكانان", "أماكن", "مكانًا"], name: ["اسم واحد", "اسمان", "أسماء", "اسمًا"], design: ["تصميم واحد", "تصميمان", "تصاميم", "تصميمًا"], form: ["ورقة واحدة", "ورقتين", "أوراق", "ورقة"], cut: ["قصّة واحدة", "قصّتان", "قصّات", "قصّة"], time: ["مرة واحدة", "مرتين", "مرات", "مرة"], plate: ["لوح واحد", "لوحان", "ألواح", "لوحًا"], sheet: ["ورقة واحدة", "ورقتان", "أوراق", "ورقة"], copy: ["نسخة واحدة", "نسختان", "نسخ", "نسخة"], piece: ["قطعة واحدة", "قطعتان", "قطع", "قطعة"], page: ["صفحة واحدة", "صفحتان", "صفحات", "صفحة"], block: ["بلوك واحد", "بلوكان", "بلوكات", "بلوكًا"], book: ["كتيّب واحد", "كتيّبان", "كتيّبات", "كتيّبًا"], change: ["تعديل واحد", "تعديلان", "تعديلات", "تعديلًا"], hidden: ["خامة واحدة لا تظهر", "خامتان لا تظهران", "خامات لا تظهر", "خامة لا تظهر"] };
const grouped = (n, d = 0) => (+n || 0).toLocaleString("en-US", { maximumFractionDigits: d });
const words = (n, k) => { const w = NOUN[k], r = n % 100; return n === 1 ? w[0] : n === 2 ? w[1] : grouped(n) + " " + (r >= 3 && r <= 10 ? w[2] : w[3]); };

export function makeMontagePage({ Icon, call, num, money, date, draft, toast, openUsed }) {
  const Ic = (p) => (PATHS[p.n] ? h("svg", { width: p.s || 18, height: p.s || 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, [h("path", { d: PATHS[p.n] })]) : h(Icon, { name: p.n, size: p.s || 18 }));
  Ic.props = ["n", "s"];

  /* a number that stays as typed until the user leaves the field; empty = automatic where that is allowed */
  const Num = {
    props: ["value", "auto", "unit", "whole", "min", "max", "off", "label"], emits: ["set"],
    setup(p, { emit }) {
      const k = () => p.unit?.k || 1, show = () => (p.value == null || typeof p.value === "object" ? "" : +(p.value / k()).toFixed(4) || (p.value === 0 ? 0 : ""));
      function changed(e) {
        const raw = e.target.value.trim();
        if (raw === "" && p.auto !== undefined) return emit("set", null);
        let v = Math.max(+(p.min ?? 0), (+raw || 0) * k());
        if (p.whole) v = Math.max(p.min ?? 1, Math.round(v));
        if (p.max != null) v = Math.min(+p.max, v);
        emit("set", v); nextTick(() => { e.target.value = show(); });
      }
      return () => h("input", { class: "in", type: "number", min: 0, step: "any", value: show(), disabled: !!p.off, "aria-label": p.label, placeholder: p.auto == null ? (p.auto === null ? "بلا حد" : "") : typeof p.auto === "number" ? +(p.auto / k()).toFixed(3) : "مخصص", onChange: changed });
    },
  };
  /* a few choices side by side */
  const Seg = { props: ["value", "of", "off", "label"], emits: ["set"], setup: (p, { emit }) => () => h("div", { class: "sg", role: "group", "aria-label": p.label }, p.of.map(([k, t, o]) => h("button", { type: "button", "aria-pressed": String(p.value) === String(k), disabled: !!(p.off || o), title: typeof o === "string" ? o : null, onClick: () => String(p.value) !== String(k) && emit("set", k) }, t))) };
  /* automatic value: grey until typed, one click brings it back */
  const Auto = {
    components: { Num }, props: ["t", "value", "auto", "unit", "hint", "off", "whole", "min", "max"], emits: ["set"],
    template: `<div class="f"><span class="lbt">{{ t }}{{ unit ? ' (' + unit.ar + ')' : '' }}<button v-if="value != null && !off" type="button" class="l" title="الرجوع إلى القيمة التلقائية" @click="$emit('set', null)">تلقائي</button></span><Num :value="value" :auto="auto" :unit="unit" :off="off" :whole="whole" :min="min" :max="max" :label="t" @set="$emit('set', $event)"/><small v-if="hint">{{ hint }}</small></div>`,
  };
  const Win = {
    components: { Ic }, props: ["title", "icon", "size"], emits: ["close"],
    setup(p, { emit }) {
      const root = ref(null), from = document.activeElement;
      const key = (e) => {
        if (e.key === "Escape") { e.stopPropagation(); emit("close"); }
        if (e.key !== "Tab") return;
        const all = [...root.value.querySelectorAll("button,input,select,a[href]")].filter((x) => !x.disabled && x.offsetParent), first = all[0], last = all.at(-1);
        if (!all.length) return;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      };
      onMounted(() => root.value?.focus()); onBeforeUnmount(() => from?.isConnected && from.focus?.({ preventScroll: true }));
      return { root, key };
    },
    template: `<div class="ov" @click.self="$emit('close')"><div ref="root" class="dg" :class="size" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" @keydown="key"><header><Ic :n="icon" :s="20"/><b>{{ title }}</b><button type="button" class="x" aria-label="إغلاق" @click="$emit('close')"><Ic n="x"/></button></header><div class="bdy"><slot/></div><footer v-if="$slots.foot"><slot name="foot"/></footer></div></div>`,
  };

  return {
    components: { Ic, Num, Seg, Auto, Win },
    props: ["context", "boot"],
    emits: ["close"],
    setup(props, { emit }) {
      const ctx = props.context || null, input = ctx?.input || {}, target = ctx?.target || "";
      const calculator = target === "calculator", readOnly = ctx?.readOnly === true, canAccept = !!ctx?.accept && !readOnly;
      const locked = ref(false), viewOnly = computed(() => readOnly || target === "sheet-preview" || locked.value);
      const manager = computed(() => props.boot.role === "manager"), canVendor = computed(() => !!(props.boot.admin && props.boot.can.finance));

      /* ---- lists and permissions, kept apart from the job ---- */
      const data = shallowRef(null), error = ref(""), busy = ref(false), suppliers = ref([]);
      const unit = ref(localStorage.getItem(UNIT_KEY) in UNITS ? localStorage.getItem(UNIT_KEY) : "mm");
      const u = computed(() => { const [k, d, ar] = UNITS[unit.value]; return { k, ar, n: unit.value, f: (v) => String(+(v / k).toFixed(d)) }; });
      function setUnit(v) { unit.value = v; localStorage.setItem(UNIT_KEY, v); paint(); }
      const D = shallowRef(null);
      function refresh() {
        const d = data.value, ways = (props.boot.lists?.print_methods || []).filter((w) => w.engine !== "none").map((w) => ({ ...w }));
        for (const k of ["sheet", "roll", "book"]) if (!ways.some((w) => w.engine === k)) ways.push({ name: k === "sheet" ? "طباعة على ورق" : FAMILY[k], engine: k, press: k === "roll" ? "roll" : "", builtin: true });
        const groups = materialGroups(d.media), groupOf = {};
        for (const g of groups) for (const m of g.items) groupOf[m.item_code] = g.key;
        D.value = { media: d.media, presses: d.presses, ways, groups, groupOf, rates: d.rates || [], plates: d.plates || {}, hidden: d.hidden || [], linked: ["order", "offer"].includes(target) && canAccept, regular: calculator, studioOnly: target === "offer" && input.side_mm != null /* the paper prices were worked out on the studio layout */, fixed: calculator || viewOnly.value,
          auto: calculator ? null : { grid: ["order", "offer"].includes(target), cut: !!ctx?.pricing?.cut } };
      }
      const cost = computed(() => !!data.value?.cost);

      /* ---- the job, with undo ---- */
      const s = shallowRef(newJob()), R = shallowRef(null), working = ref(false), slow = ref(false), refining = ref(false), hints = shallowRef([]), fit = shallowRef(null), note = ref("");
      const past = shallowRef([]), future = shallowRef([]);
      let round = 0, slowTimer, noteTimer, drawn = null; // drawn: the job that the layout on screen belongs to
      const say = (text) => { note.value = text; clearTimeout(noteTimer); if (text) noteTimer = setTimeout(() => { note.value = ""; }, 9000); };
      function place(next, fresh) {
        const old = s.value, before = fresh ? "" : layoutKey(old) + (old.hand?.id || "");
        s.value = next;
        if (before !== layoutKey(next) + (next.hand?.id || "")) void solve();
        else { if (drawn === old) drawn = next; if (R.value && !R.value.err) R.value = withCost({ ...R.value }, next, D.value); }
      }
      function edit(change) {
        if (viewOnly.value) return;
        const next = copyJob(s.value); change(next);
        if (next.hand && next.hand === s.value.hand && drawKey(next) !== drawKey(s.value)) { next.hand = null; say("عاد ترتيب النظام لأن الإعداد تغيّر."); }
        if (jobKey(next) === jobKey(s.value)) return;
        if (next.alt !== "auto" && next.alt === s.value.alt && drawKey(next) !== drawKey(s.value)) next.alt = "auto";
        past.value = [...past.value.slice(-49), s.value]; future.value = [];
        place(next); queue();
      }
      const set = (k, v) => edit((x) => { x[k] = v; }), setD = (i, k, v) => edit((x) => { x.ds[i][k] = v; }), setB = (k, v) => edit((x) => { x.bk[k] = v; });
      function step(a, b) { if (!a.value.length) return; b.value = [...b.value, s.value]; const next = a.value.at(-1); a.value = a.value.slice(0, -1); say(""); place(next); queue(); }
      const undo = () => step(past, future), redo = () => step(future, past);

      async function solve() {
        const mine = ++round, job = s.value;
        dropPending(); hints.value = []; fit.value = null; working.value = true;
        clearTimeout(slowTimer); slow.value = false; slowTimer = setTimeout(() => { slow.value = true; }, 250);
        let out;
        refining.value = false;
        if (!job.hand && job.kind !== "book" && !job.blk?.on) try { // a good answer at once, then a better one if there is
          const first = await compute(job, D.value, u.value, true);
          if (mine !== round) return;
          if (!first.err && !first.stale) { clearTimeout(slowTimer); slow.value = false; R.value = first; drawn = s.value; slowTimer = setTimeout(() => { refining.value = true; }, 400); }
        } catch (e) { console.error(e); }
        try { out = await compute(job, D.value, u.value); } catch (e) { console.error(e); out = { err: "تعذّر الحساب. راجع المقاسات والكمية.", fix: [] }; }
        if (mine !== round) return;
        if (out.stale) { setTimeout(() => { if (mine === round) void solve(); }, 300); return; } // another open montage page took the workers
        clearTimeout(slowTimer); slow.value = working.value = refining.value = false;
        if (job !== s.value && !out.err) withCost(out, s.value, D.value);
        R.value = out; drawn = s.value; page.value = Math.min(page.value, Math.max(0, pagesOf(out) - 1)); band.value = 0;
        if (out.err || viewOnly.value) return;
        try { const near = await quantities(job, out, D.value, u.value, near10.value / 100); if (mine !== round) return; fit.value = near; } catch (e) { console.error(e); }
        try { const list = await ideas(job, out, D.value, u.value, words); if (mine === round) hints.value = list.filter((x) => !x.rows || !fit.value?.list.some((k) => k.dir >= 0 && k.rows !== fit.value.rows)); } catch (e) { console.error(e); }
      }
      /* the nearest quantities, in words: how many to add or to take off, and what that gives */
      const near10 = ref(+localStorage.getItem("raqmi-montage-near") || 10);
      const setNear = (v) => { near10.value = Math.min(50, Math.max(1, +v || 10)); localStorage.setItem("raqmi-montage-near", near10.value); if (D.value && R.value && !R.value.err) void solve(); };
      const nearest = computed(() => (fit.value?.list || []).map((x) => {
        const k = fit.value, roll = s.value.kind === "roll", len = (v) => grouped(v / 1000, 2) + " م", saved = k.size - x.size, many = s.value.ds.length > 1;
        const name = (i) => s.value.ds[i]?.n || "تصميم " + (i + 1), sign = (n) => iso((n > 0 ? "+" : "−") + grouped(Math.abs(n)));
        return { ...x, t: x.dir ? (x.dir > 0 ? "أضف " : "أنقص ") + grouped(x.by) : "أبقِ الكمية", to: x.dir ? "لتصبح " + grouped(x.total) : "وغيّر البلوك", lines: [
          !many ? "" : x.parts.length === s.value.ds.length && x.parts.length > 2 && x.parts.every((p) => p.by === x.parts[0].by) ? `${sign(x.parts[0].by)} لكل تصميم` : x.parts.length > 4 ? x.parts.slice(0, 3).map((p) => name(p.i) + " " + sign(p.by)).join("، ") + `، و${grouped(x.parts.length - 3)} غيرها` : x.parts.map((p) => name(p.i) + " " + sign(p.by)).join("، "),
          x.rows && x.rows !== k.rows ? `طول البلوك: ${words(x.rows, "piece")} بدل ${grouped(k.rows)}` : "",
          x.blocks && x.blocks !== k.blocks ? `${words(x.blocks, "block")} بدل ${grouped(k.blocks)}` : "",
          roll ? (saved > 1 ? `السحب ${grouped(x.size / 1000, 2)} بدل ${len(k.size)}` : `على طول السحب نفسه، ${len(k.size)}`) : saved > 0 ? `${words(x.size, "sheet")} بدل ${grouped(k.size)}` : `على ${k.size === 1 ? "الورقة نفسها" : "الأوراق نفسها"}`,
          cost.value && x.each != null && k.each != null && x.each.toFixed(2) !== k.each.toFixed(2) ? `القطعة ${x.each.toFixed(2)} بدل ${money(k.each)}` : "",
        ].filter(Boolean) };
      }));

      const enoughNow = () => { round++; dropPending(); clearTimeout(slowTimer); working.value = refining.value = slow.value = false; };

      /* ---- choices that carry their usual values with them ---- */
      const E = computed(() => D.value && eff(s.value, D.value));
      const ways = computed(() => (D.value?.ways || []).filter((w) => calculator ? w.engine === "roll" : !ctx?.kind || (ctx.kind === "roll") === (w.engine === "roll")));
      const wayIcon = (w) => (w.engine === "roll" ? "roll" : w.engine === "book" ? "book" : "printer");
      const lastOf = () => { try { return JSON.parse(localStorage.getItem(LAST_KEY)) || {}; } catch { return {}; } };
      function toWay(x, way) {
        const was = x.kind;
        Object.assign(x, { way: way.name, kind: way.engine, mach: usualMachine(way, D.value)?.id || "", bl: null, gap: null, mg: null, pn: null, bar: null, grip: null, ls: null, flip: "rv", fixOn: 0, alt: "auto" });
        if (was === way.engine) return;
        x.blk = null; x.media = "";
        if ((was === "roll") !== (way.engine === "roll")) { const last = lastOf()[way.name]; x.mt = !ctx && D.value.groups.some((g) => g.key === last) ? last : ""; x.bk.cover = ""; x.sm = way.engine === "roll" ? [1370, 0] : [320, 450]; if (x.b === "sheet" && way.engine === "roll") x.b = "job"; }
        if (way.engine === "book") x.faces = 2; else if (way.engine === "roll") x.faces = 1;
      }
      const pickWay = (w) => w.name !== s.value.way && edit((x) => toWay(x, w));
      const machines = computed(() => (D.value && s.value.where === "in" ? machinesFor(s.value.kind, D.value, s.value.mach).filter((p) => !calculator || p.id === "roll") : []));
      const pickMachine = (id) => edit((x) => { x.mach = id; x.mg = x.pn = x.bar = x.grip = x.ls = null; x.media = ""; });
      const groups = computed(() => (D.value?.groups || []).filter((g) => (g.kind === "roll") === (s.value.kind === "roll")));
      const pickGroup = (key) => { edit((x) => { x.mt = key; x.media = ""; if (key && D.value.groupOf[x.bk.cover] === key) x.bk.cover = ""; }); if (!ctx) localStorage.setItem(LAST_KEY, JSON.stringify({ ...lastOf(), [s.value.way]: key })); };
      const covers = computed(() => { const m = R.value?.m; if (s.value.kind !== "book" || !m || m.virt) return []; const a = [m.width_mm, m.height_mm].sort().join(); return D.value.media.filter((x) => x.kind === "sheet" && x.item_code !== m.item_code && [x.width_mm, x.height_mm].sort().join() === a); });
      const savedRate = computed(() => { const x = s.value; return x.sup && D.value?.rates.find((r) => r.supplier === x.sup && r.tech === E.value.tech && r.source === x.src && r.basis === x.b); });
      function pickSupplier(name) { edit((x) => { x.sup = name; const r = D.value.rates.find((k) => k.supplier === name && k.tech === eff(x, D.value).tech && k.source === x.src); if (r) { x.b = r.basis; x.r = r.rate; } }); }
      async function pickWhere(v) { edit((x) => { x.where = v; if (v === "in" && !x.mach) x.mach = usualMachine(D.value.ways.find((w) => w.name === x.way) || { engine: x.kind, name: "" }, D.value)?.id || ""; }); if (v === "out") await loadSuppliers(); }
      async function loadSuppliers() { if (!suppliers.value.length) try { suppliers.value = await call("supplier_names"); } catch (e) { error.value = e.message; } }
      const supplierName = computed(() => suppliers.value.find((x) => x.name === s.value.sup)?.supplier_name || s.value.sup);
      async function rate(action) {
        const x = s.value; busy.value = true;
        try { data.value.rates = await call("manage_studio_option", { action, info: { mode: "outside", tech: E.value.tech, source: x.src, supplier: x.sup, basis: x.b, rate: +x.r } }, true); refresh(); toast(action === "save" ? "حُفظ السعر لهذا المورد." : "حُذف السعر المحفوظ."); }
        catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      }
      const blocks = computed(() => { // what holds, then what came out for the rest
        const k = s.value.blk || { ...blockForm(), on: R.value?.kind === "blk" ? 1 : 0 }, r = R.value?.blk, read = k.raw || !s.value.blk;
        if (!r) return k;
        return { ...k, full: read ? +!!R.value.blockCfg?.fillLast : k.full, by: read ? "p" : k.by, nx: read ? r.nx : k.nx, ny: r.ny, px: r.px, py: r.py, gx: read ? r.gx ?? k.gx : k.gx, gy: read ? r.gy ?? k.gy : k.gy, pad: read ? r.pad : k.pad };
      });
      const setBlk = (k, v) => edit((x) => {
        const { raw, ...now } = blocks.value, own = x.blk && !x.blk.raw ? x.blk : null, next = { ...now, px: own ? own.px : null, [k]: v };
        if (k === "nx") next.px = null; if (k === "ny") next.by = "n"; if (k === "py") next.by = "p";
        x.blk = next;
      });
      const blockMiss = computed(() => { // whole rows of pieces: not every number of blocks can come out
        const k = s.value.blk, r = R.value?.blk;
        if (!k?.on || k.raw || !r || working.value) return "";
        return k.by === "n" && k.ny && k.ny !== r.ny ? `طلبت ${k.ny} على الطول. أقرب عدد بصفوف كاملة هو ${r.ny}.` : k.by === "p" && k.py && k.py > r.py ? `يكفي ${r.py} من القطع على طول البلوك لهذه الكمية.` : k.px && k.px > r.px ? `يتسع عرض البلوك لـ ${r.px} قطع على الأكثر.` : "";
      });
      /* one block, large, to check before cutting. Its measures are read back from the layout */
      const blkNo = ref(0), blkZoom = ref(0);
      const blk1 = computed(() => { const r = R.value; if (dlg.value !== "blk" || r?.kind !== "blk" || !r.blk) return null; const i = Math.min(blkNo.value, r.blocks.length - 1); return { ...measureBlock(r, i), of: r.blocks.length, svg: (blkZoom.value ? drawCorner : drawBlock)(r, i, 540, 430, u.value) }; });
      const blkRows = computed(() => {
        const z = blk1.value, k = blocks.value, f = u.value.f, near = (a, b) => b == null || Math.abs(a - b) < 0.02, bled = z && Object.values(z.bleed).some(Boolean);
        if (!z) return [];
        const pads = [...new Set([z.top, z.left, ...(z.n === z.full ? [z.bottom, z.right] : [])])], ok = (t, v, good = true) => ({ t, v: iso(v + " " + u.value.n), good });
        return [
          ok("الطول والعرض بين العلامات", f(z.w) + "×" + f(z.h)), { t: "القطع فيه", v: z.n === z.full ? iso(z.cols + "×" + z.rows) + " = " + grouped(z.n) : `${grouped(z.n)} من ${grouped(z.full)}`, good: z.n === z.full },
          ok("مقاس القطعة", f(z.piece[0]) + "×" + f(z.piece[1])), ...(bled ? [ok("زيادة القص", f(Math.max(...Object.values(z.bleed))))] : []),
          ...(z.px != null ? [ok("بين القطع على العرض X", f(z.px))] : []), ...(z.py != null ? [ok("بين القطع على الطول Y", f(z.py))] : []),
          pads.length === 1 ? ok(bled ? "من العلامة إلى زيادة القص" : "من العلامة إلى الملصقات", f(pads[0]), near(pads[0], k.pad)) : ok(z.n === z.full ? "من العلامة (أعلى · أسفل · يمين · يسار)" : "من العلامة (أعلى · يسار)", (z.n === z.full ? [z.top, z.bottom, z.right, z.left] : [z.top, z.left]).map(f).join(" · "), z.n !== z.full || pads.every((v) => near(v, k.pad))),
          ...(z.gx != null ? [ok("إلى علامة البلوك المجاور X", f(z.gx), near(z.gx, k.gx))] : []), ...(z.gy != null ? [ok("إلى علامة البلوك التالي Y", f(z.gy), near(z.gy, k.gy))] : []),
          ok("من حافتي الخامة إلى العلامة", f(z.x) + " · " + f(z.edge)), ok("طول العلامة وسمك خطها", f(z.len) + " · " + f(MARK_LINE)),
        ];
      });
      /* its files, with the artwork of the design */
      const exporting = ref(""), exportError = ref(""), exportNote = ref("");
      const signPos = computed(() => (blk1.value ? u.value.f(blk1.value.left + blk1.value.bleed.left) : ""));
      const exportBlock = async (mode) => {
        const r = R.value, x = s.value, i = blk1.value.i;
        exporting.value = mode; exportError.value = exportNote.value = "";
        try {
          const P = await prints(), out = await P.makePdf(x, mode === "run" ? P.pressSheets(x, r) : [P.blockSheet(x, r, i)], { art: mode !== "cut", frames: mode !== "cut", crop: false, lines: mode === "cut" });
          if (out.cutFeed) exportNote.value = `السحب أطول من 5 م، فخرج في ${out.pages} صفحات. اطبعها بالترتيب.`;
          saveAs(out.blob, `${mode === "run" ? "السحب كاملًا" : `بلوك ${i + 1}`} - ${mode === "cut" ? "قص" : x.ds[0].file ? "طباعة" : "تجربة"}`, "pdf");
        } catch (e) { if (!e.told) console.error(e); exportError.value = e.told ? e.message : "تعذّر تجهيز الملف."; } finally { exporting.value = ""; }
      };
      const openBlock = (i) => { blkNo.value = i; blkZoom.value = 0; exportError.value = exportNote.value = ""; open("blk"); };
      const blkPick = (e) => { const g = e.target.closest?.("[data-blk]"); if (g && R.value?.blk) openBlock(+g.dataset.blk); };
      const addDesign = () => edit((x) => { x.ds.push(newDesign({ w: 60, h: 60, q: 100 })); x.fixOn = 0; if (x.blk?.on) x.blk = { ...x.blk, on: 0 }; });
      const dropDesign = (i) => edit((x) => { x.ds.splice(i, 1); if (x.ds.length < 2) x.box = 0; });
      const sizes = computed(() => (props.boot.lists?.montage_jobs || []).filter((j) => j.engine !== "book" && (s.value.kind !== "book")));
      const PAGES = [["A4", 210, 297], ["A5", 148, 210], ["A6", 105, 148]];
      const pageSize = computed(() => PAGES.find((p) => p[1] === s.value.bk.w && p[2] === s.value.bk.h)?.[0] || "x");
      const pickPage = (k) => { const p = PAGES.find((x) => x[0] === k); if (p) edit((x) => { x.bk.w = p[1]; x.bk.h = p[2]; }); };
      const setEdge = (i, v) => edit((x) => {
        if (x.kind === "roll") { // the length is what the user adds; a typed side leaves the rest of the width to the other one
          const mg = [...(x.mg || [null, null, null, null])];
          mg[i] = v; if (i < 2 ? linkEdges.value : calculator) mg[i ^ 1] = v; else if (i > 1 && v != null) mg[i ^ 1] = null;
          x.mg = mg.some((n) => n != null) ? mg : null; return;
        }
        if (v == null) { x.mg = null; return; } const now = [...eff(x, D.value).mg]; x.mg = linkEdges.value ? [v, v, v, v] : now.map((o, k) => (k === i ? v : o)); });
      const linkEdges = ref(true);
      /* the width of the roll that stays unprinted: under the limit it is header, above it a strip that can be kept. The job pays for both */
      const edgeAuto = (i) => (i > 1 && s.value.kind === "roll" && !calculator && R.value?.side ? R.value.side[i === 2 ? "right" : "left"] : E.value.auto.mg[i]);
      const sideRest = computed(() => { const r = R.value; if (s.value.kind !== "roll" || !r || r.err || !r.side || r.side.all < 0.05) return null; const k = u.value, all = r.side.all; return { all, strip: all >= stripOf(E.value?.mc), t: iso(k.f(all) + " " + k.n), d: `يمين ${k.f(r.side.right)} · يسار ${k.f(r.side.left)}` }; });
      const EDGE_NAME = { long: "الضلع الطويل", short: "الضلع القصير" };
      const setGrip = (k) => edit((x) => { x.grip = k === E.value.auto.grip ? null : k; });
      /* fibres of the chosen paper on the drawing: "x" across, "y" along the feed, "" when the stock card does not say */
      const grain = computed(() => { const r = R.value; if (!r || r.err || !r.m.grain || r.kind === "roll" || r.kind === "blk") return ""; return (r.m.grain === "long") === (r.W >= r.H) ? "x" : "y"; });
      const startCount = (on) => edit((x) => { x.fixOn = +on; if (+on) x.ds.forEach((d, i) => { d.fx = d.fx || R.value?.ct?.[i] || 1; }); });

      /* everything moved away from automatic, each with its way back */
      const custom = computed(() => {
        const x = s.value, out = [], one = x.ds.length === 1, add = (on, t, f) => on && out.push({ t, f });
        add(x.bl != null, "زيادة القص", (c) => { c.bl = null; }); add(x.gap != null, "المسافة بين القطع", (c) => { c.gap = null; }); add(x.mg, x.kind === "roll" ? "حول الطباعة" : "حواف الماكينة", (c) => { c.mg = null; }); add(x.pn != null, "مسكة الورق", (c) => { c.pn = null; }); add(x.bar != null, "شريط الألوان", (c) => { c.bar = null; }); add(x.grip, "جهة المسكة", (c) => { c.grip = null; }); add(x.ls, "الضبط والتالف", (c) => { c.ls = null; });
        add(x.kind === "sheet" && x.faces === 2 && E.value?.off && x.flip !== "rv", "طريقة الوجه الثاني", (c) => { c.flip = "rv"; });
        add(x.kind === "sheet" && x.fixOn, "عدد النسخ على الورقة", (c) => { c.fixOn = 0; }); add(x.kind === "sheet" && x.short > 0, "نقص مقبول", (c) => { c.short = 0; }); add(x.over != null, "تنبيه الزيادة", (c) => { c.over = null; });
        if (x.kind !== "book") x.ds.forEach((d, i) => { const z = one ? "" : ` · تصميم ${i + 1}`; add(d.o !== "auto", "الاتجاه" + z, (c) => { c.ds[i].o = "auto"; }); add(d.bl != null, "زيادة قص خاصة" + z, (c) => { c.ds[i].bl = null; }); add(d.gs != null, "تباعد خاص" + z, (c) => { c.ds[i].gs = null; }); add(d.bm !== "per", "قص مشترك" + z, (c) => { c.ds[i].bm = "per"; }); });
        add(x.kind === "roll" && x.blk?.on, "بلوكات", (c) => { c.blk = null; });
        return out;
      });
      const allAuto = () => edit((x) => custom.value.forEach((c) => c.f(x)));

      /* ---- what to read before printing ---- */
      const limit = ref(+localStorage.getItem("raqmi-montage-waste") || 30);
      const setLimit = (v) => { limit.value = Math.min(100, Math.max(1, +v || 30)); localStorage.setItem("raqmi-montage-waste", limit.value); };
      const highWaste = computed(() => R.value && !R.value.err && R.value.waste * 100 > limit.value);
      const hasLoss = (v) => !!v && Object.values(v).some((n) => n > 0);
      /* one number of the losses, for this job only; empty = the machine's own */
      const setLoss = (k, v) => edit((x) => { const was = x.ls || (x.hand ? x.hand.job.loss : null) || E.value.auto.ls; x.ls = { ...NO_LOSS, ...was, [k]: v ?? E.value.auto.ls[k] }; if (!x.hand && Object.keys(NO_LOSS).every((n) => x.ls[n] === E.value.auto.ls[n])) x.ls = null; });
      const lossRows = computed(() => (s.value.kind === "roll" ? [["start", "أول السحب", u.value], ["end", "آخر السحب", u.value], ["percent", "التالف (%)", null]] : [["sheets", E.value?.off ? "ورق الضبط لكل وجه" : "ورق التجربة لكل عمل", null], ["percent", "التالف (%)", null]]));
      const lossText = computed(() => { const v = R.value?.ls; if (!hasLoss(v)) return "لا شيء مضاف"; const pc = v.percent ? `تالف ${+v.percent.toFixed(2)}%` : ""; return [s.value.kind === "roll" ? (v.start + v.end ? `${grouped((v.start + v.end) / 10, 1)} سم من السحب` : "") : v.sheets ? words(v.sheets, "sheet") : "", pc].filter(Boolean).join(" · "); });
      const uomOf = (r) => (s.value.kind === "roll" ? "م²" : "ورقة");
      const checks = computed(() => {
        const r = R.value, x = s.value, out = [], add = (c, w, t, a, f) => out.push({ c, w, t, a, f });
        if (!r || r.err) return out;
        if (r.miss) add("bd", "خطأ", "تصميم بلا أي نسخة على الورقة.", "الحساب التلقائي", () => set("fixOn", 0));
        if (r.m.gone) add("bd", "خطأ", "الخامة المحفوظة لم تعد في المخزون. اختر غيرها.");
        if (r.short) add("bd", "ناقص", `المخزون ينقصه ${grouped(r.short, 2)} ${uomOf(r)}.`, viewOnly.value ? "" : "مقاس آخر", () => open("cmp"));
        else if (x.kind === "roll" && r.m.open_length_mm != null && r.H + r.ls.start + r.ls.end > r.m.open_length_mm) add("wt", "انتبه", `المفتوحة فيها ${grouped(r.m.open_length_mm / 1000, 1)} م فقط. جهّز لفّة جديدة.`);
        if (x.kind === "roll" && r.side && !calculator) {
          const low = [r.side.right, r.side.left].map((v, i) => [v, E.value.auto.mg[i + 2], i ? "اليسار" : "اليمين"]).filter(([v, min]) => v < min - 0.05), typed = [2, 3].find((i) => x.mg?.[i] != null && x.mg[i] > r.side.all + 0.05), k = u.value;
          if (typed && !r.hand) add("wt", "انتبه", `الباقي من عرض اللفّة ${iso(k.f(r.side.all) + " " + k.n)} فقط، فأخذته جهة ${typed === 2 ? "اليمين" : "اليسار"} كلّه.`);
          else if (low.length && !viewOnly.value) add("wt", "انتبه", low.length > 1 ? `بقي من كل جهة أقل مما تطلبه الماكينة (${iso(k.f(low[0][1]) + " " + k.n)}). تأكد أن اللفّة تُمسك جيدًا.` : `جهة ${low[0][2]} ${iso(k.f(low[0][0]) + " " + k.n)}، أقل مما تطلبه الماكينة (${iso(k.f(low[0][1]) + " " + k.n)}).`, [2, 3].some((i) => x.mg?.[i] != null) ? "وسّط الطباعة" : "", () => { setEdge(2, null); setEdge(3, null); });
          if (sideRest.value?.strip) { // in the middle the rest is cut in two: one click brings it to one side, as a strip that can be kept
            const min = E.value.auto.mg[2], split = r.side.right > min + 0.05 && r.side.left > min + 0.05;
            add("ok", "للعلم", split ? `يبقى من العرض ${sideRest.value.t} موزّعة على الجانبين. تكلفتها محسوبة على هذا العمل. اجمعها في جهة واحدة لتصلح لعمل آخر.` : `يبقى شريط عرضه ${iso(k.f(Math.max(r.side.right, r.side.left)) + " " + k.n)} على طول السحب. تكلفته محسوبة على هذا العمل، ويصلح لعمل آخر.`,
              split && !viewOnly.value ? "اجمعها في جهة" : "", () => setEdge(2, min));
          }
        }
        if (x.over != null && r.want && ((r.got - r.want) / r.want) * 100 > x.over) add("wt", "انتبه", `الزيادة فوق ${x.over}%.`);
        if (r.fair?.none) add("wt", "انتبه", x.ds.some((d) => +d.w !== +x.ds[0].w || +d.h !== +x.ds[0].h) ? "«بلا زائد ولا ناقص» يعمل مع البطاقات المتساوية في المقاس." : "لا يمكن ضبط هذه الكميات تمامًا على هذه الورقة، فبقي زائد.");
        else if (r.fair?.more > 0) add("wt", "للعلم", `بلا زائد تلزم ${words(r.fair.more, "sheet")} أكثر من أرخص ترتيب${cost.value && r.fair.cost > 0 ? `، أي ${money(r.fair.cost)}` : ""}.`, viewOnly.value ? "" : "اقبل الزائد", () => set("ex", 0));
        if (x.one && oneEdge(x) === false && !viewOnly.value) add("wt", "انتبه", "ألوان الحواف مختلفة: القصّة الواحدة قد تُظهر لون قطعة على جارتها.", "قصّتان", () => set("one", 0));
        if (r.free > 0 && x.ex) add("ok", "للعلم", `على الورق ${words(r.free, "place")} بلا طباعة، حتى لا يُطبع زائد.`);
        if (x.kind === "sheet" && !viewOnly.value && x.ds.some((d) => !Object.values(typeof (d.bl ?? E.value.bl) === "object" ? d.bl ?? E.value.bl : { a: d.bl ?? E.value.bl }).some(Boolean))) add("wt", "انتبه", "بلا زيادة قص قد يظهر بياض على الحافة.", `أضف ${u.value.f(2)} ${u.value.ar}`, () => edit((c) => { c.bl = 2; c.ds.forEach((d) => { d.bl = null; }); }));
        if (x.kind === "book" && r.P > 64) add("wt", "انتبه", "أكثر من 64 صفحة يصعب تدبيسها من الوسط.");
        if (r.kind === "book" && grain.value && (grain.value === "x") !== !!r.book.turn) add("wt", "انتبه", "الطي عكس ألياف الورق، فقد يتشقق الظهر.");
        else if (E.value.off && grain.value && !r.E.side && grain.value === "y") add("wt", "انتبه", "ألياف الورق عمودية على المسكة، فقد يتغيّر مقاسه قليلًا بين الألوان.");
        if (x.where === "out" && !x.sup) add("wt", "ينتظر", "اختر المورد.");
        if (x.where === "out" && canVendor.value && !(x.r > 0)) add("wt", "ينتظر", "اكتب سعر المورد.");
        if (r.hand && x.hand && !x.hand.job.loss && !x.ls && !viewOnly.value && !calculator && !ownMaterial(x) && (hasLoss(E.value.auto.ls) || D.value.plates[x.mach])) add("wt", "انتبه", "اعتُمد قبل حساب ورق الضبط والتالف والألواح، فهي خارج كميته وتكلفته.", "أضفها", () => set("ls", { ...E.value.auto.ls }));
        if (r.hand && !viewOnly.value) add("ok", "محفوظ", "هذا الترتيب معتمد سابقًا أو معدّل يدويًا.", "ترتيب النظام", () => edit((c) => { c.hand = null; }));
        return out;
      });
      const stop = computed(() => {
        const r = R.value, x = s.value;
        if (!r || working.value) return "انتظر اكتمال الحساب";
        if (r.err || r.miss || r.m.gone) return "صحّح الرسم أولًا";
        if (x.where === "out") { if (!canVendor.value) return "تكلفة المورد يعدّلها المسؤول فقط"; if (!x.sup) return "اختر المورد أولًا"; if (!(x.r > 0)) return "اكتب سعر المورد أولًا"; }
        return "";
      });

      /* ---- figures on the band ---- */
      const figures = computed(() => {
        const r = R.value, x = s.value;
        if (!r || r.err) return [{ i: "alert", c: "f3", t: "الرسم", v: r?.soft || !r ? "ينتظر البيانات" : "يحتاج تعديلًا" }];
        const extra = r.got - r.want, roll = x.kind === "roll", go = viewOnly.value || calculator ? "" : "cmp";
        return [
          r.kind === "blk" ? { i: "board", t: "البلوكات", v: words(r.blocks.length, "block") } : r.kind === "book" ? { i: "book", t: "أوراق الكتيّب", v: words(r.sig, "sheet") } : r.kind === "roll" ? null : r.forms ? { i: "image", t: `الورقة ${page.value + 1} من ${r.forms.length}`, v: "تُطبع " + words(shownForm.value?.need || 0, "time") } : { i: "image", t: "على كل ورقة", v: words(r.per, "copy") },
          roll ? { i: "roll", c: "f5", t: "طول السحب", v: grouped(r.H / 1000, 2) + " م", go } : { i: "roll", c: "f5", t: "الورق", v: words(r.use + (r.cov || 0), "sheet"), go },
          { i: "check", c: "f2", t: extra > 0 ? `القطع (زيادة ${grouped(extra)})` : extra < 0 ? `القطع (نقص ${grouped(-extra)})` : x.box > 0 ? `تملأ ${words(x.box, "box")} تمامًا` : x.ds.length > 1 ? "القطع، بلا زائد ولا ناقص" : "القطع الناتجة", v: grouped(r.got) },
          { i: highWaste.value ? "alert" : "chart", c: highWaste.value ? "f3" : "f4", t: "الضائع", v: (r.waste * 100).toFixed(1) + "%" + (highWaste.value ? " مرتفع" : ""), go },
        ].filter(Boolean);
      });
      /* where the money goes, one line for each thing */
      const lossLine = computed(() => {
        const r = R.value; if (!r || r.err || !r.lost || r.m.virt) return "";
        const c = r.takeCover, one = (n) => (s.value.kind === "roll" ? grouped(n, 2) + " م²" : grouped(n)), setup = r.take.setup + (c?.setup || 0), spoil = r.take.spoil + (c?.spoil || 0);
        return [`للطباعة ${one(r.take.good + (c?.good || 0))}`, setup ? `${s.value.kind === "roll" ? "أول السحب وآخره" : E.value.off ? "الضبط" : "التجربة"} ${one(setup)}` : "", spoil ? `التالف ${one(spoil)}` : ""].filter(Boolean).join(" · ") + ".";
      });
      const askLoss = computed(() => manager.value && !viewOnly.value && !calculator && s.value.where === "in" && E.value?.mc && !s.value.ls && (!E.value.mc.loss || (cost.value && E.value.off && !data.value.plates?.[E.value.mc.id])));
      const costRows = computed(() => {
        const r = R.value, byRoll = s.value.kind === "roll", out = [], add = (t, v, d, sum) => out.push({ t, v, d, sum });
        if (!r || r.err) return out;
        if (cost.value && !r.m.virt) { add(byRoll ? "خامة الطباعة" : "ورق الطباعة", r.mcost == null ? null : r.mcost - r.lcost); if (r.lost) add(byRoll ? "خامة الضبط والتالف" : "ورق الضبط والتالف", r.mcost == null ? null : r.lcost); }
        if (cost.value && r.plates && r.plates.cost !== 0) add("الألواح والضبط", r.plates.cost, r.plates.n ? words(r.plates.n, "plate") : "");
        if (s.value.where === "out" && canVendor.value) add("أجرة المورد", r.scost);
        if (cost.value && r.cost != null) { if (out.length > 1) add("المجموع", r.cost, "", true); if (r.want > 1) add(s.value.kind === "book" ? "للكتيّب الواحد" : "للقطعة الواحدة", r.cost / Math.max(1, r.want), "", out.length < 2); }
        return out;
      });
      const costMiss = computed(() => { const r = R.value; return !cost.value || !r || r.err ? "" : r.mcost == null ? "لا سعر شراء لهذه الخامة." : r.plates?.cost === null ? "اللوح بلا قيمة في المخزون." : ""; });
      const machineLoss = (p) => { const v = { ...NO_LOSS, ...p.loss }; return [p.kind === "roll" ? (v.start + v.end ? grouped((v.start + v.end) / 10, 1) + " سم" : "") : v.sheets ? words(v.sheets, "sheet") : "", v.percent ? `${v.percent}%` : ""].filter(Boolean).join(" · ") || "—"; };
      const plateItems = computed(() => data.value?.plate_items || []);
      const iso = (t) => "\u2066" + t + "\u2069";
      const auto = (t) => "\u2068" + t + "\u2069", inCm = (mm) => "\u2067" + +(mm / 10).toFixed(1) + " سم\u2069"; // Latin names and Arabic units side by side
      const sizeText = (m) => (!m ? "" : m.kind === "roll" ? inCm(m.width_mm) : iso(u.value.f(m.width_mm) + "×" + u.value.f(m.height_mm) + " " + u.value.n));
      const labelOf = (m) => (m.virt ? m.item_name : D.value.groups.find((g) => g.key === D.value.groupOf[m.item_code])?.label || m.item_name);
      const stockName = (r) => { const m = D.value.media.find((x) => x.item_code === r.item_code); return m ? labelOf(m) + " · " + sizeText(m) : r.item_name; };
      const summary = computed(() => {
        const r = R.value, x = s.value;
        if (!r || r.err) return [];
        const own = r.m.virt, out = [["الطباعة", x.way + " · " + (x.where === "in" ? E.value.mc?.name || "—" : supplierName.value || "مورد خارجي")], ...(own ? [["الخامة", labelOf(r.m) + " · " + sizeText(r.m)]] : [])];
        if (r.kind === "book") out.push(["الصفحات", words(r.P, "page") + (r.blank ? ` · ${r.blank} بيضاء` : "")], ...(own ? [["الورق", words(r.use, "sheet")]] : []));
        else if (r.kind === "sheet") out.push(["الوجوه", FLIPS[r.E.flip]], ...(r.forms ? [["الأوراق المختلفة", grouped(r.forms.length)]] : []), ...(own ? [["الورق", words(r.use, "sheet")]] : []));
        else out.push(["طول السحب", grouped(r.H / 1000, 2) + " م"], ...(r.kind === "blk" ? [["البلوكات", words(r.blocks.length, "block")]] : []));
        out.push(["القطع الناتجة", grouped(r.got)]);
        return out;
      });

      /* ---- the drawing ---- */
      const area = ref(null), svg = ref(""), zoom = ref(1), page = ref(0), backSide = ref(false), band = ref(0), wide = ref(false), layers = reactive({ art: true, bleed: true, area: true, size: true, ruler: true }), menu = ref("");
      const pagesOf = (r) => (r && !r.err && (r.sig || r.forms?.length)) || 1, sheets = computed(() => pagesOf(R.value)); // different sheets to look at, one by one
      const shownForm = computed(() => R.value?.forms?.[page.value] || null);
      const twoSided = computed(() => R.value && !R.value.err && (R.value.kind === "book" || R.value.E.flip === "rv"));
      const bands = computed(() => (R.value?.kind === "blk" ? blockRows(R.value) : 0));
      function paint() { const a = area.value; if (!a || !R.value || R.value.err) { svg.value = ""; return; } if (a.clientWidth < 60) return; svg.value = draw(R.value, s.value, a.clientWidth - 1, a.clientHeight - 1, u.value, { z: zoom.value, ly: { ...layers }, sig: page.value, back: backSide.value && twoSided.value, from: band.value, art: layers.art ? lib.value?.skinOf(s.value, R.value, page.value) : null }); }
      watch([R, zoom, page, backSide, band, () => ({ ...layers })], () => nextTick(paint));
      const setZoom = (v) => { zoom.value = v === 0 ? 1 : Math.min(6, Math.max(0.5, +(zoom.value + v).toFixed(2))); };
      const wheel = (e) => { if (e.ctrlKey) { e.preventDefault(); setZoom(e.deltaY < 0 ? 0.25 : -0.25); } };
      const mini = (a) => (a.forms ? a.forms.slice(0, 2).map((f, i) => draw(a, s.value, 34, 44, u.value, { mini: 1, sig: i })).join("") : draw(a, s.value, 52, 56, u.value, { mini: 1 }));
      const TURN = { auto: "الأفضل", horizontal: "عرضي", vertical: "طولي" };
      const altName = (a) => { const t = new Set(a.L.map((p) => p.t)); return t.size > 1 ? "خليط" : t.has(1) ? "مدوّر" : "كما هو"; };
      /* several designs: each choice says what it is, not only what it gives */
      const wayName = (a) => (a.key === "straight" ? "كلها في اتجاه واحد" : a.key === "exact" ? "بلا زائد ولا ناقص" : a.forms ? (a.forms.length === s.value.ds.length ? "كل تصميم وحده" : `موزّعة على ${words(a.forms.length, "form")}`) : a.key === "whole" ? "كل تصميم مجتمع" : a.key === "easy" ? "أسهل قصًا" : "كلها على ورقة");
      const pair = (x) => x.map((n) => (n > R.value.input.pageCount ? "—" : n)).join(" | ");

      /* ---- windows ---- */
      const dlg = ref(""), pro = ref(false), opened = reactive({ edge: true });
      function open(name) { menu.value = ""; dlg.value = name; if (name === "cmp") startCompare(); if (name === "use") void verify(); if (name === "jobs" || name === "meth") startList(name); if (name === "mach") form.value = null; }
      const close = () => { if (!busy.value) { dlg.value = ""; form.value = null; } };
      const applyFix = (f) => { if (f.open === "again") { forget(); return solve(); } if (f.open) return open(f.open); edit(f.f); };

      const cmpAll = ref(0), cmpRows = shallowRef([]), comparing = ref(false);
      let cmpRound = 0;
      async function startCompare() {
        const mine = ++cmpRound, list = [];
        cmpRows.value = []; comparing.value = true;
        const base = copyJob(s.value); base.hand = null;
        await compare(base, D.value, u.value, !!cmpAll.value, (row) => { if (mine !== cmpRound) return; list.push(row); cmpRows.value = [...list].sort((a, b) => !!a.no - !!b.no || (a.no ? 0 : better(a, b))); }).catch((e) => console.error(e));
        if (mine === cmpRound) comparing.value = false;
      }
      const cmpTop = computed(() => cmpRows.value.find((x) => !x.no && !x.R.short)), cmpLow = computed(() => cmpRows.value.filter((x) => !x.no).sort((a, b) => a.R.waste - b.R.waste)[0]);
      const inUse = (x) => !!R.value?.m && x.m.item_code === R.value.m.item_code && (s.value.where === "out" || x.mc?.id === s.value.mach);
      function pickSize(x) { dlg.value = ""; edit((c) => { c.src = "stock"; c.mt = D.value.groupOf[x.m.item_code]; c.media = x.m.item_code; if (x.mc && x.mc.id !== c.mach) { c.mach = x.mc.id; c.mg = c.pn = c.bar = c.grip = c.ls = null; } if (c.bk.cover === x.m.item_code) c.bk.cover = ""; }); }

      /* machines */
      const form = ref(null), kindName = TECH;
      const machineRows = computed(() => [...(data.value?.presses || [])].sort((a, b) => !!a.archived - !!b.archived));
      const edgeNames = (k) => (k === "roll" ? ["البداية", "النهاية", "يمين", "يسار"] : ["أعلى", "أسفل", "يمين", "يسار"]);
      const plateForm = (v) => ({ plates: v?.plates ?? "", item: v?.item || "", rate: v && !v.item ? v.rate : "", base: v?.base ?? "" });
      const samePlates = (a, b) => ["plates", "item", "rate", "base"].every((k) => (a[k] || 0) === (b[k] || 0));
      /* what a usual job of 500 sheets would really take with these numbers */
      const lossExample = computed(() => {
        const f = form.value; if (!f) return "";
        const v = cleanLoss(f.kind, f.ls);
        if (f.kind === "roll") { const m = 10 + (v.start + v.end) / 1000 + (10 * v.percent) / 100; return `مثال: سحب 10 م يأخذ من اللفّة ${grouped(m, 2)} م.`; }
        const n = 500 + v.sheets + Math.ceil((500 * v.percent) / 100);
        return `مثال: عمل من 500 ورقة${f.kind === "offset" ? " بوجه واحد" : ""} يأخذ من المخزون ${grouped(n)}` + (f.kind === "offset" && v.sheets ? `، وبوجهين ${grouped(n + v.sheets)}.` : ".");
      });
      const newMachine = (kind = s.value.kind === "roll" ? "roll" : "digital") => { form.value = { id: "", kind, name: "", w: "", h: "", mg: [...machineEdges(null, kind)], pn: 12, bar: 0, grip: "long", ls: { ...NO_LOSS }, strip: stripOf(null), pl: plateForm(null), main: false }; };
      const editMachine = (p, copy) => { form.value = { id: copy ? "" : p.id, kind: p.kind, name: p.name + (copy ? " (نسخة)" : ""), w: p.width_mm, h: p.height_mm || "", mg: [...machineEdges(p, p.kind)], pn: machinePince(p), bar: p.bar || 0, grip: machineGrip(p), ls: { ...NO_LOSS, ...p.loss }, strip: stripOf(p), pl: plateForm(data.value.plates?.[p.id]), main: !copy && !!p.main }; };
      const setKind = (k) => { form.value = { ...form.value, kind: k, mg: [...machineEdges(null, k)], ls: { ...NO_LOSS } }; };
      const useModel = ([name, w, hh]) => { Object.assign(form.value, { name, w, h: hh || "" }); };
      async function presses(name, args) {
        busy.value = true;
        try {
          data.value.presses = await call(name, args, true); refresh();
          props.boot.presses = data.value.presses.filter((p) => !p.archived).map(({ id, name: n, kind }) => ({ id, name: n, kind }));
          if (view.value === "list") return true;
          if (!D.value.presses.some((p) => p.id === s.value.mach)) place({ ...copyJob(s.value), mach: usualMachine(E.value.way || { engine: s.value.kind, name: "" }, D.value)?.id || "" }, true); else void solve();
          return true;
        } catch (e) { toast(e.message, "error"); return false; } finally { busy.value = false; }
      }
      async function saveMachine() {
        const f = form.value;
        if (!f.name.trim() || !(+f.w > 0) || (f.kind !== "roll" && !(+f.h > 0))) return toast("اكتب الاسم وأقصى مقاس.", "error");
        const had = new Set(data.value.presses.map((p) => p.id)), pl = f.pl, was = plateForm(data.value.plates?.[f.id]);
        const loss = cleanLoss(f.kind, f.ls);
        let ok = await presses("save_studio_press", { loss: JSON.stringify(loss), name: f.name.trim(), kind: f.kind, width_mm: +f.w, height_mm: f.kind === "roll" ? null : +f.h, press_id: f.id || null, margins: JSON.stringify({ top: +f.mg[0] || 0, bottom: +f.mg[1] || 0, right: +f.mg[2] || 0, left: +f.mg[3] || 0 }), ...(f.kind === "roll" && { strip: +f.strip || 0 }), ...(f.kind === "offset" && { pince: +f.pn || 0, bar: +f.bar || 0, grip: f.grip }), main: f.main ? 1 : 0 });
        if (ok && f.kind === "offset" && cost.value && !samePlates(pl, was)) {
          const id = f.id || data.value.presses.find((p) => !had.has(p.id))?.id;
          f.id = id; // the machine itself is saved: another try must not add it twice
          busy.value = true;
          try { const saved = await call("save_offset_profile", { press_id: id, data: JSON.stringify({ plates: +pl.plates || 0, item: +pl.plates ? pl.item : "", rate: +pl.rate || 0, base: +pl.base || 0 }) }, true); data.value = { ...data.value, plates: { ...data.value.plates, [id]: saved } }; refresh(); if (view.value !== "list") void solve(); }
          catch (e) { toast(e.message, "error"); ok = false; } finally { busy.value = false; }
        }
        if (ok) { form.value = null; toast("حُفظت الماكينة."); }
      }
      const machineAct = (p, action) => presses("manage_studio_option", { action, press_id: p.id });
      const removing = ref("");

      /* the two lists the workshop owns: print methods and ready jobs */
      const rows = ref([]), gone = ref([]);
      const LISTS = { jobs: "montage_jobs", meth: "print_methods" };
      function startList(name) { gone.value = []; removing.value = ""; rows.value = (props.boot.lists?.[LISTS[name]] || []).map((r, i) => ({ ...r, was: r.name, k: "r" + i })); }
      const addRow = () => rows.value.push(dlg.value === "jobs" ? { k: "n" + Date.now(), name: "", engine: "sheet", way: D.value.ways.find((w) => w.engine === "sheet" && !w.builtin)?.name || "", width: "", height: "", qty: 100, faces: 1 } : { k: "n" + Date.now(), name: "", engine: "sheet", press: "", unit: props.boot.units?.find((x) => x.calc === "count" && x.kind === "print")?.name || "", bleed: "", gap: "" });
      const dropRow = (i) => { const [r] = rows.value.splice(i, 1); if (r.was) gone.value.push(r.was); };
      const jobWay = (r) => { r.engine = D.value.ways.find((w) => w.name === r.way)?.engine || r.engine; if (r.engine === "book") { r.faces = 2; r.pages ||= 16; } };
      async function saveList() {
        const key = LISTS[dlg.value], list = rows.value;
        if (!list.length) return toast("أبقِ عنصرًا واحدًا على الأقل.", "error");
        if (list.some((r) => !r.name.trim())) return toast("اكتب اسم كل سطر.", "error");
        if (new Set(list.map((r) => r.name.trim())).size !== list.length) return toast("اسمان متطابقان في القائمة.", "error");
        busy.value = true;
        try {
          const old = Object.fromEntries((props.boot.lists[key] || []).map((r) => [r.name, r])), clean = (r) => { const { was, k, ...x } = r; return { ...x, name: x.name.trim() }; };
          if (key === "montage_jobs") props.boot.lists[key] = await call("save_list", { key, rows: JSON.stringify(list.map(clean)) }, true);
          else {
            for (const r of list) { const x = clean(r); if (!r.was || JSON.stringify(x) !== JSON.stringify(old[r.was])) props.boot.lists[key] = await call("save_list_item", { key, old: r.was || "", row: JSON.stringify(x) }, true); if (r.was && r.was !== x.name) { if (s.value.way === r.was) s.value = { ...copyJob(s.value), way: x.name }; for (const j of props.boot.lists.montage_jobs || []) if (j.way === r.was) j.way = x.name; } r.was = x.name; }
            for (const name of gone.value) props.boot.lists[key] = await call("delete_list_item", { key, name }, true);
          }
          refresh();
          if (!D.value.ways.some((w) => w.name === s.value.way)) { const w = ways.value.find((x) => x.engine === s.value.kind) || ways.value[0]; if (w) s.value = { ...copyJob(s.value), way: w.name }; }
          if (view.value === "work") void solve();
          dlg.value = ""; toast("حُفظت القائمة.");
        } catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      }
      async function keepJob() {
        const x = s.value, book = x.kind === "book", d = x.ds[0];
        const row = { name: keep.value.trim(), engine: x.kind, way: x.way, width: book ? x.bk.w : d.w, height: book ? x.bk.h : d.h, qty: book ? x.bk.q : d.q, faces: x.faces, ...(book && { pages: x.bk.p }), ...(R.value?.m?.item_code && { material: R.value.m.item_code }) };
        if (!row.name) return toast("اكتب اسم العمل.", "error");
        if ((props.boot.lists.montage_jobs || []).some((j) => j.name === row.name)) return toast("يوجد عمل بهذا الاسم.", "error");
        busy.value = true;
        try { props.boot.lists.montage_jobs = await call("save_list", { key: "montage_jobs", rows: JSON.stringify([...(props.boot.lists.montage_jobs || []), row]) }, true); dlg.value = ""; toast("أُضيف إلى الأعمال الجاهزة."); }
        catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      }
      const keep = ref("");

      /* start: a ready job, a free size, or what the page that opened us already knows */
      function jobOf(j) {
        const x = newJob(), way = D.value.ways.find((w) => w.name === j.way && w.engine === j.engine) || D.value.ways.find((w) => w.engine === j.engine);
        x.kind = "";
        toWay(x, way);
        x.faces = j.engine === "roll" ? 1 : +j.faces || 1;
        if (j.engine === "book") { x.faces = 2; x.bk = { ...x.bk, p: j.pages || 16, w: +j.width, h: +j.height, q: +j.qty }; x.ds = [newDesign({ n: j.name })]; }
        else x.ds = [newDesign({ n: j.name, w: +j.width, h: +j.height, q: +j.qty })];
        if (j.material && D.value.groupOf[j.material]) x.mt = D.value.groupOf[j.material];
        return x;
      }
      function begin(x) { past.value = []; future.value = []; say(""); dlg.value = ""; zoom.value = 1; page.value = 0; backSide.value = false; place(x, true); }
      /* a new job is a draft at once: it is on the list even if the page is closed */
      let given = null; // the name the page gave, not the user
      function fresh(x, name) { locked.value = false; refresh(); rec.value = null; title.value = given = name; saving.value = "new"; view.value = "work"; begin(x); queue(); }
      const startJob = (j) => fresh(jobOf(j), j.name);
      const startFree = (w) => fresh(jobOf({ name: "", engine: w.engine, way: w.name, width: w.engine === "book" ? 148 : w.engine === "roll" ? 500 : 90, height: w.engine === "book" ? 210 : w.engine === "roll" ? 700 : 50, qty: w.engine === "roll" ? 10 : 100, faces: 1 }), "مونتاج جديد");
      function fromContext() {
        const d = D.value, run = input.execution || {}, w = +input.width_mm || 0, hh = +input.height_mm || 0, q = +input.qty || 0;
        if (input.studio) {
          const x = fromJob(input, d), book = x.kind === "book", first = x.ds[0], total = x.kind === "sheet" || x.ds.every((k) => k.w === first.w && k.h === first.h) ? sum(x.ds, (k) => k.q) : first.q;
          if (viewOnly.value) return x;
          const size = book ? [x.bk.w, x.bk.h] : [first.w, first.h], held = book ? [x.bk.q] : [total, first.q, (input.pieces || []).length * input.runs];
          const several = !book && x.ds.length > 1, moved = q && !held.includes(q);
          if (several && moved) say(`كمية البند ${grouped(q)}، ومجموع التصاميم ${grouped(total)}. عدّل كمية كل تصميم هنا.`); // which design changed is not known
          else if ((w && Math.abs(w - size[0]) > 0.001) || (hh && Math.abs(hh - size[1]) > 0.001) || moved) { // the line changed after the approval
            x.hand = null;
            if (book) Object.assign(x.bk, { w: w || size[0], h: hh || size[1], q: q || x.bk.q }); else Object.assign(first, { w: w || first.w, h: hh || first.h, q: q || first.q });
            say("تغيّر البند بعد الاعتماد، فأُعيد الحساب.");
          }
          return x;
        }
        const press = d.presses.find((p) => p.id === run.press), tech = press?.kind || run.tech || (ctx?.kind === "roll" || calculator ? "roll" : ""), item = d.media.find((m) => m.item_code === input.item_code);
        const roll = tech ? tech === "roll" : item ? item.kind === "roll" : ctx?.kind === "roll", list = d.ways.filter((k) => (k.engine === "roll") === roll);
        const way = d.ways.find((k) => k.name === ctx?.way && (!ctx.kind || (k.engine === "roll") === (ctx.kind === "roll"))) || list.find((k) => press && k.press === press.id && k.engine !== "book") || list.find((k) => k.engine !== "book" && (!tech || techOf(k, d.presses) === tech)) || list[0];
        const x = newJob({ kind: "" }); toWay(x, way);
        if (press && !press.archived) x.mach = press.id;
        if (way.engine === "book") x.bk = { ...x.bk, ...(w && { w }), ...(hh && { h: hh }), ...(q && { q }) };
        x.ds = [newDesign({ w, h: hh, q: q || 1 })];
        if (item && (item.kind === "roll") === roll) { x.mt = d.groupOf[item.item_code]; x.media = item.item_code; }
        if (input.side_mm != null) { x.mg = [+input.lead_mm || 0, +input.trail_mm || 0, +input.side_mm || 0, +input.side_mm || 0]; x.gap = +input.gap_mm || 0; x.bl = 0; const p = input.pince_mm ?? input.state?.pinceMm; if (p != null && tech === "offset") x.pn = +p; if (input.rotation === "fixed" || input.rotation === "rotated") x.ds[0].o = input.rotation === "fixed" ? "plain" : "turn"; }
        if (calculator) { const g = eff(x, d).mg; x.bl = 0; if (g[2] !== g[3]) x.mg = [g[0], g[1], Math.max(g[2], g[3]), Math.max(g[2], g[3])]; }
        return x;
      }

      /* ---- the files: artwork of each design, and its cutting lines ---- */
      const files = await0(() => import(new URL("./montage_files.js" + version, import.meta.url).href)), prints = await0(() => import(new URL("./montage_print.js" + version, import.meta.url).href));
      const lib = shallowRef(null), pics = ref(0);
      const FX = reactive({ src: [], bad: [], busy: "", at: null, back: false, over: false, all: null, box: 0, table: null, left: [] });
      const needBleed = computed(() => oneBleed(s.value.bl ?? E.value?.bl ?? 0) ?? 0);
      const openFiles = async (at = null, back = false) => { Object.assign(FX, { src: [], bad: [], busy: "", at, back, over: false, all: null, box: s.value.kind === "sheet" ? s.value.box : 0, table: null, left: [] }); open("files"); lib.value = await files(); };
      const sizesNow = () => [...s.value.ds.filter((d) => d.w > 0 && d.h > 0).map((d) => [+d.w, +d.h]), ...(s.value.kind === "book" ? [[s.value.bk.w, s.value.bk.h]] : []), ...(props.boot.lists?.montage_jobs || []).map((j) => [+j.width, +j.height]).filter(([a, b]) => a > 0 && b > 0)];
      async function takeFiles(list) {
        FX.over = false;
        const F = lib.value || (lib.value = await files()), all = [...list], q = perBox(s.value.ds[FX.at ?? 0] || { q: 1 }, FX.box);
        for (const [i, file] of all.entries()) {
          const tell = (a, b) => { FX.busy = `يُقرأ ${all.length > 1 ? `الملف ${i + 1} من ${all.length}` : "الملف"}${b > 3 ? `، الصفحة ${a} من ${b}` : ""}…`; };
          tell(0, 0);
          try {
            if (/\.(csv|txt|xlsx?)$/i.test(file.name)) { FX.table = await F.readList(file); continue; }
            const got = await F.readArt(file, { sizes: sizesNow(), tell });
            FX.src.push(reactive({ ...got, bytes: undefined, get raw() { return got; }, mode: F.facesOf(got), pages: got.pages.map((p) => ({ ...p, on: !p.blank, q, name: got.name })) })); named(FX.src.at(-1));
          } catch (e) { if (!e.told) console.error(e); FX.bad.push({ name: file.name, why: e.told ? e.message : "تعذّرت قراءة هذا الملف." }); }
        }
        FX.busy = "";
        useTable();
      }
      /* the quantities of a list go to the designs of the same names */
      function useTable() {
        if (!FX.table || !found.value.length) return;
        if (found.value.every((x) => x.page.fed === FX.table)) return;
        const { q, left } = lib.value.listed(FX.table, found.value.map((x) => (x.src.np === 1 || !x.page.auto ? x.page.name : "\0")));
        found.value.forEach((x, i) => { if (x.page.fed === FX.table) return; if (q[i]) x.page.q = q[i]; x.page.miss = !q[i]; x.page.fed = FX.table; }); FX.left = left;
      }
      const perBox = (d, n) => (n > 0 ? Math.max(1, Math.round(d.q / n)) : d.q);
      const common = (list) => list.reduce((a, b) => { while (b) [a, b] = [b, a % b]; return a; }, 0);
      const share = computed(() => (FX.box > 0 && chosen.value.length > 1 ? common(chosen.value.map((x) => x.page.q)) : 0)); // 10, 15, 20 for five boxes
      const divide = () => { const n = share.value; for (const x of found.value) x.page.q = Math.max(1, Math.round(x.page.q / n)); };
      const inBox = computed(() => (FX.box > 0 ? chosen.value.reduce((a, x) => a + (x.page.q || 0), 0) : 0));
      /* boxed games: a number of boxes, and how many of each card go in one */
      const setBox = (n) => edit((x) => { const was = x.box, list = x.ds.map((d) => perBox(d, was)), whole = !was && n > 0 && x.ds.every((d) => d.q % n === 0); x.box = n || 0; if (n > 0 && !whole) x.ds.forEach((d, i) => { d.q = Math.min(1e6, list[i] * n); }); if (n > 0) x.ex = 1; });
      const boxShare = computed(() => { const x = s.value; return x.box > 0 && x.ds.length > 1 ? common(x.ds.map((d) => perBox(d, x.box))) : 0; });
      const boxDivide = () => { const n = boxShare.value; edit((x) => x.ds.forEach((d) => { d.q = perBox(d, x.box) / n * x.box; })); };
      const setQ = (i, v) => setD(i, "q", v > 0 && s.value.box > 0 ? v * s.value.box : v);
      const kinds = computed(() => (s.value.kind === "sheet" && s.value.ds.length > 3 ? groupsOf(s.value) : {}));
      const boxed = computed(() => s.value.ds.reduce((a, d) => a + perBox(d, s.value.box), 0));
      const named = (k) => { const step = k.mode === "two" ? 2 : 1; if (k.np > 1) k.pages.forEach((p, i) => { if (!(i % step) && (!p.name || p.name === k.name || p.auto)) { p.name = `${k.name} ${i / step + 1}`; p.auto = 1; } }); };
      const setMode = (k, mode) => { k.mode = mode; named(k); for (const p of k.pages) p.fed = null; useTable(); };
      const pickFiles = (e) => { const list = [...(e.target.files || [])]; e.target.value = ""; if (list.length) void takeFiles(list); };
      const dropFiles = (e) => { const list = [...(e.dataTransfer?.files || [])]; if (list.length) void takeFiles(list); };
      /* the designs that these files make: a front, and its back when there is one */
      const found = computed(() => {
        const F = lib.value, out = []; if (!F) return out;
        const book = s.value.kind === "book"; if (book) return FX.src.slice(-1).map((src) => ({ src, page: src.pages[0] }));
        for (const src of FX.src) {
          const p = src.pages;
          if (src.mode === "two") for (let i = 0; i < p.length; i += 2) out.push({ src, page: p[i], bsrc: src, bpage: p[i + 1] && !p[i + 1].blank ? p[i + 1] : null });
          else if (src.mode === "last") for (let i = 0; i < p.length - 1; i++) out.push({ src, page: p[i], bsrc: src, bpage: p.at(-1) });
          else for (const page of p) out.push({ src, page });
        }
        if (FX.back) return out.slice(0, 1);
        // "card back.pdf" is the back of "card front.pdf"; a back that belongs to no one is the back of all
        const single = (x) => x.src.np === 1, backs = out.filter((x) => single(x) && F.isBack(x.src.name)), fronts = out.filter((x) => !backs.includes(x));
        if (!backs.length || !fronts.length) return out;
        const used = new Set();
        for (const x of fronts) if (!x.bpage) { const b = backs.find((k) => F.pairName(k.src.name) === F.pairName(x.src.name) && F.pairName(k.src.name)) || (backs.length === 1 && (!F.pairName(backs[0].src.name) || fronts.length > 1 || fronts.length === 1) ? backs[0] : null); if (b) { x.bsrc = b.src; x.bpage = b.page; used.add(b); } }
        return [...fronts, ...backs.filter((b) => !used.has(b))];
      });
      const chosen = computed(() => found.value.filter((x) => x.page.on));
      const fileNote = (x) => { // what was found, in one or two short lines
        const p = x.page, b = s.value.bl ?? E.value?.bl, need = oneBleed(b) ?? 0, f = u.value.f, ar = u.value.ar, out = [], add = (t, c = "ok") => out.push({ t, c });
        if (p.how === "cut") add(`وُجد خط القص${p.cut.fold.length ? " وخط الطي" : ""} في الملف`);
        if (p.how === "guess") add(`يبدو أن حول القطعة ${f(p.box[0])} ${ar} زيادة قص. تأكد من المقاس`, "wt");
        if (!p.sure) add("لا مقاس في الصورة: حُسب على 300 نقطة. راجعه", "wt");
        if (!p.need) { if (p.how !== "cut" && need) add("لا لون يصل إلى حافة القص، فلا تلزم زيادة"); }
        else if (p.bl >= need - 0.05) { if (need || p.bl) add(`زيادة القص في الملف: ${f(p.bl)} ${ar}`); }
        else add(p.bl > 0 ? `زيادة القص في الملف ${f(p.bl)} من ${f(need)} ${ar}: يكمّلها النظام` : "بلا زيادة قص: يكمّلها النظام من حافة التصميم", "wt");
        const dpi = dpiOf(p, p.W, p.H), low = s.value.kind === "roll" ? 72 : 150; if (dpi && dpi < low) add(`الدقة ${dpi} نقطة: ضعيفة لهذا المقاس`, "bd");
        if (x.bpage && Math.abs(x.bpage.W - p.W) + Math.abs(x.bpage.H - p.H) > 1) add("مقاس الظهر يختلف عن الوجه", "wt");
        return out;
      };
      const dpiOf = (p, W, H) => (p.px ? Math.round(p.px / (((p.w ?? 0) * Math.max(W / (p.w - p.box[0] - p.box[2]), H / (p.l - p.box[1] - p.box[3]))) / 25.4)) : 0);
      const setIn = (x, b) => { const p = x.page; b = Math.max(0, Math.min(+b || 0, Math.min(p.w, p.l) / 2 - 1)); p.box = [b, b, b, b]; p.W = Math.round((p.w - 2 * b) * 100) / 100; p.H = Math.round((p.l - 2 * b) * 100) / 100; p.bl = b; p.how = "said"; if (x.src.mode === "one" && x.src.pages.length > 1) for (const o of x.src.pages) if (o !== p && Math.abs(o.w - p.w) + Math.abs(o.l - p.l) < 0.5) Object.assign(o, { box: [...p.box], W: p.W, H: p.H, bl: b, how: "said" }); if (x.bpage) Object.assign(x.bpage, { box: [...p.box], W: p.W, H: p.H, bl: b, how: "said" }); };
      const allQty = (v) => { FX.all = v; for (const x of found.value) x.page.q = v; };
      async function addFiles() {
        const F = lib.value, list = chosen.value, first = s.value.ds.every((d) => !d.file && !d.back), srcs = [...new Set(list.flatMap((x) => [x.src, x.bpage && x.bsrc]).filter(Boolean))], hash = new Map();
        try {
          for (const [i, src] of srcs.entries()) { FX.busy = srcs.length > 1 ? `يُحفظ الملف ${i + 1} من ${srcs.length}…` : "يُحفظ الملف…"; hash.set(src.id, (await F.send(src.raw)).h); }
          const face = (src, page) => F.faceOf(src, page, hash.get(src.id));
          edit((x) => {
            if (x.kind === "book") { const { src, page } = list[0], n = src.np; x.ds[0] = { ...x.ds[0], file: face(src, page) }; Object.assign(x.bk, { p: n, w: page.W, h: page.H }); return; }
            const own = FX.box > 0 && x.kind === "sheet" ? FX.box : 1;
            if (FX.back) { const { src, page } = list[0]; for (const [i, d] of x.ds.entries()) if (FX.at == null || i === FX.at) d.back = face(src, page); if (x.kind === "sheet") x.faces = 2; return; }
            const fresh = x.ds.every((d) => !d.file && !d.back);
            let at = FX.at ?? (x.ds.every((d) => !d.file) && x.ds.length === 1 ? 0 : -1);
            for (const { src, page, bsrc, bpage } of list) {
              const from = at >= 0 ? x.ds[at] : null, d = { n: (list.length === 1 && from?.n) || page.name, w: page.W, h: page.H, q: Math.min(1e6, (page.q || 1) * own), file: face(src, page), back: bpage ? face(bsrc, bpage) : from?.back || null, cut: page.cut || (from?.cut?.k === "file" ? from.cut : from?.cut) || null };
              if (from) { x.ds[at] = { ...from, ...d }; at = -1; } else if (x.ds.length < DESIGNS) x.ds.push(newDesign(d));
              if (bpage && x.kind === "sheet") x.faces = 2;
            }
            if (fresh && x.kind === "sheet") x.faces = list.some((k) => k.bpage) ? 2 : 1; // the files say how many faces
            if (list.length > 1) x.fixOn = 0;
            if (x.kind === "sheet") { x.box = own > 1 && x.ds.every((d) => d.q % own === 0) ? own : 0; if (x.box) x.ex = 1; }
            if (fresh && x.kind === "sheet") x.one = oneEdge(x) ? 1 : 0; // one edge colour everywhere: one cut between two pieces
            if (x.ds.length > 1 && x.blk?.on) x.blk = { ...x.blk, on: 0 };
          });
          if (first && given && title.value === given) rename(srcs[0].name.slice(0, 80));
          dlg.value = "";
        } catch (e) { if (!e.told) console.error(e); toast(e.told ? e.message : "لم تُحفظ الملفات.", "error"); } finally { FX.busy = ""; }
      }
      const pic = (f) => (pics.value, f && lib.value?.pictureOf(f.h, f.p)) || "";
      watch(() => (calculator ? [] : [...s.value.ds.flatMap((d) => [d.file, d.back]), ...(s.value.kind === "book" && s.value.ds[0]?.file ? Array.from({ length: Math.min(s.value.ds[0].file.np, 512) }, (_, i) => ({ ...s.value.ds[0].file, p: i + 1 })) : [])].filter(Boolean)), async (list) => {
        if (!list.length) return;
        lib.value ||= await files(); pics.value++; paint();
        void lib.value.showFaces(list, (e) => { if (e) toast(e.told ? e.message : "تعذّر عرض ملف التصميم.", "error"); pics.value++; paint(); });
      }, { immediate: true });
      const openCard = ref(0), manyDs = computed(() => s.value.ds.length > 3);
      const faceLine = (d) => { const f = d.file; if (!f) return ""; const need = oneBleed(d.bl ?? s.value.bl ?? E.value.bl) ?? 0; return f.fit === "mirror" && f.bl < need - 0.05 ? "زيادة القص يكمّلها النظام" : f.fit === "grow" ? "مُدّد الرسم ليغطي زيادة القص" : f.fit === "mirror" ? "زيادة القص من الملف" : ""; };
      const setFace = (i, k, v) => edit((x) => { x.ds[i] = { ...x.ds[i], [k]: v }; });
      const setFit = (i, fit) => edit((x) => { for (const k of ["file", "back"]) if (x.ds[i][k]) x.ds[i][k] = { ...x.ds[i][k], fit }; });
      const cutKind = (d) => d.cut?.k || "rect";
      const setCut = (i, cut, all) => edit((x) => { const w = x.ds[i]; x.ds.forEach((d, j) => { if (j === i || (all && Math.abs(d.w - w.w) < 0.01 && Math.abs(d.h - w.h) < 0.01)) d.cut = cut; }); });
      const pickCut = (i, k) => (k === "file" ? (openDie(i)) : setCut(i, k === "rect" ? null : { k, ...(k === "round" && { r: 3 }) }));
      const sameQty = (v) => edit((x) => x.ds.forEach((d) => { d.q = x.box > 0 ? v * x.box : v; }));
      /* cutting lines from a file of their own */
      const DX = reactive({ at: 0, die: null, busy: false, err: "", all: false });
      const openDie = (i) => { Object.assign(DX, { at: i, die: null, busy: false, err: "", all: false }); open("die"); };
      const pickDie = async (e) => { const file = e.target.files?.[0] || e.dataTransfer?.files?.[0]; if (e.target.files) e.target.value = ""; if (!file) return; DX.busy = true; DX.err = ""; DX.die = null; try { lib.value ||= await files(); DX.die = await lib.value.readDie(file); } catch (x) { if (!x.told) console.error(x); DX.err = x.told ? x.message : "تعذّرت قراءة هذا الملف."; } finally { DX.busy = false; } };
      const dieNow = computed(() => (DX.die ? lib.value.dieCut(DX.die) : null));
      const dieView = computed(() => { const g = DX.die?.groups; if (!g) return ""; const b = lib.value.bounds(g.flatMap((x) => x.paths)), pad = Math.max(b.w, b.h) * 0.04, d = (x) => x.paths.map((p) => p.map(([op, ...v]) => op + v.map((n) => n.toFixed(2)).join(" ")).join("")).join(""); return `<svg viewBox="${b.x - pad} ${b.y - pad} ${b.w + 2 * pad} ${b.h + 2 * pad}" width="100%" height="320" direction="ltr" role="img" aria-label="خطوط الملف">${g.map((x) => `<path d="${d(x)}" fill="none" stroke="${x.use === "cut" ? "#C2185B" : x.use === "fold" ? "#0B6B78" : "#C5CFDA"}" stroke-width="${x.use ? 1.8 : 1}" ${x.use === "fold" ? 'stroke-dasharray="6 4"' : ""} vector-effect="non-scaling-stroke"/>`).join("")}</svg>`; });
      const useDie = () => { const k = dieNow.value, i = DX.at, old = s.value.ds[i], all = DX.all; edit((x) => { x.ds.forEach((d, j) => { if (j === i || (all && Math.abs(d.w - old.w) < 0.01 && Math.abs(d.h - old.h) < 0.01)) Object.assign(d, { w: k.w, h: k.h, cut: k.cut }); }); }); dlg.value = ""; };

      /* ---- the finished files ---- */
      const OUT = reactive({ kind: "print", crop: true, note: true, press: true, type: "pdf", busy: "", err: "", done: "" });
      const lacks = computed(() => { const x = s.value, n = x.kind === "book" ? +!x.ds[0]?.file : x.ds.filter((d) => !d.file).length, two = R.value?.E && ["rv", "bas", "dp"].includes(R.value.E.flip) && x.kind === "sheet"; return { n, all: x.kind === "book" ? !!n : n === x.ds.length, back: two ? x.ds.filter((d) => d.file && !d.back).length : 0 }; });
      const flipText = computed(() => { const r = R.value; if (!r || r.err || !twoSided.value) return ""; const across = r.kind === "book" ? !r.book.turn : !r.E.side, long = across === (r.H >= r.W); return `عند الطباعة على الوجهين اقلب الورقة على ${long ? "ضلعها الطويل" : "ضلعها القصير"}.`; });
      const outView = computed(() => { if (dlg.value !== "out" || !R.value || R.value.err) return ""; void pics.value; const skin = lib.value?.skinOf(s.value, R.value, page.value); return draw(R.value, s.value, 500, 400, u.value, { ly: { bleed: OUT.kind !== "cut" }, sig: page.value, back: OUT.kind !== "cut" && backSide.value && twoSided.value, art: OUT.kind === "cut" ? null : skin }); });
      const openOut = async () => { OUT.err = OUT.done = OUT.busy = ""; menu.value = ""; open("out"); lib.value ||= await files(); };
      const saveAs = (blob, what, ext) => { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `${(title.value || s.value.ds[0]?.n || "مونتاج").replace(/[\\/:*?"<>|]+/g, " ").trim()} - ${what}.${ext}`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
      const mb = (b) => (b.size / 1048576 >= 1 ? grouped(b.size / 1048576, 1) + " ميغابايت" : grouped(Math.ceil(b.size / 1024)) + " كيلوبايت");
      async function makeOut() {
        OUT.err = OUT.done = ""; OUT.busy = "يُجهّز الملف…"; await nextTick();
        try {
          const P = await prints(), r = R.value, x = s.value, cutOnly = OUT.kind === "cut", blk = cutOnly && r.kind === "blk" && r.blk;
          let sheets = blk ? [P.blockSheet(x, r, 0)] : P.pressSheets(x, r).filter((k) => !cutOnly || !k.back);
          const tell = (a, b) => { if (b > 3) OUT.busy = `يُجهّز الملف ${a} من ${b}…`; };
          if (cutOnly && OUT.type !== "pdf") { const one = sheets.find((k) => k.no === page.value + 1) || sheets[0], blob = (OUT.type === "svg" ? P.makeSvg : P.makeDxf)(x, one); saveAs(blob, "قص" + (sheets.length > 1 ? ` - ورقة ${one.no}` : ""), OUT.type); OUT.done = `نزل ملف القص${sheets.length > 1 ? ` للورقة ${one.no} من ${sheets.length}. انتقل إلى ورقة أخرى لتنزيل ملفها` : ""}. الحجم ${mb(blob)}.`; return; }
          const { blob, pages, cutFeed } = await P.makePdf(x, sheets, { art: !cutOnly, frames: !cutOnly, crop: !cutOnly && OUT.crop, lines: OUT.kind !== "print", press: !cutOnly && OUT.press && r.E.off, note: !cutOnly && OUT.note ? (r.kind === "book" ? "Booklet" : "Montage") : "" }, tell);
          saveAs(blob, ({ print: "طباعة", cut: blk ? "قص بلوك" : "قص", both: "طباعة وقص" })[OUT.kind], "pdf");
          OUT.done = `نزل الملف: ${words(pages, "page")}، ${mb(blob)}.${cutFeed ? " السحب أطول من 5 م، فقُسم على صفحات بين الصفوف. اطبعها بالترتيب." : ""}`;
        } catch (e) { if (!e.told) console.error(e); OUT.err = e.told ? e.message : "تعذّر تجهيز الملف. راجع ملفات التصميم."; } finally { OUT.busy = ""; }
      }

      /* ---- the full editor: PrintFlow in a frame, for what this page does not do yet ---- */
      const frame = ref(null), full = shallowRef(null);
      const noFull = computed(() => E.value?.grip === "short" && ["bas", "dp"].includes(E.value.flip)); // it folds a sheet by its shape
      const fullReady = computed(() => !calculator && R.value?.m && !R.value.stale && !R.value.m.gone && !working.value && !(s.value.kind === "book" && E.value.tech !== "digital") && !noFull.value && (!R.value.err || (s.value.kind !== "book" && !R.value.m.virt)));
      function openFull() {
        const part = shownForm.value ? formJob(s.value, R.value, page.value) : null; // one of several sheets: its PDF only, the whole is not edited from here
        const x = part?.s || s.value, r = part?.R || R.value, m = r.m, job = r.err ? null : toJob(x, r);
        const src = STUDIO + "?" + new URLSearchParams({ ...(new URLSearchParams(version).get("v") && { v: new URLSearchParams(version).get("v") }), linked: "1" });
        menu.value = ""; error.value = "";
        full.value = { src, m, context: { job: { ...(job || {}), width_mm: +x.ds[0].w, height_mm: +x.ds[0].h, qty: +x.ds[0].q, gap_mm: E.value.gap }, tech: x.kind === "book" ? "digital" : E.value.tech,
          media: { ...m, ...(x.kind === "sheet" && !r.err && { width_mm: r.W, height_mm: r.H }), height_mm: (x.kind === "sheet" && !r.err ? r.H : m.height_mm) || 50000, available: undefined }, machine: { name: E.value.mc?.name || supplierName.value || "الماكينة المسجّلة", width_mm: Math.max(m.width_mm, E.value.mc?.width_mm || 0) }, target: "order", readOnly: viewOnly.value || !!part, saved: job, given: job && toGiven(x, r, job) } };
      }
      function held(job) { // the full editor knows margins only: say again which part of them is grippers and bar
        const e = E.value, g = job.state?.margins || {}, was = full.value.context.saved?.state;
        if (s.value.kind === "roll") { const { mg, ...own } = job.state?.raqmi || {}; return "mg" in (was?.raqmi || {}) && ["top", "bottom", "right", "left"].every((k) => (g[k] || 0) === (was.margins?.[k] || 0)) ? { ...own, mg: was.raqmi.mg } : own; }
        if (!e.off || (e.grip === "short" ? job.sheet_width > job.sheet_height : job.sheet_width < job.sheet_height)) return {};
        return { grip: e.grip, pn: e.grip === "short" ? Math.min(e.pn, g.bottom || 0) : job.state?.pinceMm ?? e.pn, bar: Math.min(e.bar, g.top || 0) };
      }
      const reply = (type, value) => frame.value?.contentWindow?.postMessage(JSON.parse(JSON.stringify({ type, ...value })), location.origin);
      function receive(event) {
        if (!full.value || event.origin !== location.origin || event.source !== frame.value?.contentWindow) return;
        const m = event.data;
        if (m?.type === "raqmi-studio-error") { full.value = null; toast("تعذّر فتح التعديل اليدوي.", "error"); }
        else if (m?.type === "raqmi-studio-ready") reply("raqmi-studio-job", { context: full.value.context });
        else if (m?.type === "raqmi-studio-close") full.value = null;
        else if (m?.type === "raqmi-studio-adopt" && m.job && !viewOnly.value && !R.value.forms) {
          const x = s.value, back = fromJob({ ...m.job, item_code: R.value.m.item_code, ...(!ownMaterial(x) && { loss: cleanLoss(x.kind, R.value.ls) }), execution: execution(), cover_code: x.bk.cover || null, state: { ...m.job.state, raqmi: { ...(x.kind !== "roll" && m.job.state?.raqmi), ...held(m.job), way: x.way, over: x.over } } }, D.value);
          past.value = [...past.value.slice(-49), x]; future.value = []; full.value = null; say(""); place(back, true); queue();
        }
      }

      /* ---- approval: the server recomputes everything, then the page shows its numbers ---- */
      const checked = shallowRef(null), useError = ref(""), goal = ref("order");
      let payload = null;
      const canDraft = computed(() => !!props.boot.can.order && !canAccept && !viewOnly.value), canOffer = computed(() => canDraft.value && !props.boot.worker), canUse = computed(() => canAccept || (stores && !viewOnly.value) || canDraft.value);
      function execution() {
        const x = s.value;
        return x.where === "in" ? { mode: "inside", tech: E.value.tech, press: x.mach } : { mode: "outside", tech: E.value.tech, source: x.src, supplier: x.sup, basis: x.b, rate: +x.r, ...(ownMaterial(x) && { media_width: R.value.m.width_mm, media_height: x.kind === "roll" ? Math.max(R.value.m.height_mm || 50000, R.value.H) : R.value.m.height_mm }) };
      }
      async function verify() {
        checked.value = null; useError.value = ""; busy.value = true;
        try {
          if (stores && !(await flush(!rec.value))) throw new Error("تعذّر حفظ المونتاج قبل الاعتماد. " + saveError.value);
          const x = s.value, r = R.value, saved = rec.value?.name || input.state?.raqmi?.saved;
          let out;
          if (calculator) {
            out = await call("calculate_montage", { data: JSON.stringify(toSimple(x, r)) });
            if (Math.abs(out.plan.length_mm - r.H) > 0.01) throw new Error("طول السحب في الخادم يختلف عن الرسم. راجع القياس ثم أعد المحاولة.");
          } else {
            const made = toJob(x, r), job = saved ? { ...made, state: { ...made.state, raqmi: { ...made.state?.raqmi, saved } } } : made;
            payload = JSON.stringify({ ...job, execution: execution(), cover_code: x.kind === "book" ? x.bk.cover || null : null });
            out = await call("calculate_montage", { data: payload, pricing: ctx?.pricing }, true);
            if (out.plan.stock?.length && Math.abs(out.plan.stock[0].need - r.use) > 0.0015) throw new Error("كمية الخامة في الخادم تختلف عن الرسم. حدّث الصفحة وأعد المونتاج.");
            if (job.kind === "roll" && Math.abs(out.plan.length_mm - job.sheet_height) > 0.006) throw new Error("استهلاك اللفّة لا يطابق الرسم. حدّث الصفحة وأعد المونتاج.");
          }
          checked.value = out;
        } catch (e) { useError.value = e.message; } finally { busy.value = false; }
      }
      const lineName = () => { const x = s.value, n = x.ds.length, own = title.value.trim(); return n > 1 && x.kind !== "book" ? (own && own !== (x.ds[0].n || "") && own !== "مونتاج جديد" ? own : "طباعة " + words(n, "design")) : ""; }; // not the name of the first design only
      async function finish() {
        const out = checked.value;
        if (!out) return;
        if (canAccept) { ctx.accept(out); emit("close"); return; }
        if (stores) {
          busy.value = true;
          try { rec.value = await call("approve_montage", { name: rec.value.name, data: payload, revision: rec.value.revision }, true); saving.value = "saved"; }
          catch (e) { useError.value = e.message; checked.value = null; return; } finally { busy.value = false; }
        }
        dlg.value = "";
        if (ctx) emit("close"); else toList();
        if (!canDraft.value || goal.value === "none") toast("اعتُمد المونتاج."); else draft(out.plan, goal.value === "offer", lineName());
      }
      const priceOf = (row) => checked.value?.plan.prices?.find((p) => p.item_code === row.item_code);

      /* ---- saving: on its own, a moment after the last change ---- */
      const stores = !calculator && !readOnly && !canAccept && target !== "sheet-preview";
      const view = ref(ctx ? "work" : "list"), rec = shallowRef(null), title = ref(ctx?.label || ""), saving = ref("new"), saveError = ref("");
      const pend = { state: false, title: false };
      let timer, running = null, half = false;
      const placeName = () => (s.value.where === "in" ? E.value.mc?.name || "" : supplierName.value || "مورد خارجي");
      const infoNow = () => { const r = drawn === s.value ? R.value : null; return JSON.stringify(toInfo(s.value, r, { place: placeName(), item: r && !r.err ? labelOf(r.m) : "" })); };
      function queue(what = "state") {
        if (!stores || viewOnly.value || view.value !== "work") return;
        pend[what] = true; clearTimeout(timer);
        if (saving.value !== "conflict") { saving.value = "wait"; timer = setTimeout(flush, s.value.hand || s.value.ds.some((d) => d.raw) ? 3000 : 1200); }
      }
      async function flush(force) {
        clearTimeout(timer);
        while (running) await running;
        if (force === true) pend.state = true;
        if (!pend.state && !pend.title) return saving.value !== "error";
        if (saving.value === "conflict") return false;
        running = write();
        try { return await running; } finally { running = null; }
      }
      async function write() {
        const content = pend.state, now = rec.value; pend.state = pend.title = false; saving.value = "saving"; if (content) half = working.value;
        try {
          const out = !content && now?.version ? await call("rename_montage", { name: now.name, title: title.value }, true)
            : await call("save_montage", { state: JSON.stringify(toSaved(s.value)), info: infoNow(), title: title.value, ...(now && { name: now.name, revision: now.revision }) }, true);
          rec.value = out; saveError.value = "";
          saving.value = pend.state || pend.title ? "wait" : "saved";
          return true;
        } catch (e) {
          pend.state = pend.state || content; pend.title = true; saveError.value = e.message;
          saving.value = e.type === "TimestampMismatchError" ? "conflict" : "error";
          return false;
        }
      }
      watch(working, (w) => { if (!w && rec.value && view.value === "work" && !viewOnly.value && half) { half = false; queue(); } }); // the figures of the list came after the save
      const saveText = computed(() => ({ new: "لم يُحفظ بعد", wait: "يُحفظ بعد لحظة…", saving: "يُحفظ الآن…", error: "لم يُحفظ آخر تعديل.", conflict: "عدّله شخص آخر." })[saving.value]
        || (rec.value?.dirty ? "معدّل بعد الاعتماد · محفوظ" : rec.value?.version ? `معتمد · رقم ${rec.value.version}` : "حُفظ تلقائيًا"));
      const rename = (v) => { v = v.trim(); if (!v || v === title.value) return; title.value = v; queue("title"); };
      /* leave: the last change is saved first, and nothing is lost in silence */
      async function toList() {
        for (let i = 0; i < 15 && pend.state && working.value && drawn !== s.value; i++) await new Promise((ok) => setTimeout(ok, 100)); // the first layout is usually a blink away
        if (stores && !viewOnly.value && (pend.state || pend.title) && !(await flush())) { dlg.value = "lost"; return; }
        leave();
      }
      function leave() {
        round++; dropPending(); clearTimeout(timer); clearTimeout(slowTimer); pend.state = pend.title = false; working.value = slow.value = refining.value = false; wide.value = false;
        const last = rec.value?.name; dlg.value = ""; menu.value = ""; view.value = "list"; rec.value = null; locked.value = false; if (last) sel.value = last; void find();
      }
      async function openSaved(name, then) {
        busy.value = true; menu.value = "";
        try {
          const out = await call("open_montage", { name });
          locked.value = out.linked; used.value = list.rows.find((x) => x.name === name)?.used || used.value; refresh();
          const x = fromSavedJob(out.content, D.value, out.way);
          pend.state = pend.title = false; rec.value = out; title.value = out.title; saving.value = "saved"; view.value = "work";
          if (x.where === "out") void loadSuppliers();
          begin(x); if (then) dlgAfter = then;
        } catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      }
      const used = ref(null);
      let dlgAfter = "";
      watch(working, (w) => { if (!w && dlgAfter) { const next = dlgAfter; dlgAfter = ""; if (stop.value) toast(stop.value + ".", "error"); else open(next); } });
      async function keepCopy() {
        busy.value = true;
        try {
          const name = rec.value.name, out = viewOnly.value ? await call("copy_montage", { name }, true) : await call("copy_montage", { name, state: JSON.stringify(toSaved(s.value)), info: infoNow(), title: title.value.replace(/ \(نسخة\)$/, "") + " (نسخة)" }, true);
          pend.state = pend.title = false; saving.value = "saved"; busy.value = false; await openSaved(out.name); toast("هذه نسخة مستقلة، وحُفظت كمسودة.");
        } catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      }

      /* ---- the list ---- */
      const list = reactive({ rows: [], counts: {}, found: 0, loading: true, error: "", missing: false }), tab = ref("all"), figure = ref("all"), q = ref(""), sel = ref(""), many = ref(20);
      let findNo = 0, typing;
      async function find() {
        const mine = ++findNo; list.loading = true;
        try {
          const out = await call("saved_montages", { kind: tab.value, figure: figure.value, q: q.value, waste: limit.value, limit: many.value });
          if (mine !== findNo) return;
          Object.assign(list, { rows: out.rows, counts: out.counts, found: out.found, missing: !!out.missing, error: "" });
          if (!list.rows.some((x) => x.name === sel.value)) sel.value = list.rows[0]?.name || "";
        } catch (e) { if (mine === findNo) list.error = e.message; } finally { if (mine === findNo) list.loading = false; }
      }
      const pickTab = (k) => { tab.value = k; many.value = 20; void find(); }, pickFigure = (k) => { figure.value = figure.value === k ? "all" : k; many.value = 20; void find(); };
      const search = (v) => { q.value = v; many.value = 20; clearTimeout(typing); typing = setTimeout(find, 250); };
      const showAll = () => { tab.value = figure.value = "all"; q.value = ""; many.value = 20; void find(); };
      const more = () => { many.value += 20; void find(); };
      const setListLimit = (v) => { setLimit(v); void find(); };
      const cur = computed(() => list.rows.find((x) => x.name === sel.value));
      const listFigures = computed(() => [["all", "", "montage", "كل المونتاجات"], ["draft", "f4", "edit", "تنتظر الاعتماد"], ["approved", "f2", "printer", "جاهزة للطباعة"], ["waste", "f3", "alert", `ضائع فوق ${limit.value}%`]].map(([k, c, i, t]) => ({ k, c, i, t, n: list.counts[k] })));
      const stateOf = (x) => (x.status !== "printed" && x.dirty ? ["معدّل بعد الاعتماد", "wt"] : x.delivered ? ["سُلّم", ""] : { draft: ["مسودة", "wt"], approved: ["معتمد", "ok"], printed: ["طُبع", ""] }[x.status]);
      const usedText = (x) => (!x ? "بلا طلب" : (x.type === "order" ? "طلب " : "عرض ") + iso(x.name.split("-").at(-1)) + (x.line ? ` · بند ${x.line}` : "") + (x.cancelled ? " (ملغى)" : ""));
      const usedLong = (x) => usedText(x) + (x?.customer ? " · " + auto(x.customer) : "");
      const sizeLine = (i) => (i.width ? (i.kind === "roll" ? inCm(i.width) : iso(u.value.f(i.width) + "×" + u.value.f(i.height) + " " + u.value.n)) + " · " : "");
      const outLine = (i) => (i.error || !i.width ? "—" : i.kind === "roll" ? `سحب ${grouped(i.length / 1000, 2)} م` : words(i.use + i.cov, "sheet"));
      const infoRows = (x) => {
        const i = x.info, out = [["الطباعة", [x.way, i.place].filter(Boolean).map(auto).join(" · ") || "—"]];
        if (i.error || !i.width) return [...out, ["الحالة", i.error || "لم يكتمل الحساب"]];
        // the row beside it already says the material, the sheets and the waste
        if (i.kind === "book") out.push(["الصفحات", words(i.pages, "page") + (i.blank ? ` · ${i.blank} بيضاء` : "")], ...(i.cov ? [["منها للغلاف", words(i.cov, "sheet")]] : []));
        else if (i.kind !== "roll") out.push(i.forms ? ["الأوراق المختلفة", grouped(i.forms)] : ["على كل ورقة", words(i.per, "copy")]);
        else if (i.blocks) out.push(["البلوكات", words(i.blocks, "block")]);
        return i.got === i.want ? out : [...out, ["القطع الناتجة", grouped(i.got)]];
      };
      async function act(method, args, done) {
        busy.value = true; menu.value = "";
        try { const out = await call(method, args, true); if (done) toast(done); return out || true; }
        catch (e) { toast(e.message, "error"); return null; } finally { busy.value = false; }
      }
      const printed = async (x, on) => { if (await act("mark_montage_printed", { name: x.name, printed: on ? 1 : 0 }, on ? "انتقل إلى «طُبع»." : "رجع إلى «جاهزة للطباعة».")) void find(); };
      const copy = async (x) => { const out = await act("copy_montage", { name: x.name }, "أُضيفت نسخة كمسودة."); if (out) { sel.value = out.name; showAll(); } };
      /* a montage tied to a document stays with it: another job starts from a copy */
      async function use(x) { if (!x.linked) return openSaved(x.name, "use"); const out = await act("copy_montage", { name: x.name, title: x.title }); if (out) await openSaved(out.name, "use"); }
      const drop = async () => { if (await act("delete_montage", { name: cur.value.name }, "حُذف المونتاج.")) { dlg.value = ""; void find(); } };
      const versions = shallowRef(null);
      async function showVersions(name) { menu.value = ""; versions.value = null; dlg.value = "vers"; try { versions.value = await call("montage_versions", { name }); } catch (e) { dlg.value = ""; toast(e.message, "error"); } }
      async function restore(v) {
        const now = versions.value;
        if (view.value === "work" && !(await flush())) { dlg.value = "lost"; return; }
        const at = view.value === "work" ? rec.value : now, out = await act("restore_montage_version", { name: now.name, version: v, revision: at.revision });
        if (out) { dlg.value = ""; await openSaved(now.name); toast(out.dirty ? `رجع محتوى الاعتماد رقم ${v}. اعتمده من جديد لاستعماله.` : "رجع المونتاج إلى آخر اعتماد."); }
      }

      /* ---- life ---- */
      async function load() {
        error.value = "";
        try {
          if (!ctx) void find();
          data.value = await call("montage_data"); refresh();
          if (input.execution?.mode === "outside") await loadSuppliers();
          if (ctx) place(fromContext(), true);
        } catch (e) { error.value = e.message; }
      }
      const outside = (e) => { if (menu.value && !e.target.closest?.(".pop-h")) menu.value = ""; };
      function key(e) {
        if (dlg.value || full.value || !D.value || !area.value?.offsetParent) return; // the page may be waiting behind another one
        const typing = e.target.closest?.("input,select,textarea");
        if (e.key === "Escape" && menu.value) menu.value = "";
        else if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
        else if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
        else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === "KeyF") wide.value = !wide.value;
      }
      const unsaved = (e) => { if (pend.state || pend.title || running) { void flush(); e.preventDefault(); } };
      let watcher;
      watch(area, (a) => { watcher?.disconnect(); if (a) { watcher = new ResizeObserver(() => paint()); watcher.observe(a); } });
      onMounted(() => { addEventListener("message", receive); document.addEventListener("click", outside); document.addEventListener("keydown", key); addEventListener("beforeunload", unsaved); void load(); });
      onBeforeUnmount(() => { if (stores && (pend.state || pend.title)) void flush(); clearTimeout(timer); clearTimeout(typing); removeEventListener("beforeunload", unsaved); round++; removeEventListener("message", receive); document.removeEventListener("click", outside); document.removeEventListener("keydown", key); watcher?.disconnect(); clearTimeout(slowTimer); clearTimeout(noteTimer); closeEngine(); });

      return { ctx, calculator, readOnly, viewOnly, canAccept, manager, canVendor, data, D, error, busy, suppliers, unit, u, setUnit, cost, s, R, E, working, slow, refining, enoughNow, hints, fit, nearest, near10, setNear, note, past, future, edit, set, setD, setB, undo, redo,
        ways, wayIcon, pickWay, machines, pickMachine, groups, pickGroup, covers, savedRate, pickSupplier, pickWhere, rate, blocks, setBlk, blockMiss, MARK_GAP, iso, addDesign, dropDesign, sizes, pageSize, pickPage, setEdge, linkEdges, edgeAuto, sideRest, startCount, custom, allAuto,
        limit, setLimit, checks, stop, figures, sizeText, labelOf, stockName, baseName, summary, area, svg, zoom, page, backSide, band, wide, layers, menu, twoSided, bands, sheets, shownForm, setZoom, wheel, mini, altName, wayName, pair, dlg, pro, opened, open, close, applyFix,
        cmpAll, cmpRows, comparing, startCompare, cmpTop, cmpLow, inUse, pickSize, form, machineRows, edgeNames, newMachine, editMachine, setKind, useModel, saveMachine, machineAct, removing, rows, addRow, dropRow, jobWay, saveList, keepJob, keep,
        startJob, startFree, frame, full, fullReady, noFull, openFull, checked, useError, goal, canDraft, canOffer, verify, finish, priceOf, load, undoNote: () => { undo(); note.value = ""; },
        stores, view, rec, title, rename, saving, saveText, saveError, flush, toList, leave, openSaved, keepCopy, used, canUse, locked, list, tab, figure, q, sel, many, cur, pickTab, pickFigure, search, showAll, more, setListLimit, listFigures, stateOf, usedText, usedLong, sizeLine, outLine, infoRows,
        printed, copy, use, drop, versions, showVersions, restore, openUsed, drawLook,
        hasLoss, setLoss, lossRows, lossText, lossLine, lossExample, askLoss, costRows, costMiss, machineLoss, plateItems,
        TECH, BASIS, MODELS, LAYERS, FAMILY, colorOf, words, grouped, money, num, date, ownMaterial, drawnAll, machineEdges, machinePince, machineGrip, blk1, blkNo, blkZoom, blkPick, blkRows, exporting, exportError, exportNote, signPos, exportBlock, FX, openFiles, pickFiles, dropFiles, setMode, found, chosen, fileNote, setIn, allQty, addFiles, pic, openCard, manyDs, faceLine, setFace, setFit, cutKind, setCut, pickCut, sameQty, kinds, perBox, setBox, boxShare, boxDivide, setQ, boxed, share, divide, inBox, sameSize, DX, pickDie, openDie, dieNow, dieView, useDie, OUT, lacks, flipText, outView, openOut, makeOut, needBleed, DESIGNS, LIST: ",.csv,.txt", ART: ".pdf,.ai,.svg,.png,.jpg,.jpeg,.tif,.tiff,.cdr,.psd,.eps", DIE: ".pdf,.ai,.svg,.dxf", lib, openBlock, MARK_LINE, grain, EDGE_NAME, setGrip, kindName, oneBleed, supplierName };
    },
    template: `
<section class="money-page prices-page stp jv mg" aria-label="المونتاج الذكي">
  <header class="fm-band">
    <Ic n="montage" :s="21"/><div class="fm-title"><h1 v-if="view === 'list'"><button type="button" title="عرض الكل وإلغاء التصفية" @click="showAll">المونتاج الذكي</button></h1><h1 v-else data-montage-heading tabindex="-1">المونتاج الذكي</h1><small v-if="ctx && ctx.label" :title="ctx.label">{{ ctx.label }}</small><small v-else-if="view === 'work' && locked && used" :title="usedLong(used)">{{ usedText(used) }}</small><button type="button" class="cl-btn icon ghost ctx-help" title="شرح هذه الصفحة" aria-label="شرح هذه الصفحة" @click="open('help')">؟</button></div>
    <div class="fm-figs" role="group" aria-label="أرقام المونتاج"><template v-if="view === 'list'"><button v-for="f in listFigures" :key="f.k" type="button" class="fig" :class="f.c" :aria-pressed="figure === f.k && f.k !== 'all'" @click="f.k === 'all' ? showAll() : pickFigure(f.k)"><Ic :n="f.i" :s="22"/><span><small>{{ f.t }}</small><b>{{ f.n ?? '—' }}</b></span></button></template><template v-else-if="D"><button v-for="f in figures" :key="f.t" type="button" class="fig" :class="[f.c, {off: !f.go}]" :tabindex="f.go ? null : -1" :title="f.go ? 'قارن المقاسات' : null" @click="f.go && open(f.go)"><Ic :n="f.i" :s="22"/><span><small>{{ f.t }}</small><b>{{ f.v }}</b></span></button></template></div>
    <div class="btn-row fm-acts">
      <button v-if="view === 'list'" type="button" class="fm-new" :disabled="!D || busy" @click="open('new')"><Ic n="plus" :s="16"/>مونتاج جديد</button>
      <button v-else-if="canUse" type="button" class="fm-new" :disabled="!D || !!stop" :title="stop || null" @click="open('use')">{{ calculator ? 'إضافة إلى الحاسبة' : canAccept ? 'اعتماد والعودة للبند' : 'اعتماد المونتاج' }}</button>
      <div v-if="D && (!viewOnly || (view === 'work' && !calculator))" class="pop-h"><button type="button" class="fm-ghost fm-more" aria-label="إجراءات أخرى" title="إجراءات أخرى" :aria-expanded="menu === 'more'" @click="menu = menu === 'more' ? '' : 'more'"><Ic n="more"/></button>
        <div v-if="menu === 'more'" class="pop"><template v-if="view === 'work' && !calculator"><button type="button" :disabled="!fullReady" :title="noFull ? 'التعديل اليدوي لا يعرف قلب ورقة تُمسك من ضلعها القصير' : fullReady ? null : 'اختر الخامة أولًا'" @click="menu = ''; openFull()">{{ shownForm ? 'تنزيل PDF للورقة ' + (page + 1) : viewOnly ? 'تنزيل PDF' : 'تعديل يدوي وتنزيل PDF' }}</button><hr v-if="!viewOnly"></template><template v-if="view === 'work' && stores && !viewOnly"><button type="button" :disabled="busy || !rec" @click="menu = ''; keepCopy()">نسخ لعمل مشابه</button><button type="button" :disabled="!rec || !rec.version" @click="showVersions(rec.name)">نسخ الاعتماد</button><hr></template><template v-if="manager && !calculator && !viewOnly"><template v-if="view === 'work'"><button type="button" :disabled="!R || !!R.err" @click="keep = title || s.ds[0].n || ''; open('keep')">حفظ في الأعمال الجاهزة</button><hr></template><button type="button" @click="open('jobs')">الأعمال الجاهزة</button><button type="button" @click="open('meth')">طرق الطباعة</button></template><template v-if="!viewOnly"><button type="button" @click="open('mach')">الماكينات</button><hr><button type="button" @click="open('help')">الشرح والاختصارات</button></template></div></div>
    </div>
  </header>
  <p v-if="view === 'work' && !D && !error" role="status" class="ld">جارٍ تحميل الماكينات والخامات…</p>
  <p v-if="error" role="alert" class="alert error">{{ error }} <button v-if="!D" type="button" class="b" @click="load">إعادة المحاولة</button></p>
  <template v-if="view === 'list'">
  <div class="fm-bar">
    <nav class="fm-tabs" aria-label="نوع المونتاج"><button v-for="(t, k) in {all: 'الكل', ...FAMILY}" :key="k" type="button" :aria-pressed="tab === k" @click="pickTab(k)">{{ t }}</button></nav><span class="gr"></span>
    <label class="pl-limit">نبّهني إن زاد الضائع عن <input class="input" type="number" min="1" max="100" :value="limit" dir="ltr" aria-label="حد الضائع بالمئة" @change="setListLimit($event.target.value)"> %</label>
    <label class="fm-search"><Ic n="search" :s="16"/><input type="search" :value="q" placeholder="ابحث باسم أو زبون أو خامة" aria-label="بحث في المونتاجات" @input="search($event.target.value)"></label>
  </div>
  <p v-if="list.error" role="alert" class="alert error">{{ list.error }} <button type="button" class="b" @click="showAll">إعادة المحاولة</button></p>
  <p v-else-if="list.missing" role="alert" class="alert warn">الحفظ يحتاج تحديث الموقع مرة واحدة (migrate). بعده تظهر القائمة هنا.</p>
  <div v-else class="ls">
    <section class="pl-card" aria-label="المونتاجات المحفوظة" :aria-busy="list.loading"><table class="pl-t"><thead><tr><th class="w1"><span class="sr-only">الرسم</span></th><th>المونتاج</th><th class="w2">الخامة</th><th class="w3">الكمية</th><th class="w4">الضائع</th><th class="w5">الحالة</th></tr></thead><tbody>
      <tr v-for="x in list.rows" :key="x.name" class="r" :class="{on: x.name === sel}" @click="sel = x.name" @dblclick="D && openSaved(x.name)"><td><div class="th" v-html="drawLook(x.info.look, 52, 48)"></div></td>
        <td><button type="button" class="pl-nm" :aria-pressed="x.name === sel" :title="x.title"><bdi>{{ x.title }}</bdi></button><small :title="usedLong(x.used)">{{ usedLong(x.used) }}</small></td>
        <td><span class="el"><bdi>{{ baseName(x.info.item || '') || '—' }}</bdi></span><small>{{ sizeLine(x.info) }}{{ x.way }}</small></td>
        <td>{{ words(x.info.want || 0, x.kind === 'book' ? 'book' : 'piece') }}<small>{{ outLine(x.info) }}</small></td>
        <td><template v-if="x.info.error || !x.info.width">—</template><template v-else><span class="n" :class="{bd: x.waste > limit}">{{ x.waste.toFixed(1) }}%</span><small v-if="x.waste > limit" class="bd">مرتفع</small></template></td>
        <td><span class="wr" :class="stateOf(x)[1]">{{ stateOf(x)[0] }}</span></td></tr>
      <tr v-if="!list.rows.length"><td colspan="6" class="none"><template v-if="list.loading">جارٍ التحميل…</template><template v-else-if="list.counts.all">لا مونتاج بهذه التصفية. <button type="button" class="l" @click="showAll">عرض الكل</button></template><template v-else>لا مونتاج محفوظ بعد. اضغط «مونتاج جديد»، أو اعتمد مونتاجًا من بند طلب فيظهر هنا.</template></td></tr>
      </tbody></table><button v-if="list.found > list.rows.length" type="button" class="b mo" :disabled="list.loading" @click="more">عرض المزيد ({{ list.found - list.rows.length }})</button></section>
    <aside v-if="cur" class="pl-card" aria-label="المونتاج المحدد"><div class="dt">
      <div><h2>{{ cur.title }}</h2><p class="nt"><button v-if="cur.used && (cur.used.type === 'order' || canOffer)" type="button" class="l" @click="openUsed(cur.used)">{{ usedLong(cur.used) }}</button><template v-else>{{ usedLong(cur.used) }}</template></p><p class="nt"><bdi>{{ cur.by }}</bdi> · {{ date(cur.at) }}{{ cur.version ? ' · الاعتماد رقم ' + cur.version : '' }}</p></div>
      <div class="pv" v-html="drawLook(cur.info.look, 330, 204)"></div>
      <dl class="kv"><div v-for="[a, b] in infoRows(cur)" :key="a"><dt>{{ a }}</dt><dd>{{ b }}</dd></div></dl>
      <div class="row"><button type="button" class="b p gr" :disabled="!D || busy" @click="openSaved(cur.name)">فتح المونتاج</button>
        <button v-if="cur.status === 'approved' && !cur.dirty" type="button" class="b" :disabled="busy" @click="printed(cur, true)">طُبع</button><button v-else type="button" class="b" :disabled="!D || busy" @click="use(cur)">{{ cur.status === 'printed' ? 'استعمال من جديد' : 'اعتماد' }}</button>
        <div class="pop-h"><button type="button" class="b i" aria-label="إجراءات أخرى" title="إجراءات أخرى" :aria-expanded="menu === 'row'" @click="menu = menu === 'row' ? '' : 'row'"><Ic n="more"/></button><div v-if="menu === 'row'" class="pop">
          <button v-if="cur.status === 'approved' && !cur.dirty" type="button" :disabled="!D" @click="use(cur)">{{ cur.linked ? 'استعمال في عمل آخر' : 'استعمال في طلب أو عرض' }}</button><button v-if="cur.used && (cur.used.type === 'order' || canOffer)" type="button" @click="openUsed(cur.used)">{{ cur.used.type === 'order' ? 'فتح الطلب' : 'فتح العرض' }}</button><button type="button" @click="copy(cur)">نسخ لعمل مشابه</button><button type="button" :disabled="!cur.version" @click="showVersions(cur.name)">نسخ الاعتماد</button><button v-if="cur.status === 'printed' && !cur.delivered" type="button" @click="printed(cur, false)">إلغاء «طُبع»</button><hr><button type="button" class="red" :disabled="!cur.can_delete" :title="cur.can_delete ? null : cur.linked ? 'مستعمل في مستند' : 'يحذفه من أنشأه أو المدير'" @click="menu = ''; dlg = 'del'">حذف</button></div></div></div>
    </div></aside>
  </div>
  </template>
  <template v-else-if="D">
  <div class="fm-bar">
    <button v-if="ctx" type="button" class="b" @click="$emit('close')"><Ic n="prev" :s="16"/>{{ canAccept ? 'العودة دون اعتماد' : ctx.back || 'رجوع' }}</button>
    <button v-else type="button" class="b" @click="toList"><Ic n="prev" :s="16"/>كل المونتاجات</button>
    <template v-if="stores && !viewOnly"><input class="in mn" dir="auto" :value="title" maxlength="140" placeholder="اسم المونتاج" aria-label="اسم المونتاج" @change="rename($event.target.value); $event.target.value = title"><span class="nt sv" role="status"><span :class="{wt: ['error','conflict'].includes(saving) || (rec && rec.dirty && saving === 'saved')}" :title="saveError || null">{{ saveText }}</span> <button v-if="saving === 'error'" type="button" class="l" @click="flush(true)">أعد الحفظ</button><button v-if="saving === 'conflict'" type="button" class="l" @click="dlg = 'clash'">ماذا أفعل؟</button></span></template>
    <template v-if="locked && rec"><span class="nt sv">{{ used ? 'مستعمل في ' + usedText(used) + '. يُعدَّل من بنده.' : 'مستعمل في مستند. يُعدَّل من بنده.' }}</span><button v-if="used && (used.type === 'order' || canOffer)" type="button" class="b" @click="openUsed(used)">{{ used.type === 'order' ? 'فتح الطلب' : 'فتح العرض' }}</button><button type="button" class="b" :disabled="busy" @click="keepCopy">نسخ لعمل مشابه</button></template>
    <span class="nt gr" role="status"><template v-if="slow">جارٍ الحساب…</template><template v-else-if="refining">يبحث النظام عن ترتيب أوفر… <button type="button" class="l" @click="enoughNow">يكفي هذا</button></template><template v-else-if="note">{{ note }} <button v-if="past.length" type="button" class="l" @click="undoNote">تراجع</button></template></span>
    <button v-if="!calculator && R && !R.err" type="button" class="b" @click="openOut"><Ic n="file" :s="16"/>تصدير وطباعة</button>
    <template v-if="!viewOnly"><button type="button" class="b i" :disabled="!past.length" title="تراجع (Ctrl+Z)" aria-label="تراجع" @click="undo"><Ic n="undo" :s="16"/></button><button type="button" class="b i" :disabled="!future.length" title="إعادة (Ctrl+Y)" aria-label="إعادة" @click="redo"><Ic n="redo" :s="16"/></button></template>
    <Seg :value="unit" :of="[['mm','مم'],['cm','سم'],['m','م']]" label="وحدة القياس" @set="setUnit"/>
  </div>
  <div class="wk" :class="{wd: wide, ro: viewOnly}">
    <div v-if="!viewOnly" class="sc">
      <section class="pn"><h3><b>1</b>ماذا تطبع؟</h3>
        <template v-if="s.kind === 'book'">
          <div class="g2"><label class="f">عدد الصفحات<Num :value="s.bk.p" whole max="512" label="عدد الصفحات" @set="setB('p', $event)"/></label><label class="f">عدد النسخ<Num :value="s.bk.q" whole label="عدد النسخ" @set="setB('q', $event)"/></label></div>
          <p v-if="R && R.blank" class="nt wt">تُضاف {{ words(R.blank, 'page') }} بيضاء: العدد يجب أن يقبل القسمة على 4.</p>
          <div class="f">مقاس الصفحة المغلقة<Seg :value="pageSize" :of="[['A4','A4'],['A5','A5'],['A6','A6'],['x','آخر']]" label="مقاس الصفحة" @set="pickPage"/></div>
          <div class="g2"><label class="f">العرض ({{ u.ar }})<Num :value="s.bk.w" :unit="u" label="عرض الصفحة" @set="setB('w', $event)"/></label><label class="f">الطول ({{ u.ar }})<Num :value="s.bk.h" :unit="u" label="طول الصفحة" @set="setB('h', $event)"/></label></div>
          <button v-if="!viewOnly" type="button" class="b w up" @click="openFiles()"><Ic n="upload" :s="18"/>{{ s.ds[0].file ? 'تغيير ملف الكتيّب' : 'أرفق ملف الكتيّب PDF' }}</button>
          <div v-if="s.ds[0].file" class="art1"><span class="pcs"><img v-if="pic(s.ds[0].file)" :src="pic(s.ds[0].file)" alt="الصفحة الأولى"><i v-else></i></span><span class="gr"><bdi>{{ s.ds[0].file.n }}</bdi><small>{{ words(s.ds[0].file.np, 'page') }}</small></span><button v-if="!viewOnly" type="button" class="l red" @click="setFace(0, 'file', null)">إزالة</button></div>
          <div class="f">يُفتح من<Seg :value="s.bk.side" :of="[['right','اليمين (عربي)'],['left','اليسار (فرنسي)']]" label="جهة الفتح" @set="setB('side', $event)"/></div>
        </template>
        <template v-else>
          <button v-if="!calculator && !viewOnly" type="button" class="b w up" @click="openFiles()"><Ic n="upload" :s="18"/>أرفق ملفات التصميم</button>
          <div v-if="manyDs" class="dsn"><span class="gr">{{ words(s.ds.length, 'design') }}</span><label>{{ s.box > 0 ? 'عدد واحد للكل' : 'كمية واحدة للكل' }}<Num :value="s.ds.every(d => d.q === s.ds[0].q) ? perBox(s.ds[0], s.box) : null" whole max="1000000" label="كمية واحدة لكل التصاميم" @set="sameQty"/></label></div>
          <div v-if="s.kind === 'sheet' && s.ds.length > 1 && !calculator" class="bx"><label class="row"><span class="gr">عدد العلب<small v-if="s.box > 0">في كل علبة {{ words(boxed, 'card') }}</small></span><Num :value="s.box || null" whole max="1000000" label="عدد العلب" @set="setBox"/></label>
            <p v-if="boxShare > 1" class="nt">كل الأعداد تقبل القسمة على {{ boxShare }}. إن كُتبت لـ{{ words(boxShare, 'box') }} <button type="button" class="l" @click="boxDivide">اقسمها</button></p>
            <label v-if="sameSize(s)" class="cb"><input type="checkbox" :checked="!!s.ex" @change="set('ex', $event.target.checked ? 1 : 0)">بلا زائد ولا ناقص</label>
            <div v-if="sameSize(s) && (kinds.colours || kinds.shapes)" class="f">اجمع البطاقات بعد القص حسب<Seg :value="s.grp" :of="[['', 'اللون', kinds.colours ? '' : 'لم يُعرف لون التصاميم'], ['shape', 'الشكل', kinds.shapes ? '' : 'سمّ التصاميم بأسماء تختلف في اللون فقط'], ['list', 'القائمة']]" label="ترتيب البطاقات على الورقة" @set="set('grp', $event)"/></div></div>
          <label v-if="s.kind === 'sheet' && !calculator && !s.fixOn && (s.one || s.ds.length > 1)" class="cb" title="القطع متلاصقة، وخط قص واحد يفصل بين كل قطعتين"><input type="checkbox" :checked="!!s.one" @change="set('one', $event.target.checked ? 1 : 0)">قصّة واحدة بين كل قطعتين</label>
          <div :class="{dsl: manyDs}">
          <template v-for="(d, i) in s.ds" :key="d.id">
          <div v-if="manyDs" class="dsr" :class="{on: openCard === i}"><button type="button" :aria-expanded="openCard === i" :title="d.n" @click="openCard = openCard === i ? -1 : i"><img v-if="pic(d.file)" :src="pic(d.file)" alt=""><span v-else class="dot" :style="{background: colorOf(i)}"></span><span><b><bdi>{{ d.n || 'تصميم ' + (i + 1) }}</bdi></b><small>{{ iso(u.f(d.w) + '×' + u.f(d.h)) }}</small></span></button><Num :value="perBox(d, s.box)" whole max="1000000" :label="(s.box > 0 ? 'في العلبة من ' : 'كمية ') + (d.n || 'تصميم ' + (i + 1))" :title="s.box > 0 ? 'في العلبة الواحدة' : 'الكمية'" @set="setQ(i, $event)"/></div>
          <div v-if="!manyDs || openCard === i" class="ds">
            <header v-if="!calculator"><span class="dot" :style="{background: colorOf(i)}"></span><input class="nmi" :value="d.n" :placeholder="s.ds.length > 1 ? 'تصميم ' + (i + 1) : 'اسم العمل (اختياري)'" aria-label="اسم التصميم" maxlength="80" dir="auto" @change="setD(i, 'n', $event.target.value.trim())"><button v-if="s.ds.length > 1" type="button" class="l red" @click="dropDesign(i)">حذف</button>
              <div v-else-if="sizes.length" class="pop-h"><button type="button" class="l" :aria-expanded="menu === 'size'" @click="menu = menu === 'size' ? '' : 'size'">مقاس جاهز ▾</button><div v-if="menu === 'size'" class="pop"><button v-for="j in sizes" :key="j.name" type="button" @click="menu = ''; edit(x => { x.ds[i].w = +j.width; x.ds[i].h = +j.height; })"><span>{{ j.name }}</span><kbd>{{ u.f(j.width) }}×{{ u.f(j.height) }}</kbd></button></div></div></header>
            <div class="g3"><label class="f">العرض ({{ u.ar }})<Num :value="d.w" :unit="u" label="عرض القطعة" @set="setD(i, 'w', $event)"/></label><label class="f">الطول ({{ u.ar }})<Num :value="d.h" :unit="u" label="طول القطعة" @set="setD(i, 'h', $event)"/></label><label class="f">{{ s.box > 0 ? 'في العلبة' : 'الكمية' }}<Num :value="perBox(d, s.box)" whole max="1000000" label="الكمية" @set="setQ(i, $event)"/></label></div>

            <template v-if="!calculator"><div v-if="d.file || d.back" class="art1"><span class="pcs"><img v-if="pic(d.file)" :src="pic(d.file)" alt="الوجه"><i v-else></i><img v-if="d.back && pic(d.back)" :src="pic(d.back)" alt="الظهر"></span><span class="gr"><bdi>{{ d.file ? d.file.n : 'بلا ملف للوجه' }}</bdi><small v-if="faceLine(d)">{{ faceLine(d) }}</small></span>
              <div v-if="!viewOnly" class="pop-h"><button type="button" class="b i" :aria-expanded="menu === 'f' + i" aria-label="ملف التصميم" title="ملف التصميم" @click="menu = menu === 'f' + i ? '' : 'f' + i"><Ic n="more" :s="16"/></button><div v-if="menu === 'f' + i" class="pop"><button type="button" @click="openFiles(i)">تغيير الملف</button><button v-if="s.kind === 'sheet'" type="button" @click="openFiles(i, true)">{{ d.back ? 'تغيير ملف الظهر' : 'ملف الظهر' }}</button><button v-if="s.kind === 'sheet' && s.ds.length > 1" type="button" @click="openFiles(null, true)">ظهر واحد لكل التصاميم</button><button v-if="d.back" type="button" @click="setFace(i, 'back', null)">إزالة الظهر</button><hr><button v-if="d.file && d.file.fit !== 'mirror'" type="button" @click="setFit(i, 'mirror')">أكمل زيادة القص من الحافة</button><button v-if="d.file && d.file.fit !== 'grow'" type="button" @click="setFit(i, 'grow')">مدّد الرسم ليغطي الزيادة</button><button v-if="d.file && d.file.fit !== 'real'" type="button" @click="setFit(i, 'real')">اتركه كما هو</button><hr><button type="button" class="red" @click="setFace(i, 'file', null)">إزالة الملف</button></div></div></div>
            <div class="g2"><label class="f">شكل القص<select class="in" :value="cutKind(d)" @change="pickCut(i, $event.target.value); $event.target.value = cutKind(d)"><option value="rect">مستطيل</option><option value="round">زوايا دائرية</option><option value="ellipse">دائري</option><option value="file">{{ d.cut && d.cut.k === 'file' ? 'من ملف' : 'من ملف…' }}</option></select></label><label v-if="cutKind(d) === 'round'" class="f">نصف قطر الزاوية ({{ u.ar }})<Num :value="d.cut.r" :unit="u" label="نصف قطر الزاوية" @set="setCut(i, {k: 'round', r: $event})"/></label><div v-else-if="cutKind(d) === 'file'" class="f"><bdi class="ell">{{ d.cut.n || 'خط القص' }}</bdi><button type="button" class="b" @click="openDie(i)">تغيير الملف</button></div></div>
            <button v-if="d.cut && s.ds.length > 1" type="button" class="l" @click="setCut(i, d.cut, true)">نفس الشكل لكل التصاميم بهذا المقاس</button></template>
          </div>
          </template></div>
          <p v-if="canAccept && !calculator" class="nt">{{ s.kind !== 'book' && s.ds.length > 1 ? 'مجموع كميات التصاميم يُكتب في البند عند الاعتماد، وتحته كمية كل تصميم.' : 'المقاس والكمية يُكتبان في البند عند الاعتماد.' }}</p>
          <button v-if="!calculator && s.ds.length < DESIGNS" type="button" class="b w" @click="addDesign"><Ic n="plus" :s="16"/>تصميم آخر{{ s.kind === 'roll' ? ' على نفس اللفّة' : '' }}</button>
        </template>
      </section>
      <section class="pn"><h3><b>2</b>كيف تُطبع؟</h3>
        <select v-if="ways.length > 6" class="in" aria-label="طريقة الطباعة" :value="s.way" @change="pickWay(ways.find(w => w.name === $event.target.value))"><option v-for="w in ways" :key="w.name" :value="w.name">{{ w.name }}</option></select>
        <div v-else-if="ways.length > 1" class="g2"><button v-for="w in ways" :key="w.name" type="button" class="op" :aria-pressed="w.name === s.way" @click="pickWay(w)"><Ic :n="wayIcon(w)" :s="16"/><span>{{ w.name }}</span></button></div>
        <template v-if="!calculator"><div :class="{g2: s.kind === 'sheet'}"><Seg v-if="s.kind === 'sheet'" :value="s.faces" :of="[[1,'وجه'],[2,'وجهان']]" label="الوجوه" @set="set('faces', +$event)"/><Seg :value="s.where" :of="[['in', s.kind === 'sheet' ? 'ورشتنا' : 'في ورشتنا'],['out', s.kind === 'sheet' ? 'مورد' : 'عند مورد', canVendor || s.where === 'out' ? '' : 'التنفيذ عند مورد يسجّله المسؤول']]" label="من ينفّذ" @set="pickWhere"/></div></template>
        <div v-if="s.where === 'in'" class="f"><span class="lbt">الماكينة<button type="button" class="l" @click="open('mach')">{{ manager ? 'تعديل' : 'التفاصيل' }}</button></span><select class="in" aria-label="الماكينة" :value="s.mach" @change="pickMachine($event.target.value)"><option v-if="!machines.length" value="">لا ماكينة مسجّلة</option><option v-for="p in machines" :key="p.id" :value="p.id">{{ p.name }} · {{ TECH[p.kind] }}</option></select></div>
        <template v-else>
          <label class="f">المورد<select class="in" :value="s.sup" :disabled="!canVendor" @change="pickSupplier($event.target.value)"><option value="">اختر المورد</option><option v-for="x in suppliers" :key="x.name" :value="x.name">{{ x.supplier_name }}</option></select></label>
          <template v-if="canVendor"><div class="g2"><label class="f">سعره حسب<select class="in" :value="s.b" @change="set('b', $event.target.value)"><option v-for="(t, k) in BASIS" v-show="k !== 'sheet' || s.kind !== 'roll'" :key="k" :value="k" :disabled="k === 'sheet' && s.kind === 'roll'">{{ t }}</option></select></label><label class="f">السعر (دج)<Num :value="s.r" label="سعر المورد" @set="set('r', $event)"/></label></div>
          <div v-if="s.r > 0 && s.sup && manager" class="row lks"><span class="nt gr">{{ savedRate && +savedRate.rate === +s.r ? 'سعر محفوظ لهذا المورد' : 'السعر غير محفوظ' }}</span><button v-if="savedRate && +savedRate.rate === +s.r" type="button" class="l red" :disabled="busy" @click="rate('delete')">حذف المحفوظ</button><button v-else type="button" class="l" :disabled="busy" @click="rate('save')">{{ savedRate ? 'تحديث المحفوظ' : 'حفظ للمورد' }}</button></div></template>
        </template>
      </section>
      <section class="pn"><h3><b>3</b>على أي خامة؟</h3>
        <Seg v-if="s.where === 'out'" :value="s.src" :of="[['supplier','خامة المورد'],['stock','من مخزوننا']]" label="مصدر الخامة" @set="set('src', $event)"/>
        <template v-if="ownMaterial(s)"><div class="g2"><label class="f">{{ s.kind === 'roll' ? 'عرض اللفّة' : 'عرض الورقة' }} ({{ u.ar }})<Num :value="s.sm[0]" :unit="u" label="عرض الخامة" @set="edit(x => { x.sm[0] = $event; })"/></label><label v-if="s.kind !== 'roll'" class="f">طول الورقة ({{ u.ar }})<Num :value="s.sm[1]" :unit="u" label="طول الخامة" @set="edit(x => { x.sm[1] = $event; })"/></label></div><p class="nt">لا يُخصم شيء من مخزوننا.</p></template>
        <template v-else>
          <select class="in" aria-label="الخامة" :value="s.mt" @change="pickGroup($event.target.value)"><option value="">{{ groups.length ? 'اختر الخامة' : 'لا خامة مناسبة في المخزون' }}</option><option v-for="g in groups" :key="g.key" :value="g.key">{{ g.label }}</option></select>
          <div v-if="R && R.m && !R.m.virt && s.mt" class="mz"><span>{{ s.kind === 'roll' ? 'عرض اللفّة' : 'مقاس الورقة' }} <b>{{ sizeText(R.m) }}</b><small>{{ s.media ? 'اخترته أنت' : cost ? 'اختاره النظام: الأقل تكلفة' : 'اختاره النظام: الأقل استهلاكًا' }}</small></span><button v-if="!calculator || true" type="button" class="b" @click="open('cmp')"><Ic n="swap" :s="16"/>قارن</button></div>
          <button v-if="s.media && s.mt" type="button" class="l" @click="set('media', '')">اترك المقاس للنظام</button>
          <label v-if="s.kind === 'book' && (covers.length || s.bk.cover)" class="f">الغلاف<select class="in" :value="s.bk.cover" @change="setB('cover', $event.target.value)"><option value="">نفس ورق الداخل</option><option v-for="m in covers" :key="m.item_code" :value="m.item_code">{{ m.item_name }}</option></select></label>
          <button v-if="D.hidden.length && manager" type="button" class="l" @click="open('hidden')">{{ words(D.hidden.length, 'hidden') }} هنا. لماذا؟</button>
        </template>
        <div v-if="s.kind === 'roll' && !calculator" class="f rse"><span class="lbt">حول الطباعة ({{ u.ar }})<button v-if="s.mg" type="button" class="l" title="الرجوع إلى القيم التلقائية" @click="set('mg', null)">تلقائي</button></span>
          <div class="g4"><label v-for="(t, i) in edgeNames('roll')" :key="t" class="f">{{ t }}<Num :value="s.mg ? s.mg[i] : null" :auto="edgeAuto(i)" :unit="u" :label="'حافة ' + t" @set="setEdge(i, $event)"/></label></div>
          <label class="cb"><input type="checkbox" v-model="linkEdges">نفس القيمة للبداية والنهاية</label><small>اليمين واليسار يأخذان ما بقي من عرض اللفّة. اكتب جهة لتأخذ الأخرى الباقي.</small></div>
      </section>
      <button type="button" class="prob" :aria-expanded="pro" @click="pro = !pro"><Ic n="tool"/><span><b>إعدادات إضافية</b><small>{{ custom.length ? words(custom.length, 'change') + ' عن التلقائي' : 'كلها تلقائية من الماكينة وطريقة الطباعة' }}</small></span><i></i></button>
      <div v-if="custom.length" class="cus"><span v-for="c in custom.slice(0, 6)" :key="c.t">{{ c.t }}<button type="button" class="cx1" :aria-label="'إرجاع ' + c.t + ' إلى التلقائي'" title="إرجاع إلى التلقائي" @click="edit(c.f)"><Ic n="x" :s="13"/></button></span><button v-if="custom.length > 1" type="button" class="l" @click="allAuto">كلها تلقائية</button></div>
      <template v-if="pro"><p class="nt pt">الرقم الرمادي تلقائي. اكتب لتغييره، وامسحه ليعود.</p>
        <details class="st" :open="opened.edge" @toggle="opened.edge = $event.target.open"><summary><Ic n="cut" :s="20"/><span><b>{{ calculator ? 'المسافة بين القطع' : 'زيادة القص والمسافات' }}</b><small>{{ calculator ? '' : 'زيادة القص ' + (oneBleed(E.bl) == null ? 'مخصص' : u.f(oneBleed(E.bl))) + (s.kind === 'book' ? '' : ' · ') }}{{ s.kind === 'book' ? '' : 'المسافة ' + u.f(E.gap) }} {{ u.ar }}</small></span><i></i></summary><div>
          <div class="g2"><Auto v-if="!calculator" t="زيادة القص" :value="s.bl" :auto="E.auto.bl" :unit="u" @set="set('bl', $event)"/><Auto v-if="s.kind !== 'book'" t="بين القطع" :value="s.gap" :auto="E.auto.gap" :unit="u" @set="set('gap', $event)"/></div>
          <template v-if="s.kind !== 'book' && !calculator"><div v-for="(d, i) in s.ds" :key="d.id" class="ds"><header v-if="s.ds.length > 1"><span class="dot" :style="{background: colorOf(i)}"></span><b><bdi>{{ d.n || 'تصميم ' + (i + 1) }}</bdi></b></header>
            <div class="f">بين نسخ التصميم نفسه<div class="g2"><button v-for="[k, t, gx, gy] in [['per','زيادة لكل نسخة',4,4],['outer','قص مشترك كامل',0,0],['h','مشترك يمينًا ويسارًا',0,4],['v','مشترك أعلى وأسفل',4,0]]" :key="k" type="button" class="op sm" :aria-pressed="d.bm === k" @click="setD(i, 'bm', k)"><svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><rect v-for="n in 4" :key="n" :x="1 + ((n - 1) % 2) * (10 + gx)" :y="1 + (n > 2 ? 1 : 0) * (8 + gy)" width="10" height="8"/></svg><span>{{ t }}</span></button></div></div>
            <div v-if="s.ds.length > 1" class="g2"><Auto t="زيادة قص خاصة" :value="d.bl" :auto="E.bl" :unit="u" @set="setD(i, 'bl', $event)"/><Auto t="تباعد حوله" :value="d.gs" :auto="E.gap" :unit="u" @set="setD(i, 'gs', $event)"/></div></div></template></div></details>
        <details v-if="s.kind !== 'book'" class="st" :open="opened.dist" @toggle="opened.dist = $event.target.open"><summary><Ic n="board" :s="20"/><span><b>الاتجاه والكمية</b><small>{{ s.fixOn && s.kind === 'sheet' ? 'عدد ثابت على الورقة' : 'يختار النظام أقل خامة' }}</small></span><i></i></summary><div>
          <div v-for="(d, i) in s.ds" :key="d.id" class="f">{{ s.ds.length > 1 ? 'اتجاه «' + (d.n || 'تصميم ' + (i + 1)) + '»' : 'اتجاه القطعة' }}<Seg :value="d.o" :of="[['auto','تلقائي'],['plain','كما هو'],['turn','مدوّر']]" label="الاتجاه" @set="setD(i, 'o', $event)"/></div>
          <template v-if="s.kind === 'sheet'"><div class="f">النسخ على الورقة<Seg :value="s.fixOn" :of="[[0,'يحسبها النظام'],[1,'أحددها أنا']]" label="النسخ على الورقة" @set="startCount"/></div>
          <div v-if="s.fixOn" class="g2"><label v-for="(d, i) in s.ds" :key="d.id" class="f">{{ s.ds.length > 1 ? d.n || 'تصميم ' + (i + 1) : 'العدد' }}<Num :value="d.fx || 1" whole label="العدد على الورقة" @set="setD(i, 'fx', $event)"/></label></div>
          <div class="g2"><label class="f">أقبل نقصًا حتى (%)<Num :value="s.short" max="10" label="نقص مسموح" @set="set('short', $event)"/></label><Auto t="نبّهني إن زادت عن (%)" :value="s.over" :auto="null" @set="set('over', $event)"/></div><p class="nt">قبول نقص صغير قد يوفّر ورقًا. الصفر يعني الكمية كاملة.</p></template></div></details>
        <details v-if="s.kind !== 'roll' || calculator" class="st" :open="opened.mach" @toggle="opened.mach = $event.target.open"><summary><Ic n="printer" :s="20"/><span><b>{{ E.off ? 'الحواف والمسكة' : 'الحواف التي لا تُطبع' }}</b><small>{{ s.mg || s.pn != null || s.bar != null || s.grip ? 'معدّلة لهذا العمل' : E.mc ? 'من ' + E.mc.name : 'القيم المعتادة' }}</small></span><i></i></summary><div>
          <div class="g4"><label v-for="(t, i) in edgeNames(s.kind === 'roll' ? 'roll' : 'sheet')" :key="t" class="f">{{ t }}<Num :value="s.mg ? s.mg[i] : null" :auto="edgeAuto(i)" :unit="u" :label="'حافة ' + t" @set="setEdge(i, $event)"/></label></div>
          <div class="row lks"><label class="cb gr"><input type="checkbox" v-model="linkEdges">نفس القيمة للجهات</label><button v-if="s.mg" type="button" class="l" @click="set('mg', null)">تلقائي</button></div>
          <template v-if="E.off"><div class="f"><span class="lbt">جهة المسكة<button v-if="s.grip" type="button" class="l" title="الرجوع إلى القيمة التلقائية" @click="set('grip', null)">تلقائي</button></span><Seg :value="E.grip" :of="Object.entries(EDGE_NAME)" label="جهة المسكة" @set="setGrip"/><small>الورقة مرسومة كما تدخل الماكينة، والمسكة أسفلها.</small></div>
          <div class="g2"><Auto t="عمق المسكة" :value="s.pn" :auto="E.auto.pn" :unit="u" @set="set('pn', $event)"/><Auto t="شريط الألوان" :value="s.bar" :auto="E.auto.bar" :unit="u" @set="set('bar', $event)"/></div></template>
          <template v-if="E.off && s.faces === 2 && s.kind === 'sheet'"><div class="f">الوجه الثاني<div class="g3"><button v-for="[k, t, l] in [['rv','ألواح لكل وجه','Recto/Verso'],['bas','قلب جانبي','Bascule'],['dp','قلب من الرأس','Double pince']]" :key="k" type="button" class="op sm" :title="l" :aria-pressed="s.flip === k" @click="set('flip', k)">{{ t }}</button></div><small>{{ {rv: 'كل وجه له ألواحه.', bas: 'الألواح نفسها للوجهين. تُقلب الورقة من جانبها (Bascule).', dp: 'الألواح نفسها للوجهين. تُقلب الورقة من رأسها (Double pince).'}[s.flip] }}</small></div>
          <label v-if="s.flip === 'bas'" class="f">فراغ على جانبي الوسط ({{ u.ar }})<Num :value="s.gut" :unit="u" label="فراغ الوسط" @set="set('gut', $event)"/></label></template></div></details>
        <details v-if="!calculator && !ownMaterial(s)" class="st" :open="opened.loss" @toggle="opened.loss = $event.target.open"><summary><Ic n="alert" :s="20"/><span><b>ورق الضبط والتالف</b><small>{{ lossText }}{{ s.ls ? ' · لهذا العمل' : '' }}</small></span><i></i></summary><div>
          <div class="g2"><Auto v-for="[k, t, un] in lossRows" :key="k" :t="t" :value="s.ls ? s.ls[k] : null" :auto="E.auto.ls[k]" :unit="un" :whole="k === 'sheets'" :min="0" :max="k === 'percent' ? 100 : 10000" @set="setLoss(k, $event)"/></div>
          <p class="nt">يُضاف إلى ما يُخصم من المخزون وإلى التكلفة. القيمة المعتادة من «الماكينات».</p></div></details>
        <details v-if="s.kind === 'roll' && !calculator" class="st" :open="opened.blk" @toggle="opened.blk = $event.target.open"><summary><Ic n="roll" :s="20"/><span><b>البلوكات</b><small>{{ blocks.on || R && R.kind === 'blk' ? (R && R.blocks ? words(R.blocks.length, 'block') + ' · ' : '') + (R && R.blk ? R.blk.nx + ' على العرض · ' + R.blk.ny + ' على الطول' : '') : 'سحب واحد متصل' }}</small></span><i></i></summary><div>
          <label class="cb"><input type="checkbox" :checked="!!blocks.on" :disabled="s.ds.length > 1" @change="setBlk('on', $event.target.checked ? 1 : 0)">قسّم السحب إلى بلوكات متساوية</label><p v-if="s.ds.length > 1" class="nt">لتصميم واحد فقط.</p><p v-else-if="!s.blk && blocks.on" class="nt">قسّمه النظام لأن الملصقات صغيرة وكثيرة.</p>
          <template v-if="blocks.on"><div class="xy"><span></span><i>على العرض X</i><i>على الطول Y</i>
            <span>عدد البلوكات</span><Num :value="blocks.nx" whole max="20" label="عدد البلوكات على العرض" @set="setBlk('nx', $event)"/><Num :value="blocks.ny" whole max="500" label="عدد البلوكات على الطول" @set="setBlk('ny', $event)"/>
            <span>القطع في البلوك</span><Num :value="blocks.px" whole label="القطع على عرض البلوك" @set="setBlk('px', $event)"/><Num :value="blocks.py" whole label="القطع على طول البلوك" @set="setBlk('py', $event)"/>
            <span>بين علامات القص ({{ u.ar }})</span><Num :value="blocks.gx" :unit="u" :min="MARK_GAP.x" label="بين علامات القص على العرض" @set="setBlk('gx', $event)"/><Num :value="blocks.gy" :unit="u" :min="MARK_GAP.y" label="بين علامات القص على الطول" @set="setBlk('gy', $event)"/></div>
            <p v-if="blockMiss" class="nt wt" role="status">{{ blockMiss }}</p>
            <dl v-if="R && R.blk" class="kv res"><div><dt>مقاس البلوك (بين علاماته)</dt><dd>{{ iso(u.f(R.blk.w) + '×' + u.f(R.blk.h) + ' ' + u.n) }}</dd></div><div><dt>قطع البلوك الكامل</dt><dd>{{ grouped(R.blk.px * R.blk.py) }}</dd></div></dl>
            <button v-if="R && R.kind === 'blk' && R.blk" type="button" class="b" @click="openBlock(0)"><Ic n="eye" :s="16"/>معاينة بلوك واحد</button>
            <label class="cb"><input type="checkbox" :checked="blocks.full !== 0" @change="setBlk('full', $event.target.checked ? 1 : 0)">املأ آخر صف: كل البلوكات كاملة</label>
            <label class="f">بين القطع وعلامة القص ({{ u.ar }})<Num :value="blocks.pad" :unit="u" min="1" label="بين القطع وعلامة القص" @set="setBlk('pad', $event)"/></label></template></div></details>
        <details class="st" :open="opened.lim" @toggle="opened.lim = $event.target.open"><summary><Ic n="chart" :s="20"/><span><b>التنبيه والاقتراح</b><small>الضائع {{ limit }}%{{ calculator ? '' : ' · فرق الكمية ' + near10 + '%' }}</small></span><i></i></summary><div>
          <label class="nt lim">نبّهني إن زاد الضائع عن <input class="in" type="number" min="1" max="100" :value="limit" aria-label="حد الضائع بالمئة" @change="setLimit($event.target.value); $event.target.value = limit"> %</label>
          <label v-if="!calculator" class="nt lim">اقترح كمية تختلف حتى <input class="in" type="number" min="1" max="50" :value="near10" aria-label="أقصى فرق في الكمية بالمئة" @change="setNear($event.target.value); $event.target.value = near10"> %</label></div></details>
      </template>
    </div>
    <div class="cv">
      <div class="ct">
        <Seg v-if="twoSided" :value="backSide ? 1 : 0" :of="[[0,'الوجه'],[1,'الظهر']]" label="الوجه المعروض" @set="backSide = !!+$event"/>
        <template v-if="sheets > 1"><button type="button" class="b i" :disabled="!page" title="الورقة السابقة" aria-label="الورقة السابقة" @click="page--"><Ic n="prev" :s="16"/></button><span class="z">{{ page + 1 }} من {{ sheets }}</span><button type="button" class="b i" :disabled="page >= sheets - 1" title="الورقة التالية" aria-label="الورقة التالية" @click="page++"><Ic n="next" :s="16"/></button></template>
        <template v-if="bands > 3"><button type="button" class="b i" :disabled="!band" title="الصفوف السابقة" aria-label="الصفوف السابقة" @click="band = Math.max(0, band - 3)"><Ic n="prev" :s="16"/></button><span class="z">صف {{ band + 1 }}–{{ Math.min(bands, band + 3) }} من {{ bands }}</span><button type="button" class="b i" :disabled="band + 3 >= bands" title="الصفوف التالية" aria-label="الصفوف التالية" @click="band = Math.min(bands - 3, band + 3)"><Ic n="next" :s="16"/></button></template>
        <span class="sp"></span>
        <div class="pop-h"><button type="button" class="b" title="ما يظهر على الرسم" aria-label="إظهار" :aria-expanded="menu === 'show'" @click="menu = menu === 'show' ? '' : 'show'"><Ic n="eye" :s="16"/><span class="shw">إظهار</span></button><div v-if="menu === 'show'" class="pop lyr"><label v-for="(t, k) in LAYERS" :key="k" class="cb"><input type="checkbox" v-model="layers[k]">{{ t }}</label></div></div>
        <button type="button" class="b i" title="تصغير" aria-label="تصغير" @click="setZoom(-0.25)"><Ic n="minus" :s="16"/></button><button type="button" class="b zz" title="ملء المساحة" @click="setZoom(0)"><span class="n">{{ Math.round(zoom * 100) }}%</span></button><button type="button" class="b i" title="تكبير" aria-label="تكبير" @click="setZoom(0.25)"><Ic n="plus" :s="16"/></button>
        <button type="button" class="b i" :aria-pressed="wide" :title="wide ? 'إظهار الجوانب (F)' : 'الرسم وحده (F)'" aria-label="الرسم وحده" @click="wide = !wide"><Ic n="expand" :s="16"/></button>
      </div>
      <div ref="area" class="ar" :class="{dim: slow}" tabindex="0" aria-label="الرسم" @wheel="wheel"><div v-if="R && R.err" class="em"><p>{{ R.err }}</p><template v-if="!viewOnly"><button v-for="f in R.fix || []" :key="f.t" type="button" class="b p" @click="applyFix(f)">{{ f.t }}</button></template></div><div v-else-if="!R" class="em"><p>جارٍ الحساب…</p></div><div v-else class="dr" v-html="svg" @click="blkPick"></div></div>
      <div class="lg"><template v-if="R && !R.err"><span v-if="R.kind === 'book'"><i></i>الصفحة</span><span v-if="R.kind === 'book'"><i class="fo2"></i>خط الطي</span><span v-else><i></i>حد القص</span><span v-if="layers.bleed"><i class="bl"></i>زيادة القص</span><span v-if="layers.area"><i class="pr"></i>حدود الطباعة</span><span v-if="R.E.off && R.E.pn"><i class="gp"></i>مسكة الورق</span><span v-if="R.E.off && R.E.bar"><i class="cb4"></i>شريط الألوان</span><span v-if="grain"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="grain === 'x' ? 'M2 9h14M5 6 2 9l3 3M13 6l3 3-3 3' : 'M9 2v14M6 5l3-3 3 3M6 13l3 3 3-3'"/></svg>ألياف الورق</span><span v-if="R.kind === 'sheet' && R.cuts < 1e6" title="أقل عدد من القصّات المستقيمة لفصل رزمة واحدة"><Ic n="cut" :s="16"/>{{ words(R.cuts, 'cut') }}{{ R.forms ? ' للكل' : '' }}</span><span v-if="!drawnAll(R)">يظهر أول 900 قطعة</span></template></div>
    </div>
    <div class="sc sd">
      <section v-if="R && R.err"><p class="nt">تظهر التكلفة هنا بعد اكتمال الرسم.</p></section>
      <template v-else-if="R">
        <section v-if="checks.length"><h3>ملاحظات</h3><div v-for="c in checks" :key="c.t" class="ck"><b :class="c.c">{{ c.w }}</b><span>{{ c.t }} <button v-if="c.a" type="button" class="l" @click="c.f">{{ c.a }}</button></span></div></section>
        <section><h3>{{ costRows.length ? 'التكلفة والمخزون' : 'المخزون' }}</h3><dl class="kv"><div v-for="x in costRows" :key="x.t" :class="{tt: x.sum}"><dt>{{ x.t }}<small v-if="x.d">{{ x.d }}</small></dt><dd :class="{wt: x.v == null}">{{ x.v == null ? 'لا سعر' : money(x.v) }}</dd></div>
          <div v-if="s.kind === 'roll'"><dt>من اللفّة<small>{{ iso(u.f(R.W) + ' × ' + u.f(R.H) + ' ' + u.n) }}</small></dt><dd>{{ grouped(R.area, 3) }} م²</dd></div>
          <div v-if="sideRest"><dt>{{ sideRest.strip ? 'شريط باقٍ' : 'هيدر الجانبين' }}<small>{{ sideRest.d }}</small></dt><dd>{{ sideRest.t }}</dd></div>
          <div v-if="!R.m.virt && !viewOnly && !R.m.gone"><dt>يبقى في المخزن</dt><dd :class="{bd: R.short}">{{ R.short ? 'لا يكفي' : grouped(R.m.available - R.use, 2) + (s.kind === 'roll' ? ' م²' : ' ورقة') }}</dd></div></dl>
          <p v-if="costMiss" class="nt wt">{{ costMiss }}</p><p v-if="R.m.virt" class="nt">الخامة عند المورد.</p>
          <p v-if="lossLine" class="nt">{{ lossLine }}</p>
          <p v-if="askLoss" class="nt wt">لم تكتب ما يضيع في «{{ E.mc.name }}» من {{ s.kind === 'roll' ? 'اللفّة' : 'ورق' }}{{ E.off && !R.plates ? '، ولا ثمن الألواح' : '' }}. <button type="button" class="l" @click="open('mach'); editMachine(E.mc)">اكتبه الآن</button></p></section>
        <section v-if="hints.length || (nearest.length && !fit.full)"><h3>للتوفير</h3>
          <template v-if="fit && !fit.full"><div v-for="x in nearest" :key="x.dir" class="id nq" :class="{on: x.best}"><b><span>{{ x.t }} <em>{{ x.to }}</em></span><i v-if="x.best">الأفضل</i></b><span v-for="l in x.lines" :key="l">{{ l }}</span><button type="button" class="b" :aria-label="x.t + ' ' + x.to" @click="edit(x.f)">طبّق</button></div></template>
          <div v-for="x in hints" :key="x.t" class="id"><b>{{ x.t }}</b><span>{{ x.d.save ? 'يوفّر ' + money(x.d.save) + (x.d.why || ' من نفس الخامة') : x.d }}</span><button type="button" class="b" @click="edit(x.f)">طبّق</button></div></section>
        <details v-if="R.alts && R.alts.length > 1 && !viewOnly" class="alts" :open="opened.alts" @toggle="opened.alts = $event.target.open"><summary><b>ترتيبات أخرى</b><small>{{ R.alts.length - 1 }}</small><i></i></summary><div v-if="s.ds.length > 1" class="alr"><button v-for="a in R.alts" :key="a.key" type="button" class="alt" :aria-pressed="a.key === R.key" @click="set('alt', a.key)"><span class="mi" v-html="mini(a)"></span><span><b>{{ wayName(a) }}</b><small>{{ words(a.use, 'sheet') }} · {{ words(a.cuts, 'cut') }}</small><small>{{ a.got > a.want ? 'زائد ' + grouped(a.got - a.want) : 'بلا زائد' }}</small><small v-if="cost && a.cost > 0">{{ money(a.cost) }}</small></span></button></div><div v-else class="g3"><button v-for="a in R.alts.slice(0, 6)" :key="a.key" type="button" class="alt" :aria-pressed="a.key === R.key" :title="words(a.need, 'sheet')" @click="set('alt', a.key)"><span v-html="mini(a)"></span><b>{{ a.per }}</b><small>{{ altName(a) }}</small></button></div></details>
        <section v-if="R.kind === 'book'"><h3>ترتيب الصفحات</h3><div class="bp"><div><b>الورقة</b><b>الوجه</b><b>الظهر</b></div><button v-for="(p, i) in R.book.sheets" :key="i" type="button" :aria-pressed="i === page" @click="page = i"><span>{{ !i && s.bk.cover ? 'الغلاف' : i + 1 }}</span><span class="n">{{ pair(p.front) }}</span><span class="n">{{ pair(p.back) }}</span></button></div></section>
      </template>
    </div>
  </div>
  </template>

  <Win v-if="dlg === 'new'" title="مونتاج جديد" icon="plus" @close="close">
    <div class="f big">اختر عملًا جاهزًا وغيّر ما تريد<div class="g3"><button v-for="j in boot.lists.montage_jobs || []" :key="j.name" type="button" class="cd jb" @click="startJob(j)"><Ic :n="j.engine === 'roll' ? 'roll' : j.engine === 'book' ? 'book' : 'image'" :s="20"/><span><b>{{ j.name }}</b>{{ j.engine === 'book' ? words(j.pages, 'page') + ' · ' : '' }}<bdi dir="ltr">{{ u.f(j.width) }}×{{ u.f(j.height) }} {{ u.n }}</bdi> · {{ j.way || FAMILY[j.engine] }}</span></button></div></div>
    <div class="f big">أو ابدأ بمقاس حر<div class="g3"><button v-for="w in ways" :key="w.name" type="button" class="op" @click="startFree(w)"><Ic :n="wayIcon(w)" :s="16"/><span>{{ w.name }}</span></button></div></div>
    <template #foot><button type="button" class="b" @click="close">إغلاق</button><button v-if="manager" type="button" class="b" @click="open('jobs')">تعديل الأعمال الجاهزة</button></template>
  </Win>

  <Win v-if="dlg === 'cmp'" title="قارن المقاسات" icon="swap" size="w" @close="close">
    <p v-if="ownMaterial(s)" class="nt">الخامة الآن من المورد. اختيار سطر هنا يحوّلها إلى مخزوننا.</p>
    <div class="row"><Seg :value="cmpAll" :of="[[0, 'الخامة المختارة فقط'],[1,'كل الخامات']]" label="نطاق المقارنة" @set="cmpAll = +$event; startCompare()"/><span class="nt" role="status">{{ comparing ? 'جارٍ حساب المقاسات…' : cost ? 'مرتبة حسب التكلفة، وما يكفيه المخزون أولًا.' : 'مرتبة حسب الاستهلاك، وما يكفيه المخزون أولًا.' }}</span></div>
    <table class="mt cmp"><thead><tr><th>الخامة والمقاس</th><th v-if="s.where === 'in'">الماكينة</th><th>{{ s.kind === 'roll' ? 'طول السحب' : 'على الورقة' }}</th><th>يحتاج</th><th>المتاح</th><th>الضائع</th><th v-if="cost">التكلفة</th><th></th></tr></thead><tbody>
      <tr v-for="x in cmpRows" :key="x.m.item_code" :class="{on: inUse(x), no: x.no}"><td class="nw"><b>{{ labelOf(x.m) }}</b> <small>{{ sizeText(x.m) }}</small></td><td v-if="x.no" :colspan="5 + (s.where === 'in') + cost">{{ x.no }}</td><template v-else><td v-if="s.where === 'in'"><bdi>{{ x.mc.name }}</bdi></td><td>{{ s.kind === 'roll' ? grouped(x.R.H / 1000, 2) + ' م' : words(x.R.per, s.kind === 'book' ? 'book' : 'copy') }}</td><td>{{ grouped(x.R.use, 1) }} {{ s.kind === 'roll' ? 'م²' : 'ورقة' }}</td><td :class="{bd: x.R.short}">{{ grouped(x.m.available, 1) }}{{ x.R.short ? ' · ينقص' : '' }}</td><td>{{ (x.R.waste * 100).toFixed(1) }}%</td><td v-if="cost"><b>{{ x.R.cost == null ? 'لا سعر' : money(x.R.cost) }}</b></td><td><span v-if="inUse(x)" class="ok">المستعمل</span><button v-else type="button" class="b" @click="pickSize(x)">{{ x === cmpTop && x.R.cost != null ? 'الأرخص' : x === cmpLow ? 'أقل ضائع' : 'اختر' }}</button></td></template></tr>
      <tr v-if="!cmpRows.length && !comparing"><td colspan="8">لا مقاس من هذه الخامة. جرّب «كل الخامات».</td></tr></tbody></table>
    <p v-if="cost" class="nt">«يحتاج» و«التكلفة» يشملان ورق الضبط والتالف والألواح كما في إعداد كل ماكينة. «الضائع» هو ما يبقى حول القطع فقط.</p>
    <template #foot><button type="button" class="b" @click="close">إغلاق</button></template>
  </Win>

  <Win v-if="dlg === 'blk' && blk1" :title="'بلوك ' + (blk1.i + 1) + ' من ' + blk1.of" icon="eye" size="w" @close="close">
    <div class="bk1"><div class="bkl"><Seg :value="blkZoom" :of="[[0,'البلوك كله'],[1,'زاوية القص مكبّرة']]" label="ما يُعرض" @set="blkZoom = +$event"/><div class="bkd" v-html="blk1.svg"></div></div><div><dl class="kv"><div v-for="x in blkRows" :key="x.t"><dt>{{ x.t }}</dt><dd :class="{wt: !x.good}">{{ x.v }}</dd></div></dl>
      <p v-if="blkRows.some(x => !x.good)" class="nt wt">{{ blk1.n < blk1.full ? 'هذا البلوك ناقص. فعّل «املأ آخر صف» ليكتمل.' : blk1.h < 45 ? 'أقصر بلوك مسموح 50 مم، فزاد الفراغ أسفل القطع. زد القطع على الطول.' : 'القيمة الملوّنة تختلف عما كتبته.' }}</p>
      <p class="nt">المسافة تُقاس من وسط خط العلامة إلى وسط خط العلامة. الخط {{ u.f(MARK_LINE) }} {{ u.ar }}، فالبياض بين خطين أقل من الرقم بهذا القدر. السهم فوق البلوك يذكّرك باتجاه الإدخال، ومكانه داخل المسافة Y.</p>
      <p v-if="blk1.left < 7.5" class="nt wt">العلامة قريبة من الطباعة. دليل SignMaster يجرّب 8 مم فأكثر، وما دونها قد لا تقرؤه الكاميرا.</p>
      <p v-if="blk1.w > 1200" class="nt wt">عرض البلوك يتجاوز 1200 مم، وهو أقصى عرض للقص بالكاميرا في Skycut V48.</p></div></div>
    <div class="bkx"><b>التصدير</b><span class="nt">{{ s.ds[0].file ? 'التصميم: ' + s.ds[0].file.n : 'بلا ملف تصميم تخرج إطارات وعلامات لتجربة القص قبل الطباعة.' }}</span>
      <span class="gr"></span><button type="button" class="b" :disabled="!!exporting" @click="exportBlock('print')">{{ s.ds[0].file ? 'طباعة البلوك' : 'ورقة تجربة' }}</button><button type="button" class="b" :disabled="!!exporting" @click="exportBlock('cut')">قص البلوك</button><button type="button" class="b" :disabled="!!exporting" @click="exportBlock('run')">السحب كاملًا</button></div>
    <p v-if="exportError" class="nt wt" role="alert">{{ exportError }}</p><p v-if="exportNote" class="nt">{{ exportNote }}</p>
    <p class="nt">في SignMaster: افتح ملف القص، واختر نوع العلامة <bdi>L-Shape</bdi>، والمسافة <bdi>Mark Position</bdi> بقيمة {{ iso(signPos + " " + u.n) }}، ثم اضغط <bdi>Skip</bdi> لأن الطباعة جاهزة. أدخل الورق والسهم نحوك، وضع رأس القص فوق العلامة اليمنى السفلى.</p>
    <template #foot><button type="button" class="b p" @click="close">تم</button><button type="button" class="b" :disabled="!blk1.i" @click="blkNo = blk1.i - 1"><Ic n="prev" :s="16"/>السابق</button><button type="button" class="b" :disabled="blk1.i >= blk1.of - 1" @click="blkNo = blk1.i + 1">التالي<Ic n="next" :s="16"/></button><button type="button" class="b" :disabled="blk1.i >= blk1.of - 1" @click="blkNo = blk1.of - 1">آخر بلوك</button></template>
  </Win>

  <Win v-if="dlg === 'files'" :title="FX.back ? 'ملف الظهر' : s.kind === 'book' ? 'ملف الكتيّب' : 'ملفات التصميم'" icon="upload" size="w" @close="close">
    <label class="dz" :class="{ov1: FX.over}" @dragover.prevent="FX.over = true" @dragleave="FX.over = false" @drop.prevent="dropFiles"><Ic n="upload" :s="22"/><span><b>اسحب الملفات إلى هنا، أو <u>اخترها من الحاسوب</u></b><small>PDF · AI · SVG · PNG · JPG · TIFF. {{ s.kind === 'book' ? 'ملف واحد فيه كل الصفحات بالترتيب.' : 'يقرأ النظام المقاس وزيادة القص وخط القص. ملف واحد قد يحوي كل البطاقات. أضف معها جدول الكميات CSV إن وُجد.' }}</small></span><input type="file" :multiple="s.kind !== 'book' && !FX.back" :accept="s.kind !== 'book' && !FX.back ? ART + LIST : ART" :disabled="!!FX.busy" @change="pickFiles"></label>
    <p v-if="FX.busy" class="nt" role="status">{{ FX.busy }}</p>
    <p v-for="b in FX.bad" :key="b.name" class="nt bd" role="alert"><bdi>{{ b.name }}</bdi>: {{ b.why }}</p>
    <template v-if="s.kind !== 'book' && !FX.back"><div v-for="k in FX.src.filter(k => k.np > 1)" :key="k.id" class="row fmode"><span class="gr"><b><bdi>{{ k.name }}</bdi></b> · {{ words(k.np, 'page') }}</span><Seg :value="k.mode" :of="[['one','كل صفحة تصميم'],['two','وجه ثم ظهر'],...(k.np > 2 ? [['last','آخر صفحة ظهر للكل']] : [])]" label="ما في صفحات الملف" @set="setMode(k, $event)"/></div></template>
    <div v-if="found.length > 1 && !FX.back && s.kind !== 'book'" class="row bxf"><span class="gr nt">{{ words(chosen.length, 'design') }}<template v-if="inBox">، في كل علبة {{ words(inBox, 'card') }}، والمجموع {{ grouped(inBox * FX.box) }}</template></span><label v-if="s.kind === 'sheet'" class="nt lim">عدد العلب <Num :value="FX.box || null" whole max="1000000" label="عدد العلب" @set="FX.box = $event || 0"/></label><label class="nt lim">{{ FX.box > 0 ? 'عدد واحد للكل' : 'كمية واحدة للكل' }} <Num :value="FX.all" whole max="1000000" label="كمية واحدة لكل التصاميم" @set="allQty"/></label></div>
    <p v-if="FX.table && found.length" class="nt" :class="{wt: found.some(x => x.page.miss)}">{{ found.some(x => x.page.miss) ? 'في الجدول لا كمية لـ' + words(found.filter(x => x.page.miss).length, 'design') + '. اكتبها بيدك.' : 'أُخذت الكميات من الجدول.' }}<template v-if="FX.left.length"> وفيه {{ words(FX.left.length, 'name') }} بلا ملف: <bdi>{{ FX.left.slice(0, 3).join('، ') }}</bdi></template></p>
    <p v-else-if="FX.table" class="nt">قُرئ جدول الكميات. أضف ملفات التصميم.</p>
    <p v-if="share > 1" class="nt">كل الأعداد تقبل القسمة على {{ share }}. إن كُتبت لـ{{ words(share, 'box') }} <button type="button" class="l" @click="divide">اقسمها</button></p>
    <div v-if="found.length" class="fr">
      <div v-for="x in found" :key="x.src.id + '/' + x.page.p" class="frw" :class="{off: !x.page.on}"><input v-if="found.length > 1" type="checkbox" v-model="x.page.on" :aria-label="'إضافة ' + x.page.name"><span class="pcs"><img :src="lib.pictureOf(x.src.id, x.page.p)" alt="الوجه"><img v-if="x.bpage" :src="lib.pictureOf(x.bsrc.id, x.bpage.p)" alt="الظهر"></span>
        <div class="gr"><input v-if="s.kind !== 'book' && !FX.back" class="in nmx" dir="auto" v-model="x.page.name" @input="x.page.auto = 0" maxlength="80" aria-label="اسم التصميم"><b v-else><bdi>{{ x.src.name }}</bdi></b><p v-for="t in fileNote(x)" :key="t.t" :class="t.c">{{ t.t }}</p></div>
        <template v-if="!FX.back"><label class="f">العرض<Num :value="x.page.W" :unit="u" label="العرض" @set="x.page.W = $event"/></label><label class="f">الطول<Num :value="x.page.H" :unit="u" label="الطول" @set="x.page.H = $event"/></label></template>
        <label v-if="['page','guess','said'].includes(x.page.how)" class="f" title="ما حول القطعة في الملف ويُقص">زيادة في الملف<Num :value="Math.round(x.page.box[0] * 10) / 10" :unit="u" label="زيادة القص في الملف" @set="setIn(x, $event)"/></label>
        <label v-if="s.kind !== 'book' && !FX.back" class="f">{{ FX.box > 0 ? 'في العلبة' : 'الكمية' }}<Num :value="x.page.q" whole max="1000000" label="الكمية" @set="x.page.q = $event"/></label></div>
    </div>
    <template #foot><button type="button" class="b p" :disabled="!!FX.busy || !chosen.length" @click="addFiles">{{ FX.back || s.kind === 'book' ? 'استعمل الملف' : chosen.length > 1 ? 'إضافة ' + words(chosen.length, 'design') : 'إضافة التصميم' }}</button><button type="button" class="b" @click="close">إلغاء</button></template>
  </Win>

  <Win v-if="dlg === 'die'" title="خط القص من ملف" icon="cut" size="w" @close="close">
    <label class="dz" @dragover.prevent @drop.prevent="pickDie"><Ic n="upload" :s="22"/><span><b>اسحب ملف القالب (Forme) أو مسار القص، أو <u>اختره من الحاسوب</u></b><small>PDF · AI · SVG · DXF. يجب أن تكون الخطوط مسارات بمقاسها الحقيقي.</small></span><input type="file" :accept="DIE" :disabled="DX.busy" @change="pickDie"></label>
    <p v-if="DX.busy" class="nt" role="status">تُقرأ الخطوط…</p><p v-if="DX.err" class="nt bd" role="alert">{{ DX.err }}</p>
    <div v-if="DX.die" class="die"><div class="div1" v-html="dieView"></div><div>
      <div v-for="g in DX.die.groups" :key="g.key" class="dgr"><span class="dl" :class="{ds1: g.dash}" :style="{color: g.color}"></span><span class="gr"><bdi>{{ g.name || (g.dash ? 'خطوط متقطعة' : 'خطوط') }}</bdi><small>{{ iso(u.f(g.box.w) + '×' + u.f(g.box.h) + ' ' + u.n) }}</small></span><Seg :value="g.use" :of="[['cut','قص'],['fold','طي'],['','اتركه']]" :label="'استعمال ' + (g.name || 'الخطوط')" @set="g.use = $event"/></div>
      <p v-if="dieNow" class="nt big">مقاس القطعة مفتوحة: <b>{{ iso(u.f(dieNow.w) + '×' + u.f(dieNow.h) + ' ' + u.n) }}</b></p><p v-else class="nt wt">حدّد خطوط القص أولًا.</p>
      <p v-if="dieNow && s.ds[DX.at].file && Math.abs(s.ds[DX.at].w - dieNow.w) + Math.abs(s.ds[DX.at].h - dieNow.h) > 1" class="nt wt">مقاس التصميم الحالي {{ iso(u.f(s.ds[DX.at].w) + '×' + u.f(s.ds[DX.at].h)) }}، فسيُضبط ملفه على مقاس القالب. تأكد أنه رُسم عليه.</p>
      <label v-if="s.ds.length > 1" class="cb"><input type="checkbox" v-model="DX.all">لكل التصاميم بنفس المقاس</label></div></div>
    <template #foot><button type="button" class="b p" :disabled="!dieNow" @click="useDie">استعمل هذه الخطوط</button><button type="button" class="b" @click="close">إلغاء</button></template>
  </Win>

  <Win v-if="dlg === 'out' && R && !R.err" title="تصدير وطباعة" icon="file" size="w" @close="close">
    <div class="ox"><div>
      <div class="f">لمن هذا الملف؟<div class="ops"><button v-for="[k, t, d] in [['print','ملف الطباعة', s.kind === 'roll' ? 'السحب بمقاسه الحقيقي' : 'كل الأوراق بمقاسها الحقيقي'],['cut','ملف القص', R.kind === 'blk' ? 'خطوط بلوك واحد' : 'خطوط القص والطي للقالب أو البلوتر'],['both','طباعة وقص معًا','لماكينة تطبع وتقص وتقرأ CutContour']]" :key="k" type="button" class="op" :aria-pressed="OUT.kind === k" @click="OUT.kind = k; OUT.done = OUT.err = ''"><span><b>{{ t }}</b><small>{{ d }}</small></span></button></div></div>
      <div v-if="OUT.kind === 'cut'" class="f">صيغة الملف<Seg :value="OUT.type" :of="[['pdf','PDF'],['svg','SVG'],['dxf','DXF']]" label="صيغة الملف" @set="OUT.type = $event"/></div>
      <template v-else><label v-if="R.kind !== 'blk'" class="cb"><input type="checkbox" v-model="OUT.crop">علامات القص حول القطع</label><label v-if="R.E.off" class="cb"><input type="checkbox" v-model="OUT.press">علامات تطابق الألوان وشريط الأحبار في الهامش</label><label class="cb"><input type="checkbox" v-model="OUT.note">سطر صغير في الهامش: رقم الورقة والوجه والعدد</label></template>
      <p v-if="OUT.kind !== 'cut' && lacks.all" class="nt wt">لا ملف تصميم بعد، فتخرج إطارات للتجربة. <button v-if="!viewOnly" type="button" class="l" @click="openFiles()">أرفق الملفات</button></p>
      <p v-else-if="OUT.kind !== 'cut' && lacks.n" class="nt wt">{{ words(lacks.n, 'design') }} بلا ملف، فيخرج مكانه إطار فقط.</p>
      <p v-if="OUT.kind !== 'cut' && lacks.back" class="nt wt">{{ words(lacks.back, 'design') }} بلا ملف للظهر، فيبقى ظهره أبيض.</p>
      <p v-if="OUT.kind !== 'cut' && flipText" class="nt">{{ flipText }}</p>
      <p v-if="OUT.busy" class="nt" role="status">{{ OUT.busy }}</p><p v-if="OUT.done" class="nt okk" role="status">{{ OUT.done }}</p><p v-if="OUT.err" class="nt bd" role="alert">{{ OUT.err }}</p></div>
      <div class="oxv"><div v-html="outView"></div><div v-if="sheets > 1 || twoSided" class="row"><template v-if="sheets > 1"><button type="button" class="b i" :disabled="!page" aria-label="الورقة السابقة" @click="page--"><Ic n="prev" :s="16"/></button><span class="z">{{ page + 1 }} من {{ sheets }}</span><button type="button" class="b i" :disabled="page >= sheets - 1" aria-label="الورقة التالية" @click="page++"><Ic n="next" :s="16"/></button></template><span class="gr"></span><Seg v-if="twoSided && OUT.kind !== 'cut'" :value="backSide ? 1 : 0" :of="[[0,'الوجه'],[1,'الظهر']]" label="الوجه المعروض" @set="backSide = !!+$event"/></div></div></div>
    <template #foot><button type="button" class="b p" :disabled="!!OUT.busy || working" @click="makeOut">تنزيل {{ OUT.kind === 'cut' ? OUT.type.toUpperCase() : 'PDF' }}</button><button type="button" class="b" @click="close">إغلاق</button></template>
  </Win>

  <Win v-if="dlg === 'hidden'" title="خامات لا تظهر في المونتاج" icon="alert" @close="close"><p class="nt">صحّح بطاقة الخامة من صفحة المخزون، فتظهر هنا بعد إعادة فتح المونتاج.</p><table class="mt"><tbody><tr v-for="x in D.hidden" :key="x.item_code"><td><b>{{ x.item_name }}</b></td><td>{{ x.why }}</td></tr></tbody></table><template #foot><button type="button" class="b" @click="close">إغلاق</button></template></Win>

  <Win v-if="dlg === 'use'" :title="calculator ? 'إضافة إلى الحاسبة' : canAccept ? 'اعتماد والعودة إلى البند' : 'اعتماد المونتاج'" icon="check" size="s" @close="close">
    <p v-if="canAccept && ctx.label" class="nt big">يُكتب في «{{ ctx.label }}»:</p>
    <dl class="kv"><div v-for="[a, b] in summary" :key="a"><dt>{{ a }}</dt><dd>{{ b }}</dd></div>
      <template v-if="checked"><template v-if="checked.plan.stock"><div v-for="r in checked.plan.stock" :key="r.item_code"><dt>يُخصم من {{ stockName(r) }}<small v-if="r.loss && r.loss.setup + r.loss.spoil > 0">منه {{ num(+(r.loss.setup + r.loss.spoil).toFixed(3)) }} ضبط وتالف</small></dt><dd>{{ num(r.need) }} {{ r.uom }}<template v-if="priceOf(r) && priceOf(r).cost != null"> · {{ money(priceOf(r).cost) }}</template></dd></div></template><div v-if="checked.plan.plate_cost && checked.plan.plate_cost.cost"><dt>الألواح والضبط</dt><dd>{{ checked.plan.plate_cost.plates ? words(checked.plan.plate_cost.plates, 'plate') + ' · ' : '' }}{{ money(checked.plan.plate_cost.cost) }}</dd></div><div v-if="checked.plan.supplier_fee != null && canVendor"><dt>أجرة المورد</dt><dd>{{ money(checked.plan.supplier_fee) }}</dd></div></template></dl>
    <p v-if="busy" class="nt" role="status">يتحقق الخادم من الرسم والخامة…</p><p v-if="useError" class="alert error" role="alert">{{ useError }}</p>
    <p v-if="R && R.short" class="nt bd">المخزون ينقصه {{ grouped(R.short, 2) }} {{ s.kind === 'roll' ? 'م²' : 'ورقة' }}. يمكنك الاعتماد وشراؤه لاحقًا.</p>
    <div v-if="canDraft" class="f big">أين تستعمله؟<div class="g3"><button v-for="[k, t, d] in [['order','طلب جديد','يفتح طلبًا وفيه هذا البند'], ...(canOffer ? [['offer','عرض سعر','يفتح عرضًا وفيه هذا البند']] : []), ...(stores ? [['none','بلا طلب الآن','يبقى معتمدًا في القائمة']] : [])]" :key="k" type="button" class="cd" :aria-pressed="goal === k" @click="goal = k"><b>{{ t }}</b>{{ d }}</button></div></div>
    <p class="nt">سعر البيع لا يتغيّر وحده. المخزون يُخصم عند «صرف المواد» في الطلب.</p>
    <template #foot><button type="button" class="b p" :disabled="busy || !checked" @click="finish">{{ calculator ? 'إضافة التكلفة' : canAccept ? 'اعتماد والعودة إلى البند' : !canDraft || goal === 'none' ? 'اعتماد المونتاج' : goal === 'offer' ? 'اعتماد وفتح العرض' : 'اعتماد وفتح الطلب' }}</button><button v-if="useError" type="button" class="b" :disabled="busy" @click="verify">إعادة المحاولة</button><button type="button" class="b" :disabled="busy" @click="close">إلغاء</button></template>
  </Win>

  <Win v-if="dlg === 'vers'" title="نسخ الاعتماد" icon="list" @close="close"><p v-if="!versions" class="nt" role="status">جارٍ التحميل…</p><template v-else><p class="nt">كل اعتماد يحفظ رسمه. تبقى آخر 10 اعتمادات.{{ versions.linked ? ' هذا المونتاج مستعمل في مستند، فيُعدَّل من بنده.' : '' }}</p>
    <table class="mt"><thead><tr><th>الاعتماد</th><th>اعتمده</th><th>التاريخ</th><th>الورق أو السحب</th><th>القطع</th><th>الضائع</th><th></th></tr></thead><tbody><tr v-for="v in versions.versions" :key="v.version"><td><b>رقم {{ v.version }}</b></td><td><bdi>{{ v.by }}</bdi></td><td>{{ date(v.at, true) }}</td><td>{{ outLine(v.info) }}</td><td>{{ grouped(v.info.got) }}</td><td><span class="n">{{ v.info.waste.toFixed(1) }}%</span></td><td><span v-if="v.version === versions.version && !(rec || versions).dirty" class="ok">الحالي</span><button v-else-if="!versions.linked && D" type="button" class="b" :disabled="busy" @click="restore(v.version)">{{ v.version === versions.version ? 'تجاهل التعديل' : 'رجوع إليه' }}</button></td></tr></tbody></table></template><template #foot><button type="button" class="b" @click="close">إغلاق</button></template></Win>
  <Win v-if="dlg === 'del'" title="حذف المونتاج" icon="trash" size="s" @close="close"><p class="tx">يُحذف «{{ cur.title }}» ورسمه وكل نسخ اعتماده. لا يتأثر أي طلب.</p><template #foot><button type="button" class="b red" :disabled="busy" @click="drop">حذف المونتاج</button><button type="button" class="b" @click="close">إلغاء</button></template></Win>
  <Win v-if="dlg === 'lost'" title="لم يُحفظ آخر تعديل" icon="alert" size="s" @close="close"><p class="tx">{{ saveError }}</p><template #foot><button v-if="saving === 'conflict'" type="button" class="b p" :disabled="busy" @click="dlg = ''; keepCopy()">احفظ عملي كنسخة</button><button v-else type="button" class="b p" @click="dlg = ''; toList()">إعادة المحاولة</button><button type="button" class="b red" @click="leave">الخروج دون حفظه</button><button type="button" class="b" @click="close">البقاء هنا</button></template></Win>
  <Win v-if="dlg === 'clash'" title="عدّله شخص آخر" icon="alert" size="s" @close="close"><p class="tx">{{ saveError }}</p><template #foot><button type="button" class="b p" :disabled="busy" @click="dlg = ''; keepCopy()">احفظ عملي كنسخة</button><button type="button" class="b" :disabled="busy" @click="dlg = ''; openSaved(rec.name)">افتح آخر نسخة</button><button type="button" class="b" @click="close">إلغاء</button></template></Win>

  <Win v-if="dlg === 'keep'" title="حفظ في الأعمال الجاهزة" icon="list" size="s" @close="close"><label class="f">اسم العمل<input class="in" v-model="keep" maxlength="60" @keydown.enter="keepJob"></label><p class="nt">يظهر عند بدء مونتاج جديد، بمقاسه وكميته وطريقته وخامته.</p><template #foot><button type="button" class="b p" :disabled="busy" @click="keepJob">حفظ</button><button type="button" class="b" @click="close">إلغاء</button></template></Win>

  <Win v-if="dlg === 'jobs'" title="الأعمال الجاهزة" icon="list" size="w" @close="close"><p class="nt">تظهر عند بدء مونتاج جديد، ومنها «مقاس جاهز». المقاس بالمليمتر.</p>
    <table class="mt"><thead><tr><th>الاسم</th><th style="width:206px">طريقة الطباعة</th><th style="width:92px">العرض</th><th style="width:92px">الطول</th><th style="width:92px">الكمية</th><th style="width:118px">الوجوه</th><th style="width:44px"></th></tr></thead><tbody><tr v-for="(r, i) in rows" :key="r.k"><td><input class="in" v-model="r.name" aria-label="الاسم" maxlength="60"></td><td><select class="in" v-model="r.way" aria-label="طريقة الطباعة" @change="jobWay(r)"><option v-if="!D.ways.some(w => w.name === r.way)" :value="r.way">{{ r.way || FAMILY[r.engine] }}</option><option v-for="w in D.ways" :key="w.name" :value="w.name">{{ w.name }}</option></select></td><td v-for="k in ['width','height','qty']" :key="k"><input class="in" type="number" min="1" v-model.number="r[k]" :aria-label="{width:'العرض',height:'الطول',qty:'الكمية'}[k]"></td><td><label v-if="r.engine === 'book'" class="row"><input class="in" type="number" min="4" step="4" v-model.number="r.pages" aria-label="عدد الصفحات"><small>صفحة</small></label><select v-else class="in" v-model.number="r.faces" :disabled="r.engine === 'roll'" aria-label="الوجوه"><option :value="1">وجه</option><option :value="2">وجهان</option></select></td><td><button type="button" class="l red" @click="dropRow(i)">حذف</button></td></tr></tbody></table>
    <template #foot><button type="button" class="b p" :disabled="busy" @click="saveList">حفظ القائمة</button><button type="button" class="b" @click="addRow">إضافة عمل</button><button type="button" class="b" @click="close">إلغاء</button></template></Win>

  <Win v-if="dlg === 'meth'" title="طرق الطباعة" icon="list" size="w" @close="close"><p class="nt">نفس قائمة بند الطلب. زيادة القص والمسافة بين القطع هما «التلقائي» في المونتاج، بالمليمتر. الخانة الفارغة تترك القيمة المعتادة.</p>
    <table class="mt"><thead><tr><th>الطريقة</th><th style="width:150px">تفتح</th><th style="width:196px">الماكينة</th><th style="width:84px">زيادة القص</th><th style="width:84px">المسافة</th><th style="width:44px"></th></tr></thead><tbody><tr v-for="(r, i) in rows" :key="r.k"><td><input class="in" v-model="r.name" aria-label="اسم الطريقة" maxlength="60"></td><td><select class="in" v-model="r.engine" aria-label="نوع المونتاج" @change="r.press = ''"><option v-for="(t, k) in {...FAMILY, none: 'بلا مونتاج'}" :key="k" :value="k">{{ t }}</option></select></td><td><select class="in" v-model="r.press" aria-label="الماكينة" :disabled="r.engine === 'none'"><option value="">أي ماكينة</option><option v-for="p in D.presses.filter(p => !p.archived && (p.kind === 'roll') === (r.engine === 'roll'))" :key="p.id" :value="p.id">{{ p.name }}</option></select></td><td v-for="k in ['bleed','gap']" :key="k"><input class="in" type="number" min="0" max="100" step="any" v-model="r[k]" :disabled="r.engine === 'none'" :aria-label="k === 'gap' ? 'المسافة بين القطع' : 'زيادة القص'"></td><td><button type="button" class="l red" @click="dropRow(i)">حذف</button></td></tr></tbody></table>
    <template #foot><button type="button" class="b p" :disabled="busy" @click="saveList">حفظ القائمة</button><button type="button" class="b" @click="addRow">إضافة طريقة</button><button type="button" class="b" @click="close">إلغاء</button></template></Win>

  <Win v-if="dlg === 'mach' && !form" title="الماكينات" icon="printer" size="w" @close="close">
    <table class="mt"><thead><tr><th>الماكينة</th><th>النوع</th><th>أقصى مقاس (مم)</th><th>الحواف (مم)</th><th>المسكة</th><th>الضبط والتالف</th><th v-if="manager"></th></tr></thead><tbody><tr v-for="p in machineRows" :key="p.id" :class="{no: p.archived}"><td><b><bdi>{{ p.name }}</bdi></b> <span v-if="p.archived" class="wt">متوقفة</span><span v-else-if="p.main" class="ok">المعتادة</span></td><td>{{ TECH[p.kind] }}</td><td><span class="n">{{ p.width_mm }}{{ p.height_mm ? ' × ' + p.height_mm : '' }}</span></td><td><span class="n">{{ new Set(machineEdges(p, p.kind)).size === 1 ? machineEdges(p, p.kind)[0] : machineEdges(p, p.kind).join(' · ') }}</span></td><td><template v-if="p.kind === 'offset'"><span class="n">{{ machinePince(p) }}</span> مم · {{ EDGE_NAME[machineGrip(p)] }}<template v-if="p.bar"> · شريط {{ p.bar }}</template></template><template v-else>—</template></td><td>{{ machineLoss(p) }}</td>
      <td v-if="manager"><div v-if="removing === p.id" class="row end"><span class="nt">حذفها نهائيًا؟</span><button type="button" class="l red" :disabled="busy" @click="machineAct(p, 'remove').then(() => { removing = ''; })">نعم، احذف</button><button type="button" class="l" @click="removing = ''">لا</button></div><div v-else class="row end"><button type="button" class="l" @click="editMachine(p)">تعديل</button><button type="button" class="l" @click="editMachine(p, true)">نسخ</button><template v-if="p.id !== 'roll'"><button type="button" class="l" :disabled="busy" @click="machineAct(p, p.archived ? 'restore' : 'archive')">{{ p.archived ? 'تشغيل' : 'إيقاف' }}</button><button type="button" class="l red" @click="removing = p.id">حذف</button></template></div></td></tr></tbody></table>
    <p v-if="!manager" class="nt">إضافة الماكينات وتعديلها لمدير المطبعة.</p>
    <template #foot><button v-if="manager" type="button" class="b p" @click="newMachine()">إضافة ماكينة</button><button type="button" class="b" @click="close">إغلاق</button></template></Win>
  <Win v-if="dlg === 'mach' && form" :title="form.id ? 'تعديل الماكينة' : 'ماكينة جديدة'" icon="printer" size="s" @close="form = null">
    <div v-if="!form.id" class="f">النوع<Seg :value="form.kind" :of="Object.entries(TECH)" label="نوع الماكينة" @set="setKind"/></div>
    <div v-if="!form.id" class="f">ابدأ من نموذج معروف، ثم راجع مقاسه<div class="g3"><button v-for="m in MODELS[form.kind]" :key="m[0]" type="button" class="op sm" :aria-pressed="form.name === m[0]" @click="useModel(m)"><bdi>{{ m[0] }}</bdi></button></div></div>
    <label class="f">الاسم<input class="in" v-model="form.name" dir="auto" maxlength="100"></label>
    <div class="g2"><label class="f">أقصى عرض (مم)<input class="in" type="number" min="1" max="10000" step="any" v-model.number="form.w"></label><label v-if="form.kind !== 'roll'" class="f">أقصى طول (مم)<input class="in" type="number" min="1" max="10000" step="any" v-model.number="form.h"></label></div>
    <div class="f">حواف لا تطبع عليها (مم)<div class="g4"><label v-for="(t, i) in edgeNames(form.kind)" :key="t" class="f">{{ t }}<input class="in" type="number" min="0" step="any" v-model.number="form.mg[i]"></label></div></div>
    <label v-if="form.kind === 'roll'" class="f">الباقي من العرض هيدر إذا قلّ عن (مم)<input class="in" type="number" min="0" max="10000" step="any" v-model.number="form.strip"><small>وما زاد عنه يظهر كشريط يصلح لعمل آخر. العمل يدفع عرض اللفّة كلّه في الحالتين.</small></label>
    <template v-if="form.kind === 'offset'"><div class="f">جهة المسكة<Seg :value="form.grip" :of="Object.entries(EDGE_NAME)" label="جهة المسكة" @set="form.grip = $event"/><small>ضلع الورقة الذي تمسكه الماكينة. أسفل = المسكة، أعلى = آخر الورقة.</small></div>
    <div class="g2"><label class="f">عمق المسكة (مم)<input class="in" type="number" min="0" step="any" v-model.number="form.pn"></label><label class="f">شريط الألوان (مم)<input class="in" type="number" min="0" step="any" v-model.number="form.bar"></label></div></template>
    <div class="f">ما يضيع في كل عمل<div :class="form.kind === 'roll' ? 'g3' : 'g2'">
      <template v-if="form.kind === 'roll'"><label class="f">أول السحب (مم)<input class="in" type="number" min="0" max="10000" step="any" v-model.number="form.ls.start"></label><label class="f">آخر السحب (مم)<input class="in" type="number" min="0" max="10000" step="any" v-model.number="form.ls.end"></label></template>
      <label v-else class="f">{{ form.kind === 'offset' ? 'ورق الضبط لكل وجه' : 'ورق التجربة لكل عمل' }}<input class="in" type="number" min="0" max="10000" step="1" v-model.number="form.ls.sheets"></label>
      <label class="f">التالف (%)<input class="in" type="number" min="0" max="100" step="any" v-model.number="form.ls.percent"></label></div><small>{{ lossExample }}</small></div>
    <div v-if="form.kind === 'offset' && cost" class="f">الألواح<div class="g2"><label class="f">ألواح الوجه الواحد<input class="in" type="number" min="0" max="100" step="1" v-model.number="form.pl.plates"></label><label class="f">أجرة ضبط ثابتة للعمل (دج)<input class="in" type="number" min="0" step="any" v-model.number="form.pl.base"></label>
      <label class="f">ثمن اللوح من<select class="in" v-model="form.pl.item"><option value="">سعر أكتبه</option><option v-if="form.pl.item && !plateItems.some(x => x.item_code === form.pl.item)" :value="form.pl.item">{{ form.pl.item }}</option><option v-for="x in plateItems" :key="x.item_code" :value="x.item_code">{{ x.item_name }}</option></select></label><label v-if="!form.pl.item" class="f">ثمن اللوح (دج)<input class="in" type="number" min="0" step="any" v-model.number="form.pl.rate"></label></div><small>الوجهان يضاعفان الألواح وورق الضبط، إلا إذا طُبعا بالألواح نفسها. لوح المخزون يُخصم مع مواد الطلب.</small></div>
    <label class="cb"><input type="checkbox" v-model="form.main">الماكينة المعتادة لهذا النوع</label>
    <template #foot><button type="button" class="b p" :disabled="busy" @click="saveMachine">حفظ الماكينة</button><button type="button" class="b" @click="form = null">رجوع</button></template></Win>

  <Win v-if="dlg === 'help'" title="شرح المونتاج الذكي" icon="list" @close="close">
    <ol class="hl"><li><b>القائمة</b> تحفظ كل مونتاج وحده. المرتبط بطلب أو عرض يُعدَّل من بنده.</li><li><b>ماذا تطبع؟</b> اكتب المقاس والكمية.</li><li><b>كيف تُطبع؟</b> اختر الطريقة. الماكينة وحوافها وزيادة القص تُملأ وحدها.</li><li><b>على أي خامة؟</b> اختر النوع. النظام يختار المقاس الأقل تكلفة.</li><li>راجع «قبل الطباعة» يسارًا، ثم اضغط زر الاعتماد أعلى الصفحة.</li></ol>
    <p class="nt big">«تعديل يدوي وتنزيل PDF» في قائمة النقاط الثلاث: ضع ملفات التصميم، وحرّك القطع، ونزّل PDF. عند الاعتماد فيه ترجع إلى هنا ومعك الترتيب.</p>
    <dl class="kv"><div v-for="[a, b] in [['زيادة القص (Bleed)','لون زائد حول القطعة حتى لا يظهر بياض بعد القص'],['مسكة الورق (Prise de pince)','حافة تمسكها ماكينة الأوفست فلا تُطبع'],['شريط الألوان (Gamme)','مساحة في آخر الورقة لمراقبة الحبر'],['ألياف الورق','اتجاهها من بطاقة الخامة في المخزون'],['قلب جانبي (Bascule)','الوجهان بالألواح نفسها'],['قص مشترك','قصّة واحدة بين نسختين متلاصقتين'],['بلوك','جزء من السحب يُقص ويُحمل وحده'],['الضائع','نسبة الخامة التي لا تخرج في القطع'],['ورق الضبط (Passe)','أوراق تُصرف حتى تُضبط الألوان ومكان الطباعة'],['التالف','أوراق أو أمتار تفسد أثناء الطباعة'],['مسودة','محفوظة ولم تُعتمد بعد'],['معدّل بعد الاعتماد','يحتاج اعتمادًا جديدًا قبل الطباعة'],['تراجع / إعادة','Ctrl+Z / Ctrl+Y'],['تكبير وتصغير','Ctrl + عجلة الفأرة'],['الرسم وحده','F']]" :key="a"><dt>{{ a }}</dt><dd>{{ b }}</dd></div></dl>
    <template #foot><button type="button" class="b" @click="close">إغلاق</button></template></Win>

  <div v-if="full" class="ov fe" role="dialog" aria-modal="true" aria-label="تعديل يدوي وتنزيل PDF"><div class="feb"><header><Ic n="tool" :s="20"/><b>{{ shownForm ? 'تنزيل PDF للورقة ' + (page + 1) : 'تعديل يدوي وتنزيل PDF' }}</b><small>{{ shownForm ? 'التعديل من صفحة المونتاج' : viewOnly ? 'للعرض فقط' : 'عند الاعتماد ترجع إلى المونتاج ومعك هذا الترتيب' }}</small><div class="pf-actions" data-studio-actions></div><button type="button" class="b" @click="full = null">{{ viewOnly ? 'إغلاق' : 'العودة دون تغيير' }}</button></header><iframe ref="frame" :src="full.src" title="المحرر الكامل"></iframe></div></div>
</section>`,
  };
}
