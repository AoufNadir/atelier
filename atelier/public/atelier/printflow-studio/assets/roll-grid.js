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
export function controls(v,c,update,width){
  const {jsx:el,jsxs:group}=v;
  const count=c.columns||1, gap=c.acrossGap||0;
  const space=width-gap*(count-1);
  const edges=c.edges?.length===count-1?c.edges:Array.from({length:count-1},(_,i)=>(i+1)/count);
  const select=n=>update({columns:n,edges:[],widthMode:'machine'});
  const button=(name,click,on=false)=>el('button',{type:'button',onClick:click,
    style:{border:'1px solid #bfd4df',borderRadius:7,padding:'5px 10px',background:on?'#086951':'white',color:on?'white':'#174566'},children:name},name);
  const field=(name,val,key,min,max)=>group('label',{style:{display:'grid',gap:4},children:[name,
    el('input',{type:'number',min,max,defaultValue:val,dir:'ltr',style:{width:'100%',padding:7,border:'1px solid #bad2e1',borderRadius:6},
    onKeyDown:e=>{if(e.key==='Enter')e.target.blur()},onBlur:e=>{
      const n=Number(e.target.value);
      if(!e.target.value||!Number.isInteger(n)||n<min||n>max){e.target.value=val;return}
      if(n!==val)key==='columns'?select(n):update({[key]:n});
    }},key+val)]});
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
  return group('section',{className:'nasaq-grid',style:{display:'grid',gap:10,paddingBottom:10},children:[
    el('b',{children:'عدد البلوكات عبر عرض اللفّة'}),
    el('div',{style:{display:'flex',gap:6},dir:'ltr',children:[1,2,3,4,5,6].map(n=>button(n,()=>select(n),count===n))}),
    group('div',{style:{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8},children:[
      field('العدد حتى 20',count,'columns',1,20),field('الفاصل العرضي (مم)',gap,'acrossGap',0,500)]}),
    el('small',{role:'status',children:plan.error||'عرض البلوك من اليسار بالملم · '+plan.sizes.map(x=>Number(x.toFixed(2))).join(' / ')}),
    group('details',{children:[el('summary',{children:'أمر سريع للتوزيع'}),group('form',{onSubmit:quick,children:[
      el('input',{name:'request',placeholder:'قسم على 3 بطول 48 سم وفاصل عرضي 6 مم',onInput:e=>e.target.setCustomValidity(''),style:{width:'100%',padding:8}}),
      el('button',{type:'submit',children:'تطبيق على الرسم'})]})]}),
    count>1&&group('details',{children:[el('summary',{children:'تعديل عرض كل بلوك بالسحب'}),
      ...edges.map((x,i)=>group('label',{style:{display:'block'},children:[
        'الفاصل '+(i+1)+' من اليسار · '+(space*x+i*gap).toFixed(1)+' مم',
        el('input',{type:'range',dir:'ltr',style:{width:'100%'},step:.001,min:(edges[i-1]||0)+.005,max:(edges[i+1]||1)-.005,value:x,
          onChange:e=>update({edges:edges.map((a,j)=>i===j?+e.target.value:a)})})]},i)),
      button('توزيع متساوٍ',()=>select(count))]}),
    button(c.sky?'Skycut · العودة للإعدادات السابقة':'Skycut · ضبط علامات تجريبية',()=>update(c.sky?{sky:false,mid:false,...c.beforeSky}:{beforeSky:{paddingMm:c.paddingMm,markOffsetMm:c.markOffsetMm,markLengthMm:c.markLengthMm,stroke:c.stroke||1},sky:true,paddingMm:22,markOffsetMm:10,markLengthMm:20}),c.sky),
    c.sky&&group('label',{children:['سماكة العلامة · '+(c.stroke||1)+' مم',el('input',{type:'range',min:.5,max:2,step:.1,dir:'ltr',style:{width:'100%'},value:c.stroke||1,onChange:e=>update({stroke:+e.target.value})})]}),
    c.sky&&button('علامتان إضافيتان في المنتصف',()=>update({mid:!c.mid}),c.mid),
    c.sky&&el('small',{children:'جرّب القراءة في SignMaster قبل الإنتاج. لا تضف علامات مرتين.'})
  ]});
}

export function limit(groups,c){
  if(groups.length!==1)return groups;
  const [g]=groups;
  const capacity=Math.ceil(c.widthMm*c.lengthMm/(g.widthMm*g.heightMm));
  return g.quantity<=capacity?groups:[{...g,quantity:capacity}];
}
