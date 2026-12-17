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
  const row={title:"ملصقات",qty:1000,costBasis:2754.08,total:4600,unit:4.6,economics:{cost:2754.08,profit:1845.92,margin:40.13}};
  Object.assign(row,{cutRequested:true,chosen:"A",options:[{token:"A",code:"R",piece:[40,50],length:2.83,plan:{roll:1060,groups:5,patterns:[{pitch:480,blocks:[]}]}}]});
  fixture.montage_data={presses:[{id:"roll",name:"TEST",kind:"roll",width_mm:1800}],media:[{kind:"roll",width_mm:1060,height_mm:120000,available:120,item_code:"R",item_name:"Vinyle"}]};
  const service={item_name:"ملصقات",item_code:"X",stock_uom:"قطعة",recipe:[],cost:2.7,margin:30,parts:[],price_company:4};
  const saved={id:"calc",service:"X",qty:1000,title:row.title,revision:2,at:"2026-12-17"};
  const margins={Individual:40,Company:30};
  Object.assign(fixture,{
    calc_data:{margins,services:[service],materials:[],saved:[saved],cost_types:[{value:"Autre",label:"تشغيل",material:0}]},
    services_overview:{items:[service],target:30,months:[],can_edit:true,lists:{}},
    ai_status:{configured:true,model:"test"},quote_chat:row,market_google:{google:false},
    market_search:{parts:[{text:"نتيجة الاختبار"}],links:[{title:"مثال",url:"https://example.com/"}]},
    get_calc:{...saved,data:{qty:1000,item_code:"X",lines:[]}},
    pricing_preview:{unitCost:2.75408,cost:2754.08,units:1000,uom:"قطعة",
      tiers:{Individual:{unit:4.60,total:4600,profit:1845.92},Company:{unit:3.94,total:3940,profit:1185.92}}},
    board2:{manager:true,worker:false,config:{labels:[],columns:[{id:"todo",name:"جديد",pos:1}],statuses:[]},
      cards:[{title:"طلب 1",name:"order",column:"todo",members:[],labels:[],status:[],grand_total:0,price_pending:true,per_delivered:0,check:[0,0],pending_item:"ملصق"}]}
  });
  fixture.boot.items=[service];
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage({serviceWorkers:"block"});
    const errors = [];
    page.on('pageerror', e => {errors.push(e.message);console.error(e.message);});
    page.setDefaultTimeout(6000);
    await page.route("**/*", route => {
      const {pathname} = new URL(route.request().url());
      if (pathname === assets + "app.js") {
        const source = require("node:fs").readFileSync(path.join(root, "app.js"), "utf8");
        return route.fulfill({contentType:"text/javascript",body:source+"\nwindow.testPricing = priceFor;"});
      }
      if (pathname.startsWith(assets)) {
        return route.fulfill({path:path.join(root, pathname.slice(assets.length))});
      }
      if (pathname.endsWith("atelier.api.reports2")) return route.fulfill({json:{message:null}});
      if (pathname.startsWith("/api/method/atelier.api.")) {
        return route.fulfill({json:{message:fixture[pathname.split(".").at(-1)] ?? []}});
      }
      if (!["/atelier/customers","/atelier/today","/atelier/suppliers","/atelier/stock","/atelier/prices","/atelier/reports","/atelier/orders","/atelier/calc"].includes(pathname)) return route.abort();
      return route.fulfill({contentType:"text/html; charset=utf-8", body:
        `<!doctype html><html dir="rtl" lang="ar"><link href="${assets}app.css" rel="stylesheet">
          <div id="app"></div><script>window.csrf_token="test"</script>
          <script type="module" src="${assets}app.js"></script></html>`});
    });
    const base = "https://nasaq.test";

    page.on("console", m=>{if(m.type()==="error"&&!m.text().includes("net::"))errors.push(m.text().slice(0,300));});
    const show=async path=>{await page.goto(base+"/atelier/"+path);await page.locator(".sidebar").waitFor();};
    await show("calc");
    assert.equal(await page.locator(".calc-pricing").count(),0);
    await page.getByText("أدوات الرولو والمونتاج").click();
    await page.getByText("دراسة الرولو",{exact:true}).click();
    await page.getByText("إغلاق الدراسة",{exact:true}).click();
    await page.getByText("أدوات الرولو والمونتاج").click();
    assert.equal(await page.evaluate(()=>window.testPricing(39753.37,40,18000)),3.69);
    await page.locator(".ns-coach-top button").click();
    await page.locator(".ns-coach textarea").fill("1000 ملصق 4 في 5 سم");
    await page.locator(".ns-coach textarea").press("Enter");
    await page.getByText("فتح المونتاج",{exact:true}).click();
    await page.locator('iframe[title="استوديو المونتاج الذكي"]').waitFor();
    const studio=page.frameLocator("iframe");
    fixture.recommend_studio_media={basis:"blocks",choices:[{code:"R",name:"Vinyle",width:1060,need:3,cols:12,rows:4,produced:1056,blocks:22,block_mm:245,length_mm:2895,cost:3317,sale:5530,waste:1}],short:[]};
    await studio.locator(".ns-quantity select").waitFor();
    const panel=studio.getByLabel("مقارنة الرولو");
    await panel.getByText(/5,530/).waitFor();
    await panel.getByText("معاينة هذا التوزيع").click();
    await panel.getByText("الطول الحالي").waitFor();
    assert.equal(await studio.getByLabel("طول البلوك").first().inputValue(),"245");
    delete fixture.recommend_studio_media;
    await page.getByText("العودة للدردشة",{exact:true}).first().click();
    await page.getByText("نقل تكلفة هذا المنتج للحاسبة").click();
    await page.locator(".ns-coach-top button").click();
    assert.match(await page.locator(".calc-result").innerText(),/2,754/);
    await page.locator(".ns-coach>details>summary").first().click();
    await page.locator(".ns-tier").first().waitFor();
    await page.locator(".ns-coach-top button").click();
    await page.getByText("فتح المونتاج",{exact:true}).click();
    fixture.calculate_montage={plan:{qty:1000,item_name:"Vinyle",width_mm:40,height_mm:50,
      input:{item_code:"R",studio:true,width_mm:40,height_mm:50,qty:1000,execution:{mode:"inside",tech:"roll",press:"roll"}},length_mm:2851,consumed_m2:3.02206,stock:[{need:3.023}]},
      pricing:{produced:1008,unit:4.46,cost:2671.30,sale:4460,margin:40,parts:{speed:14,cutting:200}}};
    await page.locator('iframe[title="استوديو المونتاج الذكي"]').waitFor();
    await page.evaluate(()=>{
      const frame=document.querySelector('iframe[title="استوديو المونتاج الذكي"]');
      window.dispatchEvent(new MessageEvent("message",{origin:location.origin,source:frame.contentWindow,
        data:{type:"raqmi-studio-adopt",job:{kind:"roll",item_code:"R",sheet_width:1060,sheet_height:2851,roll_feed_version:1}}}));
    });
    await page.getByText(/اعتمدت المونتاج/).waitFor();
    assert.match(await page.locator(".qc-answer").innerText(),/4,460/);
    assert.match(await page.locator(".qc-answer").innerText(),/1,008/);
    await page.locator(".ns-coach textarea").fill("شحال نبيع الحبة؟");
    await page.locator(".ns-coach textarea").press("Enter");
    await page.getByText(/بيع القطعة 4\.46/).first().waitFor({timeout:3000});
    await page.locator(".ns-coach-top button").click();
    assert.match(await page.locator(".calc-result").innerText(),/2,671/);
    const title=page.locator('input[placeholder*="لافتة مخبزة"]');
    await title.fill("تعديل يدوي");
    await page.locator(".ns-coach-top button").click();
    await page.getByText("فتح المونتاج",{exact:true}).click({timeout:3000});
    fixture.calculate_montage.pricing.cost=3000;
    fixture.calculate_montage.pricing.sale=5000;
    fixture.calculate_montage.pricing.unit=5;
    await page.locator('iframe[title="استوديو المونتاج الذكي"]').waitFor();
    await page.evaluate(()=>{
      const frame=document.querySelector('iframe[title="استوديو المونتاج الذكي"]');
      window.dispatchEvent(new MessageEvent("message",{origin:location.origin,source:frame.contentWindow,
        data:{type:"raqmi-studio-adopt",job:{kind:"roll",item_code:"R",sheet_width:1060,sheet_height:2851,roll_feed_version:1}}}));
    });
    await page.locator(".qc-answer").getByText(/5,000/).first().waitFor({timeout:4000});
    assert.equal(await title.inputValue(),"تعديل يدوي");
    assert.match(await page.locator(".calc-result").innerText(),/2,671/);
    await show("prices");
    await page.setViewportSize({width:960,height:768});
    assert.equal(await page.locator(".sv-side").count(),0);
    await page.locator(".sv-nm").first().click();
    await page.locator(".sv-side .catalog-back").click();
    await page.locator(".ns-filter").selectOption("under");
    await page.locator(".ns-filter").selectOption("all");
    await page.getByText("التسعير من حساب محفوظ").click();
    const select=page.locator(".ns-coach>details:first-of-type select");
    await select.first().selectOption("X");
    await page.locator(".ns-tier").first().waitFor();
    await page.locator(".ns-coach input[placeholder='دج']").fill("3000");
    await page.getByText(/245.92/).first().waitFor();
    await page.locator(".ns-coach-top button").click();
    await page.locator(".ns-coach textarea").fill("الزبون عرض 3000");
    await page.locator(".ns-coach textarea").press("Enter");
    await page.locator(".ns-figure").getByText(/245.92/).first().waitFor();
    await page.locator(".ns-coach-top button").click();
    await page.getByText("مقارنة أسعار السوق").click();
    await page.locator(".ns-market .input").first().fill("1000 stickers Alger");
    assert.match(await page.locator(".ns-market a").first().getAttribute("href"),/google.com\/search/);
    await page.locator(".ns-market select").selectOption("web");
    await page.getByText("ابحث في السوق",{exact:true}).click();
    await page.getByText("نتيجة الاختبار").waitFor();
    for(const width of [1366,960]){
      await page.setViewportSize({width,height:768});
      assert(await page.locator(".ns-coach").evaluate(el=>el.scrollWidth<=el.clientWidth+2));
    }
    await show("prices?calculation=calc");
    await page.locator(".ns-tier").first().waitFor();
    await page.getByText("مراجعة بنود الحساب").click();
    await page.waitForURL("**/calc?calculation=calc");
    await show("orders");
    await page.getByText(/تحتاج تدخلي/).first().click();
    await page.getByText(/أكمل السعر/).first().waitFor();
    await show("orders");
    const search=page.getByRole("searchbox",{name:"بحث في البطاقات"});
    await search.fill("zzzz");
    await page.getByText("عرض كل الطلبات",{exact:true}).first().click();
    assert.equal(await search.inputValue(),"");
    await page.locator("[data-tour=new-order]").click();
    await page.locator(".ns-order-progress").waitFor();
    fixture.customers2={rows:[]};
    fixture.suppliers2={rows:[]};
    for (const [route,name] of [["customers","customer"],["suppliers","supplier"]]){
      await show(route);
      const field=page.locator('input[name="'+name+'"]');
      await field.fill("test");
      await page.locator(".ns-search-result button").click();
      assert.equal(await field.inputValue(),"");
    }
    fixture.customer2={name:"Demo",customer_name:"Demo",balance:35100,top:[],card_files:[],orders:[],log:[],months:[],tags:[],files:[],payments:[],contacts:[]};
    fixture.customers2={rows:[fixture.customer2]};
    fixture.statement_preview={ledger:35100,unbilled:37500,total:72600};
    await page.setViewportSize({width:1366,height:900});
    await show("customers");
    await page.locator(".c4-directory-list .r3-ci").first().click();
    await page.locator(".c4-stl").click();
    const pop=page.locator(".cp-stpop");
    await pop.getByText("مخصصة").click();
    await pop.locator("input").first().fill("2026-09-01");
    await pop.locator("input").last().fill("2026-12-17");
    await pop.getByText(/72,600/).waitFor();
    if(process.env.STATEMENT_SCREENSHOT)await pop.screenshot({path:process.env.STATEMENT_SCREENSHOT});
    await pop.locator("select").selectOption("ledger");
    await pop.getByText("العربية").click();
    await pop.locator(".st-act a[href]").waitFor();
    assert.match(await pop.locator(".st-act a").getAttribute("href"),/mode=ledger&lang=ar/);
    await page.locator(".c4-stl").click();
    await page.locator(".c4-stl").click();
    assert.equal(await pop.locator("select").inputValue(),"ledger");
    await pop.locator("input").first().fill("2027-01-01");
    assert.equal(await pop.locator(".st-act a[href]").count(),0);
    fixture.customer2.can_edit=true;
    fixture.customer2.legal={};
    fixture.customer2.contacts=[];
    fixture.customer2.customer_tags=[];
    await show("customers");
    await page.locator(".r3-ci").first().click();
    await page.locator(".c4-identity .ns-face").click();
    await page.locator(".ns-picture").waitFor();
    await page.getByText("لغة المستندات وإعدادات الفوترة").click();
    assert.equal(await page.getByText(/إعفاء هذا العميل/).count(),0);
    fixture.home_today={date:"2026-12-17",due_today:[],late:[],late_count:0,money:{week:[],modes:{}},events:[],owed_orders:[],unpriced:[],waiting:[],decisions:[]};
    await show("today");
    await page.locator(".ns-day-focus").waitFor();
    assert.deepEqual(errors,[]);
    console.log("Passed calculator, pricing, market, and board checks");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
