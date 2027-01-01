"""The files of a montage: the artwork of each design, kept beside the montage that prints it.

A design names its file by its fingerprint, not by its record: a copy, an approved version and an order line all go on
naming the same file. Each montage holds its own record of the files it names, so one that is deleted never takes away
a file that another still prints. The cutting lines are not files: they are kept in the design as plain paths."""

import math
import re

import frappe
from frappe import _
from frappe.utils import add_to_date, now_datetime

HASH = re.compile(r"^[0-9a-f]{32}$")
TYPES = {"pdf": ("application/pdf", b"%PDF-"), "png": ("image/png", b"\x89PNG\r\n\x1a\n"), "jpg": ("image/jpeg", b"\xff\xd8\xff")}
DOCTYPE = "Atelier Montage"
WAITING = 3  # days that a file nobody saved in a montage is kept
LINES = 20000  # drawing steps in the cutting lines of one design
CUTS = ("rect", "round", "ellipse", "file")


def _bad():
	frappe.throw(_("بيانات ملف التصميم غير صالحة. أزل الملف وأرفقه من جديد."))


def _number(value, low, high):
	if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
		_bad()


def _lines(value):
	"""Open or closed paths in fractions of the piece. Control points may stand outside it."""
	if not isinstance(value, list) or len(value) > LINES:
		_bad()
	begun = False
	for step in value:
		if not isinstance(step, list) or not step or not isinstance(step[0], str) or len(step) - 1 != {"M": 2, "L": 2, "C": 6, "Z": 0}.get(step[0]):
			_bad()
		for v in step[1:]:
			_number(v, -20, 20)
		if step[0] != "M" and not begun:
			_bad()
		begun = step[0] != "Z"


FACE = {"h", "n", "t", "p", "np", "w", "l", "box", "bl", "fit", "px", "e", "c"}  # e: the one colour at the cut, c: its hue


def _face(file):
	"""One printed face: a page of a file, the edges that are cut away from it, and how it meets the cut."""
	if not isinstance(file, dict) or set(file) - FACE or file.get("t") not in TYPES or file.get("fit") not in ("real", "mirror", "grow"):
		_bad()
	if not isinstance(file.get("h"), str) or not HASH.match(file["h"]) or not isinstance(file.get("n"), str) or len(file["n"]) > 140:
		_bad()
	if type(file.get("p")) is not int or type(file.get("np", 1)) is not int or not 1 <= file["p"] <= file.get("np", 1) <= 5000:
		_bad()
	box = file.get("box")
	if not isinstance(box, list) or len(box) != 4:
		_bad()
	for v in box:
		_number(v, -20000, 20000)
	for v in (file.get("w"), file.get("l")):
		_number(v, 0.001, 200000)
	_number(file.get("bl", 0), 0, 1000)
	_number(file.get("px", 0), 0, 1000000)
	_number(file.get("c", 0), -2, 360)
	if not isinstance(file.get("e", ""), str) or not re.fullmatch(r"([0-9a-f]{6})?", file.get("e", "")):
		_bad()


def check(sticker):
	"""What a design says about its files and its cutting lines."""
	for face in ("file", "back"):
		if sticker.get(face) is not None:
			_face(sticker[face])
	cut = sticker.get("cut")
	if cut is None:
		return
	if not isinstance(cut, dict) or set(cut) - {"k", "r", "n", "cut", "fold"} or cut.get("k") not in CUTS or len(str(cut.get("n") or "")) > 140:
		_bad()
	_number(cut.get("r", 0), 0, 10000)
	if cut["k"] == "file":
		_lines(cut.get("cut"))
		_lines(cut.get("fold") or [])
		if not cut["cut"]:
			_bad()


def _bend(p, steps=16):
	"""Length of a cubic curve through its four points (flat list of eight numbers)."""
	total, (x, y) = 0.0, p[:2]
	for i in range(1, steps + 1):
		t, u = i / steps, 1 - i / steps
		a, b, c, d = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
		nx, ny = a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]
		total += math.hypot(nx - x, ny - y)
		x, y = nx, ny
	return total


def knife(cut, width, height):
	"""Millimetres the knife travels around one piece: its own cutting lines, else its edges."""
	kind = (cut or {}).get("k") or "rect"
	if kind == "file":
		total, at, start = 0.0, (0.0, 0.0), (0.0, 0.0)
		for op, *v in cut["cut"]:
			p = [n * (height if i % 2 else width) for i, n in enumerate(v)]
			if op == "M":
				at = start = (p[0], p[1])
				continue
			if op == "C":
				total += _bend([*at, *p])
			else:
				total += math.dist(at, p if op == "L" else start)
			at = (p[-2], p[-1]) if p else start
		return total
	r = min(float(cut.get("r") or 0), width / 2, height / 2) if kind == "round" else 0
	if kind == "ellipse":
		h = ((width - height) / (width + height)) ** 2
		return math.pi * (width + height) / 2 * (1 + 3 * h / (10 + math.sqrt(4 - 3 * h)))
	return 2 * (width + height) - (8 - 2 * math.pi) * r


def knives(raw):
	"""Millimetres around one piece of each design of a montage."""
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	stickers = state.get("stickers") if isinstance(state.get("stickers"), list) else []
	return [knife(stickers[i].get("cut") if i < len(stickers) and isinstance(stickers[i], dict) else None, float(d[0]), float(d[1]))
		for i, d in enumerate(raw.get("designs") or [])]


def cut_metres(raw):
	"""Metres to cut for one piece, over all the designs sold together. 0 when the montage names no design."""
	want = [int(d[2]) for d in raw.get("designs") or []]
	return round(sum(a * n for a, n in zip(knives(raw), want, strict=True)) / sum(want) / 1000, 6) if sum(want) > 0 else 0


def names(stickers):
	return {s[f]["h"] for s in stickers or [] if isinstance(s, dict) for f in ("file", "back") if isinstance(s.get(f), dict) and HASH.match(str(s[f].get("h")))}


def in_content(content):
	"""Every file named by a saved draft or by an approved plan."""
	content = content if isinstance(content, dict) else {}
	page, found = content.get("s") or {}, set()
	for d in page.get("ds") or []:
		found |= names([d, d.get("raw")] if isinstance(d, dict) else [])
	for job in (content.get("job"), (page.get("hand") or {}).get("job"), content.get("input")):
		found |= names(((job or {}).get("state") or {}).get("stickers"))
	return found


def _record(digest, montage, source):
	frappe.get_doc({"doctype": "File", "file_name": source.file_name, "file_url": source.file_url, "content_hash": digest, "file_size": source.file_size,
		"is_private": 1, "attached_to_doctype": DOCTYPE, "attached_to_name": montage}).insert(ignore_permissions=True, ignore_if_duplicate=True)


def hold(montage, content):
	"""Called whenever a montage is written: from now on it has its own record of each file it names."""
	wanted = in_content(content)
	if not wanted:
		return
	have = set(frappe.get_all("File", filters={"attached_to_doctype": DOCTYPE, "attached_to_name": montage, "content_hash": ["in", list(wanted)]}, pluck="content_hash"))
	for digest in wanted - have:
		source = _find(digest)
		if source and not source.attached_to_name:
			frappe.db.set_value("File", source.name, "attached_to_name", montage)
		elif source:
			_record(digest, montage, source)


def _find(digest):
	"""The file, if the person sent it or can see a montage that prints it."""
	from atelier import montage_saved

	rows = frappe.get_all("File", filters={"attached_to_doctype": DOCTYPE, "content_hash": digest, "is_private": 1},
		fields=["name", "file_name", "file_url", "file_size", "owner", "attached_to_name"], order_by="creation desc")
	for row in rows:
		if row.attached_to_name is None or row.attached_to_name == "":
			if row.owner == frappe.session.user:
				return row
			continue
		used = frappe.db.get_value(DOCTYPE, row.attached_to_name, ["company", "used_doctype", "used_name"], as_dict=True)
		if used and used.company == montage_saved.montage._company() and montage_saved._seen(used):
			return row


@frappe.whitelist(methods=["POST"])
def upload_montage_file():
	from atelier import montage_saved
	from frappe.core.api.file import get_max_file_size

	montage_saved.montage._company()
	upload = frappe.request.files.get("file") if frappe.request else None
	if not upload:
		frappe.throw(_("اختر ملفًا."))
	limit = get_max_file_size()
	content = upload.stream.read(limit + 1)
	if len(content) > limit:
		frappe.throw(_("الملف أكبر من الحد المسموح في هذا الموقع: {0} ميغابايت.").format(limit // 1048576))
	return keep(upload.filename or "design", content)


def keep(filename, content):
	kind = next((k for k, (_mime, head) in TYPES.items() if content.startswith(head)), None)
	if not kind:
		frappe.throw(_("نوع الملف غير مقبول. استعمل PDF أو PNG أو JPG."))
	if kind == "pdf":
		from frappe.utils.pdf import pdf_contains_js

		try:
			unsafe = pdf_contains_js(content)
		except Exception:  # whatever the reader raises on a damaged file
			frappe.throw(_("ملف PDF تالف أو محمي. احفظه من جديد من برنامج التصميم."))
		if unsafe:
			frappe.throw(_("هذا الملف يحوي أوامر برمجية. صدّره من جديد بصيغة PDF للطباعة."))
	_sweep()
	stem = re.sub(r"[^\w\- ]+", " ", str(filename).rsplit(".", 1)[0]).strip()[:80] or "design"
	doc = frappe.get_doc({"doctype": "File", "file_name": f"{stem}.{kind}", "is_private": 1, "content": content})
	doc.insert(ignore_permissions=True)
	doc.db_set("attached_to_doctype", DOCTYPE, update_modified=False)  # Frappe drops it on insert while there is no name
	return {"h": doc.content_hash, "t": kind, "size": len(content)}


def _sweep():
	"""Files sent but never saved in a montage."""
	for name in frappe.get_all("File", filters={"attached_to_doctype": DOCTYPE, "attached_to_name": ["is", "not set"], "owner": frappe.session.user,
			"creation": ["<", add_to_date(now_datetime(), days=-WAITING)]}, pluck="name", limit=50):
		frappe.delete_doc("File", name, ignore_permissions=True, force=1, delete_permanently=True)


@frappe.whitelist()
def montage_file(h):
	from atelier import montage_saved

	montage_saved.montage._company()
	row = _find(h) if isinstance(h, str) and HASH.match(h) else None
	if not row:
		frappe.throw(_("ملف التصميم غير موجود."), frappe.DoesNotExistError)
	content = frappe.get_doc("File", row.name).get_content()
	content = content.encode() if isinstance(content, str) else content
	kind = next((k for k, (_mime, head) in TYPES.items() if content.startswith(head)), "pdf")
	frappe.response.update({"type": "download", "filename": row.file_name, "filecontent": content, "content_type": TYPES[kind][0], "display_content_as": "attachment"})
