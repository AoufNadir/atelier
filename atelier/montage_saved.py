"""Saved montages: drafts kept while someone works, approvals with their versions, and the order or offer line that uses each.

An approved line of an order or an offer is the truth for that line, so a linked montage follows it: `sync` is called
after the document is saved. A montage nobody uses yet is edited and approved from the montage page."""

import hashlib
import json
import math

import frappe
from frappe import _
from frappe.utils import cint, flt, now_datetime

from atelier import montage, montage_files, studio

DOCTYPE, VERSION = "Atelier Montage", "Atelier Montage Version"
KEEP = 10  # approvals kept for each montage, the current one included
LIMIT = 8_000_000
KINDS = ("sheet", "roll", "book")
META = ["name", "company", "title", "status", "dirty", "revision", "version", "kind", "way", "press", "waste", "item", "from_line",
	"used_doctype", "used_name", "used_row", "used_idx", "digest", "owner", "modified", "approved_by", "approved_at", "printed_at"]


def ready():
	"""The tables exist only after the update has run on this site: an order is still saved before that."""
	return bool(frappe.db.table_exists(DOCTYPE) and frappe.db.table_exists(VERSION))


def _number(value, low=0.0, high=1e9):
	return round(min(high, max(low, value)), 4) if type(value) in (int, float) and math.isfinite(value) else 0


def _text(value, size=140):
	return " ".join(str(value or "").split())[:size]


# ---- the small picture and the figures of the list ----
def _look(width, height, pieces):
	"""Pieces in a few numbers: equal neighbours become one run [design, x, y, w, h, times, step across, step down]."""
	width, height = _number(width), _number(height)
	if not width or not height:
		return None
	shown = min(height, 2.4 * width)
	rows = []
	for p in pieces[:10000] if isinstance(pieces, list) else []:
		if not isinstance(p, list | tuple) or len(p) < 5:
			continue
		d, x, y, w, h = (round(_number(v), 1) for v in p[:5])
		if y < shown and w and h:
			rows.append((y, x, int(d) % 8, w, h))
	rows.sort()
	runs = []
	for y, x, d, w, h in rows:
		last = runs[-1] if runs else None
		if last and last[0] == d and last[2] == y and last[3] == w and last[4] == h:
			step = round(x - (last[1] + (last[5] - 1) * last[6]), 1)
			if last[5] == 1 or abs(step - last[6]) <= 0.15:
				last[6] = last[6] if last[5] > 1 else step
				last[5] += 1
				continue
		runs.append([d, x, y, w, h, 1, 0, 0])
	return {"w": width, "h": shown, "cut": int(shown < height), "p": runs[:400]}


def _book_look(width, height, w, h, bleed):
	across, along = 2 * w + 2 * bleed, h + 2 * bleed
	turned = across > width + 0.01 or along > height + 0.01
	if turned:
		x, y = (width - h) / 2, (height - 2 * w) / 2
		pages = [[0, x, y, h, w], [0, x, y + w, h, w]]
	else:
		x, y = (width - 2 * w) / 2, (height - h) / 2
		pages = [[0, x, y, w, h], [0, x + w, y, w, h]]
	return _look(width, height, pages)


def _draft_info(raw):
	"""What the page worked out for a draft. Shown in the list only: every approval is recomputed here."""
	raw = raw if isinstance(raw, dict) else {}
	kind = raw.get("kind") if raw.get("kind") in KINDS else "sheet"
	out = {"kind": kind, "error": _text(raw.get("error")), **{k: _text(raw.get(k)) for k in ("way", "press", "place", "item", "flip")},
		**{k: _number(raw.get(k)) for k in ("width", "height", "w", "h", "per", "use", "cov", "want", "got", "length", "area", "blocks", "pages", "blank", "designs", "forms")},
		"waste": _number(raw.get("waste"), 0, 100)}
	if not out["error"]:
		out["look"] = _book_look(out["width"], out["height"], out["w"], out["h"], _number(raw.get("bleed"))) if kind == "book" else _look(out["width"], out["height"], raw.get("pieces"))
	return out


def _plan_info(plan):
	"""The same figures from an approved plan."""
	raw, run = plan["input"], plan.get("execution") or {}
	width, height = flt(raw["sheet_width"]), flt(raw["sheet_height"])
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	kind = {"roll": "roll", "booklet": "book"}.get(plan["kind"], "sheet")
	two = (state.get("raqmi") or {}).get("faces") == 2
	flip = {"bascule": "bas", "double-pince": "dp", "recto-verso": "rv"}.get(state.get("method"), "rv" if two else "recto")
	supplier = run.get("supplier")
	out = {"kind": kind, "error": "", "way": _text((state.get("raqmi") or {}).get("way")), "press": _text(run.get("press")),
		"place": _text((frappe.db.get_value("Supplier", supplier, "supplier_name") or supplier) if supplier else (plan.get("machine") or {}).get("name")),
		"item": _text(plan.get("item_name")), "flip": flip, "width": width, "height": height,
		"w": flt(plan["width_mm"]), "h": flt(plan["height_mm"]), "designs": len(raw.get("designs") or []), "forms": len(raw.get("forms") or []), "cov": 0, "length": 0, "blocks": 0, "pages": 0, "blank": 0}
	taken = [flt(r["need"]) for r in plan.get("stock") or [] if "loss" in r]  # with what the make-ready and the spoilage take
	if kind == "book":
		book, cover = raw["book"], bool(raw.get("cover_code"))
		pages, copies = int(book["pageCount"]), int(book["copies"])
		sheets = (math.ceil(pages / 4) - cover) * copies
		return {**out, "per": 1, "use": taken[0] if taken else sheets, "cov": taken[1] if len(taken) > 1 else copies if cover else 0, "want": copies, "got": copies, "pages": math.ceil(pages / 4) * 4, "blank": -pages % 4,
			"area": round((sheets + (copies if cover else 0)) * width * height / 1e6, 4),
			"waste": round(max(0, 100 - 200 * out["w"] * out["h"] / (width * height)), 1), "look": _book_look(width, height, out["w"], out["h"], flt(book.get("bleedMm")))}
	designs, sheets = raw["designs"], [(p, 1 if kind == "roll" else int(n)) for p, n in studio.layouts(raw)]
	pieces, runs = sheets[0][0], sum(n for _p, n in sheets)
	area = width * height * runs
	printed = sum(sum(flt(designs[p[0]][0]) * flt(designs[p[0]][1]) for p in placed) * n for placed, n in sheets)
	return {**out, "per": 0 if len(sheets) > 1 else len(pieces), "use": flt(plan["stock"][0]["need"]) if kind == "roll" and plan.get("stock") else round(area / 1e6, 3) if kind == "roll" else taken[0] if taken else runs,
		"want": sum(int(d[2]) for d in designs), "got": sum(len(placed) * n for placed, n in sheets), "length": flt(plan.get("length_mm")) if kind == "roll" else 0, "area": round(area / 1e6, 4),
		"blocks": cint(raw.get("block_count")), "waste": round(max(0, 100 - 100 * printed / area), 1) if area else 0, "look": _look(width, height, pieces)}


# ---- one record ----
def _row(name, lock=False):
	if not isinstance(name, str) or not ready():
		frappe.throw(_("المونتاج غير موجود."), frappe.DoesNotExistError)
	row = frappe.db.get_value(DOCTYPE, name, META, as_dict=True, for_update=lock)
	if not row or row.company != montage._company() or not _seen(row):
		frappe.throw(_("المونتاج غير موجود."), frappe.DoesNotExistError)
	return row


def _seen(row):
	"""A montage is as private as the order or offer that uses it."""
	if not row.used_name or not frappe.db.exists(row.used_doctype, row.used_name):
		return True
	return bool(frappe.has_permission(row.used_doctype, "read", row.used_name))


def _linked(row):
	return bool(row.used_name and flt(frappe.db.get_value(row.used_doctype, row.used_name, "docstatus") if frappe.db.exists(row.used_doctype, row.used_name) else 2) < 2)


def _free(row):
	if _linked(row):
		frappe.throw(_("هذا المونتاج مستعمل في مستند. عدّله من بنده، أو انسخه لعمل آخر."))


def _same_revision(row, revision):
	if cint(revision) != row.revision:
		who = frappe.db.get_value(DOCTYPE, row.name, "modified_by")
		frappe.throw(_("غيّر {0} هذا المونتاج بعد أن فتحته. افتحه من جديد، أو احفظ عملك كنسخة.").format(frappe.utils.get_fullname(who)), frappe.TimestampMismatchError)


def _write(row, values):
	"""One change, one new save number."""
	values = {**values, "revision": row.revision + 1}
	frappe.db.set_value(DOCTYPE, row.name, values)
	row.update(values)
	return row


def _brief(row):
	return {k: row.get(k) for k in ("name", "title", "status", "dirty", "revision", "version", "way")}


def _figures(info):
	"""Columns the list filters on."""
	return {"info": json.dumps(info, ensure_ascii=False), "kind": info["kind"], "way": info["way"], "press": info["press"], "item": info["item"], "waste": info["waste"]}


def _digest(plan):
	return hashlib.sha256(json.dumps(plan["input"], sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _plan_of(row, version=None):
	raw = frappe.db.get_value(VERSION, {"montage": row.name, "version": version or row.version}, "plan")
	return json.loads(raw) if raw else None


def _keep_version(name, version, plan, info):
	frappe.get_doc({"doctype": VERSION, "montage": name, "version": version, "plan": json.dumps(plan, ensure_ascii=False),
		"info": json.dumps({k: v for k, v in info.items() if k != "look"}, ensure_ascii=False)}).insert(ignore_permissions=True)
	montage_files.hold(name, plan)
	for old in frappe.get_all(VERSION, filters={"montage": name, "version": ["<=", version - KEEP]}, pluck="name"):
		frappe.delete_doc(VERSION, old, ignore_permissions=True, force=1, delete_permanently=True)


def _stored(plan):
	"""Prices belong to the day they are read; the plan itself does not hold them."""
	return {k: v for k, v in plan.items() if k not in ("prices", "purchase")}


def _approved(plan, row=None):
	"""Values and version of an approval; the same layout approved again is not a new version."""
	info, digest = _plan_info(plan), _digest(plan)
	same = bool(row and row.version and row.digest == digest)
	version = row.version if same else cint(row and row.version) + 1
	return {**_figures(info), "status": "approved", "dirty": 0, "state": None, "digest": digest, "version": version,
		"approved_by": frappe.session.user, "approved_at": now_datetime()}, None if same else (version, _stored(plan), info)


def _rate(state, old=None):
	"""A supplier's price is hidden from who may not see costs, and what they save keeps the one already there."""
	if montage.can_view_cost():
		return state
	out = {**state}
	for part, key in (("s", "r"), ("job", "rate")):
		now = out.get(part)
		was = (old or {}).get(part)
		now, was = (now, was) if part == "s" else ((now or {}).get("execution"), (was or {}).get("execution"))
		if not isinstance(now, dict):
			continue
		same = isinstance(was, dict) and all(now.get(k) == was.get(k) for k in (("sup", "b", "src") if part == "s" else ("supplier", "basis", "source")))
		fixed = {**now, key: was.get(key) if same else 0} if part == "s" else {**{k: v for k, v in now.items() if k != key}, **({key: was[key]} if same and key in was else {})}
		out[part] = fixed if part == "s" else {**out[part], "execution": fixed}
	return out


def _state(raw):
	state = frappe.parse_json(raw)
	if not isinstance(state, dict) or not isinstance(state.get("s"), dict) or len(json.dumps(state)) > LIMIT:
		frappe.throw(_("تعذّر حفظ المونتاج: ملفاته أكبر من الحد."))
	s = state["s"]
	designs = s.get("ds")
	if s.get("kind") not in KINDS or not isinstance(designs, list) or not 1 <= len(designs) <= 500 or not all(isinstance(d, dict) for d in designs):
		frappe.throw(_("تعذّر حفظ المونتاج. حدّث الصفحة وأعد المحاولة."))
	for d in designs:
		montage_files.check(d)
	studio._check_print_image({"state": {"stickers": [d["raw"] for d in designs if d.get("raw")]}})
	hand = s.get("hand")
	if hand is not None:
		if not isinstance(hand, dict) or not isinstance(hand.get("job"), dict):
			frappe.throw(_("تعذّر حفظ المونتاج. حدّث الصفحة وأعد المحاولة."))
		studio._check_print_image(hand["job"])
	return {"s": s}


# ---- the list ----
@frappe.whitelist()
def saved_montages(kind="all", figure="all", q="", waste=30, limit=20):
	company = montage._company()
	if not ready():
		return {"rows": [], "counts": {"all": 0, "draft": 0, "approved": 0, "waste": 0}, "found": 0, "missing": True}
	from atelier.guard import order_query
	from atelier.simple import is_worker

	private = f"or (m.used_doctype='Sales Order' and `tabSales Order`.name is not null and ({order_query()}))" if is_worker() else "or 1=1"
	lost = "(ifnull(m.used_name,'')='' or (`tabSales Order`.name is null and q.name is null))"
	done = "(m.status='printed' or (ifnull(`tabSales Order`.docstatus,0)=1 and ifnull(`tabSales Order`.per_delivered,0)>=100))"
	figures = {"all": "1=1", "draft": f"((m.status='draft' or m.dirty=1) and not {done})", "waste": "m.waste>%(waste)s",
		# an offer waits for the customer, not for the press
		"approved": f"(m.status='approved' and m.dirty=0 and not {done} and (q.name is null or q.docstatus=2) and ifnull(`tabSales Order`.docstatus,1)<2)"}
	source = f"""from `tabAtelier Montage` m
		left join `tabSales Order` on m.used_doctype='Sales Order' and `tabSales Order`.name=m.used_name
		left join `tabQuotation` q on m.used_doctype='Quotation' and q.name=m.used_name
		where m.company=%(company)s and ({lost} {private})"""
	like = "%" + str(q or "").strip().replace("\\", "").replace("%", "").replace("_", "\\_")[:80] + "%"
	args = {"company": company, "waste": flt(waste), "kind": kind, "like": like, "limit": min(500, max(1, cint(limit)))}
	total = lambda condition: f"ifnull(sum({condition}),0)"  # noqa: E731
	counts = frappe.db.sql(f"select {', '.join(f'{total(sql)} `{key}`' for key, sql in figures.items())} {source}", args, as_dict=True)[0]
	where = " and ".join([figures.get(figure, "1=1"), *(["m.kind=%(kind)s"] if kind in KINDS else []),
		*([" (" + " or ".join(f"ifnull({c},'') like %(like)s" for c in ("m.title", "m.item", "m.way", "m.used_name", "`tabSales Order`.customer_name", "q.customer_name")) + ")"] if like != "%%" else [])])
	rows = frappe.db.sql(f"""select {', '.join('m.' + k for k in META)}, m.info, m.modified_by, {done} as done, `tabSales Order`.docstatus so_status, q.docstatus q_status,
			coalesce(`tabSales Order`.customer_name, q.customer_name) customer {source} and {where} order by m.modified desc, m.name limit %(limit)s""", args, as_dict=True)
	found = frappe.db.sql(f"select count(*) {source} and {where}", args)[0][0]
	return {"rows": [_public(r) for r in rows], "counts": {k: cint(v) for k, v in counts.items()}, "found": found}


def _public(row):
	from atelier.simple import app_role

	live = row.so_status if row.used_doctype == "Sales Order" else row.q_status
	linked = bool(row.used_name and live is not None and live < 2)
	return {**{k: row[k] for k in ("name", "title", "dirty", "revision", "version", "kind", "way", "waste", "modified")}, "status": "printed" if row.done else row.status,
		"info": frappe.parse_json(row.info) or {}, "by": frappe.utils.get_fullname(row.approved_by or row.owner), "at": row.approved_at if row.approved_at and not row.dirty else row.modified,
		"used": {"type": "order" if row.used_doctype == "Sales Order" else "offer", "name": row.used_name, "line": row.used_idx, "customer": row.customer, "cancelled": live == 2}
			if row.used_name and live is not None else None,
		"linked": linked, "delivered": bool(row.done and row.status != "printed"),
		"can_delete": not linked and (row.owner == frappe.session.user or app_role(frappe.session.user) == "manager")}


@frappe.whitelist()
def open_montage(name):
	row = _row(name)
	state = frappe.parse_json(frappe.db.get_value(DOCTYPE, name, "state") or "null")
	if not state:
		state = {"job": (_plan_of(row) or {}).get("input")}
	return {**_brief(row), "linked": _linked(row), "content": _rate(state)}


# ---- work on a draft ----
@frappe.whitelist(methods=["POST"])
def save_montage(state, info=None, title="", name=None, revision=None):
	company = montage._company()
	if not ready():
		frappe.throw(_("الحفظ يحتاج تحديث الموقع أولًا (migrate)."))
	state = _state(state)
	title = _text(title) or _("مونتاج جديد")
	figures = _figures(_draft_info(frappe.parse_json(info)))
	if not name:
		doc = frappe.get_doc({"doctype": DOCTYPE, "company": company, "title": title, "status": "draft", "revision": 1, "version": 0,
			"state": json.dumps(_rate(state), ensure_ascii=False), **figures}).insert(ignore_permissions=True)
		montage_files.hold(doc.name, state)
		return _brief(doc)
	row = _row(name, lock=True)
	_free(row)
	_same_revision(row, revision)
	if not montage.can_view_cost():
		old = frappe.parse_json(frappe.db.get_value(DOCTYPE, name, "state") or "null") or {}
		if old.get("job") or not old:
			run = ((old.get("job") or (_plan_of(row) or {}).get("input") or {}).get("execution")) or {}
			old = {"s": {"sup": run.get("supplier"), "b": run.get("basis"), "src": run.get("source"), "r": run.get("rate")}}
		state = _rate(state, old)
	montage_files.hold(name, state)
	return _brief(_write(row, {"title": title, "state": json.dumps(state, ensure_ascii=False), **figures,
		**({"status": "approved", "dirty": 1} if row.version else {})}))


@frappe.whitelist(methods=["POST"])
def rename_montage(name, title):
	row = _row(name, lock=True)
	return _brief(_write(row, {"title": _text(title) or row.title}))


@frappe.whitelist(methods=["POST"])
def approve_montage(name, data, revision=None):
	"""The layout is worked out again here; the approval is what the server accepted, not what the page drew."""
	row = _row(name, lock=True)
	_free(row)
	_same_revision(row, revision)
	raw = frappe.parse_json(data)
	if not isinstance(raw, dict) or not raw.get("studio"):
		frappe.throw(_("راجع المخطط ثم أعد الاعتماد."))
	values, version = _approved(studio.plan(raw, row.company), row)
	if version:
		_keep_version(name, *version)
	return _brief(_write(row, values))


@frappe.whitelist()
def montage_versions(name):
	row = _row(name)
	rows = frappe.get_all(VERSION, filters={"montage": name}, fields=["version", "info", "owner", "creation"], order_by="version desc")
	return {**_brief(row), "linked": _linked(row), "versions": [{"version": r.version, "by": frappe.utils.get_fullname(r.owner), "at": r.creation,
		"info": frappe.parse_json(r.info)} for r in rows]}


@frappe.whitelist(methods=["POST"])
def restore_montage_version(name, version, revision=None):
	"""Back to an earlier approval, as a change to be approved again. The current approval simply drops the changes."""
	row = _row(name, lock=True)
	_free(row)
	_same_revision(row, revision)
	plan = _plan_of(row, cint(version))
	if not plan:
		frappe.throw(_("نسخة الاعتماد غير محفوظة."))
	current = cint(version) == row.version
	return _brief(_write(row, {**_figures(_plan_info(plan)), "status": "approved", "dirty": 0 if current else 1,
		"state": None if current else json.dumps({"job": plan["input"]}, ensure_ascii=False)}))


@frappe.whitelist(methods=["POST"])
def copy_montage(name, state=None, info=None, title=None):
	"""A draft for a similar job, tied to no order. With `state`, the copy holds what the page has now."""
	row = _row(name)
	if state:
		return save_montage(state, info, title or row.title + _(" (نسخة)"))
	kept = frappe.db.get_value(DOCTYPE, name, ["state", "info"], as_dict=True)
	content = kept.state or json.dumps({"job": (_plan_of(row) or {}).get("input")}, ensure_ascii=False)
	doc = frappe.get_doc({"doctype": DOCTYPE, "company": row.company, "title": _text(title or row.title + _(" (نسخة)")), "status": "draft", "revision": 1, "version": 0,
		"state": content, "info": kept.info, **{k: row[k] for k in ("kind", "way", "press", "item", "waste")}}).insert(ignore_permissions=True)
	montage_files.hold(doc.name, frappe.parse_json(content))
	return _brief(doc)


@frappe.whitelist(methods=["POST"])
def mark_montage_printed(name, printed=1):
	row = _row(name, lock=True)
	if row.status == "draft" or row.dirty:
		frappe.throw(_("اعتمد المونتاج أولًا."))
	return _brief(_write(row, {"status": "printed", "printed_by": frappe.session.user, "printed_at": now_datetime()} if cint(printed)
		else {"status": "approved", "printed_by": None, "printed_at": None}))


@frappe.whitelist(methods=["POST"])
def delete_montage(name):
	from atelier.simple import app_role

	row = _row(name, lock=True)
	if row.owner != frappe.session.user and app_role(frappe.session.user) != "manager":
		frappe.throw(_("يحذف المونتاج من أنشأه أو المدير."), frappe.PermissionError)
	_free(row)
	_erase(name)


def _erase(name):
	for version in frappe.get_all(VERSION, filters={"montage": name}, pluck="name"):
		frappe.delete_doc(VERSION, version, ignore_permissions=True, force=1, delete_permanently=True)
	frappe.delete_doc(DOCTYPE, name, ignore_permissions=True, force=1, delete_permanently=True)


# ---- what lines of orders and offers use ----
def sync(doctype, name, lines, source=None, when=None):
	"""After an order or an offer is saved: `lines` holds (row, number, title, plan json) for each of its lines.

	Nothing here may stop the document from being saved."""
	if not ready():
		return
	frappe.db.savepoint("montage_sync")
	try:
		_sync(doctype, name, lines, source, when)
	except Exception:
		frappe.db.rollback(save_point="montage_sync")
		frappe.log_error(title="Saved montages: " + name)


def _sync(doctype, name, lines, source, when):
	company = frappe.db.get_value(doctype, name, "company")
	plans = []
	for row, idx, title, raw in lines:
		plan = montage.read_plan(raw)
		if plan and plan["input"].get("studio"):
			plans.append(frappe._dict(row=row, idx=idx, title=_text(title), plan=plan, digest=_digest(plan), found=None,
				saved=((plan["input"].get("state") or {}).get("raqmi") or {}).get("saved")))
	mine = frappe.get_all(DOCTYPE, filters={"used_doctype": doctype, "used_name": name}, fields=META)
	if source:
		mine += frappe.get_all(DOCTYPE, filters={"used_doctype": source[0], "used_name": source[1]}, fields=META)
	left = {r.name: r for r in mine}
	for p in plans:  # the montage the line was approved from, unless another live document already uses it
		if not isinstance(p.saved, str) or any(x.found and x.found.name == p.saved for x in plans):
			continue
		row = left.get(p.saved) or frappe.db.get_value(DOCTYPE, {"name": p.saved, "company": company}, META, as_dict=True)
		if row and (row.name in left or not _linked(row)):
			p.found = row
			left.pop(row.name, None)
	for key, own in (("row", "used_row"), ("digest", "digest"), ("idx", "used_idx")):
		for p in plans:
			if not p.found and p[key]:
				hit = next((r for r in left.values() if r[own] == p[key]), None)
				if hit:
					p.found = left.pop(hit.name)
	for p in plans:
		link = {"used_doctype": doctype, "used_name": name, "used_row": p.row, "used_idx": p.idx}
		row = p.found
		if row and row.digest == p.digest and not row.dirty and row.status != "draft":
			title = {"title": p.title} if row.from_line and p.title and p.title != row.title else {}
			if title or any(row[k] != v for k, v in link.items()):
				_write(row, {**link, **title})
			continue
		values, version = _approved(p.plan, row)
		if when:
			values["approved_at"] = when
		if row:
			_write(row, {**values, **link, **({"title": p.title} if row.from_line and p.title else {})})
			target = row.name
		else:
			target = frappe.get_doc({"doctype": DOCTYPE, "company": company, "title": p.title or _("مونتاج"), "revision": 1, "from_line": 1,
				**values, **link}).insert(ignore_permissions=True).name
		if version:
			_keep_version(target, *version)
		if when:
			frappe.db.set_value(DOCTYPE, target, "modified", when, update_modified=False)
	for row in left.values():
		_drop(row)


def _drop(row):
	"""The line is gone: a montage made on the page stays for another job, one born with the line goes with it."""
	if row.from_line:
		_erase(row.name)
	else:
		_write(row, {"used_doctype": None, "used_name": None, "used_row": None, "used_idx": 0})


def forget(doctype, name):
	"""Before an order or an offer is deleted."""
	if ready():
		for row in frappe.get_all(DOCTYPE, filters={"used_doctype": doctype, "used_name": name}, fields=META):
			_drop(row)


def sync_order(name, source=None, when=None):
	if not frappe.db.has_column("Sales Order Item", "atelier_montage"):
		return
	rows = frappe.get_all("Sales Order Item", filters={"parent": name}, fields=["name", "idx", "description", "item_name", "atelier_montage"], order_by="idx")
	sync("Sales Order", name, [(r.name, r.idx, frappe.utils.strip_html(r.description or "") or r.item_name, r.atelier_montage) for r in rows], source, when)


def sync_offer(doc, when=None):
	lines = (frappe.parse_json(doc.get("atelier_offer") or "{}") or {}).get("lines") or []
	sync("Quotation", doc.name, [(None, i + 1, r.get("text"), json.dumps(r["montage"], ensure_ascii=False) if r.get("montage") else None)
		for i, r in enumerate(lines)], None, when)


def uses_press(press_id):
	return ready() and bool(frappe.db.exists(DOCTYPE, {"press": press_id}) or frappe.db.exists(VERSION, {"plan": ["like", "%" + press_id + "%"]}))


def way_renamed(old, new):
	if ready():
		frappe.db.sql("update `tabAtelier Montage` set way=%s where way=%s", (new, old))
