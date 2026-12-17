"""One sales-margin policy. Costs in DZD, quantity in billable units."""
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP

CENT = Decimal("0.01")


def amount(value):
	number = Decimal(str(value))
	if not number.is_finite() or abs(number) > 10**12:
		raise ValueError("amount")
	return number


def cash(value):
	return amount(value).quantize(CENT, rounding=ROUND_HALF_UP)


def unit_price(cost, margin, units=1):
	cost, margin, units = map(amount, (cost, margin, units))
	if cost < 0 or not 0 <= margin < 100 or units <= 0:
		raise ValueError("price inputs")
	return (cost * 100 / ((100 - margin) * units)).quantize(CENT, rounding=ROUND_CEILING)


def summary(cost, units, margins, bid=None):
	cost, units = amount(cost), amount(units)
	result = dict(cost=float(cash(cost)), units=float(units), unitCost=float(cost / units),
		even=float(unit_price(cost, 0, units)), tiers={})
	for kind, margin in margins.items():
		unit = unit_price(cost, margin, units)
		total = cash(unit * units)
		result["tiers"][kind] = dict(unit=float(unit), total=float(total), target=float(margin),
			profit=float(cash(total-cost)))
	if bid is not None:
		sale = cash(bid)
		if sale <= 0:
			raise ValueError("offer")
		result.update(bid=float(sale), profit=float(cash(sale-cost)),
			margin=float(cash((sale-cost)*100/sale)))
	return result


def calculation(data, area, material_types):
	"""A missing price is different from an explicitly entered zero."""
	qty = amount(data["qty"])
	if qty <= 0:
		raise ValueError("qty")
	if area:
		w, h = amount(data["width"]), amount(data["height"])
		if min(w, h) <= 0:
			raise ValueError("dimensions")
		qty *= w*h
	waste = amount(data.get("waste_percent") or 0)
	if not 0 <= waste <= 100:
		raise ValueError("waste")
	total, missing, operations = Decimal(0), [], False
	for line in data["lines"]:
		if line.get("superseded"):
			continue
		if line.get("rate") in (None, "") or amount(line["qty"]) <= 0:
			missing.append(line["description"])
			continue
		rate = amount(line["rate"])
		if rate < 0:
			raise ValueError("negative rate")
		price = rate * amount(line["qty"])
		if line.get("source") == "montage":
			price = cash(price)
		elif line["cost_type"] in material_types:
			price *= 1 + waste/100
		else:
			operations = True
		total += price
	return total, qty, missing, operations
