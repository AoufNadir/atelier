"""What the founding register knows about the costs page: machines, furniture, the shop's fitting-out, first bills.

Read only. Each payment enters once: a line already in the books, or already part of an item of the page, is left out.
The words below only make a first guess; every accepted line can be renamed, redirected, changed or deleted."""
from hashlib import sha256

import frappe
from frappe.utils import cint, date_diff, flt

SMALL = 20000  # below this, a purchase that is not a machine is a small tool
FURNITURE = ["bureau", "table", "chaise", "armoire", "étagère", "etagere", "comptoir", "مكتب", "طاول", "كرسي", "كراسي", "خزان", "رفوف", "أثاث"]
MACHINE = ["press", "مكبس", "machine", "machin", "ماكينة", "طابعة", "imprimante", "lenovo", "dell", "hp ", "scanner"]
EXTRA = ["cable", "câble", "كابل", "transport", "نقل", "توصيل", "livraison", "installation", "تركيب"]
TOOLS = ["wifi", "router", "flash", "outil", "أدوات", "souris", "clavier", "tapis", "clé"]
MONTHLY = ["gpt", "canva", "adobe", "abonnement", "اشتراك", "claude", "gemini"]
# one machine is often paid in several times: «تسبيق شراء SKY CUT», then «تكملة الباقي»
INSTALMENT = ["تسبيق", "تكملة", "الباقي", "دفعة", "قسط", "avance", "acompte", "solde", "reste", "tranche"]
COMPUTER = ["pc", "حاسوب", "ordinateur", "laptop", "lenovo", "dell", "imac", "macbook"]
GENERIC = {"machine", "machin", "press", "presse", "achat", "pour", "شراء", "ماكينة", "لماكينة", "مكينة", "لمكينة", "ماكينات", "طابعة", "مكبس", "دفعة", "باقي"}
# months a first bill covers when nothing else is known
COVERS = {"الضرائب": 3, "الكهرباء": 3}
KEY = "founding:"


def _has(text, words):
	return any(w in text for w in words)


def used_keys(doc):
	rows = [*doc["places"], *doc["costs"]]
	return {x.get("asset") for x in rows if x.get("asset")} | {b["key"] for x in rows for b in x.get("pieces") or []}


def _tokens(name):
	return {w for w in frappe.scrub(name).split("_") if len(w) > 2 and not w.isdigit()}


def namesake(name, places):
	"""The machine a purchase speaks of: «Câble machin skycut 5m» belongs to «SkyCut»."""
	flat = "".join(ch for ch in name.casefold() if ch.isalnum())
	for p in places:
		mark = "".join(ch for ch in p["name"].casefold() if ch.isalnum())
		words = [w for w in _tokens(p["name"].casefold()) if w not in ("machine", "pc", "press", "presse")]
		# «SKY CUT V48» is written «skycut» on its cable
		order = [w for w in frappe.scrub(p["name"].casefold()).split("_") if w.isascii()]
		words += [a + b for a, b in zip(order, order[1:]) if a not in GENERIC and b not in GENERIC]
		if len(mark) > 3 and mark in flat or any(len(w) > 4 and w in flat for w in words):
			return p
	return None


def _computer(name):
	words = {w for w in frappe.scrub(name.casefold()).split("_")}
	return any(w in words or len(w) > 2 and w in name.casefold() for w in COMPUTER)


def _alike(a, b):
	"""Two payments of the register that speak of one machine: a long word of its name, or two short ones."""
	words = lambda x: {w for w in _tokens(x.casefold()) if w not in GENERIC and not _has(w, INSTALMENT)}
	both = words(a) & words(b)
	return len(both) > 1 or any(len(w) > 4 for w in both)


def rows(company):
	from atelier.founding import TABLE
	if not frappe.db.exists("DocType", TABLE):
		return []
	return frappe.get_all(TABLE, filters=dict(company=company), order_by="posting_date asc, position asc", limit=0,
		fields=["name", "posting_date", "title", "detail", "kind", "amount", "via"])


def outside(company):
	"""Money of the register that is no monthly cost, and why."""
	found = rows(company)
	total = lambda kind: sum(flt(r.amount) for r in found if r.kind == kind)
	return dict(goods=total("mat"), advance=total("adv"), fund=total("fund"))


def suggestions(doc, books, covered, month, company, pending=()):
	"""`books`: purchases already read from «المال» (date, amount); `pending`: machines among them, not on the page yet. `covered`: subjects the page or the books already hold."""
	from atelier import cost_proposal as cp
	from atelier.costing import WAGES
	cat = next((c["id"] for c in doc["cats"] if c["id"] != WAGES), None)
	used, books = used_keys(doc), list(books)
	places, out = list(doc["places"]), []
	left = []
	for r in rows(company):
		if r.kind not in ("as", "fit", "pre", "sub", "ex") or KEY + r.name in used or not flt(r.amount):
			continue
		same = next((b for b in books if abs(b[1] - flt(r.amount)) < 1 and (not r.posting_date or abs(date_diff(r.posting_date, b[0])) <= 3)), None)
		if same:
			books.remove(same)  # the same payment, already read from the books
			continue
		left.append(r)
	piece = lambda r: dict(key=KEY + r.name, name=r.title[:100], amount=flt(r.amount))

	def add(key, name, found, every, note, gear=True, **more):
		if not cat or not found:
			return
		amount = sum(flt(r.amount) for r in found)
		if amount <= 0:
			return
		out.append(dict(key=key, kind="add", name=name, amount=amount / every, total=amount, every=every, note=note,
			cost=dict(name=name, cat=cat, gear=gear, freq="n" if every > 1 else "m", amount=round(amount, 2), every=every, to="all", pieces=[piece(r) for r in found], **more)))

	def names(found):
		each = list(dict.fromkeys(r.title[:28] for r in sorted(found, key=lambda r: -flt(r.amount))))
		return "، ".join(each[:3]) + (" وغيرها" if len(each) > 3 else "")

	# a group hidden with × comes back only when its payments change
	mark = lambda found: sha256("".join(sorted(r.name for r in found)).encode()).hexdigest()[:16]
	machines, extras, tools, furniture = [], [], [], []
	for r in (r for r in left if r.kind == "as"):
		name = r.title.casefold()
		if _has(name, EXTRA):
			extras.append(r)
		elif _has(name, FURNITURE):
			furniture.append(r)
		elif _has(name, TOOLS) and flt(r.amount) < SMALL:
			tools.append(r)
		elif _has(name, MACHINE) or flt(r.amount) >= SMALL or cp.role(dict(name=name)) not in ("other", "design"):
			machines.append(r)
		else:
			tools.append(r)
	# what was paid to bring or connect a machine is part of its price
	parts, fit = {}, [r for r in left if r.kind == "fit"]
	# the payments of one machine make one price
	whole = [r for r in machines if not _has(r.title.casefold(), INSTALMENT)]
	for r in (r for r in machines if _has(r.title.casefold(), INSTALMENT)):
		first = next((m for m in whole if _alike(m.title, r.title)), None)
		done = None if first else namesake(r.title, [p for p in places if p.get("pieces")])
		if first or done:
			parts.setdefault(first.name if first else done["id"], []).append(r)
		else:
			whole.append(r)
	machines = whole
	for r in extras:
		mine = namesake(r.title, places) or namesake(r.title, [dict(id=m.name, name=m.title) for m in machines])
		if mine:
			parts.setdefault(mine["id"], []).append(r)
		elif not namesake(r.title, pending):  # else it joins its machine once that one is on the page
			fit.append(r)
	extra = lambda found: "، مع " + "، ".join(r.title[:40] for r in found) if found else ""
	prices = [p for p in places if not p.get("pieces") and not p.get("asset")]
	for r in machines:
		amount = flt(r.amount)
		paid = amount + sum(flt(x.amount) for x in parts.get(r.name, []))
		mine = next((p for p in prices if abs(p["price"] - amount) < 1 or abs(p["price"] - paid) < 1), None) or namesake(r.title, prices) or next(
			# a computer has no name of its own: «PC Operateur» and «Lenovo M710q» are one when their prices are close
			(p for p in prices if _computer(p["name"]) and _computer(r.title) and abs(p["price"] - paid) <= 0.1 * paid), None)
		if mine:
			prices.remove(mine)
			found = parts.pop(mine["id"], []) + parts.pop(r.name, [])
			if not found and abs(mine["price"] - amount) < 1:
				continue  # already on the page at this price
			out.append(dict(key=f"price:{mine['id']}:{r.name}", kind="price", name=mine["name"], place=mine["id"], amount=amount + sum(flt(x.amount) for x in found),
				was=mine["price"], pieces=[piece(x) for x in [r, *found]], bought=str(r.posting_date)[:7] if r.posting_date else None, note=f"المدفوع في سجل التأسيس: {r.title[:60]}" + extra(found)))
			continue
		kind, found = cp.role(dict(name=r.title)), parts.pop(r.name, [])
		amount += sum(flt(x.amount) for x in found)
		place = dict(name=r.title[:100], price=amount, bought=min(str(r.posting_date or month)[:7], month), buys=[], pieces=[piece(x) for x in [r, *found]],
			# a finishing machine works a part of the day only
			perDay=min(2, doc["open"]) if kind == "other" else doc["open"])
		out.append(dict(key="machine:" + r.name, kind="machine", name=place["name"], amount=amount, note="من سجل التأسيس" + extra(found), place=place))
	for x, found in parts.items():
		p = next(p for p in places if p["id"] == x)
		out.append(dict(key=f"part:{x}:{found[0].name}", kind="part", name=p["name"], place=x, amount=sum(flt(r.amount) for r in found), was=p["price"],
			pieces=[piece(r) for r in found], note="يُضاف إلى ثمنها: " + "، ".join(r.title[:40] for r in found)))
	for r in furniture:
		serves = namesake(r.title, places)
		add("furniture:" + r.name, r.title[:100], [r], 120, "أثاث، يُحسب على 10 سنوات")
		if serves and out:
			out[-1]["cost"]["to"] = [serves["id"]]
	add("tools:" + mark(tools), "أدوات صغيرة", tools, 36, names(tools) + ". تُحسب على 3 سنوات")
	add("fit:" + mark(fit), "تهيئة المحل", fit, 60, names(fit) + ". تُحسب على 5 سنوات")
	rent = [r for r in left if r.kind == "pre"]
	if "الكراء" not in covered:
		add("rent:" + mark(rent), "كراء المحل", rent, 12, "دفعة سنة كاملة، من سجل التأسيس", gear=False)
	again, start = {}, []
	for r in (r for r in left if r.kind in ("ex", "sub")):
		about = cp.subject(r.title)
		if about == "الأجور":
			continue
		if _has(r.title.casefold(), MONTHLY):
			again.setdefault(r.title[:100], []).append(r)
		elif about:
			again.setdefault(about, []).append(r)
		else:
			start.append(r)
	for name, found in again.items():
		if name in covered:
			continue
		months = {}
		for r in found:
			key = str(r.posting_date or month)[:7]
			months[key] = months.get(key, 0) + flt(r.amount)
		read = cp.rhythm(months, month, 0 if len(months) > 1 else COVERS.get(name, 1))
		if not read or not cat:
			continue
		once = len(months) == 1
		out.append(dict(key="first:" + found[0].name, kind="add", name=name, amount=read["amount"], read=None,
			note=("دفعة واحدة في سجل التأسيس" if once else ("دفعتان" if len(found) == 2 else f"{len(found)} دفعات") + " في سجل التأسيس"),
			cost=dict(name=name, cat=cat, to="all", ask=once and COVERS.get(name, 1) > 1, pieces=[piece(r) for r in found], freq="n" if once and COVERS.get(name, 1) > 1 else "m",
				amount=round(sum(months.values()) if once else read["amount"], 2), every=COVERS.get(name, 1) if once else 1)))
	add("start:" + mark(start), "مصاريف الانطلاق", start, 60, names(start) + ". تُحسب على 5 سنوات")
	return out


def merges(doc):
	"""A machine added from the register beside itself: its second payment, or a computer under its trade name."""
	out, places = [], doc["places"]
	single = lambda p: len(p.get("pieces") or []) == 1 and p["pieces"][0]["key"].startswith(KEY)
	for p in places:
		if not single(p):
			continue
		if _has(p["name"].casefold(), INSTALMENT):
			main = namesake(p["name"], [x for x in places if x["id"] != p["id"] and x.get("pieces") and not _has(x["name"].casefold(), INSTALMENT)])
			amount = main and main["price"] + p["price"]
		elif _computer(p["name"]):
			main = next((x for x in places if x["id"] != p["id"] and not x.get("pieces") and not x.get("asset") and _computer(x["name"]) and abs(x["price"] - p["price"]) <= 0.1 * p["price"]), None)
			amount = p["price"]
		else:
			continue
		if main:
			out.append(dict(key=f"merge:{p['id']}:{main['id']}", kind="merge", name=p["name"], place=p["id"], into=main["id"], amount=amount, pieces=p["pieces"],
				bought=min(p["bought"], main["bought"]), other=main["name"], paid=[main["price"], p["price"]] if amount != p["price"] else None, note=f"مكرر مع «{main['name']}». يُدمجان في بند واحد، ثمنه {frappe.utils.fmt_money(amount, 0)} دج"))
	return out


def merge(doc, row):
	"""Keep one of the two, with what was directed to the other."""
	gone, kept = (next((p for p in doc["places"] if p["id"] == row[k]), None) for k in ("place", "into"))
	if not gone or not kept:
		return
	kept.update(price=row["amount"], pieces=[*(kept.get("pieces") or []), *row["pieces"]], bought=row["bought"], buys=[*(kept.get("buys") or []), *(gone.get("buys") or [])])
	doc["places"] = [p for p in doc["places"] if p["id"] != gone["id"]]
	for x in [*doc["places"], *doc["costs"]]:
		if isinstance(x.get("to"), list):
			x["to"] = list(dict.fromkeys(kept["id"] if i == gone["id"] else i for i in x["to"]))
		if x.get("split") and gone["id"] in x["split"]:
			share = x["split"].pop(gone["id"])
			x["split"][kept["id"]] = x["split"].get(kept["id"], 0) + share


def aims(doc):
	"""Whom a computer serves: one that runs the machines, one shared by the design and the customers."""
	from atelier import cost_proposal as cp
	out = []
	twice = {r["place"] for r in merges(doc)}
	runs = [p for p in doc["places"] if p["id"] not in twice and cp.role(p) in ("roll", "sheet", "offset", "cut")]
	for p in doc["places"]:
		if p.get("to") or p.get("split") or p["id"] in twice:
			continue
		if cp.role(p) == "support" and runs and _has(p["name"].casefold(), ["operateur", "opérateur", "ماكينات", "machines"]):
			out.append(dict(key="aim:" + p["id"], kind="aim", name=p["name"], place=p["id"], to=[x["id"] for x in runs],
				note="تخدم " + "، ".join(x["name"] for x in runs) + " بدل كل الورشة"))
	designers = [p for p in doc["places"] if cp.role(p) == "design" and p["id"] not in twice]
	if len(designers) == 1 and len(doc["places"]) > 1 and not designers[0].get("to") and not designers[0].get("split") and designers[0]["price"]:
		p = designers[0]
		out.append(dict(key="aim:" + p["id"], kind="aim", name=p["name"], place=p["id"], split={p["id"]: 70, "all": 30}, shared=True,
			note="70٪ للتصميم و30٪ لكل الورشة، إن كنت تستقبل به الزبائن أيضًا"))
	return out


def questions(doc, calc, missing):
	"""What only the manager knows, asked once: `calc` is the proposal of the page."""
	alone = [p for p in doc["places"] if calc["places"][p["id"]]["noWage"]]
	out = [dict(key=m["key"], name=m["name"], kind="missing", every=m["every"]) for m in missing if not (alone and m["name"] == "الأجور")]
	if alone:
		from atelier.cost_proposal import role
		for group in ([p for p in alone if role(p) == "design"], [p for p in alone if role(p) != "design"]):
			if group:
				out.append(dict(key="wage:" + ",".join(p["id"] for p in group), kind="wage", names=[p["name"] for p in group], every=0))
	for c in doc["costs"]:
		read = calc["readings"].get(c["id"])
		if c.get("ask") or read and read["payments"] == 1 and not c.get("span"):
			out.append(dict(key="pay:" + c["id"], kind="pay", name=c["name"], every=c["every"] if c["freq"] != "avg" else COVERS.get(c["name"], 1),
				paid=read["amount"] * read["every"] if read else c["amount"]))
	return out


def cint_months(value):
	n = cint(value)
	if not 1 <= n <= 600:
		frappe.throw("راجع عدد الأشهر")
	return n
