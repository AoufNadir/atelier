# نسق للطباعة | متابعة العمل

الفرع المتسلسل feature/nasaq-workshop-audit في AoufNadir/atelier. ابدأ بقراءة هذا الملف و git log -10 و git status. لا تنشر تلقائيًا ولا ترفع بيانات العملاء أو النسخ الاحتياطية. آخر نشر أكده المستخدم fe3405f. نسخة 6b33e83 أضافت الكشوف التجارية والمحاسبية والمختصرة واختبار الطابعة. لم يتأكد تثبيتها على ويندوز.

## خريطة المشروع
Frappe وERPNext 16، واجهة Vue عربية للحاسوب في atelier/public/atelier/app.js وapp.css وmontage.js. الحسابات والكشوف في api.py وtemplates/print، الصرف والجرد في materials.py، الحبر في ink.py، التسعير في offers.py وcalculator.py، المونتاج في studio.py وstudio_production.py. قاعدة التصميم مربعات مستقيمة وحوار مختصر. لا تستخدم قاعدة الإنتاج للاختبارات.

## 1. المطابقة
فحص الدفاتر المحلي tools/dev/reconcile_customers.py يقرأ فقط. شغّله بعد التحديث من جذر التطبيق في PowerShell. النتائج خاصة بالمطبعة ولا ترفعها إلى GitHub.

```powershell
Get-Content -Raw .\tools\dev\reconcile_customers.py | wsl.exe -d Ubuntu-24.04 -- docker exec -i -w /workspace/development/frappe-bench/sites erpdev-frappe-1 ../env/bin/python - nasaq.localhost 2026-12-14
```

قارن ledger وtotal بالكشفين، وراجع cash مع وصل القبض وأصل فاتورة الرصيد القديم. راجع closed_or_cancelled يدويًا لأن حالة الطلب اليوم قد تختلف عن نهاية الفترة. لا تعكس فاتورة قديمة دون مستند. عند تأكيد وجود لفّة مفتوحة واحدة ناقصة صحح عدد المغلقة إلى صفر واحفظ الرصيد المقاس دون تكرار الصرف. لا تحوّل فرق الجرد السابق إلى TEST جديد.

## التسلسل
2 تكاليف الطباعة والاختبارات، 3 واجهات الحاسوب والكشوف، 4 مؤشرات الإدارة، 5 اختبار التكامل وسكربت النشر. راجع تحديثات المراحل أدناه قبل المتابعة.
