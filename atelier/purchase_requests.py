"""Internal stock requests that can become ERPNext Purchase Orders after review."""

from hashlib import sha256
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import add_days, cint, flt, getdate, nowdate

from atelier import api, materials, simple

DOCTYPE = "Atelier Purchase Request"
REVIEW_ROLE = "Atelier Purchase Reviewer"
OPEN = ("Pending", "Needs Details")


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


def _sees_stock():
	return can_review() or bool(frappe.has_permission("Bin", "read") and simple.app_role(frappe.session.user) != "designer")


def _open_requests(company):
	"""The oldest open request of each material, so nobody asks for it twice."""
	out = {}
	for row in frappe.get_all(DOCTYPE, filters={"company": company, "status": ["in", OPEN]},
		fields=["name", "item", "qty", "uom", "status", "requested_by"], order_by="creation asc"):
		out.setdefault(row.item, row)
	return out


def _request_note(row):
	if not row:
		return None
	mine = row.requested_by == frappe.session.user or can_review()
	return {"name": row.name if mine else None, "qty": row.qty, "uom": row.uom, "status": row.status}


@frappe.whitelist()
def purchase_request_form():
	company = _company()
	stock = _sees_stock()
	items = frappe.get_all("Item", filters=_material_filters(), fields=["name", "item_name", "stock_uom", "atelier_packs", "safety_stock"],
		order_by="item_name asc, name asc")
	bins = {b.item_code: b for b in frappe.get_all("Bin", filters={"warehouse": materials.store_for(company)},
		fields=["item_code", "actual_qty", "ordered_qty"])} if stock else {}
	limits = materials.doubtful_limits(company) if stock else {}
	asked = _open_requests(company)
	out = []
	for item in items:
		units = _units(item)
		row = {"name": item.name, "label": item.item_name, "cfg": materials.material_badge(item.atelier_packs), "stock_uom": item.stock_uom,
			"units": list(units), "factors": units, "request": _request_note(asked.get(item.name))}
		if stock:
			held = bins.get(item.name) or {}
			# what a purchase order is still bringing: the material is short, but nobody has to ask for it again
			row.update(have=flt(held.get("actual_qty")), coming=max(0, flt(held.get("ordered_qty"))), min=limits.get(item.name, flt(item.safety_stock)))
			row["low"] = row["min"] > 0 and row["have"] < row["min"]
		out.append(row)
	return out


@frappe.whitelist()
def purchase_request_suppliers():
	_require_review()
	return frappe.get_all("Supplier", filters={"disabled": 0}, fields=["name", "supplier_name"], order_by="supplier_name asc")


@frappe.whitelist()
def purchase_request_last(item):
	"""The last purchase of a material: its supplier and the price of one stock unit, before tax. For the reviewer only."""
	company = _require_review()
	rows = frappe.db.sql("""select pi.supplier, pi.supplier_name, pi.posting_date, pii.base_net_amount / pii.stock_qty rate, s.disabled
		from `tabPurchase Invoice Item` pii join `tabPurchase Invoice` pi on pi.name=pii.parent left join `tabSupplier` s on s.name=pi.supplier
		where pii.item_code=%s and pi.company=%s and pi.docstatus=1 and pi.is_return=0 and pii.stock_qty > 0 and pii.base_net_amount > 0
		order by pi.posting_date desc, pi.creation desc limit 1""", (item, company), as_dict=True)
	return rows[0] if rows else None


VIEWS = {"review": ("Pending", "Needs Details"), "history": ("Rejected", "Ordered"), "mine": (), "mine_open": ("Pending", "Needs Details"),
	"mine_done": ("Rejected", "Ordered")}
ONLY = {"pending": "r.status='Pending'", "ask": "r.status='Needs Details'",
	"soon": "r.status in ('Pending', 'Needs Details') and r.needed_by is not null and r.needed_by <= %(week)s"}


def _where(company, view, only=None, q=None):
	if view not in VIEWS or (only and only not in ONLY):
		frappe.throw(_("اختر قائمة طلبات صالحة."))
	parts, values = ["r.company=%(company)s"], {"company": company, "user": frappe.session.user, "week": add_days(nowdate(), 7)}
	if view.startswith("mine"):
		parts.append("r.requested_by=%(user)s")
	if VIEWS[view]:
		parts.append("r.status in %(statuses)s")
		values["statuses"] = VIEWS[view]
	if only:
		parts.append(ONLY[only])
	if (q or "").strip():
		values["q"] = "%" + q.strip()[:80].replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
		parts.append("(i.item_name like %(q)s or r.item like %(q)s or u.full_name like %(q)s or r.reason like %(q)s)")
	return " and ".join(parts), values


FROM = """from `tabAtelier Purchase Request` r left join `tabItem` i on i.name=r.item left join `tabUser` u on u.name=r.requested_by"""


def _rows(company, where, values, tail):
	rows = frappe.db.sql(f"""select r.name, r.requested_by, r.item, r.qty, r.uom, r.conversion_factor, r.needed_by, r.reason, r.status,
		r.review_note, r.purchase_order, r.creation, ifnull(i.item_name, r.item) item_name {FROM} where {where} {tail}""", values, as_dict=True)
	reviewer, stock = can_review(), _sees_stock()
	store = materials.store_for(company) if stock else None
	for row in rows:
		row.requester = frappe.utils.get_fullname(row.requested_by)
		row.mine = row.requested_by == frappe.session.user
		if stock:
			row.available = flt(materials._on_hand(row.item, store) / (flt(row.conversion_factor) or 1), 3)
		po = row.purchase_order and frappe.db.get_value("Purchase Order", row.purchase_order,
			["docstatus", "per_received", "supplier", "supplier_name", "grand_total"], as_dict=True)
		if po:
			row.order_cancelled = po.docstatus == 2
			row.received = flt(po.per_received)
			if reviewer:
				row.update(supplier=po.supplier, supplier_name=po.supplier_name, total=flt(po.grand_total))
		if not reviewer:
			del row["conversion_factor"]
	return rows


@frappe.whitelist()
def purchase_requests(view="mine", start=0, only=None, q=None):
	company = _company() if str(view).startswith("mine") else _require_review()
	where, values = _where(company, view, only, q)
	values["start"] = max(0, cint(start))
	# open ones first, the nearest date on top; then the closed ones, newest first
	rows = _rows(company, where, values, """order by r.status in ('Pending', 'Needs Details') desc,
		case when r.status in ('Pending', 'Needs Details') then ifnull(r.needed_by, '9999-12-31') end asc,
		r.creation desc, r.name desc limit 31 offset %(start)s""")
	return {"rows": rows[:30], "more": len(rows) > 30}


@frappe.whitelist()
def purchase_request(name):
	company = _company()
	rows = _rows(company, "r.company=%(company)s and r.name=%(name)s", {"company": company, "name": name}, "")
	if not rows or not (rows[0].mine or can_review()):
		frappe.throw(_("الطلب غير متاح لحسابك."), frappe.PermissionError)
	return rows[0]


@frappe.whitelist()
def purchase_request_counts():
	"""The figures of the page: every one counts exactly the list it opens."""
	company = _company()
	reviewer = can_review()

	def count(view, only=None):
		where, values = _where(company, view, only)
		return cint(frappe.db.sql(f"select count(*) {FROM} where {where}", values)[0][0])

	scope = "review" if reviewer else "mine_open"
	out = {"soon": count(scope, "soon"), "ask": count(scope, "ask"), "mine_open": count("mine_open"), "mine_done": count("mine_done")}
	if reviewer:
		out.update(pending=count("review", "pending"), review=count("review"), mine=count("mine"), history=count("history"))
	return out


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
