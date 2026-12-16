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
  if(config.sky && (config.paddingMm<config.markLengthMm+2||config.markOffsetMm<1))
    return {error:"اترك هامشًا داخليًا يزيد عن طول العلامة بمقدار 2 مم على الأقل."};
  return {count,sizes,offsets:sizes.map((_,i)=>x+gap*i+sizes.slice(0,i).reduce((a,b)=>a+b,0))};
}
// Enlarged top-left corner. Dashed line is the printable limit.
function corner(v,inset,offset,length,left=inset,top=inset,stroke=1){
  const {jsx:e,jsxs:g}=v;
  const scale=59/Math.max(12,inset);
  const m=offset*scale,l=length*scale,b=inset*scale;
  const dx=left*scale,dy=top*scale;
  return g('svg',{'aria-label':'تكبير الزاوية العلوية اليسرى',viewBox:'-1 -1 165 106',overflow:'hidden',className:'ns-corner',children:[
    e('rect',{width:165,height:106,fill:'#fff5e4',stroke:'#94afc0'}),
    e('rect',{x:b,y:b,width:165,height:106,fill:'white'}),e('path',{d:'M165 '+b+'H'+b+'V106',stroke:'#178776',strokeDasharray:'3 2',fill:'none'}),
    e('rect',{x:dx,y:dy,width:Math.max(0,165-dx),height:Math.max(0,106-dy),fill:'#c7ece6',stroke:'#147565'}),
    e('path',{d:'M'+m+' '+(m+l)+'v-'+l+'h'+l,stroke:'#101f34',strokeWidth:Math.max(.65,stroke*scale),fill:'none'}),
    e('path',{d:'M'+(m+l)+' '+m+'H'+b+'M'+b+' '+(m-3)+'v6M'+(m+l)+' '+(m-3)+'v6',stroke:'#cf590b',strokeWidth:1.6,fill:'none'}),
    e('path',{d:'M'+b+' '+m+'V'+b,stroke:'#cf590b',strokeDasharray:'2 2',fill:'none'}),
    e('text',{x:b+5,y:Math.max(11,m+4),fill:'#a63900',fontSize:11,direction:'ltr',children:+(inset-offset-length).toFixed(2)+' mm'})
  ]});
}
export function controls(v,c,update,width,Input,unit,margins,blocks,P,stickers,total,setSticker){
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
    value:c[key]??0,onChange:x=>resize({[key]:Math.max(min,x)})},key);
  const fmt=x=>+(x/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(unit==='mm'?2:4);
  const plan=grid(c,width);
  const available=width-gap*(count-1);
  const side=Math.max(0,+((available-space)/2).toFixed(3));
  const rows=Math.ceil((blocks?.length||0)/count);
  const feedGap=+(margins.top+margins.bottom).toFixed(3);
  const difference=+((feedGap-c.gapMm)*Math.max(0,rows-1)).toFixed(2);
  const feed=!!c.independentFeeds;
  const perSide=x=>update({widthMode:x?'custom':'machine',widthMm:available-2*x});
  const check=(label,checked,change)=>group('label',{className:'ns-check',children:[
    el('input',{type:'checkbox',checked:!!checked,onChange:e=>change(e.target.checked)}),label]});
  const section=(title,body)=>group('details',{name:'ns-roll-settings',children:[
    el('summary',{children:title}),el('div',{className:'ns-fields',children:body})]});
  const pair=(...children)=>el('div',{className:'ns-pair',children});
  const restored=c.beforeSky||{paddingMm:12,markOffsetMm:8,markLengthMm:12,stroke:1};
  const previous={paddingMm:c.paddingMm,markOffsetMm:c.markOffsetMm,markLengthMm:c.markLengthMm,stroke:c.stroke||1};

  const inset=+(c.paddingMm+c.markOffsetMm).toFixed(4);
  const minClear=c.sky?2:0;
  const length=Math.min(c.markLengthMm,Math.max(1,inset-1));
  const offset=Math.max(1,Math.min(c.markOffsetMm,inset-length));
  const clear=Math.max(0,+(inset-length-offset).toFixed(3));
  const markField=(title,value,min,change)=>el(Input,{label:title,value,min,onChange:x=>change(Math.max(min,x)),unitSuffix:'mm'});
  const border=Math.max(inset,length+minClear+1);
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
    pair(group('label',{className:'ns-quantity',children:['بلوكات في الصف',
      el('select',{value:count,onChange:e=>select(+e.target.value),
        children:Array.from({length:20},(_,i)=>el('option',{value:i+1,children:i+1},i))})]}),
      dim('طول البلوك','lengthMm',50)),
    el('small',{children:'العدد عبر عرض اللفّة. الطول باتجاه السحب ويشمل الهوامش.'}),
    plan.error?el('small',{role:'alert',children:plan.error}):group('div',{className:'ns-diagram',role:'status',children:[
      el('div',{className:'ns-lanes',dir:'ltr',children:plan.sizes.map((w,i)=>el('span',{style:{flexGrow:w},
        children:count<6?widths[i]:''},i))}),
      el('small',{children:widths.every(x=>x===widths[0])?'عرض كل بلوك '+widths[0]+' '+unit:'العروض من اليسار ('+unit+') '+widths.join(' / ')})
    ]}),
    stickers.length===1&&group('div',{className:'ns-yield',children:[
      check('ملء آخر صف بملصقات إضافية',!!c.fillLast,fillLast=>update({fillLast})),
      !!blocks?.length&&el('b',{role:'status',children:outputText(stickers,total)}),
      el('small',{children:c.fillLast?'نستعمل ما يتّسع له الصف دون زيادة السحب. أزل التحديد لطباعة المطلوب فقط.':'نطبع الكمية المطلوبة فقط، وقد يبقى جزء من الصف فارغًا.'})
    ]}),
    stickers.length===1&&el(Input,{label:'فاصل الملصقات (مم)',unitSuffix:'mm',min:0,value:stickers[0].intraGapMm??0,onChange:x=>setSticker(stickers[0].id,{intraGapMm:x,bleedLayoutMode:x>0?'perPiece':stickers[0].bleedLayoutMode})}),
    (count>1||!c.independentFeeds)&&pair(count>1&&dim('فاصل أفقي ↔','acrossGap'),
       !c.independentFeeds&&dim('فاصل طولي ↕','gapMm')),
    el('small',{children:c.independentFeeds?'يبدأ كل صف بسحب جديد. تُستخدم هوامش الماكينة.':rows===1?'صف واحد فقط. يظهر تأثير الفاصل الطولي عند وجود صف ثانٍ.':'الأفقي بين بلوكين في الصف نفسه. الطولي بين صفّين.'}),
    count>1&&el('small',{className:'ns-reserve',children:'بين الملصقات في بلوكين متجاورين '+ +(gap+2*inset).toFixed(2)+' مم على الأقل. منها '+gap+' مم للفاصل و'+inset+' مم لكل هامش.'}),
    section('تقسيم العرض وسحب اللفّة',[
      count>1&&el('small',{children:'اسحب نحو اليمين لتوسيع البلوك الأيسر وتضييق الأيمن. يبقى الفراغ بينهما ثابتًا.'}),
      ...edges.map((x,i)=>line(i,x)),
      !!c.edges?.length&&button('تقسيم بالتساوي',()=>select(count)),
      el(Input,{label:'فراغ إضافي على كل جانب (مم)',unitSuffix:'mm',value:side,min:0,
        max:Math.max(0,Math.floor((available-count*(2*inset+1))/2)),onChange:x=>perSide(Math.max(0,x))}),
      group('div',{className:'ns-rail',children:[
        el('span',{style:{width:100*side/width+'%'}}),
        el('b',{children: +(width-2*side).toFixed(2)+' مم للبلوكات والفواصل'}),
        el('span',{style:{width:100*side/width+'%'}})]}),
      el('small',{children:side?'يمين '+side+' مم ويسار '+side+' مم بعد هوامش الطابعة. اكتب صفرًا لاستعمال العرض المتاح.':'العرض كامل. اكتب 10 لترك 10 مم يمينًا و10 مم يسارًا.'}),
      el('b',{children:'كيف ستطبع الصفوف؟'}),
      group('div',{className:'ns-pair',children:[
        button('دفعة واحدة',()=>update({independentFeeds:false}),!feed),
        button('كل صف منفصل',()=>update({independentFeeds:true}),feed)]}),
      el('small',{children:rows===1?'صف واحد فقط. النتيجة نفسها في الحالتين.':
        (feed?'سحب مستقل لكل صف. بين الصفوف '+feedGap+' مم من هوامش الطابعة.':'سحب واحد. بين الصفوف '+c.gapMm+' مم.')+
        (rows>1?' عند الفصل '+rows+' سحبات'+(difference?'، والطول '+(difference>0?'يزيد ':'ينقص ')+Math.abs(difference)+' مم مقارنة بدفعة واحدة.':' بنفس الطول لأن الفاصل يساوي الهوامش.'):'')})
    ]),
    group('details',{id:'ns-registration',name:'ns-roll-settings',children:[
      el('summary',{children:'علامات القص'}),
      group('div',{className:'ns-fields',children:[
        c.hugInk&&el('small',{children:'التقريب مفعّل من معاينة البلوك. تتحرّك العلامات حسب الفراغ الفعلي.'}),
        check('استخدام إعداد Skycut التجريبي',!!c.sky,on=>update(on?
          {beforeSky:previous,sky:true,paddingMm:22,markOffsetMm:10,markLengthMm:20}:
          {sky:false,mid:false,paddingMm:restored.paddingMm,markOffsetMm:restored.markOffsetMm,markLengthMm:restored.markLengthMm,stroke:restored.stroke})),
        group('div',{className:'ns-mark',children:[
          markField(c.hugInk?'الفاصل عن الطباعة الفعلية':'المسافة بين العلامة وحدّ الطباعة',clear,minClear,x=>update({paddingMm:+(length+x).toFixed(3)})),
          corner(v,inset,offset,length,inset,inset,c.stroke||1),
          el('small',{children:(clear<=minClear?'بلغت الحد الأدنى '+minClear+' مم. ':'')+'البرتقالي هو الفاصل. تقليله يوسّع مساحة الطباعة.'})
        ]}),
        pair(markField('طول العلامة',length,1,x=>update({markLengthMm:x,paddingMm:+(x+clear).toFixed(3)})),
          markField('بُعدها عن الحافة',offset,1,x=>update({markOffsetMm:x}))),
        group('div',{className:'ns-effect',role:'status',children:[
          el('b',{children:'هامش كل جانب '+border+' مم'}),
          el('small',{children:'الحافة '+offset+' + العلامة '+length+' + الفاصل '+clear+' مم'}),
          !plan.error&&el('small',{children:'مساحة الطباعة في أول بلوك · عرض '+ +(plan.sizes[0]-2*border).toFixed(2)+' مم وطول '+ +(c.lengthMm-2*border).toFixed(2)+' مم'}),
          el('small',{children:'حرّك الزاوية السوداء بتغيير بُعدها عن الحافة. لا يزيد العدد إلا إذا اتّسع صف أو عمود آخر.'})
        ]}),
        c.sky&&group('details',{className:'ns-mark-shape',children:[
          el('summary',{children:'سماكة الخط وعلامات المنتصف'}),
          group('label',{children:['سماكة الخط · '+(c.stroke||1)+' مم',el('input',{type:'range',dir:'ltr',min:.5,max:2,step:.1,value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
          check('إضافة علامة في منتصف كل جانب',!!c.mid,on=>update({mid:on}))
        ]}),
        el('small',{children:'جرّب قراءة بلوك واحد في SignMaster قبل تكرار الطباعة.'})
      ]})
    ]}),
    section('تعديل بعبارة قصيرة',[el(QuickEdit,{v,P,c,width,side,update})]),
  ]});
}

export function limit(groups,c){
  if(groups.length!==1)return groups;
  const [g]=groups;
  const capacity=Math.ceil(c.widthMm*c.lengthMm/(g.widthMm*g.heightMm));
  return g.quantity<=capacity?groups:[{...g,quantity:capacity}];
}

export function BlockView({v,P,blocks,pieces,chosen,choose,unit,marks,state,machine,patch,edited,computing,full,fullScreen}){
  const cfg=state.rollBlocks;
  const [proposal,setProposal]=P.useState(null);
  const [busy,setBusy]=P.useState(false);
  const worker=P.useRef(null);
  P.useEffect(()=>{setProposal(null);setBusy(false);return ()=>worker.current?.terminate()},[blocks]);
  const trial=()=>{
    setBusy(true);setProposal(null);
    const w=worker.current=new Worker(new URL('./montage.worker-CDPqAYZS.js?space=2',import.meta.url),{type:'module'});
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
  const items=partsIn(b,pieces);
  const inset=Math.min(b.innerX-b.x,b.innerY-b.y);
  const base=Math.max(1,Math.min(b.markOffsetMm,inset-1)),l=Math.max(1,Math.min(b.markLengthMm,inset-base));
  const m=base;
  const clearance=+(inset-l-m).toFixed(2);

  const edges=[b.w,b.w,b.h,b.h];
  for(const p of items){
    const dx=p.x-b.x,dy=p.y-b.y;
    edges[0]=Math.min(edges[0],dx);edges[1]=Math.min(edges[1],b.w-dx-p.w);
    edges[2]=Math.min(edges[2],dy);edges[3]=Math.min(edges[3],b.h-dy-p.h);
  }
  const extra=edges.map(n=>Math.max(0,+(n-inset).toFixed(2)));
  const fmt=n=>+(n/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(unit==='mm'?2:4);
  const btn=(children,step)=>el('button',{type:'button',disabled:i+step<0||i+step>=blocks.length,onClick:()=>choose(i+step),children});
  return group('section',{className:'ns-block',dir:'rtl',children:[
    group('div',{className:'ns-bar',children:[
      el('button',{type:'button',onClick:()=>choose(null),children:full?'عرض اللفّة كاملة':'العودة إلى الصفوف'}),
      group('div',{className:'ns-zoom',dir:'ltr',role:'group','aria-label':'تكبير المعاينة فقط',children:[
        el('button',{type:'button','aria-label':'تصغير البلوك',disabled:scale<=1,onClick:()=>zoom(.5),children:'−'}),
        el('button',{type:'button','aria-label':'إظهار البلوك كاملًا',title:'إظهار البلوك كاملًا',onClick:()=>zoom(0),children:Math.round(scale*100)+'%'}),
        el('button',{type:'button','aria-label':'تكبير البلوك',disabled:scale>=32,onClick:()=>zoom(2),children:'+'})
      ]}),
      btn('السابق',-1),el('select',{'aria-label':'رقم البلوك',value:i,onChange:e=>choose(+e.target.value),
        children:blocks.map((_,j)=>el('option',{value:j,children:'بلوك '+(j+1)+' من '+blocks.length},j))}),btn('التالي',1)]}),
    group('div',{className:'ns-sheet-info',children:[
      el('b',{children:items.length+' قطعة في البلوك'}),
      el('span',{className:'ns-dimension',children:'العرض '+fmt(b.w)+' · الطول '+fmt(b.h)+' '+({mm:'مم',cm:'سم',m:'م'}[unit]||unit)}),
      state.stickers.length===1&&items[0]&&el('span',{className:'ns-physical',children:'القطعة '+items[0].w+' × '+items[0].h+' مم · الفاصل '+ +(state.stickers[0].intraGapMm||0).toFixed(3)+' مم'}),
      el('span',{className:'ns-key',children:'هامش القص'}),
      el('span',{className:'ns-key ns-free',children:'فراغ'})]}),
    el('div',{...events,title:scale>1?'اسحب للتنقّل واضغط على النسبة للعودة':'انقر مرتين لتكبير أي جزء',children:group('svg',{viewBox:'0 0 '+b.w+' '+b.h,children:[
      el('rect',{width:b.w,height:b.h,fill:'#fff5e4'}),
      el('rect',{x:inset,y:inset,width:b.w-2*inset,height:b.h-2*inset,fill:'white',stroke:'#d08932',strokeDasharray:'2 2',strokeWidth:.4}),
      el('path',{className:'ns-single-pieces',fill:'#d3eeea',stroke:'#186861',strokeWidth:.35,
        d:layoutPath(b,items)}),
      marks&&el('path',{stroke:'#111',strokeWidth:b.stroke||1,fill:'none',d:outline(b,m,l)})
    ]})}),
    group('div',{className:'ns-panel',children:[
      group('div',{className:'ns-bottom-line',role:'status',children:[
        el('b',{children:computing?'جارٍ التحديث…':outputText(state.stickers,pieces.length)}),
        el('span',{children:edited?'توزيع يدوي':blocks.length+' بلوك · '+ +((blocks.at(-1).y+blocks.at(-1).h+state.margins.bottom)/1000).toFixed(3)+' م سحب'})
      ]}),
      group('div',{className:'ns-inblock',children:[
      group('div',{className:'ns-space',children:[
        group('div',{className:'ns-label',children:[el('b',{children:cfg.hugInk?'الفاصل عن الطباعة':'الفاصل عن الخط المتقطّع'}),marks&&el('strong',{children:clearance+' مم'})]}),
        marks?group('label',{className:'ns-hug',children:[
          el('input',{type:'checkbox',checked:!!cfg.hugInk,disabled:computing||busy,onChange:ev=>apply({...cfg,hugInk:ev.target.checked})}),
          'قرّب العلامات من الملصقات في كل البلوكات'
        ]}):el('small',{children:'العلامات مخفية. اضغط على العين لإظهارها.'}),
        marks&&group('div',{className:'ns-measure',children:[
          corner(v,inset,base,l,edges[0]-(b.padX||0),edges[2]-(b.padY||0),b.stroke||1),
          el('small',{children:'إلى حافة الملصقات · يسار '+Math.max(0,+(edges[0]-base-l-(b.padX||0)).toFixed(2))+' مم · أعلى '+Math.max(0,+(edges[2]-base-l-(b.padY||0)).toFixed(2))+' مم'})]}),
        !fullScreen&&el('button',{className:'ns-edit-marks',type:'button',onClick:openMarks,children:'ضبط علامات القص'})
      ]}),
      group('div',{className:'ns-space',children:[
        el('b',{children:'الفراغ حول الملصقات'}),
        el('bdi',{children:'الهامش '+ +inset.toFixed(2)+' مم'}),
        !proposal&&el('small',{className:'ns-remaining',children:'الفراغ (مم) · أعلى '+extra[2]+' · أسفل '+extra[3]+' · يمين '+extra[1]+' · يسار '+extra[0]}),
        !proposal&&el('small',{children:'نقارن أطوال البلوك والفواصل لنفس الكمية. يمكنك مراجعة التوفير قبل التطبيق.'}),
        !proposal&&el('button',{type:'button',disabled:computing||busy,onClick:trial,children:busy?'جارٍ حساب البدائل…':'هل يمكن تقصير اللفّة؟'}),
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
  if('gapMm' in changes&&next.independentFeeds)throw Error('الفاصل الطولي يخص الطباعة دفعة واحدة.');
  if('acrossGap' in changes&&(next.columns||1)===1)throw Error('قسّم العرض إلى بلوكين على الأقل لتغيير الفاصل العرضي.');
  if('border' in changes||'markLengthMm' in changes){
    changes.paddingMm=+((changes.border??(c.paddingMm+c.markOffsetMm))-c.markOffsetMm).toFixed(3);
    if(next.markLengthMm<1||changes.paddingMm<next.markLengthMm+(c.sky?2:0))throw Error('الهامش لا يكفي لطول العلامة وبُعدها عن الحافة.');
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
function QuickEdit({v,P,c,width,side,update}){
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
    parsed&&e('div',{className:'ns-lanes',dir:'ltr',children:plan.sizes.map((w,i)=>e('span',{style:{flexGrow:w},children:plan.count<7?i+1:''},i))}),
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
  const x=block.w-left,y=block.h-top;
  return 'M'+left+' '+(top+l)+'v-'+l+'h'+l+'M'+x+' '+(top+l)+'v-'+l+'h-'+l+
    'M'+left+' '+(y-l)+'v'+l+'h'+l+'M'+x+' '+(y-l)+'v'+l+'h-'+l+
    (block.mid?'M'+left+' '+block.h/2+'h'+l+'M'+x+' '+block.h/2+'h-'+l:'');
}
function layoutPath(b,items){
  return items.map(p=>'M'+(p.x-b.x)+' '+(p.y-b.y)+'h'+p.w+'v'+p.h+'h-'+p.w+'Z').join('');
}
export function RollRows({v,P,state,blocks,pieces,choose,row,go,width,height,marks,size,computing}){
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
      e('rect',{x:inset,y:inset,width:b.innerW,height:b.innerH,fill:'#fff'}),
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
      e('span',{children:'اضغط على البلوك لفتحه. الأرقام لا تُطبع.'})]}),
    g('svg',{dir:'ltr',className:'ns-paper',viewBox:'-2 -2 '+(width+4)+' '+(viewHeight+4),children:[
      e('rect',{width,height:viewHeight,fill:'white',stroke:'#92acb8',strokeWidth:1,vectorEffect:'non-scaling-stroke'}),
      ...shown.map(cell)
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
  const group=groups[0],y=blocks.at(-1).y,from=blocks.length-1;
  const end=from+grid.count-from%grid.count;
  let cut=placed.length;
  const last=blocks.at(-1);
  while(cut>0&&placed[cut-1].y>=y-.001&&placed[cut-1].x>=last.x-.001)cut--;
  const cache=new Map();
  for(let i=from;i<end&&placed.length<30000&&i<10000;i++){
    const col=i%grid.count,w=grid.sizes[col],x=left+grid.offsets[col];
    const capacity=Math.min(30000,Math.ceil(w*config.lengthMm/(group.widthMm*group.heightMm)));
    const start=i===from?cut:placed.length;
    if(capacity<=placed.length-start)continue;
    if(!cache.has(w))cache.set(w,solve(w,[{...group,quantity:capacity}])?.placed||[]);
    const copies=cache.get(w);
    if(!copies.length)break;
    const n=Math.min(copies.length,30000-start);
    if(n<=placed.length-start)continue;
    if(i!==from)blocks.push(makeBlock(i+1,x,y,{...config,widthMm:w}));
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
    ['تكبير البلوك','استخدم + أو انقر مرتين على الزاوية. اسحب لاستكشاف البلوك واضغط على النسبة لإظهاره كاملًا. التكبير لا يغيّر مقاس الطباعة.'],
    ['التعديل اليدوي','حرّك القطع أو دوّرها. تغيير إعدادات التوزيع قد يستبدل مواضعك اليدوية، لذا اضبط المقاسات أولًا.'],
    ['الاعتماد','يخصّ اللفّة كلها حتى لو كنت تراجع بلوكًا واحدًا. راجع الناتج وطول السحب قبل الاعتماد.']
  ]],
  ['كيف أغيّر عدد الملصقات؟',[
    ['بلوكات في الصف','اختر 2 لتقسيم العرض إلى بلوكين متجاورين. زيادة العدد تصغّر عرض كل بلوك وتكرّر هوامش القص.'],
    ['طول البلوك','هو المقاس في اتجاه السحب، ويشمل الهوامش. تقصيره يسهّل تجربة جزء صغير وقد يزيد عدد الصفوف.'],
    ['ملء آخر صف','للتصميم الواحد فقط. يكمل آخر بلوك والبلوكات المتاحة بجواره بقطع إضافية دون سحب صف جديد. قد يزداد استهلاك الحبر ووقت القص.'],
    ['هل يمكن تقصير اللفّة؟','يقارن أطوالًا وفواصل مختلفة ويعرض اقتراحًا إذا قلّ السحب. راجع المسافات قبل تطبيقه على اللفّة.'],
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
    ['تقريب العلامات','يستبعد البياض الزائد حول الملصقات ويحافظ على امتداد اللون والفاصل. تتقارب العلامات دون تغيير عدد الملصقات. جرّب بلوكًا قبل التكرار.'],
    ['علامات الزوايا','تساعد آلة القص على تحديد موضع الطباعة. زر العين يظهرها أو يخفيها في المعاينة.'],
    ['الفاصل','الخط البرتقالي يوضح المسافة حتى حدّ الطباعة. الهامش يساوي بُعد الحافة وطول العلامة والفاصل معًا.'],
    ['طول العلامة','طول كل ذراع من الزاوية السوداء. زيادته قد تتطلب هامشًا أكبر.'],
    ['بُعد الزاوية عن الحافة','المسافة من حافة البلوك إلى الزاوية السوداء. زيادتها توسّع الهامش المحجوز عند ثبات طول العلامة والفاصل.'],
    ['إعداد Skycut','قيم تجريبية تتيح ضبط سماكة الخط وإضافة علامتين وسطيتين. اختبر قراءة بلوك واحد في SignMaster وتجنّب تكرار العلامات.']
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
      if(!b||p.x+p.w/2<b.x||p.x+p.w/2>=b.x+b.w)continue;
      b.padX=Math.min(b.padX,p.x-b.innerX-(bleed.left||0),b.innerX+b.innerW-p.x-p.w-(bleed.right||0));
      b.padY=Math.min(b.padY,p.y-b.innerY-(bleed.top||0),b.innerY+b.innerH-p.y-p.h-(bleed.bottom||0));
      break;
    }
  }
  for(const b of next)for(const key of ['padX','padY'])
    b[key]=Number.isFinite(b[key])?Math.max(0,Math.floor(b[key]*1000)/1000):0;
  return {...result,rollBlocks:next};
}
