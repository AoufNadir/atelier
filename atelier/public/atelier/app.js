// Atelier daily app — Vue 3 (vendored, no build step) on top of the ERPNext API (atelier.api).
import { createApp, reactive, ref, computed, watch, onMounted, onBeforeUnmount, nextTick, h, TransitionGroup, provide, inject } from "./vendor/vue.esm-browser.prod.js";
// Strings follow the app's cache-busting version (?v=…) so text updates are never stale.
const { default: STR } = await import(`./i18n/ar.js${new URL(import.meta.url).search}`);
const guideVersion = new URL(import.meta.url).search;
const { makeMontagePage } = await import(`./montage.js${guideVersion}`);
const { default: ContextGuide } = await import(`./guide-context.js${guideVersion}`);
const { pageArticles, pageGuide, pageKey, pageWindows } = await import(`./guide-context-data.js${guideVersion}`);
let GUIDE = null;
const loadGuide = async () => (GUIDE ||= [...(await import(`./guide.js${guideVersion}`)).default, ...pageArticles]);

const BASE = "/atelier";

// ------------------------------------------------------------------ i18n & formatting
const t = (k, ...a) => String(STR[k] ?? k).replace(/\{(\d)\}/g, (_, i) => a[i] ?? "");
// Amounts: 28,000.00 دج — the number is wrapped in LRI…PDI so it keeps its order inside Arabic text.
const LRI = "⁦", PDI = "⁩";
const nf2c = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
// on screen: 6,500 دج — the centimes only when there are some (6,500.50 دج); documents keep their own format
const nf2 = { format: (v) => (Number.isInteger(v) ? nf0.format(v) : nf2c.format(v)) };
const nfq = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
// rounded to the cent first, so a tiny negative remainder never shows as «-0.00»
const cents = (v) => { const r = Math.round((+v || 0) * 100) / 100; return r === 0 ? 0 : r; };
const money = (v) => (v === null || v === undefined || Number.isNaN(+v) ? "—" : `${LRI}${nf2.format(cents(v))}${PDI} ${t("currency")}`);
const num = (v) => (v === null || v === undefined || v === "" ? "—" : `${LRI}${nfq.format(+v)}${PDI}`);
const df = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { day: "numeric", month: "long" });
const dfy = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { day: "numeric", month: "long", year: "numeric" });
const dfw = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const parseDate = (s) => (s ? new Date(String(s).slice(0, 10) + "T00:00:00") : null);
const date = (s, withYear) => (s ? (withYear ? dfy : df).format(parseDate(s)) : "—");
const todayISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = parseDate(iso); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const daysFromToday = (iso) => Math.round((parseDate(iso) - parseDate(todayISO())) / 86400000);
const fileSize = (b) => (!b ? "" : b < 1048576 ? `${LRI}${Math.ceil(b / 1024)}${PDI} ك.ب` : `${LRI}${(b / 1048576).toFixed(1)}${PDI} م.ب`);
const plain = (html) => String(html || "").replace(/<[^>]+>/g, "").trim();

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

// ------------------------------------------------------------------ display size (per user, saved on the server)
const SCALES = [[0.85, "85%"], [0.9, "90%"], [1, "100%"], [1.1, "110%"]];
const zoomOf = () => +document.documentElement.style.zoom || 1;
function applyScale(z) { if (!SCALES.some((x) => x[0] === +z)) return; document.documentElement.style.zoom = z; document.documentElement.style.setProperty("--zoom", z); store.set("atelier.zoom", +z); }
applyScale(store.get("atelier.zoom") ?? 1);

// ------------------------------------------------------------------ API
function serverMessage(data) {
  try {
    const msgs = JSON.parse(data._server_messages || "[]").map((m) => JSON.parse(m).message);
    if (msgs.length) return msgs.join(" — ").replace(/<[^>]+>/g, "");
  } catch { /* ignore */ }
  return data.exception ? String(data.exception).split(":").slice(1).join(":").trim() || t("error_load") : t("error_load");
}

function receiptAttempt() {
  let previous, id;
  return args => {
    const signature = JSON.stringify(args);
    if (signature !== previous) {
      previous = signature;
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    return { ...args, request_id: id };
  };
}

async function call(method, args = {}, post = false) {
  const headers = { Accept: "application/json" };
  let url = `/api/method/atelier.api.${method}`;
  const init = { credentials: "same-origin", headers };
  if (post) {
    init.method = "POST";
    headers["Content-Type"] = "application/json";
    headers["X-Frappe-CSRF-Token"] = window.csrf_token;
    init.body = JSON.stringify(args);
  } else if (Object.keys(args).length) {
    url += "?" + new URLSearchParams(args);
  }
  let res;
  try { res = await fetch(url, init); } catch { throw { message: t("error_net"), net: true }; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || (res.status === 403 && data.exc_type === "SessionExpired")) {
    location.href = `/atelier-login?redirect-to=${encodeURIComponent(location.pathname)}`;
  }
  if (res.status === 403) throw { message: t("error_perm"), status: 403 };
  if (!res.ok) throw { message: serverMessage(data), errors: data.errors, status: res.status };
  return data.message;
}

function useLoad(fn) {
  const s = reactive({ loading: true, error: null, data: null });
  let latest = 0;
  const load = async () => {
    const request = ++latest;
    s.loading = true; s.error = null;
    try {
      const data = await fn();
      if (request === latest) s.data = data;
    } catch (e) {
      if (request === latest) s.error = e.message || t("error_load");
    } finally {
      if (request === latest) s.loading = false;
    }
  };
  return { s, load };
}

// ------------------------------------------------------------------ app state
const state = reactive({
  palette: false,
  path: location.pathname, query: new URLSearchParams(location.search),
  boot: null, toast: null, sheet: null, montageContext: null, correction: null, online: navigator.onLine, editing: false,
  collapsed: !!store.get("atelier.sidebarCollapsed"), rev: 0,
});
watch(() => state.collapsed, (v) => store.set("atelier.sidebarCollapsed", v));
let guardNavigation = null;
let routeIndex = history.state?.atelierRouteIndex ?? 0;
let restoringRoute = false;
history.replaceState({ ...history.state, atelierRouteIndex: routeIndex }, "");
function syncRoute() {
  state.path = location.pathname;
  state.query = new URLSearchParams(location.search);
}
function openMontage(context, anchor) {
  state.montageContext = { ...context, anchor };
  nextTick(() => document.querySelector("[data-montage-heading]")?.focus());
}
function closeMontage() {
  const anchor = state.montageContext?.anchor;
  state.montageContext = null;
  nextTick(() => anchor?.focus({ preventScroll: true }));
}
function go(path) {
  const proceed = () => {
    state.montageContext = null;
    history.pushState({ atelierRouteIndex: ++routeIndex }, "", BASE + (path === "/" ? "" : path));
    syncRoute();
    window.scrollTo(0, 0);
    document.getElementById("main")?.focus({ preventScroll: true });
  };
  if (!guardNavigation?.(proceed)) proceed();
}
window.addEventListener("popstate", (event) => {
  if (restoringRoute) { restoringRoute = false; return; }
  const nextIndex = event.state?.atelierRouteIndex;
  const distance = Number.isInteger(nextIndex) ? nextIndex - routeIndex : 0;
  if (distance && guardNavigation?.(() => history.go(distance))) {
    restoringRoute = true;
    history.go(-distance);
    return;
  }
  routeIndex = nextIndex ?? 0;
  state.montageContext = null;
  syncRoute();
});
window.addEventListener("online", () => (state.online = true));
window.addEventListener("offline", () => (state.online = false));
document.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof HTMLElement)) return;
  if (target.matches("input[data-amount]")) target.title = "يمكن كتابة عملية حسابية مثل (100 + 50) × 2";
});
// Quantities use the decimal keypad. Amount fields use the text keyboard for arithmetic operators.
// While typing: Arabic-Indic digits → 0-9, «٫» → «.», spaces dropped; commas and a leading minus are kept, because
// «4,0…» may still become «4,000» (thousands) or stay «4,05» (decimal). On leaving the field the value is read once
// with parseAmount and written back plainly (4,000 → 4000 · 100,50 → 100.5), so «-» reaches the checks instead of vanishing.
const latinDigits = (v) => v.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0);
const digitsOnly = (v) => latinDigits(v).replace(/٫/g, ".").replace(/[\s\u00a0\u202f٬]/g, "");
const phoneDigits = (phone) => latinDigits(String(phone || "")).replace(/\D/g, "").replace(/^00/, "");
const validPhone = (phone) => /^\+?[0-9 ()-]+$/.test(latinDigits(phone.trim())) && /^\d{8,15}$/.test(phoneDigits(phone));
const validCustomerType = (kind) => kind === "Individual" || kind === "Company";
const validMode = (mode) => (state.boot.modes || []).some((m) => m.value === mode);

function readAmount(value) {
  const max = Number.MAX_SAFE_INTEGER / 100;
  if (typeof value === "number") return Math.abs(value) <= max ? value : NaN;
  const raw = latinDigits(String(value ?? "").trim()).replace(/٫/g, ".").replace(/٬/g, ",")
    .replace(/[×xX]/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  if (!raw) return null;
  if (raw.length > 256) return NaN;

  const tokens = raw.match(/\d+(?:[ \u00a0\u202f](?=\d{3}(?!\d))\d{3})*(?:[.,]\d+)*|[.,]\d+|[^\s]/g);
  let index = 0;
  function factor() {
    const token = tokens[index++];
    if (token === "+" || token === "-") return (token === "-" ? -1 : 1) * factor();
    if (token === "(") {
      const value = expression();
      return tokens[index++] === ")" ? value : NaN;
    }
    if (!token) return NaN;
    const number = token.replace(/[ \u00a0\u202f]/g, "");
    if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(number)) return Number(number);
    if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(number)) return Number(number.replace(/,/g, ""));
    if (/^\d*,\d+$/.test(number)) return Number(number.replace(",", "."));
    if (/^\d{1,3}(?:,\d{3})+,\d{1,2}$/.test(number)) return Number(number.replace(/,(?=.*,)/g, "").replace(",", "."));
    return NaN;
  }
  function product() {
    let value = factor();
    while (tokens[index] === "*" || tokens[index] === "/") {
      const op = tokens[index++], right = factor();
      value = !Number.isFinite(right) || (op === "/" && right === 0) ? NaN : op === "*" ? value * right : value / right;
      if (!Number.isFinite(value)) return NaN;
    }
    return value;
  }
  function expression() {
    let value = product();
    while (tokens[index] === "+" || tokens[index] === "-") {
      const op = tokens[index++], right = product();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }
  const result = expression();
  return index === tokens.length && Math.abs(result) <= max ? result : NaN;
}
const moneyValue = (value) => readAmount(value) ?? 0;
document.addEventListener("input", (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.inputMode !== "decimal") return;
  const v = digitsOnly(el.value).replace(/[^\d.,-]/g, "").replace(/(?!^)-/g, "");
  if (v !== el.value) el.value = v;
}, true);
document.addEventListener("focusout", (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.inputMode !== "decimal" || !/,/.test(el.value)) return;
  el.value = String(parseAmount(el.value)); el.dispatchEvent(new Event("input", { bubbles: true }));
}, true);

let toastTimer;
function toast(message, kind = "success") {
  state.toast = { message, kind }; clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (state.toast = null), kind === "error" ? 9000 : 4000);  // errors stay long enough to be read
}
const route = computed(() => {
  const p = state.path.replace(/^\/atelier/, "").replace(/\/$/, "") || "/";
  let m;
  if (p === "/") return { name: "home" };
  if (p === "/today") return { name: "today" };
  if (p === "/orders/new") return { name: "order-new" };
  if (p === "/orders") return { name: "orders" };
  if ((m = p.match(/^\/orders\/(.+)$/))) return { name: "order", id: decodeURIComponent(m[1]) };
  if (p === "/customers") return { name: "customers" };
  if (p === "/suppliers") return { name: "suppliers" };
  if ((m = p.match(/^\/suppliers\/(.+)$/))) return { name: "supplier", id: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/customers\/(.+)$/))) return { name: "customer", id: decodeURIComponent(m[1]) };
  if (["/money", "/reports", "/prices", "/team", "/board-settings", "/settings", "/stock", "/calc", "/box", "/help", "/projects", "/purchase-requests", "/montage"].includes(p)) return { name: p.slice(1) };
  return { name: "home" };
});

// ------------------------------------------------------------------ icons (inline stroke SVG)
const ICONS = {
  montage: "M4 4h16v16H4zM4 9h16M10 9v11M15 9v11",
  calc: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 7h8M8 12h2M12 12h2M8 16h2M12 16h2",
  home: "M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10",
  orders: "M7 4h10l3 3v13H4V4h3Zm0 0v4h10V4M8 13h8M8 17h5",
  users: "M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M21 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
  money: "M3 6h18v12H3zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 9v.01M18 15v.01",
  swap: "M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4",
  smartphone: "M7 2h10v20H7zM11 19h2",
  bank: "M3 8 12 3l9 5H3Zm0 13h18M6 11v7m6-7v7m6-7v7",
  box: "M21 8 12 3 3 8v8l9 5 9-5V8ZM3 8l9 5 9-5M12 13v8",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19 12l2-1-1-3-2 .2-1.3-1.5.3-2-3-1-.9 1.8h-2.2L10 3.7l-3 1 .3 2L6 8.2 4 8l-1 3 2 1-.1 1 .1 1-2 1 1 3 2-.2 1.3 1.5-.3 2 3 1 .9-1.8h2.2l.9 1.8 3-1-.3-2 1.3-1.5 2 .2 1-3-2-1 .1-1Z",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  plus: "M12 5v14M5 12h14",
  in: "M12 19V5M6 11l6-6 6 6",
  out: "M12 5v14M6 13l6 6 6-6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM21 21l-4.3-4.3",
  back: "M9 6l6 6-6 6",
  next: "M15 6l-6 6 6 6",
  chev: "M15 6l-6 6 6 6",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  sort: "M8 9l4-4 4 4M16 15l-4 4-4-4",
  alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
  check: "M5 12l5 5L20 7",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.9M12 17h.01",
  tag: "M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8ZM7.5 7.5h.01",
  invoice: "M6 2h9l5 5v15H6zM14 2v6h6M9 13h6M9 17h6M9 9h2",
  truck: "M1 4h14v12H1zM15 9h4l4 4v3h-8M5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5",
  file: "M14 2H6v20h12V6l-4-4ZM14 2v4h4",
  image: "M3 3h18v18H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3M21 15l-5-5L5 21",
  x: "M18 6 6 18M6 6l12 12",
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z",
  ext: "M14 3h7v7M10 14 21 3M19 14v7H3V5h7",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15",
  wifi: "M2 8.8a15 15 0 0 1 20 0M5 12.6a10 10 0 0 1 14 0M8.5 16.4a5 5 0 0 1 7 0M12 20h.01",
  panel: "M3 4h18v16H3zM15 4v16",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  wallet: "M3 7h15a3 3 0 0 1 3 3v8H3zM3 7l2-3h11v3M16 13h2",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  printer: "M6 9V3h12v6M6 18H4v-7h16v7h-2M7 14h10v7H7z",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z",
  factory: "M3 21V10l6 3V10l6 3V6l6 3v12Z",
  filter: "M4 5h16l-6 8v5l-4 2v-7L4 5Z",
  msg: "M21 12a8 8 0 0 1-11.6 7.2L4 21l1.8-5.4A8 8 0 1 1 21 12Z",
  copy: "M8 8h13v13H8zM16 5V3H3v13h2",
  pin: "M12 17v5M5 17h14l-2-4V6h1V3H6v3h1v7Z",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"
};
const Icon = (props) => h("svg", { width: props.size || 20, height: props.size || 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: props.class },
  [h("path", { d: ICONS[props.name] || "" })]);
Icon.props = ["name", "size", "class"];

const KIND = {
  late: { badge: "b-danger", icon: "alert", dot: "var(--danger)" },
  overdue: { badge: "b-danger", icon: "invoice", dot: "var(--danger)" },
  due: { badge: "b-warning", icon: "clock", dot: "var(--warning)" },
  price: { badge: "b-warning", icon: "tag", dot: "var(--warning)" },
  invoice: { badge: "b-info", icon: "invoice", dot: "var(--info)" },
  supplier: { badge: "b-neutral", icon: "truck", dot: "var(--ink-3)" },
  stock: { badge: "b-neutral", icon: "box", dot: "var(--ink-3)" },
};

// order status helpers — execution stage ≠ billing ≠ payment
function billing(o) {
  if (o.docstatus === 0) return { cls: "b-neutral", icon: "file", label: t("draft") };
  if (o.per_billed >= 100) return { cls: "b-success", icon: "check", label: t("bill_full") };
  if (o.per_billed > 0) return { cls: "b-warning", icon: "invoice", label: t("bill_part") };
  return { cls: "b-neutral", icon: "invoice", label: t("bill_none") };
}
function payment(o) {
  if (o.paid <= 0) return { cls: "b-neutral", icon: "money", label: t("pay_none") };
  if (!o.price_pending && o.grand_total > 0 && o.paid >= o.grand_total - 0.01) return { cls: "b-success", icon: "check", label: t("pay_full") };
  return { cls: "b-info", icon: "money", label: o.per_billed > 0 ? t("pay_part") : t("pay_advance") };
}
function due(o) {
  if (!o.delivery_date || o.per_delivered >= 100) return { text: date(o.delivery_date), cls: "meta", rank: 9e9 };
  const d = daysFromToday(o.delivery_date);
  if (d < 0) return { text: t("due_late", -d), cls: "badge b-danger", rank: d };
  if (d === 0) return { text: t("due_today"), cls: "badge b-warning", rank: d };
  if (d === 1) return { text: t("due_tomorrow"), cls: "badge b-warning", rank: d };
  return { text: date(o.delivery_date), cls: "meta", rank: d };
}

const Badge = { props: ["b"], components: { Icon }, template: `<span class="badge" :class="b.cls"><Icon :name="b.icon" :size="13"/>{{ b.label }}</span>` };

const LoadState = {
  props: ["s", "rows"], emits: ["retry"], components: { Icon },
  setup: () => ({ t }),
  template: `
    <div v-if="s.loading" class="stack" style="padding:16px" aria-busy="true" :aria-label="t('loading')">
      <div v-for="i in (rows||3)" :key="i" class="skeleton" :style="{width: (92 - i*11) + '%'}"></div>
    </div>
    <div v-else-if="s.error" class="alert error" role="alert" style="margin:12px">
      <Icon name="alert"/><div class="stack" style="gap:8px"><span>{{ s.error }}</span>
      <button class="cl-btn sm" @click="$emit('retry')">{{ t('retry') }}</button></div>
    </div>
    <slot v-else></slot>`,
};

// ------------------------------------------------------------------ global search
const SearchBox = {
  props: ["inPalette"], components: { Icon }, setup(props) {
    const q = ref(""), res = ref([]), open = ref(false), busy = ref(false), active = ref(-1), quick = ref(null);
    let timer;
    // a line that reads like an order («500 بطاقة زيارة لمطعم الواحة غدًا 4500») is offered as a prefilled new order
    const canQuick = () => state.boot?.can?.order && !state.boot?.worker;
    const looksLikeOrder = (v) => /[0-9٠-٩]/.test(v) && v.trim().split(/\s+/).length >= 3;
    watch(q, (v) => {
      clearTimeout(timer); active.value = -1;
      if (v.trim().length < 2) { res.value = []; quick.value = null; return; }
      timer = setTimeout(async () => {
        busy.value = true;
        const asks = [call("search", { q: v }).catch(() => []), canQuick() && looksLikeOrder(v) ? call("read_order_line", { text: v }).catch(() => null) : null];
        const [r, k] = await Promise.all(asks);
        if (q.value !== v) return;
        res.value = r || []; quick.value = k && k.ready ? k : null;
        busy.value = false;
      }, 220);
    });
    const openQuick = () => { const k = quick.value; open.value = false; q.value = ""; quick.value = null; state.palette = false; state.sheet = { type: "order", fill: k }; };
    const quickItem = (k) => (k.item ? String(k.item.item_name).replace(/\s*\(.*?\)\s*/g, " ").split("/").pop().trim() : "");
    const fig = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
    const pick = (r) => { open.value = false; q.value = ""; state.palette = false; go(r.route); };
    const onKeyNav = (e) => {
      if (e.key === "ArrowDown") { active.value = Math.min(active.value + 1, res.value.length - 1); e.preventDefault(); }
      else if (e.key === "ArrowUp") { active.value = Math.max(active.value - 1, 0); e.preventDefault(); }
      else if (e.key === "Enter" && res.value[active.value]) { pick(res.value[active.value]); e.preventDefault(); }
      else if (e.key === "Enter" && active.value < 0 && quick.value) { openQuick(); e.preventDefault(); }
      else if (e.key === "Escape") { open.value = false; state.palette = false; }
    };
    // Ctrl+K from any page: the bar's box when it is on screen, else the same search in a window (pages with their own header)
    const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault();
      const el = document.getElementById("global-search"); if (el && el.offsetParent) el.focus(); else state.palette = true; } };
    const inputId = props.inPalette ? "palette-search" : "global-search";
    onMounted(() => { if (props.inPalette) setTimeout(() => document.getElementById(inputId)?.focus(), 30); else window.addEventListener("keydown", onKey); });
    onBeforeUnmount(() => { if (!props.inPalette) window.removeEventListener("keydown", onKey); });
    const ICONS = { customer: "users", order: "orders", invoice: "file", supplier: "factory", material: "box" };
    return { q, res, open, busy, pick, active, onKeyNav, t, ICONS, inputId, quick, openQuick, quickItem, fig, date, later: (f) => setTimeout(f, 150) };
  },
  template: `
    <div class="search" @focusin="open=true" @focusout="later(()=>open=false)">
      <label :for="inputId" class="sr-only">{{ t('search_label') }}</label>
      <Icon name="search" class="s-icon" :size="18"/>
      <input :id="inputId" class="input" type="search" v-model="q" :placeholder="t('search_ph')" autocomplete="off" enterkeyhint="search"
        role="combobox" :aria-expanded="open && q.trim().length>=2" aria-controls="search-pop" @keydown="onKeyNav">
      <div v-if="open && q.trim().length>=2" id="search-pop" class="pop" role="listbox">
        <section v-if="quick" class="qk" :class="{on: active < 0}" aria-label="طلب سريع">
          <div class="qk-h">طلب سريع — هكذا فهمتُ ما كتبت</div>
          <div class="qk-toks">
            <div class="qk-t" :class="{miss: !quick.customer}"><small>{{ quick.customer ? 'عميل مسجّل' : 'عميل جديد' }}</small><b>{{ quick.customer ? quick.customer.customer_name : quick.new_customer }}</b></div>
            <div class="qk-t" :class="{miss: !quick.item}"><small>الخدمة</small><b>{{ quick.item ? quickItem(quick) : 'تُختار في الطلب' }}</b></div>
            <div v-if="quick.qty || quick.size" class="qk-t"><small>{{ quick.size ? 'المقاس' : 'الكمية' }}</small><b class="num">{{ quick.size || fig(quick.qty) }}</b></div>
            <div class="qk-t" :class="{miss: !quick.due}"><small>الموعد</small><b>{{ quick.due ? date(quick.due) : 'يُحدَّد في الطلب' }}</b></div>
            <div class="qk-t" :class="{miss: !quick.total}"><small>الإجمالي</small><b class="num">{{ quick.total ? fig(quick.total) + ' دج' : 'من قائمة الأسعار' }}</b></div></div>
          <div class="qk-ft"><button type="button" class="cl-btn primary sm" @mousedown.prevent="openQuick">افتح الطلب معبّأً</button><span class="m"><kbd>Enter</kbd> يفتح الطلب لتراجعه ثم تحفظ</span></div>
        </section>
        <div v-if="busy && !res.length && !quick" class="empty">{{ t('loading') }}</div>
        <div v-else-if="!res.length && !quick" class="empty">{{ t('search_none', q) }}</div>
        <template v-for="(r,i) in res" :key="r.type + r.route + r.title">
          <div v-if="i === 0 || res[i-1].type !== r.type" class="srch-grp" role="presentation">{{ t('group_' + r.type) }}</div>
          <button class="list-item" role="option" :aria-selected="i===active" :style="i===active ? 'background:var(--surface-2)' : ''" @mousedown.prevent="pick(r)" @mouseenter="active = i">
            <img v-if="r.image" class="ns-mini" :src="r.image" alt=""><Icon v-else :name="ICONS[r.type] || 'file'" :size="18"/>
            <span class="main-col"><span class="ellipsis medium">{{ r.title }}</span><span class="cap ellipsis">{{ r.detail }}</span></span>
          </button>
        </template>
        <div v-if="res.length" class="srch-ft" aria-hidden="true"><span><kbd>↑</kbd> <kbd>↓</kbd> تنقّل</span><span><kbd>Enter</kbd> فتح</span><span><kbd>Esc</kbd> إغلاق</span></div>
      </div>
    </div>`,
};

// ------------------------------------------------------------------ customer picker (order form & payment sheet)
const CustomerPicker = {
  props: ["modelValue", "invalid", "inputId"], emits: ["update:modelValue"], components: { Icon },
  setup(props, { emit }) {
    const q = ref(""), list = ref([]), open = ref(false);
    let timer;
    const fetchList = async () => { try { list.value = await call("customers", q.value ? { q: q.value } : {}); } catch { list.value = []; } };
    watch(q, () => { clearTimeout(timer); timer = setTimeout(fetchList, 200); });
    const pick = (c) => { emit("update:modelValue", c); open.value = false; q.value = ""; };
    return { q, list, open, pick, fetchList, t, close: () => setTimeout(() => (open.value = false), 150) };
  },
  template: `
    <div v-if="modelValue" class="row" style="border:1px solid var(--line-strong);border-radius:var(--r);padding:0 4px 0 0;padding-inline:12px 4px;min-height:var(--control-h);background:var(--surface)">
      <Icon name="users" :size="18" class="muted"/><span style="flex:1;min-width:0" class="ellipsis medium">{{ modelValue.customer_name }}</span>
      <span v-if="modelValue.mobile_no" class="meta num">{{ modelValue.mobile_no }}</span>
      <button type="button" class="cl-btn sm ghost" @click="$emit('update:modelValue', null)">{{ t('of_change') }}</button>
    </div>
    <div v-else class="search" style="max-width:none" @focusin="open=true; fetchList()" @focusout="close()">
      <Icon name="search" class="s-icon" :size="18"/>
      <input :id="inputId" class="input plain" :class="{invalid}" type="search" v-model="q" :placeholder="t('of_customer_ph')" autocomplete="off" :aria-invalid="invalid ? 'true' : null">
      <div v-if="open" class="pop">
        <div v-if="!list.length" class="empty">{{ t('c_none') }}</div>
        <button type="button" v-for="c in list" :key="c.name" class="list-item" @mousedown.prevent="pick(c)"><img v-if="c.image" class="ns-mini" :src="c.image" alt="">
          <span class="main-col"><span class="ellipsis medium">{{ c.customer_name }}</span><span class="cap num">{{ c.mobile_no || '' }}</span></span>
        </button>
      </div>
    </div>`,
};

// ------------------------------------------------------------------ orders table (home, orders page, customer)
const FILTERS = [
  ["all", "f_all", () => true],
  ["late", "f_late", (o) => o.per_delivered < 100 && o.delivery_date && daysFromToday(o.delivery_date) < 0],
  ["soon", "f_soon", (o) => o.per_delivered < 100 && o.delivery_date && daysFromToday(o.delivery_date) >= 0 && daysFromToday(o.delivery_date) <= 3],
  ["pending", "f_pending", (o) => o.price_pending],
  ["unbilled", "f_unbilled", (o) => o.per_billed < 100],
  ["unpaid", "f_unpaid", (o) => o.price_pending || o.paid < o.grand_total - 0.01],
];

// ------------------------------------------------------------------ home
// Production stages as the workspace shows them: the seven order stages folded into four steps.
const STEP_OF = { "جديد": 0, "تصميم": 0, "بانتظار موافقة العميل": 0, "طباعة": 1, "تشطيب": 2, "جاهز للتسليم": 3, "سُلّم": 3 };
const STEPS = ["تصميم", "طباعة", "تشطيب", "تسليم"];
const STAGE_TONE = { "جديد": "design", "تصميم": "design", "بانتظار موافقة العميل": "design", "طباعة": "print", "تشطيب": "finish", "جاهز للتسليم": "ready", "سُلّم": "ready" };
const THUMB_TONES = ["#3E4C63", "#F2D45C", "#DCE9C8", "#F3DCC4", "#E3DDF3", "#2F4A6A", "#E6F0D8"];
const thumbTone = (s) => THUMB_TONES[[...String(s || "")].reduce((a, c) => a + c.charCodeAt(0), 0) % THUMB_TONES.length];
const darkTone = (hex) => ["#3E4C63", "#2F4A6A"].includes(hex);
const firstName = (n) => String(n || "").split(" ")[0];
const dueText = (o) => {
  if (!o.delivery_date) return { text: "—", late: false };
  const d = daysFromToday(o.delivery_date);
  if (o.per_delivered < 100 && d < 0) return { text: d === -1 ? "متأخر يومًا" : d === -2 ? "متأخر يومين" : `متأخر ${-d} أيام`, late: true };
  if (d === 0) return { text: "اليوم", late: false };
  if (d === 1) return { text: "غدًا", late: false };
  return { text: date(o.delivery_date), late: false };
};
// Who handles the current step: a person in-house, or the supplier for an external step.
const stepWho = (o) => (o.step ? (o.step.mode === "خارجي" ? (o.step.supplier_name || o.step.supplier || "مورد") : (o.step.owner || "—")) : "—");
const stepLabel = (o) => (o.step ? o.step.kind : o.atelier_stage);
// The three quick tags have fixed colours; any other tag is neutral.
const quickTags = () => (state.boot?.lists?.tags || []).map((q) => [q.name, q.tone || ""]);
const tagTone = (tg) => (quickTags().find((q) => q[0] === tg) || [])[1] || "";
// the list's order is its priority: the first tag sorts first
const tagRank = (o) => { const order = quickTags().map((q) => q[0]); const hits = (o.tags || []).map((x) => order.indexOf(x)).filter((i) => i >= 0); return hits.length ? Math.min(...hits) : order.length; };
// Where the order is, whatever its steps are called: at the workshop, at a supplier, or ready.
const phaseOf = (o) => (["جاهز للتسليم", "سُلّم"].includes(o.atelier_stage) ? "ready" : o.step && o.step.mode === "خارجي" ? "ext" : "work");
const PHASE_TABS = [["work", "قيد التنفيذ", (o) => phaseOf(o) === "work"], ["ext", "عند مورد", (o) => phaseOf(o) === "ext"], ["ready", "جاهز للتسليم", (o) => phaseOf(o) === "ready"]];
// amounts always show two decimals (1,377.00); whole counts use figN
const fig = (v) => `${LRI}${nf2.format(cents(v))}${PDI}`;
const figN = (v) => `${LRI}${new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }).format(+v || 0)}${PDI}`;


const billState = (o) => (o.docstatus === 0 ? { text: "مسودة", cls: "" } : o.per_billed >= 100 ? { text: "✓ مفوتر", cls: "ok" }
  : o.per_billed > 0 ? { text: "مفوتر جزئيًا", cls: "info" } : { text: "غير مفوتر", cls: "" });
const payState = (o) => {
  if (o.price_pending) return { text: o.paid > 0 ? `تسبيق ${fig(o.paid)}` : "لا دفع", cls: o.paid > 0 ? "info" : "" };
  if (o.paid >= o.grand_total - 0.005 && o.grand_total > 0) return { text: "✓ مدفوع", cls: "ok" };
  if (o.per_billed > 0) return { text: o.paid > 0 ? "مدفوع جزئيًا" : "لم يُدفع", cls: "bad" };
  return o.paid > 0 ? { text: `تسبيق ${fig(o.paid)}`, cls: "info" } : { text: "لا دفع", cls: "" };
};
const PERIODS = [["month", "هذا الشهر"], ["quarter", "آخر 3 أشهر"], ["all", "كل الفترات"]];


// ------------------------------------------------------------------ new order
const COST_TYPES = [
  ["Matière", "ct_material"], ["Machine", "ct_machine"], ["Main d'œuvre", "ct_labour"],
  ["Sous-traitance", "ct_external"], ["Finition", "ct_finish"], ["Autre", "ct_other"],
];
const UOM_AR = { Nos: "قطعة", Unit: "وحدة", Feuille: "ورقة", Hour: "ساعة", Meter: "متر", "Square Meter": "م²", Kg: "كغ", Box: "علبة" };
const uom = (u) => UOM_AR[u] || u || "";
const isNumericStockUnit = (unit) => /^(?=.*\p{Nd})[\p{Nd}\s.,،٫٬+−\/-]+$/u.test(unit || "");
const stockUnitLabel = (unit) => isNumericStockUnit(unit) ? "وحدة" : uom(unit);
const DRAFT_KEY = "atelier.orderDraft.v1";
let lineSeq = 0;
const blankItem = () => ({ key: ++lineSeq, item_code: "", description: "", qty: 1, rate: "", noPrice: false, open: false, touched: false, autoPending: false });
const blankForm = () => ({
  mode: "pick", customer: null, newCustomer: { name: "", phone: "", type: "Individual" }, subject: "", delivery_date: addDays(todayISO(), 3),
  items: [blankItem()], costs: [], waste: 0, advance: { amount: "", mode: "" },
});


// ------------------------------------------------------------------ order view
const pdfUrl = (doctype, name, format) =>
  `/api/method/atelier.api.pdf?doctype=${encodeURIComponent(doctype)}&name=${encodeURIComponent(name)}` +
  (format ? `&format=${encodeURIComponent(format + " — " + doctype)}&no_letterhead=1` : "") + (state.pdfLang ? `&lang=${state.pdfLang}` : "");


// ------------------------------------------------------------------ customer
const DT_KEY = { "Quotation": "dt_quotation", "Sales Invoice": "dt_sales_invoice", "Delivery Note": "dt_delivery_note",
  "Payment Entry": "dt_payment_entry", "Sales Order": "dt_sales_order", "Journal Entry": "dt_journal_entry", "Customer": "dt_customer" };
const isImage = (f) => /\.(png|jpe?g|gif|webp|svg)$/i.test(f.file_name || f.file_url || "");


// ------------------------------------------------------------------ sections: shared table
// Columns: { k, label, type: "money" | "num" | "date" | "text", sort: bool, cls }. Custom cells via the #cell slot.
const DataTable = {
  props: { rows: Array, cols: Array, rowKey: String, searchKeys: Array, filters: Array, title: String, empty: String, initialSort: String, desc: Boolean },
  components: { Icon },
  setup(props) {
    const q = ref(""), filter = ref("all"), sortKey = ref(props.initialSort || null), sortDir = ref(props.desc ? -1 : 1);
    const allFilters = computed(() => (props.filters ? [["all", "f_all", () => true], ...props.filters] : []));
    const counts = computed(() => Object.fromEntries(allFilters.value.map(([k, , fn]) => [k, (props.rows || []).filter(fn).length])));
    const shown = computed(() => {
      const fn = allFilters.value.find((f) => f[0] === filter.value)?.[2] || (() => true);
      const needle = q.value.trim().toLowerCase();
      let r = (props.rows || []).filter(fn).filter((x) => !needle || (props.searchKeys || []).some((k) => String(x[k] ?? "").toLowerCase().includes(needle)));
      if (sortKey.value) {
        const k = sortKey.value;
        r = [...r].sort((a, b) => { const x = a[k] ?? "", y = b[k] ?? ""; return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ar")) * sortDir.value; });
      }
      return r;
    });
    const sortBy = (k) => { if (sortKey.value === k) sortDir.value *= -1; else { sortKey.value = k; sortDir.value = 1; } };
    const ariaSort = (k) => (sortKey.value === k ? (sortDir.value > 0 ? "ascending" : "descending") : "none");
    const fmt = (c, v) => (c.type === "money" ? money(v) : c.type === "num" ? num(v) : c.type === "date" ? date(v, true) : v ?? "—");
    const uid = Math.random().toString(36).slice(2, 7);
    return { q, filter, allFilters, counts, shown, sortBy, ariaSort, fmt, uid, t };
  },
  template: `
  <section class="card">
    <div v-if="title" class="card-h"><h2>{{ title }}</h2><slot name="actions"></slot></div>
    <div v-if="searchKeys || allFilters.length" class="table-toolbar">
      <div v-if="searchKeys" class="search"><label class="sr-only" :for="'dq-'+uid">{{ t('search_label') }}</label>
        <Icon name="search" class="s-icon" :size="16"/><input :id="'dq-'+uid" class="input" type="search" v-model="q" :placeholder="t('search_in_table')" style="min-height:34px"></div>
      <div v-if="allFilters.length" class="chips" role="group">
        <button v-for="f in allFilters" :key="f[0]" type="button" v-show="f[0]==='all' || counts[f[0]]" class="chip" :aria-pressed="filter===f[0]" @click="filter=f[0]">
          {{ t(f[1]) }} <span class="count num">{{ counts[f[0]] }}</span></button>
      </div>
    </div>
    <div v-if="!shown.length" class="empty">{{ (rows||[]).length ? t('none_filter') : (empty || t('none')) }}</div>
    <template v-else>
      <div class="table-wrap">
        <table class="t">
          <thead><tr>
            <th v-for="c in cols" :key="c.k" :class="[{n: c.type==='money'||c.type==='num', sortable: c.sort}]" :aria-sort="c.sort ? ariaSort(c.k) : null">
              <button v-if="c.sort" type="button" @click="sortBy(c.k)">{{ c.label }}<Icon name="sort" :size="12"/></button><template v-else>{{ c.label }}</template></th>
          </tr></thead>
          <tbody><tr v-for="r in shown" :key="r[rowKey]">
            <td v-for="c in cols" :key="c.k" :class="[{n: c.type==='money'||c.type==='num'}, c.cls]">
              <slot name="cell" :row="r" :col="c"><span :class="{money: c.type==='money'}">{{ fmt(c, r[c.k]) }}</span></slot></td>
          </tr></tbody>
        </table>
      </div>
    </template>
  </section>`,
};


const BeforeAfterTable = {
  props: { rows: Array, labelledBy: String, danger: Boolean },
  template: `<div class="before-after-table" :class="{'before-after-danger': danger}">
    <table :aria-labelledby="labelledBy">
      <thead><tr><th scope="col">البند</th><th scope="col">قبل</th><th scope="col">بعد</th></tr></thead>
      <tbody><tr v-for="row in rows" :key="row.label">
        <th scope="row">{{ row.label }}</th><td><bdi>{{ row.before }}</bdi></td><td :class="row.afterClass"><bdi>{{ row.after }}</bdi></td>
      </tr></tbody>
    </table>
  </div>`,
};

// Documents are shown, not linked to the underlying engine: no page of the app leads outside it.
const deskLink = () => undefined;


// ------------------------------------------------------------------ customer sheet (create / edit)

// ------------------------------------------------------------------ payment sheet
const PAYMENT_MODE_ICONS = new Map([["Cash", "money"], ["CCP", "smartphone"], ["Wire Transfer", "bank"], ["Bank", "bank"], ["Cheque", "check"]]);
const PaymentMethodStrip = {
  props: { modes: Array, modelValue: String },
  emits: ["update:modelValue"],
  components: { Icon },
  setup: () => ({ modeIcons: PAYMENT_MODE_ICONS }),
  template: `<div class="pay-methods" role="group" aria-label="طريقة الدفع">
    <button v-for="mode in modes" :key="mode.value" type="button" :aria-pressed="modelValue === mode.value" @click="$emit('update:modelValue', mode.value)">
      <Icon v-if="modeIcons.has(mode.value)" :name="modeIcons.get(mode.value)" :size="15"/><span>{{ mode.label }}</span>
    </button>
  </div>`,
};
const PaymentSheet = {
  props: ["opts"], components: { Icon, CustomerPicker, PaymentMethodStrip },
  setup(props) {
    const f = reactive({ customer: props.opts.customer || null, amount: "", mode: "", order: props.opts.order || "", ref: "", refDate: "" });
    const editing = !!props.opts.edit;
    const original = ref(null), loading = ref(editing), loadError = ref(null), amountInput = ref(null);
    const orders = ref([]), customerBalance = ref(null), saving = ref(false), error = ref(null), attempted = ref(false), receipt = ref(null);
    let originalBalance = null;
    const loadOriginal = async () => {
      loading.value = true;
      loadError.value = null;
      try {
        const data = await call("customer_payment", { name: props.opts.edit });
        original.value = data;
        Object.assign(f, { customer: data.customer, amount: String(data.amount), mode: data.mode || "", order: data.order || "",
          ref: data.reference_no || "", refDate: data.reference_date || "" });
      } catch (e) { loadError.value = e.message; } finally { loading.value = false; }
    };
    watch(() => f.customer?.name, async (name, old, onCleanup) => {
      orders.value = [];
      customerBalance.value = null;
      if (old && name !== old) f.order = "";
      if (!name) return;
      let current = true;
      onCleanup(() => { current = false; });
      try {
        const details = await call("customer", { name });
        const balance = details.balance ?? null;
        if (name === original.value?.customer.name && (current || originalBalance === null)) originalBalance = balance;
        if (!current || f.customer?.name !== name) return;
        customerBalance.value = balance;
        orders.value = details.orders.filter((o) => o.docstatus === 1 && (o.per_billed < 100 || o.paid < o.grand_total - 0.005));
      } catch { /* optional context */ }
    }, { immediate: true });
    const errs = computed(() => ({ customer: !f.customer ? t("err_pick_customer") : null, amount: !(moneyValue(f.amount) >= 0.005) ? t("err_amount") : null,
      mode: validMode(f.mode) ? null : "اختر طريقة الدفع",
      ref: f.mode === "Cheque" && !f.ref.trim() ? "اكتب رقم الصك" : null,
      refDate: f.mode === "Cheque" && !f.refDate ? "اختر تاريخ الصك" : null }));
    const close = () => { if (!saving.value) props.opts?.sub ? (state.subsheet = null) : (state.sheet = null); };
    const focusAmount = () => nextTick(() => amountInput.value?.focus());
    onMounted(async () => { if (editing) await loadOriginal(); focusAmount(); });
    const modeLabel = (mode) => state.boot.modes.find((method) => method.value === mode)?.label || mode;
    function confirmCorrection(args) {
      const old = original.value;
      const balanceRow = (label, before, change) => ({ label,
        before: before == null ? "غير متاح" : balanceLabel(before),
        after: before == null ? "—" : balanceLabel(cents(+before + change)) });
      const rows = [];
      if (!sameCustomer.value) rows.push({ label: "العميل", before: old.customer.customer_name, after: f.customer.customer_name });
      rows.push({ label: "المبلغ", before: money(old.amount), after: money(args.amount) },
        { label: "طريقة الدفع", before: modeLabel(old.mode), after: modeLabel(args.mode_of_payment) });
      if ((old.order || null) !== args.sales_order) {
        const order = orders.value.find((o) => o.name === args.sales_order);
        rows.push({ label: "الطلب المرتبط", before: old.order_title || old.order || "بدون طلب محدد",
          after: order?.atelier_subject || args.sales_order || "بدون طلب محدد" });
      }
      const oldChequeNumber = old.mode === "Cheque" ? old.reference_no || null : null;
      const oldChequeDate = old.mode === "Cheque" ? old.reference_date || null : null;
      if (oldChequeNumber !== (args.reference_no || null)) rows.push({ label: "رقم الصك", before: oldChequeNumber || "—", after: args.reference_no || "—" });
      if (oldChequeDate !== (args.reference_date || null)) rows.push({ label: "تاريخ الصك", before: oldChequeDate || "—", after: args.reference_date || "—" });
      if (sameCustomer.value) {
        rows.push(balanceRow("رصيد العميل", customerBalance.value, old.amount - args.amount));
      } else {
        rows.push(balanceRow("رصيد العميل السابق", originalBalance, old.amount),
          balanceRow("رصيد العميل الجديد", customerBalance.value, -args.amount));
      }
      return ask("تأكيد تعديل الدفعة\nسيُعكس القيد السابق وتُسجّل الدفعة المصحّحة في تاريخه.", { ok: "تأكيد التعديل",
        comparison: { reference: old.name, subject: sameCustomer.value ? old.customer.customer_name : "", rows } });
    }
    const paymentAttempt = receiptAttempt();
    async function save() {
      attempted.value = true; error.value = null;
      if (saving.value || loading.value || receipt.value || (editing && !original.value) || Object.values(errs.value).some(Boolean)) return;
      const args = { customer: f.customer.name, amount: cents(moneyValue(f.amount)), mode_of_payment: f.mode, sales_order: f.order || null,
        ...(f.mode === "Cheque" ? { reference_no: f.ref.trim(), reference_date: f.refDate } : {}) };
      const submitted = { customer: f.customer.customer_name, amount: args.amount, mode: modeLabel(args.mode_of_payment) };
      saving.value = true;
      try {
        if (editing && !(await confirmCorrection(args))) return;
        const name = await call(editing ? "correct_customer_payment" : "record_payment", editing ? { ...args, name: original.value.name } : paymentAttempt(args), true);
        if (name) receipt.value = { name, ...submitted };
        state.rev++;
      } catch (e) { error.value = e.message; }
      finally { saving.value = false; }
    }
    const openOrdersTotal = computed(() => orders.value.reduce((a, o) => a + Math.max(0, o.grand_total - (o.paid || 0)), 0));
    const owesNow = computed(() => customerBalance.value ?? openOrdersTotal.value);
    const sameCustomer = computed(() => !!original.value && original.value.customer.name === f.customer?.name);
    const after = computed(() => cents(owesNow.value + (sameCustomer.value ? original.value.amount : 0) - (moneyValue(f.amount) || 0)));
    const showOriginalOrder = computed(() => sameCustomer.value && original.value.order && !orders.value.some((order) => order.name === original.value.order));
    const balanceLabel = (value) => value < -0.005 ? `${money(-value)} رصيد دائن` : money(value);
    return { editing, original, loading, loadError, loadOriginal, amountInput, owesNow, after, sameCustomer, showOriginalOrder, balanceLabel,
      f, orders, saving, error, attempted, errs, save, close, receipt, t, money, state };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="pay-h" @keydown.esc.stop="close">
    <form class="sheet form2 receipt-sheet dialog-surface" :class="receipt ? 'payment-receipt' : 'payment-form aligned-form'" novalidate @submit.prevent="save">
      <div class="sh-head">
        <span class="pay-icon" :class="{'pay-icon-success': receipt}"><Icon :name="receipt ? 'check' : 'wallet'" :size="19"/></span>
        <div>
          <h2 id="pay-h">{{ receipt ? (editing ? 'حُفظ تعديل الدفعة' : 'سُجّلت الدفعة') : editing ? 'تعديل دفعة من عميل' : 'دفعة من عميل' }}</h2>
          <small v-if="receipt"><bdi>{{ receipt.customer }}</bdi></small>
          <small v-else-if="original"><bdi>{{ original.name }}</bdi></small>
        </div>
        <button type="button" class="cl-btn icon ghost" :aria-label="t('close')" :disabled="saving" @click="close"><Icon name="x" :size="18"/></button>
      </div>
      <template v-if="receipt">
        <div class="f2-body solo">
          <div class="dialog-message">
            <p class="pay-receipt-note" role="status">أصبح وصل الدفعة جاهزًا للطباعة.</p>
            <div class="pay-receipt-summary">
              <span id="pay-receipt-summary-label">ملخّص الدفعة</span>
              <dl class="pay-summary" aria-labelledby="pay-receipt-summary-label">
                <div class="pay-receipt-reference"><dt>مرجع الدفعة</dt><dd><bdi>{{ receipt.name }}</bdi></dd></div>
                <div class="pay-result"><dt>المبلغ</dt><dd>{{ money(receipt.amount) }}</dd></div>
                <div><dt>طريقة الدفع</dt><dd><bdi>{{ receipt.mode }}</bdi></dd></div>
              </dl>
            </div>
          </div>
        </div>
        <div class="sh-foot btn-row"><a class="cl-btn primary" target="_blank" rel="noopener" :href="'/api/method/frappe.utils.print_format.download_pdf?doctype=Payment%20Entry&name='+encodeURIComponent(receipt.name)">تحميل وصل الدفع PDF</a>
          <button type="button" class="cl-btn" @click="close">{{ t('close') }}</button>
        </div>
      </template>
      <div v-else-if="loading" class="dialog-message" role="status">جارٍ تحميل الدفعة…</div>
      <div v-else-if="loadError" class="dialog-message"><div class="alert error" role="alert">{{ loadError }}</div><button type="button" class="cl-btn" @click="loadOriginal">إعادة المحاولة</button></div>
      <template v-else>
        <div class="f2-body"><div class="f2-main">
        <div v-if="error" class="alert error" role="alert"><Icon name="alert" :size="16"/><span>{{ error }}</span></div>
        <div class="field pay-customer"><label for="p-c" class="req">العميل</label>
          <CustomerPicker v-model="f.customer" input-id="p-c" :invalid="attempted && !!errs.customer"/>
          <span v-if="attempted && errs.customer" class="error-text">{{ errs.customer }}</span>
        </div>
        <div class="field f2-amt"><label for="p-a" class="req">المبلغ</label>
          <div class="pay-amount" :class="{'pay-amount-new': !editing}"><input data-amount inputmode="text" id="p-a" ref="amountInput" class="input num" :class="{invalid: attempted && errs.amount}" type="text" autocomplete="off" v-model="f.amount" :placeholder="editing ? '0' : 'مثلاً 5000 أو 2000+3000'">
            <span class="pay-currency" aria-hidden="true">{{ t('currency') }}</span></div>
          <span v-if="attempted && errs.amount" class="error-text">{{ errs.amount }}</span></div>
        <div class="field"><span class="label req">طريقة الدفع</span>
          <PaymentMethodStrip v-model="f.mode" :modes="state.boot.modes" :aria-invalid="attempted && !!errs.mode"/>
          <span v-if="attempted && errs.mode" class="error-text">{{ errs.mode }}</span></div>
        <template v-if="f.mode === 'Cheque'">
          <div class="field">
            <label for="p-ref" class="req">رقم الصك</label>
            <input id="p-ref" class="input num" :class="{invalid: attempted && errs.ref}" v-model="f.ref" autocomplete="off">
            <span v-if="attempted && errs.ref" class="error-text">{{ errs.ref }}</span>
          </div>
          <div class="field">
            <label for="p-rd">تاريخ الصك</label>
            <input id="p-rd" class="input" type="date" v-model="f.refDate" required :aria-invalid="attempted && !!errs.refDate">
            <span v-if="attempted && errs.refDate" class="error-text">{{ errs.refDate }}</span>
          </div>
        </template>
        <div class="field"><label for="p-o">طلب مرتبط</label>
          <select id="p-o" class="input" v-model="f.order"><option value="">بدون طلب محدد</option><option v-if="showOriginalOrder" :value="original.order">{{ original.order_title || original.order }}</option>
            <option v-for="o in orders" :key="o.name" :value="o.name">{{ (o.atelier_subject || o.name) + ' — ' + money(o.grand_total - o.paid) }}</option></select></div>
        <div class="field pay-account">
          <span class="label" id="pay-summary-label">ملخّص الحساب</span>
          <dl class="pay-summary" aria-labelledby="pay-summary-label">
            <div><dt>{{ owesNow < -0.005 ? 'الرصيد الحالي' : 'عليه الآن' }}</dt><dd>{{ f.customer ? balanceLabel(owesNow) : '—' }}</dd></div>
            <div v-if="sameCustomer"><dt>الدفعة الأصلية</dt><dd>{{ money(original.amount) }}</dd></div>
            <div><dt>الطلبات المفتوحة</dt><dd>{{ orders.length }}</dd></div>
            <div class="pay-result"><dt>{{ editing ? 'بعد التعديل' : 'بعد هذه الدفعة' }}</dt><dd>{{ f.customer ? balanceLabel(after) : '—' }}</dd></div>
          </dl>
        </div>
        </div></div>
        <div class="sh-foot"><button type="submit" class="cl-btn primary" :disabled="saving">{{ saving ? t('of_saving') : editing ? 'حفظ التعديل' : t('p_save') }}</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
      </template>
    </form>
  </div>`,
};

// ------------------------------------------------------------------ money

// ------------------------------------------------------------------ stock

// ------------------------------------------------------------------ machines

// ------------------------------------------------------------------ reports

// ------------------------------------------------------------------ services & prices
// services & prices: list grouped by work category + side panel (cost from the recipe, margin, minimum price, sales)
function useCatalogDetails(selected) {
  const detailOpen = ref(false), catalogBack = ref(null), catalogList = ref(null);
  const focusItem = () => catalogList.value?.querySelector('[data-item="' + CSS.escape(selected.value || "") + '"]')?.focus();
  const showDetails = async () => {
    detailOpen.value = true;
    await nextTick();
    if (catalogBack.value?.getClientRects().length) catalogBack.value.focus();
  };
  const closeDetails = async () => {
    detailOpen.value = false;
    await nextTick();
    focusItem();
  };
  return { detailOpen, catalogBack, catalogList, showDetails, closeDetails, focusItem };
}

const SheetPricing = {
  props: ["tech","presses","query","stock"],
  setup(props) {
    const presses = computed(() => props.presses.filter(p => p.kind === props.tech));
    const job = reactive({press_id:"",width_mm:"",height_mm:"",qty:1,side_mm:0,lead_mm:0,trail_mm:0,gap_mm:0,pince_mm:12,setup:""});
    const result = ref(null), error = ref(""), busy = ref(false);
    let version = 0;
    const profiles = reactive({}), editing = ref(false), saving = ref(false);
    const plateItems = computed(() => props.stock.filter(x => x.family === "count" && !x.printing));
    const profile = computed(() => profiles[job.press_id] || presses.value.find(p => p.id === job.press_id)?.profile);
    const draft = ref({});
    watch(() => job.press_id, () => { editing.value = false; job.setup = ""; });
    function editProfile() {
      draft.value = {...(profile.value || {base:"",plates:4,item:"",rate:""})};
      editing.value = true;
    }
    async function saveProfile() {
      if (saving.value) return;
      const id = job.press_id;
      saving.value = true;
      try {
        profiles[id] = await call("save_offset_profile",{press_id:id,data:JSON.stringify(draft.value)},true);
        if (id === job.press_id) {
          version++; job.setup = ""; result.value = null; error.value = ""; busy.value = false; editing.value = false;
          toast("حُفظ تجهيز الماكينة");
        }
      } catch(e) { toast(e.message,"error"); }
      finally { saving.value = false; }
    }
    watch(presses, list => {
      if (!list.some(p => p.id === job.press_id)) job.press_id = list.length === 1 ? list[0].id : "";
    }, {immediate:true});
    watch(() => [JSON.stringify(job), props.tech, props.presses], () => {
      version++; result.value = null; error.value = ""; busy.value = false;
    }, {flush:"sync"});
    const rows = computed(() => (result.value?.rows || []).filter(r => stockText(r.name+" "+r.code).includes(stockText(props.query.trim()))));
    async function calculate() {
      if (busy.value || editing.value || saving.value) return;
      const key = ++version;
      busy.value = true; result.value = null; error.value = "";
      try {
        const data = await call("sheet_prices",{data:JSON.stringify(job)},true);
        if (key === version) result.value = data;
      } catch(e) { if (key === version) error.value = e.message; }
      finally { if (key === version) busy.value = false; }
    }
    function preview(row,anchor) {
      const spec = {...job}, tech = props.tech, pricing = result.value;
      openMontage({kind:"sheet",label:row.name,back:"العودة إلى الأسعار",target:"offer",
        input:{...spec,item_code:row.code,kind:tech,state:{pinceMm:spec.pince_mm},execution:{mode:"inside",tech,press:spec.press_id}},
        accept:({plan}) => {
          const line = draftFromMontage(plan,true);
          if (!line) return;
          const same = plan.execution?.mode === "inside" && plan.execution.press === spec.press_id &&
            plan.input.item_code === row.code && plan.stock.length === 1 && plan.stock[0].need === row.need &&
            plan.qty === +spec.qty && plan.width_mm === +spec.width_mm && plan.height_mm === +spec.height_mm &&
            plan.input.designs.length === 1 && plan.input.pieces.length * plan.input.runs === row.impressions;
          if (same) {
            state.sheet.fill.pricing = {extra:tech === "offset" ? spec.setup : "", margin:pricing.target};
          }
          if (same && row.unit != null) line.rate = row.unit;
          else toast("راجع السعر حسب المونتاج المعتمد قبل حفظ العرض.","warn");
        }},anchor);
    }
    return {profile,plateItems,draft,editing,saving,editProfile,saveProfile,presses,job,result,error,busy,rows,calculate,preview,money,num,state};
  },
  template: `
  <div class="sheet-pricing">
    <p v-if="!presses.length" class="muted">أضف ماكينة لهذه التقنية من المونتاج الذكي لتظهر هنا.</p>
    <form v-else @submit.prevent="calculate">
      <div class="price-presses" role="group" aria-label="الماكينة">
        <button v-for="p in presses" :key="p.id" class="cl-btn" type="button" :aria-pressed="job.press_id===p.id" @click="job.press_id=p.id">
          {{ p.name }} <bdi dir="ltr">{{ p.width_mm }} × {{ p.height_mm }} mm</bdi>
        </button>
      </div>
      <div class="price-spec">
        <label>العرض (مم)<input class="input" v-model.number="job.width_mm" type="number" min="0.001" step="0.001" required></label>
        <label>الارتفاع (مم)<input class="input" v-model.number="job.height_mm" type="number" min="0.001" step="0.001" required></label>
        <label>عدد القطع<input class="input" v-model.number="job.qty" type="number" min="1" max="10000" required></label>
        <label v-if="tech==='offset'">تجهيز خاص (دج)<input class="input" v-model.number="job.setup" type="number" min="0" step="0.01" :placeholder="profile?.total != null ? 'تلقائي · '+num(profile.total) : 'غير محدد'"></label>
        <button class="cl-btn primary" type="submit" :disabled="busy || editing || saving || !job.press_id">{{ busy ? 'جارٍ الحساب…' : 'مقارنة الأسعار' }}</button>
      </div>
      <div v-if="tech==='offset' && job.press_id" class="offset-profile">
        <div class="profile-total">
          <strong>تجهيز الأوفست</strong>
          <span v-if="job.setup !== ''">لهذا الطلب فقط · {{ money(job.setup) }}</span>
          <span v-else-if="profile?.total != null">ثابت {{ money(profile.base) }} · ألواح <bdi dir="ltr">{{ profile.plates }} × {{ num(profile.rate) }}</bdi> دج · الإجمالي <b>{{ money(profile.total) }}</b></span>
          <span v-else>{{ profile ? 'تقييم الألواح غير متاح' : 'حدّد تكلفة التجهيز والألواح مرة واحدة لهذه الماكينة' }}</span>
          <button type="button" class="cl-btn sm" v-if="!editing" @click="editProfile">{{ profile ? 'تعديل الإعداد' : 'إعداد التكلفة' }}</button>
        </div>
        <div v-if="editing" class="profile-form">
          <label>تجهيز ثابت (دج)<input class="input" type="number" min="0" step="0.01" v-model.number="draft.base"></label>
          <label>عدد الألواح<input class="input" type="number" min="0" max="100" v-model.number="draft.plates"></label>
          <label v-if="draft.plates">مصدر سعر اللوح<select class="input" v-model="draft.item" @change="draft.rate=''">
            <option value="">سعر ثابت</option>
            <option v-if="draft.item && !plateItems.some(x=>x.item_code===draft.item)" :value="draft.item">{{ draft.item }}</option>
            <option v-for="i in plateItems" :key="i.item_code" :value="i.item_code">{{ i.item_name }}</option>
          </select></label>
          <label v-if="draft.plates && !draft.item">سعر اللوح (دج)<input class="input" type="number" min="0" step="0.01" v-model.number="draft.rate"></label>
          <button type="button" :disabled="saving" class="cl-btn sm primary" @click="saveProfile">حفظ الإعداد</button>
          <button type="button" class="cl-link" @click="editing=false">إلغاء</button>
        </div>
        <small>تقدير لكل بند أوفست داخلي · لا تُخصم الألواح عند التسعير</small>
      </div>
      <details><summary>هوامش وجه واحد والتباعد (مم) · جانب {{ job.side_mm }} · بداية {{ job.lead_mm }} · نهاية {{ job.trail_mm }} · تباعد {{ job.gap_mm }}<template v-if="tech==='offset'"> · مسكة {{ job.pince_mm }}</template></summary>
        <div class="price-spec">
          <label v-for="(label,key) in {side_mm:'كل جانب',lead_mm:'بداية',trail_mm:'نهاية',gap_mm:'تباعد'}" :key="key">{{ label }}<input class="input" type="number" min="0" step="0.001" required v-model.number="job[key]"></label>
          <label v-if="tech==='offset'">مسكة الورق<input class="input" type="number" min="0" step="0.001" required v-model.number="job.pince_mm"></label>
        </div>
      </details>
    </form>
    <p v-if="error" class="alert error" role="alert">{{ error }}</p>
    <template v-if="result">
      <p class="muted">تقدير للطلب كاملًا قبل التشطيب · التشغيل {{ result.overhead == null ? 'غير محدد' : num(result.overhead)+'%' }} · هامش الربح {{ num(result.target) }}% · دورات الحبر {{ num(result.cycles) }}</p>
      <table v-if="rows.length" class="issue-items"><thead><tr><th>الورق</th><th>الكمية</th><th>تكلفة الورق</th><th>فرق الجرد</th><th>الحبر</th><th>مع التشغيل</th><th>البيع المقترح</th><th></th></tr></thead>
        <tbody><tr v-for="r in rows" :key="r.code">
          <td><bdi>{{ r.name }}</bdi><small>{{ num(r.per_sheet) }} قطعة في الورقة</small></td>
          <td>{{ num(r.need) }} ورقة<small v-if="r.short" class="bad">ينقص {{ num(r.short) }}</small><small v-else>قص وفائض {{ num(r.waste) }} م²</small></td>
          <td>{{ money(r.stock) }}<small v-if="r.stock">{{ r.source==='purchase' ? 'آخر شراء' : 'تقييم المخزون' }}</small></td>
          <td>{{ r.history ? money(r.loss) : '—' }}<small>{{ r.history ? num(r.history.cycles)+' دورات' : 'سجل غير كافٍ' }}</small></td>
          <td>{{ money(r.ink) }}<small>{{ num(r.impressions) }} قطعة مطبوعة</small></td>
          <td>{{ money(r.total) }}</td>
          <td><small v-if="r.missing.length">ينقص {{ r.missing.join(' و') }}</small><template v-else><strong>{{ money(r.sale) }}</strong><small>{{ money(r.unit) }} للقطعة</small></template></td>
          <td><button v-if="state.boot.can.montage && state.boot.can.order" class="cl-btn sm" :disabled="!!r.short" @click="preview(r,$event.currentTarget)">راجع المونتاج</button></td>
        </tr></tbody>
      </table>
      <p v-else>لا توجد ورقة مطابقة. راجع المقاس والهوامش والبحث.</p>
      <small>يشمل عدد الأوراق هدر القص. فرق الجرد تقدير مالي من ثلاث دورات موثوقة على الأقل، ولا يغيّر الكمية المصروفة.</small>
    </template>
  </div>`,
};

const ServicesPage = {
  emits: ["back"],
  components: { Icon, SheetPricing, get PricingCoach(){return PricingCoach;} },
  setup() {
    const { s, load } = useLoad(() => call("services_overview"));
    onMounted(load); watch(() => state.rev, load);
    const q = ref(""), chip = ref("all"), sel = ref(null), busy = ref(null);
    const stockTab = ref(false), priceMode = ref("roll"), stockQuery = ref("");
    const printing = computed(() => priceMode.value === "roll");
    const benchmarks = computed(() => (s.data?.stock_prices?.rows || []).filter(r =>
      r.printing === printing.value && [r.item_name,r.grade,r.item_code].join(" ").toLowerCase().includes(stockQuery.value.trim().toLowerCase())));
    const draftPrice = r => {
      state.sheet = {type:"order", offerMode:true, fill:{montage:{...newLine(), unit:r.uom,
        material:r.item_code, rate:r.suggested ?? "", text:r.printing ? "طباعة " + r.item_name : r.item_name,
        category:r.printing ? "طباعة رولو" : "", stock_role:r.printing ? null : "sale"}}};
    };
    const target = ref(null);
    watch(() => s.data, (d) => { if (d) target.value = d.target; }, { immediate: true });
    const priceOf = (i) => (i.price_company ?? i.price_individual);
    const under = (i) => i.margin !== null && i.margin < (s.data?.target ?? 30);
    const CHIPS = [["all", "الكل", () => true], ["under", "تحت الهدف", under], ["norecipe", "بلا وصفة", (i) => i.cost === null && !i.is_stock_item], ["noprice", "بلا سعر", (i) => priceOf(i) == null]];
    const count = (k) => (s.data?.items || []).filter(CHIPS.find((c) => c[0] === k)[2]).length;
    const items = computed(() => { const f = CHIPS.find((c) => c[0] === chip.value)[2], t = q.value.trim().toLowerCase();
      return (s.data?.items || []).filter((i) => f(i) && (!t || i.item_name.toLowerCase().includes(t))); });
    const details = useCatalogDetails(sel);
    watch(items, (rows) => {
      if (rows.some((i) => i.item_code === sel.value)) return;
      sel.value = rows[0]?.item_code || null;
      details.detailOpen.value = false;
    }, { immediate: true });
    const groups = computed(() => { const m = new Map(); for (const i of items.value) { const k = i.atelier_category || "بلا تصنيف"; if (!m.has(k)) m.set(k, []); m.get(k).push(i); }
      const order = (state.boot.lists?.categories || []).map((c) => c.name); return [...m.entries()].sort((a, b) => (order.indexOf(a[0]) + 1 || 999) - (order.indexOf(b[0]) + 1 || 999)); });
    const cur = computed(() => (s.data?.items || []).find((i) => i.item_code === sel.value) || null);
    const tone = (i) => (i.margin === null ? "na" : i.margin < 0 ? "bad" : i.margin < (s.data?.target ?? 30) ? "w" : "ok");
    const mgText = (i) => (i.margin !== null ? Math.round(i.margin) + "%" : i.is_stock_item ? "مادة" : i.cost === null ? "بلا وصفة" : "—");
    const setPrice = async (i, kind, v) => { const key = kind === "Company" ? "price_company" : "price_individual"; const val = readAmount(v) ?? "";
      if (val !== "" && (Number.isNaN(val) || val < 0)) return toast("سعر غير صحيح", "error"); if ((val === "" ? null : val) === i[key]) return;
      busy.value = i.item_code + kind; try { i[key] = await call("set_price", { item_code: i.item_code, kind, rate: val }, true);
        // new orders read prices from boot: keep it in step so the next order suggests the new price
        const b = (state.boot.items || []).find((x) => x.item_code === i.item_code); if (b) b[key] = i[key]; toast("حُفظ السعر"); await load(); }
      catch (e) { toast(e.message, "error"); } finally { busy.value = null; } };
    const setNameFr = async (i, v) => { try { i.name_fr = await call("set_item_name_fr", { item_code: i.item_code, name: v }, true); toast("حُفظ الاسم بالفرنسية"); } catch (e) { toast(e.message, "error"); } };
    const saveTarget = async () => { try { await call("set_target_margin", { value: target.value }, true); toast("حُفظ الهامش المستهدف"); await load(); } catch (e) { toast(e.message, "error"); } };
    const monthName = (ym) => new Intl.DateTimeFormat("ar", { month: "long" }).format(new Date(ym + "-01T00:00:00"));
    const maxMonth = computed(() => Math.max(1, ...(cur.value?.months || [0])));
    const onKeys = (e) => { if (!["ArrowDown", "ArrowUp"].includes(e.key) || !e.target.matches(".catalog-item")) return;
      const l = groups.value.flatMap((g) => g[1]); const k = l.findIndex((i) => i.item_code === sel.value); const n = l[k + (e.key === "ArrowDown" ? 1 : -1)]; if (n) { sel.value = n.item_code; details.focusItem(); e.preventDefault(); } };
    onMounted(() => document.addEventListener("keydown", onKeys)); onBeforeUnmount(() => document.removeEventListener("keydown", onKeys));
    return { ...details, stockTab, priceMode, printing, stockQuery, benchmarks, draftPrice, s, load, q, chip, sel, busy, target, CHIPS, count, groups, cur, tone, mgText, setPrice, setNameFr, saveTarget, monthName, maxMonth, priceOf, money, num, uom, state, go };
  },
  template: `
  <div class="page sv workspace-page operations-workspace operations-prices">
    <header class="operations-head">
      <button type="button" class="cl-btn icon ghost operations-back" aria-label="رجوع" @click="$emit('back')"><Icon name="back" :size="19"/></button>
      <h1>قائمة الأسعار</h1>
      <button v-if="s.data?.stock_prices" type="button" class="cl-btn" :aria-pressed="stockTab" @click="stockTab=!stockTab">{{ stockTab ? 'العودة للأسعار المحفوظة' : 'تسعير من المخزون' }}</button>
      <div v-if="s.data?.can_edit" class="workspace-actions btn-row">
        <button type="button" class="cl-btn" @click="state.sheet = {type: 'item'}"><Icon name="plus" :size="16"/>خدمة جديدة</button></div>
    </header>
    <div class="operations-body">
      <div v-if="s.error" class="alert error operations-error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ تحميل الأسعار…</div>
      <PricingCoach v-if="s.data && state.boot.role==='manager'" :items="s.data.items" :selected="sel" :can-edit="s.data.can_edit" @saved="load"/>
      <section v-if="stockTab && s.data?.stock_prices" class="stock-benchmarks">
        <div class="btn-row"><button v-for="(label,key) in {roll:'طباعة الرولو',digital:'رقمية',offset:'أوفست',sale:'بيع مباشر'}" :key="key" class="cl-btn" :class="{primary:priceMode===key}" :aria-pressed="priceMode===key" @click="priceMode=key">{{ label }}</button>
          <input v-model="stockQuery" type="search" class="input" aria-label="بحث في الخامات" placeholder="اسم الخامة أو رمزها"></div>
        <SheetPricing v-if="priceMode==='digital' || priceMode==='offset'" :tech="priceMode" :stock="s.data.stock_prices.rows" :presses="s.data.stock_prices.presses || []" :query="stockQuery"/>
        <template v-else>
        <p>تقدير لكل وحدة · التشغيل {{ s.data.stock_prices.overhead == null ? 'غير محدد' : num(s.data.stock_prices.overhead) + '%' }} · هامش الربح {{ num(s.data.target) }}%</p>
        <p v-if="printing" class="muted">يُستخدم فرق الجرد التاريخي عند توفر ثلاث دورات موثوقة، وإلا تُستخدم نسبة المخزون. يحلّ استهلاك المونتاج محلّ هذا التقدير عند اعتماده. التشطيب يُضاف كبند مستقل.</p>
        <table class="issue-items"><thead><tr><th>الخامة</th><th>المتاح</th><th v-if="printing">هدر إضافي</th><th>الخامة للوحدة</th><th v-if="printing">الحبر</th><th>مع التشغيل</th><th>البيع المقترح</th><th></th></tr></thead>
          <tbody><tr v-for="r in benchmarks" :key="r.item_code">
            <td><bdi>{{ r.item_name }}</bdi><small>{{ r.grade }} · {{ uom(r.uom) }}</small></td><td>{{ num(r.available) }}</td>
            <td v-if="printing">{{ num(r.waste) }}%<small>{{ r.history ? num(r.history.cycles)+" دورات" : "إعداد المخزون" }}</small></td><td>{{ money(r.stock) }}</td><td v-if="printing">{{ money(r.ink || null) }}</td><td>{{ money(r.cost) }}</td>
            <td><small v-if="r.missing.length">ينقص {{ r.missing.join(' و') }}</small><strong v-else>{{ money(r.suggested) }}</strong></td>
            <td><button v-if="state.boot.can.order" class="cl-btn sm" @click="draftPrice(r)">عرض سعر</button></td>
          </tr></tbody></table>
        <p v-if="!benchmarks.length">لا توجد خامات متاحة تطابق الاختيار.</p>
        </template>
      </section>
      <div v-else-if="s.data" class="sv-grid catalog-grid" :class="{'detail-open': detailOpen && cur}">
        <section class="mn-card sv-card catalog-list" ref="catalogList" aria-labelledby="price-list-title">
          <div class="operations-panel-head"><h2 id="price-list-title">الخدمات والمنتجات</h2><span class="muted">{{ groups.reduce((total, group) => total + group[1].length, 0) }} نتيجة</span></div>
          <div class="catalog-tools"><label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في الخدمات</span><input type="search" v-model="q" placeholder="ابحث عن خدمة"></label>
        <select class="input ns-filter" v-model="chip" aria-label="تصفية الخدمات"><option v-for="c in CHIPS" :key="c[0]" :value="c[0]">{{c[1]}} ({{count(c[0])}})</option></select>
        <label v-if="s.data.can_edit" class="sv-tgt" title="ينبّهك عندما يقل هامش الربح عن هذه النسبة">حد التنبيه<span class="stk-suf"><input class="input" inputmode="decimal" dir="ltr" v-model="target" @change="saveTarget" aria-label="الهامش المستهدف"><em>%</em></span></label></div>
          <p class="ns-note">اضغط اسم الخدمة لرؤية التفاصيل. يُحفظ السعر عند مغادرة الحقل.</p><table class="cl-table sv-table"><thead><tr><th>الخدمة</th><th class="n">سعر الأفراد</th><th class="n">سعر المؤسسات</th><th class="n">التكلفة</th><th class="n">الهامش</th><th class="n">مبيعات 3 أشهر</th></tr></thead>
          <tbody><template v-for="(g, gi) in groups" :key="g[0]"><tr v-if="gi > 0" class="stk-gap" aria-hidden="true"><td colspan="6"></td></tr>
            <tr class="sv-sec"><td colspan="6"><b>{{ g[0] }}</b><span class="m">{{ g[1].length }} {{ g[1].length === 1 ? 'خدمة' : 'خدمات' }}</span></td></tr>
            <tr v-for="i in g[1]" :key="i.item_code" class="sv-row" :class="{sel: sel === i.item_code}" @click="sel = i.item_code; showDetails()">
              <td><button type="button" class="catalog-item sv-nm" :data-item="i.item_code" @click.stop="sel = i.item_code; showDetails()">{{ i.item_name }}</button><span class="m sv-sub">{{ uom(i.stock_uom) }} · {{ i.parts.length ? 'وصفة: ' + i.parts.filter(p => !p.estimate).map(p => p.label).join(' + ') : i.is_stock_item ? 'مادة من المخزون' : 'بلا وصفة' }}</span></td>
              <td class="n" data-caption="سعر الأفراد" @click.stop><input data-amount inputmode="text" v-if="s.data.can_edit" class="input sv-price" :value="i.price_individual ?? ''" :disabled="busy === i.item_code + 'Individual'" placeholder="—" :aria-label="'سعر الأفراد ' + i.item_name" @change="setPrice(i, 'Individual', $event.target.value)"><span v-else>{{ i.price_individual != null ? money(i.price_individual) : '—' }}</span></td>
              <td class="n" data-caption="سعر المؤسسات" @click.stop><input data-amount inputmode="text" v-if="s.data.can_edit" class="input sv-price" :value="i.price_company ?? ''" :disabled="busy === i.item_code + 'Company'" placeholder="—" :aria-label="'سعر المؤسسات ' + i.item_name" @change="setPrice(i, 'Company', $event.target.value)"><span v-else>{{ i.price_company != null ? money(i.price_company) : '—' }}</span></td>
              <td class="n" data-caption="التكلفة">{{ i.cost !== null ? money(i.cost) : '—' }}</td>
              <td class="n" data-caption="الهامش"><span class="sv-mg" :class="tone(i)">{{ mgText(i) }}</span></td>
              <td class="n" data-caption="مبيعات 3 أشهر"><template v-if="i.sales">{{ i.sales.orders }} {{ i.sales.orders === 1 ? 'طلب' : 'طلبات' }} · <span class="money">{{ money(i.sales.amount) }}</span></template><span v-else class="m">—</span></td></tr>
          </template>
          <tr v-if="!groups.length"><td colspan="6" class="muted" style="text-align:center;padding:24px">{{ s.data.items.length ? 'لا خدمات تطابق.' : 'لا خدمات بعد.' }}</td></tr></tbody></table></section>
        <aside v-if="cur && detailOpen" class="mn-card sv-side catalog-detail" aria-labelledby="price-detail-title">
          <button ref="catalogBack" type="button" class="cl-btn ghost catalog-back" @click="closeDetails">العودة إلى القائمة</button>
          <div class="sv-sh"><h2 id="price-detail-title">{{ cur.item_name }}</h2><span class="m">{{ cur.atelier_category || 'بلا تصنيف' }} · يُباع بـ{{ uom(cur.stock_uom) }}</span></div>
          <label class="sv-fr"><span>الاسم بالفرنسية (للمستندات الفرنسية)</span><input class="input" dir="ltr" :readonly="!s.data.can_edit" :value="cur.name_fr" placeholder="ex. Carte de visite" @change="setNameFr(cur, $event.target.value)"></label>
          <div class="sv-facts"><div><span>سعر الأفراد</span><b>{{ cur.price_individual != null ? money(cur.price_individual) : '—' }}</b></div><div><span>سعر المؤسسات</span><b>{{ cur.price_company != null ? money(cur.price_company) : '—' }}</b></div>
            <div><span>التكلفة / {{ uom(cur.stock_uom) }}</span><b>{{ cur.cost !== null ? money(cur.cost) : '—' }}</b></div><div><span>الهامش {{ cur.price_company != null ? '(مؤسسات)' : '(أفراد)' }}</span><b class="sv-mgt" :class="tone(cur)">{{ cur.margin !== null ? Math.round(cur.margin) + '%' : '—' }}</b></div></div>
          <div class="sv-sec2"><h3>من أين تأتي التكلفة<a :href="'/atelier/settings?tab=prices&recipe=' + encodeURIComponent(cur.item_code)" @click.prevent="go('/settings?tab=prices&recipe=' + encodeURIComponent(cur.item_code))">{{ cur.parts.length ? 'تعديل الوصفة' : 'أضف وصفة' }}</a></h3>
            <template v-if="cur.parts.length"><div v-for="(p, k) in cur.parts" :key="k" class="sv-r"><span>{{ p.label }} — {{ num(+p.qty.toFixed(3)) }} {{ uom(p.uom) }} × {{ num(+p.unit.toFixed(2)) }}<em v-if="p.real"> (حقيقية)</em></span><span>{{ money(p.amount) }}</span></div>
              <div class="sv-r t"><span>التكلفة لكل {{ uom(cur.stock_uom) }}</span><span>{{ money(cur.cost) }}</span></div>
              <div v-if="cur.min_price && priceOf(cur) != null && priceOf(cur) < cur.min_price" class="sv-hint">بهامش {{ num(s.data.target) }}% لا تبع بأقل من <b>{{ money(cur.min_price) }}</b>. السعر الآن أقل بـ {{ money(cur.min_price - priceOf(cur)) }}.</div>
              <div v-else-if="cur.min_price" class="sv-ok">أدنى سعر بهامش {{ num(s.data.target) }}%: {{ money(cur.min_price) }}</div></template>
            <p v-else class="m" style="margin:0">{{ cur.is_stock_item ? 'تُباع كمادة: تكلفتها سعر شرائها.' : 'لا وصفة لهذه الخدمة، فلا نعرف تكلفتها. أضف المواد التي تستهلكها لكل وحدة.' }}</p></div>
          <div class="sv-sec2"><h3>المبيعات (آخر 6 أشهر)</h3>
            <div class="sv-spark"><div v-for="(v, k) in cur.months" :key="k" class="sv-col"><i :class="{cur: k === cur.months.length - 1}" :style="{height: Math.max(3, v / maxMonth * 100) + '%'}" :title="money(v)"></i><span>{{ monthName(s.data.months[k]) }}</span></div></div>
            <div v-if="cur.sales" class="sv-r"><span>بيع فعلًا بمتوسط (3 أشهر)</span><b>{{ money(cur.sales.avg) }}</b></div>
            <div v-if="cur.top" class="sv-r"><span>أكثر عميل</span><span>{{ cur.top.customer }} · {{ cur.top.orders }} {{ cur.top.orders === 1 ? 'طلب' : 'طلبات' }}</span></div>
            <p v-if="!cur.sales && !cur.top" class="m" style="margin:0">لم تُبع في هذه الفترة.</p></div>
          <div v-if="s.data.can_edit && cur.min_price && priceOf(cur) != null && priceOf(cur) < cur.min_price" class="btn-row sv-acts"><button v-if="cur.min_price && priceOf(cur) != null && priceOf(cur) < cur.min_price" type="button" class="cl-btn primary" @click="setPrice(cur, cur.price_company != null ? 'Company' : 'Individual', Math.ceil(cur.min_price))">استعمل {{ num(Math.ceil(cur.min_price)) }} {{ cur.price_company != null ? 'لسعر المؤسسات' : 'لسعر الأفراد' }}</button></div>
        </aside>
      </div>
    </div>
  </div>`,
};
// The UI mirrors pricing_math.unit_price for instant feedback. Server verifies list updates.
function priceFor(cost, margin, units=1) {
  if (!(cost>0 && units>0 && margin!=null && String(margin).trim() && +margin>=0 && +margin<100)) return null;
  return Math.ceil(cost*10000/((100-Number(margin))*units)-1e-8)/100;
}
const MarketPanel={
  props:["seed"],
  data:()=>({google:false,channel:"direct",picture:null,query:"",result:null,error:"",loading:false,comparison:"",quote:"",confirmed:false}),
  computed:{
    url(){return "https://www.google.com/search?q="+encodeURIComponent(this.query.trim()+(this.channel==="social"?" (site:facebook.com OR site:instagram.com OR site:tiktok.com)":""));},
    valid(){return this.query.trim().length>=3&&!/@|https?:|(?:\d[ .-]?){9}|sk-/i.test(this.query);},
    delta(){const a=readAmount(this.comparison),b=readAmount(this.quote);return a>0&&b>0&&this.confirmed?money(Math.abs(a-b))+(a>b?" فوق عرض السوق":a<b?" أقل من عرض السوق":" · السعر نفسه"):null;}
  },
  watch:{channel(){this.result=null;this.error="";},query(){this.result=null;this.error="";this.confirmed=false;}},
  async mounted(){try{this.google=(await call("market_google",{},true)).google;}catch{}},
  methods:{
    async scan(e){
      const file=e.target.files[0];e.target.value="";
      if(!file||this.loading)return;
      this.picture=null;this.error="";this.confirmed=false;this.quote="";
      if(file.size>12000000){this.error="اختر صورة أصغر من 12 ميغابايت";return;}
      if(!await ask("ستُرسل الصورة المصغّرة إلى OpenAI للقراءة برسوم محتملة. تأكّد من إخفاء الأسماء وأرقام الاتصال. متابعة؟"))return;
      this.loading=true;
      try{
        const bmp=await createImageBitmap(file),canvas=document.createElement("canvas");
        const k=Math.min(1,1200/Math.max(bmp.width,bmp.height));
        canvas.width=Math.round(bmp.width*k);canvas.height=Math.round(bmp.height*k);
        const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bmp,0,0,canvas.width,canvas.height);bmp.close();
        this.picture=await call("read_offer",{image:canvas.toDataURL("image/jpeg",.88).split(",")[1]},true);
      }catch(err){this.error=err.message;}finally{this.loading=false;}
    },
    async search(){
      if(!this.valid||this.loading||this.channel==="direct")return;
      this.loading=true;this.error="";this.result=null;
      try{this.result=await call("market_search",{query:this.query.trim(),channel:this.channel},true);}
      catch(e){this.error=e.message;}finally{this.loading=false;}
    }
  },
  template:`<details class="ns-market" name="price-tools"><summary>مقارنة أسعار السوق</summary>
    <p>اكتب المنتج والكمية والمقاس والمدينة فقط. يُرسل نص البحث عند طلبك وقد يستهلك البحث آلاف التوكنز. الرابط المباشر لا يستهلك توكنز نسق.</p>
    <div class="ns-fields">
      <label>مواصفات البحث<input class="input" :disabled="loading" v-model="query" maxlength="180" placeholder="1000 ملصق 4×5 سم مع القص، الجزائر"></label>
      <label>أين نبحث؟<select class="input" v-model="channel" :disabled="loading"><option value="direct">Google مباشر · دون توكنز</option><option value="web">الويب · OpenAI</option><option value="social">منشورات عامة · Facebook وInstagram وTikTok</option><option value="google">Google داخل نسق</option></select></label>
    </div>
    <div class="btn-row"><button type="button" class="cl-btn primary" :disabled="!valid||loading" v-if="channel!=='direct'&&(channel!=='google'||google)" @click="search">{{loading?'جارٍ البحث…':'ابحث في السوق'}}</button>
      <small v-else-if="channel==='direct'">اكتب المواصفات ثم افتح الرابط دون استدعاء الذكاء الاصطناعي.</small>
      <small v-else-if="channel==='google'">فعّل مفتاح Google في الإعدادات أو افتح البحث المباشر.</small>
      <a v-if="valid" :href="url" target="_blank" rel="noopener noreferrer">فتح البحث في Google ↗</a>
    </div>
    <p v-if="query&&!valid">راجع المواصفات واحذف أرقام الاتصال والروابط.</p>
    <p role="alert" v-if="error">{{error}}</p>
    <section v-if="result" class="ns-sources" role="status">
      <p v-if="!result.links.length">لم أجد عرضًا موثّقًا قابلًا للمقارنة. جرّب مواصفات أخرى.</p>
      <p><template v-for="p in result.parts"><a v-if="p.url" :href="p.url" target="_blank" rel="noopener noreferrer">{{p.text}}</a><template v-else>{{p.text}}</template></template></p>
      <a v-for="l in result.links" :href="l.url" target="_blank" rel="noopener noreferrer">{{l.title}} ↗</a>
      <iframe v-if="result.entry" title="اقتراحات Google" sandbox="allow-popups allow-popups-to-escape-sandbox" :srcdoc="result.entry" referrerpolicy="no-referrer"></iframe>
      <small>راجع المصدر والتاريخ قبل المقارنة. لا يغيّر البحث سعر البيع. {{result.tokens?result.tokens+' توكن':''}}</small>
    </section>
    <details><summary>مقارنة عرض عندي أو قراءة صورة</summary>
      <label>صورة العرض فقط<input type="file" accept="image/jpeg,image/png,image/webp" :disabled="loading" @change="scan"></label>
      <p v-if="picture">{{picture.product}} · العدد {{picture.quantity||'؟'}} · الوحدة {{picture.unit||'؟'}} · الإجمالي {{picture.total||'غير واضح'}} · {{picture.tokens}} توكن
      <button v-if="picture.total" class="cl-btn" type="button" @click="quote=picture.total;confirmed=false">استخدام الإجمالي بعد المراجعة</button></p>
      <div class="ns-fields"><label>سعري الإجمالي<input class="input" v-model="comparison" inputmode="decimal"></label><label>إجمالي عرض السوق<input class="input" v-model="quote" inputmode="decimal"></label></div>
      <label><input type="checkbox" v-model="confirmed"> الكمية والخامة والتشطيب والتوصيل والضريبة متطابقة</label>
      <p v-if="delta">{{delta}}</p>
    </details>
  </details>`
};

const PricingCoach={
  props:["items","cost","margin","missing","rates","materialsOnly","units","draft","selected","canEdit"],
  components:{MarketPanel,get QuoteChat(){return QuoteChat;}},
  emits:["use-calc","saved"],
  data:()=>({source:"",data:null,record:null,preview:null,bid:"",busy:false,request:0,error:"",chatOpen:false,started:false,manual:"",selection:"",ai:"",aiBusy:false}),
  computed:{
    price(){return this.items?.find(v=>v.item_code===this.selection);},
    primary(){return this.source==="manual"?readAmount(this.manual):this.preview?.unitCost;},
    service(){return this.data?.services.find(v=>v.item_code===this.selection);},
    options(){return (this.data?.saved||[]).filter(v=>!this.selection||v.service===this.selection);},
    quantity(){return this.source==="manual"?1:this.preview?.units;},
    comparison(){
      if(!this.primary||!this.quantity||this.primary<0)return [];
      return ["Individual","Company"].map((k,i)=>{
        const now=this.items?this.price?.[i?"price_company":"price_individual"]:this.rates?.[i];
        const goal=this.items?this.data?.margins[k]:this.margin[k];
        const minimum=this.preview?.tiers[k].unit??priceFor(this.primary,goal);
        const risk=now==null?"missing_price":now<=this.primary?"below_cost":now<minimum?"below_margin":"profitable";
        return {k,label:i?"مؤسسات":"أفراد",goal,now,minimum,risk,info:{missing_price:"بلا سعر",below_cost:"لا يغطي الربح",below_margin:"دون الهدف",profitable:"يغطي الهامش"}[risk]};
      });
    },
    bidCheck(){
      const sale=readAmount(this.bid),base=this.primary*this.quantity;
      if(!(sale>0&&base>0))return null;
      return {profit:sale-base,margin:((1-base/sale)*100).toFixed(2)};
    },
    watchKey(){return this.items?null:JSON.stringify([this.draft,this.missing]);}
  },
  watch:{
    selected(v){this.selection=v||"";if(this.$refs.panel?.open)this.choose();else{this.source="";this.preview=null;this.record=null;this.request++;}},
    watchKey(){this.preview=null;this.bid="";clearTimeout(this.timer);this.request++;this.busy=false;if(this.$refs.panel?.open)this.timer=setTimeout(()=>this.load(),320);},
    bid(){this.ai="";}
  },
  mounted(){
    const id=state.query.get("calculation");
    if(this.items&&id){this.source=id;this.$refs.panel.open=true;}
  },
  beforeUnmount(){clearTimeout(this.timer);this.request++;},
  methods:{
    go,money,
    async publish(c){
      const record=this.record, code=this.selection, request=this.request;
      if(!record||!code||record.data.item_code!==code||this.busy||this.preview?.materialsOnly||!this.canEdit)return;
      if(!await ask("تحديث قائمة "+c.label+" لكل الكميات؟ الحساب لـ "+record.data.qty+" قطعة. السعر الجديد "+money(c.minimum)+" لكل "+this.preview.uom+"."))return;
      if(this.request!==request||this.busy)return;
      this.busy=true;
      try{
        const fresh=await call("get_calc",{id:record.id});
        if(fresh.revision!==record.revision||request!==this.request)throw new Error("تغيّر الحساب. أعد اختياره.");
        const value=await call("set_price",{item_code:code,kind:c.k,rate:c.minimum},true);
        const item=state.boot.items?.find(v=>v.item_code===code);
        if(item)item[c.k==="Individual"?"price_individual":"price_company"]=value;
        toast("حُفظ السعر");this.$emit("saved");
      }catch(e){this.error=e.message;}finally{this.busy=false;}
    },
    async load(){
      const req=++this.request;this.error="";this.preview=null;this.ai="";this.record=null;this.busy=true;
      try{
        let draft;
        if(this.items){
          if(!this.data){const data=await call("calc_data");if(req!==this.request)return;this.data=data;if(this.selected&&!this.selection&&!this.source)this.selection=this.selected;if(this.selection&&!this.source)this.source=this.options[0]?.id||"";}
          if(!this.source||this.source==="manual")return;
          const snapshot=await call("get_calc",{id:this.source});
          if(req!==this.request)return;
          if(this.selection&&snapshot.data.item_code!==this.selection)throw new Error("تغير الحساب. أعد اختيار الخدمة.");
          this.record=snapshot;if(!this.selection && this.items.some(x=>x.item_code===snapshot.data.item_code))this.selection=snapshot.data.item_code;
          draft={...snapshot.data,margins:this.data.margins};
        }else{
          if(this.missing||!(this.cost>0))return;
          draft={...this.draft,lines:this.draft.lines.filter(l=>l.description).map(l=>({...l,rate:readAmount(l.rate)}))};
        }
        const r=await call("pricing_preview",{data:JSON.stringify(draft)},true);
        if(req!==this.request)return;
        if(r.missing)throw new Error("أكمل التكلفة · "+r.missing.join("، "));
        this.preview=r;
      }catch(e){if(req===this.request)this.error=e.message;}
      finally{if(req===this.request)this.busy=false;}
    },
    choose(){this.source=this.selection?this.options[0]?.id||"":"";this.bid="";this.manual="";this.load();},
    toggle(){this.started=true;this.chatOpen=!this.chatOpen;},
    async consult(){
      const checks=this.comparison;
      const keys=checks.map(c=>c.risk);
      if(this.bidCheck)keys.push(this.bidCheck.profit<=0?"below_cost":+this.bidCheck.margin<Math.min(...checks.map(c=>c.goal))?"below_margin":"profitable");
      if(this.preview?.materialsOnly)keys.push("materials_only");
      const snapshot=JSON.stringify([this.source,this.primary,this.bid,keys]);
      this.aiBusy=true;
      try{
        const r=await call("advise_workshop",{signals:[...new Set(keys)]},true);
        if(snapshot!==JSON.stringify([this.source,this.primary,this.bid,keys]))return;
        this.ai=({materials_only:"أضف الأجور والتشغيل أولًا.",missing_price:"حدّد الفئة التي ينقصها السعر.",below_cost:"تجنّب البيع بخسارة. راجع تكلفة الوحدة.",below_margin:"تفاوض على السعر المقترح لحماية الهامش.",profitable:"راجع الكميات والتكاليف قبل اعتماد السعر."})[r.choice];
      }catch(e){this.ai=e.message;}finally{this.aiBusy=false;}
    }
  },
  template:`<section class="ns-coach">
    <div class="ns-coach-top"><div><b>{{items?'مساعد التسعير':'مساعد التكلفة'}}</b><small>{{items?'اكتب مواصفات المنتج أو اختر حسابًا محفوظًا.':'ابدأ بوصف الطلب في الدردشة أو أدخل البنود أدناه.'}}</small></div>
      <button class="cl-btn primary" type="button" @click="toggle" :aria-expanded="chatOpen">{{chatOpen?'إخفاء المحادثة':'اسأل نسق'}}</button></div>
    <QuoteChat v-if="started" v-show="chatOpen" :pricing="preview" :desk="items?'prices':'calc'" @open="go" @use-calc="$emit('use-calc',$event)"/>
    <details :name="items?'price-tools':undefined" v-show="items||cost>0" ref="panel" @toggle.self="($event.target.open&&!preview)&&load()"><summary>{{items?'التسعير من حساب محفوظ':'قارن بعرض الزبون'}}</summary>
      <template v-if="items&&data"><div class="ns-fields">
        <label>الخدمة<select class="input" v-model="selection" @change="choose"><option value="">كل الحسابات</option><option v-for="v in items" :value="v.item_code">{{v.item_name}}</option></select></label>
        <label>مصدر التكلفة<select class="input" v-model="source" @change="bid='';manual='';load()"><option value="">اختر حسابًا</option><option v-for="v in options" :value="v.id">{{v.title}} · {{v.qty}} قطعة · {{v.at}}</option><option value="manual">أدخل تكلفة وحدة يدويًا</option></select></label>
        <label v-if="source==='manual'">تكلفة الوحدة الكاملة<input class="input" inputmode="decimal" v-model="manual"></label>
      </div><small v-if="price?.cost>0">تكلفة الوصفة المتاحة {{money(price.cost)}} للوحدة. راجع التشغيل قبل اعتماد سعر نهائي.</small><small v-if="!options.length">احفظ التكلفة من الحاسبة واختر نفس الخدمة لتظهر هنا.</small></template>
      <p v-if="busy" role="status">أراجع التكلفة…</p><p v-else-if="error" role="alert">{{error}}</p>
      <p v-else-if="!items&&!preview">أكمل الكميات وأسعار التكلفة في الحاسبة.</p>
      <template v-if="primary>0">
        <button v-if="record" class="cl-btn" type="button" @click="go('/calc?calculation='+record.id)">مراجعة بنود الحساب</button>
        <p v-if="record">{{record.title}} · إصدار {{record.revision}} · {{record.at}} · {{record.data.qty}} قطعة <span v-if="record.data.width">{{record.data.width*1000}} × {{record.data.height*1000}} مم</span> · تحقّق من مطابقة الخامة والكمية والأسعار الحالية.</p>
        <p v-if="preview?.materialsOnly" class="bad">خامات فقط. أضف التشغيل والأجور لتكتمل التكلفة.</p>
        <b>التكلفة {{money(primary*quantity)}} · {{money(primary)}} لكل {{preview?.uom||'وحدة'}}</b>
        <small v-if="preview">التعادل للوحدة {{money(preview.even)}} · دون هامش ربح</small>
        <div class="ns-fields"><div class="ns-tier" v-for="c in comparison"><span>{{c.label}} · هامش {{c.goal}}٪</span>
          <b>{{money(c.minimum)}} للوحدة</b><span v-if="preview">الإجمالي {{money(preview.tiers[c.k].total)}} · الربح {{money(preview.tiers[c.k].profit)}}</span>
          <small v-if="!items||price">المسجل {{c.now!=null?money(c.now):'—'}} · {{c.info}}</small>
          <button type="button" v-if="canEdit&&price&&record&&record.data.item_code===selection&&!preview.materialsOnly" class="cl-btn" :disabled="busy" @click="publish(c)">تحديث سعر {{c.label}}</button></div></div>
        <label>{{source==='manual'?'عرض الزبون للوحدة':'عرض الزبون للطلب كاملًا'}}<input class="input" inputmode="decimal" v-model="bid" placeholder="دج"></label>
        <p v-if="bidCheck" role="status" :class="{bad:bidCheck.profit<=0}">الربح المتوقع {{money(bidCheck.profit)}} · الهامش {{bidCheck.margin}}٪</p>
        <button type="button" class="cl-btn" :disabled="aiBusy" @click="consult">ما الأولوية؟ · استشارة OpenAI</button><p role="status">{{ai}}</p>
      </template>
    </details>
    <MarketPanel v-if="items"/>
  </section>`
};
const PricesPage = {
  props: ["embedded"], components: { PricingCoach, Icon, LoadState, DataTable, get RecipesCard() { return RecipesCard; }, get ListPicker() { return ListPicker; } },
  setup() {
    const { s, load } = useLoad(() => call("prices"));
    onMounted(load);
    const saving = reactive({}), failed = reactive({});
    const cols = [
      { k: "item_name", label: "العمل", sort: true },
      { k: "atelier_category", label: "التصنيف", sort: true },
      { k: "stock_uom", label: "الوحدة", sort: true },
      { k: "price_individual", label: t("pr_individual_prices"), type: "money", sort: true },
      { k: "price_company", label: t("pr_company_prices"), type: "money", sort: true, main: true },
    ];
    const filters = [
      ["noCompany", "pr_f_no_company", (i) => i.price_company === null || i.price_company === undefined],
      ["noIndividual", "pr_f_no_individual", (i) => i.price_individual === null || i.price_individual === undefined],
    ];
    // Saved on leaving the field; empty = no price for that type (orders show "priced later").
    async function save(row, key, kind, ev) {
      const raw = ev.target.value.trim(), old = row[key];
      const value = readAmount(raw);
      if (value !== null && (Number.isNaN(value) || value < 0)) { failed[row.item_code + key] = t("pr_err_value"); return; }
      if (value === old || (value === null && (old === null || old === undefined))) return;
      saving[row.item_code + key] = true; delete failed[row.item_code + key];
      try {
        row[key] = await call("set_price", { item_code: row.item_code, kind, rate: value === null ? "" : value }, true);
        const b = state.boot.items.find((i) => i.item_code === row.item_code); if (b) b[key] = row[key];
        toast(t("pr_saved"));
      } catch (e) { failed[row.item_code + key] = e.message; ev.target.value = old ?? ""; }
      delete saving[row.item_code + key];
    }
    watch(() => state.rev, load);
    const setCategory = async (row, ev) => {
      const v = ev.target.value; if (v === (row.atelier_category || "")) return;
      try { row.atelier_category = await call("set_item_category", { item_code: row.item_code, category: v }, true) || null;
        const b = state.boot.items.find((i) => i.item_code === row.item_code); if (b) b.atelier_category = row.atelier_category; toast("حُفظ التصنيف"); }
      catch (e) { toast(e.message, "error"); }
    };
    // target margin: used by the price hint under order lines and by the profit report
    const margin = ref(null);
    onMounted(async () => { try { margin.value = (await call("pricing_info")).target; } catch { /* manager only */ } });
    const saveMargin = async () => { try { margin.value = await call("set_target_margin", { value: margin.value }, true); toast("حُفظ هامش الربح المستهدف"); } catch (e) { toast(e.message, "error"); } };
    return { margin, saveMargin, s, load, cols, filters, save, saving, failed, t, money, uom, state, setCategory };
  },
  template: `
  <div class="page">
    <div v-if="!embedded" class="page-head"><div><h1>{{ t('nav_prices') }}</h1><div class="sub">{{ t('pr_sub') }}</div></div>
      <button v-if="s.data && s.data.can_edit" type="button" class="cl-btn primary" @click="state.sheet={type:'item'}"><Icon name="plus" :size="18"/>{{ t('pr_new_service') }}</button></div>
    <LoadState :s="s" :rows="4" @retry="load">
      <PricingCoach v-if="state.boot.role==='manager' && s.data" :items="s.data.items" :margin="margin"/>
      <p v-if="embedded" class="muted" style="margin:0 0 14px">{{ t('pr_explain') }}</p>
      <div v-if="margin !== null && s.data && s.data.can_edit" class="pr-margin"><label for="pr-mg"><b>حد التنبيه في التقارير</b><span class="muted">تُضبط هوامش الأفراد والمؤسسات من حاسبة التكلفة</span></label>
        <div class="stk-suf"><input id="pr-mg" class="input" inputmode="decimal" v-model="margin" @change="saveMargin"><em>%</em></div></div>
      <div v-else class="alert info" style="margin-bottom:var(--s4)"><Icon name="tag" :size="16"/><span>{{ t('pr_explain') }}</span></div>
      <DataTable :rows="s.data.items" :cols="cols" row-key="item_code" :search-keys="['item_name','item_code','atelier_category','stock_uom']" :filters="filters" initial-sort="item_name" :empty="t('pr_none')">
        <template #cell="{row, col}">
          <span v-if="col.k==='item_name'" class="title-cell"><span class="medium clamp2">{{ row.item_name }}</span></span>
          <ListPicker v-else-if="col.k==='atelier_category' && s.data.can_edit" class="pr-cat" :model-value="row.atelier_category || ''" :list="state.boot.lists.categories || []" list-key="categories" noun="تصنيف" title="تصنيفات الأعمال" empty-label="—" @update:model-value="(v) => setCategory(row, {target: {value: v}})"/>
          <span v-else-if="col.k==='atelier_category'" class="muted">{{ row.atelier_category || '—' }}</span>
          <span v-else-if="col.k==='stock_uom'" class="muted">{{ uom(row.stock_uom) }}</span>
          <span v-else class="price-cell">
            <input data-amount inputmode="text" v-if="s.data.can_edit" class="input num" type="text" autocomplete="off" :value="row[col.k] ?? ''"
              :placeholder="t('price_pending')" :aria-label="col.label + ' — ' + row.item_name" :class="{invalid: failed[row.item_code+col.k]}"
              @change="save(row, col.k, col.k==='price_company' ? 'Company' : 'Individual', $event)" @keydown.enter="$event.target.blur()">
            <span v-else-if="row[col.k]!==null && row[col.k]!==undefined" class="money">{{ money(row[col.k]) }}</span>
            <span v-else class="badge b-warning"><Icon name="tag" :size="13"/>{{ t('price_pending') }}</span>
            <span v-if="saving[row.item_code+col.k]" class="cap">{{ t('of_saving') }}</span>
            <span v-else-if="failed[row.item_code+col.k]" class="error-text">{{ failed[row.item_code+col.k] }}</span>
          </span>
        </template>
      </DataTable>
    </LoadState>
    <RecipesCard v-if="state.boot.can.stock !== false" style="margin-top:12px"/>
  </div>`,
};

// ------------------------------------------------------------------ new service / product
const unitGroups = () => { const g = {}; (state.boot.units || []).forEach((u) => (g[u.group] ||= []).push(u.name)); return Object.entries(g); };
const ItemSheet = {
  props: ["opts"], components: { Icon, get ListPicker() { return ListPicker; } },
  setup(props) {
    const f = reactive({ item_name: "", kind: "service", uom: state.boot.units?.[0]?.name || "قطعة", price_individual: "", price_company: "", description: "", category: "",
      ...(props.opts?.prefill || {}) });
    const saving = ref(false), error = ref(null), attempted = ref(false);
    const errs = computed(() => ({
      item_name: !f.item_name.trim() ? t("it_err_name") : null,
      price: [f.price_individual, f.price_company].some((v) => !(moneyValue(v) >= 0)) ? t("pr_err_value") : null,
    }));
    const close = () => (props.opts?.sub ? (state.subsheet = null) : (state.sheet = null));
    onMounted(() => setTimeout(() => document.getElementById("is-name")?.focus(), 50));
    async function save() {
      attempted.value = true; error.value = null;
      if (errs.value.item_name || errs.value.price) return;
      saving.value = true;
      try {
        const item = await call("create_item", { data: JSON.stringify({ ...f, price_individual: readAmount(f.price_individual), price_company: readAmount(f.price_company) }) }, true);
        state.boot.items.push(item); state.boot.items.sort((a, b) => a.item_name.localeCompare(b.item_name, "ar"));
        toast(t("it_created", item.item_name)); const sub = props.opts?.sub; close(); if (!sub) state.rev++;
      } catch (e) { error.value = e.message; }
      saving.value = false;
    }
    return { f, saving, error, attempted, errs, save, close, unitGroups, t, state };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="is-h">
    <form class="sheet form2 aligned-form dialog-surface operations-dialog service-dialog" novalidate @submit.prevent="save">
      <div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="box" :size="19"/></span><div><h2 id="is-h">{{ t('pr_new_service') }}</h2></div><button type="button" class="cl-btn icon ghost" :aria-label="t('close')" @click="close"><Icon name="x" :size="18"/></button></div>
      <div class="f2-body solo"><div class="f2-main">
      <div v-if="error" class="alert error" role="alert"><Icon name="alert" :size="16"/><span>{{ error }}</span></div>
      <div class="field"><span class="label">النوع</span><div class="pay-methods" role="group" :aria-label="t('it_kind')">
        <button type="button" :aria-pressed="f.kind==='service'" @click="f.kind='service'">{{ t('it_service') }}</button>
        <button type="button" :aria-pressed="f.kind==='product'" @click="f.kind='product'">{{ t('it_product') }}</button></div></div>
      <div class="field"><label for="is-name">الاسم</label>
        <input id="is-name" class="input" :class="{invalid: attempted && errs.item_name}" type="text" v-model="f.item_name" :placeholder="t('it_name_ph')" autocomplete="off">
        <span v-if="attempted && errs.item_name" class="error-text">{{ errs.item_name }}</span></div>
      <div class="field"><span class="label">{{ t('it_unit') }}</span>
        <ListPicker v-model="f.uom" :list="state.boot.units || []" list-key="units" noun="وحدة" title="الوحدات" with-calc/></div>
      <div class="field"><label for="is-cat">التصنيف</label>
        <ListPicker v-model="f.category" :list="state.boot.lists.categories || []" list-key="categories" noun="تصنيف" title="تصنيفات الأعمال" empty-label="بلا تصنيف"/></div>
      <div class="grid-2">
        <div class="field"><label for="is-pi">سعر الأفراد</label>
          <input data-amount inputmode="text" id="is-pi" class="input num" type="text" autocomplete="off" v-model="f.price_individual" :placeholder="t('it_price_ph')"></div>
        <div class="field"><label for="is-pc">سعر المؤسسات</label>
          <input data-amount inputmode="text" id="is-pc" class="input num" type="text" autocomplete="off" v-model="f.price_company" :placeholder="t('it_price_ph')"></div>
      </div>
      <span v-if="attempted && errs.price" class="error-text">{{ errs.price }}</span>
      <div class="field"><label for="is-desc">الوصف</label>
        <input id="is-desc" class="input" type="text" v-model="f.description" :placeholder="t('of_desc_ph')"></div>
</div></div>
<div class="sh-foot"><button type="submit" class="cl-btn primary" :disabled="saving">{{ saving ? t('of_saving') : t('it_save') }}</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
    </form>
  </div>`,
};

// ------------------------------------------------------------------ simple workshop: board, customers, money
const COLS = [["new", "جديد"], ["work", "في العمل"], ["ready", "جاهز"], ["done", "سُلّم"]];
const colOf = (o) => (o.per_delivered >= 100 || o.atelier_stage === "سُلّم" ? "done" : o.atelier_stage === "جاهز للتسليم" ? "ready" : !o.atelier_stage || o.atelier_stage === "جديد" ? "new" : "work");
const weekday = new Intl.DateTimeFormat("ar", { weekday: "long" });
const dueWord = (iso) => {
  if (!iso) return "";
  const n = daysFromToday(iso);
  if (n < 0) return `متأخر ${-n} ${-n === 1 ? "يوم" : "أيام"}`;
  if (n === 0) return "اليوم";
  if (n === 1) return "غدًا";
  return n < 7 ? weekday.format(parseDate(iso)) : date(iso);
};
const isoIn = (days) => { const d = parseDate(todayISO()); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const avatarStyle = (name) => ({ background: name ? thumbTone(name) : "#C9C3D8", color: name && !darkTone(thumbTone(name)) ? "#2B2B2B" : "#fff" });
const waLink = (phone) => { const d = phoneDigits(phone); return d ? "https://wa.me/" + (d.startsWith("0") ? "213" + d.slice(1) : d) : null; };

const Avatar = {
  props: ["name", "size"],
  setup: () => ({ avatarStyle }),
  template: `<span class="bd-av" :style="[avatarStyle(name), size ? {width: size + 'px', height: size + 'px', fontSize: Math.max(12, size * 0.4) + 'px'} : {}]" :title="name || 'بلا مسؤول'" aria-hidden="true">{{ name ? [...name][0] : '؟' }}</span>`,
};

// Customer search-or-create field used by the quick order form.
const CustomerField = {
  props: ["modelValue"], emits: ["update:modelValue"],
  setup(props, { emit }) {
    const q = ref(props.modelValue?.customer_name || ""), list = ref([]), open = ref(false), searched = ref(false);
    let timer;
    watch(q, (v) => {
      if (props.modelValue && v !== props.modelValue.customer_name) emit("update:modelValue", null);
      clearTimeout(timer);
      searched.value = false;
      if (!v.trim()) { list.value = []; return; }
      timer = setTimeout(async () => { try { list.value = await call("customers", { q: v.trim() }); searched.value = true; open.value = true; } catch { list.value = []; } }, 200);
    });
    const pick = (c) => { emit("update:modelValue", { name: c.name, customer_name: c.customer_name, customer_type: c.customer_type }); q.value = c.customer_name; open.value = false; };
    const blur = () => setTimeout(() => (open.value = false), 150);
    return { q, list, open, searched, pick, blur };
  },
  template: `
  <div class="cf">
    <input id="qo-customer" aria-required="true" class="input" v-model="q" autocomplete="off" placeholder="اكتب اسم العميل أو هاتفه…" @focus="open = true" @blur="blur" role="combobox" :aria-expanded="open && list.length > 0">
    <div v-if="open && list.length && !modelValue" class="cf-list" role="listbox">
      <button v-for="c in list" :key="c.name" type="button" role="option" @mousedown.prevent="pick(c)">{{ c.customer_name }} <span class="m" dir="ltr">{{ c.mobile_no || '' }}</span></button>
    </div>
    <div v-else-if="open && searched && !list.length && !modelValue && q.trim()" class="cf-list cf-none">لا يوجد عميل بهذا الاسم.</div>
  </div>`,
};

// What we buy from a supplier: typing filters what was bought from them before (past purchase orders and supplier
// invoices, last amount first); picking one fills the text and its last amount. × hides a suggestion for good.
const BuyField = {
  props: ["modelValue", "supplier", "autofocus", "placeholder"], emits: ["update:modelValue", "pick"],
  setup(props, { emit }) {
    const all = ref([]), open = ref(false), hi = ref(-1);
    const load = async () => { try { all.value = (await call("supplier_buys", { supplier: props.supplier })) || []; } catch { all.value = []; } };
    load();
    const norm = (t) => String(t || "").trim().toLowerCase();
    const list = computed(() => {
      const q = norm(props.modelValue), words = q.split(/\s+/).filter(Boolean);
      return all.value.filter((x) => norm(x.description) !== q && words.every((w) => norm(x.description).includes(w))).slice(0, 8);
    });
    watch(list, () => { hi.value = -1; });
    const pick = (x) => { emit("update:modelValue", x.description); emit("pick", x); open.value = false; };
    const forget = async (x) => {
      try { all.value = await call("forget_supplier_buy", { supplier: props.supplier, description: x.description }, true); toast("أُزيل من الاقتراحات"); }
      catch (e) { toast(e.message || "تعذّر الحذف", "error"); }
    };
    const key = (e) => {
      if (!open.value || !list.value.length) { if (e.key === "ArrowDown") open.value = true; return; }
      if (e.key === "ArrowDown") { e.preventDefault(); hi.value = (hi.value + 1) % list.value.length; }
      else if (e.key === "ArrowUp") { e.preventDefault(); hi.value = (hi.value - 1 + list.value.length) % list.value.length; }
      else if (e.key === "Enter" && hi.value >= 0) { e.preventDefault(); pick(list.value[hi.value]); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); open.value = false; }
    };
    const blur = () => setTimeout(() => (open.value = false), 150);
    return { list, open, hi, pick, forget, key, blur, emit, money, date };
  },
  template: `
  <div class="cf buy-field">
    <input class="input" :value="modelValue" @input="emit('update:modelValue', $event.target.value); open = true" :autofocus="autofocus" :placeholder="placeholder"
      dir="auto" autocomplete="off" role="combobox" :aria-expanded="open && list.length > 0" @focus="open = true" @click="open = true" @blur="blur" @keydown="key">
    <div v-if="open && list.length" class="cf-list buy-list" role="listbox" aria-label="اشتريناه من هذا المورد من قبل">
      <div class="buy-head">اشتريناه منه من قبل</div>
      <div v-for="(x, i) in list" :key="x.description" class="buy-row" :class="{hi: i === hi}" role="option" :aria-selected="i === hi" @mousedown.prevent="pick(x)">
        <span class="buy-main"><span class="buy-text" dir="auto" :title="x.description">{{ x.description }}</span>
          <span class="buy-meta"><span class="num">{{ money(x.amount) }}</span> · آخر مرة {{ date(x.date) }}</span></span>
        <button type="button" class="buy-x" title="إزالة من الاقتراحات" aria-label="إزالة من الاقتراحات" @mousedown.prevent.stop="forget(x)">×</button>
      </div>
    </div>
  </div>`,
};

// A material line's picker in the supplier's purchase windows: this supplier's materials first (last price), then the
// rest; «+ مادة جديدة» when nothing matches. Picking fills the line's material and its last price.
const MatPick = {
  props: ["line", "mats", "supplier"], emits: ["pick", "create"],
  setup(props, { emit }) {
    const open = ref(false), hi = ref(-1);
    const norm = (t) => String(t || "").trim().toLowerCase();
    const groups = computed(() => {
      const words = norm(props.line.q).split(/\s+/).filter(Boolean), all = props.mats || [];
      const hit = props.line.item_code ? all : all.filter((m) => words.every((w) => norm(m.item_name).includes(w)));
      return { mine: hit.filter((m) => m.last).slice(0, 6), rest: hit.filter((m) => !m.last).slice(0, 6) };
    });
    const flat = computed(() => [...groups.value.mine, ...groups.value.rest]);
    const canNew = computed(() => !props.line.item_code && norm(props.line.q) && !(props.mats || []).some((m) => norm(m.item_name) === norm(props.line.q)));
    watch(flat, () => { hi.value = -1; });
    const typed = (e) => { props.line.q = e.target.value; props.line.item_code = ""; open.value = true; };
    const pick = (m) => { emit("pick", m); open.value = false; };
    const key = (e) => {
      const n = flat.value.length;
      if (e.key === "ArrowDown" && n) { e.preventDefault(); open.value = true; hi.value = (hi.value + 1) % n; }
      else if (e.key === "ArrowUp" && n) { e.preventDefault(); hi.value = (hi.value - 1 + n) % n; }
      else if (e.key === "Enter" && open.value && hi.value >= 0) { e.preventDefault(); pick(flat.value[hi.value]); }
      else if (e.key === "Escape" && open.value) { e.preventDefault(); e.stopPropagation(); open.value = false; }
    };
    const unit = (m) => stockUnitLabel(m.pack?.name || m.uom);
    const blur = () => setTimeout(() => (open.value = false), 150);
    return { open, hi, groups, flat, canNew, typed, pick, key, unit, blur, emit, money, date };
  },
  template: `
  <div class="cf buy-field">
    <input class="input" :value="line.q" dir="auto" autocomplete="off" placeholder="اكتب اسم المادة" role="combobox" :aria-expanded="open"
      @input="typed" @focus="open = true" @click="open = true" @blur="blur" @keydown="key">
    <div v-if="open && (flat.length || canNew) && !line.item_code" class="cf-list buy-list" role="listbox" aria-label="المواد">
      <template v-if="groups.mine.length"><div class="buy-head">اشتريتها من هذا المورد</div>
        <div v-for="m in groups.mine" :key="m.item_code" class="buy-row" :class="{hi: flat.indexOf(m) === hi}" role="option" @mousedown.prevent="pick(m)">
          <span class="buy-main"><span class="buy-text" dir="auto">{{ m.item_name }}</span><span class="buy-meta">{{ money(m.last.rate) }} / {{ unit({uom: m.last.uom}) }} · {{ date(m.last.date) }}</span></span></div></template>
      <template v-if="groups.rest.length"><div class="buy-head">{{ groups.mine.length ? 'كل المواد' : 'المواد' }}</div>
        <div v-for="m in groups.rest" :key="m.item_code" class="buy-row" :class="{hi: flat.indexOf(m) === hi}" role="option" @mousedown.prevent="pick(m)">
          <span class="buy-main"><span class="buy-text" dir="auto">{{ m.item_name }}</span><span class="buy-meta">{{ supplier ? 'لم تُشترَ منه بعد · ' : '' }}وحدتها {{ unit(m) }}</span></span></div></template>
      <button v-if="canNew" type="button" class="buy-new" @mousedown.prevent="open = false; emit('create', line.q.trim())">+ مادة جديدة باسم «{{ line.q.trim() }}»</button>
    </div>
  </div>`,
};

// a material line of a purchase (supplier page and stock page): {item_code, q, n, price, create, uom_fixed?, po_detail?}
const qnum = (v) => +latinDigits(String(v ?? "")).replace(/[,٫]/, ".") || 0;
const matFind = (mats, l) => (mats || []).find((m) => m.item_code === l.item_code);
const matLinePack = (mats, l) => { const m = matFind(mats, l); return !m ? null : l.uom_fixed ? (m.pack && m.pack.name === l.uom_fixed ? m.pack : null) : m.pack; };
const matLineUnit = (mats, l) => { const m = matFind(mats, l); return l.uom_fixed || m?.pack?.name || m?.uom || ""; };
const matLastRate = (m) => { if (!m?.last) return null; const r = m.last.rate;
  if (m.pack) return m.last.uom === m.pack.name ? r : m.last.uom === m.uom ? r * m.pack.qty : null;
  return m.last.uom === m.uom ? r : null; };
const matLineTotal = (l) => qnum(l.n) * (moneyValue(l.price) || 0);
const matNewLine = (o = {}) => ({ item_code: "", q: "", n: "", price: "", create: null, ...o });
const matNewCreate = (name) => ({ name: name || "", way: "count", unit: "قطعة", width: "", length: "", busy: false });
const matCanRemove = (lines, l) => lines.length > 1 || !!(l.item_code || l.q || l.n || l.price || l.create);
const matRemoveLine = (lines, index) => lines.length > 1 ? lines.splice(index, 1) : lines.splice(index, 1, matNewLine());
// what the purchase adds to the stock, one row per material
const matStockIn = (mats, lines) => lines.filter((l) => l.item_code && qnum(l.n) > 0).map((l) => { const m = matFind(mats, l), p = matLinePack(mats, l), n = qnum(l.n);
  return { key: l.item_code + (l.po_detail || ""), name: m?.item_name || l.q, add: "+" + num(n), unit: stockUnitLabel(matLineUnit(mats, l)),
    equivalent: p ? `${num(+(n * p.qty).toFixed(2))} ${stockUnitLabel(m.uom)}` : "",
    left: l.left && n < l.left ? ` · ${+(l.left - n).toFixed(2)} تبقى منتظرة في الأمر` : "" }; });
const matPayload = (mats, lines) => JSON.stringify(lines.filter((l) => l.item_code && qnum(l.n) > 0).map((l) => ({ item_code: l.item_code, qty: qnum(l.n), rate: moneyValue(l.price),
  uom: l.uom_fixed || matLinePack(mats, l)?.name || null, po_detail: l.po_detail || null })));
const matCheck = (lines) => { const ok = lines.filter((l) => l.item_code && qnum(l.n) > 0);
  if (lines.some((l) => !l.item_code && l.q.trim())) throw new Error("اختر المادة من القائمة، أو أضفها كمادة جديدة");
  if (!ok.length) throw new Error("أضف مادة واحدة على الأقل بعددها");
  if (ok.some((l) => !(moneyValue(l.price) > 0))) throw new Error("اكتب سعر كل مادة"); };
const MatLine = {
  props: ["line", "mats", "removable", "reload", "supplier", "priceLocked", "requirePriceEntry"], emits: ["remove"], components: { MatPick },
  setup(props) {
    const m = computed(() => matFind(props.mats, props.line));
    const sourceUnit = computed(() => matLineUnit(props.mats, props.line));
    const unit = computed(() => stockUnitLabel(sourceUnit.value));
    const invalidUnit = computed(() => props.line.create?.way === "count" && isNumericStockUnit(props.line.create.unit));
    const hint = computed(() => { const x = m.value; if (!x) return ""; const p = matLinePack(props.mats, props.line), parts = [], r = matLastRate(x);
      if (r !== null) parts.push(`آخر مرة منه: ${money(r)} / ${unit.value} · ${date(x.last.date)}`);
      parts.push(`في المخزون الآن ${+((p ? x.qty / p.qty : x.qty).toFixed(2))} ${unit.value}`);
      return parts.join(" · "); });
    const pick = (x) => { const l = props.line;
      if (props.requirePriceEntry && l.item_code !== x.item_code) l.price = "";
      l.item_code = x.item_code; l.q = x.item_name; l.create = null;
      if (!props.requirePriceEntry && !l.price) { const rate = matLastRate(x); if (rate !== null) l.price = rate; }
    };
    const create = async () => { const l = props.line, c = l.create; if (!c.name.trim() || invalidUnit.value) return;
      if (c.way === "roll" && !(qnum(c.width) > 0 && qnum(c.length) > 0)) { toast("اكتب عرض اللفّة وطولها", "error"); return; }
      c.busy = true;
      try {
        const packs = c.way === "roll" ? { width: qnum(c.width), length: qnum(c.length), pack: "لفّة", pack_qty: +(qnum(c.width) * qnum(c.length)).toFixed(3) } : {};
        const code = await call("add_material", { name: c.name.trim(), uom: c.way === "count" ? (c.unit.trim() || "قطعة") : "", min_qty: 0, family: c.way, packs: JSON.stringify(packs) }, true);
        const list = await props.reload(); const x = (list || props.mats || []).find((y) => y.item_code === code);
        if (x) pick(x); toast("أُضيفت المادة إلى المخزون");
      } catch (e) { toast(e.message, "error"); } finally { if (l.create) l.create.busy = false; } };
    return { sourceUnit, unit, invalidUnit, isNumericStockUnit, hint, pick, create, money, matLineTotal, matNewCreate };
  },
  template: `
  <div class="sp-mat-body">
    <MatPick v-if="!line.uom_fixed" :line="line" :mats="mats" :supplier="supplier" @pick="pick" @create="line.create = matNewCreate($event)" />
    <div v-else class="input stk-ro sp-mat-name" dir="auto">{{ line.q }}</div>
    <div v-if="line.create" class="sp-mat-new">
      <b>مادة جديدة في المخزون</b>
      <input class="input" v-model="line.create.name" dir="auto" aria-label="اسم المادة" placeholder="اسم المادة">
      <div class="pay-methods three-options" role="group" aria-label="كيف تُحسب"><button type="button" :aria-pressed="line.create.way === 'roll'" @click="line.create.way = 'roll'">لفّة (م²)</button><button type="button" :aria-pressed="line.create.way === 'bottle'" @click="line.create.way = 'bottle'">قارورة / علبة</button><button type="button" :aria-pressed="line.create.way === 'count'" @click="line.create.way = 'count'">بالعدد</button></div>
      <div v-if="line.create.way === 'roll'" class="sp-mat-pair"><div class="stk-suf"><input class="input" inputmode="decimal" v-model="line.create.width" aria-label="عرض اللفّة"><em>العرض م</em></div><div class="stk-suf"><input class="input" inputmode="decimal" v-model="line.create.length" aria-label="طول اللفّة"><em>الطول م</em></div></div>
      <label v-else-if="line.create.way === 'count'" class="sp-mat-measure"><span>وحدة العدّ</span><input class="input" v-model="line.create.unit" placeholder="مثل قطعة أو ورقة" :aria-invalid="invalidUnit || null"></label>
      <p v-if="invalidUnit" class="bad sp-mat-notice" role="alert">اكتب اسم وحدة مثل «قطعة». تُكتب الكمية في حقلها.</p>
      <div class="btn-row"><button type="button" class="cl-btn sm primary" :disabled="line.create.busy || !line.create.name.trim() || invalidUnit" @click="create">إضافة المادة</button><button type="button" class="cl-btn sm" @click="line.create = null">إلغاء</button></div>
    </div>
    <div class="sp-mat-pair">
      <label class="sp-mat-measure"><span>الكمية{{ requirePriceEntry ? ' *' : '' }}</span><span class="sp-mat-control"><input class="input" inputmode="decimal" v-model="line.n" :aria-required="requirePriceEntry || null"><small v-if="unit" aria-hidden="true">{{ unit }}</small></span></label>
      <label class="sp-mat-measure"><span>سعر الوحدة{{ requirePriceEntry ? ' *' : '' }}</span><span class="sp-mat-control"><input data-amount inputmode="text" class="input" v-model="line.price" :readonly="priceLocked" :aria-required="requirePriceEntry || null"><small aria-hidden="true">دج</small></span></label>
    </div>
    <p v-if="isNumericStockUnit(sourceUnit)" class="warn sp-mat-notice">وحدة المادة مسجّلة بالرقم «<bdi>{{ sourceUnit }}</bdi>». راجعها من المخزون ← تعديل المادة.</p>
    <span class="sp-mat-hint"><span>المجموع <b>{{ money(matLineTotal(line)) }}</b><template v-if="line.ordered"> · طُلب {{ line.ordered }} {{ unit }}</template><template v-if="hint"> · {{ hint }}</template></span>
      <button v-if="removable" type="button" class="cl-link" @click="$emit('remove')">إزالة البند</button></span>
  </div>`,
};

// order lines measured by their unit, shared by the new-order window and the card window
const unitOfName = (n) => (state.boot.units || []).find((u) => u.name === n) || { calc: "count" };
// changing m² ↔ cm² (or m ↔ cm) keeps the same piece and the same total: sizes and the unit price are converted
const unitChanged = (l, from) => {
  const a = unitOfName(from), b = unitOfName(l.unit);
  if (a.calc !== b.calc || a.calc === "count" || (a.scale || "m") === (b.scale || "m")) return;
  const k = (a.scale || "m") === "m" ? 100 : 0.01, r6 = (v) => +(+v).toFixed(6);
  if (a.calc === "area") { if (+l.width) l.width = r6(l.width * k); if (+l.height) l.height = r6(l.height * k); }
  if (a.calc === "length" && +l.length) l.length = r6(l.length * k);
  if (l.rate !== "" && l.rate !== null && l.rate !== undefined) { l.rate = r6(l.rate / (a.calc === "area" ? k * k : k)); l.auto = false; }
  const fine = l.rate === "" || l.rate === null || l.rate === undefined || Math.abs(l.rate * 100 - Math.round(l.rate * 100)) < 1e-6;
  toast(fine ? `حُوّل المقاس والسعر إلى ${l.unit}: المجموع لم يتغير` : `سعر ${l.unit} صار ${l.rate} دج، وقد يُقرَّب عند الحفظ فيتغير المجموع قليلًا. الأدق: التسعير بوحدة أكبر.`, fine ? "ok" : "error");
};
const lineMeasure = (l) => { const c = unitOfName(l.unit).calc, q = +l.qty || 0;
  return c === "area" ? (+l.width || 0) * (+l.height || 0) * q : c === "length" ? (+l.length || 0) * q : q; };
const lineSpec = (l) => { // a small proportional drawing of the piece
  const c = unitOfName(l.unit).calc;
  if (c === "area" && +l.width > 0 && +l.height > 0) { const k = Math.min(60 / l.width, 40 / l.height); return { kind: "area", w: Math.max(6, l.width * k), h: Math.max(6, l.height * k) }; }
  if (c === "length" && +l.length > 0) return { kind: "length" };
  return { kind: "count" };
};
const newLine = () => ({ text: "", item_code: null, unit: (state.boot.units || [])[0]?.name || "قطعة", width: "", height: "", length: "", qty: 1, rate: "", auto: false, category: "", focus: false, material: "", per: 1, matOpen: false });
// stock materials for the optional «المادة» under a line, loaded once per page
const montageMm = (v, scale) => Math.round(+v * scale * 1000) / 1000;
const montageMatches = (plan, l, scale) => {
  if (!plan?.input) return false;
  const shape = plan.input.studio ? plan : plan.input;
  return (plan.kind === "roll" && scale === 1 && plan.input.studio
    ? shape.qty >= +l.qty && +l.qty === +(l.approvedPieces ?? shape.qty) : shape.qty === +l.qty) && (plan.input.studio && plan.kind !== "roll"
    ? !scale : !!scale && shape.width_mm === montageMm(l.width, scale) && shape.height_mm === montageMm(l.height, scale));
};
const montageSummary = (p) => {
  const feed = p.kind === "roll" && p.length_mm > 0
    ? [`سحب ${num(p.input.sheet_width / 10)} × ${num(p.length_mm / 10)} سم`] : [];
  return p.execution?.mode === "outside"
  ? ["طباعة عند مورد", ...feed, p.execution.source === "supplier" ? "بخامة المورد" : "بخامة المطبعة",
    p.supplier_fee == null ? "" : money(p.supplier_fee), ...p.stock.map((r) => `${r.item_name} · ${num(r.need)} ${uom(r.uom)}`)]
    .filter(Boolean).join(" · ")
  : p.stock
  ? [...feed, ...p.stock.map((r) => `${r.item_name} · ${num(r.need)} ${uom(r.uom)}`)].join(" · ")
  : `${p.item_name} · ${num(p.length_mm / 1000)} م سحب · ${num(p.consumed_m2)} م²`;
};
function draftFromMontage(plan, offerMode) {
  if (!state.boot.can.order) return;
  if (state.sheet) { toast("أغلق النافذة الحالية قبل فتح مستند من المونتاج.", "error"); return; }
  const unit = state.boot.units.find((u) => u.calc === (plan.kind === "roll" ? "area" : "count") &&
    !["ساعة", "خدمة"].includes(u.name));
  if (!unit) { toast("أضف وحدة بيع مناسبة من الإعدادات.", "error"); return; }
  const scale = unit.scale === "cm" ? 10 : 1000;
  state.sheet = { type: "order", offerMode, fill: { montage: {
    ...newLine(), text: plan.input.state?.stickers?.[0]?.name || (plan.kind === "booklet" ? "طباعة كتيّب" : "طباعة " + plan.item_name),
    unit: unit.name, width: plan.width_mm / scale, height: plan.height_mm / scale,
    qty: plan.qty, material: plan.input.item_code, montage: plan, matOpen: !!plan.input.item_code,
  } } };
  return state.sheet.fill.montage;
}
// Match stock names, item codes and groups consistently in both views.
const stockText = value => String(value ?? "").replace(/œ/gi, "oe").normalize("NFD").replace(/[\u0300-\u036f\u064b-\u065fـ]/g, "")
  .toLowerCase().replace(/ة/g, "ه").replace(/ى/g, "ي");
const stockFilter = query => {
  const words = stockText(query).trim().split(/\s+/);
  return item => {
    const text = stockText([item.item_name, item.item_code, item.group].join(" "));
    return words.every(word => text.includes(word));
  };
};
const matState = reactive({ list: null, loading: false, error: "" });
const loadMats = async () => {
  if (matState.list || matState.loading) return;
  matState.loading = true; matState.error = "";
  try { matState.list = (await call("stock")).items || []; }
  catch (e) { matState.error = e.message || "تعذّر تحميل المخزون."; }
  finally { matState.loading = false; }
};
const activeMontage = (line) => {
  const p = line.montage, unit = unitOfName(line.unit), scale = unit.scale === "cm" ? 0.01 : 1;
  if (!p || unit.calc !== "area" || p.item_code !== line.material || p.pieces !== +line.qty) return null;
  const w = +line.width * scale, h = +line.height * scale;
  const matches = (a, b) => Math.abs(p.piece_width - a) < 1e-8 && Math.abs(p.piece_height - b) < 1e-8;
  return matches(w, h) || (p.options.rotate && matches(h, w)) ? p : null;
};
const RollLayout = {
  props: ["plan"],
  setup(props) {
    const diagram = computed(() => {
      const p = props.plan, max = 16, cells = [], edge = p.options.edge / 100, lead = p.options.lead / 100, gap = p.options.gap / 100;
      const shown = Math.min(p.rows, Math.max(1, Math.floor(max / Math.min(p.per, max)))), columns = Math.min(p.per, max);
      for (let r = 0; r < shown; r++) {
        for (let c = 0; c < Math.min(columns, p.pieces - r * p.per); c++) {
          cells.push({ top: 100 * (edge + c * (p.across + gap)) / p.roll_width, left: lead + r * (p.along + gap) });
        }
      }
      const length = shown < p.rows ? lead + shown * (p.along + gap) : p.length;
      return { cells, length, truncated: cells.length < p.pieces, shape: Math.max(1.2, Math.min(5, length / p.roll_width)) };
    });
    return { diagram, num, money };
  },
  template: `<div class="montage-plan">
    <div class="montage-details"><b>{{ plan.item_name }}</b><span>عرض اللفّة {{ num(plan.roll_width) }} م · القابل للطباعة {{ num(plan.printable_width ?? (plan.roll_width - plan.options.edge / 50)) }} م</span></div>
    <div class="montage-details"><span>{{ num(plan.across) }} م على عرض اللفّة · {{ num(plan.along) }} م في اتجاه السحب</span><span>{{ num(plan.per) }} في الصف</span></div>
    <div class="inline-montage-body"><div>
      <div class="montage-drawing" role="img" :aria-label="'رسم المونتاج، ' + plan.rows + ' صفوف، ' + plan.per + ' قطع في الصف الكامل'" :style="{aspectRatio: diagram.shape}">
        <div v-for="(cell, i) in diagram.cells" :key="i" class="inline-montage-piece" :style="{ top: cell.top + '%', left: (100 * cell.left / diagram.length) + '%', width: (100 * plan.along / diagram.length) + '%', height: (100 * plan.across / plan.roll_width) + '%' }"></div>
      </div><span v-if="diagram.truncated" class="muted">جزء من المونتاج · {{ num(plan.rows) }} صفوف إجمالًا</span>
    </div><dl class="inline-montage-metrics"><div><dt>الطول المسحوب</dt><dd>{{ num(plan.length) }} م</dd></div><div><dt>الخامة المسحوبة</dt><dd>{{ num(plan.draw) }} م²</dd></div><div><dt>المساحة المطبوعة</dt><dd>{{ num(plan.printed) }} م²</dd></div><div><dt>الهدر المتوقع</dt><dd>{{ num(plan.waste) }} م²</dd></div><div v-if="plan.cost != null" class="montage-cost"><dt>تكلفة الخامة</dt><dd>{{ money(plan.cost) }}</dd></div></dl></div>
  </div>`,
};
const RollMontage = {
  props: ["line", "readonly", "grades"], emits: ["apply", "clear"], components: { RollLayout },
  setup(props, { emit }) {
    const open = ref(false), busy = ref(false), error = ref(""), result = ref(null);
    const plan = computed(() => activeMontage(props.line));
    const options = reactive({ edge: 2, gap: 0, lead: 3, tail: 0, rotate: true, ...plan.value?.options });
    const job = computed(() => ({ material: grade.value ? "" : props.line.material, grade: grade.value, service: props.line.item_code,
      unit: props.line.unit, width: +props.line.width, height: +props.line.height, pieces: +props.line.qty, options: JSON.stringify(options) }));
    const grade = ref("");
    const key = computed(() => JSON.stringify(job.value));
    const valid = computed(() => !!((job.value.material || job.value.grade || job.value.service) && job.value.width > 0 && job.value.height > 0 && Number.isInteger(job.value.pieces) && job.value.pieces > 0));
    watch(key, () => { result.value = null; error.value = ""; });
    const calculate = async () => {
      if (busy.value || !valid.value) return;
      open.value = true;
      result.value = null;
      error.value = "";
      busy.value = true;
      const stamp = key.value;
      try { const data = await call("suggest_roll_montage", job.value); if (key.value === stamp) result.value = data; }
      catch (e) { if (key.value === stamp) error.value = e.message; }
      finally { busy.value = false; }
    };
    const apply = (p) => {
      const { cost, available, continuous, can_fit, ...geometry } = p;
      emit("apply", geometry); grade.value = ""; result.value = null; open.value = false;
    };
    const savingText = computed(() => {
      const [first, second] = result.value?.choices || [];
      if (!second) return "";
      const usingCost = result.value.basis === "cost", saving = usingCost ? cents(second.cost - first.cost) : +(second.draw - first.draw).toFixed(3);
      return saving > 0 ? `يوفّر ${usingCost ? money(saving) : num(saving) + " م²"} من الخامة مقارنةً بالبديل.` : "";
    });
    return { calculate, apply, open, valid, busy, error, result, plan, options, num, savingText, grade };
  },
  template: `<section v-if="!readonly || plan" class="montage-box" aria-label="مونتاج اللفّة">
    <template v-if="plan"><div class="montage-details"><b>المونتاج المختار</b><button v-if="!readonly" type="button" class="cl-link" @click="$emit('clear')">إزالة المونتاج</button></div><RollLayout :plan="plan"/></template>
    <template v-if="!readonly">
      <span v-if="line.montage && !plan" class="muted">تغيّر قياس البند أو مادته. أعد حساب المونتاج.</span>
      <div class="montage-actions quote-montage-actions"><label v-if="grades?.length" class="lb-c"><span>خامة المونتاج</span>
        <select class="input lb-in" v-model="grade"><option value="">{{ line.material ? 'خامة اللفّة المختارة' : line.item_code ? 'حسب وصفة الخدمة' : 'اختر نوع الخامة' }}</option><option v-for="g in grades" :key="g" :value="g">{{ g }}</option></select></label>
        <button type="button" class="cl-btn sm" :disabled="!valid || busy" @click="calculate">{{ busy ? 'جارٍ الحساب…' : 'اقترح المونتاج' }}</button></div>
      <details v-if="open"><summary>هوامش الطباعة والقص · {{ num(options.edge) }} سم لكل جانب · {{ num(options.lead) }} سم في البداية</summary><div class="montage-options">
        <label>حافة كل جانب (سم)<input class="input" type="number" min="0" max="1000" step="any" v-model.number="options.edge"></label>
        <label>الفاصل بين القطع (سم)<input class="input" type="number" min="0" max="1000" step="any" v-model.number="options.gap"></label>
        <label>البياض قبل الطباعة (سم)<input class="input" type="number" min="0" max="1000" step="any" v-model.number="options.lead"></label>
        <label>البياض بعد الطباعة (سم)<input class="input" type="number" min="0" max="1000" step="any" v-model.number="options.tail"></label>
        <label class="montage-rotate"><input type="checkbox" :checked="!options.rotate" @change="options.rotate = !$event.target.checked">تثبيت اتجاه القطعة</label>
      </div></details>
      <p v-if="error" class="alert error" role="alert">{{ error }}</p>
      <template v-if="result">
        <p v-if="!result.choices.length" class="alert warn">{{ result.has_fit ? 'الرصيد المتاح لا يكفي لطول المونتاج. تحقّق من اللفّة أو كمية الطلب.' : options.rotate ? 'بعد حساب الاتجاهين والهوامش، القياسات تتجاوز أبعاد اللفّات المقارَنة.' : 'المقاس يتجاوز أبعاد اللفّات في الاتجاه المثبّت. أزل التثبيت ليجرّب رقمي الاتجاهين.' }}</p>
        <div v-for="(p, i) in result.choices" :key="p.item_code" class="montage-choice">
          <div class="montage-details"><b>{{ i === 0 ? (result.basis === 'cost' ? 'أقل تكلفة خامة' : 'أقل مساحة خامة') : 'بديل متاح' }}</b><span>طول متاح تقديريًا {{ num(p.continuous) }} م</span></div>
          <RollLayout :plan="p"/><div class="montage-details"><span v-if="i === 0 && savingText">{{ savingText }}</span><button type="button" class="cl-btn sm" :class="{primary: i === 0}" @click="apply(p)">اعتمد هذا المونتاج</button></div>
        </div>
        <p v-if="!result.group" class="muted">للمقارنة بين عروض الخامة نفسها، أعطِ لفّاتها الاسم نفسه في «خامة المونتاج» بالمخزون.</p>
      </template>
    </template>
  </section>`,
};
// Side panel: a new order (one short form) or an existing order card.
const BoardPanel = {
  props: ["mode", "order", "preset", "columns", "statuses", "labels", "edit", "fill", "offerMode", "offerName"], emits: ["close", "saved", "move"], components: { get QuoteChat(){return QuoteChat;}, Icon, Avatar, CustomerField, RollMontage, get ListPicker() { return ListPicker; } },
  setup(props, { emit }) {
    const f = reactive({ from_archive: null, customer: props.preset || null, phone: "", type: "", subject: "", lines: [newLine()], advance: "", due: "", assignee: "", tags: [], column: null, mode: "", description: "", checklist: [], cover_color: "", coverIdx: -1 });
    // opened from any page: the board settings come with it, or are fetched once
    const cfg = ref(null);
    onMounted(async () => { if (props.mode === "new" && !props.columns) { try { cfg.value = (await call("board2")).config; } catch { /* columns stay empty */ } } });
    const boardCols = computed(() => tagCfg.value?.columns || props.columns || cfg.value?.columns || []);
    // statuses and labels can be added / renamed / recoloured here by the manager; the board reloads after
    const tagCfg = ref(null), tagEdit = ref(null), tagMode = reactive({ statuses: false, labels: false }), tagBusy = ref(false);
    const canTag = computed(() => state.boot.role === "manager");
    const boardStatuses = computed(() => tagCfg.value?.statuses || props.statuses || cfg.value?.statuses || []);
    const editTag = (kind, x) => (tagEdit.value = { kind, id: x?.id || null, name: x?.name || "", color: x?.color || BOARD_COLORS[((kind === "labels" ? boardLabels.value : boardStatuses.value).length + 1) % BOARD_COLORS.length] });
    const saveTag = async () => { const e = tagEdit.value; tagBusy.value = true;
      try { tagCfg.value = await call("save_board_tag", { kind: e.kind, id: e.id, name: e.name, color: e.color }, true);
        if (!e.id) { const n = tagCfg.value[e.kind].find((x) => x.name === e.name.trim()); if (n) (e.kind === "labels" ? f.labels : f.status).push(n.id); }
        tagEdit.value = null; state.rev++; } catch (err) { toast(err.message, "error"); } finally { tagBusy.value = false; } };
    const delTag = async () => { const e = tagEdit.value; if (!(await ask(`حذف «${e.name}»؟ يختفي من كل الطلبات.`))) return; tagBusy.value = true;
      try { tagCfg.value = await call("delete_board_tag", { kind: e.kind, id: e.id }, true); const l = e.kind === "labels" ? f.labels : f.status; const i = l.indexOf(e.id); if (i >= 0) l.splice(i, 1);
        tagEdit.value = null; state.rev++; } catch (err) { toast(err.message, "error"); } finally { tagBusy.value = false; } };
    const boardLabels = computed(() => tagCfg.value?.labels || props.labels || cfg.value?.labels || []);
    const colAd = columnAdapter((c) => (tagCfg.value = c));
    const colOff = (x) => x.deliver && ed.value && x.id !== ed.value.column && (!state.boot.can.deliver || ed.value.price_pending);
    const startColumns = computed(() => boardCols.value.filter((c) => !c.deliver));
    const miss = reactive({ column: false, status: false });
    const colName = computed(() => startColumns.value.find((c) => c.id === f.column)?.name || "");
    f.status = []; f.labels = [];
    const flip = (list, id) => { const i = list.indexOf(id); if (i >= 0) list.splice(i, 1); else list.push(id); };
    const pickCust = ref(!props.preset);
    // the last customers worked with, one click away in a new order
    const recent = ref([]);
    onMounted(async () => { if (props.edit || props.preset) return; try { recent.value = (await call("customers", {})).slice(0, 4); } catch { /* optional */ } });
    watch(() => f.customer, (c) => { if (c) pickCust.value = false; });
    const dueChips = computed(() => (state.boot?.lists?.due || []).map((c) => [c.label, c.days]));
    const saving = ref(false), error = ref(null), newName = ref(""), credit = ref(null);
    const isOffer = ref(!!(props.offerMode || props.offerName)), offer = ref(null), offerLoading = ref(!!props.offerName);
    const offerPreview = ref(false), quoteCost = ref(null), costBusy = ref(false), costError = ref("");
    const extra = ref(""), margin = ref(""), marginEdited = ref(false), grades = ref([]);
    const quoteLink = computed(() => offer.value ? "/api/method/atelier.api.view_sales_offer?name=" + encodeURIComponent(offer.value.name) : "");
    const canChangeOffer = computed(() => !offerLoading.value && (!props.offerName || !!offer.value?.editable) && (!offer.value || offer.value.editable));
    const canQuoteCost = computed(() => state.boot.role === "manager" && state.boot.can.finance);
    const quoteClosed = () => { if (!saving.value) emit("close"); };
    onMounted(async () => {
      if (!props.offerName) return;
      try { loadOffer(await call("get_sales_offer", { name: props.offerName })); }
      catch (e) { error.value = e.message; }
      finally { offerLoading.value = false; }
    });
    if (props.mode === "new" && !props.edit) onMounted(async () => {
      try { grades.value = await call("roll_grades"); } catch { /* manual selection remains available */ }
    });
    // a new order is a draft kept in this browser until it is saved: a misclick, a closed tab or a power cut lose nothing
    const DRAFT = "atelier.orderDraft", DRAFT_VERSION = 2, draftNote = ref(""), otherDraft = ref(null);
    const draftKeys = ["customer", "phone", "type", "subject", "lines", "advance", "due", "assignee", "tags", "column", "mode", "description", "checklist", "cover_color", "status", "labels"];
    const hasContent = () => !!(f.customer || newName.value || f.subject.trim() || f.description.trim() || f.checklist.length || f.lines.some((l) => l.text.trim()));
    const draftPick = (o) => Object.fromEntries(draftKeys.map((k) => [k, o[k]]));
    const applyDraft = (d) => {
      Object.assign(f, JSON.parse(JSON.stringify(d.f)));
      // Older drafts may contain the payment method or customer type automatically chosen by the form.
      if (d.version !== DRAFT_VERSION) { f.type = ""; f.mode = ""; }
      if (d.newName) newName.value = d.newName; if (d.f.customer) pickCust.value = false;
      nextTick(() => { const el = document.getElementById("qo-customer"); if (el && !f.customer && d.newName) el.value = d.newName; }); draftNote.value = "استُعيدت مسودة لم تُحفظ"; };
    const dropDraft = () => store.del(DRAFT);
    // the customer's type (it picks the price list) and phone come from the server, whatever page opened the form
    watch(() => f.customer, async (c) => {
      credit.value = null;
      if (!c) return;
      try {
        const details = await call("customer_credit", { name: c.name });
        if (f.customer !== c) return;
        credit.value = details;
        if (details.customer_type && c.customer_type !== details.customer_type) {
          f.customer = { ...c, customer_type: details.customer_type, mobile_no: c.mobile_no || details.mobile_no };
        }
      } catch { /* optional */ }
    }, { immediate: true });
    const toggle = (l, v) => { const i = l.indexOf(v); if (i >= 0) l.splice(i, 1); else l.push(v); };
    const onCustomerInput = () => { newName.value = document.getElementById("qo-customer")?.value?.trim() || ""; };
    // a line is a known service (its price follows the customer's type) or free text
    const customerType = computed(() => f.customer?.customer_type || f.type);
    const priceOf = (it) => { if (!validCustomerType(customerType.value)) return ""; const v = customerType.value === "Company" ? it.price_company : it.price_individual; return v === null || v === undefined ? "" : v; };
    // free text; the price list only suggests (unit, price for this customer type, category)
    const lineInput = (l) => {
      l.focus = true;
      if (l.item_code && (state.boot.items || []).find((x) => x.item_code === l.item_code)?.item_name !== l.text.trim()) {
        l.item_code = null; if (l.auto) { l.rate = ""; l.auto = false; }
      }
    };
    const sugg = (l) => { const n = l.text.trim(); if (!n || l.item_code) return [];
      return (state.boot.items || []).filter((it) => it.item_code !== "SRV-GENERAL" && it.item_name.includes(n)).slice(0, 6); };
    const pick = (l, it) => {
      l.text = it.item_name; l.item_code = it.item_code; l.focus = false;
      if ((state.boot.units || []).some((u) => u.name === it.stock_uom)) l.unit = it.stock_uom;
      l.category = it.atelier_category || l.category;
      l.rate = priceOf(it); l.auto = l.rate !== "";
    };
    const blurLine = (l) => setTimeout(() => (l.focus = false), 150);
    const unitOf = (l) => (state.boot.units || []).find((u) => u.name === l.unit) || { calc: "count" };
    const calcOf = (l) => l.stock_role ? "count" : unitOf(l).calc;
    const sym = (l) => (unitOf(l).scale === "cm" ? "سم" : "م");
    // optional «المادة» under a line: rolls for m² lines, paper and pieces for counted lines
    const needsPrintStock = (l) => !l.material && !l.montage &&
      /^(طباعة|طباعة رقمية|طباعة أوفست|طباعة رولو|رقمية|أوفست|رولو)$/.test(l.category || "") &&
      !state.boot.items?.find(i => i.item_code === l.item_code)?.has_recipe;
    const pieceRoll = l => calcOf(l) === "count" && !l.stock_role && (l.production === "roll" || l.montage?.kind === "roll" || (!l.production && +l.length > 0 && +l.width > 0 && !!l.material));
    const changeProduction = (l, mode) => {
      Object.assign(l,{production:mode,material:"",montage:null,width:"",height:"",length:"",per:1,matOpen:mode==="roll"});
      if(mode==="roll") loadMats();
    };
    const matKind = (l) => pieceRoll(l) ? "roll" : l.stock_role ? null : (calcOf(l) === "area" ? "roll" : calcOf(l) === "count" && !/خدمة|ساعة/.test(l.unit) ? "sheet" : null);
    const isRollMat = (i) => i.family === "roll" || (!i.family && /م²|m²/.test(i.uom || ""));
    const matChoices = (l) => (matState.list || []).filter((i) => (matKind(l) === "roll" ? isRollMat(i) : !isRollMat(i) && i.family !== "bottle" && !/لتر|Litre|قارورة/.test(i.uom || "")));
    const openMat = (l) => { l.matOpen = true; loadMats(); };
    const montageScale = (l) => pieceRoll(l) ? 1 : calcOf(l) === "area" ? (unitOf(l).scale === "cm" ? 10 : 1000) : 0;
    const validMontage = (l) => (l.montage?.input?.item_code || "") === (l.material || "") && montageMatches(l.montage, l, montageScale(l));
    const startMontage = (l, i, anchor, readOnly = false) => {
      const scale = montageScale(l);
      openMontage({
        label: `${isOffer.value ? "عرض سعر" : "طلب"} · بند ${i + 1} · ${l.text.trim()}`,
        kind: matKind(l), target: isOffer.value ? "offer" : "order", readOnly,
        back: isOffer.value ? "العودة إلى عرض السعر" : "العودة إلى الطلب",
        input: { ...l.montage?.input, item_code: l.material, width_mm: pieceRoll(l) && !l.montage ? 0 : montageMm(l.width, scale),
          height_mm: montageMm(l.height, scale), qty: +l.qty },
        accept: readOnly ? null : ({ plan, purchase }) => {
          if (scale) {
            l.width = (plan.width_mm ?? plan.input.width_mm) / scale;
            l.height = (plan.height_mm ?? plan.input.height_mm) / scale;
          }
          if (!pieceRoll(l)) l.qty = plan.qty ?? plan.input.qty;
          else { l.length = ""; l.production = "roll"; l.approvedPieces = +l.qty; }
          l.material = plan.input.item_code; l.montage = { ...plan, purchase }; l.matOpen = !!l.material;
          loadMats();
        },
      }, anchor);
    };
    const materialOf = (l) => (matState.list || []).find((i) => i.item_code === l.material);
    const matInfo = (l) => { const m = materialOf(l); if (!m) return null;
      const waste = (m.cfg?.waste || 0) / 100, k = matKind(l);
      const area = (+l.width || 0) * (+l.height || 0) * (+l.qty || 0) * (unitOf(l).scale === "cm" ? 0.0001 : 1);
      const montage = validMontage(l) ? l.montage : null;
      const primary = montage?.stock?.[0];
      const need = pieceRoll(l) && !montage ? +((+l.length || 0) * (m.cfg?.width || 0)).toFixed(3) : primary ? primary.need : montage ? montage.consumed_m2 : k === "roll" ? +(area * (1 + waste)).toFixed(3) : Math.ceil(+(((+l.qty || 0) / (paper(m) ? Math.max(1, +l.per || 1) : 1)) * (1 + waste)).toFixed(6));
      const unitCost = montage ? montage.purchase?.rate || 0 : m.qty > 0 ? m.value / m.qty : 0;
      const prices = montage?.prices;
      const cost = primary ? (prices?.length && prices.every((p) => p.cost !== null)
        ? prices.reduce((sum, p) => sum + p.cost, 0) : null) : need * unitCost;
      const has = available(m);
      const ok = primary ? montage.stock.every(r => available(matState.list.find(item => item.item_code === r.item_code) || {qty:0}) >= r.need) : need <= has;
      return { need, has, ok, short: +(need - has).toFixed(3), unit: uom(m.uom), cost, waste: m.cfg?.waste || 0 };
    };
    const measure = (l) => { const c = calcOf(l), q = +l.qty || 0;
      return c === "area" ? (+l.width || 0) * (+l.height || 0) * q : c === "length" ? (+l.length || 0) * q : q; };
    const lineData = (l) => {
      const plan = activeMontage(l);
      return { text: l.text.trim(), ...(l.stock_role && {stock_role:l.stock_role}), item_code: l.item_code, qty: +l.qty, rate: readAmount(l.rate),
        unit: l.unit, width: +l.width || 0, height: +l.height || 0, length: pieceRoll(l) || calcOf(l) === "length" ? +l.length || 0 : 0, pieces: +l.qty,
        category: l.category || null, material: l.material || null, per: +l.per || 1,
        ...(l.row && { row: l.row }),
        montage: validMontage(l) ? l.montage.input : plan ? { ...plan.options, roll_width: plan.roll_width } : null };
    };
    const nf = (v) => new Intl.NumberFormat("ar-DZ", { maximumFractionDigits: 2 }).format(v);
    const lineTotal = (l) => { const rate = readAmount(l.rate); return rate !== null && rate >= 0 && measure(l) > 0 ? measure(l) * rate : null; };
    const lineCalc = (l) => { const c = calcOf(l), m = measure(l); if (!(m > 0)) return "";
      const head = c === "area" ? `${nf(+l.width)}×${nf(+l.height)} ${sym(l)} × ${nf(+l.qty)} قطعة = ${nf(m)} ${l.unit}` : c === "length" ? `${nf(+l.length)} ${sym(l)} × ${nf(+l.qty)} قطعة = ${nf(m)} ${l.unit}` : `${nf(m)} ${l.unit}`;
      return lineTotal(l) === null ? head + " · السعر لاحقًا" : `${head} × ${fig(moneyValue(l.rate))} دج`; };
    const addToList = (l) => { const key = customerType.value === "Company" ? "price_company" : "price_individual";
      state.subsheet = { type: "item", sub: 1, prefill: { item_name: l.text.trim(), uom: l.unit, category: l.category, [key]: l.rate } }; };
    watch(customerType, () => f.lines.forEach((l) => { if (l.auto) { const it = state.boot.items.find((x) => x.item_code === l.item_code); if (it) { l.rate = priceOf(it); l.auto = l.rate !== ""; } } }));
    const addLine = () => {
      f.lines.push(newLine());
      nextTick(() => document.querySelector(".od-lines .lb:last-child .lb-desc")?.focus());
    };
    const finishes = (i) => {
      let end = i + 1;
      if (!f.lines[i].stock_role) while (f.lines[end]?.stock_role === "finish") end++;
      return end;
    };
    const dropLine = async (i) => {
      const count = finishes(i) - i;
      if (count > 1 && !await ask("حذف البند والتشطيبات التابعة له؟")) return;
      f.lines.splice(i, count); if (!f.lines.length) addLine();
    };
    watch(() => f.lines.some(l => l.stock_role), has => { if (has) loadMats(); }, {immediate:true});
    const stockPick = ref(null), query = ref(""), inStock = ref(false);
    let stockAnchor;
    const closeStock = () => {
      stockPick.value = null;
      nextTick(() => stockAnchor?.focus());
    };
    const openStock = async (parent = null) => {
      stockAnchor = document.activeElement;
      query.value = ""; inStock.value = false; stockPick.value = {parent};
      if (!matState.loading) matState.list = null;
      loadMats(); await nextTick(); document.getElementById("stock-find")?.focus();
    };
    const matches = computed(() => {
      const match = stockFilter(query.value);
      return (matState.list || []).filter(m => match(m) && (!inStock.value || available(m) > 0));
    });
    const moveStock = (event, offset) => {
      const buttons = [...event.currentTarget.querySelectorAll(".stock-hits button")];
      if (!buttons.length) return;
      const i = buttons.indexOf(event.target);
      if (i < 0 && event.target.id !== "stock-find") return;
      event.preventDefault();
      if (i === 0 && offset < 0) document.getElementById("stock-find").focus();
      else buttons[i < 0 && offset < 0 ? buttons.length - 1 : Math.min(i + offset, buttons.length - 1)].focus();
    };
    const available = m => m.available ?? (m.qty - (m.reserved || 0));
    const stockLeft = m => +(available(m) - f.lines.reduce((n,l) => {
      if (l.stock_role && l.material === m.item_code) return n + (+l.qty || 0);
      if (validMontage(l)) return n + (l.montage.stock || []).filter(r => r.item_code === m.item_code).reduce((a,r)=>a+r.need,0);
      return n + (l.material === m.item_code ? matInfo(l)?.need || 0 : 0);
    },0)).toFixed(3);
    const chooseStock = m => {
      const parent = stockPick.value?.parent, i = f.lines.indexOf(parent);
      if (parent && i < 0) { stockPick.value = null; return; }
      const service = (state.boot.items || []).find(it => it.item_code === m.item_code);
      const line = {...newLine(), stock_role:parent ? "finish" : "sale", text:m.item_name,
        material:m.item_code, unit:m.uom, rate:service ? priceOf(service) : ""};
      if (parent) f.lines.splice(finishes(i),0,line);
      else if (f.lines.length === 1 && !f.lines[0].text && !f.lines[0].material) f.lines[0] = line;
      else f.lines.push(line);
      stockPick.value = null;
      const index = f.lines.indexOf(line);
      nextTick(() => {
        const field = document.querySelectorAll(".od-lines .lb-list .lb [data-qty]")[index];
        field?.focus(); field?.select();
      });
    };
    const paper = m => !!m && (/^(?:S?RA?\d|[AB]\d|\d+(?:[.,]\d+)?\s*[x×*]\s*\d+)/i.test(m.cfg?.size?.trim() || "") || /ورقة|Feuille|Sheet/i.test(m.uom));
    const overheadInput = ref(""), history = ref(null);
    const historyLoad = async () => {
      try { history.value = await call("overhead_history"); }
      catch(e) { toast(e.message,"error"); }
    };
    const saveOperating = async () => {
      if (overheadInput.value === "" || costBusy.value) return;
      try {
        await call("save_overhead",{value:overheadInput.value},true);
        await calculateCost(); toast("حُفظت نسبة التشغيل للمطبعة");
      } catch(e) { toast(e.message,"error"); }
    };
    const filled = computed(() => f.lines.filter((l) => l.text.trim()));
    const total = computed(() => (filled.value.length && filled.value.every((l) => lineTotal(l) !== null) ? filled.value.reduce((sum, l) => sum + lineTotal(l), 0) : null));
    const reviewLine = () => {
      const index = f.lines.findIndex(l => l.text.trim() && lineTotal(l) === null);
      const fields = document.querySelectorAll(".od-new .lb-f")[index];
      fields?.querySelector("input.miss, input[data-amount]")?.focus();
    };
    const effectiveExtra = computed(() => extra.value === "" ? quoteCost.value?.setup_suggestion ?? null : readAmount(extra.value));
    const approvedProofs=()=>filled.value.flatMap((l,i)=>{
      if(!l.proof)return [];
      if(l.proof.originalQty!==Number(l.qty)||l.proof.originalText!==l.text)throw new Error("غيّرت وصف أو كمية بند معتمد. راجع المونتاج أو افصله قبل الحفظ.");
      return [{line:i+1,proof:l.proof}];
    });
    const archive=ref([]), archiveError=ref(""), archiveBusy=ref(false);
    const refDoc=()=>({kind:props.edit?"Sales Order":"Quotation",name:props.edit||offer.value?.name});
    let archiveRequest=0;
    const loadArchive=async()=>{
      const request=++archiveRequest,doc=refDoc();
      archive.value=[];archiveError.value="";
      if(!doc.name||!canQuoteCost.value)return;
      try{const list=await call("layout_library",doc);if(request===archiveRequest)archive.value=list;}
      catch(e){if(request===archiveRequest)archiveError.value=e.message;}
    };
    watch(()=>[props.edit,offer.value?.name],loadArchive);
    onMounted(loadArchive);
    const reopen=async(item,anchor)=>{
      const doc=refDoc(),meta={...doc,ident:item.id,revision:item.revision};
      const head=archive.value.find(x=>x.id===item.id);
      archiveBusy.value=true;
      try{
        const proof=await call("layout_library",meta,true);
        openMontage({target:"quote-layout",consult:signals=>call("advise_workshop",{signals},true),saved:true,reply:proof.row,index:0,machine:{...proof.machine,split:proof.machine.split===proof.index?0:null,piece:proof.machine.piece?.index===proof.index?{...proof.machine.piece,index:0}:null,grid:proof.machine.grid?.index===proof.index?{...proof.machine.grid,index:0}:null},image:proof.image,
          calculate:machine=>call("preview_layout",{...meta,machine},true),
          accept:async(row,machine,command,image)=>{
            await call("revise_layout",{...meta,revision:head.revision,proof:{...proof,row,machine:{...machine,split:machine.split===0?proof.index:null,piece:machine.piece?{...machine.piece,index:proof.index}:null,grid:machine.grid?{...machine.grid,index:proof.index}:null},image}},true);
            await loadArchive();toast("حُفظت نسخة المونتاج دون تغيير سعر المستند");
          }
        },anchor);
      }catch(e){archiveError.value=e.message;}
      finally{archiveBusy.value=false;}
    };
    const offerData = () => ({ customer: f.customer?.name || null, subject: f.subject.trim(), description: f.description,
      new_customer: f.customer ? {} : { name: newName.value, phone: f.phone, type: f.type },
      lines: filled.value.map(lineData), extra: effectiveExtra.value, margin: readAmount(margin.value) });
    const offerSignature = () => JSON.stringify(offerData());
    const savedSignature = ref("");
    const offerExpired = computed(() => !!offer.value && offer.value.valid_till < todayISO());
    const offerDirty = computed(() => offer.value ? offerSignature() !== savedSignature.value : hasContent());
    const loadOffer = (doc) => {
      offer.value = doc; f.customer = doc.customer; f.subject = doc.subject; f.description = doc.description || "";
      f.lines = doc.lines.map((l) => ({ ...newLine(), ...l, unit: l.unit || newLine().unit, matOpen: !!l.material }));
      extra.value = doc.extra ?? ""; margin.value = doc.margin ?? ""; marginEdited.value = doc.margin != null; savedSignature.value = offerSignature();
    };
    const montageProblem = () => filled.value.some(l => (l.montage?.input?.studio && !validMontage(l)) ||
      (pieceRoll(l) && !validMontage(l) && (!l.material || !(+l.length > 0))));
    const saveOffer = async () => {
      if (!canChangeOffer.value) return;
      if (montageProblem()) { error.value = "راجع كمية المونتاج أو اختر اللفة وأدخل طول السحب."; return; }
      if (total.value === null || !(total.value > 0)) { reviewLine(); error.value = "أكمل قياسات وكميات وأسعار البنود قبل حفظ العرض."; return; }
      if (canQuoteCost.value && extra.value !== "" && !(Number.isFinite(readAmount(extra.value)) && readAmount(extra.value) >= 0)) { error.value = "أدخل مبلغ تكاليف صحيحًا."; return; }
      if (canQuoteCost.value && margin.value !== "" && !(+margin.value >= 0 && +margin.value < 100)) { error.value = "أدخل هامش ربح أقل من 100٪."; return; }
      saving.value = true;
      try {
        const doc = await call("save_sales_offer", { data: JSON.stringify({...offerData(),proofs:approvedProofs()}), name: offer.value?.name, modified: offer.value?.modified }, true);
        loadOffer(doc); toast("حُفظ عرض السعر");
      } catch (e) { error.value = e.message; } finally { saving.value = false; }
    };
    const offerAction = async (method, prompt) => {
      if (!canChangeOffer.value || saving.value || !offer.value || !(await ask(prompt))) return;
      saving.value = true; error.value = null;
      try {
        const result = await call(method, { name: offer.value.name, modified: offer.value.modified }, true);
        if (method === "undo_sales_offer") { loadOffer(result); toast("استُعيدت النسخة السابقة"); return; }
        if (result) { emit("saved", result); go("/orders/" + encodeURIComponent(result)); }
        else { toast("حُذف عرض السعر"); emit("close"); }
      } catch (e) { error.value = e.message; } finally { saving.value = false; }
    };
    const costKey = computed(() => JSON.stringify({ customer_type: customerType.value || null,
      lines: filled.value.map((l) => { const { rate, ...spec } = lineData(l); return spec; }) }));
    let costTimer, costRequest = 0;
    watch(costKey, () => {
      clearTimeout(costTimer);
      costRequest++;
      quoteCost.value = null; costError.value = ""; costBusy.value = false;
      if (!props.edit && canQuoteCost.value && canChangeOffer.value && !montageProblem() &&
          filled.value.some((l) => validMontage(l) || l.material || l.item_code)) {
        costTimer = setTimeout(calculateCost, 350);
      }
    });
    onBeforeUnmount(() => { clearTimeout(costTimer); costRequest++; });
    const calculateCost = async () => {
      if (!filled.value.length || costBusy.value) return;
      clearTimeout(costTimer);
      const request = ++costRequest, key = costKey.value; costBusy.value = true; costError.value = "";
      try {
        const data = await call("sales_offer_cost", JSON.parse(key), true);
        if (request === costRequest && costKey.value === key) {
          const wasClean = !offerDirty.value;
          quoteCost.value = data;
          if (!marginEdited.value) margin.value = data.margin;
          if (wasClean) savedSignature.value = offerSignature();
        }
      } catch (e) { if (request === costRequest && costKey.value === key) { quoteCost.value = null; costError.value = e.message; } }
      finally { if (request === costRequest) costBusy.value = false; }
    };
    const unknownCosts = computed(() => quoteCost.value ? [...quoteCost.value.missing, ...quoteCost.value.materials.filter((r) => r.amount === null).map((r) => r.name)] : []);
    const direct = computed(() => {
      const additional = effectiveExtra.value ?? 0;
      return quoteCost.value && !unknownCosts.value.length && additional !== null && additional >= 0
        ? cents(quoteCost.value.materials.reduce((sum, r) => sum + (r.amount || 0), additional)) : null;
    });
    // Round selling prices upward to the cent so the target margin is preserved.
    const sellingPrice = cost => priceFor(cost, margin.value);
    const stockPrice = l => {
      const unit = quoteCost.value?.materials.find(r => r.item_code === l.material)?.unit_cost;
      const pct = quoteCost.value?.overhead;
      return unit && pct != null && !costError.value && !costBusy.value ? sellingPrice(unit * (1 + pct / 100)) : null;
    };
    const operating = computed(() => direct.value != null && quoteCost.value?.overhead != null
      ? cents(direct.value * quoteCost.value.overhead / 100) : null);
    const estimate = computed(() => direct.value == null ? null : cents(direct.value + (operating.value || 0)));
    const hasOffset = computed(() => filled.value.some(l =>
      l.montage?.kind === "offset" && l.montage.execution?.mode === "inside"));
    const setupMissing = computed(() => effectiveExtra.value == null && hasOffset.value);
    const recommended = computed(() => setupMissing.value ? null : sellingPrice(estimate.value));
    const profit = computed(() => !unpriced.value && filled.value.length && estimate.value !== null ? cents(priced.value - estimate.value) : null);
    const unitSuggestion = computed(() => {
      if (!quoteCost.value || quoteCost.value.ink_pending || operating.value === null ||
          !recommended.value || filled.value.length !== 1 || costBusy.value) return null;
      const units = measure(filled.value[0]);
      return priceFor(estimate.value, margin.value, units);
    });
    const applySuggestion = () => {
      if (!unitSuggestion.value || !canChangeOffer.value || filled.value[0].rate !== "") return;
      const line = filled.value[0];
      line.rate = unitSuggestion.value; line.auto = false;
    };
    async function save(openAfter) {
      error.value = null; onCustomerInput();
      if (saving.value) return;
      if (!f.customer && !newName.value) {
        error.value = "اكتب اسم العميل أو اختره من نتائج البحث.";
        document.getElementById("qo-customer")?.focus();
        return;
      }
      if (!f.customer && !validCustomerType(f.type)) return (error.value = "اختر نوع العميل");
      if (isOffer.value) return saveOffer();
      if (montageProblem()) { error.value = "راجع كمية المونتاج أو اختر اللفة وأدخل طول السحب."; return; }
      if (!f.customer && !validPhone(f.phone)) return (error.value = "أدخل رقم هاتف صالحًا للتواصل");
      if (!filled.value.length) {
        document.querySelector(".od-new .lb-desc")?.focus();
        return (error.value = "أدخل وصف بند واحد على الأقل.");
      }
      miss.column = startColumns.value.length > 0 && !f.column; miss.status = boardStatuses.value.length > 0 && !f.status.length;
      if (miss.column || miss.status) { nextTick(() => document.querySelector(".od-miss")?.scrollIntoView({ block: "center", behavior: "smooth" }));
        return (error.value = miss.column && miss.status ? "اختر العمود والحالة قبل الحفظ" : miss.column ? "اختر العمود الذي يبدأ فيه الطلب" : "اختر حالة واحدة على الأقل"); }
      if (filled.value.some((l) => !(+l.qty > 0))) return (error.value = "الكمية غير صحيحة");
      const noSize = filled.value.find((l) => (calcOf(l) === "area" && !(+l.width > 0 && +l.height > 0)) || (calcOf(l) === "length" && !(+l.length > 0)));
      if (noSize) return (error.value = `اكتب ${calcOf(noSize) === "area" ? "العرض والارتفاع" : "الطول"} للبند «${noSize.text.trim()}»`);
      if (invalidLineRate.value) return (error.value = "السعر غير صحيح");
      if (!(moneyValue(f.advance) >= 0)) return (error.value = "التسبيق غير صحيح");
      const advance = cents(moneyValue(f.advance));
      if (total.value !== null && advance > cents(gross.value)) return (error.value = `التسبيق أكبر من مبلغ الطلب (${money(gross.value)})`);
      if (advance > 0 && !validMode(f.mode)) return (error.value = "اختر طريقة دفع التسبيق");
      saving.value = true;
      try {
        const res = await call("quick_order", { data: JSON.stringify({
          customer: f.customer?.name || null, subject: f.subject.trim(), new_customer: f.customer ? {} : { name: newName.value, phone: f.phone, type: f.type },
          lines: filled.value.map(lineData),proofs:approvedProofs(),
          from_archive: f.from_archive || null, status: f.status, labels: f.labels, checklist: (f.checklist || []).map((c) => c.text), description: f.description || "", advance, mode: advance > 0 ? f.mode : null, delivery_date: f.due, assignee: f.assignee, tags: f.tags, column: f.column,
        }) }, true);
        let coverUrl = "";
        if (res?.sales_order && queued.value.length) {
          for (const [k, q] of queued.value.entries()) { const up = await uploadPrivate(isImg({ file_name: q.name }) ? await shrinkImage(q) : q, "Sales Order", res.sales_order); await call("file_added", { name: res.sales_order, file_url: up.file_url, file_name: up.file_name }, true); if (k === f.coverIdx) coverUrl = up.file_url; }
        }
        if (res?.sales_order && (coverUrl || f.cover_color)) await call("update_card", { name: res.sales_order, changes: JSON.stringify(coverUrl ? { cover: coverUrl } : { cover_color: f.cover_color }) }, true);
        dropDraft(); toast("أُنشئ الطلب"); emit("saved", res?.sales_order);
        if (openAfter === true && res?.sales_order) go("/?card=" + encodeURIComponent(res.sales_order));
      } catch (e) { error.value = e.message; } finally { saving.value = false; }
    }
    // existing order
    const o = computed(() => props.order || {});
    const left = computed(() => Math.max(0, (o.value.grand_total || 0) - (o.value.paid || 0)));
    const price = ref(""), busy = ref(false);
    const act = async (fn, msg) => { busy.value = true; error.value = null; try { await fn(); if (msg) toast(msg); emit("saved", o.value.name); } catch (e) { error.value = e.message; } finally { busy.value = false; } };
    const setAssignee = (p) => act(() => call("update_order", { name: o.value.name, assignee: o.value.assignee === p ? "" : p }, true));
    const setPrice = () => (moneyValue(price.value) > 0 ? act(() => call("update_order", { name: o.value.name, price: moneyValue(price.value) }, true), "حُفظ السعر") : (error.value = "أدخل السعر"));
    const toggleTag = (tg) => { const l = [...(o.value.tags || [])]; toggle(l, tg); act(() => call("set_tags", { name: o.value.name, tags: JSON.stringify(l) }, true)); };
    const pay = () => (state.sheet = { type: "payment", customer: { name: o.value.customer, customer_name: o.value.customer_name }, order: o.value.name });
    const next = computed(() => COLS[COLS.findIndex((c) => c[0] === o.value.column) + 1]);
    const onKey = (e) => { if (e.key === "Escape" && !state.sheet && !state.montageContext) emit("close"); };
    onMounted(() => { window.addEventListener("keydown", onKey); setTimeout(() => document.querySelector(".bd-panel input, .bd-panel button")?.focus(), 50); });
    onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
    // totals for the summary and the footer
    const priced = computed(() => filled.value.filter((l) => lineTotal(l) !== null).reduce((a, l) => a + lineTotal(l), 0));
    const unpriced = computed(() => filled.value.filter((l) => lineTotal(l) === null).length);
    // a priced line without its size is not «without price»: say what is missing
    const noSize = computed(() => filled.value.filter((l) => l.rate !== "" && !(measure(l) > 0)).length);
    // editing an existing card in this same window: everything loads from the card, the advance becomes what was paid
    const ed = ref(null), members = ref([]);
    const editing = computed(() => !!props.edit);
    const locked = computed(() => (ed.value?.lines_locked || []).length > 0);
    const worker = computed(() => !!state.boot.worker || ed.value?.money === false);  // designer / production: no prices, no money
    const ro = computed(() => locked.value || worker.value);
    onMounted(async () => {
      if (!props.edit) return;
      try {
        const d = await call("card", { name: props.edit }); ed.value = d;
        f.customer = { name: d.customer, customer_name: d.customer_name, customer_type: d.client?.type || "Individual", mobile_no: d.client?.mobile || d.client?.phone || "" };
        f.subject = d.title === d.name ? "" : d.title || ""; f.due = d.due || ""; f.column = d.column; f.status = [...(d.status || [])]; f.labels = [...(d.labels || [])];
        members.value = [...(d.members || [])]; f.due_time = d.due_time || ""; f.description = plain(d.description || ""); f.checklist = (d.checklist || []).map((c) => ({ ...c }));
        f.lines = (d.lines.length ? d.lines : [{}]).map((l) => { const unit = l.unit || (state.boot.units || [])[0]?.name || "قطعة", count = l.stock_role || unitOfName(unit).calc === "count";
          return { row: l.row, stock_role:l.stock_role, text: l.text || "", item_code: l.item_code && l.item_code !== "SRV-GENERAL" ? l.item_code : null, unit, width: l.width || "", height: l.height || "", length: l.length || "",
            qty: count ? (l.qty || 1) : (l.pieces || 1), rate: l.rate === null || l.rate === undefined ? "" : l.rate, category: l.category || "", auto: false, focus: false, material: l.material || "", per: l.per || 1, matOpen: !!l.material, approvedPieces:l.qty, montage: l.montage }; });
        await nextTick(); lastLines = linesPayload(); ready.value = true;
      } catch (e) { error.value = e.message; }
    });
    onMounted(() => {
      if (props.fill?.montage) {
        f.lines = (props.fill.quoteLines || [props.fill.montage]).map(line=>line.proof?line:{...line});
        if (props.fill.pricing && canQuoteCost.value) {
          margin.value = props.fill.pricing.margin;
          marginEdited.value = true;
          extra.value = props.fill.pricing.extra ?? "";
        }
        loadMats();
        if (props.offerMode) return;
      }
      if (props.edit || props.offerMode || props.offerName) return;
      const d = store.get(DRAFT);
      if (d && d.f && Date.now() - (d.at || 0) < 30 * 86400000) {
        if (!props.fill && (!props.preset || d.f.customer?.name === props.preset.name)) applyDraft(d); else otherDraft.value = d;
      }
      // «طلب سريع» from the search bar: what was read from the typed line, to check before saving
      const q = props.fill; if (!q) return;
      if (q.stock) { matState.list = null; chooseStock(q.stock); return; }
      if (q.customer) { f.customer = q.customer; pickCust.value = false; }
      else if (q.new_customer) { newName.value = q.new_customer; nextTick(() => { const el = document.getElementById("qo-customer"); if (el) el.value = q.new_customer; }); }
      if (q.due) f.due = q.due;
      if (q.from_archive) { f.from_archive = q.from_archive; f.description = q.description || ""; f.due = null; }
      const it = q.item && (state.boot.items || []).find((x) => x.item_code === q.item.item_code);
      const l = f.lines[0];
      if (it) pick(l, it); else if (q.item) l.text = q.item.item_name;
      if (q.qty) l.qty = q.qty;
      if (q.total) { l.rate = Math.round((q.total / (q.qty || 1)) * 100) / 100; l.auto = false; }
      f.subject = q.subject || [it ? it.item_name.replace(/\s*\(.*?\)\s*/g, " ").split("/").pop().trim() : "", q.size || ""].filter(Boolean).join(" ");
    });
    watch(() => [JSON.stringify(draftPick(f)), newName.value], () => {
      if (props.edit || isOffer.value) return;
      if (hasContent()) store.set(DRAFT, { version: DRAFT_VERSION, f: draftPick(f), newName: newName.value, at: Date.now() });
    });
    const useOtherDraft = () => { applyDraft(otherDraft.value); otherDraft.value = null; };
    const cancelNew = async () => {
      if (saving.value) return;
      if (isOffer.value) {
        if (canChangeOffer.value && offerDirty.value && !(await ask("تجاهل تعديلات عرض السعر غير المحفوظة؟"))) return;
        quoteClosed(); return;
      }
      if (hasContent() && !(await ask("تجاهل هذا الطلب؟ ستُحذف المسودة المحفوظة."))) return;
      dropDraft(); emit("close");
    };
    const flipMember = (p) => { const i = members.value.indexOf(p); if (i >= 0) members.value.splice(i, 1); else members.value.push(p); };
    // an opened card saves itself: details right after a change, lines once every line is complete
    const sv = ref(""), svMsg = ref(""), ready = ref(false), timers = {};
    const later = (k, fn, ms) => { clearTimeout(timers[k]); timers[k] = setTimeout(fn, ms); };
    const invalidLineRate = computed(() => filled.value.some((l) => !(moneyValue(l.rate) >= 0)));
    const linesPayload = () => JSON.stringify(filled.value.map(lineData));
    let lastLines = "";
    const run = async (fn) => { sv.value = "saving"; try { await fn(); sv.value = "saved"; svMsg.value = ""; state.rev++; } catch (e) { sv.value = "error"; svMsg.value = e.message; } };
    const saveMeta = () => run(() => call("update_card", { name: props.edit, changes: JSON.stringify({ title: f.subject.trim() || props.edit, status: f.status, labels: f.labels, members: members.value, description: f.description, checklist: f.checklist, due_time: f.due ? f.due_time || "" : "", due: f.due || null }) }, true));
    const saveLinesNow = () => {
      if (ro.value || !ready.value) return;
      if (montageProblem()) { sv.value = "pending"; svMsg.value = "حدّث مونتاج البند أو أزله قبل الحفظ."; return; }
      const bad = !filled.value.length ? "أبقِ بندًا واحدًا على الأقل" : invalidLineRate.value ? "السعر غير صحيح" : filled.value.some((l) => !(+l.qty > 0)) ? "الكمية غير صحيحة"
        : (() => { const x = filled.value.find((l) => (calcOf(l) === "area" && !(+l.width > 0 && +l.height > 0)) || (calcOf(l) === "length" && !(+l.length > 0))); return x ? `أكمل مقاس البند «${x.text.trim()}»` : ""; })() || "";
      if (bad) { sv.value = "pending"; svMsg.value = bad; return; }
      const p = linesPayload(); if (p === lastLines) return;
      return run(async () => {
        const submitted = [...filled.value];
        const updated = await call("update_lines", { name: props.edit, lines: p }, true);
        const unchanged = linesPayload() === p;
        updated.lines?.forEach((row, i) => { if (submitted[i]) submitted[i].row = row.row; });
        lastLines = unchanged ? linesPayload() : p;
      });
    };
    watch(() => [f.subject, f.due, f.due_time, JSON.stringify(f.status), JSON.stringify(f.labels), JSON.stringify(members.value), f.description, JSON.stringify(f.checklist)], () => { if (ready.value) later("meta", saveMeta, 600); });
    // checklist, attachments, cover (same window for a new order and an opened card)
    // optional sections: null = automatic (open when they hold something), true/false = the person's choice
    const secOpen = reactive({ desc: null, ck: null, files: null, cost: null });
    const allActs = ref(false);
    const newItem = ref(""), queued = ref([]), fileIn = ref(null), uploading = ref(false), ckTpls = ref(null);
    const addItem = () => { const v = newItem.value.trim(); if (v) f.checklist.push({ text: v, done: 0 }); newItem.value = ""; };
    const openCkTpls = async () => { if (ckTpls.value) { ckTpls.value = null; return; } try { ckTpls.value = await call("checklist_templates"); } catch { ckTpls.value = []; } };
    const useCkTpl = (tp) => { tp.items.forEach((t) => { if (!f.checklist.some((c) => c.text === t)) f.checklist.push({ text: t, done: 0 }); }); ckTpls.value = null; };
    const saveCkTpl = async () => { const title = await ask("حفظ قالب المهام", { input: "اسم القالب", value: (f.subject || "").slice(0, 40), ok: "حفظ القالب" }); if (!title) return;
      try { await call("save_checklist_template", { title, items: JSON.stringify(f.checklist.map((c) => c.text)) }, true); toast("حُفظ القالب"); } catch (e) { toast(e.message, "error"); } };
    const files = computed(() => ed.value?.files || []);
    const fileCount = computed(() => (editing.value ? files.value.length : queued.value.length));
    const secHas = (k) => (k === "desc" ? !!f.description.trim() : k === "ck" ? f.checklist.length > 0 : k === "files" ? fileCount.value > 0 || !!(editing.value ? ed.value?.cover_color : f.cover_color) : false);
    const isOpen = (k) => (secOpen[k] === null ? secHas(k) : secOpen[k]);
    const toggleSec = (k) => { secOpen[k] = !isOpen(k); };
    const secLabel = (k) => k === "desc" ? (f.description.trim() ? "✓ الوصف" : "الوصف")
      : k === "ck" ? (f.checklist.length ? `المهام ${f.checklist.filter((c) => c.done).length}/${f.checklist.length}` : "قائمة مهام")
      : k === "files" ? (fileCount.value ? `المرفقات ${fileCount.value}` : "مرفق أو غلاف") : "التكلفة";
    const imagesOf = computed(() => files.value.filter(isImg));
    const onFiles = async (e) => {
      const list = [...(e.target.files || e.dataTransfer?.files || [])]; if (!list.length) return;
      if (!editing.value) { queued.value.push(...list); if (fileIn.value) fileIn.value.value = ""; return; }
      uploading.value = true;
      try { for (const x of list) { const up = await uploadPrivate(isImg({ file_name: x.name }) ? await shrinkImage(x) : x, "Sales Order", props.edit); ed.value = await call("file_added", { name: props.edit, file_url: up.file_url, file_name: up.file_name }, true); } state.rev++; }
      catch (x) { toast(x.message, "error"); } finally { uploading.value = false; if (fileIn.value) fileIn.value.value = ""; }
    };
    // Ctrl+V anywhere in the window: a copied image or screenshot becomes an attachment
    const onPaste = (e) => {
      if (state.tour?.cardTour || document.querySelector(".ctx-guide[open]")) return;
      const imgs = [...(e.clipboardData?.items || [])].filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean);
      if (!imgs.length) return;
      e.preventDefault();
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
      const named = imgs.map((x, k) => (x.name && x.name !== "image.png" ? x : new File([x], `لصق-${stamp}${k ? "-" + k : ""}.${(x.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: x.type })));
      secOpen.files = true; onFiles({ target: { files: named } }); toast(editing.value ? "جارٍ رفع الصورة الملصقة" : "أُضيفت الصورة، تُرفع عند حفظ الطلب");
    };
    onMounted(() => document.addEventListener("paste", onPaste)); onBeforeUnmount(() => document.removeEventListener("paste", onPaste));
    const delFile = async (x) => { if (!(await ask(`حذف «${x.file_name}»؟\nيُحذف من البطاقة نهائيًا. لا يمكن التراجع.`))) return; try { ed.value = await call("delete_file", { name: props.edit, file: x.name }, true); state.rev++; } catch (e) { toast(e.message, "error"); } };
    const cardSet = async (changes) => { try { ed.value = await call("update_card", { name: props.edit, changes: JSON.stringify(changes) }, true); state.rev++; } catch (e) { toast(e.message, "error"); } };
    // money, payments and the card's conversation
    watch(() => state.rev, async () => { if (props.edit && ready.value) { try { const d = await call("card", { name: props.edit }); ed.value = d; } catch { /* keep */ } } });
    const payNow = () => { state.subsheet = { type: "payment", sub: 1, customer: { name: ed.value.customer, customer_name: ed.value.customer_name }, order: props.edit }; };
    const comment = ref("");
    const addComment = async () => { if (!comment.value.trim()) return; try { ed.value = await call("add_comment", { name: props.edit, text: comment.value }, true); comment.value = ""; } catch (e) { toast(e.message, "error"); } };
    const materials = async () => {
      if (!ro.value) { await saveLinesNow(); if (sv.value === "error" || sv.value === "pending") return; }
      await offerMaterials(props.edit, true);
    };
    const copyPath = async () => { try { await navigator.clipboard.writeText(ed.value.folder); toast("نُسخ مسار المجلد"); } catch { /* selectable */ } };
    watch(() => [linesPayload(), invalidLineRate.value], () => { if (ready.value) later("lines", saveLinesNow, 900); });
    let colRevert = false;
    watch(() => f.column, async (c, old) => { if (colRevert) { colRevert = false; return; } if (!(ready.value && c && old && c !== old)) return;
      const target = boardCols.value.find((x) => x.id === c);
      // delivering from the window (the way on a phone, where cards cannot be dragged): it issues the invoice, so ask first
      if (target?.deliver && !(await ask(`تسليم «${f.subject || ed.value?.title || ""}» للعميل؟\nيُصدر بون التسليم والفاتورة، ثم يُسأل عن التحصيل.`, { rows: deliveryRows(ed.value?.grand_total, ed.value?.paid) }))) { colRevert = true; f.column = old; return; }
      if (!target?.deliver && ed.value?.per_delivered > 0) {
        if (state.boot.role !== "manager") { toast("إرجاع التسليم للإدارة فقط", "error"); colRevert = true; f.column = old; return; }
        const result = await correctionReview("delivery", props.edit, { column: c, subject: ed.value.title });
        if (!result) { colRevert = true; f.column = old; }
        return;
      }
      await run(() => call("move_card", { name: props.edit, column: c }, true));
      const col = boardCols.value.find((x) => x.id === c), e = ed.value || {};
      if (col && (col.supplier || col.materials || col.deliver)) toast(col.deliver ? "بعد إغلاق نافذة الطلب يُسأل عن التحصيل" : col.supplier ? "بعد إغلاق نافذة الطلب يُسأل عن تكلفة المورد" : "بعد إغلاق نافذة الطلب يُسأل عن المواد المستهلكة");
      afterColumnEnter({ name: props.edit, title: f.subject || e.title, customer: e.customer, customer_name: e.customer_name, grand_total: e.grand_total, paid: e.paid, price_pending: e.price_pending }, col, state.boot.role === "manager" || state.boot.can.cost, boardCols.value); });
    const flush = async () => { clearTimeout(timers.meta); clearTimeout(timers.lines); if (!ready.value) return; await saveMeta(); await saveLinesNow(); };
    // the job-ticket head: number, meta line and the stage stamps (the board's own columns, from the settings)
    const ticketNo = (n) => { const m = String(n || "").match(/(\d+)$/); return m ? m[1] : n; };
    const copyTicket = async () => {
      try { await navigator.clipboard.writeText(ticketNo(ed.value.name)); toast("نُسخ رقم البون"); }
      catch { toast("تعذّر نسخ رقم البون", "error"); }
    };
    const customerUrl = (id) => BASE + "/customers/" + encodeURIComponent(id);
    const ticketMeta = computed(() => { const e = ed.value || {}; return [e.created ? "أُنشئ " + date(e.created) : "", e.due ? "التسليم " + date(e.due) : ""].filter(Boolean).join(" · "); });
    const ticketLate = computed(() => { const e = ed.value; if (!e || !e.due || e.per_delivered >= 100) return ""; const n = -daysFromToday(e.due); return n <= 0 ? "" : n === 1 ? "يومًا" : n === 2 ? "يومين" : n <= 10 ? n + " أيام" : n + " يومًا"; });
    const stages = computed(() => boardCols.value.filter((c) => !c.archive));
    const stageAt = computed(() => Math.max(0, stages.value.findIndex((c) => c.id === f.column)));
    const nextStage = computed(() => { const n = stages.value[stageAt.value + 1]; return n && !n.deliver ? n : null; });
    const correctCard = async (kind, name) => {
      hdPop.value = null;
      const result = await correctionReview(kind, name, { subject: ed.value?.title });
      if (result && kind === "sale") emit("close");
      if (result?.column && f.column !== result.column) {
        colRevert = true;
        f.column = result.column;
      }
    };
    const correctionDocs = computed(() => (ed.value?.correction_docs || []).map((d) => ({
      ...d, kind: d.doctype === "Sales Invoice" ? "sales_invoice" : d.doctype === "Delivery Note" ? "delivery_note" : "payment",
      title: d.doctype === "Sales Invoice" ? "فاتورة" : d.doctype === "Delivery Note" ? "بون تسليم" : "دفعة",
    })));
    const closeEdit = async () => { if (ready.value && sv.value !== "error") await flush(); emit("close"); };
    // header actions of an opened card
    const hdPop = ref(null);
    const quoteDoc = async (kind) => {
      hdPop.value = null; const win = window.open("about:blank", "_blank");
      try { await flush(); const n = await call("card_quote", { order: props.edit, kind }, true); if (win) win.location = pdfUrl("Quotation", n, "الورشة — عربي"); }
      catch (e) { if (win) win.close(); sv.value = "error"; svMsg.value = e.message; }
    };
    const copyIt = async () => { hdPop.value = null; try { await flush(); const n = await cardActions.copy(props.edit); state.rev++; state.sheet = { type: "order", edit: n }; } catch (e) { toast(e.message, "error"); } };
    const archiveIt = async () => { hdPop.value = null; if (!(await ask("أرشفة هذه البطاقة؟ تجدها لاحقًا في «الأرشيف»."))) return; try { await cardActions.archive(props.edit); state.rev++; emit("close"); } catch (e) { toast(e.message, "error"); } };
    const templateIt = async () => { hdPop.value = null; const t = await ask("حفظ قالب البطاقة", { input: "اسم القالب", value: f.subject || "", ok: "حفظ القالب" }); if (!t || !t.trim()) return; try { await flush(); await call("save_card_template", { name: props.edit, title: t.trim() }, true); toast(`حُفظ القالب «${t.trim()}»`); } catch (e) { toast(e.message, "error"); } };
    const deleteIt = async () => { hdPop.value = null; if (!(await ask("حذف البطاقة نهائيًا؟\nتُحذف البطاقة ومهامها وتكلفتها. لا يمكن التراجع."))) return; try { await call("delete_card", { name: props.edit }, true); toast("حُذفت البطاقة"); state.rev++; emit("close"); } catch (e) { toast(e.message, "error"); } };
    const closeHd = () => (hdPop.value = null);
    onMounted(() => document.addEventListener("click", closeHd)); onBeforeUnmount(() => { document.removeEventListener("click", closeHd); Object.values(timers).forEach(clearTimeout); });
    async function saveEdit() {
      error.value = null; const d = ed.value; if (!d) return;
      if (montageProblem()) return (error.value = "حدّث مونتاج البند أو أزله قبل الحفظ.");
      if (!filled.value.length) return (error.value = "أبقِ بندًا واحدًا على الأقل");
      if (invalidLineRate.value) return (error.value = "السعر غير صحيح");
      if (filled.value.some((l) => !(+l.qty > 0))) return (error.value = "الكمية غير صحيحة");
      const noSize = filled.value.find((l) => (calcOf(l) === "area" && !(+l.width > 0 && +l.height > 0)) || (calcOf(l) === "length" && !(+l.length > 0)));
      if (noSize) return (error.value = `اكتب ${calcOf(noSize) === "area" ? "العرض والارتفاع" : "الطول"} للبند «${noSize.text.trim()}»`);
      saving.value = true;
      try {
        const changes = { title: f.subject.trim() || d.name, status: f.status, labels: f.labels, members: members.value };
        changes.due = f.due || null;
        await call("update_card", { name: d.name, changes: JSON.stringify(changes) }, true);
        if (!locked.value) await call("update_lines", { name: d.name, lines: linesPayload() }, true);
        if (f.column && f.column !== d.column) await call("move_card", { name: d.name, column: f.column }, true);
        toast("حُفظت التعديلات"); emit("saved", d.name);
      } catch (e) { error.value = e.message; } finally { saving.value = false; }
    }
    const paid = computed(() => +(ed.value?.paid || 0));
    // TVA as the invoice will carry it (off, or the customer is exempt: none)
    const taxRate = computed(() => (+state.boot.tva_rate > 0 && !credit.value?.tva_exempt ? +state.boot.tva_rate : 0));
    const tax = computed(() => Math.round(priced.value * taxRate.value) / 100);
    const gross = computed(() => priced.value + tax.value);
    const advanceValue = computed(() => cents(moneyValue(f.advance)));
    const remain = computed(() => gross.value - (editing.value ? paid.value : advanceValue.value));
    const popular = computed(() => (state.boot.items || []).filter((it) => it.item_code !== "SRV-GENERAL").slice(0, 3));
    const tpls = ref([]), tplOn = ref(null);
    onMounted(async () => { if (props.mode === "new") { try { tpls.value = await call("card_templates"); } catch { /* none */ } } });
    const useTpl = (tp) => {
      tplOn.value = tp.id; f.subject = tp.subject || tp.title; f.checklist = (tp.checklist || []).map((t) => ({ text: t, done: 0 }));
      const ls = (tp.lines || []).map((x) => { const l = newLine(); Object.assign(l, { stock_role:x.stock_role, material:x.stock_role ? x.material : "", text: x.text || "", item_code: x.item_code || null, unit: x.unit || l.unit, width: x.width || "", height: x.height || "", length: x.length || "", category: x.category || "" });
        const c = calcOf(l); l.qty = c === "count" ? (x.qty || 1) : (x.pieces || 1);
        const it = l.item_code && (state.boot.items || []).find((i) => i.item_code === l.item_code);
        if (it) { l.rate = priceOf(it); l.auto = l.rate !== ""; } else { l.rate = x.rate === null || x.rate === undefined ? "" : x.rate; }
        return l; });
      f.lines.splice(0, f.lines.length, ...(ls.length ? ls : [newLine()]));
    };
    const clearTpl = () => { tplOn.value = null; f.checklist = []; f.subject = ""; f.lines.splice(0, f.lines.length, newLine()); };
    const dropTpl = async (tp) => { if (!(await ask(`حذف القالب «${tp.title}»؟\nالبطاقات التي أُنشئت منه لا تتأثر.`))) return; try { tpls.value = await call("delete_card_template", { id: tp.id }, true); if (tplOn.value === tp.id) tplOn.value = null; } catch (e) { error.value = e.message; } };
    const addFrom = (it) => { const last = f.lines[f.lines.length - 1]; const l = last && !last.text.trim() ? last : (f.lines.push(newLine()), f.lines[f.lines.length - 1]); pick(l, it); };
    const initialOf = (t) => (String(t || "?").trim()[0] || "?").toUpperCase();
    const folderHint = () => setTimeout(() => toast("إن لم يُفتح المجلد فأداة «فتح المجلد» غير مثبتة على هذا الحاسوب — استعمل «نسخ المسار»"), 1500);
    // Resume at the window stage on the order that is already open.
    const productionGuide = computed(() => productionGuideId());
    const windowTour = () => editing.value
      ? startGuideTour(productionGuide.value, 1, { currentCard: props.edit })
      : startGuideTour("sale", 1, { opened: "order-cust" });
    const chatVisible=ref(false), chatStarted=ref(false);
    const billable = computed(()=> !ro.value && ed.value?.lines?.length===1 && ed.value.price_pending && filled.value.length===1 && filled.value[0].rate==="" && !filled.value[0].stock_role ? measure(filled.value[0]) : 0);
    async function acceptPrice(rate) {
      const l=filled.value[0], before=linesPayload();
      if(!billable.value || !(rate>0))return;
      if(!await ask("اعتماد "+money(rate)+" لكل "+l.unit+" لبند «"+l.text+"»؟ سيُحفظ تلقائيًا في الطلب."))return;
      if(!billable.value || before!==linesPayload())return toast("تغيّر الطلب. راجع السعر مجددًا.","error");
      l.auto=false;l.rate=rate;
    }
    const showOrderChat=()=>{
      chatStarted.value=true;
      chatVisible.value=true;
      nextTick(()=>document.querySelector(".od-ov .qc textarea")?.focus());
    };
    const applyChat=(reply)=>{
      if(!chatVisible.value || reply.blocked || !reply.total || !state.boot.can.order)return;
      const rows=quoteLinesFor(reply);
      if(!rows?.length)return;
      const blank=newLine();
      if(f.lines.length===1 && Object.keys(blank).every(k=>k==="focus" || blank[k]===f.lines[0][k])){
        f.lines.splice(0,1,...rows);
      }else f.lines.push(...rows);
      chatVisible.value=false;
      toast("أُضيفت البنود للمراجعة دون حفظ");
    };
    return { billable,acceptPrice,archive,archiveBusy,archiveError,reopen,chatVisible,chatStarted,showOrderChat,applyChat,reviewLine, windowTour, productionGuide, recent, correctCard, correctionDocs, copyTicket, customerUrl, ticketNo, ticketMeta, ticketLate, stages, stageAt, nextStage, folderLink, folderHint, draftNote, otherDraft, useOtherDraft, cancelNew, dropDraft, miss, secOpen, isOpen, toggleSec, secHas, secLabel, allActs, worker, ro, daysFromToday, payNow, comment, addComment, materials, ago, newItem, addItem, ckTpls, openCkTpls, useCkTpl, saveCkTpl, queued, fileIn, uploading, files, imagesOf, onFiles, delFile, cardSet, copyPath, COVER_COLORS, isImg, sv, svMsg, closeEdit, hdPop, quoteDoc, copyIt, archiveIt, templateIt, deleteIt, pdfUrl, boardCols, editing, ed, locked, members, flipMember, saveEdit, paid, unitChanged, tpls, tplOn, useTpl, clearTpl, dropTpl, noSize, customerType, boardStatuses, boardLabels, tagEdit, tagMode, tagBusy, canTag, editTag, saveTag, delTag, BOARD_COLORS, colName, flip, pickCust, priced, unpriced, remain, advanceValue, taxRate, tax, gross, popular, addFrom, initialOf, inkOn,
      stockPrice, stockPick, openStock, closeStock, chooseStock, query, matches, inStock, moveStock, available, stockLeft, paper,
      overheadInput, history, historyLoad, saveOperating, direct, operating,
      pieceRoll, changeProduction, sugg, pick, blurLine, calcOf, sym, num, validMontage, startMontage, montageSummary, needsPrintStock, matKind, matChoices, openMat, matInfo, materialOf, matState, lineTotal, lineCalc, addToList, priceOf, uom, lineInput, addLine, dropLine, total, filled, credit, fig, f, startColumns, dueChips, colAd, colOff, saving, error, newName, toggle, onCustomerInput, save, o, left, price, busy, setAssignee, setPrice, toggleTag, pay, next,
      isOffer, offer, offerLoading, offerPreview, quoteLink, canChangeOffer, offerDirty, offerExpired, offerAction, grades, loadMats,
      canQuoteCost, quoteCost, costBusy, costError, calculateCost, estimate, extra, margin, marginEdited, hasOffset, setupMissing, recommended, unitSuggestion, applySuggestion, profit, unknownCosts,
      QUICK_TAGS: computed(quickTags), tagTone, isoIn, money, date, dueWord, pdfUrl, go, state };
  },
  template: `
  <aside v-show="!state.montageContext" class="bd-panel" :aria-label="mode === 'new' ? 'طلب جديد' : 'الطلب'">
    <div v-if="mode === 'new'" class="overlay od-ov" :class="{'od-new-ov': !editing}" @click.self="chatVisible ? chatVisible=false : editing ? closeEdit() : isOffer ? cancelNew() : $emit('close')">
    <QuoteChat v-if="chatStarted" v-show="chatVisible" embedded @apply="applyChat" @close="chatVisible=false" @keydown.esc.stop="chatVisible=false"/>
    <form v-show="!chatVisible" class="od" :class="editing ? 'od-edit' : 'od-new'" role="dialog" aria-modal="true" aria-labelledby="od-h" novalidate @submit.prevent="editing ? closeEdit() : !offerPreview && save(false)" @keydown.ctrl.enter.prevent="editing ? closeEdit() : !offerPreview && save(false)" @keydown.esc.stop="offerPreview ? offerPreview = false : isOffer && cancelNew()">
      <header class="od-hd"><a v-if="ed && ed.cover" class="od-ic od-cov" :href="ed.cover" target="_blank" rel="noopener" title="عرض صورة الغلاف"><img :src="ed.cover" alt=""></a>
        <span v-else-if="ed && ed.cover_color" class="od-ic od-cov" :style="{background: ed.cover_color}"><b>{{ (f.subject || ed.title || '?').trim().charAt(0).toUpperCase() }}</b></span>

        <div v-if="editing" class="tk-hd"><div class="tk-meta">
          <h2 id="od-h">{{ ed?.title || 'الطلب' }} <button v-if="ed" type="button" class="ticket-copy" title="نسخ رقم البون" @click="copyTicket">بون <bdi dir="ltr">#{{ ticketNo(ed.name) }}</bdi> <Icon name="copy" :size="14"/></button></h2>
          <span class="m"><a v-if="ed?.customer" :href="customerUrl(ed.customer)" target="_blank" rel="noopener">{{ ed.customer_name || ed.customer }}</a><template v-else>{{ ed?.customer_name }}</template>{{ ed ? (ticketMeta ? ' · ' + ticketMeta : '') : 'جارٍ التحميل…' }}<em v-if="ed && ticketLate"> · متأخر {{ ticketLate }}</em></span></div></div>
        <template v-if="editing && ed">
          <span class="spacer" data-guide-order-ready></span>
          <button v-if="productionGuide" type="button" class="cl-btn icon od-more" title="جولة هذه النافذة" aria-label="جولة هذه النافذة" @click="windowTour"><Icon name="help" :size="16"/></button>
          <span class="od-sv" :class="sv" role="status">{{ sv === 'saving' ? 'جارٍ الحفظ…' : sv === 'saved' ? '✓ حُفظ' : sv === 'pending' ? 'غير محفوظ: ' + svMsg : sv === 'error' ? 'تعذّر الحفظ: ' + svMsg : '' }}</span>
          <span class="od-pop-host"><button type="button" class="cl-btn icon od-more" aria-label="خيارات البطاقة" :aria-expanded="hdPop === 'more'" @click.stop="hdPop = hdPop === 'more' ? null : 'more'"><Icon name="more" :size="16"/></button>
            <div v-if="hdPop === 'more'" class="tm-pop od-pop mx-pop" data-guide-window="order-options" @click.stop>
              <div v-if="!worker" class="mx-grp"><span class="mx-gh">البطاقة</span>
                <button type="button" class="tm-pop-row mx-row" @click="copyIt"><Icon name="file" :size="15"/><span class="mx-t"><b>نسخ البطاقة</b><small>بطاقة جديدة بنفس البنود، بلا دفعات</small></span></button>
                <button type="button" class="tm-pop-row mx-row" @click="templateIt"><Icon name="grid" :size="15"/><span class="mx-t"><b>حفظ كقالب</b></span></button>
                <button type="button" class="tm-pop-row mx-row" @click="archiveIt"><Icon name="box" :size="15"/><span class="mx-t"><b>أرشفة</b><small>تختفي من اللوحة، ويبقى ما دُفع وما بقي على العميل</small></span></button></div>
              <div v-if="ed.can_delete || !worker" class="mx-foot">
                <button v-if="ed.can_delete" type="button" class="tm-pop-row mx-row tm3-danger" @click="deleteIt"><Icon name="trash" :size="15"/><span class="mx-t"><b>حذف البطاقة</b></span></button>
                <button v-else type="button" class="tm-pop-row mx-row tm3-danger" disabled><Icon name="trash" :size="15"/><span class="mx-t"><b>حذف البطاقة</b><small>غير متاح: سُلِّمت أو قُبضت عليها دفعة. استعمل «أرشفة».</small></span></button>
                <button v-if="state.boot.role === 'manager' && ed.docstatus < 2" type="button" class="tm-pop-row mx-row tm3-danger" @click="correctCard('sale', ed.name)"><Icon name="back" :size="15"/><span class="mx-t"><b>تصحيح طلب سُجّل بالخطأ</b><small>راجع أثره على العميل والصندوق والمخزون</small></span></button></div></div></span>
        </template>
        <template v-if="!editing">
          <div class="od-new-heading">
            <div><h2 id="od-h">{{ isOffer ? (offer ? 'عرض سعر' : 'عرض سعر جديد') : 'طلب جديد' }}</h2><span class="m">{{ isOffer ? (offer?.name || 'يمكن تحويله إلى بون بعد موافقة العميل') : f.from_archive ? 'من بطاقة أرشيف: صورها ووصفها تنتقل إلى الطلب عند الحفظ' : colName ? 'يُضاف إلى لوحة الطلبات في عمود «' + colName + '»' : 'يُضاف إلى لوحة الطلبات عند الحفظ' }}</span></div>
          </div>
          <div v-if="!offerName && !offer && !f.from_archive && !queued.length" class="quote-switch" role="group" aria-label="نوع المستند">
            <button type="button" :aria-pressed="!isOffer" @click="isOffer = false">بون طلب</button>
            <button type="button" :aria-pressed="isOffer" @click="isOffer = true">عرض سعر</button></div>
          <div class="od-new-actions">
            <button v-if="canQuoteCost && state.boot.can.order && !offerName && !offer && !offerPreview" type="button" class="cl-btn primary od-chat-btn" @click="showOrderChat" title="اكتب طلب العميل للحصول على بنود وسعر للمراجعة">تسعير بالدردشة</button>
            <button v-if="!isOffer && state.boot.can.order" type="button" class="cl-btn sm od-help" aria-label="جولة هذه النافذة" title="جولة هذه النافذة" @click="windowTour"><Icon name="help" :size="16"/></button>
            <button type="button" class="od-x" aria-label="إغلاق" @click="isOffer ? cancelNew() : $emit('close')"><Icon name="x" :size="18"/></button>
          </div>
        </template>
        <button v-if="editing" type="button" class="od-x" aria-label="إغلاق" @click="closeEdit"><Icon name="x" :size="18"/></button></header>
      <template v-if="editing && ed && stages.length > 1"><div class="tk-perf" aria-hidden="true"></div>
      <nav class="tk-stamps" aria-label="مراحل الطلب"><template v-for="(c, i) in stages" :key="c.id"><span v-if="i" class="tk-ln" :class="{done: i <= stageAt}"></span>
        <button type="button" class="tk-stamp" :class="{done: i < stageAt, now: i === stageAt}" :aria-current="i === stageAt ? 'step' : null" :disabled="!ed.can_edit || i === stageAt" :title="i === stageAt ? 'المرحلة الحالية' : 'انقل إلى «' + c.name + '»'" @click="f.column = c.id"><span class="s"><Icon v-if="i < stageAt" name="check" :size="15"/><template v-else>{{ i + 1 }}</template></span><span class="t">{{ c.name }}</span></button></template>
        <span class="tk-cnt">المرحلة {{ stageAt + 1 }} من {{ stages.length }}</span></nav></template>
      <iframe v-if="offerPreview" class="quote-print-frame" :src="quoteLink" title="معاينة عرض السعر داخل رقمي" sandbox=""></iframe>
      <p v-else-if="offerLoading" class="od-pad" role="status">جارٍ تحميل عرض السعر…</p>
      <div v-else class="od-bd" :inert="saving || (isOffer && !canChangeOffer)">
        <div class="od-main">
          <div v-if="!editing" class="ns-order-progress" role="status">
            <span :class="{done:f.customer}">{{f.customer?'✓ العميل':'١ · اختر العميل'}}</span>
            <span :class="{done:filled.length}">{{filled.length?'✓ البنود · '+filled.length:'٢ · أضف البنود'}}</span>
            <span v-if="!worker" :class="{done:total>0}">{{total>0?'✓ السعر محسوب':'٣ · راجع السعر'}}</span>
          </div>
          <div v-if="!editing && !isOffer && draftNote" class="od-draft" role="status"><Icon name="check" :size="15"/><span>{{ draftNote }}. تُحفظ كتابتك تلقائيًا حتى تحفظ الطلب.</span><button type="button" class="cl-link" @click="cancelNew">بدء طلب فارغ</button></div>
          <div v-if="!editing && otherDraft" class="od-draft" role="status"><span>لديك مسودة لم تُحفظ<template v-if="otherDraft.f.customer"> للعميل «{{ otherDraft.f.customer.customer_name }}»</template>.</span><div class="btn-row"><button type="button" class="cl-link" @click="useOtherDraft">استعادتها</button><button type="button" class="cl-link" @click="dropDraft(); otherDraft = null">حذفها</button></div></div>
          <section class="od-card od-pad od-client">
            <h3 v-if="!editing" class="od-ch od-section-title"><Icon name="users" :size="16"/><b>العميل</b></h3>
            <div v-if="f.customer && !pickCust" class="od-cust">
              <img v-if="f.customer.image" class="ns-mini" :src="f.customer.image" alt=""><span v-else class="od-av">{{ initialOf(f.customer.customer_name) }}</span>
              <div class="od-cust-detail" style="flex:1;min-width:0">
                <div class="od-cn"><b>{{ f.customer.customer_name }}</b>
                  <span v-if="f.customer.mobile_no || (!editing && credit?.mobile_no)" class="od-phone"><Icon name="phone" :size="14"/><bdi dir="ltr">{{ f.customer.mobile_no || credit.mobile_no }}</bdi></span></div>
                <span class="od-cmeta">{{ customerType === 'Company' ? 'مؤسسة' : 'فرد' }}<template v-if="!worker"> · {{ customerType === 'Company' ? 'أسعار المؤسسات' : 'أسعار الأفراد' }}</template><template v-if="credit && credit.owes > 0.005"> · <b class="bad">عليه {{ fig(credit.owes) }} دج</b></template></span>
              </div>
              <button v-if="!editing" type="button" class="cl-link" @click="pickCust = true">تغيير العميل</button></div>
            <div v-else class="f"><label for="qo-customer" :class="{'sr-only': !editing}">العميل</label><CustomerField v-model="f.customer" @input="onCustomerInput"/>
              <div v-if="!editing && !f.customer && !newName && recent.length" class="r3-recent"><span class="m">الأخيرون:</span><button v-for="c in recent" :key="c.name" type="button" class="r3-chip" @click="f.customer = c; pickCust = false">{{ c.customer_name }}</button></div>
              <div v-if="!f.customer && newName" class="bd-newc"><span class="m hint">سيُنشأ عميل جديد عند الحفظ</span><div class="bd-newc-row">
                <input class="input" v-model="f.phone" type="tel" dir="ltr" placeholder="الهاتف (مطلوب)" aria-label="هاتف العميل الجديد" required>
                <div class="seg" role="group" aria-label="نوع العميل"><button type="button" :aria-pressed="f.type==='Individual'" @click="f.type='Individual'">فرد</button><button type="button" :aria-pressed="f.type==='Company'" @click="f.type='Company'">مؤسسة</button></div></div></div></div>
            <div v-if="credit && credit.note" class="sh-note warn">ملاحظة العميل: {{ credit.note }}</div>
            <div v-if="credit && credit.limit && (credit.over || credit.owes + (total || 0) > credit.limit)" class="sc2-alert" role="alert">سقف دين هذا العميل {{ fig(credit.limit) }} دج: عليه الآن {{ fig(credit.owes) }}<template v-if="total"> ومع هذا الطلب {{ fig(credit.owes + total) }}</template>، أي تجاوز بـ {{ fig(credit.owes + (total || 0) - credit.limit) }} دج.</div>
            <div class="f"><label for="qo-subject">اسم المشروع</label><span class="hint">اختياري، يظهر على البطاقة والمجلد والـ Devis</span>
              <input id="qo-subject" class="input" v-model="f.subject" maxlength="120" placeholder="مثال: هوية مطعم الواحة"></div>
          </section>

          <section class="od-card od-lines">
            <div class="od-ch line-heading"><Icon name="orders" :size="18"/><b>البنود</b>
              <button v-if="!worker && !ro" type="button" class="od-addb" @click="openStock()"><Icon name="box" :size="16"/>من المخزون</button>
            </div>
            <div v-if="locked" class="od-lock2" :title="'صدر لهذا الطلب ' + ed.lines_locked.join('، ')"><Icon name="alert" :size="14"/>البنود مقفلة ({{ ed.lines_locked.join('، ') }})</div>
            <details v-if="tpls.length && !editing" class="ns-order-templates"><summary>{{tplOn?'تغيير القالب':'استخدام قالب محفوظ'}} · {{tpls.length}}</summary><div class="od-tpls" role="group" aria-label="ابدأ من قالب"><span class="m">من قالب:</span>
              <span v-for="tp in tpls" :key="tp.id" class="od-tpl" :class="{on: tplOn === tp.id}"><button type="button" :aria-pressed="tplOn === tp.id" @click="useTpl(tp)">{{ tp.title }}<span class="m">{{ (tp.lines || []).length }} بند<template v-if="(tp.checklist || []).length"> · {{ tp.checklist.length }} مهام</template></span></button>
                <button type="button" class="od-tpl-x" :aria-label="'حذف القالب ' + tp.title" @click="dropTpl(tp)">×</button></span>
              <button v-if="tplOn" type="button" class="cl-link" @click="clearTpl">طلب فارغ</button></div></details>
            <fieldset class="lb-list od-fs" :disabled="ro">
              <div v-for="(l, i) in f.lines" :key="i" class="lb" :class="{'lb-finish':l.stock_role==='finish'}">
                <div class="lb-top"><span class="lb-no">{{ i + 1 }}</span>
                  <strong v-if="l.stock_role" class="stock-title"><small>{{ l.stock_role==='finish' ? 'تشطيب' : 'من المخزون' }}</small> <bdi>{{ l.text }}</bdi></strong>
                  <div v-else class="ol2-desc"><textarea class="input lb-desc" dir="auto" rows="1" v-model="l.text" @input="lineInput(l)" @focus="l.focus = true" @blur="blurLine(l)" @keydown.enter.prevent :aria-label="'وصف البند ' + (i + 1)" placeholder="الوصف: بطاقات زيارة 350 غ وجهان…" autocomplete="off"></textarea>
                    <div v-if="l.focus && sugg(l).length" class="ol2-sug"><span class="m">من قائمة الأسعار</span>
                      <button v-for="it in sugg(l)" :key="it.item_code" type="button" class="tm-pop-row" @mousedown.prevent="pick(l, it)"><span style="flex:1;min-width:0"><b>{{ it.item_name }}</b>
                        <span class="m" style="display:block">{{ [it.atelier_category, uom(it.stock_uom), priceOf(it) !== '' ? fig(priceOf(it)) + ' دج' : 'بلا سعر'].filter(Boolean).join(' · ') }}</span></span></button></div></div>
                  <button v-if="f.lines.length > 1 || l.stock_role" type="button" class="lb-del" :aria-label="'حذف البند ' + (i + 1)" @click="dropLine(i)"><Icon name="x" :size="14"/></button></div>
                <div class="lb-f">
                  <label class="lb-c"><span>الوحدة</span><b v-if="l.stock_role" class="stock-unit">{{ uom(l.unit) }}</b><ListPicker v-else class="lb-in" :model-value="l.unit" :list="state.boot.units || []" list-key="units" noun="وحدة" title="الوحدات" with-calc @update:model-value="(v) => { const o = l.unit; if (v === o) return; if(pieceRoll(l) || (calcOf(l) !== unitOfName(v).calc && (l.material || l.montage))) changeProduction(l,''); l.unit = v; unitChanged(l, o); }"/></label>
                  <div v-if="calcOf(l) === 'area'" class="lb-c lb-measure lb-dimensions">
                    <label class="lb-c"><span>العرض ({{ sym(l) }})</span><input class="input lb-in num" :class="{miss: !(+l.width > 0)}" inputmode="decimal" v-model="l.width" :aria-label="'العرض ' + (i + 1)"></label>
                    <label class="lb-c"><span>الارتفاع ({{ sym(l) }})</span><input class="input lb-in num" :class="{miss: !(+l.height > 0)}" inputmode="decimal" v-model="l.height" :aria-label="'الارتفاع ' + (i + 1)"></label></div>
                  <label v-else-if="calcOf(l) === 'length'" class="lb-c lb-measure"><span>الطول ({{ sym(l) }})</span><input class="input lb-in num" :class="{miss: !(+l.length > 0)}" inputmode="decimal" v-model="l.length" :aria-label="'الطول ' + (i + 1)"></label>
                  <label class="lb-c"><span>{{ calcOf(l) === 'count' ? 'الكمية' : 'عدد القطع' }}</span><input class="input lb-in num" :class="{miss: !(+l.qty > 0)}" inputmode="decimal" data-qty v-model="l.qty"></label>
                  <label v-if="!worker" class="lb-c"><span>{{ isOffer ? 'سعر البيع للوحدة' : 'سعر الوحدة' }}</span><input data-amount inputmode="text" class="input lb-in num" v-model="l.rate" @input="l.auto = false" placeholder="لاحقًا"></label>
                  <div v-if="!worker && ((editing && l.text.trim()) || lineTotal(l) !== null || (l.rate !== '' && calcOf(l) !== 'count' && l.text.trim()))" class="lb-c lb-t"><span>المجموع</span><b v-if="lineTotal(l) !== null">{{ editing ? fig(lineTotal(l)) : money(lineTotal(l)) }}</b><em v-else-if="l.text.trim()" class="od-pending">{{ l.rate !== '' && calcOf(l) !== 'count' ? (calcOf(l) === 'area' ? 'أدخل المقاس' : 'أدخل الطول') : 'بلا سعر' }}</em></div>
                </div>
                <div v-if="l.stock_role && materialOf(l)" class="stock-status">
                  <button v-if="!ro && filled.length > 1 && stockPrice(l) && l.rate === ''" type="button" class="cl-link" @click="l.rate=stockPrice(l)">اعتماد {{ money(stockPrice(l)) }} للوحدة</button>
                  <span>المتاح {{ num(available(materialOf(l))) }} {{ uom(l.unit) }}</span>
                  <b :class="stockLeft(materialOf(l)) < 0 ? 'bad' : ''">بعد صرف الطلب {{ num(stockLeft(materialOf(l))) }}</b>
                </div>
                <div v-if="!worker && !ro && !l.stock_role && l.text.trim()" class="line-options">
                  <span v-if="calcOf(l) === 'area' && +l.width && +l.height">مساحة البيع {{ num(+l.width * +l.height * +l.qty) }} {{ l.unit }}</span>
                  <button type="button" class="cl-link" @click="openStock(l)">إضافة تشطيب</button>
                  <details v-if="!l.item_code && state.boot.can.prices || l.montage?.input?.studio">
                    <summary aria-label="خيارات البند">•••</summary>
                    <button v-if="!l.item_code && state.boot.can.prices" type="button" class="cl-link" @click="addToList(l)">إضافة إلى قائمة الأسعار</button>
                    <button v-if="l.montage?.input?.studio" class="cl-link" type="button" @click="l.montage = null">إزالة المخطط</button>
                  </details>
                </div>
                <template v-if="!worker && !ro && l.text.trim() && matKind(l)">
                  <div v-if="calcOf(l)==='count'" class="job-feed">
                    <label>طريقة الإنتاج
                      <select class="input" :value="pieceRoll(l)?'roll':'regular'" @change="changeProduction(l,$event.target.value)" :disabled="!!l.montage">
                        <option value="regular">ورق أو خدمة بالعدد</option><option value="roll">طباعة رولو بالقطعة</option>
                      </select>
                    </label>
                    <template v-if="pieceRoll(l) && !l.montage">
                      <label>طول السحب الكلي (م)<input class="input" type="number" step="0.001" min="0.001" placeholder="مثال 18" v-model="l.length"></label>
                      <small>اختر اللفّة وأدخل الطول شاملًا الفراغات، أو اعتمد المونتاج. يبقى البيع بالقطعة.</small>
                    </template>
                  </div>
                  <div v-if="state.boot.can.montage && (l.montage || !l.material || matKind(l) === 'roll' || paper(materialOf(l)))" class="montage-line-tools">
                    <button type="button" class="cl-btn sm" @click="startMontage(l, i, $event.currentTarget)"><Icon name="montage" :size="15"/>{{ l.montage ? 'راجع المونتاج' : 'المونتاج الذكي' }}</button>
                    <div v-if="validMontage(l)" class="approved-feed">
                      <b v-if="l.montage.kind === 'roll' && l.montage.length_mm && l.montage.input.sheet_width">سحب <bdi dir="ltr">{{ num(l.montage.input.sheet_width / 10) }} × {{ num(l.montage.length_mm / 10) }} cm</bdi> · {{ num(l.montage.consumed_m2 ?? l.montage.stock?.[0]?.need) }} م²</b>
                      <span v-else>{{ montageSummary(l.montage) }}</span>
                      <small v-if="pieceRoll(l)">للعميل {{ num(+l.qty) }} · الإنتاج {{ num(l.montage.qty) }} · زيادة {{ num(l.montage.qty-l.qty) }}</small>
                      <small v-if="l.montage.kind === 'roll'">{{ l.montage.item_name || l.montage.stock?.[0]?.item_name || materialOf(l)?.item_name }}<template v-if="l.montage.execution?.mode === 'outside'"> · عند المورد</template></small>
                    </div>
                    <span v-else-if="l.montage?.input" class="muted">يحتاج تحديث المونتاج.</span>
                  </div>
                  <small v-if="needsPrintStock(l)" class="muted">إذا كانت الطباعة من مخزون المطبعة، اربط الخامة أو اعتمد المونتاج لحساب الصرف.</small>
                  <button v-if="!validMontage(l) && !l.matOpen && !l.material" type="button" class="cl-link lb-matadd" @click="openMat(l)">اختيار الخامة</button>
                  <div v-else-if="!validMontage(l)" class="lb-mat">
                    <label class="lb-c"><span>المادة</span><select class="input lb-in" v-model="l.material" @change="l.per=1" @focus="openMat(l)" aria-label="المادة"><option value="">{{ matState.list ? 'بلا مادة' : 'جارٍ التحميل…' }}</option><option v-for="m in matChoices(l)" :key="m.item_code" :value="m.item_code">{{ m.item_name }}</option></select></label>
                    <label v-if="matKind(l) === 'sheet' && paper(materialOf(l)) && !validMontage(l)" class="lb-c lb-per"><span>في كل ورقة</span><input class="input lb-in num" inputmode="numeric" v-model="l.per"></label>
                    <span v-if="matInfo(l) && !validMontage(l)" class="lb-matinfo">عند تأكيد الصرف <b>{{ num(matInfo(l).need) }} {{ matInfo(l).unit }}</b><template v-if="!pieceRoll(l) && matInfo(l).waste"> (مع تالف {{ num(matInfo(l).waste) }}%)</template> · المتوفر {{ num(matInfo(l).has) }}
                      <b :class="matInfo(l).ok ? 'ok' : 'bad'">· {{ matInfo(l).ok ? 'يكفي' : 'لا يكفي، ينقص ' + num(matInfo(l).short) }}</b><template v-if="matInfo(l).cost"> · التكلفة ≈ {{ money(matInfo(l).cost) }}</template></span>
                    <span v-else-if="matKind(l) === 'roll' && materialOf(l)" class="lb-matinfo">رصيد الخامة <b>{{ num(materialOf(l).qty) }} {{ uom(materialOf(l).uom) }}</b></span>
                    <button v-if="!l.material" type="button" class="cl-link" @click="l.matOpen = false">إخفاء</button></div>
                  <div v-if="validMontage(l) && matInfo(l) && !matInfo(l).ok" class="lb-price low">المخزون المتوفر أقل من الكمية المطلوبة.</div>
                </template>
                <RollMontage v-if="!pieceRoll(l) && !validMontage(l) && matKind(l) === 'roll' && (l.material || (!editing && l.text.trim()))" :line="l" :grades="grades" :readonly="ro" @apply="(p) => { l.material = p.item_code; l.matOpen = true; l.montage = p; loadMats(); }" @clear="l.montage = null"/>
              </div></fieldset>
            <section v-if="canQuoteCost && (archive.length||archiveError||f.lines.some(l=>l.proof))" class="ns-advice">
              <b>المونتاج والتصميم</b>
              <template v-for="(l,i) in f.lines"><div v-if="l.proof">البند {{i+1}} · {{l.proof.image?'مع التصميم':'قالب بلا صورة'}} · سيُحفظ مع المستند
                <button type="button" class="cl-link" @click="l.proof=null">فصل المونتاج</button></div></template>
              <p v-if="archiveError" role="alert">{{archiveError}}</p>
              <div v-for="v in archive" :key="v.id+v.revision" class="btn-row">
                <button type="button" class="cl-btn" :disabled="archiveBusy" @click="reopen(v,$event.currentTarget)">فتح المونتاج · نسخة {{v.revision}}</button>
                <small>البند الأصلي {{v.line}} · {{v.title}} · {{v.art?'مع التصميم':'بدون صورة'}} · {{v.at.slice(0,16)}}</small>
              </div>
            </section>
            <template v-if="ro">
              <div v-for="(l, i) in f.lines" v-show="validMontage(l)" :key="l.row || i" class="montage-line-tools">
                <span v-if="validMontage(l)"><b>{{ l.text }}</b> · {{ montageSummary(l.montage) }}</span>
                <button v-if="validMontage(l) && l.montage?.input?.studio && state.boot.can.montage" type="button" class="cl-btn sm" @click="startMontage(l, i, $event.currentTarget, true)">عرض المخطط</button>
              </div>
            </template>
            <section v-if="stockPick && !ro" class="stock-find" aria-label="اختيار مادة"
                @keydown.esc.stop.prevent="closeStock" @keydown.down="moveStock($event,1)" @keydown.up="moveStock($event,-1)">
              <header><b>{{ stockPick.parent ? 'تشطيب لبند «' + stockPick.parent.text + '»' : 'إضافة صنف من المخزون' }}</b>
                <button type="button" class="cl-link" @click="closeStock">إغلاق</button></header>
              <div class="picker-search">
                <input id="stock-find" type="search" class="input" v-model="query" aria-label="بحث في المخزون" placeholder="الاسم أو الرمز أو المجموعة"
                  @keydown.enter.stop.prevent="matches.length === 1 && chooseStock(matches[0])">
                <label><input type="checkbox" v-model="inStock"> المتوفر فقط</label>
              </div>
              <p v-if="matState.error" class="bad" role="alert">{{ matState.error }} <button type="button" class="cl-link" @click="loadMats()">إعادة المحاولة</button></p>
              <p v-else-if="!matches.length" role="status">{{ matState.loading ? 'جارٍ تحميل المخزون…' : 'لا توجد أصناف مطابقة' }}</p>
              <div v-else class="stock-hits"><button v-for="m in matches" :key="m.item_code" type="button" @click="chooseStock(m)">
                <span><bdi>{{ m.item_name }}</bdi> <small v-if="m.item_code !== m.item_name"><bdi>{{ m.item_code }}</bdi></small></span>
                <small :class="{bad:available(m)<=0}">{{ available(m)>0 ? num(available(m)) + ' ' + uom(m.uom) : 'غير متوفر' }}</small>
              </button></div>
              <footer v-if="matches.length" class="m">{{ matches.length }} نتيجة · تنقّل بالأسهم واضغط Enter للاختيار</footer>
            </section>
            <div v-if="!ro" class="od-add"><button type="button" class="od-addb" @click="addLine"><Icon name="plus" :size="16"/>بند جديد</button><span class="spacer"></span>
              <template v-if="popular.length"><span class="m">الأكثر طلبًا:</span><button v-for="it in popular" :key="it.item_code" type="button" class="od-sug" @click="addFrom(it)">{{ it.item_name }}</button></template></div>
            <div v-if="!worker && editing" class="od-totals"><div class="od-tbox">
              <div><span>{{ taxRate ? 'المجموع خارج الرسم' : 'مجموع البنود المسعّرة' }}</span><span class="num">{{ money(priced) }}</span></div>
              <template v-if="taxRate"><div><span>TVA {{ taxRate }}%</span><span class="num">{{ money(tax) }}</span></div>
                <div><span>المجموع مع الرسم</span><span class="num">{{ money(gross) }}</span></div></template>
              <div v-if="unpriced - noSize > 0"><span>بنود بلا سعر</span><span>{{ unpriced - noSize }}</span></div>
              <div v-if="noSize"><span>بنود ينقصها المقاس أو الكمية</span><span class="warn">{{ noSize }}</span></div>
              <div v-if="editing && paid > 0.005"><span>المدفوع</span><span class="num od-ok">− {{ money(paid) }}</span></div>
              <div v-else-if="!editing && advanceValue > 0"><span>التسبيق</span><span class="num od-ok">− {{ money(advanceValue) }}</span></div>
              <div v-if="!unpriced" class="od-g-row"><span>الباقي على العميل</span><span class="num">{{ money(Math.max(0, remain)) }}</span></div></div></div>
          </section>

          <div class="od-secbar" role="group" aria-label="أقسام إضافية">
            <button v-for="k in (isOffer ? ['desc'] : editing && ed && state.boot.can.finance ? ['desc', 'ck', 'files', 'cost'] : ['desc', 'ck', 'files'])" :key="k" type="button" class="od-sec" :data-guide-section="k" :class="{on: isOpen(k), has: secHas(k)}" :aria-pressed="isOpen(k)" @click="toggleSec(k)">
              <Icon :name="isOpen(k) ? 'down' : 'plus'" :size="13"/>{{ secLabel(k) }}</button></div>
          <section v-if="isOpen('desc')" class="od-card"><div class="od-ch"><Icon name="file" :size="18"/><b>الوصف</b><button type="button" class="od-fold" aria-label="طي الوصف" title="طي (يبقى المحتوى)" @click="secOpen.desc = false"><Icon name="x" :size="14"/></button><span class="m od-r hint">يظهر في البون والعرض إن فُعّل في الإعدادات</span></div>
            <div class="od-pad"><textarea class="input od-desc" v-model="f.description" rows="3" placeholder="المقاسات، الورق، الكمية، ملاحظات العميل…" aria-label="الوصف"></textarea></div></section>

          <section v-if="!isOffer && isOpen('ck')" class="od-card"><div class="od-ch"><Icon name="check" :size="18"/><b>قائمة المهام</b><button type="button" class="od-fold" aria-label="طي قائمة المهام" title="طي (يبقى المحتوى)" @click="secOpen.ck = false"><Icon name="x" :size="14"/></button><span v-if="f.checklist.length" class="m">{{ f.checklist.filter((c) => c.done).length }} / {{ f.checklist.length }}</span>
              <span class="od-r od-pop-host"><button type="button" class="cl-link" @click.stop="openCkTpls">من قالب ▾</button>
                <div v-if="ckTpls" class="tm-pop od-pop" data-guide-window="checklist-template" @click.stop><button v-for="tp in ckTpls" :key="tp.title" type="button" class="tm-pop-row" @click="useCkTpl(tp)">{{ tp.title }} <span class="m">· {{ tp.items.length }}</span></button>
                  <span v-if="!ckTpls.length" class="m tm3-hint">لا قوالب بعد.</span>
                  <button v-if="f.checklist.length" type="button" class="tm-pop-row" @click="ckTpls = null; saveCkTpl()">+ احفظ هذه القائمة كقالب</button></div></span></div>
            <div class="od-pad od-ck">
              <div v-for="(c, i) in f.checklist" :key="i" class="od-ck-row"><button type="button" class="od-box" :class="{on: c.done}" :aria-pressed="!!c.done" :aria-label="'إنجاز ' + c.text" @click="c.done = c.done ? 0 : 1">{{ c.done ? '✓' : '' }}</button>
                <input class="input lb-in" :class="{done: c.done}" v-model="c.text" :aria-label="'مهمة ' + (i + 1)"><button type="button" class="lb-del" :aria-label="'حذف ' + c.text" @click="f.checklist.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
              <input class="input lb-in" v-model="newItem" placeholder="+ مهمة جديدة ثم Enter" aria-label="مهمة جديدة" @keydown.enter.prevent="addItem"></div></section>

          <section v-if="!isOffer && isOpen('files')" class="od-card" data-guide-attachments><div class="od-ch"><Icon name="image" :size="18"/><b>المرفقات</b><button type="button" class="od-fold" aria-label="طي المرفقات" title="طي (يبقى المحتوى)" @click="secOpen.files = false"><Icon name="x" :size="14"/></button><span v-if="uploading" class="m">جارٍ الرفع…</span>
              <span class="od-r btn-row"><label class="cl-btn sm"><Icon name="image" :size="14"/>تصوير<input type="file" accept="image/*" capture="environment" class="sr-only" @change="onFiles"></label>
                <label class="cl-btn sm"><Icon name="plus" :size="14"/>إضافة<input ref="fileIn" type="file" multiple class="sr-only" @change="onFiles"></label></span></div>
            <div class="od-pad">
              <div v-if="!editing && queued.length" class="od-files"><span v-for="(q, i) in queued" :key="i" class="od-file" :class="{cover: f.coverIdx === i}"><span class="ellipsis">{{ q.name }}</span>
                  <span class="od-file-acts"><button v-if="isImg({file_name: q.name})" type="button" class="cl-link" @click="f.coverIdx = f.coverIdx === i ? -1 : i; f.cover_color = ''">{{ f.coverIdx === i ? '✓ الغلاف' : 'غلاف' }}</button>
                    <button type="button" class="cl-link bad" @click="queued.splice(i, 1); if (f.coverIdx === i) f.coverIdx = -1; else if (f.coverIdx > i) f.coverIdx--">إزالة</button></span></span>
                <span class="m hint">تُرفع عند حفظ الطلب.</span></div>
              <div v-if="!editing" class="od-cover"><span class="m">لون الغلاف:</span><button v-for="c in COVER_COLORS" :key="c" type="button" class="bs-sw" :style="{background: c}" :aria-pressed="f.coverIdx < 0 && f.cover_color === c" :aria-label="'لون ' + c" @click="f.cover_color = f.cover_color === c ? '' : c; f.coverIdx = -1"></button>
                <button v-if="f.cover_color || f.coverIdx >= 0" type="button" class="cl-link" @click="f.cover_color = ''; f.coverIdx = -1">بلا غلاف</button></div>
              <div v-if="editing && files.length" class="od-files">
                <div v-for="x in files" :key="x.name" class="od-file" :class="{img: isImg(x), cover: ed.cover === x.file_url, final: ed.final === x.file_url}">
                  <a :href="x.file_url" target="_blank" rel="noopener" class="od-thumb"><img v-if="isImg(x)" :src="x.file_url" alt=""><Icon v-else name="file" :size="22"/></a>
                  <span class="ellipsis" :title="x.file_name">{{ x.file_name }}</span>
                  <span class="od-file-acts"><button v-if="isImg(x)" type="button" class="cl-link" @click="cardSet(ed.cover === x.file_url ? {cover: ''} : {cover: x.file_url})">{{ ed.cover === x.file_url ? 'إزالة الغلاف' : 'غلاف' }}</button>
                    <button type="button" class="cl-link" @click="cardSet({final: ed.final === x.file_url ? '' : x.file_url})">{{ ed.final === x.file_url ? '✓ نهائي' : 'نهائي' }}</button>
                    <button type="button" class="cl-link bad" @click="delFile(x)">حذف</button></span></div></div>
              <span v-if="(editing ? !files.length : !queued.length)" class="m">لا مرفقات.<span class="hint"> أضف الشعار أو ملف التصميم أو صورة من الحاسوب.</span></span>
              <div v-if="editing && ed" class="od-meta"><div class="od-cover"><span class="od-k">الغلاف</span><button v-for="c in COVER_COLORS" :key="c" type="button" class="bs-sw" :style="{background: c}" :aria-pressed="!ed.cover && ed.cover_color === c" :aria-label="'لون ' + c" @click="cardSet({cover: '', cover_color: c})"></button>
                <button type="button" class="bs-sw none" :aria-pressed="!ed.cover && !ed.cover_color" title="بلا غلاف" aria-label="بلا غلاف" @click="cardSet({cover: '', cover_color: ''})"></button></div>
              <div v-if="ed.folder" class="od-folder"><span class="od-k">المجلد</span><div class="od-path"><code dir="ltr" :title="ed.folder">{{ ed.folder }}</code><button type="button" class="od-pbtn" title="نسخ المسار" @click="copyPath">نسخ</button><a class="od-pbtn pri" :href="folderLink(ed.folder)" title="يفتح المجلد في مستكشف Windows" @click="folderHint">فتح المجلد</a></div></div></div></div></section>

          <section v-if="editing && ed && canQuoteCost && isOpen('cost')" class="od-card"><div class="od-ch"><Icon name="calc" :size="18"/><b>التكلفة</b><button type="button" class="od-fold" aria-label="طي التكلفة" title="طي" @click="secOpen.cost = false"><Icon name="x" :size="14"/></button><span class="m od-r">للمدير فقط</span></div>
            <div class="od-pad"><CostSection :name="ed.name" :key="ed.name" :units="billable" :selling="unpriced?null:priced" @use-price="acceptPrice"/></div></section>
        </div>

        <aside class="od-side">
          <section v-if="isOffer" class="od-card r3-sum"><div class="od-ch"><Icon name="file" :size="18"/><b>ملخص عرض السعر</b></div>
            <div class="od-pad"><div v-if="offer" class="r3-sl"><span>صالح إلى</span><b>{{ date(offer.valid_till) }}</b></div>
              <div class="r3-sl"><span>المجموع خارج الرسم</span><b>{{ money(priced) }}</b></div>
              <div v-if="taxRate" class="r3-sl"><span>TVA {{ taxRate }}%</span><b>{{ money(tax) }}</b></div>
              <div class="r3-tot"><span>{{ unpriced ? 'مجموع البنود المسعّرة' : 'الإجمالي للعميل' }}</span><b>{{ filled.length > unpriced ? money(gross) : '—' }}</b></div>
              <div v-if="unpriced" class="r3-sl warn">{{ unpriced }} من البنود تحتاج سعرًا أو مقاسًا</div></div></section>
          <section v-if="!editing && canQuoteCost && canChangeOffer" class="od-card quote-cost"><div class="od-ch"><Icon name="calc" :size="18"/><b>التكلفة والتسعير</b></div>
            <div class="od-pad">
              <p v-if="costBusy" role="status">جارٍ حساب التكلفة…</p>
              <div v-if="costError" class="alert error" role="alert">{{ costError }}</div>
              <template v-if="quoteCost">
                <div v-if="direct !== null" class="r3-sl"><span>التكلفة المباشرة</span><b>{{ money(direct) }}</b></div>
                <div v-if="operating !== null" class="r3-sl"><span>التشغيل ({{ quoteCost.overhead }}٪)</span><b>{{ money(operating) }}</b></div>
                <div v-if="operating !== null" class="r3-sl production-total"><span>تكلفة الإنتاج المقدّرة</span><b>{{ money(estimate) }}</b></div>
                <div v-if="setupMissing" class="m">أكمل تجهيز الأوفست في إعدادات التسعير، أو أدخل صفرًا إذا كان مشمولًا.</div>
                <div v-if="quoteCost.ink_pending" class="m">التقدير جزئي حتى تكتمل دورة الحبر.</div>
                <div v-if="quoteCost.overhead == null" class="m">حدّد نسبة التشغيل في إعدادات التسعير لإكمال التقدير.</div>
                <template v-if="recommended !== null && !quoteCost.ink_pending && operating !== null">
                  <div class="r3-sl"><span>المقترح بهامش {{ margin }}٪</span><b>{{ money(recommended) }}</b></div>
                  <div v-if="profit !== null" class="r3-sl profit-line" :class="profit < 0 ? 'bad' : priced >= recommended ? 'ok' : ''"><span>الربح التقديري</span><b>{{ money(profit) }}</b></div>
                  <small v-if="profit !== null && profit >= 0 && priced < recommended">دون هامش الربح المستهدف</small>
                  <button v-if="unitSuggestion && filled[0].rate === ''" type="button" class="cl-btn sm use-suggested" @click="applySuggestion">اعتماد {{ money(unitSuggestion) }} للوحدة</button>
                </template>
                <p v-if="profit !== null && profit < 0" class="alert warn">سعر البيع أقل من التكلفة المحسوبة بمقدار {{ money(-profit) }}.</p>
                <p v-if="unknownCosts.length" class="alert warn">التكلفة غير مكتملة. راجع {{ unknownCosts.join('، ') }}.</p>
                <details class="cost-breakdown">
                  <summary>تفاصيل الاستهلاك</summary>
                  <dl class="quote-cost-lines"><div v-for="(r, i) in quoteCost.materials" :key="i">
                    <dt>{{ r.name }}<small class="m">{{ num(r.qty) }} {{ r.uom }}<template v-if="r.purchase_date"> · شراء {{ date(r.purchase_date) }}</template><template v-else-if="r.valuation"> · تقييم المخزون</template></small></dt>
                    <dd>{{ r.amount === null ? 'السعر غير مسجّل' : money(r.amount) }}</dd>
                  </div></dl>
                  <div v-if="extra !== '' && +extra > 0">تجهيز وإضافات · {{ money(extra) }}</div>
                  <div v-else-if="extra === '' && quoteCost.setup_suggestion != null">تجهيز الأوفست التلقائي · {{ money(quoteCost.setup_suggestion) }}</div>
                  <button type="button" class="cl-link" :disabled="costBusy" @click="calculateCost">تحديث التكلفة</button>
                </details>
                <details class="cost-breakdown pricing-controls">
                  <summary>إعدادات التسعير</summary>
                  <small class="m">تُحسب نسبة التشغيل من التكلفة المباشرة. هامش الربح من سعر البيع قبل الرسم.</small>
                  <div class="quote-inputs">
                    <label for="quote-margin">هامش الربح (%)</label><input id="quote-margin" class="input" v-model="margin" @input="marginEdited=true" type="number" min="0" max="99.9" step="any">
                  </div>
                  <div v-if="hasOffset || extra !== ''" class="quote-inputs">
                    <label for="quote-setup">تجهيز وإضافات الطلب (دج)</label><input id="quote-setup" :placeholder="quoteCost.setup_suggestion != null ? 'تلقائي · '+num(quoteCost.setup_suggestion) : ''" class="input" type="number" min="0" step="0.01" v-model="extra">
                  </div>
                  <div class="quote-inputs"><label for="overhead-rate">تشغيل المطبعة (%)</label>
                    <input id="overhead-rate" v-model="overheadInput" :placeholder="String(quoteCost.overhead ?? 'غير محدد')" class="input" type="number" min="0" max="1000" step="any"></div>
                  <button type="button" class="cl-link" @click="historyLoad">تحليل آخر 3 أشهر مكتملة</button>
                  <div v-if="history" class="m">الكراء والطاقة والصيانة والاتصالات والرواتب غير المرتبطة بطلبات {{ money(history.expenses) }} مقابل صرف خامات {{ money(history.base) }}.
                    <button v-if="history.rate != null" type="button" class="cl-link" @click="overheadInput=history.rate">استخدام {{ history.rate }}٪</button><span v-else>بيانات غير كافية.</span>
                  </div>
                  <button v-if="overheadInput !== ''" type="button" class="cl-btn sm" :disabled="costBusy" @click="saveOperating">حفظ التشغيل للمطبعة</button>
                </details>
              </template>
              <button v-else-if="!costBusy" type="button" class="cl-link" :disabled="!filled.length" @click="calculateCost">حساب التكلفة</button>
            </div></section>
          <template v-if="!isOffer">
          <section v-if="!editing && !worker" class="od-card r3-sum"><div class="od-ch"><b>ملخص الطلب</b></div><div class="od-pad">
            <div class="r3-sl"><span>{{ !filled.length ? 'لا بنود بعد' : filled.length === 1 ? 'بند واحد' : filled.length + ' بنود' }}{{ filled.length > unpriced && taxRate ? ' خارج الرسم' : '' }}</span><b v-if="filled.length > unpriced" class="num">{{ money(priced) }}</b></div>
            <div v-if="taxRate && filled.length > unpriced" class="r3-sl"><span>الرسم <bdi dir="ltr">{{ taxRate }}%</bdi></span><b class="num">{{ money(tax) }}</b></div>
            <div v-if="unpriced - noSize > 0" class="r3-sl"><span>بنود بلا سعر</span><b>{{ unpriced - noSize }}</b></div>
            <div v-if="noSize" class="r3-sl warn"><span>ينقصها المقاس أو الكمية</span><b>{{ noSize }}</b></div>
            <div class="r3-sl"><span>التسليم</span><b>{{ f.due ? dueWord(f.due) : 'بلا موعد' }}</b></div>
            <div v-if="advanceValue > 0" class="r3-sl"><span>التسبيق</span><b class="num">− {{ money(advanceValue) }}</b></div>
            <template v-if="filled.length > unpriced || advanceValue > 0">
              <div class="r3-tot"><span>{{ unpriced ? 'مجموع البنود المسعّرة' : 'الإجمالي' }}</span><b class="num">{{ filled.length > unpriced ? money(gross) : '—' }}</b></div>
              <div v-if="!unpriced && filled.length" class="r3-sl" :class="{bad: remain < -0.005}"><span>{{ remain < -0.005 ? 'التسبيق يتجاوز الإجمالي بمقدار' : 'الباقي بعد التسبيق' }}</span><b class="num">{{ money(Math.abs(remain)) }}</b></div></template></div></section>
          <section class="od-card"><div class="od-ch"><Icon name="calendar" :size="18"/><b>التسليم</b></div><div class="od-pad">
            <div class="bd-chips od-due-chips"><button v-for="c in dueChips" :key="c[1]" type="button" class="bd-chip" :aria-pressed="f.due === isoIn(c[1])" @click="f.due = isoIn(c[1])">{{ c[0] }}</button></div>
            <button type="button" class="cl-link od-nodue" :class="{on: !f.due}" @click="f.due = ''; f.due_time = ''">{{ f.due ? 'بلا موعد' : 'بلا موعد ✓' }}</button>
            <div class="od-due"><input type="date" class="input" v-model="f.due" :min="editing ? null : isoIn(0)" aria-label="تاريخ التسليم"><input v-if="editing" type="time" class="input od-time" v-model="f.due_time" aria-label="الساعة"></div>
            <span v-if="editing && f.due && daysFromToday(f.due) < 0 && !(ed && ed.per_delivered >= 100)" class="od-late">متأخر {{ -daysFromToday(f.due) }} {{ -daysFromToday(f.due) <= 10 ? 'أيام' : 'يومًا' }}</span>
            <div v-if="editing && ed" class="cl-fgroup"><span>العمود</span><ListPicker v-model="f.column" :list="boardCols" value-key="id" noun="عمود" :adapter="colAd" :is-disabled="colOff" move-note="طلباته تنتقل إلى"/></div>
            <div v-if="startColumns.length && !editing" class="cl-fgroup" :class="{'od-miss': miss.column && !f.column}"><span>يبدأ في عمود <b class="od-req">*</b></span><ListPicker id="qo-column" v-model="f.column" :list="startColumns" value-key="id" noun="عمود" placeholder="اختر العمود" :adapter="colAd" move-note="طلباته تنتقل إلى"/>
              <em v-if="miss.column && !f.column" class="od-misstxt">اختر العمود الذي يبدأ فيه الطلب</em></div></div></section>
          <section v-if="editing && ed && !worker" class="od-card"><div class="od-ch"><Icon name="wallet" :size="18"/><b>المال</b><span class="m od-r">{{ ed.price_pending ? 'السعر غير محدد' : 'المجموع ' + money(ed.grand_total) }}</span></div><div class="od-pad">
            <div v-if="ed.price_pending" class="od-money"><span class="m">يُحدد المستحق بعد تسعير كل البنود</span><b>بلا سعر</b></div>
            <div v-else class="od-money"><span class="m">{{ ed.grand_total - ed.paid > 0.005 ? 'الباقي' : 'دُفع بالكامل' }}</span><b :class="{bad: ed.grand_total - ed.paid > 0.005}">{{ money(Math.max(0, ed.grand_total - ed.paid)) }}</b></div>
            <div v-if="!ed.price_pending" class="tm-paybar"><span :style="{width: Math.min(100, ed.grand_total ? ed.paid / ed.grand_total * 100 : 0) + '%'}"></span></div>
            <span class="m">المدفوع: {{ money(ed.paid) }}</span>
            <button v-if="state.boot.can.payment && !ed.price_pending && ed.grand_total - ed.paid > 0.005" type="button" class="cl-btn primary" data-g="card-pay" @click="payNow">استلمت دفعة</button>
                      <span v-if="state.boot.can.order && !worker" class="od-pop-host od-docs"><button type="button" class="cl-btn od-docbtn" :aria-expanded="hdPop === 'docs'" @click.stop="hdPop = hdPop === 'docs' ? null : 'docs'"><Icon name="file" :size="16"/>المستندات<Icon name="down" :size="14"/></button>
            <div v-if="hdPop === 'docs'" class="tm-pop od-pop mx-pop" data-guide-window="order-docs" @click.stop>
              <div class="mx-quick">
                <button type="button" :disabled="unpriced > 0" @click="quoteDoc('devis')"><Icon name="file" :size="18"/>عرض سعر</button>
                <button type="button" :disabled="unpriced > 0" @click="quoteDoc('proforma')"><Icon name="file" :size="18"/>Pro forma</button>
                <a target="_blank" rel="noopener" :href="pdfUrl('Sales Order', ed.name, 'الورشة — عربي')" @click="hdPop = null"><Icon name="printer" :size="18"/>بون الطلب</a></div>
              <span v-if="unpriced > 0" class="m tm3-hint hint">سعّر كل البنود لإصدار عرض السعر أو Pro forma.</span>
              <div class="tm-pop-lang"><span>لغة المستند</span><button type="button" :class="{on: !state.pdfLang}" @click="state.pdfLang = ''">حسب العميل</button><button type="button" :class="{on: state.pdfLang === 'ar'}" @click="state.pdfLang = 'ar'">العربية</button><button type="button" :class="{on: state.pdfLang === 'fr'}" @click="state.pdfLang = 'fr'">Français</button></div>
              <div v-if="editing && state.boot.can.deliver && !ed.price_pending && !(ed.per_delivered >= 100)" class="mx-grp"><span class="mx-gh">التسليم</span>
                <button type="button" class="tm-pop-row mx-row" @click="hdPop = null; state.sheet = {type: 'partial', order: ed.name, title: f.subject || ed.title}"><Icon name="check" :size="15"/><span class="mx-t"><b>تسليم جزء من الطلب</b><small>يُصدر بون تسليم وفاتورة للجزء المسلَّم فقط</small></span></button></div>
              <template v-if="state.boot.role === 'manager' && editing">
                <div v-if="correctionDocs.length" class="mx-grp"><span class="mx-gh">المستندات المسجّلة</span>
                  <button v-for="doc in correctionDocs" :key="doc.name" type="button" class="tm-pop-row mx-row" @click="correctCard(doc.kind, doc.name)">
                    <Icon name="edit" :size="15"/><span class="mx-t"><b>تصحيح {{ doc.title }}</b><small><bdi>{{ doc.name }}</bdi> · {{ date(doc.posting_date) }}</small></span></button></div>
                <div class="mx-grp"><span class="mx-gh">بعد التسليم</span>
                  <button type="button" class="tm-pop-row mx-row" @click="hdPop = null; state.sheet = {type: 'return', order: ed.name, title: f.subject || ed.title}"><Icon name="back" :size="15"/><span class="mx-t"><b>إرجاع / فاتورة دائنة</b><small>يُنقص دين العميل بقيمة المُرجَع</small></span></button></div>
                <div class="mx-foot"><button type="button" class="tm-pop-row mx-row tm3-danger" @click="hdPop = null; state.sheet = {type: 'cancel', order: ed.name, title: f.subject || ed.title}"><Icon name="x" :size="15"/><span class="mx-t"><b>إلغاء الطلب</b><small>تراجع العميل: تُعرض عليك قبل التأكيد كل الآثار</small></span></button></div></template></div></span>
            <button v-if="ed.materials_pending" type="button" class="cl-btn sm" @click="materials">مراجعة المواد وصرفها</button></div></section>

          <section v-else-if="state.boot.can.payment" class="od-card"><div class="od-ch"><span v-if="editing" class="r3-k">4</span><b>التسبيق</b></div><div class="od-pad">
            <div class="unit-wrap"><input data-amount inputmode="text" id="qo-adv" class="input num" v-model="f.advance" placeholder="0" aria-label="التسبيق"><span class="u">دج</span></div>
            <div v-if="advanceValue > 0" class="bd-chips"><button v-for="m in state.boot.modes" :key="m.value" type="button" class="bd-chip" :aria-pressed="f.mode === m.value" @click="f.mode = m.value">{{ m.label }}</button></div></div></section>
          <section class="od-card"><div class="od-ch"><Icon name="users" :size="18"/><b>من يعمل عليه؟</b></div><div class="od-pad">
            <template v-if="editing"><button v-for="p in state.boot.team" :key="p" type="button" class="od-person" :aria-pressed="members.includes(p)" @click="flipMember(p)"><Avatar :name="p" :size="28"/><span style="flex:1">{{ p }}</span><span v-if="members.includes(p)" class="tm-tick">✓</span></button></template>
            <button v-else v-for="p in state.boot.team" :key="p" type="button" class="od-person" :aria-pressed="f.assignee === p" @click="f.assignee = f.assignee === p ? '' : p"><Avatar :name="p" :size="28"/><span style="flex:1">{{ p }}</span><span v-if="f.assignee === p" class="tm-tick">✓</span></button>
            <a v-if="!state.boot.team.length" href="/atelier/team" class="m" @click.prevent="go('/team')">أضف أسماء الفريق أولًا</a></div></section>
          <section v-if="boardStatuses.length || boardLabels.length || canTag" class="od-card" :class="{'od-miss': miss.status && !f.status.length && !editing}"><div class="od-ch"><Icon name="tag" :size="18"/><b>الحالات</b><b v-if="!editing && boardStatuses.length" class="od-req">*</b>
              <em v-if="miss.status && !f.status.length && !editing" class="od-misstxt od-r">اختر حالة واحدة على الأقل</em></div><div class="od-pad">
            <template v-for="grp in [['statuses', boardStatuses, f.status, 'حالة'], ['labels', boardLabels, f.labels, 'وسم']]" :key="grp[0]">
              <div v-if="grp[0] === 'labels' && (boardLabels.length || canTag)" class="od-sub od-tagh">الوسوم</div>
              <div class="od-opts2" :class="'od-k-' + grp[0]"><span v-for="x in grp[1]" :key="x.id" class="od-o2"><button type="button" class="od-o2b" :aria-pressed="grp[2].includes(x.id)" @click="flip(grp[2], x.id)"><i :style="{background: x.color}"></i>{{ x.name }}</button>
                <template v-if="canTag"><button type="button" class="lp-ed" :aria-label="'تعديل ' + x.name" title="تعديل" @click="editTag(grp[0], x)"><Icon name="edit" :size="13"/></button><button type="button" class="lp-ed lp-rm" :aria-label="'حذف ' + x.name" title="حذف" @click="editTag(grp[0], x); delTag()"><Icon name="trash" :size="13"/></button></template></span></div>
              <form v-if="tagEdit && tagEdit.kind === grp[0]" class="od-tagedit" @submit.prevent="saveTag">
                <b>{{ tagEdit.id ? 'تعديل «' + grp[1].find((y) => y.id === tagEdit.id)?.name + '»' : grp[3] + ' جديد' + (grp[0] === 'statuses' ? 'ة' : '') }}</b>
                <input class="input" v-model="tagEdit.name" aria-label="الاسم" placeholder="الاسم">
                <div class="lp-sw" role="group" aria-label="اللون"><button v-for="c in BOARD_COLORS" :key="c" type="button" :aria-pressed="tagEdit.color === c" :aria-label="c" :style="{background: c}" @click="tagEdit.color = c"></button></div>
                <div class="btn-row lp-btns"><button v-if="tagEdit.id" type="button" class="cl-btn sm lp-del" :disabled="tagBusy" @click="delTag">حذف</button><span class="spacer"></span><button type="button" class="cl-btn sm" @click="tagEdit = null">إلغاء</button><button type="submit" class="cl-btn sm primary" :disabled="tagBusy || !tagEdit.name.trim()">حفظ</button></div></form>
              <div v-if="canTag" class="od-tagbar"><button type="button" class="cl-link" @click="editTag(grp[0], null)">+ {{ grp[3] }} {{ grp[0] === 'statuses' ? 'جديدة' : 'جديد' }}</button></div>
            </template></div></section>
          <section v-if="editing && ed" class="od-card"><div class="od-ch"><Icon name="msg" :size="18"/><b>التعليقات والنشاط</b></div><div class="od-pad">
            <form class="od-comment" @submit.prevent="addComment"><textarea class="input od-desc" v-model="comment" rows="2" placeholder="اكتب تعليقًا… (Ctrl + Enter للحفظ)" aria-label="تعليق" @keydown.ctrl.enter.prevent.stop="addComment"></textarea>
              <button v-if="comment.trim()" type="submit" class="cl-btn primary sm">حفظ التعليق</button></form>
            <div class="od-acts"><div v-for="a in (allActs ? ed.activity : ed.activity.slice(0, 3))" :key="a.name" class="od-act"><Avatar :name="a.by" :size="26"/>
              <div style="flex:1;min-width:0"><b>{{ a.by }}</b> <span v-if="a.comment_type !== 'Comment'">{{ a.content }}</span>
                <div v-if="a.comment_type === 'Comment'" class="tm3-bubble" v-html="a.content"></div><div class="m">{{ ago(a.creation) }}</div></div></div>
              <span v-if="!ed.activity.length" class="m">لا نشاط بعد.</span>
              <button v-if="ed.activity.length > 3" type="button" class="cl-link" @click="allActs = !allActs">{{ allActs ? 'عرض الأحدث فقط' : 'عرض الكل (' + ed.activity.length + ')' }}</button></div></div></section>
          </template>
        </aside>
      </div>
      <footer class="od-ft">
        <button v-if="editing && worker && nextStage && ed && ed.can_edit" type="button" class="cl-btn primary od-btn" @click="f.column = nextStage.id">انقل إلى: {{ nextStage.name }}</button>
        <button v-if="editing" type="button" class="cl-btn od-btn" :class="{primary: !(worker && nextStage && ed && ed.can_edit)}" @click="closeEdit">إغلاق</button>
        <div v-else-if="isOffer" class="od-actions btn-row quote-actions">
          <template v-if="offerPreview"><button type="button" class="cl-btn od-btn" @click="offerPreview = false">رجوع إلى العرض</button><a class="cl-btn primary od-btn" :href="quoteLink + '&download=1'" download>تنزيل PDF</a></template>
          <template v-else>
            <button v-if="canChangeOffer" type="submit" class="cl-btn primary od-btn" :disabled="saving || (!!offer && !offerDirty && !offerExpired)">{{ saving ? 'جارٍ الحفظ…' : offerExpired ? 'تجديد صلاحية العرض' : 'حفظ عرض السعر' }}</button>
            <button v-if="offer" type="button" class="cl-btn od-btn" :disabled="saving || (canChangeOffer && offerDirty)" @click="offerPreview = true">معاينة المستند</button>
            <button v-if="offer?.order" type="button" class="cl-btn od-btn" @click="$emit('close'); go('/orders/' + encodeURIComponent(offer.order))">افتح البون</button>
            <button v-else-if="offer && canChangeOffer" type="button" class="cl-btn od-btn" :disabled="saving || offerDirty || offerExpired" @click="offerAction('convert_sales_offer', 'تحويل عرض السعر المحفوظ إلى بون طلب بالسعر المعتمد؟')">تحويل إلى بون</button>
            <details v-if="offer && canChangeOffer && (offer.can_undo || offer.can_delete)" class="quote-more"><summary class="cl-btn od-btn">المزيد</summary><div class="cl-pop cl-menu">
              <button v-if="offer.can_undo" type="button" :disabled="saving" @click="offerAction('undo_sales_offer', 'استعادة آخر نسخة محفوظة من هذا العرض؟')">استعادة آخر نسخة</button>
              <button v-if="offer.can_delete" type="button" :disabled="saving" @click="offerAction('delete_sales_offer', 'حذف عرض السعر؟')">حذف عرض السعر</button></div></details>
            <button type="button" class="cl-btn od-btn" :disabled="saving" @click="cancelNew">إغلاق</button>
          </template></div>
        <div v-else class="od-actions btn-row"><button type="submit" class="cl-btn primary od-btn" :disabled="saving" title="Ctrl + Enter">{{ saving ? 'جارٍ الحفظ…' : 'حفظ الطلب' }}</button>
          <button type="button" class="cl-btn od-btn" :disabled="saving" @click="save(true)">حفظ وفتح البطاقة</button>
          <button type="button" class="cl-btn od-btn" title="Esc" @click="cancelNew">إلغاء</button></div>
        <div v-if="error" class="alert error od-err" role="alert">{{ error }}</div>
        <span v-if="editing" class="spacer"></span>
        <div v-if="!editing && !worker && !offerPreview && !offer && filled.length && !error" class="order-readout" role="status">
          <button v-if="unpriced" class="cl-link" type="button" @click="reviewLine">مراجعة البنود غير المكتملة ({{ unpriced }})</button>
          <template v-else><span>{{ isOffer ? 'إجمالي العرض' : 'إجمالي الطلب' }}</span><b class="num">{{ money(gross) }}</b>
            <template v-if="!isOffer && advanceValue > 0 && remain >= 0"><span>الباقي</span><b class="num">{{ money(remain) }}</b></template>
          </template>
        </div>
        <span v-else-if="!editing && !isOffer && !error" class="m od-kb">Ctrl Enter للحفظ · Esc للإلغاء</span>
      </footer>
    </form>
    </div>

    <div v-else class="bd-form">
      <div class="bd-ph"><div><h2>{{ o.atelier_subject || o.name }}</h2><a class="m" :href="'/atelier/customers?c=' + encodeURIComponent(o.customer)" @click.prevent="go('/customers?c=' + encodeURIComponent(o.customer))">{{ o.customer_name }}</a></div>
        <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="$emit('close')"><Icon name="x"/></button></div>
      <div class="bd-tags"><button v-for="q in QUICK_TAGS" :key="q[0]" type="button" class="qtag" :class="['tg-' + q[1], {on: (o.tags||[]).includes(q[0])}]" :aria-pressed="(o.tags||[]).includes(q[0])" :disabled="busy" @click="toggleTag(q[0])">{{ (o.tags||[]).includes(q[0]) ? '✓ ' : '' }}{{ q[0] }}</button></div>
      <div v-if="o.price_pending" class="bd-box warn"><label for="op-price" class="strong">لم يُحدَّد السعر بعد</label>
        <div class="row" style="gap:8px"><div class="unit-wrap" style="flex:1"><input data-amount inputmode="text" id="op-price" class="input num" v-model="price" placeholder="0"><span class="u">دج</span></div><button type="button" class="cl-btn primary" :disabled="busy" @click="setPrice">حفظ</button></div></div>
      <div v-else class="bd-sums">
        <div><span class="m">السعر</span><span class="money strong">{{ money(o.grand_total) }}</span></div>
        <div><span class="m">دفع</span><span class="money">{{ money(o.paid) }}</span></div>
        <div><span class="m">الباقي</span><span class="money strong" :class="{'bd-late': left > 0.005}">{{ money(left) }}</span></div>
      </div>
      <div class="bd-line"><span class="m">الموعد</span><span>{{ date(o.delivery_date) }} · {{ dueWord(o.delivery_date) }}</span></div>
      <div class="f"><span class="lbl">من يعمل عليه؟</span><div class="bd-chips">
        <button v-for="p in state.boot.team" :key="p" type="button" class="bd-person" :aria-pressed="o.assignee === p" :disabled="busy" @click="setAssignee(p)"><Avatar :name="p"/>{{ p }}</button></div></div>
      <div v-if="error" class="alert error" role="alert">{{ error }}</div>
      <div class="spacer"></div>
      <button v-if="next" type="button" class="cl-btn primary bd-save" :disabled="busy || (next[0]==='done' && o.price_pending)" @click="$emit('move', o, next[0])">{{ next[0] === 'done' ? 'سلّمته للعميل ‹' : 'نقل إلى «' + next[1] + '» ‹' }}</button>
      <span v-if="next && next[0]==='done'" class="hint">يُصدر بون التسليم والفاتورة تلقائيًا، ويُخصم التسبيق.</span>
      <div class="row" style="gap:8px">
        <button v-if="state.boot.can.payment && left > 0.005" type="button" class="cl-btn" style="flex:1" @click="pay">استلمت دفعة</button>
        <a class="cl-btn" style="flex:1" target="_blank" rel="noopener" :href="pdfUrl('Sales Order', o.name, 'الورشة — عربي')">بون الطلب PDF</a></div>
    </div>
  </aside>`,
};

const SalesOffers = {
  components: { Icon },
  setup() {
    const rows = ref(null), error = ref(""), query = ref("");
    const shown = computed(() => (rows.value || []).filter((r) =>
      [r.name, r.atelier_subject, r.customer_name].some((v) => String(v || "").toLowerCase().includes(query.value.trim().toLowerCase()))));
    onMounted(async () => { try { rows.value = await call("sales_offers"); } catch (e) { error.value = e.message; } });
    const open = (name = null) => { state.sheet = { type: "order", offerMode: true, offerName: name }; };
    return { rows, shown, query, error, open, state, money, date, keepDialogFocus };
  },
  template: `<div class="overlay" @click.self="state.sheet = null" @keydown.esc.stop="state.sheet = null" @keydown.tab="keepDialogFocus">
    <section class="sheet form2 dialog-surface quote-list" role="dialog" aria-modal="true" aria-labelledby="quote-list-title">
      <header class="sh-head"><span class="pay-icon"><Icon name="file" :size="18"/></span><h2 id="quote-list-title">عروض الأسعار</h2>
        <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="state.sheet = null"><Icon name="x" :size="18"/></button></header>
      <div class="quote-list-body">
        <input v-if="rows?.length" class="input" v-model="query" aria-label="البحث في عروض الأسعار" placeholder="ابحث بالعميل أو المشروع أو رقم العرض">
        <p v-if="error" class="alert error" role="alert">{{ error }}</p><p v-else-if="!rows" class="m">جارٍ التحميل…</p>
        <p v-else-if="!shown.length" class="m">{{ query ? 'لا توجد عروض مطابقة' : 'لا توجد عروض أسعار محفوظة' }}</p>
        <button v-for="r in shown" :key="r.name" type="button" class="quote-list-row" @click="open(r.name)">
          <span><b>{{ r.atelier_subject }}</b><small>{{ r.customer_name }} · <bdi>{{ r.name }}</bdi></small></span>
          <span><b>{{ money(r.grand_total) }}</b><small>{{ r.atelier_order ? 'بون مرتبط' : 'صالح إلى ' + date(r.valid_till) }}</small></span></button>
      </div>
      <footer class="sh-foot"><button type="button" class="cl-btn primary" @click="open()">عرض سعر جديد</button></footer>
    </section></div>`,
};

const inkOn = (hex) => { const h = String(hex || "#888").replace("#", ""); const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#1D1630" : "#fff"; };
const labelStyle = (l) => ({ background: l.color, color: inkOn(l.color) });
const COVER_COLORS = ["#0F6E56", "#534AB7", "#993C1D", "#185FA5", "#993556", "#5F5E5A", "#854F0B", "#3B6D11"];
const folderLink = (path) => "nasaq://open/?p=" + encodeURIComponent(path || "");
const StatusMenu = {
  props: ["statuses", "current"], emits: ["pick"],
  setup(props, { emit }) {
    const has = (id) => (props.current || []).includes(id);
    const flip = (id) => emit("pick", has(id) ? props.current.filter((x) => x !== id) : [...(props.current || []), id]);
    return { has, flip, inkOn, go, state };
  },
  template: `<div class="st-menu"><b>الحالات <span class="m hint" style="font-weight:400">— اختر واحدة أو أكثر</span></b>
    <label v-for="x in statuses" :key="x.id" class="tm-pop-row st-row"><input type="checkbox" :checked="has(x.id)" @change="flip(x.id)">
      <span class="st-pill" :style="{background: x.color, color: inkOn(x.color)}">{{ x.name }}</span></label>
    <button v-if="(current || []).length" type="button" class="tm-pop-row" @click="$emit('pick', [])"><i class="st-sw st-none"></i><span style="flex:1">إزالة كل الحالات</span></button>
    <button v-if="state.boot.can.prices" type="button" class="tm-pop-add" @click="go('/settings?tab=board')">تعديل الحالات وألوانها</button></div>`,
};
const BOARD_COLORS = ["#9A94AC", "#F5D547", "#F59E0B", "#E5484D", "#2563EB", "#22A06B", "#D7F1A8", "#9B87F5", "#1597A6", "#C2410C"];
const isImg = (f) => /\.(png|jpe?g|gif|webp)$/i.test(f.file_name || f.file_url || "");
const ago = (iso) => { const m = Math.round((Date.now() - new Date(String(iso).replace(" ", "T")).getTime()) / 60000);
  return m < 1 ? "الآن" : m < 60 ? `منذ ${m} دقيقة` : m < 1440 ? `منذ ${Math.round(m / 60)} ساعة` : `منذ ${Math.round(m / 1440)} يوم`; };

const BoardCard = {
  props: ["c", "labels", "statuses", "busy", "dropBefore", "columns", "nextCol", "ready"], emits: ["open", "drag", "dropon", "menu", "status", "hover", "cycle"], components: { Avatar, Icon },
  setup(props, { emit }) {
    const sts = computed(() => (props.statuses || []).filter((x) => (props.c.status || []).includes(x.id)));
    // a lifted, slightly tilted copy follows the pointer; the card left behind fades
    const dragStart = (e) => {
      const el = e.currentTarget, ghost = el.cloneNode(true), r = el.getBoundingClientRect();
      ghost.classList.add("tc-ghost"); ghost.style.width = r.width + "px"; document.body.appendChild(ghost);
      e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", props.c.name);
      e.dataTransfer.setDragImage(ghost, Math.min(e.offsetX || 30, r.width - 10), 20);
      setTimeout(() => { ghost.remove(); el.classList.add("is-dragging"); }, 0);
      emit("drag", props.c);
    };
    const late = computed(() => !!props.c.due && props.c.per_delivered < 100 && daysFromToday(props.c.due) < 0);
    const lateDays = computed(() => { const n = -daysFromToday(props.c.due); return n === 1 ? "يومًا" : n === 2 ? "يومين" : n <= 10 ? n + " أيام" : n + " يومًا"; });
    // where the card is inside its stage: the first status (none chosen = the stage's first step)
    const cycle = computed(() => (props.statuses || []).filter((x) => !x.aside));
    const cur = computed(() => sts.value[0] || cycle.value[0] || null);
    const finished = computed(() => cur.value && cycle.value.length > 1 && cur.value.id === cycle.value[cycle.value.length - 1].id);
    const stText = computed(() => (!cur.value ? "" : finished.value && props.ready ? "جاهز للتسليم" : finished.value && props.nextCol ? `${cur.value.name} ← ينقل إلى ${props.nextCol}` : cur.value.name));
    const urgent = computed(() => (props.c.labels || []).some((id) => props.labels[id] && (id === "l-urgent" || props.labels[id].name === "عاجل")));
    const otherLabels = computed(() => (props.c.labels || []).filter((id) => props.labels[id] && !(id === "l-urgent" || props.labels[id].name === "عاجل")));
    const today = computed(() => !!props.c.due && daysFromToday(props.c.due) === 0);
    const left = computed(() => Math.max(0, (+props.c.grand_total || 0) - (+props.c.paid || 0)));
    return { dragStart, sts, inkOn, labelStyle, dueWord, daysFromToday, money, late, lateDays, cur, stText, urgent, otherLabels, today, left };
  },
  template: `
  <article class="tc tc2 tc4 board-ticket" :data-guide-ticket="c.per_delivered < 100 ? c.name : null" :class="{busy, 'drop-before': dropBefore, 'is-late': late, 'is-urgent': urgent}" draggable="true" tabindex="0" @dragstart="dragStart($event)" @dragend="$el.classList.remove('is-dragging')" @click="$emit('open', c)" @keydown.enter.self="$emit('open', c)"
     @contextmenu.prevent.stop="$emit('menu', c, $event)" @mouseenter="$emit('hover', c)" @mouseleave="$emit('hover', null)" @focus="$emit('hover', c)"
    @dragover.prevent.stop="$emit('dropon', c, false)" @drop.prevent.stop="$emit('dropon', c, true)" :aria-label="c.title + ' — ' + c.customer_name">
    <div class="tc-body">
      <div class="ticket-identity">
        <span class="ticket-mark" :style="c.cover_color ? {'--ticket-cover': c.cover_color} : null" aria-hidden="true">
          <Icon name="file" :size="17"/>
          <img v-if="c.cover" :key="c.cover" class="ticket-thumbnail" :src="c.cover" alt="" loading="lazy" @error="$event.target.style.display = 'none'">
        </span>
        <div class="ticket-name">
          <div class="tc-title" :title="c.title">{{ c.title }}</div>
          <div class="tc-cust" :title="c.customer_name">{{ c.customer_name }}<template v-for="id in otherLabels" :key="id"> · {{ labels[id].name }}</template></div>
        </div>
        <button type="button" class="tc2-more" aria-label="خيارات البطاقة" @click.stop="$emit('menu', c, $event)"><Icon name="more" :size="14"/></button>
      </div>
      <div v-if="cur || urgent || (c.due && c.per_delivered < 100)" class="tc4-row ticket-progress">
        <button v-if="cur" type="button" class="tc4-st" :title="'الحالة — اضغط للتالية، والزر الأيمن لكل الحالات'" :style="{'--ticket-status':cur.color}" @click.stop="$emit('cycle', c)" @contextmenu.prevent.stop="$emit('status', c, $event)"><i :style="{background: cur.color}"></i><span>{{ stText }}</span></button>
        <span v-if="urgent" class="tc4-flag" title="عاجل" aria-label="عاجل"><Icon name="alert" :size="14"/></span>
        <span v-if="c.due && c.per_delivered < 100" class="tc4-due" :class="{late: late, today: !late && today}"><Icon name="calendar" :size="13"/><span>{{ late ? 'متأخر ' + lateDays : dueWord(c.due) }}<template v-if="c.due_time && !late"> <bdi>{{ c.due_time }}</bdi></template></span></span>
      </div>
      <div v-if="c.per_delivered<100 && (c.missing_cost || c.next_task)" class="ns-next">{{c.missing_cost?'أكمل تكلفة الطلب':c.next_task}}</div>
      <div v-if="c.price_pending || c.grand_total > 0 || c.comments || c.files || c.members.length" class="tc4-row ticket-details">
        <template v-if="c.pending_item || (c.grand_total !== null && c.grand_total !== undefined)">
          <span v-if="c.price_pending" class="tc4-np">أكمل السعر {{ c.pending_item || "" }}</span>
          <span v-else-if="ready && left > 0.005" class="tc4-owe num">الباقي {{ money(left) }}</span>
          <span v-else-if="c.grand_total > 0" class="tc4-amt num">{{ money(c.grand_total) }}</span></template>
        <span class="spacer"></span>
        <span v-if="c.comments" class="tc4-mi" :title="c.comments + ' تعليق'"><Icon name="msg" :size="13"/>{{ c.comments }}</span>
        <span v-if="c.files" class="tc4-mi" :title="c.files + ' مرفق'"><Icon name="image" :size="13"/>{{ c.files }}</span>
        <span v-if="c.members.length" class="tc-members"><Avatar v-for="m in c.members.slice(0, 3)" :key="m" :name="m"/></span>
      </div>
    </div>
  </article>`,
};

// card actions shared by the board menu and the card window
const cardActions = {
  copy: async (name) => { const n = await call("copy_card", { name }, true); toast("نُسخت البطاقة"); return n; },
  archive: async (name, on = 1) => { await call("archive_card", { name, archived: on }, true); toast(on ? "أُرشفت البطاقة" : "استُرجعت البطاقة"); },
  photo: async (name, file) => {
    const up = await uploadPrivate(await shrinkImage(file), "Sales Order", name);
    await call("file_added", { name, file_url: up.file_url, file_name: up.file_name }, true); toast("أُرفقت الصورة");
  },
};

const WEEK = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const CostLinks={
  props:["order"],
  data:()=>({rows:[],saved:[],busy:false,error:"",selected:{}}),
  methods:{
    money,
    async load(row,clear){
      if(this.busy)return;
      this.error="";
      const item=this.saved.find(s=>s.id===this.selected[row?.row]);
      if(row&&!clear&&!item)return;
      if(row&&!await ask(clear?"فصل الحساب عن البند؟":"تأكد من تطابق المقاس والخامة ووحدة البيع. حفظ نسخة التكلفة لهذا البند؟"))return;
      this.busy=true;
      try{
        if(!row)this.saved=(await call("calc_data")).saved;
        this.rows=await call("cost_links",{order:this.order,row:row?.row,calc:clear?null:item?.id,revision:item?.revision,previous:row?.link?.stamp},true);
      }catch(e){this.error=e.message;}finally{this.busy=false;}
    }
  },
  template:`<details class="ns-advice" @toggle.self="$event.target.open&&load()"><summary>حساب مستقل لكل بند</summary>
  <small>نسخة للمراجعة فقط. لا تُضاف إلى إجمالي التكلفة تجنبًا للتكرار. احفظ تعديلات الطلب أولًا.</small>
  <div v-for="r in rows" :key="r.row"><b>{{r.title}} · {{r.qty}} {{r.unit}}</b>
  <details v-if="r.link"><summary>{{r.link.title}} · {{money(r.link.cost)}} · إصدار {{r.link.revision}}</summary>
  <div v-for="l in r.link.data.lines">{{l.description}} · {{l.qty}} × {{money(l.rate)}}</div>
  <button type="button" class="cl-btn" :disabled="busy" @click="load(r,true)">فصل الحساب</button></details>
  <p v-if="r.stale" class="bad">تغيّر البند. راجع الحساب قبل استخدامه.</p>
  <div class="btn-row"><select class="input" v-model="selected[r.row]" aria-label="الحساب المحفوظ"><option :value="undefined">اختر حسابًا</option><option v-for="s in saved" :value="s.id">{{s.title}} · {{s.qty}} · {{s.at}}</option></select>
  <button type="button" class="cl-btn" :disabled="busy||!selected[r.row]" @click="load(r,false)">ربط النسخة</button></div></div>
  <p role="alert" v-if="error">{{error}}</p></details>`
};
const CostSection = {
  props: ["name","units","selling"], emits: ["use-price"], components: { CostLinks, Icon, get ListPicker() { return ListPicker; } },
  setup(props, { emit }) {
    const d = ref(null), error = ref(null), busy = ref(false), open = ref(true), target = ref(null);
    const load = async () => { try { d.value = await call("card_cost", { name: props.name }); target.value = d.value.target; } catch (e) { error.value = e.message; } };
    const add = () => { d.value.lines.push({ cost_type: costTypes.value[0].value, description: "", qty: 1, rate: "" }); open.value = true; };
    const costTypes = computed(() => state.boot.lists.cost_types);
    const typeOptions = (l) => (costTypes.value.some((c) => c.value === l.cost_type) ? costTypes.value : [...costTypes.value, { value: l.cost_type, label: l.cost_type }]);
    const isMaterial = (l) => l.cost_type === "Matière" || costTypes.value.some((c) => c.value === l.cost_type && c.material);
    const amount = (l) => l.superseded ? 0 : (+l.qty || 0) * (moneyValue(l.rate) || 0) * (isMaterial(l) && l.source !== "montage" ? 1 + (+d.value.waste_percent || 0) / 100 : 1);
    const total = computed(() => d.value.lines.reduce((sum, l) => sum + amount(l), 0)
      + (d.value.production_costs || []).reduce((sum, l) => sum + (l.amount || 0), 0));
    const unit = computed(() => (+d.value.qty ? total.value / +d.value.qty : 0));
    const missing = computed(() => Number(!(d.value.qty>0) || !(+d.value.waste_percent>=0 && +d.value.waste_percent<=100)) + d.value.lines.filter((l) => !l.superseded && (!l.description.trim() || readAmount(l.rate)==null || !(readAmount(l.rate)>=0) || !(+l.qty>0))).length
      + (d.value.production_costs || []).filter((l) => l.amount === null).length);
    const profit = computed(() => (missing.value || props.selling == null ? null : props.selling - total.value));
    const margin = computed(() => (props.selling && profit.value !== null ? Math.round(profit.value / props.selling * 1000)/10 : null));
    const rate = computed(()=>missing.value ? null : priceFor(total.value,target.value,props.units));
    const suggested = computed(()=>rate.value ? cents(rate.value*props.units) : missing.value ? null : priceFor(total.value,target.value));
    const save = async () => {
      busy.value = true; error.value = null;
      try {
        if (d.value.lines.some((l) => !(moneyValue(l.rate) >= 0) || !(+l.qty>0))) throw new Error("سعر غير صحيح");
        const lines = d.value.lines.map((l) => ({ ...l, rate: readAmount(l.rate) }));
        d.value = await call("save_card_cost", { name: props.name, data: JSON.stringify({ revision:d.value.revision||"", qty: d.value.qty, waste_percent: d.value.waste_percent, lines }) }, true);
        toast("حُفظت التكلفة");
      }
      catch (e) { error.value = e.message; } finally { busy.value = false; }
    };
    load();
    return { d, error, busy, open, target, add, total, unit, missing, profit, margin, suggested, rate, save, money, typeOptions, emit };
  },
  template: `
  <div class="tm-money tm-cost"><CostLinks :order="name"/>
    <div v-if="error" class="alert error">{{ error }}</div>
    <template v-if="d && open">
      <div v-for="(l, i) in d.production_costs" :key="i" class="cost-production">
        <span>{{ l.label }} · {{ l.type }} <small v-if="l.invoice">{{ l.invoice }}</small></span>
        <b>{{ l.amount === null ? 'سعر الشراء غير متوفر' : money(l.amount) }}</b>
      </div>
      <template v-if="true">
        <div v-for="(l, i) in d.lines" :key="i" class="cost-line">
          <ListPicker v-model="l.cost_type" :list="typeOptions(l)" list-key="cost_types" value-key="value" label-key="label" noun="نوع" title="أنواع التكلفة"/>
          <input class="input" v-model="l.description" aria-label="البند" placeholder="البند، مثل: ورق 350غ">
          <input class="input num" inputmode="decimal" v-model="l.qty" aria-label="الكمية" placeholder="الكمية">
          <input data-amount inputmode="text" class="input num" v-model="l.rate" aria-label="سعر الوحدة" placeholder="السعر" :title="l.superseded ? 'تقدير سابق، تُحتسب تكلفة بنود الطباعة المعتمدة' : undefined">
          <button type="button" class="cl-btn icon ghost" :aria-label="'حذف ' + (l.description || 'البند')" @click="d.lines.splice(i, 1)">×</button>
        </div>
        <div class="cost-opts"><label><span class="m">الكمية المنتجة</span><input class="input num" inputmode="decimal" v-model="d.qty"></label>
          <label><span class="m">تلف المواد %</span><input class="input num" inputmode="decimal" v-model="d.waste_percent"></label></div>
      </template>
      <button type="button" class="cl-btn sm" @click="add">+ إضافة بند</button>
      <template v-if="d.lines.length || d.production_costs?.length">
        <div v-if="missing" class="m bd-late">الحساب غير مكتمل. راجع الوصف والكمية والسعر ونسبة التلف.</div>
        <div class="bd-line"><span class="m">التكلفة الكلية</span><b class="money">{{ money(total) }}</b></div>
        <div class="bd-line"><span class="m">تكلفة الوحدة</span><span class="money">{{ money(unit) }}</span></div>
        <template v-if="profit !== null"><div class="bd-line"><span class="m">الربح المتوقع</span><b class="money" :class="{'bd-late': profit < 0}">{{ money(profit) }}</b></div>
          <div v-if="margin !== null" class="bd-line"><span class="m">الهامش</span><span class="money">{{ margin }}%</span></div></template>
        <div class="cost-opts"><label><span class="m">الهامش المستهدف %</span><input class="input num" inputmode="decimal" v-model="target"></label>
          <div><span class="m">السعر المقترح</span><b class="money" style="display:block">{{ suggested ? money(suggested) : '—' }}</b></div></div>
        <button v-if="rate" type="button" class="cl-btn sm" @click="emit('use-price', rate)">راجع السعر · {{money(rate)}} للوحدة</button>
        <p v-else-if="selling==null && suggested" class="m">المقترح للطلب كاملًا. سعّر كل بند على حدة عند تعدد الخدمات.</p>
        <button v-if="d.lines.length" type="button" class="cl-btn primary" :disabled="busy" @click="save">حفظ التكلفة</button>
      </template>
    </template>
  </div>`,
};
BoardPanel.components.CostSection = CostSection;


// display size control: a button with a small popover, and Alt + = / Alt + - anywhere (even inside a card)
const sizeState = reactive({ zoom: zoomOf() });
async function setScale(z, announce) {
  applyScale(z); sizeState.zoom = z;
  if (announce) toast(`حجم العرض ${Math.round(z * 100)}%`);
  try { await call("set_ui_scale", { scale: z }, true); } catch (e) { toast(e.message, "error"); }
}
window.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey) return;
  const step = e.code === "Equal" || e.code === "NumpadAdd" ? 1 : e.code === "Minus" || e.code === "NumpadSubtract" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const i = SCALES.findIndex((x) => x[0] === sizeState.zoom), next = SCALES[Math.min(SCALES.length - 1, Math.max(0, (i < 0 ? 1 : i) + step))][0];
  if (next !== sizeState.zoom) setScale(next, true);
});
// learning mode: long explanations are marked class="hint" and shown only when the user turns them on
const hintState = reactive({ on: (() => { try { return localStorage.getItem("atelier.hints") === "1"; } catch { return false; } })() });
const applyHints = () => document.body.classList.toggle("show-hints", hintState.on);
const setHints = (on) => { hintState.on = on; try { localStorage.setItem("atelier.hints", on ? "1" : "0"); } catch { /* private */ } applyHints(); };
applyHints();
const SizeControl = {
  props: ["cls"],
  setup() {
    const open = ref(false);
    const close = () => (open.value = false);
    onMounted(() => document.addEventListener("click", close)); onBeforeUnmount(() => document.removeEventListener("click", close));
    return { open, sizeState, SCALES, pick: (z) => setScale(z), hintState, setHints };
  },
  template: `
  <div class="sz-host"><button type="button" :class="cls || 'cl-btn icon'" class="sz-btn" aria-label="حجم العرض" title="حجم العرض" :aria-expanded="open" @click.stop="open = !open">Aa</button>
    <div v-if="open" class="sz-pop" data-guide-window="display-size" role="group" aria-label="حجم العرض" @click.stop><b>حجم العرض</b>
      <div class="who-seg"><button v-for="x in SCALES" :key="x[0]" type="button" dir="ltr" :aria-pressed="sizeState.zoom === x[0]" @click="pick(x[0])">{{ x[1] }}</button></div>
      <span class="m">خاص بك ويبقى معك على أي حاسوب.</span><span class="m">من أي مكان: <bdi dir="ltr">Alt +</bdi> للتكبير، <bdi dir="ltr">Alt −</bdi> للتصغير.</span>
      <label class="sz-hints"><input type="checkbox" :checked="hintState.on" @change="setHints($event.target.checked)">إظهار الشروح<span class="m">للمستخدم الجديد: شرح تحت الحقول</span></label></div></div>`,
};

// the manager's first look of the day: today's deliveries, what is late, money owed and in the boxes, decisions waiting
const MorningPanel = {
  props: ["when", "openTick"], emits: ["open", "when"], components: { Icon },
  setup(props, { emit }) {
    const d = ref(null), err = ref(null);
    const key = () => "raqmi.morning.closed." + todayISO();
    const closed = ref(false);
    // one line by default (the board is the day's work); the full summary opens on demand and stays open for the day if chosen
    closed.value = true;
    try { closed.value = localStorage.getItem(key()) !== "0"; } catch { /* storage off: one line */ }
    const load = async () => { try { d.value = await call("morning"); } catch (e) { err.value = e.message; } };
    onMounted(load);
    watch(() => state.rev, load);
    const toggle = () => { closed.value = !closed.value; try { localStorage.setItem(key(), closed.value ? "1" : "0"); } catch { /* fine */ } if (!d.value) load(); };
    watch(() => props.openTick, () => toggle());
    const waiting = computed(() => (d.value ? d.value.decisions.length + (d.value.books.differences ? 1 : 0) : 0));
    const pop = ref(false);
    const shut = () => { pop.value = false; };
    onMounted(() => document.addEventListener("click", shut)); onBeforeUnmount(() => document.removeEventListener("click", shut));
    const calm = computed(() => d.value && !d.value.late_count && !d.value.due_today.length && !waiting.value);
    const plural = (n, one, two, many) => (n === 1 ? one : n === 2 ? two : `${n} ${many}`);
    const dayName = computed(() => new Date().toLocaleDateString("ar-DZ-u-nu-latn", { weekday: "long", day: "numeric", month: "long" }));
    const lateWord = (n) => (n === -1 ? "متأخر يومًا" : n === -2 ? "متأخر يومين" : `متأخر ${-n} أيام`);
    return { d, err, closed, toggle, dayName, money, lateWord, emit, go, waiting, pop, calm, plural };
  },
  template: `
  <section class="mp" aria-label="ملخص الصباح">
    <div class="mp-head" :class="{line: closed}"><h2 v-if="!closed">صباح الخير — {{ dayName }}</h2>
      <div v-if="closed && d" class="mp-strip" role="group" aria-label="ما يحتاج انتباهك">
        <span v-if="waiting" class="mp-pop-host"><button type="button" class="mp-pill warn" :aria-expanded="pop" @click.stop="pop = !pop">{{ plural(waiting, 'أمر ينتظر قرارك', 'أمران ينتظران قرارك', 'أمور تنتظر قرارك') }} ▾</button>
          <div v-if="pop" class="mp-pop" data-guide-window="morning-actions" @click.stop><div class="mp-pop-h">ينتظر قرارك</div>
            <div v-for="(x, i) in d.decisions" :key="i" class="mp-dec" :class="x.tone"><i aria-hidden="true"></i><span class="mp-dec-t"><b>{{ x.title || x.text }}</b><small v-if="x.detail">{{ x.detail }}</small></span>
              <button type="button" class="cl-btn sm" @click="pop = false; go(x.go)">{{ x.action || 'فتح' }}</button></div>
            <div v-if="d.books.differences" class="mp-dec bad"><i aria-hidden="true"></i><span class="mp-dec-t"><b>أرقام لا تتطابق في الحسابات</b><small>{{ d.books.differences }} فروق — يلزم مراجعتها</small></span></div></div></span>
      </div>
      <button type="button" class="cl-link" @click="toggle">{{ closed ? 'عرض الملخص' : 'طيّ الملخص' }}</button></div>
    <template v-if="!closed">
      <p v-if="err" class="alert error">{{ err }}</p>
      <div v-else-if="!d" class="m">جارٍ التحميل…</div>
      <template v-else>
        <div class="mp-kpis">
          <div class="mp-kpi"><span>يُسلَّم اليوم</span><b>{{ d.due_today.length }}</b></div>
          <div class="mp-kpi" :class="{bad: d.late_count}"><span>متأخر</span><b>{{ d.late_count }}</b><em v-if="d.late.length">أقدمها {{ lateWord(d.late[0].days) }}</em></div>
          <div class="mp-kpi"><span>ديون العملاء</span><b>{{ money(d.owed) }}</b><em v-if="d.owed_old > 0.005">منها {{ money(d.owed_old) }} متأخرة +30 يومًا</em></div>
          <div class="mp-kpi ok"><span>في الصناديق</span><b>{{ money(d.in_funds) }}</b><em v-if="d.boxes_pending.length">{{ d.boxes_pending.length }} صندوق بانتظار تأكيدك</em></div>
        </div>
        <div class="mp-cols">
          <div class="mp-box"><h3>اليوم والمتأخر</h3>
            <button v-for="o in [...d.late, ...d.due_today]" :key="o.name" type="button" class="mp-li" @click="emit('open', o.name)">
              <span class="ellipsis"><b>{{ o.title }}</b> · {{ o.customer }}</span>
              <span class="mp-tag" :class="o.days < 0 ? 'bad' : 'ok'">{{ o.days < 0 ? lateWord(o.days) : (o.column || 'اليوم') }}</span></button>
            <span v-if="!d.late.length && !d.due_today.length" class="m">لا تسليم اليوم ولا متأخر.</span></div>
          <div class="mp-box"><h3>يحتاج قرارك</h3>
            <div v-for="(x, i) in d.decisions" :key="i" class="mp-dec" :class="x.tone"><i aria-hidden="true"></i><span class="mp-dec-t"><b>{{ x.title || x.text }}</b><small v-if="x.detail">{{ x.detail }}</small></span>
              <button type="button" class="cl-btn sm" @click="go(x.go)">{{ x.action || 'فتح' }}</button></div>
            <div v-if="d.books.differences" class="mp-li"><span>في الحسابات {{ d.books.differences }} أرقام لا تتطابق — يلزم مراجعتها</span><span class="mp-tag bad">تحقق</span></div>
            <span v-if="!d.decisions.length && !d.books.differences" class="m">لا شيء ينتظرك.</span></div>
        </div>
      </template>
    </template>
  </section>`,
};
const Board = {
  props: ["startNew", "openCard"], components: { Icon, BoardCard, BoardPanel, Avatar, TransitionGroup, StatusMenu, SizeControl, MorningPanel },
  setup(props) {
    const { s, load } = useLoad(() => call("board2"));
    const productionGuide = productionGuideId();
    const boardTour = () => startGuideTour(productionGuide);
    onMounted(load);
    watch(() => state.rev, load);
    const cfg = computed(() => s.data?.config || { columns: [], labels: [], statuses: [] });
    const labels = computed(() => Object.fromEntries(cfg.value.labels.map((l) => [l.id, l])));
    const mine = ref(false), label = ref(""), q = ref(""), view = ref(localStorage.getItem("atelier.view") || "board");
    watch(view, (v) => { try { localStorage.setItem("atelier.view", v); } catch { /* private mode */ } });
    const me = computed(() => state.boot.me || state.boot.full_name || "");
    const needle = computed(() => q.value.trim().toLowerCase());
    const fCust = ref(""), fMember = ref(""), when = ref("");
    const custOpts = computed(() => [...new Map((s.data?.cards || []).map((c) => [c.customer, c.customer_name])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]), "ar")));
    const memberOpts = computed(() => [...new Set((s.data?.cards || []).flatMap((c) => c.members))].sort());
    const isWhen = (c, w) => {
      if (w === "review") return c.per_delivered < 100 && (c.missing_cost || (!s.data?.worker && c.price_pending) || (c.due && daysFromToday(c.due)<=0) || c.labels.some(id=>labels.value[id]?.name==="عاجل"));
      if (!c.due || c.per_delivered >= 100) return false; const d = daysFromToday(c.due);
      return w === "late" ? d < 0 : w === "today" ? d === 0 : d >= 0 && d <= 6; };
    const inWhen = (c) => !when.value || isWhen(c, when.value);
    const filtersOn = computed(() => !!(label.value || mine.value || fCust.value || fMember.value || when.value || q.value));
    const clearFilters = () => { label.value = ""; mine.value = false; fCust.value = ""; fMember.value = ""; when.value = ""; q.value = ""; };
    const colTip = (c) => [c.deliver ? (c.owed > 0.005 ? "لم يُحصَّل " + money(c.owed) : "محصّل بالكامل") : "قيمة الأعمال " + money(c.sum),
      c.paid > 0.005 && !c.deliver ? "مُسبَّق " + money(c.paid) : "", c.unpriced ? c.unpriced + " بلا سعر" : "", c.late ? c.late + " متأخرة" : ""].filter(Boolean).join(" · ");
    const WHEN = [["review", "تحتاج تدخلي"], ["late", "متأخرة"], ["today", "اليوم"], ["week", "هذا الأسبوع"]];
    const activeFilters = computed(() => { const out = [], all = [...(cfg.value?.statuses || []), ...(cfg.value?.labels || [])];
      if (when.value) out.push({ k: "w", t: WHEN.find((w) => w[0] === when.value)?.[1], off: () => (when.value = "") });
      if (fCust.value) out.push({ k: "c", t: (custOpts.value.find((o) => o[0] === fCust.value) || [, fCust.value])[1], off: () => (fCust.value = "") });
      if (fMember.value) out.push({ k: "m", t: fMember.value, off: () => (fMember.value = "") });
      if (label.value) out.push({ k: "l", t: all.find((l) => l.id === label.value)?.name || label.value, off: () => (label.value = "") });
      if (mine.value) out.push({ k: "me", t: "بطاقاتي", off: () => (mine.value = false) });
      return out; });
    const nFilters = computed(() => activeFilters.value.length);
    // the quick chips (late, today, this week, mine) sit in the bar; the other filters live in «تصفية أخرى»
    const otherFilters = computed(() => activeFilters.value.filter((x) => x.k !== "w" && x.k !== "me"));
    const whenN = computed(() => Object.fromEntries(WHEN.map((w) => [w[0], (s.data?.cards || []).filter((c) => isWhen(c, w[0])).length])));
    // an empty column shrinks to a narrow strip (a click opens it; it opens by itself while a card is dragged)
    const openEmpty = reactive({});
    // an empty column stays open like the others (user: «اتركها مفتوحة»): the board keeps its shape
    const isThin = () => false;
    const rows = computed(() => (s.data?.cards || []).filter((c) => (!mine.value || c.members.includes(me.value)) && (!label.value || c.labels.includes(label.value) || (c.status || []).includes(label.value))
      && (!fCust.value || c.customer === fCust.value) && (!fMember.value || c.members.includes(fMember.value)) && inWhen(c)
      && (!needle.value || [c.title, c.customer_name, c.name].some((v) => String(v || "").toLowerCase().includes(needle.value)))));
    const urgent = (c) => (c.labels.some((x) => labels.value[x]?.name === "عاجل") ? 0 : 1);
    const order = (a, b) => (a.pos && b.pos ? a.pos - b.pos : a.pos ? -1 : b.pos ? 1 : urgent(a) - urgent(b) || String(a.due || "9").localeCompare(String(b.due || "9")));
    let saved0 = {}; try { saved0 = JSON.parse(localStorage.getItem("atelier.colsort") || "{}"); } catch { /* private mode */ }
    const colSort = reactive(saved0);
    watch(colSort, (v) => { try { localStorage.setItem("atelier.colsort", JSON.stringify(v)); } catch { /* private mode */ } });
    const SORTS = { due: (a, b) => String(a.due || "9").localeCompare(String(b.due || "9")), created: (a, b) => String(b.name).localeCompare(String(a.name)), amount: (a, b) => (+b.grand_total || 0) - (+a.grand_total || 0) };
    const isLate = (c) => c.due && c.per_delivered < 100 && daysFromToday(c.due) < 0;
    const cols = computed(() => cfg.value.columns.filter((col) => !col.hidden).sort((a, b) => (liveOrder.value ? liveOrder.value.indexOf(a.id) - liveOrder.value.indexOf(b.id) : 0)).map((col) => { const items = rows.value.filter((c) => c.column === col.id).sort(SORTS[colSort[col.id]] || order);
      // work columns show the value in progress (and what was paid ahead); the delivery column shows what is still owed
      const sum = items.reduce((a, c) => a + (+c.grand_total || 0), 0), paid = items.reduce((a, c) => a + (+c.paid || 0), 0);
      const owed = items.reduce((a, c) => a + Math.max(0, (+c.grand_total || 0) - (+c.paid || 0)), 0);
      return { ...col, items, sum, paid, owed, late: items.filter(isLate).length, unpriced: items.filter((c) => c.price_pending).length }; }));
    // while filtering, only the columns that hold results: the late cards come into view instead of hiding off-screen
    // the board fills exactly what is left of the screen: the sideways scrollbar stays at the screen's bottom edge
    // (any zoom, any number of cards) and each column scrolls up and down on its own
    const colsEl = ref(null), colsH = ref(0);
    // screen pixels per CSS pixel measured on the board itself: right with any zoom, whatever the browser reports
    const fitCols = () => { const el = colsEl.value; if (!el || window.innerWidth < 1024) { colsH.value = 0; return; }
      const r = el.getBoundingClientRect(), css = parseFloat(getComputedStyle(el).height) || 0, k = css > 0 && r.height > 0 ? r.height / css : zoomOf();
      const h = Math.max(260, Math.floor((window.innerHeight - r.top) / k - 6));
      if (Math.abs(h - colsH.value) > 1) colsH.value = h;
      // safety net for any browser: if the page still scrolls, the board gives back exactly the extra height
      requestAnimationFrame(() => { const extra = document.documentElement.scrollHeight - window.innerHeight;
        if (extra > 0 && colsH.value > 260) colsH.value = Math.max(260, colsH.value - Math.ceil(extra / k) - 2); }); };
    let fitTimer = null; const fitSoon = () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitCols, 60); };
    // the top edge also moves without a resize (summary opened, filters shown, zoom changed): a light re-check
    let fitTick = null;
    onMounted(() => { window.addEventListener("resize", fitSoon); fitSoon(); fitTick = setInterval(fitCols, 500); });
    onBeforeUnmount(() => { window.removeEventListener("resize", fitSoon); clearInterval(fitTick); });
    const shownCols = computed(() => (filtersOn.value ? cols.value.filter((c) => c.items.length) : cols.value));
    const flash = ref(null);  // {col, kind}: briefly marks the late or unpriced cards of one column
    const flashCards = (col, kind) => { flash.value = { col, kind }; setTimeout(() => (flash.value = null), 2200); };
    const hiddenCols = computed(() => cfg.value.columns.filter((c) => c.hidden));
    // column menu
    const colMenu = ref(null), colName = ref(""), colMove = ref(false);
    const openColMenu = (col, ev) => { menu.value = null; stMenu.value = null; colName.value = col.name; colMove.value = false; colMenu.value = { col, ...place(ev, 250) }; };
    const saveCols = async (list) => {
      try { await call("save_board", { config: JSON.stringify({ columns: list, labels: cfg.value.labels, statuses: cfg.value.statuses }) }, true); await load(); } catch (e) { toast(e.message, "error"); }
    };
    const editCol = (id, ch) => saveCols(cfg.value.columns.map((c) => (c.id === id ? { ...c, ...ch } : c)));
    const renameCol = async () => { const v = colName.value.trim(), m = colMenu.value; if (!m || !v || v === m.col.name) return; colMenu.value = null; await editCol(m.col.id, { name: v }); toast("تغيّر اسم العمود"); };
    const setColColor = async (color) => { const m = colMenu.value; if (!m) return; m.col.color = color; await editCol(m.col.id, { color }); };
    // an empty work column can be removed; one with cards asks to move them first (nothing is lost on the way)
    const delCol = async (col) => { colMenu.value = null;
      if (col.items.length) { toast(`انقل بطاقات «${col.name}» (${col.items.length}) إلى عمود آخر أولًا، من «نقل كل البطاقات إلى…»`, "error"); return; }
      if (!(await ask(`حذف العمود «${col.name}»؟\nالعمود فارغ، فلا تتأثر أي بطاقة.`))) return;
      try { await call("delete_board_column", { id: col.id, move_to: "" }, true); toast("حُذف العمود"); state.rev++; await load(); } catch (e) { toast(e.message, "error"); } };
    const hideCol = async (on, id) => { colMenu.value = null; more.value = false; await editCol(id, on ? { hidden: 1 } : { hidden: 0 }); };
    // drag a column by its title to change the order (manager)
    // pointer-driven (not HTML drag): the column lifts, follows the cursor, the others slide aside live
    const colDrag = ref(null), colOver = ref(null), liveOrder = ref(null);
    const colIdx = (id) => (liveOrder.value || (cfg.value?.columns || []).map((x) => x.id)).indexOf(id);
    const colEls = () => [...document.querySelectorAll(".cb .tb-col[data-col]")];
    const flipCols = (mutate) => {
      const before = new Map(colEls().map((e) => [e.dataset.col, e.getBoundingClientRect().left]));
      mutate();
      nextTick(() => colEls().forEach((e) => { const b = before.get(e.dataset.col); if (b === undefined || e.dataset.col === colDrag.value) return;
        const dx = b - e.getBoundingClientRect().left; if (Math.abs(dx) < 1) return;
        e.style.transition = "none"; e.style.transform = `translateX(${dx}px)`;
        requestAnimationFrame(() => { e.style.transition = "transform .22s cubic-bezier(.2,.8,.2,1)"; e.style.transform = ""; }); }));
    };
    let cd = null;
    const colPointer = (c, e) => {
      if (!s.data?.manager || e.button !== 0 || e.target.closest("button, input, a")) return;
      cd = { id: c.id, x: e.clientX, y: e.clientY, started: false, ghost: null, ox: 0, oy: 0, scroller: e.target.closest(".tb-cols, .cb-cols, .tb-board") || document.scrollingElement, raf: 0, px: 0 };
      window.addEventListener("pointermove", colPMove); window.addEventListener("pointerup", colUp); window.addEventListener("keydown", colKey);
    };
    const colStart = (e) => {
      const sec = document.querySelector(`.cb .tb-col[data-col="${CSS.escape(cd.id)}"]`); if (!sec) return false;
      const r = sec.getBoundingClientRect(); cd.ox = e.clientX - r.left; cd.oy = e.clientY - r.top;
      const g = sec.cloneNode(true); g.classList.add("tb-col-ghost"); g.removeAttribute("data-col");
      Object.assign(g.style, { width: r.width + "px", height: Math.min(r.height, window.innerHeight - 40) + "px", left: r.left + "px", top: r.top + "px" });
      document.body.appendChild(g); cd.ghost = g; cd.started = true; cd.from = colIdx(cd.id);
      liveOrder.value = cols.value.map((x) => x.id); colDrag.value = cd.id; document.body.classList.add("col-dragging");
      return true;
    };
    const edgeScroll = () => { if (!cd || !cd.started) return; const el = cd.scroller, w = window.innerWidth, m = 80;
      const v = cd.px < m ? -(m - cd.px) / 4 : cd.px > w - m ? (cd.px - (w - m)) / 4 : 0;
      if (v && el) el.scrollLeft += v; cd.raf = v ? requestAnimationFrame(edgeScroll) : 0; };
    const colPMove = (e) => {
      if (!cd) return;
      if (!cd.started) { if (Math.hypot(e.clientX - cd.x, e.clientY - cd.y) < 6 || !colStart(e)) return; }
      e.preventDefault(); cd.px = e.clientX;
      cd.ghost.style.transform = `translate(${e.clientX - cd.x}px, ${e.clientY - cd.y}px) rotate(2deg)`;
      if (!cd.raf) cd.raf = requestAnimationFrame(edgeScroll);
      // the slot under the cursor: compare with the middle of each other column
      const others = colEls().filter((el) => el.dataset.col !== cd.id);
      let target = null;
      for (const el of others) { const r = el.getBoundingClientRect(); if (e.clientX >= r.left && e.clientX <= r.right) { target = { id: el.dataset.col, mid: r.left + r.width / 2 }; break; } }
      if (!target) return;
      const order = liveOrder.value.filter((x) => x !== cd.id), ti = order.indexOf(target.id);
      const rtl = getComputedStyle(document.documentElement).direction === "rtl";
      const after = rtl ? e.clientX < target.mid : e.clientX > target.mid;
      order.splice(ti + (after ? 1 : 0), 0, cd.id);
      if (order.join() !== liveOrder.value.join()) flipCols(() => { liveOrder.value = order; });
      colOver.value = target.id;
    };
    const colEnd = () => { window.removeEventListener("pointermove", colPMove); window.removeEventListener("pointerup", colUp); window.removeEventListener("keydown", colKey);
      if (cd?.raf) cancelAnimationFrame(cd.raf); document.body.classList.remove("col-dragging"); };
    const colUp = async () => {
      const d = cd; colEnd(); cd = null; if (!d || !d.started) return;
      const sec = document.querySelector(`.cb .tb-col[data-col="${CSS.escape(d.id)}"]`), g = d.ghost;
      if (sec && g) { const r = sec.getBoundingClientRect(); g.style.transition = "transform .18s ease, left .18s ease, top .18s ease, opacity .18s";
        g.style.transform = "none"; g.style.left = r.left + "px"; g.style.top = r.top + "px"; setTimeout(() => g.remove(), 190); } else if (g) g.remove();
      const order = liveOrder.value; const changed = order && order.indexOf(d.id) !== d.from;
      setTimeout(() => { colDrag.value = null; colOver.value = null; }, 180);
      if (!changed) { liveOrder.value = null; return; }
      // visible columns take the new order; hidden ones keep their places
      const all = cfg.value.columns.map((c) => ({ ...c })); const vis = order.map((id) => all.find((c) => c.id === id)); let k = 0;
      const list = all.map((c) => (c.hidden ? c : vis[k++]));
      cfg.value.columns.splice(0, cfg.value.columns.length, ...list); liveOrder.value = null;
      await saveCols(list); toast("تغيّر ترتيب الأعمدة");
    };
    const colKey = (e) => { if (e.key !== "Escape" || !cd) return; const d = cd; colEnd(); cd = null; d.ghost?.remove(); flipCols(() => { liveOrder.value = null; }); colDrag.value = null; colOver.value = null; };
    onBeforeUnmount(() => { if (cd) { cd.ghost?.remove(); colEnd(); cd = null; } });
    const colDrop = () => {};
    // the column where a card's materials are taken from the stock: the one marked, else the delivery column
    const stockCol = (col) => !!col && (cfg.value.columns.some((x) => x.materials) ? !!col.materials : !!col.deliver);
    const setStockCol = async (id) => { colMenu.value = null; const on = !cfg.value.columns.find((x) => x.id === id)?.materials;
      await saveCols(cfg.value.columns.map((c) => ({ ...c, materials: on && c.id === id ? 1 : 0 }))); toast(on ? "تُخصم المواد عند دخول البطاقة إلى هذا العمود" : "تُخصم المواد عند التسليم"); };
    const setSupplierCol = async (id) => { colMenu.value = null; const on = !cfg.value.columns.find((x) => x.id === id)?.supplier;
      await saveCols(cfg.value.columns.map((c) => (c.id === id ? { ...c, supplier: on ? 1 : 0 } : c))); toast(on ? "البطاقات التي تمر بهذا العمود لا تُخصم موادها" : "أُلغيت علامة «عند مورد»"); };
    const sortCol = (id, k) => { if (k) colSort[id] = k; else delete colSort[id]; colMenu.value = null; };
    const moveAll = async (from, to) => {
      colMenu.value = null; const list = (s.data?.cards || []).filter((c) => c.column === from.id); if (!list.length) return;
      busy.value = "*";
      try { for (const c of list) await call("move_card", { name: c.name, column: to.id }, true); toast(`نُقلت ${list.length} بطاقة إلى «${to.name}»`); list.forEach((c) => afterColumnEnter(c, to, s.data?.manager || state.boot.can.cost, cfg.value.columns)); }
      catch (e) { toast(e.message, "error"); } finally { busy.value = null; await load(); }
    };
    // save a card as a template
    const tplAsk = ref(null), tplName = ref(""), tplBusy = ref(false);
    const saveTpl = async () => {
      const c = tplAsk.value, v = tplName.value.trim(); if (!c || !v) return; tplBusy.value = true;
      try { await call("save_card_template", { name: c.name, title: v }, true); toast(`حُفظ القالب «${v}»`); tplAsk.value = null; } catch (e) { toast(e.message, "error"); } finally { tplBusy.value = false; }
    };
    const panel = ref(null);
    if (props.startNew) { state.sheet = { type: "order", customer: state.quickCustomer || null }; }
    state.quickCustomer = null;
    const open = ref(props.openCard || state.query.get("card") || null);
    // a card opens in the order window (same as a new order); the full card (files, comments, money) on request
    watch(open, (v) => { if (v) { state.sheet = { type: "order", edit: v }; open.value = null; } }, { immediate: true });
    const busy = ref(null), dragging = ref(null), over = ref(null), before = ref(null);
    async function moveTo(c, col, beforeName) {
      // delivery invoices the order: only for who may deliver (said before, not refused after)
      if (c.column !== col && cfg.value.columns.find((x) => x.id === col)?.deliver && state.boot.can.deliver === false) { toast("التسليم يُسجّله المدير. اطلب منه نقل الطلب إلى «" + cfg.value.columns.find((x) => x.id === col).name + "».", "error"); return; }
      const toCol0 = cfg.value.columns.find((x) => x.id === col);
      // delivering issues the delivery note and the invoice: asked before, never found out after
      if (c.column !== col && toCol0?.deliver && !(await ask(`تسليم «${c.title}» للعميل؟\nيُصدر بون التسليم والفاتورة، ثم يُسأل عن التحصيل.`, { rows: deliveryRows(c.grand_total, c.paid) }))) return;
      // a delivered card moved back to work: the delivery is undone (management only)
      if (c.column !== col && c.per_delivered > 0 && !toCol0?.deliver) {
        if (!s.data?.manager) { toast("إرجاع التسليم للإدارة فقط", "error"); return; }
        await correctionReview("delivery", c.name, { column: col, subject: c.title });
        return;
      }
      busy.value = c.name;
      try {
        if (c.column !== col) { await call("move_card", { name: c.name, column: col }, true); const toCol = cfg.value.columns.find((x) => x.id === col);
          afterColumnEnter(c, toCol, s.data?.manager || state.boot.can.cost, cfg.value.columns); toast(`نُقلت إلى «${cfg.value.columns.find((x) => x.id === col).name}»`); }
        if (beforeName !== undefined) {
          const list = cols.value.find((x) => x.id === col).items.map((x) => x.name).filter((n) => n !== c.name);
          const i = beforeName ? list.indexOf(beforeName) : -1;
          list.splice(i >= 0 ? i : list.length, 0, c.name);
          await call("reorder", { column: col, names: JSON.stringify(list) }, true);
        }
        await load();
      } catch (e) { toast(e.message, "error"); await load(); } finally { busy.value = null; }
    }
    const drop = (col) => { const c = dragging.value; dragging.value = null; over.value = null; before.value = null; if (c) moveTo(c, col, null); };
    const dropOn = (target, done) => {
      if (!dragging.value || dragging.value.name === target.name) return;
      over.value = target.column; before.value = target.name;
      if (done) { const c = dragging.value; dragging.value = null; over.value = null; before.value = null; moveTo(c, target.column, target.name); }
    };
    // inline add card / column
    const adding = ref(null), newTitle = ref("");
    const addCard = async (col) => {
      const v = newTitle.value.trim(); if (!v) { adding.value = null; return; }
      try { await call("add_card", { column: col, title: v }, true); newTitle.value = ""; await load(); } catch (e) { toast(e.message, "error"); }
    };
    const startAdd = (col) => { adding.value = col; newTitle.value = ""; nextTick(() => document.getElementById("add-" + col)?.focus()); };
    const newCol = ref(""), addingCol = ref(false);
    const addColumn = async () => {
      const v = newCol.value.trim(); if (!v) { addingCol.value = false; return; }
      const list = [...cfg.value.columns]; const di = list.findIndex((c) => c.deliver);
      list.splice(di >= 0 ? di : list.length, 0, { name: v, color: BOARD_COLORS[list.length % BOARD_COLORS.length] });
      try { await call("save_board", { config: JSON.stringify({ columns: list, labels: cfg.value.labels }) }, true); newCol.value = ""; addingCol.value = false; await load(); } catch (e) { toast(e.message, "error"); }
    };
    const startCol = () => { addingCol.value = true; nextTick(() => document.getElementById("new-col")?.focus()); };
    const archivePaid = async (col) => {
      if (!(await ask("أرشفة كل البطاقات المسلّمة والمدفوعة في هذا العمود؟\nتختفي من اللوحة، وتجدها في «الأرشيف»."))) return;
      try { const n = await call("archive_paid", { column: col }, true); toast(`أُرشفت ${n} بطاقة`); await load(); } catch (e) { toast(e.message, "error"); }
    };
    const paidCount = (col) => col.items.filter((c) => c.per_delivered >= 100 && c.paid >= c.grand_total - 0.005).length;
    // card menu
    const menu = ref(null), photoInput = ref(null);
    // menus are position:fixed inside a zoomed page: work in page pixels (screen pixels ÷ zoom)
    const box = (ev) => {
      const z = zoomOf(), vh = window.innerHeight / z, vw = window.innerWidth / z;
      if (ev.type === "contextmenu") { const x = ev.clientX / z, y = ev.clientY / z; return { z, top: y, bottom: y, right: x, vh, vw }; }
      const r = ev.currentTarget.getBoundingClientRect(); return { z, top: r.top / z, bottom: r.bottom / z, right: r.right / z, vh, vw };
    };
    const place = (ev, w) => { const r = box(ev); return { top: Math.min(r.bottom + 6, r.vh - 340), left: Math.min(Math.max(8, r.right - w), r.vw - w - 8) }; };
    // after it renders, keep the menu on screen: below the button if it fits, else above, else pinned with its own scroll
    const fitPop = (m, ev) => {
      const r = box(ev);
      nextTick(() => {
        const el = document.querySelector(".tb-menu"); if (!el || !m.value) return;
        const h = Math.min(el.scrollHeight, r.vh - 16), below = r.vh - r.bottom - 8, above = r.top - 8;
        m.value.top = h <= below ? r.bottom + 6 : h <= above ? r.top - 6 - h : Math.max(8, r.vh - 8 - h);
        m.value.maxh = Math.max(160, r.vh - m.value.top - 8);  // never past the bottom of the window: scroll inside instead
      });
    };
    const openMenu = (c, ev) => { stMenu.value = null; menu.value = { c, view: null, ...place(ev, 236) }; menu.anchor = ev.type === "contextmenu" ? { type: "contextmenu", clientX: ev.clientX, clientY: ev.clientY } : { type: "click", currentTarget: ev.currentTarget }; fitPop(menu, ev); };
    // sub-views of the card menu: statuses, members, due date
    const menuView = (v) => { if (!menu.value) return; menu.value.view = v; if (menu.anchor) fitPop(menu, menu.anchor); };
    const team = computed(() => state.boot.team || []);
    const saveCard = async (c, changes, msg) => {
      try { await call("update_card", { name: c.name, changes: JSON.stringify(changes) }, true); if (msg) toast(msg); } catch (e) { toast(e.message, "error"); await load(); }
    };
    const menuStatus = (list) => { const c = menu.value?.c; if (!c) return; c.status = list; saveCard(c, { status: list }); };
    const toggleMember = (c, m) => { const had = (c.members || []).includes(m); c.members = had ? c.members.filter((x) => x !== m) : [...(c.members || []), m]; saveCard(c, { members: c.members }); return !had; };
    const menuDue = async (iso) => { const c = menu.value?.c; if (!c) return; menu.value = null; c.due = iso || null; await saveCard(c, { due: iso || null }, iso ? "تغيّر الموعد" : "أُزيل موعد التسليم"); await load(); };
    // Space over a card: take it (add myself as a member) or let it go
    const hovered = ref(null);
    const onSpace = (e) => {
      if (e.code !== "Space" || e.ctrlKey || e.altKey || e.metaKey || !hovered.value) return;
      const t = e.target; if (t instanceof HTMLElement && (t.matches("input, textarea, select, [contenteditable]") || t.isContentEditable)) return;
      if (open.value || panel.value || document.querySelector(".overlay")) return;
      e.preventDefault();
      const me = s.data?.me; if (!me) { toast("اربط حسابك بشخص في الإعدادات ← الفريق لتأخذ البطاقات.", "error"); return; }
      const c = hovered.value, added = toggleMember(c, me);
      toast(added ? `أُضفت إلى «${c.title}»` : `أُزلت من «${c.title}»`);
    };
    onMounted(() => window.addEventListener("keydown", onSpace)); onBeforeUnmount(() => window.removeEventListener("keydown", onSpace));
    const stMenu = ref(null);
    const openStatus = (c, ev) => { menu.value = null; stMenu.value = { c, ...place(ev, 230) }; fitPop(stMenu, ev); };
    const nextOf = (id) => { const l = cfg.value.columns.filter((x) => !x.hidden), i = l.findIndex((x) => x.id === id); return i >= 0 ? l[i + 1] || null : null; };
    // one click moves the card to the next step of its stage (not started → in progress → done → not started)
    const cycleStatus = async (c) => {
      const steps = (cfg.value.statuses || []).filter((x) => !x.aside); if (!steps.length) return;
      const i = steps.findIndex((x) => (c.status || [])[0] === x.id), next = steps[(i + 1) % steps.length];
      const before = c.status; c.status = [next.id];
      try { await call("update_card", { name: c.name, changes: JSON.stringify({ status: [next.id] }) }, true); }
      catch (e) { c.status = before; toast(e.message, "error"); }
    };
    const pickStatus = async (list) => {
      const c = stMenu.value?.c; if (!c) return;
      const before = c.status; c.status = list;
      try { await call("update_card", { name: c.name, changes: JSON.stringify({ status: list }) }, true); }
      catch (e) { c.status = before; toast(e.message, "error"); }
    };
    const fopen = ref(false), more = ref(false);
    const openCount = computed(() => (s.data?.cards || []).filter((c) => c.per_delivered < 100).length);
    const openValue = computed(() => (s.data?.cards || []).filter((c) => c.per_delivered < 100 && !c.price_pending).reduce((a, c) => a + (+c.grand_total || 0), 0));
    const closeMenu = () => { menu.value = null; stMenu.value = null; fopen.value = false; more.value = false; colMenu.value = null; };
    onMounted(() => window.addEventListener("click", closeMenu));
    onBeforeUnmount(() => window.removeEventListener("click", closeMenu));
    const act = async (kind, extra) => {
      const c = menu.value?.c; menu.value = null; if (!c) return;
      try {
        if (kind === "copy") { const n = await cardActions.copy(c.name); await load(); open.value = n; }
        else if (kind === "archive") { await cardActions.archive(c.name); await load(); }
        else if (kind === "move") await moveTo(c, extra, undefined);
        else if (kind === "photo") { photoFor.value = c.name; photoInput.value.click(); }
        else if (kind === "delete") { delAsk.value = c; }
        else if (kind === "template") { tplName.value = c.title; tplAsk.value = c; nextTick(() => document.getElementById("tpl-name")?.select()); }
      } catch (e) { toast(e.message, "error"); }
    };
    const photoFor = ref(null);
    const delAsk = ref(null), delBusy = ref(false);
    const doDelete = async () => {
      const c = delAsk.value; if (!c) return; delBusy.value = true;
      try { await call("delete_card", { name: c.name }, true); toast("حُذفت البطاقة"); delAsk.value = null; await load(); }
      catch (e) { toast(e.message, "error"); delAsk.value = null; } finally { delBusy.value = false; }
    };
    const onPhoto = async (e) => { const f = e.target.files?.[0]; if (!f || !photoFor.value) return; try { await cardActions.photo(photoFor.value, f); await load(); } catch (x) { toast(x.message, "error"); } e.target.value = ""; };
    // archive list
    const archive = ref(null), archTab = ref("archived");
    const showArchive = async (tab = "archived") => { archTab.value = tab; archive.value = [];
      try { archive.value = await call("archived_cards", { cancelled: tab === "cancelled" ? 1 : 0 }); } catch (e) { toast(e.message, "error"); } };
    const restore = async (n) => { await cardActions.archive(n, 0); archive.value = archive.value.filter((x) => x.name !== n); await load(); };
    // notifications
    const notes = ref({ logs: [], due: [], unread: 0 }), bell = ref(false);
    const loadNotes = async () => { try { notes.value = await call("notifications"); } catch { /* bell stays quiet */ } };
    let timer;
    onMounted(() => { loadNotes(); timer = setInterval(loadNotes, 60000); });
    onBeforeUnmount(() => clearInterval(timer));
    const toggleBell = async () => { bell.value = !bell.value; if (bell.value && notes.value.logs.some((l) => !l.read)) { await call("mark_read", {}, true).catch(() => {}); } };
    watch(bell, (v) => !v && loadNotes());
    // calendar
    // the week starts on Saturday; off days and the daily limit come from the workshop's settings
    const calMode = ref("week"), weekStart = ref(0), monthOff = ref(0);
    const calCfg = computed(() => s.data?.calendar || { day_limit: 5, off_days: [5] });
    const satOf = (d) => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 1) % 7)); return x; };
    const openRows = computed(() => rows.value.filter((c) => c.per_delivered < 100));
    const dayOf = (d, extra) => { const iso = isoOf(d), items = openRows.value.filter((c) => c.due === iso);
      return { iso, name: WEEK[d.getDay()], num: d.getDate(), today: iso === todayISO(), off: calCfg.value.off_days.includes(d.getDay()), items,
        full: calCfg.value.day_limit > 0 && items.length > calCfg.value.day_limit, ...extra }; };
    const days = computed(() => {
      const base = satOf(parseDate(todayISO())); base.setDate(base.getDate() + weekStart.value * 7);
      return Array.from({ length: 7 }, (_, i) => { const d = new Date(base); d.setDate(base.getDate() + i); return dayOf(d); });
    });
    const monthDays = computed(() => {
      const t = parseDate(todayISO()), first = new Date(t.getFullYear(), t.getMonth() + monthOff.value, 1), start = satOf(first);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0), n = Math.ceil((Math.round((last - start) / 86400000) + 1) / 7) * 7;
      return Array.from({ length: n }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return dayOf(d, { out: d.getMonth() !== first.getMonth() }); });
    });
    const monthTitle = computed(() => { const t = parseDate(todayISO()); return new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { month: "long", year: "numeric" }).format(new Date(t.getFullYear(), t.getMonth() + monthOff.value, 1)); });
    const calHead = computed(() => WEEK.map((_, i) => WEEK[(i + 6) % 7]));
    const lateRows = computed(() => openRows.value.filter((c) => c.due && daysFromToday(c.due) < 0).sort((a, b) => (a.due < b.due ? -1 : 1)));
    const lateCount = computed(() => lateRows.value.length);
    const undated = computed(() => openRows.value.filter((c) => !c.due));
    const lateWord = (iso) => { const n = -daysFromToday(iso); return n === 1 ? "أمس" : n === 2 ? "منذ يومين" : `منذ ${n} ${n <= 10 ? "أيام" : "يومًا"}`; };
    const colOf = (c) => (cfg.value.columns || []).find((x) => x.id === c.column) || { name: "", color: "#9B87F5" };
    const calPrev = () => (calMode.value === "week" ? weekStart.value-- : monthOff.value--);
    const calNext = () => (calMode.value === "week" ? weekStart.value++ : monthOff.value++);
    const calToday = () => { weekStart.value = 0; monthOff.value = 0; };
    const openWeek = (iso) => { const sat = satOf(parseDate(iso)), now = satOf(parseDate(todayISO())); weekStart.value = Math.round((sat - now) / (7 * 86400000)); calMode.value = "week"; };
    const dropDay = async (iso) => {
      const c = dragging.value; dragging.value = null; over.value = null; if (!c || c.due === iso) return;
      try { await call("update_card", { name: c.name, changes: JSON.stringify({ due: iso }) }, true); toast("تغيّر الموعد"); await load(); } catch (e) { toast(e.message, "error"); }
    };
    const saved = async () => { await load(); panel.value = null; };
    const closePanel = () => { panel.value = null; if (route.value.name === "order-new") go("/"); };
    const sumTick = ref(0);
    return { openValue, delCol, sumTick, inkOn, urgent, daysFromToday, otherFilters, whenN, openEmpty, isThin, colsEl, colsH, fitSoon, nextOf, cycleStatus, shownCols, WHEN, activeFilters, nFilters, colTip, SCALES, sizeState, setScale, setSupplierCol, stockCol, setStockCol, colDrag, colOver, colIdx, colPointer, colDrop, flash, flashCards, isLate, menuView, team, menuStatus, toggleMember, menuDue, hovered, isoIn, fCust, fMember, when, custOpts, memberOpts, filtersOn, clearFilters, colSort, hiddenCols, colMenu, colName, colMove, openColMenu, renameCol, setColColor, hideCol, sortCol, moveAll,
      tplAsk, tplName, tplBusy, saveTpl, BOARD_COLORS, money, me, delAsk, delBusy, doDelete, stMenu, openStatus, pickStatus, fopen, more, openCount, s, load, cfg, labels, mine, label, q, view, cols, panel, open, busy, dragging, over, before, moveTo, drop, dropOn, adding, newTitle, addCard, startAdd,
      newCol, addingCol, addColumn, startCol, archivePaid, paidCount, menu, openMenu, act, photoInput, onPhoto, archive, archTab, showArchive, restore,
      productionGuide, boardTour, notes, bell, toggleBell, weekStart, days, lateCount, dropDay, calMode, monthDays, monthTitle, calHead, lateRows, undated, lateWord, colOf, calPrev, calNext, calToday, openWeek, calCfg, saved, closePanel, labelStyle, ago, dueWord, date, state, go, t };
  },
  template: `
  <div class="page tb cb" :data-guide-board="s.loading && !s.data ? 'loading' : s.error ? 'error' : 'ready'">
    <div class="tb-head ph r3-ph">
      <div class="ph-title" data-guide-launcher><h1>الطلبات</h1></div>
      <dl v-if="s.data" class="workspace-summary orders-summary" aria-label="ملخص الطلبات">
        <div><dt>مفتوحة</dt><dd class="num">{{ openCount }}</dd></div>
        <div v-if="whenN.late"><dt>متأخرة</dt><dd class="num bad">{{ whenN.late }}</dd></div>
        <div v-if="whenN.today"><dt>للتسليم اليوم</dt><dd class="num orders-due-today">{{ whenN.today }}</dd></div>
        <div v-if="!s.data.worker && openValue > 0.005"><dt>قيمة الطلبات المفتوحة</dt><dd class="num">{{ money(openValue) }}</dd></div>
      </dl>
      <span class="spacer"></span>
      <button class="cl-btn primary" v-if="state.boot.can.finance && state.boot.role==='manager'" @click="go('/calc?chat=1')">دردشة الدوفي</button>
      <button v-if="state.boot.can.order && s.data && !s.data.worker" type="button" class="cl-btn" @click="state.sheet = {type: 'offers'}"><Icon name="file" :size="16"/>عروض الأسعار</button>
      <div class="tb-bell-host"><button type="button" class="cl-btn icon cb-bell" :aria-label="'التنبيهات' + (notes.unread ? ' — ' + notes.unread + ' جديدة' : '')" :aria-expanded="bell" aria-controls="board-alerts" @click.stop="fopen = false; more = false; toggleBell()"><Icon name="bell" :size="18"/><span v-if="notes.unread" class="cb-dot"></span></button>
        <section v-if="bell" id="board-alerts" class="tm-pop tb-bell-pop dialog-surface" aria-labelledby="board-alerts-title" @keydown.esc.stop="bell = false" @click.stop>
          <header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="bell" :size="19"/></span><h2 id="board-alerts-title">التنبيهات</h2><button type="button" class="cl-btn icon ghost" aria-label="إغلاق التنبيهات" @click="bell = false"><Icon name="x" :size="17"/></button></header>
          <div class="board-alerts-body">
          <button v-for="d in notes.due" :key="'d' + d.name" type="button" class="tm-pop-row" @click="open = d.name; bell = false">
            <span class="tb-due-ic" :class="{late: d.late}"><Icon name="clock" :size="15"/></span><span style="flex:1">«{{ d.title }}» <span :class="d.late ? 'bd-late' : 'bd-warn'">{{ dueWord(d.due) }}<template v-if="d.due_time"> {{ d.due_time }}</template></span></span></button>
          <button v-for="l in notes.logs" :key="l.name" type="button" class="tm-pop-row" :class="{unread: !l.read}" @click="if (l.document_type !== 'Company') open = l.document_name; bell = false">
            <Avatar :name="l.by" :size="28"/><span style="flex:1;min-width:0"><span>{{ l.subject }}</span><span class="m">{{ ago(l.creation) }}</span></span></button>
          <p v-if="!notes.due.length && !notes.logs.length" class="m">لا تنبيهات.</p>
          </div></section></div>
      <div class="cl-pop-host"><button type="button" class="cl-btn" :aria-expanded="more" @click.stop="more = !more; fopen = false; bell = false">اللوحة ▾</button>
        <div v-if="more" class="cl-pop cl-menu" @click.stop>
          <button v-if="productionGuide" type="button" @click="more = false; boardTour()"><Icon name="help" :size="16"/>جولة هذه الصفحة</button>
          <button type="button" @click="more = false; showArchive()"><Icon name="box" :size="16"/>الأرشيف</button>
          <button v-if="state.boot.role === 'manager'" type="button" @click="more = false; go('/today')"><Icon name="home" :size="16"/>الرئيسية: ملخص اليوم</button>
          <button v-if="s.data && s.data.manager" type="button" @click="go('/settings?tab=board')"><Icon name="gear" :size="16"/>تخصيص اللوحة</button>
          <template v-if="hiddenCols.length && s.data && s.data.manager"><span class="m tb-more-h">أعمدة مخفية</span>
            <button v-for="hc in hiddenCols" :key="hc.id" type="button" @click="hideCol(false, hc.id)"><i class="st-sw" :style="{background: hc.color}"></i>إظهار «{{ hc.name }}»</button></template>
          <div class="tb-more-size"><span>حجم الخط</span><div class="who-seg"><button v-for="x in SCALES" :key="x[0]" type="button" dir="ltr" :aria-pressed="sizeState.zoom === x[0]" @click="setScale(x[0])">{{ x[1] }}</button></div></div></div></div>
    </div>

    <div class="ph-bar r3-tb">
      <div v-if="s.data && view !== 'calendar'" class="ph-chips r3-tabs" role="group" aria-label="تصفية سريعة">
        <button type="button" class="fchip" :aria-pressed="!when && !mine" @click="when = ''; mine = false">الكل<b class="num">{{ openCount }}</b></button>
        <button v-for="w in WHEN" :key="w[0]" type="button" class="fchip" :class="w[0]" :aria-pressed="when === w[0]" @click="when = when === w[0] ? '' : w[0]">{{ w[1] }}<b v-if="whenN[w[0]]" class="num">{{ whenN[w[0]] }}</b><span v-if="when === w[0]" class="fchip-x" aria-hidden="true">×</span></button>
        <button v-if="memberOpts.includes(me)" type="button" class="fchip" :aria-pressed="mine" @click="mine = !mine">بطاقاتي<span v-if="mine" class="fchip-x" aria-hidden="true">×</span></button>
      </div>
      <span class="spacer"></span>
      <label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في البطاقات</span><input type="search" v-model="q" placeholder="اسم العميل أو رقم الطلب أو عنوانه" @keydown.esc.stop="q=''"></label>
      <div v-if="s.data" class="cl-pop-host"><button type="button" class="cl-btn" :class="{on: otherFilters.length}" :aria-expanded="fopen" @click.stop="fopen = !fopen; more = false; bell = false"><Icon name="filter" :size="15"/>تصفية<b v-if="otherFilters.length" class="tb-fn">{{ otherFilters.length }}</b></button>
        <div v-if="fopen" class="cl-pop tb-fpop" data-guide-window="order-filter" role="group" aria-label="تصفية البطاقات" @click.stop>
          <label class="cl-fgroup"><span>العميل</span><select class="input" v-model="fCust"><option value="">كل العملاء</option><option v-for="o in custOpts" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select></label>
          <label v-if="memberOpts.length" class="cl-fgroup"><span>من يعمل عليه</span><select class="input" v-model="fMember"><option value="">الجميع</option><option v-for="m in memberOpts" :key="m" :value="m">{{ m }}</option></select></label>
          <label class="cl-fgroup"><span>الحالة أو الوسم</span><select class="input" v-model="label"><option value="">الكل</option><optgroup label="الحالة"><option v-for="l in cfg.statuses" :key="l.id" :value="l.id">{{ l.name }}</option></optgroup><optgroup v-if="cfg.labels.length" label="الوسوم"><option v-for="l in cfg.labels" :key="l.id" :value="l.id">{{ l.name }}</option></optgroup></select></label>
          <div class="btn-row"><button type="button" class="cl-btn primary sm" @click="fopen = false">تم</button><button v-if="filtersOn" type="button" class="cl-btn sm" @click="clearFilters">مسح الكل</button></div>
        </div></div>
      <div class="vtabs vt-in r3-seg" role="tablist" aria-label="طريقة العرض">
        <button type="button" role="tab" class="vt" :aria-selected="view === 'board'" @click="view = 'board'"><Icon name="grid" :size="15"/>لوحة</button>
        <button type="button" role="tab" class="vt" :aria-selected="view === 'list'" @click="view = 'list'"><Icon name="file" :size="15"/>قائمة</button>
        <button type="button" role="tab" class="vt" :aria-selected="view === 'calendar'" @click="view = 'calendar'"><Icon name="calendar" :size="15"/>تقويم</button></div>
    </div>
    <div v-if="s.data && (filtersOn || view === 'calendar')" class="tb-filters" role="group" aria-label="التصفية المفعّلة">
      <span v-for="x in otherFilters" :key="x.k" class="tb-af">{{ x.t }}<button type="button" :aria-label="'إزالة ' + x.t" @click="x.off()">×</button></span>
      <span v-if="filtersOn && view !== 'calendar'" class="m tb-fres">{{ shownCols.reduce((a, c) => a + c.items.length, 0) }} بطاقة</span>
      <button v-if="filtersOn" type="button" class="cl-link" @click="clearFilters">عرض كل الطلبات</button>
      <template v-if="view === 'calendar'"><span class="spacer"></span>
        <b class="cal2-range">{{ calMode === 'week' ? date(days[0].iso) + ' — ' + date(days[6].iso, true) : monthTitle }}</b>
        <div class="cal2-seg" role="group" aria-label="العرض"><button type="button" :aria-pressed="calMode === 'week'" @click="calMode = 'week'">أسبوع</button><button type="button" :aria-pressed="calMode === 'month'" @click="calMode = 'month'">شهر</button></div>
        <div class="btn-row cal2-nav"><button type="button" class="cl-btn sm" aria-label="السابق" title="السابق" @click="calPrev">‹</button><button type="button" class="cl-btn sm" :class="{on: !weekStart && !monthOff}" @click="calToday">اليوم</button><button type="button" class="cl-btn sm" aria-label="التالي" title="التالي" @click="calNext">›</button></div></template>
    </div>
    <div v-if="s.loading && !s.data" class="ws-loading">{{ t('loading') }}</div>
    <div v-else-if="s.error" class="alert error"><span style="flex:1">{{ s.error }}</span><button class="cl-btn sm" @click="load">{{ t('retry') }}</button></div>

    <div v-else-if="view === 'calendar'" class="tb-cal cal2">
      <div class="cal2-body"><div class="cal2-main">
        <section v-if="lateRows.length" class="cal2-late" aria-label="متأخرة"><h3>متأخرة <span class="cal2-n">{{ lateRows.length }}</span><span class="m">— اسحبها إلى يوم جديد</span></h3>
          <div class="cal2-late-row"><button v-for="c in lateRows" :key="c.name" type="button" class="cal2-ev" :data-guide-ticket="c.per_delivered < 100 ? c.name : null" draggable="true" :style="{'--c': colOf(c).color}" @dragstart="dragging = c" @click="open = c.name">
            <b>{{ c.title }}</b><span class="m"><span class="cal2-st">{{ colOf(c).name }}</span><span class="cal2-late-d">{{ lateWord(c.due) }}</span><span class="tc-members"><Avatar v-for="m in c.members.slice(0, 2)" :key="m" :name="m"/></span></span></button></div></section>
        <div v-if="calMode === 'week'" class="cal2-week">
          <section v-for="d in days" :key="d.iso" class="cal2-day" :class="{today: d.today, off: d.off, over: over === d.iso}" :aria-label="d.name + ' ' + d.num"
            @dragover.prevent="over = d.iso" @dragleave="over === d.iso && (over = null)" @drop.prevent="dropDay(d.iso)">
            <div class="cal2-dh">{{ d.name }} <span class="cal2-num">{{ d.num }}</span><span v-if="d.off && !d.items.length" class="cal2-off">عطلة</span>
              <span v-else class="cal2-cnt" :class="{full: d.full}" :title="d.full ? 'تجاوز الحد اليومي (' + calCfg.day_limit + ')' : ''">{{ d.items.length }}<template v-if="d.full"> / {{ calCfg.day_limit }}</template></span></div>
            <div class="cal2-dl"><button v-for="c in d.items" :key="c.name" type="button" class="cal2-ev" :data-guide-ticket="c.per_delivered < 100 ? c.name : null" draggable="true" :style="{'--c': colOf(c).color}" @dragstart="dragging = c" @click="open = c.name">
              <b>{{ c.title }}</b><span class="m"><span class="cal2-st">{{ colOf(c).name }}</span>{{ c.due_time || '' }} {{ c.customer_name }}<span class="tc-members"><Avatar v-for="m in c.members.slice(0, 2)" :key="m" :name="m"/></span></span></button></div>
          </section></div>
        <div v-else class="cal2-month">
          <div v-for="h in calHead" :key="h" class="cal2-mh">{{ h }}</div>
          <div v-for="d in monthDays" :key="d.iso" class="cal2-mc" :class="{out: d.out, off: d.off, today: d.today, over: over === d.iso}" role="button" tabindex="0" :aria-label="d.name + ' ' + d.num"
            @click="openWeek(d.iso)" @keydown.enter="openWeek(d.iso)" @keydown.space.prevent="openWeek(d.iso)" @dragover.prevent="over = d.iso" @dragleave="over === d.iso && (over = null)" @drop.prevent="dropDay(d.iso)">
            <span class="cal2-mn">{{ d.num }}<span v-if="d.items.length" class="cal2-cnt" :class="{full: d.full}">{{ d.items.length }}</span></span>
            <span v-for="c in d.items.slice(0, 3)" :key="c.name" class="cal2-pill" :data-guide-ticket="c.per_delivered < 100 ? c.name : null" draggable="true" :style="{'--c': colOf(c).color}" @dragstart.stop="dragging = c" @click.stop="open = c.name">{{ c.title }}</span>
            <span v-if="d.items.length > 3" class="cal2-more">+ {{ d.items.length - 3 }} المزيد</span></div></div>
        <span class="m cal2-hint">اسحب بطاقة إلى يوم لتغيير موعدها. الرقم في رأس اليوم عدد الطلبات، ويصبح برتقاليًا إذا تجاوز الحد اليومي ({{ calCfg.day_limit }}).</span>
      </div>
      <aside class="cal2-side" @dragover.prevent @drop.prevent="dragging = null; over = null"><h3>بلا موعد <span class="cal2-n">{{ undated.length }}</span></h3>
        <div class="cal2-dl"><button v-for="c in undated" :key="c.name" type="button" class="cal2-ev" :data-guide-ticket="c.per_delivered < 100 ? c.name : null" draggable="true" :style="{'--c': colOf(c).color}" @dragstart="dragging = c" @click="open = c.name">
          <b>{{ c.title }}</b><span class="m"><span class="cal2-st">{{ colOf(c).name }}</span>{{ c.customer_name }}</span></button>
          <span v-if="!undated.length" class="m">كل الطلبات لها موعد.</span></div>
        <span v-if="undated.length" class="m">اسحب إلى يوم لتعطيه موعدًا.</span>
        <div class="cal2-legend"><span v-for="c in (cfg.columns || []).filter((x) => !x.deliver && !x.hidden)" :key="c.id"><i :style="{background: c.color}"></i>{{ c.name }}</span></div></aside></div>
    </div>

    <div v-else-if="view === 'list'" class="tb-lv">
      <p v-if="filtersOn && !shownCols.some((c) => c.items.length)" class="tb-none" role="status">لا بطاقات تطابق التصفية. <button type="button" class="cl-link" @click="clearFilters">إلغاء التصفية</button></p>
      <table class="lv-t"><thead><tr><th>الطلب</th><th>العميل</th><th>المسؤول</th><th>الموعد</th><th>الأولوية</th><th v-if="!s.data.worker" class="n">المبلغ</th><th class="n" aria-label="تعليقات"><Icon name="msg" :size="14"/></th></tr></thead>
        <tbody v-for="c in shownCols.filter((x) => x.items.length || !filtersOn)" :key="c.id">
          <tr class="lv-g"><td :colspan="s.data.worker ? 6 : 7"><span class="tb-cdot" :style="{background: c.color}"></span><b class="lv-gn">{{ c.name }}</b><span class="lv-n">{{ c.items.length }}</span>
            <span v-if="!s.data.worker && c.sum" class="lv-sum num">{{ money(c.sum) }}</span></td></tr>
          <tr v-for="card in c.items" :key="card.name" class="lv-r" :data-guide-ticket="card.per_delivered < 100 ? card.name : null" tabindex="0" @click="open = card.name" @keydown.enter="open = card.name">
            <td><span class="lv-sq" :style="{borderColor: c.color}"></span><b>{{ card.title }}</b><small class="ns-next" v-if="card.per_delivered<100 && (card.missing_cost || card.pending_item || card.next_task)">{{card.missing_cost?'أكمل تكلفة الطلب':card.pending_item?'أكمل السعر · '+card.pending_item:card.next_task}}</small></td>
            <td class="m">{{ card.customer_name }}</td>
            <td><span class="tc-members"><Avatar v-for="m in card.members.slice(0, 3)" :key="m" :name="m"/></span></td>
            <td><span class="lv-due" :class="{late: isLate(card), today: card.due && daysFromToday(card.due) === 0}">{{ card.due && card.per_delivered < 100 ? dueWord(card.due) : '—' }}</span></td>
            <td><span v-if="urgent(card) === 0" class="lv-pri"><Icon name="alert" :size="14"/>عاجل</span><span v-else class="m">—</span></td>
            <td v-if="!s.data.worker" class="n num"><span v-if="card.price_pending" class="lv-np">بلا سعر</span><template v-else-if="card.grand_total > 0">{{ money(card.grand_total) }}</template></td>
            <td class="n m">{{ card.comments || '' }}</td></tr>
          <tr v-if="!c.deliver && state.boot.can.order" class="lv-add"><td :colspan="s.data.worker ? 6 : 7"><button type="button" class="cl-link" @click="startAdd(c.id); view = 'board'">+ إضافة طلب</button></td></tr>
        </tbody></table>
    </div>

    <div v-else ref="colsEl" class="tb-cols fit" :style="colsH ? {height: colsH + 'px'} : null">
      <p v-if="filtersOn && !shownCols.length" class="tb-none" role="status">لا بطاقات تطابق التصفية. <button type="button" class="cl-link" @click="clearFilters">إلغاء التصفية</button></p>
      <section v-for="c in shownCols" :key="c.id" class="tb-col" :data-col="c.id" :class="{thin: isThin(c), over: over === c.id, 'col-moving': colDrag === c.id, deliver: c.deliver, full: c.limit && c.items.length > c.limit}" :aria-label="c.name" :style="{'--cc': c.color}"
        @dragover.prevent="dragging && (over = c.id, before = null)" @dragleave="over === c.id && !before && (over = null)" @drop.prevent="drop(c.id)">
        <button v-if="isThin(c)" type="button" class="tb-thin" :title="c.name + ' — فارغ، اضغط لفتحه'" @click="openEmpty[c.id] = true"><i :style="{background: c.color}"></i><span>{{ c.name }} · 0</span></button>
        <template v-else>
        <h2 class="tb-ch" :class="{'col-grab': s.data.manager}" :title="s.data.manager ? 'اسحب العنوان لتغيير ترتيب العمود' : null" @pointerdown="colPointer(c, $event)"><span class="tb-cdot" :style="{background: c.color}"></span><span class="tb-cname">{{ c.name }}</span><span v-if="c.deliver" title="عمود التسليم" class="cb-truck"><Icon name="truck" :size="15"/></span>
          <span class="bd-n" :class="{over: c.limit && c.items.length > c.limit}">{{ c.items.length }}<template v-if="c.limit"> / {{ c.limit }}<template v-if="c.items.length > c.limit"> !</template></template></span>
          <button type="button" class="tb-cdots" :aria-label="'خيارات العمود ' + c.name" :aria-expanded="colMenu && colMenu.col.id === c.id" @click.stop="openColMenu(c, $event)"><Icon name="more" :size="16"/></button></h2>
        <div v-if="(c.sum && !s.data.worker) || colSort[c.id]" class="tb-cstat" :title="colTip(c)">
          <template v-if="!s.data.worker && c.items.length"><span v-if="c.deliver && c.owed > 0.005" class="tb-owed">لم يُحصَّل <b class="num">{{ money(c.owed) }}</b></span><span v-else-if="c.sum">القيمة <b class="num">{{ money(c.sum) }}</b></span></template>
          <span v-if="colSort[c.id]" class="m">مرتّبة {{ {due: 'بالموعد', created: 'بالأحدث', amount: 'بالمبلغ'}[colSort[c.id]] }}</span></div>
        <TransitionGroup name="tcm" tag="div" class="tb-list">
          <BoardCard v-for="card in c.items" :key="card.name" :c="card" :labels="labels" :statuses="cfg.statuses" :busy="busy === card.name" :drop-before="before === card.name" :next-col="nextOf(c.id)?.name" :ready="!!nextOf(c.id)?.deliver"
            :class="{'tc-flash': flash && flash.col === c.id && (flash.kind === 'late' ? isLate(card) : card.price_pending)}"
            @open="open = card.name" @drag="dragging = $event" @dropon="dropOn" @menu="openMenu" @status="openStatus" @cycle="cycleStatus" @hover="hovered = $event"/>
        </TransitionGroup>
        <div v-if="dragging && over === c.id && !before && dragging.column !== c.id" class="tb-ph" aria-hidden="true"></div>
        <button v-if="c.deliver && paidCount(c) && state.boot.can.payment" type="button" class="tb-addbtn" @click="archivePaid(c.id)">أرشفة المدفوع كله ({{ paidCount(c) }})</button>
        <template v-if="!c.deliver">
          <form v-if="adding === c.id" class="tb-add" @submit.prevent="addCard(c.id)">
            <textarea :id="'add-' + c.id" class="input tb-addin" v-model="newTitle" rows="1" placeholder="عنوان البطاقة…" aria-label="عنوان البطاقة" @keydown.enter.prevent="addCard(c.id)" @keydown.esc="adding = null"></textarea>
            <div class="row" style="gap:6px"><button type="submit" class="cl-btn primary sm">إضافة</button><button type="button" class="cl-btn ghost sm" @click="adding = null">إلغاء</button></div></form>
          <button v-else-if="state.boot.can.order" type="button" class="tb-addbtn" @click="startAdd(c.id)">+ إضافة بطاقة</button>
        </template>
        </template>
      </section>
      <div v-if="s.data && s.data.manager" class="tb-newcol">
        <form v-if="addingCol" @submit.prevent="addColumn"><input id="new-col" class="input" v-model="newCol" placeholder="اسم العمود" aria-label="اسم العمود الجديد" @keydown.esc="addingCol = false">
          <div class="row" style="gap:6px;margin-top:8px"><button type="submit" class="cl-btn primary sm">إضافة</button><button type="button" class="cl-btn ghost sm" @click="addingCol = false">إلغاء</button></div></form>
        <button v-else type="button" class="tb-newcol-btn" @click="startCol">+ إضافة عمود</button>
      </div>
    </div>

    <div v-if="menu" class="tm-pop tb-menu" data-guide-window="board-card-menu" :style="{top: menu.top + 'px', left: menu.left + 'px', maxHeight: menu.maxh ? menu.maxh + 'px' : null}" @click.stop>
      <template v-if="menu.view === 'status'"><b>الحالات</b><StatusMenu :statuses="cfg.statuses || []" :current="menu.c.status" @pick="menuStatus"/>
        <hr class="tm2-hr"><button type="button" class="tm-pop-row tb-back" @click="menuView(null)">‹ رجوع</button></template>
      <template v-else-if="menu.view === 'members'"><b>الأعضاء</b>
        <button v-for="p in team" :key="p" type="button" class="tm-pop-row" :aria-pressed="(menu.c.members || []).includes(p)" @click="toggleMember(menu.c, p)"><Avatar :name="p" :size="22"/><span class="ellipsis" style="flex:1">{{ p }}</span><b v-if="(menu.c.members || []).includes(p)" class="tb-ok">✓</b></button>
        <span v-if="!team.length" class="m tm3-hint">أضف أسماء الفريق من الإعدادات أولًا.</span>
        <hr class="tm2-hr"><button type="button" class="tm-pop-row tb-back" @click="menuView(null)">‹ رجوع</button></template>
      <template v-else-if="menu.view === 'due'"><b>الموعد</b>
        <div class="tb-due-q"><button type="button" class="cl-btn sm" @click="menuDue(isoIn(0))">اليوم</button><button type="button" class="cl-btn sm" @click="menuDue(isoIn(1))">غدًا</button><button type="button" class="cl-btn sm" @click="menuDue(isoIn(3))">بعد 3 أيام</button><button type="button" class="cl-btn sm" @click="menuDue(null)">بلا موعد</button></div>
        <input type="date" class="input tb-due-in" :value="menu.c.due || ''" aria-label="تاريخ الموعد" @change="menuDue($event.target.value)">
        <hr class="tm2-hr"><button type="button" class="tm-pop-row tb-back" @click="menuView(null)">‹ رجوع</button></template>
      <template v-else>
      <b class="ellipsis">{{ menu.c.title }}</b>
      <button type="button" class="tm-pop-row" @click="open = menu.c.name; menu = null"><Icon name="ext" :size="15"/>فتح البطاقة</button>
      <button v-if="state.boot.can.order" type="button" class="tm-pop-row" @click="state.sheet = {type: 'order', edit: menu.c.name}; menu = null"><Icon name="file" :size="15"/>تعديل الطلب</button>
      <button v-if="(cfg.statuses || []).length" type="button" class="tm-pop-row tb-new" @click="menuView('status')"><Icon name="tag" :size="15"/>الحالات<span class="tb-ch">‹</span></button>
      <button type="button" class="tm-pop-row tb-new" @click="menuView('members')"><Icon name="users" :size="15"/>الأعضاء<span class="tb-ch">‹</span></button>
      <button type="button" class="tm-pop-row tb-new" @click="menuView('due')"><Icon name="clock" :size="15"/>الموعد<span class="tb-ch">‹</span></button>
      <hr class="tm2-hr">
      <button type="button" class="tm-pop-row" @click="act('photo')"><Icon name="image" :size="15"/>تصوير وإرفاق</button>
      <button type="button" class="tm-pop-row" @click="act('copy')"><Icon name="file" :size="15"/>نسخ البطاقة</button>
      <button v-if="!s.data.worker" type="button" class="tm-pop-row" @click="act('template')"><Icon name="grid" :size="15"/>حفظ كقالب</button>
      <button type="button" class="tm-pop-row" @click="act('archive')"><Icon name="box" :size="15"/>أرشفة</button>
      <hr class="tm2-hr"><b>نقل إلى</b>
      <div class="tb-moves"><button v-for="col in cfg.columns.filter(x => x.id !== menu.c.column)" :key="col.id" type="button" class="tm-pop-row" :disabled="col.deliver && state.boot.can.deliver === false" :title="col.deliver && state.boot.can.deliver === false ? 'التسليم يُسجّله المدير' : null" @click="act('move', col.id)"><i class="st-sw" :style="{background: col.color}"></i><span class="ellipsis">{{ col.name }}</span></button></div>
      <template v-if="state.boot.can.order"><hr class="tm2-hr">
        <button v-if="!(menu.c.paid > 0.005) && !(menu.c.per_delivered > 0)" type="button" class="tm-pop-row tm3-danger" @click="act('delete')"><Icon name="trash" :size="15"/>حذف البطاقة</button>
        <span v-else class="m tm3-hint">عليها دفعة أو تسليم، فلا تُحذف. الأرشفة تُخفيها من اللوحة فقط: الدفعة والدين يبقيان على العميل.</span></template>
      </template>
    </div>
    <div v-if="delAsk" class="overlay tm3-confirm tb-confirm" role="alertdialog" aria-modal="true" aria-labelledby="bdel-h" @click.self="delAsk = null">
      <div class="tm3-cbox form2 aligned-form dialog-surface">
        <header class="sh-head"><span class="pay-icon dialog-danger-icon"><Icon name="trash" :size="19"/></span><h2 id="bdel-h">حذف البطاقة نهائيًا؟</h2>
          <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="delBusy" @click="delAsk = null"><Icon name="x" :size="18"/></button></header>
        <div class="dialog-message"><p>«{{ delAsk.title }}» وملفاتها المرفقة في البرنامج تُحذف ولا يمكن استرجاعها. مجلدها في D يبقى كما هو.</p></div>
        <footer class="sh-foot btn-row"><button type="button" class="cl-btn r3-dng" :disabled="delBusy" @click="doDelete">{{ delBusy ? 'جارٍ الحذف…' : 'حذف نهائي' }}</button>
          <button type="button" class="cl-btn" :disabled="delBusy" @click="delAsk = null">إلغاء</button></footer>
      </div>
    </div>
    <div v-if="colMenu" class="tm-pop tb-menu tb-colmenu" data-guide-window="board-column-menu" :style="{top: colMenu.top + 'px', left: colMenu.left + 'px'}" @click.stop>
      <b class="ellipsis">خيارات «{{ colMenu.col.name }}»</b>
      <template v-if="s.data.manager">
        <form class="tb-cm-name" @submit.prevent="renameCol"><input class="input" v-model="colName" aria-label="اسم العمود" maxlength="60"><button type="submit" class="cl-btn" :disabled="!colName.trim() || colName.trim() === colMenu.col.name">حفظ</button></form>
        <span class="m tb-cm-h">اللون</span>
        <div class="tb-cm-sw"><button v-for="k in BOARD_COLORS" :key="k" type="button" :style="{background: k}" :aria-pressed="colMenu.col.color === k" :aria-label="'لون ' + k" @click="setColColor(k)"></button></div>
        <span class="m tb-cm-h">عند دخول طلب إلى هذا العمود</span>
        <button type="button" class="tm-pop-row" :aria-pressed="!!colMenu.col.supplier" @click="setSupplierCol(colMenu.col.id)">{{ colMenu.col.supplier ? '✓ ' : '' }}عمل عند مورد (لا خصم من المخزون)</button>
        <button type="button" class="tm-pop-row" :aria-pressed="!!colMenu.col.materials" @click="setStockCol(colMenu.col.id)">{{ colMenu.col.materials ? '✓ ' : '' }}خصم المواد عند الدخول إلى هذا العمود</button>
        <hr class="tm2-hr"></template>
      <span class="m tb-cm-h">ترتيب البطاقات</span>
      <button v-for="o in [['','الترتيب اليدوي'],['due','حسب الموعد'],['created','حسب تاريخ الإنشاء'],['amount','حسب المبلغ']]" :key="o[0]" type="button" class="tm-pop-row" :aria-pressed="(colSort[colMenu.col.id] || '') === o[0]" @click="sortCol(colMenu.col.id, o[0])">{{ o[1] }}<span v-if="(colSort[colMenu.col.id] || '') === o[0]" class="tb-cm-on">✓</span></button>
      <template v-if="state.boot.can.order && colMenu.col.items.length"><hr class="tm2-hr">
        <button type="button" class="tm-pop-row" :aria-expanded="colMove" @click="colMove = !colMove">نقل كل البطاقات ({{ colMenu.col.items.length }}) إلى…</button>
        <template v-if="colMove"><button v-for="to in cfg.columns.filter(x => x.id !== colMenu.col.id)" :key="to.id" type="button" class="tm-pop-row tb-cm-sub" @click="moveAll(colMenu.col, to)"><i class="st-sw" :style="{background: to.color}"></i>{{ to.name }}</button></template></template>
      <template v-if="s.data.manager"><hr class="tm2-hr"><button type="button" class="tm-pop-row" @click="hideCol(true, colMenu.col.id)">إخفاء العمود</button>
        <button v-if="!colMenu.col.deliver" type="button" class="tm-pop-row tm3-danger" @click="delCol(colMenu.col)"><Icon name="trash" :size="15"/>حذف العمود</button></template>
    </div>
    <div v-if="tplAsk" class="overlay tm3-confirm tb-confirm" role="dialog" aria-modal="true" aria-labelledby="tpl-h" @click.self="tplAsk = null">
      <form class="tm3-cbox form2 aligned-form dialog-surface" @submit.prevent="saveTpl">
        <header class="sh-head"><span class="pay-icon"><Icon name="file" :size="19"/></span><h2 id="tpl-h">حفظ البطاقة كقالب</h2>
          <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="tplBusy" @click="tplAsk = null"><Icon name="x" :size="18"/></button></header>
        <div class="dialog-message">
          <p>يُحفظ العنوان والبنود وقائمة المهام. تختاره لاحقًا من نافذة «طلب جديد».</p>
          <div class="field"><label for="tpl-name">اسم القالب</label><input id="tpl-name" class="input" v-model="tplName" maxlength="60" required></div>
        </div>
        <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="tplBusy || !tplName.trim()">{{ tplBusy ? 'جارٍ الحفظ…' : 'حفظ القالب' }}</button>
          <button type="button" class="cl-btn" :disabled="tplBusy" @click="tplAsk = null">إلغاء</button></footer>
      </form>
    </div>
    <div v-if="stMenu" class="tm-pop tb-menu" :style="{top: stMenu.top + 'px', left: stMenu.left + 'px', maxHeight: stMenu.maxh ? stMenu.maxh + 'px' : null}" @click.stop>
      <StatusMenu :statuses="cfg.statuses || []" :current="stMenu.c.status" @pick="pickStatus"/>
    </div>
    <input ref="photoInput" type="file" accept="image/*" capture="environment" class="sr-only" tabindex="-1" aria-hidden="true" @change="onPhoto">

    <div v-if="archive" class="overlay tm-overlay" @click.self="archive = null">
      <div class="tm tb-archive form2 aligned-form dialog-surface" role="dialog" aria-modal="true" aria-label="الأرشيف" data-guide-window="order-archive">
        <header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="box" :size="19"/></span><h2>الأرشيف</h2><button type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="archive = null"><Icon name="x"/></button></header>
        <div class="dialog-message">
          <div class="pay-methods" role="group" aria-label="نوع الأرشيف"><button type="button" :aria-pressed="archTab==='archived'" @click="showArchive('archived')">مؤرشفة</button><button type="button" :aria-pressed="archTab==='cancelled'" @click="showArchive('cancelled')">ملغاة</button></div>
          <div v-if="!archive.length" class="m">{{ archTab==='cancelled' ? 'لا طلبات ملغاة.' : 'لا بطاقات مؤرشفة.' }}</div>
          <div v-for="a in archive" :key="a.name" class="bs-row"><span style="flex:1;min-width:0"><b>{{ a.title || a.name }}</b><span class="m">{{ a.customer_name }} · {{ ago(a.modified) }}</span></span>
            <button type="button" class="cl-btn sm" @click="open = a.name">فتح</button><button v-if="archTab!=='cancelled'" type="button" class="cl-btn sm" @click="restore(a.name)">استرجاع</button><span v-else class="m">ملغى</span></div>
        </div>
      </div>
    </div>

    <BoardPanel v-if="panel" :mode="panel.mode" :preset="panel.preset" :columns="cfg?.columns" @close="closePanel" @saved="saved"/>
  </div>`,
};

// Large image viewer: the customer's work, one image at a time, with arrows and keyboard.
const ImageViewer = {
  props: ["list", "start"], emits: ["close"], components: { Icon },
  setup(props, { emit }) {
    const i = ref(props.start || 0);
    const cur = computed(() => props.list[i.value]);
    const step = (n) => { i.value = (i.value + n + props.list.length) % props.list.length; };
    const onKey = (e) => { if (e.key === "Escape") emit("close"); else if (e.key === "ArrowLeft") step(1); else if (e.key === "ArrowRight") step(-1); };
    onMounted(() => { window.addEventListener("keydown", onKey); nextTick(() => document.querySelector(".iv-x")?.focus()); });
    onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
    const openCard = () => { emit("close"); go("/?card=" + encodeURIComponent(cur.value.o.name)); };
    return { i, cur, step, openCard, folderLink, date };
  },
  template: `
  <div class="overlay iv" role="dialog" aria-modal="true" aria-label="عارض الصور" data-guide-window="image-viewer" @click.self="$emit('close')">
    <button type="button" class="cl-btn icon iv-x" aria-label="إغلاق" @click="$emit('close')"><Icon name="x" :size="20"/></button>
    <button v-if="list.length > 1" type="button" class="cl-btn icon iv-nav prev" aria-label="الصورة السابقة" @click="step(-1)"><Icon name="chev" :size="20"/></button>
    <figure class="iv-fig dialog-surface">
      <img :src="cur.url" :alt="cur.o.atelier_subject || cur.name">
      <figcaption>
        <div style="min-width:0"><b class="ellipsis" style="display:block">{{ cur.o.atelier_subject || cur.o.name }}</b>
          <span class="m">{{ date(cur.o.transaction_date) }} · {{ cur.name }} · {{ i + 1 }} من {{ list.length }}</span></div>
        <span class="spacer"></span>
        <a class="cl-btn sm" :href="cur.url" download>تحميل</a>
        <a v-if="cur.o.folder" class="cl-btn sm" :href="folderLink(cur.o.folder)">افتح المجلد</a>
        <button type="button" class="cl-btn sm primary" @click="openCard">فتح البطاقة</button>
      </figcaption>
    </figure>
    <button v-if="list.length > 1" type="button" class="cl-btn icon iv-nav next" aria-label="الصورة التالية" @click="step(1)"><Icon name="back" :size="20"/></button>
  </div>`,
};

const SimpleCustomers = {
  props: ["openId"], components: { Icon, Avatar, ImageViewer },
  setup(props) {
    const { s, load } = useLoad(() => call("customers2"));
    onMounted(load);
    const sel = ref(props.openId || state.query.get("c") || null), d = ref(null), err = ref(null), tab = ref("orders");
    watch(() => state.rev, () => { load(); if (sel.value) open(sel.value, true); });
    const q = ref(""), directoryHeading = ref(null), profileHeading = ref(null);
    let profileRequest = 0;
    // filters: applied values and the draft edited in the filter panel
    const EMPTY = { type: "all", status: "all", tag: "", sort: "last" };
    const f = reactive({ ...EMPTY }), draft = reactive({ ...EMPTY }), fopen = ref(false), more = ref(false);
    const openFilters = () => { Object.assign(draft, f); fopen.value = !fopen.value; more.value = false; };
    const applyFilters = () => { Object.assign(f, draft); fopen.value = false; };
    const resetFilters = () => { Object.assign(draft, EMPTY); Object.assign(f, EMPTY); fopen.value = false; };
    const TYPES = [["all", "الكل"], ["company", "مؤسسات"], ["person", "أفراد"]];
    const STATUSES = [["all", "الكل"], ["debt", "عليهم دين"], ["away", "غابوا عنك"], ["off", "موقوفون"]];
    const SORTS = [["last", "آخر طلب"], ["orders", "الأكثر طلبًا"], ["debt", "الأكثر دينًا"], ["name", "الاسم"]];
    const everyone = computed(() => s.data?.rows || []);
    const all = computed(() => everyone.value.filter((c) => !c.disabled));
    const ctags = computed(() => Object.fromEntries((s.data?.customer_tags || []).map((x) => [x.id, x])));
    const owes = (c) => (c.balance || 0) > 0.005;
    const sorter = { last: (a, b) => String(b.last_order || "").localeCompare(String(a.last_order || "")), orders: (a, b) => b.orders - a.orders || b.sales - a.sales,
      debt: (a, b) => (b.balance || 0) - (a.balance || 0), name: (a, b) => a.customer_name.localeCompare(b.customer_name, "ar") };
    const rows = computed(() => (f.status === "off" ? everyone.value.filter((c) => c.disabled) : all.value)
      .filter((c) => f.type === "all" || (f.type === "company") === (c.customer_type === "Company"))
      .filter((c) => f.status !== "debt" || owes(c)).filter((c) => f.status !== "away" || c.away)
      .filter((c) => !f.tag || (c.tags || []).includes(f.tag))
      .filter((c) => !q.value || (c.customer_name + " " + (c.mobile_no || "")).toLowerCase().includes(q.value.trim().toLowerCase()))
      .sort((a, b) => b.vip - a.vip || sorter[f.sort](a, b)));
    const active = computed(() => {
      const l = [];
      if (f.type !== "all") l.push({ k: "type", t: TYPES.find((x) => x[0] === f.type)[1] });
      if (f.status !== "all") l.push({ k: "status", t: STATUSES.find((x) => x[0] === f.status)[1] });
      if (f.tag && ctags.value[f.tag]) l.push({ k: "tag", t: ctags.value[f.tag].name });
      return l;
    });
    const clearOne = (k) => (f[k] = EMPTY[k]);
    const kpi = computed(() => {
      const debt = all.value.filter(owes), top = [...all.value].sort(sorter.orders)[0];
      return { total: all.value.length, fresh: all.value.filter((c) => c.new).length, debt: debt.reduce((a, c) => a + c.balance, 0), debtN: debt.length,
        late: all.value.filter((c) => c.overdue_days > 0).length, top, away: all.value.filter((c) => c.away).length };
    });
    const quick = (k) => { Object.assign(f, { ...EMPTY, status: k }); };
    if (state.query.get("f") === "debt") quick("debt");
    async function open(name, keep) {
      const request = ++profileRequest;
      sel.value = name;
      err.value = null;
      if (!keep) {
        tab.value = "log"; d.value = null; logOpen.value = false; logText.value = ""; logAll.value = false;
        jq.value = ""; hview.value = "list"; fq.value = ""; fsel.value = null; endShare(); closeMenus();
        merging.value = null; editNote.value = false; remind.value = null;
        Object.keys(openYears).forEach((k) => delete openYears[k]);
        window.scrollTo(0, 0);
      }
      try {
        const profile = await call("customer2", { name });
        if (request !== profileRequest) return;
        d.value = profile;
        // the works open on what is under way; a customer with nothing under way opens on all of them
        if (!keep) {
          jf.value = (profile.orders || []).some(isOpenJob) ? "open" : "all";
          jobLimit.value = 20;
          nextTick(() => profileHeading.value?.focus({ preventScroll: true }));
        }
      } catch (e) {
        if (request === profileRequest) err.value = e.message;
      }
    }
    const bal = (v) => (v > 0.005 ? { text: money(v), cls: "bad" } : v < -0.005 ? { text: "له " + money(-v), cls: "ok" } : { text: "خالص", cls: "" });
    const lastWord = (iso) => { if (!iso) return "—"; const n = -daysFromToday(iso); return n <= 0 ? "اليوم" : n === 1 ? "أمس" : n === 2 ? "منذ يومين" : n < 11 ? `منذ ${n} أيام` : date(iso); };
    const csv = (name, head, lines) => {
      const text = "﻿" + [head, ...lines].map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(",")).join("\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); a.download = name; a.click();
    };
    const exportList = () => { more.value = false; csv("العملاء.csv", ["العميل", "النوع", "الهاتف", "الطلبات", "آخر طلب", "الرصيد"],
      rows.value.map((c) => [c.customer_name, c.customer_type === "Company" ? "مؤسسة" : "فرد", c.mobile_no || "", c.orders || 0, c.last_order || "", (c.balance || 0).toFixed(2)])); };
    const newOrderFor = (c) => { state.sheet = { type: "order", customer: { name: c.name, customer_name: c.customer_name, customer_type: c.customer_type, mobile_no: c.mobile_no } }; };
    const pay = () => (state.sheet = { type: "payment", customer: { name: d.value.name, customer_name: d.value.customer_name } });
    const financeDocLabels = { "Sales Invoice": "فاتورة", "Delivery Note": "بون تسليم", "Payment Entry": "دفعة" };
    const financeDocKinds = { "Sales Invoice": "sales_invoice", "Delivery Note": "delivery_note", "Payment Entry": "payment" };
    const customerFinance = computed(() => (d.value?.documents || []).filter((doc) => doc.docstatus === 1 && !doc.is_return && financeDocKinds[doc.doctype]));
    const correctCustomerDoc = (doc) => correctionReview(financeDocKinds[doc.doctype], doc.name, { subject: d.value.customer_name });
    const editCustomerReceipt = (doc) => { state.sheet = { type: "payment", edit: doc.name }; };
    // profile
    const pmenu = ref(false), merging = ref(null), editNote = ref(false), note = ref(""), remind = ref(null), phOpen = ref(false), jobLimit = ref(20);
    const closeMenus = () => { pmenu.value = false; more.value = false; stOpen.value = false; fmenu.value = null; phOpen.value = false; };
    onMounted(() => window.addEventListener("click", closeMenus));
    onBeforeUnmount(() => window.removeEventListener("click", closeMenus));
    const startNote = () => { note.value = d.value.note; editNote.value = true; };
    const saveExtra = async (args) => { try { d.value = await call("set_customer_extra", { name: d.value.name, ...args }, true); editNote.value = false; load(); } catch (e) { err.value = e.message; } };
    const startRemind = () => { const u = d.value.oldest_unpaid;
      remind.value = `السلام عليكم ${d.value.customer_name}،\nنذكّركم بأن المبلغ المتبقي هو ${fig(d.value.balance)} دج` + (u ? ` عن «${u.subject || u.name}» (${date(u.posting_date)})` : "") + `.\nشكرًا لثقتكم — ${state.boot.company_label || ""}`; };
    const sendRemind = () => { const l = waLink(d.value.mobile_no); if (l) window.open(l + "?text=" + encodeURIComponent(remind.value), "_blank", "noopener"); remind.value = null; };
    const toggleDisabled = async () => { pmenu.value = false;
      try { await call("set_customer_disabled", { name: d.value.name, disabled: d.value.disabled ? 0 : 1 }, true); toast(d.value.disabled ? "أُعيد تفعيل العميل" : "أُوقف العميل"); await open(d.value.name, true); load(); } catch (e) { err.value = e.message; } };
    const doMerge = async () => { const target = everyone.value.find((c) => c.name === merging.value);
      if (!target || !(await ask(`دمج «${d.value.customer_name}» في «${target.customer_name}»؟\nتنتقل كل طلباته وفواتيره ودفعاته وملفاته إلى «${target.customer_name}»، ويُحذف الاسم «${d.value.customer_name}».\nلا يمكن التراجع.`))) return;
      try { await call("merge_customers", { source: d.value.name, target: target.name }, true); toast("تم الدمج"); merging.value = null; await load(); open(target.name); } catch (e) { err.value = e.message; } };
    const exportOrders = () => { pmenu.value = false; csv(`طلبات ${d.value.customer_name}.csv`, ["الطلب", "الرقم", "التاريخ", "المبلغ", "دفع"],
      d.value.orders.map((o) => [o.atelier_subject || o.name, o.name, o.transaction_date, o.grand_total.toFixed(2), o.paid.toFixed(2)])); };
    const reorder = async (o) => { try { const n = await call("reorder_card", { name: o.name }, true); toast("أُنشئت بطاقة جديدة في اللوحة"); go("/?card=" + encodeURIComponent(n)); } catch (e) { toast(e.message, "error"); } };
    const uploading = ref(false);
    const copyText = async (t) => { try { await navigator.clipboard.writeText(t); toast("نُسخ مسار المجلد — الصقه في مستكشف الملفات"); } catch { /* selectable */ } };
    const onFile = async (e) => { const list = [...(e.target.files || [])]; if (!list.length) return; uploading.value = true;
      try { for (const x of list) await uploadPrivate(isImg({ file_name: x.name }) ? await shrinkImage(x) : x, "Customer", d.value.name); toast("رُفع الملف"); await open(d.value.name, true); }
      catch (x) { err.value = x.message; } finally { uploading.value = false; e.target.value = ""; } };
    const LOG_KINDS = [["call", "اتصال"], ["whatsapp", "واتساب"], ["visit", "زيارة"], ["promise", "وعد بالدفع"], ["note", "ملاحظة"]];
    const logKind = ref("call"), logText = ref(""), logOpen = ref(false), logInput = ref(null);
    const toggleLog = () => { logOpen.value = !logOpen.value; if (logOpen.value) nextTick(() => logInput.value?.focus()); };
    const addLog = async () => { try { d.value = await call("add_customer_log", { name: d.value.name, kind: logKind.value, text: logText.value }, true); logText.value = ""; logOpen.value = false; } catch (e) { err.value = e.message; } };
    const months6 = computed(() => { const out = [], base = parseDate(todayISO());
      for (let i = 5; i >= 0; i--) { const m = new Date(base.getFullYear(), base.getMonth() - i, 1), key = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
        out.push({ key, label: new Intl.DateTimeFormat("ar", { month: "short" }).format(m), total: (d.value?.months || []).find((x) => x.m === key)?.total || 0 }); } return out; });
    const maxMonth = computed(() => Math.max(1, ...months6.value.map((m) => m.total)));
    const stTo=ref(todayISO()), stFrom=ref(""), stLang=ref("fr"), stMode=ref("commercial");
    const stPeriod=ref("q"), stAmounts=ref(null), stError=ref("");
    const ST_PERIODS=[{id:"m",label:"هذا الشهر"},{id:"q",label:"3 أشهر"},{id:"y",label:"هذه السنة"},{id:"custom",label:"مخصصة"}];
    const stHelp={commercial:"الفواتير والدفعات، مع الطلبات المفتوحة غير المفوترة في قسم منفصل.",ledger:"الحركات المحاسبية والرصيد فقط، دون الطلبات المفتوحة.",summary:"الإجماليات والرصيد المتوقع دون تفاصيل الحركات."};
    const setPeriod=id=>{
      stPeriod.value=id;
      if(id==="custom")return;
      const n=parseDate(todayISO());
      stFrom.value=isoOf(new Date(n.getFullYear(),id==="y"?0:n.getMonth()-(id==="q"?2:0),1));
      stTo.value=todayISO();
    };
    const prefKey=()=>"nasaq.statement."+JSON.stringify([state.boot.user,d.value?.name]);
    const restoreStatement=()=>{
      let saved={};
      try{saved=JSON.parse(localStorage.getItem(prefKey()))||{};}catch{}
      stMode.value=Object.hasOwn(stHelp,saved.mode)?saved.mode:"commercial";
      stLang.value=saved.lang==="ar"?"ar":"fr";
      setPeriod("q");
      if(saved.period==="custom" && saved.from && saved.to){
        setPeriod("custom");stFrom.value=saved.from;stTo.value=saved.to;
      }else if(["m","y"].includes(saved.period))setPeriod(saved.period);
    };
    const statementUrl = computed(() => (d.value ? `/api/method/atelier.api.statement_pdf?name=${encodeURIComponent(d.value.name)}&from_date=${stFrom.value}&to_date=${stTo.value}&mode=${stMode.value}&lang=${stLang.value || "fr"}` : "#"));
    const sendStatement = () => { window.open(statementUrl.value, "_blank", "noopener");
      const text = `السلام عليكم ${d.value.customer_name}،\nنرسل لكم كشف حسابكم من ${date(stFrom.value)} إلى ${date(stTo.value)}.\n${state.boot.company_label || ""}`;
      window.open(waLink(d.value.mobile_no) + "?text=" + encodeURIComponent(text), "_blank", "noopener"); };
    const STATE_DOT = (o) => (o.archived ? "#98A2B3" : o.per_delivered >= 100 ? "#12B76A" : o.docstatus === 0 ? "#F79009" : "#2E90FA");
    const owesNow = computed(() => d.value && d.value.balance > 0.005);
    const TABS = computed(() => [["log", "التواصل"], ["files", "الملفات"], ...(d.value?.balance !== undefined ? [["account", "كشف الحساب"]] : []), ["stats", "الإحصاء"], ["data", "البيانات"]]);
    // list: one-click filters
    const quickF = (type, status) => Object.assign(f, { ...EMPTY, type: type || "all", status: status || "all" });
    const chips = computed(() => [
      { k: "all", t: "الكل", n: all.value.length, on: f.type === "all" && f.status === "all", run: () => quickF() },
      { k: "debt", t: "عليهم دين", n: all.value.filter(owes).length, on: f.status === "debt", run: () => quickF("all", "debt") },
      { k: "company", t: "مؤسسات", n: all.value.filter((c) => c.customer_type === "Company").length, on: f.type === "company" && f.status === "all", run: () => quickF("company") },
      { k: "person", t: "أفراد", n: all.value.filter((c) => c.customer_type !== "Company").length, on: f.type === "person" && f.status === "all", run: () => quickF("person") },
      { k: "away", t: "غابوا عنا", n: kpi.value.away, on: f.status === "away", run: () => quickF("all", "away") },
    ]);
    // list + side panel: one click shows a summary beside the list, double click / «فتح الملف» opens the full profile
    const pv = ref(null), pvd = ref(null), pvCache = {};
    const peek = async (c) => { pv.value = c; pvd.value = pvCache[c.name] || null;
      if (!pvd.value) { try { const r = await call("customer2", { name: c.name }); pvCache[c.name] = r; if (pv.value?.name === c.name) pvd.value = r; } catch { pvd.value = { orders: [], log: [] }; } } };
    const biggest = computed(() => [...all.value].filter(owes).sort((a, b) => b.balance - a.balance)[0] || null);
    const ageing = computed(() => { const b = [0, 0, 0, 0];
      for (const c of all.value.filter(owes)) { const d = c.overdue_days || 0; b[d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : 3] += c.balance; }
      return [["c", "لم يحن", b[0], ""], ["d30", "1–30 يومًا", b[1], b[1] ? "warn" : ""], ["d60", "31–60", b[2], b[2] ? "bad" : ""], ["old", "+60", b[3], b[3] ? "bad" : ""]]; });
    const topCustomers = computed(() => [...all.value].filter((c) => c.orders).sort((a, b) => b.orders - a.orders).slice(0, 4));
    const onKeys = (e) => { if (sel.value || !["ArrowDown", "ArrowUp"].includes(e.key) || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
      const list = rows.value; if (!list.length) return; e.preventDefault();
      const i = pv.value ? list.findIndex((c) => c.name === pv.value.name) : -1, n = Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
      peek(list[n]); nextTick(() => document.querySelector(`[data-cs="${CSS.escape(list[n].name)}"]`)?.scrollIntoView({ block: "nearest" })); };
    onMounted(() => window.addEventListener("keydown", onKeys)); onBeforeUnmount(() => window.removeEventListener("keydown", onKeys));
    const closeCustomer = () => {
      profileRequest++;
      sel.value = null;
      d.value = null;
      nextTick(() => {
        window.scrollTo(0, 0);
        directoryHeading.value?.focus({ preventScroll: true });
      });
    };
    // the customer's work, by year then month
    const jq = ref(""), hview = ref("list"), openYears = reactive({}), viewer = ref(null), jf = ref("all"), stOpen = ref(false), logAll = ref(false), filesAll = ref(false);
    watch([stOpen,()=>d.value?.name],([open])=>{if(open)restoreStatement();},{flush:"sync"});
    watch([stOpen,()=>d.value?.name,stMode,stPeriod,stFrom,stTo,stLang],([open,name,mode,period,from,to,lang],old,cleanup)=>{
      stAmounts.value=null;stError.value="";
      if(!open||!name)return;
      if(!from||!to||from>to){stError.value="اختر تاريخ بداية يسبق تاريخ النهاية أو يساويه.";return;}
      try{localStorage.setItem(prefKey(),JSON.stringify({mode,period,from,to,lang}));}catch{}
      let active=true;
      const timer=setTimeout(async()=>{
        try{
          const data=await call("statement_preview",{name,from_date:from,to_date:to,mode});
          if(active)stAmounts.value=data;
        }catch(e){if(active)stError.value=e.message;}
      },180);
      cleanup(()=>{active=false;clearTimeout(timer);});
    });

    const isOpenJob = (o) => (o.per_delivered || 0) < 100 && !o.archived && o.status !== "Closed";
    const JF = { all: () => true, open: isOpenJob, done: (o) => (o.per_delivered || 0) >= 100, unpaid: (o) => !o.price_pending && o.grand_total - (o.paid || 0) > 0.005,
      unbilled: (o) => !o.price_pending && (o.per_billed || 0) < 100 && o.docstatus < 2 && o.status !== "Closed" };
    const jobChips = computed(() => [["all", "الكل"], ["open", "جارية"], ["unpaid", "غير مدفوعة"], ["unbilled", "بلا فاتورة"]]
      .map(([k, t]) => ({ k, t, n: (d.value?.orders || []).filter(JF[k]).length })).filter((c) => c.k === "all" || c.n));
    const jobs = computed(() => { const n = jq.value.trim().toLowerCase();
      return (d.value?.orders || []).filter(JF[jf.value] || JF.all).filter((o) => !n || String(o.atelier_subject || o.name).toLowerCase().includes(n) || String(o.name).toLowerCase().includes(n)); });
    const imagesOf = (o) => (d.value?.card_files || []).filter((x) => x.attached_to_name === o.name && isImg(x));
    const thumbOf = (o) => o.cover || imagesOf(o)[0]?.file_url || null;
    const monthName = new Intl.DateTimeFormat("ar", { month: "long" });
    const years = computed(() => {
      const by = {};
      for (const o of jobs.value) {
        const dt = parseDate(String(o.transaction_date).slice(0, 10)), y = dt.getFullYear(), m = dt.getMonth();
        const Y = (by[y] ||= { y, total: 0, n: 0, months: {} });
        Y.total += o.price_pending ? 0 : (o.grand_total || 0); Y.n++;
        (Y.months[m] ||= { m, label: monthName.format(dt), items: [] }).items.push(o);
      }
      return Object.values(by).sort((a, b) => b.y - a.y).map((Y) => ({ ...Y, months: Object.values(Y.months).sort((a, b) => b.m - a.m) }));
    });
    const yearOpen = (y, i) => (openYears[y] !== undefined ? openYears[y] : i === 0 || !!jq.value.trim() || jf.value !== "all");
    const stOf = (o) => (d.value?.statuses || []).filter((x) => (o.status || []).includes(x.id));
    const payWord = (o) => (o.price_pending ? { t: "بلا سعر", c: "warn" } : o.grand_total - o.paid > 0.005 ? { t: "باقي " + money(o.grand_total - o.paid), c: "bad" } : { t: "مدفوع", c: "ok" });
    const gallery = computed(() => jobs.value.flatMap((o) => { const im = imagesOf(o); return im.length ? im.map((x) => ({ url: x.file_url, name: x.file_name, o })) : [{ url: null, name: "", o }]; }));
    const showImages = (o, url) => { const list = gallery.value.filter((g) => g.url); const i = list.findIndex((g) => (url ? g.url === url : g.o.name === o.name));
      if (i >= 0) viewer.value = { list, i }; else openCard(o); };
    const openCard = (o) => (state.sheet = { type: "order", edit: o.name });
    // gallery for the salesperson: delivered work, what it was and what it cost
    const gGroup = ref("all"), gSort = ref("new");
    const groupOf = (o) => (o.lines || [])[0]?.group || "أخرى";
    const gGroups = computed(() => { const c = {}; for (const o of jobs.value) c[groupOf(o)] = (c[groupOf(o)] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]); });
    watch(gGroups, (groups) => {
      if (gGroup.value !== "all" && !groups.some(([group]) => group === gGroup.value)) gGroup.value = "all";
    });
    const gallery2 = computed(() => { const list = jobs.value.filter((o) => gGroup.value === "all" || groupOf(o) === gGroup.value);
      return gSort.value === "price" ? [...list].sort((a, b) => (b.grand_total || 0) - (a.grand_total || 0)) : list; });
    const specOf = (o) => { const l = (o.lines || [])[0]; if (!l) return o.size || "";
      return [l.size || o.size, l.qty ? (Number.isInteger(l.qty) ? l.qty.toLocaleString("en-US") : fig(l.qty)) + " " + (l.unit || uom(l.uom)) : "", (o.lines.length > 1 ? "و" + (o.lines.length - 1 === 1 ? "بند آخر" : (o.lines.length - 1) + " بنود أخرى") : "")].filter(Boolean).join(" · "); };
    const unitOf = (o) => { const l = (o.lines || [])[0]; return l && l.rate && o.lines.length === 1 && l.qty > 1 ? fig(l.rate) + " / " + (/m|م/i.test(l.uom || "") ? (l.uom || "") : "وحدة") : ""; };
    // share chosen samples with the customer: a temporary public link
    const picking = ref(false), picked = reactive(new Set()), shareBox = ref(null);
    const togglePick = (o) => { if (!coverOf(o)) return toast("هذا العمل بلا صورة", "error"); picked.has(o.name) ? picked.delete(o.name) : picked.add(o.name); };
    const startShare = () => { shareBox.value = { prices: false, days: 30, busy: false, url: "" }; };
    const makeShare = async (send) => { const b = shareBox.value; b.busy = true;
      try {
        const items = (d.value.orders || []).filter((o) => picked.has(o.name)).map((o) => ({ order: o.name, file_url: coverOf(o), title: o.atelier_subject || o.name, spec: specOf(o), price: o.price_pending ? null : o.grand_total }));
        const r = await call("create_share", { items: JSON.stringify(items), days: b.days, prices: b.prices ? 1 : 0 }, true); b.url = r.url;
        try { await navigator.clipboard.writeText(r.url); } catch { /* shown below */ }
        if (send && waLink(d.value.mobile_no)) window.open(waLink(d.value.mobile_no) + "?text=" + encodeURIComponent(`السلام عليكم ${d.value.customer_name}،\nهذه نماذج من أعمالنا:\n${r.url}\n${state.boot.company_label || ""}`), "_blank", "noopener");
        toast(send ? "فُتح واتساب برابط النماذج" : "نُسخ الرابط");
      } catch (e) { toast(e.message, "error"); } finally { b.busy = false; } };
    const endShare = () => { shareBox.value = null; picking.value = false; picked.clear(); };
    const coverOf = (o) => o.cover || (isImg({ file_name: o.final || "" }) ? o.final : null) || imagesOf(o)[0]?.file_url || null;
    // files tab: grouped by job, identity first, kind = final / source / reference (guessed, can be corrected), old versions folded
    const fk = ref("all"), fq = ref(""), fsel = ref(null), verOpen = reactive({});
    const FILE_KINDS = [["final", "نهائي للطباعة"], ["source", "مصدر التصميم"], ["ref", "مراجع وصور"], ["identity", "الهوية"]];
    const SRC_EXT = ["ai", "psd", "indd", "cdr", "eps", "afdesign", "sketch", "fig", "svg", "tif", "tiff"];
    const extOf = (x) => (String(x.file_name || "").split(".").pop() || "").toLowerCase();
    const orderOf = computed(() => Object.fromEntries((d.value?.orders || []).map((o) => [o.name, o])));
    const kindOf = (x) => { if (x.atelier_kind) return x.atelier_kind; if (x.attached_to_doctype === "Customer") return "identity";
      const o = orderOf.value[x.attached_to_name], e = extOf(x); if (o && o.final === x.file_url) return "final";
      return SRC_EXT.includes(e) ? "source" : e === "pdf" ? "final" : "ref"; };
    const verKey = (x) => String(x.file_name || "").toLowerCase().replace(/[-_ .]?v\d+(?=\.[^.]+$)/, "").replace(/\s*\(\d+\)(?=\.[^.]+$)/, "");
    const verOf = (x) => (String(x.file_name || "").match(/v(\d+)\.[^.]+$/i) || [])[1];
    const kindCount = computed(() => { const c = { all: (d.value?.card_files || []).length }; for (const x of d.value?.card_files || []) { const k = kindOf(x); c[k] = (c[k] || 0) + 1; } return c; });
    const fileGroups = computed(() => {
      const n = fq.value.trim().toLowerCase(), by = new Map();
      const id = { key: "__id", title: "الهوية", sub: "الشعار والألوان والخطوط — تُستعمل في كل الأعمال", folder: d.value?.folder, all: [] };
      by.set("__id", id);
      for (const x of d.value?.card_files || []) {
        const k = kindOf(x), g = k === "identity" ? "__id" : x.attached_to_name;
        if (!by.has(g)) { const o = orderOf.value[g]; by.set(g, { key: g, title: o?.atelier_subject || x.atelier_subject || g, sub: o ? date(o.transaction_date) + (o.column ? " · " + o.column : "") : "", folder: o?.folder, order: o, all: [] }); }
        by.get(g).all.push(x);
      }
      return [...by.values()].map((G) => {
        const files = G.all.filter((x) => (fk.value === "all" || kindOf(x) === fk.value) && (!n || x.file_name.toLowerCase().includes(n) || String(G.title).toLowerCase().includes(n)));
        const rows = [], idx = {};
        for (const x of files) { const v = verKey(x); if (idx[v] === undefined) { idx[v] = rows.length; rows.push({ main: x, older: [] }); } else rows[idx[v]].older.push(x); }
        const rank = { final: 0, source: 1, identity: 1, ref: 2 };
        rows.sort((a, b) => rank[kindOf(a.main)] - rank[kindOf(b.main)]);
        return { ...G, rows, n: G.all.length };
      }).filter((G) => G.n);
    });
    const shownGroups = computed(() => fileGroups.value.filter((G) => G.rows.length && (!fsel.value || G.key === fsel.value)));
    const setKind = async (x, kind) => { try { await call("set_file_kind", { name: x.name, kind }, true); x.atelier_kind = kind; toast("تغيّر نوع الملف"); } catch (e) { toast(e.message, "error"); } };
    const fmenu = ref(null);
    const KIND_LABEL = Object.fromEntries(FILE_KINDS);
    const delCustFile = async (x) => { fmenu.value = null; if (!(await ask(`حذف «${x.file_name}» نهائيًا؟\nيُحذف من ملفات العميل. لا يمكن التراجع.`))) return;
      try { await call("delete_customer_file", { file: x.name }, true); toast("حُذف الملف"); await open(d.value.name, true); } catch (e) { toast(e.message, "error"); } };
    const fileSize = (b) => (!b ? "" : b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
    const viewFile = (x) => { if (isImg(x)) viewer.value = { list: [{ url: x.file_url, name: x.file_name, o: {} }], i: 0 }; else window.open(x.file_url, "_blank", "noopener"); };
    const allFiles = () => { hview.value = "files"; fsel.value = null; nextTick(() => document.querySelector(".cp-hist")?.scrollIntoView({ behavior: "smooth", block: "start" })); };
    const initial = (t) => (String(t || "?").trim()[0] || "?").toUpperCase();
    const finalName = (o) => decodeURIComponent((o.final || "").split("/").pop());
    // what the customer owes, in one sum: unpaid invoices + confirmed orders not invoiced yet
    const account = computed(() => {
      const o = (d.value?.orders || []).filter((x) => !x.price_pending && !["Closed"].includes(x.status));
      const summary = d.value?.commercial;
      return { invoices: summary?.ledger ?? 0, unbilled: summary?.unbilled ?? 0, total: summary?.total ?? 0, all: o.reduce((a, x) => a + (x.grand_total || 0), 0),
        delivered: (d.value?.orders || []).filter((x) => x.per_delivered >= 100).length };
    });
    const remaining = (o) => (o.price_pending ? null : Math.max(0, o.grand_total - (o.paid || 0)));
    const showNote = computed(() => !!(d.value?.note) || editNote.value);
    const openCount = computed(() => (d.value?.orders || []).filter((o) => (o.per_delivered || 0) < 100 && !o.archived && o.status !== "Closed").length);
    // profile layout (2026-12): one balance sentence whose parts filter the works; search, months and the
    // «most ordered» box appear only when the customer has enough work to need them
    const JOB_SEG = computed(() => [["all", "الكل"], ["open", "جارية"], ["done", "مسلّمة"]].map(([k, t]) => ({ k, t, n: (d.value?.orders || []).filter(JF[k]).length })));
    const JF_WORD = { unpaid: "غير المدفوعة", unbilled: "التي لم تُفوتر" };
    const showFrom = (k) => { jf.value = k; hview.value = "list"; jobLimit.value = 200; nextTick(() => document.querySelector(".cp-hist")?.scrollIntoView({ behavior: "smooth", block: "start" })); };
    const groups = computed(() => {
      const all = jobs.value;
      if (all.length <= 12) return [{ key: "all", label: "", items: all.slice(0, jobLimit.value), n: all.length }];
      const yr = (o) => String(o.transaction_date).slice(0, 4), thisYear = todayISO().slice(0, 4);
      const withYear = all.some((o) => yr(o) !== thisYear), by = new Map();
      // counts and totals are the whole month's; only the rows shown are cut at the limit
      all.forEach((o, i) => {
        const k = String(o.transaction_date).slice(0, 7), dt = parseDate(k + "-01");
        if (!by.has(k)) by.set(k, { key: k, label: monthName.format(dt) + (withYear ? " " + dt.getFullYear() : ""), items: [], total: 0, n: 0 });
        const G = by.get(k); G.n++; G.total += o.price_pending ? 0 : (o.grand_total || 0);
        if (i < jobLimit.value) G.items.push(o);
      });
      return [...by.values()].filter((G) => G.items.length);
    });
    const stageLine = (o) => [o.archived ? "مؤرشفة" : (o.per_delivered || 0) >= 100 ? "سُلّم" : o.column, ...stOf(o).map((x) => x.name)].filter(Boolean).join(" · ");
    const dotOf = (o) => stOf(o)[0]?.color || STATE_DOT(o);
    // a delivered job with no invoice yet is worth a flag; an open one is invoiced at delivery
    const flagOf = (o) => (o.price_pending ? "بلا سعر" : JF.done(o) && JF.unbilled(o) ? "بلا فاتورة" : "");
    const balParts = computed(() => {
      const x = d.value, A = account.value, out = [];
      if (!x) return out;
      if (A.unbilled > 0) {
        out.push({ t: "الإجمالي المتوقع " + money(A.total), b:true });
        const delivered = x.commercial.delivered;
        if (delivered) out.push({ t: "مسلّم دون فاتورة " + money(delivered), k:"unbilled" });
        if (A.unbilled > delivered) out.push({ t: "قيد التسليم وغير مفوتر " + money(A.unbilled-delivered), k:"unbilled" });
      }
      if (x.overdue_days) out.push({ t: "أقدم فاتورة متأخرة " + x.overdue_days + " يومًا", cls: "bad" });
      if (x.received !== undefined && A.all > 0.005) out.push({ t: (x.received || 0) > 0.005 ? (x.last_payment ? "آخر دفعة " + lastWord(x.last_payment) : "دفع " + fig(x.received) + " دج") : "لم يدفع شيئًا بعد" });
      if ((x.received || 0) > 0.005 && x.avg_pay_days > 0) out.push({ t: "يدفع عادةً بعد " + x.avg_pay_days + " يومًا", b: true });
      if (x.credit_limit) { const left = x.credit_limit - A.total;
        out.push({ t: left < 0 ? "تجاوز سقف الدين بـ " + fig(-left) + " دج" : "متبقٍ من سقف الدين " + fig(left) + " دج", cls: left < 0 ? "bad" : "" }); }
      return out;
    });
    const missing = computed(() => { const x = d.value; if (!x) return [];
      const m = [];
      if (!x.email_id) m.push("البريد");
      if (![x.address, x.city].some((v) => v && v !== "—")) m.push("العنوان");
      if (x.customer_type === "Company") { if (!x.legal?.rc) m.push("RC"); if (!x.legal?.nif) m.push("NIF"); }
      return m; });
    const ageBar = computed(() => { const tot = ageing.value.reduce((a, r) => a + r[2], 0) || 1;
      return ageing.value.map((r, i) => ({ k: r[0], t: r[1], v: r[2], w: (r[2] / tot) * 100, c: ["#94A3B8", "#F59E0B", "#EA580C", "#C0174C"][i] })); });
    if (sel.value) open(sel.value);
    return { customerFinance, financeDocLabels, correctCustomerDoc, editCustomerReceipt, phOpen, jobLimit, JOB_SEG, JF_WORD, showFrom, groups, stageLine, dotOf, flagOf, balParts, missing, ageBar, directoryHeading, profileHeading,
      s, load, sel, d, err, tab, q, f, draft, fopen, more, openFilters, applyFilters, resetFilters, TYPES, STATUSES, SORTS, everyone, ctags, rows, active, clearOne,
      kpi, quick, open, bal, lastWord, exportList, newOrderFor, pay, pmenu, merging, editNote, note, startNote, saveExtra, remind, startRemind, sendRemind, toggleDisabled,
      doMerge, exportOrders, reorder, uploading, onFile, copyText, LOG_KINDS, logKind, logText, logOpen, logInput, toggleLog, addLog, months6, maxMonth, stFrom, stTo, stLang, stMode, ST_PERIODS, setPeriod, stPeriod, stHelp, stAmounts, stError, statementUrl, sendStatement, STATE_DOT,
      owesNow, TABS, labelStyle, isImg, waLink, money, fig, date, ago, state, go, t,
      pv, pvd, peek, biggest, ageing, topCustomers, num, all,
      account, remaining, showNote, chips, gGroup, gSort, groupOf, gGroups, gallery2, specOf, unitOf, coverOf, picking, picked, togglePick, startShare, makeShare, endShare, shareBox, fk, fq, fsel, verOpen, FILE_KINDS, kindOf, verOf, kindCount, fileGroups, shownGroups, setKind, fmenu, KIND_LABEL, delCustFile, fileSize, viewFile, allFiles, extOf, jf, jobChips, stOpen, logAll, filesAll, closeCustomer, jq, hview, openYears, viewer, jobs, imagesOf, thumbOf, years, yearOpen, stOf, payWord, gallery, showImages, openCard, initial, finalName, openCount, folderLink, inkOn };
  },
  template: `
  <div class="cl r3-cl party-page customers-page" :class="{'has-sel': sel}">
    <div class="cl-main">
      <header class="cl-head ph2">
        <div class="cl-head-row">
          <div class="ph-title" data-guide-launcher><h1>العملاء</h1><div class="r3-meta" v-if="s.data"><b>{{ rows.length }}</b> {{ rows.length === 1 ? 'عميل' : 'عملاء' }}<template v-if="kpi.debtN"> · <span class="bad">{{ kpi.debtN }} عليهم {{ money(kpi.debt) }}</span></template></div></div>
          <div class="btn-row c4-page-actions">
            <button v-if="state.boot.can.customer" type="button" class="cl-btn primary" data-guide-open="customer-new" @click="state.sheet = {type: 'customer'}"><Icon name="plus" :size="16"/>عميل جديد</button>
            <div class="cl-pop-host">
              <button type="button" class="cl-btn icon" aria-label="المزيد" :aria-expanded="more" @click.stop="more = !more; fopen = false"><Icon name="more" :size="18"/></button>
              <div v-if="more" class="cl-pop cl-menu" @click.stop><button type="button" @click="exportList"><Icon name="file" :size="16"/>تصدير القائمة (Excel)</button></div>
            </div>
          </div>
        </div>
      </header>

      <div v-if="s.loading && !s.data" class="ws-loading">جارٍ التحميل…</div>
      <div v-else-if="s.error" class="alert error c4-page-error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <template v-else-if="s.data">
        <div class="r3-md">
          <aside class="r3-ml" aria-labelledby="customer-directory">
            <div class="c4-directory-tools">
              <h2 id="customer-directory" ref="directoryHeading" tabindex="-1">دليل العملاء</h2>
              <div v-if="q || active.length" class="ns-search-result" role="status"><span>النتائج · {{rows.length}}</span><button type="button" @click="q='';resetFilters()">عرض كل العملاء</button></div>
              <div class="btn-row">
                <label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">ابحث عن عميل</span><input type="search" v-model="q" name="customer" @keydown.esc.stop="q=''" placeholder="ابحث بالاسم أو الهاتف…"></label>
                <div class="cl-pop-host">
                  <button type="button" class="cl-btn icon" aria-label="تصفية العملاء" :class="{on: active.length}" :aria-expanded="fopen" @click.stop="openFilters"><Icon name="filter" :size="16"/></button>
                  <div v-if="fopen" class="cl-pop cl-filters" data-guide-window="customers-filter" @click.stop>
                    <label class="cl-fgroup"><span>عرض</span><select class="input" aria-label="عرض العملاء" v-model="draft.status"><option v-for="x in STATUSES" :key="x[0]" :value="x[0]">{{ x[1] }}</option></select></label>
                    <div class="cl-fgroup"><span>النوع</span><div class="cl-seg"><button v-for="x in TYPES" :key="x[0]" type="button" :aria-pressed="draft.type === x[0]" @click="draft.type = x[0]">{{ x[1] }}</button></div></div>
                    <label v-if="s.data && s.data.rows.some((c) => (c.tags || []).length)" class="cl-fgroup"><span>التصنيف</span><select class="input" v-model="draft.tag"><option value="">كل التصنيفات</option><option v-for="x in s.data.customer_tags" :key="x.id" :value="x.id">{{ x.name }}</option></select></label>
                    <label class="cl-fgroup"><span>الترتيب</span><select class="input" v-model="draft.sort"><option v-for="x in SORTS" :key="x[0]" :value="x[0]">{{ x[1] }}</option></select></label>
                    <div class="cl-pop-foot"><button type="button" class="cl-link" @click="resetFilters">إعادة ضبط</button><button type="button" class="cl-btn primary" @click="applyFilters">تطبيق</button></div>
                  </div>
                </div>
              </div>
              <div class="c4-seg" role="group" aria-label="عرض العملاء">
                <button type="button" :aria-pressed="f.status === 'all'" @click="f.status = 'all'"><span>الكل</span><small>{{ kpi.total }}</small></button>
                <button type="button" :aria-pressed="f.status === 'debt'" @click="f.status = 'debt'">عليهم دين {{ kpi.debtN }}</button>
              </div>
              <div v-if="active.some(a => a.k === 'tag')" class="cl-active c4-directory-tags">
                <button v-for="a in active.filter(a => a.k === 'tag')" :key="a.k" type="button" class="cl-chip" :aria-label="'إزالة ' + a.t" @click="clearOne(a.k)">{{ a.t }}<Icon name="x" :size="13"/></button>
              </div>
            </div>
            <div class="c4-directory-list">
              <div v-if="!rows.length" class="cl-empty">لا عملاء يطابقون البحث أو التصفية.</div>
              <button v-for="c in rows" :key="c.name" type="button" class="r3-ci" :class="{on: sel === c.name, off: c.disabled}" :data-cs="c.name" :aria-current="sel === c.name ? 'true' : null" @click="open(c.name)">
                <img v-if="c.image" :src="c.image" class="ns-mini" alt="" loading="lazy"><Avatar v-else :name="c.customer_name" :size="36"/>
                <span class="t"><b>{{ c.customer_name }}<Icon v-if="c.vip" name="star" :size="13" class="cl-star"/></b><small>{{ c.customer_type === 'Company' ? 'مؤسسة' : 'فرد' }}<template v-if="c.open_orders"> · {{ c.open_orders }} جارية</template><template v-else-if="c.orders"> · {{ c.orders }} {{ c.orders === 1 ? 'عمل' : 'أعمال' }}</template></small></span>
                <span class="v"><b :class="bal(c.balance).cls" :title="c.unbilled?'يشمل الطلبات غير المفوترة':'الرصيد'"><small v-if="c.unbilled && c.balance!=null">المتوقع </small>{{ c.balance === null ? '' : bal(c.balance).text }}</b><small :class="{warn: c.away}">{{ c.overdue_days ? 'متأخر ' + c.overdue_days + ' يومًا' : lastWord(c.last_order) }}</small></span>
              </button>
            </div>
          </aside>
          <div class="r3-dp">
          <div v-if="sel" class="cp">
      <button type="button" class="cl-btn c4-directory-back" aria-label="العودة إلى العملاء" @click="closeCustomer"><Icon name="back" :size="16"/>دليل العملاء</button>
      <div v-if="err" class="alert error" role="alert">{{ err }} <button type="button" class="cl-btn sm" @click="open(sel, !!d)">إعادة المحاولة</button></div>
      <div v-else-if="!d" class="ws-loading">جارٍ التحميل…</div>
      <template v-else>
        <header class="cp-card cp-head">
          <div class="c4-banner">
            <div class="c4-identity">
              <button type="button" class="cl-btn icon ghost cp-back" aria-label="العودة إلى العملاء" title="العملاء" @click="closeCustomer"><Icon name="back" :size="16"/></button>
              <button type="button" class="c4-avatar ns-face" :disabled="!d.can_edit" title="تعديل الصورة والبيانات" @click="state.sheet = {type: 'customer', name: d.name}"><img v-if="d.image" :src="d.image" alt="صورة الملف"><span v-else>{{ initial(d.customer_name) }}</span></button>
              <div class="cp-id">
                <h2 ref="profileHeading" tabindex="-1">{{ d.customer_name }}</h2>
                <div class="c4-sub">
                  <button v-if="d.can_edit" type="button" class="cl-star-btn" :aria-pressed="!!d.vip" :aria-label="d.vip ? 'إلغاء زبون مميز' : 'زبون مميز'" @click="saveExtra({vip: d.vip ? 0 : 1})"><Icon name="star" :size="16"/></button>
                  <span>{{ d.customer_type === 'Company' ? 'مؤسسة' : 'فرد' }}</span><span v-if="d.since">عميل منذ {{ date(d.since) }}</span><span v-for="id in d.tags.filter(x => ctags[x])" :key="id">{{ ctags[id].name }}</span>
                </div>
                <div v-if="d.mobile_no" class="cl-pop-host">
                  <button type="button" class="c4-phone" :aria-expanded="phOpen" @click.stop="phOpen = !phOpen; pmenu = false; stOpen = false"><Icon name="phone" :size="14"/><bdi dir="ltr">{{ d.mobile_no }}</bdi><Icon name="down" :size="12"/></button>
                  <div v-if="phOpen" class="cl-pop cl-menu c4-phmenu" data-guide-window="contact-menu" @click.stop>
                    <a :href="'tel:' + d.mobile_no" @click="phOpen = false"><Icon name="phone" :size="15"/>اتصال</a>
                    <a v-if="waLink(d.mobile_no)" target="_blank" rel="noopener" :href="waLink(d.mobile_no)" @click="phOpen = false"><Icon name="msg" :size="15"/>واتساب</a>
                    <button type="button" @click="copyText(d.mobile_no); phOpen = false"><Icon name="file" :size="15"/>نسخ الرقم</button>
                  </div>
                </div>
              </div>
            </div>
            <div v-if="d.balance != null || account.total > 0.005" class="c4-bal">
              <div v-if="account.invoices > 0.005" class="c4-big c4-owed"><small>{{ account.unbilled ? "المتبقي على الفواتير" : "الباقي على العميل" }}</small>{{ money(account.invoices) }}</div>
              <div v-else-if="account.invoices < -0.005" class="c4-big c4-credit"><small>له عندنا</small>{{ money(-account.invoices) }}</div>
              <div v-else class="c4-big c4-settled">لا رصيد مفوتر مستحق</div>
              <div v-if="balParts.length" class="c4-why"><template v-for="x in balParts" :key="x.t"><button v-if="x.k" type="button" class="c4-pick" @click="showFrom(x.k)">{{ x.t }}</button><b v-else-if="x.b">{{ x.t }}</b><span v-else :class="{'c4-owed': x.cls === 'bad'}">{{ x.t }}</span></template></div>
            </div>
          </div>
          <div class="cp-acts btn-row" role="group" aria-label="إجراءات ملف العميل">
            <button v-if="state.boot.can.order" type="button" class="cl-btn primary" @click="newOrderFor(d)"><Icon name="plus" :size="16"/>طلب جديد</button>
            <button v-if="state.boot.can.payment" type="button" class="cl-btn" data-g="cust-pay" @click="pay">استلمت دفعة</button>
            <div v-if="d.balance !== undefined" class="cl-pop-host c4-statement">
              <button type="button" class="cl-btn c4-stl" aria-label="كشف الحساب" :aria-expanded="stOpen" @click.stop="stOpen = !stOpen; pmenu = false; phOpen = false"><Icon name="file" :size="16"/><span>كشف الحساب</span></button>
              <div v-if="stOpen" class="cl-pop cp-stpop" data-guide-window="statement" @click.stop>
                <div class="st-h"><b>كشف الحساب</b><span class="muted">{{ d.customer_name }}</span></div>
                <div class="st-sec"><span class="st-l">الفترة</span>
                  <div class="st-seg"><button v-for="p in ST_PERIODS" :key="p.id" type="button" :aria-pressed="stPeriod === p.id" @click="setPeriod(p.id)">{{ p.label }}</button></div>
                  <div v-if="stPeriod==='custom'" class="cp-stdates"><label class="cl-fgroup">من<input type="date" class="input" v-model="stFrom"></label><label class="cl-fgroup">إلى<input type="date" class="input" v-model="stTo"></label></div>
                  <small v-else class="muted">من {{date(stFrom)}} إلى {{date(stTo)}}</small>
                  <label class="cl-fgroup">نوع الكشف<select class="input" v-model="stMode"><option value="commercial">تجاري شامل</option><option value="ledger">محاسبي دون الطلبات</option><option value="summary">ملخص الأرصدة</option></select></label>
                  <small class="muted">{{stHelp[stMode]}}</small>
                  <div class="st-preview" role="status">
                    <span v-if="stError" class="bad">{{stError}}</span>
                    <span v-else-if="!stAmounts">جارٍ حساب الرصيد…</span>
                    <template v-else>
                      <div><span>{{stAmounts.ledger<0?'رصيد لصالح العميل':'الرصيد المحاسبي'}}</span><b>{{money(Math.abs(stAmounts.ledger))}}</b></div>
                      <template v-if="stAmounts.unbilled">
                        <div>غير مفوتر <b>{{money(stAmounts.unbilled)}}</b></div>
                        <div>الإجمالي المتوقع <b>{{money(stAmounts.total)}}</b></div>
                      </template>
                    </template>
                  </div></div>
                <div class="st-sec"><span class="st-l">لغة الكشف</span>
                  <div class="st-seg two"><button type="button" :aria-pressed="(stLang || 'fr') === 'fr'" @click="stLang = 'fr'">Français</button><button type="button" :aria-pressed="(stLang || 'fr') === 'ar'" @click="stLang = 'ar'">العربية</button></div></div>
                <div class="st-act"><a class="cl-btn primary" target="_blank" rel="noopener" :href="stAmounts ? statementUrl : null" :aria-disabled="!stAmounts" @click="stAmounts && (stOpen = false)">تحميل PDF</a>
                  <button v-if="waLink(d.mobile_no)" type="button" class="cl-btn" :disabled="!stAmounts" @click="sendStatement(); stOpen = false">إرسال بواتساب</button></div>
                <span v-if="waLink(d.mobile_no)" class="muted st-note">واتساب لا يقبل الإرفاق من رابط: يُحمَّل الملف ثم أرفقه في المحادثة.</span></div>
            </div>
            <div class="cl-pop-host c4-profile-more">
              <button type="button" class="cl-btn icon" aria-label="مزيد من إجراءات العميل" :aria-expanded="pmenu" @click.stop="pmenu = !pmenu; stOpen = false; phOpen = false"><Icon name="more" :size="18"/></button>
              <div v-if="pmenu" class="cl-pop cl-menu mx-pop" data-guide-window="customer-actions" @click.stop>
                <div class="mx-quick">
                  <button v-if="owesNow && waLink(d.mobile_no)" type="button" @click="pmenu = false; startRemind()"><Icon name="msg" :size="18"/>تذكير بالدفع</button>
                  <button v-if="d.can_edit" type="button" @click="pmenu = false; state.sheet = {type: 'customer', name: d.name}"><Icon name="edit" :size="18"/>تعديل البيانات</button></div>
                <div class="mx-grp"><span class="mx-gh">الملف</span>
                  <button v-if="d.can_edit" type="button" class="tm-pop-row mx-row" @click="pmenu = false; startNote()"><Icon name="pin" :size="15"/><span class="mx-t"><b>{{ d.note ? 'تعديل الملاحظة الثابتة' : 'إضافة ملاحظة ثابتة' }}</b><small>تظهر في كل طلب جديد لهذا العميل</small></span></button>
                  <a v-if="d.folder" :href="folderLink(d.folder)" class="tm-pop-row mx-row" @click="pmenu = false"><Icon name="file" :size="15"/><span class="mx-t"><b>افتح مجلد العميل</b></span></a>
                  <button type="button" class="tm-pop-row mx-row" @click="exportOrders"><Icon name="file" :size="15"/><span class="mx-t"><b>تصدير أعماله (Excel)</b></span></button></div>
                <div v-if="state.boot.role === 'manager' || (s.data && s.data.manager)" class="mx-grp"><span class="mx-gh">الحساب</span>
                  <button v-if="state.boot.role === 'manager'" type="button" class="tm-pop-row mx-row" @click="pmenu = false; state.sheet = {type: 'opening', party_type: 'Customer', party: d.name, title: d.customer_name || d.name}"><Icon name="wallet" :size="15"/><span class="mx-t"><b>دين سابق</b><small>دين من قبل استعمال البرنامج</small></span></button>
                  <button v-if="s.data && s.data.manager" type="button" class="tm-pop-row mx-row" @click="pmenu = false; merging = ''"><Icon name="users" :size="15"/><span class="mx-t"><b>دمج مع عميل آخر</b><small>تنتقل كل أعماله ودفعاته، ولا تراجع</small></span></button></div>
                <div v-if="d.can_edit" class="mx-foot"><button type="button" class="tm-pop-row mx-row" :class="{'tm3-danger': !d.disabled}" @click="toggleDisabled"><Icon name="x" :size="15"/><span class="mx-t"><b>{{ d.disabled ? 'إعادة تفعيل العميل' : 'إيقاف العميل' }}</b><small>{{ d.disabled ? 'يعود إلى القوائم واختيار العملاء' : 'يختفي من القوائم ومن اختيار العملاء، وتبقى أعماله' }}</small></span></button></div></div>
            </div>
          </div>
        </header>
        <div v-if="d.disabled" class="cl-note muted-note">هذا العميل موقوف: لا يظهر في القوائم ولا في اختيار العملاء.</div>
        <div v-if="merging !== null" class="cp-card cp-pad">
          <b>دمج «{{ d.customer_name }}» في عميل آخر</b>
          <span class="muted">تنتقل كل طلباته وفواتيره ودفعاته وملفاته إلى العميل المختار، ويُحذف هذا الاسم. لا يمكن التراجع.</span>
          <select class="input" v-model="merging" aria-label="العميل الذي يبقى"><option value="">اختر العميل الذي يبقى…</option>
            <option v-for="c in everyone.filter(x => x.name !== d.name && x.customer_type === d.customer_type)" :key="c.name" :value="c.name">{{ c.customer_name }}</option></select>
          <div class="row" style="gap:8px"><button type="button" class="cl-btn danger" :disabled="!merging" @click="doMerge">دمج</button><button type="button" class="cl-btn ghost" @click="merging = null">إلغاء</button></div>
        </div>
        <div v-if="remind !== null" class="cp-card cp-pad"><label class="muted" for="remind-t">رسالة التذكير (عدّلها قبل الإرسال)</label><textarea id="remind-t" class="input" v-model="remind" rows="5"></textarea>
          <div class="row" style="gap:8px"><button type="button" class="cl-btn primary" @click="sendRemind">فتح في واتساب</button><button type="button" class="cl-btn ghost" @click="remind = null">إلغاء</button></div></div>

        <div class="cp-2col"><div class="cp-main">
        <section class="cp-card cp-hist" aria-label="أعماله">
          <div class="cp-hist-head c4-work-head" :class="{'cpg-head': hview === 'gallery'}">
            <div class="c4-work-title">
              <h2>الأعمال <span class="muted">{{ d.orders.length }}</span></h2>
              <div class="c4-seg c4-views" role="group" aria-label="طريقة العرض"><button type="button" :aria-pressed="hview === 'list'" @click="hview = 'list'">قائمة</button><button type="button" :aria-pressed="hview === 'gallery'" @click="hview = 'gallery'">صور</button><button type="button" :aria-pressed="hview === 'files'" @click="hview = 'files'">ملفات {{ d.card_files.length }}</button></div>
            </div>
            <div class="c4-work-tools">
              <template v-if="hview !== 'files' && d.orders.length">
                <div class="c4-seg" role="group" aria-label="الأعمال"><button v-for="c in JOB_SEG" :key="c.k" type="button" :aria-pressed="jf === c.k" @click="jf = c.k; jobLimit = 20">{{ c.k === 'all' ? c.t : c.t + ' ' + c.n }}</button></div>
                <button v-if="JF_WORD[jf]" type="button" class="cl-chip" :aria-label="'إلغاء: ' + JF_WORD[jf]" @click="jf = 'all'">{{ JF_WORD[jf] }}<Icon name="x" :size="13"/></button></template>
              <template v-if="hview === 'files'"><button v-for="k in [['all', 'الكل'], ['final', 'نهائي'], ['source', 'مصدر'], ['ref', 'مراجع'], ['identity', 'الهوية']]" :key="k[0]" v-show="k[0] === 'all' || kindCount[k[0]]" type="button" class="bd-chip" :aria-pressed="fk === k[0]" @click="fk = k[0]">{{ k[1] }} <span class="cl-quick-n">{{ kindCount[k[0]] || 0 }}</span></button></template>
              <label v-if="hview === 'files'" class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في الملفات</span><input type="search" v-model="fq" placeholder="اسم الملف أو العمل"></label>
              <label v-else-if="d.orders.length" class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في أعماله</span><input type="search" v-model="jq" placeholder="ابحث في أعماله"></label>
              <div v-if="hview === 'gallery'" class="btn-row cpg-tools" role="group" aria-label="أدوات الصور">
                <template v-if="!picking"><button type="button" class="cl-btn" @click="picking = true">مشاركة نماذج</button>
                  <select class="input cpg-sort" v-model="gSort" aria-label="الترتيب"><option value="new">الأحدث</option><option value="price">الأعلى سعرًا</option></select></template>
                <template v-else><span class="cpg-pickn">اختر الأعمال: {{ picked.size }}</span><button type="button" class="cl-btn primary" :disabled="!picked.size" @click="startShare">مشاركة</button><button type="button" class="cl-btn" @click="endShare">إلغاء</button></template></div>
            </div>
          </div>
          <div v-if="hview === 'files'" class="cpf">
            <nav class="cpf-tree" aria-label="مجموعات الملفات"><button type="button" :aria-pressed="!fsel" @click="fsel = null">كل الأعمال<i>{{ d.card_files.length }}</i></button>
              <button v-for="G in fileGroups" :key="G.key" type="button" :aria-pressed="fsel === G.key" :class="{id: G.key === '__id'}" @click="fsel = G.key"><span class="ellipsis">{{ G.title }}</span><i>{{ G.n }}</i></button>
</nav>
            <div class="cpf-body">
              <div class="cpf-help">الملفات مرتبة حسب العمل. الملفات تُرفع من بطاقة العمل. لجعل ملف (مثل الشعار) من <b>الهوية</b> أو لحذفه اضغط <b>⋯</b> بجانبه.</div>
              <div v-if="!shownGroups.length" class="muted cp-pad">{{ d.card_files.length ? 'لا ملفات تطابق التصفية.' : 'لا ملفات بعد. ما يُرفق في البطاقات يظهر هنا مرتبًا حسب العمل.' }}</div>
              <section v-for="G in shownGroups" :key="G.key" class="cpf-grp">
                <div class="cpf-gh"><b class="ellipsis">{{ G.title }}</b><span class="muted">{{ G.sub }}</span><button v-if="G.order" type="button" class="cl-link" @click="openCard(G.order)">فتح البطاقة</button>
                  <span v-if="G.folder" class="od-path cpf-path"><code dir="ltr" :title="G.folder">{{ G.folder }}</code><button type="button" class="od-pbtn" @click="copyText(G.folder)">نسخ</button><a class="od-pbtn pri" :href="folderLink(G.folder)">فتح المجلد</a></span></div>
                <template v-for="r in G.rows" :key="r.main.name">
                  <div class="cpf-row">
                    <span class="cpf-ic" :class="'k-' + kindOf(r.main)"><img v-if="isImg(r.main)" :src="r.main.file_url" alt="" loading="lazy"><template v-else>{{ extOf(r.main).slice(0, 4).toUpperCase() || '?' }}</template></span>
                    <button type="button" class="cpf-n" :title="r.main.file_name" @click="viewFile(r.main)"><b class="ellipsis">{{ r.main.file_name }}</b><span class="muted">{{ ago(r.main.creation) }}<template v-if="r.main.file_size"> · {{ fileSize(r.main.file_size) }}</template><template v-if="verOf(r.main)"> · v{{ verOf(r.main) }}</template></span></button>
                    <span class="cpf-badge" :class="'k-' + kindOf(r.main)">{{ KIND_LABEL[kindOf(r.main)] }}</span>
                    <span class="btn-row cpf-acts"><a class="cl-btn sm" :href="r.main.file_url" download>تنزيل</a>
                      <span v-if="d.can_edit" class="cl-pop-host"><button type="button" class="cl-btn icon sm" aria-label="خيارات الملف" :aria-expanded="fmenu === r.main.name" @click.stop="fmenu = fmenu === r.main.name ? null : r.main.name"><Icon name="more" :size="16"/></button>
                        <div v-if="fmenu === r.main.name" class="cl-pop cl-menu cpf-menu" data-guide-window="customer-file-menu" @click.stop>
                          <span class="cpf-mh">نوع الملف</span>
                          <button v-for="k in FILE_KINDS" :key="k[0]" type="button" :aria-pressed="kindOf(r.main) === k[0]" @click="setKind(r.main, k[0]); fmenu = null"><i class="cpf-dot" :class="'k-' + k[0]"></i>{{ k[1] }}</button>
                          <hr><button type="button" class="bad" @click="delCustFile(r.main)">حذف الملف</button></div></span></span>
                  </div>
                  <button v-if="r.older.length" type="button" class="cpf-ver" @click="verOpen[r.main.name] = !verOpen[r.main.name]">{{ verOpen[r.main.name] ? 'إخفاء' : 'النسخ السابقة' }} ({{ r.older.length }}) <Icon :name="verOpen[r.main.name] ? 'up' : 'down'" :size="12"/></button>
                  <template v-if="verOpen[r.main.name]"><div v-for="x in r.older" :key="x.name" class="cpf-row old">
                    <span class="cpf-ic">{{ extOf(x).slice(0, 4).toUpperCase() }}</span>
                    <button type="button" class="cpf-n" @click="viewFile(x)"><b class="ellipsis">{{ x.file_name }}</b><span class="muted">{{ ago(x.creation) }}</span></button><span class="cpf-badge">نسخة سابقة</span>
                    <span class="btn-row cpf-acts"><a class="cl-btn sm" :href="x.file_url" download>تنزيل</a><button v-if="d.can_edit" type="button" class="cl-btn sm" @click="delCustFile(x)">حذف</button></span></div></template>
                </template>
              </section>
            </div>
          </div>
          <div v-else-if="!jobs.length" class="muted cp-pad">{{ jf === 'done' && !account.delivered ? 'لا أعمال مسلَّمة بعد.' : jq.trim() || jf !== 'all' ? 'لا أعمال تطابق التصفية.' : 'لا أعمال بعد.' }}</div>
          <div v-else-if="hview === 'list'" class="cp-tbl-wrap">
            <table class="cl-table cp-tbl c4-tbl" aria-label="الأعمال والمبالغ بالدينار الجزائري">
              <colgroup><col class="c4-work-col"><col class="c4-state-col"><col class="c4-date-col"><col class="c4-money-col"><col class="c4-money-col"></colgroup>
              <thead><tr><th scope="col">العمل</th><th scope="col">الحالة</th><th scope="col">التاريخ</th><th scope="col">المبلغ</th><th scope="col">الباقي</th></tr></thead>
              <tbody v-for="G in groups" :key="G.key">
                <tr v-if="G.label" class="c4-grp"><td colspan="5"><bdi>{{ G.label }}</bdi><span>{{ G.n }} {{ G.n === 1 ? 'عمل' : 'أعمال' }} · {{ fig(G.total) }} دج</span></td></tr>
                <tr v-for="o in G.items" :key="o.name" class="cp-row" tabindex="0" :title="'فتح بطاقة ' + (o.atelier_subject || o.name)" @click="openCard(o)" @keydown.enter.self="openCard(o)" @keydown.space.self.prevent="openCard(o)">
                  <th scope="row"><div class="c4-job">
                    <button v-if="thumbOf(o)" type="button" class="c4-th" :aria-label="'صور ' + (o.atelier_subject || o.name)" @click.stop="showImages(o)"><img :src="thumbOf(o)" alt="" width="40" height="40" loading="lazy"></button>
                    <span v-else class="c4-th c4-th0" :style="{background: o.cover_color || 'var(--sunken)', color: o.cover_color ? inkOn(o.cover_color) : 'var(--ink)'}">{{ initial(o.atelier_subject || o.name) }}</span>
                    <span class="c4-jt"><b>{{ o.atelier_subject || o.name }}</b>
                      <span v-if="specOf(o)" class="c4-spec">{{ specOf(o) }}</span>
                      <a v-if="o.final" class="cp-final" :href="o.final" download @click.stop><Icon name="star" :size="12"/>الملف النهائي</a></span>
                  </div></th>
                  <td class="c4-status"><span class="c4-st"><i :style="{background: dotOf(o)}" aria-hidden="true"></i><span>{{ stageLine(o) || '—' }}<em v-if="flagOf(o)">{{ flagOf(o) }}</em></span></span></td>
                  <td class="c4-date" data-label="التاريخ"><bdi>{{ date(o.transaction_date) }}</bdi></td>
                  <td class="c4-amount" data-label="المبلغ"><span v-if="o.price_pending" class="muted">—</span><bdi v-else>{{ fig(o.grand_total) }}</bdi></td>
                  <td class="c4-amount" data-label="الباقي"><span v-if="remaining(o) === null" class="muted">—</span><bdi v-else-if="remaining(o) > 0.005" class="cp-pay bad">{{ fig(remaining(o)) }}</bdi><span v-else class="c4-paid">مدفوع</span></td>
                </tr>
              </tbody>
            </table>
            <button v-if="jobs.length > jobLimit" type="button" class="c4-more" @click="jobLimit = 1000">عرض {{ jobs.length - jobLimit }} {{ jobs.length - jobLimit === 1 ? 'عمل أقدم' : 'أعمال أقدم' }}</button>
          </div>
          <div v-else class="cpg">
            <div v-if="gGroups.length > 1" class="cpg-bar btn-row" role="group" aria-label="تصفية الصور حسب الخدمة"><button type="button" class="bd-chip" :aria-pressed="gGroup === 'all'" @click="gGroup = 'all'">كل الخدمات <span class="cl-quick-n">{{ jobs.length }}</span></button>
              <button v-for="g in gGroups" :key="g[0]" type="button" class="bd-chip" :aria-pressed="gGroup === g[0]" @click="gGroup = g[0]">{{ g[0] }} <span class="cl-quick-n">{{ g[1] }}</span></button></div>
            <div class="cpg-grid">
              <article v-for="o in gallery2" :key="o.name" class="cpg-it" :class="{picking, picked: picked.has(o.name), nopic: picking && !coverOf(o)}">
                <button type="button" class="cpg-ph" :style="coverOf(o) ? {} : {background: o.cover_color || '#98A2B3'}" :aria-label="'صور ' + (o.atelier_subject || o.name)" @click="picking ? togglePick(o) : coverOf(o) ? showImages(o, imagesOf(o)[0]?.file_url) : openCard(o)">
                  <span v-if="picking && coverOf(o)" class="cpg-check" aria-hidden="true">{{ picked.has(o.name) ? '✓' : '' }}</span>
                  <img v-if="coverOf(o)" :src="coverOf(o)" alt="" loading="lazy"><span v-else class="cpg-ini">{{ initial(o.atelier_subject || o.name) }}</span>
                  <span v-if="gGroups.length > 1" class="cpg-tag">{{ groupOf(o) }}</span><span v-if="(o.per_delivered || 0) < 100" class="cpg-tag run">قيد التنفيذ</span></button>
                <div class="cpg-in">
                  <button type="button" class="cpg-t" dir="auto" :title="o.atelier_subject || o.name" @click="openCard(o)">{{ o.atelier_subject || o.name }}</button>
                  <span class="cpg-spec">{{ specOf(o) || '—' }}</span>
                  <div class="cpg-pr"><b v-if="!o.price_pending">{{ money(o.grand_total) }}</b><b v-else class="warn">بلا سعر</b><small v-if="unitOf(o)">{{ unitOf(o) }}</small></div>
                  <div class="cpg-ft"><span>{{ date(o.transaction_date) }}</span>
                    <button v-if="state.boot.can.order" type="button" class="cpg-again" title="بطاقة جديدة بنفس البنود في اللوحة" @click="reorder(o)">طلب مشابه</button></div>
                </div>
              </article>
            </div>
            <div v-if="shareBox" class="cpg-share" @click.self="shareBox = null"><div class="cpg-sbox form2 aligned-form dialog-surface" role="dialog" aria-label="مشاركة النماذج" data-guide-window="share-gallery">
              <header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="image" :size="19"/></span><h2>مشاركة {{ picked.size }} {{ picked.size === 1 ? 'عمل' : 'أعمال' }}</h2><button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="shareBox.busy" @click="endShare"><Icon name="x" :size="18"/></button></header>
              <div class="dialog-message"><label class="cpg-chk"><input type="checkbox" v-model="shareBox.prices">إظهار الأسعار</label>
              <label class="cl-fgroup"><span>صالح لمدة</span><select class="input" v-model.number="shareBox.days"><option :value="7">7 أيام</option><option :value="30">30 يومًا</option><option :value="0">بلا انتهاء</option></select></label>
              <span class="muted cp-small">يرى العميل الصور المختارة وعناوينها فقط، دون أي ملف آخر.</span>
              <div v-if="shareBox.url" class="od-path"><code dir="ltr">{{ shareBox.url }}</code><a class="od-pbtn pri" :href="shareBox.url" target="_blank" rel="noopener">فتح</a></div>
              </div>
              <div class="sh-foot btn-row"><button type="button" class="cl-btn sm" :disabled="shareBox.busy" @click="makeShare(false)">نسخ الرابط</button>
                <button v-if="waLink(d.mobile_no)" type="button" class="cl-btn sm primary" :disabled="shareBox.busy" @click="makeShare(true)">إرسال بواتساب</button>
                <button type="button" class="cl-btn sm" @click="endShare">تم</button></div></div></div>
          </div>
        </section>
        <details v-if="state.boot.role === 'manager' && customerFinance.length" class="cp-card cp-hist customer-finance">
          <summary>الفواتير والدفعات</summary>
          <ul class="customer-finance-list">
            <li v-for="doc in customerFinance" :key="doc.name">
              <div><b>{{ financeDocLabels[doc.doctype] }} <bdi>{{ doc.name }}</bdi></b><small>{{ date(doc.date) }} · {{ money(doc.amount) }}</small></div>
              <div class="btn-row">
                <a v-if="doc.payment_type === 'Receive'" class="cl-btn sm" target="_blank" rel="noopener" :href="'/api/method/frappe.utils.print_format.download_pdf?doctype=Payment%20Entry&name='+encodeURIComponent(doc.name)">وصل PDF</a><button v-if="doc.payment_type === 'Receive'" type="button" class="cl-btn sm" :aria-label="'تعديل ' + doc.name" @click="editCustomerReceipt(doc)">تعديل</button>
                <button type="button" class="cl-btn sm" :aria-label="'تصحيح ' + doc.name" @click="correctCustomerDoc(doc)">تصحيح</button>
              </div>
            </li>
          </ul>
        </details>
        </div>
        <aside class="cp-side">
        <div v-if="showNote" class="cl-note cp-sidenote">
          <Icon name="pin" :size="15"/>
          <template v-if="editNote"><div style="flex:1"><textarea class="input" v-model="note" rows="3" aria-label="الملاحظة الثابتة" placeholder="تظهر في كل بطاقة جديدة لهذا العميل"></textarea>
            <div class="row" style="gap:8px;margin-top:6px"><button type="button" class="cl-btn primary sm" @click="saveExtra({note})">حفظ</button><button type="button" class="cl-btn ghost sm" @click="editNote = false">إلغاء</button></div></div></template>
          <template v-else><span style="flex:1">{{ d.note }}</span><button v-if="d.can_edit" type="button" class="cl-link" @click="startNote">تعديل</button></template>
        </div>

          <div class="c4-info">
            <section class="cp-card cp-sc"><h3>بيانات العميل<button v-if="d.can_edit" type="button" class="cl-link" @click="state.sheet = {type: 'customer', name: d.name}">تعديل</button></h3>
              <div v-for="p in d.contacts" :key="p.name + p.phone" class="cp-kv"><span>{{ p.role || 'شخص' }}</span><b>{{ p.name }}<template v-if="p.phone"> · <a dir="ltr" :href="'tel:' + p.phone">{{ p.phone }}</a></template></b></div>
              <div v-if="d.email_id" class="cp-kv"><span>البريد</span><b dir="ltr">{{ d.email_id }}</b></div>
              <div v-if="[d.address, d.city].some(x => x && x !== '—')" class="cp-kv"><span>العنوان</span><b>{{ [d.address, d.city].filter(x => x && x !== '—').join('، ') }}</b></div>
              <template v-if="d.customer_type === 'Company'"><template v-for="k in [['rc','RC'],['nif','NIF'],['nis','NIS'],['ai','AI']]" :key="k[0]"><div v-if="d.legal[k[0]]" class="cp-kv"><span>{{ k[1] }}</span><b dir="ltr">{{ d.legal[k[0]] }}</b></div></template></template>
              <div v-if="missing.length && d.can_edit" class="c4-miss">يمكنك إضافة بيانات الفوترة عند الحاجة.</div>
            </section>
            <section class="cp-card cp-sc"><h3>السجل<button type="button" class="cl-link" :aria-expanded="logOpen" @click="toggleLog">{{ logOpen ? 'إلغاء' : 'أضف ملاحظة' }}</button></h3>
              <form v-if="logOpen" class="c4-logf" @submit.prevent="logText.trim() && addLog()">
                <input ref="logInput" class="input" v-model="logText" placeholder="أضف ملاحظة…" aria-label="سجّل تواصلًا أو ملاحظة">
                <select class="input" v-model="logKind" aria-label="النوع"><option v-for="k in LOG_KINDS" :key="k[0]" :value="k[0]">{{ k[1] }}</option></select>
                <button v-if="logText.trim()" type="submit" class="cl-btn primary sm">حفظ</button></form>
              <div v-if="!d.log.length" class="muted cp-small">لا شيء مسجّل بعد.</div>
              <ul v-else class="c4-log"><li v-for="l in (logAll ? d.log : d.log.slice(0, 3))" :key="l.name"><div class="cl-logt" v-html="l.content"></div><small>{{ l.by }} · {{ ago(l.creation) }}</small></li></ul>
              <button v-if="d.log.length > 3" type="button" class="cl-link c4-log-more" @click="logAll = !logAll">{{ logAll ? 'عرض أقل' : 'عرض السجل كاملًا' }}</button>
            </section>
            <section v-if="d.orders.length >= 3 && d.top && d.top.length" class="cp-card cp-sc"><h3>الأكثر طلبًا</h3>
              <div v-for="x in d.top.slice(0, 5)" :key="x.what" class="c4-bar"><span class="ellipsis" :title="x.what">{{ x.what }}</span><i :style="{width: Math.max(6, x.n / d.top[0].n * 90) + 'px'}"></i><b>{{ x.n }}</b></div></section>
          </div>
        </aside></div>
      </template>
    </div>
          <section v-else class="c4-ov">
            <div class="cp-card cp-sc c4-ovc"><h3>الديون</h3>
              <button type="button" class="c4-debt" @click="quick('debt')"><b class="bad">{{ money(kpi.debt) }}</b><small v-if="kpi.debtN">على {{ kpi.debtN }} {{ kpi.debtN === 1 ? 'عميل' : 'عملاء' }}<template v-if="biggest"> · أكبرهم {{ biggest.customer_name }} ({{ Math.round(biggest.balance / kpi.debt * 100) }}%)</template></small><small v-else>لا ديون.</small></button>
              <template v-if="kpi.debt > 0.005"><div class="c4-age"><i v-for="a in ageBar" :key="a.k" v-show="a.v > 0" :style="{width: a.w + '%', background: a.c}" :title="a.t"></i></div>
                <div class="c4-leg"><div v-for="a in ageBar" :key="a.k"><span><em :style="{background: a.c}"></em>{{ a.t }}</span><b>{{ num(Math.round(a.v)) }}</b></div></div></template></div>
            <div class="cp-card cp-sc c4-ovc"><h3>الأكثر طلبًا</h3>
              <div v-for="c in topCustomers" :key="c.name" class="c4-bar c4-click" @click="open(c.name)"><span class="ellipsis">{{ c.customer_name }}</span><i :style="{width: (c.orders / (topCustomers[0].orders || 1) * 160) + 'px'}"></i><b>{{ c.orders }}</b></div>
              <div v-if="!topCustomers.length" class="muted cp-small">لا طلبات بعد.</div></div>
            <div class="cp-card cp-sc c4-ovc"><h3>غابوا عنا <span class="muted">أكثر من {{ s.data.away_days }} يومًا</span></h3>
              <div v-if="!kpi.away" class="muted cp-small">لا أحد، كل العملاء طلبوا مؤخرًا.</div>
              <div v-for="c in all.filter(x => x.away).slice(0, 5)" :key="c.name" class="cp-kv c4-click" @click="open(c.name)"><span>{{ c.customer_name }}</span><b>{{ lastWord(c.last_order) }}</b></div></div>
            <div class="cp-card cp-sc c4-ovc"><h3>هذا الشهر</h3><div class="cp-kv"><span>عملاء جدد</span><b>{{ kpi.fresh }}</b></div><div class="cp-kv"><span>كل العملاء</span><b>{{ kpi.total }}</b></div></div>
          </section>
          </div>
        </div>
      </template>
    </div>
    <ImageViewer v-if="viewer" :list="viewer.list" :start="viewer.i" @close="viewer = null"/>
  </div>`,
};

// ------------------------------------------------------------------ customer form (new / edit)
const CustomerSheet2 = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const editing = !!props.opts.name;
    const f = reactive({ name: props.opts.name || null, customer_name: "", customer_type: "", mobile_no: "", email_id: "", address: "", city: "",
      nif: "", rc: "", nis: "", ai: "", contacts: [], credit_limit: "", tags: [], note: "", tva_exempt: 0, doc_lang: "ar" });
    const dialog = ref(null), heading = ref(null);
    const tags = ref([]), loading = ref(editing), loadError = ref(null), tagsError = ref(null);
    const saving = ref(false), error = ref(null), attempted = ref(false);
    const loadTags = async () => {
      tagsError.value = null;
      try { tags.value = (await call("customers2")).customer_tags; } catch (e) { tagsError.value = e.message; }
    };
    const loadCustomer = async () => {
      loading.value = true; loadError.value = null;
      try {
        const d = await call("customer2", { name: f.name });
        Object.assign(f, { image:d.image, customer_name: d.customer_name, customer_type: d.customer_type, mobile_no: d.mobile_no || "", email_id: d.email_id || "",
          address: d.address || "", city: d.city || "", nif: d.legal.nif || "", rc: d.legal.rc || "", nis: d.legal.nis || "", ai: d.legal.ai || "",
          contacts: d.contacts.map((c) => ({ ...c })), credit_limit: d.credit_limit || "", tags: [...d.tags], note: d.note || "", tva_exempt: d.tva_exempt || 0, doc_lang: d.doc_lang || "ar" });
        tags.value = d.customer_tags;
      } catch (e) { loadError.value = e.message; } finally { loading.value = false; }
    };
    onMounted(() => {
      dialog.value.showModal();
      heading.value.focus({ preventScroll: true });
      if (editing) loadCustomer(); else loadTags();
    });
    const company = computed(() => f.customer_type === "Company");
    const errs = computed(() => ({ type: validCustomerType(f.customer_type) ? null : "اختر نوع العميل",
      name: !f.customer_name.trim() ? "اكتب اسم العميل" : null,
      phone: validPhone(f.mobile_no) ? null : "أدخل رقم هاتف صالحًا للتواصل",
      email: f.email_id && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email_id) ? "البريد غير صالح" : null,
      limit: !(moneyValue(f.credit_limit) >= 0) ? "أدخل سقف دين صالحًا" : null }));
    const fieldError = (key) => attempted.value && errs.value[key] ? `c2-${key}-error` : null;
    const toggleTag = (id) => { const i = f.tags.indexOf(id); if (i >= 0) f.tags.splice(i, 1); else f.tags.push(id); };
    const canTag = computed(() => state.boot.role === "manager"), tagMode = ref(false), tagEd = ref(null), tagBusy = ref(false), tagError = ref(null);
    const toggleTagMode = () => { tagMode.value = !tagMode.value; tagEd.value = null; tagError.value = null; };
    const editCTag = (tag) => (tagEd.value = tag ? { ...tag } : { id: null, name: "", color: BOARD_COLORS[(tags.value.length + 1) % BOARD_COLORS.length] });
    const saveCTag = async (drop) => {
      const draft = tagEd.value;
      if (tagBusy.value || !draft || (!drop && !draft.name.trim())) return;
      tagBusy.value = true; tagError.value = null;
      try {
        if (drop && !(await ask(`حذف تصنيف «${draft.name}»؟\nيُزال التصنيف من جميع العملاء.`, { ok: "حذف التصنيف" }))) return;
        const before = new Set(tags.value.map((tag) => tag.id));
        const saved = { ...draft, name: draft.name.trim() };
        let list = tags.value.filter((tag) => tag.id !== draft.id || !drop);
        if (!drop) list = draft.id ? list.map((tag) => tag.id === draft.id ? saved : tag) : [...list, saved];
        tags.value = await call("save_customer_tags", { tags: JSON.stringify(list) }, true);
        if (drop) f.tags = f.tags.filter((id) => id !== draft.id);
        else if (!draft.id) { const added = tags.value.find((tag) => !before.has(tag.id)); if (added) f.tags.push(added.id); }
        tagEd.value = null; state.rev++;
      } catch (e) { tagError.value = e.message; } finally { tagBusy.value = false; }
    };
    const close = () => {
      if (saving.value || tagBusy.value) return;
      dialog.value.close();
      state.sheet = null;
    };
    async function save() {
      if (saving.value || tagBusy.value || loading.value || loadError.value) return;
      attempted.value = true; error.value = null;
      const first = Object.keys(errs.value).find((key) => errs.value[key]);
      if (first) {
        await nextTick();
        const field = dialog.value?.querySelector(`#c2-${first}`);
        const details = field?.closest("details");
        if (details) details.open = true;
        field?.focus();
        return;
      }
      saving.value = true;
      try {
        const name = await call("save_customer2", { data: JSON.stringify({ ...f, credit_limit: moneyValue(f.credit_limit),
          contact_person: f.contacts[0]?.name || "" }) }, true);
        toast(editing ? "حُفظ العميل" : "أُضيف العميل");
        dialog.value?.close(); state.sheet = null; state.rev++;
        if (!editing) go("/customers?c=" + encodeURIComponent(name));
      } catch (e) { error.value = e.message; } finally { saving.value = false; }
    }
    return { state, f, editing, dialog, heading, tags, loading, loadError, loadCustomer, tagsError, loadTags, saving, error, company, errs, fieldError,
      toggleTag, close, save, canTag, tagMode, toggleTagMode, tagEd, tagBusy, tagError, editCTag, saveCTag, BOARD_COLORS };
  },
  template: `
  <dialog ref="dialog" class="form2 customer-editor dialog-surface" aria-labelledby="c2-heading" @cancel.prevent="close" @click.self="close">
    <form class="customer-editor-form" novalidate @submit.prevent="save">
      <header class="sh-head">
        <span class="customer-editor-icon" aria-hidden="true"><Icon name="users" :size="20"/></span>
        <h2 ref="heading" id="c2-heading" tabindex="-1">{{ editing ? 'تعديل العميل' : 'عميل جديد' }}</h2>
        <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="saving || tagBusy" @click="close"><Icon name="x" :size="18"/></button>
      </header>
      <div class="customer-editor-body">
        <div v-if="loading" class="customer-editor-status" role="status">جارٍ تحميل بيانات العميل…</div>
        <div v-else-if="loadError" class="customer-editor-status">
          <div class="alert error" role="alert">{{ loadError }}</div><button type="button" class="cl-btn" @click="loadCustomer">إعادة المحاولة</button>
        </div>
        <template v-else>
          <div v-if="error" class="alert error" role="alert"><Icon name="alert" :size="16"/>{{ error }}</div>
          <section class="customer-editor-core" aria-labelledby="c2-core">
            <h3 id="c2-core">بيانات العميل</h3>
            <PartyPhoto :form="f"/><div class="customer-editor-fields identity-fields">
              <div class="customer-editor-field"><label for="c2-type">نوع العميل <span class="required-indicator" aria-hidden="true">*</span></label>
                <div role="group" aria-label="نوع العميل" class="ns-party-type">
                  <button id="c2-type" type="button" :aria-pressed="f.customer_type==='Individual'" @click="f.customer_type='Individual'">فرد</button>
                  <button type="button" :aria-pressed="f.customer_type==='Company'" @click="f.customer_type='Company'">مؤسسة</button></div>
                <span v-if="fieldError('type')" id="c2-type-error" class="error-text">{{ errs.type }}</span></div>
              <div class="customer-editor-field"><label for="c2-name">{{ company ? 'اسم المؤسسة' : 'الاسم' }} <span class="required-indicator" aria-hidden="true">*</span></label>
                <input id="c2-name" class="input" v-model="f.customer_name" :autocomplete="company ? 'organization' : 'name'" required :aria-invalid="!!fieldError('name')" :aria-describedby="fieldError('name')">
                <span v-if="fieldError('name')" id="c2-name-error" class="error-text">{{ errs.name }}</span></div>
              <div class="customer-editor-field"><label for="c2-phone">الهاتف <span class="required-indicator" aria-hidden="true">*</span></label>
                <input id="c2-phone" class="input" v-model="f.mobile_no" type="tel" autocomplete="tel" dir="ltr" required :aria-invalid="!!fieldError('phone')" :aria-describedby="fieldError('phone')">
                <span v-if="fieldError('phone')" id="c2-phone-error" class="error-text">{{ errs.phone }}</span></div>
            </div>
          </section>
          <div class="customer-editor-details" aria-label="تفاصيل العميل">
            <details>
              <summary><Icon name="phone" :size="16"/><span>التواصل والعنوان</span><Icon name="down" :size="15" class="customer-caret"/></summary>
              <div class="customer-editor-detail">
                <div class="customer-editor-fields">
                  <div class="customer-editor-field"><label for="c2-email">البريد الإلكتروني</label><input id="c2-email" class="input" v-model="f.email_id" type="email" autocomplete="email" dir="ltr" :aria-invalid="!!fieldError('email')" :aria-describedby="fieldError('email')">
                    <span v-if="fieldError('email')" id="c2-email-error" class="error-text">{{ errs.email }}</span></div>
                  <label class="customer-editor-field"><span>المدينة</span><input class="input" v-model="f.city" autocomplete="address-level2"></label>
                  <label class="customer-editor-field customer-editor-wide"><span>العنوان</span><input class="input" v-model="f.address" autocomplete="street-address"></label>
                </div>
                <div class="customer-editor-people">
                  <div class="customer-editor-subhead"><h4>جهات الاتصال</h4><button type="button" class="cl-btn sm" @click="f.contacts.push({name: '', role: '', phone: ''})"><Icon name="plus" :size="14"/>إضافة شخص</button></div>
                  <div v-for="(person, i) in f.contacts" :key="i" class="customer-editor-person">
                    <input class="input" v-model="person.name" placeholder="الاسم" :aria-label="'اسم الشخص ' + (i + 1)">
                    <input class="input" v-model="person.role" placeholder="الدور" :aria-label="'دور الشخص ' + (i + 1)">
                    <input class="input" v-model="person.phone" placeholder="الهاتف" type="tel" dir="ltr" :aria-label="'هاتف الشخص ' + (i + 1)">
                    <button type="button" class="cl-btn icon ghost sm danger" :aria-label="'حذف ' + (person.name || 'الشخص')" @click="f.contacts.splice(i, 1)"><Icon name="trash" :size="15"/></button>
                  </div>
                </div>
              </div>
            </details>
            <details v-if="company">
              <summary><Icon name="file" :size="16"/><span>البيانات القانونية</span><Icon name="down" :size="15" class="customer-caret"/></summary>
              <div class="customer-editor-detail customer-editor-fields">
                <label class="customer-editor-field"><span>السجل التجاري RC</span><input class="input" v-model="f.rc" dir="ltr"></label>
                <label class="customer-editor-field"><span>الرقم الجبائي NIF</span><input class="input" v-model="f.nif" dir="ltr"></label>
                <label class="customer-editor-field"><span>NIS</span><input class="input" v-model="f.nis" dir="ltr"></label>
                <label class="customer-editor-field"><span>المادة AI</span><input class="input" v-model="f.ai" dir="ltr"></label>
              </div>
            </details>
            <details>
              <summary><Icon name="tag" :size="16"/><span>التصنيف وإعدادات الحساب</span><Icon name="down" :size="15" class="customer-caret"/></summary>
              <div class="customer-editor-detail">
                <div v-if="canTag || tags.length || tagsError" class="customer-editor-field">
                  <div class="customer-editor-subhead"><h4>التصنيفات</h4><button v-if="canTag && !tagsError" type="button" class="cl-btn sm" aria-controls="c2-tag-management" :aria-expanded="tagMode" :disabled="tagBusy" @click="toggleTagMode">{{ tagMode ? 'إنهاء الإدارة' : 'إدارة التصنيفات' }}</button></div>
                  <div v-if="tagsError" class="customer-editor-status"><div class="alert error" role="alert">{{ tagsError }}</div><button type="button" class="cl-btn sm" @click="loadTags">إعادة تحميل التصنيفات</button></div>
                  <div v-else-if="tags.length" class="customer-editor-tags" role="group" aria-label="تصنيفات العميل">
                    <button v-for="tag in tags" :key="tag.id" type="button" class="cl-btn sm customer-tag" :aria-pressed="f.tags.includes(tag.id)" @click="toggleTag(tag.id)"><i :style="{backgroundColor: tag.color}" aria-hidden="true"></i>{{ tag.name }}</button>
                  </div>
                  <div v-if="tagMode" id="c2-tag-management" class="customer-editor-tag-management">
                    <div v-if="tagError" class="alert error" role="alert">{{ tagError }}</div>
                    <div v-for="tag in tags" :key="tag.id" class="customer-editor-subhead"><span>{{ tag.name }}</span><button type="button" class="cl-btn sm" :aria-label="'تعديل تصنيف ' + tag.name" :disabled="tagBusy" @click="editCTag(tag)">تعديل</button></div>
                    <button type="button" class="cl-btn sm" :disabled="tagBusy" @click="editCTag(null)"><Icon name="plus" :size="14"/>تصنيف جديد</button>
                    <div v-if="tagEd" class="customer-editor-detail customer-editor-tag-editor">
                      <label class="customer-editor-field"><span>اسم التصنيف</span><input class="input" v-model="tagEd.name" maxlength="40" @keydown.enter.prevent="saveCTag(false)"></label>
                      <div class="lp-sw" role="group" aria-label="لون التصنيف"><button v-for="color in BOARD_COLORS" :key="color" type="button" :aria-pressed="tagEd.color === color" :aria-label="color" :style="{background: color}" @click="tagEd.color = color"></button></div>
                      <div class="btn-row"><button type="button" class="cl-btn sm primary" :disabled="tagBusy || !tagEd.name.trim()" @click="saveCTag(false)">حفظ التصنيف</button><button type="button" class="cl-btn sm" :disabled="tagBusy" @click="tagEd = null">تراجع</button><button v-if="tagEd.id" type="button" class="cl-btn sm danger" :disabled="tagBusy" @click="saveCTag(true)">حذف التصنيف</button></div>
                    </div>
                  </div>
                </div>
                <div class="customer-editor-field customer-editor-credit"><label for="c2-limit">سقف الدين</label>
                  <div class="pay-amount pay-amount-new"><input id="c2-limit" data-amount inputmode="text" class="input num" v-model="f.credit_limit" placeholder="بلا سقف" :aria-invalid="!!fieldError('limit')" :aria-describedby="fieldError('limit')"><span class="pay-currency" aria-hidden="true">دج</span></div>
                  <span v-if="fieldError('limit')" id="c2-limit-error" class="error-text">{{ errs.limit }}</span></div>
                <label class="customer-editor-field"><span>ملاحظة ثابتة</span><textarea class="input" v-model="f.note" rows="2"></textarea></label>
              </div>
            </details>
            <details>
              <summary><Icon name="invoice" :size="16"/><span>لغة المستندات وإعدادات الفوترة</span><Icon name="down" :size="15" class="customer-caret"/></summary>
              <div class="customer-editor-detail customer-editor-fields billing-fields">
                <label class="customer-editor-field"><span>لغة طباعة المستندات</span><select class="input" v-model="f.doc_lang"><option value="ar">العربية</option><option value="fr" lang="fr">Français</option></select></label>
                <label v-if="+state.boot.tva_rate>0" class="customer-editor-check"><input type="checkbox" v-model="f.tva_exempt" :true-value="1" :false-value="0">إعفاء هذا العميل من TVA على الطلبات الجديدة عند وجود إعفاء موثّق</label>
              </div>
            </details>
          </div>
        </template>
      </div>
      <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="loading || !!loadError || saving || tagBusy">{{ saving ? 'جارٍ الحفظ…' : 'حفظ العميل' }}</button><button type="button" class="cl-btn" :disabled="saving || tagBusy" @click="close">إلغاء</button></footer>
    </form>
  </dialog>`,
};

const BoxPage = {
  components: { Icon },
  setup() {
    const { s, load } = useLoad(() => call("my_box"));
    onMounted(load); watch(() => state.rev, load);
    const ho = ref(null);
    const open = () => (ho.value = { counted: "", reason: "", busy: false, err: null });
    const close = () => { if (!ho.value?.busy) ho.value = null; };
    const counted = computed(() => {
      const value = readAmount(ho.value?.counted);
      return value !== null && value >= 0 ? cents(value) : null;
    });
    const diff = computed(() => s.data && counted.value !== null ? cents(counted.value - s.data.balance) : null);
    const send = async () => {
      const h = ho.value;
      if (!h || h.busy || counted.value === null || s.data?.pending) return;
      h.busy = true; h.err = null;
      try {
        await call("hand_over", { counted: counted.value, reason: h.reason }, true);
        toast("أُرسل التسليم إلى المدير");
        await load();
        ho.value = null;
      } catch (e) { h.err = e.message; }
      finally { h.busy = false; }
    };
    const when = (at) => ago(String(at).replace(" ", "T"));
    return { s, ho, open, close, counted, diff, send, when, money, date, keepDialogFocus };
  },
  template: `
  <div class="page bx bx2 workspace-page">
    <div class="stk-head ph2"><div class="ph-title"><h1>صندوقي</h1><span v-if="s.data" class="ph-meta">{{ s.data.name }} · {{ s.data.since ? 'منذ آخر تسليم ' + when(s.data.since) : 'لم تسلّم بعد' }}</span></div><span class="spacer"></span>
      <button v-if="s.data" type="button" class="cl-btn primary" data-g="box-handover" data-guide-open="box-handover" :disabled="!!s.data.pending || !(s.data.balance > 0)" @click="open">سلّمت الصندوق</button></div>
    <div v-if="s.error" class="alert error" style="margin:16px 24px">{{ s.error }}</div>
    <div v-else-if="s.data" class="bx2-body">
      <div v-if="s.data.pending" class="alert warn">سلّمت {{ money(s.data.pending.counted) }} {{ when(s.data.pending.at) }} — بانتظار تأكيد المدير.</div>
      <div class="bx2-kpis">
        <div class="bx2-k main" data-g="box-now"><span>في يدي الآن (نقدًا)</span><b class="money">{{ money(s.data.balance) }}</b></div>
        <div class="bx2-k"><span>تحصيلات منذ آخر تسليم</span><b>{{ s.data.collections.length }}</b></div>
        <div class="bx2-k"><span>آخر تسليم</span><b class="sm">{{ s.data.since ? when(s.data.since) : '—' }}</b></div></div>
      <section class="bx2-list"><div class="bx2-h">التحصيلات النقدية</div>
        <table v-if="s.data.collections.length" class="f2-tbl"><thead><tr><th>العميل</th><th>التاريخ</th><th class="n">المبلغ</th></tr></thead><tbody>
          <tr v-for="c in s.data.collections" :key="c.name"><td>{{ c.party_name }}</td><td class="num">{{ date(c.posting_date) }}</td><td class="n money">{{ money(c.paid_amount) }}</td></tr></tbody></table>
        <p v-else class="bx2-empty">لا تحصيلات نقدية منذ آخر تسليم. ما تقبضه نقدًا من العملاء يظهر هنا، ثم تسلّمه للمدير.</p></section>
    </div>
    <div v-if="ho" class="overlay" @click.self="close" @keydown.esc.stop="close" @keydown.tab="keepDialogFocus" role="dialog" aria-modal="true" aria-labelledby="bx-title">
      <form class="sheet form2 aligned-form dialog-surface" @submit.prevent="send">
        <header class="sh-head"><span class="pay-icon"><Icon name="wallet" :size="19"/></span>
          <div><h2 id="bx-title">تسليم الصندوق</h2><span class="muted">إلى المدير</span></div>
          <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="ho.busy" @click="close"><Icon name="x" :size="18"/></button>
        </header>
        <div class="f2-body solo" :inert="ho.busy"><div class="f2-main">
          <div v-if="ho.err" class="alert error" role="alert">{{ ho.err }}</div>
          <div class="field f2-amt"><label class="req" for="bx-c">المبلغ المعدود</label>
            <div class="pay-amount pay-amount-new">
              <input id="bx-c" class="input num" data-amount inputmode="text" autocomplete="off" placeholder="0" v-model="ho.counted" required
                :aria-invalid="!!ho.counted.trim() && counted === null" :aria-describedby="ho.counted.trim() && counted === null ? 'bx-count-error' : null">
              <span class="pay-currency" aria-hidden="true">دج</span>
            </div>
            <span v-if="ho.counted.trim() && counted === null" id="bx-count-error" class="error-text">المبلغ المعدود غير صحيح.</span>
          </div>
          <div v-if="diff" class="field"><label for="bx-r">سبب الفرق</label><textarea id="bx-r" class="input" rows="2" v-model="ho.reason" maxlength="200" placeholder="سبب الفرق إن وُجد"></textarea></div>
          <div class="field pay-account"><span class="label" id="bx-summary">ملخّص الحساب</span>
            <dl class="pay-summary" aria-labelledby="bx-summary">
              <div><dt>الرصيد المسجّل</dt><dd>{{ money(s.data?.balance) }}</dd></div>
              <div><dt>المبلغ للتسليم</dt><dd>{{ money(counted) }}</dd></div>
              <div><dt>التحصيلات</dt><dd>{{ s.data?.collections.length ?? '—' }}</dd></div>
              <div><dt>الفرق</dt><dd aria-live="polite" :class="{ok: diff === 0, bad: !!diff}">{{ diff === null ? '—' : diff === 0 ? 'مطابق' : (diff < 0 ? 'عجز ' : 'زيادة ') + money(Math.abs(diff)) }}</dd></div>
            </dl>
          </div>
        </div></div>
        <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="ho.busy || counted === null || !!s.data?.pending">إرسال للمدير</button><button type="button" class="cl-btn" :disabled="ho.busy" @click="close">إلغاء</button></footer>
      </form>
    </div>
  </div>`,
};
const SimpleMoney = {
  components: { Icon, BeforeAfterTable },
  setup() {
    const offset = ref(0);
    const { s, load } = useLoad(() => call("money3", { offset: offset.value }));
    const pending = ref([]);
    const loadHandovers = async () => {
      if (state.boot.role !== "manager") return;
      try { pending.value = (await call("boxes")).pending; } catch { /* keep the current list on a refresh failure */ }
    };
    onMounted(() => { load(); loadHandovers(); });
    watch([() => state.rev, offset], load);

    const d = computed(() => s.data);
    const monthFmt = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { month: "long", year: "numeric" });
    const month = computed(() => d.value ? monthFmt.format(parseDate(d.value.month)) : "");
    const kind = ref("all"), q = ref(""), fundSel = ref(null), debtTab = ref("customers");
    const mainKinds = [["all", "المسجّلة"], ["in", "دخل"], ["out", "مصاريف"], ["transfer", "تحويلات"]];
    const moreKinds = [["owner", "سحب شخصي / إيداع"], ["handover", "تسليم صناديق"]];
    const cancelledCount = computed(() => (d.value?.moves || []).filter((m) => m.cancelled && (!fundSel.value || m.account === fundSel.value)).length);
    const otherKind = computed(() => moreKinds.some(([key]) => key === kind.value) ? kind.value : "");
    const kindLabels = { cancelled: "ملغاة", in: "دخل", out: "مصروف", transfer: "تحويل", owner: "المالك", handover: "تسليم صندوق" };
    const funds = computed(() => d.value?.funds || []);
    const fundLabel = (key) => funds.value.find((f) => f.name === key)?.label || "";
    const fundNote = (f) => f.type === "Cash"
      ? (f.last_closing ? "آخر إغلاق " + ago(f.last_closing.at.replace(" ", "T")) : "نقدًا · لم يُغلق بعد")
      : f.cheques ? f.cheques + " صك لم يُحصَّل" : "حساب بنكي";
    watch(offset, () => (fundSel.value = null));

    const moves = computed(() => {
      const search = q.value.trim().toLowerCase();
      return (d.value?.moves || []).filter((m) =>
        (m.cancelled ? kind.value === "cancelled" : kind.value === "all" || m.kind === kind.value)
        && (!fundSel.value || m.account === fundSel.value)
        && (!search || [m.title, m.category, m.order_title, m.by, m.ref, m.fund, m.voucher_no].some((part) => String(part || "").toLowerCase().includes(search))));
    });
    const days = computed(() => {
      const groups = new Map();
      for (const m of moves.value) {
        const key = String(m.posting_date);
        if (!groups.has(key)) groups.set(key, { key, items: [], total: 0 });
        const group = groups.get(key);
        group.items.push(m);
        if (!m.cancelled && m.kind !== "transfer" && m.kind !== "handover") group.total += m.amount;
      }
      return [...groups.values()];
    });
    const dayFmt = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { weekday: "long", day: "numeric", month: "long" });
    const dayLabel = (iso) => {
      const n = daysFromToday(iso);
      return (n === 0 ? "اليوم · " : n === -1 ? "أمس · " : "") + dayFmt.format(parseDate(iso));
    };
    const signed = (value) => (cents(value) < 0 ? "−" : cents(value) > 0 ? "+" : "") + money(Math.abs(value));
    const moveAmount = (m) => m.handover ? money(m.handover.received) : m.kind === "transfer" ? money(m.moved || Math.abs(m.amount)) : signed(m.amount);
    const dateTime = (at) => ago(String(at).replace(" ", "T"));
    const exportMoves = () => {
      const rows = [["التاريخ", "البيان", "النوع", "الصندوق", "المبلغ", "سجّلها", "الحالة"], ...moves.value.map((m) => [m.posting_date, m.title, m.category, m.fund, m.amount.toFixed(2), m.by, m.cancelled ? "ملغاة" : "مُسجّلة"])];
      const csv = "\ufeff" + rows.map((r) => r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(",")).join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.download = "حركات المال " + month.value + ".csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 0);
    };
    const totalOf = (rows) => (rows || []).reduce((sum, row) => sum + row.amount, 0);
    const owed = computed(() => totalOf(d.value?.debtors));
    const owe = computed(() => totalOf(d.value?.payables));
    const chequeTotal = computed(() => totalOf(d.value?.cheques));
    const catTotal = computed(() => totalOf(d.value?.categories));
    const catShare = (category) => catTotal.value > 0 ? Math.round(category.amount / catTotal.value * 100) : 0;
    const incomeChange = computed(() => {
      if (!(d.value?.prev_income > 0.005)) return "";
      const current = parseDate(d.value.month);
      const previous = new Intl.DateTimeFormat("ar-DZ", { month: "long" }).format(new Date(current.getFullYear(), current.getMonth() - 1, 1));
      const pct = Math.round((d.value.income / d.value.prev_income - 1) * 100);
      return pct === 0 ? "مثل " + previous : (pct > 0 ? "أكثر" : "أقل") + " بـ " + Math.abs(pct) + "% من " + previous;
    });
    const pay = (c) => (state.sheet = { type: "payment", customer: c ? { name: c.customer, customer_name: c.customer_name } : null });
    const paySupplier = (p) => (state.sheet = { type: "spay", invoice: p.name, outstanding: p.amount, supplier_name: p.supplier_name, ref: p.what });
    const remind = (c) => {
      const link = waLink(c.mobile_no);
      if (!link) return;
      const text = `السلام عليكم ${c.customer_name}،\nنذكّركم بأن المبلغ المتبقي هو ${money(c.amount)}.\nشكرًا لثقتكم — ${state.boot.company_label || ""}`;
      window.open(link + "?text=" + encodeURIComponent(text), "_blank", "noopener");
    };

    const actionsOpen = ref(false), actionTrigger = ref(null), dialog = ref(null);
    const panel = ref(null), busy = ref(false), problem = ref("");
    const closeActions = () => (actionsOpen.value = false);
    const keyPage = (e) => {
      if (e.key === "Escape" && actionsOpen.value) {
        closeActions();
        actionTrigger.value?.focus();
      }
    };
    onMounted(() => { document.addEventListener("click", closeActions); document.addEventListener("keydown", keyPage); });
    onBeforeUnmount(() => { document.removeEventListener("click", closeActions); document.removeEventListener("keydown", keyPage); });
    const openPanel = async (next) => {
      closeActions();
      problem.value = "";
      panel.value = next;
      await nextTick();
      if (dialog.value && !dialog.value.open) dialog.value.showModal();
      dialog.value?.querySelector(next.type === "cancel" ? "#mn-cancel-reason" : ".f2-x")?.focus();
    };
    const closePanel = () => {
      if (busy.value) return;
      const returnToMenu = panel.value?.type === "movement";
      dialog.value?.close();
      panel.value = null;
      if (returnToMenu) actionTrigger.value?.focus();
    };
    const perform = async (method, args, success) => {
      if (busy.value) return;
      busy.value = true;
      problem.value = "";
      try {
        const result = await call(method, args, true);
        toast(typeof success === "function" ? success(result) : success);
        busy.value = false;
        closePanel();
        if (method === "confirm_handover" || method === "reject_handover") await loadHandovers();
        await load();
      } catch (e) { problem.value = e.message; }
      finally { busy.value = false; }
    };

    const movements = [
      { value: "transfer", title: "تحويل بين الصناديق", label: "تحويل", icon: "swap", action: "تحويل" },
      { value: "withdraw", title: "سحب شخصي", label: "سحب شخصي", icon: "down", action: "تسجيل السحب" },
      { value: "deposit", title: "إيداع من المالك", label: "إيداع", icon: "up", action: "تسجيل الإيداع" },
    ];
    const panelTitles = { closing: "إغلاق الصندوق", detail: "تفاصيل الحركة", cancel: "إلغاء الدفعة", cheque: "تحصيل الصك", handover: "مراجعة تسليم الصندوق", reject: "رفض التسليم" };
    const selectedMovement = computed(() => movements.find((movement) => movement.value === panel.value?.kind));
    const panelTitle = computed(() => panel.value?.type === "movement" ? selectedMovement.value?.title : panelTitles[panel.value?.type]);
    const openMovement = (kind) => {
      const selected = fundSel.value || "";
      openPanel({ type: "movement", kind, from: kind === "deposit" ? "" : selected, to: kind === "deposit" ? selected : "", amount: "", note: "" });
    };
    const chooseMovementKind = (kind) => {
      if (panel.value.kind === kind) return;
      panel.value.kind = kind;
      problem.value = "";
    };
    const movementFrom = computed(() => funds.value.find((fund) => fund.name === panel.value?.from));
    const movementTo = computed(() => funds.value.find((fund) => fund.name === panel.value?.to));
    const sameMovementAccount = computed(() => !!movementFrom.value && movementFrom.value === movementTo.value);
    const movementAmount = computed(() => {
      const value = readAmount(panel.value?.amount);
      return value >= 0.005 ? cents(value) : null;
    });
    const validMovement = computed(() => {
      if (panel.value?.type !== "movement" || movementAmount.value === null) return false;
      if (panel.value.kind === "transfer") return !!movementFrom.value && !!movementTo.value && !sameMovementAccount.value;
      return panel.value.kind === "withdraw" ? !!movementFrom.value : !!movementTo.value;
    });
    const saveMovement = () => {
      if (!validMovement.value) return;
      const t = panel.value, amount = movementAmount.value;
      if (t.kind === "transfer") return perform("transfer_funds", { from_account: t.from, to_account: t.to, amount, note: t.note }, "تم التحويل");
      return perform("owner_move", { kind: t.kind, account: t.kind === "withdraw" ? t.from : t.to, amount, note: t.note }, t.kind === "withdraw" ? "سُجّل السحب الشخصي" : "سُجّل الإيداع");
    };

    const cashFunds = computed(() => funds.value.filter((f) => f.type === "Cash"));
    const openClose = () => {
      if (!cashFunds.value.length) return;
      const account = cashFunds.value.find((f) => f.name === fundSel.value);
      openPanel({ type: "closing", account: account?.name || "", counted: "", note: "" });
    };
    const expected = computed(() => cashFunds.value.find((f) => f.name === panel.value?.account)?.balance ?? null);
    const countedAmount = computed(() => {
      const value = readAmount(panel.value?.counted);
      return value !== null && value >= 0 ? cents(value) : null;
    });
    const validCount = computed(() => expected.value !== null && countedAmount.value !== null);
    const difference = computed(() => validCount.value ? cents(countedAmount.value - expected.value) : null);
    const diffText = (value) => value == null ? "—" : cents(value) === 0 ? "مطابق" : (value < 0 ? "عجز " : "زيادة ") + money(Math.abs(value));
    const saveClosing = () => {
      if (!validCount.value) return;
      const { account, note } = panel.value;
      return perform("close_cash", { account, counted: countedAmount.value, note }, (result) => "أُغلق الصندوق · " + diffText(result.diff));
    };

    const showMove = (item) => openPanel({ type: "detail", item });
    const correctExpense = async (item) => {
      const corrected = await correctionReview("expense", item.voucher_no, { subject: item.title });
      if (corrected && panel.value?.type === "detail") closePanel();
    };
    const canCancel = (m) => state.boot.role === "manager" && !m.cancelled && m.voucher_type === "Payment Entry";
    const canEditPayment = (m) => canCancel(m) && m.customer_receipt;
    const editPayment = (m) => {
      if (!canEditPayment(m)) return;
      if (panel.value) closePanel();
      state.sheet = { type: "payment", edit: m.voucher_no };
    };
    // the cancel form shows what will change (balances before → after) before anything is done
    const openCancelPayment = async (item) => {
      const fromDetail = panel.value?.type === "detail";
      const cancellation = reactive({ type: "cancel", item, reason: "", effect: null, fromDetail });
      await openPanel(cancellation);
      let effect;
      try { effect = await call("payment_cancel_effect", { name: item.voucher_no }); }
      catch (e) { effect = { error: e.message }; }
      if (panel.value === cancellation) cancellation.effect = effect;
    };
    const backFromCancellation = () => panel.value.fromDetail ? showMove(panel.value.item) : closePanel();
    const cancelEffectRows = computed(() => (panel.value?.effect?.rows || []).map((row) => {
      const valueText = (value) => row.doc ? (value > 0.005 ? "باقٍ " + money(value) : "مدفوعة") : money(value);
      return { label: row.label, before: valueText(row.before), after: valueText(row.after) };
    }));
    const canConfirmCancellation = computed(() => {
      const cancellation = panel.value;
      return cancellation?.type === "cancel" && !busy.value && !!cancellation.effect && !cancellation.effect.blocked
        && canCancel(cancellation.item) && !!cancellation.reason.trim();
    });
    const cancelPayment = () => {
      if (!canConfirmCancellation.value) return;
      const { item, reason } = panel.value;
      return perform("cancel_payment", { name: item.voucher_no, reason: reason.trim() }, "أُلغيت الدفعة");
    };
    const handover = (item) => openPanel({ type: "handover", item });
    const acceptHandover = () => {
      const h = panel.value.item;
      return perform("confirm_handover", { id: h.id }, `استلمت ${money(h.counted)} من ${h.name}`);
    };
    const rejectHandover = () => perform("reject_handover", { id: panel.value.item.id }, "رُفض التسليم");
    const markCheque = () => perform("clear_cheque", { name: panel.value.item.name }, "سُجّل تحصيل الصك");

    return { s, load, d, offset, month, kind, q, fundSel, debtTab, mainKinds, moreKinds, otherKind, kindLabels, funds, fundLabel, fundNote,
      days, dayLabel, signed, moveAmount, dateTime, exportMoves, moves, cancelledCount, owed, owe, chequeTotal, catTotal, catShare, incomeChange,
      pay, paySupplier, remind, actionsOpen, actionTrigger, closeActions, dialog, panel, busy, problem, openPanel, closePanel,
      movements, selectedMovement, panelTitle, openMovement, chooseMovementKind, movementFrom, movementTo, movementAmount, sameMovementAccount,
      validMovement, saveMovement, cashFunds, openClose, expected, countedAmount, validCount, difference, diffText, saveClosing,
      showMove, correctExpense, canCancel, canEditPayment, editPayment, openCancelPayment, backFromCancellation, cancelEffectRows, canConfirmCancellation, cancelPayment,
      pending, handover, acceptHandover, rejectHandover, markCheque, waLink, money, date, dueWord, daysFromToday, state, t, go };
  },
  template: `
  <div class="money-page">
    <header class="r3-ph money-head">
      <div class="ph-title" data-guide-launcher><h1>المال</h1><span class="ph-meta">الصناديق والحركات</span></div>
      <div class="mn-month" role="group" aria-label="الشهر">
        <button type="button" aria-label="الشهر السابق" :disabled="s.loading" @click="offset++"><Icon name="back" :size="16"/></button>
        <button type="button" class="mn-month-l" aria-label="العودة إلى الشهر الحالي" :disabled="s.loading" @click="offset = 0">{{ month || 'الشهر الحالي' }}</button>
        <button type="button" aria-label="الشهر التالي" :disabled="s.loading || offset === 0" @click="offset--"><Icon name="chev" :size="16"/></button>
      </div>
      <div class="btn-row money-actions" role="group" aria-label="إجراءات المال">
        <button v-if="state.boot.can.payment" type="button" class="cl-btn primary" data-g="money-in" data-guide-open="payment" @click="pay()">تسجيل دخل</button>
        <button v-if="state.boot.can.expense" type="button" class="cl-btn" data-guide-open="expense" @click="state.sheet = {type: 'expense'}">مصروف</button>
        <div v-if="d && !s.error && funds.length && state.boot.can.expense" class="cl-pop-host">
          <button ref="actionTrigger" type="button" class="cl-btn" data-g="money-move" :aria-expanded="actionsOpen" aria-controls="mn-actions" @click.stop="actionsOpen = !actionsOpen">حركة أخرى <Icon name="down" :size="14"/></button>
          <div v-show="actionsOpen" id="mn-actions" class="tm-pop money-menu" data-guide-window="money-menu" @click.stop>
            <button v-for="movement in movements" :key="movement.value" type="button" class="tm-pop-row" :disabled="movement.value === 'transfer' && funds.length < 2" @click="openMovement(movement.value)">{{ movement.title }}</button>
          </div>
        </div>
      </div>
    </header>

    <div v-if="s.loading && !d" class="money-body" role="status"><p class="money-empty">جارٍ التحميل…</p></div>
    <div v-else-if="s.error" class="money-body"><div class="alert error" role="alert">{{ s.error }}</div><div><button type="button" class="cl-btn" @click="load">إعادة المحاولة</button></div></div>
    <div v-else-if="d" class="money-body" :aria-busy="s.loading">
      <section class="money-card" aria-labelledby="mn-funds-title">
        <div class="money-card-head">
          <h2 id="mn-funds-title">أرصدة الصناديق اليوم</h2>
          <button v-if="cashFunds.length" type="button" class="cl-btn sm" data-g="money-close" @click="openClose">إغلاق الصندوق</button>
        </div>
        <div class="money-fund-grid" :class="{'few-funds': funds.length <= 2}" role="group" aria-label="الصندوق المعروض">
          <button type="button" class="money-stat" data-g="money-funds" :aria-pressed="!fundSel" @click="fundSel = null">
            <span>كل الصناديق</span><b>{{ money(d.cash_balance) }}</b><small>{{ funds.length }} {{ funds.length === 1 ? 'صندوق' : 'صناديق' }}</small>
          </button>
          <button v-for="f in funds" :key="f.name" type="button" class="money-stat" :aria-pressed="fundSel === f.name" @click="fundSel = fundSel === f.name ? null : f.name">
            <span>{{ f.label }}</span><b>{{ money(f.balance) }}</b><small :class="{warn: f.cheques}">{{ fundNote(f) }}</small>
          </button>
        </div>
      </section>
      <section class="money-card" aria-labelledby="mn-summary-title">
        <div class="money-card-head"><h2 id="mn-summary-title">ملخص الشهر</h2><small>{{ month }}</small></div>
        <div class="money-summary">
          <div class="money-stat"><span>دخل الصناديق</span><b class="ok">{{ money(d.income) }}</b><small v-if="incomeChange">{{ incomeChange }}</small></div>
          <div class="money-stat"><span>خرج من الصناديق</span><b class="bad">{{ money(d.expenses) }}</b><small>مصاريف الحسابات {{ money(catTotal) }}<template v-if="catTotal > 0"> · تشمل المواد المصروفة</template></small></div>
          <div class="money-stat"><span>الصافي في الصناديق</span><b :class="{bad: d.profit < 0}">{{ money(d.profit) }}</b><small v-if="d.owner_out || d.owner_in"><template v-if="d.owner_out">سحب المالك {{ money(d.owner_out) }}</template><template v-if="d.owner_out && d.owner_in"> · </template><template v-if="d.owner_in">إيداع المالك {{ money(d.owner_in) }}</template></small></div>
        </div>
      </section>
      <section v-if="pending.length" class="money-card" aria-labelledby="mn-handover-title">
        <div class="money-card-head"><h2 id="mn-handover-title">تسليمات بانتظار التأكيد</h2><small>{{ pending.length }}</small></div>
        <div v-for="h in pending" :key="h.id" class="money-line">
          <div><b>{{ h.name }}</b><small>{{ dateTime(h.at) }} · {{ h.count }} تحصيل</small></div>
          <b class="money-value">{{ money(h.counted) }}</b>
          <button type="button" class="cl-btn sm" :aria-label="'مراجعة تسليم ' + h.name" @click="handover(h)">مراجعة</button>
        </div>
      </section>

      <div class="money-content">
        <section class="money-card money-ledger" aria-labelledby="mn-ledger-title">
          <div class="money-card-head">
            <h2 id="mn-ledger-title">الحركات</h2>
            <div class="btn-row money-ledger-actions">
              <small aria-live="polite">{{ fundSel ? fundLabel(fundSel) : 'كل الصناديق' }} · {{ moves.length }}</small>
              <button v-if="cancelledCount || kind === 'cancelled'" type="button" class="cl-btn sm money-cancelled-filter"
                :aria-pressed="kind === 'cancelled'" @click="kind = kind === 'cancelled' ? 'all' : 'cancelled'">
                الدفعات الملغاة <span class="num">{{ cancelledCount }}</span>
              </button>
            </div>
          </div>
          <div class="money-tools" role="group" aria-label="تصفية الحركات">
            <div class="money-tabs" role="group" aria-label="الأنواع الأساسية">
              <button v-for="[key, label] in mainKinds" :key="key" type="button" :aria-pressed="kind === key" @click="kind = key">{{ label }}</button>
            </div>
            <select class="input money-other" aria-label="أنواع الحركات الأخرى" :value="otherKind" @change="kind = $event.target.value || 'all'">
              <option value="">أنواع أخرى</option><option v-for="[key, label] in moreKinds" :key="key" :value="key">{{ label }}</option>
            </select>
            <label class="cl-search money-search"><Icon name="search" :size="14"/><span class="sr-only">بحث في الحركات</span><input type="search" v-model="q" placeholder="البيان أو المرجع"></label>
            <button type="button" class="cl-btn sm money-export" :disabled="!moves.length" @click="exportMoves">Excel</button>
          </div>
          <p v-if="!moves.length" class="money-empty">لا حركات<template v-if="fundSel || kind !== 'all' || q.trim()"> تطابق الاختيار</template>.</p>
          <table v-else class="money-table" role="table" aria-labelledby="mn-ledger-title">
            <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">البيان</th><th scope="col" role="columnheader">النوع</th><th scope="col" role="columnheader" class="money-fund-col">الصندوق</th><th scope="col" role="columnheader" class="money-value">المبلغ</th></tr></thead>
            <tbody v-for="day in days" :key="day.key" role="rowgroup">
              <tr class="money-day" role="row"><th scope="rowgroup" role="rowheader" colspan="4"><div><span>{{ dayLabel(day.key) }}</span><b :class="{ok: day.total > 0, bad: day.total < 0}">{{ signed(day.total) }}</b></div></th></tr>
              <tr v-for="m in day.items" :key="m.voucher_type + ':' + m.voucher_no" class="money-entry" :class="{'money-entry-cancelled': m.cancelled}" role="row">
                <th scope="row" role="rowheader">
                  <button type="button" class="money-link" @click="showMove(m)">{{ m.title }}<Icon v-if="m.files" name="file" :size="13"/></button>
                  <small>{{ m.category }} · <bdi>{{ m.ref || m.voucher_no }}</bdi><span v-if="m.fund" class="money-mobile-fund"> · {{ m.fund }}</span><template v-if="m.order"> · <a :href="'/atelier/?card=' + encodeURIComponent(m.order)" @click.prevent="go('/?card=' + encodeURIComponent(m.order))">{{ m.order_title || m.order }}</a></template></small>
                </th>
                <td role="cell"><span class="money-tag" :class="m.cancelled ? 'cancelled' : m.kind">{{ kindLabels[m.cancelled ? 'cancelled' : m.kind] || m.category }}</span></td>
                <td role="cell" class="money-fund-col">{{ m.fund || '—' }}</td>
                <td role="cell" class="money-value" :class="{ok: m.kind === 'in', bad: m.kind === 'out'}"><div class="money-row-actions"><b>{{ moveAmount(m) }}</b>
                  <div v-if="canCancel(m)" class="btn-row"><a v-if="canEditPayment(m)" class="cl-btn sm" target="_blank" rel="noopener" :href="'/api/method/frappe.utils.print_format.download_pdf?doctype=Payment%20Entry&name='+encodeURIComponent(m.voucher_no)">وصل PDF</a><button v-if="canEditPayment(m)" type="button" class="cl-btn icon ghost sm" :aria-label="'تعديل الدفعة ' + m.voucher_no" title="تعديل الدفعة" @click="editPayment(m)"><Icon name="edit" :size="15"/></button>
                    <button type="button" class="cl-btn icon ghost sm money-cancel" :aria-label="'إلغاء الدفعة ' + m.voucher_no" title="إلغاء الدفعة" @click="openCancelPayment(m)"><Icon name="x" :size="16"/></button></div></div></td>
              </tr>
            </tbody>
          </table>
        </section>

        <aside class="money-aside" aria-label="المستحقات ومتابعة الصناديق">
          <section class="money-card" aria-labelledby="mn-debts-title">
            <div class="money-card-head"><h2 id="mn-debts-title">المستحقات</h2><b class="money-value" :class="debtTab === 'customers' ? 'bad' : 'warn'">{{ money(debtTab === 'customers' ? owed : owe) }}</b></div>
            <div class="money-tabs money-debt-tabs" role="group" aria-label="نوع المستحقات">
              <button type="button" :aria-pressed="debtTab === 'customers'" @click="debtTab = 'customers'">لنا عند العملاء</button>
              <button type="button" :aria-pressed="debtTab === 'suppliers'" @click="debtTab = 'suppliers'">علينا للموردين</button>
            </div>
            <template v-if="debtTab === 'customers'">
              <div v-if="!d.debtors.length" class="money-empty">لا أحد عليه دين.</div>
              <div v-for="c in d.debtors" :key="c.customer" class="money-line">
                <div><b>{{ c.customer_name }}</b><small :class="{bad: c.late}">{{ c.late ? 'متأخر ' + c.late + ' يومًا' : c.invoices > 0.005 ? 'فواتير مفتوحة' : 'طلبات لم تُفوتر' }}<template v-if="c.invoices > 0.005 && c.unbilled > 0.005"> · طلبات {{ money(c.unbilled) }}</template></small></div>
                <b class="money-value bad">{{ money(c.amount) }}</b>
                <div v-if="state.boot.can.payment || waLink(c.mobile_no)" class="btn-row">
                  <button v-if="state.boot.can.payment" type="button" class="cl-btn sm" :aria-label="'قبض من ' + c.customer_name" @click="pay(c)">قبض</button>
                  <button v-if="waLink(c.mobile_no)" type="button" class="cl-btn sm icon" :aria-label="'تذكير ' + c.customer_name + ' بواتساب'" title="تذكير بواتساب" @click="remind(c)"><Icon name="msg" :size="14"/></button>
                </div>
              </div>
              <details v-if="owed > 0.005 && d.ages" class="money-age"><summary>أعمار الفواتير</summary>
                <dl><div><dt>حتى 30 يومًا</dt><dd>{{ money(d.ages.a || 0) }}</dd></div><div><dt>31–60 يومًا</dt><dd>{{ money(d.ages.b || 0) }}</dd></div><div><dt>أكثر من 60</dt><dd>{{ money(d.ages.c || 0) }}</dd></div></dl>
              </details>
            </template>
            <template v-else>
              <div v-if="!d.payables.length" class="money-empty">لا ديون للموردين.</div>
              <div v-for="p in d.payables" :key="p.name" class="money-line">
                <div><b>{{ p.supplier_name }}</b><small>{{ p.what }}<template v-if="p.due_date"> · <span :class="{bad: daysFromToday(p.due_date) < 0}">{{ daysFromToday(p.due_date) < 0 ? 'متأخر ' + -daysFromToday(p.due_date) + ' يومًا' : 'يستحق ' + dueWord(p.due_date) }}</span></template></small></div>
                <b class="money-value warn">{{ money(p.amount) }}</b>
                <button v-if="state.boot.can.payment" type="button" class="cl-btn sm" :aria-label="'دفع ' + p.name" @click="paySupplier(p)">دفع</button>
              </div>
            </template>
          </section>

          <details v-if="d.cheques.length" class="money-card money-fold">
            <summary class="money-card-head"><span>شيكات لم تُحصَّل</span><small><b class="warn">{{ money(chequeTotal) }}</b><Icon name="down" :size="14"/></small></summary>
            <div v-for="c in d.cheques" :key="c.name" class="money-line">
              <div><b>{{ c.party_name }}</b><small>صك <bdi>{{ c.reference_no || '—' }}</bdi> · {{ date(c.reference_date || c.posting_date) }}</small></div>
              <b class="money-value">{{ money(c.amount) }}</b><button type="button" class="cl-btn sm" :aria-label="'تحصيل صك ' + (c.reference_no || c.name)" @click="openPanel({type: 'cheque', item: c})">حُصِّل</button>
            </div>
          </details>
          <details class="money-card money-fold">
            <summary class="money-card-head"><span>المصاريف حسب النوع</span><small><span>{{ month }}</span><Icon name="down" :size="14"/></small></summary>
            <p v-if="!d.categories.length" class="money-empty">لا مصاريف مسجّلة هذا الشهر.</p>
            <div v-for="c in d.categories" :key="c.name" class="money-category">
              <div><b>{{ c.name }}</b><span>{{ money(c.amount) }} · <bdi>{{ catShare(c) }}%</bdi></span></div>
              <progress :aria-label="c.name" :value="catShare(c)" max="100">{{ catShare(c) }}%</progress>
            </div>
          </details>
          <details v-if="d.closings.length" class="money-card money-fold">
            <summary class="money-card-head"><span>آخر إغلاقات الصندوق</span><small><Icon name="down" :size="14"/></small></summary>
            <div v-for="(c, i) in d.closings" :key="i" class="money-line">
              <div><b>{{ c.label }}</b><small>{{ c.at }} · {{ c.by }}<template v-if="c.note"> · {{ c.note }}</template></small></div>
              <b class="money-value" :class="Math.abs(c.diff) < 0.01 ? 'ok' : 'bad'">{{ diffText(c.diff) }}</b>
            </div>
          </details>
        </aside>
      </div>
    </div>

    <dialog ref="dialog" class="money-dialog form2 dialog-surface" :class="{
      'payment-cancel-dialog': panel?.type === 'cancel',
      'movement-dialog aligned-form': panel?.type === 'movement',
      'closing-dialog aligned-form': panel?.type === 'closing',
      'movement-detail-dialog aligned-form': panel?.type === 'detail',
      'cheque-collection-dialog aligned-form': panel?.type === 'cheque',
      'handover-review-dialog aligned-form': panel?.type === 'handover' || panel?.type === 'reject'
    }" aria-labelledby="mn-dialog-title" :data-guide-window="panel ? 'money-' + (panel.type === 'reject' ? 'handover' : panel.type) : null"
      :aria-describedby="panel?.type === 'cancel' ? 'mn-cancel-note' : panel?.type === 'cheque' ? 'mn-cheque-effect' : panel?.type === 'detail' && panel.item.voucher_no ? 'mn-detail-reference' : null"
      @cancel.prevent="closePanel" @click.self="closePanel">
      <template v-if="panel">
        <header class="sh-head">
          <template v-if="panel.type === 'cancel'">
            <span class="ask-ic bad"><Icon name="alert" :size="18"/></span>
            <div class="ask-comparison-title">
              <h2 id="mn-dialog-title">{{ panelTitle }}</h2>
              <small><bdi>{{ panel.item.voucher_no }}</bdi><template v-if="panel.effect?.party"> · <bdi>{{ panel.effect.party }}</bdi></template></small>
            </div>
          </template>
          <template v-else-if="panel.type === 'detail'">
            <span class="pay-icon"><Icon name="wallet" :size="19"/></span>
            <div class="money-readout-title">
              <h2 id="mn-dialog-title">{{ panelTitle }}</h2>
              <small v-if="panel.item.voucher_no" id="mn-detail-reference"><bdi>{{ panel.item.voucher_no }}</bdi></small>
            </div>
          </template>
          <template v-else-if="panel.type === 'cheque'">
            <span class="pay-icon"><Icon name="alert" :size="19"/></span>
            <div class="money-readout-title">
              <h2 id="mn-dialog-title">{{ panelTitle }}</h2>
              <small>صك <bdi>{{ panel.item.reference_no || '—' }}</bdi><template v-if="panel.item.party_name"> · <bdi>{{ panel.item.party_name }}</bdi></template></small>
            </div>
          </template>
          <template v-else-if="panel.type === 'handover' || panel.type === 'reject'">
            <span class="pay-icon"><Icon :name="panel.type === 'reject' ? 'alert' : 'wallet'" :size="19"/></span>
            <div class="money-readout-title"><h2 id="mn-dialog-title">{{ panelTitle }}</h2>
              <small>{{ panel.item.name }}</small>
            </div>
          </template>
          <template v-else>
            <span v-if="panel.type === 'movement' || panel.type === 'closing'" class="pay-icon"><Icon name="wallet" :size="19"/></span>
            <h2 id="mn-dialog-title">{{ panelTitle }}</h2>
          </template>
          <button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" :disabled="busy" @click="closePanel"><Icon name="x" :size="18"/></button>
        </header>
        <div v-if="problem" class="alert error money-dialog-error" role="alert">{{ problem }}</div>
        <form v-if="panel.type === 'movement'" @submit.prevent="saveMovement">
          <div class="f2-body solo" :inert="busy"><div class="f2-main">
            <div class="field">
              <span class="label" id="mn-move-kind">نوع الحركة</span>
              <div class="pay-methods movement-types" role="group" aria-labelledby="mn-move-kind">
                <button v-for="movement in movements" :key="movement.value" type="button" :aria-label="movement.title"
                  :aria-pressed="panel.kind === movement.value" :disabled="movement.value === 'transfer' && funds.length < 2" @click="chooseMovementKind(movement.value)">
                  <Icon :name="movement.icon" :size="15"/><span>{{ movement.label }}</span>
                </button>
              </div>
            </div>
            <div v-if="panel.kind !== 'deposit'" class="field">
              <label for="mn-move-from" class="req">من</label>
              <select id="mn-move-from" class="input" v-model="panel.from" required>
                <option value="" disabled>اختر الصندوق</option><option v-for="f in funds" :key="f.name" :value="f.name">{{ f.label }} · {{ money(f.balance) }}</option>
              </select>
            </div>
            <div v-if="panel.kind !== 'withdraw'" class="field">
              <label for="mn-move-to" class="req">إلى</label>
              <select id="mn-move-to" class="input" v-model="panel.to" required :aria-invalid="panel.kind === 'transfer' && sameMovementAccount">
                <option value="" disabled>اختر الصندوق</option><option v-for="f in funds" :key="f.name" :value="f.name">{{ f.label }} · {{ money(f.balance) }}</option>
              </select>
              <span v-if="panel.kind === 'transfer' && sameMovementAccount" class="error-text">اختر صندوقين مختلفين.</span>
            </div>
            <div class="field f2-amt">
              <label for="mn-move-amount" class="req">المبلغ</label>
              <div class="pay-amount pay-amount-new">
                <input id="mn-move-amount" data-amount inputmode="text" class="input num" v-model="panel.amount" placeholder="مثلاً 5000 أو 2000+3000" autocomplete="off" required>
                <span class="pay-currency" aria-hidden="true">{{ t('currency') }}</span>
              </div>
            </div>
            <div class="field"><label for="mn-move-note">ملاحظة</label><textarea id="mn-move-note" class="input" rows="2" v-model="panel.note"></textarea></div>
            <div class="field pay-account">
              <span class="label" id="mn-move-summary">ملخّص الحساب</span>
              <dl class="pay-summary" aria-labelledby="mn-move-summary">
                <div v-if="panel.kind !== 'deposit'"><dt>{{ movementFrom?.label || 'الصندوق المصدر' }}</dt><dd>{{ money(movementFrom?.balance) }}</dd></div>
                <div v-if="panel.kind !== 'withdraw'"><dt>{{ movementTo?.label || 'الصندوق المستلِم' }}</dt><dd>{{ money(movementTo?.balance) }}</dd></div>
                <div class="pay-result"><dt>المبلغ</dt><dd>{{ money(movementAmount) }}</dd></div>
              </dl>
            </div>
          </div></div>
          <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !validMovement">{{ selectedMovement?.action }}</button><button type="button" class="cl-btn" :disabled="busy" @click="closePanel">إلغاء</button></footer>
        </form>
        <form v-else-if="panel.type === 'closing'" @submit.prevent="saveClosing">
          <div class="f2-body solo" :inert="busy"><div class="f2-main">
            <div class="field">
              <label for="mn-close-account" class="req">الصندوق</label>
              <select id="mn-close-account" class="input" v-model="panel.account" required>
                <option value="" disabled>اختر الصندوق</option><option v-for="f in cashFunds" :key="f.name" :value="f.name">{{ f.label }}</option>
              </select>
            </div>
            <div class="field f2-amt">
              <label for="mn-close-counted" class="req">المعدود فعليًا</label>
              <div class="pay-amount pay-amount-new">
                <input id="mn-close-counted" data-amount inputmode="text" class="input num" v-model="panel.counted" placeholder="0" autocomplete="off" required
                  :aria-invalid="!!panel.counted.trim() && countedAmount === null" :aria-describedby="panel.counted.trim() && countedAmount === null ? 'mn-close-counted-error' : null">
                <span class="pay-currency" aria-hidden="true">{{ t('currency') }}</span>
              </div>
              <span v-if="panel.counted.trim() && countedAmount === null" id="mn-close-counted-error" class="error-text">المبلغ المعدود غير صحيح.</span>
            </div>
            <div class="field"><label for="mn-close-note">ملاحظة</label><textarea id="mn-close-note" class="input" rows="2" v-model="panel.note" placeholder="سبب الفرق إن وُجد"></textarea></div>
            <div class="field pay-account">
              <span class="label" id="mn-close-summary">ملخّص الحساب</span>
              <dl class="pay-summary" aria-labelledby="mn-close-summary">
                <div><dt>الرصيد المسجّل</dt><dd>{{ money(expected) }}</dd></div>
                <div><dt>المعدود فعليًا</dt><dd>{{ money(countedAmount) }}</dd></div>
                <div class="closing-difference"><dt>الفرق</dt><dd aria-live="polite" :class="{ok: difference === 0, bad: difference !== null && difference !== 0}">{{ diffText(difference) }}</dd></div>
              </dl>
            </div>
          </div></div>
          <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !validCount">إغلاق الصندوق</button><button type="button" class="cl-btn" :disabled="busy" @click="closePanel">إلغاء</button></footer>
        </form>
        <form v-else-if="panel.type === 'cancel'" @submit.prevent="cancelPayment">
          <div class="dialog-message">
            <div class="payment-cancel-note">
              <strong>إلغاء دفعة {{ money(Math.abs(panel.effect?.amount ?? panel.item.amount)) }}</strong>
              <span v-if="panel.effect && !panel.effect.error">{{ [panel.effect.mode, panel.effect.date ? date(panel.effect.date) : '', panel.effect.by ? 'سجّلها ' + panel.effect.by : ''].filter(Boolean).join(' · ') }}</span>
              <p id="mn-cancel-note">تبقى الدفعة في السجل بعلامة «ملغاة».</p>
            </div>
            <div class="ask-comparison">
              <span id="mn-cancel-effect">أثر الإجراء</span>
              <p v-if="!panel.effect" class="money-form-help" role="status">جارٍ حساب الأثر…</p>
              <p v-else-if="panel.effect.error" class="money-form-help" role="status">{{ panel.effect.error }}</p>
              <BeforeAfterTable v-else-if="cancelEffectRows.length" :rows="cancelEffectRows" labelled-by="mn-cancel-effect" danger/>
              <p v-else class="money-form-help">لا توجد أرصدة أو فواتير مرتبطة.</p>
            </div>
            <div v-if="panel.effect?.blocked" class="alert error" role="alert">لا يمكن الإلغاء: {{ panel.effect.blocked }}</div>
            <div class="ask-comparison">
              <label class="req" for="mn-cancel-reason">سبب الإلغاء</label>
              <textarea id="mn-cancel-reason" class="input" v-model="panel.reason" rows="2" maxlength="140" required :disabled="busy" placeholder="اكتب سبب الإلغاء"></textarea>
            </div>
          </div>
          <footer class="sh-foot btn-row"><button type="submit" class="cl-btn primary r3-dng" :disabled="!canConfirmCancellation">تأكيد الإلغاء</button><button type="button" class="cl-btn" :disabled="busy" @click="backFromCancellation">رجوع</button></footer>
        </form>
        <template v-else-if="panel.type === 'detail'">
          <dl class="f2-main money-readout">
            <div class="field"><dt class="label">البيان</dt><dd>{{ panel.item.title }}</dd></div>
            <div class="field"><dt class="label">النوع</dt><dd>{{ panel.item.category }}</dd></div>
            <div class="field" v-if="panel.item.cancelled"><dt class="label">الحالة</dt><dd>ملغاة</dd></div>
            <div class="field"><dt class="label">التاريخ</dt><dd>{{ date(panel.item.posting_date, true) }}</dd></div>
            <div class="field" v-if="panel.item.ref"><dt class="label">المرجع</dt><dd><bdi>{{ panel.item.ref }}</bdi></dd></div>
            <div class="field" v-if="panel.item.by"><dt class="label">سجّلها</dt><dd>{{ panel.item.by }}</dd></div>
            <div class="field" v-if="panel.item.files"><dt class="label">المرفقات</dt><dd>{{ panel.item.files }}</dd></div>
            <div class="field" v-if="panel.item.order"><dt class="label">الطلب</dt><dd><a :href="'/atelier/?card=' + encodeURIComponent(panel.item.order)" @click.prevent="go('/?card=' + encodeURIComponent(panel.item.order)); closePanel()">{{ panel.item.order_title || panel.item.order }}</a></dd></div>
            <template v-if="panel.item.handover">
              <div class="field"><dt class="label">استلم المدير</dt><dd>{{ money(panel.item.handover.received) }}</dd></div>
              <div class="field"><dt class="label">أُغلق</dt><dd>{{ money(panel.item.handover.closed) }}</dd></div>
              <div class="field"><dt class="label">الفرق</dt><dd>{{ diffText(panel.item.handover.diff) }}</dd></div>
            </template>
            <div class="field pay-account">
              <dt class="label" id="mn-detail-summary">ملخّص الحركة</dt>
              <dd><dl class="pay-summary" aria-labelledby="mn-detail-summary">
                <div>
                  <dt>المبلغ</dt>
                  <dd :class="{ok: !panel.item.cancelled && panel.item.kind === 'in', bad: !panel.item.cancelled && panel.item.kind === 'out'}">{{ moveAmount(panel.item) }}</dd>
                </div>
                <div v-if="panel.item.fund"><dt>الحساب</dt><dd>{{ panel.item.fund }}</dd></div>
              </dl></dd>
            </div>
          </dl>
          <footer class="sh-foot btn-row"><button v-if="canEditPayment(panel.item)" type="button" class="cl-btn primary" @click="editPayment(panel.item)">تعديل الدفعة</button><button v-if="canCancel(panel.item)" type="button" class="cl-btn danger" @click="openCancelPayment(panel.item)">إلغاء الدفعة</button><button v-if="panel.item.can_correct_expense" type="button" class="cl-btn danger" @click="correctExpense(panel.item)">تصحيح المصروف</button><button type="button" class="cl-btn" @click="closePanel">إغلاق</button></footer>
        </template>
        <template v-else-if="panel.type === 'cheque'">
          <dl class="f2-main money-readout">
            <div class="field">
              <dt class="label">{{ panel.item.reference_date ? 'تاريخ الصك' : 'تاريخ القيد' }}</dt>
              <dd>{{ date(panel.item.reference_date || panel.item.posting_date, true) }}</dd>
            </div>
            <div class="field pay-account">
              <dt class="label" id="mn-cheque-summary">ملخّص التحصيل</dt>
              <dd><dl class="pay-summary" aria-labelledby="mn-cheque-summary">
                <div class="pay-result"><dt>المبلغ</dt><dd>{{ money(panel.item.amount) }}</dd></div>
                <div><dt>الحساب</dt><dd><bdi>{{ fundLabel(panel.item.paid_to) || panel.item.paid_to || '—' }}</bdi></dd></div>
              </dl></dd>
            </div>
          </dl>
          <p id="mn-cheque-effect" class="alert info cheque-collection-effect">بعد التأكيد، يُسجّل تاريخ التحصيل ويخرج الصك من قائمة الانتظار.</p>
          <footer class="sh-foot btn-row">
            <button type="button" class="cl-btn primary" :disabled="busy" @click="markCheque">تأكيد التحصيل</button>
            <button type="button" class="cl-btn" :disabled="busy" @click="closePanel">إلغاء</button>
          </footer>
        </template>
        <template v-else-if="panel.type === 'handover' || panel.type === 'reject'">
          <dl class="f2-main money-readout">
            <div v-if="panel.item.reason" class="field"><dt class="label">السبب</dt><dd>{{ panel.item.reason }}</dd></div>
            <div class="field pay-account">
              <dt class="label" id="mn-handover-summary">ملخّص التسليم</dt>
              <dd><dl class="pay-summary" aria-labelledby="mn-handover-summary">
                <div><dt>الرصيد المسجّل</dt><dd>{{ money(panel.item.recorded) }}</dd></div>
                <div><dt>سلّم فعليًا</dt><dd>{{ money(panel.item.counted) }}</dd></div>
                <div><dt>الفرق</dt><dd :class="{ok: panel.item.diff === 0, bad: !!panel.item.diff}">{{ diffText(panel.item.diff) }}</dd></div>
              </dl></dd>
            </div>
          </dl>
          <p v-if="panel.type === 'reject'" class="alert warn handover-reject-effect">يعود الصندوق إلى البائع ليعيد العدّ.</p>
          <footer v-if="panel.type === 'reject'" class="sh-foot btn-row"><button type="button" class="cl-btn r3-dng" :disabled="busy" @click="rejectHandover">تأكيد الرفض</button><button type="button" class="cl-btn" :disabled="busy" @click="handover(panel.item)">رجوع</button></footer>
          <footer v-else class="sh-foot btn-row"><button type="button" class="cl-btn primary" :disabled="busy" @click="acceptHandover">استلمت</button><button type="button" class="cl-btn" :disabled="busy" @click="openPanel({type: 'reject', item: panel.item})">رفض</button><button type="button" class="cl-btn" :disabled="busy" @click="closePanel">إغلاق</button></footer>
        </template>
      </template>
    </dialog>
  </div>`,
};
// ------------------------------------------------------------------ suppliers
const SuppliersPage = {
  props: ["openId"], components: { Icon, Avatar, BuyField, MatLine },
  setup(props) {
    const { s, load } = useLoad(() => call("suppliers2"));
    onMounted(load);
    const sel = ref(props.openId || state.query.get("s") || null), d = ref(null), err = ref(null), busy = ref(null);
    const q = ref(""), filter = ref("all"), sup = ref(""), menu = ref(null), form = ref(null), hf = ref("open");
    const title = ref(null), directory = ref(null), directorySearch = ref(null), editor = ref(null);
    const purchaseMenu = ref(null), purchaseActions = ref(null);
    const FILTERS = [["all", "الموردون النشطون"], ["owe", "علينا لهم"], ["late", "متأخر الدفع"], ["off", "الموقوفون"]];
    const hidePurchaseMenu = () => { purchaseMenu.value = null; };
    const closeMenus = () => { menu.value = null; hidePurchaseMenu(); };
    const toggleMenu = (key) => { hidePurchaseMenu(); menu.value = menu.value === key ? null : key; };
    const dismissPurchaseMenu = () => {
      const trigger = purchaseMenu.value?.trigger;
      hidePurchaseMenu();
      trigger?.focus({ preventScroll: true });
    };
    const placePurchaseMenu = () => {
      const trigger = purchaseMenu.value?.trigger;
      const panel = purchaseActions.value;
      if (!trigger || !panel) return;
      const rect = trigger.getBoundingClientRect();
      const table = trigger.closest(".cp-tbl-wrap")?.getBoundingClientRect();
      if (!trigger.isConnected || rect.bottom <= Math.max(0, table?.top || 0) || rect.top >= Math.min(window.innerHeight, table?.bottom ?? window.innerHeight)) {
        hidePurchaseMenu();
        return;
      }
      const zoom = zoomOf(), margin = 8, gap = 6;
      const width = document.documentElement.clientWidth / zoom, height = window.innerHeight / zoom;
      const below = rect.bottom / zoom + gap;
      const above = rect.top / zoom - gap - panel.offsetHeight;
      const top = below + panel.offsetHeight <= height - margin ? below : above;
      panel.style.left = `${Math.max(margin, Math.min(rect.left / zoom, width - panel.offsetWidth - margin))}px`;
      panel.style.top = `${Math.max(margin, top)}px`;
      panel.style.visibility = "visible";
    };
    const togglePurchaseMenu = async (row, event) => {
      const trigger = event.currentTarget;
      const wasOpen = purchaseMenu.value?.trigger === trigger;
      closeMenus();
      if (wasOpen) return;
      purchaseMenu.value = { row, trigger };
      await nextTick();
      if (purchaseMenu.value?.trigger !== trigger) return;
      placePurchaseMenu();
      if (purchaseMenu.value) purchaseActions.value?.querySelector("button")?.focus({ preventScroll: true });
    };
    onMounted(() => {
      window.addEventListener("click", closeMenus);
      window.addEventListener("scroll", placePurchaseMenu, true);
      window.addEventListener("resize", hidePurchaseMenu);
    });
    onBeforeUnmount(() => {
      window.removeEventListener("click", closeMenus);
      window.removeEventListener("scroll", placePurchaseMenu, true);
      window.removeEventListener("resize", hidePurchaseMenu);
    });
    const selectFilter = (key) => { filter.value = key; sup.value = ""; closeMenus(); };
    const selectSupply = (name) => { filter.value = "all"; sup.value = sup.value === name ? "" : name; closeMenus(); };
    const filterOverview = (key) => {
      selectFilter(key);
      directorySearch.value?.focus();
    };
    const supplierUrl = (name) => "/atelier/suppliers/" + encodeURIComponent(name);
    const moveFocus = (e) => {
      const links = [...e.currentTarget.querySelectorAll("a")];
      const i = links.indexOf(document.activeElement);
      links[Math.max(0, Math.min(links.length - 1, i + (e.key === "ArrowUp" ? -1 : 1)))]?.focus();
    };
    let request = 0;
    async function open(name, keep = false, focus = false) {
      const id = ++request;
      sel.value = name;
      err.value = null;
      if (!keep) {
        d.value = null; form.value = null; hf.value = "open"; closeMenus();
        window.scrollTo(0, 0);
      }
      try {
        const profile = await call("supplier2", { name });
        if (id !== request) return;
        d.value = profile;
        if(!keep && !profile.invoices?.some(x=>x.outstanding_amount>0.005))hf.value="all";
        if (focus) nextTick(() => title.value?.focus({ preventScroll: true }));
      } catch (e) {
        if (id === request) err.value = e.message;
      }
    }
    watch(() => state.rev, () => { load(); if (sel.value) open(sel.value, true); });
    const closeSupplier = () => {
      const previous = sel.value;
      ++request; sel.value = null; d.value = null; err.value = null; form.value = null; closeMenus();
      if (props.openId || state.query.has("s")) go("/suppliers");
      nextTick(() => {
        window.scrollTo(0, 0);
        (directory.value?.querySelector(`[data-supplier="${CSS.escape(previous)}"]`) || directorySearch.value)?.focus({ preventScroll: true });
      });
    };
    const lastWord = (iso) => { if (!iso) return "—"; const n = -daysFromToday(iso); return n <= 0 ? "اليوم" : n === 1 ? "أمس" : n === 2 ? "منذ يومين" : n < 30 ? `منذ ${n} أيام` : date(iso); };
    const all = computed(() => (s.data?.rows || []));
    const rows = computed(() => all.value.filter((x) => (filter.value === "off" ? x.disabled : !x.disabled))
      .filter((x) => filter.value !== "owe" || x.owe > 0.005).filter((x) => filter.value !== "late" || x.late > 0)
      .filter((x) => !q.value || (x.supplier_name + " " + (x.atelier_phone || "") + " " + (x.atelier_supplies || "")).toLowerCase().includes(q.value.trim().toLowerCase()))
      .sort((a, b) => b.late - a.late || b.owe - a.owe || a.supplier_name.localeCompare(b.supplier_name, "ar")));
    const active = computed(() => all.value.filter((x) => !x.disabled));
    const kpi = computed(() => ({ total: active.value.length,
      owe: active.value.reduce((a, x) => a + x.owe, 0), invoices: active.value.reduce((a, x) => a + x.open_invoices, 0),
      late: active.value.reduce((a, x) => a + x.late_amount, 0), lateN: active.value.filter((x) => x.late > 0).length,
      month: active.value.reduce((a, x) => a + x.month, 0) }));
    const change = (now, prev) => { if (!(prev > 0.005)) return "لا مشتريات الشهر الماضي"; const p = Math.round(((now - prev) / prev) * 100); return p === 0 ? "مثل الشهر الماضي" : `${p > 0 ? "أكثر" : "أقل"} بـ ${Math.abs(p)}% من الشهر الماضي`; };

    const supplies = computed(() => { const c = {}; active.value.filter((x) => x.atelier_supplies).forEach((x) => { const k = x.atelier_supplies.split(/[،,]/)[0].trim(); if (k) c[k] = (c[k] || 0) + 1; });
      return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 4); });
    const shown = computed(() => rows.value.filter((x) => !sup.value || (x.atelier_supplies || "").includes(sup.value)));
    const owedCount = computed(() => active.value.filter((x) => x.owe > 0.005).length);
    const selectedFilter = computed(() => sup.value || (filter.value === "off" ? FILTERS.find(([key]) => key === filter.value)[1] : ""));
    const week = computed(() => { const l = active.value.filter((x) => x.week > 0.005); return { amount: l.reduce((a, x) => a + x.week, 0), who: l.map((x) => x.supplier_name) }; });
    const selectedRow = computed(() => all.value.find((row) => row.name === sel.value));
    const exportList = () => {
      closeMenus();
      const head = ["المورد", "ما نشتريه", "الهاتف", "آخر شراء", "علينا"];
      const text = "\ufeff" + [head, ...shown.value.map((x) => [x.supplier_name, x.atelier_supplies || "", x.atelier_phone || "", x.last || "", (+x.owe || 0).toFixed(2)])]
        .map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(",")).join("\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); a.download = "الموردون.csv"; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 0);
    };
    const run = async (key, fn, msg) => {
      if (busy.value) return;
      const name = sel.value;
      busy.value = key; err.value = null;
      try { await fn(); if (msg) toast(msg); }
      catch (e) { if (sel.value === name) err.value = e.message; else toast(e.message, "error"); }
      finally { busy.value = null; }
    };
    const newSupplier = () => {
      closeMenus();
      form.value = { kind: "edit", name: null, supplier_name: "", supplies: "", phone: "", email: "", address: "", tax_id: "", rc: "", note: "" };
    };
    const edit = () => { closeMenus(); form.value = { kind: "edit", image:d.value.image, name: d.value.name, supplier_name: d.value.supplier_name, supplies: d.value.supplies, phone: d.value.phone, email: d.value.email, address: d.value.address, tax_id: d.value.tax_id, rc: d.value.rc, note: d.value.note }; };
    const saveSupplier = () => run("save", async () => {
      const f = form.value;
      const name = await call("save_supplier", { data: JSON.stringify(f) }, true);
      if (form.value === f) await open(name, false, true);
      await load();
    }, "حُفظ المورد");
    // materials (they enter the stock) or a service / expense; a material purchase order enters the stock when received
    const mats = ref(null);
    let matsSupplier;
    const loadMats = async (force) => {
      const supplier = d.value.name;
      if (matsSupplier !== supplier) { matsSupplier = supplier; mats.value = null; }
      if (mats.value && !force) return mats.value;
      const items = await call("supplier_materials", { supplier }).catch(() => []);
      if (matsSupplier === supplier) mats.value = items;
      return items;
    };
    const newLine = matNewLine;
    const matTotals = computed(() => { const lines = form.value?.lines || [], net = lines.filter((l) => l.item_code).reduce((a, l) => a + matLineTotal(l), 0);
      const tax = Math.round(net * (+form.value?.tva || 0)) / 100; return { net, tax, total: net + tax }; });
    const matNet = computed(() => matTotals.value.net), matTax = computed(() => matTotals.value.tax), matTotal = computed(() => matTotals.value.total);
    const stockIn = computed(() => matStockIn(mats.value, form.value?.lines || []));
    const payload = (f) => matPayload(mats.value, f.lines);
    const checkLines = (f) => matCheck(f.lines);
    const setMode = (m) => { form.value.mode = m; if (m === "mat") loadMats(); };
    const fixedAccount = () => (d.value.accounts || []).find((a) => a.name === form.value?.account);
    const payAmount = computed(() => { const v = readAmount(form.value?.paid); return v === null ? 0 : v; });
    const invTotal = computed(() => (form.value?.mode === "mat" ? matTotal.value : moneyValue(form.value?.amount) || 0));
    const pickPayMode = (v) => { form.value.pay_mode = v; if (!(payAmount.value > 0)) form.value.paid = String(+invTotal.value.toFixed(2) || ""); };
    const usedBuyAccount = (x) => { if (form.value && x.account) form.value.account = x.account; };
    const newPO = () => { const mode = d.value.last_kind || "mat"; if (mode === "mat") loadMats();
      form.value = { kind: "po", mode, description: "", amount: "", order: "", schedule_date: "", lines: [newLine()] }; };
    const savePurchase = (f, method, args) => f.original
      ? call("correct_supplier_purchase", { kind: f.kind, name: f.original, modified: f.modified, changes: JSON.stringify(args), reason: f.reason.trim() }, true)
      : call(method, args, true);
    const refreshPurchases = async (name, f, tab) => {
      if (sel.value === name) {
        if (form.value === f) { form.value = null; hf.value = tab; }
        await open(name, true);
      }
      await load();
    };
    const savePO = () => run("po", async () => {
      const name = d.value.name, f = form.value;
      const args = { supplier: name, schedule_date: f.schedule_date || null };
      if (f.mode === "mat") {
        checkLines(f);
        await savePurchase(f, "create_material_po", { ...args, lines: payload(f) });
      } else await savePurchase(f, "create_purchase_order", { ...args, description: f.description, amount: cents(moneyValue(f.amount)), order: f.order || null });
      await refreshPurchases(name, f, "po");
    }, form.value.original ? "حُفظ تعديل أمر الشراء" : "أُرسل أمر الشراء");
    const usedBuy = (x) => { if (form.value && x.amount) form.value.amount = x.amount; };
    const newInvoice = (po) => {
      const base = { kind: "inv", description: "", amount: "", account: d.value.last_account || "", order: "", bill_no: "", due_date: "", date: todayISO(), tva: 0, paid: "", pay_mode: "", purchase_order: null, receive: null, pick_account: false, print_lines: [] };
      if (po && po.stock) { loadMats();  // receiving goods ordered: the order's lines, what is still to arrive
        form.value = { ...base, mode: "mat", receive: po.name, lines: po.lines.filter((l) => l.left > 0).map((l) => ({ item_code: l.item_code, q: l.item_name, n: l.left, price: l.rate, po_detail: l.po_detail, ordered: l.ordered, left: l.left, uom_fixed: l.uom, create: null })) }; return; }
      if (po) { form.value = { ...base, mode: "svc", description: po.what, amount: po.grand_total, purchase_order: po.name, order: po.order_name || "" }; return; }
      const mode = d.value.last_kind || "mat"; if (mode === "mat") loadMats();
      form.value = { ...base, mode, lines: [newLine()] };
    };
    const editPurchase = (row) => {
      dismissPurchaseMenu();
      return run("prepare", async () => {
        const supplier = d.value.name;
        const record = await call("supplier_purchase_for_edit", { kind: row.kind, name: row.key });
        if (d.value?.name !== supplier) return;
        if (record.mode === "mat") loadMats();
        form.value = { ...record, reason: "" };
      });
    };
    const invoicePrintLines = ref([]);
    const printOrder = computed(() => {
      const f = form.value;
      return f?.kind === "inv" && f.mode === "svc" && !f.original ? f.order : "";
    });
    watch(printOrder, async (order, _, cleanup) => {
      let current = true;
      cleanup(() => { current = false; });
      invoicePrintLines.value = [];
      if (form.value?.kind === "inv" && !form.value.original) { form.value.print_lines = []; form.value.cost_scope = ""; }
      if (!order) return;
      try {
        const rows = await call("unbilled_print_lines", { order, supplier: d.value.name });
        if (current) invoicePrintLines.value = rows;
      } catch (e) { if (current) toast(e.message, "error"); }
    });
    const saveInvoice = () => run("inv", async () => {
      const name = d.value.name, f = form.value, paid = payAmount.value;
      if (paid < 0 || paid > invTotal.value + 0.005) throw new Error("المبلغ المدفوع غير صالح");
      if (f.cost_scope === "print" && !f.print_lines?.length) throw new Error("اختر بنود الطباعة التي تغطيها الفاتورة");
      if (paid > 0 && !validMode(f.pay_mode)) throw new Error("اختر طريقة الدفع");
      const args = { supplier: name, bill_no: f.bill_no, paid: cents(paid), mode: paid > 0 ? f.pay_mode : null,
        due_date: invTotal.value - paid > 0.005 ? f.due_date || null : null };
      if (f.mode === "mat") {
        checkLines(f);
        await savePurchase(f, "purchase_bill", { ...args, lines: payload(f), posting_date: f.date || null, tva_rate: +f.tva || 0, purchase_order: f.receive });
      } else await savePurchase(f, "create_supplier_invoice", { ...args, description: f.description, amount: cents(moneyValue(f.amount)), account: f.account || null, order: f.order || null, purchase_order: f.purchase_order, print_lines: f.print_lines?.length ? JSON.stringify(f.print_lines) : null, cost_scope: f.cost_scope || null });
      await refreshPurchases(name, f, "invoices");
    }, form.value.original ? "حُفظ تعديل الفاتورة" : "سُجّلت فاتورة المورد");
    const cancelPurchase = async (row) => {
      dismissPurchaseMenu();
      const supplier = d.value.name;
      if (row.kind !== "po") {
        await correctionReview(row.kind === "payment" ? "payment" : "purchase", row.key, { subject: row.ref || row.what });
        return;
      }
      const reason = await ask(`إلغاء أمر الشراء ${row.ref || row.key}؟ يُحفظ أثره في السجل.`, { input: "سبب الإلغاء", ok: "تأكيد الإلغاء", danger: true });
      if (!reason || d.value?.name !== supplier) return;
      await run("cancel", async () => {
        await call("cancel_supplier_order", { name: row.key, reason: reason.trim() }, true);
        if (sel.value === supplier) await open(supplier, true);
        await load();
      }, "تم الإلغاء");
    };
    const payInvoice = (inv) => {
      state.sheet = { type: "spay", invoice: inv.name, outstanding: inv.outstanding_amount, supplier_name: d.value.supplier_name, ref: inv.bill_no || inv.name };
    };
    const toggleDisabled = () => {
      closeMenus();
      const { name, disabled } = d.value;
      return run("off", async () => {
        await call("set_supplier_disabled", { name, disabled: disabled ? 0 : 1 }, true);
        if (sel.value === name) await open(name, true);
        await load();
      }, disabled ? "أُعيد تفعيل المورد" : "أُوقف المورد");
    };
    const history = computed(() => {
      if (!d.value) return [];
      const inv = (d.value.invoices || []).map((i) => ({ key: i.name, kind: "inv", date: i.posting_date, what: i.what || (i.bill_no ? "فاتورة " + i.bill_no : i.name), ref: i.bill_no,
        order: i.order_name, order_title: i.order_title, amount: i.grand_total, left: i.outstanding_amount, due: i.due_date, late: i.late, src: i }));
      const po = (d.value.orders || []).map((o) => ({ key: o.name, kind: "po", date: o.transaction_date, what: o.what || o.name, ref: o.name,
        order: o.order_name, order_title: o.order_title, amount: o.grand_total, left: null, due: o.schedule_date, src: o }));
      return [...inv, ...po].filter((x) => hf.value === "all" || (hf.value === "open" ? x.kind === "inv" && x.left > 0.005 : hf.value === "invoices" ? x.kind === "inv" : x.kind === "po"))
        .sort((a, b) => hf.value === "open" ? (a.due || "9999").localeCompare(b.due || "9999") || String(b.date).localeCompare(String(a.date))
          : String(b.date).localeCompare(String(a.date)));
    });
    const customerOrders = computed(() => {
      const orders = d.value?.open_orders || [];
      const previous = form.value?.original_order;
      return previous && !orders.some((order) => order.name === previous.name) ? [previous, ...orders] : orders;
    });
    const openPOs = computed(() => (d.value?.orders || []).filter((o) => o.per_billed < 100).length);
    const openInvoices = computed(() => (d.value?.invoices || []).filter((i) => i.outstanding_amount > 0.005));
    const openByDue = computed(() => [...openInvoices.value].sort((a, b) =>
      (a.due_date || "9999").localeCompare(b.due_date || "9999")));
    const oldest = computed(() => openByDue.value[0]);
    const overdue = computed(() => openInvoices.value.filter((i) => i.late).reduce((sum, i) => sum + (+i.outstanding_amount || 0), 0));
    const nextDue = computed(() => openByDue.value.find((i) => i.due_date && !i.late));
    const historyFilters = computed(() => [
      ["open", "الفواتير المفتوحة", openInvoices.value.length],
      ["invoices", "الفواتير", d.value?.invoices?.length || 0],
      ["po", "أوامر الشراء", d.value?.orders?.length || 0],
      ["payments", "الدفعات", d.value?.payments?.length || 0],
      ["all", "الكل", null],
    ]);
    const initials = (name) => String(name || "?").trim().charAt(0).toUpperCase();
    const closeEditor = () => {
      if (busy.value) return;
      editor.value?.close();
      form.value = null;
      err.value = null;
    };
    watch(form, (value) => {
      if (!value) return;
      err.value = null;
      nextTick(() => { if (editor.value && !editor.value.open) editor.value.showModal(); });
    });
    if (sel.value) open(sel.value);
    const attachSupplier=async e=>{
      const file=e.target.files[0],name=d.value.name;
      if(!file)return;
      e.target.value="";
      try{
        await uploadPrivate(file,"Supplier",name);
        if(sel.value===name)await open(name,true);
      }catch(error){toast(error.message,"error")}
    };
    return { attachSupplier, supplierStatement:name=>"/api/method/atelier.api.supplier_statement_pdf?name="+encodeURIComponent(name),moneyValue, s, load, sel, d, err, busy, q, filter, sup, menu, form, hf, FILTERS, historyFilters, title, directory, directorySearch, editor, closeEditor,
      purchaseMenu, purchaseActions, togglePurchaseMenu, dismissPurchaseMenu,
      closeMenus, toggleMenu, selectFilter, selectSupply, filterOverview, supplierUrl, moveFocus, open, closeSupplier, lastWord, all, kpi, change,
      supplies, shown, owedCount, selectedFilter, week, selectedRow, exportList, newSupplier, edit, saveSupplier, newPO, savePO, usedBuy, editPurchase, cancelPurchase, customerOrders, usedBuyAccount, mats, newLine, loadMats, matNewCreate, matTotal, matNet, matTax, stockIn, setMode, fixedAccount, pickPayMode, payAmount, invTotal, moneyValue,
      newInvoice, saveInvoice, invoicePrintLines, payInvoice, toggleDisabled, history, openPOs, openInvoices, oldest, overdue, nextDue, initials, matCanRemove, matRemoveLine,
      waLink, money, fig, date, dueWord, state, go };
  },
  template: `
  <div class="cl r3-cl party-page supplier-page" :class="{'has-sel': sel}">
    <div class="cl-main">
      <header class="cl-head ph2"><div class="cl-head-row">
        <div class="ph-title" data-guide-launcher><h1>الموردون</h1><div v-if="s.data" class="r3-meta"><b>{{ kpi.total }}</b> {{ kpi.total >= 3 && kpi.total <= 10 ? 'موردين' : 'مورد' }}<template v-if="kpi.owe > 0.005"> · <span class="bad">علينا {{ money(kpi.owe) }}</span></template></div></div>
        <div class="btn-row c4-page-actions" role="group" aria-label="إجراءات الموردين">
          <button type="button" class="cl-btn primary" data-guide-open="supplier-new" @click="newSupplier"><Icon name="plus" :size="16"/>مورد جديد</button>
          <div class="cl-pop-host"><button type="button" class="cl-btn icon" aria-label="المزيد" :aria-expanded="menu === 'list'" @click.stop="toggleMenu('list')"><Icon name="more" :size="18"/></button>
            <div v-if="menu === 'list'" class="cl-pop cl-menu" @click.stop><button type="button" @click="exportList"><Icon name="file" :size="16"/>تصدير القائمة (Excel)</button>
              <button type="button" @click="selectFilter('off')">الموردون الموقوفون</button></div></div>
        </div>
      </div></header>
      <div class="r3-md">
        <aside class="r3-ml" aria-labelledby="supplier-directory">
          <div class="c4-directory-tools">
            <h2 id="supplier-directory">دليل الموردين</h2>
            <div v-if="q || filter!=='all' || sup" class="ns-search-result" role="status"><span>النتائج · {{shown.length}}</span><button type="button" @click="q='';selectFilter('all')">عرض كل الموردين</button></div>
            <div class="btn-row">
              <label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">ابحث عن مورد</span><input ref="directorySearch" type="search" v-model="q" name="supplier" @keydown.esc.stop="q=''" placeholder="الاسم أو المادة أو الهاتف…"></label>
              <div class="cl-pop-host"><button type="button" class="cl-btn icon" aria-label="تصفية الموردين" :class="{on: filter !== 'all' || sup}" :aria-expanded="menu === 'filters'" @click.stop="toggleMenu('filters')"><Icon name="filter" :size="16"/></button>
                <div v-if="menu === 'filters'" class="cl-pop cl-menu sp-filters" data-guide-window="suppliers-filter" @click.stop>
                  <button v-for="[key, text] in FILTERS" :key="key" type="button" :aria-pressed="filter === key && !sup" @click="selectFilter(key)">{{ text }}</button>
                  <hr v-if="supplies.length">
                  <button v-for="[name, count] in supplies" :key="name" type="button" :aria-pressed="sup === name" @click="selectSupply(name)">{{ name }} <span class="muted">{{ count }}</span></button>
                </div></div>
            </div>
            <div class="sp-history-filters" role="group" aria-label="عرض الموردين">
              <button type="button" :aria-pressed="filter === 'all' && !sup" @click="selectFilter('all')"><span>الكل</span><small>{{ kpi.total }}</small></button>
              <button type="button" :aria-pressed="filter === 'owe'" @click="selectFilter('owe')"><span>مستحقات الموردين</span><small>{{ owedCount }}</small></button>
              <button type="button" :aria-pressed="filter === 'late'" @click="selectFilter('late')"><span>متأخر</span><small>{{ kpi.lateN }}</small></button>
            </div>
            <button v-if="selectedFilter" type="button" class="cl-chip sp-filter-chip" :aria-label="'إلغاء: ' + selectedFilter" @click="selectFilter('all')">{{ selectedFilter }}<Icon name="x" :size="13"/></button>
          </div>
          <div v-if="s.loading && !s.data" class="ws-loading">جارٍ التحميل…</div>
          <div v-else-if="s.error" class="cp-pad" role="alert">{{ s.error }}<button type="button" class="cl-link" @click="load">إعادة المحاولة</button></div>
          <div v-else ref="directory" class="c4-directory-list" @keydown.up.prevent="moveFocus" @keydown.down.prevent="moveFocus">
            <div v-if="!shown.length" class="cl-empty">{{ all.length ? 'لا موردين يطابقون البحث أو التصفية.' : 'لا موردين بعد. أضف أول مورد.' }}</div>
            <a v-for="x in shown" :key="x.name" :href="supplierUrl(x.name)" :data-supplier="x.name" class="r3-ci" :class="{on: sel === x.name, off: x.disabled}" :aria-current="sel === x.name ? 'true' : null" @click.exact.prevent="open(x.name, false, true)">
              <img v-if="x.image" :src="x.image" class="ns-mini" alt="" loading="lazy"><Avatar v-else :name="x.supplier_name" :size="36"/>
              <span class="t"><b :title="x.supplier_name">{{ x.supplier_name }}</b><small>{{ x.atelier_supplies || 'مورد' }}</small></span>
              <span class="v"><b :class="x.owe > 0.005 ? 'bad' : 'ok'">{{ x.owe > 0.005 ? money(x.owe) : 'خالص' }}</b>
                <small :class="{warn: x.late}">{{ x.disabled ? 'موقوف' : x.late ? 'متأخر ' + x.late + ' يومًا' : lastWord(x.last) }}</small></span>
            </a>
          </div>
        </aside>
        <div class="r3-dp">
          <section v-if="!sel && s.data" class="c4-ov sp-overview" aria-label="نظرة عامة على الموردين">
            <div class="cp-card cp-sc c4-ovc"><h3>علينا للموردين</h3>
              <button type="button" class="c4-debt" @click="filterOverview('owe')"><b class="bad">{{ money(kpi.owe) }}</b><small>الموردون {{ owedCount }} · الفواتير المفتوحة {{ kpi.invoices }}</small></button></div>
            <div class="cp-card cp-sc c4-ovc"><h3>يستحق هذا الأسبوع</h3><b class="sp-summary-num">{{ money(week.amount) }}</b><div class="muted">{{ week.who.join('، ') || 'لا شيء يستحق' }}</div></div>
            <div class="cp-card cp-sc c4-ovc"><h3>متأخر الدفع</h3>
              <button type="button" class="c4-debt" @click="filterOverview('late')"><b class="bad">{{ money(kpi.late) }}</b><small>{{ kpi.lateN ? 'عرض الموردين المتأخرين' : 'لا مستحقات متأخرة' }}</small></button></div>
            <div class="cp-card cp-sc c4-ovc"><h3>مشتريات هذا الشهر</h3><b class="sp-summary-num">{{ money(kpi.month) }}</b><div class="muted">{{ change(kpi.month, s.data.prev_month) }}</div></div>
          </section>
          <div v-else-if="sel" class="cp">
            <button v-if="d" type="button" class="cl-btn c4-directory-back" aria-label="العودة إلى الموردين" @click="closeSupplier"><Icon name="back" :size="16"/>دليل الموردين</button>
            <div v-if="!d" class="cp-card cp-pad">
              <div class="btn-row"><button type="button" class="cl-btn" @click="closeSupplier"><Icon name="back" :size="15"/>العودة إلى الموردين</button></div>
              <div v-if="err" role="alert">{{ err }} <button type="button" class="cl-link" @click="open(sel, false, true)">إعادة المحاولة</button></div>
              <span v-else class="muted" role="status">جارٍ التحميل…</span>
            </div>
            <template v-else>
              <header class="cp-card cp-head">
                <div class="c4-banner sp-banner">
                  <div class="c4-identity">
                    <button type="button" class="cl-btn icon ghost cp-back" aria-label="العودة إلى الموردين" @click="closeSupplier"><Icon name="back" :size="16"/></button>
                    <button type="button" class="c4-avatar ns-face" :disabled="!d.can_edit" title="تعديل الصورة والبيانات" @click="edit()"><img v-if="d.image" :src="d.image" alt="صورة الملف"><span v-else>{{ initials(d.supplier_name) }}</span></button>
                    <div class="cp-id">
                      <h2 ref="title" tabindex="-1">{{ d.supplier_name }}</h2>
                      <div class="c4-sub"><span>{{ d.supplies || 'مورد' }}</span><span v-if="d.disabled">موقوف</span></div>
                      <div v-if="d.phone" class="cl-pop-host">
                        <button type="button" class="c4-phone" :aria-expanded="menu === 'phone'" @click.stop="toggleMenu('phone')"><Icon name="phone" :size="14"/><bdi dir="ltr">{{ d.phone }}</bdi><Icon name="down" :size="12"/></button>
                        <div v-if="menu === 'phone'" class="cl-pop cl-menu c4-phmenu" data-guide-window="contact-menu" @click.stop>
                          <a :href="'tel:' + d.phone" @click="closeMenus"><Icon name="phone" :size="15"/>اتصال</a>
                          <a v-if="waLink(d.phone)" target="_blank" rel="noopener" :href="waLink(d.phone)" @click="closeMenus"><Icon name="msg" :size="15"/>واتساب</a>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div class="c4-bal">
                    <div v-if="d.owe > 0.005" class="c4-big c4-owed"><small>علينا للمورد</small>{{ money(d.owe) }}</div>
                    <div v-else class="c4-big c4-settled">الحساب خالص</div>
                    <div v-if="openInvoices.length" class="c4-why">
                      <span v-if="overdue > 0.005">متأخر <b class="c4-owed">{{ money(overdue) }}</b></span>
                      <span v-if="nextDue">الاستحقاق القادم <b>{{ date(nextDue.due_date) }} · <span class="sp-money">{{ money(nextDue.outstanding_amount) }}</span></b></span>
                      <span v-if="!nextDue && overdue <= 0.005">الفواتير المفتوحة {{ openInvoices.length }}</span>
                    </div>
                  </div>
                </div>
                <div class="cp-acts btn-row" role="group" aria-label="إجراءات ملف المورد">
                  <button v-if="oldest && state.boot.can.payment" type="button" class="cl-btn primary" @click="payInvoice(oldest)"><Icon name="wallet" :size="15"/>دفعت له</button>
                  <button type="button" class="cl-btn" @click="newInvoice(null)"><Icon name="file" :size="15"/>فاتورة مورد</button>
                  <button v-if="state.boot.can.expense" type="button" class="cl-btn sp-po-direct" @click="newPO"><Icon name="plus" :size="15"/>أمر شراء</button>
                  <a v-if="d.can_statement" class="cl-btn" target="_blank" rel="noopener" :href="supplierStatement(d.name)">كشف الحساب</a>
                  <div class="cl-pop-host c4-profile-more">
                    <button type="button" class="cl-btn icon" aria-label="خيارات المورد" :aria-expanded="menu === 'profile'" @click.stop="toggleMenu('profile')"><Icon name="more" :size="18"/></button>
                    <div v-if="menu === 'profile'" class="cl-pop cl-menu mx-pop" data-guide-window="supplier-actions" @click.stop>
                      <button v-if="state.boot.can.expense" type="button" class="sp-po-menu" @click="closeMenus(); newPO()">أمر شراء</button>
                      <button v-if="d.can_edit" type="button" @click="edit"><Icon name="edit" :size="16"/>تعديل بيانات المورد</button>
                      <button v-if="state.boot.role === 'manager'" type="button" class="tm-pop-row mx-row" @click="closeMenus(); state.sheet = {type: 'opening', party_type: 'Supplier', party: d.name, title: d.supplier_name || d.name}"><Icon name="wallet" :size="16"/><span class="mx-t"><b>دين سابق</b><small>ما علينا له من قبل استعمال البرنامج</small></span></button>
                      <div v-if="d.can_edit" class="mx-foot"><button type="button" class="tm-pop-row mx-row" :class="{'tm3-danger': !d.disabled}" @click="toggleDisabled"><Icon name="x" :size="16"/><span class="mx-t"><b>{{ d.disabled ? 'إعادة تفعيل المورد' : 'إيقاف المورد' }}</b><small>{{ d.disabled ? 'يعود إلى القوائم' : 'يختفي من القوائم ومن الشراء، وتبقى تعاملاته' }}</small></span></button></div>
                    </div>
                  </div>
                </div>
              </header>
              <div v-if="err && !form" class="alert error" role="alert">{{ err }}</div>
          <div class="cp-2col">
            <div class="cp-main">
              <section class="cp-card cp-hist sp-record" aria-label="التعاملات">
                <div class="cp-hist-head"><h2>التعاملات</h2><div class="sp-history-filters" role="group" aria-label="عرض التعاملات">
                  <button v-for="[key, text, count] in historyFilters" :key="key" type="button" :aria-label="count === null ? text : text + ' ' + count" :aria-pressed="hf === key" @click="closeMenus(); hf = key"><span>{{ text }}</span><small v-if="count !== null" aria-hidden="true">{{ count }}</small></button>
                </div></div>
                <div v-if="hf === 'payments'" class="cp-tbl-wrap">
                  <div v-if="!d.payments.length" class="muted cp-pad">لا دفعات مسجّلة لهذا المورد.</div>
                  <table v-else class="cl-table cp-tbl c4-tbl sp-pays" aria-label="دفعات المورد">
                    <thead><tr><th scope="col">التاريخ</th><th scope="col">الدفعة</th><th scope="col">الفاتورة</th><th scope="col">الطريقة</th><th scope="col">المبلغ</th><th v-if="state.boot.role === 'manager'" scope="col"><span class="sr-only">الإجراءات</span></th></tr></thead>
                    <tbody><tr v-for="p in d.payments" :key="p.name" class="sp-payment"><td data-label="التاريخ">{{ date(p.posting_date) }}</td>
                      <td data-label="الدفعة"><bdi>{{ p.name }}</bdi><small v-if="p.reference_no && p.reference_no !== '—'" class="cl-sub"><bdi>{{ p.reference_no }}</bdi></small></td>
                      <td data-label="الفاتورة"><template v-if="p.invoices?.length"><bdi v-for="doc in p.invoices" :key="doc.name" class="sp-pay-ref">{{ doc.bill_no || doc.name }}</bdi></template><span v-else class="muted">غير مخصّصة</span></td>
                      <td data-label="الطريقة">{{ state.boot.modes.find(m => m.value === p.mode_of_payment)?.label || p.mode_of_payment || '—' }}</td>
                      <td data-label="المبلغ">{{ money(p.paid_amount || p.amount || 0) }}</td>
                      <td v-if="state.boot.role === 'manager'" class="sp-action"><button type="button" class="cl-btn sm" :aria-expanded="purchaseMenu?.row.key === p.name" :aria-label="'خيارات الدفعة ' + p.name" @click.stop="togglePurchaseMenu({ kind: 'payment', key: p.name, ref: p.reference_no }, $event)"><Icon name="more" :size="16"/>إجراءات</button></td></tr></tbody>
                  </table>
                </div>
                <div v-else-if="!history.length" class="muted cp-pad">{{ hf === 'all' ? 'لا تعامل بعد. سجّل أمر شراء أو فاتورة مورد.' : hf === 'open' ? 'لا فواتير مفتوحة.' : hf === 'invoices' ? 'لا فواتير مسجّلة.' : 'لا أوامر شراء مسجّلة.' }}</div>
                <div v-else class="cp-tbl-wrap"><table class="cl-table cp-tbl c4-tbl sp-tbl" aria-label="فواتير المورد وأوامر الشراء">
                  <colgroup><col class="sp-label-col"><col class="sp-state-col"><col class="sp-date-col"><col class="sp-money-col"><col class="sp-money-col"><col class="sp-action-col"></colgroup>
                  <thead><tr><th scope="col">البيان</th><th scope="col">الحالة</th><th scope="col">{{ hf === 'open' ? 'الاستحقاق' : hf === 'po' ? 'موعد الاستلام' : 'الموعد' }}</th><th scope="col">المبلغ</th><th scope="col">الباقي</th><th scope="col"><span class="sr-only">إجراء</span></th></tr></thead>
                  <tbody><tr v-for="x in history" :key="x.kind + x.key" class="sp-activity">
                    <th scope="row"><b>{{ x.what }}</b><span class="cl-sub">{{ x.kind === 'inv' ? 'فاتورة' : 'أمر شراء' }} <bdi>{{ x.ref || x.key }}</bdi> · {{ date(x.date) }}</span>
                      <a v-if="x.order" :href="'/atelier/?card=' + encodeURIComponent(x.order)" @click.exact.prevent="go('/?card=' + encodeURIComponent(x.order))" class="cp-final">{{ x.order_title || x.order }}</a></th>
                    <td><span class="sp-state" :class="x.kind === 'po' ? (x.src.per_billed >= 100 ? 'ok' : 'warn') : x.left <= 0.005 ? 'ok' : x.late ? 'bad' : 'current'">{{ x.kind === 'po' ? (x.src.per_billed >= 100 ? 'مفوتر' : x.src.per_billed > 0 ? 'مفوتر جزئيًا' : 'بانتظار الفاتورة') : x.left <= 0.005 ? 'مدفوعة' : x.late ? 'متأخرة ' + x.late + ' يومًا' : 'مفتوحة' }}</span></td>
                    <td :data-label="x.kind === 'po' ? 'موعد الاستلام' : 'الاستحقاق'"><template v-if="x.due && (x.kind === 'po' || x.left > 0.005)"><span v-if="x.kind === 'po'" class="sp-receive muted">استلام </span>{{ date(x.due) }}</template><span v-else class="muted">—</span></td>
                    <td data-label="المبلغ"><bdi>{{ fig(x.amount) }}</bdi></td>
                    <td data-label="الباقي"><bdi v-if="x.left > 0.005" class="bad">{{ fig(x.left) }}</bdi><span v-else-if="x.kind === 'inv'" class="ok">مدفوع</span><span v-else class="muted">—</span></td>
                    <td class="sp-action" :class="{'sp-action-empty': x.kind === 'inv' && x.left <= 0.005 && state.boot.role !== 'manager'}">
                      <div class="btn-row sp-act-row">
                        <button v-if="x.kind === 'inv' && x.left > 0.005 && state.boot.can.payment" type="button" class="cl-btn sm" :aria-label="'دفع فاتورة ' + (x.ref || x.key)" @click="payInvoice(x.src)">دفع</button>
                        <button v-if="x.kind === 'po' && x.src.per_billed < 100" type="button" class="cl-btn sm" @click="newInvoice(x.src)">{{ x.src.stock ? 'استلمت السلعة' : 'سجّل فاتورته' }}</button>
                        <button v-if="state.boot.role === 'manager'" type="button" class="cl-btn sm sp-row-options" :aria-label="(x.kind === 'inv' ? 'خيارات الفاتورة ' : 'خيارات أمر الشراء ') + (x.ref || x.key)" :aria-expanded="purchaseMenu?.row.key === x.key"
                          :aria-controls="purchaseMenu?.row.key === x.key ? 'sp-purchase-actions' : null" @click.stop="togglePurchaseMenu(x, $event)"><Icon name="more" :size="16"/><span>إجراءات</span></button>
                      </div>
                    </td>
                  </tr></tbody></table></div>
              </section>
            </div>
            <aside class="cp-side">
              <div class="c4-info">
                <section class="cp-card cp-sc sp-contact"><h3>بيانات المورد<button v-if="d.can_edit" type="button" class="cl-link" @click="edit">تعديل</button></h3>
                  <div v-if="d.supplies" class="cp-kv"><span>المشتريات</span><b><bdi>{{ d.supplies }}</bdi></b></div>
                  <div v-if="d.email" class="cp-kv"><span>البريد</span><b><bdi dir="ltr">{{ d.email }}</bdi></b></div>
                  <div v-if="d.address" class="cp-kv"><span>العنوان</span><b><bdi>{{ d.address }}</bdi></b></div>
                  <div v-if="d.tax_id" class="cp-kv"><span>NIF</span><b><bdi dir="ltr">{{ d.tax_id }}</bdi></b></div>
                  <div v-if="d.rc" class="cp-kv"><span>RC</span><b><bdi dir="ltr">{{ d.rc }}</bdi></b></div>
                  <div v-if="selectedRow && selectedRow.last" class="cp-kv"><span>آخر شراء</span><b>{{ date(selectedRow.last) }}</b></div>
                  <div v-if="d.note" class="cp-kv"><span>ملاحظة</span><b><bdi>{{ d.note }}</bdi></b></div>
                  <div v-if="!d.supplies && !d.email && !d.address && !d.tax_id && !d.rc && !d.note && !selectedRow?.last" class="muted cp-small">لا بيانات إضافية.</div>
                </section>
                <section class="cp-card cp-sc"><h3>هذا العام</h3>
                  <div class="cp-kv"><span>اشترينا</span><b>{{ money(d.year_bought || 0) }}</b></div>
                  <div class="cp-kv"><span>دفعنا</span><b>{{ money(d.year_paid || 0) }}</b></div>
                  <div class="cp-kv"><span>أوامر مفتوحة</span><b>{{ openPOs }}</b></div></section>
                <details class="cp-card cp-sc"><summary>ملفات المورد · {{d.documents?.length||0}}</summary>
                <label v-if="d.can_edit" class="cl-btn">إرفاق مستند<input class="sr-only" type="file" @change="attachSupplier"></label>
                <div v-for="file in d.documents" class="ns-price"><a :href="file.file_url" target="_blank" rel="noopener">{{file.file_name}}</a><small> · {{date(file.creation.slice(0,10))}}</small></div></details>
                <details class="cp-card cp-sc" v-if="d.recent_prices?.length"><summary>آخر أسعار الشراء</summary><div class="ns-price" v-for="x in d.recent_prices"><b>{{x.item_name}}</b><div>{{money(x.rate)}} / {{x.uom}} · {{date(x.posting_date)}}</div><small v-if="x.previous>0">السابق {{money(x.previous)}} · {{x.rate===x.previous?'ثابت':(x.rate>x.previous?'ارتفاع ':'انخفاض ')+Math.abs((x.rate/x.previous-1)*100).toFixed(1)+'٪'}}</small></div></details>
                <section class="cp-card cp-sc"><h3>ما اشتريناه منه</h3>
                  <div v-for="x in d.items.slice(0, 8)" :key="x.what" class="cp-kv"><span>{{ x.what }}</span><b>{{ money(x.amount) }}</b></div>
                  <div v-if="!d.items.length" class="muted cp-small">لا مشتريات مفوترة بعد.</div></section>
              </div>
            </aside>
          </div>
            </template>
          </div>
        </div>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="purchaseMenu" :key="purchaseMenu.row.key" ref="purchaseActions" id="sp-purchase-actions" class="cl-menu sp-invoice-menu" role="group" aria-label="إجراءات التعامل" @click.stop @keydown.esc.stop.prevent="dismissPurchaseMenu">
        <button v-if="purchaseMenu.row.kind !== 'payment'" type="button" @click="editPurchase(purchaseMenu.row)"><Icon name="edit" :size="16"/>{{ purchaseMenu.row.kind === 'po' ? 'تعديل أمر الشراء' : 'تعديل الفاتورة' }}</button>
        <button type="button" class="tm3-danger" @click="cancelPurchase(purchaseMenu.row)"><Icon name="x" :size="16"/>{{ purchaseMenu.row.kind === 'po' ? 'إلغاء أمر الشراء' : purchaseMenu.row.kind === 'payment' ? 'إلغاء الدفعة' : 'إلغاء الفاتورة' }}</button>
      </div>
    </Teleport>
    <dialog v-if="form" ref="editor" class="sp-editor form2 aligned-form dialog-surface" :class="{compact: form.kind !== 'edit', wide: form.kind !== 'edit'}" aria-labelledby="sp-editor-title" :data-guide-window="form.kind === 'po' ? 'purchase-order' : form.kind === 'inv' ? 'purchase-invoice' : 'sp-editor-title'" @cancel.prevent="closeEditor" @click.self="closeEditor">
      <header class="sp-fh sh-head">
        <span class="pay-icon" aria-hidden="true"><Icon name="factory" :size="19"/></span>
        <div class="sp-fh-t"><h2 id="sp-editor-title">{{ form.kind === 'edit' ? (form.name ? 'تعديل المورد' : 'مورد جديد') : form.kind === 'po' ? (form.original ? 'تعديل أمر الشراء' : 'أمر شراء جديد') : form.original ? 'تعديل فاتورة المورد' : form.receive ? 'استلام أمر الشراء ' + form.receive : 'فاتورة مورد' }}</h2>
          <span v-if="form.kind !== 'edit'" class="sp-fh-sub">{{ d.supplier_name }}<template v-if="form.original"> · <bdi>{{ form.original }}</bdi></template></span></div>
        <button type="button" class="cl-btn icon ghost" :disabled="!!busy" aria-label="إغلاق" @click="closeEditor"><Icon name="x" :size="18"/></button>
      </header>
      <div v-if="err" class="alert error" role="alert">{{ err }}</div>
      <form v-if="form.kind === 'edit'" class="sp-form form2i sp-form-active" @submit.prevent="saveSupplier">
        <PartyPhoto :form="form"/><div class="sp-sec"><span class="sp-st">الأساسي</span><div class="sp-grid">
          <label class="cl-fgroup sp-wide"><span>الاسم</span><input class="input" v-model="form.supplier_name" required autofocus placeholder="مثلًا: ADS"></label>
          <label class="cl-fgroup sp-wide"><span>ما نشتريه منه</span><input class="input" v-model="form.supplies" placeholder="باش، أوتوكولون، حبر…"></label></div></div>
        <div class="sp-sec"><span class="sp-st">الاتصال</span><div class="sp-grid">
          <label class="cl-fgroup"><span>الهاتف</span><input class="input" v-model="form.phone" dir="ltr" inputmode="tel" placeholder="0555 00 00 00"></label>
          <label class="cl-fgroup"><span>البريد</span><input class="input" v-model="form.email" dir="ltr" type="email"></label>
          <label class="cl-fgroup sp-wide"><span>العنوان</span><input class="input" v-model="form.address"></label></div></div>
        <details class="sp-sec"><summary class="sp-st">بيانات الفوترة الاختيارية</summary><div class="sp-grid">
          <label class="cl-fgroup"><span>التعريف الجبائي NIF</span><input class="input" v-model="form.tax_id" dir="ltr"></label>
          <label class="cl-fgroup"><span>السجل التجاري RC</span><input class="input" v-model="form.rc" dir="ltr"></label></div></details>
        <div class="sp-sec"><div class="sp-grid"><label class="cl-fgroup sp-wide"><span>ملاحظة</span><textarea class="input" rows="2" v-model="form.note" placeholder="شروط الدفع، أوقات التوصيل…"></textarea></label></div></div>
        <div class="sp-ft sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy === 'save' || !form.supplier_name.trim()">حفظ المورد</button><button type="button" class="cl-btn" :disabled="!!busy" @click="closeEditor">إلغاء</button></div>
      </form>

      <form v-else-if="form.kind === 'po'" class="cp-form sp-form-active" @submit.prevent="savePO">
        <div class="cp-form-grid">
          <div v-if="!form.original && !form.receive && !form.purchase_order" class="cl-fgroup"><span>ماذا اشتريت</span><div class="pay-methods" role="group" aria-label="ماذا اشتريت"><button type="button" :aria-pressed="form.mode === 'mat'" @click="setMode('mat')">مواد تدخل المخزون</button><button type="button" :aria-pressed="form.mode === 'svc'" @click="setMode('svc')">خدمة أو مصروف</button></div></div>
          <template v-if="form.mode === 'mat'">
            <label class="cl-fgroup"><span>موعد الاستلام</span><input class="input" type="date" v-model="form.schedule_date"></label>
            <div v-for="(l, k) in form.lines" :key="k" class="cl-fgroup sp-mat"><span>المادة {{ form.lines.length > 1 ? k + 1 : '' }}</span>
            <MatLine :line="l" :mats="mats" :supplier="d.name" :removable="matCanRemove(form.lines, l)" :reload="() => loadMats(true)" @remove="matRemoveLine(form.lines, k)" /></div>
          <div v-if="!form.receive" class="cl-fgroup"><span></span><div class="sp-mat-links"><button type="button" class="cl-link" @click="form.lines.push(newLine())">+ مادة أخرى</button><button type="button" class="cl-link" @click="form.lines.push(newLine({ create: matNewCreate('') }))">+ مادة جديدة (ليست في المخزون بعد)</button></div></div>
            <div class="cl-fgroup"><span>ملخّص الأمر</span><dl class="pay-summary"><div class="pay-result"><dt>المجموع</dt><dd>{{ money(matTotal) }}</dd></div></dl></div>
            <div class="cl-fgroup"><span>لا يتغير المخزون الآن</span><div class="sp-in wait">الأمر وعد بالشراء فقط. حين تصل السلعة اضغط «استلمت السلعة» في سطر الأمر، فتدخل الكمية إلى المخزون ويُسجَّل الدين.</div></div>
          </template>
          <template v-else>
            <label class="cl-fgroup"><span>ما نطلبه *</span><BuyField v-model="form.description" :supplier="d.name" autofocus placeholder="اكتب أو اختر مما اشتريناه منه" @pick="usedBuy" /></label>
            <label class="cl-fgroup"><span>المبلغ *</span><div class="pay-amount"><input data-amount inputmode="text" class="input num" v-model="form.amount"><span class="pay-currency" aria-hidden="true">دج</span></div></label>
            <label class="cl-fgroup"><span>موعد الاستلام</span><input class="input" type="date" v-model="form.schedule_date"></label>
            <label class="cl-fgroup"><span>لأي طلب (تُحسب في ربحه)</span><select class="input" v-model="form.order"><option value="">بدون طلب</option><option v-for="o in customerOrders" :key="o.name" :value="o.name">{{ (o.atelier_subject || o.name) + ' — ' + o.customer_name }}</option></select></label>
          </template>
          <label v-if="form.original" class="cl-fgroup"><span>سبب التصحيح *</span><input class="input" maxlength="140" required v-model="form.reason"></label>
        </div>
        <div class="sp-ft sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy === 'po' || (form.mode === 'mat' ? !(matTotal > 0) : !form.description.trim() || !(moneyValue(form.amount) >= 0.005))">{{ form.original ? 'حفظ التعديل' : 'إرسال أمر الشراء' }}</button><button type="button" class="cl-btn" :disabled="!!busy" @click="closeEditor">إلغاء</button></div>
      </form>
      <form v-else class="cp-form sp-form-active" @submit.prevent="saveInvoice">
        <div class="cp-form-grid">
          <div v-if="!form.original && !form.receive && !form.purchase_order" class="cl-fgroup"><span>ماذا اشتريت</span><div class="pay-methods" role="group" aria-label="ماذا اشتريت"><button type="button" :aria-pressed="form.mode === 'mat'" @click="setMode('mat')">مواد تدخل المخزون</button><button type="button" :aria-pressed="form.mode === 'svc'" @click="setMode('svc')">خدمة أو مصروف</button></div></div>
          <template v-if="form.mode === 'mat'">
            <label class="cl-fgroup"><span>رقم فاتورته</span><input class="input" v-model="form.bill_no" dir="ltr"></label>
            <label class="cl-fgroup"><span>{{ form.receive ? 'تاريخ الاستلام' : 'التاريخ' }}</span><input class="input" type="date" v-model="form.date"></label>
            <div v-for="(l, k) in form.lines" :key="k" class="cl-fgroup sp-mat"><span>المادة {{ form.lines.length > 1 ? k + 1 : '' }}</span>
            <MatLine :line="l" :mats="mats" :supplier="d.name" :price-locked="form.price_locked" :removable="form.receive ? form.lines.length > 1 : matCanRemove(form.lines, l)" :reload="() => loadMats(true)" @remove="matRemoveLine(form.lines, k)" /></div>
          <div v-if="!form.receive" class="cl-fgroup"><span></span><div class="sp-mat-links"><button type="button" class="cl-link" @click="form.lines.push(newLine())">+ مادة أخرى</button><button type="button" class="cl-link" @click="form.lines.push(newLine({ create: matNewCreate('') }))">+ مادة جديدة (ليست في المخزون بعد)</button></div></div>
            <div class="cl-fgroup"><span>TVA كما تظهر في فاتورة المورد</span><div class="pay-methods three-options" role="group" aria-label="TVA على فاتورة المورد"><button v-for="t in [0, 9, 19]" :key="t" type="button" :aria-pressed="+form.tva === t" @click="form.tva = t">{{ t ? t + '%' : 'بلا' }}</button></div></div>
            <div class="cl-fgroup"><span>ملخّص الفاتورة</span><dl class="pay-summary"><template v-if="+form.tva"><div><dt>خارج الرسم</dt><dd>{{ money(matNet) }}</dd></div><div><dt>TVA {{ form.tva }}%</dt><dd>{{ money(matTax) }}</dd></div></template><div class="pay-result"><dt>{{ +form.tva ? 'المجموع مع الرسم' : 'المجموع' }}</dt><dd>{{ money(matTotal) }}</dd></div></dl></div>
            <div v-if="stockIn.length" class="cl-fgroup"><span>يدخل المخزون عند التسجيل</span><div class="sp-in"><ul><li v-for="x in stockIn" :key="x.key"><b dir="auto">{{ x.name }}</b><span><bdi dir="ltr">{{ x.add }}</bdi> {{ x.unit }}<template v-if="x.equivalent"> ({{ x.equivalent }})</template>{{ x.left }}</span></li></ul></div></div>
          </template>
          <template v-else>
            <template v-if="!form.purchase_order">
              <label class="cl-fgroup"><span>البيان *</span><BuyField v-model="form.description" :supplier="d.name" autofocus @pick="usedBuy($event); usedBuyAccount($event)" /></label>
              <label class="cl-fgroup"><span>المبلغ *</span><div class="pay-amount"><input data-amount inputmode="text" class="input num" v-model="form.amount"><span class="pay-currency" aria-hidden="true">دج</span></div></label>
              <label class="cl-fgroup"><span>لأي طلب (اختياري)</span><select class="input" v-model="form.order" :disabled="form.allocated_print"><option value="">بدون طلب</option><option v-for="o in customerOrders" :key="o.name" :value="o.name">{{ (o.atelier_subject || o.name) + ' — ' + o.customer_name }}</option></select></label>
            </template>
            <template v-else>
              <div class="cl-fgroup"><span>أمر الشراء</span><span class="muted">{{ form.description }}<template v-if="!form.original"> · {{ money(form.amount) }}</template></span></div>
              <label v-if="form.original" class="cl-fgroup"><span>المبلغ *</span><div class="pay-amount"><input data-amount inputmode="text" class="input num" v-model="form.amount" :readonly="form.price_locked"><span class="pay-currency" aria-hidden="true">دج</span></div></label>
            </template>
              <label v-if="form.order && !form.original" class="cl-fgroup"><span>نوع تكلفة المورد</span>
                <select class="input" v-model="form.cost_scope" @change="form.print_lines=[]"><option value="">اختر نوع التكلفة</option><option value="print">فاتورة بنود طباعة</option><option value="other">مصروف آخر للطلب</option></select>
              </label>
              <p v-if="form.cost_scope==='print' && !invoicePrintLines.length" class="muted">لا توجد بنود طباعة مفتوحة لهذا المورد في الطلب.</p>
              <fieldset v-if="form.cost_scope==='print' && invoicePrintLines.length" class="cl-fgroup">
                <legend>بنود الطباعة التي تغطيها الفاتورة</legend>
                <label v-for="line in invoicePrintLines" :key="line.id"><input type="checkbox" v-model="form.print_lines" :value="line.id" :disabled="form.purchase_order && form.print_lines.length>0 && !form.print_lines.includes(line.id)"> {{ line.label }}</label>
              </fieldset>
            <label class="cl-fgroup"><span>رقم فاتورة المورد</span><input class="input" v-model="form.bill_no" dir="ltr" :autofocus="!!form.purchase_order"></label>
            <div v-if="!form.purchase_order && d.accounts.length" class="cl-fgroup"><span>يُحسب في التقارير تحت</span>
              <select v-if="form.pick_account" class="input" v-model="form.account"><option value="">المصاريف العامة</option><option v-for="a in d.accounts" :key="a.name" :value="a.name">{{ a.account_name }}</option></select>
              <p v-else class="stk-payres sp-acc"><b>{{ fixedAccount()?.account_name || 'المصاريف العامة' }}</b><span v-if="form.account && form.account === d.last_account" class="muted"> · آخر نوع استُعمل مع هذا المورد</span> <button type="button" class="cl-link" @click="form.pick_account = true">تغيير</button></p></div>
          </template>
          <p v-if="form.price_locked" class="muted sp-mat-notice">السعر معتمد في أمر الشراء. لتصحيحه، ألغِ الفاتورة ثم عدّل أمر الشراء.</p>
          <div class="cl-fgroup sp-pay-first"><span>دفعت الآن</span><div class="pay-amount"><input data-amount inputmode="text" class="input num" v-model="form.paid" placeholder="0"><span class="pay-currency" aria-hidden="true">دج</span></div></div>
          <div class="cl-fgroup"><span>الطريقة</span><div class="pay-methods" role="group" aria-label="طريقة الدفع"><button type="button" :aria-pressed="!(payAmount > 0)" @click="form.paid = ''; form.pay_mode = ''">آجل</button><button v-for="m in state.boot.modes.filter((x) => x.value !== 'Cheque')" :key="m.value" type="button" :aria-pressed="payAmount > 0 && form.pay_mode === m.value" @click="pickPayMode(m.value)">{{ m.label }}</button></div></div>
          <div class="cl-fgroup"><span>أثر الدفع</span><p class="stk-payres"><template v-if="payAmount > 0">يخرج <b>{{ money(payAmount) }}</b></template><template v-else>لا يخرج شيء الآن</template><template v-if="invTotal - payAmount > 0.005"> · يبقى دين للمورد <b class="warn">{{ money(invTotal - payAmount) }}</b></template><template v-else-if="payAmount > 0"> · لا يبقى دين</template></p></div>
          <label v-if="invTotal - payAmount > 0.005" class="cl-fgroup"><span>يُدفع قبل (اختياري)</span><input class="input" type="date" v-model="form.due_date"></label>
          <div v-if="form.original" class="cl-fgroup"><span>أثر التصحيح</span><p class="stk-payres">يُلغى القيد الأصلي ويُحفظ قيد مصحّح مرتبط به.</p></div>
          <label v-if="form.original" class="cl-fgroup"><span>سبب التصحيح *</span><input class="input" maxlength="140" required v-model="form.reason"></label>
        </div>
        <div class="sp-ft sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy === 'inv' || (form.mode === 'mat' ? !(matTotal > 0) : (!form.purchase_order && !form.description.trim()) || ((!form.purchase_order || form.original) && !(moneyValue(form.amount) >= 0.005)))">{{ form.original ? 'حفظ التعديل' : form.receive ? 'تسجيل الاستلام' : 'تسجيل الفاتورة' }}</button><button type="button" class="cl-btn" :disabled="!!busy" @click="closeEditor">إلغاء</button></div>
      </form>
    </dialog>
  </div>`,
};

// ------------------------------------------------------------------ team (/atelier/team)
const RoleOptions = {
  setup() { return { state }; },
  template: `<datalist id="role-list"><option v-for="r in state.boot.lists.roles" :key="r.name" :value="r.name"></option></datalist>`,
};
const TeamPage = {
  props: ["embedded"], components: { Icon, RoleOptions, get ListPicker() { return ListPicker; } },
  setup() {
    const rows = ref((state.boot.team_members || []).map((m) => ({ ...m })));
    const saving = ref(false), err = ref(null);
    if (!rows.value.length) rows.value.push({ name: "", role: "", user: "" });
    // logins to link to, picked from a list so an email can never be mistyped
    const accounts = ref([]);
    call("team_accounts").then((a) => (accounts.value = a)).catch(() => {});
    const missing = (r) => r.user && !accounts.value.some((a) => a.name === r.user);
    watch(() => state.boot.team_members, (v) => { rows.value = (v || []).map((m) => ({ ...m })); if (!rows.value.length) rows.value.push({ name: "", role: "", user: "" }); });
    const save = async () => {
      saving.value = true; err.value = null;
      try {
        const out = await call("save_team", { members: JSON.stringify(rows.value.filter((r) => r.name.trim())) }, true);
        state.boot.team_members = out; state.boot.team = out.map((m) => m.name);
        rows.value = out.map((m) => ({ ...m })); toast("حُفظ الفريق");
      } catch (e) { err.value = e.message; } finally { saving.value = false; }
    };
    const form = useSettingsForm("team", () => rows.value, () => { rows.value = (state.boot.team_members || []).map((m) => ({ ...m })); if (!rows.value.length) rows.value.push({ name: "", role: "", user: "" }); }, async () => { await save(); return !err.value; });
    return { state, rows, saving, err, save, t, accounts, missing, inSettings: !!form };
  },
  template: `
  <div :class="embedded ? '' : 'page'">
    <div v-if="!embedded" class="page-head"><div><h1>الفريق</h1><div class="sub">من يعمل في الورشة. تختار منهم أعضاء كل بطاقة.</div></div></div>
    <div class="card team-card">
      <div v-for="(r, i) in rows" :key="i" class="team-row">
        <input class="input" v-model="r.name" :aria-label="'الاسم ' + (i+1)" placeholder="الاسم">
        <ListPicker v-model="r.role" :list="state.boot.lists.roles || []" list-key="roles" noun="دور" title="أدوار الفريق" placeholder="الدور (مصمم، طابع…)"/>
        <select class="input" v-model="r.user" :aria-label="'حساب الدخول ' + (i+1)"><option value="">بلا حساب دخول</option>
          <option v-if="missing(r)" :value="r.user">{{ r.user }} (غير موجود)</option>
          <option v-for="a in accounts" :key="a.name" :value="a.name">{{ a.full_name }} — {{ a.name }}</option></select>
        <button type="button" class="cl-btn icon sm ghost danger" :aria-label="'حذف ' + (r.name || 'السطر')" @click="rows.splice(i, 1)"><Icon name="trash" :size="16"/></button>
      </div>
      <RoleOptions/>
      <div v-if="err" class="alert error" role="alert">{{ err }}</div>
      <div class="row" style="gap:8px"><button type="button" class="cl-link" @click="rows.push({name:'', role:'', user:''})">+ إضافة شخص</button><span class="spacer"></span>
        <button v-if="!inSettings" type="button" class="cl-btn primary" :disabled="saving" @click="save">{{ saving ? t('of_saving') : 'حفظ' }}</button></div>
    </div>
  </div>`,
};

const BoardSettings = {
  props: ["embedded", "only"], components: { Icon, TeamPage },
  setup(props) {
    const { s, load } = useLoad(() => call("board2"));
    onMounted(load);
    const tab = ref(props.only || "columns"), cols = ref([]), labels = ref([]), statuses = ref([]), moves = reactive({}), removed = ref([]), saving = ref(false), err = ref(null);
    const fill = (v) => { cols.value = v.config.columns.map((c) => ({ ...c })); labels.value = v.config.labels.map((l) => ({ ...l })); statuses.value = (v.config.statuses || []).map((l) => ({ ...l })); removed.value = []; };
    watch(() => s.data, (v) => { if (v) { fill(v); nextTick(() => boardForm?.clean()); } });
    const count = (id) => (s.data?.cards || []).filter((c) => c.column === id).length;
    const lcount = (id) => (s.data?.cards || []).filter((c) => c.labels.includes(id) || (c.status || []).includes(id)).length;
    const up = (l, i, dir) => { const j = i + dir; if (j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; };
    const delCol = (i) => { const c = cols.value[i]; if (c.id && count(c.id)) { removed.value.push(c); moves[c.id] = cols.value.find((x) => x.id !== c.id && !x.deliver)?.id; } cols.value.splice(i, 1); };
    const setDeliver = (c) => cols.value.forEach((x) => (x.deliver = x === c ? (x.deliver ? 0 : 1) : 0));
    const save = async () => {
      saving.value = true; err.value = null;
      try {
        await call("save_board", { config: JSON.stringify({ columns: cols.value, labels: labels.value, statuses: statuses.value }), moves: JSON.stringify(moves) }, true);
        toast("حُفظ التخصيص"); await load(); state.rev++;
      } catch (e) { err.value = e.message; } finally { saving.value = false; }
    };
    // calendar: daily limit and off days (getDay numbers), week shown from Saturday
    const cal = reactive({ day_limit: 5, off_days: [5] });
    watch(() => s.data?.calendar, (v) => v && Object.assign(cal, { day_limit: v.day_limit, off_days: [...v.off_days] }), { immediate: true });
    const CAL_DAYS = [6, 0, 1, 2, 3, 4, 5].map((i) => [i, WEEK[i]]);
    const flipOff = (i) => { cal.off_days = cal.off_days.includes(i) ? cal.off_days.filter((x) => x !== i) : [...cal.off_days, i]; };
    const saveCal = async () => {
      saving.value = true; err.value = null;
      try { const v = await call("save_calendar", { day_limit: cal.day_limit, off_days: JSON.stringify(cal.off_days) }, true); Object.assign(cal, v); toast("حُفظت إعدادات التقويم"); }
      catch (e) { err.value = e.message; } finally { saving.value = false; }
    };
    const inSettings = !!inject("stForms", null);
    const boardForm = props.only === "calendar"
      ? useSettingsForm("calendar", () => cal, () => { const v = s.data?.calendar; if (v) Object.assign(cal, { day_limit: v.day_limit, off_days: [...v.off_days] }); }, async () => { await saveCal(); return !err.value; })
      : props.only ? useSettingsForm("board:" + props.only, () => ({ c: cols.value, l: labels.value, s: statuses.value }), () => s.data && fill(s.data), async () => { await save(); return !err.value; }) : null;
    watch(() => s.data?.calendar, () => nextTick(() => props.only === "calendar" && boardForm?.clean()));
    const cOpen = ref(null); const shutC = () => (cOpen.value = null);
    onMounted(() => document.addEventListener("click", shutC)); onBeforeUnmount(() => document.removeEventListener("click", shutC));
    return { cOpen, inSettings, statuses, s, tab, cols, labels, moves, removed, saving, err, count, lcount, up, delCol, setDeliver, save, BOARD_COLORS, COVER_COLORS, labelStyle, go, cal, CAL_DAYS, flipOff, saveCal };
  },
  template: `
  <div class="page workspace-page board-settings-workspace">
    <div v-if="!embedded" class="bd-head"><div><h1>تخصيص اللوحة</h1><div class="sub">للمدير فقط. التغييرات تظهر للفريق مباشرة.</div></div>
      <button type="button" class="cl-btn" @click="go('/')">← العودة إلى الطلبات</button></div>
    <div v-if="!only || only === 'statuses'" class="cv-tabs" role="tablist" style="margin:12px 0 18px">
      <button v-for="tb in (only ? [['statuses','الحالات'],['labels','الوسوم']] : [['columns','الأعمدة'],['statuses','الحالات'],['labels','الوسوم'],['calendar','التقويم']])" :key="tb[0]" type="button" role="tab" class="bs-tab" :aria-selected="tab===tb[0]" @click="tab=tb[0]">{{ tb[1] }}</button></div>
    <div v-if="!s.data && tab !== 'team'" class="ws-loading">جارٍ التحميل…</div>
    <div v-else-if="tab === 'columns'" class="bs-list">
      <div v-for="(c, i) in cols" :key="c.id || i" class="bs-row">
        <span class="bs-move"><button type="button" class="cl-btn icon ghost sm" :aria-label="'تقديم ' + c.name" @click="up(cols, i, -1)"><Icon name="up" :size="16"/></button><button type="button" class="cl-btn icon ghost sm" :aria-label="'تأخير ' + c.name" @click="up(cols, i, 1)"><Icon name="down" :size="16"/></button></span>
        <input class="input" v-model="c.name" :aria-label="'اسم العمود ' + (i + 1)" placeholder="اسم العمود">
        <span class="bs-cdot"><button type="button" class="bs-cur" :style="{background: c.color}" :aria-label="'لون ' + c.name" :aria-expanded="cOpen === c" @click.stop="cOpen = cOpen === c ? null : c"></button>
          <span v-if="cOpen === c" class="bs-cpop" role="group" :aria-label="'لون ' + c.name" @click.stop><button v-for="col in BOARD_COLORS" :key="col" type="button" class="bs-sw" :style="{background: col}" :aria-pressed="c.color === col" :aria-label="col" @click="c.color = col; cOpen = null"></button></span></span>
        <label class="bs-deliver"><input type="checkbox" :checked="!!c.deliver" @change="setDeliver(c)">عمود التسليم</label>
        <label class="bs-limit">حدّ <input type="number" min="0" class="input" v-model.number="c.limit" :aria-label="'أقصى عدد بطاقات في ' + c.name" placeholder="∞"></label>
        <span class="m">{{ c.id ? count(c.id) + ' بطاقة' : 'جديد' }}</span>
        <button type="button" class="cl-btn icon ghost sm danger" :aria-label="'حذف ' + c.name" @click="delCol(i)"><Icon name="trash" :size="16"/></button>
      </div>
      <div v-for="r in removed" :key="r.id" class="bs-warn"><b>حذف «{{ r.name }}» وفيه {{ count(r.id) }} بطاقة</b> — تُنقل البطاقات إلى:
        <select class="input" v-model="moves[r.id]" style="width:auto"><option v-for="c in cols.filter(c => c.id && !c.deliver)" :key="c.id" :value="c.id">{{ c.name }}</option></select></div>
      <button type="button" class="bs-addrow" @click="cols.splice(cols.findIndex(c => c.deliver) >= 0 ? cols.findIndex(c => c.deliver) : cols.length, 0, {name: '', color: BOARD_COLORS[cols.length % BOARD_COLORS.length]})">+ إضافة عمود</button>
      <span class="m">نقل بطاقة إلى «عمود التسليم» يصدر بون التسليم والفاتورة تلقائيًا. عمود واحد فقط يحمل هذه الصفة.</span>
    </div>
    <div v-else-if="tab === 'statuses'" class="bs-list">

      <div v-for="(l, i) in statuses" :key="l.id || i" class="bs-row">
        <span class="bs-prev2"><i :style="{background: l.color}"></i>{{ l.name || 'حالة' }}</span>
        <input class="input" v-model="l.name" :aria-label="'اسم الحالة ' + (i + 1)" placeholder="اسم الحالة">
        <span class="bs-cdot"><button type="button" class="bs-cur" :style="{background: l.color}" :aria-label="'لون ' + l.name" :aria-expanded="cOpen === l" @click.stop="cOpen = cOpen === l ? null : l"></button>
          <span v-if="cOpen === l" class="bs-cpop" role="group" :aria-label="'لون ' + l.name" @click.stop><button v-for="col in COVER_COLORS.concat(BOARD_COLORS)" :key="col" type="button" class="bs-sw" :style="{background: col}" :aria-pressed="l.color === col" :aria-label="col" @click="l.color = col; cOpen = null"></button></span></span>
        <span class="m">{{ l.id ? lcount(l.id) + ' بطاقة' : 'جديدة' }}</span>
        <button type="button" class="cl-btn icon ghost sm danger" :aria-label="'حذف ' + l.name" @click="statuses.splice(i, 1)"><Icon name="trash" :size="16"/></button>
      </div>
      <button type="button" class="bs-addrow" @click="statuses.push({name: '', color: COVER_COLORS[statuses.length % COVER_COLORS.length]})">+ إضافة حالة</button>
    </div>
    <div v-else-if="tab === 'labels'" class="bs-list">
      <span class="m">الوسوم علامات صغيرة إضافية مثل «عاجل» و«مهم»، ويمكن وضع أكثر من وسم على البطاقة.</span>
      <div v-for="(l, i) in labels" :key="l.id || i" class="bs-row">
        <span class="bs-prev2"><i :style="{background: l.color}"></i>{{ l.name || 'وسم' }}</span>
        <input class="input" v-model="l.name" :aria-label="'اسم الوسم ' + (i + 1)" placeholder="اسم الوسم">
        <span class="bs-cdot"><button type="button" class="bs-cur" :style="{background: l.color}" :aria-label="'لون ' + l.name" :aria-expanded="cOpen === l" @click.stop="cOpen = cOpen === l ? null : l"></button>
          <span v-if="cOpen === l" class="bs-cpop" role="group" :aria-label="'لون ' + l.name" @click.stop><button v-for="col in BOARD_COLORS" :key="col" type="button" class="bs-sw" :style="{background: col}" :aria-pressed="l.color === col" :aria-label="col" @click="l.color = col; cOpen = null"></button></span></span>
        <span class="m">{{ l.id ? lcount(l.id) + ' بطاقة' : 'جديدة' }}</span>
        <button type="button" class="cl-btn icon ghost sm danger" :aria-label="'حذف ' + l.name" @click="labels.splice(i, 1)"><Icon name="trash" :size="16"/></button>
      </div>
      <button type="button" class="bs-addrow" @click="labels.push({name: '', color: BOARD_COLORS[labels.length % BOARD_COLORS.length]})">+ إضافة وسم</button>
    </div>
    <TeamPage v-else-if="tab === 'team'" embedded/>
    <div v-else-if="tab === 'calendar'" class="bs-list bs-cal">
      <label class="cl-fgroup" style="max-width:420px"><span>الحد اليومي للطلبات</span><div class="unit-wrap"><input class="input num" style="max-width:160px" v-model="cal.day_limit" inputmode="numeric"><span class="u">طلب</span></div>
        <span class="m">يصبح رقم اليوم برتقاليًا إذا تجاوزه. 0 لإلغاء التنبيه.</span></label>
      <div class="cl-fgroup"><span>أيام العطلة</span><div class="bs-days"><label v-for="d in CAL_DAYS" :key="d[0]" class="st2-check"><input type="checkbox" :checked="cal.off_days.includes(d[0])" @change="flipOff(d[0])"><span>{{ d[1] }}</span></label></div>
        <span class="m">تظهر رمادية في التقويم. الأسبوع يبدأ السبت.</span></div>
      <div v-if="err" class="alert error" role="alert">{{ err }}</div>
      <div v-if="!inSettings" class="row" style="justify-content:flex-end"><button type="button" class="cl-btn primary" :disabled="saving" @click="saveCal">{{ saving ? 'جارٍ الحفظ…' : 'حفظ' }}</button></div>
    </div>
    <template v-if="tab !== 'team' && tab !== 'calendar' && s.data">
      <div v-if="err" class="alert error" role="alert" style="margin-top:12px">{{ err }}</div>
      <div v-if="!inSettings" class="row" style="justify-content:flex-end;margin-top:16px"><button type="button" class="cl-btn primary" :disabled="saving" @click="save">{{ saving ? 'جارٍ الحفظ…' : 'حفظ' }}</button></div>
    </template>
  </div>`,
};

// ------------------------------------------------------------------ settings (/atelier/settings), manager only
// one save bar for all settings: each form says when it differs from what was loaded, and how to save or undo
function useSettingsForm(id, read, reset, save, own) {
  const reg = own || inject("stForms", null); if (!reg) return null;
  const snap = ref(JSON.stringify(read()));
  const form = reactive({ id, dirty: computed(() => JSON.stringify(read()) !== snap.value),
    clean: () => { snap.value = JSON.stringify(read()); },
    save: async () => { const ok = await save(); if (ok !== false) snap.value = JSON.stringify(read()); return ok !== false; },
    reset: async () => { await reset(); await nextTick(); snap.value = JSON.stringify(read()); } });
  onMounted(() => reg.set(id, form)); onBeforeUnmount(() => reg.delete(id));
  return form;
}
const SETTINGS_GROUPS = [
  ["المطبعة", [["profile", "printer", "بيانات المطبعة"], ["docs", "invoice", "الوثائق والضريبة"], ["setup", "check", "معالج التجهيز"]]],
  ["فريق العمل والطلبات", [["team", "users", "الفريق والحسابات"], ["columns", "grid", "أعمدة اللوحة"], ["statuses", "tag", "الحالات والوسوم"], ["calendar", "calendar", "التقويم"],
    ["prices", "tag", "الخدمات والأسعار"], ["lists", "grid", "القوائم"]]],
  ["المال", [["funds", "wallet", "الدفع والصناديق"], ["year", "calendar", "السنة المالية والإقفال"]]],
  ["النظام والبيانات", [["alerts", "bell", "التنبيهات"], ["mail", "invoice", "البريد"], ["openai", "settings", "OpenAI"], ["folders", "file", "المجلدات"], ["import", "file", "استيراد من Excel"], ["backup", "box", "النسخ الاحتياطي"]]],
];
// settings search: what people type, and where it lives
const SETTINGS_INDEX = [
  ["ذكاء اصطناعي مفتاح Open AI API", "openai", "مفتاح OpenAI"],
  ["اسم المطبعة الشعار logo", "profile", "الشعار والاسم"], ["العنوان المدينة الهاتف البريد email", "profile", "العنوان والاتصال"],
  ["RC السجل التجاري NIF الرقم الجبائي NIS AI المادة RIB الحساب البنكي", "profile", "البيانات القانونية"],
  ["TVA الضريبة نص أسفل الوثائق مهلة الدفع صلاحية Devis الوصف", "docs", "الوثائق والضريبة"],
  ["حساب دخول كلمة السر صلاحية مدير بائع مصمم طباعة الفريق أسماء", "team", "الفريق والحسابات"],
  ["أعمدة اللوحة عمود التسليم لون حد", "columns", "أعمدة اللوحة"], ["الحالات الوسوم En attente", "statuses", "الحالات والوسوم"],
  ["التقويم الحد اليومي العطلة الجمعة السبت", "calendar", "التقويم"], ["خدمة سعر الأفراد المؤسسات قائمة الأسعار", "prices", "الخدمات والأسعار"],
  ["وحدات البيع م² سم² قطعة تصنيفات الأوسام مواعيد التسليم أنواع التكلفة الأدوار", "lists", "القوائم"],
  ["صندوق الصندوق الصناديق طرق الدفع كاش بريدي موب CCP تحويل صك", "funds", "الدفع والصناديق"],
  ["رصيد افتتاحي الرصيد الافتتاحي", "funds", "الرصيد الافتتاحي"],
  ["معالج تجهيز المطبعة الخطوات", "setup", "تجهيز المطبعة"],
  ["السنة المالية الإقفال إغلاق السنة الميزانية", "year", "السنة المالية والإقفال"],
  ["استيراد Excel نقل العملاء الموردين المواد الأسعار ديون سابقة", "import", "استيراد من Excel"], ["التنبيهات الجرس إسناد ذكر المواعيد", "alerts", "التنبيهات"], ["البريد SMTP رسالة تجريبية", "mail", "البريد"],
  ["المجلدات مجلد العميل البطاقة D:", "folders", "المجلدات"], ["النسخ الاحتياطي نسخة تحميل", "backup", "النسخ الاحتياطي"],
];

const OpeningGroup = {
  setup() {
    const d = ref(null), date = ref(isoIn(0)), busy = ref(false), error = ref(null);
    const load = async () => { try { d.value = await call("opening_balances"); d.value.rows.forEach((r) => (r.input = "")); error.value = null; } catch (e) { error.value = e.message; } };
    const run = async (fn, msg) => { busy.value = true; try { await fn(); toast(msg); await load(); } catch (e) { toast(e.message, "error"); } finally { busy.value = false; } };
    const save = (r) => run(() => call("save_opening", { account: r.account, amount: cents(moneyValue(r.input)), posting_date: date.value }, true), "سُجّل الرصيد الافتتاحي");
    const cancel = async (r) => { if ((await ask(`إلغاء الرصيد الافتتاحي لـ«${r.label}»؟\nيُلغى قيده، ويعود رصيد «${r.label}» كما كان قبله. يمكنك تسجيله من جديد.`))) run(() => call("cancel_opening", { entry: r.entry }, true), "أُلغي الرصيد الافتتاحي"); };
    load();
    return { moneyValue, d, date, busy, error, save, cancel, money };
  },
  template: `
  <div class="st2-grp"><div class="st2-lbl"><b>الرصيد الافتتاحي</b><span>المال الموجود عند بداية العمل. يظهر في الأرصدة ولا يُحسب دخلًا.</span></div>
    <div class="st2-fields"><p v-if="error" class="muted">{{ error }}</p>
      <template v-if="d"><label class="st2-line"><span style="min-width:110px">تاريخ البداية</span><input class="input" type="date" v-model="date"></label>
        <div v-for="r in d.rows" :key="r.account" class="st2-line"><span style="min-width:110px">{{ r.label }}</span>
          <template v-if="r.entry"><b class="money">{{ money(r.amount) }}</b><span class="muted">{{ r.date }}</span><button type="button" class="cl-btn sm" :disabled="busy" @click="cancel(r)">إلغاء</button></template>
          <template v-else><input data-amount inputmode="text" class="input" v-model="r.input" :aria-label="'رصيد ' + r.label" placeholder="0"><button type="button" class="cl-btn sm" :disabled="busy || !(moneyValue(r.input) >= 0.005)" @click="save(r)">تسجيل</button></template></div>
        <span class="muted">يُسجَّل مقابل حساب «{{ d.counter }}» (11).</span></template></div></div>`,
};

const LIST_DEFS = [
  { key: "units", title: "الوحدات", hint: "لكل وحدة طريقة حساب: بالعدد (قطعة، صفحة، وجه)، بالطول (متر طولي)، أو بالمساحة (م²). البند يطلب المقاس حسب وحدته.",
    cols: [["name", "الوحدة"], ["calc", "طريقة الحساب", "select", [["count", "بالعدد"], ["length", "بالطول"], ["area", "بالمساحة"]]], ["scale", "المقياس", "select", [["m", "متر"], ["cm", "سنتيمتر"]]], ["whole", "عدد صحيح", "check"]],
    blank: { name: "", calc: "count", scale: "m", whole: 0 } },
  { key: "categories", title: "تصنيفات الأعمال", hint: "تُختار في البند وفي قائمة الأسعار، وتظهر في التقارير: كم ربحت من كل تصنيف.", cols: [["name", "التصنيف"]], blank: { name: "" } },
  { key: "tags", title: "الأوسام السريعة", hint: "الترتيب يحدد الأولوية على اللوحة. الطلبات السابقة تحتفظ بوسمها.", cols: [["name", "الوسم"]], blank: { name: "", tone: "" } },
  { key: "due", title: "أزرار موعد التسليم", hint: "تظهر في الطلب الجديد.", cols: [["label", "النص"], ["days", "بعد كم يوم", "number"]], blank: { label: "", days: 1 } },
  { key: "cost_types", title: "أنواع التكلفة", hint: "«مادة» يعني أن تلف المواد يُضاف إلى هذا النوع.", cols: [["label", "النوع"], ["material", "مادة", "check"]], blank: { label: "", material: 0 } },
  { key: "stock_sections", title: "أقسام المخزون", hint: "تبويبات صفحة المخزون. لكل قسم طريقة العدّ التي تبدأ بها المادة الجديدة فيه. مواد القسم المحذوف تذهب إلى القسم الأقرب لطريقة عدّها.",
    cols: [["name", "القسم"], ["way", "طريقة العدّ", "select", [["count", "بالعدد (ورق، قطع)"], ["roll", "لفّة (م²)"], ["bottle", "قارورة"]]], ["color", "اللون", "color"]], blank: { name: "", way: "count", color: "#98A2B3" } },
  { key: "paper_kinds", title: "أنواع الورق", hint: "تُختار في نافذة المادة. تغيير الاسم من النافذة يحدّث المواد التي تستعمله.", cols: [["name", "النوع"]], blank: { name: "" } },
  { key: "paper_sizes", title: "مقاسات الورق", hint: "تُختار في نافذة المادة.", cols: [["name", "المقاس"]], blank: { name: "" } },
  { key: "count_units", title: "وحدات العدّ", hint: "«يُعدّ بـ» في نافذة المادة.", cols: [["name", "الوحدة"]], blank: { name: "" } },
  { key: "pack_names", title: "وحدات الشراء", hint: "«يُشترى بـ» في نافذة المادة (رزمة، كرتونة…).", cols: [["name", "الوحدة"]], blank: { name: "" } },
  { key: "roles", title: "أدوار الفريق", hint: "اقتراحات عند إضافة شخص إلى الفريق.", cols: [["name", "الدور"]], blank: { name: "" } },
];
const ListEditor = {
  props: ["def"],
  setup(props) {
    const current = () => (props.def.key === "units" ? state.boot.units : state.boot.lists[props.def.key]);
    const rows = ref(current().map((r) => ({ ...r }))), busy = ref(false);
    const add = () => rows.value.push({ ...props.def.blank });
    const shift = (i, by) => { const r = rows.value, j = i + by; if (j >= 0 && j < r.length) [r[i], r[j]] = [r[j], r[i]]; };
    const save = async () => {
      busy.value = true;
      try {
        const out = await call("save_list", { key: props.def.key, rows: JSON.stringify(rows.value) }, true);
        if (props.def.key === "units") state.boot.units = out; else state.boot.lists[props.def.key] = out;
        rows.value = out.map((r) => ({ ...r })); toast("حُفظت القائمة"); return true;
      } catch (e) { toast(e.message, "error"); return false; } finally { busy.value = false; }
    };
    const form = useSettingsForm("list:" + props.def.key, () => rows.value, () => { rows.value = current().map((r) => ({ ...r })); }, () => save());
    return { rows, busy, add, shift, save, inSettings: !!form };
  },
  template: `
  <div class="st2-grp"><div class="st2-lbl"><b>{{ def.title }}</b><span>{{ def.hint }}</span></div>
    <div class="st2-fields"><div v-for="(r, i) in rows" :key="i" class="st2-line">
        <template v-for="c in def.cols" :key="c[0]">
          <label v-if="c[2] === 'check'" class="row" style="gap:4px;white-space:nowrap"><input type="checkbox" :checked="!!r[c[0]]" @change="r[c[0]] = $event.target.checked ? 1 : 0">{{ c[1] }}</label>
          <input v-else-if="c[2] === 'color'" type="color" class="input lp-color" v-model="r[c[0]]" :aria-label="c[1]">
          <select v-else-if="c[2] === 'select'" class="input" v-model="r[c[0]]" :aria-label="c[1]" :disabled="c[0] === 'scale' && r.calc === 'count'"><option v-for="o in c[3]" :key="o[0]" :value="o[0]">{{ o[1] }}</option></select>
          <input v-else class="input" :type="c[2] === 'number' ? 'number' : 'text'" :min="c[2] === 'number' ? 0 : null" v-model="r[c[0]]" :aria-label="c[1]" :placeholder="c[1]"></template>
        <button type="button" class="cl-btn sm" :disabled="i === 0" :aria-label="'رفع ' + (i + 1)" @click="shift(i, -1)">↑</button>
        <button type="button" class="cl-btn sm" :aria-label="'حذف ' + (i + 1)" @click="rows.splice(i, 1)">×</button></div>
      <div class="row" style="gap:8px"><button type="button" class="cl-btn sm" @click="add">+ إضافة</button><button v-if="!inSettings" type="button" class="cl-btn primary sm" :disabled="busy" @click="save">حفظ</button></div></div></div>`,
};

// the financial year: checks before closing, the results and the balance sheet, and the closing itself (manager)
const YearPanel = {
  components: { Icon },
  setup() {
    const d = ref(null), err = ref(null), busy = ref(false), year = ref(new Date().getFullYear()), view = ref("results");
    const load = async () => { err.value = null; d.value = null; try { d.value = await call("year_status", { year: year.value }); } catch (e) { err.value = e.message; } };
    onMounted(() => { year.value = new Date().getMonth() === 0 ? year.value - 1 : year.value; load(); });
    const close = async () => {
      if (!(await ask(`إقفال سنة ${year.value} نهائيًا؟ لا يمكن بعده إضافة أو تعديل أي قيد بتاريخ ${year.value}.`))) return;
      busy.value = true; try { d.value = await call("close_year", { year: year.value }, true); toast(`أُقفلت سنة ${year.value}`); } catch (e) { toast(e.message, "error"); } finally { busy.value = false; } };
    const csv = () => { const rows = view.value === "results" ? d.value.results.lines.map((l) => [l.code + " — " + l.label, l.amount]).concat([["النتيجة الصافية", d.value.results.result]])
        : d.value.balance.lines.map((l) => [l.label, l.amount]);
      const text = "\ufeff" + rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `${view.value === "results" ? "النتائج" : "الميزانية"}-${year.value}.csv`; a.click(); };
    watch(year, load);
    return { d, err, busy, year, view, close, csv, money };
  },
  template: `
  <div class="st2-card yp">
    <div class="yp-head"><div class="seg" role="group" aria-label="السنة"><button v-for="y in (d && d.years) || [year]" :key="y" type="button" :aria-pressed="y === year" @click="year = y">{{ y }}</button></div>
      <span v-if="d && d.closed" class="mp-tag">مقفلة — {{ d.closed }}</span><span v-else-if="d && !d.ended" class="mp-tag warn">جارية حتى {{ d.to }}</span></div>
    <p v-if="err" class="alert error">{{ err }}</p>
    <div v-else-if="!d" class="m">جارٍ التحميل…</div>
    <template v-else>
      <div v-if="!d.closed" class="yp-checks">
        <div v-for="c in d.checks" :key="c.title" class="yp-check" :class="{no: !c.ok}"><i>{{ c.ok ? '✓' : '!' }}</i><span><b>{{ c.title }}</b><small>{{ c.detail }}</small></span></div></div>
      <div class="mp-kpis" style="grid-template-columns:repeat(3,1fr)"><div class="mp-kpi"><span>الإيرادات</span><b>{{ money(d.results.income) }}</b></div>
        <div class="mp-kpi"><span>المصاريف</span><b>{{ money(d.results.expense) }}</b></div>
        <div class="mp-kpi" :class="d.results.result >= 0 ? 'ok' : 'bad'"><span>{{ d.results.result >= 0 ? 'النتيجة (ربح)' : 'النتيجة (خسارة)' }}</span><b>{{ money(d.results.result) }}</b></div></div>
      <div class="yp-head" style="margin-top:12px"><div class="seg" role="group" aria-label="الجدول"><button type="button" :aria-pressed="view === 'results'" @click="view = 'results'">جدول النتائج</button><button type="button" :aria-pressed="view === 'balance'" @click="view = 'balance'">الميزانية</button></div>
        <button type="button" class="cl-btn sm" @click="csv">Excel</button></div>
      <table class="cl-table yp-t"><tbody>
        <template v-if="view === 'results'"><tr v-for="l in d.results.lines" :key="l.code"><td>{{ l.code }} — {{ l.label }}</td><td class="n">{{ money(l.amount) }}</td></tr>
          <tr class="yp-tot"><td>النتيجة الصافية</td><td class="n">{{ money(d.results.result) }}</td></tr></template>
        <template v-else><tr v-for="l in d.balance.lines" :key="l.label"><td>{{ l.root === 'Asset' ? 'أصول' : l.root === 'Liability' ? 'خصوم' : 'أموال خاصة' }} — {{ l.label }}</td><td class="n">{{ money(l.amount) }}</td></tr>
          <tr class="yp-tot"><td>مجموع الأصول</td><td class="n">{{ money(d.balance.assets) }}</td></tr><tr class="yp-tot"><td>مجموع الخصوم والأموال الخاصة</td><td class="n">{{ money(d.balance.liabilities_equity) }}</td></tr></template>
      </tbody></table>
      <template v-if="!d.closed">
        <p class="alert warn" style="margin-top:12px">الإقفال نهائي: ينقل نتيجة السنة إلى حساب «12 — نتيجة السنة»، ولا يمكن بعده إضافة أو تعديل أي قيد بتاريخ {{ year }}. التصحيح بعدها يكون بقيد في السنة التالية.</p>
        <div class="btn-row" style="justify-content:flex-end"><button type="button" class="cl-btn danger" :disabled="busy || !d.ended" :title="d.ended ? null : 'تُقفل السنة بعد نهايتها'" @click="close">{{ busy ? 'جارٍ الإقفال…' : 'إقفال سنة ' + year }}</button></div></template>
    </template>
  </div>`,
};
const IMPORT_KINDS = [["customers", "العملاء", "الاسم، الهاتف، النوع، NIF/RC، لغة المستندات"], ["suppliers", "الموردون", "الاسم، الهاتف، ماذا يورّد، العنوان"],
  ["materials", "المواد", "الاسم، الوحدة، الكمية الافتتاحية، سعر الشراء"], ["services", "الخدمات والأسعار", "الاسم، الفرنسي، التصنيف، الوحدة، السعران"],
  ["opening", "الديون الافتتاحية", "عميل أو مورد، المبلغ، التاريخ"]];
const ImportPanel = {
  setup() {
    const kind = ref("customers"), file = ref(null), content = ref(null), res = ref(null), busy = ref(false), err = ref(null), done = ref(null);
    const reset = () => { file.value = content.value = res.value = err.value = done.value = null; };
    watch(kind, reset);
    const pick = (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; reset(); file.value = f.name;
      const r = new FileReader(); r.onload = async () => { content.value = r.result; busy.value = true;
        try { res.value = await call("import_check", { kind: kind.value, content: content.value }, true); } catch (x) { err.value = x.message; } finally { busy.value = false; } };
      r.readAsDataURL(f); };
    const shown = computed(() => (res.value?.columns || []).slice(0, 5));
    const rows = computed(() => { const l = res.value?.rows || []; const order = { error: 0, exists: 1, new: 2 }; return [...l].sort((a, b) => order[a.status] - order[b.status]).slice(0, 300); });
    const cell = (v) => (v === null || v === undefined || v === "" ? "—" : v);
    const run = async () => { if (!(await ask(`استيراد ${res.value.count.new} سطرًا؟\nتُضاف كسجلات جديدة، والسطور المكررة لا تُستورد.`))) return; busy.value = true;
      try { done.value = await call("import_run", { kind: kind.value, content: content.value }, true); toast(`استُورد ${done.value.imported} سطرًا`); res.value = null; }
      catch (x) { toast(x.message, "error"); } finally { busy.value = false; } };
    const errorsFile = async () => { try { const b64 = await call("import_errors", { kind: kind.value, content: content.value }, true);
      const a = document.createElement("a"); a.href = "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + b64; a.download = "أخطاء-" + (file.value || "import.xlsx"); a.click(); }
      catch (x) { toast(x.message, "error"); } };
    const template = computed(() => "/api/method/atelier.api.import_template?kind=" + kind.value);
    return { IMPORT_KINDS, kind, file, res, busy, err, done, pick, shown, rows, cell, run, errorsFile, template, reset };
  },
  template: `
  <div class="st2-card ip">
    <div class="ip-kinds"><button v-for="k in IMPORT_KINDS" :key="k[0]" type="button" class="ip-k" :class="{on: kind === k[0]}" @click="kind = k[0]"><b>{{ k[1] }}</b><small>{{ k[2] }}</small></button></div>
    <p v-if="kind === 'opening'" class="m" style="margin:10px 0 0">العملاء والموردون يُستوردون أولًا، ثم ديونهم السابقة.</p>
    <label class="ip-drop"><input type="file" accept=".xlsx" hidden @change="pick">
      <span v-if="busy">جارٍ الفحص…</span><span v-else-if="file">{{ file }} — اختر ملفًا آخر</span><span v-else>اختر ملف Excel (.xlsx) من القالب</span>
      <a :href="template" @click.stop>تحميل القالب الفارغ</a></label>
    <p v-if="err" class="alert error">{{ err }}</p>
    <p v-if="done" class="alert success">استُورد {{ done.imported }} سطرًا بنجاح.</p>
    <template v-if="res">
      <div class="ip-sum"><div class="s1"><b>{{ res.count.new }}</b>جديد، سيُضاف</div><div class="s2"><b>{{ res.count.exists }}</b>موجود، سيُتخطّى (لا يُستبدل)</div><div class="s3"><b>{{ res.count.error }}</b>أخطاء، لن تُستورد حتى تُصحَّح</div></div>
      <div class="ip-tw"><table class="cl-table"><thead><tr><th>السطر</th><th v-for="c in shown" :key="c[1]">{{ c[0] }}</th><th>الحالة</th></tr></thead><tbody>
        <tr v-for="r in rows" :key="r.line"><td class="n">{{ r.line }}</td><td v-for="c in shown" :key="c[1]"><bdi>{{ cell(r[c[1]]) }}</bdi></td>
          <td><span class="ip-tag" :class="r.status">{{ r.status === 'new' ? 'جديد' : r.status === 'exists' ? r.exists : r.error }}</span></td></tr></tbody></table></div>
      <p v-if="res.rows.length > 300" class="m">يُعرض أول 300 سطر من {{ res.rows.length }}.</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="cl-btn primary" :disabled="busy || !res.count.new" @click="run">{{ busy ? 'جارٍ الاستيراد…' : 'استيراد ' + res.count.new + ' سطرًا' }}</button>
        <button v-if="res.count.error" type="button" class="cl-btn" @click="errorsFile">تحميل الأخطاء (Excel)</button><button type="button" class="cl-btn" @click="reset">إلغاء</button></div>
      <p class="m" style="margin-top:10px">لا يُكتب شيء قبل «استيراد». التنفيذ كله أو لا شيء.</p>
    </template>
  </div>`,
};
const SetupPanel = {
  emits: ["open"], components: { Icon, get ListPicker() { return ListPicker; } },
  setup(props, { emit }) {
    const d = ref(null), cur = ref(null), busy = ref(false), svc = reactive({ item_name: "", uom: "قطعة", price_individual: "", price_company: "" }), added = ref(0);
    const load = async () => { d.value = await call("setup_status"); if (!cur.value) cur.value = (d.value.steps.find((x) => !x.done && !x.skipped) || d.value.steps[0]).key; };
    onMounted(load);
    const step = computed(() => d.value?.steps.find((x) => x.key === cur.value));
    const idx = computed(() => d.value?.steps.findIndex((x) => x.key === cur.value) ?? 0);
    const moveBy = (n) => { const l = d.value.steps; cur.value = l[Math.min(l.length - 1, Math.max(0, idx.value + n))].key; };
    const skip = async () => { d.value = await call("setup_skip", { step: cur.value, skip: 1 }, true); moveBy(1); };
    const hide = async () => { d.value = await call("setup_hide", { hidden: d.value.hidden ? 0 : 1 }, true); state.boot.setup_pending = false; toast(d.value.hidden ? "أُخفي المعالج، ويبقى هنا في الإعدادات" : "سيظهر المعالج عند الدخول"); };
    const addService = async () => {
      const individual = readAmount(svc.price_individual), company = readAmount(svc.price_company);
      if ([individual, company].some((price) => price !== null && !(price >= 0))) return toast("سعر غير صحيح", "error");
      busy.value = true;
      try { await call("create_item", { data: JSON.stringify({ ...svc, kind: "service", price_individual: individual, price_company: company }) }, true);
        added.value++; toast("أُضيفت الخدمة"); Object.assign(svc, { item_name: "", price_individual: "", price_company: "" }); await load(); }
      catch (e) { toast(e.message, "error"); } finally { busy.value = false; } };
    const LABEL = { profile: "فتح بيانات المطبعة", docs: "فتح الوثائق والضريبة", funds: "فتح الدفع والصناديق", import: "فتح الاستيراد من Excel", team: "فتح الفريق والحسابات", columns: "فتح أعمدة اللوحة" };
    const NOTE = { profile: "الاسم والهاتف والعنوان تظهر في رأس كل بون وفاتورة. الشعار اختياري.", docs: "RC وNIF ونص أسفل الوثائق. فعّل TVA إن كانت المطبعة خاضعة لها.",
      funds: "سجّل ما في كل صندوق اليوم (رصيد افتتاحي) حتى تبدأ الحسابات من الرقم الصحيح.", materials: "اختياري: الورق والحبر وكمياتها الحالية، من Excel (نوع «المواد»).",
      parties: "استورد العملاء والموردين من Excel، ثم ديونهم السابقة (نوع «الديون الافتتاحية»).", team: "حساب لكل عامل بدوره: البائع يرى المال، المصمم والطابع لا يريانه.",
      columns: "اللوحة جاهزة بأعمدة افتراضية؛ غيّرها فقط إن كان سير العمل مختلفًا." };
    return { d, cur, step, idx, moveBy, skip, hide, svc, added, busy, addService, LABEL, NOTE, emit, units: computed(() => state.boot.units || []) };
  },
  template: `
  <div v-if="!d" class="st2-card m">جارٍ التحميل…</div>
  <div v-else class="sw">
    <div class="sw-top"><span class="m">{{ d.done }} من {{ d.steps.length }} خطوات</span><div class="sw-bar"><i :style="{width: (d.done / d.steps.length * 100) + '%'}"></i></div>
      <button type="button" class="cl-btn sm" @click="hide">{{ d.hidden ? 'إظهار المعالج عند الدخول' : 'إخفاء المعالج' }}</button></div>
    <div class="sw-grid">
      <div class="st2-card sw-steps">
        <button v-for="(s, i) in d.steps" :key="s.key" type="button" class="sw-st" :class="{done: s.done, on: s.key === cur}" @click="cur = s.key">
          <i>{{ s.done ? '✓' : i + 1 }}</i><span><b>{{ s.title }}<em v-if="s.optional">اختياري</em><em v-else-if="s.skipped">مؤجّلة</em></b><small>{{ s.hint }}</small></span></button>
      </div>
      <div class="st2-card sw-main" v-if="step">
        <h2>{{ idx + 1 }}. {{ step.title }} <span v-if="step.done" class="ip-tag new">مكتملة</span></h2>
        <template v-if="step.key === 'services'">
          <p class="m">ما تبيعه المطبعة وسعره للأفراد والمؤسسات. يكفي ما تبيعه كثيرًا؛ الباقي يُضاف لاحقًا من قائمة الأسعار.</p>
          <div class="sw-f"><label>اسم الخدمة<input class="input" v-model="svc.item_name" placeholder="بطاقات زيارة"></label>
            <label>الوحدة<ListPicker v-model="svc.uom" :list="units" list-key="units" noun="وحدة" with-calc/></label>
            <label>سعر الأفراد<input data-amount inputmode="text" class="input" dir="ltr" v-model="svc.price_individual"></label>
            <label>سعر المؤسسات<input data-amount inputmode="text" class="input" dir="ltr" v-model="svc.price_company"></label></div>
          <div class="btn-row" style="margin-top:12px"><button type="button" class="cl-btn" :disabled="busy || !svc.item_name.trim()" @click="addService">إضافة الخدمة</button><span class="m">أضيف الآن: {{ added }}</span></div>
          <p class="alert warn" style="margin-top:12px">عندك قائمة جاهزة؟ «استيراد من Excel» ينقلها دفعة واحدة مع الأسماء الفرنسية.</p>
        </template>
        <p v-else class="m">{{ NOTE[step.key] }}</p>
        <div class="btn-row sw-nav"><button type="button" class="cl-btn primary" :disabled="idx === d.steps.length - 1" @click="moveBy(1)">التالي</button>
          <button v-if="step.tab" type="button" class="cl-btn" @click="emit('open', step.tab)">{{ LABEL[step.tab] }}</button>
          <button v-else type="button" class="cl-btn" @click="emit('open', 'import')">استيراد من Excel</button>
          <button v-if="!step.done && !step.skipped" type="button" class="cl-btn" @click="skip">تخطٍّ الآن</button>
          <span style="flex:1"></span><button type="button" class="cl-btn" :disabled="idx === 0" @click="moveBy(-1)">السابق</button></div>
      </div>
    </div>
  </div>`,
};
// ------------------------------------------------------------------ first-login tour: the real screen, one button at a time
const TOURS = {
  manager: [
    { route: "/today", sel: [".home-title h1"], t: "الرئيسية", x: "هنا تسليمات اليوم والمتأخر والإجراءات المطلوبة. اضغط على عمل لفتح بطاقته." },
    { route: "/orders", sel: ["[data-tour=new-order]"], t: "طلب جديد", x: "كل عمل يبدأ من هنا: تختار العميل، تكتب ما يطلبه وسعره، وتسجّل التسبيق إن دفع." },
    { route: "/orders", sel: [".tb-cols"], t: "لوحة الطلبات", x: "كل طلب بطاقة. تنتقل البطاقة من عمود إلى آخر كلما تقدّم العمل، وعمود التسليم يُنشئ الفاتورة." },
    { sel: ["[data-tour=nav-customers]"], t: "العملاء", x: "دين كل عميل وكشف حسابه، ومنه تسجّل «استلمت دفعة»." },
    { sel: ["[data-tour=nav-money]"], t: "المال", x: "الصناديق والمصاريف والتحويلات، وكل حركة دخلت أو خرجت." },
    { sel: ["[data-tour=nav-settings]"], t: "الإعدادات", x: "بيانات المطبعة، الفريق وكلمات السر، الأسعار، ومعالج التجهيز." },
    { sel: ["[data-tour=nav-help]"], t: "الدليل", x: "إن نسيت شيئًا: كل مهمة خطوة بخطوة، ومنه تعيد هذه الجولة متى شئت." },
  ],
  sales: [
    { route: "/orders", sel: ["[data-tour=new-order]"], t: "طلب جديد", x: "كل عمل يبدأ من هنا: تختار العميل، تكتب ما يطلبه وسعره، وتسجّل التسبيق إن دفع." },
    { route: "/orders", sel: [".tb-cols .tc2", ".tb-cols"], t: "البطاقة", x: "كل طلب بطاقة. اضغطها لترى البنود والملفات والتعليقات، أو لتسجّل دفعة." },
    { sel: ["[data-tour=nav-customers]"], t: "العملاء", x: "ابحث عن العميل، ثم «استلمت دفعة» لتسجيل ما دفعه. منه أيضًا كشف حسابه." },
    { sel: ["[data-tour=nav-box]"], t: "صندوقي", x: "ما قبضته نقدًا اليوم. آخر اليوم: عُدّ المال ثم «سلّمت الصندوق» للمدير." },
    { route: "/orders", sel: [".search", ".cl-search"], t: "البحث", x: "اكتب اسم عميل أو رقم طلب أو فاتورة. ومن أي صفحة: Ctrl+K." },
    { sel: ["[data-tour=nav-help]"], t: "الدليل", x: "إن نسيت شيئًا: كل مهمة خطوة بخطوة، ومنه تعيد هذه الجولة متى شئت." },
  ],
  worker: [
    { route: "/orders", sel: [".tb-cols"], t: "لوحة الطلبات", x: "كل طلب بطاقة في عمود حسب مرحلته. البطاقات المسندة إليك تحمل حرف اسمك." },
    { route: "/orders", sel: [".tb-cols .tc2", ".tb-cols"], t: "البطاقة", x: "اضغطها لترى البنود والمقاسات والملفات. أضف ملفك أو صورة العمل أو تعليقًا." },
    { route: "/orders", sel: [".tb-cols .tc2-more", ".tb-cols .tc2", ".tb-cols"], t: "نقل البطاقة", x: "عند انتهائك: اسحب البطاقة إلى العمود التالي، أو من هذه القائمة ← «نقل إلى»." },
    { sel: ["[data-tour=nav-help]"], t: "الدليل", x: "إن نسيت شيئًا: كل مهمة خطوة بخطوة، ومنه تعيد هذه الجولة متى شئت." },
  ],
};
const tourRole = () => (state.boot?.role === "manager" ? "manager" : state.boot?.role === "sales" ? "sales" : "worker");
const productionGuideId = () => ({ designer: "design-work", printer: "print-work" })[state.boot?.role];
const guideRoleMatches = (roles) => roles.includes(state.boot?.role) || roles.includes(tourRole());
const canReadGuide = (sec) => sec.pageContext ? !!pageGuide(sec.pageContext, state.boot)
  : (!sec.need || state.boot?.can?.[sec.need]) && (guideRoleMatches(sec.roles) || (!sec.cardTour && tourRole() === "manager"));
const startTour = () => { state.tour = { i: 0, steps: TOURS[tourRole()] }; };
// «أرني على الشاشة»: a guide section played on the real screen. A section with `stages` is a path: a page tour, then
// the windows it opens; each step knows its stage, so the bubble shows where the user is. Started from the guide, it
// never counts as the first-login tour, and when it ends the user is back where they were, with any draft kept.
const guideTourSteps = (sec) => {
  const stages = sec.stages || [];
  return (sec.walk || []).filter((w) => !w.roles || guideRoleMatches(w.roles)).map((w) => {
    const g = w.stage ?? 0, st = stages[g] || {};
    // a step may say what it opens itself (`open: ""` = nothing yet, e.g. the search before the profile on a phone)
    return { route: g === 0 && sec.shot ? sec.shot.path : st.route || null, open: w.open !== undefined ? w.open : g === 0 ? sec.shot?.open : st.open, sel: [w.sel].flat(), t: w.t, x: w.d,
      ex: w.ex, choices: w.choices, stop: w.stop, stage: g, level: st.kind || "page" };
  });
};
async function startGuideTour(id, stage = 0, opts = {}) {
  const sec = (await loadGuide()).find((x) => x.id === id && canReadGuide(x)); if (!sec) return;
  if (sec.pageContext) {
    if (pageKey(route.value.name) !== sec.pageContext) go(sec.go);
    state.contextGuide = { key: sec.pageContext };
    return;
  }
  const steps = guideTourSteps(sec); if (!steps.length) return;
  const i = Math.max(0, steps.findIndex((x) => x.stage >= stage));
  state.tourBack = null;
  state.tour = { i, steps, guide: true, sec: id, task: sec.task, stages: (sec.stages || []).map((x) => x.t), start: state.path,
    opened: opts.opened || null, openedSheet: false, sheetBefore: !!state.sheet,
    cardTour: sec.cardTour, card: opts.currentCard || null, ownsCard: false, minStep: opts.currentCard ? i : 0 };
}
const TourLayer = {
  components: { Icon },
  setup() {
    const rect = ref(null), blocked = ref("");
    const tourDialog = ref(null);
    let focusBefore = null, lastTarget = null, lastStep = null;
    const first = computed(() => String(state.boot?.full_name || "").split(" ")[0]);
    const step = computed(() => state.tour?.steps?.[state.tour.i]);
    const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const find = (st) => { for (const q of st.sel) { const el = [...document.querySelectorAll(q)].find(visible); if (el) return el; } return null; };
    let timer = null, waited = 0;
    const place = () => {
      if (!step.value) { rect.value = null; return; }
      const lesson = state.tour, st = step.value;
      let el = find(st);
      blocked.value = "";
      if (lesson.cardTour) {
        const board = document.querySelector("[data-guide-board]");
        if (st.level === "page" || !lesson.card) {
          const ticket = st.level === "page" ? el : find({ sel: ["[data-guide-ticket]"] });
          lesson.card = ticket?.dataset.guideTicket || null;
          if (!lesson.card) {
            blocked.value = board?.dataset.guideBoard === "error" ? "تعذّر تحميل الطلبات. أعد تحميل اللوحة ثم جرّب الجولة."
              : board?.dataset.guideBoard === "ready" ? "لا توجد بطاقة عمل ظاهرة. جرّب تغيير التصفية أو افتح الجولة من بطاقة مسندة إليك."
              : "جارٍ تحميل الطلبات…";
          }
        }
        if (st.level === "window" && lesson.card && !state.sheet && board) {
          lesson.ownsCard = true;
          state.sheet = { type: "order", edit: lesson.card };
        }
        if (st.level === "window" && !document.querySelector("[data-guide-order-ready]")) {
          blocked.value ||= visibleSel(".od-edit .alert.error") ? "تعذّر فتح بطاقة العمل. عُد إلى اللوحة وحاول فتحها."
            : "جارٍ تحميل بطاقة العمل…";
          el = find({ sel: [".od-edit .od-hd", ".tb .ph-title"] });
        }
      }
      if (!el && lesson.cardTour) { rect.value = null; return; }
      if (!el) { waited += 1; if (waited > 8) { waited = 0; move(state.tour.dir || 1, true); } rect.value = null; return; }
      waited = 0;
      if (lesson.cardTour ? el !== lastTarget || st !== lastStep : !el.dataset.tourSeen) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (lesson.cardTour) { lastTarget = el; lastStep = st; } else el.dataset.tourSeen = "1";
      }
      // the page may be zoomed (text size setting): positions are in zoomed pixels
      const z = zoomOf(), b = el.getBoundingClientRect(), pad = 6, W = window.innerWidth / z, H = window.innerHeight / z;
      const r = { top: b.top / z, left: b.left / z, width: b.width / z, height: b.height / z };
      const top = Math.max(4, r.top - pad), height = Math.min(r.height + pad * 2, H - top - 4);
      rect.value = { top, left: Math.max(4, r.left - pad), width: Math.min(r.width + pad * 2, W - 8), height, low: r.top > H / 2 };
    };
    const visibleSel = (q) => [...document.querySelectorAll(q)].some(visible);
    const OPENERS = { order: () => { state.sheet = { type: "order" }; }, card: () => document.querySelector(".tb-cols .tc2")?.click(),
      // a customer profile: the one already open, or the first in the directory
      customer: () => { if (!visibleSel(".cp-acts")) document.querySelector("[data-cs]")?.click(); },
      // a new order for the customer on screen, through the profile's own «طلب جديد» (the customer comes prefilled)
      "order-cust": () => { const b = [...document.querySelectorAll(".cp-acts .cl-btn.primary")].find(visible);
        if (b) b.click(); else state.sheet = { type: "order" }; if (state.tour) state.tour.openedSheet = true; } };
    const SIBLINGS = { customers: ["customers", "customer"], orders: ["orders", "home", "order", "order-new"], suppliers: ["suppliers", "supplier"] };
    const onRoute = (r) => { const n = r === "/" ? "home" : r.slice(1); return (SIBLINGS[n] || [n]).includes(route.value.name); };
    const closeTourCard = (lesson) => {
      if (lesson.ownsCard && state.sheet?.type === "order" && state.sheet.edit === lesson.card) state.sheet = null;
      lesson.ownsCard = false;
    };
    const go2 = () => { const st = step.value; if (!st) return;
      if (state.tour.cardTour && st.level === "page") closeTourCard(state.tour);
      // back to a page step: the window the tour opened closes (its draft stays)
      if (st.level === "page" && state.tour.openedSheet && state.sheet) { state.sheet = null; state.tour.openedSheet = false; state.tour.opened = null; }
      if (st.route && !onRoute(st.route)) go(st.route);
      if (st.open && state.tour.opened !== st.open) { state.tour.opened = st.open; setTimeout(() => OPENERS[st.open]?.(), st.route ? 700 : 0); }
      place(); };
    const jump = (c) => { if (!state.tour) return;
      if (c.sec) { startGuideTour(c.sec); return; }
      const i = state.tour.steps.findIndex((x) => x.stage >= c.stage); if (i < 0) return; state.tour.dir = 1; state.tour.i = i; waited = 0; nextTick(go2); };
    const move = (n, skipping) => {
      if (!state.tour) return;
      if (state.tour.cardTour && n > 0 && blocked.value) {
        if (!blocked.value.startsWith("جارٍ")) finish();
        return;
      }
      state.tour.dir = n;
      const i = state.tour.i + n;
      if (i < (state.tour.minStep || 0)) return; if (i >= state.tour.steps.length) { finish(); return; } state.tour.i = i; if (!skipping) waited = 0; nextTick(go2); };
    const finish = async () => {
      const t = state.tour; state.tour = null;
      if (t?.guide) {
        if (t.cardTour) {
          closeTourCard(t);
          if (focusBefore?.isConnected) nextTick(() => focusBefore?.focus({ preventScroll: true }));
        }
        if (t.openedSheet && state.sheet) state.sheet = null;
        // the user stays on the screen the tour showed (the approved preview): the guide is one button away
        const st = t.steps[t.i] || {}, nextStage = (!t.cardTour || !blocked.value) && t.stages.length && st.stage < t.stages.length - 1 ? st.stage + 1 : null;
        state.tourBack = { sec: t.sec, task: t.stages[st.stage] || t.task, nextStage, next: nextStage !== null ? t.stages[nextStage] : "", draft: !!store.get("atelier.orderDraft") && t.openedSheet };
        return;
      }
      try { await call("tour_mark", { action: "done" }, true); } catch { /* shown again next login */ } state.boot.tour_pending = false; };
    const backDraft = () => { state.tourBack = null; state.sheet = { type: "order" }; };
    const backNext = () => { const b = state.tourBack; state.tourBack = null; startGuideTour(b.sec, b.nextStage); };
    const backGuide = () => { const b = state.tourBack; state.tourBack = null; go("/help?s=" + b.sec); };
    const later = async () => { state.tour = null; try { await call("tour_mark", { action: "later" }, true); } catch { /* ignore */ } state.boot.tour_pending = false; };
    const begin = () => { state.tour = { i: 0, steps: TOURS[tourRole()] }; nextTick(go2); };
    const bubble = computed(() => {
      const r = rect.value; if (!r) return null;
      const z = zoomOf(), W = window.innerWidth / z, H = window.innerHeight / z;
      // the bubble's height from what it holds: it goes below the target if it fits, else above, and never off screen
      const st = step.value || {}, w = st.choices ? 400 : st.stage !== undefined ? 360 : 330;
      const h = 170 + (st.stage !== undefined ? 40 : 0) + (st.ex ? 46 : 0) + (st.level === "window" || st.stop ? 56 : 0) + (st.choices ? st.choices.length * 64 : 0) + Math.ceil(String(st.x || "").length / 48) * 24;
      const below = r.top + r.height + 12, top = below + h < H - 12 ? below : r.top - h - 12 > 12 ? r.top - h - 12 : Math.max(12, H - h - 12);
      const left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), W - w - 12);
      return { top: top + "px", left: left + "px", width: w + "px" };
    });
    const onKey = (e) => {
      if (!state.tour || state.tour.welcome) return;
      if (state.tour.cardTour) {
        if (e.key === "Tab" && tourDialog.value) {
          if (!tourDialog.value.contains(document.activeElement)) {
            e.preventDefault();
            tourDialog.value.focus();
          } else keepDialogFocus({ currentTarget: tourDialog.value, shiftKey: e.shiftKey, preventDefault: () => e.preventDefault() });
        }
        if (!["Escape", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      if (e.key === "Escape") finish(); else if (e.key === "ArrowLeft") move(1); else if (e.key === "ArrowRight") move(-1);
    };
    onMounted(() => { timer = setInterval(place, 250); window.addEventListener("keydown", onKey, true); });
    onBeforeUnmount(() => { clearInterval(timer); window.removeEventListener("keydown", onKey, true); });
    watch(() => state.tour, (t) => {
      if (!t?.cardTour) return;
      focusBefore = document.activeElement;
      lastTarget = lastStep = null;
      nextTick(() => tourDialog.value?.focus({ preventScroll: true }));
    });
    watch(() => [state.tour, state.tour?.i], () => nextTick(go2));
    watch(() => route.value.name, (name) => {
      if (state.tour?.cardTour && !SIBLINGS.orders.includes(name)) {
        closeTourCard(state.tour);
        state.tour = null;
      }
    });
    return { state, rect, step, bubble, blocked, tourDialog, move, finish, later, begin, first, jump, backDraft, backNext, backGuide };
  },
  template: `
  <div v-if="state.tour && state.tour.welcome" class="overlay tour-wel" role="dialog" aria-modal="true" aria-labelledby="tour-h">
    <div class="tour-wbox form2 dialog-surface"><header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="help" :size="19"/></span><h2 id="tour-h">أهلًا {{ first }}</h2></header>
      <p>جولة قصيرة ({{ state.tour.steps.length }} خطوات، دقيقة واحدة) تريك أين تجد ما تحتاجه في «رقمي».</p>
      <div class="btn-row" style="justify-content:center"><button type="button" class="cl-btn primary" @click="begin">ابدأ الجولة</button><button type="button" class="cl-btn" @click="later">لاحقًا</button></div>
      <button type="button" class="cl-link tour-never" @click="finish">لا أحتاجها</button></div>
  </div>
  <div v-else-if="state.tour && step" class="tour" ref="tourDialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="tour-t">
    <div v-if="rect" class="tour-hole" :style="{top: rect.top + 'px', left: rect.left + 'px', width: rect.width + 'px', height: rect.height + 'px'}"></div>
    <div v-else class="tour-dim"></div>
    <div class="tour-bub dialog-surface" :class="{sheet: !bubble, top: !bubble && rect && rect.low}" :style="bubble || {}" aria-live="polite">
      <div v-if="state.tour.guide && state.tour.stages.length" class="gt-head"><span class="gt-lvl" :class="{win: step.level === 'window'}">{{ step.level === 'window' ? 'جولة النافذة' : 'جولة الصفحة' }} · {{ state.tour.stages[step.stage] }}</span>
        <span class="gt-trail" aria-label="مراحل المسار"><template v-for="(n, k) in state.tour.stages" :key="k"><i v-if="k" aria-hidden="true">←</i><b v-if="k === step.stage">{{ n }}</b><span v-else>{{ n }}</span></template></span></div>
      <small>الخطوة {{ state.tour.i + 1 }} من {{ state.tour.steps.length }}</small><b id="tour-t">{{ blocked ? (step.level === 'page' ? 'الطلبات' : 'بطاقة الطلب') : step.t }}</b><p>{{ blocked || step.x }}</p>
      <p v-if="step.ex && !blocked" class="gt-ex">{{ step.ex }}</p>
      <div v-if="step.choices" class="gt-choices"><button v-for="c in step.choices" :key="c.t" type="button" class="gt-choice" @click="jump(c)"><b>{{ c.t }}</b><small>{{ c.d }}</small></button></div>
      <p v-if="step.level === 'window' || step.stop" class="gt-safe"><Icon name="check" :size="14"/>{{ state.tour.cardTour ? 'هذه جولة للشرح فقط. إجراءات الطلب متاحة بعد إنهاء الجولة.' : step.stop ? 'الجولة تقف هنا ولا تضغط هذا الزر. الحفظ قرارك.' : 'الجولة تعرض فقط ولا تحفظ شيئًا. ما كتبتَه قبلها يبقى مسودة.' }}</p>
      <div class="tour-row"><div class="tour-dots" aria-hidden="true"><i v-for="(x, k) in state.tour.steps" :key="k" :class="{on: k === state.tour.i}"></i></div><span style="flex:1"></span>
        <button type="button" class="cl-link" @click="finish">إنهاء</button><button v-if="state.tour.i > (state.tour.minStep || 0)" type="button" class="cl-btn" @click="move(-1)">السابق</button>
        <button v-if="!step.choices" type="button" class="cl-btn primary" @click="move(1)" :disabled="blocked.startsWith('جارٍ')">{{ blocked || state.tour.i === state.tour.steps.length - 1 ? 'انتهيت' : 'التالي' }}</button></div>
    </div>
  </div>
  <div v-else-if="state.tourBack" class="gt-back" role="status">
    <span class="gt-ok" aria-hidden="true"><Icon name="check" :size="18"/></span>
    <div><b>انتهت جولة «{{ state.tourBack.task }}»</b><small>{{ state.tourBack.draft ? 'عدتَ إلى مكانك. ما كتبتَه في الطلب محفوظ كمسودة، ولم يُسجَّل شيء.' : 'عدتَ إلى مكانك، ولم يُسجَّل شيء.' }}</small></div>
    <div class="btn-row"><button v-if="state.tourBack.draft" type="button" class="cl-btn primary sm" @click="backDraft">تابع المسودة</button>
      <button v-if="state.tourBack.next" type="button" class="cl-btn sm gt-ghost" @click="backNext">الجولة التالية: {{ state.tourBack.next }}</button>
      <button type="button" class="cl-btn sm gt-ghost" @click="backGuide">إلى الدليل</button>
      <button type="button" class="cl-btn icon sm gt-ghost" aria-label="إغلاق" @click="state.tourBack = null"><Icon name="x" :size="16"/></button></div>
  </div>`,
};
const guideAsset = (f) => new URL(`./guide/${f}${guideVersion}`, import.meta.url).href;
let SHOTS = null;
const loadShots = async () => (SHOTS ||= await fetch(guideAsset("shots.json")).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
// ------------------------------------------------------------------ projects: every job by customer, with its picture, price and state
const PROJ_TABS = [["active", "قيد الإنجاز"], ["waiting", "ننتظر العميل"], ["done", "مسلّمة"], ["archive", "أرشيف"], ["all", "الكل"]];
function keepDialogFocus(e) {
  const controls = [...e.currentTarget.querySelectorAll("a[href],button,input,select,textarea")]
    .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
  const active = document.activeElement;
  if (e.shiftKey && (active === controls[0] || !controls.includes(active))) {
    e.preventDefault();
    controls.at(-1)?.focus();
  } else if (!e.shiftKey && active === controls.at(-1)) {
    e.preventDefault();
    controls[0]?.focus();
  }
}
// one row's customer: search the existing customers by name or phone, or keep a new name (created on save)
const PastCustomer = {
  props: ["row", "inputId"],
  setup(props) {
    const r = props.row, list = ref([]), open = ref(false), hi = ref(-1), searched = ref(false), inp = ref(null), pos = ref({});
    let timer;
    // the list floats above the window's scrolling table (zoom-aware) so the last rows are never cut
    const place = () => {
      const el = inp.value;
      if (!el) return;
      const z = zoomOf(), b = el.getBoundingClientRect(), viewport = document.documentElement.clientWidth / z;
      const width = Math.min(viewport - 16, Math.max(280, b.width / z));
      pos.value = { top: b.bottom / z + 4 + "px", left: Math.max(8, Math.min(b.left / z, viewport - width - 8)) + "px", width: width + "px" };
    };
    watch(open, (v) => v && place());
    const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
    const onInput = () => { r.cid = ""; clearTimeout(timer); searched.value = false; const v = r.customer.trim();
      if (!v) { list.value = []; open.value = false; return; }
      timer = setTimeout(async () => {
        let results = [];
        try { results = (await call("customers", { q: v })).slice(0, 8); } catch { /* keep the typed customer name */ }
        if (r.cid || r.customer.trim() !== v) return;
        list.value = results; searched.value = true;
        open.value = document.activeElement === inp.value; hi.value = results.length ? 0 : -1;
      }, 180); };
    const pick = (c) => { r.customer = c.customer_name; r.cid = c.name; open.value = false; };
    onBeforeUnmount(() => clearTimeout(timer));
    const key = (e) => { if (!open.value) return;
      if (e.key === "Escape") { open.value = false; e.stopPropagation(); return; }
      if (!list.value.length) return;
      if (e.key === "ArrowDown") { hi.value = (hi.value + 1) % list.value.length; e.preventDefault(); }
      else if (e.key === "ArrowUp") { hi.value = (hi.value - 1 + list.value.length) % list.value.length; e.preventDefault(); }
      else if (e.key === "Enter" && hi.value >= 0) { pick(list.value[hi.value]); e.preventDefault(); } };
    // typed the exact name of an existing customer without picking it: link it anyway
    const blur = () => setTimeout(() => { open.value = false; if (!r.cid) { const m = list.value.find((c) => same(c.customer_name, r.customer)); if (m) pick(m); } }, 150);
    return { r, list, open, hi, searched, onInput, pick, key, blur, inp, pos };
  },
  template: `
  <div class="pw-cust">
    <input :id="inputId" ref="inp" class="input" name="customer" v-model="r.customer" autocomplete="off" placeholder="ابحث بالاسم أو الهاتف…" role="combobox" :aria-expanded="open"
      :aria-controls="open ? inputId + '-list' : null" :aria-activedescendant="open && hi >= 0 ? inputId + '-' + hi : null"
      @input="onInput" @focus="list.length && !r.cid && (open = true)" @blur="blur" @keydown="key">
    <div v-if="open && (list.length || searched)" :id="inputId + '-list'" class="pw-cl" role="listbox" :style="pos">
      <button v-for="(c, i) in list" :id="inputId + '-' + i" :key="c.name" type="button" role="option" :aria-selected="i === hi" :class="{hi: i === hi}" @mousedown.prevent @click="pick(c)" @mouseenter="hi = i">
        <b>{{ c.customer_name }}</b><span class="m" dir="ltr">{{ c.mobile_no || '' }}</span></button>
      <div v-if="!list.length" class="pw-none">لا يوجد عميل بهذا الاسم: سيُنشأ عميل جديد «{{ r.customer.trim() }}» عند الحفظ.</div>
    </div>
    <span v-if="!r.cid && r.customer.trim() && searched && !open" class="pw-in-tag">جديد</span>
  </div>`,
};

const PastWorksSheet = {
  props: ["stages", "start"], emits: ["close", "saved", "start-saved"], components: { Icon, PastCustomer, get ListPicker() { return ListPicker; } },
  setup(props, { emit }) {
    let rowId = 0;
    const blank = () => ({ id: ++rowId, customer: "", cid: "", phone: "", customer_type: "", title: "", amount: "", paid: "", mode: "", pick: "", date: "", due: "", image: "", uploading: false, fileName: "" });
    // the program's first day decides: delivered before it = archive with an old debt; from it on = a real sale
    const startDay = ref(props.start || todayISO()), startEd = ref(null), startBusy = ref(false), heading = ref(null), addButton = ref(null);
    onMounted(() => heading.value?.focus());
    const old = (r) => st(r) === "done" && !!r.date && r.date < startDay.value;
    const MODES = computed(() => [...(state.boot.modes || []).map((m) => [m.value, m.label])]);
    const modesOf = (r) => (st(r) === "done" ? MODES.value : [...MODES.value, ["__old", "سابقًا"]]);
    const needMode = (r) => (moneyValue(r.paid) || 0) > 0 && !!st(r) && !old(r);
    const saveStart = async () => {
      if (startBusy.value || !startEd.value) return;
      startBusy.value = true;
      try {
        startDay.value = await call("set_program_start", { date: startEd.value }, true);
        startEd.value = null;
        emit("start-saved");
      } catch (x) { toast(x.message, "error"); }
      finally { startBusy.value = false; }
    };
    const st = (r) => (r.pick === "__done" ? "done" : r.pick === "__waiting" ? "waiting" : r.pick ? "active" : "");
    const cols = computed(() => props.stages?.columns || []);
    const colAd = columnAdapter();
    const FIXED = [{ _v: "__done", name: "سُلّم للعميل" }];
    const fixedEnd = computed(() => (props.stages?.waiting ? [{ _v: "__waiting", name: props.stages.waiting }] : []));
    const rows = ref([blank()]), busy = ref(false);
    const close = () => { if (!busy.value && !startBusy.value) emit("close"); };
    const removeRow = (i) => {
      if (rows.value.length === 1) rows.value = [blank()];
      else rows.value.splice(i, 1);
      nextTick(() => addButton.value?.focus());
    };
    const over = (r) => (moneyValue(r.paid) || 0) > (moneyValue(r.amount) || 0) + 0.005 && (moneyValue(r.amount) || 0) > 0;
    // one short result line: what the customer still owes on this job
    const what = (r) => { const a = moneyValue(r.amount) || 0, p = moneyValue(r.paid) || 0;
      if (over(r) || !st(r) || !a) return "";
      return a - p > 0.005 ? (old(r) ? "دين سابق " : "الباقي ") + money(a - p) : "مدفوع"; };
    const upload = async (r, e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; r.uploading = true;
      try { const fd = new FormData(); fd.append("file", f, f.name); fd.append("is_private", "0"); fd.append("folder", "Home");
        const res = await fetch("/api/method/upload_file", { method: "POST", body: fd, credentials: "same-origin", headers: { "X-Frappe-CSRF-Token": window.csrf_token } });
        if (!res.ok) throw new Error(serverMessage(await res.json().catch(() => ({}))));
        r.image = (await res.json()).message.file_url;
        r.fileName = f.name;
      }
      catch (x) { toast(x.message || "تعذّر رفع الصورة", "error"); } finally { r.uploading = false; } };
    const filled = computed(() => rows.value.filter((r) => r.customer.trim() || r.title.trim()));
    const sum = computed(() => { const f = filled.value, A = (r) => moneyValue(r.amount) || 0, P = (r) => moneyValue(r.paid) || 0;
      const sales = f.filter((r) => st(r) === "done" && !old(r));
      return { n: f.length, sale: sales.reduce((a, r) => a + A(r), 0), got: sales.reduce((a, r) => a + P(r), 0),
        debts: f.filter(old).reduce((a, r) => a + Math.max(0, A(r) - P(r)), 0), live: f.filter((r) => st(r) === "active" || st(r) === "waiting").length }; });
    const save = async () => {
      if (busy.value || startBusy.value || rows.value.some((r) => r.uploading)) return;
      const bad = filled.value.findIndex((r) => !r.customer.trim() || !r.title.trim() || !r.pick);
      if (bad >= 0) return toast(`السطر ${bad + 1}: اكتب العميل والعمل واختر أين هو`, "error");
      const missingIdentity = filled.value.findIndex((r) => !r.cid && (!validPhone(r.phone) || !validCustomerType(r.customer_type)));
      if (missingIdentity >= 0) return toast(`السطر ${missingIdentity + 1}: اختر نوع العميل الجديد وأدخل هاتفه`, "error");
      const invalidAmount = filled.value.findIndex((r) => !(moneyValue(r.amount) >= 0 && moneyValue(r.paid) >= 0));
      if (invalidAmount >= 0) return toast(`السطر ${invalidAmount + 1}: راجع السعر والمقبوض`, "error");
      const big = filled.value.findIndex(over);
      if (big >= 0) return toast(`السطر ${big + 1}: المقبوض أكبر من السعر`, "error");
      const np = filled.value.findIndex((r) => st(r) === "done" && !old(r) && !(moneyValue(r.amount) > 0));
      if (np >= 0) return toast(`السطر ${np + 1}: اكتب السعر`, "error");
      const nm = filled.value.findIndex((r) => needMode(r) && !modesOf(r).some(([value]) => value === r.mode));
      if (nm >= 0) return toast(`السطر ${nm + 1}: اختر طريقة الدفع`, "error");
      busy.value = true;
      try { const res = await call("save_past_works", { rows: JSON.stringify(filled.value.map((r) => ({ customer: r.customer.trim(), customer_id: r.cid || null, phone: r.phone, customer_type: r.customer_type, title: r.title.trim(),
          amount: moneyValue(r.amount) || 0, paid: moneyValue(r.paid) || 0, mode: needMode(r) ? r.mode : null, state: st(r), column: st(r) === "active" ? r.pick : null,
          date: st(r) === "done" ? r.date || null : null, due: st(r) !== "done" ? r.due || null : null, image: r.image }))) }, true);
        toast(`حُفظ ${res.saved} عمل`); emit("saved"); emit("close"); }
      catch (x) { toast(x.message, "error"); } finally { busy.value = false; } };
    return { rows, busy, cols, st, over, what, upload, sum, save, blank, close, removeRow, heading, addButton, money, colAd, FIXED, fixedEnd,
      startDay, startEd, startBusy, old, modesOf, needMode, saveStart, date, keepDialogFocus };
  },
  template: `
  <div class="overlay" role="dialog" aria-modal="true" aria-labelledby="pw2-h" @keydown.esc.stop="close" @keydown.tab="keepDialogFocus">
    <div class="pj-sheet dialog-surface">
      <div class="pj-sheet-h sh-head">
        <span class="pay-icon" aria-hidden="true"><Icon name="image" :size="19"/></span><h2 id="pw2-h" ref="heading" tabindex="-1">مشروع منجز</h2>
        <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="busy || startBusy" @click="close"><Icon name="x" :size="18"/></button>
      </div>
      <div class="pw-body">
        <section v-for="(r, i) in rows" :key="r.id" class="pw-row" :aria-labelledby="'pw-title-' + r.id">
          <header><h3 :id="'pw-title-' + r.id">العمل {{ i + 1 }}</h3>
            <button type="button" class="cl-btn icon ghost sm" :aria-label="'حذف السطر ' + (i + 1)" :disabled="busy || r.uploading" @click="removeRow(i)"><Icon name="x" :size="15"/></button></header>
          <div class="pw-fields">
            <div class="pw-field"><label :for="'pw-customer-' + r.id">العميل</label><PastCustomer :row="r" :input-id="'pw-customer-' + r.id"/></div>
            <template v-if="r.customer.trim() && !r.cid">
              <label class="pw-field"><span>نوع العميل الجديد *</span><select class="input" v-model="r.customer_type" required><option value="" disabled>اختر النوع</option><option value="Individual">فرد</option><option value="Company">مؤسسة</option></select></label>
              <label class="pw-field"><span>هاتف العميل الجديد *</span><input class="input" v-model="r.phone" type="tel" dir="ltr" required></label>
            </template>
            <label class="pw-field"><span>اسم العمل</span><input class="input" name="title" v-model="r.title" placeholder="مثلًا: شعار، مطوية…"></label>
            <div class="pw-field" role="group" aria-label="الحالة"><span>الحالة</span>
              <ListPicker v-model="r.pick" :list="cols" value-key="id" noun="عمود" placeholder="اختر الحالة" :fixed="FIXED"
                :fixed-end="fixedEnd" list-title="قيد الإنجاز، في عمود" :adapter="colAd" move-note="طلباته تنتقل إلى"/></div>
            <label v-if="st(r) === 'done'" class="pw-field"><span>تاريخ التسليم</span><input class="input" type="date" name="date" v-model="r.date"></label>
            <label v-else-if="st(r)" class="pw-field"><span>موعد التسليم</span><input class="input" type="date" name="due" v-model="r.due"></label>
            <label class="pw-field"><span>السعر</span><input data-amount inputmode="text" class="input num" name="amount" v-model="r.amount" placeholder="0"></label>
            <label class="pw-field"><span>المقبوض</span><input data-amount inputmode="text" class="input num" name="paid" :class="{invalid: over(r)}" v-model="r.paid" placeholder="0" :aria-invalid="over(r) || null">
              <span v-if="over(r)" class="pj-what bad">المقبوض أكبر من السعر</span></label>
            <div v-if="needMode(r)" class="pw-field"><span>طريقة الدفع</span>
              <div class="pay-methods" role="group" aria-label="طريقة الدفع"><button v-for="m in modesOf(r)" :key="m[0]" type="button" :aria-pressed="r.mode === m[0]" @click="r.mode = m[0]">{{ m[1] }}</button></div></div>
            <label class="pw-field pw-upload"><span>صورة العمل</span>
              <input type="file" name="cover" accept="image/*" class="sr-only" :disabled="r.uploading || busy" @change="upload(r, $event)">
              <span class="pw-upload-line"><span class="cl-btn sm" aria-hidden="true"><Icon name="image" :size="15"/>{{ r.image ? 'تغيير الصورة' : 'اختر صورة' }}</span>
                <img v-if="r.image" :src="r.image" width="34" height="34" alt="">
                <span v-if="r.uploading || r.fileName" class="m">{{ r.uploading ? 'جارٍ الرفع…' : r.fileName }}</span></span></label>
            <div v-if="st(r) === 'done' || what(r)" class="pw-result">
              <span v-if="st(r) === 'done'" class="pw-tag" :class="old(r) ? 'old' : 'new'">{{ old(r) ? 'رصيد سابق' : 'بيع' }}</span>
              <b v-if="what(r)">{{ what(r) }}</b></div>
          </div>
        </section>
        <button ref="addButton" type="button" class="cl-btn ghost pw-add" :disabled="busy" @click="rows.push(blank())"><Icon name="plus" :size="15"/>إضافة سطر</button>
        <div class="pw-start">
          <span>بداية العمل بالبرنامج</span>
          <template v-if="startEd === null"><b>{{ date(startDay, true) }}</b>
            <button type="button" class="cl-link" :disabled="busy" @click="startEd = startDay">تعديل التاريخ</button></template>
          <template v-else><input class="input" type="date" v-model="startEd" aria-label="تاريخ البداية">
            <div class="btn-row"><button type="button" class="cl-btn sm primary" :disabled="startBusy || !startEd" @click="saveStart">حفظ التاريخ</button>
              <button type="button" class="cl-btn sm ghost" :disabled="startBusy" @click="startEd = null">إلغاء</button></div></template>
        </div>
      </div>
      <div class="pj-sheet-f">
        <div class="btn-row"><button type="button" class="cl-btn primary" :disabled="busy || startBusy || !sum.n || rows.some(r => r.uploading)" @click="save">{{ busy ? 'جارٍ الحفظ…' : 'حفظ الكل' }}</button>
          <button type="button" class="cl-btn" :disabled="busy || startBusy" @click="close">إلغاء</button></div>
        <span v-if="sum.n" class="pw-sum"><b>{{ sum.n }}</b> {{ sum.n === 1 ? 'مشروع' : 'مشاريع' }}<template v-if="sum.sale"> · بيع <b>{{ money(sum.sale) }}</b><template v-if="sum.got"> (قبضت {{ money(sum.got) }})</template><template v-if="sum.sale - sum.got > 0.005"> · الباقي <b class="pw-owe">{{ money(sum.sale - sum.got) }}</b></template></template><template v-if="sum.debts"> · دين سابق <b>{{ money(sum.debts) }}</b></template><template v-if="sum.live"> · {{ sum.live }} جارية</template></span>
      </div>
    </div>
  </div>`,
};
const ProjectsPage = {
  components: { Icon, PastWorksSheet },
  setup() {
    const { s, load } = useLoad(() => call("projects"));
    onMounted(load);
    watch(() => state.rev, load);
    const cust = ref(state.query.get("c") || ""), tab = ref("active"), pay = ref("all"), q = ref(""), cq = ref(""), sort = ref("new");
    const entry = ref(false), entryButton = ref(null), menu = ref(null), cpOpen = ref(false), clientButton = ref(null), clientSearch = ref(null);
    const search = ref(null), work = ref(null), workHeading = ref(null), workSheet = ref(null), image = ref(null), debt = ref(null);
    let formTrigger, workTrigger, menuTrigger;
    const manager = computed(() => state.boot.role === "manager");
    const norm = (x) => String(x || "").toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
    const customers = computed(() => {
      const query = norm(cq.value.trim());
      return (s.data?.customers || []).filter((c) => !query || norm(c.name).includes(query));
    });
    const mine = computed(() => (s.data?.projects || []).filter((p) => !cust.value || p.customer === cust.value));
    const counts = computed(() => {
      const result = { active: 0, waiting: 0, done: 0, archive: 0, all: mine.value.length };
      for (const p of mine.value) result[p.state]++;
      return result;
    });
    const sel = computed(() => (s.data?.customers || []).find((c) => c.customer === cust.value));
    const summaryCustomers = computed(() => cust.value ? Number(Boolean(sel.value)) : (s.data?.customers?.length || 0));
    const summaryOwed = computed(() => cust.value
      ? Number(sel.value?.owed) || 0
      : (s.data?.customers || []).reduce((total, c) => total + (Number(c.owed) || 0), 0));
    const owedDone = computed(() => mine.value.filter((p) => p.state === "done" && p.owed > 0.005).length);
    const SORTS = {
      new: (a, b) => String(b.date || "").localeCompare(String(a.date || "")),
      amount: (a, b) => (+b.amount || 0) - (+a.amount || 0),
      due: (a, b) => String(a.due || "9").localeCompare(String(b.due || "9")),
    };
    const shown = computed(() => {
      const query = norm(q.value.trim());
      return mine.value.filter((p) => (tab.value === "all" || p.state === tab.value)
        && (tab.value !== "done" || pay.value === "all" || (pay.value === "owed" ? p.owed > 0.005 : p.owed <= 0.005))
        && (!query || norm(p.title + " " + p.customer_name).includes(query)))
        .sort(SORTS[sort.value]).map((project) => ({ ...project, viewStatus: statusOf(project) }));
    });
    const shut = () => { menu.value = null; cpOpen.value = false; };
    onMounted(() => document.addEventListener("click", shut));
    onBeforeUnmount(() => document.removeEventListener("click", shut));
    const restore = (button) => nextTick(() => (button?.isConnected ? button : search.value)?.focus({ preventScroll: true }));
    const toggleClients = () => {
      const open = !cpOpen.value;
      shut();
      cpOpen.value = open;
      if (open && window.matchMedia("(pointer: fine)").matches) nextTick(() => clientSearch.value?.focus());
    };
    const pickCustomer = (name, focus = false) => {
      shut(); cust.value = name; cq.value = ""; tab.value = name ? "all" : "active"; pay.value = "all";
      if (focus) restore(clientButton.value);
    };
    const reset = () => { q.value = ""; sort.value = "new"; pickCustomer(""); search.value?.focus(); };
    const selectTab = (name) => { tab.value = name; pay.value = "all"; shut(); };
    const toggleMenu = (key, e) => {
      const open = menu.value !== key;
      shut();
      if (!open) return;
      menuTrigger = e.currentTarget;
      menu.value = key;
      if (window.matchMedia("(pointer: fine)").matches) {
        nextTick(() => menuTrigger?.nextElementSibling?.querySelector("a,button")?.focus());
      }
    };
    const dismissMenus = (e) => {
      if (!cpOpen.value && !menu.value) return;
      e.stopPropagation();
      const trigger = cpOpen.value ? clientButton.value : menuTrigger;
      shut(); restore(trigger);
    };
    const rowKey = (p) => p.kind + ":" + p.id;
    const initials = (t) => String(t || "?").trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
    const statusOf = (p) => {
      if (p.archive) return { text: "أرشيف" };
      if (p.state === "done") return { text: "مسلّم", tone: "ok" };
      if (p.due && daysFromToday(p.due) < 0) return { text: dueWord(p.due), tone: "bad" };
      if (p.price_pending) return { text: "بلا سعر", tone: "warn" };
      if (p.status_aside || p.state === "waiting") return { text: p.status || "ينتظر العميل", tone: "warn" };
      if (p.due && daysFromToday(p.due) === 0) return { text: "يُسلّم اليوم", tone: "info" };
      if (p.status) return { text: p.status, color: p.status_color, tone: p.status_id === "l-done" ? "ok" : p.status_id === "l-cours" ? "info" : "" };
      return { text: "—" };
    };
    const deadline = (p) => p.state === "done" || p.archive ? p.date : p.due || p.date;
    const dateLabel = (p) => p.state === "done" ? (p.kind === "past" ? "تاريخ العمل" : "التاريخ") : p.due ? "موعد التسليم" : "التاريخ";
    const shortDate = (value) => date(value, !!value && value.slice(0, 4) !== todayISO().slice(0, 4));
    const settled = (p) => p.state === "done" && p.amount > 0.005 && p.owed <= 0.005;

    const openEntry = (e) => { formTrigger = e.currentTarget; shut(); entry.value = true; };
    const closeEntry = () => { entry.value = false; restore(formTrigger || entryButton.value); };
    const loadWork = async () => {
      const current = work.value;
      current.loading = true; current.error = null;
      nextTick(() => workHeading.value?.focus());
      try { current.data = await call("archive_work", { name: current.project.id }); }
      catch (err) { current.error = err.message; }
      finally { current.loading = false; }
    };
    const openWork = (p, e) => {
      workTrigger = menu.value ? menuTrigger : e.currentTarget;
      shut();
      work.value = { project: p, data: null, loading: true, error: null };
      loadWork();
    };
    const closeWork = () => {
      if (debt.value?.busy) return;
      work.value = null; debt.value = null; image.value = null;
      if (!state.sheet) restore(workTrigger);
    };
    const showImage = (file) => {
      image.value = file;
      nextTick(() => workHeading.value?.focus());
    };
    const backToWork = () => {
      const selector = image.value ? `[data-aw-image="${CSS.escape(image.value.name)}"]` : "[data-aw-debt]";
      image.value = null; debt.value = null;
      nextTick(() => (workSheet.value?.querySelector(selector) || workHeading.value)?.focus());
    };
    const workEscape = () => {
      if (debt.value?.busy) return;
      if (image.value || debt.value) backToWork();
      else closeWork();
    };
    const isPic = (f) => /\.(png|jpe?g|webp|gif|svg)$/i.test(f.file_name || "");
    const files = computed(() => {
      const data = work.value?.data;
      if (!data) return [];
      const list = data.files || [];
      const cover = data.cover || work.value.project.image;
      return cover && !list.some((file) => file.file_url === cover)
        ? [{ name: "cover", file_name: "صورة الغلاف", file_url: cover, cover: true }, ...list] : list;
    });
    const startDebt = () => { debt.value = { amount: "", paid: "", busy: false, error: null }; nextTick(() => workHeading.value?.focus()); };
    const debtLeft = computed(() => (() => {
      const amount = moneyValue(debt.value?.amount), paid = moneyValue(debt.value?.paid);
      return amount > 0 && paid >= 0 ? cents(amount - paid) : null;
    })());
    const saveDebt = async () => {
      const draft = debt.value;
      if (!draft || draft.busy || debtLeft.value <= 0.005) return;
      draft.error = null; draft.busy = true;
      try {
        await call("reclassify_archive", { name: work.value.data.id, state: "owed", amount: cents(moneyValue(draft.amount)), paid: cents(moneyValue(draft.paid)),
          column: s.data?.stages?.columns?.[0]?.id || null }, true);
        toast("سُجّل الدين على العميل");
        draft.busy = false; closeWork(); state.rev++;
      } catch (e) { draft.error = e.message; }
      finally { draft.busy = false; }
    };
    const toOrders = () => {
      const a = work.value.data;
      state.sheet = { type: "order", fill: { from_archive: a.id, customer: { name: a.customer, customer_name: a.customer_name }, subject: a.title, description: a.description } };
      closeWork();
    };
    const newOrder = () => {
      const c = sel.value;
      state.sheet = c ? { type: "order", customer: { name: c.customer, customer_name: c.name } } : { type: "order" };
    };
    const statementUrl = computed(() => `/api/method/atelier.api.statement_pdf?name=${encodeURIComponent(cust.value)}&lang=fr`);
    const payNow = () => {
      const c = sel.value;
      if (c) state.sheet = { type: "payment", customer: { name: c.customer, customer_name: c.name } };
    };
    const delPast = async (p) => {
      const trigger = menuTrigger;
      shut();
      const accepted = await ask(`حذف العمل السابق «${p.title}»؟` + (p.owed > 0.005 ? "\nيُلغى دينه السابق بقيد تصحيح." : ""), { ok: "حذف العمل" });
      if (accepted) {
        try { await call("delete_past_work", { name: p.id }, true); toast("حُذف"); await load(); }
        catch (e) { toast(e.message, "error"); }
      }
      restore(trigger);
    };
    return { s, load, cust, tab, pay, q, cq, sort, entry, entryButton, menu, cpOpen, clientButton, clientSearch, search, work, workHeading, workSheet, image, debt,
      manager, customers, counts, sel, summaryCustomers, summaryOwed, owedDone, shown, toggleClients, pickCustomer, reset, selectTab, toggleMenu, dismissMenus, shut,
      rowKey, initials, deadline, dateLabel, shortDate, settled, openEntry, closeEntry, openWork, loadWork, closeWork, showImage,
      backToWork, workEscape, isPic, files, startDebt, debtLeft, saveDebt, toOrders, newOrder, statementUrl, payNow, delPast,
      PROJ_TABS, pdfUrl, date, money, go, state, keepDialogFocus };
  },
  template: `
  <div class="pj pj2" @keydown.esc="dismissMenus">
    <div class="pj-layout" :inert="work || entry ? true : null">
      <header class="tb-head ph pj-ph r3-ph">
        <div class="ph-title"><h1>المشاريع</h1></div>
        <dl v-if="s.data" class="workspace-summary pj-summary" aria-label="ملخص المشاريع">
          <div><dt>المشاريع</dt><dd class="num">{{ counts.all }}</dd></div>
          <div><dt>العملاء</dt><dd class="num">{{ summaryCustomers }}</dd></div>
          <div v-if="state.boot.can.finance"><dt>الباقي على العملاء</dt><dd class="num" :class="{bad: summaryOwed > 0.005}">{{ money(summaryOwed) }}</dd></div>
        </dl>
        <div class="btn-row pj-head-actions"><button v-if="manager" ref="entryButton" data-guide-open="projects-entry" type="button" class="cl-btn primary" :disabled="!s.data" @click="openEntry"><Icon name="plus" :size="16"/>مشروع منجز</button>
        </div>
      </header>
      <section class="pj-controls" aria-label="أدوات المشاريع">
        <div class="pj-stage-tabs" role="group" aria-label="مرحلة المشاريع"><button v-for="[key, label] in PROJ_TABS" :key="key" type="button" :data-guide-open="key === 'archive' ? 'projects-archive' : null" :aria-pressed="tab === key" @click="selectTab(key)">{{ label }}<b class="num">{{ counts[key] }}</b></button></div>
        <div class="pj-tools">
          <label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في المشاريع</span>
            <input ref="search" type="search" name="project" v-model="q" autocomplete="off" placeholder="ابحث باسم المشروع أو العميل…"></label>
          <div class="pj-tool-filters">
            <div class="cl-pop-host pj-cp-host">
              <button ref="clientButton" type="button" class="cl-btn pj-client-trigger" :class="{on: cust || cpOpen}" :aria-expanded="cpOpen" :aria-controls="cpOpen ? 'pj-client-menu' : null" @click.stop="toggleClients">
                <span>{{ sel ? sel.name : 'كل العملاء' }}</span><Icon name="down" :size="14"/></button>
              <div v-if="cpOpen" id="pj-client-menu" class="cl-pop pj-cpop" data-guide-window="projects-customer" @click.stop>
                <input ref="clientSearch" type="search" class="input" v-model="cq" name="customer" placeholder="ابحث عن عميل…" aria-label="ابحث عن عميل" autocomplete="off">
                <button v-if="cust" type="button" class="pj-crow" @click="pickCustomer('', true)"><span class="pj-av all"><Icon name="grid" :size="15"/></span><span class="pj-cn"><b>كل العملاء</b></span></button>
                <div class="pj-clist"><button v-for="c in customers" :key="c.customer" type="button" class="pj-crow" :class="{on: cust === c.customer}" @click="pickCustomer(c.customer, true)">
                  <span class="pj-av all" aria-hidden="true">{{ initials(c.name) }}</span><span class="pj-cn"><b>{{ c.name }}</b><small>{{ c.active + c.waiting + c.done + (c.archive || 0) }} مشروع</small></span>
                  <span v-if="c.owed > 0.005 && state.boot.can.finance" class="pj-owe num">{{ money(c.owed) }}</span></button>
                  <p v-if="!customers.length" class="m">لا عميل بهذا الاسم.</p></div>
              </div>
            </div>
            <label for="pj-sort" class="pj-sort-label">الترتيب</label>
            <select id="pj-sort" class="input pj-sort" v-model="sort" aria-label="ترتيب المشاريع"><option value="new">بالأحدث</option><option value="due">بالموعد</option><option value="amount">بالمبلغ</option></select>
          </div>
        </div>
      </section>
      <div class="pj-body">
        <section v-if="sel" class="pj-cust" aria-label="العميل المحدد">
          <span class="pj-av lg all" aria-hidden="true">{{ initials(sel.name) }}</span>
          <div class="pj-cust-n"><h2>{{ sel.name }}</h2><span class="m" v-if="sel.last">آخر مشروع {{ date(sel.last, true) }}</span></div>
          <div class="pj-k"><div>مشاريع<b class="num">{{ counts.all }}</b></div><div>جارية<b class="num">{{ counts.active + counts.waiting }}</b></div>
            <div v-if="state.boot.can.finance" :class="{bad: sel.owed > 0.005}">عليه<b class="num">{{ sel.owed > 0.005 ? money(sel.owed) : 'خالص' }}</b></div></div>
          <div class="btn-row pj-customer-actions">
            <button v-if="sel.owed > 0.005 && state.boot.can.payment" type="button" class="cl-btn primary" @click="payNow">استلمت دفعة</button>
            <button v-else-if="state.boot.can.order" type="button" class="cl-btn primary" @click="newOrder">طلب جديد له</button>
            <a class="cl-btn" :href="'/atelier/customers?c=' + encodeURIComponent(sel.customer)" @click.exact.prevent="go('/customers?c=' + encodeURIComponent(sel.customer))">ملف العميل</a>
            <a v-if="state.boot.can.finance" class="cl-btn pj-statement" aria-label="كشف حساب" :href="statementUrl" target="_blank" rel="noopener"><Icon name="file" :size="15"/><span>كشف حساب</span></a>
          </div>
        </section>
        <div v-if="tab === 'done' && counts.done" class="c4-seg pj-sub" role="group" aria-label="حالة الدفع">
          <button type="button" :aria-pressed="pay === 'all'" @click="pay = 'all'">الكل {{ counts.done }}</button>
          <button type="button" :aria-pressed="pay === 'owed'" @click="pay = pay === 'owed' ? 'all' : 'owed'">لم تُدفع {{ owedDone }}</button>
          <button type="button" :aria-pressed="pay === 'paid'" @click="pay = 'paid'">مدفوعة {{ counts.done - owedDone }}</button>
        </div>
        <p v-if="s.data && !s.error" class="pj-results" aria-live="polite">{{ shown.length }} من {{ counts.all }} مشروع</p>
        <div v-if="s.error" class="pj-empty" role="alert"><b>{{ s.error }}</b><button type="button" class="cl-btn" @click="load">إعادة المحاولة</button></div>
        <p v-else-if="!s.data" class="pj-empty m" role="status">جارٍ التحميل…</p>
        <div v-else-if="!shown.length" class="pj-empty">
          <b>{{ counts.all ? 'لا مشاريع مطابقة' : 'لا مشاريع هنا' }}</b>
          <span v-if="q" class="m">جرّب اسم مشروع أو عميل آخر.</span><span v-else-if="counts.all" class="m">اختر حالة أخرى لعرض المشاريع.</span>
          <button v-if="manager && !s.data.projects.length" type="button" class="cl-btn primary" @click="openEntry">مشروع منجز</button>
          <button v-else-if="q || cust || tab !== 'active' || pay !== 'all'" type="button" class="cl-btn" @click="reset">إعادة ضبط التصفية</button>
        </div>
        <section v-else-if="tab === 'archive'" class="pj-gal" aria-label="معرض الأرشيف">
          <button v-for="p in shown" :key="rowKey(p)" type="button" class="pj-gc" @click="openWork(p, $event)">
            <span class="pj-gi"><Icon name="image" :size="28"/><img v-if="p.image" :src="p.image" width="280" height="180" alt="" loading="lazy" @error="$event.target.hidden = true">
              <span v-if="p.files" class="pj-gn"><Icon name="image" :size="14"/>{{ p.files }} ملف</span></span>
            <span class="pj-gb"><b>{{ p.title }}</b><span class="pj-gd"><span>{{ p.customer_name }}</span><time v-if="p.date" :datetime="p.date">{{ date(p.date, true) }}</time></span></span>
          </button>
        </section>
        <div v-else class="pj-tw"><table class="pj-tbl" role="table" aria-label="قائمة المشاريع">
          <colgroup><col><col class="pj-col-client"><col class="pj-col-stage"><col class="pj-col-status"><col class="pj-col-date"><col class="pj-col-money"><col v-if="state.boot.can.finance" class="pj-col-money"><col class="pj-col-menu"></colgroup>
          <thead role="rowgroup"><tr role="row"><th scope="col">المشروع</th><th scope="col">العميل</th><th scope="col">المرحلة</th><th scope="col">الحالة</th>
            <th scope="col">{{ tab === 'done' ? 'التاريخ' : 'الموعد / التاريخ' }}</th><th scope="col">المبلغ</th>
            <th v-if="state.boot.can.finance" scope="col">الباقي</th><th scope="col"><span class="sr-only">خيارات</span></th></tr></thead>
          <tbody role="rowgroup"><tr v-for="p in shown" :key="rowKey(p)" role="row">
            <th scope="row"><component :is="p.kind === 'order' ? 'a' : 'button'" class="pj-cell" :type="p.kind !== 'order' ? 'button' : null"
              :href="p.kind === 'order' ? '/atelier?card=' + encodeURIComponent(p.id) : null"
              @click.exact.prevent="p.kind === 'order' ? go('/?card=' + encodeURIComponent(p.id)) : openWork(p, $event)">
              <span class="pj-th" :style="p.color && !p.image ? {background: p.color} : null"><Icon name="image" :size="17"/>
                <img v-if="p.image" :src="p.image" width="40" height="40" alt="" loading="lazy" @error="$event.target.hidden = true"></span>
              <span class="pj-t"><b>{{ p.title }}</b><small><bdi>{{ p.id }}</bdi></small></span>
            </component></th>
            <td role="cell" data-label="العميل"><button type="button" class="cl-link pj-client-link" @click="pickCustomer(p.customer, true)">{{ p.customer_name }}</button></td>
            <td role="cell" data-label="المرحلة"><span class="pj-st">{{ p.archive ? 'الأرشيف' : p.column || (p.state === 'done' ? 'التسليم' : '—') }}</span></td>
            <td role="cell" data-label="الحالة"><span class="pj-status" :class="p.viewStatus.tone"><i v-if="p.viewStatus.text !== '—'" :style="{background: p.viewStatus.color}"></i>{{ p.viewStatus.text }}</span></td>
            <td role="cell" :data-label="dateLabel(p)"><time v-if="deadline(p)" :datetime="deadline(p)" :title="date(deadline(p), true)">{{ shortDate(deadline(p)) }}</time><span v-else class="m">—</span></td>
            <td role="cell" class="num pj-amt" data-label="المبلغ">{{ !p.price_pending && p.amount ? money(p.amount) : '—' }}</td>
            <td v-if="state.boot.can.finance" role="cell" class="num pj-amt" :class="{bad: p.owed > 0.005, ok: settled(p)}" data-label="الباقي">
              {{ p.owed > 0.005 ? money(p.owed) : settled(p) ? 'خالص' : '—' }}</td>
            <td role="cell" class="pj-mc"><div class="pj-mh"><button type="button" class="cl-btn icon ghost" :aria-label="'خيارات ' + p.title"
              :aria-expanded="menu === rowKey(p)" @click.stop="toggleMenu(rowKey(p), $event)"><Icon name="more" :size="16"/></button>
              <div v-if="menu === rowKey(p)" class="pj-menu" data-guide-window="projects-actions" @click.stop>
                <template v-if="p.kind === 'order'"><a :href="'/atelier?card=' + encodeURIComponent(p.id)" @click.exact.prevent="go('/?card=' + encodeURIComponent(p.id))">فتح البطاقة</a>
                  <a :href="pdfUrl('Sales Order', p.id, 'الورشة — عربي')" target="_blank" rel="noopener" @click="shut">بون الطلب PDF</a></template>
                <button v-else type="button" @click="openWork(p, $event)">{{ p.archive ? 'فتح بطاقة الأرشيف' : 'فتح العمل السابق' }}</button>
                <button v-if="!sel" type="button" @click="pickCustomer(p.customer, true)">مشاريع {{ p.customer_name }}</button>
                <button v-if="p.kind === 'past' && manager" type="button" class="bad" @click="delPast(p)">حذف العمل السابق</button>
              </div></div></td>
          </tr></tbody>
        </table></div>
      </div>
    </div>
    <div v-if="work" class="overlay aw-overlay" @click.self="closeWork" role="dialog" aria-modal="true" aria-labelledby="aw-title" :data-guide-window="image ? 'project-image' : debt ? 'project-debt' : work.project.archive ? 'project-archive' : 'project-history'"
      @keydown.esc.stop.prevent="workEscape" @keydown.tab="keepDialogFocus">
      <section ref="workSheet" class="sheet form2 aw-sheet dialog-surface">
        <div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="image" :size="19"/></span><div><h2 id="aw-title" ref="workHeading" tabindex="-1">{{ image ? 'صورة العمل' : debt ? 'سُلّم بدَين' : work.data?.title || work.project.title }}</h2>
          <span class="muted">{{ work.project.customer_name }}<template v-if="work.project.date"> · {{ date(work.project.date, true) }}<template v-if="work.data?.last_date && work.data.last_date !== work.project.date"> — {{ date(work.data.last_date, true) }}</template></template></span></div>
          <button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" :disabled="debt?.busy" @click="closeWork"><Icon name="x" :size="18"/></button></div>
        <div class="aw-body">
          <figure v-if="image" class="aw-image"><img :src="image.file_url" :alt="image.file_name"><figcaption>{{ image.file_name }}</figcaption></figure>
          <form v-else-if="debt" id="aw-debt" class="aw-re" @submit.prevent="saveDebt">
            <p class="m">يُسجّل الباقي دينًا سابقًا على العميل بتاريخ العمل.</p>
            <div class="aw-re-f">
              <label class="f"><span class="lbl">السعر</span><input data-amount inputmode="text" class="input num" v-model="debt.amount" required></label>
              <label class="f"><span class="lbl">دُفع سابقًا</span><input data-amount inputmode="text" class="input num" v-model="debt.paid" placeholder="0"></label>
              <div class="field pay-account"><span class="label" id="aw-debt-summary">ملخّص الحساب</span><dl class="pay-summary" aria-labelledby="aw-debt-summary">
                <div><dt>الدين السابق</dt><dd class="bad">{{ debt.amount ? money(Math.max(0, debtLeft)) : '—' }}</dd></div>
              </dl></div>
            </div>
            <p v-if="debt.error" class="alert error" role="alert">{{ debt.error }}</p>
            <p v-else-if="debt.amount && debtLeft <= 0.005" class="alert error" role="alert">يجب أن يبقى جزء من السعر لتسجيل دين سابق.</p>
          </form>
          <p v-else-if="work.loading" class="muted" role="status">جارٍ التحميل…</p>
          <div v-else-if="work.error" class="pj-empty" role="alert"><b>{{ work.error }}</b><button type="button" class="cl-btn" @click="loadWork">إعادة المحاولة</button></div>
          <template v-else>
            <div class="aw-facts"><template v-if="work.project.archive"><span>التسليم غير مؤكّد</span><span>السعر غير مسجّل</span></template>
              <template v-else-if="state.boot.can.finance"><span v-if="work.project.amount">المبلغ <b>{{ money(work.project.amount) }}</b></span>
                <span v-if="work.project.owed > 0.005" class="bad">الباقي <b>{{ money(work.project.owed) }}</b></span></template>
              <span v-if="files.length">{{ files.length }} ملف</span><span v-if="work.data.source_group">المصدر {{ work.data.source_group }}</span></div>
            <p v-if="work.data.description" class="aw-desc">{{ work.data.description }}</p>
            <div v-if="files.length" class="aw-grid" :class="{'aw-grid-few': files.length <= 2}">
              <template v-for="f in files" :key="f.name">
                <button v-if="f.cover || isPic(f)" type="button" class="aw-f" :data-aw-image="f.name" @click="showImage(f)"><img :src="f.file_url" width="264" height="160" alt="" loading="lazy"><small :title="f.file_name">{{ f.file_name }}</small></button>
                <a v-else class="aw-f" :href="f.file_url" target="_blank" rel="noopener"><span class="aw-ext">{{ (f.file_name.split('.').pop() || '').toUpperCase() }}</span><small :title="f.file_name">{{ f.file_name }}</small></a>
              </template>
            </div><p v-else class="muted">لا ملفات لهذا العمل.</p>
          </template>
        </div>
        <div class="sh-foot"><div class="btn-row">
          <template v-if="image"><button type="button" class="cl-btn" @click="backToWork">العودة إلى البطاقة</button>
            <a class="cl-btn" :href="image.file_url" target="_blank" rel="noopener">فتح الصورة</a></template>
          <template v-else-if="debt"><button type="submit" form="aw-debt" class="cl-btn primary" :disabled="debt.busy || debtLeft <= 0.005">{{ debt.busy ? 'جارٍ…' : 'تأكيد الدين' }}</button>
            <button type="button" class="cl-btn" :disabled="debt.busy" @click="backToWork">رجوع</button></template>
          <template v-else>
            <template v-if="manager && work.data?.archive && work.project.archive">
              <button type="button" class="cl-btn primary aw-transfer" aria-label="انقله إلى الطلبات وسعّره" @click="toOrders"><span class="aw-long">انقله إلى الطلبات وسعّره</span><span class="aw-short">انقله وسعّره</span></button>
              <button type="button" class="cl-btn" data-aw-debt @click="startDebt">سُلّم بدَين</button></template>
            <button type="button" class="cl-btn" @click="closeWork">إغلاق</button></template>
        </div></div>
      </section>
    </div>
    <PastWorksSheet v-if="entry" :stages="s.data?.stages" :start="s.data?.start" @close="closeEntry" @saved="load" @start-saved="load"/>
  </div>`,
};
const GuideBody = {
  props: ["blocks", "printing"],
  template: `
    <div class="hc-body" v-if="blocks.length">
      <template v-for="([kind, value], i) in blocks" :key="i">
        <p v-if="kind === 'p'">{{ value }}</p>
        <h3 v-else-if="kind === 'h'">{{ value }}</h3>
        <ol v-else-if="kind === 'ol'" class="hc-ol"><li v-for="item in value" :key="item">{{ item }}</li></ol>
        <div v-else-if="kind === 'ex'" class="hc-ex"><span>مثال</span>{{ value }}</div>
        <div v-else-if="kind === 'tip' || kind === 'warn'" class="hc-note" :class="kind"><b>{{ kind === 'warn' ? 'انتبه' : 'نصيحة' }}</b>{{ value }}</div>
        <div v-else-if="kind === 'err'" class="hc-faq"><details v-for="[question, answer] in value" :key="question" :open="printing || null"><summary>{{ question }}</summary><p>{{ answer }}</p></details></div>
        <dl v-else-if="kind === 'dl'" class="hc-dl"><template v-for="[term, meaning] in value" :key="term"><dt>{{ term }}</dt><dd>{{ meaning }}</dd></template></dl>
      </template>
    </div>`,
};
const GUIDE_GROUPS = [
  ["الطلبات والعملاء", "orders", ["العمل اليومي"]],
  ["الدفعات والصناديق", "wallet", ["المال"]],
  ["المخزون والأسعار", "box", ["المخزون والأسعار"]],
  ["الإعدادات والأدوات", "gear", ["البداية", "أدوات"]],
];
const GUIDE_DESTINATIONS = {
  "/": "الرئيسية", "/today": "الرئيسية", "/orders": "الطلبات", "/orders/new": "طلبًا جديدًا", "/projects": "المشاريع",
  "/customers": "العملاء", "/suppliers": "الموردين", "/money": "المال", "/box": "صندوقي", "/stock": "المخزون",
  "/prices": "قائمة الأسعار", "/calc": "حاسبة التكلفة", "/reports": "التقارير", "/settings": "الإعدادات",
  "/team": "الفريق", "/board-settings": "أعمدة اللوحة",
};
const GuidePage = {
  components: { Icon, GuideBody },
  setup() {
    const all = ref([]), shots = ref({}), q = ref(""), cur = ref(null), group = ref(null);
    const lit = ref(null), printing = ref(false), pending = ref(true), failed = ref(false), content = ref(null), noImage = ref(false);
    const role = tourRole();
    const allowed = computed(() => all.value.filter(canReadGuide));
    const quickIds = role === "worker" ? [productionGuideId() || "worker", "screen-orders", "search", "faq"]
      : role === "manager" ? ["order", "payments", "delivery", "expense"]
      : ["order", "payments", "delivery", "box"];
    const quick = computed(() => quickIds.map((id) => allowed.value.find((s) => s.id === id)).filter(Boolean));
    const categories = computed(() => GUIDE_GROUPS.map(([label, icon, groups]) => ({ label, icon,
      articles: allowed.value.filter((s) => groups.includes(s.group) && !quickIds.includes(s.id)),
    })).filter((g) => g.articles.length));
    const articleIcons = { order: "orders", payments: "wallet", delivery: "check", expense: "out", box: "box",
      "design-work": "file", "print-work": "printer", worker: "users", "screen-orders": "grid", search: "search", faq: "help" };
    const norm = (v) => v.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ًٌٍَُِّْـ]/g, "");
    const stepsFor = (s) => (s?.walk || []).filter((w) => !w.roles || guideRoleMatches(w.roles));
    const keywords = { sale: "عميل طلب تسبيق بائع مسار", order: "طلب طلبية", payments: "دفع تحصيل قبض دفعة", delivery: "سلّم تسليم فاتورة",
      partial: "تسليم جزئي", docs: "طباعة فاتورة بون", returns: "إرجاع إلغاء مرتجع", roles: "كلمة المرور مستخدم", stock: "ورق مخزون" };
    const matches = computed(() => {
      const terms = norm(q.value.trim()).split(/\s+/).filter(Boolean);
      if (!terms.length) return [];
      return allowed.value.map((s) => {
        const title = norm([s.task, s.title, s.desc, keywords[s.id] || ""].join(" "));
        const body = norm([s.group, ...stepsFor(s).map((w) => `${w.t} ${w.d}`), s.read?.steps, s.body].flat(Infinity).join(" "));
        const rank = terms.filter((word) => title.includes(word)).length;
        return { s, rank, match: terms.every((word) => title.includes(word) || body.includes(word)) };
      }).filter((r) => r.match).sort((a, b) => b.rank - a.rank || Number(quickIds.includes(b.s.id)) - Number(quickIds.includes(a.s.id))).map(({ s }) => s);
    });
    const sec = computed(() => allowed.value.find((s) => s.id === cur.value));
    const articles = computed(() => printing.value ? allowed.value : sec.value ? [sec.value] : []);
    const reading = (s) => {
      const walk = stepsFor(s);
      if (s.read) return s.read.steps.map(([t, d]) => ({ t, d }));
      if (walk.length) return walk.slice(0, 4);
      if (s.body[0]?.[0] === "ol") return s.body[0][1].slice(0, 4).map((t) => ({ t }));
      return [];
    };
    const extraSteps = (s) => s.read ? [] : stepsFor(s).slice(4);
    const extraBlocks = (s) => {
      if (!reading(s).length || s.read || stepsFor(s).length) return s.body;
      const [first, ...rest] = s.body;
      return first[1].length > 4 ? [["ol", first[1].slice(4)], ...rest] : rest;
    };
    const shot = computed(() => {
      if (!sec.value || noImage.value) return null;
      const s = sec.value;
      const name = s.read?.image || (stepsFor(s).length === s.walk?.length && s.id);
      return name && shots.value[name] ? { ...shots.value[name], name } : null;
    });
    const load = async () => {
      pending.value = true; failed.value = false;
      try {
        [all.value, shots.value] = await Promise.all([loadGuide(), loadShots()]);
        const want = state.query.get("s"), from = state.query.get("from");
        const production = productionGuideId();
        const hit = want ? allowed.value.find((s) => s.id === want)
          : from && (production && allowed.value.find((s) => s.id === production && s.page.includes(from))
            || allowed.value.find((s) => s.pageContext === pageKey(from))
            || allowed.value.find((s) => s.page.includes(from)));
        if (hit) cur.value = hit.id;
      } catch { failed.value = true; }
      finally { pending.value = false; }
    };
    onMounted(load);
    const retry = () => location.reload();
    const focusTitle = async () => {
      await nextTick();
      content.value?.querySelector("[data-guide-title]")?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    };
    const open = (id) => { cur.value = id; lit.value = null; noImage.value = false; focusTitle(); };
    const back = () => {
      if (state.query.has("s") || state.query.has("from")) { go("/help"); return; }
      cur.value = null;
      focusTitle();
    };
    // The sidebar can reopen /help while its component is already showing a lesson or search results.
    watch(() => state.query, (query) => {
      if (route.value.name !== "help" || query.has("s") || query.has("from")) return;
      cur.value = null;
      q.value = "";
      group.value = null;
    });
    const toggleGroup = (label) => { group.value = group.value === label ? null : label; };
    const target = (s) => s.id === "board" && role !== "manager" ? "/orders" : s.go;
    const targetLabel = (s) => `افتح ${GUIDE_DESTINATIONS[target(s)?.split("?")[0]] || "الشاشة"}`;
    const showMe = (id, stage = 0) => startGuideTour(id, stage);
    const windowLessons = (s) => pageWindows(s.pageContext, state.boot.role);
    const printAll = async () => {
      printing.value = true;
      document.body.classList.add("gd-printing");
      await nextTick();
      try { window.print(); }
      finally { printing.value = false; document.body.classList.remove("gd-printing"); }
    };
    return { articles, quick, articleIcons, categories, content, q, group, matches, sec, shot, lit, noImage, pending, failed, retry, open, back,
      toggleGroup, printing, reading, extraSteps, extraBlocks, stepsFor, showMe, printAll, startTour, target, targetLabel, guideAsset, windowLessons, go };
  },
  template: `
  <div ref="content" class="workspace-page reference-page reference-guide">
    <header v-if="!sec && !printing" class="reference-head">
      <div class="reference-heading" data-guide-launcher><h1 tabindex="-1" :data-guide-title="q.trim() ? null : ''">دليل الاستخدام</h1></div>
      <label class="cl-search reference-search"><Icon name="search" :size="17"/><input type="search" v-model="q" aria-label="بحث في الدليل" placeholder="ابحث عن مهمة، مثل دفعة أو تسليم"></label>
    </header>
    <p v-if="pending" class="ws-loading" role="status">جارٍ تحميل الدليل…</p>
    <div v-else-if="failed" class="reference-card alert error" role="alert">تعذّر تحميل الدليل. <button type="button" class="cl-btn sm" @click="retry">إعادة المحاولة</button></div>
    <template v-else>
      <template v-if="!printing && !sec">
        <section v-if="q.trim()" class="reference-card reference-results-list" aria-labelledby="gd-results">
          <h2 id="gd-results" tabindex="-1" data-guide-title>نتائج البحث</h2>
          <p v-if="!matches.length" role="status">لا توجد نتائج. جرّب كلمة أقصر أو اسم الإجراء.</p>
          <a v-for="s in matches" :key="s.id" class="reference-row" :href="'/atelier/help?s=' + s.id" @click.prevent="open(s.id)">
            <b>{{ s.task }}</b><Icon name="next" :size="16"/>
          </a>
        </section>
        <template v-else>
          <section aria-labelledby="gd-quick">
            <h2 id="gd-quick">المهام الشائعة</h2>
            <div class="guide-quick">
              <a v-for="s in quick" :key="s.id" :href="'/atelier/help?s=' + s.id" @click.prevent="open(s.id)">
                <span class="reference-icon"><Icon :name="articleIcons[s.id]" :size="21"/></span>
                <span><b>{{ s.task }}</b><small>{{ s.desc }}</small></span><Icon class="guide-arrow" name="next" :size="16"/>
              </a>
            </div>
          </section>
          <section class="reference-card reference-topics" aria-labelledby="gd-topics">
            <h2 id="gd-topics">موضوعات أخرى</h2>
            <div class="reference-groups">
              <button v-for="(g, i) in categories" :key="g.label" type="button" class="cl-btn" :aria-expanded="group === g.label" :aria-controls="'gd-group-' + i" @click="toggleGroup(g.label)">
                <Icon :name="g.icon" :size="16"/><span>{{ g.label }}</span><Icon class="guide-arrow" name="down" :size="14"/>
              </button>
            </div>
            <div v-for="(g, i) in categories" v-show="group === g.label" :id="'gd-group-' + i" :key="g.label" class="reference-topic-list">
              <a v-for="s in g.articles" :key="s.id" class="reference-row" :href="'/atelier/help?s=' + s.id" @click.prevent="open(s.id)">
                <b>{{ s.task }}</b><Icon name="next" :size="16"/>
              </a>
            </div>
          </section>
        </template>
        <footer class="reference-tools btn-row">
          <button type="button" class="cl-link" @click="startTour"><Icon name="help" :size="15"/>الجولة التعريفية</button>
          <button type="button" class="cl-link" @click="printAll"><Icon name="printer" :size="15"/>طباعة الدليل</button>
        </footer>
      </template>
      <button v-if="sec && !printing" class="cl-link reference-back" type="button" @click="back"><Icon name="back" :size="15"/>{{ q.trim() ? 'رجوع إلى نتائج البحث' : 'رجوع إلى الدليل' }}</button>
      <article v-for="s in articles" :key="s.id" class="hc-art shown" :aria-label="s.task">
        <header class="reference-article-head">
          <div class="reference-heading" data-guide-launcher><div><h1 v-if="!printing" tabindex="-1" data-guide-title>{{ s.task }}</h1><h2 v-else>{{ s.task }}</h2>
            <p v-if="!printing && (s.read?.location || s.pageContext)">{{ s.read?.location || s.title }}</p></div></div>
          <div v-if="!printing && target(s)" class="btn-row hc-acts"><a class="cl-btn primary" :href="'/atelier' + target(s)" @click.prevent="go(target(s))">{{ targetLabel(s) }} <Icon name="next" :size="15"/></a></div>
        </header>
        <template v-if="printing">
          <ol v-if="(stepsFor(s).length ? stepsFor(s) : reading(s)).length" class="hc-ol"><li v-for="(step, n) in stepsFor(s).length ? stepsFor(s) : reading(s)" :key="n"><b>{{ step.t }}</b> {{ step.d }}</li></ol>
          <GuideBody :blocks="stepsFor(s).length ? s.body : extraBlocks(s)" :printing="printing"/>
        </template>
        <template v-else>
          <div v-if="reading(s).length" class="hc-walk" :class="{noshot: !shot}">
            <section aria-label="الخطوات">
              <h2>الخطوات</h2>
              <ol class="hc-steps">
                <li v-for="(step, n) in reading(s)" :key="n">
                  <component :is="shot?.points?.[n] ? 'button' : 'div'" :class="{'guide-step-static': !shot?.points?.[n]}" :type="shot?.points?.[n] ? 'button' : null" :aria-pressed="shot?.points?.[n] ? lit === n : null" @click="shot?.points?.[n] && (lit = n)">
                    <span class="hc-n" aria-hidden="true">{{ n + 1 }}</span><span><b>{{ step.t }}</b><span v-if="step.d" class="guide-step-text">{{ step.d }}</span></span>
                  </component>
                </li>
              </ol>
            </section>
            <figure v-if="shot" class="hc-shot">
              <div class="guide-figure"><img :src="guideAsset(shot.name + '.png')" :alt="s.read?.imageAlt || s.task + ' في رقمي'" :width="shot.w" :height="shot.h" @error="noImage = true">
                <template v-for="(point, n) in shot.points.slice(0, reading(s).length)" :key="n">
                  <button v-if="point" type="button" class="hc-hs" :class="{on: lit === n}" :style="{left: point[0] + '%', top: point[1] + '%'}" :aria-label="'الخطوة ' + (n + 1) + '، ' + reading(s)[n].t" :aria-pressed="lit === n" @click="lit = n">{{ n + 1 }}</button>
                </template>
              </div>
              <figcaption>مثال من رقمي ببيانات تجريبية</figcaption>
            </figure>
          </div>
          <GuideBody v-else :blocks="s.body"/>
          <details v-if="reading(s).length && (extraSteps(s).length || extraBlocks(s).length)" class="guide-more">
            <summary>{{ s.read?.details || 'مزيد من التفاصيل' }}</summary>
            <ol v-if="extraSteps(s).length" class="hc-ol" start="5"><li v-for="step in extraSteps(s)" :key="step.t"><b>{{ step.t }}</b> {{ step.d }}</li></ol>
            <GuideBody :blocks="extraBlocks(s)"/>
          </details>
        </template>
        <div v-if="s.pageContext && windowLessons(s).length" class="guide-window-lessons">
          <details class="guide-more" :open="printing || null"><summary>شرح النوافذ في هذه الشاشة</summary>
            <div class="hc-faq">
              <details v-for="lesson in windowLessons(s)" :key="lesson.name" :open="printing || null">
                <summary>{{ lesson.name }}</summary><p>{{ lesson.entry }}</p>
                <ol class="hc-ol"><li v-for="step in lesson.steps" :key="step.title"><b>{{ step.title }}</b> {{ step.text }}</li></ol>
              </details>
            </div>
          </details>
        </div>
        <div v-if="!printing && stepsFor(s).length" class="guide-tour-link">
          <button type="button" class="cl-link" @click="showMe(s.id)"><Icon name="help" :size="15"/>جولة على الشاشة</button>
          <details v-if="s.stages?.length > 1" class="guide-more">
            <summary>الانتقال إلى خطوة في الجولة</summary>
            <button v-for="(stage, i) in s.stages" :key="i" type="button" class="reference-row" @click="showMe(s.id, i)">{{ stage.t }}<Icon name="next" :size="15"/></button>
          </details>
        </div>
      </article>
    </template>
  </div>`,
};
const AISettings = {
  data:()=>({google:false,configured:false,model:"",models:[],custom:false,replacing:false,verified:false,savedModel:"",busy:true,message:"",error:""}),
  async mounted(){
    try{Object.assign(this,await call("ai_status"));await this.refreshModels();Object.assign(this,await call("market_google",{},true));}catch(e){this.error=e.message;}finally{this.busy=false;}
  },
  methods:{
    async refreshModels(){
      this.replacing=false;this.verified=false;this.savedModel=this.model;
      this.custom=false;
      this.models=[];
      if(!this.configured)return;
      try{
        const list=await call("ai_models",{},true);
        if(Array.isArray(list))this.models=list;
      }catch{}
    },
    async testConnection(){
      if(this.model!==this.savedModel || (this.replacing && this.$refs.secret.value)){
        this.error="احفظ التغييرات أولاً لاختبارها.";return;
      }
      if(this.busy)return;
      this.busy=true;this.error="";this.message="";
      try{
        this.verified=false;
        const r=await call("test_ai_connection",{},true);
        this.verified=!!r.ok;
        if(r.ok)this.message="نجح اختبار النموذج المحفوظ "+r.model;
        else this.error=r.message;
      }catch{this.error="تعذّر اختبار الاتصال الآن.";}
      finally{this.busy=false;}
    },
    async verifyGoogle(){
      this.error="";this.message="";this.busy=true;
      try{const r=await call("test_google",{},true);this.message=r.ok?"نجح الوصول للنموذج "+r.model+" · اختبر البحث من التسعير":"تعذر الوصول. رمز "+r.code;}
      catch(e){this.error=e.message;}finally{this.busy=false;}
    },
    async googleKey(clear=false){
      if(clear && !await ask("حذف مفتاح بحث Google لهذه الشركة؟"))return;
      const field=this.$refs.googleKey;
      this.busy=true;this.error="";this.message="";
      try{
        const status=await call("market_google",{password:clear?"":field.value.trim()},true);
        this.google=status.google;this.message=this.google?"مفتاح Google محفوظ":"لا يوجد مفتاح Google محفوظ";
      }catch(e){this.error=e.message;}finally{field.value="";this.busy=false;}
    },
    async save(disable){
      if(this.busy || (disable && !await ask("حذف المفتاح المحفوظ لهذه الشركة وتعطيل الاستشارة؟")))return;
      this.busy=true;this.error="";this.message="";
      const field=this.$refs.secret;
      try{
        const result=await call("save_ai_settings",{password:disable || (this.configured && !this.replacing)?"":field.value,model:this.model,disable:disable?1:0},true);
        Object.assign(this,result);
        await this.refreshModels();
        this.message=disable?"عُطلت الاستشارة":"حُفظت الإعدادات محليًا. لم يتم اختبار الاتصال.";
      }catch(e){this.error=e.message;}finally{field.value="";this.busy=false;}
    }
  },
  template:`<section class="st2-card">
    <div class="st2-grp"><div class="st2-lbl"><b>مفتاح OpenAI</b><span>يُحفظ مشفّرًا على خادم نسق لهذه الشركة. التحليل المحلي يعمل دون مفتاح.</span></div>
    <div class="st2-fields">
      <div class="ai-key-state" :class="{saved:configured}" role="status">
        <div><b>{{configured?'✓ مفتاح محفوظ':busy?'جارٍ التحقق…':'لم يُحفظ مفتاح بعد'}}</b>
        <span v-if="configured">{{verified?'نجح اختبار الاتصال':'المفتاح مشفّر على الخادم'}} · <bdi>{{savedModel}}</bdi></span></div>
        <bdi v-if="configured" class="ai-mask" aria-label="المفتاح مخفي">•••• •••• ••••</bdi>
        <button v-if="configured" type="button" class="cl-btn" :disabled="busy" @click="replacing=!replacing;$refs.secret.value=''">{{replacing?'إلغاء الاستبدال':'تغيير المفتاح'}}</button>
      </div>
      <label v-show="!configured || replacing" class="cl-fgroup">مفتاح API<input ref="secret" class="input" type="password" autocomplete="new-password" spellcheck="false" dir="ltr" :disabled="busy || (configured && !replacing)" :placeholder="configured?'اتركه فارغًا للاحتفاظ بالمفتاح':'sk-…'"></label>
      <label class="cl-fgroup">اختيار النموذج
        <select class="input ai-model-select" dir="ltr" :disabled="busy" :value="custom?'manual':model" @change="custom=$event.target.value==='manual'; if(!custom)model=$event.target.value">
          <option v-if="!models.includes(model)" :value="model">{{model}}</option>
          <option v-for="id in models" :key="id" :value="id">{{id}}</option>
          <option value="manual">إدخال اسم آخر يدويًا</option>
        </select>
      </label>
      <input v-if="custom" aria-label="اسم النموذج يدويًا" class="input" dir="ltr" v-model.trim="model" :disabled="busy" maxlength="91">
      <p v-if="!busy">{{!configured?'تظهر خيارات حسابك بعد حفظ المفتاح.':models.length?'نماذج المحادثة المتاحة لحسابك. اختبر النموذج بعد الحفظ.':'تعذّر تحميل القائمة. يمكنك إدخال الاسم يدويًا.'}}</p>
      <p>بعد الحفظ، اختبر الاتصال بطلب تجريبي قصير دون بيانات عملاء. قد يترتب على الاختبار والاستخدام رسوم.</p>
      <div class="btn-row"><button class="cl-btn primary" type="button" :disabled="busy" @click="save(false)">حفظ الإعدادات</button>
      <button v-if="configured" type="button" class="cl-btn" :disabled="busy" @click="testConnection">اختبار الاتصال</button>
      <button v-if="configured" type="button" class="cl-btn" :disabled="busy" @click="save(true)">حذف المفتاح وتعطيل الاستشارة</button></div>
      <details><summary>بحث Google داخل التسعير · {{google?'مفتاح محفوظ':'اختياري'}}</summary>
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">إنشاء مفتاح Google</a> <button class="cl-btn" type="button" v-if="google" :disabled="busy" @click="verifyGoogle">اختبار المفتاح دون توليد</button><label>مفتاح Gemini API<input ref="googleKey" type="password" autocomplete="new-password" class="input" dir="ltr"></label>
        <button type="button" class="cl-btn" :disabled="busy" @click="$refs.googleKey.value.trim()&&googleKey()">حفظ مفتاح Google</button>
        <button type="button" v-if="google" class="cl-btn" :disabled="busy" @click="googleKey(true)">حذف مفتاح Google</button></details>
      <p v-if="error" role="alert" class="alert error">{{error}}</p><p v-if="message" role="status">{{message}}</p>
    </div></div></section>`
};

const SettingsPage = {
  props: ["start"], components: { AISettings, Icon, Avatar, BoardSettings, PricesPage, TeamPage, ListEditor, OpeningGroup, YearPanel, ImportPanel, SetupPanel },
  setup(props) {
    const { s, load } = useLoad(() => call("settings"));
    onMounted(load);
    const forms = reactive(new Map()); provide("stForms", forms);
    const dirtyForms = computed(() => [...forms.values()].filter((x) => x.dirty));
    const start = props.start || state.query.get("tab");
    const groupOf = (id) => SETTINGS_GROUPS.find((g) => g[1].some(([key]) => id === key));
    const tab = ref(start === "board" ? "columns" : groupOf(start) ? start : null);
    const group = ref(groupOf(tab.value)?.[0] || SETTINGS_GROUPS[0][0]);
    const entries = computed(() => SETTINGS_GROUPS.find(([name]) => name === group.value)[1]);
    const sq = ref(""), body = ref(null), heading = ref(null);
    const norm = (x) => x.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ًٌٍَُِّْـ]/g, "");
    const sres = computed(() => {
      const terms = norm(sq.value.trim()).split(/\s+/).filter(Boolean);
      if (!terms.length) return [];
      const titles = Object.fromEntries(SETTINGS_GROUPS.flatMap((g) => g[1].map(([id, , title]) => [id, title])));
      return SETTINGS_INDEX.filter(([words, id, section]) => terms.every((word) => norm(words + " " + section + " " + titles[id]).includes(word)))
        .map(([, tab, sec]) => ({ tab, sec, page: titles[tab] }));
    });
    const focusSection = async (section, keywords = "") => {
      await nextTick();
      const label = section && [...(body.value?.querySelectorAll(".st2-lbl b, h3, b") || [])].find((el) => el.textContent.trim() === section);
      if (!label) { heading.value?.focus(); return; }
      const area = label.closest(".st2-grp") || label.parentElement;
      area.scrollIntoView({ block: "center" });
      area.classList.add("st2-hl");
      setTimeout(() => area.classList.remove("st2-hl"), 1800);
      const terms = norm(keywords.trim()).split(/\s+/).filter(Boolean);
      const match = terms.length && [...area.querySelectorAll("label")].find((el) =>
        terms.every((word) => norm(el.textContent).includes(word)));
      const field = match?.querySelector("input:not([type=file]), select, textarea");
      (field || area.querySelector("input:not([type=file]), select, textarea, button"))?.focus({ preventScroll: true });
    };
    // what a workshop still needs before official invoices
    const READY = [["name_ar", "الاسم"], ["phone", "الهاتف"], ["address", "العنوان"], ["logo", "الشعار"], ["rc", "RC"], ["nif", "NIF"]];
    const ready = computed(() => { const done = READY.filter((x) => String(p[x[0]] || "").trim()); return { items: READY.map((x) => ({ label: x[1], ok: done.includes(x) })), pct: Math.round(done.length / READY.length * 100), missing: READY.length - done.length }; });
    const navFlag = (key) => {
      if (!s.data) return "";
      if (key === "profile" && ready.value.missing) return "ناقص " + ready.value.missing;
      if (key === "mail" && !s.data.email?.configured) return "غير مهيّأ";
      if (key === "backup" && !s.data.backups?.length) return "لا نسخ";
      return "";
    };
    const p = reactive({}), docs = reactive({}), alerts = reactive({});
    watch(() => s.data, (v) => { if (v) { Object.assign(p, v.profile); Object.assign(docs, v.docs); Object.assign(alerts, v.alerts); } });
    const busy = ref(null), err = ref(null);
    const run = async (key, fn, msg) => { busy.value = key; err.value = null; try { const r = await fn(); if (msg) toast(msg); return r; } catch (e) { err.value = e.message; } finally { busy.value = null; } };
    const saveProfile = () => run("profile", async () => { Object.assign(p, await call("save_profile", { profile: JSON.stringify(p) }, true)); state.boot.company_label = p.name_ar || state.boot.company_label; }, "حُفظت بيانات المطبعة");
    const logoInput = ref(null);
    const onLogo = (e) => run("logo", async () => {
      const f = e.target.files?.[0]; if (!f) return;
      const fd = new FormData(); fd.append("file", f, f.name); fd.append("is_private", "0"); fd.append("doctype", "Company"); fd.append("docname", state.boot.company);
      const res = await fetch("/api/method/upload_file", { method: "POST", body: fd, credentials: "same-origin", headers: { "X-Frappe-CSRF-Token": window.csrf_token } });
      if (!res.ok) throw new Error(serverMessage(await res.json().catch(() => ({}))));
      p.logo = (await res.json()).message.file_url; e.target.value = "";
    }, "رُفع الشعار — اضغط «حفظ»");
    const saveDocs = () => run("docs", async () => Object.assign(docs, await call("save_doc_settings", { docs: JSON.stringify(docs) }, true)), "حُفظت إعدادات الوثائق");
    const saveAlerts = () => run("alerts", async () => Object.assign(alerts, await call("save_alerts", { alerts: JSON.stringify(alerts) }, true)), "حُفظت التنبيهات");
    // accounts
    const nu = reactive({ email: "", full_name: "", role: "sales" }), link = ref(null);
    // password window: set it now (tell it to the employee) or send a link to choose it
    const pw = ref(null);
    const openPw = (email, name, fresh = false) => { pw.value = { email, name: name || email, mode: "set", password: "", show: false, url: null, done: false, fresh }; };
    const setPw = () => run("pw", async () => { await call("set_user_password", { email: pw.value.email, password: pw.value.password }, true); pw.value.done = true; }, "حُفظت كلمة السر");
    const makeLink = () => run("pw", async () => { pw.value.url = await call("reset_link", { email: pw.value.email }, true); });
    const pwWa = computed(() => pw.value?.url ? "https://wa.me/?text=" + encodeURIComponent(`حسابك في رقمي (${pw.value.email}): اختر كلمة سرك من هذا الرابط\n${pw.value.url}`) : null);
    const saveUser = (u) => run("user", async () => {
      const r = await call("save_user", u ? { email: u.name, full_name: u.full_name, role: u.role, enabled: u.enabled, purchase_reviewer: u.purchase_reviewer ? 1 : 0 } : { ...nu }, true);
      if (!u) { openPw(r.name || nu.email, nu.full_name, true); nu.email = ""; nu.full_name = ""; }
      await load();
    }, u ? "حُفظ الحساب" : "أُنشئ الحساب");
    const addToTeam = (u) => run("team", async () => {
      const team = await call("add_to_team", { email: u.name }, true);
      state.boot.team_members = team; state.boot.team = team.map((m) => m.name); await load();
    }, "أُضيف إلى الفريق");
    const resetLink = (u) => openPw(u.name, u.full_name);
    const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast("نُسخ الرابط"); } catch { /* user can select it */ } };
    // funds
    const renameFund = (f) => run("fund", () => call("rename_fund", { account: f.name, label: f.account_name }, true), "حُفظ الاسم");
    const newFund = reactive({ label: "", type: "Cash" }), newMode = reactive({ label: "", account: null });
    const refreshModes = async () => { await load(); state.boot.modes = (await call("boot")).modes; };
    const addFund = () => run("fund", async () => { await call("add_fund", { label: newFund.label, fund_type: newFund.type }, true); newFund.label = ""; await load(); }, "أُضيف الصندوق");
    const removeFund = async (x) => { if ((await ask(`حذف «${x.account_name}»؟\nيختفي من قائمة الصناديق. الحركات السابقة تبقى في السجل.`))) run("fund", async () => { await call("remove_fund", { account: x.name }, true); await load(); }, "حُذف الصندوق"); };
    const addMode = () => run("mode", async () => { await call("add_mode", { label: newMode.label, account: newMode.account }, true); newMode.label = ""; newMode.account = null; await refreshModes(); }, "أُضيفت الطريقة");
    const removeMode = async (m) => { if ((await ask(`حذف «${m.label}»؟ تبقى الدفعات السابقة كما هي.`))) run("mode", async () => { await call("remove_mode", { value: m.value }, true); await refreshModes(); }, "حُذفت الطريقة"); };
    const setMode = (m) => run("mode", async () => { await call("set_mode_account", { mode: m.value, account: m.account, label: m.label }, true); await refreshModes(); }, "حُفظ");
    const backup = () => run("backup", async () => { s.data.backups = await call("backup_now", {}, true); }, "أُنشئت نسخة احتياطية");
    const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.round(b / 1024) + " KB");
    const sample = computed(() => { const net = 18000, tax = docs.tva ? net * (+docs.tva_rate || 0) / 100 : 0; return { net, tax, total: net + tax }; });
    const preview = ref(false), previewClose = ref(null);
    watch(preview, async (open) => { if (open) { await nextTick(); previewClose.value?.focus(); } });
    const mail = reactive({ email_id: "", smtp_server: "", smtp_port: 587, security: "tls", login_id: "", password: "" }), mailTo = ref("");
    watch(() => s.data, (v) => { if (v && v.email) Object.assign(mail, { ...v.email, password: "" }); }, { immediate: true });
    const MAIL_PRESETS = [["Gmail", "smtp.gmail.com", 587, "tls"], ["Outlook", "smtp.office365.com", 587, "tls"], ["Yahoo", "smtp.mail.yahoo.com", 465, "ssl"]];
    const saveMail = () => run("mail", async () => { Object.assign(mail, { ...(await call("save_email", { cfg: JSON.stringify(mail) }, true)), password: "" }); }, "حُفظ البريد");
    const fold = reactive({ enabled: 0, display_root: "D:\\نسق", sub: "العملاء", order: "date_first", available: false }), foldDone = ref(null);
    watch(() => s.data, (v) => { if (v && v.folders) Object.assign(fold, v.folders); }, { immediate: true });
    const saveFolders = () => run("folders", async () => { Object.assign(fold, await call("save_folders", { data: JSON.stringify(fold) }, true)); }, "حُفظت إعدادات المجلدات");
    const syncFolders = () => run("foldsync", async () => { foldDone.value = await call("sync_folders", {}, true); });
    const foldSample = computed(() => { const d = "2026-11-08", t = "لافتة واجهة"; return (fold.order === "title_first" ? `${t} — ${d}` : `${d} — ${t}`) + " (00012)"; });
    const testMail = () => run("mailtest", () => call("test_email", { to: mailTo.value || mail.email_id }, true), "أُرسلت رسالة تجريبية — تحقق من صندوق الوارد");
    const META = { profile: ["بيانات المطبعة", "تظهر في رأس كل بون وفاتورة وكشف حساب", saveProfile], docs: ["الوثائق والضريبة", "الضريبة ونص أسفل الوثائق ومهلة الدفع", saveDocs],
      team: ["الفريق والحسابات", "من يدخل إلى البرنامج وبأي صلاحية"], columns: ["أعمدة اللوحة", "مراحل الطلب كما يراها الفريق في اللوحة"], statuses: ["الحالات والوسوم", "حالات البطاقة ووسومها وألوانها"], calendar: ["التقويم", "الحد اليومي للطلبات وأيام العطلة"], prices: ["الخدمات والأسعار", "سعر الأفراد وسعر المؤسسات لكل خدمة"],
      lists: ["القوائم", "وحدات البيع والأوسام ومواعيد التسليم وأنواع التكلفة والأدوار"], funds: ["الدفع والصناديق", "أسماء الصناديق وطرق الدفع"], alerts: ["التنبيهات", "ما يصل إلى جرس كل عضو", saveAlerts],
      openai: ["OpenAI", "مفتاح ونموذج تصنيف طلبات الطباعة"],
      mail: ["البريد", "لإرسال رابط كلمة السر ورسائل الحسابات الجديدة", saveMail], folders: ["المجلدات", "مجلد لكل عميل ولكل بطاقة على هذا الحاسوب", saveFolders], backup: ["النسخ الاحتياطي", "نسخة كاملة من البيانات والملفات"],
      year: ["السنة المالية والإقفال", "جدول النتائج والميزانية، وإقفال السنة بعد نهايتها"],
      setup: ["تجهيز المطبعة", "الخطوات الأساسية لبدء العمل. كل خطوة تُكتشف تلقائيًا من بياناتك"],
      import: ["استيراد من Excel", "نقل العملاء والموردين والمواد والأسعار والديون السابقة دفعة واحدة"] };
    const meta = computed(() => { const m = META[tab.value] || META.profile; return { title: m[0], desc: m[1], save: m[2] }; });
    // own forms (profile, documents, alerts, mail, folders): clean once the settings load
    const loaded = (v) => JSON.parse(JSON.stringify(v));
    let base = {};
    const own = [["profile", p, saveProfile], ["docs", docs, saveDocs], ["alerts", alerts, saveAlerts], ["mail", mail, saveMail], ["folders", fold, saveFolders]];
    const ownForms = own.map(([id, obj, fn]) => useSettingsForm("own:" + id, () => obj, () => Object.assign(obj, base[id] || {}), async () => {
      await fn();
      if (err.value) return false;
      base[id] = loaded(obj);
      return true;
    }, forms));
    watch(() => s.data, () => nextTick(() => { own.forEach(([id, obj]) => (base[id] = loaded(obj))); ownForms.forEach((x) => x?.clean()); }));
    const saving2 = ref(false);
    const saveAll = async () => { saving2.value = true; try { for (const x of dirtyForms.value) { if (!(await x.save())) return false; } return true; } finally { saving2.value = false; } };
    const undoAll = async () => { for (const x of dirtyForms.value) await x.reset(); };
    const leaveTo = ref(null), stayButton = ref(null);
    watch(leaveTo, async (next) => { if (next) { await nextTick(); stayButton.value?.focus(); } });
    const guard = (proceed) => {
      if (!dirtyForms.value.length && !saving2.value && !busy.value) return false;
      if (dirtyForms.value.length && !saving2.value && !busy.value) leaveTo.value = proceed;
      return true;
    };
    const navigate = (proceed) => { if (!guard(proceed)) proceed(); };
    const openTab = (id, section, keywords) => {
      const show = () => {
        tab.value = id; group.value = groupOf(id)[0]; sq.value = "";
        focusSection(section, keywords);
      };
      if (tab.value === id) show(); else navigate(show);
    };
    const openGroup = (name) => navigate(() => { group.value = name; tab.value = null; sq.value = ""; focusSection(); });
    const goSearch = (result) => openTab(result.tab, result.sec, sq.value);
    const leave = async (how) => {
      const proceed = leaveTo.value;
      leaveTo.value = null;
      if (how === "save" && !(await saveAll())) return;
      if (how === "drop") await undoAll();
      proceed?.();
    };
    // changed-field highlight: each field remembers its saved value; a field that differs is tinted until saved or undone
    const valOf = (el) => (el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
    const FIELDS = ".st2-body input:not([type=search]):not([type=file]):not([type=password]), .st2-body select, .st2-body textarea";
    const markOrig = () => nextTick(() => document.querySelectorAll(FIELDS).forEach((el) => { el.dataset.orig = valOf(el); el.classList.remove("st2-changed"); }));
    const onEdit = (e) => { const el = e.target; if (!el.matches?.(FIELDS)) return;
      el.classList.toggle("st2-changed", el.dataset.orig === undefined ? !!valOf(el) && valOf(el) !== "false" : valOf(el) !== el.dataset.orig); };
    watch(() => dirtyForms.value.length, (n) => { if (!n) markOrig(); });
    watch([tab, () => s.data], () => setTimeout(markOrig, 350));
    onMounted(() => setTimeout(markOrig, 900));
    const onUnload = (e) => { if (dirtyForms.value.length) { e.preventDefault(); e.returnValue = ""; } };
    onMounted(() => { guardNavigation = guard; window.addEventListener("beforeunload", onUnload); });
    onBeforeUnmount(() => {
      if (guardNavigation === guard) guardNavigation = null;
      window.removeEventListener("beforeunload", onUnload);
    });
    return { keepDialogFocus, onEdit, dirtyForms, saveAll, undoAll, saving2, leaveTo, stayButton, openTab, openGroup, leave, sq, sres, goSearch, ready, group, entries, body, heading, settingsMeta: META, navFlag, fold, foldDone, saveFolders, syncFolders, foldSample, mail, mailTo, MAIL_PRESETS, testMail, preview, previewClose, meta, SETTINGS_GROUPS, s, load, tab, p, docs, alerts, busy, err, saveProfile, logoInput, onLogo, saveDocs, saveAlerts, nu, link, saveUser, resetLink, pw, setPw, makeLink, pwWa, copy,
      LIST_DEFS, addToTeam, renameFund, setMode, newFund, newMode, addFund, removeFund, addMode, removeMode, backup, size, sample, fig, ago, state, go };
  },
  template: `
  <div class="st2 workspace-page reference-page settings-reference">
    <header class="reference-head">
      <div><h1>إعدادات المطبعة</h1><p>بيانات المطبعة والفريق وطريقة العمل</p></div>
      <div class="reference-searchbox">
        <label class="cl-search reference-search"><Icon name="search" :size="17"/><input type="search" v-model="sq" placeholder="ابحث عن إعداد، مثل الهاتف أو الصندوق" aria-label="ابحث في الإعدادات" @keydown.enter.prevent="sres[0] && goSearch(sres[0])" @keydown.esc="sq = ''"></label>
        <div v-if="sq.trim()" class="reference-results">
          <button v-for="x in sres" :key="x.tab + x.sec" type="button" class="reference-row" @click="goSearch(x)">
            <span><b>{{ x.sec }}</b><small v-if="x.page !== x.sec">{{ x.page }}</small></span><Icon name="next" :size="16"/>
          </button>
          <p v-if="!sres.length" role="status">لا توجد نتائج.</p>
        </div>
      </div>
    </header>
    <div class="reference-layout">
      <aside class="reference-nav">
        <nav aria-label="أقسام الإعدادات">
          <button v-for="[name] in SETTINGS_GROUPS" :key="name" type="button" :aria-pressed="group === name" @click="openGroup(name)">{{ name }}</button>
        </nav>
      </aside>
      <section class="reference-content settings-content" aria-label="محتوى الإعدادات">
        <div v-if="!tab" class="reference-card">
          <h2 ref="heading" tabindex="-1">{{ group }}</h2>
          <button v-for="[id, icon, title] in entries" :key="id" type="button" class="reference-row" @click="openTab(id)">
            <span class="reference-icon"><Icon :name="icon" :size="18"/></span>
            <span><b>{{ title }}</b><small>{{ settingsMeta[id][1] }}</small></span>
            <small v-if="navFlag(id)" class="reference-flag">{{ navFlag(id) }}</small>
            <Icon name="next" :size="16"/>
          </button>
        </div>
        <template v-else>
          <header class="reference-card settings-detail-head">
            <button type="button" class="cl-link reference-back" @click="openGroup(group)">العودة إلى {{ group }}</button>
            <div class="settings-detail-title"><div><h2 ref="heading" tabindex="-1">{{ meta.title }}</h2><p>{{ meta.desc }}</p></div>
              <button v-if="tab === 'profile' || tab === 'docs'" type="button" class="cl-btn" @click="preview = true"><Icon name="file" :size="16"/>معاينة الفاتورة</button>
              <button v-if="tab === 'prices' && state.boot.can.prices" type="button" class="cl-btn primary" @click="state.sheet = {type: 'item'}"><Icon name="plus" :size="16"/>خدمة جديدة</button>
            </div>
          </header>
          <div v-if="!s.data && !s.error" class="ws-loading" role="status">جارٍ التحميل…</div>
          <div v-else-if="s.error" class="alert error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
          <div v-else ref="body" class="st2-body" :data-guide-settings="tab" :inert="saving2" @input="onEdit" @change="onEdit">
        <div v-if="err" class="alert error" role="alert">{{ err }}</div>

        <div v-if="tab === 'profile'" class="st2-ready"><b>جاهزية المطبعة</b><span class="st2-rbar"><i :style="{width: ready.pct + '%'}"></i></span><b>{{ ready.pct }}%</b>
          <span v-for="x in ready.items" :key="x.label" :class="x.ok ? 'ok' : 'no'">{{ x.ok ? '✓ ' : '' }}{{ x.label }}</span></div>
        <div v-if="tab === 'profile'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>الشعار والاسم</b><span>PNG أو SVG بخلفية شفافة. الاسم بالفرنسية اختياري ويظهر تحت الاسم العربي.</span></div>
            <div class="st2-fields">
              <div class="st2-logo-row"><div class="st2-logo"><img v-if="p.logo" :src="p.logo" alt="الشعار"><Icon v-else name="image" :size="26"/></div>
                <div class="st2-col"><button type="button" class="cl-btn" :disabled="busy === 'logo'" @click="logoInput.click()"><Icon name="in" :size="15"/>{{ p.logo ? 'تغيير الشعار' : 'رفع الشعار' }}</button><span class="muted">الحجم المقترح 400×400</span></div>
                <input ref="logoInput" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" class="sr-only" @change="onLogo"></div>
              <div class="st2-row"><label class="cl-fgroup"><span>اسم المطبعة</span><input class="input" v-model="p.name_ar"></label><label class="cl-fgroup"><span>الاسم بالفرنسية</span><input class="input" v-model="p.name_fr" dir="ltr"></label></div></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>العنوان والاتصال</b><span>يُطبع في رأس الوثائق ويظهر في رسائل التذكير.</span></div>
            <div class="st2-fields"><div class="st2-row"><label class="cl-fgroup grow2"><span>العنوان</span><input class="input" v-model="p.address"></label><label class="cl-fgroup"><span>المدينة</span><input class="input" v-model="p.city"></label></div>
              <div class="st2-row"><label class="cl-fgroup"><span>الهاتف</span><input class="input" v-model="p.phone" dir="ltr" inputmode="tel"></label><label class="cl-fgroup"><span>هاتف ثانٍ</span><input class="input" v-model="p.phone2" dir="ltr" inputmode="tel"></label>
                <label class="cl-fgroup"><span>البريد</span><input class="input" v-model="p.email" dir="ltr" type="email"></label></div></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>البيانات القانونية</b><span>مطلوبة على الفواتير وفق التشريع الجزائري.</span></div>
            <div class="st2-fields"><div class="st2-row"><label class="cl-fgroup"><span>السجل التجاري RC</span><input class="input" v-model="p.rc" dir="ltr"></label><label class="cl-fgroup"><span>الرقم الجبائي NIF</span><input class="input" v-model="p.nif" dir="ltr"></label></div>
              <div class="st2-row"><label class="cl-fgroup"><span>NIS</span><input class="input" v-model="p.nis" dir="ltr"></label><label class="cl-fgroup"><span>المادة AI</span><input class="input" v-model="p.ai" dir="ltr"></label></div>
              <div class="st2-row"><label class="cl-fgroup"><span>رقم الحساب البنكي RIB</span><input class="input" v-model="p.rib" dir="ltr"></label></div></div></div>
        </div>

        <div v-else-if="tab === 'docs'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>الضريبة على القيمة المضافة</b><span>تُضاف على الطلبات والفواتير الجديدة فقط. يمكن إعفاء عميل من نافذة تعديله.</span></div>
            <div class="st2-fields"><label class="st2-check"><input type="checkbox" :checked="!!docs.tva" @change="docs.tva = $event.target.checked ? 1 : 0"><span>إضافة TVA إلى مبيعات المطبعة</span></label>
              <label v-if="docs.tva" class="cl-fgroup" style="max-width:180px"><span>النسبة</span><div class="unit-wrap"><input class="input num" v-model="docs.tva_rate" inputmode="decimal"><span class="u">%</span></div></label></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>أسفل الوثائق والدفع</b><span>النص يُطبع أسفل كل بون وفاتورة. المهلة تحدّد تاريخ استحقاق الفاتورة.</span></div>
            <div class="st2-fields"><label class="cl-fgroup"><span>نص أسفل الوثائق</span><input class="input" v-model="docs.footer"></label>
              <label class="st2-check"><input type="checkbox" :checked="!!docs.show_description" @change="docs.show_description = $event.target.checked ? 1 : 0"><span>إظهار وصف البطاقة في البون والعرض</span></label>
              <label class="cl-fgroup" style="max-width:220px"><span>صلاحية Devis</span><div class="unit-wrap"><input class="input num" v-model="docs.quote_days" inputmode="numeric"><span class="u">يوم</span></div></label>
              <label class="cl-fgroup" style="max-width:220px"><span>مهلة الدفع</span><div class="unit-wrap"><input class="input num" v-model="docs.payment_days" inputmode="numeric"><span class="u">يوم</span></div></label>
              <span class="muted">الطابع الجبائي على الدفع نقدًا غير مفعّل بعد في هذه النسخة.</span></div></div>
        </div>

        <template v-else-if="tab === 'team'">
          <div class="st2-card">
            <div class="st2-grp"><div class="st2-lbl"><b>حسابات الدخول</b><span>«مدير» يرى كل شيء. «بائع» يعمل على الطلبات والعملاء ويقبض الدفعات، ولا يرى التكلفة والأرباح. «مصمم» و«طباعة» يريان البطاقات المسندة إليهما فقط بلا أسعار، فاربط كلًّا منهما باسمه في الفريق. لا تُكتب كلمة السر هنا: يُعطى الموظف رابطًا ليختارها.</span></div>
              <div class="st2-fields">
                <table class="cl-table st2-table"><thead><tr><th>الاسم</th><th>الصلاحية</th><th>الحالة</th><th></th></tr></thead><tbody>
                  <tr v-for="u in s.data.users" :key="u.name" style="cursor:default"><td><span class="cl-name">{{ u.full_name }}</span><span class="muted" style="display:block" dir="ltr">{{ u.name }}</span>
                      <span class="muted" style="display:block">{{ u.member ? 'في الفريق باسم «' + u.member + '»' : 'غير مربوط باسم في الفريق' }}<template v-if="u.last_login"> · آخر دخول {{ ago(u.last_login) }}</template>
                        <button v-if="!u.member" type="button" class="cl-link" style="margin-inline-start:6px" :disabled="!!busy" @click="addToTeam(u)">إضافة إلى الفريق</button></span></td>
                    <td><select class="input" style="width:auto;min-height:34px" v-model="u.role" :aria-label="'صلاحية ' + u.full_name"><option value="manager">مدير</option><option value="sales">بائع</option><option value="designer">مصمم</option><option value="printer">طباعة</option></select></td>
                    <td><label class="st2-check"><input type="checkbox" :checked="!!u.enabled" @change="u.enabled = $event.target.checked ? 1 : 0"><span>مفعّل</span></label><label v-if="u.role !== 'manager'" class="st2-check"><input type="checkbox" v-model="u.purchase_reviewer" :aria-label="'مسؤول المشتريات: ' + u.full_name"><span>مسؤول المشتريات</span></label></td>
                    <td class="n"><button type="button" class="cl-btn sm" :disabled="!!busy" @click="saveUser(u)">حفظ</button> <button type="button" class="cl-btn sm" :disabled="!!busy" @click="resetLink(u)">كلمة السر</button></td></tr>
                  <tr v-if="!s.data.users.length"><td colspan="4" class="cl-empty">لا حسابات بعد.</td></tr></tbody></table>
                <form class="st2-row st2-newu" @submit.prevent="saveUser()"><label class="cl-fgroup"><span>الاسم</span><input class="input" v-model="nu.full_name"></label>
                  <label class="cl-fgroup grow2"><span>البريد</span><input class="input" v-model="nu.email" type="email" dir="ltr"></label>
                  <label class="cl-fgroup" style="flex:0 0 130px"><span>الصلاحية</span><select class="input" v-model="nu.role"><option value="manager">مدير</option><option value="sales">بائع</option><option value="designer">مصمم</option><option value="printer">طباعة</option></select></label>
                  <button type="submit" class="cl-btn primary" style="align-self:flex-end" :disabled="!nu.email || !!busy"><Icon name="plus" :size="15"/>إنشاء حساب</button></form>
                <div v-if="pw" class="overlay" role="dialog" aria-modal="true" aria-labelledby="pw-h" @click.self="pw = null" @keydown.esc="pw = null">
                  <div class="pw-dlg form2 aligned-form dialog-surface">
                    <header class="sh-head"><span class="pay-icon"><Icon name="gear" :size="19"/></span>
                      <div><h2 id="pw-h">{{ pw.fresh ? 'أُنشئ الحساب — ' : '' }}كلمة السر: {{ pw.name }}</h2><small class="pw-mail"><bdi>{{ pw.email }}</bdi></small></div>
                      <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="!!busy" @click="pw = null"><Icon name="x" :size="18"/></button>
                    </header>
                    <div class="dialog-message">
                      <div class="field"><span class="label">الطريقة</span><div class="pay-methods" role="group" aria-label="الطريقة">
                        <button type="button" :aria-pressed="pw.mode === 'set'" @click="pw.mode = 'set'">أكتبها الآن</button>
                        <button type="button" :aria-pressed="pw.mode === 'link'" @click="pw.mode = 'link'">رابط للموظف</button>
                      </div></div>
                      <template v-if="pw.mode === 'set'">
                        <template v-if="!pw.done">
                          <div class="field"><label for="pw-value">كلمة السر الجديدة</label>
                            <div class="dialog-inline-control"><input id="pw-value" class="input" :type="pw.show ? 'text' : 'password'" v-model="pw.password" dir="ltr" autocomplete="new-password" aria-describedby="pw-hint" @keydown.enter.prevent="pw.password.length >= 8 && setPw()">
                              <button type="button" class="cl-btn" @click="pw.show = !pw.show">{{ pw.show ? 'إخفاء' : 'إظهار' }}</button></div>
                            <span class="muted" id="pw-hint">8 أحرف على الأقل، حروف وأرقام</span>
                          </div>
                          <p class="muted pw-note">أعطها للموظف شفهيًا. تُغلق جلساته المفتوحة.</p>
                        </template>
                        <p v-else class="alert success">حُفظت. يدخل {{ pw.name }} ببريده <bdi>{{ pw.email }}</bdi> وكلمة السر التي كتبتها.</p>
                      </template>
                      <template v-else>
                        <p class="muted pw-note">يفتح الموظف الرابط على حاسوبه ويختار كلمة سره. الرابط لمرة واحدة.</p>
                        <div v-if="pw.url" class="field"><label for="pw-reset-url">الرابط</label><input id="pw-reset-url" class="input" :value="pw.url" readonly dir="ltr" @focus="$event.target.select()"></div>
                      </template>
                    </div>
                    <footer class="sh-foot btn-row">
                      <template v-if="pw.mode === 'set' && !pw.done">
                        <button type="button" class="cl-btn primary" :disabled="!!busy || pw.password.length < 8" @click="setPw">حفظ كلمة السر</button>
                      </template>
                      <template v-else-if="pw.mode === 'link'">
                        <button v-if="!pw.url" type="button" class="cl-btn primary" :disabled="!!busy" @click="makeLink">إنشاء الرابط</button>
                        <template v-else><button type="button" class="cl-btn primary" @click="copy(pw.url)">نسخ الرابط</button><a class="cl-btn" :href="pwWa" target="_blank" rel="noopener">إرسال عبر واتساب</a></template>
                      </template>
                      <button type="button" class="cl-btn" :class="{primary: pw.mode === 'set' && pw.done}" :disabled="!!busy" @click="pw = null">{{ pw.mode === 'set' && pw.done ? 'تم' : 'إغلاق' }}</button>
                    </footer>
                  </div>
                </div>
              </div></div>
            <div class="st2-grp"><div class="st2-lbl"><b>أسماء الفريق</b><span>الأسماء التي تُسند إليها البطاقات. اربط كل اسم ببريد حسابه ليعمل «مهامي» والتنبيهات.</span></div>
              <div class="st2-fields"><TeamPage :embedded="true"/></div></div>
          </div>
        </template>

        <div v-else-if="tab === 'columns' || tab === 'statuses' || tab === 'calendar'" class="st2-card st2-embed"><BoardSettings :embedded="true" :only="tab" :key="tab"/></div>
        <div v-else-if="tab === 'prices'" class="st2-card st2-embed"><PricesPage :embedded="true"/></div>
        <div v-else-if="tab === 'lists'" class="st2-card"><ListEditor v-for="l in LIST_DEFS" :key="l.key" :def="l"/></div>

        <div v-else-if="tab === 'funds'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>الصناديق</b><span>الأسماء التي تظهر في صفحة المال وفي تسجيل الدفعات.</span></div>
            <div class="st2-fields"><div v-for="x in s.data.funds" :key="x.name" class="st2-line"><span class="muted" style="min-width:44px">{{ x.account_type === 'Bank' ? 'بنك' : 'نقد' }}</span>
              <input class="input" v-model="x.account_name" :aria-label="'اسم ' + x.name"><button type="button" class="cl-btn sm" :disabled="!!busy" @click="renameFund(x)">حفظ</button><button type="button" class="cl-btn sm" :disabled="!!busy" @click="removeFund(x)">حذف</button></div>
              <div class="st2-line"><select class="input" style="width:auto" v-model="newFund.type" aria-label="نوع الصندوق الجديد"><option value="Cash">نقد</option><option value="Bank">بنك</option></select><input class="input" v-model="newFund.label" aria-label="اسم الصندوق الجديد" placeholder="صندوق جديد"><button type="button" class="cl-btn sm" :disabled="!!busy || !newFund.label.trim()" @click="addFund">+ إضافة</button></div></div></div>
          <OpeningGroup :key="s.data.funds.length"/>
          <div class="st2-grp"><div class="st2-lbl"><b>طرق الدفع</b><span>إلى أي صندوق يدخل المال حسب طريقة الدفع.</span></div>
            <div class="st2-fields"><div v-for="m in s.data.modes" :key="m.value" class="st2-line"><input class="input" style="width:150px;flex:none" v-model="m.label" :aria-label="'اسم الطريقة ' + m.value">
              <select class="input" v-model="m.account" :aria-label="'صندوق ' + m.label"><option :value="null" disabled>غير محدد</option><option v-for="x in s.data.all_funds" :key="x.name" :value="x.name">{{ x.account_name }}</option></select>
              <button type="button" class="cl-btn sm" :disabled="!!busy || !m.account" @click="setMode(m)">حفظ</button><button type="button" class="cl-btn sm" :disabled="!!busy" @click="removeMode(m)">حذف</button></div>
              <div class="st2-line"><input class="input" v-model="newMode.label" aria-label="اسم طريقة الدفع الجديدة" placeholder="طريقة جديدة"><select class="input" v-model="newMode.account" aria-label="صندوق الطريقة الجديدة"><option :value="null" disabled>الصندوق</option><option v-for="x in s.data.funds" :key="x.name" :value="x.name">{{ x.account_name }}</option></select><button type="button" class="cl-btn sm" :disabled="!!busy || !newMode.label.trim() || !newMode.account" @click="addMode">+ إضافة</button></div></div></div>
        </div>

        <div v-else-if="tab === 'alerts'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>التنبيهات داخل التطبيق</b><span>تظهر في الجرس لكل عضو مربوط بحساب. لا يُرسل بريد.</span></div>
            <div class="st2-fields">
              <label class="st2-check"><input type="checkbox" :checked="!!alerts.assign" @change="alerts.assign = $event.target.checked ? 1 : 0"><span>عند إسناد بطاقة لشخص</span></label>
              <label class="st2-check"><input type="checkbox" :checked="!!alerts.mention" @change="alerts.mention = $event.target.checked ? 1 : 0"><span>عند ذكر شخص بـ «@» في تعليق</span></label>
              <label class="st2-check"><input type="checkbox" :checked="!!alerts.due" @change="alerts.due = $event.target.checked ? 1 : 0"><span>المواعيد القريبة والمتأخرة</span></label></div></div>
        </div>

        <AISettings v-else-if="tab === 'openai'"/>
        <div v-else-if="tab === 'mail'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>البريد الصادر</b><span>بريد المطبعة الذي تُرسل منه رسائل «نسيت كلمة السر» وروابط الحسابات الجديدة. كلمة السر تُحفظ مشفّرة، ولا تظهر بعد الحفظ.</span></div>
            <div class="st2-fields">
              <div class="row" style="gap:6px;flex-wrap:wrap"><span class="muted">إعداد سريع:</span><button v-for="x in MAIL_PRESETS" :key="x[0]" type="button" class="cl-btn sm" @click="mail.smtp_server = x[1]; mail.smtp_port = x[2]; mail.security = x[3]">{{ x[0] }}</button></div>
              <div class="st2-row"><label class="cl-fgroup grow2"><span>البريد</span><input class="input" v-model="mail.email_id" type="email" dir="ltr" autocomplete="off"></label>
                <label class="cl-fgroup"><span>اسم الدخول (إن كان مختلفًا)</span><input class="input" v-model="mail.login_id" dir="ltr" autocomplete="off"></label></div>
              <div class="st2-row"><label class="cl-fgroup grow2"><span>خادم الإرسال SMTP</span><input class="input" v-model="mail.smtp_server" dir="ltr" placeholder="smtp.gmail.com"></label>
                <label class="cl-fgroup"><span>المنفذ</span><input class="input num" v-model="mail.smtp_port" inputmode="numeric"></label>
                <label class="cl-fgroup"><span>الحماية</span><select class="input" v-model="mail.security"><option value="tls">TLS</option><option value="ssl">SSL</option><option value="none">بدون</option></select></label></div>
              <label class="cl-fgroup"><span>كلمة السر {{ s.data.email.has_password ? '(محفوظة — اتركها فارغة لإبقائها)' : '' }}</span><input class="input" v-model="mail.password" type="password" dir="ltr" autocomplete="new-password"></label>
              <span class="muted">مع Gmail استعمل «كلمة سر التطبيقات» من إعدادات حساب Google، لا كلمة سرك العادية.</span></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>تجربة الإرسال</b><span>بعد الحفظ، أرسل رسالة تجريبية للتأكد.</span></div>
            <div class="st2-fields"><div class="st2-row"><label class="cl-fgroup grow2"><span>إلى</span><input class="input" v-model="mailTo" type="email" dir="ltr" :placeholder="mail.email_id"></label>
              <button type="button" class="cl-btn" style="align-self:flex-end" :disabled="!s.data.email.configured || !!busy" @click="testMail">إرسال رسالة تجريبية</button></div>
              <span v-if="!s.data.email.configured" class="muted">البريد غير مضبوط بعد.</span></div></div>
        </div>

        <div v-else-if="tab === 'folders'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>مجلدات العملاء</b><span>عند إنشاء عميل يُنشأ له مجلد باسمه، وداخله مجلد لكل بطاقة. الملفات المرفوعة على البطاقة تُنسخ إليه. لا يُحذف أي مجلد أبدًا.</span></div>
            <div class="st2-fields">
              <label class="st2-check"><input type="checkbox" :checked="!!fold.enabled" @change="fold.enabled = $event.target.checked ? 1 : 0"><span>تفعيل المجلدات</span></label>
              <div v-if="!fold.available" class="st2-warn">القرص غير متصل بالبرنامج على هذا الحاسوب، فلن تُنشأ المجلدات حتى يتصل.</div>
              <div class="st2-row"><label class="cl-fgroup grow2"><span>المجلد الرئيسي</span><input class="input" v-model="fold.display_root" dir="ltr"></label>
                <label class="cl-fgroup"><span>مجلد العملاء داخله</span><input class="input" v-model="fold.sub"></label></div>
              <span class="muted">المجلد الرئيسي يحدده تشغيل البرنامج على الحاسوب (D:\\نسق افتراضيًا). غيّر هذا الحقل فقط إذا نُقل المجلد.</span></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>اسم مجلد البطاقة</b><span>التاريخ أولًا يرتّب المشاريع من الأقدم إلى الأحدث.</span></div>
            <div class="st2-fields">
              <label class="st2-check"><input type="radio" name="fold-order" value="date_first" v-model="fold.order"><span>التاريخ — المشروع</span></label>
              <label class="st2-check"><input type="radio" name="fold-order" value="title_first" v-model="fold.order"><span>المشروع — التاريخ</span></label>
              <span class="muted" dir="ltr" style="text-align:right">{{ fold.display_root }}\\{{ fold.sub }}\\مخبزة السعادة\\{{ foldSample }}</span></div></div>
          <div class="st2-grp"><div class="st2-lbl"><b>العملاء والبطاقات الموجودة</b><span>احفظ الإعدادات أولًا، ثم أنشئ المجلدات لما هو موجود مع نسخ ملفاته. يمكن تكرارها بأمان.</span></div>
            <div class="st2-fields"><button type="button" class="cl-btn" style="align-self:flex-start" :disabled="!fold.enabled || !fold.available || !!busy" @click="syncFolders">{{ busy === 'foldsync' ? 'جارٍ الإنشاء…' : 'إنشاء المجلدات الآن' }}</button>
              <span v-if="foldDone" class="muted">تمّ: {{ foldDone.customers }} عميل، {{ foldDone.cards }} بطاقة، {{ foldDone.files }} ملف منسوخ.</span></div></div>
        </div>

        <YearPanel v-else-if="tab === 'year'"/>
        <ImportPanel v-else-if="tab === 'import'"/>
        <SetupPanel v-else-if="tab === 'setup'" @open="openTab"/>
        <div v-else-if="tab === 'backup'" class="st2-card">
          <div class="st2-grp"><div class="st2-lbl"><b>النسخ الاحتياطي</b><span>نسخة كاملة من البيانات والملفات. احفظ نسخة خارج الجهاز من حين لآخر.</span></div>
            <div class="st2-fields"><button type="button" class="cl-btn primary" style="align-self:flex-start" :disabled="busy === 'backup'" @click="backup">{{ busy === 'backup' ? 'جارٍ إنشاء النسخة…' : 'إنشاء نسخة الآن' }}</button>
              <div v-for="b in s.data.backups" :key="b.file" class="st2-line"><span class="ellipsis" style="flex:1" dir="ltr">{{ b.file }}</span><span class="muted">{{ size(b.size) }}</span><a class="cl-btn sm" :href="b.url">تحميل</a></div>
              <span v-if="!s.data.backups.length" class="muted">لا نسخ بعد.</span></div></div>
        </div>
      </div>
        </template>
      </section>
    </div>

    <Teleport to="body">
    <div v-if="preview" class="overlay tm-overlay settings-overlay" @keydown.tab="keepDialogFocus" @click.self="preview = false" @keydown.esc.stop="preview = false">
      <div class="st2-preview dialog-surface" role="dialog" aria-modal="true" aria-label="معاينة الفاتورة" data-guide-window="invoice-preview">
        <header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="invoice" :size="19"/></span><h2>معاينة الفاتورة</h2><button ref="previewClose" type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="preview = false"><Icon name="x" :size="18"/></button></header>
        <div class="st-paper" style="box-shadow:none;margin:18px">
          <div class="st-ph"><div><b class="st-pn">{{ p.name_ar || 'اسم المطبعة' }}</b><span v-if="p.name_fr" dir="ltr">{{ p.name_fr }}</span><span v-if="p.address || p.city">{{ [p.address, p.city].filter(Boolean).join('، ') }}</span>
              <span v-if="p.phone" dir="ltr">{{ p.phone }}<template v-if="p.phone2"> · {{ p.phone2 }}</template></span>
              <span dir="ltr" class="st-legal">{{ [p.rc && 'RC ' + p.rc, p.nif && 'NIF ' + p.nif, p.nis && 'NIS ' + p.nis, p.ai && 'AI ' + p.ai].filter(Boolean).join(' · ') || 'RC · NIF · NIS · AI' }}</span></div>
            <img v-if="p.logo" :src="p.logo" alt="" class="st-plogo"></div>
          <div class="row" style="justify-content:space-between"><b>فاتورة</b><span dir="ltr" class="muted">ACC-SINV-2026-00007</span></div>
          <div class="st-pbox"><b>مخبزة السعادة</b><span dir="ltr" class="muted">RC 19/00-1234567 B 22 · NIF 001919012345678</span></div>
          <div class="st-plines"><div class="bd-line"><span>لافتة 3×1 م</span><b>6,000.00</b></div><div class="bd-line"><span>أكياس 2000</span><b>12,000.00</b></div></div>
          <div class="bd-line"><span>{{ docs.tva ? 'المجموع خارج الرسم' : 'المجموع' }}</span><b>{{ fig(sample.net) }}</b></div>
          <div v-if="docs.tva" class="bd-line"><span>TVA {{ docs.tva_rate }}%</span><b>{{ fig(sample.tax) }}</b></div>
          <div class="st-ptotal"><b>المجموع</b><b>{{ fig(sample.total) }} دج</b></div>
          <span class="st-pfoot">{{ docs.footer }}<template v-if="p.rib"> · RIB {{ p.rib }}</template></span>
        </div>
      </div>
    </div>
    </Teleport>
    <div v-if="dirtyForms.length" class="st2-savebar" role="status">لديك {{ dirtyForms.length === 1 ? 'تغيير غير محفوظ' : 'تغييرات غير محفوظة في ' + dirtyForms.length + ' أقسام' }}
      <button type="button" class="cl-btn sm st2-ghost" :disabled="saving2" @click="undoAll">تراجع</button><button type="button" class="cl-btn primary sm" :disabled="saving2" @click="saveAll">{{ saving2 ? 'جارٍ الحفظ…' : 'حفظ التغييرات' }}</button></div>
    <Teleport to="body">
    <div v-if="leaveTo" class="overlay tm3-confirm tb-confirm settings-overlay" @keydown.tab="keepDialogFocus" role="alertdialog" aria-modal="true" aria-labelledby="st-leave-h" @click.self="leaveTo = null" @keydown.esc.stop="leaveTo = null">
      <div class="tm3-cbox form2 aligned-form dialog-surface">
        <header class="sh-head"><span class="pay-icon"><Icon name="alert" :size="19"/></span><h2 id="st-leave-h">تغييرات غير محفوظة</h2>
          <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="leaveTo = null"><Icon name="x" :size="18"/></button></header>
        <div class="dialog-message"><p>لم تحفظ تعديلاتك في هذا القسم. ماذا تريد قبل الانتقال؟</p></div>
        <footer class="sh-foot btn-row"><button type="button" class="cl-btn primary" @click="leave('save')">حفظ والانتقال</button>
          <button type="button" class="cl-btn danger" @click="leave('drop')">تجاهل</button><button type="button" ref="stayButton" class="cl-btn" @click="leaveTo = null">البقاء</button></footer>
      </div>
    </div>
    </Teleport>
  </div>`,
};

// ------------------------------------------------------------------ reports, classic
// reports → materials: what was used, what was wasted, purchase vs real cost, and how much to trust each number
const issueLabels = {production:"صرف لطلب", sale:"بيع مباشر", finish:"تشطيب", test:"اختبار طابعة", cleaning:"تنظيف", damage:"تلف", manual:"صرف يدوي", ink:"تركيب حبر", unknown:"غير مصنّف"};
const MaterialsReport = {
  props: ["period", "from", "to"],
  setup(props) {
    const d = ref(null), err = ref(null), sel = ref(null), det = ref(null);
    const load = async () => { err.value = null; d.value = null;
      try { d.value = await call("materials_report", props.period === "custom" ? { period: "custom", start: props.from, end: props.to } : { period: props.period }); } catch (e) { err.value = e.message; } };
    watch(() => [props.period, props.from, props.to], load, { immediate: true });
    const open = async (r) => { sel.value = r; det.value = null; try { det.value = await call("material_detail", { item_code: r.item_code }); } catch (e) { det.value = { error: e.message }; } };
    const u = (x) => uom(x);
    const qty = (r, v) => num(+(+v || 0).toFixed(r.way === "roll" ? 1 : 2));
    const trust = (r) => (r.way === "bottle" ? ["m", "تقديري"] : r.good_all >= 3 ? ["ok", "موثوقة " + r.good + "/" + r.cycles] : r.cycles && r.good < r.cycles ? ["bad", "تغطية ضعيفة " + r.good + "/" + r.cycles] : ["m", "بيانات غير كافية"]);
    const suppliers = computed(() => { const by = {}; for (const b of det.value?.buys || []) { const x = (by[b.supplier_name] ||= { name: b.supplier_name, n: 0, sum: 0, last: 0 }); x.n++; x.sum += b.per_pack; x.last = b.per_pack; }
      return Object.values(by).map((x) => ({ ...x, avg: x.sum / x.n })).sort((a, b) => a.avg - b.avg); });
    const maxBuy = computed(() => Math.max(1, ...(det.value?.buys || []).map((b) => b.per_pack)));
    return { issueLabels, d, err, load, sel, det, open, u, qty, trust, suppliers, maxBuy, money, num, date };
  },
  template: `
  <div class="mr">
    <div v-if="err" class="alert error operations-error" role="alert">{{ err }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
    <div v-else-if="!d" class="ws-loading">جارٍ التحميل…</div>
    <template v-else>
      <p v-if="variance.n" class="ns-figure">مراجعة الخامات · {{variance.n}} طلب بتقدير وصرف مسجّل. فرق الصرف عن التقدير {{money(variance.diff)}} ({{variance.pct}}٪). {{variance.diff>0?'راجع الهدر وأسعار المواد قبل التسعير القادم.':'قارن البنود قبل تعديل تقديراتك.'}} لم تتغير الأسعار.</p>
      <div class="mr-kpis">
        <div><span>إجمالي صرف المواد</span><b class="money">{{ money(d.used_value) }}</b><small>بقيمة الصرف المسجّلة</small></div>
        <div><span>التالف</span><b class="money" :class="{warn: d.waste_value > 0}">{{ money(d.waste_value) }}</b><small>{{ d.used_value ? Math.round(d.waste_value / d.used_value * 100) + '% من الاستهلاك' : '—' }}<template v-if="d.weak_value > 0"> · وفرق غير مفسّر {{ money(d.weak_value) }} في دورات ضعيفة التغطية</template></small></div>
        <div><span>لفّات ورزم منتهية</span><b>{{ d.cycles }}</b><small>{{ d.good }} موثوقة<template v-if="d.cycles - d.good"> · {{ d.cycles - d.good }} تغطيتها ضعيفة</template></small></div>
        <div><span>المخزون الآن</span><b class="money">{{ money(d.stock_value) }}</b><small>{{ d.low ? d.low + ' مادة تنقص قريبًا' : 'لا شيء ينقص' }}</small></div></div>
      <details v-if="d.ink_models?.length" class="mn-card mr-tests">
        <summary>تقدير الحبر الحالي حسب الماكينة</summary>
        <div v-for="press in d.ink_models" :key="press.id" class="r3-sl">
          <span>{{ press.name }} · {{ press.cycles }} دورة</span>
          <b>{{ press.pending ? 'بانتظار استبدال القارورة' : money(press.rate) + ' / م² مطبوع' }}</b>
        </div>
        <small>متوسط آخر خمس دورات مكتملة لكل صنف حبر. لا تدخل هوامش القص في المساحة.</small>
      </details>
      <details v-if="d.issue_breakdown?.length" class="mn-card mr-tests">
        <summary class="mn-card-h"><b>الصرف حسب السبب واللفّة</b><small>الحركات المعتمدة خلال الفترة</small></summary>
        <div class="mr-tests-table"><table class="cl-table"><thead><tr><th>المادة</th><th>اللفّة</th><th>السبب</th><th>الحركات</th><th>الكمية</th><th>القيمة</th></tr></thead>
        <tbody><tr v-for="(r,index) in d.issue_breakdown" :key="index"><td><bdi>{{ r.item_name }}</bdi></td><td><bdi>{{ r.roll_id || '—' }}</bdi></td>
          <td>{{ issueLabels[r.reason] || issueLabels.unknown }}</td><td>{{ num(r.moves) }}</td><td>{{ num(r.qty) }} {{ u(r.uom) }}</td><td>{{ money(r.amount) }}</td></tr></tbody></table></div>
      </details>
      <details v-if="d.printer_tests" class="mn-card mr-tests" :open="d.printer_tests.count > 0">
        <summary class="mn-card-h"><b>استهلاك اختبارات الطابعة</b>
          <small>{{ num(d.printer_tests.count) }} عملية صرف<template v-if="d.printer_tests.length_m > 0"> · {{ num(d.printer_tests.length_m) }} م طولي</template> · {{ money(d.printer_tests.value) }}</small>
        </summary>
        <div v-if="d.printer_tests.count" class="mr-tests-table">
          <table class="cl-table mr-t"><thead><tr><th>المادة</th><th class="n">عمليات الصرف</th><th class="n">الكمية المصروفة</th><th class="n">الطول</th><th class="n">تكلفة المخزون</th></tr></thead>
            <tbody><tr v-for="r in d.printer_tests.rows" :key="r.item_code + r.press"><td>{{ r.item_name }}<small> · {{ r.press_name || "دون ماكينة" }} · {{ r.tested }}</small><small v-if="r.ink_reference != null"> · حبر تقديري لمساحة السحب الكاملة {{ money(r.ink_reference) }} (غير مرحّل)</small></td><td class="n">{{ num(r.test_count) }}</td>
              <td class="n">{{ num(r.qty) }} {{ u(r.uom) }}</td><td class="n">{{ r.length_m > 0 ? num(r.length_m) + ' م' : '—' }}</td><td class="n">{{ money(r.value) }}</td></tr></tbody>
          </table>
        </div>
        <p v-else class="muted">لا يوجد صرف مسجّل لاختبارات الطابعة في هذه الفترة.</p>
      </details>
      <section class="mn-card"><div class="mn-card-h"><b>كل مادة</b><span class="muted">مرتبة حسب قيمة التالف — ما يستحق انتباهك أولًا</span></div>
        <table class="cl-table mr-t"><thead><tr><th>المادة</th><th class="n">استُهلك</th><th class="n">التالف</th><th class="n">تكلفة الوحدة (شراء)</th><th class="n">تكلفة الوحدة (حقيقية)</th><th class="n">الفرق</th><th>الثقة</th></tr></thead>
          <tbody><tr v-for="r in d.rows" :key="r.item_code" :class="{sel: sel && sel.item_code === r.item_code}" tabindex="0" @click="open(r)" @keydown.enter="open(r)">
            <td><b>{{ r.item_name }}</b><span v-if="r.cycles" class="muted mr-sub">{{ r.cycles }} منتهية</span></td>
            <td class="n">{{ qty(r, r.used) }} {{ u(r.uom) }}</td>
            <td class="n"><span v-if="r.waste_pct !== null" :class="r.waste_pct > 10 ? 'bad' : r.waste_pct > 5 ? 'warn' : ''">{{ qty(r, r.waste) }} · {{ r.waste_pct }}%</span><span v-else-if="!(r.weak > 0)" class="muted">—</span>
              <span v-if="r.weak > 0" class="m mr-weak" title="انتهت دورة سُجّل فيها على الطلبات أقل من 70%: الفرق حقيقي لكن لا نعرف أي جزء منه تالف">فرق غير مفسّر {{ qty(r, r.weak) }} (تغطية ضعيفة)</span></td>
            <td class="n">{{ r.unit_buy ? money(r.unit_buy) : '—' }}</td>
            <td class="n"><b v-if="r.unit_real">{{ money(r.unit_real) }}</b><span v-else class="muted">—</span></td>
            <td class="n"><span v-if="r.diff_pct !== null" :class="r.diff_pct > 10 ? 'bad' : r.diff_pct > 5 ? 'warn' : ''">+{{ r.diff_pct }}%</span><span v-else class="muted">—</span></td>
            <td><span class="mr-pill" :class="trust(r)[0]">{{ trust(r)[1] }}</span></td></tr>
            <tr v-if="!d.rows.length"><td colspan="7" class="muted" style="text-align:center;padding:20px">لا مواد بعد.</td></tr></tbody></table></section>
      <div v-if="sel" class="mr-grid">
        <section class="mn-card"><div class="mn-card-h"><b>{{ sel.item_name }}</b><span class="muted">كل {{ det && det.pack ? det.pack : 'دورة' }} منتهية</span></div>
          <div v-if="!det" class="ws-loading">…</div><div v-else-if="det.error" class="alert error">{{ det.error }}</div>
          <table v-else class="cl-table mr-t"><thead><tr><th>انتهت</th><th class="n">المدة</th><th>خُصم على الطلبات</th><th class="n">التالف</th><th class="n">تكلفة الوحدة الحقيقية</th><th>التغطية</th></tr></thead>
            <tbody><tr v-for="(c, k) in det.cycles" :key="k"><td>{{ date(c.closed_on) }}</td><td class="n">{{ c.days !== null ? c.days + ' يومًا' : '—' }}</td>
              <td><span class="mr-bar"><i :style="{width: Math.min(100, c.coverage) + '%'}"></i></span>{{ qty(sel, c.recorded) }} · {{ c.n_orders }} طلبات</td>
              <td class="n"><span v-if="c.coverage >= 70" :class="c.gap / c.size > 0.1 ? 'bad' : 'ok'">{{ qty(sel, c.gap) }} · {{ Math.round(c.gap / c.size * 100) }}%</span><span v-else class="mr-weak">{{ qty(sel, c.gap) }} غير مفسّر</span></td>
              <td class="n">{{ c.real ? money(c.real) : '—' }}</td><td><span class="mr-pill" :class="c.coverage >= 70 ? 'ok' : 'bad'">{{ Math.round(c.coverage) }}%{{ c.coverage < 70 ? ' غير موثوقة' : '' }}</span></td></tr>
              <tr v-if="!det.cycles.length"><td colspan="6" class="muted" style="text-align:center;padding:16px">لا {{ det.pack || 'دورات' }} منتهية بعد. اضغط «انتهت» في المخزون حين تفتح الجديدة.</td></tr></tbody></table></section>
        <section class="mn-card"><div class="mn-card-h"><b>سعر الشراء</b><span class="muted">لكل {{ det && det.pack ? det.pack : u(sel.uom) }} حسب المورد</span></div>
          <div v-if="det && !det.error" class="mr-chart">
            <div v-if="det.buys.length" class="mr-bars"><div v-for="(b, k) in det.buys.slice(-10)" :key="k" :title="b.supplier_name + ' — ' + money(b.per_pack)"><i :class="{alt: suppliers.length > 1 && b.supplier_name !== suppliers[0].name}" :style="{height: (b.per_pack / maxBuy * 100) + '%'}"></i><small>{{ date(b.posting_date) }}</small></div></div>
            <p v-else class="muted">لا مشتريات مسجّلة.</p>
            <div v-for="(x, k) in suppliers" :key="x.name" class="mr-sup"><b>{{ x.name }}</b><span>متوسط {{ money(x.avg) }} · آخر {{ money(x.last) }} · {{ x.n }} مرة</span><span v-if="k === 0 && suppliers.length > 1" class="mr-pill ok">الأرخص</span></div></div></section>
      </div>
    </template>
  </div>`,
};
// reports → profit: each priced order, what it really cost, lowest margin first
const ProfitReport = {
  props: ["period", "from", "to"],
  setup(props) {
    const d = ref(null), err = ref(null), sel = ref(null), filt = ref("all");
    const load = async () => { err.value = null; d.value = null;
      try { d.value = await call("profit_report", props.period === "custom" ? { period: "custom", start: props.from, end: props.to } : { period: props.period }); } catch (e) { err.value = e.message; } };
    watch(() => [props.period, props.from, props.to], load, { immediate: true });
    const PARTS = [["materials", "مواد", "#9B87F5"], ["supplier", "مورد خارجي", "#F79009"], ["ink", "حبر (تقدير)", "#2E90FA"], ["recipes", "وصفات", "#12B76A"], ["other", "أخرى", "#98A2B3"]];
    const rows = computed(() => (d.value?.rows || []).filter((r) => filt.value === "all" || (filt.value === "under" ? r.margin !== null && r.margin < d.value.target : filt.value === "loss" ? r.profit !== null && r.profit < 0 : r.margin === null)));
    const tone = (r) => (r.margin === null ? "" : r.margin < 0 ? "bad" : r.margin < d.value.target ? "warn" : "ok");
    const minPrice = (r) => priceFor(r.cost,d.value.target);
    const variance=computed(()=>{const paired=(d.value?.rows||[]).filter(r=>r.stock_estimate>0&&r.stock_actual!=null);const expected=paired.reduce((s,r)=>s+r.stock_estimate,0),actual=paired.reduce((s,r)=>s+r.stock_actual,0);return {n:paired.length,diff:actual-expected,pct:expected?((actual/expected-1)*100).toFixed(1):0};});
    return { variance, d, err, load, sel, filt, PARTS, rows, tone, minPrice, money, num, date, go };
  },
  template: `
  <div class="mr">
    <div v-if="err" class="alert error operations-error" role="alert">{{ err }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
    <div v-else-if="!d" class="ws-loading">جارٍ التحميل…</div>
    <template v-else>
      <div class="mr-kpis">
        <div><span>مبيعات بتكلفة مسجّلة</span><b class="money">{{ money(d.sales_costed ?? d.sales) }}</b><small>{{ d.costed }} من {{ d.orders }} بونًا<template v-if="d.sales - (d.sales_costed ?? d.sales) > 0.005"> · خارج الحساب {{ num(Math.round(d.sales - d.sales_costed)) }} دج بلا تكلفة</template></small></div>
        <div><span>التكلفة</span><b class="money">{{ money(d.cost) }}</b><small>مواد {{ num(Math.round(d.parts.materials)) }} · مورد {{ num(Math.round(d.parts.supplier)) }} · حبر ≈ {{ num(Math.round(d.parts.ink)) }}</small></div>
        <div><span>الربح التقديري للبونات</span><b class="money" :class="d.profit < 0 ? 'bad' : 'ok'">{{ money(d.profit) }}</b><small>هامش {{ d.margin !== null ? d.margin + '%' : '—' }} · الهدف {{ d.target }}%</small></div>
        <div><span>تحت الهدف</span><b :class="{bad: d.under}">{{ d.under }} بونات</b><small>{{ d.under ? 'نقص الهامش ≈ ' + num(Math.round(d.lost)) + ' دج' : 'كل البونات فوق الهدف' }}</small></div></div>
      <div class="mr-grid mr-pf">
        <section class="mn-card mr-scroll"><div class="mn-card-h"><b>البونات</b><span class="muted">الأقل هامشًا أولًا</span><span class="spacer"></span>
            <button v-for="x in [['all', 'الكل', d.rows.length], ['under', 'تحت الهدف', d.under], ['loss', 'بخسارة', d.losses], ['none', 'بلا تكلفة', d.rows.length - d.costed]]" :key="x[0]" type="button" class="bd-chip mr-chip" :aria-pressed="filt === x[0]" @click="filt = x[0]">{{ x[1] }} <span class="cl-quick-n">{{ x[2] }}</span></button></div>
          <table class="cl-table mr-t"><thead><tr><th>البون</th><th>العميل</th><th class="n">البيع</th><th class="n">التكلفة</th><th>التوزيع</th><th class="n">الربح</th><th class="n">الهامش</th></tr></thead>
            <tbody><tr v-for="r in rows" :key="r.order" :class="{sel: sel && sel.order === r.order}" tabindex="0" @click="sel = r" @keydown.enter="sel = r">
              <td><b>{{ r.title }}</b><span class="muted mr-sub">{{ date(r.date) }}</span></td><td>{{ r.customer }}</td><td class="n">{{ money(r.sale) }}</td>
              <td class="n">{{ r.cost ? money(r.cost) : "—" }}<small v-if="r.stock_estimate != null" class="mr-sub">خامات متوقعة {{ money(r.stock_estimate) }}<template v-if="r.stock_actual != null"> · صُرف {{ money(r.stock_actual) }}</template></small><small v-if="r.stock_variance != null" class="mr-sub" :class="{bad:r.stock_variance>0}">{{ r.stock_variance > 0 ? 'فوق التقدير' : r.stock_variance < 0 ? 'دون التقدير' : 'مطابق للتقدير' }} {{ r.stock_variance ? money(Math.abs(r.stock_variance)) : '' }}</small></td>
              <td><span v-if="r.cost" class="mr-stack"><i v-for="p in PARTS" :key="p[0]" v-show="r.parts[p[0]] > 0" :style="{width: Math.min(100, r.parts[p[0]] / Math.max(r.sale, r.cost) * 100) + '%', background: p[2]}"></i></span><span v-else class="muted">لا تكلفة مسجّلة</span></td>
              <td class="n" :class="tone(r)">{{ r.profit !== null ? money(r.profit) : '—' }}</td>
              <td class="n"><span v-if="r.margin !== null" class="mr-mg" :class="tone(r)">{{ r.margin }}%</span><span v-else class="muted">—</span></td></tr>
              <tr v-if="!rows.length"><td colspan="7" class="muted" style="text-align:center;padding:20px">لا بونات في هذه التصفية.</td></tr></tbody></table>
          <div class="mr-legend"><span v-for="p in PARTS" :key="p[0]"><i :style="{background: p[2]}"></i>{{ p[1] }}</span></div></section>
        <section v-if="sel" class="mn-card"><div class="mn-card-h"><b>{{ sel.title }}</b><span class="muted">{{ sel.profit !== null && sel.profit < 0 ? 'لماذا خسارة؟' : 'التفصيل' }}</span></div>
          <div class="mr-br"><div class="r"><span>البيع</span><b>{{ money(sel.sale) }}</b></div>
            <div v-if="sel.stock_estimate != null" class="r"><span>بعد الخامات المتوقعة</span><b>{{ money(sel.sale - sel.stock_estimate) }}</b></div>
            <div v-if="sel.stock_actual != null" class="r"><span>بعد الخامات المصروفة</span><b>{{ money(sel.sale - sel.stock_actual) }}</b></div>
            <small v-if="sel.stock_actual != null || sel.stock_estimate != null" class="muted">قبل الحبر والتشغيل وأي تكاليف أخرى غير مسجّلة في صرف المواد.</small>
            <div v-for="p in PARTS" v-show="sel.parts[p[0]] > 0" :key="p[0]" class="r"><span><i :style="{background: p[2]}"></i>{{ p[1] }}</span><span>{{ money(sel.parts[p[0]]) }}</span></div>
            <div class="r t"><span>الربح</span><span :class="tone(sel)">{{ sel.profit !== null ? money(sel.profit) + ' (' + sel.margin + '%)' : 'لا تكلفة مسجّلة' }}</span></div>
            <p v-if="sel.cost && sel.margin < d.target" class="muted" style="margin:10px 0 0">لبلوغ هامش {{ d.target }}% كان السعر الأدنى <b>{{ money(minPrice(sel)) }}</b>{{ sel.m2 ? ' (≈ ' + money(minPrice(sel) / sel.m2) + ' / م²)' : '' }}.</p>
            <button type="button" class="cl-link" style="margin-top:8px" @click="go('/?card=' + encodeURIComponent(sel.order))">فتح البطاقة</button></div></section>
      </div>
    </template>
  </div>`,
};
// the monthly TVA return (G50): collected − recoverable = to pay, then «سدّدتُ G50» books the payment
const TvaReport = {
  components: { Icon },
  setup() {
    const d = ref(null), err = ref(null), month = ref(""), paying = ref(false), mode = ref(""), busy = ref(false);
    const load = async () => { err.value = null; try { d.value = await call("g50", month.value ? { month: month.value } : {}); if (!month.value) month.value = d.value.month; } catch (e) { err.value = e.message; } };
    onMounted(load); watch(month, (v, o) => { if (o) load(); });
    const monthName = (m) => new Date(m + "-01").toLocaleDateString("ar-DZ-u-nu-latn", { month: "long", year: "numeric" });
    const pay = async () => { if (busy.value || !validMode(mode.value)) return; busy.value = true; try { d.value = await call("pay_g50", { month: month.value, mode_of_payment: mode.value }, true); paying.value = false; toast("سُجّل تسديد TVA"); }
      catch (e) { toast(e.message, "error"); } finally { busy.value = false; } };
    const label = (l) => (l.kind === "return" ? `المرتجعات ${l.rate}%` : `المبيعات ${l.rate}%`);
    const csv = () => { const rows = [["البند", "رقم الأعمال خارج الرسم", "TVA"], ...d.value.lines.map((l) => [label(l), l.net, l.tax]), ["مبيعات معفاة", d.value.exempt, 0],
        ["المشتريات (قابلة للخصم)", d.value.purchases_net, -d.value.deductible], ["المبلغ للتصريح", "", d.value.due]];
      const text = "\ufeff" + rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `G50-${month.value}.csv`; a.click(); };
    return { d, err, month, monthName, paying, mode, busy, pay, label, csv, money, state };
  },
  template: `
  <section class="st2-card tv">
    <div class="yp-head"><h3 style="margin:0">TVA — {{ d ? monthName(d.month) : '' }}</h3>
      <select v-if="d" class="input" style="width:auto" v-model="month" aria-label="الشهر"><option v-for="m in d.months" :key="m" :value="m">{{ monthName(m) }}</option></select></div>
    <p v-if="err" class="alert error">{{ err }}</p>
    <div v-else-if="!d" class="m">جارٍ التحميل…</div>
    <template v-else>
      <div class="mp-kpis" style="grid-template-columns:repeat(3,1fr)"><div class="mp-kpi"><span>TVA المحصّلة (مبيعات)</span><b>{{ money(d.collected) }}</b></div>
        <div class="mp-kpi"><span>TVA القابلة للخصم (مشتريات)</span><b>{{ money(d.deductible) }}</b></div>
        <div class="mp-kpi" :class="d.due > 0 ? 'bad' : 'ok'"><span>{{ d.due > 0.005 ? 'الواجب دفعه' : d.due < -0.005 ? 'رصيد لصالحك (يُرحَّل)' : 'لا شيء للدفع' }}</span><b>{{ money(Math.abs(d.due)) }}</b></div></div>
      <table class="cl-table yp-t" style="margin-top:12px"><thead><tr><th>البند</th><th class="n">رقم الأعمال خارج الرسم</th><th class="n">TVA</th></tr></thead><tbody>
        <tr v-for="l in d.lines" :key="l.kind + l.rate"><td>{{ label(l) }} <span class="m">({{ l.count }})</span></td><td class="n">{{ money(l.net) }}</td><td class="n">{{ money(l.tax) }}</td></tr>
        <tr><td>مبيعات معفاة</td><td class="n">{{ money(d.exempt) }}</td><td class="n">—</td></tr>
        <tr><td>المشتريات والخدمات (قابلة للخصم) <span class="m">({{ d.purchases }})</span></td><td class="n">{{ money(d.purchases_net) }}</td><td class="n">{{ money(-d.deductible) }}</td></tr>
        <tr class="yp-tot"><td>المبلغ للتصريح</td><td></td><td class="n">{{ money(d.due) }}</td></tr></tbody></table>
      <p v-if="d.paid" class="alert info" style="margin-top:10px">صُرّح بهذا الشهر وسُدّد — {{ d.paid }}</p>
      <div v-else-if="paying" class="tv-pay" data-guide-window="tax-payment"><span>يخرج {{ money(d.due) }} من:</span><div class="seg" role="group" aria-label="الطريقة"><button v-for="m in state.boot.modes" :key="m.value" type="button" :aria-pressed="mode === m.value" @click="mode = m.value">{{ m.label }}</button></div>
        <div class="btn-row"><button type="button" class="cl-btn" @click="paying = false">رجوع</button><button type="button" class="cl-btn primary" :disabled="busy || !mode" @click="pay">تسجيل التسديد</button></div></div>
      <div class="btn-row" style="justify-content:flex-end;margin-top:12px"><button type="button" class="cl-btn" @click="csv">Excel</button><button v-if="!d.paid && d.due > 0.005 && !paying" type="button" class="cl-btn primary" @click="mode = ''; paying = true">سدّدتُ G50…</button></div>
    </template>
  </section>`,
};
const WorkshopHealth = {
  setup() {
    const {s,load} = useLoad(() => call("workshop_health"));
    onMounted(load);
    const groups = computed(() => {
      const d = s.data;
      if (!d) return [];
      return [
        ["فواتير لبونات مسلّمة لها رصيد",d.invoices.map(r => ({name:r.customer_name,detail:r.name+" · "+num(r.outstanding_amount)+" "+r.currency})), "/money"],
        ["بونات بتكلفة خامات مقدّرة تنتظر الصرف",d.pending.map(r => ({name:r.title || r.name,detail:r.customer_name,path:"/?card="+encodeURIComponent(r.name)})), "/"],
        ["لفّات تحتاج مراجعة الجرد",d.rolls.map(name=>({name})), "/stock"],
        ["خامات بلا تقييم",d.unvalued.map(name=>({name})), "/stock"],
        ["أسعار أقل من تكلفة الوصفة",d.under.map(r=>({name:r.name,detail:r.tier+" · "+money(r.price)+" مقابل "+money(r.cost)})), "/prices"],
        ["ماكينات ينقصها سجل الحبر",d.presses.map(name=>({name})), "/stock"]
      ];
    });
    const month = computed(()=>s.data?.month);
    const fixed = ref([]);
    const target = computed(()=>{
      const m=month.value;
      if (!m || m.income<=0) return null;
      const base=m.expenses.reduce((sum,r)=>sum+(fixed.value.includes(r.name)?Number(r.amount):0),0);
      const variable=m.cost-base;
      return base>0 && variable>=0 && variable<m.income ? base*m.income/(m.income-variable) : null;
    });
    return {s,load,groups,go,num,money,month,fixed,target};
  },
  template:`<section class="workshop-health">
    <div class="btn-row"><h2>مراجعة اليوم</h2><button class="cl-btn sm" @click="load" :disabled="s.loading">تحديث</button></div>
    <p v-if="s.error" class="alert error">{{ s.error }}</p>
    <p v-else-if="s.loading">جارٍ مراجعة السجلات…</p>
    <template v-else-if="s.data">
      <section v-if="month" class="manager-month">
        <b>نتائج الشهر من الدفتر · {{ month.start }} — {{ month.end }}</b>
        <dl><div><dt>الإيرادات</dt><dd>{{ money(month.income) }}</dd></div>
        <div><dt>المصاريف</dt><dd>{{ money(month.cost) }}</dd></div>
        <div><dt>صافي النتيجة</dt><dd :class="{bad:month.net<0}">{{ money(month.net) }}</dd></div></dl>
        <details><summary>النتيجة المسجّلة حسب المشروع</summary>
          <small>تشمل القيود المرتبطة بالمشروع خلال الفترة فقط، قبل توزيع المصاريف المشتركة.</small>
          <table class="issue-items"><thead><tr><th>المشروع</th><th>الإيراد</th><th>المصاريف</th><th>الصافي</th></tr></thead>
          <tbody><tr v-for="r in month.projects" :key="r.name"><td>{{ r.name }}</td><td>{{ money(r.income) }}</td><td>{{ money(r.expense) }}</td><td>{{ money(r.net) }}</td></tr></tbody></table>
        </details>
        <details><summary>صرف المخزون حسب الماكينة</summary>
          <small>الأعمدة التفصيلية جزء من الإجمالي. لا تُضاف مرة ثانية إلى المصاريف.</small>
          <table class="issue-items"><thead><tr><th>الماكينة</th><th>القارورات</th><th>TEST</th><th>تنظيف وتلف</th><th>إجمالي الصرف</th></tr></thead>
          <tbody><tr v-for="r in month.machines" :key="r.press"><td>{{ r.name }}</td><td>{{ money(r.bottles) }}</td><td>{{ money(r.tests) }}</td><td>{{ money(r.loss) }}</td><td>{{ money(r.cost) }}</td></tr></tbody></table>
        </details>
        <details><summary>المصاريف ونقطة التعادل التقديرية</summary>
          <p>حدّد الحسابات الثابتة كالإيجار. تُعامل بقية المصاريف كمتغيّرة. يعتمد التقدير على إيرادات الشهر ومصاريفه المسجّلة حتى اليوم.</p>
          <label v-for="r in month.expenses" :key="r.name"><input type="checkbox" v-model="fixed" :value="r.name">{{ r.name }} <b>{{ money(r.amount) }}</b></label>
          <p aria-live="polite">{{ target==null ? "يلزم تحديد مصاريف ثابتة وإيرادات تغطي التكلفة المتغيرة." : "إيرادات التعادل التقديرية · "+money(target) }}</p>
        </details>
      </section>
      <p :class="{bad:s.data.books?.differences}">{{ s.data.books?.at ? 'آخر تدقيق للدفاتر · '+s.data.books.at+' · الفروقات '+num(s.data.books.differences) : 'لا توجد نتيجة مسجّلة للتدقيق الليلي بعد.' }}</p>
      <details v-for="[title,items,path] in groups" :key="title" :open="items.length>0 && items.length<=4">
        <summary>{{ title }} <b>{{ num(items.length) }}</b></summary>
        <p v-if="!items.length" class="muted">لا توجد حالات في السجلات المفحوصة.</p>
        <button v-for="(item,i) in items" :key="i" type="button" @click="go(item.path || path)"><bdi>{{ item.name }}</bdi><span>{{ item.detail }}</span><span>مراجعة ←</span></button>
      </details>
      <small>فحص الأسعار يشمل {{ num(s.data.checked) }} صنفًا من قائمة الأسعار، بحد أقصى 1000. المقارنة متاحة للأصناف ذات تكلفة الوصفة المسجّلة.</small>
    </template>
  </section>`,
};

const ReportsPage2 = {
  emits: ["back"],
  components: { Icon, MaterialsReport, ProfitReport, TvaReport, WorkshopHealth },
  setup() {
    const period = ref("month"), from = ref(""), to = ref(""), custom = ref(false);
    const start = ref(""), end = ref("");
    const { s, load } = useLoad(() => call("reports2", period.value === "custom" ? { period: "custom", start: start.value, end: end.value } : { period: period.value }));
    onMounted(load);
    const setPeriod = (p) => {
      if (p === "custom") { custom.value = !custom.value; return; }
      custom.value = false;
      if (period.value === p) return;
      period.value = p;
      load();
    };
    const applyCustom = () => {
      if (!from.value || !to.value || from.value > to.value) return;
      period.value = "custom";
      start.value = from.value;
      end.value = to.value;
      custom.value = false;
      load();
    };
    const d = computed(() => s.data);
    const PERIODS = [["month", "الشهر"], ["quarter", "الربع"], ["year", "السنة"], ["custom", "فترة مخصّصة"]];
    const pname = (iso, kind) => { const x = parseDate(iso);
      if (kind === "year") return "سنة " + x.getFullYear();
      if (kind === "quarter") return `الربع ${["الأول", "الثاني", "الثالث", "الرابع"][Math.floor(x.getMonth() / 3)]} ${x.getFullYear()}`;
      if (kind === "month") return new Intl.DateTimeFormat("ar", { month: "long", year: "numeric" }).format(x);
      return date(iso); };
    const title = computed(() => { const p = d.value?.period; if (!p) return "";
      return p.kind === "custom" ? `${date(p.from)} — ${date(p.to)}` : `${pname(p.from, p.kind)} · مقارنة بـ ${pname(p.prev_from, p.kind)}`; });
    const cmp = (now, prev) => { if (!(prev > 0.005)) return "لا أرقام للفترة السابقة"; const p = Math.round(((now - prev) / prev) * 100);
      return p === 0 ? "مثل الفترة السابقة" : `${p > 0 ? "أكثر" : "أقل"} بـ ${Math.abs(p)}% من الفترة السابقة`; };
    const pct = (a, b) => (b > 0.005 ? Math.round((a / b) * 100) : 0);
    const maxM = computed(() => Math.max(1, ...(d.value?.months || []).flatMap((m) => [m.sales, m.expenses])));
    const mlabel = (iso) => new Intl.DateTimeFormat("ar", { month: "short" }).format(parseDate(iso));
    const ageTotal = computed(() => Object.values(d.value?.ageing || {}).reduce((x, y) => x + y, 0));
    const AGES = [["current", "لم يحن موعدها", "#667085"], ["d30", "1–30 يومًا", "#B54708"], ["d60", "31–60 يومًا", "#B42318"], ["older", "أكثر من 60 يومًا", "#7A271A"]];
    const maxTop = (l) => Math.max(1, ...(l || []).map((x) => x.total));
    const exportCsv = () => {
      const n = d.value.now, rows = [["البند", "القيمة"], ["الفترة", title.value], ["المبيعات المفوترة", n.invoiced], ["المحصّل", n.collected], ["المصاريف", n.expenses], ["الربح", n.profit],
        ["عدد الطلبات", n.orders], [], ["الطلب", "العميل", "المبيعات", "التكلفة", "الربح", "الهامش %"], ...d.value.profit.map((r) => [r.title, r.customer, r.revenue, r.cost, r.result, r.margin]),
        [], ["طريقة الدفع", "المبلغ", "عدد الدفعات"], ...(d.value.by_mode || []).map((x) => [x.label, x.total, x.n]),
        [], ["نوع المصروف", "المبلغ"], ...(d.value.expense_types || []).map((x) => [x.name, x.total]),
        [], ["المورد", "المشتريات", "الفواتير"], ...(d.value.purchases || []).map((x) => [x.name, x.total, x.n]),
        [], ["المادة المصروفة", "الكمية", "القيمة"], ...(d.value.materials || []).map((x) => [x.name, x.qty, x.total])];
      const text = "﻿" + rows.map((r) => r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(",")).join("\n");
      const el = document.createElement("a"); el.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })); el.download = `تقرير ${title.value}.csv`; el.click(); setTimeout(() => URL.revokeObjectURL(el.href), 1000);
    };
    const printIt = () => window.print();
    const marginTone = (m) => (m === null ? "" : m < 15 ? "bad" : m < 35 ? "warn" : "ok");
    const ageOpen = ref(null);
    const kfig = (v) => figN(Math.round((+v || 0) / 1000));
    const sumOf = (l) => (l || []).reduce((x, y) => x + (+y.total || 0), 0);
    const isCur = (iso) => d.value && String(iso).slice(0, 7) === String(d.value.period.to).slice(0, 7);
    const rtab = ref("general");
    return { rtab, figN, ageOpen, kfig, sumOf, isCur, uom, s, load, d, period, from, to, start, end, custom, setPeriod, applyCustom, PERIODS, title, cmp, pct, maxM, mlabel, ageTotal, AGES, maxTop, exportCsv, printIt, marginTone, money, fig, date, go, state };
  },
  template: `
  <div class="cl rp workspace-page operations-workspace operations-reports">
    <div class="cl-main">
      <header class="operations-head">
        <button type="button" class="cl-btn icon ghost operations-back" aria-label="رجوع" @click="$emit('back')"><Icon name="back" :size="19"/></button>
      <h1>التقارير</h1>
        <div v-if="!['tva','health'].includes(rtab) && title && !s.loading" class="operations-period">{{ title }}</div>
        <div class="workspace-actions btn-row">
          <button v-if="rtab === 'general'" type="button" class="cl-btn" :disabled="!d || s.loading || !!s.error" @click="exportCsv"><Icon name="file" :size="16"/>تصدير CSV</button>
          <button type="button" class="cl-btn" :disabled="rtab === 'general' && (!d || s.loading || !!s.error)" @click="printIt"><Icon name="printer" :size="16"/>طباعة</button>
        </div>
      </header>
      <div class="reports-controls">
        <nav class="operations-tabs" role="tablist" aria-label="أنواع التقارير"><button type="button" role="tab" :aria-selected="rtab === 'general'" @click="rtab = 'general'">المال والمبيعات</button><button type="button" role="tab" :aria-selected="rtab === 'profit'" @click="rtab = 'profit'">الربح</button><button type="button" role="tab" :aria-selected="rtab === 'materials'" @click="rtab = 'materials'">المواد</button><button v-if="state.boot.role === 'manager'" type="button" role="tab" :aria-selected="rtab === 'tva'" @click="rtab = 'tva'">TVA</button><button v-if="state.boot.role === 'manager'" type="button" role="tab" :aria-selected="rtab === 'health'" @click="rtab = 'health'">صحة المطبعة</button></nav>
        <div v-if="!['tva','health'].includes(rtab)" class="reports-period">
          <span class="muted">الفترة</span>
          <div class="mn-month cb-views" role="group" aria-label="الفترة">
            <button v-for="p in PERIODS" :key="p[0]" type="button" :aria-pressed="p[0] === 'custom' ? custom || period === 'custom' : !custom && period === p[0]" @click="setPeriod(p[0])">{{ p[1] }}</button>
          </div>
        </div>
        <form v-if="custom && !['tva','health'].includes(rtab)" class="reports-dates" data-guide-window="report-period" @submit.prevent="applyCustom">
          <label class="cl-fgroup"><span>من</span><input type="date" class="input" v-model="from"></label>
          <label class="cl-fgroup"><span>إلى</span><input type="date" class="input" :min="from || null" v-model="to"></label>
          <button type="submit" class="cl-btn primary" :disabled="!from || !to || from > to">عرض</button>
          <button type="button" class="cl-btn" @click="custom=false">إلغاء</button>
          <span role="status" class="report-range-note">{{ from && to && from > to ? 'تاريخ النهاية يسبق البداية.' : 'اضغط «عرض» لتحديث الأرقام.' }}</span>
        </form>
      </div>
      <div class="operations-body">
      <WorkshopHealth v-if="rtab === 'health'"/>
      <TvaReport v-else-if="rtab === 'tva'"/>
      <MaterialsReport v-else-if="rtab === 'materials'" :key="['materials', period, start, end].join('/')" :period="period" :from="start" :to="end"/>
      <ProfitReport v-else-if="rtab === 'profit'" :key="['profit', period, start, end].join('/')" :period="period" :from="start" :to="end"/>
      <div v-else-if="s.loading" class="ws-loading" role="status">جارٍ التحميل…</div>
      <div v-else-if="s.error" class="alert error operations-error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <template v-else-if="d">
        <div class="report-metrics" aria-label="ملخص المال والمبيعات">
          <div><span>المبيعات دون الرسم</span><b class="money">{{ money(d.now.invoiced) }}</b><small>{{ cmp(d.now.invoiced, d.prev.invoiced) }}</small></div>
          <div><span>صافي المقبوضات</span><b class="money" :class="{ok:d.now.collected>0,bad:d.now.collected<0}">{{ money(d.now.collected) }}</b><small>بعد ردّ المبالغ للعملاء</small></div>
          <div><span>المصاريف</span><b class="money" :class="{bad:d.now.expenses>0}">{{ money(d.now.expenses) }}</b><small>{{ cmp(d.now.expenses, d.prev.expenses) }}</small></div>
          <div><span>الربح المحاسبي</span><b class="money" :class="{bad:d.now.profit<0, ok:d.now.profit>0}">{{ money(d.now.profit) }}</b><small>{{ d.now.income > 0 ? 'هامش ' + pct(d.now.profit, d.now.income) + '%' : 'الإيرادات ناقص المصاريف' }}</small></div>
          <div><span>عدد الطلبات</span><b>{{ d.now.orders }}</b><small>{{ d.now.orders ? 'متوسط الطلب ' + fig(d.now.orders_total / d.now.orders) + ' دج' : '—' }}</small></div>
          <div><span>في الوقت</span><b>{{ d.now.delivered ? pct(d.now.delivered - d.now.late, d.now.delivered) + '%' : '—' }}</b><small>{{ d.now.delivered ? d.now.late + ' من ' + d.now.delivered + ' سُلّمت متأخرة' : 'لا تسليمات في الفترة' }}</small></div>
        </div>
        <details class="report-explain">
          <summary>ما الفرق بين المبيعات والمقبوضات والربح؟</summary>
          <p>المبيعات هي صافي الفواتير دون الرسم. تشمل المقبوضات دفعات العملاء خلال الفترة، وقد تضم تسبيقات أو تحصيل فواتير قديمة.</p>
          <p>الربح المحاسبي = الإيرادات المسجّلة <b>{{ money(d.now.income) }}</b> − المصاريف <b>{{ money(d.now.expenses) }}</b> = <b>{{ money(d.now.profit) }}</b></p>
          <p v-if="Math.abs(d.now.income - d.now.invoiced) > 0.5">الفرق بين الإيرادات والمبيعات المفوترة <b>{{ money(d.now.income - d.now.invoiced) }}</b> وقد يشمل دخلًا آخر أو تسويات.</p>
        </details>
        <div class="mn-grid reports-grid">
          <div class="mn-col">
            <section class="mn-card"><div class="mn-card-h"><b>المبيعات والمصاريف</b><span class="mn-legend"><span><i class="rp-s"></i>المبيعات</span><span><i class="rp-e"></i>المصاريف</span><span>آخر 12 شهرًا · بالآلاف</span></span></div>
              <div class="reports-chart-scroll" tabindex="0" role="region" aria-label="مخطط المبيعات والمصاريف الشهري"><div class="mn-chart rp-chart" role="img" aria-label="المبيعات والمصاريف لآخر 12 شهرًا">
                <div v-for="m in d.months" :key="m.month" class="mn-wk rp-mo" :class="{cur: isCur(m.month)}" :title="mlabel(m.month) + ': مبيعات ' + fig(m.sales) + ' · مصاريف ' + fig(m.expenses)">
                  <span class="rp-v">{{ kfig(m.sales) }}</span><span class="rp-v2">{{ kfig(m.expenses) }}</span>
                  <div class="mn-bars"><span class="rp-s" :style="{height: (m.sales / maxM * 100) + '%'}"></span><span class="rp-e" :style="{height: (m.expenses / maxM * 100) + '%'}"></span></div><small>{{ mlabel(m.month) }}</small></div></div></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>ربحية الطلبات</b><span class="muted">الأقل ربحًا أولًا</span></div>
              <table class="cl-table mn-table"><thead><tr><th>الطلب</th><th class="n">المبيعات</th><th class="n" title="المواد المصروفة والتكاليف المسجّلة على الطلب، دون الحبر التقديري (تبويب «الربح» يضيفه)">التكلفة المسجّلة</th><th class="n">الربح</th><th class="n">الهامش</th></tr></thead><tbody>
                <tr v-if="!d.profit.length"><td colspan="5" class="cl-empty">لا طلبات مفوترة في هذه الفترة.</td></tr>
                <tr v-for="r in d.profit" :key="r.name" @click="go('/?card=' + encodeURIComponent(r.name))"><td style="white-space:normal"><a class="cl-name cl-link" :href="'/atelier?card=' + encodeURIComponent(r.name)" @click.stop.prevent="go('/?card=' + encodeURIComponent(r.name))">{{ r.title }}</a><span class="muted" style="display:block">{{ r.customer }}</span></td>
                  <td class="n">{{ fig(r.revenue) }}</td><td class="n muted">{{ fig(r.cost) }}</td><td class="n"><span class="cl-bal" :class="r.result < 0 ? 'bad' : ''">{{ fig(r.result) }}</span></td>
                  <td class="n"><span class="rp-m" :class="marginTone(r.margin)">{{ r.margin === null ? '—' : r.margin + '%' }}</span></td></tr></tbody></table></section>
            <section class="mn-card"><div class="mn-card-h"><b>أعمار الديون</b><b class="bad">{{ money(ageTotal) }}</b></div>
              <div class="rp-ages"><button v-for="x in AGES" :key="x[0]" type="button" class="rp-age" :aria-pressed="ageOpen === x[0]" :disabled="!(d.debtors && d.debtors[x[0]] || []).length" @click="ageOpen = ageOpen === x[0] ? null : x[0]"><span class="muted">{{ x[1] }}</span><b :style="{color: x[2]}">{{ fig(d.ageing[x[0]]) }}</b><i :style="{background: x[2], width: Math.max(2, pct(d.ageing[x[0]], ageTotal)) + '%'}"></i></button></div>
              <div v-if="ageOpen && d.debtors" class="rp-debtors"><button v-for="x in d.debtors[ageOpen]" :key="x.invoice" type="button" class="rp-rank rp-link" @click="go('/customers/' + encodeURIComponent(x.customer))">
                <div style="flex:1;min-width:0"><span class="cl-name ellipsis" style="display:block">{{ x.customer_name }}</span><span class="muted">فاتورة {{ x.invoice }}<template v-if="x.late"> · متأخرة {{ x.late }} {{ x.late <= 10 ? 'أيام' : 'يومًا' }}</template></span></div>
                <div class="rp-val"><b>{{ fig(x.amount) }}</b></div><span class="rp-go">‹ فتح</span></button></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>المحصّل حسب طريقة الدفع</b><span class="muted">{{ money(sumOf(d.by_mode)) }}</span></div>
              <div v-if="!(d.by_mode || []).length" class="mn-empty">لا دفعات في هذه الفترة.</div>
              <div v-else class="rp-modes"><div v-for="x in d.by_mode" :key="x.mode || 'x'"><span class="muted">{{ x.label }}</span><b>{{ fig(x.total) }}</b><small class="muted">{{ pct(x.total, sumOf(d.by_mode)) }}% · {{ x.n }} {{ x.n === 1 ? 'دفعة' : 'دفعات' }}</small></div></div></section>
          </div>
          <div class="mn-col">
            <section class="mn-card"><div class="mn-card-h"><b>أفضل العملاء</b><span class="muted">حسب المبيعات</span></div>
              <div v-if="!d.top_customers.length" class="mn-empty">لا مبيعات في هذه الفترة.</div>
              <div v-for="(c, i) in d.top_customers" :key="c.name" class="rp-rank rp-link" role="link" tabindex="0" @click="c.customer && go('/customers/' + encodeURIComponent(c.customer))" @keydown.enter="c.customer && go('/customers/' + encodeURIComponent(c.customer))"><span class="muted">{{ i + 1 }}</span><div style="flex:1;min-width:0"><span class="cl-name ellipsis" style="display:block">{{ c.name }}</span><div class="mn-catbar"><span :style="{width: (c.total / maxTop(d.top_customers) * 100) + '%'}"></span></div></div>
                <div class="rp-val"><b>{{ fig(c.total) }}</b><span class="muted">{{ c.n }} {{ c.n === 1 ? 'فاتورة' : 'فواتير' }}</span></div></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>المصاريف حسب النوع</b><span class="muted">{{ money(sumOf(d.expense_types)) }}</span></div>
              <div v-if="!(d.expense_types || []).length" class="mn-empty">لا مصاريف في هذه الفترة.</div>
              <div v-for="c in d.expense_types" :key="c.name" class="rp-rank"><div style="flex:1;min-width:0"><span class="cl-name ellipsis" style="display:block">{{ c.name }}</span><div class="mn-catbar rp-bar-o"><span :style="{width: pct(c.total, maxTop(d.expense_types)) + '%'}"></span></div></div>
                <div class="rp-val"><b>{{ fig(c.total) }}</b><span class="muted">{{ pct(c.total, sumOf(d.expense_types)) }}%</span></div></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>المشتريات حسب المورد</b><span class="muted">{{ money(sumOf(d.purchases)) }}</span></div>
              <div v-if="!(d.purchases || []).length" class="mn-empty">لا مشتريات في هذه الفترة.</div>
              <div v-for="c in d.purchases" :key="c.supplier" class="rp-rank"><div style="flex:1;min-width:0"><span class="cl-name ellipsis" style="display:block">{{ c.name }}</span><div class="mn-catbar rp-bar-g"><span :style="{width: pct(c.total, maxTop(d.purchases)) + '%'}"></span></div></div>
                <div class="rp-val"><b>{{ fig(c.total) }}</b><span class="muted">{{ c.n }} {{ c.n === 1 ? 'فاتورة' : 'فواتير' }}</span></div></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>المواد المصروفة من المخزون</b><span class="muted">{{ money(sumOf(d.materials)) }}</span></div>
              <div v-if="!(d.materials || []).length" class="mn-empty">لم تُصرف مواد في هذه الفترة.</div>
              <table v-else class="cl-table mn-table"><thead><tr><th>المادة</th><th class="n">الكمية</th><th class="n">القيمة</th></tr></thead><tbody>
                <tr v-for="x in d.materials" :key="x.item_code" style="cursor:default"><td>{{ x.name }}</td><td class="n">{{ figN(x.qty) }} {{ uom(x.uom) }}</td><td class="n">{{ fig(x.total) }}</td></tr></tbody></table></section>
            <section class="mn-card"><div class="mn-card-h"><b>أكثر الخدمات طلبًا</b></div>
              <div v-if="!d.top_services.length" class="mn-empty">لا طلبات في هذه الفترة.</div>
              <div v-for="(c, i) in d.top_services" :key="c.name" class="rp-rank"><span class="muted">{{ i + 1 }}</span><div style="flex:1;min-width:0"><span class="cl-name ellipsis" style="display:block">{{ c.name }}</span><div class="mn-catbar"><span :style="{width: (c.total / maxTop(d.top_services) * 100) + '%'}"></span></div></div>
                <div class="rp-val"><b>{{ fig(c.total) }}</b><span class="muted">{{ c.n }} {{ c.n === 1 ? 'طلب' : 'طلبات' }}</span></div></div></section>
            <section class="mn-card"><div class="mn-card-h"><b>عمل الفريق</b><span class="muted">أُنجز في الفترة · جارٍ الآن</span></div>
              <table class="cl-table mn-table"><thead><tr><th>الشخص</th><th class="n">أنجز</th><th class="n">جارية</th><th class="n">متأخرة</th></tr></thead><tbody>
                <tr v-if="!d.team.length"><td colspan="4" class="cl-empty">لا بطاقات مسندة بعد.</td></tr>
                <tr v-for="t in d.team" :key="t.name" style="cursor:default"><td><span class="cl-name">{{ t.name }}</span><span v-if="t.role" class="muted"> · {{ t.role }}</span></td>
                  <td class="n">{{ t.done }}</td><td class="n">{{ t.open }}</td><td class="n"><span :class="{'rp-late': t.late}">{{ t.late }}</span></td></tr></tbody></table></section>
          </div>
        </div>
      </template>
      </div>
    </div>
  </div>`,
};

// ------------------------------------------------------------------ design system reference (/atelier/ds)
const DS_COLORS = [
  ["--primary", "الرئيسي"], ["--primary-weak", "الرئيسي الفاتح"], ["--accent", "علامة (ليموني)"], ["--nav-bg", "القائمة"],
  ["--ink", "النص"], ["--ink-3", "النص الثانوي"], ["--bg", "الخلفية"], ["--line", "الحدود"],
  ["--success", "نجاح"], ["--warning", "تحذير"], ["--danger", "خطر"], ["--info", "معلومة"],
];

// ------------------------------------------------------------------ more (phone)


// Receipts: photos are shrunk to 1600px JPEG before upload (phone photos are often 5–10 MB); PDFs go as they are.
async function shrinkImage(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || file.size < 400 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}
async function uploadPrivate(file, doctype, docname) {
  const fd = new FormData();
  fd.append("file", file, file.name); fd.append("doctype", doctype); fd.append("docname", docname); fd.append("is_private", "1");
  const res = await fetch("/api/method/upload_file", { method: "POST", body: fd, credentials: "same-origin", headers: { "X-Frappe-CSRF-Token": window.csrf_token } });
  if (!res.ok) throw new Error(serverMessage(await res.json().catch(() => ({}))));
  return (await res.json()).message;
}

// ------------------------------------------------------------------ expense sheet
const ExpenseSheet = {
  props: ["opts"], components: { Icon, PaymentMethodStrip },
  setup(props) {
    const f = reactive({ account: "", amount: "", mode: "", description: "", order: props.opts.order || "", date: todayISO() });
    const receipt = ref(null), receiptError = ref(null), uploadWarn = ref(null), fileInput = ref(null), amountInput = ref(null);
    const chooseReceipt = () => fileInput.value?.click();
    const onFile = (e) => {
      const file = e.target.files?.[0]; receiptError.value = null;
      if (!file) return;
      if (!/^image\/|^application\/pdf$/.test(file.type)) { receiptError.value = t("e_receipt_type"); e.target.value = ""; return; }
      if (file.size > 15 * 1048576) { receiptError.value = t("e_receipt_big"); e.target.value = ""; return; }
      receipt.value = { file, name: file.name, size: file.size, url: file.type.startsWith("image/") ? URL.createObjectURL(file) : null };
    };
    const dropReceipt = () => {
      if (receipt.value?.url) URL.revokeObjectURL(receipt.value.url);
      receipt.value = null; receiptError.value = null;
      if (fileInput.value) fileInput.value.value = "";
    };
    onBeforeUnmount(dropReceipt);
    const opts = ref(null), loadError = ref(null), saving = ref(false), error = ref(null), attempted = ref(false), done = ref(null);
    const focusAmount = () => nextTick(() => amountInput.value?.focus());
    onMounted(async () => {
      try { opts.value = await call("expense_options"); } catch (e) { loadError.value = e.message; }
      focusAmount();
    });
    const frequent = computed(() => (opts.value?.accounts || []).filter((a) => a.used).sort((a, b) => b.used - a.used).slice(0, 6));
    const errs = computed(() => ({
      account: !f.account ? t("e_err_account") : null, amount: !(moneyValue(f.amount) >= 0.005) ? t("err_amount") : null,
      mode: validMode(f.mode) ? null : "اختر طريقة الدفع",
      description: !f.description.trim() ? t("e_err_desc") : null,
    }));
    const close = () => { if (!saving.value) state.sheet = null; };
    async function save() {
      if (saving.value || done.value) return;
      attempted.value = true; error.value = null;
      const first = ["account", "amount", "mode", "description"].find((k) => errs.value[k]);
      if (first) { document.getElementById({ account: "e-q", amount: "e-a", mode: "e-mode", description: "e-d" }[first])?.focus(); return; }
      const attachment = receipt.value?.file;
      saving.value = true;
      try {
        const entry = await call("record_expense", { account: f.account, amount: cents(moneyValue(f.amount)), mode_of_payment: f.mode, description: f.description,
          sales_order: f.order || null, posting_date: f.date }, true);
        if (attachment) {
          // The expense is already booked; a failed upload must not hide that.
          try { await uploadPrivate(await shrinkImage(attachment), "Journal Entry", entry.name); entry.receipt = true; }
          catch (e) { uploadWarn.value = t("e_receipt_failed", e.message || t("error_net")); }
        }
        done.value = entry;
        toast(t("e_done", entry.name));
        state.rev++;
      } catch (e) { error.value = e.message; }
      finally { saving.value = false; }
    }
    const again = () => {
      Object.assign(f, { account: "", amount: "", mode: "", description: "", order: "" });
      dropReceipt(); uploadWarn.value = null; done.value = null; attempted.value = false;
      focusAmount();
    };
    return { receipt, receiptError, uploadWarn, fileInput, amountInput, chooseReceipt, onFile, dropReceipt, fileSize, f, opts, loadError,
      saving, error, attempted, errs, save, close, done, again, frequent, t, state, todayISO, dfw, parseDate };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="exp-h" @keydown.esc.stop="close">
    <form class="sheet form2 dialog-surface" :class="{'expense-form aligned-form': !done}" novalidate @submit.prevent="save">
      <div class="sh-head">
        <span v-if="!done" class="pay-icon"><Icon name="wallet" :size="19"/></span>
        <h2 id="exp-h">مصروف</h2>
        <button type="button" class="cl-btn icon ghost" :aria-label="t('close')" :disabled="saving" @click="close"><Icon name="x" :size="18"/></button>
      </div>
      <template v-if="done">
        <div class="alert success"><Icon name="check" :size="16"/><span>{{ t('e_done', done.name) }}<template v-if="done.project"> · {{ t('e_on_order') }}</template><template v-if="done.receipt"> · {{ t('e_receipt_saved') }}</template></span></div>
        <div v-if="uploadWarn" class="alert warn" role="alert"><Icon name="alert" :size="16"/><span>{{ uploadWarn }}</span></div>
        <div class="row wrap"><button type="button" class="cl-btn primary" @click="again">{{ t('e_another') }}</button>
          <button type="button" class="cl-btn ghost" @click="close">{{ t('close') }}</button></div>
      </template>
      <div v-else-if="loadError" class="alert error" role="alert"><Icon name="alert" :size="16"/><span>{{ loadError }}</span></div>
      <div v-else-if="!opts" class="meta">{{ t('loading') }}</div>
      <template v-else>
        <div class="f2-body solo" :inert="saving"><div class="f2-main">
        <div v-if="error" class="alert error" role="alert"><Icon name="alert" :size="16"/><span>{{ error }}</span></div>
        <div class="field f2-amt"><label for="e-a" class="req">المبلغ</label>
          <div class="pay-amount pay-amount-new">
            <input data-amount inputmode="text" id="e-a" ref="amountInput" class="input num" :class="{invalid: attempted && errs.amount}" type="text" autocomplete="off" v-model="f.amount" placeholder="مثلاً 5000 أو 2000+3000" enterkeyhint="next">
            <span class="pay-currency" aria-hidden="true">{{ t('currency') }}</span>
          </div>
          <span v-if="attempted && errs.amount" class="error-text">{{ errs.amount }}</span></div>
        <div class="field"><label for="e-d" class="req">البيان</label>
          <input id="e-d" class="input" :class="{invalid: attempted && errs.description}" type="text" v-model="f.description" :placeholder="t('e_desc_ph')" enterkeyhint="next">
          <span v-if="attempted && errs.description" class="error-text">{{ errs.description }}</span></div>
        <div class="field"><label for="e-q" class="req">نوع المصروف</label>
          <select id="e-q" class="input" :class="{invalid: attempted && errs.account}" v-model="f.account"><option value="" disabled>اختر النوع</option>
            <optgroup v-if="frequent.length" label="الأكثر استعمالًا"><option v-for="a in frequent" :key="'f' + a.name" :value="a.name">{{ a.account_name }}</option></optgroup>
            <optgroup label="كل الأنواع"><option v-for="a in opts.accounts" :key="a.name" :value="a.name">{{ a.account_name }}</option></optgroup></select>
          <span v-if="attempted && errs.account" class="error-text">{{ errs.account }}</span></div>
        <div class="field"><span class="label req">طريقة الدفع</span>
          <PaymentMethodStrip id="e-mode" v-model="f.mode" :modes="state.boot.modes" tabindex="-1" :aria-invalid="attempted && !!errs.mode"/>
          <span v-if="attempted && errs.mode" class="error-text">{{ errs.mode }}</span></div>
        <h3 class="expense-reference">المرجع</h3>
        <div class="field"><label for="e-o">على طلب</label>
          <select id="e-o" class="input" v-model="f.order"><option value="">{{ t('e_order_none') }}</option>
            <option v-for="o in opts.orders" :key="o.name" :value="o.name">{{ (o.atelier_subject || o.name) + ' — ' + o.customer_name }}</option></select>
          <span class="hint">{{ f.order ? t('e_order_hint') : t('e_general_hint') }}</span></div>
        <div class="field"><span class="label">الوصل</span>
          <div class="expense-attachment">
            <div v-if="receipt" class="row expense-attachment-preview">
              <img v-if="receipt.url" :src="receipt.url" alt="">
              <Icon v-else name="file" :size="28" class="muted"/>
              <span class="expense-attachment-name"><bdi class="ellipsis" :title="receipt.name">{{ receipt.name }}</bdi><span class="meta" v-html="fileSize(receipt.size)"></span></span>
              <button type="button" class="cl-btn sm ghost" @click="dropReceipt">{{ t('e_receipt_remove') }}</button>
            </div>
            <button v-else type="button" class="cl-btn expense-attachment-picker" @click="chooseReceipt"><Icon name="image" :size="18"/>{{ t('e_receipt_add') }}</button>
            <input id="e-r" ref="fileInput" type="file" accept="image/*,application/pdf" hidden @change="onFile">
          </div>
          <span v-if="receiptError" class="error-text" role="alert">{{ receiptError }}</span>
          <span v-else class="hint">{{ t('e_receipt_hint') }}</span></div>
        <div class="field"><label for="e-dt">{{ t('c_date') }}</label>
          <input id="e-dt" class="input" type="date" v-model="f.date" :max="todayISO()">
          <span v-if="f.date" class="hint">{{ dfw.format(parseDate(f.date)) }}</span></div>
</div></div>
        <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="saving">{{ saving ? t('of_saving') : t('e_save') }}</button><button type="button" class="cl-btn" :disabled="saving" @click="close">إلغاء</button></div>
      </template>
    </form>
  </div>`,
};

// ------------------------------------------------------------------ shell
const NAV = [
  { key: "today", path: "/today", icon: "home", label: "nav_home", match: ["today"], manager: true },
  { key: "orders", path: "/orders", icon: "orders", label: "nav_orders", match: ["home", "order", "order-new", "orders"] },
  { key: "projects", path: "/projects", icon: "grid", label: "nav_projects", match: ["projects"], need: "customer" },
  { key: "customers", path: "/customers", icon: "users", label: "nav_customers", match: ["customer", "customers"], need: "customer" },
  { key: "suppliers", path: "/suppliers", icon: "factory", label: "nav_suppliers", match: ["suppliers", "supplier"], need: "finance" },
  { key: "money", path: "/money", icon: "wallet", label: "nav_money_simple", match: ["money"], need: "finance" },
  { key: "box", path: "/box", icon: "wallet", label: "nav_box", match: ["box"], need: "box" },
];
const SECTION_NAV = [
  { key: "stock", path: "/stock", icon: "box", label: "nav_stock", match: ["stock"], need: "stock" },
  { key: "purchase-requests", path: "/purchase-requests", icon: "file", label: "nav_purchase_requests", match: ["purchase-requests"], need: "purchase_requests" },
  { key: "machines", path: "/machines", icon: "gear", label: "nav_machines", match: ["machines"] },
  { key: "prices", path: "/prices", icon: "tag", label: "nav_prices", match: ["prices"], need: "prices" },
  { key: "montage", path: "/montage", icon: "montage", label: "nav_montage", match: ["montage"], need: "montage" },
  { key: "calc", path: "/calc", icon: "calc", label: "nav_calc", match: ["calc"], need: "finance" },
  { key: "reports", path: "/reports", icon: "chart", label: "nav_reports", match: ["reports"], need: "finance" },
  { key: "team", path: "/team", icon: "users", label: "nav_team", match: ["team"], need: "prices" },
];

// Delivery never waits for this: the sheet opens after it, and can be left for later from the card.
// one window at a time: a second one (payment after materials…) waits its turn
function showSheet(x) { if (state.sheet) (state.sheetQueue ||= []).push(x); else state.sheet = x; }
watch(() => state.sheet, (v) => { if (!v && state.sheetQueue?.length) nextTick(() => { state.sheet = state.sheetQueue.shift(); }); });
// at delivery: «استلمت الباقي؟» with the same single field as purchases (amount + method; less = stays owed)
function offerPayment(c) {
  if (!c || c.price_pending || !state.boot.can?.payment) return;
  const left = (+c.grand_total || 0) - (+c.paid || 0);
  if (left > 0.005) showSheet({ type: "collect", order: c.name, title: c.title, customer: c.customer, customer_name: c.customer_name, total: +c.grand_total, paid: +c.paid || 0 });
}
const CollectSheet = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const o = props.opts, left = cents(o.total - o.paid), amount = ref(""), mode = ref("");
    const busy = ref(false), err = ref(null), attempted = ref(false), amountInput = ref(null);
    const cheque = reactive({ number: "", date: "" });
    const typed = computed(() => readAmount(amount.value));
    const got = computed(() => cents(typed.value));
    const debtOnly = computed(() => typed.value === 0);
    const problem = computed(() => {
      if (typed.value === null) return "اكتب المبلغ المستلم";
      if (!Number.isFinite(typed.value) || typed.value < 0 || (!debtOnly.value && got.value === 0)) return "أدخل مبلغًا صحيحًا";
      if (got.value > left) return "المبلغ أكبر من باقي الطلب";
      return null;
    });
    const remaining = computed(() => problem.value ? left : cents(left - got.value));
    const canChooseMethod = computed(() => !problem.value && got.value > 0);
    const close = () => { if (!busy.value) state.sheet = null; };
    onMounted(() => amountInput.value?.focus());
    const paymentAttempt = receiptAttempt();
    const save = async () => {
      if (busy.value || debtOnly.value) return;
      attempted.value = true;
      err.value = problem.value || (!state.boot.modes.length ? "لا توجد طريقة دفع مفعّلة" : !validMode(mode.value) ? "اختر طريقة الدفع" : null);
      if (!err.value && mode.value === "Cheque" && (!cheque.number.trim() || !cheque.date)) err.value = "أدخل رقم الصك وتاريخه";
      if (err.value) return;
      const paid = got.value, balance = remaining.value;
      busy.value = true;
      try {
        await call("record_payment", paymentAttempt({ customer: o.customer, amount: paid, mode_of_payment: mode.value, sales_order: o.order,
          ...(mode.value === "Cheque" ? { reference_no: cheque.number.trim(), reference_date: cheque.date } : {}) }), true);
        toast(balance > 0 ? `سُجّل التحصيل — يبقى على العميل ${money(balance)}` : "سُجّل التحصيل — خالص");
        state.rev++;
        state.sheet = null;
      } catch (e) { err.value = e.message; } finally { busy.value = false; }
    };
    // Delivery already happened. Keeping debt makes no payment entry.
    const owed = () => { if (!busy.value) { toast(`يبقى على ${o.customer_name} ${money(left)} دينًا`); close(); } };
    return { o, left, amount, amountInput, mode, cheque, debtOnly, remaining, canChooseMethod, busy, err,
      attempted, problem, close, save, owed, money, state };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="co-h" @keydown.esc.stop="close">
    <form class="sheet form2 aligned-form dialog-surface collection-sheet" novalidate @submit.prevent="save">
      <div class="sh-head"><span class="pay-icon"><Icon name="wallet" :size="19"/></span><div><h2 id="co-h">تحصيل باقي الطلب</h2><span class="muted">{{ o.title }} · {{ o.customer_name }}</span></div>
        <button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
      <div v-if="err" class="alert error" role="alert">{{ err }}</div>
      <div class="f2-body solo"><div class="f2-main">
        <div class="field f2-amt"><label for="co-a">المبلغ المستلم</label><div class="pay-amount pay-amount-new"><input data-amount inputmode="text" id="co-a" ref="amountInput" class="input num" v-model="amount" placeholder="0" :disabled="busy" :aria-invalid="attempted && !!problem"><span class="pay-currency" aria-hidden="true">دج</span></div></div>
        <div class="field"><span class="label">طريقة الدفع</span>
          <div class="pay-methods" role="group" aria-label="طريقة الدفع"><button v-for="m in state.boot.modes" :key="m.value" type="button" :disabled="busy || !canChooseMethod" :aria-pressed="canChooseMethod && mode === m.value" @click="mode = m.value">{{ m.label }}</button></div></div>
        <template v-if="canChooseMethod && mode === 'Cheque'">
          <div class="field"><label for="co-cheque-number">رقم الصك</label><input id="co-cheque-number" class="input" v-model="cheque.number" required></div>
          <div class="field"><label for="co-cheque-date">تاريخ الصك</label><input id="co-cheque-date" class="input" type="date" v-model="cheque.date" required></div>
        </template>
        <div class="field pay-account"><span class="label" id="co-summary">ملخّص الطلب</span>
          <dl class="pay-summary" aria-labelledby="co-summary">
            <div><dt>مجموع الطلب</dt><dd>{{ money(o.total) }}</dd></div>
            <div><dt>دُفع من قبل</dt><dd>{{ money(o.paid) }}</dd></div>
            <div><dt>الباقي الآن</dt><dd>{{ money(left) }}</dd></div>
            <div class="pay-result"><dt>الباقي بعد التحصيل</dt><dd aria-live="polite">{{ money(remaining) }}</dd></div>
          </dl>
        </div>
      </div></div>
      <div class="sh-foot btn-row"><button v-if="!debtOnly" type="submit" class="cl-btn primary" :disabled="busy">تسجيل التحصيل</button>
        <button type="button" class="cl-btn" :class="{primary: debtOnly}" :disabled="busy" @click="owed">إبقاء كامل الباقي دينًا</button></div>
    </form>
  </div>`,
};
// cancelling an order / returning a delivered one (manager): never a deletion, always the reversing document
const OpeningSheet = {
  props: ["opts"],
  setup(props) {
    const cust = props.opts.party_type === "Customer";
    const d = ref(null), err = ref(null), busy = ref(false), amount = ref(""), date = ref(todayISO()), remark = ref(""), undo = ref(null), why = ref("");
    const load = async () => { try { d.value = await call("opening_info", { party_type: props.opts.party_type, party: props.opts.party }); } catch (e) { err.value = e.message; } };
    onMounted(load);
    const close = () => (state.sheet = null);
    const save = async () => { if (busy.value || !(moneyValue(amount.value) >= 0.005)) return; busy.value = true; err.value = null;
      try { const r = await call("add_opening", { party_type: props.opts.party_type, party: props.opts.party, amount: cents(moneyValue(amount.value)), date: date.value, remark: remark.value }, true);
        d.value = r; amount.value = ""; remark.value = ""; toast(`سُجّل الدين السابق — ${r.journal}`); state.rev++; }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    const reverse = async () => { busy.value = true; err.value = null;
      try { const r = await call("reverse_opening", { journal: undo.value, reason: why.value }, true); d.value = r; undo.value = null; why.value = ""; toast(`صُحّح بقيد عكسي — ${r.journal}`); state.rev++; }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { cust, d, err, busy, amount, date, remark, undo, why, close, save, reverse, money, maxDate: todayISO(), moneyValue };
  },
  components: { Icon },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="op-title"><form class="sheet form2 aligned-form dialog-surface" @submit.prevent="save">
    <div class="sh-head"><span class="pay-icon"><Icon name="wallet" :size="19"/></span><div><h2 id="op-title">دين سابق</h2><span class="muted">{{ opts.title }}</span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
      <div v-if="err" class="alert error">{{ err }}</div>
      <div class="field f2-amt"><label for="op-a">المبلغ</label><div class="pay-amount pay-amount-new"><input data-amount inputmode="text" id="op-a" class="input num" v-model="amount" placeholder="0" required><span class="pay-currency" aria-hidden="true">دج</span></div></div>
      <div class="field"><label for="op-d">بتاريخ</label><input id="op-d" class="input" type="date" v-model="date" :max="maxDate"></div>
      <div class="field"><label for="op-r">ملاحظة</label><input id="op-r" class="input" v-model="remark" maxlength="120" :placeholder="cust ? 'مثلًا: فواتير 2025' : 'مثلًا: بضاعة 2025'"></div>
          <div class="field pay-account"><span class="label" id="op-summary">ملخّص الحساب</span>
          <dl class="pay-summary" aria-labelledby="op-summary">
            <div><dt>{{ cust ? 'دين سابق عليه' : 'دين سابق علينا' }}</dt><dd>{{ money(d ? d.total : 0) }}</dd></div>
            <div class="pay-result"><dt>بعد التسجيل</dt><dd>{{ money(moneyValue(amount) > 0 ? (d ? d.total : 0) + moneyValue(amount) : null) }}</dd></div>
          </dl>
        </div>
    <template v-if="d && d.entries.length"><div class="f2-sec">المسجّل سابقًا</div>
        <table class="f2-tbl"><thead><tr><th>التاريخ</th><th>البيان</th><th class="n">المبلغ</th><th></th></tr></thead><tbody>
          <tr v-for="e in d.entries" :key="e.name"><td class="num">{{ e.posting_date }}</td><td>{{ e.user_remark }}</td><td class="n num">{{ money(e.amount) }}</td>
            <td class="n"><span v-if="e.reversal_of" class="m">تصحيح</span><span v-else-if="e.reversed" class="m">صُحّح</span><button v-else type="button" class="cl-btn sm" @click="undo = e.name">تصحيح</button></td></tr></tbody></table>
        <div v-if="undo" class="field"><label for="op-w">سبب التصحيح</label><input id="op-w" class="input" v-model="why">
          <div class="btn-row" style="margin-top:6px"><button type="button" class="cl-btn danger" :disabled="busy" @click="reverse">تسجيل القيد العكسي</button><button type="button" class="cl-btn" @click="undo = null">إلغاء</button></div></div></template>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !(moneyValue(amount) > 0)">تسجيل الدين السابق</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
  </form></div>`,
};
const PartialSheet = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const d = ref(null), err = ref(null), busy = ref(false);
    onMounted(async () => { try { d.value = await call("partial_info", { name: props.opts.order }); d.value.lines.forEach((l) => (l.now = 0)); } catch (e) { err.value = e.message; } });
    const q = (l) => Math.max(0, parseAmount(l.now) || 0);
    const amount = computed(() => (d.value?.lines || []).reduce((a, l) => a + Math.min(l.left, q(l)) * l.rate, 0));
    const frac = computed(() => (d.value?.lines || []).some((l) => l.whole && !Number.isInteger(q(l))));
    const bad = computed(() => frac.value || (d.value?.lines || []).some((l) => q(l) > l.left + 1e-9));
    const done = (l) => l.left <= 1e-9;
    const close = () => (state.sheet = null);
    const save = async () => { busy.value = true; err.value = null;
      try { const qtys = Object.fromEntries(d.value.lines.filter((l) => q(l) > 0).map((l) => [l.row, q(l)]));
        const r = await call("partial_deliver", { name: props.opts.order, qtys: JSON.stringify(qtys) }, true);
        toast(`سُلّم الجزء — فاتورة ${r.invoice}` + (r.outstanding > 0.005 ? ` · الباقي عليه ${money(r.outstanding)}` : " · مدفوعة") + (r.complete ? " · اكتمل الطلب" : ""));
        state.rev++; close(); }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { d, err, busy, amount, frac, bad, done, close, save, money, num, parseAmount };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="part-title"><form class="sheet form2 aligned-form dialog-surface" @submit.prevent="save"><div class="sh-head"><span class="pay-icon"><Icon name="orders" :size="19"/></span><div><h2 id="part-title">تسليم جزء</h2><span class="muted">{{ opts.title }}<template v-if="d"> · {{ d.customer_name }}</template></span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
    <div v-if="err" class="alert error">{{ err }}</div>
    <template v-if="d">
      <table class="f2-tbl"><thead><tr><th>البند</th><th class="n">الكمية</th><th class="n">سُلّم</th><th class="n">الباقي</th><th class="n">يُسلَّم الآن</th><th class="n">المبلغ</th></tr></thead><tbody>
        <tr v-for="l in d.lines" :key="l.row"><td>{{ l.item_name }}</td><td class="n">{{ num(l.qty) }}</td><td class="n">{{ num(l.delivered) }}</td><td class="n">{{ num(l.left) }}</td>
          <td class="n"><span v-if="done(l)" class="m">اكتمل</span><input v-else class="input rt-qty" inputmode="decimal" v-model="l.now" :aria-label="'كمية تسليم ' + l.item_name"></td>
          <td class="n">{{ money(Math.min(l.left, Math.max(0, parseAmount(l.now) || 0)) * l.rate) }}</td></tr></tbody></table>
      <div class="field pay-account"><span class="label" id="part-summary">ملخّص التسليم</span><dl class="pay-summary" aria-labelledby="part-summary">
        <div><dt>فاتورة هذا التسليم (قبل الضريبة)</dt><dd>{{ money(amount) }}</dd></div>
      </dl></div>
      <p v-if="frac" class="err" role="alert">هذه الوحدة لا تقبل الكسور: اكتب عددًا صحيحًا.</p>
    </template>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !d || !(amount > 0) || bad">تسليم وإصدار الفاتورة</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
  </form></div>`,
};
const CancelSheet = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const d = ref(null), err = ref(null), busy = ref(false), keep = ref(null), mode = ref(""), reason = ref("");
    onMounted(async () => { try { d.value = await call("cancel_info", { name: props.opts.order }); } catch (e) { err.value = e.message; } });
    const close = () => (state.sheet = null);
    const confirmReady = computed(() => d.value && (d.value.paid <= 0.005 || keep.value === true || (keep.value === false && validMode(mode.value))));
    const save = async () => { if (busy.value || !confirmReady.value || d.value.delivered || d.value.billed) return; busy.value = true; err.value = null;
      try { const r = await call("cancel_order", { name: props.opts.order, refund_mode: keep.value === false ? mode.value : null, reason: reason.value }, true);
        toast(r.refund ? "أُلغي الطلب ورُدّ المبلغ" : r.credit > 0 ? `أُلغي الطلب — بقي ${money(r.credit)} رصيدًا للعميل` : "أُلغي الطلب"); state.rev++; close(); }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { d, err, busy, keep, mode, reason, confirmReady, close, save, money, state };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="order-cancel-title"><form class="sheet form2 aligned-form dialog-surface" @submit.prevent="save"><div class="sh-head"><span class="pay-icon"><Icon name="alert" :size="19"/></span><div><h2 id="order-cancel-title">إلغاء الطلب</h2><span class="muted">{{ opts.title }}<template v-if="d"> · {{ d.customer_name }}</template></span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
    <div v-if="err" class="alert error">{{ err }}</div>
    <template v-if="d && !d.delivered && !d.billed">
      <div class="field pay-account"><span class="label" id="order-cancel-summary">ملخّص الإلغاء</span><dl class="pay-summary" aria-labelledby="order-cancel-summary">
        <div><dt>مبلغ الطلب</dt><dd>{{ money(d.total) }}</dd></div><div><dt>دفع العميل</dt><dd>{{ money(d.paid) }}</dd></div><div><dt>بعد الإلغاء</dt><dd>لا دين</dd></div>
      </dl></div>
      <template v-if="d.paid > 0.005"><b class="rt-q">ماذا تفعل بالـ {{ money(d.paid) }} التي دفعها؟</b>
        <label class="rt-opt" :class="{on: keep}"><input type="radio" :value="true" v-model="keep"><span><b>تبقى رصيدًا له عندنا</b><small>تُخصم تلقائيًا من فاتورته القادمة.</small></span></label>
        <label class="rt-opt" :class="{on: keep === false}"><input type="radio" :value="false" v-model="keep"><span><b>رددتها له</b><small>تخرج من الصندوق الآن.</small>
        </span></label>
        <div v-if="keep === false" class="field"><span class="label">طريقة الردّ</span>
          <div class="pay-methods" role="group" aria-label="طريقة الردّ"><button v-for="m in state.boot.modes" :key="m.value" type="button" :aria-pressed="mode === m.value" @click="mode = m.value">{{ m.label }}</button></div>
        </div></template>
      <div class="field"><label for="cx-r">السبب</label><input id="cx-r" class="input" v-model="reason" placeholder="مثلًا: ألغى العميل"></div></template>
    <p v-else-if="d" class="alert warn">سُلِّم أو فُوتر هذا الطلب: استعمل «إرجاع / فاتورة دائنة» بدل الإلغاء.</p>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn danger" :disabled="busy || !confirmReady || d.delivered || d.billed">إلغاء الطلب</button><button type="button" class="cl-btn" @click="close">تراجع</button></div>
  </form></div>`,
};
const ReturnSheet = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const d = ref(null), err = ref(null), busy = ref(false), keep = ref(null), mode = ref(""), reason = ref("");
    onMounted(async () => { try { d.value = await call("return_info", { name: props.opts.order }); d.value.lines.forEach((l) => (l.back = l.left)); } catch (e) { err.value = e.message; } });
    const amount = computed(() => (d.value?.lines || []).reduce((a, l) => a + Math.min(l.left, Math.max(0, parseAmount(l.back))) * l.rate, 0));
    const after = computed(() => (d.value ? d.value.outstanding - amount.value : 0));
    const frac = computed(() => (d.value?.lines || []).some((l) => l.whole && !Number.isInteger(parseAmount(l.back) || 0)));
    const bad = computed(() => frac.value || (d.value?.lines || []).some((l) => parseAmount(l.back) > l.left + 1e-9 || parseAmount(l.back) < 0));
    const close = () => (state.sheet = null);
    const confirmReady = computed(() => d.value && amount.value > 0 && !bad.value && (after.value >= -0.005 || keep.value === true || (keep.value === false && validMode(mode.value))));
    const save = async () => { if (busy.value || !confirmReady.value) return; busy.value = true; err.value = null;
      try { const qtys = Object.fromEntries(d.value.lines.filter((l) => parseAmount(l.back) > 0).map((l) => [l.row, parseAmount(l.back)]));
        const r = await call("create_return", { name: props.opts.order, qtys: JSON.stringify(qtys), refund_mode: after.value < -0.005 && keep.value === false ? mode.value : null, reason: reason.value }, true);
        toast(`سُجّل الإرجاع ${money(r.amount)}` + (r.refund ? " ورُدّ المبلغ" : r.credit > 0 ? ` — له ${money(r.credit)} رصيدًا` : "")); state.rev++; close(); }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { d, err, busy, keep, mode, reason, amount, after, confirmReady, frac, close, save, money, num, state, parseAmount };
  },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="return-title"><form class="sheet form2 aligned-form dialog-surface" @submit.prevent="save"><div class="sh-head"><span class="pay-icon"><Icon name="back" :size="19"/></span><div><h2 id="return-title">إرجاع</h2><span class="muted">{{ opts.title }}<template v-if="d"> · {{ d.customer_name }} · فاتورة {{ d.invoice }}</template></span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
    <div v-if="err" class="alert error">{{ err }}</div>
    <template v-if="d">
      <table class="f2-tbl"><thead><tr><th>البند</th><th class="n">في الفاتورة</th><th class="n">يُرجَع</th><th class="n">المبلغ</th></tr></thead><tbody>
        <tr v-for="l in d.lines" :key="l.row"><td>{{ l.item_name }}</td><td class="n">{{ num(l.left) }}<small v-if="l.left < l.qty" class="m"> من {{ num(l.qty) }}</small></td>
          <td class="n"><input class="input rt-qty" inputmode="decimal" v-model="l.back" :aria-label="'كمية إرجاع ' + l.item_name"></td><td class="n">{{ money(Math.min(l.left, Math.max(0, parseAmount(l.back))) * l.rate) }}</td></tr></tbody></table>
      <div class="field pay-account"><span class="label" id="return-summary">ملخّص الإرجاع</span><dl class="pay-summary" aria-labelledby="return-summary">
        <div><dt>كان عليه (هذه الفاتورة)</dt><dd>{{ money(d.outstanding) }}</dd></div><div><dt>يُنقص الإرجاع</dt><dd>{{ money(amount) }}</dd></div>
        <div><dt>{{ after < 0 ? 'صار له' : 'يبقى عليه' }}</dt><dd :class="{ok: after < 0}">{{ money(Math.abs(after)) }}</dd></div>
      </dl></div>
      <template v-if="after < -0.005"><b class="rt-q">الـ {{ money(-after) }} الزائدة له:</b>
        <label class="rt-opt" :class="{on: keep}"><input type="radio" :value="true" v-model="keep"><span><b>تبقى رصيدًا له عندنا</b><small>تُخصم من طلبه القادم.</small></span></label>
        <label class="rt-opt" :class="{on: keep === false}"><input type="radio" :value="false" v-model="keep"><span><b>رددتها له</b>
        </span></label>
        <div v-if="keep === false" class="field"><span class="label">طريقة الردّ</span>
          <div class="pay-methods" role="group" aria-label="طريقة الردّ"><button v-for="m in state.boot.modes" :key="m.value" type="button" :aria-pressed="mode === m.value" @click="mode = m.value">{{ m.label }}</button></div>
        </div></template>
      <div class="field"><label for="rt-r">السبب</label><input id="rt-r" class="input" v-model="reason" placeholder="مثلًا: خطأ في الطباعة"></div></template>
    <p v-if="frac" class="err" role="alert">هذه الوحدة لا تقبل الكسور: اكتب عددًا صحيحًا.</p>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !confirmReady">تسجيل الإرجاع</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
  </form></div>`,
};
// The amount for a supplier must be positive and cannot exceed the invoice balance.
const SupplierPaySheet = {
  props: ["opts"],
  setup(props) {
    const o = props.opts, left = +(+o.outstanding).toFixed(2), amount = ref(""), busy = ref(false), err = ref(null);
    const modes = state.boot.modes || [], mode = ref("");
    // never change the typed amount silently: zero, negative or more than owed is refused with a reason
    const typed = computed(() => readAmount(amount.value));
    const problem = computed(() => (String(amount.value).trim() === "" ? "اكتب المبلغ" : !(typed.value >= 0.005) ? "المبلغ يجب أن يكون أكبر من صفر"
      : cents(typed.value) > left ? `المبلغ أكبر من الباقي للمورد (${money(left)})` : null));
    const out = computed(() => (problem.value ? 0 : cents(typed.value)));
    const close = () => { if (!busy.value) state.sheet = null; };
    const save = async () => { if (busy.value || problem.value || !validMode(mode.value)) return; busy.value = true; err.value = null;
      const paid = out.value;
      try { await call("pay_supplier", { invoice: o.invoice, mode_of_payment: mode.value, amount: paid, expected_outstanding: left }, true);
        toast(left - paid > 0.005 ? `سُجّل الدفع — يبقى للمورد ${money(left - paid)}` : "سُجّل الدفع — خالص");
        state.rev++;
        if (state.sheet === o) state.sheet = null; }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { o, left, amount, modes, mode, out, problem, busy, err, close, save, money };
  },
  components: { Icon },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="spay-title"><form class="sheet form2 aligned-form dialog-surface sp-pay-sheet" @submit.prevent="save">
    <div class="sh-head"><span class="pay-icon"><Icon name="wallet" :size="19"/></span><div><h2 id="spay-title">دفع للمورد</h2><span class="muted">{{ o.supplier_name }}<template v-if="o.ref"> · {{ o.ref }}</template></span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" :disabled="busy" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
      <div v-if="err" class="alert error" role="alert">{{ err }}</div>
      <div class="field f2-amt"><label for="sp-a">المبلغ</label><div class="pay-amount pay-amount-new"><input data-amount inputmode="text" id="sp-a" class="input num" v-model="amount" placeholder="0" :disabled="busy" :aria-invalid="!!problem" :aria-describedby="problem ? 'sp-problem' : null"><span class="pay-currency" aria-hidden="true">دج</span></div><span v-if="problem" id="sp-problem" class="error-text">{{ problem }}</span></div>
      <div class="field"><span class="label" id="sp-mode">طريقة الدفع</span>
        <div v-if="modes.length" class="pay-methods" role="group" aria-labelledby="sp-mode">
          <button v-for="m in modes" :key="m.value" type="button" :aria-pressed="mode === m.value" :disabled="busy" @click="mode = m.value">{{ m.label }}</button>
        </div>
        <p v-else class="muted">لا توجد طرق دفع مفعّلة</p>
      </div>
      <div class="field pay-account"><span class="label" id="sp-pay-summary">ملخّص الحساب</span>
        <dl class="pay-summary" aria-labelledby="sp-pay-summary">
          <div><dt>عليك له</dt><dd>{{ money(left) }}</dd></div>
          <div class="pay-result"><dt>يبقى بعد الدفع</dt><dd aria-live="polite">{{ money(Math.max(0, left - out)) }}</dd></div>
        </dl>
      </div>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !!problem || !mode">تسجيل الدفع</button><button type="button" class="cl-btn" :disabled="busy" @click="close">إلغاء</button></div>
  </form></div>`,
};
// an amount typed by hand: spaces and thousands separators are ignored; a comma followed by 1–2 digits at the end is the decimal mark (100,50)
function parseAmount(v) {
  let t = String(v ?? "").trim().replace(/\s/g, "");
  if (/^-?\d+(,\d{3})*,\d{1,2}$/.test(t) || /^-?\d+,\d{1,2}$/.test(t)) { const k = t.lastIndexOf(","); t = t.slice(0, k).replace(/,/g, "") + "." + t.slice(k + 1); }
  else t = t.replace(/,/g, "");
  const n = +t; return Number.isFinite(n) ? n : 0;
}
// one rule for every way a card enters a column (drag, card menu, the order window, «move all»)
// (no column marked for materials: the delivery column deducts them, as before)
function afterColumnEnter(c, col, canCost, cols) {
  if (!col) return;
  const stock = (cols || []).some((x) => x.materials) ? !!col.materials : !!col.deliver;
  if (col.supplier) { call("mark_outsourced", { order: c.name }, true).catch(() => {}); if (canCost) showSheet({ type: "outsource", order: c.name, title: c.title, column: col.name }); }
  else if (stock) offerMaterials(c.name);
  if (col.deliver) offerPayment(c);
}
async function offerMaterials(order, sub = false) {
  try {
    const m = await call("order_materials", { order });
    if (!m.rows.length || ["issued", "exempt"].includes(m.status)) return;
    const sheet = { type: "materials", sub, order, title: m.title, status: m.status, required: m.required, canReopen: m.can_reopen, rows: m.rows.map((r) => ({ ...r, qty: r.need })) };
    if (sub) state.subsheet = sheet;
    else showSheet(sheet);
  } catch (e) { if (sub) toast(e.message, "error"); }
}
// printed at a supplier: optional, what it cost, so the order's profit is real
const OutsourceSheet = {
  props: ["opts"],
  setup(props) {
    const amount = ref(""), supplier = ref(""), note = ref(""), list = ref([]), busy = ref(false), err = ref(null);
    onMounted(async () => { try { list.value = await call("supplier_names"); } catch { /* optional */ } });
    const close = () => (state.sheet = null);
    const save = async () => { if (busy.value || !(moneyValue(amount.value) >= 0.005)) return;
      busy.value = true; err.value = null;
      try { await call("outsource_cost", { order: props.opts.order, amount: cents(moneyValue(amount.value)), supplier: supplier.value, note: note.value }, true); toast("سُجّلت تكلفة المورد على الطلب"); state.rev++; close(); }
      catch (e) { err.value = e.message; } finally { busy.value = false; } };
    return { moneyValue, amount, supplier, note, list, busy, err, close, save, opts: props.opts };
  },
  components: { Icon },
  template: `
  <div class="overlay" @click.self="close" role="dialog" aria-modal="true" aria-labelledby="outsource-title"><form class="sheet form2 aligned-form dialog-surface" @submit.prevent="save">
    <div class="sh-head"><span class="pay-icon"><Icon name="factory" :size="19"/></span><div><h2 id="outsource-title">عند مورد</h2><span class="muted">{{ opts.title }} · {{ opts.column }}</span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="close"><Icon name="x" :size="18"/></button></div>
    <div class="f2-body solo"><div class="f2-main">
      <div v-if="err" class="alert error">{{ err }}</div>
      <div class="field"><label for="os-s">المورد</label><select id="os-s" class="input" v-model="supplier"><option value="">—</option><option v-for="x in list" :key="x.name" :value="x.name">{{ x.supplier_name }}</option></select></div>
      <div class="field f2-amt"><label for="os-a">التكلفة المقدّرة</label><div class="pay-amount pay-amount-new"><input data-amount inputmode="text" id="os-a" class="input num" v-model="amount" placeholder="0"><span class="pay-currency" aria-hidden="true">دج</span></div></div>
      <div class="field"><label for="os-n">ملاحظة</label><input id="os-n" class="input" v-model="note" placeholder="مثلًا: طباعة أوفست 1000 نسخة"></div>
    </div></div>
    <div class="sh-foot btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !(moneyValue(amount) >= 0.005)">تسجيل التكلفة</button><button type="button" class="cl-btn" @click="close">إلغاء</button></div>
  </form></div>`,
};
const MaterialsSheet = {
  props: ["opts"], components: { Icon },
  setup(props) {
    const busy = ref(false), err = ref(null), rows = ref(props.opts.rows), dialog = ref(null);
    const opener = document.activeElement;
    const close = () => { if (props.opts.sub) state.subsheet = null; else state.sheet = null; nextTick(() => opener?.isConnected && opener.focus()); };
    onMounted(() => dialog.value?.focus());
    const totals = computed(() => {
      const byCode = new Map();
      for (const r of rows.value) {
        const v = byCode.get(r.item_code) || { need: 0, available: Infinity, open: Infinity };
        v.need += r.need;
        v.available = Math.min(v.available, r.on_hand);
        if (r.open_area != null) v.open = Math.min(v.open, Math.ceil(r.open_area * 1000 - 1e-8) / 1000);
        byCode.set(r.item_code, v);
      }
      return byCode;
    });
    const left = (r) => {
      const v = totals.value.get(r.item_code);
      return +(v.available - v.need).toFixed(6);
    };
    const problem = (r) => {
      if (r.plan_invalid || !r.item_code || !(r.need > 0)) return "راجع المادة والكمية في البند";
      const v = totals.value.get(r.item_code);
      if (v.need > v.available + 1e-8) return "ينقص " + num(-left(r)) + " " + uom(r.uom);
      if (v.need > v.open + 1e-8) return "اللفّة المفتوحة لا تكفي";
      return "";
    };
    const ready = computed(() => rows.value.length && !rows.value.some(problem));
    const showCost = rows.value.some(r => "unit_cost" in r);
    const totalCost = computed(() => rows.value.every(r => r.unit_cost != null && !r.plan_invalid)
      ? rows.value.reduce((sum,r) => sum + r.need * r.unit_cost, 0) : null);
    const resolution = ref(""), reason = ref("");
    const canResolve = !props.opts.required || state.boot.role === "manager";
    async function resolve() {
      if (busy.value || !reason.value.trim()) return;
      busy.value = true; err.value = null;
      try {
        const reopen = resolution.value === "reopen";
        await call(reopen ? "reopen_materials" : "skip_materials", { order: props.opts.order, reason: reason.value.trim() }, true);
        toast(reopen ? "أُعيد فتح صرف المواد" : "سُجّل سبب الإعفاء من الصرف");
        state.rev++; close();
      } catch (e) { err.value = e.message; } finally { busy.value = false; }
    }
    const submit = async () => {
      if (busy.value || resolution.value || props.opts.status === "review" || !ready.value) return;
      busy.value = true; err.value = null;
      try { await call("issue_order_materials", { order: props.opts.order, rows: JSON.stringify(rows.value) }, true); toast("خُصمت المواد من المخزون"); state.rev++; close(); }
      catch (e) { err.value = e.message; } finally { busy.value = false; }
    };
    return { rows, busy, err, close, problem, submit, uom, showCost, totalCost, money, left, num, ready, resolution, reason, canResolve, resolve, dialog, keepDialogFocus, opts: props.opts };
  },
  template: `
  <div ref="dialog" tabindex="-1" class="overlay" @keydown.tab="keepDialogFocus" @keydown.esc.stop="!busy && close()" @click.self="!busy && close()" role="dialog" aria-modal="true" aria-labelledby="materials-title"><form class="sheet form2 aligned-form dialog-surface mt-sheet" @submit.prevent="submit"><div class="sh-head"><span class="pay-icon"><Icon name="box" :size="19"/></span><div><h2 id="materials-title">صرف مواد الطلب</h2><span v-if="opts.title" class="muted">{{ opts.title }}</span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" :disabled="busy" @click="close"><Icon name="x" :size="18"/></button></div>
    <div v-if="err" class="alert error">{{ err }}</div>
    <p v-if="opts.status==='review'" class="alert">حركات المخزون تحتاج مراجعة. يمكن إعادة فتح الصرف إذا لم تُسجّل أي حركة للطلب.</p>
    <div class="issue-body">
      <table class="issue-items">
        <thead><tr><th>المادة والبند</th><th>المتاح</th><th>المطلوب</th><th>بعد صرف الطلب</th><th v-if="showCost">التكلفة التقديرية</th></tr></thead>
        <tbody><tr v-for="r in rows" :key="r.plan_ref || r.issue_ref">
          <td><bdi>{{ r.item_name }}</bdi><small>{{ r.line || 'وصفة الخدمة' }}<template v-if="r.roll_id"> · لفّة <bdi>{{ r.roll_id }}</bdi></template><template v-if="r.draw_length"> · سحب {{ num(r.draw_length) }} م</template></small></td>
          <td>{{ num(r.on_hand) }} {{ uom(r.uom) }}</td>
          <td><strong>{{ num(r.need) }} {{ uom(r.uom) }}</strong></td>
          <td><span v-if="problem(r)" class="bd-late">{{ problem(r) }}</span><template v-else>{{ num(left(r)) }} {{ uom(r.uom) }}</template></td>
          <td v-if="showCost">{{ money(r.unit_cost == null || r.plan_invalid ? null : r.unit_cost * r.need) }}</td>
        </tr></tbody>
      </table>
      <p v-if="showCost" class="issue-total">{{ totalCost == null ? 'التكلفة غير مكتملة' : 'إجمالي تكلفة المواد التقديرية · ' + money(totalCost) }}</p>
      <p v-if="!ready" role="alert" class="bd-late">تعذّر الصرف. راجع البنود الموضّحة أعلاه.</p>
      <details v-if="canResolve && (opts.status!=='review' || opts.canReopen)" class="issue-options" @toggle="!$event.target.open && (resolution = '')">
        <summary>خيارات إضافية</summary>
        <button v-if="opts.canReopen" type="button" class="cl-link" :disabled="busy" @click="resolution='reopen'">إعادة فتح الصرف</button>
        <button type="button" class="cl-link" :disabled="busy" @click="resolution='exempt'">إعفاء من الصرف</button>
        <label v-if="resolution" class="field"><span>سبب {{ resolution==='reopen' ? 'إعادة فتح الصرف' : 'الإعفاء من الصرف' }}</span><input v-model="reason" maxlength="400" class="input"></label>
      </details>
    </div>
    <div class="sh-foot btn-row">
      <button v-if="resolution" type="button" class="cl-btn primary" :disabled="busy || !reason.trim()" @click="resolve">{{ resolution==='reopen' ? 'تأكيد إعادة الفتح' : 'تأكيد الإعفاء' }}</button>
      <button v-else-if="opts.status!=='review'" type="submit" class="cl-btn primary" :disabled="busy || !ready">تأكيد الصرف من المخزون</button>
      <button type="button" class="cl-btn" :disabled="busy" @click="close">لاحقًا</button>
    </div>
  </form></div>`,
};
const RecipesCard = {
  setup() {
    const d = ref(null), code = ref(""), rows = ref([]), busy = ref(false), err = ref(null);
    const load = async () => { try { d.value = await call("recipes"); const want = state.query.get("recipe");
        if (want && d.value.services.some((x) => x.item_code === want)) { code.value = want; nextTick(() => document.querySelector(".rc-card, .recipes")?.scrollIntoView({ block: "start" })); } } catch (e) { err.value = e.message; } };
    const service = computed(() => d.value?.services.find((s) => s.item_code === code.value));
    watch(code, () => { rows.value = (service.value?.recipe || []).map((r) => ({ ...r })); });
    const add = () => rows.value.push({ item_code: "", qty: "" });
    const save = async () => {
      busy.value = true; err.value = null;
      try { const out = await call("save_recipe", { item_code: code.value, rows: JSON.stringify(rows.value) }, true); service.value.recipe = out; rows.value = out.map((r) => ({ ...r })); toast("حُفظت الوصفة"); }
      catch (e) { err.value = e.message; } finally { busy.value = false; }
    };
    load();
    return { d, code, rows, busy, err, service, add, save, uom };
  },
  template: `
  <section v-if="d" class="mn-card rc-card"><div class="mn-card-h"><b>وصفات الخدمات</b><span class="muted">ما تستهلكه الوحدة الواحدة، لتُقترح الكميات عند التسليم</span></div>
    <div style="display:flex;flex-direction:column;gap:8px;padding:12px 16px">
      <div v-if="err" class="alert error">{{ err }}</div>
      <p v-if="!d.services.length" class="muted" style="margin:0">أضف خدمة أولًا من الخدمات والأسعار.</p>
      <template v-else><select class="input" v-model="code" aria-label="الخدمة"><option value="" disabled>اختر خدمة</option><option v-for="s in d.services" :key="s.item_code" :value="s.item_code">{{ s.item_name }}{{ s.recipe.length ? ' ✓' : '' }}</option></select>
        <template v-if="service"><span class="muted">لكل 1 {{ uom(service.stock_uom) }} من «{{ service.item_name }}»:</span>
          <div v-for="(r, i) in rows" :key="i" class="row" style="gap:6px"><select class="input" v-model="r.item_code" aria-label="المادة"><option value="" disabled>اختر مادة</option><option v-for="m in d.materials" :key="m.item_code" :value="m.item_code">{{ m.item_name }} ({{ uom(m.stock_uom) }})</option></select>
            <input class="input num" style="max-width:110px" inputmode="decimal" v-model="r.qty" aria-label="الكمية" placeholder="الكمية"><button type="button" class="cl-btn sm" :aria-label="'حذف ' + (i + 1)" @click="rows.splice(i, 1)">×</button></div>
          <div class="row" style="gap:8px"><button type="button" class="cl-btn sm" :disabled="!d.materials.length" @click="add">+ مادة</button><button type="button" class="cl-btn primary sm" :disabled="busy" @click="save">حفظ الوصفة</button></div></template></template></div></section>`,
};
// Cost calculator: price a job before the order exists. Same cost rules as the card's cost section.
const {makeStudy} = await import(`./study.js${guideVersion}`);
const {makeQuoteChat,QuoteMontage} = await import(`./quote_chat.js${guideVersion}`);
function quoteLinesFor(r){
  const lines=[];
  for(const [index,row] of (r.items || [r]).entries()){
    if(row.studioPlan){
      const plan=row.studioPlan,unit=state.boot.units.find(u=>u.calc==="area"&&u.scale!=="cm")||state.boot.units.find(u=>u.calc==="area");
      if(!unit)return toast("أضف وحدة مساحة لبيع الرولو","error");
      const scale=unit.scale==="cm"?10:1000;
      lines.push({...newLine(),unit:unit.name,text:"طباعة ملصقات · "+plan.item_name,
        qty:plan.qty,width:plan.width_mm/scale,height:plan.height_mm/scale,material:plan.input.item_code,
        montage:plan,matOpen:true,rate:Math.ceil(row.total*100/((plan.width_mm/scale)*(plan.height_mm/scale)*plan.qty)-1e-8)/100,auto:false});
      continue;
    }
    const lump=!row.unit || Math.round(row.unit*100)*row.qty!==Math.round(row.total*100);
    const unit=state.boot.units.find(u=>u.calc==="count"&&u.name===(lump?"خدمة":"قطعة")) || state.boot.units.find(u=>u.calc==="count"&&u.name!=="ساعة");
    if(!unit)return toast("أضف وحدة بيع بالقطعة من الإعدادات","error");
    lines.push({...newLine(),unit:unit.name,text:(lump?row.qty+" قطعة · ":"")+row.title,
      qty:lump?1:row.qty,rate:lump?row.total:row.unit});
    if(row.approvedMachine && row.chosen){
      const {approvedMachine,approvedArt,...snapshot}=row;
      snapshot.options=row.options.filter(o=>o.token===row.chosen);
      const line=lines.at(-1);
      Object.defineProperty(line,"proof",{enumerable:false,configurable:true,writable:true,value:{
        version:1,index,machine:approvedMachine,image:approvedArt||null,row:snapshot,originalQty:line.qty,originalText:line.text
      }});
    }
  }
  return lines;
}
const QuoteChat = makeQuoteChat((...args)=>call(...args), r=>{
  if(r.blocked || state.sheet || !state.boot.can.order)return;
  const lines=quoteLinesFor(r);
  if(lines?.length)state.sheet={type:"order",offerMode:true,fill:{montage:lines[0],quoteLines:lines}};
},()=>go("/calc"),()=>!!state.boot.can.order,openMontage);
const InkHistory={
  data:()=>({quality:"14",area:"",ml:"",batch:"",result:null,busy:false,error:""}),
  methods:{
    async load(action,id){
      if(this.busy)return;
      if(action==="remove"&&!await ask("حذف هذه القراءة من المعايرة؟"))return;
      this.error="";this.busy=true;
      try{
        this.result=await call("ink_profile",action==="save"?{quality:this.quality,area:this.area,ml:this.ml,ref:this.batch}:id?{remove:id}:{},true);
        if(action==="save")this.area=this.ml=this.batch="";
      }catch(e){this.error=e.message;}finally{this.busy=false;}
    }
  },
  template:`<details class="ns-advice" @toggle.self="$event.target.open&&load()"><summary>معايرة حبر ملصقات الرولو</summary>
    <p>سجّل كامل السحب واستهلاك الألوان مجتمعة من تقرير الطابعة. بعد 3 قراءات للجودة نفسها تستخدم الدردشة مجموع الحبر ÷ مجموع المساحة لآخر 10 طبعات. لا يُخصم المخزون.</p>
    <div class="btn-row"><select aria-label="الجودة" class="input" v-model="quality"><option value="14">عادية</option><option value="10">عالية</option><option value="20">اقتصادية</option></select>
    <label>مرجع الطبعة<input class="input" v-model.trim="batch"></label><label>السحب م²<input class="input" type="number" step="any" v-model="area"></label>
    <label>الحبر مل<input class="input" type="number" step="any" v-model="ml"></label>
    <button type="button" class="cl-btn" :disabled="busy||!batch||!(area>0&&ml>0)" @click="load('save')">سجّل القراءة</button></div>
    <p v-if="error" role="alert">{{error}}</p>
    <template v-if="result"><b>{{result.rates[quality]??'6.6 تقديري'}} مل/م² · يطبق عند الحساب القادم</b>
    <div v-for="r in result.rows.filter(x=>x.quality===quality)" :key="r.id">{{r.ref}} · {{r.area}} م² · {{r.ml}} مل <button type="button" class="cl-btn" :disabled="busy" @click="load('remove',r.id)">حذف</button></div></template>
  </details>`
};
const CalcPage = {
  emits: ["back"],
  components: { InkHistory, PricingCoach, RollStudy: makeStudy(call), Icon, get ListPicker() { return ListPicker; } },
  setup() {
    const showStudy = ref(false);
    let linkedEstimate=null, linkedSnapshot="";
    async function useEstimate(payload){
      const row=payload?.refreshEstimate||payload;
      if(payload?.refreshEstimate){
        if(row!==linkedEstimate)return;
        if(JSON.stringify(c.value)!==linkedSnapshot){
          toast("تغيّرت مسودة الحاسبة يدويًا. حدّثت الدردشة فقط. انقل التقدير من جديد لاستبدال المسودة.");
          return;
        }
      }
      if(!row?.costBasis||!row.qty)return;
      if(!payload?.refreshEstimate&&(c.value.lines.length||c.value.title||c.value.item_code)&&!await ask("استبدال مسودة الحاسبة الحالية؟ يبقى أي حساب محفوظ كما هو."))return;
      const part=row.options?.find(o=>o.token===row.chosen), lines=[];
      const add=(description,rate,mat=false)=>{
        const category={"الأجور":"Main d'œuvre","الطباعة":"Machine","القص":"Machine"}[description]||"Autre";
        if(rate>0)lines.push({description,qty:1,rate,cost_type:(!mat&&types.value.find(t=>t.value===category)?.value)||types.value.find(t=>Boolean(t.material)===mat)?.value||(mat?"Matière":"Autre"),source:"manual"});
      };
      if(part?.parts){
        const p=part.parts;
        add(part.name+" · "+Number(part.area).toFixed(3)+" م²",cents(p.material),true);
        for(const [key,label] of Object.entries({ink:"الحبر المقدر",labour:"الأجور",printing:"الطباعة",cutting:"القص",operating:"التشغيل",reserve:"احتياطي",extra:"إضافات"}))
          add(label,cents(key==="extra"?part.extra:p[key]));
      }
      if(!lines.length)add(row.title,row.costBasis);
      const diff=cents(row.costBasis-lines.reduce((a,l)=>a+l.rate,0));
      if(diff){const biggest=lines.reduce((a,b)=>a.rate>b.rate?a:b);biggest.rate=cents(biggest.rate+diff);}
      c.value={...blank(),title:row.title,qty:row.qty,waste_percent:0,lines,estimate_qty:row.qty};
      linkedEstimate=row;
      linkedSnapshot=JSON.stringify(c.value);
      if(payload?.refreshEstimate)return toast("تحدّثت تكلفة الحاسبة وأسعار البيع حسب المونتاج المعتمد.");
      toast("نُقل التقدير. راجع البنود أسفل المحادثة ثم احفظ الحساب.");
    }
    const draftStudy = ({d,r}) => {
      if (!state.boot.can.order || state.sheet || !r.sales || r.missing.length) return;
      const unit = state.boot.units.find(u => u.calc === "count" && u.name === (d.basis === "area" ? "خدمة" : "قطعة")) || state.boot.units.find(u => u.calc === "count" && !["ساعة","خدمة"].includes(u.name));
      if (!unit) return toast("أضف وحدة بيع بالقطعة من الإعدادات", "error");
      const lump = d.basis === "area";
      const text = (lump ? "دفعة واحدة · " + d.qty + " قطعة · " : "") + ({banner:"لافتة",poster:"ملصق جداري",stickers:"ملصقات"}[d.product] || "طباعة") + " · " + r.item_name +
        (d.laminate ? " · تغليف" : "") + (r.eyelet_count ? " · " + r.eyelet_count + " حلقة إجمالًا" : "") +
        " · " + d.width + " × " + d.height + " مم" + (d.cut ? " · طباعة وقص" : " · طباعة");
      state.sheet = {type:"order",offerMode:true,fill:{
        montage:{...newLine(),text,unit:unit.name,qty:lump ? 1 : Number(d.qty),rate:lump ? r.sales : Number(String(d.price).replace(",", "."))},
        pricing:{extra:r.total,margin:d.target ?? ""}
      }};
    };
    const { s, load } = useLoad(() => call("calc_data"));
    const num = (v) => +v || 0;
    const blank = () => ({ id: null, title: "", item_code: "", qty: 1, width: "", height: "", waste_percent: 5, lines: [],
      margins: { ...(s.data?.margins || { Individual: 40, Company: 30 }) } });
    const c = ref(blank());
    const reload = async () => {
      await load();
      if (s.data) {
        c.value.margins = { ...s.data.margins };
        const id=state.query.get("calculation");
        if(id && s.data.saved.some(v=>v.id===id))await open({id});
      }
    };
    onMounted(reload);
    const svc = computed(() => (s.data?.services || []).find((x) => x.item_code === c.value.item_code));
    const types = computed(() => s.data?.cost_types || []);
    const isMat = (t) => t==="Matière" || !!types.value.find((x) => x.value === t)?.material;
    const area = computed(() => !!(svc.value?.area && num(c.value.width) && num(c.value.height)));
    const units = computed(() => (area.value ? num(c.value.qty) * num(c.value.width) * num(c.value.height) : num(c.value.qty)));
    const unitName = computed(() => (svc.value ? uom(svc.value.stock_uom) : "قطعة"));
    const recipeLines = () => (svc.value?.recipe || []).map((r) => {
      const m = (s.data?.materials || []).find((x) => x.item_code === r.item_code) || {};
      return { cost_type: "Matière", description: m.item_name || r.item_code, item: r.item_code, per: r.qty, qty: +(r.qty * units.value).toFixed(3), rate: m.rate ?? "", stock_rate: m.rate, stock_date: m.stock_date, uom: m.stock_uom, source: "recipe" };
    });
    const pickService = () => {
      if (c.value.estimate_qty) {
        if(svc.value?.area){c.value.item_code="";toast("سعّر التقدير بالقطعة، أو ابدأ حساب مساحة جديدًا.","error");}
        return;
      }
      if (svc.value && !c.value.title) c.value.title = svc.value.item_name;
      c.value.lines = [...recipeLines().filter((l) => l.item !== calcMontage.value?.item), ...c.value.lines.filter((l) => l.source !== "recipe")];
    };
    watch(units, (u) => { for (const l of c.value.lines) if (l.source === "recipe" && l.per != null) l.qty = +(l.per * u).toFixed(3); });
    const addLine = (kind) => c.value.lines.push(kind === "mat"
      ? { cost_type: "Matière", description: "", item: "", qty: units.value || 1, rate: "", source: "stock" }
      : { cost_type: (types.value.find((t) => !t.material) || types.value[0] || {}).value || "Autre", description: "", qty: 1, rate: "", source: "manual" });
    const pickMaterial = (l) => { const m = (s.data?.materials || []).find((x) => x.item_code === l.item); if (m) { l.description = m.item_name; l.uom = m.stock_uom; l.rate = m.rate ?? ""; l.edited = false; l.manual_rate = false; l.stock_rate = m.rate; l.stock_date = m.stock_date; } };
    const calcMontage = computed(() => c.value.lines.find((l) => l.source === "montage"));
    const staleMontage = computed(() => calcMontage.value && !montageMatches(calcMontage.value.montage, c.value, 1000));
    const startMontage = (anchor) => {
      if(c.value.estimate_qty)return toast("عدّل المونتاج في الدردشة ثم انقل التكلفة لتجنّب احتساب الخامة مرتين.","error");
      openMontage({
        label: c.value.title || "حاسبة التكلفة", back: "العودة إلى الحاسبة", target: "calculator", kind: "roll",
        input: { ...calcMontage.value?.montage?.input, width_mm: montageMm(c.value.width, 1000),
          height_mm: montageMm(c.value.height, 1000), qty: num(c.value.qty) },
        accept: ({ plan, purchase }) => {
          const calc = c.value;
          calc.width = plan.input.width_mm / 1000; calc.height = plan.input.height_mm / 1000; calc.qty = plan.input.qty;
          calc.lines = calc.lines.filter((l) => l.source !== "montage" && !(l.source === "recipe" && l.item === plan.input.item_code));
          calc.lines.push({ cost_type: types.value.find((t) => t.material)?.value || "Matière", description: plan.item_name,
            item: plan.input.item_code, uom: "م²", qty: plan.consumed_m2, rate: purchase?.rate ?? null, source: "montage",
            montage: { input: plan.input }, purchase_date: purchase?.date || null });
        },
      }, anchor);
    };
    const amount = (l) => {
      if (!l.description?.trim() || incomplete(l)) return 0;
      if (l.source === "montage") return staleMontage.value ? 0 : cents(num(l.qty) * (moneyValue(l.rate) || 0));
      return num(l.qty) * (moneyValue(l.rate) || 0) * (isMat(l.cost_type) ? 1 + num(c.value.waste_percent) / 100 : 1);
    };
    const incomplete = l => (readAmount(l.rate)===0 && ["stock","recipe"].includes(l.source) && !l.edited && !l.manual_rate) || readAmount(l.rate)==null || !(readAmount(l.rate) >= 0) || !(num(l.qty) > 0) || (l.source === "montage" && staleMontage.value);
    const missing = computed(() => Number((c.value.estimate_qty && +c.value.qty!==+c.value.estimate_qty) || !(num(c.value.qty)>0) || (svc.value?.area && !(num(c.value.width)>0 && num(c.value.height)>0)) || !(+c.value.waste_percent>=0 && +c.value.waste_percent<=100)) + c.value.lines.filter(l => (l.description?.trim() || l.item || l.rate !== "") && (!l.description?.trim() || incomplete(l))).length);
    const rateLabel = l => {
      if (readAmount(l.rate)===0 && !incomplete(l)) return "صفر مدخل";
      if (!(readAmount(l.rate) > 0)) return "سعر غير محدد";
      if (l.source === "montage") return l.purchase_date ? "شراء · " + date(l.purchase_date) + (l.matched_purchase?.invoice ? " · " + l.matched_purchase.invoice : "") : "سعر محفوظ بلا تاريخ";
      if (l.stock_rate && readAmount(l.rate) === l.stock_rate) return "تقييم المخزون · قراءة " + date(l.stock_date);
      return l.source === "manual" || l.stock_rate || l.edited || l.manual_rate ? "سعر يدوي" : "سعر غير موثّق";
    };
    const matTotal = computed(() => c.value.lines.filter((l) => isMat(l.cost_type) || l.source === "montage").reduce((a, l) => a + amount(l), 0));
    const total = computed(() => c.value.lines.reduce((a, l) => a + amount(l), 0));
    const unitCost = computed(() => (units.value ? total.value / units.value : 0));
    const suggest = (k) => !missing.value && +c.value.margins[k]<=90 ? priceFor(total.value,c.value.margins[k],units.value) : null;
    const current = (k) => (svc.value ? svc.value[k === "Individual" ? "price_individual" : "price_company"] : null);
    // no cost lines = cost unknown, not zero: no margin then (it would read 100%)
    const curMargin = (k) => { const p = num(current(k)); return !missing.value && p && unitCost.value > 0 ? Math.round((p - unitCost.value) / p * 100) : null; };
    const KINDS = [["Individual", "الأفراد"], ["Company", "المؤسسات"]];

    const busy = ref(null), err = ref(null);
    const run = async (key, fn, msg) => { busy.value = key; err.value = null; try { const r = await fn(); if (msg) toast(msg); return r; } catch (e) { err.value = e.message; } finally { busy.value = null; } };
    const payload = () => {
      if(c.value.estimate_qty && +c.value.qty!==+c.value.estimate_qty)throw new Error("غيّر الكمية في المحادثة ثم انقل التقدير مجددًا.");
      if (staleMontage.value) throw new Error("أعد حساب المونتاج بعد تغيير المقاس أو الكمية.");
      const lines = c.value.lines.filter((l) => l.description).map((l) => ({ ...l, rate: readAmount(l.rate) }));
      if (lines.some((l) => l.rate !== null && !(l.rate >= 0))) throw new Error("راجع أسعار الوحدات");
      return JSON.stringify({ ...c.value, lines });
    };
    const saveMargins = () => run("margins", async () => { s.data.margins = await call("save_margins", { data: JSON.stringify(c.value.margins) }, true); }, "حُفظت الهوامش كقيمة افتراضية");
    const savePrice = (k) => run("price" + k, async () => {
      const draft=payload(), preview=await call("pricing_preview",{data:draft},true);
      const rate=preview.tiers?.[k]?.unit;
      if(!rate || rate!==suggest(k) || draft!==payload())throw new Error("راجع بيانات التكلفة قبل تحديث السعر.");
      if(!await ask("تغيير سعر القائمة لكل "+unitName.value+" إلى "+money(rate)+"؟"+(preview.materialsOnly?" الحساب يشمل الخامات فقط.":"")) || draft!==payload())throw new Error("لم يتغير السعر");
      const code=c.value.item_code, key=k === "Individual" ? "price_individual" : "price_company";
      const r = await call("set_price", { item_code: code, kind: k, rate }, true);
      for(const group of [s.data.services,state.boot.items]){const item=group?.find(v=>v.item_code===code);if(item)item[key]=r;}
    }, "حُفظ السعر للخدمة");
    // saved calculations
    const list = ref(false);
    const save = () => run("save", async () => {
      if (!c.value.title) c.value.title = svc.value?.item_name || "";
      const r = await call("save_calc", { data: payload(), id: c.value.id, revision: c.value.revision }, true);
      c.value.id = r.id; c.value.revision = r.revision; s.data.saved = [r, ...s.data.saved.filter((x) => x.id !== r.id)].slice(0, 50);
    }, "حُفظ الحساب");
    const open = (x, revision) => run("open", async () => { const r = await call("get_calc", revision ? { id: x.id, revision } : { id: x.id }); c.value = { ...blank(), ...r.data, id: revision ? null : r.id, revision: revision ? null : r.revision, margins: { ...r.data.margins } }; list.value = false; });
    const drop = async (x) => { if ((await ask(`حذف «${x.title}»؟\nيُحذف الحساب وجميع إصداراته المحفوظة، ولا يمس أي طلب.`))) run("drop", async () => { await call("delete_calc", { id: x.id, revision: x.revision }, true); s.data.saved = s.data.saved.filter((y) => y.id !== x.id); }); };
    const fresh = async () => { if(await ask("بدء حساب جديد؟ ستُفقد التعديلات غير المحفوظة.")){c.value=blank();err.value=null;list.value=false;} };
    // order / devis
    const sheet = ref(null), customers = ref([]);
    const dialog = useOperationsDialogFocus();
    const startOrder = async (kind) => {
      err.value = null;
      sheet.value = { kind, customer: "", rate: suggest("Individual"), error: null };
      if (!customers.value.length) { try { customers.value = (await call("customers2")).rows; } catch { customers.value = []; } }
    };
    const pickCustomer = () => { const x = customers.value.find((y) => y.name === sheet.value.customer); sheet.value.rate = suggest(x?.customer_type === "Company" ? "Company" : "Individual"); };
    const submitOrder = async () => {
      if (busy.value || !sheet.value) return;
      const f = sheet.value, win = f.kind === "devis" ? window.open("about:blank", "_blank") : null;
      busy.value = "order"; f.error = null;
      try {
        const so = f.order || await call("calc_order", { data: payload(), customer: f.customer || null, rate: moneyValue(f.rate) }, true);
        f.order = so;
        if (f.kind === "devis") { const q = await call("card_quote", { order: so, kind: "devis" }, true); if (win) win.location = pdfUrl("Quotation", q, "الورشة — عربي"); }
        sheet.value = null; toast(f.kind === "devis" ? "أُنشئ الطلب وعرض السعر" : "أُنشئ الطلب"); go("/orders/" + encodeURIComponent(so));
      } catch (e) { if (win) win.close(); f.error = e.message; } finally { busy.value = null; }
    };
    const sendPricing=async()=>{
      if(missing.value||!total.value)return toast("أكمل التكلفة أولًا","error");
      await save();
      if(!err.value&&c.value.id)go("/prices?calculation="+c.value.id);
    };
    return { sendPricing,useEstimate, draftStudy, showStudy, go, s, reload, c, svc, types, isMat, area, units, unitName, pickService, addLine, pickMaterial, rateLabel, incomplete, amount, missing, matTotal, total, unitCost, suggest, current, curMargin,
      KINDS, busy, err, dialog, keepDialogFocus, calcMontage, staleMontage, startMontage, date, saveMargins, savePrice, list, save, open, drop, fresh, sheet, customers, startOrder, pickCustomer, submitOrder, money, moneyValue, num, uom, state };
  },
  template: `
  <div class="page tb cb calc workspace-page operations-workspace operations-calc">
    <header class="operations-head">
      <button type="button" class="cl-btn icon ghost operations-back" aria-label="رجوع" @click="$emit('back')"><Icon name="back" :size="19"/></button>
      <h1>حاسبة التكلفة</h1>
      <div class="workspace-actions btn-row">
        <button type="button" class="cl-btn" :disabled="!s.data" :aria-expanded="list" :aria-controls="list ? 'calc-saved' : null" @click="list = !list"><Icon name="file" :size="16"/>الحسابات المحفوظة</button>
        <button v-if="c.title||c.item_code||c.lines.length||c.qty!=1||c.width||c.height" type="button" class="cl-btn" :disabled="!s.data || !!busy" @click="fresh"><Icon name="plus" :size="16"/>حساب جديد</button>
      </div>
    </header>
    <div class="operations-body">
    <div v-if="s.error" class="alert error operations-error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="reload">إعادة المحاولة</button></div>
    <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ تحميل الحاسبة…</div>
    <div v-if="err" class="alert error" role="alert">{{ err }}</div>
    <PricingCoach v-if="s.data && state.boot.role==='manager'" :draft="c" @use-calc="useEstimate" :cost="unitCost" :units="units" :margin="c.margins" :missing="missing||staleMontage" :rates="[current('Individual'),current('Company')]" :materials-only="matTotal>0&&matTotal===total"/>
    <section id="ns-roll" v-show="showStudy"><button type="button" class="cl-btn" @click="showStudy=false">إغلاق الدراسة</button>
    <RollStudy @transfer="draftStudy" :can-offer="!!state.boot.can.order" v-if="s.data" v-show="showStudy" :materials="s.data.materials"/></section>
    <section v-if="list && s.data" class="mn-card calc-saved" id="calc-saved" aria-labelledby="calc-saved-title">
      <div class="operations-panel-head"><h2 id="calc-saved-title">الحسابات المحفوظة</h2><span class="muted">{{ s.data.saved.length }} حساب · آخر 10 إصدارات لكل حساب</span></div>
      <div v-for="x in s.data.saved" :key="x.id" class="cl-line"><div style="flex:1;min-width:0"><a href="#" class="cl-line-t ellipsis" style="display:block" @click.prevent="open(x)">{{ x.title }}</a><span class="muted">الإصدار {{ x.revision || 1 }} · {{ x.at }} · {{ x.by }}</span>
        <details v-if="x.versions?.length"><summary>الإصدارات السابقة</summary>
          <div v-for="v in x.versions" :key="v.revision"><button type="button" class="cl-btn sm ghost" @click="open(x, v.revision)">فتح نسخة من الإصدار {{ v.revision }}</button> {{ v.at }} · {{ v.by }}</div>
        </details></div>
        <button type="button" class="cl-btn sm ghost" :aria-label="'حذف ' + x.title" @click="drop(x)"><Icon name="x" :size="14"/></button></div>
      <p v-if="!s.data.saved.length" class="mn-empty">لا حسابات محفوظة بعد.</p></section>
    <div v-if="s.data" class="calc-body">
      <div class="calc-main">
        <section class="mn-card" aria-labelledby="calc-fields-title"><div class="operations-panel-head"><h2 id="calc-fields-title">بيانات الحساب</h2></div>
          <div class="calc-fields">
            <div class="calc-row"><label class="cl-fgroup grow2"><span>الخدمة</span><select class="input" v-model="c.item_code" @change="pickService"><option value="">اختر الخدمة</option><option v-for="x in s.data.services" :key="x.item_code" :value="x.item_code">{{ x.item_name }}</option></select></label>
              <label class="cl-fgroup grow2"><span>اسم الحساب</span><input class="input" v-model="c.title" placeholder="مثال: لافتة مخبزة السعادة"></label></div>
            <div class="calc-row"><label class="cl-fgroup"><span>الكمية</span><div class="unit-wrap"><input class="input num" v-model="c.qty" inputmode="decimal"><span class="u">قطعة</span></div></label>
              <template v-if="svc?.area || calcMontage"><label class="cl-fgroup"><span>العرض</span><div class="unit-wrap"><input class="input num" v-model="c.width" inputmode="decimal"><span class="u">م</span></div></label>
                <label class="cl-fgroup"><span>الارتفاع</span><div class="unit-wrap"><input class="input num" v-model="c.height" inputmode="decimal"><span class="u">م</span></div></label></template>
              <label class="cl-fgroup"><span>نسبة التلف</span><div class="unit-wrap"><input class="input num" v-model="c.waste_percent" inputmode="decimal"><span class="u">%</span></div></label></div>
            <span v-if="c.estimate_qty" :class="+c.qty!==+c.estimate_qty?'bad':'muted'">تقدير لـ {{c.estimate_qty}} قطعة. غيّر الكمية في المحادثة ثم انقل التقدير مجددًا.</span>
            <span v-if="area" class="muted">المساحة: {{ +units.toFixed(2) }} م² · مع التلف {{ +(units * (1 + num(c.waste_percent) / 100)).toFixed(2) }} م²</span>
            <span v-else-if="svc && svc.area" class="muted">هذه الخدمة تُسعَّر بالمتر المربع: أدخل العرض والارتفاع.</span>
            <span v-if="svc && !svc.recipe.length" class="muted">لا وصفة مواد لهذه الخدمة. أضف المواد يدويًا هنا، أو سجّل وصفتها في <a href="/atelier/settings?tab=prices" @click.prevent="go('/settings?tab=prices')">الإعدادات ← الخدمات والأسعار</a>.</span></div></section>
        <section class="mn-card" aria-labelledby="calc-lines-title">
          <div class="operations-panel-head"><h2 id="calc-lines-title">بنود التكلفة</h2>
            <div class="btn-row"><button type="button" class="cl-btn sm" @click="addLine('manual')"><Icon name="plus" :size="14"/>مصروف</button><button type="button" class="cl-btn sm" @click="addLine('mat')"><Icon name="plus" :size="14"/>مادة من المخزون</button></div>
          </div>
          <div class="calc-lines">
            <div v-if="c.lines.length" class="calc-line calc-line-head" aria-hidden="true"><span>البند</span><span>النوع</span><span>الكمية</span><span>سعر الوحدة</span><span>المجموع</span></div>
            <div v-for="(l, i) in c.lines" :key="i" class="calc-line">
              <div class="calc-l-name"><select v-if="l.source === 'stock'" class="input" v-model="l.item" @change="pickMaterial(l)" aria-label="المادة"><option value="" disabled>اختر المادة</option><option v-for="m in s.data.materials" :key="m.item_code" :value="m.item_code">{{ m.item_name }}</option></select>
                <input v-else class="input" v-model="l.description" :readonly="l.source === 'montage'" aria-label="البند" placeholder="مثال: تشغيل آلة الطباعة">
                <span class="muted"><template v-if="l.source === 'recipe' && l.per != null">وصفة · {{ l.per }} لكل {{ unitName }} · </template><template v-if="l.source === 'montage'">مونتاج · </template>{{ rateLabel(l) }}</span></div>
              <ListPicker class="calc-l-type" v-model="l.cost_type" :list="types" list-key="cost_types" value-key="value" label-key="label" noun="نوع" title="أنواع التكلفة" :disabled="l.source !== 'manual'"/>
              <label class="unit-wrap calc-l-n"><input class="input num" v-model="l.qty" :readonly="l.source === 'montage'" inputmode="decimal" aria-label="الكمية"><span class="u">{{ l.uom ? uom(l.uom) : '' }}</span></label>
              <label class="unit-wrap calc-l-n"><input data-amount inputmode="text" class="input num" v-model="l.rate" @input="l.edited=true" :readonly="l.source === 'montage'" aria-label="سعر الوحدة" :class="{'calc-miss': incomplete(l)}" placeholder="السعر"><span class="u">دج</span></label>
              <b class="money calc-l-amt">{{ incomplete(l) ? '—' : money(amount(l)) }}</b>
              <button type="button" class="cl-btn sm ghost" :aria-label="'حذف ' + (l.description || 'البند')" @click="c.lines.splice(i, 1)"><Icon name="x" :size="14"/></button></div>
            <div v-if="!c.lines.length" class="calc-empty muted">اختر مادة من المخزون أو أضف مصروفًا مثل أجرة القص.</div>
            <span v-if="staleMontage" class="calc-warn">تغيّر المقاس أو عدد القطع. أعد حساب المونتاج لتحديث التكلفة.</span>
            <span v-else-if="missing" class="calc-warn">{{ missing }} بند يحتاج وصفًا وكمية وسعرًا صالحًا. يمكنك حفظ المسودة.</span></div></section>
        <details class="ns-fold"><summary>أدوات الرولو والمونتاج</summary>
          <div class="btn-row">
            <button class="cl-btn" type="button" :aria-expanded="showStudy" @click="showStudy=!showStudy; if(showStudy) $nextTick(()=> $el.querySelector('#ns-roll').scrollIntoView({block:'start'}))">{{showStudy?'إخفاء الدراسة':'دراسة الرولو'}}</button>
        <button v-if="state.boot.can.montage" type="button" class="cl-btn" :disabled="!s.data || !!busy" @click="startMontage($event.currentTarget)"><Icon name="montage" :size="16"/>المونتاج الذكي</button>
          </div>
          <InkHistory v-if="s.data&&state.boot.role==='manager'"/>
</details>
      </div>
      <aside class="calc-side">
        <section class="mn-card calc-result" aria-labelledby="calc-result-title">
          <div class="operations-panel-head"><h2 id="calc-result-title">نتيجة الحساب</h2></div>
          <button v-if="total>0 && !missing" class="cl-btn" type="button" :disabled="!!busy" @click="sendPricing">حفظ وفتح التسعير</button>
          <p class="ns-note" v-if="!c.lines.length">أضف مادة أو مصروفًا لعرض التكلفة وسعر البيع.</p><dl v-else class="calc-totals">
            <div><dt>{{ missing ? 'مجموع جزئي' : 'التكلفة الكلية' }}</dt><dd class="money">{{ money(total) }}</dd></div>
            <div><dt>تكلفة {{ unitName }}</dt><dd class="money">{{ missing ? '—' : money(unitCost) }}</dd></div>
          </dl>
          <div v-if="c.lines.length" class="calc-breakdown">
            <div class="calc-kv"><span>المواد مع التلف</span><span class="money">{{ money(matTotal) }}</span></div>
            <div class="calc-kv"><span>بنود أخرى</span><span class="money">{{ money(total - matTotal) }}</span></div>
            <div v-if="area && !missing" class="calc-kv"><span>تكلفة القطعة</span><span class="money">{{ money(num(c.qty) ? total / num(c.qty) : 0) }}</span></div>
          </div>
        </section>
        <section v-if="total>0 && !missing" class="mn-card calc-pricing" aria-labelledby="calc-pricing-title">
          <div class="operations-panel-head"><h2 id="calc-pricing-title">أسعار البيع المقترحة</h2></div>
          <div v-if="total && !missing" class="ns-estimates" aria-live="polite">
            <div v-for="[kind,label] in KINDS" :key="kind"><span>{{label}} · {{c.margins[kind]}}٪</span><b>{{suggest(kind)?money(suggest(kind)*units):'—'}}</b><small v-if="units!==1 && suggest(kind)">{{money(suggest(kind))}} / {{unitName}}</small></div>
          </div>
          <details class="ns-fold"><summary>تعديل هوامش الربح</summary>
          <div v-for="k in KINDS" :key="k[0]" class="calc-price">
            <div class="row" style="gap:8px"><span class="muted" style="flex:1">هامش ربح {{ k[1] }}</span>
              <div class="unit-wrap" style="width:96px"><input class="input num" v-model="c.margins[k[0]]" inputmode="decimal" :aria-label="'هامش ' + k[1]"><span class="u">%</span></div></div>
            <div class="calc-sug"><span class="money">{{ suggest(k[0]) ? money(suggest(k[0])) : '—' }}</span><span class="muted"> لكل {{ unitName }}</span></div>
            <span v-if="svc" class="muted">السعر المسجّل: {{ current(k[0]) ? money(current(k[0])) : 'غير محدد' }}<template v-if="curMargin(k[0]) === null && current(k[0])"> · <span class="muted">التكلفة غير معروفة بعد، أضف بنودها لحساب الهامش</span></template><template v-if="curMargin(k[0]) !== null"> · <b :class="curMargin(k[0]) < num(c.margins[k[0]]) ? 'bad' : 'good'">ربحه {{ curMargin(k[0]) }}%</b></template></span>
            <button v-if="svc && s.data.can_price" type="button" class="cl-btn sm" :disabled="!suggest(k[0]) || !!busy" @click="savePrice(k[0])">حفظ كسعر {{ k[1] }}</button></div>
          <button type="button" class="cl-link calc-default-margins" :disabled="!!busy" @click="saveMargins">اجعل هذه الهوامش افتراضية</button></details></section>
        <div v-if="c.lines.length" class="calc-work-actions btn-row"><button v-if="total && !missing" type="button" class="cl-btn primary" :disabled="!total || !!missing || !!busy" @click="startOrder('devis')">إنشاء عرض سعر</button>
          <button v-if="total&&!missing" type="button" class="cl-btn" :disabled="!!busy" @click="startOrder('order')">إنشاء طلب</button>
          <button type="button" class="cl-link" :disabled="!c.lines.length || !!busy" @click="save">{{ busy === 'save' ? 'جارٍ…' : 'حفظ التقدير' }}</button></div>
      </aside>
    </div>
    </div>
    <Teleport to="body">
    <div v-if="sheet" class="overlay" @keydown.tab="keepDialogFocus" @click.self="!busy && (sheet = null)" @keydown.esc.stop="!busy && (sheet = null)" role="dialog" aria-modal="true" aria-labelledby="calc-request-title"><form ref="dialog" class="sheet form2 aligned-form dialog-surface operations-dialog calc-request" @submit.prevent="submitOrder"><div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="file" :size="19"/></span><div><h2 id="calc-request-title">{{ sheet.kind === 'devis' ? 'إنشاء عرض سعر' : 'إنشاء طلب' }}</h2></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="sheet = null" :disabled="!!busy"><Icon name="x" :size="18"/></button></div>
      <div v-if="sheet.error" class="alert error" role="alert">{{ sheet.error }}
        <a v-if="sheet.order" :href="'/atelier/orders/' + encodeURIComponent(sheet.order)" @click.prevent="go('/orders/' + encodeURIComponent(sheet.order))">فتح الطلب المسجّل</a></div>
      <div class="field"><label for="calc-cust">العميل</label><select id="calc-cust" class="input" :disabled="!!sheet.order || !!busy" v-model="sheet.customer" @change="pickCustomer"><option value="">زبون نقدي</option><option v-for="x in customers" :key="x.name" :value="x.name">{{ x.customer_name }}</option></select></div>
      <div class="field"><label for="calc-rate">السعر لكل {{ unitName }} (دج)</label><input data-amount inputmode="text" id="calc-rate" class="input num" :disabled="!!sheet.order || !!busy" v-model="sheet.rate"><span class="muted">مقترح حسب نوع العميل. المجموع: {{ money(moneyValue(sheet.rate) * units) }}</span></div>
      <div class="sh-foot"><button type="submit" class="cl-btn primary" :disabled="busy === 'order' || !(moneyValue(sheet.rate) > 0)">{{ busy === 'order' ? 'جارٍ…' : sheet.order ? 'إعادة إنشاء عرض السعر' : 'إنشاء' }}</button><button type="button" class="cl-btn" @click="sheet = null" :disabled="!!busy">إلغاء</button></div>
    </form></div>
    </Teleport>
  </div>`,
};

// stock: three ways a material is used. roll: kept in م², bought by the roll (width × length); bottle: bought and swapped one at a time; count: sheets, pieces (optionally bought by the pack)
// used until the server sends the workshop's own list (settings → lists → stock sections)
const STOCK_SECTIONS = [{ name: "الورق", way: "count", color: "#2E90FA" }, { name: "الطباعة الكبيرة", way: "roll", color: "#F79009" }, { name: "الأحبار", way: "bottle", color: "#9E77ED" }, { name: "أخرى", way: "count", color: "#98A2B3" }];
const LIST_COLORS = ["#2E90FA", "#F79009", "#9E77ED", "#12B76A", "#F04438", "#EE46BC", "#98A2B3"];
// a section without a colour gets one from the palette by its place in the list
const secColor = (list, name) => { const i = list.findIndex((x) => x.name === name); return (list[i] || {}).color || LIST_COLORS[(i < 0 ? 6 : i) % LIST_COLORS.length]; };
const STOCK_WAY_LABEL = { count: "بالعدد (ورق، قطع)", roll: "لفّة (م²)", bottle: "قارورة" };
// dropdown of a settings list with search, and (for the manager) add / rename / colour / delete in place.
// listKey names the list in settings; noun is the word for one entry; way/colour only where the list has them
// board columns edited from any picker (manager): add, rename, delete (its orders move to the chosen column)
const columnAdapter = (onCfg) => ({
  save: async (e, row) => { const cfg = await call("save_board_column", { id: e.oldV || "", name: row.name }, true); onCfg && onCfg(cfg); state.rev++; return cfg.columns; },
  del: async (e) => { const cfg = await call("delete_board_column", { id: e.oldV, move_to: e.move || "" }, true); onCfg && onCfg(cfg); state.rev++; return cfg.columns; } });

const ListPicker = {
  components: { Icon },
  props: { modelValue: String, list: Array, listKey: String, emptyLabel: String, noun: { default: "عنصر" }, title: String, withWay: Boolean, withColor: Boolean, withCalc: Boolean,
    placeholder: String, valueKey: { default: "name" }, labelKey: { default: "name" }, disabled: Boolean,
    // adapter: {save(e, row), del(e)} for lists kept elsewhere (board columns…); fixed / fixedEnd: choices with a system meaning, never edited
    adapter: Object, fixed: Array, listTitle: String, fixedEnd: Array, moveNote: String, isDisabled: Function },
  emits: ["update:modelValue"],
  setup(props, { emit }) {
    const open = ref(false), q = ref(""), ed = ref(null), busy = ref(false), root = ref(null), up = ref(false);
    // near the bottom of the window the list opens upward instead of running off the screen
    watch(open, (v) => { if (v && root.value) { const r = root.value.getBoundingClientRect(); up.value = window.innerHeight - r.bottom < 380 && r.top > window.innerHeight - r.bottom; } });
    const canEdit = computed(() => state.boot.role === "manager");
    // entries as {name (shown), _v (stored)}: cost types store a value apart from their label
    const rows = computed(() => (props.list || []).map((x) => ({ ...x, name: x[props.labelKey], _v: x[props.valueKey] })));
    const shown = computed(() => rows.value.filter((x) => String(x.name).toLowerCase().includes(q.value.trim().toLowerCase())));
    const exact = computed(() => rows.value.some((x) => x.name === q.value.trim()));
    const extra = computed(() => [...(props.fixed || []), ...(props.fixedEnd || [])]);
    const label = computed(() => ([...rows.value, ...extra.value].find((x) => x._v === props.modelValue) || {}).name || props.modelValue);
    const off = (x) => !!(props.isDisabled && props.isDisabled(x));
    const color = (n) => (props.withColor ? secColor(props.list, n) : "#475467");
    const pick = (v) => { emit("update:modelValue", v); open.value = false; q.value = ""; };
    const edit = (x, mode) => (ed.value = x ? { mode: mode || "edit", old: x.name, oldV: x._v, name: x.name, way: x.way || "count", calc: x.calc || "count", scale: x.scale || "m", whole: x.whole || 0, color: color(x.name), move: "" }
      : { mode: "new", old: "", name: q.value.trim(), way: "count", calc: "count", scale: "m", whole: 0, color: LIST_COLORS[rows.value.length % LIST_COLORS.length], move: "" });
    const store = (out) => { if (props.listKey === "units") state.boot.units = out; else state.boot.lists[props.listKey] = out; };
    const save = async () => { const e = ed.value; busy.value = true;
      try { const row = { [props.labelKey]: e.name.trim() }; if (props.withWay) row.way = e.way; if (props.withColor) row.color = e.color;
        if (props.withCalc) Object.assign(row, { calc: e.calc, scale: e.scale, whole: e.whole ? 1 : 0 });
        const out = props.adapter ? await props.adapter.save(e, row) : await call("save_list_item", { key: props.listKey, old: e.old, row: JSON.stringify(row) }, true);
        if (!props.adapter) store(out);
        const v = (out.find((x) => x[props.labelKey] === row[props.labelKey]) || {})[props.valueKey] ?? row[props.labelKey];
        if (!e.old || props.modelValue === e.oldV) emit("update:modelValue", v); ed.value = null; q.value = ""; toast("حُفظ"); if (e.old && e.old !== row[props.labelKey]) state.rev = (state.rev || 0) + 1; }
      catch (err) { toast(err.message, "error"); } finally { busy.value = false; } };
    const del = async () => { const e = ed.value; busy.value = true;
      try { if (props.adapter) await props.adapter.del(e); else store(await call("delete_list_item", { key: props.listKey, name: e.old, move_to: e.move }, true));
        if (props.modelValue === e.oldV) emit("update:modelValue", e.move); ed.value = null; toast("حُذف"); state.rev = (state.rev || 0) + 1; }
      catch (err) { toast(err.message, "error"); } finally { busy.value = false; } };
    const CALCS = [["count", "بالعدد"], ["length", "بالطول"], ["area", "بالمساحة"]];
    const away = (ev) => { if (root.value && !root.value.contains(ev.target)) { open.value = false; ed.value = null; } };
    onMounted(() => document.addEventListener("mousedown", away)); onBeforeUnmount(() => document.removeEventListener("mousedown", away));
    // where the records of a deleted entry go: a column's orders, a section's materials, a category's services
    const canMove = computed(() => !!props.moveNote || (!props.withCalc && props.listKey && props.listKey !== "cost_types" && props.listKey !== "roles"));
    const moveTxt = computed(() => props.moveNote || (props.listKey === "categories" ? "خدماته تصير إلى" : "موادّه تصير إلى"));
    return { up, open, q, ed, busy, root, canEdit, rows, shown, exact, label, color, pick, edit, save, del, CALCS, LIST_COLORS, STOCK_WAY_LABEL, off, canMove, moveTxt };
  },
  template: `
  <div ref="root" class="lp" :class="{'lp-up': up}">
    <button type="button" class="input lp-box" :disabled="disabled" :aria-expanded="open" @click="open = !open; ed = null"><i v-if="modelValue && withColor" class="lp-dot" :style="{background: color(modelValue)}"></i><span :class="{'lp-ph': !modelValue}">{{ modelValue ? label : emptyLabel || placeholder }}</span><span class="lp-car" aria-hidden="true"></span></button>
    <div v-if="open && !ed" class="lp-pop" data-guide-window="list-options">
      <div class="lp-s"><input class="input" v-model="q" placeholder="ابحث أو اكتب اسمًا جديدًا" aria-label="بحث" @keydown.enter.prevent="shown.length === 1 ? pick(shown[0]._v) : (canEdit && q.trim() && !exact ? edit(null) : null)"></div>
      <div v-if="emptyLabel && !q" class="lp-row" :class="{on: !modelValue}"><span class="lp-ck">{{ !modelValue ? '✓' : '' }}</span><button type="button" class="lp-pill lp-none" @click="pick('')">{{ emptyLabel }}</button></div>
      <div v-for="x in (q ? [] : fixed || [])" :key="'f' + x._v" class="lp-row" :class="{on: modelValue === x._v}"><span class="lp-ck">{{ modelValue === x._v ? '✓' : '' }}</span>
        <button type="button" class="lp-pill" @click="pick(x._v)">{{ x.name }}</button></div>
      <div v-if="!q && fixed && fixed.length && shown.length && listTitle" class="lp-grp">{{ listTitle }}</div>
      <div v-for="x in shown" :key="x.name" class="lp-row" :class="{on: modelValue === x._v}"><span class="lp-ck">{{ modelValue === x._v ? '✓' : '' }}</span>
        <button type="button" class="lp-pill" :disabled="off(x)" @click="pick(x._v)"><i v-if="withColor" class="lp-dot" :style="{background: color(x.name)}"></i>{{ x.name }}</button>
        <template v-if="canEdit"><button type="button" class="lp-ed" :aria-label="'تعديل ' + x.name" title="تعديل" @click="edit(x)"><Icon name="edit" :size="14"/></button>
          <button type="button" class="lp-ed lp-rm" :aria-label="'حذف ' + x.name" title="حذف" @click="edit(x, 'del')"><Icon name="trash" :size="14"/></button></template></div>
      <div v-for="x in (q ? [] : fixedEnd || [])" :key="'e' + x._v" class="lp-row" :class="{on: modelValue === x._v}"><span class="lp-ck">{{ modelValue === x._v ? '✓' : '' }}</span>
        <button type="button" class="lp-pill" @click="pick(x._v)">{{ x.name }}</button></div>
      <p v-if="!shown.length" class="lp-h">لا {{ noun }} بهذا الاسم</p>
      <button v-if="canEdit" type="button" class="lp-new" :class="{hot: q.trim() && !exact}" @click="edit(null)">{{ q.trim() && !exact ? '+ إنشاء «' + q.trim() + '»' : '+ ' + noun + ' جديد' }}</button>
</div>
    <form v-if="open && ed && ed.mode === 'del'" class="lp-pop lp-edit" data-guide-window="list-delete" @submit.prevent="del">
      <b class="lp-t">حذف {{ noun }} «{{ ed.old }}»؟</b>
      <div v-if="canMove" class="lp-warn">{{ moveTxt }} <select v-model="ed.move" aria-label="تُنقل إلى"><option v-if="!adapter" value="">{{ withWay ? 'القسم التلقائي حسب النوع' : 'بلا ' + noun }}</option><option v-else value="">{{ rows.filter((y) => y._v !== ed.oldV)[0] ? rows.filter((y) => y._v !== ed.oldV)[0].name : '' }} (تلقائيًا)</option><option v-for="x in rows.filter((y) => y._v !== ed.oldV)" :key="x.name" :value="adapter ? x._v : x.name">{{ x.name }}</option></select></div>
      <p v-else class="lp-h" style="margin:0">يُحذف من القائمة فقط؛ ما سُجّل سابقًا يبقى كما هو.</p>
      <div class="btn-row lp-btns"><span class="spacer"></span><button type="button" class="cl-btn sm" @click="ed = null">تراجع</button><button type="submit" class="cl-btn sm danger" :disabled="busy">حذف</button></div></form>
    <form v-if="open && ed && ed.mode !== 'del'" class="lp-pop lp-edit" data-guide-window="list-edit" @submit.prevent="save">
      <b class="lp-t">{{ ed.old ? 'تعديل «' + ed.old + '»' : noun + ' جديد' }}</b>
      <input class="input" v-model="ed.name" aria-label="الاسم" placeholder="الاسم">
      <div v-if="withColor" class="lp-sw" role="group" aria-label="اللون"><button v-for="c in LIST_COLORS" :key="c" type="button" :aria-pressed="ed.color === c" :aria-label="c" :style="{background: c}" @click="ed.color = c"></button></div>
      <template v-if="withCalc"><label class="lp-f"><span>طريقة الحساب</span><select class="input" v-model="ed.calc"><option v-for="c in CALCS" :key="c[0]" :value="c[0]">{{ c[1] }}</option></select></label>
        <label v-if="ed.calc !== 'count'" class="lp-f"><span>المقياس</span><select class="input" v-model="ed.scale"><option value="m">متر</option><option value="cm">سنتيمتر</option></select></label>
        <label class="lp-f row" style="gap:6px"><input type="checkbox" v-model="ed.whole">عدد صحيح فقط</label>
        <p v-if="ed.old" class="lp-h" style="margin:0">لا يمكن تغيير اسم وحدة مستعملة في طلبات سابقة.</p></template>
      <label v-if="withWay" class="lp-f"><span>طريقة العدّ للمادة الجديدة فيه</span><select class="input" v-model="ed.way"><option v-for="(l, k) in STOCK_WAY_LABEL" :key="k" :value="k">{{ l }}</option></select></label>
      <div class="btn-row lp-btns"><span class="spacer"></span><button type="button" class="cl-btn sm" @click="ed = null">رجوع</button><button type="submit" class="cl-btn sm primary" :disabled="busy || !ed.name.trim()">حفظ</button></div></form>
  </div>`,
};
const STOCK_WAYS = { roll: { label: "لفّة", hint: "باش، فينيل، One Way" }, bottle: { label: "قارورة / علبة", hint: "حبر، غراء" }, count: { label: "بالعدد", hint: "ورق، هياكل، عيون" } };
const COUNT_UNITS = ["ورقة", "قطعة", "علبة", "متر طولي", "لتر"];
// suggestions only: any other value can be typed, and values already used come back as suggestions
const INK_COLORS = [["Cyan", "#00AEEF"], ["Magenta", "#EC008C"], ["Yellow", "#FFE600"], ["Black", "#231F20"], ["Light Cyan", "#7FD6F7"], ["Light Magenta", "#F49AC1"], ["White", "#FFFFFF"]];
const PAPER_KINDS = ["كوشيه", "أوتوكولون", "أوفست", "بريستول", "كرتون", "كالك"];
const PAPER_SIZES = ["A4", "A3", "A3+", "SRA3", "32×45", "50×70", "70×100"];
const wayOf = (i) => (STOCK_WAYS[i?.family] ? i.family : /م²|m²|m2/.test(i?.uom || "") ? "roll" : "count");
const rollLen = (i) => (i.cfg?.width > 0 ? i.qty / i.cfg.width : null);
function useOperationsDialogFocus() {
  const dialog = ref(null);
  let trigger;
  watch(dialog, (panel) => {
    if (panel) {
      trigger = document.activeElement;
      panel.querySelector(".sh-head button")?.focus({ preventScroll: true });
    } else if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }, { flush: "post" });
  return dialog;
}

const StockPage = {
  emits: ["back"],
  components: { Icon, SizeControl, ListPicker, MatLine },
  setup() {
    const { s, load } = useLoad(() => call("stock", { workshop: 1 }));
    onMounted(load); watch(() => state.rev, load);
    const busy = ref(false), err = ref(null), q = ref(""), sheet = ref(null), orders = ref([]);
    const onlyLow = ref(false), rowMenu = ref(null);
    const dialog = useOperationsDialogFocus();
    let saved = "all"; try { saved = localStorage.getItem("nasaq.stock.tab") || "all"; } catch {}
    const way = ref(saved), sel = ref(null), ledger = ref(null);
    watch(way, (v) => { try { localStorage.setItem("nasaq.stock.tab", v); } catch {} });
    // sections come from settings; a material without a known section goes to the first one with its counting way
    // (paper-like counted items to the first counted section, other counted items to the last)
    const sections = computed(() => { const l = state.boot.lists?.stock_sections || []; return l.length ? l : STOCK_SECTIONS; });
    const secOf = (i) => { const l = sections.value, n = i.cfg?.section; if (n && l.some((x) => x.name === n)) return n;
      const w = wayOf(i), same = l.filter((x) => x.way === w), paper = !!(i.cfg?.kind || i.cfg?.gsm || i.cfg?.size);
      if (same.length) return (w === "count" && !paper && same.length > 1 ? same[same.length - 1] : same[0]).name;
      return l[l.length - 1].name; };
    watch(sections, (l) => { if (way.value !== "all" && !l.some((x) => x.name === way.value)) way.value = "all"; }, { immediate: true });
    const matching = computed(() => {
      const match = stockFilter(q.value);
      return (s.data?.items || []).filter((i) => match(i) && (way.value === "all" || secOf(i) === way.value));
    });
    const lowMatching = computed(() => matching.value.filter((i) => i.low));
    const items = computed(() => onlyLow.value ? lowMatching.value : matching.value);
    const secItems = (n) => (s.data?.items || []).filter((i) => secOf(i) === n);
    const sColor = (n) => secColor(sections.value, n);
    const sectionValue = computed(() => way.value === "all" ? null : secItems(way.value).reduce((a, i) => a + (+i.value || 0), 0));
    const folded = reactive({});
    watch([q, way, onlyLow], () => {
      for (const name of Object.keys(folded)) delete folded[name];
    });
    const groups = computed(() => (way.value === "all" ? sections.value.map((x) => ({ name: x.name, head: true, items: items.value.filter((i) => secOf(i) === x.name) }))
      .filter((g) => g.items.length) : [{ name: way.value, head: false, items: items.value }]));
    const tabWay = computed(() => sections.value.find((x) => x.name === way.value)?.way || "");
    const wayCount = (k) => secItems(k).length;
    const details = useCatalogDetails(sel);
    let ledgerRequest = 0;
    const pick = async (i) => {
      const request = ++ledgerRequest;
      sel.value = i.item_code;
      ledger.value = null;
      try {
        const data = await call("material_ledger", { item_code: i.item_code });
        if (request === ledgerRequest) ledger.value = data;
      } catch (e) {
        if (request === ledgerRequest) ledger.value = { error: e.message };
      }
    };
    const selectMaterial = (i) => {
      if (sel.value !== i.item_code) pick(i);
      details.showDetails();
    };
    const selItem = computed(() => (s.data?.items || []).find((i) => i.item_code === sel.value) || null);
    watch(items, (rows) => {
      if (!rows.some((i) => i.item_code === rowMenu.value)) rowMenu.value = null;
      if (rows.some((i) => i.item_code === sel.value)) return;
      details.detailOpen.value = false;
      if (rows.length) pick(rows[0]);
      else { sel.value = null; ledgerRequest++; }
    }, { immediate: true });
    // one rounding everywhere: rolls to 0.1 م², other units to 0.01
    const rollFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
    const qn = (i, v) => wayOf(i) === "roll" ? LRI + rollFormat.format(+v || 0) + PDI : num(+(+v || 0).toFixed(2));
    const lasts = (i) => { const d = ledger.value?.daily || 0; if (!(d > 0) || !(i.qty > 0)) return "—";
      const days = Math.floor(i.qty / d); return days > 365 ? "أكثر من سنة" : days < 1 ? "أقل من يوم" : "≈ " + days + " يومًا"; };
    const subOf = (i) => { const c = i.cfg || {}, w = wayOf(i);
      if (w === "roll") return c.width > 0 && c.length > 0 ? `لفّة ${num(c.width)} × ${num(c.length)} م = ${num(+(c.width * c.length).toFixed(2))} م²` : "تُحسب بالمتر المربع";
      if (w === "bottle") return (INK_COLORS.find((x) => x[1].toLowerCase() === (c.color || "").toLowerCase()) || [""])[0] || "قارورة";
      return [c.kind, c.gsm ? num(c.gsm) + " غ" : "", c.size, c.pack && c.pack_qty ? `${c.pack} = ${num(c.pack_qty)} ${stockUnitLabel(i.uom)}` : stockUnitLabel(i.uom)].filter(Boolean).join(" · "); };
    const qtySub = (i) => {
      if (i.qty <= 0) return "";
      const c = i.cfg || {}, w = wayOf(i);
      if (!canOpen(i)) return w === "roll" && rollLen(i) !== null ? `≈ ${num(Math.floor(rollLen(i)))} م طولًا` : "";
      const word = packWord(i), left = openLeft(i), closed = closedOf(i), parts = [];
      if (w === "roll" && staleClosed(i)) return "حالة اللفّة لا تطابق الرصيد";
      if (staleClosed(i)) return `≈ ${num(+(i.qty / c.pack_qty).toFixed(1))} ${word} · صحّح عدد المغلقة من «جرد»`;
      if (parkedArea(i)) parts.push("محفوظة "+Object.keys(c.parked).length);
      if (closed) parts.push(`${num(closed)} ${word} مغلقة`);
      if (hasOpenStock(i)) {
        const length = w === "roll" && c.width ? ` (${num(left / c.width)} م طولًا)` : "";
        parts.push(`المفتوحة ${qn(i, left)} ${stockUnitLabel(i.uom)}${length}`);
      }
      return parts.join(" · ");
    };
    const packWord = (i) => (wayOf(i) === "roll" ? "لفّة" : i.cfg?.pack || "رزمة");
    const canOpen = (i) => (wayOf(i) === "roll" || wayOf(i) === "count") && i.cfg?.pack_qty > 0;
    // «+ شراء»: one supplier invoice with several materials; «دفعت الآن» = full, part or 0 (the rest stays owed)
    const bill = ref(null);
    const packOf = (i) => { const c = i?.cfg || {}, w = wayOf(i); return (w === "roll" || w === "count") && c.pack_qty > 0 ? { name: w === "roll" ? "لفّة" : c.pack || "رزمة", qty: c.pack_qty } : null; };
    // the materials list of the purchase window: the chosen supplier's materials first, with their last price
    const billMats = ref([]);
    const billCatalog = ref("idle");
    let catalogRequest = 0;
    const loadBillMats = async () => {
      const request = ++catalogRequest;
      const current = bill.value;
      billCatalog.value = "loading";
      try {
        const rows = await call("supplier_materials", { supplier: current?.supplier || "" });
        if (request === catalogRequest && current === bill.value) {
          billMats.value = rows;
          billCatalog.value = "ready";
        }
      } catch {
        if (request === catalogRequest && current === bill.value) billCatalog.value = "error";
      }
      return billMats.value;
    };
    watch(() => bill.value?.supplier, () => {
      billMats.value = [];
      if (bill.value) loadBillMats();
    });
    const newBill = (item) => { rowMenu.value = null; loadSuppliers();
      bill.value = { supplier: "", bill_no: "", date: "", mode: "", paid: "", due: "", busy: false, err: null, tva: null,
        lines: [matNewLine(item ? { item_code: item.item_code, q: item.item_name } : {})] }; };
    const billStockIn = computed(() => matStockIn(billMats.value, bill.value?.lines || []));
    const billItem = (l) => (s.data?.items || []).find((i) => i.item_code === l.item_code);
    const billUnit = (l) => { const i = billItem(l); return i ? (packOf(i)?.name || stockUnitLabel(i.uom)) : ""; };
    // the supplier's invoice: prices before tax, then its TVA (recoverable, booked apart from the material's cost)
    const billNet = computed(() => (bill.value?.lines || []).filter((l) => l.item_code).reduce((a, l) => a + matLineTotal(l), 0));
    const billTax = computed(() => Math.round(billNet.value * (+bill.value?.tva || 0)) / 100);
    const billTotal = computed(() => billNet.value + billTax.value);
    const billPaid = computed(() => readAmount(bill.value?.paid));
    const billDue = computed(() => cents(cents(billTotal.value) - cents(billPaid.value)));
    const validBillPayment = computed(() => Number.isFinite(billPaid.value) && billPaid.value >= 0 &&
      (billPaid.value === 0 || cents(billPaid.value) > 0) && billDue.value >= 0);
    const payBillTotal = () => { bill.value.paid = cents(billTotal.value).toFixed(2); };
    const billDetailsProblem = computed(() => {
      const b = bill.value;
      if (!b) return "";
      if (billCatalog.value === "loading") return "جارٍ تحميل المواد…";
      if (billCatalog.value === "error") return "تعذّر تحميل المواد.";
      if (!b.supplier) return "اختر المورد.";
      if (!b.date) return "أدخل تاريخ الشراء.";
      for (const [index, line] of b.lines.entries()) {
        const n = index + 1;
        if (line.create || !matFind(billMats.value, line)) return `اختر مادة للبند ${n}.`;
        const qty = qnum(line.n);
        if (!Number.isFinite(qty) || qty <= 0) return `أدخل كمية أكبر من صفر للبند ${n}.`;
        if (!(readAmount(line.price) > 0)) return `أدخل سعر الوحدة للبند ${n}.`;
      }
      if (!Number.isFinite(billTotal.value) || cents(billTotal.value) <= 0) return "أدخل بنودًا بمجموع أكبر من صفر.";
      if (b.tva === null) return "اختر نسبة TVA أو اختر «بلا».";
      return "";
    });
    const billProblem = computed(() => {
      const b = bill.value;
      if (!b || billDetailsProblem.value) return billDetailsProblem.value;
      const amount = billPaid.value;
      if (amount === null) return "أدخل المبلغ المدفوع أو اختر «آجل».";
      if (!validBillPayment.value) return billDue.value < 0 ? "المدفوع يتجاوز إجمالي الفاتورة." : "أدخل مبلغًا صالحًا أو اختر آجل.";
      if (amount > 0 && (!validMode(b.mode) || b.mode === "Cheque")) return "اختر طريقة الدفع.";
      return "";
    });
    const setBillDebt = () => { bill.value.paid = "0"; bill.value.mode = ""; };
    const modeLabel = (v) => (state.boot.modes || []).find((m) => m.value === v)?.label || v;
    const saveBill = async () => { const b = bill.value; if (!b || b.busy || billProblem.value) return; b.busy = true; b.err = null;
      try {
        const lines = matPayload(billMats.value, b.lines);
        const amount = billPaid.value;
        const r = await call("purchase_bill", { supplier: b.supplier, lines, bill_no: b.bill_no.trim() || null, posting_date: b.date, paid: cents(amount), mode: amount > 0 ? b.mode : null, due_date: r0(b), tva_rate: b.tva }, true);
        toast(r.owed > 0.005 ? `سُجّل الشراء — يبقى دين ${money(r.owed)}` : "سُجّل الشراء ودُفع"); bill.value = null; await load(); if (selItem.value) pick(selItem.value); }
      catch (e) { b.err = e.message; } finally { if (bill.value) bill.value.busy = false; } };
    const r0 = (b) => (billTotal.value - billPaid.value > 0.005 && b.due ? b.due : null);
    const quickSupplierBill = async () => { const n = await ask("مورد جديد", { input: "اسم المورد", ok: "إضافة المورد" }); if (!n) return;
      try { const r = await call("save_supplier", { data: JSON.stringify({ supplier_name: n }) }, true); await loadSuppliers(); bill.value.supplier = r?.name || r; toast("أُضيف المورد"); } catch (e) { bill.value.err = e.message; } };
    // «انتهت اللفّة / الرزمة»: show the cycle, let the user tick printed orders not yet deducted, then close it
    const closing = ref(null);
    const openPack = async (i) => {
      rowMenu.value = null;
      closing.value = { item: i, d: null, busy: false, err: null };
      const panel = closing.value;
      try { const d = await call("pack_cycle", { item_code: i.item_code }); d.candidates.forEach((x) => (x.on = !!x.checked)); panel.d = d; }
      catch (e) { panel.err = e.message; }
    };
    const cycleCalc = computed(() => { const c = closing.value; if (!c?.d) return null; const d = c.d;
      const extra = d.candidates.filter((x) => x.on).reduce((a, x) => a + (+x.qty || 0), 0), rec = d.used + extra, size = d.size || 0;
      const closed = Math.min(d.closed, Math.floor((d.balance - (d.parked_area || 0)) / size + 1e-9));
      const waste = +(d.balance - (d.parked_area || 0) - closed * size - extra).toFixed(6);
      const complete = Math.abs(waste + rec - size) < 1e-6;
      return { rec, waste, pct: size ? waste / size * 100 : 0, cov: size && complete ? Math.min(100, rec / size * 100) : 0 }; });
    const confirmClose = async () => { const c = closing.value; if (!c?.d || c.busy || cycleCalc.value.waste < 0) return;
      if (cycleCalc.value.waste > 0 && !(await ask("تأكيد تسوية الرصيد؟\nسيُخصم الفرق " + qn(c.item,cycleCalc.value.waste) + " " + stockUnitLabel(c.item.uom) + " من المخزون. إذا بقيت مادة صالحة، ألغِ الإغلاق."))) return;
      c.busy = true; c.err = null;
      try { const r = await call("close_pack", { item_code: c.item.item_code, expected_balance:c.d.balance, expected_closed:c.d.closed, expected_size:c.d.size, expected_roll:c.d.roll_id, orders: JSON.stringify(c.d.candidates.filter((x) => x.on).map((x) => ({ order: x.order, qty: x.qty }))) }, true);
        toast(`انتهت ${c.d.pack} — فرق الجرد ${qn(c.item, r.waste)} ${stockUnitLabel(c.item.uom)} · التغطية ${Math.round(r.coverage)}%`); closing.value = null; await load(); pick(c.item); }
      catch (e) { c.err = e.message; } finally { if (closing.value) closing.value.busy = false; } };
    const _oldOpenPack = async (i) => { rowMenu.value = null;
      if (!(await ask(`فتحت ${packWord(i)} جديدة من «${i.item_name}»؟\nيعني أن السابقة انتهت. يبقى بعدها ${Math.max(0, (i.cfg.closed || 0) - 1)} ${packWord(i)} مغلقة.`))) return;
      try { const r = await call("open_pack", { item_code: i.item_code }, true);
        toast(Math.abs(r.gap) < 0.01 ? "سُجّل الفتح — الرصيد مطابق" : r.gap > 0 ? `سُجّل الفتح — صُحّح الرصيد: تالف أو غير مسجّل ${qn(i, r.gap)} ${stockUnitLabel(i.uom)}` : `سُجّل الفتح — صُحّح الرصيد: +${qn(i, -r.gap)} ${stockUnitLabel(i.uom)}`);
        await load(); if (sel.value === i.item_code) pick(i); } catch (e) { toast(e.message, "error"); } };
    // closed packs as recorded, but never more than the stock can hold (a stale count must not show an empty open pack)
    const parkedArea = i => Object.values(i.cfg?.parked || {}).reduce((sum,v) => sum + v, 0);
    const switching = ref(false);
    async function confirmSingleRoll(i) {
      if (switching.value) return;
      switching.value = true;
      try {
        if (!await ask("هل تأكدت من وجود لفّة واحدة مفتوحة فقط من «"+i.item_name+"»؟ سيصبح عدد المغلقة صفرًا ويبقى الرصيد "+num(i.qty)+" م² دون أي حركة صرف.")) return;
        await call("set_closed_packs",{item_code:i.item_code,n:0,confirm_single_balance:i.qty},true);
        await load();
        toast("تغيّرت حالة اللفّة دون تغيير الرصيد");
      } catch(e) { toast(e.message,"error"); }
      finally { switching.value=false; }
    }
    async function changeRoll(i,target) {
      if (switching.value) return;
      switching.value = true;
      try {
        if (!await ask((target === "new" ? "فتح لفّة جديدة" : "استخدام اللفّة " + target) + "؟ سيُحفظ المتبقي من الحالية دون خصم أو تلف.")) return;
        const result = await call("switch_roll", {item_code:i.item_code,target,expected_roll:i.cfg.roll_id || "",expected_balance:i.qty},true);
        await load();
        toast("اللفّة المستخدمة " + result.roll_id + " · " + num(result.length) + " م");
      } catch(e) { toast(e.message,"error"); }
      finally { switching.value = false; }
    }
    const closedOf = (i) => Math.max(0, Math.min(i.cfg?.closed || 0, i.cfg?.pack_qty ? Math.floor((i.qty - parkedArea(i)) / i.cfg.pack_qty + 1e-9) : 0));
    const tone = (i) => (i.qty <= 0 ? "t-out" : i.low ? "t-low" : "");
    const openLeft = (i) => Math.max(0, i.qty - parkedArea(i) - closedOf(i) * (i.cfg?.pack_qty || 0));
    const hasOpenStock = (i) => openLeft(i) > 1e-6;
    const sealedStock = (i) => closedOf(i) > 0 && !hasOpenStock(i);
    const staleClosed = (i) => i.cfg?.pack_qty > 0 && (openLeft(i) > i.cfg.pack_qty + 1e-6 || (i.cfg.closed || 0) * i.cfg.pack_qty + parkedArea(i) > i.qty + 1e-6);
    const openPct = (i) => Math.max(0, Math.min(100, i.cfg?.pack_qty ? (openLeft(i) / i.cfg.pack_qty) * 100 : 0));
    const bottlePress = reactive({}), fitting = ref(false);
    const fitBottle = async (i) => {
      if (fitting.value || i.qty < 1) return;
      const presses = s.data.ink_presses || [];
      const press = presses.length === 1 ? presses[0] : presses.find(p => p.id === bottlePress[i.item_code]);
      if (!press) return toast("اختر ماكينة الحبر أولًا", "error");
      fitting.value = true;
      try {
        if (!await ask(`تركيب قارورة من «${i.item_name}» على ${press.name}؟`)) return;
        await call("stock_issue", { item_code: i.item_code, qty: 1, ink_press: press.id }, true);
        toast("سُجّل تركيب القارورة"); await load(); if (sel.value === i.item_code) pick(i);
      } catch (e) { toast(e.message, "error"); } finally { fitting.value = false; }
    };
    const low = computed(() => (s.data?.items || []).filter((i) => i.low));
    const totalValue = computed(() => (s.data?.items || []).reduce((a, i) => a + (+i.value || 0), 0));
    // level bar: full at twice the minimum (or any stock when there is no minimum)
    const level = (i) => Math.max(0, Math.min(100, i.safety_stock ? (i.qty / (2 * i.safety_stock)) * 100 : i.qty > 0 ? 100 : 0));
    const shortBy = (i) => +(i.safety_stock - i.qty).toFixed(3);
    const closeRow = () => (rowMenu.value = null);
    onMounted(() => document.addEventListener("click", closeRow)); onBeforeUnmount(() => document.removeEventListener("click", closeRow));
    const MOVE_TAG = { "Purchase Invoice": "st-buy", "Stock Entry": "st-out", "Stock Reconciliation": "st-cnt" };
    const units = computed(() => state.boot.units || []);
    const suppliers = ref([]);
    const loadSuppliers = async () => { try { suppliers.value = await call("supplier_names"); } catch { suppliers.value = []; } };
    // a supplier not on the list yet: add it by name without leaving the purchase
    const quickSupplier = async () => { const n = await ask("مورد جديد", { input: "اسم المورد", ok: "إضافة المورد" }); if (!n) return;
      try { const r = await call("save_supplier", { data: JSON.stringify({ supplier_name: n }) }, true); await loadSuppliers();
        const hit = suppliers.value.find((x) => x.name === (r?.name || r) || x.supplier_name === n); if (hit) sheet.value.supplier = hit.name; toast("أُضيف المورد"); }
      catch (e) { err.value = e.message; } };
    const open = async (kind, item) => {
      err.value = null;
      const c = item?.cfg || {};
      const sec = item ? secOf(item) : way.value !== "all" ? way.value : "";
      sheet.value = { kind, item, section: sec, name: item?.item_name || "", way: item ? wayOf(item) : (sections.value.find((x) => x.name === sec)?.way || "roll"), uom: item?.uom || "ورقة", min_qty: item?.safety_stock || 0,
        width: c.width || "", length: c.length || "", print_grade: c.print_grade || "", pack: c.pack || "", color: c.color || "", ptype: c.kind || "", gsm: c.gsm || "", size: c.size || "", autoName: !item, min_n: item ? +((item.safety_stock || 0) / (c.pack_qty > 0 ? c.pack_qty : 1)).toFixed(2) || "" : "", pack_qty: c.pack_qty || "", waste: c.waste || "",
        qty: "", n: "", price: "", rate: "", supplier: "", order: "", note: "", issueReason: "", bill: "", by: "pack", open_n: "", open_price: "", closed: "", part: null, measured: "",
        len: item && c.width > 0 ? +(item.qty / c.width).toFixed(2) : "", len0: item && c.width > 0 ? +(item.qty / c.width).toFixed(2) : "", packs: item && c.pack_qty > 0 ? Math.floor(item.qty / c.pack_qty) : "", loose: item && c.pack_qty > 0 ? +(item.qty % c.pack_qty).toFixed(3) : "" };
      if (kind === "buy") loadSuppliers();
    };
    const testPresses = computed(() => (s.data?.ink_presses || []).filter(p =>
      p.kind === "roll" && !p.archived && p.width_mm >= Math.round((sheet.value?.item?.cfg?.width || 0)*1000000)/1000));
    const reminderDays = ref(store.get("nasaq.test.days") ?? 3);
    watch(reminderDays, days => store.set("nasaq.test.days",days));
    const reminders = computed(() => (s.data?.ink_presses || []).filter(p => p.kind==="roll" && reminderDays.value && p.idle >= reminderDays.value));
    const testRolls = computed(() => (s.data?.items || []).filter(i => wayOf(i) === "roll"));
    const testCode = ref("");
    watch(selItem, i => { if (i && wayOf(i) === "roll") testCode.value = i.item_code; });
    const testRoll = computed(() => testRolls.value.find(i => i.item_code === testCode.value)
      || (testRolls.value.length === 1 ? testRolls.value[0] : null));
    const testBlock = i => {
      if (!i) return testRolls.value.length ? "اختر خامة الاختبار" : "لا توجد خامات رولو";
      if (!(i.qty > 0)) return "نفد الرصيد";
      if (!canOpen(i) || !(i.cfg.width > 0)) return "راجع عرض اللفّة ومساحتها";
      if (staleClosed(i)) return "حالة اللفّة لا تطابق الرصيد";
      if (!hasOpenStock(i)) return "لا توجد لفّة قيد الاستخدام";
      return "";
    };
    const reviewRoll = i => {
      if (!items.value.includes(i)) { q.value = ""; way.value = "all"; onlyLow.value = false; }
      folded[secOf(i)] = false;
      nextTick(() => {
        selectMaterial(i);
        nextTick(() => document.getElementById("stock-roll-review")?.focus());
      });
    };
    const quickTest = async item => {
      if (!s.data?.can_issue || switching.value || testBlock(item)) return;
      await open("issue",item);
      await issueReasonChanged("printer_test");
      sheet.value.cm = true;
      sheet.value.quick = true;
      nextTick(() => document.getElementById("st-qty")?.focus());
      const recent = testPresses.value.filter(p=>p.last_test?.item_code===item.item_code).sort((a,b)=>a.last_test.days-b.last_test.days)[0];
      if (recent) sheet.value.testPress = recent.id;
    };
    const issueReasons = { order: issueLabels.production, printer_test: issueLabels.test, cleaning: issueLabels.cleaning, damage: issueLabels.damage, manual: issueLabels.manual };
    const issueReasonChanged = async (reason) => {
      const f = sheet.value;
      if (f.issueReason === reason) return;
      Object.assign(f, { issueReason: reason, order: "", qty: "", cm:false, testPress:testPresses.value.length === 1 ? testPresses.value[0].id : "" });
      err.value = null;
      if (reason === "order") {
        orders.value = [];
        try { orders.value = (await call("board2")).cards; }
        catch (e) { if (sheet.value === f && f.issueReason === reason) err.value = e.message; }
      }
    };
    const issueLength = computed(() => ["printer_test","cleaning","damage"].includes(sheet.value?.issueReason) && sheet.value.way === "roll");
    const draw = computed(() => readAmount(sheet.value?.qty) / (sheet.value?.cm ? 100 : 1));
    const issueQty = computed(() => {
      const amount = draw.value;
      return amount > 0 ? amount * (issueLength.value ? (sheet.value.item.cfg?.width || 0) : 1) : 0;
    });
    const rollWarning = computed(() => {
      const f = sheet.value, c = f?.item?.cfg;
      if (f?.kind !== "issue" || f.way !== "roll" || !c?.pack_qty || !c.width) return "";
      const left = f.item.qty - parkedArea(f.item) - (c.closed || 0) * c.pack_qty;
      if (left < -1e-9 || left > c.pack_qty + 1e-9) return "راجع الجرد وعدد اللفّات المغلقة لتحديد الطول المتاح.";
      const available = f.issueReason === "order" && Math.abs(left) < 1e-9 && c.closed ? c.pack_qty : left;
      if (issueQty.value <= available + 1e-9) return "";
      return `المتاح في لفّة واحدة ${num(available / c.width)} م طولي. قسّم الصرف أو افتح لفّة جديدة من المخزون.`;
    });
    const remainingRoll = computed(() => {
      const f = sheet.value, c = f?.item?.cfg;
      if (!issueLength.value || !c?.width || !c.pack_qty || rollWarning.value) return null;
      return Math.max(0, (f.item.qty - parkedArea(f.item) - (c.closed || 0) * c.pack_qty - issueQty.value) / c.width);
    });
    const canIssue = computed(() => {
      const f = sheet.value;
      return !rollWarning.value && f?.issueReason && (!(f.issueReason === "printer_test" && issueLength.value && testPresses.value.length) || !!f.testPress) && (f.issueReason !== "order" || !!f.order) && issueQty.value > 0 && issueQty.value <= f.item.qty + 1e-9;
    });
    const TITLES = { add: "مادة جديدة", edit: "تعديل المادة", buy: "شراء من مورد", issue: "صرف مادة", count: "جرد" };
    watch(() => sheet.value?.way, (w) => {
      const f = sheet.value;
      if (f && w === "count" && !(f.kind === "edit" && wayOf(f.item) === "count") && !countUnits.value.some((x) => x.name === f.uom)) {
        f.uom = countUnits.value[0]?.name || "ورقة";
      }
    });
    // paper: the name follows type, weight and size until the user writes their own
    watch(() => sheet.value && [sheet.value.ptype, sheet.value.gsm, sheet.value.size, sheet.value.way], () => { const f = sheet.value;
      if (!f || !f.autoName || f.way !== "count" || !(f.ptype || f.gsm || f.size)) return;
      f.name = [f.ptype.trim(), n2(f.gsm) ? n2(f.gsm) + " غ" : "", f.size.trim()].filter(Boolean).join(" "); });
    // from settings (or the built-in suggestions until the server sends them)
    const countUnits = computed(() => state.boot.lists?.count_units || COUNT_UNITS.map((name) => ({ name })));
    const packNames = computed(() => state.boot.lists?.pack_names || ["رزمة", "علبة", "كرتونة", "حزمة"].map((name) => ({ name })));
    const kinds = computed(() => state.boot.lists?.paper_kinds || PAPER_KINDS.map((name) => ({ name })));
    const sizes = computed(() => state.boot.lists?.paper_sizes || PAPER_SIZES.map((name) => ({ name })));
    // the alert threshold is typed in rolls / packs / bottles and kept in the stock unit
    const unitPer = () => { const f = sheet.value; return f.way === "roll" ? rollArea.value || 1 : f.way === "count" && n2(f.pack_qty) > 0 ? n2(f.pack_qty) : 1; };
    const minQty = () => +(n2(sheet.value.min_n) * unitPer()).toFixed(4);
    const unitName = computed(() => { const f = sheet.value; if (!f) return ""; return f.way === "roll" ? "لفّة" : f.way === "bottle" ? "قارورة" : f.pack && n2(f.pack_qty) > 0 ? f.pack : f.uom; });
    const n2 = (v) => parseAmount(v ?? "") || 0;
    // buying: by the roll, by the bottle, by the pack or by the unit; the stock always moves in the stock unit
    // what is bought / counted, in the material's own words: rolls and m², bottles, packs and sheets
    const PLURAL = { "ورقة": "الأوراق", "قطعة": "القطع", "علبة": "العلب", "رزمة": "الرزم", "متر طولي": "الأمتار", "لتر": "اللترات", "كرتونة": "الكراتين", "لفّة": "اللفّات", "قارورة": "القارورات", "م²": "الأمتار المربعة" };
    const plural = (w) => PLURAL[w] || "(" + w + ")";
    const pack = computed(() => { const f = sheet.value; if (!f?.item) return null; const c = f.item.cfg || {}, w = wayOf(f.item);
      if (w === "roll" && c.pack_qty > 0) return { name: "لفّة", qty: c.pack_qty };
      if (w === "count" && c.pack_qty > 0) return { name: c.pack || "رزمة", qty: c.pack_qty };
      return null; });
    const unitWord = computed(() => { const u = sheet.value?.item ? stockUnitLabel(sheet.value.item.uom) : ""; return /m²|m2|م2/i.test(u) ? "م²" : u; });
    const per = computed(() => (pack.value && sheet.value?.by !== "unit" ? pack.value.qty : 1));
    const buyWord = computed(() => (pack.value && sheet.value?.by !== "unit" ? pack.value.name : unitWord.value));
    const conv = computed(() => { const f = sheet.value; if (!f) return null; const n = n2(f.n), price = moneyValue(f.price);
      return { stockQty: +(n * per.value).toFixed(9), total: n * price, stockRate: n ? price / per.value : 0 }; });
    // counting: a roll by the length left on it; packs + loose sheets
    const counted = computed(() => {
      const f = sheet.value;
      if (!f?.item || f.kind !== "count") return null;
      if (pack.value) {
        const closed = readAmount(f.closed);
        if (!Number.isInteger(closed) || closed < 0) return null;
        if (f.way === "roll" && f.item.cfg?.width > 0 && f.measured !== "") {
          const length = readAmount(f.measured);
          if (!Number.isFinite(length) || length < 0 || length > f.item.cfg.length) return null;
          return +(parkedArea(f.item) + closed * pack.value.qty + length * f.item.cfg.width).toFixed(9);
        }
        return f.part !== null ? +(parkedArea(f.item) + (closed + f.part) * pack.value.qty).toFixed(9) : null;
      }
      const qty = readAmount(f.qty);
      return Number.isFinite(qty) && qty >= 0 ? qty : null;
    });
    // a new material may arrive with stock already in the workshop: quantity + what it cost, never one without the other
    const opening = computed(() => { const f = sheet.value; if (!f) return { n: 0 };
      const per = f.way === "roll" ? rollArea.value || 0 : f.way === "count" && n2(f.pack_qty) > 0 ? n2(f.pack_qty) : 1;
      const n = n2(f.open_n), price = moneyValue(f.open_price);
      return { n, price, per, qty: +(n * per).toFixed(9), word: f.way === "roll" ? "لفّة" : f.way === "bottle" ? "قارورة" : f.pack && n2(f.pack_qty) > 0 ? f.pack : f.uom }; });
    const rollArea = computed(() => { const f = sheet.value; return f && n2(f.width) > 0 && n2(f.length) > 0 ? +(n2(f.width) * n2(f.length)).toFixed(9) : 0; });
    const submit = async () => {
      const f = sheet.value, code = f.item?.item_code, c = conv.value;
      if (busy.value || (f.kind === "issue" && !canIssue.value)) return;
      busy.value = true; err.value = null;
      try {
        const cfg = JSON.stringify({ width: n2(f.width), length: n2(f.length), print_grade: f.way === "roll" ? f.print_grade.trim() : "", pack: f.way === "roll" ? "لفّة" : f.pack, pack_qty: f.way === "roll" ? rollArea.value : n2(f.pack_qty), waste: n2(f.waste),
          color: f.way === "bottle" ? f.color : "", kind: f.way === "count" ? f.ptype.trim() : "", gsm: f.way === "count" ? n2(f.gsm) : 0, size: f.way === "count" ? f.size.trim() : "", section: f.section || "" });
        if (f.kind === "add" || f.kind === "edit") {
          if (!f.name.trim()) throw new Error("اكتب اسم المادة");
          if (f.way === "count" && isNumericStockUnit(f.uom) && f.uom !== f.item?.uom) throw new Error("اختر اسم وحدة مثل «قطعة» أو «ورقة». تُكتب الكمية في حقلها.");
          if (f.way === "roll" && !(rollArea.value > 0)) throw new Error("اكتب عرض اللفّة وطولها");
          if (f.way === "count" && f.pack && !(n2(f.pack_qty) > 0)) throw new Error("اكتب كم " + f.uom + " في ال" + f.pack);
        }
        if (f.kind === "add") {
          const o = opening.value;
          if (o.n > 0 && !(o.price > 0)) throw new Error("اكتب سعر الشراء للكمية الموجودة، حتى تُحسب تكلفة المخزون");
          const newCode = await call("add_material", { name: f.name, uom: f.uom, min_qty: minQty(), family: f.way, packs: cfg }, true);
          if (o.n > 0) { await call("stock_count", { item_code: newCode, qty: o.qty, rate: +(o.price / o.per).toFixed(6) }, true);
            if (o.per > 1) await call("set_closed_packs", { item_code: newCode, n: Math.floor(o.n) }, true); }
        }
        if (f.kind === "edit") await call("update_material", { item_code: code, name: f.name, min_qty: minQty(), family: f.way, packs: cfg, uom: f.uom }, true);
        if (f.kind === "buy") { if (!(c.stockQty > 0)) throw new Error("اكتب العدد"); if (!(c.total > 0)) throw new Error("اكتب السعر");
          // by the roll / ream: sent in that unit so the value stays exact (2 × 500 = 1,000.00, not 150 × 6.67)
          const byPack = pack.value && f.by !== "unit";
          await call("stock_purchase", byPack ? { item_code: code, qty: n2(f.n), rate: moneyValue(f.price), uom: pack.value.name, supplier: f.supplier, bill_no: f.bill }
            : { item_code: code, qty: c.stockQty, rate: moneyValue(f.price), supplier: f.supplier, bill_no: f.bill }, true); }
        if (f.kind === "issue") await call("stock_issue", {
          item_code: code, expected_roll:f.item.cfg?.roll_id || "", note: f.note, sales_order: f.issueReason === "order" ? f.order : null,
          reason: ["cleaning","damage"].includes(f.issueReason) ? f.issueReason : null,
          printer_test: f.issueReason === "printer_test" ? 1 : 0,
          ...(issueLength.value ? { test_length_m: draw.value, ...(f.issueReason === "printer_test" ? {test_press:f.testPress || null, expected_balance:f.item.qty} : {}) } : { qty: issueQty.value }),
        }, true);
        if (f.kind === "count") {
          if (counted.value === null) throw new Error(pack.value ? "أدخل عدد المغلق واختر كمية المفتوح." : "أدخل الكمية المعدودة.");
          const rate = readAmount(f.rate);
          if (rate !== null && !(rate >= 0)) throw new Error("سعر غير صحيح");
          await call("stock_count", { item_code: code, qty: counted.value, rate, expected_roll:f.item.cfg?.roll_id || "", expected_balance:f.item.qty, closed_packs: pack.value ? readAmount(f.closed) : null }, true);
        }
        sheet.value = null; toast(f.quick ? "سُجّل الاختبار وخُصمت الخامة. لا حاجة للجرد." : "تم الحفظ"); await load(); if (sel.value && code === sel.value) pick(f.item);
      } catch (e) { err.value = e.message; } finally { busy.value = false; }
    };
    const remove = async (i) => {
      if (i.qty > 0) { toast("توجد كمية لهذه المادة في المخزون. إذا كان الشراء مسجّلًا بالخطأ، صحّح فاتورته أولًا.", "error"); return; }
      if (!(await ask(`إيقاف «${i.item_name}»؟ ستختفي من قائمة المواد وتبقى حركاتها في السجل.`, { ok: "إيقاف المادة", danger: true }))) return;
      try { await call("remove_material", { item_code: i.item_code }, true); toast("أُوقفت المادة"); await load(); } catch (e) { toast(e.message, "error"); }
    };
    const stockCorrectionKind = (type) => ({ "Purchase Invoice": "purchase", "Stock Entry": "stock_issue", "Stock Reconciliation": "stock_count" })[type];
    const correctStock = async (movement) => {
      const item = selItem.value;
      const kind = stockCorrectionKind(movement.voucher_type);
      if (!item || !kind) return;
      const result = await correctionReview(kind, movement.voucher_no, { item: kind === "purchase" ? item.item_code : undefined, subject: item.item_name });
      if (result && !result.item && sel.value === item.item_code) await pick(item);
    };
    const MOVE = { "Purchase Invoice": "شراء", "Stock Entry": "صرف", "Stock Reconciliation": "جرد" };
    const useInMontage = (item, anchor) => openMontage({
      label: item.item_name, back: "العودة إلى المخزون", input: { item_code: item.item_code },
    }, anchor);
    return { ...details, dialog, keepDialogFocus, reminders, reminderDays, testPresses, quickTest, testRolls, testRoll, testCode, testBlock, reviewRoll, openLeft, parkedArea, confirmSingleRoll, changeRoll, switching, staleClosed, selectMaterial, useInMontage, moneyValue, setBillDebt, payBillTotal, billDue, validBillPayment, countUnits, packNames, sColor, sections, secOf, sectionValue, lowMatching, groups, folded, tabWay, state, tone, bill, packOf, newBill, billMats, billCatalog, loadBillMats, billStockIn, matNewLine, matCanRemove, matRemoveLine, billItem, billUnit, billTotal, billNet, billTax, billPaid, billDetailsProblem, billProblem, modeLabel, saveBill, quickSupplierBill, closedOf, hasOpenStock, sealedStock, openPct, closing, cycleCalc, confirmClose, packWord, canOpen, openPack, qn, lasts, quickSupplier, unitName, INK_COLORS, kinds, sizes, toast, opening, conv, per, buyWord, rollArea, pack, plural, unitWord, counted, issueLabels, issueReasons, issueReasonChanged, issueLength, issueQty, remainingRoll, rollWarning, canIssue, STOCK_WAYS, COUNT_UNITS, wayOf, way, wayCount, sel, ledger, pick, selItem, subOf, qtySub, fitBottle, bottlePress, fitting, s, load, busy, err, q, sheet, orders, items, low, units, suppliers, open, TITLES, submit, remove, MOVE, money, date, stockUnitLabel, stockCorrectionKind, correctStock, onlyLow, rowMenu, totalValue, level, shortBy, MOVE_TAG, num, go };
  },
  template: `
  <div class="page tb cb workspace-page stock-workspace operations-workspace operations-stock">
    <header class="operations-head">
      <button type="button" class="cl-btn icon ghost operations-back" aria-label="رجوع" @click="$emit('back')"><Icon name="back" :size="19"/></button>
      <div class="ph-title" data-guide-launcher><h1>المخزون</h1></div>
      <dl v-if="s.data" class="workspace-summary" aria-label="ملخص المخزون">
        <div><dt>المواد</dt><dd class="num">{{ s.data.items.length }}</dd></div>
        <div><dt>تحت الحد الأدنى</dt><dd class="num" :class="{bad: low.length}">{{ low.length }}</dd></div>
        <div v-if="s.data.can_value"><dt>قيمة المخزون</dt><dd class="num">{{ money(totalValue) }}</dd></div>
      </dl>
      <div v-if="s.data?.can_buy" class="workspace-actions btn-row">
        <button type="button" class="cl-btn" data-guide-open="stock-new" @click="open('add')"><Icon name="plus" :size="16"/>مادة جديدة</button>
        <button type="button" class="cl-btn primary" data-guide-open="stock-bill" @click="newBill()"><Icon name="plus" :size="16"/>شراء</button></div>
    </header>
    <div class="operations-body">
      <div v-if="s.error" class="alert error operations-error" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
      <div v-else-if="!s.data" class="ws-loading" role="status">جارٍ تحميل المخزون…</div>
      <div v-if="s.data" class="stk stk-grid catalog-grid" :class="{open: selItem, 'detail-open': detailOpen && selItem}">
        <section class="mn-card stk-card catalog-list" ref="catalogList" aria-labelledby="stock-list-title">
          <div class="operations-panel-head"><h2 id="stock-list-title">المواد</h2><div class="stock-results muted">
            <span role="status">{{ items.length }} نتيجة</span>
            <button v-if="q || way !== 'all' || onlyLow" type="button" class="cl-link" @click="q='';way='all';onlyLow=false">مسح الفلاتر</button>
            <span v-if="s.data.can_value && sectionValue !== null">قيمة القسم <b>{{ money(sectionValue) }}</b></span>
          </div></div>
          <section v-if="s.data.can_issue" class="stock-test" aria-label="اختبار الطابعة">
            <div class="stock-test-line">
              <button type="button" class="cl-btn primary" :disabled="switching || !!testBlock(testRoll)" @click="quickTest(testRoll)">اختبار الطابعة · TEST</button>
              <select v-if="testRolls.length > 1" class="input" v-model="testCode" aria-label="خامة الاختبار">
                <option value="">اختر خامة الاختبار</option>
                <option v-for="r in testRolls" :key="r.item_code" :value="r.item_code">{{ r.item_name }} · {{ r.item_code }}</option>
              </select>
              <bdi v-else-if="testRoll">{{ testRoll.item_name }}</bdi>
              <span v-if="testBlock(testRoll)" role="status" class="stock-test-warning">{{ testBlock(testRoll) }}</span>
              <button v-if="testRoll && testBlock(testRoll)" type="button" class="cl-link" @click="reviewRoll(testRoll)">مراجعة اللفّة</button>
              <span v-if="!testBlock(testRoll)">لفّة مفتوحة · متبقي {{ num(openLeft(testRoll) / testRoll.cfg.width) }} م</span>
            </div>
            <small>أدخل طول الاختبار بالسنتيمتر. يُحدّث الرصيد تلقائيًا عند التأكيد، دون جرد يدوي.</small>
          </section>
          <div class="catalog-tools stock-tools">
            <div v-if="s.data.can_issue && s.data.ink_presses?.some(p=>p.kind==='roll')" class="test-reminders"><details><summary>تذكير الاختبار</summary>
              <label>تذكير بعد توقف الطباعة لمدة <select v-model.number="reminderDays"><option :value="3">3 أيام</option><option :value="2">يومين</option><option :value="0">إيقاف</option></select></label>
              <span v-for="p in reminders" :key="p.id">{{ p.name }} · {{ p.idle }} أيام دون طباعة مسجلة
                <button v-if="p.last_test && s.data.items.some(i=>i.item_code===p.last_test.item_code)" class="cl-link" type="button" @click="selectMaterial(s.data.items.find(i=>i.item_code===p.last_test.item_code))">آخر خامة</button>
              </span>
            </details></div>
            <div class="stock-search-row">
              <label class="cl-search"><Icon name="search" :size="16"/><span class="sr-only">بحث في المواد</span><input type="search" v-model="q" placeholder="الاسم أو الرمز أو المجموعة"></label>
              <button type="button" class="cl-btn stock-low-filter" :aria-pressed="onlyLow" :disabled="!onlyLow && !lowMatching.length" @click="onlyLow = !onlyLow">
                <Icon name="alert" :size="15"/>تحت الحد الأدنى <b class="num">{{ lowMatching.length }}</b>
              </button>
            </div>
            <div class="stock-sections" role="group" aria-label="أقسام المخزون">
              <button type="button" :aria-pressed="way === 'all'" @click="way = 'all'">الكل <small>{{ s.data.items.length }}</small></button>
              <button v-for="x in sections" :key="x.name" type="button" :aria-pressed="way === x.name" @click="way = x.name">
                <i class="stk-dot" :style="{background: sColor(x.name)}" aria-hidden="true"></i><span>{{ x.name }}</span><small>{{ wayCount(x.name) }}</small>
              </button>
            </div>
          </div>
          <table class="cl-table stk-table"><thead><tr><th>{{ tabWay === 'bottle' ? 'اللون' : tabWay === 'roll' ? 'اللفّة' : tabWay === 'count' && way === sections[0].name ? 'الورق' : 'المادة' }}</th><th>المتوفر</th><th class="n">الحد الأدنى</th><th v-if="s.data.can_value" class="n">قيمة الرصيد</th><th class="n">الإجراءات</th></tr></thead>
        <tbody><template v-for="(g, gi) in groups" :key="g.name"><tr v-if="g.head && gi > 0" class="stk-gap" aria-hidden="true"><td :colspan="s.data.can_value ? 5 : 4"></td></tr><tr v-if="g.head" class="stk-sec">
          <td :colspan="s.data.can_value ? 5 : 4"><button type="button" class="stock-fold" :aria-expanded="!folded[g.name]" @click="folded[g.name] = !folded[g.name]"><span class="stk-tw" aria-hidden="true">{{ folded[g.name] ? '◂' : '▾' }}</span><i class="stk-dot" :style="{background: sColor(g.name)}" aria-hidden="true"></i><b>{{ g.name }}</b><span class="m">{{ g.items.length }} {{ g.items.length === 1 ? 'مادة' : 'مواد' }}<template v-if="s.data.can_value"> · {{ money(g.items.reduce((a, i) => a + (+i.value || 0), 0)) }}</template></span><span v-if="g.items.some((i) => i.low)" class="stk-sec-low">· {{ g.items.filter((i) => i.low).length }} تحت الحد الأدنى</span></button></td></tr>
          <tr v-if="g.head && !folded[g.name] && !g.items.length" class="stk-none"><td :colspan="s.data.can_value ? 5 : 4">لا مواد في هذا القسم</td></tr>
          <template v-if="!folded[g.name]"><tr v-for="i in g.items" :key="i.item_code" :class="{low: i.low, sel: sel === i.item_code}" class="stk-row stk-item" @click="selectMaterial(i)">
          <td><button type="button" class="catalog-item" :data-item="i.item_code" @click.stop="selectMaterial(i)"><i v-if="i.cfg && i.cfg.color" class="stk-ink" :style="{background: i.cfg.color}"></i>{{ i.item_name }}<span class="stk-how" aria-hidden="true">{{ STOCK_WAYS[wayOf(i)].label }}</span></button><span class="m stk-sub">{{ subOf(i) }}</span></td>
          <td data-caption="المتوفر"><div class="stk-lvl"><span v-if="staleClosed(i)" class="stock-test-warning" aria-hidden="true"><Icon name="alert" :size="16"/></span><span v-else-if="canOpen(i)" class="stk-packs" aria-hidden="true"><i v-for="k in Math.min(6, closedOf(i))" :key="k" class="pk"></i><b v-if="closedOf(i) > 6" class="m">+{{ closedOf(i) - 6 }}</b><i v-if="hasOpenStock(i) || !closedOf(i)" class="pk open"><u :style="{height: openPct(i) + '%'}"></u></i></span>
            <span v-else-if="wayOf(i) === 'bottle'" class="stk-packs" aria-hidden="true"><i v-for="k in Math.min(6, Math.floor(i.qty))" :key="k" class="pk"></i><b v-if="i.qty > 6" class="m">+{{ Math.floor(i.qty) - 6 }}</b><i v-if="!(i.qty >= 1)" class="pk open"></i></span>
            <span v-else class="stk-meter" :class="tone(i)" aria-hidden="true"><i :style="{width: level(i) + '%'}"></i></span><span class="stk-qv"><b class="stk-qty">{{ qn(i, i.qty) }} <small>{{ stockUnitLabel(i.uom) }}</small></b><span v-if="qtySub(i)" class="m stk-pk">{{ qtySub(i) }}</span></span></div></td>
          <td data-caption="الحد الأدنى" class="n"><div class="stock-limit-cell"><span class="m">{{ i.safety_stock ? qn(i, i.safety_stock) + ' ' + stockUnitLabel(i.uom) : '—' }}</span><span v-if="i.low" class="stock-limit-note">تحت الحد الأدنى</span></div></td>
          <td data-caption="القيمة" v-if="s.data.can_value" class="n money">{{ money(i.value) }}</td>
          <td data-actions class="n" @click.stop><div class="btn-row stk-acts">
            <template v-if="wayOf(i) === 'bottle' && s.data.can_issue">
              <select v-if="s.data.ink_presses?.length > 1" class="input ink-press" v-model="bottlePress[i.item_code]" aria-label="ماكينة الحبر">
                <option :value="undefined" disabled>اختر ماكينة</option>
                <option v-for="p in s.data.ink_presses" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
              <button type="button" class="cl-btn sm stk-act" :disabled="fitting || i.qty < 1" @click="fitBottle(i)">ركّبت قارورة</button>
            </template>
            <button v-else-if="wayOf(i) === 'roll' && staleClosed(i)" type="button" class="cl-btn sm" @click="reviewRoll(i)">مراجعة اللفّة</button>
            <button v-else-if="wayOf(i)==='roll' && s.data.can_issue && !testBlock(i)" type="button" class="cl-btn sm" @click="open('issue',i)">صرف</button>
            <button v-else-if="canOpen(i) && s.data.can_issue && s.data.can_close" type="button" class="cl-btn sm stk-act" :disabled="!(i.cfg.closed > 0)" :title="i.cfg.closed > 0 ? 'السابقة انتهت وفتحت جديدة' : 'لا ' + packWord(i) + ' مغلقة مسجّلة'" @click="openPack(i)">انتهت ال{{ packWord(i) }}</button>
            <button v-else-if="s.data.can_issue" type="button" class="cl-btn sm stk-act" @click="i.qty > 0 ? open('issue', i) : toast('لا كمية في المخزون للصرف — سجّل شراءً أولًا', 'error')">صرف</button>
            <button type="button" class="cl-btn sm stk-more-btn" :aria-label="'إجراءات أخرى لـ ' + i.item_name" :aria-expanded="rowMenu === i.item_code" @click.stop="rowMenu = rowMenu === i.item_code ? null : i.item_code">▾</button>
            <div v-if="rowMenu === i.item_code" class="tm-pop stk-more" data-guide-window="stock-actions" @click.stop>
              <button v-if="wayOf(i)==='roll' && s.data.can_issue && s.data.can_close && !testBlock(i) && i.cfg.closed" type="button" class="tm-pop-row" @click="rowMenu=null;openPack(i)">انتهت اللفّة</button>
              <button v-if="state.boot.can.purchase_requests" type="button" class="tm-pop-row" @click="go('/purchase-requests?item=' + encodeURIComponent(i.item_code))">طلب شراء</button>
              <button v-if="s.data.can_buy" type="button" class="tm-pop-row stk-buy" @click="newBill(i)">شراء هذه المادة</button>
              <button v-if="s.data.can_issue && wayOf(i) !== 'bottle' && canOpen(i)" type="button" class="tm-pop-row" @click="rowMenu = null; i.qty > 0 ? open('issue', i) : toast('لا كمية في المخزون للصرف — سجّل شراءً أولًا', 'error')">صرف يدوي</button>
              <button type="button" class="tm-pop-row" @click="rowMenu = null; open('count', i)">جرد</button><template v-if="s.data.can_buy"><button type="button" class="tm-pop-row" @click="rowMenu = null; open('edit', i)">تعديل</button><button type="button" class="tm-pop-row tm3-danger" @click="rowMenu = null; remove(i)">إيقاف المادة</button></template></div></div></td></tr></template></template>
          <tr v-if="!items.length"><td :colspan="s.data.can_value ? 5 : 4" class="muted" style="text-align:center;padding:24px">{{ onlyLow ? 'لا مواد تحت الحد الأدنى.' : s.data.items.length ? 'لا مواد تطابق.' : 'لا مواد بعد. أضف مادة ثم سجّل شراءً أو رصيدها بالجرد.' }}</td></tr></tbody></table></section>
      <aside v-if="selItem" id="stock-roll-review" tabindex="-1" class="mn-card stk-side catalog-detail" aria-labelledby="stock-detail-title">
        <button ref="catalogBack" type="button" class="cl-btn ghost catalog-back" @click="closeDetails">العودة إلى المواد</button>
        <div class="stk-sh"><h2 id="stock-detail-title">{{ selItem.item_name }}</h2><span class="stk-how">{{ STOCK_WAYS[wayOf(selItem)].label }}</span></div>
        <div class="stock-montage-actions">
          <button v-if="state.boot.can.order" type="button" class="cl-btn sm primary" @click="state.sheet={type:'order',fill:{stock:selItem}}">بيع مباشر</button>
          <button v-if="s.data.can_buy" type="button" class="cl-link" @click="open('edit', selItem)">تعديل المادة</button>
          <button v-if="state.boot.can.montage && (selItem.cfg?.width > 0 || selItem.cfg?.size)" type="button" class="cl-btn sm" @click="useInMontage(selItem, $event.currentTarget)"><Icon name="montage" :size="15"/>استخدم في المونتاج</button>
        </div>
        <span v-if="ledger && ledger.last_buy" class="m stk-small">آخر شراء {{ date(ledger.last_buy.posting_date) }}<template v-if="ledger.last_buy.rate != null"> · {{ money(ledger.last_buy.rate) }} لكل {{ ledger.last_buy.conversion_factor > 1 ? stockUnitLabel(ledger.last_buy.uom) : stockUnitLabel(selItem.uom) }}<template v-if="ledger.last_buy.conversion_factor > 1 && ledger.last_buy.stock_rate"> ({{ money(ledger.last_buy.stock_rate) }} لكل {{ stockUnitLabel(selItem.uom) }})</template></template> · {{ ledger.last_buy.supplier_name }}</span>
        <div v-if="canOpen(selItem)" class="stk-big"><span v-if="!staleClosed(selItem)" class="stk-gauge" :class="{sealed: sealedStock(selItem)}" aria-hidden="true"><u :style="{height: (sealedStock(selItem) ? 100 : openPct(selItem)) + '%'}"></u></span>
          <div><b>{{ qn(selItem, selItem.qty) }} {{ stockUnitLabel(selItem.uom) }}</b><span v-if="qtySub(selItem)">{{ qtySub(selItem) }}</span></div></div>
        <div class="roll-rack" v-if="s.data.can_close && wayOf(selItem)==='roll' && selItem.cfg?.closed===1 && !parkedArea(selItem) && selItem.qty>0 && selItem.qty<selItem.cfg.pack_qty">
          <strong>الرصيد أقل من مساحة لفّة كاملة ({{ num(selItem.cfg.pack_qty) }} م²)</strong>
          <p>تحقّق ميدانيًا من وجود لفّة واحدة مفتوحة فقط وراجع حركة الصرف قبل التأكيد. لن يتغيّر الرصيد.</p>
          <button class="cl-btn sm" type="button" :disabled="switching" @click="confirmSingleRoll(selItem)">تأكيد لفّة واحدة مفتوحة دون خصم</button>
        </div>
        <section v-if="wayOf(selItem)==='roll' && canOpen(selItem) && selItem.cfg.width && !staleClosed(selItem)" class="roll-rack" aria-label="اللفّات المفتوحة">
          <div class="rack-current"><strong>{{ hasOpenStock(selItem) ? 'قيد الاستخدام' : 'لا توجد لفّة نشطة' }}</strong><bdi v-if="hasOpenStock(selItem)">{{ selItem.cfg.roll_id || '—' }}</bdi><b>{{ num(openLeft(selItem)/selItem.cfg.width) }} م</b></div>
          <div v-for="(area,id) in selItem.cfg.parked" :key="id">
            <bdi>{{ id }}</bdi><span>{{ num(area/selItem.cfg.width) }} م</span>
            <button v-if="s.data.can_close && s.data.can_issue" type="button" class="cl-btn sm" :disabled="switching" @click="changeRoll(selItem,id)">استخدام</button>
          </div>
          <button v-if="s.data.can_issue && hasOpenStock(selItem)" type="button" class="cl-btn sm" :disabled="switching" @click="quickTest(selItem)">اختبار الطابعة · TEST</button>
          <button v-if="s.data.can_issue && hasOpenStock(selItem)" type="button" class="cl-btn sm primary" :disabled="switching" @click="open('issue',selItem)">صرف من اللفّة المستخدمة</button>
          <button v-if="s.data.can_close && s.data.can_issue && selItem.cfg.closed" type="button" class="cl-btn sm" :disabled="switching" @click="changeRoll(selItem,'new')">{{ hasOpenStock(selItem) ? 'حفظ المتبقي وفتح لفّة جديدة' : 'فتح لفّة جديدة' }}</button>
        </section>
        <div v-if="selItem.low" class="stock-detail-limit"><span class="stock-limit-note">تحت الحد الأدنى</span><span>{{ qn(selItem, selItem.safety_stock) }} {{ stockUnitLabel(selItem.uom) }}</span></div>
        <div class="stk-facts"><div v-if="!canOpen(selItem)"><span>المتوفر</span><b>{{ qn(selItem, selItem.qty) }} {{ stockUnitLabel(selItem.uom) }}</b></div>
          <div><span>يكفي لـ</span><b>{{ ledger && !ledger.error ? lasts(selItem) : '…' }}</b></div>
          <div><span>المصروف هذا الشهر</span><b>{{ ledger && !ledger.error ? qn(selItem, ledger.month_used) + ' ' + stockUnitLabel(selItem.uom) : '…' }}</b></div>
          <div v-if="s.data.can_value"><span>تقييم المخزون لكل {{ stockUnitLabel(selItem.uom) }}</span><b>{{ selItem.qty > 0 ? money(selItem.value / selItem.qty) : '—' }}</b></div>
          <div v-if="s.data.can_value && canOpen(selItem)"><span>تكلفة {{ stockUnitLabel(selItem.uom) }} حسب الاستهلاك</span><b>{{ ledger && ledger.real_cost ? money(ledger.real_cost) : '—' }}</b><span v-if="ledger && !ledger.real_cost">بعد 3 {{ packWord(selItem) }} منتهية موثوقة ({{ ledger.good_cycles || 0 }}/3)</span></div></div>
        <div v-if="ledger && ledger.cycles && ledger.cycles.length" class="stk-opens"><b>ال{{ packWord(selItem) === 'لفّة' ? 'لفّات' : 'رزم' }} المنتهية</b>
          <div v-for="(c, k) in ledger.cycles.slice(0, 6)" :key="k"><span class="m">{{ date(c.closed_on) }}</span><span>خُصم {{ qn(selItem, c.recorded) }} من {{ qn(selItem, c.size) }}</span>
            <span :class="c.coverage < 70 ? 'm' : c.gap / c.size > 0.1 ? 'bad' : 'ok'">{{ c.coverage < 70 ? 'غير موثوقة · فرق ' + qn(selItem, c.gap) : 'تالف ' + Math.round(c.gap / c.size * 100) + '%' }}</span></div></div>
        <div v-if="selItem.cfg && selItem.cfg.opens && selItem.cfg.opens.length && !(ledger && ledger.cycles && ledger.cycles.length)" class="stk-opens"><b>آخر ما فُتح</b>
          <div v-for="(o, k) in selItem.cfg.opens.slice().reverse().slice(0, 5)" :key="k"><span class="m">{{ date(o.date) }}</span><span>{{ packWord(selItem) }} · استُهلكت {{ qn(selItem, o.size) }} {{ stockUnitLabel(selItem.uom) }}</span>
            <span :class="o.gap > 0.01 ? 'bad' : 'm'">{{ o.gap > 0.01 ? 'منها تالف ' + qn(selItem, o.gap) : o.gap < -0.01 ? 'أقل من المسجّل بـ ' + qn(selItem, -o.gap) : 'مطابق' }}</span></div></div>
        <div v-if="!ledger" class="m stk-small">جارٍ التحميل…</div><div v-else-if="ledger.error" class="alert error operations-error" role="alert">{{ ledger.error }} <button type="button" class="cl-btn sm" @click="pick(selItem)">إعادة المحاولة</button></div>
        <table v-else class="cl-table stk-led"><caption>سجل الحركات</caption><thead><tr><th>التاريخ</th><th>الحركة</th><th class="n">الكمية</th><th class="n">الرصيد</th><th v-if="state.boot.role === 'manager'"><span class="sr-only">إجراء</span></th></tr></thead>
          <tbody><tr v-for="(m, k) in ledger.rows" :key="k"><td class="m">{{ date(m.posting_date) }}</td>
            <td><span class="stk-tag" :class="MOVE_TAG[m.voucher_type]">{{ m.printer_test ? 'اختبار طابعة' : issueLabels[m.issue_reason] || MOVE[m.voucher_type] || m.voucher_type }}</span>
              <small v-if="m.roll_id" class="m"><bdi>{{ m.roll_id }}</bdi></small>
              <small v-if="m.draw_length" class="m"> {{ num(m.draw_length) }} م طولي</small>
              <a v-if="m.order" class="cl-link" href="#" @click.prevent="go('/?card=' + encodeURIComponent(m.order))">{{ m.order_title }}</a><span v-else-if="m.note" class="m">{{ m.note }}</span></td>
            <td class="n" dir="ltr" :class="m.voucher_type === 'Stock Reconciliation' ? '' : m.actual_qty < 0 ? 'stk-minus' : 'stk-plus'">{{ (m.actual_qty < 0 ? '−' : '+') + qn(selItem, Math.abs(m.actual_qty)) }}</td><td class="n">{{ qn(selItem, m.qty_after_transaction) }}</td>
            <td v-if="state.boot.role === 'manager'"><button v-if="stockCorrectionKind(m.voucher_type)" type="button" class="cl-link" :aria-label="'تصحيح ' + m.voucher_no" @click="correctStock(m)">تصحيح</button></td></tr>
            <tr v-if="!ledger.rows.length"><td :colspan="state.boot.role === 'manager' ? 5 : 4" class="m" style="text-align:center">لا حركات بعد.</td></tr></tbody></table>
      </aside></div>

    </div>
    <Teleport to="body">
    <div v-if="bill" class="overlay" @keydown.tab="keepDialogFocus" @click.self="!bill.busy && (bill = null)" @keydown.esc.stop="!bill.busy && (bill = null)" role="dialog" aria-modal="true" aria-labelledby="stock-bill-title"><form ref="dialog" class="sheet form2 aligned-form dialog-surface operations-dialog operations-bill" @submit.prevent="saveBill"><div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="invoice" :size="19"/></span><h2 id="stock-bill-title">شراء من مورد</h2><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" :disabled="bill.busy" @click="bill = null"><Icon name="x" :size="18"/></button></div>
      <div v-if="bill.err" class="alert error" role="alert">{{ bill.err }}</div>
      <div class="stk-g3 bill-identity"><div class="field"><label for="bl-s">المورد *</label><select id="bl-s" class="input" v-model="bill.supplier" required><option value="" disabled>{{ suppliers.length ? 'اختر المورد' : 'لا موردين بعد' }}</option><option v-for="x in suppliers" :key="x.name" :value="x.name">{{ x.supplier_name }}</option></select>
          <button type="button" class="cl-link" style="align-self:flex-start;font-size:12px" @click="quickSupplierBill">+ مورد جديد</button></div>
        <div class="field"><label for="bl-n">رقم الفاتورة أو البون (اختياري)</label><input id="bl-n" class="input" v-model="bill.bill_no" dir="ltr"></div>
        <div class="field"><label for="bl-d">التاريخ *</label><input id="bl-d" class="input" type="date" v-model="bill.date" required></div></div>
      <div v-if="billCatalog==='error'" class="alert error" role="alert">تعذّر تحميل قائمة المواد.<button type="button" class="cl-link" @click="loadBillMats">إعادة المحاولة</button></div>
      <h3 class="bill-section">مواد الشراء <small>أدخل سعر الوحدة دون الرسم</small></h3>
      <div v-for="(l, k) in bill.lines" :key="k" class="field sp-mat"><span class="label">المادة {{ bill.lines.length > 1 ? k + 1 : '' }} *</span>
        <MatLine :line="l" :mats="billMats" :supplier="bill.supplier" :require-price-entry="true" :removable="matCanRemove(bill.lines, l)" :reload="loadBillMats" @remove="matRemoveLine(bill.lines, k)" /></div>
      <div class="field"><span class="label"></span><div class="sp-mat-links"><button type="button" class="cl-link" @click="bill.lines.push(matNewLine())">+ إضافة بند</button><button type="button" class="cl-link" @click="bill.lines.push(matNewLine({ create: { name: '', way: 'count', unit: 'قطعة', width: '', length: '', busy: false } }))">+ تعريف مادة جديدة</button></div></div>
      <div class="field"><span class="label">TVA كما تظهر في فاتورة المورد *</span><div class="pay-methods three-options" role="group" aria-label="TVA على فاتورة المورد"><button v-for="t in [0, 9, 19]" :key="t" type="button" :aria-pressed="bill.tva === t" @click="bill.tva = t">{{ t ? t + '%' : 'بلا' }}</button></div></div>
      <div class="field pay-account"><span class="label" id="bill-summary">ملخّص الفاتورة</span>
        <dl class="pay-summary" aria-labelledby="bill-summary">
          <template v-if="+bill.tva"><div><dt>خارج الرسم</dt><dd>{{ money(billNet) }}</dd></div><div><dt>TVA {{ bill.tva }}%</dt><dd>{{ money(billTax) }}</dd></div></template>
          <div class="pay-result"><dt>{{ +bill.tva ? 'المجموع مع الرسم' : 'المجموع' }}</dt><dd>{{ money(billTotal) }}</dd></div>
        </dl>
      </div>
      <div v-if="billStockIn.length" class="field"><span class="label">يدخل المخزون عند التسجيل</span><div class="sp-in"><ul><li v-for="x in billStockIn" :key="x.key"><b dir="auto">{{ x.name }}</b><span><bdi dir="ltr">{{ x.add }}</bdi> {{ x.unit }}<template v-if="x.equivalent"> ({{ x.equivalent }})</template></span></li></ul></div></div>
      <h3 class="bill-section">الدفع للمورد</h3>
      <div class="stk-pay">
        <div class="bill-shortcuts">
          <button type="button" class="cl-btn" :disabled="bill.busy || !!billDetailsProblem" @click="payBillTotal">دفع كامل المبلغ</button>
          <button type="button" class="cl-btn" :aria-pressed="billPaid===0" :disabled="bill.busy" @click="setBillDebt">آجل</button>
        </div><div class="stk-g3"><div class="field"><label for="bl-p">دفعت الآن *</label><div class="stk-suf"><input data-amount inputmode="text" id="bl-p" class="input" v-model="bill.paid"><em>دج</em></div></div>
          <div v-if="billPaid>0" class="field"><span class="label">طريقة الدفع *</span><div class="pay-methods" role="group" aria-label="طريقة الدفع"><button v-for="m in state.boot.modes.filter((x) => x.value !== 'Cheque')" :key="m.value" type="button" :aria-pressed="billPaid > 0 && bill.mode === m.value" :disabled="!(billPaid > 0)" @click="bill.mode = m.value">{{ m.label }}</button></div></div></div>
        <div v-if="!billDetailsProblem && validBillPayment" class="field"><span class="label">أثر الدفع</span><p class="stk-payres"><template v-if="billPaid > 0">يخرج <b>{{ money(billPaid) }}</b><template v-if="bill.mode"> ({{ modeLabel(bill.mode) }})</template></template><template v-else>لا يخرج شيء الآن</template>
          <template v-if="billDue > 0"> · يبقى دين للمورد <b class="warn">{{ money(billDue) }}</b></template><template v-else-if="billPaid > 0 && billDue === 0"> · لا يبقى دين</template></p></div>
        <div v-if="!billDetailsProblem && validBillPayment && billDue > 0" class="field"><label for="bl-due">يُدفع قبل (اختياري)</label><input id="bl-due" class="input" type="date" v-model="bill.due"></div></div>
      <div class="sh-foot bill-actions">
        <span id="bl-problem" role="status">{{ billProblem || ('الإجمالي ' + money(billTotal)) }}</span><button type="submit" class="cl-btn primary" :disabled="bill.busy || !!billProblem" :aria-describedby="billProblem ? 'bl-problem' : null">{{ bill.busy ? 'جارٍ التسجيل…' : 'تسجيل الشراء' }}</button><button type="button" class="cl-btn" :disabled="bill.busy" @click="bill = null">إلغاء</button></div>
    </form></div>

    <div v-if="closing" class="overlay" @keydown.tab="keepDialogFocus" @click.self="!closing.busy && (closing = null)" @keydown.esc.stop="!closing.busy && (closing = null)" role="dialog" aria-modal="true" aria-labelledby="stock-cycle-title"><form ref="dialog" class="sheet form2 aligned-form dialog-surface operations-dialog" @submit.prevent="confirmClose"><div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="box" :size="19"/></span><div><h2 id="stock-cycle-title">انتهت {{ closing.d ? closing.d.pack : '' }} — {{ closing.item.item_name }}</h2>
        <span v-if="closing.d" class="muted">من {{ date(closing.d.since) }} إلى اليوم. فتحت الجديدة؟ هذه نتيجة المنتهية:</span></div><button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="closing = null" :disabled="closing.busy"><Icon name="x" :size="18"/></button></div>
      <div v-if="closing.err" class="alert error">{{ closing.err }}</div>
      <div v-if="!closing.d && !closing.err" class="muted">جارٍ الحساب…</div>
      <template v-if="closing.d && cycleCalc">
        <div class="stk-res"><div><span>سعة العبوة</span><b>{{ qn(closing.item, closing.d.size) }} {{ stockUnitLabel(closing.item.uom) }}</b></div><div><span>صرف مسجّل ومحدّد</span><b>{{ qn(closing.item, cycleCalc.rec) }}</b></div>
          <div v-if="cycleCalc.waste >= 0"><span>فرق سيُخصم عند الفتح</span><b :class="cycleCalc.pct > 10 ? 'bad' : 'ok'">{{ qn(closing.item, cycleCalc.waste) }} · {{ Math.round(cycleCalc.pct) }}%</b></div>
          <div v-else><span>خُصم أكثر من العبوة</span><b class="warn">{{ qn(closing.item, -cycleCalc.waste) }}</b><small class="m">راجع الكميات المخصومة: ربما خُصم طلب مرتين أو بكمية أكبر</small></div></div>
        <template v-if="closing.d.candidates.length"><b class="stk-q">طلبات طُبعت ولم تُخصم بعد؟ علّمها لتُحسب على هذه ال{{ closing.d.pack }}:</b>
          <label v-for="x in closing.d.candidates" :key="x.order" class="stk-ord"><input type="checkbox" v-model="x.on"><span>{{ x.title }}</span><span class="spacer"></span><input class="input" inputmode="decimal" :value="x.qty" readonly :aria-label="'كمية ' + x.title"><em>{{ stockUnitLabel(closing.item.uom) }}</em></label></template>
        <p class="stk-cov">التغطية <b :class="cycleCalc.cov >= 70 ? 'ok' : 'bad'">{{ Math.round(cycleCalc.cov) }}% · {{ cycleCalc.cov >= 70 ? 'موثوقة' : 'غير موثوقة — لن تدخل في التكلفة الحقيقية' }}</b></p>
        <p v-if="!(closing.d.closed > 0)" class="alert warn">لا {{ closing.d.pack }} مغلقة مسجّلة. صحّح العدد من «جرد» أو سجّل شراءً أولًا.</p></template>
      <div class="sh-foot"><button type="submit" class="cl-btn primary" :disabled="!closing.d || closing.busy || cycleCalc.waste < 0 || !(closing.d.closed > 0)">تأكيد — فتحت الجديدة</button><button type="button" class="cl-btn" @click="closing = null" :disabled="closing.busy">إلغاء</button></div>
    </form></div>
    <div v-if="sheet" class="overlay" @keydown.tab="keepDialogFocus" @click.self="!busy && (sheet = null)" @keydown.esc.stop="!busy && (sheet = null)" role="dialog" aria-modal="true" aria-labelledby="stock-editor-title">
      <form v-if="sheet.quick" ref="dialog" class="dialog-surface test-editor" @submit.prevent="submit">
        <header><div><h2 id="stock-editor-title">اختبار الطابعة · TEST</h2><bdi>{{ sheet.item.item_name }}</bdi></div>
          <button class="cl-btn icon ghost" type="button" aria-label="إغلاق" :disabled="busy" @click="sheet=null"><Icon name="x"/></button>
        </header>
        <fieldset :disabled="busy">
          <label v-if="testPresses.length > 1">الطابعة<select class="input" v-model="sheet.testPress" required><option disabled value="">اختر الطابعة</option><option v-for="p in testPresses" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
          <div class="test-meta"><b>{{ testPresses[0] ? (testPresses.find(p=>p.id===sheet.testPress)?.name || 'اختر طابعة') : 'تسجيل دون ماكينة متوافقة' }}</b><span>عرض اللفّة {{ num(sheet.item.cfg.width) }} م</span></div>
          <label for="st-qty">كم سحبْت من اللفّة؟</label>
          <div class="test-length"><input id="st-qty" class="input" dir="ltr" inputmode="decimal" placeholder="0" data-amount v-model="sheet.qty" required><span>سم</span>
            <button v-for="n in [10,15,20,30]" :key="n" type="button" class="cl-btn" :aria-pressed="+sheet.qty===n" @click="sheet.qty=n">{{ n }} سم</button>
          </div>
          <small>احسب الفراغات ضمن الطول. لا تُدخل ما سبق خصمه بالجرد أو الصرف.</small>
          <p v-if="rollWarning || err" class="alert error" role="alert">{{ err || rollWarning }}</p>
          <div v-else class="test-preview" role="status">
            <div>مساحة الخصم<b>{{ num(issueQty || 0) }} م²</b></div>
            <div v-if="s.data.can_value">تكلفة تقديرية<b>{{ sheet.item.value > 0 ? money((issueQty || 0)*sheet.item.value/sheet.item.qty) : '—' }}</b></div>
            <div>المتبقي في اللفّة<b>{{ num(remainingRoll ?? (openLeft(sheet.item)/sheet.item.cfg.width)) }} م</b></div>
          </div>
          <label for="test-note">ملاحظة اختيارية</label><input class="input" id="test-note" v-model="sheet.note" maxlength="140">
        </fieldset>
        <footer><button type="submit" class="cl-btn primary" :disabled="busy || !canIssue">{{ busy ? 'جارٍ التسجيل…' : 'تسجيل الاختبار وخصم الخامة' }}</button>
        <button type="button" class="cl-btn" :disabled="busy" @click="sheet=null">إلغاء</button></footer>
      </form>
      <form v-else ref="dialog" class="sheet form2 aligned-form dialog-surface operations-dialog" @submit.prevent="submit">
      <div class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="box" :size="19"/></span>
        <div class="stock-editor-heading"><h2 id="stock-editor-title">{{ TITLES[sheet.kind] }}</h2><small v-if="sheet.item" class="muted"><bdi>{{ sheet.item.item_name }}</bdi></small></div>
        <button type="button" class="cl-btn icon ghost f2-x" aria-label="إغلاق" @click="sheet = null" :disabled="busy"><Icon name="x" :size="18"/></button>
      </div>
      <div v-if="err" class="alert error">{{ err }}</div>
      <template v-if="sheet.kind === 'add' || sheet.kind === 'edit'">
        <div class="field"><span class="label">نوع المادة</span><div class="pay-methods three-options" role="group" aria-label="نوع المادة"><button v-for="(w, k) in STOCK_WAYS" :key="k" type="button" :aria-pressed="sheet.way === k" :disabled="sheet.kind === 'edit' && sheet.item.has_moves && sheet.way !== k" @click="sheet.way = k">{{ k === 'roll' ? 'لفّة' : k === 'bottle' ? 'قارورة حبر' : 'ورق / قطع' }}</button></div></div>
        <p v-if="sheet.kind === 'edit' && sheet.item.has_moves" class="alert info stk-unit-note">وحدة التخزين مرتبطة بحركات مسجّلة. إذا سُجّل الشراء بالخطأ، افتح «تصحيح» بجانب حركة الشراء أو «تصحيح فاتورة المورد» من صفحة المورد لمراجعة أثر الفاتورة ودفعتها.</p>
        <div class="field"><label>القسم</label><ListPicker v-model="sheet.section" :list="sections" list-key="stock_sections" empty-label="تلقائي حسب النوع" noun="قسم" title="أقسام المخزون" with-way with-color/></div>
        <template v-if="sheet.way === 'count'"><div class="stk-row3"><div class="field"><label>النوع</label><ListPicker v-model="sheet.ptype" :list="kinds" list-key="paper_kinds" noun="نوع" title="أنواع الورق" placeholder="اختر النوع"/></div>
          <div class="field"><label for="st-g">الوزن غ</label><input id="st-g" class="input" inputmode="decimal" v-model="sheet.gsm" placeholder="135"></div>
          <div class="field"><label>المقاس</label><ListPicker v-model="sheet.size" :list="sizes" list-key="paper_sizes" noun="مقاس" title="مقاسات الورق" placeholder="اختر المقاس"/></div></div></template>
        <div class="field"><label for="st-name">الاسم</label><input id="st-name" class="input" autocomplete="off" v-model="sheet.name" :placeholder="sheet.way === 'roll' ? 'Bâche 440g 1.05' : sheet.way === 'bottle' ? 'حبر Magenta' : 'كوشيه 135 غ A3'" @input="sheet.autoName = false"></div>
        <div v-if="sheet.way === 'roll'" class="stk-g3">
          <div class="field"><label for="st-w">العرض</label><div class="stk-suf"><input id="st-w" class="input" inputmode="decimal" v-model="sheet.width"><em>م</em></div></div>
          <div class="field"><label for="st-l">الطول</label><div class="stk-suf"><input id="st-l" class="input" inputmode="decimal" v-model="sheet.length"><em>م</em></div></div>
          <div class="field"><label>المساحة</label><div class="stk-ro">{{ rollArea ? num(rollArea) + ' م²' : '—' }}</div></div></div>
        <div v-if="sheet.way === 'roll'" class="field"><label for="st-grade">خامة المونتاج</label><div><input id="st-grade" class="input" v-model="sheet.print_grade" maxlength="80" placeholder="مثال: باش مطفي 440 غ" aria-describedby="st-grade-help"><span id="st-grade-help" class="muted">استعمل الاسم نفسه للفّات المتكافئة في الخامة والجودة.</span></div></div>
        <div v-if="sheet.way === 'bottle'" class="field"><label>اللون</label><div class="stk-colors" role="group" aria-label="اللون">
          <button v-for="c in INK_COLORS" :key="c[1]" type="button" class="stk-sw" :style="{background: c[1]}" :title="c[0]" :aria-label="c[0]" :aria-pressed="(sheet.color || '').toLowerCase() === c[1].toLowerCase()" @click="sheet.color = c[1]; if (sheet.autoName || !sheet.name) { sheet.name = 'حبر ' + c[0]; sheet.autoName = true; }"></button>
          <label class="stk-sw stk-custom" title="لون آخر"><input type="color" :value="sheet.color || '#888888'" aria-label="لون آخر" @input="sheet.color = $event.target.value">+</label></div></div>
        <div v-if="sheet.way === 'count'" class="stk-g3">
          <div class="field"><label for="st-u">يُعدّ بـ</label><ListPicker v-model="sheet.uom" :list="countUnits" list-key="count_units" noun="وحدة" title="وحدات العدّ" :disabled="sheet.kind === 'edit' && sheet.item.has_moves"/></div>
          <div class="field"><label for="st-pk">يُشترى بـ</label><ListPicker v-model="sheet.pack" :list="packNames" list-key="pack_names" noun="وحدة شراء" title="وحدات الشراء" empty-label="بالواحدة"/></div>
          <div class="field"><label for="st-pq">في ال{{ sheet.pack || 'واحدة' }}</label><div class="stk-suf"><input id="st-pq" class="input" inputmode="decimal" v-model="sheet.pack_qty" placeholder="500" :disabled="!sheet.pack"><em>{{ sheet.uom }}</em></div></div></div>
        <div class="stk-g3">
          <div class="field stk-span2"><label for="st-mn">نبّهني إذا بقي أقل من</label><div class="stk-suf"><input id="st-mn" class="input" inputmode="decimal" v-model="sheet.min_n" placeholder="0"><em>{{ unitName }}</em></div></div>
          <div v-if="sheet.way === 'roll'" class="field"><label for="st-ws">التالف</label><div class="stk-suf"><input id="st-ws" class="input" inputmode="decimal" v-model="sheet.waste" placeholder="5"><em>%</em></div></div></div>
        <div v-if="sheet.kind === 'add'" class="stk-have"><b class="stk-have-t">عندي الآن <span class="m">(اختياري)</span></b>
          <div class="stk-g3">
            <div class="field"><label for="st-on">العدد</label><div class="stk-suf"><input id="st-on" class="input" inputmode="decimal" v-model="sheet.open_n" placeholder="0"><em>{{ unitName }}</em></div></div>
            <div class="field"><label for="st-op">سعر ال{{ unitName }}</label><div class="stk-suf"><input data-amount inputmode="text" id="st-op" class="input" v-model="sheet.open_price" :disabled="!opening.n"><em>دج</em></div></div>
            <div class="field"><label>القيمة</label><div class="stk-ro">{{ opening.n && opening.price ? money(opening.n * opening.price) : '—' }}</div></div></div></div>
      </template>
      <template v-else-if="sheet.kind === 'buy'">
        <div v-if="wayOf(sheet.item) === 'roll' && !pack" class="alert warn stk-fix">لم يُحدَّد عرض اللفّة وطولها لهذه المادة. <button type="button" class="cl-link" @click="open('edit', sheet.item)">أكملها الآن</button> لتشتري باللفّة.</div>
        <div v-if="pack" class="field"><span class="label">الشراء بـ</span><div class="pay-methods" role="group" aria-label="الشراء بـ"><button type="button" :aria-pressed="sheet.by !== 'unit'" @click="sheet.by = 'pack'">ب{{ pack.name === 'لفّة' ? 'اللفّة' : 'ال' + pack.name }} ({{ num(pack.qty) }} {{ unitWord }})</button><button type="button" :aria-pressed="sheet.by === 'unit'" @click="sheet.by = 'unit'">ب{{ unitWord === 'م²' ? 'المتر المربع' : 'ال' + unitWord }}</button></div></div>
        <div class="stk-row2"><div class="field"><label for="st-n">عدد {{ plural(buyWord) }}</label><input id="st-n" class="input" inputmode="decimal" v-model="sheet.n"></div>
          <div class="field"><label for="st-p">سعر {{ buyWord === 'م²' ? 'المتر المربع' : buyWord === 'لفّة' ? 'اللفّة' : 'ال' + buyWord }} (دج)</label><input data-amount inputmode="text" id="st-p" class="input" v-model="sheet.price"></div></div>
        <div v-if="conv && conv.stockQty" class="stk-calc">يُضاف <b>{{ num(conv.stockQty) }} {{ unitWord }}</b><template v-if="per !== 1"> ({{ num(+sheet.n || 0) }} × {{ num(per) }})</template><template v-if="conv.total"><template v-if="per !== 1"> · سعر {{ unitWord }} <b>{{ money(conv.stockRate) }}</b></template> · المجموع <b>{{ money(conv.total) }}</b></template></div>
        <div class="field"><label for="st-sup">المورد</label><select id="st-sup" class="input" v-model="sheet.supplier"><option value="" disabled>{{ suppliers.length ? 'اختر المورد' : 'لا موردين بعد' }}</option><option v-for="x in suppliers" :key="x.name" :value="x.name">{{ x.supplier_name }}</option></select>
          <button type="button" class="cl-link" style="align-self:flex-start" @click="quickSupplier">+ مورد جديد</button></div>
        <div class="field"><label for="st-bill">رقم فاتورة المورد (اختياري)</label><input id="st-bill" class="input" v-model="sheet.bill"></div></template>
      <template v-else-if="sheet.kind === 'issue'">
        <div class="field"><span class="label">سبب الصرف</span><div class="pay-methods three-options" role="group" aria-label="سبب الصرف">
          <button v-for="(label, reason) in issueReasons" :key="reason" type="button" :aria-pressed="sheet.issueReason === reason" :disabled="busy" @click="issueReasonChanged(reason)">{{ label }}</button>
        </div></div>
        <template v-if="sheet.issueReason">
          <div v-if="sheet.issueReason === 'order'" class="field"><label for="st-order">الطلب</label><select id="st-order" class="input" v-model="sheet.order" :disabled="busy"><option value="" disabled>اختر الطلب</option><option v-for="o in orders" :key="o.name" :value="o.name">{{ o.title || o.name }}</option></select></div>
          <div v-if="sheet.issueReason==='printer_test' && issueLength" class="field">
            <strong>تسجيل استهلاك اختبار الطابعة · TEST</strong>
            <small>أدخل الطول المسحوب فعليًا بعرض اللفّة. هذه العملية تخصم الخامة ولا ترسل أمر طباعة.</small>
            <label v-if="testPresses.length">الماكينة<select class="input" v-model="sheet.testPress" required>
              <option disabled value="">اختر الماكينة</option><option v-for="p in testPresses" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select></label>
            <small v-else>سيُسجّل الاختبار دون ماكينة لعدم وجود ماكينة متوافقة.</small>
            <div class="btn-row"><button v-for="cm in [10,15,20,30]" type="button" class="cl-btn sm" @click="sheet.qty=sheet.cm ? cm : cm/100">{{ cm }} سم</button></div>
            <template v-for="p in testPresses" :key="p.id">
              <button v-if="p.id===sheet.testPress && p.last_test?.length_m" type="button" class="cl-link" @click="sheet.qty=+(p.last_test.length_m*(sheet.cm ? 100 : 1)).toFixed(6)">آخر اختبار قبل {{ p.last_test.days }} يوم · استخدام {{ num(p.last_test.length_m*100) }} سم</button>
            </template>
            <small>أدخل كامل السحب بما فيه الفراغات.</small>
          </div>
          <div class="field"><label for="st-qty">{{ sheet.cm ? 'الطول المسحوب (سم)' : issueLength ? 'الطول المسحوب (م)' : 'الكمية (' + unitWord + ')' }}</label><div>
            <input id="st-qty" class="input" data-amount inputmode="text" v-model="sheet.qty" :disabled="busy || (issueLength && !sheet.item.cfg?.width)" aria-describedby="st-issue-balance">
            <small id="st-issue-balance" class="muted"><template v-if="sheet.way==='roll' && sheet.item.cfg?.width && canOpen(sheet.item) && !staleClosed(sheet.item)">المستخدمة <bdi>{{ sheet.item.cfg.roll_id }}</bdi> · {{ num(openLeft(sheet.item)/sheet.item.cfg.width) }} م · </template>المتوفر {{ num(sheet.item.qty) }} {{ unitWord }}<template v-if="issueLength && sheet.item.cfg?.width"> · عرض اللفّة {{ num(sheet.item.cfg.width) }} م</template></small>
          </div></div>
          <p v-if="issueLength && !sheet.item.cfg?.width" class="alert warn stk-unit-note">اضبط عرض اللفّة في بيانات المادة أولًا.</p>
          <div v-if="issueQty > 0" class="stk-calc" role="status">
            <template v-if="issueQty > sheet.item.qty + 1e-9">الكمية تتجاوز الرصيد المتوفر.</template>
            <template v-else-if="rollWarning">{{ rollWarning }}</template>
            <template v-else><template v-if="sheet.issueReason==='printer_test' && sheet.item.value > 0">تكلفة الخامة ≈ {{ money(issueQty * sheet.item.value / sheet.item.qty) }} · </template>يُخصم <b>{{ num(issueQty) }} {{ unitWord }}</b> · يبقى في المخزون {{ num(Math.max(0, sheet.item.qty - issueQty)) }} {{ unitWord }}<template v-if="remainingRoll != null"> · المتبقي في اللفّة المفتوحة <b>{{ num(remainingRoll) }} م</b></template></template>
          </div>
          <div class="field"><label for="st-note">ملاحظة (اختيارية)</label><input id="st-note" class="input" v-model="sheet.note" maxlength="140" :disabled="busy" :placeholder="sheet.issueReason === 'printer_test' ? 'مثلًا: اسم الطابعة أو سبب الاختبار' : ''"></div>
        </template>
      </template>
      <template v-else>
        <p v-if="sheet.kind === 'count'" class="alert info stk-unit-note">أدخل ما وجدته فعليًا في المخزن. لإلغاء شراء مسجّل بالخطأ، افتح «تصحيح» بجانب حركة الشراء.</p>
        <template v-if="sheet.kind === 'count' && pack">
          <div class="stk-g3"><div class="field"><label for="st-cl">{{ plural(pack.name) }} المغلقة</label><div class="stk-suf"><input id="st-cl" class="input" inputmode="numeric" v-model="sheet.closed"><em>{{ pack.name }}</em></div></div>
            <div class="field stk-span2"><span class="label">المفتوحة تقريبًا</span><div class="pay-methods" role="group" aria-label="المفتوحة"><button v-for="x in [[0, 'لا شيء'], [0.25, 'ربع'], [0.5, 'نصف'], [0.75, 'ثلاثة أرباع'], [1, 'كاملة']]" :key="x[0]" type="button" :aria-pressed="sheet.part === x[0]" @click="sheet.part = x[0]; sheet.measured = ''">{{ x[1] }}</button></div></div></div>
          <div v-if="sheet.way === 'roll' && sheet.item.cfg.width > 0" class="field">
            <label for="st-measured">أو أدخل طول اللفّة المفتوحة بالمتر</label>
            <input id="st-measured" class="input" inputmode="decimal" v-model="sheet.measured" @input="sheet.part = null" aria-describedby="st-measured-note">
            <small id="st-measured-note">من 0 إلى {{ qn(sheet.item, sheet.item.cfg.length) }} م دون اللفّات المغلقة. <template v-if="parkedArea(sheet.item)">تُضاف المحفوظة تلقائيًا ({{ num(parkedArea(sheet.item)) }} م²).</template></small>
          </div>
          <div v-if="counted !== null" class="stk-calc">الرصيد يصبح <b> {{ qn(sheet.item, counted) }} {{ unitWord }}</b> · كان {{ qn(sheet.item, sheet.item.qty) }}</div></template>
        <div v-else class="field"><label for="st-qty">{{ sheet.kind === 'count' ? 'الكمية الموجودة الآن' : 'الكمية' }} ({{ unitWord }})</label><input id="st-qty" class="input" inputmode="decimal" v-model="sheet.qty">
          <span class="m">{{ sheet.kind === 'count' ? 'كان ' + num(sheet.item.qty) : 'المتوفر ' + num(sheet.item.qty) }}</span></div>
        <div v-if="sheet.kind === 'count' && !sheet.item.has_moves" class="field"><label for="st-rate">سعر {{ unitWord === 'م²' ? 'المتر المربع' : 'ال' + unitWord }} (دج)<span class="hint"> — مطلوب للرصيد الأول فقط</span></label><input data-amount inputmode="text" id="st-rate" class="input" v-model="sheet.rate"></div>
      </template>
      <div class="sh-foot"><button type="submit" class="cl-btn primary" :disabled="busy || (sheet.kind === 'count' && counted === null) || (sheet.kind === 'issue' && !canIssue)">{{ sheet.kind === 'issue' ? (sheet.issueReason === 'printer_test' ? 'تأكيد الاختبار وخصم الخامة' : 'تسجيل الصرف') : 'حفظ' }}</button><button type="button" class="cl-btn" @click="sheet = null" :disabled="busy">إلغاء</button></div>
    </form></div>
    </Teleport>
  </div>`,
};

// ------------------------------------------------------------------ in-app confirmation (instead of the browser's grey box)
// ask("title\nbody") → Promise<boolean>. The button says the act itself (حذف، سلّم الآن، أرجعه…).
// figures shown before delivering: what the invoice will carry and what stays on the customer
const deliveryRows = (total, paid) => (!(+total > 0) ? [] : [
  { label: "قيمة الفاتورة", value: money(+total) },
  { label: "دُفع حتى الآن", value: money(+paid || 0) },
  { label: "يبقى على العميل", value: money(Math.max(0, +total - (+paid || 0))), cls: +total - (+paid || 0) > 0.005 ? "bad" : "ok" }]);
function ask(text, opts = {}) {
  // «حذف X؟ أثره.» on one line: the question is the title, what follows it is the consequence
  let src = String(text); const q = src.indexOf("؟ ");
  if (!src.includes("\n") && q > 0) src = src.slice(0, q + 1) + "\n" + src.slice(q + 2);
  const [title, ...rest] = src.split("\n"); const first = title.trim().split(/\s+/)[0] || "";
  const ACTS = { "حذف": ["حذف", true], "تسليم": ["سلّم الآن", false], "إرجاع": ["أرجعه", true], "أرشفة": ["أرشف", false], "دمج": ["ادمج", true], "تجاهل": ["تجاهل", true],
    "رفض": ["ارفض", true], "إلغاء": ["ألغِه", true], "إقفال": ["أقفل السنة", true], "استيراد": ["استورد", false], "فتحت": ["نعم، فتحتها", false] };
  const [ok, danger] = ACTS[first] || ["تأكيد", false];
  return new Promise((resolve) => { state.ask = { title: title.trim(), body: rest.join("\n").trim(), ok: opts.ok || ok, danger: opts.danger ?? danger, input: opts.input || "", value: opts.value || "", rows: opts.rows || [], comparison: opts.comparison || null, kind: first, resolve }; });
}
const AskLayer = {
  components: { Icon, BeforeAfterTable },
  setup() {
    const box = ref(null), answer = ref("");
    let trigger;
    const done = (confirmed) => {
      const action = state.ask;
      const value = action?.input ? answer.value.trim() : true;
      if (confirmed && !value) return;
      box.value?.close();
      state.ask = null;
      if (trigger?.isConnected) trigger.focus();
      action?.resolve(confirmed && value);
    };
    watch(() => state.ask, async (action) => {
      if (!action) return;
      trigger = document.activeElement;
      answer.value = action.value;
      await nextTick();
      box.value?.showModal();
      box.value?.querySelector(action.input ? "input" : "[data-ask-back]")?.focus();
    });
    return { box, answer, state, done };
  },
  template: `<dialog ref="box" class="form2 aligned-form ask-dialog dialog-surface" :class="state.ask?.comparison ? 'ask-comparison-dialog' : 'compact-dialog'" :role="state.ask?.input ? 'dialog' : 'alertdialog'" aria-labelledby="ask-t" :aria-describedby="state.ask?.body ? 'ask-b' : null" @cancel.prevent="done(false)" @click.self="done(false)">
    <form v-if="state.ask" @submit.prevent="done(true)">
      <div class="sh-head ask-h"><span v-if="!state.ask.input" class="ask-ic" :class="state.ask.danger ? 'bad' : 'mute'" aria-hidden="true"><Icon :name="state.ask.kind === 'حذف' ? 'trash' : state.ask.danger ? 'alert' : state.ask.kind === 'أرشفة' ? 'box' : state.ask.kind === 'تسليم' ? 'check' : 'alert'" :size="18"/></span>
        <div v-if="state.ask.comparison" class="ask-comparison-title">
          <h2 id="ask-t">{{ state.ask.title }}</h2>
          <small><bdi>{{ state.ask.comparison.reference }}</bdi><template v-if="state.ask.comparison.subject"> · <bdi>{{ state.ask.comparison.subject }}</bdi></template></small>
        </div>
        <h2 v-else id="ask-t">{{ state.ask.title }}</h2>
        <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" @click="done(false)"><Icon name="x" :size="18"/></button></div>
      <div v-if="state.ask.body || state.ask.input || state.ask.rows.length || state.ask.comparison" class="dialog-message">
        <div v-if="state.ask.body" id="ask-b" class="ask-body"><p v-for="(l, i) in state.ask.body.split('\\n').filter(x => x.trim())" :key="i">{{ l }}</p></div>
        <div v-if="state.ask.rows.length" class="ask-rows"><div v-for="r in state.ask.rows" :key="r.label"><span>{{ r.label }}</span><b :class="r.cls">{{ r.value }}</b></div></div>
        <div v-if="state.ask.comparison" class="ask-comparison">
          <span id="ask-comparison-label">أثر الإجراء</span>
          <BeforeAfterTable :rows="state.ask.comparison.rows" labelled-by="ask-comparison-label" :danger="state.ask.danger"/>
        </div>
        <label v-if="state.ask.input" class="field"><span class="label">{{ state.ask.input }}</span><input class="input" v-model="answer" required maxlength="140"></label>
      </div>
      <div class="sh-foot btn-row"><button id="ask-ok" class="cl-btn" type="submit" :class="state.ask.danger ? 'r3-dng' : 'primary'" :disabled="!!state.ask.input && !answer.trim()">{{ state.ask.ok }}</button><button type="button" class="cl-btn" data-ask-back @click="done(false)">تراجع</button></div>
    </form></dialog>`,
};

const CORRECTION_TITLES = {
  purchase: "تصحيح فاتورة مورد", sale: "تصحيح بون طلب", delivery: "التراجع عن التسليم",
  sales_invoice: "تصحيح فاتورة عميل", delivery_note: "تصحيح بون تسليم",
  stock_issue: "تصحيح صرف مادة", stock_count: "تصحيح جرد", payment: "تصحيح دفعة", expense: "تصحيح مصروف",
};
const correctionReview = (kind, name, details = {}) => new Promise((resolve) => {
  if (state.correction) { resolve(false); return; }
  state.correction = { kind, name, ...details, resolve };
});
const CorrectionSheet = {
  props: ["request"], components: { Icon, BeforeAfterTable },
  setup(props) {
    const dialog = ref(null), review = ref(null), choices = ref({}), reason = ref(""), error = ref("");
    const loading = ref(true), saving = ref(false), cancelOrder = ref(false), stopItem = ref(false), restoreStock = ref(false);
    const zeroCount = ref("");
    const request = props.request, title = CORRECTION_TITLES[request.kind];
    if (request.kind === "delivery") reason.value = "تراجع عن التسليم بعد مراجعة المستندات";
    const options = computed(() => ({
      ...(request.column ? { column: request.column } : {}),
      ...(cancelOrder.value ? { purchase_order: true } : {}),
      ...(stopItem.value ? { item: request.item } : {}),
      ...(restoreStock.value ? { stock: true } : {}),
      ...(zeroCount.value ? { zero_count: zeroCount.value } : {}),
    }));
    const format = (value, unit) => unit === "money" ? money(value) : unit ? num(value) + " " + stockUnitLabel(unit) : value;
    const rows = computed(() => (review.value?.rows || []).map((row) => ({
      label: row.label, before: format(row.before, row.unit), after: format(row.after, row.unit),
      afterClass: row.after === "ملغى" || row.after === "موقوفة" ? "bad" : "",
    })));
    let generation = 0, trigger;
    const preview = async () => {
      const id = ++generation, data = JSON.stringify(options.value);
      review.value = null; loading.value = true; error.value = "";
      try {
        const result = await call("correction_preview", { kind: request.kind, name: request.name, options: data });
        if (generation !== id) return;
        review.value = result;
        choices.value = result.can;
      } catch (e) {
        if (generation === id) error.value = e.message;
      } finally {
        if (generation === id) loading.value = false;
      }
    };
    watch(options, preview);
    const selectZeroCount = (checked) => {
      zeroCount.value = checked ? choices.value.zero_count : "";
      if (!checked) stopItem.value = false;
    };
    onMounted(() => {
      trigger = document.activeElement;
      dialog.value.showModal();
      preview();
    });
    const close = (result = false) => {
      ++generation;
      dialog.value?.close();
      state.correction = null;
      trigger?.focus({ preventScroll: true });
      request.resolve(result);
    };
    const dismiss = () => { if (!saving.value) close(); };
    const apply = async () => {
      if (!review.value?.token || loading.value || saving.value || !reason.value.trim()) return;
      saving.value = true; error.value = "";
      try {
        const result = await call("reverse_mistaken_record", { kind: request.kind, name: request.name, token: review.value.token,
          options: JSON.stringify(options.value), reason: reason.value.trim() }, true);
        state.rev++;
        toast("تم تصحيح العملية");
        close(result);
      } catch (e) { error.value = e.message; review.value = null; }
      finally { saving.value = false; }
    };
    return { dialog, request, title, rows, review, choices, reason, error, loading, saving, cancelOrder, stopItem, restoreStock,
      zeroCount, selectZeroCount, dismiss, preview, apply };
  },
  template: `
    <dialog ref="dialog" class="form2 aligned-form dialog-surface ask-dialog ask-comparison-dialog correction-dialog" aria-labelledby="correction-title"
      @cancel.prevent="dismiss" @click.self="dismiss">
      <form @submit.prevent="apply">
        <header class="sh-head ask-h">
          <span class="ask-ic bad" aria-hidden="true"><Icon name="back" :size="18"/></span>
          <div class="ask-comparison-title"><h2 id="correction-title">{{ title }}</h2><small><bdi>{{ request.name }}</bdi><template v-if="request.subject"> · {{ request.subject }}</template></small></div>
          <button type="button" class="cl-btn icon ghost" aria-label="إغلاق" :disabled="saving" @click="dismiss"><Icon name="x" :size="18"/></button>
        </header>
        <div class="dialog-message">
          <p class="muted">راجع الأثر قبل عكس القيود التي سُجّلت بالخطأ.</p>
          <fieldset v-if="choices.purchase_order || choices.stock || choices.zero_count || request.item" class="correction-choices" :disabled="saving">
            <legend>المستندات المرتبطة</legend>
            <label v-if="choices.zero_count"><input type="checkbox" :checked="!!zeroCount" @change="selectZeroCount($event.target.checked)">
              <span>أؤكد أن الجرد <bdi>{{ choices.zero_count }}</bdi> سُجّل لتصفير هذه الفاتورة بالخطأ. ألغِه مع الفاتورة.</span>
            </label>
            <label v-if="choices.purchase_order"><input type="checkbox" v-model="cancelOrder" @change="!cancelOrder && (stopItem = false)"> إلغاء أمر الشراء المرتبط أيضًا</label>
            <label v-if="request.item"><input type="checkbox" v-model="stopItem" :disabled="(choices.purchase_order && !cancelOrder) || (choices.zero_count && !zeroCount)"> إيقاف المادة بعد التصحيح</label>
            <label v-if="choices.stock"><input type="checkbox" v-model="restoreStock"> عكس صرف المواد المسجّل بالخطأ</label>
          </fieldset>
          <p v-if="loading" role="status" class="muted">جارٍ حساب الأثر…</p>
          <div v-if="error" role="alert" class="alert error">{{ error }} <button type="button" class="cl-link" @click="preview">أعد المعاينة</button></div>
          <BeforeAfterTable v-if="review?.token" :rows="rows" labelled-by="correction-title"/>
          <p v-if="request.kind === 'delivery'" class="alert warning" role="alert">سيُلغى التسليم والمستندات المبيّنة أعلاه. إذا كان التسليم صحيحًا وتريد تغيير السعر فقط، اختر تراجع.</p>
          <label v-else-if="review?.token || saving" class="cl-fgroup"><span>سبب التصحيح *</span><input class="input" maxlength="140" v-model="reason" :disabled="saving" required></label>
        </div>
        <footer class="sh-foot btn-row">
          <button type="submit" class="cl-btn r3-dng" :disabled="!review?.token || loading || saving || !reason.trim()">{{ saving ? 'جارٍ التصحيح…' : 'تأكيد التصحيح' }}</button>
          <button type="button" class="cl-btn" :disabled="saving" @click="dismiss">تراجع</button>
        </footer>
      </form>
    </dialog>`,
};

// ------------------------------------------------------------------ «الرئيسية» (the manager's first screen)
const TodayPage = {
  components: { Icon },
  setup() {
    const { s, load } = useLoad(() => call("home_today"));
    onMounted(load);
    watch(() => state.rev, load);
    const d = computed(() => s.data);
    const open = (name) => (state.sheet = { type: "order", edit: name });
    const pay = (r) => (state.sheet = { type: "payment", customer: { name: r.customer_id, customer_name: r.customer }, order: r.name });
    const lateWord = (days) => {
      const n = -days;
      return n === 1 ? "متأخر يومًا" : n === 2 ? "متأخر يومين" : n <= 10 ? `متأخر ${n} أيام` : `متأخر ${n} يومًا`;
    };
    const filter = ref("all");
    const groups = computed(() => d.value ? [
      { key: "today", label: "للتسليم اليوم", count: d.value.due_today.length, items: d.value.due_today },
      { key: "late", label: "متأخرة", count: d.value.late_count, items: d.value.late },
    ] : []);

    const shown = computed(() => groups.value.filter((g) => (filter.value === "all" || g.key === filter.value) && g.items.length).reverse());
    const empty = computed(() => filter.value === "late" ? "لا طلبات متأخرة." : filter.value === "today" ? "لا تسليمات اليوم." : "لا تسليمات اليوم ولا طلبات متأخرة.");

    const today = computed(() => d.value ? dfw.format(parseDate(d.value.date)) : "");
    const weekday = new Intl.DateTimeFormat("ar-DZ-u-nu-latn", { weekday: "short" });
    const week = computed(() => {
      const items = d.value?.money.week || [];
      const peak = Math.max(1, ...items.map((x) => x.amount));
      return items.map((x) => ({ ...x, label: weekday.format(parseDate(x.date)).replace(/^ال/, ""), percent: x.amount ? Math.max(4, Math.round(x.amount / peak * 100)) : 0 }));
    });
    const pickDay = ref("");
    const selectedDay = computed(() => week.value.find((w) => w.date === pickDay.value)
      || week.value.find((w) => w.date === d.value?.date));
    const modes = computed(() => Object.entries(d.value?.money.modes || {}));
    const modeName = (method) => (state.boot.modes || []).find((x) => x.value === method)?.label || method || "—";

    const decisions = computed(() => {
      const v = d.value;
      if (!v) return [];
      return [
        ...v.waiting.map((r) => ({ key: "w" + r.name, title: r.title, sub: r.customer, flag: "بانتظار الموافقة", tone: "warn", icon: "clock", act: "فتح البطاقة", run: () => open(r.name) })),
        ...v.unpriced.map((r) => ({ key: "p" + r.name, title: r.title, sub: r.customer, flag: "بلا سعر", tone: "warn", icon: "tag", act: "حدّد السعر", run: () => open(r.name) })),
        ...v.owed_orders.map((r) => ({ key: "o" + r.name, title: r.title, sub: r.customer, flag: "الباقي " + money(r.left), tone: "late", icon: "wallet", act: "استلمت دفعة", run: () => pay(r) })),
        ...(v.archive_unsorted ? [{ key: "archive", title: v.archive_unsorted + " بطاقات أرشيف تحتاج فرزًا", sub: "قيد الإنجاز، أو تنتظر العميل، أو سُلّمت بدَين", flag: "أرشيف", tone: "mute", icon: "box", act: "افرزها", run: () => go("/projects") }] : []),
        ...v.decisions.map((x) => ({ key: x.kind + x.title, title: x.title, sub: x.detail, flag: "", tone: x.tone === "bad" ? "late" : "warn", icon: "alert", act: x.action, run: () => go(x.go === "/" ? "/orders" : x.go) })),
      ];
    });
    const eventDay = (at) => at.slice(0, 10) === d.value.date ? "اليوم" : date(at.slice(0, 10));
    return { s, d, load, open, lateWord, filter, groups, shown, empty, today, week, pickDay, selectedDay, modes, modeName, decisions, eventDay, money, date, state, go };
  },
  template: `
  <div class="r3-page home-today">
    <header class="r3-ph home-head">
      <div class="home-title"><h1>ملخّص اليوم</h1><time v-if="d" :datetime="d.date">{{ today }}</time></div>
      <div class="btn-row home-actions">
        <button v-if="state.boot.can.payment" type="button" class="cl-btn primary" @click="state.sheet = {type: 'payment'}"><Icon name="wallet" :size="16"/>استلمت دفعة</button>
        <button v-if="state.boot.can.finance" type="button" class="cl-btn" data-guide-open="expense" @click="state.sheet = {type: 'expense'}">مصروف</button>
      </div>
    </header>
    <div v-if="s.error" class="alert error home-load" role="alert">{{ s.error }} <button type="button" class="cl-btn sm" @click="load">إعادة المحاولة</button></div>
    <div v-else-if="!d" class="home-load skeleton" role="status" aria-label="جارٍ التحميل"></div>
    <div v-else class="home-grid">
      <div class="ns-day-focus" :class="{urgent:d.late_count}" role="status">
        <Icon :name="d.late_count?'clock':'truck'"/>
        <b>{{d.late_count?'ابدأ بالطلبات المتأخرة':d.due_today.length?'راجع تسليمات اليوم':'لا توجد تسليمات مستحقة اليوم أو متأخرة'}}</b>
        <span v-if="d.late_count || d.due_today.length">اختر عدد الطلبات أدناه لتصفية القائمة.</span>
      </div>
      <nav class="day-overview" aria-label="ملخص اليوم">
        <button v-for="g in groups" :key="g.key" type="button" :aria-pressed="filter===g.key" @click="filter=filter===g.key?'all':g.key">
          <Icon :name="g.key==='today'?'truck':'clock'"/><span>{{g.key==='today'?'تسليمات اليوم':'طلبات متأخرة'}}</span>
          <strong class="num" :class="{bad:g.key==='late' && g.count}">{{g.count}}</strong>
        </button>
        <a href="/atelier/orders" @click.prevent="go('/orders')"><Icon name="orders"/>لوحة الطلبات<Icon name="back" :size="16"/></a>
        <a v-if="state.boot.can.montage" href="/atelier/montage" @click.prevent="go('/montage')"><Icon name="montage"/>المونتاج الذكي<Icon name="back" :size="16"/></a>
      </nav>
      <div class="home-column">
        <section class="home-panel" aria-labelledby="deliveries-title">
          <header class="home-panel-head">
            <h2 id="deliveries-title"><Icon name="truck" :size="18"/>التسليمات</h2>
            <span class="home-count num">{{ shown.reduce((n,g)=>n+g.count,0) }}</span>
          </header>
          <div v-if="filter!=='all'" class="home-filters">
            <span>{{ filter==='late'?'الطلبات المتأخرة':'تسليمات اليوم' }}</span>
            <button type="button" @click="filter='all'">عرض الكل</button>
          </div>
          <section v-for="g in shown" :key="g.key" class="home-delivery-group" :aria-label="g.label">
            <h3 v-if="filter === 'all'" :class="{bad: g.key === 'late'}"><span class="home-group-mark"></span>{{ g.label }}</h3>
            <button v-for="r in g.items" :key="r.name" type="button" class="home-row" @click="open(r.name)">
              <span class="home-cover" aria-hidden="true"><Icon name="orders" :size="17"/><img v-if="r.cover" :src="r.cover" alt="" loading="lazy" @error="$event.target.hidden = true"></span>
              <span class="home-row-name"><b>{{ r.title }}</b><small>{{ r.customer }}<template v-if="r.column"> · {{ r.column }}</template></small></span>
              <span v-if="g.key === 'late'" class="home-tag late">{{ lateWord(r.days) }}</span>
              <span v-else-if="r.left > 0.005 && r.left < r.amount" class="home-amount num bad">الباقي {{ money(r.left) }}</span>
              <span v-else-if="r.amount" class="home-amount num">{{ money(r.amount) }}</span>
              <span class="home-row-action"><span>{{ g.key === 'late' ? 'تغيير الموعد' : 'فتح الطلب' }}</span><Icon name="back" :size="14"/></span>
            </button>
            <p v-if="g.items.length < g.count" class="home-delivery-note">يظهر {{ g.items.length }} من {{ g.count }} طلبًا · <a class="home-link" href="/atelier/orders" @click.prevent="go('/orders')">لوحة الطلبات</a></p>
          </section>
          <p v-if="!shown.length" class="home-empty" role="status"><Icon name="truck"/>{{ empty }}</p>
        </section>
        <section class="home-panel" aria-labelledby="decisions-title">
          <header class="home-panel-head"><h2 id="decisions-title"><Icon name="alert" :size="18"/>تنتظر إجراءك</h2><span class="home-count num">{{ decisions.length }}</span></header>
          <button v-for="x in decisions" :key="x.key" type="button" class="home-row" @click="x.run()">
            <span class="home-cover" :class="x.tone" aria-hidden="true"><Icon :name="x.icon" :size="17"/></span>
            <span class="home-row-name"><b>{{ x.title }}</b><small v-if="x.sub">{{ x.sub }}</small></span>
            <span v-if="x.flag" class="home-tag" :class="x.tone">{{ x.flag }}</span>
            <span class="home-row-action"><span>{{ x.act }}</span><Icon name="back" :size="14"/></span>
          </button>
          <p v-if="!decisions.length" class="home-empty"><Icon name="check"/>لا توجد إجراءات معلّقة.</p>
        </section>
      </div>
      <aside class="home-column">
        <section class="home-panel" aria-labelledby="collections-title">
          <header class="home-panel-head"><h2 id="collections-title"><Icon name="wallet" :size="18"/>المقبوضات اليوم</h2><a class="home-link" href="/atelier/money" @click.prevent="go('/money')">المال والصناديق<Icon name="back" :size="14"/></a></header>
          <div class="home-finance">
            <div class="home-finance-total"><strong class="num">{{ money(d.money.today) }}</strong><span>{{ d.money.today_count ? d.money.today_count + ' دفعات' : 'لا دفعات بعد' }}</span></div>
            <dl v-if="modes.length" class="home-modes">
              <div v-for="[method, v] in modes" :key="method"><dt>{{ modeName(method) }}</dt><dd class="num">{{ money(v) }}</dd></div>
            </dl>
            <div v-if="week.some(w=>w.amount)" class="home-trend">
              <h3>المقبوض خلال 7 أيام</h3>
              <div class="home-chart" role="group" aria-label="المقبوض خلال سبعة أيام">
                <button v-for="w in week" :key="w.date" type="button" :aria-pressed="selectedDay?.date === w.date" :aria-label="date(w.date) + '، ' + money(w.amount)" @click="pickDay = w.date">
                  <span class="home-bar-slot" aria-hidden="true"><i :style="{height: w.percent + '%'}"></i></span><span>{{ w.label }}</span>
                </button>
              </div>
              <p v-if="selectedDay" class="home-chart-readout" aria-live="polite">{{ date(selectedDay.date) }} <b class="num">{{ money(selectedDay.amount) }}</b></p>
            </div>
            <dl class="home-balances">
              <div><dt>في الصناديق</dt><dd class="num">{{ money(d.money.in_funds) }}</dd></div>
              <div><dt>على العملاء</dt><dd class="num" :class="{bad: d.money.owed > 0}">{{ money(d.money.owed) }}</dd></div>
              <div><dt>للموردين</dt><dd class="num">{{ money(d.money.payables) }}</dd></div>
            </dl>
          </div>
        </section>
        <section v-if="d.events.length" class="home-panel" aria-labelledby="events-title">
          <header class="home-panel-head"><h2 id="events-title"><Icon name="clock" :size="18"/>آخر النشاط</h2></header>
          <ol class="home-events">
            <li v-for="e in d.events" :key="e.at + e.name">
              <span class="home-event-mark" :class="e.kind"><Icon :name="e.kind === 'pay' ? 'wallet' : 'msg'" :size="15"/></span>
              <span><b>{{ e.text }}</b><small><time :datetime="e.at.slice(0, 16).replace(' ', 'T')">{{ eventDay(e.at) }} {{ e.at.slice(11, 16) }}</time><template v-if="e.by"> · {{ e.by }}</template></small></span>
            </li>
          </ol>
        </section>
      </aside>
    </div>
  </div>`,
};

const PurchaseRequestsPage = {
  components: { Icon },
  setup() {
    const reviewer = state.boot.can.review_purchase_requests;
    const view = ref(reviewer ? "review" : "mine");
    const tabs = reviewer ? [["review", "بانتظار المراجعة"], ["mine", "طلباتي"], ["history", "السجل"]] : [["mine", "طلباتي"]];
    const labels = { Pending: "بانتظار المراجعة", "Needs Details": "مطلوب توضيح", Rejected: "مرفوض", Ordered: "أُنشئ أمر شراء" };
    const blank = () => ({ item: "", qty: "", uom: "", needed_by: "", reason: "",
      request_id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("") });
    const form = reactive(blank()), materials = ref(null), materialError = ref("");
    const units = computed(() => materials.value?.find((m) => m.name === form.item)?.units || []);
    const unit = computed(() => units.value.length === 1 ? units.value[0] : form.uom);
    const qty = computed(() => readAmount(form.qty));
    const rows = ref([]), more = ref(false), loading = ref(false), loadError = ref("");
    const busy = ref(false), formError = ref(""), reviewError = ref(""), current = ref(null);
    const resetForm = () => { Object.assign(form, blank()); formError.value = ""; };
    const suppliers = ref(null);
    let generation = 0;
    const load = async (append = false) => {
      const id = ++generation;
      loading.value = true;
      loadError.value = "";
      if (!append) { rows.value = []; more.value = false; }
      try {
        const result = await call("purchase_requests", { view: view.value, start: append ? rows.value.length : 0 });
        if (id === generation) { rows.value = append ? [...rows.value, ...result.rows] : result.rows; more.value = result.more; }
      } catch (e) { if (id === generation) loadError.value = e.message; }
      finally { if (id === generation) loading.value = false; }
    };
    watch(view, () => { current.value = null; reviewError.value = ""; load(); });
    const loadMaterials = async () => {
      materialError.value = "";
      try {
        materials.value = await call("purchase_request_form");
        const item = state.query.get("item");
        if (!form.item && materials.value.some((m) => m.name === item)) form.item = item;
      } catch (e) { materialError.value = e.message; }
    };
    onMounted(() => { load(); loadMaterials(); });
    const submit = async () => {
      if (busy.value || !form.item || !unit.value || !(qty.value > 0)) return;
      busy.value = true;
      formError.value = "";
      try {
        await call("submit_purchase_request", { ...form, qty: qty.value, uom: unit.value }, true);
        resetForm();
        toast("أُرسل طلب الشراء للمراجعة");
        if (view.value === "mine") await load(); else view.value = "mine";
      } catch (e) { formError.value = e.message; }
      finally { busy.value = false; }
    };
    const openOrder = async (row) => {
      current.value = { row, supplier: "", rate: "" };
      reviewError.value = "";
      if (suppliers.value) return;
      try { suppliers.value = await call("purchase_request_suppliers"); }
      catch (e) { reviewError.value = e.message; current.value = null; }
    };
    const applyReview = async (row, action, fields) => {
      if (busy.value) return;
      reviewError.value = "";
      busy.value = true;
      try {
        const result = await call("review_purchase_request", { name: row.name, action, ...fields }, true);
        current.value = null;
        toast(result.purchase_order ? "أُنشئ أمر الشراء " + result.purchase_order : "حُدّث طلب الشراء");
        await load();
      } catch (e) { reviewError.value = e.message; }
      finally { busy.value = false; }
    };
    const order = () => {
      const { row, supplier, rate } = current.value;
      const price = readAmount(rate);
      if (supplier && price > 0) return applyReview(row, "order", { supplier, rate: price });
    };
    const reviewNote = async (row, action) => {
      const note = await ask(action === "reject" ? "رفض طلب الشراء" : "طلب توضيح", {
        input: action === "reject" ? "سبب الرفض" : "ما الذي يحتاج توضيحًا؟", ok: "إرسال",
      });
      if (note) await applyReview(row, action, { note });
    };
    const clarify = async (row) => {
      const response = await ask("توضيح طلب الشراء", { input: "التوضيح", ok: "إعادة الإرسال" });
      if (!response || busy.value) return;
      busy.value = true; reviewError.value = "";
      try { await call("clarify_purchase_request", { name: row.name, response }, true); await load(); toast("أُعيد إرسال الطلب"); }
      catch (e) { reviewError.value = e.message; }
      finally { busy.value = false; }
    };
    return { form, materials, unit, units, qty, view, tabs, labels, rows, more, loading, loadError, load, busy, formError,
      materialError, loadMaterials, submit, resetForm, current, suppliers, reviewError, openOrder, order, reviewNote, clarify,
      num, date, stockUnitLabel, todayISO, readAmount };
  },
  template: `
    <div class="page workspace-page procurement-page">
      <header class="operations-head"><h1>طلبات الشراء</h1></header>
      <div class="procurement-grid">
        <section class="money-card procurement-card" aria-labelledby="pcr-new">
          <div class="money-card-head"><h2 id="pcr-new">طلب شراء جديد</h2></div>
          <form class="procurement-body" @submit.prevent="submit">
            <label class="cl-fgroup"><span>المادة *</span><select class="input" v-model="form.item" required :disabled="!materials || busy" @change="form.uom = ''">
              <option value="" disabled>{{ materials ? 'اختر المادة' : 'جارٍ تحميل المواد…' }}</option>
              <option v-for="m in materials" :key="m.name" :value="m.name">{{ m.label }}</option>
            </select></label>
            <div v-if="materialError" class="alert error" role="alert">{{ materialError }} <button type="button" class="cl-link" @click="loadMaterials">إعادة المحاولة</button></div>
            <div class="procurement-fields">
              <label class="cl-fgroup"><span>الكمية *</span><input class="input" v-model="form.qty" inputmode="decimal" required :disabled="busy"></label>
              <label v-if="units.length > 1" class="cl-fgroup"><span>الوحدة *</span><select class="input" v-model="form.uom" required :disabled="busy"><option value="" disabled>اختر الوحدة</option>
                <option v-for="u in units" :key="u" :value="u">{{ stockUnitLabel(u) }}</option>
              </select></label>
              <div v-else-if="unit" class="cl-fgroup"><span>الوحدة</span><span class="input procurement-unit">{{ stockUnitLabel(unit) }}</span></div>
            </div>
            <label class="cl-fgroup"><span>مطلوبة قبل</span><input class="input" v-model="form.needed_by" type="date" :min="todayISO()" :disabled="busy"></label>
            <label class="cl-fgroup"><span>السبب أو رقم الطلب</span><textarea class="input" v-model="form.reason" rows="3" maxlength="500" :disabled="busy"></textarea></label>
            <p>يظهر طلبك للمدير ومسؤول المشتريات. يمكنك متابعة حالته في «طلباتي».</p>
            <div v-if="formError" class="alert error" role="alert">{{ formError }}</div>
            <div class="btn-row"><button type="submit" class="cl-btn primary" :disabled="busy || !form.item || !unit || !(qty > 0)">إرسال للمراجعة</button>
              <button type="button" class="cl-btn" :disabled="busy || !(form.item || form.qty || form.needed_by || form.reason)" @click="resetForm">مسح الحقول</button></div>
          </form>
        </section>

        <section class="money-card procurement-card" aria-labelledby="pcr-list">
          <div class="money-card-head"><h2 id="pcr-list">متابعة طلبات الشراء</h2><button type="button" class="cl-btn sm" :disabled="loading || busy" @click="load()">تحديث</button></div>
          <div class="procurement-body">
            <div v-if="tabs.length > 1" class="money-tabs procurement-tabs" role="group" aria-label="قائمة الطلبات">
              <button v-for="[key, label] in tabs" :key="key" type="button" :aria-pressed="view === key" :disabled="busy" @click="view = key">{{ label }}</button>
            </div>
            <div v-if="reviewError || loadError" class="alert error" role="alert">{{ reviewError || loadError }}</div>
            <p v-if="loading" role="status">جارٍ تحميل الطلبات…</p>
            <p v-else-if="!rows.length && !loadError">لا توجد طلبات في هذه القائمة.</p>
            <article v-for="row in rows" :key="row.name" class="procurement-request">
              <div class="procurement-title">
                <div><strong>{{ row.item_name }}</strong><p>{{ row.requester }} · {{ date(row.creation) }}</p></div>
                <span class="procurement-status">{{ row.order_cancelled ? 'أُلغي أمر الشراء' : labels[row.status] }}</span>
              </div>
              <dl class="procurement-facts">
                <div><dt>الكمية المطلوبة</dt><dd>{{ num(row.qty) }} {{ stockUnitLabel(row.uom) }}</dd></div>
                <div v-if="row.available != null"><dt>المتوفر</dt><dd>{{ num(row.available) }} {{ stockUnitLabel(row.uom) }}</dd></div>
                <div v-if="row.needed_by"><dt>مطلوبة قبل</dt><dd>{{ date(row.needed_by) }}</dd></div>
              </dl>
              <p v-if="row.reason" class="procurement-note">{{ row.reason }}</p>
              <p v-if="row.review_note" class="procurement-note"><strong>ملاحظة المراجعة</strong> {{ row.review_note }}</p>
              <p v-if="row.purchase_order">أمر الشراء <bdi>{{ row.purchase_order }}</bdi></p>
              <template v-if="view === 'review' && row.status === 'Pending'">
                <div v-if="current?.row.name !== row.name" class="btn-row procurement-actions">
                  <button type="button" class="cl-btn primary sm" :disabled="busy" @click="openOrder(row)">إنشاء أمر شراء</button>
                  <button type="button" class="cl-btn sm" :disabled="busy" @click="reviewNote(row, 'clarify')">طلب توضيح</button>
                  <button type="button" class="cl-btn sm" :disabled="busy" @click="reviewNote(row, 'reject')">رفض</button>
                </div>
                <form v-else class="procurement-order" @submit.prevent="order">
                  <div class="procurement-fields">
                    <label class="cl-fgroup"><span>المورد *</span><select class="input" v-model="current.supplier" required :disabled="busy || !suppliers">
                      <option value="" disabled>{{ suppliers ? 'اختر المورد' : 'جارٍ تحميل الموردين…' }}</option>
                      <option v-for="s in suppliers" :key="s.name" :value="s.name">{{ s.supplier_name }}</option>
                    </select></label>
                    <label class="cl-fgroup"><span>سعر الوحدة (دج) *</span><input class="input" data-amount v-model="current.rate" inputmode="text" required :disabled="busy"></label>
                  </div>
                  <div class="btn-row"><button type="submit" class="cl-btn primary sm" :disabled="busy || !current.supplier || !(readAmount(current.rate) > 0)">تأكيد أمر الشراء</button>
                    <button type="button" class="cl-btn sm" :disabled="busy" @click="current = null">تراجع</button></div>
                </form>
              </template>
              <button v-if="view === 'mine' && row.status === 'Needs Details'" type="button" class="cl-btn sm" :disabled="busy" @click="clarify(row)">أضف توضيحًا</button>
            </article>
            <button v-if="more" type="button" class="cl-btn sm" :disabled="loading || busy" @click="load(true)">عرض المزيد</button>
          </div>
        </section>
      </div>
    </div>`,
};

const MontagePage = makeMontagePage({ Icon, call, num, money, date, draft: draftFromMontage });
const App = {
  components: { QuoteMontage, MontagePage, ContextGuide, AskLayer, CorrectionSheet, SalesOffers, TodayPage, ProjectsPage, PurchaseRequestsPage, TourLayer, GuidePage, SizeControl, BoardPanel, StockPage, QuoteChat, CalcPage, MaterialsSheet, OutsourceSheet, CollectSheet, SupplierPaySheet, CancelSheet, ReturnSheet, PartialSheet, OpeningSheet, Icon, SearchBox, PaymentSheet, ExpenseSheet, ItemSheet, PricesPage, TeamPage, Board, SimpleCustomers, SimpleMoney, BoxPage, ServicesPage, BoardSettings, CustomerSheet2, SettingsPage, ReportsPage2, SuppliersPage },
  setup() {
    const bootErr = ref(null);
    const allowed = n => (!n.need || state.boot.can[n.need]) && (!n.manager || state.boot.role === "manager");
    const primary = computed(() => NAV.filter(allowed));
    const sections = computed(() => SECTION_NAV.filter(n => !["machines", "team"].includes(n.key) && allowed(n)));
    const loadBoot = async () => {
      bootErr.value = null;
      try { state.boot = await call("boot"); applyScale(state.boot.ui_scale); sizeState.zoom = zoomOf();
        // the page titles read as a breadcrumb: «the shop › page»
        document.documentElement.style.setProperty("--crumb", JSON.stringify((state.boot.company_label || "رقمي") + "  ›  "));
        // a new shop: the manager lands on the setup wizard until the essential steps are done (once per session)
        let toSetup = false;
        try { if (state.boot.setup_pending && route.value.name === "home" && !sessionStorage.getItem("raqmi_setup_seen")) { sessionStorage.setItem("raqmi_setup_seen", "1"); toSetup = true; go("/settings?tab=setup"); } } catch (_e) { /* storage off */ }
        // first login: offer the tour (the manager of a new shop gets the setup wizard first)
        if (state.boot.tour_pending && !toSetup && route.value.name === "home") setTimeout(() => { if (!state.tour) state.tour = { welcome: true, i: 0, steps: TOURS[tourRole()] }; }, 900);
      } catch (e) { bootErr.value = e.message; }
      if (state.boot && !["designer", "printer"].includes(state.boot.role)) call("orders").then((l) => (state.openOrders = l.length)).catch(() => {});
    };
    onMounted(async () => {
      await loadBoot();
      if (state.query.get("action") === "payment" && state.boot?.can.payment) state.sheet = { type: "payment" };
      if (state.query.get("action") === "expense" && state.boot?.can.expense) state.sheet = { type: "expense" };
      if ("serviceWorker" in navigator) navigator.serviceWorker.register("/atelier-sw.js", { scope: "/atelier" }).catch(() => {});
    });
    const isActive = (n) => n.match.includes(state.montageContext ? "montage" : route.value.name);
    // Open each role's workspace from the entry route. Older links with ?card still open the board.
    const swap = (path) => { history.replaceState({}, "", BASE + path); state.path = location.pathname; state.query = new URLSearchParams(location.search); };
    const routeEntry = () => {
      if (!state.boot) return;
      if (route.value.name === "today" && state.boot.role !== "manager") swap("/orders");
      if (route.value.name !== "home" || state.query.get("card")) return;
      if (state.boot.role === "manager") swap("/today");
      else if (state.boot.role === "sales" && state.boot.can.customer) swap("/customers" + location.search);
    };
    watch(() => [route.value.name, !!state.boot], routeEntry, { immediate: true });
    // N: a new order from anywhere (not while typing)
    const onN = (e) => { if (e.key.toLowerCase() !== "n" || e.ctrlKey || e.metaKey || e.altKey || state.sheet || state.montageContext || !state.boot?.can?.order) return;
      const el = document.activeElement; if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      e.preventDefault(); state.sheet = { type: "order" }; };
    onMounted(() => window.addEventListener("keydown", onN)); onBeforeUnmount(() => window.removeEventListener("keydown", onN));
    const initials = (n) => String(n || "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join(" ");
    const logout = async () => {
      try { await fetch("/api/method/logout", { method: "POST", headers: { "X-Frappe-CSRF-Token": window.csrf_token } }); } catch { /* go to the sign-in page anyway */ }
      try { localStorage.removeItem("atelier.remember"); } catch { /* private mode */ }
      location.href = "/atelier-login";
    };
    return { logout, state, route, primary, sections, closeMontage, isActive, bootErr, loadBoot, t, go, initials };
  },
  template: `
  <div v-if="bootErr" class="page"><div class="alert error" role="alert"><span style="flex:1">{{ bootErr }}</span><button class="cl-btn sm" @click="loadBoot">{{ t('retry') }}</button></div></div>
  <div v-else-if="!state.boot" class="boot" role="status">{{ t('loading') }}</div>
  <div v-else class="shell" :class="{editing: state.editing}">
    <a href="#main" class="skip">{{ t('skip') }}</a>
    <nav class="sidebar sb2" :aria-label="t('app_name')">
      <div class="cmyk" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
      <div class="sb2-ws"><span class="brand-mark" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="6.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 1.5v21M1.5 12h21" stroke="currentColor" stroke-width="1.8"/><path d="M12 12V5.8A6.2 6.2 0 0 1 18.2 12Z M12 12v6.2A6.2 6.2 0 0 1 5.8 12Z" fill="currentColor"/></svg></span><span class="name"><b>{{ state.boot.company_label || t('app_name') }}</b><small>{{ t('app_name') }}</small></span></div>
      <button type="button" class="sb2-search" aria-label="بحث" @click="state.palette = true"><Icon name="search" :size="15"/><span class="lbl">بحث</span><kbd class="lbl">Ctrl K</kbd></button>
      <button v-if="state.boot.can.order" type="button" class="sb3-new" aria-label="طلب جديد" data-tour="new-order" title="طلب جديد (N)" :disabled="!!state.montageContext" @click="state.sheet = {type: 'order'}"><Icon name="plus" :size="16"/><span class="lbl">طلب جديد</span><kbd class="lbl">N</kbd></button>
      <a v-if="state.boot.can.finance && state.boot.role==='manager'" class="nav" :class="{active:route.name==='calc' && state.query.get('chat')}" href="/atelier/calc?chat=assistant" @click.prevent="go('/calc?chat=assistant')" title="مساعد نسق"><Icon name="home"/><span class="lbl">مساعد نسق</span></a>
      <a v-for="n in primary" :key="n.key" :data-tour="'nav-' + n.key" class="nav" :class="{active: isActive(n)}" :href="'/atelier'+(n.path==='/'?'':n.path)" @click.prevent="go(n.path)"
        :aria-current="isActive(n) ? 'page' : null"><Icon :name="n.icon"/><span class="lbl">{{ n.text || t(n.label) }}</span><span v-if="n.key==='orders' && state.openOrders" class="nav-n">{{ state.openOrders }}</span></a>
      <div v-if="state.boot.can.finance" class="group">{{ t('nav_group_admin') }}</div>
      <a v-for="n in sections" :key="n.key" class="nav" :class="{active: isActive(n)}" :href="'/atelier'+n.path" @click.prevent="go(n.path)"
        :aria-current="isActive(n) ? 'page' : null"><Icon :name="n.icon"/><span class="lbl">{{ t(n.label) }}</span></a>
      <div class="spacer"></div>
      <a class="nav" data-tour="nav-help" :class="{active: route.name==='help'}" :aria-current="route.name === 'help' ? 'page' : null" href="/atelier/help" @click.prevent="go('/help')"><Icon name="help"/><span class="lbl">الدليل</span></a>
      <a v-if="state.boot.can.prices" class="nav" data-tour="nav-settings" :aria-current="route.name==='settings' ? 'page' : null" :class="{active: route.name==='settings'}" href="/atelier/settings" @click.prevent="go('/settings')"><Icon name="gear"/><span class="lbl">{{ t('nav_settings') }}</span></a>
      <div class="side-size"><span>حجم العرض</span><SizeControl cls="who-out"/></div>
      <div class="who-row"><span class="who-av">{{ initials(state.boot.full_name) }}</span><span class="who-txt"><span class="who-name">{{ state.boot.full_name }}</span><span class="who-role">{{ state.boot.can.prices ? t('role_manager') : 'موظف' }}</span></span>
        <button type="button" class="who-out" aria-label="تسجيل الخروج" title="تسجيل الخروج" @click="logout"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/></svg></button></div>
    </nav>

    <div class="main">
      <div v-if="state.boot.is_demo && route.name!=='home'" class="demo-banner" role="note"><Icon name="alert" :size="15"/>{{ t('demo_banner') }}</div>
      <div v-if="!state.online" class="alert warn" role="status" style="border-radius:0"><Icon name="wifi" :size="16"/>{{ t('offline') }}</div>
      <main v-if="state.montageContext" id="main" tabindex="-1" style="outline:none">
        <QuoteMontage v-if="state.montageContext.target==='quote-layout'" :context="state.montageContext" @close="closeMontage"/>
        <MontagePage v-else :boot="state.boot" :context="state.montageContext" @close="closeMontage"/>
      </main>
      <main v-show="!state.montageContext" :id="state.montageContext ? null : 'main'" tabindex="-1" style="outline:none">
        <TodayPage v-if="route.name==='today'"/>
        <Board v-else-if="['home', 'orders', 'order-new'].includes(route.name)" :key="route.name === 'order-new' ? state.path : 'board'" :start-new="route.name === 'order-new'"/>
        <Board v-else-if="route.name==='order'" :key="'order-' + route.id" :open-card="route.id"/>
        <SimpleCustomers v-else-if="route.name==='customers' || route.name==='customer'" :key="state.path + state.query" :open-id="route.id"/>
        <div v-else-if="['money', 'reports', 'suppliers', 'supplier', 'calc', 'prices'].includes(route.name) && !state.boot.can.finance" class="noaccess"><h1>هذه الصفحة للمدير</h1><p class="muted">{{ ({money: 'المال والصناديق', reports: 'التقارير', suppliers: 'الموردون وديونهم', supplier: 'ملف المورد وديونه', calc: 'حاسبة التكلفة', prices: 'قائمة الأسعار والتكاليف والهوامش'})[route.name] }} للمدير فقط.</p><button type="button" class="cl-btn primary" @click="go('/')">العودة إلى الطلبات</button></div>
        <div v-else-if="['settings', 'team', 'board-settings'].includes(route.name) && !state.boot.can.prices" class="noaccess"><h1>هذه الصفحة للمدير</h1><p class="muted">إعدادات المطبعة والفريق للمدير فقط.</p><button type="button" class="cl-btn primary" @click="go('/')">العودة إلى الطلبات</button></div>
        <SimpleMoney v-else-if="route.name==='money'"/>
        <BoxPage v-else-if="route.name==='box'"/>
        <SuppliersPage v-else-if="route.name==='suppliers' || route.name==='supplier'" :key="state.path" :open-id="route.id"/>
        <StockPage v-else-if="route.name==='stock'" @back="back"/>
        <PurchaseRequestsPage v-else-if="route.name==='purchase-requests' && state.boot.can.purchase_requests" :key="state.query.get('item') || ''"/>
        <template v-else-if="route.name==='montage'">
          <MontagePage v-if="state.boot.can.montage" :boot="state.boot"/>
          <div v-else class="noaccess"><h1>المونتاج الذكي</h1><p class="muted">هذه الصفحة مخصّصة لحسابات الفريق.</p></div>
        </template>
        <QuoteChat v-else-if="route.name==='calc' && ['1','assistant'].includes(state.query.get('chat')) && state.boot.role==='manager'" :workshop="state.query.get('chat')==='assistant'" @open="go"/>
        <CalcPage v-else-if="route.name==='calc'" @back="back"/>
        <ReportsPage2 v-else-if="route.name==='reports'" @back="back"/>
        <ServicesPage v-else-if="route.name==='prices'" @back="back"/>
        <SettingsPage v-else-if="route.name==='team'" key="team" start="team"/>
        <BoardSettings v-else-if="route.name==='board-settings'"/>
        <SettingsPage v-else-if="route.name==='settings'" :key="state.query.get('tab') || ''"/>
        <ProjectsPage v-else-if="route.name==='projects'" :key="state.query.get('c') || ''"/>
        <GuidePage v-else-if="route.name==='help'" :key="state.query.get('s') || state.query.get('from') || ''"/>
      </main>
    </div>

    <TourLayer/>
    <ContextGuide :route-name="route.name" :boot="state.boot" :request="state.contextGuide" :busy="!!state.tour"/>
    <AskLayer/>
    <PaymentSheet v-if="state.sheet && state.sheet.type==='payment'" :key="state.sheet.edit || 'new-payment'" :opts="state.sheet"/>
    <ExpenseSheet v-if="state.sheet && state.sheet.type==='expense'" :opts="state.sheet"/>
    <CustomerSheet2 v-if="state.sheet && state.sheet.type==='customer'" :opts="state.sheet"/>
    <ItemSheet v-if="state.sheet && state.sheet.type==='item'" :opts="state.sheet"/>
    <MaterialsSheet v-if="state.sheet && state.sheet.type==='materials'" :opts="state.sheet"/>
    <OutsourceSheet v-if="state.sheet && state.sheet.type==='outsource'" :opts="state.sheet"/>
    <CollectSheet v-if="state.sheet && state.sheet.type==='collect'" :key="state.sheet.order" :opts="state.sheet"/>
    <SupplierPaySheet v-if="state.sheet && state.sheet.type==='spay'" :key="state.sheet.invoice" :opts="state.sheet"/>
    <CorrectionSheet v-if="state.correction" :request="state.correction"/>
    <CancelSheet v-if="state.sheet && state.sheet.type==='cancel'" :key="'cx' + state.sheet.order" :opts="state.sheet"/>
    <ReturnSheet v-if="state.sheet && state.sheet.type==='return'" :key="'rt' + state.sheet.order" :opts="state.sheet"/>
    <div v-if="state.palette" class="overlay pal-ov" role="dialog" aria-modal="true" aria-label="بحث" data-guide-window="search-palette" @click.self="state.palette = false"><div class="pal-box form2 dialog-surface"><header class="sh-head"><span class="pay-icon" aria-hidden="true"><Icon name="search" :size="19"/></span><h2>بحث</h2><button type="button" class="cl-btn icon ghost" aria-label="إغلاق البحث" @click="state.palette = false"><Icon name="x" :size="18"/></button></header><div class="dialog-message"><SearchBox :in-palette="true"/></div></div></div>
    <PartialSheet v-if="state.sheet && state.sheet.type==='partial'" :key="'pd' + state.sheet.order" :opts="state.sheet"/>
    <OpeningSheet v-if="state.sheet && state.sheet.type==='opening'" :key="'op' + state.sheet.party" :opts="state.sheet"/>
    <div v-if="state.subsheet" class="subsheet-layer"><PaymentSheet v-if="state.subsheet.type === 'payment'" :opts="state.subsheet"/><MaterialsSheet v-else-if="state.subsheet.type === 'materials'" :opts="state.subsheet"/><ItemSheet v-else :opts="state.subsheet"/></div>
    <SalesOffers v-if="state.sheet?.type === 'offers'"/>
    <BoardPanel v-if="state.sheet && state.sheet.type==='order'" :key="state.sheet.edit || state.sheet.offerName || (state.sheet.offerMode ? 'new-offer' : 'new')" mode="new" :edit="state.sheet.edit" :offer-mode="state.sheet.offerMode" :offer-name="state.sheet.offerName" :preset="state.sheet.customer" :fill="state.sheet.fill" @close="state.sheet = null; route.name === 'order-new' && go('/')" @saved="state.sheet = null; state.rev++; route.name === 'order-new' && go('/')"/>
    <div v-if="state.toast" class="toast" :data-kind="state.toast.kind"><div class="toast-card"><div :role="state.toast.kind === 'error' ? 'alert' : 'status'" class="toast-content"><Icon :name="state.toast.kind === 'error' || state.toast.kind === 'warn' ? 'alert' : 'check'" :size="18"/><span>{{ state.toast.message }}</span></div><button type="button" class="cl-btn icon ghost sm" aria-label="إغلاق الإشعار" @click="state.toast = null"><Icon name="x" :size="15"/></button></div></div>
  </div>`,
};

// «تذكّرني» unchecked at sign-in: once the browser has been closed (its session cookie is gone), sign out.
const forgetMe = (() => { try { return localStorage.getItem("atelier.remember") === "0"; } catch { return false; } })();
if (forgetMe && !document.cookie.split("; ").includes("atelier_live=1")) {
  try { localStorage.removeItem("atelier.remember"); } catch { /* private mode */ }
  await fetch("/api/method/logout", { method: "POST", headers: { "X-Frappe-CSRF-Token": window.csrf_token } }).catch(() => {});
  location.href = "/atelier-login";
} else {
  createApp(App).component("PartyPhoto",{
    props:["form"],
    data:()=>({img:null,size:1,x:0,y:0,issue:"",loading:false}),
    methods:{
      async load(file){
        if(!file||this.loading)return;
        this.loading=true;this.issue="";
        try{
          if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>12000000)throw Error();
          const img=await createImageBitmap(file);
          this.img?.close();this.img=img;this.size=1;this.x=this.y=0;this.draw();
        }catch{this.issue="اختر صورة JPG أو PNG أو WebP حتى 12 ميغابايت."}
        finally{this.loading=false}
      },
      draw(){
        const c=document.createElement("canvas");c.width=c.height=448;
        const a=this.img,k=448*this.size/Math.max(a.width,a.height);
        c.getContext("2d").drawImage(a,(448-a.width*k)/2+this.x,(448-a.height*k)/2+this.y,a.width*k,a.height*k);
        this.form.picture=c.toDataURL().split(",")[1];
      }
    },
    beforeUnmount(){this.img?.close()},
    template:`<div class="ns-picture" tabindex="0" @paste="load($event.clipboardData.files[0])" @dragover.prevent @drop.prevent="load($event.dataTransfer.files[0])">
      <input hidden ref="picker" type="file" accept="image/png,image/jpeg,image/webp" @change="load($event.target.files[0]);$event.target.value=''">
      <input hidden ref="cam" type="file" accept="image/*" capture="environment" @change="load($event.target.files[0])">
      <button type="button" class="ns-face" @click="$refs.picker.click()" aria-label="اختيار صورة"><img v-if="form.picture || (form.picture===undefined && form.image)" :src="form.picture?'data:image/png;base64,'+form.picture:form.image" alt=""> <span v-else>＋</span></button>
      <div><b>صورة أو شعار اختياري</b><div>اسحب الصورة هنا أو الصقها</div>
      <button class="cl-link" type="button" @click="$refs.picker.click()">اختيار صورة</button>
      <button class="cl-link" type="button" @click="$refs.cam.click()">الكاميرا</button>
      <button v-if="form.picture || (form.image && form.picture===undefined)" class="cl-link" type="button" @click="form.picture=null;img?.close();img=null">إزالة</button>
      <button type="button" class="cl-link" v-if="form.picture || (form.image && form.picture===undefined)" @click="$refs.zoom.showModal()">تكبير</button>
      <dialog ref="zoom" class="ns-zoom"><img v-if="form.picture || form.image" :src="form.picture?'data:image/png;base64,'+form.picture:form.image" alt="معاينة الصورة"><button type="button" class="cl-btn" @click="$refs.zoom.close()">إغلاق</button></dialog>
      <span role="alert">{{issue}}</span></div>
      <div v-if="img"><label>الحجم<input type="range" min="0.5" max="3" step=".05" v-model.number="size" @input="draw"></label>
      <label>أفقي<input type="range" min="-200" max="200" v-model.number="x" @input="draw"></label>
      <label>عمودي<input type="range" min="-200" max="200" v-model.number="y" @input="draw"></label></div>
    </div>`
  }).mount("#app");
}
