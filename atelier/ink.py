"""Estimate ink from completed replacement intervals, never from purchased stock."""

from collections import defaultdict, deque

import frappe
from frappe.utils import flt


def printed_area(plan):
	"""Design rectangles on each actual impression, excluding feed and trim waste."""
	raw = plan.get("input") or {}
	if plan.get("kind") not in ("roll", "digital", "offset") or not raw.get("studio"):
		return 0
	from atelier.studio import layouts

	return round(sum(sum(flt(p[3]) * flt(p[4]) for p in pieces) * runs for pieces, runs in layouts(raw)) / 1_000_000, 9)


def sample_rates(events):
	"""Events arrive in installation/issue order. Opening a bottle starts, not ends, its cost."""
	meters = defaultdict(float)
	opened, samples = {}, defaultdict(lambda: deque(maxlen=5))
	for press, area, code, amount in events:
		if area > 0:
			meters[press] += flt(area)
			continue
		key = press, code
		if key in opened:
			start, cost = opened[key]
			distance = meters[press] - start
			if distance > 1e-9 and cost > 0:
				samples[key].append((distance, cost))
		opened[key] = meters[press], flt(amount)
	result = {}
	for press, code in opened:
		rows = samples[press, code]
		model = result.setdefault(press, {"rate": 0, "pending": 0, "cycles": 0})
		if not rows:
			model["pending"] += 1
			continue
		model["rate"] += sum(cost for _, cost in rows) / sum(area for area, _ in rows)
		model["cycles"] += len(rows)
	return result


def rates(company):
	if not frappe.db.has_column("Stock Entry", "atelier_ink_press"):
		return {}
	return sample_rates(frappe.db.sql("""
		select se.atelier_ink_press, coalesce(se.atelier_printed_area,0), d.item_code, d.amount
		from `tabStock Entry` se join `tabStock Entry Detail` d on d.parent=se.name
		where se.company=%s and se.docstatus=1 and se.stock_entry_type='Material Issue'
		and se.atelier_ink_press!='' and ifnull(se.atelier_printer_test,0)=0
		order by se.creation, se.name, d.idx""", company))


def estimate(plan, models):
	execution = plan.get("execution") or {}
	if execution.get("mode") != "inside":
		return None
	model = models.get(execution.get("press"), {})
	area = printed_area(plan)
	if not area or model.get("pending") or not model.get("rate"):
		return None
	return round(area * model["rate"], 2)
