"""Correct a recorded movement of money. The old entry is cancelled and the right one takes its place, in one transaction:
the books keep both, and the receipts, the order and the costs page follow the new one."""
import json
from uuid import UUID, uuid4

import frappe
from frappe.utils import cint, flt, getdate

from atelier import expenses

MADE = ("cash", "due", "capital", "advance")  # what the expense window records; the rest only gives money back
GONE = "عُدّلت هذه الحركة أو أُلغيت في نافذة أخرى. حدّث الصفحة."


def recorded_here(journal):
	return bool(frappe.db.exists(expenses.TABLE, {"journal": journal, "source": ["in", MADE]}))


def closed_until(company):
	"""The last day of the closed years: nothing before it may change."""
	single = frappe.db.get_single_value("Accounts Settings", "acc_frozen_upto") if frappe.get_meta("Accounts Settings").has_field("acc_frozen_upto") else None
	own = frappe.db.get_value("Company", company, "accounts_frozen_till_date") if frappe.db.has_column("Company", "accounts_frozen_till_date") else None
	return max((getdate(d) for d in (single, own) if d), default=None)


def why_not(move, track, journal, payment, simple, settled, closed):
	"""Why a movement cannot be edited here and what to do first, or None when it can."""
	if move.voucher_type == "Purchase Invoice":
		return "هذه فاتورة مورد. عدّلها من صفحة المورد."
	if payment and payment.party_type != "Supplier":
		return "هذا ردّ مبلغ لعميل. عدّله من ملف العميل."
	if closed and getdate(move.date) <= closed:
		return "هذه السنة مقفلة. صحّحها بقيد في السنة الجارية."
	if payment:
		return "حصّل البنك هذا الصك، فلا يُعدَّل من هنا." if payment.get("mode_of_payment") == "Cheque" and payment.get("clearance_date") else None
	if not journal or not (track or simple):
		return "سُجّلت هذه الحركة من صفحة أخرى، فلا تُعدَّل من هنا."
	if track and track.source not in MADE:
		return "هذا ردّ مبلغ. ألغِ الحركة، ثم سجّل الردّ من جديد."
	if journal.clearance_date:
		return "طوبقت هذه الحركة مع كشف البنك. ألغِ المطابقة أولًا."
	if "refund" in settled:
		return "رُدّ مبلغها للشريك. ألغِ حركة الردّ أولًا."
	if settled:
		return "سُوّي جزء من هذا التسبيق. ألغِ التسوية أولًا."


def _company():
	from atelier import api
	from atelier.simple import _manager_only

	_manager_only()
	return api._company()


def _read(company, journal):
	"""One recorded movement as the window shows it, with the reason it cannot be edited, if any."""
	from atelier.corrections import is_simple_expense

	doc = frappe.get_doc("Journal Entry", journal) if frappe.db.exists("Journal Entry", journal) else None
	if not doc or doc.company != company:
		frappe.throw("الحركة غير موجودة")
	if doc.docstatus != 1:
		frappe.throw(GONE)
	live = expenses._live(company)
	t = next((r for r in live if r.journal == journal), None) or frappe._dict()
	simple = not t and is_simple_expense(doc)
	debit, credit = sorted(doc.accounts, key=lambda a: flt(a.credit_in_account_currency))[:2] if len(doc.accounts) > 1 else (None, None)
	project = debit and debit.project
	why = why_not(frappe._dict(voucher_type="Journal Entry", date=doc.posting_date), t, doc, None, simple, {r.source for r in live if t and r.original == t.name}, closed_until(company))
	out = frappe._dict(journal=journal, why=why, token=t.name, original=t.original, source=t.source or "cash", kind=t.kind or "expense", date=str(doc.posting_date),
		description=t.get("description") or expenses._clean(doc.user_remark), amount=flt(t.get("amount") or doc.total_debit), account=debit and debit.account, mode=doc.mode_of_payment or t.get("mode") or "Cash",
		partner=t.get("partner"), cost=t.get("cost"), order=t.get("order") or (project and frappe.db.get_value("Sales Order", dict(project=project, docstatus=["<", 2]))) or None,
		fund=credit.account if credit and (t.source or "cash") == "cash" else None, reason=doc.get("atelier_no_receipt"))
	out.label = frappe.db.get_value("Account", out.account, "account_name") if out.account else ""
	if out.source == "advance":
		ref = next((r for r in live if r.name == out.original), None)
		open_now = next((e for e in expenses.open_entries(company, live) if e["id"] == out.original and e["source"] == "advance"), None)
		out.advance = dict(description=ref.description, date=ref.date, left=round(out.amount + (open_now["left"] if open_now else 0), 2)) if ref else None
	return out


@frappe.whitelist()
def entry(name, doctype="Journal Entry"):
	"""What the window opens with to correct a movement."""
	from atelier import gear

	company = _company()
	if doctype == "Payment Entry":
		from atelier.returns import supplier_payment

		out = supplier_payment(name)
	else:
		out = _read(company, name)
		number = frappe.db.get_value("Account", out.account, "account_number")
		out.label = next((k["label"] for k in gear.kinds(company) if k["name"] == out.account), None) or expenses.ASSET_NAMES.get(str(number or "")) or expenses.ADVANCE_NAMES.get(str(number or "")) or out.label
		if out.order:
			out.order_title = frappe.db.get_value("Sales Order", out.order, "atelier_subject") or out.order
	out["files"] = [dict(id=f.name, url=f.file_url, name=f.file_name) for f in frappe.get_all("File", filters=dict(attached_to_doctype=doctype, attached_to_name=name, is_folder=0),
		fields=["name", "file_url", "file_name"], order_by="creation desc")]
	return out


def _follow(company, old, new, amount, expense, twin=None):
	"""Everything that knew the old entry by its name now knows the new one. `twin`: its line in the founding file, as found before the change."""
	from atelier import capital, costing, purchase_kind

	if twin:
		capital.correct_twin(amount=amount, **twin)
	said = capital._choices(company)
	if old in said:
		said[new] = said.pop(old)
		frappe.db.set_default("atelier_capital_same_" + company, json.dumps(said))
	if old in purchase_kind.decided(company):
		purchase_kind.decide(company, add=[new], drop=[old])
	costing.replace_journal(old, new, amount, expense)


def _note(doctype, old, new, lines):
	text = "، ".join(lines) or "بلا تغيير في الأرقام"
	frappe.get_doc(doctype, old).add_comment("Comment", f"عُدّلت الحركة. القيد الصحيح: {new} ({text})")
	frappe.get_doc(doctype, new).add_comment("Comment", f"تعديل للقيد {old}: {text}")


def _money(value):
	return frappe.format_value(flt(value), {"fieldtype": "Currency"})


def _replace(company, old, token, *, description, amount, account, source, date, kind, partner, mode, sales_order, no_receipt):
	from atelier import capital, purchase_kind

	name = lambda a: frappe.db.get_value("Account", a, "account_name")
	lines = [f"{label}: {a} ← {b}" for label, a, b in (("البيان", old.description, (description or "").strip()), ("المبلغ", _money(old.amount), _money(amount)),
		("النوع", name(old.account), name(account)), ("التاريخ", old.date, str(getdate(date))), ("من دفع", _payer(old.source, old.partner, old.mode), _payer(source, partner, mode))) if a != b]
	twin = capital.twin_of(company, old.journal)
	expenses.cancel(old.journal, "عُدّلت الحركة")
	cost = old.cost if kind == "expense" and not sales_order and account == old.account else None
	new = expenses.post(token, description, amount, account, source, date, original=old.original if source == "advance" else None, kind=kind, partner=partner if source in ("due", "capital") else None,
		mode=mode if source == "cash" else None, sales_order=sales_order if kind == "expense" else None, no_receipt=no_receipt, cost=cost,
		replaces=old.journal, same_fund=old.fund if source == old.source == "cash" and mode == old.mode else None)
	to = frappe.db.get_value("Account", account, ["account_number", "root_type"], as_dict=True)
	said = purchase_kind.typer(company)(account, to.account_number, to.root_type) if kind != "advance" else None
	_follow(company, old.journal, new, flt(amount), kind == "expense", twin and dict(name=twin, date=date, title=description, was=old.description, kind=said))
	_note("Journal Entry", old.journal, new, lines)
	return new


def _payer(source, partner, mode):
	return expenses.PARTNERS.get(partner or "work", "") + (" · نردّه له" if source == "due" else " · مساهمة") if source in ("due", "capital") else "من تسبيق" if source == "advance" else str(mode or "Cash")


def _once(token, journal):
	"""The new entry when this very request was already carried out."""
	token = str(UUID(token))
	done = frappe.db.get_value(expenses.TABLE, token, "journal", for_update=True)
	if done and frappe.db.get_value("Journal Entry", done, "amended_from") != journal:
		frappe.throw("تغيّرت بيانات العملية. راجع الحركة السابقة.")
	return done


def _lock(company):
	frappe.db.sql("select name from tabCompany where name=%s for update", company)


def _atomic(run):
	frappe.db.savepoint("atelier_edit_money")
	try:
		return run()
	except Exception:
		frappe.db.rollback(save_point="atelier_edit_money")
		frappe.defaults.clear_defaults_cache()
		raise


@frappe.whitelist(methods=["POST"])
def edit(journal, token, description, amount, account, source, date, kind="expense", partner=None, mode=None, sales_order=None, no_receipt=None):
	from atelier import purchase_kind

	company = _company()
	_lock(company)
	done = _once(token, journal)
	if done:
		return done
	old = _read(company, journal)
	if old.why:
		frappe.throw(old.why)
	if source not in MADE or (source == "advance") != (old.source == "advance") or (kind == "advance") != (old.kind == "advance"):
		frappe.throw("لا يمكن تحويل الحركة إلى هذا النوع. ألغِها وسجّلها من جديد.")

	def run():
		new = _replace(company, old, token, description=description, amount=amount, account=account, source=source, date=date, kind=kind,
			partner=partner, mode=mode or "Cash", sales_order=sales_order, no_receipt=no_receipt)
		if account != old.account and kind != "advance":
			purchase_kind.chosen(company, new, description, amount, account)
		return new

	return _atomic(run)


@frappe.whitelist(methods=["POST"])
def edit_capital(journal, token, person, amount, account, date, loan=0, note=None):
	"""The same for money put in, or a loan nobody has begun to give back."""

	from atelier import api, capital

	company = _company()
	_lock(company)
	done = _once(token, journal)
	if done:
		return done
	t = next((r for r in expenses._live(company) if r.journal == journal), None)
	if not t or t.source not in ("capital_in", "loan"):
		frappe.throw(GONE)
	if any(r.original == t.name for r in expenses._live(company)):
		frappe.throw("رُدّ جزء من هذا القرض. ألغِ الردّ أولًا.")
	closed = closed_until(company)
	if closed and getdate(t.date) <= closed:
		frappe.throw("هذه السنة مقفلة. صحّحها بقيد في السنة الجارية.")
	if cint(loan) != (t.source == "loan"):
		frappe.throw("لا يمكن تحويل الحركة إلى هذا النوع. ألغِها وسجّلها من جديد.")

	def run():
		twin = capital.twin_of(company, journal)
		doc = frappe.get_doc("Journal Entry", journal, for_update=True)
		doc.cancel()
		new = capital.put(token, person, amount, account, date, loan, note, replaces=journal)
		if flt(api.balance_on(t.account)) < -.005:  # what was already spent from the box cannot be taken out of it
			frappe.throw("صُرف جزء من هذا المال، فلا يكفي الصندوق لهذا التغيير.")
		_follow(company, journal, new, flt(amount), False, twin and dict(name=twin, date=date))
		_note("Journal Entry", journal, new, [f"{label}: {a} ← {b}" for label, a, b in (("المبلغ", _money(t.amount), _money(amount)), ("التاريخ", t.date, str(getdate(date))),
			("من وضعه", t.person, capital.PEOPLE.get(person, person))) if a != b])
		return new

	return _atomic(run)


@frappe.whitelist(methods=["POST"])
def set_kinds(changes, leave=None):
	"""What each line is, among the kinds of purchase_kind.py. `changes`: {line: kind}; the lines in `leave` stay
	as they are and are not asked about again. The entry moves to the account of its kind; no box changes, and the choice is learned."""
	from atelier import capital, founding, purchase_kind

	company = _company()
	changes, leave = frappe.parse_json(changes) or {}, list(dict.fromkeys(frappe.parse_json(leave) or []))
	if not isinstance(changes, dict) or set(changes) & set(leave) or set(changes.values()) - set(purchase_kind.KINDS):
		frappe.throw("راجع الاختيار")
	_lock(company)
	page = capital.page()
	ledger = {r["id"]: r for r in page["rows"] if r.get("type")}
	register = {x.name: x for x in page["founding"] if x.kind not in ("fund", "adv")}

	def journal(name, kind, now):
		old = _read(company, name)
		if old.why:
			frappe.throw("«" + old.description + "»: " + old.why)
		if kind == now:
			return name, old.account
		account = purchase_kind.Reader(company).account_for(kind, old.description, old.amount)
		if not account:
			frappe.throw("لا يوجد حساب لهذا النوع في دليل الحسابات")
		return _replace(company, old, str(uuid4()), description=old.description, amount=old.amount, account=account, source=old.source, date=old.date,
			kind="asset" if kind == "as" else "expense", partner=old.partner, mode=old.mode, sales_order=old.order if kind != "as" else None, no_receipt=old.reason), account

	def run():
		moved, done = 0, [x for x in leave if x in ledger or x in register]
		for name, kind in changes.items():
			row, line = ledger.get(name), register.get(name)
			if not row and not line:
				continue  # corrected meanwhile in another window
			title, amount, account, was = (row["title"], row["amount"], row["account"], row["type"]) if row else (line.title, flt(line.amount), None, line.kind)
			if row:
				name, account = journal(name, kind, was)
			else:
				if line.get("twin") and line.entry.get("type"):  # the same payment stands in the books too
					journal(line.twin, kind, line.entry["type"])
				founding.update(name, kind=kind)
			done.append(name)
			moved += kind != was
			reader = purchase_kind.Reader(company)
			said = reader.read(title, amount)
			if not said or said["kind"] != kind:
				purchase_kind.learn(company, title, kind, account or reader.account_for(kind, title, amount), amount)
		purchase_kind.decide(company, add=done)
		return moved

	return _atomic(run)
