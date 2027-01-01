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


def purchases(company, item_codes):
	"""{code: {rate, previous, date, supplier, fees}} of the last purchase per stock unit: tax left out, carriage and other
	fees spread on it (`fees`). `previous` is the price on the
	invoice before it, so two lines of one invoice are never read as a rise."""
	import frappe
	from atelier.materials import store_for

	store = store_for(company) if company and item_codes else None
	if not store:
		return {}
	out, seen = {}, {}
	for r in frappe.db.sql("""select * from (
			select pii.item_code, pii.parent, (pii.base_net_amount + ifnull(pii.item_tax_amount, 0)) / pii.stock_qty as rate,
				ifnull(pii.item_tax_amount, 0)>0 as fees, pi.posting_date, pi.supplier_name,
				row_number() over (partition by pii.item_code order by pi.posting_date desc, pi.posting_time desc, pi.creation desc, pii.idx desc) as n
			from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent
			where pii.item_code in %(codes)s and pi.company=%(company)s and pii.warehouse=%(store)s and pi.docstatus=1
				and pi.update_stock=1 and pi.is_return=0 and pii.stock_qty>0 and pii.base_net_amount>0) r
		where n<=20 order by item_code, n""", {"codes": tuple(item_codes), "company": company, "store": store}, as_dict=True):
		if r.item_code not in out:
			out[r.item_code] = {"rate": float(r.rate), "previous": None, "date": str(r.posting_date), "supplier": r.supplier_name, "fees": bool(r.fees)}
			seen[r.item_code] = r.parent
		elif out[r.item_code]["previous"] is None and r.parent != seen[r.item_code]:
			out[r.item_code]["previous"] = float(r.rate)
	return out


def written(item_codes):
	"""The price written on the card of a material that was never bought here nor valued."""
	import frappe

	return {r.name: float(r.last_purchase_rate) for r in frappe.get_all("Item", filters={"name": ["in", list(item_codes) or [""]],
		"last_purchase_rate": [">", 0]}, fields=["name", "last_purchase_rate"])}


def sale_rates(company, item_codes):
	"""The price of a material that a selling price is built on: the last purchase, as the next one will cost about that;
	else its value in the store; else what was written on its card. The books keep the average: nothing here changes them."""
	if not item_codes:
		return {}
	return {**written(item_codes), **stock_rates(company, item_codes), **{c: p["rate"] for c, p in purchases(company, item_codes).items()}}
