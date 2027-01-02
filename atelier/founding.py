"""The founding register: what the partners put in and where it went, with a receipt beside each line.
Read from the workshop's own workbook, kept on its site. It is a reference: it never posts or changes a journal."""
import io
import json
import re
from collections import Counter
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256

import frappe
from frappe.utils import flt

TABLE = "Atelier Founding Entry"
KINDS = {"fund", "as", "pre", "fit", "sub", "mat", "ex", "adv"}
UPLOAD_LIMIT = 10 * 1024 * 1024


def install():
	if frappe.db.exists("DocType", TABLE):
		return
	fields = [("company", "Link", "Company"), ("posting_date", "Date", None), ("title", "Data", None), ("detail", "Data", None),
		("kind", "Data", None), ("payer", "Data", None), ("amount", "Currency", None), ("own", "Check", None), ("via", "Check", None),
		("approx", "Check", None), ("receipt_url", "Data", None), ("no_receipt", "Data", None), ("note", "Small Text", None), ("position", "Int", None)]
	frappe.get_doc(dict(doctype="DocType", name=TABLE, module="Atelier", custom=1,
		fields=[dict(fieldname=n, label=n, fieldtype=t, options=o) for n, t, o in fields],
		permissions=[dict(role="System Manager", read=1)])).insert(ignore_permissions=True)


def _manager():
	from atelier.simple import _manager_only

	_manager_only()


def _number(value):
	if isinstance(value, (int, float)):
		return round(float(value), 2)
	text = re.sub(r"[^\d.,\-−]", "", str(value or "")).replace("−", "-").replace(",", "")
	try:
		return round(float(text), 2)
	except ValueError:
		return 0.0


def _date(value):
	if isinstance(value, datetime):
		return value.date()
	if isinstance(value, date):
		return value
	m = re.match(r"^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$", str(value or ""))
	try:
		return date(int(m[3]), int(m[2]), int(m[1])) if m else None
	except ValueError:
		return None


def _link(cell):
	url = cell.hyperlink.target if cell.hyperlink else None
	if not url and str(cell.value or "").upper().startswith("=HYPERLINK("):
		m = re.search(r'"(https?://[^"]+)"', cell.value)
		url = m[1] if m else None
	# only a document counts as a receipt: the empty cells link back into the workbook itself
	return url if url and re.match(r"^https://(drive|docs)\.google\.com/(file|open|document)", url) else None


def _table(values, links, name):
	if name not in values.sheetnames:
		return []
	heads = [str(c.value or "").strip() for c in values[name][1]]
	out = []
	for plain, linked in zip(values[name].iter_rows(min_row=2), links[name].iter_rows(min_row=2)):
		out.append({h: (c.value, l) for h, c, l in zip(heads, plain, linked) if h})
	return out


def read(content):
	"""Rows of the four tabs a person fills in. An advance is counted once; what it bought is listed under its holder."""
	from openpyxl import load_workbook

	try:
		values, links = load_workbook(io.BytesIO(content), data_only=True), load_workbook(io.BytesIO(content))
	except Exception:
		frappe.throw("الملف ليس جدول Excel صالحًا. نزّله من Google Sheets بصيغة ‎.xlsx")
	if "المدفوعات" not in values.sheetnames or "الأموال المستلمة" not in values.sheetnames:
		frappe.throw("لم أجد صفحتي «المدفوعات» و«الأموال المستلمة» في الملف")
	rows = []

	def add(r, column, title, amount, kind, payer, receipt, **more):
		amount = _number(r.get(amount, (0,))[0])
		if not amount:
			return
		get = lambda k: str(r.get(k, ("",))[0] or "").strip()
		note = get("ملاحظات")
		label = get(title) or ("تسبيق" if kind == "adv" else "بلا بيان")
		link = _link(r[receipt][1]) if receipt in r else None
		rows.append(dict(posting_date=_date(r.get(column, (None,))[0]), title=label[:140], amount=amount, kind=kind, payer=payer[:140],
			receipt_url=link, approx=int("تقريبي" in note or "تقريبي" in label), note=note[:900], **more))

	holder = ""
	for r in _table(values, links, "المدفوعات"):
		get = lambda k: str(r.get(k, ("",))[0] or "").strip()
		way, category, title = get("نوع الدفع"), get("التصنيف"), get("سبب الدفع")
		if way.startswith("تسبيق") or category == "تسبيق":
			kind = "adv"
			holder = holder or get("المستفيد") or way.removeprefix("تسبيق").strip().removeprefix("ل")
		elif category == "كراء المحل":
			kind = "pre"
		elif way.startswith("شراء أصل") or category == "أثاث":
			kind = "as"
		elif category == "صيانة" or re.search("زجاج|ديكور|سباك|بلومب", title):
			kind = "fit"
		elif category == "تجهيزات":
			kind = "as"
		else:
			kind = "mat" if category == "مواد ولوازم" else "ex"
		add(r, "التاريخ", "سبب الدفع", "خرج من الصندوق", kind, "الصندوق", "صورة البون", detail=(get("المستفيد") or category)[:140])
	for r in _table(values, links, "الأموال المستلمة"):
		who = str(r.get("مصدر المبلغ", ("",))[0] or "").strip()
		add(r, "التاريخ", "سبب الاستلام", "دخل إلى الصندوق", "fund", who or "غير محدد", "صورة المستند", detail=str(r.get("نوع المبلغ", ("",))[0] or "")[:140])
	for r in _table(values, links, "تجهيز المحل"):
		add(r, "التاريخ", "سبب المصروف / الدفعة", next((h for h in r if h.startswith("صرفه")), ""), "fit", holder or "المقاول", "صورة البون", via=1, detail="من التسبيق")
	for r in _table(values, links, "أصول ومعدات المشروع"):
		# assets bought from the box are already among the payments, and estimates were never paid
		if str(r.get("مصدر التمويل", ("",))[0] or "").strip() == "مال الشريك الخاص":
			add(r, "تاريخ الشراء", "الأصل أو المعدة", "السعر أو التقدير", "as", "الشريك", "صورة البون", own=1, detail=str(r.get("مرجع المستند", ("",))[0] or "")[:140])
	seen = Counter()
	for i, row in enumerate(rows):
		# rows move when the sheet is sorted, so a line is known by what it says
		base = json.dumps([str(row["posting_date"] or ""), row["title"], row["amount"], row["kind"] == "fund", row.get("own", 0), row.get("via", 0)], ensure_ascii=False)
		seen[base] += 1
		row["position"] = i
		row["key"] = base + "#" + str(seen[base])
	if not rows:
		frappe.throw("لا توجد مبالغ في الملف")
	return rows


def totals(rows):
	g = lambda f: round(sum(flt(r["amount"]) for r in rows if f(r)), 2)
	funds, own = g(lambda r: r["kind"] == "fund"), g(lambda r: r.get("own"))
	paid = g(lambda r: r["kind"] != "fund" and not r.get("own") and not r.get("via"))
	given, bought = g(lambda r: r["kind"] == "adv"), g(lambda r: r.get("via"))
	return dict(funds=funds, own=own, cash=round(funds - paid, 2), given=given, bought=bought, advance=round(given - bought, 2),
		kinds={k: g(lambda r: r["kind"] == k) for k in KINDS - {"fund", "adv"}})


@frappe.whitelist(methods=["POST"])
def import_book(confirm=0):
	"""First a comparison with the register, then, once confirmed, the register follows the workbook."""
	_manager()
	from atelier import api

	upload = frappe.request.files.get("file") if frappe.request else None
	if not upload:
		frappe.throw("اختر ملف Excel")
	content = upload.stream.read(UPLOAD_LIMIT + 1)
	if len(content) > UPLOAD_LIMIT:
		frappe.throw("الملف أكبر من 10 ميغابايت")
	return store(read(content), api._company(), bool(frappe.utils.cint(confirm)))


def _removed(company):
	"""Lines the manager took out here: the workbook never brings them back."""
	return json.loads(frappe.db.get_default("atelier_founding_removed_" + company) or "[]")


def _named(rows, company):
	out, removed = {sha256((company + "|" + r["key"]).encode()).hexdigest()[:32]: r for r in rows}, _removed(company)
	return {k: r for k, r in out.items() if k not in removed}


def complete(rows, company):
	"""Bring in what the workbook has and the register lacks. Nothing already here is changed or removed."""
	named = _named(rows, company)
	install()
	here = set(frappe.get_all(TABLE, filters={"company": company}, pluck="name"))
	# lines of another state of the workbook: adding beside them would count a payment twice
	if here - set(named) and set(named) - here:
		frappe.throw("تغيّر الجدول بعد قراءته. استعمل «تحديث التأسيس من ملف Excel» أولًا، ثم أرفق الصور.")
	added = store(list(named.values()), company, True)["new"]
	return dict(book=len(named), added=added, lacking=sum(1 for r in overview()["rows"] if r.missing))


def store(rows, company, confirm):
	install()
	frappe.db.sql("select name from tabCompany where name=%s for update", company)
	old = set(frappe.get_all(TABLE, filters={"company": company}, pluck="name"))
	named = _named(rows, company)
	new, gone = [n for n in named if n not in old], sorted(old - set(named))
	if confirm:
		for name, row in named.items():
			values = {k: v for k, v in row.items() if k != "key"}
			if name in old:
				# keep what was corrected here: only what is still empty is filled
				have = frappe.db.get_value(TABLE, name, ["detail", "note", "receipt_url"], as_dict=True)
				frappe.db.set_value(TABLE, name, dict(position=values["position"], **{k: values[k] for k in have if values.get(k) and not have[k]}))
			else:
				frappe.get_doc(dict(doctype=TABLE, company=company, **values)).insert(ignore_permissions=True, set_name=name)
		for name in gone:
			frappe.delete_doc(TABLE, name, ignore_permissions=True, force=True)
	return dict(count=len(named), new=len(new), gone=[frappe.db.get_value(TABLE, n, "title") for n in gone] if not confirm else [],
		missing=sum(1 for r in rows if not r["receipt_url"]), undated=sum(1 for r in rows if not r["posting_date"]), saved=confirm, **totals(rows))


@frappe.whitelist()
def overview():
	_manager()
	from atelier import api

	if not frappe.db.exists("DocType", TABLE):
		return dict(rows=[], ready=False)
	rows = frappe.get_all(TABLE, filters={"company": api._company()}, fields=["name", "posting_date", "title", "detail", "kind", "payer", "amount", "own", "via",
		"approx", "receipt_url", "no_receipt", "note"], order_by="posting_date desc, position asc", limit=0)
	files = {}
	for f in frappe.get_all("File", filters={"attached_to_doctype": TABLE, "attached_to_name": ["in", [r.name for r in rows] or [""]]},
			fields=["name", "file_url", "file_name", "attached_to_name"], order_by="creation desc"):
		files.setdefault(f.attached_to_name, []).append(dict(id=f.name, url=f.file_url, name=f.file_name))
	for r in rows:
		r.files = files.get(r.name, [])
		r.missing = not (r.files or r.receipt_url or r.no_receipt)
	past = []
	if not rows:
		# payments kept from the sheet before this register existed: shown until the workbook is read
		from pathlib import Path
		path = Path(frappe.get_site_path("private", "expense_history.json"))
		past = [dict(date=r.get("date"), title=r.get("description"), amount=flt(r.get("amount"))) for r in json.loads(path.read_text())] if path.exists() else []
	return dict(rows=rows, ready=True, past=past, **totals(rows))


def _alone(company, name):
	"""A payment that also stands in the books is corrected there, and its line here follows."""
	from atelier import capital

	if next((x for x in capital.page()["founding"] if x.name == name and x.get("twin")), None):
		frappe.throw("هذه الحركة مسجّلة في الدفتر. حدّث الصفحة، ثم عدّلها من هناك.")


@frappe.whitelist(methods=["POST"])
def remove(name, reason, twin=None):
	"""Take one line out of the register, and its entry in the books with it when there is one."""
	_manager()
	from atelier import api, capital, expenses

	company, reason = api._company(), (reason or "").strip()[:140]
	if not reason:
		frappe.throw("اكتب سبب الإلغاء")
	frappe.db.sql("select name from tabCompany where name=%s for update", company)
	row = next((x for x in capital.page()["founding"] if x.name == name), None)
	if not row:
		frappe.throw("السطر غير موجود")
	if (row.get("twin") or None) != (twin or None):
		frappe.throw("تغيّرت هذه الحركة في نافذة أخرى. حدّث الصفحة.")
	if twin:
		expenses.cancel(twin, reason)
	frappe.db.set_default("atelier_founding_removed_" + company, json.dumps(_removed(company) + [name]))
	frappe.get_doc("Company", company).add_comment("Comment", f"حُذف من سجل التأسيس: {row.title} · {row.amount} · {row.posting_date or 'بلا تاريخ'}. السبب: {reason}")
	frappe.delete_doc(TABLE, name, ignore_permissions=True, force=True)
	return True


@frappe.whitelist(methods=["POST"])
def update(name, kind=None, payer=None, no_receipt=None, title=None, amount=None, date=None):
	"""Correct one line. The register is no journal: nothing is posted."""
	_manager()
	from atelier import api

	company = api._company()
	row = frappe.db.get_value(TABLE, {"name": name, "company": company}, ["name", "kind", "own", "via", "amount", "posting_date"], as_dict=True)
	if not row:
		frappe.throw("السطر غير موجود")
	values = {}
	if title is not None:
		if not title.strip():
			frappe.throw("اكتب البيان")
		values["title"] = title.strip()[:140]
	if amount is not None or date is not None:
		_alone(company, name)
	if amount is not None:
		try:
			value = Decimal(str(amount))
		except InvalidOperation:
			value = Decimal(0)
		# goods given back stand as a negative line, and stay one
		if not value.is_finite() or not value or value != value.quantize(Decimal(".01")) or (value < 0) != (flt(row.amount) < 0):
			frappe.throw("راجع المبلغ")
		values["amount"] = float(value)
	if date is not None:
		if not date or frappe.utils.getdate(date) > frappe.utils.getdate():
			frappe.throw("راجع التاريخ")
		if frappe.utils.getdate(date) != row.posting_date:
			values.update(posting_date=frappe.utils.getdate(date), approx=0)
	if kind is not None:
		if kind not in KINDS - {"fund", "adv"} or row.kind in ("fund", "adv"):
			frappe.throw("لا يمكن تغيير نوع هذا السطر")
		values["kind"] = kind
	if payer is not None:
		if row.kind != "fund" and not row.own or not payer.strip():
			frappe.throw("اكتب اسم المموّل")
		values["payer"] = payer.strip()[:140]
	if no_receipt is not None:
		values["no_receipt"] = no_receipt.strip()[:140] or None
	if values:
		frappe.db.set_value(TABLE, name, values)
	return True
