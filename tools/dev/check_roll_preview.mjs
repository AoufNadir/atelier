// Run from the repository root with Playwright. All requests stay in the fixture.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const b=await chromium.launch();
try {
for(const [width,n,expected,height] of [
  [1060,1000,1008,3060],[1270,1000,1008,2620],
  [1060,18000,18000,54980],[1270,18000,18060,47280]
]){
  const errors=[];
  const p=await b.newPage({viewport:{width:1750,height:1000}});
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/*',r=>{const url=new URL(r.request().url()),f=url.pathname.replace('/assets/atelier/atelier/','');
if(f==='/')return r.fulfill({contentType:'text/html',body:`<body><div data-studio-actions></div><iframe width=1700 height=950 src="/assets/atelier/atelier/printflow-studio/index.html?linked=1"></iframe><script>window.onmessage=e=>{if(e.data.type==='raqmi-studio-ready')e.source.postMessage({type:"raqmi-studio-job",context:{tech:'roll',job:{width_mm:${n===1000?38:39},height_mm:${n===1000?49:48},qty:${n}},media:{width_mm:${width},height_mm:120000,item_code:'A'},machine:{name:'test',width_mm:1350}}},'*');if(e.data.job)window.job=e.data.job}</script>`});
let file=path.join('atelier/public/atelier',f);return fs.existsSync(file)?r.fulfill({path:file}):r.abort()});
await p.goto('http://stock.test/');let a=p.frames()[1];await a.getByText("تقسيم اللفّة إلى بلوكات").click();
await a.locator('.ns-quantity select').selectOption('3');
for(const [s,x] of [['طول البلوك','200'],['فاصل أفقي','15']]){let t=a.getByLabel(s).first();await t.fill(x);await t.press("Tab");await p.waitForTimeout(450)}

  const gap=a.getByLabel('فاصل الملصقات');
  const summary=a.locator('.ns-roll-summary');
  await summary.waitFor();
  assert.equal(await a.getByText('عدد ثابت في الورقة').count(),0);
  await a.getByText('معاينة بلوك واحد').click();
  const pathData=()=>a.locator('.ns-single-pieces').getAttribute('d');
  const original=await pathData();
  const sketch=mode=>a.locator('[data-sketch="'+mode+'"] svg').innerHTML();
  const flat=await sketch('piece');
  assert.ok((await sketch('last')).includes('path'));
  assert.equal(await a.getByText('استخدام إعداد Skycut التجريبي').count(),0);
  await gap.fill('3');
  await a.locator('.ns-physical').filter({hasText:'الفاصل 3 مم'}).waitFor();
  assert.notEqual(await pathData(),original);
  assert.notEqual(await sketch('piece'),flat);
  await gap.fill('1.5');
  await gap.fill('3');
  await a.locator('.ns-physical').filter({hasText:'الفاصل 3 مم'}).waitFor();
  await gap.fill('0');
  await a.locator('.ns-physical').filter({hasText:'الفاصل 0 مم'}).waitFor();
  assert.equal(await pathData(),original);
  assert.equal(await sketch('piece'),flat);
  await a.getByText('العودة إلى الصفوف').click();
  await a.getByText('الأخير',{exact:true}).click();
  await a.locator('.ns-tile').last().click();
  await a.getByText('العودة إلى الصفوف').click();
  await p.getByText('اعتماد المخطط للمستند').click();
  await p.waitForFunction(()=>window.job);
  const j=await p.evaluate(()=>window.job);
  assert.equal(j.designs[0][2],n);
  assert.equal(j.pieces.length,expected);
  assert.equal(j.sheet_height,height);
  assert.deepEqual(errors,[]);
  console.log(width,n,expected,height,'OK');
  await p.close();
}
} finally {await b.close()}
