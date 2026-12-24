# العمل من أكثر من حاسوب

## تجهيز حاسوب جديد

يلزم Windows 10/11 مع تفعيل المحاكاة الافتراضية في BIOS، و16 GB ذاكرة ونحو 40 GB مساحة حرة تقريبًا.

1. من PowerShell **كمسؤول**، ثم أعد التشغيل وأنشئ مستخدم Ubuntu:

   ```powershell
   wsl --install -d Ubuntu-24.04
   ```

2. ثبّت Git وانسخ المستودع (يطلب تسجيل الدخول إلى GitHub أول مرة):

   ```powershell
   winget install --id Git.Git -e
   git clone -b codex/finance-layout https://github.com/AoufNadir/atelier.git
   ```

3. من داخل مجلد المستودع، ثبّت Docker داخل WSL، ثم أغلق WSL وافتحه من جديد:

   ```powershell
   wsl -d Ubuntu-24.04 -- bash tools/dev/install_docker.sh
   wsl --shutdown
   ```

4. جهّز كل شيء. ستُطلب كلمة مرور Administrator للموقع، فاكتبها في الطرفية فقط:

   ```powershell
   wsl -d Ubuntu-24.04 -- bash tools/dev/bootstrap_nasaq.sh
   ```

5. التشغيل اليومي:

   ```powershell
   .\tools\dev\Start-Nasaq.ps1
   ```

   الرابط: <http://nasaq.localhost:8001/atelier-login>

لتغيير اسم الشركة أو غيره قبل الخطوة 4: انسخ `tools/dev/nasaq.env.example` إلى `tools/dev/nasaq.env`.

الحاسوب المجهَّز بهذه الخطوات يحمل علامة `dev-stack` فيستعمل حاويات التطوير القياسية. `Publish-Nasaq.ps1` والنسخ الاحتياطي وملف `DRIVE.md` تخص حاسوب القرص D وحده. لتحديثه:

```powershell
git pull --ff-only
wsl -d Ubuntu-24.04 -- bash tools/dev/dc.sh "bench --site nasaq.localhost migrate"
wsl -d Ubuntu-24.04 -- bash tools/dev/restart_nasaq_web.sh
```

لنقل بيانات حاسوب آخر: نزّل مجلد نسخة واحدًا (أربعة ملفات) من Drive وضع الملفات في `C:\Projects\backup`، ثم من داخل المشروع (اكتب المسار بصيغة `/mnt/...`، فالشرطة المائلة العكسية تضيع عند تمريرها إلى `wsl`):

```powershell
wsl -d Ubuntu-24.04 -- bash tools/dev/restore_nasaq.sh /mnt/c/Projects/backup
```

يستبدل بيانات `nasaq.localhost` على هذا الحاسوب بعد أخذ نسخة منها وكتابة `RESTORE`. كلمات المرور تصير كلمات مرور المصدر. مجلدات ملفات العملاء (`D:\نسق`) ليست ضمن النسخة.

### النسخ الاحتياطي على الحاسوب المجهَّز بهذه الخطوات

يحتاج Google Drive لسطح المكتب مسجلًا بالحساب الذي فيه مجلد `raqmi-backups`.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\dev\Backup-Auto.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\dev\Install-Backup-Task.ps1
```

الأول يأخذ نسخة الآن في `..\Nasaq-Backups` وينسخها إلى Drive ويطابق كل ملف، وآخر سطر `OK`. الثاني يسجل مهمة يومية الساعة 14 (تعمل والمستخدم مسجل الدخول، وتُستدرك إن كان الحاسوب مطفأ). لا حذف تلقائي، وكل نسخة نحو 75 MB. السجل: `..\Nasaq-Backups\backup.log`.

## المزامنة بين الحواسيب

**المهم: ما لم يُرفع إلى GitHub لا ينتقل. الحاسوب الآخر لا يرى التعديلات المحلية ولا الـcommits غير المرفوعة، حتى لو كان ملف الحالة محدثًا عندك.**

قبل مغادرة حاسوب:

```bash
git status
git add -A
git commit -m "وصف ما تم"
git push
```

حدّث PROJECT_STATUS.md قبل الـcommit. تأكد أن `git status` يقول إن الفرع متوافق مع origin.

عند البدء على حاسوب آخر:

```bash
git switch <الفرع>
git pull --ff-only
wsl -d Ubuntu-24.04 -- bash tools/dev/dc.sh "bench --site nasaq.localhost migrate"
```

الـmigrate لازم إذا تغيرت الحقول أو الـDocTypes.

### الحالات الصعبة

- **نسيت الرفع والحاسوب السابق مغلق:** التعديلات باقية عليه ولا يمكن استرجاعها من GitHub. تابع من آخر نقطة مرفوعة، وعند فتحه لاحقًا ارفعها على فرع مستقل ثم ادمجها.
- **تعديلات محلية غير محفوظة قبل pull:** احفظها في commit أولًا. لا تستخدم `git reset --hard` ولا `git push --force`.
- **`git pull --ff-only` يرفض:** الفرعان تباعدا. نفّذ `git pull --rebase`.
- **تعارض:** عدّل الملفات المذكورة، ثم `git add <الملف>` و`git rebase --continue`. للتراجع: `git rebase --abort`.
- **تعارض في PROJECT_STATUS.md:** أبقِ الأحدث وادمج أي خطوة ناقصة.

## البيانات: منفصلة عن الكود

GitHub لا ينقل قاعدة البيانات ولا الملفات المرفوعة ولا `site_config.json`. موقع كل حاسوب مستقل، ولذلك بيانات الحاسوب A لا تظهر على B. **حاليًا نبدأ نظيفًا ولا حاجة لشيء.** ولا تُحفظ النسخ الاحتياطية في المستودع أبدًا.

الخيارات لاحقًا، ولا يُنفَّذ أي منها إلا بقرار صريح:

| الخيار | مناسب عندما | المخاطر |
| --- | --- | --- |
| **خادم واحد** (خادم محلي بالورشة أو استضافة) تصل إليه كل الأجهزة | بيانات حقيقية وأكثر من مستخدم. **الخيار الموصى به للعمل الفعلي** | يحتاج نسخًا احتياطية وحماية وتحديثات |
| **نسخة احتياطية واستعادة** بين الحواسيب | التطوير والاختبار على بيانات واحدة | حاسوب واحد يعمل في كل مرة؛ العمل المتزامن يضيع |
| **قرص خارجي مشفّر أو تخزين خاص** لحمل النسخ | نقل يدوي دون خدمة خارجية | فقدان القرص، والنسخة تتقادم |

لا تُزامَن ملفات قاعدة البيانات الحية عبر Drive أو OneDrive، فهذا يتلفها.

نسخة واستعادة:

```bash
bench --site nasaq.localhost backup --with-files
bench --site nasaq.localhost restore <sql.gz> --with-public-files <files.tar> --with-private-files <private.tar>
```

الاستعادة تستبدل قاعدة الموقع الهدف. ويجب مطابقة `encryption_key` من `site_config.json` للمصدر، وإلا تعذر فك كلمات المرور المحفوظة. عامله كسر.

## موقع اختبار منفصل

أنشئه داخل نفس الـ bench، مع السماح لحساب قاعدته بالاتصال من أي عنوان حاوية (عنوان حاوية Frappe يتغير بعد إعادة التشغيل):

```bash
wsl -d Ubuntu-24.04 -- bash tools/dev/dc.sh "bench new-site test-tour.localhost --db-root-username root --mariadb-user-host-login-scope=% --install-app erpnext --install-app atelier"
```

إن ظهر `Access denied (1045)` لموقع أُنشئ دون هذا الخيار: نفّذ `bash tools/dev/fix_site_db_host.sh test-tour.localhost` من WSL. يربط حساب قاعدة ذلك الموقع بـ `%` بدل عنوان حاوية قديم، دون لمس البيانات أو كلمة المرور.

بعد كل تحديث للكود، لموقع الاختبار (من PowerShell داخل المشروع):

```bash
git pull
wsl -d Ubuntu-24.04 -- bash tools/dev/dc.sh "bench --site test-tour.localhost migrate"
wsl -d Ubuntu-24.04 -- bash tools/dev/start_test_site.sh test-tour.localhost 8002
```

## استيراد أرشيف أعمال إلى «المشاريع» (بلا مال)

- الأداة: `atelier/archive_import.py`. كل عمل في `projects.json` يصير بطاقة «Past Work» مؤرشفة (`is_archive=1`)، فيها العنوان والوصف وتاريخ الأرشيف وصورة الغلاف وبقية الصور كمرفقات خاصة. لا تُنشأ طلبات ولا فواتير ولا تسليمات ولا دفعات ولا قيود، والتقرير يقارن أعدادها وأرصدة العملاء قبل التشغيل وبعده.
- منع التكرار: `external_id` فريد في البطاقة، وبصمة SHA-256 لكل صورة محفوظة في البطاقة (`archive_files`)؛ الإعادة تُكمل الناقص فقط.
- العميل: من `decisions.json` (`customer_id`) أو تطابق اسم واحد تام في الموقع؛ وإلا يبقى العمل في «يحتاج قرارًا». الأعمال المعلّمة `existing_project_review` تحتاج `action`: `new` أو `attach` مع `target_doctype` و`target`.
- التشغيل من WSL (يُنسخ المجلدان إلى الحاوية مرة واحدة، ويعود التقرير إلى مجلد الحزمة):

```
bash tools/dev/archive_import.sh <site> inventory <مجلد الحزمة>
bash tools/dev/archive_import.sh <site> dry-run <مجلد الحزمة> <مجلد الصور> [decisions.json]
bash tools/dev/archive_import.sh <site> pilot   <مجلد الحزمة> <مجلد الصور> decisions.json
bash tools/dev/archive_import.sh <site> full    <مجلد الحزمة> <مجلد الصور> decisions.json
```
- يحتاج `bench migrate` مرة واحدة على كل موقع (حقول الأرشيف في Past Work). الموقع الحقيقي لا يُشغَّل عليه إلا بموافقة صريحة بعد مراجعة تقرير نسخة الاختبار.

## تحميل كود الخادم الجديد على الموقع (المنفذ 8001)

المشروع يعمل من `D:\Projects\atelier` داخل الحاوية `nsdrive-frappe-1`، والتفاصيل في [tools/dev/DRIVE.md](../tools/dev/DRIVE.md). بعد `git pull` فيه تغيير Python أو واجهة:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\Projects\atelier\tools\dev\Publish-Nasaq.ps1
```

يأخذ نسخة احتياطية ثم يعيد تشغيل الويب ويفحص الملفات، ولا ينفّذ `migrate`. لا تشغّل الحاوية القديمة `erpdev-frappe-1` معها.
