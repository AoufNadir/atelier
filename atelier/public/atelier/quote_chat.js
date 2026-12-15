const {BlockExport,marks}=await import(`./skycut.js${new URL(import.meta.url).search}`);
export function makeQuoteChat(api, draft, back, canOrder) {
  return {
    components:{BlockExport},
    props:{workshop:Boolean,embedded:Boolean},
    emits:["open","apply","close"],
    data:()=>({machine:{mode:"auto",limit:0,printer:""},turns:[],applied:null,input:"",busy:false,configured:false,online:false,model:"",error:"",canOrder}),
    computed:{
      latestQuote(){return this.turns.filter(t=>!t.reply?.sections && !t.reply?.retry).at(-1)?.reply;},
      tokens(){return this.turns.reduce((sum,t)=>sum+(t.reply?.usage?.total_tokens||0),0);},
    },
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
      reset(){this.turns=[];this.input="";this.error="";this.$refs.box.focus();},
      scroll(){this.$nextTick(()=>{const log=this.$refs.log;if(log)log.scrollTop=log.scrollHeight;});},
      choose(index,option,bundle){
        const prefix=bundle?"البند "+(index+1)+" ":"";
        this.send(prefix+"اختيار الخامة "+option.token,prefix+"اعتمد "+option.name);
      },
      duration(h){const m=Math.round(h*60);return Math.floor(m/60)+" س "+m%60+" د";},
      async recalc(){
        if(this.busy||!this.latestQuote)return;
        this.busy=true;this.error="";
        try{
          const messages=this.turns.filter(t=>!t.reply?.retry&&!t.reply?.sections&&!t.review).map(t=>t.reply?.normalized||t.command||t.text);
          const reply=await api("quote_chat",{messages,online:0,machine:this.machine},true);
          this.turns.push({text:"مراجعة إعدادات المونتاج",review:true,reply});
        }catch(e){this.error=e.message;}
        finally{this.busy=false;this.scroll();}
      },
      num(n){return Number(n).toLocaleString("en-US",{maximumFractionDigits:5});},
      async send(command,label){

        const text=label||this.input.trim();
        if(!text || this.busy)return;
        this.busy=true;this.error="";this.input="";
        this.turns.push({text,command:label?command:null});this.scroll();
        try{
          const r=await api("quote_chat",{context:this.turns.at(-2)?.reply?.context||"",machine:this.machine,messages:this.turns.filter(t=>!t.reply?.retry&&!t.reply?.sections&&!t.review).map(t=>t.reply?.normalized||t.command||t.text),online:Number(this.online)},true);
          this.turns.at(-1).reply=r;
          if(r.fallback)this.error="تعذّر تأكيد فهم النموذج. راجع البنود قبل المتابعة.";
        }catch(e){this.turns.pop();this.input=text;this.error=e.message;}
        finally{this.busy=false;this.scroll();this.$nextTick(()=>this.$refs.box?.focus());}
      },
      money(n){return n.toLocaleString("en-US",{maximumFractionDigits:2})+" دج";}
    },
    template:`
    <section class="qc" dir="rtl" :role="embedded?'dialog':undefined" :aria-modal="embedded||undefined" aria-label="الدردشة">
      <header><button class="cl-btn" @click="embedded?$emit('close'):back()">{{embedded?'العودة للنموذج':'رجوع'}}</button><h1>{{workshop?'مساعد نسق':'دردشة الدوفي'}}</h1>
        <button class="cl-btn" :disabled="busy" @click="reset">طلب جديد</button></header>
      <div class="qc-log" role="log" ref="log">
        <div v-if="!turns.length" class="qc-start">
          <h2>{{workshop?'وش حاب تعرف على الورشة؟':'وش طلب الزبون؟'}}</h2>
          <div v-if="workshop">
            <button v-for="q in ['ملخص الورشة هذا الشهر','واش لازم نشري؟','طلبات التسليم','شكون مازال ما خلصنيش؟','قارن واش ربحت هذا الشهر','رتب الأولويات']" @click="input=q;send()">{{q}}</button>
          </div>
          <p>اكتب الطلب بكلامك. نعطيك سعر البيع، وإذا نقصت معلومة نسقسيك عليها.</p>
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
              <div v-if="!r.items">{{r.title}} · العدد {{r.qty}} <span v-if="r.qty>1">· حوالي {{money(r.unit)}} للواحدة</span></div>
            </template>
            <div v-if="r.items" class="qc-items">
              <div v-for="(item,j) in r.items" :key="j">
                <span>{{j+1}}. {{item.title}} <small v-if="item.qty">العدد {{item.qty}}</small></span>
                <b>{{item.total ? money(item.total) : "بانتظار الرد"}}</b>
                <button v-if="i===turns.length-1 && !busy" class="cl-btn" @click="input='البند '+(j+1)+' ';$refs.box.focus()">تعديل</button>
              </div>
            </div>
            <p v-if="!r.sections">{{r.answer}}</p>
            <template v-for="(row,j) in (r.items||[r])" :key="j">
              <details v-if="row.costBasis && !row.options?.length" class="qc-audit">
                <summary>مراجعة حساب {{row.title}}</summary>
                <div>التكلفة {{money(row.costBasis)}} · العدد {{row.qty}} · السعر {{money(row.total)}}</div>
                <div>الربح المتوقع {{money(row.total-row.costBasis)}} · الهامش {{((1-row.costBasis/row.total)*100).toFixed(2)}}٪</div>
                <small v-if="row.estimated && row.title.startsWith('تصميم')">تقدير لكل تصميم · {{row.title.includes('بسيط')?2:6}} سا × 312.50 دج مع التشغيل واحتياطي 15٪</small>
              </details>
              <section v-if="row.options?.length" class="qc-audit">
                <h3>{{r.items?'البند '+(j+1)+' · ':''}}{{row.chosen?(row.explicit?'الخامة المختارة':'الخامة الوحيدة المتاحة'):'قارن الخامات واختر واحدة'}}</h3>
                <p v-if="row.options.length>1">مرتبة حسب تكلفة الطلب قبل التفاوض. راجع النوع والتشطيب قبل الاختيار.</p>
                <div v-for="o in row.options" :key="o.code" class="qc-option" :class="{picked:o.token===row.chosen}">
                  <bdi>{{o.name}}</bdi> <small>{{o.grade||'تصنيف الطباعة غير مسجّل'}} · {{o.code}}</small>
                  <div>العرض {{num(o.width)}} مم · المتاح {{num(o.available)}} م² · {{o.rate?num(o.rate)+' دج/م²':'دون تقييم'}}</div>
                  <div v-if="o.area">السحب {{num(o.length)}} م · {{num(o.area)}} م²</div>
                  <div v-if="o.open_length!=null">طول اللفّة المفتوحة حاليًا {{num(o.open_length)}} م <b v-if="o.length>o.open_length">· تحتاج لفّة أخرى</b><b v-else-if="o.length && o.open_length-o.length<1"> · المتبقي أقل من متر، تحقّق من مساحة التغذية والتجربة.</b></div>
                  <b v-if="o.reason">{{o.reason}}</b>
                  <template v-else>
                    <div v-if="o.limit" class="qc-machine-result">
                      <b>Skycut V48 · {{o.selected}} · {{o.plan.groups}} بلوك</b>
                      <div>حد البلوك شامل الهوامش {{o.limit}} مم · {{o.printer?'تغذية الطابعة حتى '+o.printer+' مم':'عرض تغذية LOCOR غير مؤكّد'}}</div>
                      <small>جرّب بلوكًا واحدًا بعلامات مستقلة. افحص أول وآخر صف على الجانبين قبل التكرار. عند الانحراف قلّل الطول وراجع المعايرة والعلامات الوسيطة في SignMaster.</small>
                    </div>
                    <div>التكلفة {{money(o.cost)}} · البيع المقترح {{money(o.sale)}}</div>
                    <button type="button" class="cl-btn" v-if="r===latestQuote && o.token!==row.chosen" :disabled="busy" @click="choose(j,o,!!r.items)">اختيار وإعادة الحساب</button>
                    <details :open="!row.chosen && row.options.length===1">
                      <summary>المونتاج والمساحة وتفاصيل السعر</summary>
                      <template v-for="p in [o.plan]">
                        <div class="qc-compare">
                          <table><caption>مقارنة قبل التفاوض · المظلّل هو المختار</caption>
                            <thead><tr><th>التوزيع</th><th>أطول بلوك مم</th><th>البلوكات</th><th>تبديلات</th><th>الوقت</th><th>سحب م²</th><th>خارج القطع م²</th><th>التكلفة دج</th><th>البيع دج</th></tr></thead>
                            <tbody><tr v-for="v in o.comparisons" :class="{best:v.mode===o.selected}">
                              <th>{{v.mode}} {{v.fits?'':'· الرصيد لا يكفي'}}</th><td>{{v.max_pitch}}</td><td>{{v.groups}}</td><td>{{v.changes}}</td><td>{{duration(v.hours)}}</td>
                              <td>{{num(v.area)}}</td><td>{{num(v.unused)}}</td><td>{{num(v.cost)}}</td><td>{{num(v.sale)}}</td>
                            </tr></tbody>
                          </table>
                        </div>
                        <p>الفاصل 3 مم · هامش جانبي 40 مم على الأقل · 40 مم قبل كل مجموعة وبعدها · حد الطباعة {{(o.limit||660)-80}} مم.</p>
                        <small v-if="o.limit">المرجع الطويل للمقارنة فقط عند تجاوز الحد. حدّ التغذية المفترض للقاطعة 1350 مم وعرض القص بالكاميرا 1200 مم. الوقت يشمل نصف ساعة تجهيز والطباعة والقص بالتتابع. تُضاف 5 دقائق لكل تبديل أو تعديل للأخيرة. العلامات المعروضة تجريبية.</small>
                        <section v-for="(g,k) in p.patterns" :key="k">
                          <b>{{g.mode}} · {{g.count}} × {{g.size}} موضع · طول المجموعة {{g.pitch}} مم</b>
                          <svg class="qc-plan" :viewBox="'0 0 '+p.roll+' '+g.pitch" role="img" aria-label="توزيع القطع في المجموعة">
                            <rect :width="p.roll" :height="g.pitch" fill="#dbe9ef"/>
                            <polygon v-if="o.limit" v-for="pts in marks(p.roll,g.pitch)" :points="pts.join(' ')" fill="black"/>
                            <g v-for="(b,z) in g.blocks" :key="z" :transform="'translate('+b.x+' '+b.y+')'">
                              <defs><pattern :id="['tiles',i,j,o.token,k,z].join('-')" patternUnits="userSpaceOnUse" :width="b.w+3" :height="b.h+3">
                                <rect :width="b.w" :height="b.h" :fill="b.w>b.h?'#08688a':'#08765d'"/>
                              </pattern></defs>
                              <rect :width="b.across" :height="b.along" :fill="'url(#'+['tiles',i,j,o.token,k,z].join('-')+')'"/>
                            </g>
                          </svg>
                          <BlockExport v-if="o.limit" :plan="p" :group="g" :qty="row.qty" :index="k"/>
                          <details><summary>تفاصيل المناطق · {{g.blocks.length}}</summary>
                            <div v-for="(b,z) in g.blocks">{{z+1}}. {{b.cols}} عمود × {{b.rows}} صف · <bdi>{{b.w}} × {{b.h}}</bdi> مم · من اليسار {{num(b.x)}} ومن الأعلى {{num(b.y)}} مم</div>
                          </details>
                        </section>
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
                        <small>فرضيات الحساب · حبر 6.6 مل/م² مسحوب · طباعة {{c.speed}} م²/سا · أجور 625 دج/سا · القص العادي 100 مم/ث + ثانية للقطعة ودقيقتان للمجموعة.</small>
                        <div>سعر القطعة قبل التفاوض {{money(o.sale/row.qty)}} × {{row.qty}} = {{money(o.sale)}}</div>
                        <div>هامش مستهدف {{row.margin??o.margin}}٪ من البيع · نقرّب سعر القطعة للأعلى إلى السنتيم ثم نضرب في العدد.</div>
                        <b v-if="row.chosen===o.token && row.total">الربح المتوقع {{money(row.total-o.cost)}} · الهامش {{((1-o.cost/row.total)*100).toFixed(2)}}٪</b>
                      </template>
                    </details>
                  </template>
                </div>
              </section>
            </template>
            <button v-if="r.prompt && i===turns.length-1" class="cl-btn primary" @click="input=r.prompt;$refs.box.focus()">{{r.prompt.includes('باقي')?'إضافة باقي المصاريف':'إدخال التكلفة الكاملة'}}</button>
            <button class="cl-btn primary" v-if="r.total && !r.blocked && r===latestQuote && !busy && canOrder()" :disabled="applied===r" @click="transfer(r)">{{embedded?(applied===r?'تمت الإضافة':'إضافة البنود للنموذج'):'مراجعة الدوفي'}}</button>
            <small>{{r.model ? "فهم الطلب عبر "+r.model : "تحليل محلي"}} · {{r.usage ? (r.usage.total_tokens ?? "غير متاح") : 0}} توكن</small>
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
        <details class="qc-machine" v-if="!workshop || latestQuote">
          <summary>إعدادات الطابعة والديكوب · {{machine.limit||'تلقائي'}} {{machine.limit?'مم':''}}</summary>
          <div>
            <label>حد تغذية الطابعة بالملليمتر<input class="input" type="number" min="100" max="10000" placeholder="غير محدد" v-model.number="machine.printer"></label>
            <label>طول البلوك مع الهوامش<select class="input" v-model.number="machine.limit"><option :value="0">تلقائي · 480 للصغير</option><option v-for="n in [360,420,480,540,660]" :value="n">{{n}} مم</option></select></label>
            <label>طريقة التنفيذ<select class="input" v-model="machine.mode"><option value="auto">تلقائي · سهولة التكرار</option><option value="fixed">قالب واحد</option><option value="mixed">مختلط · أقل سحب</option></select></label>
            <button v-if="latestQuote" :disabled="busy || turns.length>=40" type="button" class="cl-btn" @click="recalc">إعادة الحساب</button>
          </div>
          <small>حد تجريبي للقطع التي لا يتجاوز ضلعها الأقصر 50 مم. يفضّل التلقائي قالبًا واحدًا إذا لم تتجاوز زيادة السحب 1٪. يسري التغيير عند إعادة الحساب أو إرسال الطلب.</small>
        </details>
        <div role="alert" v-if="error">{{error}}</div>
        <form @submit.prevent="send" v-if="turns.length<40">
          <textarea class="input" rows="2" ref="box" aria-label="رسالة" placeholder="اسأل عن الورشة أو اكتب طلب العميل…" maxlength="600" v-model="input" @keydown.enter.exact.prevent="send"></textarea>
          <button class="cl-btn primary" :disabled="busy||!input.trim()">إرسال</button>
        </form>
        <p v-else>وصلت لنهاية المحادثة. ابدأ طلبًا جديدًا.</p>
        <label v-if="configured"><input type="checkbox" v-model="online" :disabled="busy"> الوضع الاقتصادي · {{model}} · تُرسل كلمات محددة ورموز فقط لفهم الطلب أو ترتيب الأولويات وقد تطبّق رسوم</label>
        <small v-else>الوضع المحلي · لتفعيل OpenAI افتح الإعدادات ← النظام والبيانات</small>
        <small v-if="tokens">الاستهلاك المُبلّغ عنه لهذه المحادثة · {{tokens}} توكن</small>
        <small>المحادثة مؤقتة. راجع الوصف والسعر قبل حفظ العرض.</small>
      </footer>
    </section>`
  };
}
