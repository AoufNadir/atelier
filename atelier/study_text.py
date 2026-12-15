"""Local specification extraction. Never send raw text or values to a remote model."""
import re
from decimal import Decimal

WORDS = set("طباعة طبع اطبع طبعلي نطبع قص وقص تقطيع وتقطيع بلا بدون غير فقط découpe decoupe coupe sans avec et impression imprimer seulement stickers autocollant autocollants ملصق ملصقات لاصق أوتوكولون".split())


def terms(text):
	return " ".join(w for w in re.findall(r"[^\W\d_]+", text.lower()) if w in WORDS)[:300]


def extract(text):
	raw = text.lower().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫", "0123456789."))
	data, questions = {}, []
	n = r"(\d{1,6}(?:[.,]\d{1,4})?)"
	size = re.search(n + r"\s*(?:[x×*]|على|par)\s*" + n + r"\s*(mm|مم|سم|cm|متر|m\b)?", raw)
	if size and size[3]:
		scale = {"سم": 10, "cm": 10, "متر": 1000, "m": 1000}.get(size[3], 1)
		data.update(width=float(Decimal(size[1].replace(",", "."))*scale),
			height=float(Decimal(size[2].replace(",", "."))*scale))
	else:
		questions.append("ما عرض القطعة وطولها؟ اكتب الوحدة بعد المقاس.")
	if size:
		raw = raw[:size.start()] + " " + raw[size.end():]
	qty = re.search(r"(?<![\d.,])([1-9]\d{0,2}(?:[ ,\u00a0]\d{3}){1,2}|[1-9]\d{0,6})\s*(?:ملصق|ستيكر|أ?وتوكولون|اوتوكولون|قطعة|حبة|autocollant|sticker|étiquette|etiquette|pièce|pcs)", raw)
	if qty:
		data["qty"] = int(re.sub(r"\D", "", qty[1]))
	else:
		questions.append("ما عدد القطع؟")
	gap = re.search(r"(?:فواصل|فاصل|تباعد|espacement|écart)\s*[:=]?\s*" + n + r"\s*(?:mm|مم)", raw)
	if gap:
		data["gap"] = float(gap[1].replace(",", "."))
	if re.search(r"(?:بدون|بلا|sans)\s*(?:قص|تقطيع|découpe|decoupe|coupe)", raw):
		data["cut"] = False
	elif re.search(r"\b(?:و?قص|و?تقطيع|découpe|decoupe|coupe)\b", raw):
		data["cut"] = True
	else:
		questions.append("هل يشمل الطلب القص؟")
	return {"values": data, "questions": questions, "terms": terms(text)}


def classify_cut(text, key, model):
	"""Optional, explicit opt-in, only allowlisted production terms leave the server."""
	import requests

	safe = terms(text)
	if not safe or not key or not model:
		return None
	response = requests.post("https://api.openai.com/v1/responses",
		headers={"Authorization": "Bearer " + key}, timeout=15, allow_redirects=False,
		json={"model": model, "store": False, "input": safe,
			"instructions": "Classify print job. Return CUT if cutting requested, PRINT if explicitly no cutting, otherwise UNKNOWN."})
	response.raise_for_status()
	for item in response.json().get("output", []):
		for part in item.get("content", []):
			if part.get("type") == "output_text":
				return {"CUT": True, "PRINT": False}.get(part["text"].strip())
	return None
