"""Jinja helpers for the Arabic print formats (templates/print/atelier_doc.html)."""

import frappe
from frappe.utils import flt, formatdate, get_url

TITLES = {"Quotation": "عرض سعر", "Sales Order": "بون طلب", "Delivery Note": "بون تسليم",
	"Sales Invoice": "فاتورة", "Payment Entry": "وصل دفع", "Statement": "كشف حساب", "Journal Entry": "قيد"}

ONES = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة",
	"أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"]
TENS = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"]
HUNDREDS = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"]
# (one, two, 3–10 plural, 11+ singular)
SCALES = [("", "", "", ""), ("ألف", "ألفان", "آلاف", "ألف"), ("مليون", "مليونان", "ملايين", "مليون"),
	("مليار", "ملياران", "مليارات", "مليار")]


def _below_1000(n):
	parts = []
	if n >= 100:
		parts.append(HUNDREDS[n // 100])
		n %= 100
	if n >= 20:
		parts.append(f"{ONES[n % 10]} و{TENS[n // 10]}" if n % 10 else TENS[n // 10])
	elif n:
		parts.append(ONES[n])
	return " و".join(parts)


def number_words(n):
	n = int(n)
	if n == 0:
		return "صفر"
	groups, i = [], 0
	while n:
		n, g = divmod(n, 1000)
		if g:
			one, two, plural, single = SCALES[i]
			if i == 0:
				groups.append(_below_1000(g))
			elif g == 1:
				groups.append(one)
			elif g == 2:
				groups.append(two)
			elif 3 <= g <= 10:
				groups.append(f"{_below_1000(g)} {plural}")
			else:
				groups.append(f"{_below_1000(g)} {single}")
		i += 1
	return " و".join(reversed(groups))


def tafqit(amount, lang="ar"):
	"""28000.5 → «ثمانية وعشرون ألف دينار جزائري وخمسون سنتيمًا» (wording used on Algerian invoices)."""
	amount = abs(round(flt(amount), 2))  # a credit note's total is negative; its title already says what it is
	if lang == "fr":
		return _tafqit_fr(amount)
	dinars, cents = int(amount), int(round((amount - int(amount)) * 100))
	text = f"{number_words(dinars)} دينار جزائري"
	if cents:
		text += f" و{number_words(cents)} سنتيم"
	return text + " لا غير"


# wkhtmltopdf's fonts have no glyphs for the Unicode isolate marks used in the app, so numbers are
# wrapped in a left-to-right span instead (the template's .num class).
def _tafqit_fr(amount):
	"""28000.5 → «vingt-huit mille dinars algériens et cinquante centimes» (Arrêtée la présente facture à la somme de…)."""
	from num2words import num2words

	dinars, cents = int(amount), int(round((amount - int(amount)) * 100))
	text = f"{num2words(dinars, lang='fr')} dinar{'s' if dinars > 1 else ''} algérien{'s' if dinars > 1 else ''}"
	if cents:
		text += f" et {num2words(cents, lang='fr')} centime{'s' if cents > 1 else ''}"
	return text


def dz_money(value, lang="ar"):
	"""28,000.00 دج — or 28 000,00 DA on a French document."""
	if lang == "fr":
		return '<span class="num">' + f"{flt(value):,.2f}".replace(",", "\u202f").replace(".", ",") + "</span> DA"
	return f'<span class="num">{flt(value):,.2f}</span> دج'


def dz_qty(value, lang="ar"):
	v = flt(value)
	text = f"{v:,.0f}" if v == int(v) else f"{v:,.3f}".rstrip("0").rstrip(".")
	if lang == "fr":
		text = text.replace(",", "\u202f").replace(".", ",")
	return f'<span class="num">{text}</span>'


def _address(doctype, name):
	addr = frappe.get_all("Dynamic Link", {"link_doctype": doctype, "link_name": name, "parenttype": "Address"}, pluck="parent", limit=1)
	if not addr:
		return ""
	a = frappe.db.get_value("Address", addr[0], ["address_line1", "city"], as_dict=True)
	return "، ".join(x for x in (a.address_line1, a.city if a.city != "—" else None) if x)


# every word printed on a document, in both languages (French for administrations and companies that ask for it)
WORDS = {
	"ar": {"demo": "وثيقة تجريبية — الأسماء والأرقام وهمية", "phone": "الهاتف", "no": "رقم", "against": "مقابل الفاتورة", "date": "التاريخ",
		"due": "تاريخ الاستحقاق", "devis_band": "عرض سعر — DEVIS", "devis_note": "عرض مقترح للعميل، وليس فاتورة ولا إثبات دفع",
		"pf_band": "فاتورة شكلية — PRO FORMA", "pf_note": "وثيقة لتحضير الدفع فقط، ليست فاتورة نهائية ولا إثبات دفع",
		"received_from": "استلمنا من", "customer": "العميل", "subject": "الموضوع", "valid": "صالح حتى", "pickup": "موعد الاستلام",
		"later": "يُحدَّد لاحقًا", "ask": "للاستفسار", "received": "المبلغ المقبوض", "method": "طريقة الدفع", "for_invoice": "عن الفاتورة",
		"for_order": "عن الطلب", "advance_left": "تسبيق يبقى رصيدًا للعميل", "in_words": "المبلغ بالحروف", "desc": "البيان", "qty": "الكمية",
		"unit": "الوحدة", "rate": "سعر الوحدة", "amount": "المبلغ", "waiting": "بانتظار التسعير", "total": "المجموع", "discount": "الخصم",
		"grand": "الإجمالي", "grand_part": "إجمالي البنود المسعّرة", "paid": "المدفوع", "left": "الباقي", "advance": "التسبيق المخصوم",
		"credit": "رصيد للعميل عندنا", "to_pay": "الباقي للدفع", "incomplete": "الإجمالي النهائي لم يكتمل: {0} بند بانتظار التسعير.",
		"stop_invoice": "أُوقفت هذه الفاتورة على مبلغ", "stop_credit": "أُوقفت هذه الفاتورة الدائنة على مبلغ", "pay_info": "معلومات الدفع",
		"sign_receiver": "توقيع المستلم", "sign_quote": "موافقة العميل وتوقيعه", "sign_customer": "توقيع العميل", "stamp": "الختم والتوقيع",
		"modes": {"Cash": "نقدًا", "Wire Transfer": "تحويل بنكي", "Cheque": "صك"}, "units": {"Nos": "قطعة", "Feuille": "ورقة"}},
	"fr": {"demo": "Document de démonstration — noms et chiffres fictifs", "phone": "Tél", "no": "N°", "against": "Sur la facture", "date": "Date",
		"due": "Échéance", "devis_band": "DEVIS", "devis_note": "Proposition au client — ni facture ni preuve de paiement",
		"pf_band": "FACTURE PRO FORMA", "pf_note": "Document préparatoire au paiement — ni facture définitive ni preuve de paiement",
		"received_from": "Reçu de", "customer": "Client", "subject": "Objet", "valid": "Valable jusqu'au", "pickup": "Date de retrait",
		"later": "À préciser", "ask": "Renseignements", "received": "Montant reçu", "method": "Mode de paiement", "for_invoice": "Facture",
		"for_order": "Commande", "advance_left": "Avance restant au crédit du client", "in_words": "Montant en lettres", "desc": "Désignation",
		"qty": "Qté", "unit": "Unité", "rate": "Prix unitaire", "amount": "Montant", "waiting": "Prix à définir", "total": "Total",
		"discount": "Remise", "grand": "Total", "grand_part": "Total des lignes chiffrées", "paid": "Payé", "left": "Reste",
		"advance": "Avance déduite", "credit": "Crédit du client", "to_pay": "Net à payer", "incomplete": "Total incomplet : {0} ligne(s) sans prix.",
		"stop_invoice": "Arrêtée la présente facture à la somme de", "stop_credit": "Arrêté le présent avoir à la somme de",
		"pay_info": "Informations de paiement", "sign_receiver": "Signature du réceptionnaire", "sign_quote": "Bon pour accord — signature du client",
		"sign_customer": "Signature du client", "stamp": "Cachet et signature",
		"modes": {"Cash": "Espèces", "Wire Transfer": "Virement", "Cheque": "Chèque", "CCP": "CCP", "BaridiMob": "BaridiMob"},
		"units": {"Nos": "pièce", "Feuille": "feuille", "قطعة": "pièce", "ورقة": "feuille", "م²": "m²", "متر": "m", "ساعة": "heure", "خدمة": "forfait", "تصميم كامل": "forfait", "رزمة": "rame", "لفّة": "rouleau"}},
}
TITLES_FR = {"Quotation": "Devis", "Sales Order": "Bon de commande", "Delivery Note": "Bon de livraison", "Sales Invoice": "Facture",
	"Payment Entry": "Reçu de paiement", "Statement": "Relevé de compte", "Journal Entry": "Écriture"}


def doc_lang(doc=None):
	"""Default to French and honor an explicit language for the current request."""
	asked = frappe.form_dict.get("lang") if getattr(frappe.local, "form_dict", None) else None
	return asked if asked in WORDS else "fr"


def item_name(row, lang):
	"""A service's French name when the document is in French and one was given in the price list."""
	if lang == "fr" and row.get("item_code") and frappe.db.has_column("Item", "atelier_name_fr"):
		return frappe.db.get_value("Item", row.item_code, "atelier_name_fr") or row.item_name
	return row.item_name


def print_context(doc):
	company = frappe.get_cached_doc("Company", doc.company)
	party = {"Payment Entry": doc.get("party"), "Quotation": doc.get("party_name")}.get(doc.doctype) or doc.get("customer")
	customer = frappe.db.get_value("Customer", party, ["customer_name", "customer_type", "mobile_no", "tax_id", "atelier_rc", "atelier_nis", "atelier_ai"], as_dict=True) or {}
	from atelier.simple import doc_settings, workshop_profile
	prof, docs = workshop_profile(), doc_settings()
	from atelier.logo import brand
	logo = brand(dict(prof,logo=prof.get("logo") or company.company_logo))
	address = "، ".join(x for x in (prof.get("address"), prof.get("city")) if x) or _address("Company", company.name)
	lang = doc_lang(doc)
	fr = lang == "fr"
	return {
		"lang": lang, "t": WORDS[lang],
		"title": ("Facture pro forma" if fr else "فاتورة شكلية Pro forma") if doc.get("atelier_kind") == "proforma"
			else ("Avoir" if fr else "فاتورة دائنة (Avoir)") if doc.doctype == "Sales Invoice" and doc.get("is_return")
			else (TITLES_FR if fr else TITLES).get(doc.doctype, doc.doctype),
		"against": (doc.get("atelier_waiver_invoice") or doc.get("return_against")) if doc.get("is_return") else None,
		"show_description": _show_description(),
		"designs": _designs(doc, lang),
		"date": formatdate(doc.get("posting_date") or doc.get("transaction_date"), "dd/MM/yyyy"),
		# the demo banner only while the workshop has not given its own name in Settings → بيانات المطبعة
		"is_demo": ("DÉMO" in company.name or "Démo" in company.name or "تجريبي" in company.name)
			and (prof.get("name_ar") or "") in ("", "مطبعة الرؤية", company.company_name),
		"number": (doc.name.rsplit("-", 1)[-1].lstrip("0") or doc.name) if "-" in doc.name else doc.name,
		"company": {"name": (prof.get("name_fr") if fr else None) or prof.get("name_ar") or company.company_name,
			"name_fr": None if fr else prof.get("name_fr"),
			"phone": " · ".join(x for x in (prof.get("phone") or company.phone_no, prof.get("phone2")) if x),
			"email": prof.get("email") or company.email, "tax_id": prof.get("nif") or company.tax_id,
			"rc": prof.get("rc"), "nis": prof.get("nis"), "ai": prof.get("ai"), "rib": prof.get("rib"),
			**logo, "address": address},
		"footer": docs.get("footer"),
		"customer": {"name": customer.get("customer_name") or party, "phone": customer.get("mobile_no"),
			"tax_id": customer.get("tax_id") if customer.get("customer_type") == "Company" else None,
			**({"rc": customer.get("atelier_rc"), "nis": customer.get("atelier_nis"), "ai": customer.get("atelier_ai")} if customer.get("customer_type") == "Company" else {}),
			"address": _address("Customer", party)},
		"font_url": get_url("/assets/atelier/atelier/fonts/cairo.css"),  # bundled: prints the same without internet
	}


SHOWN_DESIGNS = 12  # more than this are told as groups of one quantity, so that a card game does not fill the page


def _plans(doc):
	"""{row: (plan, pieces sold)} of the lines that a montage was approved for."""
	from atelier.montage import read_plan

	if doc.doctype == "Quotation" and doc.get("atelier_offer"):
		lines = (frappe.parse_json(doc.atelier_offer) or {}).get("lines") or []
		return {i.name: (line["montage"], flt(line.get("pieces")) or flt(i.qty))
			for i, line in zip(doc.get("items"), lines, strict=False) if isinstance(line.get("montage"), dict)}
	if not frappe.db.has_column("Sales Order Item", "atelier_montage"):
		return {}
	fields = ["name", "idx", "qty", "atelier_pieces", "description", "atelier_montage"]
	if doc.doctype == "Sales Order":
		pairs = [(i, i) for i in doc.get("items")]
	elif doc.doctype == "Quotation" and doc.get("atelier_order"):
		rows = {r.idx: r for r in frappe.get_all("Sales Order Item", filters={"parent": doc.atelier_order}, fields=fields)}
		pairs = [(i, rows[i.idx]) for i in doc.get("items") if i.idx in rows and rows[i.idx].description == i.description]
	else:
		links = {i.name: i.get("so_detail") for i in doc.get("items") or [] if i.get("so_detail")}
		rows = {r.name: r for r in frappe.get_all("Sales Order Item", filters={"name": ["in", list(links.values())]}, fields=fields)} if links else {}
		pairs = [(i, rows[links[i.name]]) for i in doc.get("items") or [] if links.get(i.name) in rows]
	# a part of the order delivered or billed says nothing of which designs are in it
	return {i.name: (read_plan(row.get("atelier_montage")), flt(row.get("atelier_pieces")) or flt(row.qty)) for i, row in pairs
		if row.get("atelier_montage") and abs(flt(i.qty)) == flt(row.qty)}


def designs_text(designs, lang="ar"):
	"""What a line of several designs is made of, as one short paragraph of HTML."""
	if not designs:
		return ""
	fr, n = lang == "fr", len(designs)
	count = lambda q: '<bdi dir="ltr" class="num">%s</bdi>' % f"{int(q):,}".replace(",", "\u202f" if fr else ",")
	if n <= SHOWN_DESIGNS:
		return " · ".join('<span style="display:inline-block"><bdi>%s</bdi>: %s</span>' % (frappe.utils.escape_html(name) or ("Modèle %d" % k if fr else "تصميم %d" % k), count(qty)) for k, (name, qty) in enumerate(designs, 1))
	groups = {}
	for _name, qty in designs:
		groups[qty] = groups.get(qty, 0) + 1
	rows = [("%d × %s" if fr else "%d بكمية %s") % (k, count(qty)) for qty, k in sorted(groups.items())]
	many = "%d modèles" % n if fr else "%d %s" % (n, "تصاميم" if 3 <= n % 100 <= 10 else "تصميمًا")
	return many + (" : " if fr else ": ") + " · ".join(rows)


def _designs(doc, lang):
	from atelier.studio import line_designs

	if doc.doctype not in ("Quotation", "Sales Order", "Delivery Note", "Sales Invoice"):
		return {}
	return {name: text for name, (plan, qty) in _plans(doc).items() if (text := designs_text(line_designs(plan, qty), lang))}


def _show_description():
	from atelier import simple

	return simple.doc_settings().get("show_description", 1)


@frappe.whitelist()
def trade_preview(doctype, name):
	from atelier import api
	from frappe.www.printview import get_print_format_doc, get_print_style, get_rendered_template
	from werkzeug.wrappers import Response

	if doctype not in ("Sales Order", "Quotation", "Sales Invoice", "Delivery Note", "Payment Entry"):
		frappe.throw("نوع مستند غير صالح", frappe.PermissionError)
	if doctype not in ("Sales Order", "Quotation"):
		from atelier.simple import app_role
		if app_role() != "manager":
			raise frappe.PermissionError
	doc = frappe.get_doc(doctype, name)
	doc.check_permission("read")
	doc.check_permission("print")
	if doc.company != api._company() or doc.docstatus == 2:
		frappe.throw("المستند غير متاح", frappe.PermissionError)
	fmt = get_print_format_doc(f"{api.PRINT_FORMAT} — {doctype}", doc.meta)
	html = get_rendered_template(doc, fmt, meta=doc.meta, no_letterhead=True)
	page = '<!doctype html><meta charset="utf-8"><style>' + get_print_style(print_format=fmt) + '</style>' + html
	return Response(page, content_type="text/html; charset=utf-8", headers={
		"Cache-Control": "private, no-store", "Content-Security-Policy": "script-src 'none'; object-src 'none'; base-uri 'none'"})


@frappe.whitelist()
def pdf(doctype, name, format=None, no_letterhead=1):
	"""The PDF of a document; when the PDF engine fails (e.g. it cannot reach the site's address), an Arabic page
	instead of a server error, with a print view that the browser itself can print."""
	import html
	from urllib.parse import urlencode

	from frappe.utils.print_format import download_pdf

	from atelier.guard import SALES_PAPERS
	from atelier.simple import app_role, no_worker

	no_worker()
	if app_role() != "manager" and doctype not in SALES_PAPERS:
		raise frappe.PermissionError

	try:
		download_pdf(doctype, name, format=format, no_letterhead=no_letterhead)
		return
	except Exception:
		frappe.log_error(title="Atelier PDF")
		frappe.clear_messages()
	params = {"doctype": doctype, "name": name, "no_letterhead": 1, "trigger_print": 1}
	if format:
		params["format"] = format
	if frappe.form_dict.get("lang") in WORDS:
		params["lang"] = frappe.form_dict.lang
	view = "/printview?" + urlencode(params)
	page = f"""<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تعذّر إنشاء PDF</title>
<style>body{{font-family:Cairo,Tahoma,sans-serif;background:#F5F6F8;color:#17202A;display:grid;place-items:center;min-height:90vh;margin:0}}
main{{background:#fff;border:1px solid #E4E7EC;border-radius:12px;padding:28px;max-width:460px;text-align:center}}
a{{display:inline-block;margin:6px;padding:9px 16px;border-radius:8px;text-decoration:none;font-weight:700}}
.p{{background:#4F35D2;color:#fff}}.s{{border:1px solid #D0D5DD;color:#17202A}}p{{color:#475467;line-height:1.8}}</style></head>
<body><main><h1 style="font-size:20px;margin:0 0 8px">تعذّر إنشاء ملف PDF الآن</h1>
<p>المستند {html.escape(name)} محفوظ. يمكنك طباعته من المتصفح مباشرة، أو المحاولة لاحقًا. سُجّل الخطأ ليراجعه المسؤول.</p>
<a class="p" href="{html.escape(view)}">طباعة من المتصفح</a><a class="s" href="javascript:history.back()">العودة</a></main></body></html>"""
	frappe.local.response.type = "binary"
	frappe.local.response.filecontent = page.encode()
	frappe.local.response.filename = "error.html"
	frappe.local.response.display_content_as = "inline"


def custom_fields():
	"""The customer's document language, and a service's French name for French documents."""
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({
		"Customer": [{"fieldname": "atelier_doc_lang", "label": "لغة الوثائق", "fieldtype": "Select", "options": "ar\nfr", "default": "fr",
			"insert_after": "atelier_tva_exempt", "module": "Atelier"}],
		"Item": [{"fieldname": "atelier_name_fr", "label": "الاسم بالفرنسية", "fieldtype": "Data", "insert_after": "item_name", "module": "Atelier"}],
	}, update=True)


@frappe.whitelist(methods=["POST"])
def set_item_name_fr(item_code, name=""):
	"""The service's name on French documents (empty = the Arabic name is used)."""
	frappe.has_permission("Item", "write", item_code, throw=True)
	frappe.db.set_value("Item", item_code, "atelier_name_fr", (name or "").strip()[:140])
	return (name or "").strip()[:140]
