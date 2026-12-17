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
      if (!["/atelier/stock","/atelier/prices","/atelier/reports"].includes(pathname)) return route.abort();
      return route.fulfill({contentType:"text/html; charset=utf-8", body:
        `<!doctype html><html dir="rtl" lang="ar"><link href="${assets}app.css" rel="stylesheet">
          <div id="app"></div><script>window.csrf_token="test"</script>
          <script type="module" src="${assets}app.js"></script></html>`});
    });
    const base = "https://nasaq.test";
    for (const [width,height] of [[1280,720],[1366,768],[1440,900],[1920,1080],[960,760]]) {
      await page.setViewportSize({width,height});
      await page.goto(base+'/atelier/stock');
      await page.locator('.sidebar .sb3-new').waitFor();
      assert.equal(await page.locator('.bottom-nav,.mobile-sections').count(),0);
      await page.locator('.sidebar .sb2-search').click();
      await page.locator('.pal-box').waitFor();
      await page.locator('.pal-box [aria-label="إغلاق البحث"]').click();
      const stock=page.locator('.stock-search-row input');
      await stock.fill("abc99");
      await page.locator('[data-item="ABC99"]').first().click();
      await page.getByRole("button",{name:"بيع مباشر"}).click();
      await page.locator(".use-suggested").click();
      assert.equal(await page.locator('.lb input[data-amount]').inputValue(),"7.8");
      await page.locator('.quote-switch button').last().click();
      await page.locator('.line-heading button').click();
      const q=page.locator("#stock-find");
      await q.fill("12 oeil");
      await q.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.locator('.lb').nth(1).waitFor();
      assert.ok(await page.locator(".lb").nth(1).locator("[data-qty]").evaluate(e=>e===document.activeElement));
      await page.locator(".pricing-controls summary").click();
      await page.locator("#quote-margin").fill("25");
      assert.equal(await page.locator(".lb input[data-amount]").first().inputValue(),"7.8");
      await page.locator(".line-heading button").click();
      await q.press("Escape");
      assert.equal(await q.count(),0);
      await page.locator('.od-new').waitFor();
      const metrics = await page.evaluate(()=>[document.body.scrollWidth,innerWidth,document.querySelector('.sidebar').offsetWidth,document.querySelector('.od-new').offsetWidth]);
      assert.equal(metrics[0],width); assert.ok(metrics[2] > 0 && metrics[3] <= width);
    }
    await page.goto(base + "/atelier/stock");
    await page.locator(".sidebar .sb3-new").waitFor();
    fixture.order_materials = {rows:[], status:"none"};
    await page.evaluate(() => window.testMaterials("Design"));
    assert.equal(await page.locator(".mt-sheet").count(),0);
    for (const available of [7, 500]) {
      fixture.order_materials = {status:"pending", required:true, rows:[1,2].map(i=>({
        item_code:"ABC99", item_name:"Œillet 12 mm", uom:"قطعة", need:4,
        on_hand:available, plan_ref:String(i), unit_cost:3.6
      }))};
      await page.evaluate(() => window.testMaterials("Mixed"));
      const sheet = page.locator(".mt-sheet");
      await sheet.waitFor();
      assert.equal(await sheet.locator("select").count(),0);
      assert.equal(await sheet.locator("button[type=submit]").isEnabled(),available===500);
      assert.match(await sheet.locator("tbody").innerText(),available===500 ? /492/ : /ينقص/);
      assert.match(await sheet.locator(".issue-total").innerText(),/28[.,]8/);
      await sheet.getByRole("button",{name:"لاحقًا"}).click();
    }
    fixture.stock.items = [{item_code:"ROLL",item_name:"Vinyl",family:"roll",qty:63.6,uom:"م²",
      cfg:{width:1.06,length:50,pack_qty:53,closed:1,roll_id:"QA123"}}];
    await page.reload();
    await page.locator('tr:has([data-item="ROLL"])').getByRole("button",{name:"صرف",exact:true}).click();
    const dialog = page.locator(".operations-dialog");
    for (const name of ["تنظيف","تلف","اختبار طابعة"]) {
      await dialog.getByRole("button",{name,exact:true}).click();
      await dialog.locator("#st-qty").fill("2.05");
      assert.match(await dialog.locator(".stk-calc").innerText(),/2[.,]173/);
      assert.match(await dialog.locator(".stk-calc").innerText(),/7[.,]95/);
      assert.ok(await dialog.locator("button[type=submit]").isEnabled());
      await dialog.locator("#st-qty").fill("11");
      assert.ok(await dialog.locator("button[type=submit]").isDisabled());
    }
    await dialog.getByRole("button",{name:"إلغاء"}).click();
    fixture.stock.items[0].cfg.parked = {QA456:3.18};
    fixture.stock.can_close = true;
    fixture.stock.ink_presses = [{id:"P",kind:"roll",width_mm:1600,name:"QA printer",idle:3,last_test:{days:3,length_m:0.15,item_code:"ROLL"}}];
    await page.reload();
    await page.locator('[data-item="ROLL"]').first().click();
    assert.match(await page.locator(".rack-current").innerText(),/7\u2069? م/);
    assert.match(await page.locator(".roll-rack").innerText(),/QA456/);
    await page.getByRole("button",{name:"صرف من اللفّة المستخدمة"}).click();
    await dialog.getByRole("button",{name:"اختبار طابعة",exact:true}).click();
    await dialog.locator("#st-qty").fill("8");
    assert.ok(await dialog.locator("button[type=submit]").isDisabled());
    await dialog.getByRole("button",{name:"إلغاء"}).click();
    await page.getByRole("button",{name:/TEST/}).click();
    const quick = page.locator(".test-editor");
    await quick.locator("#st-qty").fill("15");
    assert.equal(await quick.locator("#st-qty").inputValue(),"15");
    await quick.getByRole("button",{name:"20 سم"}).click();
    assert.match(await quick.locator(".test-preview").innerText(),/0[.,]212/);
    assert.match(await quick.locator(".test-meta").innerText(),/QA printer/);
    await quick.getByRole("button",{name:"إلغاء"}).click();
    fixture.stock.items[0].qty = 52.5;
    fixture.stock.items[0].cfg.parked = {};
    await page.reload();
    await page.locator('[data-item="ROLL"]').first().click();
    await page.getByRole("button",{name:"تأكيد لفّة واحدة مفتوحة دون خصم"}).waitFor();
    assert.equal(await page.locator(".rack-current").count(),0);
    fixture.services_overview = {items:[],target:40,stock_prices:{overhead:30,presses:[
      {id:"d1",kind:"digital",name:"Press A",width_mm:320,height_mm:450},
      {id:"d2",kind:"digital",name:"Press B",width_mm:320,height_mm:450},
      {id:"o1",kind:"offset",name:"Offset",width_mm:450,height_mm:320}
    ],rows:[{
      printing:true,item_code:"Roll",item_name:"Autocollant",uom:"م²",available:53,
      waste:10,stock:110,ink:10,cost:156,suggested:260,missing:[]
    }]}};
    await page.setViewportSize({width:1366,height:768});
    await page.goto(base+"/atelier/prices");
    await page.getByRole("button",{name:"تسعير من المخزون"}).click();
    assert.match(await page.locator(".stock-benchmarks tbody").innerText(),/260/);
    fixture.sheet_prices = {target:40,overhead:30,cycles:3,rows:[{code:"A3",name:"SRA3",need:3,
      per_sheet:4,impressions:12,stock:30,ink:36,missing:[],unit:14.3,sale:143,total:85.8,waste:0.132}]};
    const prices = page.locator(".stock-benchmarks");
    await prices.getByRole("button",{name:"رقمية",exact:true}).click();
    assert.equal(await prices.locator(".price-presses button").count(),2);
    await prices.locator(".price-presses button").last().click();
    for (const [i,v] of ["150","200","10"].entries()) await prices.locator(".price-spec input").nth(i).fill(v);
    await prices.getByRole("button",{name:"مقارنة الأسعار"}).click();
    await prices.locator("tbody").waitFor();
    assert.match(await prices.locator("tbody").innerText(),/143/);
    await prices.locator(".price-spec input").first().fill("151");
    assert.equal(await prices.locator("tbody").count(),0);
    await prices.getByRole("button",{name:"أوفست",exact:true}).click();
    assert.equal(await prices.locator(".price-presses button").count(),1);
    fixture.save_offset_profile = {base:60,plates:4,item:"",rate:10,total:100};
    await prices.getByRole("button",{name:"إعداد التكلفة"}).click();
    await prices.locator(".profile-form input").first().fill("60");
    await prices.locator(".profile-form input").last().fill("10");
    await prices.getByRole("button",{name:"حفظ الإعداد"}).click();
    await prices.getByRole("button",{name:"تعديل الإعداد"}).waitFor();
    assert.match(await prices.locator(".profile-total").innerText(),/100/);
    await prices.locator("summary").click();
    assert.equal(await prices.locator("details input").last().inputValue(),"12");
    await prices.getByRole("button",{name:"طباعة الرولو"}).click();
    await page.locator(".stock-benchmarks tbody button").click();
    await page.locator(".od-new").waitFor();
    assert.equal(await page.locator(".lb input[data-amount]").first().inputValue(),"260");
    assert.equal(await page.locator(".quote-switch button").last().getAttribute("aria-pressed"),"true");
    fixture.workshop_health={month:{start:"2026-12-01",end:"2026-12-14",income:10000,cost:6000,net:4000,
      expenses:[{name:"إيجار",amount:2000},{name:"مواد",amount:4000}],
      machines:[{name:"QA printer",press:"P",tests:159,cost:159,bottles:0,loss:0}],projects:[]},books:{},invoices:[],pending:[{name:"SO-001",title:"Print QA"}],
      presses:[],rolls:[],unvalued:[],under:[],checked:1};
    await page.goto(base+"/atelier/reports");
    await page.getByRole("tab",{name:"صحة المطبعة"}).click();
    await page.getByText("Print QA").waitFor();
    assert.equal(await page.locator(".workshop-health details").count(),9);
    await page.locator(".manager-month summary").last().click();
    await page.getByLabel("إيجار",{exact:false}).check();
    assert.match(await page.locator(".manager-month [aria-live]").innerText(),/3.333/);
    assert.deepEqual(errors, []);
    console.log("Desktop stock, order and quotation checks passed");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
