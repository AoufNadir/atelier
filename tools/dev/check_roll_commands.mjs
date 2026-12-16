import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const file=new URL("../../atelier/public/atelier/printflow-studio/assets/roll-grid.js",import.meta.url);
const {parseRoll,grid}=await import("data:text/javascript;base64,"+(await readFile(file)).toString("base64"));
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
