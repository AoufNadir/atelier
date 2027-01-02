"""Workshop materials: one store, three moves. Each move is a standard ERPNext document."""
import json
import math
import re

import frappe
from frappe import _
from frappe.utils import cint, flt, nowdate

from atelier import api, ink

GROUP = "مواد"
INVENTORY_ACCOUNT_NUMBER = "311"  # Matières premières; the template default is a services account
OPENING_ACCOUNT_NUMBER = "11"


def setup(company):
	"""Point the store at a raw-material account, only if it has none yet."""
	store = store_for(company)
	account = frappe.db.get_value("Account", {"company": company, "account_number": INVENTORY_ACCOUNT_NUMBER, "is_group": 0})
	if store and account and not frappe.db.get_value("Warehouse", store, "account"):
		frappe.db.set_value("Warehouse", store, "account", account)


def store_for(company):
	return frappe.db.get_value("Warehouse", {"company": company, "warehouse_name": "Stores", "is_group": 0}) or frappe.db.get_value(
		"Warehouse", {"company": company, "is_group": 0, "disabled": 0}
	)


def _need(doctype):
	if not frappe.has_permission(doctype, "create"):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


def _material(item_code):
	item = frappe.db.get_value("Item", item_code, ["name", "item_name", "is_stock_item", "stock_uom"], as_dict=True)
	if not item or not item.is_stock_item:
		frappe.throw(_("مادة غير صالحة"))
	return item


def _quantity(qty):
	qty = flt(qty)
	if qty <= 0:
		frappe.throw(_("اكتب كمية أكبر من صفر"))
	return qty


def _on_hand(item_code, store, *, lock=False):
	return flt(frappe.db.get_value("Bin", {"item_code": item_code, "warehouse": store}, "actual_qty", for_update=lock))


def _check_quantity_precision(row, field, value):
	# The stock ledger rounds separately from the document's quantity fields.
	digits = min(cint(frappe.db.get_default("float_precision")) or 2, row.precision(field))
	rounded = flt(value, digits)
	if not math.isfinite(value) or (value and not rounded) or abs(rounded - value) > 1e-9:
		frappe.throw(_("دقة الكميات الحالية ستغيّر القيمة من {0} إلى {1}. راجع دقة الأعداد العشرية قبل التسجيل.").format(value, rounded))


def _check_receipt(doc):
	# Take item locks before balance locks, as for issues and opening rolls.
	if doc.doctype == "Purchase Invoice":
		for code in sorted({row.item_code for row in doc.items}):
			frappe.db.get_value("Item", code, "name", for_update=True)
	balances = {}
	for row in doc.items:
		_check_quantity_precision(row, "qty", row.qty)
		factor = row.conversion_factor or 1
		_check_quantity_precision(row, "conversion_factor", factor)
		amount = row.qty * factor
		_check_quantity_precision(row, "stock_qty", amount)
		if doc.doctype == "Purchase Invoice":
			key = (row.item_code, row.warehouse)
			if key not in balances:
				balances[key] = _on_hand(*key, lock=True)
			balances[key] += amount
			_check_quantity_precision(row, "stock_qty", balances[key])


FAMILIES = ("roll", "bottle", "count", "area", "length", "volume", "weight")
WAYS = {"roll": "م²", "bottle": "قارورة"}  # stock unit fixed by the way; "count" keeps the unit chosen


def material_cfg(raw):
	"""Stored in atelier_packs: {width, length, pack, pack_qty, waste} (older rows: a list of packs)."""
	try:
		v = json.loads(raw or "{}")
	except ValueError:
		v = {}
	if isinstance(v, list):
		p = v[0] if v else {}
		v = {"width": p.get("width"), "length": p.get("length"), "pack": p.get("name"), "pack_qty": p.get("qty")}
	color = v.get("color") or ""
	return {"width": flt(v.get("width")), "length": flt(v.get("length")), "pack": (v.get("pack") or "")[:40],
		"pack_qty": flt(v.get("pack_qty")), "waste": flt(v.get("waste")),
		"color": color if isinstance(color, str) and color.startswith("#") and len(color) in (4, 7) else "",
		"kind": (v.get("kind") or "")[:40], "gsm": flt(v.get("gsm")), "grain": v.get("grain") if v.get("grain") in ("long", "short") else "", "size": (v.get("size") or "")[:30], "section": (v.get("section") or "")[:60],
		"checked": str(v.get("checked") or "")[:10], "min_ok": flt(v.get("min_ok")), "print_grade": " ".join(str(v.get("print_grade") or "").split())[:80],
		"parked": v.get("parked") or {}, "roll_id": v.get("roll_id"), "closed": cint(v.get("closed")), "opens": (v.get("opens") or [])[-12:] if isinstance(v.get("opens"), list) else []}


def _parked(cfg):
	return sum(cfg.get("parked", {}).values())


def open_roll_length(cfg, on_hand):
	width, nominal, pack = (cfg[key] for key in ("width", "length", "pack_qty"))
	if min(width, nominal, pack) <= 0 or abs(pack - width * nominal) > 0.001:
		return None
	left = on_hand - _parked(cfg) - cfg["closed"] * pack
	if left < -1e-9 or left > pack + 1e-9:
		return None
	return max(0, left / width)


def _packs(packs):
	"""Purchase units of a material: [{name, qty}] where qty is in the stock unit (a roll of 3.20 × 50 = 160 م²)."""
	out, seen = [], set()
	p_all = frappe.parse_json(packs) or []
	if isinstance(p_all, dict):
		p_all = [p_all]
	for p in p_all:
		if not isinstance(p, dict):
			continue
		n, q = (p.get("name") or "").strip()[:60], flt(p.get("qty"))
		if n and q > 0 and n not in seen:
			seen.add(n)
			row = {"name": n, "qty": q}
			if flt(p.get("width")) > 0 and flt(p.get("length")) > 0:
				row.update({"width": flt(p["width"]), "length": flt(p["length"])})
			out.append(row)
	return out


def _has(field):
	"""The unit fields come with migrate; create them on first use so a site that was not migrated yet never loses a setting."""
	if not frappe.db.has_column("Item", field):
		custom_fields()
		frappe.clear_cache(doctype="Item")
	return frappe.db.has_column("Item", field)


def _set_units(item_code, family=None, packs=None):
	old = _cfg_of(item_code, lock=True)
	if old["parked"] and family not in (None, "roll"):
		frappe.throw(_("توجد لفّات محفوظة لهذا الصنف."))
	vals = {}
	if family is not None and _has("atelier_family"):
		vals["atelier_family"] = family if family in FAMILIES else ""
	if packs is not None and _has("atelier_packs"):
		p = frappe.parse_json(packs)
		if isinstance(p, dict):
			c = material_cfg(json.dumps({"print_grade": old["print_grade"], "grain": old["grain"], **p, "closed": p.get("closed", old["closed"]), "opens": old["opens"], "roll_id": old["roll_id"], "parked": old["parked"], "checked": old["checked"], "min_ok": old["min_ok"]}))
			if family == "roll" and c["width"] > 0 and c["length"] > 0:
				c["pack"], c["pack_qty"] = c["pack"] or "لفّة", round(c["width"] * c["length"], 9)
			if old["parked"] and any(old[k] != c[k] for k in ("width", "length", "pack_qty", "closed")):
				frappe.throw(_("لا يمكن تغيير مقاسات اللفّات المحفوظة. استخدم الجرد لتصحيح العدد."))
			vals["atelier_packs"] = json.dumps(c, ensure_ascii=False)
		else:
			if old["parked"]:
				frappe.throw(_("توجد لفّات محفوظة لهذا الصنف."))
			vals["atelier_packs"] = json.dumps(_packs(packs), ensure_ascii=False)
	if vals:
		frappe.db.set_value("Item", item_code, vals)
	if vals.get("atelier_packs", "").startswith("{"):
		c = json.loads(vals["atelier_packs"])
		if c.get("pack") and flt(c.get("pack_qty")) > 0:
			_pack_uom(item_code, c["pack"], flt(c["pack_qty"]))


def material_badge(raw):
	"""Public descriptive attributes only, excluding inventory and cost data."""
	cfg = raw if isinstance(raw, dict) else material_cfg(raw)
	return {k: cfg[k] for k in ("width", "size", "color", "gsm", "pack") if cfg.get(k)}


def _pack_uom(item_code, pack, factor):
	"""The roll / ream as a real purchase unit of the item, so a roll bought at 500 دج is worth exactly 500 دج in stock."""
	if not frappe.db.exists("UOM", pack):
		frappe.get_doc({"doctype": "UOM", "uom_name": pack, "must_be_whole_number": 0}).insert(ignore_permissions=True)
	item = frappe.get_doc("Item", item_code)
	row = next((u for u in item.uoms if u.uom == pack), None)
	if row and abs(flt(row.conversion_factor) - factor) < 1e-9:
		return
	if row:
		row.conversion_factor = factor
	else:
		item.append("uoms", {"uom": pack, "conversion_factor": factor})
	item.flags.ignore_permissions = True
	item.save()


def _validate_material_uom(unit):
	if re.fullmatch(r"[\d\s.,،٫٬+−/-]+", unit) and re.search(r"\d", unit):
		frappe.throw(_("اختر اسم وحدة مثل «قطعة» أو «ورقة». تُكتب الكمية في حقلها."))


@frappe.whitelist(methods=["POST"])
def add_material(name, uom, min_qty=0, family=None, packs=None):
	_need("Item")
	name = (name or "").strip()[:140]
	if not name:
		frappe.throw(_("اكتب اسم المادة"))
	if frappe.db.exists("Item", {"item_name": name, "disabled": 0}):
		frappe.throw(_("يوجد بند بهذا الاسم"))
	uom = WAYS.get(family) or (uom or "").strip() or "قطعة"
	_validate_material_uom(uom)
	if not frappe.db.exists("UOM", uom):
		frappe.get_doc({"doctype": "UOM", "uom_name": uom, "must_be_whole_number": 1 if family in ("count", "bottle") else 0}).insert(ignore_permissions=True)
	if not frappe.db.exists("Item Group", GROUP):
		root = frappe.db.get_value("Item Group", {"is_group": 1, "parent_item_group": ["in", ["", None]]})
		frappe.get_doc({"doctype": "Item Group", "item_group_name": GROUP, "parent_item_group": root}).insert(ignore_permissions=True)
	code = frappe.generate_hash(length=8).upper()
	item = frappe.get_doc({"doctype": "Item", "item_code": "MAT-" + code, "item_name": name, "item_group": GROUP, "stock_uom": uom,
		"is_stock_item": 1, "is_sales_item": 0, "is_purchase_item": 1, "safety_stock": flt(min_qty),
		"valuation_method": "Moving Average"}).insert(ignore_permissions=True).name
	_set_units(item, family, packs)
	return item


@frappe.whitelist(methods=["POST"])
def update_material(item_code, name, min_qty=0, family=None, packs=None, uom=None):
	_need("Item")
	_material(item_code)
	name = (name or "").strip()[:140]
	if not name:
		frappe.throw(_("اكتب اسم المادة"))
	vals = {"item_name": name, "safety_stock": flt(min_qty)}
	# the way (and so the stock unit) may change only while the material has no moves yet
	unit = WAYS.get(family) or ((uom or "").strip() if family == "count" else None)
	if unit and unit != frappe.db.get_value("Item", item_code, "stock_uom"):
		if frappe.db.exists("Stock Ledger Entry", {"item_code": item_code, "is_cancelled": 0}):
			frappe.throw(_("وحدة المادة مرتبطة بحركات مخزون. إذا كان الشراء مسجّلًا بالخطأ، ألغِ قيد دفع فاتورته إن وُجد، ثم ألغِ الفاتورة قبل تعديل الوحدة."))
		_validate_material_uom(unit)
		if not frappe.db.exists("UOM", unit):
			frappe.get_doc({"doctype": "UOM", "uom_name": unit, "must_be_whole_number": 1 if family in ("count", "bottle") else 0}).insert(ignore_permissions=True)
		vals["stock_uom"] = unit
		frappe.db.sql("update `tabUOM Conversion Detail` set uom=%s where parent=%s and conversion_factor=1", (unit, item_code))
	frappe.db.set_value("Item", item_code, vals)
	_set_units(item_code, family, packs)
	return True


@frappe.whitelist(methods=["POST"])
def remove_material(item_code):
	"""Hidden, not deleted: its history stays. Only with nothing left in the store."""
	_need("Item")
	_material(item_code)
	if flt(frappe.db.sql("select sum(actual_qty) from tabBin where item_code=%s", item_code)[0][0]) > 0:
		frappe.throw(_("توجد كمية لهذه المادة في المخزون. إذا كان الشراء مسجّلًا بالخطأ، صحّح فاتورته أولًا."))
	frappe.db.set_value("Item", item_code, "disabled", 1)
	return True


@frappe.whitelist(methods=["POST"])
def stock_purchase(item_code, qty, rate, supplier, bill_no=None, uom=None):
	"""Goods in with a debt to the supplier; it appears on the supplier's page.
	With uom (a roll, a ream): qty and rate are per that unit, and ERPNext converts to the stock unit with no rounding loss."""
	_need("Purchase Invoice")
	item, qty, rate = _material(item_code), _quantity(qty), flt(rate)
	row = {"item_code": item.name, "qty": qty, "rate": rate}
	if uom and uom != item.stock_uom:
		factor = flt(frappe.db.get_value("UOM Conversion Detail", {"parent": item.name, "uom": uom}, "conversion_factor"))
		if factor <= 0:  # a material saved before purchase units existed: register its roll / ream now
			c = material_cfg(frappe.db.get_value("Item", item.name, "atelier_packs") if _has("atelier_packs") else None)
			if c["pack"] == uom and c["pack_qty"] > 0:
				_pack_uom(item.name, uom, c["pack_qty"])
				factor = c["pack_qty"]
		if factor <= 0:
			frappe.throw(_("وحدة الشراء «{0}» غير معرّفة لهذه المادة. افتح «تعديل» واحفظ المادة مرة.").format(uom))
		row.update({"uom": uom, "conversion_factor": factor})
	if rate <= 0:
		frappe.throw(_("اكتب سعر الوحدة"))
	if not supplier or not frappe.db.exists("Supplier", supplier):
		frappe.throw(_("اختر المورد"))
	company = api._company()
	invoice = frappe.get_doc({"doctype": "Purchase Invoice", "disable_rounded_total": 1, "supplier": supplier, "company": company, "posting_date": nowdate(),
		"update_stock": 1, "set_warehouse": store_for(company), "bill_no": (bill_no or "").strip() or None,
		"items": [{**row, "warehouse": store_for(company)}]})
	_check_receipt(invoice)
	invoice.insert()
	invoice.submit()
	if row.get("uom") and abs(qty - round(qty)) < 1e-9:
		_bump_closed(item.name, int(round(qty)))
	return invoice.name


def _cfg_of(item_code, *, lock=False):
	return material_cfg(frappe.db.get_value("Item", item_code, "atelier_packs", for_update=lock) if _has("atelier_packs") else None)


def _save_cfg(item_code, c):
	frappe.db.set_value("Item", item_code, "atelier_packs", json.dumps(c, ensure_ascii=False))


def _bump_closed(item_code, n):
	c = _cfg_of(item_code, lock=True)
	c["closed"] = max(0, c["closed"] + n)
	_save_cfg(item_code, c)


@frappe.whitelist(methods=["POST"])
def set_closed_packs(item_code, n, confirm_single_balance=None):
	"""How many unopened rolls / reams are in the workshop now (a new material, or a count of the closed ones)."""
	_need("Item")
	_material(item_code)
	c = _cfg_of(item_code, lock=True)
	count = api._amount(n)
	if confirm_single_balance is not None:
		_pack_manager()
		balance = _on_hand(item_code, store_for(api._company()), lock=True)
		if (count or _cfg_family(item_code) != "roll" or c["closed"] != 1 or c["parked"]
				or not 0 < balance < c["pack_qty"] or abs(api._amount(confirm_single_balance) - balance) > 1e-8
				or open_roll_length({**c, "closed": 0}, balance) is None):
			frappe.throw(_("راجع حالة اللفّة والرصيد قبل تصحيح العدد."))
		c["roll_id"] = c["roll_id"] or frappe.generate_hash(length=12).upper()
	if count < 0 or not count.is_integer():
		frappe.throw(_("أدخل عددًا صحيحًا من العبوات المغلقة."))
	if count and (c["pack_qty"] <= 0 or count * c["pack_qty"] > _on_hand(item_code, store_for(api._company()), lock=True) + 1e-9):
		frappe.throw(_("عدد العبوات المغلقة يتجاوز الرصيد الموجود."))
	c["closed"] = int(count)
	if c["parked"] and open_roll_length(c, _on_hand(item_code, store_for(api._company()), lock=True)) is None:
		frappe.throw(_("راجع عدد اللفّات ورصيد اللفّات المحفوظة."))
	_save_cfg(item_code, c)
	return c["closed"]


@frappe.whitelist(methods=["POST"])
def switch_roll(item_code, target, expected_roll, expected_balance):
	"""Reassign the active roll without writing off its remainder or posting a stock move."""
	_pack_manager()
	_need("Stock Entry")
	_material(item_code)
	c = _cfg_of(item_code, lock=True)
	balance = _on_hand(item_code, store_for(api._company()), lock=True)
	length = open_roll_length(c, balance)
	if (_cfg_family(item_code) != "roll" or length is None or abs(balance - api._amount(expected_balance)) > 1e-8
			or (expected_roll or "") != (c["roll_id"] or "")):
		frappe.throw(_("تغيّر رصيد اللفّة أو تعذّر تحديده. حدّث المخزون."))
	if target == "new" and c["closed"] > 0:
		c["closed"] -= 1
		selected = frappe.generate_hash(length=12).upper()
	elif isinstance(target, str) and target in c["parked"]:
		selected = target
		del c["parked"][target]
	else:
		frappe.throw(_("اللفّة المطلوبة غير متاحة."))
	if length > 1e-9:
		current = c["roll_id"] or frappe.generate_hash(length=12).upper()
		c["parked"][current] = round(length * c["width"], 9)
	c["roll_id"] = selected
	active = open_roll_length(c, balance)
	if active is None:
		frappe.throw(_("راجع الجرد قبل تبديل اللفّة."))
	_save_cfg(item_code, c)
	return {"roll_id": selected, "length": active, "parked": c["parked"]}


def _cycles_ok():
	return frappe.db.table_exists("Material Cycle")


def _cycle_start(item_code):
	"""When the pack now finishing was opened, to the second: the end of the previous cycle, else the first move of the
	material. A time, not a day: two reams finished the same day must not share their usage."""
	last = frappe.db.get_value("Material Cycle", {"item": item_code}, "creation", order_by="creation desc") if _cycles_ok() else None
	cfg = _cfg_of(item_code)
	if cfg["roll_id"]:
		first = frappe.db.get_value("Stock Entry", {"atelier_roll_id": cfg["roll_id"], "docstatus": 1}, "creation", order_by="creation asc")
		if first:
			return str(first)
	opens = cfg["opens"]
	if opens:
		last = max(str(last or ""), opens[-1].get("at") or opens[-1]["date"])
	return str(last or frappe.db.get_value("Stock Ledger Entry", {"item_code": item_code, "is_cancelled": 0}, "creation", order_by="creation asc") or nowdate())


def _used_since(item_code, since):
	"""Issued on orders (and by hand) since a date: [(order, qty)], total."""
	roll = _cfg_of(item_code)["roll_id"]
	condition = "se.atelier_roll_id=%s" if roll else "sle.creation>=%s"
	rows = frappe.db.sql(f"""select sle.voucher_no, -sum(sle.actual_qty) from `tabStock Ledger Entry` sle
		join `tabStock Entry` se on se.name=sle.voucher_no
		where sle.item_code=%s and sle.is_cancelled=0 and sle.voucher_type='Stock Entry' and sle.actual_qty<0 and {condition}
		group by sle.voucher_no""", (item_code, roll or since))
	entries = {r[0]: flt(r[1]) for r in rows}
	proj = dict(frappe.db.sql("select name, project from `tabStock Entry` where name in %s", [list(entries) or [""]]))
	orders = {o.project: o.name for o in frappe.get_all("Sales Order", filters={"project": ["in", [p for p in proj.values() if p] or [""]]}, fields=["name", "project"])}
	out = {}
	for v, q in entries.items():
		key = orders.get(proj.get(v)) or ""
		out[key] = out.get(key, 0) + q
	return out, sum(entries.values())


@frappe.whitelist()
def pack_cycle(item_code):
	"""Before «انتهت اللفّة»: the cycle so far, and orders printed but not yet deducted that may belong to it."""
	api._require("Bin")
	item = _material(item_code)
	c = _cfg_of(item.name)
	since = _cycle_start(item.name)
	by_order, used = _used_since(item.name, since)
	roll = (_cfg_family(item.name) == "roll")
	balance = _on_hand(item.name, store_for(api._company()))
	cands = []
	has_mat = frappe.db.has_column("Sales Order Item", "atelier_material")
	for so in frappe.get_all("Sales Order", filters={"docstatus": 1, "creation": [">=", since], "status": ["not in", ["Closed", "Cancelled"]]},
			fields=["name", "atelier_subject", "atelier_materials_done", "atelier_materials_resolution", *(["atelier_outsourced"] if frappe.db.has_column("Sales Order", "atelier_outsourced") else [])],
			order_by="creation desc", limit=60):
		if so.get("atelier_materials_resolution") or cint(so.get("atelier_materials_done")) or cint(so.get("atelier_outsourced")) or so.name in by_order:
			continue
		lines = frappe.get_all("Sales Order Item", filters={"parent": so.name},
			fields=["qty", "item_code", "description", "atelier_unit", "atelier_width", "atelier_height", "atelier_pieces",
				*(["atelier_per_sheet"] if frappe.db.has_column("Sales Order Item", "atelier_per_sheet") else []),
				*(["atelier_stock_role"] if frappe.db.has_column("Sales Order Item", "atelier_stock_role") else []), *(["atelier_material"] if has_mat else []), *(["atelier_montage"] if frappe.db.has_column("Sales Order Item", "atelier_montage") else [])])
		if any(l.get("atelier_montage") or l.get("atelier_stock_role") for l in lines):
			continue  # These orders have their own confirmation with all planned rolls.
		# A quantity or description alone does not authorize stock consumption.
		lines = [l for l in lines if l.get("atelier_material") == item.name
			or any(x.get("item_code") == item.name for x in _recipe(l.item_code))]
		if not lines:
			continue
		rows = _order_materials(frappe.get_doc("Sales Order", so.name))["rows"]
		if rows and all(r["item_code"] == item.name and not r.get("plan_invalid") for r in rows):
			cands.append({"order": so.name, "title": so.atelier_subject or so.name,
				"qty": round(sum(r["need"] for r in rows), 6), "checked": 0})
	titles = {o.name: o.atelier_subject or o.name for o in frappe.get_all("Sales Order", filters={"name": ["in", [k for k in by_order if k] or [""]]}, fields=["name", "atelier_subject"])}
	return {"balance": balance, "parked_area": _parked(c), "roll_id": c["roll_id"], "pack": c["pack"] or ("لفّة" if roll else "رزمة"), "size": c["pack_qty"], "uom": item.stock_uom, "since": str(since)[:10], "used": round(used, 3),
		"done": [{"order": k, "title": titles.get(k, "صرف يدوي" if not k else k), "qty": round(v, 3)} for k, v in by_order.items()], "candidates": cands[:30], "closed": c["closed"]}


def _plain(html_text):
	from frappe.utils import strip_html

	return (strip_html(html_text or "") or "").strip()


def _cfg_family(item_code):
	return (frappe.db.get_value("Item", item_code, "atelier_family") if _has("atelier_family") else "") or ""


def _pack_manager():
	"""Closing a pack fixes a stock difference and the material's true cost: the manager's call (the printer
	still issues materials)."""
	from atelier.simple import app_role

	if app_role() != "manager":
		frappe.throw(_("إغلاق الرزمة أو اللفّة للمدير: أخبره أنها انتهت"), frappe.PermissionError)


@frappe.whitelist(methods=["POST"])
def close_pack(item_code, orders=None, expected_balance=None, expected_closed=None, expected_roll=None, expected_size=None):
	"""Confirm only complete, single-material orders against the reviewed pack."""
	_pack_manager()
	_need("Stock Entry")
	item = _material(item_code)
	selected = frappe.parse_json(orders) or []
	if not isinstance(selected, list) or any(not isinstance(r, dict) or not r.get("order") for r in selected):
		frappe.throw(_("راجع الطلبات المحددة."))
	names = sorted({r["order"] for r in selected})
	if len(names) != len(selected):
		frappe.throw(_("طلب مكرر."))
	for name in names:
		api.lock_order(name)
	cfg = _cfg_of(item.name, lock=True)
	balance = _on_hand(item.name, store_for(api._company()), lock=True)
	if expected_balance is not None and (abs(api._amount(expected_balance) - balance) > 1e-8
		or (expected_size is not None and api._amount(expected_size) != cfg["pack_qty"])
		or cint(expected_closed) != cfg["closed"] or (expected_roll or "") != (cfg["roll_id"] or "")):
		frappe.throw(_("تغيّر الرصيد أو العبوة. أعد فتح النافذة وراجع الفرق."))
	since = _cycle_start(item.name)
	if selected:
		candidates = {r["order"]: r["qty"] for r in pack_cycle(item.name)["candidates"]}
		for o in selected:
			if o["order"] not in candidates or api._amount(o.get("qty")) != candidates[o["order"]]:
				frappe.throw(_("راجع كمية الطلب وصرف جميع مواده من البون."))
		if sum(candidates[n] for n in names) > balance - _parked(cfg) - cfg["closed"] * cfg["pack_qty"] + 1e-8:
			frappe.throw(_("لا تكفي العبوة المفتوحة لجميع الطلبات."))
		for name in names:
			rows = order_materials(name)["rows"]
			issue_order_materials(name, [{**r, "qty": r["need"]} for r in rows])
	by_order, used = _used_since(item.name, since)
	rate = flt(frappe.db.get_value("Bin", {"item_code": item.name, "warehouse": store_for(api._company())}, "valuation_rate"))
	res = open_pack(item.name)
	size = flt(res.get("size")) or _cfg_of(item.name)["pack_qty"]
	coverage = min(100, round(used / size * 100, 1)) if size and abs(size - used - res["gap"]) < 1e-6 else 0
	if _cycles_ok() and (used or res["gap"]):
		frappe.get_doc({"doctype": "Material Cycle", "item": item.name, "item_name": frappe.db.get_value("Item", item.name, "item_name"),
			"opened_on": str(since)[:10], "closed_on": nowdate(), "size": size, "uom": item.stock_uom, "cost": round(size * rate, 2),
			"recorded": round(used, 4), "gap": res["gap"], "coverage": coverage,
			"orders": json.dumps([{"order": k, "qty": round(v, 3)} for k, v in by_order.items()], ensure_ascii=False)}).insert(ignore_permissions=True)
	return {**res, "used": round(used, 3), "waste": res["gap"], "coverage": coverage}


@frappe.whitelist(methods=["POST"])
def open_pack(item_code):
	"""«فتحت لفّة / رزمة جديدة»: the previous one is finished, so the true stock is known without measuring:
	closed ones × size + the one just opened (full). The gap with the computed stock is recorded as waste or unrecorded use."""
	_pack_manager()
	_need("Stock Reconciliation")
	item = _material(item_code)
	c = _cfg_of(item.name, lock=True)
	size = c["pack_qty"]
	if size <= 0:
		frappe.throw(_("لم يُحدَّد حجم اللفّة أو الرزمة لهذه المادة. افتح «تعديل» وأكمله."))
	if c["closed"] < 1:
		frappe.throw(_("لا توجد {0} مغلقة مسجّلة. سجّل الشراء أولًا، أو صحّح عدد المغلقة من «جرد».").format(c["pack"] or "لفّة"))
	store = store_for(api._company())
	before = _on_hand(item.name, store, lock=True)
	if _cfg_family(item.name) == "roll" and open_roll_length(c, before) is None:
		frappe.throw(_("تعذّر تحديد اللفّة المفتوحة. راجع الجرد وعدد اللفّات المغلقة."))
	# unopened packs as recorded, but never more than the stock can hold: when every pack is still counted as closed,
	# the one being finished was one of them (a full-pack opening stock, or a count never corrected)
	closed = min(c["closed"], int(math.floor((before - _parked(c)) / size + 1e-9)))
	if closed < 1:
		frappe.throw(_("لا توجد {0} مغلقة في المخزون لفتحها. سجّل الشراء أولًا، أو صحّح الكمية من «جرد».").format(c["pack"] or "لفّة"))
	# after: the closed packs minus the one just opened, plus that one full = closed × size. Finishing a pack never adds stock.
	c["closed"] = closed - 1
	actual = closed * size + _parked(c)
	gap = round(before - actual, 9)  # ≥ 0: the part of the finished pack that no order recorded (waste or unrecorded use)
	if abs(gap) > 1e-9:
		stock_count(item.name, actual, closed_packs=c["closed"])
	if _cfg_family(item.name) == "roll":
		c["roll_id"] = frappe.generate_hash(length=12).upper()
	c["opens"] = (c["opens"] + [{"date": nowdate(), "at": str(frappe.utils.now_datetime()), "gap": gap, "size": size}])[-12:]
	_save_cfg(item.name, c)
	return {"gap": gap, "closed": c["closed"], "stock": actual, "pack": c["pack"] or "لفّة", "size": size}


@frappe.whitelist(methods=["POST"])
def stock_issue(item_code, qty=None, sales_order=None, note=None, printer_test=0, test_length_m=None, ink_press=None, reason=None, expected_roll=None, test_press=None, expected_balance=None):
	if reason not in (None, "", "cleaning", "damage") or (reason and (sales_order or ink_press or cint(printer_test))):
		frappe.throw(_("اختر سبب صرف واحدًا فقط."))
	if test_press:
		from atelier.studio_production import presses
		cfg = _cfg_of(item_code, lock=True)
		if not cint(printer_test) or ink_press or _cfg_family(item_code) != "roll" or not any(
				p["id"] == test_press and not p.get("archived") and p["kind"] == "roll"
				and p["width_mm"] >= round(cfg["width"] * 1000, 3) for p in presses(api._company())):
			frappe.throw(_("راجع ماكينة اختبار اللفّة."))
		if expected_balance is not None and abs(_on_hand(item_code, store_for(api._company()), lock=True) - api._amount(expected_balance)) > 1e-8:
			frappe.throw(_("تغيّر الرصيد. حدّث المخزون قبل تسجيل الاختبار."))
	if ink_press:
		from atelier.studio_production import presses
		if (sales_order or cint(printer_test) or api._amount(qty) != 1 or _cfg_family(item_code) != "bottle"
				or not any(p["id"] == ink_press and not p.get("archived") for p in presses(api._company()))):
			frappe.throw(_("راجع الماكينة وقارورة الحبر."))
		note = _("تركيب قارورة")
	if sales_order:
		frappe.get_doc("Sales Order", sales_order).check_permission("read")
	return _stock_issue(item_code, qty, sales_order, note, printer_test, test_length_m, ink_press or test_press, reason=reason, expected_roll=expected_roll)


def _issue_timestamp(item_code, warehouse):
	"""Never post consumption before the ledger balance used to validate it."""
	import time
	from frappe.utils import get_datetime, now_datetime

	last = frappe.db.sql("""select posting_datetime from `tabStock Ledger Entry`
		where item_code=%s and warehouse=%s and is_cancelled=0
		order by posting_datetime desc limit 1""", (item_code, warehouse))
	stamp = now_datetime()
	if last and last[0][0]:
		prior = get_datetime(last[0][0])
		# A VM clock correction can briefly rewind the clock after receipt.
		lag = (prior-stamp).total_seconds()
		if 0 <= lag <= 5:
			time.sleep(lag+0.002)
			stamp = now_datetime()
		if stamp <= prior:
			frappe.throw(_("وقت آخر حركة للمادة أحدث من وقت النظام. تحقّق من الساعة وتاريخ الجرد قبل الصرف."))
	return stamp


def _stock_issue(item_code, qty=None, sales_order=None, note=None, printer_test=0, test_length_m=None, press=None, area=0, reason=None, expected_roll=None, sales_line=None):
	"""Material used up. With an order, its cost lands on that order's project."""
	_need("Stock Entry")
	item = _material(item_code)
	test = bool(cint(printer_test))
	test_fields = {}
	if sales_line:
		test_fields["atelier_sales_line"] = sales_line
	if not frappe.db.has_column("Stock Entry", "atelier_issue_reason"):
		frappe.throw(_("رحّل قاعدة البيانات قبل صرف المواد."))
	test_fields["atelier_issue_reason"] = reason or ("test" if test else "production" if sales_order else "ink" if press else "manual")
	if press:
		if not frappe.db.has_column("Stock Entry", "atelier_ink_press"):
			frappe.throw(_("رحّل قاعدة البيانات قبل تسجيل استهلاك الحبر."))
		test_fields.update(atelier_ink_press=press, atelier_printed_area=area)
	area_units = ("م²", "m²", "m2")
	cfg = _cfg_of(item.name, lock=True) if item.stock_uom in area_units else None
	if test or reason in ("cleaning", "damage"):
		if sales_order:
			frappe.throw(_("سجّل اختبار الطابعة دون ربطه بطلب."))
		test_fields["atelier_printer_test"] = int(test)
		family = _cfg_family(item.name)
		if family == "roll" or (not family and item.stock_uom in area_units):
			width = cfg["width"] if cfg else 0
			if width <= 0 or item.stock_uom not in area_units:
				frappe.throw(_("اضبط عرض اللفّة ووحدة المتر المربع في بيانات المادة أولًا."))
			length = _quantity(test_length_m)
			if not math.isfinite(length):
				frappe.throw(_("طول السحب غير صالح."))
			test_fields["atelier_test_length_m"] = length
			qty = width * length
		elif test_length_m is not None:
			frappe.throw(_("أدخل الكمية بوحدة هذه المادة."))
	qty = _quantity(qty)
	if not math.isfinite(qty):
		frappe.throw(_("كمية غير صالحة."))
	company = frappe.db.get_value("Sales Order", sales_order, "company") if sales_order else api._company()
	store = store_for(company)
	on_hand = _on_hand(item.name, store, lock=True)
	if qty - on_hand > 1e-9:
		frappe.throw(_("الكمية المتوفرة {0} فقط").format(on_hand))
	open_first = new_id = False
	if cfg and cfg["pack_qty"] > 0 and cfg["width"] > 0:
		if expected_roll is not None and expected_roll != (cfg["roll_id"] or ""):
			frappe.throw(_("تغيّرت اللفّة المستخدمة. حدّث نافذة الصرف."))
		active = open_roll_length(cfg, on_hand)
		if active is None:
			frappe.throw(_("تعذّر تحديد المتبقي في اللفّة المفتوحة. راجع الجرد وعدد اللفّات المغلقة."))
		# A confirmed job may start a fresh roll, never silently cross a seam.
		open_first = bool(sales_order and active <= 1e-9 and cfg["closed"] > 0)
		available = cfg["pack_qty"] if open_first else active * cfg["width"]
		if qty > available + 1e-9:
			frappe.throw(_("المتاح في لفّة واحدة {0} م طولي. قسّم الصرف أو افتح لفّة جديدة من المخزون.").format(round(available / cfg["width"], 6)))
		new_id = not cfg["roll_id"]
		if open_first or new_id:
			cfg["roll_id"] = frappe.generate_hash(length=12).upper()
		test_fields["atelier_roll_id"] = cfg["roll_id"]
	project = frappe.db.get_value("Sales Order", sales_order, "project") if sales_order else None
	# Keep sub-second order when an incoming reconciliation and its issue are posted together.
	stamp = _issue_timestamp(item.name, store)
	entry = frappe.get_doc({"doctype": "Stock Entry", "stock_entry_type": "Material Issue", "company": company, "project": project,
		"set_posting_time": 1, "posting_date": stamp.date(), "posting_time": stamp.strftime("%H:%M:%S.%f"),
		"remarks": (note or "").strip()[:140] or sales_order, "from_warehouse": store,
		"items": [{"item_code": item.name, "qty": qty, "s_warehouse": store, "project": project,
			"expense_account": frappe.db.get_value("Company", company, "stock_adjustment_account")}], **test_fields})
	row = entry.items[0]
	if sales_line and sales_order:
		line = frappe.db.get_value("Sales Order Item", {"name": sales_line, "parent": sales_order}, ["description", "item_name"], as_dict=True)
		if line:
			title = frappe.utils.strip_html(line.description or "").strip() or line.item_name
			from html import escape
			row.description = "بند الطلب · " + escape(title)
	_check_quantity_precision(row, "qty", qty)
	_check_quantity_precision(row, "transfer_qty", qty)
	_check_quantity_precision(row, "transfer_qty", on_hand - qty)
	entry.insert()
	entry.submit()
	if test_fields.get("atelier_roll_id") and (open_first or new_id):
		if open_first:
			cfg["closed"] -= 1
			cfg["opens"] = (cfg["opens"] + [{"at": str(entry.creation), "date": str(entry.posting_date), "size": cfg["pack_qty"], "gap": 0}])[-12:]
		_save_cfg(item.name, cfg)
	return entry.name


@frappe.whitelist(methods=["POST"])
def stock_count(item_code, qty, rate=None, closed_packs=None, expected_roll=None, expected_balance=None):
	"""Set the counted quantity. The first count of a material is its opening stock."""
	_need("Stock Reconciliation")
	item, company = _material(item_code), api._company()
	qty, store = api._amount(qty), store_for(company)
	if qty < 0:
		frappe.throw(_("كمية غير صالحة"))
	cfg = _cfg_of(item_code, lock=True)
	if ((expected_roll is not None and expected_roll != (cfg["roll_id"] or "")) or
			(expected_balance is not None and abs(api._amount(expected_balance) - _on_hand(item_code, store, lock=True)) > 1e-8)):
		frappe.throw(_("تغيّر الرصيد أو اللفّة أثناء الجرد. حدّث المخزون وأعد القياس."))
	if cfg["parked"] and open_roll_length({**cfg, "closed": cfg["closed"] if closed_packs is None else cint(closed_packs)}, qty) is None:
		frappe.throw(_("يشمل الجرد اللفّات المحفوظة أيضًا. راجع الرصيد."))
	if closed_packs is not None:
		_need("Item")
		closed_packs = api._amount(closed_packs)
		size = cfg["pack_qty"]
		if not size or closed_packs < 0 or not closed_packs.is_integer() or closed_packs * size - qty > 1e-9:
			frappe.throw(_("أدخل عددًا صحيحًا من العبوات المغلقة ضمن الكمية المعدودة."))
	elif cfg["closed"] * cfg["pack_qty"] > qty + 1e-9:
		frappe.throw(_("حدّد عدد العبوات المغلقة بما يتوافق مع الكمية المعدودة."))
	opening = not frappe.db.exists("Stock Ledger Entry", {"item_code": item.name, "is_cancelled": 0})
	if opening and qty and flt(rate) <= 0:
		frappe.throw(_("اكتب سعر الوحدة للرصيد الأول"))
	if opening:
		account = frappe.db.get_value("Account", {"company": company, "account_number": OPENING_ACCOUNT_NUMBER, "is_group": 0})
	else:
		account = frappe.db.get_value("Company", company, "stock_adjustment_account")
	row = {"item_code": item.name, "warehouse": store, "qty": qty}
	if flt(rate) > 0:
		row["valuation_rate"] = flt(rate)
	doc = frappe.get_doc({"doctype": "Stock Reconciliation", "company": company, "purpose": "Opening Stock" if opening else "Stock Reconciliation",
		"expense_account": account, "items": [row]})
	_check_quantity_precision(doc.items[0], "qty", qty)
	doc.insert()
	doc.submit()
	if closed_packs is not None:
		set_closed_packs(item_code, closed_packs)
	return doc.name


# ---------------------------------------------------------------- recipes: what one unit of a service uses


def custom_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({
		"Item": [{"fieldname": "atelier_recipe", "label": "وصفة المواد", "fieldtype": "Long Text", "hidden": 1, "insert_after": "atelier_steps", "module": "Atelier"},
			{"fieldname": "atelier_family", "label": "عائلة الوحدة", "fieldtype": "Data", "hidden": 1, "insert_after": "atelier_recipe", "module": "Atelier"},
			{"fieldname": "atelier_packs", "label": "وحدات الشراء", "fieldtype": "Long Text", "hidden": 1, "insert_after": "atelier_family", "module": "Atelier"}],
		"Stock Entry": [
			{"fieldname": "atelier_sales_line", "label": "بند الطلب المستهلك", "fieldtype": "Data", "hidden": 1,
				"read_only": 1, "no_copy": 1, "insert_after": "project", "module": "Atelier"},
			{"fieldname": "atelier_issue_reason", "label": "سبب الصرف", "fieldtype": "Data", "hidden": 1, "no_copy": 1,
				"insert_after": "remarks", "module": "Atelier"},
			{"fieldname": "atelier_roll_id", "label": "معرّف اللفّة", "fieldtype": "Data", "hidden": 1, "no_copy": 1,
				"insert_after": "atelier_issue_reason", "module": "Atelier"},
			{"fieldname": "atelier_ink_press", "label": "ماكينة الحبر", "fieldtype": "Data", "hidden": 1, "no_copy": 1,
				"insert_after": "remarks", "module": "Atelier"},
			{"fieldname": "atelier_printed_area", "label": "المساحة المطبوعة", "fieldtype": "Float", "precision": "9",
				"hidden": 1, "no_copy": 1, "insert_after": "atelier_ink_press", "module": "Atelier"},
			{"fieldname": "atelier_printer_test", "label": "اختبار طابعة", "fieldtype": "Check", "hidden": 1, "no_copy": 1,
				"insert_after": "remarks", "module": "Atelier"},
			{"fieldname": "atelier_test_length_m", "label": "طول الاختبار (م)", "fieldtype": "Float", "precision": "6",
				"hidden": 1, "no_copy": 1, "insert_after": "atelier_printer_test", "module": "Atelier"}],
		"Sales Order": [{"fieldname": "atelier_materials_done", "label": "خُصمت المواد", "fieldtype": "Check", "read_only": 1, "insert_after": "atelier_due_time", "module": "Atelier"},
			{"fieldname": "atelier_materials_resolution", "label": "سبب الإعفاء من الصرف", "fieldtype": "Small Text",
				"read_only": 1, "no_copy": 1, "insert_after": "atelier_materials_done", "module": "Atelier"},
			{"fieldname": "atelier_outsourced", "label": "طُبع عند مورد", "fieldtype": "Check", "read_only": 1, "insert_after": "atelier_materials_done", "module": "Atelier"}],
	})


def _recipe(item_code):
	try:
		return json.loads(frappe.db.get_value("Item", item_code, "atelier_recipe") or "[]")
	except ValueError:
		return []


@frappe.whitelist()
def recipes():
	api._require("Bin")
	services = frappe.get_all("Item", filters={"disabled": 0, "is_sales_item": 1, "is_stock_item": 0, "name": ["!=", "SRV-GENERAL"]},
		fields=["item_code", "item_name", "stock_uom", "atelier_recipe"], order_by="item_name asc", limit=500)
	materials = frappe.get_all("Item", filters={"disabled": 0, "is_stock_item": 1}, fields=["item_code", "item_name", "stock_uom"], order_by="item_name asc", limit=500)
	for s in services:
		s.recipe = json.loads(s.pop("atelier_recipe") or "[]")
	return {"services": services, "materials": materials}


@frappe.whitelist(methods=["POST"])
def save_recipe(item_code, rows):
	_need("Item")
	if not frappe.db.exists("Item", item_code):
		frappe.throw(_("خدمة غير صالحة"))
	clean = []
	for row in frappe.parse_json(rows) or []:
		if row.get("item_code") and flt(row.get("qty")) > 0:
			_material(row["item_code"])
			clean.append({"item_code": row["item_code"], "qty": flt(row["qty"])})
	frappe.db.set_value("Item", item_code, "atelier_recipe", json.dumps(clean, ensure_ascii=False))
	return clean


def _rolls(store, item_code=None):
	if not _has("atelier_family"):
		return {}
	out = {}
	filters = {"disabled": 0, "is_stock_item": 1, "atelier_family": "roll"}
	if item_code:
		filters["name"] = item_code
	for r in frappe.get_all("Item", filters=filters, fields=["name", "item_name", "atelier_packs"]):
		c = material_cfg(r.atelier_packs)
		out[r.name] = {"item_code": r.name, "item_name": r.item_name, "width": c["width"], "length": c["length"], "waste": c["waste"], "on_hand": _on_hand(r.name, store)}
	return out


def usage(store, codes):
	"""Per material: what one day uses, this month's issues (quantity and cost) and the last supplier and price.
	A material younger than 60 days is divided by its own age (never under a week), so it does not look slow."""
	if not store or not codes:
		return {}
	today = nowdate()
	since, month = frappe.utils.add_days(today, -59), str(frappe.utils.get_first_day(today))
	out = {}
	for r in frappe.db.sql("""select item_code, min(posting_date) as first, max(if(voucher_type='Stock Reconciliation', posting_date, null)) as counted,
			-sum(if(voucher_type='Stock Entry' and actual_qty<0 and posting_date>=%(since)s, actual_qty, 0)) as used,
			-sum(if(voucher_type='Stock Entry' and actual_qty<0 and posting_date>=%(month)s, actual_qty, 0)) as month_used,
			-sum(if(voucher_type='Stock Entry' and actual_qty<0 and posting_date>=%(month)s, stock_value_difference, 0)) as month_cost
			from `tabStock Ledger Entry` where is_cancelled=0 and warehouse=%(store)s and item_code in %(codes)s group by item_code""",
			dict(since=since, month=month, store=store, codes=tuple(codes)), as_dict=True):
		age = frappe.utils.date_diff(today, r.first) + 1
		out[r.item_code] = frappe._dict(counted=str(r.counted or ""), daily=flt(r.used) / min(60, max(7, age)), month_used=flt(r.month_used), month_cost=flt(r.month_cost))
	for r in frappe.db.sql("""select * from (select pii.item_code, pi.supplier, pi.supplier_name, pii.amount / nullif(pii.stock_qty, 0) as rate,
			row_number() over(partition by pii.item_code order by pi.posting_date desc, pi.creation desc) as n
			from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent
			where pi.docstatus=1 and pi.is_return=0 and pii.warehouse=%s and pii.item_code in %s) x where n=1""", (store, tuple(codes)), as_dict=True):
		out.setdefault(r.item_code, frappe._dict(daily=0, month_used=0, month_cost=0)).update(supplier=r.supplier, supplier_name=r.supplier_name, last_rate=flt(r.rate))
	return out


def doubtful_limits(company, codes=None):
	"""{material: the minimum to judge it by} where the recorded one cannot be right.

	The minimum is typed in rolls or packs. Ten meant as metres asks for ten rolls, and the store then looks short with a closed
	roll on the shelf. A week of use, in whole packs and never under one, is proposed; a recorded minimum over four times
	that waits for the manager, who takes the proposal or keeps his own (min_ok). The recorded one is never changed here."""
	if not _has("atelier_packs"):
		return {}
	asked = {}
	for it in frappe.get_all("Item", filters={"disabled": 0, "safety_stock": [">", 0], **({"name": ["in", list(codes) or [""]]} if codes is not None else {})},
			fields=["name", "safety_stock", "atelier_packs"]):
		cfg = material_cfg(it.atelier_packs)
		if cfg["pack_qty"] > 0 and flt(it.safety_stock) > 4 * cfg["pack_qty"] and cfg["min_ok"] != flt(it.safety_stock):
			asked[it.name] = (flt(it.safety_stock), cfg["pack_qty"])
	use, out = usage(store_for(company), list(asked)), {}
	for code, (minimum, pack) in asked.items():
		enough = max(1, math.ceil(7 * flt((use.get(code) or {}).get("daily")) / pack - 1e-9)) * pack
		if minimum > 4 * enough:
			out[code] = flt(enough, 4)
	return out


@frappe.whitelist(methods=["POST"])
def settle_limit(item_code, keep=0):
	"""The manager's answer to a doubtful minimum: the proposed one, or his own for good."""
	_need("Item")
	_material(item_code)
	cfg = _cfg_of(item_code, lock=True)
	proposed = doubtful_limits(api._company(), [item_code]).get(item_code)
	if proposed and cint(keep):
		_save_cfg(item_code, {**cfg, "min_ok": flt(frappe.db.get_value("Item", item_code, "safety_stock"))})
	elif proposed:
		frappe.db.set_value("Item", item_code, "safety_stock", proposed)
	return True


MOVE_KINDS = {"Purchase Invoice": "in", "Purchase Receipt": "in", "Stock Entry": "out", "Stock Reconciliation": "count"}


def _month_parts(item_code, store, month):
	"""Quantities of one material: at the start of the month + in − out ± counts = now."""
	start = frappe.db.sql("""select qty_after_transaction from `tabStock Ledger Entry` where item_code=%s and warehouse=%s and is_cancelled=0
		and posting_date<%s order by posting_datetime desc, creation desc limit 1""", (item_code, store, month))
	start, now = flt(start[0][0]) if start else 0, _on_hand(item_code, store)
	sums = dict(frappe.db.sql("""select if(voucher_type='Stock Entry' and actual_qty<0, 'out', 'in'), sum(actual_qty) from `tabStock Ledger Entry`
		where item_code=%s and warehouse=%s and is_cancelled=0 and voucher_type!='Stock Reconciliation' and posting_date>=%s group by 1""", (item_code, store, month)))
	came, out = flt(sums.get("in")), -flt(sums.get("out"))
	# a count carries no quantity in ERPNext's ledger: it is what the other moves do not explain
	return {"start": start, "in": came, "out": out, "count": flt(now - start - came + out, 6), "now": now}


@frappe.whitelist()
def stock_moves(offset=0):
	"""Every move of a month, newest first, and what the stock was worth before and after them."""
	api._require("Bin")
	store, first = store_for(api._company()), frappe.utils.get_first_day(nowdate())
	first = frappe.utils.add_months(first, -max(0, cint(offset)))
	end = frappe.utils.add_months(first, 1)
	where = "from `tabStock Ledger Entry` l join tabItem i on i.name=l.item_code where l.is_cancelled=0 and l.warehouse=%(store)s and i.disabled=0"
	args = dict(store=store, first=first, end=end)
	rows = frappe.db.sql(f"""select l.item_code, l.posting_date, l.voucher_type, l.voucher_no, l.actual_qty, l.qty_after_transaction, l.owner, l.creation
		{where} and l.posting_date>=%(first)s and l.posting_date<%(end)s order by l.posting_datetime desc, l.creation desc limit 1000""", args, as_dict=True)
	entries = [r.voucher_no for r in rows if r.voucher_type == "Stock Entry"] or [""]
	extra = [f for f in ("atelier_printer_test", "atelier_issue_reason") if frappe.db.has_column("Stock Entry", f)]
	info = {e.name: e for e in frappe.get_all("Stock Entry", filters={"name": ["in", entries]}, fields=["name", "project", "remarks", *extra])}
	orders = {o.project: o for o in frappe.get_all("Sales Order", filters={"project": ["in", [e.project for e in info.values() if e.project] or [""]]}, fields=["name", "project", "atelier_subject"])}
	bills = dict(frappe.db.sql("select name, supplier_name from `tabPurchase Invoice` where name in %s", [[r.voucher_no for r in rows if r.voucher_type == "Purchase Invoice"] or [""]]))
	opening = set(frappe.get_all("Stock Reconciliation", filters={"purpose": "Opening Stock", "name": ["in", [r.voucher_no for r in rows if r.voucher_type == "Stock Reconciliation"] or [""]]}, pluck="name"))
	people = {u: frappe.utils.get_fullname(u) for u in {r.owner for r in rows}}
	after = {}
	for r in reversed(rows):  # a count shows the change it made, from the balance before it
		if r.voucher_type == "Stock Reconciliation" and not flt(r.actual_qty):
			before = after.get(r.item_code)
			if before is None:
				older = frappe.db.sql("""select qty_after_transaction from `tabStock Ledger Entry` where item_code=%s and warehouse=%s and is_cancelled=0
					and posting_date<%s order by posting_datetime desc, creation desc limit 1""", (r.item_code, store, first))
				before = flt(older[0][0]) if older else 0
			r.actual_qty = flt(flt(r.qty_after_transaction) - before, 6)
		after[r.item_code] = flt(r.qty_after_transaction)
		e = info.get(r.voucher_no) or {}
		so = orders.get(e.get("project")) if e.get("project") else None
		r.kind = "open" if r.voucher_no in opening else "in" if flt(r.actual_qty) > 0 and r.voucher_type == "Stock Entry" else MOVE_KINDS.get(r.voucher_type, "in")
		r.order, r.order_title = (so.name, so.atelier_subject or so.name) if so else (None, None)
		r.note, r.reason = bills.get(r.voucher_no) or (None if so else e.get("remarks")), e.get("atelier_issue_reason")
		r.printer_test = cint(e.get("atelier_printer_test"))
		r.by = people[r.pop("owner")]
		r.pop("creation")
	out = {"month": str(first), "rows": rows}
	if api._can("GL Entry"):
		value = {}
		for code, kind, late, total in frappe.db.sql(f"""select l.item_code, if(l.voucher_type='Stock Reconciliation' and r.purpose='Opening Stock', 'open',
				if(l.voucher_type='Stock Reconciliation', 'count', if(l.voucher_type='Stock Entry' and l.stock_value_difference<0, 'out', 'in'))),
				l.posting_date>=%(end)s, sum(l.stock_value_difference)
				{where.replace(" where ", " left join `tabStock Reconciliation` r on r.name=l.voucher_no and l.voucher_type='Stock Reconciliation' where ")}
				and l.posting_date>=%(first)s group by 1,2,3""", args):
			value.setdefault(code, {})["late" if late else kind] = value.setdefault(code, {}).get("late" if late else kind, 0) + flt(total)
		out["value"] = value
	return out


@frappe.whitelist(methods=["POST"])
def stock_count_many(rows):
	"""One count of several materials: all of it is saved, or nothing. A matching count only records its date."""
	_need("Stock Reconciliation")
	rows = json.loads(rows) if isinstance(rows, str) else rows
	if not isinstance(rows, list) or not rows or len(rows) > 300 or len({r.get("item_code") for r in rows}) != len(rows):
		frappe.throw(_("راجع مواد الجرد."))
	store, changed = store_for(api._company()), 0
	for r in sorted(rows, key=lambda r: str(r.get("item_code"))):
		code = r["item_code"]
		name = _material(code).item_name
		cfg, on_hand, closed = _cfg_of(code, lock=True), _on_hand(code, store, lock=True), r.get("closed_packs")
		if abs(api._amount(r.get("expected_balance")) - on_hand) > 1e-8 or (r.get("expected_roll") or "") != (cfg["roll_id"] or ""):
			frappe.throw(_("تغيّر رصيد «{0}» أثناء الجرد. حدّث الصفحة وأعد عدّه.").format(name))
		if abs(api._amount(r.get("qty")) - on_hand) > 1e-6:
			try:
				stock_count(code, r["qty"], closed_packs=closed, expected_roll=r.get("expected_roll") or "", expected_balance=on_hand)
			except frappe.ValidationError as e:
				frappe.throw(f"{name}: {e}")
			changed += 1
		elif closed is not None and api._amount(closed) != cfg["closed"]:
			set_closed_packs(code, closed)
		_mark_counted(code)
	return {"counted": len(rows), "changed": changed}


def _mark_counted(item_code):
	if _has("atelier_packs"):
		_save_cfg(item_code, {**_cfg_of(item_code, lock=True), "checked": nowdate()})


@frappe.whitelist()
def material_ledger(item_code, limit=60):
	"""Every move of one material with the balance after it, and the order or supplier behind it."""
	api._require("Bin")
	_material(item_code)
	company = api._company()
	store = store_for(company)
	rows = frappe.get_all("Stock Ledger Entry", filters={"item_code": item_code, "warehouse": store, "is_cancelled": 0},
		fields=["posting_date", "voucher_type", "voucher_no", "actual_qty", "qty_after_transaction", "valuation_rate", "owner"],
		order_by="posting_date desc, posting_time desc, creation desc", limit=cint(limit) or 60)
	entries = [r.voucher_no for r in rows if r.voucher_type == "Stock Entry"] or [""]
	entry_fields = ["atelier_printer_test", "atelier_test_length_m"] if frappe.db.has_column("Stock Entry", "atelier_printer_test") else []
	if frappe.db.has_column("Stock Entry", "atelier_issue_reason"):
		entry_fields += ["atelier_issue_reason", "atelier_roll_id"]
	info = {e.name: e for e in frappe.get_all("Stock Entry", filters={"name": ["in", entries]}, fields=["name", "project", "remarks", *entry_fields])}
	orders = {o.project: o for o in frappe.get_all("Sales Order", filters={"project": ["in", [e.project for e in info.values() if e.project] or [""]]}, fields=["name", "project", "atelier_subject"])}
	bills = [r.voucher_no for r in rows if r.voucher_type == "Purchase Invoice"] or [""]
	sup = dict(frappe.db.sql("select name, supplier_name from `tabPurchase Invoice` where name in %s", [bills]))
	# a count keeps actual_qty 0 in ERPNext: show the change it made instead of «+0»
	for k, r in enumerate(rows):
		if r.voucher_type == "Stock Reconciliation" and not flt(r.actual_qty):
			older = rows[k + 1].qty_after_transaction if k + 1 < len(rows) else 0
			r.actual_qty = round(flt(r.qty_after_transaction) - flt(older), 4)
	for r in rows:
		e = info.get(r.voucher_no)
		so = orders.get(e.project) if e and e.project else None
		r.order, r.order_title = (so.name, so.atelier_subject or so.name) if so else (None, None)
		r.note = (e.remarks if e and not so else None) or sup.get(r.voucher_no)
		if e:
			r.issue_reason, r.roll_id = e.get("atelier_issue_reason"), e.get("atelier_roll_id")
			r.draw_length = flt(e.get("atelier_test_length_m")) or None
		if e and e.get("atelier_printer_test"):
			r.printer_test = True
			r.test_length_m = flt(e.atelier_test_length_m) or None
	month = str(frappe.utils.get_first_day(nowdate()))
	parts = _month_parts(item_code, store, month)
	people = {u: frappe.utils.get_fullname(u) for u in {r.owner for r in rows}}
	for r in rows:
		r.by = people[r.pop("owner")]
	use = usage(store, [item_code]).get(item_code) or frappe._dict(daily=0, month_used=0)
	# the price as bought (per roll / pack) and per stock unit: a roll at 5,000 is 93.46 per m², not 5,000 per m²
	last = frappe.db.sql("""select pi.posting_date, pi.supplier_name, pii.rate, pii.uom, pii.conversion_factor,
		pii.amount / nullif(pii.stock_qty, 0) as stock_rate from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent
		where pii.item_code=%s and pi.company=%s and pii.warehouse=%s and pi.docstatus=1 and pi.is_return=0 order by pi.posting_date desc, pi.creation desc limit 1""", (item_code, company, store), as_dict=True)
	cycles = frappe.get_all("Material Cycle", filters={"item": item_code}, fields=["opened_on", "closed_on", "size", "cost", "recorded", "gap", "coverage"],
		order_by="closed_on desc, creation desc", limit=12) if _cycles_ok() else []
	real, good = _real_cost(item_code)  # the same figure as the stock list and the reports (all reliable cycles)
	out = {"rows": rows, "month": parts, "month_used": use.month_used, "daily": use.daily, "last_buy": last[0] if last else None, "cycles": cycles, "real_cost": real, "good_cycles": good}
	if not api._can("GL Entry"):
		# production staff see quantities only: no purchase price, valuation or cycle cost
		for x in rows:
			x.pop("valuation_rate", None)
		for c in cycles:
			c.pop("cost", None)
		if out["last_buy"]:
			out["last_buy"] = {"posting_date": out["last_buy"].posting_date, "supplier_name": out["last_buy"].supplier_name}
		out["real_cost"] = None
	return out


def studio_paper(code):
	from atelier import studio

	family = _cfg_family(code)
	cfg = _cfg_of(code)
	return family == "roll" and bool(cfg["print_grade"]) or family in ("count", "", None) and bool(studio.sheet_size(cfg["size"]))


def _needed(so, planned=None):
	from atelier.additions import goods

	totals = {}
	for line in so.items:
		if getattr(line, "atelier_stock_role", None):
			continue
		for code, qty in goods(line).items():
			totals[code] = totals.get(code, 0) + qty
		plan = (planned or {}).get(line.name)
		codes = {row["item_code"] for row in plan["stock"]} if plan and "stock" in plan else {plan["item_code"]} if plan else set()
		if plan and plan.get("plate_stock"):
			codes.add(plan["plate_stock"]["code"])
		grades = {_cfg_of(code)["print_grade"].casefold() for code in codes if _cfg_family(code) == "roll"} - {""}
		for row in _recipe(line.item_code):
			code = row["item_code"]
			if (plan and plan.get("execution", {}).get("source") == "supplier"
				and studio_paper(code)):
				continue
			if code in codes or (grades and _cfg_family(code) == "roll" and _cfg_of(code)["print_grade"].casefold() in grades):
				continue  # Keep recipe components like a distinct laminating roll and eyelets.
			totals[row["item_code"]] = totals.get(row["item_code"], 0) + flt(line.qty) * flt(row["qty"])
	return totals


@frappe.whitelist()
def order_materials(order):
	"""What the order's services use. A quantity in a whole-number unit rounds up."""
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("read")
	return _order_materials(so)


def snapshot_materials(order):
	"""Freeze estimated stock outflow at order creation/edit. Never post a ledger entry."""
	so = frappe.get_doc("Sales Order", order)
	if so.get("atelier_materials_done") or not frappe.db.has_column("Sales Order", "atelier_expected_stock"):
		return
	rows = _order_materials(so)["rows"]
	store, total = store_for(so.company), 0
	for row in rows:
		rate = flt(frappe.db.get_value("Bin", {"warehouse": store, "item_code": row["item_code"]}, "valuation_rate")) if row["item_code"] else 0
		if rate <= 0 or row.get("plan_invalid"):
			total = None
			break
		total += rate * row["need"]
	frappe.db.set_value("Sales Order", order, "atelier_expected_stock",
		str(round(total, 2)) if rows and total is not None else None, update_modified=False)


def piece_feed(code, width, metres):
	"""Whole job feed in metres, including gaps and spoilage."""
	width, length = flt(width), round(flt(metres), 3)
	need = round(width * length, 3)
	if not math.isfinite(need) or min(width, length, need) <= 0:
		frappe.throw(_("راجع طول السحب وعرض اللفّة."))
	return {"item_code": code, "item_name": code, "length": length, "roll_width": width, "need": need}


def _order_materials(so):
	from atelier import montage, studio
	store, rows = store_for(so.company), []
	outsourced = _outsourced(so.name)
	planned = {}
	for line in so.items:
		if line.get("atelier_stock_role"):
			code = line.atelier_material
			item = frappe.db.get_value("Item", code, ["item_name", "stock_uom", "disabled", "is_stock_item"], as_dict=True)
			reserved = flt(frappe.db.get_value("Bin", {"warehouse": store, "item_code": code}, "reserved_qty"))
			rows.append({"item_code": code, "item_name": item.item_name if item else code, "uom": line.atelier_unit,
				"line": _plain(line.description or line.item_name)[:80], "plan_ref": "stock:" + line.name,
				"stock_role": line.atelier_stock_role, "need": flt(line.qty), "on_hand": max(0, _on_hand(code, store) - max(0, reserved)),
				"plan_invalid": not item or item.disabled or not item.is_stock_item or item.stock_uom != line.atelier_unit})
			continue
		if plan := montage.actual_plan(line):
			planned[line.name] = plan if "stock" in plan else montage.stock_amounts(plan)
		elif plan := montage.read_plan(line.get("atelier_montage")):
			if "stock" in plan:
				planned[line.name] = {**plan, "stale": True}
		elif plan := montage.saved(line.get("atelier_montage")):
			planned[line.name] = plan
		elif line.get("atelier_length") and line.get("atelier_width") and line.get("atelier_material") and not line.get("atelier_montage"):
			from atelier.simple import units
			if any(u["name"] == line.get("atelier_unit") and u["calc"] == "count" for u in units()):
				planned[line.name] = piece_feed(line.atelier_material, line.atelier_width / 1000, line.atelier_length)
	current = montage._rolls(so.company) if planned else {}
	codes = {row["item_code"] for p in planned.values() for row in p.get("stock", ())}
	studio_media = studio.catalog(so.company, sorted(codes)) if codes else {}
	needed = _needed(so, planned)
	for line in so.items:
		plan = planned.get(line.name)
		if not plan or (outsourced and not plan.get("execution")):
			continue
		if "stock" in plan:
			if plate := plan.get("plate_stock"):
				code = plate["code"]
				item = frappe.db.get_value("Item", code, ["item_name", "stock_uom", "disabled"], as_dict=True)
				rows.append({"item_code": code, "item_name": item.item_name if item else code,
					"uom": item.stock_uom if item else "", "line": _("ألواح الأوفست"), "plan_ref": line.name + ":plates",
					"need": plate["qty"], "on_hand": _on_hand(code, store),
					"plan_invalid": not item or item.disabled or _cfg_family(code) != "count"})
			for index, material in enumerate(plan["stock"]):
				code = material["item_code"]
				medium = studio_media.get(code)
				valid = not plan.get("stale") and studio.stock_valid(material, medium)
				if valid:
					valid = studio.stock_fits_plan(plan, material, medium, so.company)
				rows.append({"item_code": code, "item_name": material["item_name"], "uom": material["uom"],
					"line": _plain(line.description or line.item_name)[:80], "plan_ref": f"{line.name}:{index}",
					"draw_length": (plan["length_mm"] + plan.get("ends_mm", 0)) / 1000 if plan["length_mm"] else None,
					"lost": round(sum(material["loss"][k] for k in ("setup", "spoil")), 3) if material.get("loss") else 0,
					"need": material["need"], "on_hand": medium["available"] if medium else 0, "plan_invalid": not valid,
					# nothing open and a closed roll in stock: the issue opens it, so a whole roll is there
					"open_area": (medium["open_length_mm"] or (medium["height_mm"] if medium["closed_rolls"] else 0)) * medium["width_mm"] / 1e6
						if medium and medium.get("open_length_mm") is not None and plan["input"].get("roll_feed_version") == 1 else None})
			continue
		code = plan["item_code"]
		roll = current.get(code)
		cfg = material_cfg(roll.atelier_packs) if roll else {}
		available = max(0, flt(roll.actual_qty) - max(0, flt(roll.reserved_qty))) if roll else 0
		valid = cfg.get("width") == plan["roll_width"] and (not cfg.get("length") or cfg["length"] >= plan["length"])
		rows.append({"item_code": code, "item_name": roll.item_name if roll else plan["item_name"], "uom": "م²",
			"line": _plain(line.description or line.item_name)[:80], "plan_ref": line.name, "draw_length": plan["length"],
			"need": plan["need"], "on_hand": available, "plan_invalid": not valid})
	# Design work can be billed by piece or area without consuming stock.
	linked = [line for line in so.items if not outsourced and line.get("atelier_material")
		and not line.get("atelier_stock_role") and line.name not in planned]
	if linked:
		from atelier.simple import units

		rolls, sheets = _rolls(store), _sheets(store)
		scale = {u["name"]: (0.0001 if u.get("scale") == "cm" else 1) for u in units() if u["calc"] == "area"}
		for line in linked:
			code = line.atelier_material
			if any(r["item_code"] == code for r in _recipe(line.item_code)):
				continue
			row = {"issue_ref": line.name, "item_code": code, "line": _plain(line.description or line.item_name)[:80]}
			if code in rolls and line.get("atelier_unit") in scale:
				m = rolls[code]
				area = flt(line.qty) * scale[line.atelier_unit]
				row.update(area=area, uom="م²", need=round(area * (1 + m["waste"] / 100), 3))
			elif code in sheets:
				m = sheets[code]
				per = max(1, flt(line.get("atelier_per_sheet"))) if m["paper"] else 1
				row.update(uom=m["uom"], per=per, need=math.ceil(round(flt(line.qty) / per * (1 + m["waste"] / 100), 6)))
			else:
				rows.append({**row, "item_name": code, "on_hand": 0, "need": 0, "uom": "", "plan_invalid": True})
				continue
			rows.append({**row, "item_name": m["item_name"], "on_hand": m["on_hand"], "waste": m["waste"]})
	for code, qty in needed.items():
		item = frappe.db.get_value("Item", code, ["item_name", "stock_uom", "disabled"], as_dict=True)
		if not item or item.disabled:
			continue
		if frappe.db.get_value("UOM", item.stock_uom, "must_be_whole_number"):
			qty = math.ceil(round(qty, 6))
		rows.append({"issue_ref": "recipe:" + code, "item_code": code, "item_name": item.item_name, "uom": item.stock_uom, "need": round(qty, 3), "on_hand": _on_hand(code, store)})
	if rows:
		from atelier import simple

		show_cost = api._can("GL Entry") and simple.cost_admin()
		bins = {b.item_code: b for b in frappe.get_all("Bin",
			filters={"warehouse": store, "item_code": ["in", list({r["item_code"] for r in rows})]},
			fields=["item_code", "actual_qty", "reserved_qty", "valuation_rate"])}
		for row in rows:
			b = bins.get(row["item_code"])
			if _cfg_family(row["item_code"]) == "roll":
				cfg = _cfg_of(row["item_code"])
				row["roll_id"] = cfg["roll_id"] or ""
				row["cfg"] = material_badge(cfg)
			row["on_hand"] = min(row["on_hand"], max(0, flt(b.actual_qty) - max(0, flt(b.reserved_qty))) if b else 0)
			if show_cost:
				row["unit_cost"] = b.valuation_rate if b and flt(b.valuation_rate) > 0 else None
	state = material_status(so, rows)
	return {"rows": rows, **state, "done": state["status"] == "issued", "delivered": flt(so.per_delivered) >= 100,
		"title": so.get("atelier_subject") or so.name, "outsourced": outsourced}


def _sheets(store):
	"""Materials used by the sheet or the piece (paper, card…): everything stocked that is neither a roll nor an ink bottle."""
	from atelier import studio

	fam = ["atelier_family"] if _has("atelier_family") else []
	out = {}
	for r in frappe.get_all("Item", filters={"disabled": 0, "is_stock_item": 1}, fields=["name", "item_name", "stock_uom", "atelier_packs", *fam]):
		way = r.get("atelier_family") or ""
		if way in ("roll", "bottle") or (not way and r.stock_uom in ("م²", "m²", "Litre", "لتر", "قارورة")):
			continue
		c = material_cfg(r.atelier_packs)
		out[r.name] = {"item_code": r.name, "item_name": r.item_name, "uom": r.stock_uom, "paper": bool(studio.sheet_size(c["size"]) or r.stock_uom in ("ورقة", "Feuille", "Sheet")), "waste": c["waste"], "on_hand": _on_hand(r.name, store)}
	return out


def _project_issues(so):
	if not so.project:
		return {}
	return dict(frappe.db.sql("""select d.item_code, sum(d.qty) from `tabStock Entry` e
		join `tabStock Entry Detail` d on d.parent=e.name where e.project=%s
		and e.docstatus=1 and e.stock_entry_type='Material Issue' group by d.item_code""", so.project))


def material_status(so, rows):
	planned = {}
	for row in rows:
		if row.get("plan_ref"):
			code = row["item_code"]
			planned[code] = planned.get(code, 0) + row["need"]
	reason = so.get("atelier_materials_resolution")
	if reason:
		status = "exempt"
	elif so.get("atelier_materials_done"):
		issued = _project_issues(so) if planned else {}
		status = "review" if any(flt(issued.get(code)) + 1e-8 < qty for code, qty in planned.items()) else "issued"
	else:
		status = "pending" if rows else "none"
	return {"status": status, "required": bool(planned), "reason": reason,
		"can_reopen": status == "review" and not issued, "can_resolve": status in ("pending", "review") and bool(planned)}


@frappe.whitelist(methods=["POST"])
def skip_materials(order, reason=None):
	"""Record a reviewed no-consumption decision separately from an actual stock issue."""
	from atelier import simple

	api.lock_order(order)
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("write")
	form = _order_materials(so)
	if so.docstatus == 2 or not form["rows"] or form["status"] in ("issued", "exempt"):
		frappe.throw(_("حالة الطلب لا تسمح بتجاوز صرف المواد."))
	if form["required"]:
		simple._manager_only()
		if _project_issues(so):
			frappe.throw(_("توجد حركات لهذا الطلب. راجعها قبل أي تسوية."))
	if not (reason := (reason or "").strip()[:400]):
		frappe.throw(_("أدخل سبب عدم الصرف."))
	so.db_set({"atelier_materials_done": 0, "atelier_materials_resolution": reason})
	simple._log(order, _("سجّل إعفاء من صرف المواد: {0}").format(reason))
	return True


@frappe.whitelist(methods=["POST"])
def reopen_materials(order, reason):
	from atelier import simple

	simple._manager_only()
	api.lock_order(order)
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("write")
	if so.docstatus == 2 or not _order_materials(so)["can_reopen"]:
		frappe.throw(_("راجع حركات المخزون المرتبطة قبل إعادة فتح الصرف."))
	if not (reason := (reason or "").strip()[:400]):
		frappe.throw(_("أدخل سبب إعادة فتح الصرف."))
	so.db_set("atelier_materials_done", 0)
	simple._log(order, _("أعاد فتح صرف المواد: {0}").format(reason))
	return True


def _verified_issue(so, submitted):
	form = _order_materials(so)
	approved = {r.get("plan_ref") or r["issue_ref"]: r for r in form["rows"]}
	missing = set(approved)
	seen, totals, available, open_area = set(), {}, {}, {}
	for row in submitted:
		ref = row.get("plan_ref") or row.get("issue_ref")
		spec = approved.get(ref)
		if not spec or ref in seen:
			frappe.throw(_("يوجد سطر صرف مكرر أو غير معتمد لهذا الطلب. افتح نافذة الصرف مجددًا."))
		seen.add(ref)
		code, qty = row.get("item_code"), flt(row.get("qty"))
		if "roll_id" in spec and code == spec["item_code"]:
			current = _cfg_of(code, lock=True)["roll_id"] or ""
			if row.get("roll_id", spec["roll_id"]) != current:
				frappe.throw(_("تغيّرت اللفّة المستخدمة. افتح نافذة الصرف مجددًا."))
		if spec.get("plan_ref"):
			if spec["plan_invalid"] or code != spec["item_code"] or qty != spec["need"]:
				frappe.throw(_("تغيّر مونتاج الطلب أو قياس الخامة. راجع البند قبل الصرف."))
			missing.discard(ref)
			if spec.get("open_area") is not None:
				open_area[code] = math.ceil(round(spec["open_area"] * 1000, 8)) / 1000
		if spec.get("plan_invalid") or code != spec["item_code"] or not math.isfinite(qty) or qty <= 0 or qty != spec["need"]:
			frappe.throw(_("تحقق من المادة والكمية المعتمدتين لهذا البند."))
		missing.discard(ref)
		on_hand = flt(spec["on_hand"])
		available[code] = min(available.get(code, on_hand), on_hand)
		totals[code] = totals.get(code, 0) + qty
	if missing:
		frappe.throw(_("أكمل جميع مواد الطلب المعتمدة."))
	for code, qty in totals.items():
		if qty - available[code] > 1e-8:
			frappe.throw(_("ينقص من «{0}» {1} لصرف مواد الطلب.").format(code, round(qty - available[code], 3)))
		if code in open_area and qty - open_area[code] > 1e-8:
			frappe.throw(_("العمل يحتاج {0} م² من «{1}»، وفي اللفّة الواحدة المتاحة {2} م² فقط. افتح لفّة جديدة من المخزون أو قسّم العمل.").format(
				round(qty, 2), frappe.db.get_value("Item", code, "item_name"), round(open_area[code], 2)))


@frappe.whitelist(methods=["POST"])
def issue_order_materials(order, rows):
	"""One confirmation per order. All lines succeed together, or none is issued."""
	_need("Stock Entry")
	api.lock_order(order)
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("write")
	if so.docstatus == 2:
		frappe.throw(_("سبق إلغاء هذا الطلب"))
	if so.get("atelier_materials_resolution"):
		frappe.throw(_("سُجّل إعفاء من صرف مواد هذا الطلب."))
	if cint(so.get("atelier_materials_done")):
		frappe.throw(_("سُجّل إنهاء الصرف سابقًا. راجع حركاته قبل إعادة الصرف."))
	submitted = frappe.parse_json(rows) or []
	if not isinstance(submitted, list) or any(not isinstance(row, dict) for row in submitted):
		frappe.throw(_("راجع مواد الطلب."))
	if (any(line.get("atelier_montage") or line.get("atelier_material") or line.get("atelier_stock_role") for line in so.items)
		or any(r.get("issue_ref") or r.get("plan_ref") for r in submitted) or _needed(so)):
		if so.docstatus != 1:
			frappe.throw(_("اعتمد الطلب قبل صرف مواده."))
		_verified_issue(so, submitted)
	frappe.db.savepoint("atelier_issue_materials")
	try:
		from atelier import montage

		prints = {}
		line_ids = {line.name for line in so.items}
		roles = {"stock:" + line.name: line.atelier_stock_role for line in so.items if line.get("atelier_stock_role")}
		for line in so.items:
			plan = montage.actual_plan(line) or {}
			setup = plan.get("execution") or {}
			if setup.get("mode") == "inside" and (area := ink.printed_area(plan)) > 0:
				prints[line.name + ":0"] = (setup["press"], area)
		issued = []
		for r in submitted:
			if r.get("item_code") and flt(r.get("qty")) > 0:
				ref = r.get("plan_ref") or r.get("issue_ref") or ""
				line_id = ref.removeprefix("stock:").split(":", 1)[0]
				press, area = prints.get(ref, (None, 0))
				issued.append(_stock_issue(r["item_code"], r["qty"], order, _("مواد طلب {0}").format(order),
					press=press, area=area, reason=roles.get(ref), sales_line=line_id if line_id in line_ids else None))
		if not issued:
			frappe.throw(_("اختر مادة وكمية للصرف."))
		so.db_set("atelier_materials_done", 1)
	except Exception:
		frappe.db.rollback(save_point="atelier_issue_materials")
		raise
	return issued


@frappe.whitelist()
def supplier_names():
	"""Suppliers to pick from when buying (fresh each time, so one added a minute ago is there)."""
	return frappe.get_list("Supplier", filters={"disabled": 0}, fields=["name", "supplier_name"], order_by="supplier_name asc", limit=1000)



def _outsourced(order):
	if not frappe.db.has_column("Sales Order", "atelier_outsourced"):
		return False
	return cint(frappe.db.get_value("Sales Order", order, "atelier_outsourced"))


@frappe.whitelist(methods=["POST"])
def mark_outsourced(order, on=1):
	"""The card went through a «عمل عند مورد» column: remembered on the order even if it moves on later."""
	so = frappe.get_doc("Sales Order", order)
	so.check_permission("write")
	if not frappe.db.has_column("Sales Order", "atelier_outsourced"):
		custom_fields()
		frappe.clear_cache(doctype="Sales Order")
	so.db_set("atelier_outsourced", 1 if cint(on) else 0)
	from atelier.labour import record
	# nothing to ask when the lines already say what their supplier takes
	return {"known": any(x.get("outside") and flt(x.get("other")) > 0 for x in record(so.name)["items"])}


@frappe.whitelist(methods=["POST"])
def outsource_cost(order, amount, supplier=None, note=None):
	"""What the supplier charged for this order, added to its cost (type «عند مورد»)."""
	from atelier import simple

	from atelier.studio_production import print_plans

	so = frappe.get_doc("Sales Order", order)
	if print_plans(so.items):
		frappe.throw(_("تُسجَّل تكلفة المورد لهذا الطلب من بنود المونتاج والفواتير المرتبطة بها."))
	amount = flt(amount)
	if amount <= 0:
		frappe.throw(_("اكتب المبلغ"))
	view = simple.card_cost(order)
	sup = frappe.db.get_value("Supplier", supplier, "supplier_name") if supplier else None
	text = " — ".join(x for x in (_("طباعة عند مورد"), sup, (note or "").strip()[:60]) if x)[:140]
	lines = [{k: l.get(k) for k in ("cost_type", "description", "qty", "rate")} for l in view.get("lines") or []]
	types = simple.custom_list("cost_types")
	kind = next((c["value"] for c in types if c["value"] == "Sous-traitance"), None) or next((c["value"] for c in types if "مورد" in (c.get("label") or "")), None) or types[0]["value"]
	lines.append({"cost_type": kind, "description": text, "qty": 1, "rate": amount})
	simple.save_card_cost(order, json.dumps({"lines": lines, "qty": view.get("qty") or 1, "waste_percent": view.get("waste_percent") or 0}))
	return True


# ---------------------------------------------------------------- reports: what the materials really cost


def _real_cost(item_code):
	good = frappe.get_all("Material Cycle", filters={"item": item_code, "coverage": [">=", 70], "recorded": [">", 0]}, fields=["cost", "recorded"]) if _cycles_ok() else []
	return (sum(flt(c.cost) for c in good) / sum(flt(c.recorded) for c in good)) if len(good) >= 3 else None, len(good)


@frappe.whitelist()
def materials_report(period="month", start=None, end=None):
	"""Per material over a period: used (qty and money), waste from finished cycles, purchase vs real unit cost, and how much to trust it."""
	api._require("GL Entry")
	from atelier.simple import _period

	a, b = _period(period, start, end)[:2]
	company = api._company()
	store = store_for(company)
	fam = ["atelier_family"] if _has("atelier_family") else []
	breakdown = _issue_breakdown(company, a, b)
	used = {}
	for r in breakdown:
		qty, value = used.get(r.item_code, (0, 0))
		used[r.item_code] = (qty + flt(r.qty), value + flt(r.amount))
	items = frappe.get_all("Item", filters={"is_stock_item": 1},
		or_filters=[["disabled", "=", 0], ["name", "in", list(used) or [""]]],
		fields=["name", "item_name", "stock_uom", "safety_stock", "atelier_packs", *fam])
	cyc = {}
	if _cycles_ok():
		for c in frappe.get_all("Material Cycle", filters={"closed_on": ["between", [a, b]]}, fields=["item", "size", "cost", "recorded", "gap", "coverage"]):
			x = cyc.setdefault(c.item, {"n": 0, "good": 0, "gap": 0, "size": 0, "gap_value": 0, "weak": 0, "weak_value": 0})
			x["n"] += 1
			if flt(c.coverage) < 70:
				# too little recorded on orders to call it waste, but the gap is real: shown apart, never hidden
				x["weak"] += max(0, flt(c.gap))
				x["weak_value"] += max(0, flt(c.gap)) * (flt(c.cost) / flt(c.size) if flt(c.size) else 0)
			if flt(c.coverage) >= 70:
				x["good"] += 1
				x["gap"] += max(0, flt(c.gap))
				x["size"] += flt(c.size)
				x["gap_value"] += max(0, flt(c.gap)) * (flt(c.cost) / flt(c.size) if flt(c.size) else 0)
	buy = {r[0]: flt(r[1]) for r in frappe.db.sql("""select pii.item_code, sum(pii.base_net_amount) / nullif(sum(pii.stock_qty), 0) from `tabPurchase Invoice Item` pii
		join `tabPurchase Invoice` pi on pi.name=pii.parent where pi.docstatus=1 group by pii.item_code""")}
	bins = {r.item_code: r for r in frappe.get_all("Bin", filters={"warehouse": store}, fields=["item_code", "actual_qty", "stock_value", "valuation_rate"])}
	doubtful = doubtful_limits(company)
	rows = []
	for it in items:
		way = it.get("atelier_family") or ("roll" if it.stock_uom in ("م²", "m²") else "")
		q, v = used.get(it.name, (0, 0))
		real, good_all = _real_cost(it.name)
		c = cyc.get(it.name) or {}
		unit = buy.get(it.name) or flt((bins.get(it.name) or {}).get("valuation_rate"))
		rows.append({"item_code": it.name, "item_name": it.item_name, "uom": it.stock_uom, "way": way, "used": round(q, 3), "used_value": round(v, 2),
			"cycles": c.get("n", 0), "good": c.get("good", 0), "waste": round(c.get("gap", 0), 3), "waste_pct": round(c["gap"] / c["size"] * 100, 1) if c.get("size") else None,
			"waste_value": round(c.get("gap_value", 0), 2), "weak": round(c.get("weak", 0), 3), "weak_value": round(c.get("weak_value", 0), 2), "unit_buy": round(unit, 4), "unit_real": round(real, 4) if real else None, "good_all": good_all,
			"diff_pct": round((real - unit) / unit * 100, 1) if real and unit else None,
			"stock_value": flt((bins.get(it.name) or {}).get("stock_value")), "low": bool(it.safety_stock) and flt((bins.get(it.name) or {}).get("actual_qty")) < doubtful.get(it.name, flt(it.safety_stock))})
	from atelier.studio_production import presses

	names = {p["id"]: p["name"] for p in presses(company)}
	rates = ink.rates(company)
	models = [{"id": key, "name": names.get(key, key), **model} for key, model in rates.items()]
	rows.sort(key=lambda r: (-r["waste_value"], -r["used_value"]))
	tests = _printer_test_totals(company, a, b)
	for row in tests:
		model = rates.get(row.press, {})
		row.ink_reference = flt(row.qty * model["rate"], 2) if row.length_m and model.get("rate") and not model.get("pending") else None
	return {"from": str(a), "to": str(b), "rows": rows,
		"issue_breakdown": breakdown,
		"printer_tests": {"rows": tests, "count": sum(r["test_count"] for r in tests),
			"length_m": round(sum(flt(r["length_m"]) for r in tests), 6),
			"value": round(sum(flt(r["value"]) for r in tests), 2)},
		"used_value": round(sum(flt(r.amount) for r in breakdown), 2), "waste_value": round(sum(r["waste_value"] for r in rows), 2), "weak_value": round(sum(r["weak_value"] for r in rows), 2),
		"cycles": sum(r["cycles"] for r in rows), "good": sum(r["good"] for r in rows), "stock_value": round(sum(r["stock_value"] for r in rows), 2),
		"low": sum(1 for r in rows if r["low"]), "ink_models": models}


def _issue_breakdown(company, start, end):
	if not frappe.db.has_column("Stock Entry", "atelier_issue_reason"):
		frappe.throw(_("رحّل قاعدة البيانات قبل عرض تقرير الصرف."))
	return frappe.db.sql("""select coalesce(nullif(se.atelier_issue_reason,''), case
			when se.atelier_printer_test=1 then 'test' when coalesce(se.project,'')<>'' then 'production'
			when coalesce(se.atelier_ink_press,'')<>'' then 'ink' else 'unknown' end) as reason,
			i.name as item_code, i.item_name, i.stock_uom as uom, se.atelier_roll_id as roll_id,
			sum(-sle.actual_qty) as qty, sum(-sle.stock_value_difference) as amount,
			count(distinct se.name) as moves
		from `tabStock Ledger Entry` sle join `tabStock Entry` se on se.name=sle.voucher_no
		join `tabItem` i on i.name=sle.item_code
		where sle.voucher_type='Stock Entry' and sle.is_cancelled=0 and sle.actual_qty<0
			and se.docstatus=1 and se.stock_entry_type='Material Issue' and se.company=%s
			and sle.posting_date between %s and %s
		group by reason, i.name, i.item_name, i.stock_uom, se.atelier_roll_id
		order by i.item_name, roll_id, reason""", (company, start, end), as_dict=True)


def _printer_test_totals(company, start, end):
	if not frappe.db.has_column("Stock Entry", "atelier_printer_test"):
		return []
	rows = frappe.db.sql("""with test_issues as (
			select sle.voucher_no, sle.item_code, sum(-sle.actual_qty) as qty,
				sum(-sle.stock_value_difference) as value, max(se.atelier_test_length_m) as length_m, max(se.atelier_ink_press) as press, max(se.posting_date) as tested
			from `tabStock Ledger Entry` sle
			join `tabStock Entry` se on se.name=sle.voucher_no
			where sle.voucher_type='Stock Entry' and sle.is_cancelled=0 and sle.actual_qty<0
				and se.docstatus=1 and se.stock_entry_type='Material Issue' and se.atelier_printer_test=1
				and se.company=%s and sle.posting_date between %s and %s
			group by sle.voucher_no, sle.item_code
		)
		select t.item_code, t.press, max(t.tested) as tested, i.item_name, i.stock_uom as uom, count(*) as test_count,
			sum(t.qty) as qty, sum(t.value) as value, sum(t.length_m) as length_m
		from test_issues t join `tabItem` i on i.name=t.item_code
		group by t.item_code, t.press, i.item_name, i.stock_uom
		order by value desc, i.item_name, t.item_code""", (company, start, end), as_dict=True)
	from atelier.studio_production import presses
	names = {p["id"]: p["name"] for p in presses(company)}
	for row in rows:
		row.press_name = names.get(row.press, row.press)
	return rows


@frappe.whitelist()
def material_detail(item_code):
	"""One material: every finished roll / ream, and what each supplier charged per roll / ream over time."""
	api._require("GL Entry")
	item = _material(item_code)
	c = _cfg_of(item.name)
	cycles = frappe.get_all("Material Cycle", filters={"item": item.name}, fields=["opened_on", "closed_on", "size", "cost", "recorded", "gap", "coverage", "orders"],
		order_by="closed_on desc, creation desc", limit=24) if _cycles_ok() else []
	for x in cycles:
		x.days = (frappe.utils.getdate(x.closed_on) - frappe.utils.getdate(x.opened_on)).days if x.opened_on and x.closed_on else None
		try:
			x.n_orders = len([o for o in json.loads(x.pop("orders") or "[]") if o.get("order")])
		except ValueError:
			x.n_orders = 0
		x.real = round(flt(x.cost) / flt(x.recorded), 4) if flt(x.recorded) > 0 and flt(x.coverage) >= 70 else None
	buys = frappe.db.sql("""select pi.posting_date, pi.supplier_name, pii.base_net_amount / nullif(pii.stock_qty, 0) unit from `tabPurchase Invoice Item` pii
		join `tabPurchase Invoice` pi on pi.name=pii.parent where pi.docstatus=1 and pii.item_code=%s order by pi.posting_date asc, pi.creation asc limit 40""", item.name, as_dict=True)
	size = c["pack_qty"] if c["pack_qty"] > 0 else 1
	for x in buys:
		x.per_pack = round(flt(x.unit) * size, 2)
	return {"pack": c["pack"] or "", "size": size, "uom": item.stock_uom, "cycles": cycles, "buys": buys}


# ---------------------------------------------------------------- profit per order and pricing help


def target_margin():
	return flt(frappe.db.get_default("atelier_target_margin") or 30)


@frappe.whitelist(methods=["POST"])
def set_target_margin(value):
	from atelier.simple import _manager_only

	_manager_only()
	v = max(0, min(90, flt(value)))
	frappe.db.set_default("atelier_target_margin", str(v))
	return v


def _ink_per_m2():
	"""Unassigned roll price hints can only use a single unambiguous roll press."""
	from atelier.studio_production import presses

	company = api._company()
	rolls = [p["id"] for p in presses(company) if p["kind"] == "roll" and not p.get("archived")]
	if len(rolls) != 1:
		return 0
	model = ink.rates(company).get(rolls[0], {})
	return 0 if model.get("pending") else model.get("rate", 0)


@frappe.whitelist()
def pricing_info():
	"""For the price hint under an order line: target margin, ink per m², real unit cost of each material.
	Costs are for those who see the books; others get the target only."""
	if not api._can("GL Entry"):
		return {"target": target_margin()}
	reals = {}
	if _cycles_ok():
		for r in frappe.db.sql("""select item, sum(cost), sum(recorded), count(*) from `tabMaterial Cycle` where coverage>=70 and recorded>0 group by item"""):
			if cint(r[3]) >= 3 and flt(r[2]) > 0:
				reals[r[0]] = round(flt(r[1]) / flt(r[2]), 4)
	return {"target": target_margin(), "ink_per_m2": _ink_per_m2(), "real": reals}


def _net_sales(sos):
	"""What each order really brings, tax left out: its price less the returns and the discounts agreed after it. An order
	closed before it was all invoiced brings what was invoiced."""
	from atelier.settlements import net_reduction, pending

	names = [s.name for s in sos] or [""]
	billed, back = {}, {}
	for order, is_return, amount in frappe.db.sql("""select coalesce(nullif(i.sales_order,''), prev.sales_order) so, s.is_return, sum(i.base_net_amount)
		from `tabSales Invoice Item` i join `tabSales Invoice` s on s.name=i.parent
		left join `tabSales Invoice Item` prev on prev.name=i.sales_invoice_item and prev.parent=s.return_against
		where s.docstatus=1 and coalesce(nullif(i.sales_order,''), prev.sales_order) in %s group by so, s.is_return""", [names]):
		(back if is_return else billed)[order] = flt(amount)
	waiting = pending(names)
	out = {}
	for s in sos:
		sale = billed.get(s.name, 0) if s.status == "Closed" else flt(s.net_total)
		share = flt(s.net_total) / flt(s.grand_total) if flt(s.grand_total) else 1
		out[s.name] = round(sale + back.get(s.name, 0) - net_reduction(s.name) - flt(waiting.get(s.name)) * share, 2)
	return out


def booked_expenses(projects):
	"""{project: [{description, account, amount, name}]}: expenses paid for one order. Stock and supplier invoices are
	not here, they are counted from their own documents."""
	from atelier.expenses import _clean

	out = {}
	for r in frappe.db.sql("""select g.project, g.voucher_no name, a.account_name account, max(coalesce(j.user_remark, '')) description, sum(g.debit-g.credit) amount
		from `tabGL Entry` g join `tabAccount` a on a.name=g.account left join `tabJournal Entry` j on j.name=g.voucher_no
		where g.is_cancelled=0 and g.voucher_type in ('Journal Entry', 'Payment Entry') and a.root_type='Expense' and g.project in %s
		group by g.project, g.voucher_no, a.name having abs(amount) > 0.004 order by g.posting_date""", [list(projects) or [""]], as_dict=True):
		r.description = _clean(r.description)
		out.setdefault(r.pop("project"), []).append(r)
	return out


def _supplier_labels(names):
	names = {n for n in names if n}
	return names | set(frappe.get_all("Supplier", filters={"name": ["in", list(names)]}, pluck="supplier_name")) if names else names


def order_profits(start=None, end=None, names=None):
	"""What each priced order brings, costs and leaves: the only place this is worked out (the profit report, the card and
	the export read it). Sale = _net_sales. Cost = materials taken from stock (their estimate until then) + the supplier's
	invoice (his estimate until then) + ink + work + the expenses paid for the order. No cost yet = no profit, never 100%."""
	from atelier.simple import material_cost_types

	info = pricing_info()
	# Posted, line-linked moves use their booked value. Historical moves retain cycle valuation.
	linked = "se.atelier_sales_line" if frappe.db.has_column("Stock Entry","atelier_sales_line") else "NULL"
	issued_codes = {}
	actual_stock = {}
	sos = frappe.get_all("Sales Order", filters={"docstatus": ["<", 2], **({"name": ["in", names]} if names is not None else {"transaction_date": ["between", [start, end]]})},
		fields=["name", "atelier_subject", "customer_name", "net_total", "grand_total", "status", "project", "transaction_date", "atelier_expected_stock",
			*(["atelier_delivery"] if frappe.db.has_column("Sales Order", "atelier_delivery") else [])], order_by="transaction_date desc", limit=500)
	pending = set(frappe.get_all("Sales Order Item", filters={"parent": ["in", [s.name for s in sos] or [""]], "atelier_price_pending": 1}, pluck="parent"))
	sos = [s for s in sos if s.name not in pending and flt(s.net_total) > 0]
	projects = {s.project: s.name for s in sos if s.project}
	fam = _has("atelier_family")
	issues = frappe.db.sql(f"""select se.project, sed.item_code, sum(sed.qty), sum(sed.amount), {linked}, it.stock_uom, {"it.atelier_family" if fam else "''"}
		from `tabStock Entry Detail` sed join `tabStock Entry` se on se.name=sed.parent join `tabItem` it on it.name=sed.item_code
		where se.docstatus=1 and se.stock_entry_type='Material Issue' and se.project in %s group by se.project, sed.item_code, {linked}""", [list(projects) or [""]])
	mat, rec, m2 = {}, {}, {}
	for proj, code, qty, amount, line_ref, uom_, way in issues:
		so = projects.get(proj)
		issued_codes.setdefault(so,set()).add(code)
		actual_stock[so] = actual_stock.get(so, 0) + flt(amount)
		real = info["real"].get(code)
		cost = flt(qty) * real if real and not line_ref else flt(amount)
		roll = way == "roll" or (not way and uom_ in ("م²", "m²"))
		bucket = mat if (roll or way == "count") else rec
		bucket[so] = bucket.get(so, 0) + cost
		if roll:
			m2[so] = m2.get(so, 0) + flt(qty)
	matl = material_cost_types()
	sup, other, billed = {}, {}, {}
	for est, so_name in frappe.db.sql("select name, sales_order from `tabCost Estimate` where sales_order in %s", [[s.name for s in sos] or [""]]):
		for l in frappe.get_all("Cost Estimate Line", filters={"parent": est}, fields=["cost_type", "amount"]):
			if l.cost_type == "Sous-traitance":
				sup[so_name] = sup.get(so_name, 0) + flt(l.amount)
				billed[so_name] = {"*"}
			elif l.cost_type in matl and (so_name in mat or so_name in rec):
				continue  # already counted from the stock it took
			else:
				other[so_name] = other.get(so_name, 0) + flt(l.amount)
	from atelier.studio_production import print_plans, subcontract_costs, unallocated_bills

	models = ink.rates(api._company())
	ink_cost = {}
	if models:
		for project, press, area in frappe.db.sql("""select project, atelier_ink_press, sum(atelier_printed_area)
			from `tabStock Entry` where docstatus=1 and stock_entry_type='Material Issue'
			and project in %s and atelier_printed_area>0 group by project, atelier_ink_press""", [list(projects) or [""]]):
			model = models.get(press)
			if model and not model["pending"]:
				key = projects.get(project)
				ink_cost[key] = ink_cost.get(key, 0) + flt(area) * model["rate"]
	by_order = {}
	if frappe.db.has_column("Sales Order Item", "atelier_montage"):
		for line in frappe.get_all("Sales Order Item", filters={"parent": ["in", [x.name for x in sos] or [""]],
			"atelier_montage": ["is", "set"]}, fields=["name", "parent", "atelier_montage"]):
			by_order.setdefault(line.parent, []).append(line)
	for order in sos:
		lines = by_order.get(order.name, [])
		plans = print_plans(lines)
		if not plans:
			legacy_bills = unallocated_bills(order.project)
			legacy = sum(flt(r.amount) for r in legacy_bills if r.scope != "other")
			if extra := sum(flt(r.amount) for r in legacy_bills if r.scope == "other"):
				other[order.name] = other.get(order.name, 0) + extra
			if legacy > 0:
				sup[order.name] = legacy
				billed[order.name] = _supplier_labels(r.supplier for r in legacy_bills if r.scope != "other")
			continue
		charges, extras = subcontract_costs(order.project, plans)
		billed[order.name] = _supplier_labels(r.supplier for r in unallocated_bills(order.project) if r.scope != "other")
		sup[order.name] = sum(r["amount"] for r in charges.values()) + sum(r["amount"] for r in extras if r["scope"] != "other")
		other[order.name] = other.get(order.name, 0) + sum(r["amount"] for r in extras if r["scope"] == "other")
	sales = _net_sales(sos)
	paid = booked_expenses(projects)
	for project, lines in paid.items():
		so = projects[project]
		other[so] = other.get(so, 0) + sum(flt(r.amount) for r in lines)
	from atelier.labour import period_costs
	work = period_costs(sos,issued_codes,ink_cost,by_order,billed)
	from atelier.additions import carriage, paid_deliveries
	deliveries = paid_deliveries([s.name for s in sos])
	for s in sos:
		if due := carriage(s, deliveries.get(s.name), paid.get(s.project, [])):
			other[s.name] = other.get(s.name, 0) + due
	rows = []
	for s in sos:
		parts = {"materials": round(mat.get(s.name, 0), 2), "supplier": round(sup.get(s.name, 0), 2), "recipes": round(rec.get(s.name, 0), 2),
			"ink": round(ink_cost.get(s.name, 0), 2), "other": round(other.get(s.name, 0), 2)}
		if s.name in work:
			parts["work"] = work[s.name]["work"]
		cost = sum(parts.values())
		sale = sales[s.name]
		rows.append({"minutes":work.get(s.name,{}).get("minutes",0), "order": s.name, "title": s.atelier_subject or s.name, "customer": s.customer_name, "date": str(s.transaction_date), "sale": sale, "price": flt(s.net_total),
			"stock_estimate": flt(s.atelier_expected_stock) if s.atelier_expected_stock else None,
			"stock_variance": round(actual_stock[s.name] - flt(s.atelier_expected_stock), 2)
				if s.atelier_expected_stock and s.name in actual_stock else None,
			"stock_actual": round(actual_stock[s.name], 2) if s.name in actual_stock else None,
			"cost": round(cost, 2), "parts": parts, "m2": round(m2.get(s.name, 0), 3), "profit": round(sale - cost, 2) if cost else None,
			"margin": round((sale - cost) / sale * 100, 1) if cost and sale > 0 else None})
	return rows


@frappe.whitelist()
def profit_report(period="month", start=None, end=None):
	from atelier.simple import _period, require_cost_admin
	require_cost_admin()

	target, info = target_margin(), pricing_info()
	rows = order_profits(*_period(period, start, end)[:2])
	costed = [r for r in rows if r["profit"] is not None]
	rows.sort(key=lambda r: (r["profit"] is None, r["margin"] if r["margin"] is not None else -999))
	sale_c, cost_c = sum(r["sale"] for r in costed), sum(r["cost"] for r in costed)
	under = [r for r in costed if r["margin"] is None or r["margin"] < target]
	return {"target": target, "ink_per_m2": info["ink_per_m2"], "rows": rows,
		"sales": round(sum(r["sale"] for r in rows), 2), "orders": len(rows), "costed": len(costed), "sales_costed": round(sale_c, 2),
		"cost": round(cost_c, 2), "parts": {k: round(sum(r["parts"].get(k,0) for r in costed), 2) for k in ("materials", "supplier", "recipes", "ink", "other","work")},
		"profit": round(sale_c - cost_c, 2), "margin": round((sale_c - cost_c) / sale_c * 100, 1) if sale_c else None,
		"under": len(under), "lost": round(sum(r["sale"] * target / 100 - (r["sale"] - r["cost"]) for r in under), 2), "losses": sum(1 for r in costed if r["profit"] < 0)}


@frappe.whitelist(methods=["POST"])
def deductible_tva_account(company):
	"""TVA paid on purchases, recoverable on the G50: 44566 in the Algerian chart, else any asset tax account."""
	return frappe.db.get_value("Account", {"company": company, "account_number": "44566", "is_group": 0}) or \
		frappe.db.get_value("Account", {"company": company, "account_type": "Tax", "root_type": "Asset", "is_group": 0})


def _material_rows(lines, store):
	"""Stock lines [{item_code, qty, rate, uom}] → invoice / order rows in their roll / ream / unit."""
	rows, packs = [], []
	for l in frappe.parse_json(lines) or []:
		if not l.get("item_code") or flt(l.get("qty")) <= 0:
			continue
		item = _material(l["item_code"])
		if flt(l.get("rate")) <= 0:
			frappe.throw(_("اكتب سعر «{0}»").format(frappe.db.get_value("Item", item.name, "item_name")))
		row = {"item_code": item.name, "qty": flt(l["qty"]), "rate": flt(l["rate"]), "warehouse": store}
		uom = (l.get("uom") or "").strip()
		if uom and uom != item.stock_uom:
			factor = flt(frappe.db.get_value("UOM Conversion Detail", {"parent": item.name, "uom": uom}, "conversion_factor"))
			if factor <= 0:
				c = _cfg_of(item.name)
				if c["pack"] == uom and c["pack_qty"] > 0:
					_pack_uom(item.name, uom, c["pack_qty"])
					factor = c["pack_qty"]
			if factor <= 0:
				frappe.throw(_("وحدة الشراء «{0}» غير معرّفة للمادة").format(uom))
			row.update({"uom": uom, "conversion_factor": factor})
			if abs(flt(l["qty"]) - round(flt(l["qty"]))) < 1e-9:
				packs.append((item.name, int(round(flt(l["qty"])))))
		rows.append(row)
	if not rows:
		frappe.throw(_("أضف مادة واحدة على الأقل"))
	return rows, packs


def _way(family, uom):
	return family if family in FAMILIES else "roll" if uom in ("م²", "m²", "m2") else "count"


@frappe.whitelist()
def supplier_materials(supplier):
	"""Materials for the supplier's purchase windows: the ones bought from this supplier first (last price per roll /
	ream / unit and its date), then all the others. Each with its purchase unit and what is in stock now."""
	if not (frappe.has_permission("Purchase Order", "create") or frappe.has_permission("Purchase Invoice", "create")):
		frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)
	fam = ", item.atelier_family" if _has("atelier_family") else ""
	company = api._company()
	cfg = ", item.atelier_packs" if _has("atelier_packs") else ""
	items = frappe.db.sql(f"""select item.name item_code, item.item_name, item.stock_uom uom{fam}{cfg},
		(select sum(actual_qty) from tabBin b where b.item_code=item.name and b.warehouse=%s) qty
		from tabItem item where item.is_stock_item=1 and item.disabled=0 order by item.item_name""", (store_for(company),), as_dict=True)
	last = {}
	for r in frappe.db.sql("""select i.item_code, i.rate, i.uom, d.posting_date day from `tabPurchase Invoice Item` i
		join `tabPurchase Invoice` d on d.name=i.parent where d.supplier=%s and d.company=%s and d.docstatus=1 and d.is_return=0
		order by d.posting_date desc, d.creation desc limit 500""", (supplier, company), as_dict=True):
		last.setdefault(r.item_code, r)
	out = []
	for i in items:
		c = material_cfg(i.get("atelier_packs"))
		w = _way(i.get("atelier_family"), i.uom)
		pack = {"name": "لفّة" if w == "roll" else c["pack"] or "رزمة", "qty": c["pack_qty"]} if w in ("roll", "count") and c["pack_qty"] > 0 else None
		b = last.get(i.item_code)
		out.append({"item_code": i.item_code, "item_name": i.item_name, "uom": i.uom, "qty": flt(i.qty), "pack": pack, "family": w, "width": c["width"], "cfg": material_badge(c),
			"last": {"rate": flt(b.rate), "uom": b.uom, "date": str(b.day)} if b else None})
	bought = sorted([x for x in out if x["last"]], key=lambda x: x["last"]["date"], reverse=True)
	return bought + [x for x in out if not x["last"]]


@frappe.whitelist(methods=["POST"])
def create_material_po(supplier, lines, schedule_date=None):
	return _create_material_po(supplier, lines, schedule_date)


def _create_material_po(supplier, lines, schedule_date=None, *, original=None, approved_request=None):
	"""A purchase order for materials: nothing enters the stock yet; it enters when the goods are received."""
	if not approved_request:
		_need("Purchase Order")
	if not supplier or not frappe.db.exists("Supplier", supplier):
		frappe.throw(_("اختر المورد"))
	company, store = api._company(), store_for(api._company())
	transaction_date = str(original.transaction_date) if original else nowdate()
	day = max(str(schedule_date or transaction_date), transaction_date)
	rows, _packs = _material_rows(lines, store)
	for r in rows:
		r["schedule_date"] = day
	po = frappe.get_doc({"doctype": "Purchase Order", "supplier": supplier, "company": company, "transaction_date": transaction_date, "amended_from": original.name if original else None,
		"schedule_date": day, "set_warehouse": store, "items": rows})
	_check_receipt(po)
	po.insert(ignore_permissions=bool(approved_request))
	po.submit()
	if approved_request:
		po.add_comment("Comment", _("أُنشئ من طلب الشراء الداخلي {0}").format(approved_request))
	return po.name


def purchase_bill(supplier, lines, bill_no=None, posting_date=None, paid=None, mode=None, due_date=None, tva_rate=0, purchase_order=None, expenses=None, included=0):
	return _purchase_bill(supplier, lines, bill_no, posting_date, paid, mode, due_date, tva_rate, purchase_order, expenses, included)


def _purchase_bill(supplier, lines, bill_no=None, posting_date=None, paid=None, mode=None, due_date=None, tva_rate=0, purchase_order=None, expenses=None, included=0, *, original=None):
	"""One supplier invoice with several materials, each in its roll / ream / unit; «دفعت الآن» pays it in full,
	in part or not at all (the rest stays owed to the supplier)."""
	_need("Purchase Invoice")
	if paid in (None, ""):
		frappe.throw(_("أدخل المبلغ المدفوع أو اختر الشراء الآجل"))
	pay = api._amount(paid)
	if pay < 0:
		frappe.throw(_("المبلغ المدفوع لا يكون سالبًا"))
	if pay > 0:
		api._require_payment_mode(mode)
	if not supplier or not frappe.db.exists("Supplier", {"name": supplier, "disabled": 0}):
		frappe.throw(_("اختر المورد"))
	lines = frappe.parse_json(lines)
	if not isinstance(lines, list) or not lines:
		frappe.throw(_("أضف مادة واحدة على الأقل"))
	for index, line in enumerate(lines, 1):
		item = line.get("item_code") if isinstance(line, dict) else None
		if not item or not frappe.db.exists("Item", {"name": item, "is_stock_item": 1, "disabled": 0}):
			frappe.throw(_("اختر مادة مفعّلة للبند {0}").format(index))
		if api._amount(line.get("qty"), optional=True) <= 0:
			frappe.throw(_("أدخل كمية أكبر من صفر للبند {0}").format(index))
		if api._amount(line.get("rate"), optional=True) <= 0:
			frappe.throw(_("أدخل سعر وحدة أكبر من صفر للبند {0}").format(index))
	company, store = api._company(), store_for(api._company())
	rows, packs = _material_rows(lines, store)
	if purchase_order:  # receiving a purchase order: each line points to its order line, so the order knows what arrived
		po = frappe.get_doc("Purchase Order", purchase_order, for_update=True)
		po.check_permission("read")
		if po.docstatus != 1 or po.supplier != supplier or po.company != company:
			frappe.throw(_("أمر الشراء غير صالح"))
		if posting_date and str(posting_date) < str(po.transaction_date):  # received the day it was ordered at the earliest
			posting_date = str(po.transaction_date)
		mine = {r.name: r for r in po.items}
		for row, l in zip(rows, lines):
			r = mine.get(l.get("po_detail"))
			if r and r.item_code == row["item_code"]:
				row.update({"purchase_order": po.name, "po_detail": r.name, "project": r.project})
	# Serialize numbered receipts for this supplier, including concurrent retries.
	if (bill_no or "").strip():
		frappe.db.get_value("Supplier", supplier, "name", for_update=True)
		existing = frappe.db.get_value("Purchase Invoice", {
			"company": company, "supplier": supplier, "bill_no": bill_no.strip(),
			"posting_date": posting_date or nowdate(), "docstatus": 1,
		}, "name", for_update=True)
		if existing and (not original or existing != original.name):
			frappe.throw(_("هذه الفاتورة مسجلة لهذا المورد في نفس التاريخ. راجع الفاتورة قبل إعادة الشراء."))
	inv_data = {"doctype": "Purchase Invoice", "disable_rounded_total": 1, "supplier": supplier, "company": company,
		"posting_date": posting_date or nowdate(), "set_posting_time": 1 if posting_date else 0,
		"due_date": due_date or None, "update_stock": 1, "set_warehouse": store, "bill_no": (bill_no or "").strip() or None, "items": rows}
	if original:
		inv_data.update({"amended_from": original.name, "posting_time": original.posting_time, "set_posting_time": 1})
	inv = frappe.get_doc(inv_data)
	rate = flt(tva_rate)
	if rate < 0 or rate > 100:
		frappe.throw(_("نسبة TVA غير صحيحة"))
	if rate > 0:
		# the tax is recoverable: it goes to its own account (G50), never into the material's stock cost
		acc = deductible_tva_account(company)
		if not acc:
			frappe.throw(_("لا يوجد حساب «TVA قابلة للاسترجاع» (44566) في دليل الحسابات"))
		inv.append("taxes", {"category": "Total", "add_deduct_tax": "Add", "charge_type": "On Net Total", "account_head": acc,
			"rate": rate, "description": f"TVA {rate:g}%", "cost_center": frappe.db.get_value("Company", company, "cost_center")})
	from atelier import purchase_charges
	charge = purchase_charges.prepare(inv, lines, expenses, cint(included))
	_check_receipt(inv)
	inv.insert()
	if pay > flt(inv.grand_total) + 0.005:
		frappe.throw(_("المبلغ المدفوع أكبر من قيمة الفاتورة"))
	inv.submit()
	if charge:
		account, fee, expected = charge
		if any(abs(flt(row.item_tax_amount)-part)>0.005 for row,part in zip(inv.items,expected)):
			frappe.throw(_("لم تُوزع المصاريف بالكامل"))
		if fee > 0:
			api.record_expense(account, fee, mode, purchase_charges.CASH+inv.name, posting_date=inv.posting_date)
	for code, n in packs:
		_bump_closed(code, n)
	payment = None
	if pay > 0.005:
		from atelier.simple import pay_supplier

		payment = pay_supplier(inv.name, mode, min(pay, flt(inv.grand_total)))
	return {"invoice": inv.name, "total": flt(inv.grand_total), "paid": min(pay, flt(inv.grand_total)), "owed": round(max(0, flt(inv.grand_total) - pay), 2), "payment": payment}


def _cycle_allowances():
	"""Extra area or sheets per recorded unit, weighted by usage, excluding incomplete counts."""
	if not _cycles_ok():
		return {}
	rows = frappe.db.sql("""select item, count(*) as cycles, sum(gap) / sum(recorded) as extra
		from `tabMaterial Cycle` where coverage>=70 and recorded>0 and gap>=0
		and abs(size-recorded-gap)<0.001 group by item having count(*)>=3""", as_dict=True)
	return {r.item: {"cycles": cint(r.cycles), "percent": round(100 * flt(r.extra), 6)} for r in rows}


def _selling_price(cost, margin, qty=1):
	if not cost or not 0 <= margin < 100:
		return None
	from atelier.pricing_math import unit_price
	return float(unit_price(cost, margin, qty))


def _offset_key(company, press_id):
	import hashlib

	return "atelier_offset:" + hashlib.sha256(json.dumps([company, press_id]).encode()).hexdigest()[:32]


def offset_profile(company, press_id):
	"""One make-ready per internal offset line. The price of a plate is live, never posted by pricing."""
	from atelier.stock_cost import sale_rates

	profile = json.loads(frappe.db.get_default(_offset_key(company, press_id)) or "null")
	if not profile:
		return None
	code = profile["item"]
	if code:
		rate = flt(sale_rates(company, [code]).get(code))
		if frappe.db.get_value("Item", code, "disabled") != 0 or _cfg_family(code) != "count":
			rate = 0
		profile["rate"] = rate if rate > 0 else None
	profile["total"] = flt(profile["base"] + profile["plates"] * profile["rate"], 2) if profile["rate"] is not None else None
	return profile


@frappe.whitelist(methods=["POST"])
def save_offset_profile(press_id, data):
	from atelier import montage, simple, studio_production

	if simple.app_role() != "manager":
		frappe.throw(_("التسعير للمدير فقط."), frappe.PermissionError)
	api._require("GL Entry")
	api._require("Bin")
	company = api._company()
	if not any(p["id"] == press_id and p["kind"] == "offset" and not p.get("archived") for p in studio_production.presses(company)):
		frappe.throw(_("اختر ماكينة أوفست متاحة."))
	spec = frappe.parse_json(data)
	if not isinstance(spec, dict):
		frappe.throw(_("راجع إعدادات الأوفست."))
	count = montage._number(spec.get("plates"), "عدد الألواح", 0, 100, integer=True)
	item = (spec.get("item") or "") if count else ""
	if item and (not isinstance(item, str) or _cfg_family(item) != "count" or frappe.db.get_value("Item", item, "disabled") != 0):
		frappe.throw(_("اختر صنف ألواح بالوحدة."))
	profile = {"base": montage._number(spec.get("base"), "التجهيز", 0, 1e9), "plates": count, "item": item,
		"rate": montage._number(spec.get("rate"), "سعر اللوح", 0, 1e9) if count and not item else 0}
	frappe.db.set_default(_offset_key(company, press_id), json.dumps(profile))
	return offset_profile(company, press_id)


@frappe.whitelist()
def sheet_prices(data):
	"""One-sided estimates only. No inventory movement or price-list write."""
	from atelier import calculator, montage, simple, studio_production

	if simple.app_role() != "manager":
		frappe.throw(_("التسعير للمدير فقط."), frappe.PermissionError)
	api._require("Bin")
	api._require("GL Entry")
	spec = frappe.parse_json(data)
	if not isinstance(spec, dict):
		frappe.throw(_("راجع مقاسات الطباعة."))
	company = api._company()
	press = next((p for p in studio_production.presses(company) if p["id"] == spec.get("press_id")
		and p["kind"] in ("digital", "offset") and not p.get("archived")), None)
	if not press:
		frappe.throw(_("اختر ماكينة رقمية أو أوفست متاحة."))
	form = montage._options({**spec, "item_code": "stock"})
	setup = 0
	pince = 0
	if press["kind"] == "offset":
		pince = montage._number(spec.get("pince_mm", 12), "مسكة الورق", 0, 1000)
		profile = offset_profile(company, press["id"]) or {}
		setup = profile.get("total") if spec.get("setup") in (None, "") else montage._number(spec["setup"], "تجهيز الأوفست", 0, 1e9)
	comparison = studio_production.recommend_studio_media(None, press["id"], form["width_mm"], form["height_mm"],
		form["qty"], form["side_mm"], form["lead_mm"], form["trail_mm"], form["gap_mm"], pince, form["rotation"])
	history = _cycle_allowances()
	model = ink.rates(company).get(press["id"]) or {}
	ink_rate = None if model.get("pending") else model.get("rate")
	overhead, target = calculator.overhead(), target_margin()
	valuation = {b.item_code: flt(b.valuation_rate) for b in frappe.get_all("Bin",
		filters={"warehouse": store_for(company)}, fields=["item_code", "valuation_rate"])}
	rows = []
	for entry in comparison["choices"] + comparison["short"]:
		code, sheets = entry["code"], entry["need"]
		h = history.get(code)
		stock = entry["cost"]
		source = "purchase"
		if not stock or stock <= 0:
			stock = sheets * valuation[code] if valuation.get(code, 0) > 0 else None
			source = "valuation"
		# Repeated identical impressions also print excess copies on the last sheet.
		impressions = min(form["qty"], entry["per_sheet"]) * entry["good"]
		area = impressions * form["width_mm"] * form["height_mm"] / 1e6
		ink_cost = round(area * ink_rate, 2) if ink_rate else None
		loss = round(stock * h["percent"] / 100, 2) if stock and h else 0
		missing = [label for label, value in ((_('سعر الورق'), stock), (_('الحبر'), ink_cost),
			(_('التشغيل'), overhead), (_('تجهيز الأوفست'), setup)) if value is None]
		total = None
		if not missing:
			direct = flt(stock + loss + ink_cost + setup, 2)
			total = flt(direct + flt(direct * overhead / 100, 2), 2)
		unit = _selling_price(total, target, form["qty"])
		rows.append({**entry, "stock": stock, "source": source, "history": h, "loss": loss,
			"impressions": impressions, "ink": ink_cost, "missing": missing, "total": total, "unit": unit,
			"sale": round(unit * form["qty"], 2) if unit is not None else None})
	rows.sort(key=lambda r: (bool(r["short"]), r["total"] is None, r["total"] or 0, r["waste"], r["code"]))
	return {"rows": rows, "target": target, "overhead": overhead, "setup": setup, "cycles": model.get("cycles", 0)}


def _sale_rows(item, rate, info, overhead, history):
	"""What one unit of a material costs and sells for: alone, and for a roll also printed."""
	from atelier.pricing_math import amount

	cfg = material_cfg(item.atelier_packs)
	roll = item.atelier_family == "roll" and item.uom in ("م²", "m²")
	rows = []
	for printing in ((False, True) if roll else (False,)):
		h = history.get(item.item_code) if printing else None
		waste = h["percent"] if h else max(0, cfg["waste"]) if printing else 0
		stock = amount(rate) * (1 + amount(waste) / 100) if flt(rate) > 0 else None
		ink_rate = info["ink_per_m2"] if printing else 0
		missing = []
		if stock is None:
			missing.append(_("ثمن الشراء"))
		if printing and not ink_rate:
			missing.append(_("تكلفة الحبر"))
		if overhead is None:
			missing.append(_("نسبة التشغيل"))
		cost = None if missing else (stock + amount(ink_rate)) * (1 + amount(overhead) / 100)
		rows.append({"printing": printing, "grade": cfg["print_grade"] if printing else "", "waste": waste, "history": h,
			"stock": float(stock) if stock is not None else None, "ink": ink_rate, "missing": missing,
			"cost": float(cost) if cost is not None else None, "suggested": _selling_price(cost, info["target"])})
	return rows


def _ink_estimate():
	from atelier.pricing_followup import _priced_inks, roll_rates

	known = roll_rates()
	inks = _priced_inks(known["materials"])
	return sum(inks) / len(inks) / 1000 * flt(known["rates"].get("14", 6.6)) if len(inks) >= 4 else 0


def stock_sales(codes, rates):
	"""{material: rows of _sale_rows} for the stock page, whatever is left of it."""
	from atelier import calculator

	info, history, overhead = pricing_info(), _cycle_allowances(), calculator.overhead()
	if not info["ink_per_m2"]:  # not measured on the machine yet: the estimate the order window prices a roll with
		info = {**info, "ink_per_m2": _ink_estimate()}
	return {i.item_code: _sale_rows(i, rates.get(i.item_code), info, overhead, history) for i in frappe.get_all("Item",
		filters={"name": ["in", list(codes) or [""]]}, fields=["name as item_code", "stock_uom as uom", "atelier_family", "atelier_packs"])}


@frappe.whitelist(methods=["POST"])
def save_buy_price(item_code, rate):
	"""What a material was bought for when no invoice and no count says it. Only the selling proposals read it: the books are
	left as they are, and the first recorded purchase takes its place."""
	from atelier.simple import _manager_only
	from atelier.stock_cost import purchases

	_manager_only()
	_need("Item")
	_material(item_code)
	rate = api._amount(rate)
	if not 0 < rate <= 1e9:
		frappe.throw(_("اكتب الثمن"))
	if purchases(api._company(), [item_code]):
		frappe.throw(_("لهذه المادة شراء مسجّل. صحّح ثمنه من حركة الشراء."))
	frappe.db.set_value("Item", item_code, "last_purchase_rate", flt(rate, 9))
	return True


def _stock_prices(info):
	"""Read-only unit benchmarks. Actual orders use the approved layout instead."""
	from atelier import calculator, simple, studio_production
	from atelier.stock_cost import sale_rates

	if simple.app_role() != "manager" or not api._can("Bin") or not api._can("GL Entry"):
		return None
	overhead = calculator.overhead()
	history = _cycle_allowances()
	items = frappe.db.sql("""select i.item_code, i.item_name, i.stock_uom as uom, i.atelier_family,
			i.atelier_packs, b.actual_qty, b.reserved_qty
		from `tabItem` i join `tabBin` b on b.item_code=i.name
		where b.warehouse=%s and i.disabled=0 and i.is_stock_item=1 and b.actual_qty>0
		order by i.item_name, i.item_code""", store_for(api._company()), as_dict=True)
	rates, rows = sale_rates(api._company(), [i.item_code for i in items]), []
	for item in items:
		available = flt(item.actual_qty) - max(0, flt(item.reserved_qty))
		if available > 0:
			rows += [{"item_code": item.item_code, "item_name": item.item_name, "uom": item.uom, "family": item.atelier_family,
				"available": available, **r} for r in _sale_rows(item, rates.get(item.item_code), info, overhead, history)]
	return {"overhead": overhead, "rows": rows, "presses": [{**p, "profile": offset_profile(api._company(), p["id"])} if p["kind"] == "offset" else p for p in studio_production.presses(api._company())
		if p["kind"] in ("digital", "offset") and not p.get("archived")]}


@frappe.whitelist()
def services_overview():
	return _services_overview(include_stock=True)


def _services_overview(*, include_stock):
	"""Each sales service: prices, cost per unit from its recipe (real unit cost when known), minimum price, and its sales."""
	from frappe.utils import add_months, get_first_day, nowdate

	from atelier.api import PRICE_LISTS, _with_prices

	api._require("GL Entry")
	info = pricing_info()
	target = info["target"]
	items = frappe.get_list("Item", filters={"disabled": 0, "is_sales_item": 1, "name": ["!=", "SRV-GENERAL"]},
		fields=["item_code", "item_name", "stock_uom", "atelier_category", "is_stock_item", "atelier_recipe"], order_by="item_name asc", limit=1000)
	_with_prices(items)
	if frappe.db.has_column("Item", "atelier_name_fr"):
		fr = dict(frappe.db.sql("select name, atelier_name_fr from `tabItem` where ifnull(atelier_name_fr, '') != ''"))
		for i in items:
			i["name_fr"] = fr.get(i.item_code) or ""
	from atelier.stock_cost import sale_rates

	company = api._company()
	raw = frappe.get_all("Item", filters={"is_stock_item": 1}, fields=["name", "item_name", "stock_uom"])
	rates = sale_rates(company, [r.name for r in raw])
	mats = {r.name: {"name": r.item_name, "uom": r.stock_uom, "buy": rates.get(r.name, 0),
		"real": info["real"].get(r.name)} for r in raw}
	since3 = add_months(nowdate(), -3)
	since6 = get_first_day(add_months(nowdate(), -5))
	sales = {}
	for code, n, qty, amount in frappe.db.sql("""select soi.item_code, count(distinct so.name), sum(soi.qty), sum(soi.net_amount)
		from `tabSales Order Item` soi join `tabSales Order` so on so.name=soi.parent
		where so.company=%s and so.docstatus=1 and so.transaction_date>=%s group by soi.item_code""", (company, since3)):
		sales[code] = {"orders": cint(n), "qty": flt(qty), "amount": flt(amount), "avg": flt(amount) / flt(qty) if flt(qty) else 0}
	months = {}
	for code, ym, amount in frappe.db.sql("""select soi.item_code, date_format(so.transaction_date, '%%Y-%%m'), sum(soi.net_amount)
		from `tabSales Order Item` soi join `tabSales Order` so on so.name=soi.parent
		where so.company=%s and so.docstatus=1 and so.transaction_date>=%s group by soi.item_code, 2""", (company, since6)):
		months.setdefault(code, {})[ym] = flt(amount)
	top = {}
	for code, cust, n in frappe.db.sql("""select soi.item_code, so.customer_name, count(distinct so.name) c
		from `tabSales Order Item` soi join `tabSales Order` so on so.name=soi.parent
		where so.company=%s and so.docstatus=1 and so.transaction_date>=%s group by soi.item_code, so.customer_name order by c desc""", (company, since6)):
		top.setdefault(code, {"customer": cust, "orders": cint(n)})
	keys = [str(add_months(since6, k))[:7] for k in range(6)]
	from atelier.simple import units

	area = {u["name"] for u in units() if u.get("calc") == "area"}
	out = []
	for i in items:
		try:
			recipe = json.loads(i.pop("atelier_recipe") or "[]")
		except ValueError:
			recipe = []
		parts, cost = [], None
		if recipe:
			cost = 0
			for r in recipe:
				m = mats.get(r.get("item_code"))
				if not m:
					continue
				unit = m["real"] or m["buy"]
				line = flt(r.get("qty")) * unit
				cost += line
				parts.append({"label": m["name"], "qty": flt(r.get("qty")), "uom": m["uom"], "unit": unit, "real": bool(m["real"]), "amount": line})
			if i.stock_uom in area and info["ink_per_m2"]:
				parts.append({"label": _("حبر (تقدير)"), "qty": 1, "uom": i.stock_uom, "unit": info["ink_per_m2"], "real": False, "amount": info["ink_per_m2"], "estimate": True})
				cost += info["ink_per_m2"]
		out.append({**i, "cost": cost, "parts": parts,
			"min_price": _selling_price(cost, target),
			"sales": sales.get(i.item_code), "months": [months.get(i.item_code, {}).get(k, 0) for k in keys], "top": top.get(i.item_code)})
	return {"stock_prices": _stock_prices(info) if include_stock else None, "items": out, "target": target, "months": keys, "can_edit": api._can("Item Price", "write"), "lists": {k: api._price_list(k) for k in PRICE_LISTS}}


def _manager_month(company):
	"""Month-to-date posted amounts. Stock attribution is a separate analysis, not extra GL costs."""
	from frappe.utils import get_first_day
	from atelier.studio_production import presses

	end = nowdate()
	start = get_first_day(end)
	accounts = frappe.db.sql("""select a.root_type, a.name, sum(g.debit-g.credit) as amount
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.posting_date between %s and %s
		and g.voucher_type!='Period Closing Voucher' and a.root_type in ('Income','Expense')
		group by a.root_type,a.name order by amount desc""", (company, start, end), as_dict=True)
	income = -sum(flt(r.amount) for r in accounts if r.root_type == "Income")
	expenses = [r for r in accounts if r.root_type == "Expense"]
	cost = sum(flt(r.amount) for r in expenses)
	projects = frappe.db.sql("""select g.project as name,
		sum(if(a.root_type='Income',g.credit-g.debit,0)) as income,
		sum(if(a.root_type='Expense',g.debit-g.credit,0)) as expense,
		sum(g.credit-g.debit) as net
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.posting_date between %s and %s
		and g.project!='' and g.voucher_type!='Period Closing Voucher' and a.root_type in ('Income','Expense')
		group by g.project order by net""", (company, start, end), as_dict=True)
	machines = frappe.db.sql("""select coalesce(nullif(e.atelier_ink_press,''),'') as press,
		sum(-l.stock_value_difference) as cost,
		sum(if(e.atelier_printer_test=1,-l.stock_value_difference,0)) as tests,
		sum(if(e.atelier_issue_reason in ('cleaning','damage'),-l.stock_value_difference,0)) as loss,
		sum(if(e.atelier_issue_reason='ink',-l.stock_value_difference,0)) as bottles
		from `tabStock Ledger Entry` l join `tabStock Entry` e on e.name=l.voucher_no
		where l.company=%s and l.posting_date between %s and %s and l.is_cancelled=0 and l.actual_qty<0
		and l.voucher_type='Stock Entry' and e.docstatus=1 and e.stock_entry_type='Material Issue'
		group by coalesce(nullif(e.atelier_ink_press,''),'') order by cost desc""", (company, start, end), as_dict=True)
	names = {p["id"]: p["name"] for p in presses(company)}
	for row in machines:
		row.name = names.get(row.press, row.press or _("غير منسوب لماكينة"))
	return {"start": start, "end": end, "income": flt(income, 2), "cost": flt(cost, 2),
		"net": flt(income-cost, 2), "expenses": expenses, "machines": machines, "projects": projects}


@frappe.whitelist()
def workshop_health():
	"""Current exceptions only. The nightly bookkeeping audit runs separately."""
	from atelier import simple, studio_production

	if simple.app_role() != "manager":
		frappe.throw(_("المراجعة للمدير فقط."), frappe.PermissionError)
	for dt in ("GL Entry", "Bin", "Sales Invoice", "Sales Order"):
		api._require(dt)
	company = api._company()
	store = store_for(company)
	invoices = frappe.db.sql("""select si.name, si.customer_name, si.outstanding_amount, si.currency, si.due_date
		from `tabSales Invoice` si where si.company=%s and si.docstatus=1 and si.is_return=0
		and si.outstanding_amount>0.005 and exists (
			select 1 from `tabSales Invoice Item` line join `tabSales Order` so on so.name=line.sales_order
			where line.parent=si.name and so.docstatus=1 and so.per_delivered>=100)
		order by si.due_date,si.name""", company, as_dict=True)
	pending = frappe.db.sql("""select so.name, so.atelier_subject as title, so.customer_name
		from `tabSales Order` so where so.company=%s and so.docstatus=1 and so.status!='Closed'
		and coalesce(so.atelier_materials_done,0)=0 and coalesce(so.atelier_materials_resolution,'')=''
		and coalesce(so.atelier_expected_stock,'')!='' order by so.creation""", company, as_dict=True)
	rolls, unvalued = [], []
	for item in frappe.db.sql("""select i.name, i.item_name, i.atelier_family, i.atelier_packs, b.actual_qty, b.valuation_rate
		from `tabItem` i join `tabBin` b on b.item_code=i.name where b.warehouse=%s
		and i.disabled=0 and i.is_stock_item=1 order by i.item_name""", store, as_dict=True):
		if item.actual_qty > 0 and flt(item.valuation_rate) <= 0:
			unvalued.append(item.item_name)
		if item.atelier_family == "roll":
			cfg = material_cfg(item.atelier_packs)
			if (item.actual_qty or cfg["closed"]) and open_roll_length(cfg, item.actual_qty) is None:
				rolls.append(item.item_name)
	models = ink.rates(company)
	presses = [p["name"] for p in studio_production.presses(company) if not p.get("archived")
		and (not models.get(p["id"], {}).get("rate") or models[p["id"]].get("pending"))]
	under = []
	services = _services_overview(include_stock=False)["items"]
	for item in services:
		for key, label in (("price_company", _("مناولة")), ("price_individual", _("زبون نهائي"))):
			if item["cost"] and item.get(key) is not None and flt(item[key]) < item["cost"]:
				under.append({"name": item["item_name"], "tier": label, "price": item[key], "cost": item["cost"]})
	return {"month": _manager_month(company), "invoices": invoices, "pending": pending, "rolls": rolls, "unvalued": unvalued, "presses": presses,
		"under": under, "checked": len(services), "books": frappe.parse_json(frappe.db.get_default("atelier_books_check") or "{}")}
