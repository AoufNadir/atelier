"""Compare uniform blocks at row boundaries, in millimetres."""
from math import ceil, floor


def regular_roll(form, width, blocks):
	w, h, gap, qty = (form[k] for k in ("width_mm", "height_mm", "gap_mm", "qty"))
	n, inset = blocks["columns"], blocks["inset"]
	usable = width - 2 * form["side_mm"] - (n - 1) * blocks["across"]
	bw = usable / n
	arrow = blocks.get("arrow", 0)
	max_h = blocks["limit"] - 2 * inset - arrow
	ends = form["lead_mm"] + form["trail_mm"]
	between = max(ends, blocks["between"]) if blocks["independent"] else blocks["between"]
	best = None
	for direction, a, b in (("fixed", w, h), ("rotated", h, w)):
		if form["rotation"] not in ("auto", direction):
			continue
		cols = floor((bw - 2 * inset + gap + 1e-8) / (a + gap))
		if cols < 1:
			continue
		max_rows = min(ceil(qty / (cols*n)), floor((max_h + gap + 1e-8)/(b + gap)), 30000 // cols)
		for rows in range(1, max_rows + 1):
			per = rows * cols
			count = ceil(qty / per)
			feeds = ceil(count / n)
			if blocks["fill"]:
				count = feeds * n
			made = per * count if blocks["fill"] else qty
			if count > 10000 or made > 30000:
				continue
			length = round(arrow + 2 * inset + rows * b + (rows-1) * gap, 3)
			pull = round(ends + length * feeds + between * (feeds-1), 3)
			score = (pull, made - qty, count, a < b)
			if best is None or score < best[0]:
				best = score, dict(length_mm=pull, consumed_m2=pull*width/1e6, block_mm=length,
					blocks=count, produced=made, cols=cols, rows=rows, direction=direction, width=width)
	return best[1] if best else None
