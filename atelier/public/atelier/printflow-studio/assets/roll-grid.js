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
  return group('section',{className:'nasaq-grid',children:[
    el('b',{children:'عدد البلوكات في عرض اللفّة'}),
    el('div',{className:'ns-count',dir:'ltr',children:[1,2,3,4,5,6].map(n=>button(n,()=>select(n),count===n))}),
    el('small',{role:plan.error?'alert':'status',children:plan.error||
      (edges.length&&c.edges?.length?'العروض من اليسار · '+plan.sizes.map(fmt).join(' / '):'عرض كل بلوك '+fmt(plan.sizes[0]))+' '+unit}),
    dim('طول البلوك','lengthMm',50),
    group('div',{className:'ns-pair',children:[
      count>1&&dim('بين الأعمدة','acrossGap'),
      !c.independentFeeds&&dim('بين الصفوف','gapMm')]}),
    group('details',{children:[el('summary',{children:'تخصيص العرض وعدد البلوكات'}),
      group('label',{children:['عدد البلوكات من 1 إلى 20',el('select',{value:count,onChange:e=>select(+e.target.value),
        children:Array.from({length:20},(_,i)=>el('option',{value:i+1,children:i+1},i))})]}),
      group('label',{children:[el('input',{type:'checkbox',checked:c.widthMode==='custom',onChange:e=>update({
        widthMode:e.target.checked?'custom':'machine',widthMm:width-gap*(count-1)})}),' تخصيص العرض دون الفواصل']}),
      c.widthMode==='custom'&&dim('إجمالي عرض البلوكات','widthMm',1),
      group('label',{children:[el('input',{type:'checkbox',checked:!!c.independentFeeds,onChange:e=>update({independentFeeds:e.target.checked})}),' سحب كل صف على حدة باستخدام هوامش الماكينة']})
    ]}),
    count>1&&group('details',{children:[el('summary',{children:'تعديل عرض كل بلوك بالسحب'}),
      ...edges.map((x,i)=>group('label',{style:{display:'block'},children:[
        'الفاصل '+(i+1)+' من اليسار · '+fmt(space*x+i*gap)+' '+unit,
        el('input',{type:'range',dir:'ltr',style:{width:'100%'},step:.001,min:(edges[i-1]||0)+.005,max:(edges[i+1]||1)-.005,value:x,
          onChange:e=>update({edges:edges.map((a,j)=>i===j?+e.target.value:a)})})]},i)),
      button('توزيع متساوٍ',()=>select(count))]}),
    group('details',{children:[el('summary',{children:'علامات القص · Skycut'}),
    dim('الهامش الداخلي','paddingMm'),dim('بُعد العلامة عن الحافة','markOffsetMm'),dim('طول العلامة','markLengthMm',1),
    button(c.sky?'Skycut · العودة للإعدادات السابقة':'Skycut · ضبط علامات تجريبية',()=>update(c.sky?{sky:false,mid:false,...c.beforeSky}:{beforeSky:{paddingMm:c.paddingMm,markOffsetMm:c.markOffsetMm,markLengthMm:c.markLengthMm,stroke:c.stroke||1},sky:true,paddingMm:22,markOffsetMm:10,markLengthMm:20}),c.sky),
    c.sky&&group('label',{children:['سماكة العلامة · '+(c.stroke||1)+' مم',el('input',{type:'range',min:.5,max:2,step:.1,dir:'ltr',style:{width:'100%'},value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
    c.sky&&button('علامتان إضافيتان في المنتصف',()=>update({mid:!c.mid}),c.mid),
    c.sky&&el('small',{children:'جرّب القراءة في SignMaster قبل الإنتاج. لا تضف علامات مرتين.'})]}),
    group('details',{children:[el('summary',{children:'أمر سريع للتوزيع'}),group('form',{onSubmit:quick,children:[
      el('input',{name:'request',placeholder:'قسم على 3 بطول 48 سم وفاصل عرضي 6 مم',onInput:e=>e.target.setCustomValidity(''),style:{width:'100%',padding:8}}),
      el('button',{type:'submit',children:'تطبيق على الرسم'})]})]}),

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
