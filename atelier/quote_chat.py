"""Read-only chat. The model can classify intent, never supply prices or issue orders."""
import re
from decimal import Decimal as D, ROUND_CEILING

from atelier.study import layout
from atelier.study_text import extract, terms


def classify(lines, config):
	import requests

	words = set("خارج الورشة عند المناول خارجي مطبعة تكلفة كلفني يكلفني بيع نبيع سعر القطعة للقطعة كامل الكل جملة طباعة لاصقات ستيكر ستيكرات فينيل اوتوكولون إتيكيت étiquette sticker adhésif vinyle sous traitance externe devis".split())
	words.update("العدد عدد طلب الزبون حبة قطعة نسخة نسخ كمية الكمية عرض طول على في مم سم cm mm x pcs دج دا ثمن سعر للكل مجموع للحبة للوحدة شريتو عندي نحتاج خليها المجموع فقط".split())
	safe, numbers = [], {}
	for line in lines:
		tokens = []
		for token in re.findall(r"\d+(?:[.,]\d+)?|[^\W\d_]+", line.lower()):
			if token[0].isdigit():
				key = f"N{len(numbers)}"
				numbers[key] = token
				tokens.append(key)
			elif token in words or terms(token):
				tokens.append(token)
		safe.append(" ".join(tokens))
	if not any(safe):
		return None
	res = requests.post("https://api.openai.com/v1/responses", timeout=18, allow_redirects=False,
		headers={"Authorization": "Bearer " + config["key"]},
		json={"model": config["model"], "store": False, "input": "\n".join(safe),
			"instructions": ("Interpret Algerian printing messages in order. Numbers have opaque IDs. "
				"Return exactly two space separated tokens. First EXTERNAL for subcontracted work, "
				"STICKER for adhesive labels, otherwise OTHER. Second the ID of the latest explicit "
				"piece count, or NONE. Never use dimensions, costs or prices as counts.")})
	res.raise_for_status()
	for item in res.json()["output"]:
		for part in item.get("content", []):
			if part.get("type") != "output_text":
				continue
			fields = part["text"].strip().split()
			if len(fields) == 2 and fields[0] in ("STICKER", "EXTERNAL", "OTHER"):
				n = numbers.get(fields[1], "")
				return fields[0], int(n) if n.isdigit() and len(n) <= 7 else None
	raise ValueError("invalid intent")


def roll_area(qty, width, height, roll):
	plans = []
	for w, h in [(width, height), (height, width)]:
		cols = int((roll - 80 + 3) // (w + 3))
		if cols:
			plans.append(layout(dict(width=w, height=h, qty=qty, roll=roll, cols=cols,
				rows=max(1, int(583 // (h + 3))), gap=3, extra=80, side=40, short=True))["area"])
	return min(plans) if plans else None


def estimate(lines, data, intent=None):
	lines = [s.lower().strip().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫", "0123456789.")) for s in lines]
	full = " ".join(lines)
	intent, inferred = intent or (None, None)
	qty = width = height = manual = pending = None
	extra = None
	cut = False
	stale = False
	for line in lines:
		addition = re.fullmatch(r"(?:إضافات|اضافات|زيد|أضف|اضف|تشطيب|قص)\s*(\d+(?:[.,]\d{1,2})?)\s*(?:دج|da)?", line)
		if addition:
			extra = D(addition[1].replace(",", "."))
			continue
		if re.search(r"[-−]\s*\d", line):
			return dict(answer="راجع الأرقام السالبة واكتب القيمة الموجبة.")
		if pending and line in ("مم", "سم", "mm", "cm", "متر", "m"):
			line = pending + " " + line
		line = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", line)
		values = extract(line)["values"]
		cut = values.get("cut", cut)
		size = re.search(r"\d+(?:[.,]\d+)?\s*(?:[x×*]|على|par)\s*\d+(?:[.,]\d+)?\s*(?:mm|مم|سم|cm|متر|m\b)?", line)
		if size:
			width, height = values.get("width"), values.get("height")
			pending = None if width else size[0]
			line = line[:size.start()] + " " + line[size.end():]
		line = re.sub(r"(?:عند المناول|سعر المناول|يعطيني|تكلفني|كلفتني|يكلفني|يكلفوني|تكلفتها|كلفتني|سعر الشراء)\s*ب?\s*(?=\d)", "تكلفة ", line)
		price = re.search(r"(تكلفة|التكلفة|تكلفته|كلفني|يكلفني|يكلفوني|شريتو|شراء|بيع|نبيع|سعر البيع|coût|vente)\s*(?:[:=ب]|هي)?\s*(\d+(?:[.,]\d+)?)", line)
		if price:
			stale = False
			extra = None
			if re.search(r"\d", line[price.end():]):
				return dict(answer="اجمع التكاليف في مبلغ واحد واكتبه في رسالة منفصلة، مثلاً تكلفة 6000 دج.")
			manual = (D(price[2].replace(",", ".")), price[1] in ("بيع", "نبيع", "سعر البيع", "vente"),
				bool(re.search(r"للقطعة|للحبة|الواحدة|للوحدة|unitaire|/pc", line)))
			line = line[:price.start()]
		count = re.search(r"(?:العدد|الكمية|خليها|بدلها|عدد|^|نحتاج|حبيت|عندي|طلب|بغيت)\s*[:=]?\s*(\d{1,7})(?![\d.,])", line)
		if not count:
			count = re.search(r"(?<![\d.,])(\d{1,7})\s*(?:بطاق|نسخة|نسخ|كارت|دعوة|بروشور|مطوية|affiche|carte|flyer)", line)
		if values.get("qty") or count:
			new_qty = values.get("qty") or int(count[1])
			if qty and qty != new_qty:
				extra = None
				if not price and manual and not manual[2]:
					stale = True
			qty = new_qty
	if stale:
		return dict(answer="تغيّر العدد. كم التكلفة أو سعر البيع الإجمالي للعدد الجديد؟")
	if qty is None and inferred:
		qty = inferred
	if qty is None:
		return dict(answer="كم العدد؟ إذا الخدمة كاملة بسعر واحد اكتب 1.")
	if not 1 <= qty <= 1000000:
		return dict(answer="راجع العدد، أدخل من 1 إلى مليون.")
	company = bool(re.search(r"شركة|للشركات|entreprise", full))
	kind = "Company" if company else "Individual"
	margin = D(str(data["margins"][kind]))
	title = "خدمة"
	note = ""
	amount = None
	needs_cost = "أعطني التكلفة الكاملة بما فيها خدمة المناول إن وجدت. اكتب مثلاً «تكلفة 6000 دج» أو «تكلفة 25 دج للقطعة» أو حدّد «بيع 9000 دج»."
	if manual:
		value, selling, per = manual
		amount = value * (qty if per else 1)
		note = "حسب سعر البيع الذي أعطيته." if selling else "حسب التكلفة التي أعطيتها."
		# Never copy chat text, supplier details or internal costs to a customer quote.
		label = re.search(r"بطاق(?:ة|ات) زيارة|كارت فيزيت|ملصقات?|تصميم|دعوات|دعوة|مطويات|لافتة|بروشور|flyers?|cartes? de visite", full)
		title = label[0] if label else "خدمة حسب الطلب"
	else:
		selling = False
		services = [s for s in data["services"] if s["item_name"].lower() in full]
		if intent == "EXTERNAL" or re.search("خارج|مناول|خارجي|sous.traitance|externe", full):
			return dict(answer=needs_cost)
		if len(services) > 1:
			return dict(answer="وجدت أكثر من خدمة. افتح محادثة لكل خدمة أو أعطني التكلفة الإجمالية.")
		mats = data["materials"]
		if services:
			s = services[0]
			title = s["item_name"]
			units = D(qty)
			if s["area"]:
				if not width or not height:
					return dict(answer="ما المقاس؟ مثلاً 50 × 70 سم.")
				units *= D(str(width)) * D(str(height)) / 1000000
			rate = s.get("price_" + kind.lower())
			if rate and rate > 0:
				amount = D(str(rate)) * units
				selling = True
				note = "حسب تعريفة الخدمة المسجّلة."
			elif s["recipe"]:
				amount = D(0)
				for part in s["recipe"]:
					m = next((r for r in mats if r["item_code"] == part["item_code"]), {})
					required = D(str(part["qty"])) * units
					if not m.get("rate") or required <= 0 or required > D(str(m.get("available", 0))):
						return dict(answer="مواد الخدمة غير كافية أو غير مسعّرة. " + needs_cost)
					amount += required * D(str(m["rate"]))
				note = "تقدير من مواد الوصفة فقط، قبل أجور التشغيل."
		elif intent == "STICKER" or re.search("ملصق|ستيكر|اوتوكولون|أوتوكولون|autocollant|sticker|étiquette|لاصقات", full):
			if extra is None and (cut or re.search("تغليف|تركيب|توصيل|لامين|pelliculage|قص خاص", full)):
				return dict(answer="كم تكلفة القص أو الإضافات للطلب كاملًا؟ اكتب مثلاً «إضافات 1500 دج» لأضيفها إلى تكلفة الطباعة.")
			if not width or not height:
				return dict(answer="المقاس بالمليمتر أم بالسنتيمتر؟" if pending else "ما مقاس الملصق؟ مثلاً 4 × 5 سم.")
			rolls = [m for m in mats if re.search("auto.adh[eé]sif", m["item_name"], re.I) and m.get("rate")]
			inks = [D(str(m["rate"])) for m in mats if "encre" in m["item_name"].lower() and m.get("rate") and m["stock_uom"] == "قارورة"]
			if len(rolls) != 1 or len(inks) < 4:
				return dict(answer="لا أجد خامة واحدة واضحة وأحبارًا مسعّرة. " + needs_cost)
			m = rolls[0]
			match = re.search(r"(\d+[.,]\d+)\s*[*×x]\s*\d+\s*m", m["item_name"], re.I)
			if not match or m["stock_uom"] not in ("م²", "m²"):
				return dict(answer=needs_cost)
			area = roll_area(qty, width, height, float(match[1].replace(",", "."))*1000)
			if not area or area > D(str(m.get("available", 0))):
				return dict(answer="اللفّة المتاحة لا تكفي لهذا الطلب. " + needs_cost)
			speed = 10 if "عالية" in full else 20 if "اقتصادية" in full else 14
			ink = sum(inks)/len(inks) * D("0.0066")
			amount = area * (D(str(m["rate"])) + ink + D(100000)/160/speed)
			title = "ملصقات لاصقة لامعة"
			note = "تقدير للخامة والحبر وأجور الطباعة فقط. القص والتشطيب والمصاريف الأخرى غير مشمولة."
	if amount is None:
		return dict(answer="لم أجد تعريفة لهذه الخدمة. " + needs_cost)
	if extra is not None:
		if selling:
			return dict(answer="عند وجود سعر بيع محدد، اكتب المبلغ النهائي شامل الإضافات مثل «بيع 9000 دج».")
		amount += extra
		if title.startswith("ملصقات لاصقة"):
			title += " مع القص" if cut else " مع الإضافات"
		note = "يشمل التكلفة المقدّرة والإضافات التي حدّدتها."
	if not selling:
		if not 0 <= margin <= 90:
			return dict(answer="راجع هامش البيع المحفوظ في الحاسبة.")
		amount = (amount / (1 - margin/100) / 10).to_integral_value(rounding=ROUND_CEILING)*10
	if not D(".01") <= amount <= 999999999 or amount != amount.quantize(D(".01")) and manual:
		return dict(answer="راجع المبلغ بالدينار واكتب رقمًا موجبًا بمنزلتين عشريتين كحد أقصى.")
	amount = amount.quantize(D(".01"))
	if amount < D(".01"):
		return dict(answer="المبلغ أقل من سنتيم. راجع المقاس والتعريفة.")
	if width and height:
		title += f" · {width:g} × {height:g} مم"
	return dict(answer=note, title=title, qty=qty, total=float(amount), unit=float((amount/qty).quantize(D(".01"))),
		customer="شركة" if company else "فرد")
