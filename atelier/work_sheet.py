"""The work sheet of an order: what the workshop needs to make it, on one paper that never carries a price."""

import json

import frappe
from frappe import _
from frappe.utils import cint, escape_html, flt

from atelier import printing

WORDS = {
	"ar": {"lang": "ar", "title": "ورقة عمل", "adds": "إضافات", "job": "العمل", "due": "موعد التسليم", "machine": "الماكينة", "paper": "الورق", "material": "الخامة", "at_supplier": "عند مورد",
		"supplier_paper": "خامة المورد", "design": "التصميم", "unnamed": "تصميم", "poses": "في الورقة", "on_roll": "في اللفة", "on_sheets": "في الأوراق", "all": "كلها", "total": "المجموع", "montage": "المونتاج",
		"setup": "الإعداد", "notes": "ملاحظات", "sheets": "عدد الأوراق", "calage": "ضبط", "spoil": "تالف", "sheet": "ورقة", "runs": "نسخة", "finished": "المقاس بعد القص",
		"finished_page": "مقاس الصفحة", "print": "الطباعة", "cut": "القص", "grip": "مسكة الورق", "length": "طول السحب", "metre": "م", "rows": "بلوكات", "pages": "الصفحات",
		"copies": "النسخ", "binding": "التجليد", "left": "من اليسار", "right": "من اليمين", "part": "يظهر أول {0} م من {1} م",
		"one": "وجه واحد", "recto-verso": "وجهان", "bascule": "وجهان بنفس الألواح، قلب جانبي", "double-pince": "وجهان بنفس الألواح، قلب من الرأس",
		"long": "اقلب على الضلع الطويل", "short": "اقلب على الضلع القصير", "shape": "على شكل التصميم", "common": "قصّة واحدة بين القطع المتلاصقة", "double": "قصّتان بين القطع",
		"step": "الخطوة", "good": "الكمية السليمة", "waste": "التالف", "by": "المنفّذ"},
	"fr": {"lang": "fr", "title": "Fiche de travail", "adds": "Finitions", "job": "Travail", "due": "À livrer le", "machine": "Machine", "paper": "Papier", "material": "Matière", "at_supplier": "chez un fournisseur",
		"supplier_paper": "Papier du fournisseur", "design": "Modèle", "unnamed": "Modèle", "poses": "Poses", "on_roll": "Poses", "on_sheets": "Feuilles", "all": "toutes", "total": "Total", "montage": "Montage",
		"setup": "Réglages", "notes": "Remarques", "sheets": "Feuilles", "calage": "calage", "spoil": "gâche", "sheet": "Feuille", "runs": "ex.", "finished": "Format fini",
		"finished_page": "Format de la page", "print": "Impression", "cut": "Coupe", "grip": "Prise de pince", "length": "Longueur", "metre": "m", "rows": "Blocs", "pages": "Pages",
		"copies": "Exemplaires", "binding": "Reliure", "left": "à gauche", "right": "à droite", "part": "Les {0} premiers m sur {1} m",
		"one": "Recto", "recto-verso": "Recto verso", "bascule": "Mêmes plaques, retournement latéral", "double-pince": "Mêmes plaques, retournement tête-bêche",
		"long": "retourner sur le grand côté", "short": "retourner sur le petit côté", "shape": "À la forme", "common": "Coupe commune entre poses jointives", "double": "Double coupe entre poses",
		"step": "Étape", "good": "Qté bonne", "waste": "Gâche", "by": "Fait par"},
}
# the colours of the designs on the montage page, so that the paper and the screen agree
COLORS = ("#0B8A7A", "#B4641A", "#6A4BB8", "#A3243B", "#2F6DB5", "#5B7A1E", "#8A4B7D", "#3E5C76")
LISTED = 24  # more designs than this are told as groups of one quantity; their numbers stay on the drawing
LONG_ROLL = 1.15  # a roll is drawn from its start, up to this many times its width


def _n(value, w):
	return printing.dz_qty(value, w["lang"])


def _ltr(text):
	return f'<bdi dir="ltr" class="num">{escape_html(str(text))}</bdi>'


def _size(width, height):
	return _ltr(f"{flt(width, 1):g} × {flt(height, 1):g} mm")


def _held(raw):
	"""The strip of the sheet that an offset press grips: (width of the strip in mm, the side of the drawing it is on)."""
	state = raw.get("state") or {}
	if (raw.get("execution") or {}).get("tech", raw.get("kind")) != "offset":
		return 0, ""
	extra = state.get("raqmi") if isinstance(state.get("raqmi"), dict) else {}
	depth = flt(extra.get("pn")) if extra.get("grip") == "short" else flt(state.get("pinceMm", 12))
	return depth, "bottom" if extra.get("grip") or raw["sheet_width"] >= raw["sheet_height"] else "right"


def drawing(pieces, width, height, box=(338, 300), held=(0, "")):
	"""One sheet with its pieces, each carrying the number of its design. Its longest side fits the box, in pixels."""
	k = min(box[0] / width, box[1] / height)
	f = lambda v: f"{v * k:.1f}"
	out = [f'<rect x="0.5" y="0.5" width="{width * k - 1:.1f}" height="{height * k - 1:.1f}" fill="#fff" stroke="#50677A"/>']
	depth, side = held
	if depth:
		x, y, w, h = (0, height - depth, width, depth) if side == "bottom" else (width - depth, 0, depth, height)
		out.append(f'<rect x="{f(x)}" y="{f(y)}" width="{f(w)}" height="{f(h)}" fill="#DCE5EA"/>')
	for p in pieces:
		d, x, y, w, h = p[0], flt(p[1]), flt(p[2]), flt(p[3]), flt(p[4])
		if y >= height:
			continue
		h, color, label = min(h, height - y), COLORS[int(d) % len(COLORS)], str(int(d) + 1)
		out.append(f'<rect x="{f(x)}" y="{f(y)}" width="{f(w)}" height="{f(h)}" fill="{color}" fill-opacity="0.18" stroke="{color}" stroke-width="{1 if min(w, h) * k > 6 else 0.4}"/>')
		size = min(15, h * k * 0.62, w * k / (0.68 * len(label)))
		if size >= 6 and h > flt(p[4]) * 0.6:  # no number on what is hardly seen at the end of a long roll
			out.append(f'<text x="{f(x + w / 2)}" y="{(y + h / 2) * k + size * 0.36:.1f}" text-anchor="middle" font-size="{size:.1f}" font-weight="700" fill="{color}">{label}</text>')
	return (f'<svg xmlns="http://www.w3.org/2000/svg" direction="ltr" font-family="Cairo, DejaVu Sans, sans-serif" width="{width * k:.0f}" height="{height * k:.0f}" '
		f'viewBox="0 0 {width * k:.1f} {height * k:.1f}">{"".join(out)}</svg>')


def _cut(sheets, stickers, w):
	"""How the cutter goes between the pieces of a sheet."""
	if any(isinstance(s, dict) and s.get("cut") for s in stickers):
		return w["shape"]
	if all(len(pieces) < 2 for pieces, _runs in sheets):
		return None
	for pieces, _runs in sheets:
		starts = {(round(p[1], 1), round(p[2], 1)) for p in pieces}
		if any((round(p[1] + p[3], 1), round(p[2], 1)) in starts or (round(p[1], 1), round(p[2] + p[4], 1)) in starts for p in pieces):
			return w["common"]
	return w["double"]


def _sides(raw, w):
	state = raw.get("state") or {}
	method, extra = state.get("method"), state.get("raqmi") or {}
	if method in ("bascule", "double-pince"):
		return w[method]
	if raw["kind"] == "booklet" or method == "recto-verso" or extra.get("faces") == 2:
		if raw["kind"] in ("booklet", "roll"):
			return w["recto-verso"]
		# the back is the mirror of the face from left to right; an old upright offset sheet is drawn on its side
		across = _held(raw)[1] != "right"
		return w["recto-verso"] + ("، " if w["lang"] == "ar" else ", ") + w["long" if across == (raw["sheet_height"] >= raw["sheet_width"]) else "short"]
	return w["one"]


def _amounts(plan, w):
	"""[(paper, its sheets)]: the good ones, then what the make-ready and the spoiled ones add."""
	out = []
	for row in plan.get("stock") or []:
		loss = row.get("loss")
		text = _n(loss["good"] if loss else row["need"], w)
		for key, word in (("setup", "calage"), ("spoil", "spoil")):
			if loss and loss.get(key):
				text += f" + {_n(loss[key], w)} {w[word]}"
		out.append((row["item_name"], text))
	return out


def _montage(plan, qty, lang):
	"""What the paper says of an approved montage: its drawing(s), its designs and the settings of the machine."""
	from atelier.studio import layouts

	w, raw, kind = WORDS[lang], plan["input"], plan["kind"]
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	run = plan.get("execution") or raw.get("execution") or {}
	machine = (plan.get("machine") or {}).get("name")
	if run.get("mode") == "outside":
		name = frappe.db.get_value("Supplier", run.get("supplier"), "supplier_name") or machine
		machine = f"{name} ({w['at_supplier']})"
	width, height = flt(raw.get("sheet_width")), flt(raw.get("sheet_height"))
	studio, roll, book = bool(raw.get("studio")), kind == "roll", raw.get("book") if kind == "booklet" else None
	paper = plan.get("item_name") if raw.get("item_code") else w["supplier_paper"]
	size = _ltr(f"{width:g} mm") if roll else _ltr(f"{width:g} × {height:g} mm")
	out = frappe._dict(machine=machine, paper=f"<bdi>{escape_html(paper or '')}</bdi>" + (f" · {size}" if width else ""), designs=[], text="", drawings=[], settings=[], several=False, roll=roll)
	add = lambda key, value: out.settings.append((w[key], value)) if value else None

	if book:
		add("copies", _n(plan["qty"], w))
		add("pages", _n(book.get("pageCount"), w))
		add("finished_page", _size(plan["width_mm"], plan["height_mm"]))
		add("binding", w.get(book.get("binding")))
		out.settings += [(w["sheets"], text) if len(plan["stock"]) == 1 else (escape_html(name), f'{text} {w["sheet"].lower() + "s" if lang == "fr" else w["sheet"]}') for name, text in _amounts(plan, w)]
		add("print", _sides(raw, w))
		return out
	sheets = layouts(raw) if studio and (raw.get("pieces") or raw.get("forms")) else []
	stickers = state.get("stickers") if isinstance(state.get("stickers"), list) else []
	groups = raw.get("designs") or []
	if roll:
		add("length", f'{_n(flt(plan.get("length_mm")) / 1000, w)} {w["metre"]}' if plan.get("length_mm") else "")
		add("rows", _n(raw["block_count"], w) if raw.get("block_count") else "")
	else:
		add("sheets", " · ".join(text for _name, text in _amounts(plan, w)) or _n(sum(int(runs) for _p, runs in sheets) or raw.get("runs"), w))
		if len(sheets) == 1:
			add("poses", _n(len(sheets[0][0]), w))
	if len({(g[0], g[1]) for g in groups}) <= 1:
		add("finished", _size(plan["width_mm"], plan["height_mm"]))
	add("print", _sides(raw, w))
	if sheets and not roll:
		add("cut", _cut(sheets, stickers, w))
	held = _held(raw)
	if held[0]:
		add("grip", _ltr(f"{held[0]:g} mm"))

	out.several = len(sheets) > 1
	sizes = len({(g[0], g[1]) for g in groups}) > 1
	rows = []
	for i, (gw, gh, ordered) in enumerate(groups):
		sticker = stickers[i] if i < len(stickers) and isinstance(stickers[i], dict) else {}
		on = [(n, sum(1 for p in pieces if p[0] == i)) for n, (pieces, _runs) in enumerate(sheets, 1)]
		on = [(n, count) for n, count in on if count]
		where = (w["all"] if len(on) == len(sheets) else ", ".join(str(n) for n, _c in on)) if out.several else sum(c for _n_, c in on)
		rows.append(frappe._dict(name=str(sticker.get("name") or "").strip()[:80] or f'{w["unnamed"]} {i + 1}', color=COLORS[i % len(COLORS)], size=_size(gw, gh) if sizes else "",
			poses=where, qty=int(ordered)))
	if 1 < len(rows) <= LISTED:
		out.designs = rows
	elif rows and len(rows) > 1:
		out.text = printing.designs_text([("", r.qty) for r in rows], lang)
	if not sheets:
		return out
	for n, (pieces, runs) in enumerate(sheets, 1):
		length = flt(plan.get("length_mm")) or height
		shown = min(length, width * LONG_ROLL) if roll else height
		note = w["part"].format(f"{shown / 1000:.2f}".rstrip("0").rstrip("."), f"{length / 1000:.2f}".rstrip("0").rstrip(".")) if roll and shown < length else ""
		out.drawings.append(frappe._dict(title=f'{w["sheet"]} {n} · {_n(runs, w)} {w["runs"]}' if out.several else "", note=note,
			svg=drawing(pieces, width, shown, (218, 190) if out.several else (338, 300), held)))
	return out


def _simple(plan, w):
	"""A roll plan of the older calculator: no drawing, only the roll and its length."""
	return frappe._dict(machine=None, paper=f'<bdi>{escape_html(plan.get("item_name") or "")}</bdi>', designs=[], text="", drawings=[], several=False,
		settings=[(w["length"], f'{_n(plan["length"], w)} {w["metre"]}')] if flt(plan.get("length")) else [])


def _lines(so, lang):
	from atelier.additions import is_delivery, told
	from atelier.montage import actual_plan, public_plan, saved

	w, units, out = WORDS[lang], printing.WORDS[lang]["units"], []
	for no, i in enumerate([x for x in so.items if not is_delivery(x)], 1):
		text, name = frappe.utils.strip_html(i.description or "").strip(), printing.item_name(i, lang)
		free = i.item_code == "SRV-GENERAL" and text
		plan, unit = public_plan(actual_plan(i), False), i.get("atelier_unit") or i.uom
		older = None if plan else saved(i.get("atelier_montage"))
		material = i.get("atelier_material")
		out.append(frappe._dict(no=no, name=text if free else name, more=text if text and not free and text not in (name, i.item_name) else "", size=printing.size_text(i.get("atelier_size"), lang),
			qty=flt(i.qty), unit=units.get(unit, unit) or "", way=i.get("atelier_way") or "", adds=" · ".join(told(i, lang)),
			material=(frappe.db.get_value("Item", material, "item_name") or "") if material else "",
			plan=_montage(plan, flt(i.qty), lang) if plan else _simple(older, w) if older else None))
	return out


def steps_of(so, lang):
	"""The tasks written on the order; without them, the steps that the workshop keeps in its settings."""
	from atelier.simple import doc_settings

	tasks = [frappe._dict(text=t.get("text"), done=cint(t.get("done"))) for t in json.loads(so.get("atelier_checklist") or "[]") if t.get("text")]
	return tasks or [frappe._dict(text=x, done=0) for x in (doc_settings().get("steps") or {}).get(lang) or []]


def page(so, lang):
	c = printing.print_context(frappe._dict(doctype="Work Sheet", name=so.name, company=so.company, customer=so.customer, posting_date=so.transaction_date))
	lines = _lines(so, lang)
	return frappe.render_template("templates/print/atelier_work_sheet.html", {"c": c, "w": WORDS[lang], "so": so, "lines": lines, "alone": lines[0] if len(lines) == 1 else None,
		"steps": steps_of(so, lang), "notes": frappe.utils.strip_html(so.get("atelier_description") or "").strip()})


@frappe.whitelist()
def work_sheet(name, lang="ar", download=0):
	"""The sheet of one order, for whoever may open it: a designer or a printer opens the orders given to them."""
	from atelier import api

	so = frappe.get_doc("Sales Order", name)
	so.check_permission("read")
	if so.company != api._company() or so.docstatus == 2:
		frappe.throw(_("المستند غير متاح"), frappe.PermissionError)
	lang = frappe.form_dict["lang"] = lang if lang in WORDS else "ar"
	html = page(so, lang)
	return printing.paper_answer(html, f'{WORDS[lang]["title"]} {printing.short_ref(so.name)}.pdf', cint(download))
