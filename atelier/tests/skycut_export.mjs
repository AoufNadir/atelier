import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const source=await readFile(new URL("../public/atelier/skycut.js",import.meta.url),"utf8");
const {marks,blockFile}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const p={roll:1060},g={pitch:476,size:180,blocks:[
  {cols:23,rows:7,w:39,h:48,x:47,y:40},{cols:19,rows:1,w:48,h:39,x:47,y:397}
]};
assert.equal(marks(1060,476).length,4);
for(const mode of ["print","master","cut","svg"]){
  const data=await (await blockFile(p,g,18000,null,mode)).text();
  if(mode==="svg"){
    assert.equal(data.match(/<path /g).length,180);
    assert.ok(data.includes("M965 397h48v39h-48Z"));
  }else{
    assert.equal(data.match(/ h f/g)?.length||0,mode==="print"?4:0);
    assert.equal(data.match(/ (39 48|48 39) re S/g)?.length||0,mode==="print"?0:180);
    assert.equal(data.match(/\/Type \/Page /g).length,1);
    assert.ok(data.slice(Number(data.match(/startxref\n(\d+)/)[1])).startsWith("xref"));
  }
}
assert.equal((await (await blockFile(p,g,17,null,"svg")).text()).match(/<path /g).length,17);
await assert.rejects(blockFile(p,{...g,pitch:455},18000,null,"print"));
