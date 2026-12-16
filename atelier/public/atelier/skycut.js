// All geometry is in mm from the top left. Export a single block, never the full job.
const num=x=>String(+x.toFixed(6));
const encoder=new TextEncoder();
function positions(plan,group,qty){
  const limit=Math.min(qty,group.size);
  if(limit>10000 || limit<1 || group.pitch<80 || plan.roll>1350)throw Error("راجع أبعاد البلوك وعدد القطع.");
  const cells=[];
  for(const b of group.blocks){
    for(let j=0;j<b.rows;j++)for(let i=0;i<b.cols;i++){
      if(cells.length===limit)return cells;
      const x=b.x+i*(b.w+(group.gap||3)),y=b.y+j*(b.h+(group.gap||3));
      if(Math.min(x,y,plan.roll-x-b.w,group.pitch-y-b.h)<39.999 || Math.min(b.w,b.h)<5)
        throw Error("مساحة العلامات أو المقاس غير مناسب لهذه التجربة.");
      cells.push({x,y,w:b.w,h:b.h});
    }
  }
  if(cells.length!==limit)throw Error("عدد المواضع لا يطابق البلوك.");
  return cells;
}

export function marks(W,H,lanes=1){
  if(lanes===2)return [...marks(W/2,H),...marks(W/2,H).map(poly=>poly.map(([x,y])=>[x+W/2,y]))];
  // Inset 10 mm from each page edge. Outer L span 20 mm, arm width 1 mm.
  return [[10,10,1,1],[W-10,10,-1,1],[10,H-10,1,-1],[W-10,H-10,-1,-1]].map(([x,y,s,t])=>
    [[0,0],[20,0],[20,1],[1,1],[1,20],[0,20]].map(([a,b])=>[x+s*a,y+t*b]));
}

async function artwork(file,c){
  if(!file)return null;
  if(!["image/png","image/jpeg"].includes(file.type)||file.size>24000000)throw Error("اختر PNG أو JPEG حتى 24 ميغابايت.");
  const img=await createImageBitmap(file);
  try{
    const ratio=img.width/img.height;
    if(Math.min(Math.abs(ratio*c.h/c.w-1),Math.abs(ratio*c.w/c.h-1))>.005)
      throw Error("نسبة أبعاد الصورة لا تطابق القطعة. ارفع التصميم بالمقاس النهائي دون هوامش.");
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

function pdf(W,H,cells,image,mode,lanes){
  const scale=72/25.4;
  const content=[num(scale)+" 0 0 -"+num(scale)+" 0 "+num(H*scale)+" cm"];
  const rect=(x,y,w,h)=>[x,y,w,h].map(num).join(" ")+" re";
  if(mode==="print"){
    content.push("0 0 0 1 k");
    for(const pts of marks(W,H,lanes))content.push(pts.map(([x,y],i)=>x+" "+y+(i?" l":" m")).join(" ")+" h f");
  }
  if(mode!=="cut"){
    for(const {x,y,w,h} of cells){
      if(image){
        const rotate=(image.width>image.height)!==(w>h);
        const matrix=rotate?[0,h,w,0,x,y]:[w,0,0,-h,x,y+h];
        content.push("q "+matrix.map(num).join(" ")+" cm /Art Do Q");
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
    for(const c of cells)content.push(rect(c.x,c.y,c.w,c.h)+" S");
  }
  const stream=encoder.encode(content.join("\n")+"\n");
  const useArt=image&&mode!=="cut";
  const resources="<< /ColorSpace << /Cut [/Separation /CutContour /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 0 0] /N 1 >>] >> "+(useArt?"/XObject << /Art 5 0 R >>":"")+" >>";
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
  if(useArt)obj("<< /Type /XObject /Subtype /Image /Width "+image.width+" /Height "+image.height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+image.data.length+" >>",image.data);
  const start=length;
  write("xref\n0 "+offsets.length+"\n0000000000 65535 f \n");
  offsets.slice(1).forEach(n=>write(String(n).padStart(10,"0")+" 00000 n \n"));
  write("trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n");
  return new Blob(chunks,{type:"application/pdf"});
}

export async function blockFile(plan,group,qty,file,mode){
  const cells=positions(plan,group,qty),W=plan.roll,H=group.pitch;
  if(mode==="svg"){
    const paths=cells.map(({x,y,w,h})=>'<path d="M'+[x,y].map(num).join(" ")+'h'+num(w)+'v'+num(h)+'h-'+num(w)+'Z"/>');
    return new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'mm" height="'+H+'mm" viewBox="0 0 '+W+' '+H+'"><g id="CutContour" fill="none" stroke="#ff00ff" stroke-width="0.035">',paths.join(""),'</g></svg>'],{type:"image/svg+xml"});
  }
  return pdf(W,H,cells,mode==="cut"?null:await artwork(file,cells[0]),mode,plan.lanes);
}

export const BlockExport={
  props:["plan","group","qty","index","design"],
  data:()=>({error:"",busy:false,half:0}),
  computed:{file(){return this.design||null;}},
  methods:{
    async save(mode){
      this.error="";this.busy=true;
      try{
        let {plan,group,qty}=this;
        const half=plan.lanes===2?this.half:0;
        if(half){
          const roll=plan.roll/2,offset=half===2?roll:0;
          const blocks=group.blocks.filter(b=>b.x>=offset&&b.x<offset+roll).map(b=>({...b,x:b.x-offset}));
          plan={...plan,roll,lanes:1};
          group={...group,blocks,size:group.size/2};
          qty=Math.min(group.size,qty-(half-1)*group.size);
        }
        const blob=await blockFile(plan,group,qty,this.file,mode);
        const a=document.createElement("a"),url=URL.createObjectURL(blob);
        a.href=url;a.download="NASAQ-"+(this.file?"ART":"TEST")+"-B"+(this.index+1)+(half?"-half"+half:"")+"-"+mode+(mode==="svg"?".svg":".pdf");
        a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
      }catch(e){this.error=e.message;}finally{this.busy=false;}
    }
  },
  template:`<details class="qc-export"><summary>تصدير بلوك تجريبي واحد · {{Math.min(qty,group.size)}} قطعة</summary>
  <label v-if="plan.lanes===2">تصدير
    <select v-model.number="half"><option :value="0">الصف كاملًا</option>
      <option :value="1">البلوك الأيسر · {{Math.min(qty,group.size/2)}} قطعة</option>
      <option :value="2" :disabled="qty<=group.size/2">البلوك الأيمن · {{Math.max(0,qty-group.size/2)}} قطعة</option>
    </select></label>
  <p>بدون صورة تحصل على إطارات معايرة. اختر صورة واحدة بالمقاس النهائي للطباعة على خلفية بيضاء دون نزف. المعالجة محلية.</p>
  <b>{{file?'سيُطبع التصميم المختار':'وضع المعايرة · إطارات فقط'}}</b>
  <p>للقص بالكاميرا افتح الملف الموحّد، حدّد CutContour فقط للقص وأضف العلامات في SignMaster ثم اطبع منه بنسبة 100٪. لا تضف العلامات مرتين.</p>
  <div class="btn-row"><button class="cl-btn primary" type="button" :disabled="busy" @click="save('master')">ملف موحّد PDF بلا علامات</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('print')">طباعة PDF بعلامات L</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('cut')">قص PDF</button>
  <button class="cl-btn" type="button" :disabled="busy" @click="save('svg')">قص SVG</button></div>
  <small>الملفات المنفصلة تتطلب مطابقة العلامات وأصل الصفحة قبل الطباعة. علامات 20 × 20 مم على بعد 10 مم من حافة الصفحة. القص مستطيل فقط.</small>
  <p v-if="error" role="alert">{{error}}</p></details>`
};
