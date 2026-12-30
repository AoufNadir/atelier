"""The four roles against ERPNext's own doors and the order functions. Test site only; every test is rolled back."""
import json
import unittest
from types import SimpleNamespace

import frappe
from werkzeug.exceptions import HTTPException

from atelier import api, archive_import, guard, materials, printing, production, simple, work_sheet
from atelier.tests import rollback
from atelier.tests.test_finance_paths import _customer, _order

ROLES = ("sales", "designer", "printer")


class TestGuard(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("guard_test")
		self.request, self.form = getattr(frappe.local, "request", None), frappe.local.form_dict
		self.users = {}
		for role in ROLES:
			self.users[role] = f"guard-{role}@example.test"
			simple.save_user(self.users[role], "Guard " + role, role)
		team = [m for m in production._team() if not str(m.get("user") or "").startswith("guard-")]
		self.team, production._team = production._team, lambda: team + [{"name": "Guard «" + r + "»", "user": u} for r, u in self.users.items()]

	def tearDown(self):
		production._team = self.team
		frappe.set_user("Administrator")
		frappe.local.request, frappe.local.form_dict = self.request, self.form
		rollback("guard_test")
		frappe.local.message_log = []

	def ask(self, role, path, **form):
		"""ok · refused (403) · away (sent back to the app)"""
		frappe.set_user(self.users.get(role, role))
		frappe.local.request, frappe.local.form_dict = SimpleNamespace(path=path), frappe._dict(form)
		try:
			guard.check_request()
			return "ok"
		except frappe.PermissionError:
			return "refused"
		except HTTPException as e:
			self.assertEqual((e.code, e.new_url), (302, "/atelier"))
			return "away"
		finally:
			frappe.set_user("Administrator")

	def give(self, so, role):
		frappe.db.set_value("Sales Order", so, "atelier_members", json.dumps(["Guard «" + role + "»"], ensure_ascii=False))

	def test_only_the_app_answers_everyone_but_the_manager(self):
		for role in ROLES:
			for path in ("/api/resource/Sales Order", "/api/resource/Sales Order/X", "/api/v1/resource/Customer", "/api/v2/document/Quotation",
					"/api/v2/method/Sales Order/submit", "/api/method/frappe.client.get_list", "/api/v2/method/frappe.client.get", "/api//method/atelier.api.boot",
					"/api/method/run_doc_method", "/api/method/frappe.desk.reportview.get", "/api/method/frappe.utils.print_format.download_pdf",
					"/api/method/atelierx.api.boot", "/api"):
				self.assertIn(self.ask(role, path), ("refused", "away"), (role, path))
			for path in ("/desk", "/desk/sales-order", "/app/customer", "/me", "/orders", "/printview", "/backups/x.sql.gz", "/API/method/x", "/atelierx"):
				self.assertEqual(self.ask(role, path), "away", (role, path))
			for path in ("/api/method/atelier.api.boot", "/api/v1/method/atelier.simple.board2", "/api/method/login", "/api/method/logout",
					"/api/method/upload_file", "/atelier", "/atelier/orders", "/atelier-sw.js", "/partner", "/private/files/a.png", "/"):
				self.assertEqual(self.ask(role, path), "ok", (role, path))

	def test_cmd_and_upload_are_no_way_round(self):
		for role in ROLES:
			self.assertEqual(self.ask(role, "/", cmd="frappe.client.get_list"), "refused")
			self.assertEqual(self.ask(role, "/api/method/atelier.api.boot", cmd="frappe.client.get_list"), "refused")
			self.assertEqual(self.ask(role, "/api/method/upload_file", method="frappe.client.get_list"), "refused")
			self.assertEqual(self.ask(role, "/", cmd="upload_file", method="frappe.client.get_list"), "refused")
		self.assertEqual(self.ask("sales", "/printview", doctype="Sales Order"), "ok")
		self.assertEqual(self.ask("sales", "/printview", doctype="Purchase Invoice"), "away")
		self.assertEqual(self.ask("designer", "/printview", doctype="Sales Order"), "away")

	def test_manager_and_visitor_are_untouched(self):
		for user in ("Administrator", "Guest"):
			for path in ("/desk", "/api/resource/Sales Order", "/api/method/frappe.client.get_list", "/printview"):
				self.assertEqual(self.ask(user, path), "ok")

	def test_designer_and_printer_reach_their_orders_only(self):
		mine, other = _order(1000), _order(2000)
		for role in ("designer", "printer"):
			self.give(mine, role)
			frappe.set_user(self.users[role])
			self.assertEqual(frappe.get_list("Sales Order", filters={"name": ["in", [mine, other]]}, pluck="name"), [mine])
			self.assertEqual([c["name"] for c in simple.board2()["cards"]], [mine])
			doc, foreign = frappe.get_doc("Sales Order", mine), frappe.get_doc("Sales Order", other)
			for ptype in ("read", "write"):
				self.assertTrue(doc.has_permission(ptype))
				self.assertFalse(foreign.has_permission(ptype))
			for ptype in ("submit", "cancel", "delete", "print"):
				self.assertFalse(doc.has_permission(ptype), ptype)
			simple.update_card(mine, json.dumps({"description": "تم التصميم"}))
			for refused in (lambda: simple.update_card(other, json.dumps({"description": "x"})), lambda: simple.archive_card(other),
					lambda: simple.add_comment(other, "x"), lambda: simple.card(other)):
				self.assertRaises(frappe.PermissionError, refused)
			frappe.set_user("Administrator")

	def test_designer_and_printer_never_touch_prices(self):
		so = _order(1000)
		row = frappe.get_doc("Sales Order", so).items[0].name
		for role in ("designer", "printer"):
			self.give(so, role)
			frappe.set_user(self.users[role])
			for refused in (lambda: api.price_order(so, json.dumps({row: 1})), lambda: printing.pdf("Sales Order", so), lambda: api.confirm_order(so),
					lambda: frappe.get_doc("Sales Order", so).cancel(), lambda: simple.supplier_buys("x"), lambda: simple.suppliers2(),
					lambda: simple.add_customer_log(_customer(), "call", "x"), lambda: api.save_customer(json.dumps({"name": _customer(), "customer_name": "x", "mobile_no": "0550112233"}))):
				self.assertRaises(frappe.PermissionError, refused)
			frappe.set_user("Administrator")
		self.assertEqual(frappe.db.get_value("Sales Order", so, ["grand_total", "docstatus"]), (1000, 1))

	def test_seller_sells_but_does_not_see_purchases(self):
		frappe.set_user(self.users["sales"])
		so = _order(1000, advance=300)
		self.assertEqual(simple.card(so)["grand_total"], 1000)
		self.assertTrue(frappe.get_doc("Sales Order", so).has_permission("print"))
		for refused in (simple.suppliers2, lambda: simple.supplier2("x"), lambda: simple.supplier_buys("x"), lambda: printing.pdf("Purchase Invoice", "x"),
				lambda: simple.create_purchase_order("x", "x", 5), lambda: printing.supplier_order("x")):
			self.assertRaises(frappe.PermissionError, refused)

	def test_a_supplier_payment_is_no_paper_of_the_seller(self):
		supplier = simple.save_supplier({"supplier_name": "Guard QA supplier"})
		out = frappe._dict(doctype="Payment Entry", payment_type="Pay", party_type="Supplier", party=supplier, company=api._company(), name="X-1", paid_amount=5)
		self.assertEqual(printing.print_context(out)["title"], "Bon de paiement")
		frappe.set_user(self.users["sales"])
		self.assertRaises(frappe.PermissionError, printing.print_context, out)

	def test_the_work_sheet_opens_for_those_who_make_the_order(self):
		mine, other = _order(1234), _order(1000)
		for role in ("designer", "printer"):
			self.give(mine, role)
			frappe.set_user(self.users[role])
			html = work_sheet.work_sheet(mine).get_data(as_text=True)
			self.assertIn("ورقة عمل", html)
			self.assertNotIn("1,234", html)
			self.assertRaises(frappe.PermissionError, work_sheet.work_sheet, other)
			frappe.set_user("Administrator")

	def test_printer_issues_stock_to_his_orders_only(self):
		item = materials.add_material("ورق حارس اختبار", "قطعة", family="count")
		materials.stock_count(item, 10, rate=20)
		so = _order(1000)
		frappe.set_user(self.users["printer"])
		self.assertRaises(frappe.PermissionError, materials.stock_issue, item, 1, sales_order=so)
		frappe.set_user("Administrator")
		self.give(so, "printer")
		frappe.set_user(self.users["printer"])
		materials.stock_issue(item, 1, sales_order=so)
		materials.stock_issue(item, 1)

	def test_archive_report_is_not_on_the_web(self):
		self.assertNotIn(archive_import.inventory, frappe.whitelisted)
