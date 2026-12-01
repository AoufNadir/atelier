"""«الرئيسية»: the manager's first screen. Today's deliveries, what is late, what waits for a decision, and the day's
money. Read only; built on the morning summary (simple.morning) and the board."""

import frappe
from frappe.utils import add_days, flt, getdate, nowdate, strip_html


@frappe.whitelist()
def home_today():
	from atelier import api, simple

	m = simple.morning()  # manager only, raises for anyone else
	company = api._company()
	day = getdate(nowdate())
	cfg = simple.get_config()
	cols = {c["id"]: c for c in cfg["columns"]}
	aside = {s["id"] for s in cfg.get("statuses") or [] if s.get("aside")}
	cards = simple.board2()["cards"]

	def card(o, **extra):
		return {"name": o["name"], "title": o["title"], "customer": o.get("customer_name"), "customer_id": o.get("customer"), "column": (cols.get(o.get("column")) or {}).get("name", ""),
			"cover": o.get("cover"), "amount": flt(o.get("grand_total")), "left": round(max(0.0, flt(o.get("grand_total")) - flt(o.get("paid"))), 2), **extra}

	open_cards = [o for o in cards if flt(o.get("per_delivered")) < 100]
	waiting = [card(o, why="waiting") for o in open_cards if set(o.get("status") or []) & aside][:6]
	unpriced = [card(o, why="unpriced") for o in open_cards if o.get("price_pending")][:6]
	owed = sorted((card(o, why="owed") for o in cards if flt(o.get("per_delivered")) >= 100 and o.get("grand_total") is not None
		and flt(o.get("grand_total")) - flt(o.get("paid")) > 0.005), key=lambda r: -r["left"])[:6]
	by_name = {o["name"]: o for o in cards}
	due_today = [{**r, **card(by_name[r["name"]])} if r["name"] in by_name else r for r in m["due_today"]]
	late = [{**r, **card(by_name[r["name"]])} if r["name"] in by_name else r for r in m["late"]]

	# the day's money: what came in (by way of payment), the last seven days, and what is owed both ways
	start = add_days(day, -6)
	rows = frappe.db.sql("""select posting_date, mode_of_payment, sum(paid_amount) from `tabPayment Entry`
		where docstatus=1 and payment_type='Receive' and company=%s and posting_date between %s and %s group by posting_date, mode_of_payment""",
		(company, start, day))
	week = {str(add_days(start, i)): 0.0 for i in range(7)}
	modes = {}
	for d, mode, amount in rows:
		week[str(d)] = week.get(str(d), 0.0) + flt(amount)
		if getdate(d) == day:
			modes[mode or ""] = modes.get(mode or "", 0.0) + flt(amount)
	count_today = frappe.db.count("Payment Entry", {"docstatus": 1, "payment_type": "Receive", "company": company, "posting_date": day})
	payables = flt(frappe.db.sql("""select coalesce(sum(outstanding_amount), 0) from `tabPurchase Invoice`
		where docstatus=1 and company=%s and outstanding_amount > 0.005""", company)[0][0])
	archive = frappe.db.count("Past Work", {"is_archive": 1, "moved_to": ["is", "not set"]}) if frappe.db.has_column("Past Work", "moved_to") else 0

	# what happened lately: card notes and payments, newest first
	events = [{"at": str(c.creation), "text": strip_html(c.content or "")[:140], "kind": "card", "name": c.reference_name, "by": c.owner}
		for c in frappe.get_all("Comment", filters={"reference_doctype": "Sales Order", "comment_type": ["in", ["Info", "Comment"]]},
			fields=["creation", "content", "reference_name", "owner"], order_by="creation desc", limit=6)]
	events += [{"at": str(p.creation), "text": f"دفعة {flt(p.paid_amount):,.0f} دج من {p.party_name}", "kind": "pay", "name": p.name, "by": p.owner}
		for p in frappe.get_all("Payment Entry", filters={"docstatus": 1, "payment_type": "Receive", "company": company},
			fields=["creation", "paid_amount", "party_name", "name", "owner"], order_by="creation desc", limit=6)]
	events = sorted(events, key=lambda e: e["at"], reverse=True)[:6]
	names = {u.name: u.full_name for u in frappe.get_all("User", filters={"name": ["in", list({e["by"] for e in events}) or [""]]}, fields=["name", "full_name"])}
	for e in events:
		e["by"] = names.get(e["by"]) or e["by"]

	return {"date": m["date"], "due_today": due_today, "late": late, "late_count": m["late_count"],
		"waiting": waiting, "unpriced": unpriced, "owed_orders": owed, "archive_unsorted": archive, "decisions": m["decisions"],
		"money": {"today": round(sum(modes.values()), 2), "today_count": count_today, "modes": modes,
			"week": [{"date": d, "amount": round(v, 2)} for d, v in week.items()],
			"in_funds": m["in_funds"], "owed": m["owed"], "owed_old": m["owed_old"], "payables": payables}, "events": events}
