"""Convert single-artboard logos. Never publish the source PDF or Illustrator data."""
from io import BytesIO
from pathlib import Path
import ctypes
import secrets

import frappe


def _paths(page):
	"""Rebuild simple outlined artwork using only numbers and fixed SVG commands."""
	import pypdfium2.raw as pdf

	left, bottom, right, top = page.get_bbox()
	if page.get_rotation() or pdf.FPDFPage_GetAnnotCount(page):
		return
	width, height = right - left, top - bottom
	parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
		f'<g transform="matrix(1 0 0 -1 {-left} {top})">']
	count = 0
	for obj in page.get_objects():
		if obj.type != pdf.FPDF_PAGEOBJ_PATH or pdf.FPDFPageObj_HasTransparency(obj):
			return
		clip = pdf.FPDFPageObj_GetClipPath(obj)
		if clip and pdf.FPDFClipPath_CountPaths(clip) > 0:
			return
		mode, stroke = ctypes.c_int(), ctypes.c_int()
		if not pdf.FPDFPath_GetDrawMode(obj, mode, stroke) or stroke.value or mode.value not in (1, 2):
			return
		rgba = [ctypes.c_uint() for _ in range(4)]
		if not pdf.FPDFPageObj_GetFillColor(obj, *rgba) or rgba[3].value != 255:
			return
		color = "".join(f"{v.value:02x}" for v in rgba[:3])
		rule = "evenodd" if mode.value == 1 else "nonzero"
		matrix = " ".join(str(v) for v in obj.get_matrix().get())
		segments = pdf.FPDFPath_CountSegments(obj)
		count += segments
		if segments <= 0 or count > 50000:
			return
		path, curve = [], 0
		for i in range(segments):
			seg = pdf.FPDFPath_GetPathSegment(obj, i)
			x, y = ctypes.c_float(), ctypes.c_float()
			if not seg or not pdf.FPDFPathSegment_GetPoint(seg, x, y):
				return
			op = {0: "L", 1: "C", 2: "M"}.get(pdf.FPDFPathSegment_GetType(seg))
			if not op or (curve and op != "C"):
				return
			path.append(f"{op if not curve else ' '}{x.value} {y.value}")
			curve = (curve + 1) % 3 if op == "C" else 0
			if pdf.FPDFPathSegment_GetClose(seg):
				path.append("Z")
		if curve:
			return
		parts.append(f'<path transform="matrix({matrix})" fill="#{color}" fill-rule="{rule}" d="{"".join(path)}"/>')
	if count:
		return ("".join(parts) + "</g></svg>").encode()


def convert(data):
	import pypdfium2 as pdf

	if not data.startswith(b"%PDF-"):
		frappe.throw("احفظ ملف AI مع تفعيل Create PDF Compatible File أو صدّره بصيغة PDF.")
	with pdf.PdfDocument(data) as doc:
		if len(doc) != 1:
			frappe.throw("اختر ملف شعار بصفحة واحدة فقط.")
		page = doc[0]
		w, h = page.get_size()
		if not (1 <= min(w, h) <= max(w, h) <= 20000 and max(w, h) / min(w, h) <= 30):
			frappe.throw("أبعاد صفحة الشعار غير مناسبة.")
		svg = _paths(page)
		if svg and len(svg) <= 2000000:
			return "svg", svg
		# Preserve text, gradients, clipping masks and raster art without JPEG recompression.
		bitmap = page.render(scale=1800 / max(w, h), fill_color=(255, 255, 255, 0))
		try:
			image = bitmap.to_pil()
			if not image.getbbox():
				frappe.throw("صفحة الشعار فارغة.")
			out = BytesIO()
			image.save(out, format="PNG")
			return "png", out.getvalue()
		finally:
			bitmap.close()


@frappe.whitelist(methods=["POST"])
def upload():
	from atelier.simple import _manager_only
	from atelier.api import _company
	from frappe.utils.file_manager import save_file

	_manager_only()
	f = frappe.request.files.get("file")
	if not f or Path(f.filename).suffix.lower() not in (".ai", ".pdf"):
		frappe.throw("اختر شعار PDF أو AI.")
	data = f.stream.read(10 * 1024 * 1024 + 1)
	if len(data) > 10 * 1024 * 1024:
		frappe.throw("الحد الأقصى لحجم ملف الشعار 10 ميغابايت.")
	try:
		ext, content = convert(data)
	except frappe.ValidationError:
		raise
	except Exception:
		frappe.log_error(title="Atelier logo conversion")
		frappe.throw("تعذّرت قراءة الشعار. صدّره كملف PDF غير محمي بصفحة واحدة.")
	file = save_file(f"logo-{secrets.token_hex(8)}.{ext}", content, "Company", _company(), is_private=0)
	return {"file_url": file.file_url, "vector": ext == "svg"}
