"""Management view only. Service annotations never post or amend accounting documents."""
from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from hashlib import sha256

import frappe
from frappe.utils import get_first_day, get_last_day, getdate, strip_html

from atelier import api, ink
from atelier.calculator import archive_batch, _store_archive
from atelier.partnership import manager
from atelier.pricing_followup import _key

SERVICES = ("design", "print", "other", "unknown")


def amount(x):
    return Decimal(str(x or 0))


def cents(x):
    return int((amount(x)*100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def annotation(company, row):
    return _key("service", company + "|" + row)


@frappe.whitelist(methods=["POST"])
def classify_service(row, service):
    manager()
    company = api._company()
    if service not in SERVICES or not isinstance(row, str):
        frappe.throw("راجع نوع الخدمة")
    if not frappe.db.sql("""select i.name from `tabSales Invoice Item` i
            join `tabSales Invoice` s on s.name=i.parent
            where i.name=%s and s.docstatus=1 and s.company=%s for update""", (row, company)):
        frappe.throw("البند غير متاح")
    _store_archive(annotation(company, row), [service,"reviewed-146"])
    return True


def suggest(r, work):
    if work.get("service") in SERVICES:
        return work["service"]
    text = r.label.lower()
    if r.unit == "تصميم" or "conception" in text or "تصميم" in (r.notes or ""):
        return "design"
    if r.material or r.plan or "impression" in text or ("intérieure" in text and "page" in text):
        return "print"
    if "montage video" in text:
        return "other"
    return "unknown"


def statement(rows, overhead, holds=()):
    # Integer centimes throughout. A missing source never silently becomes a zero cost.
    groups = []
    reasons = list(holds)
    for key in SERVICES:
        items = [r for r in rows if r["service"] == key]
        if not items:
            continue
        sales = sum(r["sale"] for r in items)
        direct = sum(r["direct"] for r in items)
        incomplete = any(r["missing"] for r in items)
        groups.append(dict(key=key, sales=sales, cost=direct, margin=None if incomplete else sales-direct))
        if incomplete:
            reasons.append(key)
    sales = sum(r["sales"] for r in groups)
    cost = sum(r["cost"] for r in groups) + overhead
    net = None if reasons or not rows else sales-cost
    share = None if net is None else max(net, 0)//2
    return dict(rows=rows, groups=groups, sales=sales, cost=cost, overhead=overhead, net=net,
                invoices=len({r["invoice"] for r in rows}), share=share, holds=list(holds),
                remainder=None if net is None else max(net, 0)%2)


def expenses(company, start, end, projects):
    # One source for booked expenses, including inventory issues and outside purchases.
    # Read earlier project costs for work invoiced later. Never add purchase amounts to issues.
    records = frappe.db.sql("""select g.project,g.voucher_type,g.voucher_no,g.posting_date,
        sum(g.debit-g.credit) value,
        max(case when a.account_number like '613%%' or a.account_number like '614%%'
            or concat_ws(' ',a.account_name,g.remarks) regexp 'loyer|كراء|إيجار|ايجار' then 1 else 0 end) rent_match,se.atelier_sales_line line_id,se.atelier_ink_press press,
        se.atelier_printed_area area,se.atelier_printer_test test,se.stock_entry_type purpose
        from `tabGL Entry` g join tabAccount a on a.name=g.account
        left join `tabStock Entry` se on g.voucher_type='Stock Entry' and se.name=g.voucher_no
        where g.company=%s and g.is_cancelled=0 and g.is_opening='No' and a.root_type='Expense'
        and g.posting_date<=%s and (g.posting_date>=%s or g.project in %s)
        group by g.project,g.voucher_type,g.voucher_no,g.posting_date,se.name
        having sum(g.debit-g.credit)<>0""", (company,end,start,list(projects) or [""]),as_dict=True)
    costs = defaultdict(list)
    totals = defaultdict(int)
    for x in records:
        value = cents(x.value)
        if x.rent_match and x.posting_date >= start:
            totals["rent_match"] += 1
        if x.press and not x.area and not x.test and x.purpose == "Material Issue":
            if x.posting_date >= start:
                totals["installed"] += value
        elif x.project in projects:
            costs[x.project].append(x)
        elif x.posting_date >= start:
            if x.project:
                totals["deferred"] += value
            else:
                totals["general"] += value
                if x.voucher_type != "Stock Entry" and value:
                    totals["unlinked"] += value
    return costs, totals


def portion(value, before, after, total):
    """Cumulative allocation keeps rounding balanced across invoices and credits."""
    if total <= 0:
        return 0
    def at(n):
        fraction = Decimal(min(total, max(0,n))) / total
        return int((value*fraction).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return at(after)-at(before)


def execution_cost(r, work, snapshot, charges, rates):
    missing = []
    booked = sum(x.allocated for x in charges)
    operation = ink_cost = 0
    if r.service == "unknown":
        missing.append("تحديد الخدمة")
    if r.service == "design" and not work.get("outside"):
        minutes = amount(work.get("seconds"))/60 + amount(work.get("revisions"))
        minutes = minutes or amount(work.get("minutes"))
        operation = cents(minutes*amount(work.get("hourly"))/60)
        if not operation or work.get("started"):
            missing.append("وقت التصميم وتكلفته")
    elif r.service == "print" and not work.get("outside"):
        issues = [x for x in charges if x.purpose == "Material Issue"]
        if issues or r.plan:
            if not issues:
                missing.append("صرف الخامة")
            for x in issues:
                if not x.line_id:
                    missing.append("تحديد بند صرف الخامة")
                    continue
                model = rates.get(x.press,{})
                if x.area and model.get("rate") and not model.get("pending"):
                    ink_cost += cents(amount(x.area)*amount(model["rate"]))
                else:
                    missing.append("استهلاك الحبر")
            if r.plan and snapshot.get("signature")==sha256(r.plan.encode()).hexdigest():
                parts = snapshot["result"]["parts"]
                operation = cents(sum(amount(parts.get(k)) for k in ("labour","printing","cutting")))
            if not operation:
                missing.append("تشغيل الطباعة")
        elif not booked or not any(x.voucher_type=="Purchase Invoice" for x in charges):
            missing.append("صرف الخامة أو فاتورة الطباعة الخارجية")
    elif not booked:
        missing.append("تكلفة التنفيذ")
    if operation and any(x.voucher_type != "Stock Entry" for x in charges):
        missing.append("مطابقة التشغيل مع المصروف المسجّل")
        operation = 0
    return booked, operation, ink_cost, list(dict.fromkeys(missing))


def rent_key(company):
    return _key("founding-rent-34", company)


@frappe.whitelist(methods=["POST"])
def confirm_rent_start(start):
    from atelier.labour import founding_site
    from atelier.simple import require_cost_admin
    manager()
    require_cost_admin()
    company = api._company()
    if not founding_site(company):
        frappe.throw("تعذر مطابقة مصاريف التأسيس")
    try:
        d = date.fromisoformat(start)
        if d.year != 2026:
            raise ValueError
    except (TypeError, ValueError):
        frappe.throw("أدخل تاريخ بداية عقد التأسيس في 2026")
    frappe.db.sql("select name from tabCompany where name=%s for update", (company,))
    key = rent_key(company)
    prior = archive_batch([key]).get(key)
    if prior and prior[0]["start"] != str(d):
        frappe.throw("سبق اعتماد بداية العقد. راجع التاريخ قبل تغيير نتائج الأشهر السابقة.")
    if not prior:
        _store_archive(key,[dict(start=str(d),user=frappe.session.user,at=str(frappe.utils.now_datetime()))])
    return True


def rent_month(start, contract, conflict):
    # Split the two edge months in centimes. Their combined charge is exactly one month.
    if not contract:
        return None if date(2026,1,1)<=start<date(2028,1,1) else 0
    d = date.fromisoformat(contract)
    index = (start.year-d.year)*12 + start.month-d.month
    if not 0 <= index <= 12:
        return 0
    full = 5000000
    tail = portion(full,0,d.day-1,get_last_day(d).day)
    value = full-tail if index==0 else tail if index==12 else full
    return None if value and conflict else value


@frappe.whitelist()
def profitability(month):
    manager()
    company = api._company()
    start = get_first_day(getdate(month))
    end = get_last_day(start)
    lines = frappe.db.sql("""select i.name id,i.parent invoice,s.posting_date,s.customer_name customer,
        i.description,i.base_net_amount sale,coalesce(nullif(i.sales_order,''),prev.sales_order) so,coalesce(nullif(i.so_detail,''),prev.so_detail) detail,l.base_net_amount line_total,
        l.atelier_unit unit,l.atelier_material material,l.atelier_montage plan,
        o.project,o.atelier_description notes,o.base_net_total order_total,o.atelier_subject subject,
        o.per_billed,s.is_return,s.return_against,
        exists(select 1 from `tabPast Work` p where p.moved_to=o.name and p.work_date<'2026-12-01') archived
        from `tabSales Invoice Item` i join `tabSales Invoice` s on s.name=i.parent
        left join `tabSales Invoice Item` prev on prev.name=i.sales_invoice_item and prev.parent=s.return_against
        left join `tabSales Order` o on o.name=coalesce(nullif(i.sales_order,''),prev.sales_order) and o.company=s.company
        left join `tabSales Order Item` l on l.name=coalesce(nullif(i.so_detail,''),prev.so_detail) and l.parent=o.name
        where s.company=%s and s.docstatus=1 and s.is_opening='No' and s.posting_date<=%s
        order by s.posting_date,s.creation,i.parent,i.idx""",(company,end),as_dict=True)
    # Explicit migration scope. The old Vision Com balance has no archive link.
    def historical(r):
        return r.archived or (r.so=="SAL-ORD-2026-00040" and r.subject=="حساب قديم")
    old = {r.invoice for r in lines if historical(r)}
    seen = defaultdict(set)
    for r in lines:
        if r.detail:
            seen[r.project].add(r.detail)
    invoiced = defaultdict(int)
    for r in lines:
        r.line_before, r.order_before = invoiced["line",r.detail], invoiced["order",r.so]
        if not r.is_return:
            invoiced["line",r.detail] += cents(r.sale)
            invoiced["order",r.so] += cents(r.sale)
    lines = [r for r in lines if r.posting_date>=start or historical(r) or r.return_against in old]
    projects = {r.project for r in lines if r.project}
    costs, totals = expenses(company,start,end,projects)
    keys = [annotation(company,r.id) for r in lines]
    keys.extend(_key(k,so) for so in {r.so for r in lines if r.so} for k in ("time","rollquote"))
    saved = archive_batch(keys)
    rates = ink.rates(company)
    ambiguous = {p for p, in frappe.db.sql("""select project from `tabSales Order`
        where company=%s and docstatus=1 and project in %s group by project having count(*)>1""",
        (company,list(projects) or [""]))}
    from atelier import labour
    founding = labour.founding_site(company)
    active, archive = [], []
    orphan = {p for p, entries in costs.items() if any(x.line_id and x.line_id not in seen[p] for x in entries)}
    for r in lines:
        r.label = strip_html(r.description or "")[:160] or r.invoice
        archived = historical(r) or r.return_against in old
        time = (saved.get(_key("time",r.so)) or [{}])[0] if r.so else {}
        work = next((x for x in time.get("items",[]) if x["row"]==r.detail),{})
        snapshots = saved.get(_key("rollquote",r.so),[]) if r.so else []
        snapshot = next((x for x in snapshots if x["row"]==r.detail),{})
        choice = saved.get(annotation(company,r.id))
        r.service = choice[0] if choice else suggest(r,work)
        sale = cents(r.sale)
        charges = []
        def allocate(value, shared=False):
            if r.is_return:  # what was spent on returned work stays spent
                return 0
            before = r.order_before if shared else r.line_before
            total = cents(r.order_total if shared else r.line_total)
            return portion(value, before, before+sale, total)
        for x in costs.get(r.project,[]) if r.project not in ambiguous else []:
            if not x.line_id or x.line_id == r.detail:
                x.allocated = allocate(cents(x.value), not x.line_id)
                charges.append(x)
        booked, operation, ink_cost, missing = execution_cost(r,work,snapshot,charges,rates)
        # Quote hours include partner time, rent and equipment recovery. They are
        # pricing information only. Actual expenses enter via the ledger above.
        quote = allocate(operation)
        if founding:
            if r.service == "design" and not work.get("outside"):
                missing = [m for m in missing if m != "وقت التصميم وتكلفته"]
                if r.material or r.plan or ("intérieure" in r.label.lower() and "page" in r.label.lower()):
                    if not choice or "reviewed-146" not in choice:
                        missing.append("تأكيد التصميم وحده أو اختيار الطباعة")
            operation = 0
        else:
            operation = quote
            quote = 0
            if operation and totals.get("unlinked") and not archived:
                missing.append("مطابقة التشغيل مع المصاريف العامة")
                operation = 0
        ink_cost = allocate(ink_cost)
        if r.is_return or not r.line_total or not r.order_total or r.per_billed!=100 or r.project in ambiguous:
            missing.append("مطابقة المرتجع أو الفوترة الجزئية أو المشروع المشترك")
        if work.get("service") in ("print","design") and r.service != work["service"]:
            missing.append("مطابقة نوع الخدمة مع التنفيذ")
        if r.project in orphan:
            missing.append("صرف مرتبط ببند سابق")
        if work.get("other") or time.get("shared"):
            missing.append("مطابقة المصروف الإضافي مع القيود")
        if archived and not charges and not operation:
            missing.append("تكلفة العمل السابق")
        if not r.detail and not r.is_return:
            missing.append("ربط الفاتورة ببند الطلب")
        active_row = dict(id=r.id,invoice=r.invoice,label=r.label,customer=r.customer,service=r.service,
                          sale=sale,missing=missing,manual=bool(choice),so=r.so)
        active_row.update(quote=quote,booked=booked,operation=operation,ink=ink_cost,direct=booked+operation+ink_cost)
        (archive if archived else active).append(active_row)
    from atelier.simple import cost_admin
    holds = []
    rent = 0
    policy = None
    if founding:
        key = rent_key(company)
        contract = (archive_batch([key]).get(key) or [{}])[0].get("start")
        rent = rent_month(start,contract,totals.get("rent_match"))
        if rent is None:
            holds.append("طابق قيد الإيجار قبل الإقفال" if contract else "حدّد بداية عقد الإيجار")
        policy = dict(start=contract,rent=rent,canEdit=bool(cost_admin()))
        config = labour.rates()
        policy["recurring"] = [dict(name=x["name"],monthly=cents(amount(x["amount"])/x.get("period",1)))
                               for x in config.get("expenses",[])]
    return dict(policy=policy,current=statement(active[::-1],totals["general"]+(rent or 0),holds),previous=statement(archive[::-1],0),
                totals=dict(totals),month=str(start))
