"""API for the daily app (/atelier). Every read goes through frappe.get_list / permission checks,
every write creates standard ERPNext documents (no parallel accounting)."""

import hashlib
import json
import math
import re

import frappe
from frappe import _
from frappe.utils import add_days, cint, flt, get_first_day, get_last_day, getdate, nowdate

from atelier import production
# Production-step endpoints live in production.py and are exposed under atelier.api like the rest.
from atelier.production import save_steps, save_team, set_service_steps, set_tags, step_action, step_order_supplier, step_supplier_invoice, team  # noqa: F401

# the default methods (a workshop can change them in settings): no cheque; CCP and BaridiMob are the same postal account
MODES = [("Cash", "نقد"), ("CCP", "CCP / بريدي موب"), ("Wire Transfer", "بنك")]
STAGES = ["جديد", "تصميم", "بانتظار موافقة العميل", "طباعة", "تشطيب", "جاهز للتسليم", "سُلّم"]


def _company():
	return frappe.defaults.get_user_default("Company") or frappe.db.get_single_value("Global Defaults", "default_company")


def _can(doctype, ptype="read"):
	return frappe.has_permission(doctype, ptype)


def _amount(value, *, optional=False):
	if optional and value in (None, ""):
		return 0.0
	try:
		result = float(value)
	except (TypeError, ValueError, OverflowError):
		frappe.throw(_("أدخل مبلغًا صحيحًا"))
	if not math.isfinite(result):
		frappe.throw(_("أدخل مبلغًا صحيحًا"))
	return result


def _tva_rate_on():
	"""The TVA rate new invoices carry (0 when TVA is off), so the order window can show the total with tax."""
	from atelier.simple import doc_settings

	d = doc_settings()
	return flt(d.get("tva_rate")) if cint(d.get("tva")) else 0


def balance_on(*args, **kwargs):
	"""ERPNext's balance, from what is asked here alone. Its own function also takes `date`, `party`… from the request
	being served, so a window that sends the date of an old expense would be told the box of that day."""
	from erpnext.accounts.utils import get_balance_on

	sent, frappe.local.form_dict = frappe.local.form_dict, frappe._dict()
	try:
		return get_balance_on(*args, **kwargs)
	finally:
		frappe.local.form_dict = sent


def ensure_funds(account, amount):
	"""Money cannot leave a cash box or bank account that does not hold it: the books would show a negative box."""
	if not account or frappe.db.get_value("Account", account, "account_type") not in ("Cash", "Bank"):
		return
	have = flt(balance_on(account))
	if flt(amount) > have + 0.005:
		frappe.throw(_("الرصيد في «{0}» هو {1} فقط، أقل من {2}").format(
			frappe.db.get_value("Account", account, "account_name"), frappe.format_value(have, {"fieldtype": "Currency"}),
			frappe.format_value(flt(amount), {"fieldtype": "Currency"})))


def _may_deliver():
	"""Delivering makes the delivery note and the invoice. The manager can; a seller too (decision: he also takes
	the payment into his own box). Designers and printers cannot."""
	from atelier.simple import app_role

	return app_role() in ("manager", "sales") or (_can("Delivery Note", "create") and _can("Sales Invoice", "create"))


def _elevated(fn):
	"""Run fn with the rights to make the delivery note and invoice when the user (a seller) may deliver without
	holding ERPNext's stock/accounting roles; the documents keep the seller as their owner."""
	if _can("Delivery Note", "create") and _can("Sales Invoice", "create"):
		return fn()
	user = frappe.session.user
	frappe.flags.atelier_real_user = user
	frappe.set_user("Administrator")
	try:
		name = fn()
	finally:
		frappe.set_user(user)
		frappe.flags.atelier_real_user = None
	return name


def _no_worker():
	from atelier.simple import no_worker

	no_worker()


# Two selling price lists: the final client's and the subcontract (مناولة) one. The customer's relation picks the list,
# never whether they are a person or a company. The keys and the stored list names are kept from before (no migration).
PRICE_LISTS = {"Individual": "سعر الأفراد", "Company": "سعر المؤسسات"}


def _price_kind(customer):
	"""Which of the two prices this customer pays: "Company" is the subcontract price, "Individual" the final client's."""
	return "Company" if _relation(frappe.db.get_value("Customer", customer, "customer_group")) == "subcontract" else "Individual"


def price_switch_report():
	"""Read only: customers whose price list changed when the relation replaced the type.
	bench --site <site> execute atelier.api.price_switch_report"""
	rows = frappe.get_all("Customer", {"disabled": 0}, ["customer_name", "customer_type", "customer_group"], order_by="customer_name asc")
	names = {"Individual": "زبون نهائي", "Company": "مناولة"}
	out = []
	for r in rows:
		old, new = "Company" if r.customer_type == "Company" else "Individual", "Company" if _relation(r.customer_group) == "subcontract" else "Individual"
		if old != new:
			out.append(f"{r.customer_name}: {names[old]} -> {names[new]}")
	print("\n".join([f"عدد العملاء الذين يتغيّر سعرهم: {len(out)} من {len(rows)}", *out]))


def _price_list(customer_type):
	name = PRICE_LISTS["Company" if customer_type == "Company" else "Individual"]
	if not frappe.db.exists("Price List", name):
		frappe.get_doc({"doctype": "Price List", "price_list_name": name, "selling": 1, "enabled": 1,
			"currency": frappe.db.get_value("Company", _company(), "default_currency")}).insert(ignore_permissions=True)
	return name


def _item_prices(item_codes=None):
	"""{item_code: {"Individual": rate, "Company": rate}} from Item Price; a missing price stays absent."""
	lists = {name: kind for kind, name in PRICE_LISTS.items()}
	filters = {"price_list": ["in", list(lists)], "selling": 1}
	if item_codes is not None:
		filters["item_code"] = ["in", item_codes or [""]]
	out = {}
	for r in frappe.get_all("Item Price", filters=filters, fields=["item_code", "price_list", "price_list_rate"]):
		out.setdefault(r.item_code, {})[lists[r.price_list]] = flt(r.price_list_rate)
	return out


def _with_prices(items):
	prices = _item_prices([i.item_code for i in items])
	for i in items:
		i.price_individual = prices.get(i.item_code, {}).get("Individual")
		i.price_company = prices.get(i.item_code, {}).get("Company")
	return items


def _remember_public_url():
	try:
		from atelier.simple import remember_public_url

		remember_public_url()
	except Exception:
		pass


def _tour_pending():
	try:
		from atelier.simple import tour_pending

		return tour_pending()
	except Exception:
		return False


def _setup_pending():
	from atelier.setup_wizard import pending

	try:
		return pending()
	except Exception:
		return False


@frappe.whitelist()
def boot():
	from atelier.purchase_requests import can_review, staff
	from atelier.simple import WORKERS, app_role

	company = _company()
	role = app_role()
	_remember_public_url()
	worker = role in WORKERS
	items = frappe.get_list(
		"Item",
		filters={"disabled": 0, "is_sales_item": 1},
		fields=["item_code", "item_name", "stock_uom", "is_stock_item", "standard_rate", "atelier_category", "atelier_recipe"],
		order_by="item_name asc",
		limit=500,
	)
	for item in items:
		item["has_recipe"] = (item.pop("atelier_recipe", None) or "").strip() not in ("", "[]")
	from atelier.simple import workshop_profile
	profile = workshop_profile()
	return {
		"user": frappe.session.user,
		"full_name": frappe.utils.get_fullname(frappe.session.user),
		"company": company,
		"workshop_logo": profile.get("logo") or "",
		"workshop_name": profile.get("name_ar") or "",
		"company_label": (frappe.db.get_value("Company", company, "company_name") or company or "").replace("Atelier Démo تجريبي", "مطبعة الرؤية"),
		"currency": frappe.db.get_value("Company", company, "default_currency"),
		"is_demo": "DÉMO" in (company or "") or "تجريبي" in (company or ""),
		# design and production staff do not sell: the service list without prices
		"items": [{k: v for k, v in i.items() if k not in ("standard_rate", "price_individual", "price_company")} for i in items] if worker else _with_prices(items),
		"stages": STAGES,
		"units": simple_units(),
		"setup_pending": role == "manager" and _setup_pending(),
		"tour_pending": _tour_pending(),
		"lists": simple_lists(),
		"presses": print_presses(),
		**production.boot_info(),
		"modes": [{"value": v, "label": l} for v, l in _enabled_payment_modes()],
		"can": {
			"order": _can("Sales Order", "create") and not worker,
			"customer": _can("Customer", "create") and not worker,
			"prices": _can("Item Price", "write") or role == "manager",
			"receipt_pdf": bool(_can("Payment Entry", "print")),
			"payment": (_can("Payment Entry", "create") or role == "sales") and not worker,
			"box": role == "sales" and not worker,
			"deliver": _may_deliver(),
			"expense": _can("Journal Entry", "create"),
			"finance": _can("GL Entry", "read"),
			"cost": _can("Cost Estimate", "read"),
			"stock": _can("Bin", "read") and role != "designer",
			"purchase_requests": staff(),
			"montage": bool(company and staff()),
			"review_purchase_requests": can_review(),
		},
		"role": role, "worker": worker, "ui_scale": ui_scale(),
		"can_settle_receipt": _can_settle_receipt(),
		"admin": role == "manager",
		"tva_rate": _tva_rate_on(),
	}


# ---------------------------------------------------------------- home


@frappe.whitelist()
def home():
	today = getdate(nowdate())
	soon = add_days(today, 3)
	actions = []

	def add(kind, priority, title, detail, route, doc=None):
		actions.append({"kind": kind, "priority": priority, "title": title, "detail": detail, "route": route, "doc": doc})

	if _can("Sales Order"):
		for so in frappe.get_list(
			"Sales Order",
			filters={"docstatus": ["<", 2], "per_delivered": ["<", 100], "status": ["not in", ["Closed", "Completed"]],
				"delivery_date": ["<=", soon]},
			fields=["name", "customer_name", "atelier_subject", "delivery_date", "atelier_stage"],
			order_by="delivery_date asc", limit=20,
		):
			late = getdate(so.delivery_date) < today
			add("late" if late else "due", 0 if late else 1,
				_("متأخر: {0}") .format(so.atelier_subject or so.name) if late else _("تسليم قريب: {0}").format(so.atelier_subject or so.name),
				f"{so.customer_name} · {so.atelier_stage or ''}", f"/orders/{so.name}", so)

		pending = frappe.get_list(
			"Sales Order",
			filters=[["docstatus", "<", 2], ["Sales Order Item", "atelier_price_pending", "=", 1]],
			fields=["name", "customer_name", "atelier_subject"], distinct=True, limit=20,
		)
		for so in pending:
			add("price", 1, _("بانتظار التسعير: {0}").format(so.atelier_subject or so.name), so.customer_name, f"/orders/{so.name}", so)

		for so in frappe.get_list(
			"Sales Order",
			filters={"docstatus": 1, "per_delivered": 100, "per_billed": ["<", 100], "status": ["!=", "Closed"]},
			fields=["name", "customer_name", "atelier_subject"], limit=20,
		):
			add("invoice", 2, _("سُلّم ولم يُفوتر: {0}").format(so.atelier_subject or so.name), so.customer_name, f"/orders/{so.name}", so)

	if _can("Sales Invoice"):
		for si in frappe.get_list(
			"Sales Invoice",
			filters={"docstatus": 1, "outstanding_amount": [">", 0], "due_date": ["<", today]},
			fields=["name", "customer", "customer_name", "outstanding_amount", "due_date"], limit=20,
		):
			add("overdue", 2, _("فاتورة مستحقة: {0}").format(si.customer_name),
				_("{0} يومًا · {1}").format((today - getdate(si.due_date)).days, si.name),
				f"/customers/{si.customer}", {"amount": si.outstanding_amount})

	if _can("Purchase Invoice"):
		for pi in frappe.get_list(
			"Purchase Invoice",
			filters={"docstatus": 1, "outstanding_amount": [">", 0], "due_date": ["<=", add_days(today, 7)]},
			fields=["name", "supplier_name", "outstanding_amount", "due_date"], limit=20,
		):
			add("supplier", 3, _("دفعة لمورد: {0}").format(pi.supplier_name), pi.name, f"/desk/purchase-invoice/{pi.name}",
				{"amount": pi.outstanding_amount})

	if _can("Bin"):
		from atelier.materials import doubtful_limits
		doubtful = doubtful_limits(_company())
		for b in frappe.db.sql(
			"""select bin.item_code, item.item_name, sum(bin.actual_qty) qty, item.safety_stock, item.stock_uom
			from `tabBin` bin join `tabItem` item on item.name = bin.item_code
			where item.safety_stock > 0 group by bin.item_code having qty < item.safety_stock""",
			as_dict=True,
		):
			if flt(b.qty) >= doubtful.get(b.item_code, flt(b.safety_stock)):
				continue
			add("stock", 3, _("مخزون منخفض: {0}").format(b.item_name),
				_("المتبقي {0} {1} · الحد {2}").format(flt(b.qty), b.stock_uom, doubtful.get(b.item_code, flt(b.safety_stock))),
				f"/desk/item/{b.item_code}", {"qty": b.qty})

	actions.sort(key=lambda a: a["priority"])
	return {"actions": actions, "money": _money() if _can("GL Entry") else None, "orders": _recent_orders(), "date": str(today)}


def _money():
	from atelier.payments import net_payables, owed, receivables

	company = _company()
	start, end = get_first_day(nowdate()), get_last_day(nowdate())
	payables, debts = net_payables(), receivables()

	def gl(sql, *args):
		return flt(frappe.db.sql(sql, args)[0][0])

	cash_accounts = "select name from `tabAccount` where company=%s and account_type in ('Cash','Bank') and is_group=0"
	pl = frappe.db.sql(
		"""select acc.root_type, sum(gle.credit - gle.debit) from `tabGL Entry` gle
		join `tabAccount` acc on acc.name = gle.account
		where gle.company=%s and gle.is_cancelled=0 and gle.posting_date between %s and %s
		and acc.root_type in ('Income','Expense') group by acc.root_type""",
		(company, start, end),
	)
	pl = {r[0]: flt(r[1]) for r in pl}
	return {
		"period": {"from": str(start), "to": str(end)},
		"sales": gl("""select sum(base_net_total) from `tabSales Invoice` where company=%s and docstatus=1
			and posting_date between %s and %s""", company, start, end),
		"cash_in": gl(f"""select sum(debit) from `tabGL Entry` where company=%s and is_cancelled=0 and is_opening='No'
			and posting_date between %s and %s and account in ({cash_accounts})""", company, start, end, company),
		"cash_out": gl(f"""select sum(credit) from `tabGL Entry` where company=%s and is_cancelled=0 and is_opening='No'
			and posting_date between %s and %s and account in ({cash_accounts})""", company, start, end, company),
		"cash_balance": gl(f"""select sum(debit - credit) from `tabGL Entry` where company=%s and is_cancelled=0
			and account in ({cash_accounts})""", company, company),
		"receivable": owed(debts), "receivable_overdue": sum(d.late_amount for d in debts.values()),
		"payable_due": sum(p.amount for p in payables if p.due_date and str(p.due_date) <= nowdate()),
		"advances_held": gl("""select sum(unallocated_amount) from `tabPayment Entry` where company=%s and docstatus=1
			and payment_type='Receive' and party_type='Customer'""", company)
			+ gl("""select sum(advance_paid) from `tabSales Order` where company=%s and docstatus=1 and per_billed=0""", company),
		"payable": sum(p.amount for p in payables),
		"result": pl.get("Income", 0) + pl.get("Expense", 0),
	}


def _invoice_due(names):
	"""What is still owed on the invoices already issued for each order."""
	if not names:
		return {}
	return dict(frappe.db.sql("""select i.sales_order, sum(greatest(si.outstanding_amount,0))
		from `tabSales Invoice` si join (select distinct parent,sales_order from `tabSales Invoice Item`) i on i.parent=si.name
		where si.docstatus=1 and si.is_return=0 and i.sales_order in %s group by i.sales_order""", [names]))


def _left_to_invoice(rows):
	"""Per order: what the customer still owes on the part not invoiced yet. The invoiced part is left out, because
	its debt is already in the invoice (an order delivered in parts was counted twice)."""
	due = _invoice_due([r.name for r in rows])
	return {r.name: 0 if r.price_pending else max(0, round(flt(r.grand_total) - flt(r.paid) - flt(due.get(r.name)), 2)) for r in rows}


def _order_rows(filters, limit=8):
	rows = frappe.get_list(
		"Sales Order",
		filters=filters,
		fields=["name", "customer", "customer_name", "atelier_subject", "atelier_stage", "transaction_date",
			"delivery_date", "grand_total", "discount_amount", "per_billed", "per_delivered", "advance_paid", "docstatus", "status", "owner", "project", "_user_tags"],
		order_by="creation desc", limit=limit,
	)
	if not rows:
		return rows
	names = [r.name for r in rows]
	pending = set(frappe.get_all("Sales Order Item", {"parent": ["in", names], "atelier_price_pending": 1}, pluck="parent"))
	paid_on_invoices = dict(frappe.db.sql(
		"""select sii.sales_order, sum(si.grand_total - si.outstanding_amount) from `tabSales Invoice` si
		join (select distinct parent, sales_order from `tabSales Invoice Item`) sii on sii.parent = si.name
		where si.docstatus=1 and si.is_return=0 and sii.sales_order in %s group by sii.sales_order""", [names]))
	# a credit note settled against the invoice lowers its outstanding, so it counts as covered there; the
	# credit notes themselves are left out (their negative totals made a returned order look unpaid)
	# an advance taken before the order had a price is kept on the customer with the order's name (atelier_order):
	# it is paid on that order too, until an invoice uses it
	tagged = dict(frappe.db.sql("""select atelier_order, sum(paid_amount) from `tabPayment Entry` where docstatus=1
		and payment_type='Receive' and atelier_order in %s group by atelier_order""", [names])) if frappe.db.has_column("Payment Entry", "atelier_order") else {}
	# a payment spread over several jobs carries no order name: each job's share is in its references
	shares = dict(frappe.db.sql("""select o, sum(amount) from (
		select r.reference_name o, r.allocated_amount amount, pe.atelier_order tag from `tabPayment Entry Reference` r
			join `tabPayment Entry` pe on pe.name=r.parent
			where pe.docstatus=1 and pe.payment_type='Receive' and r.reference_doctype='Sales Order' and r.reference_name in %s
		union all
		select i.sales_order o, r.allocated_amount amount, pe.atelier_order tag from `tabPayment Entry Reference` r
			join `tabPayment Entry` pe on pe.name=r.parent
			join (select distinct parent, sales_order from `tabSales Invoice Item` where sales_order in %s) i on i.parent=r.reference_name
			where pe.docstatus=1 and pe.payment_type='Receive' and r.reference_doctype='Sales Invoice'
		) x where ifnull(tag, '')!=o group by o""", (names, names))) if frappe.db.has_column("Payment Entry", "atelier_order") else {}
	from atelier import settlements
	reserved = settlements.pending(names)
	invoice_due = _invoice_due(names) if _can_settle_receipt() else {}
	waivers = {}
	if frappe.db.has_column("Sales Invoice", "atelier_waiver_order"):
		waivers = dict(frappe.db.sql("""select atelier_waiver_order, -sum(grand_total) from `tabSales Invoice`
			where docstatus=1 and is_return=1 and ifnull(atelier_waiver_invoice,'')!='' and atelier_waiver_order in %s group by atelier_waiver_order""", [names]))
	marked = set(frappe.get_all("Payment Entry", filters={
		"atelier_order": ["in", names], "docstatus":1, "remarks":["like","%"+_WAIVER_MARK+"%"],
	}, pluck="atelier_order")) if frappe.db.has_column("Payment Entry", "atelier_order") else set()
	names_cache = {}
	steps = production.current_steps([r.project for r in rows if r.project])
	for r in rows:
		r.tags = [x for x in (r.pop("_user_tags", None) or "").split(",") if x]
		r.step = steps.get(r.project)
		r.owner_name = names_cache.setdefault(r.owner, frappe.utils.get_fullname(r.owner))
		r.price_pending = r.name in pending
		received = flt(tagged.get(r.name)) + flt(shares.get(r.name))
		r.paid = max(flt(r.advance_paid), flt(paid_on_invoices.get(r.name)), received)
		r.post_waiver = flt(waivers.get(r.name))
		r.invoice_due = flt(invoice_due.get(r.name))
		r.pending_waiver = flt(reserved.get(r.name))
		r.paid = max(r.paid, received + r.post_waiver) + r.pending_waiver
		r.post_waiver += r.pending_waiver
		r.waived = r.post_waiver + (flt(r.discount_amount) if r.name in marked else 0)
	from atelier.simple import is_worker

	if is_worker():  # designers and printers never receive money, whatever endpoint asked
		for r in rows:
			r.invoice_due = r.pending_waiver = r.grand_total = r.paid = r.advance_paid = r.waived = r.post_waiver = r.discount_amount = None
	return rows


def _recent_orders():
	if not _can("Sales Order"):
		return []
	return _order_rows({"docstatus": ["<", 2], "status": ["not in", ["Closed", "Completed"]]}, limit=12)


@frappe.whitelist()
def orders(include_closed=0):
	_no_worker()
	"""Order list for the orders page; filtering/sorting happens client-side on this set."""
	filters = {"docstatus": ["<", 2]}
	if not cint(include_closed):
		filters["status"] = ["not in", ["Closed", "Completed"]]
	return _order_rows(filters, limit=300)


# ---------------------------------------------------------------- search


@frappe.whitelist()
def search(q):
	_no_worker()
	q = (q or "").strip()
	if len(q) < 2:
		return []
	like = f"%{q}%"
	from atelier.payments import customer_balance

	money = lambda v: f"{flt(v):,.2f} دج"  # noqa: E731  — written as everywhere else in the app
	out = []
	for c in frappe.get_list("Customer", or_filters={"customer_name": ["like", like], "mobile_no": ["like", like], "name": ["like", like]},
			fields=["name", "customer_name", "mobile_no", "image"], limit=6):
		owes = customer_balance(c.name).total
		detail = " · ".join(x for x in (c.mobile_no, _("عليه {0}").format(money(owes)) if owes > 0.005 else None) if x)
		out.append({"type": "customer", "image": c.image, "title": c.customer_name, "detail": detail, "route": f"/customers/{c.name}"})
	if _can("Sales Order"):
		for s in frappe.get_list("Sales Order", or_filters={"name": ["like", like], "atelier_subject": ["like", like], "customer_name": ["like", like]},
				filters={"docstatus": ["<", 2]}, fields=["name", "atelier_subject", "customer_name", "per_delivered", "atelier_stage"], order_by="creation desc", limit=6):
			state = _("سُلّم") if flt(s.per_delivered) >= 100 else (s.atelier_stage or _("جارٍ"))
			out.append({"type": "order", "title": s.atelier_subject or s.name, "detail": f"{s.customer_name} · {s.name} · {state}", "route": f"/orders/{s.name}"})
	if _can("Sales Invoice"):
		for i in frappe.get_list("Sales Invoice", or_filters={"name": ["like", like], "customer_name": ["like", like]}, filters={"docstatus": 1},
				fields=["name", "customer", "customer_name", "outstanding_amount", "is_return"], order_by="creation desc", limit=4):
			so = frappe.db.get_value("Sales Invoice Item", {"parent": i.name}, "sales_order")
			left = _("دائنة") if i.is_return else (_("باقٍ {0}").format(money(i.outstanding_amount)) if flt(i.outstanding_amount) > 0.005 else _("مدفوعة"))
			out.append({"type": "invoice", "title": f"{i.name} — {i.customer_name}", "detail": left,
				"route": f"/orders/{so}" if so else f"/customers/{i.customer}"})
	if _can("Supplier") and _can("Purchase Invoice"):
		out += [{"type": "supplier", "title": s.supplier_name, "detail": s.mobile_no or "", "route": f"/suppliers/{s.name}"}
			for s in frappe.get_list("Supplier", or_filters={"supplier_name": ["like", like], "mobile_no": ["like", like]},
				fields=["name", "supplier_name", "mobile_no"], limit=4)]
	if _can("Bin"):
		out += [{"type": "material", "title": m.item_name, "detail": m.stock_uom, "route": "/stock"}
			for m in frappe.get_list("Item", filters={"is_stock_item": 1, "disabled": 0, "item_name": ["like", like]}, fields=["name", "item_name", "stock_uom"], limit=4)]
	return out


# ---------------------------------------------------------------- customer


# Relation is ERPNext's own Customer Group, so price lists and sales reports by group work as-is.
RELATIONS = {"final": "عميل نهائي", "subcontract": "مناولة"}


def _group(relation):
	name = RELATIONS.get(relation, RELATIONS["final"])
	if not frappe.db.exists("Customer Group", name):
		root = frappe.db.get_value("Customer Group", {"is_group": 1, "parent_customer_group": ["in", ["", None]]}) or "All Customer Groups"
		frappe.get_doc({"doctype": "Customer Group", "customer_group_name": name, "parent_customer_group": root, "is_group": 0}).insert(ignore_permissions=True)
	return name


def _relation(group):
	return "subcontract" if group == RELATIONS["subcontract"] else "final"


_AR_FOLD = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ة": "ه", "ى": "ي", "ؤ": "و", "ئ": "ي", "ـ": None})


def _fold(text):
	"""Arabic spelling variants and diacritics compare equal: أحمد = احمد, فاطمة = فاطمه."""
	text = "".join(c for c in (text or "").lower() if not "\u064b" <= c <= "\u0652")
	return text.translate(_AR_FOLD)


def _rank_customers(q, rows, limit=50):
	"""Names starting with the text first, then a word start, then anywhere, then the phone."""
	needle, ranked = _fold(q.strip()), []
	for row in rows:
		name = _fold(row.customer_name)
		if name.startswith(needle):
			rank = 0
		elif any(word.startswith(needle) for word in name.split()):
			rank = 1
		elif needle in name:
			rank = 2
		elif needle in (row.mobile_no or ""):
			rank = 3
		else:
			continue
		ranked.append((rank, name, row))
	ranked.sort(key=lambda entry: entry[:2])
	return [entry[2] for entry in ranked[:limit]]


@frappe.whitelist()
def customers(q=None, full=0, include_disabled=0):
	_no_worker()
	"""Picker search (q) or, with full=1, the customer list page with balances and order counts."""
	filters = {} if cint(include_disabled) else {"disabled": 0}
	if q and not cint(full):
		found = _rank_customers(q, frappe.get_list("Customer", filters=filters, order_by="modified desc", limit=5000,
			fields=["name", "customer_name", "mobile_no", "customer_type", "email_id", "customer_group","image"]))
		for r in found:
			r.relation = _relation(r.customer_group)
		return found
	or_filters = {"customer_name": ["like", f"%{q}%"], "mobile_no": ["like", f"%{q}%"]} if q else None
	rows = frappe.get_list("Customer", filters=filters, or_filters=or_filters,
		fields=["name", "customer_name", "mobile_no", "customer_type", "email_id", "customer_group","image"], order_by="modified desc",
		limit=500 if cint(full) else 20)
	for r in rows:
		r.relation = _relation(r.customer_group)
	if not cint(full) or not rows:
		return rows
	names = [r.name for r in rows]
	open_orders, last_order = {}, {}
	if _can("Sales Order"):
		for so in frappe.get_list("Sales Order", filters={"customer": ["in", names], "docstatus": ["<", 2], "atelier_archived": ["!=", 1]},
				fields=["customer", "status", "transaction_date"], limit=5000):
			if so.status not in ("Closed", "Completed"):
				open_orders[so.customer] = open_orders.get(so.customer, 0) + 1
			if not last_order.get(so.customer) or str(so.transaction_date) > last_order[so.customer]:
				last_order[so.customer] = str(so.transaction_date)
	from atelier.simple import app_role

	balances = None
	# sellers take the payments, so they see what each customer owes (the totals only, not the books)
	if _can("GL Entry") or app_role() == "sales":
		balances = dict(frappe.db.sql(
			"""select party, sum(debit - credit) from `tabGL Entry` where party_type='Customer' and is_cancelled=0
			and company=%s and party in %s group by party""", (_company(), names)))
	sales, overdue, overdue_amount, invoiced = {}, {}, {}, {}
	see_sales = _can("Sales Invoice")
	if see_sales or balances is not None:  # whoever sees what is owed also sees how much of it is late
		for si in frappe.db.sql("""select customer, sum(grand_total) total,
				max(case when outstanding_amount > 0 and due_date < %(today)s then datediff(%(today)s, due_date) else 0 end) late,
				sum(case when outstanding_amount > 0 and due_date < %(today)s then outstanding_amount else 0 end) late_amount,
				sum(greatest(outstanding_amount, 0)) due
				from `tabSales Invoice` where docstatus=1 and company=%(company)s and customer in %(names)s group by customer""",
				{"company": _company(), "names": names, "today": nowdate()}, as_dict=True):
			sales[si.customer], overdue[si.customer] = flt(si.total) if see_sales else 0, int(si.late or 0)
			overdue_amount[si.customer], invoiced[si.customer] = flt(si.late_amount), flt(si.due)
	for r in rows:
		r.sales = sales.get(r.name, 0)
		r.overdue_days = overdue.get(r.name, 0)
		r.overdue_amount = overdue_amount.get(r.name, 0)
		r.invoiced_due = invoiced.get(r.name, 0)
		r.open_orders = open_orders.get(r.name, 0)
		r.last_order = last_order.get(r.name)
		r.balance = flt(balances.get(r.name)) if balances is not None else None
	return rows


def _primary(doctype, customer, field):
	name = frappe.db.get_value("Customer", customer, field)
	if name:
		return frappe.get_doc(doctype, name)
	linked = frappe.get_all("Dynamic Link", {"link_doctype": "Customer", "link_name": customer, "parenttype": doctype}, pluck="parent", limit=1)
	return frappe.get_doc(doctype, linked[0]) if linked else None


def _contact_person(doc):
	"""For a company, the primary contact's name when it differs from the company name."""
	if doc.customer_type != "Company" or not doc.customer_primary_contact:
		return ""
	full = " ".join(filter(None, frappe.db.get_value("Contact", doc.customer_primary_contact, ["first_name", "last_name"]) or []))
	return "" if full.strip() == doc.customer_name else full.strip()


def _address_parts(customer):
	addr = _primary("Address", customer, "customer_primary_address")
	return (addr.address_line1, addr.city if addr.city != "—" else "") if addr else ("", "")


@frappe.whitelist()
def customer_profile(name):
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("read")
	address, city = _address_parts(name)
	return {"name": doc.name, "customer_name": doc.customer_name, "customer_type": doc.customer_type,
		"relation": _relation(doc.customer_group), "contact_person": _contact_person(doc),
		"mobile_no": doc.mobile_no or "", "email_id": doc.email_id or "", "tax_id": doc.tax_id or "",
		"address": address, "city": city, "notes": doc.customer_details or ""}


_PHONE_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def _customer_identity_errors(name, phone):
	errors = {}
	if not isinstance(name, str) or not name.strip():
		errors["customer_name"] = _("اكتب اسم العميل")
	number = phone.strip().translate(_PHONE_DIGITS) if isinstance(phone, str) else ""
	digits = re.sub(r"[^0-9]", "", number).removeprefix("00")
	if not re.fullmatch(r"\+?[0-9 ()-]+", number) or not 8 <= len(digits) <= 15:
		errors["mobile_no"] = _("أدخل رقم هاتف صالحًا للتواصل")
	return errors


def _customer_kind(data, doc):
	"""Person or company is never asked: a customer with a legal number (RC, NIF, NIS, AI) is a company.
	Otherwise what the caller states, then what the card already says, then a person."""
	if any((data.get(k) or "").strip() for k in ("tax_id", "rc", "nis", "ai")):
		return "Company"
	stated = data.get("customer_type")
	return stated if stated in ("Individual", "Company") else (None if doc.is_new() else doc.customer_type) or "Individual"


def _new_customer(new):
	"""The customer typed inside an order or a quote: a final client unless مناولة was chosen."""
	return _save_customer({"customer_name": new.get("name"), "mobile_no": new.get("phone"), "relation": new.get("relation"),
		"customer_type": new.get("type")})


@frappe.whitelist(methods=["POST"])
def save_customer(data):
	_no_worker()
	return _save_customer(frappe.parse_json(data))


def _save_customer(data, *, historical_import=False):
	"""Create or edit a customer. Phone/email live on the primary Contact, the address on the primary Address,
	as in ERPNext itself, so Desk, print formats and documents stay consistent."""
	errors = _customer_identity_errors(data.get("customer_name"), data.get("mobile_no"))
	if historical_import:
		errors.pop("mobile_no", None)
	email = (data.get("email_id") or "").strip()
	if email and not frappe.utils.validate_email_address(email):
		errors["email_id"] = _("البريد الإلكتروني غير صالح")
	if errors:
		frappe.local.response["errors"] = errors
		frappe.throw(_("راجع الحقول المشار إليها"), title=_("بيانات ناقصة"))
	phone = (data.get("mobile_no") or "").strip().translate(_PHONE_DIGITS)
	if data.get("name"):
		doc = frappe.get_doc("Customer", data["name"])
		doc.check_permission("write")
	else:
		if not _can("Customer", "create"):
			frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
		doc = frappe.new_doc("Customer")
	doc.customer_name = data["customer_name"].strip()
	doc.customer_type = _customer_kind(data, doc)
	if doc.is_new() or data.get("relation"):
		doc.customer_group = _group(data.get("relation"))
	doc.default_price_list = _price_list("Company" if _relation(doc.customer_group) == "subcontract" else "Individual")
	doc.tax_id = (data.get("tax_id") or "").strip() or None
	doc.customer_details = (data.get("notes") or "").strip() or None
	doc.save()

	contact = _primary("Contact", doc.name, "customer_primary_contact")
	person = (data.get("contact_person") or "").strip() if doc.customer_type == "Company" else ""
	if phone or email or contact or person:
		if not contact:
			contact = frappe.new_doc("Contact")
			contact.first_name = doc.customer_name
			contact.append("links", {"link_doctype": "Customer", "link_name": doc.name})
		contact.first_name, contact.last_name = person or doc.customer_name, None
		contact.phone_nos = [r for r in contact.phone_nos if not r.is_primary_mobile_no]
		if phone:
			contact.append("phone_nos", {"phone": phone, "is_primary_mobile_no": 1})
		contact.email_ids = [r for r in contact.email_ids if not r.is_primary]
		if email:
			contact.append("email_ids", {"email_id": email, "is_primary": 1})
		contact.save()
		doc.db_set({"customer_primary_contact": contact.name, "mobile_no": phone or None, "email_id": email or None})

	line = (data.get("address") or "").strip()
	addr = _primary("Address", doc.name, "customer_primary_address")
	if line or addr:
		if not addr:
			addr = frappe.new_doc("Address")
			addr.address_title = doc.customer_name
			addr.address_type = "Billing"
			addr.country = frappe.db.get_value("Company", _company(), "country") or "Algeria"
			addr.append("links", {"link_doctype": "Customer", "link_name": doc.name})
		addr.address_line1 = line or addr.address_line1
		addr.city = (data.get("city") or "").strip() or addr.city or "—"
		addr.save()
		doc.db_set("customer_primary_address", addr.name)
	return doc.name


def _receipt_revision(customer):
	latest = frappe.db.sql("""select name, modified from `tabPayment Entry`
		where party_type='Customer' and party=%s and company=%s and docstatus=1
		order by creation desc, name desc limit 1""", (customer, _company()))
	return hashlib.sha256(str(latest).encode()).hexdigest()


@frappe.whitelist()
def customer(name):
	_no_worker()
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("read")
	company = _company()
	res = {
		"receipt_revision": _receipt_revision(name),
		"name": doc.name, "customer_name": doc.customer_name, "mobile_no": doc.mobile_no, "email_id": doc.email_id,
		"customer_type": doc.customer_type, "tax_id": doc.tax_id, "notes": doc.customer_details,
		"relation": _relation(doc.customer_group), "contact_person": _contact_person(doc),
		"since": str(doc.creation)[:10],
		"last_payment": frappe.db.get_value("Payment Entry", {"party_type": "Customer", "party": name, "docstatus": 1, "payment_type": "Receive"}, "posting_date", order_by="posting_date desc"),
		"overdue_days": int(frappe.db.sql("""select coalesce(max(datediff(%(today)s, due_date)), 0) from `tabSales Invoice`
			where customer=%(name)s and docstatus=1 and outstanding_amount > 0 and due_date < %(today)s""", {"name": name, "today": nowdate()})[0][0] or 0),
		"can_edit": bool(frappe.has_permission("Customer", "write", doc)),
		**{k: v for k, v in zip(("address", "city"), _address_parts(name))},
		"orders": _order_rows({"customer": name, "docstatus": ["<", 2]}, limit=50) if _can("Sales Order") else [],
	}
	if _can("GL Entry"):
		cutoff = getdate(nowdate())
		res["balance"] = flt(frappe.db.sql("""select sum(debit-credit) from `tabGL Entry`
			where party_type='Customer' and party=%s and company=%s and is_cancelled=0 and posting_date<=%s""",
			(name, company, cutoff))[0][0])
		res["commercial"], _rows = _commercial_balance(name, company, cutoff, res["balance"])
		running = _order_rows({"customer": name, "docstatus": ["<", 2], "per_billed": ["<", 100], "status": ["!=", "Closed"]}, limit=0)
		res["running_left"] = flt(sum(_left_to_invoice(running).values()), 2) if running else 0
		from atelier import payments

		res["credit"] = payments._position("Customer", name)
		res["outstanding"] = flt(frappe.db.sql(
			"select sum(outstanding_amount) from `tabSales Invoice` where customer=%s and docstatus=1", name)[0][0])
		res["invoiced"] = flt(frappe.db.sql(
			"select sum(grand_total) from `tabSales Invoice` where customer=%s and docstatus=1", name)[0][0])
		res["received"] = flt(frappe.db.sql(
			"""select sum(paid_amount) from `tabPayment Entry` where party_type='Customer' and party=%s
			and docstatus=1 and payment_type='Receive'""", name)[0][0])
		entries = frappe.get_list(
			"GL Entry",
			filters={"party_type": "Customer", "party": name, "is_cancelled": 0, "company": company},
			fields=["posting_date", "voucher_type", "voucher_no", "debit", "credit", "against_voucher", "remarks"],
			order_by="posting_date asc, creation asc", limit=0,
		)
		running = 0
		for e in entries:
			running += flt(e.debit) - flt(e.credit)
			e.balance = running
		res["ledger"] = list(reversed(entries))
	res["documents"] = _documents(name)
	res["files"] = _files(name, res)
	return res


def _documents(customer):
	docs = []
	for dt, date_field, amount in (
		("Quotation", "transaction_date", "grand_total"),
		("Sales Invoice", "posting_date", "grand_total"),
		("Delivery Note", "posting_date", "grand_total"),
		("Payment Entry", "posting_date", "paid_amount"),
	):
		if not _can(dt):
			continue
		party = {"Quotation": "party_name", "Payment Entry": "party"}.get(dt, "customer")
		filters = {party: customer, "docstatus": ["<", 2], "company": _company()}
		if dt == "Payment Entry":
			filters["party_type"] = "Customer"
		fields = ["name", f"{date_field} as date", f"{amount} as amount", "docstatus"]
		if dt in ("Sales Invoice", "Delivery Note"):
			fields.append("is_return")
		if dt == "Payment Entry":
			fields.append("payment_type")
		for d in frappe.get_list(dt, filters=filters, fields=fields, order_by=f"{date_field} desc, creation desc", limit=50):
			d.doctype = dt
			docs.append(d)
	docs.sort(key=lambda d: str(d.date), reverse=True)
	return docs


def _files(customer, res):
	attached = [("Customer", customer)]
	attached += [("Sales Order", o.name) for o in res.get("orders", [])]
	attached += [(d.doctype, d.name) for d in res.get("documents", [])]
	if not attached:
		return []
	files = []
	by_dt = {}
	for dt, dn in attached:
		by_dt.setdefault(dt, []).append(dn)
	for dt, names in by_dt.items():
		query = {
			"filters": {"attached_to_doctype": dt, "attached_to_name": ["in", names], "is_folder": 0},
			"fields": ["name", "file_name", "file_url", "file_size", "is_private", "attached_to_doctype", "attached_to_name", "creation"],
			"order_by": "creation desc",
			"limit": 200,
		}
		try:
			batch = frappe.get_list("File", **query)
		except UnicodeDecodeError:
			from frappe.model.meta import clear_meta_cache

			# The File permission query reads cached metadata for the user's readable DocTypes.
			clear_meta_cache()
			batch = frappe.get_list("File", **query)
		files.extend(batch)
	files.sort(key=lambda f: str(f.creation), reverse=True)
	return files


# ---------------------------------------------------------------- order


@frappe.whitelist()
def order(name):
	_no_worker()
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	row = _order_rows({"name": name}, limit=1)[0]
	row["items"] = [
		{"row": i.name, "item_code": i.item_code, "item_name": i.item_name, "description": i.description, "qty": i.qty, "uom": i.uom,
			"delivered_qty": i.delivered_qty,
			"rate": None if i.atelier_price_pending else i.rate, "amount": None if i.atelier_price_pending else i.amount}
		for i in so.items
	]
	row["project"] = so.project
	row["steps"] = production.steps_for_view(so.project)
	row["tags"] = [x for x in (so.get("_user_tags") or "").split(",") if x]
	img = frappe.get_all("File", {"attached_to_doctype": "Sales Order", "attached_to_name": name, "is_folder": 0},
		["file_url", "file_name"], order_by="creation desc")
	row["image"] = next((f.file_url for f in img if (f.file_name or "").lower().rsplit(".", 1)[-1] in ("png", "jpg", "jpeg", "webp", "gif")), None)
	row["docs"] = _order_docs(so)
	row["outstanding"] = sum(flt(d.get("outstanding_amount")) for d in row["docs"] if d["doctype"] == "Sales Invoice")
	row["print_format"] = PRINT_FORMAT
	row["can"] = {"edit": bool(so.has_permission("write")), "submit": bool(so.has_permission("submit")),
		"deliver": _may_deliver(), "invoice": _may_deliver(), "payment": _can("Payment Entry", "create")}
	if _can("Cost Estimate"):
		row["estimate"] = frappe.get_all("Cost Estimate", {"sales_order": name},
			["name", "total_cost", "missing_count", "estimated_margin", "pricing_status"], limit=1)
	return row


@frappe.whitelist(methods=["POST"])
def set_stage(name, stage):
	if stage not in STAGES:
		frappe.throw(_("مرحلة غير معروفة"))
	so = frappe.get_doc("Sales Order", name)
	so.check_permission("write")
	so.db_set("atelier_stage", stage)  # allowed on submitted orders: execution stage is not accounting data
	return stage


@frappe.whitelist(methods=["POST"])
def create_order(data):
	"""Customer → (Project, Sales Order, Cost Estimate) → optional advance. One request, one transaction."""
	return _create_order(frappe.parse_json(data))


def _require_order_creation():
	_no_worker()
	if not _can("Sales Order", "create"):
		frappe.throw(_("لا تملك صلاحية إنشاء طلب."), frappe.PermissionError)


def _create_order(data, *, with_montage=False):
	_require_order_creation()
	company = _company()
	errors = {}

	customer = data.get("customer")
	new_customer = data.get("new_customer") or {}
	if not customer:
		errors.update(_customer_identity_errors(new_customer.get("name"), new_customer.get("phone")))
	if not (data.get("subject") or "").strip():
		errors["subject"] = _("اكتب موضوع الطلب")
	if data.get("delivery_date") and getdate(data["delivery_date"]) < getdate(nowdate()):
		errors["delivery_date"] = _("موعد التسليم في الماضي")
	items = [i for i in data.get("items") or [] if i.get("item_code")]
	if not items:
		errors["items"] = _("أضف بندًا واحدًا على الأقل")
	for idx, i in enumerate(items):
		if flt(i.get("qty")) <= 0:
			errors[f"items.{idx}.qty"] = _("الكمية يجب أن تكون أكبر من صفر")
		if _amount(i.get("rate"), optional=True) < 0:
			errors[f"items.{idx}.rate"] = _("السعر لا يكون سالبًا")
	advance = data.get("advance") or {}
	advance_amount = _amount(advance.get("amount"), optional=True)
	if advance_amount < 0:
		errors["advance"] = _("مبلغ التسبيق لا يكون سالبًا")
	if advance_amount > 0 and not _payment_mode_enabled(advance.get("mode_of_payment")):
		errors["advance_mode"] = _("اختر طريقة دفع مفعّلة")
	if errors:
		frappe.local.response["errors"] = errors
		frappe.throw(_("راجع الحقول المشار إليها"), title=_("بيانات ناقصة"))

	if not customer:
		customer = _new_customer(new_customer)

	subject = data["subject"].strip()
	# the same job for the same customer again (a repeat order) is normal: number the project name, never refuse
	base = f"{subject} — {customer}"[:130]
	pname, n = base, 1
	while frappe.db.exists("Project", {"project_name": pname}):
		n += 1
		pname = f"{base} ({n})"
	project = frappe.get_doc({
		"doctype": "Project", "project_name": pname, "company": company, "customer": customer,
		"expected_end_date": data.get("delivery_date") or None,
	}).insert().name

	so = frappe.get_doc({
		"doctype": "Sales Order", "customer": customer, "company": company, "project": project,
		"selling_price_list": _price_list(_price_kind(customer)),
		"transaction_date": nowdate(), "delivery_date": data.get("delivery_date") or None,
		"atelier_subject": subject, "atelier_stage": STAGES[0],
		"items": [
			{
				"item_code": i["item_code"], "qty": flt(i["qty"]), "delivery_date": data.get("delivery_date") or None,
				**({"description": i["description"]} if i.get("description") else {}),
				"rate": 0 if i.get("rate") in (None, "") else flt(i["rate"]),
				"atelier_price_pending": 1 if i.get("rate") in (None, "") else 0,
				**{k: i[k] for k in ("atelier_unit", "atelier_width", "atelier_height", "atelier_length", "atelier_pieces", "atelier_size", "atelier_category", "atelier_material", "atelier_per_sheet", "atelier_way", "atelier_additions") if i.get(k) is not None},
				**({"atelier_stock_role": i["atelier_stock_role"]} if with_montage and i.get("atelier_stock_role") else {}),
				**({"atelier_montage": i["atelier_montage"]} if with_montage and i.get("atelier_montage") else {}),
			}
			for i in items
		],
	})
	from atelier import simple
	simple.apply_tva(so)
	so.insert()
	if not data.get("no_steps"):
		production.create_default_steps(so)
	price_pending = any(i.atelier_price_pending for i in so.items)
	if not price_pending and data.get("confirm", True):
		so.submit()

	estimate = None
	costs = [c for c in data.get("costs") or [] if c.get("cost_type")]
	if costs and _can("Cost Estimate", "create"):
		estimate = frappe.get_doc({
			"doctype": "Cost Estimate", "customer": customer, "company": company, "project": project,
			"sales_order": so.name, "title": subject, "qty": 1, "waste_percent": flt(data.get("waste_percent")),
			"selling_price": None if price_pending else so.net_total,
			"lines": [
				{"cost_type": c["cost_type"], "item": c.get("item") or None, "description": c.get("description"),
					"qty": flt(c.get("qty")) or 1, "rate": None if c.get("rate") in (None, "") else flt(c["rate"]),
					"zero_confirmed": cint(c.get("zero_confirmed")),
					"rate_source": c.get("rate_source") or ("Saisie manuelle" if c.get("rate") not in (None, "") else None)}
				for c in costs
			],
		}).insert().name

	payment = None
	if so.docstatus == 1 and advance_amount > flt(so.grand_total) + 0.005:
		frappe.throw(_("التسبيق ({0}) أكبر من مبلغ الطلب ({1})").format(
			frappe.format_value(advance_amount, {"fieldtype": "Currency"}), frappe.format_value(flt(so.grand_total), {"fieldtype": "Currency"})))
	if advance_amount > 0:
		payment = _as_cashier(lambda: _receive(customer, advance_amount, advance["mode_of_payment"], so if so.docstatus == 1 else None, so.name))

	return {"customer": customer, "project": project, "sales_order": so.name, "submitted": so.docstatus == 1,
		"price_pending": price_pending, "estimate": estimate, "payment": payment}


def simple_lists():
	from atelier import simple

	return simple.lists()


def simple_units():
	from atelier import simple

	return simple.units()


def _stored_list(key):
	try:
		return json.loads(frappe.db.get_default(key) or "[]")
	except ValueError:
		return []


def all_modes():
	"""The workshop's payment methods: the built-in list until it customizes them."""
	stored = _stored_list("atelier_modes")
	return [(m["value"], m["label"]) for m in stored] if stored else list(MODES)


def _enabled_payment_modes():
	return [(v, label) for v, label in all_modes() if frappe.db.get_value("Mode of Payment", v, "enabled")]


def _payment_mode_enabled(mode):
	return isinstance(mode, str) and mode in dict(_enabled_payment_modes())


def _require_payment_mode(mode):
	if not _payment_mode_enabled(mode):
		frappe.throw(_("اختر طريقة دفع مفعّلة"))


def mode_funds(company):
	linked = frappe.get_all("Mode of Payment Account", filters={"company": company, "parent": ["in", [m[0] for m in all_modes()]]}, pluck="default_account")
	from atelier.cashbox import all_boxes

	funds = set(linked) | {a for a in _stored_list("atelier_funds") if frappe.db.exists("Account", a)} | set(all_boxes())
	return {a for a in funds if not frappe.db.get_value("Account", a, "disabled")}


def _cash_account(mode, company):
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

	try:
		return get_bank_cash_account(mode, company).get("account")
	except Exception:
		return frappe.db.get_value("Company", company, "default_cash_account")


def _in_account(mode, company):
	"""Cash a seller collects goes to the seller's own box until the manager confirms the handover (see cashbox)."""
	acc = _cash_account(mode, company)
	if acc and frappe.db.get_value("Account", acc, "account_type") == "Cash":
		from atelier.cashbox import cash_to

		box = cash_to(frappe.flags.get("atelier_seller") or frappe.session.user)
		if box:
			return box
	return acc


def _receive(customer, amount, mode, sales_order=None, order_name=None, *, posting_date=None, account=None):
	company = _company()
	account = account or _in_account(mode, company)
	if sales_order:
		from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

		pe = get_payment_entry("Sales Order", sales_order.name, party_amount=amount, bank_account=account)
	else:
		from erpnext.accounts.party import get_party_account

		# Order not confirmed yet (prices pending): keep the money as an unallocated customer advance.
		pe = frappe.get_doc({
			"doctype": "Payment Entry", "payment_type": "Receive", "company": company,
			"party_type": "Customer", "party": customer,
			"paid_from": get_party_account("Customer", customer, company), "paid_to": account,
			"paid_amount": amount, "received_amount": amount,
		})
	pe.mode_of_payment = mode
	pe.posting_date = posting_date or nowdate()
	pe.reference_no = pe.reference_no or "—"
	pe.reference_date = nowdate()
	pe.remarks = _("تسبيق")
	# the order this advance belongs to, even when it is not confirmed yet (see invoice_order)
	pe.atelier_order = sales_order.name if sales_order else order_name
	pe.insert()
	pe.submit()
	return pe.name


_WAIVER_MARK = "تنازل عن باقي الطلب (دج) · "


def _can_settle_receipt():
	return frappe.session.user == "Administrator" or bool({"System Manager", "Accounts Manager"}.intersection(frappe.get_roles()))


def _require_waiver_admin():
	if not _can_settle_receipt():
		frappe.throw(_("التنازل للمسؤول فقط"), frappe.PermissionError)


def _set_receipt_discount(so, value):
	"""Only change the standard discount on a locked, unfulfilled order."""
	if so.status in ("Closed", "On Hold", "Completed") or so.per_delivered or so.per_billed or any(
		d["doctype"] in ("Delivery Note", "Sales Invoice") for d in _order_docs(so)
	):
		frappe.throw(_("تتطلب الطلبات المسلّمة أو المفوترة تسوية مستقلة."))
	target = round(so.grand_total + so.discount_amount - value, 2)
	so.apply_discount_on = "Grand Total"
	so.discount_amount = value
	so.flags.ignore_validate_update_after_submit = True
	so.calculate_taxes_and_totals()
	so.save()
	so.reload()
	if abs(so.grand_total - target) > 0.005:
		frappe.throw(_("لم يتطابق إجمالي الطلب مع التنازل. لم تسجل العملية."))
	_sync_estimate(so)


def reverse_receipt_discount(pe):
	if not pe.atelier_order or _WAIVER_MARK not in (pe.remarks or ""):
		return
	_require_waiver_admin()
	so = _so_for(pe.atelier_order)
	value = flt(pe.remarks.rsplit(_WAIVER_MARK, 1)[-1])
	if value <= 0 or abs(so.discount_amount - value) > 0.005:
		frappe.throw(_("تغيّر خصم الطلب، راجع التسوية قبل الإلغاء."))
	_set_receipt_discount(so, 0)
	so.add_comment("Comment", _("عكس التنازل المرتبط بالدفعة {0}").format(pe.name))


@frappe.whitelist(methods=["POST"])
def record_payment(customer, amount, mode_of_payment, sales_order=None, reference_no=None, reference_date=None, request_id=None, expected_balance=None, receipt_revision=None, waive_amount=0):
	"""Record a receipt; retries of the same attempt return its existing voucher."""
	from atelier.simple import app_role

	waiver = _amount(waive_amount) if waive_amount else 0
	if waiver:
		_require_waiver_admin()
		if waiver <= 0 or not sales_order or expected_balance is None or not request_id:
			frappe.throw(_("راجع مبلغ التنازل والطلب المرتبط."))
	_require_payment_mode(mode_of_payment)
	amount = _amount(amount)
	if mode_of_payment == "Cheque" and (not (reference_no or "").strip() or not reference_date):
		frappe.throw(_("أدخل رقم الصك وتاريخه"))
	can_create = _can("Payment Entry", "create")
	if not can_create:
		if app_role() != "sales":
			frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
		if sales_order:
			frappe.get_doc("Sales Order", sales_order).check_permission("read")
	key = fingerprint = None
	if request_id:
		if not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{16,64}", request_id):
			frappe.throw(_("معرّف محاولة التحصيل غير صالح."))
		company = _company()
		key = hashlib.sha256(f"{company}:{request_id}".encode()).hexdigest()
		fingerprint = hashlib.sha256(json.dumps([customer, amount, mode_of_payment, sales_order or "",
			(reference_no or "").strip(), str(reference_date or "")], ensure_ascii=False).encode()).hexdigest()
		if waiver:
			fingerprint = hashlib.sha256(f"{fingerprint}:waive:{waiver:.2f}:{expected_balance}".encode()).hexdigest()
		# The connection holds this lock until the request commits or rolls back and closes.
		if not frappe.flags.in_test:
			if not frappe.db.sql("select get_lock(%s, 20)", f"atelier-receipt-{key[:40]}")[0][0]:
				frappe.throw(_("التحصيل قيد التسجيل. أعد المحاولة من النافذة نفسها."))
			frappe.db.commit()
		existing = frappe.db.get_value("Payment Entry", {"atelier_receipt_key": key},
			["name", "atelier_receipt_input", "docstatus", "owner"], as_dict=True)
		if existing:
			if not can_create and existing.owner != frappe.session.user:
				frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
			if existing.atelier_receipt_input != fingerprint or existing.docstatus != 1:
				frappe.throw(_("استُخدمت محاولة التحصيل سابقًا. راجع الوصل أو افتح تحصيلًا جديدًا."))
			return existing.name

	if not sales_order and receipt_revision is not None:
		if not frappe.flags.in_test:
			scope = hashlib.sha256(f"{frappe.local.site}:{_company()}:{customer}".encode()).hexdigest()
			if not frappe.db.sql("select get_lock(%s, 20)", f"atelier-party-{scope[:40]}")[0][0]:
				frappe.throw(_("هناك تحصيل آخر لهذا العميل. أعد المحاولة بعد لحظة."))
			frappe.db.commit()
		if receipt_revision != _receipt_revision(customer):
			frappe.throw(_("تغيّرت دفعات العميل. لم تُسجّل الدفعة. راجع آخر وصل ثم أعد فتح النافذة."))

	def receive():
		if waiver:
			lock_order(sales_order)
			so = _so_for(sales_order)
			if so.customer != customer or so.company != _company() or so.docstatus != 1:
				frappe.throw(_("اختر طلبًا معتمدًا للعميل."))
			summary = _order_rows({"name": so.name}, limit=1)[0]
			left = round(so.grand_total - summary.paid, 2)
			target = round(left-amount,2)
			if so.per_billed < 99.999 and summary.invoice_due > amount:
				target = min(target,round(summary.invoice_due-amount,2))
			if abs(left - _amount(expected_balance)) > 0.005 or target != waiver:
				frappe.throw(_("تغيّر رصيد الطلب. راجع المبلغ قبل التنازل."))
		name = _with_ref(_record_payment(customer, amount, mode_of_payment, sales_order,
			order_locked=bool(waiver), expected_balance=expected_balance), reference_no, reference_date)
		if waiver:
			from atelier import settlements
			settlements.apply(so.reload(), name, waiver)
		if key:
			frappe.db.set_value("Payment Entry", name, {"atelier_receipt_key": key, "atelier_receipt_input": fingerprint},
				update_modified=False)
		return name

	return receive() if can_create else _as_cashier(receive)


def _as_cashier(fn):
	"""A seller takes money without the accounting role (same rule as record_payment): run it as Administrator,
	keep the seller as owner and send their cash to their own box."""
	from atelier.simple import app_role

	if _can("Payment Entry", "create"):
		return fn()
	if app_role() != "sales":
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	user = frappe.session.user
	frappe.flags.atelier_seller = user
	frappe.set_user("Administrator")
	try:
		name = fn()
		if name:
			frappe.db.set_value("Payment Entry", name, "owner", user, update_modified=False)
		return name
	finally:
		frappe.set_user(user)
		frappe.flags.atelier_seller = None


def _with_ref(name, reference_no=None, reference_date=None):
	"""A cheque keeps its number and date on the payment, so it can be followed until the bank collects it."""
	if name and (reference_no or reference_date):
		frappe.db.set_value("Payment Entry", name, {"reference_no": (reference_no or "—").strip()[:140], "reference_date": reference_date or nowdate()},
			update_modified=False)
	return name


def _document_quantities(qtys):
	"""Validate every row before a partial delivery or credit note is posted."""
	rows = frappe.parse_json(qtys)
	message = _("أدخل كمية صحيحة غير سالبة لكل بند")
	if not isinstance(rows, dict):
		frappe.throw(message)
	selected = {}
	for row, value in rows.items():
		try:
			number = float(value)
		except (ValueError, TypeError, OverflowError):
			frappe.throw(message)
		if isinstance(value, bool) or not math.isfinite(number) or number < 0:
			frappe.throw(message)
		if number > 0:
			selected[row] = number
	return selected


def _check_remaining(info, qtys, expected):
	if expected is None:
		return
	rows = frappe.parse_json(expected)
	if not isinstance(rows, dict) or any(k not in info or k not in rows or abs(_amount(rows[k]) - info[k]["left"]) > 0.000001 for k in qtys):
		frappe.throw(_("تغيّرت الكمية المتبقية. لم تُسجّل العملية. أعد فتح النافذة وراجع الكميات."))


def lock_order(name):
	"""Two people (or a double click) acting on the same order at once: the second waits for the first, then sees
	what it did. A row lock for the rest of the request."""
	if not name:
		return
	if frappe.flags.in_test:  # tests share one transaction: a row lock is enough there
		frappe.db.sql("select name from `tabSales Order` where name=%s for update", name)
		return
	# a named lock held by this connection until the request ends, then a fresh view of the data: without the
	# commit, the second request would keep reading the order as it was before the first one finished
	if not frappe.db.sql("select get_lock(%s, 20)", f"atelier-order-{name}")[0][0]:
		frappe.throw(_("شخص آخر يعدّل هذا الطلب الآن. أعد المحاولة بعد لحظة."))
	frappe.db.commit()


def _record_payment(customer, amount, mode_of_payment, sales_order=None, *, order_locked=False, posting_date=None, account=None, expected_balance=None):
	if flt(amount) <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if not order_locked:
		lock_order(sales_order)
	so = frappe.get_doc("Sales Order", sales_order) if sales_order else None
	if so and (so.customer != customer or so.company != _company() or so.docstatus == 2):
		frappe.throw(_("اختر طلبًا صالحًا يخص هذا العميل"))
	if so and so.docstatus == 1:
		row = _order_rows({"name": so.name}, limit=1)
		left = flt(so.grand_total) - flt(row[0].paid if row else 0)
		if expected_balance is not None and abs(left - _amount(expected_balance)) > 0.005:
			frappe.throw(_("تغيّر رصيد الطلب. لم تُسجّل الدفعة. أعد فتح التحصيل وراجع المبلغ المتبقي."))
		if flt(amount) > left + 0.005:
			frappe.throw(_("المبلغ أكبر من الباقي على هذا الطلب ({0}). إن كان العميل يدفع مسبقًا لطلب آخر، سجّلها من ملفه دون ربطها بطلب.").format(
				frappe.format_value(max(0, left), {"fieldtype": "Currency"})))
		unpaid = [d for d in _order_docs(so) if d["doctype"] == "Sales Invoice" and flt(d["outstanding_amount"]) > 0]
		if unpaid:
			# an order delivered in parts has one invoice per delivery: the payment settles them oldest first
			receipt = _receive_invoices([d["name"] for d in unpaid], amount, mode_of_payment, posting_date=posting_date, account=account, order=so)
			frappe.db.set_value("Payment Entry",receipt,"atelier_order",so.name,update_modified=False)
			return receipt
	return _receive(customer, amount, mode_of_payment, so if so and so.docstatus == 1 else None, sales_order,
		posting_date=posting_date, account=account)


def _receive_invoices(invoices, amount, mode, *, posting_date=None, account=None, order=None):
	"""One payment over several invoices of the same customer, oldest first; what is beyond them stays unallocated."""
	if len(invoices) == 1 and not order:
		return _receive_invoice(invoices[0], amount, mode, posting_date=posting_date, account=account)
	from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

	pe = get_payment_entry("Sales Invoice", invoices[0], party_amount=amount, bank_account=account or _in_account(mode, _company()))
	pe.mode_of_payment = mode
	pe.set("references", [])
	left = flt(amount)
	for inv in invoices:
		out = flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount"))
		take = min(left, out)
		if take <= 0.005:
			break
		pe.append("references", {"reference_doctype": "Sales Invoice", "reference_name": inv, "total_amount": flt(frappe.db.get_value("Sales Invoice", inv, "grand_total")),
			"outstanding_amount": out, "allocated_amount": take})
		left = round(left-take,2)
	if order and left > 0.005:
		pe.append("references", {"reference_doctype":"Sales Order", "reference_name":order.name,
			"total_amount":order.grand_total, "outstanding_amount":order.grand_total-order.advance_paid, "allocated_amount":left})
	pe.paid_amount = pe.received_amount = flt(amount)
	if hasattr(pe, "set_amounts"):
		pe.set_amounts()
	pe.posting_date = posting_date or nowdate()
	pe.reference_no = pe.reference_no or "—"
	pe.reference_date = nowdate()
	pe.insert()
	pe.submit()
	return pe.name


def _receive_invoice(invoice, amount, mode, *, posting_date=None, account=None):
	from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry

	pe = get_payment_entry("Sales Invoice", invoice, party_amount=amount, bank_account=account or _in_account(mode, _company()))
	pe.mode_of_payment = mode
	pe.posting_date = posting_date or nowdate()
	pe.reference_no = pe.reference_no or "—"
	pe.reference_date = nowdate()
	pe.insert()
	pe.submit()
	return pe.name


# ---------------------------------------------------------------- sections (money, stock, machines, reports)


def _require(doctype):
	if not _can(doctype):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


@frappe.whitelist()
def money():
	"""Cash/bank balances, recent receipts/payments and expenses — all read from the ledger."""
	_require("GL Entry")
	company = _company()
	accounts = frappe.db.sql(
		"""select acc.name, acc.account_name, acc.account_type, coalesce(sum(gle.debit - gle.credit), 0) balance
		from `tabAccount` acc left join `tabGL Entry` gle on gle.account = acc.name and gle.is_cancelled = 0
		where acc.company=%s and acc.is_group=0 and acc.account_type in ('Cash','Bank')
		group by acc.name order by acc.account_type, acc.account_name""",
		company, as_dict=True,
	)
	payments = frappe.get_list(
		"Payment Entry", filters={"docstatus": 1, "company": company},
		fields=["name", "posting_date", "payment_type", "party_type", "party", "party_name", "paid_amount", "mode_of_payment", "unallocated_amount"],
		order_by="posting_date desc, creation desc", limit=30,
	)
	expenses = frappe.db.sql(
		"""select gle.voucher_type, gle.voucher_no, gle.posting_date, acc.account_name, gle.project,
		sum(gle.debit - gle.credit) amount, max(gle.remarks) remarks
		from `tabGL Entry` gle join `tabAccount` acc on acc.name = gle.account
		where gle.company=%s and gle.is_cancelled=0 and acc.root_type='Expense'
		group by gle.voucher_no, gle.account order by gle.posting_date desc, gle.creation desc limit 30""",
		company, as_dict=True,
	)
	return {"summary": _money(), "accounts": accounts, "payments": payments, "expenses": expenses}


@frappe.whitelist()
def stock(workshop=0):
	"""Stock items with quantity per warehouse, value, reserved quantity and low-stock flag."""
	_require("Bin")
	from atelier.materials import store_for
	store = store_for(_company())
	scoped = str(workshop) == "1"
	if scoped and not store:
		frappe.throw(_("لم يتم تحديد مخزن الورشة"))
	rows = frappe.db.sql(
		"""select item.item_code, item.item_name, item.item_group, item.stock_uom, item.safety_stock,
		bin.warehouse, bin.actual_qty, bin.reserved_qty, bin.stock_value
		from `tabItem` item left join `tabBin` bin on bin.item_code = item.name and (%s=0 or bin.warehouse=%s)
		where item.is_stock_item=1 and item.disabled=0 order by item.item_group, item.item_name""",
		(int(scoped), store), as_dict=True,
	)
	items = {}
	for r in rows:
		it = items.setdefault(r.item_code, {"item_code": r.item_code, "item_name": r.item_name, "group": r.item_group,
			"uom": r.stock_uom, "safety_stock": flt(r.safety_stock), "qty": 0, "reserved": 0, "value": 0, "available": 0, "warehouses": []})
		if r.warehouse == store:
			it["available"] = max(0, flt(r.actual_qty) - max(0, flt(r.reserved_qty)))
		if r.warehouse:
			it["qty"] += flt(r.actual_qty); it["reserved"] += flt(r.reserved_qty); it["value"] += flt(r.stock_value)
			it["warehouses"].append({"warehouse": r.warehouse, "qty": flt(r.actual_qty)})
	extra = [f for f in ("atelier_family", "atelier_packs") if frappe.db.has_column("Item", f)]
	units = {r.name: r for r in frappe.get_all("Item", filters={"name": ["in", list(items) or [""]]}, fields=["name", *extra])} if extra else {}
	from atelier.materials import doubtful_limits
	doubtful = doubtful_limits(_company(), list(items))
	for it in items.values():
		# the minimum it is judged by: the recorded one, unless that one still waits for a decision
		it["limit"] = doubtful.get(it["item_code"], it["safety_stock"])
		it["low"] = bool(it["limit"]) and it["qty"] < it["limit"]
		u = units.get(it["item_code"]) or {}
		it["family"] = u.get("atelier_family") or ""
		from atelier.materials import material_cfg
		it["cfg"] = material_cfg(u.get("atelier_packs"))
	moved = {r[0] for r in frappe.db.sql("select distinct item_code from `tabStock Ledger Entry` where is_cancelled=0 and item_code in %s", [list(items) or [""]])}
	for it in items.values():
		it["has_moves"] = it["item_code"] in moved
	moves = frappe.get_list(
		"Stock Ledger Entry", filters={"is_cancelled": 0, **({"warehouse": store} if scoped else {})},
		fields=["posting_date", "item_code", "warehouse", "actual_qty", "voucher_type", "voucher_no", "stock_value_difference"],
		order_by="posting_date desc, creation desc", limit=20,
	)
	names = {i["item_code"]: i["item_name"] for i in items.values()}
	# an issue made for an order carries that order's project: show the order next to the move
	entries = list({m.voucher_no for m in moves if m.voucher_type == "Stock Entry"}) or [""]
	projects = dict(frappe.db.sql("select name, project from `tabStock Entry` where name in %s", [entries]))
	orders = {r.project: r for r in frappe.get_all("Sales Order", filters={"project": ["in", [p for p in projects.values() if p] or [""]]},
		fields=["name", "project", "atelier_subject"])}
	for m in moves:
		m.item_name = names.get(m.item_code, m.item_code)
		so = orders.get(projects.get(m.voucher_no)) if m.voucher_type == "Stock Entry" else None
		m.order, m.order_title = (so.name, so.atelier_subject or so.name) if so else (None, None)
	can_value = _can("GL Entry")
	if not can_value:
		# quantities only: no value from which a unit price could be worked out (value ÷ qty)
		for it in items.values():
			it.pop("value", None)
		for m in moves:
			m.pop("stock_value_difference", None)
	from atelier.materials import usage
	can_buy = _can("Purchase Invoice", "create")
	use = usage(store, list(items))
	for code, it in items.items():
		u = use.get(code) or {}
		it["daily"], it["month_used"] = flt(u.get("daily")), flt(u.get("month_used"))
		it["counted"] = max(it["cfg"]["checked"], u.get("counted") or "")
		if can_value:
			it["month_cost"] = flt(u.get("month_cost"))
		if can_buy:
			it["supplier"], it["supplier_name"] = u.get("supplier"), u.get("supplier_name")
			if can_value:
				it["last_rate"] = u.get("last_rate")
	sales = {}
	if can_value:
		# what each material was bought for; who may set prices also sees what to sell it for
		from atelier.stock_cost import purchases, sale_rates
		from atelier.simple import app_role
		paid, known = purchases(_company(), list(items)), sale_rates(_company(), list(items))
		for code, it in items.items():
			last = paid.get(code)
			if last or known.get(code):
				it["buy"] = {**last, "from": "purchase"} if last else {"rate": known[code], "from": "value" if it["value"] > 0 else "written"}
		if app_role() == "manager":
			from atelier import calculator, materials
			rows = materials.stock_sales(list(items), known)
			for code, it in items.items():
				it["sell"] = rows.get(code)
			sales = {"overhead": calculator.overhead(), "target": materials.target_margin()}
	from atelier.studio_production import presses
	ink_presses = [{"id": p["id"], "name": p["name"], "kind": p["kind"], "width_mm": p["width_mm"]} for p in presses(_company()) if not p.get("archived")]
	# Latest submitted installation per press and ink colour. No stock or cost mutation.
	if ink_presses and frappe.db.has_column("Stock Entry", "atelier_issue_reason"):
		active = {p["id"]: p["name"] for p in ink_presses}
		seen = set()
		for press, code, installed in frappe.db.sql("""
			select e.atelier_ink_press, d.item_code, max(e.creation) as installed
			from `tabStock Entry` e join `tabStock Entry Detail` d on d.parent=e.name
			where e.company=%s and e.docstatus=1 and e.stock_entry_type='Material Issue'
			and e.atelier_issue_reason='ink' group by e.atelier_ink_press,d.item_code
			order by installed desc""", _company()):
			item = items.get(code)
			if not item or item["family"] != "bottle" or press not in active:
				continue
			key = (press, item["cfg"]["color"].lower() or code)
			if key not in seen:
				item.setdefault("installed_on", {})[press] = active[press]
				seen.add(key)
	if frappe.db.has_column("Stock Entry", "atelier_test_length_m"):
		last = {r.press: r for r in frappe.db.sql("""select * from (
			select e.atelier_ink_press as press, d.item_code, e.atelier_test_length_m as length_m,
			e.atelier_printer_test as is_test, datediff(%(today)s,e.posting_date) as days,
			row_number() over(partition by e.atelier_ink_press,e.atelier_printer_test order by e.posting_date desc,e.creation desc) as n
			from `tabStock Entry` e join `tabStock Entry Detail` d on d.parent=e.name
			where e.company=%(company)s and e.docstatus=1 and e.atelier_ink_press!=''
			and (e.atelier_printer_test=1 or e.atelier_printed_area>0)) x where n=1 and is_test=1""", {"company": _company(), "today": nowdate()}, as_dict=True)}
		activity = dict(frappe.db.sql("""select atelier_ink_press,datediff(%(today)s,max(posting_date))
			from `tabStock Entry` where company=%(company)s and docstatus=1 and atelier_ink_press!=''
			and (atelier_printer_test=1 or atelier_printed_area>0) group by atelier_ink_press""", {"company": _company(), "today": nowdate()}))
		for press in ink_presses:
			press.update(last_test=last.get(press["id"]), idle=activity.get(press["id"]))
	return {"items": list(items.values()), "moves": moves, "can_value": can_value, "sales": sales, "ink_presses": ink_presses,
		"can_buy": can_buy, "can_issue": _can("Stock Entry", "create"),
		# «انتهت الرزمة / اللفّة» corrects the stock with a count: only for who may count
		"can_count": _can("Stock Reconciliation", "create"),
		"can_close": __import__("atelier.simple", fromlist=["app_role"]).app_role() == "manager"}


@frappe.whitelist()
def machines():
	"""Machines are ERPNext Assets; maintenance tasks come from Asset Maintenance when set up."""
	_require("Asset")
	assets = frappe.get_list(
		"Asset", filters={"docstatus": ["<", 2]},
		fields=["name", "asset_name", "item_name", "status", "location", "purchase_date", "gross_purchase_amount",
			"value_after_depreciation", "docstatus"],
		order_by="asset_name asc", limit=200,
	)
	tasks = []
	if frappe.db.exists("DocType", "Asset Maintenance Task") and _can("Asset Maintenance"):
		tasks = frappe.db.sql(
			"""select am.asset_name, t.maintenance_task, t.next_due_date, t.periodicity, t.maintenance_status
			from `tabAsset Maintenance Task` t join `tabAsset Maintenance` am on am.name = t.parent
			order by t.next_due_date asc limit 50""",
			as_dict=True,
		)
	repairs = []
	if _can("Asset Repair"):
		repairs = frappe.get_list("Asset Repair", fields=["name", "asset_name", "failure_date", "repair_status", "repair_cost"],
			order_by="failure_date desc", limit=20)
	return {"assets": assets, "tasks": tasks, "repairs": repairs}


# ---------------------------------------------------------------- expenses


@frappe.whitelist()
def expense_options():
	"""Expense accounts (most used first) and open orders an expense can be charged to."""
	if not _can("Journal Entry", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	company = _company()
	used = dict(frappe.db.sql(
		"""select gle.account, count(*) from `tabGL Entry` gle join `tabAccount` acc on acc.name = gle.account
		where gle.company=%s and gle.is_cancelled=0 and acc.root_type='Expense'
		and gle.voucher_type in ('Journal Entry', 'Purchase Invoice') group by gle.account""", company))
	filters = {"company": company, "root_type": "Expense", "is_group": 0, "disabled": 0}
	short = json.loads(frappe.db.get_default("atelier_expense_accounts") or "[]")  # the workshop's short list, see accounts_ar.py
	if short:
		filters["name"] = ["in", short]
	accounts = frappe.get_all("Account", filters=filters, fields=["name", "account_name", "account_number"], order_by="account_number asc")
	if short:
		accounts.sort(key=lambda a: short.index(a.name))
	for a in accounts:
		a.used = used.get(a.name, 0)
	orders = frappe.get_list("Sales Order", filters={"docstatus": ["<", 2], "project": ["is", "set"], "status": ["not in", ["Closed", "Completed"]]},
		fields=["name", "project", "atelier_subject", "customer_name"], order_by="creation desc", limit=100)
	return {"accounts": accounts, "orders": orders}


@frappe.whitelist(methods=["POST"])
def record_expense(account, amount, mode_of_payment, description, sales_order=None, posting_date=None):
	"""One Journal Entry: debit the expense (tagged with the order's project), credit cash/bank."""
	if not _can("Journal Entry", "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	_require_payment_mode(mode_of_payment)
	amount = _amount(amount)
	if amount <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if not (description or "").strip():
		frappe.throw(_("اكتب بيان المصروف"))
	company = _company()
	if frappe.db.get_value("Account", account, ["company", "root_type", "is_group"]) != (company, "Expense", 0):
		frappe.throw(_("اختر حساب مصروف صالحًا"))
	project = None
	if sales_order:
		so = frappe.get_doc("Sales Order", sales_order)
		so.check_permission("read")
		project = so.project
	paid_from = _cash_account(mode_of_payment, company)
	ensure_funds(paid_from, amount)
	is_bank = frappe.db.get_value("Account", paid_from, "account_type") == "Bank"
	cost_center = frappe.db.get_value("Company", company, "cost_center")
	date = posting_date or nowdate()
	je = frappe.get_doc({
		"doctype": "Journal Entry", "voucher_type": "Bank Entry" if is_bank else "Cash Entry", "company": company,
		"posting_date": date, "user_remark": description.strip(), "mode_of_payment": mode_of_payment,
		"cheque_no": "—" if is_bank else None, "cheque_date": date if is_bank else None,
		"accounts": [
			{"account": account, "debit_in_account_currency": amount, "project": project, "cost_center": cost_center},
			{"account": paid_from, "credit_in_account_currency": amount, "cost_center": cost_center},
		],
	})
	je.insert()
	je.submit()
	from atelier.expenses import track_cash
	track_cash(je, account, amount, description)
	return {"name": je.name, "project": project}


# ---------------------------------------------------------------- prices


@frappe.whitelist()
def prices():
	"""Sales items with their individual and company prices."""
	_require("Item Price")
	items = frappe.get_list("Item", filters={"disabled": 0, "is_sales_item": 1},
		fields=["item_code", "item_name", "item_group", "stock_uom", "atelier_category", "is_stock_item"], order_by="item_name asc", limit=1000)
	return {"items": _with_prices([i for i in items if i.item_code != "SRV-GENERAL"]), "lists": PRICE_LISTS.copy(),
		"can_edit": _can("Item Price", "write")}


@frappe.whitelist(methods=["POST"])
def set_item_category(item_code, category=None):
	if not _can("Item", "write"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	frappe.db.set_value("Item", item_code, "atelier_category", (category or "").strip()[:60] or None)
	return category


@frappe.whitelist(methods=["POST"])
def set_price(item_code, kind, rate=None):
	"""Create, change or (empty rate) remove one Item Price. Removing means the item is priced later for that type."""
	if not _can("Item Price", "write"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	if kind not in PRICE_LISTS:
		frappe.throw(_("نوع سعر غير معروف"))
	price_list = _price_list(kind)
	uom = frappe.db.get_value("Item", item_code, "stock_uom")
	if not uom:
		frappe.throw(_("الخدمة غير موجودة"))
	existing = frappe.get_all("Item Price", {"item_code": item_code, "price_list": price_list}, pluck="name")
	if rate in (None, ""):
		for name in existing:
			frappe.delete_doc("Item Price", name)
		return None
	if flt(rate) < 0:
		frappe.throw(_("السعر لا يكون سالبًا"))
	doc = frappe.get_doc("Item Price", existing[0]) if existing else frappe.get_doc(
		{"doctype": "Item Price", "item_code": item_code, "price_list": price_list, "uom": uom})
	doc.price_list_rate = flt(rate)
	doc.save()
	return doc.price_list_rate


# ---------------------------------------------------------------- order cycle: price → confirm → deliver → invoice → pay
# Every step creates or submits the standard ERPNext document from the order (make_delivery_note,
# make_sales_invoice, get_payment_entry), so stock, receivables and advances follow ERPNext's own rules.

PRINT_FORMAT = "الورشة — عربي"


def _so_for(name, ptype="write"):
	so = frappe.get_doc("Sales Order", name)
	so.check_permission(ptype)
	return so


def _sync_estimate(so):
	for ce in frappe.get_all("Cost Estimate", {"sales_order": so.name}, pluck="name"):
		doc = frappe.get_doc("Cost Estimate", ce)
		pending = any(i.atelier_price_pending for i in so.items)
		from atelier.settlements import net_reduction
		doc.selling_price = None if pending else flt(so.net_total)-net_reduction(so.name)
		doc.save()


@frappe.whitelist(methods=["POST"])
def price_order(name, rates):
	"""Set prices of lines still 'priced later' on a draft order. rates = {row name: rate}."""
	_no_worker()
	so = _so_for(name)
	rates = frappe.parse_json(rates) or {}
	if so.docstatus == 1:
		# a confirmed order whose line was put back to «price later»: priced in place, like an edit of its lines
		from erpnext.controllers.accounts_controller import update_child_qty_rate

		trans = [{"docname": i.name, "item_code": i.item_code, "qty": i.qty, "conversion_factor": i.conversion_factor or 1, "uom": i.uom,
			"delivery_date": str(i.delivery_date or so.delivery_date) if (i.delivery_date or so.delivery_date) else None, "idx": i.idx,
			"rate": flt(rates[i.name]) if i.name in rates and rates[i.name] not in (None, "") else i.rate} for i in so.items]
		if any(t["rate"] < 0 for t in trans):
			frappe.throw(_("السعر لا يكون سالبًا"))
		# the flag first: while it is set, order_pricing keeps the line at zero
		for i in so.items:
			if i.name in rates and rates[i.name] not in (None, ""):
				frappe.db.set_value("Sales Order Item", i.name, "atelier_price_pending", 0, update_modified=False)
		update_child_qty_rate("Sales Order", json.dumps(trans), so.name)
		so.reload()
		_sync_estimate(so)
		return {"pending": sum(1 for i in so.items if i.atelier_price_pending)}
	for row in so.items:
		if row.name in rates and rates[row.name] not in (None, ""):
			if flt(rates[row.name]) < 0:
				frappe.throw(_("السعر لا يكون سالبًا"))
			row.rate = flt(rates[row.name])
			row.atelier_price_pending = 0
	so.save()
	_sync_estimate(so)
	confirm_if_priced(so)
	return {"pending": sum(1 for i in so.items if i.atelier_price_pending)}


def confirm_if_priced(so):
	"""A «priced later» order becomes a confirmed order as soon as its last line has a price."""
	if so.docstatus == 0 and so.items and not any(i.atelier_price_pending for i in so.items) and flt(so.grand_total) > 0:
		so.submit()
		return True
	return False


@frappe.whitelist(methods=["POST"])
def confirm_order(name):
	so = _so_for(name, "submit")
	if so.docstatus != 0:
		return so.name
	if any(i.atelier_price_pending for i in so.items):
		frappe.throw(_("سعّر كل البنود قبل اعتماد الطلب"))
	so.submit()
	return so.name


@frappe.whitelist(methods=["POST"])
def deliver_order(name, qtys=None):
	"""Delivery note from the order: everything left, or qtys = {order row name: qty} for a partial delivery."""
	from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note

	so = _so_for(name, "read")
	if so.docstatus != 1:
		frappe.throw(_("اعتمد الطلب أولًا"))
	if not _may_deliver():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	if any(i.get("atelier_montage") for i in so.items):
		from atelier.materials import _order_materials

		stock = _order_materials(so)
		if stock["required"] and stock["status"] in ("pending", "review"):
			frappe.throw(_("راجع صرف خامات المونتاج قبل تسليم الطلب."))
	return _elevated(lambda: _make_delivery(so, make_delivery_note, qtys))


def _make_delivery(so, make_delivery_note, qtys):
	owner = frappe.flags.get("atelier_real_user") or frappe.session.user
	dn = make_delivery_note(so.name)
	qtys = frappe.parse_json(qtys) if qtys else None
	if qtys:
		for row in dn.items:  # lines not chosen are not delivered now
			row.qty = min(flt(qtys.get(row.so_detail)), flt(row.qty))
		dn.items = [r for r in dn.items if flt(r.qty) > 0]
	if not dn.items:
		frappe.throw(_("لا شيء للتسليم"))
	dn.flags.ignore_permissions = True
	dn.insert()
	dn.submit()
	dn.db_set("owner", owner, update_modified=False)
	so.reload()
	if so.per_delivered >= 100:
		so.db_set("atelier_stage", STAGES[-1])
	return dn.name


@frappe.whitelist(methods=["POST"])
def invoice_order(name, delivery_note=None):
	"""Sales invoice for what is not billed yet (or only what one delivery note delivered, for a partial delivery);
	this order's advances are deducted, each invoice taking at most its own total, the rest left for the next."""
	from erpnext.selling.doctype.sales_order.sales_order import make_sales_invoice

	so = _so_for(name, "read")
	if so.docstatus != 1:
		frappe.throw(_("اعتمد الطلب أولًا"))
	if not _may_deliver():
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	return _elevated(lambda: _make_invoice(so, delivery_note, make_sales_invoice))


def _make_invoice(so, delivery_note, make_sales_invoice):
	if delivery_note:
		from erpnext.stock.doctype.delivery_note.delivery_note import make_sales_invoice as from_dn

		si = from_dn(delivery_note)
	else:
		si = make_sales_invoice(so.name)
	# The ERP mapper may automatically populate the custom Sales Order link.
	si.atelier_waiver_order = None
	if not si.items:
		frappe.throw(_("لا شيء للفوترة: كل ما سُلّم مفوتر"))
	si.allocate_advances_automatically = 1
	si.set_advances()
	# ERPNext offers every open advance of the customer; keep only this order's own advances,
	# so an advance paid for one job is never swallowed by another job's invoice.
	own = set(frappe.get_all("Payment Entry Reference", filters={"reference_doctype": "Sales Order", "reference_name": so.name, "docstatus": 1}, pluck="parent"))
	tagged = set(frappe.get_all("Payment Entry", filters={"atelier_order": so.name, "docstatus": 1}, pluck="name"))
	own |= tagged
	# ERPNext has already capped each row against all earlier customer advances.
	# Recompute the cap after filtering, including rows previously allocated zero.
	if si.party_account_currency == si.company_currency:
		remaining = flt(si.base_rounded_total or si.base_grand_total)
	else:
		remaining = flt(si.rounded_total or si.grand_total)
	advances = []
	for row in si.advances:
		if remaining <= 0:
			break
		if row.reference_type == "Payment Entry":
			# the untied rest of a payment spread over several jobs is the customer's credit, not this job's money
			if row.reference_name not in own or (not row.reference_row and row.reference_name not in tagged):
				continue
			available = row.advance_amount
		else:
			available = row.allocated_amount
		row.allocated_amount = min(remaining, flt(available))
		if row.allocated_amount > 0:
			remaining -= row.allocated_amount
			advances.append(row)
	si.set("advances", advances)
	si.allocate_advances_automatically = 0  # otherwise validate() reallocates every open advance again
	si.flags.ignore_permissions = True
	si.insert()
	si.submit()
	from atelier import settlements
	settlements.consume(so, si.reload())
	if frappe.flags.get("atelier_real_user"):
		si.db_set("owner", frappe.flags.atelier_real_user, update_modified=False)
	return si.name


def _order_docs(so):
	"""Documents created from this order, oldest first, with what the order page needs."""
	docs = []
	for dt, child, field in (("Delivery Note", "Delivery Note Item", "against_sales_order"), ("Sales Invoice", "Sales Invoice Item", "sales_order")):
		names = frappe.get_all(child, {field: so.name, "docstatus": ["<", 2]}, pluck="parent", distinct=True)
		extra = ["outstanding_amount", "grand_total", "total_advance"] if dt == "Sales Invoice" else ["grand_total"]
		for d in frappe.get_all(dt, {"name": ["in", names or [""]], "docstatus": 1}, ["name", "posting_date", "creation", *extra]):
			docs.append({"doctype": dt, **d})
	invoices = [d["name"] for d in docs if d["doctype"] == "Sales Invoice"]
	refs = [so.name, *invoices]
	for p in frappe.db.sql(
		"""select pe.name, pe.posting_date, pe.creation, if(pe.atelier_order=%s, pe.paid_amount, sum(per.allocated_amount)) as paid_amount
		from `tabPayment Entry` pe join `tabPayment Entry Reference` per on per.parent = pe.name
		where pe.docstatus = 1 and per.reference_name in %s group by pe.name""", (so.name, refs), as_dict=True):
		docs.append({"doctype": "Payment Entry", **p})
	docs.sort(key=lambda d: d["creation"])
	for d in docs:
		d.pop("creation", None)
	return docs


def setup_print_formats(commit=True):
	"""One Jinja print format shared by the documents (HTML in templates/print/atelier_doc.html), set as default."""
	html = '{% include "templates/print/atelier_doc.html" %}'
	for dt in ("Quotation", "Sales Order", "Delivery Note", "Sales Invoice", "Payment Entry"):
		name = f"{PRINT_FORMAT} — {dt}"
		pf = frappe.get_doc("Print Format", name) if frappe.db.exists("Print Format", name) else frappe.new_doc("Print Format")
		pf.update({"name": name, "doc_type": dt, "module": "Atelier", "standard": "No", "custom_format": 1,
			"print_format_type": "Jinja", "html": html, "disabled": 0, "raw_printing": 0})
		pf.flags.ignore_permissions = True
		pf.save() if not pf.is_new() else pf.insert(set_name=name)
		frappe.make_property_setter({"doctype": dt, "doctype_or_field": "DocType", "property": "default_print_format",
			"value": name, "property_type": "Data"}, validate_fields_for_doctype=False)
	if commit:
		frappe.db.commit()


@frappe.whitelist(methods=["POST"])
def create_item(data):
	"""A sellable service (no stock) or product, with its unit and the two prices. Raw materials are added from stock."""
	from frappe.model.naming import make_autoname

	if not (_can("Item", "create") and _can("Item Price", "write")):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	data = frappe.parse_json(data)
	name = (data.get("item_name") or "").strip()
	if not name:
		frappe.throw(_("اكتب اسم الخدمة أو المنتج"))
	if frappe.db.exists("Item", {"item_name": name, "disabled": 0}):
		frappe.throw(_("يوجد بند بهذا الاسم"))
	uom = (data.get("uom") or "قطعة").strip()
	if not frappe.db.exists("UOM", uom):
		frappe.get_doc({"doctype": "UOM", "uom_name": uom, "must_be_whole_number": next((u["whole"] for u in simple_units() if u["name"] == uom), 0)}).insert(ignore_permissions=True)
	product = data.get("kind") == "product"
	group = "خدمات" if not product else "منتجات"
	if not frappe.db.exists("Item Group", group):
		root = frappe.db.get_value("Item Group", {"is_group": 1, "parent_item_group": ["in", ["", None]]}) or "All Item Groups"
		frappe.get_doc({"doctype": "Item Group", "item_group_name": group, "parent_item_group": root}).insert(ignore_permissions=True)
	item = frappe.get_doc({
		"doctype": "Item", "item_code": make_autoname(("PRD" if product else "SRV") + "-.####"), "item_name": name,
		"item_group": group, "stock_uom": uom, "is_stock_item": 1 if product else 0, "is_sales_item": 1, "is_purchase_item": 1 if product else 0,
		"include_item_in_manufacturing": 0, "description": (data.get("description") or "").strip() or name,
		"atelier_category": (data.get("category") or "").strip()[:60] or None,
	}).insert()
	for kind, key in (("Individual", "price_individual"), ("Company", "price_company")):
		if data.get(key) not in (None, ""):
			set_price(item.name, kind, data[key])
	return _with_prices([frappe._dict(item_code=item.name, item_name=item.item_name, stock_uom=uom, is_stock_item=item.is_stock_item, standard_rate=0,
		atelier_category=item.atelier_category)])[0]


def _statement_detail(vtype, vno, lang="ar"):
	"""What a statement line was, in the reader's words: the job and its items with their prices, or the payment. The number is
	the one printed on that document."""
	from atelier.printing import WORDS, paper_lines, short_ref

	fr, w = lang == "fr", WORDS[lang]
	out = {"piece": "", "number": short_ref(vno), "label": "", "lines": []}
	if vtype in ("Sales Invoice", "Purchase Invoice"):
		inv = frappe.db.get_value(vtype, vno, ["is_return", *(["bill_no"] if vtype == "Purchase Invoice" else [])], as_dict=True) or {}
		items = frappe.get_all(f"{vtype} Item", filters={"parent": vno}, fields=["*"], order_by="idx asc")
		out["piece"] = ("Avoir" if inv.get("is_return") else "Facture") if fr else ("فاتورة دائنة" if inv.get("is_return") else "فاتورة")
		out["lines"] = paper_lines(items, lang)
		if vtype == "Purchase Invoice":
			out["number"] = inv.get("bill_no") or out["number"]
		else:
			orders = list(dict.fromkeys(i.sales_order for i in items if i.sales_order))
			out["label"] = ", ".join(filter(None, (frappe.db.get_value("Sales Order", o, "atelier_subject") for o in orders)))
		if not out["label"] and len(out["lines"]) == 1:
			out["label"] = out["lines"][0].what
	elif vtype == "Payment Entry":
		pe = frappe.db.get_value("Payment Entry", vno, ["mode_of_payment", "payment_type", "party_type"], as_dict=True) or {}
		m = pe.get("mode_of_payment") or ""
		mode = w["modes"].get(m) or (m if fr else dict(all_modes()).get(m, m))
		out_going = pe.get("payment_type") == "Pay"
		out["piece"] = ("Bon" if out_going else "Reçu") if fr else ("سند" if out_going else "وصل")
		back = out_going != (pe.get("party_type") == "Supplier")
		word = ("Remboursement" if back else "Règlement") if fr else ("ردّ مبلغ" if back else "دفعة")
		out["label"] = word + (f" — {mode}" if mode else "")
	elif vtype == "Journal Entry":
		remark = (frappe.db.get_value("Journal Entry", vno, "user_remark") or "").strip()[:140]
		if fr:
			remark = "Solde antérieur" if remark.startswith(("عمل سابق", "دين سابق", "رصيد افتتاحي")) else ("Correction" if remark.startswith("تصحيح") else (remark if remark.isascii() else "Écriture"))
		out["piece"], out["label"] = ("Écriture" if fr else "قيد"), remark
	return out


def _account_rows(party_type, party, company, lang, start=None, end=None, skip=(), opening=0):
	"""The movements of a customer or a supplier with the balance after each: one row for each document. ERPNext writes one
	entry for every invoice that a payment settles, but there is only one receipt."""
	sign, rows, balance = 1 if party_type == "Customer" else -1, [], flt(opening)
	filters = {"party_type": party_type, "party": party, "company": company, "is_cancelled": 0, "posting_date": ["between", [start, end]] if start else ["<=", end]}
	for e in frappe.get_all("GL Entry", filters=filters, fields=["posting_date", "voucher_type", "voucher_no", "debit", "credit"], order_by="posting_date asc, creation asc, name asc"):
		if e.voucher_type == "Journal Entry" and e.voucher_no in skip:
			continue
		balance = flt(balance + sign * (flt(e.debit) - flt(e.credit)), 2)
		last = rows[-1] if rows else None
		if last and (last.voucher_type, last.voucher_no) == (e.voucher_type, e.voucher_no) and bool(last.debit) == bool(e.debit):
			last.debit, last.credit, last.balance = flt(last.debit + e.debit, 2), flt(last.credit + e.credit, 2), balance
		else:
			rows.append(frappe._dict(e, balance=balance, **_statement_detail(e.voucher_type, e.voucher_no, lang)))
	return rows, balance


def _commercial_balance(customer, company, cutoff, ledger):
	"""Include only the part not invoiced by cutoff. Advances already appear in GL."""
	orders = frappe.get_list("Sales Order", filters={"customer": customer, "company": company,
		"docstatus": 1, "status": ["!=", "Closed"], "transaction_date": ["<=", cutoff]},
		fields=["name", "transaction_date", "atelier_subject", "grand_total", "total", "per_billed", "per_delivered"],
		order_by="transaction_date asc, name asc", limit=0)
	rows = []
	if orders:
		names = [o.name for o in orders]
		pending = set(frappe.get_all("Sales Order Item", {"parent": ["in", names], "atelier_price_pending": 1}, pluck="parent"))
		billed = dict(frappe.db.sql("""select i.sales_order, sum(i.amount) from `tabSales Invoice Item` i
			join `tabSales Invoice` v on v.name=i.parent
			where v.docstatus=1 and v.company=%s and v.customer=%s and v.posting_date<=%s
			and i.sales_order in %s and (v.is_return=0 or v.update_billed_amount_in_sales_order=1)
			group by i.sales_order""", (company, customer, cutoff, names)))
		from atelier import settlements
		reserved = settlements.pending(names) if str(cutoff) == str(frappe.utils.nowdate()) else {}
		for o in orders:
			if o.name in pending or o.total <= 0:
				continue
			fraction = min(1, max(0, flt(billed.get(o.name)) / flt(o.total)))
			amount = flt(flt(o.grand_total) * (1 - fraction) - flt(reserved.get(o.name)), 2)
			if amount > 0:
				rows.append({"name": o.name, "date": o.transaction_date, "label": o.atelier_subject or o.name,
					"amount": amount, "delivered": flt(o.per_delivered) >= 100})
	unbilled = flt(sum(r["amount"] for r in rows), 2)
	return {"ledger": flt(ledger, 2), "unbilled": unbilled, "total": flt(ledger + unbilled, 2),
		"delivered": flt(sum(r["amount"] for r in rows if r["delivered"]), 2)}, rows


@frappe.whitelist()
def supplier_statement_pdf(name, lang="fr"):
	from frappe.utils.pdf import get_pdf
	from atelier.simple import _need_buying

	_need_buying()
	if not _can("GL Entry"):
		frappe.throw(_("لا تملك صلاحية قراءة الحساب"), frappe.PermissionError)
	supplier = frappe.get_doc("Supplier", name)
	supplier.check_permission("read")
	company = _company()
	from atelier.printing import WORDS, print_context

	lang = lang if lang in WORDS else "fr"
	frappe.form_dict["lang"] = lang  # the heading and words follow the same language
	today = getdate(nowdate())
	rows, total = _account_rows("Supplier", name, company, lang, end=today)
	ctx = print_context(frappe._dict(doctype="Statement", name="", company=company, supplier=name, posting_date=today))
	w = ctx["t"]
	html = frappe.render_template("templates/print/atelier_statement.html", {
		"c": ctx, "rows": rows, "opening": 0, "from_date": rows[0].posting_date if rows else today, "to_date": today,
		"debit": sum(r.debit for r in rows), "credit": sum(r.credit for r in rows), "heads": (w["we_paid"], w["billed"]),
		"grand": (w["we_owe"] if total > 0 else w["their_credit"] if total < 0 else w["settled"], abs(total)),
		"signs": [w["stamp"], w["visa_supplier"]],
	})
	frappe.local.response.filename = (f"Releve fournisseur {supplier.supplier_name}.pdf" if lang == "fr" else f"كشف حساب المورد {supplier.supplier_name}.pdf")
	frappe.local.response.filecontent = get_pdf(html)
	frappe.local.response.type = "pdf"


def _statement_scope(name, from_date, to_date, mode):
	from frappe.utils import add_months

	if not _can("GL Entry"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	doc = frappe.get_doc("Customer", name)
	doc.check_permission("read")
	company = _company()
	to_date = getdate(to_date or nowdate())
	from_date = getdate(from_date or add_months(to_date, -12))
	if from_date > to_date or mode not in ("commercial", "ledger", "summary"):
		frappe.throw(_("راجع فترة الكشف ونوعه."))
	return doc, company, from_date, to_date


@frappe.whitelist(methods=["POST"])
def situation_pdf(name, orders, lang="ar"):
	"""One row per submitted order. References never contribute a second amount."""
	from frappe.utils.pdf import get_pdf
	from atelier.printing import paper_lines, print_context, short_ref
	from atelier.simple import no_worker

	no_worker()
	_customer, company, _, today = _statement_scope(name, None, None, "commercial")
	selected = frappe.parse_json(orders)
	if not isinstance(selected, list) or not 1 <= len(selected) <= 100 or not all(isinstance(n, str) for n in selected):
		frappe.throw(_("اختر من عمل واحد إلى 100 عمل."))
	names = list(dict.fromkeys(selected))
	rows = _order_rows({"customer": name, "company": company, "docstatus": 1, "name": ["in", names]}, limit=0)
	if len(rows) != len(names) or not _can("Sales Order", "print") or lang not in ("ar", "fr"):
		raise frappe.PermissionError
	# Never allocate a consolidated invoice's entire payment to each linked order.
	if frappe.db.sql("""select 1 from `tabSales Invoice Item` a
		join `tabSales Invoice` i on i.name=a.parent and i.docstatus=1 and i.is_return=0
		join `tabSales Invoice Item` b on b.parent=a.parent and coalesce(b.sales_order,'')<>a.sales_order
		where a.sales_order in %s limit 1""", [names]):
		frappe.throw(_("توجد فاتورة مشتركة بين عدة أعمال. استخدم الكشف المحاسبي لتفادي تكرار التسديد."))
	total = covered = 0
	for row in rows:
		source = frappe.get_doc("Sales Order", row.name)
		source.check_permission("print")
		row.lines = paper_lines(source.items, lang)
		if row.price_pending or row.grand_total is None or row.grand_total < 0 or row.paid is None or row.paid > row.grand_total + 0.005:
			frappe.throw(_("راجع سعر العمل أو رصيده قبل إصدار الكشف."))
		row.amount = round(row.grand_total * 100)
		row.covered = round(row.paid * 100)
		row.number = short_ref(row.name)
		row.day = row.transaction_date.strftime("%d/%m/%Y")
		total += row.amount
		covered += row.covered
	frappe.form_dict["lang"] = lang
	ctx = print_context(frappe._dict(doctype="Statement", name="", company=company, customer=name, posting_date=today))
	page = frappe.render_template("templates/print/atelier_situation.html", {
		"c": ctx, "rows": list(reversed(rows)), "total": total, "covered": covered,
	})
	from base64 import b64encode
	return {"html": page, "pdf": b64encode(get_pdf(page)).decode("ascii")}


@frappe.whitelist()
def statement_preview(name, from_date=None, to_date=None, mode="commercial"):
	_, company, start, end = _statement_scope(name, from_date, to_date, mode)
	net = frappe.db.sql("""select sum(debit-credit) from `tabGL Entry`
		where party_type='Customer' and party=%s and company=%s and is_cancelled=0 and posting_date<=%s""",
		(name, company, end))[0][0]
	if mode == "ledger":
		return {"ledger": flt(net, 2), "unbilled": 0, "total": flt(net, 2)}
	return _commercial_balance(name, company, end, flt(net))[0]


@frappe.whitelist()
def statement_pdf(name, from_date=None, to_date=None, mode="commercial"):
	"""Customer statement as a PDF: opening balance, every movement, works not invoiced yet, and what is owed."""
	from frappe.utils import formatdate
	from frappe.utils.pdf import get_pdf

	doc, company, from_date, to_date = _statement_scope(name, from_date, to_date, mode)
	from atelier.printing import doc_lang, paper_lines, print_context, short_ref

	lang = doc_lang()
	opening = flt(frappe.db.sql("""select sum(debit - credit) from `tabGL Entry` where party_type='Customer' and party=%s
		and company=%s and is_cancelled=0 and posting_date < %s""", (name, company, from_date))[0][0])
	internal = set(frappe.get_all("Sales Invoice", filters={"customer":name,"company":company,"docstatus":1,
		"atelier_waiver_journal_ref":["is","set"]}, pluck="atelier_waiver_journal_ref")) if frappe.db.has_column("Sales Invoice","atelier_waiver_journal_ref") else set()
	rows, closing = _account_rows("Customer", name, company, lang, from_date, to_date, internal, opening)
	account, unbilled = _commercial_balance(name, company, to_date, closing) if mode != "ledger" else ({}, [])
	for row in unbilled:
		source = frappe.get_doc("Sales Order", row["name"])
		row["lines"] = paper_lines(source.items, lang) if source.has_permission("print") and not source.per_billed and abs(source.grand_total-row["amount"])<0.005 else []
		row["number"], row["label"] = short_ref(row["name"]), source.atelier_subject or ""
	frappe.form_dict["lang"] = lang  # the heading and words follow the same language
	ctx = print_context(frappe._dict(doctype="Statement", name="", company=company, customer=name, posting_date=to_date))  # a statement has no number
	w, summary = ctx["t"], mode == "summary"
	debit, credit = sum(r.debit for r in rows), sum(r.credit for r in rows)
	due = account["total"] if unbilled else flt(closing, 2)
	# "now" is true only of today; an account without the open orders says that it is about the invoices
	owes = "owes_invoices" if mode == "ledger" else "owes"
	owes = w[owes] if to_date >= getdate(nowdate()) else f"{w[owes + '_at']} {formatdate(to_date, 'dd/MM/yyyy')}"
	before = [(w["opening"], opening), (w["total_debit"], debit), (w["total_credit"], -credit)] if summary else []
	if unbilled:
		before += [(w["on_invoices"], closing), (w["unbilled"], account["unbilled"])]
	html = frappe.render_template("templates/print/atelier_statement.html", {
		"c": ctx, "rows": rows, "opening": opening, "from_date": from_date, "to_date": to_date, "debit": debit, "credit": credit,
		"heads": (w["debit"], w["credit_side"]), "unbilled": unbilled, "with_unbilled": bool(unbilled), "summary_only": summary, "before_total": before,
		"last_paid": next((r for r in reversed(rows) if r.voucher_type == "Payment Entry" and r.credit > 0), None) if summary else None,
		"grand": (owes if due > 0 else w["credit"] if due < 0 else w["settled"], abs(due)), "signs": [w["stamp"]],
	})
	frappe.local.response.filename = (f"Releve de compte {doc.customer_name}.pdf" if lang == "fr" else f"كشف حساب {doc.customer_name}.pdf")
	frappe.local.response.filecontent = get_pdf(html)
	frappe.local.response.type = "pdf"


# Simple workshop endpoints (board, quick order, money) — imported last: simple.py builds on this module.
from atelier.simple import reports2, save_email, test_email  # noqa: E402, F401
from atelier.simple import supplier_buys, forget_supplier_buy, create_purchase_order, create_supplier_invoice, save_supplier, set_supplier_disabled, supplier2, suppliers2  # noqa: E402, F401
from atelier.simple import money3, pay_supplier, transfer_funds, close_cash, clear_cheque  # noqa: E402, F401
from atelier.simple import backup_now, rename_fund, reset_link, save_alerts, save_doc_settings, save_profile, save_user, set_mode_account, settings  # noqa: E402, F401
from atelier.additions import addition_costs  # noqa: E402, F401
from atelier.materials import save_buy_price, issue_order_materials, order_materials, recipes, save_recipe, add_material, remove_material, stock_count, settle_limit, stock_count_many, stock_moves, stock_issue, stock_purchase, update_material, material_ledger, supplier_names, open_pack, set_closed_packs, mark_outsourced, outsource_cost, skip_materials, reopen_materials, pack_cycle, close_pack, materials_report, material_detail, profit_report, pricing_info, set_target_margin, supplier_materials, create_material_po
from atelier.quotes import card_quote
from atelier.simple import save_list, add_fund, add_mode, remove_fund, remove_mode, card_cost, save_card_cost, cancel_opening, opening_balances, save_opening, save_units, add_customer_log, customer_credit, merge_customers, save_customer2, save_customer_tags, set_customer_disabled  # noqa: E402, F401
from atelier.simple import customer2, customers2, reorder_card, set_customer_extra  # noqa: E402, F401
from atelier.simple import update_lines, delete_card, archive_card, archive_paid, archived_cards, checklist_templates, copy_card, delete_checklist_template, mark_read, notifications, reorder, save_checklist_template  # noqa: E402, F401
from atelier.simple import project_reminder, client_followups, add_card, add_comment, board, board2, card, delete_file, file_added, move, move_card, quick_order, save_board, update_card, update_order  # noqa: E402, F401
from atelier.simple import money as money_simple  # noqa: E402, F401
from atelier.production_folders import production_state, retry_production  # noqa: E402, F401
from atelier.folders import pull_files, save_settings as save_folders, sync_all as sync_folders  # noqa: E402, F401
from atelier.montage import calculate_montage, montage_data, save_montage_machine  # noqa: E402, F401
from atelier.montage_files import montage_file, upload_montage_file  # noqa: E402, F401
from atelier.montage_saved import (approve_montage, copy_montage, delete_montage, mark_montage_printed, montage_versions,  # noqa: E402, F401
	open_montage, rename_montage, restore_montage_version, save_montage, saved_montages)
from atelier.layout_library import layout_library, revise_layout, preview_layout, advise_workshop  # noqa: E402, F401
from atelier.study_settings import ai_models, ai_status, save_ai_settings, test_ai_connection  # noqa: E402, F401
from atelier.pricing_followup import ink_profile, cost_links
from atelier.market import read_offer, test_google, market_google, market_search  # noqa: E402, F401
from atelier.calculator import pricing_preview  # noqa: E402, F401
from atelier.calculator import roll_versions, save_roll_version, study_dimensions, study_text, study_roll, overhead_history, save_overhead, calc_data, calc_order, delete_calc, get_calc, save_calc, save_margins  # noqa: E402, F401
from atelier.simple import card_templates, save_card_template, delete_card_template  # noqa: E402, F401
from atelier.simple import set_ui_scale, ui_scale  # noqa: E402, F401
from atelier.simple import add_to_team, team_accounts  # noqa: E402, F401
from atelier.simple import save_calendar  # noqa: E402, F401
from atelier.simple import set_file_kind  # noqa: E402, F401
from atelier.simple import delete_customer_file  # noqa: E402, F401
from atelier.sharing import create_share, revoke_share, share_customer_pdf, customer_language  # noqa: E402, F401
from atelier.cashbox import my_box, my_box_order, my_handover, withdraw_handover, hand_over, boxes, confirm_handover, reject_handover  # noqa: E402, F401
from atelier.simple import owner_move  # noqa: E402, F401
from atelier.simple import save_stock_section, delete_stock_section  # noqa: E402, F401
from atelier.simple import save_list_item, delete_list_item, print_presses  # noqa: E402, F401
from atelier.simple import save_board_tag, delete_board_tag  # noqa: E402, F401
from atelier.materials import services_overview, sheet_prices, workshop_health, switch_roll, save_offset_profile  # noqa: E402, F401
from atelier.printing import doc_preview, pdf  # noqa: E402, F401
from atelier.returns import cancel_info, cancel_order, cancel_payment, cancel_supplier_invoice, cancel_supplier_order, correct_supplier_purchase, supplier_purchase_for_edit, payment_cancel_effect, correct_customer_payment, correct_supplier_payment, customer_payment, return_info, create_return, purge_mistaken_order, undeliver_order
from atelier.payments import payment_info, pay_party, use_credit, customer_dues  # noqa: E402, F401
from atelier.corrections import correction_preview, reverse_mistaken_record
from atelier.simple import partial_info, partial_deliver  # noqa: E402, F401
from atelier.simple import morning  # noqa: E402, F401
from atelier.yearend import year_status, close_year  # noqa: E402, F401
from atelier.tva import g50, pay_g50  # noqa: E402, F401
from atelier.opening import opening_info, add_opening, reverse_opening  # noqa: E402, F401  # noqa: E402, F401

from atelier.printing import set_item_name_fr  # noqa: E402,F401
from atelier.importer import import_check, import_errors, import_run, import_template  # noqa: E402, F401
from atelier.setup_wizard import setup_hide, setup_skip, setup_status  # noqa: E402, F401
from atelier.simple import password_by_link, set_user_password, tour_mark  # noqa: E402, F401
from atelier.projects import archive_work, delete_past_work, projects, reclassify_archive, save_past_works  # noqa: E402, F401
from atelier.simple import delete_board_column, save_board_column  # noqa: E402, F401
from atelier.projects import set_program_start  # noqa: E402, F401
from atelier.quick_order import read_order_line  # noqa: E402, F401
from atelier.home import home_today  # noqa: E402, F401
from atelier.login_help import mail_ready  # noqa: E402, F401
from atelier.montage import roll_grades, suggest_roll_montage  # noqa: E402, F401
from atelier.decision import order_decision  # noqa: E402, F401
from atelier.offers import (convert_sales_offer, delete_sales_offer, get_sales_offer, sales_offer_cost,  # noqa: E402, F401
	sales_offers, save_sales_offer, undo_sales_offer, view_sales_offer)

from atelier.purchase_requests import (  # noqa: E402, F401
	clarify_purchase_request,
	purchase_request,
	purchase_request_counts,
	purchase_request_form,
	purchase_request_last,
	purchase_request_suppliers,
	purchase_requests,
	review_purchase_request,
	submit_purchase_request,
)


@frappe.whitelist(methods=["POST"])
def purchase_bill(supplier, lines, bill_no=None, posting_date=None, paid=None, mode=None, due_date=None, tva_rate=None, purchase_order=None, expenses=None, included=0):
	from atelier.materials import purchase_bill as record_purchase

	if not posting_date:
		frappe.throw(_("أدخل تاريخ الشراء"))
	if tva_rate in (None, ""):
		frappe.throw(_("اختر نسبة TVA أو اختر «بلا»"))
	return record_purchase(supplier, lines, bill_no, getdate(posting_date), paid, mode, due_date,
		_amount(tva_rate), purchase_order, expenses, included)

from atelier.studio_production import manage_studio_option, save_studio_press, recommend_studio_media, unbilled_print_lines  # noqa: E402, F401

from atelier.workshop_audit import workshop_audit  # noqa: E402, F401

@frappe.whitelist(methods=["POST"])
def quote_chat(messages, online=0, context="", machine=None, costing=0):
	from atelier.calculator import calc_data
	from atelier.materials import store_for
	from atelier.quote_economy import chat
	from atelier.study_settings import credentials

	config = credentials()
	if not isinstance(messages, list) or not 1 <= len(messages) <= 40 or not all(
		isinstance(line, str) and 0 < len(line) <= 600 for line in messages
	):
		frappe.throw("ابدأ محادثة جديدة أو اختصر الرسالة.")
	from atelier.assistant import briefing, topics, route
	online_config = config if str(online) == "1" and config.get("key") and config.get("model") else None
	keys = topics(messages[-1],context,len(messages)>1)
	routed = None
	if not keys and online_config and len(messages)==1:
		routed = route(messages[-1],online_config)
		if routed:
			if "keys" not in routed:
				return routed
			keys = routed.pop("keys")
	if keys:
		from frappe.utils import nowdate
		company = _company()
		currency = frappe.db.get_value("Company",company,"default_currency")
		result = briefing(messages[-1],keys,company,nowdate(),currency,None if routed else online_config)
		result.update(routed or {})
		return result
	from atelier.calculator import overhead
	data = calc_data()
	data["ink_rates"] = ink_profile()["rates"]
	if str(costing) == "1":
		# A sale tariff is not evidence of manufacturing cost.
		for service in data["services"]:
			service.pop("price_individual", None)
			service.pop("price_company", None)
	data["overhead"] = overhead()
	if machine:
		if not isinstance(machine,dict) or machine.get("mode") not in ("auto","fixed","mixed") or (type(machine.get("limit"))!=int or machine["limit"]!=0 and not 100<=machine["limit"]<=660):
			frappe.throw("راجع إعدادات البلوك.")
		printer=machine.get("printer")
		if printer and (type(printer) not in (float,int) or not 100<=printer<=10000):
			frappe.throw("راجع عرض تغذية الطابعة بالملليمتر.")
		data["machine"]=machine
	warehouse = store_for(_company())
	if warehouse:
		stock = {code:(available,actual) for code,available,actual in frappe.db.sql("""
			select item_code, greatest(0, actual_qty - greatest(0, reserved_qty)),actual_qty
			from tabBin where warehouse=%s
		""", (warehouse,))}
		from atelier.materials import material_cfg, open_roll_length
		meta = frappe.get_all("Item",filters={"name":["in",[i["item_code"] for i in data["materials"]] or [""]],"atelier_family":"roll"},fields=["name","atelier_packs"])
		configs = {r.name:material_cfg(r.atelier_packs) for r in meta}
		for item in data["materials"]:
			available,actual = stock.get(item["item_code"],(0,0))
			cfg = configs.get(item["item_code"])
			if cfg:
				item["cfg"] = cfg
				item["open_length"] = open_roll_length(cfg,float(actual or 0))
			item["available"] = available or 0
	try:
		return chat(messages, data, online_config)
	except (ValueError, ArithmeticError):
		return {"answer": "راجع العدد والمقاس والمبلغ ثم أعد المحاولة."}

from atelier.labour import line_time, work_settings  # noqa: E402, F401
from atelier.costing import cost_setup, cost_preview, cost_save, cost_import, cost_approve, cost_unapprove, cost_accept, cost_answer, cost_skip, cost_orders  # noqa: E402, F401


@frappe.whitelist(methods=["POST"])
def save_once(action, payload, token):
	"""Serialize retries and commit a small acknowledgement with the business transaction."""
	handlers = {
		"pay_party": pay_party, "use_credit": use_credit,
		"quick_order": quick_order, "update_card": update_card, "update_lines": update_lines,
		"partial_deliver": partial_deliver, "create_return": create_return,
		"purchase_bill": purchase_bill, "issue_order_materials": issue_order_materials, "record_expense": record_expense,
		"owner_move": owner_move, "pay_supplier": pay_supplier, "add_opening": add_opening, "reverse_opening": reverse_opening,
	}
	if action not in handlers or not isinstance(token, str) or not re.fullmatch("[a-f0-9]{32}", token):
		frappe.throw(_("طلب حفظ غير صالح"))
	args = frappe.parse_json(payload)
	if not isinstance(args, dict):
		frappe.throw(_("بيانات الحفظ غير صالحة"))
	user = frappe.session.user
	key = hashlib.sha256(f"{frappe.local.site}:{_company()}:{user}:{token}".encode()).hexdigest()
	signature = hashlib.sha256(json.dumps([action, args], sort_keys=True).encode()).hexdigest()
	if not frappe.flags.in_test:
		if not frappe.db.sql("select get_lock(%s, 20)", f"atelier-save-{key[:40]}")[0][0]:
			frappe.throw(_("الحفظ ما زال قيد التنفيذ. أعد المحاولة من نفس النافذة."))
		frappe.db.commit()
	previous = frappe.db.get_value("Atelier Save Receipt", key, ["fingerprint", "outcome"], as_dict=True)
	if previous:
		if previous.fingerprint != signature:
			frappe.throw(_("تغيّرت بيانات المحاولة. راجع آخر عملية محفوظة."))
		result = json.loads(previous.outcome)
		if action in ("update_card", "update_lines"):
			current = card(args["name"])
			field = "meta_revision" if action == "update_card" else "lines_revision"
			if current[field] != result[field]:
				frappe.throw(_("حُفظ تعديلك ثم تغيّر الطلب. أعد فتحه لمراجعة آخر نسخة."))
			return current
		return result
	result = handlers[action](**args)
	ack = result
	if action in ("update_card", "update_lines"):
		ack = {k: result[k] for k in ("meta_revision", "lines_revision")}
	frappe.get_doc({"doctype": "Atelier Save Receipt", "fingerprint": signature,
		"outcome": frappe.as_json(ack, indent=None)}).insert(ignore_permissions=True, set_name=key)
	return result


@frappe.whitelist()
def logo_preview(url):
	from atelier.simple import _manager_only
	from atelier.logo import preview_url
	_manager_only()
	return preview_url(url)

from atelier.partnership import finance_overview, partner_access, partners  # noqa: E402,F401

from atelier.profitability import profitability, classify_service, confirm_rent_start  # noqa: E402,F401

from atelier.expenses import overview as expense_overview, book as book_expense_transfer  # noqa: E402,F401
from atelier.expenses import options as expense_window, month as expense_month, no_receipt as expense_no_receipt, cancel as cancel_expense, twins as expense_twins, attach as attach_receipt, detach as detach_receipt  # noqa: E402,F401
from atelier.founding import overview as founding, import_book as import_founding, update as update_founding, remove as remove_founding  # noqa: E402,F401
from atelier.expense_edit import entry as expense_entry, edit as edit_expense, edit_capital, set_kinds  # noqa: E402,F401
from atelier.gear import save_asset_from  # noqa: E402,F401
from atelier.purchase_kind import guess as guess_kind  # noqa: E402,F401
from atelier.capital import page as capital_page, same as capital_same, assign as capital_assign, add as add_capital, repay as repay_loan, import_receipts  # noqa: E402,F401
