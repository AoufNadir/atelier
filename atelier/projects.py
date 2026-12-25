"""The shop's projects in one place, by customer: what is being made, what waits for the customer, and what was
delivered (with its price, what is still owed and its picture). Also the one-time entry of the jobs that existed
before رقمي.

Jobs delivered before رقمي are «Past Work» records: they are shown with the projects, and what was still owed
becomes an opening debt (the same entry as «دين سابق»), so they never count as this month's sales or TVA.
Jobs still in progress become normal orders; what the customer paid on them before رقمي is a pre-program credit
linked to the order (it does not enter today's cash box, which already holds its counted opening balance)."""

import json

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, nowdate

STATES = ("active", "waiting", "done")
OLD_MODE = "__old"  # «سابقًا»: money taken before the program, already inside the counted opening balances


def program_start():
	"""The day the shop started using the program: set by the manager, else the day the first record was created."""
	d = frappe.db.get_default("atelier_start_date")
	if d:
		return getdate(d)
	first = [frappe.db.sql(f"select min(creation) from `tab{dt}` where docstatus < 2")[0][0] for dt in ("Sales Order", "Payment Entry", "Journal Entry")]
	first = [getdate(x) for x in first if x]
	return min(first) if first else getdate(nowdate())


@frappe.whitelist(methods=["POST"])
def set_program_start(date):
	_manager()
	d = getdate(date)
	if d > getdate(nowdate()):
		frappe.throw(_("تاريخ البداية في المستقبل"))
	frappe.db.set_default("atelier_start_date", str(d))
	return str(d)


def backdate(doc, method=None):
	"""A sale recorded after the fact keeps its real date (order, delivery, invoice and payment)."""
	d = frappe.flags.get("atelier_backdate")
	if not d:
		return
	if doc.doctype == "Sales Order":
		doc.transaction_date = d
		for row in doc.get("items") or []:
			if row.delivery_date and getdate(row.delivery_date) < getdate(d):
				row.delivery_date = d
		if doc.delivery_date and getdate(doc.delivery_date) < getdate(d):
			doc.delivery_date = d
	elif doc.doctype in ("Delivery Note", "Sales Invoice", "Payment Entry"):
		doc.posting_date = d
		if doc.doctype != "Payment Entry":
			doc.set_posting_time = 1
		if doc.doctype == "Sales Invoice" and doc.due_date and getdate(doc.due_date) < getdate(d):
			doc.due_date = d
		if doc.doctype == "Payment Entry" and doc.get("reference_date"):
			doc.reference_date = d


def _staff():
	from atelier import api

	api._no_worker()  # designers and production see the board, not prices and debts


def _manager():
	from atelier.simple import _manager_only

	_manager_only()


def _cfg():
	from atelier.simple import get_config

	return get_config()


def _past_owed(rows):
	"""What is still owed on each past job. The customer's payments since go to the oldest debts first, so what
	remains of the opening debt belongs to the most recent jobs."""
	from erpnext.accounts.utils import get_balance_on

	from atelier import api

	company = api._company()
	by_cust = {}
	for r in rows:
		by_cust.setdefault(r.customer, []).append(r)
	for cust, jobs in by_cust.items():
		balance = flt(get_balance_on(party_type="Customer", party=cust, company=company))
		invoices = flt(frappe.db.sql("""select sum(outstanding_amount) from `tabSales Invoice` where docstatus=1 and customer=%s
			and company=%s and outstanding_amount > 0""", (cust, company))[0][0])
		# advances held on open orders belong to those orders, not to the old debt
		held = flt(frappe.db.sql("""select sum(advance_paid) from `tabSales Order` where docstatus=1 and customer=%s and company=%s
			and per_billed < 100""", (cust, company))[0][0])
		left = max(0.0, balance - invoices + held)
		for j in sorted(jobs, key=lambda x: (getdate(x.work_date or "1900-01-01")), reverse=True):
			want = max(0.0, flt(j.amount) - flt(j.paid))
			j.owed = round(min(want, left), 2)
			left -= j.owed


@frappe.whitelist()
def projects():
	_staff()
	from atelier import api, payments
	from atelier.simple import _column_for, _deliver_col, _status_of

	cfg = _cfg()
	statuses = {s["id"]: s for s in cfg.get("statuses") or []}
	columns = {c["id"]: c for c in cfg["columns"]}
	deliver = _deliver_col(cfg)
	rows = api._order_rows({"docstatus": ["<", 2], "status": ["!=", "Closed"]}, limit=0)
	extra = {r.name: r for r in frappe.get_all("Sales Order", filters={"name": ["in", [r.name for r in rows] or [""]]},
		fields=["name", "atelier_cover", "atelier_cover_color", "atelier_column", "atelier_status", "atelier_labels"])}
	out = []
	for r in rows:
		x = extra.get(r.name) or frappe._dict()
		done = flt(r.per_delivered) >= 100 or x.atelier_column == deliver
		st = _status_of(frappe._dict(atelier_status=x.atelier_status), json.loads(x.atelier_labels or "[]"), cfg)
		first = statuses.get(st[0]) if st else None
		state = "done" if done else "waiting" if first and first.get("aside") else "active"
		total, paid = flt(r.grand_total), flt(r.paid)
		out.append({"kind": "order", "id": r.name, "title": r.atelier_subject or r.name, "customer": r.customer,
			"customer_name": r.customer_name, "state": state, "date": str(r.transaction_date), "due": str(r.delivery_date or ""),
			"status": first["name"] if first else "", "status_color": first["color"] if first else "",
				"status_id": first["id"] if first else "", "status_aside": bool(first and first.get("aside")),
			"column": columns[_column_for(frappe._dict(r, atelier_column=x.atelier_column), cfg)].get("name", ""), "amount": total, "paid": paid,
			"owed": round(max(0.0, total - paid), 2) if done else 0, "price_pending": bool(r.price_pending),
			"image": x.atelier_cover or "", "color": x.atelier_cover_color or "", "legacy": 0})
	# an archive card that became an order is shown by its order only
	past = frappe.get_all("Past Work", filters={"moved_to": ["is", "not set"]}, fields=["name", "customer", "customer_name", "title", "work_date",
		"amount", "paid", "image", "is_archive", "last_work_date"], order_by="work_date desc", limit=2000)
	_past_owed(past)
	# how many images each archive card holds (shown on its gallery tile)
	nfiles = dict(frappe.db.sql("""select attached_to_name, count(*) from `tabFile` where attached_to_doctype='Past Work'
		and attached_to_name in %s group by attached_to_name""", [[p.name for p in past if p.is_archive] or [""]]))
	for p in past:
		out.append({"kind": "past", "id": p.name, "title": p.title, "customer": p.customer, "customer_name": p.customer_name,
			"state": "archive" if p.is_archive else "done", "archive": cint(p.is_archive), "last_date": str(p.last_work_date or ""), "date": str(p.work_date or ""), "due": "", "status": "", "status_color": "", "column": "",
			"amount": flt(p.amount), "paid": round(flt(p.amount) - flt(p.owed), 2), "owed": flt(p.owed), "price_pending": False,
			"image": p.image or "", "color": "", "legacy": 1, "files": nfiles.get(p.name, 0)})
	out.sort(key=lambda p: (p["date"] or ""), reverse=True)
	custs = {}
	for p in out:
		c = custs.setdefault(p["customer"], {"customer": p["customer"], "name": p["customer_name"], "active": 0, "waiting": 0, "done": 0, "archive": 0, "owed": 0.0, "last": ""})
		c[p["state"]] += 1
		c["last"] = max(c["last"], p["date"] or "")
	# a job shows what is left on it; the customer shows his whole debt, as on every other page
	debts = payments.receivables()
	for c in custs.values():
		c["owed"] = max(0, flt((debts.get(c["customer"]) or {}).get("amount")))
	# the choices of the past-works window come from the board settings (columns and the waiting status), never a fixed list
	aside = next((x for x in cfg.get("statuses") or [] if x.get("aside")), None)
	stages = {"columns": [{"id": c["id"], "name": c.get("name") or c["id"], "color": c.get("color") or ""} for c in cfg["columns"]
		if not c.get("deliver") and not c.get("hidden")], "waiting": aside["name"] if aside else "", "deliver": (columns.get(deliver) or {}).get("name", "")}
	return {"projects": out, "customers": sorted(custs.values(), key=lambda c: c["last"], reverse=True), "stages": stages, "owed": payments.owed(debts),
		"start": str(program_start())}


# ---------------------------------------------------------------- the jobs that existed before رقمي


def _customer(name, phone=None, kind=None):
	from atelier import api

	name = (name or "").strip()
	if not name:
		frappe.throw(_("اكتب اسم العميل"))
	found = frappe.db.get_value("Customer", {"customer_name": name}) or (frappe.db.exists("Customer", name) and name)
	return found or api.save_customer({"customer_name": name, "mobile_no": phone, "customer_type": kind})


def _stage_column(cfg, want):
	"""The column a job in progress starts in: the design column, or the approval column, else the first one."""
	work = [c for c in cfg["columns"] if not c.get("deliver") and not c.get("hidden")]
	if not work:
		frappe.throw(_("لا يوجد عمود عمل في اللوحة"))
	keys = ("موافق", "approve") if want == "waiting" else ("تصميم", "design")
	return next((c["id"] for c in work if any(k in (c.get("name") or "") or k in c["id"] for k in keys)), None) or \
		(next((c["id"] for c in work if any(k in (c.get("name") or "") or k in c["id"] for k in ("تصميم", "design"))), None)) or work[0]["id"]


def _prepaid(so, customer, amount, date):
	"""What the customer paid on this job before رقمي: an advance on the order that never touched today's cash."""
	from atelier import api, opening

	company = api._company()
	from erpnext.accounts.party import get_party_account

	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Journal Entry", "company": company, "posting_date": date,
		"user_remark": _("دُفع سابقًا على «{0}»").format(frappe.db.get_value("Sales Order", so, "atelier_subject") or so)[:140],
		"accounts": [
			{"account": opening._opening_account(company), "debit_in_account_currency": amount},
			{"account": get_party_account("Customer", customer, company), "party_type": "Customer", "party": customer,
				"credit_in_account_currency": amount, "reference_type": "Sales Order", "reference_name": so, "is_advance": "Yes"}]})
	je.flags.ignore_permissions = True
	je.insert()
	je.submit()
	return je.name


def _save_one(r, cfg):
	from atelier import opening, simple

	state = r.get("state")
	if state not in ("active", "waiting", "done"):
		frappe.throw(_("اختر حالة العمل"))
	title = (r.get("title") or "").strip()[:140]
	if not title:
		frappe.throw(_("اكتب عنوان العمل"))
	amount, paid = flt(r.get("amount")), flt(r.get("paid"))
	if amount < 0 or paid < 0:
		frappe.throw(_("المبالغ لا تكون سالبة"))
	if amount and paid > amount + 0.005:
		frappe.throw(_("المدفوع أكبر من السعر في «{0}»").format(title))
	date = getdate(r.get("date") or nowdate())
	if date > getdate(nowdate()) and state == "done":
		frappe.throw(_("تاريخ التسليم في المستقبل في «{0}»").format(title))
	from atelier import api

	mode = r.get("mode") or ""
	old = (state == "done" and date < program_start()) or (state != "done" and mode == OLD_MODE)
	if paid > 0.005 and not old and not api._payment_mode_enabled(mode):
		frappe.throw(_("اختر طريقة الدفع في «{0}»").format(title))
	cid = r.get("customer_id")
	customer = cid if cid and frappe.db.exists("Customer", cid) else _customer(r.get("customer"), r.get("phone"), r.get("customer_type"))
	image = (r.get("image") or "").strip()[:500] or None
	if state == "done" and not old:
		return _sale(customer, title, amount, paid, mode, date, image, r, cfg)
	if state == "done":
		pw = frappe.get_doc({"doctype": "Past Work", "customer": customer, "title": title, "work_date": date, "amount": amount,
			"paid": paid, "image": image, "note": (r.get("note") or "").strip()[:500] or None})
		pw.flags.ignore_permissions = True
		pw.insert()
		owed = round(amount - paid, 2)
		if owed > 0.005:
			res = opening.add_opening("Customer", customer, owed, str(date), _("عمل سابق: {0}").format(title))
			pw.db_set("opening_journal", res["journal"])
		return {"kind": "past", "id": pw.name}
	steps = [x for x in cfg.get("statuses") or [] if not x.get("aside")]
	aside = next((x for x in cfg.get("statuses") or [] if x.get("aside")), None)
	status = [aside["id"]] if state == "waiting" and aside else [steps[1]["id"]] if len(steps) > 1 else []
	work = [c["id"] for c in cfg["columns"] if not c.get("deliver") and not c.get("hidden")]
	column = r.get("column") if state == "active" and r.get("column") in work else _stage_column(cfg, state)
	live = paid > 0.005 and not old  # an advance taken now goes into its cash box like any advance
	res = simple.quick_order(json.dumps({"customer": customer, "subject": title, "delivery_date": r.get("due") or None,
		"lines": [{"text": title, "qty": 1, "rate": amount if amount else ""}], "advance": paid if live else 0, "mode": mode if live else None,
		"column": column, "status": status}, ensure_ascii=False))
	so = res["sales_order"]
	if image:
		frappe.db.set_value("Sales Order", so, "atelier_cover", image)
	if paid > 0.005 and old:
		_prepaid(so, customer, paid, str(min(date, getdate(nowdate()))))
	return {"kind": "order", "id": so}


def _sale(customer, title, amount, paid, mode, date, image, r, cfg):
	"""A job finished outside the board after the program started: a real sale on its own date (order, delivery,
	invoice, and what was taken as a payment into its cash box); what is left is an ordinary debt."""
	from atelier import simple

	if amount <= 0:
		frappe.throw(_("اكتب سعر «{0}»").format(title))
	first = next(c["id"] for c in cfg["columns"] if not c.get("deliver") and not c.get("hidden"))
	frappe.flags.atelier_backdate = str(date)
	try:
		res = simple.quick_order(json.dumps({"customer": customer, "subject": title, "delivery_date": None,
			"lines": [{"text": title, "qty": 1, "rate": amount}], "advance": paid, "mode": mode or None, "column": first, "status": []}, ensure_ascii=False))
		so = res["sales_order"]
		if image:
			frappe.db.set_value("Sales Order", so, "atelier_cover", image)
		simple.move_card(so, simple._deliver_col(cfg))
	finally:
		frappe.flags.atelier_backdate = None
	return {"kind": "sale", "id": so}


@frappe.whitelist(methods=["POST"])
def save_past_works(rows):
	"""All the rows or none: one failing row undoes the others."""
	_manager()
	rows = [r for r in (frappe.parse_json(rows) or []) if (r.get("title") or r.get("customer"))]
	if not rows:
		frappe.throw(_("لا أعمال للحفظ"))
	cfg = _cfg()
	frappe.db.savepoint("past_works")
	done = []
	for i, r in enumerate(rows, 1):
		try:
			done.append(_save_one(r, cfg))
		except Exception as e:
			frappe.db.rollback(save_point="past_works")
			frappe.clear_last_message()
			msg = getattr(e, "message", None) or str(e) or type(e).__name__
			frappe.throw(_("السطر {0}: {1}. لم يُحفظ أي سطر.").format(i, msg))
	return {"saved": len(done), "rows": done}


@frappe.whitelist(methods=["POST"])
def delete_past_work(name):
	"""Removes a past job; its opening debt is reversed (a new entry, nothing deleted from the books)."""
	_manager()
	from atelier import opening

	pw = frappe.get_doc("Past Work", name)
	if pw.opening_journal and frappe.db.get_value("Journal Entry", pw.opening_journal, "docstatus") == 1 and \
			not frappe.db.exists("Journal Entry", {"reversal_of": pw.opening_journal, "docstatus": 1}):
		opening.reverse_opening(pw.opening_journal, _("حُذف العمل السابق «{0}»").format(pw.title))
	frappe.delete_doc("Past Work", name, ignore_permissions=True)
	return {"deleted": name}


@frappe.whitelist(methods=["POST"])
def reclassify_archive(name, state, amount=0, paid=0, column=None):
	"""An imported archive card whose real state is known: still in progress or waiting for the customer (it becomes an
	order on the board, its images and description go with it), or delivered with money still owed (a past job with an
	opening debt, like any job finished before رقمي). What was paid on it before is never counted into today's cash."""
	_manager()
	from atelier import opening

	pw = frappe.get_doc("Past Work", name)
	if not cint(pw.is_archive) or pw.get("moved_to"):
		frappe.throw(_("هذه البطاقة ليست في الأرشيف"))
	amount, paid = flt(amount), flt(paid)
	if amount < 0 or paid < 0:
		frappe.throw(_("المبالغ لا تكون سالبة"))
	if amount and paid > amount + 0.005:
		frappe.throw(_("المدفوع أكبر من السعر"))
	if state == "owed":
		if amount <= 0:
			frappe.throw(_("اكتب سعر العمل"))
		if paid >= amount - 0.005:
			frappe.throw(_("المدفوع يساوي السعر: لا دين على هذا العمل، فيبقى في الأرشيف"))
		date = pw.last_work_date or pw.work_date or nowdate()
		pw.db_set({"is_archive": 0, "amount": amount, "paid": paid, "work_date": date})
		res = opening.add_opening("Customer", pw.customer, round(amount - paid, 2), str(date), _("عمل سابق: {0}").format(pw.title))
		pw.db_set("opening_journal", res["journal"])
		return {"kind": "past", "id": pw.name}
	if state not in ("active", "waiting"):
		frappe.throw(_("اختر حالة العمل"))
	res = _save_one({"state": state, "title": pw.title, "customer_id": pw.customer, "amount": amount, "paid": paid, "mode": OLD_MODE,
		"column": column, "image": pw.image, "date": str(pw.work_date or nowdate())}, _cfg())
	take_archive(pw.name, res["id"])
	return {"kind": "order", "id": res["id"]}


def take_archive(name, so):
	"""The order made from an archive card takes its images, cover and description; the card is kept (moved_to) so
	a later import does not bring it back."""
	pw = frappe.get_doc("Past Work", name)
	if not cint(pw.is_archive) or pw.get("moved_to"):
		frappe.throw(_("بطاقة الأرشيف نُقلت من قبل"))
	if frappe.db.get_value("Sales Order", so, "customer") != pw.customer:
		frappe.throw(_("عميل الطلب غير عميل بطاقة الأرشيف"))
	if pw.description and not frappe.db.get_value("Sales Order", so, "atelier_description"):
		frappe.db.set_value("Sales Order", so, "atelier_description", pw.description)
	if pw.image and not frappe.db.get_value("Sales Order", so, "atelier_cover"):
		frappe.db.set_value("Sales Order", so, "atelier_cover", pw.image)
	for f in frappe.get_all("File", filters={"attached_to_doctype": "Past Work", "attached_to_name": pw.name}, pluck="name"):
		frappe.db.set_value("File", f, {"attached_to_doctype": "Sales Order", "attached_to_name": so})
	pw.db_set("moved_to", so)


@frappe.whitelist()
def archive_work(name):
	"""One archive card: its description, dates and images (read only, no money)."""
	_staff()
	pw = frappe.get_doc("Past Work", name)
	pw.check_permission("read")
	files = frappe.get_all("File", filters={"attached_to_doctype": "Past Work", "attached_to_name": name},
		fields=["name", "file_name", "file_url", "file_size"], order_by="creation asc", limit=0)
	return {"id": pw.name, "title": pw.title, "customer": pw.customer, "customer_name": pw.customer_name,
		"description": pw.description or "", "date": str(pw.work_date or ""), "last_date": str(pw.last_work_date or ""),
		"source_group": pw.source_group or "", "cover": pw.image or "", "archive": cint(pw.is_archive), "files": files}
