// Files are decoded locally. The saved job contains the print raster and normalized paths.
const fail=message=>{throw Error(message)};
function canvas(w,h){
  if(!(w>0&&h>0)||w*h>32000000||Math.max(w,h)>16384)fail("الصورة أكبر من 32 ميغابكسل أو أبعادها غير صالحة.");
  return Object.assign(document.createElement('canvas'),{width:w,height:h});
}
async function pageOf(file){
  const pdf=await import('./pdf-ClZ_1Nv1.js');
  pdf.GlobalWorkerOptions.workerSrc=(await import('./pdf.worker.min-BIG6p7gg.js')).default;
  const task=pdf.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false});
  task.onPassword=()=>task.destroy();
  const doc=await task.promise.catch(()=>fail('اختر PDF غير مشفّر أو احفظ AI بخيار Create PDF Compatible File.'));
  if(doc.numPages!==1){await doc.loadingTask.destroy();fail('افصل الصفحة المطلوبة في ملف واحد.')}
  return {doc,page:await doc.getPage(1),ops:pdf.OPS};
}
function ext(file){
  if(!file||file.size>24000000)fail('اختر ملفًا حتى 24 ميغابايت.');
  return file.name.split('.').pop().toLowerCase();
}
export async function printRaster(file,dpi=300){
  const kind=ext(file);
  let c;
  if(kind==='pdf'||kind==='ai'){
    const {doc,page}=await pageOf(file);
    try{
      const view=page.getViewport({scale:dpi/72});
      c=canvas(Math.ceil(view.width),Math.ceil(view.height));
      await page.render({canvasContext:c.getContext('2d'),viewport:view}).promise;
    }finally{await doc.loadingTask.destroy()}
  }else if(['tif','tiff'].includes(kind)){
    const {U}=await import('./UTIF-D-EMVI-0.js?v=18'),buf=await file.arrayBuffer(),pages=U.decode(buf);
    if(pages.length!==1)fail('اختر TIFF من صفحة واحدة.');
    const t=pages[0];c=canvas(t.t256[0],t.t257[0]);U.decodeImage(buf,t);
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(U.toRGBA8(t)),c.width,c.height),0,0);
  }else{
    if(!['png','jpg','jpeg','svg'].includes(kind))fail('صيغة الطباعة غير مدعومة.');
    const url=URL.createObjectURL(file),img=new Image();
    try{
      img.src=url;await img.decode();
      const scale=kind==='svg'?Math.min(300/96,4000/Math.max(img.naturalWidth,img.naturalHeight)):1;
      c=canvas(Math.round(img.naturalWidth*scale),Math.round(img.naturalHeight*scale));
      c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    }finally{URL.revokeObjectURL(url)}
  }
  const ctx=c.getContext('2d');ctx.globalCompositeOperation='destination-over';ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);
  const png=c.toDataURL();
  const data=png.length<700000?png:c.toDataURL('image/jpeg',.97);
  if(data.length>2796300||data==='data:,')fail('صورة الطباعة بعد التجهيز تتجاوز 2 ميغابايت. قلّل دقتها.');
  return data;
}

const round=x=>+x.toFixed(6);
const cmd=(op,points)=>[op,...points.map(round)];
const invalid='اختر ملف مسارات مغلقة فقط، بنفس أبعاد صفحة التصميم ودون نصوص أو صور.';
function valid(path){
  let open=false,segments=0;
  if(!path.length||path.length>6000)fail(invalid);
  for(const [op,...nums] of path){
    if(!Object.hasOwn({M:1,L:1,C:1,Z:1},op)||nums.length!==({M:2,L:2,C:6,Z:0})[op]||nums.some(v=>!Number.isFinite(v)||Math.abs(v)>4))fail(invalid);
    if((op==='M')===open)fail(invalid);
    if(op==='Z'&&!segments)fail(invalid);
    segments=op==='Z'?0:segments+Number(op!=='M');
    open=op!=='Z';
  }
  if(open)fail(invalid);
  return path;
}
// Preserve corners and Bezier control points for common SVG paths.
function curves(node,map){
  const d=node.getAttribute('d');
  if(node.localName!=='path'||/[aA]/.test(d))return null;
  const tokens=d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)||[];
  let i=0,x=0,y=0,op='',prev='',cx=0,cy=0,start;
  const out=[];
  const num=()=>{const n=Number(tokens[i++]);if(!Number.isFinite(n))fail(invalid);return n};
  while(i<tokens.length){
    if(/^[a-z]$/i.test(tokens[i]))op=tokens[i++];
    const name=op.toUpperCase(),rel=op!==name,px=()=>num()+(rel?x:0),py=()=>num()+(rel?y:0);
    if(!op||out.length>6000)fail(invalid);
    if(name==='Z'){
      if(!start)fail(invalid);
      [x,y]=start;out.push(['Z']);op='';prev='Z';continue;
    }
    let a,b,q,r,u,v;
    if('CSQT'.includes(name)){
      if(name==='T'||name==='S'){
        const smooth=(name==='T'?['Q','T']:['C','S']).includes(prev);
        a=smooth?2*x-cx:x;b=smooth?2*y-cy:y;
      }else{a=px();b=py()}
      if(name==='C'||name==='S'){q=px();r=py();cx=q;cy=r}
      u=px();v=py();
      if(name==='T'||name==='Q'){
        cx=a;cy=b;q=(u+2*a)/3;r=(v+2*b)/3;a=(x+2*a)/3;b=(y+2*b)/3;
      }
      out.push(cmd('C',[...map(a,b,true),...map(q,r,true),...map(u,v)]));
    }else if('MLHV'.includes(name)){
      u=name==='V'?x:px();v=name==='H'?y:py();
      out.push(cmd(name==='M'?'M':'L',map(u,v)));
      if(name==='M'){start=[u,v];op=rel?'l':'L'}
    }else fail(invalid);
    x=u;y=v;prev=name;
  }
  return valid(out);
}
function checkAspect(w,h,sticker){
  if(sticker&&Math.abs((w*sticker.heightMm)/(h*sticker.widthMm)-1)>.005)
    fail('اجعل صفحة مسار القص بنفس نسبة القطعة النهائية واتجاهها.');
}
function svgTrace(xml,sticker){
  const root=new DOMParser().parseFromString(xml,'image/svg+xml').documentElement;
  if(root.localName!=='svg'||root.querySelector('image,text,use,script,style,clipPath,mask,foreignObject,svg,polyline,line,[style*=transform]'))fail(invalid);
  const view=root.viewBox.baseVal;
  const w=view.width||root.width.baseVal.value,h=view.height||root.height.baseVal.value;
  if(!w||!h)fail('أضف viewBox إلى ملف SVG.');
  checkAspect(w,h,sticker);
  const path=[];
  for(const node of root.querySelectorAll('path,circle,ellipse,rect,polygon')){
    if(node.closest('defs'))continue;
    if(node.localName==='path'&&(!/z\s*$/i.test(node.getAttribute('d'))||(node.getAttribute('d').match(/m/ig)||[]).length!==1))fail('افصل كل محيط في مسار SVG مغلق مستقل.');
    let matrix=new DOMMatrix();
    for(let a=node;a;a=a.parentElement){
      const t=a.transform?.baseVal?.consolidate();
      if(t)matrix=new DOMMatrix([t.matrix.a,t.matrix.b,t.matrix.c,t.matrix.d,t.matrix.e,t.matrix.f]).multiply(matrix);
    }
    const map=(a,b,control=false)=>{
      const p=matrix.transformPoint({x:a,y:b}),x=(p.x-view.x)/w,y=(p.y-view.y)/h;
      if(!control&&(Math.min(x,y)<-.00001||Math.max(x,y)>1.00001))fail(invalid);
      return [x,y];
    };
    if(node.localName==='polygon'){
      const pts=Array.from(node.points);
      if(pts.length<3||pts.length>5999)fail(invalid);
      path.push(...pts.map((p,i)=>cmd(i?'L':'M',map(p.x,p.y))),['Z']);
      continue;
    }
    const exact=curves(node,map);
    if(exact){path.push(...exact);continue}
    const length=node.getTotalLength();
    if(!(length>0))fail(invalid);
    const n=Math.min(2000,Math.max(80,Math.ceil(length/Math.min(w,h)*350)));
    for(let i=0;i<n;i++){
      const p=matrix.transformPoint(node.getPointAtLength(length*i/n));
      const x=(p.x-view.x)/w,y=(p.y-view.y)/h;
      if(Math.min(x,y)<-.00001||Math.max(x,y)>1.00001)fail(invalid);
      path.push(cmd(i?'L':'M',[x,y]));
    }
    path.push(['Z']);
    if(path.length>6000)fail(invalid);
  }
  return valid(path);
}

async function pdfTrace(file,sticker){
  const {doc,page,ops}=await pageOf(file);
  try{
    const view=page.getViewport({scale:1}),list=await page.getOperatorList(),path=[],stack=[];
    checkAspect(view.width,view.height,sticker);
    let mat=new DOMMatrix(view.transform);
    for(let i=0;i<list.fnArray.length;i++){
      const op=list.fnArray[i],args=list.argsArray[i];
      if(op===ops.save)stack.push(mat);
      else if(op===ops.restore)mat=stack.pop()||mat;
      else if(op===ops.transform)mat=mat.multiply(new DOMMatrix(args));
      else if([ops.showText,ops.paintImageXObject,ops.paintInlineImageXObject,ops.paintFormXObjectBegin].includes(op))fail(invalid);
      else if(op===ops.constructPath&&args[0]!==ops.endPath){
        const data=args[1][0];
        if(!data?.length)fail(invalid);
        for(let j=0;j<data.length;){
          const type=data[j++],name=['M','L','C',null,'Z'][type];
          if(!name||path.length>6000)fail(invalid);
          const pts=[];
          for(let k=0;k<[1,1,3,0,0][type];k++){
            const p=mat.transformPoint({x:data[j++],y:data[j++]});
            const x=p.x/view.width,y=p.y/view.height;
            if(k===(type===2?2:0)&&(Math.min(x,y)<-.0001||Math.max(x,y)>1.0001))fail(invalid);
            pts.push(x,y);
          }
          path.push(cmd(name,pts));
        }
      }
    }
    return valid(path);
  }finally{await doc.loadingTask.destroy()}
}
export async function readTrace(file,sticker){
  const kind=ext(file);
  if(kind==='svg')return svgTrace(await file.text(),sticker);
  if(kind==='pdf'||kind==='ai')return pdfTrace(file,sticker);
  fail('مسار القص يحتاج SVG أو PDF أو AI متوافقًا مع PDF.');
}
export function traceFor(s){
  if(!s.cutShape&&s.asset?.trace)return valid(s.asset.trace);
  if(s.cutShape==='trace')return valid(s.trace||[]);
  if(s.cutShape==='ellipse'){
    const a=.223858,b=1-a;
    return [['M',.5,0],['C',b,0,1,a,1,.5],['C',1,b,b,1,.5,1],['C',a,1,0,b,0,.5],['C',0,a,a,0,.5,0],['Z']];
  }
  if(s.cutShape!=='rect'&&(s.cutContour||s.customContour||s.asset?.hasEmbeddedCutContour))fail('أرفق مسار القص أو اختر شكلًا صريحًا.');
  return [['M',0,0],['L',1,0],['L',1,1],['L',0,1],['Z']];
}
export function artOf(s){return s.asset?s.asset.printImage:s.printImage}
export function previewArt(v,block,items,stickers){
  const {jsx:e,jsxs:g}=v;
  return stickers.map((s,i)=>{
    let d;
    try{d=traceFor(s).map(row=>row.join(' ')).join(' ')}catch{return null}
    const image=artOf(s);
    if(!image&&!s.cutShape)return null;
    const id='ns-art-'+i;
    return g('g',{pointerEvents:'none',children:[
      e('defs',{children:g('g',{id,children:[
        /^data:image\/(png|jpeg);base64,/.test(image||'')&&e('image',{href:image,x:0,y:0,width:1,height:1,preserveAspectRatio:'none'}),
        e('path',{d,fill:'none',stroke:'#be186e',strokeWidth:.005})
      ]})}),
      ...items.filter(p=>p.groupId===s.id).map((p,k)=>e('use',{href:'#'+id,transform:'translate('+(p.x-block.x)+' '+(p.y-block.y)+') scale('+p.w+' '+p.h+')'+(p.rotated?' translate(1 0) rotate(90)':'')},k))
    ]},id)
  })
}
