// Cost engine, stage 1: work places (with their breakdown fund) and monthly expenses. Managers only.
// The server does all the arithmetic (atelier/costing.py); a draft is previewed before it is saved.
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from "./vendor/vue.esm-browser.prod.js";

const MONTHS = ["جانفي", "فيفري", "مارس", "أفريل", "ماي", "جوان", "جويلية", "أوت", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const WAGES = "k2";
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
        if (kind === "place") open("place", { id: newId("p"), name: "", price: "", bought: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), perDay: 4, fund: null, buys: [] }, true);
        else open("cost", { id: newId("c"), name: "", cat: (kind === "wage" ? wageCat.value?.id : doc.value.cats.find((c) => c.id !== WAGES)?.id) || doc.value.cats[0]?.id || "", amount: "", every: 3, freq: "m", account: "", to: "all" }, true);
      };
      // the wages category made with the page; the workshop may rename or delete it
      const wageCat = computed(() => doc.value?.cats.find((c) => c.id === WAGES));
      const showPart = (id) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
      // the document as it would be once the draft is applied
      const applied = (forPreview) => {
        const out = clone(doc.value), d = draft.value;
        if (!d) return out;
        const key = d.kind === "place" ? "places" : "costs", v = clone(d.v);
        if (forPreview && !v.name.trim()) v.name = "· " + v.id;
        if (forPreview && d.kind === "cost" && v.to !== "all" && !v.to.length) v.to = "all";
        if (forPreview && d.kind === "cost" && v.freq === "avg" && !v.account) Object.assign(v, { freq: "m", amount: 0 });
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

      const persist = async (next, message) => {
        busy.value = true;
        try {
          s.data = await call("cost_save", { data: JSON.stringify(next) }, true);
          if (message) toast(message);
          return true;
        } finally { busy.value = false; }
      };
      const save = async () => {
        const d = draft.value;
        if (d.kind === "place" && (buy.name || buy.amount)) { err.value = "اضغط «سجّل» لما اشتريته، أو امسح الخانتين."; return; }
        try { await persist(applied(false), "حُفظ"); close(); } catch (e) { err.value = e.message; }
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
      const rules = reactive({ life: 60, days: 24, keep: 30 });
      watch(doc, (d) => d && Object.assign(rules, { life: d.life, days: d.days, keep: d.keep }), { immediate: true });
      const rulesChanged = computed(() => !!doc.value && ["life", "days", "keep"].some((k) => String(rules[k]) !== String(doc.value[k])));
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
        if (m) Object.assign(draft.value.v, { name: draft.value.v.name || m.name, price: m.amount, bought: m.date.slice(0, 7) });
      };

      // ---- lists and figures
      const hit = (x) => !q.value.trim() || x.name.toLowerCase().includes(q.value.trim().toLowerCase());
      const places = computed(() => (doc.value?.places || []).filter(hit));
      const groups = computed(() => (doc.value?.cats || []).map((c) => ({ ...c, items: doc.value.costs.filter((x) => x.cat === c.id && hit(x)), total: saved.value.cats[c.id] || 0 })).filter((g) => g.items.length));
      const parts = computed(() => {
        const wages = groups.value.filter((g) => g.id === WAGES), rest = groups.value.filter((g) => g.id !== WAGES);
        const sum = (l) => l.reduce((a, g) => a + g.total, 0);
        return [wages.length && { key: "wages", title: wages[0].name, groups: wages, total: sum(wages) },
          rest.length && { key: "rest", title: "المصاريف", groups: rest, total: sum(rest) }].filter(Boolean);
      });
      // hour costs that saving this expense would change
      const moved = computed(() => (draft.value?.kind === "cost" && preview.value ? doc.value.places.map((p) => ({ id: p.id, name: p.name, from: saved.value.places[p.id].rate, to: preview.value.places[p.id]?.rate ?? 0 })).filter((x) => Math.round(x.from) !== Math.round(x.to)) : []));
      const whom = (c) => {
        if (c.to === "all") return "كل الأماكن";
        const t = doc.value.places.filter((p) => c.to.includes(p.id));
        return t.length === 1 ? t[0].name : t.length + " أماكن";
      };
      const when = (c) => {
        if (c.freq === "n") return dz(c.amount) + " كل " + monthCount(c.every);
        if (c.freq === "avg") { const n = saved.value.averages[c.account]?.months; return n ? "متوسط " + monthCount(n) + " من «المال»" : "من «المال»، هذا الشهر"; }
        return "كل شهر";
      };
      const figures = computed(() => {
        const c = saved.value;
        return [
          { key: "total", label: "تكلفة الشهر", value: c ? dz(c.total) : "—", to: "ce-costs", icon: "wallet" },
          { key: "places", label: "أماكن العمل", value: doc.value ? doc.value.places.length : "—", to: "ce-places", icon: "printer" },
          ...(wageCat.value ? [{ key: "wages", label: wageCat.value.name + " في الشهر", value: c ? dz(c.cats[WAGES] || 0) : "—", to: "ce-costs", icon: "users" }] : []),
          { key: "fund", label: "في صناديق الأعطال", value: c ? dz(c.balance) : "—", to: "ce-places", icon: "box" },
        ];
      });
      const rows = computed(() => {
        const c = saved.value;
        return [{ label: "استهلاك الماكينات", value: c.wear }, { label: "صندوق الأعطال", value: c.fund },
          ...doc.value.cats.map((k) => ({ label: k.name, value: c.cats[k.id] || 0 }))].filter((r) => r.value);
      });
      const lost = computed(() => doc.value.costs.filter((c) => saved.value.lost.includes(c.id)).map((c) => c.name).join("، "));
      // the draft's own numbers
      const mine = computed(() => (draft.value?.kind === "place" ? calc.value?.places[draft.value.v.id] : null));
      const monthly = computed(() => (draft.value?.kind === "cost" ? calc.value?.costs[draft.value.v.id] || 0 : 0));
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

      return { state, s, doc, calc, saved, menu, wageCat, showPart, parts, moved, draft, busy, err, q, buy, load, select, addNew, close, leave, save, remove, importOld, rules, rulesChanged, saveRules, catList,
        pickSpend, spendChoices, addBuy, fromAsset, places, groups, whom, when, figures, rows, lost, mine, monthly, bought, setBought, years, toggleTo, MONTHS, monthName, dz, go };
    },
    template: `
  <div class="money-page costing">
    <header class="fm-band">
      <Icon name="tag" :size="21"/><div class="fm-title" data-guide-launcher><h1><button type="button" title="عرض الكل" @click="q = ''; leave()">التسعير</button></h1></div>
      <div class="fm-figs" role="group" aria-label="أرقام التكلفة">
        <button v-for="f in figures" :key="f.key" type="button" @click="showPart(f.to)"><Icon :name="f.icon" :size="22"/><span><small>{{ f.label }}</small><b>{{ f.value }}</b></span></button>
      </div>
      <div class="btn-row fm-acts"><div class="cl-pop-host"><button type="button" class="fm-new" :disabled="!s.data || busy" :aria-expanded="menu" @click.stop="menu = !menu">إضافة</button>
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
          <div v-if="s.data.canImport" class="alert ce-import">عندك تكاليف في الإعدادات ← «تكاليف التشغيل». <button type="button" class="cl-btn sm" :disabled="busy" @click="importOld">انقلها إلى هنا</button></div>
          <section id="ce-places" class="fm-card"><header><h2>الماكينات وأماكن العمل</h2></header>
            <button v-for="p in places" :key="p.id" type="button" class="ce-row" :class="{on: draft?.v.id === p.id}" :aria-pressed="draft?.v.id === p.id" @click="select('place', p)">
              <span><b>{{ p.name }}</b><small :class="{bad: saved.places[p.id].balance < 0}">{{ saved.places[p.id].balance < 0 ? 'الصندوق ناقص' : 'في الصندوق' }} {{ dz(Math.abs(saved.places[p.id].balance)) }}</small></span>
              <span class="m">{{ dz(saved.places[p.id].total) }} في الشهر · {{ saved.places[p.id].hours }} ساعة</span>
              <span class="v">{{ dz(saved.places[p.id].rate) }}<small>للساعة</small></span></button>
            <p v-if="!places.length" class="ce-hint">{{ q ? 'لا نتيجة.' : 'أضف أول ماكينة أو مكان عمل: اسمه، وثمنه، وساعاته.' }}</p>
          </section>
          <div id="ce-costs">
          <section v-for="p in parts" :key="p.key" class="fm-card"><header><h2>{{ p.title }}</h2><span class="ce-sum">{{ dz(p.total) }} في الشهر</span></header>
            <template v-for="g in p.groups" :key="g.id">
              <div v-if="p.key === 'rest'" class="ce-grp"><span>{{ g.name }}</span><span>{{ dz(g.total) }}</span></div>
              <button v-for="c in g.items" :key="c.id" type="button" class="ce-row" :class="{on: draft?.v.id === c.id}" :aria-pressed="draft?.v.id === c.id" @click="select('cost', c)">
                <span><b>{{ c.name }}</b><small>{{ when(c) }}</small></span><span class="m">{{ whom(c) }}</span><span class="v">{{ dz(saved.costs[c.id]) }}<small>في الشهر</small></span></button>
            </template>
          </section>
          <section v-if="!parts.length" class="fm-card"><header><h2>الأجور والمصاريف</h2></header><p class="ce-hint">{{ q ? 'لا نتيجة.' : 'أضف الكراء والكهرباء والإنترنت والأجور.' }}</p></section>
          </div>
        </div>
        <aside class="fm-side" @keydown.esc="leave">
          <section v-if="draft && draft.kind === 'place'" class="fm-card ce-pane">
            <header><h2>{{ draft.isNew ? 'ماكينة جديدة' : draft.v.name }}</h2></header>
            <form class="ce-form" @submit.prevent="save">
              <label v-if="draft.isNew && s.data.money.assets.length" class="ce-f">خذها من مشتريات «المال» (اختياري)<select class="input" @change="fromAsset"><option value="">اكتبها يدويًا</option><option v-for="m in s.data.money.assets" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select></label>
              <label class="ce-f">اسم الماكينة<input class="input" v-model="draft.v.name" placeholder="مثال: طابعة DTF"></label>
              <label class="ce-f">ثمنها<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.price"><span>دج</span></span></label>
              <div class="ce-f">متى اشتريتها؟<span class="ce-2">
                <select class="input" aria-label="الشهر" :value="bought.m" @change="setBought('m', $event.target.value)"><option v-for="(m, i) in MONTHS" :key="i" :value="i + 1">{{ m }}</option></select>
                <select class="input" aria-label="السنة" :value="bought.y" @change="setBought('y', $event.target.value)"><option v-for="y in years" :key="y" :value="y">{{ y }}</option></select></span></div>
              <label class="ce-f">كم ساعة تعمل في اليوم؟<span class="ce-unit"><input class="input" type="number" min="0.25" max="24" step="any" v-model="draft.v.perDay"><span>ساعة</span></span></label>
              <div class="ce-opt"><b class="ce-h4">صندوق الأعطال والصيانة</b>
                <label class="ce-f">تدّخر لها كل شهر<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.fund" :placeholder="mine ? mine.autoFund : ''"><span>دج</span></span><small class="ce-ex">إن تركتها فارغة نحسبها: 10% من ثمنها في السنة</small></label>
                <div v-if="mine" class="ce-bal" :class="{neg: mine.balance < 0}"><span><b>{{ mine.balance < 0 ? 'ناقص في الصندوق' : 'في الصندوق الآن' }}</b><small>جُمع {{ dz(mine.saved) }}، وصُرف {{ dz(mine.spent) }}</small></span><b>{{ dz(Math.abs(mine.balance)) }}</b></div>
                <small class="ce-ex">رقم للمتابعة منذ تاريخ الشراء، وليس مالًا معزولًا: المال نفسه يبقى في صندوق المحل.</small>
                <div v-for="(b, i) in draft.v.buys" :key="b.id" class="ce-buy"><span>{{ b.name }}<small>{{ monthName(b.date) }}{{ b.journal ? ' · من «المال»' : '' }}</small></span><b>{{ dz(b.amount) }}</b><button type="button" class="ce-x" :aria-label="'حذف ' + b.name" @click="draft.v.buys.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
                <small class="ce-ex">اشتريت لها شيئًا؟ سجّله هنا ويُخصم من الصندوق. الدفع نفسه يُسجَّل في «المال».</small>
                <select v-if="spendChoices.length" class="input" v-model="buy.journal" aria-label="اختر من المال" @change="pickSpend"><option value="">اختر دفعة مسجلة في «المال» (اختياري)</option><option v-for="m in spendChoices" :key="m.journal" :value="m.journal">{{ m.name }} · {{ dz(m.amount) }}</option></select>
                <div class="ce-new"><input class="input" v-model="buy.name" placeholder="ماذا اشتريت؟" aria-label="ماذا اشتريت" @keydown.enter.prevent="addBuy"><input class="input" type="number" min="0" step="any" v-model="buy.amount" :readonly="!!buy.journal" placeholder="كم؟" aria-label="المبلغ" @keydown.enter.prevent="addBuy"><button type="button" class="cl-btn" @click="addBuy">سجّل</button></div>
              </div>
              <template v-if="mine">
                <p class="ce-ttl">كم تكلفك في الشهر</p>
                <div v-if="+draft.v.price" class="ce-ln"><span><b>{{ mine.ended ? 'لشراء ماكينة بديلة' : 'من ثمنها' }}</b><small>{{ mine.ended ? 'ثمنها رجع، ونترك ' + doc.keep + '% للبديلة' : dz(draft.v.price) + ' على ' + doc.life + ' شهرًا' }}</small></span><b>{{ dz(mine.wear) }}</b></div>
                <div class="ce-ln"><span><b>لصندوق الأعطال</b><small>ما تدّخره لها كل شهر</small></span><b>{{ dz(mine.fund) }}</b></div>
                <div class="ce-ln"><span><b>من مصاريف المحل</b><small>الكراء والكهرباء والأجور</small></span><b>{{ dz(mine.shared) }}</b></div>
                <div class="ce-res"><span><b>الساعة تكلفك</b><small>{{ mine.hours ? dz(mine.total) + ' ÷ ' + mine.hours + ' ساعة' : 'اكتب ساعات العمل' }}</small></span><b>{{ mine.hours ? dz(mine.rate) : '—' }}</b></div>
              </template>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div class="ce-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button type="button" class="cl-btn" @click="close">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></div>
            </form>
          </section>
          <section v-else-if="draft" class="fm-card ce-pane">
            <header><h2>{{ draft.isNew ? 'مصروف جديد' : draft.v.name }}</h2></header>
            <form class="ce-form" @submit.prevent="save">
              <label class="ce-f">الاسم<input class="input" v-model="draft.v.name" placeholder="مثال: الكراء"></label>
              <div class="ce-f">الصنف<ListPicker v-model="draft.v.cat" :list="doc.cats" value-key="id" label-key="name" noun="صنف" :adapter="catList"/></div>
              <div class="ce-f">كم مرة؟<span class="ce-seg"><button v-for="o in [['m','كل شهر'],['n','كل عدة أشهر'],['avg','من المال']]" :key="o[0]" type="button" :class="{on: draft.v.freq === o[0]}" :aria-pressed="draft.v.freq === o[0]" @click="draft.v.freq = o[0]">{{ o[1] }}</button></span></div>
              <label v-if="draft.v.freq === 'avg'" class="ce-f">البند في «المال»<select class="input" v-model="draft.v.account"><option value="" disabled>اختر البند</option><option v-for="a in s.data.accounts" :key="a.value" :value="a.value">{{ a.label }}</option></select><small class="ce-ex">نحسب متوسط آخر 3 أشهر. لا تكتب المبلغ.</small></label>
              <div v-else-if="draft.v.freq === 'n'" class="ce-2"><label class="ce-f">المبلغ (دج)<input class="input" type="number" min="0" step="any" v-model="draft.v.amount"></label><label class="ce-f">كل كم شهرًا؟<input class="input" type="number" min="1" max="120" v-model="draft.v.every"></label></div>
              <label v-else class="ce-f">المبلغ<span class="ce-unit"><input class="input" type="number" min="0" step="any" v-model="draft.v.amount"><span>دج</span></span></label>
              <div class="ce-f">على من يُحسب؟<span class="ce-seg">
                <button type="button" :class="{on: draft.v.to === 'all'}" :aria-pressed="draft.v.to === 'all'" @click="draft.v.to = 'all'">كل الأماكن</button>
                <button type="button" :class="{on: draft.v.to !== 'all'}" :aria-pressed="draft.v.to !== 'all'" :disabled="!doc.places.length" @click="draft.v.to === 'all' && (draft.v.to = [])">أماكن أختارها</button></span></div>
              <div v-if="draft.v.to !== 'all'" class="ce-chips"><button v-for="p in doc.places" :key="p.id" type="button" class="ce-chip" :class="{on: draft.v.to.includes(p.id)}" :aria-pressed="draft.v.to.includes(p.id)" @click="toggleTo(p.id)">{{ p.name }}</button></div>
              <div class="ce-effect"><span>يضيف إلى الشهر<small>يتوزع حسب ساعات الأماكن</small></span><b>{{ dz(monthly) }}</b></div>
              <template v-if="moved.length"><p class="ce-ttl">ثمن الساعة بعد الحفظ</p>
                <div v-for="x in moved" :key="x.id" class="ce-ln"><span>{{ x.name }}</span><span>{{ dz(x.from) }} ← <b>{{ dz(x.to) }}</b></span></div></template>
              <span v-if="err" class="ce-err" role="alert">{{ err }}</span>
              <div class="ce-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button type="button" class="cl-btn" @click="close">إلغاء</button><span class="spacer"></span><button v-if="!draft.isNew" type="button" class="cl-btn danger" :disabled="busy" @click="remove">حذف</button></div>
            </form>
          </section>
          <template v-else>
            <section class="fm-card"><header><h2>تكلفة الشهر</h2></header>
              <div v-for="r in rows" :key="r.label" class="ce-l"><span>{{ r.label }}</span><b>{{ dz(r.value) }}</b></div>
              <div class="ce-l"><b>المجموع</b><b>{{ dz(saved.total) }}</b></div>
            </section>
            <div v-if="lost" class="alert warn">لم يُوزَّع بعد: {{ lost }}. أضف مكان عمل.</div>
            <details class="fm-card ce-rules"><summary>طريقة الحساب</summary>
              <div class="ce-form">
                <label class="ce-f">عمر الماكينة<span class="ce-unit"><input class="input" type="number" min="1" max="600" v-model="rules.life"><span>شهرًا</span></span></label>
                <label class="ce-f">أيام العمل في الشهر<span class="ce-unit"><input class="input" type="number" min="1" max="31" v-model="rules.days"><span>يومًا</span></span></label>
                <label class="ce-f">بعد انتهاء العمر نحسب للبديلة<span class="ce-unit"><input class="input" type="number" min="0" max="100" v-model="rules.keep"><span>%</span></span><small class="ce-ex">صفر: لا نحسب شيئًا</small></label>
                <button v-if="rulesChanged" type="button" class="cl-btn primary" :disabled="busy" @click="saveRules">حفظ</button>
              </div>
            </details>
            <p class="ce-hint">اختر سطرًا لتعديله. هذه الأرقام يستعملها «حساب عمل». أما الطلبات فما زالت تحسب من <a href="/atelier/settings?tab=wages" @click.prevent="go('/settings?tab=wages')">تكاليف التشغيل</a>، فغيّر الأجر أو المصروف في المكانين.</p>
          </template>
        </aside>
      </div>
    </div>
  </div>`,
  };
}
