import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const file=new URL("../../atelier/public/atelier/printflow-studio/assets/roll-grid.js",import.meta.url);
const art="data:text/javascript;base64,"+(await readFile(new URL("./roll-art.js",file))).toString("base64");
const {allocate,batchFor,parseRoll,grid,centerBlocks,fillTail,fitMarks}=await import("data:text/javascript;base64,"+Buffer.from((await readFile(file,"utf8")).replace(/\.\/roll-art\.js\?v=\d+/,art)).toString("base64"));
const c={lengthMm:200,gapMm:20,markOffsetMm:8,paddingMm:12,markLengthMm:12};
const change=parseRoll("قسم على ٣ بطول 48 سم وفاصل عرضي 6 مم",c,1060,0);
const plan={...c,...change.changes};
assert.equal(plan.lengthMm,480);
assert.equal(plan.columns,3);
assert.equal(plan.acrossGap,6);
const next=parseRoll("فاصل طولي ٥ مم، فراغ جانبي 1 سم",plan,1060,0);
assert.equal(next.changes.gapMm,5);
assert.equal(grid({...plan,...next.changes},1060).offsets[0],10);
for(const text of ["قسم على 3 واحذف شيئا","فاصل طولي 3 مم وكل صف منفصل","طول 3 سم","قسم على 21","طول 5 سم وطول 6 سم","فاصل عرضي ٦"]) {
  assert.throws(()=>parseRoll(text,plan,1060,0),text);
}
console.log("Roll commands OK");

// The first row has room for another label and another block, not another feed.
const block=(i,x,y,c)=>({index:i,x,y,h:100,w:c.widthMm,innerX:x+10,innerY:y+10,innerW:c.widthMm-20,innerH:80});
const config={columns:2,lengthMm:100,paddingMm:8,markOffsetMm:2,acrossGap:5,widthMm:100,fillLast:true};
const groups=[{id:'label',quantity:1,widthMm:35,heightMm:70}];
const cells=[block(1,0,0,config)];
const pieces=[{x:10,y:20,w:35,h:70}];
const solve=()=>({placed:[{x:10,y:20,w:35,h:70},{x:45,y:20,w:35,h:70}]});
const run=(designs,settings)=>fillTail(designs,settings,grid(settings,205),0,cells,pieces,block,solve);
run(groups,{...config,fillLast:false});
run([...groups,...groups],config);
assert.equal(pieces.length,1);
run(groups,config);
assert.equal(groups[0].quantity,1);
assert.equal(cells.length,2);
assert.equal(pieces.length,4);
centerBlocks(cells,pieces);
assert.deepEqual(pieces.map(p=>[p.x,p.y]),[[15,15],[50,15],[120,15],[155,15]]);
const edge=[{x:20,y:10,w:70,h:70,bleed:{left:10}}];
centerBlocks(cells,edge);
assert.deepEqual([edge[0].x,edge[0].y],[20,15]);
console.log("Same-row fill, centering and bleed OK");

const original={rollBlocks:[{x:0,y:0,w:200,h:150,innerX:19,innerY:19,innerW:162,innerH:112}]};
const ink=[{x:34.5,y:27.5,w:131,h:95}];
const fitted=fitMarks({rollBlocks:{hugInk:true}},original,ink);
assert.equal(fitted.rollBlocks[0].padX,15.5);
assert.equal(fitted.rollBlocks[0].padY,8.5);
assert.equal(original.rollBlocks[0].padX,undefined);
ink[0].bleed={left:2,bottom:1};
const protectedBox=fitMarks({rollBlocks:{hugInk:true}},original,ink).rollBlocks[0];
assert.equal(protectedBox.padX,13.5);
assert.equal(protectedBox.padY,7.5);

// Identical sizes use one geometry while every copy keeps its own design.
const designs=['a','b'].map(id=>({id,widthMm:39,heightMm:48,quantity:9000}));
const batch=batchFor(designs,{widthMm:343,lengthMm:200});
assert.equal(batch.length,1);
const slots=Array.from({length:24},(_,x)=>({x,groupId:'a'}));
const mixed=allocate(batch,designs,slots);
assert.equal(mixed.filter(p=>p.groupId==='b').length,12);
assert.equal(slots[1].groupId,'a');
assert.equal(batchFor([designs[0],{...designs[1],widthMm:42}],c).length,2);
const {traceFor}=await import(art);
assert.equal(traceFor({cutShape:'ellipse'}).filter(row=>row[0]==='C').length,4);
assert.throws(()=>traceFor({cutShape:'trace',trace:[['M',0,0],['L',1,1]]}));
assert.throws(()=>traceFor({customContour:true}));
console.log("Multiple designs and closed contour checks OK");
