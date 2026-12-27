// All geometry is in mm from the top left. Export a single block, never the full job.
const num=x=>String(+x.toFixed(6));
const encoder=new TextEncoder();
function positions(plan,group,qty){
  const limit=Math.min(qty,group.size);
  if(limit>10000 || limit<1 || group.pitch<2*(plan.marginY||40) || plan.roll>1350)throw Error("راجع أبعاد البلوك وعدد القطع.");
  const cells=[];
  for(const b of group.blocks){
    for(let j=0;j<b.rows;j++)for(let i=0;i<b.cols;i++){
      if(cells.length===limit)return cells;
      const x=b.x+i*(b.w+(group.gap||3)),y=b.y+j*(b.h+(group.gapY||group.gap||3));
      if(Math.min(x,plan.roll-x-b.w)<(plan.marginX||40)-.001 || Math.min(y,group.pitch-y-b.h)<(plan.marginY||40)-.001 || Math.min(b.w,b.h)<5)
        throw Error("مساحة العلامات أو المقاس غير مناسب لهذه التجربة.");
      cells.push({x,y,w:b.w,h:b.h});
    }
  }
  if(cells.length!==limit)throw Error("عدد المواضع لا يطابق البلوك.");
  return cells;
}

export function frameError(plan,c={}){
  if(c.hidden)return "";
  const size=c.size===9?9:20;
  const reserve=k=>Math.min(38-size,Math.max(5,Number(c[k])||10))+size+(Number(c.bleed)||0)+2;
  return Math.max(reserve("left"),reserve("right"))>(plan.marginX||40)-(plan.gutterX||0)/2||Math.max(reserve("top"),reserve("bottom"))>(plan.marginY||40)-(plan.gutterY||0)/2
    ?"كبّر هامش البلوك أو صغّر العلامات واترك 2 مم بعد النزف.":"";
}

export function marks(W,H,lanes=1,config={},widths,plan={}){
  if(config.hidden)return [];
  const segments=widths||Array(lanes).fill(W/lanes);
  const size=config.size===9?9:20;
  const t=Math.min(2,Math.max(.5,Number(config.stroke)||1));
  const inset=k=>((k==="left"||k==="right"?plan.gutterX:plan.gutterY)||0)/2+Math.min(38-size,Math.max(5,Number(config[k])||10));
  let offset=0;
  return segments.flatMap(w=>{
    const a=offset+inset("left"),b=offset+w-inset("right"),c=inset("top"),d=H-inset("bottom");
    offset+=w;
    return [[a,c,1,1],[b,c,-1,1],[a,d,1,-1],[b,d,-1,-1]].map(([x,y,s,u])=>
      [[0,0],[size,0],[size,t],[t,t],[t,size],[0,size]].map(([i,j])=>[x+s*i,y+u*j]));
  });
}

async function artwork(file,c){
  if(!file)return null;
  if(!["image/png","image/jpeg"].includes(file.type)||file.size>24000000)throw Error("اختر PNG أو JPEG حتى 24 ميغابايت.");
  const img=await createImageBitmap(file);
  try{
    const ratio=img.width/img.height;
    if(Math.min(Math.abs(ratio*c.h/c.w-1),Math.abs(ratio*c.w/c.h-1))>.005)
      throw Error("نسبة أبعاد الصورة لا تطابق القطعة. ارفع التصميم بمقاس الطباعة مع النزف المحدد.");
    if(img.width*img.height>32000000)throw Error("الصورة كبيرة جدًا. صغّرها إلى 32 ميغابكسل.");
    const canvas=document.createElement("canvas");
    canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,img.width,img.height);ctx.drawImage(img,0,0);
    const jpg=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.98));
    if(!jpg)throw Error("تعذّر تجهيز التصميم.");
    return {width:img.width,height:img.height,data:new Uint8Array(await jpg.arrayBuffer())};
  }finally{img.close();}
}

function pdf(W,H,cells,image,mode,plan){
  const scale=72/25.4;
  const content=[num(scale)+" 0 0 -"+num(scale)+" 0 "+num(H*scale)+" cm"];
  const rect=(x,y,w,h)=>[x,y,w,h].map(num).join(" ")+" re";
  if(mode==="print"){
    content.push("0 0 0 1 k");
    if(plan.block){
      const b=plan.block,x=b.markOffsetMm+(b.padX||0),y=b.markOffsetMm+(b.padY||0),len=b.markLengthMm;
      content.push("0 0 0 1 K "+num(b.stroke||1)+" w");
      for(const [i,j,u,v] of [[x,y+(b.arrowMm||0),1,1],[W-x,y+(b.arrowMm||0),-1,1],[x,H-y,1,-1],[W-x,H-y,-1,-1]])
        content.push([num(i),num(j+v*len),"m",num(i),num(j),"l",num(i+u*len),num(j),"l S"].join(" "));
      if(b.arrowMm){
        const a=b.arrowMm;
        content.push([num(W/2),num(a*.2),"m",num(W/2+a*.32),num(a*.75),"l",num(W/2-a*.32),num(a*.75),"l h f"].join(" "));
      }
      if(b.mid)for(const [i,u] of [[x,1],[W-x,-1]])content.push([num(i),num(H/2),"m",num(i+u*len),num(H/2),"l S"].join(" "));
    }else for(const pts of marks(W,H,plan.lanes,plan.registration,plan.widths,plan))content.push(pts.map(([x,y],i)=>x+" "+y+(i?" l":" m")).join(" ")+" h f");
  }
  if(mode!=="cut"){
    for(const {x,y,w,h,rotated,art=0,bleed} of cells){
      if(image){
        const rotate=plan.block?rotated:(image.width>image.height)!==(w>h);
        const b=bleed??plan.registration?.bleed??0,W=w+2*b,H=h+2*b;
        const matrix=rotate?[0,H,W,0,x-b,y-b]:[W,0,0,-H,x-b,y+h+b];
        content.push("q "+matrix.map(num).join(" ")+" cm /Art"+art+" Do Q");
      }else{
        // Two inset witness lines reveal drift along every edge.
        content.push("0 0 0 1 K 0.15 w "+rect(x+.5,y+.5,w-1,h-1)+" S",
          "1 0 0 0 K 0.15 w "+rect(x+1,y+1,w-2,h-2)+" S");
        const a=x+w/2,b=y+h/2;
        content.push("0 0 0 1 K "+[a-1.5,b,"m",a+1.5,b,"l",a,b-1.5,"m",a,b+1.5,"l S"].join(" "));
      }
    }
  }
  if(mode!=="print"){
    content.push("/Cut CS 1 SCN 0.035 w");
    for(const c of cells){
      if(!c.trace){content.push(rect(c.x,c.y,c.w,c.h)+" S");continue;}
      for(const [op,...coords] of c.trace){
        const points=[];
        for(let j=0;j<coords.length;j+=2){
          const u=coords[j],v=coords[j+1];
          points.push(num(c.x+c.w*(c.rotated?1-v:u)),num(c.y+c.h*(c.rotated?u:v)));
        }
        content.push(points.join(" ")+" "+({M:"m",L:"l",C:"c",Z:"h"})[op]);
      }
      content.push("S");
    }
  }
  const stream=encoder.encode(content.join("\n")+"\n");
  const useArt=image&&mode!=="cut";
  const assets=useArt?(Array.isArray(image)?image:[image]):[];
  const resources="<< /ColorSpace << /Cut [/Separation /CutContour /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>] >> "+(useArt?"/XObject << "+assets.map((_,i)=>"/Art"+i+" "+(5+i)+" 0 R").join(" ")+" >>":"")+" >>";
  const chunks=[],offsets=[0];let length=0;
  function write(x){const bytes=typeof x==="string"?encoder.encode(x):x;chunks.push(bytes);length+=bytes.length;}
  function obj(value,bytes){
    offsets.push(length);write((offsets.length-1)+" 0 obj\n"+value);
    if(bytes){write("\nstream\n");write(bytes);write("\nendstream");}
    write("\nendobj\n");
  }
  write("%PDF-1.4\n");
  obj("<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>");
  obj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+num(W*scale)+" "+num(H*scale)+"] /Resources "+resources+" /Contents 4 0 R >>");
  obj("<< /Length "+stream.length+" >>",stream);
  for(const image of assets)obj("<< /Type /XObject /Subtype /Image /Width "+image.width+" /Height "+image.height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+image.data.length+" >>",image.data);
  const start=length;
  write("xref\n0 "+offsets.length+"\n0000000000 65535 f \n");
  offsets.slice(1).forEach(n=>write(String(n).padStart(10,"0")+" 00000 n \n"));
  write("trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n");
  return new Blob(chunks,{type:"application/pdf"});
}

export async function studioBlockPDF(block,items,designs,mode,showMarks){
  const {traceFor,artOf}=await import('./printflow-studio/assets/roll-art.js?v=19');
  if(!Array.isArray(designs))designs=[designs];
  const cells=[],assets=[],selected=new Map();
  let nodes=0;
  for(const p of items){
    const design=designs.find(s=>s.id===p.groupId);
    if(!design)throw Error('راجع ربط القطع بالتصاميم.');
    const bleed=p.bleed?.left||0;
    if(!selected.has(design)){
      const trace=traceFor(design);
      selected.set(design,{trace,art:assets.length,bleed});
    }
    const entry=selected.get(design);
    if(mode==='print'&&['left','right','top','bottom'].some(k=>(p.bleed?.[k]||0)!==entry.bleed))
      throw Error('يجب توحيد امتداد اللون على جوانب كل تصميم.');
    nodes+=entry.trace.length;
    if(mode==='cut'&&nodes>1200000)throw Error('بسّط المسار أو قلّل عدد القطع في البلوك.');
    cells.push({...entry,groupId:p.groupId,x:p.x-block.x,y:p.y-block.y,w:p.w,h:p.h,rotated:p.rotated});
  }
  const template=pdf(block.w,block.h,mode==='print'?[]:cells,null,mode,{block:showMarks?block:null,registration:{hidden:!showMarks}});
  if(mode!=='print')return template;
  const {printBlock}=await import('./printflow-studio/assets/auto-trace.js?v=19');
  return printBlock(template,block,cells,designs);
}

/* One block of the montage page. Printing without artwork gives a calibration sheet: the same marks and frames that show any drift. */
export async function montageBlockPDF(block,cells,design,mode){
  const {traceFor}=await import('./printflow-studio/assets/roll-art.js?v=19');
  const trace=traceFor(design),art=design.printMaster||design.printImage;
  const rows=cells.map(c=>({...c,trace,groupId:design.id,bleed:c.bleed.left}));
  if(mode==='cut')return pdf(block.w,block.h,rows,null,'cut',{block});
  if(!art)return pdf(block.w,block.h,rows,null,'print',{block});
  if(cells.some(c=>['right','top','bottom'].some(k=>c.bleed[k]!==c.bleed.left)))throw Error('امتداد اللون مختلف بين الجهات. اختر «امتداد لكل نسخة» ثم أعد التصدير.');
  const {printBlock}=await import('./printflow-studio/assets/auto-trace.js?v=19');
  return printBlock(pdf(block.w,block.h,[],null,'print',{block}),block,rows,[design]);
}
/* The whole run: each block is drawn once and placed where the layout puts it. A page holds whole rows and stays under the 5 m that PDF readers accept. */
export async function montageRunPDF(W,H,places,files,most=5000){
  const {PDFDocument}=await import('./printflow-studio/assets/pdf-lib-1.17.1.js');
  const doc=await PDFDocument.create(),k=72/25.4,parts=new Map();
  for(const [key,blob] of files)parts.set(key,(await doc.embedPdf(await blob.arrayBuffer(),[0]))[0]);
  const tops=[...new Set(places.map(p=>p.y))].sort((a,b)=>a-b);
  let from=0;
  tops.forEach((y,i)=>{
    const end=tops[i+1]??H,start=tops[from]===tops[0]?0:tops[from];
    if(i<tops.length-1&&(tops[i+2]??H)-start<=most)return;
    if(end-start>most+80)throw Error('البلوك أطول من 5 أمتار. قلّل طوله للتصدير.');
    const page=doc.addPage([W*k,(end-start)*k]);
    for(const p of places)if(p.y>=start&&p.y<end)page.drawPage(parts.get(p.key),{x:p.x*k,y:(end-p.y-p.h)*k});
    from=i+1;
  });
  return {blob:new Blob([await doc.save()],{type:'application/pdf'}),pages:doc.getPageCount()};
}

export async function blockFile(plan,group,qty,file,mode){
  if(mode!=='cut'&&frameError(plan,plan.registration))throw Error(frameError(plan,plan.registration));
  const cells=positions(plan,group,qty),W=plan.roll,H=group.pitch;
  if(mode==="svg"){
    const paths=cells.map(({x,y,w,h})=>'<path d="M'+[x,y].map(num).join(" ")+'h'+num(w)+'v'+num(h)+'h-'+num(w)+'Z"/>');
    return new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'mm" height="'+H+'mm" viewBox="0 0 '+W+' '+H+'"><g id="CutContour" fill="none" stroke="#ff00ff" stroke-width="0.035">',paths.join(""),'</g></svg>'],{type:"image/svg+xml"});
  }
  const bleed=plan.registration?.bleed||0;
  if(file&&mode!=="cut"&&(![0,.5,1,1.5,2].includes(bleed)||2*bleed>Math.min(group.gap||3,group.gapY||group.gap||3)))throw Error("راجع النزف والفاصل.");
  const first={w:cells[0].w+2*bleed,h:cells[0].h+2*bleed};
  return pdf(W,H,cells,mode==="cut"?null:await artwork(file,first),mode,plan);
}

export const BlockExport={
  props:["plan","group","qty","index","design","selected"],
  data(){return {error:"",busy:false,half:this.selected||0};},
  watch:{selected(v){this.half=v||0;}},
  computed:{
    file(){return this.design||null;},
    counts(){
      let left=this.qty;
      const n=this.plan.lanes||1;
      return (this.group.laneCounts||Array(n).fill(this.group.size/n)).map(size=>{
        const used=Math.min(left,size);left-=used;return used;
      });
    }
  },
  methods:{
    async save(mode){
      this.error="";this.busy=true;
      try{
        let {plan,group,qty}=this;
        const half=plan.lanes>1?this.half:0;
        if(half){
          const widths=plan.widths||Array(plan.lanes).fill(plan.roll/plan.lanes);
          const roll=widths[half-1],offset=widths.slice(0,half-1).reduce((a,b)=>a+b,0);
          const blocks=group.blocks.filter(b=>b.x>=offset&&b.x<offset+roll).map(b=>({...b,x:b.x-offset}));
          group={...group,blocks,size:this.counts[half-1]};
          plan={...plan,roll,lanes:1,widths:[roll]};
          qty=group.size;
        }
        const blob=await blockFile(plan,group,qty,this.file,mode);
        const a=document.createElement("a"),url=URL.createObjectURL(blob);
        a.href=url;a.download="NASAQ-"+(this.file?"ART":"TEST")+"-B"+(this.index+1)+(half?"-half"+half:"")+"-"+mode+(mode==="svg"?".svg":".pdf");
        a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
      }catch(e){this.error=e.message;}finally{this.busy=false;}
    }
  },
  template:`<details class="qc-export"><summary>تصدير {{half?"بلوك "+half:"الصف"}} · {{half?counts[half-1]:Math.min(qty,group.size)}} قطعة</summary>
  <label v-if="plan.lanes>1">تصدير
    <select v-model.number="half"><option :value="0">الصف كاملًا</option>
      <option v-for="i in plan.lanes" :value="i" :disabled="!counts[i-1]">بلوك {{i}} من اليسار · {{counts[i-1]}} قطعة</option>
    </select></label>
  <p>بدون صورة تحصل على إطارات معايرة. اختر صورة واحدة بمقاس الطباعة مع النزف المحدد. المعالجة محلية.</p>
  <b>{{file?'سيُطبع التصميم المختار':'وضع المعايرة · إطارات فقط'}}</b>
  <p>للقص بالكاميرا افتح الملف الموحّد، حدّد CutContour فقط للقص وأضف العلامات في SignMaster ثم اطبع منه بنسبة 100٪. لا تضف العلامات مرتين.</p>
  <div class="btn-row"><button class="cl-btn primary" type="button" :disabled="busy" @click="save('master')">ملف موحّد PDF بلا علامات</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('print')">طباعة PDF {{plan.registration?.hidden?"بلا علامات":"بعلامات L"}}</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('cut')">قص PDF</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('svg')">قص SVG</button></div>
  <small>الملفات المنفصلة تتطلب مطابقة العلامات وأصل الصفحة قبل الطباعة. راجع مواضع العلامات قبل التشغيل. القص مستطيل فقط.</small>
  <p v-if="error" role="alert">{{error}}</p></details>`
};
