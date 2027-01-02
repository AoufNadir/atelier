"""Cancelling an order and returning a delivered one: never by deleting a submitted document, always with the
document that reverses it, so the books stay readable.

- cancel_order: an order not delivered nor invoiced is cancelled; what the customer paid stays as his credit
  (an unallocated advance, used by his next invoice) or is paid back to him from a fund.
- create_return: a credit note on the order's invoice for the quantities chosen; when the customer then has money
  with us, it stays as credit or is paid back. Materials used are not put back in stock (spoiled printing).
"""

from datetime import timedelta

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate



def _manager():
	from atelier.simple import _manager_only

	_manager_only()


def _paid_on(so_name):
	"""Payments received for this order: linked to it, or kept on the customer with its name (priced later)."""
	linked = frappe.db.sql("""select sum(r.allocated_amount) from `tabPayment Entry Reference` r join `tabPayment Entry` pe on pe.name=r.parent
		where pe.docstatus=1 and r.reference_doctype='Sales Order' and r.reference_name=%s and ifnull(pe.atelier_order, '')!=%s""", (so_name, so_name))[0][0]
	tagged = frappe.db.sql("""select sum(paid_amount) from `tabPayment Entry` where docstatus=1 and payment_type='Receive' and atelier_order=%s""",
		so_name)[0][0] if frappe.db.has_column("Payment Entry", "atelier_order") else 0
	return flt(linked) + flt(tagged)  # a tagged payment is left out of the first sum, so nothing counts twice


def _refund(customer, amount, mode, remark):
	"""Money paid back to a customer: out of the fund of that payment method, against his account."""
	from erpnext.accounts.party import get_party_account

	company = api._company()
	amount = flt(amount)
	if amount <= 0:
		return None
	api._require_payment_mode(mode)
	api.ensure_funds(api._cash_account(mode, company), amount)
	pe = frappe.get_doc({"doctype": "Payment Entry", "payment_type": "Pay", "company": company, "posting_date": nowdate(),
		"party_type": "Customer", "party": customer, "mode_of_payment": mode,
		"paid_from": api._cash_account(mode, company), "paid_to": get_party_account("Customer", customer, company),
		"paid_amount": amount, "received_amount": amount, "reference_no": "—", "reference_date": nowdate(),
		"remarks": remark[:140]})
	pe.insert(ignore_permissions=True)
	pe.submit()
	return pe.name


def _refund_against(invoice, amount, mode, remark):
	"""Pay back a negative outstanding with a journal: the customer's account against that invoice, out of the
	fund of the payment method. The invoice closes to zero (a Payment Entry refuses negative allocations here)."""
	api._require_payment_mode(mode)
	si = frappe.get_doc("Sales Invoice", invoice)
	amount = flt(amount)
	api.ensure_funds(api._cash_account(mode, si.company), amount)
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Journal Entry", "company": si.company, "posting_date": nowdate(),
		"mode_of_payment": mode, "cheque_no": "—", "cheque_date": nowdate(), "user_remark": remark[:140], "accounts": [
			{"account": si.debit_to, "party_type": "Customer", "party": si.customer, "debit_in_account_currency": amount,
				"reference_type": "Sales Invoice", "reference_name": invoice},
			{"account": api._cash_account(mode, si.company), "credit_in_account_currency": amount}]})
	je.flags.ignore_permissions = True
	je.insert()
	je.submit()
	return je.name


def _settle(inv, cn):
	"""Set the credit note against what is still owed on the invoice (a Credit Note journal on the customer's
	account), so both close as far as they can. ERPNext may keep a return's outstanding on itself."""
	si = frappe.get_doc("Sales Invoice", inv)
	note = frappe.get_doc("Sales Invoice", cn)
	amount = min(flt(si.outstanding_amount), -flt(note.outstanding_amount))
	if amount <= 0.005:
		return None
	row = {"account": si.debit_to, "party_type": "Customer", "party": si.customer}
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Credit Note", "company": si.company, "posting_date": nowdate(),
		"user_remark": _("تسوية {0} مع {1}").format(cn, inv)[:140], "accounts": [
			dict(row, debit_in_account_currency=amount, reference_type="Sales Invoice", reference_name=cn),
			dict(row, credit_in_account_currency=amount, reference_type="Sales Invoice", reference_name=inv)]})
	je.flags.ignore_permissions = True
	je.insert()
	je.submit()
	return je.name


def _unlink_advances(so):
	"""Free the order's advances: they stay on the customer as unallocated payments."""
	try:
		from erpnext.accounts.utils import unlink_ref_doc_from_payment_entries

		unlink_ref_doc_from_payment_entries(so)
	except ImportError:
		pass
	rows = frappe.db.sql("""select r.name, r.parent, r.allocated_amount from `tabPayment Entry Reference` r
		where r.reference_doctype='Sales Order' and r.reference_name=%s""", so.name)
	for row, pe, alloc in rows:
		if flt(alloc):
			frappe.db.sql("""update `tabPayment Entry` set unallocated_amount=unallocated_amount+%s, total_allocated_amount=total_allocated_amount-%s
				where name=%s""", (flt(alloc), flt(alloc), pe))
		frappe.db.sql("delete from `tabPayment Entry Reference` where name=%s", row)
	if frappe.db.table_exists("Payment Ledger Entry"):
		frappe.db.sql("""update `tabPayment Ledger Entry` set against_voucher_type=voucher_type, against_voucher_no=voucher_no
			where against_voucher_type='Sales Order' and against_voucher_no=%s""", so.name)
	frappe.local.message_log = []  # erpnext's English "un-linked" note is not shown


@frappe.whitelist()
def cancel_info(name):
	_manager()
	so = frappe.get_doc("Sales Order", name)
	return {"name": so.name, "title": so.get("atelier_subject") or so.name, "customer": so.customer, "customer_name": so.customer_name,
		"total": flt(so.grand_total), "paid": _paid_on(so.name), "delivered": flt(so.per_delivered) > 0, "billed": flt(so.per_billed) > 0,
		"modes": [{"value": v, "label": l} for v, l in api._enabled_payment_modes()]}


@frappe.whitelist(methods=["POST"])
def cancel_order(name, refund_mode=None, reason=""):
	"""Cancel an order not delivered nor invoiced. refund_mode empty = what he paid stays his credit."""
	_manager()
	from atelier.simple import _log

	api.lock_order(name)
	so = frappe.get_doc("Sales Order", name)
	if so.docstatus == 2:
		frappe.throw(_("الطلب ملغى من قبل"))
	if flt(so.per_delivered) > 0 or flt(so.per_billed) > 0:
		frappe.throw(_("سُلِّم أو فُوتر هذا الطلب: استعمل «إرجاع / فاتورة دائنة» بدل الإلغاء"))
	paid = _paid_on(so.name)
	if refund_mode and paid > 0:
		api._require_payment_mode(refund_mode)
	reason = (reason or "").strip()[:140]
	if so.docstatus == 1:
		# the advance stays on the customer (unallocated) instead of blocking the cancellation
		frappe.db.set_single_value("Accounts Settings", "unlink_advance_payment_on_cancelation_of_order", 1)
		_unlink_advances(so)
		if frappe.db.has_column("Payment Entry", "atelier_order"):
			frappe.db.sql("update `tabPayment Entry` set atelier_order=null where atelier_order=%s", so.name)
		so.reload()
		so.ignore_linked_doctypes = tuple(so.get("ignore_linked_doctypes") or ()) + ("Payment Entry", "Payment Ledger Entry", "GL Entry")
		so.flags.ignore_permissions = True
		try:
			so.cancel()
		except frappe.LinkExistsError:
			frappe.db.rollback()
			frappe.throw(_("تعذّر إلغاء الطلب: ما زال مرتبطًا بمستند آخر معتمد (دفعة أو تسليم). لم يتغيّر شيء."))
	else:
		so.db_set("docstatus", 2, update_modified=True)  # a draft (priced later) is closed the same way, nothing posted
	if frappe.db.has_column("Payment Entry", "atelier_order"):
		frappe.db.sql("update `tabPayment Entry` set atelier_order=null where atelier_order=%s", so.name)
	if so.project and frappe.db.exists("Project", so.project):
		frappe.db.set_value("Project", so.project, "status", "Cancelled")
	refund = _refund(so.customer, paid, refund_mode, _("استرداد إلغاء طلب {0}").format(so.name)) if refund_mode and paid > 0 else None
	_log(so.name, _("ألغى الطلب") + (" — " + reason if reason else "") + (
		_(" · رُدّ {0}").format(frappe.format_value(paid, {"fieldtype": "Currency"})) if refund else (_(" · بقي ما دفعه رصيدًا له") if paid > 0 else "")))
	return {"cancelled": so.name, "refund": refund, "credit": 0 if refund else paid}


@frappe.whitelist()
def return_info(name):
	"""Lines that can still be returned, from every invoice of the order (a partial delivery makes several)."""
	_manager()
	invoices = _invoices_of(name)
	lines, outstanding, first = [], 0, None
	for inv in invoices:
		si = frappe.get_doc("Sales Invoice", inv)
		first = first or si
		returned = dict(frappe.db.sql("""select sii.sales_invoice_item, -sum(sii.qty) from `tabSales Invoice Item` sii join `tabSales Invoice` si on si.name=sii.parent
			where si.docstatus=1 and si.is_return=1 and si.return_against=%s group by sii.sales_invoice_item""", inv))
		lines += [{"row": i.name, "invoice": inv, "item_name": frappe.utils.strip_html(i.description or "") or i.item_name, "qty": flt(i.qty),
			"left": flt(i.qty) - flt(returned.get(i.name)), "rate": flt(i.rate),
			"whole": bool(frappe.db.get_value("UOM", i.uom, "must_be_whole_number"))} for i in si.items]
		notes = flt(frappe.db.sql("""select sum(outstanding_amount) from `tabSales Invoice` where docstatus=1 and is_return=1 and return_against=%s""", inv)[0][0])
		outstanding += flt(si.outstanding_amount) + notes
	return {"invoice": ", ".join(invoices), "invoices": invoices, "customer": first.customer, "customer_name": first.customer_name,
		"outstanding": outstanding, "lines": lines, "modes": [{"value": v, "label": l} for v, l in api._enabled_payment_modes()]}


def _invoices_of(so_name):
	invs = [r[0] for r in frappe.db.sql("""select distinct sii.parent from `tabSales Invoice Item` sii join `tabSales Invoice` si on si.name=sii.parent
		where sii.sales_order=%s and si.docstatus=1 and si.is_return=0 order by si.posting_date, si.creation""", so_name)]
	if not invs:
		frappe.throw(_("لا فاتورة لهذا الطلب بعد. الطلب غير المسلَّم يُلغى بدل أن يُرجَع."))
	return invs


def _invoice_of(so_name):
	return _invoices_of(so_name)[-1]


@frappe.whitelist(methods=["POST"])
def create_return(name, qtys, refund_mode=None, reason="", expected=None):
	"""Credit notes for qtys = {invoice row: qty}: one per invoice the rows belong to. Each is set against its
	invoice; with refund_mode, what the customer then has with us is paid back, otherwise it stays his credit."""
	_manager()
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import make_sales_return
	from atelier.simple import _log

	if refund_mode:
		api._require_payment_mode(refund_mode)
	api.lock_order(name)  # two returns at once must not both pass the «left to return» check
	qtys = api._document_quantities(qtys)
	if not qtys:
		frappe.throw(_("اختر كمية بند واحد على الأقل"))
	info = {l["row"]: l for l in return_info(name)["lines"]}
	api._check_remaining(info, qtys, expected)
	for row, q in qtys.items():
		if row not in info or q > info[row]["left"] + 1e-9:
			frappe.throw(_("كمية الإرجاع أكبر من الباقي في الفاتورة"))
		if info[row]["whole"] and q != int(q):
			frappe.throw(_("وحدة «{0}» لا تقبل الكسور: اكتب عددًا صحيحًا").format(info[row]["item_name"]))
	by_invoice = {}
	for row, q in qtys.items():
		by_invoice.setdefault(info[row]["invoice"], {})[row] = q
	made, total = [], 0
	for inv, rows in by_invoice.items():
		cn = make_sales_return(inv)
		# Invoice times may round up to the next second in MariaDB. Use the
		# persisted invoice as the lower bound even when the mapper left the date blank.
		day, clock = frappe.db.get_value("Sales Invoice", inv, ["posting_date", "posting_time"])
		issued = frappe.utils.get_datetime(f"{day} {clock or '00:00:00'}")
		if issued.microsecond:
			issued = issued.replace(microsecond=0) + timedelta(seconds=1)
		stamp = max(frappe.utils.now_datetime().replace(microsecond=0), issued)
		cn.set_posting_time = 1
		cn.posting_date = stamp.date()
		cn.posting_time = stamp.strftime("%H:%M:%S")
		cn.items = [i for i in cn.items if i.sales_invoice_item in rows]
		for i in cn.items:
			i.qty = -rows[i.sales_invoice_item]
		cn.update_stock = 0  # spoiled printing does not go back on the shelf
		# credit notes have their own number series (ACC-SINV-RET-…), so invoice numbers stay consecutive
		series = [x for x in (cn.meta.get_field("naming_series").options or "").split("\n") if "RET" in x]
		if series:
			cn.naming_series = series[0]
		if cn.meta.has_field("update_outstanding_for_self"):
			cn.set("update_outstanding_for_self", 0)  # the return lowers what is owed on the original invoice
		cn.disable_rounded_total = 1
		cn.remarks = ((reason or "").strip() or _("إرجاع"))[:140]
		cn.flags.ignore_permissions = True
		cn.insert()
		cn.submit()
		made.append(cn.name)
		total += -flt(cn.grand_total)
	# every credit note against its invoice (earlier returns too), so nothing is left open between them
	docs = []
	for inv in _invoices_of(name):
		notes = frappe.get_all("Sales Invoice", filters={"docstatus": 1, "is_return": 1, "return_against": inv}, pluck="name", order_by="creation")
		for n in notes:
			_settle(inv, n)
		docs += [inv] + notes
	# a credit left on one invoice's return (that invoice was already paid) settles the order's other open invoices
	invoices = _invoices_of(name)
	for n in [d for d in docs if d not in invoices]:
		for inv in invoices:
			if flt(frappe.db.get_value("Sales Invoice", n, "outstanding_amount")) < -0.005 and flt(frappe.db.get_value("Sales Invoice", inv, "outstanding_amount")) > 0.005:
				_settle(inv, n)
	# what the customer now has with us: the negative outstanding left on an invoice or a credit note
	neg = [(n, -flt(o)) for n in docs for o in [frappe.db.get_value("Sales Invoice", n, "outstanding_amount")] if flt(o) < -0.005]
	excess = sum(a for _n, a in neg)
	refund = None
	label = ", ".join(made)
	if refund_mode and excess > 0.005:
		refund = ", ".join(_refund_against(n, a, refund_mode, _("استرداد إرجاع {0}").format(label)) for n, a in neg)
	_log(name, _("إرجاع {0} بقيمة {1}").format(label, frappe.format_value(total, {"fieldtype": "Currency"}))
		+ (" — " + reason.strip()[:80] if (reason or "").strip() else ""))
	return {"credit_note": label, "amount": total, "refund": refund, "credit": 0 if refund else max(0, excess)}


# imported last: atelier.api imports this module at its end, so the import must not run before our functions exist


def _payment_source(pe):
	orders = {pe.get("atelier_order")} if pe.get("atelier_order") else set()
	orders.update(row.reference_name for row in pe.references if row.reference_doctype == "Sales Order")
	invoices = list(dict.fromkeys(row.reference_name for row in pe.references if row.reference_doctype == "Sales Invoice"))
	if invoices:
		orders.update(filter(None, frappe.get_all("Sales Invoice Item", {"parent": ["in", invoices], "sales_order": ["is", "set"]}, pluck="sales_order")))
	return orders, invoices


def _active_payment(name, *, lock=False, order=None):
	pe = frappe.get_doc("Payment Entry", name)
	if pe.company != api._company():
		frappe.throw(_("هذه الدفعة تخص شركة أخرى"), frappe.PermissionError)
	if lock:
		orders, _invoices = _payment_source(pe)
		if order:
			orders.add(order)
		# lock_order refreshes the transaction. Acquire every order lock before the correction writes anything.
		for linked in sorted(orders):
			api.lock_order(linked)
		status, clearance = frappe.db.get_value("Payment Entry", name, ["docstatus", "clearance_date"], for_update=True)
		if status != 1:
			frappe.throw(_("هذه الدفعة ملغاة من قبل"))
		if pe.mode_of_payment == "Cheque" and clearance:
			frappe.throw(_("هذا الصك حُصّل بالفعل. صحّحه من الحسابات."))
		pe.reload()
	if pe.docstatus != 1:
		frappe.throw(_("هذه الدفعة ملغاة من قبل"))
	frozen = frappe.db.get_value("Company", pe.company, "accounts_frozen_till_date") if frappe.db.has_column("Company", "accounts_frozen_till_date") else None
	if frozen and getdate(pe.posting_date) <= getdate(frozen):
		frappe.throw(_("هذه الدفعة في سنة مقفلة: صحّحها بقيد في السنة الجارية"))
	if pe.mode_of_payment == "Cheque" and pe.clearance_date:
		frappe.throw(_("هذا الصك حُصّل بالفعل. صحّحه من الحسابات."))
	return pe


def _customer_receipt(pe):
	if pe.payment_type != "Receive" or pe.party_type != "Customer":
		frappe.throw(_("هذا الإجراء مخصص للدفعات المقبوضة من العملاء"))
	return pe


@frappe.whitelist()
def customer_payment(name):
	"""Read the original values for the shared customer payment form."""
	_manager()
	api._require_waiver_admin()
	pe = _customer_receipt(_active_payment(name))
	orders, _invoices = _payment_source(pe)
	order = next(iter(orders)) if len(orders) == 1 else None
	from atelier import settlements
	pre = flt((pe.remarks or "").rsplit(api._WAIVER_MARK,1)[-1]) if api._WAIVER_MARK in (pe.remarks or "") else 0
	so = frappe.get_doc("Sales Order", order) if order else None
	waiver = settlements.existing_amount(pe.name) + (pre if so and not so.per_delivered and not so.per_billed else 0)
	return {"waive_amount": waiver, "name": pe.name, "customer": {"name": pe.party, "customer_name": pe.party_name},
		"amount": flt(pe.paid_amount), "mode": pe.mode_of_payment, "order": order,
		"order_title": frappe.db.get_value("Sales Order", order, "atelier_subject") if order else None,
		"reference_no": pe.reference_no if pe.reference_no != "—" else "", "reference_date": pe.reference_date}


def _cancel_payment_doc(pe, reason, *, outgoing=None):
	from atelier.simple import _log

	orders, _invoices = _payment_source(pe)
	if pe.payment_type == "Receive":
		api.ensure_funds(pe.paid_to, pe.paid_amount if outgoing is None else outgoing)
	from atelier import settlements
	settlements.reverse(pe.name)
	pe.flags.ignore_permissions = True
	pe.cancel()
	api.reverse_receipt_discount(pe)
	text = _("ألغى {0} دفعة {1} ({2}): {3}").format(frappe.utils.get_fullname(), frappe.format_value(pe.paid_amount, {"fieldtype": "Currency"}), pe.name, reason)
	if pe.party_type and pe.party:
		frappe.get_doc(pe.party_type, pe.party).add_comment("Comment", text)
	for order in sorted(orders):
		_log(order, text)
	return {"cancelled": pe.name, "party": pe.party_name}


def _supplier_purchase(kind, name, *, lock=False):
	_manager()
	doctype = {"po": "Purchase Order", "inv": "Purchase Invoice"}.get(kind)
	if not doctype:
		frappe.throw(_("نوع المستند غير صالح"))
	doc = frappe.get_doc(doctype, name, for_update=lock)
	doc.check_permission("read")
	if doc.company != api._company():
		frappe.throw(_("هذا المستند يخص شركة أخرى"), frappe.PermissionError)
	if doc.docstatus != 1:
		frappe.throw(_("هذا المستند غير مسجّل أو أُلغي من قبل"))
	if kind == "po" and (flt(doc.per_billed) > 0 or flt(doc.per_received) > 0):
		frappe.throw(_("على أمر الشراء استلام أو فاتورة. صحّح المستند المرتبط أولًا، ثم عُد إلى أمر الشراء."))
	if kind == "inv":
		paid = frappe.db.sql("""select distinct p.name from `tabPayment Entry Reference` r join `tabPayment Entry` p on p.name=r.parent
			where r.reference_doctype='Purchase Invoice' and r.reference_name=%s and p.docstatus=1""", name, pluck=True)
		if paid:
			frappe.throw(_("على هذه الفاتورة دفعة ({0}). ألغِ الدفعة أولًا من تبويب «الدفعات»، ثم عُد إلى الفاتورة.").format("، ".join(paid)))
	return doc


def _linked_purchase_prices_fixed():
	if not frappe.db.get_single_value("Buying Settings", "maintain_same_rate"):
		return False
	settings = frappe.get_cached_doc("Buying Settings")
	return settings.maintain_same_rate_action == "Stop" and settings.role_to_override_stop_action not in frappe.get_roles()


def _supplier_purchase_form(kind, doc):
	from atelier import materials, production

	external = production._external_item()
	allocated = kind == "inv" and bool(doc.items) and all(row.get("atelier_sales_line") for row in doc.items)
	service = bool(doc.items) and all(row.item_code == external for row in doc.items) and (len(doc.items) == 1 or allocated)
	stock = doc.update_stock if kind == "inv" else bool(doc.items and all(row.item_code != external for row in doc.items))
	from atelier.purchase_charges import read_charges
	freight, extras = read_charges(doc) if stock and kind=="inv" else (None,{})
	taxes = [t for t in doc.taxes if t not in (freight or [])]
	tax = taxes[0] if len(taxes) == 1 else None
	vat = kind == "inv" and stock and tax and tax.charge_type == "On Net Total" and tax.rate in (9, 19) and (tax.description or "").startswith("TVA ")
	if (not stock and not service) or (taxes and not vat) or flt(doc.discount_amount) or flt(doc.additional_discount_percentage):
		frappe.throw(_("هذه العملية فيها بنود أو رسوم خاصة. عدّلها من ERPNext للمحافظة على تفاصيلها."))
	if kind == "inv" and (doc.is_return or doc.is_paid or any(row.purchase_receipt for row in doc.items)):
		frappe.throw(_("هذه الفاتورة مرتبطة بقيد خاص. عدّلها من ERPNext للمحافظة على تفاصيلها."))
	if stock and {row.warehouse for row in doc.items} != {materials.store_for(doc.company)}:
		frappe.throw(_("هذه العملية تخص مخزنًا آخر. عدّلها من ERPNext للمحافظة على مكان المواد."))
	orders = {row.purchase_order for row in doc.items if kind == "inv" and row.purchase_order}
	if len(orders) > 1 or (orders and any(not row.purchase_order for row in doc.items)):
		frappe.throw(_("هذه الفاتورة تجمع أكثر من عملية شراء. عدّلها من ERPNext."))
	po = next(iter(orders), None)
	line = doc.items[0]
	sale = frappe.db.get_value("Sales Order", {"project": line.project}, ["name", "atelier_subject", "customer_name"], as_dict=True) if line.project else None
	lines = []
	if stock:
		for row in doc.items:
			detail = row.po_detail if po else None
			ordered, received = frappe.db.get_value("Purchase Order Item", detail, ["qty", "received_qty"]) if detail else (0, 0)
			ml = 1000
			if freight and materials._cfg_family(row.item_code)=="bottle" and (row.description or "").startswith("أساس التوزيع · "):
				parts = row.description.split(" · ")
				if len(parts)>3:
					ml = flt(parts[3])
			lines.append({"ml":ml, "item_code": row.item_code, "q": row.item_name, "n": flt(row.qty), "price": flt(row.rate), "uom_fixed": row.uom,
				"po_detail": detail, "ordered": flt(ordered), "left": max(flt(row.qty), flt(ordered) - flt(received) + flt(row.qty)),
				"create": None})
	return {**extras, "kind": kind, "mode": "svc" if service else "mat", "original": doc.name, "modified": str(doc.modified),
		"description": line.description or line.item_name, "amount": flt(doc.grand_total), "order": sale.name if sale else "",
		"original_order": sale, "allocated_print": allocated, "lines": lines, "account": (line.expense_account or "") if kind == "inv" else "",
		"schedule_date": str(doc.schedule_date) if kind == "po" and doc.schedule_date else "",
		"bill_no": (doc.bill_no or "") if kind == "inv" else "",
		"date": str(doc.posting_date) if kind == "inv" else "", "due_date": str(doc.due_date) if kind == "inv" and doc.due_date else "",
		"tva": flt(tax.rate) if vat else 0, "paid": "", "pay_mode": "", "pick_account": False,
		"purchase_order": po if service else None, "receive": po if stock else None,
		"price_locked": bool(po and _linked_purchase_prices_fixed())}


def _cancel_supplier_purchase(doc, reason):
	from atelier import materials

	reason = (reason or "").strip()[:140]
	if not reason:
		frappe.throw(_("اكتب سبب الإلغاء أو التصحيح"))
	doc.cancel()
	if doc.doctype == "Purchase Invoice" and doc.update_stock and not doc.is_return and frappe.db.has_column("Item", "atelier_packs"):
		for row in sorted(doc.items, key=lambda row: row.item_code):
			cfg, stock_uom = frappe.db.get_value("Item", row.item_code, ["atelier_packs", "stock_uom"], for_update=True)
			pack = materials.material_cfg(cfg)
			qty = flt(row.qty)
			if row.uom != stock_uom and row.uom == pack["pack"] and qty > 0 and abs(qty - round(qty)) < 1e-9:
				pack["closed"] = max(0, pack["closed"] - round(qty))
				materials._save_cfg(row.item_code, pack)
	doc.add_comment("Comment", _("أُلغي المستند: {0}").format(reason))
	return {"cancelled": doc.name, "supplier": doc.supplier}


@frappe.whitelist()
def supplier_purchase_for_edit(kind, name):
	return _supplier_purchase_form(kind, _supplier_purchase(kind, name))


@frappe.whitelist(methods=["POST"])
def cancel_supplier_order(name, reason=""):
	return _cancel_supplier_purchase(_supplier_purchase("po", name, lock=True), reason)


@frappe.whitelist(methods=["POST"])
def cancel_supplier_invoice(name, reason=""):
	return _cancel_supplier_purchase(_supplier_purchase("inv", name, lock=True), reason)


@frappe.whitelist(methods=["POST"])
def correct_supplier_purchase(kind, name, modified, changes, reason):
	"""Reverse the original and submit its amendment within the same request transaction."""
	from atelier import materials, simple

	doc = _supplier_purchase(kind, name, lock=True)
	if str(doc.modified) != modified:
		frappe.throw(_("تغيّر هذا المستند بعد فتحه. افتحه للتعديل من جديد."))
	current = _supplier_purchase_form(kind, doc)
	changes = frappe.parse_json(changes)
	stock = current["mode"] == "mat"
	if current["price_locked"] and not stock and abs(flt(changes.get("amount")) - current["amount"]) > 0.005:
		frappe.throw(_("السعر معتمد في أمر الشراء. ألغِ الفاتورة ثم صحّح أمر الشراء، وسجّل فاتورته مجددًا."))
	service = {k: changes.get(k) for k in ("description", "amount", "order")}
	if kind == "po":
		if stock:
			create = materials._create_material_po
			args = {"lines": changes.get("lines")}
		else:
			create, args = simple._create_purchase_order, service
		args["schedule_date"] = changes.get("schedule_date")
	else:
		args = {k: changes.get(k) for k in ("bill_no", "due_date", "paid", "mode")}
		if stock:
			create = materials._purchase_bill
			args.update({"lines": changes.get("lines"), "posting_date": changes.get("posting_date") or doc.posting_date,
				"expenses":changes.get("expenses",current.get("expenses")), "included":changes.get("included",current.get("included")), "tva_rate": changes.get("tva_rate"), "purchase_order": current["receive"]})
		else:
			create = simple._create_supplier_invoice
			args.update(service, account=changes.get("account"), purchase_order=current["purchase_order"])
	frappe.db.savepoint("atelier_amend_purchase")
	try:
		_cancel_supplier_purchase(doc, reason)
		result = create(doc.supplier, **args, original=doc)
	except Exception:
		frappe.db.rollback(save_point="atelier_amend_purchase")
		raise
	return result["invoice"] if isinstance(result, dict) else result


@frappe.whitelist(methods=["POST"])
def cancel_payment(name, reason=""):
	"""Reverse a mistaken payment while retaining its ledger history."""
	_manager()
	reason = (reason or "").strip()[:140]
	if not reason:
		frappe.throw(_("اكتب سبب الإلغاء"))
	return _cancel_payment_doc(_active_payment(name, lock=True), reason)


@frappe.whitelist()
def payment_cancel_effect(name):
	"""What cancelling a payment would change, before it is done: the party's balance, the box it went into
	or came out of, and the invoices it settled. Read only; «blocked» carries the reason it cannot be cancelled."""

	_manager()
	pe = frappe.get_doc("Payment Entry", name)
	blocked = None
	try:
		_active_payment(name)
	except frappe.ValidationError as e:
		blocked = str(e)
	amount = flt(pe.paid_amount)
	receive = pe.payment_type == "Receive"
	rows = []
	if pe.party_type and pe.party:
		bal = flt(api.balance_on(party_type=pe.party_type, party=pe.party, company=pe.company))
		owed = bal if pe.party_type == "Customer" else -bal  # what the customer owes us / what we owe the supplier
		if pe.party_type == "Customer":
			# as the app shows it: the ledger plus orders not invoiced yet (an advance on such an order sits as a credit)
			owed += sum(flt(o.grand_total) * (1 - flt(o.per_billed) / 100) for o in api._order_rows(
				{"customer": pe.party, "docstatus": 1, "per_billed": ["<", 100], "status": ["!=", "Closed"]}, limit=0) if not o.price_pending)
		rows.append({"label": (_("دين {0}") if pe.party_type == "Customer" else _("ما علينا لـ{0}")).format(pe.party_name or pe.party),
			"before": round(owed, 2), "after": round(owed + (amount if (pe.party_type == "Customer") == receive else -amount), 2), "up": True})
	account = pe.paid_to if receive else pe.paid_from
	if account and frappe.db.get_value("Account", account, "account_type") in ("Cash", "Bank"):
		have = flt(api.balance_on(account))
		after = have - amount if receive else have + amount
		rows.append({"label": _("الصندوق «{0}»").format(frappe.db.get_value("Account", account, "account_name")),
			"before": round(have, 2), "after": round(after, 2), "up": False, "short": receive and after < -0.005})
		if receive and after < -0.005 and not blocked:
			blocked = _("الرصيد في الصندوق أقل من مبلغ الدفعة")
	for ref in pe.references:
		if ref.reference_doctype in ("Sales Invoice", "Purchase Invoice") and flt(ref.allocated_amount):
			out = flt(frappe.db.get_value(ref.reference_doctype, ref.reference_name, "outstanding_amount"))
			rows.append({"label": _("الفاتورة {0}").format(ref.reference_name), "before": round(out, 2),
				"after": round(out + flt(ref.allocated_amount), 2), "up": True, "doc": True})
	mode = dict(api.all_modes()).get(pe.mode_of_payment, pe.mode_of_payment)
	return {"name": pe.name, "amount": amount, "party": pe.party_name or pe.party, "mode": mode,
		"date": str(pe.posting_date), "by": frappe.utils.get_fullname(pe.owner), "rows": rows, "blocked": blocked}


@frappe.whitelist(methods=["POST"])
def correct_customer_payment(name, customer, amount, mode_of_payment, sales_order=None, reference_no=None, reference_date=None, waive_amount=None):
	"""Reverse and replace a customer receipt in one transaction using its original posting date."""
	_manager()
	api._require_waiver_admin()
	from atelier import settlements
	api._require_payment_mode(mode_of_payment)
	amount = api._amount(amount)
	if amount <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if mode_of_payment == "Cheque" and (not (reference_no or "").strip() or not reference_date):
		frappe.throw(_("أدخل رقم الصك وتاريخه"))
	if not customer or not frappe.db.exists("Customer", customer):
		frappe.throw(_("اختر العميل"))
	pe = _customer_receipt(_active_payment(name, lock=True, order=sales_order))
	orders, invoices = _payment_source(pe)
	original_order = next(iter(orders)) if len(orders) == 1 else None
	pre = flt((pe.remarks or "").rsplit(api._WAIVER_MARK,1)[-1]) if api._WAIVER_MARK in (pe.remarks or "") else 0
	prior = pre + settlements.existing_amount(pe.name)
	waiver = prior if waive_amount is None else api._amount(waive_amount)
	if waiver < 0 or (waiver and not sales_order):
		frappe.throw(_("راجع التنازل والطلب المرتبط."))
	same = (pe.party == customer and flt(pe.paid_amount) == amount and pe.mode_of_payment == mode_of_payment
		and original_order == sales_order and (mode_of_payment != "Cheque" or (pe.reference_no == reference_no and getdate(pe.reference_date) == getdate(reference_date))))
	if same:
		if abs(prior - waiver) <= 0.005:
			return pe.name
		if pre:
			api.reverse_receipt_discount(pe)
			pe.db_set("remarks",pe.remarks.rsplit(api._WAIVER_MARK,1)[0].rstrip(),update_modified=False)
		settlements.reverse(pe.name)
		if waiver:
			settlements.apply(api._so_for(sales_order), pe.name, waiver)
		return pe.name
	account = pe.paid_to if pe.mode_of_payment == mode_of_payment else api._in_account(mode_of_payment, pe.company)
	outgoing = max(0, flt(pe.paid_amount) - amount) if account == pe.paid_to else flt(pe.paid_amount)
	if pe.mode_of_payment == mode_of_payment and mode_of_payment != "Cheque" and pe.party == customer:
		reference_no = reference_no or pe.reference_no
		reference_date = reference_date or pe.reference_date
	frappe.db.savepoint("atelier_correct_payment")
	try:
		_cancel_payment_doc(pe, _("استُبدلت بدفعة مصحّحة"), outgoing=outgoing)
		options = {"posting_date": pe.posting_date, "account": account}
		if not sales_order and not original_order and pe.references and pe.party == customer:
			from atelier import payments

			new = payments.make_entry("Customer", customer, amount, mode_of_payment, payments.respread(pe.references, amount), **options)
		else:
			new = api._record_payment(customer, amount, mode_of_payment, sales_order, order_locked=True, **options)
		api._with_ref(new, reference_no, reference_date)
		if waiver:
			settlements.apply(api._so_for(sales_order), new, waiver)
		frappe.get_doc("Payment Entry", new).add_comment("Comment", _("تصحيح للدفعة {0}").format(pe.name))
		pe.add_comment("Comment", _("الدفعة المصحّحة: {0}").format(new))
	except Exception:
		frappe.db.rollback(save_point="atelier_correct_payment")
		raise
	return new


def _supplier_payment(pe):
	if pe.payment_type != "Pay" or pe.party_type != "Supplier":
		frappe.throw(_("هذا الإجراء مخصص لما دُفع للموردين"))
	return pe


def supplier_payment(name):
	"""Read a payment to a supplier for the window that corrects it."""
	_manager()
	pe = frappe.get_doc("Payment Entry", name)
	why = None
	try:
		pe = _active_payment(name)
	except frappe.PermissionError:
		raise
	except frappe.ValidationError as e:
		why = str(e)
		frappe.clear_last_message()
	_supplier_payment(pe)
	return frappe._dict(journal=pe.name, why=why, supplier=pe.party, description=pe.party_name or pe.party, amount=flt(pe.paid_amount), mode=pe.mode_of_payment,
		date=str(pe.posting_date), reference_no=pe.reference_no if pe.reference_no != "—" else "", reference_date=str(pe.reference_date or ""))


@frappe.whitelist(methods=["POST"])
def correct_supplier_payment(name, amount, mode_of_payment, posting_date, reference_no=None, reference_date=None):
	"""Reverse and replace a payment to a supplier in one transaction: amount, box and date. The supplier and the invoices
	it settled stay; a smaller amount leaves them partly unpaid, a larger one fills them before it becomes his credit."""
	from atelier import capital, expense_edit, payments

	_manager()
	api._require_payment_mode(mode_of_payment)
	amount = api._amount(amount)
	if amount <= 0:
		frappe.throw(_("المبلغ يجب أن يكون أكبر من صفر"))
	if not posting_date or getdate(posting_date) > getdate(nowdate()):
		frappe.throw(_("راجع التاريخ"))
	if mode_of_payment == "Cheque" and (not (reference_no or "").strip() or not reference_date):
		frappe.throw(_("أدخل رقم الصك وتاريخه"))
	payments._lock("Supplier", _supplier_payment(_active_payment(name)).party)
	pe = _supplier_payment(_active_payment(name, lock=True))
	same_mode = pe.mode_of_payment == mode_of_payment
	twin = capital.twin_of(pe.company, pe.name)
	frappe.db.savepoint("atelier_correct_supplier_payment")
	try:
		_cancel_payment_doc(pe, _("استُبدلت بدفعة مصحّحة"))
		new = payments.make_entry("Supplier", pe.party, amount, mode_of_payment, payments.respread(pe.references, amount),
			posting_date=getdate(posting_date), account=pe.paid_from if same_mode else None, amended_from=pe.name)
		if mode_of_payment == "Cheque":
			api._with_ref(new, reference_no, reference_date)
		expense_edit._follow(pe.company, pe.name, new, amount, False, twin and dict(name=twin, date=posting_date))
		frappe.get_doc("Payment Entry", new).add_comment("Comment", _("تصحيح للدفعة {0}").format(pe.name))
		pe.add_comment("Comment", _("الدفعة المصحّحة: {0}").format(new))
	except Exception:
		frappe.db.rollback(save_point="atelier_correct_supplier_payment")
		raise
	return new


@frappe.whitelist(methods=["POST"])
def purge_mistaken_order(name):
	"""An order created by mistake, even delivered and invoiced: its invoices, delivery notes and the order itself are
	cancelled and deleted, as if it never existed (the customer's balance comes back). Refused once money was taken on
	it or a credit note was made: those stay in the books and the card is archived instead. The system admin only."""
	if frappe.session.user != "Administrator" and "System Manager" not in frappe.get_roles():
		frappe.throw(_("الحذف النهائي لمدير النظام فقط"), frappe.PermissionError)
	api.lock_order(name)
	so = frappe.get_doc("Sales Order", name)
	if _paid_on(name) > 0.005 or frappe.db.sql("""select 1 from `tabPayment Entry Reference` r join `tabSales Invoice Item` i
			on i.parent=r.reference_name where r.reference_doctype='Sales Invoice' and r.docstatus=1 and i.sales_order=%s limit 1""", name):
		frappe.throw(_("على هذا الطلب دفعة: لا يُحذف، أرشف البطاقة بدل ذلك"))
	invoices = sorted({r.parent for r in frappe.get_all("Sales Invoice Item", filters={"sales_order": name, "docstatus": ["<", 2]}, fields=["parent"])})
	if invoices and frappe.db.exists("Sales Invoice", {"return_against": ["in", invoices], "docstatus": ["<", 2]}):
		frappe.throw(_("لهذا الطلب فاتورة دائنة: لا يُحذف، أرشف البطاقة بدل ذلك"))
	notes = sorted({r.parent for r in frappe.get_all("Delivery Note Item", filters={"against_sales_order": name, "docstatus": ["<", 2]}, fields=["parent"])})
	project = so.project
	ledger = ("GL Entry", "Payment Ledger Entry", "Stock Ledger Entry", "Repost Item Valuation", "Serial and Batch Bundle")

	def drop(doctype, docname):
		doc = frappe.get_doc(doctype, docname)
		if doc.docstatus == 1:
			doc.ignore_linked_doctypes = tuple(doc.get("ignore_linked_doctypes") or ()) + ledger
			doc.flags.ignore_permissions = True
			doc.cancel()
		frappe.delete_doc(doctype, docname, force=1, ignore_permissions=True)

	frappe.db.savepoint("purge_order")
	try:
		for inv in invoices:
			drop("Sales Invoice", inv)
		for dn in notes:
			drop("Delivery Note", dn)
		for ce in frappe.get_all("Cost Estimate", filters={"sales_order": name}, pluck="name") if frappe.db.exists("DocType", "Cost Estimate") else []:
			frappe.delete_doc("Cost Estimate", ce, force=1, ignore_permissions=True)
		drop("Sales Order", name)
	except Exception:
		frappe.db.rollback(save_point="purge_order")
		raise
	# the job's project goes too when nothing else uses it (an expense charged to it keeps it)
	if project and not frappe.db.exists("Sales Order", {"project": project}) and not frappe.db.exists("GL Entry", {"project": project}):
		try:
			frappe.db.savepoint("purge_project")
			frappe.delete_doc("Project", project, force=1, ignore_permissions=True)
		except Exception:
			frappe.db.rollback(save_point="purge_project")
	return {"deleted": name, "invoices": invoices, "delivery_notes": notes}


@frappe.whitelist(methods=["POST"])
def undeliver_order(name, column):
	"""Undo a delivery made by mistake (management only): the delivery notes and invoices of the order are cancelled
	(they stay in the books as cancelled), and the card goes back to a work column. Advances paid on the order stay
	its advances. Refused when a payment was taken against the invoice or a credit note was made."""
	_manager()
	from atelier import simple

	api.lock_order(name)
	so = frappe.get_doc("Sales Order", name)
	if not flt(so.per_delivered) and not flt(so.per_billed):
		frappe.throw(_("هذا الطلب لم يُسلَّم"))
	cfg = simple.get_config()
	col = next((c for c in cfg["columns"] if c["id"] == column), None)
	if not col or col.get("deliver"):
		frappe.throw(_("اختر عمود عمل يعود إليه الطلب"))
	invoices = sorted({r.parent for r in frappe.get_all("Sales Invoice Item", filters={"sales_order": name, "docstatus": 1}, fields=["parent"])})
	if invoices and frappe.db.exists("Sales Invoice", {"return_against": ["in", invoices], "docstatus": 1}):
		frappe.throw(_("لهذا الطلب فاتورة دائنة: لا يُرجَع تسليمه"))
	# money taken at delivery is a payment against the invoice: it is cancelled first, on purpose, from its own screen
	taken = frappe.db.sql("""select distinct pe.name from `tabPayment Entry Reference` r join `tabPayment Entry` pe on pe.name=r.parent
		where pe.docstatus=1 and r.reference_doctype='Sales Invoice' and r.reference_name in %s
		and pe.name not in (select parent from `tabPayment Entry Reference` where reference_doctype='Sales Order' and reference_name=%s)""",
		(invoices or [""], name))
	advances = {r.reference_name for inv in invoices for r in frappe.get_doc("Sales Invoice", inv).get("advances") or []}
	taken = [t[0] for t in taken if t[0] not in advances]
	if taken:
		frappe.throw(_("قُبضت دفعة عند التسليم ({0}): ألغِ الدفعة أولًا ثم أرجع التسليم").format(", ".join(taken)))
	notes = sorted({r.parent for r in frappe.get_all("Delivery Note Item", filters={"against_sales_order": name, "docstatus": 1}, fields=["parent"])})
	ledger = ("GL Entry", "Payment Ledger Entry", "Stock Ledger Entry", "Repost Item Valuation", "Serial and Batch Bundle", "Payment Entry")
	for doctype, names in (("Sales Invoice", invoices), ("Delivery Note", notes)):
		for n in names:
			doc = frappe.get_doc(doctype, n)
			doc.ignore_linked_doctypes = tuple(doc.get("ignore_linked_doctypes") or ()) + ledger
			doc.flags.ignore_permissions = True
			doc.cancel()
	# the advances that the invoice had used are the order's again (its card shows them as paid)
	if advances and frappe.db.has_column("Payment Entry", "atelier_order"):
		for pe in advances:
			if frappe.db.get_value("Payment Entry", pe, "docstatus") == 1 and not frappe.db.get_value("Payment Entry", pe, "atelier_order"):
				frappe.db.set_value("Payment Entry", pe, "atelier_order", name)
	frappe.db.set_value("Sales Order", name, "atelier_archived", 0)
	simple.move_card(name, column)
	frappe.get_doc("Sales Order", name).add_comment("Info", _("أُرجع التسليم إلى «{0}»: أُلغيت الفاتورة {1} وبون التسليم {2}").format(
		col.get("name") or column, ", ".join(invoices) or "—", ", ".join(notes) or "—"))
	return {"column": column, "invoices": invoices, "delivery_notes": notes}



from atelier import api  # noqa: E402
