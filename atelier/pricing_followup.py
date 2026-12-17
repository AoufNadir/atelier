"""Manager-only snapshots and measured roll usage. No ledger or price writes."""
import hashlib
import json

import frappe
from frappe.utils import now_datetime



def _key(kind, name):
	return "pricing-" + kind + hashlib.sha256(name.encode()).hexdigest()[:24]


def _profile(rows):
	return {quality: round(sum(r["ml"] for r in group)/sum(r["area"] for r in group), 4)
		for quality in ("10","14","20")
		if len(group := [r for r in rows if r["quality"] == quality][:10]) >= 3}


@frappe.whitelist(methods=["POST"])
def ink_profile(quality=None, area=None, ml=None, ref=None, remove=None):
	from atelier.api import _company
	from atelier.simple import _cost_manager
	from atelier.calculator import _locked_calcs, _archive_rows, _store_archive
	_cost_manager()
	key = _key("ink", _company())
	write = quality is not None or remove
	rows = _locked_calcs(key) if write else _archive_rows(key)
	if remove:
		rows = [r for r in rows if r["id"] != remove]
	elif quality is not None:
		ref = str(ref or "").strip()
		try:
			area, ml = float(area or 0), float(ml or 0)
		except (TypeError, ValueError):
			frappe.throw("أدخل المساحة والحبر بالأرقام")
		if not 0 < area <= 10000 or not 0 < ml <= 100000 or not .1 <= ml/area <= 100 or str(quality) not in ("10","14","20"):
			frappe.throw("راجع المساحة والكمية بالملليلتر")
		if not 1 <= len(ref) <= 80 or any(r["ref"] == ref for r in rows):
			frappe.throw("أدخل مرجع طبعة غير مكرر")
		rows.insert(0, dict(id=frappe.generate_hash(length=12), quality=str(quality), area=area, ml=ml, ref=ref))
		rows = rows[:150]
	if write:
		_store_archive(key, rows)
	return dict(rows=rows, rates=_profile(rows))


@frappe.whitelist(methods=["POST"])
def cost_links(order, row=None, calc=None, revision=None, previous=None):
	from atelier.api import _company
	from atelier.simple import _cost_manager
	from atelier.calculator import _locked_calcs, _archive_rows, _store_archive
	_cost_manager()
	from atelier.calculator import get_calc, pricing_preview
	doc = frappe.get_doc("Sales Order", order)
	doc.check_permission("read")
	if doc.company != _company():
		raise frappe.PermissionError
	key = _key("links", order)
	records = _locked_calcs(key) if row else _archive_rows(key)
	links = {r["row"]:r for r in records}
	def unit(line):
		return line.get("atelier_unit") or {"Nos":"قطعة","Feuille":"ورقة"}.get(line.uom,line.uom)

	def signature(line):
		return [str(line.get(k) or "") for k in ("item_code","description","qty","uom","atelier_unit","atelier_width","atelier_height","atelier_material","atelier_montage")]
	def fingerprint(line):
		return hashlib.sha256(json.dumps(signature(line)).encode()).hexdigest()
	if row:
		doc.check_permission("write")
		line = next((l for l in doc.items if l.name == row), None)
		if not line or doc.docstatus == 2 or (links.get(row) or {}).get("stamp") != previous:
			frappe.throw("تغيّر الطلب أو الربط. أعد فتح الطلب")
		links.pop(row, None)
		if calc:
			saved = get_calc(calc)
			data = saved["data"]
			if str(saved["revision"]) != str(revision) or data.get("item_code") and line.item_code not in ("SRV-GENERAL",data["item_code"]):
				frappe.throw("راجع الخدمة وإصدار الحساب")
			result = pricing_preview(data)
			label = {"Nos":"قطعة","Feuille":"ورقة"}.get(result.get("uom"),result.get("uom"))
			if label != unit(line):
				frappe.throw("وحدة الحساب لا تطابق وحدة البيع لهذا البند")
			if not result.get("cost") or result["materialsOnly"] or abs(result["units"]-line.qty)>.00005:
				frappe.throw("طابق كمية البيع ووحدتها وأكمل التشغيل أولًا")
			links[row] = dict(row=row, title=saved["title"], revision=revision, cost=result["cost"],
				stamp=str(now_datetime()), signature=fingerprint(line), data=data)
		_store_archive(key,list(links.values()))
	return [dict(row=l.name, title=frappe.utils.strip_html(l.description or l.item_name)[:100], qty=l.qty, unit=unit(l),
		link=links.get(l.name), stale=l.name in links and links[l.name]["signature"] != fingerprint(l)) for l in doc.items]
