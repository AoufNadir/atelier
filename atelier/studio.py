"""Stock consumption for a PrintFlow production layout, in millimetres."""

import heapq
import json
import math
import re
from bisect import bisect_left, bisect_right, insort
from collections import Counter

import frappe
from frappe import _
from frappe.utils import flt

from atelier import montage, montage_files, studio_production

VERSION = 1
DESIGNS = 300  # a card game is one job of many designs
SHEET_SIZES = {"A5": (148, 210), "A4": (210, 297), "A3": (297, 420), "A3+": (329, 483), "SRA3": (320, 450), "A2": (420, 594)}


def sheet_size(label):
	label = label.strip().upper()
	if label in SHEET_SIZES:
		return SHEET_SIZES[label]
	match = re.fullmatch(r"(\d+(?:[.,]\d+)?)\s*[X×*]\s*(\d+(?:[.,]\d+)?)(?:\s*(MM|CM|مم|سم))?", label)
	if match:
		scale = 1 if match[3] in ("MM", "مم") else 10
		return tuple(float(x.replace(",", ".")) * scale for x in match.groups()[:2])
	return ()


def catalog(company, codes=None):
	from atelier import materials

	store = materials.store_for(company)
	if not store or not frappe.db.has_column("Item", "atelier_family"):
		return {}
	condition = "and i.name in %(codes)s" if codes else ""
	rows = frappe.db.sql(f"""select i.name, i.item_name, i.atelier_family, i.atelier_packs, i.stock_uom,
			u.must_be_whole_number, b.actual_qty, b.reserved_qty
		from `tabItem` i join `tabUOM` u on u.name=i.stock_uom
		left join `tabBin` b on b.item_code=i.name and b.warehouse=%(store)s
		where i.disabled=0 and i.is_stock_item=1 {condition}
		order by i.item_name, i.name""", {"store": store, "codes": tuple(codes or ())}, as_dict=True)
	items = {}
	for row in rows:
		cfg = materials.material_cfg(row.atelier_packs)
		kind = "roll" if row.atelier_family == "roll" and row.stock_uom == "م²" else "sheet"
		if kind == "roll":
			size = (round(cfg["width"] * 1000, 3), round(cfg["length"] * 1000, 3)) if cfg["width"] > 0 else ()
		else:
			size = sheet_size(cfg["size"]) if row.atelier_family in ("count", None, "") and row.must_be_whole_number else ()
		if size:
			item = {"item_code": row.name, "item_name": row.item_name, "kind": kind, "uom": row.stock_uom,
				"group": (kind, cfg["print_grade"].casefold() or cfg["kind"].casefold() or row.name, cfg["gsm"], cfg["color"]),
				"width_mm": size[0], "height_mm": size[1], "grain": cfg["grain"] if kind == "sheet" else "",
				"available": max(0, flt(row.actual_qty) - max(0, flt(row.reserved_qty)))}
			if kind == "roll":
				active = materials.open_roll_length(cfg, flt(row.actual_qty))
				item["closed_rolls"] = cfg["closed"]
				item["roll_id"] = cfg["roll_id"]
				item["open_length_mm"] = round(active * 1000, 3) if active is not None else None
			items[row.name] = item
	return items


def hidden_media(company, shown):
	"""Print materials the studio cannot use, each with the one thing to correct on its card."""
	from atelier import materials

	if not materials.store_for(company) or not frappe.db.has_column("Item", "atelier_family"):
		return []
	out = []
	for row in frappe.db.sql("""select i.name, i.item_name, i.atelier_family, i.atelier_packs, i.stock_uom, u.must_be_whole_number
			from `tabItem` i join `tabUOM` u on u.name=i.stock_uom
			where i.disabled=0 and i.is_stock_item=1 order by i.item_name, i.name""", as_dict=True):
		if row.name in shown:
			continue
		cfg = materials.material_cfg(row.atelier_packs)
		if row.atelier_family == "roll":
			why = (_("وحدته «{0}»، واللفّات تُحسب بالمتر المربع.").format(row.stock_uom) if row.stock_uom != "م²"
				else _("بلا عرض لفّة."))
		elif row.atelier_family in ("count", None, "") and (cfg["size"] or cfg["gsm"] or cfg["kind"] or cfg["print_grade"]):
			why = (_("بلا مقاس ورقة.") if not cfg["size"]
				else _("مقاسه «{0}» غير مفهوم. اكتبه مثل 32×45.").format(cfg["size"]) if not sheet_size(cfg["size"])
				else _("وحدته «{0}» تقبل الكسور، والورق يُعد بالورقة كاملة.").format(row.stock_uom))
		else:
			continue
		out.append({"item_code": row.name, "item_name": row.item_name, "why": why})
	return out


def _invalid():
	frappe.throw(_("المخطط لا يطابق قياس الخامة أو كمية الإنتاج. راجع التوزيع والخامة."))


def _amount(value, low=0, high=1_000_000, *, integer=False):
	return montage._number(value, "قياسات المونتاج", low, high, integer=integer)


def _check_trims(rectangles):
	"""Sweep down the sheet. Active trim intervals may touch but cannot overlap."""
	active, edges = [], []
	for top, bottom, left, right in sorted(rectangles):
		while edges and edges[0][0] <= top + 0.004:
			_, interval = heapq.heappop(edges)
			active.remove(interval)
		index = bisect_left(active, (left,))
		if ((index > 0 and active[index - 1][1] > left + 0.004)
				or (index < len(active) and active[index][0] < right - 0.004)):
			_invalid()
		interval = (left, right)
		insort(active, interval)
		heapq.heappush(edges, (bottom, interval))


def _grip(raw, width, height):
	"""The gripped edge of an offset job, always drawn at the bottom. Jobs saved before this choice name none."""
	grip = studio_production.job_grip(raw)
	if grip is None or (raw.get("execution") or {}).get("tech", raw.get("kind")) != "offset":
		return None, 0, 0
	if grip not in studio_production.GRIPS or (width > height if grip == "short" else width < height):
		_invalid()
	extra = raw["state"]["raqmi"]
	return grip, _amount(extra.get("pn", 0), 0, 1000), _amount(extra.get("bar", 0), 0, 1000)


def layouts(raw):
	"""The different sheets of a job as (pieces, runs). Most jobs have one; "forms" spreads the designs over several."""
	return [(f["pieces"], f["runs"]) for f in raw["forms"]] if raw.get("forms") else [(raw["pieces"], raw.get("runs", 1))]


def _several(raw, width, height):
	"""Each sheet is checked as a layout of its own; the quantities are met by all of them together."""
	forms = raw["forms"]
	if (raw["kind"] not in ("digital", "offset") or not isinstance(forms, list) or not 2 <= len(forms) <= DESIGNS or raw.get("pieces") != []
			or any(not isinstance(f, dict) or set(f) != {"pieces", "runs"} or not isinstance(f["pieces"], list) for f in forms)
			or sum(len(f["pieces"]) for f in forms) > 10000):
		_invalid()
	made = Counter()
	for form in forms:
		primary, _runs, _bottom = _geometry({**raw, **form}, width, height, made=made)
	total = sum(f["runs"] for f in forms)
	if _amount(raw.get("runs"), 1, integer=True) != total:
		_invalid()
	missing = _amount(raw.get("shortfall") or 0, 0, 0.1)
	if any(made[i] < _least(d[2], missing) for i, d in enumerate(raw["designs"])):
		_invalid()
	return primary, total


def _least(qty, missing):
	return math.ceil(round(qty * (1 - missing), 6))


def _geometry(raw, width, height, bands=(), made=None):
	groups = raw.get("designs")
	pieces = raw.get("pieces")
	if not isinstance(groups, list) or not 1 <= len(groups) <= DESIGNS or not isinstance(pieces, list) or not 1 <= len(pieces) <= (30000 if raw.get("kind")=="roll" else 10000):
		_invalid()
	designs = {}
	for group in groups:
		if not isinstance(group, list) or len(group) != 3:
			_invalid()
		w, h, qty = group
		designs[len(designs)] = (_amount(w, 0.001), _amount(h, 0.001), _amount(qty, 1, integer=True))
	counts = Counter()
	trims = []
	bottom = 0
	state = raw.get("state") or {}
	if not isinstance(state, dict) or not isinstance(state.get("margins", {}), dict):
		_invalid()
	left_margin, top_margin, right_margin, bottom_margin = (0, 0, 0, 0)
	if raw.get("execution") or raw.get("roll_feed_version") == 1 or "margins" in state:
		left_margin, top_margin, right_margin, bottom_margin = (_amount(state.get("margins", {}).get(k, 0), 0, 10000)
			for k in ("left", "top", "right", "bottom"))
		if raw["kind"] == "roll":
			bottom_margin = 0  # The engine returns a trimmed height; the feed allowance is below.
	axis = None
	gutter = 0
	if raw.get("kind") == "offset" and (raw.get("execution") or "pinceMm" in state):
		pince = _amount(state.get("pinceMm", 12), 0, 1000)
		held, depth, bar = _grip(raw, width, height)
		if held or width >= height:
			bottom_margin += pince
		else:
			right_margin += pince
		if held and (bottom_margin < depth - 0.004 or top_margin < bar - 0.004):
			_invalid()
		method = state.get("method", "recto")
		if method == "double-pince":
			grip = _amount(state.get("gripMm", 10), 0, 1000)
			if bar:  # both ends are gripped, and the colour bar stands clear of them
				grip = max(grip, depth + bar)
			axis = "height" if held else "width" if width <= height else "height"
			if axis == "width":
				left_margin, right_margin = max(grip, left_margin), max(grip, right_margin)
			else:
				top_margin, bottom_margin = max(grip, top_margin), max(grip, bottom_margin)
		elif method == "bascule":
			axis = "width" if held or width >= height else "height"
			gutter = _amount(state.get("gutterMm", 10), 0, 1000)
	band_starts = [first for first, _last in bands]
	used_bands = set()
	cells = set()
	cfg = state.get("rollBlocks") or {}
	if bands and isinstance(cfg,dict) and cfg.get("enabled") and "columns" in cfg:
		cols = _amount(cfg["columns"],1,20,integer=True)
		gap = _amount(cfg.get("acrossGap",0),0,500)
		span = width-left_margin-right_margin-gap*(cols-1)
		total = _amount(cfg.get("widthMm"),1,span) if cfg.get("widthMode")=="custom" else span
		edges = cfg.get("edges") or [i/cols for i in range(1,cols)]
		if not isinstance(edges,list) or len(edges)!=cols-1:
			_invalid()
		for x in edges:
			_amount(x,0,1)
		edges = [0]+[float(x) for x in edges]+[1]
		inset = _amount(cfg.get("paddingMm",0))+_amount(cfg.get("markOffsetMm",0))
		arrow = _amount(cfg.get("arrowMm", 0), 0, height)
		origin = left_margin+(span-total)/2
		starts = [origin+edges[k]*total+k*gap for k in range(cols)]
		overrides = cfg.get("byBlock") or {}
		if not isinstance(overrides, dict) or len(overrides)>10000:
			_invalid()
		insets = {}
		for key, settings in overrides.items():
			if not isinstance(key,str) or not key.isascii() or not key.isdigit() or len(key)>5 or not isinstance(settings,dict):
				_invalid()
			num = int(key)
			if str(num)!=key or num>=10000 or set(settings)-{"paddingMm","markOffsetMm","intraGapMm"}:
				_invalid()
			_amount(settings.get("intraGapMm",0),0,10000)
			pad = _amount(settings.get("paddingMm",cfg.get("paddingMm",0)))
			if pad < (1 if "arrowMm" in cfg else _amount(cfg.get("markLengthMm",0))):
				_invalid()
			insets[num] = pad + _amount(settings.get("markOffsetMm",cfg.get("markOffsetMm",0)))
		for k in range(cols):
			if total*(edges[k+1]-edges[k])<=2*inset:
				_invalid()
	else:
		cols = 0

	for piece in pieces:
		if not isinstance(piece, list) or len(piece) not in (8, 10):
			_invalid()
		group, x, y, w, h, right, tail, rotated, *extra = piece
		group = _amount(group, 0, len(groups) - 1, integer=True)
		x, y, w, h, right, tail = (_amount(n, -0.001) for n in (x, y, w, h, right, tail))
		dw, dh, _ = designs[group]
		if not isinstance(rotated, bool) or (w, h) != ((dh, dw) if rotated else (dw, dh)):
			_invalid()
		left, top = (_amount(n) for n in (extra or (0, 0)))
		if (min(right, tail) < 0 or x - left < left_margin - 0.004 or y - top < top_margin - 0.004
				or x + w + right > width - right_margin + 0.004 or y + h + tail > height - bottom_margin + 0.004):
			_invalid()
		if bands:
			index = bisect_right(band_starts, y - top + 0.004) - 1
			if index < 0 or y + h + tail > bands[index][1] + 0.004:
				_invalid()
			if cols:
				col = bisect_right(starts,x-left+0.004)-1
				border = insets.get(index*cols+col,inset)
				if (col<0 or x-left<starts[col]+border-0.004 or x+w+right>origin+edges[col+1]*total+col*gap-border+0.004
					or y-top<bands[index][0]+border+arrow-0.004 or y+h+tail>bands[index][1]-border+0.004):
					_invalid()
				cells.add(index*cols+col)
			used_bands.add(index)
		if axis:
			start, end, mid = (x - left, x + w + right, width / 2) if axis == "width" else (y - top, y + h + tail, height / 2)
			if start < mid + gutter - 0.004 and end > mid - gutter + 0.004:
				_invalid()
		bottom = max(bottom, y + h + tail)
		counts[group] += 1
		trims.append((y, y + h, x, x + w))
	if cols and cells!=set(range(raw["block_count"])):
		_invalid()
	_check_trims(trims)
	runs = _amount(raw.get("runs"), 1, integer=True)
	# The workshop may accept printing slightly less than ordered on sheets. The ordered quantity stays as it is.
	missing = _amount(raw.get("shortfall") or 0, 0, 0.1) if raw.get("kind") != "roll" else 0
	if made is not None:  # one sheet of several: the caller adds them up
		made.update({i: n * runs for i, n in counts.items()})
	elif (bands and len(used_bands) != len(bands)) or any(
			counts[i] * runs < _least(shape[2], missing) for i, shape in designs.items()):
		_invalid()
	return designs[0], runs, bottom


def _paper(item, width, height):
	return item and item["kind"] == "sheet" and sorted((width, height)) == sorted((item["width_mm"], item["height_mm"]))


def _sheet_row(item, qty, loss=None, sets=1):
	return {**item, **(studio_production.sheet_draw(qty, loss, sets) if loss else {"need": qty})}


def _roll_feed(raw, width, height):
	"""Recompute the physical feed from placed pieces and the selected block settings."""
	state = raw.get("state")
	if not isinstance(state, dict) or not isinstance(state.get("margins"), dict):
		_invalid()
	lead, trail = (_amount(state["margins"].get(k), 0, 10000) for k in ("top", "bottom"))
	n_blocks = _amount(raw.get("block_count"), 0, 10000, integer=True)
	config = state.get("rollBlocks", {})
	if not isinstance(config, dict) or bool(n_blocks) != (config.get("enabled") is True):
		_invalid()
	feeds = 1
	if n_blocks:
		length = _amount(config.get("lengthMm"), 50)
		separate = config.get("independentFeeds") is True
		gap = lead + trail if separate else _amount(config.get("gapMm"))
		if separate and config.get("minPitch"):
			gap = max(gap, _amount(config.get("gapMm")))
		pitch = length + gap
		columns = _amount(config.get("columns",1),1,20,integer=True)
		rows = (n_blocks+columns-1)//columns
		bands = [(lead+i*pitch,lead+i*pitch+length) for i in range(rows)]
		consumed = bands[-1][1] + trail
		feeds = rows if separate else 1
	else:
		bands = [(lead, height - trail)]
	primary, copies, last_piece = _geometry(raw, width, height, bands)
	if not n_blocks:
		consumed = last_piece + trail
	if copies != 1 or abs(height - consumed) > 0.006:
		_invalid()
	return primary, round(consumed, 3), feeds


def _booklet(raw, width, height, item, cover, loss=None):
	book = raw.get("book")
	if not isinstance(book, dict):
		_invalid()
	w, h = (_amount(book.get(key), 0.001) for key in ("pageWidthMm", "pageHeightMm"))
	copies = _amount(book.get("copies"), 1, integer=True)
	pages = _amount(book.get("pageCount"), 4, 512, integer=True)
	bleed = _amount(book.get("bleedMm"))
	margins = book.get("margins")
	if not isinstance(margins, dict) or book.get("binding") not in ("left", "right"):
		_invalid()
	left, right, top, bottom = (_amount(margins.get(key)) for key in ("left", "right", "top", "bottom"))
	_held, depth, bar = _grip(raw, width, height)
	if bottom < depth - 0.004 or top < bar - 0.004:
		_invalid()
	usable_w, usable_h = width - left - right, height - top - bottom
	spread_w, spread_h = w * 2 + bleed * 2, h + bleed * 2
	if not ((spread_w <= usable_w + 0.002 and spread_h <= usable_h + 0.002)
			or (spread_h <= usable_w + 0.002 and spread_w <= usable_h + 0.002)):
		_invalid()
	per_book = math.ceil(pages / 4)
	sets = studio_production.plate_sets(raw)
	rows = []
	if cover:
		if not _paper(cover, width, height) or cover["item_code"] == item["item_code"] or per_book < 2:
			_invalid()
		per_book -= 1
		rows.append(_sheet_row(cover, copies, loss, sets))
	# every sheet of an offset booklet has its own plates; a digital press is tried once on each paper
	return (w, h, copies), [_sheet_row(item, per_book * copies, loss, sets * (per_book if sets > 1 else 1)), *rows]


def _check_trace(sticker):
	shape = sticker.get("cutShape")
	if shape not in (None, "rect", "ellipse", "trace"):
		_invalid()
	trace = sticker.get("trace")
	if trace is None and shape != "trace":
		return
	if not isinstance(trace, list) or not 3 <= len(trace) <= 6000:
		_invalid()
	opened = False
	segments = 0
	for command in trace:
		if not isinstance(command, list) or not command:
			_invalid()
		op, *coords = command
		if not isinstance(op, str) or len(coords) != {"M": 2, "L": 2, "C": 6, "Z": 0}.get(op):
			_invalid()
		if any(type(v) not in (int, float) or not -4 <= v <= 4 for v in coords):
			_invalid()
		if any(not -0.0001 <= v <= 1.0001 for v in coords[-2:]):
			_invalid()
		if (op == "M") == opened:
			_invalid()
		if op == "Z":
			if not segments:
				_invalid()
			segments = 0
		elif op != "M":
			segments += 1
		opened = op != "Z"
	if opened:
		_invalid()


def _check_print_image(raw):
	import base64
	import io
	from PIL import Image
	state = raw.get("state") or {}
	if not isinstance(state,dict):
		_invalid()
	stickers = state.get("stickers",[])
	if not isinstance(stickers,list):
		_invalid()
	for sticker in stickers:
		if not isinstance(sticker,dict):
			_invalid()
		_check_trace(sticker)
		montage_files.check(sticker)
		master = sticker.get("printMaster")
		if master is not None:
			try:
				if not isinstance(master,str) or not master.startswith("data:application/pdf;base64,") or len(master)>2796300:
					raise ValueError
				content = base64.b64decode(master.split(",",1)[1],validate=True)
				if not content.startswith(b"%PDF-") or b"%%EOF" not in content[-1024:]:
					raise ValueError
			except ValueError:
				frappe.throw(_("راجع أصل الطباعة PDF وحجمه."))
		image = sticker.get("printImage")
		if image is None:
			continue
		try:
			prefix, data = image.split(",",1)
			kind = {"data:image/png;base64":"PNG","data:image/jpeg;base64":"JPEG"}[prefix]
			if len(data)>2800000:
				raise ValueError
			with Image.open(io.BytesIO(base64.b64decode(data,validate=True))) as im:
				if im.format!=kind or im.width*im.height>32000000:
					raise ValueError
				im.verify()
		except (KeyError,ValueError,AttributeError,TypeError,OSError,SyntaxError,Image.DecompressionBombError):
			frappe.throw(_("راجع صورة الطباعة. اختر PNG أو JPEG حتى 2 ميغابايت."))


def plan(raw, company):
	"""Validate the shop's media and derive consumption from the saved production geometry."""
	if not isinstance(raw, dict) or raw.get("studio") != VERSION or len(json.dumps(raw)) > (7_000_000 if raw.get("kind")=="roll" else 2_000_000):
		_invalid()
	kind, code = raw.get("kind"), raw.get("item_code")
	if kind == "roll":
		_check_print_image(raw)
	else:
		for sticker in (raw.get("state") or {}).get("stickers") or [] if isinstance(raw.get("state"), dict) else []:
			if not isinstance(sticker, dict):
				_invalid()
			montage_files.check(sticker)
	cover_code = raw.get("cover_code")
	if ("forms" in raw and kind not in ("digital", "offset")) or kind not in ("roll", "digital", "offset", "booklet") or not isinstance(code, str) or (cover_code and (not isinstance(cover_code, str) or kind != "booklet")):
		_invalid()
	width, height = (_amount(raw.get(key), 0.001) for key in ("sheet_width", "sheet_height"))
	execution, machine = studio_production.execution({**raw, "sheet_width": width, "sheet_height": height}, company)
	supplied = execution and execution["source"] == "supplier"
	if supplied:
		data = raw["execution"]
		supply_w = _amount(data.get("media_width"), 0.001)
		supply_h = _amount(data.get("media_height"), 0.001)
		if kind == "roll":
			if width != supply_w or height > supply_h + 0.002:
				_invalid()
		elif sorted((width, height)) != sorted((supply_w, supply_h)):
			_invalid()
		if code or cover_code:
			_invalid()
		items = {}
		item = {"item_name": _("خامة المورد"), "item_code": "", "kind": "roll" if kind == "roll" else "sheet",
			"width_mm": supply_w, "height_mm": supply_h, "uom": "م²" if kind == "roll" else "ورقة"}
	else:
		if not code:
			_invalid()
		items = catalog(company, [code, cover_code] if cover_code else [code])
		item = items.get(code)
		if not item or (cover_code and cover_code not in items):
			frappe.throw(_("اختر خامة نشطة من المخزون لها مقاس محدد."))
	length = None
	feeds = None
	# Plans approved before losses were counted name none, and keep the quantities they had.
	loss = None if supplied or "loss" not in raw else studio_production.clean_loss(raw["loss"], kind == "roll")
	ends = loss["start"] + loss["end"] if loss and kind == "roll" else 0
	if kind == "roll":
		machine = machine or montage._machine(company)
		if item["kind"] != "roll" or width != item["width_mm"] or ("width_mm" in machine and width > machine["width_mm"]):
			_invalid()
		if raw.get("roll_feed_version") == 1:
			primary, length, feeds = _roll_feed(raw, width, height)
			if item["height_mm"] and length + ends > item["height_mm"] + 0.006:
				frappe.throw(_("الطول المطلوب يتجاوز طول اللفّة المحددة. راجع الخامة."))
		else:
			primary, runs, bottom = _geometry(raw, width, height)
			block_end = _amount(raw.get("block_end") or 0, 0, height)
			end = block_end or min(height, bottom + _amount(raw.get("tail") or 0))
			if end + 0.002 < bottom or (item["height_mm"] and end + ends > item["height_mm"] + 0.002):
				_invalid()
			length = end * runs
		area = width * length / 1_000_000
		row = studio_production.roll_draw(area, width, loss) if loss else {"draw": round(area, 9)}
		rows = [{**item, "need": math.ceil(round(row["draw"] * 1000, 8)) / 1000, **row}]
	else:
		if not _paper(item, width, height):
			_invalid()
		machine = machine or {"name": str(raw.get("machine") or "")[:100]}
		if kind == "booklet":
			primary, rows = _booklet(raw, width, height, item, items.get(cover_code), loss)
		else:
			primary, runs = _several(raw, width, height) if "forms" in raw else _geometry(raw, width, height)[:2]
			rows = [_sheet_row(item, runs, loss, studio_production.job_sets(raw))]
	w, h, qty = primary
	if kind == "roll" and raw.get("roll_design_version") == 2 and all(
		d[0] == w and d[1] == h for d in raw["designs"]
	):
		qty = sum(int(d[2]) for d in raw["designs"])
	if kind in ("digital", "offset") and raw.get("sum_designs"):  # plans approved before this keep the quantity they were sold at
		qty = sum(int(d[2]) for d in raw["designs"])
	fee = None
	if execution and execution["mode"] == "outside":
		pieces = qty if kind == "booklet" else sum(g[2] for g in raw["designs"])
		sheets = sum(row["loss"]["good"] if "loss" in row else row["need"] for row in rows) if kind != "roll" else 0  # printed sheets
		area = area if kind == "roll" else sheets * width * height / 1e6
		fee = studio_production.supplier_fee(execution, pieces, sheets, area)
	return {"input": raw, **({"execution": execution, "supplier_fee": fee} if execution else {}), "kind": kind, "item_name": item["item_name"], "machine": machine,
		"width_mm": w, "height_mm": h, "qty": qty, "length_mm": length, "feed_count": feeds,
		**({"ends_mm": ends} if ends else {}),
		**({"cut_m": montage_files.cut_metres(raw)} if kind != "booklet" else {}),
		"consumed_m2": rows[0].get("draw"), "stock": [
			{k: v for k, v in row.items() if k not in ("available", "grain")} for row in rows if not supplied]}


def purchase(plan, company):
	from atelier.stock_cost import stock_rates

	prices = []
	for row in plan["stock"]:
		last = montage._purchase(row["item_code"], company)
		# a roll entered by a stock count has no purchase invoice: its value in the store is its price
		rate = flt(last.rate) if last else stock_rates(company, [row["item_code"]]).get(row["item_code"])
		lost = row.get("loss") or {}
		prices.append({"lost": round(flt(rate) * (lost.get("setup", 0) + lost.get("spoil", 0)), 2),
			"item_code": row["item_code"], "date": str(last.posting_date) if last else None,
			"rate": rate,
			"cost": round(rate * row.get("draw", row["need"]), 2) if rate is not None else None})
	return prices


def line_designs(plan, qty):
	"""[(name, quantity)] of a line that sells several designs together, only when they add up to the quantity on it."""
	raw = (plan or {}).get("input") or {}
	designs = raw.get("designs") or []
	if not raw.get("studio") or plan.get("kind") == "booklet" or len(designs) < 2:
		return []
	state = raw.get("state") if isinstance(raw.get("state"), dict) else {}
	stickers = state.get("stickers") if isinstance(state.get("stickers"), list) else []
	names = [str((stickers[i] if i < len(stickers) and isinstance(stickers[i], dict) else {}).get("name") or "").strip()[:80] for i in range(len(designs))]
	made = [0] * len(designs)
	for pieces, runs in layouts(raw):
		for piece in pieces:
			made[piece[0]] += int(runs)
	for counts in ([int(d[2]) for d in designs], made):  # a roll may be sold with the pieces that fill its last row
		if sum(counts) == flt(qty):
			return list(zip(names, counts, strict=True))
	return []


def fits_line(plan, line):
	from atelier.simple import units

	unit = next((u for u in units() if u["name"] == line.get("atelier_unit")), None)
	if not unit or (line.get("atelier_material") or "") != plan["input"]["item_code"]:
		return False
	if plan["kind"] != "roll":
		return unit["calc"] == "count" and flt(line.get("qty")) == plan["qty"]
	if unit["calc"] == "count":
		raw = plan.get("input") or {}
		capacity = plan["qty"]
		if raw.get("studio") and raw.get("pieces") and raw.get("designs") and all(
			d[:2] == raw["designs"][0][:2] for d in raw["designs"]
		):
			capacity = len(raw["pieces"]) * raw["runs"]
		return (0 < flt(line.get("qty")) <= capacity
			and flt(line.get("atelier_width")) == plan["width_mm"]
			and flt(line.get("atelier_height")) == plan["height_mm"])
	scale = 10 if unit.get("scale") == "cm" else 1000
	return (unit["calc"] == "area" and flt(line.get("atelier_pieces")) == plan["qty"]
		and round(flt(line.get("atelier_width")) * scale, 3) == plan["width_mm"]
		and round(flt(line.get("atelier_height")) * scale, 3) == plan["height_mm"])


def stock_valid(row, current):
	return current and all(row[key] == current[key] for key in ("kind", "width_mm", "uom")) and (
		row["kind"] == "roll" or row["height_mm"] == current["height_mm"])


def stock_fits_plan(plan, row, current, company):
	setup = plan.get("execution")
	if setup and setup["mode"] == "inside":
		press = next((p for p in studio_production.presses(company) if p["id"] == setup["press"] and p["kind"] == setup["tech"]), None)
		if not press or not studio_production.accepts(press, current["width_mm"], current["height_mm"], studio_production.job_grip(plan["input"])):
			return False
	if plan["kind"] != "roll":
		return True
	if not setup and row["width_mm"] > montage._machine(company)["width_mm"]:
		return False
	return not current["height_mm"] or plan["length_mm"] / plan["input"]["runs"] + plan.get("ends_mm", 0) <= current["height_mm"] + 0.002
