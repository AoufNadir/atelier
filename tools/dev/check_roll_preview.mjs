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
if(width===1060&&n===1000){
  const trace=await a.evaluate(async()=>{
    const {importArt}=await import('/assets/atelier/atelier/printflow-studio/assets/auto-trace.js?v=19');
    const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 38 49"><rect width="38" height="49" fill="green"/><path id="CutContour" d="M 1 1 H 37 L 19 48 Z"/></svg>';
    const design=await importArt(new File([svg],'label.svg',{type:'image/svg+xml'}));
    const c=document.createElement('canvas');c.width=380;c.height=490;
    const ctx=c.getContext('2d');ctx.beginPath();ctx.arc(190,245,150,0,2*Math.PI);ctx.fill();
    const png=await importArt(new File([await new Promise(ok=>c.toBlob(ok))],'label.png',{type:'image/png'}));
    return [design.autoSource,design.trace.length,design.printMaster.startsWith('data:application/pdf;'),png.autoSource,png.trace.at(-1)[0]];
  });
  assert.deepEqual(trace,['embedded',4,true,'alpha','Z']);
}
await a.locator('.ns-quantity select').selectOption('3');
for(const [s,x] of [['طول البلوك','200'],['فاصل أفقي','15']]){let t=a.getByLabel(s).first();await t.fill(x);await t.press("Tab");await p.waitForTimeout(450)}

  const gap=a.getByRole('textbox',{name:'فاصل الملصقات'});
  const summary=a.locator('.ns-roll-summary');
  await summary.waitFor(); await p.waitForTimeout(900);
  assert.equal(await a.getByText('عدد ثابت في الورقة').count(),0);
  async function move(name,vertical=false,local=false){
    const el=a.locator('.ns-grip[aria-label="'+name+'"]');
    const initial=Number(await el.getAttribute('aria-valuenow'));
    const box=await el.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
    await p.mouse.move(x,y);
    await p.mouse.down();
    await p.mouse.move(x+(vertical?0:4),y+(vertical?4:0),{steps:4});
    assert.equal(await a.locator('.ns-grip').first().locator('..').locator('line').count(),1);
    if(await a.locator('.ns-block .ns-grip').count()){
      await a.locator('.ns-bottom-line[data-live=true]').waitFor({timeout:4000});
      assert.match(await a.locator('.ns-bottom-line').innerText(),/م سحب/);
    }
    await p.mouse.up();
    await p.waitForTimeout(700);
    assert.ok(Number(await el.getAttribute('aria-valuenow'))>initial,name);
    if(name.startsWith('الفاصل '))assert.notEqual(await spacing(),originalSpacing);
    if(local)return;
    const target=name==='الهامش الجانبي للّفة'?'فراغ إضافي':name==='الفاصل الأفقي'?'فاصل أفقي':name==='الفاصل الطولي'?'فاصل طولي':name;
    if(name==='الهامش الجانبي للّفة')await a.getByText('تقسيم العرض وسحب اللفّة',{exact:true}).click();
    if(name==='موضع علامات القص'||name==='هامش كل جانب'){
      if(!await a.locator('#ns-registration[open]').count())await a.getByText('ضبط علامات القص').click();
      await a.getByLabel(name==='هامش كل جانب'?'المسافة بين العلامة':'بُعدها عن الحافة').first().fill(name==='هامش كل جانب'?'0':'8');
    }else await a.getByLabel(target).first().fill(String(initial));
    await p.waitForTimeout(720);
    assert.equal(Number(await el.getAttribute('aria-valuenow')),initial,name);
  }
  const spacing=()=>a.locator('[data-sketch="spacing"] svg').innerHTML();
  const originalSpacing=await spacing();
  await move('الفاصل الأفقي');
  assert.equal(await spacing(),originalSpacing);
  await move('الفاصل الطولي',true);
  assert.equal(await spacing(),originalSpacing);
  await move('الهامش الجانبي للّفة');
  await a.getByText('معاينة بلوك واحد').click();
  const selectBlock=a.locator('.ns-block .ns-bar select');
  const gripValue=name=>a.locator('.ns-grip[aria-label="'+name+'"]').getAttribute('aria-valuenow');
  await a.getByText('هذا البلوك فقط',{exact:true}).click();
  for(const key of ['فاصل الملصقات','هامش كل جانب','موضع علامات القص']){
    const old=await gripValue(key);
    await move(key,false,true);
    const changed=await gripValue(key);
    await selectBlock.selectOption('1');
    assert.equal(await gripValue(key),old);
    await selectBlock.selectOption('0');
    assert.equal(await gripValue(key),changed);
  }
  await a.getByText('إعادة البلوك للإعدادات العامة').click();
  await p.waitForTimeout(850);
  assert.equal(await gripValue('فاصل الملصقات'),'0');
  await a.getByText('جميع البلوكات',{exact:true}).click();
  await move('فاصل الملصقات');
  await move('هامش كل جانب');
  await move('موضع علامات القص');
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
  assert.equal(new Set(j.pieces.map(p=>p.slice(3,5).join("x"))).size,1,"regular label direction");
  assert.equal(j.sheet_height,height);
  assert.deepEqual(errors,[]);
  console.log(width,n,expected,height,'OK');
  await p.close();
}
} finally {await b.close()}
