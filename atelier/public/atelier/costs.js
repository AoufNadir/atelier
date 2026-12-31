// Costs: the program proposes the hour price of each machine and the monthly expenses, the manager approves them.
// The server does all the arithmetic (atelier/costing.py, cost_proposal.py); a draft is previewed before it is saved.
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from "./vendor/vue.esm-browser.prod.js";

const MONTHS = ["جانفي", "فيفري", "مارس", "أفريل", "ماي", "جوان", "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const WAGES = "k2";
const ROLES = { roll: "طباعة لفّات", sheet: "طباعة ورق رقمية", offset: "أوفست", cut: "قص", design: "تصميم", other: "عمل آخر", support: "تخدم بقية الماكينات" };
const yearsOf = (m) => (m % 12 ? m + " شهرًا" : m / 12 === 1 ? "سنة" : m / 12 === 2 ? "سنتان" : m / 12 + (m / 12 <= 10 ? " سنوات" : " سنة"));
// «كل 3 أشهر», «يدوم 5 سنوات»
const count = (n, one, two, few, many) => (n === 1 ? one : n === 2 ? two : n <= 10 ? n + " " + few : n + " " + many);
const long = (m) => (m % 12 ? count(m, "شهر", "شهرين", "أشهر", "شهرًا") : count(m / 12, "سنة", "سنتين", "سنوات", "سنة"));
const typed = (text) => { const n = parseFloat(String(text).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/٫/g, ".").replace(/[^\d.]/g, "")); return n >= 0 ? n : ""; };
const commas = (n) => (n === "" || n == null ? "" : (+n).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const clone = (o) => JSON.parse(JSON.stringify(o));
const newId = (k) => k + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
const monthName = (day) => { const [y, m] = String(day).split("-").map(Number); return MONTHS[m - 1] + " " + y; };
const monthCount = (n) => (n === 1 ? "شهر واحد" : n === 2 ? "شهرين" : n <= 10 ? n + " أشهر" : n + " شهرًا");

export function makeCosts({ PricingTabs, call, money, toast, ask, Icon, keepFocus }) {
  const dz = (v) => money(Math.round(+v || 0));
  return {
    components: { Icon, PricingTabs },
    setup() {
      const s = reactive({ data: null, error: null });
      const draft = ref(null), preview = ref(null), busy = ref(false), err = ref(""), buy = reactive({ name: "", amount: "", journal: "" });
      const doc = computed(() => s.data?.doc);
      const calc = computed(() => (draft.value && preview.value) || s.data?.calc);
      const saved = computed(() => s.data?.calc);
      const load = async () => {
        s.error = null;
        try { s.data = await call("cost_setup"); } catch (e) { s.error = e.message; }
      };
      onMounted(load);

      // ---- draft: one place or one expense at a time, in the side panel
      const dirty = () => !!draft.value && JSON.stringify(draft.value.v) !== draft.value.orig;
      const close = () => { draft.value = null; preview.value = null; err.value = ""; Object.assign(buy, { name: "", amount: "", journal: "" }); };
      const leave = async () => {
        if ((dirty() || buy.name || buy.amount) && !(await ask("تجاهل التعديلات غير المحفوظة؟", { ok: "تجاهل", danger: true }))) return false;
        close();
        return true;
      };
      // a machine is looked at in two ways: its work (what an hour costs) and itself (what it cost to buy)
      // the window takes the focus when it opens and gives it back when it closes
      let from = null;
      watch(draft, async (d, was) => {
        if (d && !was) from = document.activeElement;
        await nextTick();
        if (d) (document.querySelector(d.isNew ? "#cc-name" : ".cz-dlg .ce-x"))?.focus();
        else if (from?.isConnected) from.focus({ preventScroll: true });
      });
      const isPlace = (d) => d?.kind === "work" || d?.kind === "gear";
      // `n` × `u` months: how long one payment covers, or how long the thing lasts; `works`: works written in this card
      const monthsOf = (kind, v) => (kind === "gear" ? v.life ?? +doc.value.life : v.freq === "avg" ? v.span || saved.value.next.readings[v.id]?.every || 1 : +v.every || 1);
      const open = (kind, v, isNew = false) => {
        const m = kind === "work" ? 1 : monthsOf(kind, v), read = kind === "cost" && v.freq === "avg" && saved.value.next.readings[v.id];
        draft.value = { kind, v: clone(v), orig: JSON.stringify(v), isNew, works: [], pct: v.fund == null ? 10 : +v.price ? Math.round(v.fund * 12000 / v.price) / 10 : 0,
          n: String(m % 12 ? m : m / 12), u: m % 12 ? 1 : 12, text: commas(kind === "gear" ? v.price : read ? Math.round(read.amount * m) : v.amount), menu: false, name: "", rename: false, rep: false };
      };
      const select = async (kind, row) => { if (await leave()) open(kind, row); };
      const addNew = async (kind) => {
        if (!(await leave())) return;
        // a device has no hour of its own: it serves the works that do
        if (kind === "place" || kind === "device") open("gear", { id: newId("p"), name: "", price: "", bought: thisMonth(), perDay: doc.value.open, role: kind === "device" ? "support" : "", life: null, fund: kind === "device" ? 0 : null, to: kind === "device" ? "all" : null, split: null, pieces: [], buys: [] }, true);
        else open("cost", { id: newId("c"), name: "", cat: (kind === "wage" ? wageCat.value?.id : doc.value.cats.find((c) => c.id !== WAGES)?.id) || doc.value.cats[0]?.id || "", amount: "", every: 1, freq: "m", account: "", span: 0, people: 1, to: "all", split: null, pieces: [], gear: false }, true);
      };
      const thisMonth = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
      // a question of the page, answered in its own line
      const answers = reactive({});
      watch(() => s.data?.questions, (list) => { for (const x of list || []) answers[x.key] ||= { amount: "", every: x.every || 1 }; });
      const answer = async (x) => {
        const a = answers[x.key];
        if (x.kind !== "pay" && !(+a.amount > 0)) { toast("اكتب المبلغ أولًا", "error"); return; }
        if (await leave()) return act("cost_answer", { key: x.key, amount: a.amount || null, every: a.every }, x.kind === "pay" ? "حُفظت المدة" : "دخل في الحساب");
      };
      const asks = (x) => (x.kind === "wage" ? "كم أجر من يعمل على " + (x.names.length > 1 ? "الماكينات" : x.names[0]) + " في الشهر؟" : x.kind === "pay" ? "دفعت " + x.name + " " + dz(x.paid) + ". كم تغطي هذه الدفعة؟" : x.name === "الأجور" ? "كم مجموع الأجور في الشهر؟" : x.name + ": كم كانت آخر دفعة؟");
      const why = (x) => (x.kind === "wage" || x.name === "الأجور" ? "احسب أجرك أيضًا إن كنت تعمل بنفسك. دونه يظهر الثمن أقل من الحقيقة." : x.kind === "pay" ? "مثال: كراء دفعته مرة واحدة ويغطي سنة، اختر «سنة»." : "لا دفعة مسجّلة في «المال». ما تسجّله لاحقًا يُقرأ وحده.");
      // the wages category made with the page; the workshop may rename or delete it
      const wageCat = computed(() => doc.value?.cats.find((c) => c.id === WAGES));
      // the document as it would be once the draft is applied
      const applied = (forPreview) => {
        const out = clone(doc.value), d = draft.value;
        if (!d) return out;
        const key = isPlace(d) ? "places" : "costs", v = clone(d.v);
        if (forPreview && !v.name.trim()) v.name = "· " + v.id;
        if (forPreview && !isPlace(d) && v.to !== "all" && !v.to.length) v.to = "all";
        if (forPreview) { if (isPlace(d)) v.price = v.price || 0; else v.amount = v.amount || 0; }
        // works written in this card come with it, once it uses them
        const uses = v.split ? Object.keys(v.split) : Array.isArray(v.to) ? v.to : [];
        out.places.push(...d.works.filter((w) => uses.includes(w.id)));
        const i = out[key].findIndex((x) => x.id === v.id);
        if (i < 0) out[key].push(v); else out[key][i] = v;
        return out;
      };
      let timer, latest = 0;
      watch(() => draft.value && JSON.stringify(draft.value.v), (now) => {
        clearTimeout(timer);
        err.value = "";
        const request = ++latest;
        if (!now) return;
        timer = setTimeout(async () => {
          try {
            const out = await call("cost_preview", { data: JSON.stringify(applied(true)) }, true);
            if (request === latest) preview.value = out;
          } catch (e) { /* half-typed values: keep the last figures, saving reports the problem */ }
        }, 250);
      });
      onBeforeUnmount(() => clearTimeout(timer));

      const persist = async (next, message, approving) => {
        busy.value = true;
        try {
          s.data = await call("cost_save", { data: JSON.stringify(next), ...approving }, true);
          if (message) toast(message);
          return true;
        } finally { busy.value = false; }
      };
      // approvals and suggestions: the server writes them, the page only names them
      const act = async (method, args, message) => {
        busy.value = true;
        try { s.data = await call(method, { rev: doc.value.rev, ...args }, true); toast(message); return true; }
        catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      };
      const acceptAll = (rows) => act("cost_accept", { keys: JSON.stringify(rows.map((r) => r.key)) }, rows.length === 1 ? "دخل في الحساب" : "دخلت كلها في الحساب");
      const accept = async (rows) => (await leave()) && acceptAll(rows);
      const skip = async (row, message = "لن يُحسب. يعود من «تفاصيل الحساب»") => (await leave()) && act("cost_skip", { key: row.key }, message);
      const unskip = () => act("cost_skip", {}, "عادت الاقتراحات المخفية");
      const unapprove = async () => { if (await act("cost_unapprove", { place: draft.value.v.id }, "رجع الرقم السابق")) close(); };
      // hour prices complete enough to be used: whoever works there is paid in them
      const complete = computed(() => (doc.value?.places || []).filter((p) => { const n = saved.value.next.places[p.id]; return n.state !== "support" && n.rate && !n.noWage; }));
      const setOrders = async (on, asked) => {
        if (!(await leave())) return false;
        const again = on && s.data.orders.on;
        if (!asked && !(await ask(on ? "تُحسب الطلبات الجديدة بهذه الأرقام؟\nالطلبات السابقة لا تتغيّر." : "ترجع الطلبات الجديدة إلى الأرقام القديمة؟\nالطلبات السابقة لا تتغيّر.", { ok: on ? "استعملها" : "ارجع" }))) return false;
        const prices = on ? JSON.stringify(Object.fromEntries(complete.value.map((p) => [p.id, saved.value.next.places[p.id].rate]))) : null;
        return act("cost_orders", { on: on ? 1 : 0, prices }, again ? "حُدّثت الأرقام في الطلبات الجديدة" : on ? "الطلبات الجديدة تستعمل هذه الأرقام" : "رجعت الطلبات إلى القديم");
      };
      const save = async () => {
        const d = draft.value;
        if (d.kind !== "work") {
          const bad = !d.v.name.trim() ? "#cc-name" : !(typed(d.text) > 0) ? "#cc-amount" : null;
          if (bad) { err.value = bad === "#cc-name" ? "اكتب الاسم." : "اكتب المبلغ."; if (bad === "#cc-name") d.rename = !d.isNew; await nextTick(); document.querySelector(bad)?.focus(); return; }
        }
        if (isPlace(d) && (buy.name || buy.amount)) { err.value = "اضغط «سجّل» لما اشتريته، أو امسح الخانتين."; return; }
        try { await persist(applied(false), "حُفظ «" + d.v.name.trim() + "»"); close(); } catch (e) { err.value = e.message; }
      };
      const remove = async () => {
        const d = draft.value, next = clone(doc.value);
        if (isPlace(d)) {
          const only = [...next.costs, ...next.places].find((c) => c.id !== d.v.id && Array.isArray(c.to) && c.to.length === 1 && c.to[0] === d.v.id);
          if (only) { err.value = "«" + only.name + "» يخدم هذا العمل وحده. وجّهه إلى غيره أولًا."; return; }
        }
        if (!(await ask("حذف «" + d.v.name + "»؟\nلا يمس «المال» ولا الطلبات.", { ok: "حذف", danger: true }))) return;
        if (isPlace(d)) {
          next.places = next.places.filter((p) => p.id !== d.v.id);
          [...next.costs, ...next.places].forEach((c) => { if (Array.isArray(c.to)) c.to = c.to.filter((x) => x !== d.v.id); if (c.split && d.v.id in c.split) c.split = null; });
        } else next.costs = next.costs.filter((c) => c.id !== d.v.id);
        try { await persist(next, "حُذف"); close(); } catch (e) { err.value = e.message; }
      };
      const importOld = async () => {
        busy.value = true;
        try { s.data = await call("cost_import", {}, true); toast("نُقلت البيانات"); return true; }
        catch (e) { toast(e.message, "error"); } finally { busy.value = false; }
      };
      // assumptions shared by every place
      const RULES = ["life", "days", "keep", "open", "workPct", "machinePct"], rules = reactive({});
      watch(doc, (d) => { if (d) for (const k of RULES) rules[k] = d[k]; }, { immediate: true });
      const rulesChanged = computed(() => !!doc.value && RULES.some((k) => String(rules[k]) !== String(doc.value[k])));
      const saveRules = async () => { try { await persist({ ...clone(doc.value), ...rules }, "حُفظ"); } catch (e) { toast(e.message, "error"); } };
      // ---- the fund: what was bought for this machine
      const pickSpend = () => {
        const m = s.data.money.spend.find((x) => x.journal === buy.journal);
        if (m) Object.assign(buy, { name: m.name, amount: m.amount });
      };
      const spendChoices = computed(() => {
        const used = new Set((draft.value?.v.buys || []).map((b) => b.journal));
        return (s.data?.money.spend || []).filter((m) => !used.has(m.journal));
      });
      const addBuy = () => {
        const amount = +buy.amount;
        if (!buy.name.trim() || !(amount > 0)) { err.value = "اكتب ماذا اشتريت وكم دفعت."; return; }
        const linked = s.data.money.spend.find((x) => x.journal === buy.journal);
        draft.value.v.buys.push({ id: newId("b"), name: buy.name.trim(), amount, journal: buy.journal, date: linked?.date || new Date().toLocaleDateString("en-CA") });
        Object.assign(buy, { name: "", amount: "", journal: "" });
      };
      // ---- lists and figures
      const works = computed(() => (doc.value?.places || []).filter((p) => saved.value.next.places[p.id].state !== "support"));
      // a work is called by what it does; two machines of one kind keep their own names
      const WORK = { design: "التصميم", roll: "طباعة اللفّات", sheet: "الطباعة الرقمية", offset: "الأوفست", cut: "القص" };
      const workName = (p) => { const kind = saved.value.next.places[p.id]?.role; return WORK[kind] && works.value.filter((w) => saved.value.next.places[w.id].role === kind).length === 1 ? WORK[kind] : p.name; };
      const nameOf = (id) => { const p = doc.value.places.find((x) => x.id === id); return id === "all" ? "كل الورشة" : p ? workName(p) : draft.value?.works.find((x) => x.id === id)?.name || (id === draft.value?.v.id ? draft.value.v.name : ""); };
      // whom a line serves, as a list of works; "all" is the whole workshop
      const keysOf = (v, place) => (v.split ? Object.keys(v.split) : v.to === "all" ? ["all"] : v.to?.length ? v.to : place ? [saved.value.next.places[v.id]?.state === "support" || v.role === "support" ? "all" : v.id] : ["all"]);
      const who = (k, split) => (!split && sides.value.machines.length > 1 && k.length === sides.value.machines.length && k.every((x) => sides.value.machines.includes(x)) ? "كل الماكينات" : k.map((x) => nameOf(x) + (split ? " " + Math.round(split[x] * 10) / 10 + "٪" : "")).join("، "));
      // every line of the page once: wages, machines and what is paid for them, expenses
      const items = computed(() => {
        if (!doc.value) return [];
        const next = saved.value.next;
        return [...doc.value.costs.map((c) => {
          const read = next.readings[c.id], m = monthsOf("cost", c);
          return { id: c.id, kind: "cost", v: c, name: c.name, month: next.costs[c.id] || 0, group: c.gear ? "gear" : c.cat === WAGES ? "wage" : "bill", who: who(keysOf(c), c.split), pay: read ? read.amount * m : c.amount, when: next.over.includes(c.id) ? "رجع ثمنه" : (c.gear ? "يدوم " : "كل ") + long(m) };
        }), ...doc.value.places.filter((p) => p.price || next.places[p.id].fund).map((p) => {
          const n = next.places[p.id];
          return { id: p.id, kind: "gear", v: p, name: p.name, month: n.wear + n.fund, group: "gear", who: who(keysOf(p, true), p.split), pay: p.price, when: n.ended ? "رجع ثمنه" : "يدوم " + long(n.life) };
        })].sort((a, b) => b.month - a.month);
      });
      const listOf = (group) => items.value.filter((i) => i.group === group);
      const sumOf = (...groups) => items.value.reduce((a, i) => a + (groups.includes(i.group) ? i.month : 0), 0);
      // an hour in three parts: who works, what serves this work only, its share of the workshop
      const KINDS = [["wage", "أجر من يعمل"], ["own", "ما يخصه وحده"], ["shared", "نصيبه من الورشة"]];
      const partsOf = (n) => KINDS.map(([key, label]) => { const lines = (n?.lines || []).filter((l) => l.kind === key); return { key, label, lines, rate: lines.reduce((a, l) => a + l.rate, 0) }; });
      const orderRow = (w) => s.data.orders.rows.find((r) => r.key === saved.value.next.places[w.id].role);
      // the works shown large: what is sold by the hour first
      const main = computed(() => { const known = works.value.filter((w) => orderRow(w)); return (known.length ? known : works.value).slice(0, 4); });
      const rest = computed(() => works.value.filter((w) => !main.value.includes(w)));
      // old and new hour side by side, before anything changes in the orders
      const orderRows = computed(() => {
        const o = s.data.orders, kinds = o.rows.map((r) => r.key);
        return [...o.rows.map((r) => ({ key: r.key, label: r.label, old: r.now, next: r.offer ?? r.next, note: r.lacking.length ? "ينقص أجر من يعمل على " + r.lacking.join(" و") : !r.machines.length ? "بلا ماكينة هنا، يبقى على القديم" : r.machines.join("، ") })),
          ...works.value.filter((w) => !kinds.includes(saved.value.next.places[w.id].role)).map((w) => { const n = saved.value.next.places[w.id]; return { key: w.id, label: w.name, old: null, next: n.noWage ? null : n.rate, note: n.noWage ? "ينقصه الأجر" : "في «حساب عمل»" }; })];
      });
      const newer = computed(() => s.data.orders.on && complete.value.some((p) => Math.abs(saved.value.next.places[p.id].rate - (p.ok?.rate ?? -1)) > 0.01));
      const canUse = computed(() => !s.data.orders.noWages && s.data.orders.rows.some((r) => r.offer));
      // how a payment repeats, in words
      const rhythm = (x, span) => (x.payments === 1 && !span ? "دفعة واحدة، محسوبة لشهر" : x.every === 1 ? (x.payments === 1 ? "دفعة واحدة" : "متوسط " + monthCount(x.payments)) : "كل دفعة تغطي " + monthCount(x.every));
      const covers = (n) => (n >= 12 && n % 12 === 0 ? yearsOf(n) : monthCount(n));
      const proposed = (r) => (r.kind === "replace" ? "كتبتَ " + dz(r.was) + "، والمسجّل في «المال» غيره" : r.kind === "fund" ? r.note + "، بدل " + dz(r.was) : r.kind === "price" ? "كتبتَ " + dz(r.was) + ". " + r.note : r.read ? "من «المال»: " + rhythm(r.read) : r.note);

      // ---- one question at a time: what the program found, then what only the manager knows
      const later = reactive(new Set()), redo = ref([]), trail = ref([]), done = ref(0), pick = reactive({}), hours = reactive({}), hoursCalc = ref(null);
      const sides = computed(() => { const of = (want) => works.value.filter((w) => (saved.value.next.places[w.id].role === "design") === want).map((w) => w.id); return { design: of(true), machines: of(false) }; });
      const split = computed(() => sides.value.design.length > 0 && sides.value.machines.length > 0);
      const sideOf = (v) => { const same = (l) => Array.isArray(v.to) && v.to.length === l.length && l.every((x) => v.to.includes(x)); return v.to === "all" ? "all" : same(sides.value.design) ? "design" : same(sides.value.machines) ? "machines" : ""; };
      const SIDES = [["design", "التصميم فقط"], ["machines", "الماكينات فقط"], ["all", "الاثنان معًا"]];
      const cards = computed(() => {
        if (!doc.value) return [];
        const d = s.data, seen = new Set(doc.value.skip), out = [], add = (key, kind, more) => { if (!later.has(key)) out.push({ key, kind, ...more }); };
        const again = (key, kind, more) => { if (!redo.value.includes(key)) add(key, kind, more); };
        for (const key of redo.value) {
          if (key === "hours") out.push({ key, kind: "hours" });
          else { const c = doc.value.costs.find((x) => "who:" + x.id === key); if (c) out.push({ key, kind: "who", c }); }
        }
        if (d.canImport) add("import", "import");
        const found = (...kinds) => d.suggested.filter((r) => kinds.includes(r.kind));
        for (const r of found("merge")) add(r.key, "merge", { r });
        const news = found("add", "machine", "part").filter((r) => !later.has(r.key));
        if (news.length) add("news", "news", { rows: news });
        for (const r of found("price", "replace", "fund")) add(r.key, "fix", { r });
        for (const r of found("aim")) add(r.key, "aim", { r });
        for (const x of d.questions) add(x.key, "ask", { x });
        if (split.value) for (const c of doc.value.costs) if (c.cat === WAGES && c.to === "all" && !c.split && !seen.has("who:" + c.id)) again("who:" + c.id, "who", { c });
        if (works.value.some((w) => !seen.has("hours:" + w.id))) again("hours", "hours");
        if (canUse.value && (!d.orders.on || newer.value)) add("use", "use");
        return out;
      });
      const card = computed(() => cards.value[0]);
      // the question stays one line until it is opened
      const opened = ref(false);
      const left = computed(() => { const n = cards.value.length; return n === 1 ? "بقي سؤال واحد" : n === 2 ? "بقي سؤالان" : "بقيت " + n + (n <= 10 ? " أسئلة" : " سؤالًا"); });
      const brief = (c) => ({ import: () => "هل ننقل ما كتبته من قبل في الإعدادات؟", merge: () => "هل «" + c.r.other + "» و«" + c.r.name + "» شيء واحد؟", news: () => "وجد البرنامج أشياء دفعتها. أيها يخص الورشة؟", fix: () => "«" + c.r.name + "»: أي الرقمين صحيح؟",
        aim: () => "من يستعمل «" + c.r.name + "»؟", ask: () => asks(c.x), who: () => c.c.name + ": ما عمله؟", hours: () => "كم ساعة تعمل كل ماكينة في اليوم؟", use: () => "هل تستعمل هذه الأرقام في الطلبات الجديدة؟" })[c.kind]();
      const steps = computed(() => done.value + cards.value.length);
      // the question changes only once the server has kept the answer
      const next = async (work, key) => { if (await work) { done.value++; if (key) { trail.value.push(key); redo.value = redo.value.filter((x) => x !== key); } } };
      const wait = () => { later.add(card.value.key); redo.value = redo.value.filter((x) => x !== card.value?.key); };
      const back = () => { redo.value = [trail.value.pop(), ...redo.value]; done.value = Math.max(0, done.value - 1); };
      const review = () => { opened.value = true; done.value = 0; trail.value = []; later.clear(); redo.value = [...(split.value ? doc.value.costs.filter((c) => c.cat === WAGES).map((c) => "who:" + c.id) : []), ...(works.value.length ? ["hours"] : [])]; };
      const guard = async (work) => { try { return await work; } catch (e) { toast(e.message, "error"); return false; } };
      const takeNews = async () => {
        const rows = card.value.rows, take = rows.filter((r) => pick[r.key] !== false), leaveOut = rows.filter((r) => pick[r.key] === false);
        if (!(await leave()) || take.length && !(await acceptAll(take))) return false;
        for (const r of leaveOut) if (!(await act("cost_skip", { key: r.key }, "حُفظ اختيارك"))) return false;
        return true;
      };
      const setSide = async (c, side) => {
        if (!(await leave())) return false;
        const next = clone(doc.value), row = next.costs.find((x) => x.id === c.id);
        Object.assign(row, { to: side === "all" ? "all" : [...sides.value[side]], split: null });
        return (await guard(persist(next))) && act("cost_skip", { key: "who:" + c.id }, "حُفظ");
      };
      const DAY = computed(() => [...new Set([1, 2, 4, 6, 8, +doc.value.open])].sort((a, b) => a - b));
      watch(doc, () => { for (const w of works.value) hours[w.id] = +w.perDay; hoursCalc.value = null; });
      const withHours = () => { const next = clone(doc.value); for (const p of next.places) if (p.id in hours) p.perDay = +hours[p.id]; return next; };
      const hoursChanged = () => works.value.some((w) => +hours[w.id] !== +w.perDay);
      let hoursTimer, hoursLatest = 0;
      watch(hours, () => {
        clearTimeout(hoursTimer);
        const request = ++hoursLatest;
        if (!doc.value || !hoursChanged()) { hoursCalc.value = null; return; }
        hoursTimer = setTimeout(async () => {
          try { const out = await call("cost_preview", { data: JSON.stringify(withHours()) }, true); if (request === hoursLatest) hoursCalc.value = out; } catch (e) { /* a half-typed number: saving reports it */ }
        }, 200);
      });
      onBeforeUnmount(() => clearTimeout(hoursTimer));
      const hourNow = (w) => (hoursCalc.value || saved.value).next.places[w.id].rate;
      const saveHours = async () => {
        if (!(await leave())) return false;
        const key = "hours:" + works.value.map((w) => w.id).join(",");
        return (!hoursChanged() || (await guard(persist(withHours())))) && act("cost_skip", { key }, "حُفظت الساعات");
      };
      const outs = computed(() => { const o = s.data.outside; return [["السلعة والمواد", "تُحسب على كل طلب بقدر ما يستهلك", o.goods], ["التسبيقات", "تدخل بما اشتُري بها، لا بمبلغها", o.advance], ["أموال الشركاء", "تمويل، وليست تكلفة", o.fund]]; });
      const hidden = computed(() => doc.value.skip.filter((k) => !/^(nowage|who|hours):/.test(k)).length);
      const lost = computed(() => doc.value.costs.filter((c) => saved.value.next.lost.includes(c.id)).map((c) => c.name).join("، "));
      // the draft's own numbers
      const mine = computed(() => (isPlace(draft.value) ? calc.value?.next.places[draft.value.v.id] : null));
      const box = computed(() => (isPlace(draft.value) ? calc.value?.places[draft.value.v.id] : null)); // its breakdown fund
      const isWage = computed(() => draft.value?.kind === "cost" && draft.value.v.cat === WAGES);
      const monthly = computed(() => (draft.value?.kind === "cost" ? calc.value?.next.costs[draft.value.v.id] || 0 : mine.value ? mine.value.wear + mine.value.fund : 0));
      const changed = computed(() => dirty());
      // ---- the card: how much, for how long, for whom. One skeleton for wages, bills and equipment
      const kind = computed(() => { const d = draft.value; return !d || d.kind === "work" ? "" : d.kind === "gear" || d.v.gear ? "gear" : isWage.value ? "wage" : "bill"; });
      const LABELS = { wage: ["أجر جديد", "كم أجره؟", "كل كم؟", "ما عمله؟", "مثال: مصمم، عامل القص"], bill: ["فاتورة جديدة", "كم تدفع؟", "كل كم؟", "من يستعمله؟", "مثال: ماء، غاز"], gear: ["عتاد جديد", "كم ثمنه؟", "كم يدوم؟", "من يستعمله؟", "مثال: طابعة، هاتف، مكتب"] };
      const reading = computed(() => (draft.value?.kind === "cost" && draft.value.v.freq === "avg" ? calc.value?.next.readings[draft.value.v.id] : null));
      const last = computed(() => (draft.value?.kind === "cost" ? calc.value?.next.last[draft.value.v.id] : null));
      const months = () => Math.max(1, Math.round((+typed(draft.value.n) || 1) * draft.value.u));
      const setMonths = () => {
        const d = draft.value, m = months();
        if (d.kind === "gear") d.v.life = m === +doc.value.life ? null : m;
        else if (d.v.freq === "avg") d.v.span = m;
        else Object.assign(d.v, { every: m, freq: m > 1 || d.v.gear ? "n" : "m", ask: false });
      };
      const setText = (ev) => {
        const d = draft.value, el = ev.target, n = typed(el.value), tail = el.value.length - el.selectionStart;
        d.text = /[.٫]$|[.٫]\d*0$/.test(el.value) ? el.value : commas(n);
        el.value = d.text;
        el.selectionStart = el.selectionEnd = Math.max(0, d.text.length - tail);
        if (d.kind === "gear") return setPrice(n);
        d.v.amount = n;
        // a figure written over the one read from «المال» is the one that counts
        if (reading.value) { const m = months(); Object.assign(d.v, { freq: m > 1 ? "n" : "m", every: m, account: "", span: 0 }); }
      };
      const readBooks = () => { const v = draft.value.v; Object.assign(v, { freq: "avg", account: last.value.account, span: months(), every: 1 }); };
      watch(reading, (r) => { if (r && draft.value) draft.value.text = commas(Math.round(r.amount * months())); });
      const own = computed(() => draft.value?.kind === "gear" && draft.value.isNew && draft.value.v.role !== "support");
      const setOwn = (on) => { const d = draft.value, touched = d.touched; Object.assign(d.v, on ? { role: "", to: null, split: null } : { role: "support", to: "all", split: null }); if (!touched) setPct(on ? 10 : 0); };
      const toggle = (id) => {
        const d = draft.value, v = d.v;
        if (own.value) { if (id === v.id) return setOwn(false); setOwn(false); }
        const now = keysOf(v, isPlace(d)).filter((x) => x !== "all"), to = id === "all" ? [] : now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
        v.split = null;
        v.to = !to.length ? "all" : to.length === 1 && to[0] === v.id ? null : to;
      };
      const openMenu = async () => { const d = draft.value; d.menu = !d.menu; if (d.menu) d.name = d.kind === "gear" && d.isNew && !own.value ? d.v.name : ""; };
      const addWork = async () => {
        const d = draft.value, name = d.name.trim(), same = (x) => x.trim().toLowerCase() === name.toLowerCase();
        if (!name) { document.getElementById("cc-work")?.focus(); return; }
        const known = choices.value.find((c) => same(c.name));
        // a new machine that does a work of its own: the work is the machine itself
        if (d.kind === "gear" && d.isNew && (same(d.v.name) || !d.v.name.trim())) { d.v.name ||= name; setOwn(true); }
        else if (known) { if (!keys.value.includes(known.id)) toggle(known.id); }
        else {
          const w = { id: newId("p"), name, price: 0, bought: thisMonth(), perDay: Math.min(2, +doc.value.open), role: "", life: null, fund: 0, to: null, split: null, pieces: [], buys: [] };
          d.works.push(w);
          toggle(w.id);
        }
        Object.assign(d, { menu: false, name: "" });
      };
      const rename = async () => { draft.value.rename = true; await nextTick(); document.getElementById("cc-name")?.select(); };
      const showRep = async () => { draft.value.rep = true; await nextTick(); document.getElementById("cc-rep")?.select(); };
      const escape = () => { const d = draft.value; if (d.menu) d.menu = false; else if (d.rename && d.v.name.trim()) d.rename = false; else leave(); };
      const outside = (ev) => { if (draft.value?.menu && !ev.target.closest(".cc-who")) draft.value.menu = false; };
      const day = (d) => { const [, m, x] = d.split("-").map(Number); return x + " " + MONTHS[m - 1]; };
      // the result beside the fields
      const facts = computed(() => {
        const d = draft.value, out = [];
        if (!d || !mine.value && d.kind === "gear") return out;
        if (d.kind === "gear") out.push({ label: mine.value.ended ? "رجع ثمنه، نترك " + doc.value.keep + "٪ للبديل" : "ثمنه على " + long(mine.value.life), value: dz(mine.value.wear) }, { label: "للأعطال", value: dz(mine.value.fund), rep: true });
        const k = keys.value.filter((x) => x !== "all"), hour = isWage.value ? monthly.value / (+d.v.people || 1) / calc.value.next.personHours : inHour.value[0]?.rate;
        if (monthly.value && hour && !d.v.split) out.push({ label: isWage.value ? "كل ساعة من وقته" : k.length === 1 ? "كل ساعة " + nameOf(k[0]) : "كل ساعة عمل", value: small(hour) });
        return out;
      });
      // what this line puts in the hour of each work, and the hours that would change
      const inHour = computed(() => (draft.value && calc.value ? Object.entries(calc.value.next.places).map(([id, n]) => ({ id, name: nameOf(id) || draft.value.v.name || "هذه الماكينة", rate: n.lines.filter((l) => l.id === draft.value.v.id).reduce((a, l) => a + l.rate, 0) })).filter((x) => x.rate > 0) : []));
      const small = (v) => (v < 100 ? (Math.round(v * (v < 10 ? 100 : 10)) / (v < 10 ? 100 : 10)).toLocaleString("en-US") : money(Math.round(v)).replace(" دج", "")) + " دج";
      const setPct = (n) => { const d = draft.value; d.pct = Math.max(0, +n || 0); d.v.fund = d.pct === 10 ? null : Math.round((+d.v.price || 0) * d.pct / 12) / 100; };
      const setPrice = (n) => { draft.value.v.price = n; if (draft.value.v.fund != null) setPct(draft.value.pct); };
      // whom it serves
      const keys = computed(() => (draft.value && draft.value.kind !== "work" ? keysOf(draft.value.v, isPlace(draft.value)) : []));
      const choices = computed(() => { const d = draft.value; return [...(own.value ? [{ id: d.v.id, name: d.v.name || "هذه الماكينة" }] : []), ...works.value.map((w) => ({ id: w.id, name: workName(w) })), ...(d?.works || []).map((w) => ({ id: w.id, name: w.name }))]; });
      const weights = computed(() => {
        const v = draft.value.v;
        if (v.split) return v.split;
        const h = keys.value.map((x) => calc.value.next.places[x]?.hours || 0), t = h.reduce((a, b) => a + b, 0) || 1;
        return Object.fromEntries(keys.value.map((x, i) => [x, h[i] / t * 100]));
      });
      const setShare = (id, n) => {
        const w = weights.value, others = keys.value.filter((x) => x !== id), mineNow = Math.min(100, Math.max(0, +n || 0)), rest = others.reduce((a, x) => a + w[x], 0);
        const out = { [id]: mineNow };
        others.forEach((x) => { out[x] = (rest ? w[x] / rest : 1 / others.length) * (100 - mineNow); });
        draft.value.v.split = Object.fromEntries(keys.value.map((x) => [x, out[x]]));
        draft.value.v.to = keys.value.includes("all") ? "all" : [...keys.value];
      };
      const bought = computed({
        get: () => { const [y, m] = draft.value.v.bought.split("-").map(Number); return { y, m }; },
        set: () => {},
      });
      const setBought = (key, value) => {
        const v = { ...bought.value, [key]: +value };
        draft.value.v.bought = v.y + "-" + String(v.m).padStart(2, "0");
      };
      const years = computed(() => {
        const now = new Date().getFullYear(), have = draft.value ? bought.value.y : now;
        return Array.from({ length: Math.max(12, now - have + 1) }, (_, i) => now - i);
      });
      return { keepFocus, ROLES, MONTHS, SIDES, DAY, LABELS, covers, monthName, dz, small, s, doc, saved, answers, answer, asks, why, accept, skip, unskip, unapprove, setOrders, works, main, workName, partsOf, orderRows, newer, proposed, outs, lost, listOf, sumOf,
        cards, card, steps, done, next, wait, back, trail, later, review, pick, takeNews, sideOf, setSide, hours, hourNow, saveHours, hidden, opened, left, brief,
        draft, busy, err, buy, load, select, addNew, leave, save, remove, importOld, rules, rulesChanged, saveRules, pickSpend, spendChoices, addBuy, box, changed, mine, isWage, monthly, setPct, keys, choices, weights, setShare, bought, setBought, years,
        kind, reading, last, setMonths, setText, readBooks, toggle, openMenu, addWork, rename, showRep, escape, outside, day, facts, who };
    },
    template: `
  <div class="money-page costing">
    <header class="fm-band">
      <Icon name="tag" :size="21"/><div class="fm-title" data-guide-launcher><h1><button type="button" title="رجوع إلى أول الصفحة" @click="leave()">التسعير</button></h1></div>
    </header>
    <div class="fm-bar"><PricingTabs current="costs" :before="leave"/></div>
    <div class="money-body cz">
      <div v-if="s.error" class="alert error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ التحميل…</div>
      <template v-else>
        <section v-if="main.length" id="ce-hour" class="fm-card cz-res" aria-label="ثمن الساعة">
          <button v-for="w in main" :key="w.id" type="button" title="اضغط لترى حسابه" @click="select('work', w)"><small>{{ 'ساعة ' + workName(w) + ' تكلّفك' }}</small><b>{{ saved.next.places[w.id].rate ? dz(saved.next.places[w.id].rate) : '—' }}</b><small v-if="saved.next.places[w.id].noWage" class="w">دون أجر من يعمل</small></button>
          <p>إذا بعت الساعة بأقل من هذا الرقم، فأنت تخسر.</p>
        </section>
        <section v-if="card && !opened" id="ce-step" class="fm-card cc-ask"><b>{{ left }}: {{ brief(card) }}</b><button type="button" class="cl-btn" @click="opened = true">أجب الآن</button></section>
        <section v-else-if="!card && works.length" id="ce-step" class="fm-card cc-ask"><b>{{ later.size ? 'بقيت أسئلة أجّلتها.' : s.data.orders.on && !newer ? 'الطلبات الجديدة تستعمل هذه الأرقام.' : 'الطلبات ما زالت على الأرقام السابقة.' }}<small v-if="s.data.orders.noWages">أضف أجر من يعمل، ثم تستعملها في الطلبات.</small></b>
          <button v-if="later.size" type="button" class="cl-btn" @click="later.clear(); opened = true">أكمل الأسئلة</button><button type="button" class="cl-btn" @click="review">راجع إجاباتي</button><button v-if="s.data.orders.on" type="button" class="cl-btn" :disabled="busy" @click="setOrders(false)">ارجع إلى الأرقام القديمة</button></section>
        <section v-else id="ce-step" class="fm-card cz-step">
          <template v-if="card">
            <div class="cz-dots"><i v-for="n in Math.min(steps, 12)" :key="n" :class="{on: n <= Math.ceil((done + 1) * Math.min(steps, 12) / steps)}"></i><span>سؤال {{ done + 1 }} من {{ steps }}</span></div>
            <template v-if="card.kind === 'import'">
              <h2>عندك ماكينات ومصاريف كتبتها من قبل في الإعدادات. هل ننقلها؟</h2><p>لا تكتبها مرة أخرى.</p>
              <div class="cz-ans"><button type="button" class="cl-btn primary" :disabled="busy" @click="next(importOld())">نعم، انقلها</button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </template>
            <template v-else-if="card.kind === 'merge'">
              <h2>{{ card.r.paid ? 'دفعت «' + card.r.other + '» على مرتين. هل هي ماكينة واحدة؟' : 'هل «' + card.r.other + '» و«' + card.r.name + '» شيء واحد؟' }}</h2>
              <p>{{ card.r.paid ? dz(card.r.paid[0]) + ' ثم ' + dz(card.r.paid[1]) + ' («' + card.r.name + '»). إن كانت واحدة، يصير ثمنها ' + dz(card.r.amount) + '.' : 'إن كان نعم، يُحسب مرة واحدة بثمن ' + dz(card.r.amount) + '.' }}</p>
              <div class="cz-ans"><button type="button" class="cl-btn" :disabled="busy" @click="next(accept([card.r]))">نعم، شيء واحد</button><button type="button" class="cl-btn" :disabled="busy" @click="next(skip(card.r, 'حُفظ: هما شيئان'))">لا، شيئان</button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </template>
            <template v-else-if="card.kind === 'news'">
              <h2>{{ card.rows.length === 1 ? 'وجد البرنامج شيئًا دفعته. هل يخص الورشة؟' : 'وجد البرنامج أشياء دفعتها. أيها يخص الورشة؟' }}</h2><p>أزل العلامة عمّا لا يخص الورشة، ثم اضغط «احسبها».</p>
              <div class="cz-news"><label v-for="r in card.rows" :key="r.key"><input type="checkbox" :checked="pick[r.key] !== false" @change="pick[r.key] = $event.target.checked"><span><b>{{ r.name }}</b><small>{{ proposed(r) }}</small></span><b>{{ dz(r.total || r.amount) }}</b></label></div>
              <div class="cz-ans"><button type="button" class="cl-btn primary" :disabled="busy" @click="next(takeNews())">احسبها</button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </template>
            <template v-else-if="card.kind === 'fix'">
              <h2>«{{ card.r.name }}»: أي الرقمين صحيح؟</h2><p>{{ proposed(card.r) }}</p>
              <div class="cz-ans"><button type="button" class="cl-btn" :disabled="busy" @click="next(accept([card.r]))">{{ dz(card.r.amount) }}<small>{{ card.r.kind === 'price' ? 'ما دفعته' : 'المسجّل، في الشهر' }}</small></button><button type="button" class="cl-btn" :disabled="busy" @click="next(skip(card.r, 'بقي الرقم كما هو'))">{{ dz(card.r.was) }}<small>{{ card.r.kind === 'price' ? 'ما كتبته' : 'المحسوب الآن، في الشهر' }}</small></button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </template>
            <template v-else-if="card.kind === 'aim'">
              <h2>{{ card.r.shared ? 'هل تستعمل «' + card.r.name + '» لاستقبال الزبائن أيضًا؟' : 'هل «' + card.r.name + '» يشغّل الماكينات فقط؟' }}</h2>
              <p>{{ card.r.shared ? 'إن كان نعم، يُحسب 70٪ منه على التصميم و30٪ على كل الورشة.' : 'إن كان نعم، يُحسب ثمنه على الماكينات وحدها، لا على التصميم.' }}</p>
              <div class="cz-ans"><button type="button" class="cl-btn" :disabled="busy" @click="next(accept([card.r]))">نعم</button><button type="button" class="cl-btn" :disabled="busy" @click="next(skip(card.r, 'بقي كما هو'))">{{ card.r.shared ? 'لا، للتصميم فقط' : 'لا، لكل الورشة' }}</button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </template>
            <form v-else-if="card.kind === 'ask'" @submit.prevent="next(answer(card.x))">
              <h2>{{ asks(card.x) }}</h2><p>{{ why(card.x) }}</p>
              <template v-if="answers[card.x.key]">
                <label v-if="card.x.kind !== 'pay'" class="cz-amt"><input class="input" type="number" min="0" step="any" v-model="answers[card.x.key].amount" placeholder="المبلغ" :aria-label="asks(card.x)"><span>دج</span></label>
                <div v-if="card.x.kind === 'pay' || card.x.kind === 'missing' && card.x.name !== 'الأجور'" class="ce-chips"><button v-for="n in [1, 2, 3, 6, 12].concat(card.x.kind === 'pay' ? [60] : [])" :key="n" type="button" class="ce-chip" :class="{on: answers[card.x.key].every === n}" :aria-pressed="answers[card.x.key].every === n" @click="answers[card.x.key].every = n">{{ n === 60 ? 'مرة واحدة' : n === 1 ? 'شهر' : covers(n) }}</button></div>
              </template>
              <div class="cz-ans"><button type="submit" class="cl-btn primary" :disabled="busy">احفظ</button><button v-if="card.x.kind !== 'pay'" type="button" class="cl-btn" :disabled="busy" @click="next(skip(card.x, 'حُفظ'))">{{ card.x.kind === 'wage' ? 'لا أجر لأحد' : 'لا أدفع هذا' }}</button><button type="button" class="cz-later" @click="wait">لاحقًا</button></div>
            </form>
            <template v-else-if="card.kind === 'who'">
              <h2>{{ card.c.name }}: ما عمله؟</h2><p>أجره {{ dz(saved.next.costs[card.c.id]) }} في الشهر. يدخل في ثمن العمل الذي يقوم به فقط.</p>
              <div class="cz-ans"><button v-for="o in SIDES" :key="o[0]" type="button" class="cl-btn" :class="{on: trail.length && sideOf(card.c) === o[0]}" :disabled="busy" @click="next(setSide(card.c, o[0]), card.key)">{{ o[1] }}</button></div>
            </template>
            <template v-else-if="card.kind === 'hours'">
              <h2>كم ساعة يعمل كل واحد في اليوم العادي؟</h2><p>اختر الأقرب. إذا كتبت ساعات أكثر من الحقيقة، ظهر الثمن أقل من الحقيقة وخسرت.</p>
              <div v-for="w in works" :key="w.id" class="cz-hr"><b>{{ workName(w) }}</b><div class="ce-chips"><button v-for="n in DAY" :key="n" type="button" class="ce-chip" :class="{on: +hours[w.id] === n}" :aria-pressed="+hours[w.id] === n" @click="hours[w.id] = n">{{ n }}</button><input class="input" type="number" min="0.25" max="24" step="any" placeholder="غيره" :value="DAY.includes(+hours[w.id]) ? '' : hours[w.id]" :aria-label="'ساعات ' + workName(w)" @change="+$event.target.value > 0 && (hours[w.id] = +$event.target.value)"></div><span>ثمن الساعة <b>{{ dz(hourNow(w)) }}</b></span></div>
              <div class="cz-ans"><button type="button" class="cl-btn primary" :disabled="busy" @click="next(saveHours(), 'hours')">التالي</button></div>
            </template>
            <template v-else-if="card.kind === 'use'">
              <h2>{{ s.data.orders.on ? 'تغيّرت التكلفة. هل تستعمل الأرقام الجديدة في الطلبات؟' : 'هل تستعمل هذه الأرقام في الطلبات الجديدة؟' }}</h2><p>الطلبات المحفوظة لا تتغيّر، ويمكنك الرجوع في أي وقت.</p>
              <div class="cz-cmp"><small>ثمن الساعة</small><small>المستعمل اليوم</small><small>الجديد</small><template v-for="r in orderRows.filter((r) => r.old != null)" :key="r.key"><span>{{ r.label }}</span><span>{{ dz(r.old) }}</span><b>{{ r.next ? dz(r.next) : 'يبقى كما هو' }}</b></template></div>
              <div class="cz-ans"><button type="button" class="cl-btn primary" :disabled="busy" @click="next(setOrders(true, true))">نعم، استعملها</button><button type="button" class="cl-btn" @click="wait">ليس الآن</button></div>
            </template>
            <button v-if="trail.length" type="button" class="cz-back" :disabled="busy" @click="back">السؤال السابق</button>
          </template>
          <template v-else><h2>أضف أول ماكينة</h2><p>بعدها يحسب البرنامج كم تكلّفك ساعتها.</p><div class="cz-ans"><button type="button" class="cl-btn primary" @click="addNew('place')">أضف ماكينة</button></div></template>
        </section>
        <div v-if="lost" class="alert warn">لم يُوزَّع بعد: {{ lost }}. أضف ماكينة لها ثمن ساعة.</div>
        <section class="fm-card cc-eq" aria-label="تكلفة الورشة في الشهر"><div><small>أجور وفواتير</small><b>{{ dz(sumOf('wage', 'bill')) }}</b><p>تدفعها وتتكرر</p></div><i>+</i><div><small>نصيب الشهر من العتاد</small><b>{{ dz(sumOf('gear')) }}</b><p>اشتريته ويدوم سنوات</p></div><i>=</i><div class="t"><small>تكلفة الورشة في الشهر</small><b>{{ dz(saved.next.total) }}</b><p>منها يُحسب ثمن الساعة</p></div></section>
        <div id="ce-costs" class="cc-two">
          <section v-for="side in [{title: 'تدفعه ويتكرر', parts: [['wage', 'الأجور', 'أضف أجرًا', 'wage'], ['bill', 'الفواتير', 'أضف فاتورة', 'cost']]}, {title: 'اشتريته ويدوم', parts: [['gear', '', 'أضف عتادًا', 'device']]}]" :key="side.title" class="fm-card">
            <div class="cc-hd"><h2>{{ side.title }}</h2><button v-if="side.parts.length === 1" type="button" class="cl-btn" @click="addNew(side.parts[0][3])">{{ side.parts[0][2] }}</button></div>
            <template v-for="p in side.parts" :key="p[0]"><div v-if="p[1]" class="cc-sub"><h3>{{ p[1] }}</h3><button type="button" class="cl-btn" @click="addNew(p[3])">{{ p[2] }}</button></div>
              <button v-for="i in listOf(p[0])" :key="i.kind + i.id" type="button" class="cc-rw" @click="select(i.kind, i.v)"><span><b>{{ i.name }}</b><small v-if="i.who !== i.name">{{ i.who }}</small></span><span>{{ dz(i.pay) }}<small>{{ i.when }}</small></span><b>{{ dz(i.month) }}</b></button>
              <p v-if="!listOf(p[0]).length" class="ce-hint">لا شيء بعد.</p></template>
          </section>
        </div>
        <details class="fm-card cx-out cz-more"><summary>تفاصيل الحساب<span>لا تحتاجها كل يوم</span></summary>
          <div class="cz-det">
            <section><h3>ثمن الساعة، عملًا عملًا</h3><button v-for="w in works" :key="w.id" type="button" class="cz-i" @click="select('work', w)"><span><b>{{ workName(w) }}</b><small>{{ partsOf(saved.next.places[w.id]).filter((k) => k.rate).map((k) => k.label + ' ' + small(k.rate)).join('، ') }}</small></span><b>{{ dz(saved.next.places[w.id].rate) }}</b></button>
              <h3>الحبر والسرعة</h3>
              <div v-for="i in s.data.ink" :key="i.name" class="cz-i"><span><b>{{ 'حبر ' + i.name }}</b><small>{{ i.pending || !i.rate ? 'يكتمل القياس بعد تبديل كل لون مرة' : 'من ' + i.cycles + ' تبديل للقارورات' }}</small></span><b>{{ i.rate ? dz(i.rate) + ' للمتر المربع' : '—' }}</b></div>
              <div v-if="!s.data.ink.length" class="cz-i"><span><b>الحبر</b><small>سجّل كل قارورة تركّبها في المخزون</small></span><b>—</b></div>
              <div class="cz-i"><span><b>سرعة طباعة اللفّات</b><small>الجودة العادية. العالية 10 والاقتصادية 20</small></span><b>14 م² في الساعة</b></div>
              <h3>ما لا يدخل في ثمن الساعة</h3>
              <div v-for="o in outs" :key="o[0]" class="cz-i"><span><b>{{ o[0] }}</b><small>{{ o[1] }}</small></span><b>{{ o[2] ? dz(o[2]) : '' }}</b></div>
              <div v-if="hidden" class="cz-i"><span><b>ما أخفيته</b><small>{{ hidden === 1 ? 'بند واحد' : hidden === 2 ? 'بندان' : hidden + (hidden <= 10 ? ' بنود' : ' بندًا') }}</small></span><button type="button" class="cl-btn sm" :disabled="busy" @click="unskip">أظهرها</button></div>
            </section>
            <section><h3>طريقة الحساب</h3><div class="ce-form">
                <p class="ce-ex">ثمن الساعة = تكلفة الشهر ÷ الساعات المنتجة + أجر من يعمل. القيم التالية معتادة في المطابع، وتعمل دون أن تغيّرها.</p>
                <label class="ce-f">الدوام في اليوم<span class="ce-unit"><input class="input" type="number" min="1" max="24" step="any" v-model="rules.open"><span>ساعة</span></span></label>
                <label class="ce-f">أيام العمل في الشهر<span class="ce-unit"><input class="input" type="number" min="1" max="31" v-model="rules.days"><span>يومًا</span></span></label>
                <div class="ce-2"><label class="ce-f">المنتج من وقت الماكينة %<input class="input" type="number" min="10" max="100" v-model="rules.machinePct"></label>
                <label class="ce-f">المنتج من وقت المصمم %<input class="input" type="number" min="10" max="100" v-model="rules.workPct"></label></div>
                <label class="ce-f">عمر الماكينة المعتاد<span class="ce-unit"><input class="input" type="number" min="1" max="600" v-model="rules.life"><span>شهرًا</span></span></label>
                <label class="ce-f">بعد انتهاء العمر نحسب للبديلة<span class="ce-unit"><input class="input" type="number" min="0" max="100" v-model="rules.keep"><span>%</span></span></label>
                <button v-if="rulesChanged" type="button" class="cl-btn primary" :disabled="busy" @click="saveRules">حفظ</button>
            </div></section>
          </div>
        </details>
      </template>
    </div>
    <div v-if="draft" class="overlay cz-ov" @click.self="leave" @click="outside" @keydown.esc.stop.prevent="escape" @keydown.tab="keepFocus">
      <section v-if="draft.kind === 'work'" class="sheet dialog-surface cz-dlg" role="dialog" aria-modal="true" aria-labelledby="cz-h">
        <header class="sh-head"><h2 id="cz-h">{{ 'ساعة ' + workName(draft.v) }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
        <form id="cz-f" class="ce-form" @submit.prevent="save">
          <div class="ce-res"><span><b>تكلّفك الساعة</b><small v-if="mine.noWage">دون أجر من يعمل عليها</small></span><b>{{ mine.rate ? dz(mine.rate) : '—' }}</b></div>
          <div class="ce-f">كم ساعة تعمل في اليوم العادي؟<div class="ce-chips"><button v-for="n in DAY" :key="n" type="button" class="ce-chip" :class="{on: +draft.v.perDay === n}" :aria-pressed="+draft.v.perDay === n" @click="draft.v.perDay = n">{{ n }}</button><input class="input" type="number" min="0.25" max="24" step="any" placeholder="غيره" aria-label="ساعات أخرى" :value="DAY.includes(+draft.v.perDay) ? '' : draft.v.perDay" @change="+$event.target.value > 0 && (draft.v.perDay = +$event.target.value)"></div></div>
          <div v-for="k in partsOf(mine)" :key="k.key" v-show="k.rate || k.key === 'wage'" class="cx-sec"><h3><span>{{ k.label }}</span><b v-if="k.rate">{{ small(k.rate) }}</b><i v-else class="ce-tag w">ينقص</i></h3>
            <div v-for="l in k.lines" :key="l.id" class="ce-ln"><button type="button" @click="select(doc.costs.some((c) => c.id === l.id) ? 'cost' : 'gear', doc.costs.find((c) => c.id === l.id) || doc.places.find((p) => p.id === l.id))">{{ l.name }}</button><span>{{ small(l.rate) }}</span></div></div>
          <details class="ce-more"><summary>خيارات أخرى</summary><div class="ce-form in">
            <label class="ce-f">الاسم<input class="input" v-model="draft.v.name"></label>
            <label class="ce-f">ماذا تفعل؟<select class="input" v-model="draft.v.role"><option value="">{{ mine?.guessed ? 'حسب اسمها: ' + ROLES[mine.role] : 'حسب اسمها' }}</option><option v-for="(name, k) in ROLES" :key="k" :value="k">{{ name }}</option></select></label>
            <button v-if="draft.v.ok && !changed" type="button" class="cl-btn ce-del" :disabled="busy" @click="unapprove">تراجع عن اعتماد {{ dz(draft.v.ok.rate) }}</button></div></details>
          <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
        </form>
        <footer class="sh-foot btn-row"><button type="submit" form="cz-f" class="cl-btn primary" :disabled="busy || !changed">احفظ</button><button type="button" class="cl-btn" @click="leave">إلغاء</button><span class="spacer"></span><button type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></footer>
      </section>
      <section v-else class="sheet dialog-surface cz-dlg cc" role="dialog" aria-modal="true" :aria-label="draft.isNew ? LABELS[kind][0] : draft.v.name">
        <header class="sh-head"><input v-if="draft.rename" id="cc-name" class="input" v-model="draft.v.name" maxlength="100" aria-label="الاسم" @keydown.enter.prevent="draft.v.name.trim() && (draft.rename = false)"><h2 v-else>{{ draft.isNew ? LABELS[kind][0] : draft.v.name }}</h2>
          <button v-if="!draft.isNew && !draft.rename" type="button" class="ce-x" aria-label="تعديل الاسم" title="تعديل الاسم" @click="rename"><Icon name="edit" :size="17"/></button><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="17"/></button></header>
        <div class="cc-bd"><form id="cz-f" class="cc-fm" novalidate @submit.prevent="save">
          <div v-if="draft.isNew" class="cc-f w"><label for="cc-name">الاسم</label><div class="cc-bx"><input id="cc-name" v-model="draft.v.name" maxlength="100" autocomplete="off" :placeholder="LABELS[kind][4]"></div></div>
          <div class="cc-f"><label for="cc-amount">{{ LABELS[kind][1] }}</label><div class="cc-bx"><input id="cc-amount" inputmode="decimal" autocomplete="off" placeholder="0" :value="draft.text" @input="setText"><span>دج</span></div></div>
          <div class="cc-f"><label for="cc-n">{{ LABELS[kind][2] }}</label><div class="cc-bx"><input id="cc-n" inputmode="decimal" autocomplete="off" v-model="draft.n" @input="setMonths"><select v-model="draft.u" aria-label="الوحدة" @change="setMonths"><option :value="1">شهر</option><option :value="12">سنة</option></select></div></div>
          <div class="cc-f w cc-who"><span id="cc-l">{{ LABELS[kind][3] }}</span><button type="button" class="cc-pk" aria-labelledby="cc-l" :aria-expanded="draft.menu" @click="openMenu"><span>{{ who(keys, draft.v.split) }}</span><Icon name="down" :size="16"/></button>
            <div v-if="draft.menu" class="cc-mn"><button type="button" :class="{on: keys.includes('all')}" :aria-pressed="keys.includes('all')" @click="toggle('all')"><i><Icon name="check" :size="13"/></i>كل الورشة</button>
              <div class="gd"><button v-for="c in choices" :key="c.id" type="button" :class="{on: keys.includes(c.id)}" :aria-pressed="keys.includes(c.id)" @click="toggle(c.id)"><i><Icon name="check" :size="13"/></i>{{ c.name }}</button></div>
              <div class="nw"><input id="cc-work" v-model="draft.name" maxlength="100" placeholder="عمل جديد" aria-label="اسم عمل جديد" @keydown.enter.prevent="addWork"><button type="button" @click="addWork">أضف</button></div></div></div>
          <details v-if="!draft.isNew && (draft.kind === 'gear' || draft.v.pieces?.length > 1 || +draft.v.people > 1 || keys.length > 1 && !isWage)" :key="draft.v.id" class="ce-more w"><summary>خيارات أخرى</summary><div class="ce-form in">
            <div v-if="draft.kind === 'gear'" class="ce-f">متى اشتريته؟<span class="ce-2">
              <select class="input" aria-label="الشهر" :value="bought.m" @change="setBought('m', $event.target.value)"><option v-for="(m, i) in MONTHS" :key="i" :value="i + 1">{{ m }}</option></select>
              <select class="input" aria-label="السنة" :value="bought.y" @change="setBought('y', $event.target.value)"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></span></div>
            <label v-if="isWage && +draft.v.people > 1" class="ce-f">كم عاملًا في هذا المبلغ؟<input class="input" type="number" min="1" max="500" v-model="draft.v.people"></label>
            <div v-if="keys.length > 1 && !isWage" class="cx-sec"><h3>نصيب كل عمل</h3><label v-for="k in keys" :key="k" class="cx-pc"><span>{{ who([k]) }}</span><input class="input" type="number" min="0" max="100" step="any" :value="Math.round(weights[k] * 10) / 10" @change="setShare(k, $event.target.value)"><span>٪</span></label></div>
            <div v-if="draft.v.pieces?.length > 1" class="cx-sec"><h3>دفعاته</h3><div v-for="b in draft.v.pieces" :key="b.key" class="ce-ln"><span>{{ b.name }}</span><b>{{ dz(b.amount) }}</b></div></div>
            <div v-if="draft.kind === 'gear' && (mine.fund || draft.v.buys.length)" class="cx-sec"><h3>صندوق الأعطال<b v-if="box">{{ box.balance < 0 ? 'ناقص ' : '' }}{{ dz(Math.abs(box.balance)) }}</b></h3>
              <small v-if="box" class="ce-ex">جُمع {{ dz(box.saved) }}، وصُرف {{ dz(box.spent) }}. رقم للمتابعة، والمال نفسه يبقى في صندوق المحل.</small>
              <div v-for="(b, i) in draft.v.buys" :key="b.id" class="ce-buy"><span>{{ b.name }}<small>{{ monthName(b.date) }}{{ b.journal ? ' · من «المال»' : '' }}</small></span><b>{{ dz(b.amount) }}</b><button type="button" class="ce-x" :aria-label="'حذف ' + b.name" @click="draft.v.buys.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
              <small class="ce-ex">اشتريت لها قطعة؟ اخترها من «المال» أو اكتبها، وتُخصم من الصندوق.</small>
              <select v-if="spendChoices.length" class="input" v-model="buy.journal" aria-label="اختر من المال" @change="pickSpend"><option value="">اختر دفعة مسجلة في «المال» (اختياري)</option><option v-for="m in spendChoices" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select>
              <div class="ce-new"><input class="input" v-model="buy.name" placeholder="ماذا اشتريت؟" aria-label="ماذا اشتريت" @keydown.enter.prevent="addBuy"><input class="input" type="number" min="0" step="any" v-model="buy.amount" :readonly="!!buy.journal" placeholder="كم؟" aria-label="المبلغ" @keydown.enter.prevent="addBuy"><button type="button" class="cl-btn" @click="addBuy">سجّل</button></div>
            </div></div></details>
          <span v-if="err" class="ce-err w" role="alert">{{ err }}</span>
        </form>
        <aside class="cc-rs" aria-live="polite"><small>يكلّفك في الشهر</small><b>{{ monthly ? dz(monthly) : '—' }}</b>
          <dl><div v-for="f in facts" :key="f.label"><template v-if="f.rep && draft.rep"><dt>{{ f.label }}</dt><dd><input id="cc-rep" inputmode="decimal" :value="draft.pct" aria-label="نسبة الأعطال في السنة" @change="setPct($event.target.value); draft.touched = true; draft.rep = false" @keydown.enter.prevent="$event.target.blur()"> ٪ من ثمنه في السنة</dd></template>
            <template v-else><dt>{{ f.label }}<button v-if="f.rep" type="button" @click="showRep">غيّر</button></dt><dd>{{ f.value }}</dd></template></div></dl>
          <p v-if="kind !== 'gear'"><template v-if="last">آخر دفعة {{ dz(last.amount) }}، {{ day(last.date) }}.<br></template><template v-if="reading">الرقم مقروء من «المال».</template><button v-else-if="kind === 'bill' && last" type="button" @click="readBooks">اقرأ الرقم من «المال»</button><template v-else-if="!last">تدفعه من زر «مصروف».</template></p></aside></div>
        <footer class="sh-foot btn-row"><button type="submit" form="cz-f" class="cl-btn primary" :disabled="busy || !changed && !draft.isNew">احفظ</button><button type="button" class="cl-btn" @click="leave">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></footer>
      </section>
    </div>
  </div>`,
  };
}
