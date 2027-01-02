"""Project expenses, with a transactional export queue."""
from decimal import Decimal
from uuid import UUID
import json
import re
import frappe
from frappe.utils import getdate, nowdate

TABLE = "Atelier Expense Transfer"

def install():
    custom_fields()
    if frappe.db.exists("DocType", TABLE):
        return
    fields = [("company","Link","Company"),("journal","Link","Journal Entry"),("source","Data",None),
              ("details","Long Text",None),("sync_status","Data",None),("original","Data",None)]
    frappe.get_doc(dict(doctype="DocType",name=TABLE,module="Atelier",custom=1,
        fields=[dict(fieldname=n,label=n,fieldtype=t,options=o) for n,t,o in fields],
        permissions=[dict(role="System Manager",read=1)])).insert(ignore_permissions=True)

def entries():
    from atelier import api
    from atelier.simple import _manager_only, owner_account
    return frappe.get_all(TABLE,filters={"company":api._company()},fields=["name","journal","source","details","sync_status","original"],order_by="creation desc")

@frappe.whitelist()
def overview():
    from atelier import api
    from atelier.simple import _manager_only, owner_account
    _manager_only()
    from pathlib import Path
    path=Path(frappe.get_site_path("private","expense_history.json"))
    return dict(rows=entries(),history=json.loads(path.read_text()) if path.exists() else [],accounts=api.expense_options()["accounts"])

def account_type(name, company, root):
    if not name or not frappe.db.exists("Account",dict(name=name,company=company,root_type=root,is_group=0,disabled=0)):
        frappe.throw("راجع حساب "+root+" المخصص في إعدادات الشركة")
    return name

def partner_payable(company):
    """What the workshop owes its partners for expenses they paid themselves: never part of the capital."""
    account=frappe.conf.get("expense_partner_payable") or frappe.db.get_default("atelier_partner_payable")
    if account and frappe.db.exists("Account",dict(name=account,company=company)):
        return account_type(account,company,"Liability")
    title="مستحقات الشركاء"
    account=frappe.db.get_value("Account",dict(company=company,account_name=title,is_group=0))
    if not account:
        # beside the other partners' accounts (class 45) when the chart has them
        parent=frappe.db.sql("""select name from tabAccount where company=%s and is_group=1 and root_type='Liability'
            and ifnull(parent_account,'')<>'' order by (account_number like '45%%') desc,(account_number like '46%%') desc,lft limit 1""",company)
        if not parent:
            frappe.throw("لا يوجد حساب التزامات في دليل الحسابات")
        doc=frappe.get_doc(dict(doctype="Account",company=company,account_name=title,parent_account=parent[0][0],is_group=0,root_type="Liability"))
        doc.flags.ignore_permissions=True
        doc.insert()
        account=doc.name
    frappe.db.set_default("atelier_partner_payable",account)
    return account

def _is_advance(row):
    return row.root_type=="Asset" and str(row.account_number or "").startswith(("409","425","238"))

ASSET_NAMES={"2183":"حواسيب وأجهزة مكتب","2184":"أثاث","2181":"تهيئة وتجهيز المحل","2185":"ماكينات ومعدات","2182":"وسائل نقل","2041":"برامج"}
ADVANCE_NAMES={"40916":"لمقاول أو مقدّم خدمة","40913":"لمورد مواد","4251":"على الأجر","2384":"لشراء ماكينة أو أصل"}

@frappe.whitelist()
def options():
    """What the expense window offers: accounts by kind, orders, and open advances."""
    from atelier import api
    out=api.expense_options()
    company=api._company()
    out.update(assets=[],advances=[],open_advances=[],partners=False)
    from atelier.simple import app_role
    if app_role()!="manager":
        return out
    rows=frappe.db.sql("""select name,account_name,account_number,account_type,root_type from tabAccount
        where company=%s and is_group=0 and disabled=0 and root_type='Asset'
        and (account_type='Fixed Asset' or account_number like '215%%' or account_number like '409%%' or account_number like '425%%' or account_number like '238%%')
        order by account_number""",company,as_dict=True)
    for row in rows:
        number=str(row.account_number or "")
        target,names=("advances",ADVANCE_NAMES) if _is_advance(row) else ("assets",ASSET_NAMES)
        out[target].append(dict(name=row.name,account_name=names.get(number) or row.account_name,common=number in names))
    from atelier import gear, purchase_kind
    type_of=purchase_kind.typer(company)
    out.update(gear=gear.kinds(company),types={a["name"]:type_of(a["name"],a.get("account_number"),"Expense") for a in out["accounts"]})
    out["open_advances"]=[x for x in open_entries(company) if x["source"]=="advance"]
    out["partners"]=True
    from atelier.costing import kinds, usual
    out.update(usual=usual(),kinds=kinds())
    return out

def _live(company):
    """Tracked entries whose journal still stands; a cancelled journal never counts."""
    if not frappe.db.exists("DocType",TABLE):
        return []
    rows=frappe.db.sql("select t.name,t.journal,t.source,t.details,t.original,t.sync_status from `tab"+TABLE+"""` t
        join `tabJournal Entry` j on j.name=t.journal where t.company=%s and j.docstatus=1 order by j.posting_date,t.creation""",company,as_dict=True)
    for row in rows:
        row.update(json.loads(row.details))
        row.kind=row.get("kind") or "expense"
    return rows

def open_entries(company,rows=None):
    """Partner money still to give back, and advances not yet covered by receipts."""
    rows=_live(company) if rows is None else rows
    out=[]
    for row in rows:
        source="due" if row.source=="due" else "advance" if row.kind=="advance" and row.source in ("cash","due","capital") else None
        if not source:
            continue
        # one entry can be both: an advance a partner paid from his own pocket
        for need in ([source,"advance"] if source=="due" and row.kind=="advance" else [source]):
            children=[r for r in rows if r.original==row.name and (r.source=="refund" if need=="due" else r.source in ("advance","return"))]
            left=round(row.amount-sum(r.amount for r in children),2)
            if left>0.005:
                out.append(dict(id=row.name,source=need,description=row.description,date=row.date,amount=row.amount,left=left,partner=row.get("partner") or "work",account=row.account))
    return out

KINDS=("expense","asset","advance")
PARTNERS={"finance":"الشريك المالي","work":"الشريك بالعمل"}

@frappe.whitelist(methods=["POST"])
def book(token, description, amount, account, source, date, original=None, kind="expense", partner=None, mode=None, sales_order=None, no_receipt=None, cost=None, every=None):
    """One journal per payment. source: cash (a fund paid) · due / capital (a partner paid) · refund (his money back)
    · advance (settled from an advance) · return (what is left of an advance comes back to a fund).
    `cost`: the line of the costs page this payment is for, so that it is read there once.
    `every`: it comes back every so many months, so a line is made for it there when none has its name."""
    from atelier import api, purchase_kind
    from atelier.simple import app_role
    journal=post(token,description,amount,account,source,date,original,kind,partner,mode,sales_order,no_receipt,cost,every)
    if kind in ("expense","asset") and source in ("cash","due","capital","advance") and not cost and app_role()=="manager":
        purchase_kind.chosen(api._company(),journal,description,amount,account)
    return journal

def post(token, description, amount, account, source, date, original=None, kind="expense", partner=None, mode=None, sales_order=None, no_receipt=None, cost=None, every=None, replaces=None, same_fund=None):
    """`book` for the server's own use. `replaces`: the cancelled entry this one corrects; `same_fund`: the box it came from,
    so that an edit never moves money to another box because a payment method was linked anew."""
    from atelier import api
    from atelier.simple import _manager_only, app_role, owner_account
    if source!="cash" or kind!="expense" or app_role()=="manager":
        _manager_only()
    elif not api._can("Journal Entry","create"):
        frappe.throw("ليست لديك صلاحية لهذا الإجراء.",frappe.PermissionError)
    company=api._company()
    token=str(UUID(token))
    if cost:
        from atelier.costing import _load
        _manager_only()
        if kind!="expense" or not any(c["id"]==cost for c in _load()["costs"]):
            cost=None  # the line was deleted meanwhile: the payment itself still stands
    repeated=None
    if every and not cost:
        from atelier.costing import add_repeated, line_named
        _manager_only()
        if kind!="expense" or sales_order or source in ("refund","return"):
            frappe.throw("المصروف المعتاد مصروف عام، لا يخص طلبًا")
        repeated="c"+token.replace("-","")[:20]
        cost=line_named(description) or repeated  # a second press finds the line it made: the same payload
    amount=Decimal(str(amount))
    description=(description or "").strip()
    if not amount.is_finite() or amount<=0 or amount!=amount.quantize(Decimal(".01")) or not description or not date or getdate(date)>getdate(nowdate()):
        frappe.throw("راجع المبلغ والتاريخ والبيان")
    if source not in ("cash","due","capital","refund","advance","return") or kind not in KINDS:
        frappe.throw("اختر مصدر الدفع")
    if source in ("due","capital"):
        partner=partner or "work"
        if partner not in PARTNERS:
            frappe.throw("اختر الشريك")
    if source=="refund":
        original=str(UUID(original))
        token=original+"-refund"
        # a cancelled refund leaves the partner owed again, so it can be paid again under the next reference
        while frappe.db.get_value("Journal Entry",frappe.db.get_value(TABLE,token,"journal"),"docstatus")==2:
            token+="-2"
    elif source in ("advance","return"):
        original=str(UUID(original or ""))
    elif original:
        frappe.throw("مرجع الاسترداد غير صالح لهذه العملية")
    if source=="advance" and kind=="advance":
        frappe.throw("سوِّ التسبيق بمصروف أو أصل")
    mode=mode or "Cash"
    payload=dict(amount=float(amount),description=description,account=account,date=str(getdate(date)),user=frappe.session.user)
    payload.update({k:v for k,v in dict(kind=kind if kind!="expense" else None,partner=partner,mode=mode if mode!="Cash" else None,order=sales_order,cost=cost).items() if v})
    encoded=json.dumps(payload,ensure_ascii=False,sort_keys=True)
    # Serialize reservations and cash checks even across two workers.
    frappe.db.sql("select name from tabCompany where name=%s for update",company)
    existing=frappe.db.get_value(TABLE,token,["details","source","company","journal"],as_dict=True,for_update=True)
    if existing:
        if (existing.details,existing.source,existing.company)!=(encoded,source,company):
            frappe.throw("تغيّرت بيانات العملية. راجع الحركة السابقة.")
        return existing.journal
    fund=None
    if source in ("cash","refund","return"):
        api._require_payment_mode(mode)
        fund=same_fund or api._cash_account(mode,company)
    if source in ("refund","advance","return"):
        need="due" if source=="refund" else "advance"
        ref=next((r for r in open_entries(company) if r["id"]==original and r["source"]==need),None)
        if not ref or getdate(date)<getdate(ref["date"]) or (source=="refund" and abs(ref["left"]-float(amount))>.005):
            frappe.throw("راجع المستحق الأصلي" if source=="refund" else "راجع التسبيق الأصلي وتاريخه")
        if float(amount)>ref["left"]+.005:
            frappe.throw("المبلغ أكبر مما بقي من التسبيق: "+frappe.format_value(ref["left"],{"fieldtype":"Currency"}))
    if source=="refund":
        # the leg that credited the partner, so his money goes back to the same account
        debit=frappe.db.get_value("Journal Entry Account",dict(parent=frappe.db.get_value(TABLE,original,"journal"),credit=float(amount)),"account")
    elif source=="return":
        debit=fund
    elif kind=="expense":
        debit=account_type(account,company,"Expense")
    else:
        row=frappe.db.get_value("Account",dict(name=account or "",company=company,is_group=0,disabled=0),["name","root_type","account_number","account_type"],as_dict=True)
        if not row or row.root_type!="Asset" or row.account_type in ("Cash","Bank","Receivable","Stock") or _is_advance(row)!=(kind=="advance"):
            frappe.throw("اختر نوع الأصل" if kind=="asset" else "اختر نوع التسبيق")
        debit=row.name
    if source in ("cash","refund"):
        api.ensure_funds(fund,float(amount))
        credit=fund
    elif source=="due":
        credit=partner_payable(company)
    elif source=="capital":
        credit=account_type(owner_account(),company,"Equity")
    else:
        credit=ref["account"]
    project=None
    if sales_order and kind=="expense":
        order=frappe.get_doc("Sales Order",sales_order)
        order.check_permission("read")
        project=order.project
    cc=frappe.db.get_value("Company",company,"cost_center")
    remark=("مساهمة شريك — [TP-"+partner+"] " if source=="capital" else "")+description
    values=dict(doctype="Journal Entry",company=company,voucher_type="Journal Entry",posting_date=date,user_remark=remark,
        accounts=[dict(account=debit,debit_in_account_currency=float(amount),cost_center=cc,project=project),
        dict(account=credit,credit_in_account_currency=float(amount),cost_center=cc)])
    if source=="cash":
        bank=frappe.db.get_value("Account",fund,"account_type")=="Bank"
        values.update(voucher_type="Bank Entry" if bank else "Cash Entry",mode_of_payment=mode,cheque_no="—" if bank else None,cheque_date=date if bank else None)
    if replaces:
        values["amended_from"]=replaces  # the receipts follow, and the books keep both
    journal=frappe.get_doc(values)
    journal.insert()
    journal.submit()
    if (no_receipt or "").strip():
        _set_reason(journal.name,no_receipt)
    # settled from an advance: no money moved now, so the cash sheet must not count it a second time
    local=source in ("advance","return")
    frappe.get_doc(dict(doctype=TABLE,company=company,journal=journal.name,source=source,original=original,
        details=encoded,sync_status="local" if local else "pending")).insert(ignore_permissions=True,set_name=token)
    if repeated and cost==repeated:
        add_repeated(repeated,description,float(amount),every,debit)
    return journal.name

def custom_fields():
    from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
    create_custom_fields({"Journal Entry":[dict(fieldname="atelier_no_receipt",label="سبب غياب البون",fieldtype="Data",
        insert_after="user_remark",allow_on_submit=1,no_copy=1,module="Atelier")]})

def _set_reason(journal,reason):
    if frappe.db.has_column("Journal Entry","atelier_no_receipt"):
        frappe.db.set_value("Journal Entry",journal,"atelier_no_receipt",(reason or "").strip()[:140] or None)

@frappe.whitelist(methods=["POST"])
def no_receipt(journal, reason):
    from atelier.simple import _manager_only
    _manager_only()
    if frappe.db.get_value("Journal Entry",journal,"docstatus")!=1 or not (reason or "").strip():
        frappe.throw("اكتب سبب غياب البون")
    _set_reason(journal,reason)
    return True

@frappe.whitelist(methods=["POST"])
def cancel(journal, reason):
    """Cancel one expense entry. The journal stays in the books as cancelled, with the reason as a comment."""
    from atelier import api
    from atelier.simple import _manager_only
    from atelier.corrections import is_simple_expense
    _manager_only()
    reason=(reason or "").strip()[:140]
    if not reason:
        frappe.throw("اكتب سبب الإلغاء")
    company=api._company()
    frappe.db.sql("select name from tabCompany where name=%s for update",company)
    doc=frappe.get_doc("Journal Entry",journal,for_update=True)
    row=frappe.db.get_value(TABLE,dict(journal=journal),["name","sync_status","source","details"],as_dict=True)
    if doc.company!=company or doc.docstatus!=1 or doc.clearance_date or not (row or is_simple_expense(doc)):
        frappe.throw("لا يمكن إلغاء هذه الحركة من هنا")
    if row and any(r.original==row.name for r in _live(company)):
        frappe.throw("سُوّي جزء من هذه الحركة أو رُدّ مبلغها. ألغِ التسوية أولًا.")
    if row and row.source in ("return","capital_in","loan"):
        api.ensure_funds(doc.accounts[0].account,json.loads(row.details)["amount"])
    doc.cancel()
    doc.add_comment("Comment","سبب الإلغاء: "+reason)
    if row and row.sync_status!="local":
        # already on the sheet: a person removes the line there. Not yet sent: it never goes.
        frappe.db.set_value(TABLE,row.name,"sync_status","review" if row.sync_status=="sent" else "local")
    return True

@frappe.whitelist()
def twins(amount, date, journal=None):
    """An expense with the same amount and date, or the same receipt picture on another entry."""
    from atelier import api
    api._require("GL Entry")
    company=api._company()
    if journal:
        hashes=frappe.get_all("File",filters=dict(attached_to_doctype="Journal Entry",attached_to_name=journal),pluck="content_hash")
        found=frappe.db.sql("""select distinct j.name,j.user_remark title,j.posting_date date from tabFile f join `tabJournal Entry` j on j.name=f.attached_to_name
            where f.attached_to_doctype='Journal Entry' and f.content_hash in %s and j.name<>%s and j.docstatus=1 and j.company=%s limit 1""",(hashes or [""],journal,company),as_dict=True)
    else:
        found=frappe.db.sql("""select j.name,j.user_remark title,j.posting_date date from `tabJournal Entry` j where j.company=%s and j.docstatus=1
            and j.posting_date=%s and j.total_debit=%s and j.voucher_type in ('Cash Entry','Bank Entry','Journal Entry') and j.is_opening='No' limit 1""",(company,getdate(date),float(amount)),as_dict=True)
    if not found:
        return None
    found[0].title=_clean(found[0].title)
    return found[0]

RECEIPT_TYPES=("jpg","jpeg","png","webp","gif","heic","pdf")
RECEIPT_LIMIT=15*1024*1024

def _receipt_owner(doctype,name):
    """Receipts hang on a money entry, or on a line of the founding register."""
    from atelier import api
    from atelier.founding import TABLE as FOUNDING
    from atelier.simple import _manager_only, app_role
    if doctype not in ("Journal Entry","Payment Entry","Purchase Invoice",FOUNDING):
        frappe.throw("لا يمكن إرفاق بون هنا")
    doc=frappe.db.get_value(doctype,name,["name","company","owner"],as_dict=True)
    if not doc or doc.company!=api._company():
        frappe.throw("الحركة غير موجودة")
    if app_role()!="manager" and (doctype!="Journal Entry" or doc.owner!=frappe.session.user or not api._can("Journal Entry","create")):
        _manager_only()

@frappe.whitelist(methods=["POST"])
def attach():
    """Attach one receipt; tells when the very same picture already stands on another entry."""
    doctype,name=frappe.form_dict.get("doctype"),frappe.form_dict.get("docname")
    _receipt_owner(doctype,name)
    upload=frappe.request.files.get("file") if frappe.request else None
    if not upload:
        frappe.throw("اختر صورة البون")
    if (upload.filename or "").rsplit(".",1)[-1].lower() not in RECEIPT_TYPES:
        frappe.throw("اختر صورة أو ملف PDF")
    content=upload.stream.read(RECEIPT_LIMIT+1)
    if len(content)>RECEIPT_LIMIT:
        frappe.throw("الملف أكبر من 15 م.ب")
    return save_receipt(doctype,name,upload.filename,content)

def save_receipt(doctype,name,filename,content):
    doc=frappe.get_doc(dict(doctype="File",file_name=filename,attached_to_doctype=doctype,attached_to_name=name,is_private=1,content=content))
    doc.insert(ignore_permissions=True)
    return dict(id=doc.name,url=doc.file_url,name=doc.file_name,twin=twins(0,None,journal=name) if doctype=="Journal Entry" else None)

@frappe.whitelist(methods=["POST"])
def detach(file):
    row=frappe.db.get_value("File",file,["attached_to_doctype","attached_to_name"],as_dict=True)
    if not row:
        frappe.throw("الملف غير موجود")
    _receipt_owner(row.attached_to_doctype,row.attached_to_name)
    frappe.delete_doc("File",file,ignore_permissions=True)
    return True

def _clean(text):
    text=(text or "مصروف").split("\n")[0]
    text=re.sub(r"( — )?\[TP-(finance|work|outside)\] ?",lambda m:m[1] or "",text.replace("مساهمة شريك — ",""))
    return text.strip(" —")[:120]

def _book_rows(company,moves,funds,live,manager,quick=False):
    """One readable row per voucher: what it was, who paid, and its receipt."""
    from frappe.utils import flt
    from atelier.simple import _plain_account
    track={r.journal:r for r in live}
    names=[m.voucher_no for m in moves] or [""]
    legs={}
    for leg in frappe.db.sql("""select g.voucher_no,g.account,a.account_name,a.account_number,a.root_type,a.account_type,g.party_type,sum(g.debit) debit from `tabGL Entry` g
        join tabAccount a on a.name=g.account where g.is_cancelled=0 and g.voucher_no in %s and g.debit>0 group by g.voucher_no,g.account,g.party_type order by debit desc""",(names,),as_dict=True):
        if leg.account not in funds:
            legs.setdefault(leg.voucher_no,leg)
    pays={p.name:p for p in frappe.get_all("Payment Entry",filters=dict(name=["in",names]),fields=["name","party_type","party_name","owner","mode_of_payment","clearance_date"])}
    bills={p.name:p for p in frappe.get_all("Purchase Invoice",filters=dict(name=["in",names]),fields=["name","supplier_name","bill_no"])}
    has_reason=frappe.db.has_column("Journal Entry","atelier_no_receipt")
    journals={j.name:j for j in frappe.get_all("Journal Entry",filters=dict(name=["in",names]),
        fields=["name","user_remark","owner","voucher_type","mode_of_payment","clearance_date","amended_from","modified"]+(["atelier_no_receipt"] if has_reason else []))}
    files={}
    for f in frappe.get_all("File",filters=dict(attached_to_doctype=["in",["Journal Entry","Payment Entry","Purchase Invoice"]],attached_to_name=["in",names],is_folder=0),
            fields=["name","file_url","file_name","attached_to_name"],order_by="creation desc"):
        files.setdefault(f.attached_to_name,[]).append(dict(id=f.name,url=f.file_url,name=f.file_name))
    from atelier.corrections import is_simple_expense
    from atelier import expense_edit, gear, purchase_kind
    entries=open_entries(company,live)
    settled,closed={},expense_edit.closed_until(company) if manager else None
    for r in live:
        if r.original:
            settled.setdefault(r.original,set()).add(r.source)
    type_of=purchase_kind.typer(company)
    gear_names={k["name"]:k["label"] for k in gear.kinds(company)}
    rows=[]
    for m in moves:
        leg,t=legs.get(m.voucher_no) or frappe._dict(),track.get(m.voucher_no) or frappe._dict()
        j,p,b=journals.get(m.voucher_no),pays.get(m.voucher_no),bills.get(m.voucher_no)
        if p:
            supplier=p.party_type=="Supplier"
            kind,title,label="supplier" if supplier else "back",p.party_name or "",("دفع لمورد" if supplier else "ردّ مبلغ لعميل")
        elif b:
            kind,title,label="supplier",b.supplier_name,"فاتورة مدفوعة"+(" · "+b.bill_no if b.bill_no else "")
        else:
            title=_clean(j.user_remark if j else "")
            kind=t.get("kind") or ("advance" if _is_advance(leg) else "asset" if leg.root_type=="Asset" and leg.account_type!="Receivable" else "back" if leg.root_type=="Liability" else "expense")
            if t.source=="refund":
                kind="back"
            number=str(leg.account_number or "")
            label=(ADVANCE_NAMES if kind=="advance" else ASSET_NAMES).get(number) if kind in ("advance","asset") else None
            label="ردّ مبلغ دفعه الشريك" if t.source=="refund" else gear_names.get(leg.account) or label or _plain_account(leg.account_name or "")
        payer=("fund",funds[m.fund].account_name) if m.fund else (t.source,PARTNERS.get(t.partner or "work")) if t.source in ("due","capital") else ("advance","من تسبيق")
        note=(j or {}).get("atelier_no_receipt") if j else None
        # over a long list the cheap test is enough: cancelling checks the entry itself
        simple=bool(j and manager and not t and (j.voucher_type in ("Cash Entry","Bank Entry") and j.mode_of_payment and leg.root_type=="Expense" if quick else is_simple_expense(frappe.get_doc("Journal Entry",j.name))))
        why=expense_edit.why_not(m,t,j,p,simple,settled.get(t.name) or (),closed) if manager else None
        rows.append(dict(id=m.voucher_no,doctype=m.voucher_type,date=str(m.date),title=title,label=label,kind=kind,type=type_of(leg.account,leg.account_number,leg.root_type) if j and kind in ("expense","asset") else None,account=leg.account,amount=flt(m.amount),
            source=payer[0],payer=payer[1],fund=m.fund,partner=t.partner or None,by=frappe.utils.get_fullname((j or p or m).owner),files=files.get(m.voucher_no,[]),reason=note,
            missing=bool(j and kind!="back" and not title.startswith("فرق إغلاق") and not files.get(m.voucher_no) and not note),order=t.order,sync=t.sync_status,token=t.name,
            left=next((e["left"] for e in entries if e["id"]==t.name and e["source"]=="advance"),None) if t else None,
            can_edit=bool(manager and not why),why=why,edited=str(j.modified)[:10] if j and j.amended_from and t else None,
            can_cancel=bool(manager and j and not j.clearance_date and (t or simple)),created=str(m.created or "")))
    return rows

def fund_accounts(company):
    return {a.name:a for a in frappe.get_all("Account",filters=dict(company=company,account_type=["in",["Cash","Bank"]],is_group=0),fields=["name","account_name","account_type"])}

def payments(company,funds,owner,start="1900-01-01",end=None):
    """What left the cash boxes. Transfers, handovers, loans and the owner's own money are not expenses."""
    return frappe.db.sql("""select g.voucher_type,g.voucher_no,g.posting_date date,sum(g.credit) amount,max(g.account) fund,max(g.owner) owner,max(g.creation) created
        from `tabGL Entry` g where g.company=%s and g.is_cancelled=0 and g.is_opening='No' and g.account in %s and g.posting_date between %s and %s and g.credit>0
        and g.voucher_no not in (select je.name from `tabJournal Entry` je where je.voucher_type='Contra Entry'
            or exists (select 1 from `tabJournal Entry Account` x where x.parent=je.name and x.account=%s))
        group by g.voucher_type,g.voucher_no,g.posting_date""",(company,list(funds) or [""],start,end or nowdate(),owner),as_dict=True)

@frappe.whitelist()
def month(offset=0):
    """The expenses page: every payment of the month whoever made it, and what the month really cost."""
    from atelier import api
    from atelier.simple import app_role, owner_account, _plain_account
    from frappe.utils import add_months, cint, flt, get_first_day, get_last_day
    api._require("GL Entry")
    company=api._company()
    ref=add_months(nowdate(),-cint(offset))
    start,end=get_first_day(ref),get_last_day(ref)
    manager=app_role()=="manager"
    funds={a.name:a for a in frappe.get_all("Account",filters=dict(company=company,account_type=["in",["Cash","Bank"]],is_group=0),fields=["name","account_name","account_type"])}
    owner=owner_account(create=False) or ""
    # the same rule as the header figure: transfers, handovers and the owner's own money are not expenses
    moves=payments(company,funds,owner,start,end)
    live=_live(company)
    for r in live:
        if r.source in ("due","capital","advance") and str(start)<=r.date<=str(end):
            moves.append(frappe._dict(voucher_type="Journal Entry",voucher_no=r.journal,date=getdate(r.date),amount=r.amount,fund=None,owner=r.user,created=None))
    rows=_book_rows(company,moves,funds,live,manager)
    rows.sort(key=lambda r:(r["date"],r["created"],r["id"]),reverse=True)
    cost=frappe.db.sql("""select g.account,a.account_name name,sum(if(g.voucher_type='Stock Entry',g.debit-g.credit,0)) stock,sum(if(g.voucher_type<>'Stock Entry',g.debit-g.credit,0)) amount
        from `tabGL Entry` g join tabAccount a on a.name=g.account where g.is_cancelled=0 and g.is_opening='No' and g.company=%s and a.root_type='Expense'
        and g.voucher_type<>'Period Closing Voucher' and g.posting_date between %s and %s group by g.account""",(company,start,end),as_dict=True)
    used=flt(sum(flt(c.stock) for c in cost),2)
    rent=0
    if manager and not any(re.search("loyer|كراء|إيجار|ايجار",c.name or "",re.I) for c in cost if flt(c.amount)):
        # the prepaid shop rent is spread by month outside the ledger, once its contract start is confirmed
        from atelier.profitability import archive_batch, rent_key, rent_month
        contract=(archive_batch([rent_key(company)]).get(rent_key(company)) or [{}])[0].get("start")
        rent=flt((rent_month(start,contract,False) or 0)/100,2) if contract else 0
    types=sorted([dict(account=c.account,name=_plain_account(c.name),amount=flt(c.amount,2)) for c in cost if abs(flt(c.amount))>.005],key=lambda c:-c["amount"])
    return dict(month=str(start),rows=rows,types=types,materials=used,rent=rent,total=flt(sum(c["amount"] for c in types)+used+rent,2),
        open=open_entries(company,live) if manager else [],sheet=bool(frappe.conf.get("expense_spreadsheet_id")))

def track_cash(journal,account,amount,description):
    if frappe.db.exists("DocType",TABLE):
        from uuid import uuid5,NAMESPACE_URL
        token=str(uuid5(NAMESPACE_URL,frappe.local.site+"/"+journal.name))
        info=dict(description=description,account=account,amount=float(amount),date=str(journal.posting_date),user=frappe.session.user)
        frappe.get_doc(dict(doctype=TABLE,company=journal.company,journal=journal.name,source="cash",details=json.dumps(info,ensure_ascii=False),sync_status="pending")).insert(ignore_permissions=True,set_name=token)
