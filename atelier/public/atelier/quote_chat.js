const {BlockExport,marks,frameError}=await import(`./skycut.js${new URL(import.meta.url).search}`);
export function makeQuoteChat(api, draft, back, canOrder, openMontage) {
  return {
    components:{BlockExport},
    props:{workshop:Boolean,embedded:Boolean,desk:String,pricing:Object},
    emits:["open","apply","close","use-calc"],
    data:()=>({machine:{mode:"auto",limit:0,printer:""},turns:[],applied:null,localBid:"",input:"",busy:false,configured:false,online:false,model:"",error:"",canOrder}),
    computed:{
      evaluation(){
        if(!this.pricing||!this.localBid)return "";
        const profit=this.localBid-this.pricing.cost;
        const hit=Object.values(this.pricing.tiers).filter(t=>this.localBid>=t.total).map(t=>t.target+"٪");
        return "عرض "+this.money(this.localBid)+" · الربح "+this.money(profit)+" ("+(profit/this.localBid*100).toFixed(2)+"٪). "+
          (profit<0?"أقل من التكلفة.":hit.length?"يغطي هامش "+hit.join(" و "):"دون الهامش المستهدف.");
      },
      latestQuote(){return this.turns.filter(t=>!t.reply?.sections && !t.reply?.retry).at(-1)?.reply;},
      tokens(){return this.turns.reduce((sum,t)=>sum+(t.reply?.usage?.total_tokens||0),0);},
    },
    watch:{pricing(){this.localBid="";}},
    async mounted(){
      try {Object.assign(this,await api("ai_status"));}
      catch {this.error="تعذّر التحقق من إعدادات الذكاء الاصطناعي.";}
      this.$refs.box?.focus();
    },
    methods:{
      marks,draft,back,
      transfer(r){
        if(!this.embedded)return draft(r);
        if(this.applied===r)return;
        this.$emit("apply",r);this.applied=r;
      },
      reset(){this.localBid="";this.machine={mode:"auto",limit:0,printer:""};this.turns=[];this.input="";this.error="";this.$refs.box.focus();},
      scroll(){this.$nextTick(()=>{const log=this.$refs.log;if(log)log.scrollTop=log.scrollHeight;});},
      paperLayout(row,anchor){
        openMontage({kind:"sheet",label:row.title,back:"العودة إلى الدردشة",target:"sheet-preview",input:{qty:row.qty,kind:"digital",width_mm:row.sheet_mm?.[0],height_mm:row.sheet_mm?.[1]}},anchor);
      },
      openLayout(reply,index,anchor){
        const row=reply.items?.[index]||reply;
        const option=row.options.find(o=>o.token===row.chosen)||row.options[0];
        if(!option?.piece)return;
        const [width_mm,height_mm]=option.piece;
        const cut=row.cutRequested??(row.title?.includes("مع القص")||option.parts?.cutting>0);
        openMontage({pricing:{cut,company:row.customer==="شركة",speed:option.parts?.speed||14,extra:option.extra||0},target:"chat-studio",kind:"roll",label:"ملصقات · راجع توزيع القص قبل الاعتماد",back:"العودة للدردشة",
          input:row.studioPlan?.input||{width_mm,height_mm,qty:row.qty,item_code:row.chosen?option.code:"",
            gap_mm:option.plan?.gap??3,execution:{mode:"inside",tech:"roll",press:"roll"}},
          accept:({plan,pricing:p})=>{
            if(!p)throw new Error("لم يصل تحديث السعر. أعد تحميل الصفحة.");
            const previous=row.total;
            const updated={...option,code:plan.input.item_code,name:plan.item_name,piece:[plan.width_mm,plan.height_mm],
              area:plan.consumed_m2,length:plan.length_mm/1000,...p};
            Object.assign(row,{studioPlan:plan,cutRequested:cut,chosen:option.token,options:[updated],
              title:"ملصقات · "+plan.item_name+(cut?" مع القص":"")+" · "+updated.piece.join(" × ")+" مم",
              qty:plan.qty,total:p.sale,unit:p.unit,margin:p.margin,costBasis:p.cost,estimated:true,complete:true,previous});
            if(this.desk==="calc")this.$emit("use-calc",{refreshEstimate:row});
            const rows=reply.items||[row];
            if(rows.every(v=>v.costBasis>0&&v.total>0&&v.complete!==false)){
              const sum=key=>rows.reduce((s,v)=>s+Math.round(v[key]*100),0)/100;
              const cost=sum("costBasis"),total=sum("total");
              Object.assign(reply,{total,blocked:false,offerCheck:null,prompt:null,estimated:true,
                economics:{cost,profit:total-cost,margin:+((1-cost/total)*100).toFixed(2)},
                answer:"حدّثت التكلفة وسعر البيع حسب المونتاج المعتمد. راجع أي خصم سابق قبل التأكيد."});
              this.applied=null;
            }else{reply.blocked=true;reply.total=null;reply.answer="حدّثت الملصقات. أكمل باقي البنود قبل تسعير الطلب.";}
            this.scroll();
          }
        },anchor);
      },
      num(n){return Number(n).toLocaleString("en-US",{maximumFractionDigits:3});},
      async send(command,label){

        const text=label||this.input.trim();
        if(!text || this.busy)return;
        if(this.pricing&&!this.turns.length){
          const offer=text.match(/^(?:الزبون عرض|عرض الزبون|عرض العميل|عرض|نبيعها|budget|offre)\s*([0-9 ]+(?:[.,]\d+)?)\s*(?:دج|da)?[؟?]?$/i);
          if(offer){
            const n=Number(offer[1].replaceAll(" ","").replace(",","."));
            if(n>0){this.localBid=n;this.input="";return;}
          }
        }
        const last=this.latestQuote;
        if(last?.economics && (last.items||[last]).some(r=>r.studioPlan)){
          const offer=text.match(/^(?:الزبون عرض|عرض الزبون|عرض العميل|عرض|نبيعها|budget|offre)\s*([0-9 ]+(?:[.,]\d+)?)\s*(?:دج|da)?[؟?]?$/i);
          if(offer){
            const bid=Number(offer[1].replaceAll(" ","").replace(",","."));
            if(bid>0){
              const profit=bid-last.economics.cost;
              last.offerCheck={bid,profit,margin:+(profit*100/bid).toFixed(2)};
              this.input="";this.scroll();return;
            }
          }
          if(/^(?:شحال|كم|بكم|قداه)\s+(?:للحبة|الحبة|القطعة|للقطعة|نبيع الحبة|نبيع القطعة)[؟?]?$/.test(text)){
            last.answer=(last.items||[last]).map(v=>v.title+" · بيع القطعة "+this.money(v.total/v.qty)).join(" / ");
            this.input="";this.scroll();return;
          }
          if(/^(?:قداه نربح|كم تكلفة الطلب|شحال التكلفة|كيفاش حسبتها|كيف حسبت|شحال نربح|كم الربح|أقل سعر)[؟?]?$/.test(text)){
            last.answer="تكلفة المونتاج "+this.money(last.economics.cost)+" · البيع المقترح "+this.money(last.total)+" · الربح المتوقع "+this.money(last.economics.profit);
            this.input="";this.scroll();return;
          }
          if(!window.confirm("سيبدأ حساب جديد من وصف الطلب الأصلي دون تعديلات المونتاج اليدوية. متابعة؟"))return;
        }
        this.localBid="";
        this.busy=true;this.error="";this.input="";
        this.turns.push({text,command:label?command:null});this.scroll();
        try{
          const r=await api("quote_chat",{costing:Number(!!this.desk),context:this.turns.at(-2)?.reply?.context||"",machine:this.machine,messages:this.turns.filter(t=>!t.reply?.retry&&!t.reply?.sections&&!t.review).map(t=>t.reply?.normalized||t.command||t.text),online:Number(this.online)},true);
          const previous=this.turns.slice(0,-1).filter(t=>!t.reply?.sections&&!t.reply?.retry).at(-1)?.reply;
          if(previous && !r.sections){
            const old=previous.items||[previous];
            (r.items||[r]).forEach((row,i)=>{
              const prior=old[i];
              if(prior?.approvedMachine && row.chosen && row.chosen===prior.chosen && row.title===prior.title && row.qty===prior.qty &&
                JSON.stringify(row.options?.find(v=>v.token===row.chosen)?.plan)===JSON.stringify(prior.options?.find(v=>v.token===row.chosen)?.plan)){
                row.approvedArt=prior.approvedArt;row.approvedMachine=prior.approvedMachine;
              }
            });
          }
          this.turns.at(-1).reply=r;
          if(r.fallback)this.error="تعذّر تأكيد فهم النموذج. راجع البنود قبل المتابعة.";
        }catch(e){this.turns.pop();this.input=text;this.error=e.message;}
        finally{this.busy=false;this.scroll();this.$nextTick(()=>this.$refs.box?.focus());}
      },
      money(n){return n.toLocaleString("en-US",{maximumFractionDigits:2})+" دج";}
    },
    template:`
    <section class="qc" dir="rtl" :role="embedded?'dialog':undefined" :aria-modal="embedded||undefined" aria-label="الدردشة">
      <header><button v-if="!desk" class="cl-btn" @click="embedded?$emit('close'):back()">{{embedded?'العودة للنموذج':'رجوع'}}</button><h1>{{desk==='calc'?'تكلفة المنتجات':desk==='prices'?'التسعير والتفاوض':workshop?'مساعد توش برينت':'دردشة الدوفي'}}</h1>
        <button class="cl-btn" :disabled="busy" @click="reset">طلب جديد</button></header>
      <div class="qc-log" role="log" ref="log">
        <div v-if="!turns.length" class="qc-start">
          <div v-if="pricing" class="ns-figure">التكلفة الحالية {{money(pricing.cost)}} · اكتب «الزبون عرض 9000» لتقييم المبلغ على هذا الحساب.
            <b v-if="evaluation" role="status">{{evaluation}}</b>
          </div>
          <h2>{{workshop?'وش حاب تعرف على الورشة؟':'وش طلب الزبون؟'}}</h2>
          <div v-if="workshop">
            <button v-for="q in ['ملخص الورشة هذا الشهر','واش لازم نشري؟','طلبات التسليم','شكون مازال ما خلصنيش؟','قارن واش ربحت هذا الشهر','رتب الأولويات']" @click="input=q;send()">{{q}}</button>
          </div>
          <p v-if="desk">اكتب المقاس والعدد والخدمة. تابع مثل «خليها 2000» أو «الزبون عرض 9000».</p>
          <p v-else>اكتب الطلب بكلامك. نعطيك سعر البيع، وإذا نقصت معلومة نسقسيك عليها.</p>
          <button v-for="s in ['1000 ملصق 4 × 5 سم و500 بطاقة زيارة + تصميم','500 بطاقة زيارة خارج الورشة','خدمة تصميم واحدة، الكمية 1 تكلفة 3000 دج']" @click="input=s;$refs.box.focus()">{{s}}</button>
        </div>
        <article v-for="({text,reply:r},i) in turns" :key="i">
          <p class="qc-user">{{text}}</p>
          <div class="qc-answer" v-if="r">
            <template v-if="r.sections">
              <b>{{r.answer}}</b>
              <ol v-if="r.actions.length"><li v-for="action in r.actions">{{action}}</li></ol>
              <section class="qc-report" v-for="section in r.sections" :key="section.key">
                <button v-if="!embedded" class="cl-btn" @click="$emit('open',section.path)">فتح القسم</button>
                <h3>{{section.title}}</h3><p>{{section.summary}}</p>
                <div v-for="line in section.lines">{{line}}</div>
              </section>
              <small v-if="r.localOrder">تعذر ترتيب النموذج. عُرض الترتيب المحلي.</small>
            </template>
            <template v-if="r.total">
              <small>{{r.blocked?"تقدير يحتاج تكلفة كاملة":r.estimated?"سعر البيع المقترح · تقديري":"سعر البيع المقترح"}} · {{r.customer}}</small>
              <strong>{{money(r.total)}}</strong>
              <div v-if="r.economics" class="ns-figure">التكلفة {{money(r.economics.cost)}} · الربح المتوقع {{money(r.economics.profit)}} · {{r.economics.margin}}٪</div>
              <div v-if="r.offerCheck">عند قبول {{money(r.offerCheck.bid)}} يكون الربح {{money(r.offerCheck.profit)}} · {{r.offerCheck.margin}}٪</div>
              <div v-if="!r.items">{{r.options?.find(o=>o.token===r.chosen)?.piece?.join(" × ")? "ملصقات "+r.options.find(o=>o.token===r.chosen).piece.join(" × ")+" مم"+(r.title.includes("مع القص")?" مع القص":""):r.title}} · العدد {{num(r.qty)}} <span v-if="r.qty>1">· حوالي {{money(r.unit)}} للواحدة</span></div>
            </template>
            <section v-for="(row,j) in (r.items||[r])" :key="j" class="qc-job" v-show="r.items||row.production||row.options?.length||row.costBasis">
              <div class="qc-job-line">
                <b v-if="r.items">{{j+1}}. {{row.title}}</b>
                <small v-if="row.production">{{({sheet:'طباعة ورقية',roll:'طباعة رولو',service:'خدمة'})[row.production]}}</small>
                <span v-if="r.items&&row.qty">العدد {{num(row.qty)}}</span>
                <strong v-if="r.items">{{row.total?money(row.total):'بانتظار الرد'}}</strong>
                <button v-if="r.items&&i===turns.length-1&&!busy" class="cl-btn" @click="input='البند '+(j+1)+' ';$refs.box.focus()">تعديل</button>
              </div>
              <button v-if="row.production==='sheet'&&i===turns.length-1&&row.qty" class="cl-btn" @click="paperLayout(row,$event.currentTarget)">معاينة مونتاج الورق</button>
              <button v-if="desk==='calc' && row.costBasis && r===latestQuote && !r.blocked" class="cl-btn" type="button" @click="$emit('use-calc',row)">نقل تكلفة هذا المنتج للحاسبة</button>
              <details v-if="row.costBasis && !row.options?.length" class="qc-audit">
                <summary>مراجعة حساب {{row.title}}</summary>
                <div>التكلفة {{money(row.costBasis)}} · العدد {{row.qty}} · السعر {{money(row.total)}}</div>
                <div>الربح المتوقع {{money(row.total-row.costBasis)}} · الهامش {{((1-row.costBasis/row.total)*100).toFixed(2)}}٪</div>
                <small v-if="row.estimated && row.title.startsWith('تصميم')">تقدير لكل تصميم · {{row.title.includes('بسيط')?2:6}} سا × 312.50 دج مع التشغيل واحتياطي 15٪</small>
              </details>
              <section v-if="row.production!=='sheet'&&row.options?.length" class="qc-summary">
                <p v-if="row.studioPlan">اعتمدت المونتاج · المطلوب {{num(row.qty)}} قطعة <span v-if="row.options[0].produced>row.qty">· الإنتاج {{num(row.options[0].produced)}} قطعة مع الزيادة</span> · {{num(row.studioPlan.consumed_m2)}} م². التكلفة {{money(row.costBasis)}} · البيع {{money(row.total)}} <span v-if="row.previous">· سابقًا {{money(row.previous)}}</span></p>
                <template v-for="o in row.options.filter(x=>!row.studioPlan&&x.token===row.chosen)">
                  <svg :viewBox="'0 0 '+o.plan.roll+' '+o.plan.patterns[0].pitch" aria-label="معاينة البلوك الأول">
                    <rect :width="o.plan.roll" :height="o.plan.patterns[0].pitch" fill="#e0ecf3"/>
                    <g v-for="(b,z) in o.plan.patterns[0].blocks" :transform="'translate('+b.x+' '+b.y+')'">
                      <defs><pattern :id="['mini',i,j,z].join('-')" patternUnits="userSpaceOnUse" :width="b.w+(o.plan.gap||3)" :height="b.h+(o.plan.gapY||o.plan.gap||3)"><rect :width="b.w" :height="b.h" :fill="b.w>b.h?'#126599':'#0f806d'"/></pattern></defs>
                      <rect :width="b.across" :height="b.along" :fill="'url(#mini-'+i+'-'+j+'-'+z+')'"/>
                    </g>
                  </svg>
                  <div><b>{{o.plan.groups}} بلوك · {{num(o.length)}} م</b>
                    <small>{{o.plan.patterns.length===1?'قالب واحد يتكرر':o.plan.patterns.length+' قوالب'}} · {{num(o.plan.patterns[0].pitch/10)}} سم للبلوك الأول</small></div>
                </template>
                <button v-if="latestQuote===r" type="button" class="cl-btn primary" :disabled="busy" @click="openLayout(r,j,$event.currentTarget)">{{row.chosen?'فتح المونتاج':'اختيار الخامة والمونتاج'}}</button>
              </section>
            </section>
            <p v-if="!r.sections">{{r.answer}}</p>
            <button v-if="r.prompt && i===turns.length-1" class="cl-btn primary" @click="input=r.prompt;$refs.box.focus()">{{r.prompt.includes('باقي')?'إضافة باقي المصاريف':'إدخال التكلفة الكاملة'}}</button>
            <button class="cl-btn primary" v-if="r.total && !r.blocked && r===latestQuote && !busy && canOrder()" :disabled="applied===r" @click="transfer(r)">{{embedded?(applied===r?'تمت الإضافة':'إضافة البنود للنموذج'):'مراجعة الدوفي'}}</button>
            <small v-if="r.usage?.total_tokens">{{r.model ? "فهم الطلب عبر "+r.model : "تحليل محلي"}} · {{r.usage ? (r.usage.total_tokens ?? "غير متاح") : 0}} توكن</small>
          </div>
        </article>
        <div class="qc-suggestions" v-if="!busy && turns.at(-1)?.reply?.sections && turns.length<40">
          <button class="cl-btn" v-for="q in ['واش لازم نشري؟','طلبات التسليم','ديون العملاء','قارن واش ربحت هذا الشهر']" @click="input=q;send()">{{q}}</button>
          <button v-if="latestQuote?.total" class="cl-btn primary" @click="input='الزبون عرض ';$refs.box.focus()">متابعة الدوفي</button>
        </div>
        <div v-if="!busy && turns.at(-1)?.reply?.total && turns.length<40" class="qc-suggestions">
          <button class="cl-btn" @click="input='ملخص الورشة';send()">ملخص الورشة</button>
          <button class="cl-btn" @click="input='أضف ';$refs.box.focus()">إضافة خدمة</button>
          <button v-if="!turns.at(-1).reply.items" class="cl-btn" @click="input='خليها ';$refs.box.focus()">تغيير العدد</button>
          <button class="cl-btn" v-if="!turns.at(-1).reply.blocked" @click="input='الزبون عرض ';$refs.box.focus()">تقييم عرض الزبون</button>
          <button class="cl-btn" v-if="!turns.at(-1).reply.blocked" @click="input='أقل سعر';send()">أقل سعر</button>
          <button class="cl-btn" @click="input='كيفاش حسبتها؟';send()">كيف حسبتها؟</button>
          <button class="cl-btn" @click="input='خصم 5%';$refs.box.focus()">تجربة خصم</button>
          <button v-if="!turns.at(-1).reply.items" class="cl-btn" @click="input='بيع ';$refs.box.focus()">تحديد سعر البيع</button>
        </div>
        <p v-if="busy">أراجع الطلب والأسعار…</p>
      </div>
      <footer>
        <div role="alert" v-if="error">{{error}}</div>
        <form @submit.prevent="send" v-if="turns.length<40">
          <textarea class="input" rows="2" ref="box" aria-label="رسالة" placeholder="اسأل عن الورشة أو اكتب طلب العميل…" maxlength="600" v-model="input" @keydown.enter.exact.prevent="send"></textarea>
          <button class="cl-btn primary" :disabled="busy||!input.trim()">إرسال</button>
        </form>
        <p v-else>وصلت لنهاية المحادثة. ابدأ طلبًا جديدًا.</p>
        <label v-if="configured"><input type="checkbox" v-model="online" :disabled="busy"> استعن بالذكاء الاصطناعي عند الحاجة · قد تطبّق رسوم</label>
        <small v-else>الوضع المحلي · لتفعيل OpenAI افتح الإعدادات ← النظام والبيانات</small>
        <small v-if="tokens">الاستهلاك المُبلّغ عنه لهذه المحادثة · {{tokens}} توكن</small>
        <small>المحادثة مؤقتة. راجع الوصف والسعر قبل حفظ العرض.</small>
      </footer>
    </section>`
  };
}


const cloneLayout=x=>JSON.parse(JSON.stringify(x));
const defaultMarks=()=>({bleed:0,safe:0,size:20,stroke:1,left:10,right:10,top:10,bottom:10,hidden:false});
function markProfile(){
  try{return {...defaultMarks(),...JSON.parse(localStorage.getItem("nasaq.v48")||"{}")};}
  catch{return defaultMarks();}
}

// A grid can be drawn synchronously. Prices and approval always use the server result.
function previewGrid(plan,grid,size,qty,widths){
  const {cols,rows,gap,rotate,capacity=cols*rows,gapY=gap}=grid;
  const w=rotate?size.h:size.w,h=rotate?size.w:size.h;
  const my=plan.marginY||40,blocks=[],pitch=2*my+rows*(h+gapY)-gapY;
  let offset=0;
  for(const span of widths){
    const x=offset+(span-cols*(w+gap)+gap)/2;
    const full=Math.floor(capacity/cols),tail=capacity%cols;
    if(full)blocks.push({x,y:my,cols,rows:full,w,h,across:cols*(w+gap)-gap,along:full*(h+gapY)-gapY});
    if(tail)blocks.push({x,y:my+full*(h+gapY),cols:tail,rows:1,w,h,across:tail*(w+gap)-gap,along:h});
    offset+=span;
  }
  const count=capacity*widths.length,groups=Math.ceil(qty/count),length=pitch*groups/1000,area=length*plan.roll/1000;
  return {...plan,groups,length,area,slots:groups*count,gap,gapY,unused:area-qty*w*h/1e6,
    patterns:[{blocks,count:groups,size:count,pitch,gap,gapY}]};
}

export const QuoteMontage={
  props:["context"],emits:["close"],components:{BlockExport},
  data(){return {r:this.context.reply,machine:{...this.context.machine},index:0,zoom:1,busy:false,error:"",command:null,
    lane:0,dragLane:null,moveAll:false,designId:0,artRatio:0,assistantText:"",revision:0,pending:false,instant:null,history:[],future:[],stable:null,
    settings:{...defaultMarks(),...(this.context.machine.registration||markProfile())},
    gapDraft:{},runLength:null,locked:false,size:{w:0,h:0},timer:null,grid:{cols:19,rows:9,gap:3,rotate:false,...this.context.machine.grid},advice:"",thinking:false,view:"roll",confirmed:false,redoStack:[],file:null,preview:"",landscape:false,fileError:"",editMode:false,picked:-1,drag:null,notice:"",undoStack:[],shift:0,uid:"block"+Math.random().toString(36).slice(2)};},
  computed:{
    row(){return this.r.items?.[this.context.index]||this.r;},
    options(){return this.row.options||[];},
    o(){return this.options.find(v=>v.token===this.row.chosen);},
    p(){return this.instant||this.o?.plan;},
    rollLoss(){
      const p=this.p,n=this.widths.length;
      const core=(x,y)=>p.patterns.reduce((total,g)=>total+g.count*(p.roll-n*2*x)*(g.pitch-2*y)/1e6,0);
      const inner=core(this.mx,this.my),withoutGutters=core((p.gutterX||0)/2,(p.gutterY||0)/2);
      return [p.area-withoutGutters,withoutGutters-inner,inner-p.net].map(v=>Math.max(0,v));
    },
    edgeX(){return this.mx-(this.p?.gutterX||0)/2;},
    edgeY(){return this.my-(this.p?.gutterY||0)/2;},
    mx(){return this.p?.marginX||40;},
    my(){return this.p?.marginY||40;},
    widths(){return this.p?.widths||Array(this.p?.lanes||1).fill((this.p?.roll||0)/(this.p?.lanes||1));},
    breaks(){let sum=0;return this.widths.slice(0,-1).map(v=>sum+=v);},
    laneQty(){return this.g?.size/this.widths.length;},
    laneCounts(){
      if(!this.g)return [];
      let left=this.used;
      return (this.g.laneCounts||this.widths.map(()=>this.laneQty)).map(n=>{
        const take=Math.min(left,n);left-=take;return take;
      });
    },
    laneStart(){return this.widths.slice(0,this.lane).reduce((a,b)=>a+b,0);},
    pinned(){return this.machine.edits?.[this.o?.signature]?.lanes||[];},
    laneLimit(){return Math.min(this.o?.limit||660,660);},
    gapY(){return this.p?.gapY||this.gap;},
    outputPlan(){return {...this.p,registration:this.settings};},
    batch(){
      if(!this.p||!(this.runLength>0))return null;
      let mm=this.runLength*1000,n=0,pieces=0;
      for(const g of this.p.patterns){
        const k=Math.min(g.count,Math.floor((mm+.00001)/g.pitch));
        n+=k;pieces+=k*g.size;mm-=k*g.pitch;
        if(k<g.count)break;
      }
      return {n,pieces:Math.min(pieces,this.row.qty)};
    },
    compactGrid(){
      if(this.pending||!this.p?.lanes||!this.o.piece||this.gap<=2)return null;
      const [w,h]=this.o.piece,limit=this.o.limit||660;
      const options=[false,true].map(rotate=>{
        const x=rotate?h:w,y=rotate?w:h;
        const cols=Math.floor((Math.min(...this.widths)-2*this.mx+2)/(x+2)),rows=Math.floor((limit-2*this.my+2)/(y+2));
        const area=Math.ceil(this.row.qty/(this.widths.length*cols*rows))*(rows*(y+2)+2*this.my-2)*this.p.roll/1e6;
        return {cols,rows,rotate,area};
      });
      return options.filter(v=>v.cols>0&&v.rows>0&&v.cols*v.rows<=300&&v.area<this.p.area&&v.area<=this.o.available).sort((a,b)=>a.area-b.area)[0];
    },
    limits(){
      const {w,h}=this.size,{rotate,gap}=this.grid;
      const width=Math.min(...this.widths),gy=this.grid.gapY??gap;
      return {cols:Math.floor((width-2*this.mx+gap)/((rotate?h:w)+gap)),rows:Math.floor(((this.machine.limit||this.o?.limit||660)-2*this.my+gy)/((rotate?w:h)+gy))};
    },
    gap(){return this.p?.gap||3;},
    choices(){
      const labels={"قالب واحد":"repeat","مختلط":"economical","قصير · 420":"short"};
      return (this.o?.comparisons||[]).filter(v=>v.fits&&labels[v.mode]).map(v=>({...v,key:labels[v.mode]})).sort((a,b)=>a.cost-b.cost);
    },
    spans(){
      let count=0;
      return (this.p?.patterns||[]).map(g=>{const start=count;count+=g.count;return {start,end:count,g};});
    },
    g(){return this.spans.find(s=>s.end>this.index)?.g;},
    used(){return this.g.size-(this.index===this.p.groups-1?this.p.slots-this.row.qty:0);},
    run(){return this.spans.findIndex(s=>s.end>this.index);},
    cells(){
      if(!this.g)return [];
      if(this.p.lanes)return this.readLane(this.lane);
      if(this.g.size>600)return [];
      const out=[],gap=this.g.gap||3,base=this.g.baseWidth||this.g.blocks[0].w;
      for(const b of this.g.blocks)for(let y=0;y<b.rows;y++)for(let x=0;x<b.cols;x++)
        out.push({x:+(b.x+x*(b.w+gap)).toFixed(5),y:+(b.y+y*(b.h+this.gapY)).toFixed(5),w:b.w,h:b.h,rot:+(b.w!==base)});
      return out;
    },
    runs(){
      return this.p.patterns.map((g,k)=>({source:g.source??k,count:g.count,...(g.manual?{cells:g.blocks.map(b=>[b.x,b.y,+(b.w!==g.baseWidth)])}:{})}));
    },
    blocks(){return this.tiles(this.g,this.used);},
    rollRows(){
      const start=Math.max(0,Math.min(this.index,this.p.groups-3));
      return Array.from({length:Math.min(3,this.p.groups)},(_,k)=>{
        const i=start+k,g=this.spans.find(s=>s.end>i).g;
        const count=g.size-(i===this.p.groups-1?this.p.slots-this.row.qty:0);
        return {i,g,count,tiles:this.tiles(g,count)};
      });
    },
    artError(){
      if(!this.g)return "";
      if(this.o.limit&&frameError(this.p,this.settings))return frameError(this.p,this.settings);
      const {w,h}=this.g.blocks[0],bleed=this.settings.bleed||0;
      if(2*bleed>Math.min(this.gap,this.gapY))return "النزف يتجاوز الفاصل بين القطع.";
      if(!this.file)return "";
      const ratio=(w+2*bleed)/(h+2*bleed);
      return Math.min(Math.abs(this.artRatio/ratio-1),Math.abs(this.artRatio*ratio-1))>.005?"نسبة الصورة لا تطابق المقاس مع النزف. راجع التصميم في تبويب القطعة.":"";
    },
    valid(){
      return !this.artError && this.p && this.p.area<=this.o.available && this.p.patterns.reduce((n,g)=>n+g.count*g.size,0)===this.p.slots &&
        this.p.slots>=this.row.qty && this.p.patterns.every(g=>g.pitch<=(this.o.limit||660)+.001 &&
          g.blocks.every(b=>b.x>=this.mx-.001 && b.y>=this.my-.001 && b.x+b.across<=this.p.roll-this.mx+.001 && b.y+b.along<=g.pitch-this.my+.001));
    }
  },
  methods:{
    async consult(){
      const list=this.choices;
      const min=k=>Math.min(...list.map(v=>v[k]));
      const signals=list.flatMap(v=>[v.key,v.cost===min("cost")?"cheapest":v.max_pitch===min("max_pitch")?"less_drift":"easy",v.area===min("area")?"less_waste":v.hours===min("hours")?"fastest":"easy"]);
      this.thinking=true;
      try{
        const result=await this.context.consult(signals);
        const choice=list.find(v=>v.key===result.choice);
        if(this.choices===list)this.advice=choice?"اقتراح النموذج · "+choice.mode+" · "+(result.tokens??"")+" توكن":"اعتمد المقارنة المحلية.";
      }catch(e){this.advice=e.message;}finally{this.thinking=false;}
    },
    useChoice(v){
      this.locked=false;
      this.machine.grid=null;this.machine.mode=v.key==="economical"?"mixed":"fixed";
      if(v.key==="short")this.machine.limit=420;
      this.refresh();
    },
    switchView(v){this.view=v;this.moveAll=false;this.picked=-1;this.editMode=v==="block"&&!!this.p?.lanes;this.confirmed=false;this.zoom=1;this.$nextTick(()=>this.$el.scrollIntoView({block:"start"}));},
    tiles(group,n){
      const gap=group.gap||3,gy=group.gapY||gap,out=[];
      for(const b of group.blocks){
        const take=Math.min(n,b.cols*b.rows),rows=Math.floor(take/b.cols),tail=take%b.cols;
        if(rows)out.push({...b,rows,along:rows*(b.h+gy)-gy});
        if(tail)out.push({...b,cols:tail,rows:1,y:b.y+rows*(b.h+gy),across:tail*(b.w+gap)-gap,along:b.h});
        n-=take;
      }
      return out;
    },
    marks,
    chooseLane(k){
      this.lane=k;this.moveAll=false;this.picked=-1;this.drag=null;this.editMode=true;this.notice="";
    },
    readLane(k){
      if(this.laneCounts[k]>600)return [];
      const left=this.widths.slice(0,k).reduce((a,b)=>a+b,0),right=left+this.widths[k],out=[];
      for(const b of this.blocks){
        if(b.x<left||b.x>=right)continue;
        for(let y=0;y<b.rows;y++)for(let x=0;x<b.cols;x++){
          out.push({x:+(b.x+x*(b.w+this.gap)).toFixed(6),y:+(b.y+y*(b.h+this.gapY)).toFixed(6),
            w:b.w,h:b.h,rot:+(b.w!==this.o.piece[0])});
        }
      }
      return out;
    },
    packLane(cells,k=this.lane){
      const start=this.widths.slice(0,k).reduce((a,b)=>a+b,0);
      return cells.map(c=>[+(c.x-start).toFixed(6),+c.y.toFixed(6),c.rot]);
    },
    async updateLanes(patches,keep=false){
      if(this.pending||this.busy||this.error)return;
      const rowIndex=this.index,sig=this.o.signature,key=this.o.token,prior=this.snapshot();
      const lanes=this.pinned.filter(x=>x.row!==rowIndex||!Object.hasOwn(patches,x.lane));
      for(const [k,cells] of Object.entries(patches))if(cells!==null)lanes.push({row:rowIndex,lane:+k,cells});
      const machine=cloneLayout(this.machine);
      machine.edits??={};
      if(lanes.length)machine.edits[sig]={lanes};else delete machine.edits[sig];
      this.busy=true;this.notice="";this.confirmed=false;
      try{
        const r=await this.context.calculate(machine,this.command);
        const row=r.items?.[this.context.index]||r,opt=row.options?.find(v=>v.token===key);
        if(!opt?.plan||opt.signature!==sig||(lanes.length&&opt.selected!=="يدوي")||row.chosen&&row.chosen!==key){
          this.notice=opt?.reason||"تعذّر تعديل البلوك. بقي التوزيع السابق.";return;
        }
        if(!row.chosen&&opt.reason){row.chosen=key;row.total=opt.sale;}
        if(!row.chosen){this.notice="راجع الخامة قبل التعديل";return;}
        const diff=opt.plan.groups-this.p.groups;
        this.history.push(prior);if(this.history.length>16)this.history.shift();
        this.future=[];this.machine=machine;this.r=r;this.index=Math.min(rowIndex,opt.plan.groups-1);
        if(!keep)this.picked=-1;
        this.stable=this.snapshot();
        this.notice="تم تحديث الصف "+(rowIndex+1)+" · "+this.num(row.qty)+" قطعة"+(diff?" · تغيّر عدد الصفوف بمقدار "+diff:"");
      }catch(e){this.notice=e.message||"تعذّر التعديل. بقي التوزيع السابق.";}
      finally{this.busy=false;}
    },
    resizeLane(value){
      if(!Number.isInteger(value)||value<0||value>600||value>this.row.qty){
        this.notice="أدخل عددًا من صفر إلى 600 ضمن كمية الطلب.";return;
      }
      if(value===this.laneCounts[this.lane])return;
      if(value<this.cells.length)return this.updateLanes({[this.lane]:this.packLane(this.cells.slice(0,value))});
      const [w,h]=this.o.piece,span=this.widths[this.lane],gap=this.gap,gy=this.gapY;
      const fits=[];
      for(const rot of [0,1]){
        const a=rot?h:w,b=rot?w:h,cols=Math.floor((span-2*this.mx+gap)/(a+gap));
        if(!cols)continue;
        const rows=Math.ceil(value/cols),pitch=2*this.my+rows*(b+gy)-gy;
        if(pitch>this.laneLimit)continue;
        const x=(span-cols*(a+gap)+gap)/2;
        fits.push({pitch,cells:Array.from({length:value},(_,i)=>[x+i%cols*(a+gap),this.my+Math.floor(i/cols)*(b+gy),rot])});
      }
      const best=fits.sort((a,b)=>a.pitch-b.pitch)[0];
      if(!best){this.notice="لا توجد شبكة تتسع للعدد المطلوب ضمن الهوامش.";return;}
      if(this.g.edited?.includes(this.lane)&&!window.confirm("زيادة العدد تعيد ترتيب هذا البلوك وحده. هل تريد المتابعة؟"))return;
      this.updateLanes({[this.lane]:best.cells});
    },
    swapLanes(target){
      const from=this.dragLane;this.dragLane=null;
      if(from==null||target===from||this.laneCounts[from]>600||this.laneCounts[target]>600)return;
      const a=this.packLane(this.readLane(from),from),b=this.packLane(this.readLane(target),target);
      const center=(cells,src,dst)=>cells.map(([x,y,r])=>[x+(this.widths[dst]-this.widths[src])/2,y,r]);
      this.updateLanes({[from]:center(b,target,from),[target]:center(a,from,target)});
    },
    rotateLane(){
      const cells=this.cells;if(!cells.length)return;
      const l=Math.min(...cells.map(c=>c.x)),top=Math.min(...cells.map(c=>c.y));
      const right=Math.max(...cells.map(c=>c.x+c.w)),bottom=Math.max(...cells.map(c=>c.y+c.h));
      const x=(this.widths[this.lane]-(bottom-top))/2;
      if(x<this.mx-.00001||right-l+2*this.my>this.laneLimit+.00001){this.notice="بعد التدوير تتجاوز المجموعة حدود البلوك. قلّل العدد أو دوّر قطعة واحدة.";return;}
      this.updateLanes({[this.lane]:cells.map(c=>[x+bottom-c.y-c.h,this.my+c.x-l,1-c.rot])});
    },
    async commitRuns(runs,index=this.index,undo=false){
      if(this.busy||this.pending||this.error)return;
      this.notice="";
      const sig=this.o.signature,edits={...this.machine.edits};
      if(runs)edits[sig]={runs};else delete edits[sig];
      const machine={...this.machine,edits};
      this.busy=true;
      try{
        const reply=await this.context.calculate(machine,this.command);
        const row=reply.items?.[this.context.index]||reply;
        const option=row.options?.find(v=>v.token===this.o.token);
        if(!option?.plan||row.chosen!==this.o.token||option.signature!==sig||(runs&&option.selected!=="يدوي")||(!reply.total&&this.r.total)){
          this.notice=option?.reason||reply.answer||"تعذّر تطبيق التوزيع.";return;
        }
        const previous={runs:this.machine.edits?.[sig]?.runs||null,index:this.index};
        if(undo===true){this.redoStack.push(previous);this.undoStack.pop();}
        else{
          if(undo==="redo")this.redoStack.pop();else this.redoStack=[];
          this.undoStack.push({runs:this.machine.edits?.[sig]?.runs||null,index:this.index});
          if(this.undoStack.length>20)this.undoStack.shift();
        }
        const delta=option.area-this.o.area,price=row.total-this.row.total;
        this.notice="فرق السحب "+(delta>0?"+":"")+this.num(delta)+" م² · فرق البيع "+(price>0?"+":"")+this.money(price);
        this.machine=machine;this.r=reply;this.index=index;this.stable=this.snapshot();
      }catch{this.notice="تعذّر الحساب، بقي التوزيع السابق.";}
      finally{this.busy=false;}
    },
    redo(){const u=this.redoStack.at(-1);if(u)this.commitRuns(u.runs,u.index,"redo");},
    undo(){const u=this.undoStack.at(-1);if(u)this.commitRuns(u.runs,u.index,true);},
    split(){
      const runs=this.runs,s=this.spans[this.run],v=runs[this.run];
      runs.splice(this.run,1,...[this.index-s.start,1,s.end-this.index-1].filter(Boolean).map(count=>({...v,count})));
      this.commitRuns(runs);
    },
    moveRun(from,to){
      const runs=this.runs;
      if(from===to||from<0||to<0||to>=runs.length)return;
      runs.splice(to,0,runs.splice(from,1)[0]);
      this.picked=-1;
      this.commitRuns(runs,runs.slice(0,to).reduce((a,b)=>a+b.count,0));
    },
    place(cell){
      const side=this.p.lanes?this.mx:Math.max(this.mx,(this.p.roll-1200)/2);
      const {x,y,w,h}=cell;
      if(x<this.laneStart+side-1e-5||y<this.my||x+w>this.laneStart+this.widths[this.lane]-side+1e-5||y+h>this.laneLimit-this.my+1e-5){
        this.notice="تجاوزت الهامش. حرّك القطعة للداخل أو زد طول البلوك.";return;
      }
      const gap=this.gap;
      if(this.cells.some((b,k)=>k!==this.picked && !(x+w+gap<=b.x+1e-5||b.x+b.w+gap<=x+1e-5||y+h+this.gapY<=b.y+1e-5||b.y+b.h+this.gapY<=y+1e-5))){
        this.notice="احترم الفاصل المحدد بين القطع. بقيت القطعة في مكانها.";return;
      }
      if(this.p.lanes)return this.updateLanes({[this.lane]:this.packLane(this.cells.map((c,k)=>k===this.picked?cell:c))},true);
      const runs=this.runs;
      runs[this.run].cells=this.cells.map((v,k)=>{const b=k===this.picked?cell:v;return [b.x,b.y,b.rot];});
      this.commitRuns(runs);
    },
    nudge(dx,dy){
      const b=this.cells[this.picked];
      if(b)this.place({...b,x:+(b.x+dx).toFixed(5),y:+(b.y+dy).toFixed(5)});
    },
    align(){
      const b=this.cells[this.picked];if(!b)return;
      const targets=[];
      for(const v of this.cells)if(v!==b){
        if(Math.abs(v.y-b.y)<=5)targets.push({...b,y:v.y});
        if(Math.abs(v.x-b.x)<=5)targets.push({...b,x:v.x});
      }
      const delta=v=>Math.abs(v.x-b.x)+Math.abs(v.y-b.y);
      const nearest=targets.filter(v=>delta(v)>0).sort((a,b)=>delta(a)-delta(b))[0];
      if(nearest)this.place(nearest);else this.notice="لا توجد حافة أقرب من 5 مم للمحاذاة.";
    },
    rotate(){
      const b=this.cells[this.picked];if(!b)return;
      this.place({...b,w:b.h,h:b.w,rot:1-b.rot});
    },
    startMove(e,k){
      if(this.busy||this.pending||this.drag||this.error)return;
      this.picked=k;this.notice="";
      const p={x:e.clientX,y:e.clientY,scale:e.currentTarget.ownerSVGElement.getScreenCTM().a};e.currentTarget.setPointerCapture(e.pointerId);
      this.drag={id:e.pointerId,scale:p.scale,x:p.x,y:p.y,dx:0,dy:0};
    },
    moving(e){
      if(this.drag?.id!==e.pointerId)return;
      this.drag.dx=Math.round((e.clientX-this.drag.x)/this.drag.scale);this.drag.dy=Math.round((e.clientY-this.drag.y)/this.drag.scale);
    },
    drop(e){
      if(this.drag?.id!==e.pointerId)return;
      this.moving(e);
      const {dx,dy}=this.drag,b=this.cells[this.picked];this.drag=null;
      if(!b||(!dx&&!dy))return;
      if(this.p.lanes&&this.moveAll){
        const next=this.cells.map(c=>({...c,x:c.x+dx,y:c.y+dy}));
        if(next.some(c=>c.x<this.laneStart+this.mx-.00001||c.x+c.w>this.laneStart+this.widths[this.lane]-this.mx+.00001||c.y<this.my||c.y+c.h>this.laneLimit-this.my+.00001)){
          this.notice="لا تتسع الهوامش لنقل المجموعة إلى هنا.";return;
        }
        return this.updateLanes({[this.lane]:this.packLane(next)});
      }
      this.place({...b,x:+(b.x+dx).toFixed(5),y:+(b.y+dy).toFixed(5)});
    },
    showExport(){
      const panel=this.$el.querySelector(".qc-export");
      if(panel){panel.open=true;panel.scrollIntoView({block:"center"});}
    },
    pickBlock(e,s){
      this.picked=-1;
      const box=e.currentTarget.getBoundingClientRect();
      this.index=e.detail?Math.min(s.end-1,s.start+Math.floor((e.clientX-box.left)*s.g.count/box.width)):s.start;
    },
    clearDesign(){
      this.designId++;
      if(this.preview)URL.revokeObjectURL(this.preview);
      this.preview="";this.file=null;this.fileError="";
    },
    async loadDesign(e){
      const file=e.target.files[0];if(!file)return;
      e.target.value="";const id=++this.designId;this.fileError="";
      try{
        if(!["image/png","image/jpeg"].includes(file.type)||file.size>24000000)throw Error();
        const img=await createImageBitmap(file);
        const {width:w,height:h}=img;img.close();
        if(id!==this.designId)return;
        if(w*h>32000000)throw Error();
        if(this.preview)URL.revokeObjectURL(this.preview);
        this.file=file;this.artRatio=w/h;this.landscape=w>h;this.preview=URL.createObjectURL(file);
      }catch{if(id===this.designId)this.fileError="اختر صورة PNG أو JPEG بنفس نسبة أبعاد الملصق، حتى 24 ميغابايت و32 ميغابكسل.";}
    },
    num(n){return Number(n).toLocaleString("en-US",{maximumFractionDigits:3});},
    money(n){return n.toLocaleString("en-US",{maximumFractionDigits:2})+" دج";},
    duration(h){const m=Math.round(h*60);return Math.floor(m/60)+" س "+m%60+" د";},
    tryCompact(){
      const {cols,rows,rotate}=this.compactGrid;
      this.switchView("block");
      this.grid={cols,rows,rotate,gap:2};
      this.schedule("grid");
    },
    snapshot(){
      return {r:this.r,lane:this.lane,machine:cloneLayout(this.machine),command:this.command,index:this.index,settings:{...this.settings}};
    },
    restore(state){
      if(!state)return;
      clearTimeout(this.timer);this.revision++;this.pending=false;this.instant=null;
      this.lane=state.lane||0;this.moveAll=false;this.r=state.r;this.command=state.command;this.machine=cloneLayout(state.machine);
      this.settings={...state.settings};this.undoStack=[];this.redoStack=[];this.index=Math.min(state.index,(this.p?.groups||1)-1);
      this.stable=state;this.error="";this.confirmed=false;this.picked=-1;this.notice="";this.editMode=this.view==="block"&&!!this.p?.lanes;
      this.gapDraft={};this.syncGrid();
    },
    travel(back){
      if(this.busy)return;
      if(this.error||this.pending){this.restore(this.stable);return;}
      if(this.editMode&&(back?this.undoStack:this.redoStack).length)return back?this.undo():this.redo();
      const source=back?this.history:this.future;
      if(source.length){(back?this.future:this.history).push(this.snapshot());this.restore(source.pop());}
    },
    shortcut(e){
      if(!(e.ctrlKey||e.metaKey)||/INPUT|TEXTAREA/.test(e.target.tagName))return;
      if(["z","y"].includes(e.key.toLowerCase())){e.preventDefault();this.travel(e.key.toLowerCase()==="z"&&!e.shiftKey);}
    },
    defaults:defaultMarks,
    saveMarks(){
      try{localStorage.setItem("nasaq.v48",JSON.stringify(this.settings));this.notice="حُفظت إعدادات العلامات على هذا الجهاز";}
      catch{this.notice="تعذّر حفظ الإعدادات على الجهاز";}
    },
    async setLanes(n){
      const original=this.machine.grid;
      let hint="";
      if(this.locked&&original?.index===this.context.index&&this.p){
        const step=original.rotate?this.size.h:this.size.w;
        const max=Math.floor((this.p.roll/n-2*this.mx+original.gap)/(step+original.gap));
        if(max<1){this.error="عرض القسم لا يكفي للملصق والهوامش. قلّل التقسيم أو غيّر الاتجاه.";return;}
        const preferred=original.preferredCols||original.cols;
        const cols=Math.min(preferred,max);
        if(original.cols!==cols){
          this.machine.grid={...original,preferredCols:preferred,cols};
          delete this.machine.grid.capacity;delete this.machine.grid.feeds;
          hint="تغيّر عدد الأعمدة من "+original.cols+" إلى "+cols+" لكل بلوك مع إبقاء الصفوف والفاصل.";
        }
      }else this.machine.grid=null;
      this.machine.lanes=n;this.machine.split=n>1?this.context.index:null;
      this.machine.divider=.5;
      await this.refresh();
      if(!this.error&&!this.pending&&this.widths.length===n)this.notice=hint;
    },
    smartRequest(){
      const q=this.assistantText.trim().replace(/[٠-٩]/g,c=>"٠١٢٣٤٥٦٧٨٩".indexOf(c));
      const split=q.match(/(?:على|تقسيم|قسم|عرض) *([1-5](?![0-9])|اثنين|إثنين|ثلاثة|أربعة|اربعة|خمسة)/);
      const limit=q.match(/(\d+) *سم/);
      const number=q.match(/(\d+) *(?:ملصق|قطعة)/);
      if(number&&!split&&!limit){this.switchView("block");this.fitCount(+number[1]);return;}
      if((!split&&!limit&&!/وفر|وفّر|توفير|ثابت|قصير|متوازن/.test(q))||number){
        this.error="جرّب «قسم على 2 بطول 40 سم» أو «80 ملصق» في أمر مستقل.";return;
      }
      if(limit&&(+limit[1]<10||+limit[1]>66)){this.error="اختر حدًا بين 10 و66 سم.";return;}
      this.machine.limit=limit?+limit[1]*10:q.includes("قصير")?420:0;
      this.machine.mode=/وفر|وفّر|توفير/.test(q)?"mixed":q.includes("ثابت")?"fixed":"auto";
      this.locked=false;this.machine.grid=null;
      this.setLanes(split?(+split[1]||(({ثلاثة:3,أربعة:4,اربعة:4,خمسة:5}[split[1]]||2))):this.widths.length);
    },
    fitCount(value,byRows=false){
      clearTimeout(this.timer);this.revision++;this.pending=false;this.instant=null;
      const qty=this.row.qty,lanes=this.widths.length;
      const target=byRows?Math.ceil(qty/(value*lanes)):value;
      if(!Number.isInteger(value)||value<1||target>600||byRows&&value>Math.ceil(qty/lanes)){
        this.error="العدد لا يناسب قالبًا متكررًا. اختر عددًا آخر أو غيّر التقسيم.";return;
      }
      const gap=this.grid.gap,gy=this.grid.gapY??gap;
      let best=null;
      for(const rotate of [false,true]){
        const w=rotate?this.size.h:this.size.w,h=rotate?this.size.w:this.size.h;
        const max=Math.floor((Math.min(...this.widths)-2*this.mx+gap)/(w+gap));
        for(let cols=1;cols<=Math.min(max,target);cols++){
          const rows=Math.ceil(target/cols),pitch=2*this.my+rows*(h+gy)-gy;
          if(pitch>(this.o.limit||660)||cols*rows>600)continue;
          if(!best||pitch<best.pitch||pitch===best.pitch&&cols*rows<best.cols*best.rows)
            best={pitch,rows,cols,rotate};
        }
      }
      if(!best){this.error="لا يتسع البلوك لهذا العدد. قلّل العدد أو زد طول البلوك.";return;}
      this.grid={...best,gap,gapY:this.grid.gapY,capacity:Math.min(target,Math.ceil(qty/lanes)),feeds:byRows?value:undefined};this.schedule("capacity");
    },
    async setCut(enabled){
      this.machine.cuts={...this.machine.cuts,[this.context.index]:enabled};
      await this.refresh();
      if(!this.error&&enabled&&!this.o?.limit)this.notice="راجع تكلفة القص المسجّلة منفصلة في الطلب.";
    },
    changeFrame(x,y,gx=this.p.gutterX||0,gy=this.p.gutterY||0){
      this.machine.frame={index:this.context.index,x,y,gx,gy};
      this.refresh();
    },
    changeGap(key,input){
      this.gapDraft[key]=String(input);
      const v=Number(String(input).trim().replace(/[,٫]/g,"."));
      if(!Number.isFinite(v)||v<.1||v>20){
        clearTimeout(this.timer);this.revision++;this.pending=false;this.instant=null;
        this.error="أدخل فاصلاً من 0.1 إلى 20 مم.";return;
      }
      this.grid[key]=Math.round(v*100)/100;
      if(typeof input==="number")delete this.gapDraft[key];
      this.schedule("grid");
    },
    schedule(kind){
      clearTimeout(this.timer);this.revision++;this.pending=false;this.instant=null;this.confirmed=false;this.error="";
      this.editMode=false;this.picked=-1;
      if(kind==="piece"){
        if(![this.size.w,this.size.h].every(v=>v>=5&&v<=10000)){this.error="أقل مقاس للتصدير 5 مم لكل ضلع";return;}
        this.machine.piece={...this.size,index:this.context.index};
        if(!this.locked)this.machine.grid=null;
      }else if(kind==="grid"||kind==="capacity"){
        if(kind==="grid"){delete this.grid.capacity;delete this.grid.feeds;delete this.grid.preferredCols;}
        const {cols,rows,gap,gapY=gap}=this.grid;
        if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||cols>this.limits.cols||rows>this.limits.rows||cols*rows>600||![gap,gapY].every(v=>v>=.1&&v<=20)){
          this.error="راجع الشبكة. الحد "+this.limits.cols+" عمود × "+this.limits.rows+" صف، حتى 600 قطعة والفاصل 0.1 إلى 20 مم.";return;
        }
        this.machine.grid={...this.grid,index:this.context.index};
        if(!this.grid.feeds)this.instant=previewGrid(this.o.plan,this.grid,this.size,this.row.qty,this.widths);this.index=0;
      }
      this.pending=true;this.timer=setTimeout(()=>this.refresh(),160);
    },
    syncGrid(){
      if(!this.g)return;
      const b=this.g.blocks[0];
      const [w,h]=this.o.piece||[b.w,b.h];
      this.size={w,h};
      this.grid=this.machine.grid?.index===this.context.index?{...this.machine.grid}:{cols:b.cols,rows:b.rows,rotate:b.w!==w,gap:this.g.gap||3};
    },
    async refresh(option){
      clearTimeout(this.timer);
      if(this.pinned.length&&!window.confirm("إعادة توزيع اللفة تلغي التعديلات المنفردة. هل تريد المتابعة؟")){
        this.restore(this.stable);return;
      }
      if(this.busy)return;
      const id=++this.revision;
      this.pending=true;this.error="";this.confirmed=false;
      this.advice="";this.editMode=false;this.redoStack=[];this.undoStack=[];this.picked=-1;this.notice="";this.drag=null;this.machine.edits={...this.machine.edits};delete this.machine.edits[this.o?.signature];
      if(option&&!this.locked)this.machine.grid=null;
      const token=option?.token||this.o?.token;
      const command=token&&!this.context.saved&&(option||this.options.length>1)?
        (this.r.items?"البند "+(this.context.index+1)+" ":"")+"اختيار الخامة "+token:this.command;
      try{
        const reply=await this.context.calculate(cloneLayout(this.machine),command);
        if(id!==this.revision)return;
        const row=reply.items?.[this.context.index]||reply;
        const opt=row.options?.find(v=>v.token===token)||row.options?.[0];
        if(token&&row.chosen&&row.chosen!==token)throw Error(opt?.reason||"راجع اختيار الخامة قبل المتابعة.");
        if(!row.chosen&&opt?.plan&&opt.reason){row.chosen=opt.token;row.total=opt.sale;}
        if(!row.chosen&&(this.p||option))throw Error(opt?.reason||row.answer||"المقاس غير متاح");
        if(this.stable){this.history.push({...this.stable,settings:{...this.settings}});if(this.history.length>16)this.history.shift();}
        this.future=[];this.command=command;this.instant=null;this.r=reply;this.lane=0;this.moveAll=false;this.index=0;this.syncGrid();this.stable=this.snapshot();
      }catch(e){if(id===this.revision)this.error=e.message||"تعذر تحديث المونتاج";}
      finally{if(id===this.revision){this.instant=null;this.pending=false;}}
    },
    async apply(){
      if(this.pending||this.busy||this.error||!this.valid||!this.confirmed||this.view!=="review")return;
      this.busy=true;
      try{
        const image=this.file?await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error("تعذّر قراءة التصميم"));reader.readAsDataURL(this.file);
        }):null;
        this.machine.registration={...this.settings};await this.context.accept(this.r,this.machine,this.command,image);
        this.$emit("close");
      }catch(e){this.notice=e.message||"تعذّر حفظ النسخة";this.confirmed=false;}
      finally{this.busy=false;}
    }
  },
  async mounted(){
    if(this.context.image){
      this.busy=true;
      try{
        const blob=await (await fetch(this.context.image)).blob();
        this.file=new File([blob],"design."+ (blob.type==="image/png"?"png":"jpg"),{type:blob.type});
        this.preview=URL.createObjectURL(this.file);
        const im=await createImageBitmap(this.file);this.artRatio=im.width/im.height;this.landscape=im.width>im.height;im.close();
      }catch{this.error="تعذّر فتح الصورة المحفوظة";}finally{this.busy=false;}
    }
    this.syncGrid();this.stable=this.snapshot();window.addEventListener("keydown",this.shortcut);
  },
  beforeUnmount(){window.removeEventListener("keydown",this.shortcut);this.revision++;clearTimeout(this.timer);this.clearDesign();},
  template:`<section class="qm" dir="rtl" @keydown.esc.stop="$emit('close')">
    <header><button class="cl-btn" @click="$emit('close')">رجوع دون تعديل</button>
      <h1 tabindex="-1" data-montage-heading>مونتاج الملصقات</h1>
      <div class="qm-actions" v-if="view!=='review'">
        <button :disabled="busy||(!history.length&&!undoStack.length&&!error&&!pending)" @click="travel(true)">تراجع</button>
        <button :disabled="busy||(!future.length&&!redoStack.length)" @click="travel(false)">إعادة</button>
      </div>
      <button v-if="view!=='review'" class="cl-btn primary" :disabled="busy||pending||!!error||!p" @click="switchView('review')">مراجعة قبل الاعتماد</button>
      <button v-else class="cl-btn" @click="switchView('roll')">تعديل المونتاج</button>
    </header>
    <p v-if="context.saved" class="qm-note">نسخة محفوظة · الأسعار والرصيد وقت الاعتماد. تعديل الرسم يحفظ نسخة جديدة دون تغيير قيمة الطلب.</p>
    <p v-if="notice && view==='review'" class="qm-note">{{notice}}</p>
          <nav v-if="p&&view!=='review'" class="qm-tabs" aria-label="مراحل المونتاج">
            <button v-for="v in [['piece','القطعة'],['roll','اللفّة'],['block','البلوك'],['marks','علامات القص']]" :aria-pressed="view===v[0]" @click="switchView(v[0])">{{v[1]}}</button>
          </nav>
    <div class="qm-body">
      <aside>
        <div v-if="p" class="qm-total"><small>سعر البيع المقترح</small><strong>{{error?"راجع القيم":pending?"جارٍ الحساب…":money(row.total)}}</strong>
          <b>{{num(row.qty)}} قطعة · {{p.groups}} {{p.lanes?"صف على اللفّة":"بلوك"}}</b>
          <span v-if="!error">{{num(p.length)}} م من اللفّة · {{num(p.area)}} م²</span>
          <small v-if="context.studioRoll&&!pending&&!error">{{p.groups*widths.length}} موقع بلوك · خارج القطع {{num(p.unused)}} م²</small>
          <small v-if="!pending&&!error">التكلفة التقديرية {{money(o.cost)}}</small>
          <small v-if="!pending && !error && r.items && r.total">إجمالي الدوفي {{money(r.total)}}</small></div>
        <p v-if="!pending && p && g && !o.reason && o.available-p.area<p.roll*g.pitch/1e6" role="status">الرصيد المتبقي لا يكفي لصف تجريبي إضافي. احسب التجربة الناجحة ضمن الطلب.</p>
        <details v-if="p&&!pending&&!error&&o.limit">
          <summary>أين تذهب المساحة؟ · {{num(100*p.unused/p.area)}}٪</summary>
          <small>مساحة الملصقات {{num(p.net)}} م²</small>
          <small>الفواصل الإضافية والأطراف {{num(rollLoss[0])}} م²</small>
          <small>هوامش البلوكات ومنطقة العلامات {{num(rollLoss[1])}} م²</small>
          <small>فواصل القطع والفراغ داخل البلوكات {{num(rollLoss[2])}} م²</small>
        </details>
        <p v-if="artError" role="alert">{{artError}}</p>
        <p v-if="!pending&&o?.reason" role="alert">{{o.reason}} · ينقص {{num(o.area-o.available)}} م² · معاينة فقط</p>
        <p v-if="error" role="alert">{{error}} <button @click="restore(stable)">آخر توزيع صالح</button></p>
        <template v-if="view==='roll'||view==='review'"><h2>الخامة</h2>
        <button v-for="v in options" :key="v.token" class="qm-stock" :aria-pressed="v===o" :disabled="busy||(!!v.reason&&!v.plan&&(!machine.grid||locked))||view==='review'||v===o" @click="refresh(v)">
          <bdi>{{v.name}}</bdi><small>{{v.grade}} · {{num(v.width/10)}} سم · متاح {{num(v.available)}} م²</small>
          <small v-if="v.reason||options.length>1">{{v.reason||money(v.sale)}}</small>
        </button>
        </template>
        <fieldset v-if="view==='marks'" :disabled="busy||pending"><legend>علامات القص · Skycut V48</legend>
          <div v-if="!o.limit" class="qm-frame">
            <b>طباعة فقط</b>
            <p>أضف الديكوب لإظهار العلامات على البلوك وحساب تكلفة القص.</p>
            <button class="cl-btn primary" @click="setCut(true)">إضافة الديكوب وحساب السعر</button>
            <small>{{notice}}</small>
          </div>
          <template v-else>
          <button @click="setCut(false)">إزالة الديكوب من هذا البند</button>
          <div class="qm-frame">
            <b>هامش كل بلوك</b>
            <label>يمين ويسار · {{edgeX}} مم<input type="range" min="25" max="60" :value="edgeX" @change="changeFrame(+$event.target.value,edgeY)"></label>
            <label>أعلى وأسفل · {{edgeY}} مم<input type="range" min="25" max="60" :value="edgeY" @change="changeFrame(edgeX,+$event.target.value)"></label>
            <small>بين صفّين {{2*my}} مم على الأقل<span v-if="p.lanes"> · بين قسمين {{2*mx}} مم على الأقل</span>. قد يزيد الفراغ عند توسيط القطع.</small>
            <button @click="changeFrame(40,40)">استرجاع 40 مم</button>
          </div>
          <label><input type="checkbox" v-model="settings.hidden"> إخفاء العلامات لإضافتها في SignMaster</label>
          <template v-if="!settings.hidden">
            <label>مقاس الزاوية<select v-model.number="settings.size" @change="['left','right','top','bottom'].forEach(k=>settings[k]=Math.min(settings[k],38-settings.size))"><option :value="20">L · 20 مم</option><option :value="9">L · 9 مم</option></select></label>
            <label>السماكة {{settings.stroke}} مم<input type="range" min=".5" max="2" step=".1" v-model.number="settings.stroke"></label>
            <b>المسافة من حافة كل بلوك</b>
            <label v-for="(label,k) in {left:'يسار',right:'يمين',top:'أعلى',bottom:'أسفل'}">{{label}} · {{settings[k]}} مم<input type="range" min="5" :max="38-settings.size" v-model.number="settings[k]"></label>
          </template>
          <button @click="saveMarks">حفظ على الجهاز</button><button @click="settings=defaults()">استرجاع العلامات</button>
          <p>{{notice}}</p><small>اختبر قراءة الزوايا قبل تكرار الطباعة. الملف الموحّد يُصدّر بلا علامات.</small>
          </template>
        </fieldset>
        <fieldset v-if="view==='piece'" :disabled="busy"><legend>مقاس الملصق بالملليمتر</legend>
          <label>العرض<input type="number" min="1" v-model.number="size.w" @input="schedule('piece')"></label>
          <label>الطول<input type="number" min="1" v-model.number="size.h" @input="schedule('piece')"></label>
          <button @click="grid.rotate=!grid.rotate;grid.cols=limits.cols;grid.rows=Math.min(limits.rows,Math.floor(600/limits.cols));schedule('grid')">تدوير الشبكة 90° وملء المساحة</button>
          <details><summary>نزف التصميم وهامش الأمان</summary>
            <label>نزف التصميم لكل جانب بالملم<select v-model.number="settings.bleed"><option v-for="v in [0,.5,1,1.5,2]" :value="v">{{v}}</option></select></label>
            <label>هامش الأمان داخل القص بالملم<input type="number" min="0" max="10" v-model.number="settings.safe"></label>
            <small>ارفع صورة تشمل النزف. الخط الداخلي للمعاينة فقط.</small>
          </details>
          <small>يتغيّر مقاس كل الملصقات في البند. راجع تناسب التصميم قبل الاعتماد.</small>
        </fieldset>
        <div v-if="g && !busy && view==='piece'" class="qm-art">
          <label class="cl-btn">معاينة تصميمك<input type="file" accept="image/png,image/jpeg" @change="loadDesign" hidden></label>
          <button v-if="file" @click="clearDesign">إزالة</button>
          <small>{{fileError||file?.name||'اختر صورة بمقاس القطعة. تُحفظ مع المستند عند الاعتماد والحفظ.'}}</small>
        </div>
        <fieldset v-if="view==='block'||view==='roll'" :disabled="busy">
          <div class="qm-across" v-if="p">
            <b>تقسيم عرض اللفّة · {{num(p.roll/10)}} سم</b>
            <div dir="ltr" role="group" aria-label="عدد البلوكات عبر عرض اللفة">
              <button v-for="n in [1,2,3,4,5]" type="button" :aria-label="'تقسيم العرض إلى '+n" :aria-pressed="widths.length===n" @click="setLanes(n)">
                <span aria-hidden="true"><i v-for="k in n"></i></span>{{n}}
              </button>
            </div>
            <small>{{widths.length===1?'بلوك واحد بعرض اللفة':widths.length+' بلوكات جنبًا إلى جنب في كل صف'}}</small>
            <small v-if="notice&&view==='roll'" role="status">{{notice}}</small>
          </div>
          <details v-if="o.limit&&p" class="qm-spacing">
            <summary>فواصل البلوكات · {{p.gutterX||0}} × {{p.gutterY||0}} مم</summary>
            <div class="qm-gutters">
              <label>بين الأعمدة<input type="number" min="0" max="100" :disabled="!p.lanes" :value="p.gutterX||0" @change="changeFrame(edgeX,edgeY,+$event.target.value,p.gutterY||0)"></label>
              <label>بين الصفوف<input type="number" min="0" max="100" :value="p.gutterY||0" @change="changeFrame(edgeX,edgeY,p.gutterX||0,+$event.target.value)"></label>
            </div>
            <small>فاصل إضافي بالملم، نصفه على كل طرف بما فيه طرفا اللفّة. الهوامش والعلامات منفصلة.</small>
            <button @click="changeFrame(edgeX,edgeY,0,0)">إلغاء الفواصل الإضافية</button>
          </details>
          <template v-if="view==='roll'">
            <label v-if="widths.length===2">الفاصل من اليسار · {{num((machine.divider||.5)*p.roll/10)}} سم
              <input type="range" dir="ltr" min=".15" max=".85" step=".005" :value="machine.divider||.5" @input="machine.divider=+$event.target.value;schedule('divider')">
              <small>قالب موحّد يتسع للجانب الأضيق</small>
            </label>
            <label v-if="p">طول متاح للتجربة بالمتر<input type="number" min="0" step=".1" placeholder="اختياري" v-model.number="runLength"></label>
            <p v-if="batch">{{batch.n}} صف · {{num(batch.pieces)}} قطعة من الطلب</p>
          </template>
          <p v-if="p&&g">عرض البلوك {{widths.every(w=>w===widths[0])?num(widths[0]/10):widths.map(w=>num(w/10)).join(' + ')}} سم · الطول {{num(g.pitch/10)}} سم</p>
          <template v-if="view==='block'&&g">
            <section v-if="p.lanes&&!pending&&!error" class="qm-one">
              <b>الصف {{index+1}} · بلوك {{lane+1}} من اليسار</b>
              <small v-if="notice" role="status">{{notice}}</small>
              <label>عدد ملصقات هذا البلوك فقط
                <input class="qm-count" :key="[index,lane,laneCounts[lane]].join('-')" type="number" min="0" max="600" :value="laneCounts[lane]" @keydown.enter.prevent="$event.target.blur()" @change="if($event.target.value!=='')resizeLane(+$event.target.value);$event.target.value=laneCounts[lane]">
              </label>
              <small>اضغط Enter لتطبيق العدد. ينتقل الفارق إلى نهاية اللفّة.</small>
              <button @click="rotateLane" :disabled="!cells.length">تدوير المجموعة 90°</button>
              <button v-if="g.edited?.includes(lane)" @click="updateLanes({[lane]:null})">إلغاء تعديل هذا البلوك</button>
              <small v-if="pinned.length">{{pinned.length}} بلوك مخصّص · اختر صفًا للرجوع إليه</small>
              <button v-for="v in pinned" @click="index=v.row;chooseLane(v.lane)">صف {{v.row+1}} · بلوك {{v.lane+1}}</button>
            </section>
            <details :open="!p.lanes"><summary>عدد القطع والبلوكات</summary>
            <div class="qm-pair" :key="revision">
              <label>قطع في البلوك<input type="number" min="1" :value="laneQty" @change="fitCount(+$event.target.value)"></label>
              <label>{{p.lanes?'صفوف اللفّة':'عدد البلوكات'}}<input type="number" min="1" :value="p.groups" @change="fitCount(+$event.target.value,true)"></label>
            </div>
            <small>عدّل أحد العددين ثم اضغط Enter. يتوزّع الباقي في النهاية.</small>
            <label><input type="checkbox" v-model="locked" @change="locked?schedule('grid'):null"> تثبيت الشبكة عند تغيير الخامة أو المقاس</label></details>
          </template>
          <button v-if="compactGrid&&!locked" @click="tryCompact">جرّب فاصل 2 مم · {{compactGrid.cols}} عمود × {{compactGrid.rows}} صف · {{num(compactGrid.area)}} م²</button>
          <template v-if="view==='roll'">
          <details><summary>خيارات التوزيع</summary>
          <div class="qm-presets">
            <button v-for="v in [{name:'بلوك قصير',limit:420,mode:'fixed',n:4},{name:'متوازن',limit:0,mode:'auto',n:3},{name:'توفير الخامة',limit:0,mode:'mixed',n:2}]" :aria-pressed="!machine.grid&&machine.limit===v.limit&&machine.mode===v.mode" @click="machine.grid=null;machine.limit=v.limit;machine.mode=v.mode;refresh()">
              <span class="qm-symbol"><i v-for="i in v.n"></i></span>{{v.name}}</button>
          </div>
          </details>
          <details v-if="choices.length" class="ns-advice"><summary>اقتراحات توش برينت · {{choices[0].mode}} الأقل تكلفة</summary>
            <p>مقارنة البدائل التي يكفيها المخزون</p>
            <button v-for="v in choices" type="button" @click="useChoice(v)">{{v.mode}} · {{money(v.cost)}} · {{duration(v.hours)}} · {{num(v.area)}} م²</button>
            <button v-if="choices.length>1" type="button" @click="consult" :disabled="thinking">استشارة النموذج · قد تطبّق رسوم</button><p>{{advice}}</p>
          </details>
          </template>
          <details v-if="view==='block'"><summary>الصفوف والأعمدة والفواصل</summary>
            <small>تعديل القيم يطبّق شبكة منتظمة بدل التوزيع المختلط. حتى {{limits.cols}} عمود و{{limits.rows}} صف.</small>
            <div class="qm-grid">
              <label>أعمدة<input type="number" min="1" v-model.number="grid.cols" @input="schedule('grid')"></label>
              <label>صفوف<input type="number" min="1" v-model.number="grid.rows" @input="schedule('grid')"></label>
              <label>فاصل مم<input inputmode="decimal" dir="ltr" :value="gapDraft.gap??grid.gap" @blur="delete gapDraft.gap" @input="changeGap('gap',$event.target.value)" @keydown.enter.prevent="$event.target.blur()" @keydown.esc.stop="restore(stable);$event.target.value=grid.gap"></label>
            </div>
            <div class="qm-actions"><button v-for="d in [-.1,.1]" @click="changeGap('gap',+(grid.gap+d).toFixed(2))" dir="ltr">{{d>0?'+0.1':'−0.1'}}</button>
            <button @click="changeGap('gap',3)">استرجاع 3 مم</button></div>
            <label><input type="checkbox" :checked="grid.gapY==null" @change="grid.gapY=$event.target.checked?undefined:grid.gap;schedule('grid')"> نفس الفاصل للصفوف والأعمدة</label>
            <label v-if="grid.gapY!=null">فاصل الصفوف بالملم<input inputmode="decimal" dir="ltr" :value="gapDraft.gapY??grid.gapY" @blur="delete gapDraft.gapY" @input="changeGap('gapY',$event.target.value)"></label>
            <label><input type="checkbox" v-model="grid.rotate" @change="schedule('grid')"> تدوير الشبكة</label>
            <button @click="grid.cols=limits.cols;grid.rows=Math.min(limits.rows,Math.floor(600/limits.cols));schedule('grid')">ملء المساحة المتاحة</button>
            <button @click="machine.grid=null;refresh()">توزيع تلقائي</button>
            <small>حتى 600 موضع. اختر متوازن للرجوع للتوزيع التلقائي.</small>
          </details>
          <details v-if="view==='block'"><summary>طول البلوك</summary>
          <button v-for="v in [['auto','تلقائي'],['fixed','قالب ثابت'],['mixed','أقل سحب']]" :aria-pressed="machine.mode===v[0]" @click="machine.mode=v[0];machine.grid=null;refresh()">{{v[1]}}</button>
          <small v-if="o?.limit">الحد الحالي {{o.limit/10}} سم مع الهوامش</small>
          <small v-if="o?.selected==='يدوي'">تغيير الخامة أو إعدادات التوزيع يعيد التخطيط التلقائي.</small>
          <label>أقصى طول للبلوك مع الهوامش
            <select v-model.number="machine.limit" @change="machine.grid?schedule('grid'):refresh()"><option :value="0">تلقائي</option><option v-for="n in [...new Set([360,420,480,540,660,machine.limit].filter(Boolean))]" :value="n">{{n/10}} سم</option></select>
          </label>

          </details><details v-if="view==='roll'"><summary>إعدادات الطابعة</summary>
            <label>أقصى عرض للتغذية بالملليمتر<input type="number" min="100" max="10000" placeholder="غير محدّد" v-model.number="machine.printer" @input="error='اضغط تحديث العرض لتطبيقه'"></label>
            <button @click="refresh()">تحديث العرض</button>
          <small>ينطبق عرض الطابعة على جميع بنود اللفّات في الطلب.</small></details>
        </fieldset>
        <div v-if="view==='review' && p" class="qm-check">
          <p v-if="notice" role="alert">{{notice}}</p>
          <p v-if="o.limit">{{settings.hidden?'إضافة العلامات في SignMaster':'علامات L بطول '+settings.size+' مم'}} · نزف {{settings.bleed}} مم</p>
          <h2>مراجعة اللفّة</h2>
          <p>{{valid?'✓ العدد والهوامش والرصيد متوافقة':'راجع الأبعاد والرصيد قبل الاعتماد'}}</p>
          <p v-if="o.open_length!=null">المفتوح {{num(o.open_length)}} م · {{p.length<=o.open_length?'يكفي الطلب':'تحتاج لفّة أخرى'}}</p>
          <p>المسحوب {{num(p.area)}} م² من {{num(o.available)}} م²</p>
          <p v-if="g">الفاصل {{gap}} × {{gapY}} مم · {{p.patterns.length}} قالب</p>
          <p v-if="!machine.printer">تحقّق من عرض تغذية الطابعة.</p>
          <p v-if="!preview">المعاينة بلا تصميم الزبون. التصدير للمعايرة.</p>
          <p v-if="o.limit">جرّب قراءة العلامات على بلوك واحد قبل التكرار.</p>
          <label><input type="checkbox" v-model="confirmed"> راجعت الخامة وتوزيع البلوكات</label>
          <button class="cl-btn primary" :disabled="!confirmed||!valid||busy||!!error" @click="apply">{{context.saved?'حفظ نسخة جديدة':context.studioRoll?'فتح مسودة عرض السعر':'اعتماد والعودة'}}</button>
        </div>
      </aside>
      <div class="qm-stage">
        <p v-if="busy||pending" role="status" class="qm-wait">جارٍ التحديث…</p>

        <div v-if="!p"><h2>{{options.some(x=>!x.reason)?'اختر خامة لمعاينة المونتاج':'تعذّر تنفيذ التوزيع الحالي'}}</h2>
          <p>{{options[0]?.reason||r.answer}}</p><p v-if="options[0]?.area">المطلوب {{num(options[0].area)}} م² · المتاح {{num(options[0].available)}} م²</p>
          <button class="cl-btn" @click="machine.grid=null;machine.frame=null;machine.limit=0;machine.mode='auto';machine.split=null;machine.piece=null;machine.printer='';refresh()">العودة للإعدادات التلقائية</button>
        </div>
        <template v-else>

          <h2 v-if="view==='review'">المونتاج النهائي على خامة عرضها {{num(p.roll/1000)}} م</h2>
          <section v-if="view==='roll'" class="qm-smart">
            <div class="qm-command">
              <b>المونتاج الذكي</b>
              <input v-model="assistantText" aria-label="تعديل سريع" placeholder="مثال  قسم على 2 بطول 40 سم" @keydown.enter.prevent="smartRequest">
              <button :disabled="busy||!assistantText.trim()" @click="smartRequest">معاينة الطلب</button>
            </div>
            <div class="qm-choices" v-if="choices.length">
              <button v-for="v in choices" :disabled="pending||busy" :aria-pressed="o.selected===v.mode" @click="useChoice(v)">
                <b>{{v.key==='short'?'بلوك قصير للقص':v.key==='repeat'?'قالب سهل التكرار':'أقل سحب للخامة'}}</b>
                <span>{{num(v.area)}} م² · {{duration(v.hours)}}</span>
                <span>تكلفة {{money(v.cost)}}</span>
                <small v-if="v===choices[0]">الأقل تكلفة بين البدائل</small>
              </button>
            </div>
            <button v-else-if="machine.grid" @click="machine.grid=null;locked=false;refresh()">مقارنة التوزيعات التلقائية</button>
          </section>
          <div v-if="view==='roll'||view==='review'" class="qm-paper">
            <div class="qm-width">↔ عرض اللفّة {{num(p.roll/10)}} سم</div>
            <div class="qm-feed">↓ اتجاه السحب · {{index===0?'بداية اللفّة':'البلوك '+(index+1)}}</div>
            <div class="qm-sheet">
              <button v-for="v in rollRows" :key="v.i" type="button" :aria-label="'عرض البلوك '+(v.i+1)" :class="{current:index===v.i}" @click="index=v.i;switchView('block')">
                <span>{{v.i+1}} · {{v.count}} قطعة</span>
            <svg :viewBox="'0 0 '+p.roll+' '+v.g.pitch" :style="{width:(100)+'%'}" role="img" aria-label="مواضع الملصقات وعلامات التسجيل">
              <rect :width="p.roll" :height="v.g.pitch" fill="white"/><line v-for="cutX in breaks" :x1="cutX" :x2="cutX" y1="0" :y2="v.g.pitch" stroke="#d97706" stroke-width="2" stroke-dasharray="6 4"/>
              <polygon v-if="o.limit" v-for="pts in marks(p.roll,v.g.pitch,p.lanes,settings,widths,p)" :points="pts.join(' ')" fill="black"/>
              <g v-for="(b,z) in v.tiles" :transform="'translate('+b.x+' '+b.y+')'">
                <defs><pattern :id="uid+'r'+v.i+'-'+z" patternUnits="userSpaceOnUse" :width="b.w+gap" :height="b.h+gapY"><image v-if="preview" :href="preview" preserveAspectRatio="none" :width="landscape===(b.w>b.h)?b.w:b.h" :height="landscape===(b.w>b.h)?b.h:b.w" :transform="landscape===(b.w>b.h)?'':'translate('+b.w+' 0) rotate(90)'"/>
                <rect v-else :width="b.w" :height="b.h" :fill="b.w>b.h?'#126599':'#0f806d'"/></pattern></defs>
                <rect :width="b.across" :height="b.along" :fill="'url(#'+uid+'r'+v.i+'-'+z+')'"><title>{{b.cols}} × {{b.rows}} · {{b.w}} × {{b.h}} مم</title></rect>
              </g>
              </svg></button>
            </div>
            <div class="qm-feed">{{rollRows.at(-1).i===p.groups-1?'نهاية الطلب':'↓ يتبقى '+(p.groups-rollRows.at(-1).i-1)+' بلوك'}}</div>
            <small>اضغط على أي بلوك لفتحه. {{num(p.unused)}} م² خارج القطع.</small>
          </div>
          <div v-if="view==='piece'" class="qm-piece">
            <h2>قطعة واحدة · {{blocks[0].w}} × {{blocks[0].h}} مم</h2>
            <svg :viewBox="[-settings.bleed,-settings.bleed,blocks[0].w+2*settings.bleed,blocks[0].h+2*settings.bleed].join(' ')">
              <g v-for="b in blocks.slice(0,1)">
                <g :transform="'translate('+(-settings.bleed)+' '+(-settings.bleed)+')'">
                  <image v-if="preview" :href="preview" :width="(landscape===(b.w>b.h)?b.w:b.h)+2*settings.bleed" :height="(landscape===(b.w>b.h)?b.h:b.w)+2*settings.bleed" :transform="landscape===(b.w>b.h)?'':'translate('+(b.w+2*settings.bleed)+' 0) rotate(90)'"/>
                </g>
                <rect :width="b.w" :height="b.h" :fill="preview?'none':'#d2eee8'" stroke="#096e60" stroke-width=".4" stroke-dasharray="1"/>
                <rect v-if="settings.safe>0&&2*settings.safe<Math.min(b.w,b.h)" :x="settings.safe" :y="settings.safe" :width="b.w-2*settings.safe" :height="b.h-2*settings.safe" fill="none" stroke="#ba5200" stroke-width=".25"/>
              </g>
            </svg>
            <p>الخط المتقطع يبيّن محيط القص.</p>
          </div>
          <template v-if="view!=='piece'">
          <div v-if="view==='block'" class="qm-edit-bar">
          <div class="qm-tools">
            <button v-if="(p.lanes||gap===gapY)&&!pending&&!error" class="cl-btn" :aria-pressed="editMode" @click="editMode=!editMode;picked=-1">{{editMode?'إنهاء التحرير':'تحريك وتدوير'}}</button>
            <button v-if="p.lanes&&editMode" :aria-pressed="moveAll" @click="moveAll=!moveAll;picked=-1">{{moveAll?'العودة لسحب قطعة':'سحب المجموعة'}}</button>
            <button v-if="editMode&&(!p.lanes||!moveAll)" :disabled="!cells[picked]||cells[picked].w===cells[picked].h" @click="rotate">تدوير 90°</button>
            <template v-if="!p.lanes">
            <button v-if="editMode && g.count>1" @click="split">فصل البلوك الحالي</button>
            <button v-if="editMode && spans.length>1" :disabled="!run" @click="moveRun(run,run-1)">تقديم المجموعة</button>
            <button v-if="editMode && spans.length>1" :disabled="run===spans.length-1" @click="moveRun(run,run+1)">تأخير المجموعة</button>
            <button v-if="editMode" :disabled="!undoStack.length" @click="undo">تراجع</button>
            <button v-if="editMode" :disabled="!redoStack.length" @click="redo">إعادة</button>
            <button v-if="editMode && o.selected==='يدوي'" @click="commitRuns(null)">استعادة التلقائي</button>
            </template>
          </div>
          <small v-if="p.lanes">اختر بلوكًا من الرسم واسحب الملصق داخله. اسحب عنوان البلوك فوق عنوان آخر لتبديل المحتوى.</small>
          <small v-else-if="editMode">اسحب القطعة أو اخترها للتدوير. التعديل يشمل {{g.count}} بلوك. افصل بلوكًا لتجربته وحده. اسحب مجموعات الشريط لتبديل ترتيبها.</small>
          </div>
          <div v-if="editMode&&spans.length>1" class="qm-strip" dir="ltr">
            <button v-for="(s,k) in spans" :draggable="editMode&&!p.lanes" @dragstart="shift=k" @dragover.prevent @drop.prevent="editMode && !p.lanes && moveRun(shift,k)" :style="{flexGrow:s.g.count*s.g.pitch,'--step':(100/s.g.count)+'%'}" :aria-pressed="index>=s.start && index<s.end" @click="pickBlock($event,s)" :title="'البلوكات '+(s.start+1)+' – '+s.end">
              {{s.start+1}}<span v-if="s.end>s.start+1"> – {{s.end}}</span>
            </button>
          </div>
          <label v-if="p.groups>1" class="qm-slide">{{p.lanes?"اختيار الصف":"اختيار البلوك"}}<input type="range" dir="ltr" min="0" :max="p.groups-1" v-model.number="index" :disabled="busy||pending" @input="picked=-1;drag=null;notice=''"> <bdi>{{index+1}} / {{p.groups}}</bdi></label>
          <template v-if="view==='block'||view==='marks'">
          <header>
            <h2>{{p.lanes?"الصف":"البلوك"}} {{index+1}} · {{used}} قطعة</h2>
            <button v-if="o.limit&&!pending&&!error&&!artError" class="cl-btn primary" @click="showExport">{{p.lanes?'خيارات التصدير':'تصدير هذا البلوك'}}</button>
            <button @click="zoom=Math.max(1,zoom-0.5)" :disabled="zoom<=1" aria-label="تصغير">−</button>
            <button @click="zoom=1">{{zoom*100}}٪</button>
            <button @click="zoom=Math.min(4,zoom+0.5)" :disabled="zoom>=4" aria-label="تكبير">+</button>
          </header>
          <div v-if="p.lanes" class="qm-lane-labels" dir="ltr">
            <button v-for="(w,i) in widths" dir="rtl" :style="{flex:w}" :aria-pressed="lane===i"
              :disabled="busy||pending||!!error" :draggable="view==='block'" @dragstart="dragLane=i;$event.dataTransfer.setData('text/plain',String(i))"
              @dragover.prevent @drop.prevent="swapLanes(i)" @dragend="dragLane=null" @click="chooseLane(i)">
              <b>بلوك {{i+1}} · {{laneCounts[i]}} قطعة</b>
              <small>{{num(w/10)}} × {{num(g.pitch/10)}} سم {{g.edited?.includes(i)?' · مخصّص':''}}</small>
            </button>
          </div>
          <p>عرض اللفة {{num(p.roll/10)}} سم × الطول {{num(g.pitch/10)}} سم مع الهوامش<span v-if="g.count>1"> · يتكرر {{g.count}} مرة</span></p>
          <div class="qm-view" dir="ltr">
            <svg :viewBox="'0 0 '+p.roll+' '+g.pitch" :style="{width:(zoom*100)+'%'}" role="img" aria-label="مواضع الملصقات وعلامات التسجيل">
              <rect :width="p.roll" :height="g.pitch" fill="white"/><line v-for="cutX in breaks" :x1="cutX" :x2="cutX" y1="0" :y2="g.pitch" stroke="#d97706" stroke-width="2" stroke-dasharray="6 4"/>
              <polygon v-if="o.limit" v-for="pts in marks(p.roll,g.pitch,p.lanes,settings,widths,p)" :points="pts.join(' ')" fill="black"/>
              <g v-for="(b,z) in blocks" :transform="'translate('+b.x+' '+b.y+')'">
                <defs><pattern :id="uid+z" patternUnits="userSpaceOnUse" :width="b.w+gap" :height="b.h+gapY"><image v-if="preview" :href="preview" preserveAspectRatio="none" :width="landscape===(b.w>b.h)?b.w:b.h" :height="landscape===(b.w>b.h)?b.h:b.w" :transform="landscape===(b.w>b.h)?'':'translate('+b.w+' 0) rotate(90)'"/>
                <rect v-else :width="b.w" :height="b.h" :fill="b.w>b.h?'#126599':'#0f806d'"/></pattern></defs>
                <rect :width="b.across" :height="b.along" :fill="'url(#'+uid+z+')'"><title>{{b.cols}} × {{b.rows}} · {{b.w}} × {{b.h}} مم</title></rect>
              </g>
              <g v-if="p.lanes&&view==='block'&&!busy&&!error&&!pending">
                <rect v-for="(w,i) in widths" :x="i?breaks[i-1]:0" :width="w" :height="g.pitch"
                  :fill="i===lane?'transparent':'#e3edf347'" :stroke="i===lane?'#087867':'none'" stroke-width="4"
                  style="cursor:pointer" @pointerdown="chooseLane(i)"/>
              </g>
              <g v-if="editMode&&!pending&&!error">
                <rect v-for="(b,z) in cells.slice(0,used)" :key="z" class="qm-handle" :class="{active:picked===z}"
                  :x="b.x" :y="b.y" :width="b.w" :height="b.h"
                  :transform="(picked===z||(p.lanes&&moveAll))&&drag?'translate('+drag.dx+' '+drag.dy+')':null"
                  @pointerdown.prevent="startMove($event,z)" @pointermove="moving" @pointerup="drop" @pointercancel="drag=null"/>
              </g>
            </svg>
          </div>
          <div v-if="editMode && cells[picked] && (!p.lanes||!moveAll)" class="qm-tools">
            <button @click="align">محاذاة لأقرب حافة</button>
            <b>القطعة {{picked+1}} · تحريك 1 مم</b>
            <button v-for="d in [[1,0,'→'],[-1,0,'←'],[0,-1,'↑'],[0,1,'↓']]" @click="nudge(d[0],d[1])">{{d[2]}}</button>
            <span>من اليسار {{cells[picked].x}} مم · من الأعلى {{cells[picked].y}} مم</span>
          </div>
          <small v-if="editMode && !cells.length && used && (!p.lanes||laneCounts[lane])">تحرير القطع متاح حتى 600 قطعة في القالب.</small>
          <p class="qm-note" v-if="notice&&!p.lanes" role="status">{{notice}}</p>
          <details v-if="!g.manual"><summary>توزيع القطع داخل البلوك</summary><div class="qm-legend"><span v-for="b in blocks" :style="{borderColor:b.w>b.h?'#126599':'#0f806d'}">{{b.cols}} عمود × {{b.rows}} صف · <bdi>{{b.w}} × {{b.h}}</bdi> مم</span></div></details>
          <p v-if="o.limit&&!settings.hidden">الزوايا السوداء علامات تجريبية. اختبر بلوكًا واحدًا قبل تكرار الطباعة.</p>
          </template>
          <BlockExport :selected="view==='block'&&p.lanes&&laneCounts[lane]?lane+1:0" :design="file" v-if="o.limit&&!pending&&!error&&!artError" :key="(p.lanes||1)+o.token+'-'+index+'-'+used" :plan="outputPlan" :group="g" :qty="used" :index="index"/>
          </template>
          <details v-if="!pending"><summary>مقارنة التوزيعات والوقت</summary>
          <div class="qc-compare">
                          <table><caption>مقارنة قبل التفاوض · المظلّل هو المختار</caption>
                            <thead><tr><th>التوزيع</th><th>أطول بلوك مم</th><th>البلوكات</th><th>تبديلات</th><th>الوقت</th><th>سحب م²</th><th>خارج القطع م²</th><th>التكلفة دج</th><th>البيع دج</th></tr></thead>
                            <tbody><tr v-for="v in o.comparisons" :class="{best:v.mode===o.selected}">
                              <th>{{v.mode}} {{v.fits?'':'· الرصيد لا يكفي'}}</th><td>{{v.max_pitch}}</td><td>{{v.groups}}</td><td>{{v.changes}}</td><td>{{duration(v.hours)}}</td>
                              <td>{{num(v.area)}}</td><td>{{num(v.unused)}}</td><td>{{num(v.cost)}}</td><td>{{num(v.sale)}}</td>
                            </tr></tbody>
                          </table>
                        </div>
</details>
          <details v-if="!pending" class="qc-option"><summary>تفاصيل التكلفة والهدر</summary>
            <div>تقييم الخامة {{num(o.rate)}} دج/م² · الفاصل {{gap}} × {{gapY}} مم · هامش الجانب {{mx}} مم والطرف {{my}} مم</div>
            <template v-for="p in [o.plan]">
          <div>المجموع {{p.slots}} موضع · {{p.slots===row.qty?'كل المواضع مستخدمة':'اترك '+(p.slots-row.qty)+' فارغًا في آخر مجموعة'}}</div>
                        <div>المسحوب <bdi>{{num(p.length)}} × {{num(p.roll/1000)}} = {{num(p.area)}}</bdi> م²</div>
                        <div>صافي القطع {{num(p.net)}} م² · خارج القطع {{num(p.unused)}} م² · استغلال {{num(p.utilization)}}٪</div>
                        <div>المتبقي النظري {{num(o.available-p.area)}} م² · تحقّق من طول اللفّة المتصل قبل الطباعة.</div>
                        <div>مسار القص {{num(p.cut_m)}} م · عدد المجموعات {{p.groups}}</div>
                      </template>
                      <template v-for="c in [o.parts]">
                        <dl>
                          <dt>الخامة حسب تقييم المخزون</dt><dd>{{money(c.material)}}</dd>
                          <dt>حبر {{num(c.ink_ml)}} مل × {{num(c.ink_rate)}} دج</dt><dd>{{money(c.ink)}}</dd>
                          <dt>الطباعة {{num(c.print_hours)}} سا × 500 دج</dt><dd>{{money(c.printing)}}</dd>
                          <dt>القص {{num(c.cut_hours)}} سا × 350 دج</dt><dd>{{money(c.cutting)}}</dd>
                          <dt>أجور عاملين مع نصف ساعة تجهيز</dt><dd>{{money(c.labour)}}</dd>
                          <dt>تشغيل {{c.overhead}}٪ من الخامة والحبر {{c.default_overhead?'(افتراضي)':''}}</dt><dd>{{money(c.operating)}}</dd>
                          <dt>احتياطي 15٪</dt><dd>{{money(c.reserve)}}</dd>
                          <dt v-if="o.extra">إضافات</dt><dd v-if="o.extra">{{money(o.extra)}}</dd>
                          <dt>التكلفة الكاملة المقدّرة</dt><dd>{{money(o.cost)}}</dd>
                        </dl>
                        <small>فرضيات الحساب · حبر {{c.density??6.6}} مل/م² مسحوب · طباعة {{c.speed}} م²/سا · أجور 625 دج/سا · القص العادي 100 مم/ث + ثانية للقطعة ودقيقتان للمجموعة.</small>
                        <div>سعر القطعة قبل التفاوض {{money(o.sale/row.qty)}} × {{row.qty}} = {{money(o.sale)}}</div>
                        <div>هامش مستهدف {{row.margin??o.margin}}٪ من البيع · نقرّب سعر القطعة للأعلى إلى السنتيم ثم نضرب في العدد.</div>
                        <b v-if="row.chosen===o.token && row.total">الربح المتوقع {{money(row.total-o.cost)}} · الهامش {{((1-o.cost/row.total)*100).toFixed(2)}}٪</b>
                      </template>
</details>
        </template>
      </div>
    </div>
  </section>`
};
