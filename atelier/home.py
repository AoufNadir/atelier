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
	board = simple.board2()
	cfg = board["config"]
	cols = {c["id"]: c for c in cfg["columns"]}
	order = [c["id"] for c in cfg["columns"]]
	deliver = simple._deliver_col(cfg)
	# ready to hand over: the «ready» column, or whichever one comes right before the delivery
	before = order[order.index(deliver) - 1] if deliver in order[1:] else None
	aside = {s["id"]: s["name"] for s in cfg.get("statuses") or [] if s.get("aside")}

	jobs, load = [], {}
	for o in board["cards"]:
		if flt(o.get("per_delivered")) >= 100:
			continue
		days = (getdate(o["due"]) - day).days if o.get("due") else None
		if days is not None and days >= 0:
			load[str(o["due"])] = load.get(str(o["due"]), 0) + 1
		waiting = [aside[x] for x in o.get("status") or [] if x in aside]
		if not (waiting or o.get("price_pending") or (days is not None and days <= 1)):
			continue
		total = flt(o.get("grand_total"))
		jobs.append({"name": o["name"], "title": o["title"], "customer": o.get("customer_name"), "customer_id": o.get("customer"),
			"column": (cols.get(o.get("column")) or {}).get("name", ""), "cover": o.get("cover"), "amount": total,
			"left": round(max(0.0, total - flt(o.get("paid"))), 2), "due": str(o["due"]) if o.get("due") else None, "days": days,
			"ready": bool(deliver) and (o.get("column") == before or simple._ready_column(cfg, o.get("column"))),
			"unpriced": bool(o.get("price_pending")), "waiting": waiting})
	jobs.sort(key=lambda r: (r["due"] or "9999", r["name"]))
	owed = _delivered_unpaid(company, day)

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
	receipts = [{"name": p.name, "party": p.party_name or p.party, "customer_id": p.party if p.party_type == "Customer" else None,
		"amount": flt(p.paid_amount), "mode": p.mode_of_payment, "at": str(p.creation)[11:16], "title": p.title}
		for p in frappe.db.sql("""select pe.name, pe.party, pe.party_name, pe.party_type, pe.paid_amount, pe.mode_of_payment, pe.creation,
			so.atelier_subject title from `tabPayment Entry` pe left join `tabSales Order` so on so.name=pe.atelier_order
			where pe.docstatus=1 and pe.payment_type='Receive' and pe.company=%s and pe.posting_date=%s order by pe.creation desc""",
			(company, day), as_dict=True)]
	from atelier.payments import net_payables

	payables = sum(p.amount for p in net_payables())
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
	titles = dict(frappe.get_all("Sales Order", filters={"name": ["in", [e["name"] for e in events if e["kind"] == "card"] or [""]]}, fields=["name", "atelier_subject"], as_list=True))
	for e in events:
		e["title"] = titles.get(e["name"]) or ""
		e["by"] = names.get(e["by"]) or e["by"]

	# an order without a price is already a row of its own, so its summary line is left out
	decisions = [x for x in m["decisions"] if x["kind"] != "unpriced"]
	return {"date": m["date"], "jobs": jobs, "owed_orders": owed, "owed_sum": round(sum(r["left"] for r in owed), 2),
		"archive_unsorted": archive, "decisions": decisions, "receipts": receipts, "columns": cfg["columns"], "deliver_column": deliver,
		"load": load, "calendar": simple.calendar_settings(),
		"money": {"today": round(sum(modes.values()), 2), "today_count": len(receipts), "modes": modes,
			"week": [{"date": d, "amount": round(v, 2)} for d, v in week.items()],
			"in_funds": m["in_funds"], "owed": m["owed"], "owed_old": m["owed_old"], "payables": payables}, "events": events}


def _delivered_unpaid(company, day):
	"""Every delivered order with money still owed on it, the largest first. Read from the books and not from the board,
	which hides archived cards: archiving a card never forgives its debt."""
	from atelier import api

	names = frappe.db.sql_list("""select so.name from `tabSales Order` so where so.docstatus=1 and so.company=%s
		and so.per_delivered >= 100 and so.status != 'Closed' and (so.per_billed < 100 or exists (select 1 from `tabSales Invoice Item` i
			join `tabSales Invoice` si on si.name=i.parent
			where i.sales_order=so.name and si.docstatus=1 and si.outstanding_amount > 0.005))""", company)
	if not names:
		return []
	since = dict(frappe.db.sql("""select i.against_sales_order, max(dn.posting_date) from `tabDelivery Note Item` i
		join `tabDelivery Note` dn on dn.name=i.parent where dn.docstatus=1 and dn.is_return=0 and i.against_sales_order in %s
		group by i.against_sales_order""", [names]))
	out = []
	for o in api._order_rows({"name": ["in", names]}, limit=0):
		left = round(flt(o.grand_total) - flt(o.paid), 2)
		if left > 0.005:
			at = since.get(o.name)
			out.append({"name": o.name, "title": o.atelier_subject or o.name, "customer": o.customer_name, "customer_id": o.customer,
				"amount": flt(o.grand_total), "left": left, "since": (day - getdate(at)).days if at else None})
	return sorted(out, key=lambda r: -r["left"])
