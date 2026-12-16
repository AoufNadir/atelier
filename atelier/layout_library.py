"""Private, versioned proof snapshots. No accounting, price-list or stock writes."""
import base64
import hashlib
import io
import json
import math
import uuid

import frappe


def access(kind,name,write=False):
	from atelier import api,simple
	simple._cost_manager()
	if kind not in ("Sales Order","Quotation") or not isinstance(name,str) or not name:
		frappe.throw("مستند غير صالح")
	doc=frappe.get_doc(kind,name)
	doc.check_permission("write" if write else "read")
	if doc.company!=api._company() or (kind=="Quotation" and not doc.get("atelier_offer")):
		frappe.throw("المستند غير متاح",frappe.PermissionError)
	if write and (doc.docstatus==2 or (kind=="Quotation" and (doc.docstatus or doc.atelier_order))):
		frappe.throw("المستند مقفل")
	return doc


def key(doc):
	ref=[doc.company,doc.doctype,doc.name,str(doc.creation)]
	return "proof-"+hashlib.sha256(json.dumps(ref).encode()).hexdigest()


def validate(proof):
	from PIL import Image
	if not isinstance(proof,dict) or proof.get("version")!=1:
		raise ValueError("version")
	image=proof.get("image") or ""
	if image:
		prefix,body=image.split(",",1)
		if prefix not in ("data:image/png;base64","data:image/jpeg;base64") or len(body)>32000000:
			raise ValueError("image")
		with Image.open(io.BytesIO(base64.b64decode(body,validate=True))) as im:
			if im.format not in ("JPEG","PNG") or im.width*im.height>32000000:
				raise ValueError("image")
			im.verify()
	meta={k:v for k,v in proof.items() if k!="image"}
	if len(json.dumps(meta,allow_nan=False))>2500000:
		raise ValueError("size")
	row=proof["row"]
	option=next(o for o in row["options"] if o["token"]==row["chosen"])
	plan=option["plan"]
	if not 1<=len(plan["patterns"])<=1100 or not 0<plan["roll"]<=10000 or not 0<row["qty"]<=1000000:
		raise ValueError("plan")
	count=0
	for g in plan["patterns"]:
		if type(g["count"]) is not int or not 1<=len(g["blocks"])<=2000 or not 0<g["pitch"]<=660 or not 0<g["count"]<=1000000:
			raise ValueError("group")
		n=0
		for b in g["blocks"]:
			if not all(isinstance(b[k],(float,int)) and math.isfinite(b[k]) and 0<b[k]<=10000 for k in ("w","h","x","y","cols","rows","across","along")):
				raise ValueError("block")
			if type(b["cols"]) is not int or type(b["rows"]) is not int or b["x"]+b["across"]>plan["roll"]+0.001 or b["y"]+b["along"]>g["pitch"]+0.001:
				raise ValueError("bounds")
			n+=b["cols"]*b["rows"]
		if n>10000 or n!=g["size"]:
			raise ValueError("slots")
		count+=n*g["count"]
	if count!=plan["slots"] or not 0<=count-row["qty"]<plan["patterns"][-1]["size"]:
		raise ValueError("quantity")
	return proof


def rows(doc,lock=False):
	from atelier.calculator import _archive_rows
	if lock:
		frappe.db.sql("select name from "+{"Sales Order":"`tabSales Order`","Quotation":"tabQuotation"}[doc.doctype]+" where name=%s for update",(doc.name,))
	return _archive_rows(key(doc),lock=lock)


def store(doc,records):
	from atelier.calculator import _store_archive
	_store_archive(key(doc),records)


def blob(value):
	from atelier.calculator import _store_archive,_archive_parent
	ident="proof-data-"+hashlib.sha256(value.encode()).hexdigest()
	if not frappe.db.exists("DefaultValue",{"parent":_archive_parent(ident)}):
		_store_archive(ident,[value])
	return ident


def hydrate(entry,image=True):
	from atelier.calculator import _archive_rows
	result=json.loads(_archive_rows(entry["data"])[0])
	if image and entry["art"]:
		result["image"]=_archive_rows(entry["art"])[0]
	return result


def append(doc,records,proof,number,ident=None,revision=None):
	try:
		validate(proof)
	except (ValueError,TypeError,KeyError,IndexError,StopIteration,OSError,AttributeError):
		frappe.throw("راجع ملف التصميم وأبعاد المونتاج قبل الحفظ.")
	prior=next((r for r in records if r["id"]==ident),None)
	if prior and hydrate(prior,False)["row"]["qty"]!=proof["row"]["qty"]:
		frappe.throw("لا يمكن تغيير كمية الطلب من المونتاج.")
	if ident and (not prior or prior["revision"]!=revision):
		frappe.throw("تغيّرت النسخة، أعد فتح الطلب قبل الحفظ.")
	entry=dict(id=ident or uuid.uuid4().hex,revision=(prior["revision"]+1 if prior else 1),
		line=prior["line"] if prior else number,title=proof["row"]["title"][:220],
		at=str(frappe.utils.now_datetime()),by=frappe.session.user,art=blob(proof["image"]) if proof.get("image") else None,
		data=blob(json.dumps({k:v for k,v in proof.items() if k!="image"},ensure_ascii=False,separators=(",",":"))))
	records.insert(0,entry)
	return entry


def initial(kind,name,proofs):
	if not proofs:
		return
	doc=access(kind,name,True)
	records=rows(doc,True)
	for item in proofs:
		n=item["line"]
		if type(n)!=int or not 1<=n<=len(doc.items):
			frappe.throw("راجع رقم بند المونتاج")
		if float(doc.items[n-1].qty) not in (1,float(item["proof"]["row"]["qty"])):
			frappe.throw("العدد تغيّر. أعد اعتماد المونتاج.")
		append(doc,records,item["proof"],n)
	store(doc,records)


def carry(doc,order):
	if not frappe.db.exists("DefaultValue",{"parent":"atelier:archive:"+key(doc)}):
		return
	target=frappe.get_doc("Sales Order",order)
	if target.company!=doc.company:
		frappe.throw("راجع الشركة")
	store(target,rows(doc))


@frappe.whitelist()
def layout_library(kind,name,ident=None,revision=None):
	doc=access(kind,name)
	records=rows(doc)
	if ident:
		for item in records:
			if item["id"]==ident and item["revision"]==int(revision):
				return hydrate(item)
		frappe.throw("النسخة غير موجودة")
	return [dict(id=r["id"],revision=r["revision"],line=r["line"],title=r["title"],at=r["at"],
		art=bool(r["art"])) for r in records]


@frappe.whitelist(methods=["POST"])
def revise_layout(kind,name,ident,revision,proof):
	doc=access(kind,name,True)
	records=rows(doc,True)
	entry=append(doc,records,proof,None,ident,int(revision))
	store(doc,records)
	return entry["revision"]


@frappe.whitelist(methods=["POST"])
def preview_layout(kind,name,ident,revision,machine):
	"""Recalculate a proof at archived rates, independently of today's available stock."""
	from atelier.quote_advice import recommend

	doc=access(kind,name)
	entry=next((r for r in rows(doc) if r["id"]==ident and r["revision"]==int(revision)),None)
	if not entry:
		frappe.throw("النسخة غير متاحة")
	proof=hydrate(entry,False)
	row=proof["row"]
	o=next(v for v in row["options"] if v["token"]==row["chosen"])
	parts=o["parts"]
	if not isinstance(machine,dict) or machine.get("mode") not in ("auto","mixed","fixed") or (type(machine.get("limit"))!=int or machine["limit"]!=0 and not 100<=machine["limit"]<=660):
		frappe.throw("راجع طول البلوك")
	machine=dict(machine)
	if machine.get("printer") and type(machine["printer"]) not in (float,int):
		frappe.throw("راجع عرض الطابعة")
	index=proof.get("index",0)
	if machine.get("split")==0:
		machine["split"]=index
	if machine.get("piece"):
		machine["piece"]=dict(machine["piece"],index=index)
	if isinstance(machine.get("frame"),dict) and machine["frame"].get("index") in (0,index):
		machine["frame"]=dict(machine["frame"],index=index)
	if machine.get("grid"):
		if machine["grid"].get("index") not in (0,index):
			machine.pop("grid")
		else:
			machine["grid"]=dict(machine["grid"],index=index)
	materials=[dict(item_name=o["name"],item_code=o["code"],rate=o["rate"],stock_uom="م²",
		available=o["available"],cfg=dict(width=o["width"]/1000,print_grade=o.get("grade","")))]
	materials.extend(dict(item_name="encre",rate=parts["ink_rate"]*1000,stock_uom="قارورة") for _ in range(4))
	data=dict(services=[],materials=materials,job_index=index,overhead=parts["overhead"],machine=machine,
		margins={"Company":o["margin"],"Individual":o["margin"]})
	line=f'{row["qty"]} ملصق {o["piece"][0]}x{o["piece"][1]} مم'
	if o.get("limit"):
		line+=" مع قص"
	if row.get("customer")=="شركة":
		line+=" شركة"
	line+={10:" عالية",20:" اقتصادية"}.get(parts["speed"],"")
	return recommend([line]+([f'إضافات {o["extra"]}'] if o.get("extra") else []),data)


@frappe.whitelist(methods=["POST"])
def advise_workshop(signals):
	"""One opt-in ranking of enumerated signals. No raw form fields."""
	import requests
	from atelier.study_settings import credentials
	config=credentials()
	allowed={"repeat","economical","short","cheapest","fastest","less_waste","less_drift",
		"easy","check_cost","below_cost","below_margin","missing_price","profitable","missing_labour","materials_only"}
	if not isinstance(signals,list) or not 1<=len(signals)<=12 or any(not isinstance(s,str) or s not in allowed for s in signals):
		frappe.throw("راجع معطيات الاستشارة.")
	if not config.get("key") or not config.get("model"):
		frappe.throw("راجع إعدادات النموذج.")
	try:
		r=requests.post("https://api.openai.com/v1/responses",headers={"Authorization":"Bearer "+config["key"]},
			json={"model":config["model"],"store":False,"max_output_tokens":96,
				"instructions":"Printing workshop. Return one label from input. For repeating groups of three (layout, benefit, benefit) choose the most practical layout label. For pricing flags choose the highest priority risk.",
				"input":" ".join(signals)},timeout=15,allow_redirects=False)
		r.raise_for_status()
		body=r.json()
		for item in body["output"]:
			for part in item.get("content",[]):
				if part.get("type")=="output_text" and part["text"].strip() in signals:
					return dict(choice=part["text"].strip(),tokens=(body.get("usage") or {}).get("total_tokens"))
	except Exception:
		pass
	frappe.throw("تعذّرت الاستشارة. تبقى المقارنة المحلية متاحة.")
