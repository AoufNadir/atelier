// Costs: the program proposes the hour price of each machine and the monthly expenses, the manager approves them.
// The server does all the arithmetic (atelier/costing.py, cost_proposal.py); a draft is previewed before it is saved.
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from "./vendor/vue.esm-browser.prod.js";

const MONTHS = ["جانفي", "فيفري", "مارس", "أفريل", "ماي", "جوان", "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const WAGES = "k2";
const ROLES = { roll: "طباعة لفّات", sheet: "طباعة ورق رقمية", offset: "أوفست", cut: "قص", design: "تصميم", other: "عمل آخر", support: "تخدم بقية الماكينات" };
const COVERS = [[1, "شهر"], [2, "شهران"], [3, "3 أشهر"], [6, "6 أشهر"], [12, "سنة"]];
const LIVES = [24, 36, 48, 60, 84, 120];
const yearsOf = (m) => (m % 12 ? m + " شهرًا" : m / 12 === 1 ? "سنة" : m / 12 === 2 ? "سنتان" : m / 12 + (m / 12 <= 10 ? " سنوات" : " سنة"));
const clone = (o) => JSON.parse(JSON.stringify(o));
const newId = (k) => k + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
const monthName = (day) => { const [y, m] = String(day).split("-").map(Number); return MONTHS[m - 1] + " " + y; };
const monthCount = (n) => (n === 1 ? "شهر واحد" : n === 2 ? "شهرين" : n <= 10 ? n + " أشهر" : n + " شهرًا");

export function makeCosts({ PricingTabs, call, money, toast, ask, go, state, Icon, listPicker, keepFocus }) {
  const dz = (v) => money(Math.round(+v || 0));
  return {
    components: { Icon, PricingTabs, get ListPicker() { return listPicker(); } },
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
        if (d) (document.querySelector(d.isNew ? "#cz-f .input" : ".cz-dlg .sh-head .ce-x"))?.focus();
        else if (from?.isConnected) from.focus({ preventScroll: true });
      });
      const isPlace = (d) => d?.kind === "work" || d?.kind === "gear";
      const open = (kind, v, isNew = false) => { draft.value = { kind, v: clone(v), orig: JSON.stringify(v), isNew, pct: v.fund == null ? 10 : +v.price ? Math.round(v.fund * 12000 / v.price) / 10 : 0 }; };
      const select = async (kind, row) => { if (await leave()) open(kind, row); };
      const addNew = async (kind) => {
        if (!(await leave())) return;
        const d = new Date();
        // a device has no hour of its own: it serves the works that do
        if (kind === "place" || kind === "device") open("gear", { id: newId("p"), name: "", price: "", bought: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), perDay: doc.value.open, role: kind === "device" ? "support" : "", life: null, fund: kind === "device" ? 0 : null, to: kind === "device" ? "all" : null, split: null, pieces: [], buys: [] }, true);
        else open("cost", { id: newId("c"), name: "", cat: (kind === "wage" ? wageCat.value?.id : doc.value.cats.find((c) => c.id !== WAGES)?.id) || doc.value.cats[0]?.id || "", amount: "", every: 1, freq: "m", account: "", span: 0, people: 1, to: "all", split: null, pieces: [] }, true);
      };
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
        if (forPreview && !isPlace(d) && v.freq === "avg" && !v.account) Object.assign(v, { freq: "m", amount: 0 });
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
      // expense categories, edited from the picker
      const catList = {
        save: async (e, row) => {
          const next = clone(doc.value);
          if (e.oldV) next.cats.find((c) => c.id === e.oldV).name = row.name;
          else next.cats.push({ id: newId("k"), name: row.name });
          await persist(next);
          return s.data.doc.cats;
        },
        del: async (e) => {
          if (doc.value.costs.some((c) => c.cat === e.oldV) || draft.value?.v.cat === e.oldV) throw new Error("الصنف مستعمل. انقل مصاريفه إلى صنف آخر أولًا.");
          const next = clone(doc.value);
          next.cats = next.cats.filter((c) => c.id !== e.oldV);
          await persist(next);
        },
      };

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
      const fromAsset = (ev) => {
        const m = s.data.money.assets.find((x) => x.journal === ev.target.value);
        if (m) Object.assign(draft.value.v, { asset: m.journal, name: draft.value.v.name || m.name, price: m.amount, bought: m.date.slice(0, 7) });
      };

      // ---- lists and figures
      const works = computed(() => (doc.value?.places || []).filter((p) => saved.value.next.places[p.id].state !== "support"));
      // a work is called by what it does; two machines of one kind keep their own names
      const WORK = { design: "التصميم", roll: "طباعة اللفّات", sheet: "الطباعة الرقمية", offset: "الأوفست", cut: "القص" };
      const workName = (p) => { const kind = saved.value.next.places[p.id]?.role; return WORK[kind] && works.value.filter((w) => saved.value.next.places[w.id].role === kind).length === 1 ? WORK[kind] : p.name; };
      const nameOf = (id) => { const p = doc.value.places.find((x) => x.id === id); return id === "all" ? "كل الورشة" : p ? workName(p) : ""; };
      // whom a line serves, as a list of works; "all" is the whole workshop
      const keysOf = (v, place) => (v.split ? Object.keys(v.split) : v.to === "all" ? ["all"] : v.to?.length ? v.to : place ? [saved.value.next.places[v.id]?.state === "support" || v.role === "support" ? "all" : v.id] : ["all"]);
      const served = (v, place) => { const k = keysOf(v, place); return k.map((x) => nameOf(x) + (v.split ? " " + Math.round(v.split[x] * 10) / 10 + "٪" : "")).join("، "); };
      const pieces = (v) => { const l = [...new Set((v.pieces || []).map((x) => x.name))]; return l.length < 2 ? "" : l.slice(0, 3).join("، ") + (l.length > 3 ? " وغيرها" : ""); };
      // every line of the page once: wages, machines and what is paid for them, expenses
      const items = computed(() => {
        if (!doc.value) return [];
        const next = saved.value.next;
        return [...doc.value.costs.map((c) => ({ id: c.id, kind: "cost", v: c, name: c.name, month: next.costs[c.id] || 0, keys: keysOf(c), wage: c.cat === WAGES, note: pieces(c) || (next.readings[c.id] ? "من «المال»" : ""), when: when(c), served: served(c) })),
          ...doc.value.places.filter((p) => p.price || next.places[p.id].fund).map((p) => ({ id: p.id, kind: "gear", v: p, name: p.name, month: next.places[p.id].wear + next.places[p.id].fund, keys: keysOf(p, true), note: pieces(p),
            when: next.places[p.id].ended ? "رجع ثمنه، ونترك " + doc.value.keep + "% للبديل" : dz(p.price) + " على " + yearsOf(next.places[p.id].life) + (next.places[p.id].fund ? " + الصيانة" : ""), served: served(p, true) }))];
      });
      const GROUPS = [["wage", "الناس", "أجر"], ["gear", "الماكينات والعتاد", "ماكينة أو عتاد"], ["bill", "المحل والمصاريف", "مصروف"]];
      const groups = computed(() => GROUPS.map(([id, title, one]) => {
        const list = items.value.filter((i) => (i.wage ? "wage" : i.kind === "gear" ? "gear" : "bill") === id).sort((a, b) => b.month - a.month);
        return { id, title, one, items: list, total: list.reduce((a, i) => a + i.month, 0) };
      }));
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
      const when = (c) => {
        const read = saved.value.next.readings[c.id];
        if (read) return rhythm(read, c.span);
        if (c.freq === "avg") return c.amount ? dz(c.amount) + " تغطي " + (c.span > 1 ? covers(c.span) : "شهرًا") : "لا دفعة مسجّلة بعد";
        return c.freq === "n" ? dz(c.amount) + " على " + covers(c.every) : "كل شهر";
      };
      const proposed = (r) => (r.kind === "replace" ? "كتبتَ " + dz(r.was) + "، والمسجّل في «المال» غيره" : r.kind === "fund" ? r.note + "، بدل " + dz(r.was) : r.kind === "price" ? "كتبتَ " + dz(r.was) + ". " + r.note : r.read ? "من «المال»: " + rhythm(r.read) : r.note);
      const figures = computed(() => {
        const c = saved.value, n = cards.value.length;
        return [
          { key: "total", label: "الورشة تكلّفك في الشهر", value: c ? dz(c.next.total) : "—", to: "ce-costs", icon: "wallet" },
          { key: "ask", label: "بقي لك", value: !c ? "—" : !n ? "لا شيء" : n === 1 ? "سؤال واحد" : n === 2 ? "سؤالان" : n + (n <= 10 ? " أسئلة" : " سؤالًا"), to: "ce-step", icon: "check" },
        ];
      });
      const showPart = (id) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });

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
      const steps = computed(() => done.value + cards.value.length);
      // the question changes only once the server has kept the answer
      const next = async (work, key) => { if (await work) { done.value++; if (key) { trail.value.push(key); redo.value = redo.value.filter((x) => x !== key); } } };
      const wait = () => { later.add(card.value.key); redo.value = redo.value.filter((x) => x !== card.value?.key); };
      const back = () => { redo.value = [trail.value.pop(), ...redo.value]; done.value = Math.max(0, done.value - 1); };
      const review = () => { done.value = 0; trail.value = []; later.clear(); redo.value = [...(split.value ? doc.value.costs.filter((c) => c.cat === WAGES).map((c) => "who:" + c.id) : []), ...(works.value.length ? ["hours"] : [])]; };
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
      // the window: what it is, how much, how long, who uses it
      const span = computed(() => {
        const d = draft.value, v = d.v, gear = d.kind === "gear", now = gear ? v.life ?? +doc.value.life : +v.every;
        const list = gear ? [36, 60, 120] : [1, 3, 12, 60];
        if (!list.includes(now)) list.push(now);
        return list.sort((a, b) => a - b).map((n) => ({ n, on: n === now, label: gear ? yearsOf(n) : n === 1 ? "كل شهر" : n === 60 ? "مرة واحدة" : "كل " + covers(n) }));
      });
      const setSpan = (n) => { if (draft.value.kind === "gear") draft.value.v.life = n === +doc.value.life ? null : n; else setEvery(n); };
      const own = computed(() => draft.value?.kind === "gear" && draft.value.isNew && draft.value.v.role !== "support");
      const setOwn = () => { const v = draft.value.v; if (own.value) Object.assign(v, { role: "support", to: "all", split: null }); else Object.assign(v, { role: "", to: null, split: null }); setPct(own.value ? 10 : 0); };
      const serve = (id) => {
        const v = draft.value.v;
        if (own.value && id !== v.id) setOwn();
        const now = keys.value.filter((x) => x !== "all");
        const to = id === "all" ? ["all"] : now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
        if (!to.length) { toast("اختر واحدًا على الأقل", "error"); return; }
        v.split = null;
        v.to = to[0] === "all" ? "all" : to.length === 1 && to[0] === v.id ? null : to;
      };
      const setWage = (side) => Object.assign(draft.value.v, { to: side === "all" ? "all" : [...sides.value[side]], split: null });
      const effect = computed(() => { const x = inHour.value; return !monthly.value ? null : { month: dz(monthly.value), hour: isWage.value || !x.length ? "" : small(x[0].rate) + " في كل ساعة " + x[0].name + (x.length > 1 ? "، وعلى الباقي مثلها" : "") }; });
      // what this line puts in the hour of each work, and the hours that would change
      const inHour = computed(() => (draft.value && calc.value ? Object.entries(calc.value.next.places).map(([id, n]) => ({ id, name: nameOf(id) || draft.value.v.name || "هذه الماكينة", rate: n.lines.filter((l) => l.id === draft.value.v.id).reduce((a, l) => a + l.rate, 0) })).filter((x) => x.rate > 0) : []));
      const small = (v) => (v < 100 ? (Math.round(v * (v < 10 ? 100 : 10)) / (v < 10 ? 100 : 10)).toLocaleString("en-US") : money(Math.round(v)).replace(" دج", "")) + " دج";
      const setPct = (n) => { const d = draft.value; d.pct = Math.max(0, +n || 0); d.v.fund = d.pct === 10 ? null : Math.round((+d.v.price || 0) * d.pct / 12) / 100; };
      const setPrice = (n) => { draft.value.v.price = n; if (draft.value.v.fund != null) setPct(draft.value.pct); };
      const LONG = [1, 2, 3, 6, 12, 24, 36, 60, 84, 120];
      const setEvery = (n) => Object.assign(draft.value.v, { every: n, freq: n > 1 ? "n" : "m", ask: false });
      // whom it serves
      const keys = computed(() => (draft.value && draft.value.kind !== "work" ? isWage.value && draft.value.v.to === "all" ? works.value.map((w) => w.id) : keysOf(draft.value.v, isPlace(draft.value)) : []));
      const choices = computed(() => { const d = draft.value, own = d?.kind === "gear" && d.isNew && d.v.role !== "support" ? [{ id: d.v.id, name: d.v.name || "هذه الماكينة" }] : []; return [...(isWage.value ? [] : [{ id: "all", name: "كل الورشة" }]), ...own, ...works.value.map((w) => ({ id: w.id, name: workName(w) }))]; });
      const toggleTo = (id) => {
        const v = draft.value.v, now = keys.value.includes(id) ? keys.value.filter((x) => x !== id) : [...keys.value, id];
        if (!now.length) { toast("اختر عملًا واحدًا على الأقل", "error"); return; }
        v.split = now.includes("all") && now.length > 1 ? Object.fromEntries(now.map((x) => [x, x === "all" ? 30 : 70 / (now.length - 1)])) : null;
        v.to = now.includes("all") ? "all" : now.length === 1 && now[0] === v.id ? null : now;
      };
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
      return { keepFocus, ROLES, COVERS, LIVES, LONG, WAGES, MONTHS, SIDES, DAY, yearsOf, covers, monthName, dz, small, s, doc, calc, saved, wageCat, showPart, answers, answer, asks, why, accept, skip, unskip, unapprove, setOrders, works, main, rest, workName, groups, partsOf, orderRows, newer, proposed, figures, outs, lost,
        cards, card, steps, done, next, wait, back, trail, later, review, pick, takeNews, split, sideOf, setSide, hours, hourNow, saveHours, span, setSpan, own, setOwn, serve, setWage, effect, hidden,
        draft, busy, err, buy, load, select, addNew, close, leave, save, remove, importOld, rules, rulesChanged, saveRules, catList, pickSpend, spendChoices, addBuy, fromAsset, box, changed, mine, isWage, monthly, setPct, setPrice, setEvery, keys, choices, toggleTo, weights, setShare, bought, setBought, years, rhythm };
    },
    template: `
  <div class="money-page costing">
    <header class="fm-band">
      <Icon name="tag" :size="21"/><div class="fm-title" data-guide-launcher><h1><button type="button" title="رجوع إلى أول الصفحة" @click="leave()">التسعير</button></h1></div>
      <div class="fm-figs" role="group" aria-label="أرقام التكلفة">
        <button v-for="f in figures" :key="f.key" type="button" @click="showPart(f.to)"><Icon :name="f.icon" :size="22"/><span><small>{{ f.label }}</small><b>{{ f.value }}</b></span></button>
      </div>
    </header>
    <div class="fm-bar"><PricingTabs current="costs" :before="leave"/></div>
    <div class="money-body cz">
      <div v-if="s.error" class="alert error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ التحميل…</div>
      <template v-else>
        <section v-if="main.length" id="ce-hour" class="fm-card cz-res" aria-label="ثمن الساعة">
          <button v-for="w in main" :key="w.id" type="button" title="اضغط لترى حسابه" @click="select('work', w)"><small>{{ 'ساعة ' + workName(w) + ' تكلّفك' }}</small><b>{{ saved.next.places[w.id].rate ? dz(saved.next.places[w.id].rate) : '—' }}</b></button>
          <p>إذا بعت الساعة بأقل من هذا الرقم، فأنت تخسر.</p>
        </section>
        <section id="ce-step" class="fm-card cz-step">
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
          <template v-else-if="!works.length"><h2>أضف أول ماكينة</h2><p>بعدها يحسب البرنامج كم تكلّفك ساعتها.</p><div class="cz-ans"><button type="button" class="cl-btn primary" @click="addNew('place')">أضف ماكينة</button></div></template>
          <template v-else>
            <h2>{{ later.size ? 'بقيت أسئلة أجّلتها.' : 'انتهيت.' }} {{ s.data.orders.on && !newer ? 'الطلبات الجديدة تستعمل هذه الأرقام.' : 'الطلبات ما زالت على الأرقام السابقة.' }}</h2>
            <p>{{ s.data.orders.noWages ? 'لا يمكن استعمال الأرقام قبل إضافة أجر من يعمل.' : 'يسألك البرنامج من جديد فقط إذا اشتريت شيئًا أو تغيّر مصروف.' }}</p>
            <div class="cz-ans"><button v-if="later.size" type="button" class="cl-btn primary" @click="later.clear()">أكمل الأسئلة</button><button type="button" class="cl-btn" @click="review">راجع إجاباتي</button><button v-if="s.data.orders.on" type="button" class="cl-btn" :disabled="busy" @click="setOrders(false)">ارجع إلى الأرقام القديمة</button></div>
          </template>
        </section>
        <div v-if="lost" class="alert warn">لم يُوزَّع بعد: {{ lost }}. أضف ماكينة لها ثمن ساعة.</div>
        <h2 id="ce-costs" class="cz-h">ما تدفعه الورشة: {{ dz(saved.next.total) }} في الشهر</h2>
        <div class="cz-pay">
          <section v-for="g in groups" :key="g.id" class="fm-card"><header><h2>{{ g.title }}</h2><button v-if="g.id !== 'wage' || wageCat" type="button" class="cl-btn sm" @click="addNew({wage: 'wage', gear: 'device', bill: 'cost'}[g.id])">أضف {{ g.one }}</button></header>
            <button v-for="i in g.items" :key="i.kind + i.id" type="button" class="cz-i" @click="select(i.kind, i.v)"><span><b>{{ i.name }}</b><small>{{ g.id === 'wage' ? ({design: 'التصميم', machines: 'الماكينات'}[sideOf(i.v)] || i.served) : i.when }}</small></span><b>{{ dz(i.month) }}</b></button>
            <p v-if="!g.items.length" class="ce-hint">لا شيء بعد.</p>
            <div v-else class="cz-sum"><span>في الشهر</span><b>{{ dz(g.total) }}</b></div>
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
    <div v-if="draft" class="overlay cz-ov" @click.self="leave" @keydown.esc.stop.prevent="leave" @keydown.tab="keepFocus">
      <section class="sheet dialog-surface cz-dlg" role="dialog" aria-modal="true" aria-labelledby="cz-h">
        <header class="sh-head"><h2 id="cz-h">{{ draft.isNew ? 'إضافة ' + (draft.kind === 'gear' ? 'ماكينة أو عتاد' : isWage ? 'أجر' : 'مصروف') : draft.kind === 'work' ? 'ساعة ' + workName(draft.v) : draft.v.name }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
        <form id="cz-f" class="ce-form" @submit.prevent="save">
          <template v-if="draft.kind === 'work'">
            <div class="ce-res"><span><b>تكلّفك الساعة</b><small v-if="mine.noWage">دون أجر من يعمل عليها</small></span><b>{{ mine.rate ? dz(mine.rate) : '—' }}</b></div>
            <div class="ce-f">كم ساعة تعمل في اليوم العادي؟<div class="ce-chips"><button v-for="n in DAY" :key="n" type="button" class="ce-chip" :class="{on: +draft.v.perDay === n}" :aria-pressed="+draft.v.perDay === n" @click="draft.v.perDay = n">{{ n }}</button><input class="input" type="number" min="0.25" max="24" step="any" placeholder="غيره" aria-label="ساعات أخرى" :value="DAY.includes(+draft.v.perDay) ? '' : draft.v.perDay" @change="+$event.target.value > 0 && (draft.v.perDay = +$event.target.value)"></div></div>
            <div v-for="k in partsOf(mine)" :key="k.key" v-show="k.rate || k.key === 'wage'" class="cx-sec"><h3><span>{{ k.label }}</span><b v-if="k.rate">{{ small(k.rate) }}</b><i v-else class="ce-tag w">ينقص</i></h3>
              <div v-for="l in k.lines" :key="l.id" class="ce-ln"><button type="button" @click="select(l.kind === 'wage' || doc.costs.some((c) => c.id === l.id) ? 'cost' : 'gear', doc.costs.find((c) => c.id === l.id) || doc.places.find((p) => p.id === l.id))">{{ l.name }}</button><span>{{ small(l.rate) }}</span></div></div>
          </template>
          <template v-else>
            <label v-if="draft.isNew" class="ce-f">1. ما هو؟<input class="input" v-model="draft.v.name" :placeholder="draft.kind === 'gear' ? 'مثال: هاتف، طاولة، طابعة' : isWage ? 'مثال: عامل الطباعة' : 'مثال: الكهرباء'"></label>
            <template v-if="draft.kind === 'gear'"><label class="ce-f">{{ draft.isNew ? '2. ' : '' }}كم دفعت فيه؟<input class="input" type="number" min="0" step="any" :value="draft.v.price" @input="setPrice($event.target.value)"></label>
              <div class="ce-f">{{ draft.isNew ? '3. ' : '' }}كم سنة يدوم؟<div class="ce-chips"><button v-for="o in span" :key="o.n" type="button" class="ce-chip" :class="{on: o.on}" :aria-pressed="o.on" @click="setSpan(o.n)">{{ o.label }}</button></div></div></template>
            <template v-else-if="draft.v.freq === 'avg'"><div class="ce-f">كم تدفع؟<p class="ce-ex">{{ calc.next.readings[draft.v.id] ? 'يقرؤه البرنامج من «المال» وحده: ' + rhythm(calc.next.readings[draft.v.id], draft.v.span) + '.' : 'ينتظر أول دفعة في «المال».' }}</p></div>
              <div class="ce-f">كم تغطي كل دفعة؟<div class="ce-chips"><button v-for="o in [[0, 'يحسبها البرنامج'], ...COVERS]" :key="o[0]" type="button" class="ce-chip" :class="{on: (draft.v.span || 0) === o[0]}" :aria-pressed="(draft.v.span || 0) === o[0]" @click="draft.v.span = o[0]">{{ o[1] }}</button></div></div></template>
            <template v-else><label class="ce-f">{{ draft.isNew ? '2. ' : '' }}{{ isWage ? 'كم أجره في الشهر؟' : 'كم تدفع في كل مرة؟' }}<input class="input" type="number" min="0" step="any" v-model="draft.v.amount"></label>
              <div v-if="!isWage" class="ce-f">{{ draft.isNew ? '3. ' : '' }}كل كم تدفعه؟<div class="ce-chips"><button v-for="o in span" :key="o.n" type="button" class="ce-chip" :class="{on: o.on}" :aria-pressed="o.on" @click="setSpan(o.n)">{{ o.label }}</button></div></div></template>
            <div v-if="isWage && split" class="ce-f">{{ draft.isNew ? '3. ' : '' }}ما عمله؟<div class="ce-chips"><button v-for="o in SIDES" :key="o[0]" type="button" class="ce-chip" :class="{on: sideOf(draft.v) === o[0]}" :aria-pressed="sideOf(draft.v) === o[0]" @click="setWage(o[0])">{{ o[1] }}</button></div></div>
            <div v-else-if="!isWage" class="ce-f">{{ draft.isNew ? '4. ' : '' }}من يستعمله؟<div class="ce-chips"><button v-for="c in choices.filter((c) => c.id !== draft.v.id || !draft.isNew)" :key="c.id" type="button" class="ce-chip" :class="{on: keys.includes(c.id)}" :aria-pressed="keys.includes(c.id)" @click="serve(c.id)">{{ c.name }}</button><button v-if="draft.kind === 'gear' && draft.isNew" type="button" class="ce-chip" :class="{on: own}" :aria-pressed="own" @click="setOwn">ماكينة لها عمل خاص</button></div></div>
            <div v-if="own" class="ce-f">5. كم ساعة تعمل في اليوم؟<div class="ce-chips"><button v-for="n in DAY" :key="n" type="button" class="ce-chip" :class="{on: +draft.v.perDay === n}" :aria-pressed="+draft.v.perDay === n" @click="draft.v.perDay = n">{{ n }}</button></div></div>
            <p class="cz-eff" role="status"><template v-if="effect">يكلّفك <b>{{ effect.month }}</b> في الشهر<template v-if="effect.hour">، أي نحو <b>{{ effect.hour }}</b></template></template><template v-else>اكتب المبلغ وترى كم يكلّفك.</template></p>
          </template>
          <details :key="draft.kind + draft.v.id" class="ce-more"><summary>خيارات أخرى</summary><div class="ce-form in">
            <label v-if="!draft.isNew" class="ce-f">الاسم<input class="input" v-model="draft.v.name"></label>
            <template v-if="draft.kind === 'gear'">
              <label v-if="draft.isNew && s.data.money.assets.length" class="ce-f">خذه من مشتريات «المال»<select class="input" @change="fromAsset"><option value="">اكتبه يدويًا</option><option v-for="m in s.data.money.assets" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select></label>
              <label class="ce-f">للصيانة كل سنة، من ثمنه (٪)<input class="input" type="number" min="0" max="100" step="any" :value="draft.pct" @change="setPct($event.target.value)"></label>
              <label class="ce-f">يُقسم ثمنه على<select class="input" v-model="draft.v.life"><option :value="null">{{ yearsOf(+doc.life) }}</option><option v-for="n in LIVES.filter((n) => n !== +doc.life).concat(draft.v.life && !LIVES.includes(draft.v.life) ? [draft.v.life] : [])" :key="n" :value="n">{{ yearsOf(n) }}</option></select></label>
            </template>
            <template v-if="draft.kind !== 'cost'">
              <label class="ce-f">ماذا تفعل؟<select class="input" v-model="draft.v.role"><option value="">{{ mine?.guessed ? 'حسب اسمها: ' + ROLES[mine.role] : 'حسب اسمها' }}</option><option v-for="(name, k) in ROLES" :key="k" :value="k">{{ name }}</option></select></label>
              <div class="ce-f">متى اشتريتها؟<span class="ce-2">
                <select class="input" aria-label="الشهر" :value="bought.m" @change="setBought('m', $event.target.value)"><option v-for="(m, i) in MONTHS" :key="i" :value="i + 1">{{ m }}</option></select>
                <select class="input" aria-label="السنة" :value="bought.y" @change="setBought('y', $event.target.value)"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></span></div>
              <button v-if="draft.kind === 'work' && draft.v.ok && !changed" type="button" class="cl-btn ce-del" :disabled="busy" @click="unapprove">تراجع عن اعتماد {{ dz(draft.v.ok.rate) }}</button>
            </template>
            <template v-else>
              <div v-if="!isWage" class="ce-f">من أين المبلغ؟<span class="ce-seg"><button type="button" :class="{on: draft.v.freq === 'avg'}" :aria-pressed="draft.v.freq === 'avg'" @click="draft.v.freq = 'avg'">من «المال»</button><button type="button" :class="{on: draft.v.freq !== 'avg'}" :aria-pressed="draft.v.freq !== 'avg'" @click="setEvery(+draft.v.every || 1)">أكتبه</button></span></div>
              <label v-if="draft.v.freq === 'avg'" class="ce-f">البند في «المال»<select class="input" v-model="draft.v.account"><option value="" disabled>اختر البند</option><option v-for="a in s.data.accounts" :key="a.value" :value="a.value">{{ a.label }}</option></select></label>
              <label v-else-if="!isWage" class="ce-f">المبلغ يغطي<select class="input" :value="draft.v.every" @change="setEvery(+$event.target.value)"><option v-for="n in [...new Set([...LONG, +draft.v.every])].sort((a, b) => a - b)" :key="n" :value="n">{{ n === 1 ? 'شهر' : covers(n) }}</option></select></label>
              <label v-if="isWage" class="ce-f">كم عاملًا في هذا المبلغ؟<input class="input" type="number" min="1" max="500" v-model="draft.v.people"></label>
              <div class="ce-f">الصنف<ListPicker v-model="draft.v.cat" :list="doc.cats" value-key="id" label-key="name" noun="صنف" :adapter="catList"/></div>
            </template>
            <div v-if="draft.kind !== 'work' && works.length > 1" class="cx-sec"><h3>{{ isWage ? 'اختر الأعمال واحدًا واحدًا' : 'يخدم أكثر من جهة' }}</h3>
              <div class="ce-chips"><button v-for="c in choices" :key="c.id" type="button" class="ce-chip" :class="{on: keys.includes(c.id)}" :aria-pressed="keys.includes(c.id)" @click="toggleTo(c.id)">{{ c.name }}</button></div>
              <template v-if="keys.length > 1 && !isWage"><label v-for="k in keys" :key="k" class="cx-pc"><span>{{ choices.find((c) => c.id === k)?.name }}</span><input class="input" type="number" min="0" max="100" step="any" :value="Math.round(weights[k] * 10) / 10" @change="setShare(k, $event.target.value)"><span>٪</span></label></template></div>
            <div v-if="draft.v.pieces?.length > 1" class="cx-sec"><h3>دفعاته</h3><div v-for="b in draft.v.pieces" :key="b.key" class="ce-ln"><span>{{ b.name }}</span><b>{{ dz(b.amount) }}</b></div></div>
            <div v-if="draft.kind === 'gear' && !draft.isNew && (mine.fund || draft.v.buys.length)" class="cx-sec"><h3>صندوق الأعطال<b v-if="box">{{ box.balance < 0 ? 'ناقص ' : '' }}{{ dz(Math.abs(box.balance)) }}</b></h3>
              <small v-if="box" class="ce-ex">جُمع {{ dz(box.saved) }}، وصُرف {{ dz(box.spent) }}. رقم للمتابعة، والمال نفسه يبقى في صندوق المحل.</small>
              <div v-for="(b, i) in draft.v.buys" :key="b.id" class="ce-buy"><span>{{ b.name }}<small>{{ monthName(b.date) }}{{ b.journal ? ' · من «المال»' : '' }}</small></span><b>{{ dz(b.amount) }}</b><button type="button" class="ce-x" :aria-label="'حذف ' + b.name" @click="draft.v.buys.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
              <small class="ce-ex">اشتريت لها قطعة؟ اخترها من «المال» أو اكتبها، وتُخصم من الصندوق.</small>
              <select v-if="spendChoices.length" class="input" v-model="buy.journal" aria-label="اختر من المال" @change="pickSpend"><option value="">اختر دفعة مسجلة في «المال» (اختياري)</option><option v-for="m in spendChoices" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select>
              <div class="ce-new"><input class="input" v-model="buy.name" placeholder="ماذا اشتريت؟" aria-label="ماذا اشتريت" @keydown.enter.prevent="addBuy"><input class="input" type="number" min="0" step="any" v-model="buy.amount" :readonly="!!buy.journal" placeholder="كم؟" aria-label="المبلغ" @keydown.enter.prevent="addBuy"><button type="button" class="cl-btn" @click="addBuy">سجّل</button></div>
            </div></div></details>
          <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
        </form>
        <footer class="sh-foot btn-row"><button type="submit" form="cz-f" class="cl-btn primary" :disabled="busy || !changed && !draft.isNew">احفظ</button><button type="button" class="cl-btn" @click="leave">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></footer>
      </section>
    </div>
  </div>`,
  };
}
