"""Replay a temporary multi-service quote. No orders or stock movements."""
import re
from decimal import Decimal as D, ROUND_HALF_UP

from atelier.conversation import conversation, interpret, mask

PRODUCT = r"توصيل|livraison|بطاق(?:ات|ة)(?: زيارة)?|كارت فيزيت|ملصقات?|ملصق|ستيكرات|ستيكر|أ?وتوكولون|اوتوكولون|تصميم|لافتات|لافتة|بنر|بانر|مطويات|مطوية|بروشور|دعوات|دعوة|أكواب|قمصان|كتب|دفاتر|أكياس|كيس|منشورات|منشور|لوغو|شعار|مجلات|مجلة|كتالوج|مطبوعات|أظرفة|ظرف|أختام|ختم|تيشرت|قميص|(?<![ء-ي])كوب|أجندة|رول أب|رولاب|واجهة|بلاكة|لوحة|قبعات|علب|علبة|فلاير|flyers?|cartes? de visite|autocollants?|stickers?|affiches?|bâches?"
ORDINAL = ("الأول","الثاني","الثالث","الرابع","الخامس","السادس","السابع","الثامن","التاسع","العاشر")
TARGET = re.compile(r"^(?:(احذف|نحي|انزع|عدل|بدل|خلي)\s+)?(?:البند\s*|الخدمة\s*|رقم\s*)?(" +
	"|".join(ORDINAL) + r"|الاول|الأولى|الاولى|الثانية|الثالثة|الرابعة|الخامسة)(?:\s*[:،]?\s+|$)")
DISCOUNT = re.compile(r"(?:خصم|تخفيض|نقص|remise)\s*(\d+(?:[.,]\d+)?)\s*(%|٪|بالمئة|دج|da)(?:\s+.*)?$")


def split_jobs(text, names):
	product = "(?:" + "|".join([PRODUCT] + [re.escape(s) for s in names]) + ")"
	sep = r"\s*(?:[+؛;\n]|(?:[،,]\s*و?|\s+(?:و|et\s+|مع\s+))\s*(?=(?:\d+\s*(?!دج\b|da\b)[^\d\s،,]+|" + product + ")))"
	return [x.strip() for x in re.split(sep, text) if x.strip()]


def title(text, names):
	for name in names:
		if name in text:
			return name
	m = re.search(PRODUCT, text)
	return m[0] if m else "خدمة حسب الطلب"


def adjust(rows, discount):
	cents = [int(D(str(r["total"]))*100) for r in rows]
	total = sum(cents)
	if discount:
		value, scale = discount
		target = int((total - value*(100 if scale in ("دج","da") else D(total)/100)).quantize(D(1),rounding=ROUND_HALF_UP))
		if target <= 0:
			return None
		# Distribute the discount by rounded cumulative shares, preserving the exact total.
		prev = running = 0
		for row, amount in zip(rows,cents):
			running += amount
			end = (running * target + total//2)//total
			if end <= prev:
				return None
			row["total"] = (end-prev)/100
			row["unit"] = float((D(end-prev)/100/row["qty"]).quantize(D(".01"),rounding=ROUND_HALF_UP))
			prev = end
		total = target
	return total/100


def routed(job,data,config=None):
	text=job[0].lower()
	paper=re.search(r"بطاق(?:ة|ات) زيارة|كارت فيزيت|cart(?:es?)? (?:de )?visites?|فلاير|flyers?|مطوي|بروشور|دعوة|دعوات|ورق لاصق",text)
	if not paper:
		row=conversation(job,data,config)
		if row.get("options"):
			row["production"]="roll"
		elif re.search("تصميم|شعار|لوغو|توصيل",text):
			row["production"]="service"
		return row
	# Never allow an inferred sticker job to replace a known sheet job.
	row=conversation(job,data,config)
	if row.get("options"):
		row=dict(answer="حدّد تكلفة الطباعة الورقية لهذا البند.",ask="cost")
	row["production"]="sheet"
	size=re.search(r"(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|مم|سم)",text)
	if size:
		scale=10 if size[3] in ("cm","سم") else 1
		dims=[round(float(v.replace(",","."))*scale,3) for v in size.group(1,2)]
		if all(0<v<=10000 for v in dims):
			row["sheet_mm"]=dims
	row.setdefault("title",paper[0])
	count=re.search(r"(?<![\d.,])(\d+)\s*(?:قطعة\s*)?(?:بطاق|كارت|cart|فلاير|flyer|مطوي|بروشور|دعوة|دعوات|ملصق)",text)
	if count and not row.get("qty"):
		row["qty"]=int(count[1])
	return row


def evaluate(jobs,data,plans=None,config=None):
	stock = [dict(m) for m in data["materials"]]
	for i,job in enumerate(jobs):
		key = "job"+str(i)
		cfg = dict(config,plan=plans[key]) if config and isinstance(plans,dict) and key in plans else None
		row = routed(job,dict(data,materials=stock,job_index=i),cfg)
		for code,qty in row.pop("_usage",{}).items():
			for m in stock:
				if m.get("item_code")==code:
					m["available"] = D(str(m["available"]))-D(str(qty))
		yield row


def quote(messages, data, config=None):
	names = sorted((s["item_name"].lower() for s in data["services"] if s["item_name"]), key=len, reverse=True)
	jobs, discount, explain, multi = [], None, False, False
	for turn,raw in enumerate(messages):
		text = raw.strip().lower().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫","0123456789."))
		text = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", text)
		explain = bool(re.match(r"كيفاش حسبتها|كيف حسبت|التفاصيل", text))
		if multi and explain:
			continue
		match = DISCOUNT.fullmatch(text)
		if multi and match:
			discount = (D(match[1].replace(",",".")), match[2])
			continue
		if multi and text in ("ألغي الخصم","الغي الخصم","بدون خصم"):
			discount = None
			continue
		if len(jobs)>1:
			action = re.match(r"^(احذف|نحّي|نحي|انزع|خلي|بدل|عدل|غير)\s+(.+)$",text)
			if action:
				what = action[2]
				candidates = []
				for i,job in enumerate(jobs):
					key = title(job[0],names)
					aliases = {"بطاقة زيارة":["بطاقات","بطاقة","بطاقات زيارة"],"بطاقات زيارة":["بطاقات","بطاقة زيارة"],"ملصق":["ملصقات"],"دعوة":["دعوات"]}
					for option in sorted([key]+aliases.get(key,[]),key=len,reverse=True):
						m = re.match(r"^(?:ال)?"+re.escape(option)+r"(?:\s+|$)",what)
						if m:
							candidates.append((i,what[m.end():].strip()))
							break
				if len(candidates)>1:
					if turn==len(messages)-1:
						return dict(answer="عندي أكثر من بند بنفس الاسم. حدّد رقم البند.")
					continue
				if candidates:
					idx,edit = candidates[0]
					if action[1] in ("احذف","نحي","نحّي","انزع"):
						jobs.pop(idx)
						continue
					if edit:
						jobs[idx].append("خليها "+edit if re.match(r"^\d",edit) else edit)
						continue
		target = TARGET.match(text)
		number = re.match(r"^(?:(احذف|نحي|عدل|بدل)\s+)?(?:البند|الخدمة)\s*(\d+)(?:\s*[:،]?\s*|$)",text)
		if jobs and (target or number):
			match = target or number
			word = match[2].replace("الاولى","الأولى").replace("الاول","الأول")
			idx = int(word)-1 if number else ORDINAL.index("الأول" if word=="الأولى" else word.removesuffix("ة"))
			if not 0 <= idx < len(jobs):
				if turn == len(messages)-1:
					return dict(answer="أي بند تقصد؟ اكتب رقم البند كما يظهر في العرض.")
				continue
			if match[1] in ("احذف","نحي","انزع"):
				jobs.pop(idx)
				multi = True
				continue
			edit = text[match.end():].strip()
			if edit:
				jobs[idx].append("خليها "+edit if edit.isdigit() and match[1] else edit)
			continue
		add = re.match(r"^(?:أضف|اضف|زيدلي|زيد|أضيف|ضيف|ajoute)\s+",text)
		parts = split_jobs(text[add.end():] if add else text,names)
		new_service = add and parts and not re.fullmatch(r"\d+(?:[.,]\d+)?(?:\s*(?:حبة|قطعة|نسخة|دج|da|توصيل|نقل|تشطيب))?",parts[0])
		if len(parts)>1 and len(jobs)==1 and not multi and not add and conversation(jobs[0],data)["answer"].startswith("اكتب الخدمات مفصولة"):
			jobs.clear()
		if not jobs or len(parts)>1 or new_service:
			for part in parts:
				part = re.sub(r"^(?:و|et )(?=\d)", "", part)
				part = re.sub(r"^(?:الزبون (?:حاب|طلب)|حبيت|أريد|نحتاج|بغيت)\s+", "", part)
				if re.match(r"^\d+\s+[^\d]",part) and not re.match(r"^\d+\s+(?:x|×|على|في|mm|cm|سم|مم|دج|da)\b",part):
					part = re.sub(r"^(\d+)\s+(?!قطعة)",r"\1 قطعة ",part)
				if re.match(r"^(?:تصميم|خدمة تصميم|توصيل)(?:\s|$)",part) and not re.match(r"^\D+\d+\s*(?:قطع|تصاميم)",part):
					part = "1 قطعة " + part
				jobs.append([part])
			multi |= len(jobs)>1
			if len(jobs)>10:
				return dict(answer="قسّم الطلب إلى عروض من عشرة بنود على الأكثر.")
			continue
		if len(jobs)==1:
			jobs[0].append(text)
			continue
		pending = next((j for j,row in enumerate(evaluate(jobs,data)) if not row.get("total")),None)
		selected = [j for j,job in enumerate(jobs) if title(job[0],names) in text]
		if len(selected)==1:
			idx = selected[0]
		elif pending is not None:
			idx = pending
		else:
			if turn == len(messages)-1:
				return dict(answer="أي بند تحب تعدّل؟ اكتب مثلاً «البند 2 خليها 300» أو «أضف 100 ملصق».")
			continue
		if re.fullmatch(r"\d+(?:[.,]\d+)?(?:\s*دج)?",text):
			row = next(row for k,row in enumerate(evaluate(jobs,data)) if k==idx)
			if row.get("ask")=="cost":
				text = "تكلفة "+text
		jobs[idx].append(text)
	if not jobs:
		return dict(answer="ما الخدمة التي تريد تسعيرها؟")
	if not multi:
		result = routed(jobs[0], data, config)
		result.pop("_usage",None)
		return result
	if any("شركة" in j[0] for j in jobs):
		for job in jobs:
			job[0] += " شركة"
	plans = {}
	if config:
		try:
			payload = {"job"+str(i):mask(job,data["services"])[0] for i,job in enumerate(jobs)}
			plans = interpret(payload, config)
		except Exception:
			plans = {}
	rows, question = [], ""
	for i,row in enumerate(evaluate(jobs,data,plans,config)):
		job = jobs[i]
		if not row.get("title") or row["title"].startswith("خدمة حسب الطلب"):
			row["title"] = title(job[0],names) + row.get("title","").removeprefix("خدمة حسب الطلب")
		if not row.get("total") and not question:
			prompt = row["answer"]
			if row.get("ask")=="cost":
				reason = "المخزون المتاح لا يكفي. " if "لا تكفي" in prompt or "لا يكفي" in prompt or "غير كافية" in prompt else ""
				prompt = reason+"كم تكلفك الخدمة كاملة؟"
			question = f"البند {i+1} · {row['title']} — {prompt}"
		if not row.get("qty"):
			n = re.match(r"(\d+) قطعة",job[0])
			if n:
				row["qty"] = int(n[1])
		rows.append(row)
	reply = dict(items=rows,customer=rows[0].get("customer"),model=config["model"] if config and all(r.get("model") for r in rows) else None)
	if question:
		return dict(reply,answer=question)
	total = adjust(rows,discount)
	if not total:
		return dict(answer="راجع التخفيض، أو اكتب «بدون خصم».")
	if explain:
		note = "\n".join(f"{i+1}. {r['answer']}" for i,r in enumerate(rows))
	else:
		note = "السعر بعد التخفيض." if discount else "هذا سعر البيع المقترح لكل الخدمات."
		if any("فقط" in r["answer"] for r in rows):
			note += " بعض البنود تقديرية وتشمل التكاليف المتاحة فقط."
	return dict(reply,total=total,answer=note)
