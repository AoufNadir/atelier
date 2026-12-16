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
function corner(v,inset,offset,length,left=inset,top=inset){
  const {jsx:e,jsxs:g}=v;
  const scale=59/Math.max(12,inset);
  const m=offset*scale,l=length*scale,b=inset*scale;
  const dx=left*scale,dy=top*scale;
  return g('svg',{'aria-label':'تكبير الزاوية العلوية اليسرى',viewBox:'-1 -1 165 106',className:'ns-corner',children:[
    e('rect',{width:165,height:106,fill:'#fff5e4',stroke:'#94afc0'}),
    e('rect',{x:b,y:b,width:165,height:106,fill:'white'}),e('path',{d:'M165 '+b+'H'+b+'V106',stroke:'#178776',strokeDasharray:'3 2',fill:'none'}),
    e('rect',{x:dx,y:dy,width:165,height:106,fill:'#c7ece6',stroke:'#147565'}),
    e('path',{d:'M'+m+' '+(m+l)+'v-'+l+'h'+l,stroke:'#101f34',strokeWidth:2,fill:'none'}),
    e('path',{d:'M'+(m+l)+' '+m+'H'+b+'M'+b+' '+(m-3)+'v6M'+(m+l)+' '+(m-3)+'v6',stroke:'#cf590b',strokeWidth:1.6,fill:'none'}),
    e('path',{d:'M'+b+' '+m+'V'+b,stroke:'#cf590b',strokeDasharray:'2 2',fill:'none'}),
    e('text',{x:b+5,y:Math.max(11,m+4),fill:'#a63900',fontSize:11,direction:'ltr',children:+(inset-offset-length).toFixed(2)+' mm'})
  ]});
}
export function controls(v,c,update,width,Input,unit,margins,blocks,P){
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
  const fmt=x=>+(x/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(4);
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
  const previous={paddingMm:c.paddingMm,markOffsetMm:c.markOffsetMm,markLengthMm:c.markLengthMm,stroke:c.stroke||1};
  // Move the corner along both axes within the existing reserved border.
  // Keep padding + offset constant so the packing area stays unchanged.
  const inset=+(c.paddingMm+c.markOffsetMm).toFixed(4);
  const minClear=c.sky?2:0;
  const length=Math.min(c.markLengthMm,Math.max(1,inset-1));
  const offset=Math.max(1,Math.min(c.markOffsetMm,inset-length));
  const clear=Math.max(0,+(inset-length-offset).toFixed(3));
  const maxClear=Math.max(minClear,+(inset-length-1).toFixed(3));
  const moveMark=value=>{
    const padding=+(length+value).toFixed(3);
    update({paddingMm:padding,markOffsetMm:+(inset-padding).toFixed(3)});
  };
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
    plan.error?el('small',{role:'alert',children:plan.error}):group('div',{className:'ns-diagram',role:'status',children:[
      el('div',{className:'ns-lanes',dir:'ltr',children:plan.sizes.map((w,i)=>el('span',{style:{flexGrow:w},
        children:count<6?widths[i]:''},i))}),
      el('small',{children:widths.every(x=>x===widths[0])?'عرض كل بلوك '+widths[0]+' '+unit:'العروض من اليسار ('+unit+') '+widths.join(' / ')})
    ]}),
    (count>1||!c.independentFeeds)&&pair(count>1&&dim('فاصل أفقي ↔','acrossGap'),
       !c.independentFeeds&&dim('فاصل طولي ↕','gapMm')),
    el('small',{children:c.independentFeeds?'يبدأ كل صف بسحب جديد. تُستخدم هوامش الماكينة.':'الفواصل بين البلوكات فقط. اضبط تباعد الملصقات في «التصاميم».'}),
    count>1&&el('small',{className:'ns-reserve',children:'بين منطقتي الملصقات '+ +(gap+2*inset).toFixed(2)+' مم على الأقل = فاصل '+gap+' + هامشان، كل منهما '+inset+' مم. افتح بلوكًا لتجربة توفير الخامة.'}),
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
    section('علامات القص',[
      group('div',{className:'ns-mark',children:[
        el('b',{children:'المسافة بين العلامة والملصقات'}),
        group('div',{className:'ns-mark-line',dir:'ltr',children:[
          el('span',{children:'أقرب'}),el('strong',{dir:'rtl',children:clear+' مم'}),el('span',{children:'أبعد'})
        ]}),
        el('input',{type:'range',dir:'ltr',min:minClear,max:maxClear,step:.1,value:clear,
          'aria-label':'المسافة بين العلامة والملصقات',disabled:maxClear<=minClear,onChange:e=>moveMark(+e.target.value)}),
        corner(v,inset,offset,length),el('small',{children:'تكبير الزاوية · الخط البرتقالي يقيس الفاصل حتى حدود الطباعة. لتغيير عدد القطع عدّل هامش كل جانب.'})
      ]}),
      el('small',{children:'بين زوايا العلامات المتقابلة'+
        (count>1?' · أفقيًا '+ +(2*offset+gap).toFixed(3)+' مم':'')+
        (!c.independentFeeds?' · طوليًا '+ +(2*offset+c.gapMm).toFixed(3)+' مم':' · حسب هوامش السحب')}),
      el('small',{children:'لتباعد العلامات بين بلوكين، عدّل الفاصل الأفقي أو الطولي أعلى اللوحة.'}),
      check('استخدام إعداد Skycut التجريبي',c.sky,on=>update(on?
        {beforeSky:previous,sky:true,paddingMm:22,markOffsetMm:10,markLengthMm:20}:
        {sky:false,mid:false,...c.beforeSky})),
      group('details',{className:'ns-mark-shape',children:[el('summary',{children:'مساحة الطباعة ومقاس العلامة'}),
      pair(markField('هامش كل جانب',border,length+minClear+1,x=>{
        const o=Math.min(offset,x-length-minClear);
        update({markOffsetMm:o,paddingMm:+(x-o).toFixed(3)});
      }),markField('طول العلامة',length,1,x=>update({markLengthMm:x,paddingMm:+(x+clear).toFixed(3),markOffsetMm:offset}))),
      markField('بُعد الزاوية عن حافة البلوك',offset,1,x=>update({markOffsetMm:x,paddingMm:+(length+clear).toFixed(3)})),
      c.sky&&group('label',{children:['سماكة الخط · '+(c.stroke||1)+' مم',el('input',{type:'range',dir:'ltr',min:.5,max:2,step:.1,value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
      el('small',{children:'قلّل هامش كل جانب لتوسيع مساحة الطباعة. يزيد العدد فقط إذا اتّسع صف أو عمود آخر.'})]}),
      c.sky&&check('إضافة علامتين في المنتصف',c.mid,on=>update({mid:on})),
      el('small',{children:'اختبر قراءة بلوك واحد في SignMaster قبل تكرار الطباعة.'})
    ]),
    section('تعديل بعبارة قصيرة',[el(QuickEdit,{v,P,c,width,side,update})]),
  ]});
}

export function limit(groups,c){
  if(groups.length!==1)return groups;
  const [g]=groups;
  const capacity=Math.ceil(c.widthMm*c.lengthMm/(g.widthMm*g.heightMm));
  return g.quantity<=capacity?groups:[{...g,quantity:capacity}];
}

export function BlockView({v,P,blocks,pieces,chosen,choose,unit,marks,state,machine,patch,edited}){
  const cfg=state.rollBlocks;
  const [proposal,setProposal]=P.useState(null);
  const [draft,setDraft]=P.useState(null);
  const [busy,setBusy]=P.useState(false);
  const worker=P.useRef(null);
  P.useEffect(()=>{setDraft(null);setProposal(null);setBusy(false);return ()=>worker.current?.terminate()},[blocks]);
  const trial=()=>{
    setBusy(true);setProposal(null);
    const w=worker.current=new Worker(new URL('./montage.worker-CDPqAYZS.js?space=1',import.meta.url),{type:'module'});
    const finish=result=>{w.terminate();setProposal(result);setBusy(false)};
    w.onerror=()=>finish({message:"تعذرت المقارنة. بقي المخطط كما هو."});
    w.onmessage=event=>finish(event.data);
    w.postMessage({space:true,state,machines:[machine]});
  };
  const apply=config=>{
    if(edited&&!window.confirm('إعادة التوزيع تستبدل التحريك اليدوي. هل تريد المتابعة؟'))return;
    setProposal(null);setDraft(null);patch({rollBlocks:config});
  };
  const {jsx:el,jsxs:group}=v;
  const i=Math.min(chosen,blocks.length-1), b=blocks[i];
  const items=pieces.filter(p=>p.x+p.w/2>=b.x&&p.x+p.w/2<b.x+b.w&&p.y+p.h/2>=b.y&&p.y+p.h/2<b.y+b.h);
  const inset=Math.min(b.innerX-b.x,b.innerY-b.y);
  const base=Math.max(1,Math.min(b.markOffsetMm,inset-1)),l=Math.max(1,Math.min(b.markLengthMm,inset-base));
  const m=draft??base;
  const clearance=+(inset-l-m).toFixed(2);
  const max=+Math.max(1,inset-l-(cfg.sky?2:0)).toFixed(3);
  const edges=[b.w,b.w,b.h,b.h];
  for(const p of items){
    const dx=p.x-b.x,dy=p.y-b.y;
    edges[0]=Math.min(edges[0],dx);edges[1]=Math.min(edges[1],b.w-dx-p.w);
    edges[2]=Math.min(edges[2],dy);edges[3]=Math.min(edges[3],b.h-dy-p.h);
  }
  const extra=edges.map(n=>Math.max(0,+(n-inset).toFixed(2)));
  const x=b.w-m,y=b.h-m;
  const fmt=n=>+(n/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(unit==='mm'?2:4);
  const btn=(children,step)=>el('button',{type:'button',disabled:i+step<0||i+step>=blocks.length,onClick:()=>choose(i+step),children});
  return group('section',{className:'ns-block',dir:'rtl',children:[
    group('div',{className:'ns-bar',children:[
      el('button',{type:'button',onClick:()=>choose(null),children:'عرض اللفّة كاملة'}),
      btn('السابق',-1),el('select',{'aria-label':'رقم البلوك',value:i,onChange:e=>choose(+e.target.value),
        children:blocks.map((_,j)=>el('option',{value:j,children:'بلوك '+(j+1)+' من '+blocks.length},j))}),btn('التالي',1)]}),
    group('div',{className:'ns-sheet-info',children:[
      el('b',{children:items.length+' ملصقًا'}),
      el('bdi',{dir:'ltr',children:fmt(b.w)+' × '+fmt(b.h)+' '+unit}),
      el('span',{className:'ns-key',children:'هامش القص'}),
      el('span',{className:'ns-key ns-free',children:'فراغ'})]}),
    group('svg',{viewBox:'0 0 '+b.w+' '+b.h,children:[
      el('rect',{width:b.w,height:b.h,fill:'#fff5e4'}),
      el('rect',{x:inset,y:inset,width:b.w-2*inset,height:b.h-2*inset,fill:'white',stroke:'#d08932',strokeDasharray:'2 2',strokeWidth:.4}),
      el('path',{className:'ns-single-pieces',fill:'#d3eeea',stroke:'#186861',strokeWidth:.5,
        d:items.map(p=>'M'+(p.x-b.x)+' '+(p.y-b.y)+'h'+p.w+'v'+p.h+'h-'+p.w+'Z').join('')}),
      marks&&el('path',{stroke:'#111',strokeWidth:b.stroke||1,fill:'none',
        d:'M'+m+' '+(m+l)+'v-'+l+'h'+l+'M'+x+' '+(m+l)+'v-'+l+'h-'+l+
        'M'+m+' '+(y-l)+'v'+l+'h'+l+'M'+x+' '+(y-l)+'v'+l+'h-'+l+
        (b.mid?'M'+m+' '+b.h/2+'h'+l+'M'+x+' '+b.h/2+'h-'+l:'')})
    ]}),
    group('div',{className:'ns-inblock',children:[
      group('div',{className:'ns-space',children:[
        group('div',{className:'ns-label',children:[el('b',{children:'علامات القص'}),marks&&el('strong',{children:clearance+' مم'})]}),
        marks?group('label',{dir:'ltr',children:[
          el('span',{children:'أقرب'}),el('input',{type:'range',dir:'ltr',min:0,max:+(max-1).toFixed(3),step:.1,value:+(max-m).toFixed(3),
            disabled:busy||max<=1,'aria-label':'تقريب أو إبعاد العلامات',onChange:e=>{setDraft(+(max-e.target.value).toFixed(3));setProposal(null)}}),el('span',{children:'أبعد'})
        ]}):el('small',{children:'فعّل إظهار علامات القص من شريط الرسم.'}),
        marks&&group('div',{className:'ns-lens',children:[corner(v,inset,m,l,edges[0],edges[2]),el('small',{children:'المسافة من طرف العلامة إلى بداية مساحة الطباعة. تتحرّك العلامات فقط.'})]}),
        draft!==null&&group('div',{children:[
          el('button',{type:'button',onClick:()=>apply({...cfg,markOffsetMm:m,paddingMm:+(inset-m).toFixed(3)}),children:'تطبيق على كل البلوكات'}),
          el('button',{type:'button',onClick:()=>setDraft(null),children:'إلغاء'})]})
      ]}),
      group('div',{className:'ns-space',children:[
        el('b',{children:'هامش القص لكل جانب'}),
        group('div',{className:'ns-adjust',children:[
          el('button',{type:'button',disabled:busy||draft!==null||base<2,onClick:()=>apply({...cfg,markOffsetMm:base-1}),'aria-label':'تقليل ١ مم',children:'−'}),
          el('bdi',{children:+inset.toFixed(2)+' مم'}),
          el('button',{type:'button',disabled:busy||draft!==null||2*(inset+1)>=Math.min(b.w,b.h),onClick:()=>apply({...cfg,markOffsetMm:base+1}),'aria-label':'زيادة ١ مم',children:'+'})
        ]}),
        !proposal&&el('small',{children:'تغيير الهامش يعيد توزيع اللفّة كاملة. اختبر القراءة قبل الطباعة.'}),
        !proposal&&group('details',{children:[el('summary',{children:'أين بقي فراغ؟'}),el('small',{children:'يمين '+extra[1]+' · يسار '+extra[0]+' · أعلى '+extra[2]+' · أسفل '+extra[3]+' مم'})]}),
        !proposal&&el('button',{type:'button',disabled:busy||draft!==null,onClick:trial,children:busy?'جارٍ حساب البدائل…':'جرّب استغلال الفراغ'}),
        proposal&&group('div',{className:'ns-saving',role:'status',children:[
          proposal.config&&el('strong',{children:'توفير '+proposal.saved+' مم من اللفّة'}),
          el('small',{children:proposal.message})]}),
        proposal?.config&&group('div',{children:[el('button',{type:'button',onClick:()=>apply(proposal.config),children:'تطبيق على اللفّة'}),el('button',{type:'button',onClick:()=>setProposal(null),children:'إلغاء'})]})
      ]})
    ]})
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
  let parsed,error;
  if(text.trim())try{parsed=parseRoll(text,c,width,side)}catch(ex){error=ex.message}
  return g('form',{onSubmit:event=>{event.preventDefault();if(parsed){update(parsed.changes);set('')}},children:[
    e('label',{children:'اكتب تغييرًا أو عدة تغييرات للّفة'}),
    e('textarea',{rows:2,name:'request','aria-label':'أمر التوزيع',placeholder:'قسم على 3 بطول 48 سم وفاصل عرضي 6 مم',value:text,onChange:event=>set(event.target.value)}),
    e('small',{children:'يمكنك أيضًا كتابة فاصل طولي 5 مم، فراغ جانبي 1 سم، هامش القص 20 مم أو كل صف منفصل.'}),
    text.trim()&&e('output',{className:'ns-reserve','aria-live':'polite',children:error||parsed.summary}),
    e('button',{type:'submit',disabled:!parsed,children:'تطبيق على الرسم'})]});
}
