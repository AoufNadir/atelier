import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "./vendor/vue.esm-browser.prod.js";

const defaults = { item_code: "", width_mm: "", height_mm: "", qty: 1, rotation: "auto",
  side_mm: 0, lead_mm: 0, trail_mm: 0, gap_mm: 0 };
const fields = [
  ["side_mm", "هامش كل جانب"], ["lead_mm", "هامش البداية"], ["trail_mm", "هامش النهاية"], ["gap_mm", "بين القطع"],
];

function drawing(plan) {
  const { input, roll_width_mm: width, length_mm: length, bands } = plan;
  const shownLength = Math.min(length, width * 2.6);
  const pieces = [];
  let y = input.lead_mm;
  for (const band of bands) {
    for (let row = 0; row < band.count && y < shownLength && pieces.length < 160; row++) {
      const count = Math.min(band.capacity, input.qty - pieces.length);
      const step = band.width_mm + input.gap_mm;
      const left = (width - (count * step - input.gap_mm)) / 2;
      for (let i = 0; i < count && pieces.length < 160; i++) {
        pieces.push({ x: left + i * step, y, width: band.width_mm, height: band.height_mm });
      }
      y += band.height_mm + input.gap_mm;
    }
  }
  return { width, shownLength, pieces, clipped: shownLength < length || pieces.length < input.qty };
}

export function makeMontagePage({ Icon, call, store, num, money, date, toast }) {
  return {
    components: { Icon },
    props: ["context", "boot"],
    emits: ["close"],
    setup(props, { emit }) {
      const key = `atelier.montage.${props.boot.company}.${props.boot.user}`;
      const initial = props.context?.input || store.get(key);
      const f = reactive({ ...defaults, ...initial, width: initial?.width_mm ? initial.width_mm / 1000 : "",
        height: initial?.height_mm ? initial.height_mm / 1000 : "" });
      const data = ref(null), loadError = ref(""), error = ref(""), busy = ref(false);
      const result = ref(null), machineEdit = ref(null), machineBusy = ref(false), machineError = ref("");
      const roll = computed(() => data.value?.rolls.find((r) => r.item_code === f.item_code));
      const request = computed(() => ({ item_code: f.item_code, width_mm: +f.width * 1000, height_mm: +f.height * 1000,
        qty: +f.qty, rotation: f.rotation, ...Object.fromEntries(fields.map(([field]) => [field, +f[field]])) }));
      const ready = computed(() => !!roll.value && request.value.width_mm > 0 && request.value.height_mm > 0 && request.value.qty > 0);
      const plan = computed(() => result.value?.plan);
      const stockShort = computed(() => plan.value && plan.value.consumed_m2 > result.value.available_m2 + 1e-6);
      const plot = computed(() => plan.value && drawing(plan.value));
      const multipleRolls = computed(() => plan.value && result.value.roll_length_m > 0 && plan.value.length_mm / 1000 > result.value.roll_length_m);
      const load = async () => {
        loadError.value = "";
        try {
          data.value = await call("montage_data");
          if (!roll.value) f.item_code = "";
        } catch (e) { loadError.value = e.message; }
      };
      let timer, revision = 0;
      watch([request, ready, () => data.value?.machine.width_mm], () => {
        const current = ++revision;
        clearTimeout(timer);
        result.value = null;
        error.value = "";
        busy.value = ready.value;
        if (!ready.value) return;
        timer = setTimeout(async () => {
          try {
            const r = await call("calculate_montage", { data: JSON.stringify(request.value) });
            if (current === revision) result.value = r;
          } catch (e) {
            if (current === revision) error.value = e.message;
          } finally {
            if (current === revision) busy.value = false;
          }
        }, 200);
      });
      const editMachine = () => { machineError.value = ""; machineEdit.value = { ...data.value.machine }; };
      const saveMachine = async () => {
        machineError.value = "";
        machineBusy.value = true;
        try {
          data.value.machine = await call("save_montage_machine", machineEdit.value, true);
          machineEdit.value = null;
          toast("حُفظ إعداد الماكينة");
        } catch (e) { machineError.value = e.message; }
        finally { machineBusy.value = false; }
      };
      const accept = () => {
        if (!result.value) return;
        if (props.context) {
          props.context.accept(result.value);
          emit("close");
        } else {
          try {
            const value = result.value.plan.input;
            store.set(key, value);
            if (JSON.stringify(store.get(key)) !== JSON.stringify(value)) throw new Error();
            toast("حُفظ المونتاج في هذا المتصفح");
          } catch { toast("تعذّر حفظ المونتاج في هذا المتصفح", "error"); }
        }
      };
      onMounted(load);
      onBeforeUnmount(() => { revision++; clearTimeout(timer); });
      return { f, data, fields, roll, busy, multipleRolls, error, loadError, load, result, plan, plot, stockShort, editMachine, machineEdit,
        machineError, machineBusy, saveMachine, accept, num, money, date };
    },
    template: `
    <section class="page workspace-page operations-workspace montage-page" @keydown.esc.stop="context && $emit('close')">
      <header class="operations-head montage-head">
        <div class="montage-heading"><h1 tabindex="-1" data-montage-heading>المونتاج الذكي</h1><p class="muted">مونتاج اللفّات</p></div>
        <div class="workspace-actions btn-row">
          <button v-if="context" type="button" class="cl-btn" @click="$emit('close')">{{ context.back }}</button>
          <button type="button" class="cl-btn primary" :disabled="!plan || busy || !!machineEdit" @click="accept"><Icon name="check" :size="16"/>{{ context?.action || 'حفظ المونتاج' }}</button>
        </div>
      </header>
      <div class="operations-body montage-body">
        <p v-if="context" class="montage-context"><Icon name="montage" :size="16"/><span>{{ context.label }}</span></p>
        <div v-if="loadError" class="alert error" role="alert">{{ loadError }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
        <div v-else-if="!data" class="ws-loading" role="status">جارٍ تحميل اللفّات…</div>
        <div v-else class="montage-grid">
          <section class="mn-card montage-panel" :aria-labelledby="context ? 'montage-context-settings' : 'montage-settings'">
            <header class="operations-panel-head"><h2 :id="context ? 'montage-context-settings' : 'montage-settings'">إعدادات المونتاج</h2></header>
            <div class="montage-fields">
              <div class="montage-machine">
                <div><span class="muted">الماكينة</span><b>{{ data.machine.name }}</b><span class="muted">أقصى عرض <bdi>{{ num(data.machine.width_mm / 1000) }}</bdi> م</span></div>
                <button v-if="boot.role === 'manager' && !machineEdit" type="button" class="cl-btn sm" @click="editMachine"><Icon name="gear" :size="14"/>تعديل</button>
              </div>
              <form v-if="machineEdit" class="montage-machine-edit" @submit.prevent="saveMachine">
                <label class="cl-fgroup"><span>اسم الماكينة</span><input class="input" v-model.trim="machineEdit.name" required maxlength="80"></label>
                <label class="cl-fgroup"><span>أقصى عرض للماكينة (مم)</span><input class="input num" type="number" min="1" max="10000" step="any" v-model="machineEdit.width_mm" required></label>
                <p v-if="machineError" class="alert error" role="alert">{{ machineError }}</p>
                <div class="btn-row"><button type="submit" class="cl-btn primary sm" :disabled="machineBusy">حفظ</button><button type="button" class="cl-btn sm" :disabled="machineBusy" @click="machineEdit = null">إلغاء</button></div>
              </form>
              <label class="cl-fgroup"><span>اللفّة من المخزون</span><select class="input" v-model="f.item_code" :disabled="!data.rolls.length"><option value="">اختر لفّة</option><option v-for="r in data.rolls" :key="r.item_code" :value="r.item_code">{{ r.item_name }} · {{ r.width }} م</option></select></label>
              <p v-if="!data.rolls.length" class="muted">أضف لفّة وحدّد عرضها في المخزون لتظهر هنا.</p>
              <p v-else-if="roll" class="muted">عرض اللفّة <bdi>{{ num(roll.width) }}</bdi> م · المتوفر <bdi>{{ num(roll.on_hand) }}</bdi> م²</p>
              <div class="montage-dimension">
                <label class="cl-fgroup"><span>عرض القطعة (م)</span><input class="input num" type="number" min="0" step="any" v-model="f.width"></label>
                <label class="cl-fgroup"><span>ارتفاع القطعة (م)</span><input class="input num" type="number" min="0" step="any" v-model="f.height"></label>
                <label class="cl-fgroup"><span>عدد القطع</span><input class="input num" type="number" min="1" max="10000" step="1" v-model="f.qty"></label>
              </div>
              <label class="cl-fgroup"><span>اتجاه القطعة</span><select class="input" v-model="f.rotation">
                <option value="auto">أقل طول سحب</option><option value="fixed">ثابت · العرض على اللفّة</option><option value="rotated">تدوير 90°</option>
              </select></label>
              <details class="montage-advanced"><summary>الهوامش والتباعد (مم)</summary><div>
                <label v-for="[key, label] in fields" :key="key" class="cl-fgroup"><span>{{ label }}</span><input class="input num" type="number" min="0" max="1000" step="any" v-model="f[key]"></label>
              </div></details>
            </div>
          </section>
          <section class="mn-card montage-panel" :aria-labelledby="context ? 'montage-context-simulation' : 'montage-simulation'">
            <header class="operations-panel-head"><h2 :id="context ? 'montage-context-simulation' : 'montage-simulation'">معاينة توزيع الطباعة</h2><span v-if="plan" class="muted">عرض قابل للطباعة: <bdi>{{ num(plan.usable_width_mm / 1000) }}</bdi> م</span></header>
            <div v-if="error" class="alert error montage-result-note" role="alert">{{ error }}</div>
            <div v-if="stockShort" class="alert warn montage-result-note" role="status">الكمية المتوفرة أقل من الكمية المطلوبة لهذا المونتاج.</div>
            <div v-if="multipleRolls" class="alert warn montage-result-note" role="status">طول السحب أطول من لفّة كاملة ({{ num(result.roll_length_m) }} م). راجع توزيع العمل على دفعات قبل الطباعة.</div>
            <div class="montage-canvas" :aria-busy="busy">
              <figure v-if="plot" class="montage-figure">
                <figcaption>عرض اللفّة <bdi>{{ num(plot.width / 1000) }} م</bdi></figcaption>
                <svg class="montage-roll" :style="{aspectRatio: plot.width + '/' + plot.shownLength}" :viewBox="'0 0 ' + plot.width + ' ' + plot.shownLength" role="img" aria-label="القطع على عرض اللفّة، من بداية السحب إلى نهايته">
                  <rect v-for="(p, i) in plot.pieces" :key="i" v-bind="p" class="montage-piece" vector-effect="non-scaling-stroke"/>
                </svg>
                <div class="montage-feed"><span aria-hidden="true"></span><div><b>اتجاه السحب</b><bdi>{{ num(plan.length_mm / 1000) }} م</bdi></div></div>
                <p v-if="plot.clipped" class="muted">المعاينة تُظهر بداية اللفّة. القياسات تشمل كل القطع.</p>
              </figure>
              <p v-else class="muted" role="status">{{ busy ? 'جارٍ توزيع القطع…' : 'اختر اللفّة وأدخل مقاس القطعة وعددها لعرض التوزيع.' }}</p>
            </div>
            <div v-if="plan" class="montage-legend"><span><i class="printed"></i> مطبوع</span><span><i></i> هدر متوقع</span><span><bdi>{{ num(plan.input.qty) }}</bdi> قطعة</span></div>
            <dl v-if="plan" class="montage-metrics">
              <div><dt>طول السحب</dt><dd><bdi>{{ num(plan.length_mm / 1000) }}</bdi> م</dd></div>
              <div><dt>الخامة المسحوبة</dt><dd><bdi>{{ num(plan.consumed_m2) }}</bdi> م²</dd></div>
              <div><dt>الهدر المتوقع</dt><dd><bdi>{{ num(plan.waste_m2) }}</bdi> م²</dd><small><bdi>{{ num(plan.waste_percent) }}%</bdi></small></div>
              <div v-if="boot.can.finance && !boot.worker"><dt>تكلفة الخامة</dt><dd>{{ result.purchase ? money(result.purchase.cost) : 'غير متاحة' }}</dd><small>{{ result.purchase ? 'آخر شراء · ' + date(result.purchase.date) : 'لا يوجد شراء مسجّل' }}</small></div>
            </dl>
          </section>
        </div>
      </div>
    </section>`,
  };
}
