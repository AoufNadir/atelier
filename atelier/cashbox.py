"""Seller cash boxes: cash a seller collects goes to their own box until the manager confirms the handover.

- each seller gets one Cash account («صندوق <name>») created on first use, next to the company cash account;
- only cash collections go there: CCP and bank go straight to their accounts;
- «سلّمت الصندوق» records a pending handover (what the books say and what the seller counted);
- the manager confirms (money moves to the main cash, any difference is booked under the seller's name) or refuses.
Pending handovers are kept in a default (a small list), the money only moves on confirmation."""

import json

import frappe
from frappe import _
from frappe.utils import flt, get_first_day, get_fullname, now_datetime, nowdate

KEY = "atelier_handovers"


def _company():
	from atelier.api import _company

	return _company()


def _list():
	try:
		return json.loads(frappe.db.get_default(KEY) or "[]")
	except ValueError:
		return []


def _locked_list():
	"""The handovers as they are now, held until the end of the request: two people never answer the same one twice."""
	frappe.db.sql("select name from `tabCompany` where name=%s for update", _company())
	stored = frappe.db.sql("select defvalue from `tabDefaultValue` where defkey=%s and parent='__default' for update", KEY)
	try:
		return json.loads(stored[0][0] or "[]") if stored else []
	except ValueError:
		return []


def _save(rows):
	frappe.db.set_default(KEY, json.dumps(rows[:300], ensure_ascii=False))


def _balance(account):
	return flt(frappe.db.sql("select sum(debit - credit) from `tabGL Entry` where is_cancelled=0 and account=%s", account)[0][0])


def box_of(user, create=False):
	"""The seller's cash account, or None."""
	acc = frappe.db.get_default("atelier_box", parent=user)
	if acc and frappe.db.exists("Account", acc):
		return acc
	if not create:
		return None
	company = _company()
	main = frappe.get_cached_value("Company", company, "default_cash_account")
	parent = frappe.db.get_value("Account", main, "parent_account") if main else None
	if not parent:
		parent = frappe.db.get_value("Account", {"company": company, "account_type": "Cash", "is_group": 1}) or \
			frappe.db.get_value("Account", {"company": company, "root_type": "Asset", "is_group": 1, "parent_account": ["is", "set"]})
	# the box belongs to the user id: two sellers with the same display name never share one
	name = (_("صندوق") + " " + (get_fullname(user) or user))[:100]
	if frappe.db.exists("Account", {"company": company, "account_name": name}):
		name = f"{name} ({user})"[:140]
	existing = frappe.db.get_value("Account", {"company": company, "account_name": name, "is_group": 0})
	if existing and not frappe.db.sql("select 1 from `tabDefaultValue` where defkey='atelier_box' and defvalue=%s and parent!=%s", (existing, user)):
		acc = existing
	else:
		doc = frappe.get_doc({"doctype": "Account", "company": company, "account_name": name, "parent_account": parent,
			"account_type": "Cash", "is_group": 0, "root_type": "Asset"})
		doc.flags.ignore_permissions = True
		doc.insert()
		acc = doc.name
	frappe.db.set_default("atelier_box", acc, parent=user)
	return acc


def cash_diff_account(company=None):
	"""Shortages and surpluses of a cash box: their own expense account («فروق الصندوق»), not the currency
	round-off account (on the Algerian chart that one is a foreign-exchange gain, 766)."""
	company = company or _company()
	acc = frappe.db.get_default("atelier_cash_diff_account")
	if acc and frappe.db.get_value("Account", acc, "company") == company:
		return acc
	name = _("فروق الصندوق")
	acc = frappe.db.get_value("Account", {"company": company, "account_name": name, "is_group": 0})
	if not acc:
		root = frappe.db.get_value("Account", {"company": company, "root_type": "Expense", "is_group": 1, "parent_account": ["in", ["", None]]}) \
			or frappe.db.get_value("Account", {"company": company, "root_type": "Expense", "is_group": 1})
		# «autres charges» (65) on the Algerian chart when it exists, else the last expense group
		parent = frappe.db.get_value("Account", {"company": company, "root_type": "Expense", "is_group": 1, "account_number": ["like", "65%"]}, order_by="lft asc") \
			or frappe.db.get_value("Account", {"company": company, "root_type": "Expense", "is_group": 1, "parent_account": root}, order_by="lft desc") or root
		if not parent:
			return frappe.get_cached_value("Company", company, "round_off_account")
		doc = frappe.get_doc({"doctype": "Account", "company": company, "account_name": name, "parent_account": parent, "is_group": 0, "root_type": "Expense"})
		doc.flags.ignore_permissions = True
		doc.insert()
		acc = doc.name
	frappe.db.set_default("atelier_cash_diff_account", acc)
	return acc


def all_boxes():
	return [r[0] for r in frappe.db.sql("select defvalue from `tabDefaultValue` where defkey='atelier_box'") if r[0] and frappe.db.exists("Account", r[0])]


def cash_to(user):
	"""Where a seller's cash collection goes: their box (sellers only; the manager collects into the main cash)."""
	from atelier.simple import app_role

	return box_of(user, create=True) if app_role(user) == "sales" else None


def main_cash():
	from atelier.api import all_modes, _cash_account

	company = _company()
	for v, _l in all_modes():
		a = _cash_account(v, company)
		if a and frappe.db.get_value("Account", a, "account_type") == "Cash" and a not in all_boxes():
			return a
	return frappe.get_cached_value("Company", company, "default_cash_account")


def _cut(h):
	"""The exact moment a handover was counted («at» is kept to the second, too coarse to split two payments)."""
	return (h.get("until") or h["at"]) if h else None


def _since(user):
	last = next((h for h in _list() if h["user"] == user and h["status"] == "done"), None)
	return _cut(last)


def _collections(acc, since=None, limit=50):
	cond, args = "", [acc]
	if since:
		cond, args = " and pe.creation > %s", [acc, since]
	return frappe.db.sql(f"""select pe.name, pe.posting_date, pe.party_name, pe.paid_amount, pe.atelier_order as orders,
		(select reference_name from `tabPayment Entry Reference` r where r.parent=pe.name limit 1) as ref
		from `tabPayment Entry` pe where pe.docstatus=1 and pe.payment_type='Receive' and pe.paid_to=%s{cond}
		order by pe.creation desc limit {int(limit)}""", args, as_dict=True) if frappe.db.has_column("Payment Entry", "atelier_order") else \
		frappe.db.sql(f"""select pe.name, pe.posting_date, pe.party_name, pe.paid_amount from `tabPayment Entry` pe
		where pe.docstatus=1 and pe.payment_type='Receive' and pe.paid_to=%s{cond} order by pe.creation desc limit {int(limit)}""", args, as_dict=True)


def _moves(acc, after=None, until=None, limit=300):
	"""Everything that entered or left a box, newest first: payments, money given back, the manager's own entries.
	The handovers themselves are left out. Cancelled documents are not here: their money is not in the box either."""
	cond, args = "", {"acc": acc, "limit": limit, "after": after, "until": until,
		"entries": [h["entry"] for h in _list() if h.get("entry") and h["account"] == acc] or [""]}
	if after:
		cond += " and g.creation > %(after)s"
	if until:
		cond += " and g.creation <= %(until)s"
	rows = frappe.db.sql(f"""select g.voucher_type, g.voucher_no, sum(g.debit - g.credit) amount, min(g.creation) at from `tabGL Entry` g
		where g.is_cancelled=0 and g.account=%(acc)s and g.voucher_no not in %(entries)s{cond}
		group by g.voucher_type, g.voucher_no having abs(amount) > 0.004 order by at desc, g.voucher_no desc limit %(limit)s""", args, as_dict=True)
	paid = [r.voucher_no for r in rows if r.voucher_type == "Payment Entry"]
	tag = "pe.atelier_order" if frappe.db.has_column("Payment Entry", "atelier_order") else "null"
	info = {p.name: p for p in frappe.db.sql(f"""select pe.name, pe.party_name, {tag} tag, (select coalesce(if(r.reference_doctype='Sales Order', r.reference_name, null),
		(select i.sales_order from `tabSales Invoice Item` i where i.parent=r.reference_name and ifnull(i.sales_order, '')!='' limit 1))
		from `tabPayment Entry Reference` r where r.parent=pe.name order by r.idx limit 1) ref from `tabPayment Entry` pe where pe.name in %s""", [paid or [""]], as_dict=True)}
	orders = {p.name: p.tag or p.ref for p in info.values()}
	subjects = dict(frappe.get_all("Sales Order", filters={"name": ["in", [o for o in orders.values() if o] or [""]]}, fields=["name", "atelier_subject"], as_list=True))
	for r in rows:
		p = info.get(r.voucher_no)
		r.amount = flt(r.amount, 2)
		r.at = str(r["at"])[:19]
		r.party = p.party_name if p else None
		r.order = orders.get(r.voucher_no) if orders.get(r.voucher_no) in subjects else None
		r.what = subjects.get(r.order) if r.order else None
		if not p:
			r.what = ((frappe.db.get_value(r.voucher_type, r.voucher_no, "user_remark") if r.voucher_type == "Journal Entry" else None) or "").strip()[:140] or None
	return rows


def _mine(h):
	return {k: h.get(k) for k in ("id", "at", "recorded", "counted", "diff", "reason", "count", "status", "by", "done_at", "note")}


@frappe.whitelist()
def my_box():
	"""What the seller holds now, what waits for the manager, and every past handover with its answer."""
	user = frappe.session.user
	acc = box_of(user)
	mine = [h for h in _list() if h["user"] == user]
	pending = next((h for h in mine if h["status"] == "pending"), None)
	last = next((h for h in mine if h["status"] == "done"), None)
	# money given to the manager is no longer «in hand», even though the books move it only on confirmation
	hand = round(_balance(acc) - (flt(pending["recorded"]) if pending else 0), 2) if acc else 0
	moves = _moves(acc, _cut(pending or last)) if acc else []
	today = [r for r in _moves(acc, nowdate()) if r.amount > 0] if acc else []
	month = str(get_first_day(nowdate()))
	return {"account": acc, "name": get_fullname(user), "hand": hand, "moves": moves, "today": today, "today_total": round(sum(r.amount for r in today), 2),
		# a payment of an earlier handover corrected afterwards changes the box without being a move of this period
		"other": round(hand - sum(r.amount for r in moves), 2), "pending": _mine(pending) if pending else None,
		"handovers": [_mine(h) for h in mine],
		"month_diff": round(sum(flt(h["diff"]) for h in mine if h["status"] == "done" and h["at"] >= month), 2)}


@frappe.whitelist()
def my_box_order(order):
	"""What is left on the order of a payment, for the seller who collected it."""
	from atelier.api import _order_rows

	rows = _order_rows({"name": order}, 1)
	if not rows or rows[0].grand_total is None:
		return None
	return {"left": None if rows[0].price_pending else max(0, round(flt(rows[0].grand_total) - flt(rows[0].paid), 2))}


@frappe.whitelist()
def my_handover(id):
	"""The payments one of my handovers covered."""
	mine = [h for h in _list() if h["user"] == frappe.session.user]
	h = next((x for x in mine if x["id"] == id), None)
	if not h:
		frappe.throw(_("هذا التسليم غير موجود"), frappe.PermissionError)
	before = next((x for x in mine[mine.index(h) + 1:] if x["status"] == "done"), None)  # the list is newest first
	return _moves(h["account"], _cut(before), _cut(h))


@frappe.whitelist(methods=["POST"])
def withdraw_handover(id):
	"""The seller takes back a handover the manager has not answered yet: no money moved, so nothing is left behind."""
	rows = _locked_list()
	h = next((x for x in rows if x["id"] == id and x["user"] == frappe.session.user), None)
	if not h:
		frappe.throw(_("هذا التسليم غير موجود"), frappe.PermissionError)
	if h["status"] != "pending":
		frappe.throw(_("أجاب المدير على هذا التسليم. حدّث الصفحة."))
	_save([x for x in rows if x["id"] != id])
	return True


@frappe.whitelist(methods=["POST"])
def hand_over(counted, reason=None, expected=None):
	user = frappe.session.user
	acc = box_of(user)
	if not acc:
		frappe.throw(_("لا يوجد صندوق باسمك بعد"))
	rows = _locked_list()
	if any(h["user"] == user and h["status"] == "pending" for h in rows):
		frappe.throw(_("لديك تسليم بانتظار تأكيد المدير"))
	recorded, counted = round(_balance(acc), 2), round(flt(counted), 2)
	if expected not in (None, "") and abs(recorded - flt(expected)) >= 0.01:
		frappe.throw(_("تغيّر ما في صندوقك أثناء العدّ. راجع المبلغ ثم أرسل."))
	if recorded <= 0 and counted <= 0:
		frappe.throw(_("الصندوق فارغ"))
	if counted < 0:
		frappe.throw(_("المبلغ غير صحيح"))
	moment = str(now_datetime())
	row = {"id": frappe.generate_hash(length=10), "user": user, "name": get_fullname(user), "account": acc, "at": moment[:19], "until": moment,
		"recorded": recorded, "counted": counted, "diff": round(counted - recorded, 2), "reason": (reason or "").strip()[:200],
		"count": len(_collections(acc, _since(user), 500)), "status": "pending"}
	_save([row] + rows)
	return row


@frappe.whitelist()
def boxes():
	from atelier.simple import _manager_only

	_manager_only()
	pend = [h for h in _list() if h["status"] == "pending"]
	out = [{"account": a, "label": frappe.db.get_value("Account", a, "account_name"), "balance": _balance(a),
		"pending": next((h["id"] for h in pend if h["account"] == a), None)} for a in all_boxes()]
	return {"pending": pend, "boxes": out, "main": main_cash(), "recent": [h for h in _list() if h["status"] != "pending"][:10]}


def _find(id):
	rows = _locked_list()
	h = next((x for x in rows if x["id"] == id and x["status"] == "pending"), None)
	if not h:
		frappe.throw(_("هذا التسليم لم يعد بانتظار التأكيد"))
	return rows, h


@frappe.whitelist(methods=["POST"])
def confirm_handover(id):
	"""Recorded amount leaves the seller's box; the counted amount enters the main cash; the gap is booked
	(round-off account, like the end-of-day closing) with the seller's name in the remark."""
	from atelier.simple import _manager_only

	_manager_only()
	rows, h = _find(id)
	company = _company()
	main = main_cash()
	if not main or main == h["account"]:
		frappe.throw(_("لا يوجد صندوق رئيسي نقدي"))
	recorded, counted, diff = flt(h["recorded"]), flt(h["counted"]), flt(h["diff"])
	cc = frappe.get_cached_value("Company", company, "cost_center")
	lines = []
	if counted > 0:
		lines.append({"account": main, "debit_in_account_currency": counted, "cost_center": cc})
	if recorded > 0:
		lines.append({"account": h["account"], "credit_in_account_currency": recorded, "cost_center": cc})
	elif recorded < 0:
		lines.append({"account": h["account"], "debit_in_account_currency": -recorded, "cost_center": cc})
	if abs(diff) >= 0.01:
		off, occ = cash_diff_account(company), frappe.get_cached_value("Company", company, "round_off_cost_center")
		lines.append({"account": off, "cost_center": occ or cc, "debit_in_account_currency": -diff if diff < 0 else 0,
			"credit_in_account_currency": diff if diff > 0 else 0})
	je = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Contra Entry", "company": company, "posting_date": nowdate(),
		"user_remark": _("تسليم صندوق") + " — " + h["name"] + ((" · " + _("فرق صندوق") + f" {diff:+.2f}" + (" — " + h["reason"] if h["reason"] else "")) if abs(diff) >= 0.01 else ""),
		"accounts": lines})
	je.insert(ignore_permissions=True)
	je.submit()
	h.update({"status": "done", "entry": je.name, "by": get_fullname(frappe.session.user), "done_at": str(now_datetime())[:19]})
	_save(rows)
	return h


@frappe.whitelist(methods=["POST"])
def reject_handover(id, reason=None):
	from atelier.simple import _manager_only

	_manager_only()
	rows, h = _find(id)
	h.update({"status": "rejected", "note": (reason or "").strip()[:200], "by": get_fullname(frappe.session.user), "done_at": str(now_datetime())[:19]})
	_save(rows)
	return h
