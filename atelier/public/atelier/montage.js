import { computed, onMounted, onBeforeUnmount, ref } from "./vendor/vue.esm-browser.prod.js";

const studio = "/assets/atelier/atelier/printflow-studio/index.html";
const assetVersion = new URL(import.meta.url).searchParams.get("v");
const origin = location.origin;
const mediaSize = (item) => item.kind === "roll" ? item.width_mm / 1000 + " م" : item.width_mm + " × " + item.height_mm + " مم";
const sameSize = (a, b) => [a.width_mm, a.height_mm].sort((x, y) => x - y).join() === [b.width_mm, b.height_mm].sort((x, y) => x - y).join();

// The frame runs the original PrintFlow editor, worker and PDF exporter.
export function makeMontagePage({ Icon, call, num, money, date, draft }) {
  return {
    components: { Icon },
    props: ["context", "boot"],
    emits: ["close"],
    setup(props, { emit }) {
      const frame = ref(null), data = ref(null), error = ref(""), busy = ref(false);
      const machineEdit = ref(null), result = ref(null), booklet = ref(false);
      const selected = ref(props.context?.input?.item_code || "");
      const cover = ref(props.context?.input?.cover_code || "");
      const catalog = computed(() => data.value?.media || []);
      const choices = computed(() => props.context?.kind
        ? catalog.value.filter((item) => item.kind === props.context.kind) : catalog.value);
      const medium = computed(() => choices.value.find((item) => item.item_code === selected.value));
      const covers = computed(() => medium.value?.kind === "sheet" ? catalog.value.filter((item) =>
        item.kind === "sheet" && item.item_code !== selected.value && sameSize(item, medium.value)) : []);
      const canOffer = computed(() => props.boot.can.order && !props.boot.worker);
      const src = computed(() => {
        const params = new URLSearchParams();
        if (assetVersion) params.set("v", assetVersion);
        if (medium.value) params.set("linked", "1");
        return params.size ? studio + "?" + params : studio;
      });
      async function load() {
        error.value = "";
        try {
          data.value = await call("montage_data");
          if (!medium.value) selected.value = "";
        } catch (e) { error.value = e.message; }
      }
      function selectMedium() {
        error.value = "";
        result.value = null;
        cover.value = "";
        booklet.value = false;
      }
      async function saveMachine() {
        busy.value = true;
        error.value = "";
        try {
          data.value.machine = await call("save_montage_machine", machineEdit.value, true);
          machineEdit.value = null;
        } catch (e) { error.value = e.message; }
        finally { busy.value = false; }
      }
      function reply(type, value) {
        frame.value?.contentWindow?.postMessage(JSON.parse(JSON.stringify({ type, ...value })), origin);
      }
      async function verifyLegacy(job) {
        if (job.kind !== "roll" || job.calcMode !== "quantity" || job.designCount !== 1 ||
            job.blocked || job.qty !== job.placedCount || job.item_code !== selected.value ||
            job.margins?.left !== job.margins?.right || Object.values(job.bleed || {}).some(Boolean)) {
          throw new Error("تعتمد الحاسبة لفّة بتصميم واحد مكرر وهوامش جانبية متساوية.");
        }
        const input = { item_code: selected.value, width_mm: job.width_mm, height_mm: job.height_mm,
          qty: job.qty, side_mm: job.margins.left, lead_mm: job.margins.top,
          trail_mm: job.margins.bottom, gap_mm: job.gap, rotation: job.rotated ? "rotated" : "fixed" };
        const verified = await call("calculate_montage", { data: JSON.stringify(input) });
        if (Math.abs(verified.plan.roll_width_mm - job.rollWidth) > 0.01 ||
            Math.abs(verified.plan.length_mm - job.length) > 0.01) {
          throw new Error("راجع أبعاد اللفّة وترتيب القطع. الكمية المرسومة تختلف عن الكمية التي تعتمدها الحاسبة.");
        }
        return verified;
      }
      async function adopt(message) {
        if (busy.value || !medium.value) return;
        busy.value = true;
        error.value = "";
        result.value = null;
        try {
          let verified;
          if (props.context?.target === "calculator") {
            verified = await verifyLegacy(message.legacy || {});
          } else {
            const job = message.job;
            if (job?.item_code !== selected.value) throw new Error("اختر خامة المخطط ثم أعد الاعتماد.");
            const input = { ...job, cover_code: job.kind === "booklet" ? cover.value || null : null };
            verified = await call("calculate_montage", { data: JSON.stringify(input) }, true);
          }
          if (props.context?.accept) {
            props.context.accept(verified);
            emit("close");
          } else {
            result.value = verified.plan;
            reply("raqmi-studio-accepted");
          }
        } catch (e) {
          error.value = e.message;
          reply("raqmi-studio-rejected", { message: error.value });
        } finally { busy.value = false; }
      }
      function useResult(offer) {
        if (!result.value) return;
        const plan = result.value;
        if (props.context) emit("close");
        draft(plan, offer);
        result.value = null;
      }
      function receive(event) {
        if (event.origin !== origin || event.source !== frame.value?.contentWindow) return;
        const message = event.data;
        if (message?.type === "raqmi-studio-error") error.value = "تعذّر فتح استوديو المونتاج.";
        if (message?.type === "raqmi-studio-view") {
          if (!booklet.value && message.booklet && !result.value) cover.value = props.context?.input?.cover_code || cover.value;
          booklet.value = message.booklet;
        }
        if (message?.type === "raqmi-studio-ready" && medium.value) {
          const job = props.context?.input || {};
          reply("raqmi-studio-job", { context: {
            job, media: medium.value, machine: data.value.machine,
            target: props.context?.target, free: !props.context?.accept,
            saved: job.studio && job.item_code === selected.value ? job : null,
          } });
        } else if (message?.type === "raqmi-studio-adopt") void adopt(message);
        else if (message?.type === "raqmi-studio-close") {
          if (props.context) emit("close");
          else selected.value = "";
        }
      }
      onMounted(() => { window.addEventListener("message", receive); load(); });
      onBeforeUnmount(() => window.removeEventListener("message", receive));
      return { frame, data, selected, cover, covers, medium, choices, src, error, busy, booklet, result, canOffer,
        load, selectMedium, machineEdit, saveMachine, useResult, mediaSize, num, money, date };
    },
    template: `
    <section class="printflow-studio" aria-label="المونتاج الذكي">
      <header class="printflow-studio-context">
        <div class="printflow-studio-title">
          <h1 data-montage-heading tabindex="-1">المونتاج الذكي</h1>
          <span v-if="context" class="muted">{{ context.label }}</span>
        </div>
        <label v-if="data" class="cl-fgroup">
          <span class="printflow-stock-label">الخامة من المخزون <small v-if="medium" class="muted">· المتاح <b>{{ num(medium.available) }} {{ medium.uom }}</b></small></span>
          <select class="input" v-model="selected" :disabled="busy" @change="selectMedium">
            <option value="">اختر خامة</option>
            <option v-for="item in choices" :key="item.item_code" :value="item.item_code">{{ item.item_name }} · {{ mediaSize(item) }}</option>
          </select>
        </label>
        <label v-if="booklet && medium && covers.length" class="cl-fgroup">
          <span>خامة الغلاف</span>
          <select class="input" v-model="cover" :disabled="busy" @change="result = null">
            <option value="">نفس ورق الداخل</option>
            <option v-for="item in covers" :key="item.item_code" :value="item.item_code">{{ item.item_name }}</option>
          </select>
        </label>
        <button v-if="data && boot.role === 'manager' && medium?.kind === 'roll'" type="button" class="cl-btn icon" aria-label="إعداد عرض الماكينة" title="إعداد عرض الماكينة" :disabled="busy" @click="machineEdit = { ...data.machine }"><Icon name="gear"/></button>
        <button v-if="context" type="button" class="cl-btn" :disabled="busy" @click="$emit('close')">{{ context.back }}</button>
      </header>
      <form v-if="machineEdit" class="printflow-studio-context" @submit.prevent="saveMachine">
        <label class="cl-fgroup"><span>اسم الماكينة</span><input class="input" v-model.trim="machineEdit.name" required maxlength="80"></label>
        <label class="cl-fgroup"><span>أقصى عرض (مم)</span><input class="input num" type="number" v-model.number="machineEdit.width_mm" min="1" max="10000" step="any" required></label>
        <div class="btn-row"><button class="cl-btn primary" type="submit" :disabled="busy">حفظ</button><button class="cl-btn" type="button" :disabled="busy" @click="machineEdit = null">إلغاء</button></div>
      </form>
      <p v-if="error" role="alert" class="printflow-studio-note alert error">{{ error }}
        <button v-if="!data" type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button>
      </p>
      <p v-if="!medium && context?.accept && data" class="printflow-studio-note muted">{{ choices.length ? 'اختر خامة المخطط من المخزون.' : 'أضف خامة بمقاس معروف في المخزون.' }}</p>
      <div v-if="result" class="printflow-studio-result" aria-live="polite">
        <div>
          <strong>الخامات المطلوبة</strong>
          <p v-for="r in result.stock" :key="r.item_code">{{ r.item_name }} · <b>{{ num(r.need) }} {{ r.uom }}</b>
            <template v-if="catalogPrice(result, r)?.date"> · {{ money(catalogPrice(result, r).cost) }} · شراء {{ date(catalogPrice(result, r).date) }}</template>
            <template v-else-if="result.prices"> · سعر الشراء غير متوفر</template>
          </p>
        </div>
        <div v-if="boot.can.order && !context?.readOnly" class="btn-row">
          <button type="button" class="cl-btn primary" @click="useResult(false)">استخدام في طلب جديد</button>
          <button v-if="canOffer" type="button" class="cl-btn" @click="useResult(true)">استخدام في عرض سعر</button>
        </div>
      </div>
      <iframe v-if="!context?.accept || medium" :key="selected" :src="src" ref="frame" title="استوديو المونتاج الذكي"></iframe>
    </section>`,
    methods: {
      catalogPrice(plan, row) { return plan.prices?.find((price) => price.item_code === row.item_code); },
    },
  };
}
