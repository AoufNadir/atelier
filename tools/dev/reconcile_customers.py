"""Read-only local reconciliation. Do not share the raw output publicly."""
import json
import sys

import frappe
from frappe.utils import flt, getdate


def reconcile(end):
	from atelier import api

	company = api._company()
	out = []
	for name, label in frappe.db.sql("""select distinct c.name,c.customer_name from `tabCustomer` c
		join `tabSales Order` o on o.customer=c.name where o.company=%s and o.transaction_date<=%s
		order by c.name""", (company, end)):
		ledger = flt(frappe.db.sql("""select sum(debit-credit) from `tabGL Entry` where company=%s
			and party_type='Customer' and party=%s and is_cancelled=0 and posting_date<=%s""", (company, name, end))[0][0])
		summary, _ = api._commercial_balance(name, company, end, ledger)
		cash = frappe.db.sql("""select p.name,p.posting_date,g.account,sum(g.debit-g.credit) as amount
			from `tabPayment Entry` p join `tabGL Entry` g on g.voucher_type='Payment Entry' and g.voucher_no=p.name
			join `tabAccount` a on a.name=g.account and a.account_type='Cash'
			where p.party_type='Customer' and p.party=%s and p.company=%s and p.docstatus=1
			and g.is_cancelled=0 and p.posting_date<=%s group by p.name,p.posting_date,g.account""",
			(name, company, end), as_dict=True)
		closed = frappe.db.sql("""select name,status,modified,grand_total from `tabSales Order`
			where customer=%s and company=%s and transaction_date<=%s and (docstatus=2 or status='Closed')""",
			(name, company, end), as_dict=True)
		out.append(dict(customer=label, code=name, cash=cash, closed_or_cancelled=closed, **summary))
	return out


if __name__ == "__main__":
	frappe.init(site=sys.argv[1])
	try:
		frappe.connect()
		frappe.db.rollback()
		frappe.db.sql("START TRANSACTION READ ONLY")
		print(json.dumps(reconcile(getdate(sys.argv[2])), default=str, ensure_ascii=True))
	finally:
		frappe.db.rollback()
		frappe.destroy()
