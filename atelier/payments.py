"""One payment over several invoices or jobs, and the money a party has left with us (or we with a supplier).

A payment is always ONE voucher: its references say which documents it settles, what is beyond them stays unallocated.
That rest is the «credit»: it already lowers the balance everywhere, and use_credit() ties it to documents later
without moving any money."""
import hashlib

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

from atelier import api

EPS = 0.005


def _need(party_type):
	from atelier.simple import app_role

	if party_type not in ("Customer", "Supplier"):
		frappe.throw(_("اختر عميلًا أو موردًا"))
	if not api._can("Payment Entry", "create") and not (party_type == "Customer" and app_role() == "sales"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


# ---------------------------------------------------------------- what is open
def _late(due):
	return max(0, (getdate(nowdate()) - getdate(due)).days) if due else 0


def _customer_docs(customer):
	return _jobs_owed([customer]).get(customer, [])


def _jobs_owed(customers):
	"""Per customer, the jobs and lone invoices still owed, in the order they should be settled: invoices by due date,
	then delivered work, then work in progress."""
	if not customers:
		return {}
	invoices = frappe.db.sql("""select si.name, si.customer, si.due_date, si.posting_date, si.outstanding_amount as due, si.grand_total,
		group_concat(distinct nullif(i.sales_order, '')) as orders from `tabSales Invoice` si
		left join `tabSales Invoice Item` i on i.parent=si.name
		where si.customer in %s and si.company=%s and si.docstatus=1 and si.is_return=0 and si.outstanding_amount > %s
		group by si.name order by si.due_date, si.posting_date, si.name""", (list(customers), api._company(), EPS), as_dict=True)
	by_order, lone = {}, []
	for inv in invoices:
		names = (inv.orders or "").split(",") if inv.orders else []
		by_order.setdefault(names[0], []).append(inv) if len(names) == 1 else lone.append(inv)
	rows = api._order_rows({"customer": ["in", list(customers)], "company": api._company(), "docstatus": 1}, limit=0)
	left = api._left_to_invoice(rows) if rows else {}
	docs = []
	for o in rows:
		mine = by_order.pop(o.name, [])
		rest = 0 if o.status == "Closed" or flt(o.per_billed) >= 99.999 else flt(left.get(o.name))
		total = round(sum(flt(i.due) for i in mine) + rest, 2)
		if total <= EPS:
			continue
		delivered = flt(o.per_delivered) >= 99.999
		due = mine[0].due_date if mine else None
		docs.append(frappe._dict(kind="order", customer=o.customer, delivery=str(o.delivery_date or ""), name=o.name, title=o.atelier_subject or o.name, left=total, invoices=mine, rest=round(rest, 2),
			state="delivered" if delivered else "partial" if flt(o.per_delivered) or mine else "open", late=_late(due),
			date=str(due or o.delivery_date or o.transaction_date), rank=(0 if mine else 1 if delivered else 2, str(due or o.delivery_date or o.transaction_date), o.name)))
	for inv in lone + [i for group in by_order.values() for i in group]:  # opening balances, or an order the user cannot read
		docs.append(frappe._dict(kind="invoice", customer=inv.customer, name=inv.name, title=_("فاتورة {0}").format(inv.name), left=round(flt(inv.due), 2), invoices=[inv], rest=0,
			state="delivered", late=_late(inv.due_date), date=str(inv.due_date or inv.posting_date), rank=(0, str(inv.due_date or inv.posting_date), inv.name)))
	out = {}
	for d in sorted(docs, key=lambda d: d.rank):
		out.setdefault(d.customer, []).append(d)
	return out


@frappe.whitelist()
def customer_dues():
	"""For «المستحقات»: the jobs behind what each customer owes. They add up to his debt together with `opening`, an older
	debt tied to no job, less `credit`, his money tied to none."""
	api._require("GL Entry")
	debts = {c: d for c, d in receivables().items() if d.amount > EPS}
	jobs = _jobs_owed(list(debts))
	out = {}
	for c, d in debts.items():
		mine = jobs.get(c, [])
		rest = round(d.amount - sum(j.left for j in mine), 2)
		out[c] = {"opening": max(0, rest), "credit": max(0, -rest),
			"jobs": [{k: j.get(k) for k in ("kind", "name", "title", "left", "state", "late", "date", "delivery")} for j in mine]}
	return out


def _supplier_docs(supplier):
	rows = frappe.db.sql("""select pi.name, pi.bill_no, pi.due_date, pi.posting_date, pi.outstanding_amount as due, pi.grand_total,
		(select coalesce(nullif(i.description, ''), i.item_name) from `tabPurchase Invoice Item` i where i.parent=pi.name order by i.idx limit 1) what
		from `tabPurchase Invoice` pi where pi.supplier=%s and pi.company=%s and pi.docstatus=1 and pi.is_return=0 and pi.outstanding_amount > %s
		order by ifnull(pi.due_date, pi.posting_date), pi.posting_date, pi.name""", (supplier, api._company(), EPS), as_dict=True)
	return [frappe._dict(kind="invoice", name=r.name, title=r.what or r.name, ref=r.bill_no or r.name, left=round(flt(r.due), 2), invoices=[r], rest=0,
		state="open", late=_late(r.due_date), date=str(r.due_date or r.posting_date)) for r in rows]


def _docs(party_type, party):
	return _customer_docs(party) if party_type == "Customer" else _supplier_docs(party)


# ---------------------------------------------------------------- credit
def _free_entries(party_type, party):
	"""Submitted payments with money tied to nothing. A receipt kept for an order still open is that order's money."""
	pay = "Receive" if party_type == "Customer" else "Pay"
	return frappe.db.sql("""select pe.name, pe.posting_date, pe.unallocated_amount as free, pe.atelier_order from `tabPayment Entry` pe
		left join `tabSales Order` so on so.name=pe.atelier_order
		where pe.docstatus=1 and pe.company=%s and pe.party_type=%s and pe.party=%s and pe.payment_type=%s and pe.unallocated_amount > %s
		and (ifnull(pe.atelier_order, '')='' or so.name is null or so.docstatus=2 or so.status='Closed' or so.per_billed >= 99.999)
		order by pe.posting_date, pe.creation""", (api._company(), party_type, party, pay, EPS), as_dict=True)


def supplier_credits(supplier=None):
	"""What each supplier holds of ours: paid and tied to no invoice, less what they gave back."""
	rows = frappe.db.sql("""select party, sum(if(payment_type='Pay', unallocated_amount, -unallocated_amount)) from `tabPayment Entry`
		where docstatus=1 and company=%s and party_type='Supplier' and unallocated_amount > 0 {0} group by party""".format("and party=%s" if supplier else ""),
		(api._company(), supplier) if supplier else (api._company(),))
	return {p: round(flt(a), 2) for p, a in rows if flt(a) > EPS}


def net_payables(supplier=None):
	"""Open supplier invoices, oldest first, each less the advance its supplier already holds. `outstanding` is the
	invoice's own balance, `amount` what we really still owe on it."""
	rows = frappe.db.sql("""select pi.name, pi.bill_no, pi.supplier, pi.supplier_name, pi.outstanding_amount as outstanding, pi.due_date,
		(select coalesce(nullif(i.description, ''), i.item_name) from `tabPurchase Invoice Item` i where i.parent=pi.name order by i.idx limit 1) what
		from `tabPurchase Invoice` pi where pi.docstatus=1 and pi.company=%s and pi.outstanding_amount > %s {0}
		order by pi.due_date asc, pi.posting_date asc, pi.name asc""".format("and pi.supplier=%s" if supplier else ""),
		(api._company(), EPS, supplier) if supplier else (api._company(), EPS), as_dict=True)
	credits = supplier_credits(supplier)
	for r in rows:
		used = min(flt(r.outstanding), credits.get(r.supplier, 0))
		credits[r.supplier] = round(credits.get(r.supplier, 0) - used, 2)
		r.amount = round(flt(r.outstanding) - used, 2)
	return rows


def receivables(customers=None):
	"""What each customer owes: the only place this is worked out, every page reads it from here.
	amount = the ledger + the part of open priced orders not invoiced yet. It is made of `invoiced` (open invoices),
	`unbilled` (still owed on those orders) and `opening` (an older debt entered by a journal), less `credit` (money he
	left with us, tied to no job). The credit counts against what is late first. A negative amount is his money."""
	company, only = api._company(), " and {0} in %(names)s" if customers is not None else ""
	args = {"company": company, "names": list(customers or []) or [""], "today": nowdate()}
	ledger = dict(frappe.db.sql(f"""select party, sum(debit-credit) from `tabGL Entry` where party_type='Customer' and is_cancelled=0
		and company=%(company)s {only.format("party")} group by party""", args))
	invoices = {r.customer: r for r in frappe.db.sql(f"""select customer, sum(outstanding_amount) due,
		max(greatest(datediff(date(%(today)s), due_date), 0)) late,
		sum(if(due_date < date(%(today)s), outstanding_amount, 0)) late_amount,
		sum(if(due_date < date(%(today)s) - interval 30 day, outstanding_amount, 0)) old_amount
		from `tabSales Invoice` where docstatus=1 and company=%(company)s and outstanding_amount > {EPS} {only.format("customer")}
		group by customer""", args, as_dict=True)}
	filters = {"docstatus": ["<", 2], "per_billed": ["<", 100], "status": ["!=", "Closed"]}
	if customers is not None:
		filters["customer"] = ["in", args["names"]]
	rows = api._order_rows(filters, limit=0)
	left = api._left_to_invoice(rows) if rows else {}
	gross, unbilled = {}, {}
	for o in rows:
		if not o.price_pending:
			gross[o.customer] = gross.get(o.customer, 0) + flt(o.grand_total) * (1 - flt(o.per_billed) / 100)
			unbilled[o.customer] = unbilled.get(o.customer, 0) + left[o.name]
	out = {}
	for c in {*ledger, *invoices, *gross}:
		inv = invoices.get(c) or frappe._dict()
		amount, docs = round(flt(ledger.get(c)) + gross.get(c, 0), 2), flt(inv.due) + unbilled.get(c, 0)
		credit = max(0, round(docs - amount, 2))
		late = max(0, round(flt(inv.late_amount) - credit, 2))
		out[c] = frappe._dict(customer=c, amount=amount, invoiced=round(flt(inv.due), 2), unbilled=round(unbilled.get(c, 0), 2),
			opening=max(0, round(amount - docs, 2)), credit=credit, late_amount=late, late=int(inv.late or 0) if late > EPS else 0,
			old_amount=max(0, round(flt(inv.old_amount) - credit, 2)))
	return out


def owed(rows=None):
	"""«على العملاء»: what they owe us together. A customer who is ahead of us lowers nobody else's debt."""
	return round(sum(max(0, r.amount) for r in (receivables() if rows is None else rows).values()), 2)


def customer_balance(customer):
	"""The same figure for one customer."""
	r = receivables([customer]).get(customer) or frappe._dict()
	return frappe._dict(total=flt(r.amount), running=flt(r.unbilled), invoiced=flt(r.invoiced), credit=flt(r.credit))


def _position(party_type, party):
	"""Balance, credit, and the part of the credit that can be tied to a document (money, not a credit note)."""
	free = round(sum(flt(e.free) for e in _free_entries(party_type, party)), 2)
	if party_type == "Customer":
		b = customer_balance(party)
		return frappe._dict(total=b.total, credit=b.credit, usable=min(free, b.credit))
	credit = supplier_credits(party).get(party, 0)
	owe = sum(flt(d.left) for d in _supplier_docs(party))
	return frappe._dict(total=round(owe - credit, 2), credit=credit, usable=min(free, credit))


@frappe.whitelist()
def payment_info(party_type, party):
	"""Everything the payment window shows for a customer or a supplier."""
	_need(party_type)
	frappe.get_doc(party_type, party).check_permission("read")
	docs = _docs(party_type, party)
	return {**_position(party_type, party), "name": party, "phone": frappe.db.get_value("Customer", party, "mobile_no") if party_type == "Customer" else None,
		"docs": [{k: d.get(k) for k in ("kind", "name", "title", "ref", "left", "state", "late", "date")} for d in docs]}


# ---------------------------------------------------------------- writing
def _lock(party_type, party):
	if frappe.flags.in_test:
		return
	key = hashlib.sha256(f"{frappe.local.site}:{api._company()}:{party_type}:{party}".encode()).hexdigest()
	if not frappe.db.sql("select get_lock(%s, 20)", f"atelier-party-{key[:40]}")[0][0]:
		frappe.throw(_("هناك دفعة أخرى تُسجَّل لهذا الحساب. أعد المحاولة بعد لحظة."))
	frappe.db.commit()


def _parts(party_type, party, parts):
	"""Check what the window sent against the books as they are now: [(document, amount)]."""
	parts = frappe.parse_json(parts) or []
	if not isinstance(parts, list) or not all(isinstance(p, dict) for p in parts):
		frappe.throw(_("توزيع الدفعة غير صالح"))
	for name in sorted({str(p.get("name")) for p in parts if p.get("kind") == "order"}):
		api.lock_order(name)
	dt, field = ("Sales Invoice", "customer") if party_type == "Customer" else ("Purchase Invoice", "supplier")
	frappe.db.sql(f"select name from `tab{dt}` where {field}=%s and docstatus=1 and outstanding_amount > 0 order by name for update", party)
	docs = {(d.kind, d.name): d for d in _docs(party_type, party)}
	out, seen = [], set()
	for p in parts:
		key = (p.get("kind"), p.get("name"))
		amount = round(api._amount(p.get("amount")), 2)
		doc = docs.get(key)
		if key in seen or amount <= 0:
			frappe.throw(_("توزيع الدفعة غير صالح"))
		seen.add(key)
		if not doc or abs(doc.left - api._amount(p.get("left"))) > EPS:
			frappe.throw(_("تغيّر الباقي على أحد الأسطر. لم يُسجَّل شيء. أغلق النافذة وافتحها من جديد."))
		if amount > doc.left + EPS:
			frappe.throw(_("المبلغ على «{0}» أكبر من الباقي ({1})").format(doc.title, frappe.format_value(doc.left, {"fieldtype": "Currency"})))
		out.append((doc, amount))
	return out


def _references(party_type, parts):
	"""Payment references: a job takes its invoices first, oldest due first, and the rest is an advance on the order."""
	dt = "Sales Invoice" if party_type == "Customer" else "Purchase Invoice"
	refs = []
	for doc, amount in parts:
		left = amount
		for inv in doc.invoices:
			take = round(min(left, flt(inv.due)), 2)
			if take > EPS:
				refs.append(frappe._dict(reference_doctype=dt, reference_name=inv.name, total_amount=flt(inv.grand_total),
					outstanding_amount=flt(inv.due), allocated_amount=take))
				left = round(left - take, 2)
		if left > EPS:
			total, paid = frappe.db.get_value("Sales Order", doc.name, ["grand_total", "advance_paid"])
			refs.append(frappe._dict(reference_doctype="Sales Order", reference_name=doc.name, total_amount=flt(total),
				outstanding_amount=round(flt(total) - flt(paid), 2), allocated_amount=left))
	return refs


def make_entry(party_type, party, amount, mode, refs, *, posting_date=None, account=None, amended_from=None):
	from erpnext.accounts.party import get_party_account

	company = api._company()
	receive = party_type == "Customer"
	fund = account or (api._in_account(mode, company) if receive else api._cash_account(mode, company))
	ledger = get_party_account(party_type, party, company)
	if not receive:
		api.ensure_funds(fund, amount)
	pe = frappe.get_doc({"doctype": "Payment Entry", "payment_type": "Receive" if receive else "Pay", "company": company,
		"party_type": party_type, "party": party, "paid_from": ledger if receive else fund, "paid_to": fund if receive else ledger,
		"paid_amount": amount, "received_amount": amount, "mode_of_payment": mode, "posting_date": posting_date or nowdate(),
		"reference_no": "—", "reference_date": nowdate(), "references": refs, "amended_from": amended_from})
	pe.insert()
	free = round(amount - sum(flt(r.allocated_amount) for r in refs), 2)
	if abs(flt(pe.unallocated_amount) - free) > EPS or abs(sum(flt(r.allocated_amount) for r in pe.references) - (amount - free)) > EPS:
		frappe.throw(_("تعذّر توزيع الدفعة كما اخترت. لم يُسجَّل شيء."))
	pe.submit()
	return pe.name


@frappe.whitelist(methods=["POST"])
def pay_party(party_type, party, amount, mode_of_payment, parts=None, credit=0, reference_no=None, reference_date=None):
	"""Record one payment spread over documents. `credit` is what the user agreed to leave untied."""
	_need(party_type)
	frappe.get_doc(party_type, party).check_permission("read")
	api._require_payment_mode(mode_of_payment)
	amount, credit = round(api._amount(amount), 2), round(api._amount(credit or 0), 2)
	if amount <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if mode_of_payment == "Cheque" and (not (reference_no or "").strip() or not reference_date):
		frappe.throw(_("أدخل رقم الصك وتاريخه"))
	_lock(party_type, party)
	chosen = _parts(party_type, party, parts)
	if credit < 0 or abs(sum(a for _d, a in chosen) + credit - amount) > EPS:
		frappe.throw(_("مجموع التوزيع لا يساوي المبلغ. راجع الأسطر."))

	def run():
		name = make_entry(party_type, party, amount, mode_of_payment, _references(party_type, chosen))
		return api._with_ref(name, reference_no, reference_date) if mode_of_payment == "Cheque" else name

	return api._as_cashier(run) if party_type == "Customer" else run()


@frappe.whitelist(methods=["POST"])
def use_credit(party_type, party, parts):
	"""Tie the party's credit to documents. No money moves: only the existing vouchers get their references."""
	_need(party_type)
	frappe.get_doc(party_type, party).check_permission("read")
	_lock(party_type, party)
	chosen = _parts(party_type, party, parts)
	total = round(sum(a for _d, a in chosen), 2)
	if total <= 0:
		frappe.throw(_("اختر ما يُخصم من الرصيد"))
	usable = _position(party_type, party).usable
	if total > usable + EPS:
		frappe.throw(_("الرصيد المتاح {0} فقط").format(frappe.format_value(usable, {"fieldtype": "Currency"})))
	refs = _references(party_type, chosen)

	def run():
		from erpnext.accounts.utils import reconcile_against_document

		for entry in _free_entries(party_type, party):
			free, rows = flt(entry.free), []
			pe = frappe.db.get_value("Payment Entry", entry.name, ["paid_from", "paid_to"], as_dict=True, for_update=True)
			for r in refs:
				take = round(min(free, flt(r.allocated_amount)), 2)
				if take <= EPS:
					continue
				rows.append(frappe._dict(voucher_type="Payment Entry", voucher_no=entry.name, voucher_detail_no=None,
					against_voucher_type=r.reference_doctype, against_voucher=r.reference_name,
					account=pe.paid_from if party_type == "Customer" else pe.paid_to, party_type=party_type, party=party, is_advance="Yes",
					dr_or_cr="credit_in_account_currency" if party_type == "Customer" else "debit_in_account_currency",
					unreconciled_amount=flt(entry.free), unadjusted_amount=flt(entry.free), allocated_amount=take, precision=2,
					exchange_rate=1, difference_amount=0, grand_total=r.total_amount, outstanding_amount=r.outstanding_amount))
				r.allocated_amount = round(flt(r.allocated_amount) - take, 2)
				r.outstanding_amount = round(flt(r.outstanding_amount) - take, 2)
				free = round(free - take, 2)
			if not rows:
				continue
			if entry.atelier_order:  # it was kept for an order now cancelled or closed
				frappe.db.set_value("Payment Entry", entry.name, "atelier_order", None, update_modified=False)
			reconcile_against_document(rows)
			frappe.get_doc("Payment Entry", entry.name).add_comment("Comment", _("وُزّع من رصيدها {0}").format(
				frappe.format_value(sum(x.allocated_amount for x in rows), {"fieldtype": "Currency"})))
		if sum(flt(r.allocated_amount) for r in refs) > EPS:
			frappe.throw(_("تعذّر توزيع الرصيد كاملًا. لم يُسجَّل شيء."))

	api._as_cashier(run) if party_type == "Customer" else run()
	return total


def respread(references, amount):
	"""The references of a corrected payment: each document keeps its share as far as the new amount goes, and a
	larger amount fills the same documents before it becomes credit."""
	left, refs = round(flt(amount), 2), []
	for r in references:
		doc = frappe.db.get_value(r.reference_doctype, r.reference_name, ["grand_total", "outstanding_amount"] if r.reference_doctype not in ("Sales Order", "Purchase Order")
			else ["grand_total", "advance_paid"], as_dict=True)
		owes = flt(doc.outstanding_amount) if r.reference_doctype not in ("Sales Order", "Purchase Order") else flt(doc.grand_total) - flt(doc.advance_paid)
		take = round(min(left, owes, flt(r.allocated_amount)), 2)
		if take > EPS:
			refs.append(frappe._dict(reference_doctype=r.reference_doctype, reference_name=r.reference_name, total_amount=flt(doc.grand_total),
				outstanding_amount=owes, allocated_amount=take))
			left = round(left - take, 2)
	for r in refs:
		more = round(min(left, r.outstanding_amount - r.allocated_amount), 2)
		if more > EPS:
			r.allocated_amount, left = round(r.allocated_amount + more, 2), round(left - more, 2)
	return refs
