"""Restricted aggregate dashboard. The settlement is a projection, never a journal."""
import frappe
from frappe.utils import nowdate
from atelier import api, simple


def manager():
	if simple.app_role() != "manager":
		frappe.throw("للمدير فقط", frappe.PermissionError)
	api._require("GL Entry")


def eligible(user):
	return (user and user not in ("Administrator", "Guest")
		and frappe.db.exists("User", dict(name=user, enabled=1, user_type="Website User"))
		and not set(frappe.get_roles(user)).difference({"All", "Guest", "Website User"}))


def access_key(company):
	return "tp_partner_" + company


@frappe.whitelist(methods=["POST"])
def partner_access(email):
	manager()
	user = email.strip().lower()
	if user and not eligible(user):
		frappe.throw("اختر حساب موقع مفعّلًا بلا أدوار إضافية")
	frappe.db.set_default(access_key(api._company()),user)
	return user


def owner_lines(company, owner):
	"""The partners' own account line by line: whose it is, the amount (minus when withdrawn), and whether a cash box moved."""
	out=[]
	for note,value,funded in frappe.db.sql("""select j.user_remark,x.credit-x.debit,
			exists(select 1 from `tabJournal Entry Account` c join tabAccount a on a.name=c.account where c.parent=j.name and a.account_type in ('Cash','Bank'))
		from `tabJournal Entry` j join `tabJournal Entry Account` x on x.parent=j.name
		where j.company=%s and j.docstatus=1 and j.posting_date<=%s and x.account=%s""",(company,nowdate(),owner)):
		# «إيداع — [TP-x] …», and the older out-of-pocket entries that begin with the tag itself
		note=note or ""
		key=next((k for k in ("finance","work","outside") if "[TP-"+k+"]" in (note[:len(k)+5],note.partition(" — ")[2][:len(k)+5])),"other")
		out.append((key,float(value),funded))
	return out


def partner_accounts(company):
	"""What each partner put in, took out and is still owed. Founding money comes from the register, the rest from the books."""
	from atelier.expenses import PARTNERS, open_entries
	from atelier.founding import overview

	names={**PARTNERS,"outside":"أشخاص آخرون","other":"غير منسوب لشريك"}
	out={k:dict(key=k,name=n,cash=0,assets=0,later=0,drawn=0,due=0) for k,n in names.items()}
	book=overview()
	for r in book["rows"]:
		if r.kind=="fund" or r.own:
			key=next((k for k,n in PARTNERS.items() if n==r.payer),"other")
			out[key]["cash" if r.kind=="fund" else "assets"]+=float(r.amount or 0)
	for key,value,funded in owner_lines(company,simple.owner_account(create=False) or ""):
		out[key]["later" if value>0 else "drawn"]+=abs(value)
	for e in open_entries(company):
		if e["source"]=="due":
			out[e["partner"]]["due"]+=e["left"]
	# a partner's loan is money to give back, like what he paid for the workshop
	from atelier.capital import open_loans
	for person,left in open_loans(company):
		key=next((k for k,n in PARTNERS.items() if n==person),None)
		if key:
			out[key]["due"]+=left
	# the closing of a year moves the result away: the profit since the start does not count that entry
	profit=frappe.db.sql("""select sum(g.credit-g.debit) from `tabGL Entry` g join tabAccount a on a.name=g.account where g.company=%s and g.is_cancelled=0
		and a.root_type in ('Income','Expense') and g.voucher_type<>'Period Closing Voucher' and g.posting_date<=%s""",(company,nowdate()))[0][0]
	where={k:book.get(k) or 0 for k in ("funds","own","cash","advance")}
	return dict(people=[{k:round(v,2) if isinstance(v,float) else v for k,v in p.items()} for p in out.values()],
		profit=round(float(profit or 0),2),where=where,kinds=book.get("kinds") or {},holder=next((r.payer for r in book["rows"] if r.via),None))


def aggregate(company):
	sql = frappe.db.sql
	def scalar(q, *args):
		return float(sql(q, (company,*args))[0][0] or 0)
	owner = simple.owner_account(create=False) or ""
	cash = scalar("""select sum(g.debit-g.credit) from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and a.account_type in ('Cash','Bank') and g.posting_date<=%s""",nowdate())
	pending = scalar("""select sum(g.credit-g.debit) from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and a.account_number='478'""")
	stock = scalar("""select sum(b.stock_value) from tabBin b join tabWarehouse w on w.name=b.warehouse where w.company=%s""")
	flows = sql("""select sum(g.debit),sum(g.credit) from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and g.is_opening='No' and a.account_type in ('Cash','Bank')
		and g.posting_date between %s and %s and not exists
		(select 1 from `tabJournal Entry` j join `tabJournal Entry Account` x on x.parent=j.name
		where j.name=g.voucher_no and (j.voucher_type='Contra Entry' or x.account=%s))""",
		(company,frappe.utils.get_first_day(frappe.utils.nowdate()),frappe.utils.nowdate(),owner))[0]
	net = {"finance":0,"work":0,"other":0}
	deposits=0
	for key,value,funded in owner_lines(company,owner):
		net[key if key in net else "other"]+=value
		if funded:  # an expense a partner paid himself is his contribution, but it never entered a cash box
			deposits+=max(0,value)
	# Reference snapshot for the matched migration only. Never added to GL balances.
	source=sql("""select user_remark from `tabJournal Entry` where company=%s and docstatus=1
		and name in ('ACC-JV-2026-00001','ACC-JV-2026-00002')""",(company,))
	match={r[0].split(' |')[0] for r in source if r[0]}=={'TP-LOCOR-36/26','TP-CAISSE-20261220'}
	# Attribute only the four matched purchases to the imported opening balance.
	totals = sql("""select
		sum(case when g.is_opening='Yes' then g.debit-g.credit else 0 end),
		sum(case when g.voucher_type='Payment Entry' and g.voucher_no in %s then g.credit-g.debit else 0 end),
		sum(case when p.party_type='Customer' and p.payment_type='Receive' then g.debit-g.credit else 0 end)
		from `tabGL Entry` g join tabAccount a on a.name=g.account
		left join `tabPayment Entry` p on g.voucher_type='Payment Entry' and p.name=g.voucher_no and p.docstatus=1
		where g.company=%s and g.is_cancelled=0 and g.posting_date<=%s and a.account_type in ('Cash','Bank')""",
		(tuple("ACC-PAY-2026-%05d"%n for n in (7,8,12,15)),company,nowdate()))[0]
	start,matched,receipts=[float(v or 0) for v in totals]
	funded=round(start-(matched if match else 0)+deposits,2)
	equipment=[["LOCOR Easyjet 1801","طابعة لفات بعرض 1.80 م",1280000],["SKY CUT V48","قص الملصقات والأشكال",225000],["المكبس الحراري","نقل حراري · 40 × 60 سم",78000],["مكبس الحلقات","تركيب الحلقات · دون ثمن القطع",16000],["Lenovo ThinkCentre M710q","حاسوب التشغيل مع الشاشة والملحقات",52000]] if match else []
	return dict(machines=equipment,estimated_devices=[["حاسوب المصمم","جهاز شخصي مستخدم للعمل",250000],["الهاتف","جهاز شخصي مستخدم للعمل",35000]] if match else [],start=start,matched=matched if match else 0,deposits=deposits,receipts=receipts,
		funded=funded,other=round(cash-funded-receipts,2),reference=match,cash=cash,stock=stock,pending=pending,income=flows[0] or 0,expenses=flows[1] or 0,net=net)


@frappe.whitelist()
def finance_overview():
	manager()
	company=api._company()
	data=dict(aggregate(company),email=frappe.db.get_default(access_key(company)) or "")
	if data["reference"]:
		from atelier.founding_costs import SHOP
		data.update(shop=SHOP,devices={"locor":1280000,"SkyCut":225000,"PC Operateur":52000,"Anneaux":16000,"المكبس الحراري":78000},
			equipment=1651000,fromCash=319000,review=[["مكتب الاستقبال",70000],["طاولة التشطيب",17500],["الزجاج",72000],["الشبكة والأدوات والكابلات والذاكرة",25600]],
			funding=[["أوت",1000000],["نوفمبر",500000],["الماكينة مع الحبر",1308800],["حاسوب التشغيل",52000]],
			initial=2860800,unposted=1391430,overlap=73645,opening=108570,ink=28800)
	from atelier.founding import TABLE
	if frappe.db.exists("DocType",TABLE) and frappe.db.exists(TABLE,{"company":company}):
		data.pop("shop",None)  # the founding register now shows these lines, each with its receipt
	return data


@frappe.whitelist()
def partners():
	"""The partners page: one card each, where their money went, and who may read the summary."""
	manager()
	company=api._company()
	pending=frappe.db.sql("""select sum(g.credit-g.debit) from `tabGL Entry` g join tabAccount a on a.name=g.account
		where g.company=%s and g.is_cancelled=0 and a.account_number='478'""",company)[0][0]
	return dict(partner_accounts(company),pending=float(pending or 0),email=frappe.db.get_default(access_key(company)) or "")


def portal():
	company=frappe.db.get_single_value("Global Defaults","default_company")
	user=frappe.session.user
	if simple.app_role() == "manager":
		manager()
		company=api._company()
	elif user!=frappe.db.get_default(access_key(company)) or not eligible(user):
		frappe.throw("الدخول للشريك المصرّح له فقط", frappe.PermissionError)
	return aggregate(company)
