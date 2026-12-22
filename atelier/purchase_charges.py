"""Purchase charges use ERPNext's valuation entries, never a second stock movement."""
import re
from decimal import Decimal, ROUND_HALF_UP

import frappe
from frappe import _
from frappe.utils import flt

PREFIX = "مصاريف الشراء · "
CASH = "نقل ومصاريف شراء · "


def allocate(amount, weights):
	values = [Decimal(str(v)) for v in weights]
	total = sum(values)
	if not values or min(values) <= 0:
		frappe.throw(_("راجع أوزان توزيع المصاريف"))
	cumulative = previous = Decimal(0)
	result = []
	for value in values:
		cumulative += value
		target = (Decimal(str(amount)) * cumulative / total).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
		result.append(float(target - previous))
		previous = target
	return result


class PurchaseCharges:
	def distribute_actual_tax_amount(self, stock_and_asset_items, all_item_charges, stock_item_charges):
		taxes = [t for t in self.taxes if t.category in ("Valuation", "Valuation and Total") and t.charge_type == "Actual"]
		if taxes and all((t.description or "").startswith(PREFIX) for t in taxes) and not self.is_return:
			weights = [(r.description or "").split(" · ") for r in self.items]
			if all(w[0] == "أساس التوزيع" and len(w) >= 2 for w in weights):
				amount = sum(all_item_charges) + sum(stock_item_charges)
				return dict(zip([r.idx for r in self.items], allocate(amount, [w[1] for w in weights])))
		return super().distribute_actual_tax_amount(stock_and_asset_items, all_item_charges, stock_item_charges)

	def on_cancel(self):
		super().on_cancel()
		if self.is_return:
			return
		for t in self.taxes:
			if t.category == "Valuation" and (t.description or "").startswith(PREFIX):
				for name in frappe.get_all("Journal Entry", filters={"company": self.company, "user_remark": CASH+self.name, "docstatus": 1}, pluck="name"):
					je = frappe.get_doc("Journal Entry", name, for_update=True)
					if len(je.accounts) == 2 and any(a.account == t.account_head and abs(a.debit-t.tax_amount)<0.005 for a in je.accounts):
						je.cancel()


def prepare(inv, lines, expenses, included):
	from atelier import api, materials

	fees = frappe.parse_json(expenses) if expenses else []
	if fees == []:
		return
	if not isinstance(fees, list):
		frappe.throw(_("راجع مصاريف الشراء"))
	groups = {1: [], 0: []}
	total = 0
	for fee in fees:
		if not isinstance(fee,dict) or fee.get("included",included) not in (0,1):
			frappe.throw(_("راجع جهة دفع المصروف"))
		title = frappe.utils.strip_html(str(fee.get("name") or "")).strip()
		value = api._amount(fee.get("amount"))
		if not title or "، " in title or len(title)>80 or not 0 < value <= 1e10 or round(value, 2) != value:
			frappe.throw(_("أدخل اسم المصروف ومبلغًا موجبًا بدقة سنتيم"))
		groups[fee.get("included",included)].append((f"{title} ({value:.2f})",value))
		total += value
	account = frappe.db.get_value("Account", {"company": inv.company, "is_group": 0, "disabled": 0,
		"account_type": "Expenses Included In Valuation"}, "name")
	if not account:
		frappe.throw(_("اضبط حساب مصاريف تقييم المخزون أولًا"))
	kinds, quantities = [], []
	for item, source in zip(inv.items, lines):
		kind = materials._way(materials._cfg_family(item.item_code), frappe.db.get_value("Item", item.item_code, "stock_uom"))
		qty = item.qty * (item.conversion_factor or 1)
		if kind == "bottle":
			ml = flt(source.get("ml", 1000))
			if not 0 < ml <= 1e6:
				frappe.throw(_("راجع سعة القارورة"))
			qty *= ml
		kinds.append(kind)
		quantities.append(qty)
	units = [frappe.db.get_value("Item", i.item_code, "stock_uom") for i in inv.items]
	by_qty = len(set(zip(kinds, units))) == 1
	for r, q, kind, source in zip(inv.items, quantities, kinds, lines):
		weight = q if by_qty else round(r.qty*r.rate, 2)
		r.description = f"أساس التوزيع · {weight} · {r.item_code}"
		if kind=="bottle":
			r.description += f" · {flt(source.get('ml',1000))}"
	for supplier, entries in groups.items():
		if not entries:
			continue
		inv.append("taxes", {"category": "Valuation and Total" if supplier else "Valuation",
			"charge_type": "Actual", "add_deduct_tax": "Add", "tax_amount": round(sum(x[1] for x in entries),2),
			"cost_center": frappe.db.get_value("Company", inv.company, "cost_center"),
			"account_head": account, "description": PREFIX + "، ".join(x[0] for x in entries)})
	external = round(sum(x[1] for x in groups[0]),2)
	return account, external, allocate(round(total, 2), quantities if by_qty else [round(r.qty*r.rate, 2) for r in inv.items])


def read_charges(doc):
	rows = [r for r in doc.taxes if r.charge_type=="Actual" and r.category in ("Valuation", "Valuation and Total") and (r.description or "").startswith(PREFIX)]
	if not rows or len({r.category for r in rows}) != len(rows):
		return [], {}
	expenses = []
	for row in rows:
		included = row.category=="Valuation and Total"
		total = 0
		for part in row.description.removeprefix(PREFIX).split("، "):
			match = re.fullmatch(r"(.+) \(([0-9]+[.][0-9]{2})\)", part)
			if not match:
				return [], {}
			expenses.append(dict(name=match[1],amount=match[2],included=included))
			total += float(match[2])
		if abs(total-row.tax_amount)>0.005:
			return [], {}
	return rows, dict(expenses=expenses, included=all(x["included"] for x in expenses),
		feeMode=frappe.db.get_value("Journal Entry", {"user_remark": CASH+doc.name, "docstatus":1}, "mode_of_payment"))
