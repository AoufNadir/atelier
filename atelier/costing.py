"""Cost engine, stage 1: work places, monthly expenses and the breakdown fund. Managers only.

One document per company. Nothing here posts to the books: money already recorded in «المال» is read.
The old work settings (labour.py) stay as they are and feed order pricing until the manager switches it.
The values the page proposes come from cost_proposal.py; a price is used only once it is approved.
"""
import math

import frappe
from frappe.utils import add_months, get_first_day, get_last_day, getdate, nowdate

from atelier import api, cost_proposal, cost_sources
from atelier.calculator import _archive_rows, _store_archive
from atelier.labour import month_index
from atelier.pricing_followup import _key
from atelier.simple import require_cost_admin

FUND_PERCENT = 10
WAGES = "k2"
DEFAULT_CATS = [("k1", "كراء وفواتير"), ("k2", "أجور"), ("k3", "اشتراكات"), ("k4", "أخرى")]


def _empty():
	return dict(rev=0, life=60, days=24, keep=30, workPct=80, machinePct=85, places=[], costs=[], skip=[],
		cats=[dict(id=i, name=n) for i, n in DEFAULT_CATS])


def _storage():
	return _key("costs", api._company())


def _load(lock=False):
	rows = _archive_rows(_storage(), lock)
	doc = rows[0] if rows else _empty()
	for key, value in (("workPct", 80), ("machinePct", 85), ("skip", [])):
		doc.setdefault(key, value)
	for c in doc["costs"]:  # furniture was told from bills by its months only
		c.setdefault("gear", cost_proposal.lasts(c))
	unknown = [c for c in doc["costs"] if c["cat"] == WAGES and "people" not in c]
	if "open" not in doc or unknown:
		old = _old_settings() or {}
		doc.setdefault("open", old.get("hours") or 8)
		# salaries moved here from the old settings before the page asked how many people they pay
		count = {x["name"].casefold(): x.get("count", 1) for x in old.get("team") or []} | {"عمال الطباعة": old.get("workers") or 1}
		for c in unknown:
			c["people"] = int(count.get(c["name"].casefold(), 1))
	return doc


def _number(value, label, maximum=1e9, minimum=0):
	try:
		n = float(value)
	except (TypeError, ValueError):
		n = -1
	if not math.isfinite(n) or not minimum <= n <= maximum:
		frappe.throw(f"راجع {label}")
	return int(n) if n.is_integer() else n


def _whole(value, label, maximum, minimum=1):
	n = _number(value, label, maximum, minimum)
	if not isinstance(n, int):
		frappe.throw(f"راجع {label}: عدد صحيح")
	return n


def _name(value, label, seen):
	name = " ".join(str(value or "").split())
	if not name or len(name) > 100:
		frappe.throw(f"اكتب {label}")
	if name.casefold() in seen:
		frappe.throw(f"الاسم «{name}» مكرر")
	seen.add(name.casefold())
	return name


def _id(value, seen):
	key = str(value or "")
	if not key or len(key) > 40 or not key.replace("-", "").isalnum() or key in seen:
		frappe.throw("تعذّر الحفظ. أعد فتح الصفحة")
	seen.add(key)
	return key


def _items(data, key, limit):
	rows = data.get(key) or []
	if not isinstance(rows, list) or len(rows) > limit or not all(isinstance(r, dict) for r in rows):
		frappe.throw("راجع القائمة: عدد البنود كبير أو غير صالح")
	return rows


def _split(raw, known):
	"""Written shares of a line between works and the whole workshop, or None when the hours decide."""
	if not raw:
		return None
	if not isinstance(raw, dict):
		frappe.throw("راجع نصيب كل عمل")
	if any(k != "all" and k not in known for k in raw):
		return None  # one of the works was deleted
	out = {k: _number(v, "نصيب كل عمل", 100) for k, v in raw.items()}
	if abs(sum(out.values()) - 100) > 0.1:
		frappe.throw("يجب أن يكون مجموع الأنصبة 100٪")
	return out if len(out) > 1 else None


def _pieces(row):
	"""Payments that make up one item, so that none of them is proposed again."""
	out, seen = [], set()
	for b in _items(row, "pieces", 300):
		key = str(b.get("key") or "")[:140]
		if not key or key in seen:
			continue
		seen.add(key)
		out.append(dict(key=key, name=" ".join(str(b.get("name") or "").split())[:140], amount=_number(b.get("amount"), "المبلغ", minimum=-1e9)))
	return out


def _whom(row, known):
	"""`to` and `split` as stored: a list of works, or the whole workshop."""
	split, to = _split(row.get("split"), known), row.get("to")
	if split:
		return ("all" if "all" in split else list(split)), split
	if isinstance(to, list):
		to = [x for x in dict.fromkeys(to) if x in known]
	return to, None


def clean(data, today=None):
	"""Validate a draft coming from the page. Server-owned history is added by `save`."""
	month = (today or nowdate())[:7]
	out = dict(life=_whole(data.get("life", 60), "عمر الماكينة بالأشهر", 600),
		days=_whole(data.get("days", 24), "أيام العمل في الشهر", 31),
		keep=_number(data.get("keep", 30), "نسبة الاستبدال", 100),
		open=_number(data.get("open", 8), "ساعات الدوام في اليوم", 24, 1),
		workPct=_number(data.get("workPct", 80), "الوقت المنتج للعامل", 100, 10),
		machinePct=_number(data.get("machinePct", 85), "الوقت المنتج للماكينة", 100, 10))
	ids, names = set(), set()
	out["cats"] = [dict(id=_id(c.get("id"), ids), name=_name(c.get("name"), "اسم الصنف", names))
		for c in _items(data, "cats", 50)]
	ids, names = set(), set()
	places = []
	for p in _items(data, "places", 100):
		bought = str(p.get("bought") or "")
		month_index(bought)
		if bought > month:
			frappe.throw("تاريخ الشراء في المستقبل")
		per = _number(p.get("perDay"), "ساعات العمل في اليوم (من 1 إلى 24)", 24, 0.25)
		fund = p.get("fund")
		buys, buy_ids = [], set()
		for b in _items(p, "buys", 500):
			day = str(getdate(b.get("date") or nowdate()))
			journal = str(b.get("journal") or "")
			buys.append(dict(id=_id(b.get("id"), buy_ids), date=day, journal=journal,
				name=_name(b.get("name"), "ماذا اشتريت", set()),
				amount=_number(b.get("amount"), "المبلغ", minimum=0.01)))
		role = p.get("role") or ""
		if role and role not in cost_proposal.ROLES:
			frappe.throw("اختر عمل الماكينة")
		places.append(dict(role=role, asset=str(p.get("asset") or ""),
			life=None if p.get("life") in (None, "") else _whole(p["life"], "عمر الماكينة بالأشهر", 600), id=_id(p.get("id"), ids), name=_name(p.get("name"), "اسم الماكينة", names),
			price=_number(p.get("price") or 0, "الثمن"), bought=bought, perDay=per,
			fund=None if fund in (None, "") else _number(fund, "مبلغ الصندوق"), buys=buys,
			pieces=_pieces(p), raw=(p.get("to"), p.get("split"))))
	out["places"] = places
	every = {p["id"] for p in places}
	for p in places:
		to, split = p.pop("raw")
		to, p["split"] = _whom(dict(to=to, split=split), every)
		p["to"] = to if to == "all" or isinstance(to, list) and to and to != [p["id"]] else None
	known, cats = {p["id"] for p in places}, {c["id"] for c in out["cats"]}
	ids, names = set(), set()
	costs = []
	for c in _items(data, "costs", 300):
		freq = c.get("freq")
		if freq not in ("m", "n", "avg") or c.get("cat") not in cats:
			frappe.throw("اختر الصنف وتكرار المصروف")
		to, split = _whom(c, known)
		if to != "all":
			if not isinstance(to, list):
				frappe.throw("اختر على من يُحسب المصروف")
			if not to:
				frappe.throw("اختر مكانًا واحدًا على الأقل")
		account = str(c.get("account") or "") if freq == "avg" else ""
		if freq == "avg" and not frappe.db.exists("Account",
				dict(name=account, company=api._company(), root_type="Expense", is_group=0)):
			frappe.throw("اختر البند من «المال»")
		bought = str(c.get("bought") or "")
		if bought:
			month_index(bought)
			if bought > month:
				frappe.throw("تاريخ الشراء في المستقبل")
		costs.append(dict(id=_id(c.get("id"), ids), name=_name(c.get("name"), "اسم المصروف", names),
			cat=c["cat"], freq=freq, account=account, to=to, split=split if c["cat"] != WAGES else None,
			pieces=_pieces(c), ask=bool(c.get("ask")), bought=bought,
			gear=cost_proposal.lasts(dict(c, every=frappe.utils.cint(c.get("every")) or 1)),
			# for a line read from «المال»: the amount of one payment, used only until the books hold one
			amount=_number(c.get("amount") or 0, "المبلغ") if freq == "avg" else _number(c.get("amount"), "المبلغ"),
			span=_whole(c.get("span") or 0, "المدة", 600, 0), asset=str(c.get("asset") or ""),
			people=_whole(c.get("people") or 1, "عدد العمال", 500),
			every=_whole(c.get("every") or 1, "المدة", 600) if freq == "n" else 1))
	out["costs"] = costs
	return out


def auto_fund(price):
	return round(price * FUND_PERCENT / 100 / 12)


def effective_fund(place):
	return auto_fund(place["price"]) if place.get("fund") is None else place["fund"]


def _ym(index):
	year, month = divmod(index - 1, 12)
	return f"{year:04d}-{month + 1:02d}"


def history(place, old, month):
	"""Month by month record of what was set aside: changing the amount never rewrites the past."""
	amount = effective_fund(place)
	if not old or old.get("created") == month or not old.get("fundLog"):
		return old.get("created", month) if old else month, [dict(start=place["bought"], amount=amount)]
	log = [dict(x) for x in old["fundLog"]]
	if amount != log[-1]["amount"]:
		if log[-1]["start"] == month:
			log[-1]["amount"] = amount
		else:
			log.append(dict(start=month, amount=amount))
	if place["bought"] < log[0]["start"]:
		log[0]["start"] = place["bought"]
	return old["created"], log


def saved_in_fund(place, month):
	log = place.get("fundLog") or [dict(start=place["bought"], amount=effective_fund(place))]
	total = 0
	for index in range(month_index(place["bought"]), month_index(month)):
		at = _ym(index)
		total += next((x["amount"] for x in reversed(log) if x["start"] <= at), log[0]["amount"])
	return total


def compute(doc, month, averages=None, cancelled=()):
	"""Pure arithmetic: what each place costs per month and per hour. Full precision, rounded on screen."""
	averages = averages or {}
	monthly, taken = {}, set()
	for c in doc["costs"]:
		if c["freq"] != "avg":
			monthly[c["id"]] = c["amount"] / c["every"]
			continue
		# an account read by two lines is counted once
		monthly[c["id"]] = 0 if c["account"] in taken else averages.get(c["account"], {}).get("amount", 0)
		taken.add(c["account"])
	hours = {p["id"]: round(p["perDay"] * doc["days"]) for p in doc["places"]}
	share = {p["id"]: {} for p in doc["places"]}
	lost = []
	for c in doc["costs"]:
		targets = [p["id"] for p in doc["places"] if c["to"] == "all" or p["id"] in c["to"]]
		total = sum(hours[x] for x in targets)
		if not total:
			lost.append(c["id"])
			continue
		for x in targets:
			share[x][c["cat"]] = share[x].get(c["cat"], 0) + monthly[c["id"]] * hours[x] / total
	places = {}
	for p in doc["places"]:
		age = max(0, month_index(month) - month_index(p["bought"]))
		ended = age >= doc["life"] and p["price"] > 0
		wear = p["price"] / doc["life"] * (doc["keep"] / 100 if ended else 1)
		fund = effective_fund(p)
		saved = saved_in_fund(p, month)
		spent = sum(b["amount"] for b in p["buys"] if not b["journal"] or b["journal"] not in cancelled)
		total = wear + fund + sum(share[p["id"]].values())
		h = hours[p["id"]]
		places[p["id"]] = dict(age=age, ended=ended, wear=wear, fund=fund, autoFund=auto_fund(p["price"]),
			shared=sum(share[p["id"]].values()), cats=share[p["id"]], total=total, hours=h,
			rate=total / h if h else 0, saved=saved, spent=spent, balance=saved - spent)
	by_cat = {c["id"]: sum(monthly[x["id"]] for x in doc["costs"] if x["cat"] == c["id"]) for c in doc["cats"]}
	return dict(month=month, places=places, costs=monthly, cats=by_cat, lost=lost,
		wear=sum(x["wear"] for x in places.values()), fund=sum(x["fund"] for x in places.values()),
		total=sum(x["total"] for x in places.values()), balance=sum(x["balance"] for x in places.values()),
		averages=averages)


def _linked(doc):
	"""Payments the page already holds elsewhere: in a machine's fund, or as equipment spread over its months."""
	return {b["journal"] for p in doc["places"] for b in p["buys"] if b.get("journal")} | {x["asset"] for x in [*doc["places"], *doc["costs"]] if x.get("asset")}


def _cancelled(journals):
	if not journals:
		return set()
	live = set(frappe.get_all("Journal Entry", filters=dict(name=["in", list(journals)], docstatus=1,
		company=api._company()), pluck="name"))
	return set(journals) - live


def _averages(doc, today=None):
	"""Average of the last three full months of an expense account. Fund purchases are left out:
	the fund is already in the hour cost."""
	today = today or nowdate()
	accounts = {c["account"] for c in doc["costs"] if c["freq"] == "avg"}
	if not accounts:
		return {}
	end = get_last_day(add_months(today, -1))
	linked = list(_linked(doc)) or [""]
	out = {}
	for account in accounts:
		rows = frappe.db.sql("""select date_format(posting_date,'%%Y-%%m') month, sum(debit-credit) amount
			from `tabGL Entry` where company=%s and account=%s and is_cancelled=0 and is_opening='No'
			and voucher_type<>'Period Closing Voucher' and voucher_no not in %s and posting_date<=%s
			group by 1""", (api._company(), account, linked, today), as_dict=True)
		amounts = {r.month: float(r.amount or 0) for r in rows}
		full = [m for m in amounts if m <= str(end)[:7]]
		if not full:
			out[account] = dict(amount=amounts.get(today[:7], 0), months=0)
			continue
		last = month_index(str(end)[:7])
		months = min(3, last - month_index(min(full)) + 1)
		out[account] = dict(amount=sum(amounts.get(_ym(last - i), 0) for i in range(months)) / months, months=months)
	return out


def _book(doc):
	"""What was paid for each line of the page, and its last payment."""
	return cost_proposal.assign(doc, cost_proposal.payments(_linked(doc)))


def _result(doc, book=None):
	"""Today's figures and, in `next`, what the program proposes."""
	month, linked = nowdate()[:7], _linked(doc)
	paid, last = book or _book(doc)
	out = compute(doc, month, _averages(doc), _cancelled(linked))
	out["next"] = cost_proposal.propose(doc, month, paid)
	out["next"]["last"] = last
	for p in doc["places"]:
		out["next"]["places"][p["id"]]["now"] = in_use(p, out["places"][p["id"]]["rate"])
	return out


def in_use(place, old):
	"""The hour price jobs use today: the approved one, else the one in use before this page proposed any.
	A machine added since has none until it is approved."""
	if place.get("ok"):
		return place["ok"]["rate"]
	return place["base"] if "base" in place else old


def _money(doc):
	"""What «المال» already holds, so it is picked and not typed twice."""
	from atelier.expenses import _clean
	since = get_first_day(add_months(nowdate(), -12))
	rows = frappe.db.sql("""select g.voucher_no journal, g.posting_date date, sum(g.debit) amount,
		j.user_remark remark, a.root_type from `tabGL Entry` g
		join `tabJournal Entry` j on j.name=g.voucher_no and j.docstatus=1
		join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.is_opening='No' and g.debit>0 and g.posting_date>=%s
		and (a.root_type='Expense' or (a.root_type='Asset' and (a.account_type='Fixed Asset'
			or a.account_number like '218%%' or a.account_number like '204%%')))
		group by g.voucher_no, g.posting_date, j.user_remark, a.root_type order by g.posting_date desc limit 300""",
		(api._company(), since), as_dict=True)
	linked = _linked(doc)
	out = dict(spend=[], assets=[])
	for r in rows:
		entry = dict(journal=r.journal, date=str(r.date), amount=float(r.amount), name=_clean(r.remark)[:100])
		if r.root_type == "Asset":
			out["assets"].append(entry)
		elif r.journal not in linked and len(out["spend"]) < 60:
			out["spend"].append(entry)
	return out


def _old_settings():
	rows = _archive_rows(_key("wages", api._company()))
	return rows[0] if rows else None


def _accounts(doc):
	"""The same short list as the expense window, plus whatever a saved cost already points to."""
	from atelier.simple import _plain_account
	rows = {a.name: a.account_name for a in api.expense_options()["accounts"]}
	for c in doc["costs"]:
		if c["account"] and c["account"] not in rows:
			rows[c["account"]] = frappe.db.get_value("Account", c["account"], "account_name")
	return [dict(value=k, label=_plain_account(v)) for k, v in rows.items()]


def _view(doc):
	from atelier import ink, labour
	from atelier.studio_production import presses
	old, linked, month = _old_settings(), _linked(doc), nowdate()[:7]
	paid, last = _book(doc)
	rows, missing = cost_proposal.suggestions(doc, paid, month, old, _cancelled(linked), last)
	names = {p["id"]: p["name"] for p in presses(api._company())}
	accounts = _accounts(doc)
	for m in missing:  # the bill typed once is replaced by the books as soon as they hold one
		m["account"] = next((a["value"] for a in accounts if cost_proposal.subject(a["label"]) == m["name"]), "")
	calc = _result(doc, (paid, last))
	return dict(doc=doc, calc=calc, questions=cost_sources.questions(doc, calc["next"], missing), outside=cost_sources.outside(api._company()), suggested=[{k: v for k, v in r.items() if k not in ("cost", "place", "pieces", "split", "to")} for r in rows],
		missing=missing, orders=cost_proposal.orders_view(doc, labour.own_rates(), missing, calc["next"]), drift=cost_proposal.DRIFT,
		ink=[dict(name=names.get(k) or k, rate=v["rate"], pending=v["pending"], cycles=v["cycles"]) for k, v in ink.rates(api._company()).items()],
		money=_money(doc), accounts=accounts,
		canImport=bool(old and not doc["places"] and not doc["costs"]
			and any(old.get(k) for k in ("devices", "expenses"))))


def place_rates():
	"""Hour cost of each work place for the calculator; None when the user may not see costs."""
	from atelier.simple import cost_admin
	if not cost_admin():
		return None
	doc = _load()
	rates = compute(doc, nowdate()[:7], _averages(doc))["places"]
	out = []
	for p in doc["places"]:
		rate = in_use(p, rates[p["id"]]["rate"])
		if rate is not None:
			out.append(dict(id=p["id"], name=p["name"], rate=rate))
	return out


@frappe.whitelist()
def cost_setup():
	require_cost_admin()
	return _view(_load())


@frappe.whitelist(methods=["POST"])
def cost_preview(data):
	"""The same arithmetic on a draft, without saving."""
	require_cost_admin()
	draft, stored = clean(frappe.parse_json(data)), _load()
	old = {p["id"]: p for p in stored["places"]}
	month = nowdate()[:7]
	_approvals(draft, stored, month)
	for p in draft["places"]:
		p["created"], p["fundLog"] = history(p, old.get(p["id"]), month)
	return _result(draft)


def _approvals(draft, stored, month):
	"""Carry over what was approved, and keep the price in use before the first approval."""
	old = {p["id"]: p for p in stored["places"]}
	now = compute(stored, month, _averages(stored))["places"] if any("ok" not in p and "base" not in p for p in old.values()) else {}
	for p in draft["places"]:
		previous = old.get(p["id"])
		p.update({k: previous[k] for k in ("ok", "base") if k in previous} if previous else dict(base=None))
		if previous and "ok" not in p and "base" not in p:
			p["base"] = now[p["id"]]["rate"]


def _keep(doc):
	"""Write the document and forget the hour prices this request already read."""
	_store_archive(_storage(), [doc])
	frappe.local.atelier_order_costs = None
	return doc


def save(data):
	draft = clean(data)
	frappe.db.sql("select name from tabCompany where name=%s for update", api._company())
	stored = _load(lock=True)
	if str(data.get("rev")) != str(stored["rev"]):
		frappe.throw("تغيّرت التكاليف في نافذة أخرى. أعد فتح الصفحة")
	old = {p["id"]: p for p in stored["places"]}
	before = {(p["id"], b["id"]): b for p in stored["places"] for b in p["buys"]}
	month = nowdate()[:7]
	used = set()
	# what the server alone writes: approvals, the price in use before them, and the hidden suggestions
	draft.update({k: stored[k] for k in ("skip", "orders") if k in stored})
	_approvals(draft, stored, month)
	for p in draft["places"]:
		p["created"], p["fundLog"] = history(p, old.get(p["id"]), month)
		for b in p["buys"]:
			journal = b["journal"]
			if not journal:
				continue
			if journal in used:
				frappe.throw("هذه الحركة من «المال» مسجلة مرتين")
			used.add(journal)
			previous = before.get((p["id"], b["id"]))
			if previous and previous["journal"] == journal:
				b["amount"] = previous["amount"]
				continue
			row = frappe.db.sql("""select sum(g.debit) from `tabGL Entry` g join tabAccount a on a.name=g.account
				join `tabJournal Entry` j on j.name=g.voucher_no and j.docstatus=1
				where g.company=%s and g.voucher_no=%s and g.is_cancelled=0 and a.root_type='Expense'""",
				(api._company(), journal))
			if not row or not row[0][0]:
				frappe.throw("الحركة المختارة من «المال» غير متاحة")
			b["amount"] = float(row[0][0])
	for c in draft["costs"]:
		if c["gear"] and not c["bought"]:
			c["bought"] = _bought(c, month)
	draft["rev"] = stored["rev"] + 1
	return _keep(draft)


def _bought(cost, month):
	"""The month furniture was bought: its entry in «المال» or in the founding register, else the month it is written."""
	from atelier.founding import TABLE
	keys = [b["key"][len(cost_sources.KEY):] for b in cost["pieces"] if b["key"].startswith(cost_sources.KEY)]
	day = cost["asset"] and frappe.db.get_value("Journal Entry", cost["asset"], "posting_date") or keys and frappe.db.exists("DocType", TABLE) and min(
		filter(None, frappe.get_all(TABLE, dict(name=["in", keys], company=api._company()), pluck="posting_date")), default=None)
	return min(str(day)[:7], month) if day else month


def replace_journal(old, new, amount, expense):
	"""An entry of «المال» was corrected under a new number: the lines that name it follow, and a price copied from it too.
	Nothing is approved here: a changed price waits for the manager like any other."""
	doc = _load(lock=True)
	rows = [*doc["places"], *doc["costs"]]
	mine = [x for x in rows if x.get("asset") == old]
	buys = [p for p in doc["places"] if any(b.get("journal") == old for b in p["buys"])]
	skip = [k[:-len(old)] + new if k.endswith(":" + old) else k for k in doc.get("skip") or []]
	if not mine and not buys and skip == (doc.get("skip") or []):
		return
	before = float(frappe.db.get_value("Journal Entry", old, "total_debit") or 0)
	for x in mine:
		field = "price" if "price" in x else "amount"
		x["asset"] = new
		if not x.get("pieces") and abs(float(x[field] or 0) - before) < .01:
			x[field] = amount
	for p in buys:  # what is no longer an expense is no longer spent from the machine's fund
		p["buys"] = [dict(b, journal=new, amount=amount) if b.get("journal") == old else b for b in p["buys"] if expense or b.get("journal") != old]
	doc["skip"], doc["rev"] = skip, doc["rev"] + 1
	_keep(doc)


def usual():
	"""What is paid again and again, for the expense window: name, last known amount, and the account it went to."""
	doc = _load()
	paid, last = _book(doc)
	accounts, rows = _accounts(doc), []
	for c in doc["costs"]:
		if cost_proposal.lasts(c):
			continue
		seen, about = last.get(c["id"], {}), cost_proposal.subject(c["name"]) or (c["cat"] == WAGES and "الأجور")
		said = cost_proposal._words(c["name"])
		account = seen.get("account") or c["account"] or next((a["value"] for a in accounts if about and cost_proposal.subject(a["label"]) == about), "") or next(
			(a["value"] for a in accounts if said & cost_proposal._words(a["label"], True)), "")
		amount = seen.get("amount") if c["freq"] == "avg" and seen else c["amount"]
		# one payment covers its months: until they end the line is paid, and the others come first
		covers = (c["span"] or 1) if c["freq"] == "avg" else c["every"]
		done = seen and month_index(nowdate()[:7]) - month_index(seen["date"][:7]) < covers
		if done and c["cat"] == WAGES and c["freq"] != "avg":  # an advance is not the whole wage: the rest is proposed
			left = amount - paid.get("card:" + c["id"], {}).get(nowdate()[:7], 0)
			done, amount = left < amount * .05, left if left >= amount * .05 else amount
		rows.append(dict(id=c["id"], name=c["name"], amount=amount or 0, account=account, wage=c["cat"] == WAGES, paid=seen["date"] if done else ""))
	return sorted(rows, key=lambda r: bool(r["paid"]))


def kinds():
	"""For each expense account: the words that name it, and whether it may be a monthly cost of the workshop. Paper, ink
	and outside work are in the orders, repairs are in the machines."""
	from atelier import gear
	from atelier.labour import EXPENSE_RULES
	tools = gear.tools(api._company())
	words, out = {r["label"]: r["words"] for r in EXPENSE_RULES} | dict(cost_proposal.MORE_SUBJECTS) | {"الأجور": cost_proposal.WAGE_WORDS}, {}
	for a in frappe.get_all("Account", dict(company=api._company(), root_type="Expense", is_group=0), ["name", "account_name", "account_number", "account_type"]):
		out[a.name] = dict(words=gear.TOOL_WORDS if a.name == tools else words.get(cost_proposal.subject(a.account_name), []), monthly=cost_proposal.is_monthly(a))
	return out


def line_named(name):
	"""The line that is paid again and again under this name."""
	name = " ".join(str(name or "").split())[:100].casefold()
	return next((c["id"] for c in _load()["costs"] if c["name"].casefold() == name and not cost_proposal.lasts(c)), None)


def add_repeated(key, name, amount, every, account):
	"""A new line from the expense window: this payment comes back every `every` months, for the whole workshop."""
	doc, name = _load(lock=True), " ".join(str(name or "").split())[:100]
	row = frappe.db.get_value("Account", account, ["account_name", "account_number", "account_type"], as_dict=True)
	if not cost_proposal.is_monthly(row):
		frappe.throw("هذا النوع محسوب في الطلبات أو في الماكينات، فلا يُضاف إلى المصاريف المعتادة")
	if any(c["name"].casefold() == name.casefold() for c in doc["costs"]):
		name = name[:90] + " (يتكرر)"
	wage = cost_proposal.subject(row.account_name) == "الأجور"
	cat = next((c["id"] for c in doc["cats"] if (c["id"] == WAGES) == wage), None) or next((c["id"] for c in doc["cats"] if c["id"] != WAGES), None)
	if not cat:
		cat = "k" + frappe.generate_hash(length=10)
		doc["cats"].append(dict(id=cat, name="مصاريف أخرى"))
	every = _whole(every, "عدد الأشهر", 60)
	doc["costs"].append(dict(id=key, name=name, cat=cat, freq="n" if every > 1 else "m", every=every, amount=amount, to="all", people=1, gear=False))
	save(doc)


def _open(rev):
	"""The stored document, locked, when it is still the one the page shows."""
	frappe.db.sql("select name from tabCompany where name=%s for update", api._company())
	doc = _load(lock=True)
	if str(rev) != str(doc["rev"]):
		frappe.throw("تغيّرت التكاليف في نافذة أخرى. أعد فتح الصفحة")
	return doc


def approve(doc, prices):
	"""Adopt the proposed price of these machines: `prices` is what the manager saw, so nothing else is adopted."""
	calc = _result(doc)
	for p in doc["places"]:
		if p["id"] not in prices:
			continue
		row = calc["next"]["places"][p["id"]]
		if not row["rate"]:
			frappe.throw(f"لا ثمن لساعة «{p['name']}» بعد")
		if abs(row["rate"] - _number(prices[p["id"]], "ثمن الساعة")) > 0.01:
			frappe.throw(f"تغيّر ثمن ساعة «{p['name']}». راجع الرقم الجديد")
		if "ok" not in p and "base" not in p:
			p["base"] = calc["places"][p["id"]]["rate"]
		p["ok"] = dict(rate=row["rate"], hours=row["hours"], parts=row["parts"], date=nowdate(), user=frappe.session.user)
	doc["rev"] += 1
	return _keep(doc)


@frappe.whitelist(methods=["POST"])
def cost_save(data, approve_id=None, price=None):
	require_cost_admin()
	doc = save(frappe.parse_json(data))
	return _view(approve(doc, {approve_id: price}) if approve_id else doc)


@frappe.whitelist(methods=["POST"])
def cost_approve(rev, prices):
	require_cost_admin()
	return _view(approve(_open(rev), frappe.parse_json(prices)))


@frappe.whitelist(methods=["POST"])
def cost_unapprove(rev, place):
	"""Back to the price in use before the approval."""
	require_cost_admin()
	doc = _open(rev)
	for p in doc["places"]:
		if p["id"] == place:
			p.pop("ok", None)
	doc["rev"] += 1
	return _view(_keep(doc))


@frappe.whitelist(methods=["POST"])
def cost_accept(rev, keys):
	"""Add what the program proposed: a purchased machine, an expense read from «المال»…"""
	require_cost_admin()
	doc, keys = _open(rev), set(frappe.parse_json(keys))
	linked = _linked(doc)
	(paid, last), old, cancelled, found = _book(doc), _old_settings(), _cancelled(linked), False
	# machines first, so that a salary goes to the machine it works on
	kinds = ("machine", "price", "merge")
	for machines in (True, False):
		rows, _missing = cost_proposal.suggestions(doc, paid, nowdate()[:7], old, cancelled, last)
		rows = [r for r in rows if r["key"] in keys and (r["kind"] in kinds) == machines]
		found = found or bool(rows)
		doc = cost_proposal.apply(doc, rows)
	if not found:
		frappe.throw("تغيّرت الاقتراحات. أعد فتح الصفحة")
	return _view(save(doc))


# answers kept beside the hidden suggestions: nobody is paid there, whom a wage serves, the daily hours
ANSWERED = ("nowage:", "who:", "hours:")


@frappe.whitelist(methods=["POST"])
def cost_skip(rev, key=None):
	"""Hide a suggestion that does not concern the workshop; without a key, show the hidden ones again."""
	require_cost_admin()
	doc = _open(rev)
	key = str(key or "")[:4000]
	if key.startswith("wage:"):  # nobody is paid for these machines
		new = ["nowage:" + x for x in key[5:].split(",") if any(p["id"] == x for p in doc["places"])]
	elif key.startswith("pay:"):
		new = []
		for c in doc["costs"]:
			if c["id"] == key[4:]:
				c["ask"] = False
				if c["freq"] == "avg":
					c["span"] = c.get("span") or 1
	elif key.startswith("hours:"):  # the manager confirmed the daily hours of these works
		new = ["hours:" + x for x in key[6:].split(",") if any(p["id"] == x for p in doc["places"])]
	else:
		new = [key[:200]] if key else None
	# showing the hidden suggestions again does not forget what the manager answered
	doc["skip"] = list(dict.fromkeys([*doc["skip"], *new]))[-300:] if new is not None else [x for x in doc["skip"] if x.startswith(ANSWERED)]
	doc["rev"] += 1
	return _view(_keep(doc))


@frappe.whitelist(methods=["POST"])
def cost_answer(rev, key, amount=None, every=None, people=None):
	"""One answer to a question of the page: a wage, a bill the books do not hold, how long a payment covers."""
	require_cost_admin()
	doc, key = _open(rev), str(key or "")
	linked = _linked(doc)
	paid = cost_proposal.paid_by_month(doc, linked)
	_rows, missing = cost_proposal.suggestions(doc, paid, nowdate()[:7], _old_settings(), _cancelled(linked))
	calc = cost_proposal.propose(doc, nowdate()[:7], paid)
	ask = next((q for q in cost_sources.questions(doc, calc, missing) if q["key"] == key), None)
	if not ask:
		frappe.throw("أُجيب عن هذا السؤال. أعد فتح الصفحة")
	if ask["kind"] == "pay":
		months = cost_sources.cint_months(every)
		for c in doc["costs"]:
			if c["id"] == key[4:]:
				c["ask"] = False
				if c["freq"] == "avg":
					c["span"] = months
				else:
					c.update(freq="n" if months > 1 else "m", every=months)
		return _view(save(doc))
	amount = _number(amount, "المبلغ", minimum=1)
	wages = any(c["id"] == WAGES for c in doc["cats"])
	other = next((c["id"] for c in doc["cats"] if c["id"] != WAGES), None)
	is_wage = ask["kind"] == "wage" or ask["name"] == "الأجور"
	cat = WAGES if is_wage and wages else other or WAGES
	months = 1 if is_wage else cost_sources.cint_months(every)
	name = ask["name"] if ask["kind"] != "wage" else "أجر مشغّل الماكينات" if len(ask["names"]) > 1 else "أجر من يعمل على " + ask["names"][0][:80]
	taken = {c["name"].casefold() for c in doc["costs"]}
	while name.casefold() in taken:
		name += " ·"
	account = next((a["value"] for a in _accounts(doc) if cost_proposal.subject(a["label"]) == ask["name"]), "") if ask["kind"] == "missing" and not is_wage else ""
	doc["costs"].append(dict(id="c" + frappe.generate_hash(length=10), name=name, cat=cat, amount=amount, people=people or 1, every=months,
		# read from the books as soon as they hold a payment
		freq="avg" if account else "n" if months > 1 else "m", account=account, span=months if account else 0,
		to=key[5:].split(",") if ask["kind"] == "wage" else "all"))
	return _view(save(doc))


@frappe.whitelist(methods=["POST"])
def cost_orders(rev, on, prices=None):
	"""New orders use the hour prices of this page, or go back to «تكاليف التشغيل». Orders already made keep theirs.
	`prices` are the ones the manager saw: they are approved in the same press."""
	from atelier import labour
	require_cost_admin()
	doc, on = _open(rev), frappe.utils.cint(on)
	prices = frappe.parse_json(prices) if prices else None
	if on and prices:
		calc = _result(doc)["next"]["places"]
		if any(k in calc and calc[k]["noWage"] for k in prices):
			frappe.throw("اكتب أجر من يعمل على الماكينة أولًا")
		doc = approve(doc, prices)
	if on:
		linked = _linked(doc)
		_rows, missing = cost_proposal.suggestions(doc, cost_proposal.paid_by_month(doc, linked), nowdate()[:7], _old_settings())
		if not cost_proposal.orders_view(doc, labour.own_rates(), missing)["ready"]:
			frappe.throw("اعتمد ثمن ساعة ماكينة واحدة على الأقل، وأضف الأجور أولًا")
	doc["orders"] = dict(on=bool(on), since=nowdate())
	doc["rev"] += 1
	return _view(_keep(doc))


def _order_doc():
	"""Read once per request."""
	cache, company = frappe.local, api._company()
	if not getattr(cache, "atelier_order_costs", None) or cache.atelier_order_costs[0] != company:
		rows = _archive_rows(_storage())
		cache.atelier_order_costs = (company, rows[0] if rows else {})
	return cache.atelier_order_costs[1]


def for_orders(own):
	"""Called for every order price."""
	doc = _order_doc()
	return cost_proposal.order_rates(own, doc) if doc else own


def person_hour():
	return cost_proposal.person_hour(_order_doc())


def from_old_settings(old, today):
	"""Build the first document from the old work settings. They are only read."""
	from atelier.labour import founding_equipment
	doc, old = _empty(), frappe.parse_json(frappe.as_json(old))
	founding_equipment(old)
	month, hours = today[:7], old.get("hours") or 8
	for n, x in enumerate(old.get("devices") or []):
		start = x.get("start") or month
		doc["places"].append(dict(id=f"d{n}", name=x["name"], price=x["amount"], bought=min(start, month),
			perDay=hours, buys=[],
			# nothing is set aside for the repairs of a telephone
			fund=x.get("reserve") or (0 if any(w in x["name"].casefold() for w in ("هاتف", "phone")) else None)))
	seen = set()

	work = {p["id"]: cost_proposal.role(p) for p in doc["places"]}
	design = [x for x, kind in work.items() if kind == "design"]
	prints = [x for x, kind in work.items() if kind in ("roll", "sheet", "offset", "cut")]

	def add(name, cat, amount, every=1, people=1, to=None):
		while name.casefold() in seen:
			name += " ·"
		seen.add(name.casefold())
		doc["costs"].append(dict(id=f"c{len(doc['costs'])}", name=name[:100], cat=cat, amount=amount,
			every=every, people=int(people), freq="n" if every > 1 else "m", account="", to=to or "all"))

	for x in old.get("team") or []:
		add(x["name"], "k2", x["amount"] * x.get("count", 1), people=x.get("count", 1), to=design)
	if old.get("operator") and old.get("workers"):
		add("عمال الطباعة", "k2", old["operator"] * old["workers"], people=old["workers"], to=prints)
	for x in old.get("expenses") or []:
		add(x["name"], "k1", x["amount"], x.get("period", 1))
	return doc


@frappe.whitelist(methods=["POST"])
def cost_import():
	require_cost_admin()
	stored, old = _load(), _old_settings()
	if stored["places"] or stored["costs"] or not old:
		frappe.throw("لا يمكن النقل: الصفحة فيها بيانات")
	doc = from_old_settings(old, nowdate())
	doc["rev"] = stored["rev"]
	return _view(save(doc))
