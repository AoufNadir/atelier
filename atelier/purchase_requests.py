"""Internal stock requests that can become ERPNext Purchase Orders after review."""

from hashlib import sha256
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, nowdate

from atelier import api, materials, simple

DOCTYPE = "Atelier Purchase Request"
REVIEW_ROLE = "Atelier Purchase Reviewer"


def staff():
	return bool(frappe.session.user != "Guest" and frappe.db.exists("User", {
		"name": frappe.session.user, "enabled": 1, "user_type": "System User",
	}))


def _company():
	if not staff():
		frappe.throw(_("طلبات الشراء مخصّصة لحسابات الفريق."), frappe.PermissionError)
	company = api._company()
	if not company:
		frappe.throw(_("اختر الشركة أولًا."))
	return company


def can_review(user=None):
	user = user or frappe.session.user
	return user != "Guest" and (simple.app_role(user) == "manager" or REVIEW_ROLE in frappe.get_roles(user))


def _require_review():
	company = _company()
	if not can_review():
		frappe.throw(_("هذه العملية للمدير أو مسؤول المشتريات."), frappe.PermissionError)
	return company


def _units(item):
	units = {item.stock_uom: 1}
	pack = materials.material_cfg(item.atelier_packs)
	if pack["pack"] and pack["pack"] != item.stock_uom and pack["pack_qty"] > 0:
		factor = frappe.db.get_value("UOM Conversion Detail", {"parent": item.name, "uom": pack["pack"]}, "conversion_factor")
		units[pack["pack"]] = flt(factor) or pack["pack_qty"]
	return units


def _material_filters():
	return {"is_stock_item": 1, "disabled": 0, "is_purchase_item": 1}


@frappe.whitelist()
def purchase_request_form():
	_company()
	items = frappe.get_all("Item", filters=_material_filters(), fields=["name", "item_name", "stock_uom", "atelier_packs"],
		order_by="item_name asc, name asc")
	return [{"name": item.name, "label": item.item_name, "cfg": materials.material_badge(item.atelier_packs), "stock_uom": item.stock_uom, "units": list(_units(item))} for item in items]


@frappe.whitelist()
def purchase_request_suppliers():
	_require_review()
	return frappe.get_all("Supplier", filters={"disabled": 0}, fields=["name", "supplier_name"], order_by="supplier_name asc")


@frappe.whitelist()
def purchase_requests(view="mine", start=0):
	company = _company() if view == "mine" else _require_review()
	filters = {"company": company}
	if view == "mine":
		filters["requested_by"] = frappe.session.user
	elif view == "review":
		filters["status"] = ["in", ["Pending", "Needs Details"]]
	elif view == "history":
		filters["status"] = ["in", ["Rejected", "Ordered"]]
	else:
		frappe.throw(_("اختر قائمة طلبات صالحة."))
	rows = frappe.get_all(DOCTYPE, filters=filters, fields=[
		"name", "requested_by", "item", "qty", "uom", "conversion_factor", "needed_by", "reason",
		"status", "review_note", "purchase_order", "creation",
	], order_by="creation desc, name desc", start=max(0, cint(start)), page_length=31)
	store = materials.store_for(company) if view != "mine" else None
	for row in rows[:30]:
		row.item_name = frappe.db.get_value("Item", row.item, "item_name") or row.item
		row.requester = frappe.utils.get_fullname(row.requested_by)
		if store:
			row.available = flt(materials._on_hand(row.item, store) / (flt(row.conversion_factor) or 1), 3)
		if row.purchase_order:
			row.order_cancelled = frappe.db.get_value("Purchase Order", row.purchase_order, "docstatus") == 2
		del row["conversion_factor"]
	return {"rows": rows[:30], "more": len(rows) > 30}


@frappe.whitelist(methods=["POST"])
def submit_purchase_request(item, qty, uom, request_id, needed_by=None, reason=None):
	company = _company()
	user = frappe.session.user
	try:
		request_id = UUID(request_id).hex
	except (ValueError, TypeError, AttributeError):
		frappe.throw(_("أعد فتح نموذج طلب الشراء."))
	name = sha256(f"{company}\n{user}\n{request_id}".encode()).hexdigest()[:32]
	frappe.db.get_value("User", user, "name", for_update=True)
	if frappe.db.get_value(DOCTYPE, name, "name", for_update=True):
		return name
	material = frappe.db.get_value("Item", {"name": item, **_material_filters()},
		["name", "stock_uom", "atelier_packs"], as_dict=True)
	factor = _units(material).get(uom) if material else None
	if not factor:
		frappe.throw(_("اختر مادة ووحدة شراء صالحتين."))
	qty = flt(api._amount(qty), 3)
	if qty <= 0 or (frappe.db.get_value("UOM", uom, "must_be_whole_number") and qty % 1):
		frappe.throw(_("أدخل كمية صالحة لهذه الوحدة."))
	if needed_by and getdate(needed_by) < getdate(nowdate()):
		frappe.throw(_("اختر تاريخًا من اليوم فما بعد."))
	doc = frappe.get_doc({"doctype": DOCTYPE, "company": company, "requested_by": user, "item": item,
		"qty": qty, "uom": uom, "conversion_factor": factor, "needed_by": needed_by or None,
		"reason": (reason or "").strip()[:500]})
	doc.insert(ignore_permissions=True, set_name=name)
	return doc.name


def _locked_request(name, company):
	doc = frappe.get_doc(DOCTYPE, name, for_update=True)
	if doc.company != company:
		frappe.throw(_("الطلب غير متاح لحسابك."), frappe.PermissionError)
	return doc


@frappe.whitelist(methods=["POST"])
def review_purchase_request(name, action, note=None, supplier=None, rate=None):
	company = _require_review()
	doc = _locked_request(name, company)
	if action == "order" and doc.status == "Ordered":
		return {"purchase_order": doc.purchase_order}
	if doc.status != "Pending":
		frappe.throw(_("تغيّرت حالة الطلب. حدّث القائمة قبل المتابعة."))
	if action == "order":
		if not supplier or not frappe.db.exists("Supplier", {"name": supplier, "disabled": 0}):
			frappe.throw(_("اختر موردًا مفعّلًا."))
		rate = api._amount(rate)
		if rate <= 0:
			frappe.throw(_("أدخل سعر الوحدة."))
		material = frappe.db.get_value("Item", {"name": doc.item, **_material_filters()},
			["name", "stock_uom", "atelier_packs"], as_dict=True)
		factor = _units(material).get(doc.uom) if material else None
		if not factor or flt(factor - doc.conversion_factor, 6):
			frappe.throw(_("تغيّرت المادة أو وحدة الشراء. راجع الطلب قبل إنشاء الأمر."))
		doc.purchase_order = materials._create_material_po(supplier, [
			{"item_code": doc.item, "qty": doc.qty, "rate": rate, "uom": doc.uom},
		], doc.needed_by, approved_request=doc.name)
		doc.status = "Ordered"
		doc.review_note = ""
	elif action in ("clarify", "reject"):
		doc.review_note = (note or "").strip()[:500]
		if not doc.review_note:
			frappe.throw(_("اكتب ملاحظة المراجعة."))
		doc.status = "Needs Details" if action == "clarify" else "Rejected"
	else:
		frappe.throw(_("اختر إجراء مراجعة صالحًا."))
	doc.reviewed_by = frappe.session.user
	doc.save(ignore_permissions=True)
	return {"purchase_order": doc.purchase_order}


@frappe.whitelist(methods=["POST"])
def clarify_purchase_request(name, response):
	doc = _locked_request(name, _company())
	if doc.requested_by != frappe.session.user:
		frappe.throw(_("الطلب غير متاح لحسابك."), frappe.PermissionError)
	if doc.status != "Needs Details":
		frappe.throw(_("الطلب لا ينتظر توضيحًا."))
	response = (response or "").strip()
	if not response:
		frappe.throw(_("اكتب التوضيح قبل الإرسال."))
	doc.reason = ((doc.reason or "") + "\n" + response[:500]).strip()[-2000:]
	doc.status = "Pending"
	doc.save(ignore_permissions=True)
