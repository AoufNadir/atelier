"""Negotiation and margin checks, applied after parsing and allocating discounts."""
import re
from decimal import Decimal as D, ROUND_HALF_UP

from atelier.quote_bundle import quote
from atelier.pricing_math import unit_price, summary

BID = re.compile(r"(?:(?:الزبون|العميل)\s*(?:عرض|عطاني|قال|يدفع|حابها|ميزانيته|طلبها)|ميزاني(?:ته|ة الزبون)|نبيع(?:ها|هم)?|نقدر نبيع(?:ها|هم)?|بيع|سعر البيع|خلي السعر|خلي المجموع|المجموع|offre|budget)\s*(?:بـ?|هو|:)?\s*([\d ]+(?:[.,]\d+)?)\s*(?:دج|da|dzd)?\s*(للقطعة|للحبة|للوحدة)?[؟?!.]*")
DETAILS = re.compile(r"كيفاش حسبتها|كيف حسبت|التفاصيل|شحال نربح|شحال الربح|كم الربح|كم أربح|واش نربح")
MINIMUM = re.compile(r"أقل سعر|اقل سعر|أدنى سعر|شحال نقدر ننقص|آخر سعر|اخر سعر|السعر النهائي|آخر سوم")


def cash(amount):
	return amount.quantize(D(".01"),rounding=ROUND_HALF_UP)


def set_amount(row, amount):
	row.update(total=float(amount),unit=float(cash(amount/row["qty"])))


def clauses(messages):
	"""Separate explicit edits and negotiations without breaking sizes or decimal commas."""
	action = r"(?:نحي|نحّي|احذف|بدل|عدل|خلي|أضف|اضف|الزبون عرض|العميل عرض|شحال نربح|كم الربح|ديرلو خصم|خصم|البند\s+\d+)"
	for message in messages:
		for clause in re.split(r"(?:[،؛,]\s*و?|\s+و|\s+ثم\s+|\n)\s*(?="+action+r"\b)",message):
			if clause.strip():
				yield clause.strip()


def recommend(messages, data, config=None):
	lines, bid, details, minimum = [], None, False, False
	parts = list(clauses(messages))
	if not parts or len(parts)>80:
		return dict(answer="اكتب الطلب أو قسّمه إلى رسائل أقصر.")
	for raw in parts:
		text = raw.strip().lower().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫","0123456789."))
		details = bool(DETAILS.match(text))
		minimum = bool(MINIMUM.match(text))
		if lines and (details or minimum):
			continue
		text = re.sub(r"^(?:الزبون|العميل) (?:قالي|حاب يدفع|يقدر يخلص|راهو حاب يخلص|ما يقدرش يفوت|قاللي|عندو ميزانية|عنده ميزانية|عطاني سوم)\s*", "الزبون عرض ", text)
		text = re.sub(r"^(?:واش رايك|واش تقول|نقبل|نوافق|نقدر نبيعها|نقدر نبيعهم|نقدر نديرها)\s*ب?\s*(?=\d)", "الزبون عرض ", text)
		text = re.sub(r"\s+(?:نقبل|نوافق|واش رايك|واش تقول|نربح|تصلح|ça marche)[؟?]*$", "", text)
		match = BID.fullmatch(text)
		if lines and match:
			bid = (D(match[1].replace(" ","").replace(",",".")),bool(match[2]))
			continue
		rebate = re.fullmatch(r"(?:خصم|تخفيض|ديرلو خصم)\s*(\d+(?:[.,]\d+)?)\s*(%|٪|دج|da)",text)
		if bid and rebate:
			value = D(rebate[1].replace(",","."))
			bid = (bid[0] - (bid[0]*value/100 if rebate[2] in ("%","٪") else value),bid[1])
			continue
		bid = None
		text = re.sub(r"(?:التكلفة الكاملة|التكلفة كاملة|تكلفة كاملة|تكلفني كامل|كلش يخرجلي|كامل كلفني|كلش كلفني|تقام عليا|تقاملي|يخرجلي|خرجتلي|كلفتني كامل|راه يكلفني|المناول يحسبلي)\s*ب?\s*(?=\d)", "تكلفة ", text)
		text = re.sub(r"(?:ديرلو|ديرلي|اعطيه|أعطيه|نحيلو)\s+(?:تخفيض|خصم|ريميز)","خصم",text)
		text = re.sub(r"(?:للوحدة|للحبة|للقطعة)\s*(\d+(?:[.,]\d+)?)\s*(?:دج)?$",r"\1 للقطعة",text)
		text = re.sub(r"(?:الحبة تكلفني|تكلفني الحبة|تكلفة الحبة|كلفتني الحبة)\s*ب?\s*(\d+(?:[.,]\d+)?)",r"تكلفة \1 للقطعة",text)
		text = re.sub(r"(?:تكلفة|التكلفة)\s*(\d+(?:[.,]\d+)?)\s*(?:دج)?\s*(?:\+|و)\s*(\d+(?:[.,]\d+)?)\s*(?:دج)?\s*(?:نقل|توصيل|تركيب|تشطيب|تغليف)\b",
			lambda m: "تكلفة "+str(D(m[1].replace(",","."))+D(m[2].replace(",","."))),text)
		if lines and re.fullmatch(r"\d+(?:[.,]\d{1,2})?\s*(?:دج|da)?",text):
			before = quote(lines,data)
			if before.get("total"):
				items = before.get("items") or [before]
				pending = next((idx for idx,item in enumerate(items) if not item.get("complete")),None)
				if pending is not None:
					key = "باقي المصاريف " if items[pending].get("_cost") else "تكلفة "
					text = (f"البند {pending+1} " if len(items)>1 else "")+key+text
		lines.append(text)
	result = quote(lines,data,config)
	rows = result.get("items") or [result]
	costs = [row.pop("_cost",None) for row in rows]
	if not result.get("total"):
		return result
	unknown = [i for i,c in enumerate(costs) if c is None or c<=0 or not rows[i].get("complete")]
	if unknown:
		n = unknown[0]+1
		prefix = f"البند {n} " if len(rows)>1 else ""
		result.update(blocked=True, prompt=prefix+"تكلفة كاملة ",
			answer=f"هذا تقدير أولي. كم تكلفك خدمة «{rows[n-1]['title']}» كاملة مع التشغيل والمصاريف؟")
		if costs[n-1] is not None and costs[n-1]>0:
			result.update(prompt=prefix+"باقي المصاريف ",answer=f"حسبت التكاليف المتاحة لخدمة «{rows[n-1]['title']}». كم باقي المصاريف للطلب؟ اكتب صفرًا إذا كانت كلها محسوبة.")
		return result
	floors = []
	for row,cost in zip(rows,costs):
		target = D(str(data["margins"]["Company" if row["customer"]=="شركة" else "Individual"]))
		if not 0 < target <= 90:
			return dict(answer="حدّد هامش ربح موجبًا في الحاسبة أولاً.")
		billable = row["qty"] if row.get("estimated") else 1
		floors.append(unit_price(cost, target, billable) * billable)
	floor = sum(floors)
	base = sum(costs)
	requested = D(str(result["total"]))
	if bid:
		if bid[1] and len(rows)>1:
			return dict(answer="العرض فيه عدة خدمات. شحال عرض الزبون على الطلب كامل؟")
		requested = cash(bid[0]*(rows[0]["qty"] if bid[1] else 1))
		if not 0 < requested <= 999999999:
			return dict(answer="راجع مبلغ عرض الزبون.")
	if minimum or bid:
		# Split only the excess, keeping every line at or above its own floor.
		excess = D(0) if minimum else max(D(0),requested-floor)
		running = previous = D(0)
		for row,limit in zip(rows,floors):
			running += limit
			end = cash(excess*running/floor)
			set_amount(row,limit+end-previous)
			previous = end
	else:
		for row,limit in zip(rows,floors):
			set_amount(row,max(D(str(row["total"])),limit))
	total = sum(D(str(row["total"])) for row in rows)
	result["total"] = float(total)
	if minimum:
		note = "هذا أقل سعر يحافظ على الهامش المحدد."
	elif total > requested and (bid or any("خصم" in s or "تخفيض" in s for s in lines)):
		note = ("المبلغ أقل من التكلفة." if requested<base else "المبلغ ينزل عن الهامش المحدد.")+" رفعت الاقتراح إلى الحد الذي يحافظ على الهامش."
	elif bid:
		note = "عرض الزبون يغطي التكاليف المدخلة والهامش المحدد."
	else:
		note = "السعر يغطي التكاليف المدخلة والهامش المحدد."
	if any(row.get("estimated") for row in rows):
		result["estimated"] = True
		if not minimum and not bid and not any("خصم" in s or "تخفيض" in s for s in lines):
			note = "يشمل تقدير التشغيل واحتياطي المصاريف."
		note += " الهامش مبني على تكلفة تقديرية."
	if details:
		note += f" التكلفة {base:,.2f} دج، والربح المتوقع {total-base:,.2f} دج ({(total-base)*100/total:.1f}٪)."
	for row,cost in zip(rows,costs):
		row["costBasis"] = float(cost)
	result.update(answer=note, blocked=False, economics=summary(base, 1, {}, total))
	if bid:
		result["offerCheck"] = summary(base, 1, {}, requested)
	return result
