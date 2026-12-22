import { computed, onMounted, onBeforeUnmount, reactive, watch, ref, shallowRef } from "./vendor/vue.esm-browser.prod.js";

const studio = "/assets/atelier/atelier/printflow-studio/index.html";
const assetVersion = new URL(import.meta.url).searchParams.get("v");
const origin = location.origin;
const sameSize = (a, b) => [a.width_mm, a.height_mm].sort((x, y) => x - y).join() === [b.width_mm, b.height_mm].sort((x, y) => x - y).join();
const pressPresets = {
  digital: [{ name: "Xerox Versant 180" }, { name: "Xerox PrimeLink" }, { name: "Canon imagePRESS" }],
  offset: [{ name: "Heidelberg SM 52" }, { name: "Ryobi 2 لون" }],
  roll: [
    { name: "Galaxy 1.6m", width_mm: 1600 }, { name: "Galaxy 3.2m", width_mm: 3100 },
    { name: "Roland 1.6m", width_mm: 1600 }, { name: "Audley 1.8m", width_mm: 1800 },
  ],
};
const pressImage = kind => new URL(
  kind === "digital" ? "./printflow-studio/machine-digital.svg" : "./printflow-studio/machine-offset.svg",
  import.meta.url,
).href;

// The frame runs the original PrintFlow editor, worker and PDF exporter.
export function makeMontagePage({ Icon, call, num, money, date, draft }) {
  return {
    components: { Icon },
    props: ["context", "boot"],
    emits: ["close"],
    setup(props, { emit }) {
      const frame = ref(null), mediaSlot = shallowRef(null), data = ref(null), error = ref(""), busy = ref(false);
      const machineEdit = ref(null), result = ref(null), booklet = ref(false);
      const selected = ref(props.context?.input?.item_code || "");
      const cover = ref(props.context?.input?.cover_code || "");
      const input = props.context?.input || {}, prior = input.execution || {};
      const calculator = props.context?.target === "calculator";
      const readOnly = props.context?.readOnly === true;
      const mode = ref(prior.mode || (calculator || readOnly ? "inside" : ""));
      const tech = ref(prior.tech || (input.kind === "booklet" ? "digital" : input.kind) || (props.context?.kind === "roll" ? "roll" : ""));
      const pressId = ref(prior.press || (calculator ? "roll" : "")), source = ref(prior.source || "");
      const suppliers = ref([]), supplier = ref(prior.supplier || ""), basis = ref(prior.basis || ""), rate = ref(prior.rate ?? "");
      const dim = reactive({ width: prior.media_width || input.sheet_width || "", height: prior.media_height || input.sheet_height || "" });
      const savedQty = input.roll_design_version===2 && input.designs?.every(d=>d[0]===input.designs[0][0]&&d[1]===input.designs[0][1])
        ? input.designs.reduce((n,d)=>n+d[2],0) : input.designs?.[0]?.[2];
      const job = reactive({ width: input.width_mm || input.designs?.[0]?.[0] || "", height: input.height_mm || input.designs?.[0]?.[1] || "", qty: input.qty || savedQty || 1 });
      const u = ref(props.context?.target==="sheet-preview" ? "mm" : localStorage.getItem("raqmi-studio-display-unit") || "mm");
      const scale = computed(() => ({ mm: 1, cm: 10, m: 1000 })[u.value] || 1);
      const display = (n) => n ? +(n / scale.value).toFixed(6) : "";
      function setUnit(v) { u.value = v; localStorage.setItem("raqmi-studio-display-unit", v); reply("raqmi-unit", {unit:v}); }
      const catalog = computed(() => data.value?.media || []);
      const presses = computed(() => (data.value?.presses || []).filter(p => (!p.archived || p.id===prior.press) && p.kind === tech.value && (!calculator || p.id === "roll")));
      const press = computed(() => presses.value.find(p => p.id === pressId.value));
      const presets = computed(() => pressPresets[tech.value] || []);
      const vendorMedia = computed(() => mode.value === "outside" && source.value === "supplier");
      const choices = computed(() => catalog.value.filter(item => {
        if (tech.value === "roll" ? item.kind !== "roll" : item.kind !== "sheet") return false;
        if (mode.value !== "inside" || !press.value) return true;
        if (item.kind === "roll") return item.width_mm <= press.value.width_mm;
        const sizes = [item.width_mm, item.height_mm].sort((a,b)=>a-b);
        const limits = [press.value.width_mm, press.value.height_mm].sort((a,b)=>a-b);
        return sizes.every((v,i)=>v<=limits[i]);
      }));
      const savedMedium = computed(() => readOnly && input.studio ? {
        item_code: input.item_code, item_name: input.item_code || "خامة المورد",
        kind: input.kind === "roll" ? "roll" : "sheet",
        width_mm: input.sheet_width, height_mm: input.sheet_height,
      } : null);
      const medium = computed(() => savedMedium.value || (vendorMedia.value ? (+dim.width > 0 && +dim.height > 0 ? {
        item_code: "", item_name: "خامة المورد", kind: tech.value === "roll" ? "roll" : "sheet",
        width_mm: +dim.width, height_mm: +dim.height } : null) : choices.value.find(i=>i.item_code===selected.value)));
      const sheetMismatch = computed(()=>{
        const m=medium.value;
        if(m?.kind!=="sheet"||!m.width_mm||!m.height_mm)return false;
        return Math.min(job.width,job.height)>Math.min(m.width_mm,m.height_mm) ||
          Math.max(job.width,job.height)>Math.max(m.width_mm,m.height_mm);
      });
      const ready = computed(() => !!savedMedium.value || !!medium.value && !!tech.value && (mode.value === "inside" ? !!press.value :
        mode.value === "outside" && !!source.value && !!supplier.value && !!basis.value && (+rate.value > 0 || (prior.rate === undefined && !(props.boot.admin && props.boot.can.finance) && !!input.studio))));
      const gridRevision=ref(0), running = ref(false), comparison = ref(null), comparing = ref(false), compareError = ref("");
      const plannedMedia = ref("");
      const liveSpec = shallowRef(null), carried = shallowRef(null);
      const showMedia = computed(() => !readOnly && !!tech.value && (mode.value === "inside" ? !!press.value : mode.value === "outside" && !!source.value));
      const listed = computed(() => choices.value.filter(item => item.available > 0));
      const mediaTitle = computed(() => tech.value === "roll" ? "الخامة واللفّة" : "الخامة والورقة");
      let compareTimer, switchTimer, pending;
      let requestSequence = 0;
      const compareOptions = reactive({
        side_mm: input.side_mm ?? input.state?.margins?.left ?? 0,
        lead_mm: input.lead_mm ?? input.state?.margins?.top ?? 0,
        trail_mm: input.trail_mm ?? input.state?.margins?.bottom ?? 0,
        gap_mm: input.gap_mm ?? input.state?.stickers?.[0]?.intraGapMm ?? (["offer","order"].includes(props.context?.target) && tech.value==="roll" ? 3 : 0),
        pince_mm: input.state?.pinceMm ?? 12,
      });
      const comparisonInput = computed(() => {
        if (readOnly || mode.value !== "inside" || !press.value || (running.value && (booklet.value || !liveSpec.value))) return null;
        const spec = running.value ? liveSpec.value : { width_mm: job.width, height_mm: job.height, qty: job.qty, ...compareOptions, rotation: input.rotation || "auto" };
        if (!(spec.width_mm > 0 && spec.height_mm > 0 && Number.isInteger(spec.qty) && spec.qty > 0)) return null;
        const preferred = choices.value.find(item => item.item_code === plannedMedia.value);
        const block = spec.block_spec ? {block_spec: JSON.stringify({...spec.block_spec,cut:true,...props.context?.pricing})} : {};
        return { ...spec,...block, item_code: medium.value?.item_code || preferred?.item_code || "", press_id: press.value.id };
      });
      const comparisonKey = computed(() => comparisonInput.value ? JSON.stringify(comparisonInput.value) : "");
      function scheduleComparison() {
        const parameters = comparisonInput.value;
        const request = ++requestSequence;
        clearTimeout(compareTimer);
        compareError.value = "";
        comparing.value = !!parameters;
        if(parameters?.block_spec || comparison.value?.basis==="blocks")comparison.value=null;
        if (!parameters) {
          comparison.value = null;
          return;
        }
        compareTimer = setTimeout(async () => {
          try {
            const rows = await call("recommend_studio_media", parameters);
            if (request === requestSequence) comparison.value = rows;
          } catch (e) {
            if (request === requestSequence) {
              comparison.value = null;
              compareError.value = e.message;
            }
          } finally {
            if (request === requestSequence) comparing.value = false;
          }
        }, 250);
      }
      watch(comparisonKey, scheduleComparison, { immediate: true });
      function resetWorkspace() {
        clearTimeout(switchTimer);
        pending = null;
        running.value = false;
        liveSpec.value = null;
        carried.value = null;
        mediaSlot.value = null;
        booklet.value = false;
        result.value = null;
        error.value = "";
      }
      watch([mode, tech, pressId, source, supplier], resetWorkspace);
      watch([() => dim.width, () => dim.height], resetWorkspace);
      watch([basis, rate, cover], () => { result.value = null; });
      watch(tech, () => { machineEdit.value = null; cover.value = ""; });
      const expanded=ref(false), search=ref(""), materialSearch=ref("");
      const visiblePresses=computed(()=>presses.value.filter(p=>presses.value.length<=4 || p.name.toLowerCase().includes(search.value.trim().toLowerCase())));
      const templateRate=computed(() => data.value?.rates?.find(r=>r.tech===tech.value && r.source===source.value && r.supplier===supplier.value && r.basis===basis.value));
      watch([supplier,tech,source,basis],()=>{
        if(tech.value==="roll" && basis.value==="sheet") basis.value="";
        rate.value=templateRate.value?.rate ?? "";
      });
      watch([tech,mode,pressId,source],()=>{
        plannedMedia.value=choices.value.some(m=>m.item_code===selected.value) ? selected.value : ""; materialSearch.value=""; search.value=""; });
      watch(running,()=>{expanded.value=false;});
      async function manage(action){
        if(busy.value) return;
        if(action==="remove" && !confirm("حذف الماكينة غير المستخدمة نهائيًا؟")) return;
        if(action==="archive" && !confirm("إخفاء الماكينة من الاختيارات الجديدة؟")) return;
        if(action==="delete" && !confirm("حذف السعر المحفوظ للمورد؟")) return;
        busy.value=true;
        error.value="";
        try {
          const rows=await call("manage_studio_option",{action,press_id:pressId.value,info:{mode:"outside",tech:tech.value,source:source.value,supplier:supplier.value,basis:basis.value,rate:+rate.value}},true);
          if(action==="archive" || action==="remove"){ data.value.presses=rows; pressId.value=""; }
          else data.value.rates=rows;
        } catch(e){error.value=e.message;} finally{busy.value=false;}
      }
      function chooseMode(v) { mode.value = v; machineEdit.value = null; }
      function choosePress(id) {
        pressId.value = id;
        machineEdit.value = null;
      }
      function editPress(add) {
        machineEdit.value = add ? { name: "", kind: tech.value, width_mm: "", height_mm: "" } : { ...press.value };
      }
      function applyPressPreset(preset) {
        Object.assign(machineEdit.value, {
          preset: preset.name, name: preset.name, width_mm: preset.width_mm || "", height_mm: "",
        });
      }
      function useMedium(code, state = null) {
        if (selected.value !== code) {
          mediaSlot.value = null;
          liveSpec.value = null;
          result.value = null;
          cover.value = "";
        }
        selected.value = code;
        plannedMedia.value = code;
        carried.value = state ? { state } : null;
        running.value = ready.value;
      }
      function chooseMedium(code, proposal=null) {
        if (!code || busy.value || pending || booklet.value || !choices.value.some(item => item.item_code === code)) return;
        error.value = "";
        if (!running.value || (code === selected.value && !proposal)) {
          if (!running.value) useMedium(code);
          return;
        }
        pending = { code, proposal, key:comparisonKey.value };
        reply("raqmi-studio-request-state");
        switchTimer = setTimeout(() => {
          pending = null;
          error.value = "تعذّر تبديل الخامة. أعد المحاولة بعد اكتمال الحساب.";
        }, 3000);
      }
      function dimensions(item) {
        if (!item) return "";
        const width = display(item.width_mm), height = display(item.height_mm);
        return (item.kind === "sheet" ? width + " × " + height : width) + " " + u.value;
      }
      function sizeLimit(p) {
        return "\u2066" + display(p.width_mm) + (p.height_mm ? " × " + display(p.height_mm) : "") + " " + u.value + "\u2069";
      }
      const stockRows = computed(() => (comparison.value?.choices || []).map(row => ({
        ...row, media: listed.value.find(item => item.item_code === row.code),
      })).filter(row => row.media));
      const suggested = computed(() => !comparing.value && comparisonKey.value ? stockRows.value[0] : null);
      const picked = computed(() => medium.value && !vendorMedia.value ? stockRows.value.find(r => r.code === selected.value) : null);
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
          if (prior.mode === "outside" && !readOnly) await loadSuppliers();
          plannedMedia.value = selected.value;
          if ((input.studio || props.context?.target==="chat-studio") && ready.value) running.value = true;
        } catch (e) { error.value = e.message; }
      }
      async function loadSuppliers() {
        if (!suppliers.value.length) {
          try { suppliers.value=await call("supplier_names"); } catch(e) { error.value=e.message; }
        }
      }
      watch(mode, v=>{ if(v==="outside") void loadSuppliers(); });
      async function saveMachine() {
        busy.value = true;
        error.value = "";
        try {
          const edit = machineEdit.value;
          data.value.presses = await call("save_studio_press", { name:edit.name, kind:edit.kind, width_mm:edit.width_mm,
            height_mm:edit.height_mm || null, press_id:edit.id || null }, true);
          resetWorkspace();
          scheduleComparison();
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
        if (busy.value || !medium.value || readOnly) return;
        if (!ready.value) {
          reply("raqmi-studio-rejected", { message: "أكمل بيانات التنفيذ قبل اعتماد المخطط." });
          return;
        }
        busy.value = true;
        error.value = "";
        result.value = null;
        try {
          let verified;
          if (props.context?.target === "calculator") {
            verified = await verifyLegacy(message.legacy || {});
          } else {
            const job = message.job;
            if (job?.item_code !== medium.value.item_code || !ready.value) throw new Error("اختر خامة المخطط ثم أعد الاعتماد.");
            const execution = mode.value === "inside" ? {mode:"inside",tech:tech.value,press:pressId.value} :
              {mode:"outside",tech:tech.value,source:source.value,supplier:supplier.value,basis:basis.value,rate:+rate.value,
               media_width:medium.value.width_mm,media_height:medium.value.height_mm};
            if (!(props.boot.admin && props.boot.can.finance) && mode.value === "outside") throw new Error("تعديل تكلفة المورد متاح للمسؤول فقط.");
            const input = { ...job, execution, cover_code: job.kind === "booklet" ? cover.value || null : null };
            verified = await call("calculate_montage", { data: JSON.stringify(input),pricing:props.context?.pricing }, true);
            if (job.kind === "roll") {
              const plan = verified.plan;
              const area = job.sheet_width * job.sheet_height / 1e6;
              if (job.roll_feed_version !== 1 || !(Math.abs(plan.length_mm - job.sheet_height) <= 0.006) ||
                  !(Math.abs(plan.consumed_m2 - area) <= 0.00002) ||
                  (execution.source !== "supplier" && plan.stock?.[0]?.need !== Math.ceil(+(plan.consumed_m2 * 1000).toFixed(8)) / 1000)) {
                throw new Error("استهلاك اللفّة لا يطابق المعاينة. لم يُعتمد التعديل. حدّث الصفحة وأعد المونتاج.");
              }
            }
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
        if (message?.type === "raqmi-studio-media-slot") {
          mediaSlot.value = !readOnly && frame.value?.contentDocument?.querySelector("[data-studio-media-slot]") || null;
        }
        if (message?.type === "raqmi-studio-comparison") liveSpec.value = message.spec || null;
        if (message?.type === "raqmi-studio-keep-state" && pending) {
          const { code, proposal, key } = pending;
          pending = null;
          clearTimeout(switchTimer);
          if (message.state) {
            if(proposal){
              if(key!==comparisonKey.value || !message.state.rollBlocks?.enabled)return;
              mediaSlot.value=null;
              message.state.rollBlocks.lengthMm=proposal.block_mm;
              gridRevision.value++;
            }
            useMedium(code, message.state);
          }
        }
        if (message?.type === "raqmi-studio-view") {
          if (!booklet.value && message.booklet && !result.value) cover.value = props.context?.input?.cover_code || cover.value;
          booklet.value = message.booklet;
        }
        if (message?.type === "raqmi-studio-ready" && medium.value) {
          const design = { ...input, ...compareOptions, orderGrid: ["order","offer"].includes(props.context?.target) && tech.value==="roll" && +job.qty>=1000, regularLabels:!!props.context?.pricing?.cut, width_mm:+job.width, height_mm:+job.height, qty:+job.qty };
          reply("raqmi-studio-job", { context: {
            job: design, tech: tech.value, media: medium.value,
            machine: press.value && mode.value === "inside" ? press.value :
              { name: supplier.value || input.machine || "الماكينة المسجّلة", width_mm: medium.value.width_mm },
            target: props.context?.target, readOnly,
            saved: carried.value || (input.studio && input.item_code === medium.value.item_code && (!prior.tech || prior.tech===tech.value) && job.width===input.designs?.[0]?.[0] && job.height===input.designs?.[0]?.[1] && +compareOptions.gap_mm===+(input.gap_mm??input.state?.stickers?.[0]?.intraGapMm??0) && +job.qty===savedQty ? input : null),
          } });
        } else if (message?.type === "raqmi-studio-adopt") void adopt(message);
        else if (message?.type === "raqmi-studio-close") {
          if (props.context) emit("close");
          else resetWorkspace();
        }
      }
      onMounted(() => { window.addEventListener("message", receive); load(); });
      onBeforeUnmount(() => {
        window.removeEventListener("message", receive);
        clearTimeout(compareTimer);
        clearTimeout(switchTimer);
      });
      return {
        liveSpec, gridRevision, frame, data, selected, cover, covers, medium, choices, listed, src, error, busy, booklet, result, canOffer,
        expanded, visiblePresses, search, materialSearch, templateRate, manage, load, mode, chooseMode, tech, pressId, presses, press, source, supplier, suppliers, basis, rate, dim, job,
        calculator, presets, pressImage, choosePress, applyPressPreset,
        u, scale, display, setUnit, vendorMedia, sheetMismatch, ready, running, comparison, comparing, compareError,
        compareOptions, chooseMedium, editPress, machineEdit, saveMachine, useResult, num, money, date,
        mediaSlot, mediaTitle, showMedia, plannedMedia, stockRows, suggested, picked, dimensions, sizeLimit,
        scheduleComparison,
      };
    },
    template: `
    <section class="printflow-studio" :class="{'pf-start': !running}" aria-label="المونتاج الذكي">
      <header class="printflow-studio-context">
        <div class="printflow-studio-title">
          <h1 data-montage-heading tabindex="-1">المونتاج الذكي</h1>
          <span v-if="context" class="muted">{{ context.label }}</span>
        </div>
        <div class="pf-units" role="group" aria-label="وحدة القياس" dir="ltr"><button v-for="unit in ['mm','cm','m']" type="button" :aria-pressed="u===unit" @click="setUnit(unit)">{{ unit }}</button></div>
        <div :key="running && medium ? 'actions-for-' + selected : 'actions-idle'" class="pf-actions" data-studio-actions></div>
        <button v-if="context" type="button" class="cl-btn" :disabled="busy" @click="$emit('close')">{{ context.target==="chat-studio" ? "العودة للدردشة" : context.accept ? "العودة دون اعتماد" : context.back }}</button>
      </header>
      <p v-if="!data && !error" role="status" class="ws-loading">جارٍ تحميل الماكينات والخامات…</p>
      <div v-show="data" class="pf-desk">
      <div class="pf-form">
      <div class="pf-setup" v-if="data && !context?.readOnly">
        <template v-if="!running">
          <h2><span class="ns-step">1</span> مقاس القطعة النهائية</h2>
          <p class="muted">أدخل مقاس قطعة واحدة بعد القص. الفاصل هو الفراغ بين قطعتين في الاتجاهين.</p>
              <div v-if="!running" class="pf-measures">
                <label v-for="k in ['width','height']" :key="k">
                  <span>{{ k==='width' ? 'عرض القطعة' : 'طول القطعة' }} ({{ u }})</span>
                  <input class="input" type="number" min="0" step="any" :value="display(job[k])" @input="job[k]=+$event.target.value*scale">
                </label>
                <label><span>الكمية</span><input class="input" type="number" min="1" step="1" v-model.number="job.qty" :aria-invalid="!(job.qty>0 && Number.isInteger(job.qty))"></label>
                <label><span>بين الملصقات (مم)</span><input class="input" type="number" min="0" step="0.5" :value="compareOptions.gap_mm" @input="compareOptions.gap_mm=Math.max(0,+$event.target.value)" @change="$event.target.value=compareOptions.gap_mm"></label>
              </div>
          <small v-if="!(job.qty>0 && Number.isInteger(job.qty))" role="alert" class="bad">أدخل عددًا صحيحًا من القطع يبدأ من 1.</small>
          <p v-if="u==='cm' && context?.target==='sheet-preview'" class="muted">الوحدة سنتيمتر. مثال لبطاقة زيارة 9 × 5 سم، أي 90 × 50 مم.</p>
          <h2><span class="ns-step">2</span> إعداد الطباعة</h2>
        </template>
        <div v-if="running" class="pf-summary">
          <strong>{{ mode==='inside'?'داخل المطبعة':'عند المورد' }}</strong>
          <span>{{ {roll:'رولو',digital:'رقمية',offset:'أوفست'}[tech] }}</span>
          <bdi>{{ press?.name && mode==='inside' ? press.name : suppliers.find(s=>s.name===supplier)?.supplier_name }}</bdi>
          <button type="button" class="cl-btn" @click="expanded=!expanded">{{ expanded?'إغلاق الإعدادات':'تعديل الإعدادات' }}</button>
        </div>
        <div v-show="!running || expanded" class="pf-fields">
          <div class="pf-line"><strong>مكان التنفيذ</strong><div class="pf-switch">
            <button v-for="(label,k) in {inside:'داخل المطبعة',outside:'عند مورد'}" type="button" :aria-pressed="mode===k" @click="chooseMode(k)" :disabled="busy || calculator || (k==='outside' && !(boot.admin && boot.can.finance))">{{label}}</button>
          </div></div>
          <div class="pf-line"><strong>تقنية الطباعة</strong><div class="pf-switch">
            <button v-for="(label,k) in {digital:'رقمية',offset:'أوفست',roll:'رولو'}" v-show="!context?.kind || (context.kind==='roll')===(k==='roll')" type="button" :disabled="busy" :aria-pressed="tech===k" @click="tech=k"><svg width="25" height="22" viewBox="0 0 28 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true" style="vertical-align:middle;margin-inline-end:6px">
              <g v-if="k==='roll'"><ellipse cx="6" cy="7" rx="4" ry="5"/><path d="M6 2H21Q26 2 26 7V22H10V7M6 12H10M14 16H22"/></g>
              <path v-else-if="k==='offset'" d="M2 8L14 2L26 8L14 14Z M2 12L14 18L26 12M2 16L14 22L26 16"/>
              <path v-else d="M6 2H17L22 7V22H6Z M17 2V7H22M10 12H18M10 16H16"/>
            </svg>{{label}}</button>
          </div></div>
          <template v-if="mode==='inside' && tech">
            <div class="cl-fgroup pf-press-field">
              <span>الماكينة</span>
              <input v-if="presses.length>4" class="input" type="search" v-model="search" placeholder="بحث عن ماكينة" aria-label="بحث عن ماكينة">
              <div v-if="presses.length" class="pf-machines" role="group" aria-label="الماكينات المسجّلة">
                <button v-for="p in visiblePresses" :key="p.id" class="cl-btn pf-press-choice" type="button" :disabled="busy" :aria-pressed="p.id===pressId" @click="choosePress(p.id)">
                  <img :src="pressImage(p.kind)" alt="">
                  <span><bdi>{{ p.name }}</bdi><small>حتى {{ sizeLimit(p) }}</small></span>
                  <i aria-hidden="true">{{p.id===pressId?'✓':''}}</i>
                </button>
                <span v-if="!visiblePresses.length">لا توجد ماكينة بهذا الاسم</span>
              </div>
            </div>
            <details v-if="boot.role==='manager' && presses.length" class="pf-admin"><summary>إدارة الماكينات</summary>
            <button v-if="boot.role==='manager' && press" class="cl-btn" type="button" :disabled="busy" @click="editPress(false)">تعديل الماكينة</button>
            <button v-if="boot.role==='manager' && press && press.id!=='roll' && !press.archived" class="cl-btn" type="button" :disabled="busy" @click="manage('archive')">تعطيل الماكينة</button>
            <button v-if="boot.role==='manager' && press && press.id!=='roll' && !press.archived" class="cl-btn" type="button" :disabled="busy" @click="manage('remove')">حذف الماكينة</button>
            <button v-if="boot.role==='manager' && presses.length && !calculator" class="cl-btn" type="button" :disabled="busy" @click="editPress(true)">إضافة ماكينة</button>
            </details>
          </template>
          <template v-if="mode==='outside' && tech">
            <label class="cl-fgroup"><span>المورد</span><select class="input" v-model="supplier" :disabled="busy"><option value="">اختر المورد</option><option v-for="s in suppliers" :value="s.name">{{ s.supplier_name }}</option></select></label>
            <div class="pf-line"><strong>مصدر الخامة</strong><div class="pf-switch">
              <button v-for="(label,k) in {supplier:'خامة المورد',stock:'من مخزون المطبعة'}" type="button" :disabled="busy" :aria-pressed="source===k" @click="source=k">{{label}}</button>
            </div></div>
            <small v-if="source">{{source==='supplier'?'لن تُخصم خامة من مخزون المطبعة':'تُخصم الخامة عند تسجيل الصرف'}}</small>
            <template v-if="boot.admin && boot.can.finance"><div class="pf-line"><strong>تسعير المورد</strong><div class="pf-switch">
              <button v-for="(label,k) in {job:'العمل كاملًا',piece:'القطعة',sheet:'الورقة',area:'م² خامة'}" v-show="k!=='sheet'||tech!=='roll'" type="button" :disabled="busy" :aria-pressed="basis===k" @click="basis=k">{{label}}</button>
            </div></div>
            <label class="cl-fgroup"><span>سعر المورد (دج)</span><input class="input" type="number" min="0.001" step="any" v-model.number="rate" :disabled="busy"></label>
            <small v-if="templateRate">السعر المحفوظ {{ money(templateRate.rate) }}</small>
            <template v-if="boot.role==='manager' && supplier && basis && source">
              <button type="button" class="cl-btn" :disabled="busy || !(rate>0)" @click="manage('save')">{{ templateRate?'تحديث السعر المحفوظ':'حفظ السعر للمورد' }}</button>
              <button v-if="templateRate" type="button" class="cl-btn" :disabled="busy" @click="rate=templateRate.rate; manage('delete')">حذف السعر المحفوظ</button></template>
            </template>
          </template>
        </div>
        <form v-if="machineEdit" class="pf-press" @submit.prevent="saveMachine" @keydown.esc.stop.prevent="machineEdit=null">
          <h2>{{ machineEdit.id ? 'إعداد الماكينة' : 'إضافة ماكينة' }}</h2>
          <template v-if="!machineEdit.id">
            <p class="muted">اختر نموذجًا أو أدخل اسم ماكينة أخرى. راجع أقصى مقاس تقبله ماكينتك قبل الحفظ.</p>
            <div class="pf-press-presets" role="group" aria-label="نماذج الماكينات">
              <button v-for="preset in presets" :key="preset.name" type="button" class="cl-btn pf-press-choice"
                :aria-pressed="machineEdit.preset===preset.name" :disabled="busy" @click="applyPressPreset(preset)">
                <img :src="pressImage(tech)" alt=""><bdi>{{ preset.name }}</bdi>
              </button>
            </div>
          </template>
          <div class="pf-fields">
          <label class="cl-fgroup"><span>الاسم</span><input required class="input" v-model.trim="machineEdit.name"></label>
          <label class="cl-fgroup"><span>أقصى عرض (مم)</span><input required class="input" type="number" min="1" max="10000" step="any" v-model.number="machineEdit.width_mm"></label>
          <label v-if="machineEdit.kind!=='roll'" class="cl-fgroup"><span>أقصى طول (مم)</span><input required class="input" type="number" min="1" max="10000" step="any" v-model.number="machineEdit.height_mm"></label></div>
          <div class="btn-row"><button type="submit" class="cl-btn primary" :disabled="busy">حفظ</button><button type="button" class="cl-btn" @click="machineEdit=null">إلغاء</button></div>
        </form>
      </div>
      <section v-if="data && !showMedia && mode && tech && !context?.readOnly" class="pf-setup-help" aria-label="إعداد المونتاج">
        <h2 v-if="!mode">اختر مكان التنفيذ</h2>
        <h2 v-else-if="!tech">اختر تقنية الطباعة</h2>
        <template v-else-if="mode==='inside' && !presses.length">
          <h2>لا توجد ماكينة مسجّلة لهذه التقنية</h2>
          <p v-if="boot.role==='manager'">أضف ماكينة وحدّد أقصى مقاس تقبله. يمكنك بعدها اختيارها لعرض الخامات المتوافقة من المخزون.</p>
          <p v-else>اطلب من مدير المطبعة إضافة ماكينة لهذه التقنية، ثم أعد معاينة المونتاج.</p>
          <button v-if="boot.role==='manager' && !machineEdit" class="cl-btn primary" type="button" @click="editPress(true)">إضافة ماكينة</button>
        </template>
        <template v-else-if="mode==='inside'">
          <h2>اختر الماكينة المناسبة</h2>
          <p>يقارن النظام خامات المخزون ومقاساتها ضمن حدود الماكينة المختارة.</p>
        </template>
        <template v-else>
          <h2>اختر مصدر الخامة</h2>
          <p>اختر خامة المورد لإدخال مقاسها، أو اختر مخزون المطبعة لعرض الخامات المتاحة.</p>
        </template>
      </section>
      <div v-if="showMedia" class="pf-media-host" :class="{ 'pf-media-host-embedded': running }">
        <Teleport :to="mediaSlot || 'body'" :disabled="!mediaSlot">
          <section class="pf-media" :aria-label="mediaTitle">
            <h2 class="pf-media-title">{{ mediaTitle }}</h2>
            <div class="pf-media-body">
              <template v-if="vendorMedia">
                <div v-if="!running" class="pf-media-grid">
                  <label v-for="k in ['width','height']" :key="k">
                    <span>{{ k==='width' ? 'عرض الخامة' : tech==='roll' ? 'طول اللفّة المتاح' : 'طول الورقة' }} ({{ u }})</span>
                    <input type="number" min="0" step="any" :value="display(dim[k])" @input="dim[k]=+$event.target.value*scale">
                  </label>
                </div>
                <div v-else class="pf-media-line">
                  <strong>مقاس المورد</strong><bdi>{{ display(dim.width) }} × {{ display(dim.height) }} {{ u }}</bdi>
                </div>
              </template>
              <template v-if="!vendorMedia">
                <div v-if="medium && suggested?.code!==selected" class="pf-media-current">
                  <div class="pf-media-line"><MaterialMark :item="medium"/><strong dir="auto">{{ medium.item_name }}</strong><small>الخامة المختارة</small></div>
                  <div class="pf-media-line"><bdi>{{ dimensions(medium) }}</bdi><span>المتاح {{ num(medium.available) }} {{ medium.uom }}</span></div>
                  <small v-if="medium.open_length_mm != null">المتبقي في المفتوحة حسب الرصيد: {{ num(medium.open_length_mm / 1000) }} م</small>
                  <small v-if="picked && comparison?.basis!=='blocks'">الاستهلاك المقدّر {{ num(picked.need) }} {{ picked.uom }}<template v-if="picked.cost!=null"> · {{ money(picked.cost) }}</template></small>
                </div>
                <div v-if="mode==='inside'" aria-live="polite" class="pf-media-status">
                  <p v-if="comparing">جارٍ مقارنة الخامات…</p>
                  <p v-else-if="compareError" role="alert">{{ compareError }} <button class="pf-media-link" type="button" @click="scheduleComparison">أعد المحاولة</button></p>
                  <p v-else-if="comparison && !suggested && !running">لم نجد اقتراحًا تلقائيًا. راجع الخامة والرصيد أدناه.</p>
                  <p v-else-if="!comparison && listed.length && !running">أدخل أبعاد القطعة والكمية لعرض المقاس المقترح.</p>
                  <p v-else-if="!listed.length">لا توجد خامة متوافقة برصيد متاح.</p>
                </div>
                <section v-if="comparison?.basis==='blocks'" class="pf-media-suggestion" aria-label="مقارنة الرولو">
                  <strong>توزيع مقترح</strong>
                  <article v-for="(r,i) in [...comparison.choices,...comparison.short]" :key="r.code" class="ns-option">
                    <bdi dir="auto">{{r.name}}</bdi>
                    <div class="pf-media-line"><span>عرض اللفّة</span><b>{{num(r.width/1000)}} م</b></div>
                    <div class="pf-media-line"><span>طول السحب</span><b>{{num(r.length_mm/1000)}} م</b></div>
                    <div class="pf-media-line"><span>المساحة</span><b>{{num(r.need)}} م²</b></div>
                    <details><summary>التوزيع والسعر التقديري</summary>
                      <p>{{num(r.blocks)}} بلوك · {{num(r.produced)}} قطعة</p>
                      <p>{{r.cols}} عمود × {{r.rows}} صف · طول البلوك {{num(r.block_mm)}} مم</p>
                      <p>خارج الطلب {{num(r.waste)}} م²</p>
                      <template v-if="r.sale!=null"><p>التكلفة {{ money(r.cost) }}</p><p>البيع {{ money(r.sale) }}</p></template>
                      <small v-else-if="manage">راجع أسعار الخامة والأحبار.</small>
                    </details>
                    <strong v-if="r.limited!=null">طول اللفّة المتاح {{num(r.limited/1000)}} م فقط</strong>
                    <strong v-else-if="r.short">ينقص {{num(r.short)}} م²</strong>
                    <button v-else type="button" class="pf-media-button" :disabled="busy || (selected===r.code && liveSpec?.block_spec?.limit===r.block_mm)" @click="chooseMedium(r.code,r)">{{selected===r.code && liveSpec?.block_spec?.limit===r.block_mm?'الطول الحالي':'معاينة هذا التوزيع'}}</button>
                  </article>
                  <small v-for="w in comparison.missing" :key="w">لا يوجد مقاس متوافق بعرض {{num(w/1000)}} م.</small>
                </section>
                <div v-else-if="suggested" class="pf-media-suggestion">
                  <div class="pf-media-line"><MaterialMark :item="suggested.media"/><strong dir="auto">{{ suggested.media.item_name }}</strong><small>{{ running && selected===suggested.code ? 'المقترح والمختار' : 'المقاس المقترح' }}</small></div>
                  <div class="pf-media-line"><bdi>{{ dimensions(suggested.media) }}</bdi><span>المتاح {{ num(suggested.media.available) }} {{ suggested.media.uom }}</span></div>
                  <small v-if="suggested.media.open_length_mm != null">المتبقي في المفتوحة حسب الرصيد: {{ num(suggested.media.open_length_mm / 1000) }} م</small>
                  <small>{{ comparison.basis==='cost' ? 'أقل تكلفة مقدّرة' : 'أقل هدر مقدّر' }} · {{ num(suggested.need) }} {{ suggested.uom }}<template v-if="suggested.cost!=null"> · {{ money(suggested.cost) }}</template></small>
                  <button v-if="!running || suggested.code!==selected" class="pf-media-button" type="button" :disabled="busy" @click="chooseMedium(suggested.code)">استخدم هذا المقاس</button>
                </div>
                <details v-if="listed.length && !booklet" class="pf-media-picker" :open="mode==='outside' || (!running && !suggested && !comparing)">
                  <summary>{{ running || suggested ? 'بدائل ومقاسات المخزون' : 'الخامات المتاحة' }}</summary>
                  <div v-if="comparison?.basis!=='blocks' && stockRows.length>1" class="pf-media-alternatives">
                    <button v-for="row in stockRows.slice(1,4)" :key="row.code" class="pf-media-alternative" type="button" :disabled="busy || (running && selected===row.code)" @click="chooseMedium(row.code)">
                      <MaterialMark :item="row.media"/><strong dir="auto">{{ row.media.item_name }}</strong><bdi>{{ dimensions(row.media) }}</bdi>
                    </button>
                  </div>
                  <label><span>الخامة من المخزون</span>
                    <input v-if="listed.length>5" type="search" v-model="materialSearch" aria-label="بحث عن خامة" placeholder="بحث عن خامة" @input="plannedMedia=''">
                    <select v-model="plannedMedia">
                      <option value="">اختر خامة</option>
                      <option v-for="item in listed.filter(i=>i.item_name.toLowerCase().includes(materialSearch.toLowerCase()))" :key="item.item_code" :value="item.item_code">{{ $materialLabel(item) }} · ⁦{{ dimensions(item) }}⁩</option>
                    </select>
                  </label>
                  <button class="pf-media-button" type="button" :disabled="busy || !plannedMedia || (running && plannedMedia===selected)" @click="chooseMedium(plannedMedia)">{{ running ? 'استخدم الخامة المختارة' : 'معاينة المونتاج' }}</button>
                </details>
                <label v-if="booklet && covers.length"><span>خامة الغلاف</span><select v-model="cover" @change="result=null">
                  <option value="">نفس ورق الداخل</option><option v-for="item in covers" :key="item.item_code" :value="item.item_code">{{ $materialLabel(item) }}</option>
                </select></label>
                <details v-if="comparison?.basis!=='blocks' && (comparison?.short?.length || comparison?.length_limited?.length)" class="pf-media-picker">
                  <summary>المقاسات التي لا تكفي</summary>
                  <small v-for="r in comparison.short" :key="r.code">{{ r.name }} · ينقص {{ num(r.short) }} {{ r.uom }}</small>
                  <small v-for="r in comparison.length_limited" :key="r.code">{{ r.name }} · يحتاج {{ display(r.need_mm) }} {{ u }}، {{ r.active ? 'المتبقي في المستخدمة' : 'طول اللفّة' }} {{ display(r.max_mm) }} {{ u }}<template v-if="r.active"> · بدّل اللفّة من المخزون</template></small>
                </details>
              </template>
              <details v-if="!running && mode==='inside'" class="pf-media-picker">
                <summary>هوامش المقارنة</summary>
                <div class="pf-media-grid">
                  <label v-for="[key,label] in [['side_mm','كل جانب'],['lead_mm','البداية'],['trail_mm','النهاية'],...(tech==='offset' ? [['pince_mm','مسكة الورق']] : [])]" :key="key">
                    <span>{{ label }} ({{ u }})</span><input type="number" min="0" step="any" :value="display(compareOptions[key] || 0) || 0" @input="compareOptions[key]=+$event.target.value*scale">
                  </label>
                </div>
              </details>
              <p v-if="!running && sheetMismatch" class="pf-size-warning" role="alert">القطعة أكبر من الورقة حتى بعد التدوير. راجع المقاس والوحدة أو اختر ورقة أكبر.</p>
              <button v-if="!running && vendorMedia" class="pf-media-button" type="button" :disabled="!ready || busy || sheetMismatch || !(job.width>0 && job.height>0 && job.qty>0 && Number.isInteger(job.qty))" @click="running=true">معاينة المونتاج</button>
              <button v-else-if="running && vendorMedia && !booklet" class="pf-media-link" type="button" :disabled="busy" @click="running=false; mediaSlot=null; result=null">تعديل مقاس المورد</button>
            </div>
          </section>
        </Teleport>
      </div>
      </div>
      <aside v-if="data && !running && !context?.readOnly" class="pf-proof">
        <h2>مقاس القطعة والفاصل</h2><b v-if="job.width && job.height">مثال لأربع قطع · الفاصل {{compareOptions.gap_mm}} مم</b><small v-if="context?.label">{{context.label}}</small>
        <div class="pf-paper">
          <svg v-if="job.width>0 && job.height>0" width="84%" height="84%" :viewBox="'0 0 '+(2*job.width+compareOptions.gap_mm)+' '+(2*job.height+compareOptions.gap_mm)" aria-label="مثال للمسافة بين أربع قطع">
            <rect v-for="i in [0,1,2,3]" :x="(i%2)*(job.width+compareOptions.gap_mm)" :y="Math.floor(i/2)*(job.height+compareOptions.gap_mm)" :width="job.width" :height="job.height" fill="#bce5df" stroke="#087465" vector-effect="non-scaling-stroke"/>
            <path :d="'M'+job.width+' '+job.height/2+'h'+compareOptions.gap_mm+' M'+job.width/2+' '+job.height+'v'+compareOptions.gap_mm" stroke="#bd590d" stroke-width="3" vector-effect="non-scaling-stroke"/>
          </svg>
          <svg v-else width="136" height="154" viewBox="0 0 136 154" fill="none" stroke="#5085a8" stroke-width="1.5" aria-hidden="true">
            <path d="M26 27H114V137H26Z" fill="white" stroke-dasharray="5 4"/>
            <path d="M26 17V7M114 17V7M26 12H114M11 27H1M11 137H1M6 27V137M116 27H128M114 29V41M26 123V135M13 137H25"/>
            <path d="M48 82H92M70 60V104" stroke="#0876b8"/>
          </svg>
        </div>
        <strong v-if="job.width>0 && job.height>0" dir="ltr">{{display(job.width)}} × {{display(job.height)}} {{u}}</strong>
        <span v-else>أدخل العرض والطول لرؤية شكل القطعة</span>
        <dl class="ns-job-info">
          <div v-if="job.qty>0"><dt>الكمية المطلوبة</dt><dd>{{num(job.qty)}} قطعة</dd></div>
          <div v-if="job.width>0 && job.height>0 && job.qty>0"><dt>مساحة القطع دون هدر</dt><dd>{{num(job.width*job.height*job.qty/1000000)}} م²</dd></div>
          <div v-if="medium"><dt>{{tech==='roll'?'عرض اللفّة':'عرض الورقة'}}</dt><dd>{{medium.width_mm}} مم</dd></div>
        </dl>
        <small v-if="tech==='roll' && job.qty>=1000 && ['order','offer'].includes(context?.target)">عند المعاينة نقارن اتجاهي القطعة وعدد البلوكات لاختيار أقصر سحب. يمكنك تعديل التوزيع بعدها.</small>
      </aside>
      </div>
      <p v-if="error" role="alert" class="printflow-studio-note alert error">{{ error }}
        <button v-if="!data" type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button>
      </p>
      <div v-if="result" class="printflow-studio-result" aria-live="polite">
        <div>
          <strong>{{ result.execution?.mode === "outside" ? "تنفيذ عند " + result.execution.supplier : "الخامات المطلوبة" }}</strong><p v-if="result.supplier_fee != null">أجرة المورد · {{ money(result.supplier_fee) }}</p>
          <p v-for="r in result.stock" :key="r.item_code">{{ r.item_name }} · <b>{{ num(r.need) }} {{ r.uom }}</b>
            <template v-if="catalogPrice(result, r)?.date"> · {{ money(catalogPrice(result, r).cost) }} · شراء {{ date(catalogPrice(result, r).date) }}</template>
            <template v-else-if="result.prices"> · سعر الشراء غير متوفر</template>
          </p>
        </div>
        <p v-if="context?.target==='sheet-preview'">معاينة ورقية فقط. ارجع إلى الدردشة لإكمال التسعير.</p>
        <div v-else-if="boot.can.order && !context?.readOnly" class="btn-row">
          <button type="button" class="cl-btn primary" @click="useResult(false)">استخدام في طلب جديد</button>
          <button v-if="canOffer" type="button" class="cl-btn" @click="useResult(true)">استخدام في عرض سعر</button>
        </div>
      </div>
      <iframe v-if="running && medium" :key="selected+gridRevision" :src="src" ref="frame" title="استوديو المونتاج الذكي"></iframe>
    </section>`,
    methods: {
      catalogPrice(plan, row) { return plan.prices?.find((price) => price.item_code === row.item_code); },
    },
  };
}
