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
export function controls(v,c,update,width,Input,unit){
  const {jsx:el,jsxs:group}=v;
  const count=c.columns||1, gap=c.acrossGap||0;
  const space=c.widthMode==="custom"?c.widthMm:width-gap*(count-1);
  const edges=c.edges?.length===count-1?c.edges:Array.from({length:count-1},(_,i)=>(i+1)/count);
  const select=n=>update({columns:n,edges:[]});
  const button=(name,click,on=false)=>el('button',{type:'button',onClick:click,
    style:{border:'1px solid #bfd4df',borderRadius:7,padding:'5px 10px',background:on?'#086951':'white',color:on?'white':'#174566'},children:name},name);
  const dim=(label,key,min=0)=>el(Input,{label:label+' (مم)',unitSuffix:'mm',min,
    value:c[key]??0,onChange:x=>update({[key]:Math.max(min,x)})},key);
  const fmt=x=>+(x/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(4);
  const plan=grid(c,width);
  const quick=event=>{
    event.preventDefault();
    const value=event.currentTarget.elements.request.value.replace(/[٠-٩]/g,x=>'٠١٢٣٤٥٦٧٨٩'.indexOf(x));
    const num=value.match(/(?:قسم|قسّم|تقسيم|على)\s*(?:على\s*)?(\d+)|(\d+)\s*بلوك/);
    const length=value.match(/طول\s*(?:البلوك\s*)?(\d+)\s*(سم|مم)/);
    const gap=value.match(/فاصل\s*(?:عرضي\s*)?(\d+)\s*(سم|مم)/);
    const mm=m=>Number(m[1])*(m[2]==='سم'?10:1);
    const n=num?Number(num[1]||num[2]):count;
    if(!(num||length||gap)||n<1||n>20||length&&mm(length)<50||gap&&mm(gap)>500){
      event.currentTarget.elements.request.setCustomValidity('مثال: قسم على 3 بطول 48 سم وفاصل عرضي 6 مم');
      event.currentTarget.elements.request.reportValidity();return;
    }
    update({...(num?{columns:n,edges:[],widthMode:'machine'}:{}),...(length?{lengthMm:mm(length)}:{}),...(gap?{acrossGap:mm(gap)}:{})});
  };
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
    section('تقسيم العرض وسحب اللفّة',[
      count>1&&el('small',{children:'اسحب نحو اليمين لتوسيع البلوك الأيسر وتضييق الأيمن. يبقى الفراغ بينهما ثابتًا.'}),
      ...edges.map((x,i)=>line(i,x)),
      !!c.edges?.length&&button('تقسيم بالتساوي',()=>select(count)),
      check('ترك مساحة فارغة على جانبي اللفّة',c.widthMode==='custom',on=>update({widthMode:on?'custom':'machine',widthMm:width-gap*(count-1)})),
      c.widthMode==='custom'&&dim('العرض المخصّص للبلوكات دون الفواصل','widthMm',1),
      c.widthMode==='custom'&&!plan.error&&el('small',{children:'يُترك على كل جانب '+fmt((width-space-gap*(count-1))/2)+' '+unit}),
      check('سحب كل صفّ على حدة',c.independentFeeds,on=>update({independentFeeds:on})),
      el('small',{children:c.independentFeeds?'تُضاف هوامش الماكينة في بداية كل صف ونهايته.':'تُسحب اللفّة مرة واحدة، ويُطبّق الفاصل الطولي بين الصفوف.'})
    ]),
    section('علامات القص',[
      group('div',{className:'ns-mark',children:[
        el('b',{children:'المسافة بين العلامة والملصقات'}),
        group('div',{className:'ns-mark-line',dir:'ltr',children:[
          el('span',{children:'أقرب'}),el('strong',{dir:'rtl',children:clear+' مم'}),el('span',{children:'أبعد'})
        ]}),
        el('input',{type:'range',dir:'ltr',min:minClear,max:maxClear,step:.1,value:clear,
          'aria-label':'المسافة بين العلامة والملصقات',disabled:maxClear<=minClear,onChange:e=>moveMark(+e.target.value)}),
        el('small',{children:'الفراغ من طرف العلامة إلى حدود منطقة الملصقات. قد يزيد إذا لم تملأ القطع البلوك.'})
      ]}),
      el('small',{children:'بين زوايا العلامات المتقابلة'+
        (count>1?' · أفقيًا '+ +(2*offset+gap).toFixed(3)+' مم':'')+
        (!c.independentFeeds?' · طوليًا '+ +(2*offset+c.gapMm).toFixed(3)+' مم':' · حسب هوامش السحب')}),
      el('small',{children:'لتباعد العلامات بين بلوكين، عدّل الفاصل الأفقي أو الطولي أعلى اللوحة.'}),
      check('استخدام إعداد Skycut التجريبي',c.sky,on=>update(on?
        {beforeSky:previous,sky:true,paddingMm:22,markOffsetMm:10,markLengthMm:20}:
        {sky:false,mid:false,...c.beforeSky})),
      group('details',{className:'ns-mark-shape',children:[el('summary',{children:'مقاس العلامة والهامش'}),
      pair(markField('الهامش المحجوز',border,length+minClear+1,x=>{
        const o=Math.min(offset,x-length-minClear);
        update({markOffsetMm:o,paddingMm:+(x-o).toFixed(3)});
      }),markField('طول العلامة',length,1,x=>update({markLengthMm:x,paddingMm:+(x+clear).toFixed(3),markOffsetMm:offset}))),
      markField('بُعد الزاوية عن حافة البلوك',offset,1,x=>update({markOffsetMm:x,paddingMm:+(length+clear).toFixed(3)})),
      c.sky&&group('label',{children:['سماكة الخط · '+(c.stroke||1)+' مم',el('input',{type:'range',dir:'ltr',min:.5,max:2,step:.1,value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
      el('small',{children:'تغيير المقاس أو الهامش قد يغيّر عدد الملصقات في البلوك.'})]}),
      c.sky&&check('إضافة علامتين في المنتصف',c.mid,on=>update({mid:on})),
      el('small',{children:'اختبر قراءة بلوك واحد في SignMaster قبل تكرار الطباعة.'})
    ]),
    section('تعديل بعبارة قصيرة',[group('form',{onSubmit:quick,children:[
      el('label',{children:'مثال  قسم على 3 بطول 48 سم وفاصل عرضي 6 مم'}),
      el('input',{name:'request','aria-label':'أمر التوزيع',placeholder:'اكتب التعديل هنا',onInput:e=>e.target.setCustomValidity('')}),
      el('button',{type:'submit',children:'تطبيق'})]})]),
  ]});
}

export function limit(groups,c){
  if(groups.length!==1)return groups;
  const [g]=groups;
  const capacity=Math.ceil(c.widthMm*c.lengthMm/(g.widthMm*g.heightMm));
  return g.quantity<=capacity?groups:[{...g,quantity:capacity}];
}

export function BlockView({v,blocks,pieces,chosen,choose,unit,marks}){
  const {jsx:el,jsxs:group}=v;
  const i=Math.min(chosen,blocks.length-1), b=blocks[i];
  const items=pieces.filter(p=>p.x+p.w/2>=b.x&&p.x+p.w/2<b.x+b.w&&p.y+p.h/2>=b.y&&p.y+p.h/2<b.y+b.h);
  const inset=Math.min(b.innerX-b.x,b.innerY-b.y);
  const m=Math.max(1,Math.min(b.markOffsetMm,inset-1)),l=Math.max(1,Math.min(b.markLengthMm,inset-m));
  const x=b.w-m,y=b.h-m;
  const fmt=n=>+(n/({mm:1,cm:10,m:1000}[unit]||1)).toFixed(4);
  const btn=(children,step)=>el('button',{type:'button',disabled:i+step<0||i+step>=blocks.length,onClick:()=>choose(i+step),children});
  return group('section',{className:'ns-block',dir:'rtl',children:[
    group('div',{className:'ns-bar',children:[
      el('button',{type:'button',onClick:()=>choose(null),children:'عرض اللفّة كاملة'}),
      btn('السابق',-1),el('select',{'aria-label':'رقم البلوك',value:i,onChange:e=>choose(+e.target.value),
        children:blocks.map((_,j)=>el('option',{value:j,children:'بلوك '+(j+1)+' من '+blocks.length},j))}),btn('التالي',1)]}),
    el('b',{children:items.length+' قطعة · العرض '+fmt(b.w)+' '+unit+' · الطول '+fmt(b.h)+' '+unit}),
    group('svg',{viewBox:'0 0 '+b.w+' '+b.h,children:[
      el('rect',{width:b.w,height:b.h,fill:'white'}),
      el('path',{className:'ns-single-pieces',fill:'#d3eeea',stroke:'#186861',strokeWidth:.5,
        d:items.map(p=>'M'+(p.x-b.x)+' '+(p.y-b.y)+'h'+p.w+'v'+p.h+'h-'+p.w+'Z').join('')}),
      marks&&el('path',{stroke:'#111',strokeWidth:b.stroke||1,fill:'none',
        d:'M'+m+' '+(m+l)+'v-'+l+'h'+l+'M'+x+' '+(m+l)+'v-'+l+'h-'+l+
        'M'+m+' '+(y-l)+'v'+l+'h'+l+'M'+x+' '+(y-l)+'v'+l+'h-'+l+
        (b.mid?'M'+m+' '+b.h/2+'h'+l+'M'+x+' '+b.h/2+'h-'+l:'')})
    ]}),
    el('small',{children:'معاينة فقط · الاعتماد والتصدير يشملان اللفّة كاملة'})
  ]});
}
