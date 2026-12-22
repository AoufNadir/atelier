const geometry = {qty:"عدد القطع", width:"عرض القطعة (مم)", height:"طول القطعة (مم)", gap:"الفاصل (مم)", cols:"الأعمدة", rows:"الصفوف", side:"أقل هامش لكل جانب (مم)", extra:"إجمالي الزيادة لكل مجموعة (مم)"};
const limits = {printer_width:"عرض تغذية الطابعة (مم)", cutter_width:"عرض تغذية القاطعة (مم)", max_feed:"أقصى طول للمجموعة (مم)"};
const operation = { printer_hour:"الطابعة (دج/سا)", cut_minutes:"دقائق القص للمجموعة", cutter_hour:"القاطعة (دج/سا)", setup:"تجهيز وتشطيب (دج)", overhead:"حصة المصاريف المشتركة (دج)"};
const names = {eyelets:"الحلقات",film:"التغليف",material:"الخامة", ink:"الحبر", print:"الطباعة", cut:"القص", work:"العمل", setup:"التجهيز والتشطيب", overhead:"المصاريف المشتركة"};
const defaults = {printer:"LOCOR i3200",cutter:"SKYCUT V48",quality:"6",speed4:20,speed6:14,speed8:10,speed:14,
  ink_mode:"coverage",bottle_ml:1000,bottle_price:4000,ink_extra:10,ink_density:6,density_profile:"6",
  payroll:true,salary:50000,productive_hours:160,workers:1};
const init = () => ({...defaults,product:"stickers",item:"",source:"purchase",basis:"piece",cut:true,rotate:false,short:false,gap:0,side:40,extra:80});
const fmt = v => v == null ? "—" : Number(v).toLocaleString("en-US",{maximumFractionDigits:5});

export function makeStudy(call) {
  return {
    props:["materials","canOffer"], emits:["transfer"],
    data:()=>({title:"",saved:[],key:null,revision:null,historyMode:false,file:null,dpi:"",text:"",parsed:null,d:init(), r:null, busy:false, error:"", geometry,limits,operation,names}),
    computed:{
      rolls(){return this.materials.filter(m=>["م²","m²","m2","sq m"].includes(m.stock_uom));},
      cells(){return this.r && this.r.size<=1200 ? this.r.size : 0;}
    },
    watch:{d:{deep:true,handler(){this.r=null;this.error="";}}},
    methods:{
      reset(){this.d=init();this.key=null;this.revision=null;this.title="";this.historyMode=false;this.text="";this.parsed=null;this.file=null;this.dpi="";this.$refs.design.value="";},
      fmt,
      async versions(){
        try{this.saved=await call("roll_versions");}catch(e){this.error=e.message;}
      },
      async restore(row,revision){
        this.busy=true;
        try{
          const s=await call("roll_versions",{key:row.id,revision});
          this.d={...init(),payroll:false,ink_mode:"manual",quality:"custom",speed:"",printer:"",cutter:"",...s.data.input};
          this.key=revision===row.revision?s.id:null;this.revision=this.key?s.revision:null;
          this.title=s.title;await this.$nextTick();this.r=s.data.report;this.historyMode=true;
        }catch(e){this.error=e.message;}finally{this.busy=false;}
      },
      async save(){
        if(!this.r || this.busy)return;
        this.busy=true;this.error="";
        try{
          const v=await call("save_roll_version",{title:this.title,key:this.key,revision:this.revision,data:JSON.stringify(this.d)},true);
          this.key=v.id;this.revision=v.revision;this.r=v.report;
          this.saved=[v,...this.saved.filter(s=>s.id!==v.id)].slice(0,50);
        }catch(e){this.error=e.message;}finally{this.busy=false;}
      },
      rememberSpeed(event){if(this.d.quality!=="custom")this.d["speed"+this.d.quality]=event.target.value;},
      changeSpeed(){
        if(this.d.quality!=="custom")this.d.speed=this.d["speed"+this.d.quality];
      },
      changeDensity(){if(this.d.density_profile!=="custom")this.d.ink_density=Number(this.d.density_profile);},
      example(){this.title="";this.key=null;this.revision=null;this.d={...init(),item:this.d.item,qty:18000,width:39,height:48,rotate:true,gap:3,cols:19,rows:14,side:47,extra:75,price:4.50,ink_density:2,density_profile:"2"};},
      async inspect(){
        const file=this.$refs.design.files[0];
        this.file=null;this.error="";
        if(!file || file.size>5242880){this.error="اختر ملفًا حتى 5 ميغابايت";return;}
        this.busy=true;
        try{
          const url=await new Promise((ok,fail)=>{const f=new FileReader();f.onload=()=>ok(f.result);f.onerror=()=>fail(f.error);f.readAsDataURL(file);});
          this.file=await call("study_dimensions",{content:url.split(",")[1],dpi:this.dpi},true);
        }catch(e){this.error=e.message;}finally{this.busy=false;}
      },
      async parse(online=0){
        const text=this.text;
        this.busy=true;this.error="";
        try{const value=await call("study_text",{text,online},true);if(text===this.text)this.parsed=value;}
        catch(e){this.error=e.message;}finally{this.busy=false;}
      },
      async run(){
        if(this.busy)return;
        const data=JSON.stringify(this.d);
        this.busy=true;this.historyMode=false;this.r=null;this.error="";
        try{const r=await call("study_roll",{data},true);if(data===JSON.stringify(this.d))this.r=r;}
        catch(e){this.error=e.message;}finally{this.busy=false;}
      }
    },
    template:`
    <section class="study-panel mn-card" dir="rtl">
      <header><h2>دراسة الرولو · Étude &amp; Chiffrage</h2><button class="cl-btn" type="button" :disabled="busy" @click="reset">دراسة جديدة</button><button class="cl-btn" type="button" :disabled="busy" @click="example">تحميل مثال 18,000 ملصق</button></header>
      <details @toggle="$event.target.open && versions()"><summary>الدراسات المحفوظة · آخر 50 دراسة و10 إصدارات لكل دراسة</summary>
        <p>فتح إصدار أقدم يتيح حفظه كدراسة مستقلة. أعد الحساب لتحديث الأسعار والرصيد.</p>
        <p v-if="!saved.length">لا توجد دراسات محفوظة.</p>
        <div v-for="s in saved" :key="s.id">
          <button type="button" class="cl-btn" :disabled="busy" @click="restore(s,s.revision)">{{s.title}} · الإصدار {{s.revision}} · {{s.at}}</button>
          <button class="cl-link" type="button" v-for="v in s.versions" :key="v.revision" :disabled="busy" @click="restore(s,v.revision)">نسخة {{v.revision}} · {{v.at}}</button>
        </div>
      </details>
      <div class="study-layout">
        <form @submit.prevent="run"><fieldset :disabled="busy" style="padding:0;border:0;min-width:0;margin:0">
          <details><summary>استخراج المقاس والكمية من نص الطلب</summary>
            <textarea class="input" maxlength="1500" v-model="text" @input="parsed=null" placeholder="طبعلي 18000 ملصق 39 على 48 مم وقص" aria-label="طلب الطباعة"></textarea>
            <button class="cl-btn" type="button" :disabled="busy || !text.trim()" @click="parse()">تحليل محلي</button>
            <template v-if="parsed">
              <p v-for="(v,k) in parsed.values" :key="k">{{geometry[k] || 'قص'}} · {{k==='cut'?(v?'نعم':'لا'):v}}</p>
              <p v-for="q in parsed.questions" :key="q">{{q}}</p>
              <p>تُحدَّث الحقول المستخرجة فقط. راجع باقي القيم قبل الحساب.</p>
              <button class="cl-btn" type="button" @click="Object.assign(d,parsed.values)">تطبيق القيم</button>
              <template v-if="parsed.configured && parsed.terms">
                <p>كلمات التصنيف التي ستُرسل فقط · {{parsed.terms}}</p>
                <button type="button" :disabled="busy" class="cl-btn" @click="parse(1)">استشارة OpenAI حول القص</button>
                <p v-if="parsed.suggestion!==undefined">{{parsed.suggestion===null?'تعذّر تحديد القص':parsed.suggestion?'المقترح طباعة وقص':'المقترح طباعة دون قص'}}</p>
              </template>
            </template>
          </details>
          <details><summary>قراءة مقاس ملف التصميم</summary>
            <p>يُفحص الملف محليًا في خادم توش برينت. في PDF نقرأ مقاس القص للصفحة الأولى وفي SVG نعتبر البكسل بدقة 96.</p>
            <input type="file" ref="design" aria-label="ملف التصميم" :disabled="busy" @change="file=null" accept=".pdf,.svg,.jpg,.jpeg,.tif,.tiff,.png">
            <label>دقة بديلة للصورة DPI<input class="input" :disabled="busy" v-model="dpi" @input="file=null" inputmode="decimal"></label>
            <button type="button" class="cl-btn" :disabled="busy" @click="inspect">قراءة المقاس</button>
            <p v-if="file">{{file.kind}} · {{file.pixels?.join(' × ')}} {{file.pages ? file.pages+' صفحة' : ''}} {{file.dpi ? file.dpi.join(' × ')+' DPI' : ''}}</p>
            <button type="button" v-if="file?.width" class="cl-btn" @click="d.width=file.width;d.height=file.height">تطبيق {{file.width}} × {{file.height}} مم</button>
            <p v-else-if="file">أدخل دقة الطباعة ثم أعد القراءة.</p>
          </details>
          <h3>المنتج والخامة</h3>
          <div class="study-fields">
            <label>المنتج<select v-model="d.product" class="input"><option value="stickers">ملصقات مستطيلة</option><option value="banner">لافتة بحلقات</option><option value="poster">ملصق جداري</option></select></label>
            <template v-if="d.product==='banner'">
              <label>الحلقات لكل لافتة<input class="input" type="number" required min="0" v-model="d.eyelets"></label>
              <label>سعر الحلقة (دج)<input class="input" inputmode="decimal" v-model="d.eyelet_rate"></label>
            </template>
            <label><span><input type="checkbox" v-model="d.laminate"> تغليف كامل المساحة</span></label>
            <label v-if="d.laminate">التغليف لكل م² (دج)<input class="input" inputmode="decimal" v-model="d.film"></label>
          </div>
          <div class="study-fields">
            <label>خامة الورشة<select class="input" required v-model="d.item"><option value="">اختر اللفّة</option><option v-for="m in rolls" :key="m.item_code" :value="m.item_code">{{m.item_name}}</option></select></label>
            <label>التكلفة<select class="input" v-model="d.source"><option value="purchase">آخر فاتورة شراء</option><option value="stock">تقييم المخزن</option><option value="manual">إدخال يدوي</option></select></label>
            <label v-if="d.source==='manual'">دج لكل م²<input class="input" v-model="d.manual" required inputmode="decimal"></label>
          </div>
          <h3>توزيع المجموعة</h3>
          <div class="study-fields"><label v-for="(label,key) in geometry" :key="key">{{label}}<input class="input" v-model="d[key]" required type="number" step="any" min="0"></label></div>
          <div class="study-flags"><span>الهامش الأدنى لكل جانب</span>
            <button v-for="cm in [3,4,5]" class="cl-btn sm" type="button" @click="d.side=cm*10;d.extra=cm*20">{{cm}} سم</button>
          </div>
          <small>مثال 18,000 يحافظ على هوامشه الأصلية. راجع علامات التسجيل قبل اعتماد التوزيع.</small>
          <div class="study-flags"><label><input type="checkbox" v-model="d.rotate"> تدوير 90°</label><label><input type="checkbox" v-model="d.short"> اختصار آخر مجموعة</label><label v-if="d.short"><input type="checkbox" v-model="d.mixed"> السماح بصفوف مدوّرة في الأخيرة</label><label><input type="checkbox" v-model="d.cut"> قص محيطي</label></div>
          <details open><summary>الجودة والحبر والأجور</summary>
          <p>السرعات وكثافة الحبر تقديرات أولية. استبدلها بالقياس الفعلي عند توفره.</p>
          <div class="study-fields">
            <label>جودة الطباعة<select class="input" v-model="d.quality" @change="changeSpeed">
              <option value="4">سريعة · 4 Pass</option><option value="6">عادية · 6 Pass</option><option value="8">عالية · 8 Pass</option><option value="custom">أخرى</option>
            </select></label>
            <label>السرعة (م²/سا)<input class="input" type="number" min="0.01" step="any" v-model.number="d.speed" @input="rememberSpeed($event)"></label>
            <label>مصدر الحبر<select class="input" v-model="d.ink_mode"><option value="coverage">تقدير حسب الطبعة</option><option value="rip">استهلاك RIP للطلب</option><option value="manual">تكلفة يدوية للمتر المسحوب</option></select></label>
            <template v-if="d.ink_mode==='coverage'">
              <label>كثافة التصميم<select class="input" v-model="d.density_profile" @change="changeDensity"><option value="2">نص خفيف على أبيض</option><option value="6">رسومات متوسطة</option><option value="12">صور أو خلفية كثيفة</option><option value="custom">مخصصة</option></select></label>
              <label>مجموع الألوان (مل/م² مطبوع)<input class="input" min="0.01" type="number" step="any" v-model="d.ink_density" @input="d.density_profile='custom'" required></label>
              <label>احتياط الحبر %<input class="input" type="number" min="0" step="any" v-model="d.ink_extra" required></label>
            </template>
            <label v-if="d.ink_mode==='rip'">إجمالي الحبر (مل)<input class="input" inputmode="decimal" v-model="d.rip_ml"></label>
            <template v-if="d.ink_mode!=='manual'">
              <label>سعة القارورة (مل)<input class="input" type="number" min="1" v-model="d.bottle_ml" required></label>
              <label>سعر القارورة (دج)<input class="input" type="number" min="0.01" step="any" v-model="d.bottle_price" required></label>
            </template>
            <label v-else>الحبر (دج/م² مسحوب)<input class="input" type="number" min="0" step="any" v-model="d.ink"></label>
          </div>
          <label><input type="checkbox" v-model="d.payroll"> حساب أجور العاملين من الراتب</label>
          <div class="study-fields">
            <template v-if="d.payroll">
              <label>الراتب لكل عامل (دج/شهر)<input class="input" v-model="d.salary" type="number" min="1" required></label>
              <label>ساعات إنتاجية للعامل شهريًا<input class="input" v-model="d.productive_hours" type="number" step="any" min="1" required></label>
              <label>المشاركون في الطلب<select class="input" v-model.number="d.workers"><option :value="1">عامل واحد</option><option :value="2">عاملان</option></select></label>
            </template>
            <label v-else>تكلفة الفريق بالساعة<input class="input" type="number" min="0" step="any" v-model="d.labour"></label>
            <label>ساعات مشاركة الفريق<input class="input" v-model="d.hours" type="number" min="0" step="any"></label>
          </div>
          <small v-if="d.payroll && d.productive_hours>0">إجمالي الراتبين {{fmt(d.salary*2)}} دج شهريًا · تكلفة ساعة الفريق المحدد {{fmt(d.salary*d.workers/d.productive_hours)}} دج. أدخل مدة مشاركة الفريق الفعلية ولا تكرر الأجور في المصاريف.</small>
          </details>
          <details><summary>قيود الماكينات وتكاليف التشغيل</summary>
          <p>اترك المجهول فارغًا. أدخل صفرًا فقط للمصاريف التي لا تنطبق. يشمل زمن القص قراءة العلامات.</p>
          <div class="study-fields"><label>الطابعة<input class="input" v-model="d.printer" maxlength="80" placeholder="LOCOR"></label><label v-if="d.cut">القاطعة<input class="input" v-model="d.cutter" maxlength="80" placeholder="SKYCUT V48"></label></div>
          <label><input type="checkbox" v-model="d.allocate"> توزيع المصاريف حسب ساعات العمل</label>
          <div v-if="d.allocate" class="study-fields"><label>المصاريف الشهرية (دج)<input class="input" inputmode="decimal" v-model="d.monthly"></label><label>ساعات العمل الشهرية<input class="input" inputmode="decimal" v-model="d.monthly_hours"></label></div>
          <div class="study-fields"><label v-for="(label,key) in {...limits,...operation}" :key="key" v-show="(!d.allocate || key!=='overhead') && (d.cut || !['cut_minutes','cutter_hour','cutter_width'].includes(key))">{{label}}<input class="input" v-model="d[key]" type="number" step="any" min="0"></label></div></details>
          <div class="study-fields"><label>أساس البيع<select class="input" v-model="d.basis"><option value="piece">القطعة المطلوبة</option><option value="area">المتر المربع المسحوب</option></select></label>
          <label>سعر البيع (دج)<input class="input" v-model="d.price" inputmode="decimal"></label>
          <label>هامش مستهدف %<input class="input" v-model="d.target" type="number" min="0" max="99.99" step="any"></label></div>
          <details><summary>مقارنة مع مشروع منفّذ</summary>
            <label>رقم طلب البيع<input class="input" dir="ltr" v-model.trim="d.order" placeholder="SAL-ORD-…"></label>
            <p>قارن الطلب كاملًا. يشمل الصرف المسجّل لهذه الخامة في مشروع الطلب ولا يشمل اختبارات الطابعة.</p>
          </details>
          <button class="cl-btn primary" :disabled="busy">{{busy?'جارٍ الحساب…':'احسب الدراسة'}}</button>
          <p v-if="error" class="alert error" role="alert">{{error}}</p>
        </fieldset></form>
        <aside aria-live="polite">
          <h3>معاينة مجموعة واحدة</h3>
          <p>محاكاة بلا حجز أو صرف. تحقّق من هوامش الطابعة وعلامات الكاميرا قبل الإنتاج.</p>
          <template v-if="r">
            <p v-if="historyMode" class="bad">نسخة تاريخية · الأسعار والرصيد عند الحفظ. أعد الحساب قبل إعداد العرض.</p>
            <svg v-if="cells" :viewBox="'0 0 '+r.roll+' '+r.pitch" aria-label="توزيع المستطيلات النظري">
              <rect v-for="n in cells" :key="n" :x="r.side_mm+((n-1)%d.cols)*(Number(d.rotate?d.height:d.width)+Number(d.gap))" :y="Number(d.extra)/2+Math.floor((n-1)/d.cols)*(Number(d.rotate?d.width:d.height)+Number(d.gap))" :width="d.rotate?d.height:d.width" :height="d.rotate?d.width:d.height" fill="#267aa3"/>
            </svg>
            <p v-else>المجموعة كبيرة للعرض التفصيلي.</p>
            <b>{{d.cols}} × {{d.rows}} · {{r.size}} موضعًا · {{r.groups}} مجموعة</b>
            <p>{{fmt(r.across)}} × {{fmt(r.along)}} مم · هامش جانبي {{fmt(r.side_mm)}} مم · {{r.last}} قطعة مطلوبة في الأخيرة</p>
            <p v-if="r.last_pitch">طول المجموعة {{fmt(r.pitch)}} مم · الأخيرة {{fmt(r.last_pitch)}} مم · {{r.last_rows}} صفوف بالاتجاه الأصلي <span v-if="r.turned_rows">و{{r.turned_rows}} مدوّرة بسعة {{r.turned_cols}} لكل صف</span></p>
            <dl><div v-for="(label,key) in {slots:'إجمالي المواضع',length:'طول السحب (م)',area:'المساحة (م²)',cut_m:'محيط المطلوب (م)',available:'الرصيد المتاح (م²)',active:'اللفّة المفتوحة (م)',rate:'تكلفة المتر المربع (دج)',print_hours:'ساعات الطباعة',cut_hours:'ساعات القص'}" :key="key"><dt>{{label}}</dt><dd>{{fmt(r[key])}}</dd></div></dl>
            <p v-if="r.area>r.available" class="bad">الرصيد لا يكفي لهذه الكمية.</p>
            <p v-else-if="r.active==null || r.length>r.active" class="bad">تحقّق من توفر طول متصل في اللفّة.</p>
            <p>{{r.reference.invoice || (r.source==='manual'?'سعر يدوي':r.source==='stock'?'تقييم المخزن':'لا توجد فاتورة مطابقة')}} · {{r.reference.date || r.read_date}}</p>
            <p v-if="r.ink_ml!=null">{{d.ink_mode==='rip'?'حبر RIP':'الحبر التقريبي'}} · {{fmt(r.ink_ml)}} مل × {{fmt(r.price_ml)}} دج/مل<template v-if="r.print_area"> · {{fmt(r.print_area)}} م² مساحة القطع</template></p>
            <p v-if="r.crew_rate">الساعة للعامل {{fmt(r.worker_rate)}} دج · الفريق {{fmt(r.crew_rate)}} دج/سا</p>
            <h3>التكلفة والبيع بالدينار</h3>
            <dl><div v-for="(cost,key) in r.costs" :key="key"><dt>{{names[key]}} {{key==='eyelets'?r.eyelet_count:''}}</dt><dd>{{fmt(cost)}}</dd></div></dl>
            <p v-if="r.missing.length" class="bad">المجموع الجزئي {{fmt(r.partial)}} دج. أكمل {{r.missing.map(k=>names[k]).join('، ')}}.</p>
            <dl><div v-for="(label,key) in {total:'التكلفة الكاملة',sales:'المبيعات',profit:'الربح التقديري',margin:'الهامش من البيع %',markup:'الزيادة على التكلفة %',target_sale:'إجمالي البيع المستهدف'}" :key="key"><dt>{{label}}</dt><dd>{{fmt(r[key])}}</dd></div></dl>
            <template v-if="d.order">
              <h3>الاستهلاك الفعلي · <bdi>{{d.order}}</bdi></h3>
              <dl v-if="r.actual"><div v-for="(label,key) in {area:'المصروف (م²)',delta:'الفعلي ناقص التقدير (م²)',percent:'الفرق %',value:'قيمة الصرف (دج)',cost_delta:'فرق تكلفة الخامة (دج)'}" :key="key"><dt>{{label}}</dt><dd>{{fmt(r.actual[key])}}</dd></div></dl>
              <p v-else>لا توجد بيانات صرف إنتاج لهذه الخامة.</p>
            </template>
            <div v-if="!historyMode">
              <label>اسم الدراسة<input class="input" maxlength="120" v-model="title" :disabled="busy"></label>
              <button type="button" class="cl-btn" @click="save" :disabled="!title.trim() || busy">حفظ إصدار بالأسعار الحالية</button>
              <span v-if="revision">الإصدار المحفوظ {{revision}}</span>
            </div>
            <template v-if="!busy && !historyMode && canOffer && r.sales && !r.missing.length">
              <p>راجع العميل والسعر ثم احفظ العرض. تُنقل التكلفة الإجمالية دون حجز الخامة. عند البيع بالمساحة تُعرض الكمية كدفعة واحدة.</p>
              <button type="button" class="cl-btn primary" @click="$emit('transfer',{d,r})">مراجعة مسودة عرض السعر</button>
            </template>
          </template>
        </aside>
      </div>
    </section>`
  };
}
