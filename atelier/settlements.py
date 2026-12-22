"""Commercial concessions on issued invoices, with explicit links and no stock return."""
import frappe
from frappe import _
from frappe.utils import flt, nowdate


def custom_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
	fields = []
	for name, label, target in (
		("atelier_waiver_invoice", "الفاتورة الأصلية للتنازل", "Sales Invoice"),
		("atelier_waiver_order", "طلب التنازل", "Sales Order"),
		("atelier_waiver_payment", "دفعة التنازل", "Payment Entry"),
		("atelier_waiver_journal_ref", "قيد تسوية التخفيض", "Journal Entry"),
	):
		fields.append(dict(fieldname=name, label=label, fieldtype="Data" if name=="atelier_waiver_journal_ref" else "Link", options=None if name=="atelier_waiver_journal_ref" else target,
			insert_after="remarks", read_only=1, no_copy=1, hidden=1, module="Atelier"))
	create_custom_fields({"Sales Invoice": fields, "Payment Entry": [
		dict(fieldname="atelier_pending_waiver",label="خصم بانتظار الفوترة",fieldtype="Currency",
			read_only=1,no_copy=1,hidden=1,module="Atelier",insert_after="remarks")]}, update=True)


def notes(payment=None, order=None):
	if not frappe.db.has_column("Sales Invoice", "atelier_waiver_invoice"):
		return []
	filters = {"docstatus": 1, "atelier_waiver_invoice": ["is", "set"]}
	if payment:
		filters["atelier_waiver_payment"] = payment
	if order:
		filters["atelier_waiver_order"] = order
	return frappe.get_all("Sales Invoice", filters=filters,
		fields=["name", "grand_total", "atelier_waiver_invoice", "atelier_waiver_order", "atelier_waiver_journal_ref"])


def pending(names):
	if not names or not frappe.db.has_column("Payment Entry","atelier_pending_waiver"):
		return {}
	return dict(frappe.db.sql("""select atelier_order,sum(atelier_pending_waiver) from `tabPayment Entry`
		where docstatus=1 and payment_type='Receive' and atelier_order in %s and atelier_pending_waiver>0
		group by atelier_order""",[names]))


def consume(so, invoice):
	if not frappe.db.has_column("Payment Entry","atelier_pending_waiver"):
		return
	for payment, value in frappe.db.sql("""select name,atelier_pending_waiver from `tabPayment Entry`
			where docstatus=1 and payment_type='Receive' and atelier_order=%s and atelier_pending_waiver>0
			order by name for update""",so.name):
		part = round(min(flt(value), max(0,flt(invoice.reload().outstanding_amount))),2)
		if part:
			credit(invoice, so, payment, part)
			frappe.db.set_value("Payment Entry",payment,"atelier_pending_waiver",round(flt(value)-part,2))
		if issued_order(so.reload()) and flt(value)-part>0.005:
			frappe.throw(_("لا يمكن إتمام الفوترة قبل مطابقة التنازل مع الرصيد."))


def reserved_amount(payment):
	if not frappe.db.has_column("Payment Entry", "atelier_pending_waiver"):
		return 0
	return flt(frappe.db.get_value("Payment Entry", payment, "atelier_pending_waiver"))


def existing_amount(payment):
	return round(reserved_amount(payment)-sum(flt(n.grand_total) for n in notes(payment=payment)), 2)


def issued_order(so):
	return flt(so.per_billed) >= 99.999


def apply(so, payment, amount):
	from atelier import api
	api._require_waiver_admin()
	amount = round(flt(amount), 2)
	if amount <= 0:
		return
	pe = frappe.get_doc("Payment Entry", payment)
	if pe.docstatus != 1 or pe.party != so.customer or pe.company != so.company:
		frappe.throw(_("الدفعة لا تخص هذا الطلب."))
	existing = existing_amount(payment)
	if existing:
		if abs(existing - amount) <= 0.005:
			return
		frappe.throw(_("يوجد تنازل سابق مرتبط بهذه الدفعة."))
	row = api._order_rows({"name": so.name}, limit=1)[0]
	left = round(flt(so.grand_total)-flt(row.paid),2)
	partial = not issued_order(so) and (so.per_delivered or so.per_billed)
	if row.price_pending or so.status in ("Closed","On Hold") or (abs(left-amount)>0.005 and not (
		partial and amount<=left and abs(row.invoice_due-amount)<=0.005)):
		frappe.throw(_("تغيّر المستحق على الطلب. راجع العملية من جديد."))
	if not issued_order(so) and not partial:
		if so.discount_amount or so.additional_discount_percentage:
			frappe.throw(_("يوجد خصم سابق على الطلب."))
		api._set_receipt_discount(so, amount)
		pe.db_set("remarks", (pe.remarks or "") + f"\n{api._WAIVER_MARK}{amount:.2f}", update_modified=False)
	else:
		invoices = [d["name"] for d in api._order_docs(so)
			if d["doctype"] == "Sales Invoice" and flt(d["outstanding_amount"]) > 0.005]
		left = amount
		for name in invoices:
			invoice = frappe.get_doc("Sales Invoice", name)
			if invoice.is_return:
				continue
			part = round(min(left, flt(invoice.outstanding_amount)), 2)
			if part > 0:
				credit(invoice, so, payment, part)
				left = round(left-part, 2)
		if partial and left > 0.005:
			if not frappe.db.has_column("Payment Entry", "atelier_pending_waiver"):
				frappe.throw(_("يلزم تحديث إعدادات التنازل قبل حفظ الخصم."))
			if pe.atelier_order != so.name:
				frappe.throw(_("الدفعة غير مرتبطة مباشرة بالطلب."))
			pe.db_set("atelier_pending_waiver",left)
			left = 0
		if left > 0.005:
			frappe.throw(_("لم يكتمل توزيع التخفيض على فواتير الطلب."))
	api._sync_estimate(so)
	so.add_comment("Comment", _("تنازل عن الباقي {0} دج مع الدفعة {1}").format(amount, payment))


def _split(total, weights):
	if any(weight < 0 for weight in weights) or sum(weights) <= 0:
		frappe.throw(_("راجع أساس توزيع التخفيض."))
	result = []
	allocated = cumulative = 0
	for weight in weights:
		cumulative += weight
		target = round(total*cumulative/sum(weights), 2)
		result.append(round(target-allocated, 2))
		allocated = target
	return result


def credit(invoice, so, payment, amount):
	"""A standalone financial credit note, settled against its original invoice."""
	from atelier import returns
	if invoice.docstatus != 1 or invoice.is_return or invoice.customer != so.customer or invoice.company != so.company:
		frappe.throw(_("الفاتورة المرتبطة غير صالحة."))
	if invoice.currency != "DZD" or invoice.conversion_rate != 1:
		frappe.throw(_("تتطلب هذه الفاتورة تسوية خاصة بالعملة."))
	if any(i.sales_order != so.name for i in invoice.items):
		frappe.throw(_("الفاتورة تشمل طلبات أخرى. يجب تسويتها بشكل مستقل."))
	net = flt(invoice.net_total)
	taxes = [flt(t.tax_amount_after_discount_amount) for t in invoice.taxes]
	if net <= 0 or any(t < 0 for t in taxes) or abs(net+sum(taxes)-invoice.grand_total) > 0.005:
		frappe.throw(_("راجع تركيب الضرائب في الفاتورة قبل التسوية."))
	parts = _split(amount, [net, *taxes])
	net_part, tax_parts = parts[0], parts[1:]
	amounts = _split(net_part, [flt(i.net_amount) for i in invoice.items])
	rows = []
	for item, part in zip(invoice.items, amounts):
		if not part:
			continue
		number = "7092" if frappe.db.get_value("Item", item.item_code, "is_stock_item") else "7093"
		account = frappe.db.get_value("Account", dict(company=invoice.company, account_number=number, is_group=0), "name")
		if not account:
			frappe.throw(_("حساب التخفيض التجاري {0} غير مضبوط.").format(number))
		rows.append(dict(item_code="SRV-GENERAL", description="Remise commerciale · "+invoice.name,
			qty=-1, rate=part, income_account=account, cost_center=item.cost_center))
	if not rows:
		frappe.throw(_("لا يمكن توزيع مبلغ التخفيض."))
	cn = frappe.get_doc(dict(doctype="Sales Invoice", customer=invoice.customer, company=invoice.company,
		currency=invoice.currency, conversion_rate=invoice.conversion_rate, debit_to=invoice.debit_to,
		posting_date=nowdate(), is_return=1, update_stock=0, disable_rounded_total=1,
		update_outstanding_for_self=1, update_billed_amount_in_sales_order=0, update_billed_amount_in_delivery_note=0,
		atelier_waiver_invoice=invoice.name, atelier_waiver_order=so.name, atelier_waiver_payment=payment,
		remarks="Avoir commercial · "+invoice.name, items=rows))
	series = [x for x in (cn.meta.get_field("naming_series").options or "").split("\n") if "RET" in x]
	if series:
		cn.naming_series = series[0]
	for tax, part in zip(invoice.taxes, tax_parts):
		if part:
			cn.append("taxes", dict(charge_type="Actual", account_head=tax.account_head,
				description=tax.description, rate=tax.rate, tax_amount=-part, cost_center=tax.cost_center))
	cn.insert()
	if abs(flt(cn.grand_total)+amount)>0.005:
		frappe.throw(_("لم يتطابق مبلغ الإشعار الدائن."))
	cn.submit()
	journal = returns._settle(invoice.name, cn.name)
	cn.db_set("atelier_waiver_journal_ref", journal, update_modified=False)
	if abs(flt(cn.reload().outstanding_amount))>0.005:
		frappe.throw(_("لم تتم تسوية الإشعار الدائن بالكامل."))
	invoice.add_comment("Comment", _("إشعار دائن تجاري {0}").format(cn.name))
	return cn.name


def reverse(payment):
	from atelier import api
	if reserved_amount(payment):
		api._require_waiver_admin()
		frappe.db.set_value("Payment Entry",payment,"atelier_pending_waiver",0)
	for note in notes(payment=payment):
		api._require_waiver_admin()
		cn = frappe.get_doc("Sales Invoice", note.name)
		if not note.atelier_waiver_journal_ref:
			frappe.throw(_("مرجع تسوية التخفيض غير موجود."))
		journal = frappe.get_doc("Journal Entry", note.atelier_waiver_journal_ref)
		if journal.docstatus == 1:
			if {r.reference_name for r in journal.accounts} != {cn.name, note.atelier_waiver_invoice}:
				frappe.throw(_("مرجع تسوية التخفيض غير مطابق."))
			journal.cancel()
		cn.reload().cancel()
		api._sync_estimate(frappe.get_doc("Sales Order",note.atelier_waiver_order))


def net_reduction(order):
	if not frappe.db.has_column("Sales Invoice", "atelier_waiver_order"):
		return 0
	return -flt(frappe.db.sql("""select sum(net_total) from `tabSales Invoice`
		where docstatus=1 and is_return=1 and ifnull(atelier_waiver_invoice,'')!='' and atelier_waiver_order=%s""", order)[0][0])
