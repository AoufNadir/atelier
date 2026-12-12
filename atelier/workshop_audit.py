"""Read-only review of historical payments, stock and print supplier costs."""
import frappe
from frappe import _
from frappe.utils import cint, getdate


@frappe.whitelist()
def workshop_audit(from_date, to_date, after=None, page_length=100):
	"""Orders are paged by name. Payment candidates are included on the first page."""
	from atelier import api, materials, simple, studio_production

	simple._manager_only()
	api._require("GL Entry")
	start, end = getdate(from_date), getdate(to_date)
	if start > end:
		frappe.throw(_("اختر فترة مراجعة صالحة."))
	company = api._company()
	filters = {"company": company, "docstatus": ["<", 2], "transaction_date": ["between", [start, end]]}
	if after:
		filters["name"] = [">", after]
	limit = min(200, max(1, cint(page_length)))
	orders = frappe.get_all("Sales Order", filters=filters, pluck="name", order_by="name asc", limit=limit + 1)
	unallocated, stock = [], []
	for name in orders[:limit]:
		so = frappe.get_doc("Sales Order", name)
		plans = studio_production.print_plans(so.items)
		if plans:
			suppliers = {plan["execution"]["supplier"] for plan in plans.values()}
			unallocated.extend({"order": name, **row} for row in studio_production.unallocated_bills(so.project)
				if row.scope != "other" and row.supplier in suppliers)
		if so.get("atelier_materials_done") and any(i.get("atelier_montage") for i in so.items):
			status = materials._order_materials(so)
			if status["status"] == "review":
				stock.append({"order": name, "can_reopen": status["can_reopen"],
					"expected": [{"item_code": r["item_code"], "qty": r["need"]} for r in status["rows"] if r.get("plan_ref")],
					"issued": materials._project_issues(so)})
	return {"duplicate_receipt_candidates": _legacy_receipts(company, start, end) if not after else [],
		"unallocated_print_invoices": unallocated, "stock_to_review": stock,
		"next_after": orders[limit - 1] if len(orders) > limit else None}


def _legacy_receipts(company, start, end):
	return frappe.db.sql("""with receipts as (
		select p.name, p.party, p.posting_date, p.mode_of_payment, p.paid_to, p.paid_amount,
			coalesce(nullif(p.atelier_order, ''), group_concat(distinct
				if(s.sales_order is not null, s.sales_order, r.reference_name)
				order by if(s.sales_order is not null, s.sales_order, r.reference_name)), '') as job
		from `tabPayment Entry` p
		left join `tabPayment Entry Reference` r on r.parent=p.name
		left join `tabSales Invoice Item` s on r.reference_doctype='Sales Invoice' and s.parent=r.reference_name
		where p.company=%s and p.docstatus=1 and p.party_type='Customer' and p.payment_type='Receive'
			and p.posting_date between %s and %s and ifnull(p.atelier_receipt_key,'')=''
		group by p.name, p.party, p.posting_date, p.mode_of_payment, p.paid_to, p.paid_amount, p.atelier_order
	)
	select party, posting_date, mode_of_payment, paid_to, paid_amount, job,
		count(*) matches, group_concat(name order by name) vouchers
	from receipts group by party, posting_date, mode_of_payment, paid_to, paid_amount, job
	having count(*)>1 order by posting_date desc, party""", (company, start, end), as_dict=True)
