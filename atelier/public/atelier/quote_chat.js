export function makeQuoteChat(api, draft, back, canOrder) {
  return {
    props:{workshop:Boolean,embedded:Boolean},
    emits:["open","apply","close"],
    data:()=>({turns:[],applied:null,input:"",busy:false,configured:false,online:false,model:"",error:"",canOrder}),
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
      draft,back,
      transfer(r){
        if(!this.embedded)return draft(r);
        if(this.applied===r)return;
        this.$emit("apply",r);this.applied=r;
      },
      reset(){this.turns=[];this.input="";this.error="";this.$refs.box.focus();},
      scroll(){this.$nextTick(()=>{const log=this.$refs.log;if(log)log.scrollTop=log.scrollHeight;});},
      async send(){
        const text=this.input.trim();
        if(!text || this.busy)return;
        this.busy=true;this.error="";this.input="";
        this.turns.push({text});this.scroll();
        try{
          const r=await api("quote_chat",{context:this.turns.at(-2)?.reply?.context||"",messages:this.turns.filter(t=>!t.reply?.retry&&!t.reply?.sections).map(t=>t.reply?.normalized||t.text),online:Number(this.online)},true);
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
