import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "./vendor/vue.esm-browser.prod.js";
const { pageGuide, windows, settingGuide, fallbackWindow } = await import(`./guide-context-data.js${new URL(import.meta.url).search}`);

const surfaceSelector = "dialog[open], [role=dialog], [role=alertdialog], [data-guide-window]";
const headingSelector = ".sh-head, .od-hd, header";
const shown = (el) => el?.getClientRects().length && getComputedStyle(el).visibility === "visible";
function find(root, selectors) {
  for (const sel of selectors?.split(",") || []) {
    const el = (root.matches(sel) && shown(root) && root) || [...root.querySelectorAll(sel)].find(shown);
    if (el) return el;
  }
}
const usableAction = (root, item) => {
  const el = item && find(root, item.sel);
  return el && !el.disabled && !el.closest("[inert]") ? el : null;
};

// Native application dialogs are in the top layer. Otherwise use the visible overlay's stacking order.
function topWindow() {
  const surfaces = [...document.querySelectorAll(surfaceSelector)]
    .filter(el => shown(el) && !el.closest("[inert], .tour, .tour-wel, .ctx-guide") && !el.closest("dialog:not([open])"));
  return surfaces.reduce((top, el) => {
    if (!top) return el;
    const rank = node => {
      if (node.closest("dialog:modal")) return Infinity;
      let highest = 0;
      for (let ancestor = node; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        highest = Math.max(highest, Number(getComputedStyle(ancestor).zIndex) || 0);
      }
      return highest;
    };
    return rank(el) < rank(top) ? top : el;
  }, null);
}

function windowContext(el) {
  const key = el.dataset.guideWindow || el.getAttribute("aria-labelledby") || "";
  const h = (key && document.getElementById(key)) || find(el, "h2, h3");
  return {
    key, name: h?.textContent.trim() || el.getAttribute("aria-label") || windows[key]?.[0].title || "النافذة",
    root: el, mount: find(el, headingSelector) || el, kind: "window",
    walk: windows[key] || fallbackWindow,
  };
}
function settingsContext(main) {
  const area = main.querySelector("[data-guide-settings]");
  const text = settingGuide[area?.dataset.guideSettings];
  if (!text || !shown(area)) return null;
  const mount = main.querySelector(".settings-detail-title");
  return {
    root: main, mount, name: mount.querySelector("h2").textContent, key: area.dataset.guideSettings, kind: "page",
    walk: [
      { sel: "[data-guide-settings] .st-g, [data-guide-settings]", title: "راجع إعدادات هذا القسم", text },
      { sel: ".st-foot, .settings-detail-title", title: "راجع الأثر قبل الحفظ",
        text: "الحقل الذي غيّرته يتلوّن، ويظهر «حفظ التعديلات» و«تراجع» أسفل القسم. إن انتقلت قبل الحفظ يسألك البرنامج: حفظ وانتقال، أو تجاهلها، أو البقاء هنا." },
    ],
  };
}
function pageContext(main, topic) {
  if (!main || !topic) return null;
  const header = find(main, "[data-guide-launcher]") || find(main, ".home-title, .r3-ph, .operations-head, .stk-head, .cp-head, .ph-title, h1");
  return { ...topic, root: main, mount: header?.matches("h1") ? header.parentElement : header, kind: "page" };
}

export default {
  props: ["routeName", "boot", "request", "busy"],
  setup(props) {
    const launcher = shallowRef(null), active = shallowRef(null), dialog = ref(null), bubble = ref(null);
    const index = ref(0), hole = ref(null), position = ref(null);
    const current = computed(() => active.value?.steps[index.value]);
    let observer, raf = 0, layoutRaf = 0, pending = null, pendingSince = 0, pendingTimer, returnFocus = null;

    function setLauncher(ctx) {
      if (["root", "mount", "key", "name"].some(k => launcher.value?.[k] !== ctx?.[k])) launcher.value = ctx;
    }
    function sync() {
      const surface = topWindow();
      const main = document.getElementById("main");
      // the board's settings are a section of the settings page: its own tour runs when it was asked for by name
      const board = pending === "board-settings" && props.routeName === "settings";
      const page = pageContext(main, pageGuide(board ? pending : props.routeName, props.boot));
      const details = page?.key === "settings" && settingsContext(main);
      let ctx = surface ? windowContext(surface) : details || page;
      const specializedBoard = !surface && page?.key === "orders" && ["designer", "printer"].includes(props.boot.role);
      if (specializedBoard || (surface && find(surface, "[aria-label='جولة هذه النافذة']:not(.ctx-help), .od-help"))) ctx = null;
      // a menu, or a picture of the guide, explains itself: no guide button inside it
      if (ctx?.kind === "window" && ctx.root.matches(".tm-pop, .cl-pop, .cl-menu, .gd-dlg, .mg .dg, .mg .fe")) ctx = null;
      // the montage page opened over another page has its own button too
      if (ctx?.mount?.querySelector("[data-montage-heading]")) ctx = null;
      setLauncher(ctx?.mount ? ctx : null);
      if (active.value && (!active.value.root.isConnected || (active.value.kind === "window" && active.value.root !== surface))) close(false);
      if (!pending || props.busy) return;
      const next = pending === "projects-archive" && page?.key === "projects" && find(main, ".jv-gal, .jv-none")
        ? { ...page, key: pending, name: "أرشيف المشاريع", walk: windows[pending] }
        : surface && (pending === surface.dataset.guideWindow || pending === surface.getAttribute("aria-labelledby"))
          ? windowContext(surface) : pending === page?.key && !surface ? page : null;
      if (!next || find(next.root, ".aw-body [role=status]")) return;
      // a page opened for its tour is still loading: wait a moment for the places the tour points at
      if (next === page && Date.now() - pendingSince < 2000 && next.walk.some(s => !find(next.root, s.sel))) { setTimeout(schedule, 200); return; }
      clearTimeout(pendingTimer);
      pending = null;
      show(next);
    }
    function schedule() {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; sync(); });
    }
    function keepPending(key) {
      clearTimeout(pendingTimer);
      pending = key;
      pendingSince = Date.now();
      pendingTimer = setTimeout(() => { pending = null; }, 5000);
      schedule();
    }
    function stepsFor(ctx) {
      const steps = ctx.walk.filter(s => find(ctx.root, s.sel)).map(s => ({
        ...s, action: usableAction(ctx.root, s.action) ? s.action : null,
      }));
      if (steps.length) return steps;
      return [{ title: ctx.name, text: "تُعرض الخطوات حين تصبح بيانات الشاشة جاهزة. تستطيع إغلاق الشرح وإعادته من رأس الشاشة." }];
    }
    async function show(ctx) {
      if (props.busy || active.value || !ctx?.root.isConnected) return;
      returnFocus = document.activeElement;
      active.value = { ...ctx, steps: stepsFor(ctx) };
      index.value = 0;
      await nextTick();
      if (!active.value || !dialog.value?.isConnected) return;
      dialog.value.showModal();
      bubble.value?.focus({ preventScroll: true });
      reveal();
    }
    function close(restore = true) {
      if (dialog.value?.open) dialog.value.close();
      active.value = null;
      hole.value = position.value = null;
      if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      returnFocus = null;
    }
    function follow() {
      const action = current.value?.action, button = usableAction(active.value.root, action);
      if (!button) return;
      close(false);
      keepPending(action.nextTopic);
      button.click();
    }
    function reveal() {
      nextTick(() => {
        if (!active.value) return;
        const el = find(active.value.root, current.value?.sel);
        el?.scrollIntoView({ block: "nearest", inline: "nearest" });
        layout();
      });
    }
    function layout() {
      if (!active.value || !dialog.value?.open || !bubble.value) return;
      const el = find(active.value.root, current.value?.sel);
      const rect = el?.getBoundingClientRect();
      const zoom = Number(document.documentElement.style.zoom) || 1;
      const width = innerWidth / zoom, height = innerHeight / zoom;
      const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
      const left = clamp((rect?.left || 0) / zoom - 5, 4, width - 4);
      const top = clamp((rect?.top || 0) / zoom - 5, 4, height - 4);
      const right = clamp((rect?.right || 0) / zoom + 5, left, width - 4);
      const bottom = clamp((rect?.bottom || 0) / zoom + 5, top, height - 4);
      const px = x => x + "px";
      hole.value = rect ? { left: px(left), top: px(top), width: px(right - left), height: px(bottom - top) } : null;
      const w = Math.min(width - 24, 350), h = bubble.value.offsetHeight;
      const center = clamp((left + right - w) / 2, 12, width - w - 12);
      const side = left >= w + 24 ? left - w - 12 : width - right >= w + 24 ? right + 12 : null;
      let x = center, y = height - h - 12;
      if (rect) {
        if (bottom + h + 24 <= height) y = bottom + 12;
        else if (top >= h + 24) y = top - h - 12;
        else if (side !== null) { x = side; y = clamp(top, 12, height - h - 12); }
        else if (top > height / 2) y = 12;
      } else { x = (width - w) / 2; y = Math.max(12, (height - h) / 2); }
      position.value = { left: px(x), top: px(Math.max(12, y)), width: px(w) };
    }
    function requestLayout() {
      if (layoutRaf) return;
      layoutRaf = requestAnimationFrame(() => { layoutRaf = 0; layout(); });
    }
    function move(delta) {
      if (!active.value) return;
      const i = index.value + delta;
      if (i >= active.value.steps.length) close();
      else if (i >= 0) index.value = i;
    }
    function onKey(event) {
      // Leave typing in the app to its normal controls. While teaching, keys only move
      // through the lesson. Native modal focus stays inside this dialog.
      if (!["Escape", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") close(); else move(event.key === "ArrowLeft" ? 1 : -1);
    }
    onMounted(() => {
      observer = new MutationObserver(changes => {
        if (changes.some(change => !change.target.closest?.(".ctx-guide"))) schedule();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ["open", "class", "style", "hidden", "inert", "data-guide-window", "data-guide-settings"] });
      window.addEventListener("resize", requestLayout);
      window.addEventListener("scroll", requestLayout, true);
      schedule();
    });
    onBeforeUnmount(() => {
      observer?.disconnect();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(layoutRaf);
      clearTimeout(pendingTimer);
      window.removeEventListener("resize", requestLayout);
      window.removeEventListener("scroll", requestLayout, true);
    });
    watch(() => props.routeName, () => { if (active.value) close(false); schedule(); });
    watch(() => props.request, request => { if (request) keepPending(request.key); });
    watch(() => props.busy, schedule);
    watch(index, reveal);
    return { launcher, active, dialog, bubble, index, current, hole, position, show, close, move, follow, onKey };
  },
  template: `
    <Teleport v-if="launcher && !busy" :to="launcher.mount">
      <button v-if="launcher" type="button" class="cl-btn icon ghost ctx-help" :class="{ 'ctx-help-float': launcher.mount === launcher.root }"
        :title="launcher.kind === 'window' ? 'جولة هذه النافذة' : 'جولة هذه الصفحة'"
        :aria-label="launcher.kind === 'window' ? 'جولة هذه النافذة' : 'جولة هذه الصفحة'"
        @click.stop="show(launcher)">؟</button>
    </Teleport>
    <Teleport to="body">
      <dialog ref="dialog" class="ctx-guide" aria-labelledby="ctx-title" @cancel.prevent="close()" @keydown.stop="onKey" @paste.stop.prevent @pointerdown.stop @mousedown.stop @click.stop>
        <template v-if="active && current">
          <div v-if="hole" class="tour-hole" :style="hole"></div><div v-else class="tour-dim"></div>
          <section ref="bubble" class="tour-bub ctx-bubble dialog-surface" tabindex="-1" :style="position" aria-live="polite">
            <div class="gt-head"><span class="gt-lvl" :class="{win: active.kind === 'window'}">{{ active.kind === 'window' ? 'جولة النافذة' : 'جولة الصفحة' }}</span><span v-if="active.name !== current.title">{{ active.name }}</span></div>
            <small>الخطوة {{ index + 1 }} من {{ active.steps.length }}</small>
            <b id="ctx-title">{{ current.title }}</b><p>{{ current.text }}</p>
            <button v-if="current.action" type="button" class="cl-btn ctx-action" @click="follow">{{ current.action.label }}</button>
            <div class="tour-row btn-row">
              <button type="button" class="cl-link" @click="close()">إنهاء</button>
              <button v-if="index" type="button" class="cl-btn" @click="move(-1)">السابق</button>
              <button type="button" class="cl-btn primary" @click="move(1)">{{ index + 1 === active.steps.length ? 'انتهيت' : 'التالي' }}</button>
            </div>
          </section>
        </template>
      </dialog>
    </Teleport>`,
};
