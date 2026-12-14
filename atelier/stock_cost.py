"""Current cost per stock UOM. Missing valuations must stay unpriced."""


def stock_rates(company, item_codes):
	import frappe
	from atelier.materials import store_for

	if not company or not item_codes:
		return {}
	warehouse = store_for(company)
	if not warehouse:
		return {}
	rows = frappe.db.sql("""
		select b.item_code, b.valuation_rate
		from tabBin b join tabWarehouse w on w.name=b.warehouse
		where w.company=%s and w.name=%s and w.disabled=0 and w.is_group=0
		and b.item_code in %s and b.actual_qty>0 and b.valuation_rate>0
	""", (company, warehouse, tuple(item_codes)))
	return {code: float(rate) for code, rate in rows}
