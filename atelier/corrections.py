"""Reverse a mistaken purchase, sale or delivery through ERPNext's own cancellation methods."""

import hashlib
import json
from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import flt, getdate

from atelier import api, materials, returns, simple

TYPES = {
	"Purchase Invoice": "فاتورة مورد",
	"Purchase Order": "أمر شراء",
	"Sales Order": "بون طلب",
	"Quotation": "عرض سعر",
	"Sales Invoice": "فاتورة عميل",
	"Delivery Note": "بون تسليم",
	"Payment Entry": "دفعة",
	"Stock Entry": "صرف مواد",
	"Stock Reconciliation": "جرد مخزون",
	"Journal Entry": "مصروف",
}
SOURCES = {
	"purchase": "Purchase Invoice",
	"sale": "Sales Order",
	"delivery": "Sales Order",
	"sales_invoice": "Sales Invoice",
	"delivery_note": "Delivery Note",
	"stock_issue": "Stock Entry",
	"stock_count": "Stock Reconciliation",
	"payment": "Payment Entry",
	"expense": "Journal Entry",
}
SALES_CHILDREN = {
	"Sales Invoice": ("Sales Invoice Item", "sales_order"),
	"Delivery Note": ("Delivery Note Item", "against_sales_order"),
}


def _document(doctype, name, *, lock=False, draft=False):
	doc = frappe.get_doc(doctype, name, for_update=lock)
	if doc.company != api._company():
		frappe.throw(_("المستند يخص شركة أخرى"), frappe.PermissionError)
	if doc.docstatus != 1 and not (draft and doc.docstatus == 0):
		frappe.throw(_("المستند غير معتمد أو سبق إلغاؤه"))
	return doc


def _parents(child, filters):
	return sorted(set(frappe.get_all(child, filters={"docstatus": 1, **filters}, pluck="parent")))


def _order_name(kind, source):
	if kind in ("sale", "delivery"):
		return source.name
	field = {"sales_invoice": "sales_order", "delivery_note": "against_sales_order"}.get(kind)
	if not field:
		return None
	orders = {row.get(field) for row in source.items}
	if len(orders) != 1:
		frappe.throw(_("هذا المستند لا يخص طلبًا واحدًا. راجع بنوده في ERPNext."))
	return next(iter(orders))


def _standalone_sale_docs(kind, source, lock):
	if source.is_return:
		frappe.throw(_("صحّح مستند الإرجاع من ERPNext."))
	if kind == "sales_invoice":
		invoices = [source]
		note_names = {r.delivery_note for r in source.items if r.delivery_note}
		notes = [_document("Delivery Note", name, lock=lock) for name in sorted(note_names)]
		linked = _parents("Sales Invoice Item", {"delivery_note": ["in", list(note_names)]}) if note_names else []
		if set(linked) - {source.name}:
			frappe.throw(_("بون التسليم مرتبط بأكثر من فاتورة. راجعه في ERPNext."))
	else:
		notes = [source]
		note_names = {source.name}
		invoices = [_document("Sales Invoice", name, lock=lock) for name in _parents("Sales Invoice Item", {"delivery_note": source.name})]
	for doc in invoices + notes:
		_, field = SALES_CHILDREN[doc.doctype]
		if doc.customer != source.customer or doc.is_return or any(r.get(field) for r in doc.items):
			frappe.throw(_("هناك مستند لعملية بيع أخرى. راجع الارتباط في ERPNext."))
	if any({r.delivery_note for r in inv.items} - note_names for inv in invoices) and note_names:
		frappe.throw(_("تجمع الفاتورة هذا البون وبنودًا من عملية أخرى. راجعها في ERPNext."))
	return invoices + notes


def _sale_documents(kind, source, order, lock):
	full = kind in ("sale", "delivery")
	invoices = [
		_document("Sales Invoice", n, lock=lock)
		for n in _parents("Sales Invoice Item", {"sales_order": order.name})
		if not frappe.db.get_value("Sales Invoice", n, "is_return")
	]
	notes = [_document("Delivery Note", n, lock=lock) for n in _parents("Delivery Note Item", {"against_sales_order": order.name})]
	if not full:
		if kind == "sales_invoice":
			if source.is_return:
				frappe.throw(_("صحّح الفاتورة الدائنة من مسار الإرجاع في ERPNext."))
			selected_invoices = [source]
			selected_notes = {row.delivery_note for row in source.items if row.delivery_note}
		else:
			selected_notes = {source.name}
			selected_invoices = [inv for inv in invoices if any(row.delivery_note == source.name for row in inv.items)]
		# Older full deliveries can have an invoice mapped from the Sales Order instead of the Delivery Note.
		unlinked = [inv for inv in invoices if not any(row.delivery_note for row in inv.items) and not inv.update_stock]
		if unlinked and (kind == "delivery_note" or any(inv.name == source.name for inv in unlinked)):
			if len(invoices) == len(notes) == 1 and not invoices[0].update_stock:
				selected_invoices, selected_notes = invoices, {notes[0].name}
			elif notes:
				frappe.throw(_("توجد فواتير قديمة بلا مرجع بون واضح. راجع التسليم كاملًا من بطاقة الطلب."))
		if any({row.delivery_note for row in inv.items if row.delivery_note} - selected_notes for inv in selected_invoices):
			frappe.throw(_("الفاتورة تجمع عدة بونات تسليم. راجع التسليم كاملًا من بطاقة الطلب."))
		if any({row.delivery_note for row in inv.items} & selected_notes for inv in invoices if inv not in selected_invoices):
			frappe.throw(_("هذا البون مرتبط بعدة فواتير. راجع التسليم كاملًا من بطاقة الطلب."))
		invoices = selected_invoices
		notes = [note for note in notes if note.name in selected_notes]
	docs = invoices + notes
	if not docs and kind != "sale":
		frappe.throw(_("لا توجد فاتورة أو بون تسليم قابل للتصحيح"))
	for doc in docs:
		_, field = SALES_CHILDREN[doc.doctype]
		if doc.customer != order.customer or any(row.get(field) != order.name for row in doc.items):
			frappe.throw(_("المستند {0} يشمل طلبًا آخر. راجعه في ERPNext.").format(doc.name))
	return docs


def _item_to_stop(item, invoice, lock, zero_count=None):
	doc = frappe.get_doc("Item", item, for_update=lock)
	if doc.disabled or not doc.is_stock_item or not invoice.update_stock or any(row.item_code != item for row in invoice.items):
		frappe.throw(_("أوقف المادة من هذا التصحيح فقط عندما تخصها الفاتورة بالكامل."))
	reversing = [invoice.name, zero_count.name] if zero_count else [invoice.name]
	other_stock = frappe.db.exists("Stock Ledger Entry", {"item_code": item, "is_cancelled": 0, "voucher_no": ["not in", reversing]})
	other_orders = frappe.db.sql("""select i.parent from `tabPurchase Order Item` i join `tabPurchase Order` o on o.name=i.parent
		where i.item_code=%s and o.docstatus<2 and (o.docstatus=0 or o.per_billed<100)""", item, pluck=True)
	invoice_orders = {row.purchase_order for row in invoice.items if row.purchase_order}
	sales = frappe.db.exists("Sales Order Item", {"item_code": item, "docstatus": ["<", 2]})
	material_ref = frappe.db.exists("Sales Order Item", {"atelier_material": item, "docstatus": ["<", 2]}) if frappe.db.has_column("Sales Order Item", "atelier_material") else None
	if other_stock or sales or material_ref or set(other_orders) - invoice_orders:
		frappe.throw(_("للمادة حركات أو طلبات أخرى. صحّح الفاتورة مع إبقاء المادة."))
	return doc


def _purchase_zero_count(invoice, lock):
	"""Identify the simple case where a later count only zeroed this purchase."""
	if not invoice.update_stock or len(invoice.items) != 1:
		return None
	line = invoice.items[0]
	history = frappe.db.sql("""select voucher_type, voucher_no, actual_qty, qty_after_transaction
		from `tabStock Ledger Entry` where company=%s and item_code=%s and warehouse=%s and is_cancelled=0
		and posting_datetime >= timestamp(%s, %s)
		order by posting_datetime, creation limit 3""" + (" for update" if lock else ""),
		(invoice.company, line.item_code, line.warehouse, invoice.posting_date, invoice.posting_time), as_dict=True)
	if len(history) != 2:
		return None
	receipt, adjustment = history
	received = flt(receipt.actual_qty, 6)
	if ((receipt.voucher_type, receipt.voucher_no) != ("Purchase Invoice", invoice.name)
			or received <= 0 or flt(line.stock_qty, 6) != received or flt(receipt.qty_after_transaction, 6) != received
			or adjustment.voucher_type != "Stock Reconciliation" or flt(adjustment.qty_after_transaction, 6)):
		return None
	count = _document("Stock Reconciliation", adjustment.voucher_no, lock=lock)
	count.check_permission("read")
	if count.purpose != "Stock Reconciliation" or len(count.items) != 1:
		return None
	row = count.items[0]
	if ((row.item_code, row.warehouse) != (line.item_code, line.warehouse)
			or row.qty is None or flt(row.qty, 6) or flt(row.current_qty, 6) != received):
		return None
	from erpnext.stock.doctype.inventory_dimension.inventory_dimension import get_inventory_dimensions

	if any(line.get(dim.fieldname) or row.get(dim.fieldname) for dim in get_inventory_dimensions()):
		return None
	item = frappe.db.get_value("Item", line.item_code, ["has_serial_no", "has_batch_no", "stock_uom"], as_dict=True, for_update=lock)
	if item.has_serial_no or item.has_batch_no:
		return None
	if materials._cycles_ok() and frappe.db.exists("Material Cycle", {"item": line.item_code, "creation": [">=", f"{invoice.posting_date} {invoice.posting_time}"]}):
		return None
	pack = materials._cfg_of(line.item_code)
	if pack["pack_qty"]:
		other_warehouse = frappe.db.exists("Bin", {"item_code": line.item_code, "warehouse": ["!=", line.warehouse], "actual_qty": ["!=", 0]})
		if other_warehouse or (pack["closed"] and (line.uom != pack["pack"] or line.uom == item.stock_uom or pack["closed"] > flt(line.qty))):
			return None
	return count


def _bound_payments(docs, order, include_advances, lock):
	invoices = {doc.name: doc.doctype for doc in docs if doc.doctype in ("Sales Invoice", "Purchase Invoice")}
	targets = {(doctype, name) for name, doctype in invoices.items()}
	if include_advances:
		targets.add(("Sales Order", order.name))
	names = set()
	for doctype, name in sorted(targets):
		names.update(_parents("Payment Entry Reference", {"reference_doctype": doctype, "reference_name": name}))
		if frappe.db.exists("Journal Entry Account", {"docstatus": 1, "reference_type": doctype, "reference_name": name}):
			frappe.throw(_("يرتبط {0} بقيد يومية. راجع القيد في ERPNext قبل التصحيح.").format(name))
		# ERPNext can reconcile via the payment ledger even when a reference was entered from its Desk.
		linked_ledger = frappe.get_all("Payment Ledger Entry", filters={"against_voucher_type": doctype, "against_voucher_no": name,
			"delinked": 0, "voucher_type": ["in", ["Payment Entry", "Journal Entry"]]}, fields=["voucher_type", "voucher_no"])
		for row in linked_ledger:
			if frappe.db.get_value(row.voucher_type, row.voucher_no, "docstatus") != 1:
				continue
			if row.voucher_type == "Journal Entry":
				frappe.throw(_("يرتبط {0} بقيد يومية. راجع القيد في ERPNext قبل التصحيح.").format(name))
			names.add(row.voucher_no)
	if include_advances and frappe.db.has_column("Payment Entry", "atelier_order"):
		names.update(frappe.get_all("Payment Entry", filters={"docstatus": 1, "atelier_order": order.name}, pluck="name"))

	advances = {a.reference_name for doc in docs if doc.doctype == "Sales Invoice" for a in doc.advances if a.reference_type == "Payment Entry"}
	payments, retained = [], []
	for name in sorted(names):
		payment = _document("Payment Entry", name, lock=lock)
		refs = {(r.reference_doctype, r.reference_name) for r in payment.references if abs(flt(r.allocated_amount)) > 0.005}
		refs.update((r.against_voucher_type, r.against_voucher_no) for r in frappe.get_all("Payment Ledger Entry",
			filters={"voucher_type": "Payment Entry", "voucher_no": name, "delinked": 0,
				"against_voucher_type": ["in", ["Purchase Invoice", "Sales Invoice"]]}, fields=["against_voucher_type", "against_voucher_no"]))
		tag = payment.get("atelier_order")
		if order and not include_advances and (name in advances or ("Sales Order", order.name) in refs):
			retained.append(payment)
			continue
		if docs and docs[0].doctype == "Purchase Invoice":
			party_type, party, direction = "Supplier", docs[0].supplier, "Pay"
		else:
			party_type, party, direction = "Customer", (order or docs[0]).customer, "Receive"
		owned = payment.party_type == party_type and payment.party == party and payment.payment_type == direction
		if not owned or refs - targets or (tag and (not order or tag != order.name)):
			frappe.throw(_("الدفعة {0} مشتركة مع عملية أخرى. راجع تخصيصها قبل التصحيح.").format(name))
		if flt(payment.unallocated_amount) > 0.005 and not (include_advances and (tag == order.name or ("Sales Order", order.name) in refs)):
			frappe.throw(_("الدفعة {0} تتضمن رصيدًا غير مخصّص. راجع تخصيصها قبل التصحيح.").format(name))
		returns._active_payment(name)
		payments.append(payment)
	return payments, retained


def _associated_issues(order, *, lock):
	if not order.project:
		return []
	filters = {"docstatus": 1, "company": order.company, "purpose": "Material Issue", "project": order.project}
	if frappe.db.exists("Sales Order", {"project": order.project, "name": ["!=", order.name], "docstatus": ["<", 2]}):
		# On shared projects only the explicit app-generated order reference is conclusive.
		filters["remarks"] = _("مواد طلب {0}").format(order.name)
	names = frappe.get_all("Stock Entry", filters=filters, pluck="name", order_by="name")
	issues = [_document("Stock Entry", name, lock=lock) for name in names]
	return [doc for doc in issues if all(not row.project or row.project == order.project for row in doc.items)]


def _plan(kind, name, options, *, lock=False):
	spec = SOURCES.get(kind)
	if not spec:
		frappe.throw(_("نوع التصحيح غير صالح"))
	source = _document(spec, name, draft=kind == "sale")
	source.check_permission("read")
	order_name = _order_name(kind, source)
	if lock:
		orders = returns._payment_source(source)[0] if kind == "payment" else [order_name] if order_name else []
		for linked in sorted(orders):
			api.lock_order(linked)  # No writes may precede these Frappe order locks.
	source = _document(spec, name, lock=lock, draft=kind == "sale")
	order = _document("Sales Order", order_name, lock=lock, draft=kind == "sale") if order_name else None
	stop_item = purchase_order = column = zero_count = None
	issues = []
	can = {}

	if order:
		docs = _sale_documents(kind, source, order, lock)
		if kind == "sale" and order.project:
			# Supplier costs recorded on a job may represent a real outside purchase. Require a separate decision.
			costs = frappe.db.exists("Purchase Invoice Item", {"project": order.project, "docstatus": 1})
			if costs:
				frappe.throw(_("على هذا الطلب مشتريات مسجّلة لدى مورد. راجع فاتورة المورد أولًا."))
		if kind in ("sale", "delivery"):
			issues = _associated_issues(order, lock=lock)
			can["stock"] = bool(issues)
		if kind != "sale":
			cfg = simple.get_config()
			options_column = options.get("column")
			current = simple._column_for(order, cfg)
			column = next((col for col in cfg["columns"] if col["id"] == (options_column or current) and not col.get("deliver")), None)
			if options_column and column is None:
				frappe.throw(_("اختر عمود عمل يعود إليه الطلب"))
			column = column or next((col for col in cfg["columns"] if not col.get("deliver")), None)
	elif kind in ("sales_invoice", "delivery_note"):
		docs = _standalone_sale_docs(kind, source, lock)
	elif kind == "purchase":
		docs = [source]
		if source.is_return or any(row.purchase_receipt for row in source.items):
			frappe.throw(_("لهذه الفاتورة مرتجع أو استلام مستقل. راجع المستند المرتبط في ERPNext."))
		candidate = _purchase_zero_count(source, lock)
		if candidate:
			can["zero_count"] = candidate.name
		if options.get("zero_count"):
			if not candidate or options["zero_count"] != candidate.name:
				frappe.throw(_("تغيّرت حركات المخزون أو لم يعد الجرد قابلًا للعكس مع الفاتورة. أعد فتح التصحيح."))
			zero_count = candidate
		pos = {row.purchase_order for row in source.items if row.purchase_order}
		if len(pos) == 1 and all(row.purchase_order for row in source.items):
			po = _document("Purchase Order", next(iter(pos)), lock=lock)
			other_bills = set(_parents("Purchase Invoice Item", {"purchase_order": po.name})) - {name}
			other_receipts = _parents("Purchase Receipt Item", {"purchase_order": po.name})
			can["purchase_order"] = po.supplier == source.supplier and not (other_bills or other_receipts)
			if options.get("purchase_order") and can["purchase_order"]:
				purchase_order = po
		if options.get("purchase_order") and not purchase_order:
			frappe.throw(_("أمر الشراء له عمليات أخرى أو لا يوجد أمر مرتبط بالفاتورة."))
		if options.get("item"):
			stop_item = _item_to_stop(options["item"], source, lock, zero_count)
			if pos and not purchase_order:
				frappe.throw(_("ألغِ أمر الشراء المرتبط أيضًا إذا أردت إيقاف المادة."))
	else:
		docs = [source]
		if kind == "stock_issue" and source.purpose != "Material Issue":
			frappe.throw(_("هذا القيد ليس صرف مواد. راجع حركته في ERPNext."))
		if kind == "stock_count":
			for row in source.items:
				if materials._cfg_of(row.item_code)["pack_qty"]:
					frappe.throw(_("هذا الجرد يشمل لفّات أو رزمًا. صحّح العدد والكمية بجرد جديد."))
				last = frappe.db.get_value("Stock Ledger Entry", {"item_code": row.item_code, "warehouse": row.warehouse, "is_cancelled": 0},
					"voucher_no", order_by="posting_date desc, posting_time desc, creation desc")
				if last != source.name:
					frappe.throw(_("توجد حركة مخزون بعد هذا الجرد. راجع الكمية بجرد جديد."))
		if kind == "payment":
			returns._active_payment(name)
		if kind == "expense":
			if not is_simple_expense(source) or source.clearance_date:
				frappe.throw(_("صحّح هذا القيد أو التسوية البنكية من ERPNext."))

	for doc in docs:
		if doc.doctype in ("Sales Invoice", "Purchase Invoice", "Delivery Note") and frappe.db.exists(doc.doctype, {"return_against": doc.name, "docstatus": 1}):
			frappe.throw(_("على {0} مستند إرجاع أو قيد دائن. راجعه قبل التصحيح.").format(doc.name))
	payments, retained = _bound_payments(docs, order, kind == "sale", lock)
	if options.get("stock") and not can.get("stock"):
		frappe.throw(_("لا يوجد صرف مواد تابع لهذا الطلب يمكن عكسه."))
	# Restore the counted stock before ERPNext reverses the receipt.
	reversals = [*payments, *([zero_count] if zero_count else []), *docs, *(issues if options.get("stock") else [])]
	for doc in reversals:
		if doc.doctype == "Stock Entry" and doc.get("atelier_roll_id"):
			for row in doc.items:
				cfg = materials._cfg_of(row.item_code, lock=lock)
				if cfg["roll_id"] != doc.atelier_roll_id:
					frappe.throw(_("هذا الصرف يخص لفّة أُغلقت. راجع جرد المادة قبل عكس الصرف حتى لا يُضاف المتبقي إلى لفّة أخرى."))
	if purchase_order:
		reversals.append(purchase_order)
	if kind == "sale":
		if frappe.db.has_column("Quotation", "atelier_order"):
			names = frappe.get_all("Quotation", filters={"docstatus": 1, "atelier_order": order.name, "company": order.company,
				"quotation_to": "Customer", "party_name": order.customer, "atelier_kind": ["in", ["devis", "proforma"]]}, pluck="name", order_by="name")
			reversals.extend(_document("Quotation", n, lock=lock) for n in names)
		reversals.append(order)
	return frappe._dict(source=source, kind=kind, order=order, column=column, can=can, retained=retained,
		reversals=reversals, kept_issues=[] if options.get("stock") else issues, stop_item=stop_item, zero_count=zero_count)


def is_simple_expense(doc):
	if doc.voucher_type not in ("Cash Entry", "Bank Entry") or not doc.mode_of_payment or len(doc.accounts) != 2:
		return False
	expense, fund = sorted(doc.accounts, key=lambda row: flt(row.credit_in_account_currency))
	return (not any(row.party or row.reference_name for row in doc.accounts)
		and flt(expense.debit_in_account_currency) > 0 and flt(fund.credit_in_account_currency) > 0
		and frappe.db.get_value("Account", expense.account, "root_type") == "Expense"
		and frappe.db.get_value("Account", fund.account, "account_type") in ("Cash", "Bank"))


def _effect(plan, *, lock=False):
	from erpnext.accounts.utils import get_balance_on

	vouchers = sorted((d.doctype, d.name) for d in plan.reversals)
	company = plan.source.company
	balances = frappe.db.sql("""select g.account, a.account_name, a.account_type, g.party_type, g.party,
		sum(g.debit-g.credit) amount, sum(g.debit_in_account_currency-g.credit_in_account_currency) fund
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and (g.voucher_type,g.voucher_no) in %s
			and (g.party_type in ('Customer','Supplier') or a.account_type in ('Cash','Bank'))
		group by g.account, a.account_name, a.account_type, g.party_type, g.party
		order by g.account, g.party_type, g.party""", (company, vouchers), as_dict=True)
	funds, parties = defaultdict(float), defaultdict(float)
	fund_labels = {}
	for row in balances:
		if row.account_type in ("Cash", "Bank"):
			funds[row.account] -= flt(row.fund)
			fund_labels[row.account] = row.account_name
		if row.party_type and row.party:
			parties[row.party_type, row.party] -= flt(row.amount) if row.party_type == "Customer" else -flt(row.amount)
	if plan.order:
		order = plan.order
		# Profile balances include outstanding orders, even once an incorrect invoice has been reversed.
		unbilled = max(0, flt(order.grand_total) * (1 - flt(order.per_billed) / 100)) if order.docstatus == 1 else 0
		if plan.kind == "sale":
			parties["Customer", order.customer] -= unbilled
		else:
			parties["Customer", order.customer] += sum(flt(d.grand_total) for d in plan.reversals if d.doctype == "Sales Invoice")
	rows = []
	for (party_type, party), delta in sorted(parties.items()):
		sign = 1 if party_type == "Customer" else -1
		before = sign * flt(get_balance_on(party_type=party_type, party=party, company=company, in_account_currency=False))
		if party_type == "Customer":
			before += sum(flt(row.grand_total) * (1 - flt(row.per_billed) / 100) for row in api._order_rows(
				{"customer": party, "company": company, "docstatus": 1, "per_billed": ["<", 100], "status": ["!=", "Closed"]}, limit=0) if not row.price_pending)
		label = frappe.db.get_value(party_type, party, "customer_name" if party_type == "Customer" else "supplier_name")
		rows.append({"label": (_("حساب العميل «{0}»") if sign == 1 else _("ما علينا للمورد «{0}»")).format(label or party),
			"before": flt(before, 2), "after": flt(before + delta, 2), "unit": "money"})
	for account, delta in sorted(funds.items()):
		if lock:
			frappe.db.get_value("Account", account, "name", for_update=True)
		before = flt(get_balance_on(account))
		if delta < -0.005:
			api.ensure_funds(account, -delta)
		rows.append({"label": _("الصندوق «{0}»").format(fund_labels[account]),
			"before": flt(before, 2), "after": flt(before + delta, 2), "unit": "money"})
	stock = frappe.db.sql("""select item_code, warehouse, sum(actual_qty) qty,
		sum(case when voucher_type='Stock Reconciliation' then actual_qty else 0 end) count_qty,
		min(timestamp(posting_date, posting_time)) oldest from `tabStock Ledger Entry`
		where company=%s and is_cancelled=0 and (voucher_type,voucher_no) in %s
		group by item_code, warehouse order by item_code, warehouse""", (company, vouchers), as_dict=True)
	for row in stock:
		item, unit = frappe.db.get_value("Item", row.item_code, ["item_name", "stock_uom"])
		if plan.kind != "stock_count":
			later_count = frappe.db.sql("""select voucher_no from `tabStock Ledger Entry` where company=%s
				and item_code=%s and warehouse=%s and voucher_type='Stock Reconciliation' and is_cancelled=0
				and (voucher_type, voucher_no) not in %s
				and timestamp(posting_date, posting_time)>=%s limit 1""", (company, row.item_code, row.warehouse, vouchers, row.oldest))
			closed_pack = materials._cycles_ok() and frappe.db.exists("Material Cycle", {"item": row.item_code, "creation": [">=", row.oldest]})
			blockers = []
			if later_count:
				blockers.append(_("الجرد {0}").format(later_count[0][0]))
			if closed_pack:
				blockers.append(_("دورة العبوة {0}").format(closed_pack))
			if blockers:
				frappe.throw(_("يتعذّر تصحيح حركة «{0}» في «{1}». راجع {2} قبل المتابعة. إنشاء جرد جديد أو تصفير المخزون لا يلغي الفاتورة.").format(
					item, row.warehouse, "، ".join(blockers)))
		before = materials._on_hand(row.item_code, row.warehouse)
		qty = flt(row.qty)
		if plan.kind == "stock_count" and not qty:
			qty = sum(flt(i.qty) - flt(i.current_qty) for i in plan.source.items if i.item_code == row.item_code and i.warehouse == row.warehouse)
		if plan.zero_count and (row.item_code, row.warehouse) == (plan.zero_count.items[0].item_code, plan.zero_count.items[0].warehouse):
			# ERPNext can store zero as the SLE delta for a count. Use the confirmed count row.
			count_row = plan.zero_count.items[0]
			qty = qty - flt(row.count_qty) + flt(count_row.qty) - flt(count_row.current_qty)
		after = flt(before - qty, 6)
		if after < -0.000001:
			frappe.throw(_("رصيد «{0}» في {1} لا يكفي لعكس هذه الحركة. راجع الاستهلاك أو الجرد المرتبط أولًا.").format(item, row.warehouse))
		rows.append({"label": _("المخزون «{0}» · {1}").format(item, row.warehouse), "before": flt(before, 6), "after": after, "unit": unit})
	if plan.kind == "payment":
		allocations = defaultdict(float)
		for ref in plan.source.references:
			if ref.reference_doctype in ("Sales Invoice", "Purchase Invoice"):
				allocations[ref.reference_doctype, ref.reference_name] += flt(ref.allocated_amount)
		for (doctype, name), amount in sorted(allocations.items()):
			out = flt(frappe.db.get_value(doctype, name, "outstanding_amount"))
			rows.append({"label": _("الباقي على الفاتورة {0}").format(name), "before": flt(out, 2), "after": flt(out + amount, 2), "unit": "money"})
	for d in plan.reversals:
		title = "فاتورة شكلية" if d.doctype == "Quotation" and d.atelier_kind == "proforma" else TYPES[d.doctype]
		rows.append({"label": _(title) + " " + d.name, "before": _("معتمد") if d.docstatus == 1 else _("مسودة"), "after": _("ملغى")})
	for payment in plan.retained:
		rows.append({"label": _("تسبيق {0}").format(payment.name), "before": _("مقبوض"), "after": _("يبقى للطلب")})
	for doc in plan.kept_issues:
		rows.append({"label": _("صرف مواد {0}").format(doc.name), "before": _("مخصوم"), "after": _("يبقى مخصومًا")})
	if plan.stop_item:
		rows.append({"label": plan.stop_item.item_name, "before": _("نشطة"), "after": _("موقوفة")})
	if plan.column:
		rows.append({"label": _("بطاقة الطلب"), "before": _("الحالة الحالية"), "after": plan.column["name"]})
	frozen = frappe.db.get_value("Company", company, "accounts_frozen_till_date") if frappe.db.has_column("Company", "accounts_frozen_till_date") else None
	if frozen and any(d.get("posting_date") and getdate(d.posting_date) <= getdate(frozen) for d in plan.reversals):
		frappe.throw(_("هناك قيد في فترة مقفلة. صحّحه من الحسابات في الفترة الجارية."))
	return rows


def _review(kind, name, options, *, lock=False):
	if simple.app_role() != "manager":
		frappe.throw(_("تصحيح المستندات للمدير فقط"), frappe.PermissionError)
	options = frappe.parse_json(options) if options else {}
	if not isinstance(options, dict):
		frappe.throw(_("خيارات التصحيح غير صالحة"))
	plan = _plan(kind, name, options, lock=lock)
	if plan.can.get("zero_count") and not plan.zero_count:
		return plan, {"rows": [], "can": plan.can, "token": None}
	rows = _effect(plan, lock=lock)
	versions = [(d.doctype, d.name, str(d.modified)) for d in [*plan.reversals, *plan.retained, *plan.kept_issues]]
	encoded = json.dumps([kind, name, options, rows, versions], sort_keys=True, ensure_ascii=False)
	return plan, {"rows": rows, "can": plan.can, "token": hashlib.sha256(encoded.encode()).hexdigest()}


@frappe.whitelist()
def correction_preview(kind, name, options=None):
	return _review(kind, name, options)[1]


@frappe.whitelist(methods=["POST"])
def reverse_mistaken_record(kind, name, token, reason, options=None):
	reason = (reason or "").strip()[:140]
	if not reason:
		frappe.throw(_("اكتب سبب التصحيح"))
	plan, review = _review(kind, name, options, lock=True)
	if not review["token"] or token != review["token"]:
		frappe.throw(_("تغيّر أثر العملية. أعد معاينة التصحيح قبل التأكيد."))
	frappe.db.savepoint("atelier_reverse_record")
	try:
		for doc in plan.reversals:
			if doc.doctype == "Payment Entry":
				returns._cancel_payment_doc(doc, reason)
			elif doc.doctype in ("Purchase Invoice", "Purchase Order"):
				# Re-read a purchase order after its invoice's billing status has been refreshed.
				returns._cancel_supplier_purchase(frappe.get_doc(doc.doctype, doc.name), reason)
			else:
				doc.reload()
				if doc.docstatus == 0 and doc.doctype == "Sales Order":
					doc.db_set("docstatus", 2)
				else:
					doc.flags.ignore_permissions = True  # Manager gate and company checks are applied to the whole plan.
					doc.cancel()
				doc.add_comment("Comment", _("تصحيح تسجيل بالخطأ: {0}").format(reason))
		if plan.stop_item:
			materials.remove_material(plan.stop_item.name)
		if plan.order:
			_finish_sale(plan, reason)
	except Exception:
		frappe.db.rollback(save_point="atelier_reverse_record")
		raise
	return {"cancelled": [d.name for d in plan.reversals], "column": plan.column["id"] if plan.column else None,
		"item": plan.stop_item.name if plan.stop_item else None}


def _finish_sale(plan, reason):
	order = plan.order
	order.reload()
	if plan.kind == "sale":
		if order.project:
			frappe.db.set_value("Project", order.project, "status", "Cancelled")
		return
	for pe in plan.retained:
		if frappe.db.has_column("Payment Entry", "atelier_order") and not pe.get("atelier_order"):
			frappe.db.set_value("Payment Entry", pe.name, "atelier_order", order.name)
	values = {"atelier_archived": 0}
	if not plan.kept_issues and any(doc.doctype == "Stock Entry" for doc in plan.reversals):
		values["atelier_materials_done"] = 0
	if plan.column and flt(order.per_delivered) < 100:
		cfg = simple.get_config()
		column = plan.column["id"]
		values.update(atelier_column=column, atelier_stage="جديد" if column == cfg["columns"][0]["id"] else "طباعة")
		start = next((s["id"] for s in cfg.get("statuses", []) if not s.get("aside")), None)
		if start:
			values["atelier_status"] = start
	frappe.db.set_value("Sales Order", order.name, values)
	simple._log(order.name, _("صُحّح تسليم أو فوترة بالخطأ: {0}").format(reason))
