// Run with Playwright installed. No site, login or ledger changes are needed.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const assets = "/assets/atelier/atelier/";
const root = path.resolve(__dirname, "../../atelier/public/atelier");
const fixture = {
  boot: {role:"manager", can:{order:true, finance:true, montage:true, stock:true},
    lists:{}, team:[], units:[{name:"م²", calc:"area"}], modes:[]},
  stock: {items:[{item_code:"ABC99", item_name:"Œillet 12 mm", cfg:{}, qty:500, uom:"قطعة"}],
    can_issue:true, can_value:true, can_buy:true},
  sales_offer_cost: {ink_pending:false, overhead:30, margin:40, missing:[],
    materials:[{name:"Œillet", item_code:"ABC99", unit_cost:3.6, qty:1, uom:"قطعة", amount:3.6}]},
  material_ledger: {rows:[], cycles:[], month_used:0, daily:0}
};

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage({serviceWorkers:"block"});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.route("**/*", route => {
      const {pathname} = new URL(route.request().url());
      if (pathname === assets + "app.js") {
        const source = require("node:fs").readFileSync(path.join(root, "app.js"), "utf8");
        return route.fulfill({contentType:"text/javascript",body:source+"\nwindow.testMaterials = offerMaterials;"});
      }
      if (pathname.startsWith(assets)) {
        return route.fulfill({path:path.join(root, pathname.slice(assets.length))});
      }
      if (pathname.endsWith("atelier.api.reports2")) return route.fulfill({json:{message:null}});
      if (pathname.startsWith("/api/method/atelier.api.")) {
        return route.fulfill({json:{message:fixture[pathname.split(".").at(-1)] ?? []}});
      }
      if (!["/atelier/orders","/atelier/stock","/atelier/prices","/atelier/reports"].includes(pathname)) return route.abort();
      return route.fulfill({contentType:"text/html; charset=utf-8", body:
        `<!doctype html><html dir="rtl" lang="ar"><link href="${assets}app.css" rel="stylesheet">
          <div id="app"></div><script>window.csrf_token="test"</script>
          <script type="module" src="${assets}app.js"></script></html>`});
    });
    const base = "https://nasaq.test";

page.on('console',m=>{if(m.type()==='error') console.log(m.text().slice(0,220))})
fixture.board2={cards:[],config:{columns:[{id:"c-ready",name:"جاهز"}],statuses:[],labels:[]},worker:false,manager:true,calendar:{}};
fixture.client_followups=['ready','waiting','waiting'].map((reason,i)=>({reason,customer:i===2?'B':'A',client:i===2?'Studio B':'Vision Com',name:'SAL-ORD-2026-0000'+i,phone:'0555000000',title:['Catalogue','Stickers','Affiche'][i],history:[],amount:31680}));
await page.setViewportSize({width:1366,height:980});
await page.goto(base+'/atelier/orders');
await page.getByRole('button',{name:/متابعة العملاء/}).first().click();
const d=page.locator('dialog.follow-dialog');
await d.locator('article select').selectOption("approval");
for (const lang of ['fr','dz','ar']){
await d.locator('select').last().selectOption(lang);
const href=await d.locator('a').getAttribute('href');
const text=new URL(href).searchParams.get('text');
assert(text.includes('00000')&&text.includes('00001')&&!text.includes('00002')&&!text.includes('31680')&&text.includes(String.fromCharCode(10)));
}
await d.screenshot({path:"../follow.png"});
await d.locator('article input').first().uncheck();
assert(!(await d.locator("textarea").inputValue()).includes('00000'));
console.log("PASS",errors)
}finally{await browser.close()}
})();
