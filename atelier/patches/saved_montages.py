"""The list of saved montages starts with the ones already approved in open orders and offers. Safe to run again: a line keeps its one record."""

import frappe

from atelier import montage_saved


def execute():
	if not montage_saved.ready():
		return
	if frappe.db.has_column("Quotation", "atelier_offer"):
		for name in frappe.get_all("Quotation", filters={"docstatus": 0, "atelier_offer": ["like", '%"studio"%']}, pluck="name", order_by="modified"):
			doc = frappe.get_doc("Quotation", name)
			montage_saved.sync_offer(doc, doc.modified)
	if frappe.db.has_column("Sales Order Item", "atelier_montage"):
		for name, when in frappe.db.sql("""select distinct o.name, o.modified from `tabSales Order` o join `tabSales Order Item` i on i.parent=o.name
				where o.docstatus<2 and i.atelier_montage like '%"studio"%' order by o.modified"""):
			montage_saved.sync_order(name, when=when)
