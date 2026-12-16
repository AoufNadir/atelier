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

const angles=marks(1270,455,3,{size:9,stroke:1.5,left:8},[400,440,430]);
assert.equal(angles.length,12);
assert.deepEqual(angles[4].slice(0,3),[[408,10],[417,10],[417,11.5]]);
assert.deepEqual(marks(1060,480,2,{hidden:true}),[]);
const grid={pitch:184,size:4,gap:2,gapY:4,blocks:[{x:40,y:40,cols:2,rows:2,w:40,h:50}]};
const paths=await (await blockFile({roll:200},grid,4,null,"svg")).text();
assert.match(paths,/M82 94h40/);
const disabled=await (await blockFile({roll:200,registration:{hidden:true}},grid,4,null,"print")).text();
assert.equal(disabled.includes(" h f"),false);

const narrow={roll:212,marginX:25,marginY:25,registration:{size:9}};
const small={pitch:98,size:2,gap:.5,blocks:[{cols:2,rows:1,w:39,h:48,x:25,y:25}]};
assert.ok((await blockFile(narrow,small,2,null,"print")).size);
await assert.rejects(blockFile({...narrow,registration:{size:20}},small,2,null,"print"),/هامش/);

const shifted=marks(1060,400,2,{size:9},[530,530],{gutterX:6,gutterY:8});
assert.equal(shifted.length,8);
assert.deepEqual(shifted[0][0],[13,14]);
assert.deepEqual(shifted[4][0],[543,14]);
