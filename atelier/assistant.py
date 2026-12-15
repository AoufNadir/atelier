"""Company-scoped manager enquiries. All values are computed locally."""
import re
from decimal import Decimal as D, ROUND_CEILING


def fmt(amount):
	return f"{amount:,.2f}".rstrip("0").rstrip(".")


def inventory(items):
	rows = []
	for item in items:
		minimum = D(str(item["safety_stock"]))
		free = D(str(item["available"]))
		if minimum <= free:
			continue
		short = minimum-free
		rows.append((free/minimum,f'{item["item_name"]} · المتاح {fmt(free)}، النقص {fmt(short)} {item["uom"]}'))
	rows.sort()
	unset = sum(not i["safety_stock"] for i in items)
	note = f" · {unset} دون حد أدنى" if unset else ""
	return dict(title="مشتريات المخزون", summary=f"{len(rows)} مواد تحتاج تموينًا بعد طرح المحجوز"+note,
		lines=[x[1] for x in rows[:8]],path="/stock",flag="empty" if rows and not rows[0][0] else "low" if rows else "")


def production(orders,today):
	due = sorted([row for row in orders if row.get("delivery_date")],
		key=lambda r:(str(r["delivery_date"]),str(r.get("atelier_due_time") or "99"),r["name"]))
	late = sum(str(r["delivery_date"])<today for r in due)
	now = sum(str(r["delivery_date"])==today for r in due)
	note = f" · {len(orders)-len(due)} دون موعد" if len(due)<len(orders) else ""
	return dict(title="أولويات التسليم",summary=f"{len(orders)} طلبات مؤكدة مفتوحة · {late} متأخرة · {now} اليوم"+note,
		lines=[f'{r["delivery_date"] or "دون موعد"} {str(r.get("atelier_due_time") or "")[:5]} · {r.get("atelier_subject") or r["name"]} · {r["customer_name"]}'
			for r in (due+[r for r in orders if not r.get("delivery_date")])[:8]],path="/orders",
		flag="late" if late else "due" if now else "")


def load_stock():
	from atelier import api
	return inventory(api.stock(workshop=1)["items"])


def load_orders(company,today):
	import frappe
	from atelier import api
	api._require("Sales Order")
	rows = frappe.get_list("Sales Order",filters={"company":company,"docstatus":1,"status":["not in",["Closed","Completed","Cancelled"]],
		"per_delivered":["<",100]},fields=["name","customer_name","delivery_date","atelier_due_time","atelier_subject","atelier_archived"],limit_page_length=0)
	return production([r for r in rows if not r.atelier_archived],today)


def receivables(rows,today,currency):
	accounts = {}
	for r in rows:
		if r["currency"]!=currency:
			raise ValueError("currency")
		balance,overdue = accounts.setdefault(r["customer"],[D(0),D(0)])
		due = r.get("due_date")
		value = D(str(r["outstanding_amount"]))
		accounts[r["customer"]] = [balance+value,overdue+(value if due and str(due)<today else 0)]
	ranked = sorted(accounts.items(),key=lambda x:(-x[1][1],-x[1][0],x[0]))
	return dict(title="فواتير العملاء المفتوحة",summary=f'{len(accounts)} عملاء · المتبقي {fmt(sum(x[0] for x in accounts.values()))} {currency}',
		lines=[f'{name} · {fmt(value)} {currency}'+(f" منها {fmt(late)} متأخرة" if late else "") for name,(value,late) in ranked[:8]],
		path="/customers",flag="overdue" if ranked and ranked[0][1][1] else "")


def load_clients(company,today,currency):
	import frappe
	from atelier import api
	api._require("Customer")
	api._require("Sales Invoice")
	rows = frappe.get_list("Sales Invoice",filters={"company":company,"docstatus":1,"outstanding_amount":[">",0]},
		fields=["customer","currency","due_date","outstanding_amount"],limit_page_length=0)
	return receivables(rows,today,currency)


def financials(values,start,end,currency):
	income = D(str(values.get("Income",0)))
	expense = -D(str(values.get("Expense",0)))
	net = income-expense
	return dict(title="النتيجة المحاسبية",summary=f'{start} — {end} · {"خسارة" if net<0 else "صافي النتيجة"} {fmt(abs(net))} {currency}',
		lines=[f"الإيرادات {fmt(income)} · المصاريف {fmt(expense)} {currency}","حسب القيود المسجّلة فقط، دون الطلبات غير المفوترة."],
		path="/reports",flag="loss" if net<0 else "")


def load_finance(company,start,end,currency):
	import frappe
	from atelier import api
	api._require("GL Entry")
	values = frappe.db.sql("""select a.root_type,sum(g.credit-g.debit)
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.posting_date between %s and %s
		and a.root_type in ('Income','Expense') group by a.root_type""",(company,start,end))
	return financials(dict(values),start,end,currency)
