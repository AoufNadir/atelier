"""Offline workshop study. No ERP imports, no stock movements."""
from decimal import Decimal as D, InvalidOperation, ROUND_HALF_UP


def number(data, key, *, optional=False, zero=False, integer=False):
	raw = data.get(key)
	if optional and raw in (None, ""):
		return None
	try:
		n = D(str(raw).strip().replace(",", "."))
	except InvalidOperation:
		raise ValueError("راجع القيم الرقمية") from None
	if not n.is_finite() or n > 10**9 or n < 0 or (not zero and n == 0) or (integer and n != int(n)):
		raise ValueError("أدخل قيماً موجبة وكميات صحيحة")
	return int(n) if integer else n


def money(n):
	return float(n.quantize(D(".01"), rounding=ROUND_HALF_UP)) if n is not None else None


def operations(data, area, groups, cut=True):
	"""Time-based costs. Blank means unknown. Explicit zero means waived."""
	def rate(key):
		return number(data, key, optional=True, zero=True)

	def product(a, b):
		return None if a is None or b is None else a * b

	speed = number(data, "speed", optional=True)
	print_hours = area / speed if speed else None
	minutes = rate("cut_minutes") if cut else D(0)
	cut_hours = minutes * groups / 60 if minutes is not None else None
	setup = rate("setup")
	labour = rate("labour")
	indirect = rate("overhead")
	return {
		"ink": product(area, rate("ink")),
		"print": product(print_hours, rate("printer_hour")),
		"cut": product(cut_hours, rate("cutter_hour")) if cut else D(0),
		"work": product(labour, rate("hours")),
		"setup": setup,
		"overhead": indirect,
	}, print_hours, cut_hours


def profitability(costs, sales, target):
	missing = [name for name, value in costs.items() if value is None]
	partial = sum((v for v in costs.values() if v is not None), D(0))
	total = None if missing else partial
	profit = sales - total if sales is not None and total is not None else None
	if target is not None and target >= 100:
		raise ValueError("الهامش المستهدف يجب أن يكون أقل من 100٪")
	return {
		"missing": missing, "partial": money(partial), "total": money(total),
		"sales": money(sales), "profit": money(profit),
		"margin": money(profit * 100 / sales) if sales and profit is not None else None,
		"markup": money(profit * 100 / total) if total and profit is not None else None,
		"target_sale": money(total * 100 / (100 - target)) if total and target is not None else None,
		"costs": {key: money(value) for key, value in costs.items()},
	}
