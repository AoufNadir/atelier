class CompanyFunds extends HTMLElement {
  static observedAttributes=['summary'];
  connectedCallback(){this.draw()}
  attributeChangedCallback(){if(this.isConnected)this.draw()}
  draw(){
    const d=JSON.parse(this.getAttribute('summary')||'null');
    if(!d)return;
    const fmt=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:2})+' دج';
    const root=this.shadowRoot||this.attachShadow({mode:'open'});
    const split=!d.other&&d.cash>0&&d.funded>=0&&d.receipts>=0;
    const pct=split?100*d.funded/d.cash:0;
    const icons=["M4 17V5h16v12M2 9h20v7H2zM6 13h12v8H6z","M3 21V5h18v16M3 15h18M3 9h18M8 9v3l2 2 2-2V9","M3 20h18v-3H3zM4 17V6l16 5-1 3L4 9M9 7l4-5h8","M4 21h16M7 21V7h9v6M12 13h8M7 7l12-5M14 18h4","M2 4h20v13H2zM12 17v4M7 21h10"];
    icons.push(icons[4], 'M7 2h10v20H7zM10 19h4');
    const purchased=d.machines||[], estimated=d.estimated_devices||[];
    const data=purchased.concat(estimated);
    const total=items=>fmt(items.reduce((a,x)=>a+x[2],0));
    const assetsOnly=this.hasAttribute('assets-only');
    root.innerHTML=`<style>
    :host{display:block;line-height:1.65;color:#123451;font-size:14px}*{box-sizing:border-box}article{background:white;border:1px solid #d8e4ee;border-radius:13px;padding:16px}h2,p{margin:0}h2{font-size:17px}small{display:block;color:#526d84;font-size:13px}.spread{display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap}.split{display:flex;gap:6px;margin:12px 0}.split div{flex:1;padding:10px;background:#e4f1ff;border-radius:8px}.split div+div{background:#def5ec}.split b{display:block;font-size:22px}.warn{background:#fff3d8;color:#854606;padding:3px 8px;border-radius:6px}summary{cursor:pointer;padding-top:10px;color:#0872a0}
    .dash{display:grid;grid-template-columns:1.35fr 1fr;gap:16px}.dash article{margin:0}.hero{background:#093953;color:white;padding:22px 25px}.hero small{color:#d1e6ee}.hero strong{display:block;font-size:34px;line-height:1.4}.moneybar{display:flex;overflow:hidden;border-radius:5px;height:13px;margin:19px 0 13px;background:#58dfbd}.moneybar i{background:#75bfff;width:20.44%;border-left:3px solid #093953}.portions{display:grid;grid-template-columns:1fr 1fr;gap:12px}.portions button{border:0;padding:0;color:white;background:transparent;text-align:right}.portions button:hover{text-decoration:underline}.portions b{display:block;font-size:20px}.dot{display:inline-block;border-radius:3px;width:10px;height:10px;margin-left:6px}.hero details{border-top:1px solid #356077}.hero summary{color:#bcdfef;padding-bottom:0}.full{grid-column:1/-1}.big{font-size:20px;color:#046b60}.ledger{display:grid;grid-template-columns:1fr 1fr;gap:20px}.tagline{color:#496782;font-size:13px}.work{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-top:14px}.work details{margin:0;border:1px solid #dfebf3;border-radius:10px;padding:12px;background:#f8fbfe}.work summary{list-style:none;color:#123451;padding:0}.work b{display:block;font-size:16px}.work svg{color:#0b7096}.work summary:after{content:"التفاصيل ＋";color:#056b99;font-size:12px}.work details[open] summary:after{content:"إخفاء −"}.work summary span{display:block;min-height:28px}.work details[open]{background:#eff8ff}.work small{border-top:1px solid #d1e3ef;padding-top:7px}.credit{color:#00755c}.debit{color:#a73d38}nav{gap:8px}.muted{font-size:13px;color:#536e85}.search{width:240px;margin:0}.filters{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}strong,b{font-variant-numeric:tabular-nums}.filters button{flex:auto}.brief{margin-top:12px} @media(max-width:970px){.dash,.ledger{grid-template-columns:1fr}.work{grid-template-columns:1fr 1fr}.hero{padding:16px}.work details{padding:9px}.work summary span{min-height:0}.portions b{font-size:17px}.work b{font-size:14px}.search{width:100%}.hero strong{font-size:29px}}@media print{nav,button.link{display:none}.dash{display:block}.dash article{margin-bottom:12px}.work{grid-template-columns:repeat(5,1fr)}}

    .portions button{font:inherit;cursor:pointer}.hero details{margin-top:10px}.work summary{font-weight:700}.work small{color:#123451}.hero button{color:white}
    .work{grid-template-columns:repeat(auto-fit,minmax(min(100%,235px),1fr));align-items:start;gap:12px}
    .work details{padding:14px;background:#f7fafc;border-color:#dbe7f0}
    .work summary{display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center}
    .work summary span,.work small{grid-column:1/-1;min-height:0}
    .work summary:after{content:"تفاصيل ＋";text-align:left}
    .work em{font:inherit;font-size:12px;background:#e0f4ee;color:#086651;padding:2px 8px;border-radius:6px}
    .work .estimate em{background:#fff0d3;color:#874b00}
    .work b{font-size:17px}.work small{margin-top:10px}
    .calc{padding:7px 0;border-bottom:1px solid #ffffff26;font-size:13px}
    .hero summary{padding:8px 0}.hero button{min-height:var(--ns-field-size)}
    .totals{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:14px;padding-top:12px;border-top:1px solid #dfebf3}
    @media(max-width:560px){.work{grid-template-columns:1fr}.portions button{min-width:0}.portions b{font-size:15px}}
    :host([flat]){font-size:13.5px}:host([flat]) article{border-color:#D3DEE8;border-radius:10px;padding:14px 16px}:host([flat]) h2{font-size:14px}:host([flat]) .dash{gap:12px}
    :host([flat]) .hero,:host([flat]) .hero button{background:#fff;color:#123451}:host([flat]) .hero summary{color:#0872a0}:host([flat]) .hero small{color:#4B6272}:host([flat]) .hero strong{font-size:22px}:host([flat]) .calc{border-color:#E6EBF0}
    :host([flat]) .portions b,:host([flat]) .split b{font-size:17px}:host([flat]) .moneybar i{border-color:#fff}
    </style><section class=dash>${assetsOnly?'':`
    <article class=hero><div class=spread><h2>صندوق الشركة</h2><small>الرصيد الدفتري الحالي</small></div><strong>${fmt(d.cash)}</strong>
    ${split?'<div class=moneybar><i style="width:'+pct+'%"></i></div>':''}
    <div class=portions><button>متبقّي التمويل<b>${fmt(d.funded)}</b>${split?pct.toFixed(2)+'%':''}</button><button>مقبوضات النشاط<b>${fmt(d.receipts)}</b>${split?(100-pct).toFixed(2)+'%':''}</button></div>
    ${d.other?'صافي الحركات الأخرى '+fmt(d.other):''}
    <details><summary>كيف حُسب الرصيد؟</summary><div class="spread calc" style="direction:rtl"><span>الرصيد المرحّل</span><b>${fmt(d.start)}</b></div>
    ${[['مشتريات التأسيس المطابقة',-d.matched],['تمويل إضافي',d.deposits],['مقبوضات النشاط والتسبيقات',d.receipts],['صافي الحركات الأخرى',d.other],['رصيد الصندوق',d.cash]].map(([title,value])=>'<div class="spread calc"><span>'+title+'</span><b><bdi dir=ltr>'+fmt(value)+'</bdi></b></div>').join('')}</details></article>
    <article><div class=spread><h2>الربح القابل للتوزيع</h2><span class=warn>بانتظار الإقفال</span></div><div class=split><div>الشريك المالي<b>50%</b></div><div>الشريك بالعمل<b>50%</b></div></div>تُحدّد الحصص بعد اعتماد الإيرادات والتكاليف والالتزامات. لا توزّع المقبوضات تلقائيًا.<details><summary>تفاصيل التمويل</summary>التمويل الإضافي ${fmt(d.deposits)} · انتظار التصنيف ${fmt(d.pending)}</details></article>
    `}
    ${d.reference?`<article class=full><div class=spread><h2>المعدات والأجهزة <small>${data.length} أجهزة · تشمل أجهزة شخصية بقيمة تقديرية</small></h2><b class=big>${total(data)}</b></div><div class=work></div><div class=totals><span>مشتريات التأسيس <b>${total(purchased)}</b></span><span>أجهزة شخصية <b>${total(estimated)}</b> · تقدير خارج القيود</span></div></article>`:''}</section>`;
    if(d.reference)root.querySelector('.work').innerHTML=data.map(([n,t,v],i)=>'<details class="'+(i>=purchased.length?'estimate':'')+'"><summary><svg width=28 height=28 viewBox="0 0 24 24" fill=none stroke=currentColor stroke-width="1.6" stroke-linejoin="round"><path d="'+icons[i]+'"/></svg><em>'+(i>=purchased.length?'تقديري':'شراء')+'</em><span><bdi>'+n+'</bdi></span><b>'+fmt(v)+'</b></summary><small>'+t+'</small></details>').join('');
    root.querySelectorAll('button').forEach(b=>b.onclick=()=>{const x=root.querySelector('details');x.open=!x.open});
  }
}
customElements.define('company-funds',CompanyFunds);
