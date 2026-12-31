// Costs: the program proposes the hour price of each machine and the monthly expenses, the manager approves them.
// The server does all the arithmetic (atelier/costing.py, cost_proposal.py); a draft is previewed before it is saved.
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from "./vendor/vue.esm-browser.prod.js";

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

export function makeCosts({ PricingTabs, call, money, toast, ask, go, state, Icon, listPicker }) {
  const dz = (v) => money(Math.round(+v || 0));
  return {
    components: { Icon, PricingTabs, get ListPicker() { return listPicker(); } },
    setup() {
      const s = reactive({ data: null, error: null });
      const draft = ref(null), preview = ref(null), busy = ref(false), err = ref(""), q = ref(""), buy = reactive({ name: "", amount: "", journal: "" });
      const menu = ref(false), closeMenu = () => { menu.value = false; };
      onMounted(() => document.addEventListener("click", closeMenu));
      onBeforeUnmount(() => document.removeEventListener("click", closeMenu));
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
      const isPlace = (d) => d?.kind === "work" || d?.kind === "gear";
      const open = (kind, v, isNew = false) => { draft.value = { kind, v: clone(v), orig: JSON.stringify(v), isNew, pct: v.fund == null ? 10 : +v.price ? Math.round(v.fund * 12000 / v.price) / 10 : 0 }; };
      const select = async (kind, row) => {
        if (draft.value?.v.id === row.id && draft.value.kind === kind) return leave();
        if (await leave()) open(kind, row);
      };
      const addNew = async (kind) => {
        menu.value = false;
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
        if (await leave()) await act("cost_answer", { key: x.key, amount: a.amount || null, every: a.every }, x.kind === "pay" ? "حُفظت المدة" : "دخل في الحساب");
      };
      const asks = (x) => (x.kind === "wage" ? "أجر من يعمل على " + x.names.join(" و") + "، في الشهر" : x.kind === "pay" ? x.name + " " + dz(x.paid) + ": كل كم تدفعها؟" : x.name === "الأجور" ? "مجموع الأجور في الشهر" : x.name + ": آخر مبلغ دفعته");
      const why = (x) => (x.kind === "wage" || x.name === "الأجور" ? "احسب أجرك أيضًا إن كنت تعمل بنفسك. دونه يظهر ثمن الساعة أقل من الحقيقة." : x.kind === "pay" ? "دفعة واحدة مسجّلة، فلا يُعرف إيقاعها." : "لا دفعة مسجّلة في «المال». ما تسجّله لاحقًا يُقرأ وحده.");
      // the wages category made with the page; the workshop may rename or delete it
      const wageCat = computed(() => doc.value?.cats.find((c) => c.id === WAGES));
      const showPart = (id) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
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
      const accept = async (rows) => { if (await leave()) await acceptAll(rows); };
      const skip = async (row) => { if (await leave()) await act("cost_skip", { key: row.key }, "أُخفي. يعود من آخر الصفحة"); };
      const unskip = () => act("cost_skip", {}, "عادت الاقتراحات المخفية");
      const unapprove = async () => { if (await act("cost_unapprove", { place: draft.value.v.id }, "رجع الرقم السابق")) close(); };
      // hour prices complete enough to be used: whoever works there is paid in them
      const complete = computed(() => (doc.value?.places || []).filter((p) => { const n = saved.value.next.places[p.id]; return n.state !== "support" && n.rate && !n.noWage; }));
      const setOrders = async (on) => {
        if (!(await leave())) return;
        const again = on && s.data.orders.on;
        if (!(await ask(on ? "تُحسب الطلبات الجديدة بهذه الأرقام؟\nالطلبات السابقة لا تتغيّر." : "ترجع الطلبات الجديدة إلى الأرقام القديمة؟\nالطلبات السابقة لا تتغيّر.", { ok: on ? "استعملها" : "ارجع" }))) return;
        const prices = on ? JSON.stringify(Object.fromEntries(complete.value.map((p) => [p.id, saved.value.next.places[p.id].rate]))) : null;
        await act("cost_orders", { on: on ? 1 : 0, prices }, again ? "حُدّثت الأرقام في الطلبات الجديدة" : on ? "الطلبات الجديدة تستعمل هذه الأرقام" : "رجعت الطلبات إلى القديم");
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
        try { s.data = await call("cost_import", {}, true); toast("نُقلت البيانات. راجع ساعات كل ماكينة وتاريخ شرائها."); }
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
      const groups = computed(() => {
        const text = q.value.trim().toLowerCase(), ids = new Set(works.value.map((w) => w.id));
        const home = (i) => (i.wage ? "wage" : i.keys.find((k) => ids.has(k)) || "all");
        return [{ id: "wage", title: "الأجور" }, { id: "all", title: "كل الورشة", hint: "يتوزع على كل الأعمال حسب ساعاتها" }, ...works.value.map((w) => ({ id: w.id, title: workName(w) }))]
          .map((g) => ({ ...g, items: items.value.filter((i) => home(i) === g.id && (!text || (i.name + " " + i.note + " " + i.served).toLowerCase().includes(text))).sort((a, b) => b.month - a.month) }))
          .filter((g) => g.items.length).map((g) => ({ ...g, total: g.items.reduce((a, i) => a + i.month, 0) }));
      });
      // an hour in three parts: who works, what serves this work only, its share of the workshop
      const KINDS = [["wage", "أجر من يعمل"], ["own", "ما يخصه وحده"], ["shared", "نصيبه من الورشة"]];
      const partsOf = (n) => KINDS.map(([key, label]) => { const lines = (n?.lines || []).filter((l) => l.kind === key); return { key, label, lines, rate: lines.reduce((a, l) => a + l.rate, 0) }; });
      const top = computed(() => Math.max(1, ...works.value.map((w) => saved.value.next.places[w.id].rate)));
      const orderRow = (w) => s.data.orders.rows.find((r) => r.key === saved.value.next.places[w.id].role);
      const under = (w) => {
        const n = saved.value.next.places[w.id], r = orderRow(w);
        if (!n.rate) return ["w", "بلا تكلفة بعد"];
        if (n.noWage) return ["w", "ينقصه الأجر"];
        if (s.data.orders.on && r) return n.state === "ok" ? ["", "مستعمل في الطلبات"] : ["w", "تغيّر، ينتظرك"];
        return ["", r ? "في الطلبات الآن " + money(Math.round(r.now)) : "للساعة"];
      };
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
        if (c.freq === "avg") return c.amount ? dz(c.amount) + " تغطي " + covers(c.span || 1) : "لا دفعة مسجّلة بعد";
        return c.freq === "n" ? dz(c.amount) + " على " + covers(c.every) : "كل شهر";
      };
      const proposed = (r) => (r.kind === "replace" ? "كتبتَ " + dz(r.was) + "، والمسجّل في «المال» غيره" : r.kind === "fund" ? r.note + "، بدل " + dz(r.was) : r.kind === "price" ? "كتبتَ " + dz(r.was) + ". " + r.note : r.read ? "من «المال»: " + rhythm(r.read) : r.note);
      const verb = (r) => ({ aim: "وجّهه", merge: "ادمجهما", add: "أضف", machine: "أضف" })[r.kind] || "صحّح";
      const figures = computed(() => {
        const c = saved.value, n = s.data?.questions.length;
        return [
          { key: "total", label: "الورشة تكلّفك في الشهر", value: c ? dz(c.next.total) : "—", to: "ce-costs", icon: "wallet" },
          { key: "ask", label: "ينقص الحساب", value: !c ? "—" : !n ? "لا شيء" : n === 1 ? "سؤال واحد" : n === 2 ? "سؤالان" : n + " أسئلة", to: n ? "ce-ask" : "ce-places", icon: "check" },
        ];
      });
      const rows = computed(() => {
        const by = { "الأجور": 0, "الماكينات والأجهزة": 0, "المحل والأثاث": 0, "ما يتكرر": 0 };
        for (const i of items.value) by[i.wage ? "الأجور" : i.kind === "gear" ? "الماكينات والأجهزة" : i.v.freq === "n" && i.v.every >= 24 ? "المحل والأثاث" : "ما يتكرر"] += i.month;
        return Object.entries(by).filter((r) => r[1]).map(([label, value]) => ({ label, value }));
      });
      const outs = computed(() => { const o = s.data.outside; return [["السلعة والمواد", "تُحسب على كل طلب بقدر ما يستهلك", o.goods], ["التسبيقات", "تدخل بما اشتُري بها، لا بمبلغها", o.advance], ["أموال الشركاء", "تمويل، وليست تكلفة", o.fund]]; });
      const lost = computed(() => doc.value.costs.filter((c) => saved.value.next.lost.includes(c.id)).map((c) => c.name).join("، "));
      // the draft's own numbers
      const mine = computed(() => (isPlace(draft.value) ? calc.value?.next.places[draft.value.v.id] : null));
      const box = computed(() => (isPlace(draft.value) ? calc.value?.places[draft.value.v.id] : null)); // its breakdown fund
      const isWage = computed(() => draft.value?.kind === "cost" && draft.value.v.cat === WAGES);
      const monthly = computed(() => (draft.value?.kind === "cost" ? calc.value?.next.costs[draft.value.v.id] || 0 : mine.value ? mine.value.wear + mine.value.fund : 0));
      const changed = computed(() => dirty());
      // what this line puts in the hour of each work, and the hours that would change
      const inHour = computed(() => (draft.value && calc.value ? Object.entries(calc.value.next.places).map(([id, n]) => ({ id, name: nameOf(id) || draft.value.v.name || "هذه الماكينة", rate: n.lines.filter((l) => l.id === draft.value.v.id).reduce((a, l) => a + l.rate, 0) })).filter((x) => x.rate > 0) : []));
      const moved = computed(() => (draft.value && preview.value ? works.value.map((p) => ({ id: p.id, name: workName(p), from: saved.value.next.places[p.id].rate, to: preview.value.next.places[p.id]?.rate ?? 0 })).filter((x) => Math.abs(x.from - x.to) > 0.004) : []));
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
      return { ROLES, COVERS, LIVES, LONG, WAGES, MONTHS, yearsOf, covers, monthName, dz, small, s, doc, calc, saved, menu, wageCat, showPart, answers, answer, asks, why, accept, skip, unskip, unapprove, setOrders, works, workName, groups, partsOf, top, under, orderRows, newer, canUse, proposed, verb, figures, rows, outs, lost,
        draft, busy, err, q, buy, load, select, addNew, close, leave, save, remove, importOld, rules, rulesChanged, saveRules, catList, pickSpend, spendChoices, addBuy, fromAsset, box, changed, mine, isWage, monthly, inHour, moved, setPct, setPrice, setEvery, keys, choices, toggleTo, weights, setShare, bought, setBought, years, rhythm };
    },
    template: `
  <div class="money-page costing">
    <header class="fm-band">
      <Icon name="tag" :size="21"/><div class="fm-title" data-guide-launcher><h1><button type="button" title="عرض الكل" @click="q = ''; leave()">التسعير</button></h1></div>
      <div class="fm-figs" role="group" aria-label="أرقام التكلفة">
        <button v-for="f in figures" :key="f.key" type="button" @click="showPart(f.to)"><Icon :name="f.icon" :size="22"/><span><small>{{ f.label }}</small><b>{{ f.value }}</b></span></button>
      </div>
      <div class="btn-row fm-acts"><div class="cl-pop-host"><button type="button" class="fm-new" :disabled="!s.data || busy" :aria-expanded="menu" @click.stop="menu = !menu">إضافة</button>
        <div v-if="menu" class="tm-pop money-menu ns-dropdown-menu"><button type="button" class="tm-pop-row" @click="addNew('device')">جهاز أو تجهيز</button><button type="button" class="tm-pop-row" @click="addNew('place')">ماكينة لها ثمن ساعة</button><button v-if="wageCat" type="button" class="tm-pop-row" @click="addNew('wage')">أجر</button><button type="button" class="tm-pop-row" @click="addNew('cost')">مصروف</button></div></div></div>
    </header>
    <div class="fm-bar">
      <PricingTabs current="costs" :before="leave"/>
      <span class="fm-gap"></span>
      <label class="fm-search"><Icon name="search" :size="16"/><span class="sr-only">بحث</span><input type="search" v-model="q" placeholder="بحث: الهاتف، المكتب…" @keydown.esc.stop="q = ''"></label>
    </div>
    <div class="money-body">
      <div v-if="s.error" class="alert error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ التحميل…</div>
      <div v-else class="fm-split">
        <div class="cx-main">
          <div v-if="s.data.canImport" class="alert ce-import"><span>عندك ماكينات ومصاريف في الإعدادات ← «تكاليف التشغيل». انقلها أولًا، ثم يكمّل البرنامج ما ينقص.</span> <button type="button" class="cl-btn sm" :disabled="busy" @click="importOld">انقلها</button></div>
          <section v-if="!q" id="ce-places" class="fm-card"><header><h2>كم تكلّفك الساعة؟</h2><small>اضغط عملًا لترى حسابه</small></header>
            <div v-if="works.length" class="cx-lg"><span v-for="k in partsOf()" :key="k.key"><i :class="k.key"></i>{{ k.label }}</span></div>
            <button v-for="w in works" :key="w.id" type="button" class="cx-w" :class="{on: draft?.kind === 'work' && draft.v.id === w.id}" :aria-pressed="draft?.kind === 'work' && draft.v.id === w.id" @click="select('work', w)">
              <span class="nm"><b>{{ workName(w) }}</b><small>{{ workName(w) === w.name ? ROLES[saved.next.places[w.id].role] : w.name }}</small></span>
              <span><span class="cx-bar" :style="{width: Math.max(3, saved.next.places[w.id].rate / top * 100) + '%'}"><template v-for="k in partsOf(saved.next.places[w.id])" :key="k.key"><i v-if="k.rate" :class="k.key" :style="{flex: k.rate}"></i></template></span></span>
              <span class="rt"><b>{{ saved.next.places[w.id].rate ? dz(saved.next.places[w.id].rate) : '—' }}</b><i v-if="under(w)[0]" class="ce-tag w">{{ under(w)[1] }}</i><small v-else>{{ under(w)[1] }}</small></span></button>
            <p v-if="!works.length" class="ce-hint">لا ماكينة لها ثمن ساعة بعد. ما اشتريته يظهر في الاقتراحات، أو أضفها من «إضافة».</p>
          </section>
          <section v-if="!q && s.data.suggested.length" id="ce-suggest" class="fm-card"><header><h2>يقترحها البرنامج</h2><small>لا يدخل شيء في الحساب قبل ضغطك</small><button v-if="s.data.suggested.length > 1" type="button" class="cl-btn sm" :disabled="busy" @click="accept(s.data.suggested)">أضف الكل</button></header>
            <div v-for="r in s.data.suggested" :key="r.key" class="ce-row ce-sg"><span><b>{{ r.name }}</b><small>{{ proposed(r) }}</small></span><span class="v"><template v-if="r.kind !== 'aim'">{{ dz(r.total || r.amount) }}<small>{{ ['machine', 'price', 'merge'].includes(r.kind) ? 'ثمنها' : r.kind === 'part' ? 'يُضاف' : r.total && r.every > 1 ? dz(r.amount) + ' في الشهر' : 'في الشهر' }}</small></template></span>
              <span class="btn-row"><button type="button" class="cl-btn sm" :disabled="busy" @click="accept([r])">{{ verb(r) }}</button><button type="button" class="ce-x" :disabled="busy" :aria-label="'إخفاء ' + r.name" title="لا يخص الورشة" @click="skip(r)"><Icon name="x" :size="14"/></button></span></div>
          </section>
          <section v-if="!q && s.data.questions.length" id="ce-ask" class="fm-card"><header><h2>أسئلة قبل اعتماد الأرقام</h2><small>تجيب مرة واحدة</small></header>
            <form v-for="x in s.data.questions" :key="x.key" class="cx-q" @submit.prevent="answer(x)"><span><b>{{ asks(x) }}</b><small>{{ why(x) }}</small></span>
              <span v-if="answers[x.key]" class="btn-row"><input v-if="x.kind !== 'pay'" class="input" type="number" min="0" step="any" v-model="answers[x.key].amount" placeholder="المبلغ" :aria-label="asks(x)">
                <select v-if="x.kind === 'pay' || x.kind === 'missing' && x.name !== 'الأجور'" class="input" v-model.number="answers[x.key].every" aria-label="المدة"><option v-for="n in LONG.filter((n) => x.kind === 'pay' || n <= 12)" :key="n" :value="n">{{ n === 1 ? 'كل شهر' : n === 60 ? 'مرة واحدة' : 'كل ' + covers(n) }}</option></select>
                <button type="submit" class="cl-btn primary" :disabled="busy">احفظ</button><button type="button" class="ce-x" :disabled="busy" :aria-label="'لا يخص الورشة: ' + asks(x)" :title="x.kind === 'pay' ? 'أبقها كما هي' : x.kind === 'wage' ? 'لا أجر لمن يعمل عليها' : 'لا يخص الورشة'" @click="skip(x)"><Icon name="x" :size="14"/></button></span></form>
          </section>
          <section id="ce-costs" class="fm-card"><header><h2>ما يدخل في الحساب</h2><small>كل بند مرة واحدة، وعند من يخدم</small></header>
            <template v-for="g in groups" :key="g.id"><div class="cx-g"><b>{{ g.title }}<small v-if="g.hint">{{ g.hint }}</small></b><span>{{ dz(g.total) }} في الشهر</span></div>
              <button v-for="i in g.items" :key="i.kind + i.id" type="button" class="cx-i" :class="{on: draft?.kind === i.kind && draft.v.id === i.id}" :aria-pressed="draft?.kind === i.kind && draft.v.id === i.id" @click="select(i.kind, i.v)">
                <span><b>{{ i.name }}</b><small v-if="i.note">{{ i.note }}</small></span><span class="m">{{ i.when }}</span><span class="to">{{ i.served === g.title ? '' : i.served }}</span><span class="v">{{ dz(i.month) }}</span></button></template>
            <p v-if="!groups.length" class="ce-hint">{{ q ? 'لا نتيجة لـ «' + q + '».' : 'لا بند بعد. ما سجّلته في «المال» يظهر في الاقتراحات.' }}</p>
          </section>
          <section v-if="!q" class="fm-card"><header><h2>الحبر والسرعة</h2><small>يقيسها البرنامج من العمل</small></header>
            <div v-for="i in s.data.ink" :key="i.name" class="ce-row ce-c"><b>{{ 'حبر ' + i.name }}</b><span class="m"><i class="ce-tag" :class="i.pending || !i.rate ? 'w' : 'm'">{{ i.pending || !i.rate ? 'لم يكتمل' : 'قياس' }}</i>{{ i.pending || !i.rate ? 'يكتمل بعد تبديل كل لون مرة' : 'من ' + i.cycles + ' تبديل للقارورات' }}</span><span class="v">{{ i.rate ? dz(i.rate) : '—' }}<small>للمتر المربع</small></span></div>
            <div v-if="!s.data.ink.length" class="ce-row ce-c"><b>الحبر</b><span class="m"><i class="ce-tag w">لا قياس بعد</i>سجّل كل قارورة تركّبها في المخزون</span><span class="v">—</span></div>
            <div class="ce-row ce-c"><b>سرعة طباعة اللفّات</b><span class="m"><i class="ce-tag">قاعدة</i>الجودة العادية. العالية 10 والاقتصادية 20</span><span class="v">14 م²<small>في الساعة</small></span></div>
          </section>
          <details v-if="!q" class="fm-card cx-out"><summary>ما لا يدخل في ثمن الساعة<span>حتى لا يُحسب شيء مرتين</span></summary>
            <div v-for="o in outs" :key="o[0]" class="cx-o"><b>{{ o[0] }}</b><span>{{ o[1] }}</span><b>{{ o[2] ? dz(o[2]) : '' }}</b></div>
            <div v-if="doc.skip.length" class="cx-o"><b>ما أخفيته</b><span>{{ doc.skip.length === 1 ? 'اقتراح واحد' : doc.skip.length === 2 ? 'اقتراحان' : doc.skip.length + (doc.skip.length <= 10 ? ' اقتراحات' : ' اقتراحًا') }}</span><button type="button" class="cl-btn sm" :disabled="busy" @click="unskip">أظهرها</button></div>
          </details>
        </div>
        <aside class="fm-side cx-side" @keydown.esc.prevent="leave">
          <section v-if="draft" class="fm-card ce-pane">
            <header><h2>{{ draft.isNew ? (draft.kind === 'gear' ? (draft.v.role === 'support' ? 'جهاز أو تجهيز جديد' : 'ماكينة جديدة') : isWage ? 'أجر جديد' : 'مصروف جديد') : draft.kind === 'work' ? workName(draft.v) : draft.v.name }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
            <form class="ce-form" @submit.prevent="save">
              <template v-if="draft.kind === 'work'">
                <div class="ce-res"><span><b>ثمن الساعة</b><small>{{ mine.noWage ? 'دون أجر من يعمل عليها' : dz(mine.month) + ' ÷ ' + mine.hours + ' ساعة' + (mine.wage ? ' + الأجر' : '') }}</small></span><b>{{ mine.rate ? dz(mine.rate) : '—' }}</b></div>
                <div v-for="k in partsOf(mine)" :key="k.key" v-show="k.rate || k.key === 'wage'" class="cx-sec"><h3><span><i :class="k.key"></i>{{ k.label }}</span><b v-if="k.rate">{{ small(k.rate) }}</b><i v-else class="ce-tag w">ينقص</i></h3>
                  <div v-for="l in k.lines" :key="l.id" class="ce-ln"><button type="button" @click="select(l.kind === 'wage' || doc.costs.some((c) => c.id === l.id) ? 'cost' : 'gear', doc.costs.find((c) => c.id === l.id) || doc.places.find((p) => p.id === l.id))">{{ l.name }}</button><span>{{ small(l.rate) }}</span></div></div>
                <label class="ce-f">ساعات العمل في اليوم<input class="input" type="number" min="0.25" max="24" step="any" v-model="draft.v.perDay"></label>
                <p class="ce-ex">{{ mine.full ? doc.days + ' يومًا × ' + draft.v.perDay + ' ساعات × ' + (mine.role === 'design' ? doc.workPct : doc.machinePct) + '% = ' + mine.hours + ' ساعة في الشهر. الباقي راحة وتجهيز.' : doc.days + ' يومًا × ' + Math.round(mine.hours / doc.days * 10) / 10 + ' = ' + mine.hours + ' ساعة في الشهر.' }} كلما قلّت الساعات زاد ثمن الساعة.</p>
              </template>
              <template v-else>
                <label v-if="draft.isNew && draft.kind === 'gear' && s.data.money.assets.length" class="ce-f">خذه من مشتريات «المال» (اختياري)<select class="input" @change="fromAsset"><option value="">اكتبه يدويًا</option><option v-for="m in s.data.money.assets" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select></label>
                <label v-if="draft.isNew" class="ce-f">الاسم<input class="input" v-model="draft.v.name" :placeholder="draft.kind === 'gear' ? (draft.v.role === 'support' ? 'مثال: هاتف، طاولة' : 'مثال: طابعة DTF') : isWage ? 'مثال: أجر الطابع' : 'مثال: الكراء'"></label>
                <div class="ce-res"><span><b>في الشهر</b><small>{{ draft.kind === 'gear' ? (mine?.ended ? 'رجع ثمنه، ونترك ' + doc.keep + '% للبديل' : mine ? dz(mine.wear) + ' من ثمنه' + (mine.fund ? ' + ' + dz(mine.fund) + ' صيانة' : '') : '') : isWage ? 'أجر' : draft.v.freq === 'avg' ? (calc.next.readings[draft.v.id] ? 'من «المال»: ' + rhythm(calc.next.readings[draft.v.id], draft.v.span) : 'ينتظر «المال»') : draft.v.every > 1 ? 'المبلغ مقسوم على مدته' : 'كما يُدفع' }}</small></span><b>{{ dz(monthly) }}</b></div>
                <template v-if="draft.kind === 'gear'">
                  <div class="ce-2"><label class="ce-f">الثمن (دج)<input class="input" type="number" min="0" step="any" :value="draft.v.price" @input="setPrice($event.target.value)"></label>
                  <label class="ce-f">يُقسم على<select class="input" v-model="draft.v.life"><option :value="null">{{ yearsOf(+doc.life) }}</option><option v-for="n in LIVES.filter((n) => n !== +doc.life).concat(draft.v.life && !LIVES.includes(draft.v.life) ? [draft.v.life] : [])" :key="n" :value="n">{{ yearsOf(n) }}</option></select></label></div>
                  <label class="ce-f">للصيانة كل سنة، من ثمنه (٪)<input class="input" type="number" min="0" max="100" step="any" :value="draft.pct" @change="setPct($event.target.value)"></label>
                  <label v-if="draft.isNew && draft.v.role !== 'support'" class="ce-f">ساعات العمل في اليوم<input class="input" type="number" min="0.25" max="24" step="any" v-model="draft.v.perDay"></label>
                </template>
                <template v-else-if="draft.v.freq === 'avg'">
                  <label class="ce-f">البند في «المال»<select class="input" v-model="draft.v.account"><option value="" disabled>اختر البند</option><option v-for="a in s.data.accounts" :key="a.value" :value="a.value">{{ a.label }}</option></select></label>
                  <div class="ce-f">كل دفعة تغطي<div class="ce-chips"><button v-for="o in [[0, 'تلقائي'], ...COVERS]" :key="o[0]" type="button" class="ce-chip" :class="{on: (draft.v.span || 0) === o[0]}" :aria-pressed="(draft.v.span || 0) === o[0]" @click="draft.v.span = o[0]">{{ o[1] }}</button></div></div>
                </template>
                <div v-else class="ce-2"><label class="ce-f">المبلغ (دج)<input class="input" type="number" min="0" step="any" v-model="draft.v.amount"></label>
                  <label class="ce-f">يغطي<select class="input" :value="draft.v.every" @change="setEvery(+$event.target.value)"><option v-for="n in [...new Set([...LONG, +draft.v.every])].sort((a, b) => a - b)" :key="n" :value="n">{{ n === 1 ? 'شهر' : covers(n) }}</option></select></label></div>
                <div class="ce-f">{{ isWage ? 'على ماذا يعمل؟' : 'يخدم من؟' }}<div class="ce-chips"><button v-for="c in choices" :key="c.id" type="button" class="ce-chip" :class="{on: keys.includes(c.id)}" :aria-pressed="keys.includes(c.id)" @click="toggleTo(c.id)">{{ c.name }}</button></div></div>
                <div v-if="keys.length > 1 && !isWage" class="cx-sec"><h3>نصيب كل واحد</h3>
                  <label v-for="k in keys" :key="k" class="cx-pc"><span>{{ choices.find((c) => c.id === k)?.name }}</span><input class="input" type="number" min="0" max="100" step="any" :value="Math.round(weights[k] * 10) / 10" @change="setShare(k, $event.target.value)"><span>٪</span></label>
                  <p class="ce-ex">{{ draft.v.split ? 'المجموع 100٪ دائمًا.' : 'مقترح حسب ساعات كل عمل.' }}</p></div>
                <p v-else-if="isWage && keys.length > 1" class="ce-ex">يدخل أجر الساعة كاملًا في كل عمل، لأنه يعمل على واحد في كل مرة.</p>
                <div v-if="inHour.length" class="cx-sec"><h3>كم يدخل في الساعة</h3><div v-for="x in inHour" :key="x.id" class="ce-ln"><span>{{ x.name }}</span><b>{{ small(x.rate) }}</b></div></div>
              </template>
              <div v-if="moved.length" class="cx-sec"><h3>ثمن الساعة بعد الحفظ</h3><div v-for="x in moved" :key="x.id" class="ce-ln"><span>{{ x.name }}</span><span><s>{{ small(x.from) }}</s> <b>{{ small(x.to) }}</b></span></div></div>
              <details v-if="!draft.isNew || draft.kind === 'cost' && !isWage" class="ce-more"><summary>خيارات أخرى</summary><div class="ce-form in">
                <label v-if="!draft.isNew" class="ce-f">الاسم<input class="input" v-model="draft.v.name"></label>
                <template v-if="draft.kind !== 'cost'">
                  <label class="ce-f">ماذا تفعل؟<select class="input" v-model="draft.v.role"><option value="">{{ mine?.guessed ? 'حسب اسمها: ' + ROLES[mine.role] : 'حسب اسمها' }}</option><option v-for="(name, k) in ROLES" :key="k" :value="k">{{ name }}</option></select></label>
                  <div class="ce-f">متى اشتريتها؟<span class="ce-2">
                    <select class="input" aria-label="الشهر" :value="bought.m" @change="setBought('m', $event.target.value)"><option v-for="(m, i) in MONTHS" :key="i" :value="i + 1">{{ m }}</option></select>
                    <select class="input" aria-label="السنة" :value="bought.y" @change="setBought('y', $event.target.value)"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></span></div>
                  <button v-if="draft.kind === 'work' && draft.v.ok && !changed" type="button" class="cl-btn ce-del" :disabled="busy" @click="unapprove">تراجع عن اعتماد {{ dz(draft.v.ok.rate) }}</button>
                </template>
                <template v-else>
                  <div v-if="draft.v.cat !== WAGES" class="ce-f">من أين المبلغ؟<span class="ce-seg"><button type="button" :class="{on: draft.v.freq === 'avg'}" :aria-pressed="draft.v.freq === 'avg'" @click="draft.v.freq = 'avg'">من «المال»</button><button type="button" :class="{on: draft.v.freq !== 'avg'}" :aria-pressed="draft.v.freq !== 'avg'" @click="setEvery(+draft.v.every || 1)">أكتبه</button></span></div>
                  <label v-else class="ce-f">كم عاملًا في هذا المبلغ؟<input class="input" type="number" min="1" max="500" v-model="draft.v.people"></label>
                  <div class="ce-f">الصنف<ListPicker v-model="draft.v.cat" :list="doc.cats" value-key="id" label-key="name" noun="صنف" :adapter="catList"/></div>
                </template></div></details>
              <details v-if="draft.v.pieces?.length > 1" class="ce-more"><summary>الدفعات<span>{{ draft.v.pieces.length }}</span></summary><div class="ce-form in"><div v-for="b in draft.v.pieces" :key="b.key" class="ce-ln"><span>{{ b.name }}</span><b>{{ dz(b.amount) }}</b></div></div></details>
              <details v-if="draft.kind === 'gear' && !draft.isNew && (mine.fund || draft.v.buys.length)" class="ce-more"><summary>صندوق الأعطال<span v-if="box" :class="{bad: box.balance < 0}">{{ box.balance < 0 ? 'ناقص ' : '' }}{{ dz(Math.abs(box.balance)) }}</span></summary><div class="ce-form in">
                <small v-if="box" class="ce-ex">جُمع {{ dz(box.saved) }}، وصُرف {{ dz(box.spent) }}. رقم للمتابعة، والمال نفسه يبقى في صندوق المحل.</small>
                <div v-for="(b, i) in draft.v.buys" :key="b.id" class="ce-buy"><span>{{ b.name }}<small>{{ monthName(b.date) }}{{ b.journal ? ' · من «المال»' : '' }}</small></span><b>{{ dz(b.amount) }}</b><button type="button" class="ce-x" :aria-label="'حذف ' + b.name" @click="draft.v.buys.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
                <small class="ce-ex">اشتريت لها قطعة؟ اخترها من «المال» أو اكتبها، وتُخصم من الصندوق.</small>
                <select v-if="spendChoices.length" class="input" v-model="buy.journal" aria-label="اختر من المال" @change="pickSpend"><option value="">اختر دفعة مسجلة في «المال» (اختياري)</option><option v-for="m in spendChoices" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select>
                <div class="ce-new"><input class="input" v-model="buy.name" placeholder="ماذا اشتريت؟" aria-label="ماذا اشتريت" @keydown.enter.prevent="addBuy"><input class="input" type="number" min="0" step="any" v-model="buy.amount" :readonly="!!buy.journal" placeholder="كم؟" aria-label="المبلغ" @keydown.enter.prevent="addBuy"><button type="button" class="cl-btn" @click="addBuy">سجّل</button></div>
              </div></details>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div v-if="changed || draft.isNew || draft.kind !== 'work'" class="ce-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !changed && !draft.isNew">احفظ</button><button type="button" class="cl-btn" @click="close">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></div>
            </form>
          </section>
          <template v-else>
            <section class="fm-card"><header><h2>تكلفة الشهر</h2></header>
              <div v-for="r in rows" :key="r.label" class="ce-l"><span>{{ r.label }}</span><b>{{ dz(r.value) }}</b></div>
              <div class="ce-l cx-sum"><b>المجموع</b><b>{{ dz(saved.next.total) }}</b></div>
            </section>
            <div v-if="lost" class="alert warn">لم يُوزَّع بعد: {{ lost }}. أضف ماكينة لها ثمن ساعة.</div>
            <section v-if="works.length" id="ce-orders" class="fm-card"><header><h2>ثمن الساعة في الطلبات</h2></header>
              <div class="ce-oh"><span></span><span>القديم</span><span>الجديد</span></div>
              <div v-for="r in orderRows" :key="r.key" class="ce-o"><span>{{ r.label }}<small>{{ r.note }}</small></span><span :class="{was: s.data.orders.on && r.next && r.old}">{{ r.old == null ? '—' : dz(r.old) }}</span><b>{{ r.next ? dz(r.next) : '—' }}</b></div>
              <div class="ce-form"><p class="ce-ex">{{ s.data.orders.on ? (newer ? 'تغيّرت التكلفة منذ آخر اعتماد. الطلبات ما زالت على الأرقام المعتمدة.' : 'الطلبات الجديدة تحسب بهذه الأرقام. ما حُفظ من قبل لم يتغيّر.') : s.data.orders.noWages ? 'أجب عن سؤال الأجور أولًا، وإلا نقصت التكلفة.' : canUse ? 'الطلبات المحفوظة لا تتغيّر، ويمكنك الرجوع. ما ينقصه الأجر يبقى على القديم.' : 'ما ينقصه الأجر لا يُعتمد، لأن ثمنه يظهر أقل من الحقيقة.' }}</p>
              <div class="btn-row"><button v-if="!s.data.orders.on || newer" type="button" class="cl-btn primary" :disabled="busy || !canUse" @click="setOrders(true)">{{ s.data.orders.on ? 'حدّث الأرقام' : 'استعملها في الطلبات الجديدة' }}</button><button v-if="s.data.orders.on" type="button" class="cl-btn" :disabled="busy" @click="setOrders(false)">ارجع إلى القديم</button></div></div>
            </section>
            <details class="fm-card ce-rules"><summary>طريقة الحساب</summary>
              <div class="ce-form">
                <p class="ce-ex">ثمن الساعة = تكلفة الشهر ÷ الساعات المنتجة + أجر من يعمل. القيم التالية معتادة في المطابع، وتعمل دون أن تغيّرها.</p>
                <label class="ce-f">الدوام في اليوم<span class="ce-unit"><input class="input" type="number" min="1" max="24" step="any" v-model="rules.open"><span>ساعة</span></span></label>
                <label class="ce-f">أيام العمل في الشهر<span class="ce-unit"><input class="input" type="number" min="1" max="31" v-model="rules.days"><span>يومًا</span></span></label>
                <div class="ce-2"><label class="ce-f">المنتج من وقت الماكينة %<input class="input" type="number" min="10" max="100" v-model="rules.machinePct"></label>
                <label class="ce-f">المنتج من وقت المصمم %<input class="input" type="number" min="10" max="100" v-model="rules.workPct"></label></div>
                <label class="ce-f">عمر الماكينة المعتاد<span class="ce-unit"><input class="input" type="number" min="1" max="600" v-model="rules.life"><span>شهرًا</span></span></label>
                <label class="ce-f">بعد انتهاء العمر نحسب للبديلة<span class="ce-unit"><input class="input" type="number" min="0" max="100" v-model="rules.keep"><span>%</span></span></label>
                <button v-if="rulesChanged" type="button" class="cl-btn primary" :disabled="busy" @click="saveRules">حفظ</button>
              </div>
            </details>
          </template>
        </aside>
      </div>
    </div>
  </div>`,
  };
}
