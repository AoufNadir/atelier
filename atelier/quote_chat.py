"""Read-only chat. The model can classify intent, never supply prices or issue orders."""
import re
import hashlib
from decimal import Decimal as D, ROUND_CEILING

from atelier.roll_optimizer import alternatives, camera_options, manual_plan, grid_plan, edit_lanes
from atelier.study_text import extract
from atelier.pricing_math import unit_price


def _hourly(key):
	try:
		import frappe
	except ImportError:
		frappe = None
	if frappe and getattr(getattr(frappe,"local",None),"site",None):
		from atelier.labour import rates
		return D(str(int(rates()[key]))) if key in ("detailed","printConfigured","finishConfigured") else D(str(rates()[key]))
	return D(0) if key in ("detailed","machineRate","finishRate","setupRate","printConfigured","finishConfigured") else D(625 if key=="printRate" else "312.5")


def workshop_cost(plan,qty,speed,cut,material,ink,overhead):
	"""Provisional rates in DZD. Estimate motion, handling and setup separately."""
	hourly = _hourly("printRate")
	print_hours = plan["area"]/speed
	# Effective travel 100 mm/s, one second per contour and two minutes per batch.
	patterns=plan["patterns"]
	changes=sum(a["blocks"]!=b["blocks"] or a["pitch"]!=b["pitch"] for a,b in zip(patterns,patterns[1:]))+int(plan["slots"]>qty and plan["groups"]>1)
	cut_hours = (plan["cut_m"]*10+qty+120*plan["groups"]*plan.get("lanes",1)+300*changes)/3600 if cut else D(0)
	ink_cost = plan.get("ink_area",plan["area"])*ink
	stock = plan["area"]*material+ink_cost
	labour = hourly*(print_hours+cut_hours+D("0.5"))+_hourly("setupRate")*D("0.5")
	machine, finish = _hourly("machineRate"), _hourly("finishRate")
	printing = print_hours*(machine if machine or _hourly("printConfigured") else 500)
	cutting = cut_hours*(finish if finish or _hourly("finishConfigured") else 350)
	if machine or _hourly("printConfigured") or (cut and (finish or _hourly("finishConfigured"))):
		overhead = 0
	machines = printing+cutting
	operating = stock*D(str(20 if overhead is None else overhead))/100
	base = stock+labour+machines+operating
	total = (base*D("1.15")).quantize(D(".01"),rounding=ROUND_CEILING)
	return total,dict(material=plan["area"]*material,ink=ink_cost,labour=labour,
		printing=printing,cutting=cutting,operating=operating,reserve=total-base,
		overhead=20 if overhead is None else overhead,default_overhead=overhead is None,
		changes=changes if cut else 0,print_hours=print_hours,cut_hours=cut_hours,speed=speed,ink_ml=plan["area"]*D("6.6"),ink_rate=ink/D("6.6"))


def real_edges(plan,lane,mx,my):
	"""Map the optimizer's 40 mm frame to the physical stock, leaving cached layouts intact."""
	patterns=[]
	for g in plan["patterns"]:
		blocks=[dict(b,x=b["x"]+mx-40,y=b["y"]+my-40) for b in g["blocks"]]
		patterns.append(dict(g,blocks=blocks,side=g["side"]+mx-40,pitch=round(g["pitch"]+2*my-80,5)))
	length=sum(D(str(g["pitch"]))*g["count"] for g in patterns)/1000
	return dict(plan,roll=lane,patterns=patterns,length=length,area=length*D(str(lane))/1000,marginX=mx,marginY=my)


def paired(plan,qty,width,height,roll,widths=None):
	widths=widths or [roll/2]*2
	lanes=len(widths)
	patterns=[]
	for g in plan["patterns"]:
		blocks=[]
		for i,span in enumerate(widths):
			offset=sum(widths[:i])+(span-plan["roll"])/2
			blocks.extend(dict(b,x=b["x"]+offset) for b in g["blocks"])
		patterns.append(dict(g,blocks=blocks,size=g["size"]*lanes))
	return dict(plan,patterns=patterns,lanes=lanes,widths=widths,roll=roll,slots=plan["slots"]*lanes,
		area=plan["length"]*D(str(roll))/1000,cut_m=2*(D(str(width))+D(str(height)))*qty/1000)


def material_options(mats,qty,width,height,cut,speed,ink,overhead,margin,extra,machine=None,job_index=0,density=D("6.6")):
	machine=machine or {}
	options=[]
	for m in mats:
		name=m["item_name"]
		cfg=m.get("cfg") or {}
		grade=cfg.get("print_grade") or ""
		if not re.search(r"auto[ .-]?(?:adh[ée]sif|collant)|sticker|ملصق|[اأ]و?توكولون|لاصق|vinyl",name+" "+grade,re.I):
			continue
		code=m.get("item_code") or name
		token=hashlib.sha256(code.encode()).hexdigest()[:16]
		size=re.search(r"(\d+(?:[.,]\d+)?)\s*[*×x]\s*\d+\s*m", name,re.I)
		mm=round((cfg.get("width") or (float(size[1].replace(",",".")) if size else 0))*1000,4)
		available=D(str(m.get("available") or 0))
		row=dict(piece=[width,height],open_length=m.get("open_length"),name=name,grade=grade,code=code,token=token,available=float(available),rate=m.get("rate"),width=mm,source="المخزون" if cfg.get("width") else "اسم الخامة")
		options.append(row)
		if not mm or m["stock_uom"] not in ("م²","m²"):
			row["reason"]="راجع العرض ووحدة المساحة"
			continue
		if machine.get("printer") and mm>machine["printer"]:
			row["reason"]="أعرض من حد تغذية الطابعة المحدد"
			continue
		if cut and mm>1350:
			row["reason"]="أعرض من تغذية Skycut V48"
			continue
		limit=machine.get("limit") or (480 if min(width,height)<=50 else 660)
		split=machine.get("split")==job_index
		lanes=machine.get("lanes",2) if split else 1
		if type(lanes)!=int or lanes not in (1,2,3,4,5) or split and lanes==1:
			row["reason"]="اختر من بلوك واحد حتى خمسة عبر العرض"
			continue
		widths=[mm/lanes]*lanes
		divider=machine.get("divider")
		if lanes==2 and type(divider) in (float,int) and 0.1<=divider<=0.9:
			widths=[mm*divider,mm*(1-divider)]
		n,lane=(qty+lanes-1)//lanes,min(widths)
		frame=machine.get("frame")
		mx=my=40
		gx=gy=0
		if cut and isinstance(frame,dict) and frame.get("index")==job_index:
			mx,my=frame.get("x"),frame.get("y")
			if any(type(v)!=int or not 25<=v<=60 for v in (mx,my)):
				row["reason"]="هامش البلوك من 25 إلى 60 مم"
				continue
			gx,gy=frame.get("gx",0) if split else 0,frame.get("gy",0)
			if any(type(v)!=int or not 0<=v<=100 for v in (gx,gy)):
				row["reason"]="الفاصل الإضافي من 0 إلى 100 مم"
				continue
			mx+=gx/2
			my+=gy/2
		virtual=lane+80-2*mx
		max_pitch=limit+80-2*my if cut else 660
		if virtual<=80 or max_pitch<=80:
			row["reason"]="عرض القسم لا يكفي للهوامش"
			continue
		grid=machine.get("grid")
		if isinstance(grid,dict) and grid.get("index")==job_index:
			custom=grid_plan(n,width,height,virtual,max_pitch,grid,cut)
			if not custom:
				row["reason"]="الشبكة لا تتسع. قلّل الصفوف أو الأعمدة أو الفاصل."
				continue
			choices=[("شبكة مخصصة",custom)]
		else:
			choices=camera_options(n,width,height,virtual,max_pitch) if cut else alternatives(n,width,height,lane)
		if (mx,my)!=(40,40) or gx or gy:
			choices=[(k,dict(real_edges(p,lane,mx,my),gutterX=gx,gutterY=gy)) for k,p in choices]
		if split:
			choices=[(k,paired(p,qty,width,height,mm,widths)) for k,p in choices]
		if not choices:
			row["reason"]="المقاس لا يناسب عرض اللفّة أو طول المجموعة"
			continue
		selected=choices[-1][0]
		if cut:
			mode=machine.get("mode","auto")
			eligible=[(k,p) for k,p in choices if k!="مرجع طويل" and k!="قصير · 420"]
			if mode=="mixed" and selected!="شبكة مخصصة":
				selected="مختلط"
			elif mode=="fixed" and selected!="شبكة مخصصة":
				selected="قالب واحد"
			elif selected!="شبكة مخصصة":
				shortest=min(p["area"] for k,p in eligible)
				repeat=dict(eligible).get("قالب واحد")
				selected="قالب واحد" if repeat and repeat["area"]<=min(available,shortest*D("1.01")) else "مختلط"
			row.update(limit=limit,printer=machine.get("printer"),policy=mode)
		row["selected"]=selected
		plan=dict(choices)[selected].copy()
		signature=hashlib.sha256(str((job_index,token,qty,width,height,mm,cut,limit,selected,plan.get("gap"),plan["patterns"][0]["blocks"][0])).encode()).hexdigest()[:20]
		if split:
			signature=hashlib.sha256(str((signature,widths,plan["groups"],plan["slots"],plan.get("gapY"))).encode()).hexdigest()[:20]
		row["signature"]=signature
		edits=machine.get("edits") or {}
		if split and isinstance(edits,dict) and signature in edits:
			try:
				plan=edit_lanes(plan,edits[signature].get("lanes") if isinstance(edits[signature],dict) else None,
					qty,limit if cut else 660,width,height)
			except ValueError as exc:
				row["reason"]=str(exc)
				continue
			row["selected"]="يدوي"
			choices=[*choices,("يدوي",plan)]
		if not split and plan.get("gapY")==plan.get("gap") and isinstance(edits,dict) and signature in edits:
			plan=manual_plan(plan,edits[signature],limit if cut else 660,qty)
			row["selected"]="يدوي"
			choices=[*choices,("يدوي",plan)]
		area=plan["area"]
		row.update(area=float(area),length=float(plan["length"]))
		if available<area:
			row["reason"]="الرصيد لا يكفي"
		if not m.get("rate") or m["rate"]<=0:
			row["reason"]="سعر الخامة غير متاح"
			continue
		net=D(str(width))*D(str(height))*qty/1000000
		total,parts=workshop_cost(dict(plan,ink_area=net),qty,speed,cut,D(str(m["rate"])),ink,overhead)
		parts.update(ink_ml=net*density,ink_rate=ink/density,density=density)
		total+=extra or 0
		sale=unit_price(total,margin,qty)*qty
		plan.update(net=net,unused=area-net,utilization=net/area*100,cut_m=plan["cut_m"] if cut else 0)
		row["comparisons"]=[]
		for mode,variant in choices:
			cost,times=workshop_cost(dict(variant,ink_area=net),qty,speed,cut,D(str(m["rate"])),ink,overhead)
			cost+=extra or 0
			price=unit_price(cost,margin,qty)*qty
			row["comparisons"].append(dict(mode=mode,area=float(variant["area"]),unused=float(variant["area"]-net),
				groups=variant["groups"],templates=len(variant["patterns"]),changes=times["changes"],
				max_pitch=max(p["pitch"] for p in variant["patterns"]),length=float(variant["length"]),
				hours=float(times["print_hours"]+times["cut_hours"]+D("0.5")),cost=float(cost),sale=float(price),fits=variant["area"]<=available))
		row.update(margin=float(margin),cost=float(total),sale=float(sale),plan={k:float(v) if isinstance(v,D) else v for k,v in plan.items()},
			parts={k:float(v) if isinstance(v,D) else v for k,v in parts.items()},extra=float(extra or 0))
	return sorted(options,key=lambda x:(bool(x.get("reason")),x.get("cost",0),x["name"]))


def estimate(lines, data):
	lines = [s.lower().strip().translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫", "0123456789.")) for s in lines]
	full = " ".join(lines)
	qty = width = height = manual = pending = None
	remaining = None
	extra = None
	cut = False
	stale = False
	for line in lines:
		balance = re.fullmatch(r"(?:باقي المصاريف|باقي التكاليف|المصاريف الباقية)\s*(\d+(?:[.,]\d{1,2})?)\s*(?:دج|da)?",line)
		if balance:
			remaining = D(balance[1].replace(",","."))
			continue
		addition = re.fullmatch(r"(?:إضافات|اضافات|زيد|أضف|اضف|تشطيب|قص)\s*(\d+(?:[.,]\d{1,2})?)\s*(?:دج|da)?", line)
		if addition:
			extra = D(addition[1].replace(",", "."))
			continue
		if line.startswith("اختيار الخامة "):
			continue
		if re.search(r"[-−]\s*\d", line):
			return dict(answer="راجع الأرقام السالبة واكتب القيمة الموجبة.")
		if pending and line in ("مم", "سم", "mm", "cm", "متر", "m"):
			line = pending + " " + line
		line = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", line)
		values = extract(line)["values"]
		cut = values.get("cut", cut)
		size = re.search(r"\d+(?:[.,]\d+)?\s*(?:[x×*]|على|par)\s*\d+(?:[.,]\d+)?\s*(?:mm|مم|سم|cm|متر|m\b)?", line)
		if size:
			remaining = None
			width, height = values.get("width"), values.get("height")
			pending = None if width else size[0]
			line = line[:size.start()] + " " + line[size.end():]
		line = re.sub(r"(?:عند المناول|سعر المناول|يعطيني|تكلفني|كلفتني|يكلفني|يكلفوني|تكلفتها|كلفتني|سعر الشراء)\s*ب?\s*(?=\d)", "تكلفة ", line)
		price = re.search(r"(تكلفة|التكلفة|تكلفته|كلفني|يكلفني|يكلفوني|شريتو|شراء|بيع|نبيع|سعر البيع|coût|vente)\s*(?:[:=ب]|هي)?\s*(\d+(?:[.,]\d+)?)", line)
		if price:
			remaining = None
			stale = False
			extra = None
			if re.search(r"\d", line[price.end():]):
				return dict(answer="اجمع التكاليف في مبلغ واحد واكتبه في رسالة منفصلة، مثلاً تكلفة 6000 دج.")
			manual = (D(price[2].replace(",", ".")), price[1] in ("بيع", "نبيع", "سعر البيع", "vente"),
				bool(re.search(r"للقطعة|للحبة|الواحدة|للوحدة|unitaire|/pc", line)))
			line = line[:price.start()]
		count = re.search(r"(?:العدد|الكمية|كمية|كميه|خليها|بدلها|عدد|^|نحتاج|حبيت|عندي|طلب|بغيت)\s*[:=]?\s*(\d{1,7})(?![\d.,])", line)
		if not count:
			count = re.search(r"(?<![\d.,])(\d{1,7})\s*(?:أكواب|قمصان|بطاق|نسخة|نسخ|كارت|دعوة|بروشور|مطوية|affiche|carte|flyer)", line)
		if values.get("qty") or count:
			new_qty = values.get("qty") or int(count[1])
			if qty and qty != new_qty:
				remaining = None
				extra = None
				if not price and manual and not manual[2]:
					stale = True
			qty = new_qty
	if stale:
		return dict(ask="cost", answer="تغيّر العدد. كم التكلفة أو سعر البيع الإجمالي للعدد الجديد؟")
	if qty is None:
		if width and height:
			return dict(answer=f"فهمت المقاس {width:g} × {height:g} مم. شحال من قطعة تحتاج؟")
		return dict(answer="شحال من نسخة تحتاج؟")
	if not 1 <= qty <= 1000000:
		return dict(answer="راجع العدد، أدخل من 1 إلى مليون.")
	company = bool(re.search(r"شركة|للشركات|entreprise", full))
	kind = "Company" if company else "Individual"
	margin = D(str(data["margins"][kind]))
	title = "خدمة"
	note = ""
	amount = None
	usage = {}
	estimated = False
	audit = {}
	needs_cost = "أعطني التكلفة الكاملة بما فيها خدمة المناول إن وجدت. اكتب مثلاً «تكلفة 6000 دج» أو «تكلفة 25 دج للقطعة» أو حدّد «بيع 9000 دج»."
	if manual:
		value, selling, per = manual
		amount = value * (qty if per else 1)
		note = "حسب سعر البيع الذي أعطيته." if selling else "حسب التكلفة التي أعطيتها."
		# Never copy chat text, supplier details or internal costs to a customer quote.
		label = re.search(r"بطاق(?:ة|ات) زيارة|كارت فيزيت|ملصقات?|تصميم|دعوات|دعوة|مطويات|لافتة|بروشور|flyers?|cartes? de visite", full)
		title = label[0] if label else "خدمة حسب الطلب"
	else:
		selling = False
		services = [s for s in data["services"] if s["item_name"].lower() in full]
		if re.search("خارج|مناول|خارجي|sous.traitance|externe", full):
			return dict(ask="cost",answer=needs_cost)
		if len(services) > 1:
			return dict(answer="اكتب الخدمات مفصولة بعلامة + مع عدد كل خدمة.")
		mats = data["materials"]
		if services:
			s = services[0]
			title = s["item_name"]
			units = D(qty)
			if s["area"]:
				if not width or not height:
					return dict(answer="ما المقاس؟ مثلاً 50 × 70 سم.")
				units *= D(str(width)) * D(str(height)) / 1000000
			rate = s.get("price_" + kind.lower())
			if rate and rate > 0:
				amount = D(str(rate)) * units
				selling = True
				note = "حسب تعريفة الخدمة المسجّلة."
			elif s["recipe"]:
				amount = D(0)
				for part in s["recipe"]:
					m = next((r for r in mats if r["item_code"] == part["item_code"]), {})
					required = D(str(part["qty"])) * units
					if not m.get("rate") or required <= 0 or required > D(str(m.get("available", 0))):
						return dict(ask="cost",answer="مواد الخدمة غير كافية أو غير مسعّرة. " + needs_cost)
					code = part["item_code"]
					usage[code] = usage.get(code,D(0))+required
					if usage[code] > D(str(m.get("available",0))):
						return dict(ask="cost",answer="المخزون لا يكفي. " + needs_cost)
					amount += required * D(str(m["rate"]))
				note = "تقدير من مواد الوصفة فقط، قبل أجور التشغيل."
		elif re.search(r"تصميم (?:بسيط|احترافي)",full) and not re.search("ملصق|بطاق|خارجي|مناول",full):
			pro = "تصميم احترافي" in full
			title = "تصميم احترافي" if pro else "تصميم بسيط"
			# Provisional one-designer time per distinct artwork, including revisions.
			hours = D(6 if pro else 2)
			rate = _hourly("designRate")
			pct = D(0) if _hourly("detailed") else D(str(data["overhead"] if data.get("overhead") is not None else 20))
			amount = (qty*hours*rate*(1+pct/100)*D("1.15")).quantize(D(".01"),rounding=ROUND_CEILING)
			estimated = True
			note = f"لكل تصميم {hours} ساعة مع المراجعة، بسعر {rate:.2f} دج للساعة قبل الاحتياطي."
		elif re.search("ملصق|ستيكر|اوتوكولون|أوتوكولون|autocollant|sticker|étiquette|لاصقات", full):
			if not width or not height:
				return dict(answer="المقاس بالمليمتر أم بالسنتيمتر؟" if pending else "ما مقاس الملصق؟ مثلاً 4 × 5 سم.")
			inks = [D(str(m["rate"])) for m in mats if "encre" in m["item_name"].lower() and m.get("rate") and m["stock_uom"] == "قارورة"]
			if len(inks)<4 or not 0<=margin<=90:
				return dict(ask="cost",answer="راجع الأحبار المسعّرة وهامش البيع. "+needs_cost)
			speed = 10 if "عالية" in full else 20 if "اقتصادية" in full else 14
			density = D(str(data.get("ink_rates",{}).get(str(speed),6.6)))
			ink = sum(inks)/len(inks) * density/1000
			title = "ملصقات لاصقة لامعة"
			other = re.search("تغليف|تركيب|توصيل|لامين|pelliculage|قص خاص|قص معقد|تفريغ|قص دقيق|قص كونتور معقد",full)
			if other and extra is None:
				return dict(ask="extra",qty=qty,title=title,answer=f"كم تكلفة {other[0]} للطلب كاملًا؟")
			piece=(data.get("machine") or {}).get("piece")
			if isinstance(piece,dict) and piece.get("index")==data.get("job_index",0):
				width,height=piece.get("w"),piece.get("h")
				if not all(type(x) in (int,float) and 5<=x<=10000 for x in (width,height)):
					return dict(answer="راجع مقاس الملصق")
			cuts=(data.get("machine") or {}).get("cuts")
			if isinstance(cuts,dict) and type(cuts.get(str(data.get("job_index",0)))) is bool:
				cut=cuts[str(data.get("job_index",0))]
			options=material_options(mats,qty,width,height,cut and not (other and other[0].startswith("قص")),speed,ink,data.get("overhead"),margin,extra,data.get("machine"),data.get("job_index",0),density)
			valid=[x for x in options if not x.get("reason")]
			picks=re.findall(r"اختيار الخامة ([a-f0-9]{16})",full)
			chosen=next((x for x in valid if picks and x["token"]==picks[-1]),None)
			if not chosen and (picks or len(valid)!=1):
				return dict(options=options,qty=qty,title="ملصقات",answer="اختر الخامة المناسبة من المقارنة." if valid else "لا توجد خامة لاصقة متاحة بهذا المقاس. "+needs_cost,ask="choose" if valid else "cost")
			chosen=chosen or valid[0]
			usage[chosen["code"]]=D(str(chosen["area"]))
			amount=D(str(chosen["cost"]))-(extra or 0)
			audit=dict(options=options,chosen=chosen["token"],explicit=bool(picks))
			title="ملصقات · "+chosen["name"]
			estimated = True
			if cut:
				title += " مع القص"
			note = "شامل تقدير الطباعة والتشغيل والقص المطلوب."
	if amount is None:
		return dict(ask="cost",answer="لم أجد تعريفة لهذه الخدمة. " + needs_cost)
	if extra is not None:
		if selling:
			return dict(answer="عند وجود سعر بيع محدد، اكتب المبلغ النهائي شامل الإضافات مثل «بيع 9000 دج».")
		amount += extra
		if audit:
			title += " مع الإضافات"
		note = "يشمل التكلفة المقدّرة والإضافات التي حدّدتها."
	if remaining is not None and not selling:
		amount += remaining
	cost = None if selling else amount
	if not selling:
		if not 0 <= margin <= 90:
			return dict(answer="راجع هامش البيع المحفوظ في الحاسبة.")
		billable = qty if estimated else 1
		amount = unit_price(amount, margin, billable) * billable
	if not D(".01") <= amount <= 999999999 or amount != amount.quantize(D(".01")) and manual:
		return dict(answer="راجع المبلغ بالدينار واكتب رقمًا موجبًا بمنزلتين عشريتين كحد أقصى.")
	amount = amount.quantize(D(".01"))
	if amount < D(".01"):
		return dict(answer="المبلغ أقل من سنتيم. راجع المقاس والتعريفة.")
	if width and height:
		title += f" · {width:g} × {height:g} مم"
	if remaining:
		for option in audit.get("options",[]):
			if "cost" in option:
				option["cost"] = float(D(str(option["cost"]))+remaining)
				option["extra"] = float(D(str(option["extra"]))+remaining)
				option["sale"] = float(unit_price(D(str(option["cost"])),margin,qty)*qty)
	return dict(**audit,_usage=usage, _cost=cost, estimated=estimated, complete=bool((manual or estimated or remaining is not None) and not selling), answer=note, margin=None if selling else float(margin), title=title, qty=qty, total=float(amount), unit=float((amount/qty).quantize(D(".01"))),
		customer="شركة" if company else "فرد")
