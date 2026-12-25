import json
import unittest

import frappe

from atelier import simple
from atelier.tests import rollback


class TestSupplierBuys(unittest.TestCase):
	"""What was bought from a supplier comes back as suggestions with its last amount; a removed one stays hidden."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("sb_t")
		self.sup = simple.save_supplier(json.dumps({"supplier_name": "SB Supplier ZZ"}))
		self.sup = self.sup if isinstance(self.sup, str) else self.sup.get("name")

	def tearDown(self):
		frappe.set_user("Administrator")
		rollback("sb_t")
		frappe.local.message_log = []

	def test_suggestions_newest_amount_and_forget(self):
		simple.create_purchase_order(self.sup, "Vinyle blanc 1.27*50M", 9000)
		simple.create_purchase_order(self.sup, "Vinyle  blanc 1.27*50M", 9500)
		simple.create_purchase_order(self.sup, "Encre noire", 1200)
		buys = simple.supplier_buys(self.sup)
		vinyl = [b for b in buys if b["description"].lower().startswith("vinyle")]
		self.assertEqual(len(vinyl), 1)
		self.assertEqual(vinyl[0]["amount"], 9500)
		self.assertEqual(vinyl[0]["n"], 2)
		left = simple.forget_supplier_buy(self.sup, "ENCRE noire")
		self.assertEqual([b["description"] for b in left], ["Vinyle blanc 1.27*50M"])
		simple.create_purchase_order(self.sup, "Encre noire", 1300)
		self.assertNotIn("Encre noire", [b["description"] for b in simple.supplier_buys(self.sup)])
