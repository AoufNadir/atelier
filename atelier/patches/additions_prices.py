"""A workshop that already wrote its list of additions receives their prices, and the cut by machine beside the cut by hand.

Nothing it wrote is changed, except the name of the first «القص», which now has to say who cuts. Safe to run again: a list
whose rows have prices is left alone, and so is one that was emptied on purpose."""

import json

import frappe

from atelier import additions


def execute():
	try:
		rows = json.loads(frappe.db.get_default("atelier_list_additions") or "null")
	except ValueError:
		return
	if not rows or any("price" in r for r in rows):
		return
	names = {r.get("name") for r in rows}
	out = []
	for row in rows:
		if row.get("name") == "القص" and row.get("by") == "perimeter" and "قص يدوي" not in names:
			row = {**row, "name": "قص يدوي"}
		# what the client reads on his paper is new: counted one by one or by the hour, it says itself
		out.append({**row, "show": 1 if row.get("by") in ("step", "hour") else 0})
	kinds = [additions.cutting(r) for r in out]
	if "hand" in kinds and "machine" not in kinds:
		out.insert(kinds.index("hand") + 1, dict(additions.SKYCUT))
		if additions.WEED["name"] not in names:
			out.append(dict(additions.WEED))
	out = [{k: v for k, v in r.items() if k != "cut"} for r in additions.listed(out)]
	frappe.db.set_default("atelier_list_additions", json.dumps(out, ensure_ascii=False))
