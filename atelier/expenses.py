"""Project expenses, with a transactional export queue."""
from decimal import Decimal
from uuid import UUID
import json
import frappe
from frappe.utils import getdate, nowdate

TABLE = "Atelier Expense Transfer"

def install():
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

@frappe.whitelist(methods=["POST"])
def book(token, description, amount, account, source, date, original=None):
    from atelier import api
    from atelier.simple import _manager_only, owner_account
    _manager_only()
    company=api._company()
    token=str(UUID(token))
    amount=Decimal(str(amount))
    if not amount.is_finite() or amount<=0 or amount!=amount.quantize(Decimal(".01")) or not description.strip() or not date or getdate(date)>getdate(nowdate()):
        frappe.throw("راجع المبلغ والتاريخ والبيان")
    if source not in ("cash","due","capital","refund"):
        frappe.throw("اختر مصدر الدفع")
    if source=="refund":
        original=str(UUID(original))
        token=original+"-refund"
    payload=dict(amount=float(amount),description=description.strip(),account=account,date=str(getdate(date)),user=frappe.session.user)
    encoded=json.dumps(payload,ensure_ascii=False,sort_keys=True)
    # Serialize reservations and cash checks even across two workers.
    frappe.db.sql("select name from tabCompany where name=%s for update",company)
    existing=frappe.db.get_value(TABLE,token,["details","source","company","journal"],as_dict=True,for_update=True)
    if existing:
        if (existing.details,existing.source,existing.company)!=(encoded,source,company):
            frappe.throw("تغيّرت بيانات العملية. راجع الحركة السابقة.")
        return existing.journal
    if source!="refund" and original:
        frappe.throw("مرجع الاسترداد غير صالح لهذه العملية")
    cash=api._cash_account("Cash",company)
    if source=="refund":
        ref=frappe.get_doc(TABLE,original)
        old=json.loads(ref.details)
        if ref.company!=company or ref.source!="due" or old["amount"]!=float(amount) or getdate(date)<getdate(old["date"]) or frappe.db.get_value("Journal Entry",ref.journal,"docstatus")!=1:
            frappe.throw("راجع المستحق الأصلي")
        debit=frappe.db.get_value("Journal Entry Account",dict(parent=ref.journal,credit=float(amount)),"account")
    else:
        debit=account_type(account,company,"Expense")
    if source in ("cash","refund"):
        api.ensure_funds(cash,float(amount))
        credit=cash
    elif source=="due":
        credit=account_type(frappe.conf.get("expense_partner_payable"),company,"Liability")
    else:
        credit=account_type(owner_account(),company,"Equity")
    cc=frappe.db.get_value("Company",company,"cost_center")
    journal=frappe.get_doc(dict(doctype="Journal Entry",company=company,voucher_type="Journal Entry",posting_date=date,
        user_remark=("[TP-work] " if source=="capital" else "")+description.strip(),accounts=[dict(account=debit,debit_in_account_currency=float(amount),cost_center=cc),
        dict(account=credit,credit_in_account_currency=float(amount),cost_center=cc)]))
    journal.insert()
    journal.submit()
    frappe.get_doc(dict(doctype=TABLE,company=company,journal=journal.name,source=source,original=original,
        details=encoded,sync_status="pending")).insert(ignore_permissions=True,set_name=token)
    return journal.name

def track_cash(journal,account,amount,description):
    if frappe.db.exists("DocType",TABLE):
        from uuid import uuid5,NAMESPACE_URL
        token=str(uuid5(NAMESPACE_URL,frappe.local.site+"/"+journal.name))
        info=dict(description=description,account=account,amount=float(amount),date=str(journal.posting_date),user=frappe.session.user)
        frappe.get_doc(dict(doctype=TABLE,company=journal.company,journal=journal.name,source="cash",details=json.dumps(info,ensure_ascii=False),sync_status="pending")).insert(ignore_permissions=True,set_name=token)
