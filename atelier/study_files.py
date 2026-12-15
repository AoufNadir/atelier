"""Inspect design metadata in memory. Never render embedded content."""
import io
import math
import re


def dimensions(raw, dpi=None):
	if not raw or len(raw) > 5 * 1024 * 1024:
		raise ValueError
	stream = io.BytesIO(raw)
	info = {}
	if raw.startswith(b"%PDF-"):
		from pypdf import PdfReader
		doc = PdfReader(stream, strict=True)
		if doc.is_encrypted:
			raise ValueError
		page = doc.pages[0]
		box = page.trimbox
		unit = float(page.get("/UserUnit", 1)) * 25.4 / 72
		w, h = float(box.width)*unit, float(box.height)*unit
		if page.rotation % 180:
			w, h = h, w
		info.update(kind="PDF", pages=len(doc.pages))
	elif raw.lstrip().startswith(b"<"):
		from xml.etree import ElementTree

		text = raw.decode("utf-8-sig")
		if "<!" in text.upper():
			raise ValueError
		root = ElementTree.fromstring(text)
		if root.tag.split("}")[-1] != "svg":
			raise ValueError
		def mm(key):
			match = re.fullmatch(r"([0-9.]+)(mm|cm|in|pt|px)?", root.get(key, "").strip())
			if not match:
				raise ValueError
			return float(match[1]) * {"mm": 1, "cm": 10, "in": 25.4, "pt": 25.4/72, "px": 25.4/96, None: 25.4/96}[match[2]]
		w, h = mm("width"), mm("height")
		info.update(kind="SVG")
	else:
		from PIL import Image

		with Image.open(stream, formats=["JPEG", "TIFF", "PNG"]) as image:
			x, y = image.size
			resolution = image.info.get("dpi")
			if image.format == "TIFF" and (282 not in image.tag_v2 or 283 not in image.tag_v2):
				resolution = None
			if image.getexif().get(274, 1) in (5, 6, 7, 8):
				x, y = y, x
				if resolution:
					resolution = resolution[::-1]
			info.update(kind=image.format, pixels=[x, y])
			if not resolution and not dpi:
				return info
			a, b = (float(dpi), float(dpi)) if dpi else map(float, resolution)
			if not (1 <= a <= 100000 and 1 <= b <= 100000):
				raise ValueError
			info.update(dpi=[round(a, 2), round(b, 2)])
			w, h = x*25.4/a, y*25.4/b
	if not all(math.isfinite(v) and 0.001 <= v <= 100000 for v in (w, h)):
		raise ValueError
	return {**info, "width": round(w, 3), "height": round(h, 3)}
