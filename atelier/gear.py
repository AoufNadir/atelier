"""The kinds of equipment the workshop keeps, and the accounts a purchase goes to. What a purchase is, is read in purchase_kind.py;
the amount is only asked when its words leave a doubt."""
import json
from decimal import Decimal, InvalidOperation

import frappe
from frappe.utils import flt

FROM_KEY, FROM = "atelier_asset_from", 30000
TOOLS_KEY, SOFT_KEY, FIT_KEY = "atelier_tools_account", "atelier_software_account", "atelier_fit_account"
# the workshop edits this list in the settings; `number` only finds the account of the official chart the first time
KINDS = [
	{"name": "ماكينات ومعدات", "number": "2185", "words": "طابعة، طابعات، ماكينة، ماكينات، آلة، آلات، مكبس، بلوتر، ماسح، مولد، مكيف، ضاغط، imprimante، presse، laminateur، plastifieuse، massicot، compresseur، climatiseur، plotter، machine، cutter، traceur، scanner"},
	{"name": "حواسيب وأجهزة مكتب", "number": "2183", "words": "حاسوب، حواسيب، شاشة، هاتف ذكي، pc، laptop، ordinateur، unité centrale، écran، moniteur، imac، macbook"},
	{"name": "أثاث وتجهيز المحل", "number": "2184", "words": "كرسي، كرسيان، كراسي، مكتب، طاولة، طاولات، رف، رفوف، خزانة، أثاث، كونتوار، bureau، chaise، fauteuil، table، comptoir، armoire، étagère، meuble"},
	{"name": "وسيلة نقل", "number": "2182", "words": "سيارة، شاحنة، دراجة، voiture، camion، moto"},
]

def asset_from():
	saved = frappe.db.get_default(FROM_KEY)
	return FROM if saved in (None, "") else flt(saved)


@frappe.whitelist(methods=["POST"])
def save_asset_from(amount):
	"""The manager's figure for what the words leave in doubt."""
	from atelier.simple import _manager_only

	_manager_only()
	try:
		value = Decimal(str(amount))
	except InvalidOperation:
		value = Decimal(-1)
	if not value.is_finite() or not 0 <= value <= 100_000_000 or value != value.quantize(Decimal(".01")):
		frappe.throw("اكتب مبلغًا صحيحًا")
	frappe.db.set_default(FROM_KEY, str(value))
	return float(value)


def _usable(company, name, root):
	return bool(name) and bool(frappe.db.exists("Account", dict(name=name, company=company, root_type=root, is_group=0, disabled=0)))


def _new_account(company, label, root, beside=None, numbers=()):
	"""A new account next to its likes. An account of that name is taken as it is."""
	found = frappe.db.get_value("Account", dict(company=company, account_name=label, root_type=root, is_group=0, disabled=0))
	if found:
		return found
	kind = "Fixed Asset" if root == "Asset" else ""
	parent = beside and frappe.db.get_value("Account", beside, "parent_account")
	if not parent:
		like = frappe.db.sql("""select parent_account from tabAccount where company=%s and root_type=%s and is_group=0 and disabled=0 and ifnull(parent_account,'')<>''
			and (%s='' or account_type=%s) order by lft limit 1""", (company, root, kind, kind))
		parent = like[0][0] if like else None
	if not parent:
		return None
	doc = frappe.get_doc(dict(doctype="Account", company=company, account_name=label, parent_account=parent, is_group=0, root_type=root, account_type=kind))
	doc.flags.ignore_permissions = True
	doc.insert()
	return doc.name


def _find(company, row):
	"""The account of one kind: chosen before, else the chart's, else one of the same name."""
	if _usable(company, row.get("account"), "Asset"):
		return row["account"]
	where = dict(company=company, root_type="Asset", is_group=0, disabled=0)
	return (row.get("number") and frappe.db.get_value("Account", dict(where, account_number=row["number"]))) or frappe.db.get_value("Account", dict(where, account_name=row["name"]))


def words(text):
	return [w.strip() for w in str(text or "").replace(",", "،").split("،") if w.strip()]


def kinds(company):
	from atelier.simple import custom_list

	out = []
	for row in custom_list("gear_kinds"):
		account = _find(company, row)
		if account:
			out.append(dict(name=account, label=row["name"], words=words(row.get("words"))))
	return out


def clean(row, company):
	"""One row of the settings list. A kind the workshop adds gets its own account; the others keep theirs."""
	known = {k: str(row[k])[:140] for k in ("number", "account") if row.get(k)}
	known["account"] = _find(company, dict(known, name=row["name"])) or _new_account(company, row["name"], "Asset")
	if not known["account"]:
		frappe.throw("لا يوجد حساب للأصول في دليل الحسابات")
	return dict(known, words="، ".join(words(row.get("words")))[:600])


def _expense_account(company, key, number, official, label, beside=None):
	"""One expense account of the short list, found or made once. Its later renaming or removal is the workshop's."""
	saved = frappe.db.get_default(key)
	if saved:
		return saved if _usable(company, saved, "Expense") else None
	account = number and frappe.db.get_value("Account", dict(company=company, account_number=number, root_type="Expense", is_group=0, disabled=0), ["name", "account_name"], as_dict=True)
	if account:
		if account.account_name.startswith(official):  # only the template's French name becomes the plain one
			frappe.db.set_value("Account", account.name, "account_name", label)
		name = account.name
	else:
		name = _new_account(company, label, "Expense", beside)
	if name:
		frappe.db.set_default(key, name)
		short = json.loads(frappe.db.get_default("atelier_expense_accounts") or "[]")
		if short and name not in short:  # an empty list already shows every account
			frappe.db.set_default("atelier_expense_accounts", json.dumps([*short, name], ensure_ascii=False))
	return name


def setup(company):
	"""Repeatable: fills only what was never set."""
	if frappe.db.get_default(FROM_KEY) is None:
		frappe.db.set_default(FROM_KEY, str(FROM))
	_expense_account(company, TOOLS_KEY, "6075", "Achats non stockés", "أدوات ومستلزمات الورشة")
	_expense_account(company, SOFT_KEY, "6516", "Redevances pour exploitation de logiciels", "اشتراكات وبرامج")
	repairs = frappe.db.get_value("Account", dict(company=company, account_number="6152", root_type="Expense", is_group=0))
	_expense_account(company, FIT_KEY, None, "", "تهيئة المحل", repairs)
	if frappe.db.get_default("atelier_list_gear_kinds") is None:
		for row in KINDS:
			if not _find(company, row):
				_new_account(company, row["name"], "Asset")


def tools(company):
	"""Where a small purchase goes. Without that account, the first expense account of the short list."""
	name = frappe.db.get_default(TOOLS_KEY)
	if _usable(company, name, "Expense"):
		return name
	return next((a for a in json.loads(frappe.db.get_default("atelier_expense_accounts") or "[]") if _usable(company, a, "Expense")), None)


def fit(company):
	"""What fits out the shop, or serves a machine in it: a cost, never an asset."""
	name = frappe.db.get_default(FIT_KEY)
	return name if _usable(company, name, "Expense") else None


def software(company):
	name = frappe.db.get_default(SOFT_KEY)
	return name if _usable(company, name, "Expense") else None
