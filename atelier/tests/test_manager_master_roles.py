import json
import unittest

import frappe

from atelier import simple
from atelier.tests import rollback


class TestManagerMasterRoles(unittest.TestCase):
	"""A manager added from Team settings can create a supplier and count stock (not only Administrator)."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("mmr_t")
		self.user = "mmr_manager@test.local"
		simple.save_user(self.user, "MMR Manager", "manager")

	def tearDown(self):
		frappe.set_user("Administrator")
		rollback("mmr_t")
		frappe.local.message_log = []

	def test_manager_has_the_roles_and_can_create_a_supplier(self):
		roles = set(frappe.get_roles(self.user))
		self.assertIn("Purchase Master Manager", roles)
		self.assertIn("Stock Manager", roles)
		frappe.set_user(self.user)
		self.assertTrue(frappe.has_permission("Supplier", "create"))
		self.assertTrue(frappe.has_permission("Stock Reconciliation", "create"))
		res = simple.save_supplier(json.dumps({"supplier_name": "MMR Supplier ZZ", "phone": "0555000333"}, ensure_ascii=False))
		self.assertTrue(res)

	def test_patch_gives_an_older_manager_the_missing_roles(self):
		from atelier.patches import manager_master_roles

		frappe.get_doc("User", self.user).remove_roles("Purchase Master Manager", "Stock Manager")
		self.assertNotIn("Purchase Master Manager", frappe.get_roles(self.user))
		manager_master_roles.execute()
		self.assertIn("Purchase Master Manager", frappe.get_roles(self.user))
		self.assertIn("Stock Manager", frappe.get_roles(self.user))

	def test_order_creation_matches_the_role_on_all_entry_points(self):
		from atelier import api

		for role in simple.ROLE_GRANTS:
			with self.subTest(role=role):
				frappe.set_user("Administrator")
				user = f"mmr_{role}_check@test.local"
				simple.save_user(user, "Desktop Role", role)
				frappe.set_user(user)
				allowed = role in ("manager", "sales")
				self.assertEqual(api.boot()["can"]["order"], allowed)
				if allowed:
					api._require_order_creation()
				else:
					with self.assertRaises(frappe.PermissionError):
						api.create_order("{}")
					with self.assertRaises(frappe.PermissionError):
						simple.quick_order("{}")
					with self.assertRaises(frappe.PermissionError):
						simple.add_card("", "test")
