"""One page for every payment since the first day, and the company's capital it adds up to.
Capital is all that was put in from outside the cash boxes. Spending from a box never changes it; money to give back is not capital."""
import io
import json
import re
import zipfile
from decimal import Decimal, InvalidOperation
from uuid import UUID

import frappe
from frappe.utils import cint, date_diff, flt, getdate, nowdate

from atelier import expenses, founding

PEOPLE = {"finance": "الشريك المالي", "work": "الشريك بالعمل"}
FIXED = """a.root_type='Asset' and (a.account_type='Fixed Asset' or a.account_number like '215%%') and ifnull(a.account_number,'') not like '409%%'
	and ifnull(a.account_number,'') not like '425%%' and ifnull(a.account_number,'') not like '238%%'"""


def _company():
	from atelier import api
	from atelier.simple import _manager_only

	_manager_only()
	api._require("GL Entry")
	return api._company()


def _choices(company):
	"""What the owner said about look-alikes: 1 it is in the founding file already, 0 it is another payment."""
	try:
		return json.loads(frappe.db.get_default("atelier_capital_same_" + company) or "{}")
	except ValueError:
		return {}


def _contributions(company):
	"""Money or goods the partners, or anyone else, gave after the founding; and what the partners withdrew."""
	from atelier.simple import owner_account

	rows, drawn = [], []
	for j in frappe.db.sql("""select j.name id,j.posting_date date,j.user_remark note,j.owner,j.creation created,x.credit-x.debit amount,
			(select max(c.account) from `tabJournal Entry Account` c join tabAccount a on a.name=c.account where c.parent=j.name and a.account_type in ('Cash','Bank')) fund
		from `tabJournal Entry` j join `tabJournal Entry Account` x on x.parent=j.name
		where j.company=%s and j.docstatus=1 and j.is_opening='No' and x.account=%s and j.posting_date<=%s""", (company, owner_account(create=False) or "", nowdate()), as_dict=True):
		if j.amount < 0:
			drawn.append(j)
		elif j.amount > 0:
			rows.append(j)
	return rows, drawn


def _who(note):
	note = note or ""
	for key, name in PEOPLE.items():
		if "[TP-" + key + "]" in note:
			return name
	m = re.search(r"\[TP-outside\] ([^—]+)", note)
	return m[1].strip() if m else "غير محدد"


def _said(note):
	"""What was written beside the movement, without its label and its partner mark."""
	return re.sub(r"^\[TP-[a-z]+\] ?", "", (note or "").partition(" — ")[2]).strip()


def _files(names):
	out = {}
	for f in frappe.get_all("File", filters={"attached_to_doctype": "Journal Entry", "attached_to_name": ["in", names or [""]]},
			fields=["name", "file_url", "file_name", "attached_to_name"], order_by="creation desc"):
		out.setdefault(f.attached_to_name, []).append(dict(id=f.name, url=f.file_url, name=f.file_name))
	return out


def _ledger(company):
	"""Every payment in the books: from a box, by a partner, settled from an advance, and equipment bought on credit."""
	from atelier.simple import owner_account

	live = expenses._live(company)
	funds = expenses.fund_accounts(company)
	moves = expenses.payments(company, funds, owner_account(create=False) or "")
	moves += [frappe._dict(voucher_type="Journal Entry", voucher_no=r.journal, date=getdate(r.date), amount=r.amount, fund=None, owner=r.user, created=None)
		for r in live if r.source in ("due", "capital", "advance")]
	seen = {m.voucher_no for m in moves}
	given, drawn = _contributions(company)
	moves += [frappe._dict(voucher_type="Journal Entry", voucher_no=g.id, date=g.date, amount=g.amount, fund=None, owner=g.owner, created=g.created)
		for g in given if not g.fund and g.id not in seen]
	# equipment on a supplier's invoice: the machine is the asset, its payments are not a second cost
	bought = {b.name: b for b in frappe.db.sql("""select g.voucher_no name,g.posting_date date,sum(g.debit-g.credit) amount,max(g.owner) owner,max(g.creation) created
		from `tabGL Entry` g join tabAccount a on a.name=g.account where g.company=%s and g.is_cancelled=0 and g.is_opening='No'
		and g.voucher_type='Purchase Invoice' and """ + FIXED + " group by g.voucher_no,g.posting_date having amount>0.005", (company,), as_dict=True) if b.name not in seen}
	paid = {}
	for r in frappe.db.sql("""select r.parent,r.reference_name invoice,r.allocated_amount amount from `tabPayment Entry Reference` r join `tabPayment Entry` p on p.name=r.parent
			where p.docstatus=1 and r.reference_name in %s order by p.posting_date,p.creation""", (list(bought) or [""],), as_dict=True):
		left = bought[r.invoice].amount - flt(bought[r.invoice].paid)
		part = min(left, flt(r.amount))
		bought[r.invoice].paid = flt(bought[r.invoice].paid) + part
		paid[r.parent] = paid.get(r.parent, 0) + part
	rows = expenses._book_rows(company, moves, funds, live, True, quick=True)
	names = {g.id: g for g in given}
	for r in rows:
		r["count"] = round(r["amount"] - paid.get(r["id"], 0), 2)
		if r["id"] in names:
			r.update(source="capital", payer=_who(names[r["id"]].note), own=True)
	bills = expenses._book_rows(company, [frappe._dict(voucher_type="Purchase Invoice", voucher_no=b.name, date=b.date, amount=b.amount, fund=None, owner=b.owner, created=b.created) for b in bought.values()], funds, live, True, quick=True)
	for r in bills:
		r.update(kind="asset", source="supplier", payer="بفاتورة مورد", count=r["amount"])
	cash = [g for g in given if g.fund]
	files = _files([g.id for g in cash])
	tokens = {r.journal: r for r in live}
	for g in cash:
		rows.append(dict(id=g.id, doctype="Journal Entry", date=str(g.date), title="رأس مال جديد" if g.id in tokens else expenses._clean(g.note), kind="fund", token=tokens[g.id].name if g.id in tokens else None, can_edit=g.id in tokens, amount=flt(g.amount), count=flt(g.amount), source="capital", payer=_who(g.note),
			label=(tokens[g.id].get("note") if g.id in tokens else "") or "", fund=g.fund, by=frappe.utils.get_fullname(g.owner), files=files.get(g.id, []), missing=False, own=True, can_cancel=g.id in tokens, created=str(g.created)))
	loans, owed = _loans(live)
	unpaid = sum(b.amount - flt(b.paid) for b in bought.values())
	files = _files([g.id for g in drawn])
	taken = [dict(id=g.id, doctype="Journal Entry", date=str(g.date), title="سحب شخصي", kind="drawn", amount=-flt(g.amount), count=-flt(g.amount), payer=_who(g.note), label=_said(g.note),
		fund=g.fund, by=frappe.utils.get_fullname(g.owner), files=files.get(g.id, []), missing=False, created=str(g.created)) for g in drawn]
	return rows + bills + loans, live, taken, round(owed + unpaid, 2)


def _loans(live):
	rows, total = [], 0
	lent = [r for r in live if r.source == "loan"]
	files = _files([r.journal for r in lent])
	for r in lent:
		left = round(r.amount - sum(x.amount for x in live if x.original == r.name and x.source == "loan_back"), 2)
		total += left
		rows.append(dict(id=r.journal, doctype="Journal Entry", date=r.date, title="قرض من " + r.person, label=r.get("note") or "", kind="loan", amount=r.amount, count=0, source="loan", payer=r.person,
			files=files.get(r.journal, []), missing=False, token=r.name, left=left, by=frappe.utils.get_fullname(r.user), can_edit=left == r.amount, why=None if left == r.amount else "رُدّ جزء من هذا القرض. ألغِ الردّ أولًا.", can_cancel=left == r.amount, created=""))
	return rows, round(total, 2)


def open_loans(company):
	return [(r["payer"], r["left"]) for r in _loans(expenses._live(company))[0] if r["left"] > .005]


def _mark_small(company, rows, founding_rows):
	"""Purchases under the workshop's amount that stand among the assets, unless the manager said to leave them."""
	from atelier import gear

	least, left = gear.asset_from(), gear.kept(company)
	for r in rows:
		if r["kind"] == "asset" and r.get("can_edit") and not r.get("counted") and r["doctype"] == "Journal Entry" and r["amount"] < least and r["id"] not in left:
			r["small"] = True
	for x in founding_rows:
		if x.kind == "as" and flt(x.amount) < least and x.name not in left:
			x.small = True


def _pairs(rows, book, said, until):
	"""Which line of the founding file says the same payment as which entry of the books.
	Same amount within three days first. Then, for the time the file covered, the nearest date: the file held every payment of that time."""
	free = [x for x in book["rows"] if x.kind != "adv" and not x.via]
	away = lambda r, x: abs(date_diff(x.posting_date, r["date"])) if x.posting_date else 46
	like, pairs = {}, {}
	for r in rows:
		like[r["id"]] = [] if r["kind"] in ("loan", "back", "advance") or r["source"] in ("due", "advance") else [x for x in free if bool(x.own or x.kind == "fund") == bool(r.get("own"))
			and (x.kind == "fund") == (r["kind"] == "fund") and abs(flt(x.amount) - r["amount"]) < .005]
	taken = set()
	for test in (lambda r, x: away(r, x) <= 3, lambda r, x: said.get(r["id"]) == 1, lambda r, x: r["date"] <= until and r["amount"] >= 1000 and away(r, x) <= 45):
		for r in rows:
			if r["id"] in pairs or said.get(r["id"]) == 0:
				continue
			mine = sorted((x for x in like[r["id"]] if x.name not in taken and test(r, x)), key=lambda x: away(r, x))
			if mine:
				pairs[r["id"]] = mine[0]
				taken.add(mine[0].name)
	return pairs, {k: [x for x in v if x.name not in taken] for k, v in like.items()}


def twin_of(company, voucher):
	"""The line of the founding file that stands for this entry, if any."""
	if not frappe.db.exists("DocType", founding.TABLE) or not frappe.db.exists(founding.TABLE, {"company": company}):
		return None
	return next((x.name for x in page()["founding"] if x.get("twin") == voucher), None)


def correct_twin(name, amount, date, title=None, was=None, asset=None):
	"""The entry was corrected: its line in the founding file says the same, so the two are still one payment."""
	if not name:
		return
	values = dict(amount=flt(amount), posting_date=getdate(date), approx=0)
	if title and title != was:
		values["title"] = title.strip()[:140]
	kind = frappe.db.get_value(founding.TABLE, name, "kind")
	if asset is not None and kind != "fund" and (kind == "as") != asset:
		values["kind"] = "as" if asset else "ex"
	frappe.db.set_value(founding.TABLE, name, values)


@frappe.whitelist()
def page():
	company = _company()
	rows, live, taken, owed = _ledger(company)
	book = founding.overview()
	said = _choices(company)
	kept = []
	until = max((str(x.posting_date) for x in book["rows"] if x.posting_date), default="")
	rows = sorted(rows, key=lambda r: (r["date"], r["created"], r["id"]))
	pairs, like = _pairs(rows, book, said, until)
	for r in rows:
		mine, choice, twin = like[r["id"]], said.get(r["id"]), pairs.get(r["id"])
		if twin:
			# the same payment, in the file and in the books: one line, counted once, corrected in the books
			twin.update(twin=r["id"], entry=r, files=twin.files + r["files"], missing=twin.missing and r["missing"])
			continue
		if choice == 1:
			r.update(count=0, counted="file")
		elif r["kind"] == "fund" and choice is None and book.get("cash") and abs(book["cash"] - r["amount"]) < .005:
			r.update(count=0, counted="cash")  # what was left of the founding money, put in the box when work began
		elif choice is None and r["amount"] >= 1000 and any(not x.posting_date or abs(date_diff(x.posting_date, r["date"])) <= 45 for x in mine):
			r["maybe"] = True
		r["in_file"] = bool(until and r["date"] <= until)
		kept.append(r)
	_mark_small(company, kept, book["rows"])
	total = lambda test: round(sum(flt(x.amount) for x in book["rows"] if test(x)), 2)
	add = lambda test: round(sum(flt(r["count"]) for r in kept if test(r)), 2)
	money = dict(capital=total(lambda x: x.kind == "fund" or x.own) + add(lambda r: r.get("own")),
		assets=total(lambda x: x.kind == "as") + add(lambda r: r["kind"] == "asset"),
		expenses=total(lambda x: x.kind not in ("as", "fund", "adv")) + add(lambda r: r["kind"] in ("expense", "supplier")),
		drawn=round(sum(r["amount"] for r in taken), 2), owed=owed + sum(e["left"] for e in expenses.open_entries(company, live) if e["source"] == "due"))
	# below zero, sales already paid part of it: the money put in is spent and the work feeds itself
	money["left"] = money["capital"] + money["owed"] - money["assets"] - money["expenses"] - money["drawn"]
	money = {k: round(v, 2) for k, v in money.items()}
	open_now = expenses.open_entries(company, live)
	money["advance"] = round(flt(book.get("advance")) + sum(e["left"] for e in open_now if e["source"] == "advance"), 2)
	from atelier import gear

	return dict(asset_from=gear.asset_from(), tools=frappe.db.get_value("Account", gear.tools(company), "account_name"), rows=kept, taken=taken, founding=book["rows"], imported=bool(book["rows"]), past=book.get("past") or [], money=money, open=open_now,
		holder=next((r.payer for r in book["rows"] if r.via), None), given=book.get("given") or 0, bought=book.get("bought") or 0)


@frappe.whitelist(methods=["POST"])
def same(voucher, value):
	"""The owner decides on a look-alike: 1 already in the founding file, 0 another payment."""
	company = _company()
	if not any(frappe.db.get_value(dt, voucher, "company") == company for dt in ("Journal Entry", "Payment Entry", "Purchase Invoice")):
		frappe.throw("الحركة غير موجودة")
	said = _choices(company)
	said[voucher] = 1 if cint(value) else 0
	frappe.db.set_default("atelier_capital_same_" + company, json.dumps(said))
	return True


@frappe.whitelist(methods=["POST"])
def assign(voucher, person):
	"""Whose money it was, for a deposit or a withdrawal recorded before the partner was asked for."""
	from atelier.simple import owner_account

	company = _company()
	if person not in PEOPLE:
		frappe.throw("اختر الشريك")
	j = frappe.db.get_value("Journal Entry", dict(name=voucher, company=company, docstatus=1), ["name", "user_remark"], as_dict=True)
	if not j or not frappe.db.exists("Journal Entry Account", dict(parent=voucher, account=owner_account(create=False) or "")):
		frappe.throw("الحركة غير موجودة")
	if "[TP-" in (j.user_remark or ""):
		frappe.throw("صاحب هذا المال محدّد")
	label, dash, rest = (j.user_remark or "رأس مال").partition(" — ")
	frappe.db.set_value("Journal Entry", voucher, "user_remark", label + " — [TP-" + person + "]" + (" " + rest if rest else ""))
	return True


def loan_account(company):
	"""What the workshop borrowed and will give back. Never income, never capital."""
	title = "قروض نردّها"
	account = frappe.db.get_value("Account", dict(company=company, account_name=title, is_group=0))
	if account:
		return expenses.account_type(account, company, "Liability")
	parent = frappe.db.sql("""select name from tabAccount where company=%s and is_group=1 and root_type='Liability' and ifnull(parent_account,'')<>''
		order by (account_number like '16%%') desc,lft limit 1""", company)
	if not parent:
		frappe.throw("لا يوجد حساب التزامات في دليل الحسابات")
	doc = frappe.get_doc(dict(doctype="Account", company=company, account_name=title, parent_account=parent[0][0], is_group=0, root_type="Liability"))
	doc.flags.ignore_permissions = True
	doc.insert()
	return doc.name


def _amount(value):
	try:
		amount = Decimal(str(value))
	except InvalidOperation:
		amount = Decimal(0)
	if not amount.is_finite() or amount <= 0 or amount != amount.quantize(Decimal(".01")):
		frappe.throw("راجع المبلغ")
	return float(amount)


def _post(company, token, source, fund, other, incoming, remark, details, original=None, replaces=None):
	"""One journal and its tracking line. The same request sent twice books once."""
	token = str(UUID(token))
	encoded = json.dumps(details, ensure_ascii=False, sort_keys=True)
	old = frappe.db.get_value(expenses.TABLE, token, ["details", "source", "company", "journal"], as_dict=True, for_update=True)
	if old:
		if (old.details, old.source, old.company) != (encoded, source, company):
			frappe.throw("تغيّرت بيانات العملية. راجع الحركة السابقة.")
		return old.journal
	if original:
		ref = next((r for r in expenses._live(company) if r.name == original and r.source == "loan"), None)
		left = ref and ref.amount - sum(r.amount for r in expenses._live(company) if r.original == original)
		if not ref or details["amount"] > left + .005:
			frappe.throw("المبلغ أكبر مما بقي من القرض")
		if getdate(details["date"]) < getdate(ref.date):
			frappe.throw("تاريخ الردّ قبل تاريخ القرض")
	if not incoming:
		from atelier import api
		api.ensure_funds(fund, details["amount"])
	a = details["amount"]
	first, second = (fund, other) if incoming else (other, fund)
	# a loan moves cash without being income or an expense, like a transfer
	journal = frappe.get_doc(dict(doctype="Journal Entry", voucher_type="Journal Entry" if source == "capital_in" else "Contra Entry", company=company, posting_date=details["date"], user_remark=remark[:300], amended_from=replaces,
		accounts=[dict(account=first, debit_in_account_currency=a), dict(account=second, credit_in_account_currency=a)]))
	journal.insert(ignore_permissions=True)
	journal.submit()
	frappe.get_doc(dict(doctype=expenses.TABLE, company=company, journal=journal.name, source=source, original=original, details=encoded,
		sync_status="local")).insert(ignore_permissions=True, set_name=token)
	return journal.name


def _fund(company, account):
	if tuple(frappe.db.get_value("Account", account, ["company", "account_type"]) or ()) not in ((company, "Cash"), (company, "Bank")):
		frappe.throw("اختر صندوقًا")
	return account


@frappe.whitelist(methods=["POST"])
def add(token, person, amount, account, date, loan=0, note=None):
	"""New money from outside the boxes. person: finance, work, or anyone's name."""
	return put(token, person, amount, account, date, loan, note)


def put(token, person, amount, account, date, loan=0, note=None, replaces=None):
	from atelier.simple import owner_account

	company = _company()
	amount, account, loan = _amount(amount), _fund(company, account), cint(loan)
	person, note = re.sub(r"[\[\]—\n]", " ", person or "").strip()[:80], (note or "").strip()[:120]
	if not person:
		frappe.throw("اكتب من وضع المال")
	if not date or getdate(date) > getdate(nowdate()):
		frappe.throw("راجع التاريخ")
	frappe.db.sql("select name from tabCompany where name=%s for update", company)
	name = PEOPLE.get(person, person)
	details = dict(amount=amount, date=str(getdate(date)), person=name, note=note, account=account, description=("قرض من " if loan else "رأس مال من ") + name, user=frappe.session.user)
	tail = " — " + note if note else ""
	if loan:
		return _post(company, token, "loan", account, loan_account(company), True, "قرض من " + name + tail, details, replaces=replaces)
	tag = "[TP-" + person + "]" if person in PEOPLE else "[TP-outside] " + name
	return _post(company, token, "capital_in", account, owner_account(), True, "رأس مال جديد — " + tag + tail, details, replaces=replaces)


@frappe.whitelist(methods=["POST"])
def repay(token, loan, amount, account, date):
	company = _company()
	amount, account = _amount(amount), _fund(company, account)
	if not date or getdate(date) > getdate(nowdate()):
		frappe.throw("راجع التاريخ")
	frappe.db.sql("select name from tabCompany where name=%s for update", company)
	person = json.loads(frappe.db.get_value(expenses.TABLE, dict(name=loan, company=company, source="loan"), "details") or "{}").get("person")
	if not person:
		frappe.throw("القرض غير موجود")
	details = dict(amount=amount, date=str(getdate(date)), person=person, account=account, description="ردّ قرض " + person, user=frappe.session.user)
	return _post(company, token, "loan_back", account, loan_account(company), False, "ردّ قرض " + person, details, original=loan)


ZIP_LIMIT, IMAGE_LIMIT = 24 * 1024 * 1024, 15 * 1024 * 1024


@frappe.whitelist(methods=["POST"])
def import_receipts():
	"""Pictures of the founding receipts in one zip, each named by its Drive file: put beside the lines that link to it."""
	company = _company()
	upload = frappe.request.files.get("file") if frappe.request else None
	if not upload:
		frappe.throw("اختر ملف الصور")
	content = upload.stream.read(ZIP_LIMIT + 1)
	if len(content) > ZIP_LIMIT:
		frappe.throw("الملف أكبر من 24 م.ب")
	return store_receipts(content, company)


def store_receipts(content, company):
	try:
		pack = zipfile.ZipFile(io.BytesIO(content))
	except zipfile.BadZipFile:
		frappe.throw("اختر ملف الصور المضغوط (‎.zip)")
	sheet = next((i for i in pack.infolist() if i.filename.lower().endswith(".xlsx") and i.file_size <= founding.UPLOAD_LIMIT), None)
	# the workbook may come with its pictures: then every line of it is looked for here too
	checked = founding.complete(founding.read(pack.read(sheet)), company) if sheet else None
	lines = {}
	for r in frappe.get_all(founding.TABLE, filters={"company": company, "receipt_url": ["is", "set"]}, fields=["name", "receipt_url"]):
		m = re.search(r"/d/([\w-]{20,})|[?&]id=([\w-]{20,})", r.receipt_url)
		if m:
			lines.setdefault(m[1] or m[2], []).append(r.name)
	if not lines:
		frappe.throw("اقرأ ملف التأسيس أولًا، ثم اختر ملف الصور")
	done, already, unknown = 0, 0, 0
	for item in pack.infolist()[:500]:
		stem, _, kind = item.filename.rsplit("/", 1)[-1].rpartition(".")
		if item.is_dir() or kind.lower() not in expenses.RECEIPT_TYPES:
			continue
		if stem not in lines or item.file_size > IMAGE_LIMIT:
			unknown += 1
			continue
		data = None
		for name in lines[stem]:
			if frappe.db.exists("File", {"attached_to_doctype": founding.TABLE, "attached_to_name": name}):
				already += 1
				continue
			data = data or pack.read(item)
			expenses.save_receipt(founding.TABLE, name, stem[:12] + "." + kind.lower(), data)
			done += 1
	return dict(done=done, already=already, unknown=unknown, **(dict(checked=checked) if checked else {}))
