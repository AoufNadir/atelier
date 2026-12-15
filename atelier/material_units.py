"""Offline material conversions. Dimensions in mm, amounts in company currency."""
from decimal import Decimal, ROUND_HALF_UP


def positive(value):
	try:
		number = Decimal(str(value))
	except ArithmeticError as exc:
		raise ValueError("Invalid measurement") from exc
	if not number.is_finite() or number <= 0:
		raise ValueError("Expected a positive measurement")
	return number


def roll_area(width_mm, length_mm):
	return positive(width_mm) * positive(length_mm) / 1_000_000


def package_units(packages, units_per_package):
	count = positive(packages)
	if count != count.to_integral_value():
		raise ValueError("Expected whole packages")
	return count * positive(units_per_package)


def material_cost(net_amount, stock_quantity, consumed):
	amount = positive(net_amount) * positive(consumed) / positive(stock_quantity)
	return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
