"""«طلب سريع»: one typed line («500 بطاقة زيارة لمطعم الواحة غدًا 4500») read into an order to review.

Nothing is saved here. The result only prefills the new-order window, where the person checks and saves.
"""

import re

import frappe
from frappe.utils import add_days, getdate, nowdate



def _fold(text):
	from atelier.api import _fold as fold

	return fold(text)


_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
# Python weekday(): Monday = 0
_WEEKDAYS = {"الاثنين": 0, "الإثنين": 0, "الثلاثاء": 1, "الأربعاء": 2, "الاربعاء": 2, "الخميس": 3, "الجمعة": 4, "السبت": 5, "الأحد": 6, "الاحد": 6}
_FILLER = {"ل", "لـ", "الى", "إلى", "عند", "لصالح", "ل:", "-", "—", "،", ","}


def _due(text):
	"""(iso date, the words that said it) or (None, None)."""
	today = getdate(nowdate())
	m = re.search(r"بعد\s+(\d+)\s+(?:أيام|ايام|يوم|يومًا|يوما)", text)
	if m:
		return str(add_days(today, int(m.group(1)))), m.group(0)
	for word, days in (("بعد غد", 2), ("غدًا", 1), ("غدا", 1), ("غداً", 1), ("اليوم", 0)):
		if word in text:
			return str(add_days(today, days)), word
	for word, wd in _WEEKDAYS.items():
		if re.search(r"(^|\s)" + word + r"($|\s)", text):
			return str(add_days(today, (wd - today.weekday()) % 7 or 7)), word
	return None, None


def _segments(name):
	"""«Impression numérique / طباعة رقمية (DÉMO)» → its names in each language, without the brackets."""
	name = re.sub(r"\(.*?\)", " ", name or "")
	return [seg for seg in (s.strip() for s in name.split("/")) if seg]


def _item(text, items):
	"""The service whose name the text carries best (a word counts when it shares its first three letters)."""
	words = [w for w in _fold(text).split() if len(w) >= 3]
	best, best_score, best_seg = None, 0, None
	for it in items:
		for seg in _segments(it.get("item_name")):
			parts = [p for p in _fold(seg).split() if len(p) >= 3]
			if not parts:
				continue
			hit = sum(1 for p in parts if any(w[:3] == p[:3] or p in w for w in words))
			score = hit / len(parts) + hit / 100  # more words matched wins a tie
			if hit and score > best_score:
				best, best_score, best_seg = it, score, seg
	return (best, best_seg) if best_score >= 0.5 else (None, None)


@frappe.whitelist()
def read_order_line(text):
	from atelier.api import _no_worker

	_no_worker()
	raw = " ".join(str(text or "").translate(_DIGITS).split())
	if not raw:
		return {}
	due, due_words = _due(raw)
	rest = raw.replace(due_words, " ") if due_words else raw
	size = re.search(r"\d+(?:[.,]\d+)?\s*[x×*]\s*\d+(?:[.,]\d+)?", rest)
	if size:
		rest = rest.replace(size.group(0), " ")
	nums = [(m.start(), float(m.group(0).replace(",", ""))) for m in re.finditer(r"\d[\d,]*(?:\.\d+)?", rest)]
	qty = total = None
	# a leading number is the quantity; a later one is the total agreed with the customer
	if nums and rest.lstrip()[:1].isdigit():
		qty = nums[0][1]
		if len(nums) > 1:
			total = nums[-1][1]
	elif nums:
		total = nums[-1][1]

	# the customer: the longest saved name written in the text
	folded = _fold(raw)
	customer = None
	for c in frappe.get_list("Customer", filters={"disabled": 0}, fields=["name", "customer_name", "mobile_no", "customer_type", "customer_group"], limit=5000):
		n = _fold(c.customer_name)
		if len(n) >= 3 and (n in folded or ("ل" + n) in folded) and (not customer or len(n) > len(_fold(customer.customer_name))):
			customer = c

	items = frappe.get_list("Item", filters={"disabled": 0, "is_sales_item": 1}, fields=["item_code", "item_name"], limit=500)
	item, seg = _item(rest, items)

	new_customer = None
	if not customer:
		# what is left once numbers, the service, the date and small words are taken out: a name to create
		left = re.sub(r"\d[\d,.]*", " ", rest)
		words = left.split()
		# the name follows the preposition: «… لمطعم الواحة» → «مطعم الواحة»
		# (not the first word: «لافتة 3x1 لمطعم …» starts with the service itself)
		at = next((i for i, w in enumerate(words) if i > 0 and w.startswith("ل") and len(w) > 3 and not (seg and any(w[:3] == p[:3] for p in seg.split()))), None)
		if at is not None:
			words = [words[at][1:]] + words[at + 1:]
		elif seg:
			words = [w for w in words if not any(w[:3] == p[:3] for p in seg.split() if len(p) >= 3)]
		words = [w for w in words if w not in _FILLER]
		new_customer = " ".join(words).strip() or None

	return {
		"customer": customer, "new_customer": new_customer,
		"item": item, "qty": qty, "total": total, "size": size.group(0) if size else None,
		"due": due, "due_words": due_words,
		"ready": bool((customer or new_customer) and (item or qty or total)),
	}
