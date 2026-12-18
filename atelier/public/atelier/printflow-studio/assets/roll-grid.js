import {printRaster,readTrace,artOf,previewArt} from './roll-art.js?v=19';
// Rank complete, uniform rows by physical feed, then surplus and cuts.
// 700 mm is a search preference only. Operators can still enter longer grids.
export function bestRollGrid(job, width, margins, cfg, orientation) {
  const gap=job.gap_mm||0, qty=job.qty;
  const usable=width-Math.max(20,margins.left)-Math.max(20,margins.right);
  const border=2*(cfg.paddingMm+cfg.markOffsetMm);
  const pitch=Math.max(cfg.gapMm,margins.top+margins.bottom);
  let best=null;
  for(const dir of ['vertical','horizontal']){
    if(orientation!=='auto' && orientation!==dir)continue;
    const a=(dir==='vertical'?Math.min:Math.max)(job.width_mm,job.height_mm);
    const b=dir==='vertical'?Math.max(job.width_mm,job.height_mm):Math.min(job.width_mm,job.height_mm);
    for(let columns=1;columns<=20;columns++){
      const w=(usable-(columns-1)*cfg.acrossGap)/columns;
      const cols=Math.floor((w-border+gap+1e-7)/(a+gap));
      if(cols<1)break;
      for(let rows=1;rows<=Math.min(700,qty);rows++){
        const lengthMm=Math.ceil((border+(cfg.arrowMm||0)+rows*(b+gap)-gap-1e-8)*10000)/10000;
        if(lengthMm>700)break;
        if(lengthMm<50)continue;
        const capacity=columns*cols*rows, feeds=Math.ceil(qty/capacity);
        const produced=feeds*capacity, blocks=feeds*columns;
        if(produced>30000||blocks>10000)continue;
        const length=feeds*lengthMm+(feeds-1)*pitch;
        if(!best||length<best.length||(length===best.length&&(produced<best.produced||
          (produced===best.produced&&blocks<best.blocks)))){
          best={length,produced,blocks,config:{enabled:true,columns,lengthMm,fillLast:true,
            manualGrid:{cols,rows,span:cols*(a+gap)-gap,orientation:dir,autoLength:lengthMm}}};
        }
      }
    }
  }
  return best?.config||{enabled:true,columns:2,lengthMm:284,fillLast:true};
}
// Physical millimetres, independent of the display unit.
export function grid(config,width){
  const count=config.columns||1, gap=config.acrossGap||0;
  const available=width-gap*(count-1);
  const total=config.widthMode==='custom'?config.widthMm:available;
  const x=(available-total)/2, edges=[0,...(config.edges||[]),1];
  const sizes=Array.from({length:count},(_,i)=>edges.length===count+1?
    total*(edges[i+1]-edges[i]):total/count);
  const inset=config.paddingMm+config.markOffsetMm;
  if(!Number.isInteger(count)||count<1||count>20||gap<0||total>available+.001||
     Math.min(...sizes,config.lengthMm)<=2*inset||sizes.some(v=>!Number.isFinite(v)))
    return {error:"لا تتسع البلوكات مع الهوامش. قلّل التقسيم أو الفاصل."};
  if(config.lengthMm-(config.arrowMm||0)<=2*inset||Math.min(...sizes,config.lengthMm-(config.arrowMm||0))<=2*(config.markLengthMm+config.markOffsetMm))
    return {error:"كبّر البلوك ليتسع للمثلث وعلامات القص أو قلّل طول العلامة."};
  return {count,sizes,offsets:sizes.map((_,i)=>x+gap*i+sizes.slice(0,i).reduce((a,b)=>a+b,0))};
}
// Enlarged top-left corner. Dashed line is the printable limit.
function corner(v,inset,offset,length,left=inset,top=inset,stroke=1){
  const {jsx:e,jsxs:g}=v;
  const scale=Math.min(60/Math.max(12,inset),95/(offset+length));
  const m=offset*scale,l=length*scale,b=inset*scale;
  const dx=left*scale,dy=top*scale;
  return g('svg',{'aria-label':'تكبير الزاوية العلوية اليسرى',viewBox:'-1 -1 165 106',overflow:'hidden',className:'ns-corner',children:[
    e('rect',{width:165,height:106,fill:'#fff5e4',stroke:'#94afc0'}),
    e('rect',{x:b,y:b,width:165,height:106,fill:'white'}),e('path',{d:'M165 '+b+'H'+b+'V106',stroke:'#178776',strokeDasharray:'3 2',fill:'none'}),
    e('rect',{x:dx,y:dy,width:Math.max(0,165-dx),height:Math.max(0,106-dy),fill:'#c7ece6',stroke:'#147565'}),
    e('path',{d:'M'+m+' '+(m+l)+'v-'+l+'h'+l,stroke:'#101f34',strokeWidth:Math.max(.65,stroke*scale),fill:'none'}),
    e('path',{d:'M'+(b+8)+' '+m+'V'+b,stroke:'#cf590b',strokeDasharray:'2 2',fill:'none'}),
    e('text',{x:b+14,y:(m+b)/2+5,fill:'#a63900',fontSize:11,direction:'ltr',children:+(inset-offset).toFixed(2)+' mm'})
  ]});
}
export function controls(v,c,update,width,Input,unit,margins,blocks,P,stickers,total,setSticker,pieces,patch,machineId){
  const {jsx:el,jsxs:group}=v;
  const count=c.columns||1, gap=c.acrossGap||0;
  const space=c.widthMode==="custom"?c.widthMm:width-gap*(count-1);
  const edges=c.edges?.length===count-1?c.edges:Array.from({length:count-1},(_,i)=>(i+1)/count);
  const resize=changes=>update(c.widthMode==='custom'?{...changes,
    widthMm:width-2*side-(changes.acrossGap??gap)*((changes.columns??count)-1)}:changes);
  const select=n=>resize({columns:n,edges:[]});
  const button=(name,click,on=false)=>el('button',{type:'button',onClick:click,
    style:{border:'1px solid #bfd4df',borderRadius:7,padding:'5px 10px',background:on?'#086951':'white',color:on?'white':'#174566'},children:name},name);
  const dim=(label,key,min=0)=>el(Input,{label:label+' (مم)',unitSuffix:'mm',min,
    value:c[key]??0,onChange:x=>resize({[key]:Math.max(min,x),...(key==='gapMm'?{minPitch:true}:{})})},key);
  const fmt=x=>+(x/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(unit==='mm'?2:4);
  const plan=grid(c,width);
  const available=width-gap*(count-1);
  const side=Math.max(0,+((available-space)/2).toFixed(3));
  const rows=Math.ceil((blocks?.length||0)/count);
  const feedGap=+Math.max(margins.top+margins.bottom,c.minPitch?c.gapMm:0).toFixed(3);
  const difference=+((feedGap-c.gapMm)*Math.max(0,rows-1)).toFixed(2);
  const feed=!!c.independentFeeds;
  const perSide=x=>update({widthMode:x?'custom':'machine',widthMm:available-2*x});
  const check=(label,checked,change)=>group('label',{className:'ns-check',children:[
    el('input',{type:'checkbox',checked:!!checked,onChange:e=>change(e.target.checked)}),label]});
  const section=(title,body)=>group('details',{name:'ns-roll-settings',children:[
    el('summary',{children:title}),el('div',{className:'ns-fields',children:body})]});
  const pair=(...children)=>el('div',{className:'ns-pair',children});
  const inset=+(c.paddingMm+c.markOffsetMm).toFixed(4);
  const minClear=1;
  const length=c.markLengthMm, offset=c.markOffsetMm, clear=c.paddingMm;
  const markField=(title,value,min,change)=>el(Input,{label:title,value,min,onChange:x=>change(Math.max(min,x)),unitSuffix:'mm'});
  const border=inset;
  const axis=(i,side,w)=>group('span',{children:[side+' '+(i+1),el('bdi',{children:fmt(w)+' '+unit})]});
  const line=(i,x)=>{
    const lo=edges[i-1]||0,hi=edges[i+1]||1;
    const minWidth=space>0?Math.max(.005,(2*inset+1)/space):1;
    // Keep a printable strip on each side of the divider.
    return group('div',{className:'ns-split',children:[
      group('div',{dir:'ltr',children:[axis(i,'بلوك',space*(x-lo)),axis(i+1,'بلوك',space*(hi-x))]}),
      el('input',{type:'range',dir:'ltr',step:.001,min:lo,max:hi,value:x,
        'aria-label':'تغيير عرض البلوكين '+(i+1)+' و'+(i+2),disabled:hi-lo<=2*minWidth,
        onChange:e=>{
          const pos=Math.max(lo+minWidth,Math.min(hi-minWidth,+e.target.value));
          update({edges:edges.map((a,j)=>i===j?pos:a)});
        }})
    ]},i);
  };
  const widths=plan.error?[]:plan.sizes.map(fmt);
  return group('section',{className:'nasaq-grid',children:[
    el(GridFields,{v,P,c,width,stickers,update,blocks,pieces}),
    plan.error?el('small',{role:'alert',children:plan.error}):group('div',{className:'ns-diagram',children:[
      sketch(v,'lanes',{plan,c,side,feedGap}),
      el('small',{children:widths.every(x=>x===widths[0])?'عرض كل بلوك '+widths[0]+' '+unit:'العروض من اليسار ('+unit+') '+widths.join(' / ')})
    ]}),
    stickers.length===1&&group('div',{className:'ns-yield',children:[
      check('ملء آخر صف بملصقات إضافية',!!c.fillLast,fillLast=>update({fillLast})),

      sketch(v,'last',{blocks,pieces,width,origin:margins.left,cols:count,requested:stickers[0].quantity})
    ]}),
    stickers.length===1&&el(Input,{label:'فاصل الملصقات (مم)',unitSuffix:'mm',min:0,value:stickers[0].intraGapMm??0,onChange:x=>setSticker(stickers[0].id,{intraGapMm:x,bleedLayoutMode:x>0?'perPiece':stickers[0].bleedLayoutMode})}),
    stickers.length===1&&sketch(v,"piece",stickers[0]),
    pair(count>1&&dim('فاصل أفقي ↔','acrossGap'),
       dim('فاصل طولي ↕','gapMm')),
    sketch(v,'spacing',{count,gap,c,feedGap}),
    el('small',{children:c.independentFeeds?'الفاصل الفعلي '+feedGap+' مم على الأقل حسب هوامش السحب.':rows===1?'صف واحد فقط. يظهر تأثير الفاصل الطولي عند وجود صف ثانٍ.':count>1?'الأفقي بين بلوكين متجاورين. الطولي بين صفّين.':'الفاصل الطولي يترك فراغًا بين صفّين متتاليين.'}),
    section('تقسيم العرض وسحب اللفّة',[
      count>1&&el('small',{children:'اسحب نحو اليمين لتوسيع البلوك الأيسر وتضييق الأيمن. يبقى الفراغ بينهما ثابتًا.'}),
      ...edges.map((x,i)=>line(i,x)),
      !!c.edges?.length&&button('تقسيم بالتساوي',()=>select(count)),
      el(Input,{label:'فراغ إضافي يمين اللفّة ويسارها (مم)',unitSuffix:'mm',value:side,min:0,
        max:Math.max(0,Math.floor((available-count*(2*inset+1))/2)),onChange:x=>perSide(Math.max(0,x))}),
      el('small',{children:'اتركه صفرًا لاستعمال العرض المتاح كله. غيّره فقط إذا احتجت حافتين فارغتين بعد هوامش الطابعة.'}),
      group('div',{className:'ns-rail',role:'status',children:[
        el('span',{style:{width:100*side/width+'%'}}),
        el('b',{children:'عرض العمل '+fmt(width-2*side)+' '+unit}),
        el('span',{style:{width:100*side/width+'%'}})]}),
      el('small',{children:side?'حافة يمنى '+fmt(side)+' '+unit+' · حافة يسرى '+fmt(side)+' '+unit+' · المحجوز إجمالًا '+fmt(2*side)+' '+unit:'مثال عند إدخال '+fmt(10)+' '+unit+' ينقص العرض بمقدار '+fmt(20)+' '+unit+' إجمالًا.'}),
      el('b',{children:'طباعة صفوف البلوكات'}),
      rows<2&&!feed?el('small',{children:'تظهر خيارات فصل الصفوف عند وجود أكثر من صف.'}):group('div',{className:'ns-feeds',children:[
        ...[false,true].map(separate=>el('button',{type:'button','aria-pressed':feed===separate,
          onClick:()=>update({independentFeeds:separate}),children:[
            group('span',{className:separate?'ns-strips split':'ns-strips','aria-hidden':true,children:[1,2,3].map(n=>el('i',{},n))}),
            el('strong',{children:separate?'كل صف منفصل':'دفعة واحدة'}),
            el('span',{children:separate?'عدد السحبات '+rows:'سحب واحد متواصل'})
          ]},String(separate))),
        el('small',{role:'status',children:feed?'يبدأ كل صف بهامش الطابعة وينتهي به. المسافة بين صفّين '+fmt(feedGap)+' '+unit+'.':'تطبع كل الصفوف معًا. غيّر الفاصل الطولي لضبط المسافة بينها ('+fmt(c.gapMm)+' '+unit+').'}),
        rows>1&&el('small',{children:difference?'فصل الصفوف '+(difference>0?'يزيد استهلاك اللفّة بمقدار ':'يوفّر ')+fmt(Math.abs(difference))+' '+unit+'.':'الطول نفسه في الحالتين لأن الفاصل يساوي مجموع الهامشين. اختر دفعة واحدة ما لم تحتج إلى فصل الصفوف.'})
      ]})
    ]),
    group('details',{id:'ns-registration',name:'ns-roll-settings',children:[
      el('summary',{children:'علامات القص'}),
      group('div',{className:'ns-fields',children:[
        pair(markField('بُعد العلامة عن الملصقات',clear,1,x=>update({paddingMm:x,hugInk:true})),
          markField('طول ذراع العلامة',length,1,x=>update({markLengthMm:x}))),
        group('div',{className:'ns-mark',children:[corner(v,inset,offset,length,inset,inset,c.stroke||1)]}),
        check('تتبع العلامات حدود الطباعة بعد التوسيط',!!c.hugInk,hugInk=>update({hugInk})),
        pair(markField('بعد الزاوية عن الحافة',offset,1,x=>update({markOffsetMm:x})),
          markField('حجز المثلث أعلى البلوك',c.arrowMm||0,0,x=>update({arrowMm:x}))),
        el('small',{children:'اكتب 0 لإخفاء المثلث. الحجز ضمن طول البلوك. اختبر 8 مم قبل الإنتاج.'}),
        !plan.error&&el('strong',{children:'المتاح للملصقات في أول بلوك '+ +(plan.sizes[0]-2*border).toFixed(2)+' × '+ +(c.lengthMm-2*border-(c.arrowMm||0)).toFixed(2)+' مم'}),
        group('details',{className:'ns-mark-shape',children:[
          el('summary',{children:'سماكة الخط وعلامات المنتصف'}),
          group('label',{children:['سماكة الخط · '+(c.stroke||1)+' مم',el('input',{type:'range',dir:'ltr',min:.5,max:2,step:.1,value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
          check('علامة في منتصف اليمين وأخرى في منتصف اليسار',!!c.mid,on=>update({mid:on})),sketch(v,'marks',c)
        ]}),
        el('small',{children:'جرّب قراءة بلوك واحد في SignMaster قبل تكرار الطباعة.'})
      ]})
    ]}),
    section('قوالب هذه الماكينة',[
      el(Templates,{v,P,c,margins,patch,machineId,roll:width+margins.left+margins.right})
    ]),
    section('تعديل بعبارة قصيرة',[el(QuickEdit,{v,P,c,width,side,update,feedGap})]),
  ]});
}

// Overrides are sparse and indexed by production order, not by template.
function settingsFor(c,index){
  const entry=c.byBlock?.[index]||{};
  const local={};
  for(const key of ['paddingMm','markOffsetMm','intraGapMm']){
    if(Number.isFinite(entry[key])&&entry[key]>=(key==='markOffsetMm'?1:0))local[key]=entry[key];
  }
  return local;
}
export function localPlan(c,index,groups,machine){
  const local=settingsFor(c,index);
  if(!c.manualGrid&&!Object.keys(local).length)return {groups,config:c,machine,key:''};
  const config={...c,...local};
  const inset=config.paddingMm+config.markOffsetMm;
  if(groups.length===1&&local.intraGapMm!=null){
    groups=[{...groups[0],intraGapMm:local.intraGapMm,
      bleedLayoutMode:local.intraGapMm?'perPiece':groups[0].bleedLayoutMode}];
  }
  let extra=0,verticalSpace=0;
  if(c.manualGrid&&groups.length===1){
    const g=groups[0],d=c.manualGrid;
    groups=[{...g,orientation:d.orientation}];
    const a=(d.orientation==='vertical'?Math.min:Math.max)(g.widthMm,g.heightMm);
    const b=a===g.widthMm?g.heightMm:g.widthMm;
    const gap=g.intraGapMm||0;
    if(d.cols)extra=Math.max(0,c.widthMm-2*inset-(d.cols*a+(d.cols-1)*gap));
    if(d.rows)verticalSpace=Math.max(0,c.lengthMm-2*inset-(c.arrowMm||0)-(d.rows*b+(d.rows-1)*gap));
  }
  return {config,groups,key:JSON.stringify(local),
    machine:{...machine,margins:{top:inset+(config.arrowMm||0)+verticalSpace/2,left:inset+extra/2,right:inset+extra/2,bottom:inset+verticalSpace/2}}};
}
function scopedChange(state,index,one,key,value){
  const c=state.rollBlocks,byBlock={...c.byBlock};
  const base=key==='intraGapMm'?state.stickers[0].intraGapMm||0:c[key];
  for(const id of one?[index]:Object.keys(byBlock)){
    const entry={...byBlock[id]};
    if(one&&value!==base)entry[key]=value;
    else delete entry[key];
    if(Object.keys(entry).length)byBlock[id]=entry;
    else delete byBlock[id];
  }
  const rollBlocks={...c,byBlock};
  if(!one){
    if(key==='intraGapMm'){
      const s=state.stickers[0];
      return {rollBlocks,stickers:[{...s,intraGapMm:value,bleedLayoutMode:value?'perPiece':s.bleedLayoutMode}]};
    }
    rollBlocks[key]=value;
    if(key==='markOffsetMm')rollBlocks.hugInk=false;
  }
  return {rollBlocks};
}

// Equal media footprints can share the exact solver template without
// searching for a new layout for every remaining quantity.
function footprint(s){
  return JSON.stringify([s.widthMm,s.heightMm,s.bleedMm,s.bleedLayoutMode,s.intraGapMm||0,s.orientation||'auto']);
}
// Use the same press solver for each direction, including bleed and cut gaps.
export function regularBlock(solve,job,machine){
  const [g]=job.groups;
  if(job.groups.length!==1 || (g.orientation && g.orientation!=='auto') ||
    g.widthMm===g.heightMm || ['sharedHorizontal','sharedVertical'].includes(g.bleedLayoutMode))
    return solve(job,machine);
  let best=null;
  for(const orientation of ['horizontal','vertical']){
    const result=solve({...job,groups:[{...g,orientation}]},machine);
    if(result?.placed?.length>(best?.placed.length||0))best=result;
  }
  return best;
}
export function batchFor(groups,c){
  if(groups.length>1&&groups.every(s=>!s.groupGapMm&&footprint(s)===footprint(groups[0])))
    return limit([{...groups[0],quantity:groups.reduce((n,s)=>n+s.quantity,0)}],c);
  return limit(groups,c);
}
export function allocate(batch,groups,placed){
  if(groups.length===1||batch.length!==1)return placed;
  const used=groups.map(()=>0),total=groups.reduce((n,s)=>n+s.quantity,0);
  return placed.map((piece,i)=>{
    let best=-1,score=-Infinity;
    groups.forEach((s,k)=>{
      const deficit=(i+1)*s.quantity/total-used[k];
      if(used[k]<s.quantity&&deficit>score){score=deficit;best=k}
    });
    if(best<0)return piece;
    used[best]++;
    return {...piece,groupId:groups[best].id,color:groups[best].color};
  });
}
export function limit(groups,c){
  if(groups.length!==1)return groups;
  const [g]=groups;
  const capacity=Math.ceil(c.widthMm*c.lengthMm/(g.widthMm*g.heightMm));
  return g.quantity<=capacity?groups:[{...g,quantity:capacity}];
}

// Keep full-roll geometry in the worker. Only send the visible block back.
export function dragResult(state,result,index){
  if(!result?.rollBlocks?.length)return null;
  const {rollBlocks,placed,sheetHeightMm}=result;
  const at=Math.min(index,rollBlocks.length-1);
  const block=fitMarks(state,result,placed).rollBlocks[at];
  return {block,at,gap:settingsFor(state.rollBlocks,at).intraGapMm??state.stickers[0]?.intraGapMm??0,items:partsIn(block,placed),total:placed.length,count:rollBlocks.length,height:sheetHeightMm};
}

function useDragPlan(P,state,machine,index,blocks){
  const [draft,setDraft]=P.useState(null);
  const queue=P.useRef(null);
  P.useLayoutEffect(()=>{
    let worker=null,waiting=false,pending=null,version=0,cancelled=0;
    setDraft(null);
    const send=()=>{
      if(waiting||!pending)return;
      if(!worker){
        worker=new Worker(new URL('./montage.worker-CDPqAYZS.js?drag=18',import.meta.url),{type:'module'});
        worker.onmessage=({data})=>{
          waiting=false;
          if(data.id>cancelled&&(data.preview||data.id===version))setDraft(data.preview||{error:true});
          send();
        };
        worker.onerror=()=>{waiting=false;if(version>cancelled)setDraft({error:true})};
      }
      waiting=true;
      worker.postMessage({id:version,drag:index,state:{...state,...pending},machines:[machine]});
      pending=null;
    };
    queue.current=changes=>{
      version++;pending=changes;
      if(!changes){cancelled=version;setDraft(null);}
      else send();
    };
    return ()=>{worker?.terminate();queue.current=null};
  },[state,machine,index,blocks]);
  return [draft,changes=>queue.current?.(changes)];
}

export async function readArtwork(file){
  if(!['image/png','image/jpeg'].includes(file.type)||file.size>2*1024*1024)
    throw Error('اختر صورة PNG أو JPEG حتى 2 ميغابايت.');
  const bitmap=await createImageBitmap(file);
  const pixels=bitmap.width*bitmap.height;bitmap.close();
  if(pixels>32000000)throw Error('تجاوزت الصورة 32 ميغابكسل.');
  return new Promise((ok,fail)=>{
    const reader=new FileReader();
    reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(reader.error);
    reader.readAsDataURL(file);
  });
}

function BlockFiles({v,P,choice,pick,state,patch,block,items,marks,locked,edited,readOnly}){
  const {jsx:e,jsxs:g}=v;
  const [error,fail]=P.useState(''),[busy,setBusy]=P.useState(false);
  const used=state.stickers.filter(s=>items.some(p=>p.groupId===s.id));

  const sticker=used.find(s=>s.id===choice)||used[0];
  if(!sticker)return null;
  const image=artOf(sticker);
  const source=sticker.asset||sticker;
  const shape=sticker.cutShape||source.cutShape;
  const trace=sticker.trace||source.trace;
  const pending=used.filter(s=>!artOf(s)).length;
  const change=values=>{
    if(edited&&!confirm('قد تؤدي إعادة الحساب إلى فقد التحريك اليدوي. متابعة؟'))return;
    pick(sticker.id);
    patch({stickers:state.stickers.map(s=>s.id===sticker.id?{...s,...values}:s)});
  };
  const fileInput=(label,cut)=>e('label',{children:[label,e('input',{type:'file',disabled:busy||locked,
    accept:cut?'.svg,.pdf,.ai':'.png,.jpeg,.jpg,.svg,.pdf,.ai,.tif,.tiff',
    onChange:event=>{
      const file=event.target.files[0];event.target.value='';
      if(file)run(async()=>{
        if(cut)change({cutShape:'trace',trace:await readTrace(file,sticker),autoSource:'manual'});
        else {
          const {importArt}=await import('./auto-trace.js?v=19');
          const result=await importArt(file);
          change({...result,asset:undefined,customContour:false,cutContour:undefined});
        }
      });
    }})]});
  const run=async action=>{
    setBusy(true);fail('');
    try{await action()}catch(err){fail(err.message)}finally{setBusy(false)}
  };
  const save=mode=>run(async()=>{
    const {studioBlockPDF}=await import('../../skycut.js?studio=24');
    if(used.some(d=>(d.asset||d).autoSource==='alpha'&&(d.cutShape||d.asset?.cutShape)==='trace')&&!confirm('المسار مستخرج من الشفافية وقد يحتاج تصحيحًا. هل راجعت الحواف الوردية؟'))return;
    const blob=await studioBlockPDF(block,items,used,mode,marks);
    const link=document.createElement('a');link.href=URL.createObjectURL(blob);
    link.download='NASAQ-'+block.index+'-'+mode+'.pdf';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  });
  return g('details',{className:'ns-files',open:!!choice,onToggle:ev=>{if(!ev.currentTarget.open)pick(null)},children:[
    e('summary',{children:'التصميم والتصدير'}),
    g('div',{children:[
      used.length>1&&e('select',{'aria-label':'التصميم في البلوك',value:sticker.id,disabled:busy,onChange:ev=>pick(ev.target.value),
        children:used.map(s=>e('option',{value:s.id,children:'تصميم '+(state.stickers.indexOf(s)+1)+' · '+items.filter(p=>p.groupId===s.id).length+' قطعة'+(artOf(s)?' ✓':'')},s.id))}),
      typeof image==='string'&&/^data:image\/(png|jpeg);base64,/.test(image)&&e('img',{src:image,alt:'تصميم الطباعة',width:54,height:54}),
      !readOnly&&fileInput(image?'تغيير صورة الطباعة':'إرفاق صورة الطباعة',false),
      !readOnly&&e('label',{children:['شكل القص',e('select',{'aria-label':'شكل القص',disabled:locked||busy,
        value:shape||((sticker.customContour||sticker.cutContour||sticker.asset?.hasEmbeddedCutContour)?'missing':'rect'),
        onChange:ev=>change({cutShape:ev.target.value,trace}),
        children:[['rect','مستطيل'],['ellipse','دائري أو بيضاوي'],...(trace?[['trace','مسار التصميم']]:[['missing','أرفق مسار القص']])].map(([value,children])=>e('option',{value,disabled:value==='missing',children},value))
      })]}),
      e('small',{role:'status',children:source.importError||(
        shape==='trace'?(sticker.autoSource==='manual'?'تم اختيار مسار يدوي.':source.autoSource==='embedded'?'فُصل القص عن الطباعة. عدد المسارات '+(trace||[]).filter(row=>row[0]==='M').length+' · راجعها باللون الوردي.':source.autoSource==='alpha'?'مسار تقريبي من الشفافية. راجع الحواف الوردية قبل القص.':'مسار مرفق'):
        image&&!shape?'لم نجد مسارًا واضحًا. راجع القص المستطيل أو اختر شكلًا آخر.':'الوردي يوضح مكان القص.')}),
      !readOnly&&g('details',{children:[e('summary',{children:'اختيار مسار بديل'}),fileInput('مسار قص مغلق · SVG / PDF / AI',true)]}),
      e('button',{type:'button',disabled:busy||locked||!!pending,onClick:()=>save('print'),children:'طباعة PDF'}),
      e('button',{type:'button',disabled:busy||locked,onClick:()=>save('cut'),children:'ديكوب PDF'}),
      e('small',{children:'الوردي مسار القص. أرفق لكل تصميم صورة PNG أو JPEG أو TIFF أو SVG أو PDF أو AI متوافقًا مع PDF. سمِّ طبقة القص CutContour داخل الملف. صفحة واحدة حتى 2 ميغابايت بعد التجهيز. '+(readOnly?'':'اعتمد المخطط واحفظ الطلب للاحتفاظ بالصورة والتعديلات. ')+'جرّب بلوكًا قبل الإنتاج.'}),
      error&&e('small',{role:'alert',children:error})
    ]})
  ]});
}

export function BlockView({v,P,choice,pick,readOnly,one,setOne,blocks,pieces,chosen,choose,unit,marks,state,machine,patch,edited,computing,full,fullScreen}){
  const cfg=state.rollBlocks;
  const [proposal,setProposal]=P.useState(null);
  const [busy,setBusy]=P.useState(false);
  const worker=P.useRef(null);
  P.useEffect(()=>{setProposal(null);setBusy(false);return ()=>worker.current?.terminate()},[blocks]);
  const trial=()=>{
    setBusy(true);setProposal(null);
    const w=worker.current=new Worker(new URL('./montage.worker-CDPqAYZS.js?space=18',import.meta.url),{type:'module'});
    const finish=result=>{w.terminate();setProposal(result);setBusy(false)};
    w.onerror=()=>finish({message:"تعذرت المقارنة. بقي المخطط كما هو."});
    w.onmessage=event=>finish(event.data);
    w.postMessage({space:true,state,machines:[machine]});
  };
  const apply=config=>{
    if(edited&&!window.confirm('إعادة التوزيع تستبدل التحريك اليدوي. هل تريد المتابعة؟'))return;
    setProposal(null);patch({rollBlocks:config});
  };
  const {jsx:el,jsxs:group}=v;
  const i=Math.min(chosen,blocks.length-1), b=blocks[i];
  const {events,scale,zoom}=useBlockZoom(P,[i,b.w,b.h].join('/'));

  const local=settingsFor(cfg,i);
  const [draft,preview]=useDragPlan(P,state,machine,i,blocks);
  const live=draft?.block?draft:null;
  const actual=live?.block||b;
  const original=P.useMemo(()=>partsIn(b,pieces),[b,pieces]);
  const items=live?.items||original;
  const liveGap=live?.gap??local.intraGapMm??state.stickers[0]?.intraGapMm??0;
  const inset=Math.min(actual.innerX-actual.x,actual.innerY-actual.y);
  const base=Math.max(1,Math.min(actual.markOffsetMm,inset-1)),l=actual.markLengthMm;
  const m=base;
  const fmt=n=>+(n/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(unit==='mm'?2:4);
  const btn=(children,step)=>el('button',{type:'button',disabled:!!live||i+step<0||i+step>=blocks.length,onClick:()=>choose(i+step),children});
  return group('section',{className:'ns-block',dir:'rtl',children:[
    group('div',{className:'ns-bar',children:[
      el('button',{type:'button',onClick:()=>choose(null),children:full?'اللفّة كاملة':'العودة إلى الصفوف'}),
      group('div',{className:'ns-zoom',dir:'ltr',role:'group','aria-label':'تكبير المعاينة فقط',children:[
        el('button',{type:'button','aria-label':'تصغير البلوك',disabled:scale<=1,onClick:()=>zoom(.5),children:'−'}),
        el('button',{type:'button','aria-label':'إظهار البلوك كاملًا',title:'إظهار البلوك كاملًا',onClick:()=>zoom(0),children:Math.round(scale*100)+'%'}),
        el('button',{type:'button','aria-label':'تكبير البلوك',disabled:scale>=32,onClick:()=>zoom(2),children:'+'})
      ]}),
      btn('السابق',-1),el('select',{'aria-label':'رقم البلوك',disabled:!!live,value:i,onChange:e=>choose(+e.target.value),
        children:live?[el('option',{value:i,children:'معاينة '+(live.at+1)+' من '+live.count},i)]:blocks.map((_,j)=>el('option',{value:j,children:'بلوك '+(j+1)+' من '+blocks.length},j))}),btn('التالي',1)]}),
    group('div',{className:'ns-sheet-info',children:[
      el('b',{children:items.length+' قطعة'}),
      el('span',{className:'ns-dimension',children:fmt(actual.w)+' × '+fmt(actual.h)+' '+({mm:'مم',cm:'سم',m:'م'}[unit]||unit)}),
      state.stickers.length===1&&items[0]&&el('span',{className:'ns-physical',children:'القطعة '+items[0].w+' × '+items[0].h+' مم · الفاصل '+ +liveGap.toFixed(3)+' مم'}),
      el('span',{className:'ns-key',children:'الهامش '+ +inset.toFixed(2)+' مم'})]}),
    group('div',{className:'ns-tools',children:[
      group('div',{className:'ns-scope',role:'group','aria-label':'تطبيق السحب على',children:[
        el('strong',{children:'التعديل على'}),
        ...[true,false].map(single=>el('button',{type:'button','aria-pressed':one===single,
          onClick:()=>setOne(single),children:single?'هذا البلوك':'كل البلوكات'},String(single))),
        !readOnly&&!!Object.keys(local).length&&el('button',{type:'button',className:'ns-restore',onClick:()=>{
          const byBlock={...cfg.byBlock};delete byBlock[i];apply({...cfg,byBlock});
        },children:'إعادة البلوك للإعدادات العامة'})
      ]}),
      group('details',{className:'ns-drag-key',children:[
      el('summary',{children:'دليل السحب'}),
      state.stickers.length===1&&items[0]&&el('span',{children:'القطعة '+items[0].w+' × '+items[0].h+' مم'}),

      marks&&el('span',{className:'ns-key-mark',children:'بُعد العلامة عن الحافة '+ +m.toFixed(2)+' مم'}),
      el('span',{className:'ns-key-margin',children:'الهامش '+ +inset.toFixed(2)+' مم'}),
      state.stickers.length===1&&original.length>1&&el('span',{children:'الفاصل '+ +liveGap.toFixed(3)+' مم'})
      ]})]}),
    el('div',{...events,title:scale>1?'اسحب للتنقّل واضغط على النسبة للعودة':'انقر مرتين لتكبير أي جزء',children:group('svg',{viewBox:'0 0 '+actual.w+' '+actual.h,children:[
      group('g',{children:[
      el('rect',{width:actual.w,height:b.h,fill:'#fff5e4'}),
      el('rect',{x:inset,y:inset+(actual.arrowMm||0),width:actual.innerW,height:actual.innerH,fill:'white',stroke:'#d08932',strokeDasharray:'2 2',strokeWidth:.4}),
      el('path',{className:'ns-single-pieces',fill:'#d3eeea',stroke:'#186861',strokeWidth:.35,
        d:layoutPath(actual,items)}),
      ...previewArt(v,actual,items,state.stickers),
      marks&&el('path',{stroke:'#111',strokeWidth:b.stroke||1,fill:'none',d:outline(actual,m,l)})]}),el(Grips,{v,P,state,blocks,block:b,items:original,preview,one,index:i,marks,patch,edited,zoom:scale,locked:readOnly||computing||busy})
    ]})}),
    group('div',{className:'ns-panel',children:[
      group('div',{className:'ns-bottom-line',role:'status','data-live':!!live,children:[
        el('b',{children:draft?.error?'لم يتّسع التوزيع. قلّل القيمة أو اضغط Esc.':computing?'جارٍ التحديث…':(live?'معاينة · ':'')+outputText(state.stickers,live?.total??pieces.length)}),
        el('span',{children:live?live.count+' بلوك · '+ +(live.height/1000).toFixed(3)+' م سحب':edited?'توزيع يدوي':blocks.length+' بلوك · '+ +((blocks.at(-1).y+blocks.at(-1).h+state.margins.bottom)/1000).toFixed(3)+' م سحب'})
      ]}),
      group('div',{className:'ns-simple',children:[
        !fullScreen&&el('button',{type:'button',className:'ns-edit-marks',onClick:openMarks,children:'ضبط علامات القص'}),
        live&&el('small',{children:(one?'يتغيّر البلوك '+(i+1)+' فقط ويُعاد توزيع الباقي.':'يتغيّر الإعداد المسحوب في جميع البلوكات.')+' Esc للإلغاء'}),
        el(BlockFiles,{v,P,choice,pick,state,patch,block:b,items:original,marks,locked:computing||busy||!!draft,edited,readOnly}),
        group('details',{className:'ns-compare',children:[
          el('summary',{children:'مقارنة الأطوال'}),
          el('small',{children:'نبحث عن طول أقل لنفس الكمية. لا يتغيّر المخطط حتى توافق.'}),
        !proposal&&el('button',{type:'button',disabled:computing||busy,onClick:trial,children:busy?'جارٍ حساب البدائل…':'قارن الأطوال'}),
        proposal&&group('div',{className:'ns-saving',role:'status',children:[
          proposal.config&&el('strong',{children:'توفير '+proposal.saved+' مم من اللفّة'}),
          proposal.config&&group('div',{className:'ns-lengths',children:[
            ...[proposal.before,proposal.after].map((n,k)=>group('div',{children:[
              el('span',{children:k?'بعد':'قبل'}),
              el('div',{children:el('i',{style:{width:100*n/proposal.before+'%'}})}),
              el('bdi',{children:+(n/1000).toFixed(4)+' م'})
            ]},k))
          ]}),
          el('small',{children:proposal.message})]}),
        proposal&&!proposal.config&&el('button',{type:'button',onClick:()=>setProposal(null),children:'عودة'}),
        proposal?.config&&group('div',{children:[el('button',{type:'button',onClick:()=>apply(proposal.config),children:'تطبيق على اللفّة'}),el('button',{type:'button',onClick:()=>setProposal(null),children:'إلغاء'})]})
      ]})
    ]})]})
  ]});
}

// Only explicit, fully understood changes can be applied together.
export function parseRoll(text,c,width,side){
  const changes={},labels=[];
  let margin=side;
  let source=text.toLowerCase().replace(/[٠-٩]/g,x=>'٠١٢٣٤٥٦٧٨٩'.indexOf(x))
    .replace(/[\u064b-\u065f]/g,'').replace(/[أإآ]/g,'ا').replace(/(\d)[٫,](?=\d)/g,'$1.');
  const put=(key,val)=>{
    if(key in changes)throw Error('اكتب قيمة واحدة لكل إعداد.');
    changes[key]=val;
  };
  source=source.replace(/(?:قسم|تقسيم|اقسم|وزع|على)\s*(?:(?:اللفة|الرولو|العرض)\s*)?(?:(?:على|الى|ل)\s*)?(\d+)\s*(?:بلوكات|بلوك)?|(\d+)\s*بلوك(?:ات)?/g,(_,x,y)=>{
    const n=+(x||y);
    if(n<1||n>20)throw Error('اختر من 1 إلى 20 بلوكًا عبر العرض.');
    put('columns',n); changes.edges=[];labels.push(n+' عبر العرض بالتساوي');return ' ';
  });
  source=source.replace(/(طول(?:\s*البلوك)?|فاصل\s*(?:عرضي|افقي|طولي|عمودي|بين الصفوف)|فراغ(?:\s*(?:جانبي|على كل جانب))?|هامش القص|طول العلامة)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(مم|سم|mm|cm|م|m)/g,(_,key,value,unit)=>{
    const x=+(value*(['سم','cm'].includes(unit)?10:['م','m'].includes(unit)?1000:1)).toFixed(3);
    if(key.startsWith('فراغ')){put('side',x);margin=x}
    else if(key==='هامش القص')put('border',x);
    else if(key==='طول العلامة')put('markLengthMm',x);
    else if(key.startsWith('طول'))put('lengthMm',x);
    else put(/طولي|عمودي|الصفوف/.test(key)?'gapMm':'acrossGap',x);
    labels.push(key+' '+x+' مم');return ' ';
  });
  source=source.replace(/كل صف منفصل|دفعة واحدة/g,s=>{put('independentFeeds',s==='كل صف منفصل');labels.push(s);return ' '});
  if(!labels.length||source.replace(/(?:اجعل|خلي|اضبط|غير|مع|ال|ب|و|[،,\s+.])/g,''))throw Error('لم أفهم العبارة كاملة. حدّد نوع الفاصل واكتب مم أو سم بعد كل قياس.');
  const next={...c,...changes};
  if('gapMm' in changes)changes.minPitch=true;
  if('acrossGap' in changes&&(next.columns||1)===1)throw Error('قسّم العرض إلى بلوكين على الأقل لتغيير الفاصل العرضي.');
  if('border' in changes||'markLengthMm' in changes){
    changes.paddingMm=+((changes.border??(c.paddingMm+c.markOffsetMm))-c.markOffsetMm).toFixed(3);
    if(next.markLengthMm<1||changes.paddingMm<1)throw Error('الهامش لا يكفي لطول العلامة وبُعدها عن الحافة.');
  }
  if('side' in changes||'columns' in changes||'acrossGap' in changes){
    changes.widthMode=margin?'custom':'machine';
    changes.widthMm=width-(next.acrossGap||0)*((next.columns||1)-1)-2*margin;
  }
  delete changes.border;delete changes.side;
  const plan=grid({...c,...changes},width);
  if(plan.error)throw Error(plan.error);
  if(next.lengthMm<50||next.lengthMm>10000||next.gapMm>500||next.acrossGap>500||
     (changes.paddingMm??c.paddingMm)>next.lengthMm/3)throw Error('راجع طول البلوك والهامش والفواصل.');
  return {changes,summary:labels.join(' · ')+' · عرض أول بلوك '+ +plan.sizes[0].toFixed(2)+' مم'};
}
function QuickEdit({v,P,c,width,side,update,feedGap}){
  const [text,set]=P.useState('');
  const {jsx:e,jsxs:g}=v;
  const [receipt,report]=P.useState(null);
  const example='قسم على 3 بطول 48 سم وفاصل عرضي 6 مم';
  const change=value=>{set(value);report(null)};
  let parsed,error;
  if(text.trim())try{parsed=parseRoll(text,c,width,side)}catch(ex){error=ex.message}
  const submit=event=>{
    event.preventDefault();
    if(!parsed)return;
    update(parsed.changes);report(parsed);set('');
  };
  const plan=parsed&&grid({...c,...parsed.changes},width);
  return g('form',{onSubmit:submit,children:[
    e('label',{htmlFor:'ns-command',children:'اكتب التعديل أو استخدم المثال'}),
    e('textarea',{id:'ns-command',rows:2,name:'request','aria-label':'أمر التوزيع',placeholder:'اكتب هنا…',value:text,onChange:event=>change(event.target.value),
      onKeyDown:event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing)submit(event)}}),
    !text.trim()&&e('button',{type:'button',className:'ns-example',onClick:()=>change(example),children:'استخدم المثال · '+example}),
    parsed&&sketch(v,'lanes',{plan,c:{...c,...parsed.changes},side:plan.offsets[0],feedGap}),
    text.trim()&&e('output',{className:'ns-reserve','aria-live':'polite',children:error||parsed.summary}),
    parsed&&e('button',{type:'submit',className:'ns-submit',children:'تطبيق على الرسم'}),
    receipt&&e('output',{role:'status',className:'ns-reserve',children:'الإعدادات المطلوبة · '+receipt.summary}),
    e('small',{children:'اكتب مم أو سم مع المقاسات. مثال آخر «فاصل طولي 5 مم وفراغ جانبي 1 سم».'})
  ]});
}

// Match positions to the physical row, including an incomplete final row.
function partsIn(block,pieces){
  return pieces.filter(p=>p.x+p.w/2>=block.x&&p.x+p.w/2<block.x+block.w&&
    p.y+p.h/2>=block.y&&p.y+p.h/2<block.y+block.h);
}
function outline(block,m,l){
  const left=m+(block.padX||0),top=m+(block.padY||0);
  const x=block.w-left,y=block.h-top,a=block.arrowMm||0;
  const arrow=(a?'M'+(block.w/2)+' '+(a*.2)+'l'+(a*.32)+' '+(a*.55)+'h-'+(a*.64)+'Z':'');
  const t=top+a;
  return arrow+'M'+left+' '+(t+l)+'v-'+l+'h'+l+'M'+x+' '+(t+l)+'v-'+l+'h-'+l+
    'M'+left+' '+(y-l)+'v'+l+'h'+l+'M'+x+' '+(y-l)+'v'+l+'h-'+l+
    (block.mid?'M'+left+' '+block.h/2+'h'+l+'M'+x+' '+block.h/2+'h-'+l:'');
}
function layoutPath(b,items){
  return items.map(p=>'M'+(p.x-b.x)+' '+(p.y-b.y)+'h'+p.w+'v'+p.h+'h-'+p.w+'Z').join('');
}
export function RollRows({v,P,state,patch,edited,blocks,pieces,choose,row,go,width,height,marks,size,computing}){
  const {jsx:e,jsxs:g}=v,cols=state.rollBlocks.columns||1;
  const total=Math.ceil(blocks.length/cols);
  const start=Math.max(0,Math.min(row,total-1));
  const top=blocks[start*cols].y;
  const step=blocks[cols]?blocks[cols].y-blocks[0].y:blocks[0].h;
  const fit=Math.max(1,Math.min(size.w<520?2:4,Math.round(width*Math.max(190,size.h-180)/Math.max(size.w-52,240)/step)));
  const end=Math.min(start+fit,total);
  const shown=blocks.slice(start*cols,end*cols);
  const bottom=shown.at(-1).y+shown.at(-1).h;
  const visible=P.useMemo(()=>pieces.filter(p=>p.y+p.h/2>=top&&p.y+p.h/2<bottom),[pieces,top,bottom]);
  const viewHeight=bottom-top;
  const px=Math.max(.001,Math.min((size.w-50)/width,Math.max(150,size.h-(size.w<520?265:180))/viewHeight));
  const number=n=>n.toLocaleString('en-US',{maximumFractionDigits:3});
  const cell=(b,j)=>{
    const index=start*cols+j, items=partsIn(b,visible);
    const inset=b.innerX-b.x,m=b.markOffsetMm,l=b.markLengthMm;
    const label='بلوك '+(index+1)+'، '+items.length+' قطعة';
    return g('g',{className:'ns-tile',transform:'translate('+b.x+' '+(b.y-top)+')',
      role:'button',tabIndex:0,'aria-label':label,onClick:()=>choose(index),
      onKeyDown:ev=>{if(['Enter',' '].includes(ev.key)){ev.preventDefault();choose(index)}},children:[
      e('title',{children:'افتح '+label}),
      e('rect',{width:b.w,height:b.h,fill:'#fff3dc'}),
      e('rect',{x:inset,y:inset+(b.arrowMm||0),width:b.innerW,height:b.innerH,fill:'#fff'}),
      e('path',{d:layoutPath(b,items),fill:'#c8ece5',stroke:'#267b71',strokeWidth:.55}),
      marks&&e('path',{d:outline(b,m,l),stroke:'#162539',strokeWidth:b.stroke||1,fill:'none'}),
      e('rect',{className:'ns-frame',width:b.w,height:b.h,fill:'transparent',stroke:'#8a9fa9',strokeWidth:1,vectorEffect:'non-scaling-stroke'}),
      b.w*px>52&&b.h*px>34&&g('g',{transform:'translate('+b.w/2+' '+b.h/2+') scale('+(1/px)+')',children:[
        e('rect',{x:-21,y:-12,width:42,height:24,rx:6,fill:'#103f48',opacity:.93}),
        e('text',{x:0,y:5,textAnchor:'middle',fill:'white',fontSize:14,fontWeight:700,children:index+1})]})
    ]},index);
  };
  const nav=(title,target,off)=>e('button',{type:'button',disabled:off,onClick:()=>go(target),children:title});
  return g('section',{dir:'rtl',className:'ns-rows','aria-label':'معاينة صفوف اللفّة','aria-busy':computing,children:[
    g('header',{className:'ns-roll-summary',children:[
      e('b',{children:outputText(state.stickers,pieces.length)+' · '+number(blocks.length)+' بلوك'}),
      e('span',{children:'↔ العرض '+number(width/10)+' سم'}),
      e('span',{children:'↓ السحب الكلي '+number(height/1000)+' م'})
    ]}),
    g('div',{className:'ns-roll-caption',children:[
      e('strong',{children:start+1===end?'الصف '+end+' من '+total:'الصفوف من '+(start+1)+' إلى '+end+' من أصل '+total}),
      e('span',{children:'اسحب الأسهم الزرقاء لضبط الفواصل أو اضغط على بلوك لفتحه.'})]}),
    g('svg',{dir:'ltr',className:'ns-paper',viewBox:'-2 -2 '+(width+4)+' '+(viewHeight+4),children:[
      e('rect',{width,height:viewHeight,fill:'white',stroke:'#92acb8',strokeWidth:1,vectorEffect:'non-scaling-stroke'}),
      ...shown.map(cell),e(Grips,{v,P,state,blocks,width,rows:viewHeight,patch,edited,locked:computing})
    ]}),
    g('div',{className:'ns-roll-foot',children:[
      g('div',{className:'ns-keys',children:[
        e('span',{className:'ns-key ns-ink',children:'ملصق'}),
        e('span',{className:'ns-key',children:'هامش القص'}),
        e('span',{className:'ns-key ns-free',children:'فراغ'}),
        e('span',{children:marks?'└ علامة قص':'علامات القص مخفية'})]}),
      total>1&&g('div',{className:'ns-row-nav',children:[
        nav('البداية',0,start===0),nav('السابق',Math.max(0,start-fit),start===0),
        e('input',{type:'range',min:1,max:total,step:1,value:start+1,'aria-label':'أول صف ظاهر',onChange:ev=>go(+ev.target.value-1)}),
        nav('التالي',end,end===total),nav('الأخير',total-1,start===total-1)
      ]})
    ]})
  ]});
}

// Keep the ordered quantity unchanged. Only repack the tail of the existing
// last row, with the same machine, bleed, rotation and spacing rules.
export function fillTail(groups,config,grid,left,blocks,placed,makeBlock,solve){
  if(!config.fillLast||groups.length!==1||!blocks.length||placed.length>=30000)return;
  const group=groups[0],lastY=blocks.at(-1).y,from=blocks.length-1;
  const end=config.targetBlocks&&!config.independentFeeds?Math.max(from+1,config.targetBlocks):from+grid.count-from%grid.count;
  let cut=placed.length;
  const last=blocks.at(-1);
  while(cut>0&&placed[cut-1].y>=lastY-.001&&placed[cut-1].x>=last.x-.001)cut--;
  const cache=new Map();
  for(let i=from;i<end&&placed.length<30000&&i<10000;i++){
    const y=lastY+(Math.floor(i/grid.count)-Math.floor(from/grid.count))*(config.lengthMm+config.gapMm);
    const col=i%grid.count,w=grid.sizes[col],x=left+grid.offsets[col];
    const capacity=Math.min(30000,Math.ceil(w*config.lengthMm/(group.widthMm*group.heightMm)));
    const start=i===from?cut:placed.length;
    if(capacity<=placed.length-start)continue;
    const local=localPlan({...config,widthMm:w},i,[{...group,quantity:capacity}],null);
    const key=w+'|'+local.key;
    if(!cache.has(key))cache.set(key,solve(w,local.groups,local.machine)?.placed||[]);
    const copies=cache.get(key);
    if(!copies.length)break;
    const n=Math.min(copies.length,30000-start);
    if(n<=placed.length-start)continue;
    if(i!==from)blocks.push(makeBlock(i+1,x,y,{...local.config,widthMm:w}));
    placed.length=start;
    for(let k=0;k<n;k++){
      const p=copies[k];
      placed.push({...p,x:p.x+x,y:p.y+y,bleed:p.bleed?{...p.bleed}:undefined});
    }
  }
}

// Solver emits contiguous groups by block. Translate the group as a whole,
// clamped by any asymmetric print bleed. User-moved pieces bypass this step.
export function centerBlocks(blocks,placed){
  let k=0;
  for(const b of blocks){
    const first=k;
    let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
    let dxMin=-Infinity,dyMin=-Infinity,dxMax=Infinity,dyMax=Infinity;
    while(k<placed.length){
      const p=placed[k],x=p.x+p.w/2,y=p.y+p.h/2;
      if(x<b.x||x>=b.x+b.w||y<b.y||y>=b.y+b.h)break;
      const bleed=p.bleed||{};
      left=Math.min(left,p.x);top=Math.min(top,p.y);
      right=Math.max(right,p.x+p.w);bottom=Math.max(bottom,p.y+p.h);
      dxMin=Math.max(dxMin,b.innerX-p.x+(bleed.left||0));
      dyMin=Math.max(dyMin,b.innerY-p.y+(bleed.top||0));
      dxMax=Math.min(dxMax,b.innerX+b.innerW-p.x-p.w-(bleed.right||0));
      dyMax=Math.min(dyMax,b.innerY+b.innerH-p.y-p.h-(bleed.bottom||0));
      k++;
    }
    if(k===first||dxMin>dxMax+.001||dyMin>dyMax+.001)continue;
    const dx=Math.min(dxMax,Math.max(dxMin,b.innerX+(b.innerW-left-right)/2));
    const dy=Math.min(dyMax,Math.max(dyMin,b.innerY+(b.innerH-top-bottom)/2));
    for(let j=first;j<k;j++){placed[j].x+=dx;placed[j].y+=dy}
  }
}
function outputText(stickers,total){
  const ordered=stickers.reduce((sum,p)=>sum+Number(p.quantity||0),0);
  const n=x=>x.toLocaleString('en-US');
  return total>ordered?'المطلوب '+n(ordered)+'  +  '+n(total-ordered)+' إضافية  =  '+n(total)+' قطعة':
    'الناتج '+n(total)+' قطعة';
}

const explanations=[
  ['كيف أراجع اللفّة؟',[
    ['الصف والبلوك','الصف يمتد من اليسار إلى اليمين عبر عرض الخامة. كل مستطيل مرقّم فيه بلوك له علامات قص خاصة به.'],
    ['اللفّة كاملة','يعرض المخطط من البداية إلى النهاية. كبّر بالأزرار واسحب الرسم لرؤية التفاصيل. انقر مرتين على بلوك لفتحه.'],
    ['تكبير الصفوف','يعرض جزءًا من اللفّة بمقاس واضح. انتقل إلى الأخير لمراجعة الباقي. الأرقام للإرشاد فقط.'],
    ['الأسهم الزرقاء','اسحب السهم عند الزاوية لتحريك العلامات يدويًا وإيقاف التقريب التلقائي. السهم على حد الطباعة يضبط الهامش، وداخل الشبكة يغيّر تباعد الملصقات. أفلت لإعادة حساب اللفّة.'],
    ['تكبير البلوك','استخدم + أو انقر مرتين على الزاوية. اسحب لاستكشاف البلوك واضغط على النسبة لإظهاره كاملًا. التكبير لا يغيّر مقاس الطباعة.'],
    ['التعديل اليدوي','حرّك القطع أو دوّرها. تغيير إعدادات التوزيع قد يستبدل مواضعك اليدوية، لذا اضبط المقاسات أولًا.'],
    ['الاعتماد','يخصّ اللفّة كلها حتى لو كنت تراجع بلوكًا واحدًا. راجع الناتج وطول السحب قبل الاعتماد.']
  ]],
  ['كيف أغيّر عدد الملصقات؟',[
    ['بلوكات في الصف','اختر 2 لتقسيم العرض إلى بلوكين متجاورين. زيادة العدد تصغّر عرض كل بلوك وتكرّر هوامش القص.'],
    ['طول البلوك','هو المقاس في اتجاه السحب، ويشمل الهوامش. تقصيره يسهّل تجربة جزء صغير وقد يزيد عدد الصفوف.'],
    ['ملء آخر صف','للتصميم الواحد فقط. يكمل آخر بلوك والبلوكات المتاحة بجواره بقطع إضافية دون سحب صف جديد. قد يزداد استهلاك الحبر ووقت القص.'],
    ['استهلاك اللفّة','يقارن أطوالًا وفواصل مختلفة ويعرض اقتراحًا إذا قلّ السحب. راجع المسافات قبل تطبيقه على اللفّة.'],
    ['تعديل بعبارة قصيرة','جرّب كتابة «قسم على 3 بطول 48 سم وفاصل عرضي 6 مم». تأكد مما فهمه التطبيق قبل الضغط على تطبيق.']
  ]],
  ['كيف أقلّل الفراغ؟',[
    ['الفاصل الأفقي ↔','بين بلوكين في الصف نفسه. لا يشمل هامش القص داخل كل بلوك.'],
    ['الفاصل الطولي ↕','بين نهاية صف وبداية الصف التالي عند الطباعة دفعة واحدة.'],
    ['تباعد الملصقات','استخدم فاصل الملصقات داخل توزيع البلوكات، أو تحت كل تصميم عند وجود أكثر من تصميم. احتفظ بمساحة كافية للقص واللون الممتد خارج حدود الملصق.'],
    ['هامش كل جانب','المنطقة الرملية المحجوزة للعلامات. لتقليلها افتح علامات القص وقلّل الفاصل أو بُعد العلامة عن الحافة. لا تزيد الكمية إلا إذا اتّسع صف أو عمود آخر.'],
    ['الفراغ الأبيض','ما بقي بعد التوزيع. يتوزّع حول الملصقات تلقائيًا، مع مراعاة امتداد الطباعة خارج حوافها.']
  ]],
  ['كيف أضبط عرض الخامة والسحب؟',[
    ['الخامة واللفّة','اختر خامة المخزون أولًا. العرض ثابت والطول المستهلك يتغيّر مع التوزيع.'],
    ['هوامش الطابعة','المساحة التي تتركها على أطراف اللفّة حسب طابعتك. رمز الربط يوحّد المقاسات.'],
    ['تقسيم العرض','حرّك الفاصل لتوسيع بلوك وتضييق جاره. اختر تقسيمًا بالتساوي لإعادة ضبط العرض.'],
    ['فراغ إضافي على كل جانب','يترك شريطًا فارغًا على اليمين وآخر على اليسار بعد هوامش الطابعة. اكتب صفرًا لاستعمال العرض المتاح.'],
    ['دفعة واحدة أو كل صف منفصل','في الدفعة الواحدة يُطبّق الفاصل الطولي. عند الفصل تتكرّر هوامش بداية السحب ونهايته لكل صف.']
  ]],
  ['ما وظيفة علامات القص؟',[
    ['تقريب العلامات','من ضبط علامات القص، فعّل التقريب. يستبعد البياض الزائد حول الملصقات ويحافظ على امتداد اللون والفاصل. تتقارب العلامات دون تغيير عدد الملصقات. جرّب بلوكًا قبل التكرار.'],
    ['علامات الزوايا','تساعد آلة القص على تحديد موضع الطباعة. زر العين يظهرها أو يخفيها في المعاينة.'],
    ['الفاصل','الخط البرتقالي يوضح المسافة حتى حدّ الطباعة. الهامش يساوي بُعد الحافة وطول العلامة والفاصل معًا.'],
    ['طول العلامة','طول كل ذراع من الزاوية السوداء. زيادته قد تتطلب هامشًا أكبر.'],
    ['بُعد الزاوية عن الحافة','المسافة من حافة البلوك إلى الزاوية السوداء. زيادتها توسّع الهامش المحجوز عند ثبات طول العلامة والفاصل.'],
    ['سماكة الخط وعلامات المنتصف','يمكنك ضبط سماكة الخط وإضافة علامتين وسطيتين. اختبر قراءة بلوك واحد في SignMaster وتجنّب تكرار العلامات.']
  ]]
];
export function Help({v,P,block}){
  const {jsx:e,jsxs:g}=v,dialog=P.useRef(null),[open,setOpen]=P.useState(false);
  return g(v.Fragment,{children:[
    e('button',{className:'ns-help',type:'button','aria-haspopup':'dialog',onClick:()=>{setOpen(true);dialog.current.showModal()},children:'شرح الإعدادات'}),
    g('dialog',{ref:dialog,onClose:()=>setOpen(false),className:'ns-guide',dir:'rtl','aria-label':'شرح إعدادات اللفّة والبلوك',onClick:ev=>{if(ev.target===dialog.current)dialog.current.close()},children:[
      g('header',{children:[e('b',{children:'دليل اللفّة والبلوك'}),e('button',{type:'button',onClick:()=>dialog.current.close(),children:'إغلاق'})]}),
      open&&e('div',{children:explanations.map(([title,lines],i)=>g('details',{name:'ns-guide-item',open:i===(block?4:0),children:[
        e('summary',{children:title}),e('dl',{children:lines.map(([name,body])=>g('div',{children:[e('dt',{children:name}),e('dd',{children:body})]},name))})]},i))})
    ]})
  ]});
}
// Screen-only zoom. Scale the fitted SVG around the point under the pointer.
function useBlockZoom(P,key){
  const ref=P.useRef(null),drag=P.useRef(null);
  const [scale,setScale]=P.useState(1);
  const position=P.useRef({x:0,y:0,k:1});
  const move=(k,x,y)=>{
    const box=ref.current;
    if(!box)return;
    const bound=(v,n)=>Math.max(n*(1-k),Math.min(0,v));
    x=bound(x,box.clientWidth);y=bound(y,box.clientHeight);
    position.current={x,y,k};
    box.firstElementChild.style.transform='translate('+x+'px,'+y+'px) scale('+k+')';
    setScale(k);
  };
  const zoom=(factor,ev)=>{
    const {x,y,k}=position.current;
    const box=ref.current.getBoundingClientRect();
    const cx=ev?ev.clientX-box.left:box.width/2,cy=ev?ev.clientY-box.top:box.height/2;
    const next=Math.min(32,Math.max(1,k*factor));
    move(next,cx-(cx-x)*next/k,cy-(cy-y)*next/k);
  };
  P.useLayoutEffect(()=>{
    move(1,0,0);drag.current=null;
    const el=ref.current;
    const wheel=e=>{
      if(!e.deltaY||(!e.ctrlKey&&!e.metaKey&&position.current.k===1))return;
      e.preventDefault();e.stopPropagation();
      zoom(e.deltaY<0?1.25:.8,e);
    };
    el.addEventListener('wheel',wheel,{passive:false});
    return ()=>el.removeEventListener('wheel',wheel);
  },[key]);
  const events={
    ref,dir:'ltr',className:'ns-zoom-area'+(scale>1?' ns-panning':''),
    onDoubleClick:e=>zoom(position.current.k>1?0:4,e),
    onPointerDown:e=>{
      if(scale<=1||e.button!==0||!e.isPrimary)return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={id:e.pointerId,x:e.clientX-position.current.x,y:e.clientY-position.current.y};
    },
    onPointerMove:e=>{
      const p=drag.current;
      if(p&&p.id===e.pointerId)move(position.current.k,e.clientX-p.x,e.clientY-p.y);
    },
    onLostPointerCapture:()=>{drag.current=null}
  };
  return {events,scale,zoom};
}

function openMarks(){
  const head=document.querySelector('.ns-roll-options > button');
  if(head?.getAttribute('aria-expanded')==='false')head.click();
  requestAnimationFrame(()=>{
    const panel=document.getElementById('ns-registration');
    if(!panel)return;
    panel.open=true;
    panel.querySelector('summary').focus({preventScroll:true});
    panel.scrollIntoView({block:'center'});
    if(head)setTimeout(()=>{if(panel.open)panel.scrollIntoView({block:'center'})},260);
  });
}

// Move only registration marks, never trim or bleed. Keep opposite offsets
// symmetric and leave the requested clearance around the full ink envelope.
export function fitMarks(state,result,pieces){
  const blocks=result?.rollBlocks;
  if(!state.rollBlocks?.hugInk||!blocks?.length)return result;
  const cols=state.rollBlocks.columns||1;
  const pitch=blocks[cols]?blocks[cols].y-blocks[0].y:blocks[0].h;
  const next=blocks.map(b=>({...b,padX:Infinity,padY:Infinity}));
  for(const p of pieces){
    const row=Math.floor((p.y+p.h/2-blocks[0].y)/pitch);
    const bleed=p.bleed||{};
    for(let i=row*cols;i<(row+1)*cols;i++){
      const b=next[i];
      if(state.rollBlocks.byBlock?.[i]?.markOffsetMm!=null)continue;
      if(!b||p.x+p.w/2<b.x||p.x+p.w/2>=b.x+b.w)continue;
      b.padX=Math.min(b.padX,p.x-b.innerX-(bleed.left||0),b.innerX+b.innerW-p.x-p.w-(bleed.right||0));
      b.padY=Math.min(b.padY,p.y-b.innerY-(bleed.top||0),b.innerY+b.innerH-p.y-p.h-(bleed.bottom||0));
      break;
    }
  }
  for(const b of next)for(const key of ['padX','padY'])
  {
    const size=key==='padX'?b.w:b.h-(b.arrowMm||0);
    const limit=size/2-b.markOffsetMm-b.markLengthMm-(b.stroke||1);
    b[key]=Number.isFinite(b[key])?Math.max(0,Math.min(limit,Math.floor(b[key]*1000)/1000)):0;
  }
  return {...result,rollBlocks:next};
}

// Dimension sketches show the effect of small gaps at a readable scale.
// The production preview uses the actual placed coordinates.
export function sketch(v,mode,data){
  const {jsx:e,jsxs:g}=v, shapes=[];
  const ink='#b7e7de',edge='#197765',sand='#ffe9c1',orange='#bc580d';
  const add=(type,p)=>shapes.push(e(type,p,shapes.length));
  const box=(x,y,width,height,fill=ink,stroke=edge)=>add('rect',{x,y,width:Math.max(0,width),height:Math.max(0,height),fill,stroke,strokeWidth:.9});
  const line=(x1,y1,x2,y2,color=orange)=>add('path',{d:'M'+x1+' '+y1+'L'+x2+' '+y2,stroke:color,strokeWidth:1.5});
  const scale=n=>n>0?19*n/(n+9):0;
  const round=n=>+Number(n||0).toFixed(2);
  let caption='',h=78;
  if(mode==='lanes'){
    const {plan,c,side,feedGap}=data;
    const between=c.independentFeeds?feedGap:c.gapMm;
    const xGap=Math.min(scale(c.acrossGap||0),78/plan.count),yGap=scale(between);
    const margin=scale(side),avail=260-margin*2-xGap*(plan.count-1);
    const sum=plan.sizes.reduce((a,b)=>a+b,0);
    const rowH=11+36*c.lengthMm/(c.lengthMm+350);
    h=rowH*2+yGap+10;
    box(10,4,260,h-8,sand,'#d8bd92');
    let x=10+margin;
    for(const w of plan.sizes){
      const dx=avail*w/sum;
      for(const y of [5,5+rowH+yGap]){
        box(x,y,dx,rowH,'white','#548277');
        const inset=Math.min(dx*.3,rowH*.32,2+(c.paddingMm+c.markOffsetMm)/6);
        box(x+inset,y+inset,dx-2*inset,rowH-2*inset);
      }
      x+=dx+xGap;
    }
    if(c.independentFeeds)line(7,h/2,273,h/2);
    caption='مثال لصفّين · عدد البلوكات في كل صف '+plan.count+' · طول البلوك '+round(c.lengthMm)+' مم';
  }else if(mode==='spacing'){
    const {count,gap,c,feedGap}=data;
    const vertical=c.independentFeeds?feedGap:c.gapMm;
    const dx=count>1?Math.min(70,scale(gap)*2):0,dy=Math.min(40,scale(vertical)*1.6);
    const w=count>1?90:180;
    h=52+dy;
    for(const y of [4,26+dy]){
      box(140-w-dx/2+(count===1?90:0),y,w,22);
      if(count>1)box(140+dx/2,y,w,22);
    }
    if(dx)line(140-dx/2,15,140+dx/2,15);
    if(dy)line(85,26,85,26+dy);
    caption=(count>1?'↔ '+round(gap)+' مم  ·  ':'')+'↕ '+round(vertical)+' مم'+(c.independentFeeds?' من هوامش الطابعة':'');
  }else if(mode==='piece'){
    const {widthMm:w,heightMm:t,orientation:o,intraGapMm:gap=0}=data;
    const flip=o==='horizontal'?t>w:o==='vertical'?w>t:false;
    const dw=flip?t:w,dh=flip?w:t;
    const d=scale(gap),k=Math.min(68/Math.max(dw,1),53/Math.max(dh,1));
    const W=dw*k,H=dh*k;
    for(const i of [-1,0,1])box(140-W/2+i*(W+d),33-H/2,W,H);
    if(d)line(140+W/2,33,140+W/2+d,33);
    h=66;caption=round(dw)+' × '+round(dh)+' مم · بين ملصقين '+round(gap)+' مم · '+(o==='horizontal'?'أفقي':o==='vertical'?'عمودي':'الاتجاه تلقائي');
  }else if(mode==='marks'){
    const {stroke=1,mid}=data;
    const b={w:150,h:68,mid};
    box(65,0,150,68,'#fff','#d4dfeb');box(85,16,110,36);
    add('path',{d:outline(b,6,9),transform:'translate(65 0)',stroke:'#15253d',strokeWidth:stroke*1.7,fill:'none'});
    h=69;caption=mid?'أربع زوايا وعلامتان في المنتصف':'أربع زوايا';
  }else if(mode==='last'){
    const {blocks,pieces,width,origin,cols,requested}=data;
    if(!blocks?.length||!pieces?.length)return null;
    const first=Math.floor((blocks.length-1)/cols)*cols;
    const last=blocks.slice(first),k=Math.min(274/width,72/last[0].h);
    const ox=(280-width*k)/2,oy=4;
    h=8+last[0].h*k;
    box(ox,oy,width*k,h-8,'#fff','#94acba');
    for(const b of last)box(ox+(b.x-origin)*k,oy,b.w*k,b.h*k,'#fff6e6','#bca577');
    const paths=['',''];let qty=0;
    pieces.forEach((p,i)=>{
      if(p.y+p.h/2<last[0].y)return;
      qty++;
      paths[+(i>=requested)]+='M'+(p.x-origin)+' '+(p.y-last[0].y)+'h'+p.w+'v'+p.h+'h-'+p.w+'Z';
    });
    paths.forEach((d,i)=>add('path',{d,transform:'translate('+ox+' '+oy+') scale('+k+')',stroke:i?orange:edge,strokeWidth:.55,vectorEffect:'non-scaling-stroke',fill:i?'#ffbd64':ink}));
    caption='آخر صف · '+qty+' قطعة'+(paths[1]?' · البرتقالي إضافي':'');
  }else{
    const {left=0,right=0,top=0,bottom=0}=data||{};
    const a=scale(left),b=scale(right),c=scale(top),d=scale(bottom);
    box(40,3,200,70,sand,'#c78035');
    box(40+a,3+c,200-a-b,70-c-d);
    const bleed=mode==='bleed';
    if(bleed)add('rect',{x:40+a,y:3+c,width:200-a-b,height:70-c-d,fill:'none',stroke:'#122d47',strokeDasharray:'4 3'});
    for(const [x,y,n] of [[22,39,left],[258,39,right],[140,16,top],[140,67,bottom]])
      if(n>0)add('text',{x,y,textAnchor:'middle',fill:'#15253d',fontSize:11,children:round(n)});
    caption=bleed?(a+b+c+d?'البرتقالي لون زائد يُقصّ · القياسات بالملم':'الخط المتقطّع حد القص · دون لون زائد'):(a+b+c+d?'البرتقالي مساحة لا تُطبع · القياسات بالملم':'لا توجد هوامش محجوزة للطابعة');
  }
  return g('figure',{className:'ns-sketch','data-sketch':mode,children:[
    e('svg',{viewBox:'0 0 280 '+h,dir:'ltr','aria-hidden':true,children:shapes}),
    e('figcaption',{children:caption})]});
}

// Capture on the original geometry so a layout change cannot interrupt a drag.
function Grips({v,P,state,blocks,block,items,preview,one,index,marks,patch,edited,zoom=1,width,rows,locked}){
  const local=block?settingsFor(state.rollBlocks,index):{};
  const {jsx:e,jsxs:g}=v,c={...state.rollBlocks,...local};
  const root=P.useRef(null),held=P.useRef(null);
  const [px,size]=P.useState(1),[active,show]=P.useState(null);
  P.useLayoutEffect(()=>{
    const svg=root.current.ownerSVGElement;
    const measure=()=>{const k=svg.getScreenCTM()?.a;if(k>0)size(1/k)};
    const ro=new ResizeObserver(measure);ro.observe(svg);measure();
    return ()=>ro.disconnect();
  },[zoom,blocks,block,rows]);
  P.useEffect(()=>{held.current=null;show(null)},[state,block,zoom]);
  const grips=[],inset=c.markOffsetMm+c.paddingMm;
  const add=(name,x,y,axis,value,min,max,write)=>{
    if(max<=min)return;
    const selected=active?.name===name;
    const pos=selected?active.n-value:0;
    const point=ev=>axis==='x'?ev.clientX:ev.clientY;
    const apply=n=>{
      if(n===value||locked)return;
      if(edited&&!window.confirm('إعادة التوزيع تستبدل التحريك اليدوي. هل تريد المتابعة؟'))return;
      patch(write(n));
    };
    const limit=n=>Math.min(max,Math.max(min,Math.round(n*10)/10));
    const move=ev=>{
      const h=held.current;
      if(!h||h.id!==ev.pointerId||h.name!==name)return;
      const delta=point(ev)-h.start;
      if(Math.abs(delta)<2&&!h.changed)return;
      h.changed=true;
      const next=limit(value+delta*h.rate);
      if(next===h.n)return;
      h.n=next;
      preview?.(next===value?null:write(next));
      show({name,n:h.n,x,y,axis,pos:h.n-value});
    };
    const cancel=()=>{if(!held.current)return;held.current=null;show(null);preview?.(null)};
    grips.push(g('g',{className:'ns-grip',role:'slider',tabIndex:0,'aria-label':name,
      'aria-orientation':axis==='x'?'horizontal':'vertical','aria-valuemin':min,'aria-valuemax':max,'aria-valuenow':selected?active.n:value,
      style:{cursor:axis==='x'?'ew-resize':'ns-resize'},
      transform:'translate('+(x+(axis==='x'?pos:0))+' '+(y+(axis==='y'?pos:0))+') scale('+px+')',
      onPointerDown:ev=>{
        ev.stopPropagation();if(locked||held.current||ev.button!==0)return;
        ev.preventDefault();ev.currentTarget.focus({preventScroll:true});ev.currentTarget.setPointerCapture(ev.pointerId);
        held.current={name,id:ev.pointerId,start:point(ev),rate:px*(ev.shiftKey ? .1 : 1),n:value};
        show({name,n:value,x,y,axis,pos:0});
      },onPointerMove:move,onPointerCancel:cancel,onLostPointerCapture:cancel,
      onPointerUp:ev=>{if(held.current?.id!==ev.pointerId)return;move(ev);const n=held.current.n;cancel();apply(n)},
      onClick:ev=>ev.stopPropagation(),onDoubleClick:ev=>ev.stopPropagation(),
      onKeyDown:ev=>{if(ev.key==='Escape')cancel();if(!ev.key.startsWith('Arrow'))return;
        ev.preventDefault();ev.stopPropagation();apply(limit(value+(/Right|Down/.test(ev.key)?1:-1)*(ev.shiftKey ? .1 : 1)))},
      children:[e('title',{children:name+' · '+value+' مم'}),e('circle',{r:16,fill:'transparent'}),
        e('circle',{r:10,fill:selected?'#ad4808':name==='موضع علامات القص'?'#172f49':name==='هامش كل جانب'?'#a75509':'#075d91',stroke:'white',strokeWidth:1.5}),
        e('path',{transform:axis==='x'?'':'rotate(90)',stroke:'white',fill:'none',strokeWidth:1.5,d:'M-6 0H6 M-3 -3L-6 0L-3 3 M3 -3L6 0L3 3'})]},name));
  };
  const set=changes=>({rollBlocks:{...c,...changes}});
  const first=block||blocks[0],w=block?block.w:width,h=block?block.h:rows;
  const minDim=Math.min(first.h,...blocks.slice(0,c.columns||1).map(b=>b.w));
  const largest=Math.max(...state.stickers.map(s=>Math.min(s.widthMm,s.heightMm)));
  const room=Math.floor((minDim-largest)/2);
  if(block){
    const change=(key,value)=>scopedChange(state,index,one,key,value);
    const m=c.markOffsetMm,l=c.markLengthMm;
    add('هامش كل جانب',inset,h*.54,'x',inset,m+1,Math.min(room,m+h/3),n=>change('paddingMm',+(n-m).toFixed(3)));
    if(marks){
      const offset=m;
      add('موضع علامات القص',m+(first.padX||0),m+(first.arrowMm||0)+(first.padY||0)+l/2,'x',offset,1,Math.max(m,room-c.paddingMm),
        n=>change('markOffsetMm',n));
    }
    if(state.stickers.length===1&&items.length>1){
      const s=state.stickers[0],p=items[0];
      add('فاصل الملصقات',p.x-first.x+p.w,p.y-first.y+p.h/2,'x',local.intraGapMm??s.intraGapMm??0,0,Math.max(30,local.intraGapMm??s.intraGapMm??0),
        n=>change('intraGapMm',n));
    }
  }else{
    const cols=c.columns||1,gap=c.acrossGap||0;
    const available=w-state.margins.left-state.margins.right;
    const side=c.widthMode==='custom'?Math.max(0,(available-c.widthMm-gap*(cols-1))/2):0;
    const divisions=[0,...(c.edges?.length===cols-1?c.edges:Array.from({length:cols-1},(_,i)=>(i+1)/cols)),1];
    const minW=(2*inset+largest)/Math.min(...divisions.slice(1).map((x,i)=>x-divisions[i]));
    if(cols>1&&blocks.length>1)add('الفاصل الأفقي',blocks[1].x,first.h*.32,'x',gap,0,Math.floor((available-2*side-minW)/(cols-1)),
      n=>set({acrossGap:n,...(c.widthMode==='custom'?{widthMm:available-2*side-n*(cols-1)}:{})}));
    if(blocks.length>cols)add('الفاصل الطولي',w*.42,Math.min(h-10*px,first.h+c.gapMm),'y',c.gapMm,0,500,n=>set({gapMm:n,minPitch:true}));
    add('الهامش الجانبي للّفة',Math.max(11*px,first.x),first.h*.68,'x',side,0,Math.floor((available-minW-gap*(cols-1))/2),
      n=>set({widthMode:n?'custom':'machine',widthMm:available-2*n-gap*(cols-1)}));
  }
  const guide=active&&(active.axis==='x'?{x1:active.x+active.pos,x2:active.x+active.pos,y1:0,y2:h}:{x1:0,x2:w,y1:active.y+active.pos,y2:active.y+active.pos});
  return g('g',{ref:root,children:[active&&e('line',{...guide,pointerEvents:'none',stroke:'#b84d09',strokeWidth:px*1.6,strokeDasharray:(4*px)+' '+(3*px)}),...grips,active&&g('g',{pointerEvents:'none',transform:'translate('+w/2+' '+(active.y>h/2?h*.25:h*.75)+') scale('+px+')',children:[
    e('rect',{x:-108,y:-19,width:216,height:38,rx:8,fill:'#14394d'}),
    e('text',{x:0,y:5,textAnchor:'middle',direction:'rtl',fontSize:14,fill:'white',children:active.name+' · '+ +active.n.toFixed(2)+' مم'})]})]});
}

function Templates({v,P,c,margins,patch,machineId,roll}){
  const key='nasaq.roll.v1.'+machineId+'.'+roll;
  const read=()=>{try{return JSON.parse(localStorage.getItem(key)||'[]')}catch{return []}};
  const [name,setName]=P.useState(''),[msg,status]=P.useState('');
  const e=v.jsx, list=read();
  const save=()=>{
    const title=name.trim();
    if(!title)return status('اكتب اسم القالب');
    const settings={};
    for(const k of ['manualGrid','columns','edges','widthMode','widthMm','lengthMm','paddingMm','arrowMm','gapMm','acrossGap','markOffsetMm','markLengthMm','stroke','mid','hugInk','independentFeeds','minPitch','fillLast'])
      settings[k]=c[k];
    try{
      localStorage.setItem(key,JSON.stringify([...list.filter(x=>x.title!==title),{title,settings,margins}]));
      setName('');status('حُفظ '+title);
    }catch{status('تعذّر الحفظ على الجهاز')}
  };
  return v.jsxs('div',{className:'ns-fields',children:[
    e('small',{children:'محليًا لهذا العرض · يشمل الهوامش والبلوكات والعلامات. الحفظ بنفس الاسم يستبدل القالب.'}),
    e('input',{placeholder:'اسم القالب',maxLength:60,value:name,onChange:x=>setName(x.target.value)}),
    e('button',{type:'button',onClick:save,children:'حفظ الإعدادات'}),
    ...list.map(x=>e('button',{type:'button',children:'استخدام '+x.title,onClick:()=>{
      if(c.byBlock&&Object.keys(c.byBlock).length&&!confirm('استبدال تعديلات البلوكات الفردية؟'))return;
      patch({margins:x.margins,rollBlocks:{...c,...x.settings,byBlock:{}}});status('طُبّق '+x.title)
    }},x.title)),e('small',{role:'status',children:msg})]});
}

function GridFields({v,P,c,width,stickers,update,blocks,pieces}){
  const e=v.jsx,g=v.jsxs,s=stickers[0],d=c.manualGrid||{};
  const [draft,set]=P.useState({}),[error,warn]=P.useState('');
  const n=c.columns||1,limit=d.autoLength||c.lengthMm;
  const calc=(cols,cap,X,Y)=>{
    const w=c.widthMode==='custom'&&cols===n?c.widthMm/cols:(width-(cols-1)*(c.acrossGap||0))/cols;
    const border=2*(c.paddingMm+c.markOffsetMm),top=border+(c.arrowMm||0);
    const gap=s.intraGapMm||0;
    const options=['vertical','horizontal'].filter(o=>!s.orientation||s.orientation==='auto'||s.orientation===o);
    return options.map(orientation=>{
      const a=(orientation==='vertical'?Math.min:Math.max)(s.widthMm,s.heightMm);
      const b=a===s.widthMm?s.heightMm:s.widthMm;
      const mx=Math.floor((w-border+gap+1e-7)/(a+gap)),my=Math.floor((cap-top+gap+1e-7)/(b+gap));
      const x=X||mx,y=Y||Math.max(1,my);
      const span=x*(a+gap)-gap,len=y*(b+gap)-gap+top;
      return {orientation,x,y,mx,my,span,len,free:w-border-span,valid:x<=mx&&x>0&&y>0};
    }).sort((a,b)=>Number(b.valid)-Number(a.valid)||(Y?Number(b.orientation===d.orientation)-Number(a.orientation===d.orientation):0)||b.x*b.y-a.x*a.y)[0];
  };
  if(!s)return null;
  const single=stickers.length===1;
  const p=calc(n,limit,d.cols,d.rows);
  const maxCols=(!s.orientation||s.orientation==="auto")?Math.floor((p.span+p.free+(s.intraGapMm||0)+1e-7)/(Math.min(s.widthMm,s.heightMm)+(s.intraGapMm||0))):p.mx;
  const fmt=x=>+x.toFixed(2);
  function apply(key,str){
    const val=str===''?null:Number(str);
    if(str!==''&&(!Number.isInteger(val)||val<1))return warn('أدخل عددًا صحيحًا موجبًا');
    if(key==='total'){
      const min=Math.ceil(s.quantity/(p.x*p.y));
      if(val&&(val<min||val*p.x*p.y>30000||val>10000))return warn('الحد الأدنى '+min+' بلوكًا. راجع الكمية وحد 30000 قطعة.');
      set({});warn('');update({targetBlocks:val,fillLast:true});return;
    }
    const cols=key==='n'?val||1:n,cap=limit;
    const X=key==='x'?val:key==='y'&&val?(d.cols||p.x):d.cols,Y=key==='y'?val:d.rows;
    if(cols>20)return warn('حتى 20 بلوكًا عبر العرض');
    const next=calc(cols,cap,X,Y);
    if(!next.valid)return warn('العرض لا يتسع. أقصى عدد للأعمدة '+next.mx+'.');
    if(next.len>10000||next.x*next.y>30000)return warn('تجاوزت سعة المحرك. قلّل عدد الصفوف.');
    warn('');set({});
    const manualGrid=single&&(X||Y)?{cols:X,rows:Y,autoLength:cap,span:next.span,orientation:next.orientation}:null;
    update({targetBlocks:null,columns:cols,...(key==='n'?{widthMode:'machine',edges:[]}:{}),manualGrid,
      lengthMm:manualGrid?Math.max(50,+next.len.toFixed(4)):cap});
  }
  function input(key,event){
    const str=event.target.value.replace(/[٠-٩]/g,x=>String(x.charCodeAt(0)-1632));
    const max=key==='x'?maxCols:key==='n'?20:key==='total'?Math.min(10000,Math.floor(30000/(p.x*p.y))):Math.min(Math.floor(30000/p.x),Math.floor((10000-2*insetForRows()-(c.arrowMm||0)+(s.intraGapMm||0))/((p.orientation==='vertical'?Math.max:Math.min)(s.widthMm,s.heightMm)+(s.intraGapMm||0))));
    if(str&&(!/^\d+$/.test(str)||+str<1||+str>max)){
      event.target.value=String(({n,x:d.cols||p.x,y:d.rows||p.y,total:c.targetBlocks||''})[key]);
      set({});
      warn(key==='x'?'عرض البلوك يسمح بـ '+max+' أعمدة كحد أقصى. لتضيف عمودًا، قلّل الفاصل أو عدد البلوكات عبر العرض.':'أدخل عددًا من 1 إلى '+max+' في هذا الحقل.');
      event.target.select();return;
    }
    warn('');set({[key]:str});
  }
  function insetForRows(){return c.paddingMm+c.markOffsetMm}
  const step=(key,value,delta)=>{
    const next=Number(draft[key]||value||blocks?.length||1)+delta;
    if(next<1)return;
    if(key==='x'&&next>maxCols)return warn('عرض البلوك يسمح بـ '+maxCols+' أعمدة فقط.');
    if(key==='total'&&next*p.x*p.y>30000)return warn('تجاوزت سعة الإنتاج.');
    apply(key,String(next));
  };
  const field=(key,label,value,hint)=>g('div',{style:{display:'grid',gap:5,minWidth:0,fontWeight:700},children:[
    label,g('div',{className:'ns-count-step',children:[e('input',{type:'text',inputMode:'numeric','aria-label':label,placeholder:'تلقائي',
    style:{width:'100%',minWidth:0,height:42,border:'1px solid #b7cde0',borderRadius:7,textAlign:'center',background:'white'},
    value:draft[key]??String(value),onFocus:a=>a.target.select(),onInput:a=>input(key,a),onChange:()=>{},
    onBlur:a=>{if(key in draft)apply(key,a.target.value)},onKeyDown:a=>{if(['ArrowUp','ArrowDown'].includes(a.key)){a.preventDefault();step(key,value,a.key==='ArrowUp'?1:-1)}
    if(a.key==='Enter'){a.preventDefault();a.target.blur()}
    if(a.key==='Escape'){set({});warn('')}}}),...[1,-1].map(delta=>e('button',{type:'button','aria-label':(delta>0?'زيادة ':'إنقاص ')+label,
      onMouseDown:a=>a.preventDefault(),onClick:()=>step(key,value,delta),children:delta>0?'▲':'▼'},delta))]}),e('small',{className:'ns-size-tip',children:hint})]},key);
  return g('div',{style:{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:12},children:[
    single&&p.valid&&g('div',{style:{gridColumn:'1/-1',padding:'10px 14px',background:'#ecf7f5',borderRadius:10,color:'#064e47'},children:[
      e('strong',{children:n===1?'بلوك واحد بعرض اللفّة':n+' بلوكات في كل صف'}),
      g('svg',{viewBox:'0 0 320 74',width:'100%',height:74,role:'img','aria-label':'توزيع الملصقات عبر اللفة',children:[
        ...Array.from({length:n},(_,i)=>{
          const w=310/n-4,x=7+i*310/n;
          const nx=Math.min(p.x,Math.max(1,Math.floor(w/3))),ny=Math.min(16,p.y);
          const dx=(w-6)/nx,dy=54/ny;
          return g('g',{children:[
            e('rect',{x,y:5,width:w,height:64,rx:2,fill:'white',stroke:'#8dbcb7'}),
            e('path',{fill:'#198779',d:Array.from({length:nx*ny},(_,j)=>
              'M'+(x+3+j%nx*dx)+' '+(10+Math.floor(j/nx)*dy)+'h'+(dx-.8)+'v'+(dy-.8)+'h-'+(dx-.8)+'Z').join('')})
          ]},i)
        })]}),
      e('div',{children:'داخل البلوك · '+p.x+' عمود × '+p.y+' صف = '+p.x*p.y+' قطعة'}),
      e('small',{children:'رسم توضيحي · '+(p.orientation==='vertical'?'وضع طولي':'وضع عرضي')})
    ]}),
    field('n','بلوكات عبر العرض',n,'عرض البلوك '+fmt((width-(n-1)*(c.acrossGap||0))/n)+' مم'),
    e('strong',{style:{alignSelf:'center',color:'#086951'},children:'طول البلوك '+fmt(c.lengthMm)+' مم'}),
    single&&field('x','عدد الأعمدة',d.cols||p.x,'العرض '+fmt(p.span)+' مم · متبقي '+fmt(p.free)+' مم · حتى '+maxCols),
    single&&field('y','عدد الصفوف',d.rows||p.y,'طول الملصقات '+fmt(p.len-2*(c.paddingMm+c.markOffsetMm)-(c.arrowMm||0))+' مم · '+p.x*p.y+' قطعة'),
    single&&d.cols&&d.rows&&!c.independentFeeds&&g('details',{style:{gridColumn:'1/-1'},children:[
      e('summary',{children:'إجمالي البلوكات · '+(blocks?.length||0)}),
      field('total','إجمالي البلوكات',c.targetBlocks||'','امسح العدد للعودة إلى الكمية المطلوبة')
    ]}),
    e('small',{role:error?'alert':'status',style:{gridColumn:'1/-1',background:error?'#fff2dc':'transparent',padding:error?10:0,borderRadius:7,fontWeight:650,color:error?'#894003':'#12665c'},children:error||(!p.valid?'لم تعد الشبكة تتسع. راجع العدد الفعلي قبل الاعتماد.':metres())})]});
  function metres(){return 'يتغيّر طول البلوك مع عدد الصفوف. اضغط Enter أو غادر الحقل للتطبيق.'}
}

export function RepeatEdit({v,P,blocks,pieces,index,commit,close,state}){
  const e=v.jsx,g=v.jsxs,b=blocks[index]||blocks[0];
  const source=P.useMemo(()=>partsIn(b,pieces),[pieces,b]);
  const [items,set]=P.useState(source),[selected,pick]=P.useState(0),drag=P.useRef(null);
  const [notice,say]=P.useState('');
  const groups=P.useMemo(()=>{
    const bins=new Map(),cols=state.rollBlocks.columns||1,pitch=blocks[cols]?blocks[cols].y-blocks[0].y:b.h;
    for(const p of pieces){
      const row=Math.floor((p.y+p.h/2-blocks[0].y)/pitch);
      for(let j=row*cols;j<(row+1)*cols&&blocks[j];j++){
        const block=blocks[j];
        if(!partsIn(block,[p]).length)continue;
        if(!bins.has(block))bins.set(block,[]);
        bins.get(block).push(p);break;
      }
    }
    const near=(x,y)=>Math.abs(x-y)<.005;
    return [...bins].filter(([block,list])=>list.length===source.length&&near(b.w,block.w)&&near(b.h,block.h)&&
      near(b.innerW,block.innerW)&&near(b.innerH,block.innerH)&&list.every((p,i)=>{
        const q=source[i];return p.groupId===q.groupId&&p.rotated===q.rotated&&near(p.x-block.x,q.x-b.x)&&near(p.y-block.y,q.y-b.y);
      }));
  },[pieces,blocks,b,source]);
  function move(i,x,y){
    const p=items[i],gap=state.rollBlocks.byBlock?.[index]?.intraGapMm??state.stickers.find(s=>s.id===p.groupId)?.intraGapMm??0;
    const bleed=p.bleed||{};
    if(x<b.innerX+(bleed.left||0)-.001||y<b.innerY+(bleed.top||0)-.001||
       x+p.w+(bleed.right||0)>b.innerX+b.innerW+.001||y+p.h+(bleed.bottom||0)>b.innerY+b.innerH+.001||
       items.some((q,j)=>j!==i&&x<q.x+q.w+gap-.001&&x+p.w+gap>q.x+.001&&y<q.y+q.h+gap-.001&&y+p.h+gap>q.y+.001)){
      say('لا توجد مساحة كافية هنا. حافظ على الفاصل والهامش.');return;
    }
    say('');set(items.map((q,j)=>i===j?{...q,x,y}:q));
  }
  const save=()=>{
    const replacements=new Map();
    for(const [block,list] of groups)list.forEach((p,i)=>replacements.set(p,{...p,x:items[i].x-b.x+block.x,y:items[i].y-b.y+block.y}));
    commit(pieces.map(p=>replacements.get(p)||p));close();
  };
  const btn=(children,onClick,disabled=false)=>e('button',{type:'button',children,onClick,disabled});
  return g('section',{className:'ns-repeat',dir:'rtl',children:[
    e('strong',{children:'تعديل البلوك '+(index+1)+' · '+items.length+' قطعة'}),
    e('div',{children:'اسحب قطعة أو حدّدها ثم حرّكها بأسهم لوحة المفاتيح بمقدار 1 مم.'}),
    g('svg',{viewBox:'0 0 '+b.w+' '+b.h,children:[
      e('rect',{width:b.w,height:b.h,fill:'white'}),
      e('path',{d:outline(b,b.markOffsetMm,b.markLengthMm),stroke:'#182738',fill:'none'}),
      ...items.map((p,i)=>e('rect',{x:p.x-b.x,y:p.y-b.y,width:p.w,height:p.h,fill:i===selected?'#47bcaa':'#d5eeea',stroke:'#126b63',strokeWidth:.5,
        tabIndex:0,onKeyDown:a=>{const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[a.key];if(delta){a.preventDefault();move(i,p.x+delta[0],p.y+delta[1])}},
        onPointerDown:a=>{pick(i);a.currentTarget.focus();a.currentTarget.setPointerCapture(a.pointerId);drag.current={x:a.clientX,y:a.clientY,p,i,k:a.currentTarget.ownerSVGElement.getScreenCTM().a}},
        onPointerMove:a=>{const d=drag.current;if(d&&i===d.i)move(i,d.p.x+Math.round((a.clientX-d.x)/d.k),d.p.y+Math.round((a.clientY-d.y)/d.k))},
        onLostPointerCapture:()=>drag.current=null},i))]}),
    e('small',{role:'status',children:notice||'سيُطبّق على '+groups.length+' من '+blocks.length+' بلوك. البلوكات المختلفة تبقى كما هي.'}),
    g('div',{children:[btn('حفظ على البلوكات المتطابقة',save,!groups.length||items===source),btn('إلغاء',close)]})
  ]});
}
