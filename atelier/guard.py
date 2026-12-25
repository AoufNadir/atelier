"""Who may reach what outside the app's own screens.

The app's functions check the role themselves. ERPNext's own doors (its desk, its REST API, its printing) do not know
our four roles: through them a designer could read or change the prices the app hides. So a person who is not the
manager goes only through the app's functions, whatever way they signed in (page, API key, token); everything else is
refused. The manager is never limited here.

Second lock, on the documents themselves: a designer or a printer reaches only the orders given to them, and never
submits, cancels, deletes or prints one."""

import json
import re

import frappe
from frappe import _

# the few framework calls the app itself needs
FRAMEWORK = {"login", "logout", "web_logout", "upload_file", "ping", "frappe.ping", "frappe.auth.get_logged_user", "frappe.handler.logout",
	"frappe.handler.web_logout", "frappe.handler.upload_file", "frappe.realtime.get_user_info", "frappe.realtime.has_permission"}
PAGES = {"/", "/index", "/login", "/atelier", "/atelier-login", "/atelier-password", "/atelier-sw.js", "/update-password", "/partner",
	"/favicon.ico", "/robots.txt"}
FOLDERS = ("/atelier/", "/private/files/", "/files/", "/assets/")
METHOD = re.compile(r"^/api/(?:v[12]/)?method/([\w.]+)/?$")
# what a seller hands to a customer; the documents' own permissions still apply
SALES_PAPERS = ("Sales Order", "Quotation", "Delivery Note", "Sales Invoice", "Payment Entry")


def _refuse():
	frappe.throw(_("ليست لديك صلاحية لهذا الإجراء."), frappe.PermissionError)


def _callable(cmd):
	return isinstance(cmd, str) and (cmd in FRAMEWORK or cmd.startswith("atelier."))


def check_request():
	"""auth_hooks: runs on every request, once the user is known."""
	from atelier.simple import app_role, is_worker

	user = frappe.session.user
	if user in ("Guest", "", None) or app_role(user) == "manager":
		return
	path, cmd = frappe.request.path, frappe.form_dict.get("cmd")
	# «cmd» wins over the address in Frappe, so both are checked
	if cmd and not _callable(cmd):
		_refuse()
	if path.startswith("/api/"):
		found = METHOD.match(path)
		if not found or not _callable(found[1]):
			_refuse()
		# an upload can name a function to run on the file
		if "upload_file" in (found[1].split(".")[-1], (cmd or "").split(".")[-1]) and frappe.form_dict.get("method"):
			_refuse()
		return
	if cmd and cmd.split(".")[-1] == "upload_file" and frappe.form_dict.get("method"):
		_refuse()
	if path in PAGES or path.startswith(FOLDERS):
		return
	if path == "/printview" and not is_worker(user) and frappe.form_dict.get("doctype") in SALES_PAPERS:
		return
	# the desk, the portal and any other page of ERPNext: back to the app
	from werkzeug.routing import RequestRedirect

	away = RequestRedirect("/atelier")
	away.code = 302
	raise away


def _assigned(doc, user):
	from atelier.simple import _jl, _member_of

	me = _member_of(user)
	members = _jl(doc.get("atelier_members")) or ([doc.get("atelier_assignee")] if doc.get("atelier_assignee") else [])
	return bool(me) and me in members


def order_permission(doc, ptype=None, user=None, debug=False):
	"""has_permission on Sales Order. True leaves ERPNext's own rules as they are."""
	from atelier.simple import is_worker

	user = user or frappe.session.user
	if not is_worker(user):
		return True
	return (ptype or "read") in ("read", "select", "write") and _assigned(doc, user)


def order_query(user=None, doctype=None):
	"""permission_query_conditions on Sales Order: the lists of a designer or a printer hold their own orders only."""
	from atelier.simple import _member_of, is_worker

	user = user or frappe.session.user
	if not is_worker(user):
		return ""
	me = _member_of(user)
	if not me:
		return "1=0"
	members, one = "ifnull(`tabSales Order`.atelier_members, '')", frappe.db.escape
	inside = " or ".join(f"instr({members}, {one(json.dumps(me, ensure_ascii=a))}) > 0" for a in (False, True))
	return f"({inside} or ({members} in ('', '[]') and `tabSales Order`.atelier_assignee = {one(me)}))"


def customer_permission(doc, ptype=None, user=None, debug=False):
	"""Designers and printers read a customer's name and phone; they never change the file."""
	from atelier.simple import is_worker

	return not is_worker(user or frappe.session.user) or (ptype or "read") in ("read", "select")


def paper_permission(doc, ptype=None, user=None, debug=False):
	"""Offers, delivery notes, invoices and receipts carry prices: nothing for designers and printers."""
	from atelier.simple import is_worker

	return not is_worker(user or frappe.session.user)
