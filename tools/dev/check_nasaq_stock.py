"""Run from frappe-bench/sites with ../env/bin/python - SITE, via stdin.

Keep the script and JSON ASCII for Windows PowerShell 5.1 pipelines.
No application upgrade, installation, SQL updates or automatic corrections.
"""

import json
import math
import sys

import frappe
from frappe.utils import cint, flt


def inspect_site():
	from atelier import api, materials

	company = api._company()
	store = materials.store_for(company)
	if not company or not store:
		raise RuntimeError("No default company or stock warehouse")
	digits = cint(frappe.db.get_default("float_precision")) or 2
	fields = {}
	for doctype, names in {
		"Stock Reconciliation Item": ["qty"],
		"Stock Entry Detail": ["qty", "transfer_qty"],
		"Purchase Invoice Item": ["qty", "stock_qty", "conversion_factor"],
		"Purchase Order Item": ["qty", "stock_qty", "conversion_factor"],
	}.items():
		row = frappe.get_doc({"doctype": doctype})
		for name in names:
			fields[doctype + "." + name] = min(digits, row.precision(name))

	advances = frappe.db.sql("""
		select pe.name as receipt, so.name as sales_order, pe.unallocated_amount as unused
		from `tabPayment Entry` pe join `tabSales Order` so on so.name=pe.atelier_order
		where pe.docstatus=1 and pe.payment_type='Receive' and pe.party_type='Customer'
		and pe.company=%s and so.docstatus=1 and so.per_billed>=100
		and pe.unallocated_amount>0.01 order by pe.posting_date, pe.name
	""", company, as_dict=True)
	rolls = frappe.db.sql("""
		select i.name as code, i.atelier_packs as packs, coalesce(b.actual_qty,0) as qty
		from tabItem i left join tabBin b on b.item_code=i.name and b.warehouse=%s
		where i.is_stock_item=1 and (i.atelier_family='roll' or
		(coalesce(i.atelier_family,'')='' and i.stock_uom in ('\u0645\u00b2','m\u00b2','m2')))
		order by i.name
	""", store, as_dict=True)
	issues = []
	for item in rolls:
		try:
			cfg = materials.material_cfg(item.packs)
			width, length, size, closed = (cfg[k] for k in ("width", "length", "pack_qty", "closed"))
			raw = json.loads(item.packs or "{}")
			parked = (raw.get("parked") or {}) if isinstance(raw, dict) else {}
			if not isinstance(parked, dict) or any(not 0 < area <= size for area in parked.values()):
				raise ValueError
			if parked and (not raw.get("roll_id") or raw["roll_id"] in parked):
				raise ValueError
			qty = flt(item.qty)
			if not all(math.isfinite(v) for v in (width, length, size, qty)):
				raise ValueError
		except (ValueError, TypeError, KeyError, AttributeError):
			issues.append({"item": item.code, "reason": "invalid_config"})
			continue
		if not qty and not closed and not parked:
			continue
		left = qty - closed * size - sum(parked.values())
		if min(width, length, size) <= 0 or abs(width * length - size) > 0.001 or closed < 0:
			reason = "check_dimensions"
		elif left < -1e-9:
			reason = "closed_exceeds_stock"
		elif left > size + 1e-9:
			reason = "multiple_or_unknown_open_rolls"
		elif abs(flt(qty, digits) - qty) > 1e-9:
			reason = "balance_would_round"
		else:
			continue
		issues.append({"item": item.code, "reason": reason, "qty": qty, "closed": closed, "pack_qty": size})

	# A reconciliation resets the running quantity. Compare other movements
	# with the preceding balance, without assuming an opening balance of zero.
	gaps = frappe.db.sql("""
		select item_code, voucher_no, posting_date, actual_qty, qty_after_transaction,
			qty_after_transaction - previous_qty - actual_qty as difference
		from (
			select item_code, voucher_no, voucher_type, posting_date, actual_qty, qty_after_transaction,
				lag(qty_after_transaction) over (partition by item_code, warehouse
					order by posting_date, posting_time, creation, name) as previous_qty
			from `tabStock Ledger Entry`
			where company=%s and warehouse=%s and is_cancelled=0
		) movements
		where voucher_type!='Stock Reconciliation'
			and abs(qty_after_transaction - previous_qty - actual_qty)>0.0000001
		order by posting_date, voucher_no
	""", (company, store), as_dict=True)
	effective = min(fields.values())
	return {
		"summary": {
			"float_precision": digits, "minimum_precision": effective,
			"keeps_2_173": flt(2.173, effective) == 2.173,
			"advance_reviews": len(advances), "roll_reviews": len(issues),
			"movement_reviews": len(gaps), "roll_items": len(rolls),
		},
		"company": company, "warehouse": store, "precision": fields,
		"advances": advances, "rolls": issues, "movements": gaps,
	}


if __name__ == "__main__":
	frappe.init(site=sys.argv[1])
	try:
		frappe.connect()
		frappe.db.rollback()
		frappe.db.sql("START TRANSACTION READ ONLY")
		try:
			result = inspect_site()
		finally:
			frappe.db.rollback()
		print(json.dumps(result, ensure_ascii=True, default=str, allow_nan=False))
	finally:
		frappe.destroy()
