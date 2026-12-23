"""Deliver committed entries. Google atomically writes the row and its receipt."""
import json
import hashlib
import os
from pathlib import Path
from datetime import date
import frappe
from atelier.expenses import TABLE

def cells(entry):
    info=json.loads(entry.details)
    personal=entry.source in ("due","capital")
    tab="مستحقات الشركاء" if personal else "المدفوعات"
    serial=(date.fromisoformat(info["date"])-date(1899,12,30)).days
    kind={"due":"مستحق للشريك","capital":"مساهمة شخصية","refund":"رد مصروف للشريك"}.get(entry.source) or {"asset":"شراء أصل من الصندوق","advance":"تسبيق"}.get(info.get("kind"),"مصروف مشروع")
    categories={"6263":"إنترنت واتصالات","60111":"مواد ولوازم","60112":"مواد ولوازم","60171":"مواد ولوازم","6241":"نقل وتنقلات","6148":"كراء المحل","6152":"صيانة","6073":"مرافق","63111":"أجور","6278":"مصاريف بنكية","6078":"أخرى"}
    category="تسديد مستحق" if entry.source=="refund" else "تسبيق" if info.get("kind")=="advance" else "تجهيزات" if info.get("kind")=="asset" else categories.get(info["account"].split(" - ")[0],"أخرى")
    return tab,[serial,info["amount"],info["description"],kind,category,info["user"] if personal else "",entry.original or "","","",entry.name,entry.journal]

def local_copy(entry):
    from openpyxl import load_workbook
    path=Path(frappe.get_site_path("private","expense-test.xlsx"))
    workbook=load_workbook(path)
    name,values=cells(entry)
    if name not in workbook:
        workbook.create_sheet(name).append(["التاريخ","المبلغ","البيان","النوع","الحساب","الدافع","مرجع","", "", "معرف العملية","القيد"])
    ws=workbook[name]
    last=1
    for row in ws.iter_rows(min_row=2,max_col=11):
        if row[9].value==entry.name:
            current=[cell.value if cell.value is not None else "" for cell in row]
            if hasattr(current[0],"date"):
                current[0]=(current[0].date()-date(1899,12,30)).days
            if current!=values:raise ValueError("The linked workbook row changed")
            return
        if row[1].value is not None:last=row[1].row
    for col,value in enumerate(values,1):
        cell=ws.cell(last+1,col,value); 
        if isinstance(value,str):cell.data_type="s"
    ws.cell(last+1,1).number_format="dd/mm/yyyy"
    tmp=path.with_suffix(".tmp.xlsx")
    workbook.save(tmp)
    os.replace(tmp,path)

def google_export(entry):
    import google.auth
    from googleapiclient.discovery import build
    from google.oauth2.service_account import Credentials
    cfg=frappe.conf
    scope=["https://www.googleapis.com/auth/spreadsheets"]
    creds=Credentials.from_service_account_file(cfg.expense_google_credentials,scopes=scope) if cfg.expense_google_credentials else google.auth.default(scopes=scope)[0]
    sheets=build("sheets","v4",credentials=creds,cache_discovery=False).spreadsheets()
    doc=cfg.expense_spreadsheet_id
    tab,values=cells(entry)
    meta=sheets.get(spreadsheetId=doc,fields="sheets(properties(sheetId,title))").execute()
    tabs={s["properties"]["title"]:s["properties"]["sheetId"] for s in meta["sheets"]}
    key=entry.name
    number=int.from_bytes(hashlib.sha256(key.encode()).digest()[:4],"big")%2147483646+1
    receipt={"metadataId":number,"metadataKey":"atelier_expense","metadataValue":key,"visibility":"DOCUMENT","location":{"spreadsheet":True}}
    found=sheets.developerMetadata().search(spreadsheetId=doc,body={"dataFilters":[{"developerMetadataLookup":{"metadataId":number}}]}).execute()
    if found.get("matchedDeveloperMetadata"):
        existing=found["matchedDeveloperMetadata"][0]["developerMetadata"]
        if existing["metadataKey"]!="atelier_expense" or existing["metadataValue"]!=key:raise ValueError("Receipt conflict")
        values_read=sheets.values().get(spreadsheetId=doc,range="'"+tab+"'!A:K",valueRenderOption="UNFORMATTED_VALUE").execute()
        matching=[row for row in values_read.get("values",[]) if len(row)>9 and row[9]==key]
        if matching!=[values]:
            raise ValueError("The linked sheet row was edited or removed")
        return
    requests=[]
    if tab not in tabs and tab=="مستحقات الشركاء":
        tabs[tab]=max(tabs.values())+1
        requests.append({"addSheet":{"properties":{"title":tab,"sheetId":tabs[tab]}}})
        headers=["التاريخ","المبلغ","البيان","النوع","الحساب","الدافع","مرجع","","","معرف العملية","القيد"]
        requests.append({"appendCells":{"sheetId":tabs[tab],"rows":[{"values":[{"userEnteredValue":{"stringValue":v}} for v in headers]}],"fields":"userEnteredValue"}})
    cells_out=[{"userEnteredValue":{"numberValue":v} if isinstance(v,(float,int)) else {"stringValue":v}} for v in values]
    cells_out[0]["userEnteredFormat"]={"numberFormat":{"type":"DATE","pattern":"dd/MM/yyyy"}}
    # Insert within the workbook's populated area so formatting below the data
    # cannot push an expense past the ranges used by the summary formulas.
    if any("addSheet" in req for req in requests):
        row=1
    else:
        amounts=sheets.values().get(spreadsheetId=doc,range="'"+tab+"'!B:B").execute().get("values",[])
        row=max(1,len(amounts))
    sheet_id=tabs[tab]
    requests.extend([
        {"createDeveloperMetadata":{"developerMetadata":receipt}},
        {"insertDimension":{"range":{"sheetId":sheet_id,"dimension":"ROWS","startIndex":row,"endIndex":row+1},"inheritFromBefore":True}},
        {"updateCells":{"start":{"sheetId":sheet_id,"rowIndex":row,"columnIndex":0},"rows":[{"values":cells_out}],"fields":"userEnteredValue,userEnteredFormat.numberFormat"}}
    ])
    sheets.batchUpdate(spreadsheetId=doc,body={"requests":requests}).execute()

def flush():
    if not frappe.db.exists("DocType",TABLE):return
    local=frappe.conf.get("expense_test_xlsx") and frappe.conf.db_host=="auditux193db"
    if not local and not frappe.conf.get("expense_spreadsheet_id"):return
    with frappe.cache.lock("expense-export:"+frappe.local.site,timeout=240,blocking_timeout=2):
        for name in frappe.get_all(TABLE,filters={"sync_status":["in",["pending","retry"]]},order_by="creation asc",pluck="name",limit=30):
            entry=frappe.get_doc(TABLE,name)
            if frappe.db.get_value("Journal Entry",entry.journal,"docstatus")!=1:
                entry.db_set("sync_status","review");continue
            try:
                (local_copy if local else google_export)(entry)
            except ValueError:
                entry.db_set("sync_status","review")
                continue
            except Exception:
                frappe.log_error(title="Expense sheet export")
                entry.db_set("sync_status","retry")
                break
            entry.db_set("sync_status","sent")
