"""Jinja helpers for the Arabic print formats (templates/print/atelier_doc.html)."""

import re

import frappe
from frappe.utils import flt, formatdate, get_url

TITLES = {"Quotation": "عرض سعر", "Sales Order": "بون طلب", "Delivery Note": "بون تسليم",
	"Sales Invoice": "فاتورة", "Payment Entry": "وصل دفع", "Purchase Order": "أمر شراء", "Statement": "كشف حساب", "Journal Entry": "قيد"}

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


def dz_money(value, lang="ar", places=2):
	"""28,000.00 دج — or 28 000,00 DA on a French document."""
	if lang == "fr":
		return '<span class="num">' + f"{flt(value):,.{places}f}".replace(",", "\u202f").replace(".", ",") + "</span> DA"
	return f'<span class="num">{flt(value):,.{places}f}</span> دج'


def _split(part, words, lang):
	"""The additions that have their own row on the paper, in its words. A unit price that does not fall on a cent says so."""
	if not part:
		return None
	qty = part["amount"] / part["rate"]
	places = 2 if abs(round(part["rate"], 2) * qty - part["amount"]) < 0.005 else 4
	units = {"perimeter": "متر", "step": "قطعة", "piece": "قطعة", "hour": "ساعة"}
	return {"amount": part["amount"], "rate": dz_money(part["rate"], lang, places), "names": ("، " if lang == "ar" else ", ").join(part["names"]),
		"rows": [{**r, "unit": words["units"].get(units.get(r["by"]), units.get(r["by"])) if r["by"] else "—"} for r in part["rows"]]}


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
		"grand_ttc": "الإجمالي مع الرسم", "ht": "المجموع دون الرسم", "since": "دُفع أو خُصم بعدها", "left_after": "الباقي إلى",
		"paid_to": "دفعنا إلى", "paid_out": "المبلغ المدفوع", "pay_to": "الدفع إلى", "order_ref": "بون الطلب", "cheque": "رقم الصك", "copy_label": "النسخة", "copy_client": "نسخة العميل", "copy_supplier": "نسخة المورد", "sign_paid": "استلمتُ المبلغ", "advance_supplier": "تسبيق للمورد", "sign_supplier": "قبول المورد", "wanted": "التسليم قبل", "place": "مكان التسليم", "at_shop": "في المطبعة",
		"copy_shop": "نسخة المطبعة", "page": "صفحة", "supplier": "المورد", "period": "الفترة", "piece": "الوثيقة", "balance": "الرصيد", "opening": "رصيد سابق",
		"debit": "عليه", "credit_side": "له", "we_paid": "دفعنا", "billed": "الفاتورة", "period_total": "مجموع الفترة", "total_debit": "مجموع ما عليه", "total_credit": "مجموع ما له",
		"no_moves": "لا حركات في هذه الفترة.", "last_paid": "آخر دفعة", "unbilled": "أعمال لم تُفوتر بعد", "handed": "سُلّم", "on_invoices": "رصيد الفواتير والدفعات",
		"advances_in": "التسبيقات المدفوعة محسوبة في رصيد الفواتير والدفعات.", "owes": "عليه الآن", "owes_at": "عليه إلى", "owes_invoices": "الباقي على الفواتير", "owes_invoices_at": "الباقي على الفواتير إلى",
		"settled": "الحساب خالص", "we_owe": "الباقي للمورد", "their_credit": "لنا عند المورد", "visa_client": "توقيع العميل", "visa_supplier": "توقيع المورد",
		"situation": "كشف أعمال", "works": "عدد الأعمال", "work": "العمل", "situation_note": "يشمل الأعمال المختارة فقط، وليس فاتورة جديدة.", "ordered": "المطلوب", "delivered": "المسلَّم", "before": "سُلّم قبلها:", "settles": "دفعة عن", "on_account": "تسبيق غير مخصص لوثيقة",
		"doc_names": {"Sales Invoice": "فاتورة", "Sales Order": "بون الطلب", "Purchase Invoice": "فاتورة المورد", "Purchase Order": "أمر الشراء"},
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
		"grand_ttc": "Total TTC", "ht": "Total HT", "since": "Réglé ou déduit depuis", "left_after": "Reste à payer au",
		"paid_to": "Payé à", "paid_out": "Montant réglé", "pay_to": "Règlement au", "order_ref": "Bon de commande", "cheque": "N° du chèque", "copy_label": "Exemplaire", "copy_client": "Client", "copy_supplier": "Fournisseur", "sign_paid": "Reçu par", "advance_supplier": "Avance au fournisseur", "sign_supplier": "Accord du fournisseur", "wanted": "Livraison avant le", "place": "Lieu de livraison", "at_shop": "À l’atelier",
		"copy_shop": "Atelier", "page": "Page", "supplier": "Fournisseur", "period": "Période", "piece": "Pièce", "balance": "Solde", "opening": "Solde antérieur",
		"debit": "Débit", "credit_side": "Crédit", "we_paid": "Réglé", "billed": "Facturé", "period_total": "Total de la période", "total_debit": "Total débit", "total_credit": "Total crédit",
		"no_moves": "Aucun mouvement sur la période.", "last_paid": "Dernier règlement", "unbilled": "Travaux non encore facturés", "handed": "livré", "on_invoices": "Solde factures et règlements",
		"advances_in": "Les acomptes versés sont déjà comptés dans le solde factures et règlements.", "owes": "Solde dû", "owes_at": "Solde dû au", "owes_invoices": "Reste dû sur factures", "owes_invoices_at": "Reste dû sur factures au",
		"settled": "Compte soldé", "we_owe": "Reste dû au fournisseur", "their_credit": "Notre avoir chez le fournisseur", "visa_client": "Visa du client", "visa_supplier": "Visa du fournisseur",
		"situation": "Situation des travaux", "works": "Travaux", "work": "Travail", "situation_note": "Travaux sélectionnés uniquement ; ce document n’est pas une facture.", "ordered": "Commandé", "delivered": "Livré", "before": "Déjà livré :", "settles": "Règlement —", "on_account": "Avance non affectée",
		"doc_names": {"Sales Invoice": "Facture", "Sales Order": "Bon", "Purchase Invoice": "Facture fournisseur", "Purchase Order": "Commande fournisseur"},
		"modes": {"Cash": "Espèces", "Wire Transfer": "Virement", "Cheque": "Chèque", "CCP": "CCP", "BaridiMob": "BaridiMob"},
		"units": {"Nos": "pièce", "Feuille": "feuille", "قطعة": "pièce", "ورقة": "feuille", "م²": "m²", "متر": "m", "ساعة": "heure", "خدمة": "forfait", "تصميم كامل": "forfait", "رزمة": "rame", "لفّة": "rouleau"}},
}
TITLES_FR = {"Quotation": "Devis", "Sales Order": "Bon de commande", "Delivery Note": "Bon de livraison", "Sales Invoice": "Facture",
	"Payment Entry": "Reçu de paiement", "Purchase Order": "Commande fournisseur", "Statement": "Relevé de compte", "Journal Entry": "Écriture"}


def doc_lang(doc=None):
	"""Default to French and honor an explicit language for the current request."""
	asked = frappe.form_dict.get("lang") if getattr(frappe.local, "form_dict", None) else None
	return asked if asked in WORDS else "fr"


def item_name(row, lang):
	"""A service's French name when the document is in French and one was given in the price list."""
	if lang == "fr" and row.get("item_code") and frappe.db.has_column("Item", "atelier_name_fr"):
		return frappe.db.get_value("Item", row.item_code, "atelier_name_fr") or row.item_name
	return row.item_name


def size_text(size, lang="ar"):
	"""The size of a line as simple._measure wrote it (3×1 م · 2 قطعة), in the document's language."""
	size = size or ""
	if lang != "fr":
		return size
	for ar, fr in ((r"\bسم\b", "cm"), (r"\bم\b", "m"), (r"\b1 قطعة", "1 pièce"), ("قطعة", "pièces")):
		size = re.sub(ar, fr, size)
	return size


def paper_lines(items, lang="ar"):
	"""The works of an invoice or an order as a statement tells them, in the words of the document itself."""
	units, out = WORDS[lang]["units"], []
	for i in items:
		name = item_name(i, lang)
		what = name if name != i.item_name else (frappe.utils.strip_html(i.get("description") or "").strip() or i.item_name)
		u = i.get("atelier_unit") or i.uom
		if lang == "fr":
			unit = units.get(u, u) or ""
			if abs(flt(i.qty)) >= 2 and unit in units.values() and not unit.startswith("m"):
				unit += "x" if unit.endswith("eau") else "s"
		else:
			unit = i.get("atelier_unit") or units.get(i.uom, i.uom or "")
		out.append(frappe._dict(what=(what or "")[:160], size=size_text(i.get("atelier_size"), lang), qty=abs(flt(i.qty)),
			unit=unit, rate=flt(i.rate), amount=abs(flt(i.amount))))
	return out


def pdf_engine():
	"""The engine this PDF is made with, as Frappe picks it for a plain print format."""
	from frappe.utils.print_utils import resolve_pdf_generator

	try:
		return resolve_pdf_generator(None, frappe.form_dict.get("pdf_generator"))
	except Exception:
		return "wkhtmltopdf"


def short_ref(name):
	"""The one number a document carries on paper: SAL-ORD-2026-00057 → 2026-00057; a credit note keeps its own mark (RET-2026-00003)."""
	return re.sub(r"^(?!.*RET-)[A-Za-z][A-Za-z-]*-(?=\d)|^[A-Za-z-]*(?=RET-\d)", "", name or "")


TERM_KINDS = ("devis", "proforma", "bon", "bl", "facture", "po")  # the documents whose conditions the workshop writes itself


def term_kind(doc):
	if doc.doctype == "Quotation":
		return "proforma" if doc.get("atelier_kind") == "proforma" else "devis"
	return {"Sales Order": "bon", "Delivery Note": "bl", "Sales Invoice": "facture", "Purchase Order": "po"}.get(doc.doctype)


def _paper(doc, words, docs, lang, paid_out):
	"""What each kind of document says besides its lines: references, conditions, where to sign."""
	dt, fr = doc.doctype, lang == "fr"
	out = {"engine": pdf_engine(), "ref": short_ref(doc.get("name")), "party_label": words["paid_to"] if paid_out else words["received_from"] if dt == "Payment Entry" else words["supplier"] if doc.get("supplier") else words["customer"],
		"sign": bool(docs.get("sign")), "two_copies": bool(docs.get("two_receipts")), "terms": [], "signs": [words["stamp"]],
		"order_ref": None, "delivery": {}, "before_total": [], "settled": [], "left_after": None, "show_reference": doc.get("mode_of_payment") == "Cheque"}
	kind = term_kind(doc)
	if kind and not doc.get("is_return"):
		out["terms"] = ((docs.get("terms") or {}).get(kind) or {}).get(lang) or []
	client = {"Quotation": "Bon pour accord" if fr else "موافقة العميل", "Sales Order": "Accord du client" if fr else "موافقة العميل", "Delivery Note": words["sign_receiver"], "Purchase Order": words["sign_supplier"]}.get(dt)
	if client and kind != "proforma":
		out["signs"].append(client)
	items = doc.get("items") or []
	out["sizes"] = {i.name: size_text(i.get("atelier_size"), lang) for i in items}
	if dt in ("Delivery Note", "Sales Invoice"):
		orders = {i.get("against_sales_order") or i.get("sales_order") for i in items} - {None, ""}
		out["order_ref"] = " · ".join(sorted(short_ref(o) for o in orders)) if len(orders) <= 3 else None
	if dt == "Delivery Note" and not doc.get("is_return"):
		out["delivery"] = _delivery(doc)
	if dt in ("Quotation", "Sales Order", "Sales Invoice", "Purchase Order"):
		out["before_total"] = _before_total(doc, words)
	if dt == "Sales Order":
		row = None if doc.get("sample") else _order_row(doc.name)
		out["paid"] = flt(row.paid) if row else flt(doc.get("advance_paid"))
	if dt == "Payment Entry":
		out["settled"], out["left_after"] = _settled(doc, words)
	return out


def _delivery(doc):
	"""{row: ordered, delivered by earlier notes, left after this one}, so that a part delivery reads on the note itself."""
	links = {i.name: i.so_detail for i in doc.get("items") or [] if i.get("so_detail")}
	if not links:
		return {}
	names = list(set(links.values()))
	ordered = dict(frappe.get_all("Sales Order Item", filters={"name": ["in", names]}, fields=["name", "qty"], as_list=True))
	before = {}
	for row in frappe.db.sql("""select dni.so_detail, dni.qty from `tabDelivery Note Item` dni join `tabDelivery Note` dn on dn.name=dni.parent
			where dn.docstatus=1 and dn.name!=%s and dn.creation<%s and dni.so_detail in %s""", (doc.name, doc.creation, names)):
		before[row[0]] = before.get(row[0], 0) + flt(row[1])
	here = {}
	for i in doc.get("items") or []:
		here[i.get("so_detail")] = here.get(i.get("so_detail"), 0) + flt(i.qty)
	return {name: frappe._dict(ordered=flt(ordered[so]), before=flt(before.get(so)), left=max(0, flt(flt(ordered[so]) - flt(before.get(so)) - here[so], 3)))
		for name, so in links.items() if so in ordered}


def _before_total(doc, words):
	"""The rows above the total. The discount is taken on the total with tax, so with TVA it is told before tax: the rows then add up."""
	rows, taxes = [], [(tx.description, tx.tax_amount_after_discount_amount if tx.get("tax_amount_after_discount_amount") else tx.tax_amount) for tx in doc.get("taxes") or []]
	if flt(doc.get("discount_amount")):
		cut = flt(doc.total) - flt(doc.net_total) if taxes else flt(doc.discount_amount)
		rows += [(words["total"], doc.total), (words["discount"], -cut)]
	if taxes:
		rows += [(words["ht"], doc.net_total), *[(frappe.utils.strip_html(k or ""), v) for k, v in taxes]]
	return rows


def _settled(doc, words):
	"""What a payment is for, and what is still owed on those documents today: the same figure as in the app (None when not
	known). The outstanding that ERPNext stores in the payment is taken before it or after it, so it cannot be printed."""
	rows, left = [], 0
	for r in doc.get("references") or []:
		# a supplier knows the invoice by its own number, not by ours
		theirs = frappe.db.get_value(r.reference_doctype, r.reference_name, "bill_no") if r.reference_doctype == "Purchase Invoice" else None
		rows.append(frappe._dict(label=f"{words['settles']} {words['doc_names'].get(r.reference_doctype, '')}".strip(), ref=theirs or short_ref(r.reference_name), amount=r.allocated_amount))
		owed = _owed(r.reference_doctype, r.reference_name)
		left = None if left is None or owed is None else left + owed
	if flt(doc.get("unallocated_amount")) > 0:
		rows.append(frappe._dict(label=words["advance_supplier" if doc.get("party_type") == "Supplier" else "on_account"], ref="", amount=doc.unallocated_amount))
	return rows, doc.get("sample_left") or (left if doc.get("references") else None)


def _order_row(name):
	"""An order with what was paid on it, wherever the payment was recorded: the figure the order window shows."""
	from atelier import api

	row = next(iter(api._order_rows({"name": name}, limit=1)), None) if frappe.db.exists("Sales Order", name) else None
	return row if row and row.grand_total is not None else None


def _owed(doctype, name):
	if doctype == "Sales Order":
		row = _order_row(name)
		return max(0, flt(row.grand_total) - flt(row.paid)) if row and not row.price_pending else None
	if doctype in ("Sales Invoice", "Purchase Invoice"):
		return max(0, flt(frappe.db.get_value(doctype, name, "outstanding_amount")))
	return None


def _party(doc):
	"""Who the document is for: a customer, or a supplier we pay or whose account we print."""
	name = {"Payment Entry": doc.get("party"), "Quotation": doc.get("party_name")}.get(doc.doctype) or doc.get("customer") or doc.get("supplier")
	if doc.get("supplier") or doc.get("party_type") == "Supplier":
		s = frappe.db.get_value("Supplier", name, ["supplier_name", "atelier_phone", "atelier_address", "tax_id", "atelier_rc"], as_dict=True) or {}
		return {"name": s.get("supplier_name") or name, "phone": s.get("atelier_phone"), "address": s.get("atelier_address"), "tax_id": s.get("tax_id"), "rc": s.get("atelier_rc")}
	s = frappe.db.get_value("Customer", name, ["customer_name", "customer_type", "mobile_no", "tax_id", "atelier_rc", "atelier_nis", "atelier_ai"], as_dict=True) or {}
	ids = {"tax_id": s.get("tax_id"), "rc": s.get("atelier_rc"), "nis": s.get("atelier_nis"), "ai": s.get("atelier_ai")} if s.get("customer_type") == "Company" else {"tax_id": None}
	return {"name": s.get("customer_name") or name, "phone": s.get("mobile_no"), "address": _address("Customer", name), **ids}


def _supplier_money(party_type):
	"""What we pay to suppliers is the manager's, also when it is asked for as a paper."""
	from atelier.simple import app_role

	if party_type == "Supplier" and app_role() != "manager":
		frappe.throw("ليست لديك صلاحية لهذا الإجراء.", frappe.PermissionError)


def print_context(doc):
	_supplier_money(doc.get("party_type"))
	company = frappe.get_cached_doc("Company", doc.company)
	from atelier.simple import doc_settings, workshop_profile
	prof, docs = frappe.flags.get("atelier_paper") or (workshop_profile(), doc_settings())
	paid_out = doc.doctype == "Payment Entry" and doc.get("payment_type") == "Pay"
	from atelier.logo import brand
	from atelier.additions import shown, split

	logo = brand(dict(prof,logo=prof.get("logo") or company.company_logo))
	address = "، ".join(x for x in (prof.get("address"), prof.get("city")) if x) or _address("Company", company.name)
	lang = doc_lang(doc)
	fr = lang == "fr"
	words = {**WORDS[lang], **({"received": WORDS[lang]["paid_out"], "sign_receipt": WORDS[lang]["sign_paid"]} if paid_out else {"sign_receipt": WORDS[lang]["stamp"]})}
	if doc.get("party_type") == "Supplier":
		words["copy_client"] = words["copy_supplier"]
	return {
		"lang": lang, "t": words, **_paper(doc, words, docs, lang, paid_out),
		"title": ("Facture pro forma" if fr else "فاتورة شكلية") if doc.get("atelier_kind") == "proforma"
			else ("Avoir" if fr else "فاتورة دائنة (Avoir)") if doc.doctype == "Sales Invoice" and doc.get("is_return")
			else ("Bon de paiement" if fr else "سند دفع") if paid_out
			else ("Relevé fournisseur" if fr else "كشف حساب المورد") if doc.doctype == "Statement" and doc.get("supplier")
			else (TITLES_FR if fr else TITLES).get(doc.doctype, doc.doctype),
		"against": short_ref(doc.get("atelier_waiver_invoice") or doc.get("return_against")) if doc.get("is_return") else None,
		"show_description": docs.get("show_description", 1),
		"designs": _designs(doc, lang),
		"additions": {i.name: names for i in doc.get("items") or [] if (names := ("، " if lang == "ar" else ", ").join(shown(i)))},
		"parts": {i.name: part for i in doc.get("items") or [] if (part := _split(split(i), words, lang))},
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
		"customer": _party(doc),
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


def _sample(kind):
	"""An unsaved document of each kind for the settings preview; the client in it does not exist."""
	from atelier import api

	date, order = frappe.utils.nowdate(), "SAL-ORD-2026-00057"
	fr = doc_lang() == "fr"
	lines = [("Flyers A5, couché 135 g, recto verso" if fr else "مطويات A5، ورق لمّاع 135 غ، وجهان", 1000, 12, "قطعة", ""),
		("Bâche 440 g, œillets sur le pourtour" if fr else "لافتة 440 غ مع حلقات", 6, 900, "م²", "3×1 م · 2 قطعة")]
	total = sum(q * r for _n, q, r, _u, _s in lines)
	dt = {"bon": "Sales Order", "bl": "Delivery Note", "facture": "Sales Invoice", "recu": "Payment Entry", "po": "Purchase Order"}.get(kind, "Quotation")
	name = {"Quotation": "SAL-QTN-2026-00018", "Sales Order": order, "Delivery Note": "MAT-DN-2026-00041", "Sales Invoice": "ACC-SINV-2026-00036", "Payment Entry": "ACC-PAY-2026-00044", "Purchase Order": "PUR-ORD-2026-00015"}[dt]
	client = "SARL Exemple Services" if fr else "شركة المثال للخدمات"
	doc = {"doctype": dt, "name": name, "company": api._company(), "docstatus": 1, "posting_date": date, "transaction_date": date}
	if dt == "Payment Entry":
		return frappe._dict(doc, payment_type="Receive", party_type="Customer", party=client, paid_amount=5000, mode_of_payment="Cash", unallocated_amount=0,
			sample_left=total - 5000,
			references=[frappe._dict(reference_doctype="Sales Order", reference_name=order, allocated_amount=5000)])
	if dt == "Purchase Order":
		what = [("Papier couché mat 350 g, SRA3" if fr else "ورق كوشي مات 350 غ، SRA3", 500, 22, "ورقة"), ("Pelliculage mat, 52 cm" if fr else "سلوفان مات، عرض 52 سم", 2, 6500, "لفّة")]
		total = sum(q * r for _n, q, r, _u in what)
		return frappe._dict(doc, supplier="Papeterie Exemple" if fr else "ورق المثال", schedule_date=frappe.utils.add_days(date, 3), set_warehouse="x", total=total, net_total=total, grand_total=total,
			items=[frappe._dict(name=f"row{k}", idx=k, item_name=n, description=n, qty=q, rate=r, amount=q * r, uom=u) for k, (n, q, r, u) in enumerate(what, 1)])
	taxes, (_prof, docs) = [], frappe.flags.atelier_paper
	if flt(docs.get("tva")):
		taxes = [frappe._dict(description=f"TVA {flt(docs.get('tva_rate')):g}%", tax_amount=total * flt(docs.get("tva_rate")) / 100)]
	grand = total + sum(x.tax_amount for x in taxes)
	return frappe._dict(doc, sample=1, customer=client, party_name=client, atelier_kind="proforma" if kind == "proforma" else "devis", taxes=taxes,
		atelier_subject="Supports d’ouverture" if fr else "مطبوعات الافتتاح", valid_till=frappe.utils.add_days(date, int(flt(docs.get("quote_days"))) or 15),
		delivery_date=frappe.utils.add_days(date, 7), due_date=frappe.utils.add_days(date, int(flt(docs.get("payment_days")))),
		total=total, net_total=total, grand_total=grand, advance_paid=5000, total_advance=5000, outstanding_amount=grand - 5000, discount_amount=0,
		items=[frappe._dict(name=f"row{k}", idx=k, item_name=n, description=n, qty=q, rate=r, amount=q * r, atelier_unit=u, uom="Nos", atelier_size=s,
			against_sales_order=order, sales_order=order) for k, (n, q, r, u, s) in enumerate(lines, 1)])


@frappe.whitelist(methods=["POST"])
def doc_preview(kind, lang, profile, docs):
	"""Settings: a document as it will print with what is on the screen, saved or not."""
	from atelier import simple

	simple._manager_only()
	if kind not in (*TERM_KINDS, "recu") or lang not in WORDS:
		frappe.throw("نوع مستند غير صالح")
	prof = {**simple.workshop_profile(), **{k: v for k, v in (frappe.parse_json(profile) or {}).items() if k in simple.PROFILE_KEYS or k.startswith("logo_")}}
	given = frappe.parse_json(docs) or {}
	frappe.form_dict.lang = lang
	frappe.flags.atelier_paper = (prof, {**simple.doc_settings(), **given, "terms": simple._clean_terms(given.get("terms"))})
	try:
		return frappe.render_template("templates/print/atelier_doc.html", {"doc": _sample(kind)})
	finally:
		frappe.flags.pop("atelier_paper", None)


def paper_answer(html, filename, download):
	"""A page of our own, as a PDF or as it is for the preview window."""
	if download:
		from frappe.utils.pdf import get_pdf

		frappe.local.response.update(type="pdf", filecontent=get_pdf(html), filename=filename)
		return None
	from werkzeug.wrappers import Response

	return Response(html, content_type="text/html; charset=utf-8", headers={
		"Cache-Control": "private, no-store", "Content-Security-Policy": "script-src 'none'; object-src 'none'; base-uri 'none'"})


@frappe.whitelist()
def supplier_order(name, lang="fr", download=0):
	"""A purchase order as it is sent to the supplier: the template of the other documents, without a print format of its own."""
	from atelier import api
	from atelier.simple import _need_buying

	_need_buying()
	doc = frappe.get_doc("Purchase Order", name)
	doc.check_permission("read")
	if doc.company != api._company() or doc.docstatus == 2:
		frappe.throw("المستند غير متاح", frappe.PermissionError)
	lang = frappe.form_dict["lang"] = lang if lang in WORDS else "fr"
	frappe.form_dict["pdf_generator"] = "wkhtmltopdf"  # the page margins are written for the engine that makes it
	html = frappe.render_template("templates/print/atelier_doc.html", {"doc": doc})
	html = f'<!doctype html><html lang="{lang}" dir="{"ltr" if lang == "fr" else "rtl"}"><head><meta charset="utf-8"></head><body><div class="print-format">{html}</div></body></html>'
	return paper_answer(html, f"{(TITLES_FR if lang == 'fr' else TITLES)['Purchase Order']} {short_ref(name)}.pdf", frappe.utils.cint(download))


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
	if doctype == "Payment Entry":
		_supplier_money(frappe.db.get_value(doctype, name, "party_type"))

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
