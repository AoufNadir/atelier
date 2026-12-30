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
      const open = (kind, v, isNew = false) => { draft.value = { kind, v: clone(v), orig: JSON.stringify(v), isNew }; };
      const select = async (kind, row) => {
        if (draft.value?.v.id === row.id) return;
        if (await leave()) open(kind, row);
      };
      const addNew = async (kind) => {
        menu.value = false;
        if (!(await leave())) return;
        const d = new Date();
        if (kind === "place") open("place", { id: newId("p"), name: "", price: "", bought: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), perDay: doc.value.open, role: "", life: null, fund: null, buys: [] }, true);
        else open("cost", { id: newId("c"), name: "", cat: (kind === "wage" ? wageCat.value?.id : doc.value.cats.find((c) => c.id !== WAGES)?.id) || doc.value.cats[0]?.id || "", amount: "", every: 3, freq: "m", account: "", span: 0, people: 1, to: "all" }, true);
      };
      // an expense the books do not hold yet: one amount, and how long it covers
      const addMissing = async (m) => {
        if (!(await leave())) return;
        const wage = m.key === "missing:الأجور", cat = (wage && wageCat.value?.id) || doc.value.cats.find((c) => c.id !== WAGES)?.id || doc.value.cats[0]?.id || "";
        open("bill", { id: newId("c"), name: m.name, cat, amount: "", every: m.every, freq: m.account ? "avg" : "n", account: m.account, span: m.every, people: 1, to: "all" }, true);
      };
      const cover = (n) => Object.assign(draft.value.v, { span: n, every: n });
      // the wages category made with the page; the workshop may rename or delete it
      const wageCat = computed(() => doc.value?.cats.find((c) => c.id === WAGES));
      const showPart = (id) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
      // the document as it would be once the draft is applied
      const applied = (forPreview) => {
        const out = clone(doc.value), d = draft.value;
        if (!d) return out;
        const key = d.kind === "place" ? "places" : "costs", v = clone(d.v);
        if (forPreview && !v.name.trim()) v.name = "· " + v.id;
        if (forPreview && d.kind !== "place" && v.to !== "all" && !v.to.length) v.to = "all";
        if (forPreview && d.kind !== "place" && v.freq === "avg" && !v.account) Object.assign(v, { freq: "m", amount: 0 });
        const i = out[key].findIndex((x) => x.id === v.id);
        if (i < 0) out[key].push(v); else out[key][i] = v;
        return out;
      };
      let timer, latest = 0;
      const stale = ref(false); // the figures shown are not yet those of what is typed
      watch(() => draft.value && JSON.stringify(draft.value.v), (now) => {
        clearTimeout(timer);
        err.value = "";
        const request = ++latest;
        stale.value = !!now && now !== draft.value.orig || !!(now && draft.value.isNew);
        if (!now) return;
        timer = setTimeout(async () => {
          try {
            const out = await call("cost_preview", { data: JSON.stringify(applied(true)) }, true);
            if (request === latest) { preview.value = out; stale.value = false; }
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
      const acceptAll = (rows) => act("cost_accept", { keys: JSON.stringify(rows.map((r) => r.key)) }, rows.length === 1 ? "أُضيف" : "أُضيفت كلها");
      const accept = async (rows) => { if (await leave()) await acceptAll(rows); };
      const skip = async (row) => { if (await leave()) await act("cost_skip", { key: row.key }, "أُخفي. يعود من «طريقة الحساب»"); };
      const unskip = () => act("cost_skip", {}, "عادت الاقتراحات المخفية");
      const approveAll = async () => {
        if (!(await leave())) return;
        const rows = saved.value.next.waiting;
        await act("cost_approve", { prices: JSON.stringify(Object.fromEntries(rows.map((id) => [id, saved.value.next.places[id].rate]))) }, "اعتُمدت. يستعملها «حساب عمل» الآن");
      };
      const unapprove = async () => { if (await act("cost_unapprove", { place: draft.value.v.id }, "رجع الرقم السابق")) close(); };
      const setOrders = async (on) => {
        if (!(await leave())) return;
        if (!(await ask(on ? "تُحسب الطلبات الجديدة بهذه الأرقام؟\nالطلبات السابقة لا تتغيّر." : "ترجع الطلبات الجديدة إلى «تكاليف التشغيل»؟\nالطلبات السابقة لا تتغيّر.", { ok: on ? "استعملها" : "ارجع" }))) return;
        await act("cost_orders", { on: on ? 1 : 0 }, on ? "الطلبات الجديدة تستعمل الأسعار المعتمدة" : "رجعت الطلبات إلى «تكاليف التشغيل»");
      };
      const save = async (approve) => {
        const d = draft.value;
        if (d.kind === "place" && (buy.name || buy.amount)) { err.value = "اضغط «سجّل» لما اشتريته، أو امسح الخانتين."; return; }
        if (d.kind === "bill" && !(+d.v.amount > 0)) { err.value = "اكتب المبلغ."; return; }
        if (approve === true && (!mine.value?.rate || stale.value)) return;
        try { await persist(applied(false), approve === true ? "اعتُمد ثمن الساعة" : "حُفظ", approve === true ? { approve_id: d.v.id, price: mine.value.rate } : {}); close(); } catch (e) { err.value = e.message; }
      };
      const remove = async () => {
        const d = draft.value, next = clone(doc.value);
        if (d.kind === "place") {
          const only = next.costs.find((c) => c.to !== "all" && c.to.length === 1 && c.to[0] === d.v.id);
          if (only) { err.value = "المصروف «" + only.name + "» محسوب على هذا المكان وحده. غيّره أولًا."; return; }
        }
        if (!(await ask("حذف «" + d.v.name + "»؟\nلا يمس «المال» ولا الطلبات.", { ok: "حذف", danger: true }))) return;
        if (d.kind === "place") {
          next.places = next.places.filter((p) => p.id !== d.v.id);
          next.costs.forEach((c) => { if (c.to !== "all") c.to = c.to.filter((x) => x !== d.v.id); });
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
      const hit = (x) => !q.value.trim() || x.name.toLowerCase().includes(q.value.trim().toLowerCase());
      const places = computed(() => (doc.value?.places || []).filter(hit));
      const groups = computed(() => (doc.value?.cats || []).map((c) => ({ ...c, items: doc.value.costs.filter((x) => x.cat === c.id && hit(x)), total: saved.value.next.cats[c.id] || 0 })).filter((g) => g.items.length));
      const parts = computed(() => {
        const wages = groups.value.filter((g) => g.id === WAGES), rest = groups.value.filter((g) => g.id !== WAGES);
        const sum = (l) => l.reduce((a, g) => a + g.total, 0);
        return [wages.length && { key: "wages", title: wages[0].name, groups: wages, total: sum(wages) },
          rest.length && { key: "rest", title: "المصاريف", groups: rest, total: sum(rest) }].filter(Boolean);
      });
      // hour costs that saving this expense would change
      const moved = computed(() => (draft.value && draft.value.kind !== "place" && preview.value ? doc.value.places.map((p) => ({ id: p.id, name: p.name, from: saved.value.next.places[p.id].rate, to: preview.value.next?.places[p.id]?.rate ?? 0 })).filter((x) => Math.round(x.from) !== Math.round(x.to)) : []));
      const whom = (c) => {
        if (c.to === "all") return "كل الأماكن";
        const t = doc.value.places.filter((p) => c.to.includes(p.id));
        return t.length === 1 ? t[0].name : t.length + " أماكن";
      };
      // how a payment repeats, in words
      const rhythm = (x, span) => (x.payments === 1 && !span ? "دفعة واحدة، محسوبة لشهر" : x.every === 1 ? (x.payments === 1 ? "دفعة واحدة" : "متوسط " + monthCount(x.payments)) : "كل دفعة تغطي " + monthCount(x.every));
      const source = (c) => (c.asset || (c.freq === "avg" && saved.value.next.readings[c.id]) ? ["m", "من المال"] : c.freq === "avg" ? ["w", "تنتظر المال"] : ["", "مكتوب"]);
      const when = (c) => {
        const read = saved.value.next.readings[c.id];
        if (read) return rhythm(read, c.span);
        if (c.freq === "avg") return c.amount ? dz(c.amount) + " تغطي " + monthCount(c.span || 1) : "لا دفعة مسجّلة بعد";
        return c.freq === "n" ? dz(c.amount) + " على " + monthCount(c.every) : "كل شهر";
      };
      const proposed = (r) => (r.kind === "replace" ? "مكتوب " + dz(r.was) + "، و«المال» يقول غيره" : r.kind === "fund" ? r.note + "، بدل " + dz(r.was) : r.read ? "من «المال»: " + rhythm(r.read) : r.note);
      const state_ = (id) => ({ ok: ["ok", "معتمد"], wait: ["w", "ينتظر"], changed: ["w", "تغيّر"], support: ["", "تخدم غيرها"], empty: ["", "بلا تكلفة"] })[saved.value.next.places[id].state];
      const figures = computed(() => {
        const c = saved.value, n = c?.next.waiting.length;
        return [
          { key: "total", label: "الورشة تكلفك في الشهر", value: c ? dz(c.next.total) : "—", to: "ce-costs", icon: "wallet" },
          { key: "wait", label: "تنتظر اعتمادك", value: !c ? "—" : n === 0 ? "لا شيء" : n === 1 ? "ماكينة واحدة" : n === 2 ? "ماكينتان" : n + (n <= 10 ? " ماكينات" : " ماكينة"), to: "ce-places", icon: "check" },
          { key: "fund", label: "في صناديق الأعطال", value: c ? dz(c.balance) : "—", to: "ce-places", icon: "box" },
        ];
      });
      const rows = computed(() => {
        const c = saved.value.next;
        return [{ label: "من ثمن الماكينات", value: c.wear }, { label: "الصيانة والأعطال", value: c.fund },
          ...doc.value.cats.map((k) => ({ label: k.name, value: c.cats[k.id] || 0 }))].filter((r) => r.value);
      });
      const lost = computed(() => doc.value.costs.filter((c) => saved.value.next.lost.includes(c.id)).map((c) => c.name).join("، "));
      // the draft's own numbers
      const mine = computed(() => (draft.value?.kind === "place" ? calc.value?.next.places[draft.value.v.id] : null));
      const box = computed(() => (draft.value?.kind === "place" ? calc.value?.places[draft.value.v.id] : null)); // its breakdown fund
      const monthly = computed(() => (draft.value && draft.value.kind !== "place" ? calc.value?.next.costs[draft.value.v.id] || 0 : 0));
      const changed = computed(() => dirty());
      const mustApprove = computed(() => !!mine.value?.rate && mine.value.state !== "support" && Math.abs(mine.value.rate - (draft.value.v.ok?.rate ?? -1)) > 0.01);
      const servingShare = computed(() => mine.value?.cats.support || 0);
      const costShare = computed(() => (mine.value ? Object.values(mine.value.cats).reduce((a, v) => a + v, 0) - servingShare.value : 0));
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
      const toggleTo = (id) => {
        const v = draft.value.v;
        v.to = v.to.includes(id) ? v.to.filter((x) => x !== id) : [...v.to, id];
      };

      return { ROLES, COVERS, LIVES, yearsOf, addMissing, cover, accept, skip, unskip, approveAll, unapprove, setOrders, stale, source, proposed, state_, box, changed, mustApprove, WAGES, servingShare, costShare, monthCount, state, s, doc, calc, saved, menu, wageCat, showPart, parts, moved, draft, busy, err, q, buy, load, select, addNew, close, leave, save, remove, importOld, rules, rulesChanged, saveRules, catList,
        pickSpend, spendChoices, addBuy, fromAsset, places, groups, whom, when, figures, rows, lost, mine, monthly, bought, setBought, years, toggleTo, MONTHS, monthName, dz, go };
    },
    template: `
  <div class="money-page costing">
    <header class="fm-band">
      <Icon name="tag" :size="21"/><div class="fm-title" data-guide-launcher><h1><button type="button" title="عرض الكل" @click="q = ''; leave()">التسعير</button></h1></div>
      <div class="fm-figs" role="group" aria-label="أرقام التكلفة">
        <button v-for="f in figures" :key="f.key" type="button" @click="showPart(f.to)"><Icon :name="f.icon" :size="22"/><span><small>{{ f.label }}</small><b>{{ f.value }}</b></span></button>
      </div>
      <div class="btn-row fm-acts"><button v-if="saved && saved.next.waiting.length" type="button" class="fm-new" :disabled="busy" @click="approveAll">اعتمد الكل</button><div class="cl-pop-host"><button type="button" :class="saved && saved.next.waiting.length ? 'fm-ghost' : 'fm-new'" :disabled="!s.data || busy" :aria-expanded="menu" @click.stop="menu = !menu">إضافة</button>
        <div v-if="menu" class="tm-pop money-menu ns-dropdown-menu"><button type="button" class="tm-pop-row" @click="addNew('place')">ماكينة أو مكان عمل</button><button v-if="wageCat" type="button" class="tm-pop-row" @click="addNew('wage')">أجر</button><button type="button" class="tm-pop-row" @click="addNew('cost')">مصروف</button></div></div></div>
    </header>
    <div class="fm-bar">
      <PricingTabs current="costs" :before="leave"/>
      <span class="fm-gap"></span>
      <label class="fm-search"><Icon name="search" :size="16"/><span class="sr-only">بحث</span><input type="search" v-model="q" placeholder="بحث" @keydown.esc.stop="q = ''"></label>
    </div>
    <div class="money-body">
      <div v-if="s.error" class="alert error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ التحميل…</div>
      <div v-else class="fm-split">
        <div>
          <div v-if="s.data.canImport" class="alert ce-import"><span>عندك ماكينات ومصاريف في الإعدادات ← «تكاليف التشغيل». انقلها أولًا، ثم يكمّل البرنامج ما ينقص.</span> <button type="button" class="cl-btn sm" :disabled="busy" @click="importOld">انقلها</button></div>
          <section v-if="!q && (s.data.suggested.length || s.data.missing.length)" id="ce-suggest" class="fm-card"><header><h2>يقترحها البرنامج</h2><small>لا يدخل شيء في الحساب قبل ضغطك</small><button v-if="s.data.suggested.length > 1" type="button" class="cl-btn sm" :disabled="busy" @click="accept(s.data.suggested)">أضف الكل</button></header>
            <div v-for="r in s.data.suggested" :key="r.key" class="ce-row ce-sg"><span><b>{{ r.name }}</b><small>{{ proposed(r) }}</small></span><span class="v">{{ dz(r.amount) }}<small>{{ r.kind === 'machine' ? 'ثمنها' : 'في الشهر' }}</small></span>
              <span class="btn-row"><button type="button" class="cl-btn sm" :disabled="busy" @click="accept([r])">{{ r.kind === 'replace' || r.kind === 'fund' ? 'حدّث' : 'أضف' }}</button><button type="button" class="ce-x" :disabled="busy" :aria-label="'إخفاء ' + r.name" title="لا يخص الورشة" @click="skip(r)"><Icon name="x" :size="14"/></button></span></div>
            <div v-for="m in s.data.missing" :key="m.key" class="ce-row ce-sg" :class="{on: draft?.kind === 'bill' && draft.v.name === m.name}"><span><b>{{ m.name }}</b><small>{{ m.name === 'الأجور' ? 'لا أجر مسجّل. احسب أجرك أيضًا إن كنت تعمل بنفسك' : 'لا دفعة مسجّلة في «المال»' }}</small></span><span class="v"><i class="ce-tag w">ينقص</i></span>
              <span class="btn-row"><button type="button" class="cl-btn sm" :disabled="busy" @click="addMissing(m)">اكتب المبلغ</button><button type="button" class="ce-x" :disabled="busy" :aria-label="'إخفاء ' + m.name" title="لا يخص الورشة" @click="skip(m)"><Icon name="x" :size="14"/></button></span></div>
          </section>
          <section id="ce-places" class="fm-card"><header><h2>ثمن ساعة كل ماكينة</h2><small>اضغط ماكينة لترى كيف حُسب</small></header>
            <div v-if="places.length" class="ce-mh"><span>الماكينة</span><span>في الشهر دون الأجر</span><span>الآن</span><span>المقترح للساعة</span><span>الحالة</span></div>
            <button v-for="p in places" :key="p.id" type="button" class="ce-row ce-m" :class="{on: draft?.v.id === p.id}" :aria-pressed="draft?.v.id === p.id" @click="select('place', p)">
              <span><b>{{ p.name }}</b><small :class="{bad: saved.places[p.id].balance < 0}">{{ ROLES[saved.next.places[p.id].role] }}{{ saved.places[p.id].balance < 0 ? ' · الصندوق ناقص ' + dz(-saved.places[p.id].balance) : '' }}</small></span>
              <span class="m">{{ dz(saved.next.places[p.id].month) }}</span>
              <span class="m">{{ saved.next.places[p.id].now == null || saved.next.places[p.id].state === 'support' ? '—' : dz(saved.next.places[p.id].now) }}</span>
              <b class="p">{{ saved.next.places[p.id].rate ? dz(saved.next.places[p.id].rate) : '—' }}</b>
              <span><i class="ce-tag" :class="state_(p.id)[0]">{{ state_(p.id)[1] }}</i></span></button>
            <p v-if="!places.length" class="ce-hint">{{ q ? 'لا نتيجة.' : 'لا ماكينة بعد. الماكينات المشتراة في «المال» تظهر أعلاه، أو أضفها من «إضافة».' }}</p>
          </section>
          <div id="ce-costs">
          <section v-for="p in parts" :key="p.key" class="fm-card"><header><h2>{{ p.key === 'rest' ? 'مصاريف الشهر' : p.title }}</h2><span class="ce-sum">{{ dz(p.total) }} في الشهر</span></header>
            <template v-for="g in p.groups" :key="g.id">
              <div v-if="p.key === 'rest' && p.groups.length > 1" class="ce-grp"><span>{{ g.name }}</span><span>{{ dz(g.total) }}</span></div>
              <button v-for="c in g.items" :key="c.id" type="button" class="ce-row ce-c" :class="{on: draft?.v.id === c.id}" :aria-pressed="draft?.v.id === c.id" @click="select('cost', c)">
                <span><b>{{ c.name }}</b><small>{{ whom(c) }}</small></span><span class="m"><i class="ce-tag" :class="source(c)[0]">{{ source(c)[1] }}</i>{{ when(c) }}</span><span class="v">{{ dz(saved.next.costs[c.id]) }}</span></button>
            </template>
          </section>
          <section v-if="!parts.length" class="fm-card"><header><h2>الأجور والمصاريف</h2></header><p class="ce-hint">{{ q ? 'لا نتيجة.' : 'لا مصروف بعد. ما سجّلته في «المال» يظهر في الاقتراحات.' }}</p></section>
          </div>
          <section v-if="!q" class="fm-card"><header><h2>الحبر والسرعة</h2><small>يقيسها البرنامج من العمل</small></header>
            <div v-for="i in s.data.ink" :key="i.name" class="ce-row ce-c"><b>{{ 'حبر ' + i.name }}</b><span class="m"><i class="ce-tag" :class="i.pending || !i.rate ? 'w' : 'm'">{{ i.pending || !i.rate ? 'لم يكتمل' : 'قياس' }}</i>{{ i.pending || !i.rate ? 'يكتمل بعد تبديل كل لون مرة' : 'من ' + i.cycles + ' تبديل للقارورات' }}</span><span class="v">{{ i.rate ? dz(i.rate) : '—' }}<small>للمتر المربع</small></span></div>
            <div v-if="!s.data.ink.length" class="ce-row ce-c"><b>الحبر</b><span class="m"><i class="ce-tag w">لا قياس بعد</i>سجّل كل قارورة تركّبها في المخزون</span><span class="v">—</span></div>
            <div class="ce-row ce-c"><b>سرعة طباعة اللفّات</b><span class="m"><i class="ce-tag">قاعدة</i>الجودة العادية. العالية 10 والاقتصادية 20</span><span class="v">14 م²<small>في الساعة</small></span></div>
          </section>
        </div>
        <aside class="fm-side" @keydown.esc.prevent="leave">
          <section v-if="draft && draft.kind === 'place'" class="fm-card ce-pane">
            <header><h2>{{ draft.isNew ? 'ماكينة جديدة' : draft.v.name }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
            <form class="ce-form" @submit.prevent="save(mustApprove)">
              <div v-if="mine && !draft.isNew" class="ce-how">
                <div v-if="+draft.v.price" class="ce-ln"><span><b>{{ mine.ended ? 'لشراء ماكينة بديلة' : 'من ثمنها' }}</b><small>{{ mine.ended ? 'ثمنها رجع، ونترك ' + doc.keep + '% للبديلة' : dz(draft.v.price) + ' على ' + yearsOf(mine.life) }}</small></span><b>{{ dz(mine.wear) }}</b></div>
                <div v-if="mine.fund" class="ce-ln"><span><b>الصيانة والأعطال</b><small>{{ draft.v.fund == null || draft.v.fund === '' ? '10% من ثمنها في السنة' : 'المبلغ الذي حددته' }}</small></span><b>{{ dz(mine.fund) }}</b></div>
                <template v-if="mine.state !== 'support'">
                  <div v-if="costShare" class="ce-ln"><span><b>من مصاريف الورشة</b><small>حصتها حسب ساعات عملها</small></span><b>{{ dz(costShare) }}</b></div>
                  <div v-if="servingShare" class="ce-ln"><span><b>من ماكينات تخدمها</b><small>كالحاسوب والهاتف</small></span><b>{{ dz(servingShare) }}</b></div>
                  <div class="ce-ln"><span><b>الساعات المنتجة</b><small>{{ mine.full ? doc.days + ' يومًا × ' + draft.v.perDay + ' ساعات × ' + (mine.role === 'design' ? doc.workPct : doc.machinePct) + '%. الباقي تجهيز وراحة وصيانة' : doc.days + ' يومًا × ' + (Math.round(mine.hours / doc.days * 10) / 10) + ' ساعات في اليوم' }}</small></span><b>{{ mine.hours }} ساعة</b></div>
                  <div v-if="mine.wage" class="ce-ln"><span><b>ساعة من يعمل عليها</b><small>أجر العامل ÷ {{ calc.next.personHours }} ساعة منتجة</small></span><b>{{ dz(mine.wage) }}</b></div>
                  <div class="ce-res"><span><b>الساعة تكلفك</b><small>{{ mine.hours ? dz(mine.month) + ' ÷ ' + mine.hours + ' ساعة' + (mine.wage ? ' + أجر ' + dz(mine.wage) : '') : 'اكتب ساعات العمل' }}</small><small v-if="mine.now != null">الرقم المستعمل الآن {{ dz(mine.now) }}</small></span><b>{{ mine.rate ? dz(mine.rate) : '—' }}</b></div>
                  <p v-if="mine.state === 'changed'" class="ce-ex">تغيّر عن المعتمد ({{ dz(draft.v.ok.rate) }}) بأكثر من {{ s.data.drift }}%. المعتمد يبقى مستعملًا حتى توافق.</p>
                </template>
                <p v-else class="ce-ex">لا تُباع ساعتها وحدها، فتكلفتها ({{ dz(mine.month) }} في الشهر) تتوزع على الماكينات التي تنتج.</p>
              </div>
              <details class="ce-more" :open="draft.isNew"><summary v-show="!draft.isNew">تعديل بياناتها</summary><div class="ce-form in">
              <label v-if="draft.isNew && s.data.money.assets.length" class="ce-f">خذها من مشتريات «المال» (اختياري)<select class="input" @change="fromAsset"><option value="">اكتبها يدويًا</option><option v-for="m in s.data.money.assets" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select></label>
              <label class="ce-f">اسم الماكينة<input class="input" v-model="draft.v.name" placeholder="مثال: طابعة DTF"></label>
              <label class="ce-f">ماذا تفعل؟<select class="input" v-model="draft.v.role"><option value="">{{ mine && draft.v.name.trim() ? 'حسب اسمها: ' + (mine.guessed ? ROLES[mine.role] : '…') : 'حسب اسمها' }}</option><option v-for="(name, k) in ROLES" :key="k" :value="k">{{ name }}</option></select></label>
              <label class="ce-f">ثمنها<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.price"><span>دج</span></span></label>
              <div class="ce-f">متى اشتريتها؟<span class="ce-2">
                <select class="input" aria-label="الشهر" :value="bought.m" @change="setBought('m', $event.target.value)"><option v-for="(m, i) in MONTHS" :key="i" :value="i + 1">{{ m }}</option></select>
                <select class="input" aria-label="السنة" :value="bought.y" @change="setBought('y', $event.target.value)"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></span></div>
              <div class="ce-2"><label class="ce-f">كم تعيش؟<select class="input" v-model="draft.v.life"><option :value="null">{{ yearsOf(+doc.life) }} (المعتاد)</option><option v-for="n in LIVES.filter((n) => n !== +doc.life).concat(draft.v.life && !LIVES.includes(draft.v.life) ? [draft.v.life] : [])" :key="n" :value="n">{{ yearsOf(n) }}</option></select></label>
              <label class="ce-f">ساعاتها في اليوم<input class="input" type="number" min="0.25" max="24" step="any" v-model="draft.v.perDay"></label></div>
              <small class="ce-ex">اترك {{ doc.open }} ساعات إن كانت جاهزة طول الدوام. اكتب أقل فقط إن كانت تعمل جزءًا من اليوم.</small>
              <button v-if="!draft.isNew" type="button" class="cl-btn danger ce-del" :disabled="busy" @click="remove">حذف الماكينة</button></div></details>
              <details v-if="!draft.isNew" class="ce-more"><summary>صندوق الأعطال<span v-if="box" :class="{bad: box.balance < 0}">{{ box.balance < 0 ? 'ناقص ' : '' }}{{ dz(Math.abs(box.balance)) }}</span></summary><div class="ce-form in">
                <label class="ce-f">تدّخر لها كل شهر<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.fund" :placeholder="box ? box.autoFund : ''"><span>دج</span></span><small class="ce-ex">فارغة: 10% من ثمنها في السنة</small></label>
                <small v-if="box" class="ce-ex">جُمع {{ dz(box.saved) }}، وصُرف {{ dz(box.spent) }}. رقم للمتابعة، والمال نفسه يبقى في صندوق المحل.</small>
                <div v-for="(b, i) in draft.v.buys" :key="b.id" class="ce-buy"><span>{{ b.name }}<small>{{ monthName(b.date) }}{{ b.journal ? ' · من «المال»' : '' }}</small></span><b>{{ dz(b.amount) }}</b><button type="button" class="ce-x" :aria-label="'حذف ' + b.name" @click="draft.v.buys.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
                <small class="ce-ex">اشتريت لها قطعة؟ اخترها من «المال» أو اكتبها، وتُخصم من الصندوق.</small>
                <select v-if="spendChoices.length" class="input" v-model="buy.journal" aria-label="اختر من المال" @change="pickSpend"><option value="">اختر دفعة مسجلة في «المال» (اختياري)</option><option v-for="m in spendChoices" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select>
                <div class="ce-new"><input class="input" v-model="buy.name" placeholder="ماذا اشتريت؟" aria-label="ماذا اشتريت" @keydown.enter.prevent="addBuy"><input class="input" type="number" min="0" step="any" v-model="buy.amount" :readonly="!!buy.journal" placeholder="كم؟" aria-label="المبلغ" @keydown.enter.prevent="addBuy"><button type="button" class="cl-btn" @click="addBuy">سجّل</button></div>
              </div></details>
              <div v-if="mine && draft.isNew && mine.rate" class="ce-res"><span><b>الساعة تكلفك</b><small>{{ dz(mine.month) }} ÷ {{ mine.hours }} ساعة{{ mine.wage ? ' + أجر ' + dz(mine.wage) : '' }}</small></span><b>{{ dz(mine.rate) }}</b></div>
              <p v-if="mine && mine.rate && !mine.wage && doc.costs.some((c) => c.cat === WAGES)" class="ce-ex">لا أجر في هذه الساعة. إن كان عامل يشغّلها، فاخترها في سطر أجره.</p>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div class="ce-foot btn-row"><button v-if="mustApprove" type="submit" class="cl-btn primary" :disabled="busy || stale">{{ changed || draft.isNew ? 'احفظ واعتمد' : 'اعتمد' }} {{ dz(mine.rate) }}</button><button v-else-if="changed || draft.isNew" type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button v-if="mustApprove && (changed || draft.isNew)" type="button" class="cl-btn" :disabled="busy" @click="save()">حفظ فقط</button><button v-if="draft.v.ok && !changed" type="button" class="cl-btn" :disabled="busy" @click="unapprove">تراجع عن الاعتماد</button><button v-if="changed || draft.isNew" type="button" class="cl-btn" @click="close">إلغاء</button></div>
            </form>
          </section>
          <section v-else-if="draft && draft.kind === 'bill'" class="fm-card ce-pane">
            <header><h2>{{ draft.v.name }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
            <form class="ce-form" @submit.prevent="save()">
              <p class="ce-ex">{{ draft.v.account ? 'لا يمكن للبرنامج معرفة هذا المبلغ. اكتبه مرة واحدة، ثم تُقرأ الدفعات القادمة وحدها من «المال».' : 'اكتب المبلغ مرة واحدة.' }}</p>
              <label class="ce-f">{{ draft.v.name === 'الأجور' ? 'مجموع الأجور' : 'آخر مبلغ دفعته' }}<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.amount"><span>دج</span></span></label>
              <div class="ce-f">يغطي كم؟<div class="ce-chips"><button v-for="o in COVERS" :key="o[0]" type="button" class="ce-chip" :class="{on: draft.v.span === o[0]}" :aria-pressed="draft.v.span === o[0]" @click="cover(o[0])">{{ o[1] }}</button></div></div>
              <label v-if="draft.v.cat === WAGES" class="ce-f">كم عاملًا؟<input class="input" type="number" min="1" max="500" v-model="draft.v.people"></label>
              <div class="ce-effect"><span>يضيف إلى الشهر</span><b>{{ dz(monthly) }}</b></div>
              <p class="ce-ex">هذا الرقم للتكلفة فقط، ولا يخرج من الصندوق. الدفع نفسه يُسجَّل في «المال».</p>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div class="ce-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button type="button" class="cl-btn" @click="close">إلغاء</button><span class="spacer"></span><button type="button" class="cl-btn" @click="draft.kind = 'cost'">خيارات أخرى</button></div>
            </form>
          </section>
          <section v-else-if="draft" class="fm-card ce-pane">
            <header><h2>{{ draft.isNew ? 'مصروف جديد' : draft.v.name }}</h2><button type="button" class="ce-x" aria-label="إغلاق" @click="leave"><Icon name="x" :size="16"/></button></header>
            <form class="ce-form" @submit.prevent="save()">
              <label class="ce-f">الاسم<input class="input" v-model="draft.v.name" placeholder="مثال: الكراء"></label>
              <div class="ce-f">الصنف<ListPicker v-model="draft.v.cat" :list="doc.cats" value-key="id" label-key="name" noun="صنف" :adapter="catList"/></div>
              <div class="ce-f">من أين المبلغ؟<span class="ce-seg"><button v-for="o in [['avg','من المال'],['m','كل شهر'],['n','كل عدة أشهر']]" :key="o[0]" type="button" :class="{on: draft.v.freq === o[0]}" :aria-pressed="draft.v.freq === o[0]" @click="draft.v.freq = o[0]">{{ o[1] }}</button></span></div>
              <template v-if="draft.v.freq === 'avg'"><label class="ce-f">البند في «المال»<select class="input" v-model="draft.v.account"><option value="" disabled>اختر البند</option><option v-for="a in s.data.accounts" :key="a.value" :value="a.value">{{ a.label }}</option></select></label>
              <div class="ce-f">كل دفعة تغطي<div class="ce-chips"><button v-for="o in [[0, 'تلقائي'], ...COVERS]" :key="o[0]" type="button" class="ce-chip" :class="{on: (draft.v.span || 0) === o[0]}" :aria-pressed="(draft.v.span || 0) === o[0]" @click="draft.v.span = o[0]">{{ o[1] }}</button></div><small class="ce-ex">تلقائي: من المدة بين دفعة وأخرى</small></div></template>
              <div v-else-if="draft.v.freq === 'n'" class="ce-2"><label class="ce-f">المبلغ (دج)<input class="input" type="number" min="0" step="any" v-model="draft.v.amount"></label><label class="ce-f">كل كم شهرًا؟<input class="input" type="number" min="1" max="120" v-model="draft.v.every"></label></div>
              <label v-else class="ce-f">المبلغ<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.amount"><span>دج</span></span></label>
              <label v-if="draft.v.cat === WAGES" class="ce-f">كم عاملًا في هذا المبلغ؟<input class="input" type="number" min="1" max="500" v-model="draft.v.people"><small class="ce-ex">من لا يعمل على ماكينة (محاسب، حارس) ضعه في صنف آخر ليتوزع على الكل.</small></label>
              <div class="ce-f">{{ draft.v.cat === WAGES ? 'على أي ماكينات يعمل؟' : 'على من يُحسب؟' }}<span class="ce-seg">
                <button type="button" :class="{on: draft.v.to === 'all'}" :aria-pressed="draft.v.to === 'all'" @click="draft.v.to = 'all'">كل الأماكن</button>
                <button type="button" :class="{on: draft.v.to !== 'all'}" :aria-pressed="draft.v.to !== 'all'" :disabled="!doc.places.length" @click="draft.v.to === 'all' && (draft.v.to = [])">أماكن أختارها</button></span></div>
              <div v-if="draft.v.to !== 'all'" class="ce-chips"><button v-for="p in doc.places" :key="p.id" type="button" class="ce-chip" :class="{on: draft.v.to.includes(p.id)}" :aria-pressed="draft.v.to.includes(p.id)" @click="toggleTo(p.id)">{{ p.name }}</button></div>
              <div class="ce-effect"><span>في الشهر<small>{{ draft.v.cat === WAGES ? 'تدخل ساعة العامل في ساعة ماكينته' : 'يتوزع حسب ساعات الأماكن' }}</small></span><b>{{ dz(monthly) }}</b></div>
              <template v-if="moved.length"><p class="ce-ttl">الثمن المقترح للساعة بعد الحفظ</p>
                <div v-for="x in moved" :key="x.id" class="ce-ln"><span>{{ x.name }}</span><span>{{ dz(x.from) }} ← <b>{{ dz(x.to) }}</b></span></div></template>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div class="ce-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button type="button" class="cl-btn" @click="close">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></div>
            </form>
          </section>
          <template v-else>
            <section v-if="doc.places.length" id="ce-orders" class="fm-card"><header><h2>ثمن الساعة في الطلبات</h2></header>
              <div class="ce-oh"><span></span><span>القديم</span><span>المعتمد</span></div>
              <div v-for="r in s.data.orders.rows" :key="r.key" class="ce-o"><span>{{ r.label }}<small>{{ r.places.length ? r.places.join('، ') : r.waiting ? 'تنتظر اعتمادك' : 'لا ماكينة لها' }}</small></span><span :class="{was: s.data.orders.on && r.next}">{{ dz(r.now) }}</span><b>{{ r.next ? dz(r.next) : '—' }}</b></div>
              <div class="ce-form"><p class="ce-ex">{{ s.data.orders.on ? 'الطلبات الجديدة تستعمل المعتمد. ما لا رقم معتمد له يبقى على القديم.' : s.data.orders.ready ? 'الطلبات ما زالت على القديم، من «تكاليف التشغيل». الطلبات السابقة لا تتغيّر في الحالتين.' : s.data.orders.noWages ? 'أضف الأجور أولًا، وإلا نقصت التكلفة.' : 'اعتمد ثمن ساعة ماكينة أولًا.' }}</p>
              <button v-if="!s.data.orders.on" type="button" class="cl-btn primary" :disabled="busy || !s.data.orders.ready" @click="setOrders(true)">استعملها في الطلبات الجديدة</button><button v-else type="button" class="cl-btn" :disabled="busy" @click="setOrders(false)">ارجع إلى القديم</button></div>
            </section>
            <section class="fm-card"><header><h2>تكلفة الشهر</h2></header>
              <div v-for="r in rows" :key="r.label" class="ce-l"><span>{{ r.label }}</span><b>{{ dz(r.value) }}</b></div>
              <div class="ce-l"><b>المجموع</b><b>{{ dz(saved.next.total) }}</b></div>
            </section>
            <div v-if="lost" class="alert warn">لم يُوزَّع بعد: {{ lost }}. أضف ماكينة أو مكان عمل.</div>
            <details class="fm-card ce-rules"><summary>طريقة الحساب</summary>
              <div class="ce-form">
                <p class="ce-ex">ثمن الساعة = تكلفة الشهر ÷ الساعات المنتجة. القيم التالية معتادة في المطابع، وتعمل دون أن تغيّرها.</p>
                <label class="ce-f">الدوام في اليوم<span class="ce-unit"><input class="input" type="number" min="1" max="24" step="any" v-model="rules.open"><span>ساعة</span></span></label>
                <label class="ce-f">أيام العمل في الشهر<span class="ce-unit"><input class="input" type="number" min="1" max="31" v-model="rules.days"><span>يومًا</span></span></label>
                <div class="ce-2"><label class="ce-f">المنتج من وقت الماكينة %<input class="input" type="number" min="10" max="100" v-model="rules.machinePct"></label>
                <label class="ce-f">المنتج من وقت المصمم %<input class="input" type="number" min="10" max="100" v-model="rules.workPct"></label></div>
                <label class="ce-f">عمر الماكينة المعتاد<span class="ce-unit"><input class="input" type="number" min="1" max="600" v-model="rules.life"><span>شهرًا</span></span></label>
                <label class="ce-f">بعد انتهاء العمر نحسب للبديلة<span class="ce-unit"><input class="input" type="number" min="0" max="100" v-model="rules.keep"><span>%</span></span></label>
                <button v-if="rulesChanged" type="button" class="cl-btn primary" :disabled="busy" @click="saveRules">حفظ</button>
                <button v-if="doc.skip.length" type="button" class="cl-btn" :disabled="busy" @click="unskip">أظهر الاقتراحات المخفية ({{ doc.skip.length }})</button>
              </div>
            </details>
          </template>
        </aside>
      </div>
    </div>
  </div>`,
  };
}
