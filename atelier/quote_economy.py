"""One bounded interpretation of a new request. Prices and product names stay local."""
import re
from decimal import Decimal

from atelier.conversation import mask
from atelier.quote_advice import recommend
from atelier.quote_bundle import PRODUCT

PROMPT = """Parse Algerian print jobs. Output only one line per P in order:
P# quantity cost basis
Use exact N# tokens, - for absent. basis T total cost, E cost per piece, - if unknown.
Never infer costs from sale prices or budget. Use every N once. Return ? if ambiguous.
Example: N0 P0 تكلفة N1 للحبة P1 تكلفة N2 -> P0 N0 N1 E
P1 - N2 T"""
PRODUCTS = re.compile(PRODUCT)
SIZE = re.compile(r"(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(?:[x×*]|على|في|par)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|مم|سم|متر|m\b)")


def encode(text, services):
	text = text.lower().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫","0123456789."))
	text = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", text)
	text = re.sub(r"(?:تقاملي|يخرجلي|خرجتلي|كلفتني|تكلفني|يحسبلي|تجيني|يكلفني|كلفني|تكلفتها|يكلفوني|راهي عليا|coût)\s*ب?\s*(?=\d)", "تكلفة ",text)
	text = re.sub(r"\bو(?=ال|تصميم|توصيل|طباعة|تكلفة|معاها|زيد)","و ",text)
	names = sorted([s["item_name"].lower() for s in services if s["item_name"]],key=len,reverse=True)
	pattern = re.compile("|".join([re.escape(name) for name in names]+[PRODUCTS.pattern]))
	products, chunks = [], []
	last = 0
	for m in pattern.finditer(text):
		chunks.append(text[last:m.start()])
		products.append(m[0])
		last = m.end()
	chunks.append(text[last:])
	for i,name in enumerate(products):
		if name=="تصميم":
			level=re.match(r"\s*(بسيط|احترافي)\b",chunks[i+1])
			if level:
				products[i]+=" "+level[1]
	for idx,chunk in enumerate(chunks):
		sizes = list(SIZE.finditer(chunk))
		if not sizes:
			continue
		if idx==0 or len(sizes)!=1:
			raise ValueError("ambiguous dimensions")
		size=sizes[0]
		products[idx-1] += f" {size[1]}x{size[2]} {size[3]}"
		chunks[idx] = chunk[:size.start()]+" "+chunk[size.end():]
	# Placeholder separators are made locally. Raw names are never copied into the request.
	safe, numbers, _ = mask(chunks,[])
	tokens = []
	for i,chunk in enumerate(safe.split("\n")):
		if i:
			tokens.append("P"+str(i-1))
		tokens.append(chunk)
	for i,name in enumerate(products):
		if re.search("ملصق|اوتوكولون",name):
			scope=chunks[i+1]
			if re.search(r"قص|تقطيع",scope) and not re.search("بدون قص|بلا قص",scope):
				products[i]+=" مع قص"
			if "عالية" in scope:
				products[i]+=" جودة عالية"
	return " ".join(" ".join(tokens).split()), numbers, products


def ask(config, safe, usage, prompt=PROMPT, limit=320):
	import requests

	body = dict(model=config["model"],store=False,input=safe,instructions=prompt,max_output_tokens=limit)
	if config["model"].startswith(("gpt-5","gpt-6")):
		body["reasoning"] = {"effort":"low"}
	res = requests.post("https://api.openai.com/v1/responses",headers={"Authorization":"Bearer "+config["key"]},
		json=body,timeout=25,allow_redirects=False)
	res.raise_for_status()
	obj = res.json()
	counts = obj.get("usage") or {}
	usage.update({k:counts[k] for k in ("input_tokens","output_tokens","total_tokens") if isinstance(counts.get(k),int)})
	if obj.get("status")!="completed":
		raise ValueError("incomplete")
	return next(part["text"] for item in obj["output"] for part in item.get("content",[]) if part["type"]=="output_text")


def decode(answer, safe, numbers, products):
	lines = answer.strip().splitlines()
	if len(lines)!=len(products):
		raise ValueError("incomplete")
	used, jobs = set(), []
	for i,line in enumerate(lines):
		key,q,c,basis = line.split()
		if key!="P"+str(i) or basis not in ("T","E","-") or (c=="-")!=(basis=="-"):
			raise ValueError("invalid")
		for ref in (q,c):
			if ref!="-":
				if ref not in numbers or ref in used:
					raise ValueError("unknown reference")
				used.add(ref)
		qty = numbers.get(q,"")
		if not qty and products[i] in ("تصميم","تصميم بسيط","تصميم احترافي","توصيل","livraison","شعار","لوغو"):
			qty = "1"
		if not qty.isdigit() or not 0<int(qty)<=1000000:
			raise ValueError("missing quantity")
		job = qty+" قطعة "+products[i]
		if c!="-":
			if not re.fullmatch(r"\d+(?:\.\d{1,2})?",numbers[c]):
				raise ValueError("invalid amount")
			if not re.search(r"(?:تكلفة|التكلفة|شراء|achat|كلفني|تكلفني) "+c+r"\b",safe):
				raise ValueError("unverified cost")
			each = bool(re.search(r"\b"+c+r"(?: (?:دج|da|dzd))? (?:للحبة|للقطعة|للوحدة|الواحدة|unité|chaque)\b",safe))
			if each!=(basis=="E"):
				raise ValueError("ambiguous basis")
			job += " تكلفة "+numbers[c]+(" للقطعة" if each else "")
		jobs.append(job)
	if [v for v in safe.split() if v.startswith("N")] != [v for line in lines for v in line.split()[1:3] if v!="-"]:
		raise ValueError("unexpected ordering")
	if set(numbers)!=used:
		raise ValueError("unused value")
	return " + ".join(jobs)


def normalize_request(text):
	text = re.sub(r"\b(?:اثنا عشر|اثني عشر|اثناش|طناش|ثناش|ثمانية عشر|ثمانطاش|ثمنطاش)\s*(?:ألف|الف)\b",
		lambda m: "18000" if m[0].startswith(("ثما","ثمن")) else "12000",text)
	text = re.sub(r"\b(?:حبات|حبّات|حبه|وحدات|pièces|pieces)\b","قطعة",text,flags=re.I)
	text = re.sub(r"\b(?:بالمقاس|قياس|مقاس)?\s*(\d+(?:[.,]\d+)?)\s*(?:بـ?|على|par)\s*(\d+(?:[.,]\d+)?)\s*(مم|سم|mm|cm)\b",r" \1x\2 \3",text,flags=re.I)
	text = re.sub(r"\b(?:نحتاج فيهم|الكمية هي|عدد القطع|الكونتيتي|qt[eé])\s*[:=]?\s*(?=\d)","العدد ",text,flags=re.I)
	text = re.sub(r"\b(?:حاب ندير|خصني|نحتاج نطبع|طبعلي|دير لنا|il me faut|je veux|imprimer)\s+(?=\d+\s*(?:ملصق|حبة|قطعة|ستيكر|autocollant|sticker))","العدد ",text,flags=re.I)
	text = re.sub(r"\b(?:لازمني منها|العدد المطلوب|كمية تاع|عددهم|بغيت منهم|quantité de|quantite de|qté de)\s*[:=]?\s*(?=\d)","العدد ",text,flags=re.I)
	text = re.sub(r"(?<=\d)\s*(?:في|sur|×|✕|X)\s*(?=\d)", "×", text)
	text = re.sub(r"\b(?:ديكوپ|ديكوباج|découpés?|découpées?|decoupes?)\b","قص",text,flags=re.I)
	text = re.sub(r"(?<=\d)[٬,](?=\d{3}\b)", "", text)
	text = re.sub(r"\b(?:وقص|والقص|و قص|وقصها)\b", "مع قص", text)
	text = re.sub(r"(?<=\d),(?=\d{1,2}(?!\d))",".",text)
	text = text.lower().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫", "0123456789."))
	text = re.sub(r"(?<![\d.,])(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:ألف|الف|آلاف|الاف|k|mille)\b",
		lambda m: str(int(Decimal(m[1].replace(",", "."))*1000)), text)
	text = re.sub(r"(^|(?:العدد|الكمية|كمية|نحتاج|نحب|ديرلي|حاب|حبيت|طلب|طبعلي)\s+)[أا]لف(?=\s+(?:ملصق|ستيكر|حبة|قطعة))",r"\g<1>1000",text)
	text = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", text)
	text = re.sub(r"\b(?:ستيكرز|ستيكرات|ستكرات|ستيكر|ستيكير|أوتوكولان|اوتوكولان|أوتوكولون|اتوكولون|étiquettes?|etiquettes?|stickers?|autocollants?)\b","ملصق",text)
	text = re.sub(r"\b(?:بلا|بدون|sans)\s+(?:ديكوب|découpe|decoupe|قص|تقطيع)\b","بدون قص",text)
	text = re.sub(r"\b(?:die[ -]?cut|ديكوباج|ديكوب|دكوب|découpés?|découpées?|decoupage|découpage|contour cut)\b","قص",text)
	text = re.sub(r"\b(?:والقص|بالقص|مع القص|والتقطيع|بالديكوب|والديكوب)\b","قص",text)
	text = re.sub(r"\b(?:مليمتر|ميليمتر|ملم)\b","مم",text)
	text = re.sub(r"\b(?:سنتيمتر|سنتيم|سنتيمترات)\b","سم",text)
	text = re.sub(r"(\d+(?:[.,]\d+)?)\s*(mm|cm|مم|سم)\s*(?:[x×*]|في|على|par)\s*(\d+(?:[.,]\d+)?)\s*\2\b",r"\1x\3 \2",text)
	text = re.sub(r"\b(?:الكمية|كمية|كميه|الكمية المطلوبة|بكمية|بكمية قدرها|quantité|quantite|qté|qte|qty|العدد|نحتاج منها|يحتاج منها|ديرلي|حبيت منهم|نحتاج منهم|نحب منهم|حاب منهم)\s*[:=]?\s*(?=\d+\b)","العدد ",text)
	text = re.sub(r"\b(و?)(?:ديكوب|ديكوباج|ديكوبج|découpe|decoupe)\b",r"\1قص",text)
	text = re.sub(r"\b[اأ]و?تو?كو?لو?ن\b","اوتوكولون",text)
	text = re.sub(r"\b(?:création|creation|design|conception)\s+(?:simple|basique)\b","تصميم بسيط",text)
	text = re.sub(r"\b(?:design|conception)\s+(?:pro|professionnel|professionnelle)\b","تصميم احترافي",text)
	text = re.sub(r"\b(?:frais de livraison|livraison)\b","توصيل",text)
	text = re.sub(r"\b(?:cart(?:es?)?\s+(?:de\s+)?visites?|كارت فيزيت|كارت زيارة)\b","بطاقة زيارة",text)
	text = re.sub(r"\b(?:تكلفني|المناول يحسبلي|تجيني|يخرجلي|يكلفني|كلفتني|coût|cout|revient à)\s*ب?\s*(?=\d)","تكلفة ",text)
	text = re.sub(r"\b(?:par pièce|par unité|chaque|la pièce|للحبة)\b","للقطعة",text)
	text = re.sub(r"\b(?:ومعاها|ومعاه|وزيدلي|وزيد|بالإضافة إلى)\s+"," + ",text)
	# Line breaks between specifications and finishing belong to the preceding job.
	text = re.sub(r"\s*\n\s*(?=(?:يحتاج|العدد|الكمية|المقاس|بمقاس|مقاس|طباعة\s+(?:اوتوكولون|ملصق)|\d+\s*(?:قطعة|حبة)|\d+\s*[*×x]))"," ",text)
	text = re.sub(r"\s*(?:\+|\n)\s*(?=(?:قص|تقطيع|تغليف)\b)"," ",text)
	return text.strip()


def infer_sticker(text,data,config,local):
	"""Only request roles for three masked numbers, never accept generated quantities."""
	safe, numbers, _ = mask([text],[])
	if len(numbers)!=3 or len(safe)>340 or not re.search(r"\b(?:مم|سم|mm|cm)\b",text) or re.search("دج|تكلفة|توصيل|تركيب|تغليف|خصم|بيع|شركة|خارجي|مناول|قص خاص|معقد|%",text):
		return local
	usage = {}
	try:
		refs = ask(config,safe,usage,"Algerian label job. Return exactly quantity width height as 3 N IDs in order. If unclear output ?.",128).strip().split()
		if len(refs)!=3 or set(refs)!=set(numbers):
			raise ValueError("unclear")
		q,w,h=[numbers[x] for x in refs]
		units=set(re.findall(r"mm|cm|مم|سم",text))
		if not q.isdigit() or len(units)!=1 or q.startswith("0"):
			raise ValueError("units")
		unit=units.pop()
		line=f"{q} ملصق {w}x{h} {unit}"
		if re.search("عالية|اقتصادية",text):
			line += " عالية" if "عالية" in text else " اقتصادية"
		if re.search("قص|تقطيع",text) and "بدون قص" not in text:
			line+=" مع قص"
		result=recommend([line],data)
		if result.get("total"):
			result.update(model=config["model"],normalized=line,usage=usage)
			return result
	except Exception:
		pass
	return dict(local,usage=usage,fallback=True)


FAMILIES = ("بطاق|كارت|carte", "ملصق|ستيكر|توكولون|autocollant|sticker", "لافت|بنر|بانر|باش|bâche|bache", "مطوي|بروشور",
	"فلاير|flyer|منشور", "دعو", "أكواب|كوب", "قمصان|قميص|تيشرت", "كتب|دفاتر|أجند", "أكياس|كيس", "مجل|كتالوج",
	"أظرف|ظرف", "أختام|ختم", "رول أب|رولاب", "واجهة|بلاكة|لوحة", "قبعات", "علب", "affiche")
EDITING = re.compile(r"^(?:و(?!اجهة)|أو\s|أضف|اضف|أضيف|ضيف|زيد|ajoute|احذف|نحي|نحّي|انزع|عدل|بدل|غير|خلي|رد|دير|البند|الخدمة|رقم|مع\s|زائد|كذلك|أيضا|ايضا|نفس)|[+؛;]")


def families(text):
	return {i for i,words in enumerate(FAMILIES) if re.search(r"(?<![ء-ي])(?:ال)?(?:"+words+")",text)}


def current_job(messages):
	"""A message naming another product with its own numbers is a new request: the first job's cost must not price it."""
	start, seen = 0, set()
	for i,line in enumerate(messages):
		found = families(line)
		fresh = found and seen and not found & seen and re.search(r"\d",line)
		if fresh and not EDITING.search(line) and not re.search("أيضا|ايضا|كذلك",line):
			start, seen = i, set()
		seen |= found
	return messages[start:]


def chat(messages,data,config=None):
	messages = current_job([normalize_request(line) for line in messages])
	result = answer_job(messages,data,config)
	if result.get("total") and not result.get("items") and re.search("خارج الورشة|عند (?:ال)?(?:مورد|مناول)|ورشة خارجية|المناول يحسبلي|sous[- ]?trait|externe"," ".join(messages)):
		result["outside"] = True
	return result


def answer_job(messages,data,config=None):
	text = messages[-1].strip()
	change = re.fullmatch(r"(ضاعف|دوبل|نصّف|نصف|نقص للنصف|خليها الضعف|خليها النص)(?: الكمية| العدد)?(?: (?:للبند|البند) (\d+))?[؟!]?",text)
	if change and len(messages)>1:
		last = recommend(messages[:-1],data)
		rows = last.get("items") or [last]
		if not change[2] and len(rows)>1:
			return dict(retry=True,answer="أي بند؟ اكتب مثلاً «ضاعف البند 2».")
		idx = int(change[2] or "1")-1
		if not 0<=idx<len(rows) or not rows[idx].get("qty"):
			return dict(retry=True,answer="حدّد البند والعدد الجديد.")
		qty = rows[idx]["qty"]
		if change[1] in ("ضاعف","دوبل","خليها الضعف"):
			qty *= 2
		elif qty%2:
			return dict(retry=True,answer="العدد فردي. كم قطعة تريد بالضبط؟")
		else:
			qty //= 2
		line = (f"البند {idx+1} " if last.get("items") else "")+f"خليها {qty}"
		return dict(recommend(messages[:-1]+[line],data),normalized=line)
	add = re.match(r"^(?:أضف|اضف|زيدلي|ضيف|ajoute)\s+",text)
	if len(messages)>1 and re.fullmatch(r"\d+(?:[.,]\d+)?\s*(?:دج|da)",text):
		last = recommend(messages[:-1],data)
		if last.get("estimated") and not last.get("blocked"):
			return dict(answer="هل هذا عرض الزبون أم مصاريف إضافية؟ اكتب «الزبون عرض» أو «إضافات» قبل المبلغ.",retry=True)
	if not config or (len(messages)>1 and not add):
		return recommend(messages,data)
	raw = text[add.end():] if add else text
	if len(messages)==1 and re.search("ملصق|اوتوكولون",raw) and not re.search(r"[+؛;]|بطاقة|تصميم|توصيل",raw):
		local = recommend(messages,data)
		if local.get("total") or local.get("ask") or local.get("items"):
			return local
		return infer_sticker(raw,data,config,local)
	try:
		safe, numbers, products = encode(raw,data["services"])
	except ValueError:
		return dict(answer="اكتب المقاس بعد اسم كل خدمة مع الوحدة، مثلاً 100 ملصق 4 × 5 سم.",retry=True)
	if len(products)>1 and re.search(r"[+;؛\n،,]",raw):
		local = recommend(messages,data)
		if local.get("total") and len(local.get("items",[]))==len(products) and not local.get("blocked"):
			return local
	if len(products)==1:
		local = recommend(messages,data)
		if local.get("total"):
			return local
	if re.search("قص|تقطيع",raw) and not any(" مع قص" in p for p in products):
		return recommend(messages,data)
	if not products or not numbers or len(products)>10 or len(safe)>480 or re.search(r"بيع|عرض|خصم|ميزانية|تخفيض|[%٪×*]|\d\s*[xX]\s*\d|قص خاص|قص معقد|تركيب|تغليف|[-−]\s*\d", SIZE.sub("",raw.lower())):
		return recommend(messages,data)
	usage = {}
	try:
		answer = ask(config,safe,usage)
		canonical = decode(answer,safe,numbers,products)
		if "مناول" in raw or "خارج" in raw or "externe" in raw:
			if any("تكلفة" not in part and not re.search("ملصق|تصميم بسيط|تصميم احترافي",part) for part in canonical.split(" + ")):
				raise ValueError("missing outside charge")
		if re.search(r"شركة|entreprise",raw):
			canonical += " شركة"
		if add:
			canonical = "أضف "+canonical
		if len(canonical)>600:
			raise ValueError("long")
		result = recommend(messages[:-1]+[canonical],data)
		if len(products)>1:
			items = result.get("items",[])
			if len(items)<len(products):
				raise ValueError("missing service")
			for item,name in zip(items[-len(products):],products):
				size = SIZE.search(name)
				if size and "×" not in item.get("title",""):
					item["title"] += " · "+size[0]
		result.update(model=config["model"],normalized=canonical)
	except Exception:
		result = recommend(messages,data)
		if len(products)>1 and len(result.get("items",[]))<len(products):
			result = dict(answer="لم أتمكن من فصل الخدمات بثقة. افصلها بعلامة + واكتب تكلفة كل خدمة للقطعة أو للطلب كاملًا.",retry=True)
		result["fallback"] = True
	result["usage"] = usage
	return result
