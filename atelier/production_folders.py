"""Production folders of new orders on the workshop's drive.

Only an order created while this is on is registered (after_insert); earlier orders and the older folders (folders.py)
are never read or touched. The order is saved first: everything on the drive happens later, in a background job, so a
missing drive can never stop an order. Nothing here deletes a person's file or a folder; an approved print that is
replaced or withdrawn is moved to 99_ANCIENNES_VERSIONS.

	01_COMMANDES/<year>/<letter>/<client>/<order>/…   from 10_SYSTEMES/MODELES/COMMANDE
	02_CLIENTS/<client>/…                             from 10_SYSTEMES/MODELES/CLIENT
"""
import errno
import filecmp
import hashlib
import json
import os
import re
import shutil
import unicodedata
from pathlib import Path
from uuid import uuid4

import frappe
from frappe.utils import cint, flt, now_datetime

KEY = "atelier_production_v1"
OPTIONS = ("enabled", "letters", "attachments", "sheet")
MODELS = "10_SYSTEMES/MODELES"
RECEIVED, PRINT, OLD = "01_RECU", "04_IMPRESSION", "99_ANCIENNES_VERSIONS"
ROUTES = {"source": "02_CREATION", "final": "02_CREATION", "proof": "03_BAT", "delivery": "05_LIVRAISON"}
SOURCES = ("ai", "psd", "indd", "cdr", "eps", "afdesign", "sketch", "fig", "svg", "tif", "tiff")
CASH, INSIDE = "زبون نقدي", ("أعمال داخلية", "interne", "travaux internes")
MARK, SHEET, CARD = ".nasaq-order", "Fiche_Commande.txt", "Fiche_Client.txt"
IGNORED = ("thumbs.db", "desktop.ini", ".ds_store")
OURS = re.compile(r"[0-9a-f]{10}_")
JOBS = """CREATE TABLE IF NOT EXISTS tp_jobs (
 id varchar(140) PRIMARY KEY, client varchar(140), path varchar(400) UNIQUE,
 state varchar(20), printed text, touched datetime(6), INDEX pending(state,touched)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"""
CLIENTS = """CREATE TABLE IF NOT EXISTS tp_clients (
 num int AUTO_INCREMENT PRIMARY KEY, id varchar(140) UNIQUE, folder varchar(140) UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"""


class Trouble(Exception):
	"""A failure whose words the user can act on."""


# --- where, and whether ----------------------------------------------------

def root():
	"""Inside the container. Another site of the same bench must never write on the real drive, so each has to name its own."""
	path = frappe.conf.get("atelier_production_root") or ("/mnt/touche" if frappe.local.site == "nasaq.localhost" else "")
	return Path(path) if path else None


def windows():
	return str(frappe.conf.get("atelier_production_display") or "D:\\Touche Print 2027").rstrip("\\")


def config():
	if not root():
		return {}
	try:
		return json.loads(frappe.db.get_default(KEY) or "{}")
	except ValueError:
		return {}


def missing():
	"""What keeps the drive from being used, in the user's words; empty when all is well."""
	base = root()
	try:
		if not base or not base.is_dir() or not (base / "01_COMMANDES").is_dir():
			return "القرص غير متصل"
		for kind in ("CLIENT", "COMMANDE"):
			if not (base / MODELS / kind).is_dir():
				return f"القالب {kind} غير موجود"
		if not (base / MODELS / "COMMANDE" / PRINT).is_dir():
			return f"القالب COMMANDE ينقصه المجلد {PRINT}"
		return "" if os.access(base, os.W_OK) else "الكتابة على القرص غير مسموحة"
	except OSError:
		return "القرص غير متصل"


def available():
	return not missing()


def setup():
	"""Runs at every migrate, on every site: two small tables, nothing else. It turns nothing on."""
	frappe.db.sql_ddl(JOBS)
	frappe.db.sql_ddl("ALTER TABLE tp_jobs ADD COLUMN IF NOT EXISTS error varchar(255)")
	frappe.db.sql_ddl(CLIENTS)


def install():
	"""Turn it on for the first time: bench --site … execute atelier.production_folders.install"""
	from frappe.core.doctype.scheduled_job_type.scheduled_job_type import insert_single_event

	if problem := missing():
		raise RuntimeError(problem)
	setup()
	insert_single_event("Cron", "atelier.production_folders.retry", "*/2 * * * *")
	if not config():
		frappe.db.set_default(KEY, json.dumps(dict.fromkeys(OPTIONS, 1)))
	frappe.db.commit()
	return status()


# --- names -----------------------------------------------------------------

def safe(value, size=36):
	text = "".join(c for c in unicodedata.normalize("NFC", str(value or "")) if unicodedata.category(c) not in ("Cc", "Cf", "Cs", "Co") or c in "\t\n")
	name = re.sub(r'[<>:"/\\|?*\s]+', "-", text).strip(". -")[:size].rstrip(". -") or "Sans-nom"
	return "_" + name if re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name) else name


def code(value):
	return hashlib.sha256(value.encode()).hexdigest()[:10]


def client_folder(client, label):
	"""C0023_Chahia: numbered once, and kept when the customer is renamed or merged."""
	row = frappe.db.sql("select folder from tp_clients where id=%s", client)
	if row and row[0][0]:
		return row[0][0]
	old = frappe.db.sql("select path from tp_jobs where client=%s order by touched limit 1", client)
	frappe.db.sql("insert ignore into tp_clients(id) values (%s)", client)
	num = frappe.db.sql("select num from tp_clients where id=%s for update", client)[0][0]
	known = re.fullmatch(r"CUST-(\d+)", client)
	number = known[1] if known else f"{num:04d}"
	folder = old[0][0].split("/")[-2] if old else f"C{number}_{safe(label, 24)}"
	if frappe.db.sql("select 1 from tp_clients where folder=%s", folder):
		folder = f"C{number}-{num}_{safe(label, 24)}"
	frappe.db.sql("update tp_clients set folder=%s where num=%s", (folder, num))
	return folder


def group(doc, label, cfg):
	if label == CASH:
		return "00_PASSAGE"
	if label.strip().lower() in (*INSIDE, str(doc.company or "").lower()):
		return "00_INTERNE"
	if not cfg.get("letters"):
		return ""
	letter = unicodedata.normalize("NFKD", safe(label))[0].upper()
	return letter if re.fullmatch("[A-Z]", letter) else "00_AUTRES"


def relative(doc, cfg, leaf=None):
	label = str(doc.customer_name or doc.customer)
	year = str(doc.transaction_date or doc.creation)[:4]
	if not leaf:
		number = re.fullmatch(r"SAL-ORD-(\d{4})-(\d+)", doc.name)
		ident = number[2] if number and number[1] == year else safe(doc.name, 24) + "-" + code(doc.name)
		leaf = f"TP-{year}-{ident}_" + safe(doc.get("atelier_subject") or doc.name)
	path = (Path("01_COMMANDES") / year / group(doc, label, cfg) / client_folder(doc.customer, label) / leaf).as_posix()
	free, n = path, 1
	while frappe.db.sql("select 1 from tp_jobs where path=%s and id<>%s", (free, doc.name)) or taken(free, doc.name):
		n += 1
		free = f"{path}_{n}"
	return free


# --- what an order reports; none of these may stop it ----------------------

def _quiet(fn):
	"""Run inside the order's own transaction without being able to undo or stop it."""
	point = "tp" + uuid4().hex[:8]
	frappe.db.savepoint(point)
	try:
		return fn()
	except Exception:
		frappe.db.rollback(save_point=point)
		frappe.log_error(title="ملفات الإنتاج: لم تُسجَّل الطلبية")


def register(doc, method=None):
	cfg = config()
	if cfg.get("enabled") and doc.docstatus < 2:
		_quiet(lambda: _register(doc, cfg))


def _register(doc, cfg):
	_release(doc.name)  # a number used again after its order was deleted
	frappe.db.sql("insert into tp_jobs(id,client,path,state,touched) values (%s,%s,%s,'pending',now(6))",
		(doc.name, doc.customer, relative(doc, cfg)))
	queue(doc.name)


def _release(name):
	frappe.db.sql("update tp_jobs set id=concat(left(id,120),'~',%s), state='closed' where id=%s", (uuid4().hex[:10], name))


def changed(doc, method=None):
	queue(doc.name)


def removed(doc, method=None):
	"""The order is deleted from the program; its folder stays."""
	if config():
		_quiet(lambda: _release(doc.name))


def renamed(doc, method=None, old=None, new=None, merge=False):
	if config():
		_quiet(lambda: _renamed(doc.doctype, old, new))


def _renamed(doctype, old, new):
	if doctype == "Customer":
		frappe.db.sql("update tp_jobs set client=%s where client=%s", (new, old))
		if frappe.db.sql("select 1 from tp_clients where id=%s", new):  # merged into one that has its folder
			frappe.db.sql("update tp_clients set id=null where id=%s", old)
		else:
			frappe.db.sql("update tp_clients set id=%s where id=%s", (new, old))
	else:
		frappe.db.sql("update tp_jobs set id=%s where id=%s", (new, old))


def queue(name):
	if cfg := config():  # noted even while paused, so nothing is missed when it is turned on again
		_quiet(lambda: _queue(name, cfg.get("enabled")))


def _queue(name, send):
	if not frappe.db.sql("select 1 from tp_jobs where id=%s", name):
		return
	frappe.db.sql("update tp_jobs set state='pending', touched=now(6) where id=%s", name)
	waiting = frappe.flags.setdefault("atelier_tp_waiting", set())
	if send and name not in waiting:
		waiting.add(name)
		frappe.db.after_commit.add(lambda: (waiting.discard(name), dispatch(name)))


def dispatch(name):
	try:
		frappe.enqueue("atelier.production_folders.process", name=name, queue="long", timeout=3600)
	except Exception:  # no queue: the next retry finds it
		frappe.logger().exception("Production retry scheduled")


def retry():
	"""Every two minutes: what waits, and what failed at least four minutes ago. An absent drive is left alone."""
	if config().get("enabled") and available():
		for row in frappe.db.sql("""select id from tp_jobs where (state='pending' and touched < now(6) - interval 1 minute)
				or (state='error' and touched < now(6) - interval 4 minute) order by touched limit 30"""):
			dispatch(row[0])


# --- the drive -------------------------------------------------------------

def checked(path):
	base = root()
	if not path.resolve().is_relative_to(base.resolve()) or any(p.is_symlink() for p in (path, *path.parents) if p.is_relative_to(base)):
		raise Trouble("مسار غير مسموح")
	return path


def _mark(path):
	"""Who owns an order folder: {order, ready, sheet}. Folders of the first version hold the order's number alone."""
	try:
		text = (path / MARK).read_text(encoding="utf-8-sig").strip()
	except FileNotFoundError:
		return {}
	try:
		data = json.loads(text)
		return data if isinstance(data, dict) else {"order": text}
	except ValueError:
		return {"order": text}


def taken(path, name):
	base = root()
	try:
		full = base / path
		return full.is_dir() and _mark(full).get("order") != name and any(full.iterdir())
	except OSError:
		return False  # the drive is away; looked at again when the folder is made


def write(dst, text=None, src=None, replace=False):
	"""Whole or not at all, and never over a file that is there unless asked."""
	checked(dst)
	if dst.exists() and not replace:
		return False
	dst.parent.mkdir(parents=True, exist_ok=True)
	tmp = dst.with_name(f".nasaq-{uuid4().hex}.tmp")
	try:
		if src:
			shutil.copyfile(src, tmp)
			stamp = os.stat(src)
			try:
				os.utime(tmp, (stamp.st_atime, stamp.st_mtime))
			except OSError:
				pass
		else:
			tmp.write_text(text, encoding="utf-8-sig", newline="\r\n")
		os.replace(tmp, dst)
		return True
	finally:
		tmp.unlink(missing_ok=True)


def same(a, b):
	x, y = a.stat(), b.stat()
	return x.st_size == y.st_size and (abs(x.st_mtime - y.st_mtime) <= 2 or filecmp.cmp(a, b, shallow=False))


def template(kind, target, filled):
	"""Copy the workshop's model. Its own files are copied once; the named sheets are filled in."""
	model = checked(root() / MODELS / kind)
	for src in sorted(model.rglob("*")):
		dest = target / src.relative_to(model)
		if src.is_symlink() or src.name.lower() in IGNORED or src.name.startswith(("~$", ".")):
			continue
		if src.is_dir():
			checked(dest).mkdir(parents=True, exist_ok=True)
		elif src.name in filled:
			if filled[src.name] is not None:
				write(dest, text=filled[src.name])
		elif src.parent.name != PRINT:  # what stands in the print folder was approved by a person
			write(dest, src=src)


def fill(kind, name, rows):
	"""The workshop's own sheet when it holds {the words}, else a plain list of what the order knows."""
	try:
		text = (root() / MODELS / kind / name).read_text(encoding="utf-8-sig")
	except (OSError, UnicodeDecodeError):
		text = ""
	keys = {k: v for k, label, v in rows}
	if any("{%s}" % k in text for k in keys):
		return re.sub(r"\{(\w+)\}", lambda m: str(keys.get(m[1], m[0]) or ""), text)
	out = []
	for key, label, value in rows:
		value = str(value or "")
		out += [f"{label}:", *("  " + x for x in value.split("\n"))] if "\n" in value or key == "articles" and value else [f"{label}: {value or '__________'}"]
	return "\n".join(out) + "\n"


def sheet(doc):
	from atelier import work_sheet
	from atelier.simple import _jl

	lines = []
	for i in work_sheet._lines(doc, "ar"):  # the same words as the printed work sheet
		parts = [i.name, i.more, f"{i.qty:g} {i.unit}".strip(), i.size and "المقاس " + i.size, i.material and "الخامة " + i.material,
			i.way, i.adds and "التشطيب " + re.sub(r"<[^>]+>", "", i.adds)]
		lines.append("- " + " | ".join(p for p in parts if p))
	people = [frappe.utils.get_fullname(m) for m in _jl(doc.get("atelier_members")) or ([doc.atelier_assignee] if doc.get("atelier_assignee") else [])]
	due = " ".join(str(x) for x in (doc.delivery_date, str(doc.get("atelier_due_time") or "")[:5]) if x)
	return fill("COMMANDE", SHEET, [
		("numero", "الطلبية", doc.name), ("client", "الزبون", doc.customer_name), ("travail", "العمل", doc.get("atelier_subject")),
		("date", "تاريخ الإنشاء", doc.transaction_date), ("livraison", "موعد التسليم", due), ("responsable", "المسؤول", "، ".join(people)),
		("articles", "المنتجات", "\n".join(lines)), ("notes", "الملاحظات", frappe.utils.strip_html(doc.get("atelier_description") or "").strip())])


def place(doc, job, cfg):
	"""The order's folder: made, found again, or moved with its files when the order changes customer."""
	base, path = root(), root() / job.path
	if job.client != doc.customer:
		target = relative(doc, cfg, leaf=path.name)
		new = checked(base / target)
		if path.is_dir() and not new.is_dir():
			checked(path)
			if _mark(path).get("order") != doc.name:
				raise Trouble("مجلد الطلبية يخص طلبية أخرى")
			new.parent.mkdir(parents=True, exist_ok=True)
			path.rename(new)
		_keep(job, client=doc.customer, path=target)
		path = new
	if not path.is_dir() and doc.get("atelier_subject") and path.name.endswith("_" + safe(doc.name)):
		_keep(job, path=relative(doc, cfg))  # an accepted offer gets its title just after it is saved
		path = base / job.path
	if taken(job.path, doc.name):
		_keep(job, path=relative(doc, cfg, leaf=path.name))
		path = base / job.path
	checked(path).mkdir(parents=True, exist_ok=True)
	return path


def _keep(job, **values):
	"""Write what was done on the drive at once, so a stopped job goes on from there."""
	job.update(values)
	frappe.db.sql("update tp_jobs set client=%s, path=%s, printed=%s where id=%s", (job.client, job.path, job.printed, job.id))
	_commit()


def _commit():
	if not frappe.flags.in_test:
		frappe.db.commit()


def route(f):
	ext = Path(f.file_name or "").suffix.lower().lstrip(".")
	return ROUTES.get(f.get("atelier_kind") or ("source" if ext in SOURCES else ""), RECEIVED)


def managed(f):
	name = Path(f.file_name or "fichier")
	return code(f.name) + "_" + safe(name.stem, 46) + re.sub("[^a-zA-Z0-9.]", "", name.suffix)[:10]


def source(f):
	src = Path(frappe.get_doc("File", f.name).get_full_path())
	if not src.is_file():
		raise Trouble(f"المرفق «{f.file_name}» غير موجود في البرنامج")
	return src


def archive(path, old):
	target = path / OLD / f"{now_datetime():%Y%m%d-%H%M%S}_{old.name}"
	if target.exists():
		target = target.with_name(uuid4().hex[:6] + "_" + target.name)
	checked(target).parent.mkdir(parents=True, exist_ok=True)
	checked(old).rename(target)


def render(doc, job, files, cfg):
	"""Bring the order's folder up to date. Returns what could not be done; the rest is done all the same."""
	if problem := missing():
		raise Trouble(problem)
	path, troubles = place(doc, job, cfg), []
	mark = _mark(path)

	# the print folder first: what is no longer approved leaves it even if something below fails
	approved = next((f for f in files if doc.get("atelier_final") and f.file_url == doc.atelier_final), None)
	want = managed(approved) if approved else None
	printed = checked(path / PRINT)
	printed.mkdir(exist_ok=True)
	for old in list(printed.iterdir()):
		if old.is_file() and old.name != want and OURS.match(old.name):
			archive(path, old)
	if job.printed and job.printed != want:
		_keep(job, printed=None)

	if not mark.get("ready"):
		mark = {"order": doc.name, **mark}
		write(path / MARK, text=json.dumps(mark), replace=True)
		template("COMMANDE", path, {SHEET: None})
		mark["ready"] = 1
	if cfg.get("sheet"):
		_sheet(path / SHEET, sheet(doc), mark)
	write(path / MARK, text=json.dumps(mark), replace=True)
	if "/00_PASSAGE/" not in job.path:
		client = checked(root() / "02_CLIENTS" / path.parent.name)
		if not (client / CARD).exists():
			template("CLIENT", client, {CARD: None})
			write(client / CARD, text=fill("CLIENT", CARD, [("client", "الزبون", doc.customer_name),
				("telephone", "الهاتف", frappe.db.get_value("Customer", doc.customer, "mobile_no")), ("reference", "المرجع", path.parent.name.split("_")[0])]))

	if not cfg.get("attachments"):
		return troubles
	for f in files:
		if not (f.file_url or "").startswith(("/files/", "/private/files/")):
			continue
		try:
			_deliver(path, f, want, approved, job)
		except Trouble as e:
			troubles.append(str(e))
		except OSError as e:
			if e.errno in (errno.ENOSPC, errno.EIO, errno.ENODEV, errno.ENOTCONN):
				raise
			troubles.append(f"تعذر نسخ «{f.file_name}». أغلقه إن كان مفتوحًا")
	if doc.get("atelier_final") and not approved:
		troubles.append("الملف المعتمد غير موجود بين المرفقات")
	return troubles


def _deliver(path, f, want, approved, job):
	name, home = managed(f), path / route(f)
	if approved is f:
		dst, src = path / PRINT / want, source(f)
		if dst.exists() and not same(dst, src):  # changed by hand since it was approved
			archive(path, dst)
		write(dst, src=src)
		if job.printed != want:
			_keep(job, printed=want)
		return
	if (home / name).exists():
		return
	for other in {RECEIVED, *ROUTES.values()}:  # classified again: the same copy moves, with any change made in it
		if (path / other / name).is_file():
			home.mkdir(parents=True, exist_ok=True)
			checked(path / other / name).rename(checked(home / name))
			return
	write(home / name, src=source(f))


def _sheet(dst, text, mark):
	"""The sheet follows the order until a person writes in it; from then on it is theirs."""
	checked(dst)
	if dst.exists():
		now = dst.read_bytes()
		if hashlib.sha256(now).hexdigest() != mark.get("sheet"):
			return
	write(dst, text=text, replace=True)
	mark["sheet"] = hashlib.sha256(dst.read_bytes()).hexdigest()


def process(name):
	"""The background job. Runs again and again without making anything twice."""
	cfg = config()
	lock = "atelier_tp_" + code(frappe.local.site + name)
	if not cfg.get("enabled") or not frappe.db.sql("select get_lock(%s,0)", lock)[0][0]:
		return
	try:
		rows = frappe.db.sql("select * from tp_jobs where id=%s and state in ('pending','error')", name, as_dict=True)
		if not rows:
			return
		job, started = rows[0], rows[0].touched
		state, error = "ready", None
		if not frappe.db.exists("Sales Order", name):
			state = "closed"
		else:
			doc = frappe.get_doc("Sales Order", name)
			files = frappe.get_all("File", filters={"attached_to_doctype": "Sales Order", "attached_to_name": name, "is_folder": 0},
				fields=["name", "file_name", "file_url", "atelier_kind"], order_by="creation asc, name asc")
			_commit()  # no lock is held on the order while files are copied
			try:
				troubles = render(doc, job, files, cfg)
				if troubles:
					state, error = "error", "؛ ".join(troubles)
			except Trouble as e:
				state, error = "error", str(e)
			except OSError as e:
				state, error = "error", _words(e)
				frappe.logger().exception("Production folder %s", name)
			except Exception:
				state, error = "error", "خطأ غير متوقع، مسجّل في سجل الأخطاء"
				frappe.log_error(title="ملفات الإنتاج: " + name)
		# a change that came meanwhile keeps the order waiting
		frappe.db.sql("update tp_jobs set error=%s, state=if(touched=%s,%s,'pending'), touched=if(touched=%s,now(6),touched) where id=%s",
			((error or "")[:250] or None, started, state, started, name))
		again = frappe.db.sql("select state from tp_jobs where id=%s", name)[0][0] == "pending"
		_commit()
	finally:
		frappe.db.sql("select release_lock(%s)", lock)
	if again:
		dispatch(name)


def _words(e):
	if e.errno == errno.ENOSPC:
		return "القرص ممتلئ"
	if isinstance(e, PermissionError) or e.errno in (errno.EBUSY, errno.ETXTBSY):
		return "ملف أو مجلد مفتوح في Windows. أغلقه وأعد المحاولة"
	return missing() or "تعذرت الكتابة على القرص"


# --- what the screens read -------------------------------------------------

def _show(path):
	return windows() + "\\" + path.replace("/", "\\")


def folder(name):
	"""The Windows path for lists. The drive is asked only about an order that waits."""
	row = frappe.db.sql("select path, state from tp_jobs where id=%s", name) if config() else None
	try:
		return _show(row[0][0]) if row and (row[0][1] == "ready" or (root() / row[0][0]).is_dir()) else None
	except OSError:
		return None


def info(name):
	cfg = config()
	rows = cfg and frappe.db.sql("select path, state, error from tp_jobs where id=%s", name)
	if not rows:
		return {}
	path, state, error = rows[0]
	problem, full = missing(), root() / path
	there = not problem and full.is_dir()
	if not cfg.get("enabled"):
		state, error = "paused", None
	elif problem and state != "closed":
		state, error = "error", problem
	elif state == "ready" and not there:
		state, error = "error", "المجلد غير موجود على القرص. اضغط إعادة المحاولة"
	out = {"state": state, "error": error, "folder": _show(path) if there else None, "client": None, "extra": 0}
	if there:
		if "/00_PASSAGE/" not in path:
			out["client"] = windows() + "\\02_CLIENTS\\" + Path(path).parent.name
		try:
			out["extra"] = sum(1 for p in (full / PRINT).iterdir() if p.is_file() and not OURS.match(p.name)
				and not p.name.startswith((".", "~$")) and p.name.lower() not in IGNORED)
		except OSError:
			pass
	return out


@frappe.whitelist()
def production_state(name, again=0):
	"""The order's folder now; with again, its job runs once more. Anyone who may open the order may ask."""
	frappe.get_doc("Sales Order", name).check_permission("read")
	if cint(again) and frappe.request and frappe.request.method == "POST":
		queue(name)
	return info(name)


def status():
	"""For the settings page: is anything in the way, and what waits."""
	from frappe.utils.background_jobs import get_workers

	counts = dict(frappe.db.sql("select state, count(*) from tp_jobs group by state"))
	try:
		worker = any("long" in " ".join(w.queue_names()) for w in get_workers())
	except Exception:
		worker = False
	return {"problem": missing(), "worker": worker, "templates": [_show(f"{MODELS}/{k}") for k in ("CLIENT", "COMMANDE")],
		"ready": cint(counts.get("ready")), "pending": cint(counts.get("pending")), "error": cint(counts.get("error")),
		"failed": frappe.db.sql("select id as name, error from tp_jobs where state='error' order by touched desc limit 5", as_dict=True)}


@frappe.whitelist(methods=["POST"])
def retry_production():
	from atelier.simple import _manager_only

	_manager_only()
	if config().get("enabled") and available():
		names = [r[0] for r in frappe.db.sql("select id from tp_jobs where state in ('pending','error') order by touched limit 200")]
		for name in names:
			queue(name)
	return status()
