"""What the program proposes for the costs page, so that values are approved and not typed.

Nothing here writes: `costing.py` stores the document and what the manager approved. The method:
- an hour costs the month's costs divided by the productive hours, not by every paid hour;
- whoever runs a machine is paid for the whole hour, so an hour of work is added to the machine's hour. Sharing one
  salary among all the machines a person runs would suppose that all of them are run at the same time;
- every line names whom it serves: one work, several (by their hours, or by written shares) or the whole workshop;
- a machine that only serves the others has no hour price: its cost goes to the machines it serves, or to all;
- an expense is read from «المال» with its own rhythm (every month, every three months…).
"""
import re
from statistics import median

import frappe
from frappe.utils import add_months, flt, get_first_day, nowdate

from atelier import api
from atelier.labour import EXPENSE_RULES, month_index

DRIFT = 5  # % between the approved and the proposed price before asking again
ROLES = ("design", "roll", "sheet", "offset", "cut", "other", "support")
# only a first guess from the name; the manager changes it on the machine itself
ROLE_WORDS = [
	("support", ["operateur", "opérateur", "هاتف", "phone", "téléphone", "serveur", "onduleur", "مولد", "compresseur", "ضاغط", "clim", "مكيف"]),
	("offset", ["offset", "أوفست", "اوفست", "gto", "heidelberg"]),
	("cut", ["cut", "قاطع", "قص", "plotter", "massicot"]),
	("sheet", ["xerox", "konica", "ricoh", "canon", "versant", "رقمي"]),
	("roll", ["locor", "roll", "رولو", "لفّ", "لفة", "كبيرة", "grand format", "eco", "dtf", "uv"]),
	("design", ["pc", "حاسوب", "ordinateur", "laptop", "مصمم", "تصميم", "design"]),
]
PERSON = "أجر من يعمل عليها"
WAGE_WORDS = ["أجر", "أجور", "راتب", "رواتب", "salaire", "wage", "مصمم", "عمال"]
# what every workshop pays; one that does not apply is hidden with ×
ESSENTIAL = {"الكهرباء": 3, "الإنترنت": 1, "الكراء": 1, "الأجور": 1}
# other subjects a payment may speak of, to recognise the same expense in two places
MORE_SUBJECTS = [("الضرائب", ["impot", "impôt", "ضريب", "ضرائب", "cnas", "casnos", "tva"]), ("التنظيف", ["تنظيف", "nettoyage", "ménage"]),
	("التنقلات", ["in drive", "indrive", "yassir", "تنقل", "taxi", "carburant", "بنزين", "وقود"]), ("الهاتف", ["mobilis", "djezzy", "ooredoo", "flexy", "رصيد الهاتف"])]
# paper, ink, outside work, stock and depreciation are already in the job's cost; repairs are in the machine's fund
NOT_MONTHLY = ("60111", "60112", "603", "611", "615", "609", "68")
NOT_MONTHLY_TYPES = ("Cost of Goods Sold", "Stock Adjustment", "Expenses Included In Valuation", "Depreciation", "Round Off")


def role(place):
	if place.get("role") in ROLES:
		return place["role"]
	name = place["name"].casefold()
	return next((key for key, words in ROLE_WORDS if any(w in name for w in words)), "other")


def is_monthly(account):
	"""May this account be a monthly cost? The Algerian chart gives electricity (6073) the type of purchased goods: with a
	number, the number decides. Fitting out the shop is paid once."""
	if account.name and account.name == frappe.db.get_default("atelier_fit_account"):
		return False
	return not (str(account.account_number).startswith(NOT_MONTHLY) if account.account_number else account.account_type in NOT_MONTHLY_TYPES)


def subject(name):
	"""Which usual expense a name speaks of, or None."""
	name = (name or "").casefold()
	if any(w in name for w in WAGE_WORDS):
		return "الأجور"
	return next((r["label"] for r in EXPENSE_RULES if any(w.casefold() in name for w in r["words"])), None) or next(
		(label for label, words in MORE_SUBJECTS if any(w in name for w in words)), None)


def rhythm(amounts, current, span=0):
	"""Monthly cost of an expense from what was paid each month. `current` is the month still running.

	Every payment covers the time until the next one, so the total is divided by the months it covers:
	three bills of 12,000 paid every three months cost 4,000 a month, not 12,000."""
	paid = {month_index(m): v for m, v in amounts.items() if v > 0}
	if not paid:
		return None
	at = sorted(paid)
	gaps = [b - a for a, b in zip(at, at[1:])]
	gap = span or (max(1, round(median(gaps))) if gaps else 1)
	if gap == 1 and len(at) > 1 and at[-1] == month_index(current):
		at = at[:-1]  # the month is not over
	covered = at[-1] - at[0] + gap
	return dict(amount=sum(paid[i] for i in at) / covered, payments=len(paid), every=gap,
		last=max(m for m, v in amounts.items() if v > 0))


def lasts(cost):
	"""Bought once and used for years (furniture, the shop's fitting-out), unlike a bill that comes back."""
	return bool(cost["gear"]) if cost.get("gear") is not None else cost["freq"] == "n" and (bool(cost.get("asset")) or cost["every"] > 24)


def _words(text, joined=False):
	"""Words without «ال»; `joined` also reads «وماء» as «ماء»."""
	out = set()
	for w in re.findall(r"\w+", (text or "").casefold()):
		w = w.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا")
		for start in ("وال", "بال", "ال", "لل"):
			if w.startswith(start) and len(w) - len(start) > 1:
				w = w[len(start):]
				break
		out.add(w)
		if joined and w.startswith("و") and len(w) > 3:
			out.add(w[1:])
	return out


def payments(linked, today=None):
	"""Expenses in the books for the last twelve months, one row per payment and account. What was charged to an order
	is in that order's cost, and what a machine's fund paid for is already in its fund."""
	from atelier.expenses import TABLE, _clean
	today, company = today or nowdate(), api._company()
	rows = frappe.db.sql("""select g.account, g.voucher_no journal, g.posting_date date, sum(g.debit-g.credit) amount, max(j.user_remark) remark
			from `tabGL Entry` g join tabAccount a on a.name=g.account
			left join `tabJournal Entry` j on j.name=g.voucher_no and g.voucher_type='Journal Entry'
			where g.company=%s and g.is_cancelled=0 and g.is_opening='No' and a.root_type='Expense'
			and g.voucher_type in ('Journal Entry','Purchase Invoice') and ifnull(g.project,'')=''
			and g.voucher_no not in %s and g.posting_date between %s and %s group by 1, 2, 3 order by 3, 2""",
			(company, list(linked) or [""], get_first_day(add_months(today, -12)), today), as_dict=True)
	tags = {}
	if frappe.db.exists("DocType", TABLE):
		for t in frappe.get_all(TABLE, dict(company=company, details=["like", '%"cost"%']), ["journal", "details"], limit=0):
			tags[t.journal] = frappe.parse_json(t.details).get("cost")
	return [dict(account=r.account, date=str(r.date), amount=flt(r.amount), name=_clean(r.remark) if r.remark else "", cost=tags.get(r.journal)) for r in rows]


def assign(doc, rows):
	"""Each payment to one line only, so that no amount is counted twice: the line it was paid for, else the line its text
	names, else what is left of the account, which the first line reading that account takes (see `readings_of`)."""
	costs = {c["id"]: c for c in doc["costs"] if not lasts(c)}
	names = [(c, _words(c["name"])) for c in costs.values()]
	first = {}
	for c in costs.values():
		if c["freq"] == "avg":
			first.setdefault(c["account"], c["id"])
	paid, last = {}, {}
	for r in rows:
		mine = r["cost"] if r["cost"] in costs else None
		if not mine:
			said = _words(r["name"], True)
			found = sorted(((len(w), c["id"]) for c, w in names if w and w <= said and (c["freq"] != "avg" or c["account"] == r["account"])), reverse=True)
			if found and (len(found) == 1 or found[0][0] > found[1][0]):
				mine = found[0][1]
		months = paid.setdefault("card:" + mine if mine else r["account"], {})
		months[r["date"][:7]] = months.get(r["date"][:7], 0) + r["amount"]
		mine = mine or first.get(r["account"])
		if mine and r["amount"] > 0:
			last[mine] = dict(date=r["date"], amount=r["amount"], account=r["account"])
	return paid, last


def paid_by_month(doc, linked, today=None):
	return assign(doc, payments(linked, today))[0]


def readings_of(doc, paid):
	"""What was paid for each line, by month. An account read by several lines is given once, to the first of them."""
	out, taken = {}, set()
	for c in doc["costs"]:
		months = dict(paid.get("card:" + c["id"], {}))
		if c["freq"] == "avg" and c["account"] not in taken:
			taken.add(c["account"])
			for m, v in paid.get(c["account"], {}).items():
				months[m] = months.get(m, 0) + v
		out[c["id"]] = months
	return out


def productive_hours(doc, place):
	"""Hours that can be sold. A machine open all day stops for rest, setup and care; when the manager wrote that it
	runs fewer hours than the workshop opens, that figure is already the real one."""
	share = (doc["workPct"] if role(place) == "design" else doc["machinePct"]) / 100
	day = place["perDay"] * share if place["perDay"] >= doc["open"] else min(place["perDay"], doc["open"] * share)
	return round(day * doc["days"], 1)


def propose(doc, month, paid):
	"""Pure arithmetic on the document: the proposed hour price of each machine and how it was reached."""
	from atelier.costing import WAGES, effective_fund
	books = readings_of(doc, paid)
	readings = {c["id"]: rhythm(books[c["id"]], month, c.get("span") or 0) for c in doc["costs"] if c["freq"] == "avg"}
	monthly, over = {}, []
	for c in doc["costs"]:
		read = readings.get(c["id"])
		monthly[c["id"]] = read["amount"] if read else c["amount"] / ((c.get("span") or 1) if c["freq"] == "avg" else c["every"])
		# furniture that gave back its price keeps the share set aside for the next one, as a machine does
		if lasts(c) and c.get("bought") and month_index(month) - month_index(c["bought"]) >= c["every"]:
			monthly[c["id"]] *= doc["keep"] / 100
			over.append(c["id"])
	producers = [p for p in doc["places"] if role(p) != "support"] or doc["places"]
	makes = {p["id"] for p in producers}
	everyone = [p["id"] for p in producers]
	hours = {p["id"]: productive_hours(doc, p) for p in producers}
	share = {p["id"]: {} for p in producers}
	lines = {p["id"]: [] for p in producers}
	lost, people = [], {p["id"]: [] for p in producers}
	by_id = {p["id"]: p for p in doc["places"]}

	def serves(row, own=None, seen=()):
		"""Who gets this line: [(works, part of the line, is it shared by the whole workshop)]."""
		split, to = row.get("split"), row.get("to")
		if split:
			asked = [("all" if k == "all" else [k], v / 100) for k, v in split.items()]
		else:
			asked = [(to or own or "all", 1)]
		out = []
		for target, part in asked:
			if target == "all":
				out.append((everyone, part, True))
				continue
			direct = [x for x in target if x in makes]
			if direct:
				out.append((direct, part, False))
				continue
			# only a serving machine: the line follows it to the works it serves
			after = next((by_id[x] for x in target if x in by_id and x not in seen), None)
			out += [(ids, part * p, shared) for ids, p, shared in (serves(after, seen=(*seen, after["id"])) if after else [(everyone, 1, True)])]
		return out

	def spread(row, key, amount, own=None):
		found = False
		for targets, part, shared in serves(row, own):
			total = sum(hours[x] for x in targets)
			if not total:
				continue
			found = True
			for x in targets:
				value = amount * part * hours[x] / total
				if key:
					share[x][key] = share[x].get(key, 0) + value
				same = next((l for l in lines[x] if l["id"] == row["id"] and l["shared"] == shared), None)
				if same:
					same["month"] += value
				else:
					lines[x].append(dict(id=row["id"], name=row["name"], month=value, shared=shared))
		return found

	for c in doc["costs"]:
		if c["cat"] == WAGES and makes:
			# a wage enters whole in every work the person does
			for x in dict.fromkeys(x for targets, _part, _shared in serves(dict(c, split=None)) for x in targets):
				people[x].append((monthly[c["id"]], c.get("people") or 1, c))
		elif not spread(c, c["cat"], monthly[c["id"]]):
			lost.append(c["id"])
	# one person per machine: the average hour of those who may run it
	person_hours = doc["days"] * doc["open"] * doc["workPct"] / 100
	wage = {x: sum(a for a, _n, _c in rows) / sum(n for _a, n, _c in rows) / person_hours if rows else 0 for x, rows in people.items()}
	own = {}
	for p in doc["places"]:
		life = p.get("life") or doc["life"]
		age = max(0, month_index(month) - month_index(p["bought"]))
		ended = age >= life and p["price"] > 0
		o = own[p["id"]] = dict(age=age, life=life, ended=ended, fund=effective_fund(p),
			wear=p["price"] / life * (doc["keep"] / 100 if ended else 1))
		if o["wear"] + o["fund"]:
			makes_it = p["id"] in makes
			# what a machine gives to other works than its own is told apart from what is only its own
			mine = makes_it and not p.get("split") and p.get("to") in (None, "", [], [p["id"]])
			spread(p, None if mine else "support", o["wear"] + o["fund"], [p["id"]] if makes_it else "all")
	skipped = set(doc.get("skip") or [])
	places = {}
	for p in doc["places"]:
		o, x = own[p["id"]], p["id"]
		row = places[x] = dict(o, role=role(p), guessed=p.get("role") not in ROLES, cats=share.get(x, {}),
			hours=hours.get(x, 0), full=p["perDay"] >= doc["open"], month=o["wear"] + o["fund"],
			wage=wage.get(x, 0), noWage=False, lines=[])
		if x not in makes:
			row.update(rate=0, state="support", parts=[])
			continue
		row["month"] = sum(l["month"] for l in lines[x])
		row["rate"] = round(row["month"] / row["hours"] + row["wage"], 2) if row["hours"] else 0
		row["noWage"] = not row["wage"] and "nowage:" + x not in skipped
		if row["hours"]:
			row["lines"] = [dict(id=c["id"], name=c["name"], kind="wage", rate=a / sum(k for _a, k, _c in people[x]) / person_hours) for a, _n, c in people[x] if a]
			row["lines"] += sorted((dict(id=l["id"], name=l["name"], kind="shared" if l["shared"] else "own", rate=l["month"] / row["hours"]) for l in lines[x] if l["month"]),
				key=lambda l: -l["rate"])
		parts = {}
		for l in row["lines"]:
			if l["kind"] != "wage":
				parts[l["name"]] = parts.get(l["name"], 0) + l["rate"]
		row["parts"] = [dict(name=n, rate=v) for n, v in parts.items()]
		if row["wage"] and row["hours"]:
			row["parts"].insert(0, dict(name=PERSON, rate=row["wage"]))
		ok = p.get("ok")
		row["state"] = ("empty" if not row["rate"] else "wait" if not ok else
			"changed" if abs(row["rate"] - ok["rate"]) > ok["rate"] * DRIFT / 100 else "ok")
	return dict(places=places, personHours=round(person_hours, 1), costs=monthly, readings=readings, lost=lost, over=over,
		total=sum(monthly.values()) + sum(o["wear"] + o["fund"] for o in own.values()),
		cats={c["id"]: sum(monthly[x["id"]] for x in doc["costs"] if x["cat"] == c["id"]) for c in doc["cats"]},
		wear=sum(o["wear"] for o in own.values()), fund=sum(o["fund"] for o in own.values()),
		waiting=[k for k, v in places.items() if v["state"] in ("wait", "changed")])


def _assets():
	since = get_first_day(add_months(nowdate(), -24))
	return frappe.db.sql("""select g.voucher_no journal, min(g.posting_date) date, sum(g.debit) amount, j.user_remark remark,
		a.account_name, a.account_number number from `tabGL Entry` g
		join `tabJournal Entry` j on j.name=g.voucher_no and j.docstatus=1 join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.debit>0 and g.posting_date>=%s and a.root_type='Asset'
		and (a.account_type='Fixed Asset' or a.account_number like '215%%' or a.account_number like '218%%' or a.account_number like '204%%')
		group by g.voucher_no, a.name, j.user_remark order by date""", (api._company(), since), as_dict=True)


def _label(account):
	from atelier.simple import _plain_account
	return _plain_account(account)


def suggestions(doc, paid, month, old=None, cancelled=(), last=None):
	"""What the books and the old settings know and the page does not hold yet. Each row says where it comes from."""
	from atelier import cost_sources
	from atelier.costing import WAGES, effective_fund
	from atelier.expenses import _clean
	rows, seen = [], set(doc.get("skip") or [])
	producers = {k: [p["id"] for p in doc["places"] if role(p) == k] for k in ROLES}
	cat = next((c["id"] for c in doc["cats"] if c["id"] != WAGES), None)
	wages = WAGES if any(c["id"] == WAGES for c in doc["cats"]) else cat
	used = {x.get("asset") for x in [*doc["places"], *doc["costs"]] if x.get("asset")}
	prices = [p["price"] for p in doc["places"] if not p.get("asset") and not p.get("pieces")]
	prices += [b["amount"] for x in [*doc["places"], *doc["costs"]] for b in x.get("pieces") or []]
	bought = _assets()
	for a in bought:
		name = _clean(a.remark)[:100] or a.account_name
		if a.journal in used:
			continue
		same = next((x for x in prices if abs(x - a.amount) < 1), None)
		if same is not None:
			prices.remove(same)  # typed by hand before: it is this purchase
			continue
		if str(a.number or "").startswith(("2181", "2182", "2184", "204")):
			if cat:
				rows.append(dict(key="asset:" + a.journal, kind="add", name=name, amount=a.amount / doc["life"],
					note=f"اشتريته في «المال»، ويُحسب على {doc['life']} شهرًا",
					cost=dict(name=name, cat=cat, freq="n", gear=True, bought=str(a.date)[:7], amount=flt(a.amount), every=min(120, doc["life"]), to="all", asset=a.journal)))
		else:
			rows.append(dict(key="asset:" + a.journal, kind="machine", name=name, amount=flt(a.amount), note="ماكينة مشتراة في «المال»",
				place=dict(name=name, price=flt(a.amount), bought=str(a.date)[:7], perDay=doc["open"], asset=a.journal, buys=[])))
	covered = {c["account"] for c in doc["costs"] if c["freq"] == "avg"}
	written = {}
	for c in doc["costs"]:
		written.setdefault(subject(c["name"]) or ("الأجور" if c["cat"] == WAGES else None), []).append(c)
	accounts = {a.name: a for a in frappe.get_all("Account", dict(name=["in", list(paid) or [""]], company=api._company()),
		["name", "account_name", "account_number", "account_type"])}
	found, old = set(), old or {}
	staff = int(sum(x.get("count", 1) for x in old.get("team") or []) + (old.get("workers") if old.get("operator") else 0) or 1)
	for code, months in paid.items():
		a = accounts.get(code)
		read = rhythm(months, month)
		if not a or not read:
			continue
		about = subject(a.account_name)
		if code in covered:
			found.add(about)
			continue
		if not is_monthly(a):
			continue
		found.add(about)
		label = _label(a.account_name)
		typed = [c for c in written.get(about, []) if c["freq"] != "avg"] if about else []
		if any("card:" + c["id"] in paid for c in typed):
			continue  # its own payments are known one by one: the rest of the account is something else
		if len(typed) > 1:
			continue  # several salaries written by name say more than one total
		target = wages if about == "الأجور" else cat
		if not target:
			continue
		row = dict(key="account:" + code, kind="add", name=label, amount=read["amount"], read=read,
			cost=dict(people=staff if about == "الأجور" else 1, name=label, cat=target, freq="avg", account=code, amount=0, span=0, to="all"))
		if typed:
			c = typed[0]
			if abs(c["amount"] / c["every"] - read["amount"]) < 1:
				continue  # the books say the same
			row.update(kind="replace", name=c["name"], was=c["amount"] / c["every"],
				cost=dict(c, freq="avg", account=code, amount=0, every=1, span=0))
		rows.append(row)
	# a bill typed by hand that is paid at another price: which figure is right is the manager's to say. Wages stay as agreed,
	# since a payment may be an advance
	for c in doc["costs"]:
		read = None if c["freq"] == "avg" or c["cat"] == WAGES or lasts(c) else rhythm(paid.get("card:" + c["id"], {}), month, c["every"])
		was = c["amount"] / c["every"]
		if read and abs(read["amount"] - was) > was * DRIFT / 100:
			account = (last or {}).get(c["id"], {}).get("account")
			if account:
				rows.append(dict(key=f"paid:{c['id']}:{round(read['amount'])}", kind="replace", name=c["name"], amount=read["amount"], was=was, read=read,
					cost=dict(c, freq="avg", account=account, every=1, span=c["every"])))
	if old and not written.get("الأجور") and "الأجور" not in found and wages:
		people = [("أجر " + x["name"], x["amount"] * x.get("count", 1), producers["design"], x.get("count", 1)) for x in old.get("team") or []]
		if old.get("operator") and old.get("workers"):
			people.append(("أجر الطباعة", old["operator"] * old["workers"], producers["roll"] + producers["sheet"] + producers["offset"] + producers["cut"], old["workers"]))
		for name, amount, to, count in people:
			rows.append(dict(key="wage:" + name, kind="add", name=name, amount=amount, note="من «تكاليف التشغيل» في الإعدادات",
				cost=dict(name=name, cat=wages, people=int(count), freq="m", amount=amount, to=to or "all")))
			found.add("الأجور")
	covered = found | set(written) | {c["name"] for c in doc["costs"]}
	before = cost_sources.suggestions(doc, [(a.date, flt(a.amount)) for a in bought], covered, month, api._company(),
		[dict(id=r["key"], name=r["name"]) for r in rows if r["kind"] == "machine"])
	rows = cost_sources.merges(doc) + rows + before + cost_sources.aims(doc)
	found |= {subject(r["name"]) for r in before if r["key"] not in seen}
	since = add_months(nowdate(), -12)
	for p in doc["places"]:
		if month_index(month) - month_index(p["bought"]) < 12:
			continue
		actual = sum(b["amount"] for b in p["buys"] if str(b["date"]) >= str(since) and b["journal"] not in cancelled) / 12
		if actual and abs(actual - effective_fund(p)) > effective_fund(p) * .1:
			rows.append(dict(key=f"fund:{p['id']}:{round(actual)}", kind="fund", name="صيانة " + p["name"], amount=actual,
				was=effective_fund(p), note="ما صرفته عليها فعلًا في آخر 12 شهرًا", place=p["id"]))
	missing = [dict(key="missing:" + k, name=k, every=every) for k, every in ESSENTIAL.items()
		if k not in found and not written.get(k) and "missing:" + k not in seen]
	return [r for r in rows if r["key"] not in seen], missing


def apply(doc, rows):
	"""Put accepted suggestions into the document. Names stay unique, as the page requires."""
	def unique(name, group):
		names = {x["name"].casefold() for x in doc[group]}
		while name.casefold() in names:
			name = name[:98] + " ·"
		return name

	for r in rows:
		if r["kind"] == "machine":
			doc["places"].append(dict(r["place"], id="p" + frappe.generate_hash(length=10), name=unique(r["name"], "places")))
		elif r["kind"] == "add":
			doc["costs"].append(dict(r["cost"], id="c" + frappe.generate_hash(length=10), name=unique(r["name"], "costs")))
		elif r["kind"] == "replace":
			doc["costs"] = [r["cost"] if c["id"] == r["cost"]["id"] else c for c in doc["costs"]]
		elif r["kind"] == "merge":
			from atelier import cost_sources
			cost_sources.merge(doc, r)
		elif r["kind"] == "fund":
			for p in doc["places"]:
				if p["id"] == r["place"]:
					p["fund"] = round(r["amount"])
		elif r["kind"] in ("price", "part", "aim"):
			p = next((p for p in doc["places"] if p["id"] == r["place"]), None)
			if not p:
				continue
			if r["kind"] == "aim":
				p.update(to=r.get("to") or "all", split=r.get("split"))
				continue
			p["price"] = r["amount"] if r["kind"] == "price" else p["price"] + r["amount"]
			p["pieces"] = [*(p.get("pieces") or []), *r["pieces"]]
			if r.get("bought"):
				p["bought"] = r["bought"]
	return doc


ORDER_WORK = (("design", "التصميم"), ("roll", "طباعة اللفّات"), ("cut", "القص"))


def approved(doc, key):
	"""The approved hour of one kind of work. Several machines of the same kind: weighted by their hours."""
	rows = [p for p in doc["places"] if role(p) == key and p.get("ok")]
	hours = sum(p["ok"]["hours"] for p in rows)
	if not hours:
		return None
	parts = {}
	for p in rows:
		for x in p["ok"]["parts"]:
			parts[x["name"]] = parts.get(x["name"], 0) + x["rate"] * p["ok"]["hours"] / hours
	return dict(rate=round(sum(p["ok"]["rate"] * p["ok"]["hours"] for p in rows) / hours, 2), hours=hours,
		parts=[dict(name=k, rate=v) for k, v in parts.items()], places=[p["name"] for p in rows])


def order_rates(own, doc):
	"""The hour prices of `labour` with the approved ones in their place. A kind of work with no approved machine
	keeps the old price; the operator's wage is inside the machine's hour, so it is not added a second time."""
	if not (doc.get("orders") or {}).get("on"):
		return own
	design, roll, cut = (approved(doc, k) for k, _ in ORDER_WORK)
	out = dict(own, unified=True)
	if design:
		out.update(designRate=design["rate"], parts=design["parts"], productiveHours=design["hours"], detailed=True, manualHour=0, designApproved=True)
	if roll or cut:
		out.update(printRate=0, setupRate=roll["rate"] if roll else own["printRate"], printConfigured=True, finishConfigured=True,
			machineRate=roll["rate"] if roll else old_hour(own, "roll"), finishRate=cut["rate"] if cut else old_hour(own, "cut"))
	return out


def person_hour(doc):
	"""The wage inside an approved hour, without its machine: work done by hand costs the person's time only."""
	if not (doc.get("orders") or {}).get("on"):
		return 0
	for key in ("cut", "roll", "design"):
		for part in (approved(doc, key) or {}).get("parts", []):
			if part["name"] == PERSON and part["rate"] > 0:
				return part["rate"]
	return 0


def old_hour(own, key):
	"""What an hour costs in orders today, with the operator."""
	if key == "design":
		return own["designRate"]
	rate, known, default = (own["machineRate"], own["printConfigured"], 500) if key == "roll" else (own["finishRate"], own["finishConfigured"], 350)
	return own["printRate"] + (rate if rate or known else default)


def orders_view(doc, own, missing, calc=None):
	"""The old hour of each kind of work beside the one the page proposes. A machine whose worker has no wage yet
	is not offered: its hour would look cheaper than it is."""
	rows, places = [], (calc or {}).get("places") or {}
	for key, label in ORDER_WORK:
		new = approved(doc, key)
		mine = [p for p in doc["places"] if role(p) == key and places.get(p["id"], {}).get("rate")]
		whole = [p for p in mine if not places[p["id"]]["noWage"]]
		hours = sum(places[p["id"]]["hours"] for p in whole)
		rows.append(dict(key=key, label=label, now=round(old_hour(own, key), 2), next=new and new["rate"], places=new["places"] if new else [],
			offer=round(sum(places[p["id"]]["rate"] * places[p["id"]]["hours"] for p in whole) / hours, 2) if hours else None,
			machines=[p["name"] for p in mine], lacking=[p["name"] for p in mine if p not in whole],
			waiting=any(role(p) == key and not p.get("ok") for p in doc["places"])))
	state = doc.get("orders") or {}
	return dict(on=bool(state.get("on")), since=state.get("since"), rows=rows, noWages=any(m["name"] == "الأجور" for m in missing),
		ready=any(r["next"] for r in rows) and not any(m["name"] == "الأجور" for m in missing))
