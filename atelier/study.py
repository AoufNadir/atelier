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
	if data.get("allocate") is True:
		monthly = rate("monthly")
		capacity = number(data, "monthly_hours", optional=True)
		hours = rate("hours")
		indirect = monthly * hours / capacity if monthly is not None and capacity and hours is not None else None
	else:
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


def layout(data):
	n = number(data, "qty", integer=True)
	cols = number(data, "cols", integer=True)
	rows = number(data, "rows", integer=True)
	w, h, roll = (number(data, k) for k in ("width", "height", "roll"))
	gap, extra, side = (number(data, k, zero=True) for k in ("gap", "extra", "side"))
	if data.get("rotate") is True:
		w, h = h, w
	if n > 1_000_000 or rows * cols > 1_000_000 or max(w, h, roll, gap, extra, side) > 100000:
		raise ValueError("تجاوز حدود المحاكاة")
	across = cols * (w + gap) - gap
	along = rows * (h + gap) - gap
	if across + 2 * side > roll:
		raise ValueError("عدد الأعمدة يتجاوز عرض اللفّة بعد الهوامش")
	for field in ("printer_width", "cutter_width"):
		if field == "cutter_width" and data.get("cut") is False:
			continue
		limit = number(data, field, optional=True)
		if limit and roll > limit:
			raise ValueError("عرض اللفّة يتجاوز عرض التغذية المدخل")
	limit = number(data, "max_feed", optional=True)
	if limit and along + extra > limit:
		raise ValueError("طول المجموعة يتجاوز الحد المدخل")
	size = rows * cols
	groups = (n + size - 1) // size
	last = n - (groups - 1) * size
	last_rows = (last + cols - 1) // cols if data.get("short") is True else rows
	turned_cols = int((across + gap) // (h + gap))
	turned_rows = 0
	last_length = (h + gap) * last_rows - gap
	if data.get("mixed") is True and data.get("short") is True and turned_cols and last < size:
		# Search row counts only, never expand the individual stickers.
		end = min(last_rows, (last + turned_cols - 1) // turned_cols)
		if end > 10000:
			raise ValueError("عدد صفوف المجموعة المختلطة كبير جدًا")
		best = (last_length, 0, last_rows)
		for count in range(1, end + 1):
			straight = max(0, (last - turned_cols * count + cols - 1) // cols)
			best = min(best, (straight * (h + gap) + count * (w + gap) - gap, count, straight))
		last_length, turned_rows, last_rows = best
	length = ((groups - 1) * (along + extra) + last_length + extra) / 1000
	return {
		"groups": groups, "size": size, "last": last, "last_rows": last_rows,
		"turned_cols": turned_cols, "turned_rows": turned_rows, "last_pitch": last_length + extra,
		"slots": (groups - 1) * size + last_rows * cols + turned_rows * turned_cols, "across": across, "along": along,
		"pitch": along + extra, "side_mm": (roll - across) / 2,
		"length": length, "area": roll * length / 1000, "cut_m": 2 * (w + h) * n / 1000,
	}


def simulate(d, net=None, stock_qty=None):
	plan = layout(d)
	area = plan["area"]
	qty = number(d, "qty", integer=True)
	costs, printing, cutting = operations(d, area, plan["groups"], d.get("cut") is not False)
	if d.get("product") == "banner":
		count = number(d, "eyelets", zero=True, integer=True)
		unit = number(d, "eyelet_rate", optional=True)
		plan["eyelet_count"] = count * qty
		costs["eyelets"] = (unit * count * qty if unit else None) if count else D(0)
	if d.get("laminate") is True:
		rate = number(d, "film", optional=True)
		costs["film"] = rate * area if rate else None
	costs["material"] = area * D(str(net)) / D(str(stock_qty)) if net and stock_qty else None
	price = number(d, "price", optional=True)
	sale = price * (area if d.get("basis") == "area" else qty) if price else None
	report = profitability(costs, sale, number(d, "target", optional=True, zero=True))
	report.update({key: float(n) if isinstance(n, D) else n for key, n in plan.items()})
	report["print_hours"] = float(printing) if printing is not None else None
	report["cut_hours"] = float(cutting) if cutting is not None else None
	return report


def variance(plan, actual_area, actual_value):
	if actual_area is None:
		return None
	actual = D(str(actual_area))
	expected = D(str(plan["area"]))
	cost = plan["costs"]["material"]
	return {
		"area": float(actual), "delta": float(actual - expected),
		"percent": money((actual - expected) * 100 / expected),
		"value": money(D(str(actual_value))) if actual_value is not None else None,
		"cost_delta": money(D(str(actual_value)) - D(str(cost))) if cost is not None and actual_value is not None else None,
	}
