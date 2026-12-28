// A print master is separate from the small raster used by the editor.
import {printRaster,readTrace} from './roll-art.js?v=19';
import {PDFDocument,PDFName,PDFArray,decodePDFRawStream,degrees} from './pdf-lib-1.17.1.js';
const name=PDFName.of;
const isCut=s=>/^(cutcontour|contourcut|trac[eé](de(coupe|découpe))?|cutline|diecut|kisscut|cutpath|decoupe|découpe|قص)$/i.test((s||'').replace(/[\s_:-]/g,''));
const bad=()=>{throw Error('تعذّر عزل خط القص بأمان. افصل المسار في طبقة CutContour وراجع التصميم.')};
const encode=blob=>new Promise((resolve,reject)=>{
  const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);
});
const fileOf=(bytes,ext,type)=>new File([bytes],'design.'+ext,{type});
const pdfFile=bytes=>fileOf(bytes,'pdf','application/pdf');
const svgFile=root=>fileOf(new XMLSerializer().serializeToString(root),'svg','image/svg+xml');
const field=(obj,key)=>obj?.lookup?.(name(key));
const text=obj=>obj?.decodeText?.()||'';

export async function svgParts(file){
  const root=new DOMParser().parseFromString(await file.text(),'image/svg+xml').documentElement;
  if(root.localName!=='svg'||root.querySelector('script,foreignObject,iframe,animate,animateTransform,set,style,video,audio,object,embed'))bad();
  for(const node of [root,...root.querySelectorAll('*')]){
    for(const a of node.attributes){
      if(/^on/i.test(a.name)||(/href|src/i.test(a.name)&&!/^#|^data:image\/(png|jpeg);base64,/i.test(a.value))||/url\s*\(\s*[^#]|@import|javascript:/i.test(a.value))bad();
    }
  }
  const isLayer=n=>Array.from(n.attributes).some(a=>['id','label','data-name','class'].includes(a.localName)&&isCut(a.value));
  const marked=Array.from(root.querySelectorAll('*')).filter(isLayer);
  let trace;
  if(marked.length){
    const cut=root.cloneNode(true);
    const trim=n=>{
      for(const child of [...n.children]){
        if(isLayer(child))continue;
        if(child.localName==='g'){trim(child);if(child.children.length)continue}
        child.remove();
      }
    };
    trim(cut);
    trace=await readTrace(svgFile(cut));
    marked.forEach(n=>n.remove());
  }
  const view=root.viewBox.baseVal;
  const w=view.width||root.width.baseVal.value,h=view.height||root.height.baseVal.value;
  if(!w||!h||!root.querySelector('path,rect,ellipse,circle,text,image,polygon,polyline,use'))bad();
  if(root.querySelector('text'))throw Error('حوّل نصوص SVG إلى مسارات أو استخدم PDF لحفظ شكل الخط.');
  for(const node of root.querySelectorAll('*')){
    for(const attr of ['width','height','x','y','cx','cy','rx','ry']){
      const value=node.getAttribute(attr);
      if(value?.endsWith('%'))node.setAttribute(attr,parseFloat(value)*(['width','x','cx','rx'].includes(attr)?w:h)/100);
    }
  }
  const {jsPDF,svg2pdf}=await import('./svg-print-19.js');
  const scale=500/Math.max(w,h),width=w*scale,height=h*scale;
  if(!view.width)root.setAttribute('viewBox','0 0 '+w+' '+h);
  root.setAttribute('width',width);root.setAttribute('height',height);
  const pdf=new jsPDF({unit:'pt',format:[width,height],orientation:w>h?'landscape':'portrait',compress:true,precision:7});
  await svg2pdf(root,pdf,{width,height});
  return {master:pdfFile(pdf.output('arraybuffer')),trace};
}

// Read PDF operators without interpreting operator-looking bytes inside strings.
function operations(src){
  const tokens=/\s+|%[^\r\n]*|\/[^\s()[\]<>/%{}]+|<<|>>|<[^>]*>|\(|[^\s()[\]<>/%{}]+|./gy;
  let args=[],match,depth=0,begin=0;
  const result=[];
  while((match=tokens.exec(src))){
    const t=match[0];
    if(/^\s|^%/.test(t))continue;
    if(t==='('){
      let i=tokens.lastIndex,n=1;
      while(n&&i<src.length){const c=src[i++];if(c==='\\')i++;else if(c==='(')n++;else if(c===')')n--}
      if(n)bad();tokens.lastIndex=i;continue;
    }
    if(t==='['||t==='<<')depth++;
    if(t===']'||t==='>>')depth--;
    if(depth)continue;
    if(/^[-+.\d/]/.test(t)){args.push(t);continue}
    if(t==='BI')bad();
    result.push({op:t,args,begin,start:match.index,end:tokens.lastIndex});begin=tokens.lastIndex;args=[];
  }
  return result;
}
async function pdfParts(file){
  const doc=await PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});
  if(doc.getPageCount()!==1)throw Error('اختر صفحة تصميم واحدة.');
  const page=doc.getPage(0),res=page.node.Resources();
  const keys=(group,match)=>(field(res,group)?.entries?.()||[]).filter(([,v])=>match(doc.context.lookup(v))).map(([k])=>k.toString());
  const spaces=keys('ColorSpace',a=>a instanceof PDFArray&&isCut(text(a.lookup(1))));
  const layers=keys('Properties',obj=>isCut(text(field(obj,'Name'))));
  if(!spaces.length&&!layers.length)return {master:pdfFile(await file.arrayBuffer())};
  const contents=page.node.Contents(),streams=contents instanceof PDFArray?contents.asArray():[contents];
  const bytes=streams.map(r=>decodePDFRawStream(doc.context.lookup(r)).decode());
  if(bytes.reduce((n,b)=>n+b.length,0)>16000000)bad();
  const src=bytes.map(b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return s}).join('\n');
  let stroke=false,extra=false,path=[],copy=0,clean='',found=0;
  const isolated=[],stack=[],tags=[];
  for(const {op,args,start,end} of operations(src)){
    const command=args.join(' ')+' '+op;
    if(op==='q'){stack.push([stroke,extra]);isolated.push('q')}
    if(op==='Q'){if(!stack.length)bad();[stroke,extra]=stack.pop();isolated.push('Q')}
    if(op==='cm')isolated.push(command);
    if(op==='BDC'||op==='BMC')tags.push(layers.includes(args.at(-1)));
    if(op==='EMC')tags.pop();
    if(op==='CS')stroke=spaces.includes(args[0]);
    if(['RG','G','K'].includes(op))stroke=false;
    if(op==='cs')extra=spaces.includes(args[0]);
    if(['rg','g','k'].includes(op))extra=false;
    if(['m','l','c','v','y','h','re'].includes(op))path.push(command);
    if(tags.includes(true)&&['Do','Tj','TJ','sh'].includes(op))bad();
    if(['S','s','f','F','f*','B','B*','b','b*','n'].includes(op)){
      const targeted=tags.includes(true)||stroke&&/^[SsBb]/.test(op)||extra&&/^[fFBb]/.test(op);
      if(targeted&&op!=='n'){
        if(!path.length||extra&&/^[Bb]/.test(op))bad();
        if(op==='s'||op.startsWith('b'))path.push('h');
        if(!['h','re'].includes(path.at(-1).trim().split(' ').at(-1)))bad();
        isolated.push(...path,'S');found++;
        clean+=src.slice(copy,start)+(/^[Bb]/.test(op)?(op.endsWith('*')?'f*':'f'):'n');copy=end;
      }
      path=[];
    }
  }
  if(!found)bad();
  const replace=async str=>{
    const content=Uint8Array.from(str,c=>c.charCodeAt(0));
    page.node.set(name('Contents'),doc.context.register(doc.context.flateStream(content)));
    return pdfFile(await doc.save({useObjectStreams:false}));
  };
  const trace=await readTrace(await replace(isolated.join('\n')));
  return {master:await replace(clean+src.slice(copy)),trace};
}

export async function importArt(file){
  const ext=file.name.split('.').pop().toLowerCase();
  if(file.size>24000000)throw Error('حجم الملف أكبر من 24 ميغابايت.');
  let master,trace;
  if(ext==='svg')({master,trace}=await svgParts(file));
  else if(ext==='pdf'||ext==='ai')({master,trace}=await pdfParts(file));
  else if(['png','jpeg','jpg'].includes(ext))master=file;
  else if(['tiff','tif'].includes(ext)){
    const {U}=await import('./UTIF-D-EMVI-0.js?v=18');
    const buf=await file.arrayBuffer(),pages=U.decode(buf),t=pages[0];
    if(pages.length!==1||!(t.t256[0]*t.t257[0]<=32000000))bad();
    U.decodeImage(buf,t);
    const c=document.createElement('canvas');c.width=t.width;c.height=t.height;
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(U.toRGBA8(t)),t.width,t.height),0,0);
    master=fileOf(await new Promise(ok=>c.toBlob(ok)),'png','image/png');
  }else throw Error('اختر PDF أو SVG أو AI متوافقًا مع PDF أو صورة.');
  if(master.size>2097152)throw Error('حجم أصل الطباعة يتجاوز 2 ميغابايت. حسّن حجم الملف دون تغيير المقاس.');
  if(master.type!=='application/pdf'){
    const bitmap=await createImageBitmap(master);
    const pixels=bitmap.width*bitmap.height;bitmap.close();
    if(pixels>32000000)throw Error('تجاوزت الصورة 32 ميغابكسل.');
  }
  const printMaster=await encode(master);
  const printImage=master.type==='application/pdf'?await printRaster(master,96):printMaster;
  let autoSource=trace?'embedded':null;
  if(!trace&&master.type==='application/pdf'){
    const pdf=await import('./pdf-ClZ_1Nv1.js');
    const doc=await pdf.getDocument({data:new Uint8Array(await master.arrayBuffer()),isEvalSupported:false}).promise;
    try{
      const page=await doc.getPage(1),view=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:1600/Math.max(view.width,view.height)});
      const c=document.createElement('canvas');
      c.width=Math.ceil(viewport.width);c.height=Math.ceil(viewport.height);
      await page.render({canvasContext:c.getContext('2d'),viewport,background:'rgba(0,0,0,0)'}).promise;
      trace=await alphaTrace(c);
      if(trace)autoSource='alpha';
    }finally{await doc.loadingTask.destroy()}
  }
  if(!trace&&master.type==='image/png'){
    trace=await alphaTrace(master);
    if(trace)autoSource='alpha';
  }
  return {printMaster:master.type==='application/pdf'?printMaster:undefined,printImage,trace,autoSource,cutShape:trace?'trace':undefined};
}
// Follow exposed pixel edges. Only accept a single unambiguous exterior.
export async function alphaTrace(file){
  const img=await createImageBitmap(file),c=document.createElement('canvas');
  const scale=Math.min(1,1600/Math.max(img.width,img.height));
  const w=c.width=Math.round(img.width*scale),h=c.height=Math.round(img.height*scale);
  const ctx=c.getContext('2d');ctx.drawImage(img,0,0,w,h);img.close();
  const data=ctx.getImageData(0,0,w,h).data;
  const on=(x,y)=>x>=0&&y>=0&&x<w&&y<h&&data[(y*w+x)*4+3]>=128;
  if(on(0,0)&&on(w-1,0)&&on(0,h-1)&&on(w-1,h-1))return;
  const edges=new Map(),stride=w+1;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    if(!on(x,y))continue;
    const i=y*stride+x;
    if(!on(x,y-1))edges.set(i,i+1);
    if(!on(x+1,y))edges.set(i+1,i+1+stride);
    if(!on(x,y+1))edges.set(i+1+stride,i+stride);
    if(!on(x-1,y))edges.set(i+stride,i);
    if(edges.size>30000)return;
  }
  const start=edges.keys().next().value,points=[];
  if(start==null)return;
  let at=start;
  do{
    points.push([at%stride,Math.floor(at/stride)]);
    const next=edges.get(at);edges.delete(at);at=next;
    if(at==null)return;
  }while(at!==start);
  if(edges.size||points.length<16)return;
  points.push(points[0]);
  const keep=new Set([0]),work=[[0,points.length-1]];
  while(work.length){
    const [a,b]=work.pop(),[x,y]=points[a],dx=points[b][0]-x,dy=points[b][1]-y;
    let max=1.1,k;
    for(let i=a+1;i<b;i++){
      const u=points[i][0]-x,v=points[i][1]-y;
      const t=Math.max(0,Math.min(1,(dx*u+dy*v)/(dx*dx+dy*dy||1)));
      const d=Math.hypot(u-dx*t,v-dy*t);
      if(d>max){max=d;k=i}
    }
    if(k){keep.add(k);work.push([a,k],[k,b])}
  }
  if(keep.size<3||keep.size>2000)return;
  const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  if(Math.max(...xs)-Math.min(...xs)<w*.2||Math.max(...ys)-Math.min(...ys)<h*.2)return;
  return [...points.filter((_,i)=>keep.has(i)).map(([x,y],i)=>[i?'L':'M',+(x/w).toFixed(6),+(y/h).toFixed(6)]),['Z']];
}

export async function printBlock(template,block,cells,designs){
  const doc=await PDFDocument.load(await template.arrayBuffer()),page=doc.getPage(0);
  const cache=new Map(),k=72/25.4;
  for(const p of cells){
    const s=designs.find(d=>d.id===p.groupId),source=s.asset||s;
    if(!cache.has(s.id)){
      const data=source.printMaster||source.printImage;
      let image,vector=false;
      if(data?.startsWith('data:application/pdf;base64,')){
        const input=await PDFDocument.load(data),pg=input.getPage(0);
        if(pg.getRotation().angle%360)throw Error('ثبّت دوران صفحة PDF قبل التصدير.');
        const {x,y,width,height}=pg.getCropBox();
        image=await doc.embedPage(pg,{left:x,bottom:y,right:x+width,top:y+height});
        vector=true;
      }else if(data?.startsWith('data:image/png;base64,'))image=await doc.embedPng(data);
      else if(data?.startsWith('data:image/jpeg;base64,'))image=await doc.embedJpg(data);
      else throw Error('راجع صورة الطباعة.');
      cache.set(s.id,{image,vector});
    }
    const {image,vector}=cache.get(s.id),b=p.bleed;
    const width=(p.w+2*b)*k,height=(p.h+2*b)*k;
    const options={x:(p.x-b)*k,y:(block.h-p.y-p.h-b)*k,width,height};
    if(p.rotated)Object.assign(options,{width:height,height:width,y:options.y+height,rotate:degrees(-90)});
    if(Math.abs(image.width*options.height/(image.height*options.width)-1)>.005)
      throw Error('راجع مقاس التصميم واتجاهه مع امتداد اللون.');
    if(vector)page.drawPage(image,options);else page.drawImage(image,options);
  }
  return new Blob([await doc.save()],{type:'application/pdf'});
}
