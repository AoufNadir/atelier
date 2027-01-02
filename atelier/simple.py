"""The simple workshop: an order board (new → in work → ready → delivered), a one-form order, customers and money.

Every screen still writes real ERPNext documents (Sales Order, Delivery Note, Sales Invoice, Payment Entry),
but the person using it never handles them: moving a card to «سُلّم» delivers and invoices in one step.
"""

import re
import json
import time

import frappe
from frappe.rate_limiter import rate_limit
from frappe import _
from frappe.utils import add_days, add_to_date, cint, flt, get_first_day, get_last_day, getdate, now_datetime, nowdate

from atelier import production
from atelier import production_folders as production_files


class _Api:
	"""atelier.api imports this module at its end, so it is looked up on use."""

	def __getattr__(self, name):
		from atelier import api

		return getattr(api, name)


api = _Api()

COLUMNS = {"new": "جديد", "work": "طباعة", "ready": "جاهز للتسليم", "done": "سُلّم"}
GENERAL_ITEM = "SRV-GENERAL"


def custom_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Sales Order": [
		{"fieldname": "atelier_assignee", "label": "من يعمل عليه", "fieldtype": "Data", "insert_after": "atelier_stage", "module": "Atelier"},
	]})


def column_of(stage, per_delivered=0):
	if flt(per_delivered) >= 100 or stage == "سُلّم":
		return "done"
	if stage == "جاهز للتسليم":
		return "ready"
	if not stage or stage == "جديد":
		return "new"
	return "work"


@frappe.whitelist()
def board():
	"""Open orders plus what was delivered in the last two weeks."""
	rows = api._order_rows({"docstatus": ["<", 2], "status": ["not in", ["Closed"]]}, limit=400)
	since = add_days(nowdate(), -14)
	names = [r.name for r in rows]
	extra = dict(frappe.get_all("Sales Order", filters={"name": ["in", names or [""]]}, fields=["name", "atelier_assignee"], as_list=True))
	out = []
	for r in rows:
		r.column = column_of(r.atelier_stage, r.per_delivered)
		if r.column == "done" and str(r.transaction_date) < since and flt(r.paid) >= flt(r.grand_total) - 0.005:
			continue
		r.assignee = extra.get(r.name)
		out.append(r)
	return out


def _general_item():
	if not frappe.db.exists("Item", GENERAL_ITEM):
		group = "خدمات" if frappe.db.exists("Item Group", "خدمات") else frappe.db.get_value("Item Group", {"is_group": 0})
		frappe.get_doc({"doctype": "Item", "item_code": GENERAL_ITEM, "item_name": "عمل طباعة", "item_group": group,
			"stock_uom": "Nos", "is_stock_item": 0, "is_sales_item": 1, "is_purchase_item": 0}).insert(ignore_permissions=True)
	return GENERAL_ITEM


def _check_finishes(rows):
	"""Consecutive finishing lines belong to the preceding production line."""
	from atelier.materials import _recipe

	parent = None
	for row in rows:
		if row.get("stock_role") != "finish":
			parent = row if not row.get("stock_role") and (row.get("text") or "").strip() else None
			continue
		if not parent:
			frappe.throw(_("اختر بند الطباعة قبل إضافة التشطيب."))
		code = row.get("material")
		if code == parent.get("material") or (parent.get("item_code") and
				any(part["item_code"] == code for part in _recipe(parent["item_code"]))):
			frappe.throw(_("هذه المادة محسوبة في البند أو وصفته. استخدم البيع المباشر للكمية الإضافية."))


def _stock_line(row, qty):
	role = row.get("stock_role")
	code = row.get("material")
	if (role not in ("sale", "finish") or not isinstance(code, str) or not code
			or row.get("item_code") not in (None, "", GENERAL_ITEM) or row.get("montage") is not None):
		frappe.throw(_("راجع بند المخزون."))
	unit = frappe.db.get_value("Item", {"name": code, "disabled": 0, "is_stock_item": 1}, "stock_uom")
	if not unit or (row.get("unit") and row["unit"] != unit):
		frappe.throw(_("تغيّرت المادة أو وحدتها. اخترها مجددًا من المخزون."))
	if qty <= 0 or qty != round(qty, 3) or (qty != int(qty) and
			frappe.db.get_value("UOM", unit, "must_be_whole_number")):
		frappe.throw(_("راجع الكمية بوحدة {0}").format(unit))
	if role == "sale" and frappe.db.get_value("Item", code, "atelier_family") == "bottle" and qty != int(qty):
		frappe.throw(_("أدخل عدد القارورات كاملًا."))
	return {"atelier_stock_role": role, "atelier_unit": unit, "atelier_material": code}


def _order_lines(d, order=None):
	"""One line per service or free text. The older one-line form still works."""
	rows = d.get("lines")
	if rows is None:
		rows = [{"text": d.get("what"), "qty": 1, "rate": d.get("price")}]
	from atelier.montage import order_plan

	_check_finishes(rows)
	previous = {i.name: i.get("atelier_montage") for i in order.items} if order else {}
	lines = []
	for row in rows:
		text = (row.get("text") or "").strip()[:280]
		code = row.get("item_code")
		if not text and not code:
			continue
		if code and not frappe.db.get_value("Item", code, "is_sales_item"):
			frappe.throw(_("خدمة غير صالحة"))
		rate = row.get("rate")
		line = {"item_code": code or _general_item(), "qty": flt(row.get("qty")) or 1, "description": text,
			"rate": None if rate in (None, "") else api._amount(rate)}
		if row.get("stock_role"):
			line.update(_stock_line(row, api._amount(row.get("qty"))))
		else:
			line.update(_measure(row, line["qty"]))
			line["atelier_way"] = str(row.get("way") or "").strip()[:60] or None
		if row.get("material") and not row.get("stock_role"):  # optional: which stock material this line will use, and how many fit on a sheet
			if not frappe.db.has_column("Sales Order Item", "atelier_material"):
				line_fields()
			line["atelier_material"] = row["material"] if frappe.db.exists("Item", {"name": row["material"], "is_stock_item": 1}) else None
			line["atelier_per_sheet"] = max(1, flt(row.get("per")) or 1)
		if row.get("montage") is not None:
			options = row["montage"]
			prior = previous.get(row.get("row"))
			company = order.company if order else None
			if not frappe.db.has_column("Sales Order Item", "atelier_montage"):
				line_fields()
			if isinstance(options, dict) and "item_code" in options:
				line["atelier_montage"] = order_plan(options, line, prior, company)
			else:
				from atelier.montage import for_line

				line["atelier_montage"] = for_line(line, options, company=company)
		if (row.get("additions") or row.get("delivery")) and not row.get("stock_role"):
			from atelier import additions

			if not frappe.db.has_column("Sales Order Item", additions.FIELD):
				line_fields()
			line[additions.FIELD] = additions.pack(row.get("additions"), line, row.get("delivery"))
		_allow_fraction(line)
		lines.append(line)
	return lines


def _allow_fraction(line):
	"""A service sold by the m² or the metre has a fractional quantity (2 × 0.85 = 1.7). ERPNext refuses that when the
	service's unit is a whole-number unit like Nos: let that unit take fractions, for services only (stock items keep their rule)."""
	qty = flt(line.get("qty"))
	if abs(qty - round(qty)) < 1e-9:
		return
	item = frappe.db.get_value("Item", line["item_code"], ["stock_uom", "is_stock_item"], as_dict=True)
	if item and not item.is_stock_item and cint(frappe.db.get_value("UOM", item.stock_uom, "must_be_whole_number")):
		frappe.db.set_value("UOM", item.stock_uom, "must_be_whole_number", 0)


LINE_FIELDS = [
	{"fieldname": "atelier_stock_role", "label": "نوع بند المخزون", "fieldtype": "Data", "hidden": 1},
	{"fieldname": "atelier_unit", "label": "الوحدة", "fieldtype": "Data", "insert_after": "description"},
	{"fieldname": "atelier_width", "label": "العرض", "fieldtype": "Float", "insert_after": "atelier_unit"},
	{"fieldname": "atelier_height", "label": "الارتفاع", "fieldtype": "Float", "insert_after": "atelier_width"},
	{"fieldname": "atelier_length", "label": "الطول", "fieldtype": "Float", "insert_after": "atelier_height"},
	{"fieldname": "atelier_pieces", "label": "القطع", "fieldtype": "Float", "insert_after": "atelier_length"},
	{"fieldname": "atelier_size", "label": "المقاس", "fieldtype": "Data", "insert_after": "atelier_pieces"},
	{"fieldname": "atelier_category", "label": "التصنيف", "fieldtype": "Data", "insert_after": "atelier_size"},
	{"fieldname": "atelier_material", "label": "المادة", "fieldtype": "Data", "insert_after": "atelier_category"},
	{"fieldname": "atelier_per_sheet", "label": "في كل ورقة", "fieldtype": "Float", "insert_after": "atelier_material"},
	{"fieldname": "atelier_way", "label": "طريقة الطباعة", "fieldtype": "Data", "insert_after": "atelier_per_sheet"},
	{"fieldname": "atelier_additions", "label": "إضافات البند", "fieldtype": "Long Text", "insert_after": "atelier_way", "hidden": 1, "read_only": 1, "print_hide": 1},
]
MONTAGE_FIELD = {"fieldname": "atelier_montage", "label": "مونتاج اللفّات", "fieldtype": "Long Text",
	"insert_after": "atelier_per_sheet", "module": "Atelier", "hidden": 1, "no_copy": 1, "read_only": 1}
LINE_KEYS = [f["fieldname"] for f in LINE_FIELDS] + [MONTAGE_FIELD["fieldname"]]


def line_fields():
	"""Unit, size and category on every selling line; ERPNext copies same-named fields from the order to the delivery note and invoice."""
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	fields = [{**f, "module": "Atelier"} for f in LINE_FIELDS]
	selling = ("Quotation Item", "Sales Order Item", "Delivery Note Item", "Sales Invoice Item")
	create_custom_fields({dt: fields for dt in selling})
	# 2,980 for 3 m² is 993.333333 a metre: with two decimals the client would pay 2,980.02
	for dt in selling:
		for field in ("rate", "base_rate", "net_rate", "base_net_rate"):
			if not frappe.db.exists("Property Setter", {"doc_type": dt, "field_name": field, "property": "precision"}):
				frappe.make_property_setter({"doctype": dt, "fieldname": field, "property": "precision", "value": "9", "property_type": "Select"},
					validate_fields_for_doctype=False)
	create_custom_fields({"Sales Order Item": [MONTAGE_FIELD], "Sales Order": [{
		"fieldname": "atelier_expected_stock", "fieldtype": "Data", "label": "تقدير صرف المواد",
		"module": "Atelier", "hidden": 1, "read_only": 1, "no_copy": 1, "permlevel": 1},
		{"fieldname": "atelier_delivery", "fieldtype": "Currency", "label": "توصيل على حساب الورشة",
		"module": "Atelier", "hidden": 1, "read_only": 1, "print_hide": 1, "no_copy": 1}]})
	create_custom_fields({"Item": [{"fieldname": "atelier_category", "label": "التصنيف", "fieldtype": "Data", "insert_after": "item_group", "module": "Atelier"}]})


def _g(v):
	return ("%g" % flt(v))


def _measure(row, qty):
	"""qty from the unit: area = width x height x pieces, length = length x pieces, count = the quantity typed."""
	name = (row.get("unit") or "").strip()
	unit = next((u for u in units() if u["name"] == name), None)
	if not unit:
		return {"atelier_category": (row.get("category") or "").strip()[:60] or None} if row.get("category") else {}
	out = {"atelier_unit": unit["name"], "atelier_category": (row.get("category") or "").strip()[:60] or None}
	sym = "سم" if unit.get("scale") == "cm" else "م"
	pieces = flt(row.get("pieces")) or 1
	if unit["calc"] == "count":
		options = row.get("montage") or {}
		if isinstance(options, dict) and options.get("studio") and options.get("kind") == "roll":
			out.update(atelier_width=flt(row.get("width")), atelier_height=flt(row.get("height")))
		elif row.get("material") and not options and flt(row.get("length")) > 0:
			from atelier import materials
			if materials._cfg_family(row["material"]) == "roll":
				width = materials._cfg_of(row["material"])["width"]
				feed = materials.piece_feed(row["material"], width, row["length"])
				out.update(atelier_length=feed["length"], atelier_width=width * 1000)
	if unit["calc"] == "area":
		w, h = flt(row.get("width")), flt(row.get("height"))
		if w <= 0 or h <= 0:
			frappe.throw(_("اكتب العرض والارتفاع للبند «{0}»").format(row.get("text") or ""))
		out.update(atelier_width=w, atelier_height=h, atelier_pieces=pieces, qty=round(w * h * pieces, 4),
			atelier_size="%s×%s %s · %s قطعة" % (_g(w), _g(h), sym, _g(pieces)))
	elif unit["calc"] == "length":
		ln = flt(row.get("length"))
		if ln <= 0:
			frappe.throw(_("اكتب الطول للبند «{0}»").format(row.get("text") or ""))
		out.update(atelier_length=ln, atelier_pieces=pieces, qty=round(ln * pieces, 4),
			atelier_size="%s %s · %s قطعة" % (_g(ln), sym, _g(pieces)))
	return out


def _order_subject(lines):
	from atelier.additions import is_delivery

	lines = [x for x in lines if not is_delivery(x)]
	if not lines:
		return ""
	first = lines[0]["description"] or frappe.db.get_value("Item", lines[0]["item_code"], "item_name")
	return first[:120] + (f" +{len(lines) - 1}" if len(lines) > 1 else "")


@frappe.whitelist(methods=["POST"])
def quick_order(data):
	"""One short form: customer, what, price, advance, due date, who works on it, tags."""
	d = frappe.parse_json(data)
	api._require_order_creation()
	lines = _order_lines(d)
	mode = d.get("mode")
	res = api._create_order({
		"customer": d.get("customer"), "new_customer": d.get("new_customer") or {},
		"subject": (d.get("subject") or "").strip()[:120] or _order_subject(lines), "delivery_date": d.get("delivery_date"), "no_steps": 1, "items": lines,
		"advance": {"amount": d.get("advance"), "mode_of_payment": mode},
	}, with_montage=True)
	so = res["sales_order"]
	_apply_customer_note(so)
	from atelier.materials import snapshot_materials
	snapshot_materials(so)
	if any(r.get("rollQuote") for r in d.get("lines") or []):
		from atelier.pricing_followup import freeze_roll_costs
		freeze_roll_costs(so, d["lines"])
	if any(r.get("work") or r.get("rollQuote") for r in d.get("lines") or []) or d.get("workExtra"):
		from atelier.labour import freeze
		freeze(so,d["lines"],d.get("workExtra") or 0)
	elif any(r.get("service") for r in d.get("lines") or []):
		from atelier.labour import record_services
		record_services(so,d["lines"])
	from atelier import additions
	additions.set_delivery(so, d.get("delivery"))
	additions.freeze(so)
	column = d.get("column")
	if column:
		cfg = get_config()
		if column not in [c["id"] for c in cfg["columns"]] or column == _deliver_col(cfg):
			frappe.throw(_("لا يمكن بدء الطلب من هذا العمود"))
		if _ready_column(cfg, column):
			move_card(so, column)
		else:
			frappe.db.set_value("Sales Order", so, "atelier_column", column)
	if d.get("assignee"):
		frappe.db.set_value("Sales Order", so, "atelier_assignee", d["assignee"].strip()[:80])
	if (d.get("description") or "").strip():
		frappe.db.set_value("Sales Order", so, "atelier_description", d["description"].strip()[:5000])
	checklist = [{"text": str(t).strip()[:200], "done": 0} for t in (d.get("checklist") or []) if str(t).strip()]
	if checklist:
		frappe.db.set_value("Sales Order", so, "atelier_checklist", json.dumps(checklist, ensure_ascii=False))
	if d.get("tags"):
		production.set_tags(so, json.dumps(d["tags"], ensure_ascii=False))
	if d.get("status") or d.get("labels"):
		cfg = get_config()
		st = [x for x in (d.get("status") or []) if x in {s["id"] for s in cfg["statuses"]}]
		lb = [x for x in (d.get("labels") or []) if x in {l["id"] for l in cfg["labels"]}]
		if st:
			frappe.db.set_value("Sales Order", so, "atelier_status", ",".join(st))
		if lb:
			frappe.db.set_value("Sales Order", so, "atelier_labels", json.dumps(lb))
	if d.get("from_archive"):
		from atelier.projects import take_archive

		take_archive(d["from_archive"], so)
	if d.get("proofs"):
		from atelier.layout_library import initial
		initial("Sales Order",so,d["proofs"])
	from atelier.montage_saved import sync_order
	sync_order(so, source=frappe.flags.get("montage_offer"))
	return res


@frappe.whitelist(methods=["POST"])
def move(name, column):
	"""Drag a card. «سُلّم» = delivery note + invoice (advances deducted), so nobody handles paperwork."""
	if column not in COLUMNS:
		frappe.throw(_("عمود غير معروف"))
	api.lock_order(name)  # a double click or two people delivering at once: one delivery, one invoice
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	if column_of(so.atelier_stage, so.per_delivered) == "done":
		frappe.throw(_("هذا الطلب سُلّم ولا يمكن إرجاعه"))
	if column == "done":
		api.confirm_if_priced(so)
		if so.docstatus == 0:
			frappe.throw(_("حدد سعر الطلب قبل تسليمه"))
		if so.per_delivered < 100:
			api.deliver_order(name)
		so.reload()
		if so.per_billed < 100:
			api.invoice_order(name)
	so.reload()
	so.db_set("atelier_stage", COLUMNS[column])
	return column


@frappe.whitelist()
def partial_info(name):
	"""Lines of an order with what was delivered and what is left, for «تسليم جزء»."""
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	no_worker()
	whole = lambda u: bool(frappe.db.get_value("UOM", u, "must_be_whole_number"))  # noqa: E731
	return {"name": so.name, "customer_name": so.customer_name, "title": so.get("atelier_subject") or so.name,
		"lines": [{"row": i.name, "item_name": frappe.utils.strip_html(i.description or "") or i.item_name, "qty": flt(i.qty),
			"delivered": flt(i.delivered_qty), "left": flt(i.qty) - flt(i.delivered_qty), "rate": flt(i.rate), "whole": whole(i.uom)}
			for i in so.items]}


@frappe.whitelist(methods=["POST"])
def partial_deliver(name, qtys, expected=None):
	"""Deliver some lines now: a delivery note for them and an invoice for exactly what it delivered (the order's
	advances deducted up to that invoice). The card stays on the board until the rest is delivered."""
	api.lock_order(name)
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	no_worker()
	if so.docstatus != 1:
		frappe.throw(_("حدد سعر الطلب قبل تسليمه"))
	info = {l["row"]: l for l in partial_info(name)["lines"]}
	qtys = api._document_quantities(qtys)
	api._check_remaining(info, qtys, expected)
	if not qtys:
		frappe.throw(_("اختر كمية بند واحد على الأقل"))
	for row, q in qtys.items():
		if row not in info or q > info[row]["left"] + 1e-9:
			frappe.throw(_("الكمية أكبر من الباقي للتسليم"))
		if info[row]["whole"] and q != int(q):
			frappe.throw(_("وحدة «{0}» لا تقبل الكسور: اكتب عددًا صحيحًا").format(info[row]["item_name"]))
	dn = api.deliver_order(name, json.dumps(qtys))
	inv = api.invoice_order(name, delivery_note=dn)
	so.reload()
	_log(name, _("سلّم جزءًا من الطلب — فاتورة {0}").format(inv))
	if so.per_delivered >= 100:  # everything delivered: the card goes to the delivery column like a drag would
		so.db_set("atelier_stage", COLUMNS["done"])
		col = _deliver_col(get_config())
		if col:
			frappe.db.set_value("Sales Order", name, "atelier_column", col)
	return {"delivery_note": dn, "invoice": inv, "complete": so.per_delivered >= 100,
		"outstanding": flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount"))}


@frappe.whitelist(methods=["POST"])
def update_order(name, assignee=None, price=None):
	"""Change who works on it, or give a price to an order saved without one (then it is confirmed)."""
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	if assignee is not None:
		so.db_set("atelier_assignee", (assignee or "").strip()[:80] or None)
	if price not in (None, "") and so.docstatus == 0:
		if flt(price) < 0:
			frappe.throw(_("السعر لا يكون سالبًا"))
		# The price is the order's total: lines already priced keep their rate, the rest share what remains.
		pending = [r for r in so.items if r.atelier_price_pending]
		remaining = flt(price) - sum(flt(r.qty) * flt(r.rate) for r in so.items if not r.atelier_price_pending)
		if remaining < 0:
			frappe.throw(_("السعر أقل من مجموع البنود المسعّرة"))
		units = sum(flt(r.qty) for r in pending)
		rates = {r.name: remaining / units for r in pending}
		api.price_order(name, json.dumps(rates))
		api.confirm_order(name)
	return name


@frappe.whitelist()
def money():
	"""This month's in/out from the cash and bank accounts, the latest movements, and who owes money."""
	api._require("GL Entry")
	company = api._company()
	start, end = get_first_day(nowdate()), get_last_day(nowdate())
	cash = [r[0] for r in frappe.db.sql("select name from `tabAccount` where company=%s and account_type in ('Cash','Bank') and is_group=0", company)] or [""]

	def one(sql, *args):
		return flt(frappe.db.sql(sql, args)[0][0])

	cash_in = one("select sum(debit) from `tabGL Entry` where is_cancelled=0 and is_opening='No' and posting_date between %s and %s and account in %s", start, end, cash)
	cash_out = one("select sum(credit) from `tabGL Entry` where is_cancelled=0 and is_opening='No' and posting_date between %s and %s and account in %s", start, end, cash)
	moves = frappe.db.sql(
		"""select gle.voucher_type, gle.voucher_no, gle.posting_date, sum(gle.debit - gle.credit) amount,
		max(gle.remarks) remarks, max(gle.owner) owner
		from `tabGL Entry` gle where gle.is_cancelled=0 and gle.account in %s
		group by gle.voucher_type, gle.voucher_no, gle.posting_date order by gle.posting_date desc, max(gle.creation) desc limit 25""",
		[cash], as_dict=True)
	_transfer_amounts(moves, cash, frappe.get_all("Account", filters={"name": ["in", cash]}, fields=["name", "account_name"]))
	for m in moves:
		m.title = m.get("title") or _title(m)
		m.by = frappe.utils.get_fullname(m.owner)
		m.mode = frappe.db.get_value("Payment Entry", m.voucher_no, "mode_of_payment") if m.voucher_type == "Payment Entry" else None
	return {
		"month": str(start), "cash_balance": one("select sum(debit - credit) from `tabGL Entry` where is_cancelled=0 and account in %s", cash),
		"income": cash_in, "expenses": cash_out, "profit": cash_in - cash_out,
		"payers": cint(one("""select count(distinct party) from `tabPayment Entry` where docstatus=1 and payment_type='Receive'
			and party_type='Customer' and posting_date between %s and %s""", start, end)),
		"moves": moves,
	}


def _transfer_amounts(moves, funds, accs):
	"""Money moved from one fund to another adds up to zero over the funds: show what moved, and from where to where."""
	names = {a.name: a.account_name for a in accs}
	for m in moves:
		if abs(flt(m.amount)) > 0.005:
			continue
		legs = frappe.db.sql("""select account, sum(debit) d, sum(credit) c from `tabGL Entry` where is_cancelled=0 and voucher_no=%s
			and account in %s group by account""", (m.voucher_no, funds), as_dict=True)
		moved = sum(flt(l.d) for l in legs)
		if moved > 0.005:
			src = next((names.get(l.account, l.account) for l in legs if flt(l.c) > 0.005), "")
			dst = next((names.get(l.account, l.account) for l in legs if flt(l.d) > 0.005), "")
			m.amount, m.transfer = moved, 1
			m.title = _("تحويل من {0} إلى {1}").format(src, dst)


def _title(m):
	if m.voucher_type == "Payment Entry":
		pe = frappe.db.get_value("Payment Entry", m.voucher_no, ["party_name", "payment_type", "party_type"], as_dict=True) or {}
		if pe.get("payment_type") == "Receive":
			return _("دفعة من {0}").format(pe.get("party_name") or "")
		return _("دفع إلى {0}").format(pe.get("party_name") or "")
	if m.voucher_type == "Journal Entry":
		remark = frappe.db.get_value("Journal Entry", m.voucher_no, "user_remark")
		text = (remark or m.remarks or _("مصروف")).split("\n")[0]
		for tag, partner in (("[TP-finance]", "الشريك المالي"), ("[TP-work]", "الشريك بالعمل")):
			text = text.replace(tag + " ", partner + " · ").replace(tag, partner)
		return text[:80]
	return m.remarks or m.voucher_type


def demo():
	frappe.set_user("Administrator")
	custom_fields()
	people = [m["name"] for m in production._team()] or ["سمير"]
	for i, so in enumerate(frappe.get_all("Sales Order", filters={"docstatus": ["<", 2]}, pluck="name")):
		frappe.db.set_value("Sales Order", so, "atelier_assignee", people[i % len(people)])
	frappe.db.commit()


# ---------------------------------------------------------------- Trello-style board: custom columns, labels, card details
# The manager shapes the board (columns, labels, team). A card is a Sales Order; its column, labels, members,
# description and checklist live in custom fields, its files are Frappe attachments, its comments and activity
# are Frappe Comments. Only the column marked «deliver» touches accounting (delivery note + invoice).

COLORS = ["#F5D547", "#F59E0B", "#E5484D", "#2563EB", "#22A06B", "#D7F1A8", "#9B87F5", "#5C5670", "#1597A6", "#C2410C"]
DEFAULT_CONFIG = {
	"columns": [
		{"id": "c-new", "name": "جديد", "color": "#9A94AC"},
		{"id": "c-design", "name": "تصميم", "color": "#9B87F5"},
		{"id": "c-approve", "name": "موافقة العميل", "color": "#1597A6"},
		{"id": "c-work", "name": "طباعة", "color": "#F59E0B"},
		{"id": "c-finish", "name": "تشطيب", "color": "#C2410C"},
		{"id": "c-ready", "name": "جاهز", "color": "#2563EB"},
		{"id": "c-done", "name": "سُلّم", "color": "#22A06B", "deliver": 1},
	],
	"labels": [
		# where the card is inside its column's stage; «ننتظر العميل» is set by hand, the others follow one click each
		{"id": "l-wait", "name": "لم يبدأ", "color": "#98A2B3"},
		{"id": "l-cours", "name": "قيد العمل", "color": "#2E90FA"},
		{"id": "l-done", "name": "انتهى", "color": "#12B76A"},
		{"id": "l-valid", "name": "ننتظر العميل", "color": "#F79009", "aside": 1},
		{"id": "l-urgent", "name": "عاجل", "color": "#E5484D"},
		{"id": "l-important", "name": "مهم", "color": "#C2410C"},
		{"id": "l-approve", "name": "في انتظار موافقة العميل", "color": "#1597A6"},
	],
}
CARD_FIELDS = [
	{"fieldname": "atelier_column", "label": "عمود اللوحة", "fieldtype": "Data", "insert_after": "atelier_assignee"},
	{"fieldname": "atelier_labels", "label": "الحالات", "fieldtype": "Small Text", "insert_after": "atelier_column"},
	{"fieldname": "atelier_members", "label": "الأعضاء", "fieldtype": "Small Text", "insert_after": "atelier_labels"},
	{"fieldname": "atelier_description", "label": "الوصف", "fieldtype": "Text", "insert_after": "atelier_members"},
	{"fieldname": "atelier_checklist", "label": "قائمة المهام", "fieldtype": "Text", "insert_after": "atelier_description"},
	{"fieldname": "atelier_cover", "label": "الغلاف", "fieldtype": "Data", "insert_after": "atelier_checklist"},
	{"fieldname": "atelier_due_time", "label": "ساعة التسليم", "fieldtype": "Time", "insert_after": "atelier_cover"},
]


def board_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Sales Order": [{**f, "module": "Atelier"} for f in CARD_FIELDS]})


def _is_manager():
	# a manager given from «الإعدادات ← الفريق» is a manager even where Item Price rights differ by ERPNext version
	return app_role() == "manager" or bool(frappe.has_permission("Item Price", "write"))


# new sites start with Arabic statuses; older sites keep the names they stored (all editable)
STATUS_NAMES = ("En attente", "En cours", "En validation", "Terminé", "بالانتظار", "قيد العمل", "للمراجعة", "منتهٍ", "لم يبدأ", "ننتظر العميل", "انتهى")
COVER_COLORS = ("#0F6E56", "#534AB7", "#993C1D", "#185FA5", "#993556", "#5F5E5A", "#854F0B", "#3B6D11")


def get_config():
	try:
		cfg = json.loads(frappe.db.get_default("atelier_board") or "null")
	except ValueError:
		cfg = None
	cfg = cfg or json.loads(json.dumps(DEFAULT_CONFIG))
	if "statuses" not in cfg:  # before statuses: the En cours / Terminé labels become the card's status
		cfg["statuses"] = [l for l in cfg["labels"] if l["name"] in STATUS_NAMES] or [
			{"id": "s-cours", "name": "En cours", "color": "#BA7517"}, {"id": "s-done", "name": "Terminé", "color": "#3B6D11"}]
		cfg["labels"] = [l for l in cfg["labels"] if l["name"] not in STATUS_NAMES]
	return cfg


def _status_of(so, labels, cfg):
	"""A card's statuses, in the board's order. Stored as comma-separated ids; "-" means none chosen."""
	ids = [s["id"] for s in cfg["statuses"]]
	raw = so.get("atelier_status")
	if raw == "-":
		return []
	have = set((raw or "").split(",")) if raw else {x for x in labels if x in ids}
	return [i for i in ids if i in have]


def _deliver_col(cfg):
	return next((c["id"] for c in cfg["columns"] if c.get("deliver")), None)


def _jl(raw):
	try:
		v = json.loads(raw or "[]")
		return v if isinstance(v, list) else []
	except ValueError:
		return []


def _column_for(so, cfg):
	"""The card's column; orders from before the board get one from their stage."""
	ids = [c["id"] for c in cfg["columns"]]
	if so.get("atelier_column") in ids:
		return so.atelier_column
	if flt(so.get("per_delivered")) >= 100 or so.get("atelier_stage") == "سُلّم":
		return _deliver_col(cfg) or ids[-1]
	old = column_of(so.get("atelier_stage"), so.get("per_delivered"))
	work = [i for i in ids if i != _deliver_col(cfg)]
	return {"new": work[0], "work": work[min(1, len(work) - 1)], "ready": work[-1]}.get(old, work[0])


def _log(name, text):
	frappe.get_doc({"doctype": "Comment", "comment_type": "Info", "reference_doctype": "Sales Order", "reference_name": name,
		"content": text}).insert(ignore_permissions=True)


def _follow_reason(card, cfg):
	if card["per_delivered"] >= 100 or card["column"] == _deliver_col(cfg):
		return None
	if card["column"] == "c-ready":
		return "ready"
	if card["column"] == "c-approve" or "l-approve" in card["labels"]:
		return "approval"
	if "l-valid" in card["status"] or "l-valid" in card["labels"]:
		return "waiting"


def _reminder_history(names, lock=False):
	from frappe.utils import now_datetime
	from datetime import timedelta

	if not names:
		return {}
	if lock:
		for name in sorted(set(names)):
			frappe.db.sql("select name from `tabSales Order` where name=%s for update", (name,))
	rows = frappe.db.sql("""select reference_name, creation, content from `tabComment`
		where reference_doctype='Sales Order' and comment_type='Info'
		and reference_name in %s and content like %s order by creation desc""" + (" for update" if lock else ""),
		(list(names), "متابعة · %"), as_dict=True)
	history = {}
	for row in rows:
		action = row.content.split(" · ")[1]
		h = history.setdefault(row.reference_name, {})
		if action in ("إيقاف", "استئناف"):
			h.setdefault("paused", action == "إيقاف")
		if action == "تم الإرسال" and "last" not in h:
			h.update(last=str(row.creation)[:16], recent=row.creation > now_datetime()-timedelta(hours=24))
	if lock and any(h.get("recent") or h.get("paused") for h in history.values()):
		frappe.throw(_("أحد الطلبات موقوف المتابعة أو سُجّل له تذكير خلال 24 ساعة."))
	return history


@frappe.whitelist(methods=["POST"])
def project_reminder(name, names=None, customer=None, reason=None):
	if app_role() != "manager":
		raise frappe.PermissionError
	board_data = board2()
	cfg = board_data["config"]
	states = {x["id"]: x["name"] for x in cfg["statuses"]}
	def kind(c):
		if c["per_delivered"] > 0:
			return "partial"
		if c["column"] == "c-ready":
			return "ready"
		if c["column"] == "c-approve" or "l-approve" in c["labels"]:
			return "approval"
		first = next(iter(c["status"]), "")
		if first == "l-valid":
			return "waiting"
		if "متوقف" in states.get(first, ""):
			return "stop"
		return "work"

	cards = {c["name"]: c for c in board_data["cards"] if c["customer"] and
		c["column"] != _deliver_col(cfg) and c["per_delivered"] < 100}
	if name not in cards:
		frappe.throw(_("هذا الطلب لم يعد متاحًا للتذكير."))
	main = cards[name]
	client = frappe.get_doc("Customer", main["customer"])
	client.check_permission("read")
	group = {k:c for k,c in cards.items() if c["customer"] == client.name and
		c["column"] == main["column"] and kind(c) == kind(main)}
	if names is not None:
		selected = frappe.parse_json(names)
		if (not isinstance(selected, list) or not 1 <= len(selected) <= 50 or name not in selected
			or not all(isinstance(n, str) and n in group for n in selected)
			or customer != client.name or reason != kind(main)):
			frappe.throw(_("تغيّرت بيانات التذكير. أعد فتح البطاقة."))
		for n in sorted(set(selected)):
			frappe.get_doc("Sales Order", n).check_permission("write")
		_reminder_history(selected, lock=True)
		for n in sorted(set(selected)):
			_log(n, "متابعة · تم الإرسال · " + (_follow_reason(group[n], cfg) or reason))
	history = _reminder_history(group)
	return dict(customer=client.name, client=client.customer_name, phone=client.mobile_no,
		reason=kind(main), rows=[dict(name=n, title=c["title"], cover=c["cover"],
			**history.get(n, {})) for n,c in group.items()])


@frappe.whitelist(methods=["POST"])
def client_followups(names=None, action=None, customer=None):
	"""Board-scoped, manual handoff only. Never contact a customer on the server."""
	if app_role() != "manager":
		frappe.throw(_("المتابعة للمدير فقط"), frappe.PermissionError)
	board_data = board2()
	cards = {c["name"]: c for c in board_data["cards"] if c.get("customer")
		and _follow_reason(c, board_data["config"])}
	labels = {"sent": "تم الإرسال", "called": "اتصال", "later": "تأجيل", "stop": "إيقاف", "resume": "استئناف"}
	if action:
		selected = frappe.parse_json(names)
		if action not in labels or not isinstance(selected, list) or not 1 <= len(selected) <= 50:
			frappe.throw(_("راجع اختيار المتابعة"))
		if action == "sent" and all(isinstance(n, str) and n in cards and cards[n]["customer"] == customer for n in selected):
			_reminder_history(selected, lock=True)
		for name in sorted(set(selected)):
			if name not in cards or cards[name]["customer"] != customer:
				frappe.throw(_("تغيّر الطلب، حدّث المتابعة"))
			frappe.get_doc("Sales Order", name).check_permission("write")
			_log(name, "متابعة · " + labels[action] + " · " + _follow_reason(cards[name], board_data["config"]))
	history = {}
	for e in frappe.get_all("Comment", filters={"reference_doctype":"Sales Order", "reference_name":["in",list(cards) or [""]],
			"comment_type":"Info", "content":["like","متابعة · %"]},
			fields=["reference_name","content","creation"], order_by="creation desc"):
		name = e.reference_name
		if name not in cards:
			continue
		parts = e.content.split(" · ")
		if len(parts) == 3 and parts[2] == _follow_reason(cards[name], board_data["config"]):
			history.setdefault(name, []).append({"label":parts[1],"date":str(e.creation)[:10]})
	clients = {r.name:r for r in frappe.get_list("Customer", filters={"name":["in",list({c["customer"] for c in cards.values()}) or [""]]},
		fields=["name","mobile_no","customer_name"], limit_page_length=500)}
	out = []
	for name, card in cards.items():
		client = clients.get(card["customer"])
		if not client:
			continue
		log = history.get(name, [])
		last = log[0] if log else {}
		delay = {"تم الإرسال":3,"اتصال":3,"تأجيل":1}.get(last.get("label"),0)
		until = str(add_days(last["date"],delay)) if delay else ""
		out.append(dict(name=name, title=card["title"], customer=client.name, client=client.customer_name,
			phone=client.mobile_no, reason=_follow_reason(card, board_data["config"]), history=log[:5],
			until=until, paused=last.get("label")=="إيقاف" or until > nowdate()))
	return out


@frappe.whitelist()
def board2():
	cfg = get_config()
	label_by_name = {l["name"]: l["id"] for l in cfg["labels"]}
	rows = api._order_rows({"docstatus": ["<", 2], "status": ["not in", ["Closed"]]}, limit=500)
	worker, me = is_worker(), _member_of(frappe.session.user)
	names = [r.name for r in rows] or [""]
	needs_cost, pending_item = set(), {}
	if _is_manager() and api._can("GL Entry", "read"):
		needs_cost = set(frappe.get_all("Cost Estimate", filters={"sales_order": ["in", names],
			"missing_count": [">", 0]}, pluck="sales_order"))
	if not worker:
		for line in frappe.get_all("Sales Order Item", filters={"parent": ["in", names],
			"atelier_price_pending": 1}, fields=["parent", "item_name"], order_by="idx asc"):
			pending_item.setdefault(line.parent, line.item_name)
	extra = {r.name: r for r in frappe.get_all("Sales Order", filters={"name": ["in", names]},
		fields=["name", "atelier_column", "atelier_labels", "atelier_members", "atelier_checklist", "atelier_cover", "atelier_assignee", "atelier_due_time", "atelier_archived", "atelier_pos",
			"atelier_status", "atelier_cover_color"])}
	comments = dict(frappe.db.sql("""select reference_name, count(*) from `tabComment` cm join `tabSales Order` so on so.name=cm.reference_name and cm.creation>=so.creation where cm.reference_doctype='Sales Order'
		and comment_type='Comment' and reference_name in %s group by reference_name""", [names]))
	files = dict(frappe.db.sql("""select attached_to_name, count(*) from `tabFile` where attached_to_doctype='Sales Order'
		and attached_to_name in %s group by attached_to_name""", [names]))
	since = add_days(nowdate(), -21)
	deliver = _deliver_col(cfg)
	cards = []
	for r in rows:
		e = extra.get(r.name) or frappe._dict()
		if e.get("atelier_archived"):
			continue
		r.update({k: e.get(k) for k in ("atelier_column", "atelier_cover")})
		r.column = _column_for(r, cfg)
		if r.column == deliver and str(r.transaction_date) < since and flt(r.paid) >= flt(r.grand_total) - 0.005:
			continue
		labels = _jl(e.get("atelier_labels"))
		if not e.get("atelier_labels"):  # before the board: tags become labels
			labels = [label_by_name[t] for t in r.tags if t in label_by_name]
		members = _jl(e.get("atelier_members")) or ([e.atelier_assignee] if e.get("atelier_assignee") else [])
		if worker and me not in members:
			continue
		if worker:
			r.grand_total = r.paid = None
		checklist = _jl(e.get("atelier_checklist"))
		cards.append({
			"name": r.name, "title": r.atelier_subject or r.name, "customer": r.customer, "customer_name": r.customer_name,
			"column": r.column, "labels": labels, "members": members, "due": r.delivery_date, "due_time": str(e.atelier_due_time)[:5] if e.get("atelier_due_time") else None, "cover": r.atelier_cover, "pos": e.get("atelier_pos"),
			"grand_total": r.grand_total, "paid": r.paid, "post_waiver":r.post_waiver, "waived":r.waived, "price_pending": r.price_pending, "docstatus": r.docstatus,
			"per_delivered": r.per_delivered, "comments": comments.get(r.name, 0), "files": files.get(r.name, 0),
			"check": [sum(1 for c in checklist if c.get("done")), len(checklist)],
			"next_task": next((c.get("text") for c in checklist if not c.get("done")), None),
			"missing_cost": r.name in needs_cost, "pending_item": pending_item.get(r.name),
			"status": _status_of(e, labels, cfg), "cover_color": e.get("atelier_cover_color"),
		})
	return {"config": cfg, "cards": cards, "manager": _is_manager(), "worker": worker, "me": me, "calendar": calendar_settings()}


@frappe.whitelist(methods=["POST"])
def save_board(config, moves=None):
	"""Columns and labels of the board. moves = {deleted column id: column id} for the cards of a removed column."""
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	cfg = frappe.parse_json(config)
	old = get_config()
	cols = [{"id": (c.get("id") or frappe.generate_hash(length=8)), "name": (c.get("name") or "").strip()[:60],
		"color": c.get("color") or COLORS[0], **({"deliver": 1} if c.get("deliver") else {}), **({"limit": cint(c["limit"])} if cint(c.get("limit")) > 0 else {}), **({"hidden": 1} if c.get("hidden") else {}), **({"materials": 1} if c.get("materials") else {}), **({"supplier": 1} if c.get("supplier") and not c.get("deliver") else {})} for c in cfg.get("columns") or []]  # a delivery column is never «at a supplier»
	labels = [{"id": (l.get("id") or frappe.generate_hash(length=8)), "name": (l.get("name") or "").strip()[:60], "color": l.get("color") or COLORS[0]}
		for l in cfg.get("labels") or []]
	statuses = [{"id": (l.get("id") or frappe.generate_hash(length=8)), "name": (l.get("name") or "").strip()[:60], "color": l.get("color") or COLORS[0], **({"aside": 1} if l.get("aside") else {})}
		for l in (cfg.get("statuses") if cfg.get("statuses") is not None else old["statuses"])]
	if any(not l["name"] for l in statuses):
		frappe.throw(_("لكل حالة اسم"))
	if not cols:
		frappe.throw(_("أبقِ عمودًا واحدًا على الأقل"))
	if any(not c["name"] for c in cols) or any(not l["name"] for l in labels):
		frappe.throw(_("لكل عمود وحالة اسم"))
	if sum(1 for c in cols if c.get("deliver")) > 1:
		frappe.throw(_("عمود تسليم واحد فقط"))
	if len(cols) == 1 and cols[0].get("deliver"):
		frappe.throw(_("أضف عمود عمل قبل عمود التسليم"))
	ids = {c["id"] for c in cols}
	moves = frappe.parse_json(moves) or {}
	for gone in [c["id"] for c in old["columns"] if c["id"] not in ids]:
		target = moves.get(gone)
		if target not in ids:
			target = next(c["id"] for c in cols if not c.get("deliver"))
		frappe.db.sql("update `tabSales Order` set atelier_column=%s where atelier_column=%s", (target, gone))
	new = {"columns": cols, "labels": labels, "statuses": statuses}
	frappe.db.set_default("atelier_board", json.dumps(new, ensure_ascii=False))
	return new


@frappe.whitelist(methods=["POST"])
def save_board_tag(kind, id=None, name="", color=""):
	"""Add or edit one status / label from the order window, without sending the whole board."""
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	if kind not in ("labels", "statuses"):
		frappe.throw(_("نوع غير معروف"))
	name = (name or "").strip()[:60]
	if not name:
		frappe.throw(_("اكتب الاسم"))
	cfg = get_config()
	rows = [dict(x) for x in cfg[kind]]
	if any(x["name"] == name and x["id"] != id for x in rows):
		frappe.throw(_("يوجد بهذا الاسم"))
	hit = next((x for x in rows if id and x["id"] == id), None)
	if hit:
		hit.update({"name": name, "color": color or hit["color"]})
	else:
		rows.append({"id": frappe.generate_hash(length=8), "name": name, "color": color or COLORS[len(rows) % len(COLORS)]})
	return save_board(json.dumps({**cfg, kind: rows}, ensure_ascii=False))


@frappe.whitelist(methods=["POST"])
def save_board_column(id=None, name=""):
	"""Add or rename one work column from a picker (new order, past works), without opening the board settings."""
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	name = (name or "").strip()[:60]
	if not name:
		frappe.throw(_("اكتب اسم العمود"))
	cfg = get_config()
	cols = [dict(c) for c in cfg["columns"]]
	if any(c["name"] == name and c["id"] != id for c in cols):
		frappe.throw(_("يوجد عمود بهذا الاسم"))
	hit = next((c for c in cols if id and c["id"] == id), None)
	if hit:
		hit["name"] = name
	else:
		new = {"id": frappe.generate_hash(length=8), "name": name, "color": COLORS[len(cols) % len(COLORS)]}
		at = next((i for i, c in enumerate(cols) if c.get("deliver")), len(cols))  # new work columns go before delivery
		cols.insert(at, new)
	return save_board(json.dumps({**cfg, "columns": cols}, ensure_ascii=False))


@frappe.whitelist(methods=["POST"])
def delete_board_column(id, move_to=""):
	"""Removes a work column; its orders move to the chosen column (else the first work column)."""
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	cfg = get_config()
	col = next((c for c in cfg["columns"] if c["id"] == id), None)
	if not col:
		frappe.throw(_("العمود غير موجود"))
	if col.get("deliver"):
		frappe.throw(_("عمود التسليم لا يُحذف"))
	rest = [c for c in cfg["columns"] if c["id"] != id]
	if not any(not c.get("deliver") for c in rest):
		frappe.throw(_("أبقِ عمود عمل واحدًا على الأقل"))
	return save_board(json.dumps({**cfg, "columns": rest}, ensure_ascii=False), json.dumps({id: move_to} if move_to else {}))


@frappe.whitelist(methods=["POST"])
def delete_board_tag(kind, id):
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	if kind not in ("labels", "statuses"):
		frappe.throw(_("نوع غير معروف"))
	cfg = get_config()
	return save_board(json.dumps({**cfg, kind: [x for x in cfg[kind] if x["id"] != id]}, ensure_ascii=False))


def _materials_pending(so):
	from atelier import materials

	if so.docstatus != 1 or not api._can("Stock Entry", "create") or not _uses_materials(so):
		return False
	return materials._order_materials(so)["status"] in ("pending", "review")


def _card_materials(so):
	from atelier import materials

	if so.docstatus != 1 or not api._can("Stock Entry", "read"):
		return {"materials_pending": _materials_pending(so)}
	plan = materials._order_materials(so) if _uses_materials(so) else {"rows": [], "status": "none"}
	history = []
	if so.project:
		history = frappe.db.sql("""select e.name, e.atelier_sales_line, e.posting_date, d.item_code, d.item_name, d.stock_uom,
			max(d.description) as detail_text, d.transfer_qty as qty, e.docstatus, -sum(l.stock_value_difference) as amount
			from `tabStock Entry` e join `tabStock Entry Detail` d on d.parent=e.name
			left join `tabStock Ledger Entry` l on l.voucher_type='Stock Entry'
			and l.voucher_no=e.name and l.voucher_detail_no=d.name and l.is_cancelled=0
			where e.project=%s and e.company=%s and e.docstatus=1
			and e.purpose='Material Issue' and (e.remarks in (%s,%s) or e.atelier_sales_line in
			(select name from `tabSales Order Item` where parent=%s) or
			(select count(*) from `tabSales Order` where project=e.project and docstatus<2)=1)
			group by e.name,e.atelier_sales_line,d.name,e.posting_date,d.item_code,d.item_name,d.stock_uom,d.transfer_qty,e.docstatus
			order by e.posting_date desc,e.name desc""",
			(so.project, so.company, so.name, _("مواد طلب {0}").format(so.name), so.name), as_dict=True)
	if not history and not plan["rows"]:
		return {}
	result = {"materials_pending": api._can("Stock Entry", "create") and plan["status"] in ("pending","review"),
		"material_log": history}
	can_cost = cost_admin() and api._can("GL Entry", "read")
	if can_cost:
		active = [r.amount for r in history if r.docstatus == 1]
		result["issue_cost"] = sum(active) if None not in active else None
	used = {}
	for r in plan["rows"]:
		key = (r["item_code"], r["uom"])
		used.setdefault(key, dict(item_name=r["item_name"], uom=r["uom"], qty=0, need=0))["need"] += r["need"]
	lines = {i.name: frappe.utils.strip_html(i.description or "").strip() or i.item_name for i in so.items}
	for row in history:
		line_id = row.pop("atelier_sales_line", None)
		detail = row.pop("detail_text", None) or ""
		row["line_title"] = lines.get(line_id) or ("بند سابق · الاسم غير متاح" if line_id else None)
		if line_id and detail.startswith("بند الطلب · "):
			from html import unescape
			row["line_title"] = unescape(detail.removeprefix("بند الطلب · "))
		if not can_cost or row.docstatus != 1:
			row.pop("amount", None)
		key = (row.item_code, row.stock_uom)
		entry = used.setdefault(key, dict(item_name=row.item_name, uom=row.stock_uom, qty=0))
		if row.docstatus == 1:
			entry["qty"] += row.qty
			entry.setdefault("moves", []).append(row)
	result["issue_status"] = plan["status"]
	result["material_used"] = list(used.values())
	return result


def _uses_materials(so):
	from atelier import materials

	return any(i.get("atelier_montage") or i.get("atelier_material") for i in so.items) or bool(materials._needed(so))


def _cash_customer():
	name = frappe.db.get_value("Customer", {"customer_name": "زبون نقدي"})
	if not name:
		name = frappe.get_doc({"doctype": "Customer", "customer_name": "زبون نقدي", "customer_group": api._group("final"),
			"customer_type": "Individual", "default_price_list": api._price_list("Individual")}).insert().name
	return name


@frappe.whitelist(methods=["POST"])
def add_card(column, title):
	"""«+ إضافة بطاقة»: just a title in a column; customer, price and the rest come later from the card."""
	api._require_order_creation()
	title = (title or "").strip()
	if not title:
		frappe.throw(_("اكتب عنوان البطاقة"))
	cfg = get_config()
	if column not in [c["id"] for c in cfg["columns"]] or column == _deliver_col(cfg):
		frappe.throw(_("أضف البطاقة في عمود عمل"))
	res = quick_order(json.dumps({"customer": _cash_customer(), "what": title, "price": None, "delivery_date": add_days(nowdate(), 3)}, ensure_ascii=False))
	so = res["sales_order"]
	frappe.db.set_value("Sales Order", so, "atelier_column", column)
	_log(so, _("أنشأ البطاقة في «{0}»").format(next(c["name"] for c in cfg["columns"] if c["id"] == column)))
	return so


def _ready_column(cfg, column):
	return column == "c-ready" or any(c["id"] == column and c["name"] == "جاهز" for c in cfg["columns"])


def _return_ready_stock(so):
	"""Cancel only the order's own material issues, never unrelated project activity."""
	from atelier import materials
	if not so.get("atelier_materials_done") or so.get("atelier_materials_resolution"):
		return []
	ids = [i.name for i in so.items]
	names = frappe.get_all("Stock Entry", filters={"company":so.company, "docstatus":1,
		"purpose":"Material Issue", "remarks":_("مواد طلب {0}").format(so.name)}, pluck="name", order_by="creation desc")
	if not names:
		frappe.throw(_("تعذر تحديد حركات صرف هذا الطلب. راجع سجل الخامة."))
	for name in names:
		entry = frappe.get_doc("Stock Entry", name, for_update=True)
		if entry.docstatus != 1 or entry.project != so.project or (entry.get("atelier_sales_line") and entry.atelier_sales_line not in ids):
			frappe.throw(_("تغيرت حركات الطلب. راجع سجل الصرف."))
		for row in entry.items:
			if entry.get("atelier_roll_id") and materials._cfg_of(row.item_code,lock=True)["roll_id"] != entry.atelier_roll_id:
				frappe.throw(_("تغيّرت اللفّة. راجع المخزون قبل إرجاع الخامة."))
			if frappe.db.exists("Stock Ledger Entry", {"item_code":row.item_code, "warehouse":row.s_warehouse,
				"is_cancelled":0, "voucher_type":"Stock Reconciliation", "creation":[">",entry.creation]}):
				frappe.throw(_("تم جرد الخامة بعد الصرف. راجع الرصيد قبل الإرجاع."))
		entry.cancel()
	so.db_set("atelier_materials_done", 0)
	_log(so.name, _("أُعيدت مواد الطلب إلى المخزون") + " · " + ", ".join(names))
	return names


@frappe.whitelist(methods=["POST"])
def move_card(name, column):
	cfg = get_config()
	col = next((c for c in cfg["columns"] if c["id"] == column), None)
	if not col:
		frappe.throw(_("عمود غير معروف"))
	api.lock_order(name)  # the second of two simultaneous moves sees the first one's result and does nothing
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	current = _column_for(so, cfg)
	if current == column:
		return column
	if flt(so.per_delivered) >= 100 and not col.get("deliver"):
		frappe.throw(_("هذا الطلب سُلّم ولا يمكن إرجاعه"))
	if _ready_column(cfg, current) and not _ready_column(cfg, column) and not col.get("deliver"):
		_return_ready_stock(so)
	if _ready_column(cfg, column) and not col.get("deliver"):
		from atelier import materials
		if not (so.get("atelier_materials_done") or so.get("atelier_materials_resolution") or so.get("atelier_outsourced")) and _uses_materials(so):
			plan = materials._order_materials(so)
			if plan["status"] == "pending":
				materials.issue_order_materials(name, [dict(r, qty=r["need"]) for r in plan["rows"]])
			elif plan["status"] == "review":
				frappe.throw(_("راجع صرف الخامة قبل نقل الطلب إلى جاهز"))
	if col.get("deliver"):
		move(name, "done")
	else:
		first = column == cfg["columns"][0]["id"]
		so.db_set("atelier_stage", "جديد" if first else "طباعة")
		# a new stage starts «not started»: the status says where the card is inside its column
		start = next((x["id"] for x in cfg.get("statuses") or [] if not x.get("aside")), None)
		if start:
			so.db_set("atelier_status", start)
	frappe.db.set_value("Sales Order", name, "atelier_column", column)
	if column in ("c-approve", "c-ready") or col.get("deliver") or col.get("name") in ("موافقة العميل","بانتظار موافقة العميل","جاهز"):
		from atelier.labour import pause
		pause(name)
	_log(name, _("نقل البطاقة إلى «{0}»").format(col["name"]))
	return column


def _edit_revision(so, lines=False):
	"""What an open window may overwrite. Content only: delivering, invoicing or moving the due date also touches the rows' own time."""
	import hashlib

	if lines:
		from atelier.labour import record

		work = {x["row"]: (x.get("service") or "", bool(x.get("outside")), *([x["supplier"]] if x.get("supplier") else [])) for x in record(so.name)["items"]}
		values = [(i.name, i.item_code, flt(i.qty), flt(i.rate), i.description, cint(i.get("atelier_price_pending")),
			[i.get(k) or None for k in LINE_KEYS], work.get(i.name)) for i in so.items]
		if flt(so.get("atelier_delivery")):
			values.append(flt(so.atelier_delivery))
	else:
		values = [so.get(k) for k in ("atelier_subject", "atelier_description", "atelier_status", "atelier_labels",
			"atelier_members", "atelier_checklist", "delivery_date", "atelier_due_time", "customer")]
	return hashlib.sha256(json.dumps(values, default=str).encode()).hexdigest()


def _check_edit(so, revision, lines=False):
	if revision is not None and revision != _edit_revision(so, lines):
		frappe.throw(_("تغيّر الطلب عند مستخدم آخر. لم يُحفظ تعديلك. انسخ التعديل ثم أعد فتح الطلب."))


@frappe.whitelist()
def card(name):
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	cfg = get_config()
	row = api._order_rows({"name": name}, limit=1)[0]
	labels = _jl(so.get("atelier_labels"))
	if not so.get("atelier_labels"):
		by = {l["name"]: l["id"] for l in cfg["labels"]}
		labels = [by[t] for t in row.tags if t in by]
	files = frappe.get_all("File", filters={"attached_to_doctype": "Sales Order", "attached_to_name": name},
		fields=["name", "file_name", "file_url", "file_size", "creation", "owner", "atelier_kind"], order_by="creation desc")
	activity = frappe.get_all("Comment", filters={"reference_doctype": "Sales Order", "reference_name": name, "creation": [">=", so.creation], "comment_type": ["in", ["Comment", "Info"]]},
		fields=["name", "comment_type", "content", "owner", "creation"], order_by="creation desc", limit=100)
	for a in activity + files:
		a.by = frappe.utils.get_fullname(a.owner)
	members = _jl(so.get("atelier_members")) or ([so.atelier_assignee] if so.get("atelier_assignee") else [])
	worker = is_worker()
	if worker and _member_of(frappe.session.user) not in members:
		frappe.throw(_("هذه البطاقة ليست مسندة إليك"), frappe.PermissionError)
	client = _client(so.customer)
	if worker:
		row.grand_total = row.paid = None
		client["owes"] = 0
	return {
		"meta_revision": _edit_revision(so), "lines_revision": _edit_revision(so, True) if not worker else None,
		"name": name, "title": so.atelier_subject or name, "created": so.transaction_date, "customer": so.customer, "customer_name": so.customer_name,
		"column": _column_for(so, cfg), "labels": labels,
		"members": members,
		"due": so.delivery_date, "due_time": str(so.atelier_due_time)[:5] if so.get("atelier_due_time") else None,
		"description": so.get("atelier_description") or "", "checklist": _jl(so.get("atelier_checklist")),
		"client": client,
		"cover": so.get("atelier_cover"), "cover_color": so.get("atelier_cover_color"), "final": so.get("atelier_final"),
		"status": _status_of(so, labels, cfg), "files": files, "activity": activity, "folder": _folders().card_folder(name), "production": production_files.info(name),
		"grand_total": row.grand_total, "paid": row.paid, "post_waiver":row.post_waiver, "waived":row.waived, "price_pending": row.price_pending, "docstatus": so.docstatus,
		"per_delivered": so.per_delivered, "can_edit": bool(frappe.has_permission("Sales Order", "write", so)),
		"can_delete": bool(frappe.has_permission("Sales Order", "write", so)) and not worker and not _delete_blockers(name),
		# designers and production see what to make, never the prices
		"lines": [{**l, "rate": None, "amount": None} for l in _card_lines(so)] if worker else _card_lines(so), "lines_locked": _lines_locked(name),
		"money": not worker, "delivery": None if worker else flt(so.get("atelier_delivery")),
		"correction_docs": api._order_docs(so) if _is_manager() and not worker and so.docstatus < 2 else [],
		**_card_materials(so),
	}


@frappe.whitelist(methods=["POST"])
def update_card(name, changes, revision=None):
	"""Edit card fields; each change is written to the card's activity."""
	if revision is not None:
		api.lock_order(name)
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	_check_edit(so, revision)
	ch = frappe.parse_json(changes) or {}
	cfg = get_config()
	if "title" in ch:
		t = (ch["title"] or "").strip()[:140]
		if not t:
			frappe.throw(_("العنوان لا يكون فارغًا"))
		so.db_set("atelier_subject", t)
		_folders().card_changed(name)
	if "labels" in ch:
		ids = {l["id"] for l in cfg["labels"]}
		so.db_set("atelier_labels", json.dumps([x for x in ch["labels"] if x in ids]))
	if "members" in ch:
		members = [m for m in ch["members"] if m][:10]
		had = set(_jl(so.get("atelier_members")))
		for m in members:
			if m not in had:
				notify(m, name, _("{0} أسندك إلى «{1}»").format(frappe.utils.get_fullname(frappe.session.user), so.atelier_subject or name))
		so.db_set("atelier_members", json.dumps(members, ensure_ascii=False))
		so.db_set("atelier_assignee", members[0] if members else None)
	if "description" in ch:
		so.db_set("atelier_description", (ch["description"] or "")[:5000])
	if "checklist" in ch:
		before = {c.get("text"): c.get("done") for c in _jl(so.get("atelier_checklist"))}
		items = [{"text": (c.get("text") or "").strip()[:200], "done": 1 if c.get("done") else 0} for c in ch["checklist"] if (c.get("text") or "").strip()]
		so.db_set("atelier_checklist", json.dumps(items, ensure_ascii=False))
		for c in items:
			if c["done"] and not before.get(c["text"]):
				_log(name, _("أكمل «{0}»").format(c["text"]))
	if "cover" in ch:
		so.db_set("atelier_cover", ch["cover"] or None)
	if "cover_color" in ch:
		so.db_set("atelier_cover_color", ch["cover_color"] if ch["cover_color"] in COVER_COLORS else None)
	if "status" in ch:
		st = {s["id"]: s for s in cfg["statuses"]}
		want = ch["status"] if isinstance(ch["status"], list) else ([ch["status"]] if ch["status"] else [])
		if any(x not in st for x in want):
			frappe.throw(_("حالة غير معروفة"))
		want = [i for i in st if i in want]
		before = _status_of(so, _jl(so.get("atelier_labels")), cfg)
		so.db_set("atelier_status", ",".join(want) or "-")
		so.db_set("atelier_labels", json.dumps([x for x in _jl(so.get("atelier_labels")) if x not in st]))
		for x in want:
			if x not in before:
				_log(name, _("أضاف الحالة «{0}»").format(st[x]["name"]))
		for x in before:
			if x not in want:
				_log(name, _("أزال الحالة «{0}»").format(st[x]["name"]))
	if "status" in ch or "labels" in ch:
		from atelier.labour import waiting, pause
		if waiting(so):
			pause(name)
	if "final" in ch:
		url = ch["final"] or None
		if url and not frappe.db.exists("File", {"attached_to_doctype": "Sales Order", "attached_to_name": name, "file_url": url}):
			frappe.throw(_("هذا الملف ليس من هذه البطاقة"))
		so.db_set("atelier_final", url)
		if url:
			_folders().final_copy(name, url)
			_log(name, _("علّم «{0}» كملف نهائي").format(url.rsplit("/", 1)[-1]))
	if "due_time" in ch:
		so.db_set("atelier_due_time", ch["due_time"] or None)
	if "due" in ch and str(so.delivery_date or "") != str(ch["due"] or ""):
		date = ch["due"] or None
		if so.docstatus == 1:
			frappe.db.sql("update `tabSales Order` set delivery_date=%s where name=%s", (date, name))
			frappe.db.sql("update `tabSales Order Item` set delivery_date=%s where parent=%s", (date, name))
		else:
			so.delivery_date = date
			for i in so.items:
				i.delivery_date = date
			so.save()
		if so.project:
			frappe.db.set_value("Project", so.project, "expected_end_date", date)
		if not date:
			so.db_set("atelier_due_time", None)
		_log(name, _("غيّر الموعد إلى {0}").format(date) if date else _("أزال موعد التسليم"))
	if ch.get("customer") and ch["customer"] != so.customer:
		no_worker()
	if ch.get("customer") and so.docstatus == 0 and ch["customer"] != so.customer:
		if frappe.db.exists("Payment Entry", {"atelier_order": name, "docstatus": 1}):
			frappe.throw(_("لهذا الطلب تسبيق باسم العميل الحالي، فلا يمكن تغيير العميل"))
		old_folder = _folders().current_card_path(name)
		so.customer = ch["customer"]
		so.selling_price_list = api._price_list(api._price_kind(so.customer))
		if so.project:  # ERPNext requires the order and its project to share a customer
			frappe.db.set_value("Project", so.project, "customer", so.customer)
		so.save()
		_folders().card_moved(name, old_folder)
		_log(name, _("غيّر العميل إلى {0}").format(so.customer_name))
	if {"title", "members", "description", "due", "due_time", "final", "customer"} & set(ch):
		production_files.queue(name)
	return card(name)


def _client(customer):
	"""What the team should know about the card's customer: contact, history and what they owe."""
	c = frappe.db.get_value("Customer", customer, ["customer_name", "customer_type", "mobile_no"], as_dict=True) or {}
	owes = None
	if api._can("Sales Invoice"):
		from atelier.payments import customer_balance

		owes = customer_balance(customer).total
	return {"name": customer, "customer_name": c.get("customer_name"), "type": c.get("customer_type"), "price_kind": api._price_kind(customer), "phone": c.get("mobile_no"),
		"orders": frappe.db.count("Sales Order", {"customer": customer, "docstatus": ["<", 2]}), "owes": owes,
		"cash": c.get("customer_name") == "زبون نقدي"}


@frappe.whitelist(methods=["POST"])
def add_comment(name, text):
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	text = (text or "").strip()
	if not text:
		frappe.throw(_("اكتب التعليق"))
	so.add_comment("Comment", frappe.utils.escape_html(text)[:4000])
	for m in production._team():
		if "@" + m["name"] in text:
			notify(m["name"], name, _("{0} ذكرك: «{1}»").format(frappe.utils.get_fullname(frappe.session.user), text[:80]), "mention")
	return card(name)


@frappe.whitelist(methods=["POST"])
def delete_file(name, file):
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	f = frappe.get_doc("File", file)
	if f.attached_to_doctype != "Sales Order" or f.attached_to_name != name:
		frappe.throw(_("هذا الملف ليس من هذه البطاقة"))
	if so.get("atelier_cover") == f.file_url:
		so.db_set("atelier_cover", None)
	if so.get("atelier_final") == f.file_url:
		so.db_set("atelier_final", None)
		production_files.queue(name)
	f.delete(ignore_permissions=True)
	return card(name)


@frappe.whitelist(methods=["POST"])
def file_added(name, file_url, file_name):
	"""After an upload: log it, and make the first image the cover."""
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	if not so.get("atelier_cover") and str(file_name).lower().rsplit(".", 1)[-1] in ("png", "jpg", "jpeg", "webp", "gif"):
		so.db_set("atelier_cover", file_url)
	_log(name, _("أرفق {0}").format(file_name))
	return card(name)


def demo_board():
	frappe.set_user("Administrator")
	board_fields()
	frappe.db.commit()


# ---------------------------------------------------------------- board extras: archive, copy, order, checklist templates, notifications
EXTRA_FIELDS = [
	{"fieldname": "atelier_archived", "label": "مؤرشفة", "fieldtype": "Check", "insert_after": "atelier_due_time"},
	{"fieldname": "atelier_pos", "label": "الترتيب في العمود", "fieldtype": "Float", "insert_after": "atelier_archived"},
	{"fieldname": "atelier_status", "label": "الحالة", "fieldtype": "Data", "insert_after": "atelier_pos"},
	{"fieldname": "atelier_cover_color", "label": "لون الغلاف", "fieldtype": "Data", "insert_after": "atelier_status"},
	{"fieldname": "atelier_final", "label": "الملف النهائي", "fieldtype": "Data", "insert_after": "atelier_cover_color"},
]


def extra_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Sales Order": [{**f, "module": "Atelier"} for f in EXTRA_FIELDS],
		"File": [{"fieldname": "atelier_kind", "label": "نوع الملف في رقمي", "fieldtype": "Data", "insert_after": "file_url", "module": "Atelier"}]})


def _so_write(name):
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	return so


def _delete_blockers(name):
	"""Money or documents on the order: those must stay in the books, so the card is archived instead."""
	out = []
	if frappe.db.exists("Payment Entry", {"atelier_order": name, "docstatus": 1}) or frappe.db.sql(
			"select 1 from `tabPayment Entry Reference` where reference_name=%s and docstatus=1 limit 1", name):
		out.append(_("دفعة"))
	if frappe.db.exists("Sales Invoice Item", {"sales_order": name, "docstatus": ["<", 2]}):
		out.append(_("فاتورة"))
	if frappe.db.exists("Delivery Note Item", {"against_sales_order": name, "docstatus": ["<", 2]}):
		out.append(_("بون تسليم"))
	# materials issued or an expense charged to the job: their entries point to its project, which must stay
	project = frappe.db.get_value("Sales Order", name, "project")
	if project and frappe.db.exists("GL Entry", {"project": project, "is_cancelled": 0}):
		out.append(_("مواد مصروفة أو مصروف"))
	return out


def _lines_locked(name):
	"""An invoice or a delivery fixes the lines: they must match those documents."""
	return [b for b in _delete_blockers(name) if b != _("دفعة")]


def _card_lines(so):
	from atelier.montage import can_view_cost, saved, visible_plan

	can_price = can_view_cost()
	from atelier import additions
	from atelier.labour import record
	services = {x["row"]:x for x in record(so.name)["items"]}
	money, costs = not is_worker(), cost_admin()
	out = []
	for i in so.items:
		text = frappe.utils.strip_html(i.description or "").strip()
		meta = services.get(i.name,{})
		out.append({"row": i.name, "service":meta.get("service"), "outside":meta.get("outside"), "minutes":flt(meta.get("minutes")),
			**({"supplier": meta.get("supplier") or ""} if money else {}), **({"pay": flt(meta.get("other"))} if costs and meta.get("outside") else {}),
			"additions": additions.for_window(i, money), "delivery": additions.is_delivery(i),
			"way": i.get("atelier_way") or "", "item_code": i.item_code, "item_name": i.item_name, "text": text or i.item_name,
			"unit": i.get("atelier_unit") or {"Nos": "قطعة", "Feuille": "ورقة"}.get(i.uom, i.uom) or "", "width": flt(i.get("atelier_width")), "height": flt(i.get("atelier_height")),
			"length": flt(i.get("atelier_length")), "pieces": flt(i.get("atelier_pieces")) or 1, "qty": flt(i.qty),
			"rate": None if cint(i.get("atelier_price_pending")) else flt(i.rate), "amount": flt(i.amount),
			"stock_role": i.get("atelier_stock_role"), "size": i.get("atelier_size"), "category": i.get("atelier_category"), "material": i.get("atelier_material") or "",
			"per": flt(i.get("atelier_per_sheet")) or 1, "montage": visible_plan(i, so.company, can_price) or saved(i.get("atelier_montage"))})
	return out


@frappe.whitelist(methods=["POST"])
def update_lines(name, lines, revision=None, delivery=None):
	"""Edit the order's lines from the card, measured by their unit like a new order."""
	api.lock_order(name)
	so = _so_write(name)
	_check_edit(so, revision, True)
	if is_worker():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	from atelier.studio_production import subcontract_bills

	if any(r.get("invoice") for r in subcontract_bills(so.project).values()):
		frappe.throw(_("بنود الطلب مرتبطة بفاتورة طباعة عند مورد."))
	locked = _lines_locked(name)
	if locked:
		frappe.throw(_("البنود مقفلة: صدر لهذا الطلب {0}.").format("، ".join(locked)))
	rows = _order_lines({"lines": frappe.parse_json(lines) or []}, so)
	if not rows:
		frappe.throw(_("أبقِ بندًا واحدًا على الأقل"))
	numeric = {"atelier_width", "atelier_height", "atelier_length", "atelier_pieces", "atelier_per_sheet"}
	keys = [k for k in LINE_KEYS if frappe.db.has_column("Sales Order Item", k)]
	extra = lambda r: {k: (flt(r.get(k)) if k in numeric else r.get(k)) for k in keys}
	if so.docstatus == 0:
		so.set("items", [])
		for r in rows:
			so.append("items", {"item_code": r["item_code"], "qty": r["qty"], "description": r["description"] or None,
				"rate": 0 if r["rate"] is None else r["rate"], "atelier_price_pending": 1 if r["rate"] is None else 0,
				"delivery_date": so.delivery_date, **extra(r)})
		so.save()
		api.confirm_if_priced(so)  # the last price given: the order is confirmed (and can be delivered)
	else:
		# a line may go back to «price later» while nothing was invoiced or delivered (checked above)
		from erpnext.controllers.accounts_controller import update_child_qty_rate

		old = list(so.items)
		trans = []
		for idx, r in enumerate(rows):
			t = {"item_code": r["item_code"], "qty": r["qty"], "rate": r["rate"] or 0, "conversion_factor": 1,
				"uom": frappe.db.get_value("Item", r["item_code"], "stock_uom"), "delivery_date": str(so.delivery_date) if so.delivery_date else None, "idx": idx + 1}
			if idx < len(old) and old[idx].item_code == r["item_code"]:
				t["docname"] = old[idx].name
			trans.append(t)
		update_child_qty_rate("Sales Order", json.dumps(trans), name)
		so.reload()
		for i, r in zip(so.items, rows):
			frappe.db.set_value("Sales Order Item", i.name, {"description": r["description"] or i.item_name, "atelier_price_pending": 1 if r["rate"] is None else 0, **extra(r)},
				update_modified=False)
	from atelier.materials import snapshot_materials
	snapshot_materials(name)
	from atelier.labour import remap
	remap(name,frappe.parse_json(lines))
	from atelier import additions
	additions.freeze(name)
	if delivery is not None:
		additions.set_delivery(name, delivery)
	from atelier.montage_saved import sync_order
	sync_order(name)
	_log(name, _("عدّل البنود"))
	return card(name)


@frappe.whitelist(methods=["POST"])
def delete_card(name):
	"""Delete a card created by mistake: the order, its steps and cost. Its folder on D is left as it is."""
	so = _so_write(name)
	if is_worker():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	blockers = _delete_blockers(name)
	if blockers:
		frappe.throw(_("لا يمكن حذف بطاقة عليها {0}. أرشفها بدل ذلك.").format("، ".join(blockers)))
	if so.docstatus == 1:
		so.cancel()
	project = so.project
	for ce in frappe.get_all("Cost Estimate", filters={"sales_order": name}, pluck="name"):
		frappe.delete_doc("Cost Estimate", ce, force=1, ignore_permissions=True)
	from atelier.montage_saved import forget
	forget("Sales Order", name)
	frappe.delete_doc("Sales Order", name, force=1, ignore_permissions=True)
	if project and not frappe.db.exists("Sales Order", {"project": project}):
		for t in frappe.get_all("Task", filters={"project": project}, pluck="name"):
			frappe.delete_doc("Task", t, force=1, ignore_permissions=True)
		frappe.delete_doc("Project", project, force=1, ignore_permissions=True)
	return True


@frappe.whitelist(methods=["POST"])
def archive_card(name, archived=1):
	so = _so_write(name)
	so.db_set("atelier_archived", cint(archived))
	_log(name, _("أرشف البطاقة") if cint(archived) else _("استرجع البطاقة من الأرشيف"))
	return name


@frappe.whitelist(methods=["POST"])
def archive_paid(column):
	"""Clear the delivery column: archive every delivered card that is fully paid."""
	cfg = get_config()
	n = 0
	for c in board2()["cards"]:
		if c["column"] == column and flt(c["per_delivered"]) >= 100 and flt(c["paid"]) >= flt(c["grand_total"]) - 0.005:
			frappe.db.set_value("Sales Order", c["name"], "atelier_archived", 1)
			n += 1
	return n


@frappe.whitelist()
def archived_cards(cancelled=0):
	"""Archived cards, or with cancelled=1 the cancelled orders (kept for the record, never restored)."""
	filters = {"docstatus": 2} if int(cancelled or 0) else {"atelier_archived": 1, "docstatus": ["<", 2]}
	fields = ["name", "atelier_subject as title", "customer_name", "modified"]
	worker = is_worker()
	me = _member_of(frappe.session.user) if worker else None
	if worker and not me:
		return []
	rows = frappe.get_list("Sales Order", filters=filters,
		fields=fields + (["atelier_members", "atelier_assignee"] if worker else ["grand_total"]),
		order_by="modified desc", limit=200)
	if worker:
		def assigned(row):
			members = _jl(row.pop("atelier_members", None))
			assignee = row.pop("atelier_assignee", None)
			return me in members if members else me == assignee
		rows = [row for row in rows if assigned(row)]
	return rows


@frappe.whitelist(methods=["POST"])
def copy_card(name):
	"""A repeat order: same customer, lines (service, unit, sizes, quantity, price, material), description, checklist
	(unticked), labels, members and files. It starts in the first column with no payment."""
	src = frappe.get_doc("Sales Order", name)
	src.check_permission("read")
	cfg = get_config()
	col = cfg["columns"][0]["id"]
	from atelier.montage import read_plan, saved

	plans = {i.name: i.get("atelier_montage") for i in src.items}
	lines = []
	for l in _card_lines(src):
		if l.get("montage"):  # the approved inputs, for the server to work out again on the new order
			plan, old = read_plan(plans[l["row"]]), saved(plans[l["row"]])
			l["montage"] = plan["input"] if plan else {**old["options"], "roll_width": old["roll_width"]}
		lines.append({k: v for k, v in l.items() if k not in ("row", "amount", "item_name")})
	res = quick_order(json.dumps({"customer": src.customer, "what": f"{src.atelier_subject or src.name} (نسخة)", "subject": f"{src.atelier_subject or src.name} (نسخة)",
		"lines": lines or None, "price": None, "delivery": flt(src.get("atelier_delivery")),
		"delivery_date": max(str(src.delivery_date), nowdate()) if src.delivery_date else add_days(nowdate(), 3)}, ensure_ascii=False))
	new = res["sales_order"]
	if any(l.get("pay") for l in lines):  # the same job at the same supplier: his price is the first guess
		from atelier.labour import carry_pay
		carry_pay(new, [l.get("pay") for l in lines])
	checklist = [{"text": c.get("text"), "done": 0} for c in _jl(src.get("atelier_checklist"))]
	for k, v in {"atelier_column": col, "atelier_labels": src.get("atelier_labels"), "atelier_members": src.get("atelier_members"),
			"atelier_assignee": src.get("atelier_assignee"), "atelier_description": src.get("atelier_description"),
			"atelier_checklist": json.dumps(checklist, ensure_ascii=False), "atelier_cover": src.get("atelier_cover")}.items():
		frappe.db.set_value("Sales Order", new, k, v)
	for f in frappe.get_all("File", filters={"attached_to_doctype": "Sales Order", "attached_to_name": name},
			fields=["file_name", "file_url", "is_private"]):
		frappe.get_doc({"doctype": "File", "file_name": f.file_name, "file_url": f.file_url, "is_private": f.is_private,
			"attached_to_doctype": "Sales Order", "attached_to_name": new}).insert(ignore_permissions=True)
	_log(new, _("نُسخت من {0}").format(src.atelier_subject or name))
	return new


@frappe.whitelist(methods=["POST"])
def reorder(column, names):
	"""Manual order inside a column: names in the order shown."""
	cfg = get_config()
	ready = _ready_column(cfg, column)
	for i, n in enumerate(frappe.parse_json(names) or []):
		if frappe.has_permission("Sales Order", "write", n):
			previous = frappe.db.get_value("Sales Order", n, "atelier_column")
			if previous != column and (ready or _ready_column(cfg, previous)):
				move_card(n, column)
			frappe.db.set_value("Sales Order", n, {"atelier_pos": i + 1, "atelier_column": column}, update_modified=False)
			if column=="c-approve":
				from atelier.labour import pause
				pause(n)
	return True


# checklist templates: configuration, not demo orders or customer data
DEFAULT_CHECKLISTS = [
	{"title": "بطاقات زيارة", "items": ["تصميم", "موافقة العميل", "طباعة", "قص", "تغليف"]},
	{"title": "لافتة", "items": ["أخذ المقاسات", "تصميم", "موافقة العميل", "طباعة", "تركيب الإطار", "تركيب عند العميل"]},
	{"title": "ملصقات", "items": ["تصميم", "موافقة العميل", "طباعة", "قص"]},
]


def _templates():
	try:
		return json.loads(frappe.db.get_default("atelier_checklists") or "[]")
	except ValueError:
		return []


@frappe.whitelist()
def checklist_templates():
	return _templates()


@frappe.whitelist(methods=["POST"])
def save_checklist_template(title, items):
	title = (title or "").strip()[:80]
	items = [str(x).strip()[:200] for x in (frappe.parse_json(items) or []) if str(x).strip()]
	if not title or not items:
		frappe.throw(_("اسم القالب وعنصر واحد على الأقل"))
	tpl = [t for t in _templates() if t["title"] != title] + [{"title": title, "items": items}]
	frappe.db.set_default("atelier_checklists", json.dumps(tpl, ensure_ascii=False))
	return tpl


@frappe.whitelist(methods=["POST"])
def delete_checklist_template(title):
	if not _is_manager():
		frappe.throw(_("للمدير فقط"), frappe.PermissionError)
	tpl = [t for t in _templates() if t["title"] != title]
	frappe.db.set_default("atelier_checklists", json.dumps(tpl, ensure_ascii=False))
	return tpl


# notifications: who was assigned, who was mentioned, and what is due
def _user_of(member):
	return next((m.get("user") for m in production._team() if m["name"] == member and m.get("user")), None)


def _member_of(user):
	return next((m["name"] for m in production._team() if m.get("user") == user), None)


def notify(member, name, text, kind="assign"):
	if not alert_settings().get(kind, 1):
		return
	user = _user_of(member)
	if not user or user == frappe.session.user:
		return
	frappe.get_doc({"doctype": "Notification Log", "for_user": user, "from_user": frappe.session.user, "type": "Alert",
		"subject": text[:140], "document_type": "Sales Order", "document_name": name}).db_insert()  # no email: in-app only


@frappe.whitelist()
def notifications():
	logs = frappe.get_all("Notification Log", filters={"for_user": frappe.session.user, "document_type": ["in", ["Sales Order", "Company"]]},
		fields=["name", "subject", "document_type", "document_name", "from_user", "read", "creation"], order_by="creation desc", limit=20)
	for l in logs:
		l.by = frappe.utils.get_fullname(l.from_user)
	due = []
	me = _member_of(frappe.session.user) or frappe.utils.get_fullname(frappe.session.user)
	for c in (board2()["cards"] if alert_settings().get("due", 1) else []):
		if me in c["members"] and c["due"] and flt(c["per_delivered"]) < 100:
			days = (frappe.utils.getdate(c["due"]) - frappe.utils.getdate(nowdate())).days
			if days <= 1:
				due.append({"name": c["name"], "title": c["title"], "due": str(c["due"]), "due_time": c.get("due_time"), "late": days < 0, "days": days})
	return {"logs": logs, "due": due, "unread": sum(1 for l in logs if not l.read) + len(due)}


@frappe.whitelist(methods=["POST"])
def mark_read():
	frappe.db.sql("update `tabNotification Log` set `read`=1 where for_user=%s and document_type in ('Sales Order', 'Company')", frappe.session.user)
	return True


def demo_extras():
	frappe.set_user("Administrator")
	extra_fields()
	if not _templates():
		frappe.db.set_default("atelier_checklists", json.dumps(DEFAULT_CHECKLISTS, ensure_ascii=False))
	frappe.db.commit()


# ---------------------------------------------------------------- customers page: list numbers, sticky note, star, files, reorder
CUSTOMER_FIELDS = [
	{"fieldname": "atelier_note", "label": "ملاحظة ثابتة", "fieldtype": "Small Text", "insert_after": "customer_details"},
	{"fieldname": "atelier_vip", "label": "زبون مميز", "fieldtype": "Check", "insert_after": "atelier_note"},
]
AWAY_DAYS = 60


def customer_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Customer": [{**f, "module": "Atelier"} for f in CUSTOMER_FIELDS]})


@frappe.whitelist()
def customers2():
	no_worker()
	rows = api.customers(full=1, include_disabled=1)
	names = [r.name for r in rows] or [""]
	extra = {r.name: r for r in frappe.get_all("Customer", filters={"name": ["in", names]}, fields=["name", "image", "atelier_vip", "creation", "atelier_tags", "disabled"])}
	counts = dict(frappe.db.sql("""select customer, count(*) from `tabSales Order` where docstatus<2 and ifnull(atelier_archived, 0)=0 and customer in %s group by customer""", [names]))
	month = str(get_first_day(nowdate()))
	covers = {}
	for so in frappe.get_all("Sales Order", filters={"customer": ["in", names], "docstatus": ["<", 2], "atelier_cover": ["is", "set"]},
			fields=["customer", "atelier_cover"], order_by="creation desc", limit=600):
		l = covers.setdefault(so.customer, [])
		if len(l) < 3 and so.atelier_cover not in l:
			l.append(so.atelier_cover)
	from atelier.payments import receivables

	debts = receivables(names)
	for r in rows:
		d = debts.get(r.name) or frappe._dict()
		r.unbilled = flt(d.unbilled)
		if r.balance is not None:
			r.balance, r.credit, r.overdue_amount, r.overdue_days = flt(d.amount), flt(d.credit), flt(d.late_amount), cint(d.late)
		else:
			r.overdue_amount = None
		r.invoices = round(flt(r.balance) - r.unbilled, 2)
		r.covers = covers.get(r.name, [])
		e = extra.get(r.name) or {}
		r.image = e.get("image")
		r.vip = cint(e.get("atelier_vip"))
		r.tags = _jl(e.get("atelier_tags"))
		r.disabled = cint(e.get("disabled"))
		r.orders = counts.get(r.name, 0)
		r.since = str(e.get("creation") or "")[:10]
		r.new = r.since >= month
		r.away = bool(r.last_order) and (frappe.utils.getdate(nowdate()) - frappe.utils.getdate(r.last_order)).days >= AWAY_DAYS
	cash = frappe.db.get_value("Customer", {"customer_name": "زبون نقدي"})
	return {"rows": [r for r in rows if r.name != cash], "away_days": AWAY_DAYS, "customer_tags": customer_tags(), "manager": _is_manager()}


def _customer_shortcuts(res, customer):
	"""Attach only submitted, readable documents via actual order references."""
	from collections import defaultdict

	orders = {o.name: o for o in res["orders"]}
	for o in orders.values():
		o.print_order = bool(not o.price_pending and api._can("Sales Order", "print"))
	if app_role() != "manager":
		res["documents"] = []
		return

	links = defaultdict(set)
	documents = []
	for dt, child, field in (
		("Delivery Note", "Delivery Note Item", "against_sales_order"),
		("Sales Invoice", "Sales Invoice Item", "sales_order"),
		("Payment Entry", None, None),
	):
		if not api._can(dt):
			continue
		filters = {"docstatus": 1, "company": api._company()}
		fields = ["name", "posting_date as date", "creation"]
		if child:
			filters.update(customer=customer, is_return=0)
			fields.append("grand_total as amount")
		else:
			filters.update(party_type="Customer", party=customer)
			fields.extend(["payment_type", "paid_amount as amount"])
			if frappe.db.has_column(dt, "atelier_order"):
				fields.append("atelier_order")
		rows = frappe.get_list(dt, filters=filters, fields=fields, limit_page_length=0)
		if not rows:
			continue
		printable = bool(api._can(dt, "print"))
		names = [r.name for r in rows]
		if child:
			for r in frappe.get_all(child, filters={"parent":["in",names]}, fields=["parent", field]):
				if r.get(field) in orders:
					links[(dt,r.parent)].add(r.get(field))
		else:
			for r in frappe.get_all("Payment Entry Reference", filters={"parent":["in",names],
					"allocated_amount":[">",0]}, fields=["parent","reference_doctype","reference_name"]):
				if r.reference_doctype == "Sales Order" and r.reference_name in orders:
					links[(dt,r.parent)].add(r.reference_name)
				elif r.reference_doctype == "Sales Invoice":
					links[(dt,r.parent)].update(links[("Sales Invoice",r.reference_name)])
		for r in rows:
			r.doctype = dt
			r.printable = printable and (bool(child) or r.payment_type == "Receive")
			tag = r.pop("atelier_order", None)
			if tag in orders and not links[(dt,r.name)]:
				links[(dt,r.name)].add(tag)
			r.orders = sorted(links[(dt,r.name)]) if r.printable else []
			documents.append(r)
	if api._can("Sales Invoice") and frappe.db.has_column("Sales Invoice", "atelier_waiver_invoice"):
		for r in frappe.get_list("Sales Invoice", filters={"customer":customer,"company":api._company(),
			"docstatus":1,"atelier_waiver_invoice":["is","set"]}, fields=["name","posting_date as date","creation",
			"grand_total as amount","atelier_waiver_invoice","atelier_waiver_order"], limit=0):
			r.doctype="Sales Invoice"
			r.printable=bool(api._can("Sales Invoice","print"))
			r.orders=[r.atelier_waiver_order] if r.atelier_waiver_order in orders else []
			documents.append(r)
	res["documents"] = sorted(documents, key=lambda r:(str(r.date),str(r.creation)), reverse=True)


@frappe.whitelist()
def customer2(name):
	no_worker()
	res = api.customer(name)
	doc = frappe.db.get_value("Customer", name, ["image", "atelier_note", "atelier_vip", "customer_name"], as_dict=True)
	res["note"] = doc.atelier_note or ""
	res["image"] = doc.image
	res["vip"] = cint(doc.atelier_vip)
	if api._can("Sales Order"):  # the whole history, not only the latest orders
		res["orders"] = api._order_rows({"customer": name, "docstatus": ["<", 2]}, limit=1000)
	orders = [o.name for o in res.get("orders") or []] or [""]
	extra = {r.name: r for r in frappe.get_all("Sales Order", filters={"name": ["in", orders]},
		fields=["name", "atelier_cover", "atelier_column", "atelier_archived", "atelier_cover_color", "atelier_status", "atelier_final", "atelier_labels"])}
	cfg = get_config()
	folders = _folders()
	for o in res.get("orders") or []:
		e = extra.get(o.name) or frappe._dict()
		o.cover, o.atelier_column, o.archived = e.atelier_cover, e.atelier_column, cint(e.atelier_archived)
		o.column = next((c["name"] for c in cfg["columns"] if c["id"] == _column_for(o, cfg)), "")
		o.cover_color, o.final = e.get("atelier_cover_color"), e.get("atelier_final")
		o.status = _status_of(e, _jl(e.get("atelier_labels")), cfg)
		o.folder = folders.card_folder(o.name)
	sizes, lines = {}, {}
	for r in frappe.get_all("Sales Order Item", filters={"parent": ["in", orders]},
			fields=["parent", "atelier_size", "item_name", "item_group", "qty", "uom", "rate", "amount", "atelier_price_pending"], order_by="idx asc"):
		if r.atelier_size:
			sizes.setdefault(r.parent, r.atelier_size)
		l = lines.setdefault(r.parent, [])
		if len(l) < 4:  # gallery: what was made, how many, at what price
			l.append({"what": r.item_name, "group": r.item_group, "qty": flt(r.qty), "uom": r.uom, "size": r.atelier_size,
				"rate": None if r.atelier_price_pending else flt(r.rate), "amount": None if r.atelier_price_pending else flt(r.amount)})
	for o in res.get("orders") or []:
		o.size = sizes.get(o.name)
		o.lines = lines.get(o.name, [])
	res["statuses"] = cfg["statuses"]
	_customer_shortcuts(res, name)
	if api._can("Payment Entry"):
		res["year_paid"] = flt(frappe.db.sql("""select sum(paid_amount) from `tabPayment Entry` where party_type='Customer' and party=%s
			and docstatus=1 and payment_type='Receive' and posting_date >= %s""", (name, str(frappe.utils.getdate(nowdate()).year) + "-01-01"))[0][0])
	kind_col = "f.atelier_kind" if frappe.db.has_column("File", "atelier_kind") else "'' as atelier_kind"
	files = frappe.db.sql(
		"""select f.name, f.file_name, f.file_url, f.file_size, f.creation, f.owner, f.attached_to_doctype, f.attached_to_name, so.atelier_subject, """ + kind_col + """
		from `tabFile` f left join `tabSales Order` so on f.attached_to_doctype='Sales Order' and so.name=f.attached_to_name
		where (f.attached_to_doctype='Customer' and f.attached_to_name=%s) or (f.attached_to_doctype='Sales Order' and so.customer=%s)
		order by f.creation desc limit 400""", (name, name), as_dict=True)
	seen, res["card_files"] = set(), []
	for f in files:  # a copied card shares its source's file: show it once
		if f.file_url not in seen:
			seen.add(f.file_url)
			res["card_files"].append(f)
	if api._can("Sales Invoice"):
		res["avg_pay_days"] = frappe.db.sql(
			"""select round(avg(datediff(pe.posting_date, si.posting_date))) from `tabSales Invoice` si
			join `tabPayment Entry Reference` per on per.reference_doctype='Sales Invoice' and per.reference_name=si.name
			join `tabPayment Entry` pe on pe.name=per.parent and pe.docstatus=1
			where si.customer=%s and si.docstatus=1""", name)[0][0]
		res["oldest_unpaid"] = frappe.db.sql(
			"""select si.name, si.posting_date, si.outstanding_amount,
			(select so.atelier_subject from `tabSales Invoice Item` sii join `tabSales Order` so on so.name=sii.sales_order
				where sii.parent=si.name and sii.sales_order is not null limit 1) subject
			from `tabSales Invoice` si where si.customer=%s and si.docstatus=1 and si.outstanding_amount > 0.005
			order by si.posting_date asc limit 1""", name, as_dict=True)
		res["oldest_unpaid"] = res["oldest_unpaid"][0] if res["oldest_unpaid"] else None
	res["workshop"] = frappe.get_cached_value("Company", api._company(), "company_name")
	res.update(customer_extras(name))
	return res


@frappe.whitelist(methods=["POST"])
def set_customer_extra(name, note=None, vip=None):
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("write")
	if note is not None:
		doc.db_set("atelier_note", (note or "").strip()[:1000] or None)
	if vip is not None:
		doc.db_set("atelier_vip", cint(vip))
	return customer2(name)


@frappe.whitelist(methods=["POST"])
def reorder_card(name):
	"""«↻ أعد الطلب»: the same work again, in the board's first column, no price yet."""
	new = copy_card(name)
	cfg = get_config()
	frappe.db.set_value("Sales Order", new, {"atelier_column": cfg["columns"][0]["id"], "atelier_subject": frappe.db.get_value("Sales Order", name, "atelier_subject") or name})
	return new


def _apply_customer_note(so_name):
	"""New card: the customer's sticky note goes on top of the description."""
	customer = frappe.db.get_value("Sales Order", so_name, "customer")
	note = frappe.db.get_value("Customer", customer, "atelier_note")
	if note:
		frappe.db.set_value("Sales Order", so_name, "atelier_description", "📌 " + note)


def demo_customers():
	frappe.set_user("Administrator")
	customer_fields()
	frappe.db.commit()


# ---------------------------------------------------------------- money page: month figures, trend, categories, what we are owed and owe
@frappe.whitelist()
def money3(offset=0):
	"""offset = months back from this one (0 = this month)."""
	api._require("GL Entry")
	from frappe.utils import add_months

	company = api._company()
	ref = add_months(nowdate(), -cint(offset))
	start, end = get_first_day(ref), get_last_day(ref)
	pstart, pend = get_first_day(add_months(ref, -1)), get_last_day(add_months(ref, -1))
	accs = frappe.get_all("Account", filters={"company": company, "account_type": ["in", ["Cash", "Bank"]], "is_group": 0},
		fields=["name", "account_name", "account_type"])
	cash = [a.name for a in accs] or [""]

	def one(sql, *args):
		return flt(frappe.db.sql(sql, args)[0][0])

	owner = owner_account(create=False) or ""
	# transfers, handovers and the owner's own money are not income nor expenses
	skip = """ and voucher_no not in (select je.name from `tabJournal Entry` je where je.voucher_type='Contra Entry'
		or exists (select 1 from `tabJournal Entry Account` x where x.parent=je.name and x.account=%s))"""

	def inout(a, b):
		return (one("select sum(debit) from `tabGL Entry` where is_cancelled=0 and is_opening='No' and posting_date between %s and %s and account in %s" + skip, a, b, cash, owner),
			one("select sum(credit) from `tabGL Entry` where is_cancelled=0 and is_opening='No' and posting_date between %s and %s and account in %s" + skip, a, b, cash, owner))

	def own(col):
		return one(f"select sum({col}) from `tabGL Entry` where is_cancelled=0 and account=%s and posting_date between %s and %s", owner, start, end) if owner else 0

	income, expenses = inout(start, end)
	pin, pout = inout(pstart, pend)
	balances = {a.name: one("select sum(debit - credit) from `tabGL Entry` where is_cancelled=0 and account=%s", a.name) for a in accs}
	# the French chart has many cash/bank accounts: show only the ones in use, plus the company defaults
	used = {r[0] for r in frappe.db.sql("select distinct account from `tabGL Entry` where is_cancelled=0 and account in %s", [cash])}
	defaults = api.mode_funds(company) | set(frappe.get_cached_value("Company", company, ["default_cash_account", "default_bank_account"]) or [])
	shown = [a for a in accs if a.name in used or a.name in defaults] or accs
	weeks = []
	for i in range(7, -1, -1):
		wend = add_days(end if cint(offset) else nowdate(), -7 * i)
		wstart = add_days(wend, -6)
		a, b = inout(wstart, wend)
		weeks.append({"from": str(wstart), "to": str(wend), "in": a, "out": b})
	spent = """select gle.voucher_type, gle.voucher_no, gle.posting_date, sum(gle.debit - gle.credit) amount, max(gle.owner) owner, max(gle.account) account, max(gle.creation) created
		from `tabGL Entry` gle where gle.is_cancelled=0 and gle.account in %s and gle.posting_date between %s and %s
		group by gle.voucher_type, gle.voucher_no, gle.posting_date order by gle.posting_date desc, max(gle.creation) desc limit {0}"""
	moves = frappe.db.sql(spent.format(200), (cash, start, end), as_dict=True)
	# a month that has just begun goes on with the last whole days of the one before
	earlier = []
	if not cint(offset) and len(moves) < 25:
		days = [d[0] for d in frappe.db.sql("""select distinct posting_date from `tabGL Entry` where is_cancelled=0 and account in %s
			and posting_date between %s and %s order by posting_date desc limit 7""", (cash, pstart, pend))]
		earlier = frappe.db.sql(spent.format(200), (cash, days[-1], pend), as_dict=True) if days else []
	if app_role() == "manager":
		cancelled = frappe.db.sql("""select 'Payment Entry' voucher_type, name voucher_no, posting_date, owner, creation created,
			case when payment_type='Receive' then base_received_amount else -base_paid_amount end amount,
			case when payment_type='Receive' then paid_to else paid_from end account, 1 cancelled
			from `tabPayment Entry` where company=%s and docstatus=2 and posting_date between %s and %s
			and ((payment_type='Receive' and paid_to in %s) or (payment_type='Pay' and paid_from in %s))
			order by posting_date desc, creation desc limit 200""", (company, start, end, cash, cash), as_dict=True)
		moves = sorted(moves + cancelled, key=lambda m: (m.posting_date, m.created), reverse=True)
	for m in earlier:
		m.earlier = 1
	moves += earlier
	_transfer_amounts(moves, cash, accs)
	for m in moves:
		m.title = m.get("title") or _title(m)
		# a seller's payment is saved by the system user but owned by the seller who took the money
		who = frappe.db.get_value(m.voucher_type, m.voucher_no, "owner") if m.voucher_type in ("Payment Entry", "Journal Entry") else None
		m.by = frappe.utils.get_fullname(who or m.owner)
		m.category, m.order, m.order_title = _move_meta(m)
		m.papers = [{"id": x.name, "url": x.file_url, "name": x.file_name} for x in frappe.get_all("File", filters={"attached_to_doctype": m.voucher_type,
			"attached_to_name": m.voucher_no}, fields=["name", "file_url", "file_name"], order_by="creation desc")]
		m.files = len(m.papers)
		m.fund = next((a.account_name for a in accs if a.name == m.account), "")
	cats = frappe.db.sql(
		"""select acc.account_name name, sum(gle.debit - gle.credit) amount from `tabGL Entry` gle join `tabAccount` acc on acc.name=gle.account
		where gle.is_cancelled=0 and gle.company=%s and acc.root_type='Expense' and gle.posting_date between %s and %s
		group by acc.account_name having amount > 0 order by amount desc limit 8""", (company, start, end), as_dict=True)
	for c in cats:
		c.name = _plain_account(c.name)
	from atelier.payments import EPS, receivables

	debts = {c: d for c, d in receivables().items() if d.amount > EPS}
	people = {c.name: c for c in frappe.get_all("Customer", filters={"name": ["in", list(debts) or [""]]}, fields=["name", "customer_name", "mobile_no"])}
	debtors = []
	for c, d in debts.items():
		who = people.get(c) or frappe._dict(customer_name=c)
		invoices = min(d.amount, max(0, round(d.invoiced + d.opening - d.credit, 2)))
		debtors.append(frappe._dict(d, customer_name=who.customer_name, mobile_no=who.mobile_no, invoices=invoices, unbilled=round(d.amount - invoices, 2)))
	debtors.sort(key=lambda d: (-cint(d.late), -flt(d.amount)))
	cheques = frappe.db.sql(
		"""select pe.name, pe.party_name, pe.paid_amount amount, pe.reference_no, pe.reference_date, pe.posting_date, pe.paid_to
		from `tabPayment Entry` pe where pe.docstatus=1 and pe.company=%s and pe.payment_type='Receive' and pe.mode_of_payment='Cheque'
		and pe.clearance_date is null order by pe.reference_date asc, pe.posting_date asc""", company, as_dict=True)
	closings = _closings()
	with_reason = frappe.db.has_column("Journal Entry", "atelier_no_receipt")
	for m in moves:
		m.kind = "transfer" if m.category in (_("تحويل"), _("تحويل بين الصناديق")) else ("in" if m.amount > 0 else "out")
		if m.kind == "transfer":
			# a transfer nets to 0 across the funds: show what moved, not the net
			m.moved = flt(frappe.db.sql("""select sum(gle.debit) from `tabGL Entry` gle where gle.voucher_no=%s and gle.is_cancelled=0
				and gle.account in %s""", (m.voucher_no, cash))[0][0])
		if m.voucher_type == "Journal Entry":
			if frappe.db.get_value("Journal Entry",m.voucher_no,"is_opening")=="Yes":
				m.kind,m.title="opening",_("رصيد مرحّل")
			if app_role() == "manager" and m.kind == "out" and not m.cancelled:
				from atelier.corrections import is_simple_expense

				m.can_correct_expense = is_simple_expense(frappe.get_doc("Journal Entry", m.voucher_no))
				from atelier.expense_edit import recorded_here

				m.can_edit = m.can_correct_expense or recorded_here(m.voucher_no)
				m.reason = frappe.db.get_value("Journal Entry", m.voucher_no, "atelier_no_receipt") if with_reason else None
				m.wants_receipt = not m.files and not m.reason and not m.title.startswith(_("فرق إغلاق"))
			if owner and frappe.db.exists("Journal Entry Account", {"parent": m.voucher_no, "account": owner}):
				m.kind, m.category, m.wants_receipt = "owner", (_("سحب شخصي") if m.amount < 0 else _("إيداع من المالك")), False
			elif (frappe.db.get_value("Journal Entry", m.voucher_no, "user_remark") or "").startswith(_("تسليم صندوق")):
				m.kind, m.category, m.wants_receipt = "handover", _("تسليم صندوق"), False
				got, closed = frappe.db.sql("""select sum(jea.debit_in_account_currency), sum(jea.credit_in_account_currency)
					from `tabJournal Entry Account` jea join `tabAccount` acc on acc.name=jea.account
					where jea.parent=%s and acc.account_type='Cash'""", m.voucher_no)[0]
				m.handover = {"received": flt(got), "closed": flt(closed), "diff": round(flt(got) - flt(closed), 2)}
		if m.voucher_type == "Payment Entry":
			payment = frappe.db.get_value("Payment Entry", m.voucher_no, ["reference_no", "payment_type", "party_type"], as_dict=True) or {}
			m.ref = payment.get("reference_no")
			m.customer_receipt = payment.get("payment_type") == "Receive" and payment.get("party_type") == "Customer"
			m.supplier_payment = payment.get("payment_type") == "Pay" and payment.get("party_type") == "Supplier"
			if m.ref == "—":
				m.ref = None
	from atelier.payments import net_payables

	payables = [p for p in net_payables() if p.amount > 0.005]
	return {
		"month": str(start), "offset": cint(offset),
		"funds": [{"name": a.name, "label": a.account_name, "type": a.account_type, "balance": balances[a.name],
			"last_closing": next((c for c in closings if c["account"] == a.name), None),
			"cheques": sum(1 for c in cheques if c.paid_to == a.name)} for a in shown],
		"cheques": cheques, "closings": closings[:10],
		"cash_balance": sum(balances.values()),
		"income": income, "expenses": expenses, "profit": income - expenses, "owner_out": own("debit"), "owner_in": own("credit"), "prev_income": pin, "prev_expenses": pout,
		"payers": cint(one("""select count(distinct party) from `tabPayment Entry` where docstatus=1 and payment_type='Receive'
			and party_type='Customer' and posting_date between %s and %s""", start, end)),
		"weeks": weeks, "moves": [m for m in moves if not m.earlier], "earlier": [m for m in moves if m.earlier], "categories": cats, "debtors": debtors, "payables": payables,
		"modes": [{"value": v, "label": l} for v, l in api._enabled_payment_modes()],
	}


def _plain_account(name):
	"""Long chart-of-accounts names in a summary read as the thing they are; the official name stays in the books."""
	n = (name or "").lower()
	if n.startswith("variation") and "stock" in n:
		return _("مواد مصروفة من المخزون")
	if n.startswith("achats stock"):
		return _("مشتريات مواد")
	return name


CLOSINGS_KEY = "atelier_cash_closings"


def _closings():
	try:
		return json.loads(frappe.db.get_default(CLOSINGS_KEY) or "[]")
	except ValueError:
		return []


@frappe.whitelist(methods=["POST"])
def close_cash(account, counted, note=None):
	"""End of day: compare the cash counted with what the books say, and book any difference.

	The difference goes to the company's round-off account (gain when there is more cash, loss when less),
	so the fund then shows what is really in the drawer. Each closing is kept with who did it."""
	_manager_only()
	api._require("GL Entry")
	company = api._company()
	if tuple(frappe.db.get_value("Account", account, ["company", "account_type"]) or ()) != (company, "Cash"):
		frappe.throw(_("اختر صندوقًا نقديًا"))
	counted = flt(counted)
	if counted < 0:
		frappe.throw(_("المبلغ المعدود غير صحيح"))
	expected = flt(frappe.db.sql("select sum(debit - credit) from `tabGL Entry` where is_cancelled=0 and account=%s", account)[0][0])
	diff = round(counted - expected, 2)
	entry = None
	if abs(diff) >= 0.01:
		from atelier.cashbox import cash_diff_account

		off, cc = cash_diff_account(company), frappe.get_cached_value("Company", company, "round_off_cost_center") or frappe.get_cached_value("Company", company, "cost_center")
		je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Journal Entry", "company": company, "posting_date": nowdate(),
			"user_remark": _("فرق إغلاق الصندوق") + (" — " + note.strip()[:100] if note and note.strip() else ""),
			"accounts": [
				{"account": account, "debit_in_account_currency": diff if diff > 0 else 0, "credit_in_account_currency": -diff if diff < 0 else 0},
				{"account": off, "cost_center": cc, "debit_in_account_currency": -diff if diff < 0 else 0, "credit_in_account_currency": diff if diff > 0 else 0},
			]})
		je.insert()
		je.submit()
		entry = je.name
	row = {"account": account, "label": frappe.db.get_value("Account", account, "account_name"), "at": str(frappe.utils.now_datetime())[:16],
		"by": frappe.utils.get_fullname(frappe.session.user), "expected": expected, "counted": counted, "diff": diff,
		"note": (note or "").strip()[:200], "entry": entry}
	frappe.db.set_default(CLOSINGS_KEY, json.dumps(([row] + _closings())[:200], ensure_ascii=False))
	return row


@frappe.whitelist(methods=["POST"])
def clear_cheque(name, date=None):
	"""The bank collected the cheque: mark it so it leaves the waiting list."""
	_manager_only()
	pe = frappe.get_doc("Payment Entry", name)
	if pe.docstatus != 1 or pe.mode_of_payment != "Cheque":
		frappe.throw(_("هذا ليس صكًّا مسجّلًا"))
	frappe.db.set_value("Payment Entry", name, "clearance_date", date or nowdate(), update_modified=False)
	return True


def _move_meta(m):
	if m.voucher_type == "Payment Entry":
		pe = frappe.db.get_value("Payment Entry", m.voucher_no, ["payment_type", "party_type"], as_dict=True) or {}
		ref = frappe.db.get_value("Payment Entry Reference", {"parent": m.voucher_no}, ["reference_doctype", "reference_name"], as_dict=True)
		order = None
		if ref and ref.reference_doctype == "Sales Order":
			order = ref.reference_name
		elif ref and ref.reference_doctype == "Sales Invoice":
			order = frappe.db.get_value("Sales Invoice Item", {"parent": ref.reference_name, "sales_order": ["is", "set"]}, "sales_order")
		cat = _("دفعة عميل") if pe.get("payment_type") == "Receive" else (_("دفع لمورد") if pe.get("party_type") == "Supplier" else _("تحويل"))
		return cat, order, frappe.db.get_value("Sales Order", order, "atelier_subject") if order else None
	if m.voucher_type == "Journal Entry":
		if frappe.db.get_value("Journal Entry", m.voucher_no, "is_opening") == "Yes":
			return _("رصيد افتتاحي"), None, None
		acc = frappe.db.sql("""select acc.account_name, jea.project from `tabJournal Entry Account` jea join `tabAccount` acc on acc.name=jea.account
			where jea.parent=%s and acc.root_type in ('Expense','Asset') and acc.account_type not in ('Cash','Bank') limit 1""", m.voucher_no, as_dict=True)
		if not acc:
			return _("تحويل بين الصناديق"), None, None
		order = frappe.db.get_value("Sales Order", {"project": acc[0].project}, "name") if acc[0].project else None
		return acc[0].account_name, order, frappe.db.get_value("Sales Order", order, "atelier_subject") if order else None
	return m.voucher_type, None, None


def owner_account(create=True):
	"""The owner's current account (equity): personal withdrawals and deposits, never income nor expenses."""
	acc = frappe.db.get_default("atelier_owner_account")
	if acc and frappe.db.exists("Account", acc):
		return acc
	if not create:
		return None
	company = api._company()
	name = _("حساب المالك الجاري")
	acc = frappe.db.get_value("Account", {"company": company, "account_name": name, "is_group": 0})
	if not acc:
		parent = frappe.db.get_value("Account", {"company": company, "root_type": "Equity", "is_group": 1, "parent_account": ["is", "set"]}) or \
			frappe.db.get_value("Account", {"company": company, "root_type": "Equity", "is_group": 1})
		if not parent:
			frappe.throw(_("لا يوجد حساب حقوق ملكية في دليل الحسابات"))
		doc = frappe.get_doc({"doctype": "Account", "company": company, "account_name": name, "parent_account": parent, "is_group": 0, "root_type": "Equity"})
		doc.flags.ignore_permissions = True
		doc.insert()
		acc = doc.name
	frappe.db.set_default("atelier_owner_account", acc)
	return acc


@frappe.whitelist(methods=["POST"])
def owner_move(kind, account, amount, note=None, partner=None):
	"""«سحب شخصي» (money out of a fund to the owner) or «إيداع من المالك» (money into a fund from the owner)."""
	_manager_only()
	amount = flt(amount)
	if amount <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if kind not in ("withdraw", "deposit"):
		frappe.throw(_("نوع حركة غير معروف"))
	company = api._company()
	if tuple(frappe.db.get_value("Account", account, ["company", "account_type"]) or ()) not in ((company, "Cash"), (company, "Bank")):
		frappe.throw(_("اختر صندوقًا"))
	if not partner and (note or "").strip().startswith("[TP-"):
		frappe.throw("اختر الشريك من القائمة")
	if partner:
		if app_role() != "manager" or partner not in ("finance","work"):
			frappe.throw("راجع الشريك", frappe.PermissionError)
		note = "[TP-" + partner + "] " + (note or "")
	owner = owner_account()
	out = kind == "withdraw"
	if out:
		api.ensure_funds(account, amount)
	label = _("سحب شخصي") if out else _("إيداع من المالك")
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Journal Entry", "company": company, "posting_date": nowdate(),
		"user_remark": label + (" — " + note.strip()[:120] if note and note.strip() else ""),
		"accounts": [{"account": owner, "debit_in_account_currency": amount if out else 0, "credit_in_account_currency": 0 if out else amount},
			{"account": account, "debit_in_account_currency": 0 if out else amount, "credit_in_account_currency": amount if out else 0}]})
	je.insert(ignore_permissions=True)
	je.submit()
	return je.name


@frappe.whitelist(methods=["POST"])
def transfer_funds(from_account, to_account, amount, note=None):
	"""Move money between the workshop's cash box and bank."""
	if not frappe.has_permission("Journal Entry", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	amount = flt(amount)
	if amount <= 0 or from_account == to_account:
		frappe.throw(_("اختر صندوقين مختلفين ومبلغًا أكبر من صفر"))
	company = api._company()
	for a in (from_account, to_account):
		if frappe.db.get_value("Account", a, "account_type") not in ("Cash", "Bank"):
			frappe.throw(_("حساب غير صالح"))
	api.ensure_funds(from_account, amount)
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Contra Entry", "company": company, "posting_date": nowdate(),
		"user_remark": (note or _("تحويل بين الصناديق"))[:140],
		"accounts": [{"account": to_account, "debit_in_account_currency": amount}, {"account": from_account, "credit_in_account_currency": amount}]})
	je.insert()
	je.submit()
	return je.name


@frappe.whitelist(methods=["POST"])
def pay_supplier(invoice, mode_of_payment=None, amount=None, expected_outstanding=None):
	"""Pay what is left on a supplier invoice, or only part of it (amount)."""
	from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

	if not frappe.has_permission("Payment Entry", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	stale_balance = _("تغيّر الباقي على الفاتورة. أغلق نافذة الدفع وحدّث الصفحة قبل المحاولة من جديد.")
	try:
		doc = frappe.get_doc("Purchase Invoice", invoice, for_update=True)
	except frappe.QueryDeadlockError:
		# MariaDB can reject the lock if a concurrent payment changed this row after the first read.
		frappe.throw(stale_balance)
	if doc.docstatus != 1 or doc.company != api._company():
		frappe.throw(_("اختر فاتورة مورد معتمدة تخص هذه الشركة"))
	doc.check_permission("read")
	outstanding = flt(doc.outstanding_amount)
	if outstanding <= 0.005:
		frappe.throw(_("هذه الفاتورة خالصة بالفعل. أعد فتح فاتورة المورد لتحديث الباقي."))
	# ERPNext builds the payment from a regular read, which can still see an older transaction snapshot.
	visible_status, visible_outstanding = frappe.db.get_value("Purchase Invoice", invoice, ["docstatus", "outstanding_amount"]) or (None, None)
	if (visible_status != doc.docstatus or abs(flt(visible_outstanding) - outstanding) > 0.005
			or (expected_outstanding is not None and abs(api._amount(expected_outstanding) - outstanding) > 0.005)):
		frappe.throw(stale_balance)
	api._require_payment_mode(mode_of_payment)
	pe = get_payment_entry("Purchase Invoice", invoice, bank_account=api._cash_account(mode_of_payment, api._company()))
	pe.mode_of_payment = mode_of_payment
	if amount not in (None, ""):
		amount = api._amount(amount)
		if amount <= 0:
			frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
		if amount > flt(pe.paid_amount) + 0.005:
			frappe.throw(_("المبلغ أكبر من الباقي للمورد ({0})").format(frappe.format_value(pe.paid_amount, {"fieldtype": "Currency"})))
	if amount not in (None, "") and amount < flt(pe.paid_amount):
		pe.paid_amount = pe.received_amount = amount
		for r in pe.references:
			r.allocated_amount = min(amount, flt(r.outstanding_amount))
		if hasattr(pe, "set_amounts"):
			pe.set_amounts()
	if not any(flt(ref.allocated_amount) > 0 for ref in pe.references) or flt(pe.unallocated_amount) > 0.005:
		frappe.throw(_("تعذّر تخصيص كامل الدفعة لهذه الفاتورة. راجع حالة الفاتورة قبل تسجيل الدفع."))
	api.ensure_funds(pe.paid_from, pe.paid_amount)
	pe.posting_date = nowdate()
	pe.reference_no = pe.reference_no or "—"
	pe.reference_date = nowdate()
	pe.insert()
	pe.submit()
	return pe.name


# ---------------------------------------------------------------- customers: legal ids, people, credit limit, groups, contact log, stats, merge
CUSTOMER_FIELDS_2 = [
	{"fieldname": "atelier_rc", "label": "السجل التجاري RC", "fieldtype": "Data", "insert_after": "tax_id"},
	{"fieldname": "atelier_nis", "label": "NIS", "fieldtype": "Data", "insert_after": "atelier_rc"},
	{"fieldname": "atelier_ai", "label": "المادة AI", "fieldtype": "Data", "insert_after": "atelier_nis"},
	{"fieldname": "atelier_credit_limit", "label": "سقف الدين", "fieldtype": "Currency", "insert_after": "atelier_vip"},
	{"fieldname": "atelier_tags", "label": "التصنيفات", "fieldtype": "Small Text", "insert_after": "atelier_credit_limit"},
	{"fieldname": "atelier_contacts", "label": "الأشخاص", "fieldtype": "Text", "insert_after": "atelier_tags"},
]
DEFAULT_CUSTOMER_TAGS = [
	{"id": "t-wholesale", "name": "جملة", "color": "#2563EB"}, {"id": "t-partner", "name": "مطبعة شريكة", "color": "#22A06B"},
	{"id": "t-public", "name": "إدارة عمومية", "color": "#9B87F5"},
]


def customer_fields_2():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Customer": [{**f, "module": "Atelier"} for f in CUSTOMER_FIELDS_2]})


def customer_tags():
	try:
		return json.loads(frappe.db.get_default("atelier_customer_tags") or "null") or DEFAULT_CUSTOMER_TAGS
	except ValueError:
		return DEFAULT_CUSTOMER_TAGS


@frappe.whitelist(methods=["POST"])
def save_customer_tags(tags):
	if not _is_manager():
		frappe.throw(_("للمدير فقط"), frappe.PermissionError)
	out = [{"id": t.get("id") or frappe.generate_hash(length=8), "name": (t.get("name") or "").strip()[:40], "color": t.get("color") or "#9A94AC"}
		for t in frappe.parse_json(tags) or [] if (t.get("name") or "").strip()]
	frappe.db.set_default("atelier_customer_tags", json.dumps(out, ensure_ascii=False))
	return out


@frappe.whitelist(methods=["POST"])
def save_customer2(data):
	"""The customer form: base fields through save_customer (contact, address), then legal ids, people, limit, groups, note."""
	d = frappe.parse_json(data)
	d["tax_id"] = d.get("nif")
	name = api.save_customer(json.dumps(d, ensure_ascii=False))
	people = [{"name": (p.get("name") or "").strip()[:80], "role": (p.get("role") or "").strip()[:60], "phone": (p.get("phone") or "").strip()[:30]}
		for p in d.get("contacts") or [] if (p.get("name") or "").strip()]
	ids = {t["id"] for t in customer_tags()}
	frappe.db.set_value("Customer", name, {
		"atelier_rc": (d.get("rc") or "").strip() or None,
		"atelier_nis": (d.get("nis") or "").strip() or None,
		"atelier_ai": (d.get("ai") or "").strip() or None,
		"atelier_credit_limit": flt(d.get("credit_limit")),
		"atelier_tags": json.dumps([t for t in d.get("tags") or [] if t in ids]),
		"atelier_contacts": json.dumps(people, ensure_ascii=False),
		"atelier_note": (d.get("note") or "").strip()[:1000] or None,
		"atelier_tva_exempt": cint(d.get("tva_exempt")),
		**({"atelier_doc_lang": d.get("doc_lang") if d.get("doc_lang") in ("ar", "fr") else "fr"} if frappe.db.has_column("Customer", "atelier_doc_lang") else {}),
	})
	_party_picture("Customer", name, d)
	return name


def _party_picture(kind, name, data):
	if "picture" not in data:
		return
	import base64
	import io
	from PIL import Image
	from frappe.utils.file_manager import save_file

	doc = frappe.get_doc(kind, name)
	doc.check_permission("write")
	value = data["picture"]
	url = None
	if value:
		try:
			if not isinstance(value, str) or len(value)>1500000:
				raise ValueError
			image = Image.open(io.BytesIO(base64.b64decode(value, validate=True)))
			if image.format!="PNG" or max(image.size)>512:
				raise ValueError
			out = io.BytesIO()
			image.convert("RGBA").save(out, format="PNG")
		except (ValueError, OSError, Image.DecompressionBombError):
			frappe.throw(_("اختر صورة صالحة للملف"))
		url = save_file("profile-"+frappe.generate_hash(length=12)+".png", out.getvalue(), kind, name, is_private=1, df="image").file_url
	doc.db_set("image", url)


@frappe.whitelist()
def customer_credit(name):
	"""For the new-order form: is this customer over their credit limit? Designers and printers never see money."""
	if is_worker():
		c = frappe.db.get_value("Customer", name, ["customer_type", "mobile_no", "atelier_note"], as_dict=True) or {}
		return {"limit": 0, "owes": 0, "over": False, "note": c.get("atelier_note"), "tva_exempt": 0,
			"customer_type": c.get("customer_type"), "price_kind": api._price_kind(name), "mobile_no": c.get("mobile_no")}
	limit = flt(frappe.db.get_value("Customer", name, "atelier_credit_limit"))
	# computed for everyone who takes orders (a seller has no invoice rights, the limit must still apply):
	# the customer's account balance + what is still to be invoiced on his open orders
	from atelier.payments import customer_balance

	owes = customer_balance(name).total
	c = frappe.db.get_value("Customer", name, ["customer_type", "mobile_no", "atelier_note", "atelier_tva_exempt"], as_dict=True) or {}
	return {"limit": limit, "owes": owes, "over": bool(limit) and owes > limit, "note": c.get("atelier_note"), "tva_exempt": cint(c.get("atelier_tva_exempt")),
		"customer_type": c.get("customer_type"), "price_kind": api._price_kind(name), "mobile_no": c.get("mobile_no")}


@frappe.whitelist(methods=["POST"])
def add_customer_log(name, kind, text):
	no_worker()
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("read")
	text = (text or "").strip()
	if not text:
		frappe.throw(_("اكتب ما حدث"))
	label = {"call": "اتصال", "whatsapp": "واتساب", "visit": "زيارة", "promise": "وعد بالدفع"}.get(kind, "ملاحظة")
	doc.add_comment("Comment", f"<b>{label}:</b> " + frappe.utils.escape_html(text)[:2000])
	return customer2(name)


@frappe.whitelist(methods=["POST"])
def set_customer_disabled(name, disabled=1):
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("write")
	doc.db_set("disabled", cint(disabled))
	return cint(disabled)


@frappe.whitelist(methods=["POST"])
def merge_customers(source, target):
	"""Merge a duplicate into another customer: its orders, invoices, payments and files move over."""
	if not _is_manager():
		frappe.throw(_("الدمج للمدير فقط"), frappe.PermissionError)
	if source == target:
		frappe.throw(_("اختر عميلًا آخر"))
	legal = {"tax_id": "NIF", "atelier_rc": "RC", "atelier_nis": "NIS", "atelier_ai": "AI"}
	a, b = (frappe.db.get_value("Customer", c, [*legal, "customer_type"], as_dict=True) or frappe._dict() for c in (source, target))
	# two different NIF or RC are two different companies; otherwise the card that stays takes the numbers it lacks
	clash = [legal[f] for f in ("tax_id", "atelier_rc") if a[f] and b[f] and a[f].strip() != b[f].strip()]
	if clash:
		frappe.throw(_("لا يمكن الدمج: {0} مختلف في البطاقتين، فهما مؤسستان مختلفتان. إن كان الرقم خطأ فصحّحه أولًا.").format("، ".join(clash)))
	keep = {f: a[f] for f in legal if a[f] and not b[f]}
	if a.customer_type == "Company":
		keep["customer_type"] = "Company"
	frappe.rename_doc("Customer", source, target, merge=True, force=True)
	if keep:
		frappe.db.set_value("Customer", target, keep)
	return target


def customer_extras(name):
	"""Extra blocks for the profile: legal ids, people, limit, groups, contact log, stats."""
	c = frappe.db.get_value("Customer", name, ["tax_id", "atelier_rc", "atelier_nis", "atelier_ai", "atelier_credit_limit", "atelier_tags",
		"atelier_contacts", "disabled"], as_dict=True) or {}
	log = frappe.get_all("Comment", filters={"reference_doctype": "Customer", "reference_name": name, "comment_type": "Comment"},
		fields=["name", "content", "owner", "creation"], order_by="creation desc", limit=50)
	for l in log:
		l.by = frappe.utils.get_fullname(l.owner)
	months = frappe.db.sql("""select date_format(transaction_date, '%%Y-%%m') m, sum(grand_total) total from `tabSales Order`
		where customer=%s and docstatus=1 and transaction_date >= %s group by m order by m""", (name, add_days(get_first_day(nowdate()), -150)), as_dict=True)
	# the services the customer asks for (not the jobs' titles); the catch-all «general work» item says nothing, so it is left out
	top = frappe.db.sql("""select soi.item_name what, count(distinct so.name) n from `tabSales Order` so
		join `tabSales Order Item` soi on soi.parent=so.name where so.customer=%s and so.docstatus<2 and soi.item_code != 'SRV-GENERAL'
		group by soi.item_code, soi.item_name order by n desc limit 5""", name, as_dict=True)
	return {"legal": {"nif": c.get("tax_id"), "rc": c.get("atelier_rc"), "nis": c.get("atelier_nis"), "ai": c.get("atelier_ai")},
		"credit_limit": flt(c.get("atelier_credit_limit")), "tags": _jl(c.get("atelier_tags")), "contacts": _jl(c.get("atelier_contacts")),
		"disabled": cint(c.get("disabled")), "tva_exempt": cint(frappe.db.get_value("Customer", name, "atelier_tva_exempt")),
		"doc_lang": (frappe.db.get_value("Customer", name, "atelier_doc_lang") if frappe.db.has_column("Customer", "atelier_doc_lang") else None) or "fr", "folder": _folders().customer_folder(name), "log": log, "months": months, "top": top, "customer_tags": customer_tags()}


def demo_customers_2():
	frappe.set_user("Administrator")
	customer_fields_2()
	frappe.db.commit()


# ---------------------------------------------------------------- settings: workshop profile, documents and TVA, accounts, funds, alerts, backups
PROFILE_KEYS = ["name_ar", "name_fr", "address", "city", "phone", "phone2", "email", "rc", "nif", "nis", "ai", "rib", "logo"]
DOC_DEFAULTS = {"tva": 0, "tva_rate": 19, "footer": "شكرًا لثقتكم", "payment_days": 0, "quote_days": 15, "show_description": 1,
	"sign": 0, "two_receipts": 0, "terms": {},
	# printed on the work sheet of an order that has no tasks of its own; an emptied list prints none
	"steps": {"ar": ["الملف جاهز وموافق عليه", "طباعة", "قص", "تشطيب وتغليف"], "fr": ["Fichier validé (BAT)", "Impression", "Coupe", "Finition et emballage"]}}
ALERT_DEFAULTS = {"assign": 1, "mention": 1, "due": 1}
TVA_TEMPLATE = "TVA (atelier)"


def _manager_only():
	if not _is_manager():
		frappe.throw(_("الإعدادات للمدير فقط"), frappe.PermissionError)


def _json_default(key, fallback):
	try:
		v = json.loads(frappe.db.get_default(key) or "null")
	except ValueError:
		v = None
	return {**fallback, **(v or {})}


def workshop_profile():
	company = frappe.get_cached_doc("Company", api._company())
	base = {"name_ar": company.company_name.replace("Atelier Démo تجريبي", "مطبعة الرؤية"), "phone": company.phone_no, "email": company.email, "nif": company.tax_id, "logo": company.company_logo}
	from atelier.logo import saved_preferences
	saved = _json_default("atelier_profile", {k: base.get(k) or "" for k in PROFILE_KEYS})
	return saved_preferences(saved) | {k: v for k, v in saved.items() if k in PROFILE_KEYS}


def doc_settings():
	return _json_default("atelier_docs", DOC_DEFAULTS)


def alert_settings():
	return _json_default("atelier_alerts", ALERT_DEFAULTS)


@frappe.whitelist()
def settings():
	from atelier.logo import preview_url
	_manager_only()
	profile = workshop_profile()
	company = api._company()
	from atelier import gear
	from atelier.production import _team
	from atelier.purchase_requests import REVIEW_ROLE
	users = frappe.get_all("User", filters={"user_type": "System User", "name": ["not in", ["Administrator", "Guest"]]},
		fields=["name", "full_name", "enabled", "last_login"], order_by="full_name asc")
	for u in users:
		u.role = app_role(u.name)
		u.purchase_reviewer = REVIEW_ROLE in frappe.get_roles(u.name)
		u.member = next((m["name"] for m in _team() if m.get("user") == u.name), None)
	accs = frappe.get_all("Account", filters={"company": company, "account_type": ["in", ["Cash", "Bank"]], "is_group": 0, "disabled": 0},
		fields=["name", "account_name", "account_type"])
	used = {r[0] for r in frappe.db.sql("select distinct account from `tabGL Entry` where is_cancelled=0")}
	defaults = api.mode_funds(company) | set(frappe.get_cached_value("Company", company, ["default_cash_account", "default_bank_account"]) or [])
	modes = []
	for v, label in api.all_modes():
		if frappe.db.exists("Mode of Payment", v):
			modes.append({"value": v, "label": label, "account": frappe.db.get_value("Mode of Payment Account", {"parent": v, "company": company}, "default_account")})
	return {
		"can_manage_costs": can_manage_operating_costs(),
		"profile": profile, "logo_preview": preview_url(profile.get("logo")), "docs": doc_settings(), "alerts": alert_settings(),
		"users": users, "funds": [a for a in accs if a.name in used or a.name in defaults], "all_funds": accs, "modes": modes,
		"backups": _backups(), "email": email_settings(), "folders": _folders().settings(),
		"summary": _settings_summary(company), "asset_from": gear.asset_from(),
	}


def _settings_summary(company):
	"""The current value of each section, shown beside its name in the settings list."""
	from atelier import labour, setup_wizard, study_settings, yearend
	cfg, done = get_config(), setup_wizard._done()
	year = getdate(nowdate()).year
	fy = frappe.db.get_value("Fiscal Year", {"year_start_date": ["<=", nowdate()], "year_end_date": [">=", nowdate()]}, "name")
	out = {"columns": len(cfg["columns"]), "statuses": len(cfg.get("statuses") or []), "labels": len(cfg.get("labels") or []),
		"calendar": calendar_settings(), "setup": [sum(1 for v in done.values() if v), len(done)],
		"year": year, "year_closed": bool(fy and yearend._closed(frappe._dict(name=fy), company)), "wages": None, "ai": None}
	if can_manage_operating_costs():
		w = labour.rates()
		out["wages"] = flt(sum(x["amount"] * x["count"] for x in w["team"]) + w["operator"] * w["workers"] + sum(w["shares"].values()), 2)
		ai = study_settings.credentials()
		out["ai"] = ai.get("model") if ai.get("key") else None
	return out


@frappe.whitelist(methods=["POST"])
def save_profile(profile):
	_manager_only()
	p = frappe.parse_json(profile) or {}
	clean = {k: (str(p.get(k) or "").strip())[:300] for k in PROFILE_KEYS}
	from atelier.logo import preferences
	clean.update(preferences(p), logo_basis=2)
	frappe.db.set_default("atelier_profile", json.dumps(clean, ensure_ascii=False))
	company = api._company()
	frappe.db.set_value("Company", company, {"phone_no": clean["phone"] or None, "email": clean["email"] or None, "tax_id": clean["nif"] or None,
		"company_logo": clean["logo"] or None})
	_sync_mail_name()  # the sender name follows the shop's name
	return workshop_profile()


def _tva_template(rate):
	company = api._company()
	name = frappe.db.get_value("Sales Taxes and Charges Template", {"title": TVA_TEMPLATE, "company": company})
	# the account must say the rate charged: «TVA 19%» for 19% (the chart has several TVA accounts, e.g. 9%)
	rate_txt = f"{flt(rate):g}%"
	# the exact rate, not one that contains it: «9%» must not pick «TVA 19%»
	import re

	account = next((a.name for a in frappe.get_all("Account", filters={"company": company, "is_group": 0, "root_type": "Liability",
		"account_type": "Tax", "account_name": ["like", f"%{rate_txt}%"]}, fields=["name", "account_name"])
		if re.search(rf"(?<![\d.,]){re.escape(rate_txt)}", a.account_name)), None)
	if not account:
		base = frappe.db.get_value("Account", {"company": company, "account_number": "4457", "is_group": 0}) or \
			frappe.db.get_value("Account", {"company": company, "account_type": "Tax", "is_group": 0, "root_type": "Liability"})
		parent = frappe.db.get_value("Account", base, "parent_account") if base else None
		if parent:
			doc = frappe.get_doc({"doctype": "Account", "company": company, "account_name": f"TVA collectée {rate_txt}", "parent_account": parent,
				"account_type": "Tax", "tax_rate": flt(rate), "is_group": 0, "root_type": "Liability"})
			doc.flags.ignore_permissions = True
			doc.insert()
			account = doc.name
		else:
			account = base
	if not account:
		frappe.throw(_("لا يوجد حساب ضريبة TVA في دليل الحسابات"))
	doc = frappe.get_doc("Sales Taxes and Charges Template", name) if name else frappe.new_doc("Sales Taxes and Charges Template")
	doc.title, doc.company = TVA_TEMPLATE, company
	doc.taxes = []
	doc.append("taxes", {"charge_type": "On Net Total", "account_head": account, "description": f"TVA {flt(rate):g}%", "rate": flt(rate)})
	doc.save(ignore_permissions=True)
	return doc.name


def _both_languages(lists):
	return {lang: [x for x in (str(line or "").strip()[:200] for line in ((lists or {}).get(lang) or [])[:12]) if x] for lang in ("ar", "fr")}


def _clean_terms(terms):
	"""{kind: {language: [line, …]}}: the conditions printed under each document, as the manager wrote them."""
	from atelier.printing import TERM_KINDS

	out = {}
	for kind in TERM_KINDS:
		lines = _both_languages((terms or {}).get(kind))
		if any(lines.values()):
			out[kind] = lines
	return out


@frappe.whitelist(methods=["POST"])
def save_doc_settings(docs):
	_manager_only()
	d = frappe.parse_json(docs) or {}
	clean = {"tva": cint(d.get("tva")), "tva_rate": min(100, max(0, flt(d.get("tva_rate") or 19))), "footer": str(d.get("footer") or "")[:300],
		"payment_days": max(0, cint(d.get("payment_days"))), "quote_days": max(1, cint(d.get("quote_days")) or 15),
		"show_description": 1 if d.get("show_description") else 0}
	saved = doc_settings()
	for key in ("sign", "two_receipts"):
		clean[key] = cint(bool(d.get(key))) if key in d else saved[key]
	clean["terms"] = _clean_terms(d["terms"]) if "terms" in d else saved["terms"]
	clean["steps"] = _both_languages(d["steps"]) if "steps" in d else saved["steps"]
	if clean["tva"]:
		clean["tva_template"] = _tva_template(clean["tva_rate"])
	frappe.db.set_default("atelier_docs", json.dumps(clean, ensure_ascii=False))
	return clean


def apply_tva(so, *, customer=None):
	"""New order: add the TVA template when TVA is on and the customer is not exempt."""
	d = doc_settings()
	if not d.get("tva") or not d.get("tva_template"):
		return
	if cint(frappe.db.get_value("Customer", customer or so.customer, "atelier_tva_exempt")):
		return
	so.taxes_and_charges = d["tva_template"]
	so.set("taxes", [])
	from erpnext.controllers.accounts_controller import get_taxes_and_charges
	for t in get_taxes_and_charges("Sales Taxes and Charges Template", d["tva_template"]) or []:
		so.append("taxes", t)


STAFF_ROLES = ["Sales User", "Projects User", "Stock User", "Purchase User"]
MANAGER_ROLES = STAFF_ROLES + ["Sales Manager", "Accounts User", "Accounts Manager", "Item Manager", "Purchase Manager", "Projects Manager", "Sales Master Manager",
	"Purchase Master Manager", "Stock Manager"]  # price list (Item Price); new suppliers (Supplier create); stock count (Stock Reconciliation)
# The workshop's four roles. Manager sees everything; sales works on orders, customers and payments but never
# cost or profit; designer and printer see only the cards they are on, without prices.
ROLE_GRANTS = {
	"manager": MANAGER_ROLES,
	"sales": STAFF_ROLES,
	"designer": ["Sales User", "Projects User"],
	"printer": ["Sales User", "Projects User", "Stock User"],
}
WORKERS = ("designer", "printer")


def app_role(user=None):
	user = user or frappe.session.user
	roles = frappe.get_roles(user)
	if user == "Administrator" or "System Manager" in roles or "Accounts Manager" in roles:
		return "manager"
	r = frappe.db.get_default("atelier_role", parent=user)
	return r if r in ROLE_GRANTS else "sales"


def is_worker(user=None):
	return app_role(user) in WORKERS


def no_worker():
	if is_worker():
		frappe.throw(_("هذه الصفحة غير متاحة لدورك"), frappe.PermissionError)


def _is_local(netloc):
	host = (netloc or "").split(":")[0].lower()
	return host in ("localhost", "127.0.0.1", "0.0.0.0", "::1") or host.endswith(".localhost") or host.startswith(("192.168.", "10."))


def remember_public_url():
	"""Called on boot: the first time the app is opened from a public address (e.g. the Tailscale link),
	remember it, so links made on the shop's own computer (localhost) still work on the workers' phones."""
	req = getattr(frappe.local, "request", None)
	if not req:
		return
	from urllib.parse import urlsplit

	h = urlsplit(req.host_url)
	if h.scheme == "https" and not _is_local(h.netloc):
		url = f"https://{h.netloc}"
		if frappe.db.get_default("atelier_public_url") != url:
			frappe.db.set_default("atelier_public_url", url)
			frappe.db.commit()  # boot is a GET request: Frappe does not commit it by itself


def _here(link):
	"""A link the person receiving it can open: the shop's public address when the manager is on the shop's own
	computer (localhost), else the address the manager is using."""
	req = getattr(frappe.local, "request", None)
	if not link:
		return link
	from urllib.parse import urlsplit, urlunsplit

	u = urlsplit(link)
	base = urlsplit(req.host_url) if req else None
	public = frappe.db.get_default("atelier_public_url")
	if public and (not base or _is_local(base.netloc)):
		base = urlsplit(public)
	if not base:
		return link
	return urlunsplit((base.scheme, base.netloc, u.path, u.query, u.fragment))


@frappe.whitelist(methods=["POST"])
def set_user_password(email, password):
	"""The manager sets a password and tells it to the employee (simpler than a link for a small shop)."""
	_manager_only()
	if email in ("Administrator", "Guest") or not frappe.db.exists("User", email):
		frappe.throw(_("الحساب غير موجود"))
	_check_password(password)
	from frappe.utils.password import update_password

	update_password(email, password, logout_all_sessions=True)
	return {"ok": 1}


def _check_password(password):
	"""One rule for the manager's window and the employee's link page: 8+ characters, not only digits."""
	password = password or ""
	if len(password) < 8:
		frappe.throw(_("كلمة السر 8 أحرف على الأقل"))
	if password.isdigit() or len(set(password)) < 4:
		frappe.throw(_("كلمة السر سهلة جدًا: امزج حروفًا وأرقامًا"))


@frappe.whitelist(allow_guest=True, methods=["POST"])
@rate_limit(limit=10, seconds=600)
def password_by_link(key, password):
	"""The employee's own link (from «كلمة السر» ← «رابط»): checks the link, then sets the password."""
	from frappe.core.doctype.user.user import _get_user_for_update_password
	from frappe.utils.password import update_password

	r = _get_user_for_update_password(key, None)
	if not r.user or r.message:
		frappe.throw(_("الرابط مستعمل من قبل أو انتهت صلاحيته. اطلب رابطًا جديدًا من مدير المطبعة."))
	_check_password(password)
	update_password(r.user, password, logout_all_sessions=True)
	frappe.db.set_value("User", r.user, "reset_password_key", "")
	return {"email": r.user}


@frappe.whitelist(methods=["POST"])
def save_user(email, full_name, role="sales", enabled=1, purchase_reviewer=None):
	"""Create or update a login for a team member. No password is set here: a reset link is returned for the person to choose one."""
	_manager_only()
	email = (email or "").strip().lower()
	if not frappe.utils.validate_email_address(email):
		frappe.throw(_("البريد غير صالح"))
	new = not frappe.db.exists("User", email)
	user = frappe.new_doc("User") if new else frappe.get_doc("User", email)
	if new:
		user.email = email
		user.send_welcome_email = 0
		user.user_type = "System User"
	parts = (full_name or email).strip().split(" ", 1)
	user.first_name, user.last_name = parts[0], (parts[1] if len(parts) > 1 else None)
	user.enabled = cint(enabled)
	user.language = "ar"
	role = role if role in ROLE_GRANTS else "sales"
	user.set("roles", [r for r in user.roles if r.role not in MANAGER_ROLES])
	for r in ROLE_GRANTS[role]:
		user.append("roles", {"role": r})
	if purchase_reviewer is not None:
		from atelier.purchase_requests import REVIEW_ROLE
		user.set("roles", [r for r in user.roles if r.role != REVIEW_ROLE])
		if cint(purchase_reviewer):
			if not frappe.db.exists("Role", REVIEW_ROLE):
				frappe.get_doc({"doctype": "Role", "role_name": REVIEW_ROLE, "desk_access": 0}).insert(
					ignore_permissions=True, ignore_if_duplicate=True)
			user.append("roles", {"role": REVIEW_ROLE})
	user.save(ignore_permissions=True)
	frappe.db.set_default("atelier_role", role, parent=user.name)
	link = _here(user._reset_password(send_email=False)) if new else None
	if new:
		from atelier.production import link_member
		link_member(user.name, user.full_name)
	return {"name": user.name, "link": link}


@frappe.whitelist(methods=["POST"])
def add_to_team(email):
	"""One click from Settings: the login becomes a person in the team, linked to it."""
	_manager_only()
	if not frappe.db.exists("User", email):
		frappe.throw(_("الحساب غير موجود"))
	from atelier.production import link_member
	return link_member(email)


@frappe.whitelist()
def team_accounts():
	"""Logins a team member can be linked to."""
	if not frappe.has_permission("Project", "write"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	return frappe.get_all("User", filters={"user_type": "System User", "enabled": 1, "name": ["not in", ["Administrator", "Guest"]]},
		fields=["name", "full_name"], order_by="full_name asc")


@frappe.whitelist(methods=["POST"])
def reset_link(email):
	_manager_only()
	return _here(frappe.get_doc("User", email)._reset_password(send_email=False))


@frappe.whitelist(methods=["POST"])
def rename_fund(account, label):
	_manager_only()
	if frappe.db.get_value("Account", account, "account_type") not in ("Cash", "Bank"):
		frappe.throw(_("حساب غير صالح"))
	label = (label or "").strip()[:80]
	if not label:
		frappe.throw(_("اكتب اسمًا"))
	frappe.db.set_value("Account", account, "account_name", label)
	return label


@frappe.whitelist(methods=["POST"])
def set_mode_account(mode, account, label=None):
	"""Which fund a payment method lands in, and the name shown for it."""
	_manager_only()
	label = (label or "").strip()[:60]
	if label:
		_save_modes([(v, label if v == mode else old) for v, old in api.all_modes()])
	company = api._company()
	mop = frappe.get_doc("Mode of Payment", mode)
	row = next((r for r in mop.accounts if r.company == company), None)
	if row:
		row.default_account = account
	else:
		mop.append("accounts", {"company": company, "default_account": account})
	mop.save(ignore_permissions=True)
	return account


@frappe.whitelist(methods=["POST"])
def save_alerts(alerts):
	_manager_only()
	a = frappe.parse_json(alerts) or {}
	clean = {k: cint(a.get(k)) for k in ALERT_DEFAULTS}
	frappe.db.set_default("atelier_alerts", json.dumps(clean))
	return clean


def _backups():
	import os
	path = frappe.get_site_path("private", "backups")
	if not os.path.isdir(path):
		return []
	files = sorted((f for f in os.listdir(path) if f.endswith((".sql.gz", ".tar"))), reverse=True)[:12]
	now, out = now_datetime(), []
	for f in files:
		stat = os.stat(os.path.join(path, f))
		age = max(0, time.time() - stat.st_mtime)  # the machine clock may be in another time zone than the site
		out.append({"file": f, "size": stat.st_size, "url": "/backups/" + f, "at": str(add_to_date(now, seconds=-int(age)))[:16],
			"days": int(age // 86400), "kind": "data" if f.endswith(".sql.gz") else "private" if "private" in f else "files"})
	return out


@frappe.whitelist(methods=["POST"])
def backup_now():
	_manager_only()
	from frappe.utils.backups import new_backup
	new_backup(ignore_files=False, force=True)
	return _backups()


def settings_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
	create_custom_fields({"Customer": [{"fieldname": "atelier_tva_exempt", "label": "معفى من TVA", "fieldtype": "Check", "insert_after": "atelier_ai", "module": "Atelier"}]})


def demo_settings():
	frappe.set_user("Administrator")
	settings_fields()
	frappe.db.commit()


# ---------------------------------------------------------------- reports: one period against the previous one
def _period(kind, start=None, end=None):
	from frappe.utils import add_months, getdate
	today = getdate(nowdate())
	if kind == "custom" and start and end:
		a, b = getdate(start), getdate(end)
		n = (b - a).days + 1
		return a, b, add_days(a, -n), add_days(a, -1)
	if kind == "year":
		a = today.replace(month=1, day=1)
		return a, a.replace(month=12, day=31), a.replace(year=a.year - 1), a.replace(year=a.year - 1, month=12, day=31)
	if kind == "quarter":
		q = (today.month - 1) // 3
		a = today.replace(month=q * 3 + 1, day=1)
		b = get_last_day(add_months(a, 2))
		pa = add_months(a, -3)
		return a, b, pa, get_last_day(add_months(pa, 2))
	a = get_first_day(today)
	pa = add_months(a, -1)
	return a, get_last_day(a), pa, get_last_day(pa)


@frappe.whitelist()
def reports2(period="month", start=None, end=None):
	api._require("GL Entry")
	company = api._company()
	a, b, pa, pb = _period(period, start, end)

	def one(sql, *args):
		return flt(frappe.db.sql(sql, args)[0][0])

	def figures(x, y):
		inv = one("select sum(base_net_total) from `tabSales Invoice` where docstatus=1 and company=%s and posting_date between %s and %s", company, x, y)
		got = one("""select sum(base_received_amount) from `tabPayment Entry` where docstatus=1 and company=%s and payment_type='Receive'
			and party_type='Customer' and posting_date between %s and %s""", company, x, y)
		# money given back to customers (a cancelled order, a return) is not collected money
		got -= one("""select sum(base_paid_amount) from `tabPayment Entry` where docstatus=1 and company=%s and payment_type='Pay'
			and party_type='Customer' and posting_date between %s and %s""", company, x, y)
		got -= one("""select sum(jea.debit) from `tabJournal Entry Account` jea join `tabJournal Entry` je on je.name=jea.parent
			where je.docstatus=1 and je.company=%s and je.is_opening='No' and je.posting_date between %s and %s and jea.party_type='Customer'
			and exists (select 1 from `tabJournal Entry Account` c join `tabAccount` acc on acc.name=c.account
				where c.parent=je.name and acc.account_type in ('Cash','Bank') and c.credit > 0)""", company, x, y)
		pl = dict(frappe.db.sql("""select acc.root_type, sum(gle.credit - gle.debit) from `tabGL Entry` gle join `tabAccount` acc on acc.name=gle.account
			where gle.company=%s and gle.is_cancelled=0 and gle.voucher_type<>'Period Closing Voucher' and gle.posting_date between %s and %s and acc.root_type in ('Income','Expense') group by acc.root_type""", (company, x, y)))
		orders = frappe.db.sql("""select count(*), coalesce(sum(grand_total), 0) from `tabSales Order` where docstatus<2 and company=%s
			and ifnull(atelier_archived, 0) in (0, 1) and transaction_date between %s and %s""", (company, x, y))[0]
		return {"invoiced": inv, "collected": got, "income": flt(pl.get("Income")), "expenses": -flt(pl.get("Expense")),
			"profit": flt(pl.get("Income")) + flt(pl.get("Expense")), "orders": cint(orders[0]), "orders_total": flt(orders[1])}

	now, prev = figures(a, b), figures(pa, pb)
	# delivered on time: first delivery note of each order delivered in the period, against its due date
	late = frappe.db.sql("""select so.name, so.delivery_date, min(dn.posting_date) delivered from `tabSales Order` so
		join `tabDelivery Note Item` dni on dni.against_sales_order=so.name join `tabDelivery Note` dn on dn.name=dni.parent and dn.docstatus=1
		where so.company=%s group by so.name having delivered between %s and %s""", (company, a, b), as_dict=True)
	now["delivered"] = len(late)
	now["late"] = sum(1 for r in late if r.delivery_date and r.delivered > r.delivery_date)
	# 12 months of sales and expenses
	from frappe.utils import add_months
	months = []
	for i in range(11, -1, -1):
		m0 = get_first_day(add_months(b, -i))
		m1 = get_last_day(m0)
		months.append({"month": str(m0),
			"sales": one("select sum(base_net_total) from `tabSales Invoice` where docstatus=1 and company=%s and posting_date between %s and %s", company, m0, m1),
			"expenses": one("""select sum(gle.debit - gle.credit) from `tabGL Entry` gle join `tabAccount` acc on acc.name=gle.account
				where gle.company=%s and gle.is_cancelled=0 and gle.voucher_type<>'Period Closing Voucher' and acc.root_type='Expense' and gle.posting_date between %s and %s""", company, m0, m1)})
	# profit of the period's orders: the figures of «ربح الطلبات» and of the card, for whoever may see costs
	from atelier.materials import order_profits
	profit = [{"name": r["order"], "title": r["title"], "customer": r["customer"], "revenue": r["sale"], "cost": r["cost"] or None,
		"result": r["profit"], "margin": r["margin"]} for r in order_profits(a, b)] if cost_admin() else []
	profit.sort(key=lambda r: r["margin"] if r["margin"] is not None else 999)
	# money in by payment method, expenses by account, purchases by supplier, materials used from stock
	by_mode = frappe.db.sql("""select mode_of_payment mode, count(*) n, sum(base_received_amount) total from `tabPayment Entry`
		where docstatus=1 and company=%s and payment_type='Receive' and party_type='Customer' and posting_date between %s and %s
		group by mode_of_payment order by total desc""", (company, a, b), as_dict=True)
	labels = dict(api.all_modes())
	for r in by_mode:
		r.label = labels.get(r.mode, r.mode or "غير محدد")
	expense_types = frappe.db.sql("""select acc.account_name name, sum(gle.debit - gle.credit) total from `tabGL Entry` gle join `tabAccount` acc on acc.name=gle.account
		where gle.is_cancelled=0 and gle.company=%s and gle.voucher_type<>'Period Closing Voucher' and acc.root_type='Expense' and gle.posting_date between %s and %s
		group by acc.account_name having total > 0 order by total desc limit 8""", (company, a, b), as_dict=True)
	for c in expense_types:
		c.name = _plain_account(c.name)
	purchases = frappe.db.sql("""select supplier, supplier_name name, count(*) n, sum(base_net_total) total from `tabPurchase Invoice`
		where docstatus=1 and company=%s and posting_date between %s and %s group by supplier order by total desc limit 8""", (company, a, b), as_dict=True)
	materials = frappe.db.sql("""select sle.item_code, item.item_name name, item.stock_uom uom, -sum(sle.actual_qty) qty, -sum(sle.stock_value_difference) total
		from `tabStock Ledger Entry` sle join `tabItem` item on item.name=sle.item_code
		where sle.is_cancelled=0 and sle.company=%s and sle.voucher_type='Stock Entry' and sle.actual_qty < 0 and sle.posting_date between %s and %s
		group by sle.item_code order by total desc limit 10""", (company, a, b), as_dict=True)
	top_customers = frappe.db.sql("""select customer, customer_name name, count(*) n, sum(base_net_total) total from `tabSales Invoice`
		where docstatus=1 and company=%s and posting_date between %s and %s group by customer order by total desc limit 6""", (company, a, b), as_dict=True)
	top_services = frappe.db.sql("""select soi.item_name name, count(distinct so.name) n, sum(soi.base_net_amount) total from `tabSales Order Item` soi
		join `tabSales Order` so on so.name=soi.parent where so.docstatus<2 and so.company=%s and so.transaction_date between %s and %s
		group by soi.item_name order by total desc limit 6""", (company, a, b), as_dict=True)
	# team: cards each member is on, done in the period, still open, late
	cfg = get_config()
	deliver = _deliver_col(cfg)
	team = {}
	today = frappe.utils.getdate(nowdate())
	for so in frappe.get_all("Sales Order", filters={"docstatus": ["<", 2], "atelier_members": ["is", "set"]},
			fields=["name", "atelier_members", "atelier_column", "per_delivered", "delivery_date", "transaction_date", "modified", "atelier_archived"], limit=2000):
		done = flt(so.per_delivered) >= 100 or so.atelier_column == deliver
		for m in _jl(so.atelier_members):
			t = team.setdefault(m, {"name": m, "done": 0, "open": 0, "late": 0})
			if done:
				if a <= frappe.utils.getdate(so.modified) <= b:
					t["done"] += 1
			elif not cint(so.atelier_archived):
				t["open"] += 1
				if so.delivery_date and frappe.utils.getdate(so.delivery_date) < today:
					t["late"] += 1
	roles = {m["name"]: m.get("role") for m in production._team()}
	for t in team.values():
		t["role"] = roles.get(t["name"])
	return {"period": {"kind": period, "from": str(a), "to": str(b), "prev_from": str(pa), "prev_to": str(pb)},
		"now": now, "prev": prev, "months": months, "profit": profit,
		"top_customers": top_customers, "top_services": top_services, "team": sorted(team.values(), key=lambda t: -t["done"]),
		"by_mode": by_mode, "expense_types": expense_types, "purchases": purchases, "materials": materials}


def payment_order_field():
	"""Payment Entry → the order an advance was taken for (used to keep advances on their own order)."""
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Payment Entry": [
		{"fieldname": "atelier_order", "label": "طلب التسبيق", "fieldtype": "Link", "options": "Sales Order",
			"insert_after": "party_name", "read_only": 1, "module": "Atelier"},
		{"fieldname": "atelier_receipt_key", "label": "معرّف محاولة التحصيل", "fieldtype": "Data", "unique": 1,
			"insert_after": "atelier_order", "read_only": 1, "no_copy": 1, "hidden": 1, "module": "Atelier"},
		{"fieldname": "atelier_receipt_input", "label": "بصمة محاولة التحصيل", "fieldtype": "Data",
			"insert_after": "atelier_receipt_key", "read_only": 1, "no_copy": 1, "hidden": 1, "module": "Atelier"},
	]})
	frappe.db.commit()


# ---------------------------------------------------------------- outgoing email (password reset, new accounts)
MAIL_ACCOUNT = "البريد الصادر"  # renamed to the shop name on save (_sync_mail_name)


def email_settings():
	name = frappe.db.get_value("Email Account", {"default_outgoing": 1}) or frappe.db.get_value("Email Account", MAIL_ACCOUNT)
	if not name:
		return {"configured": 0, "email_id": "", "smtp_server": "", "smtp_port": 587, "security": "tls", "login_id": ""}
	a = frappe.get_doc("Email Account", name)
	return {"configured": 1, "name": a.name, "email_id": a.email_id, "smtp_server": a.smtp_server, "smtp_port": a.smtp_port or 587,
		"security": "ssl" if a.use_ssl_for_outgoing else "tls" if a.use_tls else "none", "login_id": a.login_id or "",
		"has_password": 1 if a.get_password("password", raise_exception=False) else 0}


@frappe.whitelist(methods=["POST"])
def save_email(cfg):
	"""Outgoing mail through the workshop's own mailbox. The password is typed by the manager and stored encrypted by Frappe."""
	_manager_only()
	c = frappe.parse_json(cfg) or {}
	email = (c.get("email_id") or "").strip()
	if not frappe.utils.validate_email_address(email) or not (c.get("smtp_server") or "").strip():
		frappe.throw(_("اكتب البريد وخادم الإرسال"))
	name = frappe.db.get_value("Email Account", {"default_outgoing": 1}) or frappe.db.get_value("Email Account", MAIL_ACCOUNT)
	a = frappe.get_doc("Email Account", name) if name else frappe.new_doc("Email Account")
	if a.is_new():
		a.email_account_name = MAIL_ACCOUNT
	a.email_id = email
	a.enable_outgoing, a.default_outgoing, a.enable_incoming = 1, 1, 0
	a.smtp_server = c["smtp_server"].strip()
	a.smtp_port = cint(c.get("smtp_port")) or 587
	sec = c.get("security") or "tls"
	a.use_tls, a.use_ssl_for_outgoing = (1 if sec == "tls" else 0), (1 if sec == "ssl" else 0)
	login = (c.get("login_id") or "").strip()
	a.login_id_is_different = 1 if login and login != email else 0
	a.login_id = login if a.login_id_is_different else None
	if c.get("password"):
		a.password = c["password"]
	a.awaiting_password = 0
	a.flags.ignore_validate = False
	try:
		a.save(ignore_permissions=True)
	except frappe.ValidationError as e:
		# ERPNext tests the mailbox on save and answers in English: say what to check, in Arabic
		frappe.clear_messages()
		frappe.throw(_("تعذّر الاتصال بخادم البريد. تحقّق من الخادم والمنفذ ونوع الحماية والبريد وكلمة السر.") + f" ({str(e)[:120]})")
	_sync_mail_name(a.name)
	return email_settings()


def _sync_mail_name(name=None):
	"""Customers see the account name as the sender: it is the shop's name, never the product's."""
	name = name or frappe.db.get_value("Email Account", {"default_outgoing": 1})
	if not name:
		return
	prof = workshop_profile()
	want = f"{(prof.get('name_ar') or api._company()).strip()[:90]}"
	if want and name != want and not frappe.db.exists("Email Account", want):
		# Workshop managers already manage the default sender via save_email.
		_manager_only()
		from frappe.model.rename_doc import rename_doc
		rename_doc("Email Account", name, want, force=True, ignore_permissions=True, show_alert=False)


@frappe.whitelist(methods=["POST"])
def test_email(to):
	_manager_only()
	frappe.sendmail(recipients=[to], subject="توش برينت — رسالة تجريبية", message="<p dir='rtl'>البريد الصادر يعمل.</p>", now=True)
	return True


# ---------------------------------------------------------------- suppliers: list, profile, purchase orders, supplier invoices, payments


def can_manage_operating_costs():
	return cost_admin() and bool(frappe.has_permission("GL Entry", "read"))


def cost_admin():
	return app_role() == "manager"


def require_cost_admin():
	if not cost_admin():
		frappe.throw(_("تفاصيل التكلفة للمسؤول فقط"), frappe.PermissionError)
	_cost_manager()


def _cost_manager():
	_manager_only()
	api._require("GL Entry")


def _cost_view(name):
	from atelier.studio_production import order_costs, print_plans

	estimate = frappe.db.get_value("Cost Estimate", {"sales_order": name})
	so = frappe.get_doc("Sales Order", name)
	has_print_plan = bool(print_plans(so.items))
	from atelier.calculator import margins
	kind = api._price_kind(so.customer)
	from atelier.settlements import net_reduction
	base = {"target": margins().get(kind, 40), "production_costs": order_costs(so), "selling_price": None if any(i.atelier_price_pending for i in so.items) else flt(so.net_total)-net_reduction(so.name),
		"default_qty": sum(flt(i.qty) for i in so.items) or 1}
	from atelier.labour import view
	base["work"] = view(so,base["production_costs"])
	from atelier.materials import booked_expenses, order_profits
	# the profit every page shows; the figures below it are the estimate the price was built on
	base["real"] = next(iter(order_profits(names=[name])), None)
	base["expenses"] = booked_expenses([so.project]).get(so.project, []) if so.project else []
	if not estimate:
		return {**base, "name": None, "qty": base["default_qty"], "waste_percent": 0, "lines": []}
	doc = frappe.get_doc("Cost Estimate", estimate)
	return {**base, "name": doc.name, "revision": str(doc.modified), "qty": doc.qty, "waste_percent": flt(doc.waste_percent), "total_cost": doc.total_cost,
		"unit_cost": doc.unit_cost, "estimated_margin": doc.estimated_margin, "margin_percent": doc.margin_percent,
		"missing_count": doc.missing_count,
		"lines": [{"cost_type": l.cost_type, "description": l.description, "qty": l.qty, "rate": l.rate if l.rate or l.zero_confirmed else None,
			"amount": l.amount, "superseded": has_print_plan and l.cost_type == "Sous-traitance", "source": "montage" if l.rate_source == "Montage" else None} for l in doc.lines]}


@frappe.whitelist()
def card_cost(name):
	require_cost_admin()
	return _cost_view(name)


@frappe.whitelist(methods=["POST"])
def save_card_cost(name, data):
	from atelier.settlements import net_reduction

	require_cost_admin()
	d = frappe.parse_json(data) or {}
	so = frappe.get_doc("Sales Order", name)
	if so.docstatus == 2:
		frappe.throw(_("هذا الطلب ملغى"))
	estimate = frappe.db.get_value("Cost Estimate", {"sales_order": name})
	doc = frappe.get_doc("Cost Estimate", estimate) if estimate else frappe.new_doc("Cost Estimate")
	if "revision" in d and (d.get("revision") or "") != (str(doc.modified) if estimate else ""):
		frappe.throw(_("تغيرت التكلفة في نافذة أخرى. أعد فتح الطلب لمراجعتها."))
	old_lines = list(doc.get("lines") or [])  # a type removed from the list stays valid on old lines
	known_types = {c["value"] for c in custom_list("cost_types")} | {l.cost_type for l in old_lines}
	lines = []
	for row in d.get("lines") or []:
		text = (row.get("description") or "").strip()[:140]
		if not text:
			continue
		cost_type = row.get("cost_type")
		montage = row.get("source") == "montage"
		if cost_type not in known_types and not (montage and cost_type == "Matière"):
			frappe.throw(_("نوع التكلفة غير صالح"))
		known = row.get("rate") not in (None, "")
		lines.append({"cost_type": cost_type, "description": text, "qty": flt(row.get("qty")) or 1,
			"rate": flt(row["rate"]) if known else None, "zero_confirmed": 1 if known and not flt(row["rate"]) else 0,
			"rate_source": "Montage" if montage else "Saisie manuelle" if known else None})
	pending = any(i.atelier_price_pending for i in so.items)
	doc.update({"customer": so.customer, "company": so.company, "project": so.project, "sales_order": so.name,
		"title": so.get("atelier_subject") or so.name, "qty": flt(d.get("qty")) or 1,
		"waste_percent": max(0, min(100, flt(d.get("waste_percent")))),
		"selling_price": None if pending else flt(so.net_total)-net_reduction(so.name)})
	doc.set("lines", lines)
	doc.flags.ignore_permissions = True
	doc.save()
	return _cost_view(name)


def _save_modes(modes):
	frappe.db.set_default("atelier_modes", json.dumps([{"value": v, "label": l} for v, l in modes], ensure_ascii=False))


@frappe.whitelist(methods=["POST"])
def add_fund(label, fund_type):
	"""A new cash box or bank account, placed beside the company's default one in the chart."""
	_manager_only()
	label = (label or "").strip()[:80]
	if not label or fund_type not in ("Cash", "Bank"):
		frappe.throw(_("اكتب اسم الصندوق واختر نوعه"))
	company = api._company()
	existing = frappe.db.get_value("Account", {"company": company, "account_name": label}, ["name", "disabled", "account_type"], as_dict=True)
	if existing and not (existing.disabled and existing.account_type == fund_type):
		frappe.throw(_("يوجد حساب بهذا الاسم"))
	if existing:  # a removed fund comes back
		frappe.db.set_value("Account", existing.name, "disabled", 0)
		frappe.db.set_default("atelier_funds", json.dumps(api._stored_list("atelier_funds") + [existing.name], ensure_ascii=False))
		return existing.name
	default = frappe.db.get_value("Company", company, "default_cash_account" if fund_type == "Cash" else "default_bank_account")
	# a renamed fund keeps its first id, so its old name may be free while the id is not
	abbr, free, n = frappe.get_cached_value("Company", company, "abbr"), label, 1
	while frappe.db.exists("Account", f"{free} - {abbr}"):
		n += 1
		free = f"{label} {n}"
	account = frappe.get_doc({"doctype": "Account", "company": company, "account_name": free, "account_type": fund_type,
		"parent_account": frappe.db.get_value("Account", default, "parent_account"), "is_group": 0}).insert(ignore_permissions=True)
	if free != label:
		frappe.db.set_value("Account", account.name, "account_name", label)
	frappe.db.set_default("atelier_funds", json.dumps(api._stored_list("atelier_funds") + [account.name], ensure_ascii=False))
	return account.name


@frappe.whitelist(methods=["POST"])
def remove_fund(account):
	"""Any fund with no movement and no payment method. Accounts are disabled: the chart keeps them."""
	_manager_only()
	company = api._company()
	if frappe.db.get_value("Account", account, "account_type") not in ("Cash", "Bank"):
		frappe.throw(_("حساب غير صالح"))
	if frappe.db.exists("GL Entry", {"account": account}):
		frappe.throw(_("لهذا الصندوق حركات مالية، فلا يمكن حذفه"))
	if frappe.db.exists("Mode of Payment Account", {"default_account": account, "parent": ["in", [m[0] for m in api.all_modes()]]}):
		frappe.throw(_("هذا الصندوق مرتبط بطريقة دفع. غيّر ربطها أولًا"))
	if account in frappe.get_cached_value("Company", company, ["default_cash_account", "default_bank_account"]):
		frappe.throw(_("هذا هو الصندوق الافتراضي للشركة، فلا يمكن حذفه"))
	frappe.db.set_value("Account", account, "disabled", 1)
	frappe.db.set_default("atelier_funds", json.dumps([a for a in api._stored_list("atelier_funds") if a != account], ensure_ascii=False))
	return True


@frappe.whitelist(methods=["POST"])
def add_mode(label, account):
	_manager_only()
	label, company = (label or "").strip()[:60], api._company()
	kind = frappe.db.get_value("Account", account, "account_type")
	if not label or kind not in ("Cash", "Bank"):
		frappe.throw(_("اكتب اسم الطريقة واختر صندوقها"))
	if any(label in m for m in api.all_modes()):
		frappe.throw(_("توجد طريقة بهذا الاسم"))
	if frappe.db.exists("Mode of Payment", label):
		doc = frappe.get_doc("Mode of Payment", label)  # a method removed earlier comes back
	else:
		doc = frappe.get_doc({"doctype": "Mode of Payment", "mode_of_payment": label, "type": kind, "enabled": 1})
	row = next((r for r in doc.accounts if r.company == company), None)
	if row:
		row.default_account = account
	else:
		doc.append("accounts", {"company": company, "default_account": account})
	doc.save(ignore_permissions=True)
	_save_modes(api.all_modes() + [(label, label)])
	return label


@frappe.whitelist(methods=["POST"])
def remove_mode(value):
	"""Leaves the list; the record stays, so past payments keep their method."""
	_manager_only()
	modes = api.all_modes()
	if value not in [m[0] for m in modes]:
		frappe.throw(_("طريقة غير صالحة"))
	if len(modes) == 1:
		frappe.throw(_("أبقِ طريقة دفع واحدة على الأقل"))
	_save_modes([m for m in modes if m[0] != value])
	return True


OPENING_ACCOUNT_NUMBER = "11"  # Report à Nouveau: starting money is neither income nor a sale


def _opening_counter(company):
	account = frappe.db.get_value("Account", {"company": company, "account_number": OPENING_ACCOUNT_NUMBER, "is_group": 0, "root_type": "Equity"})
	if not account:
		frappe.throw(_("لم يوجد حساب الترحيل من جديد (11) في دليل الحسابات"))
	return account


def _opening_entry(account):
	rows = frappe.db.sql("""select je.name, je.posting_date, jea.debit_in_account_currency amount
		from `tabJournal Entry` je join `tabJournal Entry Account` jea on jea.parent=je.name
		where je.docstatus=1 and je.is_opening='Yes' and jea.account=%s limit 1""", account, as_dict=True)
	return rows[0] if rows else None


@frappe.whitelist()
def opening_balances():
	_manager_only()
	company = api._company()
	rows = []
	for account in sorted(api.mode_funds(company)):
		entry = _opening_entry(account)
		rows.append({"account": account, "label": frappe.db.get_value("Account", account, "account_name"),
			"entry": entry.name if entry else None, "amount": flt(entry.amount) if entry else 0,
			"date": str(entry.posting_date) if entry else None})
	return {"rows": rows, "counter": frappe.db.get_value("Account", _opening_counter(company), "account_name")}


@frappe.whitelist(methods=["POST"])
def save_opening(account, amount, posting_date):
	"""One opening entry per fund: posted against 11, so it never counts as income."""
	_manager_only()
	company, amount = api._company(), flt(amount)
	if amount <= 0:
		frappe.throw(_("اكتب مبلغًا أكبر من صفر"))
	if account not in api.mode_funds(company):
		frappe.throw(_("حساب غير صالح"))
	if _opening_entry(account):
		frappe.throw(_("لهذا الصندوق رصيد افتتاحي. ألغه أولًا لتصحيحه"))
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Opening Entry", "is_opening": "Yes", "company": company,
		"posting_date": posting_date, "user_remark": _("رصيد افتتاحي"),
		"accounts": [{"account": account, "debit_in_account_currency": amount},
			{"account": _opening_counter(company), "credit_in_account_currency": amount}]})
	je.insert(ignore_permissions=True)
	je.submit()
	return je.name


@frappe.whitelist(methods=["POST"])
def cancel_opening(entry):
	_manager_only()
	je = frappe.get_doc("Journal Entry", entry)
	if je.is_opening != "Yes" or je.docstatus != 1:
		frappe.throw(_("هذا ليس قيدًا افتتاحيًا"))
	je.flags.ignore_permissions = True
	je.cancel()
	return True


DEFAULT_UNITS = [
	{"name": "قطعة", "calc": "count", "whole": 1}, {"name": "صفحة", "calc": "count", "whole": 1}, {"name": "وجه", "calc": "count", "whole": 1},
	{"name": "ورقة", "calc": "count", "whole": 1}, {"name": "علبة", "calc": "count", "whole": 1}, {"name": "خدمة", "calc": "count", "whole": 1},
	{"name": "م²", "calc": "area", "scale": "m", "whole": 0}, {"name": "سم²", "calc": "area", "scale": "cm", "whole": 0},
	{"name": "متر طولي", "calc": "length", "scale": "m", "whole": 0}, {"name": "سم طولي", "calc": "length", "scale": "cm", "whole": 0},
	{"name": "ساعة", "calc": "count", "whole": 0, "kind": "design", "hour": 1},
	{"name": "تصميم كامل", "calc": "count", "whole": 1, "kind": "design"},
]
UNIT_KINDS = ("design", "print", "other")
CALC_GROUP = {"count": "بالعدد", "length": "بالطول", "area": "بالمساحة"}


def _unit_calc(u):
	"""Older stored units have no calc: guess it from the name."""
	n = u.get("name") or ""
	if u.get("calc") in CALC_GROUP:
		calc = u["calc"]
	elif "²" in n or "مربع" in n:
		calc = "area"
	elif "طولي" in n:
		calc = "length"
	else:
		calc = "count"
	scale = u.get("scale") if u.get("scale") in ("m", "cm") else ("cm" if "سم" in n else "m")
	# an hour unit is counted like any other; the order window asks for hours and minutes instead of a quantity
	hour = calc == "count" and (cint(u["hour"]) if u.get("hour") is not None else "ساعة" in n)
	# what the line is about: the unit says it, so the window needs no second list
	kind = u.get("kind") if u.get("kind") in UNIT_KINDS else (
		"design" if hour or "تصميم" in n else "other" if n in ("خدمة", "توصيل", "تركيب") else "print")
	return {**u, "calc": calc, "scale": scale if calc != "count" else None, "group": CALC_GROUP[calc], "kind": kind, "hour": 1 if hour else 0}


def add_design_units():
	"""Once per site: a list saved before units had a kind gets the design units it lacks. Nothing is renamed or
	removed, and a unit the workshop deletes afterwards does not come back."""
	if frappe.db.get_default("atelier_unit_kinds"):
		return
	rows = units()
	for unit in DEFAULT_UNITS:
		if unit.get("kind") != "design" or any(u["kind"] == "design" and u["hour"] == cint(unit.get("hour")) for u in rows):
			continue
		if not any(u["name"] == unit["name"] for u in rows):
			rows.append(_unit_calc(unit))
	frappe.db.set_default("atelier_units", json.dumps(rows, ensure_ascii=False))
	frappe.db.set_default("atelier_unit_kinds", "1")


from atelier.gear import KINDS as gear_defaults  # noqa: E402
from atelier.purchase_kind import WORDS as word_defaults  # noqa: E402

DEFAULT_LISTS = {
	"tags": [{"name": "عاجل", "tone": "urgent"}, {"name": "مهم", "tone": "important"}, {"name": "في انتظار موافقة العميل", "tone": "wait"}],
	"roles": [{"name": n} for n in ("مصمم", "طابع", "تشطيب", "تركيب", "استقبال")],
	"cost_types": [{"value": "Matière", "label": "مواد", "material": 1}, {"value": "Machine", "label": "آلة", "material": 0},
		{"value": "Main d'œuvre", "label": "يد عاملة", "material": 0}, {"value": "Sous-traitance", "label": "عند مورد", "material": 0},
		{"value": "Finition", "label": "تشطيب", "material": 0}, {"value": "Autre", "label": "أخرى", "material": 0}],
	"due": [{"label": "اليوم", "days": 0}, {"label": "غدًا", "days": 1}, {"label": "بعد 3 أيام", "days": 3}, {"label": "بعد أسبوع", "days": 7}],
	"categories": [{"name": n} for n in ("طباعة رقمية", "أوفست", "لافتات", "ملصقات", "تصميم", "تركيب", "منتجات")],
	# stock page sections; each has the counting way a new material in it starts with
	"stock_sections": [{"name": "الورق", "way": "count", "color": "#2E90FA"}, {"name": "الطباعة الكبيرة", "way": "roll", "color": "#F79009"},
		{"name": "الأحبار", "way": "bottle", "color": "#9E77ED"}, {"name": "أخرى", "way": "count", "color": "#98A2B3"}],
	"paper_kinds": [{"name": n} for n in ("كوشيه", "أوتوكولون", "أوفست", "بريستول", "كرتون", "كالك")],
	"paper_sizes": [{"name": n} for n in ("A4", "A3", "A3+", "SRA3", "32×45", "50×70", "70×100")],
	"count_units": [{"name": n} for n in ("ورقة", "قطعة", "علبة", "متر طولي", "لتر")],
	"pack_names": [{"name": n} for n in ("رزمة", "علبة", "كرتونة", "حزمة")],
	# how a job is printed: the layout it needs, the usual machine and the unit it is usually sold by
	"print_methods": [{"name": "رقمي على ورق", "engine": "sheet", "press": "", "unit": "قطعة"},
		{"name": "أوفست", "engine": "sheet", "press": "", "unit": "قطعة"},
		{"name": "رولو · Grand Format", "engine": "roll", "press": "roll", "unit": "م²"},
		{"name": "ملصقات رولو بالقطعة", "engine": "roll", "press": "roll", "unit": "قطعة"},
		{"name": "كتيّب", "engine": "book", "press": "", "unit": "قطعة"},
		{"name": "أكواب وقمصان", "engine": "none", "press": "", "unit": "قطعة"}],
	# usual jobs a montage starts from, in millimetres
	"montage_jobs": [{"name": "بطاقة زيارة", "engine": "sheet", "way": "رقمي على ورق", "width": 90, "height": 50, "qty": 500, "faces": 1},
		{"name": "مطوية A5", "engine": "sheet", "way": "أوفست", "width": 148, "height": 210, "qty": 2000, "faces": 2},
		{"name": "ملصق A3", "engine": "sheet", "way": "رقمي على ورق", "width": 297, "height": 420, "qty": 50, "faces": 1},
		{"name": "ملصق رولو 5 سم", "engine": "roll", "way": "ملصقات رولو بالقطعة", "width": 50, "height": 50, "qty": 1000, "faces": 1},
		{"name": "لافتة 3×1 م", "engine": "roll", "way": "رولو · Grand Format", "width": 3000, "height": 1000, "qty": 1, "faces": 1},
		{"name": "كتيّب A5", "engine": "book", "way": "كتيّب", "width": 148, "height": 210, "qty": 100, "faces": 2, "pages": 16}],
}
DEFAULT_LISTS["gear_kinds"] = [dict(k) for k in gear_defaults]
DEFAULT_LISTS["purchase_words"] = [dict(w) for w in word_defaults]
DEFAULT_LISTS["additions"] = []  # what is added to a line; its first rows are in additions.py
PRINT_ENGINES = {"sheet": ("digital", "offset"), "book": ("digital", "offset"), "roll": ("roll",), "none": ()}
# lists edited from a picker, and the material setting that carries their value (a rename follows the materials)
PICKER_LISTS = {"stock_sections": "section", "paper_kinds": "kind", "paper_sizes": "size", "categories": None, "cost_types": None, "units": None,
	"count_units": None, "pack_names": "pack", "roles": None, "print_methods": None, "montage_jobs": None}


def custom_list(key):
	try:
		rows = json.loads(frappe.db.get_default("atelier_list_" + key) or "null")
	except ValueError:
		rows = None
	if key == "additions":  # a workshop may want none: only a list that was never saved starts filled
		from atelier import additions

		return additions.listed(additions.defaults() if rows is None else rows)
	if key == "purchase_words" and rows is not None:  # empty on purpose: nothing is guessed
		return rows
	return rows or DEFAULT_LISTS[key]


@frappe.whitelist()
def print_presses():
	"""The machines a print method can point to: names only, no costs."""
	from atelier.studio_production import presses

	company = api._company()
	return [{"id": p["id"], "name": p["name"], "kind": p["kind"]} for p in presses(company) if not p.get("archived")] if company else []


def lists():
	out = {key: custom_list(key) for key in DEFAULT_LISTS}
	if is_worker():  # who sees no price receives none
		out["additions"] = [{k: v for k, v in r.items() if k not in ("price", "min")} for r in out["additions"]]
	return out


@frappe.whitelist(methods=["POST"])
def save_list_item(key, old, row):
	"""Add or edit one entry of a list from a picker; a rename carries the materials that used it."""
	_manager_only()
	if key not in PICKER_LISTS:
		frappe.throw(_("قائمة غير معروفة"))
	row = frappe.parse_json(row) or {}
	t = "label" if key == "cost_types" else "name"
	name = (row.get(t) or "").strip()[:60]
	if not name:
		frappe.throw(_("اكتب الاسم"))
	rows = [dict(x) for x in (units() if key == "units" else custom_list(key))]
	if name != old and any(x[t] == name for x in rows):
		frappe.throw(_("يوجد عنصر بهذا الاسم"))
	if key == "units" and old and old != name and _unit_used(old):
		frappe.throw(_("هذه الوحدة مستعملة في طلبات سابقة، لا يمكن تغيير اسمها. أضف وحدة جديدة بدلها."))
	row[t] = name
	i = next((k for k, x in enumerate(rows) if x[t] == old), None) if old else None
	if i is None:
		if key == "cost_types":
			row.setdefault("value", name)
		rows.append(row)
	else:
		rows[i] = {**rows[i], **row}
	out = save_units(json.dumps(rows, ensure_ascii=False)) if key == "units" else save_list(key, json.dumps(rows, ensure_ascii=False))
	if old and old != name:
		_rename_value(key, old, name)
	return out


@frappe.whitelist(methods=["POST"])
def delete_list_item(key, name, move_to=""):
	_manager_only()
	if key not in PICKER_LISTS:
		frappe.throw(_("قائمة غير معروفة"))
	if key == "units":
		return save_units(json.dumps([x for x in units() if x["name"] != name], ensure_ascii=False))
	t = "label" if key == "cost_types" else "name"
	out = save_list(key, json.dumps([x for x in custom_list(key) if x[t] != name], ensure_ascii=False))
	if PICKER_LISTS[key]:
		_move_cfg(PICKER_LISTS[key], name, move_to if any(x["name"] == move_to for x in out) else "")
	elif key == "categories":
		_rename_value(key, name, move_to if any(x["name"] == move_to for x in out) else "")
	return out


def _unit_used(name):
	return bool(frappe.db.sql("select 1 from `tabSales Order Item` where uom=%s limit 1", name)) or \
		(frappe.db.has_column("Sales Order Item", "atelier_unit") and bool(frappe.db.sql("select 1 from `tabSales Order Item` where atelier_unit=%s limit 1", name)))


def _rename_value(key, old, new):
	"""A renamed entry follows the records that stored it (cost types keep their stored value, so nothing moves)."""
	if PICKER_LISTS.get(key):
		_move_cfg(PICKER_LISTS[key], old, new)
	elif key == "categories":
		for dt in ("Item", "Sales Order Item", "Quotation Item"):
			if frappe.db.has_column(dt, "atelier_category"):
				frappe.db.sql(f"update `tab{dt}` set atelier_category=%s where atelier_category=%s", (new or None, old))
	elif key == "print_methods":
		for dt in ("Sales Order Item", "Quotation Item", "Delivery Note Item", "Sales Invoice Item"):
			if frappe.db.has_column(dt, "atelier_way"):
				frappe.db.sql(f"update `tab{dt}` set atelier_way=%s where atelier_way=%s", (new, old))
		from atelier.montage_saved import way_renamed
		way_renamed(old, new)
		jobs = custom_list("montage_jobs")
		if any(x.get("way") == old for x in jobs):
			save_list("montage_jobs", json.dumps([{**x, "way": new if x.get("way") == old else x.get("way")} for x in jobs], ensure_ascii=False))
	elif key == "units":
		rows = custom_list("print_methods")
		if any(x.get("unit") == old for x in rows):
			save_list("print_methods", json.dumps([{**x, "unit": new if x.get("unit") == old else x.get("unit")} for x in rows], ensure_ascii=False))


@frappe.whitelist(methods=["POST"])
def save_stock_section(old, name, way="count", color=""):
	return save_list_item("stock_sections", old, json.dumps({"name": name, "way": way, "color": color}))


@frappe.whitelist(methods=["POST"])
def delete_stock_section(name, move_to=""):
	return delete_list_item("stock_sections", name, move_to)


def _move_cfg(field, old, new):
	from atelier.materials import _has, material_cfg

	if not _has("atelier_packs"):
		return
	for it in frappe.get_all("Item", filters={"atelier_packs": ["like", f"%{field}%"]}, fields=["name", "atelier_packs"]):
		c = material_cfg(it.atelier_packs)
		if c.get(field) == old:
			raw = json.loads(it.atelier_packs or "{}")
			raw[field] = new
			frappe.db.set_value("Item", it.name, "atelier_packs", json.dumps(raw, ensure_ascii=False), update_modified=False)


def material_cost_types():
	return {"Matière"} | {c["value"] for c in custom_list("cost_types") if c.get("material")}


def _mm(value, high=100000):
	return round(min(high, max(0, flt(value))), 3)


@frappe.whitelist(methods=["POST"])
def save_list(key, rows):
	"""Add, rename, reorder or remove the entries of one list. Past records keep what they stored."""
	_manager_only()
	if key == "units":
		return save_units(rows)
	if key not in DEFAULT_LISTS:
		frappe.throw(_("قائمة غير معروفة"))
	title = "label" if key in ("cost_types", "due") else "name"
	seen, out = set(), []
	for row in frappe.parse_json(rows) or []:
		text = (row.get(title) or "").strip()[:60]
		if not text or text in seen:
			continue
		seen.add(text)
		clean = {title: text}
		if key == "tags":
			clean["tone"] = row.get("tone") or ""
		elif key == "cost_types":
			clean.update({"value": row.get("value") or text, "material": cint(row.get("material"))})
		elif key == "due":
			clean["days"] = max(0, cint(row.get("days")))
		elif key in ("paper_kinds", "paper_sizes", "count_units", "pack_names", "roles"):
			pass
		elif key == "additions":
			from atelier.additions import definition, listed

			clean.update(definition(row), first=cint(row.get("first")), show=1 if cint(row.get("show")) else 0,
				**{k: None if row.get(k) in (None, "") else _mm(row[k], 10_000_000) for k in ("price", "min")})
			clean = {k: v for k, v in listed([clean])[0].items() if k != "cut"}
		elif key == "stock_sections":
			clean["way"] = row.get("way") if row.get("way") in ("roll", "bottle", "count") else "count"
			c = str(row.get("color") or "")
			clean["color"] = c if re.fullmatch(r"#[0-9A-Fa-f]{6}", c) else ""
		elif key == "gear_kinds":
			from atelier import gear

			clean.update(gear.clean(dict(row, name=text), api._company()))
		elif key == "purchase_words":
			from atelier import purchase_kind

			clean.update(purchase_kind.clean(row, api._company()))
		elif key == "print_methods":
			engine = row.get("engine") if row.get("engine") in PRINT_ENGINES else "sheet"
			machine = next((p for p in print_presses() if p["id"] == row.get("press")), None)
			clean.update(engine=engine, press=machine["id"] if machine and machine["kind"] in PRINT_ENGINES[engine] else "",
				unit=(row.get("unit") or "").strip()[:40])
			# what a job printed this way starts with, in millimetres; empty = the studio's own value
			clean.update({k: _mm(row[k], 100) for k in ("bleed", "gap") if row.get(k) not in (None, "")})
		elif key == "montage_jobs":
			engine = row.get("engine") if row.get("engine") in ("sheet", "roll", "book") else "sheet"
			clean.update(engine=engine, way=(row.get("way") or "").strip()[:60], width=_mm(row.get("width")), height=_mm(row.get("height")),
				qty=max(1, min(1_000_000, cint(row.get("qty")))), faces=2 if engine == "book" or (engine == "sheet" and cint(row.get("faces")) == 2) else 1)
			if engine == "book":
				clean["pages"] = max(4, min(512, cint(row.get("pages")) or 16))
			if (row.get("material") or "").strip():
				clean["material"] = row["material"].strip()[:140]
		out.append(clean)
	if not out and key not in ("additions", "purchase_words"):
		frappe.throw(_("أبقِ عنصرًا واحدًا على الأقل"))
	frappe.db.set_default("atelier_list_" + key, json.dumps(out, ensure_ascii=False))
	return custom_list(key) if key == "additions" else out


def units():
	try:
		rows = json.loads(frappe.db.get_default("atelier_units") or "null") or DEFAULT_UNITS
	except ValueError:
		rows = DEFAULT_UNITS
	return [_unit_calc(u) for u in rows]


@frappe.whitelist(methods=["POST"])
def save_units(rows):
	_manager_only()
	# a unit already on orders keeps its name: renaming or removing it here would orphan those lines
	new_names = {(r.get("name") or "").strip() for r in frappe.parse_json(rows) or []}
	for u in units():
		if u["name"] not in new_names and _unit_used(u["name"]):
			frappe.throw(_("الوحدة «{0}» مستعملة في طلبات، فلا يمكن حذفها أو تغيير اسمها. أضف وحدة جديدة بدلها.").format(u["name"]))
	seen, out = set(), []
	before = {u["name"]: u for u in units()}
	for row in frappe.parse_json(rows) or []:
		name = (row.get("name") or "").strip()[:40]
		if name and name not in seen:
			seen.add(name)
			out.append(_unit_calc({"name": name, "calc": row.get("calc"), "scale": row.get("scale"), "whole": 1 if row.get("whole") else 0,
				**{k: before[name][k] for k in ("kind", "hour") if name in before}, **{k: row[k] for k in ("kind", "hour") if row.get(k) is not None}}))
	if not out:
		frappe.throw(_("أبقِ وحدة واحدة على الأقل"))
	frappe.db.set_default("atelier_units", json.dumps(out, ensure_ascii=False))
	return out


SUPPLIER_FIELDS = [
	{"fieldname": "atelier_supplies", "label": "ما نشتريه منه", "fieldtype": "Data", "insert_after": "supplier_name"},
	{"fieldname": "atelier_phone", "label": "الهاتف", "fieldtype": "Data", "insert_after": "atelier_supplies"},
	{"fieldname": "atelier_email", "label": "البريد", "fieldtype": "Data", "insert_after": "atelier_phone"},
	{"fieldname": "atelier_address", "label": "العنوان", "fieldtype": "Small Text", "insert_after": "atelier_email"},
	{"fieldname": "atelier_rc", "label": "السجل التجاري RC", "fieldtype": "Data", "insert_after": "tax_id"},
	{"fieldname": "atelier_note", "label": "ملاحظة", "fieldtype": "Small Text", "insert_after": "atelier_address"},
]


def supplier_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Supplier": [{**f, "module": "Atelier"} for f in SUPPLIER_FIELDS],
		"Purchase Invoice Item": [{"fieldname": "atelier_sales_line", "label": "بند الطباعة", "fieldtype": "Data",
			"insert_after": "project", "read_only": 1, "no_copy": 0, "module": "Atelier"},
			{"fieldname": "atelier_cost_scope", "label": "تصنيف تكلفة المورد", "fieldtype": "Data",
				"insert_after": "atelier_sales_line", "read_only": 1, "no_copy": 0, "module": "Atelier"}]})
	frappe.db.commit()


def _need_buying():
	"""Suppliers and what we owe them: the manager's pages, whatever ERPNext lets a buyer read."""
	if app_role() != "manager" or not api._can("Purchase Invoice"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


@frappe.whitelist()
def suppliers2():
	_need_buying()
	company = api._company()
	month = get_first_day(nowdate())
	rows = frappe.get_all("Supplier", fields=["name", "image", "supplier_name", "disabled", "atelier_supplies", "atelier_phone", "creation"], order_by="supplier_name asc", limit=1000)
	from atelier.payments import net_payables, supplier_credits

	today, week_end = frappe.utils.getdate(nowdate()), frappe.utils.getdate(add_days(nowdate(), 7))
	owe, sum_open, credits = {}, {}, supplier_credits()
	for p in net_payables():
		sum_open[p.supplier] = sum_open.get(p.supplier, 0) + flt(p.outstanding)
		o = owe.setdefault(p.supplier, frappe._dict(amount=0, n=0, late=0, late_amount=0, week_amount=0))
		o.n += 1
		if p.amount <= 0.005:
			continue
		o.amount += p.amount
		due = frappe.utils.getdate(p.due_date) if p.due_date else None
		if due and due < today:
			o.late, o.late_amount = max(o.late, (today - due).days), o.late_amount + p.amount
		elif due and due <= week_end:
			o.week_amount += p.amount
	last = dict(frappe.db.sql("""select supplier, max(posting_date) from `tabPurchase Invoice` where docstatus=1 and company=%s group by supplier""", company))
	last_po = dict(frappe.db.sql("""select supplier, max(transaction_date) from `tabPurchase Order` where docstatus=1 and company=%s group by supplier""", company))
	bought = dict(frappe.db.sql("""select supplier, sum(base_net_total) from `tabPurchase Invoice` where docstatus=1 and company=%s and posting_date >= %s group by supplier""", (company, month)))
	for r in rows:
		o = owe.get(r.name) or {}
		r.owe, r.open_invoices, r.late, r.late_amount = flt(o.get("amount")), cint(o.get("n")), cint(o.get("late")), flt(o.get("late_amount"))
		r.week = flt(o.get("week_amount"))
		r.credit = max(0, round(credits.get(r.name, 0) - sum_open.get(r.name, 0), 2))  # what is left after his open invoices
		dates = [str(d) for d in (last.get(r.name), last_po.get(r.name)) if d]
		r.last = max(dates) if dates else None
		r.month = flt(bought.get(r.name))
	pmonth = get_first_day(add_days(month, -1))
	prev = flt(frappe.db.sql("""select sum(base_net_total) from `tabPurchase Invoice` where docstatus=1 and company=%s and posting_date between %s and %s""",
		(company, pmonth, add_days(month, -1)))[0][0])
	return {"rows": rows, "prev_month": prev}


@frappe.whitelist()
def supplier2(name):
	_need_buying()
	s = frappe.get_doc("Supplier", name)
	s.check_permission("read")
	invoices = frappe.db.sql("""select pi.name, pi.posting_date, pi.due_date, pi.grand_total, pi.outstanding_amount, pi.bill_no,
		(select so.name from `tabPurchase Invoice Item` x join `tabSales Order` so on so.project=x.project where x.parent=pi.name and ifnull(x.project, '')!='' limit 1) order_name,
		(select coalesce(nullif(pii.description, ''), pii.item_name) from `tabPurchase Invoice Item` pii where pii.parent=pi.name order by pii.idx limit 1) what
		from `tabPurchase Invoice` pi where pi.supplier=%s and pi.docstatus=1 order by pi.posting_date desc limit 100""", name, as_dict=True)
	orders = frappe.db.sql("""select po.name, po.transaction_date, po.schedule_date, po.grand_total, po.per_billed, po.per_received, po.status,
		(select so.name from `tabPurchase Order Item` x join `tabSales Order` so on so.project=x.project where x.parent=po.name and ifnull(x.project, '')!='' limit 1) order_name,
		(select coalesce(nullif(poi.description, ''), poi.item_name) from `tabPurchase Order Item` poi where poi.parent=po.name order by poi.idx limit 1) what
		from `tabPurchase Order` po where po.supplier=%s and po.docstatus=1 order by po.transaction_date desc limit 100""", name, as_dict=True)
	items = frappe.db.sql("""select pii.item_name, coalesce(pii.description, pii.item_name) what, sum(pii.qty) qty, sum(pii.base_net_amount) amount, max(pi.posting_date) last
		from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent where pi.supplier=%s and pi.docstatus=1
		group by what order by amount desc limit 30""", name, as_dict=True)
	ext = production._external_item()
	if orders:
		lines = frappe.db.sql("""select name, parent, item_code, item_name, uom, qty, received_qty, rate from `tabPurchase Order Item`
			where parent in %s and item_code != %s order by idx""", [[o.name for o in orders], ext], as_dict=True)
		for o in orders:
			o.lines = [{"po_detail": l.name, "item_code": l.item_code, "item_name": l.item_name, "uom": l.uom, "ordered": flt(l.qty),
				"left": max(0, flt(l.qty) - flt(l.received_qty)), "rate": flt(l.rate)} for l in lines if l.parent == o.name]
			o.stock = bool(o.lines)
	last_account = frappe.db.sql("""select i.expense_account from `tabPurchase Invoice Item` i join `tabPurchase Invoice` d on d.name=i.parent
		where d.supplier=%s and d.docstatus=1 and i.item_code=%s and ifnull(i.expense_account, '')!='' order by d.posting_date desc, d.creation desc limit 1""", (name, ext))
	for i in invoices:
		i.late = max(0, (frappe.utils.getdate(nowdate()) - frappe.utils.getdate(i.due_date)).days) if i.due_date and flt(i.outstanding_amount) > 0.005 else 0
	titles = dict(frappe.db.sql("select name, atelier_subject from `tabSales Order` where name in %s",
		[[x.order_name for x in invoices + orders if x.order_name] or [""]]))
	for x in invoices + orders:
		x.order_title = titles.get(x.order_name) if x.order_name else None
	payments = frappe.db.sql("""select name, posting_date, paid_amount, mode_of_payment, reference_no from `tabPayment Entry`
		where docstatus=1 and party_type='Supplier' and party=%s order by posting_date desc limit 100""", name, as_dict=True)
	by_payment = {p.name: p for p in payments}
	for payment in payments:
		payment.invoices = []
	if by_payment:
		for row in frappe.db.sql("""select distinct r.parent, pi.name, pi.bill_no from `tabPayment Entry Reference` r
			join `tabPurchase Invoice` pi on pi.name=r.reference_name
			where r.parent in %s and r.reference_doctype='Purchase Invoice' order by pi.name""", [list(by_payment)], as_dict=True):
			by_payment[row.parent].invoices.append({"name": row.name, "bill_no": row.bill_no})

	year = str(frappe.utils.getdate(nowdate()).year) + "-01-01"
	company = api._company()
	# the lists above stop at 100 rows; the sums must not. Money a supplier gave back is not a payment to them.
	owe, bought = frappe.db.sql("""select sum(case when outstanding_amount > 0.005 then outstanding_amount else 0 end),
		sum(case when posting_date >= %s then grand_total else 0 end)
		from `tabPurchase Invoice` where docstatus=1 and supplier=%s and company=%s""", (year, name, company))[0]
	from atelier.payments import _position, net_payables

	position = _position("Supplier", name)
	net = {p.name: p.amount for p in net_payables(name)}
	for i in invoices:
		i.net = net.get(i.name, 0)
	paid = frappe.db.sql("""select sum(if(payment_type='Pay', paid_amount, -paid_amount)) from `tabPayment Entry`
		where docstatus=1 and party_type='Supplier' and party=%s and company=%s and posting_date >= %s""", (name, company, year))[0][0]
	history = frappe.db.sql("""select i.item_code,i.item_name,i.uom,i.base_net_rate as rate,p.posting_date
		from `tabPurchase Invoice Item` i join `tabPurchase Invoice` p on p.name=i.parent
		where p.supplier=%s and p.company=%s and p.docstatus=1 and p.is_return=0 and i.qty>0
		order by p.posting_date desc,p.creation desc,i.idx limit 250""", (name,api._company()),as_dict=True)
	prices = {}
	for h in history:
		key = (h.item_code or h.item_name,h.uom)
		row = prices.setdefault(key,dict(h))
		if h.posting_date != row["posting_date"] and "previous" not in row:
			row["previous"] = h.rate
	files = frappe.get_all("File", filters={"attached_to_doctype":"Supplier","attached_to_name":name},
		fields=["file_name","file_url","attached_to_field","creation"],order_by="creation desc",limit=100)
	return {"documents":[f for f in files if f.attached_to_field!="image" and f.file_url!=s.image and (f.file_url or "").startswith(("/files/","/private/files/"))],
		"can_statement":api._can("GL Entry"), "image": s.image, "recent_prices": list(prices.values())[:10], "name": s.name, "supplier_name": s.supplier_name, "supplies": s.get("atelier_supplies") or "", "phone": s.get("atelier_phone") or "",
		"email": s.get("atelier_email") or "", "address": s.get("atelier_address") or "", "tax_id": s.tax_id or "", "rc": s.get("atelier_rc") or "",
		"note": s.get("atelier_note") or "", "disabled": cint(s.disabled), "since": str(s.creation)[:10],
		"owe": max(0, round(flt(owe) - position.credit, 2)), "credit": position, "invoices": invoices, "orders": orders, "items": items, "payments": payments,
		"year_paid": flt(paid),
		"year_bought": flt(bought),
		"can_edit": bool(frappe.has_permission("Supplier", "write", s)), "accounts": api.expense_options()["accounts"] if api._can("Journal Entry", "create") else [], "last_account": last_account[0][0] if last_account else None,
		"last_kind": "svc" if (frappe.db.sql("""select i.item_code from `tabPurchase Invoice Item` i join `tabPurchase Invoice` d on d.name=i.parent
			where d.supplier=%s and d.docstatus=1 order by d.posting_date desc, d.creation desc limit 1""", name) or [[None]])[0][0] == ext else "mat",
		"open_orders": frappe.get_list("Sales Order", filters={"docstatus": ["<", 2], "project": ["is", "set"], "status": ["not in", ["Closed", "Completed"]]},
			fields=["name", "atelier_subject", "customer_name"], order_by="creation desc", limit=80)}


@frappe.whitelist(methods=["POST"])
def save_supplier(data):
	d = frappe.parse_json(data)
	name = (d.get("supplier_name") or "").strip()
	if not name:
		frappe.throw(_("اكتب اسم المورد"))
	if d.get("name"):
		s = frappe.get_doc("Supplier", d["name"])
		s.check_permission("write")
	else:
		if not frappe.has_permission("Supplier", "create"):
			frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
		s = frappe.new_doc("Supplier")
		s.supplier_group = frappe.db.get_value("Supplier Group", {"is_group": 0}) or "All Supplier Groups"
	s.supplier_name = name[:140]
	s.tax_id = (d.get("tax_id") or "").strip() or None
	for k in ("supplies", "phone", "email", "address", "rc", "note"):
		s.set("atelier_" + k, (d.get(k) or "").strip() or None)
	s.save()
	_party_picture("Supplier", s.name, d)
	return s.name


@frappe.whitelist(methods=["POST"])
def set_supplier_disabled(name, disabled=1):
	s = frappe.get_doc("Supplier", name)
	s.check_permission("write")
	s.db_set("disabled", cint(disabled))
	return cint(disabled)


def _external_line(description, amount, order=None, account=None):
	item = production._external_item()
	row = {"item_code": item, "qty": 1, "rate": flt(amount), "description": (description or "").strip()[:300] or None}
	if order:
		row["project"] = frappe.db.get_value("Sales Order", order, "project")
	if account:
		row["expense_account"] = account
	return row


def _buys_hidden(supplier):
	return set(_jl(frappe.db.get_default("atelier_buys_hidden:" + supplier)))


@frappe.whitelist()
def supplier_buys(supplier):
	"""What was bought from this supplier before (purchase orders and supplier invoices), newest first, with the last
	amount: the purchase windows suggest them so a recurring purchase is not typed again. A new description becomes a
	suggestion once its order or invoice is saved; one the workshop removed stays hidden."""
	_need_buying()
	rows = frappe.db.sql("""
		select i.description, i.amount, d.transaction_date as day, d.creation, null as account from `tabPurchase Order Item` i
			join `tabPurchase Order` d on d.name = i.parent where d.supplier = %(s)s and d.docstatus = 1 and i.item_code = %(x)s
		union all
		select i.description, i.amount, d.posting_date as day, d.creation, i.expense_account as account from `tabPurchase Invoice Item` i
			join `tabPurchase Invoice` d on d.name = i.parent where d.supplier = %(s)s and d.docstatus = 1 and d.is_return = 0 and i.item_code = %(x)s
		order by creation desc limit 400""", {"s": supplier, "x": production._external_item()}, as_dict=True)
	hidden, out = _buys_hidden(supplier), {}
	for r in rows:
		text = " ".join(frappe.utils.strip_html(r.description or "").split())
		key = text.lower()
		if not text or key in hidden:
			continue
		if key not in out:
			out[key] = {"description": text, "amount": flt(r.amount), "date": str(r.day), "n": 0, "account": None}
		out[key]["n"] += 1
		out[key]["account"] = out[key]["account"] or r.account
	return list(out.values())[:40]


@frappe.whitelist(methods=["POST"])
def forget_supplier_buy(supplier, description):
	"""Remove a suggestion from the purchase windows (past orders and invoices are not touched)."""
	if not (frappe.has_permission("Purchase Order", "create") or api._can("Purchase Invoice")):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	hidden = _buys_hidden(supplier)
	hidden.add(" ".join((description or "").split()).lower())
	frappe.db.set_default("atelier_buys_hidden:" + supplier, json.dumps(sorted(hidden), ensure_ascii=False))
	return supplier_buys(supplier)


@frappe.whitelist(methods=["POST"])
def create_purchase_order(supplier, description, amount, order=None, schedule_date=None):
	return _create_purchase_order(supplier, description, amount, order, schedule_date)


def _create_purchase_order(supplier, description, amount, order=None, schedule_date=None, *, original=None):
	"""A purchase order to a supplier (outside work, paper…). Charged to an order's project when one is given."""
	_need_buying()
	if not frappe.has_permission("Purchase Order", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	if flt(amount) <= 0 or not (description or "").strip():
		frappe.throw(_("اكتب ما نطلبه والمبلغ"))
	transaction_date = str(original.transaction_date) if original else nowdate()
	day = max(str(schedule_date or transaction_date), transaction_date)
	line = {**_external_line(description, amount, order), "schedule_date": day}
	po = frappe.get_doc({"doctype": "Purchase Order", "supplier": supplier, "company": api._company(), "transaction_date": transaction_date, "amended_from": original.name if original else None, "schedule_date": day,
		"project": line.get("project"), "items": [line]})
	po.insert()
	po.submit()
	return po.name


@frappe.whitelist(methods=["POST"])
def create_supplier_invoice(supplier, description, amount, account=None, order=None, bill_no=None, due_date=None, purchase_order=None, paid=None, mode=None, print_lines=None, cost_scope=None):
	return _create_supplier_invoice(supplier, description, amount, account, order, bill_no, due_date, purchase_order, paid, mode, print_lines=print_lines, cost_scope=cost_scope)


def _create_supplier_invoice(supplier, description, amount, account=None, order=None, bill_no=None, due_date=None, purchase_order=None, paid=None, mode=None, *, original=None, print_lines=None, cost_scope=None):
	"""A supplier invoice: from one of its purchase orders, or direct with an expense type."""
	_need_buying()
	if not frappe.has_permission("Purchase Invoice", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	from atelier import studio_production

	if purchase_order:
		po = frappe.db.get_value("Purchase Order", purchase_order, ["project", "supplier", "company"], as_dict=True)
		if not po or po.supplier != supplier or po.company != api._company():
			frappe.throw(_("أمر الشراء لا يخص هذا المورد أو هذه الشركة."))
		order = frappe.db.get_value("Sales Order", {"project": po.project}, "name") if po.project else None
	linked = [r for r in original.items if r.get("atelier_sales_line")] if original else []
	if linked:
		order = frappe.db.get_value("Sales Order Item", linked[0].atelier_sales_line, "parent")
	ids = [r.atelier_sales_line for r in linked] or (frappe.parse_json(print_lines) if print_lines else [])
	if not isinstance(ids, list) or any(not isinstance(i, str) for i in ids) or len(set(ids)) != len(ids):
		frappe.throw(_("راجع بنود الطباعة المرتبطة."))
	if original:
		cost_scope = original.items[0].get("atelier_cost_scope")
	if ids:
		if cost_scope == "other":
			frappe.throw(_("فاتورة الطباعة ومصروف آخر يحتاجان تصنيفًا مستقلاً."))
		cost_scope = "print"
	if cost_scope not in (None, "", "print", "other") or (cost_scope == "print" and not ids):
		frappe.throw(_("اختر بنود الطباعة التي تغطيها الفاتورة."))
	available = {}
	if order:
		if not original:
			api.lock_order(order)
		so, rows = studio_production.subcontract_lines(order, lock=bool(ids))
		if not original and not cost_scope and studio_production.print_plans(so.items):
			frappe.throw(_("اختر هل هذه فاتورة بنود طباعة أو مصروف آخر لهذا الطلب."))
		available = {r["id"]: r for r in rows if r["supplier"] == supplier}
	if not set(ids) <= available.keys():
		frappe.throw(_("بعض البنود مفوتر أو مسند إلى مورد آخر."))
	if purchase_order:
		from erpnext.buying.doctype.purchase_order.purchase_order import make_purchase_invoice
		pi = make_purchase_invoice(purchase_order)
		pi.disable_rounded_total = 1  # owe exactly what the supplier billed (no rounding to the dinar)
		if original:
			if flt(amount) <= 0 or len(pi.items) != 1 or not flt(pi.items[0].qty):
				frappe.throw(_("تعذّر تعديل مبلغ الفاتورة المرتبطة بأمر الشراء"))
			line = pi.items[0]
			line.rate = flt(amount) / flt(line.qty)
	else:
		if flt(amount) <= 0 or not (description or "").strip():
			frappe.throw(_("اكتب البيان والمبلغ"))
		line = _external_line(description, amount, order, account)
		items = [line]
		if ids:
			weights = [flt(r.base_net_amount) for r in linked] if linked else [available[i]["amount"] for i in ids]
			amount_cents = round(flt(amount) * 100)
			if not sum(weights):
				weights = [1] * len(ids)
			total = sum(weights)
			portions = [amount_cents * w / total for w in weights]
			shares = [int(p) for p in portions]
			for idx in sorted(range(len(ids)), key=lambda n: shares[n] - portions[n])[:amount_cents - sum(shares)]:
				shares[idx] += 1
			if not all(shares):
				frappe.throw(_("مبلغ الفاتورة لا يكفي لتوزيعه على البنود المختارة."))
			items = [{**line, "project": so.project, "atelier_sales_line": i, "rate": share / 100,
				"description": (description + " — " + frappe.utils.strip_html(available[i]["label"]))[:300]} for i, share in zip(ids, shares)]
		pi = frappe.get_doc({"doctype": "Purchase Invoice", "disable_rounded_total": 1, "supplier": supplier, "company": api._company(), "posting_date": nowdate(),
			"project": line.get("project"), "items": items})
	if purchase_order and ids:
		if len(ids) != 1 or len(pi.items) != 1:
			frappe.throw(_("اختر بند طباعة واحدًا لفاتورة أمر الشراء. لتوزيع فاتورة على عدة بنود سجّل فاتورة مباشرة."))
		pi.items[0].atelier_sales_line = ids[0]
	for item in pi.items:
		if cost_scope:
			item.atelier_cost_scope = cost_scope
	if original:
		pi.amended_from = original.name
		pi.posting_date = original.posting_date
		pi.posting_time = original.posting_time
		pi.set_posting_time = 1
	pi.bill_no = (bill_no or "").strip() or None
	if due_date:
		pi.due_date = due_date
	pay = api._amount(paid) if paid not in (None, "") else 0
	if pay < 0:
		frappe.throw(_("المبلغ المدفوع لا يكون سالبًا"))
	if pay > 0:
		api._require_payment_mode(mode)
	pi.insert()
	if pay > flt(pi.grand_total) + 0.005:
		frappe.throw(_("المبلغ المدفوع أكبر من قيمة الفاتورة"))
	pi.submit()
	if pay > 0.005:
		pay_supplier(pi.name, mode, min(pay, flt(pi.grand_total)))
	return pi.name


def demo_suppliers():
	frappe.set_user("Administrator")
	supplier_fields()


def _folders():
	from atelier import folders

	return folders


# ---------------------------------------------------------------- card templates: a card's title, lines and checklist, reused by «طلب جديد»
def _card_templates():
	return frappe.parse_json(frappe.db.get_default("atelier_card_templates") or "[]") or []


@frappe.whitelist()
def card_templates():
	return _card_templates()


@frappe.whitelist(methods=["POST"])
def save_card_template(name, title):
	if is_worker():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	title = (title or "").strip()[:60]
	if not title:
		frappe.throw(_("اكتب اسم القالب"))
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	lines = [{k: l.get(k) for k in ("text", "item_code", "unit", "width", "height", "length", "pieces", "qty", "rate", "category", "stock_role", "material", "way", "service", "outside", "supplier", "additions", "delivery")} for l in _card_lines(so)]
	for l in lines:
		if l["item_code"] == "SRV-GENERAL":
			l["item_code"] = None
	tpl = {"id": frappe.generate_hash(length=8), "title": title, "subject": so.get("atelier_subject") or "",
		"lines": lines, "checklist": [c.get("text") for c in _jl(so.get("atelier_checklist")) if c.get("text")]}
	items = [t for t in _card_templates() if t.get("title") != title] + [tpl]
	frappe.db.set_default("atelier_card_templates", json.dumps(items, ensure_ascii=False))
	return items


@frappe.whitelist(methods=["POST"])
def delete_card_template(id):
	if is_worker():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	items = [t for t in _card_templates() if t.get("id") != id]
	frappe.db.set_default("atelier_card_templates", json.dumps(items, ensure_ascii=False))
	return items


# ---------------------------------------------------------------- display size (per user)
UI_SCALES = ("0.85", "0.9", "1", "1.1")
DEFAULT_UI_SCALE = "1"


def ui_scale(user=None):
	v = frappe.db.get_default("atelier_ui_scale", parent=user or frappe.session.user)
	return float(v if v in UI_SCALES else DEFAULT_UI_SCALE)


@frappe.whitelist(methods=["POST"])
def set_ui_scale(scale):
	"""Each user picks the app's size for themselves; it follows them to any computer."""
	v = str(scale).rstrip("0").rstrip(".") if "." in str(scale) else str(scale)
	if v not in UI_SCALES:
		frappe.throw(_("حجم غير صالح"))
	frappe.defaults.set_user_default("atelier_ui_scale", v)
	return float(v)


# ---------------------------------------------------------------- calendar settings (per workshop)
CALENDAR_DEFAULT = {"day_limit": 5, "off_days": [5]}  # off_days: JS getDay() numbers, 5 = Friday


def calendar_settings():
	try:
		v = json.loads(frappe.db.get_default("atelier_calendar") or "null")
	except ValueError:
		v = None
	return {**CALENDAR_DEFAULT, **(v or {})}


@frappe.whitelist(methods=["POST"])
def save_calendar(day_limit=5, off_days=None):
	if not _is_manager():
		frappe.throw(_("التخصيص للمدير فقط"), frappe.PermissionError)
	days = sorted({cint(d) for d in (frappe.parse_json(off_days) if off_days is not None else []) if 0 <= cint(d) <= 6})
	if len(days) >= 7:
		frappe.throw(_("أبقِ يوم عمل واحدًا على الأقل"))
	v = {"day_limit": max(0, cint(day_limit)), "off_days": days}
	frappe.db.set_default("atelier_calendar", json.dumps(v))
	return v


FILE_KINDS = ("proof", "delivery", "final", "source", "ref", "identity", "")


@frappe.whitelist(methods=["POST"])
def set_file_kind(name, kind=""):
	"""Customer files tab: the user corrects the guessed kind of a file (final / source / reference / identity)."""
	if kind not in FILE_KINDS:
		frappe.throw(_("نوع غير معروف"))
	f = frappe.get_doc("File", name)
	if f.attached_to_doctype and f.attached_to_name:
		frappe.get_doc(f.attached_to_doctype, f.attached_to_name).check_permission("write")
	frappe.db.set_value("File", name, "atelier_kind", kind)
	if f.attached_to_doctype == "Sales Order":
		production_files.queue(f.attached_to_name)
	return True


@frappe.whitelist(methods=["POST"])
def delete_customer_file(file):
	"""Customer files tab: delete a file uploaded by mistake (on the customer or on one of its cards)."""
	f = frappe.get_doc("File", file)
	if f.attached_to_doctype == "Sales Order":
		delete_file(f.attached_to_name, file)
		return True
	if f.attached_to_doctype != "Customer":
		frappe.throw(_("هذا الملف ليس من ملفات العميل"))
	frappe.get_doc("Customer", f.attached_to_name).check_permission("write")
	f.delete(ignore_permissions=True)
	return True


# ---------------------------------------------------------------- morning summary for the manager
def _dz(v):
	"""Amounts in sentences the way the screens show them: 6,500 دج (decimals only when there are some)."""
	v = round(flt(v), 2)
	return (f"{v:,.0f}" if v == int(v) else f"{v:,.2f}") + " دج"


@frappe.whitelist()
def morning():
	"""What the manager needs first thing: today's deliveries, what is late, money owed and in the boxes, and the
	decisions waiting for them. Read only."""
	_manager_only()
	from atelier import cashbox

	company = api._company()
	today = frappe.utils.getdate(nowdate())
	cfg = get_config()
	names = {c["id"]: c["name"] for c in cfg["columns"]}
	open_rows = [o for o in board2()["cards"] if flt(o.get("per_delivered")) < 100 and o.get("due")]
	def row(o):
		return {"name": o["name"], "title": o["title"], "customer": o.get("customer_name"), "column": names.get(o.get("column"), ""),
			"due": str(o["due"]), "days": (frappe.utils.getdate(o["due"]) - today).days}
	due_today = [row(o) for o in open_rows if frappe.utils.getdate(o["due"]) == today]
	late = sorted((row(o) for o in open_rows if frappe.utils.getdate(o["due"]) < today), key=lambda r: r["days"])
	from atelier import payments

	debts = payments.receivables()
	owed = (payments.owed(debts), sum(d.old_amount for d in debts.values()))
	boxes = cashbox.boxes()
	cash = [r[0] for r in frappe.db.sql("select name from `tabAccount` where company=%s and account_type in ('Cash','Bank') and is_group=0", company)] or [""]
	in_funds = flt(frappe.db.sql("select sum(debit - credit) from `tabGL Entry` where is_cancelled=0 and account in %s", [cash])[0][0])
	unpriced = frappe.db.sql("""select count(distinct so.name) from `tabSales Order` so join `tabSales Order Item` soi on soi.parent=so.name
		where so.docstatus=0 and soi.atelier_price_pending=1 and so.creation < %s""", frappe.utils.add_days(today, -2))[0][0] \
		if frappe.db.has_column("Sales Order Item", "atelier_price_pending") else 0
	low = frappe.db.sql("""select i.name, i.item_name, coalesce(sum(b.actual_qty), 0) qty, i.safety_stock from `tabItem` i left join `tabBin` b on b.item_code=i.name
		where i.is_stock_item=1 and i.disabled=0 and i.safety_stock > 0 group by i.name having qty < i.safety_stock order by i.item_name""", as_dict=True)
	from atelier.materials import doubtful_limits
	limits = doubtful_limits(company)
	for m in low:
		m.safety_stock = limits.get(m.name, m.safety_stock)
	low = [m for m in low if flt(m.qty) < flt(m.safety_stock)]
	check = frappe.parse_json(frappe.db.get_default("atelier_books_check") or "{}") or {}
	# each decision: a short title, one line of detail, and the action that settles it (text kept for older screens)
	decisions = []

	def add(kind, title, detail, action, go, tone="warn", first=False):
		row = {"kind": kind, "title": title, "detail": detail, "action": action, "go": go, "tone": tone, "text": f"{title} — {detail}"}
		decisions.insert(0, row) if first else decisions.append(row)

	for h in boxes["pending"]:
		diff = flt(h["counted"]) - flt(h["recorded"])
		gap = _("مطابق") if abs(diff) < 0.005 else (_("زيادة {0}") if diff > 0 else _("عجز {0}")).format(_dz(abs(diff)))
		add("handover", _("صندوق {0} بانتظار تأكيدك").format(h["name"]),
			_("سلّم {0} · المسجّل عليه {1} · {2}").format(_dz(h["counted"]), _dz(h["recorded"]), gap), _("مراجعة"), "/money",
			"bad" if diff < -0.005 else "warn")
	if unpriced:
		add("unpriced", _("طلب بلا سعر") if unpriced == 1 else _("طلبان بلا سعر") if unpriced == 2 else _("{0} طلبات بلا سعر").format(unpriced),
			_("منذ أكثر من يومين — لا تدخل الحسابات حتى تُسعَّر"), _("تسعير"), "/")
	for m in low:
		add("low", _("«{0}» على وشك النفاد").format(m.item_name),
			_("المتبقي {0} · الحد الأدنى {1}").format(f"{flt(m.qty):g}", f"{flt(m.safety_stock):g}"), _("شراء"), "/stock")
	from atelier.backup_status import warning as backup_warning

	if (bw := backup_warning()):
		add("backup", _("النسخة الاحتياطية متأخرة"), bw, _("تحقق"), "/settings?tab=backup", "bad", first=True)
	return {"date": str(today), "due_today": due_today, "late": late[:8], "late_count": len(late),
		"owed": flt(owed[0]), "owed_old": flt(owed[1]), "in_funds": in_funds,
		"boxes_pending": [{"name": h["name"], "amount": flt(h["recorded"])} for h in boxes["pending"]],
		"decisions": decisions, "books": {"at": check.get("at"), "differences": check.get("differences")}}


# ---------------------------------------------------------------- first-login tour (per user, stored on the account)


def tour_pending(user=None):
	"""True until the user finished or skipped the tour; «later» hides it until the next day."""
	user = user or frappe.session.user
	if user in ("Guest", "Administrator"):
		return False
	v = frappe.db.get_default("atelier_tour", parent=user) or ""
	if v == "done":
		return False
	if v.startswith("later:"):
		return v[6:] < nowdate()
	return True


@frappe.whitelist(methods=["POST"])
def tour_mark(action="done"):
	"""done = finished or closed; later = ask again tomorrow; reset = show again (from the guide)."""
	user = frappe.session.user
	if user == "Guest":
		frappe.throw(_("سجّل الدخول أولًا"), frappe.PermissionError)
	value = {"done": "done", "later": "later:" + nowdate(), "reset": ""}.get(action)
	if value is None:
		frappe.throw(_("إجراء غير معروف"))
	frappe.db.set_default("atelier_tour", value, parent=user)
	return {"pending": tour_pending(user)}
