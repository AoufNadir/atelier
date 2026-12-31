// Screenshots for the help center: opens each screen on a site with sample data, saves the picture and where each
// numbered point goes (atelier/public/atelier/guide/<id>.png + shots.json). Run again whenever the screens change.
// Never against a real shop: it opens windows and clicks. Passwords come from the environment, never from this file.
//   RAQMI_URL=http://test.localhost:8000 RAQMI_USER=Administrator RAQMI_PWD=… [RAQMI_SELLER=… RAQMI_SELLER_PWD=…] node tools/dev/guide_shots.mjs [id …]
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../atelier/public/atelier/guide");
const URL = process.env.RAQMI_URL || "http://test.localhost:8000";
const W = 1280, H = 760;

// a point sits on an edge so that it never hides what it shows: the end (left side, RTL) of a field or a button,
// and the top right corner of anything larger. `box` = the part of the screen that the picture keeps.
// a step may list several selectors (the first one on screen wins), as the live tour does
const at = async (p, sel, box = { x: 0, y: 0, width: W, height: H }) => {
  if (Array.isArray(sel)) { for (const one of sel) { const pt = await at(p, one, box).catch(() => null); if (pt) return pt; } return null; }
  const loc = p.locator(sel);
  const n = await loc.count();
  for (let k = 0; k < n; k++) {
    const b = await loc.nth(k).boundingBox();
    if (!b || b.width < 2) continue;
    const small = b.height < 60 && await loc.nth(k).evaluate((e) => e.matches("input, textarea, select, button, a"));
    const x = small ? b.x : b.x + b.width - 4, y = small ? b.y + b.height / 2 : b.y + Math.min(14, b.height / 2);
    if (y > box.y + box.height || y < box.y) continue;
    const pct = (v, size) => +(Math.min(size - 14, Math.max(14, v)) / size * 100).toFixed(2);
    return [pct(x - box.x, box.width), pct(y - box.y, box.height)];
  }
  return null;
};
// what «open» does before the picture (the live tour does the same)
const OPEN = {
  // the price and quantity fields appear once the work has a description
  order: async (p) => { await p.locator("[data-tour=new-order]").first().click(); await p.locator("#jw .jw-desc").first().fill("بطاقات زيارة 350غ وجهان"); await p.keyboard.press("Tab"); },
  card: async (p) => { await p.locator(".tb-cols .tc2").first().click(); await p.locator(".production-rail .rail-actions .primary").click(); },
  // the customer profile: the directory's first customer, unless one is already open
  supplier: (p) => p.locator("[data-supplier]").first().click(),
  customer: async (p) => { if (!(await p.locator(".cp-acts").first().isVisible().catch(() => false))) await p.locator("[data-cs]").first().click(); },
};
// the windows of the lessons that have written steps (`read.image`): the page, how to open the window, the window, one point a step
const button = (text) => `button:text-is("${text}")`;
const WINDOWS = {
  "order-form": { path: "/", open: (p) => p.locator("[data-tour=new-order]").first().click(), box: "#jw", h: 860, points: ["#qo-customer", "#jw .jw-desc", "#jw [data-ask=adv]", "#jw .jw-ft .main"] },
  "payment-form": { path: "/customers", open: async (p) => { await OPEN.customer(p); await p.waitForTimeout(800); await p.locator("[data-g=cust-pay]").first().click(); await p.locator("#pz-a").fill("3000"); },
    box: ".sheet.pz", points: [".sheet.pz header, .sheet.pz .sh-head", "#pz-a", `.sheet.pz ${button("نقد")}`, `.sheet.pz ${button("تسجيل الدفعة")}`] },
  "expense-form": { path: "/money?action=expense", open: async (p) => { await p.locator("#e-amount").fill("2500"); await p.locator("#e-description").fill("نقل لافتة إلى العميل"); },
    box: ".ex-win", h: 860, points: [`.ex-win ${button("تسبيق")}`, "#e-amount", "#e-payer", ".ex-win .rc-drop"] },
  "delivery-confirm": { path: "/orders", open: async (p) => { await p.locator(".tb-cols .tc2").first().click(); const to = p.locator(".production-rail select");
    await to.selectOption(await to.locator("option").last().getAttribute("value")); }, box: ".ask-dialog", points: [null, null, ".ask-dialog .cl-btn.primary"] },
};
const { pages: PAGES, pageArticles } = await import("../../atelier/public/atelier/guide-context-data.js");
const { default: GUIDE } = await import(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../atelier/public/atelier/guide.js"));
const pageGo = (key) => pageArticles.find((a) => a.pageContext === key).go;
const TALL = { order: 1120 };  // the advance sits low in the window
const only = process.argv.slice(2);  // ids to take again; none = all
const SHOTS = [
  ...GUIDE.filter((a) => a.shot && a.walk),
  ...Object.entries(WINDOWS).map(([id, w]) => ({ id, window: w })),
  // the lesson of each screen; a page only sellers open is taken with the seller's account
  ...Object.entries(PAGES).filter(([key]) => key !== "help").map(([key, page]) => ({ id: "screen-" + key, shot: { path: pageGo(key), seller: key === "box", open: { customers: "customer", suppliers: "supplier" }[key] }, walk: page.walk })),
].filter((s) => !only.length || only.includes(s.id));

const login = async (p, usr, pwd) => {
  await p.goto(URL + "/atelier-login");
  const r = await p.evaluate(([u, w]) => fetch("/api/method/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ usr: u, pwd: w }) }).then((x) => x.status), [usr, pwd]);
  if (r !== 200) throw new Error("login failed for " + usr);
};

const browser = await chromium.launch();
fs.mkdirSync(OUT, { recursive: true });
const result = {};
const take = async (s) => {
  const usr = s.shot?.seller ? process.env.RAQMI_SELLER : process.env.RAQMI_USER || "Administrator";
  const pwd = s.shot?.seller ? process.env.RAQMI_SELLER_PWD : process.env.RAQMI_PWD;
  if (!usr || !pwd) { console.log("skip", s.id, "(no account in the environment)"); return; }
  const ctx = await browser.newContext({ viewport: { width: W, height: s.window?.h || TALL[s.id] || H }, deviceScaleFactor: s.window ? 1.5 : 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => { try { localStorage.setItem("atelier.zoom", "1"); localStorage.setItem("raqmi.morning.closed." + new Date().toISOString().slice(0, 10), "1"); } catch { /* fine */ } });
  await login(p, usr, pwd);
  await p.evaluate(() => fetch("/api/method/atelier.api.tour_mark", { method: "POST", headers: { "Content-Type": "application/json", "X-Frappe-CSRF-Token": window.csrf_token || "" }, body: JSON.stringify({ action: "done" }) })).catch(() => {});
  if (s.window) {
    const w = s.window;
    try {
      await p.goto(URL + "/atelier" + (w.path === "/" ? "" : w.path)); await p.waitForTimeout(2500);
      await w.open(p); await p.waitForTimeout(1200); await p.evaluate(() => document.activeElement?.blur());
      const loc = p.locator(w.box).last(), box = await loc.boundingBox(), pts = [];
      for (const sel of w.points) pts.push(sel && await at(p, sel, box).catch(() => null));
      await loc.screenshot({ path: path.join(OUT, s.id + ".png") });
      result[s.id] = { w: Math.round(box.width), h: Math.round(box.height), points: pts };
      console.log(s.id, JSON.stringify(pts));
    } catch (e) { console.log("window failed", s.id, e.message.split("\n")[0]); }
    await ctx.close();
    return;
  }
  await p.goto(URL + "/atelier" + (s.shot.path === "/" ? "" : s.shot.path)); await p.waitForTimeout(2500);
  if (s.shot.open) { try { await OPEN[s.shot.open](p); await p.waitForTimeout(1500); } catch (e) { console.log("open failed", s.id, e.message); } }
  const pts = [];
  for (const w of s.walk) pts.push((w.stage || 0) === 0 ? await at(p, w.sel, { x: 0, y: 0, width: W, height: TALL[s.id] || H }).catch(() => null) : null);
  await p.screenshot({ path: path.join(OUT, s.id + ".png") });
  result[s.id] = { w: W, h: TALL[s.id] || H, points: pts };
  console.log(s.id, JSON.stringify(pts));
  await ctx.close();
};
const queue = [...SHOTS];  // four at a time
await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) await take(queue.shift()); }));
await browser.close();
const file = path.join(OUT, "shots.json");
const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
fs.writeFileSync(file, JSON.stringify({ ...old, ...result }, null, 1));
