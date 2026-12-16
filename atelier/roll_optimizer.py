"""Strip layouts for a roll. All coordinates use 0.0001 mm integer units."""
from decimal import Decimal as D
from functools import lru_cache
from bisect import bisect_right

U = 10000
G = 3*U


@lru_cache(maxsize=24)
def layouts(width,height,roll):
	w,h,r = (int(D(str(v))*U) for v in (width,height,roll))
	W,H = r-80*U+G,580*U+G
	a,b = w+G,h+G
	if min(w,h,W)<=0:
		return {}
	pools = {name:{} for name in ("مستقيم","مدوّر","صفوف مختلطة","أعمدة مختلطة")}

	def block(c,n,rot,x=0,y=0):
		return (c,n,h if rot else w,w if rot else h,x,y)

	def save(mode,blocks):
		cap=sum(c*n for c,n,*_ in blocks)
		if not cap:
			return
		pitch=max(y+n*(bh+G) for c,n,bw,bh,x,y in blocks)+80*U-G
		old=pools[mode].get(pitch)
		if not old or cap>old[0]:
			pools[mode][pitch]=(cap,blocks,mode)

	for rot,dx,dy in [(False,a,b),(True,b,a)]:
		if W>=dx:
			for n in range(1,H//dy+1):
				save("مدوّر" if rot else "مستقيم",[block(W//dx,n,rot)])
	if a!=b and W>=max(a,b):
		for i in range(1,H//b+1):
			for j in range(1,(H-i*b)//a+1):
				save("صفوف مختلطة",[block(W//a,i,False),block(W//b,j,True,y=i*b)])
		for i in range(1,min(W//a,2000)+1):
			j=(W-i*a)//b
			if j<1:
				continue
			for length in range(b,H+1,b):
				if length>=a:
					save("أعمدة مختلطة",[block(i,length//b,False),block(j,length//a,True,x=i*a)])
			for length in range(a,H+1,a):
				if length>=b:
					save("أعمدة مختلطة",[block(i,length//b,False),block(j,length//a,True,x=i*a)])
		# A tighter packing can be obtained by splitting each zone again.
		# Only coordinates that are sums of the two padded edges matter.
		if W//min(a,b)<=32 and H//min(a,b)<=24:
			pools["تقسيم إلى مناطق"]={}
			def points(limit):
				return sorted({i*a+j*b for i in range(limit//a+1) for j in range((limit-i*a)//b+1)})
			xs,ys=points(W),points(H)
			def cuts(axis):
				return {v:[(k,axis[bisect_right(axis,v-k)-1]) for k in axis[1:] if 2*k<=v] for v in axis}
			xc,yc=cuts(xs),cuts(ys)

			@lru_cache(None)
			def solve(x,y):
				best,tree=0,None
				for rot,dx,dy in ((False,a,b),(True,b,a)):
					n=(x//dx)*(y//dy)
					if n>best:
						best,tree=n,block(x//dx,y//dy,rot)
				if best==0 or best==x*y//(a*b):
					return best,tree
				for horizontal,parts in ((False,xc[x]),(True,yc[y])):
					for k,other in parts:
						l,lt=solve(x,k) if horizontal else solve(k,y)
						if l+other*(x if horizontal else y)//(a*b)<=best:
							continue
						rn,rt=solve(x,other) if horizontal else solve(other,y)
						if l+rn>best:
							best,tree=l+rn,(horizontal,k,lt,rt)
							if best==x*y//(a*b):
								return best,tree
				return best,tree

			def flatten(tree,x=0,y=0):
				if len(tree)==6:
					return [(*tree[:4],x,y)]
				horiz,k,left,right=tree
				return flatten(left,x,y)+flatten(right,x if horiz else x+k,y+k if horiz else y)

			for dy in ys[1:]:
				n,tree=solve(xs[-1],dy)
				if n:
					save("تقسيم إلى مناطق",flatten(tree))
			solve.cache_clear()
	return {key:pool for key,pool in pools.items() if pool}


def frontier(pools):
	best={}
	for pool in pools:
		for pitch,v in pool.items():
			if pitch not in best or v[0]>best[pitch][0]:
				best[pitch]=v
	out=[]
	for pitch,(cap,blocks,name) in sorted(best.items()):
		if not out or cap>out[-1][1]:
			out.append((pitch,cap,blocks,name))
	return out


def combine(options,qty):
	# Minimize feed first, then group count. Bound CPU for very large runs.
	if qty*len(options)>4000000:
		choices=[]
		for opt in options:
			n,left=divmod(qty-1,opt[1])
			last=next(v for v in options if v[1]>left)
			choices.append((n*opt[0]+last[0],n, opt,last))
		_,n,opt,last=min(choices,key=lambda x:x[:2])
		return ([(opt,n)] if n else [])+[(last,1)]
	cost=[0]*(qty+1)
	parent=[None]*(qty+1)
	factor=qty+1
	weights=[(o[0]*factor+1,o[1],o) for o in options]
	for n in range(1,qty+1):
		best=None
		for weight,cap,opt in weights:
			value=weight+(cost[n-cap] if n>cap else 0)
			if best is None or value<best:
				best=value
				parent[n]=opt
			if cap>=n:
				break
		cost[n]=best
	counts={}
	while qty>0:
		opt=parent[qty]
		counts.setdefault(opt[0],[opt,0])[1]+=1
		qty-=opt[1]
	return sorted(counts.values(),key=lambda x:-x[0][0])


def compact(blocks):
	"""Merge adjacent rectangles sharing orientation and a complete edge."""
	blocks=list(blocks)
	while True:
		before=len(blocks)
		for vertical in (False,True):
			out=[]
			for c,n,w,h,x,y in sorted(blocks,key=lambda b:(b[2],b[3],b[4],b[0],b[5]) if vertical else (b[2],b[3],b[5],b[1],b[4])):
				if out:
					C,N,W,H,X,Y=out[-1]
					if (w,h)==(W,H):
						if vertical and x==X and c==C and y==Y+N*(H+G):
							out[-1]=(C,N+n,W,H,X,Y)
							continue
						if not vertical and y==Y and n==N and x==X+C*(W+G):
							out[-1]=(C+c,N,W,H,X,Y)
							continue
				out.append((c,n,w,h,x,y))
			blocks=out
		if len(blocks)==before:
			return blocks


def describe(parts,qty,width,height,roll):
	feed=sum(opt[0]*count for opt,count in parts)
	slots=sum(opt[1]*count for opt,count in parts)
	groups=sum(count for opt,count in parts)
	patterns=[]
	for (pitch,cap,blocks,mode),count in parts:
		blocks=compact(blocks)
		span=max(x+c*(bw+G)-G for c,n,bw,bh,x,y in blocks)
		side=(float(roll)-span/U)/2
		rects=[dict(cols=c,rows=n,w=bw/U,h=bh/U,x=x/U+side,y=y/U+40,
			across=(c*(bw+G)-G)/U,along=(n*(bh+G)-G)/U) for c,n,bw,bh,x,y in blocks]
		patterns.append(dict(mode=mode,count=count,size=cap,pitch=pitch/U,blocks=rects,side=side))
	length=D(feed)/(1000*U)
	return dict(groups=groups,slots=slots,length=length,roll=roll,area=length*D(str(roll))/1000,
		cut_m=2*(D(str(width))+D(str(height)))*qty/1000,patterns=patterns)


@lru_cache(maxsize=96)
def alternatives(qty,width,height,roll):
	pools=layouts(width,height,roll)
	if not pools:
		return []
	results=[]
	for name,pool in pools.items():
		opts=frontier([pool])
		opt=opts[-1]
		n,left=divmod(qty-1,opt[1])
		last=next(v for v in opts if v[1]>left)
		parts=([(opt,n)] if n else [])+[(last,1)]
		results.append((name,describe(parts,qty,width,height,roll)))
	opts=frontier(pools.values())
	parts=combine(opts,qty)
	results.append(("أقل سحب",describe(parts,qty,width,height,roll)))
	return results


@lru_cache(maxsize=64)
def registered(qty,width,height,roll,limit,repeat_only=False):
	"""The limit includes both 40 mm registration margins. Never lengthen it to fit."""
	pools=layouts(width,height,roll)
	limited={name:{k:v for k,v in pool.items() if k<=limit*U} for name,pool in pools.items()}
	opts=frontier(limited.values())
	if not opts:
		return ()
	result=[]
	for label,names in (("شبكة مستقيمة أو مدوّرة",("مستقيم","مدوّر")),("قالب واحد",tuple(limited))):
		# Prefer a repeat without an edited last tile when within 1% of the shortest.
		candidates=[]
		for key in names:
			for pitch,(cap,blocks,mode) in limited.get(key,{}).items():
				count=(qty+cap-1)//cap
				candidates.append((pitch*count,cap*count-qty,count,(pitch,cap,blocks,mode)))
		if not candidates:
			continue
		minimum=min(v[0] for v in candidates)
		_,_,count,opt=min((v for v in candidates if v[0]*100<=minimum*101),
			key=lambda v:(v[1]!=0,len(v[3][2]),v[0],v[1]))
		result.append((label,describe([(opt,count)],qty,width,height,roll)))
	if not repeat_only:
		result.append(("مختلط",describe(combine(opts,qty),qty,width,height,roll)))
	return tuple(result)


def camera_options(qty,width,height,roll,limit):
	"""Compare shorter runs with the previous long-run plan, retaining all limits."""
	usable=min(float(roll),1280)
	def adjust(p):
		p=p.copy()
		p["area"]=p["length"]*D(str(roll))/1000
		p["roll"]=roll
		if usable!=roll:
			offset=(roll-usable)/2
			p["patterns"]=[dict(g,side=g["side"]+offset,blocks=[dict(b,x=b["x"]+offset) for b in g["blocks"]]) for g in p["patterns"]]
		return p
	result=[(name,adjust(p)) for name,p in registered(qty,width,height,usable,limit)]
	if not result:
		return []
	if limit>420:
		result.extend(("قصير · 420",adjust(p)) for name,p in registered(qty,width,height,usable,420,True) if name=="قالب واحد")
	if limit<660:
		legacy=alternatives(qty,width,height,usable)
		if legacy:
			result.append(("مرجع طويل",adjust(legacy[-1][1])))
	return result


def manual_plan(plan,edit,limit,qty):
	"""Rebuild from trusted pattern counts and tile sizes, never client pricing."""
	if not isinstance(edit,dict) or not isinstance(edit.get("runs"),list) or not 1<=len(edit["runs"])<=32:
		raise ValueError("invalid runs")
	source=plan["patterns"]
	left=[g["count"] for g in source]
	out=[]
	feed=D(0)
	for run in edit["runs"]:
		if not isinstance(run,dict):
			raise ValueError("invalid run")
		idx,n=run.get("source"),run.get("count")
		if type(idx)!=int or not 0<=idx<len(source) or type(n)!=int or not 1<=n<=left[idx]:
			raise ValueError("invalid count")
		left[idx]-=n
		g=dict(source[idx],source=idx,count=n)
		cells=run.get("cells")
		if cells is not None:
			if not isinstance(cells,list) or len(cells)!=g["size"] or len(cells)>600:
				raise ValueError("invalid positions")
			first=g["blocks"][0]
			w,h=D(str(first["w"])),D(str(first["h"]))
			gap=D(str(g.get("gap",3)))
			boxes=[]
			blocks=[]
			my=plan.get("marginY",40)
			side=max(D(plan.get("marginX",40)),(D(str(plan["roll"]))-1200)/2)
			for cell in cells:
				if not isinstance(cell,list) or len(cell)!=3 or any(type(x) not in (float,int) for x in cell) or cell[2] not in (0,1):
					raise ValueError("invalid point")
				x,y=(D(str(v)) for v in cell[:2])
				a,b=(h,w) if cell[2] else (w,h)
				if x<side or y<my or x+a>D(str(plan["roll"]))-side or y+b>limit-my:
					raise ValueError("margin")
				if any(not (x>=r+gap or y>=bottom+gap or x+a+gap<=l or y+b+gap<=top) for l,top,r,bottom in boxes):
					raise ValueError("collision")
				boxes.append((x,y,x+a,y+b))
				blocks.append(dict(cols=1,rows=1,x=float(x),y=float(y),w=float(a),h=float(b),across=float(a),along=float(b)))
			g.update(baseWidth=float(w),blocks=blocks,pitch=float(max(b[3] for b in boxes)+my),manual=True,
				mode="يدوي",side=float(min(min(b[0],D(str(plan["roll"]))-b[2]) for b in boxes)))
		feed+=D(str(g["pitch"]))*n
		out.append(g)
	if any(left) or plan["slots"]-qty>=out[-1]["size"]:
		raise ValueError("incomplete")
	length=feed/1000
	return dict(plan,patterns=out,length=length,area=length*D(str(plan["roll"]))/1000)


def grid_plan(qty,width,height,roll,limit,grid,cut):
	"""Repeat a centered rectangular grid. The final block retains the same pitch."""
	if not isinstance(grid,dict):
		return None
	cols,rows,gap=(grid.get(k) for k in ("cols","rows","gap"))
	if any(type(n)!=int or n<1 or n>600 for n in (cols,rows)) or cols*rows>600 or type(gap) not in (float,int) or not .1<=gap<=20:
		return None
	w,h=(height,width) if grid.get("rotate") else (width,height)
	across=round(cols*w+(cols-1)*gap,5)
	gy=grid.get("gapY",gap)
	if type(gy) not in (int,float) or not .1<=gy<=20:
		return None
	along=round(rows*h+(rows-1)*gy,5)
	if across>roll-80 or (cut and across>1200) or along+80>limit:
		return None
	cap=grid.get("capacity",rows*cols)
	if type(cap)!=int or not 1<=cap<=rows*cols:
		return None
	requested=grid.get("feeds")
	if requested is not None:
		if type(requested)!=int or not 1<=requested<=qty or (qty+requested-1)//requested!=cap:
			return None
		base,extra=divmod(qty,requested)
		patterns=[]
		for size,repeats in ((base+1,extra),(base,requested-extra)):
			if repeats:
				sub=grid_plan(size,width,height,roll,limit,dict(grid,feeds=None,capacity=size),cut)
				patterns.append(dict(sub["patterns"][0],count=repeats))
		length=D(str(along+80))*requested/1000
		return dict(groups=requested,slots=qty,length=length,roll=roll,area=length*D(str(roll))/1000,
			cut_m=2*(D(str(width))+D(str(height)))*qty/1000,patterns=patterns,gap=gap,gapY=gy)
	n=(qty+cap-1)//cap
	side=(roll-across)/2
	pitch=round(along+80,5)
	length=D(str(pitch))*n/1000
	full,tail=divmod(cap,cols)
	blocks=[]
	if full:
		blocks.append(dict(w=w,h=h,cols=cols,rows=full,x=side,y=40,across=across,along=full*(h+gy)-gy))
	if tail:
		blocks.append(dict(w=w,h=h,cols=tail,rows=1,x=side,y=40+full*(h+gy),across=tail*(w+gap)-gap,along=h))
	pattern=dict(mode="شبكة مخصصة",size=cap,count=n,blocks=blocks,pitch=pitch,side=side,gap=gap,gapY=gy)
	return dict(groups=n,slots=n*cap,length=length,roll=roll,area=length*D(str(roll))/1000,
		cut_m=2*(D(str(width))+D(str(height)))*qty/1000,patterns=[pattern],gap=gap,gapY=gy)


def edit_lanes(plan, edits, qty, limit, width, height):
	"""Overlay independent lane cells on compressed repetitions. Rebalance from the tail."""
	from math import isfinite
	widths=plan["widths"]
	lanes=len(widths)
	if not isinstance(edits,list) or not 1<=len(edits)<=512:
		raise ValueError("راجع عدد البلوكات المعدلة")
	changes={}
	total=0
	for item in edits:
		if not isinstance(item,dict):
			raise ValueError("تعديل غير صالح")
		i,k,cells=item.get("row"),item.get("lane"),item.get("cells")
		if type(i)!=int or type(k)!=int or not 0<=i<qty or not 0<=k<lanes or k in changes.get(i,{}):
			raise ValueError("راجع رقم البلوك")
		if not isinstance(cells,list) or len(cells)>600:
			raise ValueError("الحد 600 ملصق للتحرير اليدوي في البلوك")
		total+=len(cells)
		if total>30000:
			raise ValueError("تجاوزت حد المواضع اليدوية")
		changes.setdefault(i,{})[k]=cells

	def replace(group,index):
		gap=group.get("gap",3)
		gy=group.get("gapY",gap)
		blocks=[]
		counts=[]
		pitch=group["pitch"]
		for k,span in enumerate(widths):
			start=sum(widths[:k])
			cells=changes[index].get(k)
			if cells is None:
				part=[b for b in group["blocks"] if start<=b["x"]<start+span]
				blocks.extend(part)
				counts.append(sum(b["cols"]*b["rows"] for b in part))
				continue
			counts.append(len(cells))
			boxes=[]
			for c in cells:
				if not isinstance(c,list) or len(c)!=3 or any(type(z) not in (int,float) or not isfinite(z) for z in c) or c[2] not in (0,1):
					raise ValueError("راجع موضع الملصق")
				x,y,r=c
				w,h=(height,width) if r else (width,height)
				mx,my=plan.get("marginX",40),plan.get("marginY",40)
				if min(x,span-x-w)<mx-.00001 or min(y,limit-y-h)<my-.00001:
					raise ValueError("الملصق يتجاوز هامش البلوك")
				if any(x+w+gap>l+1e-5 and x<right+gap-1e-5 and y+h+gy>t+1e-5 and y<bottom+gy-1e-5 for l,t,right,bottom in boxes):
					raise ValueError("اترك الفاصل المطلوب بين الملصقات")
				boxes.append((x,y,x+w,y+h))
				pitch=max(pitch,round(y+h+my,5))
				# Merge consecutive grid cells so a count change does not store
				# hundreds of independent rectangles in the archived proof.
				prev=blocks[-1] if blocks else None
				if (prev and prev["x"]>=start and prev["rows"]==1 and prev["w"]==w and prev["h"]==h
					and prev["y"]==y and abs(prev["x"]+prev["across"]+gap-start-x)<1e-6):
					prev["cols"]+=1
					prev["across"]+=w+gap
				else:
					blocks.append(dict(x=start+x,y=y,w=w,h=h,cols=1,rows=1,across=w,along=h))
		if not blocks or sum(counts)>10000:
			raise ValueError("راجع عدد القطع في الصف")
		return dict(group,count=1,blocks=blocks,size=sum(counts),laneCounts=counts,edited=sorted(changes[index]),pitch=pitch)

	source=plan["patterns"]
	# Split only at edited rows, even when the roll contains thousands of repeats.
	out=[]
	pos=0
	for g in source:
		end=pos+g["count"]
		for i in sorted(j for j in changes if pos<=j<end):
			if i>pos:
				out.append(dict(g,count=i-pos))
			out.append(replace(g,i))
			pos=i+1
		if end>pos:
			out.append(dict(g,count=end-pos))
		pos=end
	for i in sorted(j for j in changes if j>=pos):
		if i>pos:
			out.append(dict(source[0],count=i-pos))
		out.append(replace(source[0],i))
		pos=i+1
	slots=sum(g["count"]*g["size"] for g in out)
	if slots<qty:
		g=source[0]
		extra=(qty-slots+g["size"]-1)//g["size"]
		out.append(dict(g,count=extra))
		slots+=extra*g["size"]
	# Never drop or silently truncate a pinned block.
	while slots>qty:
		g=out[-1]
		excess=slots-qty
		if g.get("edited"):
			# Consume spare capacity in untouched lanes, rightmost first.
			counts=g["laneCounts"][:]
			for k in reversed(range(lanes)):
				if k not in g["edited"]:
					take=min(counts[k],excess)
					counts[k]-=take
					excess-=take
			if excess:
				raise ValueError("العدد أكبر من المتبقي. قلّل بلوكًا سابقًا أولًا")
			left=counts[:]
			blocks=[]
			for b in g["blocks"]:
				k=sum(b["x"]>=sum(widths[:j]) for j in range(1,lanes))
				take=min(left[k],b["cols"]*b["rows"])
				left[k]-=take
				rows,tail=divmod(take,b["cols"])
				gx=g.get("gap",3)
				gy=g.get("gapY",gx)
				if rows:
					blocks.append(dict(b,rows=rows,along=rows*(b["h"]+gy)-gy))
				if tail:
					blocks.append(dict(b,cols=tail,rows=1,y=b["y"]+rows*(b["h"]+gy),along=b["h"],across=tail*(b["w"]+gx)-gx))
			if not blocks:
				raise ValueError("لا يمكن إفراغ الصف الأخير")
			g.update(laneCounts=counts,blocks=blocks,size=sum(counts))
			slots=qty
			break
		drop=min(g["count"],excess//g["size"])
		if not drop:
			break
		slots-=drop*g["size"]
		if drop==g["count"]:
			out.pop()
		else:
			out[-1]=dict(g,count=g["count"]-drop)
	length=sum(D(str(g["pitch"]))*g["count"] for g in out)/1000
	return dict(plan,patterns=out,groups=sum(g["count"] for g in out),slots=slots,
		length=length,area=length*D(str(plan["roll"]))/1000)
