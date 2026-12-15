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
	return convert(length_mm, "mm", "m²", width_m=convert(width_mm, "mm", "m"))


def package_units(packages, units_per_package):
	count = positive(packages)
	if count != count.to_integral_value():
		raise ValueError("Expected whole packages")
	return count * positive(units_per_package)


def material_cost(net_amount, stock_quantity, consumed):
	amount = positive(net_amount) * positive(consumed) / positive(stock_quantity)
	return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

# Factors to metres, square metres, millilitres and grams respectively.
_UNITS = {
	"mm": ("length", "0.001"), "cm": ("length", "0.01"), "m": ("length", "1"),
	"mm²": ("area", "0.000001"), "cm²": ("area", "0.0001"), "m²": ("area", "1"),
	"ml": ("volume", "1"), "l": ("volume", "1000"),
	"g": ("mass", "1"), "kg": ("mass", "1000"),
}
_ALIASES = {
	"مم": "mm", "سم": "cm", "م": "m", "م طولي": "m", "مم²": "mm²", "سم²": "cm²",
	"م²": "m²", "sq m": "m²", "مل": "ml", "لتر": "l", "غ": "g", "كغ": "kg",
}


def convert(value, source, target, *, width_m=None):
	"""Convert positive quantities. Only roll width connects length and area."""
	def unit(name):
		key = str(name).strip().lower().replace("2", "²")
		try:
			return _UNITS[_ALIASES.get(key, key)]
		except KeyError as exc:
			raise ValueError("Unknown unit") from exc

	start, factor = unit(source)
	end, divisor = unit(target)
	base = positive(value) * Decimal(factor)
	if (start, end) == ("length", "area"):
		base *= positive(width_m)
	elif (start, end) == ("area", "length"):
		base /= positive(width_m)
	elif start != end:
		raise ValueError("Incompatible units")
	return base / Decimal(divisor)
