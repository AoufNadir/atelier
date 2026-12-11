import { computed, onMounted, onBeforeUnmount, ref } from "./vendor/vue.esm-browser.prod.js";

const studio = "/assets/atelier/atelier/printflow-studio/index.html";
const origin = location.origin;

// The original PrintFlow studio is compiled independently so its CSS, worker,
// PDF exporter and manual editor can run without changing Raqmi's Vue shell.
export function makeMontagePage({ Icon, call }) {
  return {
    components: { Icon },
    props: ["context", "boot"],
    emits: ["close"],
    setup(props, { emit }) {
      const frame = ref(null), data = ref(null), error = ref(""), busy = ref(false);
      const machineEdit = ref(null);
      const selected = ref(props.context?.input?.item_code || "");
      const roll = computed(() => data.value?.rolls.find((item) => item.item_code === selected.value));
      const src = computed(() => props.context ? studio + "?linked=1" : studio);
      async function load() {
        if (!props.context) return;
        error.value = "";
        try {
          data.value = await call("montage_data");
          if (!roll.value) selected.value = "";
        } catch (e) { error.value = e.message; }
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
        frame.value?.contentWindow?.postMessage({ type, ...value }, origin);
      }
      async function adopt(job) {
        if (busy.value || !roll.value) return;
        busy.value = true;
        error.value = "";
        try {
          if (!job || job.kind !== "roll" || job.calcMode !== "quantity" || job.designCount !== 1 ||
              job.blocked || job.qty !== job.placedCount || job.item_code !== selected.value ||
              job.margins?.left !== job.margins?.right || Object.values(job.bleed || {}).some(Boolean)) {
            throw new Error("اعتماد بند رقمي يدعم لفّة بقطعة واحدة مكررة وهوامش جانبية متساوية. يمكنك تصدير هذا التوزيع من الاستوديو.");
          }
          const input = { item_code: selected.value, width_mm: job.width_mm, height_mm: job.height_mm,
            qty: job.qty, side_mm: job.margins.left, lead_mm: job.margins.top,
            trail_mm: job.margins.bottom, gap_mm: job.gap, rotation: job.rotated ? "rotated" : "fixed" };
          const verified = await call("calculate_montage", { data: JSON.stringify(input) });
          if (Math.abs(verified.plan.roll_width_mm - job.rollWidth) > 0.01 ||
              Math.abs(verified.plan.length_mm - job.length) > 0.01) {
            throw new Error("استهلاك المخطط المرسوم يختلف عن الكمية التي يستطيع رقمي اعتمادها لهذا البند. راجع أبعاد اللفّة والترتيب، أو صدّر المخطط من الاستوديو.");
          }
          props.context.accept(verified);
          emit("close");
        } catch (e) {
          error.value = e.message;
          reply("raqmi-studio-rejected", { message: error.value });
        } finally { busy.value = false; }
      }
      function receive(event) {
        if (event.origin !== origin || event.source !== frame.value?.contentWindow) return;
        const message = event.data;
        if (message?.type === "raqmi-studio-error") error.value = "تعذّر فتح استوديو المونتاج.";
        if (!props.context) return;
        if (message?.type === "raqmi-studio-ready" && roll.value) {
          reply("raqmi-studio-job", { context: {
            job: { ...props.context.input, item_code: roll.value.item_code },
            roll: { item_name: roll.value.item_name, width: roll.value.width, length: roll.value.length },
            machine: { name: data.value.machine.name, width_mm: data.value.machine.width_mm },
          } });
        } else if (message?.type === "raqmi-studio-adopt") void adopt(message.job);
        else if (message?.type === "raqmi-studio-close") emit("close");
      }
      onMounted(() => { window.addEventListener("message", receive); load(); });
      onBeforeUnmount(() => window.removeEventListener("message", receive));
      return { frame, data, selected, roll, src, error, busy, load, machineEdit, saveMachine };
    },
    template: `
    <section class="printflow-studio" aria-label="المونتاج الذكي">
      <header v-if="context" class="printflow-studio-context">
        <div>
          <h1 data-montage-heading tabindex="-1">المونتاج الذكي</h1>
          <span class="muted">{{ context.label }}</span>
        </div>
        <label v-if="data" class="cl-fgroup">
          <span>اللفّة من المخزون</span>
          <select class="input" v-model="selected" :disabled="busy" @change="error = ''">
            <option value="">اختر لفّة</option>
            <option v-for="item in data.rolls" :key="item.item_code" :value="item.item_code">{{ item.item_name }} · {{ item.width }} م</option>
          </select>
        </label>
        <button v-if="data && boot.role === 'manager'" type="button" class="cl-btn icon" aria-label="إعداد عرض الماكينة" title="إعداد عرض الماكينة" :disabled="busy" @click="machineEdit = { ...data.machine }"><Icon name="gear"/></button>
        <button type="button" class="cl-btn" :disabled="busy" @click="$emit('close')">{{ context.back }}</button>
      </header>
      <form v-if="machineEdit" class="printflow-studio-context" @submit.prevent="saveMachine">
        <label class="cl-fgroup"><span>اسم الماكينة</span><input class="input" v-model.trim="machineEdit.name" required maxlength="80"></label>
        <label class="cl-fgroup"><span>أقصى عرض (مم)</span><input class="input num" type="number" v-model.number="machineEdit.width_mm" min="1" max="10000" step="any" required></label>
        <div class="btn-row"><button class="cl-btn primary" type="submit" :disabled="busy">حفظ</button><button class="cl-btn" type="button" :disabled="busy" @click="machineEdit = null">إلغاء</button></div>
      </form>
      <p v-if="error" role="alert" class="printflow-studio-note alert error">{{ error }}
        <button v-if="context && !data" type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button>
      </p>
      <iframe v-if="!context || roll" :key="selected" :src="src" ref="frame" title="استوديو المونتاج الذكي"></iframe>
      <p v-else-if="data" class="printflow-studio-note muted">{{ data.rolls.length ? 'اختر لفّة لفتح المونتاج بمقاسها.' : 'أضف لفّة وحدّد عرضها في المخزون أولًا.' }}</p>
    </section>`,
  };
}
